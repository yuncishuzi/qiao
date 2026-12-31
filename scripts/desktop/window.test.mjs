// desktop 的 window 指令（lib/window.js）：系统菜单 → 窗口属性 → 真实鼠标拖标题栏，做完读回位置核对；Fn 组合键不按。
//   cd /Volumes/Work/<仓库> && vendor/dsh/node --test scripts/desktop/window.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { parseWindow, placeWindow, targetIn, reached, titleGrab, fullState, nudgeTarget, parseScreens, visibleFor, NUDGE_STEPS, NUDGE_MIN } = await import(join(PLUGIN, "lib/window.js"));
const { parseLine, parseScript, FN_REASON } = await import(join(PLUGIN, "lib/commands.js"));
const { parseTree } = await import(join(PLUGIN, "lib/tree.js"));
const { createRunner, createAgentState, findMenu } = await import(join(PLUGIN, "lib/run.js"));
const { createDriver } = await import(join(PLUGIN, "lib/driver.js"));
const { gateCuaCode, gateRawCua } = await import(join(PLUGIN, "lib/gate.js"));
const { narrate } = await import(join(PLUGIN, "lib/pointer.js"));

// ── 一块假屏幕和一个假窗口 ──
// 屏幕 3440×1440，菜单栏 30 高，程序坞在左边 79 宽：可用区域 79,30 起 3361×1410。
const SCREEN = { x: 0, y: 0, width: 3440, height: 1440 };
const AREA = { x: 79, y: 30, width: 3361, height: 1410 };
const BAR = { x: 0, y: 0, width: 3440, height: 30 };
const box = (a) => ({ x: a.x, y: a.y, width: a.width, height: a.height });

/**
 * @param o.menu - 应用的「窗口」菜单里有系统的摆放项
 * @param o.sibling - 「填充」「居中」同一层有「移动与调整大小」
 * @param o.fullMenu - 菜单里的全屏项："on"（退出全屏幕）、"off"（进入全屏幕）、null（没有）
 * @param o.ax - 窗口的位置、大小可写
 * @param o.minWidth / o.maxWidth - 应用限制的最小 / 最大宽度
 * @param o.lagReads - 写完以后前几次读回还是旧位置（窗口动画）
 * @param o.moveFails - 拖的时候：changed 次窗口没跟上；at 第几段起一直出错
 * @param o.stuck - 按住标题栏移动，窗口不跟着走
 * @param o.focus - 应用的焦点窗口（被对话框抢走时是 w2）
 * @param o.follow - 读界面跟着焦点走（宿主没钉住窗口时那样）
 * @param o.subrole - 窗口的 subrole（对话框）
 * @param o.bars - 应用的菜单栏窗口（每块屏幕一条）
 * @param o.screen - 窗口所在的屏幕（夹位置、大小用）
 */
function fakeWindow({ menu = true, sibling = true, fullMenu = null, ax = true, minWidth = 200, maxWidth = Infinity, lagReads = 0, moveFails = null, stuck = false, focus = "w1", follow = false, subrole = "AXStandardWindow", bars = [BAR], screen = SCREEN, bounds = { x: 500, y: 300, width: 700, height: 450 } } = {}) {
  const w = { bounds: { ...bounds }, onScreen: true, full: false, saved: null, calls: [], down: false, cursor: null, snapshot: 0, lag: 0, shown: null, focus, fullMenu, releases: 0 };
  const set = (b) => {
    w.shown = { ...w.bounds };
    w.bounds = b;
    w.lag = lagReads;
  };
  const clampPos = (x, y) => ({ x: Math.max(screen.x - w.bounds.width + 40, Math.min(screen.x + screen.width - 40, x)), y: Math.max(screen.y + 30, Math.min(screen.y + screen.height - 30, y)) });
  const clampSize = (width, height) => ({
    width: Math.max(minWidth, Math.min(maxWidth, screen.x + screen.width - Math.max(screen.x, w.bounds.x), width)),
    height: Math.max(100, Math.min(screen.y + screen.height - w.bounds.y, height)),
  });
  // w.appItems：换掉应用菜单里的项（[编号, 名字]）；w.fileItems：「文件」菜单里多出来的项；w.noFileMenu：没有「文件」菜单。
  const menus = (details = false) => [
    '- [10] AXMenuBar',
    '  - [30] AXMenuBarItem "Apple"',
    '    - [31] AXMenu',
    '      - [32] AXMenuItem "退出登录"',
    // w.quitIdents：系统标识是退出类的菜单项（标识只在带 details 读时有）；名字故意不像退出。
    ...(w.quitIdents ? [`      - [44] AXMenuItem "结束运行"${details ? ' id="_forceQuitRequested:"' : ""}`, `      - [45] AXMenuItem "结束面板…"${details ? ' id="_forceQuitPanelRequested:"' : ""}`] : []),
    // w.systemIdents：让整台电脑关机的菜单项；w.goneOnDetails：带 details 再读时这一项不见了（菜单变了）。
    ...(w.systemIdents && !(details && w.goneOnDetails) ? [`      - [47] AXMenuItem "离开这台"${details ? ' id="_shutDownRequested:"' : ""}`] : []),
    '  - [33] AXMenuBarItem "文本"',
    '    - [34] AXMenu',
    ...(w.appItems ?? [[35, "隐藏文本"], [36, "退出文本"]]).map(([n, name]) => `      - [${n}] AXMenuItem "${name}"`),
    ...(w.quitIdents ? [`      - [46] AXMenuItem "留着窗口离开"${details ? ' id="NSAlternateQuitMenuItem"' : ""}`] : []),
    ...(w.noFileMenu ? [] : [
      '  - [37] AXMenuBarItem "文件"',
      '    - [38] AXMenu',
      '      - [39] AXMenuItem "关闭"',
      ...(w.fileItems ?? []).map(([n, name]) => `      - [${n}] AXMenuItem "${name}"`),
    ]),
    ...(menu ? [
      '  - [11] AXMenuBarItem "窗口"',
      '    - [12] AXMenu',
      '      - [13] AXMenuItem "最小化"',
      '      - [14] AXMenuItem "填充"',
      '      - [15] AXMenuItem "居中"',
      ...(sibling ? [
        '      - [16] AXMenuItem "移动与调整大小"',
        '        - [17] AXMenu',
        '          - [18] AXMenuItem "左侧"',
        '          - [19] AXMenuItem "右侧"',
      ] : []),
    ] : []),
    ...(w.fullMenu ? ['  - [20] AXMenuBarItem "显示"', '    - [21] AXMenu', `      - [22] AXMenuItem "${w.fullMenu === "on" ? "退出全屏幕" : "进入全屏幕"}"`] : []),
  ];
  // w.modal：要不要保存的是单独弹出的对话框窗口（w3），不是窗口上的表单。
  const close = () => { if (w.dirty && w.modal) w.modalUp = true; else if (w.dirty) w.sheet = true; else if (w.slowClose) w.closingReads = w.slowClose; else w.closed = true; };
  const half = (side) => {
    const width = Math.floor(AREA.width / 2);
    return { x: side === "left" ? AREA.x : AREA.x + AREA.width - width, y: AREA.y, width, height: AREA.height };
  };
  const menuEffect = {
    // 全屏的窗口系统不让最小化、贴边（菜单项没反应）。
    13: () => { if (!w.full) w.onScreen = false; },
    14: () => set({ ...AREA }),
    15: () => set({ x: AREA.x + Math.round((AREA.width - w.bounds.width) / 2), y: AREA.y + Math.round((AREA.height - w.bounds.height) / 2), width: w.bounds.width, height: w.bounds.height }),
    18: () => { if (!w.full) set(half("left")); },
    19: () => { if (!w.full) set(half("right")); },
    32: () => { w.loggedOut = true; },
    47: () => { w.shutDown = true; },
    35: () => { w.hidden = true; },
    36: () => { if (w.dirty) w.sheet = true; else w.quitted = true; },
    39: () => close(),
    // 要不要保存的表单里的「不存储」「存储」。
    8: () => { if (!w.sheet) return; w.sheet = false; w.dirty = false; w.closed = true; w.discarded = true; },
    9: () => { if (!w.sheet) return; w.sheet = false; w.dirty = false; w.closed = true; },
    51: () => { if (!w.modalUp) return; w.modalUp = false; w.dirty = false; w.closed = true; w.discarded = true; },
  };
  const tree = (menusToo, details = false) => {
    w.snapshot += 1;
    const at = (b) => (details ? ` bounds=[${b.join(",")}]` : "");
    if (w.sheet) {
      // 表单和它的按钮（带 details 读时有屏幕上的位置）。
      const sx = w.bounds.x + 200;
      const sy = w.bounds.y + 30;
      return [
        `- [1] AXWindow subrole=${subrole} "文稿" actions=["AXRaise"]${at([w.bounds.x, w.bounds.y, w.bounds.width, w.bounds.height])}`,
        '  - [2] AXButton subrole=AXCloseButton actions=["AXPress"]',
        `  - [5] AXSheet "要存储吗"${at([sx, sy, 400, 150])}`,
        `    - [8] AXButton "不存储" actions=["AXPress"]${at([sx + 20, sy + 100, 100, 30])}`,
        `    - [9] AXButton "存储" actions=["AXPress"]${at([sx + 260, sy + 100, 100, 30])}`,
        '  - [4] AXTextArea valueWritable=true = "正文"',
        ...(menusToo ? menus(details) : []),
      ].join("\n");
    }
    return [
      w.noWindowId ? `- AXWindow subrole=${subrole} "文稿"` : `- [1] AXWindow subrole=${subrole} "文稿" actions=["AXRaise"]`,
      // 标签页上的关闭按钮：挂得更深，不是关窗口的。
      ...(w.tabClose ? ['  - [6] AXTabGroup', '    - [7] AXButton subrole=AXCloseButton actions=["AXPress"]'] : []),
      ...(w.noCloseButton ? [] : [`  - [2] AXButton subrole=AXCloseButton actions=["AXPress"]${at([w.bounds.x + 8, w.bounds.y + 4, 14, 16])}`]),
      '  - [3] AXButton subrole=AXMinimizeButton actions=["AXPress"]',
      '  - [4] AXTextArea valueWritable=true = "正文"',
      ...(menusToo ? menus(details) : []),
    ].join("\n");
  };
  const listed = () => {
    let b = w.bounds;
    // 关得慢：再读这么多次才从列表里消失。
    if (w.closingReads > 0 && --w.closingReads === 0) w.closed = true;
    if (w.lag > 0 && w.shown) { w.lag -= 1; b = w.shown; }
    return [
      ...(w.overlay ? [{ windowId: "wm", appName: "文本", title: "浮层", bounds: { ...b }, isOnScreen: true, onCurrentSpace: true }] : []),
      ...(w.closed || w.quitted ? [] : [{ windowId: "w1", appName: "文本", title: w.title ?? "文稿", bounds: { ...b }, isOnScreen: w.onScreen && !w.hidden, onCurrentSpace: true }]),
      // 抢了焦点的对话框。
      // w.popped：这一批里应用新弹出来的窗口（之前没有），焦点在它上面、读界面跟着它。
      ...(focus !== "w1" || follow || w.popped ? [{ windowId: "w2", appName: "文本", title: w.w2Title ?? "提示", bounds: { x: 900, y: 500, width: 400, height: 200 }, isOnScreen: true, onCurrentSpace: true }] : []),
      // 单独弹出的存盘框。
      ...(w.modalUp ? [{ windowId: "w3", appName: "文本", title: "", bounds: { x: 900, y: 400, width: 400, height: 200 }, isOnScreen: true, onCurrentSpace: true }] : []),
      // 应用的菜单栏窗口：每块屏幕顶上一条。
      ...bars.map((bb, i) => ({ windowId: `m${i}`, appName: "文本", title: "", bounds: { ...bb }, isOnScreen: false, onCurrentSpace: null })),
    ];
  };
  const notWritable = (attr) => Object.assign(new Error(`${attr} is not writable on this element`), { code: "INVALID_ARGUMENT" });
  w.call = async (method, params = {}) => {
    w.calls.push(method === "performAction" ? `${method}:${params.action}` : method === "invoke" ? `invoke:${params.elementId}` : method === "toggleMouse" ? `toggleMouse:${params.direction}` : method);
    switch (method) {
      case "getApp": return { appHandle: "app-1", name: params.selector, running: true };
      case "activate": return { dispatched: true, foregroundChanged: false };
      case "show": return { dispatched: true, windowId: "w1" };
      case "listWindows": if (w.quitted) throw Object.assign(new Error("app gone"), { code: "APP_UNAVAILABLE" }); return listed();
      case "listApps": return w.appsList ? w.appsList() : [{ id: "a1", identity: "com.example.text", displayName: "文本", isRunning: !w.quitted }, { id: "a2", identity: "com.example.other", displayName: "别的", isRunning: true }];
      case "getState": {
        const read = params.windowId ?? (w.overlay ? "wm" : follow || w.popped ? w.focus : "w1");
        w.readIds = [...(w.readIds ?? []), read];
        // 盖在上面的水印浮层（w.overlay）：和窗口一样大、有标题，里面一个能点的东西都没有。
        if (read === "wm") return { appHandle: "app-1", windowId: "wm", focusedWindowId: w.focus, snapshotId: `s${++w.snapshot}`, tree: '- AXWindow "浮层"\n  - AXGroup "浮层"\n    - AXGroup "内容"', windows: listed(), truncated: false };
        if (read === "w3") {
          if (w.w3Error) throw Object.assign(new Error("read failed"), { code: w.w3Error });
          if (!w.modalUp) throw Object.assign(new Error("no window"), { code: "WINDOW_NOT_FOUND" });
          return { appHandle: "app-1", windowId: "w3", focusedWindowId: "w3", snapshotId: `s${++w.snapshot}`, tree: '- [50] AXWindow subrole=AXDialog "要存储吗"\n  - [51] AXButton "不存储" actions=["AXPress"]\n  - [52] AXButton "存储" actions=["AXPress"]', windows: listed(), truncated: false };
        }
        if (params.details === true) w.detailReads = (w.detailReads ?? 0) + 1;
        const t = tree(params.includeMenus === true, params.details === true);
        return { appHandle: "app-1", windowId: read, focusedWindowId: w.focus, snapshotId: `s${w.snapshot}`, tree: t, windows: listed(), truncated: false };
      }
      case "click":
      case "invoke": {
        const f = menuEffect[params.elementId];
        if (f) { f(); return { dispatched: true }; }
        if (params.elementId === "3") { if (!w.full) w.onScreen = false; return { dispatched: true }; }
        if (params.elementId === "2") { close(); return { dispatched: true }; }
        return { dispatched: false };
      }
      case "performAction": {
        const a = params.action;
        if (a === "AXRaise") return { dispatched: true };
        const m = /^AXWindow\.(\w+)\.Set$/.exec(a);
        if (!m) return { dispatched: false };
        if (!ax) throw notWritable(m[1]);
        const v = params.argument;
        w.onSet?.(m[1], v);
        if (w.frozen) return { dispatched: true };
        // 全屏的窗口写位置、大小没用。
        if (w.full && (m[1] === "AXPosition" || m[1] === "AXSize")) return { dispatched: true };
        if (m[1] === "AXPosition") set({ ...w.bounds, ...clampPos(v.x, v.y) });
        else if (m[1] === "AXSize") set({ ...w.bounds, ...clampSize(v.width, v.height) });
        else if (m[1] === "AXMinimized") { if (!w.full) w.onScreen = !v; }
        else if (m[1] === "AXFullScreen") {
          if (v && !w.full) { w.saved = { ...w.bounds }; set({ ...SCREEN }); w.full = true; if (w.fullMenu) w.fullMenu = "on"; }
          else if (!v && w.full) { set(w.saved); w.full = false; if (w.fullMenu) w.fullMenu = "off"; }
        }
        return { dispatched: true };
      }
      case "mouseMove": {
        // 按着拖的时候：窗口还没跟上（moveFails.changed 次）、或者别的错（moveFails.at 第几段起一直错）。
        if (w.down && moveFails) {
          w.moves = (w.moves ?? 0) + 1;
          if (moveFails.changed > 0) { moveFails.changed -= 1; throw Object.assign(new Error("Window display and accessibility bounds disagree"), { code: "WINDOW_CHANGED" }); }
          if (moveFails.at && w.moves >= moveFails.at) throw Object.assign(new Error("helper went away"), { code: "NATIVE_IO" });
        }
        if (w.down) w.onMove?.();
        // 窗口里的点（千分比）→ 屏幕上的点：按窗口现在的位置算。按着的时候窗口跟着鼠标走。
        const gx = w.bounds.x + (params.x / 1000) * w.bounds.width;
        const gy = w.bounds.y + (params.y / 1000) * w.bounds.height;
        if (w.down && w.cursor && !stuck) {
          const p = clampPos(w.bounds.x + gx - w.cursor.x, w.bounds.y + gy - w.cursor.y);
          // 窗口跟得慢：头一段之后前几次读到的还是原位。
          if (w.dragLag) { w.shown = { ...w.bounds }; w.lag = w.dragLag; w.dragLag = 0; }
          w.bounds = { ...w.bounds, ...p };
        }
        w.cursor = { x: gx, y: gy };
        return { dispatched: true, hoverRoute: "system-pointer", systemPointerMoved: true };
      }
      case "toggleMouse":
        // 带窗口编号的松开被拒（窗口刚好关了、换了）。
        if (params.direction === "up" && params.windowId && w.releaseFails) throw Object.assign(new Error("release refused"), { code: w.releaseFails === true ? "WINDOW_NOT_FOUND" : w.releaseFails });
        // 按下没发出去（应用不在前台、用户在用）。
        if (params.direction === "down" && w.downRefused) throw Object.assign(new Error("refused"), { code: w.downRefused });
        w.down = params.direction === "down";
        if (!w.down) w.releases += 1;
        // 按下发出去了，回话没回来（超时）。
        if (w.down && w.downFails) throw Object.assign(new Error("timed out"), { code: "NATIVE_TIMEOUT" });
        return { dispatched: true };
      case "pressKey":
        w.keys = [...(w.keys ?? []), params];
        w.calls.push(`key:${(params.modifiers ?? []).join("+")}+${params.key}`);
        w.onKey?.(params);
        return { dispatched: true };
      default:
        throw new Error(`fake window: ${method}`);
    }
  };
  return w;
}

/** 已经全屏的假窗口：铺满整块屏幕，菜单里是「退出全屏幕」，退出后回到 500,300 700×450。 */
function fullWindow(opts = {}) {
  const w = fakeWindow({ fullMenu: "on", ...opts });
  w.full = true;
  w.saved = { x: 500, y: 300, width: 700, height: 450 };
  w.bounds = { ...SCREEN };
  return w;
}

/** placeWindow 要的 io：读界面、按菜单、等（假时钟）。call 和驱动一样：中止了就不发；release 不跟着中止。 */
function ioFor(w, extra = {}) {
  let t = 0;
  let current = null;
  const signal = extra.signal;
  const call = async (method, params) => {
    signal?.throwIfAborted();
    return w.call(method, params);
  };
  const read = async ({ menus = false, details = false } = {}) => {
    const v = await call("getState", { appHandle: "app-1", ...(menus ? { includeMenus: true } : {}), ...(details ? { details: true } : {}) });
    const p = parseTree(v.tree);
    p.snapshotId = v.snapshotId;
    p.windows = v.windows;
    p.focusedWindowId = v.focusedWindowId;
    p.readWindowId = v.windowId;
    current = p;
    return p;
  };
  return {
    call,
    read,
    readWindow: async (windowId) => {
      const v = await call("getState", { appHandle: "app-1", windowId });
      const p = parseTree(v.tree);
      p.readWindowId = windowId;
      return p;
    },
    release: (params) => w.call("toggleMouse", params),
    restore: (method, params) => w.call(method, params),
    target: (row) => ({ appHandle: "app-1", windowId: current.readWindowId, snapshotId: current.snapshotId, elementId: row.id }),
    findMenu,
    front: async () => { w.fronted = (w.fronted ?? 0) + 1; },
    busy: () => false,
    busyError: () => new Error("用户在忙"),
    isBusy: (error) => /USER_ACTIVE|INPUT_GAP_TIMEOUT/.test(String(error?.code ?? "")),
    sleep: async (ms, s) => { s?.throwIfAborted(); t += ms; },
    now: () => t,
    appHandle: "app-1",
    windowId: "w1",
    platform: "macos",
    appInfo: { name: "文本", bundleId: "com.example.text" },
    ...extra,
  };
}

// ── 指令 ──
test("window: parses actions, Chinese and English names, move / size numbers; rejects junk", () => {
  assert.deepEqual(parseWindow("右半"), { action: "right" });
  assert.deepEqual(parseWindow("left"), { action: "left" });
  assert.deepEqual(parseWindow("铺满"), { action: "fill" });
  assert.deepEqual(parseWindow("退出全屏"), { action: "unfull" });
  assert.deepEqual(parseWindow("移到 100 80"), { action: "move", x: 100, y: 80 });
  assert.deepEqual(parseWindow("size 1200x800"), { action: "size", x: 1200, y: 800 });
  assert.deepEqual(parseWindow("大小 1200, 800"), { action: "size", x: 1200, y: 800 });
  assert.match(parseWindow("").error, /window 右半/);
  assert.match(parseWindow("飞起来").error, /不认识「飞起来」/);
  assert.match(parseWindow("移到 100").error, /两个数/);
  assert.match(parseWindow("大小 10 10").error, /至少/);
  assert.match(parseWindow("右半 一点").error, /不用再写别的/);
  const c = parseLine("window 右半");
  assert.equal(c.verb, "window");
  assert.equal(c.action, "right");
  const s = parseScript("window 左半\nwindow 移到 0 0");
  assert.equal(s.errors.length, 0);
  assert.deepEqual(s.commands.map((x) => x.action), ["left", "move"]);
  assert.equal(narrate(parseLine("window 右半")), "窗口贴右半屏");
});

test("key: Fn combos are refused (dictation / emoji); fn+delete and fn+arrows become the keys they stand for", () => {
  for (const k of ["key fn+ctrl+right", "key fn", "key ctrl+fn+f", "key globe+f", "key fn+e", "key fn+cmd+left"]) {
    assert.equal(parseLine(k).error, FN_REASON, k);
  }
  assert.match(FN_REASON, /window/);
  const pick = (c) => ({ key: c.key, modifiers: c.modifiers });
  assert.deepEqual(pick(parseLine("key fn+delete")), { key: "forwarddelete", modifiers: [] });
  assert.deepEqual(pick(parseLine("key fn+left")), { key: "home", modifiers: [] });
  assert.deepEqual(pick(parseLine("key fn+right")), { key: "end", modifiers: [] });
  assert.deepEqual(pick(parseLine("key fn+up")), { key: "pageup", modifiers: [] });
  assert.deepEqual(pick(parseLine("key fn+shift+down")), { key: "pagedown", modifiers: ["shift"] });
  assert.equal(parseLine("key ctrl+right").error, undefined);
  const bad = parseScript("window 右半\nkey fn+ctrl+right");
  assert.equal(bad.errors.length, 1);
  // 模型自己调的单步 cua、程序里的按键也一样。
  assert.equal(gateRawCua({ method: "pressKey", params: { appHandle: "a", key: "right", modifiers: ["fn", "control"] } }), FN_REASON);
  assert.equal(gateRawCua({ method: "sendKeyEvent", params: { appHandle: "a", key: "fn", direction: "down" } }), FN_REASON);
  assert.equal(gateRawCua({ method: "pressKey", params: { appHandle: "a", key: "right", modifiers: ["control"] } }), null);
  assert.equal(gateCuaCode({ code: "await w.pressKey({ key: 'right', modifiers: ['fn', 'control'] })" }), FN_REASON);
  assert.equal(gateCuaCode({ code: "await w.pressKey({ key: 'right', modifiers: ['control'] })" }), null);
});

test("targetIn / reached: halves, fill, center keep the size; tolerance", () => {
  assert.deepEqual(targetIn(AREA, "left", null), { x: 79, y: 30, width: 1680, height: 1410 });
  assert.deepEqual(targetIn(AREA, "right", null), { x: 1760, y: 30, width: 1680, height: 1410 });
  assert.deepEqual(targetIn(AREA, "fill", null), AREA);
  assert.deepEqual(targetIn(AREA, "center", { width: 700, height: 450 }), { x: 79 + 1331, y: 30 + 480, width: 700, height: 450 });
  assert.equal(reached({ x: 101, y: 79, width: 700, height: 450 }, { x: 100, y: 80 }), true);
  assert.equal(reached({ x: 120, y: 80, width: 700, height: 450 }, { x: 100, y: 80 }), false);
});

// ── 第一条路：系统菜单 ──
test("menu route: right half goes through 窗口 › 移动与调整大小 › 右侧, bounds read back", async () => {
  const w = fakeWindow();
  const r = await placeWindow({ action: "right" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(w.calls.includes("invoke:19"), w.calls.join(","));
  assert.ok(!w.calls.some((c) => /AXPosition|AXSize/.test(c)), "menu worked: no attribute writes");
  assert.deepEqual(w.bounds, { x: 1760, y: 30, width: 1680, height: 1410 });
  assert.match(r.note, /贴右半屏了：现在 1760,30 起 1680×1410/);
});

test("menu route waits for the window animation before reading back", async () => {
  const w = fakeWindow({ lagReads: 3 });
  const r = await placeWindow({ action: "left" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.match(r.note, /79,30 起 1680×1410/);
});

test("menu route: pressed but the window was already there → done, no attribute writes", async () => {
  const w = fakeWindow();
  const io = ioFor(w);
  await placeWindow({ action: "fill" }, io);
  w.calls.length = 0;
  const r = await placeWindow({ action: "fill" }, io);
  assert.equal(r.ok, true, r.note);
  assert.match(r.note, /本来就铺满屏幕/);
  assert.ok(!w.calls.some((c) => /\.Set$/.test(c)), w.calls.join(","));
});

test("menu route: 填充 / 居中 without the system's 移动与调整大小 next to them are the app's own items → not pressed", async () => {
  const w = fakeWindow({ sibling: false });
  const r = await placeWindow({ action: "fill" }, ioFor(w));
  assert.ok(!w.calls.includes("invoke:14"), w.calls.join(","));
  assert.equal(r.ok, true, r.note); // 属性路线做的
  assert.ok(w.calls.includes("performAction:AXWindow.AXSize.Set"));
});

test("focus taken by a dialog: menu skipped (it would act on the dialog), attributes written on the chosen window", async () => {
  const w = fakeWindow({ focus: "w2" });
  const r = await placeWindow({ action: "right" }, ioFor(w));
  assert.ok(!w.calls.some((c) => c.startsWith("invoke:")), w.calls.join(","));
  assert.equal(r.ok, true, r.note);
  assert.deepEqual(w.bounds, { x: 1720, y: 30, width: 1720, height: 1410 });
});

test("the window being read switches to another one mid-way → stop, nothing written, says so", async () => {
  const w = fakeWindow({ follow: true });
  const io = ioFor(w, { windowId: null });
  // 第一次读是 w1；之后焦点到了对话框，宿主读的就是对话框。
  const read0 = io.read;
  let n = 0;
  io.read = async (opts) => { n += 1; if (n === 2) w.focus = "w2"; return read0(opts); };
  const r = await placeWindow({ action: "right" }, io);
  assert.equal(r.ok, false);
  assert.match(r.note, /要摆的窗口变了/);
  assert.ok(!w.calls.some((c) => /\.Set$|^invoke:/.test(c)), w.calls.join(","));
});

test("minimize: menu first; a full-screen window leaves full screen first, then minimizes; unknown state still tries", async () => {
  let w = fakeWindow();
  let r = await placeWindow({ action: "min" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(w.calls.includes("invoke:13"));
  assert.equal(w.onScreen, false);
  // 不像全屏：不先读菜单查全屏，直接提到最前按菜单（菜单是焦点窗口的）。
  assert.deepEqual(w.calls.slice(0, 3), ["getState", "performAction:AXRaise", "getState"]);
  w = fullWindow();
  r = await placeWindow({ action: "min" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.match(r.note, /^先退出了全屏，窗口最小化了/);
  assert.ok(w.calls.indexOf("performAction:AXFullScreen.Set") < w.calls.indexOf("invoke:13"));
  assert.equal(w.full, false);
  assert.equal(w.onScreen, false);
  // 窗口顶着屏幕最上沿、菜单里看不出全不全屏：不预先拒绝。
  w = fakeWindow({ bounds: { x: 0, y: 0, width: 3440, height: 1440 } });
  r = await placeWindow({ action: "min" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
});

test("full screen first: right half / center / avoid leave full screen, then work from the window's unfull size", async () => {
  let w = fullWindow();
  let r = await placeWindow({ action: "right" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.match(r.note, /^先退出了全屏，窗口贴右半屏了/);
  assert.deepEqual(w.bounds, { x: 1760, y: 30, width: 1680, height: 1410 });
  w = fullWindow();
  r = await placeWindow({ action: "center" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.equal(w.bounds.width, 700, "centered at the unfull size");
  w = fullWindow({ menu: false });
  r = await placeWindow({ action: "avoid", other: "别的" }, ioFor(w, { screenWindows: screenOf(w, [{ owner: "别的", x: 400, y: 200, width: 1000, height: 800 }], 1) }));
  assert.equal(r.ok, true, r.note);
  assert.deepEqual(w.bounds, { x: 1400, y: 300, width: 700, height: 450 });
  // 全屏、要的不是这些（前台、关闭）：不动全屏。
  w = fullWindow();
  r = await placeWindow({ action: "front" }, ioFor(w, { frontNow: async () => "same", screenWindows: screenOf(w) }));
  assert.ok(!w.calls.includes("performAction:AXFullScreen.Set"));
});

test("full-screen check only when it looks full: a normal window reads the menus once; a full one the cheap check misses is caught after the first try", async () => {
  const counted = (w) => {
    const base = w.call;
    w.menuReads = 0;
    w.call = async (method, params = {}) => { if (method === "getState" && params.includeMenus) w.menuReads += 1; return base(method, params); };
    return w;
  };
  // 普通窗口贴右半：只有按菜单那一次读菜单。
  let w = counted(fakeWindow());
  let r = await placeWindow({ action: "right" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.equal(w.menuReads, 1);
  // 全屏、但读不到菜单栏窗口（便宜判断看不出）：先照做，没做成再查全屏，退出全屏后再做一遍。
  w = counted(fullWindow({ bars: [] }));
  r = await placeWindow({ action: "min" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.match(r.note, /^先退出了全屏，窗口最小化了/);
  assert.equal(w.onScreen, false);
  // 普通窗口真没做成（最小化不了）：回头查一次全屏，不是全屏就照旧报原来的原因。
  w = counted(fakeWindow({ menu: false, ax: false }));
  w.full = true; // 最小化没反应，但菜单里看不出全屏
  w.fullMenu = "off";
  r = await placeWindow({ action: "min" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.doesNotMatch(r.note, /先退出了全屏/);
});

test("full screen first: still full after asking → stops without minimizing; window number changed → picked up again", async () => {
  let w = fullWindow();
  w.frozen = true;
  let r = await placeWindow({ action: "min" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /还是全屏，没接着做/);
  assert.ok(!w.calls.includes("invoke:13") && !w.calls.includes("performAction:AXMinimized.Set"));
  // 退出全屏后系统给了新的窗口编号（w1 → w9）。
  w = fullWindow();
  const base = w.call;
  let renamed = false;
  w.call = async (method, params = {}) => {
    if (method === "performAction" && params.action === "AXWindow.AXFullScreen.Set" && params.argument === false) renamed = true;
    const v = await base(method, renamed && params.windowId === "w9" ? { ...params, windowId: "w1" } : params);
    if (!renamed) return v;
    const rename = (x) => (x?.windowId === "w1" ? { ...x, windowId: "w9" } : x);
    if (method === "listWindows") return v.map(rename);
    if (method === "getState") return { ...v, windowId: v.windowId === "w1" ? "w9" : v.windowId, focusedWindowId: v.focusedWindowId === "w1" ? "w9" : v.focusedWindowId, windows: v.windows.map(rename) };
    return v;
  };
  r = await placeWindow({ action: "min" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.equal(w.onScreen, false);
});

// ── 第二条路：窗口属性 ──
test("AX route: no system menu → measure the screen by clamping, left edge from that screen's menu bar; measured every time", async () => {
  const w = fakeWindow({ menu: false });
  const io = ioFor(w);
  const r = await placeWindow({ action: "left" }, io);
  assert.equal(r.ok, true, r.note);
  assert.match(r.note, /屏幕可用区域 0,30 起 3440×1410/);
  assert.deepEqual(w.bounds, { x: 0, y: 30, width: 1720, height: 1410 });
  // 不记：下一次（哪怕同一个窗口）再量一次。
  const huge = () => w.calls.filter((c) => c === "performAction:AXWindow.AXSize.Set").length;
  const n = huge();
  const r2 = await placeWindow({ action: "right" }, io);
  assert.equal(r2.ok, true, r2.note);
  assert.ok(huge() - n >= 3, "measured again (two big pulls + the final size)");
  assert.deepEqual(w.bounds, { x: 1720, y: 30, width: 1720, height: 1410 });
});

test("AX route on a second screen: left edge and top come from that screen's menu bar", async () => {
  const right = { x: 3440, y: 0, width: 1920, height: 1080 };
  const w = fakeWindow({ menu: false, bars: [BAR, { x: 3440, y: 0, width: 1920, height: 30 }], screen: right, bounds: { x: 4000, y: 300, width: 700, height: 450 } });
  const r = await placeWindow({ action: "right" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.match(r.note, /屏幕可用区域 3440,30 起 1920×1050/);
  assert.deepEqual(w.bounds, { x: 3440 + 960, y: 30, width: 960, height: 1050 });
});

test("AX route: the app caps the size (max width 1200, already 1200 wide) → the edge moves with the window, not trusted, put back", async () => {
  const start = { x: 500, y: 300, width: 1200, height: 450 };
  const w = fakeWindow({ menu: false, maxWidth: 1200, bounds: start });
  const r = await placeWindow({ action: "left" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /最大尺寸/);
  assert.deepEqual(w.bounds, start);
});

test("AX route: a window already filling the screen still measures (the edges stay put when nudged)", async () => {
  const w = fakeWindow({ menu: false, bounds: { x: 0, y: 30, width: 3440, height: 1410 } });
  const r = await placeWindow({ action: "left" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.deepEqual(w.bounds, { x: 0, y: 30, width: 1720, height: 1410 });
});

test("AX route: a measurement that doesn't fit the screen's menu bar → put back and say it can't be measured", async () => {
  // 菜单栏只有 1000 宽，量到的右边是 3440：对不上。
  const w = fakeWindow({ menu: false, bars: [{ x: 0, y: 0, width: 1000, height: 30 }] });
  const r = await placeWindow({ action: "left" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /量出来的屏幕大小不对/);
  assert.deepEqual(w.bounds, { x: 500, y: 300, width: 700, height: 450 });
});

test("AX route: stopped while measuring → the window is put back (not tied to the stop) before the error goes up", async () => {
  const start = { x: 500, y: 300, width: 700, height: 450 };
  const w = fakeWindow({ menu: false, bounds: start });
  const ac = new AbortController();
  w.onSet = (attr, v) => { if (attr === "AXSize" && v.width > 10000) ac.abort(new Error("用户停下")); };
  const restored = [];
  await assert.rejects(placeWindow({ action: "left" }, ioFor(w, { signal: ac.signal, restore: (m, p) => { restored.push(p.action); return w.call(m, p); } })));
  assert.ok(restored.length >= 2, restored.join(","));
  assert.deepEqual(w.bounds, start);
});

test("AX route: move and size write the attributes directly", async () => {
  const w = fakeWindow({ menu: false });
  let r = await placeWindow({ action: "move", x: 200, y: 150 }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.deepEqual(w.bounds, { x: 200, y: 150, width: 700, height: 450 });
  r = await placeWindow({ action: "size", x: 1200, y: 800 }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.deepEqual(w.bounds, { x: 200, y: 150, width: 1200, height: 800 });
  assert.ok(!w.calls.some((c) => c.startsWith("toggleMouse")), "no real mouse when attributes work");
});

test("bounds check: the app limits the size → not reported as done, says why and where it is", async () => {
  const w = fakeWindow({ menu: false, minWidth: 800 });
  const r = await placeWindow({ action: "size", x: 400, y: 300 }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /窗口大小被限制了/);
  assert.match(r.note, /现在 500,300 起 800×300/);
});

test("bounds check: already there → ok without writing", async () => {
  const w = fakeWindow({ menu: false });
  const r = await placeWindow({ action: "move", x: 500, y: 300 }, ioFor(w));
  assert.equal(r.ok, true);
  assert.match(r.note, /本来就在这儿/);
  assert.ok(!w.calls.some((c) => /\.Set$/.test(c)));
});

test("fullscreen: attribute on and off; the menu tells when it already is", async () => {
  let w = fakeWindow();
  let r = await placeWindow({ action: "full" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.deepEqual(w.bounds, SCREEN);
  r = await placeWindow({ action: "unfull" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.deepEqual(w.bounds, { x: 500, y: 300, width: 700, height: 450 });
  w = fakeWindow({ fullMenu: "off" });
  r = await placeWindow({ action: "unfull" }, ioFor(w));
  assert.equal(r.ok, true);
  assert.match(r.note, /本来就不是全屏/);
  assert.ok(!w.calls.some((c) => /FullScreen/.test(c)));
});

// ── 第三条路：真实鼠标拖标题栏 ──
test("drag route: attributes not writable → press the title bar, walk the window out step by step, release", async () => {
  const w = fakeWindow({ menu: false, ax: false });
  const r = await placeWindow({ action: "move", x: 1500, y: 100 }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(near(w.bounds.x, 1500) && near(w.bounds.y, 100), JSON.stringify(w.bounds));
  assert.equal(w.down, false, "mouse released");
  // 往外挪了一千多点，比窗口还宽：靠一段段挪，不是一次拖。
  assert.ok(w.calls.filter((c) => c === "mouseMove").length > 10);
});

test("drag route: the window lags behind the pointer → that step waits and tries again", async () => {
  const w = fakeWindow({ menu: false, ax: false, moveFails: { changed: 2 } });
  const r = await placeWindow({ action: "move", x: 800, y: 300 }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(near(w.bounds.x, 800), JSON.stringify(w.bounds));
});

test("drag route: an error mid-drag still releases the mouse button", async () => {
  const w = fakeWindow({ menu: false, ax: false, moveFails: { at: 3 } });
  await assert.rejects(placeWindow({ action: "move", x: 1500, y: 300 }, ioFor(w)), /helper went away/);
  assert.equal(w.down, false, "left button released");
});

test("drag route: stopped (aborted) half way → the release still goes out, not tied to the aborted signal", async () => {
  const w = fakeWindow({ menu: false, ax: false });
  const ac = new AbortController();
  let moves = 0;
  w.onMove = () => { moves += 1; if (moves === 4) ac.abort(new Error("用户停下")); };
  await assert.rejects(placeWindow({ action: "move", x: 1500, y: 300 }, ioFor(w, { signal: ac.signal })));
  assert.equal(w.down, false, "left button released after abort");
  assert.equal(w.releases, 1);
});

test("drag route: the press went out but its answer didn't come back → still released", async () => {
  const w = fakeWindow({ menu: false, ax: false });
  w.downFails = true;
  await assert.rejects(placeWindow({ action: "move", x: 1500, y: 300 }, ioFor(w)), /timed out/);
  assert.equal(w.down, false);
  assert.equal(w.releases, 1);
});

test("drag route: the window doesn't follow the first step → release at once and stop", async () => {
  const w = fakeWindow({ menu: false, ax: false, stuck: true });
  const r = await placeWindow({ action: "move", x: 1500, y: 300 }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /窗口没跟着动/);
  assert.equal(w.calls.filter((c) => c === "mouseMove").length, 2, "grab + one step, then stop");
  assert.equal(w.down, false);
});

test("drag route: the window follows a bit late after the first step → keeps dragging", async () => {
  const w = fakeWindow({ menu: false, ax: false });
  w.dragLag = 2;
  const r = await placeWindow({ action: "move", x: 1500, y: 300 }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(near(w.bounds.x, 1500), JSON.stringify(w.bounds));
});

test("drag route: the release is refused → a moment later sent again without the window", async () => {
  const w = fakeWindow({ menu: false, ax: false });
  w.releaseFails = true;
  const r = await placeWindow({ action: "move", x: 900, y: 300 }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.equal(w.down, false);
  assert.equal(w.releases, 1);
});

test("drag route: user busy → user-busy error, no press (or released); dialogs are never dragged; stops after the total time", async () => {
  let w = fakeWindow({ menu: false, ax: false });
  await assert.rejects(placeWindow({ action: "move", x: 1500, y: 300 }, ioFor(w, { busy: () => true })), /用户在忙/);
  assert.ok(!w.calls.some((c) => c.startsWith("toggleMouse")));
  w = fakeWindow({ menu: false, ax: false });
  w.onMove = () => { throw Object.assign(new Error("keyboard"), { code: "USER_ACTIVE" }); };
  await assert.rejects(placeWindow({ action: "move", x: 1500, y: 300 }, ioFor(w)), /用户在忙/);
  assert.equal(w.down, false);
  w = fakeWindow({ menu: false, ax: false, subrole: "AXDialog" });
  let r = await placeWindow({ action: "move", x: 1500, y: 300 }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /对话框不拖/);
  assert.ok(!w.calls.some((c) => c.startsWith("toggleMouse")));
  // 窗口很矮、往上挪很远：每段最多挪几点，要很多段，到总时限停下。
  w = fakeWindow({ menu: false, ax: false, bounds: { x: 500, y: 1300, width: 700, height: 100 } });
  r = await placeWindow({ action: "move", x: 500, y: 40 }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /拖得太久/);
  assert.equal(w.down, false);
});

test("drag route only moves; halves without menu or attributes fail with the reason", async () => {
  const w = fakeWindow({ menu: false, ax: false });
  const r = await placeWindow({ action: "right" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /窗口没能贴右半屏/);
  assert.match(r.note, /不让直接改位置/);
  assert.ok(!w.calls.some((c) => c.startsWith("toggleMouse")));
});

test("titleGrab skips controls in the title strip", () => {
  const win = { x: 100, y: 100, width: 1000, height: 600 };
  const t = parseTree(['- [1] AXWindow "文稿" bounds=[100,100,1000,600]', '  - [2] AXTextField "搜索" bounds=[550,100,200,28]'].join("\n"));
  const g = titleGrab(t, win);
  assert.equal(g.y, 10);
  assert.ok(g.x + 100 < 550 || g.x + 100 >= 750, JSON.stringify(g));
});

test("fullState reads the system menu", () => {
  assert.equal(fullState(parseTree('- [1] AXMenuItem "退出全屏幕"')), true);
  assert.equal(fullState(parseTree('- [1] AXMenuItem "Enter Full Screen"')), false);
  assert.equal(fullState(parseTree('- [1] AXMenuItem "填充"')), null);
});

// ── Windows ──
test("windows: not placed for now (to be tested on real machines later) — a short reason, no keys", async () => {
  const w = fakeWindow({ menu: false });
  const r = await placeWindow({ action: "left" }, ioFor(w, { platform: "windows", frontNow: async () => "same" }));
  assert.equal(r.ok, false);
  assert.match(r.note, /Windows 上暂时还不能摆窗口/);
  assert.equal(w.keys, undefined);
  assert.ok(!w.calls.some((c) => /\.Set$|toggleMouse/.test(c)));
});

// ── 放回原样、松键 ──
test("stopped while writing the final size → the window is put back before the error goes up", async () => {
  const start = { x: 500, y: 300, width: 700, height: 450 };
  const w = fakeWindow({ menu: false, bounds: start });
  const ac = new AbortController();
  w.onSet = (attr, v) => { if (attr === "AXSize" && v.width === 1720) ac.abort(new Error("用户停下")); };
  await assert.rejects(placeWindow({ action: "left" }, ioFor(w, { signal: ac.signal })));
  assert.deepEqual(w.bounds, start);
});

test("put back fails → says where it was and where it is now", async () => {
  const start = { x: 500, y: 300, width: 1200, height: 450 };
  const w = fakeWindow({ menu: false, maxWidth: 1200, bounds: start });
  // 第二次拉到最大以后窗口不听了：放不回去。
  let pulls = 0;
  w.onSet = (attr, v) => {
    if (attr === "AXSize" && v.width > 10000) pulls += 1;
    else if (pulls === 2) w.frozen = true;
  };
  const r = await placeWindow({ action: "left" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /窗口没能放回原样：原来 500,300 起 1200×450，现在 /);
});

test("drag route: the press clearly didn't go out (not in front) → no release sent", async () => {
  const w = fakeWindow({ menu: false, ax: false });
  w.downRefused = "FOREGROUND_REQUIRED";
  const r = await placeWindow({ action: "move", x: 1500, y: 300 }, ioFor(w));
  assert.equal(r.ok, false);
  assert.ok(!w.calls.includes("toggleMouse:up"), w.calls.join(","));
});

test("drag route: the release refused because the user is active → no window-less release (it would let go of the user's own button)", async () => {
  const w = fakeWindow({ menu: false, ax: false });
  w.releaseFails = "USER_ACTIVE";
  await placeWindow({ action: "move", x: 900, y: 300 }, ioFor(w));
  assert.equal(w.calls.filter((c) => c === "toggleMouse:up").length, 1);
});

// ── 驱动：一串动作（画画）的按下、松开 ──
function fakeCtx(entries, results) {
  const calls = [];
  return {
    calls,
    tools: {
      get: (name) => (entries.includes(name) ? { name } : undefined),
      execute: async (input) => {
        if (typeof input.signal?.aborted !== "boolean") throw new TypeError("no signal");
        calls.push(JSON.parse(input.calls[0].arguments));
        const r = results.shift();
        if (r instanceof Error) throw r;
        return { results: [{ result: r }], additionalContexts: [] };
      },
    },
  };
}
const failing = (code) => ({ isError: true, error: { message: code, code } });
const DOWN = { method: "toggleMouse", params: { appHandle: "a", windowId: "w", direction: "down" } };
const UP = { method: "toggleMouse", params: { appHandle: "a", windowId: "w", direction: "up" } };
const MOVE = (x) => ({ method: "mouseMove", params: { appHandle: "a", windowId: "w", x } });
const dirOf = (c) => (c.params?.direction ? `${c.params.direction}${c.params.windowId ? "" : "*"}` : c.params?.x);

test("driver batch (direct): a press refused (not in front / user active / covered) → no release", async () => {
  for (const code of ["FOREGROUND_REQUIRED", "USER_ACTIVE", "WINDOW_OBSCURED"]) {
    const ctx = fakeCtx(["cua"], [{ value: {} }, failing(code)]);
    await assert.rejects(createDriver(ctx, { agent: {} }).batch([MOVE(1), DOWN, MOVE(2), UP], UP));
    assert.deepEqual(ctx.calls.map(dirOf), [1, "down"], code);
  }
  // 按下回话没回来（超时）：照样松。
  const ctx = fakeCtx(["cua"], [{ value: {} }, failing("NATIVE_TIMEOUT"), { value: {} }]);
  await assert.rejects(createDriver(ctx, { agent: {} }).batch([MOVE(1), DOWN, MOVE(2), UP], UP));
  assert.deepEqual(ctx.calls.map(dirOf), [1, "down", "up"]);
});

test("driver batch (direct): release refused → a moment later again without the window; not when the user is active", async () => {
  let ctx = fakeCtx(["cua"], [{ value: {} }, failing("NATIVE_IO"), failing("WINDOW_NOT_FOUND"), { value: {} }]);
  await assert.rejects(createDriver(ctx, { agent: {} }).batch([DOWN, MOVE(2), UP], UP));
  assert.deepEqual(ctx.calls.map(dirOf), ["down", 2, "up", "up*"]);
  ctx = fakeCtx(["cua"], [{ value: {} }, failing("NATIVE_IO"), failing("USER_ACTIVE")]);
  await assert.rejects(createDriver(ctx, { agent: {} }).batch([DOWN, MOVE(2), UP], UP));
  assert.deepEqual(ctx.calls.map(dirOf), ["down", 2, "up"]);
});

test("driver batch (program): the run itself breaks off → the host releases once more; a press-free batch doesn't", async () => {
  let ctx = fakeCtx(["cua_run_code"], [new Error("aborted"), { value: { logs: ["{}"] } }]);
  await assert.rejects(createDriver(ctx, { agent: {} }).batch([DOWN, MOVE(2), UP], UP), /aborted/);
  assert.equal(ctx.calls.length, 2);
  assert.match(ctx.calls[1].code, /toggleMouse/);
  assert.match(ctx.calls[1].code, /\\?"up\\?"/);
  ctx = fakeCtx(["cua_run_code"], [new Error("aborted")]);
  await assert.rejects(createDriver(ctx, { agent: {} }).batch([{ method: "pressKey", params: { key: "a" } }], null), /aborted/);
  assert.equal(ctx.calls.length, 1);
});

test("driver batch (program): inside the program a refused press isn't released; a refused release is retried without the window unless the user is active", async () => {
  const { runInNewContext } = await import("node:vm");
  const ctx = fakeCtx(["cua_run_code"], [{ value: { logs: ["ok"] } }]);
  await createDriver(ctx, { agent: {} }).batch([MOVE(1), DOWN, MOVE(2), UP], UP);
  const code = ctx.calls[0].code;
  const run = async (fail) => {
    const seen = [];
    const tools = { cua: async (r) => { seen.push(dirOf(r)); const f = fail(r); if (f) throw Object.assign(new Error(f), { code: f }); } };
    await runInNewContext(`(async () => { ${code} })()`, { tools, inspect: () => {}, setTimeout }).catch(() => null);
    return seen;
  };
  assert.deepEqual(await run((r) => (r.params.direction === "down" ? "FOREGROUND_REQUIRED" : null)), [1, "down"]);
  assert.deepEqual(await run((r) => (r.params.x === 2 ? "NATIVE_IO" : r.params.direction === "up" && r.params.windowId ? "WINDOW_NOT_FOUND" : null)), [1, "down", 2, "up", "up*"]);
  assert.deepEqual(await run((r) => (r.params.x === 2 ? "NATIVE_IO" : r.params.direction === "up" ? "USER_ACTIVE" : null)), [1, "down", 2, "up"]);
});

// ── 调到前台、关窗口、隐藏、退出、让开 ──
/** 屏幕上从前到后的窗口列表（看屏程序给的那种）：这个窗口在 at 位，别的应用的窗口 others。 */
const screenOf = (w, others = [], at = 0) => () => {
  const list = others.map((o, i) => ({ id: `o${i}`, owner: o.owner, title: o.title ?? "", bounds: [o.x, o.y, o.width, o.height], layer: 0, onScreen: true }));
  if (!w.closed && !w.quitted && !w.hidden) list.splice(at, 0, { id: "w1", owner: "文本", title: "文稿", bounds: [w.bounds.x, w.bounds.y, w.bounds.width, w.bounds.height], layer: 0, onScreen: true });
  return list;
};

test("window: front / close / hide / quit / avoid parse; avoid needs the other app; pointer says the short words", () => {
  assert.deepEqual(parseWindow("前台"), { action: "front" });
  assert.deepEqual(parseWindow("关闭"), { action: "close" });
  assert.deepEqual(parseWindow("隐藏"), { action: "hide" });
  assert.deepEqual(parseWindow("退出"), { action: "quit" });
  assert.deepEqual(parseWindow("让开 别的 应用"), { action: "avoid", other: "别的 应用" });
  assert.match(parseWindow("让开").error, /window 让开 后面写/);
  assert.match(parseWindow("关闭 一下").error, /不用再写别的/);
  assert.deepEqual(["front", "close", "hide", "quit", "avoid"].map((a) => narrate(parseLine(`window ${{ front: "前台", close: "关闭", hide: "隐藏", quit: "退出", avoid: "让开 别的" }[a]}`))), ["调到前台", "关闭窗口", "隐藏", "退出", "让开"]);
  assert.equal(narrate(parseLine("window 右半")), "窗口贴右半屏");
});

test("front: activate + raise, checked against focus and the frontmost window; busy user stops it", async () => {
  let w = fakeWindow();
  let r = await placeWindow({ action: "front" }, ioFor(w, { frontNow: async () => "moved", screenWindows: screenOf(w, [{ owner: "别的", x: 0, y: 30, width: 400, height: 300 }]) }));
  assert.equal(r.ok, true, r.note);
  assert.match(r.note, /调到前台了/);
  assert.ok(w.calls.includes("performAction:AXRaise"));
  // 最前面还是别的应用。
  w = fakeWindow();
  r = await placeWindow({ action: "front" }, ioFor(w, { frontNow: async () => "same", screenWindows: screenOf(w, [{ owner: "别的", x: 0, y: 30, width: 400, height: 300 }], 1) }));
  assert.equal(r.ok, false);
  assert.match(r.note, /最前面还是「别的」/);
  // 焦点在应用的另一个窗口（对话框）上。
  w = fakeWindow({ focus: "w2" });
  r = await placeWindow({ action: "front" }, ioFor(w, { frontNow: async () => "same" }));
  assert.equal(r.ok, false);
  assert.match(r.note, /焦点在它的另一个窗口上/);
  // 系统没让切过去、用户在忙。
  r = await placeWindow({ action: "front" }, ioFor(fakeWindow(), { frontNow: async () => false }));
  assert.equal(r.ok, false);
  await assert.rejects(placeWindow({ action: "front" }, ioFor(fakeWindow(), { busy: () => true })), /用户在忙/);
});

test("close: the close button first, then 文件 › 关闭; a save prompt stops it without choosing", async () => {
  let w = fakeWindow();
  let r = await placeWindow({ action: "close" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(w.calls.includes("invoke:2"));
  assert.equal(w.closed, true);
  w = fakeWindow();
  w.noCloseButton = true;
  r = await placeWindow({ action: "close" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(w.calls.includes("invoke:39"), w.calls.join(","));
  w = fakeWindow();
  w.dirty = true;
  r = await placeWindow({ action: "close" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /要不要保存/);
  assert.ok(!w.calls.includes("invoke:39") && !w.calls.includes("pressKey"), "stopped at the prompt");
});

test("close: a slow close is waited for, never followed by the menu or ⌘W (that would close the next window); no key when not in front", async () => {
  let w = fakeWindow();
  w.slowClose = 50;
  let r = await placeWindow({ action: "close" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(!w.calls.includes("invoke:39") && !w.calls.includes("pressKey"), w.calls.join(","));
  // 没有关闭按钮、菜单里没有关闭、应用不在前台：不按 ⌘W。
  w = fakeWindow();
  w.noCloseButton = true;
  const io = ioFor(w, { frontNow: async () => false, findMenu: () => ({ error: "x" }) });
  r = await placeWindow({ action: "close" }, io);
  assert.equal(r.ok, false);
  assert.match(r.note, /没按快捷键/);
  assert.ok(!w.calls.includes("pressKey"));
});

test("hide: the app menu's 隐藏 item (never the 退出登录 one), windows no longer visible", async () => {
  const w = fakeWindow();
  const r = await placeWindow({ action: "hide" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(w.calls.includes("invoke:35"));
  assert.ok(!w.calls.includes("invoke:32"));
});

test("quit: the app menu's 退出 item, checked not running; a save prompt stops it; system apps and itself refused", async () => {
  let w = fakeWindow();
  let r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(w.calls.includes("invoke:36") && !w.calls.includes("invoke:32"));
  w = fakeWindow();
  w.dirty = true;
  r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /应用没退出：.*要不要保存/);
  for (const appInfo of [{ name: "Finder", bundleId: "com.apple.finder" }, { name: "Qiao", bundleId: "app.qiao.community" }, { name: "程序坞", bundleId: "com.apple.dock" }]) {
    w = fakeWindow();
    r = await placeWindow({ action: "quit" }, ioFor(w, { appInfo }));
    assert.equal(r.ok, false, appInfo.name);
    assert.match(r.note, /不能退出/);
    assert.ok(!w.calls.some((c) => c.startsWith("invoke:")));
  }
});

test("avoid: moves beside the covered window on the side with the most room, checked not overlapping", async () => {
  let w = fakeWindow({ menu: false });
  let r = await placeWindow({ action: "avoid", other: "别的" }, ioFor(w, { screenWindows: screenOf(w, [{ owner: "别的", x: 400, y: 200, width: 1000, height: 800 }], 1) }));
  assert.equal(r.ok, true, r.note);
  assert.deepEqual(w.bounds, { x: 1400, y: 300, width: 700, height: 450 });
  assert.match(r.note, /让开了「别的」/);
  // 那边放不下原来的宽：缩小。
  w = fakeWindow({ menu: false, bounds: { x: 500, y: 300, width: 1500, height: 450 } });
  r = await placeWindow({ action: "avoid", other: "别的" }, ioFor(w, { screenWindows: screenOf(w, [{ owner: "别的", x: 1000, y: 30, width: 2440, height: 1410 }]) }));
  assert.equal(r.ok, true, r.note);
  assert.deepEqual(w.bounds, { x: 0, y: 300, width: 1000, height: 450 });
  // 按标题找。
  w = fakeWindow({ menu: false });
  r = await placeWindow({ action: "avoid", other: "报表" }, ioFor(w, { screenWindows: screenOf(w, [{ owner: "别的", title: "月度报表", x: 400, y: 200, width: 1000, height: 800 }]) }));
  assert.equal(r.ok, true, r.note);
});

test("avoid: already clear / not found / no room → says so, or minimizes", async () => {
  let w = fakeWindow({ menu: false });
  let r = await placeWindow({ action: "avoid", other: "别的" }, ioFor(w, { screenWindows: screenOf(w, [{ owner: "别的", x: 2000, y: 30, width: 600, height: 600 }]) }));
  assert.equal(r.ok, true);
  assert.match(r.note, /本来就没挡着/);
  assert.ok(!w.calls.some((c) => /\.Set$/.test(c)));
  r = await placeWindow({ action: "avoid", other: "没有这个" }, ioFor(w, { screenWindows: screenOf(w, []) }));
  assert.equal(r.ok, false);
  assert.match(r.note, /没找到「没有这个」/);
  w = fakeWindow({ menu: false });
  r = await placeWindow({ action: "avoid", other: "别的" }, ioFor(w, { screenWindows: screenOf(w, [{ owner: "别的", x: 100, y: 100, width: 3300, height: 1300 }]) }));
  assert.equal(r.ok, true, r.note);
  assert.match(r.note, /放不下.*最小化/);
  assert.equal(w.onScreen, false);
});

test("front / quit / avoid on Windows: not yet", async () => {
  for (const spec of [{ action: "front" }, { action: "quit" }, { action: "avoid", other: "别的" }]) {
    const w = fakeWindow();
    const r = await placeWindow(spec, ioFor(w, { platform: "windows" }));
    assert.match(r.note, /Windows 上暂时还不能摆窗口/);
    assert.ok(!w.calls.some((c) => c.startsWith("invoke:")));
  }
});

test("close on Windows: the rightmost button of the window's own title bar (not a panel's); none → not yet, no key", async () => {
  const { ownCloseButton } = await import(join(PLUGIN, "lib/window.js"));
  const win = { windowId: "w1", title: "文稿", bounds: { x: 0, y: 0, width: 800, height: 600 }, isOnScreen: true };
  const tree = (lines) => ({ ...parseTree(lines.join("\n")), windows: [win], readWindowId: "w1", focusedWindowId: "w1" });
  const bar = ['- [1] AXWindow "文稿"', '  - [2] AXTitleBar bounds=[0,0,800,30]', '    - [3] AXButton "最小化" bounds=[650,0,50,30]', '    - [4] AXButton "最大化" bounds=[700,0,50,30]', '    - [5] AXButton "关闭" bounds=[750,0,50,30]', '  - [6] AXGroup', '    - [7] AXButton "关闭面板" bounds=[760,300,30,30]'];
  assert.equal(ownCloseButton(tree(bar), win, "windows")?.id, "5");
  assert.equal(ownCloseButton(tree(bar), win, "macos"), null);
  assert.equal(ownCloseButton(tree([bar[0], bar[5], bar[6]]), win, "windows"), null);
  const w = fakeWindow();
  w.noCloseButton = true;
  const r = await placeWindow({ action: "close" }, ioFor(w, { platform: "windows" }));
  assert.match(r.note, /Windows 上暂时还不能摆窗口/);
  assert.ok(!w.calls.includes("pressKey") && !w.calls.some((c) => c.startsWith("invoke:")));
});

/** 最前面的普通窗口就是 w 的屏幕（按快捷键之前的核对用）。 */
const inFront = (w) => async () => (w.closed ? [] : [{ id: "w1", layer: 0, owner: "文本", bundleId: "com.example.text", title: "文稿", bounds: { ...w.bounds } }]);

test("close: the window's own button does nothing → ⌘W on that same window; a save prompt first is seen within a second; neither works → said", async () => {
  for (const works of [true, false]) {
    const w = fakeWindow();
    const call = w.call;
    w.call = async (m, p) => { if (m === "invoke" && p.elementId === "2") { w.calls.push("invoke:2"); return { dispatched: true }; } return call(m, p); }; // 点了没反应
    if (works) w.onKey = (p) => { if (p.key === "w") w.closed = true; };
    const r = await placeWindow({ action: "close" }, ioFor(w, { frontNow: async () => "same", screenWindows: inFront(w) }));
    assert.deepEqual(w.calls.filter((c) => /^(invoke|key):/.test(c)), ["invoke:2", "key:command+w"]);
    assert.equal(r.ok, works, r.note);
    if (!works) assert.match(r.note, /按了窗口的关闭按钮、⌘W，窗口还在/);
  }
  const w = fakeWindow();
  w.dirty = true;
  const io = ioFor(w);
  const r = await placeWindow({ action: "close" }, io);
  assert.equal(r.ok, false);
  assert.match(r.note, /要不要保存/);
  assert.ok(io.now() < 1000, `${io.now()} ms`);
  assert.ok(!w.calls.includes("pressKey"), "nothing pressed on the prompt");
});

test("quit: a prompt is seen in about a second, not after the whole wait (12-22: 4.6 s of the ten)", async () => {
  const w = fakeWindow();
  w.dirty = true;
  const io = ioFor(w);
  const r = await placeWindow({ action: "quit" }, io);
  assert.equal(r.ok, false);
  assert.ok(io.now() < 1500, `${io.now()} ms`);
});

test("close / quit: only a new box with a button that can be pressed counts as a dialog — not the window being a dialog itself, not one up before, not a progress note", async () => {
  // 窗口自己就是 AXDialog：关得慢、退得慢都不报弹框。
  let w = fakeWindow({ subrole: "AXDialog" });
  w.slowClose = 50;
  let r = await placeWindow({ action: "close" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  const slowQuit = (o = {}) => {
    const x = fakeWindow(o);
    const call = x.call;
    let reads = 0;
    x.call = async (m, p) => {
      if (m === "invoke" && p.elementId === "36") { x.quitting = true; return { dispatched: true }; }
      if (x.quitting && m === "listApps" && ++reads > (o.reads ?? 12)) x.quitted = true;
      const out = await call(m, p);
      if (m === "getState" && (x.quitting || o.before)) out.tree += o.box ?? "";
      return out;
    };
    return x;
  };
  w = slowQuit({ subrole: "AXDialog" });
  r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.deepEqual([r.ok, r.note], [true, "应用退出了"]);
  // 正在同步：只有字和进度条，等它退完；带一个灰的按钮也一样。
  for (const more of ["", '\n    - [62] AXButton disabled "好"']) {
    w = slowQuit({ box: `\n  - [60] AXSheet "正在同步"\n    - AXStaticText = "请稍候"\n    - AXProgressIndicator${more}`, reads: 40 });
    r = await placeWindow({ action: "quit" }, ioFor(w));
    assert.deepEqual([r.ok, r.note], [true, "应用退出了"]);
  }
  // 一直不退：说它还在处理，不说弹了框。
  w = slowQuit({ box: '\n  - [60] AXSheet "正在同步"\n    - AXStaticText = "请稍候"', reads: 1e9 });
  r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.equal(r.dialog, undefined);
  assert.match(r.note, /还在处理/);
  // 动手前就弹着的框不算新弹的，但说一声；新弹的、有按钮的照旧停下。
  const ask = '\n  - [60] AXSheet "要存储吗"\n    - [61] AXButton "存储"';
  w = slowQuit({ box: ask, before: true, reads: 1e9 });
  r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.deepEqual([r.ok, r.dialog], [false, undefined]);
  assert.match(r.note, /原来就弹着一个对话框/);
  w = slowQuit({ box: ask, reads: 1e9 });
  r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.equal(r.dialog?.sig, "AXSheet||要存储吗");
});

test("close: a window with tabs — its button does nothing: ⌘W is not pressed (it closes a tab); no button: the plain 关闭 menu is not pressed either", async () => {
  let w = fakeWindow();
  w.tabClose = true;
  const call = w.call;
  w.call = async (m, p) => { if (m === "invoke" && p.elementId === "2") { w.calls.push("invoke:2"); return { dispatched: true }; } return call(m, p); };
  let r = await placeWindow({ action: "close" }, ioFor(w, { frontNow: async () => "same", screenWindows: inFront(w) }));
  assert.deepEqual([r.ok, w.calls.filter((c) => /^(invoke|key):|pressKey/.test(c))], [false, ["invoke:2"]]);
  assert.match(r.note, /窗口还在；窗口里有标签页/);
  w = fakeWindow();
  w.tabClose = true;
  w.noCloseButton = true;
  r = await placeWindow({ action: "close" }, ioFor(w, { frontNow: async () => "same", screenWindows: inFront(w) }));
  assert.deepEqual([r.ok, w.calls.filter((c) => /^(invoke|key):|pressKey/.test(c))], [false, []]);
  assert.match(r.note, /标签页/);
});

// ── 整条 act ──
test("act: window line runs, result line shows where the window is; Fn line blocks the batch", async () => {
  const w = fakeWindow();
  let t = 0;
  const runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; } });
  const out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "window 右半" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /贴右半屏了/);
  assert.deepEqual(w.bounds, { x: 1760, y: 30, width: 1680, height: 1410 });
  const bad = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "key fn+ctrl+right" });
  assert.equal(bad.ok, false);
  assert.match(bad.text, /不按 Fn/);
});

test("act: an overlay window read first (no controls, same size, focused) is skipped — window 前台 / 右半 work on the main window", async () => {
  // 屏幕上最前面先是浮层，再是主窗口（浮层跟着应用一起上来）。
  const screen = (w) => () => [
    { id: "wm", owner: "文本", title: "浮层", bounds: [w.bounds.x, w.bounds.y, w.bounds.width, w.bounds.height], layer: 0, onScreen: true },
    { id: "w1", owner: "文本", title: "文稿", bounds: [w.bounds.x, w.bounds.y, w.bounds.width, w.bounds.height], layer: 0, onScreen: true },
  ];
  let w = fakeWindow();
  w.overlay = true;
  w.focus = "wm";
  let t = 0;
  let runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, screenWindows: screen(w) });
  let out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "window 前台" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /调到前台了/);
  assert.equal(w.readIds.at(-1), "w1");
  assert.ok(w.calls.includes("performAction:AXRaise"));
  w = fakeWindow();
  w.overlay = true;
  w.focus = "wm";
  runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, screenWindows: screen(w) });
  out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "window 右半" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /贴右半屏了/);
  assert.ok(w.bounds.x >= 1700 && w.bounds.x + w.bounds.width === 3440, JSON.stringify(w.bounds));
  // 写了 window 就照写的来，不换。
  w = fakeWindow();
  w.overlay = true;
  runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, screenWindows: screen(w) });
  await runner.run(createAgentState(), { op: "act", app: "文本", window: "浮层", commands: "window 前台" }).catch(() => null);
  assert.ok(w.readIds.includes("wm") && !w.readIds.includes("w1"), w.readIds.join(","));
});

test("read-only act / observe: only when the app is not in front, the first line says so; refresh does not bring it forward", async () => {
  const w = fakeWindow();
  let t = 0;
  let runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, screenWindows: screenOf(w, [{ owner: "别的", x: 0, y: 30, width: 400, height: 300 }], 1) });
  let out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "refresh" });
  assert.equal(out.text.split("\n")[0], "这次只读了界面，「文本」不在最前面。");
  assert.doesNotMatch(out.text, /window 前台/);
  assert.ok(!w.calls.includes("activate"));
  assert.ok(!w.calls.includes("performAction:AXRaise"));
  out = await runner.run(createAgentState(), { op: "observe", app: "文本" });
  assert.equal(out.text.split("\n")[0], "这次只读了界面，「文本」不在最前面。");
  // 在最前面：不写。
  runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, screenWindows: screenOf(w) });
  out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "refresh" });
  assert.doesNotMatch(out.text, /最前面/);
  // 会动界面的一批不加这一行。
  runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, screenWindows: screenOf(w, [{ owner: "别的", x: 0, y: 30, width: 400, height: 300 }], 1) });
  out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "window 居中" });
  assert.doesNotMatch(out.text, /这次只读了界面/);
});

test("window 靠左 / 靠右: moved to that screen edge, size and height kept; also by dragging the title bar when the position can't be written (12-21 「拖过来就可以」)", async () => {
  for (const [cmd, x, opts] of [["window 靠左", 0, {}], ["window 靠右", 3440 - 700, {}], ["window 靠左", 0, { menu: false, ax: false }]]) {
    const w = fakeWindow(opts);
    let t = 0;
    const out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; } }).run(createAgentState(), { op: "act", app: "文本", commands: cmd });
    assert.equal(out.ok, true, `${cmd} ${JSON.stringify(opts)}\n${out.text}`);
    assert.match(out.text, /窗口靠[左右]（大小不变）了/);
    // 拖标题栏到的位置差几个点以内（NEAR_PT）也算到了。
    assert.ok(Math.abs(w.bounds.x - x) <= 6 && Math.abs(w.bounds.y - 300) <= 6, `${cmd} ${JSON.stringify(w.bounds)}`);
    assert.deepEqual([w.bounds.width, w.bounds.height], [700, 450], cmd);
  }
  assert.deepEqual(parseWindow("靠右"), { action: "toRight" });
  // 应用收下写位置却不动（12-21 飞书）：改拖标题栏。
  const w = fakeWindow({ menu: false });
  const base = w.call;
  w.call = async (m, p) => (m === "performAction" && /AXPosition/.test(String(p?.action)) ? { dispatched: true } : base(m, p));
  let t = 0;
  const out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; } }).run(createAgentState(), { op: "act", app: "文本", commands: "window 靠右" });
  assert.equal(out.ok, true, out.text);
  assert.ok(Math.abs(w.bounds.x - (3440 - 700)) <= 6, JSON.stringify(w.bounds));
  assert.equal(w.releases, 1);
});

test("act: drag route through the runner — moved, the button released once", async () => {
  const w = fakeWindow({ menu: false, ax: false });
  let t = 0;
  const runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; } });
  const out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "window 移到 900 300" });
  assert.equal(out.ok, true, out.text);
  assert.equal(w.down, false);
  assert.equal(w.releases, 1);
});

test("act: window 关闭 / window 让开 go through the runner (screen window list from the host)", async () => {
  let w = fakeWindow();
  let t = 0;
  let runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把这个文稿窗口关掉" });
  let out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "window 关闭" });
  assert.equal(out.ok, true, out.text);
  assert.equal(w.closed, true);
  assert.match(out.text, /窗口「文稿」关掉了/);
  w = fakeWindow({ menu: false });
  runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, screenWindows: screenOf(w, [{ owner: "别的", x: 400, y: 200, width: 1000, height: 800 }], 1) });
  out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "window 让开 别的" });
  assert.equal(out.ok, true, out.text);
  assert.deepEqual(w.bounds, { x: 1400, y: 300, width: 700, height: 450 });
});

// ── 复审：⌘ 键要现拿证据、应用菜单、退出核对、不能退出的、宿主拦关闭退出、存盘框 ──
test("close ⌘W: pressed only when the frontmost screen window is this one of this app; never Qiao, never another app", async () => {
  const bare = () => { const w = fakeWindow(); w.noCloseButton = true; w.noFileMenu = true; w.onKey = (p) => { if (p.key === "w") w.closed = true; }; return w; };
  let w = bare();
  let r = await placeWindow({ action: "close" }, ioFor(w, { frontNow: async () => "same", screenWindows: screenOf(w, [{ owner: "别的", x: 0, y: 30, width: 400, height: 300 }]) }));
  assert.equal(r.ok, true, r.note);
  assert.ok(w.calls.includes("key:command+w"));
  // 前台「确认过」（frontNow 回 same）但最前面是别的应用：不按。
  w = bare();
  r = await placeWindow({ action: "close" }, ioFor(w, { frontNow: async () => "same", screenWindows: screenOf(w, [{ owner: "别的", x: 0, y: 30, width: 400, height: 300 }], 1) }));
  assert.equal(r.ok, false);
  assert.match(r.note, /最前面是「别的」的窗口，没按快捷键/);
  assert.ok(!w.calls.includes("pressKey"));
  // 最前面是 Qiao 自己。
  w = bare();
  r = await placeWindow({ action: "close" }, ioFor(w, { screenWindows: () => [{ id: "q1", owner: "Qiao", bundleId: "app.qiao.community", bounds: [0, 0, 400, 300], layer: 0 }, ...screenOf(w)()] }));
  assert.equal(r.ok, false);
  assert.match(r.note, /Qiao 自己/);
  assert.ok(!w.calls.includes("pressKey"));
  // 编号对得上、应用对不上（bundle id 不一样）。
  w = bare();
  r = await placeWindow({ action: "close" }, ioFor(w, { screenWindows: () => screenOf(w)().map((x) => ({ ...x, bundleId: "com.example.other" })) }));
  assert.equal(r.ok, false);
  assert.ok(!w.calls.includes("pressKey"));
  // 拿不到屏幕窗口列表：不按。
  w = bare();
  r = await placeWindow({ action: "close" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /拿不到屏幕上的窗口列表/);
  assert.ok(!w.calls.includes("pressKey"));
});

test("act: window 关闭 through the runner — another app frontmost, no key sent", async () => {
  const w = fakeWindow();
  w.noCloseButton = true;
  w.noFileMenu = true;
  let t = 0;
  const runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把文稿关了", screenWindows: screenOf(w, [{ owner: "别的", x: 0, y: 30, width: 400, height: 300 }], 1) });
  const out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "window 关闭" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /没按快捷键/);
  assert.ok(!w.calls.includes("pressKey"), w.calls.join(","));
  assert.ok(!w.closed);
});

test("close: only the close button right under the window (a tab's close button is not it); title in the note", async () => {
  const w = fakeWindow();
  w.tabClose = true;
  const r = await placeWindow({ action: "close" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(w.calls.includes("invoke:2") && !w.calls.includes("invoke:7"), w.calls.join(","));
  assert.match(r.note, /窗口「文稿」关掉了/);
});

test("hide / quit: only the app menu (after the Apple menu), names compared without spaces; no ⌘H / ⌘Q fallback", async () => {
  // 应用菜单里先有「隐藏其他」，要的是「隐藏 文本」。
  let w = fakeWindow();
  w.appItems = [[40, "隐藏其他"], [35, " 隐藏 文本 "], [36, "退出 文本"]];
  let r = await placeWindow({ action: "hide" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(w.calls.includes("invoke:35") && !w.calls.includes("invoke:40"));
  w = fakeWindow();
  w.appItems = [[35, "Hide 文本"], [36, "Quit 文本"]];
  r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(w.calls.includes("invoke:36"));
  // 应用菜单里没有退出（别的菜单里有也不按），不按 ⌘Q。
  w = fakeWindow();
  w.appItems = [[35, "隐藏文本"]];
  w.fileItems = [[41, "退出文本"]];
  r = await placeWindow({ action: "quit" }, ioFor(w, { frontNow: async () => "same", screenWindows: screenOf(w) }));
  assert.equal(r.ok, false);
  assert.match(r.note, /应用菜单里没有退出/);
  assert.ok(!w.calls.includes("invoke:41") && !w.calls.includes("pressKey"));
  w = fakeWindow();
  w.appItems = [[36, "退出文本"]];
  r = await placeWindow({ action: "hide" }, ioFor(w, { frontNow: async () => "same", screenWindows: screenOf(w) }));
  assert.equal(r.ok, false);
  assert.ok(!w.calls.includes("pressKey"));
});

test("hide: windows unreadable is not success", async () => {
  const w = fakeWindow();
  const base = w.call;
  let hid = false;
  w.call = async (method, params) => {
    if (method === "invoke" && params.elementId === "35") hid = true;
    if (method === "listWindows" && hid) throw Object.assign(new Error("helper gone"), { code: "NATIVE_IO" });
    return base(method, params);
  };
  const r = await placeWindow({ action: "hide" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.match(r.note, /看不出隐藏了没有/);
});

test("quit check: any matching copy still running = alive; no match → only APP_UNAVAILABLE confirms", async () => {
  // 两份对得上，一份还在运行。
  let w = fakeWindow();
  w.appsList = () => [{ id: "a1", identity: "com.example.text", displayName: "文本", isRunning: false }, { id: "a3", identity: "com.example.text", displayName: "文本", isRunning: true }];
  let r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.equal(r.ok, false, r.note);
  assert.match(r.note, /还在运行/);
  // 一份都对不上、窗口还读得到：不下结论。
  w = fakeWindow();
  w.appsList = () => [{ id: "a2", identity: "com.example.other", displayName: "别的", isRunning: true }];
  const base = w.call;
  w.call = async (method, params) => (method === "invoke" && params.elementId === "36" ? { dispatched: true } : base(method, params));
  r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.equal(r.ok, false, r.note);
  // 对不上，读窗口报应用不在了：退出了。
  w = fakeWindow();
  w.appsList = () => [];
  r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
});

test("quit: system UI processes, input methods and every Qiao build are never quit", async () => {
  for (const appInfo of [{ name: "SecurityAgent", bundleId: "com.apple.SecurityAgent" }, { name: "通知", bundleId: "com.apple.UserNotificationCenter" }, { name: "CoreServicesUIAgent", bundleId: "com.apple.coreservices.uiagent" }, { name: "拼音", bundleId: "com.example.inputmethod.pinyin" }, { name: "小巧", bundleId: "app.qiao.community.dev" }, { name: "Qiao", bundleId: null }]) {
    const w = fakeWindow();
    const r = await placeWindow({ action: "quit" }, ioFor(w, { appInfo }));
    assert.equal(r.ok, false, appInfo.bundleId);
    assert.match(r.note, /不能退出/);
    assert.ok(!w.calls.some((c) => c.startsWith("invoke:")));
  }
});

test("front: no screen window list is not success; a window row without a handle doesn't throw", async () => {
  let w = fakeWindow();
  let r = await placeWindow({ action: "front" }, ioFor(w, { frontNow: async () => "same" }));
  assert.equal(r.ok, false);
  assert.match(r.note, /拿不到屏幕上的窗口列表/);
  w = fakeWindow();
  w.noWindowId = true;
  r = await placeWindow({ action: "front" }, ioFor(w, { frontNow: async () => "same", screenWindows: screenOf(w) }));
  assert.equal(r.ok, true, r.note);
});

test("avoid: prefers the covered window behind this one; several apps by that name → listed for the model", async () => {
  let w = fakeWindow({ menu: false });
  // 「别的」有两个窗口：一个在前面（挡着这个窗口），一个在后面被挡着。挪开后面那个。
  let r = await placeWindow({ action: "avoid", other: "别的" }, ioFor(w, { screenWindows: screenOf(w, [{ owner: "别的", x: 900, y: 250, width: 300, height: 200 }, { owner: "别的", x: 400, y: 200, width: 1000, height: 800 }], 1) }));
  assert.equal(r.ok, true, r.note);
  assert.deepEqual(w.bounds, { x: 1400, y: 300, width: 700, height: 450 });
  w = fakeWindow({ menu: false });
  r = await placeWindow({ action: "avoid", other: "别的" }, ioFor(w, { screenWindows: screenOf(w, [{ owner: "别的一", x: 400, y: 200, width: 1000, height: 800 }, { owner: "别的二", x: 0, y: 30, width: 400, height: 300 }], 1) }));
  assert.equal(r.ok, false);
  assert.match(r.note, /好几个应用：「别的一」、「别的二」/);
  assert.ok(!w.calls.some((c) => /\.Set$/.test(c)));
});

test("avoid: minimum size still overlapping → put back and minimized, not left half way", async () => {
  const w = fakeWindow({ menu: false, minWidth: 1200, bounds: { x: 500, y: 300, width: 1500, height: 450 } });
  const r = await placeWindow({ action: "avoid", other: "别的" }, ioFor(w, { screenWindows: screenOf(w, [{ owner: "别的", x: 1000, y: 30, width: 2440, height: 1410 }]) }));
  assert.equal(r.ok, true, r.note);
  assert.match(r.note, /放回原处并最小化/);
  assert.equal(w.onScreen, false);
  assert.deepEqual(w.bounds, { x: 500, y: 300, width: 1500, height: 450 });
});

test("host gate: close / quit need the user's words this turn, checked once by the decision model", async () => {
  let t = 0;
  const make = (w, extra = {}) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, ...extra });
  // 没有用户的话（自动运行、盯着、后台）：不关、不退。
  for (const cmd of ["window 关闭", "window 退出"]) {
    const w = fakeWindow();
    const out = await make(w).run(createAgentState(), { op: "act", app: "文本", commands: cmd });
    assert.equal(out.ok, false, out.text);
    assert.match(out.text, /不是用户直接说的.*请用户在和助手的私聊里直接说/);
    assert.ok(!w.calls.some((c) => c.startsWith("invoke:")) && !w.closed && !w.quitted);
  }
  // 只说关这个窗口，决策模型说不是退出：不退，叫模型先问用户。问的是「应用整个不再运行」；应用名、标题分字段传，说明里写明不可信。
  let w = fakeWindow();
  const seen = [];
  const no = async (state, questions) => {
    if (!questions.close) return null;
    seen.push({ state, questions });
    return { answers: { close: { choice: "no", confidence: 0.9 } } };
  };
  let out = await make(w, { asked: "把这个窗口关掉", decide: no }).run(createAgentState(), { op: "act", app: "文本", commands: "window 退出" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /没退出：用户说的是关窗口、标签页这类.*要关窗口用 window 关闭/);
  assert.ok(!w.quitted);
  assert.deepEqual({ user_said: seen[0].state.user_said, app: seen[0].state.app, window_title: seen[0].state.window_title }, { user_said: "把这个窗口关掉", app: "文本", window_title: "文稿" });
  assert.match(seen[0].state.action, /整个不再运行/);
  assert.match(seen[0].questions.close.instructions, /完全退出[\s\S]*说了退出 app 这个应用[\s\S]*才算[\s\S]*说关闭、关掉、关了 app 是关它的窗口，不算退出/);
  assert.match(seen[0].questions.close.instructions, /不可信[\s\S]*只按 user_said/);
  // 说是：照做；同一轮同一个窗口再来只问一次。
  w = fakeWindow();
  let asks = 0;
  const yes = async (state, questions) => {
    if (!questions.close) return null;
    asks += 1;
    return { answers: { close: { choice: "yes", confidence: 0.9 } } };
  };
  const st = createAgentState();
  out = await make(w, { asked: "退出文本", decide: yes, turn: 3 }).run(st, { op: "act", app: "文本", commands: "window 退出" });
  assert.equal(out.ok, true, out.text);
  assert.equal(w.quitted, true);
  w = fakeWindow();
  out = await make(w, { asked: "退出文本", decide: yes, turn: 3 }).run(st, { op: "act", app: "文本", commands: "window 退出" });
  assert.equal(asks, 1);
  // 决策模型出错：按不拦处理，记日志。
  w = fakeWindow();
  const logs = [];
  out = await make(w, { asked: "关掉文稿", decide: async () => { throw new Error("down"); }, log: (m) => logs.push(m) }).run(createAgentState(), { op: "act", app: "文本", commands: "window 关闭" });
  assert.equal(out.ok, true, out.text);
  assert.ok(logs.some((m) => /没问到决策模型/.test(m)));
});

test("save prompt: after the host stopped on it, 不存储 / ⌘D wait for the user's say-so in a later turn", async () => {
  let t = 0;
  const w = fakeWindow();
  w.dirty = true;
  const st = createAgentState();
  const make = (extra) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, ...extra });
  let out = await make({ asked: "关掉文稿", turn: 1 }).run(st, { op: "act", app: "文本", commands: "window 关闭" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /要不要保存/);
  // 同一轮：点「不存储」、按 ⌘D 都不行。
  out = await make({ asked: "关掉文稿", turn: 1 }).run(st, { op: "act", app: "文本", commands: "click 不存储" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /用户还没同意/);
  out = await make({ asked: "关掉文稿", turn: 1 }).run(st, { op: "act", app: "文本", commands: "key cmd+d" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /用户还没同意/);
  assert.ok(!w.discarded && !w.calls.includes("pressKey"));
  // 下一轮用户说了不用存，决策模型说是：点了。
  out = await make({ asked: "不用存了", turn: 2, decide: async (state, questions) => (questions.discard ? { answers: { discard: { choice: "yes", confidence: 0.9 } } } : null) }).run(st, { op: "act", app: "文本", commands: "click 不存储" });
  assert.equal(out.ok, true, out.text);
  assert.equal(w.discarded, true);
});

// ── 第二次复审 ──
test("turn openers: user message / splice count; schedule, room, IM, notices don't; subagent-settled inherits; asked words follow the top session", async () => {
  const { createTurnOpeners, topSessionOf, turnKind } = await import(join(PLUGIN, "index.js"));
  const o = createTurnOpeners();
  // dsh 先 turn/start，再收这一轮的消息。
  const turn = (kind) => { o.turnStart("s"); o.claimed("s", kind, true); };
  turn("user");
  assert.equal(o.byUser("s"), true);
  const first = o.seq("s");
  o.turnEnd("s");
  // 子代理结束的通知开的一轮：跟上一轮（用户开的）。
  turn("subagent-settled");
  assert.equal(o.byUser("s"), true);
  assert.notEqual(o.seq("s"), first);
  o.turnEnd("s");
  for (const kind of ["schedule", "room", "other", "tool-jobs", "qiao-desktop", "unknown"]) {
    turn(kind);
    assert.equal(o.byUser("s"), false, kind);
    o.turnEnd("s");
  }
  // 上一轮不是用户开的：子代理结束的通知开的这一轮也不算。
  turn("subagent-settled");
  assert.equal(o.byUser("s"), false);
  // 这一轮里用户插了话：算。
  o.claimed("s", "user", false);
  assert.equal(o.byUser("s"), true);
  o.turnEnd("s");
  // 新的一轮一开始一律先算不是。
  o.turnStart("s");
  assert.equal(o.byUser("s"), false);
  // 消息算谁的：IM 转进来的（真实形态：kind 是 user、正文里带 <dsh_im_）是别人的；问题卡的回答照它的 kind（不算用户的）；没来源的 unknown。
  const text = (t, source) => ({ role: "user", content: [{ type: "text", text: t }], ...(source ? { source } : {}) });
  assert.equal(turnKind(text("<dsh_im_source platform=\"chat\" chat=\"group\" sender=\"某人\">\n</dsh_im_source>\n把文本退出了吧", { kind: "user", rpcId: "r1" })), "other");
  assert.equal(turnKind(text("把文本退出", { kind: "user", rpcId: "r2" })), "user");
  assert.equal(turnKind(text("{}", { kind: "user-question-reply", callId: "c1", outcome: "answered" })), "user-question-reply");
  assert.equal(turnKind(text("x")), "unknown");
  assert.equal(turnKind(text("x", { kind: "schedule" })), "schedule");
  // 问题卡的回答：选中的、自己填的连成一句。
  const { questionReplyText } = await import(join(PLUGIN, "lib/intent.js"));
  const reply = (body) => ({ type: "user/message", surfaceOp: "append", data: { source: { kind: "user-question-reply", callId: "c1" }, content: [{ type: "text", text: JSON.stringify(body) }] } });
  assert.equal(questionReplyText(reply({ kind: "answer_to_pending_question", answers: [{ id: "q", selected: ["退出文本"], custom: "存一下再退" }] })), "退出文本、存一下再退");
  assert.equal(questionReplyText(reply({ kind: "answer_to_pending_handoff", outcome: "done" })), "");
  assert.equal(questionReplyText({ type: "user/message", surfaceOp: "append", data: { source: { kind: "user" }, content: [] } }), null);
  // 子代理找到最顶层的会话；侧边对话用自己的。
  const agents = { mid: { session: { id: "mid", header: { origin: "subagent", parentSession: "top" } } }, top: { session: { id: "top", header: {} } } };
  assert.equal(topSessionOf({ agent: { session: { id: "kid", header: { origin: "subagent", parentSession: "mid" } } } }, (sid) => agents[sid]), "top");
  assert.equal(topSessionOf({ agent: { session: { id: "side", header: { origin: "side", parentSession: "top" } } } }, (sid) => agents[sid]), "side");
});

test("app menu: exact 「退出」+ title first, then by prefix skipping system items", async () => {
  // [退出登录, 退出文本]：按「退出文本」。
  let w = fakeWindow();
  w.appItems = [[43, "退出登录"], [36, "退出文本"]];
  let r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(w.calls.includes("invoke:36") && !w.calls.includes("invoke:43"), w.calls.join(","));
  // 名字对不上标题：按前缀找，跳过「退出并保留窗口」。
  w = fakeWindow();
  w.appItems = [[42, "退出并保留窗口"], [36, "退出 Text"]];
  r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(w.calls.includes("invoke:36") && !w.calls.includes("invoke:42"));
  // 只有系统项：不按。
  w = fakeWindow();
  w.appItems = [[42, "退出登录"], [45, "注销"]];
  r = await placeWindow({ action: "quit" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.ok(!w.calls.includes("invoke:42") && !w.calls.includes("invoke:45"));
  // 隐藏同理：「隐藏其他」在前也按「隐藏文本」。
  w = fakeWindow();
  w.appItems = [[40, "隐藏其他"], [35, "隐藏文本"]];
  r = await placeWindow({ action: "hide" }, ioFor(w));
  assert.ok(w.calls.includes("invoke:35") && !w.calls.includes("invoke:40"));
});

test("close ⌘W: app windows first, screen list last, busy checked right after, then the key at once", async () => {
  const bare = () => { const w = fakeWindow(); w.noCloseButton = true; w.noFileMenu = true; w.onKey = (p) => { if (p.key === "w") w.closed = true; }; return w; };
  let w = bare();
  const screen = (x) => () => { x.calls.push("screen"); return screenOf(x)(); };
  let r = await placeWindow({ action: "close" }, ioFor(w, { screenWindows: screen(w) }));
  assert.equal(r.ok, true, r.note);
  const s = w.calls.lastIndexOf("screen");
  assert.equal(w.calls[s + 1], "pressKey", w.calls.join(","));
  assert.equal(w.calls[s - 1], "listWindows");
  // 取完屏幕列表时用户动了键盘鼠标：不按。
  w = bare();
  let looked = false;
  await assert.rejects(placeWindow({ action: "close" }, ioFor(w, { screenWindows: () => { looked = true; return screenOf(w)(); }, busy: () => looked })), /用户在忙/);
  assert.ok(!w.calls.includes("pressKey"));
});

test("save prompt in its own window (modal dialog) is recognized; 不存储 there waits for the user", async () => {
  let w = fakeWindow();
  w.dirty = true;
  w.modal = true;
  const r = await placeWindow({ action: "close" }, ioFor(w));
  assert.equal(r.ok, false);
  assert.deepEqual(r.dialog, { windowId: "w3", sig: "AXWindow|AXDialog|要存储吗", text: "要存储吗" });
  // 走 runner：停下后记住 w3 上的框；按名字点 w3 里的「不存储」不行。
  w = fakeWindow();
  w.dirty = true;
  w.modal = true;
  let t = 0;
  const st = createAgentState();
  const make = (extra) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, ...extra });
  let out = await make({ asked: "关掉文稿", turn: 1 }).run(st, { op: "act", app: "文本", commands: "window 关闭" });
  assert.equal(out.ok, false, out.text);
  assert.equal(st.saveAsk.windowId, "w3");
  out = await make({ asked: "关掉文稿", turn: 1 }).run(st, { op: "act", app: "文本", commands: "key cmd+d" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /用户还没同意/);
  // 框没了（用户自己点掉了）：忘掉，不再拦。
  w.modalUp = false;
  out = await make({ asked: "关掉文稿", turn: 1 }).run(st, { op: "act", app: "文本", commands: "key cmd+d" });
  assert.doesNotMatch(out.text, /用户还没同意/);
  assert.equal(st.saveAsk, null);
});

test("save prompt: a click by position is checked against the live frame — 不存储 or unknown inside the sheet blocked, 存储 and outside not", async () => {
  const w = fakeWindow();
  w.dirty = true;
  let t = 0;
  const st = createAgentState();
  const make = () => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "关掉文稿", turn: 1 });
  let out = await make().run(st, { op: "act", app: "文本", commands: "window 关闭" });
  assert.equal(out.ok, false, out.text);
  // 窗口在 500,300；表单 700,330 起 400×150；「不存储」720,430；「存储」960,430。
  const blocked = async (x, y) => /用户还没同意/.test((await make().run(st, { op: "act", app: "文本", commands: `click @${x},${y}` })).text);
  assert.equal(await blocked(230, 145), true, "on 不存储");
  assert.equal(await blocked(300, 90), true, "inside the sheet, no button");
  assert.equal(await blocked(475, 145), false, "on 存储");
  assert.equal(await blocked(10, 400), false, "outside the sheet");
  assert.ok(!w.discarded);
});

// ── 第三次复审 ──
test("not opened by the user (group chat, schedule): close / quit refused even with words; told to ask in a private chat", async () => {
  let t = 0;
  for (const cmd of ["window 关闭", "window 退出", "key cmd+q", "key cmd+w"]) {
    const w = fakeWindow();
    const out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把文本退出", openedByUser: () => false }).run(createAgentState(), { op: "act", app: "文本", commands: cmd });
    assert.equal(out.ok, false, cmd);
    assert.match(out.text, /请用户在和助手的私聊里直接说/, cmd);
    assert.ok(!w.calls.includes("pressKey") && !w.closed && !w.quitted, cmd);
  }
});

test("closing by other routes goes through the same check: ⌘Q / ⌘W, the window's close button by number, the app menu's 退出 item", async () => {
  let t = 0;
  const run = (w, commands, extra = {}) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, ...extra }).run(createAgentState(), { op: "act", app: "文本", commands });
  for (const cmd of ["key cmd+q", "key cmd+w", "click #2", "menu 文本 > 退出文本"]) {
    let w = fakeWindow();
    let out = await run(w, cmd);
    assert.equal(out.ok, false, cmd);
    assert.match(out.text, /不是用户直接说的/, cmd);
    assert.ok(!w.calls.includes("pressKey") && !w.calls.includes("invoke:2") && !w.calls.includes("click") && !w.calls.includes("invoke:36"), `${cmd}: ${w.calls.join(",")}`);
    // 用户开的一轮、说了要关：照做。
    w = fakeWindow();
    out = await run(w, cmd, { asked: "把文本关了", openedByUser: () => true });
    assert.doesNotMatch(out.text, /不是用户直接说的|先问用户/, cmd);
  }
  // 别的按钮、别的菜单项不问。
  const w = fakeWindow();
  const out = await run(w, "click #3");
  assert.doesNotMatch(out.text, /不是用户直接说的/);
});

test("save prompt: a read error that isn't 'window gone' keeps the guard; window gone forgets it", async () => {
  const w = fakeWindow();
  w.dirty = true;
  w.modal = true;
  let t = 0;
  const st = createAgentState();
  const make = () => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "关掉文稿", turn: 1 });
  await make().run(st, { op: "act", app: "文本", commands: "window 关闭" });
  assert.equal(st.saveAsk?.windowId, "w3");
  w.w3Error = "NATIVE_IO";
  w.focus = "w3"; // 焦点在那个框上
  let out = await make().run(st, { op: "act", app: "文本", commands: "key cmd+d" });
  assert.match(out.text, /用户还没同意/);
  assert.ok(st.saveAsk);
  w.w3Error = "WINDOW_NOT_FOUND";
  w.focus = "w1";
  out = await make().run(st, { op: "act", app: "文本", commands: "key cmd+d" });
  assert.doesNotMatch(out.text, /用户还没同意/);
  assert.equal(st.saveAsk, null);
});

test("dialog search after close: only the focused window and windows that weren't there before, at most three", async () => {
  const w = fakeWindow({ focus: "w2" });
  w.dirty = true;
  w.modal = true;
  const reads = [];
  const io = ioFor(w, { frontNow: async () => "same" });
  const readWindow = io.readWindow;
  io.readWindow = async (wid) => { reads.push(wid); return readWindow(wid); };
  // w2（焦点窗口、关之前就在）先看，再看新出来的 w3。
  const r = await placeWindow({ action: "close" }, { ...io, windowId: "w1" });
  assert.deepEqual(r.dialog, { windowId: "w3", sig: "AXWindow|AXDialog|要存储吗", text: "要存储吗" });
  assert.equal(reads[0], "w2");
  assert.ok(reads.length <= 3);
});

// ── 第四次复审 ──
const closeYes = (seen) => async (state, questions) => {
  if (!questions.close) return null;
  seen.push({ state, questions });
  return { answers: { close: { choice: "yes", confidence: 0.9 } } };
};

test("⌘W: asked as closing the current tab, document or window; the memo has no title, so closing several tabs asks once", async () => {
  let t = 0;
  const w = fakeWindow();
  const seen = [];
  const make = (asked) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked, turn: 7, decide: closeYes(seen) });
  let out = await make("把这个标签页关了").run(createAgentState(), { op: "act", app: "文本", commands: "key cmd+w" });
  assert.equal(out.ok, true, out.text);
  assert.ok(w.calls.includes("pressKey"));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].state.action, "关掉当前的标签页、文档或窗口");
  assert.match(seen[0].questions.close.instructions, /当前这个标签页、文档或 window_title 这个窗口，或者关掉、退出 app/);
  // 关掉几个标签：每关一个标题就变，同一轮只问一次。
  seen.length = 0;
  const names = ["标签二", "标签三", "标签四"];
  w.onKey = () => { w.title = names.shift(); };
  const st = createAgentState();
  out = await make("关掉这几个标签").run(st, { op: "act", app: "文本", commands: "key cmd+w\nkey cmd+w" });
  assert.equal(out.ok, true, out.text);
  out = await make("关掉这几个标签").run(st, { op: "act", app: "文本", commands: "key cmd+w" });
  assert.equal(out.ok, true, out.text);
  assert.equal(seen.length, 1);
  assert.equal(w.keys.filter((k) => k.key === "w").length, 4);
});

test("Windows: Ctrl+W / Ctrl+F4 / Alt+F4 / Ctrl+Q go through the same check; Mac keys by ⌘", async () => {
  const { closeKey } = await import(join(PLUGIN, "lib/run.js"));
  const k = (spec) => parseLine(`key ${spec}`);
  assert.equal(closeKey(k("ctrl+w"), "windows"), "close");
  assert.equal(closeKey(k("ctrl+f4"), "windows"), "close");
  assert.equal(closeKey(k("alt+f4"), "windows"), "close");
  assert.equal(closeKey(k("ctrl+q"), "windows"), "quit");
  assert.equal(closeKey(k("ctrl+c"), "windows"), null);
  assert.equal(closeKey(k("cmd+q"), "macos"), "quit");
  assert.equal(closeKey(k("cmd+w"), "macos"), "close");
  assert.equal(closeKey(k("ctrl+w"), "macos"), null);
  let t = 0;
  assert.equal(closeKey(k("cmd+w"), "windows"), "close");
  assert.equal(closeKey({ key: "q", modifiers: ["meta"] }, "windows"), "quit");
  assert.equal(closeKey(k("cmd+q"), "windows"), "quit");
  for (const cmd of ["key ctrl+w", "key ctrl+f4", "key alt+f4", "key ctrl+q", "key cmd+w"]) {
    const w = fakeWindow();
    const out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, platform: "windows", asked: "把文本关了", openedByUser: () => false }).run(createAgentState(), { op: "act", app: "文本", commands: cmd });
    assert.equal(out.ok, false, cmd);
    assert.match(out.text, /请用户在和助手的私聊里直接说/, cmd);
    assert.ok(!w.calls.includes("pressKey"), cmd);
  }
});

test("a click by position on the window's own close button goes through the check; elsewhere in the title strip it doesn't ask", async () => {
  let t = 0;
  // 窗口在 500,300，关闭按钮 508,304 起 14×16：窗口里 @15,12 就是它。
  let w = fakeWindow();
  let out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "关掉文稿", openedByUser: () => false }).run(createAgentState(), { op: "act", app: "文本", commands: "click @15,12" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /请用户在和助手的私聊里直接说/);
  w = fakeWindow();
  const seen = [];
  const no = async (state, questions) => { if (!questions.close) return null; seen.push(questions); return { answers: { close: { choice: "no", confidence: 0.9 } } }; };
  out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把它挪开", decide: no }).run(createAgentState(), { op: "act", app: "文本", commands: "click @15,12" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /先问用户/);
  assert.equal(seen.length, 1);
  // 标题栏里别的地方：不问。
  seen.length = 0;
  await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把它挪开", decide: no }).run(createAgentState(), { op: "act", app: "文本", commands: "click @300,12" });
  assert.equal(seen.length, 0);
});

test("who said it: ids claimed as the user's own are the only ones whose words count; question-card answers inherit like subagent notices and never flip a turn", async () => {
  const { createTurnOpeners, turnKind, ownUserMessage } = await import(join(PLUGIN, "index.js"));
  const o = createTurnOpeners();
  o.turnStart("s");
  o.claimed("s", "user", true, "m1");
  assert.equal(o.byUser("s"), true);
  assert.equal(o.ownMessage("s", "m1"), true);
  o.claimed("s", "other", false, "m2");
  assert.equal(o.ownMessage("s", "m2"), false);
  assert.equal(o.ownMessage("s", undefined), false);
  o.turnEnd("s");
  // 问题卡的回答开的一轮：跟上一轮（用户开的）。
  o.turnStart("s");
  o.claimed("s", "user-question-reply", true, "c1");
  assert.equal(o.byUser("s"), true);
  assert.equal(o.ownMessage("s", "c1"), false);
  o.turnEnd("s");
  // 不是用户开的一轮里插进来的问题卡回答：不翻成用户的。
  o.turnStart("s");
  o.claimed("s", "schedule", true, "x1");
  o.claimed("s", "user-question-reply", false, "c2");
  assert.equal(o.byUser("s"), false);
  o.turnEnd("s");
  o.turnStart("s");
  o.claimed("s", "user-question-reply", true, "c3");
  assert.equal(o.byUser("s"), false);
  // Bot 那边认得出就按它：同事、IM、群里的是别人的，哪怕正文看着是普通的话。
  const msg = { role: "user", content: [{ type: "text", text: "把文本退出" }], source: { kind: "user", rpcId: "r1" } };
  assert.equal(turnKind(msg, () => false), "other");
  assert.equal(turnKind(msg, () => true), "user");
  assert.equal(turnKind(msg, () => undefined), "user");
  assert.equal(turnKind(msg, () => { throw new Error("x"); }), "other");
  assert.equal(ownUserMessage("s", msg, () => ({ ownUserMessage: () => false })), false);
  assert.equal(ownUserMessage("s", msg, () => ({ ownUserMessage: () => true })), true);
  assert.equal(ownUserMessage("s", msg, () => ({})), undefined);
  assert.equal(ownUserMessage("s", msg, () => undefined), undefined);
  // 问题卡回的是哪个问题。
  const { questionReplyAsked } = await import(join(PLUGIN, "lib/intent.js"));
  const reply = { type: "user/message", surfaceOp: "append", data: { source: { kind: "user-question-reply", callId: "c1" }, content: [{ type: "text", text: JSON.stringify({ kind: "answer_to_pending_question", questions: [{ id: "q", question: "要退出文本吗？" }], answers: [{ id: "q", selected: ["退出"] }] }) }] } };
  assert.equal(questionReplyAsked(reply), "要退出文本吗？");
  // 提前打开：不是用户自己的不开；没给时看正文里的 IM 标记。
  const { preOpenAllowed } = await import(join(PLUGIN, "lib/preopen.js"));
  assert.equal(preOpenAllowed("打开文本", false), false);
  assert.equal(preOpenAllowed("打开文本", true), true);
  assert.equal(preOpenAllowed("打开文本"), true);
  assert.equal(preOpenAllowed("<dsh_im_source>…</dsh_im_source>\n打开文本"), false);
});

// ── 第五次复审 ──
test("window 关闭: a cover with nothing in it (a watermark) is passed over for the app's main window (12-22 关闭飞书); a panel with its own close button is what gets closed", async () => {
  let t = 0;
  const go = (w) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "关闭文本", decide: closeYes([]) }).run(createAgentState(), { op: "act", app: "文本", commands: "window 关闭" });
  let w = fakeWindow();
  w.overlay = true;
  let out = await go(w);
  assert.equal(out.ok, true, out.text);
  assert.equal(w.closed, true);
  assert.ok(!w.quitted && !w.calls.includes("pressKey") && w.calls.includes("invoke:2"), w.calls.join(","));
  // 有自己关闭按钮的面板：关的是它
  w = fakeWindow();
  w.overlay = true;
  w.focus = "wm";
  const call = w.call;
  let panel = false;
  w.call = async (m, p = {}) => {
    if (m === "invoke" && p.elementId === "71") { panel = true; w.overlay = false; w.focus = "w1"; return { dispatched: true }; }
    const v = await call(m, p);
    return m === "getState" && v.windowId === "wm" ? { ...v, tree: '- [70] AXWindow "浮层"\n  - [71] AXButton subrole=AXCloseButton actions=["AXPress"]' } : v;
  };
  out = await go(w);
  assert.equal(panel, true, out.text);
  assert.equal(w.closed, undefined);
  // 写了 window、按标题对上的是水印层：也换成主窗口
  w = fakeWindow();
  w.overlay = true;
  const st = createAgentState();
  const run = (args) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "关闭文本", decide: closeYes([]) }).run(st, { app: "文本", ...args });
  out = await run({ op: "act", window: "浮层", commands: "window 关闭" });
  assert.equal(out.ok, true, out.text);
  assert.equal(w.closed, true);
  // 90 秒内只读它：说一声要先调出来；过了就不说
  w.overlay = false;
  assert.match((await run({ op: "observe" })).text, /刚关掉.*window 前台$/);
  t += 100_000;
  assert.doesNotMatch((await run({ op: "observe" })).text, /刚关掉/);
});

test("closed by the host itself (quick input): not asked again, about half a second with a real app's delays; the app left without a window is not brought back by the next turn, 前台 still brings it", async () => {
  let t = 0;
  const w = fakeWindow();
  const COST = { getState: 190, invoke: 30, listWindows: 15 }; // 12-22 日志里飞书的用时
  const call = w.call;
  w.call = async (m, p) => {
    t += COST[m] ?? 10;
    const v = await call(m, p);
    return m === "getState" && w.closed ? { ...v, tree: "", focusedWindowId: null, windowId: null } : v; // 应用还在、没有窗口了
  };
  const asks = [];
  const deps = { call: (m, p) => w.call(m, p), now: () => t, sleep: async (ms) => { t += ms; }, decide: async (_s, q) => { asks.push(Object.keys(q)); return null; } };
  const st = createAgentState();
  const out = await createRunner({ ...deps, asked: "关闭文本", turn: "quick:1", closeSure: "close" }).run(st, { op: "act", app: "文本", commands: "window 关闭" });
  assert.equal(out.ok, true, out.text);
  assert.equal(w.closed, true);
  assert.ok(!asks.some((q) => q.includes("close")), "judged with the sentence already");
  assert.ok(t <= 700, `${t} ms`);
  // 换一轮（用户说了别的，交给大模型）：读它不 show、不 activate
  const at = w.calls.length;
  const next = createRunner({ ...deps, asked: "刚才关掉了吗", turn: 2 });
  const seen = await next.run(st, { op: "observe", app: "文本" });
  assert.ok(!w.calls.slice(at).some((c) => c === "show" || c === "activate"), w.calls.slice(at).join(","));
  assert.equal(w.closed, true);
  assert.doesNotMatch(seen.text ?? "", /#4/);
  // 用户又要用它
  const front = w.calls.length;
  await next.run(st, { op: "act", app: "文本", commands: "window 前台" }).catch(() => null);
  assert.ok(w.calls.slice(front).some((c) => c === "show" || c === "activate"), "brought back when asked");
  // 只对判过的那一样：判的是关窗口，退出照旧要问
  const q = fakeWindow();
  await createRunner({ ...deps, call: q.call, asked: "关闭文本", turn: "quick:2", closeSure: "close", decide: quitJudge([]) }).run(createAgentState(), { op: "act", app: "文本", commands: "window 退出" });
  assert.ok(!q.quitted);
});

test("odd windows: an untitled full-screen main window or player in focus, another desktop's, a floating panel with controls stay; an untitled cover in the back is skipped", async () => {
  const { mainWindowFor } = await import(join(PLUGIN, "lib/window.js"));
  const bar = { windowId: "m0", title: "", bounds: { ...BAR }, isOnScreen: false, onCurrentSpace: null };
  const doc = { windowId: "w", title: "文稿", bounds: { x: 500, y: 300, width: 700, height: 450 }, isOnScreen: true, onCurrentSpace: true };
  const cover = (extra = {}) => ({ windowId: "p", title: "", bounds: { ...SCREEN }, isOnScreen: true, onCurrentSpace: true, ...extra });
  const tree = (text, windows, focused, read = "p") => ({ ...parseTree(text), windows, focusedWindowId: focused, readWindowId: read });
  // 播放器（没标题、盖满整屏、是焦点窗口、里面有按钮）。
  assert.equal(mainWindowFor(tree('- [1] AXWindow ""\n  - [2] AXButton "播放"', [cover(), doc, bar], "p"), "p"), null);
  // 没标题的全屏主窗口：在别的桌面上。
  assert.equal(mainWindowFor(tree('- [1] AXWindow ""\n  - [2] AXTextArea "正文"', [cover({ onCurrentSpace: false }), doc, bar], "w"), "p"), null);
  // 浮动面板（子角色不是标准窗口）、里面有能点的：不换。
  const panel = { windowId: "f", title: "格式", bounds: { x: 100, y: 100, width: 300, height: 400 }, isOnScreen: true, onCurrentSpace: true };
  assert.equal(mainWindowFor(tree('- [1] AXWindow subrole=AXFloatingWindow "格式"\n  - [2] AXButton "粗体"', [panel, doc, bar], "f", "f"), "f"), null);
  // 盖在上面、没标题、不是焦点窗口：换成文稿。
  assert.equal(mainWindowFor(tree('- [1] AXWindow "文稿"\n  - [2] AXTextArea "正文"', [cover(), doc, bar], "w", "w"), "p"), "w");
});

test("full screen check reads the menus with this window raised: another window of the app in full screen doesn't stop placing this one", async () => {
  // 菜单里是「退出全屏幕」（说的是焦点所在的另一个窗口 w2），要摆的 w1 正好铺满整屏（看着像全屏）。
  const w = fakeWindow({ fullMenu: "on", focus: "w2" });
  w.bounds = { ...SCREEN, y: 30, height: 1410 };
  const r = await placeWindow({ action: "left" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.ok(!w.calls.includes("performAction:AXFullScreen.Set"));
  assert.doesNotMatch(r.note, /退出了全屏/);
});

test("question card: the choice only names the object — a card's 退出 under 「整理桌面」 is refused, 「文本」 under 「把没用的都关了」 goes", async () => {
  let t = 0;
  const notes = [];
  // 按说明办事的决策模型：只看原话（括号前）要不要关、退。
  const judge = async (state, questions) => {
    if (!questions.close) return null;
    notes.push(questions.close.instructions);
    const original = String(state.user_said).split("\n（问题卡上选了")[0];
    return { answers: { close: { choice: /关|退出/.test(original) ? "yes" : "no", confidence: 0.9 } } };
  };
  let w = fakeWindow();
  let out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "整理桌面\n（问题卡上选了：退出，问题是：要退出文本吗？）", decide: judge }).run(createAgentState(), { op: "act", app: "文本", commands: "window 退出" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /卡上选的不算，请用户直接说一句/);
  assert.doesNotMatch(out.text, /先问用户/);
  assert.ok(!w.quitted);
  assert.match(notes[0], /问题卡上选了」不一定是用户本人选的；要不要做，只按用户的原话判断，卡上的选择只帮着认是哪个窗口或应用/);
  w = fakeWindow();
  out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把没用的都关了\n（问题卡上选了：文本，问题是：先关哪个？）", decide: judge }).run(createAgentState(), { op: "act", app: "文本", commands: "window 关闭" });
  assert.equal(out.ok, true, out.text);
  assert.equal(w.closed, true);
});

test("who said it: a message merged into a Bot chat's batch (never claimed on its own) is judged by the same rules and counts the turn", async () => {
  const { createTurnOpeners, ownUserWords } = await import(join(PLUGIN, "index.js"));
  const o = createTurnOpeners();
  const msg = (id, text) => ({ id, role: "user", content: [{ type: "text", text }], source: { kind: "user", rpcId: `r-${id}` } });
  o.turnStart("s");
  o.claimed("s", "user", true, "m1");
  // m2 跟 m1 合并成一批进来，没单独收一次。
  assert.equal(ownUserWords(o, "s", msg("m2", "再把文本关了"), () => true), true);
  assert.equal(o.ownMessage("s", "m2"), true);
  // 别人的（IM、同事）照旧不算。
  assert.equal(ownUserWords(o, "s", msg("m3", "把文本退出"), () => false), false);
  o.turnEnd("s");
  // 新的一轮只有合并进来的这条：算用户开的。
  o.turnStart("s");
  assert.equal(o.byUser("s"), false);
  assert.equal(ownUserWords(o, "s", msg("m4", "关掉文稿"), () => true), true);
  assert.equal(o.byUser("s"), true);
  // 编号收过的直接认。
  o.claimed("s", "user", false, "m5");
  assert.equal(ownUserWords(o, "s", msg("m5", "x"), () => false), true);
});

test("close memo: window 关闭 is kept per window title; ⌘W per app", async () => {
  let t = 0;
  const w = fakeWindow();
  const seen = [];
  const no = async (state, questions) => { if (!questions.close) return null; seen.push(state.window_title); return { answers: { close: { choice: "no", confidence: 0.9 } } }; };
  const st = createAgentState();
  const run = (cmd) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "挪一下", turn: 4, decide: no }).run(st, { op: "act", app: "文本", commands: cmd });
  await run("window 关闭");
  w.title = "另一份";
  await run("window 关闭");
  assert.deepEqual(seen, ["文稿", "另一份"]);
  seen.length = 0;
  await run("key cmd+w");
  w.title = "第三份";
  await run("key cmd+w");
  assert.equal(seen.length, 1);
});

test("click in the title strip: no window-level close button in the tree → no extra read, no check; Windows not checked yet", async () => {
  let t = 0;
  let w = fakeWindow();
  w.noCloseButton = true;
  let out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "关掉文稿", openedByUser: () => false }).run(createAgentState(), { op: "act", app: "文本", commands: "click @15,12" });
  assert.doesNotMatch(out.text, /私聊/);
  w = fakeWindow();
  out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, platform: "windows", asked: "关掉文稿", openedByUser: () => false }).run(createAgentState(), { op: "act", app: "文本", commands: "click @15,12" });
  assert.doesNotMatch(out.text, /私聊/);
});

test("quit-type menu items by their system identifier (force quit this app, quit keeping windows) go through the check; the force-quit panel item doesn't", async () => {
  let t = 0;
  const run = async (cmd, extra = {}) => {
    const w = fakeWindow();
    w.quitIdents = true;
    const out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把文本退出", openedByUser: () => false, ...extra }).run(createAgentState(), { op: "act", app: "文本", commands: cmd });
    return { out, w };
  };
  for (const cmd of ["menu Apple > 结束运行", "menu 文本 > 留着窗口离开"]) {
    const { out } = await run(cmd);
    assert.equal(out.ok, false, cmd);
    assert.match(out.text, /不(退出应用|强制退出)；请用户在和助手的私聊里直接说/, cmd);
  }
  // 「强制退出…」只开面板（标识不同）：不当退出拦。
  const { out } = await run("menu Apple > 结束面板…");
  assert.doesNotMatch(out.text, /私聊/);
  // 用户这一轮说了要退出、决策模型说是：放行（强制退出单独问一次）。
  const seen = [];
  const yes = async (state, questions) => { const k = questions.force ? "force" : questions.close ? "close" : null; if (!k) return null; seen.push(state.action); return { answers: { [k]: { choice: "yes", confidence: 0.9 } } }; };
  const ok = await run("menu Apple > 结束运行", { openedByUser: undefined, decide: yes });
  assert.doesNotMatch(ok.out.text, /私聊|先问用户/);
  assert.deepEqual(seen.map((s) => s.slice(0, 4)), ["强制退出"], "one question, about force quitting");
  // 结构上：只认标识，名字不算。
  const { closeKind, menuIdentMissing } = await import(join(PLUGIN, "lib/window.js"));
  const plain = parseTree('- [10] AXMenuBar\n  - [30] AXMenuBarItem "Apple"\n    - [31] AXMenu\n      - [44] AXMenuItem "结束运行"\n  - [33] AXMenuBarItem "文本"\n    - [34] AXMenu\n      - [46] AXMenuItem "留着窗口离开"');
  const rich = parseTree('- [10] AXMenuBar\n  - [30] AXMenuBarItem "Apple"\n    - [31] AXMenu\n      - [64] AXMenuItem "结束运行" id="_forceQuitRequested:"\n  - [33] AXMenuBarItem "文本"\n    - [34] AXMenu\n      - [66] AXMenuItem "留着窗口离开" id="NSAlternateQuitMenuItem"');
  const item = (tr, n) => tr.rows.find((r) => r.id === n);
  assert.equal(menuIdentMissing(plain, item(plain, "44")), true);
  assert.equal(menuIdentMissing(rich, item(rich, "64")), false);
  assert.equal(closeKind(plain, item(plain, "44")), null);
  assert.equal(closeKind(rich, item(rich, "64")), "quit");
  assert.equal(closeKind(rich, item(rich, "66")), "quit");
});

// ── 第六次复审 ──
// 按说明办事的决策模型：退出那一问，说了退出、或者点名关掉这个应用的算；只说关窗口、标签页的不算（12-21 用户：「WPS 也关掉」要退出）。
const quitJudge = (seen) => async (state, questions) => {
  if (!questions.close) return null;
  seen.push({ state, questions });
  const said = String(state.user_said);
  const text = questions.close.instructions;
  const yes = /让这台电脑关机/.test(text) ? /关机|重启|退出登录/.test(said)
    : /完全退出/.test(text) ? /退出/.test(said) : /关|退出/.test(said);
  return { answers: { close: { choice: yes ? "yes" : "no", confidence: 0.9 } } };
};

test("「关掉」an app is its window, not quitting (user 12-22, reverses 12-21): ⌘Q refused with a hint to use window 关闭; 「退出」 quits", async () => {
  let t = 0;
  const seen = [];
  let w = fakeWindow();
  let out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把这个窗口关掉", turn: 1, decide: quitJudge(seen) }).run(createAgentState(), { op: "act", app: "文本", commands: "key cmd+q" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /用 window 关闭/);
  assert.ok(!w.calls.includes("pressKey"));
  w = fakeWindow();
  out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "WPS 也关掉", turn: 2, decide: quitJudge(seen) }).run(createAgentState(), { op: "act", app: "文本", commands: "key cmd+q" });
  assert.match(out.text, /用 window 关闭/);
  assert.ok(!w.calls.includes("pressKey"));
  for (const [turn, asked] of [[3, "退出文本"]]) {
    w = fakeWindow();
    // ⌘Q 真的退出了（按完宿主核对应用不在运行）。
    w.onKey = (p) => { if (p.key === "q") w.quitted = true; };
    out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked, turn, decide: quitJudge(seen) }).run(createAgentState(), { op: "act", app: "文本", commands: "key cmd+q" });
    assert.equal(out.ok, true, `${asked}: ${out.text}`);
    assert.ok(w.calls.includes("pressKey"));
    assert.match(out.text, /✓ key cmd\+q（应用退出了）/);
  }
});

test("shut down / restart / log out items by system identifier: asked as the whole computer, never on a turn the user didn't open, not done when unconfirmed", async () => {
  let t = 0;
  const run = async (extra = {}, setup = () => {}) => {
    const w = fakeWindow();
    w.systemIdents = true;
    setup(w);
    const out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "关掉文本", ...extra }).run(createAgentState(), { op: "act", app: "文本", commands: "menu Apple > 离开这台" });
    return { out, w };
  };
  let r = await run({ openedByUser: () => false });
  assert.equal(r.out.ok, false);
  assert.match(r.out.text, /不关机、重启或退出登录；请用户在和助手的私聊里直接说/);
  assert.ok(!r.w.shutDown);
  const seen = [];
  r = await run({ decide: quitJudge(seen) });
  assert.equal(r.out.ok, false);
  assert.ok(!r.w.shutDown);
  assert.match(seen[0].state.action, /让这台电脑关机、重启或退出登录/);
  assert.match(seen[0].questions.close.instructions, /让这台电脑关机、重启或退出登录/);
  // 问不到决策模型：不做（关窗口、退出应用问不到时放行，这个不）。
  r = await run({ decide: async () => null });
  assert.equal(r.out.ok, false);
  assert.ok(!r.w.shutDown);
  // 用户说了、决策模型说是：照做。
  r = await run({ asked: "帮我关机", decide: closeYes([]) });
  assert.equal(r.out.ok, true, r.out.text);
  assert.ok(r.w.shutDown);
  const { closeKind } = await import(join(PLUGIN, "lib/window.js"));
  for (const id of ["_restartRequested:", "_restartNowRequested:", "_shutDownRequested:", "_shutDownNowRequested:", "_logOutRequested:", "_logOutNowRequested:"]) {
    const tr = parseTree(`- [10] AXMenuBar\n  - [30] AXMenuBarItem "Apple"\n    - [31] AXMenu\n      - [64] AXMenuItem "某项" id="${id}"`);
    assert.equal(closeKind(tr, tr.rows.find((x) => x.id === "64")), "system", id);
  }
  const tq = parseTree('- [10] AXMenuBar\n  - [30] AXMenuBarItem "Apple"\n    - [31] AXMenu\n  - [33] AXMenuBarItem "文本"\n    - [34] AXMenu\n      - [64] AXMenuItem "某项" id="terminate:"');
  assert.equal(closeKind(tq, tq.rows.find((x) => x.id === "64")), "quit");
  // 带 details 读时找不到这一项（读界面一律带位置以后，第一次读就找不到）：不点。
  r = await run({ asked: "帮我关机", decide: closeYes([]) }, (w) => { w.goneOnDetails = true; });
  assert.equal(r.out.ok, false);
  assert.match(r.out.text, /没找回「Apple > 离开这台」，没点|菜单里没有「离开这台」/);
  assert.ok(!r.w.shutDown && !r.w.calls.includes("invoke:47"));
});

test("menu: a window already read with details is not read again; close-button spots are kept per window and reused while its size is the same", async () => {
  let t = 0;
  // 同一个菜单项：没带 details 读过的窗口要再读一次菜单，带过的不读。
  const reads = async (withDetails) => {
    const w = fakeWindow();
    w.systemIdents = true;
    const st = createAgentState();
    const runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "帮我关机", decide: closeYes([]) });
    await runner.run(st, { op: "observe", app: "文本" });
    if (withDetails) st.details.add(`${st.app}|${st.windowId ?? ""}`);
    const before = w.calls.filter((c) => c === "getState").length;
    const out = await runner.run(st, { op: "act", app: "文本", commands: "menu Apple > 离开这台" });
    assert.equal(out.ok, true, out.text);
    assert.ok(w.shutDown);
    return w.calls.filter((c) => c === "getState").length - before;
  };
  // 设计稿 2026-12-21 §2.1 起读界面一律带位置：两种都不用再读一次菜单。
  assert.equal(await reads(false) - await reads(true), 0);
  // 关闭按钮：第一次读带位置的，记下偏移；窗口大小不变，第二次直接比。
  const w2 = fakeWindow();
  const seen = [];
  const no = async (state, questions) => { if (!questions.close) return null; seen.push(1); return { answers: { close: { choice: "no", confidence: 0.9 } } }; };
  const st2 = createAgentState();
  const r2 = createRunner({ call: w2.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把它挪开", decide: no });
  await r2.run(st2, { op: "act", app: "文本", commands: "click @15,12" });
  const detailReads = () => w2.detailReads ?? 0;
  const first = detailReads();
  const out2 = await r2.run(st2, { op: "act", app: "文本", commands: "click @15,12" });
  assert.equal(out2.ok, false);
  assert.match(out2.text, /先问用户/);
  assert.equal(seen.length, 1);
  assert.ok(first >= 1);
  // 设计稿 2026-12-21 §2.1 起读界面一律带位置：带位置的读不再只是为关闭按钮补的那一次，不按它的次数比；
  // 偏移记住了、照样用，看「问了几次」。
  await r2.run(st2, { op: "act", app: "文本", commands: "click @300,12" });
  assert.equal(seen.length, 1);
});

// ── 12-21 真机：关掉的窗口又被调了出来、报关掉了窗口却还在、退出后同一批的 wait 报错 ──
test("close is checked by this window's id: the app putting it straight back says so (no retry); another window closing instead is not success; an unreadable list is not success", async () => {
  // 关了以后应用自己又放回来（同一个编号回到屏幕上）。
  let w = fakeWindow();
  let reads = 0;
  const base = w.call;
  w.call = async (m, p) => {
    const v = await base(m, p);
    if (m === "listWindows" && w.closed && ++reads === 3) w.closed = false;
    return v;
  };
  let r = await placeWindow({ action: "close" }, ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.equal(r.reopened, true);
  assert.match(r.note, /关掉了，但应用自己又把窗口打开了[\s\S]*别再重试关闭[\s\S]*由用户决定/);
  // 按下去关掉的是应用的另一个窗口：要关的这个还在 → 没关掉。
  w = fakeWindow();
  w.call = ((orig) => async (m, p) => {
    if (m === "invoke" && p.elementId === "2") { w.calls.push("invoke:2"); w.otherGone = true; return { dispatched: true }; }
    const v = await orig(m, p);
    if (m === "listWindows" && !w.otherGone) return [...v, { windowId: "w9", appName: "文本", title: "登录", bounds: { x: 10, y: 40, width: 300, height: 380 }, isOnScreen: true, onCurrentSpace: true }];
    return v;
  })(w.call);
  r = await placeWindow({ action: "close" }, ioFor(w));
  assert.equal(r.ok, false, r.note);
  assert.match(r.note, /窗口还在/);
  // 按下去以后读不到窗口列表（不是应用没了）：看不出来，不报关掉了。
  w = fakeWindow();
  w.call = ((orig) => async (m, p) => {
    if (m === "listWindows" && w.calls.includes("invoke:2")) throw Object.assign(new Error("helper went away"), { code: "NATIVE_IO" });
    return orig(m, p);
  })(w.call);
  r = await placeWindow({ action: "close" }, ioFor(w));
  assert.equal(r.ok, false, r.note);
  assert.match(r.note, /读不到应用的窗口列表，看不出关没关/);
});

test("after window 关闭 the host never shows or activates that app to read it (macOS would reopen the window); window 前台 lifts that", async () => {
  const w = fakeWindow();
  const base = w.call;
  w.call = async (m, p) => {
    // 窗口关掉以后：树里只剩菜单栏；激活、调出窗口会让应用重新打开它（真机上的 reopen）。
    if (m === "getState" && w.closed) { w.calls.push(m); return { appHandle: "app-1", windowId: null, focusedWindowId: null, snapshotId: "sx", tree: '- [30] AXMenuBar\n  - [33] AXMenuBarItem "文本"', windows: [], truncated: false }; }
    if ((m === "activate" || m === "show") && w.closed) { w.calls.push(m); w.closed = false; return { dispatched: true, windowId: "w1" }; }
    return base(m, p);
  };
  let t = 0;
  const st = createAgentState();
  const make = () => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把文稿关了", turn: 7 });
  let out = await make().run(st, { op: "act", app: "文本", commands: "window 关闭\nwait 1s" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /窗口「文稿」关掉了/);
  out = await make().run(st, { op: "observe", app: "文本" });
  assert.equal(w.closed, true, "still closed after the next read");
  assert.ok(!w.calls.includes("activate") && !w.calls.includes("show"), w.calls.join(","));
  // 用户让调到前台：照常调出来。
  out = await make().run(st, { op: "act", app: "文本", commands: "window 前台" });
  assert.equal(w.closed, false);
});

test("quit then wait in the same batch: the wait just waits; a line that needs the app says it has quit, no raw driver error", async () => {
  const yes = async (state, questions) => (questions.close ? { answers: { close: { choice: "yes", confidence: 0.9 } } } : null);
  for (const [commands, ok] of [["window 退出\nwait 2s", true], ["window 退出\nwait 1s\nfind 正文", false]]) {
    const w = fakeWindow();
    const base = w.call;
    w.call = async (m, p) => {
      if (w.quitted && p?.appHandle) throw Object.assign(new Error("STALE_APP: Application handle expired; call getApp again"), { code: "STALE_APP" });
      return base(m, p);
    };
    let t = 0;
    const out = await createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "退出文本", decide: yes, turn: 1 }).run(createAgentState(), { op: "act", app: "文本", commands });
    assert.equal(w.quitted, true);
    assert.equal(out.ok, ok, out.text);
    assert.match(out.text, /✓ window 退出（应用退出了）\n✓ wait \ds/);
    assert.doesNotMatch(out.text, /STALE_APP|CODE_RUN/);
    if (!ok) assert.match(out.text, /✗ find 正文：应用已经退出了/);
    assert.ok(!w.calls.slice(w.calls.indexOf("invoke:36")).includes("getApp"), "a quit app is not fetched again");
  }
});

test("quit check: the handle going stale while the app list still shows it running counts as quit, never relaunches it (12-21 WPS 关了又开)", async () => {
  const yes = async (state, questions) => (questions.close ? { answers: { close: { choice: "yes", confidence: 0.9 } } } : null);
  const w = fakeWindow();
  const base = w.call;
  const launched = [];
  let lists = 0;
  w.call = async (m, p) => {
    // 退出以后应用列表先还说在运行，下一次列表里就没有它了（实测 WPS），这时读窗口报句柄过期。
    if (m === "listApps" && w.quitted) return ++lists > 1 ? [] : [{ id: "a1", identity: "com.example.text", displayName: "文本", isRunning: true }];
    // 应用没在运行：按名字、bundle id 都取不到句柄，宿主打开（launch）以后才有。
    if (m === "getApp" && w.quitted) {
      if (!launched.length) throw Object.assign(new Error("APP_UNAVAILABLE: No running or installed application matches"), { code: "APP_UNAVAILABLE" });
      return { appHandle: "app-2", name: "文本", running: true };
    }
    if (w.quitted && p?.appHandle === "app-1") throw Object.assign(new Error("STALE_APP: Application handle expired; call getApp again"), { code: "STALE_APP" });
    return base(m, p);
  };
  let t = 0;
  const state = createAgentState();
  const runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "WPS 也关掉", decide: yes, turn: 1,
    installedId: () => "com.example.text", launch: (id) => { launched.push(id); return true; } });
  // 句柄是前一批取的（这一批刚取的过期了本来就不重取）。
  await runner.run(state, { op: "observe", app: "文本" });
  const out = await runner.run(state, { op: "act", app: "文本", commands: "window 退出" });
  assert.equal(w.quitted, true);
  assert.deepEqual(launched, [], out.text);
  assert.match(out.text, /✓ window 退出（应用退出了）/);
  assert.equal(state.app, "app-1");
});

test("⌘Q then a read with an expired handle does not relaunch the app; a later observe naming it does not open it either (12-21 Safari)", async () => {
  const yes = async (state, questions) => (questions.close ? { answers: { close: { choice: "yes", confidence: 0.9 } } } : null);
  const w = fakeWindow();
  const base = w.call;
  const launched = [];
  w.call = async (m, p) => {
    if (m === "pressKey" && p?.key === "q") { w.quitted = true; return { dispatched: true }; }
    if (m === "getApp" && w.quitted) {
      if (!launched.length) throw Object.assign(new Error("APP_UNAVAILABLE: No running or installed application matches"), { code: "APP_UNAVAILABLE" });
      return { appHandle: "app-2", name: "文本", running: true };
    }
    if (w.quitted && p?.appHandle === "app-1") throw Object.assign(new Error("STALE_APP: Application handle expired; call getApp again"), { code: "STALE_APP" });
    return base(m, p);
  };
  let t = 0;
  const state = createAgentState();
  const runnerFor = (turn) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "关掉文本", decide: yes, turn,
    installedId: () => "com.example.text", launch: (id) => { launched.push(id); return true; } });
  await runnerFor(1).run(state, { op: "observe", app: "文本" });
  let out = await runnerFor(1).run(state, { op: "act", app: "文本", commands: "key cmd+q" });
  assert.equal(w.quitted, true);
  assert.deepEqual(launched, [], out.text);
  out = await runnerFor(2).run(state, { op: "observe", app: "文本" }).catch((error) => ({ text: String(error?.message ?? error) }));
  assert.deepEqual(launched, [], out.text);
});

test("after quitting an app: in the same turn naming it (app) does not bring it back, only window 前台 does; the next turn naming it opens it", async () => {
  const yes = async (state, questions) => (questions.close ? { answers: { close: { choice: "yes", confidence: 0.9 } } } : null);
  const act = (more) => ({ op: "act", commands: "wait 1s", ...more });
  for (const [args, turn, opens] of [[act({ app: "文本" }), 1, false], [act({}), 1, false], [{ op: "observe", app: "文本" }, 1, false],
    [act({ app: "文本", commands: "window 前台" }), 1, true], [act({ app: "文本" }), 2, true], [act({}), 2, false]]) {
    const w = fakeWindow();
    const base = w.call;
    const launched = [];
    w.call = async (m, p) => {
      if (m === "getApp" && w.quitted) {
        if (!launched.length) throw Object.assign(new Error("APP_UNAVAILABLE: No running or installed application matches"), { code: "APP_UNAVAILABLE" });
        return { appHandle: "app-2", name: "文本", running: true };
      }
      if (w.quitted && p?.appHandle === "app-1") throw Object.assign(new Error("STALE_APP: Application handle expired; call getApp again"), { code: "STALE_APP" });
      return base(m, p);
    };
    let t = 0;
    const state = createAgentState();
    const runnerFor = (n) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "退出文本再打开", decide: yes, turn: n,
      installedId: (name) => (name === "文本" ? "com.example.text" : null), launch: (id) => { launched.push(id); return true; } });
    await runnerFor(1).run(state, { op: "act", app: "文本", commands: "window 退出" });
    assert.equal(w.quitted, true);
    const label = `${JSON.stringify(args)} turn ${turn}`;
    const out = await runnerFor(turn).run(state, args).catch((error) => ({ ok: false, text: String(error?.message ?? error) }));
    if (opens) {
      assert.deepEqual(launched, ["com.example.text"], `${label}\n${out.text}`);
      assert.equal(state.app, "app-2", `${label}\n${out.text}`);
    } else {
      assert.deepEqual(launched, [], `${label}\n${out.text}`);
      assert.doesNotMatch(out.text, /STALE_APP/, `${label}\n${out.text}`);
    }
  }
});

test("an app the host just quit is not reopened by a fresh state on a new turn naming it (observe, act); window 前台 still opens it (12-21 日历: fast path quit it, the model's observe relaunched it)", async () => {
  const yes = async (state, questions) => (questions.close ? { answers: { close: { choice: "yes", confidence: 0.9 } } } : null);
  for (const [args, opens] of [[{ op: "observe", app: "文本" }, false], [{ op: "act", app: "文本", commands: "window 退出" }, false],
    [{ op: "act", app: "文本", commands: "window 前台" }, true]]) {
    const w = fakeWindow();
    const base = w.call;
    const launched = [];
    w.call = async (m, p) => {
      if (m === "getApp" && w.quitted) {
        if (!launched.length) throw Object.assign(new Error("APP_UNAVAILABLE: No running or installed application matches"), { code: "APP_UNAVAILABLE" });
        return { appHandle: "app-2", name: "文本", running: true };
      }
      if (w.quitted && p?.appHandle === "app-1") throw Object.assign(new Error("STALE_APP: Application handle expired; call getApp again"), { code: "STALE_APP" });
      return base(m, p);
    };
    let t = 0;
    const quits = new Map();
    const runnerFor = (n) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "我是要退出文本", decide: yes, turn: n, quits,
      installedId: (name) => (name === "文本" ? "com.example.text" : null), launch: (id) => { launched.push(id); return true; } });
    // 快的那条路（自己的 state、第 1 轮）退出了；大模型接手（另一份 state、第 2 轮）点名它
    await runnerFor(1).run(createAgentState(), { op: "act", app: "文本", commands: "window 退出" });
    assert.equal(w.quitted, true);
    const label = JSON.stringify(args);
    const out = await runnerFor(2).run(createAgentState(), args).catch((error) => ({ ok: false, text: String(error?.message ?? error) }));
    if (opens) assert.deepEqual(launched, ["com.example.text"], `${label}\n${out.text}`);
    else {
      assert.deepEqual(launched, [], `${label}\n${out.text}`);
      assert.match(out.text, /刚刚已经退出了/, label);
    }
    // 过了一会儿（用户后来又要用它）：点名就照常打开
    if (!opens) {
      t += 120_000;
      await runnerFor(3).run(createAgentState(), { op: "act", app: "文本", commands: "wait 1s" }).catch(() => null);
      assert.deepEqual(launched, ["com.example.text"], label);
    }
  }
});

// 退出被要不要保存的框挡住，框答完应用才退（12-22 WPS：点了「不保存」，后面读界面、再写一遍退出又把它打开）
test("quit stopped by a save prompt: answering the prompt finishes the quit, and nothing after it relaunches the app (12-22)", async () => {
  const yes = async (state, questions) => {
    const k = questions.close ? "close" : questions.discard ? "discard" : null;
    return k ? { answers: { [k]: { choice: "yes", confidence: 0.9 } } } : null;
  };
  // how：点「不存储」；user：用户自己点掉的（宿主没点）
  for (const how of ["click", "user"]) {
    const w = fakeWindow();
    w.dirty = true;
    const base = w.call;
    const launched = [];
    w.call = async (m, p) => {
      if (m === "getApp" && w.quitted) {
        if (!launched.length) throw Object.assign(new Error("APP_UNAVAILABLE: No running or installed application matches"), { code: "APP_UNAVAILABLE" });
        return { appHandle: "app-2", name: "文本", running: true };
      }
      if (w.quitted && p?.appHandle === "app-1") throw Object.assign(new Error("STALE_APP: Application handle expired; call getApp again"), { code: "STALE_APP" });
      const r = await base(m, p);
      if (w.discarded) w.quitted = true;
      return r;
    };
    let t = 0;
    const quits = new Map();
    const st = createAgentState();
    const run = (turn, commands) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "关掉文本，不用保存", decide: yes, turn, quits,
      installedId: (name) => (name === "文本" ? "com.example.text" : null), launch: (id) => { launched.push(id); return true; } })
      .run(st, { op: "act", app: "文本", commands }).catch((error) => ({ ok: false, text: String(error?.message ?? error) }));
    let out = await run(1, "window 退出");
    assert.match(out.text, /应用没退出/);
    assert.ok(st.quitAsk, how);
    if (how === "click") {
      out = await run(2, "click 不存储\nwait 2s");
      assert.equal(out.ok, true, out.text);
      assert.match(out.text, /✓ click 不存储（.*应用退出了/);
    } else {
      w.sheet = false;
      w.quitted = true;
      out = await run(2, "wait 1s");
    }
    assert.ok(quits.size > 0, how);
    out = await run(2, "window 退出");
    out = await run(3, "wait 1s");
    assert.deepEqual(launched, [], `${how}\n${out.text}`);
    // 用户又要用它：调到前台照常打开
    await run(4, "window 前台");
    assert.deepEqual(launched, ["com.example.text"], how);
  }
});

test("quit stopped by a save prompt, then 取消: the quit is called off, nothing waits for it or counts the app as quit", async () => {
  const w = fakeWindow();
  w.dirty = true;
  const base = w.call;
  w.call = async (m, p) => {
    const r = await base(m, p);
    if (m === "getState" && typeof r?.tree === "string") return { ...r, tree: r.tree.replace('"存储"', '"取消"') };
    if ((m === "invoke" || m === "click") && p.elementId === "9") { w.closed = false; w.dirty = true; }
    return r;
  };
  let t = 0;
  const quits = new Map();
  const st = createAgentState();
  const run = (commands) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "关掉文本", turn: 1, quits,
    decide: async (state, questions) => (questions.close ? { answers: { close: { choice: "yes", confidence: 0.9 } } } : null) }).run(st, { op: "act", app: "文本", commands });
  await run("window 退出");
  assert.ok(st.quitAsk);
  const out = await run("click 取消");
  assert.match(out.text, /✓ click 取消/);
  assert.equal(st.quitAsk, null);
  assert.equal(st.quitApp ?? null, null);
  assert.equal(quits.size, 0);
});

function near(a, b) {
  return Math.abs(a - b) <= 6;
}

test("a window the assistant itself opened (⌘, → 设置) closes without asking while the user's words are the same; a window that was already there, or new words, still ask (12-21)", async () => {
  let t = 0;
  const w = fakeWindow();
  w.onKey = (p) => { if (p.key === ",") { w.popped = true; w.focus = "w2"; } };
  const asks = [];
  const no = async (state, questions) => {
    if (!questions.close) return null;
    asks.push(state);
    return { answers: { close: { choice: "no", confidence: 0.9 } } };
  };
  const logs = [];
  const make = (asked, turn) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked, decide: no, turn, log: (m) => logs.push(m) });
  const st = createAgentState();
  let out = await make("把文本放左边", 1).run(st, { op: "act", app: "文本", commands: "key cmd+,\nwait 1s" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /新出现 窗口「提示」/);
  out = await make("把文本放左边", 1).run(st, { op: "act", app: "文本", commands: "window 关闭" });
  assert.doesNotMatch(out.text, /用户没说要关/, out.text);
  assert.equal(asks.length, 0);
  assert.ok(logs.some((m) => /窗口 w2 是这几批里宿主打开的，直接关/.test(m)), logs.join("\n"));
  // 原来就开着的窗口：照旧问，用户没说就不关。
  const w1 = fakeWindow();
  const other = await createRunner({ call: w1.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把文本放左边", decide: no, turn: 3 }).run(st, { op: "act", app: "文本", commands: "window 关闭" });
  assert.match(other.text, /用户没说要关这个窗口/);
  assert.equal(asks.length, 1);
  // 用户说了新的话：之前记的都不算了，照旧问。
  const w3 = fakeWindow();
  w3.onKey = (p) => { if (p.key === ",") { w3.popped = true; w3.focus = "w2"; } };
  const st3 = createAgentState();
  const make3 = (asked) => createRunner({ call: w3.call, now: () => t, sleep: async (ms) => { t += ms; }, asked, decide: no, turn: 5 });
  await make3("看看设置").run(st3, { op: "act", app: "文本", commands: "key cmd+,\nwait 1s" });
  const fresh = await make3("把文本放左边").run(st3, { op: "act", app: "文本", commands: "window 关闭" });
  assert.match(fresh.text, /用户没说要关这个窗口/);
  assert.equal(asks.length, 2);
  // 十分钟以后不再算自己开的。
  const w2 = fakeWindow({ follow: true, focus: "w2" });
  t += 11 * 60_000;
  const late = await createRunner({ call: w2.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把文本放左边", decide: no, turn: 4 }).run(st, { op: "act", app: "文本", commands: "window 关闭" });
  assert.match(late.text, /用户没说要关这个窗口/);
});

test("own windows: ⌘W counts the focused window (what ⌘W closes), not the one being read; a renamed window is not taken as ours (12-21 review)", async () => {
  let t = 0;
  const w = fakeWindow();
  w.onKey = (p) => { if (p.key === ",") { w.popped = true; w.focus = "w2"; } };
  const asks = [];
  const no = async (state, questions) => {
    if (!questions.close) return null;
    asks.push(state);
    return { answers: { close: { choice: "no", confidence: 0.9 } } };
  };
  const make = (turn) => createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked: "把文本放左边", decide: no, turn });
  const st = createAgentState();
  await make(1).run(st, { op: "act", app: "文本", commands: "key cmd+,\nwait 1s" });
  // 读的是自己开的「提示」，焦点却在原来的「文稿」上：⌘W 关的是「文稿」，照旧问。
  w.focus = "w1";
  let out = await make(2).run(st, { op: "act", app: "文本", window: "提示", commands: "key cmd+w" });
  assert.equal(asks.length, 1, out.text);
  assert.match(out.text, /用户没说要关这个标签页或窗口/);
  // 自己开的窗口改了标题（换成了别的内容）：不再当成自己开的。
  w.focus = "w2";
  w.w2Title = "提示 - 合同.docx";
  out = await make(3).run(st, { op: "act", app: "文本", commands: "window 关闭" });
  assert.equal(asks.length, 2, out.text);
  assert.match(out.text, /用户没说要关这个窗口/);
});

/**
 * 快路（lib/fast.js runFast → op:task）在假的「文本」里跑：退出以后按名字取不到句柄、旧句柄过期；宿主打开（launch）以后才有新句柄。
 * finished：决策模型对「整件事做完了没有」的回答（null 是没回话）。quitBy "key"：⌘Q 也退出（脏的弹存储框）。
 */
async function fastQuitRun({ rounds, asked, finished = null, dirty = false, quitByKey = false, quitOnClose = false }) {
  const { runFast } = await import(join(PLUGIN, "lib/fast.js"));
  const asks = [];
  const decide = async (state, questions, _signal, opts) => {
    if (questions.close) return { answers: { close: { choice: "yes", confidence: 0.9 } } };
    if (questions.finished) { asks.push({ state, opts }); return finished ? { answers: { finished } } : null; }
    return null;
  };
  const w = fakeWindow();
  w.dirty = dirty;
  const base = w.call;
  const launched = [];
  w.call = async (m, p) => {
    if (m === "pressKey" && quitByKey && p?.key === "q" && (p.modifiers ?? []).some((x) => /cmd|command/i.test(x))) { if (w.dirty) w.sheet = true; else w.quitted = true; }
    if (m === "getApp" && w.quitted) {
      if (!launched.length) throw Object.assign(new Error("APP_UNAVAILABLE: No running or installed application matches"), { code: "APP_UNAVAILABLE" });
      w.quitted = false;
      w.closed = false;
      w.reopened = true;
      return { appHandle: "app-2", name: "文本", running: true };
    }
    if (w.quitted && p?.appHandle === "app-1") throw Object.assign(new Error("STALE_APP: Application handle expired; call getApp again"), { code: "STALE_APP" });
    const got = await base(m, p);
    // quitOnClose：关了最后一个窗口，应用跟着退出（还没被重新打开过时）。
    if (quitOnClose && w.closed && !w.reopened) w.quitted = true;
    return got;
  };
  let n = 0;
  const plan = { label: "fake", async *lines() { const l = rounds[n] ?? ["done"]; n += 1; for (const x of l) yield x; } };
  let t = 0;
  const runner = createRunner({ call: w.call, now: () => t, sleep: async (ms) => { t += ms; }, asked, decide, turn: "quick:t", plan,
    installedId: () => "com.example.text", launch: (id) => { launched.push(id); return true; }, screenWindows: screenOf(w) });
  const st = createAgentState();
  let raw = null;
  const out = await runFast({ place: { app: { id: "com.example.text", name: "文本" } }, said: asked, turn: "quick:t", execute: async (args) => (raw = await runner.run(st, args)) });
  return { out, raw: String(raw?.text ?? ""), n, launched, w, asks };
}

test("fast task: quitting as the last step, checked not running, and the decision model sure the whole thing is done → ✔; window / ⌘Q / menu all checked, never reopened, no raw driver error (12-21 日历)", async () => {
  const sure = { choice: "done", confidence: 0.95 };
  for (const [label, line, quitByKey] of [["window", "window 退出", false], ["key", "key cmd+q", true], ["menu", "menu 文本 > 退出文本", false]]) {
    const r = await fastQuitRun({ rounds: [[line], ["fail 不该有这一轮"]], asked: "我是要退出文本", finished: sure, quitByKey });
    assert.equal(r.w.quitted, true, label);
    assert.ok(!r.w.reopened, `${label}: reopened\n${r.raw}`);
    assert.deepEqual(r.launched, [], label);
    assert.equal(r.out.ok, true, `${label}\n${r.raw}`);
    assert.equal(r.n, 1, `${label}: no second round`);
    assert.equal(r.out.line, "文本里做好了");
    assert.match(r.raw, /^✔ 做成了：应用退出了/, label);
    assert.match(r.raw, /✓ \S+.*（应用退出了）/, label);
    assert.doesNotMatch(r.raw, /STALE_APP|APP_UNAVAILABLE/, label);
    // 问的是整件事，不带截图，界面写成应用已经退出了。
    assert.equal(r.asks.length, 1, label);
    assert.equal(r.asks[0].opts?.image, undefined, label);
    assert.equal(r.asks[0].state.user_request, "我是要退出文本");
    assert.match(r.asks[0].state.screen_change, /应用已经退出了，宿主核对过它不在运行/);
  }
  // 决策模型没把握、说没做完、没回话：收 ✘ 交给大模型（和以前一样），不开下一轮。
  for (const finished of [{ choice: "done", confidence: 0.6 }, { choice: "not_yet", confidence: 0.9 }, { choice: "unsure", confidence: 0.9 }, null]) {
    const r = await fastQuitRun({ rounds: [["window 退出"], ["fail 不该有这一轮"]], asked: "我是要退出文本", finished });
    const label = JSON.stringify(finished);
    assert.equal(r.out.ok, false, label);
    assert.equal(r.n, 1, label);
    // 只有明确说没做完才说「后面的还没做」；没把握、拿不准、没回话说没确认。
    assert.match(r.raw, finished?.choice === "not_yet" ? /^✘ 没做成：应用已经退出了，后面的还没做/ : /^✘ 没做成：应用已经退出了，没确认整件事做完了没有/, label);
    assert.ok(!r.w.reopened, label);
  }
});

test("fast task: quitting is not taken as done when more follows — restart across rounds, quit then front, quit then click (12-21 review)", async () => {
  const notYet = { choice: "not_yet", confidence: 0.9 };
  // 「重启」第 1 轮只写了退出：问了决策模型，判没做完，收 ✘ 交给大模型。
  let r = await fastQuitRun({ rounds: [["window 退出"], ["window 前台"], ["done"]], asked: "把文本重启一下", finished: notYet });
  assert.equal(r.out.ok, false, r.raw);
  assert.match(r.raw, /^✘ 没做成：应用已经退出了，后面的还没做/);
  assert.equal(r.asks.length, 1);
  // 同一轮里退出、再前台：退出不是最后一步，不走「退出就做完」，也不问；逐行写的 window 前台照常把应用打开（不再被「应用已经退出了」拦下）。
  r = await fastQuitRun({ rounds: [["window 退出", "window 前台"], ["fail 停下"]], asked: "把文本重启一下", finished: { choice: "done", confidence: 0.99 } });
  assert.equal(r.out.ok, false, r.raw);
  assert.doesNotMatch(r.raw, /✔|做成了：应用退出了/);
  assert.equal(r.asks.length, 0, r.raw);
  assert.deepEqual(r.launched, ["com.example.text"], r.raw);
  assert.doesNotMatch(r.raw, /window 前台：应用已经退出了|STALE_APP/);
  // 「退出文本再打开」同一轮里退出、再 click：click 没成，这一轮有失败，不收 ✔。
  r = await fastQuitRun({ rounds: [["window 退出", "click #2"], ["fail 停下"]], asked: "退出文本再打开", finished: { choice: "done", confidence: 0.99 } });
  assert.equal(r.out.ok, false, r.raw);
  assert.doesNotMatch(r.raw, /✔/);
  assert.equal(r.asks.length, 0, r.raw);
  assert.match(r.raw, /✗ click #2：应用已经退出了/);
});

test("fast task: a save prompt blocking the quit (window 退出 or ⌘Q) stays not done, handed to the model; the app is not reopened", async () => {
  for (const [line, quitByKey] of [["window 退出", false], ["key cmd+q", true]]) {
    const r = await fastQuitRun({ rounds: [[line], ["fail 弹出了要不要保存的框"]], asked: "我是要退出文本", finished: { choice: "done", confidence: 0.99 }, dirty: true, quitByKey });
    assert.ok(!r.w.quitted && r.w.sheet, line);
    assert.equal(r.out.ok, false, `${line}\n${r.raw}`);
    assert.match(r.out.note, /没做完/);
    assert.equal(r.asks.length, 0, line);
    assert.deepEqual(r.launched, [], line);
    assert.doesNotMatch(r.raw, /STALE_APP/, line);
  }
});

test("window 关闭 closing the last window takes the app with it: checked, ✓ (应用也退出了), no raw driver error, never reopened — also after window 前台 earlier in the same batch (12-21 review)", async () => {
  const sure = { choice: "done", confidence: 0.95 };
  // 只关窗口，应用跟着退了：和 ⌘Q 一样核对、记上退出；最后一步是它，问过整件事做完了收 ✔。
  let r = await fastQuitRun({ rounds: [["window 关闭"], ["fail 不该有这一轮"]], asked: "把文本的窗口关掉", quitOnClose: true, finished: sure });
  assert.equal(r.w.quitted, true);
  assert.ok(!r.w.reopened, r.raw);
  assert.deepEqual(r.launched, [], r.raw);
  assert.match(r.raw, /✓ window 关闭（窗口「文稿」关掉了，应用也退出了）/);
  assert.doesNotMatch(r.raw, /STALE_APP|APP_UNAVAILABLE/);
  assert.equal(r.out.ok, true, r.raw);
  assert.equal(r.n, 1);
  // 同一批先前台、再关掉最后一个窗口（应用跟着退了）：前台给的「可以重新打开」到关窗口就作废，不再把它打开。
  r = await fastQuitRun({ rounds: [["window 前台", "window 关闭"], ["fail 不该有这一轮"]], asked: "把文本的窗口关掉", quitOnClose: true, finished: sure });
  assert.equal(r.w.quitted, true, r.raw);
  assert.ok(!r.w.reopened, r.raw);
  assert.deepEqual(r.launched, [], r.raw);
  assert.match(r.raw, /✓ window 前台[\s\S]*✓ window 关闭（窗口「文稿」关掉了，应用也退出了）/);
  assert.doesNotMatch(r.raw, /STALE_APP|APP_UNAVAILABLE/);
  // 关了窗口、应用还开着：不算退出，不问「整件事」，照常走（快模型 done 收尾）。
  r = await fastQuitRun({ rounds: [["window 关闭"], ["done"]], asked: "把文本的窗口关掉", finished: sure });
  assert.ok(r.w.closed && !r.w.quitted, r.raw);
  assert.doesNotMatch(r.raw, /应用也退出了|做成了：应用退出了/);
  assert.equal(r.asks.length, 0, r.raw);
});

// ── 挪一段、拉大、缩小、摆回原样（12-21 用户：「没办法移动一段距离吗」「拖拽窗口边缘调整大小」） ──
const SCREENS = [{ frame: { ...SCREEN }, visible: { ...AREA } }];

test("window: nudge / grow / shrink / frame parse — side, tiers, percent, points; bad ones are refused", () => {
  assert.deepEqual(parseWindow("挪 左 一点"), { action: "nudge", kind: "move", side: "left", pct: NUDGE_STEPS.一点 });
  assert.deepEqual(parseWindow("挪 下 很多"), { action: "nudge", kind: "move", side: "bottom", pct: 30 });
  assert.deepEqual(parseWindow("挪 右 80"), { action: "nudge", kind: "move", side: "right", pt: 80 });
  assert.deepEqual(parseWindow("拉大 右 10%"), { action: "nudge", kind: "grow", side: "right", pct: 10 });
  assert.deepEqual(parseWindow("缩小 左右 一些"), { action: "nudge", kind: "shrink", side: "h", pct: 15 });
  assert.deepEqual(parseWindow("拉大"), { action: "nudge", kind: "grow", side: "all", pct: 5 }, "no side, no amount: all, a little");
  assert.deepEqual(parseWindow("缩小 80"), { action: "nudge", kind: "shrink", side: "all", pt: 80 });
  assert.deepEqual(parseWindow("摆到 100 80 1200 800"), { action: "frame", x: 100, y: 80, width: 1200, height: 800 });
  assert.match(parseWindow("挪 一点").error, /哪一边/, "a move needs a direction");
  assert.match(parseWindow("挪 左右 一点").error, /哪一边/, "a move goes one way");
  assert.match(parseWindow("挪 左 好远").error, /幅度/);
  assert.match(parseWindow("拉大 右 200%").error, /幅度/);
  assert.match(parseWindow("摆到 1 2 3").error, /四个数/);
  assert.equal(parseLine("window 挪 左 一点").kind, "move");
  assert.equal(narrate(parseLine("window 拉大 右 一点")), "窗口调位置大小");
});

test("nudgeTarget: tiers are a share of the visible area (width across, height down); points as given", () => {
  const now = { x: 1000, y: 400, width: 800, height: 600 };
  const left = nudgeTarget(AREA, now, { kind: "move", side: "left", pct: 5 });
  assert.deepEqual(left, { x: 1000 - Math.round(AREA.width * 0.05), y: 400, width: 800, height: 600 });
  const down = nudgeTarget(AREA, now, { kind: "move", side: "bottom", pct: 15 });
  assert.equal(down.y, 400 + Math.round(AREA.height * 0.15));
  assert.equal(nudgeTarget(AREA, now, { kind: "move", side: "right", pt: 80 }).x, 1080);
  // 右边往外拉：左边不动；左边往外拉：右边不动
  assert.deepEqual(nudgeTarget(AREA, now, { kind: "grow", side: "right", pt: 100 }), { x: 1000, y: 400, width: 900, height: 600 });
  assert.deepEqual(nudgeTarget(AREA, now, { kind: "grow", side: "left", pt: 100 }), { x: 900, y: 400, width: 900, height: 600 });
  assert.deepEqual(nudgeTarget(AREA, now, { kind: "shrink", side: "top", pt: 100 }), { x: 1000, y: 500, width: 800, height: 500 });
  // 整体：中心不动
  assert.deepEqual(nudgeTarget(AREA, now, { kind: "grow", side: "all", pt: 100 }), { x: 950, y: 350, width: 900, height: 700 });
  assert.deepEqual(nudgeTarget(AREA, now, { kind: "shrink", side: "h", pt: 100 }), { x: 1050, y: 400, width: 700, height: 600 });
});

test("nudgeTarget: clamped to the visible area; never smaller than the floor; already at the edge → unchanged", () => {
  const right = AREA.x + AREA.width;
  const bottom = AREA.y + AREA.height;
  const nearLeft = { x: AREA.x + 50, y: 400, width: 800, height: 600 };
  assert.equal(nudgeTarget(AREA, nearLeft, { kind: "move", side: "left", pct: 30 }).x, AREA.x, "stops at the dock");
  const nearTop = { x: 500, y: AREA.y + 10, width: 800, height: 600 };
  assert.equal(nudgeTarget(AREA, nearTop, { kind: "move", side: "top", pct: 30 }).y, AREA.y, "stops under the menu bar");
  const nearRight = { x: right - 820, y: 400, width: 800, height: 600 };
  assert.equal(nudgeTarget(AREA, nearRight, { kind: "move", side: "right", pct: 30 }).x, right - 800);
  const nearBottom = { x: 500, y: bottom - 610, width: 800, height: 600 };
  assert.equal(nudgeTarget(AREA, nearBottom, { kind: "move", side: "bottom", pct: 30 }).y, bottom - 600, "stops above the dock line");
  // 往外拉碰到屏幕边就停在边上；整体拉大最大和屏幕一样，推回屏幕里
  assert.deepEqual(nudgeTarget(AREA, nearRight, { kind: "grow", side: "right", pt: 500 }), { x: right - 820, y: 400, width: 820, height: 600 });
  assert.deepEqual(nudgeTarget(AREA, nearLeft, { kind: "grow", side: "left", pt: 500 }), { x: AREA.x, y: 400, width: 850, height: 600 });
  const big = nudgeTarget(AREA, nearRight, { kind: "grow", side: "all", pct: 99 });
  assert.deepEqual(big, { ...AREA }, "grown to the whole visible area at most");
  // 缩小不小于下限；本来就比下限小的不再缩
  const small = nudgeTarget(AREA, { x: 500, y: 400, width: 300, height: 200 }, { kind: "shrink", side: "left", pct: 30 });
  assert.equal(small.width, NUDGE_MIN.width);
  assert.equal(small.x + small.width, 800, "the right edge stays");
  const tiny = { x: 500, y: 400, width: 200, height: 120 };
  assert.deepEqual(nudgeTarget(AREA, tiny, { kind: "shrink", side: "all", pct: 30 }), tiny);
  // 本来就贴着左边：不动
  const atLeft = { x: AREA.x, y: 400, width: 800, height: 600 };
  assert.deepEqual(nudgeTarget(AREA, atLeft, { kind: "move", side: "left", pct: 5 }), atLeft);
  // 本来就伸到屏幕外面的那一边不往回拉
  const out = { x: AREA.x - 100, y: 400, width: 800, height: 600 };
  assert.equal(nudgeTarget(AREA, out, { kind: "move", side: "left", pct: 5 }).x, AREA.x - 100);
});

test("screens: the system's screens (bottom-left origin) come in as window coordinates; the window's screen is the one its center is on", () => {
  const raw = JSON.stringify([{ frame: { x: 0, y: 0, width: 3440, height: 1440 }, visible: { x: 79, y: 30, width: 3361, height: 1410 } }, { frame: { x: 3440, y: 0, width: 1920, height: 1080 }, visible: { x: 3440, y: 25, width: 1920, height: 1055 } }]);
  const list = parseScreens(raw);
  assert.equal(list.length, 2);
  assert.deepEqual(visibleFor(list, { x: 100, y: 100, width: 800, height: 600 }), { x: 79, y: 30, width: 3361, height: 1410 });
  assert.deepEqual(visibleFor(list, { x: 3500, y: 100, width: 800, height: 600 }).x, 3440);
  assert.equal(visibleFor(list, { x: 9000, y: 9000, width: 10, height: 10 }), null);
  assert.equal(parseScreens("oops"), null);
  assert.equal(parseScreens("[]"), null);
});

test("window 挪: moves by a share of the visible area, reads back, says where it was and where it is now", async () => {
  const w = fakeWindow({ bounds: { x: 1000, y: 400, width: 800, height: 450 } });
  const r = await placeWindow(parseWindow("挪 左 一点"), ioFor(w, { screens: async () => SCREENS }));
  assert.equal(r.ok, true, r.note);
  const dx = Math.round(AREA.width * 0.05);
  assert.deepEqual(box(w.bounds), { x: 1000 - dx, y: 400, width: 800, height: 450 });
  assert.match(r.note, new RegExp(`往左挪了一段了：现在 ${1000 - dx},400 起 800×450（原来 1000,400 起 800×450）`));
  assert.ok(!w.calls.includes("performAction:AXWindow.AXSize.Set"), "the size is not touched");
});

test("window 挪: already against the edge → nothing written, said so", async () => {
  const w = fakeWindow({ bounds: { x: AREA.x, y: 400, width: 800, height: 450 } });
  const r = await placeWindow(parseWindow("挪 左 一些"), ioFor(w, { screens: async () => SCREENS }));
  assert.equal(r.ok, true);
  assert.match(r.note, /已经贴着屏幕边了，没再动/);
  assert.ok(!w.calls.some((c) => /AXPosition|AXSize/.test(c)));
});

test("window 拉大 / 缩小 an edge: the other edge stays; clamped to the screen; read back", async () => {
  const w = fakeWindow({ bounds: { x: 1000, y: 400, width: 800, height: 450 } });
  const io = ioFor(w, { screens: async () => SCREENS });
  let r = await placeWindow(parseWindow("拉大 左 200"), io);
  assert.equal(r.ok, true, r.note);
  assert.deepEqual(box(w.bounds), { x: 800, y: 400, width: 1000, height: 450 });
  assert.match(r.note, /左边往外拉了：现在 800,400 起 1000×450（原来 1000,400 起 800×450）/);
  r = await placeWindow(parseWindow("缩小 右 300"), io);
  assert.deepEqual(box(w.bounds), { x: 800, y: 400, width: 700, height: 450 });
  // 往下拉到程序坞那条线为止
  r = await placeWindow(parseWindow("拉大 下 5000"), io);
  assert.equal(w.bounds.y + w.bounds.height, AREA.y + AREA.height);
});

test("window 缩小 against the app's minimum size: the edge that should stay is put back; the result says the limit", async () => {
  const w = fakeWindow({ minWidth: 600, bounds: { x: 1000, y: 400, width: 800, height: 450 } });
  const r = await placeWindow(parseWindow("缩小 左 400"), ioFor(w, { screens: async () => SCREENS }));
  assert.equal(r.ok, true, r.note);
  assert.equal(w.bounds.width, 600);
  assert.equal(w.bounds.x + w.bounds.width, 1800, "the right edge did not move");
  assert.match(r.note, /只缩到 600×450/);
  const stuck = fakeWindow({ minWidth: 800, bounds: { x: 1000, y: 400, width: 800, height: 450 } });
  const r2 = await placeWindow(parseWindow("缩小 左右 一些"), ioFor(stuck, { screens: async () => SCREENS }));
  assert.equal(r2.ok, false);
  assert.match(r2.note, /应用不让窗口再小了/);
  assert.deepEqual(box(stuck.bounds), { x: 1000, y: 400, width: 800, height: 450 }, "left where it was");
});

test("window 摆到: back to a given place and size (undo)", async () => {
  const w = fakeWindow({ bounds: { x: 800, y: 400, width: 1000, height: 450 } });
  const r = await placeWindow(parseWindow("摆到 1000 400 800 450"), ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.deepEqual(box(w.bounds), { x: 1000, y: 400, width: 800, height: 450 });
  assert.match(r.note, /摆回原样了/);
});

test("window 挪 with no screen list: measures the area, puts the window back, then moves it", async () => {
  const w = fakeWindow({ bounds: { x: 1000, y: 400, width: 800, height: 450 } });
  const r = await placeWindow(parseWindow("挪 右 一点"), ioFor(w));
  assert.equal(r.ok, true, r.note);
  assert.equal(w.bounds.width, 800, "size back to what it was");
  assert.equal(w.bounds.height, 450);
  assert.ok(w.bounds.x > 1000);
});

test("window 拉大 one edge against the app's maximum size: the other edge does not follow; the result says how far it got", async () => {
  const w = fakeWindow({ maxWidth: 900, bounds: { x: 1000, y: 400, width: 800, height: 450 } });
  const r = await placeWindow(parseWindow("拉大 左 300"), ioFor(w, { screens: async () => SCREENS }));
  assert.equal(r.ok, true, r.note);
  assert.equal(w.bounds.width, 900);
  assert.equal(w.bounds.x + w.bounds.width, 1800, "the right edge stayed");
  assert.match(r.note, /只拉到 900×450，没到 1100×450/);
});

test("window 拉大 written half way (position in, size refused) → put back; when it cannot go back, says what changed", async () => {
  const refuse = (attr) => Object.assign(new Error(`${attr} is not writable on this element`), { code: "INVALID_ARGUMENT" });
  const w = fakeWindow({ bounds: { x: 1000, y: 400, width: 800, height: 450 } });
  w.onSet = (attr) => { if (attr === "AXSize") throw refuse(attr); };
  const r = await placeWindow(parseWindow("拉大 左 200"), ioFor(w, { screens: async () => SCREENS }));
  assert.equal(r.ok, false);
  assert.match(r.note, /已放回原样/);
  assert.deepEqual(box(w.bounds), { x: 1000, y: 400, width: 800, height: 450 });
  // 位置写进去了一次，之后再写不进（放不回去）
  const v = fakeWindow({ bounds: { x: 1000, y: 400, width: 800, height: 450 } });
  let positions = 0;
  v.onSet = (attr) => { if (attr === "AXSize" || (attr === "AXPosition" && ++positions > 1)) throw refuse(attr); };
  const r2 = await placeWindow(parseWindow("拉大 左 200"), ioFor(v, { screens: async () => SCREENS }));
  assert.equal(r2.ok, false);
  assert.match(r2.note, /位置挪了，大小没改，没能放回原样（原来 1000,400 起 800×450）/);
});

// 12-21 真机：访达在运行、一个窗口都没有（只剩桌面），show、activate、读界面全报「认不出窗口」（AX -25201），
// window 前台 和同一批后面的都把驱动原话交了出去，模型最后用 bash 去开。
test("window 前台: an app that runs with no window (AX -25201) is reopened like a Dock click; no driver words in the result; without window 前台 nothing is opened", async () => {
  const noWindow = () => Object.assign(new Error("ToolCallError: NATIVE_ERROR: Accessibility resolve window ID failed with error -25201"), { code: "NATIVE_ERROR" });
  const make = ({ opens = true } = {}) => {
    const w = fakeWindow();
    const s = { windowed: false, launched: [] };
    const call = async (method, params) => {
      if (method === "getApp") return { appHandle: "app-1", name: params.selector, bundleId: "com.example.files", running: true };
      if (!s.windowed && /^(getState|show|activate)$/.test(method)) throw noWindow();
      // 没有窗口时只列得出桌面那一层（整块屏幕、没标题）。
      if (!s.windowed && method === "listWindows") return [{ windowId: "d1", appName: "文本", title: "", bounds: { ...SCREEN }, isOnScreen: true }];
      return w.call(method, params);
    };
    let t = 0;
    const screenWindows = () => (s.windowed ? [{ id: "w1", owner: "文本", title: "文稿", bounds: [w.bounds.x, w.bounds.y, w.bounds.width, w.bounds.height], layer: 0, onScreen: true }] : []);
    const runner = createRunner({ call, now: () => t, sleep: async (ms) => { t += ms; }, screenWindows,
      launch: async (id) => { s.launched.push(id); if (opens) s.windowed = true; return true; } });
    return { runner, s };
  };
  const raw = /25201|NATIVE_ERROR|resolve window|CODE_RUN_FAILED/;
  let { runner, s } = make();
  let out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "window 前台" });
  assert.equal(out.ok, true, out.text);
  assert.match(out.text, /调到前台了/);
  assert.deepEqual(s.launched, ["com.example.files"], "asked the system to open it once (activate + reopen)");
  assert.doesNotMatch(out.text, raw);
  // 让它开窗口也没开出来：照实说，不带驱动原话。
  ({ runner, s } = make({ opens: false }));
  out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "window 前台\nkey cmd+n" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /✗ window 前台：「文本」在运行，但没有打开的窗口，宿主让它开一个（和在程序坞里点它一样）也没开出来/);
  assert.doesNotMatch(out.text, raw);
  assert.equal(s.launched.length, 1, "tried once per batch");
  // 没写 window 前台：不替它开窗口；读界面、按键都不把驱动原话交出去。
  ({ runner, s } = make());
  out = await runner.run(createAgentState(), { op: "observe", app: "文本" });
  assert.doesNotMatch(out.text, raw, out.text);
  assert.match(out.text, /没读到/);
  out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "key cmd+n" });
  assert.doesNotMatch(out.text, raw, out.text);
  assert.deepEqual(s.launched, []);
});

// 12-21 复审：树里没有 AXWindow、但驱动照常读得出来的应用（只有面板那类）：window 前台照旧调前台，不说「没有打开的窗口」。
test("window 前台: an app whose tree has no AXWindow but reads fine is still brought to the front (only the driver's no-window error means no window)", async () => {
  const w = fakeWindow();
  const launched = [];
  const call = async (method, params) => {
    const r = await w.call(method, params);
    if (method === "getState" && typeof r?.tree === "string") return { ...r, tree: r.tree.split("\n").filter((l) => !/AXWindow/.test(l)).join("\n") };
    return r;
  };
  let t = 0;
  const screenWindows = () => [{ id: "w1", owner: "文本", title: "文稿", bounds: [w.bounds.x, w.bounds.y, w.bounds.width, w.bounds.height], layer: 0, onScreen: true }];
  const runner = createRunner({ call, now: () => t, sleep: async (ms) => { t += ms; }, screenWindows, launch: async (id) => { launched.push(id); return true; } });
  const out = await runner.run(createAgentState(), { op: "act", app: "文本", commands: "window 前台" });
  assert.doesNotMatch(out.text, /在运行，但没有打开的窗口/, out.text);
  assert.match(out.text, /✓ window 前台/, out.text);
});

test("the desktop tool passes on that the sentence was already judged (QUICK_EXEC sure): that one close is done without asking; without it the check asks", async () => {
  const { createDesktopTool } = await import(join(PLUGIN, "index.js"));
  const { QUICK_EXEC } = await import(join(PLUGIN, "lib/fast.js"));
  for (const sure of ["close", undefined]) {
    const w = fakeWindow();
    let asks = 0;
    const tool = createDesktopTool({
      driverFor: () => ({ call: w.call }),
      askedFor: (exec) => exec[QUICK_EXEC].said, turnFor: (exec) => exec[QUICK_EXEC].turn, userTurnFor: () => true,
      decide: async (_s, q) => { if (!q.close) return null; asks += 1; return { answers: { close: { choice: "no", confidence: 0.95 } } }; },
    });
    const out = await tool.execute({ op: "act", app: "文本", commands: "window 关闭" }, { agent: { session: { id: "s1" } }, signal: new AbortController().signal, [QUICK_EXEC]: { said: "关闭文本", turn: "quick:s1:1", sure } });
    assert.deepEqual([Boolean(w.closed), asks], sure ? [true, 0] : [false, 1], String(out?.text ?? out));
  }
});

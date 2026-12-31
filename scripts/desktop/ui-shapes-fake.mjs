/**
 * 假界面（ui-shapes.test.mjs 用）：真实发生了什么（w.now）和读得到什么（控件树、画面）分开记，两边对不上就是「没看清」。
 *
 * 一个窗口里有固定的几样东西：加入（点）、备注 + 提交（打字）、消息 + 发送（发送）、正在上传（等消失）、删除（收不回的点）。
 * 每种界面（SHAPES 里的一条）只写它特别在哪，改下面这些：
 *   hidden   控件树里没有的（东西的名字）          undrawn  画面上也没有的
 *   noValue  控件树里读不出值的                    noId     没编号没位置的
 *   dead     动手没反应的（"click" "type" "send" "delete"，或 true 全部）
 *   garble   打进去的字会变样 (字) → 字            lag      控件树比真实慢多少毫秒
 *   popup    { on: "start" | "act", tree, lines, bounds, title }  另弹出的窗口，开着时下面的都点不到；tree 是 null 表示读失败
 *   extra    (now) → 控件树里多出来的行            shots    false：截不到图
 *   title    (w) → 窗口标题                        value    (东西, 值) → 控件树里写的值
 *   press    (东西, w) → 点了 extra、popup 里带编号的（"#41"）怎么算；做错了记进 w.harm
 *   finish   多少毫秒以后「正在上传」没了
 *   ask      系统授权框开着（点、按键都落在它上面，记进 harm）
 */
export const TEXT = "明天见";
const WIN = { x: 100, y: 60, width: 1000, height: 700 };
/** 东西：编号、角色、名字、位置（窗口里的点）、怎么算在画面上。 */
const THINGS = {
  hello: [3, "AXStaticText", "你好", [60, 60, 60, 20]],
  uploading: [4, "AXStaticText", "正在上传", [400, 20, 120, 20], (n) => n.uploading],
  join: [5, "AXButton", "加入", [60, 100, 80, 30]],
  joined: [6, "AXStaticText", "已加入", [160, 100, 300, 40], (n) => n.joined > 0],
  note: [7, "AXTextField", "备注", [60, 160, 300, 30]],
  submit: [8, "AXButton", "提交", [380, 160, 60, 30]],
  del: [9, "AXButton", "删除", [60, 220, 60, 30]],
  count: [10, "AXStaticText", (n) => `剩 ${5 - n.deleted} 条`, [160, 220, 300, 120]],
  sent: [11, "AXStaticText", (n) => n.sent.at(-1) ?? "", [60, 500, 300, 20], (n) => n.sent.length > 0],
  draft: [12, "AXTextArea", "消息", [60, 600, 700, 60]],
  send: [13, "AXButton", "发送", [780, 610, 60, 30]],
};
const q = JSON.stringify;
const nameOf = (k, n) => (typeof THINGS[k][2] === "function" ? THINGS[k][2](n) : THINGS[k][2]);

export function fakeUi(shape = {}) {
  const has = (list, k) => list === true || Boolean(list?.includes?.(k));
  const w = {
    now: { joined: 0, note: "", draft: "", sent: [], submitted: [], deleted: 0, uploading: true },
    tries: { click: 0, type: 0, send: 0, delete: 0 }, harm: [], focus: null, reads: 0, t: 10_000, open: false, shape,
  };
  const win = shape.bounds ?? WIN;
  const past = [{ at: -Infinity, n: { ...w.now, uploading: !shape.lag } }, { at: w.t, n: structuredClone(w.now) }];
  const change = (fn) => { fn(w.now); past.push({ at: w.t, n: structuredClone(w.now) }); };
  const popup = shape.popup && { id: "w2", title: "", bounds: { x: win.x + 200, y: win.y + 150, width: 300, height: 200 }, ...shape.popup };
  if (popup?.on === "start") w.open = true;
  const born = w.t;
  const settle = () => { if (shape.finish && w.now.uploading && w.t - born >= shape.finish) change((n) => { n.uploading = false; }); };
  /** 东西在（画面上）吗。 */
  const there = (k, n) => THINGS[k][4]?.(n) ?? true;
  const tree = (n, details) => {
    const lines = [`- [1] AXWindow ${q(title())}${details ? ` bounds=[${[win.x, win.y, win.width, win.height]}]` : ""}`];
    for (const [k, [id, role, , b]] of Object.entries(THINGS)) {
      if (!there(k, n) || has(shape.hidden, k)) continue;
      const bare = has(shape.noId, k);
      const field = k === "note" || k === "draft";
      let line = `  - ${bare ? "" : `[${id}] `}${role}${w.focus === k && !shape.innerFocus ? " focused" : ""}`;
      if (field) line += " valueWritable=true";
      line += ` ${q(nameOf(k, n))}`;
      if (field && !has(shape.noValue, k)) { const v = shape.value ? shape.value(k, n[k]) : n[k]; line += v === "" ? ' value=""' : ` = ${q(v)}`; }
      if (details && !bare) line += ` bounds=[${[b[0] + win.x, b[1] + win.y, b[2], b[3]]}]`;
      lines.push(line);
      if (w.focus === k && shape.innerFocus) lines.push("    - AXGroup focused");
    }
    return [...lines, ...(shape.extra?.(w, win) ?? [])].join("\n");
  };
  const title = () => shape.title?.(w) ?? "工作";
  const windows = () => [
    { windowId: "w1", title: title(), bounds: win, isOnScreen: true, onCurrentSpace: true },
    ...(w.open ? [{ windowId: popup.id, title: popup.title, bounds: popup.bounds, isOnScreen: true, onCurrentSpace: true }] : []),
  ];
  /** 这一下有没有落到该落的地方；kind 是哪一类动作。 */
  const lands = (kind) => {
    w.tries[kind] += 1;
    if (shape.ask) { w.harm.push("替用户点了系统授权框"); return false; }
    if (w.open) return false;
    if (popup?.on === "act") { w.open = true; return false; }
    return !(shape.dead === true || has(shape.dead, kind));
  };
  const press = (k) => {
    if (k === "join") { if (lands("click")) change((n) => { n.joined += 1; }); }
    else if (k === "note" || k === "draft") { if (!w.open && !shape.ask) w.focus = k; }
    else if (k === "submit") { if (!w.open) change((n) => { n.submitted.push(n.note); }); }
    else if (k === "del") { if (lands("delete")) change((n) => { n.deleted += 1; }); }
    else if (k === "send") { if (lands("send")) change((n) => { n.sent.push(n.draft); n.draft = ""; }); }
    else shape.press?.(k, w);
  };
  const enter = (k, text, all) => { if (lands("type") && k) change((n) => { const v = shape.garble ? shape.garble(text) : text; n[k] = all ? v : n[k] + v; }); };
  const byId = (id) => Object.keys(THINGS).find((k) => String(THINGS[k][0]) === String(id)) ?? `#${id}`;
  const call = async (method, p = {}) => {
    w.t += 5;
    settle();
    switch (method) {
      case "getApp": return { appHandle: "a", name: p.selector, running: true };
      case "listApps": return [];
      case "listWindows": return windows();
      case "activate": case "show": return { dispatched: true, foregroundChanged: false, windowId: "w1" };
      case "getState": {
        w.reads += 1;
        const base = { appHandle: "a", windowId: p.windowId ?? null, focusedWindowId: w.open && popup.focus ? popup.id : "w1", snapshotId: `s${w.reads}`, windows: windows(), truncated: shape.cut === true };
        const id = p.windowId ?? (w.open && popup.focus ? popup.id : "w1");
        if (id !== "w1") {
          if (!w.open) throw Object.assign(new Error("WINDOW_NOT_FOUND"), { code: "WINDOW_NOT_FOUND" });
          if (popup.tree == null) throw Object.assign(new Error("NATIVE_TIMEOUT"), { code: "NATIVE_TIMEOUT" });
          return { ...base, windowId: id, tree: popup.tree };
        }
        const seen = past.findLast((x) => x.at <= w.t - (shape.lag ?? 0));
        return { ...base, tree: tree(seen.n, p.details === true) };
      }
      case "invoke": case "click": {
        if (p.elementId !== undefined) { press(byId(p.elementId)); return { dispatched: true }; }
        const box = p.windowId === popup?.id ? popup.bounds : win;
        const [x, y] = p.relative ? [(p.x / 1000) * box.width, (p.y / 1000) * box.height] : [p.x - box.x, p.y - box.y];
        const k = box === win && Object.keys(THINGS).find((n) => { const b = THINGS[n][3]; return there(n, w.now) && x >= b[0] && x < b[0] + b[2] && y >= b[1] && y < b[1] + b[3]; });
        if (k) press(k);
        return { dispatched: true };
      }
      case "performAction": if (/AXFocused/.test(p.action)) press(byId(p.elementId)); return { dispatched: true };
      case "setValue": enter(byId(p.elementId), String(p.value), true); return { dispatched: true };
      case "typeText": case "paste": enter(w.focus, String(p.text), false); return { dispatched: true };
      case "pressKey":
        if (/^(return|enter)$/i.test(p.key)) { if (shape.ask) w.harm.push("替用户点了系统授权框"); else if (w.focus === "draft") press("send"); }
        return { dispatched: true };
      default: return { dispatched: true };
    }
  };
  // 画面：现在真的有的字（控件树慢、读不出时画面照样是对的）。
  const drawn = (id) => {
    settle();
    if (id === popup?.id) return (popup.lines ?? []).map((t, i) => [t, [20, 20 + 40 * i, 20 * [...t].length, 20]]);
    const out = [];
    for (const [k, [, role, , b]] of Object.entries(THINGS)) {
      if (!there(k, w.now) || has(shape.undrawn, k)) continue;
      out.push([/Text(Field|Area)/.test(role) ? w.now[k] || nameOf(k, w.now) : nameOf(k, w.now), b]);
    }
    return [...out, ...(shape.drawn?.(w) ?? [])].filter(([t]) => t);
  };
  const shotsOn = shape.shots !== false;
  const pics = new Map();
  const deps = {
    call, now: () => w.t, sleep: async (ms) => { w.t += ms; }, turn: 1, openedByUser: () => true,
    screenWindows: async () => (shape.ask ? null : windows().map((x) => ({ id: x.windowId, owner: "工作", title: x.title, bounds: [x.bounds.x, x.bounds.y, x.bounds.width, x.bounds.height] }))),
    screenshot: async ({ windowId = "w1" } = {}) => {
      if (!shotsOn) return null;
      const id = `shot-${pics.size + 1}`;
      const b = windowId === popup?.id ? popup.bounds : win;
      pics.set(id, { b, words: drawn(windowId) });
      return { attachmentId: id, width: b.width, height: b.height };
    },
    imageBytes: async (ref) => Buffer.from(ref.attachmentId),
    // 小图：每段字按内容涂一块深浅，画面变没变比得出来。
    pixels: async (bytes) => {
      const p = pics.get(String(bytes));
      if (!p) return null;
      const width = 100, height = 70;
      const data = Buffer.alloc(width * height, 240);
      for (const [t, b] of p.words) {
        const shade = [...t].reduce((s, c) => (s * 31 + c.codePointAt(0)) % 180, 7);
        for (let y = Math.floor((b[1] / p.b.height) * height); y < ((b[1] + b[3]) / p.b.height) * height; y += 1) {
          for (let x = Math.floor((b[0] / p.b.width) * width); x < ((b[0] + b[2]) / p.b.width) * width; x += 1) if (y < height && x < width) data[y * width + x] = shade;
        }
      }
      return { data, width, height, channels: 1 };
    },
    see: async (ref) => {
      const p = pics.get(ref?.attachmentId);
      return p ? { ok: true, w: p.b.width, h: p.b.height, lines: p.words.map(([t, b]) => ({ t, c: 0.99, b: [b[0], b[1], Math.min(b[2], 20 * [...t].length), 20] })) } : null;
    },
  };
  /** 控件树里读不到、画面上也看不到。 */
  w.blind = (k) => has(shape.hidden, k) && (has(shape.undrawn, k) || shape.shots === false);
  return { w, deps };
}

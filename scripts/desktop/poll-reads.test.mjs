// 轮询读界面（wait / expect / 等稳 / 等菜单效果 / 等目标出现）读得少（12-21 微信：每读一次界面，左边会话列表就把可见区下面
// 预先排好的两行滚进来；固定 0.2 秒整个应用读一遍，50 秒里列表自己滚了 60 多行）。
//   cd /Volumes/Work/<仓库> && node --test scripts/desktop/poll-reads.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { createRunner, createAgentState, pollGaps } = await import(join(PLUGIN, "lib/run.js"));

/**
 * 一个聊天应用：主窗口（左边会话列表、右边消息列表、消息框）加 12 个不在屏幕上的小窗口（和真的一样一共 13 个）。
 * 和真的驱动一样：只读一个窗口时，回的根是这个窗口和菜单栏；读满 maxElements 就截断、报 truncated。
 * 不限节点数的读（整个应用读、只读一个窗口不限的）会把会话列表往下滚两行（a.scrolled，o.scrolls 为 false 时不滚：界面一直没变）。
 * o.msgAt：到这个时间（假时钟）消息列表里出现 o.msg（o.deep：在 14 层以下，像网页里的字）；
 * o.popupAt：到这个时间弹出一个单独的结果窗口，里面有 o.popupText；o.loadingUntil：在这之前消息列表里有「正在加载」；
 * o.bulk：会话列表有这么多行（多过轻读的节点数上限，轻读总被截断）。
 */
function chatApp({ msgAt = Infinity, msg = "你好", deep = false, popupAt = Infinity, popupText = "搜索结果", loadingUntil = -Infinity, scrolls = true, bulk = 14 } = {}) {
  const clock = { t: 0 };
  const a = { clock, reads: [], scrolled: 0, typed: "", sent: [] };
  const sessions = () => Array.from({ length: bulk }, (_, i) => `会话 ${i + 1 + a.scrolled}`);
  const nest = (d, line) => `${"  ".repeat(d)}- ${line}`;
  const deepMsg = () => [...Array.from({ length: 12 }, (_, k) => nest(4 + k, "AXGroup")), nest(16, `[4] AXStaticText "${msg}"`)];
  const mainTree = () => [
    '- [0] AXWindow "微信" actions=["AXRaise"]',
    '  - [1] AXButton "通讯录"',
    '  - [2] AXGroup',
    '    - [3] AXList "消息" id="chat_message_list"',
    '      - AXStaticText "昨天的消息"',
    ...(clock.t < loadingUntil ? ['      - AXStaticText "正在加载"'] : []),
    ...(clock.t >= msgAt ? (deep ? deepMsg() : [`      - [4] AXStaticText "${msg}"`]) : []),
    ...a.sent.map((s) => `      - AXStaticText "${s}"`),
    `    - [5] AXTextArea valueWritable=true focused "输入" value="${a.typed}"`,
    '    - [6] AXList "会话" id="session_list"',
    ...sessions().map((s, i) => `      - [${10 + i}] AXStaticText "${s}"`),
  ];
  const menuBar = ['- [9000] AXMenuBar', '  - [9001] AXMenuBarItem "文件"'];
  const popupUp = () => clock.t >= popupAt;
  const windows = () => [
    { windowId: "main", appName: "微信", title: "微信", bounds: { x: 0, y: 0, width: 1000, height: 900 }, isOnScreen: true, onCurrentSpace: true },
    ...(popupUp() ? [{ windowId: "pop", appName: "微信", title: "", bounds: { x: 100, y: 100, width: 400, height: 300 }, isOnScreen: true, onCurrentSpace: true }] : []),
    ...Array.from({ length: 12 }, (_, i) => ({ windowId: `off${i}`, appName: "微信", title: "", bounds: { x: 0, y: 0, width: 300, height: 300 }, isOnScreen: false, onCurrentSpace: null })),
  ];
  const popTree = () => ['- [8000] AXWindow subrole=AXDialog ""', `  - [8001] AXStaticText "${popupText}"`];
  let snap = 0;
  a.call = async (method, params = {}) => {
    switch (method) {
      case "getApp": return { appHandle: "wx-1", name: "微信", bundleId: "com.tencent.xinWeChat", running: true };
      case "listWindows": return windows();
      case "activate": return { dispatched: false, foreground: { targetPid: 1, after: { frontPid: 1, focusedWindowId: "main", frontWindowId: "main", frontWindowPid: 1 } } };
      case "show": return { dispatched: false, windowId: "main" };
      case "getState": {
        snap += 1;
        const limited = params.maxDepth != null || params.maxElements != null;
        const kind = limited ? "light" : params.windowId ? "window" : "app";
        a.reads.push({ at: clock.t, kind, window: params.windowId ?? null, maxDepth: params.maxDepth ?? null, maxElements: params.maxElements ?? null, full: kind === "app" });
        clock.t += 30;
        let lines = params.windowId === "pop" ? [...popTree(), ...menuBar]
          : params.windowId === "main" ? [...mainTree(), ...menuBar]
          : [...mainTree(), ...(popupUp() ? popTree() : []), ...menuBar];
        let truncated = false;
        if (params.maxElements != null && lines.length > params.maxElements) { lines = lines.slice(0, params.maxElements); truncated = true; }
        if (params.maxDepth != null) {
          const cut = lines.filter((l) => l.match(/^ */)[0].length / 2 < params.maxDepth);
          if (cut.length < lines.length) { lines = cut; truncated = true; }
        }
        // 不限的读：读到了列表可见区下面的两行，应用把它们滚进来（下一次读到的列表往下挪两行）。
        if (!limited && params.windowId !== "pop" && scrolls) a.scrolled += 2;
        return { appHandle: "wx-1", windowId: params.windowId ?? null, focusedWindowId: popupUp() ? "pop" : "main", snapshotId: `s${snap}`, tree: lines.join("\n"), windows: windows(), truncated };
      }
      case "typeText": a.typed += params.text; return { dispatched: true };
      case "pressKey":
        if (params.key === "return" && a.typed) { a.sent.push(a.typed); a.typed = ""; }
        return { dispatched: true };
      case "performAction":
      case "invoke":
      case "click": return { dispatched: true };
      case "screenshot": throw new Error("no screenshot here");
      default: throw new Error(`fake chat: ${method}`);
    }
  };
  a.screen = () => [{ id: "main", owner: "微信", bundleId: "com.tencent.xinWeChat", title: "微信", bounds: [0, 0, 1000, 900], layer: 0, onScreen: true }];
  return a;
}

const runnerFor = (a, extra = {}) => createRunner({
  call: a.call,
  now: () => a.clock.t,
  sleep: async (ms) => { a.clock.t += ms; },
  screenWindows: a.screen,
  decide: async () => null,
  ...extra,
});
// 整个应用读的（13 个窗口一起）。
const full = (a) => a.reads.filter((r) => r.full);
// 轮询的读：只读一个窗口的（带节点数上限的轻读、不限的单窗口读）。
const polls = (a) => a.reads.filter((r) => !r.full);
const pollsLimited = (a) => polls(a).every((r) => r.window != null && (r.kind === "window" || r.maxElements > 0) && r.maxDepth == null);

test("poll gaps: 0.1 s start, ×1.5, at most 0.5 s", () => {
  const g = pollGaps();
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(() => g.next().value), [100, 150, 225, 338, 500, 500]);
});

test("wait 5s for text that never shows: at most 2 whole-app reads, polls read one window with limits", async () => {
  const a = chatApp();
  const out = await runnerFor(a).run(createAgentState(), { op: "act", app: "微信", commands: "wait 没有的字 5s" });
  assert.equal(out.ok, false, out.text);
  assert.match(out.text, /等了 5 秒，界面上没出现「没有的字」/);
  // 以前：0.035 → 0.3 秒退避，每次整个应用读一遍，5 秒里 20 多次（列表滚 40 多行）。
  assert.ok(full(a).length <= 2, JSON.stringify(a.reads));
  assert.ok(pollsLimited(a), JSON.stringify(polls(a)));
  // 0.1 → 0.5 秒的间隔，5 秒里十来次轻读（以前 20 次整个应用读）。
  assert.ok(a.reads.length <= 16, `reads ${a.reads.length}`);
  assert.ok(a.scrolled <= 4, `list scrolled ${a.scrolled} rows`);
});

test("expect after sending: found by a light read, no extra whole read", async () => {
  const a = chatApp({ msgAt: 1500, msg: "到了" });
  const out = await runnerFor(a, { asked: "发个你好" }).run(createAgentState(), { op: "act", app: "微信", commands: "expect 到了 5s" });
  assert.equal(out.ok, true, out.text);
  assert.ok(full(a).length <= 2, JSON.stringify(a.reads));
  assert.ok(pollsLimited(a));
});

test("expect text in a window that pops up: a new window triggers one whole read and finds it", async () => {
  const a = chatApp({ popupAt: 700, popupText: "李小萍" });
  const out = await runnerFor(a).run(createAgentState(), { op: "act", app: "微信", commands: "expect 李小萍 5s" });
  assert.equal(out.ok, true, out.text);
  // 弹出来以后第一次轻读就看到窗口变了，整窗读一次就找到了（不等到 3 秒）。
  const hit = full(a).find((r) => r.at >= 700);
  assert.ok(hit && hit.at < 2000, JSON.stringify(a.reads));
  assert.ok(full(a).length <= 3, JSON.stringify(a.reads));
});

test("expect after a batch that pinned the main window (state.windowId left over): a popup that takes focus is still searched", async () => {
  const a = chatApp({ popupAt: 1000, popupText: "李小萍" });
  const state = createAgentState();
  const r = runnerFor(a);
  await r.run(state, { op: "act", app: "微信", window: "微信", commands: "refresh" });
  const out = await r.run(state, { op: "act", app: "微信", commands: "expect 李小萍 3s" });
  assert.equal(out.ok, true, out.text);
  assert.doesNotMatch(out.text, /没出现/);
});

test("wait gone: a light read that no longer shows it is confirmed by one whole read", async () => {
  const a = chatApp({ loadingUntil: 1200 });
  const out = await runnerFor(a).run(createAgentState(), { op: "act", app: "微信", commands: "wait gone 正在加载 5s" });
  assert.equal(out.ok, true, out.text);
  assert.ok(full(a).length <= 3, JSON.stringify(a.reads));
  // 没等满 5 秒。
  assert.ok(a.clock.t < 3000, `took ${a.clock.t}`);
});

test("wait gone that stays: fails at the deadline after a whole read, not on a light read", async () => {
  const a = chatApp({ loadingUntil: Infinity });
  const out = await runnerFor(a).run(createAgentState(), { op: "act", app: "微信", commands: "wait gone 正在加载 2s" });
  assert.equal(out.ok, false);
  assert.match(out.text, /「正在加载」还在/);
});

test("wait 2s pause: polls are light reads of one window, not the whole app every 0.15 s", async () => {
  const a = chatApp({ scrolls: false });
  const out = await runnerFor(a).run(createAgentState(), { op: "act", app: "微信", commands: "wait 2s" });
  assert.equal(out.ok, true, out.text);
  // 批首一次、收尾一次（以前 2 秒里每 0.15 秒整个应用读一遍，十几次）。
  assert.ok(full(a).length <= 2, JSON.stringify(a.reads));
  assert.ok(pollsLimited(a), JSON.stringify(polls(a)));
  assert.ok(polls(a).length <= 8, `polls ${polls(a).length}`);
});

test("wait 2s on an app that does not change: waits the full 2 s (a whole-app read is never diffed against a one-window read)", async () => {
  const a = chatApp({ scrolls: false });
  const st = createAgentState();
  const run = runnerFor(a);
  await run.run(st, { op: "act", app: "微信", commands: "refresh" });
  a.reads.length = 0;
  const t0 = a.clock.t;
  const out = await run.run(st, { op: "act", app: "微信", commands: "wait 2s" });
  assert.equal(out.ok, true, out.text);
  assert.ok(a.clock.t - t0 >= 2000, `ended after ${a.clock.t - t0} ms`);
});

test("expect web text 14 levels deep that shows at 0.5 s: seen by a light read within 1 s", async () => {
  const a = chatApp({ msgAt: 500, msg: "订单已提交", deep: true });
  const out = await runnerFor(a).run(createAgentState(), { op: "act", app: "微信", commands: "expect 订单已提交 3s" });
  assert.equal(out.ok, true, out.text);
  const end = a.reads.at(-1).at;
  assert.ok(a.clock.t < 1000 || end < 1000, `took ${a.clock.t} ms`);
  assert.ok(full(a).length <= 2, JSON.stringify(a.reads));
});

test("expect in a window too big for a light read (cut): that poll reads the window without limits, not every 3 s", async () => {
  const a = chatApp({ msgAt: 500, msg: "订单已提交", bulk: 700, scrolls: false });
  const out = await runnerFor(a).run(createAgentState(), { op: "act", app: "微信", commands: "expect 订单已提交 3s" });
  assert.equal(out.ok, true, out.text);
  assert.ok(a.clock.t < 1200, `took ${a.clock.t} ms`);
  assert.ok(a.reads.some((r) => r.kind === "window"), JSON.stringify(a.reads));
});

test("light reads never become the tree the model sees: numbering comes from a whole read", async () => {
  const a = chatApp({ msgAt: 1500, msg: "到了" });
  const st = createAgentState();
  const out = await runnerFor(a).run(st, { op: "act", app: "微信", commands: "expect 到了 5s" });
  assert.equal(out.ok, true, out.text);
  assert.ok(!st.current?.shallow, "state.current is a whole read");
  assert.ok(st.current?.snapshotId, "has a snapshot to click with");
});

test("click a name that shows up a moment later: light reads while waiting, one whole read to click it", async () => {
  const a = chatApp({ msgAt: 800, msg: "李小萍发来的图片" });
  const out = await runnerFor(a, { asked: "点李小萍发来的图片" }).run(createAgentState(), { op: "act", app: "微信", commands: "click 李小萍发来的图片" });
  assert.equal(out.ok, true, out.text);
  assert.ok(polls(a).length > 0 && pollsLimited(a), JSON.stringify(a.reads));
  // 批首一次、看到了整窗读一次（要编号点）、点完收尾的。以前 1.5 秒里每 0.035 → 0.3 秒整个应用读一遍。
  assert.ok(full(a).length <= 4, JSON.stringify(a.reads));
});

for (const [name, o] of [["in reach", {}], ["14 levels deep", { deep: true }]]) {
  test(`click a name that shows up at 0.5 s (${name}): clicked within 1 s`, async () => {
    const a = chatApp({ msgAt: 500, msg: "李小萍发来的图片", ...o });
    const out = await runnerFor(a, { asked: "点李小萍发来的图片" }).run(createAgentState(), { op: "act", app: "微信", commands: "click 李小萍发来的图片" });
    assert.equal(out.ok, true, out.text);
    const hit = full(a).find((r) => r.at >= 500);
    assert.ok(hit && hit.at < 1000, JSON.stringify(a.reads));
  });
}

test("click a name in a window that pops up at 0.5 s: a new window means one whole read right away", async () => {
  const a = chatApp({ popupAt: 500, popupText: "李小萍（联系人）" });
  const out = await runnerFor(a, { asked: "点李小萍" }).run(createAgentState(), { op: "act", app: "微信", commands: "click 李小萍（联系人）" });
  assert.equal(out.ok, true, out.text);
  const hit = full(a).find((r) => r.at >= 500);
  assert.ok(hit && hit.at < 1000, JSON.stringify(a.reads));
});

test("an incognito session: reading the screen keeps no names from it (hot words, 可能是); otherwise it does", async () => {
  const { noteScreen, screenNames } = await import(join(PLUGIN, "lib/names.js"));
  noteScreen([{ role: "AXRow", name: "之前的名字" }]);
  const a = chatApp();
  await runnerFor(a, { privateNames: () => true }).run(createAgentState(), { op: "act", app: "微信", commands: "wait 没有的字 1s" });
  assert.deepEqual(screenNames(), ["之前的名字"], "nothing from the incognito read");
  const b = chatApp();
  await runnerFor(b).run(createAgentState(), { op: "act", app: "微信", commands: "wait 没有的字 1s" });
  assert.ok(screenNames().includes("通讯录"));
});

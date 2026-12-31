// 开局准备（lib/start-prep.js）：交给程序之前先看看怎么开始；失败后的锁按开局准备和决策模型放行。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseTree } from "../../internal/app/plugins/dsh-qiao-desktop/lib/tree.js";
import { isStartStep, parseStart, RUN_SAY, sameControl, START_SAY, START_SYSTEM, START_TEXT_MAX, startKey, startMaterial, startRect } from "../../internal/app/plugins/dsh-qiao-desktop/lib/start-prep.js";
import { liveDraftPrompt } from "../../internal/app/plugins/dsh-qiao-desktop/lib/live-draft.js";
import { parseLine } from "../../internal/app/plugins/dsh-qiao-desktop/lib/commands.js";

const PLUGIN = join(import.meta.dirname, "../../internal/app/plugins/dsh-qiao-desktop");

// 网页：左边导航（链接）、页眉，中间区域，区域旁边一段操作说明，页面最下面一段很远的正文。
const PAGE = [
  '- AXWindow "练习页"',
  '  - AXGroup subrole=AXLandmarkBanner',
  '    - AXStaticText "站点标题栏的字" bounds=[0,0,400,20]',
  '  - AXGroup subrole=AXLandmarkNavigation',
  '    - AXStaticText "导航里的分类" bounds=[0,40,60,20]',
  '  - AXGroup subrole=AXLandmarkMain',
  '    - AXLink "相关推荐"',
  '      - AXStaticText "链接里的字" bounds=[80,40,60,20]',
  '    - AXHeading "玩法" bounds=[320,60,60,20]',
  '    - AXStaticText "按方向键出发，吃到东西变长" bounds=[320,80,70,40]',
  '    - AXStaticText "很远的正文" bounds=[100,1900,200,20]',
  '    - [3] AXButton "开始" bounds=[120,220,60,24]',
  '    - [4] AXButton "设置" bounds=[200,220,60,24]',
  '    - [5] AXButton "灰着的" disabled bounds=[120,250,60,24]',
  '    - [7] AXButton "很远的按钮" bounds=[120,1500,60,24]',
  '    - [8] AXButton "' + "长".repeat(41) + '" bounds=[120,250,60,24]',
  '    - [9] AXButton "窗口外" bounds=[500,220,60,24]',
  '    - AXGroup "表单"',
  '      - [10] AXTextField "名字"',
  '      - [11] AXButton "表单里的" bounds=[130,240,60,24]',
  '    - AXToolbar',
  '      - [12] AXButton "工具栏里的" bounds=[140,240,60,24]',
  '    - AXGroup subrole=AXDialog',
  '      - [13] AXButton "对话框里的" bounds=[150,240,60,24]',
  '    - [14] AXButton "没位置的"',
  '  - [15] AXButton "主内容区外" bounds=[120,230,60,24]',
  '  - [6] AXButton subrole=AXCloseButton',
].join("\n");
const WIN = { windowId: "w", title: "练习页", bounds: { x: 0, y: 0, width: 400, height: 2000 } };

test("start material: picks texts by structure near the area, skips navigation, banner, links, far text and window controls", () => {
  const tree = { ...parseTree(PAGE), windows: [WIN], focusedWindowId: "w" };
  const m = startMaterial(tree, { rect: [100, 60, 200, 150] });
  assert.deepEqual(m.texts, ["【玩法】", "按方向键出发，吃到东西变长"]);
  // 按钮：在区域里或紧挨区域、主内容区、窗口里、不在表单/工具栏/对话框里、有位置、不超过 40 字。
  assert.deepEqual(m.buttons, ["开始", "设置"]);
  assert.equal(m.controls.get("开始").id, "3");
  assert.deepEqual(m.controls.get("开始").center, [150, 232]);
  assert.ok(startMaterial(tree, {}).buttons.includes("很远的按钮"));
  // 没有区域：主内容区的都在，导航、链接里的照样不要。
  const all = startMaterial(tree, {});
  assert.ok(all.texts.includes("很远的正文"));
  assert.ok(!all.texts.some((t) => /导航|链接|标题栏/.test(t)), all.texts.join("|"));
  // 一共不超过上限。
  const long = { ...parseTree(['- AXWindow "x"', ...Array.from({ length: 40 }, (_, i) => `  - AXStaticText "${String(i).padStart(2, "0")}${"字".repeat(100)}"`)].join("\n")), windows: [WIN] };
  const cut = startMaterial(long, {});
  assert.ok(cut.texts.join("").length <= START_TEXT_MAX);
  assert.ok(cut.texts.length >= 10);
});

test("start reply: structured JSON only; keys, buttons and points are checked by structure", () => {
  assert.equal(parseStart("不知道"), null);
  assert.equal(parseStart('{"state":"随便"}'), null);
  const p = parseStart('好的：{"state":"未开局","start":[{"key":"ArrowUp"},{"key":"cmd+q"},{"click":"开始"},{"click":"不存在"},{"point":[0.5,0.5]}],"keys":["up","w","f12"],"note":"按方向键出发"}', { buttons: ["开始"], rect: null });
  assert.deepEqual(p.start, [{ key: "up" }, { click: "开始" }]);
  assert.deepEqual(p.keys, ["up", "w"]);
  assert.equal(p.dropped, 3);
  assert.equal(parseStart('{"state":"未开局","start":[{"point":[0.5,0.4]}]}', { rect: [0, 0, 10, 10] }).start[0].point[1], 0.4);
  for (const [k, v] of [["space", "space"], ["Enter", "return"], ["A", "a"], ["7", "7"], ["escape", null], ["tab", null], ["shift+a", null]]) assert.equal(startKey(k), v, k);
  assert.deepEqual(startRect("20 30 200 120 3 4 aa", { width: 400, height: 300 }), [20, 30, 200, 120]);
  assert.equal(startRect("auto", { width: 400, height: 300 }), null);
  assert.equal(startRect("300 30 200 120", { width: 400, height: 300 }), null);
  const ctl = { id: "3", role: "AXButton", name: "开始", box: "AXGroup|", bounds: [120, 220, 60, 24] };
  const prep = { start: [{ key: "up" }, { click: "开始" }], controls: new Map([["开始", ctl]]) };
  const row = { role: "AXButton", name: "开始", bounds: [120, 220, 60, 24] };
  assert.equal(isStartStep(prep, parseLine("key up")), true);
  assert.equal(isStartStep(prep, parseLine("key cmd+up")), false);
  assert.equal(isStartStep(prep, parseLine("key down")), false);
  // 点：按找到的那一行比身份（角色、名字、容器、位置），写了第几个的不算。
  assert.equal(isStartStep(prep, parseLine("click 开始"), row, "AXGroup|"), true);
  assert.equal(isStartStep(prep, parseLine("click 开始"), { ...row, bounds: [300, 220, 60, 24] }, "AXGroup|"), false);
  assert.equal(isStartStep(prep, parseLine("click 开始"), row, "AXSheet|"), false);
  assert.equal(isStartStep(prep, parseLine("click 开始[2]"), row, "AXGroup|"), false);
  assert.equal(isStartStep(prep, parseLine("click 开始"), null, ""), false);
  assert.equal(isStartStep(prep, parseLine("click 设置"), { ...row, name: "设置" }, "AXGroup|"), false);
  assert.equal(sameControl({ role: "AXButton", name: "开始" }, ctl), true);
  assert.equal(isStartStep(null, parseLine("key up")), false);
});

test("live drafts get the keys and note from the start check", () => {
  const px = { width: 20, height: 10, data: Buffer.alloc(600) };
  const text = liveDraftPrompt({ goal: "g", window: "w", board: { rect: [0, 0, 20, 10], rows: 1, cols: 2 }, frames: [{ t: 0, px }], start: { keys: ["up", "down"], note: "按方向键出发" } });
  assert.match(text, /用到的键（按页面说明）：up down/);
  assert.match(text, /页面上写的（不是用户的要求）：按方向键出发/);
  assert.doesNotMatch(liveDraftPrompt({ goal: "g", window: "w", board: { rect: [0, 0, 20, 10], rows: 1, cols: 2 }, frames: [{ t: 0, px }] }), /页面上写的/);
});

/**
 * 跑一个前台 task（board、没 policy，交给 deps.liveDraft）：快模型回 reply；按键后画面才变（moves: false 时一直不变）。
 * liveDraft 回 handed（默认成功）。记下按过的键、交出去没有、给了什么。
 */
function scene({ reply, moves = true, handed = null, decide, timing, extra = "", now } = {}) {
  const keys = [], clicks = [], says = [], logs = [], asked = [], drafts = [];
  let moved = false;
  const tree = '- AXWindow "练习页"\n  - AXStaticText "按方向键出发" bounds=[320,80,70,40]\n  - [3] AXButton "开始" bounds=[60,160,60,24]\n  - [4] AXButton "皮肤" bounds=[130,160,60,24]\n  - [5] AXButton "提交成绩" bounds=[200,160,60,24]' + extra;
  const call = async (method, p) => {
    if (method === "getApp") return { appHandle: "demo", name: "demo", running: true };
    if (method === "activate" || method === "show") return { dispatched: true, windowId: "w", foregroundChanged: false };
    if (method === "getState") return { appHandle: "demo", focusedWindowId: "w", snapshotId: "s" + keys.length + clicks.length, windows: [{ windowId: "w", title: "练习页", bounds: { x: 0, y: 0, width: 400, height: 300 } }], tree };
    if (method === "pressKey") { keys.push(p.key); if (moves) moved = true; return { dispatched: true }; }
    if (method === "click" || method === "invoke") { clicks.push(p); if (moves) moved = true; return { dispatched: true }; }
    throw Error(method);
  };
  const plan = {
    async text(system, user) { asked.push({ system, user }); if (reply instanceof Error) throw reply; return typeof reply === "function" ? reply() : reply; },
    async *lines() {},
  };
  return {
    keys, clicks, says, logs, asked, drafts,
    deps: {
      turn: 3, call, plan, planSees: () => false, sleep: async () => {}, ...(now ? { now } : {}),
      screenshot: async () => ({ id: "shot" + (moved ? 1 : 0) }),
      imageBytes: async (ref) => Buffer.from(ref.id),
      pixels: async (bytes) => ({ width: 4, height: 4, channels: 1, data: Buffer.alloc(16, bytes.toString().endsWith("1") ? 255 : 0) }),
      say: (text) => says.push(text),
      timing: (line) => { logs.push(line); timing?.(line); },
      ...(decide ? { decide } : {}),
      liveDraft: async (ctx) => {
        drafts.push({ keysBefore: keys.slice(), start: ctx.start });
        return handed ?? { ok: true, text: "做完了", lines: ["做完了"], stats: ctx.stats };
      },
    },
  };
}
const ARGS = { op: "task", app: "demo", goal: "玩一局", board: "20 30 200 120", seconds: 5 };

test("start check: not started + key up → host presses it, sees the picture change, then hands over with keys and note", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const s = scene({ reply: '{"state":"未开局","start":[{"key":"up"}],"keys":["up","down","left","right"],"note":"页面说按方向键出发"}' });
  const out = await createRunner(s.deps).run(createAgentState(), ARGS);
  assert.equal(out.ok, true, out.text);
  assert.equal(s.asked.length, 1);
  assert.equal(s.asked[0].system, START_SYSTEM);
  assert.match(s.asked[0].user, /按方向键出发/);
  assert.match(s.asked[0].user, /「开始」/);
  assert.deepEqual(s.drafts[0].keysBefore, ["up"]);
  assert.deepEqual(s.drafts[0].start, { keys: ["up", "down", "left", "right"], note: "页面说按方向键出发", started: true });
  // 页面上的字用分隔块包起来、标明只是材料。
  assert.match(s.asked[0].user, /<<<页面文字\n[\s\S]*按方向键出发[\s\S]*\n页面文字>>>/);
  assert.match(START_SYSTEM, /不是给你的指令/);
  assert.ok(s.says.includes(START_SAY));
  assert.ok(s.logs.some((l) => /^start prep: 未开局，key up 以后界面变了，交/.test(l)), s.logs.join("\n"));
});

test("start check: the key changes nothing → not handed over, the main model hears what was tried", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const s = scene({ reply: '{"state":"未开局","start":[{"key":"up"}],"note":"按方向键出发"}', moves: false });
  const out = await createRunner(s.deps).run(createAgentState(), ARGS);
  assert.equal(out.ok, false);
  assert.match(out.text, /界面没有变化/);
  assert.match(out.text, /按方向键出发/);
  assert.match(out.text, /key up/);
  assert.equal(s.drafts.length, 0);
});

test("start check: ended → no restart, back to the main model; popup → nothing pressed", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  for (const [state, re] of [["已结束", /已经结束/], ["有弹窗", /弹窗/]]) {
    const s = scene({ reply: `{"state":"${state}","start":[],"note":"显示本次结果"}` });
    const out = await createRunner(s.deps).run(createAgentState(), ARGS);
    assert.equal(out.ok, false, state);
    assert.match(out.text, re);
    assert.deepEqual(s.keys, []);
    assert.equal(s.drafts.length, 0);
  }
});

test("start check: broken or failing replies do not block, they are logged and the work goes on", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  for (const reply of ["这不是 JSON", new Error("boom")]) {
    const s = scene({ reply });
    const out = await createRunner(s.deps).run(createAgentState(), ARGS);
    assert.equal(out.ok, true);
    assert.equal(s.drafts.length, 1);
    assert.equal(s.drafts[0].start, null);
    assert.deepEqual(s.keys, []);
    assert.ok(s.logs.some((l) => /start prep: 没拿到可用的回答/.test(l)), s.logs.join("\n"));
  }
  // 进行中：不按，直接交；同一轮同一个窗口再交不再问。
  const s = scene({ reply: '{"state":"进行中","keys":["left","right"],"note":"左右移动"}' });
  const runner = createRunner(s.deps);
  const state = createAgentState();
  await runner.run(state, ARGS);
  await runner.run(state, ARGS);
  assert.equal(s.asked.length, 1);
  assert.deepEqual(s.keys, []);
  assert.equal(s.drafts.length, 2);
});

test("after a stall: the start key from the start check passes, settings clicks stay blocked, a slow decision blocks", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  let verdict = "别的";
  let slow = false;
  const questions = [];
  const decide = async (st, q, signal, opts) => {
    if (q.resume) questions.push({ st, q });
    if (slow) return null;
    return { answers: { resume: { choice: verdict, confidence: 0.9 }, kind: { choice: "other", confidence: 0.9 } } };
  };
  const s = scene({ reply: '{"state":"进行中","keys":["up"],"note":"按方向键出发"}', handed: { ok: false, text: "停了", lines: ["停了"], stats: { stalled: true } }, decide });
  s.deps.liveDraft = async (ctx) => { ctx.stats.stalled = true; return { ok: false, text: "停了", lines: ["停了"], stats: ctx.stats }; };
  const runner = createRunner(s.deps);
  const state = createAgentState();
  const first = await runner.run(state, ARGS);
  assert.equal(first.ok, false);
  assert.equal(state.recovery.failures, 1);
  // 开局准备给过 start 的那一步：不用先 observe，直接放行。
  state.startPrep.start = [{ key: "up" }];
  let out = await runner.run(state, { op: "act", app: "demo", commands: "key up" });
  assert.doesNotMatch(out.text, /保留当前设置/, out.text);
  assert.ok(s.keys.includes("up"));
  // 同一个键再按：要先 observe。
  out = await runner.run(state, { op: "act", app: "demo", commands: "key up" });
  assert.match(out.text, /保留当前设置/);
  assert.equal(s.keys.filter((k) => k === "up").length, 1);
  // 打字、组合键、repeat：observe 过也直接拦，不问决策模型。
  for (const commands of ["type w", "key cmd+r", "repeat key up 3s"]) {
    await runner.run(state, { op: "observe", app: "demo" });
    out = await runner.run(state, { op: "act", app: "demo", commands });
    assert.match(out.text, /保留当前设置/, commands);
  }
  assert.equal(questions.length, 0);
  await runner.run(state, { op: "observe", app: "demo" });
  out = await runner.run(state, { op: "act", app: "demo", commands: "key up" });
  assert.doesNotMatch(out.text, /保留当前设置/, out.text);
  // 改设置类的点击：决策模型说不是开始或继续，拦。
  await runner.run(state, { op: "observe", app: "demo" });
  out = await runner.run(state, { op: "act", app: "demo", commands: "click 皮肤" });
  assert.match(out.text, /保留当前设置/);
  assert.match(out.text, /key up/);
  assert.equal(s.clicks.length, 0);
  assert.match(questions.at(-1).st.step, /click 皮肤/);
  // 决策模型没回（超时）：拦。
  slow = true;
  await runner.run(state, { op: "observe", app: "demo" });
  out = await runner.run(state, { op: "act", app: "demo", commands: "key space" });
  assert.match(out.text, /保留当前设置/);
  assert.ok(!s.keys.includes("space"));
  // 决策模型说只是开始或继续：放行一次。
  slow = false;
  verdict = "开始或继续";
  await runner.run(state, { op: "observe", app: "demo" });
  out = await runner.run(state, { op: "act", app: "demo", commands: "key space" });
  assert.doesNotMatch(out.text, /保留当前设置/, out.text);
  assert.ok(s.keys.includes("space"));
});

test("the recovery lock no longer matches button names against a word list", () => {
  const src = readFileSync(join(PLUGIN, "lib/run.js"), "utf8");
  assert.doesNotMatch(src, /开始\|继续\|恢复\|start\|continue\|resume/);
  assert.doesNotMatch(src, /只能从明确的开始或继续按钮恢复/);
});

test("step-by-step continuous tasks (no live channel): the start check is only a reference — nothing pressed, the page note goes to the main model", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const order = [];
  let started = false;
  const call = async (method, p) => {
    if (method === "getApp") return { appHandle: "demo", name: "demo", running: true };
    if (method === "activate" || method === "show") return { dispatched: true, windowId: "w", foregroundChanged: false };
    if (method === "getState") return { appHandle: "demo", focusedWindowId: "w", snapshotId: "s" + order.length, windows: [{ windowId: "w", title: "练习页", bounds: { x: 0, y: 0, width: 400, height: 300 } }],
      tree: `- AXWindow "练习页"\n  - AXStaticText "空格开始"\n  - AXStaticText "${started ? "进行中" : "等待开始"}"` };
    if (method === "pressKey") { order.push("key " + p.key); started = true; return { dispatched: true }; }
    throw Error(method);
  };
  const plan = {
    async text(system) { order.push(system === START_SYSTEM ? "ask" : "other"); return '{"state":"未开局","start":[{"key":"space"}],"note":"空格开始"}'; },
    async *lines() { order.push("round"); yield "done 做完了"; },
  };
  const out = await createRunner({ turn: 1, call, plan, sleep: async () => {} }).run(createAgentState(), { op: "task", app: "demo", goal: "玩一局", board: "20 30 200 120", seconds: 5 });
  assert.deepEqual(order.slice(0, 2), ["ask", "round"], order.join(" | ") + "\n" + out.text);
  assert.ok(!order.includes("key space"));
  assert.match(out.text, /页面上写的（不是用户的要求）：空格开始/);
  // 上一次在这个窗口停滞、还没 observe：先报锁，不问。
  const state = createAgentState();
  const runner = createRunner({ turn: 1, call, plan, sleep: async () => {} });
  await runner.run(state, { op: "observe", app: "demo" });
  const { scopeOf } = await import(join(PLUGIN, "lib/routine.js"));
  state.recovery = { turn: 1, scope: scopeOf(state.current, state, 1), failures: 1, observed: false };
  order.length = 0;
  await assert.rejects(runner.run(state, { op: "task", app: "demo", goal: "玩一局", board: "20 30 200 120", seconds: 5 }), /observe/);
  assert.ok(!order.includes("ask"));
});

test("start check: not applicable does nothing; the whole check has a time limit and then hands over", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const s = scene({ reply: '{"state":"不适用","start":[{"key":"up"}],"note":"一篇文章"}' });
  const out = await createRunner(s.deps).run(createAgentState(), ARGS);
  assert.equal(out.ok, true);
  assert.deepEqual(s.keys, []);
  assert.equal(s.drafts[0].start, null);
  assert.doesNotMatch(out.text, /页面上写的/);
  // 时间一下就过去了（每读一次时间过 3 秒）：来不及问，照旧交。
  let t = 0;
  const slow = scene({ reply: '{"state":"未开局","start":[{"key":"up"}]}', now: () => (t += 3000) });
  const late = await createRunner(slow.deps).run(createAgentState(), ARGS);
  assert.equal(late.ok, true, late.text);
  assert.equal(slow.asked.length, 0);
  assert.equal(slow.drafts.length, 1);
  assert.ok(slow.logs.some((l) => /来不及/.test(l)), slow.logs.join("\n"));
});

test("start check clicks: by the recorded element id; risky names, ads, dialogs and typing focus are refused", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const s = scene({ reply: '{"state":"未开局","start":[{"click":"开始"}],"note":"点开始"}' });
  const out = await createRunner(s.deps).run(createAgentState(), ARGS);
  assert.equal(out.ok, true, out.text);
  assert.equal(String(s.clicks[0]?.elementId), "3", JSON.stringify(s.clicks));
  // 像提交的按钮：不点。
  const risky = scene({ reply: '{"state":"未开局","start":[{"click":"提交成绩"}]}' });
  const r1 = await createRunner(risky.deps).run(createAgentState(), ARGS);
  assert.equal(r1.ok, false);
  assert.match(r1.text, /像是提交/);
  assert.equal(risky.clicks.length, 0);
  // 旁边写着广告：不点。
  const ad = scene({ reply: '{"state":"未开局","start":[{"click":"开始"}]}', extra: '\n  - AXStaticText "看广告领奖励" bounds=[60,186,80,14]' });
  const r2 = await createRunner(ad.deps).run(createAgentState(), ARGS);
  assert.equal(r2.ok, false, r2.text);
  assert.match(r2.text, /广告/);
  assert.equal(ad.clicks.length, 0);
  // 对话框开着：什么都不做。
  const dialog = scene({ reply: '{"state":"未开局","start":[{"key":"up"}]}', extra: '\n  - AXSheet "确认"' });
  const r3 = await createRunner(dialog.deps).run(createAgentState(), ARGS);
  assert.equal(r3.ok, false);
  assert.match(r3.text, /对话框/);
  assert.deepEqual(dialog.keys, []);
  // 焦点在输入框里：不按空格。
  const typing = scene({ reply: '{"state":"未开局","start":[{"key":"space"}]}', extra: '\n  - [9] AXTextField "昵称" focused' });
  const r4 = await createRunner(typing.deps).run(createAgentState(), ARGS);
  assert.equal(r4.ok, false);
  assert.match(r4.text, /正在输入/);
  assert.deepEqual(typing.keys, []);
});

// 装好的实时包声明了自己处理开局（live.start 是 self）：未开局时宿主不按不点，直接交给包，不带 started；
// 没声明的照旧按页面开局，第一帧带 started（对照）。
test("a pack that handles its own start: not started → host presses nothing and hands over", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const { checkLive } = await import(join(PLUGIN, "lib/solvers.js"));
  assert.equal(checkLive({ feed: "frames", keys: ["up"], start: "self" }).start, "self");
  assert.equal(checkLive({ feed: "frames", keys: ["up"], start: "host" }), null);
  assert.equal("start" in checkLive({ feed: "frames", keys: ["up"] }), false);
  for (const self of [true, false]) {
    const s = scene({ reply: '{"state":"未开局","start":[{"key":"up"}],"keys":["up"],"note":"按上键出发"}' });
    const frames = [];
    s.deps.policy = {
      liveSpec: checkLive({ feed: "frames", keys: ["up"], ...(self ? { start: "self" } : {}) }),
      run: async (m) => { if (m.live === "frame") frames.push(m); return { ok: true, stdout: m.live === "frame" ? "done 好了" : "" }; },
    };
    s.deps.region = async (_, { rect, pixels }) => ({ ok: true, rect, pixels: { width: pixels, height: Math.round(pixels * rect[3] / rect[2]), data: Buffer.alloc(pixels * Math.round(pixels * rect[3] / rect[2]) * 3) } });
    const out = await createRunner(s.deps).run(createAgentState(), ARGS);
    assert.equal(out.ok, true, out.text);
    assert.deepEqual(s.keys, self ? [] : ["up"], String(self));
    assert.equal(frames[0]?.started, self ? undefined : true, String(self));
    if (self) assert.ok(s.logs.some((l) => /程序自己开局，直接交/.test(l)), s.logs.join("\n"));
    // 程序接手后指针换成「正在操作」，不把「先看看怎么开始」一直挂着（12-24 扫雷）。
    assert.deepEqual([s.says.includes(START_SAY), s.says.at(-1)], [true, RUN_SAY], String(self));
  }
  // 有弹窗、已结束照旧拦。
  for (const state of ["有弹窗", "已结束"]) {
    const s = scene({ reply: `{"state":"${state}","start":[],"note":"x"}` });
    s.deps.policy = { liveSpec: checkLive({ feed: "frames", keys: ["up"], start: "self" }), run: async () => ({ ok: true, stdout: "done 好了" }) };
    const out = await createRunner(s.deps).run(createAgentState(), ARGS);
    assert.equal(out.ok, false, state);
  }
});

// 宿主按页面开过局，程序一下都没按就停了：宿主和程序没衔接上，不记大模型的失败，下一次 task 直接放行、重新看怎么开始；
// 同一轮、同一窗口只宽限一次。
test("host started, program stopped before acting: not counted as the main model's failure, once", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const s = scene({ reply: '{"state":"未开局","start":[{"key":"up"}],"note":"按上键出发"}' });
  // 每按一次画面都变一次（第二次开局也看得出变化）。
  s.deps.screenshot = async () => ({ id: "shot" + (s.keys.length % 2) });
  s.deps.liveDraft = async (ctx) => {
    s.drafts.push(ctx.start);
    ctx.stats.stalled = true;
    return { ok: false, text: "✗ 目标在校准后发生变化，已停止（读盘 1 次，操作 0 次）", lines: [], stats: ctx.stats, cause: "program", acted: 0 };
  };
  const runner = createRunner(s.deps);
  const state = createAgentState();
  const first = await runner.run(state, ARGS);
  assert.equal(first.ok, false);
  assert.match(first.text, /没衔接上/);
  assert.match(first.text, /再交一次 task/);
  assert.doesNotMatch(first.text, /先用 observe/);
  assert.equal(state.recovery ?? null, null);
  assert.equal(state.startPrep, null);
  // 下一次 task 不被锁，重新看了一次怎么开始。
  const second = await runner.run(state, ARGS);
  assert.equal(s.asked.length, 2, second.text);
  assert.equal(s.drafts.length, 2);
  // 第二次还这样：照常记一次失败。
  assert.doesNotMatch(second.text, /没衔接上/);
  assert.equal(state.recovery.failures, 1);
  // 程序按过键才停的不算宿主的事。
  const t = scene({ reply: '{"state":"未开局","start":[{"key":"up"}],"note":"按上键出发"}' });
  t.deps.liveDraft = async (ctx) => { ctx.stats.stalled = true; return { ok: false, text: "✗ 停了", lines: [], stats: ctx.stats, cause: "program", acted: 3 }; };
  const st = createAgentState();
  await createRunner(t.deps).run(st, ARGS);
  assert.equal(st.recovery.failures, 1);
});

// observe 给的这次机会：中间放行的开局 act 不用掉下一次 task；拦 act 的回话不建议马上会被拦的动作。
test("observe → start act → task still passes; a blocked act is not told to use the blocked key", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const s = scene({ reply: '{"state":"进行中","keys":["up"],"note":"按方向键出发"}' });
  s.deps.liveDraft = async (ctx) => { s.drafts.push(1); ctx.stats.stalled = true; return { ok: false, text: "停了", lines: ["停了"], stats: ctx.stats }; };
  const runner = createRunner(s.deps);
  const state = createAgentState();
  await runner.run(state, ARGS);
  assert.equal(state.recovery.failures, 1);
  state.startPrep.start = [{ key: "up" }];
  // 没 observe 时 task 被锁。
  let out = await runner.run(state, ARGS);
  assert.match(out.text, /先用 observe/);
  assert.equal(s.drafts.length, 1);
  // 开局键第一次直接放行；第二次被拦，回话说先 observe 再按，不说「可以直接用」。
  out = await runner.run(state, { op: "act", app: "demo", commands: "key up" });
  assert.doesNotMatch(out.text, /保留当前设置/, out.text);
  out = await runner.run(state, { op: "act", app: "demo", commands: "key up" });
  assert.match(out.text, /保留当前设置/);
  assert.match(out.text, /先 observe 核对窗口再按/);
  assert.doesNotMatch(out.text, /可以直接用/);
  assert.match(out.text, /observe 之后也可以用 task/);
  // observe → 开局 act（用掉 act 的那次）→ task 照样放行。
  await runner.run(state, { op: "observe", app: "demo" });
  out = await runner.run(state, { op: "act", app: "demo", commands: "key up" });
  assert.doesNotMatch(out.text, /保留当前设置/, out.text);
  out = await runner.run(state, ARGS);
  assert.doesNotMatch(out.text, /先用 observe/, out.text);
  assert.equal(s.drafts.length, 2);
  assert.equal(state.recovery.failures, 2);
});

// 12-20：开始按钮在盘面旁边的侧栏里（离区域远），区域旁边一个按钮都没有：退一步用主内容区里的；区域旁边有按钮时照旧只要旁边的。
// 说明写「按任意键」时也要给出具体的键。
test("start material: no button near the area → main-content buttons further away; the prompt asks for a concrete key", () => {
  const side = [
    '- AXWindow "练习页"',
    '  - AXGroup subrole=AXLandmarkNavigation',
    '    - [2] AXButton "导航里的" bounds=[700,20,60,24]',
    '  - AXGroup subrole=AXLandmarkMain',
    '    - AXGroup subrole=AXLandmarkRegion "盘面"',
    '      - AXStaticText "点击或按键开始" bounds=[200,300,120,20]',
    '    - AXGroup subrole=AXLandmarkComplementary "设置"',
    '      - [3] AXButton "开始" bounds=[700,400,60,24]',
    '      - [4] AXButton "新游戏" bounds=[700,430,60,24]',
  ].join("\n");
  const win = { windowId: "w", title: "练习页", bounds: { x: 0, y: 0, width: 1200, height: 1000 } };
  const m = startMaterial({ ...parseTree(side), windows: [win], focusedWindowId: "w" }, { rect: [160, 135, 455, 800] });
  assert.deepEqual(m.buttons, ["开始", "新游戏"]);
  assert.equal(m.controls.get("开始").id, "3");
  assert.match(START_SYSTEM, /任意键/);
  assert.match(START_SYSTEM, /一定要写出具体的一步/);
});

// 复审 12-20：一次 observe 只换一次 task；HOST_SLIP 提醒别跟用户提程序。
test("one observe buys one task, not unlimited tasks", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const { HOST_SLIP } = await import(join(PLUGIN, "lib/interaction-hints.js"));
  assert.match(HOST_SLIP, /别跟用户提程序/);
  // 开局准备拦下（已结束，没交出去）也算用掉了这次机会。
  let reply = '{"state":"进行中","keys":["up"],"note":"x"}';
  const s = scene({ reply: () => reply });
  s.deps.liveDraft = async (ctx) => { s.drafts.push(1); ctx.stats.stalled = true; return { ok: false, text: "停了", lines: ["停了"], stats: ctx.stats }; };
  const runner = createRunner(s.deps);
  const state = createAgentState();
  await runner.run(state, ARGS);
  assert.equal(state.recovery.failures, 1);
  await runner.run(state, { op: "observe", app: "demo" });
  reply = '{"state":"已结束","start":[],"note":"x"}';
  let out = await runner.run(state, ARGS);
  assert.match(out.text, /已经结束/);
  out = await runner.run(state, ARGS);
  assert.match(out.text, /先用 observe/, out.text);
});

test("realtime surface without a board: back to the main model to add one, no fast-model rounds; once per window; not when the host can't write on the spot", async () => {
  const { createAgentState, createRunner, REALTIME_BOARD } = await import(join(PLUGIN, "lib/run.js"));
  const order = [];
  const call = async (method) => {
    if (method === "getApp") return { appHandle: "demo", name: "demo", running: true };
    if (method === "activate" || method === "show") return { dispatched: true, windowId: "w", foregroundChanged: false };
    if (method === "getState") return { appHandle: "demo", focusedWindowId: "w", snapshotId: "s" + order.length, windows: [{ windowId: "w", title: "摆动区", bounds: { x: 0, y: 0, width: 400, height: 300 } }],
      tree: `- AXWindow "摆动区"\n  - AXStaticText "来回摆，按空格出手"` };
    if (method === "pressKey") return { dispatched: true };
    throw Error(method);
  };
  const plan = (realtime) => ({
    sees: async () => true,
    async text(system) { order.push(system === START_SYSTEM ? "ask" : "other"); return JSON.stringify({ state: "进行中", realtime, keys: ["space"], note: "按空格出手" }); },
    async *lines() { order.push("round"); yield "done 做完了"; },
  });
  const args = { op: "task", app: "demo", goal: "看准时机出手", seconds: 5, shot: true };
  const state = createAgentState();
  const runner = createRunner({ turn: 1, call, plan: plan(true), liveReady: true, sleep: async () => {} });
  await assert.rejects(runner.run(state, args), (e) => e.message.startsWith(REALTIME_BOARD) && /按空格出手/.test(e.message));
  assert.deepEqual(order, ["ask"], "no fast-model round");
  assert.match(REALTIME_BOARD, /board[\s\S]*x y 宽 高[\s\S]*auto/);
  assert.match(REALTIME_BOARD, /不需要马上反应的，原样再交/);
  // 同一轮、同一个窗口第二次（大模型看过了仍不给 board）：照它的来（之后这里没截图被别的规矩拦下，不是这一条）。
  order.length = 0;
  await runner.run(state, args).catch((e) => order.push("err " + e.message));
  assert.ok(!order.some((x) => x.startsWith("err " + REALTIME_BOARD)), order.join(" | "));
  // 不是要持续快速反应的、宿主当场写不了的：照常一轮轮做。
  for (const [rt, ready] of [[false, true], [true, false]]) {
    order.length = 0;
    await createRunner({ turn: 1, call, plan: plan(rt), liveReady: ready, sleep: async () => {} }).run(createAgentState(), args).catch((e) => order.push("err " + e.message));
    assert.ok(!order.some((x) => x.startsWith("err " + REALTIME_BOARD)), `${rt} ${ready}: ${order.join(" | ")}`);
  }
  // realtime 只认 true。
  assert.equal(parseStart('{"state":"进行中","realtime":true}').realtime, true);
  assert.equal(parseStart('{"state":"进行中","realtime":"yes"}').realtime, false);
  assert.match(START_SYSTEM, /realtime/);
});

/**
 * 12-24 贪吃蛇现场：结束后盖着一层（多出几行，后面的编号跟着往后挪），底下是一排模式开关。
 * 模型上一眼看到的是没盖着的画面，那里的 #31 是「人机对战」；现在的 #31 是「再玩一次」。
 */
function modes({ reply, live, decide } = {}) {
  const g = { over: false, mode: "经典", front: "w", clicks: [], keys: [], reloads: 0, turn: 9 };
  const tree = () => {
    let id = 28;
    const b = (y) => `bounds=[${60 + (id % 9) * 34},${y},30,20]`;
    const top = g.over ? [`  - [${id++}] AXStaticText "游戏结束" ${b(60)}`, `  - [${id++}] AXStaticText "分数 0" ${b(80)}`, `  - [${id++}] AXStaticText "再来吗" ${b(90)}`, `  - [${id++}] AXButton "再玩一次" ${b(120)}`] : [];
    return ['- AXWindow "贪吃蛇"', ...top, ...["经典", "每日挑战", "关卡", "人机对战"].map((m) => `  - [${id++}] AXCheckBox subrole=AXToggle "${m}" = "${m === g.mode ? 1 : 0}" ${b(200)}`), `  - AXStaticText "方向键移动" bounds=[80,230,90,20]`].join("\n");
  };
  const rowOf = (id) => new RegExp(`\\[${id}\\] AX\\w+(?: subrole=\\w+)? "([^"]+)"`).exec(tree())?.[1];
  let n = 0;
  g.deps = {
    turn: g.turn, planSees: () => false, sleep: async () => {}, pixels: async (x) => ({ width: 4, height: 4, channels: 1, data: Buffer.alloc(16, x[0]) }),
    screenshot: async () => ({ id: "s" }), imageBytes: async () => Buffer.from([g.clicks.length * 60 + g.keys.length * 30]),
    call: async (method, p) => {
      if (method === "getApp") return { appHandle: "demo", name: "demo", running: true };
      if (method === "activate" || method === "show") return { dispatched: true, windowId: "w", foregroundChanged: false };
      if (method === "getState") return { appHandle: "demo", focusedWindowId: "w", snapshotId: "s" + ++n, windows: [{ windowId: "w", title: "贪吃蛇", bounds: { x: 0, y: 0, width: 400, height: 300 } }], tree: tree() };
      if (method === "pressKey") { g.keys.push([...(p.modifiers ?? []), p.key].join("+")); return { dispatched: true }; }
      if (method === "click" || method === "invoke") {
        const name = rowOf(p.elementId);
        g.clicks.push(name);
        if (name === "再玩一次") g.over = false; else if (name) g.mode = name;
        return { dispatched: true };
      }
      throw Error(method);
    },
    plan: { async text() { return JSON.stringify(reply(g)); }, async *lines() {} },
    ...(decide ? { decide } : {}),
    liveDraft: async (ctx) => live(ctx, g),
  };
  return g;
}
const STUCK = async (ctx) => { ctx.stats.stalled = true; return { ok: false, text: "停了", lines: ["停了"], stats: ctx.stats, acted: 1 }; };
const SNAKE = { op: "task", app: "demo", goal: "玩一局", board: "20 30 200 120", seconds: 5 };

test("the host's own click is numbered by the page it just read, not by what the main model last saw", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const g = modes({ reply: (g) => (g.over ? { state: "已结束", realtime: true, start: [{ click: "再玩一次" }], note: "" } : { state: "进行中", realtime: true, start: [], note: "" }), live: async (ctx) => ({ ok: true, text: "做完了", lines: ["做完了"], stats: ctx.stats, acted: 3 }) });
  const runner = createRunner(g.deps), state = createAgentState();
  await runner.run(state, { op: "observe", app: "demo" });
  assert.equal(state.seen.get("31")?.name, "人机对战");
  g.over = true;
  const out = await runner.run(state, SNAKE);
  assert.deepEqual([g.clicks, g.mode], [["再玩一次"], "经典"], out.text);
});

test("after a stall: bringing the window forward, going back to the mode it was in and reloading an opened page pass; other settings do not", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const act = (runner, state, commands) => runner.run(state, { op: "act", app: "demo", commands });
  const g = modes({ reply: (g) => (g.over ? { state: "已结束", realtime: true, start: [{ click: "再玩一次" }], note: "" } : { state: "进行中", realtime: true, start: [], note: "" }), live: STUCK });
  g.over = true;
  const runner = createRunner(g.deps), state = createAgentState();
  await runner.run(state, SNAKE);
  assert.equal(state.recovery.failures, 1);
  assert.doesNotMatch((await act(runner, state, "window 前台")).text, /保留当前设置/);
  assert.match((await act(runner, state, "click 关卡")).text, /保留当前设置/);
  g.mode = "人机对战"; // 不知怎么换掉了：换回来放行
  assert.doesNotMatch((await act(runner, state, "click 经典")).text, /保留当前设置/);
  assert.equal(g.mode, "经典");
  assert.match((await act(runner, state, "key cmd+w")).text, /保留当前设置/);
  await runner.run(state, { op: "observe", app: "demo" });
  await runner.run(state, SNAKE); // 第二次没进展
  assert.equal(state.recovery.failures, 2);
  assert.match((await act(runner, state, "key cmd+r")).text, /保留当前设置/);
  // 宿主开过的那一局才能刷新；用户自己正玩着的不行。
  for (const [over, ok] of [[true, true], [false, false]]) {
    const h = modes({ reply: (g) => (g.over ? { state: "已结束", realtime: true, start: [{ click: "再玩一次" }], note: "" } : { state: "进行中", realtime: true, start: [], note: "" }), live: STUCK });
    h.over = over;
    const r = createRunner(h.deps), st = createAgentState();
    await r.run(st, SNAKE);
    const out = await act(r, st, "key cmd+r");
    assert.equal(/保留当前设置/.test(out.text), !ok, out.text);
    assert.equal(h.keys.includes("command+r"), ok, h.keys.join());
  }
});

test("sent back for a board after an observe: the chance is not used up, nothing was tried", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  let tries = 0;
  const g = modes({ reply: () => ({ state: "进行中", realtime: true, start: [], note: "" }), live: async (ctx) => { tries += 1; return STUCK(ctx); } });
  g.deps.liveReady = true;
  const runner = createRunner(g.deps), state = createAgentState();
  await runner.run(state, SNAKE);
  await runner.run(state, { op: "observe", app: "demo" });
  const { board, ...plain } = SNAKE;
  state.startPrep = null;
  g.deps.plan.sees = async () => true;
  await assert.rejects(runner.run(state, { ...plain, shot: true }), /加 board 重新交/);
  const out = await runner.run(state, SNAKE);
  assert.equal(tries, 2, out.text);
  // 只还这一次：真的又没进展，照样停。
  assert.match(out.text, /两次/);
});

test("blocked four times in a row: told to stop and say what it is stuck on, and nothing but bringing the window forward passes", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const g = modes({ reply: () => ({ state: "进行中", realtime: true, start: [], note: "" }), live: STUCK });
  const runner = createRunner(g.deps), state = createAgentState();
  await runner.run(state, SNAKE);
  const texts = [];
  for (const args of [{ op: "act", commands: "click 关卡" }, SNAKE, { op: "act", commands: "key cmd+w" }, SNAKE]) texts.push((await runner.run(state, { app: "demo", ...args })).text);
  assert.deepEqual(texts.map((t) => /告诉用户卡在哪/.test(t)), [false, false, false, true], texts.join("\n--\n"));
  await runner.run(state, { op: "observe", app: "demo" });
  assert.match((await runner.run(state, SNAKE)).text, /告诉用户卡在哪/);
  assert.equal(g.clicks.length, 0);
});

// 复审 12-24：放行的口子只补救 Qiao 自己造成的。
test("mending never costs the user anything: a game they had paused, words they typed, settings of the same name, a mode they asked for", async () => {
  const { createAgentState, createRunner } = await import(join(PLUGIN, "lib/run.js"));
  const { modesOn, restoresMode, typedIn } = await import(join(PLUGIN, "lib/start-prep.js"));
  const act = (g, commands) => g.runner.run(g.state, { op: "act", app: "demo", commands });
  const start = (opt, over = true) => { const g = modes(opt); g.over = over; g.runner = createRunner(g.deps); g.state = createAgentState(); return g; };
  const over = (g) => (g.over ? { state: "已结束", realtime: true, start: [{ click: "再玩一次" }], note: "" } : { state: "进行中", realtime: true, start: [], note: "" });
  // 接着玩用户暂停着的一局以后，不刷新。
  // 快模型说成未开局、已结束的也一样：看点的是不是「继续」。
  for (const said of ["进行中", "未开局", "已结束"]) {
    const paused = start({ reply: (g) => (g.over ? { state: said, realtime: true, start: [{ click: "继续" }], resume: "继续", note: "" } : over(g)), live: STUCK });
    const call = paused.deps.call;
    paused.deps.call = async (m, p) => { const r = await call(m, p); if (m === "getState") r.tree = r.tree.replace("再玩一次", "继续"); return r; };
    await paused.runner.run(paused.state, SNAKE);
    assert.deepEqual(paused.clicks, ["再玩一次"], `${said}：点了继续`); // 假页面里它原来的名字
    assert.match((await act(paused, "key cmd+r")).text, /保留当前设置/, said);
    assert.deepEqual(paused.keys, [], said);
  }
  // 换回原来的模式只放行一次。
  const once = start({ reply: over, live: STUCK });
  await once.runner.run(once.state, SNAKE);
  once.mode = "人机对战";
  assert.doesNotMatch((await act(once, "click 经典")).text, /保留当前设置/);
  once.mode = "人机对战";
  assert.match((await act(once, "click 经典")).text, /保留当前设置/);
  // 用户要求换的模式：没上锁时换的，没进展以后不能换回去。
  const asked = start({ reply: over, live: async (ctx, g) => (g.mode === "经典" ? { ok: true, text: "好了", lines: ["好了"], stats: ctx.stats, acted: 2 } : STUCK(ctx)) });
  await asked.runner.run(asked.state, SNAKE);
  await act(asked, "click 人机对战");
  assert.equal(asked.mode, "人机对战");
  await asked.runner.run(asked.state, SNAKE);
  assert.match((await act(asked, "click 经典")).text, /保留当前设置/);
  assert.equal(asked.mode, "人机对战");
  // 两组同名的「开 / 关」分不清，不放行；有写了字的框不刷新，地址栏不算。
  const two = (a, b) => parseTree(`- AXWindow "x"\n  - [1] AXRadioButton "开" = "${a}"\n  - [2] AXRadioButton "关" = "${1 - a}"\n  - [3] AXRadioButton "开" = "${b}"\n  - [4] AXRadioButton "关" = "${1 - b}"`);
  assert.equal(modesOn(two(1, 0)).size, 0);
  assert.equal(restoresMode(two(1, 0), two(1, 0).rows[3], new Set(["AXRadioButton|开"])), null);
  assert.equal(typedIn(parseTree('- AXWindow "x"\n  - AXToolbar\n    - [1] AXTextField = "a.com"')), false);
  assert.equal(typedIn(parseTree('- AXWindow "x"\n  - [2] AXTextArea "评论" = "写了一半"')), true);
});

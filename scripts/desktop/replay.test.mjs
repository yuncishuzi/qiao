// dsh-qiao-desktop: a ready-made recipe with nothing to fill in is played by the host (lib/replay.js), no model turn.
// The recipes are the bundled ones, run by the real runner (lib/run.js) against fake apps shaped like the recorded trees.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/replay.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop");
const R = await import(join(PLUGIN, "lib/replay.js"));
const { createRunner, createAgentState } = await import(join(PLUGIN, "lib/run.js"));
const { createDirectCommand, createDirectNotes } = await import(join(PLUGIN, "lib/direct.js"));
const { recipes } = JSON.parse(readFileSync(join(PLUGIN, "packs/desktop-recipes.json"), "utf8"));
const byId = (id) => recipes.find((r) => r.id === id);
const SHEET = byId("wps.new-sheet");
const DOC = byId("wps.new-doc");
const NOTE = byId("notes.new-blank");
const placeOf = (recipe) => ({ ability: R.REPLAY_ABILITY, app: { id: recipe.app.bundleIds[0], name: recipe.app.names[0] }, recipe, confidence: 0.95, maxMs: R.REPLAY_MAX_MS });
const WPS_WIN = { id: 2, owner: "WPS Office", bundleId: "com.kingsoft.wpsoffice.mac", title: "首页" };
const NOTES_WIN = { id: 3, owner: "备忘录", bundleId: "com.apple.Notes", title: "备忘录" };

/** nodes() → [{ role, name?, value?, sub?, box?, press? }]，press 改 app 的状态。 */
function fakeApp(app) {
  let snap = 0;
  let rows = [];
  const calls = [];
  const windows = () => [{ windowId: "w1", appName: "x", title: app.title(), bounds: { x: 0, y: 0, width: 1156, height: 1040 }, isOnScreen: true, onCurrentSpace: true },
    ...(app.twin?.() ? [{ windowId: "w2", appName: "x", title: "", bounds: { x: 320, y: 113, width: 364, height: 634 }, isOnScreen: true, onCurrentSpace: true }] : [])];
  const at = (p) => rows.find((n) => n.id === p.elementId);
  app.calls = calls;
  app.call = async (method, p = {}) => {
    calls.push(method);
    if (method === "getApp") return { appHandle: "a", name: p.selector, running: true };
    if (method === "listWindows") return windows();
    if (method === "getState") {
      snap += 1;
      let k = 0;
      rows = app.nodes().map((n) => ({ ...n, id: n.plain ? null : String((k += 1)) }));
      const tree = rows.map((n) => `${/Window/.test(n.role) ? "" : "  "}- ${n.id ? `[${n.id}] ` : ""}${n.role}${n.sub ? ` subrole=${n.sub}` : ""}${n.name ? ` ${JSON.stringify(n.name)}` : ""}${n.value !== undefined ? ` = ${JSON.stringify(n.value)}` : ""}${n.box ? ` bounds=[${n.box.join(",")}]` : ""}`).join("\n");
      return { appHandle: "a", windowId: p.windowId ?? null, focusedWindowId: "w1", snapshotId: `s${snap}`, tree, windows: windows() };
    }
    if (method === "click" && (p.clickCount ?? 1) > 1) app.doubled = (rows.find((n) => (p.elementId ? n.id === p.elementId : n.box && p.x >= n.box[0] && p.x < n.box[0] + n.box[2] && p.y >= n.box[1] && p.y < n.box[1] + n.box[3])) ?? {}).role;
    if (method === "invoke" || (method === "click" && p.elementId)) { at(p)?.press?.(); return { dispatched: true }; }
    if (method === "click") { rows.find((n) => n.box && p.x >= n.box[0] && p.x < n.box[0] + n.box[2] && p.y >= n.box[1] && p.y < n.box[1] + n.box[3])?.press?.(); return { dispatched: true }; }
    if (method === "pressKey") { app.key?.(p); return { dispatched: true }; }
    return { dispatched: true, foregroundChanged: true, windowId: "w1" };
  };
  return app;
}

function wps({ start = "home", stuck = false, twin = false } = {}) {
  const app = { at: start, clicked: [], twin: () => twin && app.at === "popup" };
  const go = (name, to) => () => { app.clicked.push(name); if (to) app.at = to; };
  const card = { home: "", popup: "", 表格: "空白表格", 文字: "新建空白" };
  app.title = () => ({ home: "首页", popup: "首页", 表格: "新建表格", 文字: "新建文档", sheet: "工作簿3", doc: "文字文稿1" })[app.at];
  app.nodes = () => [
    ...(app.at === "popup" ? [
      { role: "AXWindow", sub: "AXDialog", box: [320, 113, 364, 634] },
      ...["文字", "演示", "表格", "PDF", "智能表格", "多维表格"].map((n, i) => ({ role: "AXButton", name: n, box: [357 + (i % 4) * 74, 236 + Math.floor(i / 4) * 134, 66, 80], press: go(n, card[n] ? n : null) })),
    ] : []),
    { role: "AXWindow", sub: "AXStandardWindow", name: app.title(), box: [0, 0, 1156, 1040] },
    { role: "AXButton", name: "新建", box: [348, 5, 42, 30], press: go("标签栏新建", start === "sheet" ? "popup" : null) },
    ...(app.at === "home" || app.at === "popup" ? [
      { role: "AXStaticText", value: "工作簿报价.xlsx", box: [329, 250, 600, 57] },
      { role: "AXButton", name: "新建", box: [85, 113, 228, 36], press: go("左栏新建", "popup") },
    ] : []),
    ...(app.at === "sheet" ? ["开始", "公式", "数据"] : app.at === "doc" ? ["开始", "引用", "审阅"] : []).map((name, i) => ({ role: "AXButton", name, box: [276 + i * 50, 41, 50, 28] })),
    ...(card[app.at] ? [{ role: "AXStaticText", name: card[app.at], box: [440, 290, 90, 30], press: go(card[app.at], stuck ? null : app.at === "表格" ? "sheet" : "doc") }] : []),
  ];
  return fakeApp(app);
}

function notes({ dead = false } = {}) {
  const app = { n: 12, title: () => "备忘录" };
  app.nodes = () => [
    { role: "AXWindow", sub: "AXStandardWindow", name: `备忘录 – ${app.n}个备忘录`, box: [0, 0, 1000, 660] },
    { role: "AXButton", name: "新建备忘录", box: [600, 10, 30, 30] },
    { role: "AXStaticText", value: `${app.n}个备忘录`, plain: true },
  ];
  app.key = (p) => { if (!dead && /n$/i.test(String(p.key))) app.n += 1; };
  return fakeApp(app);
}

const clock = () => { let t = 0; return { now: () => (t += 5), sleep: async (ms) => { t += ms; }, at: () => t }; };
async function play(app, recipe, extra = {}) {
  const c = clock();
  // what is on screen, front to back (the app's own window in front)
  const screenWindows = async () => [{ id: "w1", owner: "x", title: app.title(), bounds: [0, 0, 1156, 1040], layer: 0, onScreen: true }];
  const runner = createRunner({ call: app.call, now: c.now, sleep: c.sleep, screenWindows });
  let raw;
  const out = await R.runReplay({ place: placeOf(recipe), said: "新建", execute: async (args) => (raw = await runner.run(createAgentState(), args)), ...extra });
  return { out, raw, ms: c.at() };
}

test("the bundled recipes are played by the host; ones with values, no check at the end, or a risky step are not", () => {
  for (const r of [SHEET, DOC, NOTE]) assert.equal(R.replayable(r), true, r.id);
  assert.equal(R.replayable(byId("notes.new-note")), false, "has a value to fill in");
  assert.equal(R.replayable(byId("finder.downloads-newest")), false, "nothing checks it at the end");
  const with1 = (line) => R.replayable({ ...SHEET, commands: [line, "expect 好了"] });
  assert.equal(with1("click 导出"), true);
  for (const bad of ["click 发送", "find 删除", "key return", "key cmd+q", "key cmd+w", "key cmd+delete", "menu 文件 > 关闭", "type 你好", "click @10,20", "click #3", "submit 好", "window 退出", "window 关闭"]) assert.equal(with1(bad), false, bad);
});

test("new blank sheet / document: the same steps as in the recorded session, checked by a ribbon tab only that kind of file has", async () => {
  for (const [recipe, kind, card, line] of [[SHEET, "表格", "空白表格", "WPS Office里新建一个空白表格文件，做好了"], [DOC, "文字", "新建空白", "WPS Office里新建一个空白文字文档，做好了"]]) {
    const app = wps();
    const { out, raw } = await play(app, recipe);
    assert.equal(out.ok, true, raw.text);
    assert.equal(out.line, line);
    assert.deepEqual(app.clicked, ["左栏新建", kind, card]);
  }
});

test("a new note: the count of notes has to change; ⌘N doing nothing is not taken as done", async () => {
  const good = await play(notes(), NOTE);
  assert.equal(good.out.ok, true, good.raw.text);
  const dead = await play(notes({ dead: true }), NOTE);
  assert.equal(dead.out.ok, false, dead.raw.text);
});

test("the screen is not where the recipe starts, or the last click does nothing → it stops there, nothing else is clicked", async () => {
  const other = wps({ start: "sheet" });
  const a = await play(other, { ...SHEET, other: undefined });
  assert.equal(a.out.ok, false);
  assert.deepEqual(other.clicked, [], "no second 新建 here: nothing clicked");
  const b = await play(wps({ stuck: true }), SHEET);
  assert.equal(b.out.ok, false);
  assert.match(b.out.note, /按现成做法做了 6 \/ 7 步/);
  assert.doesNotMatch(b.out.note, /工作簿|空白表格/, "no screen text in the note for the model");
});

test("a file is open, so there is only one 新建: the recipe's other way; its dialog is a window of its own too (12-22)", async () => {
  for (const start of ["home", "sheet"]) {
    const app = wps({ start, twin: true });
    const a = await play(app, SHEET);
    assert.equal(a.out.ok, true, a.raw.text);
    assert.deepEqual(app.clicked.slice(1), ["表格", "空白表格"], a.raw.text);
    assert.equal(app.at, "sheet");
  }
});

test("the app just opened: what to click is not there yet → tried again for a moment, only while nothing was touched (12-22)", async () => {
  const BOARD = byId("freeform.new-board");
  const run = async (outs) => {
    let t = 0;
    let n = 0;
    const out = await R.runReplay({ place: placeOf(BOARD), said: "x", now: () => t, sleep: async (ms) => { t += ms; }, execute: async () => { t += 100; const o = outs[Math.min(n, outs.length - 1)]; n += 1; if (o instanceof Error) throw o; return o; } });
    return { ok: out.ok, n, t };
  };
  const none = { ok: false, text: "✗ click 新建看板：窗口里没找到「新建看板」" };
  const good = { ok: true, changed: true, lines: ["✓ click 新建看板"] };
  assert.deepEqual(await run([none, none, good]), { ok: true, n: 3, t: 1100 });
  const never = await run([none]);
  assert.equal(never.ok, false);
  assert.ok(never.t <= 3100, String(never.t));
  for (const bad of [{ ok: false, text: "✗ click 新建看板：点了，没有反应" }, { ok: false, text: "用户正在用键盘" }, { ok: false, text: "✓ click 新建看板\n✗ click x：窗口里没找到「x」" }, new Error("x")]) assert.equal((await run([bad])).n, 1);
});

test("what the user reads leaves out the other names and the notes for the decision model (12-22)", async () => {
  const say = async (id) => (await R.runReplay({ place: placeOf(byId(id)), said: "x", execute: async () => ({ ok: true, changed: true, lines: byId(id).commands.map((c) => `✓ ${c}`) }) })).line;
  assert.equal(await say("feishu.next-unread"), "飞书里在会话列表里定位到有新消息、未读的会话，做好了");
  assert.equal(await say("freeform.new-board"), "无边记里新建一个看板，做好了");
});

test("seen only in the picture (an old tab with the same name) is not done", () => {
  const ok = SHEET.commands.map((c) => `✓ ${c}`);
  assert.equal(R.replayOutcome({ ok: true, lines: ok }, SHEET).made, true);
  assert.equal(R.replayOutcome({ ok: true, lines: [...ok.slice(0, -1), "✓ expect 公式（控件树里没有，界面上有）"] }, SHEET).made, false);
  assert.equal(R.replayOutcome({ ok: true, lines: [...ok, "⚠ 看起来没做成"] }, SHEET).made, false);
  assert.equal(R.replayOutcome({ ok: true, lines: ok.slice(1) }, SHEET).made, false);
});

test("two failures in a row: not offered again until it works; the user typing or stopping it does not count", async () => {
  const health = R.createReplayHealth();
  const fail = (text) => R.runReplay({ place: placeOf(SHEET), said: "x", health, execute: async () => ({ ok: false, text }) });
  const midway = "✓ window 前台\n✓ click 新建 [2]\n✗ click 表格：没找到";
  for (let i = 0; i < 3; i += 1) await fail("✓ window 前台\n✗ click 新建 [2]：没找到");
  await fail(midway);
  await fail("用户正在用键盘");
  await fail("用户正在用键盘");
  for (let i = 0; i < 2; i += 1) await R.runReplay({ place: placeOf(SHEET), said: "x", health, execute: async () => { throw new Error("停下了"); } });
  assert.equal(health.ok(SHEET.id), true, "one real miss; not being where it starts, or stopped by the user, is not one");
  await fail(midway);
  assert.equal(health.ok(SHEET.id), false);
  assert.ok(!R.replayOptions("用WPS新建表格", recipes, { usable: health.ok }).includes(SHEET));
});

test("options: apps named in the words or with an open window; the answer has to be sure", () => {
  const ids = (said, windows) => R.replayOptions(said, recipes, { windows }).map((r) => r.id);
  assert.deepEqual(ids("打开WPS，新建一个文档", []), ["wps.new-sheet", "wps.new-doc"]);
  assert.deepEqual(ids("新建一个", [NOTES_WIN, WPS_WIN]), ["notes.new-blank", "wps.new-sheet", "wps.new-doc"]);
  assert.deepEqual(ids("今天天气", []), []);
  const base = { state: { said: "x" }, questions: { kind: {} } };
  assert.equal(R.withReplayQuestion(base, []), base);
  const q = R.withReplayQuestion(base, [SHEET, DOC]);
  assert.deepEqual(Object.keys(q.questions).sort(), ["kind", "replay", "replay_only"]);
  const res = (choice, confidence) => ({ answers: { replay: { choice, confidence } } });
  assert.equal(R.replayAnswer(res("做法2", 0.95), q).place.recipe, DOC);
  assert.equal(R.replayAnswer(res("做法2", 0.85), q).place, null);
  assert.equal(R.replayAnswer(res("都不是", 0.99), q).place, null);
  const also = (choice, confidence = 0.95) => ({ answers: { ...res("做法2", 0.99).answers, replay_only: { choice, confidence } } });
  assert.equal(R.replayAnswer(also("只有这一件"), q).place.recipe, DOC);
  assert.equal(R.replayAnswer(also("还有别的"), q).place, null, "there is more to do than this one thing");
  assert.equal(R.replayAnswer(also("还有别的", 0.4), q).place.recipe, DOC, "a weak guess does not stop it");
  const half = R.withReplayQuestion(base, [SHEET], { half: true });
  assert.equal(R.replayHold(res("还没说完", 0.9), half), true);
  assert.equal(R.replayHold(res("都不是", 0.9), half), false);
  const spread = (probabilities) => ({ answers: { replay: { choice: "做法1", confidence: 0.45, probabilities } } });
  assert.equal(R.replayHold(spread({ 做法1: 0.45, 还没说完: 0.45, 都不是: 0.1 }), half), true, "either way it waits: added up");
  assert.equal(R.replayHold(spread({ 做法1: 0.45, 还没说完: 0.2, 都不是: 0.35 }), half), false);
});

test("through /do: played once with the staged recipe; typed by hand it never is", async () => {
  const ran = [];
  const cmd = createDirectCommand({
    windows: async () => [], notes: createDirectNotes(),
    tool: () => ({ execute: async (args) => { ran.push(args); return { ok: true, lines: SHEET.commands.map((c) => `✓ ${c}`) }; } }),
    runners: { [R.REPLAY_ABILITY]: (job) => R.runReplay(job) },
  });
  const agent = { session: { id: "s1" } };
  cmd.arm("s1", placeOf(SHEET), "新建表格");
  assert.equal((await cmd.handler({ agent, rawInput: "新建表格" })).kind, "success");
  assert.deepEqual(ran, [{ op: "act", app: "com.kingsoft.wpsoffice.mac", commands: SHEET.commands.join("\n") }]);
  assert.equal((await cmd.handler({ agent, rawInput: "新建表格" })).kind, "error");
  assert.equal(ran.length, 1);
});


const lib = async (f) => import(join(PLUGIN, "lib", f));
const { asRecipe, createMemoryStore } = await lib("memory.js");
const { createLearner } = await lib("learn.js");
const SAFARI = { name: "Safari浏览器", bundleId: "com.apple.Safari" };
const memFs = () => { const files = new Map(); return { readFile: async (f) => { if (!files.has(f)) throw Object.assign(new Error("no"), { code: "ENOENT" }); return files.get(f); }, writeFile: async (f, t) => void files.set(f, t), rename: async (a, b) => void files.set(b, files.get(a)), mkdir: async () => {} }; };

test("one of a few fixed values: which tab, which pen — asked with the same call, filled in by the host", () => {
  const TAB = byId("safari.tab-n");
  const PEN = byId("freeform.pen-kind");
  const learned = { id: "m-1", local: true, uses: 1, fails: 0, app: { names: ["Safari浏览器"], bundleIds: ["com.apple.Safari"] }, platform: "macos", task: "切到 Safari 的{序号}个标签页", params: ["序号"], commands: ["key cmd+{序号}"], notes: [] };
  for (const r of [TAB, PEN, learned]) assert.equal(R.replayable(r), true, r.id);
  assert.equal(R.replayable({ ...PEN, choices: { 笔: ["笔", "删除"] } }), false, "every value has to be safe");
  assert.equal(R.replayable({ ...learned, commands: ["key cmd+l", "type {序号}"] }), false, "free text is for the model");
  const q = R.withReplayQuestion({ state: { said: "x" }, questions: {} }, [TAB, PEN, learned]);
  assert.deepEqual(Object.keys(q.questions).sort(), ["replay", "replay_1", "replay_2", "replay_3", "replay_only"]);
  assert.match(q.questions.replay.criteria.做法1, /切到第几个标签页$/);
  assert.match(q.questions.replay.criteria.做法2, /马克笔/);
  const res = (n, value, sure = 0.97) => ({ answers: { replay: { choice: `做法${n}`, confidence: 0.96 }, [`replay_${n}`]: { choice: value, confidence: sure } } });
  const tab = R.replayAnswer(res(1, "3"), q).place;
  assert.deepEqual([tab.recipe.commands, tab.recipe.task, tab.confidence], [["key cmd+3"], "切到第 3 个标签页", 0.96]);
  assert.equal(R.replayAnswer(res(3, "2"), q).place.recipe.task, "切到 Safari 的第 2 个标签页");
  assert.equal(R.replayAnswer(res(2, "马克笔"), q).place.recipe.commands.at(-1), "check 马克笔");
  for (const bad of [res(1, "都不是"), res(1, "12"), res(1, "3", 0.6)]) assert.equal(R.replayAnswer(bad, q).place, null);
  assert.deepEqual(TAB.commands, ["key cmd+{序号}"], "the recipe itself is not changed");
});

test("without an expect line it is done only when something really changed; nothing changed → the model looks", () => {
  const r = byId("safari.new-tab");
  const out = (more) => ({ ok: true, lines: ["✓ key cmd+t", "全部做完。"], ...more });
  assert.equal(R.replayOutcome(out({ changed: true }), r).made, true);
  assert.equal(R.replayOutcome(out({ changed: false }), r).made, false);
  assert.equal(R.replayOutcome({ ok: true, changed: false, lines: ["✓ key cmd+t", "全部做完，看了截图，做成了。"] }, r).made, true);
  assert.equal(R.replayOutcome({ ok: true, changed: true, lines: ["✓ key cmd+t", "⚠ 看起来没做成（看了截图）"] }, r).made, false);
});

test("a new board and a pen, played on a fake drawing app through the real runner; a dead button is not done", async () => {
  const board = ({ dead = false } = {}) => {
    const app = { n: 1, on: false, pop: false, pen: "单线笔", title: () => `未命名${app.n}` };
    app.nodes = () => [
      { role: "AXWindow", sub: "AXStandardWindow", name: app.title(), box: [0, 0, 1156, 1040] },
      { role: "AXButton", name: "新建看板", box: [900, 5, 40, 30], press: () => { if (!dead) app.n += 1; } },
      { role: "AXCheckBox", name: "绘图工具", value: app.on ? "1" : "0", box: [500, 5, 40, 30], press: () => { app.on = !app.on; } },
      ...(app.on ? [{ role: "AXButton", name: "选取绘图工具", box: [600, 900, 40, 30], press: () => { app.pop = !app.pop; } }] : []),
      ...(app.pop ? ["笔", "单线笔", "马克笔"].map((name, i) => ({ role: "AXCheckBox", name, value: app.pen === name ? "1" : "0", box: [500 + i * 50, 800, 40, 30], press: () => { app.pen = name; } })) : []),
    ];
    return fakeApp(app);
  };
  const a = board();
  assert.equal((await play(a, byId("freeform.new-board"))).out.ok, true);
  assert.equal(a.n, 2);
  assert.equal((await play(board({ dead: true }), byId("freeform.new-board"))).out.ok, false);
  const PEN = byId("freeform.pen-kind");
  const pen = { ...PEN, params: [], commands: PEN.commands.map((c) => c.replace("{笔}", "马克笔")) };
  for (const on of [false, true]) {
    const b = board();
    b.on = on;
    const got = await play(b, pen);
    assert.equal(got.out.ok, true, got.raw.text);
    assert.deepEqual([b.on, b.pen], [true, "马克笔"], "the tool is not switched off when it is already on");
  }
});

test("faster with use: what the fast model did once is kept and played next time; a miss sends it back to the model until it works again", async () => {
  const store = createMemoryStore({ file: "/h/m.json", fs: memFs() });
  let corrected = false;
  const asked = [];
  const learner = createLearner({ store, corrected: async () => corrected, review: async (t) => { asked.push(t.ask); return { ok: true, same_as: null, task: "把侧边栏打开", params: [], commands: ["key cmd+shift+l"], notes: [] }; } });
  const session = { id: "s1" };
  const offered = () => R.replayOptions("Safari 打开侧边栏", [...store.all().map((m) => asRecipe(m, "macos")), ...recipes]).filter((r) => r.local).map((r) => r.task);
  const did = (text) => learner.onDesktop("s1", { app: SAFARI, args: { op: "task" }, text });
  // 没做成的、没核对上的不学
  let end = learner.quick(session, "打开侧边栏"); did("✓ key cmd+shift+l\n全部做完。"); end(true); await learner.settle();
  end = learner.quick(session, "打开侧边栏"); did("✗ key cmd+shift+l：没成"); end(false); await learner.settle();
  assert.deepEqual([asked.length, offered()], [0, []]);
  end = learner.quick(session, "打开侧边栏"); did("✔ 做成了：侧边栏出来了\n✓ key cmd+shift+l"); end(true); await learner.settle();
  assert.deepEqual(offered(), ["把侧边栏打开"]);
  // 宿主回放：成败都记到这份头上
  const recipe = asRecipe(store.all()[0], "macos");
  const run = (out) => R.runReplay({ place: { app: { id: SAFARI.bundleId, name: "Safari" }, recipe }, said: "打开侧边栏", execute: async () => out, onPlayed: (p) => learner.played(session, { ...p, ask: "打开侧边栏" }) });
  assert.equal((await run({ ok: true, changed: true, lines: ["✓ key cmd+shift+l", "全部做完。"] })).ok, true);
  await learner.settle();
  assert.equal(store.all()[0].uses, 1);
  assert.equal((await run({ ok: true, changed: false, lines: ["✓ key cmd+shift+l", "⚠ 看起来没做成（看了截图）"] })).ok, false);
  await learner.settle();
  assert.deepEqual([store.all()[0]?.fails, offered()], [1, []], "back to the model");
  await store.used(recipe.id, true);
  assert.deepEqual(offered(), ["把侧边栏打开"], "worked again");
  // 回放做成了，用户接着说不对：也算一次失败
  await run({ ok: true, changed: true, lines: ["✓ key cmd+shift+l", "全部做完。"] });
  corrected = true;
  learner.onEvent(session, { type: "user/message", surfaceOp: "append", data: { source: { kind: "user" }, content: [{ type: "text", text: "不对，不是这个" }] } });
  await learner.settle();
  assert.deepEqual(offered(), []);
});

test("a learned one that does the same as a bundled one is offered once; used more comes first; the model's context does not get the one-key ones", async () => {
  const { forModel } = await lib("recipes.js");
  const mine = (id, task, commands, uses) => ({ id, local: true, uses, fails: 0, app: { names: ["Safari浏览器"], bundleIds: ["com.apple.Safari"] }, platform: "macos", task, params: [], commands, notes: [] });
  const list = [mine("m-a", "再新建一个标签页", ["key cmd+t"], 5), mine("m-b", "显示侧边栏", ["key cmd+shift+l"], 1), mine("m-c", "看历史", ["key cmd+y"], 4), ...recipes];
  const got = R.replayOptions("Safari", list).map((r) => r.id);
  assert.ok(got.includes("safari.new-tab") && !got.includes("m-a"));
  assert.deepEqual(got.slice(0, 2), ["m-c", "m-b"]);
  assert.ok(!forModel(recipes).some((r) => r.play));
});

test("chat apps: a double click on the messages tab jumps to the unread chat; nothing unread → the list stays and the model looks", async () => {
  const chat = (unread) => {
    const app = { top: 0, title: () => "飞书" };
    app.nodes = () => [
      { role: "AXWindow", sub: "AXStandardWindow", name: "飞书", box: [0, 0, 1156, 1040] },
      { role: "AXTabButton", name: "消息", value: "2", box: [10, 100, 60, 40], press: () => { if (unread) app.top = 9; } },
      { role: "AXStaticText", value: "消息", box: [100, 20, 60, 30] },
      ...[1, 2, 3].map((i) => ({ role: "AXStaticText", value: `会话${app.top + i}`, box: [100, 60 + i * 50, 200, 40] })),
    ];
    return fakeApp(app);
  };
  const some = chat(true);
  const got = await play(some, byId("feishu.next-unread"));
  assert.equal(got.out.ok, true, got.raw.text);
  assert.equal(some.doubled, "AXTabButton", "the tab, not the heading with the same name");
  const { resolve } = await lib("match.js");
  const { parseTree } = await lib("tree.js");
  const two = parseTree('- [1] AXWindow "x"\n  - [2] AXButton "消息"\n  - [3] AXTabButton "消息"\n  - [4] AXStaticText "消息"');
  assert.match(resolve(two, { name: "消息" }, "doubleclick").error, /不知道是哪个/, "two controls with the name: not guessed");
  assert.equal((await play(chat(false), byId("feishu.next-unread"))).out.ok, false);
});

test("a short one leaning on what was said before about another kind of thing is not a recipe's (12-23)", () => {
  const base = { state: { said: "x" }, questions: {} };
  const unread = byId("feishu.next-unread");
  const q = R.withReplayQuestion(base, [unread], { prior: { said: ["看一下飞书的邮件"], reply: "有一封新的" } });
  assert.match(q.questions.replay_about.instructions, /看一下飞书的邮件.*有一封新的/s);
  assert.equal("prior" in q.state, false, "the shared state is left alone");
  assert.equal(R.withReplayQuestion(base, [unread], { prior: true }).questions.replay_own, undefined);
  assert.equal(R.withReplayQuestion(base, [unread], { half: true, prior: { said: ["x"] } }).questions.replay_own, undefined);
  const A = (choice, confidence = 0.95) => ({ choice, confidence });
  const ask = (own, about) => R.replayAnswer({ answers: { replay: A("做法1", 0.99), replay_only: A("只有这一件"), ...(own ? { replay_own: own, replay_about: about } : {}) } }, q).why;
  assert.equal(ask(A("没说清"), A("邮件")), "about what was said before");
  assert.equal(ask(A("没说清"), A("会话")), "");
  assert.equal(ask(A("没说清"), { ...A("文档", 0.5), probabilities: { 文档: 0.5, 别的: 0.4, 会话: 0.1 } }), "about what was said before", "spread over other kinds");
  assert.equal(ask(A("没说清"), { ...A("文档", 0.5), probabilities: { 文档: 0.5, 会话: 0.5 } }), "");
  assert.equal(ask(A("说清了"), A("邮件")), "");
  assert.equal(ask(A("没说清", 0.5), A("邮件")), "");
  assert.equal(ask(A("没说清"), A("邮件", 0.4)), "");
  assert.equal(ask(null), "", "not answered: as before");
});

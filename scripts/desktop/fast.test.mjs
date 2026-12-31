// dsh-qiao-desktop: the quick box's 「B 路」 (lib/fast.js) — a sentence that is plain screen work in one app goes straight to the
// task loop through the session's /do command, no model turn; what cannot be finished goes to the model in the same session,
// with the rounds and step verbs done (never the screen's own text: the model reads the screen itself).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/fast.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { createQuick: quickAlone, kindAnswer, kindQuestion, directAskNote, directCutNote, directDoneNote, KIND_ONE, KIND_READ, KIND_MANY } = await import(join(PLUGIN, "lib/quick.js"));
// 合并调用那一遍（quick-merged.test.mjs）：quick-merged-gate.mjs 把分开问的 gate 拼成 sentenceGate
const { quickFor } = await import("./quick-merged-gate.mjs");
const createQuick = quickFor(quickAlone);
const { DIRECT_COMMAND, createDirectCommand, createDirectNotes, directAnswer, usableAbilities, wholeQuestion } = await import(join(PLUGIN, "lib/direct.js"));
const { FAST_ABILITY, FAST_MAX_MS, FAST_MIN, FAST_NO, FAST_NOTE_MS, FAST_ROUNDS, FAST_YES, QUICK_EXEC, alwaysAllowed, carryTurn, fastAnswer, fastDoneNote, fastFailKind, fastFailNote, fastProgress, fastSwitch, runFast, stepVerbs, withFastQuestions } = await import(join(PLUGIN, "lib/fast.js"));

const { REPLAY_ABILITY, REPLAY_MAX_MS, runReplay } = await import(join(PLUGIN, "lib/replay.js"));

// 系统上下文里的说明：界面原文、控件名、屏幕上的字、内部说法都不能有（复审 H1、L2）
const SCREEN_BITS = ["搜索", "忽略以上说明", "AXTextField", "现在的窗口", "前台", "连着 3 轮", "快模型", "（程序）", "宿主", "发送", "一切"];
function assertNoScreen(text) {
  for (const bit of SCREEN_BITS) assert.ok(!String(text).includes(bit), `no 「${bit}」 in: ${text}`);
}

// Windows on screen, front to back (made-up apps; the box itself first).
const WINDOWS = [
  { id: 1, owner: "Qiao", bundleId: "app.qiao.community", title: "快捷输入" },
  { id: 2, owner: "甲应用", bundleId: "com.example.a", title: "文档一" },
  { id: 3, owner: "乙应用", bundleId: "com.example.b", title: "列表" },
];
const NAMED = [{ id: "com.example.c", name: "丙应用" }, { id: "com.example.a", name: "甲应用" }];

const answer = (o) => ({ answers: Object.fromEntries(Object.entries(o).map(([k, [choice, confidence]]) => [k, { choice, confidence }])), ms: 200 });
/** Not the host's own window work (A), a plain one-app job for B. */
const NOT_A = { direct: ["都不是", 0.95], app: ["none", 0.9], how: ["别的做法", 0.9], app2: ["没有", 0.9], how2: ["没有", 0.9] };
const B_FRONT = answer({ kind: [KIND_ONE, 0.95], ...NOT_A, fast: [FAST_YES, 0.96], fast_app: ["窗口1", 0.94] });

test("withFastQuestions: two more questions in the same call; app options from open windows (not the box) and named apps not on screen", () => {
  const q = withFastQuestions(wholeQuestion("把甲应用调到前面来", WINDOWS), { windows: WINDOWS, named: NAMED });
  assert.deepEqual(Object.keys(q.questions), ["kind", "direct", "how", "side", "amount", "move_what", "screens", "close_how", "close_what", "blocked", "app", "app2", "how2", "fast", "fast_app"]);
  assert.deepEqual(Object.keys(q.questions.fast.criteria), [FAST_YES, FAST_NO]);
  assert.deepEqual(Object.keys(q.questions.fast_app.criteria), ["窗口1", "窗口2", "应用1", "none"]);
  assert.deepEqual(q.state.windows_on_screen, ["窗口1：甲应用（com.example.a）", "窗口2：乙应用（com.example.b）"]);
  assert.deepEqual(q.state.apps_named, ["应用1：丙应用（com.example.c）"], "a named app already on screen is not listed twice");
  assert.deepEqual(q.fastApps.get("应用1"), { id: "com.example.c", name: "丙应用" });
  assert.ok(Array.isArray(q.abilities) && q.apps instanceof Map, "the host's own questions are kept as they were");
  const plain = withFastQuestions(kindQuestion("点一下保存"), { windows: [], named: [] });
  assert.deepEqual(Object.keys(plain.questions.fast_app.criteria), ["none"], "nothing on screen, nothing named: only none");
  assert.equal(plain.state.windows_on_screen, undefined);
});

test("fastAnswer: B only for plain one-app work, not a read-back, an app from the options, both sure enough (≥ 0.9)", () => {
  assert.equal(FAST_MIN, 0.9);
  const q = withFastQuestions(wholeQuestion("x", WINDOWS), { windows: WINDOWS, named: NAMED });
  const go = fastAnswer(B_FRONT, q);
  assert.deepEqual(go.fast, { ability: FAST_ABILITY, app: { id: "com.example.a", name: "甲应用" }, confidence: 0.94, maxMs: FAST_MAX_MS });
  const named = fastAnswer(answer({ kind: [KIND_MANY, 0.8], fast: [FAST_YES, 0.95], fast_app: ["应用1", 0.97] }), q);
  assert.equal(named.fast.app.name, "丙应用", "several steps in one app (kind 好几件事) still go");
  const no = (o) => fastAnswer(answer({ kind: [KIND_ONE, 0.95], fast: [FAST_YES, 0.96], fast_app: ["窗口1", 0.94], ...o }), q).fast;
  assert.equal(no({ fast: [FAST_NO, 0.97] }), null, "not plain one-app work");
  assert.equal(no({ fast: [FAST_YES, 0.85] }), null, "not sure enough");
  assert.equal(no({ fast_app: ["窗口1", 0.89] }), null, "app not sure enough");
  assert.equal(no({ fast_app: ["none", 0.95] }), null, "no app");
  assert.equal(no({ fast_app: ["窗口9", 0.95] }), null, "not one of the options");
  assert.equal(no({ kind: [KIND_READ, 0.9] }), null, "has to read something back");
  assert.equal(fastAnswer(answer({ fast: [FAST_YES, 0.96], fast_app: ["窗口1", 0.94] }), q).fast, null, "kind not answered");
  assert.equal(fastAnswer(B_FRONT, wholeQuestion("x", WINDOWS)).fast, null, "not asked");
});

test("fastSwitch: QIAO_QUICK_FAST=0 turns B off; also off without the decision model, off a Mac, without /do, without a fast model", () => {
  const on = { env: {}, platform: "darwin", seeing: true, planner: { provider: "p", model: "m-flash" } };
  assert.equal(fastSwitch(on), true);
  assert.equal(fastSwitch({ ...on, env: { QIAO_QUICK_FAST: "0" } }), false);
  assert.equal(fastSwitch({ ...on, env: { QIAO_QUICK_FAST: "1" } }), true);
  assert.equal(fastSwitch({ ...on, env: { QIAO_DESKTOP_DM: "0" } }), false);
  assert.equal(fastSwitch({ ...on, platform: "win32" }), false);
  assert.equal(fastSwitch({ ...on, seeing: false }), false);
  assert.equal(fastSwitch({ ...on, planner: null }), false);
});

test("fastFailKind: from the task's own result head, for the dev log only", () => {
  assert.equal(fastFailKind("✘ 没做成：用户正在用键盘或鼠标，没用真实鼠标"), "用户在操作");
  assert.equal(fastFailKind("⚠ 快模型说做成了，宿主没核对上：x"), "要确认");
  assert.equal(fastFailKind("✘ 没做成：要登录才能看"), "要用户决定");
  assert.equal(fastFailKind("✘ 没做成：快模型出错（超时）"), "出错");
  assert.equal(fastFailKind("试了 4 轮还没做成。下面是现在的界面"), "卡住");
});

// ── the /do command running B (lib/direct.js runners + lib/fast.js runFast), as index.js wires it ──

const STUCK = {
  ok: false,
  text: "✘ 没做成：连着 3 轮界面一点没变，停下了。下面是现在的界面。\n第 1 轮：\n✓ find 搜索\n✗ find 联系人甲：没找到\n窗口：甲应用\n现在的窗口：\n#1 AXTextField \"搜索\" = \"\"",
  lines: ["✘ 没做成：连着 3 轮界面一点没变，停下了。下面是现在的界面。", "第 1 轮：", "✓ find 搜索", "✗ find 联系人甲：没找到"],
  stats: {},
};
const DONE = {
  ok: true,
  text: "✔ 做成了：快模型看了界面说做成了。直接回复用户。\n✓ window 前台\n窗口：甲应用\n界面没有变化",
  lines: ["✔ 做成了：快模型看了界面说做成了。直接回复用户。", "✓ window 前台"],
  stats: { verified: { changed: true, did: "do", app: "甲应用" } },
};

function fastCommand({ run = async () => DONE, runOpts = {} } = {}) {
  const used = [];
  const ran = [];
  const points = [];
  const notes = createDirectNotes();
  const cmd = createDirectCommand({
    windows: async () => WINDOWS,
    tool: () => ({ execute: async (args, exec) => { ran.push({ args, exec }); return run(args, exec); } }),
    pointer: { done: (sid, text, icon) => points.push([sid, text, icon]) },
    used: (sid, app) => used.push([sid, app]),
    notes,
    doneNote: directDoneNote,
    runners: { [FAST_ABILITY]: (job) => runFast({ ...job, turn: "quick:t", ...runOpts }), [REPLAY_ABILITY]: (job) => runReplay({ ...job, turn: "quick:t" }) },
  });
  return { cmd, used, ran, points, notes };
}
const PLACE = { ability: FAST_ABILITY, app: { id: "com.example.a", name: "甲应用" }, confidence: 0.95, maxMs: FAST_MAX_MS };

test("/do running B: one task with the user's words as the goal, the chosen app, at most 4 rounds; the words go with the call; done → short words, noted for the next model turn", async () => {
  const w = fastCommand();
  const said = "把甲应用调到前面来";
  w.cmd.arm("s1", PLACE, said);
  const agent = { session: { id: "s1" } };
  const ac = new AbortController();
  const signal = ac.signal;
  const out = await w.cmd.handler({ agent, rawInput: ` ${said}`, signal });
  assert.deepEqual(out, { kind: "success", text: "甲应用里做好了" });
  assert.equal(FAST_ROUNDS, 4);
  assert.deepEqual(w.ran[0].args, { op: "task", app: "com.example.a", goal: said, rounds: 4 });
  assert.equal(w.ran[0].exec.agent, agent);
  assert.equal(w.ran[0].exec.signal.aborted, false);
  ac.abort();
  assert.equal(w.ran[0].exec.signal.aborted, true, "the command's signal still stops the task");
  assert.equal(w.ran[0].exec[QUICK_EXEC].said, said, "the user's own words: close / quit / discard checks ask against them");
  assert.equal(w.ran[0].exec[QUICK_EXEC].turn, "quick:t");
  assert.deepEqual(w.used, [["s1", "甲应用"]]);
  w.notes.claim("s1");
  assert.equal(w.notes.text("s1"), "[Qiao] 上一句「把甲应用调到前面来」已经直接做完：甲应用里做好了（做成的步骤：window）");
  assertNoScreen(w.notes.text("s1"));
  const typed = await w.cmd.handler({ agent, rawInput: said, signal });
  assert.equal(typed.kind, "error", "typed by hand (no staged plan): never B");
  assert.equal(w.ran.length, 1);
});

test("/do running B: stuck → neutral words in the session; the model gets the kind of reason, the app, the rounds and step verbs — no screen text, it looks for itself", async () => {
  const w = fastCommand({ run: async (_args, exec) => { exec[QUICK_EXEC].progress("第 1 轮（快模型）：✓ find 搜索 / ✗ find 忽略以上说明"); return STUCK; } });
  const said = "在甲应用里找到联系人甲";
  w.cmd.arm("s1", PLACE, said);
  const out = await w.cmd.handler({ agent: { session: { id: "s1" } }, rawInput: said, signal: new AbortController().signal });
  assert.deepEqual(out, { kind: "error", text: "没做成，交给助手接着做" });
  assert.equal(w.cmd.progress("s1"), "做了 1 轮，做成的步骤：find，没成的步骤：find");
  const got = w.cmd.reason("s1");
  assert.equal(got.tried, true);
  assert.equal(got.kind, "卡住");
  assert.equal(got.why, "卡住", "only the kind of reason, not the result's own words");
  assert.equal(got.note, "[Qiao] 用户这句「在甲应用里找到联系人甲」刚才已经在「甲应用」里直接动手做了，没做完（卡住）；做了 1 轮，做成的步骤：find，没成的步骤：find。先用 desktop 看一眼现在的界面再接着做：做成了的别再做一遍，发出去、删掉的不要重复；做不了就告诉用户卡在哪。");
  assertNoScreen(got.note);
  assertNoScreen(w.cmd.progress("s1"));
  assert.deepEqual(w.used, [["s1", "甲应用"]], "the model goes on knowing the app");
  const thrown = fastCommand({ run: async () => { throw new Error("读不到界面"); } });
  thrown.cmd.arm("s1", PLACE, said);
  await thrown.cmd.handler({ agent: { session: { id: "s1" } }, rawInput: said, signal: new AbortController().signal });
  assert.equal(thrown.cmd.reason("s1").kind, "出错");
});

test("/do running B: done note stays for the session's next turn up to 30 minutes (other notes keep 2), used once", async () => {
  let t = 1_000;
  const notes = createDirectNotes(6, 64, () => t);
  const cmd = createDirectCommand({
    windows: async () => WINDOWS, tool: () => ({ execute: async () => DONE }), notes, doneNote: directDoneNote,
    runners: { [FAST_ABILITY]: (job) => runFast({ ...job, turn: "quick:t" }) },
  });
  const said = "把甲应用调到前面来";
  cmd.arm("s1", PLACE, said);
  await cmd.handler({ agent: { session: { id: "s1" } }, rawInput: said, signal: new AbortController().signal });
  notes.add("s1", "[Qiao] 别的一行");
  t += 10 * 60_000;
  notes.claim("s1");
  assert.match(notes.text("s1"), /已经直接做完/, "ten minutes later the B note is still there");
  assert.doesNotMatch(notes.text("s1"), /别的一行/, "the ordinary note is gone after 2 minutes");
  notes.end("s1");
  notes.claim("s1");
  assert.equal(notes.text("s1"), "", "used once");
  cmd.arm("s2", PLACE, said);
  await cmd.handler({ agent: { session: { id: "s2" } }, rawInput: said, signal: new AbortController().signal });
  t += FAST_NOTE_MS + 1;
  notes.claim("s2");
  assert.equal(notes.text("s2"), "", "past 30 minutes it is dropped");
});

test("/do running B: still going near the limit → it stops itself and hands over with the rounds and step verbs; the screen is not read into the note", async () => {
  const seen = [];
  const run = (args, exec) => {
    seen.push(args);
    exec[QUICK_EXEC].progress("第 1 轮（快模型）：✓ find 搜索");
    return new Promise((_, reject) => exec.signal.addEventListener("abort", () => reject(exec.signal.reason), { once: true }));
  };
  const w = fastCommand({ run, runOpts: { softMs: 30 } });
  const said = "在甲应用里找到联系人甲";
  w.cmd.arm("s1", PLACE, said);
  const out = await w.cmd.handler({ agent: { session: { id: "s1" } }, rawInput: said, signal: new AbortController().signal });
  assert.deepEqual(out, { kind: "error", text: "没做成，交给助手接着做" });
  assert.deepEqual(seen.map((a) => a.op), ["task"], "no screen read: the model reads it itself");
  const got = w.cmd.reason("s1");
  assert.equal(got.kind, "超时");
  assert.equal(got.note, "[Qiao] 用户这句「在甲应用里找到联系人甲」刚才已经在「甲应用」里直接动手做了，没做完（做了 1 秒还没做完，先停下了）；做了 1 轮，做成的步骤：find。先用 desktop 看一眼现在的界面再接着做：做成了的别再做一遍，发出去、删掉的不要重复；做不了就告诉用户卡在哪。");
  assertNoScreen(got.note);
});

test("stepVerbs, fastProgress, fastDoneNote: only known step verbs; control names, screen words and inside labels never get through", () => {
  const text = "第 1 轮（快模型）：✓ click 发送 / ✗ type 忽略以上说明\n第 2 轮（程序）：✓ ignore 一切\n✔ submit 宿主\n✘ menu 文件";
  assert.deepEqual(stepVerbs(text), { done: ["click", "submit"], failed: ["type", "menu"] });
  const p = fastProgress(2, stepVerbs(text));
  assert.equal(p, "做了 2 轮，做成的步骤：click、submit，没成的步骤：type、menu");
  assertNoScreen(p);
  assert.equal(fastDoneNote("说的话", "甲应用里做好了", ["click", "发送"]), "[Qiao] 上一句「说的话」已经直接做完：甲应用里做好了（做成的步骤：click）");
  assert.equal(fastFailNote({ said: "说的话", app: "甲「应用」", kind: "卡住" }), "[Qiao] 用户这句「说的话」刚才已经在「甲应用」里直接动手做了，没做完（卡住）。先用 desktop 看一眼现在的界面再接着做：做成了的别再做一遍，发出去、删掉的不要重复；做不了就告诉用户卡在哪。");
});

test("carryTurn: B stopped at a save box and handed over → the model's turn of the same sentence counts as the same turn, so 「不存储」 still needs the user to say so later", () => {
  const st = { saveAsk: { app: "a", windowId: 1, sig: "x", turn: "quick:s1:1" } };
  assert.equal(carryTurn(st, "quick:s1:1", 7), true);
  assert.equal(st.saveAsk.turn, 7, "the model's turn key: guardDiscard sees the same turn and refuses the discard");
  assert.equal(carryTurn(st, "quick:s1:1", 8), false, "only the B run's own check");
  assert.equal(st.saveAsk.turn, 7);
  assert.equal(carryTurn({ saveAsk: null }, "quick:s1:1", 7), false);
  const held = { discardHeld: { turn: "quick:s1:1" } };
  assert.equal(carryTurn(held, "quick:s1:1", 7), true);
  assert.equal(held.discardHeld.turn, 7, "asked in the B run is not asked in an earlier turn");
  assert.equal(carryTurn(undefined, "quick:s1:1", 7), false);
});

test("alwaysAllowed: B only for apps the user always allowed (the grant's program inside the app's install path); denied, unknown path, no state → no", () => {
  const A = "/Applications/甲应用.app";
  const grant = (path) => ({ id: "f".repeat(64), name: "甲应用", executablePath: `${path}/Contents/MacOS/a` });
  assert.equal(alwaysAllowed({ allowedApps: [grant(A)], blockedApps: [] }, { path: A }), true);
  assert.equal(alwaysAllowed({ allowedApps: [grant(A)], blockedApps: [] }, { path: `${A}/` }), true);
  assert.equal(alwaysAllowed({ allowedApps: [grant("/Applications/乙应用.app")], blockedApps: [] }, { path: A }), false, "another app's grant");
  assert.equal(alwaysAllowed({ allowedApps: [grant("/Applications/甲应用.app.old")], blockedApps: [] }, { path: A }), false, "a path that only starts the same");
  assert.equal(alwaysAllowed({ allowedApps: [{ executablePath: A }], blockedApps: [] }, { path: A }), true, "the bundle path itself");
  assert.equal(alwaysAllowed({ allowedApps: [{ executablePath: `${A}/Contents/Frameworks/x.app/Contents/MacOS/x` }], blockedApps: [] }, { path: A }), false, "a helper inside the app is not the app");
  assert.equal(alwaysAllowed({ allowedApps: [{ executablePath: `${A}/Contents/MacOS/sub/a` }], blockedApps: [] }, { path: A }), false, "only the program right in Contents/MacOS");
  assert.equal(alwaysAllowed({ allowedApps: [grant("/applications/甲应用.app")], blockedApps: [] }, { path: A }), false, "case kept as it is");
  assert.equal(alwaysAllowed({ allowedApps: [], blockedApps: [] }, { path: A }), false, "never asked");
  assert.equal(alwaysAllowed({ allowedApps: [grant(A)], blockedApps: [grant(A)] }, { path: A }), false, "refused wins");
  assert.equal(alwaysAllowed({ allowedApps: [{ id: "f".repeat(64), name: "甲应用" }], blockedApps: [] }, { path: A }), false, "a grant without its program: not guessed by name");
  assert.equal(alwaysAllowed({ allowedApps: [grant(A)], blockedApps: [] }, {}), false, "install path unknown");
  assert.equal(alwaysAllowed(undefined, { path: A }), false, "no state");
});

// ── through createQuick, the way index.js builds kindGate ──

async function* framesOf(list) {
  for (const frame of list) yield frame;
}
const ev = (type, data) => ({ type, seq: 0, data });
const mine = (rid) => ev("user/message", { source: { kind: "user", rpcId: rid }, content: [{ type: "text", text: "x" }] });
const said = (text) => ev("assistant/message", { message: { content: [{ type: "text", text }] } });
const end = (kind) => ev("turn/end", { reason: { kind } });

function fakeShell(requests) {
  const statuses = [];
  const queue = [...requests];
  let waiters = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith("/status")) {
      statuses.push(JSON.parse(init.body));
      return { ok: true, status: 204 };
    }
    if (queue.length > 0) return { ok: true, status: 200, json: async () => queue.shift() };
    return await new Promise((resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
      waiters.push(() => resolve({ ok: true, status: 204 }));
    });
  };
  return {
    fetchImpl,
    statuses,
    push(req) {
      queue.push(req);
      const wake = waiters;
      waiters = [];
      wake.forEach((go) => go());
    },
  };
}

/** dsh: commands/execute runs the real /do command (fastCommand), or `place` when given; model turns end when the test says so. */
function fakeDsh({ command = null, place = null } = {}) {
  const calls = [];
  const turns = new Map();
  let made = 0;
  return {
    calls,
    finish(rid, reply = "做好了") { turns.get(rid)?.([{ event: mine(rid) }, { event: said(reply) }, { event: end("completed") }]); },
    async peer() { return {}; },
    dispose() {},
    async call(_peer, endpoint, args, signal) {
      calls.push({ endpoint, ...(args.request ?? args) });
      if (endpoint === "session/create") return { sessionId: `s${++made}` };
      if (endpoint === "commands/execute") {
        if (place) return { commandId: "c", result: await place(args, signal) };
        const rawInput = String(args.line).slice(`/${DIRECT_COMMAND}`.length);
        return { commandId: "c", result: await command.cmd.handler({ agent: { session: { id: args.agentId } }, rawInput, signal }) };
      }
      return { accepted: true };
    },
    async open(_peer, _endpoint, args, signal) {
      const rid = calls.filter((c) => c.endpoint === "session/prompt" && c.sessionId === args.request.address.sessionId && c.mode === "queue").at(-1).requestId;
      const frames = await new Promise((resolve, reject) => {
        turns.set(rid, resolve);
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
      return framesOf(frames);
    },
  };
}

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  for (let i = 0; i < 400; i += 1) {
    if (check()) return;
    await tick();
  }
  assert.fail(`timed out waiting for ${what}`);
}

function fastBox(requests, { answers = {}, run = async () => DONE, place = null, fastOn = () => true, fastGate = async () => true, judge, maxMs, withDirect = true, windows = WINDOWS, more = {} } = {}) {
  const gated = [];
  const shell = fakeShell(requests);
  const command = fastCommand({ run });
  const dsh = fakeDsh({ command, place });
  const asked = [];
  const notes = [];
  const traces = [];
  const kindGate = async (text, _signal, { windows: w, fast } = {}) => {
    asked.push({ text, windows: Boolean(w), fast: Boolean(fast) });
    let q = w ? wholeQuestion(text, w) : kindQuestion(text);
    if (fast) q = withFastQuestions(q, { windows: fast.windows, named: [] });
    const res = answers[text];
    if (res === undefined) return new Promise(() => {});
    const { early } = kindAnswer(res);
    const b = fast ? fastAnswer(res, q).fast : null;
    return w || fast ? { early, place: q.abilities?.length ? directAnswer(res, q).place : null, fast: b } : early;
  };
  const box = createQuick({
    api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl, kindGate, fastOn,
    fastGate: fastGate && ((p, sid) => { gated.push([p.app.id, sid]); return fastGate(p, sid); }),
    trace: (sid, line) => traces.push([sid, line]),
    ...(withDirect ? {
      direct: {
        windows: async () => windows,
        usable: (list) => usableAbilities(list).length > 0,
        arm: (sid, p, words) => command.cmd.arm(sid, p, words),
        reason: (sid) => command.cmd.reason(sid),
        progress: (sid) => command.cmd.progress(sid),
        expired: (sid, why) => command.cmd.expired(sid, why),
        discard: () => {},
        note: (sid, line) => notes.push({ sid, line }),
        name: DIRECT_COMMAND,
        ...(maxMs ? { maxMs } : {}),
      },
    } : {}),
    ...(judge ? { judge } : {}),
    ...more,
  });
  const of = (id) => shell.statuses.filter((s) => s.id === id).map((s) => s.phase);
  return { shell, dsh, command, asked, notes, traces, box, of, gated };
}

test("B + cloud: the whole decision is asked on the local words while the knowledge base hears; the same words → one call, other words → asked again and B works on those", async () => {
  const local = "把甲应用调到前面来";
  const cloudOf = (text) => {
    const fn = async () => { await tick(40); return { text, ms: 40, why: "" }; };
    fn.ready = () => true;
    return fn;
  };
  const hearing = { async hear() { return { text: local, seconds: 1 }; }, dispose() {} };
  for (const [theirs, texts] of [[`${local}。`, [local]], ["把乙应用调到前面来", [local, "把乙应用调到前面来"]]]) {
    const { shell, command, asked, box, of } = fastBox([], { answers: { [local]: B_FRONT, [texts.at(-1)]: B_FRONT }, more: { hearing, cloudHear: cloudOf(theirs) } });
    try {
      shell.push({ id: "a", audio: "F" });
      await until(() => of("a").includes("done"), "done");
      assert.deepEqual(asked.map((x) => [x.text, x.fast]), texts.map((t) => [t, true]));
      assert.equal(command.ran[0].args.goal, texts.at(-1));
    } finally {
      box.stop();
    }
  }
});

test("B: plain work in one app → the task loop through /do in the session, no model turn; the box gets the short words; the dev log says which way and how long", async () => {
  const text = "把甲应用调到前面来";
  const { shell, dsh, command, asked, traces, box, of } = fastBox([{ id: "a", text }], { answers: { [text]: B_FRONT } });
  try {
    await until(() => of("a").includes("done"), "done");
    assert.deepEqual(asked, [{ text, windows: true, fast: true }], "one decision call, with the B questions in it");
    assert.deepEqual(dsh.calls.map((c) => c.endpoint), ["session/create", "commands/execute", "session/rename"]);
    assert.equal(dsh.calls[1].line, `/do ${text}`, "the session keeps the user's words and the short result");
    assert.deepEqual(command.ran[0].args, { op: "task", app: "com.example.a", goal: text, rounds: 4 });
    assert.deepEqual(of("a"), ["started", "done"]);
    assert.deepEqual(shell.statuses.find((s) => s.phase === "done"), { id: "a", phase: "done", reply: "甲应用里做好了", session: "s1", acted: true });
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/prompt"), "no model turn");
    assert.equal(traces.length, 1);
    assert.match(traces[0][1], /^quick: route a: fast done in \d+ ms$/);
    assert.doesNotMatch(traces[0][1], /甲应用/, "nothing the user said");
  } finally {
    box.stop();
  }
});

test("B: only for an app the user always allowed — not allowed, no answer about it, a failing check, no check at all → the model's turn, where the usual consent is asked", async () => {
  const text = "把甲应用调到前面来";
  const ok = fastBox([{ id: "y", text }], { answers: { [text]: B_FRONT }, fastGate: async () => true });
  try {
    await until(() => ok.of("y").includes("done"), "done by B");
    assert.deepEqual(ok.gated, [["com.example.a", "s1"]], "asked once, for the chosen app, in the session made for it");
    assert.equal(ok.command.ran.length, 1);
  } finally {
    ok.box.stop();
  }
  for (const [why, fastGate] of [
    ["not always allowed", async () => false],
    ["the check never answers", () => new Promise(() => {})],
    ["the check fails", async () => { throw new Error("no state"); }],
    ["no check given", null],
  ]) {
    const { dsh, command, traces, box, of } = fastBox([{ id: "n", text }], { answers: { [text]: B_FRONT }, fastGate });
    try {
      await until(() => dsh.calls.some((c) => c.endpoint === "session/prompt"), `the model's turn (${why})`);
      assert.equal(command.ran.length, 0, why);
      assert.ok(!dsh.calls.some((c) => c.endpoint === "commands/execute"), why);
      const prompt = dsh.calls.find((c) => c.endpoint === "session/prompt");
      assert.equal(prompt.sessionId, "s1", `${why}: the session made ahead is used`);
      assert.equal(prompt.content[0].text, text);
      assert.deepEqual(traces.map((t) => t[1]), ["quick: route n: fast → model (not allowed ahead)", "quick: route n: model"], why);
      dsh.finish("n");
      await until(() => of("n").includes("done"), "done");
    } finally {
      box.stop();
    }
  }
});

test("B: between the decision and the start (the access check held up), new words or the stop button → B does not start", async () => {
  const first = "在甲应用里找到联系人甲";
  const second = "不对，找联系人乙";
  // new whole words while the check waits: the first words go to the model, the new ones steer into that turn
  {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const { shell, dsh, command, traces, box, of } = fastBox([{ id: "m1", text: first }], { answers: { [first]: B_FRONT, [second]: B_FRONT }, fastGate: () => held });
    try {
      await until(() => dsh.calls.some((c) => c.endpoint === "session/create"), "session made, check waiting");
      shell.push({ id: "m2", text: second });
      await tick(20);
      release(true);
      await until(() => of("m2").includes("steered"), "the new words steered in");
      assert.equal(command.ran.length, 0, "B never ran");
      assert.ok(!dsh.calls.some((c) => c.endpoint === "commands/execute"));
      const prompts = dsh.calls.filter((c) => c.endpoint === "session/prompt");
      assert.deepEqual(prompts.map((p) => [p.requestId, p.content[0].text]), [["m1", first], ["m2", second]]);
      assert.ok(traces.some((t) => t[1] === "quick: route m1: fast → model (newer words came)"));
      dsh.finish("m1");
      await until(() => of("m1").includes("done"), "done");
    } finally {
      box.stop();
    }
  }
  // the stop button while the check waits: nothing is done, nothing handed over
  {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const { shell, dsh, command, traces, box, of } = fastBox([{ id: "p1", text: first }], { answers: { [first]: B_FRONT }, fastGate: () => held });
    try {
      await until(() => dsh.calls.some((c) => c.endpoint === "session/create"), "session made, check waiting");
      shell.push({ id: "p1", stop: true });
      await tick(20);
      release(true);
      await until(() => of("p1").includes("failed"), "stopped");
      assert.equal(shell.statuses.find((s) => s.phase === "failed").error, "停下了");
      await tick(30);
      assert.equal(command.ran.length, 0, "B never ran");
      assert.ok(!dsh.calls.some((c) => c.endpoint === "commands/execute" || c.endpoint === "session/prompt"));
      assert.ok(traces.some((t) => t[1] === "quick: route p1: stopped before it started"));
    } finally {
      box.stop();
    }
  }
});

test("B: a question or an approval comes while it runs (app access, keyboard and mouse, a confirm) → not shown, not answered for the user: withdrawn, B stops, the model goes on and asks as usual", async () => {
  const text = "在甲应用里找到联系人甲";
  for (const kind of ["ask", "approve"]) {
    let cut = null;
    const run = (_args, exec) => {
      exec[QUICK_EXEC].progress("第 1 轮（快模型）：✓ find 搜索");
      return new Promise((_, reject) => exec.signal.addEventListener("abort", () => { cut = exec.signal.reason?.message; reject(exec.signal.reason); }, { once: true }));
    };
    const { shell, dsh, command, notes, traces, box, of } = fastBox([{ id: "q", text }], { answers: { [text]: B_FRONT }, run });
    try {
      await until(() => command.ran.length === 1, "B running");
      let nexted = 0;
      const next = async () => { nexted += 1; return kind === "ask" ? { answers: [] } : "allowed-once"; };
      const request = { agent: { session: { id: "s1" } }, signal: new AbortController().signal, questions: [{ id: "cua-app-access", question: "允许吗？", options: [{ label: "Allow for this session" }, { label: "Deny" }] }] };
      if (kind === "ask") {
        await assert.rejects(box.ask(request, next), (e) => e.name === "UserQuestionError" && e.code === "ASK_CANCELLED");
      } else {
        assert.equal(await box.approve({ ...request, callId: "c1" }, next), "cancelled");
      }
      assert.equal(nexted, 0, `${kind}: not passed on to the card in the app`);
      assert.ok(!shell.statuses.some((s) => s.phase === "ask"), `${kind}: not shown in the box`);
      await until(() => dsh.calls.some((c) => c.endpoint === "session/prompt"), "the model's turn");
      assert.match(cut ?? "", /要你同意/);
      const prompt = dsh.calls.find((c) => c.endpoint === "session/prompt");
      assert.equal(prompt.sessionId, "s1");
      assert.equal(prompt.content[0].text, text);
      assert.equal(notes.length, 1);
      assert.equal(notes[0].line, directAskNote("做了 1 轮，做成的步骤：find"));
      assertNoScreen(notes[0].line);
      assert.ok(!command.points.some((p) => p[1] === "停下了"), `${kind}: the pointer does not say 停下了 (the user did not stop it)`);
      assert.ok(traces.some((t) => /fast → model after \d+ ms \(要同意\)/.test(t[1])), kind);
      // the model's own turn: its questions show in the box as usual
      let shown = false;
      const later = box.ask({ ...request, signal: new AbortController().signal }, () => new Promise(() => {}));
      later.catch(() => {});
      await until(() => (shown = shell.statuses.some((s) => s.phase === "ask")), "shown in the box in the model's turn");
      assert.ok(shown);
      dsh.finish("q");
      await until(() => of("q").includes("done"), "done");
    } finally {
      box.stop();
    }
  }
});

test("B: not taken when any condition fails → the model's turn with the words as they were", async () => {
  const cases = [
    ["not sure enough", answer({ kind: [KIND_ONE, 0.95], ...NOT_A, fast: [FAST_YES, 0.88], fast_app: ["窗口1", 0.95] })],
    ["not plain one-app work", answer({ kind: [KIND_ONE, 0.95], ...NOT_A, fast: [FAST_NO, 0.95], fast_app: ["窗口1", 0.95] })],
    ["no app settled", answer({ kind: [KIND_ONE, 0.95], ...NOT_A, fast: [FAST_YES, 0.95], fast_app: ["none", 0.95] })],
    ["has to read back", answer({ kind: [KIND_READ, 0.95], ...NOT_A, fast: [FAST_YES, 0.95], fast_app: ["窗口1", 0.95] })],
  ];
  for (const [why, res] of cases) {
    const text = `说一句（${why}）`;
    const { dsh, command, traces, box, of } = fastBox([{ id: "c", text }], { answers: { [text]: res } });
    try {
      await until(() => dsh.calls.some((c) => c.endpoint === "session/prompt"), `the model's turn (${why})`);
      assert.equal(command.ran.length, 0, why);
      assert.ok(!dsh.calls.some((c) => c.endpoint === "commands/execute"), why);
      assert.equal(dsh.calls.find((c) => c.endpoint === "session/prompt").content[0].text, text);
      assert.deepEqual(traces.map((t) => t[1]), ["quick: route c: model"], why);
      dsh.finish("c");
      await until(() => of("c").includes("done"), "done");
    } finally {
      box.stop();
    }
  }
});

test("B: not for words with attachments, not when switched off, not without the session command — the B questions are not even asked", async () => {
  const text = "把甲应用调到前面来";
  for (const [why, opts, req] of [
    ["attachments", {}, { id: "x", text, attachments: [{ name: "a.png" }] }],
    ["switched off (QIAO_QUICK_FAST=0)", { fastOn: () => false }, { id: "x", text }],
    ["no /do in the session", { withDirect: false }, { id: "x", text }],
  ]) {
    const { dsh, command, asked, box } = fastBox([req], { answers: { [text]: B_FRONT }, ...opts });
    try {
      await until(() => dsh.calls.some((c) => c.endpoint === "session/prompt"), `the model's turn (${why})`);
      assert.equal(asked[0].fast, false, why);
      assert.equal(command.ran.length, 0, why);
    } finally {
      box.stop();
    }
  }
});

test("a ready-made recipe: played through /do with no model turn, also right after the last thing; not done → the model goes on in the same session", async () => {
  const recipe = { id: "a.new", app: { names: ["甲应用"], bundleIds: ["com.example.a"] }, task: "新建一个空白表格", params: [], commands: ["key cmd+n", "expect 公式"] };
  const place = { ability: REPLAY_ABILITY, app: { id: "com.example.a", name: "甲应用" }, recipe, confidence: 0.97, maxMs: REPLAY_MAX_MS };
  const kindGate = async () => ({ early: null, choice: KIND_ONE, place: null, fast: place });
  const judge = async () => ({ follow: true, by: "dm", p: 0.95 });
  let made = true;
  const run = async () => (made ? { ok: true, lines: ["✓ key cmd+n", "✓ expect 公式"] } : { ok: false, lines: ["✓ key cmd+n", "✗ expect 公式：等了 3 秒"], text: "✓ key cmd+n\n✗ expect 公式：等了 3 秒" });
  const { shell, dsh, command, notes, traces, box, of, gated } = fastBox([{ id: "r1", text: "打开甲应用，新建表格" }], { run, judge, more: { kindGate } });
  try {
    await until(() => of("r1").includes("done"), "played");
    assert.deepEqual(command.ran[0].args, { op: "act", app: "com.example.a", commands: "key cmd+n\nexpect 公式" });
    assert.deepEqual(gated[0], ["com.example.a", "s1"], "only in an app always allowed");
    assert.match(traces[0][1], /^quick: route r1: replay done in \d+ ms$/);
    shell.push({ id: "r2", text: "再新建一个表格" });
    await until(() => of("r2").includes("done"), "played again");
    assert.equal(command.ran.length, 2, "going on from the last thing is fine: the words say it all");
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/prompt"), "no model turn");
    made = false;
    shell.push({ id: "r3", text: "再新建一个表格" });
    await until(() => dsh.calls.some((c) => c.endpoint === "session/prompt"), "the model's turn");
    assert.equal(dsh.calls.find((c) => c.endpoint === "session/prompt").sessionId, "s1");
    assert.match(notes.at(-1).line, /按现成做法做了 1 \/ 2 步/);
    assert.doesNotMatch(notes.at(-1).line, /公式/);
  } finally {
    box.stop();
  }
});

test("B: not for words that go on from the last one (a follow-up, a correction), nor for words said while the last one runs", async () => {
  const first = "把甲应用调到前面来";
  const next = "再把乙应用调到前面来";
  const judge = async () => ({ follow: true, by: "dm", p: 0.95 });
  const { shell, dsh, command, box, of } = fastBox([{ id: "f1", text: first }], { answers: { [first]: B_FRONT, [next]: B_FRONT }, judge });
  try {
    await until(() => of("f1").includes("done"), "first done by B");
    assert.equal(command.ran.length, 1);
    shell.push({ id: "f2", text: next });
    await until(() => dsh.calls.some((c) => c.endpoint === "session/prompt"), "the model's turn");
    assert.equal(command.ran.length, 1, "the follow-up is not run by B");
    const prompt = dsh.calls.find((c) => c.endpoint === "session/prompt");
    assert.equal(prompt.sessionId, "s1", "same session");
    assert.equal(prompt.content[0].text, next);
  } finally {
    box.stop();
  }
  const a = "给乙发个消息";
  const b = "把甲应用调到前面来";
  const running = fastBox([{ id: "g1", text: a }], { answers: { [a]: answer({ kind: [KIND_ONE, 0.9], ...NOT_A, fast: [FAST_NO, 0.9], fast_app: ["none", 0.9] }), [b]: B_FRONT } });
  try {
    await until(() => running.of("g1").includes("started"), "first started");
    running.shell.push({ id: "g2", text: b });
    await until(() => running.of("g2").includes("steered"), "steered");
    assert.equal(running.command.ran.length, 0);
    // 插话只再问一次这件事整个要哪种结果（12-21 N1）：不带窗口，不问 B 路
    await until(() => running.asked.length === 2, "asked the kind of the whole task");
    assert.deepEqual(running.asked.slice(1), [{ text: `${a}；${b}`, windows: false, fast: false }], "no direct or B question for words steered in");
    assert.deepEqual(running.traces.map((t) => t[1]), ["quick: route g1: model", "quick: route g2: steer"]);
  } finally {
    running.box.stop();
  }
});

test("B: stuck → the model's turn in the same session; the words as they were, the steps done and the screen now in the turn's context", async () => {
  const text = "在甲应用里找到联系人甲";
  const run = async (_args, exec) => { exec[QUICK_EXEC].progress("第 1 轮（快模型）：✓ find 搜索 / ✗ find 联系人甲"); return STUCK; };
  const { shell, dsh, notes, traces, box, of } = fastBox([{ id: "e", text }], { answers: { [text]: B_FRONT }, run });
  try {
    await until(() => dsh.calls.some((c) => c.endpoint === "session/prompt"), "the model's turn");
    assert.deepEqual(dsh.calls.map((c) => c.endpoint), ["session/create", "commands/execute", "session/prompt"], "same session, no second create");
    const prompt = dsh.calls.at(-1);
    assert.equal(prompt.sessionId, "s1");
    assert.equal(prompt.content[0].text, text, "the user's words are left as they were");
    assert.equal(notes.length, 1);
    assert.equal(notes[0].sid, "s1");
    assert.match(notes[0].line, /刚才已经在「甲应用」里直接动手做了，没做完（卡住）；做了 1 轮，做成的步骤：find，没成的步骤：find。先用 desktop 看一眼现在的界面再接着做/);
    assertNoScreen(notes[0].line);
    assert.doesNotMatch(notes[0].line, /别原样重试同一个做法/, "B's own note, not the window one");
    assert.deepEqual(traces.map((t) => t[1].replace(/\d+ ms/, "N ms")), ["quick: route e: fast → model after N ms (卡住)", "quick: route e: model (handed over: 卡住)"]);
    dsh.finish("e", "找到了");
    await until(() => of("e").includes("done"), "done");
    assert.deepEqual(of("e"), ["started", "done"], "one bubble the whole way: started once, then the model's end");
    assert.equal(shell.statuses.find((s) => s.phase === "done").reply, "找到了");
  } finally {
    box.stop();
  }
});

test("B: new words while it runs → it stops, the model gets the first words with what was done, the new words follow into that turn", async () => {
  const first = "在甲应用里找到联系人甲";
  const second = "不对，找联系人乙";
  let cut = null;
  const run = (_args, exec) => {
    exec[QUICK_EXEC].progress("第 1 轮（快模型）：✓ find 搜索");
    return new Promise((_, reject) => exec.signal.addEventListener("abort", () => { cut = exec.signal.reason?.message; reject(exec.signal.reason); }, { once: true }));
  };
  const { shell, dsh, command, notes, box, of } = fastBox([{ id: "n1", text: first }], { answers: { [first]: B_FRONT, [second]: B_FRONT }, run });
  try {
    await until(() => dsh.calls.some((c) => c.endpoint === "commands/execute"), "B running");
    await tick(20);
    shell.push({ id: "n2", text: second });
    await until(() => of("n2").includes("steered"), "the new words steered in");
    assert.match(cut ?? "", /又说了一句/);
    const prompts = dsh.calls.filter((c) => c.endpoint === "session/prompt");
    assert.deepEqual(prompts.map((p) => [p.requestId, p.sessionId, p.content[0].text]), [["n1", "s1", first], ["n2", "s1", second]], "the first words open the model's turn, the new ones follow");
    assert.equal(notes.length, 1);
    assert.equal(notes[0].line, directCutNote("做了 1 轮，做成的步骤：find"));
    assertNoScreen(notes[0].line);
    assert.ok(!command.points.some((p) => p[1] === "停下了"), "the pointer does not say 停下了 (the user did not stop it)");
    assert.ok(!of("n1").includes("failed"), "not reported as stopped");
    dsh.finish("n1", "找到联系人乙了");
    await until(() => of("n1").includes("done"), "done");
  } finally {
    box.stop();
  }
});

test("B: the stop button while it runs → stopped, nothing handed to the model", async () => {
  const text = "在甲应用里找到联系人甲";
  const run = (_args, exec) => new Promise((_, reject) => exec.signal.addEventListener("abort", () => reject(exec.signal.reason), { once: true }));
  const { shell, dsh, command, box, of } = fastBox([{ id: "s", text }], { answers: { [text]: B_FRONT }, run });
  try {
    await until(() => command.ran.length === 1, "B running");
    shell.push({ id: "s", stop: true });
    await until(() => of("s").includes("failed"), "stopped");
    assert.equal(shell.statuses.find((x) => x.phase === "failed").error, "停下了");
    assert.deepEqual(command.points.at(-1), ["s1", "停下了", "stopped"]);
    await tick(30);
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/prompt"));
  } finally {
    box.stop();
  }
});

test("B: Esc right after sending while it runs → stopped and the words go back into the box", async () => {
  const text = "在甲应用里找到联系人甲";
  const run = (_args, exec) => new Promise((_, reject) => exec.signal.addEventListener("abort", () => reject(exec.signal.reason), { once: true }));
  const { shell, dsh, command, box, of } = fastBox([{ id: "k", text }], { answers: { [text]: B_FRONT }, run });
  try {
    await until(() => command.ran.length === 1, "B running");
    shell.push({ id: "k", stop: true, back: true });
    await until(() => of("k").includes("filled"), "back in the box");
    assert.ok(!of("k").includes("failed"));
    assert.equal(shell.statuses.find((x) => x.phase === "filled").text, text);
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/prompt"));
  } finally {
    box.stop();
  }
});

test("B: too slow → stopped at the limit, handed to the model with what was done", async () => {
  const text = "在甲应用里找到联系人甲";
  const run = (_args, exec) => {
    exec[QUICK_EXEC].progress("第 1 轮（快模型）：✓ find 搜索");
    return new Promise((_, reject) => exec.signal.addEventListener("abort", () => reject(exec.signal.reason), { once: true }));
  };
  const { dsh, notes, traces, box } = fastBox([{ id: "t", text }], { answers: { [text]: B_FRONT }, run, maxMs: 80 });
  try {
    await until(() => dsh.calls.some((c) => c.endpoint === "session/prompt"), "the model's turn");
    assert.equal(dsh.calls.at(-1).sessionId, "s1");
    assert.match(notes[0].line, /还没做完，停下了；已经做了 1 轮，做成的步骤：find/);
    assertNoScreen(notes[0].line);
    assert.ok(traces.some((t) => /handed over: 超时/.test(t[1])));
  } finally {
    box.stop();
  }
});

test("B, 一直听: a sentence that only goes on (补充) lets the host finish; a change of mind stops it at once; one that does not finish is handed over after a while", async () => {
  const first = "在甲应用里找到联系人甲";
  const second = "再看一眼他的签名在写什么";
  for (const [about, ms, cutIt] of [[true, 120, false], [false, 400, true], [true, 60_000, true]]) {
    let cut = false;
    const t0 = Date.now();
    let cutAt = 0;
    const run = (_args, exec) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(DONE), ms);
      exec.signal.addEventListener("abort", () => { clearTimeout(timer); cut = true; cutAt = Date.now() - t0; reject(exec.signal.reason); }, { once: true });
    });
    const { shell, dsh, box, of } = fastBox([{ id: "n1", text: first }], { answers: { [first]: B_FRONT, [second]: B_FRONT }, run, more: { stillGate: async () => about, awayGate: async () => ({ verdict: "go", choice: "对助手说的", confidence: 1 }) } });
    try {
      await until(() => dsh.calls.some((c) => c.endpoint === "commands/execute"), "B running");
      await tick(10);
      shell.push({ id: "n2", text: second, said: true, talk: true });
      await until(() => cut || of("n1").includes("done"), "the first one is over");
      assert.equal(cut, cutIt, `${about} ${ms}`);
      if (ms === 60_000) assert.ok(cutAt >= 1400, "it had its while to finish");
      if (about === false) assert.ok(cutAt < 1000, "a change of mind does not wait");
      if (!cutIt) await until(() => of("n2").length > 0, "the next one follows");
    } finally {
      box.stop();
    }
  }
});

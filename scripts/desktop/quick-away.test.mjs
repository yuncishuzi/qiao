// dsh-qiao-desktop: 连续听的整句先判是不是对助手说的（lib/quick.js askAway，lib/talk-gate.js awayQuestion；用户 12-22：旁边同事说的话也被当成要求做了）。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/quick-away.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { AWAY_AFTER_DROP_MS, AWAY_WAIT_MS, createQuick, HOST_CUT_MS, notMineNote, PREJUDGE_QUIET_MS } = await import(join(PLUGIN, "lib/quick.js"));
const { createListening } = await import(join(PLUGIN, "lib/listen.js"));
const { AWAY, SCENE_CHAT, SCENE_UNSURE, SCENE_USE, awayQuestion, awayVerdict, EMPTY, HELD_MS, MINE_MIN, mineAnswer, TO_ME, UNSURE, WHOLE_AWAY_MIN, withMine } = await import(join(PLUGIN, "lib/talk-gate.js"));

const ev = (type, data, seq = 0) => ({ type, seq, data });
const mine = (rid) => ev("user/message", { source: { kind: "user", rpcId: rid }, content: [{ type: "text", text: "x" }] });
const said = (text) => ev("assistant/message", { message: { content: [{ type: "text", text }] } });
const end = (kind) => ev("turn/end", { reason: { kind } });
async function* framesOf(list) {
  for (const frame of list) yield frame;
}
/** 壳：排着的请求一条条给，记下回报。 */
function fakeShell(requests = []) {
  const statuses = [];
  const queue = [...requests];
  let waiters = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith("/status")) {
      statuses.push(JSON.parse(init.body));
      return { ok: true, status: 204 };
    }
    if (queue.length > 0) {
      const req = queue.shift();
      return { ok: true, status: 200, json: async () => req };
    }
    return await new Promise((resolve, reject) => {
      const onAbort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      init.signal?.addEventListener("abort", onAbort, { once: true });
      waiters.push(() => {
        init.signal?.removeEventListener("abort", onAbort);
        resolve({ ok: true, status: 204 });
      });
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

/** dsh：记下调用；一轮什么时候结束由测试定。 */
function fakeDsh() {
  const calls = [];
  const turns = new Map();
  let made = 0;
  return {
    calls,
    finish(rid, kind = "completed", reply = "做好了") {
      turns.get(rid)?.([{ event: mine(rid) }, { event: said(reply) }, { event: end(kind) }]);
    },
    async peer() { return {}; },
    dispose() {},
    async call(_peer, endpoint, args) {
      calls.push({ endpoint, ...args.request });
      if (endpoint === "session/create") return { sessionId: `s${++made}` };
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
  for (let i = 0; i < 200; i += 1) {
    if (check()) return;
    await tick();
  }
  assert.fail(`timed out waiting for ${what}`);
}

const ONE = { early: true, choice: "做一件事", place: null, fast: null };

/** 一个快捷输入：awayGate 按 verdicts[说的话] 回（字符串、{ after: 毫秒, v }、函数），没列的是 go；addOn 默认当补充。 */
function boxWith({ verdicts = {}, drops = [], kind = ONE, more = {}, dsh = fakeDsh() } = {}) {
  const shell = fakeShell();
  const logs = [];
  const judged = [];
  const opened = [];
  const box = createQuick({
    api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl,
    sentenceGate: async (text, _signal, parts) => ({ ...(parts.kind === false ? {} : { kind: typeof kind === "function" ? kind(text) : kind }), ...(parts.drop ? { drop: drops.includes(text) } : {}), ...(parts.follow ? { follow: { follow: false, by: "test" } } : {}), ...(parts.addOn ? { addOn: "add" } : {}) }),
    kindGate: async () => true,
    dropGate: async (text) => drops.includes(text),
    addOnGate: async () => true,
    judge: async () => ({ follow: false, by: "test" }),
    preopen: async (text) => { opened.push(text); return null; },
    awayGate: async (text, context, signal) => {
      judged.push({ text, context, signal });
      const v = verdicts[text];
      const got = typeof v === "function" ? await v() : v;
      return got === null ? null : { verdict: got ?? "go", choice: got === "away" ? AWAY : TO_ME, confidence: more.sure ?? 0.93, ms: 1 };
    },
    ...more,
  });
  const of = (id) => shell.statuses.filter((s) => s.id === id).map((s) => s.phase);
  const prompts = () => dsh.calls.filter((c) => c.endpoint === "session/prompt");
  const say = (id, text, extra = {}) => box.hand({ id, text, said: true, talk: true, ...extra });
  return { shell, dsh, logs, judged, opened, box, of, prompts, say };
}
/** 一个由测试放行的回答。 */
function later() {
  let give;
  const p = new Promise((resolve) => { give = resolve; });
  return { p, give };
}
const CHAT = "有鸭绒服、鹅绒服，为什么没有鸡绒服？";

test("nobody's request, nothing running: dropped without words, no session, no app opened, no words in the log", async () => {
  const { shell, dsh, logs, opened, box, of, say } = boxWith({ verdicts: { [CHAT]: "away" }, drops: [CHAT] });
  try {
    say("t.1", CHAT);
    await until(() => of("t.1").length > 0, "an end");
    await tick(30);
    assert.deepEqual(shell.statuses.filter((s) => s.id), [{ id: "t.1", phase: "dropped" }]);
    assert.deepEqual(dsh.calls, []);
    assert.deepEqual(opened, []);
    const line = logs.find((m) => m.includes("away"));
    assert.match(line, /t\.1: whole sentence away \(不是对助手说的 0\.93\), 18 chars/);
    assert.ok(!logs.join("\n").includes("鸡绒服"));
  } finally {
    box.stop();
  }
});

test("while a task runs: not put into it, not paused, not stopped; the next words to the assistant go in", async () => {
  const { dsh, box, of, prompts, say } = boxWith({ verdicts: { [CHAT]: "away", "算了不去了": "away" } });
  try {
    say("t.1", "打开备忘录写周五开会");
    await until(() => of("t.1").includes("started"), "started");
    const n = dsh.calls.length;
    say("t.2", CHAT);
    say("t.3", "算了不去了");
    await until(() => of("t.2").length && of("t.3").length, "ends");
    await tick(30);
    assert.deepEqual([of("t.2"), of("t.3")], [["dropped"], ["dropped"]]);
    assert.equal(dsh.calls.length, n, "the running task was touched");
    say("t.4", "再加一行");
    await until(() => of("t.4").includes("steered"), "steered");
    assert.equal(prompts().at(-1).content[0].text, "再加一行");
  } finally {
    box.stop();
  }
});

test("nothing is done before the answer: no app, no session, no words put in; then it goes on as before", async () => {
  const a = later();
  const b = later();
  const { dsh, opened, box, of, prompts, say } = boxWith({ verdicts: { "打开微信": () => a.p, "再加一行": () => b.p } });
  try {
    say("t.1", "打开微信");
    await tick(60);
    assert.deepEqual([dsh.calls.length, opened.length, of("t.1")], [0, 0, []]);
    a.give("go");
    await until(() => of("t.1").includes("started"), "started");
    assert.deepEqual(opened, ["打开微信"]);
    say("t.2", "再加一行");
    await tick(60);
    assert.equal(prompts().length, 1, "put in before the answer");
    b.give("go");
    await until(() => of("t.2").includes("steered"), "steered");
  } finally {
    box.stop();
  }
});

/** 宿主正在直接做（commands/execute 一直做着，直到被中止）的快捷输入。 */
function hostBusy(verdicts, { drops = [], more = {} } = {}) {
  const dsh = fakeDsh();
  const base = dsh.call;
  const cuts = [];
  dsh.call = (peer, endpoint, args, signal) => {
    if (endpoint !== "commands/execute") return base.call(dsh, peer, endpoint, args, signal);
    dsh.calls.push({ endpoint });
    return new Promise((_, reject) => signal.addEventListener("abort", () => { cuts.push(1); reject(signal.reason); }, { once: true }));
  };
  const kind = (text) => (text === "放到右边" ? { ...ONE, place: { ability: "window" } } : ONE);
  const direct = { windows: async () => [{ owner: "甲", id: 1 }], usable: () => true, name: "do" };
  return { ...boxWith({ verdicts, kind, dsh, drops, more: { direct, ...more } }), cuts };
}

test("the host is doing the last one itself: someone else's words leave it alone; the user's stop it, only once judged", async () => {
  const mineLater = later();
  const { dsh, cuts, box, of, say } = hostBusy({ [CHAT]: "away", "嗯嗯": "hold", "换到左边": () => mineLater.p });
  try {
    say("t.1", "放到右边");
    await until(() => dsh.calls.some((c) => c.endpoint === "commands/execute"), "the host is at it");
    say("t.2", CHAT);
    say("t.3", "嗯嗯");
    say("t.4", "换到左边");
    await tick(50);
    assert.equal(cuts.length, 0, "stopped by words not judged to be for the assistant");
    mineLater.give("go");
    await until(() => cuts.length === 1, "stopped for the user's words");
    await until(() => of("t.4").includes("steered"), "they go in");
    assert.deepEqual([of("t.2"), of("t.3")], [["dropped"], ["dropped"]]);
  } finally {
    box.stop();
  }
});

test("nothing usable yet: kept, and the next useful sentence takes it along within HELD_MS; not later, not a typed one; judged with it before it", async () => {
  let clock = 1_000_000;
  const { judged, box, of, prompts, say } = boxWith({ verdicts: { "帮我把那个。": "hold", "嗯嗯。": "hold", [CHAT]: "away" }, more: { now: () => clock } });
  try {
    say("t.1", "帮我把那个。");
    await until(() => of("t.1").length, "kept");
    assert.deepEqual([of("t.1"), prompts().length], [["dropped"], 0]);
    clock += HELD_MS - 1000;
    say("t.2", CHAT);
    box.hand({ id: "typed", text: "打开日历" });
    await until(() => prompts().length === 1, "typed goes");
    assert.equal(prompts()[0].content[0].text, "打开日历");
    say("t.3", "合同发给张三");
    await until(() => prompts().length === 2, "goes");
    assert.equal(prompts()[1].content[0].text, "帮我把那个，合同发给张三");
    assert.deepEqual(judged.at(-1).context.before, ["帮我把那个。"]);
    assert.equal(judged.at(-1).text, "合同发给张三", "judged by its own words");
    say("t.4", "再加一行");
    await until(() => prompts().length === 3, "goes");
    assert.equal(prompts()[2].content[0].text, "再加一行", "taken along once");
    say("t.5", "嗯嗯。");
    await until(() => of("t.5").length, "kept");
    clock += HELD_MS;
    say("t.6", "字大一点");
    await until(() => prompts().length === 4, "goes");
    assert.equal(prompts()[3].content[0].text, "字大一点", "too old");
  } finally {
    box.stop();
  }
});

test("no answer, an error, too late: handed over as ever", async () => {
  const { logs, box, of, say } = boxWith({ verdicts: { "甲": null, "乙": () => Promise.reject(new Error("x")), "丙": () => new Promise(() => {}) } });
  try {
    for (const [id, text] of [["t.1", "甲"], ["t.2", "乙"]]) {
      say(id, text);
      await until(() => of(id).some((p) => p === "started" || p === "steered"), id);
    }
    const t0 = Date.now();
    say("t.3", "丙");
    await until(() => of("t.3").includes("steered") || Date.now() - t0 > AWAY_WAIT_MS + 1500, "t.3");
    assert.ok(of("t.3").includes("steered"));
    assert.ok(Date.now() - t0 >= AWAY_WAIT_MS - 50);
    assert.ok(logs.some((m) => m.includes("no answer whether it is for Qiao")));
  } finally {
    box.stop();
  }
});

test("only hands-free listening asks: typed, dictated into the box and held down go as before", async () => {
  const hearing = { hear: async () => ({ text: "打开微信", seconds: 1 }), usable: async () => true, dispose() {} };
  const { judged, box, of } = boxWith({ more: { hearing } });
  try {
    box.hand({ id: "a", text: "打开微信" });
    box.hand({ id: "b", text: "再加一行", said: true });
    box.hand({ id: "c", audio: "W" });
    await until(() => ["a", "b", "c"].every((id) => of(id).some((p) => p === "started" || p === "steered")), "all go");
    box.silence("d", 100, "放首歌");
    box.silence("d", PREJUDGE_QUIET_MS + 10, "放首歌");
    await tick(20);
    assert.equal(judged.length, 0);
  } finally {
    box.stop();
  }
});

test("a sentence the page cut from listening (audio): heard, then judged; nothing opened for someone else's words", async () => {
  const hearing = { hear: async () => ({ text: CHAT, seconds: 1 }), usable: async () => true, dispose() {} };
  const { dsh, opened, judged, box, of } = boxWith({ verdicts: { [CHAT]: "away" }, more: { hearing } });
  try {
    box.hand({ id: "c", audio: "W", talk: true });
    await until(() => of("c").includes("dropped"), "dropped");
    await tick(20);
    assert.deepEqual([dsh.calls.length, opened.length, judged.length], [0, 0, 1]);
  } finally {
    box.stop();
  }
});

/** 半句停顿两次就开始（talkGate 都说开始）的快捷输入。 */
const early = (extra = {}) => ({ ...extra, more: { listen: createListening(), talkGate: async () => "go", ...extra.more } });
async function halfStarts(box, prompts, id, text) {
  const n = prompts().length;
  for (let i = 0; i < 2; i += 1) {
    box.hand({ id, partial: true, said: true, talk: true, text });
    await tick(20);
  }
  await until(() => prompts().length === n + 1, `${id} started while talking`);
}

test("already started while still talking, the whole sentence is someone else's: that turn is stopped and does not count; the user's (or one that sounds unfinished) goes on", async () => {
  const { dsh, shell, judged, box, of, prompts, say } = boxWith(early({ verdicts: { "帮我看一下那个杯子": "away", "帮我把那个": "hold" } }));
  try {
    say("t.0", "打开备忘录");
    await until(() => of("t.0").includes("started"), "t.0");
    dsh.finish("t.0");
    await until(() => of("t.0").includes("done"), "t.0 done");
    await halfStarts(box, prompts, "t.1", "帮我看一下那个杯子");
    say("t.1", "帮我看一下那个杯子");
    await until(() => of("t.1").includes("dropped"), "dropped");
    const stopped = dsh.calls.filter((c) => c.endpoint === "session/cancel").map((c) => c.sessionId);
    assert.deepEqual(stopped, ["s2"]);
    assert.equal(judged.at(-1).context.doing, "", "its own early turn is not what is being done");
    assert.deepEqual(shell.statuses.find((s) => s.id === "t.1" && s.phase === "dropped"), { id: "t.1", phase: "dropped" });
    assert.equal(prompts().length, 2, "told it is over");
    await halfStarts(box, prompts, "t.2", "帮我把那个");
    say("t.2", "帮我把那个");
    await until(() => prompts().length === 4, "told it is over");
    assert.ok(!of("t.2").includes("dropped"));
    assert.equal(judged.at(-1).context.prev?.asks?.[0], "打开备忘录", "the one before it is back");
  } finally {
    box.stop();
  }
});

test("a half sentence already put into the running task, the whole is someone else's: the task goes on and is told it does not count", async () => {
  const { dsh, box, of, prompts, say } = boxWith(early({ verdicts: { "帮我看一下那个杯子": "away" } }));
  try {
    say("t.1", "打开备忘录");
    await until(() => of("t.1").includes("started"), "started");
    await halfStarts(box, prompts, "t.2", "帮我看一下那个杯子");
    say("t.2", "帮我看一下那个杯子");
    await until(() => of("t.2").includes("dropped"), "dropped");
    assert.equal(prompts().at(-1).content[0].text, notMineNote("帮我看一下那个杯子"));
    assert.match(prompts().at(-1).content[0].text, /「帮我看一下那个杯子」.*这一句不算.*其余的话照做/);
    assert.deepEqual([prompts().at(-1).sessionId, prompts().at(-1).mode], ["s1", "steer"]);
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/cancel"));
  } finally {
    box.stop();
  }
});

test("half sentences from hands-free listening say so to every question that may start something; held down does not; the page's own cuts do from the second sentence on", async () => {
  const seen = [];
  const hearing = { hear: async () => ({ text: "打开微信找到", seconds: 1 }), usable: async () => true, dispose() {} };
  const { box, of, dsh } = boxWith({ more: { hearing, listen: createListening(), talkGate: async (t, c) => { seen.push(["pause", c.talk === true]); return "hold"; }, readyGate: async (t, c) => { seen.push(["ready", c.talk === true]); return false; }, preopen: async (t, o) => { seen.push(["open", o.talk === true]); return null; } } });
  const kinds = (yes) => assert.deepEqual([...new Set(seen.splice(0).map(([k, t]) => `${k}:${t}`))].sort(), [`open:${yes}`, `pause:${yes}`, `ready:${yes}`]);
  const half = async (req) => { for (let i = 0; i < 2; i += 1) { box.hand({ partial: true, ...req }); await tick(20); } };
  try {
    await half({ id: "t.1", said: true, talk: true, text: "打开微信找到" });
    kinds(true);
    await half({ id: "h.1", said: true, text: "打开微信找到" });
    kinds(false);
    box.hand({ id: "c.1", audio: "W", talk: true });
    await until(() => of("c.1").includes("started"), "heard");
    dsh.finish("c.1");
    await until(() => of("c.1").includes("done"), "over");
    seen.length = 0;
    await half({ id: "c.2", audio: "W" });
    kinds(true);
  } finally {
    box.stop();
  }
});

test("talk-gate.js withMine: one more question in the same call; only a sure yes counts", () => {
  const q = withMine({ state: { said: "x" }, questions: { talk: { type: "choice" } } }, "said");
  assert.deepEqual([Object.keys(q.questions), q.state], [["talk", "mine"], { said: "x" }]);
  assert.deepEqual(Object.keys(q.questions.mine.criteria), [TO_ME, AWAY, UNSURE]);
  const m = (choice, confidence) => mineAnswer({ answers: { mine: { choice, confidence } } });
  assert.deepEqual([m(TO_ME, MINE_MIN), m(TO_ME, MINE_MIN - 0.01), m(AWAY, 1), m(UNSURE, 1), mineAnswer(null), mineAnswer({ answers: {} })], [true, false, false, false, false, false]);
});

test("half sentences: an app is opened ahead, a turn started, only when the same call says it is for the assistant", async () => {
  const { appIndex, createPreOpener } = await import(join(PLUGIN, "lib/preopen.js"));
  const { readyQuestion } = await import(join(PLUGIN, "lib/listen.js"));
  const index = appIndex([{ id: "com.tencent.xinWeChat", name: "微信", file: "WeChat" }]);
  let mineIs = { choice: TO_ME, confidence: 0.9 };
  const asked = [];
  const opened = [];
  const open = createPreOpener({ decide: async (_s, questions) => { asked.push(Object.keys(questions)); return { answers: { open: { choice: "微信", confidence: 0.999 }, mine: mineIs } }; }, apps: { get: () => index }, open: (id) => opened.push(id) });
  assert.equal(await open("打开微信看看", { talk: true }), "com.tencent.xinWeChat");
  mineIs = { choice: UNSURE, confidence: 0.9 };
  assert.equal(await open("打开微信看看", { talk: true }), null);
  assert.equal(await open("打开微信看看"), "com.tencent.xinWeChat", "held down: not asked");
  assert.deepEqual([asked, opened.length], [[["open", "mine"], ["open", "mine"], ["open"]], 2]);
  // 「用户按住说话键在说」只在按住时用
  const task = (opts) => JSON.stringify(readyQuestion("打开微信找到张三", [], opts).state).includes("按住说话键");
  assert.deepEqual([task(), task({ talk: true })], [true, false]);
  const src = readFileSync(join(PLUGIN, "index.js"), "utf8");
  assert.match(src, /const go = clear && \(!talk \|\| mineAnswer\(res\)\)/);
  assert.match(src, /judged === "go" && context\.talk && !mineAnswer\(res\) \? "hold" : judged/);
});

const never = () => new Promise(() => {});
const atIt = (dsh) => until(() => dsh.calls.some((c) => c.endpoint === "commands/execute"), "the host is at it");

test("the host is doing it: 「停」 cuts it the moment the take-back answer comes, asked once; also when judged someone else's; no answer at all: after HOST_CUT_MS", async () => {
  for (const verdict of [never, "away"]) {
    const asked = [];
    const { dsh, cuts, box, of, say } = hostBusy({ "停": verdict }, { more: { dropGate: async (t) => { asked.push(t); return t === "停"; } } });
    try {
      say("t.1", "放到右边");
      await atIt(dsh);
      asked.length = 0;
      const t0 = Date.now();
      say("t.2", "停");
      await until(() => cuts.length === 1, "cut");
      assert.ok(Date.now() - t0 < 100, `${Date.now() - t0} ms`);
      await until(() => of("t.2").includes("dropped"), "stopped");
      assert.ok(dsh.calls.some((c) => c.endpoint === "session/cancel"), "handed to the model and not stopped");
      assert.deepEqual(asked, ["停"]);
    } finally {
      box.stop();
    }
  }
  const { dsh, cuts, box, say } = hostBusy({ "换到左边": never }, { more: { dropGate: never } });
  try {
    say("t.1", "放到右边");
    await atIt(dsh);
    const t0 = Date.now();
    say("t.2", "换到左边");
    await until(() => cuts.length === 1, "cut");
    assert.ok(Date.now() - t0 >= HOST_CUT_MS - 20 && Date.now() - t0 < HOST_CUT_MS + 150, `${Date.now() - t0} ms`);
  } finally {
    box.stop();
  }
});

test("a late timer never stops a later sentence the host is doing", async () => {
  const { dsh, cuts, box, of, say } = hostBusy({ "算了": never }, { drops: ["算了"] });
  try {
    say("t.1", "算了"); // 撤回判断先回，这句很快处理完；300 ms 到点时宿主在做后一句
    say("t.2", "放到右边");
    await atIt(dsh);
    await tick(HOST_CUT_MS + 60);
    assert.deepEqual([cuts.length, of("t.1").at(-1)], [0, "dropped"]);
  } finally {
    box.stop();
  }
});

test("still working out what to do: someone else's words do not make it old; the user's do (then the host does not do it by itself)", async () => {
  for (const [verdict, host] of [["away", true], ["go", false]]) {
    const w = later();
    let gates = 0;
    const { dsh, box, prompts, say, judged } = hostBusy({ [CHAT]: verdict }, { more: { fastOn: () => true, fastGate: () => { gates += 1; return w.p; }, sentenceGate: async () => ({ kind: { ...ONE, fast: { ability: "app", app: { id: "a", name: "甲" } } }, follow: { follow: false } }) } });
    try {
      say("t.1", "放到右边");
      await until(() => gates > 0, "checking what is allowed");
      say("t.2", CHAT);
      await until(() => judged.length === 2, "judged");
      await tick(20);
      w.give(true);
      await until(() => prompts().length > 0 || dsh.calls.some((c) => c.endpoint === "commands/execute"), "done some way");
      assert.equal(dsh.calls.some((c) => c.endpoint === "commands/execute"), host, verdict);
    } finally {
      box.stop();
    }
  }
});

test("words kept from before are not mixed into a stop: its own words are judged and counted", async () => {
  const seen = [];
  const { dsh, box, of, prompts, say } = boxWith({ verdicts: { "帮我把桌面上那个文件。": "hold" }, more: { dropGate: async (t) => { seen.push(t); await tick(40); return t === "停"; }, sentenceGate: async (t, _s, parts) => { if (parts.drop) seen.push(t); return { kind: ONE, ...(parts.drop ? { drop: t === "停" } : {}), ...(parts.addOn ? { addOn: "add" } : {}) }; } } });
  try {
    say("t.1", "打开备忘录");
    await until(() => of("t.1").includes("started"), "started");
    say("t.2", "帮我把桌面上那个文件。");
    await until(() => of("t.2").length, "kept");
    seen.length = 0;
    say("t.3", "停");
    await until(() => of("t.3").includes("dropped"), "stopped");
    assert.ok(dsh.calls.some((c) => c.endpoint === "session/cancel"));
    assert.equal(prompts().length, 1);
    assert.ok(seen.length > 0 && seen.every((t) => t === "停"), seen.join("|"));
  } finally {
    box.stop();
  }
});

test("someone else's words: what was being asked about them ahead is called off", async () => {
  const signals = [];
  const { box, of, say } = boxWith({ verdicts: { [CHAT]: "away" }, more: { sentenceGate: (_t, signal) => { signals.push(signal); return never(); } } });
  try {
    say("t.1", CHAT);
    await until(() => of("t.1").includes("dropped"), "dropped");
    assert.ok(signals.length > 0 && signals.every((s) => s.aborted), `${signals.length}`);
  } finally {
    box.stop();
  }
});

test("a sentence the page cut: no app is opened while it is being judged", async () => {
  const a = later();
  const hearing = { hear: async () => ({ text: "打开微信", seconds: 1 }), usable: async () => true, dispose() {} };
  const { opened, judged, box } = boxWith({ verdicts: { "打开微信": () => a.p }, more: { hearing } });
  try {
    box.hand({ id: "c", audio: "W", talk: true });
    await until(() => judged.length === 1, "being judged");
    await tick(30);
    assert.deepEqual(opened, []);
    a.give("go");
    await until(() => opened.length === 1, "opened then");
  } finally {
    box.stop();
  }
});

/** 正做着 t.1、输入框上问着 question；got.answer：交回的回答。 */
async function asking(question, opts) {
  const b = boxWith(opts);
  const got = {};
  b.say("t.1", "打开备忘录");
  await until(() => b.of("t.1").includes("started"), "started");
  void b.box.ask({ agent: { session: { id: "s1" } }, questions: [question], signal: new AbortController().signal }, () => new Promise(() => {})).then((v) => { got.answer = v; }).catch(() => {});
  await until(() => b.of("t.1").includes("ask"), "asked in the box");
  return { ...b, got };
}
const WHICH = { id: "q", question: "发给哪一个？", options: [{ label: "张三" }, { label: "李四" }] };
const MAY = { id: "q", question: "允许吗？", options: [{ label: "允许" }, { label: "不允许" }], intent: { kind: "approval", approve: "允许", reject: "不允许" } };

test("a question is up: a short answer judged someone else's still counts when it picks an option (asked once); otherwise dropped, the question stays; kept words stay out", async () => {
  const picks = [];
  const { got, box, of, say } = await asking(WHICH, { verdicts: { "嗯那个": "hold", "周末去哪": "away", "李四": "away" }, more: { pickAnswer: async (_q, t) => { picks.push(t); return t === "李四" ? "李四" : null; } } });
  try {
    say("t.2", "嗯那个", { ask: box.openAsk() });
    say("t.3", "周末去哪", { ask: box.openAsk() });
    await until(() => of("t.2").length && of("t.3").length, "both dropped");
    assert.deepEqual([of("t.2"), of("t.3"), got.answer], [["dropped"], ["dropped"], undefined]);
    say("t.4", "李四", { ask: box.openAsk() });
    await until(() => got.answer, "answered");
    assert.deepEqual(got.answer, { answers: [{ id: "q", selected: ["李四"], custom: "李四" }] });
    assert.deepEqual(picks, ["周末去哪", "李四"]);
  } finally {
    box.stop();
  }
});

test("an approval is up: someone else's 「可以」, an unsure one or no answer never approves; the user's own does, by its own words", async () => {
  const picks = [];
  const pickAnswer = async (_q, t) => { picks.push(t); return "允许"; };
  for (const [verdict, sure] of [["away", 0.93], ["go", 0.6], [null, 0.93]]) {
    const { got, box, of, say } = await asking(MAY, { verdicts: { "可以": verdict }, more: { pickAnswer, sure } });
    try {
      say("t.2", "可以", { ask: box.openAsk() });
      await until(() => of("t.2").length, "an end");
      await tick(20);
      assert.deepEqual([got.answer, picks.length], [undefined, 0], String(verdict));
      assert.ok(box.openAsk(), "the question stays");
    } finally {
      box.stop();
    }
  }
  const { got, box, of, say } = await asking(MAY, { verdicts: { ["嗯".repeat(299)]: "hold" }, more: { pickAnswer } });
  try {
    say("t.2", "嗯".repeat(299));
    await until(() => of("t.2").length, "kept");
    say("t.3", "允许", { ask: box.openAsk() });
    await until(() => got.answer, "answered");
    assert.deepEqual([got.answer.answers[0].selected, picks], [["允许"], ["允许"]]);
  } finally {
    box.stop();
  }
});

test("the model is working: 「停」 stops it even when judged someone else's; judged not to call it off, it stays dropped", async () => {
  const { dsh, box, of, say } = boxWith({ verdicts: { "停": "away", "下班吃什么": "away" }, drops: ["停"] });
  const cancels = () => dsh.calls.filter((c) => c.endpoint === "session/cancel").length;
  try {
    say("t.1", "打开备忘录写周五开会");
    await until(() => of("t.1").includes("started"), "started");
    say("t.2", "下班吃什么");
    await until(() => of("t.2").includes("dropped"), "dropped");
    assert.equal(cancels(), 0);
    say("t.3", "停");
    await until(() => cancels() === 1, "the running task to stop");
  } finally {
    box.stop();
  }
});

test("a kept sentence taken back into the box with Esc does not go along with the next one", async () => {
  const { shell, box, of, prompts, say } = boxWith({ verdicts: { "嗯那个": "hold" } });
  try {
    say("t.1", "嗯那个");
    await until(() => of("t.1").includes("dropped"), "kept");
    shell.push({ id: "t.1", stop: true, back: true });
    await until(() => of("t.1").includes("filled"), "filled");
    say("t.2", "打开备忘录");
    await until(() => of("t.2").includes("started"), "started");
    assert.ok(!prompts().at(-1).content[0].text.includes("嗯那个"));
  } finally {
    box.stop();
  }
});

test("Esc while it is being judged, or right after it was quietly dropped: the words go back into the box", async () => {
  const a = later();
  const { shell, box, of, say } = boxWith({ verdicts: { [CHAT]: () => a.p, "中午吃什么": "away" } });
  const filled = (id) => shell.statuses.filter((s) => s.id === id && s.phase === "filled").map((s) => s.text);
  try {
    say("t.1", CHAT);
    await tick(20);
    shell.push({ id: "t.1", stop: true, back: true });
    await tick(20);
    a.give("away");
    await until(() => of("t.1").length, "an end");
    assert.deepEqual([of("t.1"), filled("t.1")], [["filled"], [CHAT]]);
    say("t.2", "中午吃什么");
    await until(() => of("t.2").includes("dropped"), "dropped");
    shell.push({ id: "t.2", stop: true, back: true });
    await until(() => filled("t.2").length === 1, "filled");
    assert.deepEqual(filled("t.2"), ["中午吃什么"]);
  } finally {
    box.stop();
  }
});

test("「停」 is not slower: the take-back answer alone stops it, waiting at most a moment for the other", async () => {
  const { dsh, box, of, say } = boxWith({ verdicts: { "停": () => new Promise(() => {}) }, drops: ["停"] });
  try {
    say("t.1", "打开备忘录");
    await until(() => of("t.1").includes("started"), "started");
    const t0 = Date.now();
    say("t.2", "停");
    await until(() => dsh.calls.some((c) => c.endpoint === "session/cancel"), "stopped");
    assert.ok(Date.now() - t0 < AWAY_AFTER_DROP_MS + 150, `${Date.now() - t0} ms`);
  } finally {
    box.stop();
  }
});

test("the stop button while the answer is awaited: that sentence is not handed over", async () => {
  const a = later();
  const { dsh, box, of, say } = boxWith({ verdicts: { "打开微信": () => a.p } });
  try {
    say("t.1", "打开微信");
    await tick(20);
    box.hand({ stop: true, id: "t.1" });
    await tick(5);
    a.give("go");
    await until(() => of("t.1").includes("failed"), "stopped");
    assert.equal(dsh.calls.length, 0);
  } finally {
    box.stop();
  }
});

test("asked as soon as it is quiet and used if the words stay the same; other words: asked again; what is running, asked or just done goes along", async () => {
  const { dsh, judged, logs, box, of, say } = boxWith({ verdicts: {} });
  const quiet = (id, text) => { box.silence(id, 100, text, { talk: true }); box.silence(id, PREJUDGE_QUIET_MS + 10, text, { talk: true }); };
  const never = new AbortController().signal;
  try {
    quiet("t.1", "打开微信");
    await until(() => judged.length === 1, "asked ahead");
    assert.deepEqual(judged[0].context, { doing: "", asking: "", before: [], heard: [], notMine: [], mistake: false, prev: null });
    say("t.1", "打开微信。");
    await until(() => of("t.1").includes("started"), "started");
    assert.equal(judged.length, 1, "asked twice");
    assert.ok(logs.some((m) => m.includes("prejudged answers used")));
    quiet("t.2", "发给");
    await until(() => judged.length === 2, "asked ahead");
    assert.equal(judged[1].context.doing, "打开微信。");
    say("t.2", "发给张三");
    await until(() => of("t.2").includes("steered"), "steered");
    assert.deepEqual(judged.slice(1).map((j) => [j.text, j.signal.aborted]), [["发给", true], ["发给张三", false]]);
    // 正问着用户
    const question = { id: "q", question: "发给哪一个？", options: [{ label: "张三（销售）" }, { label: "张三（财务）" }] };
    void box.ask({ agent: { session: { id: "s1" } }, questions: [question], signal: never }, () => new Promise(() => {})).catch(() => {});
    await until(() => of("t.1").includes("ask"), "asked in the box");
    say("t.3", "第一个", { ask: box.openAsk() });
    await until(() => of("t.3").includes("answered"), "answered");
    assert.equal(judged.at(-1).context.asking, "发给哪一个？ 选项：张三（销售）、张三（财务）");
    dsh.finish("t.1");
    await until(() => of("t.1").includes("done"), "done");
    say("t.4", "再来一次");
    await until(() => of("t.4").includes("started"), "started");
    assert.deepEqual([judged.at(-1).context.doing, judged.at(-1).context.prev.reply], ["", "做好了"]);
  } finally {
    box.stop();
  }
});

test("talk-gate.js: the question carries only what there is; the verdict — sure of someone else drops, sure of nothing usable keeps, anything else goes", () => {
  assert.equal(awayQuestion("  "), null);
  const idle = awayQuestion("今天天气怎么样");
  assert.deepEqual(idle.state, { said: "今天天气怎么样" });
  assert.deepEqual(Object.keys(idle.questions.away.criteria), [TO_ME, AWAY, EMPTY]);
  const full = awayQuestion("好", { doing: "写周报", asking: "发吗？", before: ["嗯"], prev: { asks: ["旧"], reply: "好了" } });
  assert.deepEqual(full.state, { doing: "写周报", asking: "发吗？", before: ["嗯"], said: "好" });
  assert.deepEqual(awayQuestion("要", { prev: { asks: ["写一条"], reply: "要加提醒吗？" } }).state, { previous_requests: ["写一条"], previous_result: "要加提醒吗？", said: "要" });
  const v = (choice, confidence) => awayVerdict({ answers: { away: { choice, confidence } } }).verdict;
  assert.deepEqual([v(AWAY, WHOLE_AWAY_MIN), v(AWAY, WHOLE_AWAY_MIN - 0.01), v(EMPTY, 0.9), v(EMPTY, 0.4), v(TO_ME, 0.99)], ["away", "go", "hold", "go", "go"]);
  assert.equal(awayVerdict({ answers: { away: { choice: EMPTY, confidence: 0.9 } } }, { asking: true }).verdict, "go", "a short word answers the question");
  assert.equal(awayVerdict({ answers: { away: { choice: AWAY, confidence: 0.9 } } }, { asking: true }).verdict, "away");
  const lines = (q) => ["有 asking", "有 doing", "有 previous_requests", "before 是"].map((l) => q.questions.away.instructions.includes(`\n${l}`));
  assert.deepEqual([lines(idle), lines(full)], [[false, false, false, false], [true, true, false, true]], "only the lines for what is there");
  assert.equal(awayVerdict(null).verdict, "go");
  assert.equal(awayVerdict({ answers: {} }).verdict, "go");
});

const CHATTING = { verdict: "away", choice: AWAY, confidence: 0.9, chatting: true, ms: 1 };
/** awayGate 直接回整个结果的快捷输入。 */
function chatBox(answers) {
  const seen = [];
  const b = boxWith({ more: { awayGate: async (text, context) => { seen.push({ text, heard: context.heard }); return text in answers ? answers[text] : { verdict: "go", choice: TO_ME, confidence: 0.95, ms: 1 }; } } });
  return { ...b, seen };
}

test("chatting: what was heard before goes along whatever it was taken for; the box is told; a new listening starts afresh", async () => {
  const { shell, box, of, say, seen } = chatBox({ "中午吃什么": { verdict: "away", choice: AWAY, confidence: 0.9, ms: 1 }, "楼下那家吧": CHATTING });
  try {
    say("t.1", "中午吃什么");
    await until(() => of("t.1").length, "t.1");
    say("t.2", "楼下那家吧");
    await until(() => of("t.2").length, "t.2");
    assert.deepEqual(shell.statuses.filter((s) => s.id), [{ id: "t.1", phase: "dropped" }, { id: "t.2", phase: "dropped", chat: true }]);
    assert.deepEqual(seen.map((s) => s.heard), [[], ["中午吃什么"]]);
    say("u.1", "打开微信");
    await until(() => of("u.1").includes("started"), "u.1");
    assert.deepEqual(seen.at(-1).heard, []);
  } finally {
    box.stop();
  }
});

test("chatting: no answer means not handed over; typed words end it, no answer is handed over again", async () => {
  const { dsh, box, of, say } = chatBox({ "楼下那家吧": CHATTING, "帮我带一份": null, "打开微信": null });
  try {
    say("t.1", "楼下那家吧");
    say("t.2", "帮我带一份");
    await until(() => of("t.2").length, "t.2");
    assert.deepEqual([of("t.2"), dsh.calls], [["dropped"], []]);
    box.hand({ id: "typed", text: "打开备忘录" });
    await until(() => of("typed").includes("started"), "typed");
    say("t.3", "打开微信");
    await until(() => of("t.3").length, "t.3");
    assert.notEqual(of("t.3")[0], "dropped");
  } finally {
    box.stop();
  }
});

test("chatting: half a sentence starts nothing and opens no app; after something said to the assistant it does again", async () => {
  const { dsh, opened, box, of, say } = chatBox({ "楼下那家吧": CHATTING });
  const half = async (id, text) => { for (let i = 0; i < 3; i += 1) { say(id, text, { partial: true }); await tick(15); } };
  try {
    say("t.1", "楼下那家吧");
    await until(() => of("t.1").length, "t.1");
    await half("t.2", "打开微信看看");
    assert.deepEqual(opened, []);
    say("t.2", "打开微信看看");
    await until(() => of("t.2").includes("started"), "t.2");
    dsh.finish("t.2");
    await until(() => of("t.2").includes("done"), "t.2 done");
    opened.length = 0;
    await half("t.3", "打开飞书看看");
    assert.ok(opened.length > 0, "opens early again");
  } finally {
    box.stop();
  }
});

test("chatting: only a sure one is handed over; answering a question is judged as ever; without the scene nothing changes", () => {
  const said = (choice, confidence, scene, sure = 0.8) => ({ answers: { away: { choice, confidence }, ...(scene ? { scene: { choice: scene, confidence: sure } } : {}) } });
  const v = (...a) => awayVerdict(said(...a)).verdict;
  assert.equal(v(TO_ME, 0.7, SCENE_CHAT), "away");
  assert.equal(v(TO_ME, 0.8, SCENE_CHAT), "go");
  assert.equal(v(TO_ME, 0.4, SCENE_CHAT, 0.3), "go");
  assert.equal(v(AWAY, 0.5, SCENE_USE), "go");
  assert.equal(v(AWAY, 0.5, SCENE_UNSURE), "away");
  assert.equal(v(AWAY, 0.5), "go");
  assert.equal(awayVerdict(said(TO_ME, 0.7, SCENE_CHAT), { asking: true }).verdict, "go");
  assert.ok(!("scene" in awayQuestion("你好", { heard: ["在吗"] }).questions));
  assert.ok("scene" in awayQuestion("你好", { heard: ["在吗", "在"] }).questions);
});

const MISTAKEN = { verdict: "away", choice: AWAY, confidence: 0.95, mistook: true, ms: 1 };

test("「不是跟你说的」: what the last sentence began is stopped, listening goes on, what was not for Qiao goes along until something is", async () => {
  const seen = [];
  const answers = { "不是跟你说的": MISTAKEN };
  const { dsh, box, of, say } = boxWith({ drops: ["不是跟你说的"], more: { awayGate: async (text, c) => { seen.push({ text, notMine: c.notMine, mistake: c.mistake, prev: c.prev }); return answers[text] ?? { verdict: "go", choice: TO_ME, confidence: 0.95, ms: 1 }; } } });
  try {
    say("t.1", "把标题也放大");
    await until(() => of("t.1").includes("started"), "started");
    say("t.2", "不是跟你说的");
    await until(() => of("t.2").length && of("t.1").includes("dropped"), "taken back");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 1);
    assert.deepEqual(of("t.2"), ["dropped"]);
    say("t.3", "打开微信");
    await until(() => of("t.3").includes("started"), "t.3");
    say("t.4", "再加一行");
    await until(() => of("t.4").length, "t.4");
    assert.deepEqual(seen.map((s) => [s.mistake, s.notMine]), [[false, []], [true, []], [false, ["把标题也放大"]], [true, []]]);
    assert.equal(seen[2].prev, null);
  } finally {
    box.stop();
  }
});

test("「不是跟你说的」 after a sentence put into a running task: the task goes on, only that sentence is taken out", async () => {
  const { dsh, box, of, prompts, say } = boxWith({ more: { awayGate: async (text) => (text === "没跟你说话" ? MISTAKEN : { verdict: "go", choice: TO_ME, confidence: 0.95, ms: 1 }) } });
  try {
    say("t.1", "打开备忘录写周五开会");
    await until(() => of("t.1").includes("started"), "started");
    say("t.2", "你一会儿下去吗");
    await until(() => of("t.2").includes("steered"), "steered");
    say("t.3", "没跟你说话");
    await until(() => of("t.3").length, "t.3");
    await tick(30);
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 0);
    assert.match(JSON.stringify(prompts().at(-1).content), /「你一会儿下去吗」是旁边的人说的/);
  } finally {
    box.stop();
  }
});

test("mistook: only a sure one; then a sentence is handed over only when surely for Qiao", () => {
  const r = (c, p, away = [TO_ME, 0.7]) => ({ answers: { away: { choice: away[0], confidence: away[1] }, mistake: { choice: c, confidence: p } } });
  assert.equal(awayVerdict(r("说助手听错了", 0.9)).mistook, true);
  assert.equal(awayVerdict(r("说助手听错了", 0.8)).mistook, undefined);
  assert.equal(awayVerdict(r("别的话", 0.99)).verdict, "go");
  assert.equal(awayVerdict(r("别的话", 0.99), { wary: true }).verdict, "away");
  assert.equal(awayVerdict(r("别的话", 0.99, [TO_ME, 0.8]), { wary: true }).verdict, "go");
});

// 12-23 真机：旁边几个人说话，手上的事正做着，「嗯，Okay」「这个也挺好」都交了进去、把事打断重来。
test("a nod while something is being done is not handed over — only when both ways of asking say so, and never while a question is open", async () => {
  const { NOD, NOD_MIN } = await import(join(PLUGIN, "lib/talk-gate.js"));
  const ans = (nod, sense) => ({ answers: { away: { choice: TO_ME, confidence: 0.95 }, nod: { choice: NOD, confidence: nod }, nod_sense: { choice: NOD, confidence: sense } } });
  assert.deepEqual(awayVerdict(ans(0.95, 0.9)), { verdict: "away", choice: NOD, confidence: 0.9 });
  assert.equal(awayVerdict(ans(0.95, NOD_MIN - 0.01)).verdict, "go");
  assert.equal(awayVerdict(ans(NOD_MIN - 0.01, 0.95)).verdict, "go");
  assert.equal(awayVerdict({ answers: { away: { choice: TO_ME, confidence: 0.95 }, nod: { choice: NOD, confidence: 1 } } }).verdict, "go", "one answer missing");
  assert.equal(awayVerdict(ans(1, 1), { asking: true }).verdict, "go", "「好」 answers the question");
  const asked = (c) => Object.keys(awayQuestion("好的", c).questions).filter((k) => k.startsWith("nod"));
  assert.deepEqual(asked({ doing: "放首歌" }), ["nod", "nod_sense"]);
  assert.deepEqual(asked({ doing: "放首歌", asking: "发吗？" }), []);
  assert.deepEqual(asked({}), []);
});

test("认出是别人的声音：说得再像要求也不交、不问决策模型、不碰在做的事；叫停照停", async () => {
  const { dsh, judged, box, of, say } = boxWith({ drops: ["停"] });
  try {
    say("t.1", "打开备忘录写周五开会", { voice: "me" });
    await until(() => of("t.1").includes("started"), "started");
    const n = dsh.calls.length;
    say("t.2", "给他发消息说不去了", { voice: "other" });
    await until(() => of("t.2").length > 0, "an end");
    await tick(30);
    assert.deepEqual(of("t.2"), ["dropped"]);
    assert.equal(dsh.calls.length, n, "the running task was touched");
    assert.ok(!judged.some((j) => j.text === "给他发消息说不去了"));
    say("t.3", "停", { voice: "other" });
    await until(() => dsh.calls.slice(n).some((c) => /cancel|abort|interrupt|stop/u.test(c.endpoint)), "stopped");
  } finally {
    box.stop();
  }
});

test("宿主直接做着：别人的声音不打断", async () => {
  const { dsh, cuts, box, of, say } = hostBusy({});
  try {
    say("t.1", "放到右边", { voice: "me" });
    await until(() => dsh.calls.some((c) => c.endpoint === "commands/execute"), "the host is at it");
    say("t.2", "换到左边", { voice: "other" });
    await tick(60);
    assert.equal(cuts.length, 0);
    say("t.3", "换到左边", { voice: "me" });
    await until(() => cuts.length === 1, "the user's own words stop it");
  } finally {
    box.stop();
  }
});

test("认不准是谁：告诉判断的那边要更严，先判断过的也重问；没问到就不交", async () => {
  const { judged, box, of, say } = boxWith({ verdicts: { "再来一次": null } });
  try {
    say("t.1", "打开微信", { voice: "unsure" });
    await until(() => of("t.1").includes("started"), "started");
    assert.equal(judged.at(-1).context.unsure, true);
    say("t.2", "再来一次", { voice: "unsure" });
    await until(() => of("t.2").length > 0, "an end");
    assert.deepEqual(of("t.2"), ["dropped"]);
  } finally {
    box.stop();
  }
});

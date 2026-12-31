// dsh-qiao-desktop: 声音一停就先判断 + 一句话的几个判断并成一次决策调用（lib/quick.js silence / askSentence，lib/sentence.js）。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/quick-prejudge.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { createQuick, kindQuestion, PREJUDGE_QUIET_MS, sameSentence } = await import(join(PLUGIN, "lib/quick.js"));
const { withSentenceQuestions, sentenceAnswers } = await import(join(PLUGIN, "lib/sentence.js"));
const { FOLLOW_MIN } = await import(join(PLUGIN, "lib/follow.js"));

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

/** 一个快捷输入：合并调用（sentenceGate）按 answer(说的话, 问了哪几项) 回；分开问的几个 gate 记下有没有被问。 */
function boxWith({ answer = () => ({ kind: ONE, drop: false }), judge = null, drops = [], more = {} } = {}) {
  const shell = fakeShell();
  const dsh = fakeDsh();
  const logs = [];
  const asked = [];
  const separate = { kind: 0, drop: 0, addOn: 0, judge: 0 };
  const box = createQuick({
    api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl,
    sentenceGate: async (text, signal, parts) => {
      const call = { text, signal, parts: Object.keys(parts ?? {}).sort() };
      asked.push(call);
      const r = await answer(text, call);
      return r;
    },
    kindGate: async () => { separate.kind += 1; return true; },
    dropGate: async (text) => { separate.drop += 1; return drops.includes(text); },
    addOnGate: async () => { separate.addOn += 1; return false; },
    judge: async (args) => { separate.judge += 1; return judge ? judge(args) : { follow: false, by: "test" }; },
    ...more,
  });
  return { shell, dsh, logs, asked, separate, box };
}

test("sentence.js: the kind question gets follow / drop / add-on merged into one call; each keeps its own background", () => {
  const base = kindQuestion("给张三发明天开会");
  const q = withSentenceQuestions(base, "给张三发明天开会", { follow: { asks: ["打开微信"], reply: "开好了", minutes: 2 }, drop: { doing: "" }, addOn: { doing: "打开微信", latest: "" } });
  assert.deepEqual(Object.keys(q.questions).sort(), ["addon", "drop", "follow", "kind"]);
  assert.deepEqual(q.parts, { follow: true, drop: true, addOn: true });
  assert.equal(q.state.said, "给张三发明天开会");
  assert.equal(q.state.task, undefined, "no shared task line: each question says its own");
  assert.equal(q.state.new_request, undefined, "the follow question reads said");
  assert.deepEqual(q.state.previous_requests, ["打开微信"]);
  assert.match(q.questions.follow.instructions, /上一件事已经做完.*said/s);
  assert.match(q.questions.addon.instructions, /用户在用快捷输入给电脑上的助手交代事情，助手正在做。/);
  // 各题只看自己那几项：整句那题不看上一件的话，补充那题不看上一件做完的结果，撤回那题（没在做事）不看 doing
  assert.match(q.questions.kind.instructions, /^这一题只看用户这一句本身要什么.*不看 .*previous_requests/);
  assert.doesNotMatch(q.questions.kind.instructions, /只按 said/, "the whole-sentence questions also read the windows");
  assert.match(q.questions.addon.instructions, /^这一题不看 previous_requests/);
  assert.doesNotMatch(q.questions.addon.instructions.split("\n")[0], /doing|latest/);
  assert.match(q.questions.drop.instructions, /^这一题不看 doing/);
  assert.match(q.questions.follow.instructions, /^这一题不看 doing（/, "latest was empty: not in the state at all");
  // 只给了撤回：只并一题
  const only = withSentenceQuestions(base, "算了", { drop: { doing: "" } });
  assert.deepEqual(Object.keys(only.questions).sort(), ["drop", "kind"]);
  assert.deepEqual(only.parts, { follow: false, drop: true, addOn: false });
});

test("sentence.js: with the windows on screen the direct / fast questions still read windows_on_screen and apps_named; each says only what it does not read", () => {
  const base = {
    state: { said: "把音量调大", windows_on_screen: ["w1：音乐"], apps_named: ["音乐"] },
    questions: { kind: { type: "choice", instructions: "k" }, direct: { type: "choice", instructions: "d" }, fast: { type: "choice", instructions: "f" } },
  };
  const q = withSentenceQuestions(base, "把音量调大", { addOn: { doing: "打开音乐", latest: "" }, drop: { doing: "打开音乐" } });
  for (const k of ["kind", "direct", "fast"]) {
    const first = q.questions[k].instructions.split("\n")[0];
    assert.match(first, /不看 doing（/, k);
    assert.doesNotMatch(first, /windows_on_screen|apps_named|只按 said/, k);
  }
  assert.deepEqual(q.state.windows_on_screen, ["w1：音乐"]);
  assert.doesNotMatch(q.questions.addon.instructions.split("\n")[0], /不看/, "the add-on question reads doing and said: nothing new to skip");
  assert.doesNotMatch(q.questions.drop.instructions.split("\n")[0], /不看/);
});

test("sentence.js: the merged answer splits back into each judgment; a missing or unreadable one is undefined; no answer at all is all undefined", () => {
  const parts = { follow: true, drop: true, addOn: true };
  const all = sentenceAnswers({ answers: {
    kind: { choice: "做一件事", confidence: 0.99 },
    follow: { noul: 0.4 },
    drop: { choice: "不做了", confidence: 0.97 },
    addon: { choice: "另一件", confidence: 0.95 },
  } }, parts);
  assert.deepEqual(all.follow, { follow: 0.4 >= FOLLOW_MIN, by: "dm", p: 0.4 });
  assert.equal(all.drop, true);
  assert.equal(all.addOn, "other");
  // 门槛和分开问时一样：撤回不到 0.85 照做，补充不到 0.9 当改口
  const low = sentenceAnswers({ answers: { drop: { choice: "不做了", confidence: 0.6 }, addon: { choice: "补充", confidence: 0.5 }, follow: { noul: 0.01 } } }, parts);
  assert.equal(low.drop, false);
  assert.equal(low.addOn, "fix");
  assert.equal(low.follow.follow, false);
  // 缺了 follow、drop 读不出：这两项 undefined（单问），addOn 照读
  const gap = sentenceAnswers({ answers: { drop: { nothing: 1 }, addon: { choice: "问问这件事", confidence: 0.97 } } }, parts);
  assert.equal(gap.follow, undefined);
  assert.equal(gap.drop, undefined);
  assert.equal(gap.addOn, "ask");
  // 没问的那项就算回答里有也不算
  assert.equal(sentenceAnswers({ answers: { drop: { choice: "不做了", confidence: 0.99 } } }, { drop: false }).drop, undefined);
  assert.deepEqual(sentenceAnswers(null, parts), { follow: undefined, drop: undefined, addOn: undefined });
});

test("prejudge hit: quiet for 150 ms with the words steady → asked once; the whole sentence with only marks and spaces changed uses it, nothing is asked again", async () => {
  const { shell, dsh, logs, asked, separate, box } = boxWith();
  try {
    box.silence("t.1", 60, "打开计算器");
    box.silence("t.1", 120, "打开计算器");
    await tick(10);
    assert.equal(asked.length, 0, "not quiet long enough yet");
    box.silence("t.1", PREJUDGE_QUIET_MS + 10, "打开计算器");
    await until(() => asked.length === 1, "prejudged");
    assert.equal(asked[0].text, "打开计算器");
    assert.deepEqual(asked[0].parts, [], "nothing runs: no follow / add-on; the take-back question is not merged when nothing runs");
    await tick(10);
    assert.equal(separate.drop, 0, "prejudging asks no lone take-back: it waits for the whole sentence");
    // 再报一次停着：不再问
    box.silence("t.1", 400, "打开计算器");
    shell.push({ id: "t.1", text: "打开 计算器。", said: true, talk: true });
    await until(() => shell.statuses.some((s) => s.id === "t.1" && s.phase === "started"), "started");
    assert.equal(asked.length, 1, "the prejudged answers were used");
    await until(() => separate.drop === 1, "the take-back asked alone with the whole sentence");
    assert.deepEqual(separate, { kind: 0, drop: 1, addOn: 0, judge: 0 });
    assert.ok(logs.some((m) => m.includes("prejudged answers used")));
    assert.ok(!logs.join("\n").includes("计算器"), "no words in the log");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/prompt").length, 1);
  } finally {
    box.stop();
  }
});

test("prejudge void: the whole sentence came with other words — the stored one is cancelled and the sentence is asked once more", async () => {
  const { shell, logs, asked, box } = boxWith();
  try {
    box.silence("t.2", 100, "给张三发");
    box.silence("t.2", 200, "给张三发");
    await until(() => asked.length === 1, "prejudged");
    shell.push({ id: "t.2", text: "给张三发明天开会", said: true, talk: true });
    await until(() => shell.statuses.some((s) => s.id === "t.2" && s.phase === "started"), "started");
    assert.deepEqual(asked.map((a) => a.text), ["给张三发", "给张三发明天开会"]);
    assert.equal(asked[0].signal.aborted, true, "the stale one is cancelled");
    assert.equal(asked[1].signal.aborted, false);
    assert.ok(logs.some((m) => m.includes("prejudged answers not used, asked again (the words changed)")));
  } finally {
    box.stop();
  }
});

test("prejudge cancelled when the user keeps talking: a newer piece with more words voids it at once; that sentence is not prejudged again, the whole sentence asks", async () => {
  const { shell, asked, logs, box } = boxWith();
  try {
    box.silence("t.3", 100, "打开微信");
    box.silence("t.3", 200, "打开微信");
    await until(() => asked.length === 1, "prejudged");
    // 接着说：流式识别交来更长的半句
    shell.push({ id: "t.3", partial: true, said: true, text: "打开微信给李四" });
    await until(() => asked[0].signal.aborted, "the first one is cancelled");
    // 又停够了、字也定了：这句先判断过一次了，不再问
    box.silence("t.3", 300, "打开微信给李四发");
    box.silence("t.3", 350, "打开微信给李四发");
    await tick(20);
    assert.equal(asked.length, 1, "at most one prejudge a sentence");
    shell.push({ id: "t.3", text: "打开微信给李四发。", said: true, talk: true });
    await until(() => shell.statuses.some((s) => s.id === "t.3" && s.phase === "started"), "started");
    assert.equal(asked.length, 2, "the whole sentence asked once");
    assert.ok(logs.some((m) => m.includes("prejudged answers dropped (more words came)")));
  } finally {
    box.stop();
  }
});

test("at most one prejudge a sentence: five pieces each followed by enough quiet — the call goes out twice in all (once ahead, once whole)", async () => {
  const { shell, asked, box } = boxWith();
  try {
    const parts = ["给张三", "给张三发消息", "给张三发消息说明天", "给张三发消息说明天开会", "给张三发消息说明天开会别迟到"];
    for (const p of parts) {
      shell.push({ id: "r1", partial: true, said: true, text: p });
      await tick(10);
      box.silence("r1", PREJUDGE_QUIET_MS + 10, p);
      await tick(10);
    }
    shell.push({ id: "r1", text: "给张三发消息说明天开会别迟到了。", said: true, talk: true });
    await until(() => shell.statuses.some((s) => s.id === "r1" && s.phase === "started"), "started");
    await tick(20);
    assert.equal(asked.length, 2);
    assert.equal(asked[0].text, "给张三");
    assert.equal(asked[0].signal.aborted, true);
    assert.equal(asked[1].text, "给张三发消息说明天开会别迟到了。");
  } finally {
    box.stop();
  }
});

test("reuse only ignores trailing marks: prejudged 「不要关」, the whole sentence 「不，要关。」 — a comma inside counts, voided and asked again", async () => {
  assert.equal(sameSentence("不要关", "不，要关。"), false);
  assert.equal(sameSentence("别发给他", "别，发给他"), false);
  assert.equal(sameSentence("打开计算器", "打开 计算器。"), true, "spaces are not words");
  assert.equal(sameSentence("今天几号", "今天几号？！"), true);
  assert.equal(sameSentence("。", ""), false);
  const { shell, asked, logs, box } = boxWith();
  try {
    shell.push({ id: "r2", partial: true, said: true, text: "不要关" });
    await tick(10);
    box.silence("r2", PREJUDGE_QUIET_MS + 10, "不要关");
    await until(() => asked.length === 1, "prejudged");
    shell.push({ id: "r2", text: "不，要关。", said: true, talk: true });
    await until(() => asked.length === 2, "asked again");
    assert.equal(asked[0].signal.aborted, true);
    assert.equal(asked[1].text, "不，要关。");
    assert.ok(logs.some((m) => m.includes("prejudged answers not used, asked again (the words changed)")));
  } finally {
    box.stop();
  }
  // 句末的标点、空白不算：「打开微信」先判断，整句「打开微信。 」照用
  const same = boxWith();
  try {
    same.box.silence("r2b", 100, "打开微信");
    same.box.silence("r2b", 200, "打开微信");
    await until(() => same.asked.length === 1, "prejudged");
    same.shell.push({ id: "r2b", text: "打开微信。 ", said: true, talk: true });
    await until(() => same.shell.statuses.some((s) => s.id === "r2b" && s.phase === "started"), "started");
    assert.equal(same.asked.length, 1);
  } finally {
    same.box.stop();
  }
});

test("things changed meanwhile: prejudged while the last one ran, it finished before the whole sentence — voided and asked again for the new state", async () => {
  const { shell, dsh, asked, logs, separate, box } = boxWith();
  try {
    shell.push({ id: "a", text: "打开备忘录", said: true, talk: true });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    shell.push({ id: "b", partial: true, said: true, text: "再写一行" });
    await tick(10);
    box.silence("b", PREJUDGE_QUIET_MS + 10, "再写一行");
    await until(() => asked.length === 2, "prejudged b");
    assert.deepEqual(asked[1].parts, ["addOn", "drop", "kind"], "a runs: add-on and take-back merged; the kind left out (kind: false)");
    await tick(20);
    assert.equal(separate.kind, 0, "the kind is asked apart only when needed (a new one, not a steer)");
    dsh.finish("a");
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "done"), "a done");
    shell.push({ id: "b", text: "再写一行。", said: true, talk: true });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "started"), "b started");
    assert.equal(asked.length, 3);
    assert.equal(asked[1].signal.aborted, true);
    assert.deepEqual(asked[2].parts, ["follow"], "a is done: asked whether b carries on from it, the kind merged again");
    assert.ok(logs.some((m) => m.includes("prejudged answers not used, asked again (things changed meanwhile)")));
  } finally {
    box.stop();
  }
});

test("a late answer to a cancelled prejudge is not used", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let n = 0;
  const { shell, asked, box } = boxWith({ answer: async () => {
    n += 1;
    if (n === 1) {
      await gate; // 不理会取消
      return { kind: { early: false, choice: "要读回", place: null, fast: null }, drop: true };
    }
    return { kind: ONE, drop: false };
  } });
  try {
    box.silence("r4", 100, "打开微信");
    box.silence("r4", 200, "打开微信");
    await until(() => asked.length === 1, "prejudged");
    shell.push({ id: "r4", text: "打开微信给李四", said: true, talk: true });
    await until(() => asked.length === 2, "asked again");
    release();
    await until(() => shell.statuses.some((s) => s.id === "r4" && s.phase === "started"), "started");
    await tick(50);
    assert.deepEqual(shell.statuses.filter((s) => s.id === "r4").map((s) => s.phase), ["started"]);
  } finally {
    box.stop();
  }
});

test("prejudge cancelled when the sentence is put back in the box (Esc), when 「停」 stops it while talking, and when nothing is heard", async () => {
  const esc = boxWith({ more: { hearing: { hear: async () => ({ text: "打开微信", seconds: 1 }), dispose() {} } } });
  try {
    esc.box.silence("r6", 100, "打开微信");
    esc.box.silence("r6", 200, "打开微信");
    await until(() => esc.asked.length === 1, "prejudged");
    esc.shell.push({ id: "r6", audio: "AAAA", fill: true });
    await until(() => esc.asked[0].signal.aborted, "cancelled on Esc");
    await until(() => esc.shell.statuses.some((s) => s.id === "r6" && s.phase === "filled"), "filled");
    assert.equal(esc.asked.length, 1);
    assert.ok(esc.logs.some((m) => m.includes("prejudged answers dropped (put back in the box)")));
  } finally {
    esc.box.stop();
  }
  const stop = boxWith({ more: { talkGate: async (piece) => (/停/.test(piece) ? "stop" : "hold") } });
  try {
    stop.box.silence("v", 100, "先停");
    stop.box.silence("v", 200, "先停");
    await until(() => stop.asked.length === 1, "prejudged");
    stop.shell.push({ id: "v", partial: true, said: true, text: "先停" });
    stop.shell.push({ id: "v", partial: true, said: true, text: "先停" });
    await until(() => stop.shell.statuses.some((s) => s.id === "v" && s.phase === "dropped"), "stopped by voice");
    assert.equal(stop.asked[0].signal.aborted, true, "cancelled when 「停」 stopped it");
    assert.ok(stop.logs.some((m) => m.includes("prejudged answers dropped (said stop)")));
  } finally {
    stop.box.stop();
  }
  const none = boxWith({ more: { heldWords: async () => "。" } });
  try {
    none.box.silence("h0", 100, "嗯");
    none.box.silence("h0", 200, "嗯");
    await until(() => none.asked.length === 1, "prejudged");
    none.shell.push({ id: "h0", audio: "AAAA", held: true });
    await until(() => none.shell.statuses.some((s) => s.id === "h0" && s.phase === "failed"), "heard nothing");
    await until(() => none.asked[0].signal.aborted, "cancelled when nothing was heard");
    assert.equal(none.asked.length, 1);
  } finally {
    none.box.stop();
  }
});

test("held down (hold to talk): quiet while holding prejudges with the sentence's id; the streamed whole sentence, the same words, uses it", async () => {
  const { shell, asked, logs, box } = boxWith({ more: { heldWords: async () => "打开计算器。" } });
  try {
    box.silence("h1", 100, "打开计算器");
    box.silence("h1", PREJUDGE_QUIET_MS + 10, "打开计算器");
    await until(() => asked.length === 1, "prejudged");
    shell.push({ id: "h1", audio: "AAAA", held: true });
    await until(() => shell.statuses.some((s) => s.id === "h1" && s.phase === "started"), "started");
    assert.equal(asked.length, 1);
    assert.equal(asked[0].signal.aborted, false);
    assert.ok(logs.some((m) => m.includes("prejudged answers used")));
  } finally {
    box.stop();
  }
});

test("prejudge off (prejudgeOn false) or a dropped piece: nothing is asked ahead; the whole sentence asks once", async () => {
  const { shell, asked, box } = boxWith({ more: { prejudgeOn: () => false } });
  try {
    box.silence("t.4", 100, "打开备忘录");
    box.silence("t.4", 200, "打开备忘录");
    await tick(20);
    assert.equal(asked.length, 0);
    shell.push({ id: "t.4", text: "打开备忘录", said: true, talk: true });
    await until(() => asked.length === 1, "asked with the whole sentence");
  } finally {
    box.stop();
  }
  const other = boxWith();
  try {
    other.box.silence("t.5", 100, "打开备忘录");
    other.box.silence("t.5", 200, "打开备忘录");
    await until(() => other.asked.length === 1, "prejudged");
    other.shell.push({ id: "t.5", partial: true, drop: true });
    await until(() => other.asked[0].signal.aborted, "cancelled with the dropped recording");
  } finally {
    other.box.stop();
  }
});

test("merged call: a judgment missing from the answer is asked alone (follow; take-back and add-on while one runs); no answer at all asks nothing more (follow by words, keep going)", async () => {
  let clock = 1_000_000;
  // 上一件刚做完，合并调用问了 follow，回答里没有 → 单问 judge，判成接着做
  const { shell, dsh, asked, separate, box } = boxWith({ answer: () => ({ kind: ONE }), judge: () => ({ follow: true, by: "dm", p: 0.9 }), drops: ["别弄了"], more: { now: () => clock } });
  try {
    shell.push({ id: "a", text: "打开备忘录", said: true, talk: true });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    assert.equal(asked.length, 1);
    assert.equal(separate.drop, 1, "nothing ran: the take-back question went alone");
    dsh.finish("a");
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "done"), "a done");
    clock += 30_000;
    shell.push({ id: "b", text: "再加一行", said: true, talk: true });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "started"), "b started");
    assert.deepEqual(asked[1].parts, ["follow"]);
    assert.equal(separate.judge, 1, "follow missing → asked alone");
    assert.equal(shell.statuses.find((s) => s.id === "b" && s.phase === "started").follow, true);
    assert.equal(separate.kind, 0, "the kind came back in the merged answer");
    // b 在做时说「别弄了」：合并调用问了撤回和补充，回答里都没有 → 撤回单问，判成撤回就停下 b
    const before = separate.drop;
    shell.push({ id: "c", text: "别弄了", said: true, talk: true });
    await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "dropped"), "c stopped what ran");
    assert.deepEqual(asked[2].parts, ["addOn", "drop", "kind"], "kind: false — asked apart while one runs");
    assert.equal(separate.drop, before + 1, "drop missing → asked alone");
  } finally {
    box.stop();
  }
  clock = 2_000_000;
  const none = boxWith({ answer: () => null, more: { now: () => clock } });
  try {
    none.shell.push({ id: "a", text: "打开备忘录", said: true, talk: true });
    await until(() => none.shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    none.dsh.finish("a");
    await until(() => none.shell.statuses.some((s) => s.id === "a" && s.phase === "done"), "a done");
    clock += 30_000;
    none.shell.push({ id: "b", text: "再加一行", said: true, talk: true });
    await until(() => none.shell.statuses.some((s) => s.id === "b" && s.phase === "started"), "b started");
    assert.deepEqual(none.separate, { kind: 0, drop: 2, addOn: 0, judge: 0 }, "no answer: nothing asked again (the take-back went alone anyway)");
    // 按词判：「再…」接着上一件
    assert.equal(none.shell.statuses.find((s) => s.id === "b" && s.phase === "started").follow, true);
  } finally {
    none.box.stop();
  }
});

test("merged call while one runs: take-back, add-on and the whole-sentence questions in one call — 另一件 goes on as a new one without asking again; a take-back stops it", async () => {
  const answer = (text) => (text === "今天几号"
    ? { kind: { early: false, choice: "要读回", place: null, fast: null }, drop: false, addOn: "other" }
    : text === "停"
      ? { kind: ONE, drop: true, addOn: "fix" }
      : { kind: ONE, drop: false });
  const { shell, dsh, asked, separate, box } = boxWith({ answer });
  try {
    shell.push({ id: "a", text: "打开备忘录写周五开会", said: true, talk: true });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    shell.push({ id: "b", text: "今天几号", said: true, talk: true });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "started"), "b started as its own");
    assert.deepEqual(asked.find((a) => a.text === "今天几号").parts, ["addOn", "drop", "kind"]);
    assert.equal(asked.filter((a) => a.text === "今天几号").length, 1, "one call for the add-on and the take-back");
    // 有一件在做：哪类事那次不并进来（并进来会把正在做的那件算进这句）；判成另一件、要新开时才单问
    assert.deepEqual(separate, { kind: 1, drop: 1, addOn: 0, judge: 0 }, "the first sentence's take-back went alone (nothing ran then); the kind asked alone once 今天几号 went on as a new one");
    assert.equal(separate.kind, 1);
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/create").length, 2);
    shell.push({ id: "c", text: "停", said: true, talk: true });
    await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "dropped"), "c stopped what ran");
    assert.equal(asked.filter((a) => a.text === "停").length, 1);
  } finally {
    box.stop();
  }
});

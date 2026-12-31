// dsh-qiao-desktop: the quick box's dsh half (lib/quick.js, lib/hear.js, lib/hear-worker.mjs).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/quick.test.mjs
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { createQuick: quickAlone, waitTurn, endStatus, assistantText, PROJECT_TITLE, goesOn, boxAnswers, questionView, approvalAsk, commandShown, notWorkNote, tookBackNote, RESUME_SAID_NOTE } = await import(join(PLUGIN, "lib/quick.js"));

// 合并调用那一遍（quick-merged.test.mjs）：quick-merged-gate.mjs 把分开问的 gate 拼成 sentenceGate
const { quickFor } = await import("./quick-merged-gate.mjs");
const createQuick = quickFor(quickAlone);
const { createFollowJudge, followByWords, followQuestion, RELATE_MS, FALLBACK_MS } = await import(join(PLUGIN, "lib/follow.js"));
const { createHearing, HearPreparing, HearOff, localModelsOn } = await import(join(PLUGIN, "lib/hear.js"));
const { withNames } = await import(join(PLUGIN, "lib/names.js"));
const { samplesOf } = await import(join(PLUGIN, "lib/hear-worker.mjs"));
const { isQuickDir, directTools, quickAllow, quickSkillGate, QUICK_TOOLS } = await import(join(PLUGIN, "lib/quick-tools.js"));
const { createListening, earlyMessage, finalMessage, gateListening, progressMessage, listenText } = await import(join(PLUGIN, "lib/listen.js"));

const ev = (type, data, seq = 0) => ({ type, seq, data });
const mine = (rid) => ev("user/message", { source: { kind: "user", rpcId: rid }, content: [{ type: "text", text: "x" }] });
const said = (text) => ev("assistant/message", { message: { content: [{ type: "reasoning", text: "想" }, { type: "text", text }, { type: "tool-call", name: "desktop" }] } });
const end = (kind, extra = {}) => ev("turn/end", { reason: { kind, ...extra } });

async function* framesOf(list) {
  for (const frame of list) yield frame;
}

test("assistantText keeps only the text parts", () => {
  assert.equal(assistantText(said("好了")), "好了");
  assert.equal(assistantText(ev("user/message", {})), "");
});

test("waitTurn: the turn after the request, from the snapshot or the stream", async () => {
  // An earlier turn's end before the request does not count.
  const snapshot = { type: "snapshot", projections: { values: { title: "开夜览" } }, records: [
    { type: "event", event: said("上一件") }, { type: "event", event: end("completed") }, { type: "event", event: mine("r1") },
  ] };
  const got = await waitTurn(framesOf([snapshot, { event: said("在开") }, { event: said("开好了") }, { event: end("completed") }]), "r1");
  assert.equal(got.ended.data.reason.kind, "completed");
  assert.equal(got.reply, "开好了");
  assert.equal(got.title, "开夜览");
  // Already over in the snapshot.
  const over = await waitTurn(framesOf([{ type: "snapshot", records: [mine("r2"), said("完"), end("completed")].map((event) => ({ type: "event", event })) }]), "r2");
  assert.equal(over.reply, "完");
  // The stream ends first: no end.
  assert.equal((await waitTurn(framesOf([{ event: mine("r3") }]), "r3")).ended, null);
});

test("endStatus says how the turn ended", () => {
  assert.deepEqual(endStatus(end("completed"), "好了", "标题"), { phase: "done", reply: "好了", title: "标题" });
  assert.equal(endStatus(end("cancelled"), "", "").error, "停下了");
  assert.match(endStatus(end("failed", { error: { message: "QUOTA" } }), "", "").error, /QUOTA/);
  assert.equal(endStatus(end("failed"), "", "").error, "没做完，出了点问题");
  assert.ok(endStatus(end("completed"), "字".repeat(3000), "").reply.length <= 2001);
});

/** The shell: hands out queued requests, keeps the statuses. */
function fakeShell(requests) {
  const statuses = [];
  const queue = [...requests];
  let waiters = [];
  const fetchImpl = async (url, init = {}) => {
    assert.equal(init.headers.authorization, "Bearer tok");
    if (url.endsWith("/status")) {
      statuses.push(JSON.parse(init.body));
      return { ok: true, status: 204 };
    }
    if (queue.length > 0) {
      const req = queue.shift();
      return { ok: true, status: 200, json: async () => req };
    }
    // Hold the poll until the test pushes more or the loop stops.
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

/** dsh: records calls; a session's turn ends when the test says so. */
function fakeDsh() {
  const calls = [];
  const turns = new Map(); // requestId → resolve(frames)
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
    async open(_peer, endpoint, args, signal) {
      assert.equal(endpoint, "session/follow");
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

test("quick: new session, steer while it runs, follow-up after, new session later", async () => {
  let clock = 1_000_000;
  const shell = fakeShell([{ id: "a", text: "打开备忘录写周五开会" }]);
  const dsh = fakeDsh();
  const dirs = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/home/q", mkdir: async (d) => dirs.push(d), fetchImpl: shell.fetchImpl, now: () => clock });
  try {
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    assert.deepEqual(dirs, ["/home/q"]);
    assert.deepEqual(dsh.calls.map((c) => c.endpoint), ["session/create", "session/prompt"]);
    assert.equal(dsh.calls[0].cwd, "/home/q");
    assert.deepEqual(dsh.calls[1].content, [{ type: "text", text: "打开备忘录写周五开会" }]);
    assert.equal(dsh.calls[1].mode, "queue");

    // Said while it works: a steer into the same session, no new session, no second watch.
    shell.push({ id: "b", text: "改成周六" });
    await until(() => shell.statuses.some((s) => s.id === "b"), "b status");
    assert.deepEqual(shell.statuses.find((s) => s.id === "b"), { id: "b", phase: "steered", text: "改成周六", session: "s1" });
    assert.equal(dsh.calls.at(-1).mode, "steer");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/create").length, 1);

    dsh.finish("a", "completed", "写好了：周六开会");
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "done"), "a done");
    assert.equal(shell.statuses.find((s) => s.id === "a" && s.phase === "done").reply, "写好了：周六开会");

    // Soon after: the same session, queued.
    clock += 60_000;
    shell.push({ id: "c", text: "再加一行" });
    await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "started"), "c started");
    assert.equal(dsh.calls.at(-1).sessionId, "s1");
    assert.equal(dsh.calls.at(-1).mode, "queue");
    assert.equal(shell.statuses.find((s) => s.id === "c" && s.phase === "started").follow, true);
    dsh.finish("c", "cancelled", "");
    await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "failed"), "c failed");
    assert.equal(shell.statuses.find((s) => s.id === "c" && s.phase === "failed").error, "停下了");

    // Something else (no word points back at the last one): a new session.
    clock += 30_000;
    shell.push({ id: "d", text: "打开计算器" });
    await until(() => shell.statuses.some((s) => s.id === "d" && s.phase === "started"), "d started");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/create").length, 2);
    assert.equal(shell.statuses.find((s) => s.id === "d" && s.phase === "started").session, "s2");
  } finally {
    box.stop();
  }
});

test("quick: speech goes through hearing first; nothing heard and a model still downloading fail with a sentence", async () => {
  const heard = ["关掉夜览", ""];
  const hearing = {
    calls: [],
    async hear(wav) {
      this.calls.push(wav);
      if (wav === "PREP") throw new HearPreparing("第一次用语音要先下载识别模型（0/240 MB），好了再说；现在可以先打字");
      return { text: heard.shift(), seconds: 1.2, inferenceSeconds: 0.3 };
    },
    dispose() { this.disposed = true; },
  };
  const shell = fakeShell([{ id: "v1", audio: "UklGRg" }, { id: "v2", audio: "UklGRg" }, { id: "v3", audio: "PREP" }]);
  const dsh = fakeDsh();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl });
  try {
    await until(() => shell.statuses.some((s) => s.id === "v3"), "v3");
    const of = (id) => shell.statuses.filter((s) => s.id === id).map((s) => s.phase);
    assert.deepEqual(of("v1"), ["hearing", "heard", "started"]);
    assert.equal(shell.statuses.find((s) => s.id === "v1" && s.phase === "heard").text, "关掉夜览");
    assert.equal(dsh.calls.find((c) => c.endpoint === "session/prompt").content[0].text, "关掉夜览");
    // v2 heard nothing: no prompt for it.
    assert.deepEqual(of("v2"), ["hearing", "failed"]);
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/prompt").length, 1);
    assert.deepEqual(of("v3"), ["hearing", "failed"]);
    assert.match(shell.statuses.find((s) => s.id === "v3" && s.phase === "failed").error, /下载识别模型/);
  } finally {
    box.stop();
  }
  assert.equal(hearing.disposed, true);
});

test("quick: a model still downloading is said while the key is still held, and the box is told when it is there", async () => {
  let readyFn = null;
  const hearing = {
    async hear() { throw new HearPreparing("第一次用语音要先下载识别模型（31/230 MB），下好了会告诉你；现在可以先打字"); },
    onReady(fn) { readyFn = fn; },
    dispose() {},
  };
  const shell = fakeShell([{ id: "p1", partial: true, audio: "UklGRg" }]);
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh: fakeDsh(), hearing, cwd: "/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl });
  try {
    await until(() => shell.statuses.some((s) => s.id === "p1" && s.phase === "preparing"), "preparing while held");
    assert.match(shell.statuses.find((s) => s.phase === "preparing").text, /31\/230 MB/);
    readyFn();
    await until(() => shell.statuses.some((s) => s.phase === "ready"), "ready");
    assert.match(shell.statuses.find((s) => s.phase === "ready").text, /下好了/);
    readyFn();
    await tick();
    assert.equal(shell.statuses.filter((s) => s.phase === "ready").length, 1, "said once");
  } finally {
    box.stop();
  }
});

test("quick: computer use switched off is said while the key is held, and nothing is handed to the model", async () => {
  const hearing = { calls: 0, async hear() { this.calls += 1; return { text: "打开微信", seconds: 1 }; }, dispose() {} };
  const shell = fakeShell([{ id: "c1", partial: true, audio: "UklGRg" }, { id: "c1", partial: true, audio: "UklGRg" }, { id: "c1", audio: "UklGRg" }, { id: "c2", text: "打开计算器" }]);
  const dsh = fakeDsh();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl, cuaOn: () => false });
  try {
    await until(() => shell.statuses.some((s) => s.id === "c2" && s.phase === "failed"), "c2 failed");
    await until(() => shell.statuses.some((s) => s.id === "c1" && s.phase === "failed"), "c1 failed");
    const held = shell.statuses.filter((s) => s.id === "c1" && s.phase === "preparing");
    assert.equal(held.length, 1, "said once while held");
    assert.match(held[0].text, /自动电脑操作/);
    assert.match(shell.statuses.find((s) => s.id === "c2" && s.phase === "failed").error, /扩展 → 插件/);
    assert.equal(hearing.calls, 0, "nothing transcribed");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/create" || c.endpoint === "session/prompt").length, 0);
  } finally {
    box.stop();
  }
});

test("quick: a sentence cut from hands-free listening with no words in it (a cough) is only dropped, no 没听清", async () => {
  const heard = ["关掉夜览", "。", ""];
  const hearing = { async hear() { return { text: heard.shift(), seconds: 1.2, inferenceSeconds: 0.3 }; }, dispose() {} };
  const shell = fakeShell([{ id: "v1", audio: "UklGRg", talk: true }, { id: "t2", audio: "UklGRg", talk: true }, { id: "v3", audio: "UklGRg" }]);
  const dsh = fakeDsh();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl });
  try {
    await until(() => shell.statuses.some((s) => s.id === "v3" && s.phase === "failed"), "v3");
    const of = (id) => shell.statuses.filter((s) => s.id === id);
    assert.deepEqual(of("v1").map((s) => s.phase), ["hearing", "heard", "started"]);
    assert.deepEqual(of("t2").map((s) => s.phase), ["hearing", "dropped"]);
    assert.equal(of("t2")[1].text ?? "", "", "no words with it: the box shows nothing for it");
    assert.equal(of("t2")[1].error, undefined);
    // Let go by the user (not cut by the box): as ever.
    assert.equal(of("v3").at(-1).error, "没听清，再说一次");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/prompt").length, 1);
  } finally {
    box.stop();
  }
});

test("quick: a failed dsh call is reported, the next request still goes", async () => {
  const shell = fakeShell([{ id: "e1", text: "一" }, { id: "e2", text: "二" }]);
  const dsh = fakeDsh();
  let fail = true;
  const call = dsh.call;
  dsh.call = async (...args) => {
    if (fail && args[1] === "session/create") {
      fail = false;
      throw new Error("no workspace");
    }
    return call(...args);
  };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl });
  try {
    await until(() => shell.statuses.some((s) => s.id === "e2" && s.phase === "started"), "e2 started");
    assert.match(shell.statuses.find((s) => s.id === "e1").error, /没交给 Qiao：no workspace/);
  } finally {
    box.stop();
  }
});

function wav(samples, rate = 16000) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write("RIFF", 0, "ascii"); out.writeUInt32LE(36 + samples.length * 2, 4); out.write("WAVEfmt ", 8, "ascii");
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write("data", 36, "ascii");
  out.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((s, i) => out.writeInt16LE(s, 44 + i * 2));
  return out;
}

test("samplesOf reads the page's WAV and refuses anything else", () => {
  const got = samplesOf(wav([0, 16384, -32768, 32767]));
  assert.deepEqual([...got].map((x) => Math.round(x * 1000) / 1000), [0, 0.5, -1, 1]);
  assert.throws(() => samplesOf(wav([1, 2, 3], 44100)), /16 kHz/);
  assert.throws(() => samplesOf(Buffer.from("not a wav file at all, not at all, no no no")), /格式/);
});

test("hearing: starts the model download once and says how far it is; then runs the worker", async () => {
  let ready = false;
  let ensures = 0;
  let release;
  const forks = [];
  const hearing = createHearing({
    env: { QIAO_LOCAL_ASR: "1" },
    locate: () => ({ ok: true, sherpaEntry: "/rt/sherpa.js", assets: { models: { int8: { name: "m.onnx" } }, tokens: { name: "t.txt" }, vad: { name: "v.onnx" } } }),
    status: async () => ({ ready, missingBytes: 240 * 1024 * 1024 }),
    ensure: (_assets, { onProgress }) => {
      ensures += 1;
      onProgress({ kind: "model", done: 12 * 1024 * 1024 });
      return new Promise((resolve) => { release = resolve; });
    },
    forkImpl: () => {
      const proc = new EventEmitter();
      proc.sent = [];
      proc.kill = () => {};
      proc.send = (msg) => {
        proc.sent.push(msg);
        if (msg.type === "init") setImmediate(() => proc.emit("message", { type: "ready" }));
        if (msg.type === "hear") setImmediate(() => proc.emit("message", { type: "heard", id: msg.id, text: " 打开微信 ", seconds: 1, inferenceSeconds: 0.2 }));
      };
      forks.push(proc);
      return proc;
    },
  });
  await assert.rejects(hearing.hear("AAAA"), (error) => error instanceof HearPreparing && /12\/240 MB/.test(error.message));
  await assert.rejects(hearing.hear("AAAA"), HearPreparing);
  assert.equal(ensures, 1);
  let readyCalls = 0;
  hearing.onReady(() => { readyCalls += 1; });
  release();
  ready = true;
  await tick();
  assert.equal(readyCalls, 1, "told once when the download is done");
  const got = await hearing.hear("AAAA");
  assert.equal(got.text, "打开微信");
  assert.equal(forks.length, 1);
  assert.equal(forks[0].sent[0].type, "init");
  assert.match(forks[0].sent[0].model, /sensevoice-onnx\/m\.onnx$/);
  await hearing.hear("BBBB");
  assert.equal(forks.length, 1, "the worker is kept between recordings");
  hearing.dispose();
});

test("hearing: the local model is on by default; QIAO_LOCAL_ASR=0 — none there: HearOff, nothing downloaded; one there already: used", async () => {
  assert.equal(localModelsOn({}), true);
  assert.equal(localModelsOn({ QIAO_LOCAL_ASR: "0" }), false);
  let ready = false;
  let ensures = 0;
  const hearing = createHearing({
    env: { QIAO_LOCAL_ASR: "0" },
    locate: () => ({ ok: true, sherpaEntry: "/rt/sherpa.js", assets: { models: { int8: { name: "m.onnx" } }, tokens: { name: "t.txt" }, vad: { name: "v.onnx" } } }),
    status: async () => ({ ready, missingBytes: 240 * 1024 * 1024 }),
    ensure: async () => { ensures += 1; },
    forkImpl: () => {
      const proc = new EventEmitter();
      proc.kill = () => {};
      proc.send = (msg) => {
        if (msg.type === "init") setImmediate(() => proc.emit("message", { type: "ready" }));
        if (msg.type === "hear") setImmediate(() => proc.emit("message", { type: "heard", id: msg.id, text: "打开微信", seconds: 1, inferenceSeconds: 0.2 }));
      };
      return proc;
    },
  });
  assert.equal(await hearing.usable(), false);
  await assert.rejects(hearing.hear("AAAA"), HearOff);
  assert.equal(ensures, 0, "nothing downloaded");
  ready = true;
  assert.equal(await hearing.usable(), true);
  assert.equal((await hearing.hear("AAAA")).text, "打开微信");
  hearing.dispose();
  const none = createHearing({ env: { QIAO_LOCAL_ASR: "0" }, locate: () => ({ ok: false, reason: "没有" }) });
  assert.equal(await none.usable(), false);
  await assert.rejects(none.hear("AAAA"), HearOff);
});

test("hearing: no runtime → a plain sentence", async () => {
  const hearing = createHearing({ locate: () => ({ ok: false, reason: "这个版本的 dsh 运行时没有 SenseVoice 语音识别包" }) });
  await assert.rejects(hearing.hear("AAAA"), /用不了本地语音识别：这个版本/);
});

test("quick: stopping (hot reload) answers the requests still in hand, so the box does not spin forever", async () => {
  const hearing = { hear: () => new Promise(() => {}), dispose() {} };
  const shell = fakeShell([{ id: "h1", audio: "UklGRg" }]);
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh: fakeDsh(), hearing, cwd: "/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl });
  await until(() => shell.statuses.some((s) => s.id === "h1" && s.phase === "hearing"), "hearing");
  box.stop();
  await until(() => shell.statuses.some((s) => s.id === "h1" && s.phase === "failed"), "failed after stop");
  assert.match(shell.statuses.find((s) => s.id === "h1" && s.phase === "failed").error, /重新加载/);
});

test("follow: the decision model decides, words when it cannot, always new after RELATE_MS", async () => {
  const asked = [];
  const decide = async (state, questions) => {
    asked.push({ state, questions });
    return { answers: { follow: { noul: state.new_request.includes("Safari") ? 0.97 : 0.04 } } };
  };
  const judge = createFollowJudge({ decide, yesOf: (a) => a?.noul });
  const base = { asks: ["打开我的博客，看第一篇文章底部的一言"], reply: "一言是：……", endedAt: 1_000, now: 1_000 + 120_000 };
  assert.deepEqual(await judge({ ...base, text: "重新在 Safari 中实现一遍" }), { follow: true, by: "dm", p: 0.97 });
  assert.deepEqual(await judge({ ...base, text: "打开微信给妈妈发晚上回家吃饭" }), { follow: false, by: "dm", p: 0.04 });
  assert.equal(asked[0].state.minutes_since_previous, 2);
  assert.deepEqual(asked[0].state.previous_requests, base.asks);
  assert.equal(asked[0].questions.follow.type, "noul");
  // Too long ago: not even asked.
  assert.deepEqual(await judge({ ...base, now: base.endedAt + RELATE_MS, text: "再来一遍" }), { follow: false, by: "time" });
  assert.equal(asked.length, 2);

  // No decision model (no key, timed out): words, and only soon after.
  const words = createFollowJudge({ decide: async () => null, yesOf: () => undefined });
  assert.equal((await words({ ...base, text: "重新在 Safari 中实现一遍" })).follow, true);
  assert.equal((await words({ ...base, text: "打开计算器算一下 23 乘 17" })).follow, false);
  assert.equal((await words({ ...base, now: base.endedAt + FALLBACK_MS, text: "再来一遍" })).follow, false);
  assert.equal((await words({ ...base, text: "发吧" })).by, "words");
});

test("follow: words that point back, and the question stays small", () => {
  for (const t of ["把它关掉", "重新在 Safari 中实现一遍", "再发一遍", "换成英文", "撤回", "好", "继续"]) assert.equal(followByWords(t), true, t);
  for (const t of ["打开微信给文件传输助手发你好", "帮我查一下明天北京的天气", "打开计算器", ""]) assert.equal(followByWords(t), false, t);
  const q = followQuestion({ asks: ["a", "b", "c", "d"], reply: "x".repeat(2000), text: "y".repeat(2000), minutes: 1.6 });
  assert.deepEqual(q.state.previous_requests, ["b", "c", "d"]);
  assert.ok(q.state.previous_result.length <= 401 && q.state.new_request.length <= 601);
  assert.equal(q.state.minutes_since_previous, 2);
});

test("quick: sessions go into the built-in project; a renamed one keeps its name, a deleted one is not made again", async () => {
  const files = new Map();
  const io = { projectFile: "/home/quick-project.json", readText: async (f) => { if (!files.has(f)) throw new Error("ENOENT"); return files.get(f); }, writeText: async (f, t) => { files.set(f, t); } };
  let deleted = false;
  const dsh = fakeDsh();
  const call = dsh.call;
  dsh.call = async (peer, endpoint, args) => {
    if (endpoint === "workspace/create") { dsh.calls.push({ endpoint, ...args.request }); return { workspace: { workspaceId: "w1", title: "quick", path: args.request.path } }; }
    if (endpoint === "session/create" && args.request.workspaceId && deleted) { dsh.calls.push({ endpoint, ...args.request }); throw Object.assign(new Error("gone"), { code: "remote/failed", dsh: "workspace/not-found" }); }
    return call(peer, endpoint, args);
  };
  const run = async (id, text) => {
    const shell = fakeShell([{ id, text }]);
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/home/quick", mkdir: async () => {}, ...io, fetchImpl: shell.fetchImpl });
    try {
      await until(() => shell.statuses.some((s) => s.id === id && s.phase === "started"), `${id} started`);
    } finally {
      box.stop();
    }
  };
  await run("p1", "打开备忘录");
  assert.deepEqual(dsh.calls.slice(0, 3).map((c) => c.endpoint), ["workspace/create", "workspace/rename", "session/create"]);
  assert.equal(dsh.calls[0].path, "/home/quick");
  assert.equal(dsh.calls[1].title, PROJECT_TITLE);
  assert.equal(dsh.calls[2].workspaceId, "w1");
  assert.equal(dsh.calls[2].cwd, undefined);
  assert.deepEqual(JSON.parse(files.get(io.projectFile)), { workspaceId: "w1" });

  // Next time (another plugin life): straight into the project, no registering, no renaming.
  dsh.calls.length = 0;
  await run("p2", "打开计算器");
  assert.deepEqual(dsh.calls.filter((c) => c.endpoint !== "session/prompt").map((c) => [c.endpoint, c.workspaceId]), [["session/create", "w1"]]);

  // The user deleted the project: this session goes into the folder, and the project is not made again.
  deleted = true;
  dsh.calls.length = 0;
  await run("p3", "打开日历");
  assert.deepEqual(dsh.calls.filter((c) => c.endpoint !== "session/prompt").map((c) => [c.endpoint, c.workspaceId ?? c.cwd]), [["session/create", "w1"], ["session/create", "/home/quick"]]);
  assert.deepEqual(JSON.parse(files.get(io.projectFile)), { off: true });
  dsh.calls.length = 0;
  await run("p4", "打开天气");
  assert.deepEqual(dsh.calls.filter((c) => c.endpoint !== "session/prompt").map((c) => [c.endpoint, c.workspaceId ?? c.cwd]), [["session/create", "/home/quick"]]);
});

test("quick: a follow-up whose session the user deleted goes into a new session", async () => {
  let clock = 1_000_000;
  const shell = fakeShell([{ id: "a", text: "打开备忘录写周五开会" }]);
  const dsh = fakeDsh();
  const call = dsh.call;
  dsh.call = async (peer, endpoint, args) => {
    if (endpoint === "session/prompt" && args.request.sessionId === "s1" && args.request.requestId === "b") { dsh.calls.push({ endpoint, ...args.request }); throw Object.assign(new Error("gone"), { code: "remote/failed", dsh: "session/not-found" }); }
    return call(peer, endpoint, args);
  };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/home/q", mkdir: async () => {}, judge: async () => ({ follow: true, by: "dm", p: 0.9 }), fetchImpl: shell.fetchImpl, now: () => clock });
  try {
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    dsh.finish("a");
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "done"), "a done");
    clock += 60_000;
    shell.push({ id: "b", text: "再加一行" });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "started"), "b started");
    const started = shell.statuses.find((s) => s.id === "b" && s.phase === "started");
    assert.equal(started.session, "s2");
    assert.equal(started.follow, undefined);
    assert.deepEqual(dsh.calls.filter((c) => c.endpoint === "session/prompt" && c.requestId === "b").map((c) => c.sessionId), ["s1", "s2"]);
  } finally {
    box.stop();
  }
});

test("quick: only speech guesses — typing sends nothing until Enter; while still talking, what was heard so far opens the app — once, not after the sentence arrived", async () => {
  const said = { P1: "打开微", P2: "打开微信给", P3: "打开微信给张三", P4: "打开飞书" };
  const hearing = { calls: [], async hear(wav) { this.calls.push(wav); if (wav === "PREP") throw new Error("downloading"); return { text: said[wav] ?? "打开微信给张三发明天开会" }; }, dispose() {} };
  const asked = [];
  const how = [];
  let answer = (text) => (text.includes("微信") ? "com.tencent.xinWeChat" : null);
  const preopen = async (text, { still, key, already }) => {
    asked.push(text);
    how.push(`${key} ${already ?? "-"}`);
    const app = await answer(text); // like lib/preopen.js: still() is checked when the answer is back
    return app && still() ? app : null;
  };
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/home/q", mkdir: async () => {}, preopen: firstOnly(preopen), log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "v", audio: "P1", partial: true });
    await until(() => asked.length === 1, "first guess");
    assert.deepEqual(asked, ["打开微"]);
    shell.push({ id: "v", audio: "P2", partial: true });
    await until(() => logs.some((m) => m.includes("while still talking")), "opened");
    assert.deepEqual(asked, ["打开微", "打开微信给"]);
    assert.deepEqual(how, ["v -", "v -"], "each piece is asked under its own request id");
    // Opened once for this sentence: later pieces are heard (shown in the box) but not asked again.
    shell.push({ id: "v", audio: "P3", partial: true });
    await until(() => shell.statuses.some((s) => s.id === "v" && s.phase === "partial" && s.text === "打开微信给张三"), "P3 shown");
    assert.deepEqual(asked, ["打开微", "打开微信给"]);
    assert.deepEqual(shell.statuses.filter((s) => s.id === "v").map((s) => `${s.phase} ${s.text}`), ["partial 打开微", "partial 打开微信给", "partial 打开微信给张三"]);
    shell.push({ id: "x", text: "打开备忘录" });
    await until(() => shell.statuses.some((s) => s.id === "x" && s.phase === "started"), "x started");
    // Partials never became requests: only x made a session.
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/create").length, 1);

    // 上一件（x）做完了，才再猜（还在做时说的是插话，不提前开）。
    dsh.finish("x");
    await until(() => shell.statuses.some((s) => s.id === "x" && s.phase === "done"), "x done");

    // A guess still out when the whole sentence arrives does not open anything.
    let release;
    answer = (text) => new Promise((resolve) => { release = () => resolve(text.includes("飞书") ? "com.bytedance.lark" : null); });
    shell.push({ id: "w", audio: "P4", partial: true });
    await until(() => typeof release === "function", "guess asked");
    shell.push({ id: "w", text: "打开飞书给王总发周报" });
    await until(() => shell.statuses.some((s) => s.id === "w" && (s.phase === "started" || s.phase === "steered")), "w sent");
    release();
    await tick(20);
    assert.ok(!logs.some((m) => m.includes("com.bytedance.lark")), "a guess that came back after the sentence opened an app");

    // Cannot hear yet (model downloading): no guess, no error. w 先做完（还在做时 z 是插话，根本不转字，12-18 复审）。
    dsh.finish("w");
    await until(() => shell.statuses.some((s) => s.id === "w" && s.phase === "done"), "w done");
    const before = asked.length;
    shell.push({ id: "z", audio: "PREP", partial: true });
    await until(() => hearing.calls.includes("PREP"), "the piece was heard");
    shell.push({ id: "y", text: "打开计算器" });
    await until(() => shell.statuses.some((s) => s.id === "y" && s.phase === "started"), "y sent");
    assert.equal(asked.length, before);
    assert.ok(!shell.statuses.some((s) => s.id === "z"), "a piece that could not be heard got a status");
  } finally {
    box.stop();
  }
});

test("quick: what was heard so far goes back to the box as the user talks — also for a steer and with early opening off; the same words are not sent twice; nothing after the whole sentence", async () => {
  const said = { A1: "打开备忘", A2: "打开备忘", A3: "打开备忘录写", S1: "改成周六" };
  let hold;
  const hearing = { calls: [], async hear(wav) { this.calls.push(wav); if (wav === "LATE") await new Promise((r) => { hold = r; }); return { text: said[wav] ?? "迟到的字" }; }, dispose() {} };
  const asked = [];
  const preopen = async (text) => { asked.push(text); return null; };
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, preopen: firstOnly(preopen), guessOn: () => false, log: () => {}, fetchImpl: shell.fetchImpl });
  const shown = (id) => shell.statuses.filter((s) => s.id === id && s.phase === "partial").map((s) => s.text);
  try {
    for (const a of ["A1", "A2", "A3"]) {
      shell.push({ id: "a", audio: a, partial: true });
      await until(() => hearing.calls.includes(a), a);
    }
    await until(() => shown("a").length === 2, "a shown");
    assert.deepEqual(shown("a"), ["打开备忘", "打开备忘录写"]);
    assert.deepEqual(asked, [], "early opening is off: shown, not guessed");
    shell.push({ id: "a", text: "打开备忘录写周五开会" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    // While a runs, the next sentence is a steer: still shown as it is said.
    shell.push({ id: "b", audio: "S1", partial: true });
    await until(() => shown("b").length === 1, "steer shown");
    assert.deepEqual(shown("b"), ["改成周六"]);
    // A piece still being heard when the whole sentence arrives shows nothing.
    shell.push({ id: "c", audio: "LATE", partial: true });
    await until(() => typeof hold === "function", "late piece heard");
    shell.push({ id: "c", text: "改成周日" });
    await until(() => shell.statuses.some((s) => s.id === "c" && (s.phase === "steered" || s.phase === "started")), "c sent");
    hold();
    await tick(20);
    assert.deepEqual(shown("c"), []);
  } finally {
    box.stop();
  }
});

test("quick: the words heard stop changing for 1.6 s of recording — the box hears it is over, once; punctuation alone is no change; nothing for no words or for words typed into the input", async () => {
  // Pieces every 0.45 s of recording; music under it all (the words are all that count).
  const said = { A: ["打开", 0.6], B: ["打开微信", 1.05], C: ["打开微信。", 1.5], D: ["打开微信", 1.95], E: ["打开微信", 2.4], F: ["打开微信", 2.8], G: ["打开微信", 3.25], N1: ["", 0.6], N2: ["", 3] };
  const hearing = { calls: [], async hear(wav) { this.calls.push(wav); const [text, seconds] = said[wav]; return { text, seconds }; }, dispose() {} };
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, guessOn: () => false, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  const over = (id) => shell.statuses.filter((s) => s.id === id && s.phase === "over");
  const speak = async (id, wav) => { shell.push({ id, audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); await tick(10); };
  try {
    for (const wav of ["A", "B", "C", "D", "E"]) await speak("v", wav);
    assert.equal(over("v").length, 0, "1.35 s since 「打开微信」 first came (1.05 s): not yet");
    await speak("v", "F");
    assert.equal(over("v").length, 1, "1.75 s of the same words: over");
    assert.ok(logs.some((m) => /quick: v: words unchanged for 1\.\d s/.test(m)));
    await speak("v", "G");
    assert.equal(over("v").length, 1, "told once");
    // No words at all (music only): nothing is over.
    for (const wav of ["N1", "N2"]) await speak("n", wav);
    assert.equal(over("n").length, 0);
    // Words said into the input (an input method's voice typing): the input's own, not this.
    shell.push({ id: "w", text: "打开微信", partial: true });
    shell.push({ id: "w", text: "打开微信", partial: true });
    await tick(30);
    assert.equal(over("w").length, 0);
  } finally {
    box.stop();
  }
});

test("quick: words that flicker between versions already seen, or differ only in width and case, are unchanged; a new character — one that stays, one said after a pause, words said slowly — is a change", async () => {
  const said = {
    // The last character comes and goes (B, C, B, C…): the first 「给」 is new, after it nothing is.
    A: ["打开微信", 1.0], B: ["打开微信给", 1.45], C: ["打开微信", 1.9], D: ["打开微信给", 2.35], E: ["打开微信", 2.8], F: ["打开微信给", 3.1],
    // Full width and case: the same.
    W1: ["打开ＣＨＲＯＭＥ", 1.0], W2: ["打开chrome", 1.9], W3: ["打开Chrome。", 2.7],
    // One more character that stays: counted from it.
    M1: ["打开微信", 1.0], M2: ["打开微信", 1.9], M3: ["打开微信给", 2.35], M4: ["打开微信给", 2.8], M5: ["打开微信给", 4.0],
    // 「打开微信」, 「给」 a second later, then half a second: not over.
    P1: ["打开微信", 1.0], P2: ["打开微信", 1.45], P3: ["打开微信", 1.9], P4: ["打开微信给", 2.0], P5: ["打开微信给", 2.5],
    // Read one character at a time, 1.5 s apart (a piece every 0.45 s): never over.
    S1: ["打", 0.6], S2: ["打", 1.05], S3: ["打", 1.5], S4: ["打", 1.95], S5: ["打开", 2.1], S6: ["打开", 2.55], S7: ["打开", 3.0], S8: ["打开", 3.45], S9: ["打开微", 3.6], S10: ["打开微", 4.05], S11: ["打开微", 4.5], S12: ["打开微", 4.95], S13: ["打开微信", 5.1],
  };
  const hearing = { calls: [], async hear(wav) { this.calls.push(wav); const [text, seconds] = said[wav]; return { text, seconds }; }, dispose() {} };
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, guessOn: () => false, log: () => {}, fetchImpl: shell.fetchImpl });
  const over = (id) => shell.statuses.filter((s) => s.id === id && s.phase === "over");
  const speak = async (id, wav) => { shell.push({ id, audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); await tick(10); };
  try {
    for (const wav of ["A", "B", "C", "D", "E"]) await speak("f", wav);
    assert.equal(over("f").length, 0, "1.35 s since the first 「给」: not yet");
    await speak("f", "F");
    assert.equal(over("f").length, 1, "1.65 s with nothing new, the flicker aside");
    for (const wav of ["W1", "W2", "W3"]) await speak("w", wav);
    assert.equal(over("w").length, 1);
    for (const wav of ["M1", "M2", "M3", "M4"]) await speak("m", wav);
    assert.equal(over("m").length, 0, "「给」 came at 2.35 s: counted from there");
    await speak("m", "M5");
    assert.equal(over("m").length, 1, "1.65 s after 「给」");
    for (const wav of ["P1", "P2", "P3", "P4", "P5"]) await speak("p", wav);
    assert.equal(over("p").length, 0, "「给」 after a second's pause is said on");
    for (let i = 1; i <= 13; i++) await speak("s", `S${i}`);
    assert.equal(over("s").length, 0, "slow words are not cut");
  } finally {
    box.stop();
  }
});

test("quick: a piece that comes while one is being heard is kept (only the newest) and heard right after; an unanswered guess is asked again; the heard sentence is judged at once; nothing opens early while the last quick task runs", async () => {
  const said = { P1: "嗯", P2: "开", P3: "开微信", R1: "打开微信", R2: "打开微信", A: "微信", F: "开微信。", S: "用微信发" };
  const holds = [];
  const hearing = {
    calls: [],
    async hear(wav) {
      this.calls.push(wav);
      if (wav === "P1") await new Promise((resolve) => holds.push(resolve)); // 第一次要加载模型：转得慢
      return { text: said[wav] ?? "", seconds: 1.2 };
    },
    dispose() {},
  };
  const asked = [];
  const order = [];
  let reply = () => ({ app: null, answered: true });
  const preopen = async (text, { still, answered }) => {
    asked.push(text);
    order.push(`ask ${text}`);
    const r = reply(text);
    answered?.(r.answered);
    return r.app && still() ? r.app : null;
  };
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/home/q", mkdir: async () => {}, preopen: firstOnly(preopen), log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  try {
    // 转 P1 的时候来了 P2、P3：只留最新的 P3，P1 一转完马上转它（P2 不转）。
    shell.push({ id: "q", audio: "P1", partial: true });
    await until(() => holds.length === 1, "P1 being heard");
    shell.push({ id: "q", audio: "P2", partial: true });
    shell.push({ id: "q", audio: "P3", partial: true });
    await tick(20);
    holds[0]();
    await until(() => asked.includes("开微信"), "P3 heard and asked");
    assert.deepEqual(hearing.calls, ["P1", "P3"]);

    // 决策模型没回：同一句下一段再问，问到了就开。
    reply = (text) => (asked.filter((t) => t === text).length < 2 ? { app: null, answered: false } : { app: "com.tencent.xinWeChat", answered: true });
    shell.push({ id: "r", audio: "R1", partial: true });
    await until(() => logs.some((m) => m.includes("决策模型没回")), "first ask unanswered");
    shell.push({ id: "r", audio: "R2", partial: true });
    await until(() => logs.some((m) => m.includes("while still talking")), "opened on the second ask");
    assert.equal(asked.filter((t) => t === "打开微信").length, 2, "asked again");
    assert.ok(logs.some((m) => /quick: partial 1\.2 s: 4 chars → 开了/.test(m)), "the half sentence logged by length only");
    assert.ok(!logs.some((m) => m.includes("打开微信")), "no words in the log");

    // 说到一半只听到「微信」没开：整句一转成字就判断，在建会话、发消息之前。
    reply = (text) => (text === "开微信。" ? { app: "com.tencent.xinWeChat", answered: true } : { app: null, answered: true });
    const promptsBefore = dsh.calls.filter((c) => c.endpoint === "session/prompt").length;
    const origCall = dsh.call.bind(dsh);
    dsh.call = async (peer, endpoint, args) => { if (endpoint === "session/prompt") order.push("prompt"); return origCall(peer, endpoint, args); };
    shell.push({ id: "f", audio: "A", partial: true });
    await until(() => asked.includes("微信"), "half heard");
    shell.push({ id: "f", audio: "F" });
    await until(() => logs.some((m) => m.includes("right after hearing")), "opened when the sentence was heard");
    await until(() => dsh.calls.filter((c) => c.endpoint === "session/prompt").length > promptsBefore, "sent");
    assert.ok(order.includes("ask 微信"), order.join(" | "));
    assert.ok(order.indexOf("ask 开微信。") >= 0 && order.indexOf("ask 开微信。") < order.indexOf("prompt"), `asked to come forward before the prompt: ${order.join(" | ")}`);

    // 上一件快捷输入还在做（f 这一轮没结束）：插话不提前开，说到一半只转字给输入框显示、不问，整句也不问。
    const before = asked.length;
    const heardBefore = hearing.calls.length;
    shell.push({ id: "g", audio: "S", partial: true });
    shell.push({ id: "g", audio: "S" });
    await until(() => shell.statuses.some((st) => st.id === "g" && st.phase === "steered"), "g steered");
    await tick(20);
    assert.equal(asked.length, before, "asked while the last quick task was running");
    assert.equal(hearing.calls.length, heardBefore + 2, "the piece (shown) and the sentence were heard");
  } finally {
    box.stop();
  }
});

test("quick: the heard sentence is judged once more — the app opened while talking is left alone, a changed mind opens the other one or puts the pointer away, a steer puts it away; a stop drops the queued piece; an unanswered piece is asked again once", async () => {
  const said = { L: "打开微信给", LF: "打开微信给张三说明天开会", N: "打开微信", NF: "打开微信算了不用", C: "打开微信", CF: "不对打开计算器", A: "查一下天气", B: "打开计算器", BF: "打开计算器算一下", K1: "打开钉钉", K2: "打开钉钉", K3: "打开钉钉", H1: "打开日历", H2: "打开日历看" };
  const holds = new Map();
  const hearing = {
    calls: [],
    async hear(wav) {
      this.calls.push(wav);
      if (wav === "A" || wav === "H1") await new Promise((resolve) => holds.set(wav, resolve));
      return { text: said[wav] ?? "", seconds: 1 };
    },
    dispose() {},
  };
  const calls = [];
  const ended = [];
  const appOf = (text) => (/不用/.test(text) ? null : text.includes("计算器") ? "com.apple.calculator" : text.includes("微信") ? "com.tencent.xinWeChat" : null);
  const preopen = async (text, opts) => {
    calls.push(`${opts.key} ${opts.already ?? "-"} ${text}`);
    opts.answered?.(text !== "打开钉钉");
    const app = appOf(text);
    return app && opts.still() ? app : null;
  };
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/home/q", mkdir: async () => {}, preopen: firstOnly(preopen), endOpen: (id) => ended.push(id), log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  const sent = (id) => until(() => shell.statuses.some((st) => st.id === id && (st.phase === "started" || st.phase === "steered")), `${id} sent`);
  const finish = async (id) => {
    dsh.finish(id);
    await until(() => shell.statuses.some((st) => st.id === id && st.phase === "done"), `${id} done`);
  };
  try {
    // 说到一半开了；整句选的还是它：再问一次（带上 already），不再开、不收指针。
    shell.push({ id: "l", audio: "L", partial: true });
    await until(() => logs.some((m) => m.includes("opened com.tencent.xinWeChat while still talking")), "opened while talking");
    shell.push({ id: "l", audio: "LF" });
    await until(() => calls.length === 2, "the sentence judged");
    await sent("l");
    assert.deepEqual(calls, ["l - 打开微信给", "l com.tencent.xinWeChat 打开微信给张三说明天开会"]);
    assert.ok(!logs.some((m) => m.includes("right after hearing")), logs.join(" | "));
    assert.deepEqual(ended, []);
    await finish("l");

    // 整句改了口（不用开了）：说到一半出的指针收起来。
    calls.length = 0;
    shell.push({ id: "n", audio: "N", partial: true });
    await until(() => calls.length === 1, "n guessed");
    shell.push({ id: "n", audio: "NF" });
    await until(() => ended.includes("n"), "n's pointer put away");
    assert.deepEqual(calls, ["n - 打开微信", "n com.tencent.xinWeChat 打开微信算了不用"]);
    await sent("n");
    await finish("n");

    // 改了口要开别的：整句一到就开那个。
    shell.push({ id: "c", audio: "C", partial: true });
    await until(() => logs.filter((m) => m.includes("opened com.tencent.xinWeChat while still talking")).length === 3, "c opened while talking");
    shell.push({ id: "c", audio: "CF" });
    await until(() => logs.some((m) => m.includes("opened com.apple.calculator right after hearing")), "the other app opened");
    await sent("c");
    await finish("c");

    // 说到一半开了，整句到的时候前一句已经在做了：这句是插话，不再判断，指针收起来。
    calls.length = 0;
    shell.push({ id: "a", audio: "A" }); // 转字慢：a 还没开始做
    await until(() => holds.has("A"), "a being heard");
    shell.push({ id: "b", audio: "B", partial: true });
    await until(() => logs.some((m) => m.includes("opened com.apple.calculator while still talking")), "b opened while talking");
    holds.get("A")();
    await sent("a");
    shell.push({ id: "b", audio: "BF" });
    await until(() => shell.statuses.some((st) => st.id === "b" && st.phase === "steered"), "b steered");
    await tick(20);
    assert.ok(ended.includes("b"), `ended: ${ended.join(",")}`);
    assert.ok(!calls.some((c) => c.startsWith("b com.apple.calculator")), calls.join(" | "));

    // 决策模型没回（没 key、超时）：同一句只再问一次，不是每段都问、每段记一行。（a 先做完：还在做时说的是插话，不猜）
    await finish("a");
    calls.length = 0;
    for (const wav of ["K1", "K2", "K3"]) {
      shell.push({ id: "k", audio: wav, partial: true });
      await until(() => hearing.calls.includes(wav), `${wav} heard`);
      await tick(10);
    }
    assert.deepEqual(calls, ["k - 打开钉钉", "k - 打开钉钉"]);
    assert.equal(logs.filter((m) => m.includes("4 chars → 决策模型没回")).length, 2);
    assert.ok(!logs.some((m) => m.includes("打开钉钉")), "no words in the log");

    // 停下（热更新）时排着的那段不再转（hearing 已经 dispose，再转会另起一个识别进程）。
    shell.push({ id: "h", audio: "H1", partial: true });
    await until(() => holds.has("H1"), "H1 being heard");
    shell.push({ id: "h", audio: "H2", partial: true });
    await tick(20);
    box.stop();
    holds.get("H1")();
    await tick(20);
    assert.ok(!hearing.calls.includes("H2"), hearing.calls.join(","));
  } finally {
    box.stop();
  }
});

test("quick: a guess is void once the recording is thrown away, or once the sentence came first", async () => {
  const hearing = { async hear() { return { text: "打开微信给张三" }; }, dispose() {} };
  const releases = [];
  const opened = [];
  const preopen = async (text, { still }) => {
    await new Promise((resolve) => releases.push(resolve));
    if (!still()) return null;
    opened.push(text);
    return "com.tencent.xinWeChat";
  };
  const shell = fakeShell([]);
  const ended = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh: fakeDsh(), hearing, cwd: "/home/q", mkdir: async () => {}, preopen: firstOnly(preopen), endOpen: (id) => ended.push(id), fetchImpl: shell.fetchImpl });
  try {
    // Esc while talking: the drop voids the guess still waiting for its answer, and puts away a pointer already out.
    shell.push({ id: "d", audio: "P", partial: true });
    await until(() => releases.length === 1, "guess asked");
    shell.push({ id: "d", partial: true, drop: true });
    await tick(20);
    releases[0]();
    await tick(20);
    assert.deepEqual(opened, []);
    assert.deepEqual(ended, ["d"]);

    // The sentence was taken before its partial: the late partial is not even heard into a guess.
    shell.push({ id: "s", text: "打开微信" });
    shell.push({ id: "s", audio: "P", partial: true });
    await until(() => shell.statuses.some((st) => st.id === "s" && st.phase === "started"), "s started");
    await tick(30);
    assert.equal(releases.length, 1, "a partial that came after its sentence was guessed");

    // Nothing to guess with (not a Mac, pre-open off): heard to be shown, never guessed.
    let heard = 0;
    const offShell = fakeShell([{ id: "o", audio: "P", partial: true }]);
    const off = createQuick({ api: "http://x/quick/agent", token: "tok", dsh: fakeDsh(), hearing: { async hear() { heard += 1; return { text: "x" }; }, dispose() {} }, cwd: "/home/q", mkdir: async () => {}, preopen: firstOnly(preopen), guessOn: () => false, fetchImpl: offShell.fetchImpl });
    await tick(30);
    off.stop();
    assert.equal(heard, 1);
    assert.deepEqual(offShell.statuses.filter((st) => st.phase !== "voice-on").map((st) => `${st.id} ${st.phase} ${st.text}`), ["o partial x"]);
    assert.equal(releases.length, 1, "guessed with pre-open off");
  } finally {
    box.stop();
  }
});

test("quick: goesOn — what was heard later still begins with the words judged (sentence-end marks aside); changed words do not", () => {
  assert.equal(goesOn("帮我打开微信给小。", "帮我打开微信。"), true);
  assert.equal(goesOn("帮我打开微信。", "帮我打开微信。"), true);
  assert.equal(goesOn("帮我打开飞书给文件传输中。", "帮我打开飞书给文建总。"), false);
  assert.equal(goesOn("随便什么", ""), false);
  assert.equal(goesOn("", "打开微信"), false);
});

test("quick: keepsApp — the words up to the app's name are unchanged (marks and spaces aside), later words may change; a changed name does not count", async () => {
  const { keepsApp } = await import(join(PLUGIN, "lib/preopen.js"));
  const feishu = { id: "com.bytedance.macos.feishu", name: "飞书", names: ["飞书", "Lark", "Feishu"] };
  assert.equal(keepsApp("打开飞书，找到星岑书。", "打开飞书找到云点。", feishu), true, "a comma came in, the tail changed");
  assert.equal(keepsApp("打开 Lark, 找到群", "打开Lark找到", feishu), true, "an English name, spaces and marks aside");
  assert.equal(keepsApp("打开飞速找到云点", "打开飞书找到云点", feishu), false, "the name itself changed");
  assert.equal(keepsApp("帮我打开飞书", "打开飞书", feishu), false, "the words before the name changed");
  assert.equal(keepsApp("打开飞书", "打开微信", feishu), false, "the app is not in what was asked");
});

test("quick: pieces that come while a guess is being asked wait (only the newest); an answer that comes back after the recogniser changed later words still opens the app whose name did not change — at once, not pieces later", async () => {
  const { appIndex, createPreOpener } = await import(join(PLUGIN, "lib/preopen.js"));
  const said = { A: "打开飞书找到云点。", B: "打开飞书，找到星岑书。", C: "打开飞书，找到星岑数字。", X: "打开微信", Y: "打开飞速，不对，打开微信。" };
  const hearing = hearingOf(said);
  const index = appIndex([{ id: "com.bytedance.macos.feishu", name: "飞书", file: "Lark" }, { id: "com.tencent.xinWeChat", name: "微信", file: "WeChat" }]);
  const answers = [];
  const asked = [];
  const decide = (state) => new Promise((resolve) => { asked.push(state.user_message); answers.push(resolve); });
  const answer = (name) => answers.shift()({ answers: { open: { choice: name, confidence: 1 } } });
  const opened = [];
  const preOpener = createPreOpener({ decide, apps: { get: () => index }, open: (id) => opened.push(id) });
  const shell = fakeShell([]);
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh: fakeDsh(), hearing, cwd: "/q", mkdir: async () => {}, preopen: preOpener, log: () => {}, fetchImpl: shell.fetchImpl });
  const speak = async (id, wav) => { shell.push({ id, audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); await tick(10); };
  try {
    await speak("v", "A");
    await until(() => asked.length === 1, "A asked");
    // 问着 A 的时候来了 B、C：不另问，只留最新的 C
    await speak("v", "B");
    await speak("v", "C");
    assert.equal(asked.length, 1, "one ask at a time");
    // A 的答案回来：最新听到的是 C（多了逗号、后面的字改了），「打开飞书」没变 → 照样开
    answer("飞书");
    await until(() => opened.length === 1, "opened on the first answer");
    assert.deepEqual(opened, ["com.bytedance.macos.feishu"]);
    // 排着的 C 接着问：飞书开过了，没有别的候选，不再问
    await tick(20);
    assert.equal(asked.length, 1);

    // 应用名字本身被改了（微信 → 不对，打开微信 前面成了飞速）：问的那句的应用不算数，不开
    hearing.calls.length = 0;
    await speak("w", "X");
    await until(() => asked.length === 2, "X asked");
    await speak("w", "Y");
    answer("微信");
    await until(() => asked.length === 3, "the newest piece asked after the first answer");
    assert.equal(asked[2], said.Y);
    assert.equal(opened.length, 1, "the late answer for 「打开微信」 does not open: the words before the name changed");
    answer("微信");
    await until(() => opened.length === 2, "the newest piece opens");
  } finally {
    box.stop();
  }
});

test("quick: a guess whose answer comes back after the user said more still opens; the box goes along to both judgments; the mic delay is logged; the turn's end, a failed hand-over and an empty hearing put the pointer away, and a late answer then opens nothing", async () => {
  const said = { P1: "帮我打开微信。", P2: "帮我打开微信给小。", F: "帮我打开微信给小杨发消息", G: "打开计算器算一下", E: "" };
  const hearing = {
    calls: [],
    async hear(wav) {
      this.calls.push(wav);
      return { text: said[wav] ?? "", seconds: 1, inferenceSeconds: 0.05 };
    },
    dispose() {},
  };
  const gates = new Map();
  const gate = (text) => new Promise((resolve) => gates.set(text, resolve));
  const asks = [];
  const preopen = async (text, opts) => {
    asks.push(`${opts.key} ${opts.box ? `box ${opts.box.window}` : "-"} ${opts.already ?? "-"} ${text}`);
    if (text === said.P1 || text === said.P2 || text === said.G) await gate(text); // answers that come back late
    opts.answered?.(true);
    const app = text.includes("计算器") ? "com.apple.calculator" : text.includes("微信") ? "com.tencent.xinWeChat" : null;
    return app && opts.still() ? app : null;
  };
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  let refuse = false;
  const call = dsh.call;
  dsh.call = async (...args) => {
    if (refuse && (args[1] === "session/create" || args[1] === "session/prompt")) throw new Error("no workspace");
    return call(...args);
  };
  const ended = [];
  const logs = [];
  const box = { window: 208, w: 320, h: 66 };
  const quick = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/home/q", mkdir: async () => {}, preopen: firstOnly(preopen), endOpen: (id) => ended.push(id), words: true, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  try {
    // 第一段的答案回来时已经听到第二段（接着往下说、前面的字没变）：照样开。第二段排着，不同时问（开了以后不用再问）。
    shell.push({ id: "w", audio: "P1", partial: true, box });
    await until(() => gates.has(said.P1), "first piece asked");
    shell.push({ id: "w", audio: "P2", partial: true, box });
    await until(() => hearing.calls.includes("P2"), "second piece heard");
    await tick(10);
    assert.equal(gates.has(said.P2), false, "the second piece waits for the first answer");
    gates.get(said.P1)();
    await until(() => logs.some((m) => m.includes("opened com.tencent.xinWeChat while still talking")), "the first answer opened");
    // 整句：日志带上麦克风晚开了多久；整句判断带着输入框、already。
    shell.push({ id: "w", audio: "F", box, micMs: 420 });
    await until(() => shell.statuses.some((st) => st.id === "w" && st.phase === "started"), "w started");
    // 不记说的字，只记字数（12-21）
    assert.ok(logs.some((m) => /quick: heard 1\.0 s in 0\.05 s, mic on 420 ms after the press: 12 chars$/.test(m)), logs.join(" | "));
    await until(() => asks.length === 2, "the sentence judged");
    assert.deepEqual(asks, ["w box 208 - 帮我打开微信。", "w box 208 com.tencent.xinWeChat 帮我打开微信给小杨发消息"]);
    assert.deepEqual(ended, []);
    // 这一轮完了：指针收起来（会话没接过去的不挂到超时）。
    dsh.finish("w");
    await until(() => shell.statuses.some((st) => st.id === "w" && st.phase === "done"), "w done");
    assert.deepEqual(ended, ["w"]);

    // 没交出去：指针收起来；整句判断的答案晚到，也不再开。
    refuse = true;
    shell.push({ id: "x", audio: "G", box });
    await until(() => shell.statuses.some((st) => st.id === "x" && st.phase === "failed"), "x failed");
    assert.ok(ended.includes("x"), ended.join(","));
    gates.get(said.G)();
    await tick(20);
    assert.ok(!logs.some((m) => m.includes("opened com.apple.calculator")), logs.join(" | "));

    // 没听清：指针收起来。
    refuse = false;
    shell.push({ id: "y", audio: "E" });
    await until(() => shell.statuses.some((st) => st.id === "y" && st.phase === "failed"), "y failed");
    assert.ok(ended.includes("y"), ended.join(","));
  } finally {
    quick.stop();
  }
});

test("quick: the box's stop button ends the running request's turn at once (not behind the queue); the end says 停下了; a stop with nothing running does nothing", async () => {
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  try {
    // 没在做：什么都不做。
    shell.push({ id: "z", stop: true });
    await tick(20);
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 0);
    shell.push({ id: "a", text: "打开备忘录写周五开会" });
    await until(() => shell.statuses.some((st) => st.id === "a" && st.phase === "started"), "a started");
    shell.push({ id: "a", stop: true });
    await until(() => dsh.calls.some((c) => c.endpoint === "session/cancel"), "cancel asked");
    assert.deepEqual(dsh.calls.filter((c) => c.endpoint === "session/cancel").map((c) => c.sessionId), ["s1"]);
    assert.ok(logs.some((m) => m.includes("quick: stop s1 (the box's stop button)")), logs.join(" | "));
    dsh.finish("a", "cancelled", "");
    await until(() => shell.statuses.some((st) => st.id === "a" && st.phase === "failed"), "a ended");
    assert.equal(shell.statuses.find((st) => st.id === "a" && st.phase === "failed").error, "停下了");
  } finally {
    box.stop();
  }
});

test("quick: the Agent's question in a quick task shows in the box too — answered there (pick or words), the Qiao card is withdrawn; answered in Qiao, the box lets go; other sessions' questions pass by", async () => {
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  // 说「第二个」：决策模型判成选第二个选项（假的：认得「第二个」）；别的话当用户自己写的
  const picks = [];
  let slowGate = null;
  let releaseSlow = () => {};
  const pickAnswer = async (question, said) => {
    picks.push([question.id, said]);
    if (said === "慢慢说的话") await slowGate;
    return said === "第二个" ? "改一下" : said === "瞎选" ? "没有这个选项" : null;
  };
  const words = [];
  const box = createQuick({ saidInBox: (sid, text) => words.push([sid, text]), api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, pickAnswer, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  const question = { id: "q1", question: "To whom?", header: "确认", options: [{ label: "按原文发送", description: "「今天7点…」" }, { label: "改一下" }], intent: { kind: "choice", display: { question: { zh: "要发的是这句吗？", en: "To whom?" } } } };
  // next = Qiao's own card: answers only when told, and gives up when its signal is aborted.
  const card = () => {
    let answer;
    const seen = {};
    const next = (request) => () => new Promise((resolve, reject) => {
      seen.signal = request.signal;
      answer = resolve;
      request.signal.addEventListener("abort", () => reject(new Error("withdrawn")), { once: true });
    });
    return { seen, next, answer: (v) => answer(v) };
  };
  const asksOf = (phase) => shell.statuses.filter((s) => s.phase === phase);
  try {
    // Not a quick session: straight on, nothing in the box.
    const other = { agent: { session: { id: "elsewhere" } }, questions: [question], signal: new AbortController().signal };
    assert.equal(await box.ask(other, async () => "theirs"), "theirs");
    assert.equal(asksOf("ask").length, 0);

    shell.push({ id: "a", text: "给文件传输助手发今晚七点集合" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");

    // 1. Picked in the box: the answer goes to dsh, the card's signal is aborted.
    const c1 = card();
    const r1 = { agent: { session: { id: "s1" } }, questions: [question], signal: new AbortController().signal };
    const p1 = box.ask(r1, c1.next(r1));
    await until(() => asksOf("ask").length === 1, "asked in the box");
    const shown = asksOf("ask")[0];
    assert.equal(shown.id, "a");
    assert.deepEqual(shown.ask.questions, [{ id: "q1", question: "要发的是这句吗？", header: "确认", options: [{ label: "按原文发送", description: "「今天7点…」" }, { label: "改一下" }] }]);
    // An answer that is not one of the options is not taken.
    shell.push({ id: "a", answer: { ask: shown.ask.id, answers: [{ id: "q1", selected: ["别的"] }] } });
    await tick(20);
    shell.push({ id: "a", answer: { ask: shown.ask.id, answers: [{ id: "q1", selected: ["按原文发送"] }] } });
    assert.deepEqual(await p1, { answers: [{ id: "q1", selected: ["按原文发送"] }] });
    assert.equal(c1.seen.signal.aborted, true, "the Qiao card was not withdrawn");
    await until(() => asksOf("ask-gone").some((s) => s.ask === shown.ask.id), "box let go");
    assert.ok(logs.some((m) => m.includes("did not fit")), logs.join(" | "));

    // 2. Answered in Qiao: that answer, and the box lets go.
    const c2 = card();
    const r2 = { agent: { session: { id: "s1" } }, questions: [question], signal: new AbortController().signal };
    const p2 = box.ask(r2, c2.next(r2));
    await until(() => asksOf("ask").length === 2, "asked again");
    const second = asksOf("ask")[1].ask.id;
    c2.answer({ answers: [{ id: "q1", selected: ["改一下"] }] });
    assert.deepEqual(await p2, { answers: [{ id: "q1", selected: ["改一下"] }] });
    await until(() => asksOf("ask-gone").some((s) => s.ask === second), "box let go of the second");

    // 3. Said (or typed) while the box asks: that is the answer, not a steer.
    const c3 = card();
    const r3 = { agent: { session: { id: "s1" } }, questions: [question], signal: new AbortController().signal };
    const p3 = box.ask(r3, c3.next(r3));
    await until(() => asksOf("ask").length === 3, "asked a third time");
    const prompts = dsh.calls.filter((c) => c.endpoint === "session/prompt").length;
    shell.push({ id: "b", text: "改成记得带电脑", ask: asksOf("ask").at(-1).ask.id });
    assert.deepEqual(await p3, { answers: [{ id: "q1", selected: [], custom: "改成记得带电脑" }] });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "answered"), "b answered");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/prompt").length, prompts, "the answer went in as a steer too");
    assert.deepEqual(picks.at(-1), ["q1", "改成记得带电脑"]);

    // 3b. Said 「第二个」: that option is picked (user 12-18); a label that is not an option is the user's own words.
    for (const [said, want] of [["第二个", { answers: [{ id: "q1", selected: ["改一下"], custom: "第二个" }] }], ["瞎选", { answers: [{ id: "q1", selected: [], custom: "瞎选" }] }]]) {
      const c = card();
      const r = { agent: { session: { id: "s1" } }, questions: [question], signal: new AbortController().signal };
      const n = asksOf("ask").length + 1;
      const pending = box.ask(r, c.next(r));
      await until(() => asksOf("ask").length === n, `asked for ${said}`);
      const rid = `say-${said}`;
      shell.push({ id: rid, text: said, ask: asksOf("ask").at(-1).ask.id });
      assert.deepEqual(await pending, want, said);
      await until(() => shell.statuses.some((s) => s.id === rid && s.phase === "answered"), `${said} answered`);
      assert.equal(shell.statuses.find((s) => s.id === rid && s.phase === "answered").text, want.answers[0].selected[0] ?? said);
    }

    // What the user wrote or said in the box is reported as their own words; picked options and Qiao's own card are not.
    assert.deepEqual(words, [["s1", "改成记得带电脑"], ["s1", "第二个"], ["s1", "瞎选"]]);

    // 3c. The question goes away (answered in Qiao) while the decision model judges what was said: the words are not lost, they go in as a steer.
    {
      const c = card();
      const r = { agent: { session: { id: "s1" } }, questions: [question], signal: new AbortController().signal };
      const n = asksOf("ask").length + 1;
      const pending = box.ask(r, c.next(r));
      await until(() => asksOf("ask").length === n, "asked for the slow one");
      slowGate = new Promise((res) => { releaseSlow = res; });
      const before = dsh.calls.filter((x) => x.endpoint === "session/prompt").length;
      shell.push({ id: "slow", text: "慢慢说的话", ask: asksOf("ask").at(-1).ask.id });
      await until(() => picks.some((p) => p[1] === "慢慢说的话"), "judging");
      c.answer({ answers: [{ id: "q1", selected: ["改一下"] }] });
      assert.deepEqual(await pending, { answers: [{ id: "q1", selected: ["改一下"] }] });
      releaseSlow();
      await until(() => shell.statuses.some((s) => s.id === "slow" && s.phase === "steered"), "the words went in as a steer");
      assert.equal(dsh.calls.filter((x) => x.endpoint === "session/prompt").length, before + 1);
      assert.ok(!shell.statuses.some((s) => s.id === "slow" && s.phase === "answered"));
    }

    // 4. The turn stops while asking: the question ends, the box lets go.
    const c4 = card();
    const stop = new AbortController();
    const r4 = { agent: { session: { id: "s1" } }, questions: [question], signal: stop.signal };
    const p4 = box.ask(r4, c4.next(r4));
    await until(() => asksOf("ask").length === 7, "asked a fourth time");
    stop.abort(new Error("cancelled"));
    await assert.rejects(p4);
    await until(() => asksOf("ask-gone").some((s) => s.ask === asksOf("ask")[6].ask.id), "box let go of the fourth");
  } finally {
    box.stop();
  }
});

test("quick: a name that was not found is asked in the box — a candidate picked, or a new name said or typed, goes back as the answer", async () => {
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  // 决策模型：说的是选项里的名称就算选了它，别的都当用户自己写的
  const pickAnswer = async (question, said) => (question.options ?? []).find((o) => o.label === said)?.label ?? null;
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, pickAnswer, log: () => {}, fetchImpl: shell.fetchImpl });
  const question = { id: "n1", question: "没找到「张三」，是哪一个？", options: [{ label: "张珊" }, { label: "章三" }], intent: { kind: "choice" } };
  const asksOf = () => shell.statuses.filter((s) => s.phase === "ask");
  const askOnce = async (n) => {
    const request = { agent: { session: { id: "s1" } }, questions: [question], signal: new AbortController().signal };
    const pending = box.ask(request, () => new Promise(() => {}));
    await until(() => asksOf().length === n, `asked ${n}`);
    return { pending, id: asksOf().at(-1).ask.id };
  };
  try {
    shell.push({ id: "a", text: "给张三发明天见" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    // 点了候选
    const one = await askOnce(1);
    assert.deepEqual(asksOf()[0].ask.questions[0].options.map((o) => o.label), ["张珊", "章三"]);
    shell.push({ id: "a", answer: { ask: one.id, answers: [{ id: "n1", selected: ["章三"] }] } });
    assert.deepEqual(await one.pending, { answers: [{ id: "n1", selected: ["章三"] }] });
    // 说了 / 打了一个新的名称（不在选项里）：原样当答案交回
    for (const [k, said] of [[2, "星辰数字日常工作群"], [3, "某某科技有限公司"]]) {
      const x = await askOnce(k);
      shell.push({ id: `say${k}`, text: said, ask: x.id });
      assert.deepEqual(await x.pending, { answers: [{ id: "n1", selected: [], custom: said }] });
    }
    // 说的正好是一个候选：按选了它交，原话也带上
    const four = await askOnce(4);
    shell.push({ id: "say4", text: "张珊", ask: four.id });
    assert.deepEqual(await four.pending, { answers: [{ id: "n1", selected: ["张珊"], custom: "张珊" }] });
    // 在框里打的字（其他答案）
    const five = await askOnce(5);
    shell.push({ id: "a", answer: { ask: five.id, answers: [{ id: "n1", selected: [], custom: "张三丰" }] } });
    assert.deepEqual(await five.pending, { answers: [{ id: "n1", selected: [], custom: "张三丰" }] });
  } finally {
    box.stop();
  }
});

test("quick: boxAnswers takes only answers that fit every question", () => {
  const qs = [{ id: "x", options: [{ label: "A" }, { label: "B" }] }, { id: "y", multiSelect: true, options: [{ label: "C" }, { label: "D" }] }];
  assert.deepEqual(boxAnswers(qs, { answers: [{ id: "x", selected: ["A"] }, { id: "y", selected: ["C", "D"] }] }), { answers: [{ id: "x", selected: ["A"] }, { id: "y", selected: ["C", "D"] }] });
  assert.equal(boxAnswers(qs, { answers: [{ id: "x", selected: ["A"] }] }), null, "one question left out");
  assert.equal(boxAnswers(qs, { answers: [{ id: "x", selected: ["A", "B"] }, { id: "y", selected: ["C"] }] }), null, "two picks for a single choice");
  assert.deepEqual(boxAnswers([{ id: "z" }], { answers: [{ id: "z", selected: [], custom: " 自己写的 " }] }), { answers: [{ id: "z", selected: [], custom: "自己写的" }] });
});

/** 操作应用的授权（dsh 的「允许智能体自动操作此应用吗？」）：label 是英文兜底，intent 里说哪个是哪个。 */
const APP_APPROVAL = {
  id: "q-app",
  question: "Allow the agent to operate this app?",
  options: [{ label: "Allow for this session" }, { label: "Deny" }, { label: "Always allow" }, { label: "Always deny" }],
  intent: {
    kind: "approval",
    approve: "Allow for this session",
    reject: "Deny",
    remember: { approve: "Always allow", reject: "Always deny" },
    display: { question: { zh: "允许智能体自动操作此应用吗？", en: "Allow the agent to operate this app?" } },
  },
};

test("quick: an app approval shows only 允许 (= always allow) and 不允许 (= deny this once), found by where they sit in the intent (not by their English words); the answer goes back as the original label", async () => {
  const view = questionView(APP_APPROVAL);
  assert.equal(view.question, "允许智能体自动操作此应用吗？");
  assert.deepEqual(view.options, [{ label: "允许" }, { label: "不允许" }]);
  // 允许 → the remember allow; 不允许 → the one-time reject, never the remembered one.
  assert.deepEqual(boxAnswers([APP_APPROVAL], { answers: [{ id: "q-app", selected: ["允许"] }] }), { answers: [{ id: "q-app", selected: ["Always allow"] }] });
  assert.deepEqual(boxAnswers([APP_APPROVAL], { answers: [{ id: "q-app", selected: ["不允许"] }] }), { answers: [{ id: "q-app", selected: ["Deny"] }] });
  assert.equal(boxAnswers([APP_APPROVAL], { answers: [{ id: "q-app", selected: ["随便"] }] }), null);
  // No 「always allow」 this time: 允许 falls back to the widest allow there is.
  const noAlways = { ...APP_APPROVAL, options: APP_APPROVAL.options.filter((o) => o.label !== "Always allow"), intent: { ...APP_APPROVAL.intent, remember: { reject: "Always deny" } } };
  assert.deepEqual(boxAnswers([noAlways], { answers: [{ id: "q-app", selected: ["允许"] }] }), { answers: [{ id: "q-app", selected: ["Allow for this session"] }] });
  // remember.approve named but not among the options: the plain allow.
  const ghost = { ...APP_APPROVAL, options: noAlways.options };
  assert.deepEqual(boxAnswers([ghost], { answers: [{ id: "q-app", selected: ["允许"] }] }), { answers: [{ id: "q-app", selected: ["Allow for this session"] }] });
  // Structure, not words: the same English labels under an intent that names none of them stay as they are.
  const renamed = { ...APP_APPROVAL, intent: { ...APP_APPROVAL.intent, approve: "Yes please", reject: "No thanks", remember: undefined } };
  assert.deepEqual(questionView(renamed).options.map((o) => o.label), ["Allow for this session", "Deny", "Always allow", "Always deny"]);
  assert.deepEqual(questionView({ id: "c", question: "哪个？", options: [{ label: "Deny" }] }).options, [{ label: "Deny" }]);
});

test("spoken answer: approval — two options, agreeing is 允许 and disagreeing 不允许, the usual 0.9; 自己的答案 is no answer", async () => {
  const { spokenAnswerQuestion, spokenAnswerPick } = await import(join(PLUGIN, "lib/spoken-answer.js"));
  const q = spokenAnswerQuestion(APP_APPROVAL, "可以");
  assert.deepEqual(q.state.options, ["1. 允许", "2. 不允许"]);
  assert.equal(q.state.question, "允许智能体自动操作此应用吗？");
  const told = q.questions.pick.instructions;
  assert.match(told, /表示同意的选「允许」；表示不同意的选「不允许」/);
  assert.match(told, /不是在回答同不同意/);
  assert.doesNotMatch(told, /一直/);
  const ans = (choice, confidence) => ({ answers: { pick: { choice, confidence } } });
  const pick = (choice, confidence) => spokenAnswerPick(ans(choice, confidence), q.options);
  assert.equal(pick("第 1 个", 0.92), "Always allow");
  assert.equal(pick("第 2 个", 0.92), "Deny");
  assert.equal(pick("第 1 个", 0.8), null);
  assert.equal(pick("自己的答案", 1), null);
  // Plain questions keep their own instructions.
  const plain = spokenAnswerQuestion({ id: "p", question: "哪个？", options: [{ label: "A" }] }, "A");
  assert.doesNotMatch(plain.questions.pick.instructions, /同不同意/);
});

test("quick: approvalAsk — the call's own Chinese words as the title, no mode names, the command's first two lines, the Qiao card's buttons", () => {
  const call = { args: JSON.stringify({ command: "mv ~/Desktop/九九乘法表.xlsx ~/.Trash/\necho moved\necho third", sandbox_permissions: "danger-full-access", justification: "把刚保存到桌面的『九九乘法表.xlsx』移到废纸篓" }) };
  const request = { toolName: "bash", reason: "escalate sandbox to danger-full-access: 把刚保存到桌面的『九九乘法表.xlsx』移到废纸篓", displayReason: { zh: "允许本次操作使用 danger-full-access 权限：把刚保存到桌面的『九九乘法表.xlsx』移到废纸篓", en: "x" } };
  const { question, outcome } = approvalAsk(request, call);
  assert.equal(question.question, "把刚保存到桌面的『九九乘法表.xlsx』移到废纸篓");
  assert.equal(question.detail, "mv ~/Desktop/九九乘法表.xlsx ~/.Trash/\necho moved\n…");
  assert.deepEqual(question.options, [{ label: "允许" }, { label: "不允许" }]);
  assert.equal(question.intent.kind, "approval");
  assert.equal(outcome("允许"), "allowed-once");
  assert.equal(outcome("不允许"), "rejected");
  assert.equal(outcome("别的"), undefined);
  // No call seen: the request's Chinese, cut after the colon where it names a mode.
  const bare = approvalAsk(request, undefined).question;
  assert.equal(bare.question, "把刚保存到桌面的『九九乘法表.xlsx』移到废纸篓");
  assert.equal(bare.detail, undefined);
  assert.ok(!JSON.stringify(approvalAsk({ ...request, displayReason: { zh: "danger-full-access" } }, undefined)).includes("danger-full-access"));
  // A plain Chinese reason stays whole; still two options even when the request offers more.
  const plain = approvalAsk({ toolName: "bash", displayReason: { zh: "要清理下载文件夹" }, qiaoThisRequest: true }, undefined);
  assert.equal(plain.question.question, "要清理下载文件夹");
  assert.deepEqual(plain.question.options.map((o) => o.label), ["允许", "不允许"]);
  // Long lines cut; secrets hidden.
  const long = commandShown({ command: `curl -H "Authorization: Bearer sk-abcdefghijklmnop1234567890" ${"x".repeat(300)}` });
  assert.ok(!long.includes("sk-abcdefghijklmnop1234567890"), long);
  assert.ok(long.split("\n")[0].length <= 121);
  assert.equal(commandShown({ command: ["rm", "-rf", "/tmp/a"] }), "rm -rf /tmp/a");
  assert.equal(commandShown("{bad"), "");
});

test("quick: approvals in a quick task show in the box — app approvals in Chinese, answered by a click or by what was said (a steer is no answer); a run-command approval too, whoever answers first wins", async () => {
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const picks = [];
  // The decision model, faked: 「可以」 picks the option shown as 允许, 「不行」 the one shown as 不允许; anything else is not an answer.
  const { shownOptions, optionText } = await import(join(PLUGIN, "lib/spoken-answer.js"));
  const pickAnswer = async (question, said) => {
    picks.push([question.id, said]);
    const want = said === "可以" ? "允许" : said === "不行" ? "不允许" : null;
    return shownOptions(question).find((o) => optionText(question, o) === want)?.label ?? null;
  };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, pickAnswer, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  const card = () => {
    let answer;
    const seen = {};
    const next = (request) => () => new Promise((resolve, reject) => {
      seen.signal = request.signal;
      answer = resolve;
      request.signal.addEventListener("abort", () => reject(new Error("withdrawn")), { once: true });
    });
    return { seen, next, answer: (v) => answer(v) };
  };
  const asksOf = (phase) => shell.statuses.filter((s) => s.phase === phase);
  const prompts = () => dsh.calls.filter((c) => c.endpoint === "session/prompt").length;
  const shownAfter = async (n, what) => {
    await until(() => asksOf("ask").length === n, what);
    return asksOf("ask")[n - 1];
  };
  try {
    // Not a quick session: straight on.
    assert.equal(await box.approve({ agent: { session: { id: "elsewhere" } }, signal: new AbortController().signal }, async () => "theirs"), "theirs");
    shell.push({ id: "a", text: "把桌面上的九九乘法表删了" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");

    // 1. The app approval: two options; a click on 「不允许」 goes to dsh as 「Deny」 (once, not always).
    const c1 = card();
    const r1 = { agent: { session: { id: "s1" } }, questions: [APP_APPROVAL], signal: new AbortController().signal };
    const p1 = box.ask(r1, c1.next(r1));
    const s1 = await shownAfter(1, "app approval shown");
    assert.deepEqual(s1.ask.questions[0].options.map((o) => o.label), ["允许", "不允许"]);
    shell.push({ id: "a", answer: { ask: s1.ask.id, answers: [{ id: "q-app", selected: ["不允许"] }] } });
    assert.deepEqual(await p1, { answers: [{ id: "q-app", selected: ["Deny"] }] });
    assert.equal(c1.seen.signal.aborted, true);

    // 2. Said 「可以」: 允许, which is the always allow; no words of the user's go along, no steer.
    const c2 = card();
    const r2 = { agent: { session: { id: "s1" } }, questions: [APP_APPROVAL], signal: new AbortController().signal };
    const p2 = box.ask(r2, c2.next(r2));
    await shownAfter(2, "asked again");
    const before = prompts();
    shell.push({ id: "yes", text: "可以", ask: asksOf("ask").at(-1).ask.id });
    assert.deepEqual(await p2, { answers: [{ id: "q-app", selected: ["Always allow"] }] });
    await until(() => shell.statuses.some((s) => s.id === "yes" && s.phase === "answered"), "yes answered");
    assert.equal(shell.statuses.find((s) => s.id === "yes" && s.phase === "answered").text, "允许");
    assert.equal(prompts(), before);

    // 3. Said something else while it asks: not an answer — a steer; the approval stays open, answered in Qiao after.
    const c3 = card();
    const r3 = { agent: { session: { id: "s1" } }, questions: [APP_APPROVAL], signal: new AbortController().signal };
    let settled3 = false;
    const p3 = box.ask(r3, c3.next(r3)).then((v) => { settled3 = true; return v; });
    await shownAfter(3, "asked a third time");
    shell.push({ id: "other", text: "顺便把声音关小", ask: asksOf("ask").at(-1).ask.id });
    await until(() => shell.statuses.some((s) => s.id === "other" && s.phase === "steered"), "went in as a steer");
    assert.equal(prompts(), before + 1);
    assert.equal(settled3, false, "a steer answered the approval");
    assert.deepEqual(picks.at(-1), ["q-app", "顺便把声音关小"]);
    c3.answer({ answers: [{ id: "q-app", selected: ["Always allow"] }] });
    assert.deepEqual(await p3, { answers: [{ id: "q-app", selected: ["Always allow"] }] });

    // 4. A run-command approval (approval/request): shown as a question with the call's words and command; 「允许」 in the box = allowed-once.
    box.noteCall("s1", { type: "tool/call", data: { callId: "c1", name: "bash", arguments: JSON.stringify({ command: "mv ~/Desktop/九九乘法表.xlsx ~/.Trash/", justification: "把刚保存到桌面的『九九乘法表.xlsx』移到废纸篓" }) } });
    box.noteCall("elsewhere", { type: "tool/call", data: { callId: "c9", name: "bash", arguments: "{}" } });
    const escalate = { toolName: "bash", reason: "escalate sandbox to danger-full-access: 移到废纸篓", displayReason: { zh: "允许本次操作使用 danger-full-access 权限：把刚保存到桌面的『九九乘法表.xlsx』移到废纸篓" } };
    const c4 = card();
    const r4 = { agent: { session: { id: "s1" } }, callId: "c1", ...escalate, signal: new AbortController().signal };
    const p4 = box.approve(r4, c4.next(r4));
    const s4 = await shownAfter(4, "run approval shown");
    assert.deepEqual(s4.ask.questions, [{ id: "approve", question: "把刚保存到桌面的『九九乘法表.xlsx』移到废纸篓", detail: "mv ~/Desktop/九九乘法表.xlsx ~/.Trash/", options: [{ label: "允许" }, { label: "不允许" }] }]);
    assert.ok(!JSON.stringify(s4).includes("danger-full-access"));
    shell.push({ id: "a", answer: { ask: s4.ask.id, answers: [{ id: "approve", selected: ["允许"] }] } });
    assert.equal(await p4, "allowed-once");
    assert.equal(c4.seen.signal.aborted, true, "the Qiao card was not withdrawn");
    await until(() => asksOf("ask-gone").some((s) => s.ask === s4.ask.id), "box let go of the run approval");

    // 5. Answered in Qiao first: that answer, the box lets go.
    const c5 = card();
    const r5 = { agent: { session: { id: "s1" } }, callId: "c1", ...escalate, signal: new AbortController().signal };
    const p5 = box.approve(r5, c5.next(r5));
    const s5 = await shownAfter(5, "run approval again");
    c5.answer("rejected");
    assert.equal(await p5, "rejected");
    await until(() => asksOf("ask-gone").some((s) => s.ask === s5.ask.id), "box let go after Qiao answered");

    // 6. Said 「不行」: rejected.
    const c6 = card();
    const r6 = { agent: { session: { id: "s1" } }, callId: "c1", ...escalate, signal: new AbortController().signal };
    const p6 = box.approve(r6, c6.next(r6));
    await shownAfter(6, "run approval a third time");
    shell.push({ id: "no", text: "不行", ask: asksOf("ask").at(-1).ask.id });
    assert.equal(await p6, "rejected");
    await until(() => shell.statuses.some((s) => s.id === "no" && s.phase === "answered"), "no answered");
    assert.equal(shell.statuses.find((s) => s.id === "no" && s.phase === "answered").text, "不允许");

    // 7. The turn stops while it asks: the approval ends, the box lets go.
    const stop = new AbortController();
    const c7 = card();
    const r7 = { agent: { session: { id: "s1" } }, callId: "c1", ...escalate, signal: stop.signal };
    const p7 = box.approve(r7, c7.next(r7));
    const s7 = await shownAfter(7, "run approval a fourth time");
    stop.abort(new Error("cancelled"));
    await assert.rejects(p7);
    await until(() => asksOf("ask-gone").some((s) => s.ask === s7.ask.id), "box let go of the fourth");
  } finally {
    box.stop();
  }
});

test("spoken answer: a refusal said first is a refusal, the rest goes on; allowing is never taken from the words alone", async () => {
  const { spokenDeny, shownOptions } = await import(join(PLUGIN, "lib/spoken-answer.js"));
  const no = shownOptions(APP_APPROVAL).find((o) => o.shown === "不允许").label;
  for (const [said, more] of [["不允许，不是这个，我说的是微信的那个。", true], ["不允许。", false], ["嗯，不行", false], ["不可以啊，换一个", true]]) assert.deepEqual(spokenDeny(APP_APPROVAL, said), { label: no, more }, said);
  for (const said of ["允许", "可以", "不允许的话会怎样", "不行就算了", "不要紧", "把不允许的那个关掉", "", "不是这个"]) assert.equal(spokenDeny(APP_APPROVAL, said), null, said);
  assert.equal(spokenDeny({ id: "p", question: "哪个？", options: [{ label: "不允许" }] }, "不允许"), null, "only an approval");
});

test("spoken answer: an app approval names the app (subject.name) in the box and to the decision model; the same call asks whether more was said; long words are not judged", async () => {
  const { spokenAnswerQuestion, spokenAnswerMore, SPOKEN_MAX_CHARS } = await import(join(PLUGIN, "lib/spoken-answer.js"));
  const named = { ...APP_APPROVAL, intent: { ...APP_APPROVAL.intent, subject: { name: "微信" } } };
  assert.equal(questionView(named).question, "允许智能体自动操作此应用吗？（微信）");
  // Already in the sentence: not twice.
  const inIt = { ...named, intent: { ...named.intent, display: { question: { zh: "允许操作微信吗？" } } } };
  assert.equal(questionView(inIt).question, "允许操作微信吗？");
  const q = spokenAnswerQuestion(named, "不行，换到桌面上去");
  assert.equal(q.state.question, "允许智能体自动操作此应用吗？（微信）");
  assert.deepEqual(Object.keys(q.questions), ["pick", "more"], "one call, two questions");
  assert.equal(q.questions.more.type, "noul");
  assert.equal(spokenAnswerMore({ answers: { more: { noul: 0.9 } } }), true);
  assert.equal(spokenAnswerMore({ answers: { more: { noul: 0.1 } } }), false);
  assert.equal(spokenAnswerMore({ answers: {} }), true, "unread: keep the words");
  assert.deepEqual(Object.keys(spokenAnswerQuestion({ id: "p", question: "哪个？", options: [{ label: "A" }] }, "A").questions), ["pick"]);
  assert.equal(SPOKEN_MAX_CHARS, 300);
  // The fallback title names no internal tool.
  assert.equal(approvalAsk({ toolName: "bash" }, { args: { command: "ls" } }).question.question, "要执行一条命令，先等你同意");
  assert.ok(!JSON.stringify(approvalAsk({ toolName: "bash" }, undefined)).includes("bash"));
});

test("quick: approvals in the box (review) — taken back while judged: no answer; two open: words answer neither; an answer that says more steers too; long words steer; Qiao unavailable: the box still answers", async () => {
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const judging = [];
  // The decision model, faked: waits when told; 「可以」 → 允许, 「不行…」 → 不允许 (more when it goes on).
  const { shownOptions, optionText } = await import(join(PLUGIN, "lib/spoken-answer.js"));
  let gate = null;
  const pickAnswer = async (question, said) => {
    judging.push(said);
    if (gate) await gate;
    const want = said.startsWith("可以") ? "允许" : said.startsWith("不行") ? "不允许" : null;
    const label = shownOptions(question).find((o) => optionText(question, o) === want)?.label ?? null;
    return { label, more: said.length > 2 };
  };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, pickAnswer, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  const card = () => {
    let answer;
    const seen = {};
    const next = (request) => () => new Promise((resolve, reject) => {
      seen.signal = request.signal;
      answer = resolve;
      request.signal.addEventListener("abort", () => reject(new Error("withdrawn")), { once: true });
    });
    return { seen, next, answer: (v) => answer(v) };
  };
  const asksOf = (phase) => shell.statuses.filter((s) => s.phase === phase);
  const steers = () => dsh.calls.filter((c) => c.endpoint === "session/prompt" && c.mode === "steer");
  const run = (extra = {}) => ({ agent: { session: { id: "s1" } }, toolName: "bash", displayReason: { zh: "要清理下载文件夹" }, signal: new AbortController().signal, ...extra });
  try {
    shell.push({ id: "a", text: "清理一下下载文件夹" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");

    // 中 1: 「可以」, then Esc before the decision model is back: not answered; the words go back into the box.
    let open = () => {};
    gate = new Promise((res) => { open = res; });
    const c1 = card();
    const r1 = run();
    let settled1 = false;
    const p1 = box.approve(r1, c1.next(r1)).then((v) => { settled1 = true; return v; });
    await until(() => asksOf("ask").length === 1, "first shown");
    shell.push({ id: "esc", text: "可以", ask: asksOf("ask").at(-1).ask.id });
    await until(() => judging.includes("可以"), "judging");
    shell.push({ id: "esc", stop: true, back: true });
    await tick(20);
    gate = null;
    open();
    await until(() => shell.statuses.some((s) => s.id === "esc" && s.phase === "filled"), "put back in the box");
    await tick(20);
    assert.equal(settled1, false, "a taken-back 「可以」 allowed it");
    assert.ok(!shell.statuses.some((s) => s.id === "esc" && s.phase === "answered"));
    c1.answer("rejected");
    assert.equal(await p1, "rejected");

    // 中 2: two open in the same session (A, then B shown): 「可以」 answers neither; it goes in as a steer.
    const cA = card();
    const rA = run({ displayReason: { zh: "删掉整个下载文件夹" } });
    let settledA = false;
    const pA = box.approve(rA, cA.next(rA)).then((v) => { settledA = true; return v; });
    const cB = card();
    const rB = run({ displayReason: { zh: "列出下载文件夹" } });
    let settledB = false;
    const pB = box.approve(rB, cB.next(rB)).then((v) => { settledB = true; return v; });
    await until(() => asksOf("ask").length === 3, "A and B shown");
    assert.equal(asksOf("ask")[2].ask.questions[0].question, "列出下载文件夹");
    const before = steers().length;
    shell.push({ id: "two", text: "可以", ask: asksOf("ask").at(-1).ask.id });
    await until(() => shell.statuses.some((s) => s.id === "two" && s.phase === "steered"), "went in as a steer");
    assert.equal(steers().length, before + 1);
    assert.equal(settledA || settledB, false, "an approval was answered by words while two were open");
    cA.answer("rejected");
    cB.answer("rejected");
    await Promise.all([pA, pB]);

    // 中 3: 「不行，换到桌面上去」: 不允许, and the whole words steer in too.
    const c3 = card();
    const r3 = run();
    const p3 = box.approve(r3, c3.next(r3));
    await until(() => asksOf("ask").length === 4, "third shown");
    shell.push({ id: "more", text: "不行，换到桌面上去", ask: asksOf("ask").at(-1).ask.id });
    assert.equal(await p3, "rejected");
    await until(() => shell.statuses.some((s) => s.id === "more" && s.phase === "steered"), "the rest steered in");
    assert.equal(steers().at(-1).content[0].text, "不行，换到桌面上去");

    // 低 1: words longer than the decision model reads: not judged, a steer.
    const c4 = card();
    const r4 = run();
    let settled4 = false;
    const p4 = box.approve(r4, c4.next(r4)).then((v) => { settled4 = true; return v; });
    await until(() => asksOf("ask").length === 5, "fourth shown");
    const long = `可以${"啊".repeat(400)}`;
    const judged = judging.length;
    shell.push({ id: "long", text: long, ask: asksOf("ask").at(-1).ask.id });
    await until(() => shell.statuses.some((s) => s.id === "long" && s.phase === "steered"), "long words steered");
    assert.equal(judging.length, judged, "long words were judged");
    assert.equal(settled4, false);
    c4.answer("allowed-once");
    assert.equal(await p4, "allowed-once");

    // 低 3: Qiao says unavailable (no card there): the box still answers.
    const r5 = run();
    const p5 = box.approve(r5, async () => "unavailable");
    await until(() => asksOf("ask").length === 6, "fifth shown");
    await tick(20);
    const s5 = asksOf("ask")[5];
    shell.push({ id: "a", answer: { ask: s5.ask.id, answers: [{ id: "approve", selected: ["允许"] }] } });
    assert.equal(await p5, "allowed-once");
  } finally {
    box.stop();
  }
});

test("quick: only words begun at the question in the box answer it — an approval that comes while the speech is heard, or one that took the place of the question spoken to, stays open; the words steer", async () => {
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const picks = [];
  let release = () => {};
  const hearing = {
    async hear() {
      await new Promise((res) => { release = res; });
      return { text: "可以，继续", seconds: 1 };
    },
    dispose() {},
  };
  const pickAnswer = async (question, said) => {
    picks.push(said);
    return { label: shownOptions(question)[0]?.label ?? null, more: true };
  };
  const { shownOptions } = await import(join(PLUGIN, "lib/spoken-answer.js"));
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, pickAnswer, fetchImpl: shell.fetchImpl });
  const asksOf = (phase) => shell.statuses.filter((s) => s.phase === phase);
  const steered = (id) => shell.statuses.some((s) => s.id === id && s.phase === "steered");
  const run = (zh, signal = new AbortController().signal) => ({ agent: { session: { id: "s1" } }, toolName: "bash", displayReason: { zh }, signal });
  const pending = (p) => {
    const state = { settled: false };
    p.then(() => { state.settled = true; }, () => { state.settled = true; });
    return state;
  };
  try {
    shell.push({ id: "a", text: "清理一下下载文件夹" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");

    // 1. Nothing in the box when the user began to speak (ask ""); while it is heard an approval comes.
    shell.push({ id: "v1", audio: "W1", ask: "" });
    await until(() => shell.statuses.some((s) => s.id === "v1" && s.phase === "hearing"), "hearing");
    let answerFirst = () => {};
    const first = box.approve(run("删掉整个下载文件夹"), () => new Promise((res) => { answerFirst = res; }));
    const a = pending(first);
    await until(() => asksOf("ask").length === 1, "approval shown");
    release();
    await until(() => steered("v1"), "the words steered");
    assert.equal(a.settled, false, "an approval the user never saw was answered");
    assert.deepEqual(picks, [], "the words were judged as an answer");
    answerFirst("rejected");
    assert.equal(await first, "rejected");

    // 2. Spoken at question A; A is withdrawn and B comes while it is heard: B is not answered.
    const stopA = new AbortController();
    const pA = box.approve(run("列出下载文件夹", stopA.signal), () => new Promise(() => {}));
    pA.catch(() => {});
    await until(() => asksOf("ask").length === 2, "A shown");
    const idA = asksOf("ask")[1].ask.id;
    shell.push({ id: "v2", audio: "W2", ask: idA });
    await until(() => shell.statuses.some((s) => s.id === "v2" && s.phase === "hearing"), "hearing again");
    stopA.abort(new Error("withdrawn"));
    await until(() => asksOf("ask-gone").some((s) => s.ask === idA), "A gone");
    const b = pending(box.approve(run("删掉桌面上的表格"), () => new Promise(() => {})));
    await until(() => asksOf("ask").length === 3, "B shown");
    release();
    await until(() => steered("v2"), "the words steered again");
    assert.equal(b.settled, false, "B was answered by words spoken at A");
    assert.deepEqual(picks, []);
  } finally {
    box.stop();
  }
});

/** 边说边做的测试用：按段名给字的识别。 */
// A sentence that names one app: once it is open, lib/preopen.js has no other candidate and returns null without asking
// (「还要再开一个吗」 only comes up when another app is named, see the 「打开微信，打开QQ」 test).
const firstOnly = (preopen) => (text, opts = {}) => (opts.opened?.length ? Promise.resolve(null) : preopen(text, opts));

function hearingOf(said) {
  return { calls: [], async hear(wav) { this.calls.push(wav); return { text: said[wav] ?? "", seconds: 1 }; }, dispose() {} };
}
const prompts = (dsh) => dsh.calls.filter((c) => c.endpoint === "session/prompt");

test("quick 边说边做: a pause starts the turn with half the sentence; later pauses steer what was heard; the whole sentence steers 「说完了」 and lets the held steps go; the box hears started then done", async () => {
  const said = { P1: "打开微信给张三", P2: "打开微信给张三", P3: "打开微信给张三发明天开会", P4: "打开微信给张三发明天开会", F: "打开微信给张三发明天开会。" };
  const hearing = hearingOf(said);
  const listen = createListening();
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  const speak = async (wav) => { shell.push({ id: "v", audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); };
  try {
    await speak("P1");
    await tick(20);
    assert.equal(prompts(dsh).length, 0, "one piece is not a pause yet");
    await speak("P2");
    await until(() => prompts(dsh).length === 1, "started while talking");
    const first = prompts(dsh)[0];
    assert.deepEqual([first.requestId, first.sessionId, first.mode], ["v", "s1", "queue"]);
    assert.equal(first.content[0].text, earlyMessage("打开微信给张三"));
    assert.equal(listen.on("s1"), true);
    assert.ok(!shell.statuses.some((s) => s.id === "v" && s.phase !== "partial"), "the box is still recording: nothing but what was heard");
    assert.ok(logs.some((m) => /v: started while still talking/.test(m)));

    // 模型拿到了半句，写了一步打字：挂着
    listen.saw("s1", earlyMessage("打开微信给张三"));
    const typedEarly = gateListening(listen, { sessionId: "s1", name: "desktop", args: { op: "act", commands: "type 明天开会" } });
    // 找人（切到聊天列表、在搜索框里填名字）也挂着；用户只是接着说了下去，说完照做（12-18：以前退回重写，白等一步）
    const searchEarly = gateListening(listen, { sessionId: "s1", name: "desktop", args: { op: "act", commands: "key cmd+1\nfill 搜索 = 张三\nwait 1s" } });

    await speak("P3");
    await speak("P4");
    await until(() => prompts(dsh).length === 2, "steered what was heard");
    const steer = prompts(dsh)[1];
    assert.deepEqual([steer.requestId, steer.mode, steer.content[0].text], ["v~1", "steer", progressMessage("打开微信给张三发明天开会")]);
    // 模型下一步看到了整句，再写一步：也挂着
    listen.saw("s1", progressMessage("打开微信给张三发明天开会"));
    const typedLate = gateListening(listen, { sessionId: "s1", name: "desktop", args: { op: "act", commands: "type 明天开会\nkey enter" } });

    shell.push({ id: "v", audio: "F" });
    await until(() => shell.statuses.some((s) => s.id === "v" && s.phase === "started"), "v started");
    const fin = prompts(dsh).at(-1);
    assert.deepEqual([fin.requestId, fin.mode, fin.content[0].text], ["v~f", "steer", finalMessage("打开微信给张三发明天开会。", true)]);
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/create").length, 1, "no second session for the whole sentence");
    assert.equal(listen.on("s1"), false);
    assert.match((await typedEarly).reason, /「打开微信给张三发明天开会。」/, "typing written on half the sentence: sent back");
    assert.equal(await searchEarly, null, "finding written on half the sentence, the user only went on: goes ahead");
    assert.equal(await typedLate, null, "written on the whole sentence: goes ahead");
    assert.deepEqual(shell.statuses.filter((s) => s.id === "v" && s.phase !== "partial").map((s) => s.phase), ["hearing", "heard", "started"]);
    assert.equal(shell.statuses.find((s) => s.id === "v" && s.phase === "started").session, "s1");

    dsh.finish("v", "completed", "发好了");
    await until(() => shell.statuses.some((s) => s.id === "v" && s.phase === "done"), "v done");
    assert.equal(shell.statuses.find((s) => s.id === "v" && s.phase === "done").reply, "发好了");
  } finally {
    box.stop();
  }
});

test("quick 边说边做: words said into the box through an input method come as pieces of text — not heard again, not shown back; the same words twice start the turn; the whole sentence (text, same id) finishes it", async () => {
  const hearing = hearingOf({});
  const listen = createListening();
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const gated = [];
  const dropGate = async (text) => (gated.push(text), false);
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen, dropGate, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "v", text: "打开微信给张三", partial: true });
    await tick(20);
    assert.equal(prompts(dsh).length, 0, "one piece is not a pause yet");
    shell.push({ id: "v", text: "打开微信给张三", partial: true });
    await until(() => prompts(dsh).length === 1, "started while talking");
    assert.equal(prompts(dsh)[0].content[0].text, earlyMessage("打开微信给张三"));
    assert.ok(logs.some((m) => /v: started while still talking/.test(m)));
    // the words are written into the box: the turn started early waits before taking the keyboard
    assert.equal(listen.keyboard("s1"), true, "the box keeps the keyboard while the words are written");
    let freed = false;
    void listen.keyboardFree("s1").then(() => { freed = true; });
    await tick(10);
    assert.equal(freed, false);
    shell.push({ id: "v", text: "打开微信给张三发明天开会", said: true });
    await until(() => freed, "the keyboard let go once the sentence came");
    await until(() => shell.statuses.some((s) => s.id === "v" && s.phase === "started"), "v started");
    await until(() => gated.length === 1, "judged for 「算了」");
    assert.deepEqual(gated, ["打开微信给张三发明天开会"], "said, so judged for 「算了」 like Qiao's own listening");
    const fin = prompts(dsh).at(-1);
    assert.deepEqual([fin.requestId, fin.mode, fin.content[0].text], ["v~f", "steer", finalMessage("打开微信给张三发明天开会", false)]);
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/create").length, 1, "no second session for the whole sentence");
    assert.equal(hearing.calls.length, 0, "already words: nothing to hear");
    assert.ok(!shell.statuses.some((s) => s.phase === "partial"), "the words are in the input already: not shown back");
  } finally {
    box.stop();
  }
});

test("quick: words said into the box through an input method open the app behind the box (the box keeps the keyboard); handed in, it comes to the front; typed in the end, at once; thrown away, it stays behind; Qiao's own listening opens to the front as before", async () => {
  const hearing = hearingOf({ M1: "打开微信给" });
  const calls = [];
  const fronted = [];
  const preopen = async (text, opts) => {
    calls.push(`${opts.key} ${opts.background === true ? "behind" : "front"} ${text}`);
    const app = text.includes("微信") ? "com.tencent.xinWeChat" : null;
    return app && opts.still() ? app : null;
  };
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, preopen: firstOnly(preopen), front: async (id) => { fronted.push(id); }, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  const done = async (id) => {
    dsh.finish(id);
    await until(() => shell.statuses.some((s) => s.id === id && s.phase === "done"), `${id} done`);
  };
  try {
    // Said through an input method: behind the box, to the front once the sentence is handed in (the whole sentence still picks it).
    shell.push({ id: "v", text: "打开微信给", partial: true });
    await until(() => logs.some((m) => m.includes("opened com.tencent.xinWeChat behind the box while still talking")), "v opened behind");
    assert.deepEqual(calls, ["v behind 打开微信给"]);
    await tick(20);
    assert.deepEqual(fronted, [], "not to the front while still talking");
    shell.push({ id: "v", text: "打开微信给张三发明天开会", said: true });
    await until(() => fronted.length === 1, "v to the front");
    assert.deepEqual(fronted, ["com.tencent.xinWeChat"]);
    assert.equal(calls[1], "v front 打开微信给张三发明天开会", "the whole sentence is judged the usual way");
    await until(() => shell.statuses.some((s) => s.id === "v" && s.phase === "started"), "v started");
    await done("v");

    // Thrown away (Esc, the input emptied): stays behind.
    shell.push({ id: "d", text: "打开微信看看", partial: true });
    await until(() => logs.filter((m) => m.includes("behind the box")).length === 2, "d opened behind");
    shell.push({ id: "d", drop: true, partial: true });
    await tick(30);
    assert.deepEqual(fronted, ["com.tencent.xinWeChat"]);

    // A key took over and Enter sent it (not said): to the front as it arrives.
    shell.push({ id: "t", text: "打开微信给李四", partial: true });
    await until(() => logs.filter((m) => m.includes("behind the box")).length === 3, "t opened behind");
    shell.push({ id: "t", text: "打开微信给李四发周报" });
    await until(() => fronted.length === 2, "t to the front");
    await until(() => shell.statuses.some((s) => s.id === "t" && s.phase === "started"), "t started");
    await done("t");

    // Qiao's own listening: opened the usual way (to the front), nothing left to bring forward.
    shell.push({ id: "m", audio: "M1", partial: true });
    await until(() => logs.some((m) => m.includes("opened com.tencent.xinWeChat while still talking")), "m opened");
    assert.equal(calls.at(-1), "m front 打开微信给");
    assert.equal(fronted.length, 2);
  } finally {
    box.stop();
  }
});

test("quick: words written into the box opened two apps behind it, and the turn started early: the sentence brings them forward at once, the one the turn uses last (in front), and only then lets go of the keyboard", async () => {
  const listen = createListening();
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const order = [];
  const seq = ["com.tencent.xinWeChat", "com.apple.Notes"];
  const preopen = async (text, opts) => {
    const app = seq[opts.opened?.length ?? 0] ?? null;
    return app && opts.still() ? app : null;
  };
  const front = async (id) => { await tick(15); order.push(`front ${id}`); };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: hearingOf({}), cwd: "/q", mkdir: async () => {}, listen, preopen, front, inUse: () => "com.tencent.xinWeChat", log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  try {
    const said = "打开微信，打开备忘录看看";
    shell.push({ id: "v", text: said, partial: true });
    await until(() => logs.filter((m) => m.includes("behind the box")).length === 2, "both opened behind");
    shell.push({ id: "v", text: said, partial: true });
    await until(() => prompts(dsh).length === 1, "started while talking");
    assert.equal(listen.keyboard("s1"), true);
    void listen.keyboardFree("s1").then(() => order.push("free"));
    await tick(20);
    assert.deepEqual(order, []);
    shell.push({ id: "v", text: said, said: true });
    await until(() => order.includes("free"), "the keyboard let go");
    assert.deepEqual(order, ["front com.apple.Notes", "front com.tencent.xinWeChat", "free"], "the app the turn uses comes forward last; the keyboard after both");
  } finally {
    box.stop();
  }
});

test("quick: bringing an app forward that hangs (open stuck) holds the keyboard about a second at most, not open's 8 s", async () => {
  const listen = createListening();
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const preopen = async (text, opts) => ((opts.opened?.length ?? 0) === 0 && opts.still() ? "com.tencent.xinWeChat" : null);
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: hearingOf({}), cwd: "/q", mkdir: async () => {}, listen, preopen, front: () => new Promise(() => {}), log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  try {
    const said = "打开微信给张三发明天开会";
    shell.push({ id: "v", text: said, partial: true });
    await until(() => logs.some((m) => m.includes("behind the box")), "opened behind");
    shell.push({ id: "v", text: said, partial: true });
    await until(() => prompts(dsh).length === 1, "started while talking");
    let freedAt = 0;
    void listen.keyboardFree("s1").then(() => { freedAt = Date.now(); });
    const t0 = Date.now();
    shell.push({ id: "v", text: said, said: true });
    await until(() => freedAt > 0, "the keyboard let go");
    assert.ok(freedAt - t0 < 2500, `${freedAt - t0} ms`);
  } finally {
    box.stop();
  }
});

test("quick 不等停顿: with no pause, the decision model saying the first step is clear starts the turn (the newest words); 「打开飞书」 alone does not; one ask at a time; unsure, timed out or failed asks leave it to the pause", async () => {
  const said = {
    A1: "打开飞书", A2: "打开飞书，找到星辰数字工作群", A3: "打开飞书，找到星辰数字工作群，看看",
    B1: "打开微信给张三", B2: "打开微信给张三发明天", B3: "打开微信给张三发明天", B4: "打开微信给张三发明天开会",
    C1: "打开备忘录新建一条", C2: "打开备忘录新建一条写周五",
  };
  const hearing = hearingOf(said);
  const listen = createListening();
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const asked = [];
  const held = [];
  let reply = async (text) => text === said.A2;
  const readyGate = async (text, ctx) => { asked.push({ text, opened: ctx.opened }); return reply(text); };
  let readyOff = false;
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen, readyGate, readyOn: () => !readyOff, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  const speak = async (id, wav) => { shell.push({ id, audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); await tick(10); };
  try {
    // 「打开飞书」：问了，回继续听，不开始
    await speak("a", "A1");
    await until(() => asked.length === 1, "A1 asked");
    assert.equal(asked[0].text, said.A1);
    await tick(20);
    assert.equal(prompts(dsh).length, 0, "an app name alone does not start");
    // 下一段（不是停顿）：第一步定了 → 开始（隔了 READY_GAP_MS 才问）
    await speak("a", "A2");
    await until(() => prompts(dsh).length === 1, "started without a pause");
    assert.equal(prompts(dsh)[0].content[0].text, earlyMessage(said.A2));
    assert.ok(logs.some((m) => /a: the first step is clear/.test(m)));
    assert.ok(logs.some((m) => /a: started while still talking/.test(m)));
    // 开始以后不再问
    await speak("a", "A3");
    await tick(500);
    assert.equal(asked.length, 2);
    shell.push({ id: "a", audio: "A3" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a whole");
    dsh.finish("a");
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "done"), "a done");

    // 问着的时候来了几段：不另问；拿不准（false）、没回（null）、出错都不开始；停顿照旧开始
    const gates = [];
    reply = (text) => new Promise((resolve) => gates.push({ text, resolve }));
    const before = asked.length;
    await speak("b", "B1");
    await until(() => gates.length === 1, "B1 asked");
    await speak("b", "B2");
    assert.equal(gates.length, 1, "one ask at a time");
    gates[0].resolve(null); // 没回（超时）
    await until(() => gates.length === 2, "the newest piece asked after the gap");
    assert.equal(gates[1].text, said.B2);
    gates[1].resolve(false); // 拿不准
    await tick(20);
    assert.equal(prompts(dsh).filter((p) => p.requestId === "b").length, 0, "unsure or no answer: not started");
    reply = async () => { throw new Error("boom"); };
    await speak("b", "B3"); // 和 B2 一样：停顿了 → 老规则开始
    await until(() => prompts(dsh).some((p) => p.requestId === "b"), "the pause starts it");
    assert.equal(prompts(dsh).find((p) => p.requestId === "b").content[0].text, earlyMessage(said.B2));
    assert.equal(asked.length - before, 2, "the pause is not asked about");
    shell.push({ id: "b", audio: "B4" });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "started"), "b whole");
    dsh.finish("b");
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "done"), "b done");

    // 开关关了：不问，说完照旧
    readyOff = true;
    reply = async () => true;
    const n = asked.length;
    await speak("c", "C1");
    await speak("c", "C2");
    await tick(500);
    assert.equal(asked.length, n, "switched off: not asked");
    assert.equal(prompts(dsh).filter((p) => p.requestId === "c").length, 0);
  } finally {
    box.stop();
  }
});

test("quick 不等停顿: an answer that comes back after the recogniser changed the half sentence does not start", async () => {
  const said = { D1: "打开飞书，找到星岑书", D2: "打开飞书，找到星岑数字工作群" };
  const hearing = hearingOf(said);
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const gates = [];
  const readyGate = (text) => new Promise((resolve) => gates.push({ text, resolve }));
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen: createListening(), readyGate, log: () => {}, fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "d", audio: "D1", partial: true });
    await until(() => gates.length === 1, "D1 asked");
    shell.push({ id: "d", audio: "D2", partial: true });
    await until(() => hearing.calls.includes("D2"), "D2 heard");
    await tick(10);
    gates[0].resolve(true); // 「星岑书」能开始——可识别已经改成了「星岑数字工作群」
    await until(() => gates.length === 2, "the newest piece asked");
    assert.equal(prompts(dsh).length, 0, "the changed half sentence does not start");
    gates[1].resolve(true);
    await until(() => prompts(dsh).length === 1, "the newest starts");
    assert.equal(prompts(dsh)[0].content[0].text, earlyMessage(said.D2));
  } finally {
    box.stop();
  }
});

test("quick 边说边做: the whole sentence changed from what was heard gets said in full; a dropped recording cancels the turn, lets the held steps go and is not the 「last one」", async () => {
  const said = { A1: "帮我打开备忘录", A2: "帮我打开备忘录", AF: "帮我打开备忘录写周五开会", D1: "打开计算器算一下", D2: "打开计算器算一下" };
  const hearing = hearingOf(said);
  const listen = createListening();
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  let judged = 0;
  const judge = async () => { judged += 1; return { follow: false, by: "test" }; };
  const withdraws = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen, judge, onWithdraw: (sid, on) => withdraws.push(`${sid} ${on}`), log: () => {}, fetchImpl: shell.fetchImpl });
  const speak = async (id, wav) => { shell.push({ id, audio: wav, partial: true }); await until(() => hearing.calls.filter((c) => c === wav).length >= 1, wav); };
  try {
    await speak("a", "A1");
    await speak("a", "A2");
    await until(() => prompts(dsh).length === 1, "a started");
    shell.push({ id: "a", audio: "AF" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a whole");
    assert.equal(prompts(dsh).at(-1).content[0].text, finalMessage("帮我打开备忘录写周五开会", false));
    dsh.finish("a");
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "done"), "a done");
    const judgedBefore = judged;

    // 说一半按了 Esc
    hearing.calls.length = 0;
    await speak("d", "D1");
    await speak("d", "D2");
    await until(() => prompts(dsh).length === 3, "d started");
    assert.equal(prompts(dsh).at(-1).sessionId, "s2");
    const held = gateListening(listen, { sessionId: "s2", name: "bash", args: { command: "open -a Calculator" } });
    shell.push({ id: "d", partial: true, drop: true });
    await until(() => dsh.calls.some((c) => c.endpoint === "session/cancel" && c.sessionId === "s2"), "d cancelled");
    // 说一半不说了停下的那一轮：先告诉宿主（做法不因此记失败）；说完了的 a 没报过
    assert.deepEqual(withdraws, ["s2 true"]);
    assert.match((await held).reason, /没说完/);
    assert.equal(listen.on("s2"), false);
    dsh.finish("d", "cancelled", "");
    await tick(20);
    assert.ok(!shell.statuses.some((s) => s.id === "d" && s.phase !== "partial"), "a dropped recording gets no status");

    // 下一句判断「接着上一件」时，上一件还是 a（不是丢了的半句）
    shell.push({ id: "e", text: "再加一行" });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "started"), "e started");
    assert.equal(judged, judgedBefore + 2, "judged once for d's early start, once for e");
  } finally {
    box.stop();
  }
});

/** A fake dsh whose session/follow stream is fed by send(); fail(endpoint) makes the next such call throw. */
function streamingDsh() {
  const calls = [];
  let push;
  const queue = [];
  const failing = new Set();
  const holds = new Map();
  const dsh = {
    calls,
    async peer() { return {}; },
    dispose() {},
    async call(_p, endpoint, args) {
      calls.push({ endpoint, ...args.request });
      const hold = holds.get(endpoint);
      if (hold) { holds.delete(endpoint); await hold(); }
      if (failing.delete(endpoint)) throw new Error(`${endpoint} failed`);
      return endpoint === "session/create" ? { sessionId: "s1" } : { accepted: true };
    },
    async open() {
      return (async function* () {
        for (;;) {
          while (queue.length) yield { event: queue.shift() };
          await new Promise((r) => { push = r; });
        }
      })();
    },
  };
  return { dsh, calls, send: (...events) => { queue.push(...events); push?.(); }, fail: (endpoint) => failing.add(endpoint), hold: (endpoint, fn) => holds.set(endpoint, fn) };
}
// dsh's order: the step starts, then the queued words are claimed (user/message); turn/end carries the turn
const stepT = (turn) => ev("step/start", { turn });
const endT = (turn, kind, extra = {}) => ev("turn/end", { turn, reason: { kind, ...extra } });
const userStop = { reason: { kind: "user" } };

test("quick: a steer while the model is still thinking stops that step and starts over with the new words at once (the first step too); while it acts, it is an ordinary steer; the box follows the new turn to its end", async () => {
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const logs = [];
  const restarts = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, onRestart: (sid, on) => restarts.push(`${sid} ${on}`), log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "a", text: "打开飞书看报销表" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    // The first step, still thinking (step/start comes before the claimed words): started over.
    send(stepT(1), mine("a"));
    await tick(20);
    shell.push({ id: "b", text: "看第二页" });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "steered"), "b steered");
    assert.deepEqual(calls.slice(-2).map((c) => `${c.endpoint} ${c.mode ?? ""}`), ["session/cancel ", "session/prompt queue"]);
    assert.deepEqual(restarts, ["s1 true"]);
    assert.ok(logs.some((m) => m.includes("starts over with the new words")), logs.join(" | "));
    // The stopped turn is not the end of a; the turn the words start is.
    send(endT(1, "aborted", userStop));
    await tick(30);
    assert.ok(!shell.statuses.some((s) => s.id === "a" && (s.phase === "done" || s.phase === "failed")), "the restart ended the task");
    // Acting (a tool call in this step): the steer waits for the step, as before.
    send(stepT(2), mine("b"), ev("tool/call", { turn: 2, name: "desktop" }));
    await tick(20);
    shell.push({ id: "c", text: "看一下最新的报销是什么时候" });
    await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "steered"), "c steered");
    assert.equal(calls.filter((x) => x.endpoint === "session/cancel").length, 1);
    assert.equal(calls.at(-1).mode, "steer");
    send(said("最新一笔是 12 月 15 日"), endT(2, "completed"));
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "done"), "a done");
    assert.equal(shell.statuses.find((s) => s.id === "a" && s.phase === "done").reply, "最新一笔是 12 月 15 日");
  } finally {
    box.stop();
  }
});

test("quick: done says acted when the computer was worked in that turn (a desktop call); words alone (a question answered) do not", async () => {
  const shell = fakeShell([]);
  const { dsh, send } = streamingDsh();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {}, fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "a", text: "现在几点" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    send(stepT(1), mine("a"), ev("assistant/message", { message: { content: [{ type: "text", text: "现在是下午三点" }] } }), endT(1, "completed"));
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "done"), "a done");
    assert.equal(shell.statuses.find((s) => s.id === "a" && s.phase === "done").acted, undefined);
    shell.push({ id: "b", text: "打开备忘录" });
    await until(() => shell.statuses.some((s) => s.id === "b" && (s.phase === "started" || s.phase === "steered")), "b started");
    send(stepT(2), mine("b"), ev("tool/call", { turn: 2, name: "desktop", callId: "d1" }), said("开好了"), endT(2, "completed"));
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "done"), "b done");
    assert.equal(shell.statuses.find((s) => s.id === "b" && s.phase === "done").acted, true);
    // The other computer tools count too (cua, run_code …).
    shell.push({ id: "c", text: "点一下保存" });
    await until(() => shell.statuses.some((s) => s.id === "c" && (s.phase === "started" || s.phase === "steered")), "c started");
    send(stepT(3), mine("c"), ev("tool/call", { turn: 3, name: "cua", callId: "d2" }), said("存好了"), endT(3, "completed"));
    await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "done"), "c done");
    assert.equal(shell.statuses.find((s) => s.id === "c" && s.phase === "done").acted, true);
  } finally {
    box.stop();
  }
});

test("quick: words that only add on do not stop the step the model is thinking (a plain steer, seen before the next step); a changed mind, an unsure or failed judgment still start over", async () => {
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const logs = [];
  const judged = [];
  let verdict = async () => true;
  const addOnGate = async (doing, said) => { judged.push(`${doing} | ${said}`); return verdict(said); };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, addOnGate, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "a", text: "画完之后把图片保存下来" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    send(stepT(1), mine("a"));
    await tick(20);
    // 补充：不打断，steer
    shell.push({ id: "b", text: "然后发到工作群里" });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "steered"), "b steered");
    assert.deepEqual(judged, ["画完之后把图片保存下来 | 然后发到工作群里"]);
    assert.equal(calls.filter((c) => c.endpoint === "session/cancel").length, 0, "not stopped");
    assert.deepEqual([calls.at(-1).endpoint, calls.at(-1).mode], ["session/prompt", "steer"]);
    assert.ok(logs.some((m) => m.includes("only add on")), logs.join(" | "));
    // 改口：照旧打断重想
    verdict = async () => false;
    shell.push({ id: "c", text: "不对，先别保存" });
    await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "steered"), "c steered");
    assert.deepEqual(calls.slice(-2).map((c) => `${c.endpoint} ${c.mode ?? ""}`), ["session/cancel ", "session/prompt queue"]);
    send(endT(1, "aborted", userStop), stepT(2), mine("c"));
    await tick(20);
    // 拿不准（null）、出错：也照旧打断
    verdict = async () => null;
    shell.push({ id: "d", text: "换个颜色" });
    await until(() => shell.statuses.some((s) => s.id === "d" && s.phase === "steered"), "d steered");
    assert.equal(calls.filter((c) => c.endpoint === "session/cancel").length, 2);
    send(endT(2, "aborted", userStop), stepT(3), mine("d"));
    await tick(20);
    verdict = async () => { throw new Error("boom"); };
    shell.push({ id: "e", text: "再大一点" });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "steered"), "e steered");
    assert.equal(calls.filter((c) => c.endpoint === "session/cancel").length, 3);
  } finally {
    box.stop();
  }
});

test("quick: a whole sentence that starts with the half already put into the running task is still judged (复审 r5 1): 「给张三发你好，不对，发给李四」 starts over the step being thought; a real add-on goes to the judgment too and is a plain steer", async () => {
  const said = {
    P1: "给张三发你好", P2: "给张三发你好", W: "给张三发你好，不对，发给李四",
    Q1: "给王五发明天见", Q2: "给王五发明天见", X: "给王五发明天见，然后把文件也发过去",
  };
  const hearing = hearingOf(said);
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const judged = [];
  const addOnGate = async (_doing, words) => { judged.push(words); return !/不对/.test(words); };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen: createListening(), talkGate: async () => "go", addOnGate, log: () => {}, fetchImpl: shell.fetchImpl });
  const speak = async (id, wav) => { shell.push({ id, audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); await tick(10); };
  const cancels = () => calls.filter((c) => c.endpoint === "session/cancel").length;
  try {
    shell.push({ id: "a", text: "打开微信" });
    await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "started"), "a started");
    send(stepT(1), mine("a")); // 模型还在想这一步
    await tick(20);
    // 说的时候半句已经插进去了；整句是它开头、后面改口：问决策模型，判了改口就打断重想
    await speak("b", "P1");
    await speak("b", "P2");
    await until(() => calls.some((c) => c.endpoint === "session/prompt" && String(c.requestId).startsWith("b~o")), "b steered while talking");
    shell.push({ id: "b", audio: "W" });
    await until(() => shell.statuses.some((x) => x.id === "b" && x.phase === "steered"), "b steered");
    // the half is asked too before it goes in (另一件 is not put in, 12-21); the whole sentence again (its words differ)
    assert.deepEqual(judged, ["给张三发你好", "给张三发你好，不对，发给李四"], "the whole sentence was not judged");
    assert.equal(cancels(), 1, "the step was not stopped");
    assert.deepEqual(calls.slice(-2).map((c) => `${c.endpoint} ${c.mode ?? ""}`), ["session/cancel ", "session/prompt queue"]);
    send(endT(1, "aborted", userStop), stepT(2), mine("b"));
    await tick(20);
    // 真正的补充：也问决策模型，判了补充就不打断
    await speak("c", "Q1");
    await speak("c", "Q2");
    await until(() => calls.some((c) => c.endpoint === "session/prompt" && String(c.requestId).startsWith("c~o")), "c steered while talking");
    shell.push({ id: "c", audio: "X" });
    await until(() => shell.statuses.some((x) => x.id === "c" && x.phase === "steered"), "c steered");
    assert.equal(judged.at(-1), "给王五发明天见，然后把文件也发过去");
    assert.equal(cancels(), 1, "an add-on stopped the step");
    assert.deepEqual([calls.at(-1).endpoint, calls.at(-1).mode], ["session/prompt", "steer"]);
  } finally {
    box.stop();
  }
});

test("quick: words about something else (the decision model's 另一件) stop the running task first and go as a new one (user 12-21); a correction still goes into it; an unsure or failed judgment steers as before", async () => {
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const judged = [];
  let verdict = async () => "other";
  const addOnGate = async (doing, words, _signal, latest) => { judged.push(`${doing} | ${words} | ${latest}`); return verdict(); };
  const withdraws = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, addOnGate, onWithdraw: (sid, on) => withdraws.push(`${sid} ${on}`), log: () => {}, fetchImpl: shell.fetchImpl });
  const cancels = () => calls.filter((c) => c.endpoint === "session/cancel").length;
  try {
    shell.push({ id: "a", text: "打开日历看看明天" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    // Acting (a desktop call in this step): before, any words were a plain steer into it, asked nothing.
    send(stepT(1), mine("a"), ev("assistant/message", { message: { content: [{ type: "text", text: "在打开日历。" }] } }), ev("tool/call", { turn: 1, name: "desktop" }));
    await tick(20);
    const creates = calls.filter((c) => c.endpoint === "session/create").length;
    shell.push({ id: "b", text: "今天天气怎么样" });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "started"), "b started as a new one");
    assert.deepEqual(judged, ["打开日历看看明天 | 今天天气怎么样 | 在打开日历。"], "asked with what the assistant said last");
    assert.ok(!shell.statuses.some((s) => s.id === "b" && s.phase === "steered"), "not put into the running task");
    assert.equal(cancels(), 1, "the running task stopped first");
    const cut = calls.findIndex((c) => c.endpoint === "session/cancel");
    const asked = calls.findIndex((c) => c.endpoint === "session/prompt" && c.requestId === "b");
    assert.ok(cut >= 0 && asked > cut, "stopped before the new words went");
    assert.notEqual(calls[asked].mode, "steer");
    assert.equal(calls.filter((c) => c.endpoint === "session/create").length, creates + 1, "a new session, not the stopped one");
    assert.deepEqual(withdraws, ["s1 true"], "the pointer does not say it was stopped for doing it wrong");
    assert.ok(!shell.statuses.some((s) => s.id === "a" && s.phase === "failed"), "no 停下了 for the one set aside");
    // A correction of the one now running: still goes into it (acting: a plain steer, nothing stopped).
    send(stepT(2), mine("b"), ev("tool/call", { turn: 2, name: "desktop" }));
    await tick(20);
    verdict = async () => false;
    shell.push({ id: "c", text: "不对，是明天的天气" });
    await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "steered"), "c steered");
    assert.equal(cancels(), 1);
    assert.deepEqual([calls.at(-1).endpoint, calls.at(-1).mode], ["session/prompt", "steer"]);
    // Unsure (null), the gate throwing: steered as before.
    verdict = async () => null;
    shell.push({ id: "d", text: "顺便看看后天" });
    await until(() => shell.statuses.some((s) => s.id === "d" && s.phase === "steered"), "d steered");
    verdict = async () => { throw new Error("boom"); };
    shell.push({ id: "e", text: "看看风大不大" });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "steered"), "e steered");
    assert.equal(cancels(), 1);
  } finally {
    box.stop();
  }
});

test("quick: words that add on (acting) or ask about the running task (问问这件事, thinking) do not stop it, nor start it over; a judgment that does not come in ADD_ON_WAIT_MS steers as before", async () => {
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  let verdict = async () => true;
  const addOnGate = async () => verdict();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, addOnGate, log: () => {}, fetchImpl: shell.fetchImpl });
  const cancels = () => calls.filter((c) => c.endpoint === "session/cancel").length;
  try {
    shell.push({ id: "a", text: "查一下明天北京的天气" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    send(stepT(1), mine("a"), ev("tool/call", { turn: 1, name: "desktop" }));
    await tick(20);
    // 补充 while acting: a plain steer
    shell.push({ id: "b", text: "然后发给张三" });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "steered"), "b steered");
    assert.equal(cancels(), 0);
    assert.deepEqual([calls.at(-1).endpoint, calls.at(-1).mode], ["session/prompt", "steer"]);
    // 问问这件事 while thinking: not stopped, not started over
    send(stepT(1)); // the next step of the same turn: thinking
    await tick(20);
    verdict = async () => "ask";
    shell.push({ id: "c", text: "后天呢" });
    await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "steered"), "c steered");
    assert.equal(cancels(), 0, "a question about it stopped or restarted it");
    assert.deepEqual([calls.at(-1).endpoint, calls.at(-1).mode], ["session/prompt", "steer"]);
    // no answer in time: steered as before (thinking: started over), not held up
    verdict = () => new Promise(() => {});
    const t0 = Date.now();
    shell.push({ id: "d", text: "换成上海" });
    await until(() => shell.statuses.some((s) => s.id === "d" && s.phase === "steered"), "d steered");
    assert.ok(Date.now() - t0 < 2000, "waited too long for the judgment");
    assert.ok(!shell.statuses.some((s) => s.id === "d" && s.phase === "started"));
  } finally {
    box.stop();
  }
});

test("quick: after setting the running task aside, the new words never go back into its session — not even when its stopped turn ends first and the follow check would say so", async () => {
  const shell = fakeShell([]);
  const { dsh, calls, send, hold } = streamingDsh();
  const judgedFollow = [];
  const judge = async (q) => { judgedFollow.push(q.text); return { follow: true, by: "dm", p: 0.3 }; };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, judge, addOnGate: async () => "other", log: () => {}, fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "a", text: "打开日历看看明天" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    send(stepT(1), mine("a"), ev("tool/call", { turn: 1, name: "desktop" }));
    await tick(20);
    const creates = calls.filter((c) => c.endpoint === "session/create").length;
    // dsh ends the stopped turn inside session/cancel
    hold("session/cancel", async () => { send(endT(1, "aborted", userStop)); await tick(30); });
    shell.push({ id: "b", text: "今天天气怎么样" });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "started"), "b started");
    assert.deepEqual(judgedFollow, [], "the follow check ran after setting it aside");
    assert.equal(calls.filter((c) => c.endpoint === "session/create").length, creates + 1, "a new session expected");
    assert.equal(shell.statuses.find((s) => s.id === "b" && s.phase === "started").follow, undefined);
    assert.ok(!shell.statuses.some((s) => s.id === "a" && (s.phase === "failed" || s.phase === "done")), "the one set aside reported an end");
  } finally {
    box.stop();
  }
});

test("quick: the one set aside is nobody's last one — the new one taken back with Esc leaves nothing to carry on from, and the stop button does not go to it", async () => {
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const judgedFollow = [];
  const judge = async (q) => { judgedFollow.push(q.asks.join("；")); return { follow: true, by: "dm", p: 0.9 }; };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, judge, addOnGate: async () => "other", log: () => {}, fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "a", text: "打开日历看看明天" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    send(stepT(1), mine("a"), ev("tool/call", { turn: 1, name: "desktop" }));
    await tick(20);
    shell.push({ id: "b", text: "今天天气怎么样" });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "started"), "b started");
    shell.push({ id: "b", stop: true, back: true });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "filled"), "b taken back");
    const cancels = calls.filter((c) => c.endpoint === "session/cancel").length;
    shell.push({ id: "x", stop: true }); // the stop button: nothing runs now
    await tick(30);
    assert.equal(calls.filter((c) => c.endpoint === "session/cancel").length, cancels, "stopped the one set aside again");
    shell.push({ id: "c", text: "打开备忘录" });
    await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "started"), "c started");
    assert.deepEqual(judgedFollow, [], "carried on from the one set aside");
    assert.equal(shell.statuses.find((s) => s.id === "c" && s.phase === "started").follow, undefined);
  } finally {
    box.stop();
  }
});

test("quick: while still talking, words about something else are not put into the running task; the whole sentence (asked once) stops it and starts anew", async () => {
  const said = { P1: "今天天气怎么样", P2: "今天天气怎么样", W: "今天天气怎么样" };
  const hearing = hearingOf(said);
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const judged = [];
  const addOnGate = async (_doing, words) => { judged.push(words); return "other"; };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen: createListening(), talkGate: async () => "go", addOnGate, log: () => {}, fetchImpl: shell.fetchImpl });
  const speak = async (id, wav) => { shell.push({ id, audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); await tick(10); };
  try {
    shell.push({ id: "a", text: "打开日历看看明天" });
    await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "started"), "a started");
    send(stepT(1), mine("a"), ev("tool/call", { turn: 1, name: "desktop" }));
    await tick(20);
    await speak("b", "P1");
    await speak("b", "P2");
    await until(() => judged.length === 1, "judged while talking");
    await tick(20);
    assert.ok(!calls.some((c) => c.endpoint === "session/prompt" && String(c.requestId).startsWith("b~o")), "put into the running task while talking");
    shell.push({ id: "b", audio: "W" });
    await until(() => shell.statuses.some((x) => x.id === "b" && x.phase === "started"), "b started");
    assert.equal(judged.length, 1, "the same words were asked again");
    assert.equal(calls.filter((c) => c.endpoint === "session/cancel").length, 1);
    assert.ok(!shell.statuses.some((x) => x.id === "b" && x.phase === "steered"));
  } finally {
    box.stop();
  }
});

test("quick: done carries answer for a question asked (kind 要读回, even after looking at the screen), or with no work on the computer when the kind is not known; not for one thing done", async () => {
  const run = async (kind, events) => {
    const shell = fakeShell([]);
    const { dsh, send } = streamingDsh();
    const kindGate = async () => (kind ? { early: false, choice: kind } : null);
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, kindGate, log: () => {}, fetchImpl: shell.fetchImpl });
    try {
      shell.push({ id: "a", text: "明天什么日子" });
      await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
      await tick(10);
      send(stepT(1), mine("a"), ...events, endT(1, "completed"));
      await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "done"), "a done");
      return shell.statuses.find((s) => s.id === "a" && s.phase === "done");
    } finally {
      box.stop();
    }
  };
  const line = (text) => ev("assistant/message", { message: { content: [{ type: "text", text }] } });
  const looked = [ev("tool/call", { turn: 1, name: "desktop", callId: "d1" }), line("明天是 12 月 22 日，冬至。")];
  const plain = [line("明天是 12 月 22 日，冬至。")];
  let done = await run("要读回", looked);
  assert.equal(done.answer, true);
  assert.equal(done.acted, true);
  assert.equal(done.reply, "明天是 12 月 22 日，冬至。");
  done = await run("做一件事", plain);
  assert.equal(done.answer, undefined, "one thing done: its closing words are not an answer");
  done = await run(null, plain);
  assert.equal(done.answer, true, "kind not known, nothing worked: an answer");
  done = await run(null, looked);
  assert.equal(done.answer, undefined, "kind not known, the computer worked: not");
  done = await run("好几件事", plain);
  assert.equal(done.answer, true);
});

test("quick: a restart whose words did not go in ends the stopped turn as usual; after the stop button no turn is carried on", async () => {
  // The words did not go in after the cancel: the task ends with the stopped turn (no waiting 30 minutes).
  {
    const shell = fakeShell([]);
    const { dsh, send, fail } = streamingDsh();
    const restarts = [];
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, onRestart: (sid, on) => restarts.push(`${sid} ${on}`), log: () => {}, fetchImpl: shell.fetchImpl });
    try {
      shell.push({ id: "a", text: "打开飞书看报销表" });
      await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
      send(stepT(1), mine("a"));
      await tick(20);
      fail("session/prompt");
      shell.push({ id: "c", text: "看最新的" });
      await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "failed"), "c failed");
      assert.deepEqual(restarts, ["s1 true", "s1 false"]);
      send(endT(1, "aborted", userStop));
      await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "failed"), "a ended");
      assert.equal(shell.statuses.find((s) => s.id === "a" && s.phase === "failed").error, "停下了");
    } finally {
      box.stop();
    }
  }
  // The user stops after a restart: that stop ends the task; a later steer does not restart.
  {
    const shell = fakeShell([]);
    const { dsh, calls, send } = streamingDsh();
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {}, fetchImpl: shell.fetchImpl });
    try {
      shell.push({ id: "a", text: "打开飞书看报销表" });
      await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
      send(stepT(1), mine("a"));
      await tick(20);
      shell.push({ id: "c", text: "看最新的" });
      await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "steered"), "c steered");
      shell.push({ id: "s", stop: true });
      await until(() => calls.filter((x) => x.endpoint === "session/cancel").length === 2, "stopped");
      shell.push({ id: "d", text: "再看一下" });
      await until(() => shell.statuses.some((s) => s.id === "d" && s.phase === "steered"), "d steered");
      assert.equal(calls.filter((x) => x.endpoint === "session/cancel").length, 2, "no restart after the stop");
      send(endT(1, "aborted", userStop));
      await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "failed"), "a ended by the stop");
      assert.equal(shell.statuses.find((s) => s.id === "a" && s.phase === "failed").error, "停下了");
    } finally {
      box.stop();
    }
  }
});

test("quick: a restart whose stopped turn ended before its words failed to go in ends the task at once; a stop pressed while the step is cut sends no words (review b2771d37)", async () => {
  // turn/end of the cut turn first (carried on), then the prompt fails: the task ends with that turn, not after 30 minutes.
  {
    const shell = fakeShell([]);
    const { dsh, send, fail, hold } = streamingDsh();
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {}, fetchImpl: shell.fetchImpl });
    try {
      shell.push({ id: "a", text: "打开飞书看报销表" });
      await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
      send(stepT(1), mine("a"));
      await tick(20);
      hold("session/prompt", async () => { send(endT(1, "aborted", userStop)); await tick(30); });
      fail("session/prompt");
      shell.push({ id: "c", text: "看最新的" });
      await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "failed"), "c failed");
      await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "failed"), "a ended at once");
      assert.equal(shell.statuses.find((s) => s.id === "a" && s.phase === "failed").error, "停下了");
    } finally {
      box.stop();
    }
  }
  // The stop button while the step is being cut: the words are not queued after the stop.
  {
    const shell = fakeShell([]);
    const { dsh, calls, send, hold } = streamingDsh();
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {}, fetchImpl: shell.fetchImpl });
    try {
      shell.push({ id: "a", text: "打开飞书看报销表" });
      await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
      send(stepT(1), mine("a"));
      await tick(20);
      hold("session/cancel", async () => { shell.push({ id: "s", stop: true }); await until(() => calls.filter((x) => x.endpoint === "session/cancel").length === 2, "the stop's cancel"); });
      shell.push({ id: "c", text: "看最新的" });
      await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "failed"), "c not sent");
      assert.equal(shell.statuses.find((s) => s.id === "c" && s.phase === "failed").error, "停下了");
      assert.equal(calls.filter((x) => x.endpoint === "session/prompt" && x.requestId === "c").length, 0, "words queued after the stop");
      send(endT(1, "aborted", userStop));
      await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "failed"), "a ended by the stop");
    } finally {
      box.stop();
    }
  }
});

test("quick 一直听: each pause is judged first — held words do not start anything, useful words start the turn with what was heard; 「停」 drops the turn and the recording; Esc hears it into the input without sending", async () => {
  const said = { H1: "嗯那个", H2: "嗯那个", G1: "嗯那个打开微信给张三", G2: "嗯那个打开微信给张三", S1: "嗯那个打开微信给张三停", S2: "嗯那个打开微信给张三停", F: "给李四发明天见" };
  const hearing = hearingOf(said);
  const listen = createListening();
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const judged = [];
  const talkGate = async (piece, ctx) => { judged.push([piece, ctx.doing]); return /停/.test(piece) ? "stop" : /张三/.test(piece) ? "go" : "hold"; };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen, talkGate, log: () => {}, fetchImpl: shell.fetchImpl });
  const speak = async (wav) => { shell.push({ id: "v", audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); await tick(10); };
  try {
    await speak("H1");
    await speak("H2");
    await tick(20);
    assert.deepEqual(judged.at(-1), ["嗯那个", ""]);
    assert.equal(prompts(dsh).length, 0, "held words started a turn");
    await speak("G1");
    await speak("G2");
    await until(() => prompts(dsh).length === 1, "started with the useful words");
    assert.deepEqual(judged.at(-1), ["打开微信给张三", ""], "only the new words are judged");
    await speak("S1");
    await speak("S2");
    await until(() => shell.statuses.some((x) => x.id === "v" && x.phase === "dropped"), "dropped");
    assert.ok(dsh.calls.some((c) => c.endpoint === "session/cancel"), "the turn started while talking was not stopped");
    // the late whole recording is not sent
    shell.push({ id: "v", audio: "S2" });
    await tick(30);
    assert.ok(!shell.statuses.some((x) => x.id === "v" && x.phase === "started"));
    // Esc: heard into the input, nothing sent
    const before = prompts(dsh).length;
    shell.push({ id: "f", audio: "F", fill: true });
    await until(() => shell.statuses.some((x) => x.id === "f" && x.phase === "filled"), "filled");
    assert.equal(shell.statuses.find((x) => x.id === "f" && x.phase === "filled").text, "给李四发明天见");
    assert.equal(prompts(dsh).length, before, "Esc sent it");
  } finally {
    box.stop();
  }
});

test("quick 一直听: while the last task runs, a useful pause in a new recording goes into it at once; the whole sentence, the same, is not sent again", async () => {
  const said = { P1: "改成后天", P2: "改成后天", W: "改成后天" };
  const hearing = hearingOf(said);
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const talkGate = async () => "go";
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen: createListening(), talkGate, log: () => {}, fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "a", text: "给张三发明天开会" });
    await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "started"), "a started");
    send(stepT(1), mine("a"), ev("tool/call", { turn: 1, name: "desktop" }));
    await tick(20);
    for (const wav of ["P1", "P2"]) { shell.push({ id: "b", audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); await tick(10); }
    await until(() => calls.some((c) => c.endpoint === "session/prompt" && String(c.requestId).startsWith("b~o")), "steered while talking");
    const n = calls.filter((c) => c.endpoint === "session/prompt").length;
    shell.push({ id: "b", audio: "W" });
    await until(() => shell.statuses.some((x) => x.id === "b" && x.phase === "steered"), "b steered");
    assert.equal(calls.filter((c) => c.endpoint === "session/prompt").length, n, "sent twice");
  } finally {
    box.stop();
  }
});

test("quick 撤回: Esc just after the release stops the turn it started and puts the words in the input (no end reported); said 「算了」 at the end is dropped the same way; too late (steered) is only logged", async () => {
  const said = { A: "给张三发明天开会", B: "打开微信给李四发你好，算了", C: "改成后天" };
  const hearing = hearingOf(said);
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const logs = [];
  const dropGate = async (text) => /算了$/.test(text);
  const withdraws = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, dropGate, onWithdraw: (sid, on) => withdraws.push(`${sid} ${on}`), log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "a", audio: "A" });
    await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "started"), "a started");
    shell.push({ id: "a", stop: true, back: true });
    await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "filled"), "a filled");
    assert.equal(shell.statuses.find((x) => x.id === "a" && x.phase === "filled").text, "给张三发明天开会");
    assert.ok(calls.some((c) => c.endpoint === "session/cancel"), "the turn it started was not stopped");
    // 撤回停下的那一轮：先告诉宿主（做法不因此记失败）
    assert.ok(withdraws.some((w) => w.endsWith(" true")), "the stop was not reported as a take-back");
    send(mine("a"), endT(1, "aborted", { reason: { kind: "user" } }));
    await tick(30);
    assert.ok(!shell.statuses.some((x) => x.id === "a" && (x.phase === "failed" || x.phase === "done")), "the taken-back turn reported its end");
    // 「算了」 at the end: not done
    const cancels = calls.filter((c) => c.endpoint === "session/cancel").length;
    shell.push({ id: "b", audio: "B" });
    await until(() => shell.statuses.some((x) => x.id === "b" && x.phase === "dropped"), "b dropped");
    assert.equal(shell.statuses.find((x) => x.id === "b" && x.phase === "dropped").text, "不做了");
    const started = shell.statuses.some((x) => x.id === "b" && x.phase === "started");
    if (started) assert.ok(calls.filter((c) => c.endpoint === "session/cancel").length > cancels, "started and not stopped");
    // a new one runs, a steer into it cannot be taken back
    shell.push({ id: "d", text: "给王五发明天开会" });
    await until(() => shell.statuses.some((x) => x.id === "d" && x.phase === "started"), "d started");
    send(stepT(1), mine("d"), ev("tool/call", { turn: 1, name: "desktop" }));
    await tick(20);
    shell.push({ id: "c", audio: "C" });
    await until(() => shell.statuses.some((x) => x.id === "c" && x.phase === "steered"), "c steered");
    shell.push({ id: "c", stop: true, back: true });
    await until(() => logs.some((l) => /c: taken back too late/.test(l)), "too late logged");
    assert.ok(!shell.statuses.some((x) => x.id === "c" && x.phase === "filled"));
  } finally {
    box.stop();
  }
});

test("quick 叫停 (user 12-21): while a task runs, a short sentence the take-back check calls a drop stops it like the stop button and is not steered; not a drop, or no answer in time, is steered as usual; a late drop for the short one still stops it; while a question is open it is an answer, never a stop", async () => {
  const said = { K: "快一点", T: "停下", S: "停。", Q: "不要", L: "把刚才那个文件也一起发过去吧，算了", W: "等等" };
  const hearing = hearingOf(said);
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const logs = [];
  let late = null; // 「停下」: the check answers only when the test says so (after the wait is over)
  const gated = [];
  const doings = new Map();
  const dropGate = async (text, _signal, doing) => {
    gated.push(text);
    doings.set(text, doing);
    if (text === "停下") return new Promise((resolve) => { late = resolve; });
    if (text === "等等") return new Promise(() => {}); // never answers
    if (/算了$/.test(text)) return "back";
    return /^(停|不要)/.test(text);
  };
  // the answer is judged slower than the take-back check: the drop is in before the answer would go
  const pickAnswer = async () => { await tick(30); return null; };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, dropGate, pickAnswer, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  const cancels = () => calls.filter((c) => c.endpoint === "session/cancel").length;
  const steers = (rid) => calls.filter((c) => c.endpoint === "session/prompt" && c.requestId === rid).length;
  const running = async (rid, turn) => {
    shell.push({ id: rid, text: "打开 2048 一直玩" });
    await until(() => shell.statuses.some((x) => x.id === rid && x.phase === "started"), `${rid} started`);
    send(stepT(turn), mine(rid), ev("tool/call", { turn, name: "desktop" }));
    await tick(20);
  };
  try {
    await running("a", 1);
    // not a drop: steered, nothing stopped
    let n = cancels();
    shell.push({ id: "k", audio: "K" });
    await until(() => shell.statuses.some((x) => x.id === "k" && x.phase === "steered"), "k steered");
    assert.equal(cancels(), n, "a plain short steer stopped the task");
    assert.equal(steers("k"), 1);
    // no answer in time: steered as usual
    shell.push({ id: "t", audio: "T" });
    await tick(1400);
    await until(() => shell.statuses.some((x) => x.id === "t" && x.phase === "steered"), "t steered");
    assert.equal(cancels(), n, "a check without an answer stopped the task");
    assert.ok(logs.some((l) => /t: no answer from the take-back check in time/.test(l)), logs.join(" | "));
    // ...and its answer coming late, a drop: the task stops (once), the box says 停下了
    late(true);
    await until(() => shell.statuses.some((x) => x.id === "t" && x.phase === "dropped"), "t dropped");
    assert.equal(shell.statuses.find((x) => x.id === "t" && x.phase === "dropped").text, "停下了");
    assert.equal(shell.statuses.find((x) => x.id === "t" && x.phase === "dropped").stopped, "said", "the box goes");
    assert.equal(cancels(), n + 1, "the late drop did not stop the task");
    send(endT(1, "aborted", userStop));
    await tick(30);

    // a drop: stopped like the stop button, before anything is steered in
    await running("b", 2);
    n = cancels();
    shell.push({ id: "s", audio: "S" });
    await until(() => shell.statuses.some((x) => x.id === "s" && x.phase === "dropped"), "s dropped");
    assert.equal(shell.statuses.find((x) => x.id === "s" && x.phase === "dropped").text, "停下了");
    assert.equal(shell.statuses.find((x) => x.id === "s" && x.phase === "dropped").stopped, "said", "the box goes");
    assert.equal(cancels(), n + 1, "not stopped exactly once");
    assert.equal(steers("s"), 0, "the stop went in as a steer");
    assert.ok(!shell.statuses.some((x) => x.id === "s" && x.phase === "steered"));
    assert.ok(logs.some((l) => /s: said to stop the running task/.test(l)), logs.join(" | "));
    assert.equal(gated.filter((t) => t === "停。").length, 1, "asked twice");
    // the check is told what is being done (taking back a part or changing it is not a stop)
    assert.equal(doings.get("停。"), "打开 2048 一直玩");
    send(endT(2, "aborted", userStop));
    await until(() => shell.statuses.some((x) => x.id === "b" && x.phase === "failed"), "b ended");
    assert.equal(shell.statuses.find((x) => x.id === "b" && x.phase === "failed").error, "停下了");

    // a long one that only takes back its own words: not handed over, the task goes on
    await running("c", 3);
    n = cancels();
    shell.push({ id: "l", audio: "L" });
    await until(() => logs.some((l) => /l: took back this sentence only/.test(l)), "l judged");
    await tick(20);
    assert.equal(cancels(), n, "a long add-on taken back stopped the task");
    assert.equal(steers("l"), 0);

    // a question is open: the words answer it — the take-back check, back first and a drop, neither swallows the answer nor stops anything
    const question = { id: "q1", question: "继续吗？", header: "确认", options: [{ label: "继续" }, { label: "不继续" }], intent: { kind: "choice" } };
    const r = { agent: { session: { id: "s1" } }, questions: [question], signal: new AbortController().signal };
    const asked = box.ask(r, () => new Promise(() => {}));
    await until(() => shell.statuses.some((x) => x.phase === "ask"), "asked in the box");
    const askId = shell.statuses.filter((x) => x.phase === "ask").at(-1).ask.id;
    n = cancels();
    shell.push({ id: "q", audio: "Q", ask: askId });
    assert.deepEqual(await asked, { answers: [{ id: "q1", selected: [], custom: "不要" }] });
    await until(() => shell.statuses.some((x) => x.id === "q" && x.phase === "answered"), "q answered");
    assert.ok(!shell.statuses.some((x) => x.id === "q" && x.phase === "dropped"), "the answer was swallowed");
    await until(() => logs.some((l) => /q: taken back too late/.test(l)), "q judged");
    assert.equal(cancels(), n, "an answer was taken as a stop");

    // the stop button while the check is awaited: nothing is steered or started for the words afterwards
    shell.push({ id: "w", audio: "W" });
    await until(() => gated.includes("等等"), "w asked");
    await tick(20);
    shell.push({ id: "w", stop: true });
    await until(() => cancels() === n + 1, "c stopped");
    await tick(1300);
    await until(() => shell.statuses.some((x) => x.id === "w" && x.phase === "failed"), "w ended");
    assert.equal(shell.statuses.find((x) => x.id === "w" && x.phase === "failed").error, "停下了");
    assert.equal(steers("w"), 0, "the words went in after the stop");
    assert.ok(!shell.statuses.some((x) => x.id === "w" && (x.phase === "started" || x.phase === "steered")));
  } finally {
    box.stop();
  }
});

test("quick 叫停 (user 12-21): the model's turn is over but its background run goes on — a short sentence judged a drop stops the background, not handed to the model; not a drop or no answer in time goes to the model as usual; without a background nothing waits", async () => {
  const said = { S: "停。", K: "再来一局", T: "停下", N: "停", X: "别玩了", Y: "等一下" };
  const hearing = hearingOf(said);
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const logs = [];
  const gated = [];
  let lateX = null;
  const dropGate = async (text) => {
    gated.push(text);
    if (text === "停下" || text === "等一下") return new Promise(() => {}); // never answers
    if (text === "别玩了") return new Promise((resolve) => { lateX = resolve; });
    return /^停/.test(text);
  };
  const bg = new Set(["s1"]);
  const stopped = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, dropGate, hasBackground: (sid) => bg.has(sid), stopBackground: (sid) => { stopped.push(sid); bg.delete(sid); }, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  const sent = (rid) => calls.filter((c) => c.endpoint === "session/prompt" && c.requestId === rid).length;
  const ended = async (rid, turn) => {
    await until(() => shell.statuses.some((x) => x.id === rid && x.phase === "started"), `${rid} started`);
    send(stepT(turn), mine(rid), endT(turn, "completed"));
    await until(() => shell.statuses.some((x) => x.id === rid && (x.phase === "done" || x.phase === "failed")), `${rid} ended`);
  };
  try {
    shell.push({ id: "a", text: "打开 2048 一直玩" });
    await ended("a", 1);
    // not a drop: a new message to the model, the background left alone
    shell.push({ id: "k", audio: "K" });
    await ended("k", 2);
    assert.equal(sent("k"), 1);
    assert.deepEqual(stopped, []);
    // no answer in time: to the model as usual
    shell.push({ id: "t", audio: "T" });
    await tick(1400);
    await ended("t", 3);
    assert.deepEqual(stopped, []);
    assert.ok(logs.some((l) => /t: no answer from the take-back check in time; handing it on/.test(l)), logs.join(" | "));
    // a drop: the background stops, the box says 停下了, nothing goes to the model, no turn is cancelled
    const cancels = calls.filter((c) => c.endpoint === "session/cancel").length;
    shell.push({ id: "s", audio: "S" });
    await until(() => shell.statuses.some((x) => x.id === "s" && x.phase === "dropped"), "s dropped");
    assert.equal(shell.statuses.find((x) => x.id === "s" && x.phase === "dropped").text, "停下了");
    assert.deepEqual(stopped, ["s1"]);
    assert.equal(sent("s"), 0, "the stop went to the model");
    assert.equal(calls.filter((c) => c.endpoint === "session/cancel").length, cancels);

    // the turn ends while the check is awaited, the background goes on: judged a drop, the background stops
    bg.add("s1");
    shell.push({ id: "e", text: "打开 2048 一直玩" });
    await until(() => shell.statuses.some((x) => x.id === "e" && x.phase === "started"), "e started");
    send(stepT(4), mine("e"), ev("tool/call", { turn: 4, name: "desktop" }));
    await tick(20);
    shell.push({ id: "x", audio: "X" });
    await until(() => lateX !== null, "x asked");
    send(endT(4, "completed"));
    await until(() => shell.statuses.some((x) => x.id === "e" && (x.phase === "done" || x.phase === "failed")), "e ended");
    lateX(true);
    await until(() => shell.statuses.some((x) => x.id === "x" && x.phase === "dropped"), "x dropped");
    assert.deepEqual(stopped, ["s1", "s1"], "the background was left running");
    assert.equal(sent("x"), 0);

    // the stop button while the check is awaited (background only): the background stops, nothing goes to the model
    bg.add("s1");
    shell.push({ id: "y", audio: "Y" });
    await until(() => gated.includes("等一下"), "y asked");
    await tick(20);
    shell.push({ id: "y", stop: true });
    await tick(1300);
    await until(() => shell.statuses.some((x) => x.id === "y" && x.phase === "failed"), "y ended");
    assert.equal(shell.statuses.find((x) => x.id === "y" && x.phase === "failed").error, "停下了");
    assert.deepEqual(stopped, ["s1", "s1", "s1"]);
    assert.equal(sent("y"), 0, "the words went to the model after the stop");
    // nothing in the background any more: 「停」 is handed to the model as before (the take-back check decides as usual)
    shell.push({ id: "n", audio: "N" });
    await tick(50);
    assert.deepEqual(stopped, ["s1", "s1", "s1"]);
    assert.ok(!logs.some((l) => /n: said to stop/.test(l)), logs.join(" | "));
  } finally {
    box.stop();
  }
});

test("quick 停止按钮 (user 12-21): the turn is over but its background run goes on — the box keeps the stop button (status background); pressed, the background stops and the box hears 停下了; when the run ends by itself the box lets go (background-end) and the button stops nothing", async () => {
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const bg = new Set(["s1"]);
  const stopped = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, hasBackground: (sid) => bg.has(sid), stopBackground: (sid) => { stopped.push(sid); bg.delete(sid); }, log: () => {}, fetchImpl: shell.fetchImpl });
  const phases = (rid) => shell.statuses.filter((x) => x.id === rid).map((x) => x.phase);
  try {
    shell.push({ id: "a", text: "打开 2048 一直玩" });
    await until(() => phases("a").includes("started"), "a started");
    send(stepT(1), mine("a"), endT(1, "completed"));
    await until(() => phases("a").includes("background"), "a background");
    assert.deepEqual(phases("a").slice(-2), ["done", "background"]);
    const cancels = calls.filter((c) => c.endpoint === "session/cancel").length;
    shell.push({ id: "a", stop: true });
    await until(() => phases("a").includes("dropped"), "a stopped");
    assert.equal(shell.statuses.find((x) => x.id === "a" && x.phase === "dropped").text, "停下了");
    assert.deepEqual(stopped, ["s1"]);
    assert.equal(calls.filter((c) => c.endpoint === "session/cancel").length, cancels, "a finished turn was cancelled");

    // ended by itself: the box lets go; a stop after that stops nothing
    bg.add("s1");
    shell.push({ id: "b", text: "接着玩" });
    await until(() => phases("b").includes("started"), "b started");
    send(stepT(2), mine("b"), endT(2, "completed"));
    await until(() => phases("b").includes("background"), "b background");
    bg.delete("s1");
    box.backgroundEnded("s1");
    await until(() => phases("b").includes("background-end"), "b let go");
    shell.push({ id: "b", stop: true });
    await tick(30);
    assert.deepEqual(stopped, ["s1"]);
    assert.ok(!phases("b").includes("dropped"));

    // no background: the end is reported as before, nothing more
    shell.push({ id: "c", text: "关掉 2048" });
    await until(() => phases("c").includes("started"), "c started");
    send(stepT(3), mine("c"), endT(3, "completed"));
    await until(() => phases("c").includes("done"), "c done");
    await tick(20);
    assert.ok(!phases("c").includes("background"));

    // the plugin goes away (dsh restart, hot reload) while a background run shows its stop button: the box lets go
    bg.add("s1");
    shell.push({ id: "d", text: "再玩一局" });
    await until(() => phases("d").includes("started"), "d started");
    send(stepT(4), mine("d"), endT(4, "completed"));
    await until(() => phases("d").includes("background"), "d background");
    box.stop();
    await until(() => phases("d").includes("background-end"), "d let go on stop");
  } finally {
    box.stop();
  }
});

test("quick 叫停: a stop pressed before a short sentence (the task not ended yet) does not swallow the sentence — only a stop pressed while the take-back check is awaited counts", async () => {
  const hearing = hearingOf({ K: "快一点" });
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const dropGate = async () => false;
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, dropGate, log: () => {}, fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "a", text: "打开 2048 一直玩" });
    await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "started"), "a started");
    send(stepT(1), mine("a"), ev("tool/call", { turn: 1, name: "desktop" }));
    await tick(20);
    shell.push({ id: "a", stop: true });
    await until(() => calls.some((c) => c.endpoint === "session/cancel"), "a stopped");
    // the turn has not ended yet: the new words come right after the stop
    shell.push({ id: "k", audio: "K" });
    await until(() => shell.statuses.some((x) => x.id === "k" && (x.phase === "steered" || x.phase === "failed")), "k handled");
    assert.ok(!shell.statuses.some((x) => x.id === "k" && x.phase === "failed"), "the sentence after the stop was swallowed");
    assert.equal(calls.filter((c) => c.endpoint === "session/prompt" && c.requestId === "k").length, 1);
  } finally {
    box.stop();
  }
});

test("take-back question (lib/talk-gate.js dropQuestion): with what is being done, the question carries it and says a part taken back or a changed ask is not a stop; without, as before", async () => {
  const { dropQuestion } = await import(join(PLUGIN, "lib/talk-gate.js"));
  const plain = dropQuestion("算了");
  assert.deepEqual(plain.state, { said: "算了" });
  assert.doesNotMatch(plain.questions.drop.instructions, /doing/);
  const doing = dropQuestion("停", { doing: "打开 2048 一直玩" });
  assert.deepEqual(doing.state, { doing: "打开 2048 一直玩", said: "停" });
  assert.match(doing.questions.drop.instructions, /助手正在做 doing 里的事/);
  assert.match(doing.questions.drop.instructions, /只撤掉其中一部分、改要求、改发给谁的，照做/);
  assert.equal(dropQuestion("  "), null);
});

test("take-back question: four answers (user 12-22) — 不用听了 ends listening only when sure of it, an operation on an app is no stop, the last sentence only with nothing worked on", async () => {
  const { dropQuestion, dropVerdict, DROP, END, END_DO, OPERATE, KEEP, TAKE, DROP_PAUSED, STOP_ONLY } = await import(join(PLUGIN, "lib/talk-gate.js"));
  const v = (choice, confidence, probabilities) => dropVerdict({ answers: { drop: { choice, confidence, ...(probabilities ? { probabilities } : {}) } } });
  assert.deepEqual([v(DROP, 0.95), v(END, 0.95), v(OPERATE, 0.95), v(KEEP, 0.95), v(DROP, 0.6)], [true, "end", false, false, false]);
  // Not to go on for certain, which way not: the task is stopped only when that itself is sure.
  assert.equal(v(END, 0.5, { [END]: 0.5, [DROP]: 0.45, [KEEP]: 0.05 }), "end");
  assert.equal(v(DROP, 0.7, { [DROP]: 0.7, [END]: 0.28 }), "end");
  assert.equal(v(DROP, 0.6, { [DROP]: 0.6, [TAKE]: 0.35 }), "back");
  assert.equal(v(TAKE, 0.95), "back");
  assert.equal(v(DROP, 0.83, { [DROP]: 0.83, [END]: 0.03, [KEEP]: 0.14 }), true, "nothing else to speak of: a stop");
  assert.equal(v(TAKE, 0.6, { [TAKE]: 0.6, [KEEP]: 0.4 }), false);
  // Nothing worked on: the microphone is closed only when that itself is sure; which way not is no matter then.
  const idle = (d, e, k = 0) => { const p = { [DROP]: d, [END]: e, [KEEP]: k }; const [choice, confidence] = Object.entries(p).sort((a, b) => b[1] - a[1])[0]; return dropVerdict({ answers: { drop: { choice, confidence, probabilities: p } } }, { idle: true }); };
  assert.deepEqual([idle(0.84, 0.16), idle(0.8, 0.12, 0.08), idle(0.7, 0.2, 0.1), idle(0.35, 0.65), idle(0.25, 0.75), idle(0.6, 0.2, 0.2)], [true, true, true, "back", "end", false]);
  // Stop listening and something to do: both close the microphone, so together they are sure of that; the sentence is handed on.
  for (const o of [{}, { idle: true }, { idle: true, listed: true }]) {
    const e = (p) => { const [choice, confidence] = Object.entries(p).sort((a, b) => b[1] - a[1])[0]; return dropVerdict({ answers: { drop: { choice, confidence, probabilities: p } } }, o); };
    assert.deepEqual([e({ [END_DO]: 0.95 }), e({ [END_DO]: 0.5, [END]: 0.4 }), e({ [END]: 0.5, [END_DO]: 0.45 }), e({ [END]: 0.95, [END_DO]: 0.05 }), e({ [END_DO]: 0.5, [KEEP]: 0.5 }), e({ [KEEP]: 0.6, [END_DO]: 0.4 }), e({ [DROP]: 0.95, [END_DO]: 0.05 })],
      ["end-do", "end-do", "end-do", "end", false, false, true], JSON.stringify(o));
  }
  const { withoutTargetNote, targetNote } = await import(join(PLUGIN, "lib/target.js"));
  const { MIC_OFF_NOTE } = await import(join(PLUGIN, "lib/talk-gate.js"));
  const noted = `别听了，放首歌\n[Qiao] ${MIC_OFF_NOTE}`;
  assert.deepEqual([noted, `${noted}\n[Qiao] ${targetNote({ name: "音乐" })}`].map(withoutTargetNote), ["别听了，放首歌", "别听了，放首歌"], "the host's lines are not the user's words");
  const both = dropQuestion("不用了", { doing: "玩 2048", over: true, paused: "微信放右边" });
  assert.deepEqual([both.state, Object.keys(both.questions.drop.criteria)], [{ just_ended: "玩 2048", paused: "微信放右边", said: "不用了" }, [KEEP, STOP_ONLY, DROP_PAUSED, END, END_DO, OPERATE]]);
  assert.equal(dropQuestion("不用了", { doing: "玩 2048", paused: "微信放右边" }).state.paused, undefined, "only what just stopped can be mistaken for it");
  const w = (choice) => dropVerdict({ answers: { drop: { choice, confidence: 0.95 } } }, { idle: true });
  assert.deepEqual([w(DROP_PAUSED), w(STOP_ONLY)], ["paused", true]);
  // What is paused is taken off the list only when that itself is sure; else only this sentence is nothing.
  const listed = (c, p) => dropVerdict({ answers: { drop: { choice: c, confidence: p[c], probabilities: p } } }, { idle: true, listed: c === DROP });
  assert.deepEqual([listed(DROP_PAUSED, { [DROP_PAUSED]: 0.6, [STOP_ONLY]: 0.35 }), listed(DROP, { [DROP]: 0.6, [END]: 0.35 }), listed(DROP, { [DROP]: 0.95 })], ["back", "back", true]);
  assert.deepEqual(Object.keys(dropQuestion("退出").questions.drop.criteria), [KEEP, DROP, END, END_DO, OPERATE]);
  assert.equal(dropQuestion("退出", { before: "关闭飞书" }).state.before, "关闭飞书");
  assert.equal(dropQuestion("退出", { doing: "玩 2048", before: "关闭飞书" }).state.before, undefined);
});

test("quick (user 12-22): 停 stops the task and says so (stopped: said); 不用听了 leaves it running (stopped: end); with nothing worked on, 停 is end and the check is told the last sentence", async () => {
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const asked = [];
  let later = 0;
  const dropGate = async (text, _signal, doing, before, over) => {
    asked.push({ text, doing, before, over });
    return text === "不用听了" || (text === "停" && !doing) ? "end" : text === "停下2048" || text === "停";
  };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: hearingOf({ B: "不用听了", C: "停下2048", D: "停", E: "停" }), cwd: "/q", mkdir: async () => {}, dropGate, log: () => {}, fetchImpl: shell.fetchImpl, now: () => Date.now() + later });
  const last = (id) => shell.statuses.filter((x) => x.id === id).at(-1);
  const cancels = () => calls.filter((c) => c.endpoint === "session/cancel").length;
  const prompts = () => calls.filter((c) => c.endpoint === "session/prompt").length;
  try {
    shell.push({ id: "a", text: "玩一下2048" });
    await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "started"), "a started");
    send(stepT(1), mine("a"), ev("tool/call", { turn: 1, name: "desktop" }));
    await tick(20);
    shell.push({ id: "b", audio: "B" });
    await until(() => last("b")?.phase === "dropped", "b dropped");
    assert.equal(last("b").stopped, "end");
    assert.deepEqual([cancels(), prompts()], [0, 1], "2048 goes on, nothing handed over");
    shell.push({ id: "c", audio: "C" });
    await until(() => last("c")?.phase === "dropped", "c dropped");
    assert.deepEqual([last("c").stopped, last("c").text], ["said", "停下了"]);
    await until(() => cancels() === 1, "stopped");
    send(endT(1, "aborted", { reason: { kind: "user" } }));
    await until(() => last("a")?.phase === "failed", "a over");
    shell.push({ id: "d", audio: "D" });
    await until(() => last("d")?.phase === "dropped", "d dropped");
    assert.equal(last("d").stopped, undefined, "said again just after: still about that task, listening goes on");
    const over = asked.find((x) => x.text === "停");
    assert.deepEqual([over.doing, over.over], ["玩一下2048", true]);
    later = 20_000;
    shell.push({ id: "e", audio: "E" });
    await until(() => last("e")?.phase === "dropped", "e dropped");
    assert.equal(last("e").stopped, "end");
    const idle = asked.filter((x) => x.text === "停").at(-1);
    assert.deepEqual([idle.doing || "", idle.over], ["", false]);
    assert.ok(idle.before, "the last sentence goes with it");
  } finally {
    box.stop();
  }
});

test("quick (review 12-22): 不用听了 put into the running task is taken back out of it; a longer one is not put in; 先不说了 from someone else does not close the microphone; its own round started early goes with it", async () => {
  const END = ["不用听了", "先不说了", "好了你不用再听我说话了"];
  const { MIC_OFF_NOTE } = await import(join(PLUGIN, "lib/talk-gate.js"));
  const { withoutTargetNote } = await import(join(PLUGIN, "lib/target.js"));
  const run = async ({ gates = {}, busy = true, said, halves = 0, end = "dropped", wait = 60 }) => {
    const shell = fakeShell([]);
    const { dsh, calls, send } = streamingDsh();
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: hearingOf({}), cwd: "/q", mkdir: async () => {}, listen: createListening(), log: () => {}, fetchImpl: shell.fetchImpl,
      awayGate: async () => ({ verdict: "go", choice: "x", confidence: 0.9 }), addOnGate: async () => "fix", dropGate: async (t) => { await tick(20); return END.includes(t) ? "end" : false; }, ...gates });
    try {
      if (busy) {
        shell.push({ id: "a", text: "玩一下2048" });
        await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "started"), "a started");
        send(stepT(1), mine("a"), ev("tool/call", { turn: 1, name: "desktop" }));
        await tick(20);
      }
      for (let i = 0; i < halves; i += 1) { shell.push({ id: "b", text: said, partial: true, talk: true }); await tick(40); }
      shell.push({ id: "b", text: said, talk: true, said: true });
      await until(() => shell.statuses.some((x) => x.id === "b" && x.phase === end), `b ${end}`);
      await tick(wait);
      const words = calls.filter((c) => c.endpoint === "session/prompt").map((c) => c.content.map((p) => p.text).join(""));
      return { end: shell.statuses.filter((x) => x.id === "b").at(-1), phases: shell.statuses.filter((x) => x.id === "b").map((x) => x.phase), words, cancels: calls.filter((c) => c.endpoint === "session/cancel").length };
    } finally {
      box.stop();
    }
  };
  const put = await run({ said: "不用听了", halves: 2, gates: { talkGate: async () => "go" } });
  assert.equal(put.end.stopped, "end");
  assert.equal(put.cancels, 0);
  assert.equal(put.words.length, 3, put.words.join(" | "));
  assert.equal(put.words[2], notWorkNote("不用听了"));
  const long = await run({ said: "好了你不用再听我说话了" });
  assert.deepEqual([long.end.stopped, long.words.length, long.cancels], ["end", 1, 0]);
  for (const busy of [true, false]) {
    const other = await run({ said: "先不说了", busy, gates: { awayGate: async () => ({ verdict: "away", choice: "不是对助手说的", confidence: 0.97 }) } });
    assert.deepEqual([other.end.stopped, other.words.length, other.cancels], [undefined, busy ? 1 : 0, 0]);
  }
  // Longer ones (12-22): a stop stops it at once, nothing put in; taking back only what was just added leaves it alone; judged late, taken back out.
  const at = (v, ms = 20) => ({ dropGate: async () => { await tick(ms); return v; } });
  const stop = await run({ said: "好了先停下别再往下弄这个东西了", gates: at(true) });
  assert.deepEqual([stop.end.stopped, stop.words.length, stop.cancels], ["said", 1, 1]);
  const goes = await run({ said: "我说完了你继续往下做就行了", gates: { ...at(true), addOnGate: async () => true }, end: "steered" });
  assert.deepEqual([goes.words.length, goes.cancels], [2, 0], "the two answers disagree: put in, not stopped");
  const back = await run({ said: "再帮我加一句谢谢，算了别加了", gates: at("back") });
  assert.deepEqual([back.end.text, back.end.stopped, back.words.length, back.cancels], ["不做了", undefined, 1, 0]);
  const lateBack = await run({ said: "再帮我加一句谢谢，算了别加了", gates: at("back", 600) });
  assert.deepEqual([lateBack.end.text, lateBack.words.length, lateBack.words[2], lateBack.cancels], ["不做了", 3, tookBackNote("再帮我加一句谢谢，算了别加了"), 0]);
  // Both in one sentence (12-22: 「不用听了，打开音乐放首歌」 only closed the microphone): it closes, the sentence is
  // handed on as it is, once, with a line that this part is seen to; what is worked on is not stopped.
  const BOTH = "不用听了，打开计算器算一下";
  const told = `${BOTH}\n[Qiao] ${MIC_OFF_NOTE}`;
  for (const [o, words] of [[{ busy: false, end: "started" }, [told]], [{ end: "steered" }, ["玩一下2048", told]]]) {
    const both = await run({ said: BOTH, gates: { dropGate: async () => "end-do" }, ...o });
    assert.deepEqual([both.phases.filter((p) => p === "talk-end").length, both.phases.includes("dropped"), both.cancels], [1, false, 0], o.end);
    assert.deepEqual(both.words, words, o.end);
    // Judged late: handed over by then (mostly without the line), the microphone still closes; not handed over again.
    const late = await run({ said: BOTH, gates: at("end-do", 600), ...o, wait: 700 });
    assert.deepEqual([late.phases.filter((p) => p === "talk-end").length, late.phases.includes("dropped"), late.words.map(withoutTargetNote), late.cancels], [1, false, [...words.slice(0, -1), BOTH], 0], `${o.end} late`);
  }
  // Someone else's: the microphone stays.
  const others = await run({ said: BOTH, busy: false, gates: { ...at("end-do"), awayGate: async () => ({ verdict: "away", choice: "不是对助手说的", confidence: 0.97 }) } });
  assert.deepEqual([others.phases.includes("talk-end"), others.words], [false, []]);
  // Its round started while it was being said: that round goes on with the whole sentence.
  const begun = await run({ said: BOTH, halves: 2, busy: false, gates: { dropGate: async () => "end-do", talkGate: async () => "go" }, end: "talk-end" });
  assert.deepEqual([begun.words.length, begun.cancels], [2, 0]);
  assert.ok(begun.words[1].endsWith(`\n[Qiao] ${MIC_OFF_NOTE}`));
  const own = await run({ said: "不用听了", halves: 2, busy: false, gates: { talkGate: async () => "go" } });
  assert.deepEqual([own.end.stopped, own.cancels], ["end", 1]);
});

test("quick: endStatus — the user's stop reads 停下了, another abort (signed out, unloaded) does not", () => {
  assert.equal(endStatus({ data: { reason: { kind: "aborted", reason: { kind: "user" } } } }, "", "").error, "停下了");
  assert.equal(endStatus({ data: { reason: { kind: "aborted", reason: { kind: "hook" } } } }, "", "").error, "没做完，被中断了");
});

test("quick 边说边做: the app the decision model picked while the user talks is told to the model when the turn starts; one picked only after that, in the next steer", async () => {
  const run = async (said, pick) => {
    const hearing = hearingOf(said);
    const listen = createListening();
    const shell = fakeShell([]);
    const dsh = fakeDsh();
    // like index.js: picked(name) before it opens, then the bundle id; the decision model only picks once 微信 is said
    const preopen = async (text, opts) => {
      const app = pick(text);
      if (!app) return null;
      opts.picked?.(app.name);
      return app.id;
    };
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen, preopen, log: () => {}, fetchImpl: shell.fetchImpl });
    const speak = async (wav) => { shell.push({ id: "w", audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); };
    return { dsh, box, speak };
  };
  const wechat = (text) => (/微信/.test(text) ? { id: "com.tencent.xinWeChat", name: "微信" } : null);
  const a = await run({ A1: "打开微信给张三", A2: "打开微信给张三" }, wechat);
  try {
    await a.speak("A1");
    await a.speak("A2");
    await until(() => prompts(a.dsh).length === 1, "started while talking");
    assert.equal(prompts(a.dsh)[0].content[0].text, earlyMessage("打开微信给张三", "微信"));
    assert.match(prompts(a.dsh)[0].content[0].text, /「微信」已经打开到最前面了/);
  } finally {
    a.box.stop();
  }
  const b = await run({ B1: "给张三发明天开会", B2: "给张三发明天开会", B3: "给张三发明天开会，用微信", B4: "给张三发明天开会，用微信" }, wechat);
  try {
    await b.speak("B1");
    await b.speak("B2");
    await until(() => prompts(b.dsh).length === 1, "started while talking");
    assert.equal(prompts(b.dsh)[0].content[0].text, earlyMessage("给张三发明天开会"), "nothing picked yet: no app in the first words");
    await b.speak("B3");
    await b.speak("B4");
    await until(() => prompts(b.dsh).length === 2, "steered");
    assert.equal(prompts(b.dsh)[1].content[0].text, progressMessage("给张三发明天开会，用微信", "微信"));
    assert.deepEqual(listenText(prompts(b.dsh)[1].content[0].text), { kind: "progress", heard: "给张三发明天开会，用微信" }, "the note is not taken for what the user said");
  } finally {
    b.box.stop();
  }
});

test("quick: fromBox knows the request ids the box sent into sessions (index.js marks those turns as quick-box turns)", async () => {
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {}, fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "r1", text: "打开微信" });
    await until(() => shell.statuses.some((s) => s.id === "r1" && s.phase === "started"), "started");
    assert.equal(box.fromBox("r1"), true);
    assert.equal(box.fromBox("someone-else"), false);
    assert.equal(box.fromBox(undefined), false);
  } finally {
    box.stop();
  }
});

test("spoken answer: the decision model's question numbers the options top to bottom; a pick needs 0.9; 自己的答案, low confidence, unknown keys, multi-select, plan review and nothing said do not pick", async () => {
  const { spokenAnswerQuestion, spokenAnswerPick, SPOKEN_PICK_MIN } = await import(join(PLUGIN, "lib/spoken-answer.js"));
  const question = { id: "q", question: "用哪个账号发？", options: [{ label: "工作号", description: "张三的" }, { label: "私人号" }] };
  const q = spokenAnswerQuestion(question, " 第二个 ");
  assert.deepEqual(Object.keys(q.questions.pick.criteria), ["第 1 个", "第 2 个", "自己的答案"]);
  assert.deepEqual(q.state.options, ["1. 工作号", "2. 私人号"]);
  assert.equal(q.state.user_said, "第二个");
  assert.equal(SPOKEN_PICK_MIN, 0.9);
  const ans = (choice, confidence) => ({ answers: { pick: { choice, confidence } } });
  assert.equal(spokenAnswerPick(ans("第 2 个", 0.99), q.options), "私人号");
  assert.equal(spokenAnswerPick(ans("第 2 个", 0.8), q.options), null);
  assert.equal(spokenAnswerPick(ans("自己的答案", 1), q.options), null);
  assert.equal(spokenAnswerPick(ans("第 3 个", 1), q.options), null);
  assert.equal(spokenAnswerPick(null, q.options), null);
  assert.equal(spokenAnswerQuestion({ ...question, multiSelect: true }, "第一个"), null);
  // 允许 / 不允许现在也按说的话判断（用户 12-21），见下面「spoken answer: approval」
  assert.notEqual(spokenAnswerQuestion({ ...question, intent: { kind: "approval" } }, "第一个"), null);
  // 看计划：说「可以」不能批准（选了「批准」就开始做，可能有外发）；照原话交（复审 b2771d37 后续 4）
  assert.equal(spokenAnswerQuestion({ ...question, intent: { kind: "plan-review" } }, "可以"), null);
  // 框上显示的选项：空名字的不算、最多 8 个，「第几个」两边一样（后续 6）
  const many = { ...question, options: [{ label: "" }, ...Array.from({ length: 10 }, (_, i) => ({ label: `选项${i + 1}` }))] };
  const mq = spokenAnswerQuestion(many, "第八个");
  assert.equal(mq.options.get("第 1 个"), "选项1");
  assert.equal(mq.options.size, 8);
  assert.equal(questionView(many).options.length, 8);
  assert.equal(questionView(many).options[0].label, "选项1");
  assert.equal(spokenAnswerQuestion({ ...question, options: [] }, "第一个"), null);
  assert.equal(spokenAnswerQuestion(question, "  "), null);
});

test("quick 边说边做: 「打开微信，打开QQ，打开备忘录」 opens each in the order said (one question at a time, the opened ones no longer choices); the model hears all of them; the whole sentence does not bring the first back to front", async () => {
  const APPS = [{ id: "app.wechat", name: "微信" }, { id: "app.qq", name: "QQ" }, { id: "app.notes", name: "备忘录" }];
  const said = { M1: "打开微信，打开QQ", M2: "打开微信，打开QQ", M3: "打开微信，打开QQ，打开备忘录", M4: "打开微信，打开QQ，打开备忘录", MF: "打开微信，打开QQ，打开备忘录。" };
  const hearing = hearingOf(said);
  const listen = createListening();
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const fronted = [];
  const calls = [];
  // like the decision model: the first named app not yet opened; at the end (no `opened`), the first app used
  const preopen = async (text, opts) => {
    calls.push({ text, opened: (opts.opened ?? []).map((a) => a.id), skip: typeof opts.skip === "function" });
    await tick(5);
    const left = APPS.filter((a) => text.includes(a.name) && !(opts.opened ?? []).some((o) => o.id === a.id));
    const app = opts.opened?.length ? left[0] : APPS.find((a) => text.includes(a.name));
    if (!app || !opts.still?.()) return null;
    if (opts.skip?.(app)) return app.id;
    opts.picked?.(app.name);
    fronted.push(app.name);
    return app.id;
  };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen, preopen, log: () => {}, fetchImpl: shell.fetchImpl });
  const speak = async (wav) => { shell.push({ id: "m", audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); await tick(40); };
  try {
    await speak("M1");
    await until(() => fronted.length === 2, `微信 and QQ while talking: ${fronted}`);
    assert.deepEqual(fronted, ["微信", "QQ"]);
    await speak("M2");
    await until(() => prompts(dsh).length === 1, "started while talking");
    assert.match(prompts(dsh)[0].content[0].text, /「微信」「QQ」都已经打开了，最前面的是「QQ」/);
    await speak("M3");
    await until(() => fronted.length === 3, "备忘录");
    await speak("M4");
    await until(() => prompts(dsh).length === 2, "steered");
    assert.equal(prompts(dsh)[1].content[0].text, progressMessage("打开微信，打开QQ，打开备忘录", ["备忘录"]));
    assert.ok(calls.filter((c) => c.opened.length).every((c) => c.opened.length <= 3));
    shell.push({ id: "m", audio: "MF" });
    await until(() => calls.some((c) => c.skip), "judged the whole sentence");
    await tick(40);
    assert.deepEqual(fronted, ["微信", "QQ", "备忘录"], "the whole sentence brought an app back to front");
  } finally {
    box.stop();
  }
});

test("quick 边说边做: a turn that ended while the user was still talking — the changed whole sentence goes in as the next message; nothing early for a short piece, while the last task runs, or switched off", async () => {
  const said = { X1: "帮我查一下明天", X2: "帮我查一下明天", XF: "帮我查一下明天北京的天气", S1: "打开", S2: "打开", R1: "改成周六下午", R2: "改成周六下午" };
  const hearing = hearingOf(said);
  const listen = createListening();
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  let on = true;
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen, earlyOn: () => on, judge: async () => ({ follow: false, by: "test" }), log: () => {}, fetchImpl: shell.fetchImpl });
  const speak = async (id, wav) => { const n = hearing.calls.length; shell.push({ id, audio: wav, partial: true }); await until(() => hearing.calls.length > n, wav); };
  try {
    await speak("x", "X1");
    await speak("x", "X2");
    await until(() => prompts(dsh).length === 1, "x started");
    dsh.finish("x", "failed", ""); // 还在说的时候这一轮出错停了
    await tick(20);
    assert.ok(!shell.statuses.some((s) => s.id === "x" && s.phase !== "partial"), "not reported while still talking");
    shell.push({ id: "x", audio: "XF" });
    await until(() => prompts(dsh).length === 2, "x whole sent");
    const next = prompts(dsh)[1];
    assert.deepEqual([next.requestId, next.sessionId, next.mode, next.content[0].text], ["x~f", "s1", "queue", "帮我查一下明天北京的天气"]);
    await until(() => shell.statuses.some((s) => s.id === "x" && s.phase === "started"), "x started");
    dsh.finish("x~f", "completed", "明天晴");
    await until(() => shell.statuses.some((s) => s.id === "x" && s.phase === "done"), "x done");
    assert.equal(shell.statuses.find((s) => s.id === "x" && s.phase === "done").reply, "明天晴");

    // 太短：不开始
    await speak("s", "S1");
    await speak("s", "S2");
    await tick(20);
    assert.equal(prompts(dsh).length, 2);
    shell.push({ id: "s", text: "打开备忘录" });
    await until(() => shell.statuses.some((s) => s.id === "s" && s.phase === "started"), "s started");
    // 上一件还在做：这句是插话，说完再插
    await speak("r", "R1");
    await speak("r", "R2");
    await tick(20);
    assert.equal(prompts(dsh).length, 3);
    shell.push({ id: "r", text: "改成周六下午" });
    await until(() => shell.statuses.some((s) => s.id === "r" && s.phase === "steered"), "r steered");
    dsh.finish("s");
    await until(() => shell.statuses.some((s) => s.id === "s" && s.phase === "done"), "s done");
    // 关了：不开始
    on = false;
    await speak("o", "X1");
    await speak("o", "X2");
    await tick(20);
    assert.equal(prompts(dsh).length, 4);
  } finally {
    box.stop();
  }

});

test("quick: a stop from the box (dsh reports it as aborted) reads 停下了", () => {
  assert.equal(endStatus({ data: { reason: { kind: "aborted", reason: { kind: "user" } } } }, "", "").error, "停下了");
});

test("quick: 语音转出来的字：像应用名的直接换，像屏幕上名字的原话不改、只给模型附「可能是」，输入框上是原话；打字的字不动（lib/names.js，名字是虚构的）", async () => {
  let heardCalls = 0;
  const said = { A: "打开无边际画个流程图", B: "打开飞书，找到星岑数字工作群" };
  const hearing = withNames({ async hear(wav) { heardCalls += 1; return { text: said[wav], seconds: 1 }; }, dispose() {} }, { names: () => ["无边记", "飞书"], screen: () => ["星辰数字日常工作群"] });
  const shell = fakeShell([{ id: "v1", audio: "A" }]);
  const dsh = fakeDsh();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl });
  const sent = () => dsh.calls.filter((c) => c.endpoint === "session/prompt");
  try {
    await until(() => sent().length === 1, "voice prompt");
    assert.equal(sent()[0].content[0].text, "打开无边记画个流程图");
    dsh.finish(sent()[0].requestId);
    await until(() => shell.statuses.some((s) => s.id === "v1" && s.phase === "done"), "v1 done");
    // 屏幕上的群名：原话照发，后面另起一行 [Qiao] 附「可能是」；输入框上（heard、started）只有原话
    shell.push({ id: "v2", audio: "B" });
    await until(() => sent().length === 2, "second voice prompt");
    const text = sent()[1].content[0].text;
    assert.ok(text.startsWith("打开飞书，找到星岑数字工作群\n[Qiao] "), text);
    assert.match(text, /「星岑数字」可能是屏幕上的「星辰数字日常工作群」/);
    await until(() => shell.statuses.some((s) => s.id === "v2" && s.phase === "started"), "v2 started");
    for (const s of shell.statuses.filter((x) => x.id === "v2" && typeof x.text === "string")) assert.equal(s.text, "打开飞书，找到星岑数字工作群", s.phase);
    dsh.finish(sent()[1].requestId);
    await until(() => shell.statuses.some((s) => s.id === "v2" && s.phase === "done"), "v2 done");
    // 打字：不经过 names，和刚才说的一样的字也不附
    shell.push({ id: "t1", text: "打开无边际画个流程图" });
    await until(() => sent().length === 3, "typed prompt");
    assert.equal(sent()[2].content[0].text, "打开无边际画个流程图");
    dsh.finish(sent()[2].requestId);
    await until(() => shell.statuses.some((s) => s.id === "t1" && s.phase === "done"), "t1 done");
    shell.push({ id: "t2", text: "打开飞书，找到星岑数字工作群" });
    await until(() => sent().length === 4, "second typed prompt");
    assert.equal(sent()[3].content[0].text, "打开飞书，找到星岑数字工作群");
    assert.equal(heardCalls, 2);
  } finally {
    box.stop();
  }
});

test("quick: the dev build logs one line per sentence with each step's ms after the press (only the length of what was said); off by default", async () => {
  const { timeLine } = await import(join(PLUGIN, "lib/quick.js"));
  assert.equal(timeLine("x", { press: 1000, marks: { text: 1500, start: 2200.4, done: 9000 }, how: "ready", chars: 12 }),
    "quick: timing x (12 chars, started ready): press 0, text 500, app -, start 1200, action -, said -, done 8000 ms");
  for (const timing of [true, false]) {
    const said = { P1: "打开微信给张三", P2: "打开微信给张三", F: "打开微信给张三发明天开会" };
    const hearing = { calls: [], async hear(wav) { this.calls.push(wav); return { text: said[wav] ?? "", seconds: 2 }; }, dispose() {} };
    const shell = fakeShell([]);
    const dsh = fakeDsh();
    const logs = [];
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen: createListening(), timing, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
    try {
      for (const wav of ["P1", "P2"]) { shell.push({ id: "v", audio: wav, partial: true, micMs: 80 }); await until(() => hearing.calls.includes(wav), wav); }
      await until(() => prompts(dsh).length === 1, "started while talking");
      shell.push({ id: "v", audio: "F", micMs: 80 });
      await until(() => shell.statuses.some((s) => s.id === "v" && s.phase === "started"), "whole");
      dsh.finish("v");
      await until(() => shell.statuses.some((s) => s.id === "v" && s.phase === "done"), "done");
      const lines = logs.filter((m) => m.startsWith("quick: timing"));
      if (!timing) { assert.deepEqual(lines, []); continue; }
      assert.equal(lines.length, 1, logs.join(" | "));
      assert.match(lines[0], /^quick: timing v \(12 chars, started pause\): press 0, text (\d+), app -, start (\d+), action -, said (\d+), done (\d+) ms$/);
      const [, text, start, saidAt, done] = lines[0].match(/text (\d+).*start (\d+).*said (\d+), done (\d+)/).map(Number);
      assert.ok(text >= 2080 && text <= start && start <= saidAt + 5000 && saidAt <= done, lines[0]);
      assert.ok(!lines[0].includes("张三"), "what was said is not logged");
    } finally {
      box.stop();
    }
  }
});

// ── 先出结果：宿主核对过做成了，结果卡片不等模型的收尾话 ──

const quickLib = await import(join(PLUGIN, "lib/quick.js"));
const { doneMeta, doneLine, doneOf, kindQuestion, kindAnswer, EARLY_HOLD_MS, KIND_ONE, KIND_READ } = quickLib;
const { verifiedOf } = await import(join(PLUGIN, "lib/run.js"));

const toolCall = (id = "c1") => ev("tool/call", { callId: id, name: "desktop", arguments: {} });
const toolResult = (text, meta, { isError = false, id = "c1" } = {}) => ev("tool/result", { message: { toolCallId: id, isError, content: [{ type: "text", text }] }, ...(meta ? { meta } : {}) });
const words = (text) => ev("assistant/message", { message: { content: [{ type: "text", text }] } });
const streamStart = (attempt = 1) => ({ type: "assistant-stream", frame: { type: "start", attemptId: attempt, turn: 1, step: 2 } });
const streamChunk = (chunk, attempt = 1) => ({ type: "assistant-stream", frame: { type: "chunk", attemptId: attempt, index: 0, chunk } });
const SENT = { done: { did: "send", app: "微信" } };

test("early card: the host's verdict only from the structured result (verified, no ✗ / ⚠ lines), said briefly", () => {
  assert.deepEqual(verifiedOf({ appInfo: { name: "微信" } }, [{ verb: "type" }, { verb: "key" }], true), { did: "send", changed: true, app: "微信" });
  assert.deepEqual(verifiedOf({}, [{ verb: "check" }], false), { did: "set", changed: true });
  assert.deepEqual(verifiedOf({}, [{ verb: "fill" }], false), { did: "type", changed: true });
  assert.deepEqual(verifiedOf({}, [{ verb: "click" }], false), { did: "do", changed: true });
  assert.deepEqual(doneMeta({ ok: true, lines: ["全部做完，已核对。"], stats: { verified: { did: "send", changed: true, app: "微信" } } }), SENT);
  // Not checked by the host, not ok, a ✗ / ⚠ line: no verdict.
  assert.deepEqual(doneMeta({ ok: true, lines: ["全部做完。"], stats: {} }), {});
  assert.deepEqual(doneMeta({ ok: false, lines: [], stats: { verified: { did: "do", changed: true } } }), {});
  assert.deepEqual(doneMeta({ ok: true, lines: ["✗ click 发送：没找到"], stats: { verified: { did: "do", changed: true } } }), {});
  assert.deepEqual(doneMeta({ ok: true, lines: ["⚠ 打的字没出现在界面上"], stats: { verified: { did: "do", changed: true } } }), {});
  assert.deepEqual(doneMeta(undefined), {});
  // Only read (expect / wait / find): nothing changed, likely more steps; only typed, not sent: Enter or 发送 still to come.
  assert.deepEqual(verifiedOf({}, [{ verb: "expect" }, { verb: "wait" }, { verb: "find" }], false), { did: "do", changed: false });
  assert.deepEqual(doneMeta({ ok: true, lines: ["全部做完，已核对。"], stats: { verified: verifiedOf({}, [{ verb: "find" }, { verb: "expect" }], false) } }), {});
  assert.deepEqual(doneMeta({ ok: true, lines: ["全部做完，已核对。"], stats: { verified: verifiedOf({}, [{ verb: "fill" }], false) } }), {});
  assert.deepEqual(doneMeta({ ok: true, lines: ["全部做完，已核对。"], stats: { verified: { did: "do" } } }), {}, "changed has to be said");
  assert.equal(doneOf(toolResult("全部做完，已核对。", { done: { did: "type" } })), null);
  assert.equal(doneLine({ did: "send", app: "微信" }), "已在微信发出");
  assert.equal(doneLine({ did: "set" }), "设置好了");
  assert.equal(doneLine({ did: "type", app: "备忘录" }), "已在备忘录写好");
  assert.equal(doneLine({}), "做好了");
  for (const line of [doneLine({ did: "send" }), doneLine({ did: "do", app: "Safari" })]) assert.doesNotMatch(line, /看屏|识别|截图|核对|程序|宿主/);
  assert.deepEqual(doneOf(toolResult("全部做完，已核对。", SENT)), { line: "已在微信发出" });
  assert.equal(doneOf(toolResult("全部做完，已核对。")), null);
  assert.equal(doneOf(toolResult("全部做完，已核对。", SENT, { isError: true })), null);
  assert.equal(doneOf(toolResult("全部做完，已核对。\n✗ 另一件没做成", SENT)), null);
  assert.equal(doneOf(ev("tool/result", { message: { content: [] }, meta: SENT, error: { code: "BLOCKED" } })), null);
});

test("early card: the decision model says whether it is one thing with nothing to read back", () => {
  assert.equal(kindQuestion(" "), null);
  const q = kindQuestion("给张三发明天开会");
  assert.equal(q.state.said, "给张三发明天开会");
  assert.ok(q.questions.kind.criteria[KIND_ONE] && q.questions.kind.criteria[KIND_READ]);
  assert.equal(kindAnswer({ answers: { kind: { choice: KIND_ONE, confidence: 0.95 } } }).early, true);
  assert.equal(kindAnswer({ answers: { kind: { choice: KIND_ONE, confidence: 0.5 } } }).early, false);
  assert.equal(kindAnswer({ answers: { kind: { choice: KIND_READ, confidence: 0.99 } } }).early, false);
  assert.equal(kindAnswer(null).early, null);
});

/** dsh whose follow stream the test feeds frame by frame (events and what the model is writing). */
function liveDsh() {
  const calls = [];
  const streams = new Map();
  let made = 0;
  return {
    calls,
    streams,
    push(sessionId, ...frames) { streams.get(sessionId).push(...frames); },
    async peer() { return {}; },
    dispose() {},
    async call(_peer, endpoint, args) {
      calls.push({ endpoint, ...args.request });
      if (endpoint === "session/create") return { sessionId: `s${++made}` };
      return { accepted: true };
    },
    async open(_peer, endpoint, args, signal) {
      assert.equal(endpoint, "session/follow");
      assert.equal(args.request.assistantStream, true);
      const queue = [];
      let wake = null;
      streams.set(args.request.address.sessionId, { push(...frames) { queue.push(...frames); wake?.(); } });
      return (async function* () {
        while (!signal.aborted) {
          if (queue.length) { yield queue.shift(); continue; }
          await new Promise((resolve) => { wake = resolve; signal.addEventListener("abort", resolve, { once: true }); });
          wake = null;
        }
      })();
    },
  };
}

async function earlyBox({ kind = true, text = "给张三发明天开会" } = {}) {
  const shell = fakeShell([{ id: "e", text }]);
  const dsh = liveDsh();
  const logs = [];
  const asked = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, timing: true, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl,
    kindGate: async (said) => { asked.push(said); return kind; } });
  await until(() => dsh.streams.has("s1"), "following the session");
  dsh.push("s1", { event: mine("e") });
  const of = () => shell.statuses.filter((s) => s.id === "e" && (s.phase === "done" || s.phase === "failed"));
  return { shell, dsh, logs, asked, box, of };
}

test("early card: checked done and the model only writing its last words → the card comes in the host's words, then the model's replace them in place", async () => {
  const { dsh, logs, asked, box, of } = await earlyBox();
  try {
    await until(() => asked.length === 1, "asked what kind of request");
    assert.deepEqual(asked, ["给张三发明天开会"]);
    dsh.push("s1", { event: toolCall() }, { event: toolResult("全部做完，已核对。", SENT) }, streamStart(), streamChunk({ type: "text-delta", text: "已经" }));
    await tick(EARLY_HOLD_MS / 2);
    assert.equal(of().length, 0, "waits a moment for a tool call after the words start");
    await until(() => of().length === 1, "early card");
    assert.deepEqual(of()[0], { id: "e", phase: "done", reply: "已在微信发出", early: true, session: "s1", acted: true });
    dsh.push("s1", { event: words("已经发给张三了：明天开会。") }, { event: end("completed") });
    await until(() => of().length === 2, "the model's words");
    assert.deepEqual(of()[1], { id: "e", phase: "done", reply: "已经发给张三了：明天开会。", again: true, session: "s1", acted: true });
    assert.ok(logs.some((m) => /^quick: timing e: card \d+ ms early$/.test(m)), logs.join(" | "));
  } finally {
    box.stop();
  }
});

test("early card: not when the result has a ✗, is an error, or was not checked; the turn's end is reported as before", async () => {
  for (const result of [toolResult("全部做完，已核对。\n✗ click 发送：没找到", SENT), toolResult("被拦下了", SENT, { isError: true }), toolResult("全部做完。")]) {
    const { dsh, box, of } = await earlyBox();
    try {
      dsh.push("s1", { event: toolCall() }, { event: result }, streamStart(), streamChunk({ type: "text-delta", text: "发送按钮没找到" }));
      await tick(EARLY_HOLD_MS + 150);
      assert.equal(of().length, 0);
      dsh.push("s1", { event: words("没发出去") }, { event: end("completed") });
      await until(() => of().length === 1, "end");
      assert.deepEqual(of()[0], { id: "e", phase: "done", reply: "没发出去", session: "s1", acted: true });
    } finally {
      box.stop();
    }
  }
});

test("early card: not when the answer has to be read back (the decision model says so), nor when it did not answer", async () => {
  for (const kind of [false, null]) {
    const { dsh, box, of } = await earlyBox({ kind, text: "最新的文件叫什么" });
    try {
      dsh.push("s1", { event: toolCall() }, { event: toolResult("全部做完，已核对。", { done: { did: "do", app: "访达" } }) }, streamStart(), streamChunk({ type: "text-delta", text: "最新的是" }));
      await tick(EARLY_HOLD_MS + 150);
      assert.equal(of().length, 0);
      dsh.push("s1", { event: words("最新的是 报告.pdf") }, { event: end("completed") });
      await until(() => of().length === 1, "end");
      assert.equal(of()[0].reply, "最新的是 报告.pdf");
      assert.equal(of()[0].early, undefined);
    } finally {
      box.stop();
    }
  }
});

test("early card: not while the model goes on (a tool call in what it writes, or before it writes), nor while it asks the user", async () => {
  const { dsh, box, of } = await earlyBox();
  try {
    // Writes a word, then a tool call: there is a next step.
    dsh.push("s1", { event: toolCall() }, { event: toolResult("全部做完，已核对。", SENT) }, streamStart(), streamChunk({ type: "text-delta", text: "再" }), streamChunk({ type: "tool-call-delta", index: 0, name: "desktop", argumentsDelta: "{" }));
    await tick(EARLY_HOLD_MS + 150);
    assert.equal(of().length, 0);
    // Calls a tool right away (no words), and that result was not checked.
    dsh.push("s1", { event: toolCall("c2") }, { event: toolResult("全部做完。", undefined, { id: "c2" }) }, streamStart(2), streamChunk({ type: "text-delta", text: "好了" }, 2));
    await tick(EARLY_HOLD_MS + 150);
    assert.equal(of().length, 0);
    dsh.push("s1", { event: words("都发好了") }, { event: end("completed") });
    await until(() => of().length === 1, "end");
    assert.deepEqual(of()[0], { id: "e", phase: "done", reply: "都发好了", session: "s1", acted: true });
  } finally {
    box.stop();
  }
});

test("early card: not while the user is being asked something about it", async () => {
  const { dsh, box, of } = await earlyBox();
  try {
    void box.ask({ agent: { session: { id: "s1" } }, questions: [{ id: "q1", question: "发给哪个张三？", options: [{ label: "同事张三" }, { label: "同学张三" }] }] }, () => new Promise(() => {})).catch(() => {});
    dsh.push("s1", { event: toolCall() }, { event: toolResult("全部做完，已核对。", SENT) }, streamStart(), streamChunk({ type: "text-delta", text: "要发给" }));
    await tick(EARLY_HOLD_MS + 150);
    assert.equal(of().length, 0);
  } finally {
    box.stop();
  }
});

test("early card: there is always a closing end after it (the box keeps the stop button till then) — stopped or no words: the host's line again", async () => {
  for (const close of [[{ event: end("cancelled") }], [{ event: end("completed") }]]) {
    const { dsh, box, of } = await earlyBox();
    try {
      dsh.push("s1", { event: toolCall() }, { event: toolResult("全部做完，已核对。", SENT) }, streamStart(), streamChunk({ type: "text-delta", text: "已经" }));
      await until(() => of().length === 1, "early card");
      dsh.push("s1", ...close);
      await until(() => of().length === 2, "closing end");
      assert.deepEqual(of()[1], { id: "e", phase: "done", reply: "已在微信发出", again: true, session: "s1", acted: true });
    } finally {
      box.stop();
    }
  }
});

test("early card: words said after it go into the turn, and its end is reported as usual (not again), even when the model only replies", async () => {
  const { shell, dsh, box, of } = await earlyBox();
  try {
    dsh.push("s1", { event: toolCall() }, { event: toolResult("全部做完，已核对。", SENT) }, streamStart(), streamChunk({ type: "text-delta", text: "已经" }));
    await until(() => of().length === 1, "early card");
    shell.push({ id: "e2", text: "再跟他说声谢谢" });
    await until(() => shell.statuses.some((s) => s.id === "e2" && s.phase === "steered"), "steered");
    assert.ok(dsh.calls.some((c) => c.endpoint === "session/prompt" && c.requestId === "e2" && c.mode === "steer"));
    dsh.push("s1", { event: words("好的，也说了谢谢。") }, { event: end("completed") });
    await until(() => of().length === 2, "end");
    assert.deepEqual(of()[1], { id: "e", phase: "done", reply: "好的，也说了谢谢。", session: "s1", acted: true });
  } finally {
    box.stop();
  }
});

test("early card: not for a checked step that only read the screen or only typed (more steps follow)", async () => {
  for (const meta of [{}, { done: { did: "type", app: "微信" } }]) {
    const { dsh, box, of } = await earlyBox();
    try {
      dsh.push("s1", { event: toolCall() }, { event: toolResult("全部做完，已核对。", meta) }, streamStart(), streamChunk({ type: "text-delta", text: "已经输好了，接下来按回车发送" }));
      await tick(EARLY_HOLD_MS + 150);
      assert.equal(of().length, 0);
    } finally {
      box.stop();
    }
  }
});

// ---- 整句又交给后台识别一遍（lib/cloud-hear.js）：只差标点时不算改了口（12-21 复审） ----

/** 后台识别：按录音给字（没写的回空），过 ms 毫秒回。 */
function cloudOf(said, ms = 0) {
  const fn = async (wav) => {
    if (ms) await tick(ms);
    return { text: said[wav] ?? "", ms: ms || 5, why: said[wav] ? "" : "empty" };
  };
  fn.ready = () => true;
  return fn;
}

test("quick + cloud 边说边做: the knowledge base's sentence differs from the local one only in punctuation — the local words go on, the step written on them is not sent back, nothing is steered twice", async () => {
  const said = { P1: "打开微信给张三", P2: "打开微信给张三", P3: "打开微信给张三发明天开会", P4: "打开微信给张三发明天开会", F: "打开微信给张三发明天开会" };
  const hearing = hearingOf(said);
  const listen = createListening();
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cloudHear: cloudOf({ F: "打开微信，给张三发明天开会。" }), cwd: "/q", mkdir: async () => {}, listen, log: () => {}, fetchImpl: shell.fetchImpl });
  const speak = async (wav) => { shell.push({ id: "v", audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); };
  try {
    await speak("P1");
    await speak("P2");
    await until(() => prompts(dsh).length === 1, "started while talking");
    await speak("P3");
    await speak("P4");
    await until(() => prompts(dsh).length === 2, "steered what was heard");
    listen.saw("s1", progressMessage("打开微信给张三发明天开会"));
    const typed = gateListening(listen, { sessionId: "s1", name: "desktop", args: { op: "act", commands: "type 明天开会\nkey enter" } });
    shell.push({ id: "v", audio: "F" });
    await until(() => shell.statuses.some((s) => s.id === "v" && s.phase === "started"), "v started");
    assert.equal(prompts(dsh).length, 3, "only 「说完了」 after the whole sentence");
    assert.deepEqual([prompts(dsh)[2].requestId, prompts(dsh)[2].content[0].text], ["v~f", finalMessage("打开微信给张三发明天开会", true)]);
    assert.equal(await typed, null, "the step written on the same words goes ahead");
  } finally {
    box.stop();
  }
});

test("quick + cloud 边说边做: the stop button while the knowledge base is still hearing the whole sentence — the turn started while talking is stopped and nothing is started again", async () => {
  const said = { P1: "打开微信给张三", P2: "打开微信给张三", F: "打开微信给张三发明天开会" };
  const hearing = hearingOf(said);
  const listen = createListening();
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cloudHear: cloudOf({ F: "打开微信给张三发后天开会" }, 80), cwd: "/q", mkdir: async () => {}, listen, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl });
  const speak = async (wav) => { shell.push({ id: "v", audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); };
  try {
    await speak("P1");
    await speak("P2");
    await until(() => prompts(dsh).length === 1, "started while talking");
    listen.saw("s1", earlyMessage("打开微信给张三"));
    const typed = gateListening(listen, { sessionId: "s1", name: "desktop", args: { op: "act", commands: "type 明天开会" } });
    shell.push({ id: "v", audio: "F" });
    await until(() => shell.statuses.some((s) => s.id === "v" && s.phase === "heard"), "local words shown");
    shell.push({ id: "x", stop: true });
    await until(() => shell.statuses.some((s) => s.id === "v" && s.phase === "failed"), "stopped");
    assert.equal(shell.statuses.find((s) => s.id === "v" && s.phase === "failed").error, "停下了");
    await tick(120);
    assert.equal(prompts(dsh).length, 1, "nothing more sent to the stopped turn");
    assert.ok(!shell.statuses.some((s) => s.id === "v" && s.phase === "started"));
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 1, "stopped once, by the button");
    assert.notEqual(await typed, null, "the held step is not done");
    assert.equal(listen.on("s1"), false);
  } finally {
    box.stop();
  }
});

test("quick + cloud 一直听: words steered into the running task while talking; the knowledge base's sentence only adds punctuation — not sent again", async () => {
  const said = { P1: "改成后天", P2: "改成后天", W: "改成后天" };
  const hearing = hearingOf(said);
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cloudHear: cloudOf({ W: "改成，后天。" }), cwd: "/q", mkdir: async () => {}, listen: createListening(), talkGate: async () => "go", log: () => {}, fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "a", text: "给张三发明天开会" });
    await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "started"), "a started");
    send(stepT(1), mine("a"), ev("tool/call", { turn: 1, name: "desktop" }));
    await tick(20);
    for (const wav of ["P1", "P2"]) { shell.push({ id: "b", audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); await tick(10); }
    await until(() => calls.some((c) => c.endpoint === "session/prompt" && String(c.requestId).startsWith("b~o")), "steered while talking");
    const n = calls.filter((c) => c.endpoint === "session/prompt").length;
    shell.push({ id: "b", audio: "W" });
    await until(() => shell.statuses.some((x) => x.id === "b" && x.phase === "steered"), "b steered");
    assert.equal(calls.filter((c) => c.endpoint === "session/prompt").length, n, "sent twice");
    assert.equal(shell.statuses.find((x) => x.id === "b" && x.phase === "steered").text, "改成后天");
  } finally {
    box.stop();
  }
});

test("quick: a new session gets its model before the words go in; a follow-up into it is not switched again", async () => {
  let clock = 1_000_000;
  const shell = fakeShell([{ id: "a", text: "打开备忘录写周五开会" }]);
  const dsh = fakeDsh();
  const picked = [];
  const box = createQuick({
    api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl, now: () => clock,
    pickModel: async (sid) => {
      picked.push({ sid, calls: dsh.calls.length });
      return "qiao/flash";
    },
  });
  try {
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    assert.deepEqual(picked, [{ sid: "s1", calls: 1 }], "picked right after session/create, before session/prompt");
    assert.deepEqual(dsh.calls.map((c) => c.endpoint), ["session/create", "session/prompt"]);
    dsh.finish("a");
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "done"), "a done");
    clock += 60_000;
    shell.push({ id: "b", text: "再加一行" });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "started"), "b started");
    assert.equal(dsh.calls.at(-1).sessionId, "s1");
    assert.equal(picked.length, 1, "the follow-up keeps whatever model the session has now");
  } finally {
    box.stop();
  }
});

test("quick: the model switch failing does not stop the turn (default model)", async () => {
  const shell = fakeShell([{ id: "a", text: "打开计算器" }]);
  const dsh = fakeDsh();
  const logs = [];
  const box = createQuick({
    api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl, log: (m) => logs.push(m),
    pickModel: async () => { throw new Error("no such model"); },
  });
  try {
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    assert.deepEqual(dsh.calls.map((c) => c.endpoint), ["session/create", "session/prompt"]);
    assert.ok(logs.some((m) => /model not switched/.test(m)));
  } finally {
    box.stop();
  }
});

// ── 上一件只剩收尾的话、新的一句不当插话（N1）；插进来的话让正在做的一批停下（N2）；叫停（12-21 测试版日志）──
const { allDoneOf, WRAP_HOLD_MS } = quickLib;
const deskCall = (id, args) => ev("tool/call", { callId: id, name: "desktop", arguments: JSON.stringify(args) });
const nextStep = () => ev("step/start", {});

test("N1: a desktop result that finished every line — checked by the host, or an act batch that changed things and did not end in typing; a ✗ / ⚠, an error, a read-only or typing batch, a task or another tool is not", () => {
  const act = (commands, app = "微信") => ({ name: "desktop", args: JSON.stringify({ app, op: "act", commands }) });
  assert.deepEqual(allDoneOf(toolResult("✓ window 右半\n全部做完。"), act("window 右半")), { line: "微信里做好了" });
  assert.deepEqual(allDoneOf(toolResult("全部做完，已核对。", SENT), act("type 你好\nkey return")), { line: "已在微信发出" });
  assert.deepEqual(allDoneOf(toolResult("全部做完，已核对。", SENT), act("type 你好\nclick 发送\nwait 1s")), { line: "已在微信发出" }, "the card line comes from the host's check");
  assert.deepEqual(allDoneOf(toolResult("全部做完，已核对。", { done: { did: "set", app: "设置" } }), act("check 蓝牙", "设置")), { line: "设置里设置好了" }, "set");
  assert.deepEqual(allDoneOf(toolResult("全部做完，已核对。", SENT), act("type 第一条\nkey return\ntype 第二条")), null, "sent one, typed the next (review)");
  assert.deepEqual(allDoneOf(toolResult("全部做完，已核对。", SENT), act("type 你好\nkey return\nclick 张三")), { line: "已在微信发出" }, "something after the send");
  assert.deepEqual(allDoneOf(toolResult("全部做完，看了截图，做成了。", { done: { did: "do", app: "微信" } }), act("click 张三")), { line: "微信里做好了" }, "checked 做好了");
  assert.deepEqual(allDoneOf(toolResult("全部做完。"), act("type 晚上见\nkey return\nwait 1s")), { line: "微信里做好了" }, "a wait after the last change is fine");
  assert.equal(allDoneOf(toolResult("全部做完。"), act("click 输入框\ntype 晚上见")), null, "typed, not sent yet (review B1)");
  assert.equal(allDoneOf(toolResult("全部做完。"), act("fill 名称 = 王芳")), null);
  assert.deepEqual(allDoneOf(toolResult("全部做完，已核对。"), act("key cmd+f\nexpect 搜索")), { line: "微信里做好了" }, "a key changed things; still needs the model already writing words");
  assert.equal(allDoneOf(toolResult("全部做完，已核对。"), act("expect 搜索\nwait 1s")), null, "read-only");
  assert.equal(allDoneOf(toolResult("全部做完。"), { name: "desktop", args: JSON.stringify({ op: "task", goal: "发消息" }) }), null, "a task: what it did last is not known");
  assert.equal(allDoneOf(toolResult("✓ click 保存\n✗ expect 已保存：没等到"), act("click 保存\nexpect 已保存")), null);
  assert.equal(allDoneOf(toolResult("全部做完。\n⚠ 看起来没做成"), act("click 保存")), null);
  assert.equal(allDoneOf(toolResult("全部做完。", undefined, { isError: true }), act("click 保存")), null);
  assert.equal(allDoneOf(toolResult("窗口：「微信」"), act("click 保存")), null, "a look, not a batch done");
  assert.equal(allDoneOf(toolResult("全部做完。"), { name: "bash", args: "{}" }), null);
  assert.equal(allDoneOf(toolResult("全部做完。"), null), null);
});

/** liveDsh 之上：停下一轮时 dsh 照样回 turn/end（用户停的 aborted）；宿主的 /do 做成了。 */
function wrapDsh() {
  const d = liveDsh();
  const call = d.call;
  d.call = async (peer, endpoint, args) => {
    const r = await call(peer, endpoint, args);
    if (endpoint === "session/cancel") setTimeout(() => d.push(args.request.sessionId, { event: end("aborted", { reason: { kind: "user" } }) }), 5);
    if (endpoint === "commands/execute") return { result: { kind: "success", text: "两个窗口换好了" } };
    return r;
  };
  return d;
}

async function wrapBox({ kind = true, finishes = [], newWords = [], busy = () => false, dropGate = null, judge = async () => ({ follow: false, by: "test" }), more = {}, place = null } = {}) {
  const shell = fakeShell([{ id: "e", text: "微信放右边" }]);
  const dsh = wrapDsh();
  const logs = [];
  const kinds = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl,
    kindGate: async (said, _signal, extra) => {
      kinds.push(said);
      // 只有第二句宿主能直接做（第一句交给大模型）
      if (said === "两个窗口换个位置" && extra?.windows) return place ?? { early: true, place: { ability: "swap", confidence: 0.95, groups: [] } };
      return kind;
    },
    direct: { windows: async () => [{ app: "微信" }, { app: "飞书" }], usable: () => true, arm: () => {}, name: "do" },
    judge,
    onFinish: (sid, on) => finishes.push(`${sid} ${on}`), onNewWords: (sid) => newWords.push(sid), toolBusy: busy, dropGate, ...more });
  await until(() => dsh.streams.has("s1"), "following the session");
  dsh.push("s1", { event: mine("e") });
  await until(() => kinds.length >= 1, "asked what kind");
  await tick(10);
  return { shell, dsh, logs, kinds, box };
}

const WINDOW_DONE = [{ event: deskCall("c1", { app: "微信", op: "act", commands: "window 右半" }) }, { event: toolResult("✓ window 右半\n全部做完。") }, { event: nextStep() }];
const WRITING = [streamStart(), streamChunk({ type: "text-delta", text: "已经" })];

/** 宿主直接做、不碰前台应用的（front: false）：只有它能和做完了的上一件一起走（定稿 §5）。 */
const SWAP_AWAY = { early: true, place: { ability: "swap", confidence: 0.95, groups: [], front: false } };

test("做完判定 (定稿 §4) + a new one that touches the front app: the last task's batch finished and the model is writing its closing words — it is ended for it (the card in the host's line), then the new sentence goes the whole-sentence way (here the host does it, L0)", async () => {
  const finishes = [];
  const newWords = [];
  const { shell, dsh, box } = await wrapBox({ finishes, newWords });
  try {
    dsh.push("s1", ...WINDOW_DONE, ...WRITING);
    await tick(WRAP_HOLD_MS + 50);
    shell.push({ id: "f", text: "两个窗口换个位置" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "done"), "f done");
    assert.equal(shell.statuses.find((s) => s.id === "e" && s.phase === "done").reply, "微信里做好了");
    assert.deepEqual(finishes, ["s1 true"], "ended for it");
    const cut = dsh.calls.findIndex((c) => c.endpoint === "session/cancel" && c.sessionId === "s1");
    assert.ok(cut >= 0 && cut < dsh.calls.findIndex((c) => c.endpoint === "commands/execute"), "ended before the new one acts");
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/prompt" && c.requestId === "f"), "not steered in");
    assert.deepEqual(newWords, []);
    assert.ok(!shell.statuses.some((s) => s.phase === "resumable"), "done, so nothing to go on with");
  } finally {
    box.stop();
  }
});

test("做完判定 (定稿 §4) + a host step that leaves the front app alone: the last task's batch finished and the model is writing its closing words: the new sentence goes the whole-sentence way without stopping that turn; the card keeps the host's line until the closing words come", async () => {
  const finishes = [];
  const newWords = [];
  const { shell, dsh, logs, box } = await wrapBox({ finishes, newWords, place: SWAP_AWAY });
  try {
    dsh.push("s1", ...WINDOW_DONE, ...WRITING);
    await tick(WRAP_HOLD_MS + 50);
    shell.push({ id: "f", text: "两个窗口换个位置" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "done"), "f done");
    assert.deepEqual(shell.statuses.filter((s) => s.id === "e" && s.phase === "done"), [{ id: "e", phase: "done", reply: "微信里做好了", early: true, session: "s1", acted: true }]);
    assert.ok(!shell.statuses.some((s) => s.id === "e" && s.phase === "failed"));
    assert.deepEqual(finishes, [], "the closing words are not cut");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 0, "the last turn goes on writing");
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/prompt" && c.requestId === "f"), "not steered in");
    assert.ok(dsh.calls.some((c) => c.endpoint === "commands/execute"), "the host did it");
    assert.equal(shell.statuses.find((s) => s.id === "f" && s.phase === "started").session, "s2", "in a new session (not a follow-up here)");
    assert.equal(shell.statuses.find((s) => s.id === "f" && s.phase === "done").reply, "两个窗口换好了");
    assert.deepEqual(newWords, [], "not new words for a running batch");
    assert.ok(logs.some((m) => m.includes("the last task is done")), logs.join(" | "));
    // its closing words, written to the end: the card takes them in place (again), not 停下了
    dsh.push("s1", { event: words("微信已经放到右边了") }, { event: end("completed") });
    await until(() => shell.statuses.filter((s) => s.id === "e" && s.phase === "done").length === 2, "e closing words");
    assert.deepEqual(shell.statuses.filter((s) => s.id === "e" && s.phase === "done")[1], { id: "e", phase: "done", reply: "微信已经放到右边了", again: true, session: "s1", acted: true });
  } finally {
    box.stop();
  }
});

test("做完判定 (复审阻断 1): A sent 晚上见 (checked, no closing words yet), B 「在微信里再给李四发一句好的」 goes to the model — A is paused before B starts (no 做完了 card for it); A's late desk call and the stop button leave no A acting in 微信; A is listed with 继续 once B is over", async () => {
  const SEND = [{ event: deskCall("c1", { app: "微信", op: "act", commands: "type 晚上见\nkey return" }) }, { event: toolResult("全部做完，已核对。", SENT) }];
  const finishes = [];
  const { shell, dsh, box } = await wrapBox({ finishes });
  try {
    dsh.push("s1", ...SEND);
    await tick(20);
    shell.push({ id: "f", text: "在微信里再给李四发一句好的" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "started"), "f started");
    const cut = dsh.calls.findIndex((c) => c.endpoint === "session/cancel" && c.sessionId === "s1");
    const handed = dsh.calls.findIndex((c) => c.endpoint === "session/prompt" && c.requestId === "f");
    assert.ok(cut >= 0 && handed > cut, "A paused before B was handed over");
    assert.equal(dsh.calls[handed].sessionId, "s2");
    assert.deepEqual(finishes, [], "not ended as done: the model had not written its closing words");
    assert.ok(!shell.statuses.some((s) => s.id === "e" && s.phase === "done"), "no 做完了 card for A");
    // A desks once more (late event), then stop: B is stopped; A's turn is already over
    dsh.push("s2", { event: mine("f") });
    dsh.push("s1", { event: deskCall("c2", { app: "微信", op: "act", commands: "type 好的" }) });
    shell.push({ id: "f", stop: true });
    await until(() => dsh.calls.some((c) => c.endpoint === "session/cancel" && c.sessionId === "s2"), "B stopped");
    assert.ok(dsh.calls.filter((c) => c.endpoint === "session/cancel" && c.sessionId === "s1").length >= 1, "s1 got a cancel");
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/prompt" && c.sessionId === "s1" && c.requestId !== "e"), "nothing more goes into A's session");
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "A listed with 继续");
  } finally {
    box.stop();
  }
});

test("paused but already done (12-22): every batch went through and only a re-check was cut off → asked; done → not listed with 继续; not done, or a batch that failed → listed as before", async () => {
  for (const [answer, failed, listed] of [[true, false, false], [false, false, true], [true, true, true]]) {
    const asked = [];
    const { shell, dsh, logs, box } = await wrapBox({ more: { addOnGate: async () => "other", pausedDone: async (asks, did) => { asked.push([asks, did]); return answer; } } });
    try {
      if (failed) dsh.push("s1", { event: deskCall("c0", { app: "表格", op: "act", commands: "click 甲" }) }, { event: toolResult("✗ click 甲：没找到", {}) });
      dsh.push("s1", { event: deskCall("c1", { app: "表格", op: "act", commands: "window 靠右" }) }, { event: toolResult("全部做完。", {}) }, { event: nextStep() }, { event: deskCall("c2", { app: "表格", op: "observe" }) });
      await tick(20);
      shell.push({ id: "f", text: "查一下明天北京天气" });
      await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "started"), "f started");
      dsh.push("s2", { event: mine("f") }, { event: words("明天北京晴") }, { event: end("completed") });
      if (listed) await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "继续 offered");
      else {
        await until(() => logs.some((m) => m.includes("was already done, not listed")), "dropped");
        assert.ok(!shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"));
      }
      assert.equal(asked.length, failed ? 0 : 1);
      if (!failed) assert.match(asked[0][1][0], /window 靠右/);
    } finally {
      box.stop();
    }
  }
});

test("做完判定 (复审 f7ad31bed): checked by the host but no closing words yet — cmd+f/type/Return, shift+Return, click 张三 — then 「查一下明天北京天气」: the last one is paused and listed with 继续, never ended as done", async () => {
  const cases = [
    ["search", { app: "微信", op: "act", commands: "key cmd+f\ntype 张三\nkey return" }, SENT],
    ["shift+Return", { app: "微信", op: "act", commands: "type 第一行\nkey shift+return" }, SENT],
    ["click 张三", { app: "微信", op: "act", commands: "click 张三" }, { done: { did: "do", app: "微信" } }],
  ];
  for (const [name, args, meta] of cases) {
    const finishes = [];
    const { shell, dsh, box } = await wrapBox({ finishes });
    try {
      dsh.push("s1", { event: deskCall("c1", args) }, { event: toolResult("全部做完，已核对。", meta) }, { event: nextStep() });
      await tick(20);
      shell.push({ id: "f", text: "查一下明天北京天气" });
      await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "started"), `${name}: f started`);
      assert.equal(shell.statuses.find((s) => s.id === "f" && s.phase === "started").session, "s2", name);
      assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel" && c.sessionId === "s1").length, 1, `${name}: paused`);
      assert.deepEqual(finishes, [], name);
      dsh.push("s2", { event: mine("f") }, { event: words("明天北京晴") }, { event: end("completed") });
      await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), `${name}: 继续 offered`);
      assert.ok(!shell.statuses.some((s) => s.id === "e" && s.phase === "done"), `${name}: no 做完了 card`);
    } finally {
      box.stop();
    }
  }
});

test("做完判定 (复审阻断 1) let go alongside a host step that leaves the front app alone, then the last task acts again: it is no longer \"only closing words\" — the stop button stops it", async () => {
  const SEND = [{ event: deskCall("c1", { app: "微信", op: "act", commands: "type 晚上见\nkey return" }) }, { event: toolResult("全部做完，已核对。", SENT) }];
  const { shell, dsh, logs, box } = await wrapBox({ place: SWAP_AWAY });
  try {
    dsh.push("s1", ...SEND);
    await tick(20);
    shell.push({ id: "f", text: "两个窗口换个位置" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "done"), "f done");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 0, "let go, not stopped");
    dsh.push("s1", { event: deskCall("c2", { app: "微信", op: "act", commands: "type 好的" }) });
    await until(() => logs.some((m) => m.includes("went on acting")), "freed cleared");
    shell.push({ id: "f", stop: true });
    await until(() => dsh.calls.some((c) => c.endpoint === "session/cancel" && c.sessionId === "s1"), "s1 got a cancel");
  } finally {
    box.stop();
  }
});

test("做完判定: checked done by the host, a host step that leaves the front app alone: the last task is let go at once — no closing words needed; a tool call it makes after that is its own (it goes on, its end replaces the card)", async () => {
  const SEND = [{ event: deskCall("c1", { app: "微信", op: "act", commands: "type 晚上见\nkey return" }) }, { event: toolResult("全部做完，已核对。", SENT) }];
  const finishes = [];
  const { shell, dsh, box } = await wrapBox({ finishes, place: SWAP_AWAY });
  try {
    dsh.push("s1", ...SEND);
    await tick(20);
    shell.push({ id: "f", text: "两个窗口换个位置" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "done"), "f done by the host");
    assert.ok(!shell.statuses.some((s) => s.id === "f" && s.phase === "steered"));
    assert.equal(shell.statuses.find((s) => s.id === "e" && s.phase === "done").reply, "已在微信发出");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 0);
    assert.deepEqual(finishes, []);
    // the model was not done after all: it goes on, and its real end is reported as usual (not again)
    dsh.push("s1", { event: deskCall("c2", { app: "微信", op: "act", commands: "click 张三" }) }, { event: toolResult("✓ click 张三") }, { event: words("发好了") }, { event: end("completed") });
    await until(() => shell.statuses.filter((s) => s.id === "e" && s.phase === "done").length === 2, "e end");
    const last = shell.statuses.filter((s) => s.id === "e" && s.phase === "done")[1];
    assert.equal(last.reply, "发好了");
    assert.equal(last.again, undefined, "the model went on after the card: a real end");
  } finally {
    box.stop();
  }
});

test("quick tools: only what computer control needs; nothing narrowed before desktop is there", () => {
  const all = ["desktop", "bash", "read", "write", "edit", "web_search", "ask_user_question", "browser_tab_open", "browser_tab_act", "subagent", "workflow", "plugin_manager", "mcp__qiao__write_document", "mcp__qiao__memory_recall", "video_zoom", "schedule_create"];
  assert.deepEqual(quickAllow(new Set(all)), ["ask_user_question", "bash", "desktop", "edit", "mcp__qiao__memory_recall", "read", "schedule_create", "web_search", "write"]);
  assert.equal(quickAllow(new Set(all.filter((n) => n !== "desktop"))), null, "desktop not registered yet: restricting now would hide it when it comes");
  assert.equal(quickAllow(undefined), null);
  assert.ok(!QUICK_TOOLS.includes("cua_run_code"), "agent-scoped tools are not restrictable; never named");
  assert.equal(isQuickDir("/u/.dsh/qiao-desktop/quick", ["/u/.dsh/qiao-desktop/quick"]), true);
  assert.equal(isQuickDir("/u/.dsh/qiao-desktop/quick/", ["/u/.dsh/qiao-desktop/quick", "/private/u/quick"]), true);
  assert.equal(isQuickDir("/private/u/quick", ["/u/.dsh/qiao-desktop/quick", "/private/u/quick"]), true);
  assert.equal(isQuickDir("/u/projects/quick-notes", ["/u/.dsh/qiao-desktop/quick"]), false);
  assert.equal(isQuickDir(undefined, ["/q"]), false);
});

test("quick tools: workbench tools that write without a page open are given, the ones to look at are not", () => {
  const key = Symbol.for("qiao.workbench.directTools"), had = globalThis[key];
  try {
    delete globalThis[key];
    assert.deepEqual(directTools(), []);
    globalThis[key] = () => { throw new Error("x"); };
    assert.deepEqual(directTools(), []);
    globalThis[key] = () => ["ledger_add_entry", "gone_tool"];
    assert.deepEqual(quickAllow(new Set(["desktop", "present", "workbench_open", "board_add_card", "ledger_add_entry"]), directTools()), ["desktop", "ledger_add_entry"]);
  } finally {
    if (had === undefined) delete globalThis[key]; else globalThis[key] = had;
  }
});

test("quick tools: a workbench write waits for the whole sentence, and is a step a pause waits for", async () => {
  const { createListening, gateListening } = await import(join(PLUGIN, "lib/listen.js"));
  const key = Symbol.for("qiao.workbench.directTools"), had = globalThis[key];
  try {
    globalThis[key] = () => ["todo_add_item", "list_add"];
    for (const name of ["todo_add_item", "list_add"]) {
      const l = createListening();
      l.start("q1"); l.sent("q1", "m", "明天提醒我交报告"); l.saw("q1", "m");
      const held = gateListening(l, { sessionId: "q1", name, args: { title: "交报告" }, nameOf: () => null });
      assert.equal(await Promise.race([held.then(() => "ran"), new Promise((r) => setTimeout(() => r("held"), 30))]), "held", name);
      l.end("q1", "明天提醒我交报告，不对，是后天交合同");
      assert.equal((await held)?.kind, "deny");
    }
  } finally {
    if (had === undefined) delete globalThis[key]; else globalThis[key] = had;
  }
  assert.match(readFileSync(join(PLUGIN, "index.js"), "utf8"), /if \(!directTools\(\)\.includes\(exec\?\.name\)\) return next\(\);\s*const done = deskBusy\.run\(exec\?\.agent\?\.session\?\.id, \{ weighty: true \}\)/);
});

test("quick tools: the side browser is not there (its page is never on screen); its skills are turned back, others load", () => {
  assert.ok(!QUICK_TOOLS.some((n) => n.startsWith("browser_tab")));
  for (const name of ["sidebar-browser", "social-publish"]) assert.match(quickSkillGate("skill", { name }), /用户自己的浏览器/);
  assert.equal(quickSkillGate("skill", { name: "browser-skill" }), null);
  assert.equal(quickSkillGate("skill", {}), null);
  assert.equal(quickSkillGate("bash", { name: "sidebar-browser" }), null);
  const src = readFileSync(join(PLUGIN, "index.js"), "utf8");
  assert.match(src, /reason = appDataGate\(name, args,[^\n]*\n[^\n]*\n\s*else if \(\(reason = quickSkillGate\(name, args\)\)\)/, "asked only inside the quick-session branch");
});

test("做完判定 + 接着上一件说的 (follow): the last task checked done but no words yet — steered as before; writing its closing words — ended (N1, the card in the host's words) and the sentence goes in its session; a card already out for an earlier step takes this batch's line", async () => {
  const SEND = [{ event: deskCall("c1", { app: "微信", op: "act", commands: "type 晚上见\nkey return" }) }, { event: toolResult("全部做完，已核对。", SENT) }, { event: nextStep() }];
  const follow = async () => ({ follow: true, by: "test" });
  {
    const finishes = [];
    const { shell, dsh, box } = await wrapBox({ finishes, judge: follow });
    try {
      dsh.push("s1", ...SEND);
      await tick(20);
      shell.push({ id: "f", text: "两个窗口换个位置" });
      await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "steered"), "f steered");
      assert.deepEqual(finishes, []);
      assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 0);
    } finally {
      box.stop();
    }
  }
  const finishes = [];
  const { shell, dsh, box } = await wrapBox({ finishes, judge: follow });
  try {
    dsh.push("s1", ...SEND, ...WRITING);
    await tick(WRAP_HOLD_MS + 50);
    shell.push({ id: "f", text: "两个窗口换个位置" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "done"), "f done");
    assert.deepEqual(finishes, ["s1 true"]);
    assert.equal(shell.statuses.find((s) => s.id === "e" && s.phase === "done").reply, "已在微信发出");
    assert.equal(shell.statuses.find((s) => s.id === "f" && s.phase === "started").session, "s1", "in the same session");
  } finally {
    box.stop();
  }
  // 先出过卡片（更早那一步核对过发出了），后来一批摆窗口全做完：收尾时卡片换成这一批的话
  const { shell: sh2, dsh: d2, box: b2 } = await wrapBox({ judge: follow });
  try {
    d2.push("s1", { event: deskCall("c0", { app: "微信", op: "act", commands: "type 你好\nkey return" }) }, { event: toolResult("全部做完，已核对。", SENT) }, streamStart(), streamChunk({ type: "text-delta", text: "发" }));
    await until(() => sh2.statuses.some((s) => s.id === "e" && s.early), "early card");
    d2.push("s1", { event: deskCall("c1", { app: "飞书", op: "act", commands: "window 左半" }) }, { event: toolResult("✓ window 左半\n全部做完。") }, { event: nextStep() }, ...WRITING);
    await tick(WRAP_HOLD_MS + 50);
    sh2.push({ id: "f", text: "两个窗口换个位置" });
    await until(() => sh2.statuses.some((s) => s.id === "f" && s.phase === "done"), "f done");
    const lines = sh2.statuses.filter((s) => s.id === "e" && s.phase === "done").map((s) => s.reply);
    assert.deepEqual(lines, ["已在微信发出", "飞书里做好了", "飞书里做好了"]);
  } finally {
    b2.stop();
  }
});

test("N1: unsure keeps the steer — a tool call after the result, a ✗, no next step, not one thing, a tool call being written, unchecked with no words yet, a batch ending in typing, words only just started, a desktop call running; checked done by the host goes as a new one", async () => {
  const call = deskCall("c1", { app: "微信", op: "act", commands: "window 右半" });
  const cases = [
    { name: "tool call in flight", events: [{ event: call }, { event: toolResult("全部做完。") }, { event: nextStep() }, ...WRITING, { event: deskCall("c2", { app: "飞书", op: "act", commands: "window 左半" }) }] },
    { name: "a ✗ line", events: [{ event: deskCall("c1", { app: "微信", op: "act", commands: "click 保存\nexpect 已保存" }) }, { event: toolResult("✓ click 保存\n✗ expect 已保存：没等到") }, { event: nextStep() }, ...WRITING] },
    { name: "no next step", events: [{ event: call }, { event: toolResult("全部做完。") }] },
    { name: "not one thing", kind: false, events: [...WINDOW_DONE, ...WRITING] },
    { name: "tool call being written", events: [...WINDOW_DONE, streamStart(), streamChunk({ type: "text-delta", text: "再" }), streamChunk({ type: "tool-call-delta", index: 0, name: "desktop", argumentsDelta: "{" })] },
    { name: "unchecked, no words yet (the model may be about to arrange the other window, review B1)", events: WINDOW_DONE },
    { name: "the batch ended in typing, not sent yet (review B1)", events: [{ event: deskCall("c1", { app: "微信", op: "act", commands: "click 输入框\ntype 晚上见" }) }, { event: toolResult("✓ click 输入框\n✓ type 晚上见\n全部做完。") }, { event: nextStep() }, ...WRITING] },
    { name: "words only just started", hold: 0, events: [...WINDOW_DONE, ...WRITING] },
    { name: "search: cmd+f, a name, Return — checked as sent (review)", events: [{ event: deskCall("c1", { app: "微信", op: "act", commands: "key cmd+f\ntype 张三\nkey return" }) }, { event: toolResult("全部做完，已核对。", SENT) }, { event: nextStep() }] },
    { name: "address bar and Return (review)", events: [{ event: deskCall("c1", { app: "浏览器", op: "act", commands: "click 地址栏\ntype example.com\nkey return" }) }, { event: toolResult("全部做完，已核对。", { done: { did: "send", app: "浏览器" } }) }, { event: nextStep() }] },
    { name: "password and Return (review)", events: [{ event: deskCall("c1", { app: "网页", op: "act", commands: "click 密码\ntype 123456\nkey return" }) }, { event: toolResult("全部做完，已核对。", { done: { did: "send", app: "网页" } }) }, { event: nextStep() }] },
    { name: "shift+Return, a new line (review)", events: [{ event: deskCall("c1", { app: "微信", op: "act", commands: "type 第一行\nkey shift+return" }) }, { event: toolResult("全部做完，已核对。", SENT) }, { event: nextStep() }] },
    { name: "「发送给朋友」 opens a picker (review)", events: [{ event: deskCall("c1", { app: "微信", op: "act", commands: "click 发送给朋友" }) }, { event: toolResult("全部做完，已核对。", SENT) }, { event: nextStep() }] },
    { name: "checked set, then a box clicked and a password typed (review)", events: [{ event: deskCall("c1", { app: "网页", op: "act", commands: "check 同意\nclick 输入框\ntype 密码" }) }, { event: toolResult("全部做完，已核对。", { done: { did: "set", app: "网页" } }) }, { event: nextStep() }] },
    { name: "checked send, then the next message typed (review)", events: [{ event: deskCall("c1", { app: "微信", op: "act", commands: "type 第一条\nkey return\ntype 第二条" }) }, { event: toolResult("全部做完，已核对。", SENT) }, { event: nextStep() }] },
    { name: "a lone checked tick before 登录 (review)", events: [{ event: deskCall("c1", { app: "网页", op: "act", commands: "check 我已阅读并同意" }) }, { event: toolResult("全部做完，已核对。", { done: { did: "set", app: "网页" } }) }, { event: nextStep() }] },
    { name: "words written a little while, less than WRAP_HOLD_MS (review)", hold: 400, events: [...WINDOW_DONE, ...WRITING] },
    { name: "a checked step that only did something (opened 张三's chat), no words yet: typing and Return may follow (review)", events: [{ event: deskCall("c1", { app: "微信", op: "act", commands: "click 张三" }) }, { event: toolResult("✓ click 张三\n全部做完，看了截图，做成了。", { done: { did: "do", app: "微信" } }) }, { event: nextStep() }] },
    { name: "a desktop call is running in the session", busy: () => true, events: [...WINDOW_DONE, ...WRITING] },
  ];
  // 宿主核对过做成了的（meta.done）：做完判定（定稿 §4）不再等模型写字——新的一句照新的一件走；新的一件碰前台（这里是摆窗口），
  // 不能一起做；模型还没写收尾的字（它可能还要接着做），暂停那一轮，列在输入框上带「继续」，不出「做完了」卡片（复审 f7ad31bed）
  const checked = /checked as sent|address bar|password and Return|shift\+Return|发送给朋友|lone checked tick|checked step that only did/;
  for (const c of cases) {
    const finishes = [];
    const newWords = [];
    const { shell, dsh, box } = await wrapBox({ kind: c.kind ?? true, finishes, newWords, busy: c.busy });
    try {
      dsh.push("s1", ...c.events);
      await tick(c.hold ?? WRAP_HOLD_MS + 50);
      shell.push({ id: "f", text: "两个窗口换个位置" });
      if (checked.test(c.name)) {
        await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "done"), `${c.name}: f done by the host`);
        assert.ok(!shell.statuses.some((s) => s.id === "f" && s.phase === "steered"), c.name);
        assert.equal(dsh.calls.filter((x) => x.endpoint === "session/cancel" && x.sessionId === "s1").length, 1, `${c.name}: the last turn is paused`);
        await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), `${c.name}: listed with 继续`);
        assert.deepEqual(finishes, [], `${c.name}: not ended as done`);
        assert.ok(!shell.statuses.some((s) => s.id === "e" && s.phase === "done"), `${c.name}: no 做完了 card`);
        assert.deepEqual(newWords, [], c.name);
        continue;
      }
      await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "steered"), `${c.name}: f steered`);
      assert.deepEqual(finishes, [], c.name);
      assert.ok(!shell.statuses.some((s) => s.id === "e" && s.phase === "done"), c.name);
      assert.ok(!dsh.calls.some((x) => x.endpoint === "commands/execute"), c.name);
      assert.deepEqual(newWords, ["s1"], `${c.name}: the steer counts as new words`);
    } finally {
      box.stop();
    }
  }
});

test("N2: only a whole sentence put into the running task counts as new words — not the pieces of a new recording said into it, nor the 「说完了」 of the turn started while talking", async () => {
  const said = { P1: "改成后天", P2: "改成后天", W: "改成后天" };
  const hearing = hearingOf(said);
  const shell = fakeShell([]);
  const { dsh, calls, send } = streamingDsh();
  const newWords = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen: createListening(), talkGate: async () => "go", onNewWords: (sid) => newWords.push(sid), log: () => {}, fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "a", text: "给张三发明天开会" });
    await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "started"), "a started");
    send(stepT(1), mine("a"), ev("tool/call", { turn: 1, name: "desktop" }));
    await tick(20);
    for (const wav of ["P1", "P2"]) { shell.push({ id: "b", audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); await tick(10); }
    await until(() => calls.some((c) => c.endpoint === "session/prompt" && String(c.requestId).startsWith("b~o")), "steered while talking");
    assert.deepEqual(newWords, [], "pieces still being said");
    shell.push({ id: "b", audio: "W" });
    await until(() => shell.statuses.some((x) => x.id === "b" && x.phase === "steered"), "b steered");
    assert.deepEqual(newWords, ["s1"]);
  } finally {
    box.stop();
  }
  // 说到一半开始的这一轮：后来的停顿、说完了都是这一句自己的，不算
  const said2 = { P1: "打开微信给张三", P2: "打开微信给张三", P3: "打开微信给张三发明天开会", P4: "打开微信给张三发明天开会", F: "打开微信给张三发明天开会。" };
  const hearing2 = hearingOf(said2);
  const shell2 = fakeShell([]);
  const dsh2 = fakeDsh();
  const newWords2 = [];
  const box2 = createQuick({ api: "http://x/quick/agent", token: "tok", dsh: dsh2, hearing: hearing2, cwd: "/q", mkdir: async () => {}, listen: createListening(), onNewWords: (sid) => newWords2.push(sid), log: () => {}, fetchImpl: shell2.fetchImpl });
  try {
    for (const wav of ["P1", "P2", "P3", "P4"]) { shell2.push({ id: "v", audio: wav, partial: true }); await until(() => hearing2.calls.includes(wav), wav); await tick(10); }
    await until(() => prompts(dsh2).length === 2, "started, then steered what was heard");
    shell2.push({ id: "v", audio: "F" });
    await until(() => prompts(dsh2).some((p) => p.requestId === "v~f"), "said it is over");
    assert.deepEqual(newWords2, []);
  } finally {
    box2.stop();
  }
});

test("N2: words that answer the approval waiting in the box and say more go in as a steer, but do not stop the batch just allowed; a plain steer later does", async () => {
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const newWords = [];
  const { shownOptions, optionText } = await import(join(PLUGIN, "lib/spoken-answer.js"));
  const pickAnswer = async (question, said) => ({ label: shownOptions(question).find((o) => optionText(question, o) === "允许")?.label ?? null, more: said.length > 2 });
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, pickAnswer, onNewWords: (sid) => newWords.push(sid), log: () => {}, fetchImpl: shell.fetchImpl });
  try {
    shell.push({ id: "a", text: "清理一下下载文件夹" });
    await until(() => shell.statuses.some((s) => s.id === "a" && s.phase === "started"), "a started");
    const request = { agent: { session: { id: "s1" } }, toolName: "bash", displayReason: { zh: "要清理下载文件夹" }, signal: new AbortController().signal };
    const allowed = box.approve(request, () => new Promise(() => {}));
    await until(() => shell.statuses.some((s) => s.phase === "ask"), "shown");
    shell.push({ id: "b", text: "可以，另外把窗口放左边", ask: shell.statuses.find((s) => s.phase === "ask").ask.id });
    await until(() => shell.statuses.some((s) => s.id === "b" && s.phase === "steered"), "b steered");
    assert.equal(await allowed, "allowed-once");
    assert.deepEqual(newWords, []);
    shell.push({ id: "c", text: "再把飞书放右边" });
    await until(() => shell.statuses.some((s) => s.id === "c" && s.phase === "steered"), "c steered");
    assert.deepEqual(newWords, ["s1"]);
  } finally {
    box.stop();
  }
});

test("N1 (a follow-up): the model calls a tool while the stop is being sent (connection still coming): looked at again just before, it is not ended — the words steer", async () => {
  const finishes = [];
  const { shell, dsh, box } = await wrapBox({ finishes, judge: async () => ({ follow: true, by: "test" }) });
  try {
    dsh.push("s1", ...WINDOW_DONE, ...WRITING);
    await tick(WRAP_HOLD_MS + 50);
    let release;
    const gate = new Promise((r) => { release = r; });
    const peer = dsh.peer;
    dsh.peer = async () => { await gate; return peer(); };
    shell.push({ id: "f", text: "两个窗口换个位置" });
    await tick(30);
    dsh.push("s1", { event: deskCall("c2", { app: "飞书", op: "act", commands: "window 左半" }) });
    await tick(20);
    release();
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "steered"), "f steered");
    assert.deepEqual(finishes, []);
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/cancel"));
    assert.ok(!shell.statuses.some((s) => s.id === "e" && s.phase === "done"));
  } finally {
    box.stop();
  }
});

test("N1 (a follow-up): dsh ends the stopped turn at once, inside session/cancel — the box gets only the host's card (early, then again), never 停下了", async () => {
  const finishes = [];
  const { shell, dsh, box } = await wrapBox({ finishes, judge: async () => ({ follow: true, by: "test" }) });
  const call = dsh.call;
  dsh.call = async (peer, endpoint, args) => {
    if (endpoint === "session/cancel") {
      dsh.calls.push({ endpoint, ...args.request });
      dsh.push(args.request.sessionId, { event: end("aborted", { reason: { kind: "user" } }) });
      // 让 watch 先处理到这一轮的结局再返回：卡片要是在 cancel 之后才出，这里就会先看到「停下了」
      await tick(30);
      return { accepted: true };
    }
    return call(peer, endpoint, args);
  };
  try {
    dsh.push("s1", ...WINDOW_DONE, ...WRITING);
    await tick(WRAP_HOLD_MS + 50);
    shell.push({ id: "f", text: "两个窗口换个位置" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "done"), "f done");
    await tick(30);
    const e = shell.statuses.filter((s) => s.id === "e" && s.phase !== "started");
    assert.deepEqual(e, [
      { id: "e", phase: "done", reply: "微信里做好了", early: true, session: "s1", acted: true },
      { id: "e", phase: "done", reply: "微信里做好了", again: true, session: "s1", acted: true },
    ]);
    assert.deepEqual(finishes, ["s1 true"]);
  } finally {
    box.stop();
  }
});

test("N1 + 叫停: 「停」 said while the last task only has its closing words left is a stop (the take-back judgment), not a wrap-up — one cancel, no host card", async () => {
  const finishes = [];
  const { shell, dsh, box } = await wrapBox({ finishes, dropGate: async (said) => said === "停" });
  try {
    dsh.push("s1", ...WINDOW_DONE, ...WRITING);
    await tick(WRAP_HOLD_MS + 50);
    shell.push({ id: "f", text: "停", said: true });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "dropped"), "f dropped");
    await tick(30);
    assert.deepEqual(finishes, []);
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 1);
    assert.ok(!shell.statuses.some((s) => s.id === "e" && s.early));
  } finally {
    box.stop();
  }
});

/**
 * 定稿 §5：e「微信放右边」交给了大模型、正在做（一批在跑，没做完）；f 判成另一件（addOnGate）。f 的整句决策回答「快模型在 app 里做」。
 * usingApps：e 正在操作的应用（appsOf）；heavy()：e 正在跑的是不是有后果的一步（weighty）。
 */
async function otherBox({ app, usingApps = [{ name: "微信", id: "com.tencent.xinWeChat" }], heavy = () => false, place = null, more = {} } = {}) {
  const shell = fakeShell([{ id: "e", text: "微信放右边" }]);
  const dsh = wrapDsh();
  const logs = [];
  const fastAsked = [];
  const newWords = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: (m) => logs.push(m), fetchImpl: shell.fetchImpl,
    kindGate: async (said, _signal, extra) => {
      if (said === "微信放右边") return false;
      fastAsked.push(Boolean(extra?.fast));
      // place：宿主直接做的（front: false 是不碰前台的那种）；没给就是快模型在 app 里做
      if (place) return { early: true, choice: "做一件事", place };
      return { early: true, choice: "做一件事", place: null, fast: extra?.fast && app ? { ability: "fast", app, confidence: 0.95, maxMs: 5000 } : null };
    },
    direct: { windows: async () => (place ? [{ app: "微信" }] : []), usable: () => Boolean(place), arm: () => {}, name: "do" },
    fastOn: () => true, fastGate: async () => true,
    addOnGate: async () => "other",
    judge: async () => ({ follow: false, by: "test" }),
    onNewWords: (sid) => newWords.push(sid),
    appsOf: () => usingApps, weighty: () => heavy(), ...more });
  await until(() => dsh.streams.has("s1"), "following the session");
  dsh.push("s1", { event: mine("e") }, { event: stepT(1) }, { event: deskCall("c1", { app: "微信", op: "act", commands: "click 张三\ntype 晚上见" }) });
  await tick(20);
  return { shell, dsh, logs, fastAsked, newWords, box };
}

/** 宿主直接做、声明了不碰前台应用的一项（lib/direct.js front: false，音量这类）。 */
const AWAY_PLACE = { ability: "volume", groups: [], confidence: 0.95, front: false };

test("另一件 (定稿 §5) the fast way (L1), even in another app: routed like a new one (not to the model), but the running one is paused first — only a host step that leaves the front app alone goes alongside", async () => {
  const { shell, dsh, logs, fastAsked, box } = await otherBox({ app: { name: "计算器", id: "com.apple.calculator" } });
  try {
    shell.push({ id: "f", text: "算一下 37 乘 48" });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "e paused, 继续 offered");
    assert.deepEqual(fastAsked, [true], "the whole-sentence call asked about the fast way");
    assert.ok(dsh.calls.some((c) => c.endpoint === "commands/execute"), "done by the fast way");
    assert.equal(shell.statuses.find((s) => s.id === "f" && s.phase === "started").session, "s2", "in a new session");
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/prompt" && String(c.requestId).startsWith("f")), "not handed to the model, not steered");
    const cut = dsh.calls.findIndex((c) => c.endpoint === "session/cancel" && c.sessionId === "s1");
    assert.ok(cut >= 0 && cut < dsh.calls.findIndex((c) => c.endpoint === "commands/execute"), "paused before the new one acts");
    assert.ok(!logs.some((m) => m.includes("both go on")), logs.join(" | "));
  } finally {
    box.stop();
  }
});

test("另一件 (定稿 §5) a host step that declares it leaves the front app alone (front: false): both go on, each reports its own end; the stop button stops the one alongside too", async () => {
  const { shell, dsh, logs, box } = await otherBox({ place: AWAY_PLACE });
  try {
    shell.push({ id: "f", text: "声音调小一点" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "done"), "f done by the host");
    assert.ok(dsh.calls.some((c) => c.endpoint === "commands/execute"), "done by the host");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 0, "the running one goes on");
    assert.ok(logs.some((m) => m.includes("both go on")), logs.join(" | "));
    assert.ok(!shell.statuses.some((s) => s.phase === "resumable"));
    // stop: the one alongside is stopped too
    shell.push({ id: "f", stop: true });
    await until(() => dsh.calls.some((c) => c.endpoint === "session/cancel" && c.sessionId === "s1"), "s1 stopped");
  } finally {
    box.stop();
  }
  // the one running alongside ends and reports as usual
  const two = await otherBox({ place: AWAY_PLACE });
  try {
    two.shell.push({ id: "f", text: "声音调小一点" });
    await until(() => two.shell.statuses.some((s) => s.id === "f" && s.phase === "done"), "f done");
    two.dsh.push("s1", { event: toolResult("✓ click 张三\n✓ type 晚上见\n全部做完。") }, { event: words("写好了") }, { event: end("completed") });
    await until(() => two.shell.statuses.some((s) => s.id === "e" && s.phase === "done"), "e done");
    assert.equal(two.shell.statuses.find((s) => s.id === "e" && s.phase === "done").reply, "写好了");
  } finally {
    two.box.stop();
  }
  // front: false, but aimed at the window the running one works in: paused
  const three = await otherBox({ place: { ...AWAY_PLACE, groups: [{ app: { name: "WeChat", id: "com.tencent.xinWeChat" }, how: "静音" }] } });
  try {
    three.shell.push({ id: "f", text: "微信静音" });
    await until(() => three.shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "e paused");
  } finally {
    three.box.stop();
  }
  // an ability that does not declare front: false (window, page, zoom…) counts as touching the front app
  const four = await otherBox({ place: { ability: "window", groups: [], confidence: 0.95 } });
  try {
    four.shell.push({ id: "f", text: "两个窗口换个位置" });
    await until(() => four.shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "e paused");
  } finally {
    four.box.stop();
  }
});

test("另一件 (定稿 §5) in the same app: the running one is paused (no 停下了), the new one done the fast way; then the box offers 继续, and 继续 goes on in the paused one's session", async () => {
  const { shell, dsh, logs, box } = await otherBox({ app: { name: "微信", id: "com.tencent.xinWeChat" } });
  try {
    shell.push({ id: "f", text: "把微信字体调大" });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "继续 offered");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel" && c.sessionId === "s1").length, 1, "paused");
    const cut = dsh.calls.findIndex((c) => c.endpoint === "session/cancel");
    const did = dsh.calls.findIndex((c) => c.endpoint === "commands/execute");
    assert.ok(cut >= 0 && did > cut, "paused before the new one started");
    const order = shell.statuses.map((s) => `${s.id} ${s.phase}`);
    assert.ok(order.indexOf("f done") < order.indexOf("e resumable"), "继续 only once the new one is over");
    assert.ok(!shell.statuses.some((s) => s.id === "e" && (s.phase === "failed" || s.phase === "done")), "no 停下了 for the paused one");
    assert.deepEqual(shell.statuses.find((s) => s.phase === "resumable"), { id: "e", phase: "resumable", text: "微信放右边", session: "s1" });
    assert.ok(logs.some((m) => m.includes("paused e")), logs.join(" | "));
    // 继续 in the box
    const followed = dsh.streams.get("s1");
    shell.push({ id: "e", answer: { resume: true } });
    await until(() => shell.statuses.filter((s) => s.id === "e" && s.phase === "started").length === 2, "e started again");
    await until(() => dsh.streams.get("s1") !== followed, "following s1 again");
    const again = dsh.calls.find((c) => c.endpoint === "session/prompt" && c.requestId === "e~r1");
    assert.deepEqual([again.sessionId, again.mode, again.content[0].text], ["s1", "queue", quickLib.RESUME_NOTE]);
    assert.deepEqual(shell.statuses.filter((s) => s.id === "e" && s.phase === "started")[1], { id: "e", phase: "started", text: "微信放右边", session: "s1", follow: true });
    dsh.push("s1", { event: mine("e~r1") }, { event: words("放好了") }, { event: end("completed") });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "done"), "e done after 继续");
    assert.equal(shell.statuses.find((s) => s.id === "e" && s.phase === "done").reply, "放好了");
    // a second 继续 does nothing
    shell.push({ id: "e", answer: { resume: true } });
    await tick(30);
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/prompt" && String(c.requestId).startsWith("e~r")).length, 1);
  } finally {
    box.stop();
  }
});

test("继续, then paused again (复审 4): the box id stays plain (no ~) every time — only the prompt into the session carries ~r<n> — so 继续 works a second time", async () => {
  const { shell, dsh, box } = await otherBox({ app: { name: "微信", id: "com.tencent.xinWeChat" } });
  try {
    shell.push({ id: "f", text: "把微信字体调大" });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "继续 offered");
    let followed = dsh.streams.get("s1");
    shell.push({ id: "e", answer: { resume: true } });
    await until(() => dsh.streams.get("s1") !== followed, "following s1 again");
    dsh.push("s1", { event: mine("e~r1") }, { event: stepT(2) }, { event: deskCall("c2", { app: "微信", op: "act", commands: "click 李四" }) });
    await tick(20);
    // something else again while the resumed one works: paused again, under its own plain id
    shell.push({ id: "g", text: "把微信字体调小" });
    await until(() => shell.statuses.filter((s) => s.id === "e" && s.phase === "resumable").length === 2, "继续 offered again");
    assert.ok(shell.statuses.every((s) => !String(s.id).includes("~")), shell.statuses.map((s) => s.id).join(","));
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel" && c.sessionId === "s1").length, 2);
    followed = dsh.streams.get("s1");
    shell.push({ id: "e", answer: { resume: true } });
    await until(() => dsh.calls.some((c) => c.endpoint === "session/prompt" && c.requestId === "e~r2"), "goes on a second time");
    await until(() => dsh.streams.get("s1") !== followed, "following s1 again");
    dsh.push("s1", { event: mine("e~r2") }, { event: words("放好了") }, { event: end("completed") });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "done"), "e done");
  } finally {
    box.stop();
  }
});

test("paused one after another (复审 3): each paused task is listed once the newest one is over, each with its own 继续; 「不用了」 drops the latest from the list", async () => {
  const shell = fakeShell([{ id: "e", text: "微信放右边" }]);
  const dsh = wrapDsh();
  const dropped = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {}, fetchImpl: shell.fetchImpl,
    kindGate: async (said, _signal, extra) => (said === "调小声音" ? { early: true, choice: "做一件事", place: { ability: "window", groups: [], confidence: 0.95 } } : said === "微信放右边" || !extra ? false : { early: false, choice: "做一件事", place: null }),
    direct: { windows: async () => [{ app: "微信" }], usable: () => true, arm: () => {}, name: "do" },
    addOnGate: async () => "other",
    dropGate: async (said, _signal, doing) => {
      dropped.push([said, doing]);
      return said === "不用了";
    },
    judge: async () => ({ follow: false, by: "test" }) });
  try {
    await until(() => dsh.streams.has("s1"), "e followed");
    dsh.push("s1", { event: mine("e") }, { event: stepT(1) });
    // f (to the model, in s2) pauses e; g (done by the host) pauses f
    shell.push({ id: "f", text: "给张三发明天开会" });
    await until(() => dsh.streams.has("s2"), "f followed");
    dsh.push("s2", { event: mine("f") }, { event: stepT(1) });
    await tick(20);
    assert.ok(!shell.statuses.some((s) => s.phase === "resumable"), "nothing listed while the new one runs");
    shell.push({ id: "g", text: "调小声音" });
    await until(() => shell.statuses.some((s) => s.id === "g" && s.phase === "done"), "g done");
    await until(() => shell.statuses.filter((s) => s.phase === "resumable").length === 2, "both listed");
    assert.deepEqual(shell.statuses.filter((s) => s.phase === "resumable").map((s) => [s.id, s.text]), [["e", "微信放右边"], ["f", "给张三发明天开会"]]);
    assert.deepEqual(dsh.calls.filter((c) => c.endpoint === "session/cancel").map((c) => c.sessionId), ["s1", "s2"]);
    // 「不用了」 with nothing running: the latest listed one (f) goes from the list; the sentence is not handed over
    shell.push({ id: "h", text: "不用了" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "resume-gone"), "f dropped from the list");
    assert.deepEqual(dropped.at(-1), ["不用了", "给张三发明天开会"]);
    assert.ok(shell.statuses.some((s) => s.id === "h" && s.phase === "dropped"));
    assert.ok(!shell.statuses.some((s) => s.id === "e" && s.phase === "resume-gone"), "e is still listed");
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/prompt" && c.requestId === "h"));
    // e still goes on with 继续
    shell.push({ id: "e", answer: { resume: true } });
    await until(() => dsh.calls.some((c) => c.endpoint === "session/prompt" && c.requestId === "e~r1"), "e goes on");
    // f is gone: its 继续 does nothing
    shell.push({ id: "f", answer: { resume: true } });
    await tick(30);
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/prompt" && String(c.requestId).startsWith("f~")));
  } finally {
    box.stop();
  }
});

test("停 said twice with a task paused (12-22): the second one is still about the one just stopped — the paused one stays; 不用了 later drops it", async () => {
  const shell = fakeShell([{ id: "e", text: "微信放右边" }]);
  const dsh = wrapDsh();
  let later = 0;
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {}, fetchImpl: shell.fetchImpl, now: () => Date.now() + later,
    kindGate: async () => false, addOnGate: async () => "other", judge: async () => ({ follow: false, by: "test" }),
    dropGate: async (said, _signal, doing) => (["停", "不用了"].includes(said) ? (doing ? true : "end") : false) });
  const gone = () => shell.statuses.some((s) => s.id === "e" && s.phase === "resume-gone");
  const over = (id) => until(() => shell.statuses.some((s) => s.id === id && s.phase === "dropped"), `${id} dropped`);
  try {
    await until(() => dsh.streams.has("s1"), "e followed");
    dsh.push("s1", { event: mine("e") }, { event: stepT(1) });
    shell.push({ id: "f", text: "给张三发明天开会" });
    await until(() => dsh.streams.has("s2"), "f followed");
    dsh.push("s2", { event: mine("f") }, { event: stepT(1) });
    await tick(20);
    shell.push({ id: "g", text: "停", said: true });
    await over("g");
    dsh.push("s2", { event: endT(1, "aborted", { reason: { kind: "user" } }) });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "e listed");
    shell.push({ id: "h", text: "停", said: true });
    await over("h");
    await tick(20);
    assert.equal(gone(), false, "e can still go on");
    assert.equal(shell.statuses.find((s) => s.id === "h" && s.phase === "dropped").stopped, undefined, "listening goes on");
    later = 20_000;
    shell.push({ id: "i", text: "不用了", said: true });
    await over("i");
    assert.equal(gone(), true);
  } finally {
    box.stop();
  }
});

test("另一件 (定稿 §5) while the running one is typing or sending: it is paused only once that batch is done, never half way; the new one shows as started meanwhile", async () => {
  let typing = true;
  const { shell, dsh, logs, box } = await otherBox({ app: { name: "微信", id: "com.tencent.xinWeChat" }, heavy: () => typing });
  try {
    shell.push({ id: "f", text: "把微信字体调大" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "started"), "f shown as started while it waits");
    await tick(300);
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 0, "not stopped in the middle of typing");
    assert.ok(!dsh.calls.some((c) => c.endpoint === "commands/execute"), "the new one waits for it");
    assert.ok(logs.some((m) => m.includes("in the middle of typing or sending")), logs.join(" | "));
    typing = false;
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "done"), "f done");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 1, "paused once the batch was done");
  } finally {
    box.stop();
  }
});

test("另一件 (复审 5) waiting for the running one's typing: the stop button stops both — the running one and the new one waiting", async () => {
  const { shell, dsh, box } = await otherBox({ app: { name: "微信", id: "com.tencent.xinWeChat" }, heavy: () => true });
  try {
    shell.push({ id: "f", text: "把微信字体调大" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "started"), "f waiting");
    shell.push({ id: "f", stop: true });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "failed"), "f stopped");
    assert.equal(shell.statuses.find((s) => s.id === "f" && s.phase === "failed").error, "停下了");
    assert.ok(dsh.calls.some((c) => c.endpoint === "session/cancel" && c.sessionId === "s1"), "the running one stopped");
    assert.ok(!dsh.calls.some((c) => c.endpoint === "commands/execute"), "the new one never acted");
    assert.ok(!shell.statuses.some((s) => s.phase === "resumable"), "stopped, not paused");
  } finally {
    box.stop();
  }
});

// 12-23 真机：一局 2048 被当成「正在打字」，另一句话等了 42 秒；中间说的「停」也排在后面。
test("另一件 while a program plays on: it is asked to stop at its next step, and the new one goes on as soon as it did", async () => {
  let playing = true;
  const yields = [];
  const { shell, dsh, newWords, box } = await otherBox({ app: { name: "微信", id: "com.tencent.xinWeChat" }, heavy: () => playing, more: { onYield: (sid) => { yields.push(sid); setTimeout(() => { playing = false; }, 50); } } });
  try {
    shell.push({ id: "f", text: "把微信字体调大" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "done"), "f done");
    assert.deepEqual(yields, ["s1"]);
    assert.deepEqual(newWords, [], "a batch that types is not cut at a line");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel" && c.sessionId === "s1").length, 1);
  } finally {
    box.stop();
  }
});

test("另一件 waiting for the running one's batch: a spoken 停 stops both at once, it does not queue behind the wait; other words do not", async () => {
  const { shell, dsh, box } = await otherBox({ app: { name: "微信", id: "com.tencent.xinWeChat" }, heavy: () => true, more: { dropGate: async (text) => text === "停" } });
  try {
    shell.push({ id: "f", text: "把微信字体调大" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "started"), "f waiting");
    shell.push({ id: "g", text: "好的", said: true });
    await tick(300);
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 0);
    shell.push({ id: "h", text: "停", said: true });
    await until(() => dsh.calls.some((c) => c.endpoint === "session/cancel" && c.sessionId === "s1"), "the running one stopped");
    await until(() => shell.statuses.some((s) => s.id === "f" && /^(failed|dropped)$/.test(s.phase)), "f stopped");
    assert.ok(!dsh.calls.some((c) => c.endpoint === "commands/execute"), "the new one never acted");
  } finally {
    box.stop();
  }
});

test("另一件 (复审 f7ad31bed 2) the wait for the running one's typing runs out: never cut — the new one shows 「稍等」, the batch runs to its end (no stop at a line, no cancel), then it is paused", async () => {
  let typing = true;
  const { shell, dsh, newWords, box } = await otherBox({ app: { name: "微信", id: "com.tencent.xinWeChat" }, heavy: () => typing, more: { pauseWaitMs: 150 } });
  try {
    shell.push({ id: "f", text: "把微信字体调大" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "notice"), "稍等 shown");
    assert.deepEqual(shell.statuses.filter((s) => s.id === "f" && s.phase === "notice").map((s) => [s.text, s.wait]), [["稍等", true]], "a wait notice, not a system prompt (Esc stays a stop)");
    await tick(400);
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 0, "not cancelled while the batch runs");
    assert.deepEqual(newWords, [], "the batch is not cut at a line");
    assert.ok(!dsh.calls.some((c) => c.endpoint === "commands/execute"), "the new one still waits");
    assert.equal(shell.statuses.filter((s) => s.id === "f" && s.phase === "notice").length, 1, "said once");
    typing = false; // the batch is over
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "paused");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel" && c.sessionId === "s1").length, 1);
  } finally {
    box.stop();
  }
});

test("另一件 (复审 6c3ab104e 1) the running one's batch never returns: past pauseMaxMs it is stopped and paused anyway, listed with 继续", async () => {
  const { shell, dsh, logs, box } = await otherBox({ app: { name: "微信", id: "com.tencent.xinWeChat" }, heavy: () => true, more: { pauseWaitMs: 200, pauseMaxMs: 600 } });
  try {
    shell.push({ id: "f", text: "把微信字体调大" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "notice"), "稍等 shown");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 0, "still waiting at 稍等");
    await tick(500);
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "paused at the cap");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel" && c.sessionId === "s1").length, 1);
    assert.ok(dsh.calls.some((c) => c.endpoint === "commands/execute"), "the new one went on");
    assert.ok(logs.some((m) => m.includes("pausing it anyway")), logs.join(" | "));
  } finally {
    box.stop();
  }
});

test("另一件 (复审 6c3ab104e 2) the stop (Esc) while 「稍等」 shows still stops both", async () => {
  const { shell, dsh, box } = await otherBox({ app: { name: "微信", id: "com.tencent.xinWeChat" }, heavy: () => true, more: { pauseWaitMs: 100 } });
  try {
    shell.push({ id: "f", text: "把微信字体调大" });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "notice" && s.text === "稍等"), "稍等 shown");
    shell.push({ id: "f", stop: true });
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "failed"), "f stopped");
    assert.equal(shell.statuses.find((s) => s.id === "f" && s.phase === "failed").error, "停下了");
    assert.ok(dsh.calls.some((c) => c.endpoint === "session/cancel" && c.sessionId === "s1"), "the running one stopped");
    assert.ok(!dsh.calls.some((c) => c.endpoint === "commands/execute"));
  } finally {
    box.stop();
  }
});

test("做完判定 (复审 6c3ab104e 3): its card came out early (checked, a few words written) and then it is paused: the card is told 还没做完, not left at 做完了", async () => {
  const finishes = [];
  const { shell, dsh, box } = await wrapBox({ finishes });
  try {
    dsh.push("s1", { event: deskCall("c1", { app: "微信", op: "act", commands: "type 晚上见\nkey return" }) }, { event: toolResult("全部做完，已核对。", SENT) }, { event: nextStep() }, streamStart(), streamChunk({ type: "text-delta", text: "已" }));
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "done" && s.early), "card out early");
    shell.push({ id: "f", text: "查一下明天北京天气" });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "paused"), "card told 还没做完");
    assert.deepEqual(shell.statuses.find((s) => s.id === "e" && s.phase === "paused"), { id: "e", phase: "paused", text: "微信放右边", session: "s1" });
    assert.deepEqual(finishes, [], "not ended as done");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel" && c.sessionId === "s1").length, 1);
    await until(() => shell.statuses.some((s) => s.id === "f" && s.phase === "started"), "f started");
    dsh.push("s2", { event: mine("f") }, { event: words("明天北京晴") }, { event: end("completed") });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "listed with 继续");
    assert.equal(shell.statuses.filter((s) => s.id === "e" && s.phase === "done").length, 1, "no other done for it");
  } finally {
    box.stop();
  }
});

test("「继续刚才那个」 said (用户 12-22): the paused one goes on in its own session under this sentence's id, the words and a note handed in; other sentences go their own way; past RESUME_SAID_MS not asked", async () => {
  let at = 1_000_000;
  const asked = [];
  const { shell, dsh, box } = await otherBox({ app: { name: "微信", id: "com.tencent.xinWeChat" },
    more: { now: () => at, resumeGate: async (said, paused, after) => { asked.push([said, paused, after]); return said.includes("继续") ? 0 : null; } } });
  const prompts = (sid) => dsh.calls.filter((c) => c.endpoint === "session/prompt" && c.sessionId === sid);
  try {
    shell.push({ id: "f", text: "把微信字体调大" });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "e can go on");
    assert.equal(asked.length, 0, "not asked while e ran");
    const before = prompts("s1").length;
    shell.push({ id: "g", text: "继续刚才那个" });
    await until(() => shell.statuses.some((s) => s.id === "g" && s.phase === "started"), "g taken up");
    assert.deepEqual(asked, [["继续刚才那个", ["微信放右边"], "把微信字体调大"]]);
    assert.equal(shell.statuses.find((s) => s.id === "g" && s.phase === "started").session, "s1");
    assert.equal(prompts("s1").length, before + 1);
    dsh.push("s1", { event: mine("g") }, { event: words("好了") }, { event: end("completed") });
    await until(() => shell.statuses.some((s) => s.id === "g" && s.phase === "done"), "g done");
    // nothing left to go on with: not asked
    shell.push({ id: "h", text: "继续刚才那个" });
    await until(() => shell.statuses.some((s) => s.id === "h"), "h goes its own way");
    assert.equal(asked.length, 1);
  } finally {
    box.stop();
  }
  // Not about it, and too long ago
  at = 1_000_000;
  asked.length = 0;
  const two = await otherBox({ app: { name: "微信", id: "com.tencent.xinWeChat" }, more: { now: () => at, resumeGate: async (said) => { asked.push(said); return null; } } });
  try {
    two.shell.push({ id: "f", text: "把微信字体调大" });
    await until(() => two.shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "e can go on");
    two.shell.push({ id: "g", text: "算一下 37 乘 48" });
    await until(() => two.shell.statuses.some((s) => s.id === "g" && s.phase === "done"), "g done as a new one");
    assert.equal(asked.length, 1);
    at += quickLib.RESUME_SAID_MS + 1;
    two.shell.push({ id: "h", text: "再算一下 5 乘 6" });
    await until(() => two.shell.statuses.some((s) => s.id === "h" && s.phase === "done"), "h done");
    assert.equal(asked.length, 1, "too long ago: not asked");
  } finally {
    two.box.stop();
  }
});

test("「不用了」 judged after DROP_WAIT_MS (复审 f7ad31bed 3): the sentence already went on is taken back, and the paused one leaves the list too", async () => {
  const { shell, dsh, box } = await otherBox({ app: { name: "微信", id: "com.tencent.xinWeChat" },
    more: { dropGate: (said) => new Promise((resolve) => setTimeout(() => resolve(said === "不用了"), quickLib.DROP_WAIT_MS + 150)) } });
  try {
    shell.push({ id: "f", text: "把微信字体调大" });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "e listed");
    shell.push({ id: "h", text: "不用了" });
    await tick(quickLib.DROP_WAIT_MS + 300);
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resume-gone"), "e off the list");
    shell.push({ id: "e", answer: { resume: true } });
    await tick(30);
    assert.ok(!dsh.calls.some((c) => c.endpoint === "session/prompt" && String(c.requestId).startsWith("e~")), "继续 no longer goes on with it");
  } finally {
    box.stop();
  }
});

test("另一件 (定稿 §5): what the running one works in is not known, or the new one goes to the model — it is paused (not run alongside)", async () => {
  const { shell, dsh, box } = await otherBox({ app: { name: "计算器", id: "com.apple.calculator" }, usingApps: [] });
  try {
    shell.push({ id: "f", text: "算一下 37 乘 48" });
    await until(() => shell.statuses.some((s) => s.id === "e" && s.phase === "resumable"), "paused, 继续 offered");
    assert.equal(dsh.calls.filter((c) => c.endpoint === "session/cancel").length, 1);
  } finally {
    box.stop();
  }
});

test("one sentence, one turn: the decision model's calls for that sentence (kindGate here) run inside its id (decide.js withTurn)", async () => {
  const { currentTurn } = await import(join(PLUGIN, "lib/decide.js"));
  const shell = fakeShell([{ id: "e", text: "给张三发明天开会" }]);
  const dsh = liveDsh();
  const turns = [];
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl,
    kindGate: async () => { turns.push(currentTurn()); return true; } });
  try {
    await until(() => turns.length === 1, "asked what kind");
    assert.deepEqual(turns, ["e"]);
    assert.equal(currentTurn(), "", "outside the sentence: none");
  } finally {
    box.stop();
  }
});

test("quick notice (user 12-21): a line for the user while the request is worked on (a system prompt only the user may answer) goes to the box for that request only", async () => {
  const shell = fakeShell([]);
  const { dsh, send } = streamingDsh();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {}, fetchImpl: shell.fetchImpl });
  const of = (rid, phase) => shell.statuses.filter((x) => x.id === rid && x.phase === phase);
  try {
    shell.push({ id: "a", text: "打开访达" });
    await until(() => of("a", "started").length, "a started");
    box.notice("elsewhere", "别的会话");
    box.notice("s1", "需要你在弹窗里点一下「允许」");
    await until(() => of("a", "notice").length, "a notice");
    assert.deepEqual(of("a", "notice").map((x) => x.text), ["需要你在弹窗里点一下「允许」"]);
    // 用户点完、接着做：空的一句，输入框换回原来那句。
    box.notice("s1", "");
    await until(() => of("a", "notice").length === 2, "a notice cleared");
    assert.equal(of("a", "notice")[1].text, undefined);
    send(stepT(1), mine("a"), endT(1, "completed"));
    await until(() => of("a", "done").length, "a done");
    // 做完了：不再显示。
    box.notice("s1", "晚了");
    await tick(20);
    assert.equal(of("a", "notice").length, 2);
  } finally {
    box.stop();
  }
});

test("stage times (release log): a sentence the model does (L3) and one the host does (L0) each write one line — only numbers and the layer, no words; an incognito session writes nothing", async () => {
  const { createStageTimes } = await import(join(PLUGIN, "lib/stage-times.js"));
  const rows = [];
  const secret = new Set();
  const stages = createStageTimes({ write: (r) => rows.push(r), privateFor: (sid) => secret.has(sid) });
  const shell = fakeShell([{ id: "e", text: "微信放右边" }]);
  const dsh = wrapDsh();
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {}, fetchImpl: shell.fetchImpl, stages,
    kindGate: async (said, _signal, extra) => (said === "两个窗口换个位置" && extra?.windows ? { early: true, place: { ability: "swap", confidence: 0.95, groups: [] } } : true),
    direct: { windows: async () => [{ app: "微信" }, { app: "飞书" }], usable: () => true, arm: () => {}, name: "do" },
    judge: async () => ({ follow: false, by: "test" }) });
  try {
    await until(() => dsh.streams.has("s1"), "following the session");
    dsh.push("s1", { event: mine("e") });
    await tick(10);
    dsh.push("s1", ...WINDOW_DONE, { event: words("好了") }, { event: end("completed") });
    await until(() => rows.length === 1, "the model's sentence logged");
    const [m] = rows;
    assert.equal(m.layer, "L3");
    assert.equal(m.end, "done");
    for (const k of ["hand", "route", "step", "done"]) assert.ok(Number.isFinite(m.ms[k]) && m.ms[k] >= 0, `${k}: ${JSON.stringify(m)}`);
    assert.ok(Number.isFinite(m.wait) && Number.isFinite(m.total) && m.total >= m.wait);
    shell.push({ id: "f", text: "两个窗口换个位置" });
    await until(() => rows.length === 2, "the host's sentence logged");
    assert.equal(rows[1].layer, "L0");
    assert.ok(Number.isFinite(rows[1].ms.step) && Number.isFinite(rows[1].ms.done), JSON.stringify(rows[1]));
    const text = JSON.stringify(rows);
    for (const w of ["微信", "窗口", "右边", "s1", "s2", "好了"]) assert.ok(!text.includes(w), `no words or ids in the log: ${w}`);
    assert.deepEqual([rows[0].from, rows[0].chars], ["text", 5]);
    assert.doesNotMatch(text, /[\u4e00-\u9fff]/u);
    // 无痕会话：做完照常，一行都不写
    secret.add("s3");
    shell.push({ id: "g", text: "两个窗口换个位置" });
    await until(() => shell.statuses.some((s) => s.id === "g" && s.phase === "done"), "g done");
    await tick(10);
    assert.equal(rows.length, 2);
  } finally {
    box.stop();
  }
});

test("a task just stopped with another paused (12-22): 不用了 within the 8 s is about the paused one, asked with both; 停 said again does not make the 8 s longer", async () => {
  for (const says of [[["不用了", 1000]], [["停", 5000], ["停", 2000], ["不用了", 2000]]]) {
    const shell = fakeShell([{ id: "e", text: "微信放右边" }]);
    const dsh = wrapDsh();
    let later = 0;
    const asked = [];
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {}, fetchImpl: shell.fetchImpl, now: () => Date.now() + later,
      kindGate: async () => false, addOnGate: async () => "other", judge: async () => ({ follow: false, by: "test" }),
      dropGate: async (said, _signal, doing, _before, over, more) => { asked.push([said, doing, over, more?.paused]); return said === "停" || !more?.paused ? true : "paused"; } });
    try {
      await until(() => dsh.streams.has("s1"), "e followed");
      dsh.push("s1", { event: mine("e") }, { event: stepT(1) });
      shell.push({ id: "f", text: "给张三发明天开会" });
      await until(() => dsh.streams.has("s2"), "f followed");
      dsh.push("s2", { event: mine("f") }, { event: stepT(1) });
      await tick(20);
      shell.push({ id: "g", text: "停", said: true });
      await until(() => shell.statuses.some((x) => x.id === "g" && x.phase === "dropped"), "g dropped");
      dsh.push("s2", { event: endT(1, "aborted", { reason: { kind: "user" } }) });
      await until(() => shell.statuses.some((x) => x.id === "e" && x.phase === "resumable"), "e listed");
      const gone = () => shell.statuses.some((x) => x.id === "e" && x.phase === "resume-gone");
      for (const [i, [text, wait]] of says.entries()) {
        assert.equal(gone(), false, "still there");
        later += wait;
        shell.push({ id: `h${i}`, text, said: true });
        await until(() => shell.statuses.some((x) => x.id === `h${i}` && x.phase === "dropped"), text);
        await tick(20);
      }
      assert.equal(gone(), true);
      assert.deepEqual(asked.at(-1), says.length === 1 ? ["不用了", "给张三发明天开会", true, "微信放右边"] : ["不用了", "微信放右边", false, undefined]);
    } finally {
      box.stop();
    }
  }
});

test("a task just stopped with another paused (review 12-22): a short new sentence does not wait for the take-back check; 不用了 judged late still takes the paused one off", async () => {
  for (const [text, drop] of [["打开日历", false], ["不用了", "paused"]]) {
    const shell = fakeShell([{ id: "e", text: "微信放右边" }]);
    const dsh = wrapDsh();
    let give = null;
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, cwd: "/q", mkdir: async () => {}, log: () => {}, fetchImpl: shell.fetchImpl,
      kindGate: async () => false, addOnGate: async () => "other", judge: async () => ({ follow: false, by: "test" }),
      dropGate: (said) => (said === "停" ? Promise.resolve(true) : new Promise((resolve) => { give = () => resolve(drop); })) });
    const has = (id, phase) => shell.statuses.some((x) => x.id === id && x.phase === phase);
    try {
      await until(() => dsh.streams.has("s1"), "e followed");
      dsh.push("s1", { event: mine("e") }, { event: stepT(1) });
      shell.push({ id: "f", text: "给张三发明天开会" });
      await until(() => dsh.streams.has("s2"), "f followed");
      dsh.push("s2", { event: mine("f") }, { event: stepT(1) });
      await tick(20);
      shell.push({ id: "g", text: "停", said: true });
      await until(() => has("g", "dropped"), "g dropped");
      dsh.push("s2", { event: endT(1, "aborted", { reason: { kind: "user" } }) });
      await until(() => has("e", "resumable"), "e listed");
      shell.push({ id: "h", text, said: true });
      await until(() => has("h", "started"), "handed on, not judged yet");
      give();
      await tick(40);
      assert.deepEqual([has("e", "resume-gone"), has("h", "dropped")], drop ? [true, true] : [false, false], text);
    } finally {
      box.stop();
    }
  }
});

test("quick (review 12-22): only this sentence taken back — the unfinished one kept before it goes with the next; with only the background running nothing new starts; a half heard as 停 by mistake stays stopped until 「继续」 is said; a long 停 judged late still stops, not once newer words went in", async () => {
  const run = async (pushes, { gates = {}, over = false, wait = 80 } = {}) => {
    const shell = fakeShell([]);
    const { dsh, calls, send } = streamingDsh();
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: hearingOf({}), cwd: "/q", mkdir: async () => {}, listen: createListening(), log: () => {}, fetchImpl: shell.fetchImpl,
      awayGate: async (t) => (/^还要把/.test(t) ? { verdict: "hold", choice: "没有能用的信息", confidence: 0.9 } : { verdict: "go", choice: "x", confidence: 0.9 }),
      addOnGate: async () => true, dropGate: async (t) => { await tick(10); return /算了/.test(t) ? "back" : false; }, ...gates });
    try {
      shell.push({ id: "a", text: "玩一下2048" });
      await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "started"), "a started");
      send(stepT(1), mine("a"), ev("tool/call", { turn: 1, name: "desktop" }));
      await tick(20);
      if (over) { send(endT(1, "completed")); await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "done"), "a done"); }
      for (const p of pushes) { if (typeof p === "function") p(send); else shell.push({ talk: true, said: true, ...p }); await tick(wait); }
      return { of: (id) => shell.statuses.filter((x) => x.id === id && x.phase !== "partial").map((x) => `${x.phase} ${x.text ?? ""}`.trim()), words: calls.filter((c) => c.endpoint === "session/prompt").slice(1).map((c) => c.content.map((p) => p.text).join("")), cancels: calls.filter((c) => c.endpoint === "session/cancel").length };
    } finally {
      box.stop();
    }
  };
  const kept = await run([{ id: "h", text: "还要把那个颜色" }, { id: "i", text: "再加一句谢谢，算了别加了" }, { id: "j", text: "换成红色的" }]);
  assert.deepEqual([kept.of("i").at(-1), kept.words, kept.cancels], ["dropped 不做了", ["还要把那个颜色，换成红色的"], 0]);
  let stops = 0;
  const behind = await run([{ id: "b", text: "快点，算了" }], { over: true, gates: { hasBackground: () => true, stopBackground: () => { stops += 1; } } });
  assert.deepEqual([behind.of("b").at(-1), behind.words, stops], ["dropped 不做了", [], 0]);
  // Put away meanwhile (Esc, the box closed, no more listening), or newer words already handed on: not kept any more.
  const HALF = { id: "h", text: "还要把那个颜色" }, BACK = { id: "i", text: "再加一句谢谢，算了别加了" }, NEXT = { id: "j", text: "换成红色的" };
  for (const away of [{ id: "i", stop: true, back: true }, { id: "", closed: true, talk: undefined, said: undefined }, { id: "e", text: "不用听了" }]) {
    const put = await run([HALF, BACK, away, NEXT], { gates: { dropGate: async (t) => (/算了/.test(t) ? "back" : /不用听/.test(t) ? "end" : false) } });
    assert.deepEqual([put.of("i").at(-1), put.words], ["dropped 不做了", ["换成红色的"]], JSON.stringify(away));
  }
  const newer = await run([HALF, BACK, NEXT, (send) => send(ev("tool/call", { turn: 1, name: "desktop" })), { id: "k", text: "再加个标题" }], { wait: 450, gates: { dropGate: async (t) => { if (!/算了/.test(t)) return false; await tick(700); return "back"; } } });
  assert.deepEqual([newer.words[1], newer.words.at(-1), newer.of("i").at(-1)], ["换成红色的", "再加个标题", "dropped 不做了"]);
  // 停 heard in half a sentence, the whole says otherwise: it stays stopped and says so, nothing goes on by itself; said, it goes on.
  for (const [whole, drop] of [["别的地方也加一句，算了别加了", "back"], ["别听我说话了", "end"]]) {
    for (const done of [false, true]) {
      const half = { id: "b", text: "别", partial: true, said: undefined };
      const offered = [];
      const wrong = await run([half, half, (send) => send(endT(1, done ? "completed" : "aborted", done ? {} : { reason: { kind: "user" } })), { id: "b", text: whole }, { id: "c", text: "继续刚才那个" }], {
        gates: { talkGate: async (t) => (t === "别" ? "stop" : "go"), dropGate: async (t) => (t === whole ? drop : false), one: null, resumeGate: async (_t, list) => { offered.push(list); return 0; } } });
      assert.equal(wrong.of("b").at(-1), "dropped 停下了", whole);
      assert.deepEqual([wrong.words, offered], done ? [["继续刚才那个"], []] : [[`继续刚才那个\n${RESUME_SAID_NOTE}`], [["玩一下2048"]]], whole);
    }
  }
  for (const [about, n] of [["fix", 1], [true, 0]]) {
    const late = await run([{ id: "b", text: "好了先停下别再往下弄这个东西了" }], { wait: 700, gates: { addOnGate: async () => about, dropGate: async () => { await tick(450); return true; } } });
    assert.deepEqual([late.words.length, late.cancels], [1, n], String(about));
  }
  // (one call for all the answers: the stop is known before the sentence is handed on, it cannot come late like this)
  if (globalThis.QUICK_MERGED_RUN) return;
  const after = await run([{ id: "b", text: "好了先停下别再往下弄这个东西了" }, { id: "c", text: "标题也改一下" }], { wait: 700, gates: { addOnGate: async () => "fix", dropGate: async (t) => { if (!/先停下/.test(t)) return false; await tick(1000); return true; } } });
  assert.deepEqual([after.words.length, after.cancels, after.of("c").at(-1)], [2, 0, "steered 标题也改一下"]);
});

test("quick 一直听: half a sentence heard as a stop, then the whole says more — asked again: not a stop → it is handed on; still a stop, or nothing more → not sent", async () => {
  for (const [whole, drop, sent] of [["别的群也发一份", false, true], ["别弄了先停下", true, false], ["别", false, false]]) {
    const hearing = hearingOf({ G1: "打开微信给张三", G2: "打开微信给张三", W: "打开微信给张三", S1: "别", S2: "别" });
    const shell = fakeShell([]);
    const { dsh, calls } = streamingDsh();
    const asked = [];
    const talkGate = async (piece) => (piece === "别" ? "stop" : "go");
    const dropGate = async (text, _signal, doing) => { asked.push([text, doing]); return text === whole ? drop : false; };
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/q", mkdir: async () => {}, listen: createListening(), talkGate, dropGate, log: () => {}, fetchImpl: shell.fetchImpl });
    const prompts2 = () => calls.filter((c) => c.endpoint === "session/prompt" && String(c.requestId ?? "").startsWith("b"));
    try {
      shell.push({ id: "a", audio: "W" });
      await until(() => shell.statuses.some((x) => x.id === "a" && x.phase === "started"), "a started");
      for (const wav of ["S1", "S2"]) { shell.push({ id: "b", audio: wav, partial: true }); await until(() => hearing.calls.includes(wav), wav); await tick(10); }
      await until(() => shell.statuses.some((x) => x.id === "b" && x.phase === "dropped"), "stopped");
      shell.push({ id: "b", text: whole, said: true });
      await tick(60);
      assert.equal(prompts2().length > 0, sent, whole);
      if (whole !== "别") assert.deepEqual(asked.find((x) => x[0] === whole), [whole, "打开微信给张三"]);
    } finally {
      box.stop();
    }
  }
});

test("quick 听错了的应用名: the note goes with the words handed to the model — begun while talking or whole; typed words are not asked; late, failed or empty answers hand over as before", async () => {
  const NOTE = "名字多半听错了：说的应该是「甲」（正开着）。";
  for (const [how, answer, noted] of [["yes", async () => NOTE, true], ["nothing", async () => "", false], ["fails", async () => { throw new Error("x"); }, false], ["late", () => new Promise(() => {}), false]]) {
    const shell = fakeShell([]);
    const dsh = fakeDsh();
    const asked = [];
    const sentenceGate = async (text, _signal, parts) => {
      asked.push({ text, target: parts.target });
      const kind = { early: true, choice: "做一件事", place: null, fast: null };
      if (!parts.target) return { kind };
      if (how === "late") return new Promise(() => {}); // 一直不回：照旧
      return { kind, target: await answer() };
    };
    const early = { note: "", q: 1 };
    const targetGate = async (text, o) => { asked.push({ text, ...o }); return o.half === undefined ? early : { note: await answer() }; };
    const windows = async () => [{ id: 1, owner: "甲", title: "", bounds: [0, 0, 900, 600], onScreen: true }];
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: hearingOf({}), cwd: "/q", mkdir: async () => {}, listen: createListening(), sentenceGate, targetGate, kindGate: async () => ({ early: true, choice: "做一件事", place: null, fast: null }), direct: { windows }, log: () => {}, fetchImpl: shell.fetchImpl });
    const last = () => prompts(dsh).at(-1);
    try {
      shell.push({ id: "v", text: "帮我关掉假的窗口", partial: true });
      await tick(20);
      shell.push({ id: "v", text: "帮我关掉假的窗口", partial: true });
      await until(() => prompts(dsh).length === 1, `${how}: started while talking`);
      shell.push({ id: "v", text: "帮我关掉佳的窗口。", said: true });
      await until(() => last().requestId === "v~f", `${how}: finished`, 3000);
      const whole = finalMessage("帮我关掉佳的窗口。", false, "帮我关掉假的窗口", { app: noted });
      assert.equal(last().content[0].text, noted ? `${whole}\n[Qiao] ${NOTE}` : whole, how);
      const one = asked.find((a) => a.half !== undefined);
      assert.deepEqual([one.text, one.half], ["帮我关掉佳的窗口。", "帮我关掉假的窗口"], "both hearings are asked about");
      assert.deepEqual(asked.filter((a) => a.text === "帮我关掉假的窗口").map((a) => a.half), [undefined], "asked once while talking");
      assert.equal(await one.prior, early, "the first answer is handed on");
    } finally { box.stop(); }
    const shell2 = fakeShell([]);
    const dsh2 = fakeDsh();
    const box2 = createQuick({ api: "http://x/quick/agent", token: "tok", dsh: dsh2, hearing: hearingOf({}), cwd: "/q", mkdir: async () => {}, sentenceGate, targetGate, kindGate: async () => ({ early: true, choice: "做一件事", place: null, fast: null }), direct: { windows }, log: () => {}, fetchImpl: shell2.fetchImpl });
    try {
      asked.length = 0;
      shell2.push({ id: "w", text: "帮我关掉佳的窗口。", said: true });
      await until(() => prompts(dsh2).length === 1, `${how}: handed over`, 3000);
      assert.equal(prompts(dsh2)[0].content[0].text, noted ? `帮我关掉佳的窗口。\n[Qiao] ${NOTE}` : "帮我关掉佳的窗口。", `${how}: heard once`);
      assert.ok(asked.some((a) => a.target), "asked with the other questions");
    } finally { box2.stop(); }
    asked.length = 0;
    const shell3 = fakeShell([]);
    const dsh3 = fakeDsh();
    const box3 = createQuick({ api: "http://x/quick/agent", token: "tok", dsh: dsh3, hearing: hearingOf({}), cwd: "/q", mkdir: async () => {}, sentenceGate, targetGate, kindGate: async () => ({ early: true, choice: "做一件事", place: null, fast: null }), direct: { windows }, log: () => {}, fetchImpl: shell3.fetchImpl });
    try {
      shell3.push({ id: "t", text: "帮我关掉佳的窗口。" });
      await until(() => prompts(dsh3).length === 1, `${how}: typed`, 3000);
      assert.equal(prompts(dsh3)[0].content[0].text, "帮我关掉佳的窗口。");
      assert.ok(!asked.some((a) => a.target || a.before), "typed words are not asked about");
    } finally { box3.stop(); }
  }
});

test("quick 听错了的应用名: while the answer is awaited — Esc keeps the held steps held and takes the words back; stop stops; a turn that failed meanwhile is reported", async () => {
  for (const how of ["esc", "stop", "failed"]) {
    const shell = fakeShell([]);
    const dsh = fakeDsh();
    const listen = createListening();
    const ends = [];
    const end = listen.end.bind(listen);
    listen.end = (sid, text) => { ends.push(text); return end(sid, text); };
    let give;
    let waiting = false;
    const targetGate = (text, o) => (o.half === undefined ? { note: "" } : new Promise((r) => { waiting = true; give = r; }));
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: hearingOf({}), cwd: "/q", mkdir: async () => {}, listen, targetGate, log: () => {}, fetchImpl: shell.fetchImpl });
    const phases = () => shell.statuses.filter((s) => s.id === "v").map((s) => s.phase);
    try {
      shell.push({ id: "v", text: "帮我关掉假的窗口", partial: true });
      await tick(20);
      shell.push({ id: "v", text: "帮我关掉假的窗口", partial: true });
      await until(() => prompts(dsh).length === 1, "started while talking");
      shell.push({ id: "v", text: "帮我关掉假的窗口。", said: true });
      await until(() => waiting, "the answer is awaited");
      assert.deepEqual(ends, [], `${how}: nothing let go while waiting`);
      if (how === "esc") shell.push({ id: "v", stop: true, back: true });
      else if (how === "stop") shell.push({ id: "v", stop: true });
      else dsh.finish("v", "error");
      await tick(30);
      give({ note: "" });
      const want = { esc: "filled", stop: "failed", failed: "failed" }[how];
      await until(() => phases().includes(want), `${how}: ${want} (${phases()})`, 2000);
      if (how !== "failed") {
        assert.ok(ends.length > 0 && ends.every((t) => t === null), `${how}: the held steps are not done (${ends})`);
        assert.ok(!prompts(dsh).some((p) => p.requestId === "v~f"), `${how}: 「说完了」 is not sent`);
      }
    } finally { box.stop(); }
  }
});

test("quick 听错了的应用名: a sentence not begun early — Esc or stop while its answer is awaited hands nothing over", async () => {
  for (const how of ["esc", "stop"]) {
    const shell = fakeShell([]);
    const dsh = fakeDsh();
    let give;
    // 只有应用名那题没回来（回答里读它的时候才等）
    const sentenceGate = (_text, _signal, parts) => (parts.target ? new Promise((r) => { give = r; }) : Promise.resolve({}));
    const windows = async () => [{ id: 1, owner: "甲", title: "", bounds: [0, 0, 900, 600], onScreen: true }];
    const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: hearingOf({}), cwd: "/q", mkdir: async () => {}, sentenceGate, kindGate: async () => ({ early: true, choice: "做一件事", place: null, fast: null }), direct: { windows }, log: () => {}, fetchImpl: shell.fetchImpl });
    const phases = () => shell.statuses.filter((s) => s.id === "w").map((s) => s.phase);
    try {
      shell.push({ id: "w", text: "帮我关掉佳的窗口。", said: true });
      await until(() => give, `${how}: asked`);
      shell.push(how === "esc" ? { id: "w", stop: true, back: true } : { id: "w", stop: true });
      await tick(20);
      give({ kind: { early: true, choice: "做一件事", place: null, fast: null }, target: "名字多半听错了：说的应该是「甲」（正开着）。" });
      await until(() => phases().includes(how === "esc" ? "filled" : "failed"), `${how} (${phases()})`);
      await tick(30);
      assert.equal(prompts(dsh).length, 0, how);
    } finally { box.stop(); }
  }
});

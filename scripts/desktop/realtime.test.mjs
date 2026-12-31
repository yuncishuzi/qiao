// dsh-qiao-desktop: hands-free listening heard as it is said (lib/realtime.js), against a stand-in
// for the streaming speech recognizer (a small WebSocket server here, run-task / finish-task) and for the knowledge base.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/realtime.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, constants as fsc, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { createRealtime, createAudioFeed, realtimeOn, REALTIME_DEFAULT, TAIL_KEEP_MS, PAD_MS, SETTLED_MS, SETTLED_TRIES, OTHERS_LEAD_MS, DAY_CAP_POLICY, KEY_MARGIN_MS, KEY_OVER_MS, runTask, vocabularyOf, devKey, socketUrl, ASR_MODEL, SENTENCE_SILENCE_MS, VAD_MODEL } = await import(join(PLUGIN, "lib/realtime.js"));
const { createQuick } = await import(join(PLUGIN, "lib/quick.js"));

const DEV_KEY = "sk-devkey-0123456789abcdef";
const TEMP_KEY = "st-tempkey-9876543210";
/** A reply's Date header (the service's time then). */
const served = (ms = Date.now()) => ({ get: (h) => (String(h).toLowerCase() === "date" ? new Date(ms).toUTCString() : null) });
const KB_KEY = "kb_account_key_123";

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (check()) return;
    await tick();
  }
  assert.fail(`timed out waiting for ${what}`);
}

/**
 * A WebSocket server like the recognizer: run-task → task-started (unless ready is false); binary frames are the
 * sound (counted); finish-task → task-finished (unless finishes is false).
 */
async function fakeService({ ready = true, finishes = true, deny = () => false } = {}) {
  const conns = [];
  const server = createServer((_req, res) => {
    res.statusCode = 404;
    res.end();
  });
  server.on("upgrade", (req, socket) => {
    if (deny(req)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const c = {
      req,
      got: [],
      bytes: 0,
      task: "",
      closed: false,
      send(obj) {
        if (c.closed) return;
        const data = Buffer.from(JSON.stringify(obj));
        const head = data.length < 126 ? Buffer.from([0x81, data.length]) : Buffer.from([0x81, 126, data.length >> 8, data.length & 255]);
        socket.write(Buffer.concat([head, data]));
      },
      event(event, payload = {}, header = {}) {
        c.send({ header: { event, task_id: c.task, ...header }, payload });
      },
      close(code = 1011) {
        if (c.closed) return;
        c.closed = true;
        socket.write(Buffer.from([0x88, 2, code >> 8, code & 255]));
        socket.end();
      },
    };
    conns.push(c);
    let buf = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("close", () => (c.closed = true));
    socket.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (buf.length < 2) return;
        const op = buf[0] & 15;
        let len = buf[1] & 127;
        let at = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          at = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          at = 10;
        }
        const masked = buf[1] & 128;
        if (buf.length < at + (masked ? 4 : 0) + len) return;
        const mask = masked ? buf.subarray(at, at + 4) : null;
        at += masked ? 4 : 0;
        const body = Buffer.from(buf.subarray(at, at + len));
        if (mask) for (let i = 0; i < body.length; i += 1) body[i] ^= mask[i & 3];
        buf = buf.subarray(at + len);
        if (op === 8) {
          c.close(1000);
          return;
        }
        if (op === 2 || op === 0) {
          c.bytes += body.length;
          continue;
        }
        if (op !== 1) continue;
        const msg = JSON.parse(body.toString());
        c.got.push(msg);
        if (msg.header?.action === "run-task") {
          c.task = msg.header.task_id;
          if (ready) c.event("task-started");
        }
        if (msg.header?.action === "finish-task" && finishes) c.event("task-finished", { output: {}, usage: { duration: 1 } });
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return {
    conns,
    url: `ws://127.0.0.1:${port}/api-ws/v1/inference`,
    last: () => conns.at(-1),
    async stop() {
      for (const c of conns) c.close(1000);
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
const words = (c, sid, text) => c.event("result-generated", { output: { sentence: { sentence_id: sid, text, sentence_end: false } } });
// end: where the sentence ended (ms of this connection's sound, end_time), as the recognizer says it.
const said = (c, sid, text, end) => c.event("result-generated", { output: { sentence: { sentence_id: sid, text, sentence_end: true, ...(end != null ? { end_time: end } : {}) } } });
const runTaskOf = (c) => c.got.find((m) => m.header?.action === "run-task");
const finishOf = (c) => c.got.find((m) => m.header?.action === "finish-task");

/** One listener with everything it says kept: logs, what the page is told, what is handed on. */
function rig({ service, env = {}, key = DEV_KEY, fetch, state = new Map(), ...more } = {}) {
  const logs = [];
  const told = [];
  const handed = [];
  const rt = createRealtime({
    env: { QIAO_DEV_PLUGINS: "/p", QIAO_REALTIME_URL: service?.url ?? "", ...env },
    fetch: fetch ?? (async () => assert.fail("no token asked for with a key file")),
    readKey: async () => key,
    hand: (req) => handed.push(req),
    tell: async (id, phase, extra = {}) => told.push({ id, phase, ...extra }),
    log: (line) => logs.push(line),
    state,
    ...more,
  });
  const whole = () => handed.filter((h) => !h.partial);
  const partials = () => handed.filter((h) => h.partial && !h.drop);
  const drops = () => handed.filter((h) => h.drop);
  return { rt, logs, told, handed, whole, partials, drops };
}

const pcm = (ms = 100) => Buffer.alloc(32 * ms, 1);

test("realtimeOn: on by default, release builds too (as the shell's quickRealtimeDefault); QIAO_QUICK_REALTIME=0 turns it off", () => {
  assert.equal(REALTIME_DEFAULT, true);
  assert.equal(realtimeOn({}), true);
  assert.equal(realtimeOn({ QIAO_QUICK_REALTIME: "1" }), true);
  assert.equal(realtimeOn({ QIAO_QUICK_REALTIME: "0" }), false);
  assert.equal(realtimeOn({ QIAO_DEV_PLUGINS: "/p", QIAO_QUICK_REALTIME: "1" }, false), true, "with the default off: dev builds with 1 only");
  assert.equal(realtimeOn({ QIAO_QUICK_REALTIME: "1" }, false), false);
  assert.equal(realtimeOn({ QIAO_DEV_PLUGINS: "/p", QIAO_QUICK_REALTIME: "0" }), false);
  assert.equal(realtimeOn({}, true), true);
  assert.equal(realtimeOn({ QIAO_QUICK_REALTIME: " 0 " }, true), false);
});

test("timing: each sentence tells when listening began, speech started, the first words, the last change, the end — connection and key times too, no words", async () => {
  const service = await fakeService();
  const timed = [];
  const { rt, whole } = rig({ service, stage: (id, info) => timed.push([id, info]) });
  try {
    rt.begin("t1");
    rt.audio("t1", pcm(), 100);
    await until(() => service.conns[0] && runTaskOf(service.conns[0]), "run-task");
    const c = service.conns[0];
    c.event("task-started");
    await until(() => rt.phase() === "ready", "ready");
    rt.audio("t1", pcm(), 100);
    words(c, 1, "打开");
    await tick(20);
    words(c, 1, "打开微信");
    await tick(20);
    said(c, 1, "打开微信", 900);
    await until(() => whole().length === 1, "handed over");
    assert.equal(timed.length, 1);
    const [id, info] = timed[0];
    assert.equal(id, whole()[0].id);
    for (const [a, b] of [["listen", "speech"], ["speech", "first"], ["first", "words"], ["words", "final"], ["quiet", "final"]]) assert.ok(info[a] <= info[b], `${a} ≤ ${b}: ${JSON.stringify(info)}`);
    assert.ok(Math.abs(Date.now() - info.final) < 5000, "wall clock");
    assert.equal(info.src, "stream");
    assert.equal(info.updates, 2);
    assert.ok(info.conn >= 0 && info.key >= 0);
    assert.doesNotMatch(JSON.stringify(info), /微信/u);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("run-task: the model, 16 kHz pcm, 400 ms of quiet ends a sentence, the far-field VAD, hot words; the url as given", () => {
  const t = runTask("task1", "", ["微信", "飞书"]);
  assert.deepEqual(t.header, { action: "run-task", task_id: "task1", streaming: "duplex" });
  assert.equal(ASR_MODEL, "qwen-audio-3.1-asr-flash-streaming");
  assert.deepEqual({ ...t.payload, parameters: null }, { task_group: "audio", task: "asr", function: "recognition", model: ASR_MODEL, parameters: null, input: {} });
  assert.deepEqual(t.payload.parameters, { format: "pcm", sample_rate: 16000, max_sentence_silence: 400, vad_model: "far_field_meeting_16k", vocabulary: { 微信: 4, 飞书: 4 } });
  assert.equal(SENTENCE_SILENCE_MS, 400);
  assert.equal(VAD_MODEL, "far_field_meeting_16k");
  assert.equal("vocabulary" in runTask("t", "m", []).payload.parameters, false, "no words: none");
  assert.equal(socketUrl("wss://h/api-ws/v1/inference"), "wss://h/api-ws/v1/inference", "no model in the url");
  assert.equal(socketUrl("ws://example.com/x"), null, "plain ws only on this machine");
});

test("hot words: deduplicated, one-character and too-long ones dropped, cut at the service's limit", () => {
  const long = "一二三四五六七八九十一二三四五六"; // 16
  const v = vocabularyOf(["飞书", " 飞书 ", "微", long, "文件传输助手", "Visual Studio Code", "a b c d e f g h", 3, null, "QQ"]);
  assert.deepEqual(v, { 飞书: 4, 文件传输助手: 4, "Visual Studio Code": 4, QQ: 4 });
  const many = Array.from({ length: 2500 }, (_, i) => `名字${i}`);
  assert.equal(Object.keys(vocabularyOf(many)).length, 2000);
  assert.equal(vocabularyOf([]), null);
});

test("devKey: dev builds only, the first line, not a file others can read", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rt-key-"));
  try {
    const file = join(dir, "realtime-key");
    writeFileSync(file, `${DEV_KEY}\n`);
    chmodSync(file, 0o600);
    assert.equal(await devKey({ QIAO_DEV_PLUGINS: "/p", QIAO_REALTIME_KEY_FILE: file }), DEV_KEY);
    assert.equal(await devKey({ QIAO_REALTIME_KEY_FILE: file }), null, "not in a release build");
    assert.equal(await devKey({ QIAO_DEV_PLUGINS: "/p", HOME: dir }), null, "the default place has none here");
    const logs = [];
    chmodSync(file, 0o644);
    assert.equal(await devKey({ QIAO_DEV_PLUGINS: "/p", QIAO_REALTIME_KEY_FILE: file }, { log: (m) => logs.push(m) }), null);
    assert.equal(logs.length, 1);
    assert.ok(!logs[0].includes(DEV_KEY) && !logs[0].includes(file));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("devKey: opened once without blocking, its kind, owner and permissions checked on that same handle, read from it; a pipe or a stuck open gives up", async () => {
  const env = { QIAO_DEV_PLUGINS: "/p", QIAO_REALTIME_KEY_FILE: "/k" };
  const used = [];
  const handle = (stat) => ({
    stat: async () => (used.push(["stat"]), stat),
    readFile: async () => (used.push(["read"]), `${DEV_KEY}\n`),
    close: async () => used.push(["close"]),
  });
  const fsOpen = async (_p, flags) => (used.push(["open", flags]), handle({ isFile: () => true, mode: 0o100600, uid: 7 }));
  assert.equal(await devKey(env, { fsOpen, uid: 7 }), DEV_KEY);
  await tick(5);
  assert.deepEqual(used.map((u) => u[0]), ["open", "stat", "read", "close"]);
  assert.ok(used[0][1] & fsc.O_NONBLOCK, "opened without blocking (a pipe does not hold it)");
  const logs = [];
  assert.equal(await devKey(env, { fsOpen: async () => handle({ isFile: () => true, mode: 0o100600, uid: 8 }), uid: 7, log: (m) => logs.push(m) }), null, "someone else's file");
  assert.equal(await devKey(env, { fsOpen: async () => handle({ isFile: () => false, mode: 0o010600, uid: 7 }), uid: 7 }), null, "a pipe: not read");
  const t0 = Date.now();
  assert.equal(await devKey(env, { fsOpen: () => new Promise(() => {}), uid: 7, waitMs: 50, log: (m) => logs.push(m) }), null, "stuck: given up");
  assert.ok(Date.now() - t0 < 1000);
  for (const l of logs) assert.ok(!l.includes(DEV_KEY) && !l.includes("/k"));
});

test("connects at the start with the dev key: run-task with the hot words; sound sent before it started goes once it has, as binary", async () => {
  const service = await fakeService();
  const { rt, logs } = rig({ service, words: () => ["飞书", "李小萍"] });
  try {
    rt.frame({ id: "t1", op: "start" });
    rt.frame({ id: "t1", op: "audio", pcm: pcm(100).toString("base64") }); // maybe before ready
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    assert.equal(c.req.headers.authorization, `Bearer ${DEV_KEY}`);
    assert.equal(c.req.headers["x-dashscope-datainspection"], "disable");
    assert.equal(c.req.url, "/api-ws/v1/inference", "no model in the url");
    const task = runTaskOf(c);
    assert.equal(task.payload.model, ASR_MODEL);
    assert.deepEqual(task.payload.parameters.vocabulary, { 飞书: 4, 李小萍: 4 });
    rt.audio("t1", pcm(100));
    await until(() => c.bytes === 6400, "both pieces of sound");
    assert.ok(logs.some((l) => /ready in \d+ ms \(dev\)/.test(l)));
    assert.ok(logs.some((l) => /run-task, 2 hot words/.test(l)));
    for (const l of logs) assert.ok(!l.includes("飞书") && !l.includes("李小萍"), "no names in the logs");
    rt.end("t1");
    await until(() => c.closed, "closed at the end");
    assert.equal(rt.phase(), null);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("no key file — a temporary key from the knowledge base, asked with the account's key and the model; the temporary key connects", async () => {
  const service = await fakeService();
  const asked = [];
  const fetch = async (url, init) => {
    asked.push({ url, auth: init.headers.authorization, method: init.method, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ key: TEMP_KEY, expires_at: Date.now() / 1000 + 60, url: service.url, model: ASR_MODEL }) };
  };
  const { rt, logs, told } = rig({ service, key: null, fetch, env: { KB_BASE_URL: "https://kb.example/", KB_API_KEY: KB_KEY } });
  try {
    rt.begin("t2");
    await until(() => rt.phase() === "ready", "ready");
    assert.deepEqual(asked, [{ url: "https://kb.example/v1/realtime/token", auth: `Bearer ${KB_KEY}`, method: "POST", body: { model: "qwen-audio-3.1-asr-flash-streaming" } }]);
    assert.equal(service.last().req.headers.authorization, `Bearer ${TEMP_KEY}`);
    assert.equal(runTaskOf(service.last()).payload.model, ASR_MODEL);
    for (const line of [...logs, ...told.map((t) => JSON.stringify(t))]) {
      assert.ok(!line.includes(TEMP_KEY) && !line.includes(KB_KEY), "no key in the logs or what goes to the page");
    }
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("QIAO_REALTIME_TOKEN_URL points the token ask elsewhere", async () => {
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    return { ok: false, status: 503, json: async () => ({}) };
  };
  const { rt, told } = rig({ key: null, fetch, env: { KB_BASE_URL: "https://kb.example", KB_API_KEY: KB_KEY, QIAO_REALTIME_TOKEN_URL: "http://127.0.0.1:9/token" } });
  rt.begin("t3");
  await until(() => told.some((t) => t.phase === "talk-local"), "local");
  assert.deepEqual(asked, ["http://127.0.0.1:9/token"]);
  rt.dispose();
});

test("words show as they are heard; the half said goes on every 0.45 s; only sentence_end hands the sentence over (talk-said first)", async () => {
  const service = await fakeService();
  const { rt, told, whole, partials, logs } = rig({ service });
  try {
    rt.begin("t4");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    words(c, 0, "打开");
    await until(() => told.some((t) => t.phase === "talk-words" && t.text === "打开"), "words shown");
    await until(() => partials().length >= 1, "the half said goes on at once");
    assert.deepEqual(partials()[0], { id: "t4.1", partial: true, said: true, talk: true, text: "打开" });
    words(c, 0, "打开微信给张三");
    await until(() => told.some((t) => t.phase === "talk-words" && t.text === "打开微信给张三"), "more words shown");
    await tick(1000);
    const ps = partials();
    assert.ok(ps.length >= 3, `the half again while it goes on (${ps.length})`);
    assert.equal(ps.at(-1).text, "打开微信给张三");
    assert.ok(ps.filter((p) => p.text === "打开微信给张三").length >= 2, "unchanged words sent again (a pause, as the local way)");
    assert.equal(whole().length, 0, "nothing whole before sentence_end");
    said(c, 0, "打开微信，给张三发你好。");
    await until(() => whole().length === 1, "handed over");
    assert.deepEqual(whole()[0], { id: "t4.1", text: "打开微信，给张三发你好。", said: true, talk: true });
    const sayIt = told.findIndex((t) => t.phase === "talk-said" && t.id === "t4.1");
    assert.ok(sayIt >= 0 && told[sayIt].text === "打开微信，给张三发你好。");
    const n = partials().length;
    await tick(600);
    assert.equal(partials().length, n, "no half after the end");
    // The next sentence: its own id.
    words(c, 1, "现在");
    said(c, 1, "现在几点");
    await until(() => whole().length === 2, "the next");
    assert.equal(whole()[1].id, "t4.2");
    assert.ok(logs.some((l) => /sentence, 12 chars/.test(l)), "the length is logged");
    for (const line of logs) for (const w of ["微信", "张三", "几点"]) assert.ok(!line.includes(w), `no words said in the logs: ${line}`);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("a sentence of only marks: its half voided (drop), nothing handed over", async () => {
  const service = await fakeService();
  const { rt, whole, drops, partials } = rig({ service });
  try {
    rt.begin("t9");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    words(c, 0, "嗯");
    await until(() => partials().length === 1, "half sent");
    said(c, 0, "。");
    await until(() => drops().length === 1, "voided");
    assert.deepEqual(drops()[0], { id: "t9.1", partial: true, drop: true });
    assert.equal(whole().length, 0);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("the question in the box when a sentence began goes with it (ask); none then: none", async () => {
  const service = await fakeService();
  let open = "ask-7";
  const { rt, whole } = rig({ service, askNow: () => open });
  try {
    rt.begin("a1");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    words(c, 0, "允");
    await tick(100);
    open = ""; // gone by the time the sentence ends: still the one it began at
    said(c, 0, "允许");
    await until(() => whole().length === 1, "handed");
    assert.equal(whole()[0].ask, "ask-7");
    said(c, 1, "打开备忘录");
    await until(() => whole().length === 2, "the next");
    assert.equal("ask" in whole()[1], false);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("speech the shell marked (another app sounding out loud) — the half and the sentence go with others; one said after, in the quiet, without; held down never", async () => {
  const service = await fakeService();
  const { rt, whole, partials } = rig({ service });
  try {
    rt.begin("o1");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    rt.frame({ id: "o1", op: "audio", pcm: pcm(100).toString("base64"), v: 100, others: true });
    words(c, 0, "明天");
    await until(() => partials().length >= 1, "half sent");
    assert.equal(partials()[0].others, true);
    said(c, 0, "明天的天气");
    await until(() => whole().length === 1, "handed");
    assert.equal(whole()[0].others, true);
    await tick(OTHERS_LEAD_MS + 50);
    rt.frame({ id: "o1", op: "audio", pcm: pcm(100).toString("base64"), v: 100 });
    words(c, 1, "打开");
    said(c, 1, "打开备忘录");
    await until(() => whole().length === 2, "the next");
    assert.equal("others" in whole()[1], false, "nothing sounding while it was said");
  } finally {
    rt.dispose();
    await service.stop();
  }
  const held = await fakeService();
  const h = rig({ service: held });
  try {
    h.rt.frame({ id: "h9", op: "start", hold: true });
    await until(() => h.rt.phase() === "ready", "ready");
    h.rt.frame({ id: "h9", op: "audio", pcm: pcm(100).toString("base64"), v: 100, others: true });
    words(held.last(), 0, "打开微信");
    await until(() => h.partials().length >= 1, "held half");
    assert.equal("others" in h.partials()[0], false, "a key held down is said to the box");
  } finally {
    h.rt.dispose();
    await held.stop();
  }
});

test("others: the 2 s before a sentence's first words — marked sound exactly OTHERS_LEAD_MS before counts, a millisecond earlier does not", async () => {
  const service = await fakeService();
  let at = 100_000;
  const { rt, whole } = rig({ service, now: () => at });
  try {
    rt.begin("o2");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    rt.frame({ id: "o2", op: "audio", pcm: pcm(100).toString("base64"), v: 100, others: true });
    at += OTHERS_LEAD_MS; // first words just at the edge: inside
    words(c, 0, "明天");
    await tick(20);
    said(c, 0, "明天的天气");
    await until(() => whole().length === 1, "handed");
    assert.equal(whole()[0].others, true, "at the edge");
    at += 1; // the next one's first words a millisecond past it: outside
    words(c, 1, "打开");
    await tick(20);
    said(c, 1, "打开备忘录");
    await until(() => whole().length === 2, "the next");
    assert.equal("others" in whole()[1], false, "past the edge");
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("the words handed over go through named first", async () => {
  const service = await fakeService();
  const { rt, whole, told } = rig({ service, named: (t) => (t === "给张散发" ? "给张三发" : t) });
  try {
    rt.begin("m1");
    await until(() => rt.phase() === "ready", "ready");
    said(service.last(), 0, "给张散发");
    await until(() => whole().length === 1, "handed");
    assert.equal(whole()[0].text, "给张三发");
    assert.ok(told.some((t) => t.phase === "talk-said" && t.text === "给张三发"));
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("dropped while sound comes — connects again once, the sound since the last sentence sent again; dropped again — back to local listening", async () => {
  const service = await fakeService();
  const { rt, told, logs, drops, partials } = rig({ service });
  try {
    rt.begin("t6");
    await until(() => rt.phase() === "ready", "ready");
    rt.audio("t6", pcm(200), 200);
    said(service.last(), 0, "打开微信", 200);
    await tick(20);
    rt.audio("t6", pcm(300), 300); // after the sentence: sent again on the new line
    words(service.last(), 1, "再");
    await until(() => partials().length === 1, "half");
    service.last().close(1006);
    await until(() => service.conns.length === 2 && rt.phase() === "ready", "connected again");
    await until(() => service.last().bytes === 9600, "the 300 ms since the last sentence sent again");
    assert.equal(drops().length, 0, "the half going on is not voided: the new line carries it on under its id");
    assert.equal(told.filter((t) => t.phase === "talk-local").length, 0);
    rt.audio("t6", pcm());
    service.last().close(1006);
    await until(() => told.some((t) => t.id === "t6" && t.phase === "talk-local"), "local");
    assert.equal(rt.phase(), "local");
    assert.equal(told.find((t) => t.phase === "talk-local").ms, 400);
    assert.equal(drops().length, 1, "back to local: the half carried on is voided now");
    assert.equal(service.conns.length, 2, "not a third time");
    rt.audio("t6", pcm()); // ignored from here on
    await tick(50);
    assert.equal(service.conns.length, 2);
    assert.ok(logs.some((l) => /back to local listening/.test(l)));
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("closed while nobody speaks (the recognizer's idle time-out, task-failed) — connects again when there is sound, the sound kept", async () => {
  const service = await fakeService();
  const { rt, told } = rig({ service });
  try {
    rt.begin("t7");
    await until(() => rt.phase() === "ready", "ready");
    await tick(2100); // nothing sent for over LIVE_MS
    service.last().event("task-failed", {}, { error_code: "CLIENT_ERROR", error_message: "request timeout after 23 seconds." });
    await until(() => rt.phase() === "asleep", "asleep");
    assert.equal(service.conns.length, 1, "not connected again for nothing");
    rt.audio("t7", pcm());
    await until(() => rt.phase() === "ready" && service.conns.length === 2, "connected for the sound");
    await until(() => service.last().bytes === 3200, "the sound kept and sent");
    assert.equal(told.filter((t) => t.phase === "talk-local").length, 0);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("429 from the knowledge base — local listening, and no asking again for a while; 404 too; the recognizer's own rate limit too", async () => {
  let asks = 0;
  const fetch = async () => {
    asks += 1;
    return { ok: false, status: 429, headers: { get: () => null }, json: async () => ({ error: { details: { retry_after: 20 } } }) };
  };
  const state = new Map();
  const a = rig({ key: null, fetch, state, env: { KB_BASE_URL: "https://kb.example", KB_API_KEY: KB_KEY } });
  a.rt.begin("t8");
  await until(() => a.told.some((t) => t.id === "t8" && t.phase === "talk-local"), "local");
  a.rt.end("t8");
  a.rt.begin("t9");
  await until(() => a.told.some((t) => t.id === "t9" && t.phase === "talk-local"), "local again");
  assert.equal(asks, 1, "paused: not asked again");
  assert.ok(a.logs.some((l) => /token 429, not connecting for 20 s/.test(l)));
  a.rt.dispose();
  const b = rig({ key: null, fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }), env: { KB_BASE_URL: "https://kb2.example", KB_API_KEY: KB_KEY } });
  b.rt.begin("u1");
  await until(() => b.told.some((t) => t.phase === "talk-local"), "local on 404");
  b.rt.dispose();
  const service = await fakeService();
  const c = rig({ service, state });
  try {
    c.rt.begin("t10");
    await until(() => c.rt.phase() === "ready", "ready");
    service.last().event("task-failed", {}, { error_code: "Throttling.RateQuota", error_message: "too many" });
    await until(() => c.told.some((t) => t.id === "t10" && t.phase === "talk-local"), "local on the recognizer's limit");
    c.rt.end("t10");
    c.rt.begin("t11");
    await until(() => c.told.some((t) => t.id === "t11" && t.phase === "talk-local"), "still paused");
    assert.equal(service.conns.length, 1);
  } finally {
    c.rt.dispose();
    await service.stop();
  }
});

test("the knowledge base says 403 (free plan, trial) — local at once, quietly, not asked again; a new connection while the key lasts uses it again (no new one asked for)", async () => {
  let asks = 0;
  const denied = rig({ key: null, fetch: async () => {
    asks += 1;
    return { ok: false, status: 403, json: async () => ({ error: { code: "feature_not_available" } }) };
  }, env: { KB_BASE_URL: "https://kb3.example", KB_API_KEY: KB_KEY } });
  denied.rt.begin("p1");
  await until(() => denied.told.some((t) => t.id === "p1" && t.phase === "talk-local"), "local");
  denied.rt.end("p1");
  denied.rt.begin("p2");
  await until(() => denied.told.some((t) => t.id === "p2" && t.phase === "talk-local"), "local again");
  assert.equal(asks, 1, "not asked again while it is denied");
  assert.deepEqual(denied.told.map((t) => t.phase), ["talk-local", "talk-local"], "nothing else told to the page");
  denied.rt.dispose();

  const service = await fakeService();
  let issued = 0;
  const fresh = rig({ service, key: null, env: { KB_BASE_URL: "https://kb4.example", KB_API_KEY: KB_KEY }, fetch: async () => {
    issued += 1;
    return { ok: true, status: 200, json: async () => ({ key: `${TEMP_KEY}-${issued}`, expires_at: Date.now() / 1000 + 60, url: service.url, model: ASR_MODEL }) };
  } });
  try {
    fresh.rt.begin("p3");
    await until(() => fresh.rt.phase() === "ready", "ready");
    fresh.rt.audio("p3", pcm());
    service.last().close(1006);
    await until(() => service.conns.length === 2 && fresh.rt.phase() === "ready", "again");
    assert.equal(issued, 1);
    assert.equal(service.last().req.headers.authorization, `Bearer ${TEMP_KEY}-1`);
  } finally {
    fresh.rt.dispose();
    await service.stop();
  }
});

test("nothing to connect with — local listening", async () => {
  const none = rig({ key: null, fetch: async () => assert.fail("no token asked without an account") });
  none.rt.begin("n1");
  await until(() => none.told.some((t) => t.phase === "talk-local"), "local without a key");
  assert.ok(none.logs.some((l) => /no-key/.test(l)));
  none.rt.dispose();
});

test("the run never starts (no task-started) — local listening after the connect time", async () => {
  const service = await fakeService({ ready: false });
  const { rt, told } = rig({ service });
  try {
    rt.begin("n2");
    await until(() => told.some((t) => t.phase === "talk-local"), "local", 8000);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("no key in any log or error — a socket that throws with the key in its message, a token fetch that does", async () => {
  const logs = [];
  const told = [];
  class Throws {
    constructor(url, init) {
      throw new Error(`cannot connect ${url} with ${init.headers.Authorization}`);
    }
  }
  const rt = createRealtime({
    env: { QIAO_DEV_PLUGINS: "/p" },
    readKey: async () => DEV_KEY,
    WebSocket: Throws,
    hand() {},
    tell: async (id, phase, extra = {}) => told.push({ id, phase, ...extra }),
    log: (l) => logs.push(l),
    state: new Map(),
  });
  rt.begin("k1");
  await until(() => told.some((t) => t.phase === "talk-local"), "local");
  rt.dispose();
  const rt2 = createRealtime({
    env: { KB_BASE_URL: "https://kb.example", KB_API_KEY: KB_KEY },
    readKey: async () => null,
    fetch: async () => {
      throw new Error(`refused for ${KB_KEY}`);
    },
    hand() {},
    tell: async (id, phase, extra = {}) => told.push({ id, phase, ...extra }),
    log: (l) => logs.push(l),
    state: new Map(),
  });
  rt2.begin("k2");
  await until(() => told.filter((t) => t.phase === "talk-local").length === 2, "local again");
  rt2.dispose();
  assert.ok(logs.length >= 4);
  for (const line of [...logs, ...told.map((t) => JSON.stringify(t))]) {
    assert.ok(!line.includes(DEV_KEY) && !line.includes(KB_KEY) && !line.includes("sk-devkey"), `no key: ${line}`);
  }
});

// ── the end, by the key ──

test("ended by the key while a sentence is said — a little quiet and finish-task; the last sentence handed over, then talk-over", async () => {
  const service = await fakeService({ finishes: false });
  const { rt, whole, told } = rig({ service });
  try {
    rt.begin("f1");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    rt.audio("f1", pcm(500), 500);
    words(c, 0, "打开备忘");
    await tick(20);
    rt.end("f1", true);
    await until(() => finishOf(c), "finish-task sent");
    assert.equal(finishOf(c).header.task_id, runTaskOf(c).header.task_id);
    assert.ok(c.bytes >= 16000 + 9600, "the quiet goes before it");
    assert.equal(told.some((t) => t.phase === "talk-over" || t.phase === "talk-local"), false, "not over yet");
    said(c, 0, "打开备忘录");
    c.event("task-finished", { output: {} });
    await until(() => whole().length === 1, "the last sentence handed over");
    await until(() => told.some((t) => t.id === "f1" && t.phase === "talk-over"), "talk-over");
    assert.ok(told.findIndex((t) => t.phase === "talk-said") < told.findIndex((t) => t.phase === "talk-over"));
    await until(() => c.closed, "closed after it");
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("ended by the key: the recognizer finishes with a half and no sentence_end — not handed over (only sentence_end counts), its half voided", async () => {
  const service = await fakeService({ finishes: false });
  const { rt, whole, drops, partials, told } = rig({ service });
  try {
    rt.begin("f2");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    words(c, 0, "打开");
    await until(() => partials().length === 1, "half");
    rt.end("f2", true);
    await until(() => finishOf(c), "finish-task");
    c.event("task-finished", { output: {} });
    await until(() => told.some((t) => t.phase === "talk-over"), "over");
    assert.equal(whole().length, 0);
    assert.equal(drops().length, 1);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("ended by the key while the key is still being read (100 ms) — the sound waits, then finish-task; the sentence handed over, then talk-over", async () => {
  const service = await fakeService({ finishes: false });
  const { rt, whole, told } = rig({ service, readKey: () => new Promise((resolve) => setTimeout(() => resolve(DEV_KEY), 100)) });
  try {
    rt.frame({ id: "s1", op: "start" });
    rt.frame({ id: "s1", op: "audio", pcm: pcm(400).toString("base64"), v: 400 });
    rt.frame({ id: "s1", op: "end", flush: true });
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    await until(() => finishOf(c), "finish-task after the sound");
    assert.ok(c.bytes >= 12800, "the sound went first");
    said(c, 0, "打开备忘录");
    c.event("task-finished", { output: {} });
    await until(() => whole().length === 1, "handed");
    await until(() => told.some((t) => t.id === "s1" && t.phase === "talk-over"), "talk-over");
    assert.equal(told.some((t) => t.phase === "talk-local"), false);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("ended by the key with nothing open — talk-over at once; never connected — talk-local with the ms left", async () => {
  const service = await fakeService();
  const a = rig({ service });
  try {
    a.rt.begin("s3");
    await until(() => a.rt.phase() === "ready", "ready");
    a.rt.end("s3", true);
    assert.deepEqual(a.told.map((t) => t.phase), ["talk-over"]);
  } finally {
    a.rt.dispose();
    await service.stop();
  }
  const b = rig({ key: null, fetch: async (_url, init) => new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("timed out")), { once: true })), env: { KB_BASE_URL: "https://kb5.example", KB_API_KEY: KB_KEY } });
  b.rt.begin("s4");
  b.rt.audio("s4", pcm(600), 600);
  b.rt.end("s4", true);
  await until(() => b.told.some((t) => t.phase === "talk-local"), "left to the page", 8000);
  assert.equal(b.told.find((t) => t.phase === "talk-local").ms, 600);
  b.rt.dispose();
});

test("ended by the key, the recognizer answers nothing at all — left to the page (talk-local)", async () => {
  const service = await fakeService({ finishes: false });
  const { rt, told, whole } = rig({ service });
  try {
    rt.begin("s5");
    await until(() => rt.phase() === "ready", "ready");
    rt.audio("s5", pcm(500), 500);
    rt.end("s5", true);
    await until(() => told.some((t) => t.phase === "talk-local"), "left to the page", 5000);
    assert.equal(told.find((t) => t.phase === "talk-local").ms, 500);
    assert.equal(whole().length, 0);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("an end for a listening it does not know (the plugin reloaded) — talk-local with no ms: the page sends all it kept", async () => {
  const { rt, told } = rig({});
  rt.end("gone", true);
  assert.deepEqual(told, [{ id: "gone", phase: "talk-local" }]);
  rt.end("gone2"); // Esc: nothing to say
  assert.equal(told.length, 1);
  rt.dispose();
});

test("a new listening begins while the last one ended by the key still waits — the last one is told talk-local once; its late sentence is not handed over", async () => {
  const service = await fakeService({ finishes: false });
  const { rt, told, whole } = rig({ service });
  try {
    rt.begin("b1");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    rt.audio("b1", pcm(700), 700);
    words(c, 0, "打开");
    await tick(20);
    rt.end("b1", true);
    await until(() => finishOf(c), "finish-task");
    rt.begin("b2");
    assert.deepEqual(told.filter((t) => t.id === "b1" && (t.phase === "talk-local" || t.phase === "talk-over")), [{ id: "b1", phase: "talk-local", ms: 700 }]);
    said(c, 0, "打开备忘录"); // late, on the old line
    await tick(100);
    assert.equal(whole().length, 0, "the page sends it; not twice");
    await until(() => rt.phase() === "ready" && service.conns.length === 2, "the new one connects");
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("Esc while the sentence is being handed over — not handed over", async () => {
  const service = await fakeService();
  const handed = [];
  let release;
  const rt = createRealtime({
    env: { QIAO_DEV_PLUGINS: "/p", QIAO_REALTIME_URL: service.url },
    readKey: async () => DEV_KEY,
    hand: (req) => handed.push(req),
    tell: (_id, phase) => (phase === "talk-said" ? new Promise((resolve) => (release = resolve)) : Promise.resolve()),
    state: new Map(),
  });
  try {
    rt.begin("e1");
    await until(() => rt.phase() === "ready", "ready");
    said(service.last(), 0, "删掉这个文件");
    await until(() => release, "being handed over");
    rt.end("e1");
    release();
    await tick(50);
    assert.equal(handed.filter((h) => !h.partial).length, 0);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("back to local and the page still sends — told again, at most once a second", async () => {
  let clock = 1_000_000;
  const { rt, told } = rig({ key: null, clock: () => clock });
  rt.begin("l1");
  await until(() => told.length === 1, "local");
  rt.audio("l1", pcm(), 100);
  rt.audio("l1", pcm(), 100);
  assert.equal(told.length, 1, "not again within the second");
  clock += 1100;
  rt.audio("l1", pcm(), 100);
  rt.audio("l1", pcm(), 100);
  assert.equal(told.filter((t) => t.phase === "talk-local").length, 2);
  rt.dispose();
});

test("watchdog: scattered sounds (a cough now and then) never add up to a fall back; speech with no answer for 4 s — connects again once (the sound sent again), still none — local with the ms nobody took up", async () => {
  const service = await fakeService();
  const { rt, told, logs } = rig({ service });
  try {
    rt.begin("d1");
    await until(() => rt.phase() === "ready", "ready");
    // 80 ms of sound every 1.5 s for 7.5 s: 400 ms in all, never 300 ms within 4 s
    for (let i = 0; i < 5; i++) {
      rt.audio("d1", pcm(80), 80);
      await tick(1500);
    }
    assert.equal(service.conns.length, 1, "not taken for a half-open line");
    assert.equal(told.length, 0);
    rt.audio("d1", pcm(500), 500);
    await until(() => service.conns.length === 2 && rt.phase() === "ready", "connected again", 6000);
    assert.equal(told.length, 0, "not local the first time");
    assert.ok(logs.some((l) => /no answer to the sound for 4 s, connecting again/.test(l)));
    await until(() => service.last().bytes > 0, "the sound since the last sentence sent again");
    rt.audio("d1", pcm(400), 400);
    await until(() => told.some((t) => t.phase === "talk-local"), "local", 6000);
    assert.ok(told[0].ms >= 900, `ms left: ${told[0].ms}`);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("watchdog: the recognizer answering in time — no fall back", async () => {
  const service = await fakeService();
  const { rt, told } = rig({ service });
  try {
    rt.begin("d2");
    await until(() => rt.phase() === "ready", "ready");
    rt.audio("d2", pcm(500), 500);
    await tick(500);
    words(service.last(), 0, "打");
    await tick(4200);
    assert.equal(told.some((t) => t.phase === "talk-local"), false);
    assert.equal(service.conns.length, 1);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("the dev key is refused (401) — not used again this run; a temporary key from the knowledge base instead", async () => {
  const service = await fakeService({ deny: (req) => req.headers.authorization === `Bearer ${DEV_KEY}` });
  const state = new Map();
  let keyReads = 0;
  let issued = 0;
  const fetch = async () => {
    issued += 1;
    return { ok: true, status: 200, json: async () => ({ key: TEMP_KEY, url: service.url, model: ASR_MODEL }) };
  };
  const opts = {
    service, state, fetch, env: { KB_BASE_URL: "https://kb6.example", KB_API_KEY: KB_KEY },
    readKey: async () => (keyReads += 1, DEV_KEY),
    probe: async () => ({ status: 401 }),
  };
  const a = rig(opts);
  try {
    a.rt.begin("k1");
    await until(() => a.rt.phase() === "ready", "ready on the temporary key");
    assert.equal(service.last().req.headers.authorization, `Bearer ${TEMP_KEY}`);
    assert.equal(a.told.some((t) => t.phase === "talk-local"), false);
    assert.equal(issued, 1);
    a.rt.dispose();
    const b = rig(opts);
    b.rt.begin("k2");
    await until(() => b.rt.phase() === "ready", "ready again");
    assert.equal(keyReads, 1, "the dev key not tried again");
    b.rt.dispose();
    for (const l of [...a.logs, ...b.logs]) assert.ok(!l.includes(DEV_KEY) && !l.includes(TEMP_KEY));
  } finally {
    await service.stop();
  }
});

test("the dev key refused in the run (task-failed InvalidApiKey) — the temporary key instead", async () => {
  const service = await fakeService({ ready: false });
  const fetch = async () => ({ ok: true, status: 200, json: async () => ({ key: TEMP_KEY, url: service.url, model: ASR_MODEL }) });
  const { rt, told } = rig({ service, fetch, env: { KB_BASE_URL: "https://kb7.example", KB_API_KEY: KB_KEY } });
  try {
    rt.begin("k3");
    await until(() => service.conns[0] && runTaskOf(service.conns[0]), "run-task");
    service.conns[0].event("task-failed", {}, { error_code: "InvalidApiKey", error_message: "Invalid API-key provided." });
    await until(() => service.conns.length === 2, "connected again");
    assert.equal(service.last().req.headers.authorization, `Bearer ${TEMP_KEY}`);
    assert.equal(told.some((t) => t.phase === "talk-local"), false);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("an incognito session — nothing logged at all", async () => {
  const service = await fakeService();
  const { rt, logs, whole } = rig({ service, quiet: () => true });
  try {
    rt.begin("z1");
    await until(() => rt.phase() === "ready", "ready");
    said(service.last(), 0, "打开备忘录");
    await until(() => whole().length === 1, "handed");
    rt.end("z1");
    assert.deepEqual(logs, []);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("audio feed: reads the shell's lines as they come, frames to the listener", async () => {
  const frames = [];
  let calls = 0;
  const enc = new TextEncoder();
  async function* body() {
    yield enc.encode('\n{"id":"a","op":"start"}\n{"id":"a","op":"au');
    yield enc.encode('dio","pcm":"AAA="}\nnot json\n');
    yield enc.encode('{"id":"a","op":"end","flush":true}\n');
  }
  const feed = createAudioFeed({
    api: "http://x/quick/agent",
    token: "tok",
    fetch: async (url, init) => {
      calls += 1;
      assert.equal(url, "http://x/quick/agent/audio");
      assert.equal(init.headers.authorization, "Bearer tok");
      if (calls > 1) return new Promise(() => {});
      return { ok: true, status: 200, body: body() };
    },
    onFrame: (f) => frames.push(f),
  });
  await until(() => frames.length === 3, "three frames");
  feed.stop();
  assert.deepEqual(frames.map((f) => f.op), ["start", "audio", "end"]);
  assert.equal(frames[2].flush, true);
});

// ── with the quick box's own flow (lib/quick.js) ──

function fakeShell() {
  const statuses = [];
  const fetchImpl = async (url, init = {}) => {
    if (url.endsWith("/status")) {
      statuses.push(JSON.parse(init.body));
      return { ok: true, status: 204 };
    }
    return await new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true }));
  };
  return { fetchImpl, statuses };
}
async function* framesOf(list) {
  for (const f of list) yield f;
}
function fakeDsh() {
  const calls = [];
  let made = 0;
  return {
    calls,
    async peer() { return {}; },
    dispose() {},
    async call(_peer, endpoint, args) {
      calls.push({ endpoint, ...args.request });
      if (endpoint === "session/create") return { sessionId: `s${++made}` };
      return { accepted: true };
    },
    async open(_peer, _endpoint, _args, signal) {
      const frames = await new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
      return framesOf(frames);
    },
  };
}

test("realtime + quick: the first sentence starts a task, the next one said while it runs goes in as a steer, 停 goes the take-back way and stops it at once", async () => {
  const service = await fakeService();
  const shell = fakeShell();
  const dsh = fakeDsh();
  const gated = [];
  // stands in for the decision model's take-back check
  const dropGate = async (text) => (gated.push(text), text === "停。");
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing: null, dropGate, cwd: "/home/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl });
  const rt = createRealtime({
    env: { QIAO_DEV_PLUGINS: "/p", QIAO_REALTIME_URL: service.url },
    readKey: async () => DEV_KEY,
    hand: (req) => box.hand(req),
    tell: (id, phase, extra) => box.tell(id, phase, extra),
    state: new Map(),
  });
  try {
    rt.begin("q1");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    said(c, 0, "打开备忘录写周五开会");
    await until(() => shell.statuses.some((s) => s.id === "q1.1" && s.phase === "started"), "started");
    const first = dsh.calls.find((x) => x.endpoint === "session/prompt" && x.requestId === "q1.1");
    assert.equal(first.content[0].text, "打开备忘录写周五开会", "the words said, as said");
    assert.equal(first.content.length, 1);
    const saidAt = shell.statuses.findIndex((s) => s.id === "q1.1" && s.phase === "talk-said");
    assert.ok(saidAt >= 0 && saidAt < shell.statuses.findIndex((s) => s.id === "q1.1" && s.phase === "started"), "the page hears of it first");
    said(c, 1, "改成周六");
    await until(() => shell.statuses.some((s) => s.id === "q1.2" && s.phase === "steered"), "steered");
    assert.equal(dsh.calls.filter((x) => x.endpoint === "session/create").length, 1);
    assert.equal(dsh.calls.filter((x) => x.endpoint === "session/prompt").at(-1).mode, "steer");
    const t0 = Date.now();
    said(c, 2, "停。");
    await until(() => dsh.calls.some((x) => x.endpoint === "session/cancel"), "cancelled");
    assert.ok(Date.now() - t0 < 500, "at once");
    await until(() => shell.statuses.some((s) => s.id === "q1.3" && s.phase === "dropped" && s.text === "停下了"), "dropped");
    assert.ok(gated.includes("停。"), "judged by the take-back check");
    assert.equal(dsh.calls.filter((x) => x.endpoint === "session/prompt" && x.requestId === "q1.3").length, 0, "not steered in");
  } finally {
    rt.dispose();
    box.stop();
    await service.stop();
  }
});

test("realtime + quick: the half said opens the app while still talking (preopen), names put right first, as the local way; no partial echoed to the page", async () => {
  const service = await fakeService();
  const shell = fakeShell();
  const dsh = fakeDsh();
  const asked = [];
  const preopen = async (text, opts) => {
    asked.push(text);
    return text.includes("微信") && opts.still("微信") ? "com.tencent.xinWeChat" : null;
  };
  const hearing = { named: (h) => (h.text.includes("倍速") ? { text: h.text.replace("倍速", "飞书") } : h) };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, preopen, cwd: "/home/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl });
  const rt = createRealtime({
    env: { QIAO_DEV_PLUGINS: "/p", QIAO_REALTIME_URL: service.url },
    readKey: async () => DEV_KEY,
    hand: (req) => box.hand(req),
    tell: (id, phase, extra) => box.tell(id, phase, extra),
    named: (t) => box.nameHeard(t),
    state: new Map(),
  });
  try {
    rt.begin("g1");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    words(c, 0, "打开倍速");
    await until(() => asked.includes("打开飞书"), "the half asked about, the name put right");
    words(c, 0, "打开微信给");
    await until(() => asked.includes("打开微信给"), "asked again with more");
    assert.equal(shell.statuses.some((s) => s.phase === "partial"), false, "the page shows talk-words, not partials");
    said(c, 0, "打开微信给张三发你好");
    await until(() => shell.statuses.some((s) => s.id === "g1.1" && s.phase === "started"), "started");
  } finally {
    rt.dispose();
    box.stop();
    await service.stop();
  }
});

test("realtime + quick: openAsk is the question in the box; nameHeard corrects names and the 可能是 hint goes with the sentence", async () => {
  const shell = fakeShell();
  const dsh = fakeDsh();
  const hearing = { named: (h) => (h.text === "给张散发消息" ? { text: "给张三发消息", hint: "可能是：张三" } : h) };
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cwd: "/home/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl });
  try {
    assert.equal(box.openAsk(), "", "nothing asked");
    const text = box.nameHeard("给张散发消息");
    assert.equal(text, "给张三发消息");
    box.hand({ id: "n1.1", text, said: true, talk: true });
    await until(() => dsh.calls.some((x) => x.endpoint === "session/prompt" && x.requestId === "n1.1"), "prompted");
    const p = dsh.calls.find((x) => x.endpoint === "session/prompt" && x.requestId === "n1.1");
    assert.match(p.content[0].text, /给张三发消息\n\[Qiao\] 可能是：张三/);
  } finally {
    box.stop();
  }
});

test("a sentence ends: the sound kept to send again starts where it really ended (end_time), not after the next one began; none said — the last 300 ms kept", async () => {
  const service = await fakeService();
  const { rt, told } = rig({ service });
  try {
    rt.begin("k1");
    await until(() => rt.phase() === "ready", "ready");
    for (let i = 0; i < 5; i += 1) rt.audio("k1", pcm(100), 100); // 500 ms
    await until(() => service.last().bytes === 16000, "sent");
    said(service.last(), 0, "打开微信", 300); // the next one began at 300 ms
    await tick(20);
    service.last().close(1006);
    await until(() => service.conns.length === 2 && rt.phase() === "ready", "connected again");
    await until(() => service.last().bytes === 6400, "the 200 ms after the end sent again");
    await tick(30);
    assert.equal(service.last().bytes, 6400);
    // No end_time: the last TAIL_KEEP_MS kept (the page is told that much is nobody's)
    for (let i = 0; i < 5; i += 1) rt.audio("k1", pcm(100), 100);
    said(service.last(), 0, "好");
    await tick(20);
    service.last().close(1006);
    await until(() => told.some((t) => t.phase === "talk-local"), "local");
    assert.equal(told.find((t) => t.phase === "talk-local").ms, TAIL_KEEP_MS);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("dropped while a sentence is said — on the new line it keeps its id: the app opened for its half is not opened again, nothing voided", async () => {
  const service = await fakeService();
  const { rt, partials, drops, whole } = rig({ service });
  try {
    rt.begin("c1");
    await until(() => rt.phase() === "ready", "ready");
    rt.audio("c1", pcm(400), 400);
    words(service.last(), 0, "打开");
    await until(() => partials().length >= 1, "half");
    const id = partials()[0].id;
    service.last().close(1006);
    await until(() => service.conns.length === 2 && rt.phase() === "ready", "connected again");
    words(service.last(), 0, "打开微");
    await until(() => partials().some((p) => p.text === "打开微"), "half on the new line");
    assert.ok(partials().every((p) => p.id === id), "the same id");
    said(service.last(), 0, "打开微信。", 400);
    await until(() => whole().length === 1, "handed");
    assert.equal(whole()[0].id, id);
    assert.equal(drops().length, 0);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("a new listening begins while a sentence of the last one (ended) is still being handed over — it is handed over all the same", async () => {
  const service = await fakeService();
  let release;
  const slow = new Promise((resolve) => { release = resolve; });
  const { rt, whole, told } = rig({ service, tell: async (id, phase, extra = {}) => { told.push({ id, phase, ...extra }); if (phase === "talk-said") await slow; } });
  try {
    rt.begin("r1");
    await until(() => rt.phase() === "ready", "ready");
    rt.audio("r1", pcm(300), 300);
    said(service.last(), 0, "打开微信。", 300);
    await until(() => told.some((t) => t.phase === "talk-said"), "being handed over");
    rt.begin("r2");
    release();
    await until(() => whole().length === 1, "handed over");
    assert.equal(whole()[0].text, "打开微信。");
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("held down (hold): words shown as said (partial, the whole so far), its half goes under the recording's id; at the release a little quiet and finish-task, the sentences together for holdText, none handed over one by one", async () => {
  const service = await fakeService({ finishes: false });
  const { rt, told, partials, whole, drops } = rig({ service });
  try {
    rt.frame({ id: "h1", op: "start", hold: true });
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    rt.audio("h1", pcm(500), 500);
    words(c, 0, "打开");
    await until(() => told.some((t) => t.id === "h1" && t.phase === "partial" && t.text === "打开"), "shown");
    await until(() => partials().length >= 1, "half");
    said(c, 0, "打开微信。", 400);
    words(c, 1, "然后");
    await until(() => told.some((t) => t.phase === "partial" && t.text === "打开微信。然后"), "the whole so far");
    await until(() => partials().some((p) => p.text === "打开微信。然后"), "half of the whole");
    assert.ok(partials().every((p) => p.id === "h1" && p.said === true));
    const before = c.bytes;
    rt.frame({ id: "h1", op: "end", flush: true });
    await until(() => finishOf(c), "finish-task");
    assert.equal(c.bytes - before, 32 * 300, "300 ms of quiet before it");
    said(c, 1, "然后发消息。", 900);
    c.event("task-finished", { output: {} });
    assert.equal(await rt.holdText("h1"), "打开微信。然后发消息。");
    assert.equal(whole().length, 0, "nothing handed over sentence by sentence");
    assert.equal(drops().length, 0);
    assert.ok(!told.some((t) => /^talk-/.test(t.phase)), "no hands-free words to the page");
    assert.equal(rt.phase(), null);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("held down: no key (403, free plan) — holdText says null at once, the recording is heard the old way; never heard here — null soon", async () => {
  const fetch = async () => new Response(JSON.stringify({ error: { code: "feature_not_available" } }), { status: 403 });
  const { rt, told } = rig({ key: null, fetch, env: { KB_BASE_URL: "http://kb", KB_API_KEY: KB_KEY } });
  try {
    rt.frame({ id: "h2", op: "start", hold: true });
    rt.audio("h2", pcm(300), 300);
    const t0 = Date.now();
    rt.frame({ id: "h2", op: "end", flush: true });
    assert.equal(await rt.holdText("h2"), null);
    assert.ok(Date.now() - t0 < 1000);
    assert.ok(!told.some((t) => /^talk-/.test(t.phase)), "nothing told to the page");
    assert.equal(await rt.holdText("never", 50), null);
  } finally {
    rt.dispose();
  }
});

test("held down, thrown away (Esc, too short) — holdText null, the half voided", async () => {
  const service = await fakeService();
  const { rt, drops } = rig({ service });
  try {
    rt.frame({ id: "h3", op: "start", hold: true });
    await until(() => rt.phase() === "ready", "ready");
    rt.audio("h3", pcm(300), 300);
    words(service.last(), 0, "打开");
    await tick(30);
    const got = rt.holdText("h3");
    rt.frame({ id: "h3", op: "end" });
    assert.equal(await got, null);
    assert.equal(drops().length, 1);
    assert.equal(drops()[0].id, "h3");
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("held down: the recognizer finishes with a tail never ended (no sentence_end) — holdText null, the whole recording heard the old way", async () => {
  const service = await fakeService({ finishes: false });
  const { rt } = rig({ service });
  try {
    rt.frame({ id: "h4", op: "start", hold: true });
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    rt.audio("h4", pcm(500), 500);
    said(c, 0, "打开微信。", 300);
    words(c, 1, "然后发");
    await tick(20);
    rt.frame({ id: "h4", op: "end", flush: true });
    await until(() => finishOf(c), "finish-task");
    c.event("task-finished", { output: {} });
    assert.equal(await rt.holdText("h4"), null);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("today's keys used up (429 asr_token_per_day) — not asked again for an hour at most (then tried again: topped up today, back within the hour), capped() says how long and capWords() the notice; an ordinary 429 is not that; the switch set to fallback — not that either", async () => {
  const tomorrow = 10 * 3600;
  let asks = 0;
  let body = { error: { code: "rate_limited", details: { dimension: "asr_token_per_day", retry_after: tomorrow } } };
  const fetch = async () => (asks += 1, { ok: false, status: 429, headers: { get: () => null }, json: async () => body });
  let t = 1_000_000;
  const env = { KB_BASE_URL: "https://kb-day.example", KB_API_KEY: KB_KEY };
  const r = rig({ key: null, fetch, env, clock: () => t });
  try {
    r.rt.begin("d1");
    await until(() => r.told.some((x) => x.id === "d1" && x.phase === "talk-local"), "local");
    assert.equal(DAY_CAP_POLICY, "notice");
    assert.equal(r.rt.capped(), 3600 * 1000, "an hour, not till tomorrow");
    assert.equal(r.rt.capWords(), "语音识别用完，请使用键盘输入吧");
    t += 20 * 60 * 1000;
    r.rt.end("d1");
    r.rt.begin("d2");
    await until(() => r.told.some((x) => x.id === "d2" && x.phase === "talk-local"), "local again");
    assert.equal(asks, 1, "not asked again within the hour");
    assert.equal(r.rt.capped(), 40 * 60 * 1000);
    t += 40 * 60 * 1000 + 1;
    assert.equal(r.rt.capped(), 0, "an hour on: tried again");
    assert.equal(r.rt.capWords(), "");
    r.rt.end("d2");
    r.rt.begin("d5");
    await until(() => asks === 2, "asked again");
  } finally {
    r.rt.dispose();
  }
  body = { error: { code: "rate_limited", details: { retry_after: 30 } } };
  const plain = rig({ key: null, fetch, env: { KB_BASE_URL: "https://kb-day2.example", KB_API_KEY: KB_KEY } });
  plain.rt.begin("d3");
  await until(() => plain.told.some((x) => x.phase === "talk-local"), "local");
  assert.equal(plain.rt.capped(), 0, "an ordinary 429");
  plain.rt.dispose();
  body = { error: { code: "rate_limited", details: { dimension: "asr_token_per_day", retry_after: tomorrow } } };
  const quiet = rig({ key: null, fetch, dayCap: "voice-off", env: { KB_BASE_URL: "https://kb-day4.example", KB_API_KEY: KB_KEY } });
  quiet.rt.begin("d6");
  await until(() => quiet.told.some((x) => x.phase === "talk-local"), "local");
  assert.ok(quiet.rt.capped() > 0);
  assert.equal(quiet.rt.capWords(), "", "voice-off: no words");
  quiet.rt.dispose();
  const fb = rig({ key: null, fetch, dayCap: "fallback", env: { KB_BASE_URL: "https://kb-day3.example", KB_API_KEY: KB_KEY } });
  fb.rt.begin("d4");
  await until(() => fb.told.some((x) => x.phase === "talk-local"), "local");
  assert.equal(fb.rt.capped(), 0, "the switch says fall back as before");
  fb.rt.dispose();
});



test("the page stops sending soon after speech (0.4 s) — after its quiet tail, with a sentence not ended, quiet is added once so the recognizer can end it", async () => {
  const service = await fakeService();
  const { rt } = rig({ service });
  try {
    rt.begin("p9");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    rt.audio("p9", pcm(200), 200);
    rt.audio("p9", pcm(100), 0);
    await until(() => c.bytes === 9600, "sent");
    await tick(400);
    assert.equal(c.bytes, 9600, "nothing open: no quiet added");
    rt.audio("p9", pcm(200), 200);
    words(c, 0, "打开");
    rt.audio("p9", pcm(100), 0); // the page's tail after speech
    await until(() => c.bytes === 9600 + 9600 + 32 * PAD_MS, "quiet added");
    await tick(400);
    assert.equal(c.bytes, 9600 + 9600 + 32 * PAD_MS, "once");
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("speech 200 ms, the sound held up 300 ms on its way, speech 200 ms more — no quiet put in the middle of the sentence", async () => {
  const service = await fakeService();
  const { rt } = rig({ service });
  try {
    rt.begin("p8");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    rt.audio("p8", pcm(200), 200);
    words(c, 0, "打开");
    await tick(300);
    rt.audio("p8", pcm(200), 200);
    await until(() => c.bytes === 12800, "both");
    await tick(400);
    assert.equal(c.bytes, 12800, "no quiet added");
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("a sentence ends inside a piece of sound — the part after its end is kept to the sample, not the whole piece dropped", async () => {
  const service = await fakeService();
  const { rt } = rig({ service });
  try {
    rt.begin("k2");
    await until(() => rt.phase() === "ready", "ready");
    rt.audio("k2", pcm(500), 500); // one piece
    await until(() => service.last().bytes === 16000, "sent");
    said(service.last(), 0, "打开微信", 350);
    await tick(20);
    service.last().close(1006);
    await until(() => service.conns.length === 2 && rt.phase() === "ready", "connected again");
    await until(() => service.last().bytes === 32 * 150, "the 150 ms after the end, from the middle of the piece");
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("403 insufficient_scope (an assistant's key on the free plan) — as today's keys used up: not asked for an hour, then again", async () => {
  let asks = 0;
  const fetch = async () => (asks += 1, { ok: false, status: 403, json: async () => ({ error: { code: "insufficient_scope", details: { needed: "user_key" } } }) });
  let t = 1_000_000;
  const r = rig({ key: null, fetch, clock: () => t, env: { KB_BASE_URL: "https://kb-scope.example", KB_API_KEY: KB_KEY } });
  try {
    r.rt.begin("s1");
    await until(() => r.told.some((x) => x.phase === "talk-local"), "local");
    t += 3600_000 - 1;
    r.rt.end("s1");
    r.rt.begin("s2");
    await until(() => r.told.some((x) => x.id === "s2" && x.phase === "talk-local"), "local again");
    assert.equal(asks, 1);
    t += 2;
    r.rt.end("s2");
    r.rt.begin("s3");
    await until(() => asks === 2, "asked again after an hour");
  } finally {
    r.rt.dispose();
  }
});


test("a key about to expire (expires_at from the knowledge base): its line closed after a sentence ends with nothing being said — the next sentence asks for a new key then (none fetched ahead); never cut while a sentence is said", async () => {
  const service = await fakeService();
  let issued = 0;
  const fetch = async () => (issued += 1, { ok: true, status: 200, json: async () => ({ key: `${TEMP_KEY}-${issued}`, url: service.url, model: ASR_MODEL, expires_in: (KEY_MARGIN_MS + 80) / 1000, expires_at: 1 }) });
  const { rt, whole, logs } = rig({ service, key: null, fetch, env: { KB_BASE_URL: "https://kb-life.example", KB_API_KEY: KB_KEY } });
  try {
    rt.begin("l1");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    rt.audio("l1", pcm(300), 300);
    words(c, 0, "打开");
    await tick(150); // about to expire, still saying it
    assert.equal(rt.phase(), "ready", "not cut while said");
    said(c, 0, "打开微信。", 300);
    await until(() => whole().length === 1, "handed over");
    await until(() => rt.phase() === "asleep", "closed after the sentence");
    assert.ok(logs.some((l) => /key used \d+ s, a new one for the next sentence/.test(l)));
    await tick(100);
    assert.equal(issued, 1, "nothing fetched ahead while nobody speaks");
    rt.audio("l1", pcm(100), 100);
    await until(() => service.conns.length === 2 && rt.phase() === "ready", "a new line");
    assert.equal(issued, 2);
    assert.equal(service.last().req.headers.authorization, `Bearer ${TEMP_KEY}-2`);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("a key far from expiring (300 s) — the line stays after a sentence; the dev key is never changed", async () => {
  const service = await fakeService();
  const fetch = async () => ({ ok: true, status: 200, json: async () => ({ key: TEMP_KEY, url: service.url, model: ASR_MODEL, expires_at: new Date(Date.now() + 300_000).toISOString() }) });
  for (const o of [{ key: null, fetch, env: { KB_BASE_URL: "https://kb-long.example", KB_API_KEY: KB_KEY } }, {}]) {
    const { rt, whole } = rig({ service, ...o });
    try {
      rt.begin("g1");
      await until(() => rt.phase() === "ready", "ready");
      rt.audio("g1", pcm(300), 300);
      said(service.last(), 0, "好。", 300);
      await until(() => whole().length === 1, "handed over");
      await tick(50);
      assert.equal(rt.phase(), "ready");
    } finally {
      rt.dispose();
    }
  }
  await service.stop();
});

test("one key from the knowledge base used again while it lasts: after the idle drop and for the next listening the same key connects, none asked for; once it has expired the next sentence connects with a new one", async () => {
  const service = await fakeService();
  let issued = 0;
  let at = Date.now();
  const clock = () => at;
  const fetch = async () => (issued += 1, { ok: true, status: 200, headers: served(at), json: async () => ({ key: `${TEMP_KEY}-${issued}`, url: service.url, model: ASR_MODEL, expires_at: (at + 300_000) / 1000 }) });
  const { rt, whole } = rig({ service, key: null, fetch, clock, env: { KB_BASE_URL: "https://kb-again.example", KB_API_KEY: KB_KEY } });
  try {
    rt.begin("k1");
    await until(() => rt.phase() === "ready", "ready");
    await tick(2100);
    service.last().event("task-failed", {}, { error_code: "CLIENT_ERROR", error_message: "request timeout after 23 seconds." });
    await until(() => rt.phase() === "asleep", "the idle drop");
    at += 60_000;
    rt.audio("k1", pcm());
    await until(() => rt.phase() === "ready" && service.conns.length === 2, "connected again");
    assert.equal(issued, 1, "the same key");
    assert.equal(service.last().req.headers.authorization, `Bearer ${TEMP_KEY}-1`);
    rt.begin("k2"); // the next listening
    await until(() => rt.phase() === "ready" && service.conns.length === 3, "the next listening");
    assert.equal(issued, 1);
    assert.equal(service.last().req.headers.authorization, `Bearer ${TEMP_KEY}-1`);
    // the key's time is up: the line is closed after the sentence; the next sentence gets a new key
    at += 300_000;
    rt.audio("k2", pcm(300), 300);
    said(service.last(), 0, "好。", 300);
    await until(() => whole().length === 1 && rt.phase() === "asleep", "closed between sentences");
    rt.audio("k2", pcm(100), 100);
    await until(() => rt.phase() === "ready" && service.conns.length === 4, "a new line");
    assert.equal(issued, 2, "a new key");
    assert.equal(service.last().req.headers.authorization, `Bearer ${TEMP_KEY}-2`);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("a kept key refused when connecting again (the line never opens, 1006) — dropped, and at once a new key connects; not local", async () => {
  let denyNow = false;
  const service = await fakeService({ deny: (req) => denyNow && req.headers.authorization === `Bearer ${TEMP_KEY}-1` });
  let issued = 0;
  const fetch = async () => (issued += 1, { ok: true, status: 200, headers: served(), json: async () => ({ key: `${TEMP_KEY}-${issued}`, url: service.url, model: ASR_MODEL, expires_at: (Date.now() + 300_000) / 1000 }) });
  const { rt, told } = rig({ service, key: null, fetch, env: { KB_BASE_URL: "https://kb-refused.example", KB_API_KEY: KB_KEY } });
  try {
    rt.begin("r1");
    await until(() => rt.phase() === "ready", "ready");
    await tick(2100);
    service.last().event("task-failed", {}, { error_code: "CLIENT_ERROR", error_message: "request timeout after 23 seconds." });
    await until(() => rt.phase() === "asleep", "the idle drop");
    denyNow = true;
    rt.audio("r1", pcm());
    await until(() => issued === 2 && rt.phase() === "ready", "a new key at once");
    assert.equal(service.last().req.headers.authorization, `Bearer ${TEMP_KEY}-2`);
    await until(() => service.last().bytes === 3200, "the sound kept and sent");
    assert.equal(told.filter((x) => x.phase === "talk-local").length, 0);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("the time a key has left is reckoned from the reply (expires_in, or expires_at less its Date header), not this computer's clock: 70 s fast, one key still serves many sentences", async () => {
  const service = await fakeService();
  let issued = 0;
  const fetch = async () => (issued += 1, { ok: true, status: 200, headers: served(), json: async () => ({ key: `${TEMP_KEY}-${issued}`, url: service.url, model: ASR_MODEL, expires_at: new Date(Date.now() + 60_000).toISOString() }) });
  const { rt, whole } = rig({ service, key: null, fetch, clock: () => Date.now() + 70_000, env: { KB_BASE_URL: "https://kb-skew.example", KB_API_KEY: KB_KEY } });
  try {
    rt.begin("s1");
    for (let i = 0; i < 3; i += 1) {
      rt.audio("s1", pcm(300), 300);
      await until(() => rt.phase() === "ready", `ready ${i}`);
      said(service.last(), i, `第${i}句。`, 300);
      await until(() => whole().length === i + 1, `handed ${i}`);
      await tick(30);
    }
    assert.equal(issued, 1);
    assert.equal(service.conns.length, 1);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("a key over a minute past its time and someone still speaking (no gap between sentences): the line is changed anyway — a new key, the sentence being said goes on under its id, nothing lost", async () => {
  const service = await fakeService();
  let issued = 0;
  let at = Date.now();
  const fetch = async () => (issued += 1, { ok: true, status: 200, json: async () => ({ key: `${TEMP_KEY}-${issued}`, url: service.url, model: ASR_MODEL, expires_in: 300 }) });
  const { rt, whole, logs } = rig({ service, key: null, fetch, clock: () => at, env: { KB_BASE_URL: "https://kb-over.example", KB_API_KEY: KB_KEY } });
  try {
    rt.begin("o1");
    await until(() => rt.phase() === "ready", "ready");
    const first = service.last();
    rt.audio("o1", pcm(300), 300);
    words(first, 0, "打开");
    await tick(30);
    at += 300_000 + KEY_OVER_MS - 1;
    rt.audio("o1", pcm(100), 100);
    await tick(30);
    assert.equal(service.conns.length, 1, "not yet");
    at += 2;
    rt.audio("o1", pcm(100), 100);
    await until(() => service.conns.length === 2 && rt.phase() === "ready", "changed");
    assert.equal(issued, 2);
    assert.equal(service.last().req.headers.authorization, `Bearer ${TEMP_KEY}-2`);
    assert.ok(logs.some((l) => /key expired over a minute ago/.test(l)));
    await until(() => service.last().bytes >= 500 * 32, "the sentence's sound sent again");
    said(service.last(), 0, "打开微信。", 500);
    await until(() => whole().length === 1, "handed over");
    assert.equal(whole()[0].text, "打开微信。");
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("silence hook: quiet pieces add up (voiced resets) and go out with the sentence's id and words so far; nothing before words, nothing while voiced", async () => {
  const service = await fakeService();
  const quiet = [];
  const { rt } = rig({ service, silence: (id, ms, text, { talk }) => quiet.push({ id, ms, text, ...(talk ? {} : { hold: true }) }) });
  try {
    rt.begin("q1");
    await until(() => rt.phase() === "ready", "ready");
    rt.audio("q1", pcm(100), 0);
    assert.equal(quiet.length, 0, "no words yet");
    rt.audio("q1", pcm(200), 200);
    words(service.last(), 0, "打开微信");
    await tick(20);
    rt.audio("q1", pcm(60), 0);
    rt.audio("q1", pcm(100), 0);
    assert.deepEqual(quiet, [{ id: "q1.1", ms: 60, text: "打开微信" }, { id: "q1.1", ms: 160, text: "打开微信" }]);
    rt.audio("q1", pcm(100), 80);
    rt.audio("q1", pcm(40), 0);
    assert.deepEqual(quiet.at(-1), { id: "q1.1", ms: 40, text: "打开微信" }, "speaking again starts the count over");
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("no prejudge for a sentence heard while another app plays out loud (others)", async () => {
  const service = await fakeService();
  const quiet = [];
  const { rt } = rig({ service, silence: (id, ms, text, { talk }) => quiet.push({ id, ms, text, ...(talk ? {} : { hold: true }) }) });
  try {
    rt.begin("q1");
    await until(() => rt.phase() === "ready", "ready");
    rt.audio("q1", pcm(200), 200, true);
    words(service.last(), 0, "打开微信");
    await tick(20);
    rt.audio("q1", pcm(100), 0, true);
    rt.audio("q1", pcm(100), 0);
    assert.equal(quiet.length, 0);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("sound goes on after the last word (a voice nearby) and the recognizer does not end the sentence — quiet is added each time its words stood still, a few times at most; not once it ended", async () => {
  const service = await fakeService();
  const { rt } = rig({ service });
  try {
    rt.begin("s1");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    rt.audio("s1", pcm(200), 200);
    words(c, 0, "打开");
    await tick(SETTLED_MS - 400);
    words(c, 0, "打开微信"); // new words: waited for afresh
    await tick(600);
    assert.equal(c.bytes, 6400, "still being said: nothing added");
    // the same words told again and again do not count as new
    const again = setInterval(() => words(c, 0, "打开微信"), 200);
    try {
      await until(() => c.bytes === 6400 + 32 * PAD_MS, "quiet added");
    } finally {
      clearInterval(again);
    }
    await until(() => c.bytes === 6400 + 32 * PAD_MS * SETTLED_TRIES, "again", SETTLED_MS * SETTLED_TRIES + 1000);
    await tick(SETTLED_MS + 200);
    assert.equal(c.bytes, 6400 + 32 * PAD_MS * SETTLED_TRIES, "no more than that");
    said(c, 0, "打开微信", 200);
    rt.audio("s1", pcm(200), 200);
    words(c, 1, "搜一下");
    said(c, 1, "搜一下", 400);
    const n = 6400 * 2 + 32 * PAD_MS * SETTLED_TRIES;
    await tick(SETTLED_MS + 200);
    assert.equal(c.bytes, n, "ended by itself: nothing added");
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("held down and thinking for a while — no quiet added, only letting go ends it", async () => {
  const service = await fakeService();
  const { rt } = rig({ service });
  try {
    rt.begin("s2", { hold: true });
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    rt.audio("s2", pcm(200), 200);
    words(c, 0, "打开");
    await tick(SETTLED_MS + 300);
    assert.equal(c.bytes, 6400);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("the quiet added is long enough for the recognizer to end a sentence whose tail has a faint voice in it (measured: 800 ms not always, 1000 ms always)", () => {
  assert.ok(PAD_MS >= 1000);
});

test("new names on the screen: hands-free connects again with them once nobody speaks, never mid-sentence; a hold is left alone", async () => {
  const service = await fakeService();
  let list = ["微信"];
  const { rt, whole } = rig({ service, words: () => list, wordsGapMs: 0 });
  try {
    rt.begin("n1");
    await until(() => rt.phase() === "ready", "ready");
    const c = service.last();
    rt.audio("n1", pcm(300), 300);
    words(c, 0, "看一下");
    await tick(50);
    list = ["微信", "青禾"];
    rt.names();
    await tick(700);
    assert.equal(service.conns.length, 1, "not while a sentence is said");
    said(c, 0, "看一下青禾。", 300);
    await until(() => whole().length === 1, "handed over");
    await until(() => service.conns.length === 2 && rt.phase() === "ready", "connected again");
    assert.ok(service.last().got.some((m) => m?.payload?.parameters?.vocabulary?.["青禾"]), "with the new name");
    rt.audio("n1", pcm(300), 300);
    said(service.last(), 0, "好。", 300);
    await until(() => whole().length === 2, "goes on hearing");
    rt.begin("h1", { hold: true });
    await until(() => service.conns.length === 3 && rt.phase() === "ready", "the hold");
    rt.names();
    await tick(50);
    assert.equal(service.conns.length, 3);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

test("the words on the screen: still being read as the line opens, it waits for them (the sound is kept); dropped once listening is over", async () => {
  const { createScreenWords } = await import(join(PLUGIN, "lib/screen-words.js"));
  const service = await fakeService();
  const screen = createScreenWords();
  const { rt } = rig({ service, screen, words: () => screen.take() });
  const vocabulary = () => service.last().got.find((m) => m?.header?.action === "run-task")?.payload.parameters.vocabulary;
  try {
    rt.frame({ id: "screen", op: "reading" });
    rt.frame({ id: "h1", op: "start", hold: true });
    rt.frame({ id: "h1", op: "audio", pcm: pcm(200).toString("base64"), v: 200 });
    await until(() => service.conns.length === 1, "connected");
    await tick(80);
    assert.equal(rt.phase(), "connecting", "waits");
    rt.frame({ id: "screen", op: "screen", words: ["陆小满", "青禾-华东读书会"] });
    await until(() => rt.phase() === "ready", "ready");
    assert.deepEqual(Object.keys(vocabulary()), ["陆小满", "青禾", "华东读书会"]);
    await until(() => service.last().bytes >= 32 * 200, "the sound kept");
    rt.begin("h2", { hold: true });
    // Never read: it goes on without after WAIT_MS.
    rt.frame({ id: "screen", op: "reading" });
    rt.begin("h3", { hold: true });
    await until(() => rt.phase() === "ready", "ready without");
    assert.equal(vocabulary(), undefined);
  } finally {
    rt.dispose();
    await service.stop();
  }
});

// ── one sentence cut in two by a pause (12-23) ──

async function cut(run, { unfinished, ...more } = {}) {
  const service = await fakeService();
  const asked = [];
  const r = rig({ service, unfinished: async (text) => { asked.push(text); return unfinished(text); }, ...more });
  try {
    r.rt.begin("j1");
    r.rt.audio("j1", pcm(), 100);
    await until(() => r.rt.phase() === "ready", "ready");
    await run({ ...r, asked, service, c: service.last() });
  } finally {
    r.rt.dispose();
    await service.stop();
  }
}
const HALF = (t) => /[写把个]。?$/u.test(t.trim());

test("a sentence cut by a pause: not finished → joined with the next one, one id, shown together, handed once", () => cut(async ({ rt, c, whole, partials, drops, told }) => {
  words(c, 1, "写一个");
  said(c, 1, "写一个。", 100);
  await tick(80);
  assert.equal(whole().length, 0, "kept for the rest");
  rt.audio("j1", pcm(), 100);
  words(c, 2, "乘法表");
  await until(() => partials().some((p) => p.text === "写一个乘法表"), "the half said has both");
  said(c, 2, "乘法表。", 200);
  await until(() => whole().length === 1, "handed over");
  assert.equal(whole()[0].text, "写一个乘法表。");
  assert.deepEqual([...new Set([...partials(), ...whole()].map((h) => h.id))], ["j1.1"]);
  assert.equal(drops().length, 0);
  assert.ok(told.some((x) => x.phase === "talk-words" && x.text === "写一个乘法表"));
  assert.equal(told.filter((x) => x.phase === "talk-said").length, 1);
}, { unfinished: HALF }));

test("not finished and nothing follows: handed as it is after a moment; a finished one is not kept waiting", () => cut(async ({ c, whole }) => {
  said(c, 1, "打开微信。", 100);
  await until(() => whole().length === 1, "at once", 250);
  const from = Date.now();
  said(c, 2, "写一个。", 200);
  await until(() => whole().length === 2, "handed over");
  assert.ok(Date.now() - from >= 1300 && Date.now() - from < 2300, String(Date.now() - from));
  assert.equal(whole()[1].text, "写一个。");
}, { unfinished: HALF }));

test("the answer comes after the next sentence began: joined or apart by the answer, in order; no answer in time is finished", async () => {
  for (const [half, texts] of [[true, ["写一个乘法表。"]], [false, ["写一个。", "乘法表。"]]]) {
    await cut(async ({ c, whole, partials }) => {
      said(c, 1, "写一个。", 100);
      words(c, 2, "乘法");
      said(c, 2, "乘法表。", 200);
      await until(() => whole().length === texts.length, "handed over");
      assert.deepEqual(whole().map((h) => h.text), texts);
      assert.equal(partials().length, 0, "no half under the wrong id while not known");
    }, { unfinished: async (t) => { await tick(80); return half && HALF(t); } });
  }
  await cut(async ({ c, whole }) => {
    said(c, 1, "写一个。", 100);
    await until(() => whole().length === 1, "handed over", 700);
  }, { unfinished: () => new Promise(() => {}) });
});

test("waiting for the rest when listening ends: by the key it is handed at once, by Esc not at all, back to local listening it still goes", async () => {
  await cut(async ({ rt, c, whole, told }) => {
    said(c, 1, "写一个。", 100);
    await tick(60);
    rt.end("j1", true);
    await until(() => told.some((x) => x.phase === "talk-over"), "over");
    assert.deepEqual(whole().map((h) => h.text), ["写一个。"]);
  }, { unfinished: HALF });
  await cut(async ({ rt, c, whole, partials, drops }) => {
    words(c, 1, "写一个");
    await until(() => partials().length > 0, "a half");
    said(c, 1, "写一个。", 100);
    await tick(60);
    rt.end("j1", false);
    await tick(60);
    assert.equal(whole().length, 0);
    assert.equal(drops().length, 1);
  }, { unfinished: HALF });
  await cut(async ({ c, whole, told }) => {
    said(c, 1, "写一个。", 100);
    await tick(60);
    words(c, 2, "乘法");
    await tick(20);
    c.event("task-failed", {}, { error_code: "Throttling.RateQuota" });
    await until(() => told.some((x) => x.phase === "talk-local"), "local");
    await tick(30);
    assert.deepEqual(whole().map((h) => h.text), ["写一个。"], "the first half is not lost; the rest is the page's");
  }, { unfinished: HALF });
});

test("the connection drops in the middle of the joined part: the first half and the id are kept", () => cut(async ({ rt, service, c, whole }) => {
  said(c, 1, "写一个。", 100);
  await tick(60);
  rt.audio("j1", pcm(), 100);
  words(c, 2, "乘");
  await tick(30);
  c.close(1011);
  await until(() => service.conns.length === 2 && rt.phase() === "ready", "again");
  said(service.last(), 1, "乘法表。", 100);
  await until(() => whole().length === 1, "handed over");
  assert.deepEqual([whole()[0].id, whole()[0].text], ["j1.1", "写一个乘法表。"]);
}, { unfinished: HALF }));

test("answering a question, held down, or cut again and again: not kept past what is allowed", async () => {
  await cut(async ({ c, whole, asked }) => {
    said(c, 1, "写一个。", 100);
    await until(() => whole().length === 1, "at once", 250);
    assert.equal(asked.length, 0);
  }, { unfinished: HALF, askNow: () => "q1" });
  await cut(async ({ c, whole }) => {
    for (let i = 1; i <= 4; i += 1) { said(c, i, "把。", i * 100); await tick(40); }
    await until(() => whole().length === 1, "handed over", 400);
    assert.equal(whole()[0].text, "把把把把。");
  }, { unfinished: HALF });
});

/** 认声音的替身：按 who 里的顺序回，记下问的声音有多长。 */
function fakeVoice(who, on = true) {
  const asked = [];
  return { asked, begun: 0, begin() { this.begun += 1; }, on: () => on, dispose() {}, async check(pcmBytes, o = {}) { asked.push({ ms: pcmBytes.length / 32, final: o.final === true }); return typeof who === "function" ? who(o) : who; } };
}
async function heardBy(voice, run) {
  const service = await fakeService();
  const r = rig({ service, voice });
  try {
    r.rt.begin("t1");
    r.rt.audio("t1", pcm(), 100);
    await until(() => service.conns[0] && runTaskOf(service.conns[0]) && r.rt.phase() === "ready", "ready");
    await run({ ...r, c: service.conns[0] });
  } finally {
    r.rt.dispose();
    await service.stop();
  }
}

test("只听一个人：别人说的整句带 voice other，字不给页面看，半句不交", async () => {
  const voice = fakeVoice("other");
  await heardBy(voice, async ({ rt, c, whole, partials, told }) => {
    assert.equal(voice.begun, 1);
    rt.audio("t1", pcm(1500), 1500);
    words(c, 1, "打开微信");
    await tick(500);
    words(c, 1, "打开微信发消息");
    await tick(40);
    assert.equal(partials().length, 0);
    assert.ok(!told.some((m) => m.text === "打开微信发消息"), "认出是别人以后不再显示");
    said(c, 1, "打开微信发消息", 1000);
    await until(() => whole().length === 1, "handed over");
    assert.equal(whole()[0].voice, "other");
    assert.equal(told.find((m) => m.phase === "talk-said").text, "");
    assert.equal(voice.asked.find((a) => a.final).ms, 1000, "只认到这句结束的声音");
  });
});

test("只听一个人：是本人半句照交；别人的「停」半句也交；没录过的不带 voice、不问", async () => {
  await heardBy(fakeVoice("me"), async ({ rt, c, whole, partials }) => {
    rt.audio("t1", pcm(1000), 1000);
    words(c, 1, "打开微信");
    await until(() => partials().length > 0, "半句");
    said(c, 1, "打开微信", 900);
    await until(() => whole().length === 1, "整句");
    assert.equal(whole()[0].voice, "me");
  });
  await heardBy(fakeVoice("other"), async ({ c, partials }) => {
    words(c, 1, "停下");
    await until(() => partials().length > 0, "叫停的半句");
  });
  const off = fakeVoice("other", false);
  await heardBy(off, async ({ c, whole, partials }) => {
    words(c, 1, "打开微信");
    await until(() => partials().length > 0, "半句");
    said(c, 1, "打开微信", 90);
    await until(() => whole().length === 1, "整句");
    assert.equal("voice" in whole()[0], false);
    assert.equal(off.asked.length, 0);
  });
});

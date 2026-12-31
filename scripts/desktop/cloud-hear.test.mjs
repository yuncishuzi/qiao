// dsh-qiao-desktop: the quick box's whole sentence heard once more by the knowledge base (lib/cloud-hear.js) and how
// lib/quick.js picks between that and the local words.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/cloud-hear.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { createCloudHearing, cloudWaitMs, errorNote, wavInfo, ASR_PATH, CLOUD_MAX_BYTES } = await import(join(PLUGIN, "lib/cloud-hear.js"));
const { createQuick, timeLine } = await import(join(PLUGIN, "lib/quick.js"));
const { HearPreparing } = await import(join(PLUGIN, "lib/hear.js"));

/** 16 kHz mono PCM16 WAV: `seconds` long, a square wave of `level` (0..1); `tag` changes one sample so recordings differ. */
function wav({ seconds = 0.6, level = 0.3, rate = 16000, tag = 0 } = {}) {
  const n = Math.round(seconds * rate);
  const out = Buffer.alloc(44 + n * 2);
  out.write("RIFF", 0, "ascii"); out.writeUInt32LE(36 + n * 2, 4); out.write("WAVEfmt ", 8, "ascii");
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(rate, 24);
  out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write("data", 36, "ascii");
  out.writeUInt32LE(n * 2, 40);
  const v = Math.round(level * 32767);
  for (let i = 0; i < n; i += 1) out.writeInt16LE(i % 40 < 20 ? v : -v, 44 + i * 2);
  out.writeInt16LE(tag, 44);
  return out;
}
const b64 = (o) => wav(o).toString("base64");

const ENV = { KB_BASE_URL: "https://kb.test/", KB_API_KEY: "kb_live_x" };
const ok = (json) => ({ ok: true, status: 200, json: async () => json });
const bad = (status, json = {}) => ({ ok: false, status, json: async () => json });
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what) {
  for (let i = 0; i < 300; i += 1) {
    if (check()) return;
    await tick();
  }
  assert.fail(`timed out waiting for ${what}`);
}
/** fetch that never answers until its signal aborts. */
const hang = (_url, init) => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true }));

test("wavInfo: length and peak of the page's WAV; anything else is null", () => {
  const info = wavInfo(wav({ seconds: 0.5, level: 0.5 }));
  assert.equal(info.seconds, 0.5);
  assert.ok(Math.abs(info.peak - 0.5) < 0.001);
  assert.equal(wavInfo(wav({ rate: 44100 })), null);
  assert.equal(wavInfo(Buffer.from("not a wav file at all, not at all, no no no")), null);
});

test("cloud hearing: posts the raw WAV with the account key, returns the words; never logs them", async () => {
  const seen = [];
  const logs = [];
  const hear = createCloudHearing({ env: ENV, state: new Map(), log: (m) => logs.push(m), fetch: async (url, init) => {
    seen.push({ url, init });
    return ok({ text: " 打开企业微信 ", duration_ms: 600 });
  } });
  assert.equal(hear.ready(), true);
  const audio = b64();
  const got = await hear(audio);
  assert.equal(got.text, "打开企业微信");
  assert.equal(got.why, "");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, `https://kb.test${ASR_PATH}`);
  assert.equal(seen[0].init.method, "POST");
  assert.equal(seen[0].init.headers.authorization, "Bearer kb_live_x");
  assert.equal(seen[0].init.headers["content-type"], "audio/wav");
  assert.equal(Buffer.from(seen[0].init.body).toString("base64"), audio);
  assert.ok(!logs.some((m) => m.includes("企业微信") || m.includes("kb_live_x")));
});

test("cloud hearing: timeout, 429 (paused for retry_after), 503, 401, empty, bad reply, network — no words and why", async () => {
  let clock = 1_000_000;
  const state = new Map();
  const logs = [];
  let reply;
  const hear = createCloudHearing({ env: ENV, state, waitMs: 30, clock: () => clock, log: (m) => logs.push(m), fetch: (url, init) => reply(url, init) });

  // 超时、5xx、连不上各一次，中间夹着别的结果：不停
  reply = hang;
  assert.equal((await hear(b64())).why, "timeout");
  reply = async () => ok({ text: "  " });
  assert.deepEqual([(await hear(b64())).text, (await hear(b64())).why], ["", "empty"]);
  reply = async () => bad(503, { error: { code: "asr_provider_unavailable" } });
  assert.deepEqual([(await hear(b64())).why, hear.ready()], ["http-503", true]);
  reply = async () => ok({ nope: 1 });
  assert.equal((await hear(b64())).why, "bad-reply");
  reply = async () => { throw new TypeError("fetch failed"); };
  assert.deepEqual([(await hear(b64())).why, hear.ready()], ["network", true]);
  reply = async () => ok({ text: "好" });
  assert.equal((await hear(b64())).text, "好");

  reply = async () => bad(429, { error: { code: "rate_limited", details: { retry_after: 7 } } });
  assert.equal((await hear(b64())).why, "http-429");
  assert.equal(hear.ready(), false);
  let calls = 0;
  reply = async () => { calls += 1; return ok({ text: "好" }); };
  assert.equal((await hear(b64())).why, "paused");
  assert.equal(calls, 0, "paused: not posted");
  clock += 7_001;
  assert.equal((await hear(b64())).text, "好");
  assert.ok(logs.some((m) => /429, paused 7 s/.test(m)));

  reply = async () => bad(401);
  assert.equal((await hear(b64())).why, "http-401");
  assert.equal(hear.ready(), false);
  clock += 5 * 60_000 + 1;

  reply = async () => bad(404);
  await hear(b64());
  assert.equal(hear.ready(), true, "one 404 is not 「not there」 yet");
  await hear(b64());
  assert.equal(hear.ready(), false, "two 404s in a row: skipped for a while");
  assert.equal((await hear(b64())).why, "down");
});

test("cloud hearing: two slow or failing tries in a row pause it for 3 minutes; the wait is capped by how long the recording is", async () => {
  let clock = 1_000_000;
  const logs = [];
  let reply = hang;
  let calls = 0;
  const hear = createCloudHearing({ env: ENV, state: new Map(), clock: () => clock, log: (m) => logs.push(m), fetch: (url, init) => { calls += 1; return reply(url, init); } });
  // 0.6 秒的录音：最多等 1100 + 120 × 0.6 = 1172 毫秒，不是 2.5 秒；1.4、3.3 秒的（预览版实测超时的两句）各等 1268、1496 毫秒
  assert.equal(cloudWaitMs(0.6), 1172);
  assert.equal(cloudWaitMs(1.4), 1268);
  assert.equal(cloudWaitMs(3.3), 1496);
  assert.equal(cloudWaitMs(30), 2500);
  const t0 = Date.now();
  assert.equal((await hear(b64({ seconds: 0.6 }))).why, "timeout");
  assert.ok(Date.now() - t0 < 2000, `waited ${Date.now() - t0} ms`);
  // 短句的超时（上限 1172 毫秒，不到 1.5 秒）不算后台慢：再来一次 5xx 也只算一次
  reply = async () => bad(502);
  assert.equal((await hear(b64())).why, "http-502");
  assert.equal(hear.ready(), true, "a short sentence's timeout does not count");
  // 3.5 秒的录音：上限 1520 毫秒，超时算一次；连着两次就停
  reply = hang;
  assert.equal((await hear(b64({ seconds: 3.5 }))).why, "timeout");
  assert.equal(hear.ready(), false, "two in a row: paused");
  assert.equal((await hear(b64())).why, "paused");
  assert.equal(calls, 3);
  assert.ok(logs.some((m) => /2 failures in a row \(last timeout\), paused 3 min/.test(m)), logs.join(" | "));
  clock += 3 * 60_000 + 1;
  assert.equal(hear.ready(), true);
  // 暂停过后又各一次：中间成功过就重新数
  reply = async () => { throw new TypeError("fetch failed"); };
  await hear(b64());
  reply = async () => ok({ text: "好" });
  await hear(b64());
  reply = async () => { throw new TypeError("fetch failed"); };
  await hear(b64());
  assert.equal(hear.ready(), true);
});

test("cloud hearing: a recording of no whole number of seconds still posts — the wait is whole milliseconds (12-21: AbortSignal.timeout threw on 748.14 ms, every sentence fell back as 「error」)", async () => {
  for (const seconds of [1.2345, 0.7371, 3.14159]) {
    const limit = cloudWaitMs(seconds);
    assert.ok(Number.isInteger(limit), `${seconds} s → ${limit} ms`);
    assert.doesNotThrow(() => AbortSignal.timeout(limit));
  }
  assert.ok(Number.isInteger(cloudWaitMs(1.2345, 2500.5)), "a fractional cap is rounded too");
  let posted = 0;
  const hear = createCloudHearing({ env: ENV, state: new Map(), fetch: async () => { posted += 1; return ok({ text: "打开微信" }); } });
  // 不用整秒的录音（0.5 秒时起步 + 60 正好是整数，之前的用例都碰巧没踩到）
  const got = await hear(b64({ seconds: 1.2345 }), AbortSignal.any([new AbortController().signal, new AbortController().signal]));
  assert.deepEqual([got.text, got.why, posted], ["打开微信", "", 1]);
});

test("cloud hearing: never throws — an unexpected failure is why 「error」, logged by kind without the key or the words", async () => {
  const logs = [];
  const hear = createCloudHearing({ env: ENV, state: new Map(), log: (m) => logs.push(m), fetch: async () => ok({ text: "打开微信" }) });
  // 不是 AbortSignal 的 signal：AbortSignal.any 抛 TypeError
  const got = await hear(b64(), { aborted: false });
  assert.deepEqual([got.text, got.why, got.ms], ["", "error", 0]);
  assert.ok(logs.some((m) => /cloud hearing: failed .*\(TypeError: /.test(m)), logs.join(" | "));
  assert.ok(!logs.some((m) => m.includes("kb_live_x") || m.includes("微信")));
  assert.equal(errorNote(new TypeError("Headers: Bearer kb_live_secret is invalid")), "TypeError: Headers: Bearer ? is invalid");
  assert.equal(errorNote(Object.assign(new Error("x".repeat(200)), { name: "RangeError" })).length, "RangeError: ".length + 60);
});

test("cloud hearing: short-sentence timeouts neither clear nor join the slow count — long and short timeouts in turn still pause it; three short timeouts alone pause it too; words clear both", async () => {
  // 长、短交替：长（1）短（短 1）长（2）→ 停
  {
    const logs = [];
    const hear = createCloudHearing({ env: ENV, state: new Map(), log: (m) => logs.push(m), fetch: hang });
    assert.equal((await hear(b64({ seconds: 3.5 }))).why, "timeout");
    assert.equal((await hear(b64({ seconds: 0.6 }))).why, "timeout");
    assert.equal(hear.ready(), true);
    assert.equal((await hear(b64({ seconds: 3.5 }))).why, "timeout");
    assert.equal(hear.ready(), false, "long, short, long: paused");
    assert.ok(logs.some((m) => /2 failures in a row \(last timeout\), paused 3 min/.test(m)), logs.join(" | "));
  }
  // 只有短句：连着三次停；中间拿到字就重新数
  {
    let clock = 1_000_000;
    const logs = [];
    let reply = hang;
    // 上限压到 300 毫秒（不到 1.5 秒，照样算短句），测得快些
    const hear = createCloudHearing({ env: ENV, state: new Map(), waitMs: 300, clock: () => clock, log: (m) => logs.push(m), fetch: (u, i) => reply(u, i) });
    const short = () => hear(b64({ seconds: 0.6 }));
    await short();
    await short();
    reply = async () => ok({ text: "好" });
    assert.equal((await short()).text, "好");
    reply = hang;
    await short();
    await short();
    assert.equal(hear.ready(), true, "words in between: counted again from zero");
    await short();
    assert.equal(hear.ready(), false, "three short timeouts in a row: paused");
    assert.ok(logs.some((m) => /3 short timeouts in a row \(last timeout\), paused 3 min/.test(m)), logs.join(" | "));
    clock += 3 * 60_000 + 1;
    assert.equal(hear.ready(), true);
  }
});

test("cloud hearing: off, no key, too short, too quiet, not the page's WAV, too large — not posted", async () => {
  let calls = 0;
  const fetch = async () => { calls += 1; return ok({ text: "x" }); };
  const off = createCloudHearing({ env: { ...ENV, QIAO_QUICK_CLOUD_ASR: "0" }, state: new Map(), fetch });
  assert.equal(off.ready(), false);
  assert.equal((await off(b64())).why, "off");
  const nokey = createCloudHearing({ env: { KB_BASE_URL: "https://kb.test" }, state: new Map(), fetch });
  assert.equal(nokey.ready(), false);
  assert.equal((await nokey(b64())).why, "no-key");
  const hear = createCloudHearing({ env: ENV, state: new Map(), fetch });
  assert.equal((await hear(b64({ seconds: 0.2 }))).why, "short");
  assert.equal((await hear(b64({ level: 0.005 }))).why, "quiet");
  assert.equal((await hear(b64({ rate: 44100 }))).why, "format");
  const big = Buffer.alloc(CLOUD_MAX_BYTES + 1);
  wav().copy(big);
  assert.equal((await hear(big.toString("base64"))).why, "too-large");
  assert.equal(calls, 0);
});

test("timeLine: the cloud hearing goes at the end, only when it was tried", () => {
  const base = { press: 1000, marks: { text: 1500, done: 3000 }, chars: 4 };
  assert.doesNotMatch(timeLine("x", base), /cloud/);
  assert.match(timeLine("x", { ...base, cloud: { ms: 812.4, used: true } }), /done 2000 ms; cloud 812 ms \(used\)$/);
  assert.match(timeLine("x", { ...base, cloud: { ms: 2500, used: false, why: "timeout" } }), /; cloud 2500 ms \(timeout\)$/);
});

// ---- lib/quick.js: which words go on ----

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
    open: (_peer, _endpoint, _args, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })),
  };
}

/**
 * A quick box with local words by recording (`local[audio]`, a function may hold or throw), the knowledge base answering
 * `cloud(audio)` (a fetch reply), and a preopen that records what it was asked and opens the app the words name.
 */
function boxWith({ local, cloud, env = ENV, waitMs = 300, preopen = null, hearCloud = null, usable = null, heldWords = null, voiceCap = () => 0 }) {
  const shell = fakeShell([]);
  const dsh = fakeDsh();
  const logs = [];
  const posted = [];
  const hearing = {
    async hear(audio) {
      const v = local[audio];
      return typeof v === "function" ? await v() : { text: v ?? "", seconds: 0.6, inferenceSeconds: 0.1 };
    },
    named: (heard) => ({ ...heard, text: String(heard.text).replace("企鹅微信", "企业微信") }),
    dispose() {},
  };
  if (usable !== null) hearing.usable = async () => usable;
  const cloudHear = hearCloud ?? createCloudHearing({ env, state: new Map(), waitMs, fetch: (url, init) => {
    const audio = Buffer.from(init.body).toString("base64");
    posted.push(audio);
    return cloud(audio, init);
  } });
  const box = createQuick({ api: "http://x/quick/agent", token: "tok", dsh, hearing, cloudHear, heldWords, voiceCap, preopen, cwd: "/q", mkdir: async () => {}, fetchImpl: shell.fetchImpl, log: (m) => logs.push(m), timing: true });
  const sent = (id) => dsh.calls.find((c) => c.endpoint === "session/prompt" && c.requestId === id)?.content?.[0]?.text;
  const phases = (id) => shell.statuses.filter((s) => s.id === id).map((s) => (s.phase === "heard" ? `heard:${s.text}` : s.phase));
  const go = async (id, audio, more = {}) => {
    shell.push({ id, audio, arrivedAt: Date.now(), ...more });
    await until(() => sent(id) !== undefined || shell.statuses.some((s) => s.id === id && s.phase === "failed"), `${id} handed on`);
  };
  return { shell, dsh, logs, posted, box, sent, phases, go };
}

const A = b64({ tag: 1 });
const B = b64({ tag: 2 });

test("quick + cloud: the knowledge base answers first — its words go on, the local ones are not shown first", async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const t = boxWith({
    local: { [A]: async () => { await held; return { text: "打开微信", seconds: 0.6 }; } },
    cloud: async () => { setTimeout(release, 10); return ok({ text: "打开企鹅微信" }); },
  });
  try {
    await t.go("c1", A);
    assert.equal(t.sent("c1"), "打开企业微信", "the knowledge base's words, fixed by names");
    assert.deepEqual(t.phases("c1"), ["hearing", "heard:打开企业微信", "started"]);
    assert.ok(t.logs.some((m) => /c1: whole sentence cloud — local 4 chars .*cloud 6 chars in \d+ ms, differs/.test(m)), t.logs.join(" | "));
    assert.ok(!t.logs.some((m) => m.includes("微信") && !m.includes("com.")), "no words in the log");
  } finally {
    t.box.stop();
  }
});

test("quick + cloud: timeout, 429, 503 and empty words fall back to the local words; nothing waits past the limit", async () => {
  const replies = { timeout: hang, 429: async () => bad(429, { error: { details: { retry_after: 1 } } }), 503: async () => bad(503), empty: async () => ok({ text: "" }) };
  for (const [why, reply] of Object.entries(replies)) {
    const t = boxWith({ local: { [A]: "关掉夜览" }, cloud: reply, waitMs: 60 });
    try {
      const t0 = Date.now();
      await t.go(why, A);
      assert.ok(Date.now() - t0 < 1000, `${why}: no long wait`);
      assert.equal(t.sent(why), "关掉夜览", why);
      assert.deepEqual(t.phases(why), ["hearing", "heard:关掉夜览", "started"], why);
      assert.ok(t.logs.some((m) => m.includes(`whole sentence local — local 4 chars`) && m.includes(`cloud ${why === "timeout" ? "timeout" : why === "empty" ? "empty" : `http-${why}`}`)), `${why}: ${t.logs.join(" | ")}`);
    } finally {
      t.box.stop();
    }
  }
});

test("quick + cloud: local first, other words later — shown at once, then replaced; the app judged on the local words is judged again only when the words changed before it", async () => {
  const calls = [];
  const appOf = (text) => (text.includes("企业微信") ? "com.tencent.WeWorkMac" : text.includes("微信") ? "com.tencent.xinWeChat" : null);
  const preopen = async (text, opts) => {
    calls.push(`${opts.key} ${opts.already ?? "-"} ${text}`);
    opts.answered?.(true);
    opts.picked?.(text.includes("企业微信") ? "企业微信" : "微信");
    const app = appOf(text);
    await tick(5);
    return app && opts.still() ? app : null;
  };
  // 每句一个输入框：上一句的这一轮还开着，下一句就成了插话（不提前开）
  const run = async (mine, theirs, check) => {
    calls.length = 0;
    const t = boxWith({ local: { [A]: mine }, cloud: async () => { await tick(40); return ok({ text: theirs }); }, preopen });
    try {
      await t.go("w", A);
      assert.deepEqual(t.phases("w"), ["hearing", `heard:${mine}`, `heard:${theirs}`, "started"]);
      assert.equal(t.sent("w"), theirs);
      await check(t);
    } finally {
      t.box.stop();
    }
  };
  // 字变了（「微信」→「企业微信」）：按新的字再判断，开企业微信
  await run("打开微信给张三", "打开企业微信给张三", async (t) => {
    await until(() => calls.length === 2, "judged again");
    assert.deepEqual(calls, ["w - 打开微信给张三", "w com.tencent.xinWeChat 打开企业微信给张三"]);
    await until(() => t.logs.some((m) => m.includes("opened com.tencent.WeWorkMac right after hearing")), "the other app opened");
  });
  // 只差标点（sameWords）：用本机的字，不换、不再问（单独一个框，见下）
  calls.length = 0;
  const same = boxWith({ local: { [A]: "打开微信给张三" }, cloud: async () => { await tick(40); return ok({ text: "打开微信，给张三。" }); }, preopen });
  try {
    await same.go("w", A);
    assert.deepEqual(same.phases("w"), ["hearing", "heard:打开微信给张三", "started"]);
    assert.equal(same.sent("w"), "打开微信给张三");
    await tick(30);
    assert.deepEqual(calls, ["w - 打开微信给张三"]);
    assert.ok(same.logs.some((m) => /whole sentence local — .*, same$/.test(m)), same.logs.join(" | "));
  } finally {
    same.box.stop();
  }
  // 接着往下多听出几个字（goesOn）：先前的判断算数，不再问
  await run("打开微信", "打开微信给张三", async () => {
    await tick(30);
    assert.deepEqual(calls, ["w - 打开微信"]);
  });
  // 后面的字改了，到应用名字为止没变（keepsApp）：也不再问
  await run("打开微信给张三", "打开微信，给张三发明天开会", async () => {
    await tick(30);
    assert.deepEqual(calls, ["w - 打开微信给张三"]);
  });
});

test("quick + cloud: words far shorter (under half) or longer (over twice) than the local ones are not taken", async () => {
  for (const [theirs, why] of [["打开", "length"], ["打开备忘录新建一条写周五之前交周报再提醒我", "length"]]) {
    const t = boxWith({ local: { [A]: "打开备忘录新建" }, cloud: async () => ok({ text: theirs }) });
    try {
      await t.go("l", A);
      assert.equal(t.sent("l"), "打开备忘录新建");
      assert.ok(t.logs.some((m) => m.includes(`whole sentence local`) && m.endsWith(`, ${why}`)), t.logs.join(" | "));
    } finally {
      t.box.stop();
    }
  }
});

test("quick + cloud: the local model still downloading — the knowledge base's words still go on; with none, the download sentence", async () => {
  const prep = async () => { throw new HearPreparing("第一次用语音要先下载识别模型（0/240 MB），好了再说；现在可以先打字"); };
  const t = boxWith({ local: { [A]: prep, [B]: prep }, cloud: async (audio) => ok({ text: audio === A ? "打开备忘录" : "" }) });
  try {
    await t.go("p1", A);
    assert.equal(t.sent("p1"), "打开备忘录");
    await t.go("p2", B);
    assert.match(t.shell.statuses.find((s) => s.id === "p2" && s.phase === "failed").error, /下载识别模型/);
  } finally {
    t.box.stop();
  }
});

test("quick + cloud: switched off or not signed in — nothing posted, the local words go on as before", async () => {
  for (const env of [{ ...ENV, QIAO_QUICK_CLOUD_ASR: "0" }, { KB_BASE_URL: "https://kb.test" }]) {
    const t = boxWith({ local: { [A]: "关掉夜览" }, cloud: async () => ok({ text: "别的字" }), env });
    try {
      await t.go("o", A);
      assert.equal(t.sent("o"), "关掉夜览");
      assert.deepEqual(t.phases("o"), ["hearing", "heard:关掉夜览", "started"]);
      assert.deepEqual(t.posted, []);
      assert.ok(!t.logs.some((m) => m.includes("whole sentence")));
    } finally {
      t.box.stop();
    }
  }
});

test("quick + cloud: Esc fills the box with the local words at once — nothing posted, nothing waited for", async () => {
  const t = boxWith({ local: { [A]: "打开微信" }, cloud: async () => { await tick(200); return ok({ text: "打开企业微信" }); } });
  try {
    const t0 = Date.now();
    t.shell.push({ id: "f", audio: A, fill: true });
    await until(() => t.shell.statuses.some((s) => s.id === "f" && s.phase === "filled"), "filled");
    assert.ok(Date.now() - t0 < 150, "waited for the knowledge base");
    assert.equal(t.shell.statuses.find((s) => s.id === "f" && s.phase === "filled").text, "打开微信");
    assert.deepEqual(t.posted, []);
  } finally {
    t.box.stop();
  }
});

test("quick + cloud: the stop button while the knowledge base is still hearing — the words are not handed on", async () => {
  const t = boxWith({ local: { [A]: "打开备忘录" }, cloud: async () => { await tick(80); return ok({ text: "打开备忘录写周报" }); } });
  try {
    t.shell.push({ id: "s", audio: A });
    await until(() => t.shell.statuses.some((s) => s.id === "s" && s.phase === "heard"), "local words shown");
    t.shell.push({ id: "x", stop: true });
    await until(() => t.shell.statuses.some((s) => s.id === "s" && s.phase === "failed"), "stopped");
    assert.equal(t.shell.statuses.find((s) => s.id === "s" && s.phase === "failed").error, "停下了");
    await tick(30);
    assert.equal(t.sent("s"), undefined);
    assert.ok(!t.dsh.calls.some((c) => c.endpoint === "session/create"));
  } finally {
    t.box.stop();
  }
});

test("quick + cloud: a real-length recording (1.2345 s, not whole seconds) gets the knowledge base's words — not 「cloud error in 0 ms」 (12-21 preview)", async () => {
  const C = b64({ seconds: 1.2345, tag: 3 });
  const t = boxWith({ local: { [C]: "打开微信" }, cloud: async () => ok({ text: "打开企鹅微信" }) });
  try {
    await t.go("r", C);
    assert.equal(t.sent("r"), "打开企业微信");
    assert.ok(t.logs.some((m) => /r: whole sentence cloud — .*cloud 6 chars/.test(m)), t.logs.join(" | "));
    assert.ok(!t.logs.some((m) => /cloud error/.test(m)), t.logs.join(" | "));
  } finally {
    t.box.stop();
  }
});

test("quick + cloud: if the other hearing throws anyway, the local words go on and the log says what kind of error, without the words", async () => {
  const hearCloud = Object.assign(async () => { throw new RangeError("The value of \"delay\" is out of range. It must be an integer. Received 748.14"); }, { ready: () => true });
  const t = boxWith({ local: { [A]: "打开微信" }, cloud: null, hearCloud });
  try {
    await t.go("e", A);
    assert.equal(t.sent("e"), "打开微信");
    assert.ok(t.logs.some((m) => /e: cloud hearing threw \(RangeError: The value of "delay" is out of range/.test(m)), t.logs.join(" | "));
    assert.ok(t.logs.some((m) => /e: whole sentence local — .*cloud error in 0 ms/.test(m)), t.logs.join(" | "));
    assert.ok(!t.logs.some((m) => m.includes("微信") && !m.includes("com.")), "no words in the log");
  } finally {
    t.box.stop();
  }
});

test("quick: held down and heard as it was said (held, heldWords) — those words go on, names fixed; nothing heard again here or posted", async () => {
  const asked = [];
  const t = boxWith({ local: { [A]: async () => assert.fail("heard again locally") }, cloud: async () => assert.fail("posted"), heldWords: async (id) => (asked.push(id), "打开企鹅微信") });
  try {
    await t.go("s1", A, { held: true });
    assert.equal(t.sent("s1"), "打开企业微信");
    assert.deepEqual(t.phases("s1"), ["hearing", "heard:打开企业微信", "started"]);
    assert.deepEqual(asked, ["s1"]);
    assert.deepEqual(t.posted, []);
  } finally {
    t.box.stop();
  }
});

test("quick: a recording not heard as it was said (no held: cut here, left to the page, the line refused) — heldWords not even asked, nothing waited for", async () => {
  const t = boxWith({ local: { [A]: "关掉夜览" }, cloud: async () => ok({ text: "" }), heldWords: async () => { await tick(2000); return "不该用"; } });
  try {
    const t0 = Date.now();
    await t.go("n", A);
    assert.equal(t.sent("n"), "关掉夜览");
    assert.ok(Date.now() - t0 < 1000, "not waited");
    await t.go("c", A, { talk: true });
    assert.equal(t.sent("c"), "关掉夜览");
  } finally {
    t.box.stop();
  }
});

test("quick: heldWords null (not heard that way after all) — the old way; \"\" — nothing heard", async () => {
  const t = boxWith({ local: { [A]: "关掉夜览" }, cloud: async () => ok({ text: "" }), heldWords: async (id) => (id === "e" ? "" : null) });
  try {
    await t.go("n", A, { held: true });
    assert.equal(t.sent("n"), "关掉夜览");
    await t.go("e", A, { held: true });
    assert.match(t.shell.statuses.find((s) => s.id === "e" && s.phase === "failed").error, /没听清/);
  } finally {
    t.box.stop();
  }
});

test("quick: no local model (release builds download none) — only the knowledge base's way, waited for longer than when racing the local one", async () => {
  const t = boxWith({ local: { [A]: async () => assert.fail("no local model") }, usable: false, cloud: async () => { await tick(450); return ok({ text: "打开企鹅微信" }); } });
  try {
    await t.go("o1", A);
    assert.equal(t.sent("o1"), "打开企业微信", "waited past the 300 ms of racing");
    assert.ok(t.logs.some((m) => /o1: whole sentence cloud only — 6 chars/.test(m)), t.logs.join(" | "));
  } finally {
    t.box.stop();
  }
});

test("quick: no local model and no way at all (signed out, switched off, the account refused 401 / 403 and while that holds) — failed quietly with voiceOff", async () => {
  const cases = [
    ["signed out", { cloud: async () => assert.fail("posted"), env: { KB_BASE_URL: "https://kb.test" } }],
    ["switched off", { cloud: async () => assert.fail("posted"), env: { ...ENV, QIAO_QUICK_CLOUD_ASR: "0" } }],
    ["401", { cloud: async () => bad(401) }],
    ["403", { cloud: async () => bad(403) }],
  ];
  for (const [name, o] of cases) {
    const t = boxWith({ local: {}, usable: false, ...o });
    try {
      await t.go("v", A);
      const f = t.shell.statuses.find((s) => s.id === "v" && s.phase === "failed");
      assert.equal(f.voiceOff, true, name);
      assert.equal(f.error, "", name);
      if (name === "403") {
        await t.go("v2", A); // paused for the refusal: still no way
        assert.equal(t.shell.statuses.find((s) => s.id === "v2" && s.phase === "failed").voiceOff, true, "denied while paused");
      }
    } finally {
      t.box.stop();
    }
  }
});

test("quick: no local model, the knowledge base only failing this time (timeout, network, 5xx, 429, paused, too large, empty) — 没听清, the microphone not locked", async () => {
  const cases = [
    ["503", async () => bad(503)],
    ["429", async () => bad(429, { error: { details: { retry_after: 30 } } })],
    ["network", async () => { throw new TypeError("fetch failed"); }],
    ["empty", async () => ok({ text: "" })],
  ];
  for (const [name, cloud] of cases) {
    const t = boxWith({ local: {}, usable: false, cloud });
    try {
      await t.go("q", A);
      const f = t.shell.statuses.find((s) => s.id === "q" && s.phase === "failed");
      assert.match(f.error, /没听清/, name);
      assert.ok(!f.voiceOff, name);
      if (name === "429") {
        await t.go("q2", A); // paused for the 429
        const g = t.shell.statuses.find((s) => s.id === "q2" && s.phase === "failed");
        assert.ok(!g.voiceOff, "paused is not no way");
      }
    } finally {
      t.box.stop();
    }
  }
});

test("quick: says voice-on as it starts (signed in again: dsh starts afresh), so a box locked for no way to hear opens again", async () => {
  const t = boxWith({ local: {}, cloud: async () => ok({ text: "" }) });
  try {
    await until(() => t.shell.statuses.some((s) => s.phase === "voice-on"), "voice-on");
  } finally {
    t.box.stop();
  }
});

test("quick: today's voice used up (voiceCap, the switch in lib/realtime.js), no local model — failed with voiceOff for what is left and the notice; not sent to the knowledge base; Esc's fill too", async () => {
  const t = boxWith({ local: {}, usable: false, cloud: async () => assert.fail("posted"), voiceCap: () => ({ ms: 5 * 3600 * 1000, say: "语音识别用完，请使用键盘输入吧" }) });
  try {
    await t.go("cap", A);
    const f = t.shell.statuses.find((s) => s.id === "cap" && s.phase === "failed");
    assert.equal(f.voiceOff, true);
    assert.equal(f.voiceOffMs, 5 * 3600 * 1000);
    assert.equal(f.error, "语音识别用完，请使用键盘输入吧");
    t.shell.push({ id: "fill", audio: A, fill: true });
    await until(() => t.shell.statuses.some((s) => s.id === "fill" && s.phase === "failed"), "fill failed");
    assert.equal(t.shell.statuses.find((s) => s.id === "fill" && s.phase === "failed").voiceOff, true);
    assert.deepEqual(t.posted, []);
  } finally {
    t.box.stop();
  }
});

test("quick: today's voice used up but a local model here — heard locally only (nothing sent to the knowledge base), not locked; a plain number from voiceCap works too", async () => {
  const t = boxWith({ local: { [A]: "打开微信" }, usable: true, cloud: async () => assert.fail("posted"), voiceCap: () => 60_000 });
  try {
    await t.go("l", A);
    assert.equal(t.sent("l"), "打开微信");
    assert.deepEqual(t.posted, []);
    assert.ok(!t.shell.statuses.some((s) => s.voiceOff));
  } finally {
    t.box.stop();
  }
});

test("cloud hearing: 403 insufficient_scope (an assistant's key) — as today's count used up: not posted for an hour (denied, no way), then tried again", async () => {
  let t = 1_000_000;
  let posts = 0;
  const hear = createCloudHearing({ env: ENV, state: new Map(), clock: () => t, fetch: async () => (posts += 1, bad(403, { error: { code: "insufficient_scope", details: { needed: "user_key" } } })) });
  assert.equal((await hear(b64())).why, "http-403");
  t += 3600_000 - 1;
  assert.equal((await hear(b64())).why, "denied");
  assert.equal(posts, 1);
  t += 2;
  await hear(b64());
  assert.equal(posts, 2);
});

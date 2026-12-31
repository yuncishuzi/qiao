// dsh-qiao-desktop 决策模型的两种来源（lib/decide.js，12-21）：开发者的百炼 key 直连，否则经知识库 /v1/systemone/desktop。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/decide.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const { createDecider, devKey, isDevBuild, DM_BASE, KB_DOWN_MS, KB_EXTRA_MS, KB_UPSTREAM_S, jobsApart, noTurn, TURN_MAX, turnId, withTurn, currentTurn } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-desktop/lib/decide.js"));

const KB = "https://kb.example";
const answered = (sent, status = 200) => async (url, init) => {
  sent.push({ url, init, body: JSON.parse(init.body) });
  return { ok: status >= 200 && status < 300, status, json: async () => ({ answers: { kind: { choice: "错误", confidence: 0.9 } } }) };
};

test("decider: a developer key goes straight to the model service", async () => {
  const sent = [];
  const ask = createDecider({ key: async () => "dev", env: { KB_BASE_URL: KB, KB_API_KEY: "kb_live_x" }, fetch: answered(sent), kbState: new Map() });
  assert.equal(await ask.source(), "direct");
  const reply = await ask({ dialog: "出错了" }, { kind: { type: "choice" } });
  assert.equal(reply.answers.kind.choice, "错误");
  assert.equal(sent[0].url, `${DM_BASE}/systemone`);
  assert.equal(sent[0].init.headers.authorization, "Bearer dev");
  assert.equal(sent[0].body.purpose, undefined);
});

test("devKey: the user's own Bailian, with the address that goes with its key; off or broken counts as none", async () => {
  assert.deepEqual([isDevBuild({}), isDevBuild({ QIAO_DEV_TOOLS: "1" })], [false, true]);
  const own = { key: "sk-sp-x", base: "https://plan.example/v1" };
  assert.deepEqual(await devKey(() => ({ decide: async () => own })), own);
  assert.equal(await devKey(() => ({ decide: async () => null })), undefined);
  assert.equal(await devKey(() => undefined), undefined);
  assert.equal(await devKey(() => { throw new Error("not up yet"); }), undefined);
  const sent = [];
  const ask = createDecider({ key: () => devKey(() => ({ decide: async () => own })), env: {}, fetch: answered(sent), kbState: new Map() });
  await ask({ dialog: "出错了" }, { kind: { type: "choice" } });
  assert.equal(sent[0].url, "https://plan.example/v1/systemone");
  assert.equal(sent[0].init.headers.authorization, "Bearer sk-sp-x");
});

test("decider: no developer key → knowledge base /v1/systemone/desktop (no model, no purpose)", async () => {
  const sent = [];
  const ask = createDecider({ key: async () => undefined, env: { KB_BASE_URL: `${KB}/`, KB_API_KEY: "kb_live_x" }, fetch: answered(sent), kbState: new Map() });
  assert.equal(await ask.ready(), true);
  assert.equal(await ask.source(), "kb");
  const reply = await ask({ dialog: "出错了" }, { kind: { type: "choice" } }, undefined, { image: { data_base64: "AAAA" } });
  assert.equal(reply.answers.kind.choice, "错误");
  assert.equal(sent[0].url, `${KB}/v1/systemone/desktop`);
  assert.equal(sent[0].init.headers.authorization, "Bearer kb_live_x");
  assert.equal(sent[0].body.purpose, undefined);
  assert.equal(sent[0].body.model, undefined);
  assert.deepEqual(sent[0].body.image, { data_base64: "AAAA" });
  assert.equal(sent[0].body.timeoutMs, undefined);
  // QIAO_DESKTOP_DM=kb：有 key 也走知识库；=0 不问。
  const forced = createDecider({ key: async () => "dev", env: { KB_BASE_URL: KB, KB_API_KEY: "kb_live_x", QIAO_DESKTOP_DM: "kb" }, fetch: answered(sent), kbState: new Map() });
  assert.equal(await forced.source(), "kb");
  let fetched = 0;
  const off = createDecider({ key: async () => "dev", env: { KB_BASE_URL: KB, KB_API_KEY: "kb_live_x", QIAO_DESKTOP_DM: "0" }, fetch: async () => { fetched += 1; } });
  assert.equal(await off({}, {}), null);
  assert.equal(await off.ready(), false);
  // 没登录（没有 token）或没有地址：不 ready、不发请求。
  for (const env of [{ KB_BASE_URL: KB }, { KB_API_KEY: "kb_live_x" }, {}]) {
    const none = createDecider({ key: async () => undefined, env, fetch: async () => { fetched += 1; }, kbState: new Map() });
    assert.equal(await none.ready(), false);
    assert.equal(await none({}, {}), null);
  }
  assert.equal(fetched, 0);
});

test("decider: knowledge base 404 twice → no requests for 10 minutes, shared by every decider", async () => {
  const sent = [];
  let t = 1_000_000;
  const kbState = new Map();
  const logs = [];
  const env = { KB_BASE_URL: KB, KB_API_KEY: "kb_live_secret" };
  const a = createDecider({ key: async () => undefined, env, fetch: answered(sent, 404), clock: () => t, kbState, log: (m) => logs.push(m) });
  const b = createDecider({ key: async () => undefined, env, fetch: answered(sent, 404), clock: () => t, kbState });
  assert.equal(await a({}, {}), null);
  assert.equal(await a.ready(), true); // 一次 404 还不算
  assert.equal(await a({}, {}), null);
  assert.equal(sent.length, 2);
  assert.equal(await a.ready(), false);
  assert.equal(await b.ready(), false);
  assert.equal(await a({}, {}), null);
  assert.equal(await b({}, {}), null);
  assert.equal(sent.length, 2);
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /kb_live_secret/);
  t += KB_DOWN_MS - 1;
  assert.equal(await a({}, {}), null);
  assert.equal(sent.length, 2);
  t += 2;
  assert.equal(await a.ready(), true);
  await a({}, {});
  assert.equal(sent.length, 3);
  // 中间回了别的（不是 404）就重新数。
  const s2 = [];
  const st2 = new Map();
  let status = 404;
  const c = createDecider({ key: async () => undefined, env, fetch: async (url, init) => answered(s2, status)(url, init), clock: () => t, kbState: st2 });
  await c({}, {});
  status = 200;
  await c({}, {});
  status = 404;
  await c({}, {});
  assert.equal(await c.ready(), true);
});

test("decider: timeouts and errors are null on both paths; the knowledge base waits longer", async () => {
  const hang = (url, init) => new Promise((_, rej) => {
    if (init.signal.aborted) rej(init.signal.reason);
    else init.signal.addEventListener("abort", () => rej(init.signal.reason));
  });
  const env = { KB_BASE_URL: KB, KB_API_KEY: "kb_live_x" };
  for (const key of [async () => "dev", async () => undefined]) {
    const slow = createDecider({ key, env, timeoutMs: 20, fetch: hang, kbState: new Map() });
    assert.equal(await slow({}, {}), null);
    const broken = createDecider({ key, env, fetch: async () => { throw new TypeError("fetch failed"); }, kbState: new Map() });
    assert.equal(await broken({}, {}), null);
    const bad = createDecider({ key, env, fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }), kbState: new Map() });
    assert.equal(await bad({}, {}), null);
    const junk = createDecider({ key, env, fetch: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError("x"); } }), kbState: new Map() });
    assert.equal(await junk({}, {}), null);
  }
  // 等多久：直连按给的，知识库多 KB_EXTRA_MS（量真的计时器，给的 30 毫秒）。
  const waited = async (key) => {
    const ask = createDecider({ key, env, timeoutMs: 30, fetch: hang, kbState: new Map() });
    const t0 = performance.now();
    await ask({}, {});
    return performance.now() - t0;
  };
  assert.ok((await waited(async () => "dev")) < KB_EXTRA_MS - 100);
  assert.ok((await waited(async () => undefined)) >= KB_EXTRA_MS);
  // 调用方自己停了：照旧抛出去（不当成「拿不准」）。
  const stop = new AbortController();
  const ask = createDecider({ key: async () => undefined, env, fetch: hang, kbState: new Map() });
  const p = ask({}, {}, stop.signal);
  stop.abort(new Error("stopped"));
  await assert.rejects(p);
});

test("decider: the account's token is read on every call (a new account's token is used next time)", async () => {
  const sent = [];
  const env = { KB_BASE_URL: KB, KB_API_KEY: "kb_live_old" };
  const ask = createDecider({ key: async () => undefined, env, fetch: answered(sent), kbState: new Map() });
  await ask({}, {});
  env.KB_API_KEY = "kb_live_new";
  env.KB_BASE_URL = "https://kb2.example";
  await ask({}, {});
  assert.equal(sent[0].init.headers.authorization, "Bearer kb_live_old");
  assert.equal(sent[1].init.headers.authorization, "Bearer kb_live_new");
  assert.equal(sent[1].url, "https://kb2.example/v1/systemone/desktop");
  // 签出（token 没了）：不再问。
  delete env.KB_API_KEY;
  assert.equal(await ask({}, {}), null);
  assert.equal(sent.length, 2);
});

test("decider: a developer key that shows up later is picked up within a minute", async () => {
  const sent = [];
  let t = 0;
  let k;
  const ask = createDecider({ key: async () => k, env: { KB_BASE_URL: KB, KB_API_KEY: "kb_live_x" }, fetch: answered(sent), clock: () => t, kbState: new Map() });
  assert.equal(await ask.source(), "kb");
  k = "dev";
  assert.equal(await ask.source(), "kb");
  t += 60_001;
  assert.equal(await ask.source(), "direct");
});

const { dmShotImage, KB_IMAGE_MAX, KB_RETRY_S, KB_DENIED_MS } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-desktop/lib/decide.js"));
const replying = (sent, status, body) => async (url, init) => {
  sent.push({ url, init, body: JSON.parse(init.body) });
  return { ok: status >= 200 && status < 300, status, json: async () => (body === undefined ? { answers: { kind: { choice: "错误" } } } : body) };
};

test("decider: 429 — only today's count used up (desktop_decide_per_day) pauses every decider for retry_after (an hour at most); any other 429 skips just that call", async () => {
  let t = 5_000_000;
  const kbState = new Map();
  const logs = [];
  const sent = [];
  const env = { KB_BASE_URL: KB, KB_API_KEY: "kb_live_secret" };
  let status = 429;
  let body = { error: { code: "rate_limited", details: { dimension: "desktop_decide_per_turn", retry_after: 600 } } };
  const fetch = async (url, init) => replying(sent, status, body)(url, init);
  const a = createDecider({ key: async () => undefined, env, fetch, clock: () => t, kbState, log: (m) => logs.push(m) });
  const b = createDecider({ key: async () => undefined, env, fetch, clock: () => t, kbState });
  // one sentence's own 429: that call has no answer; the next sentence is asked at once
  assert.equal(await withTurn("A", () => a({ text: "窗口里的字" }, {})), null);
  assert.equal(await a.ready(), true);
  status = 200;
  body = undefined;
  assert.equal((await withTurn("B", () => b({}, {}))).answers.kind.choice, "错误");
  assert.equal(sent.length, 2);
  // a 429 with no dimension: the same
  status = 429;
  body = {};
  assert.equal(await a({}, {}), null);
  assert.equal(await a.ready(), true);
  assert.deepEqual(logs, ["decision model: knowledge base 429, this call skipped", "decision model: knowledge base 429, this call skipped"]);
  // today used up: every decider stops for retry_after
  body = { error: { code: "rate_limited", details: { dimension: "desktop_decide_per_day", retry_after: 12 } } };
  await a({}, {});
  assert.equal(logs.at(-1), "decision model: knowledge base 429 (today used up), paused 12 s");
  assert.equal(await b.ready(), false);
  const n = sent.length;
  assert.equal(await b({}, {}), null);
  assert.equal(sent.length, n);
  t += 12_000 + 1;
  assert.equal(await a.ready(), true);
  assert.ok(logs.every((m) => !/kb_live_secret|窗口里的字/.test(m)));
});

test("decider: the knowledge base's 502 / 503 / 504 (upstream down) — no calls for 30 s, each answered null at once; then asked again", async () => {
  for (const code of [502, 503, 504]) {
    let t = 7_000_000;
    const sent = [];
    const logs = [];
    let status = code;
    const fetch = async (url, init) => replying(sent, status, status === 200 ? undefined : {})(url, init);
    const a = createDecider({ key: async () => undefined, env: { KB_BASE_URL: KB, KB_API_KEY: "k" }, fetch, clock: () => t, kbState: new Map(), log: (m) => logs.push(m) });
    assert.equal(await a({}, {}), null);
    assert.deepEqual(logs, [`decision model: knowledge base ${code}, paused ${KB_UPSTREAM_S} s`]);
    t += KB_UPSTREAM_S * 1000 - 1;
    assert.equal(await a({}, {}), null);
    assert.equal(sent.length, 1, "not sent while backing off");
    t += 2;
    status = 200;
    assert.equal((await a({}, {})).answers.kind.choice, "错误");
    assert.equal(sent.length, 2);
  }
});

test("decider: 401 / 403 → treated as unavailable for 5 minutes, one log line each", async () => {
  for (const status of [401, 403]) {
    let t = 0;
    const sent = [];
    const logs = [];
    const ask = createDecider({ key: async () => undefined, env: { KB_BASE_URL: KB, KB_API_KEY: "kb_live_secret" }, fetch: replying(sent, status, {}), clock: () => t, kbState: new Map(), log: (m) => logs.push(m) });
    assert.equal(await ask({}, {}), null);
    assert.equal(await ask({}, {}), null);
    assert.equal(sent.length, 1);
    assert.deepEqual(logs, [`decision model: knowledge base ${status}, paused ${KB_DENIED_MS / 60_000} min`]);
    t += KB_DENIED_MS + 1;
    assert.equal(await ask.ready(), true);
  }
});

test("decider: 413 → one log line with the image size only; imageCap is the cap on the knowledge base path, null direct", async () => {
  const sent = [];
  const logs = [];
  const env = { KB_BASE_URL: KB, KB_API_KEY: "kb_live_secret" };
  const ask = createDecider({ key: async () => undefined, env, fetch: replying(sent, 413, {}), kbState: new Map(), log: (m) => logs.push(m) });
  const pic = "Q".repeat(200 * 1024);
  assert.equal(await ask({ text: "窗口里的字" }, {}, undefined, { image: { data_base64: pic } }), null);
  assert.deepEqual(logs, ["decision model: knowledge base 413, image 200 KiB (base64)"]);
  assert.equal(await ask.ready(), true); // 413 不停
  const kb = createDecider({ key: async () => undefined, env, fetch: answered(sent), kbState: new Map() });
  assert.equal(await kb.imageCap(), KB_IMAGE_MAX);
  await kb({}, {}, undefined, { image: { data_base64: pic } });
  assert.equal(sent.at(-1).body.image.data_base64.length, pic.length);
  const direct = createDecider({ key: async () => "dev", env, fetch: answered(sent), kbState: new Map() });
  assert.equal(await direct.imageCap(), null);
});

test("dmShotImage with a cap: quality 80 → 70 → 60, then smaller, then no image; the smaller of the two when the JPEG is not worth it", async () => {
  const cap = 1000;
  // 假的 shrink：出来的字节数 = 像素数 × 质量 / 某个数，按 base64 长度和 cap 比。
  const calls = [];
  const fake = (per) => async (_bytes, { width, height, quality = 80 }) => {
    calls.push({ width, height, quality });
    return { bytes: Buffer.alloc(Math.ceil((width * height * quality) / per)), width, height };
  };
  const b64len = (n) => Math.ceil(n / 3) * 4;
  const big = { width: 2000, height: 1000, points: { width: 1000, height: 500 } }; // 要缩到 1280×640
  // 80 超、70 正好装下。
  const per70 = Math.ceil((1280 * 640 * 70) / 740);
  let out = await dmShotImage(Buffer.from("webp"), { ...big, cap }, fake(per70));
  assert.equal(out.width, 1280);
  assert.ok(out.data.length <= cap);
  assert.deepEqual(calls.map((c) => c.quality), [80, 70]);
  // 60 才装下。
  calls.length = 0;
  const per60 = Math.ceil((1280 * 640 * 60) / 740);
  out = await dmShotImage(Buffer.from("webp"), { ...big, cap }, fake(per60));
  assert.deepEqual(calls.map((c) => c.quality), [80, 70, 60]);
  assert.ok(out.data.length <= cap);
  // 60 还超：按比例缩小，宽高跟着变（选项里的位置按发出去的那张算）。
  calls.length = 0;
  const per = Math.ceil((1280 * 640 * 60) / 3000);
  out = await dmShotImage(Buffer.from("webp"), { ...big, cap }, fake(per));
  assert.ok(out.data.length <= cap);
  assert.ok(out.width < 1280 && out.height < 640);
  assert.ok(Math.abs(out.width / out.height - 2) < 0.02);
  assert.equal(calls.at(-1).quality, 60);
  // 怎么都超（shrink 总是回很大的）：null，不带图。
  const stubborn = async (_bytes, { width, height }) => ({ bytes: Buffer.alloc(cap * 2), width, height });
  assert.equal(await dmShotImage(Buffer.from("webp"), { ...big, cap }, stubborn), null);
  // 没有 shrink、shrink 失败：原图装得下就发原图，装不下 null。
  const small = Buffer.alloc(300, 7);
  assert.deepEqual(await dmShotImage(small, { ...big, cap }, undefined), { data: small.toString("base64"), width: 2000, height: 1000 });
  assert.deepEqual(await dmShotImage(small, { ...big, cap }, async () => null), { data: small.toString("base64"), width: 2000, height: 1000 });
  assert.equal(await dmShotImage(Buffer.alloc(cap), { ...big, cap }, undefined), null);
  assert.equal(await dmShotImage(Buffer.alloc(cap), { ...big, cap }, async () => null), null);
  // 不用缩、转了没小三分之一：直连照旧发原图；带 cap 发两张里小的。
  const webp = Buffer.alloc(300, 7);
  const to = (n) => async (_bytes, size) => ({ bytes: Buffer.alloc(n), width: size.width, height: size.height });
  const flat = { width: 1271, height: 950 };
  assert.deepEqual(await dmShotImage(webp, flat, to(250)), { data: webp.toString("base64"), width: 1271, height: 950 });
  assert.equal((await dmShotImage(webp, { ...flat, cap }, to(250))).data.length, b64len(250));
  assert.equal((await dmShotImage(webp, { ...flat, cap }, to(350))).data.length, b64len(300));
  // 直连（没有 cap）：多大都发，不降质量。
  calls.length = 0;
  out = await dmShotImage(Buffer.from("webp"), big, fake(10_000));
  assert.ok(out.data.length > cap);
  assert.deepEqual(calls.map((c) => c.quality), [80]);
});

test("decider: on the knowledge base path an image over the cap is not sent at all (null, one size-only log line); direct still sends it", async () => {
  const sent = [];
  const logs = [];
  const env = { KB_BASE_URL: KB, KB_API_KEY: "kb_live_secret" };
  const huge = "Q".repeat(KB_IMAGE_MAX + 1);
  const kb = createDecider({ key: async () => undefined, env, fetch: answered(sent), kbState: new Map(), log: (m) => logs.push(m) });
  assert.equal(await kb({ text: "窗口里的字" }, {}, undefined, { image: { data_base64: huge } }), null);
  assert.equal(sent.length, 0);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /image too large/);
  assert.match(logs[0], /2560 KiB/);
  assert.doesNotMatch(logs[0], /kb_live_secret|窗口里的字|QQQQ/);
  assert.equal(await kb.ready(), true); // 不停：下一次图小了照问
  // 不带图的（按意思找没缩下来，调用的地方不传 image）照问。
  assert.ok(await kb({}, {}));
  assert.equal(sent.length, 1);
  const direct = createDecider({ key: async () => "dev", env, fetch: answered(sent), kbState: new Map() });
  assert.ok(await direct({}, {}, undefined, { image: { data_base64: huge } }));
  assert.equal(sent.at(-1).body.image.data_base64.length, huge.length);
});

test("dmShotImage with a cap: a first JPEG far over the cap (> 1.4×) skips quality 70 / 60 and is scaled by area at once", async () => {
  const cap = 1000;
  const calls = [];
  const fake = async (_bytes, { width, height, quality = 80 }) => {
    calls.push(quality);
    return { bytes: Buffer.alloc(Math.ceil((width * height * quality) / 16384)), width, height };
  };
  const out = await dmShotImage(Buffer.from("webp"), { width: 2000, height: 1000, points: { width: 1000, height: 500 }, cap }, fake);
  assert.ok(out.data.length <= cap);
  assert.deepEqual(calls, [80, 60]);
});

test("decider: free plan's calls for the day used up (429 desktop_decide_per_day) — no answer (the caller goes on without it), not asked again for an hour at most, then tried again", async () => {
  let t = 9_000_000;
  const kbState = new Map();
  const sent = [];
  const env = { KB_BASE_URL: KB, KB_API_KEY: "kb_live_secret" };
  const body = { error: { code: "rate_limited", details: { dimension: "desktop_decide_per_day", retry_after: 15 * 3600 } } };
  const fetch = async (url, init) => replying(sent, 429, body)(url, init);
  const a = createDecider({ key: async () => undefined, env, fetch, clock: () => t, kbState });
  const b = createDecider({ key: async () => undefined, env, fetch, clock: () => t, kbState });
  assert.equal(await a({ text: "x" }, {}), null);
  t += 30 * 60 * 1000;
  assert.equal(await b({}, {}), null);
  assert.equal(sent.length, 1, "not asked again within the hour, by any caller");
  t += 30 * 60 * 1000 + 1;
  assert.equal(await a.ready(), true, "an hour on: tried again (topped up today: back within the hour)");
});

test("decider: 403 insufficient_scope (an assistant's key on the free plan) — as today's count used up: an hour, then asked again", async () => {
  let t = 9_000_000;
  const kbState = new Map();
  const sent = [];
  const env = { KB_BASE_URL: KB, KB_API_KEY: "kb_agent" };
  const fetch = async (url, init) => replying(sent, 403, { error: { code: "insufficient_scope", details: { needed: "user_key" } } })(url, init);
  const a = createDecider({ key: async () => undefined, env, fetch, clock: () => t, kbState });
  assert.equal(await a({ text: "x" }, {}), null);
  t += 3600_000 - 1;
  assert.equal(await a.ready(), false);
  assert.equal(sent.length, 1);
  t += 2;
  assert.equal(await a.ready(), true);
});

test("decider: inside withTurn every call to the knowledge base carries that sentence's turn (also from timers and promises it starts); outside none; never on the direct path", async () => {
  const sent = [];
  const ask = createDecider({ key: async () => undefined, env: { KB_BASE_URL: KB, KB_API_KEY: "kb_live_x" }, fetch: answered(sent), kbState: new Map() });
  await withTurn("q17-3", async () => {
    await ask({}, { add_on: { type: "yes_no" } });
    await new Promise((r) => setTimeout(r, 5));
    await Promise.resolve().then(() => ask({}, { kind: { type: "choice" } }));
    await new Promise((r) => setTimeout(() => r(ask({}, { follow: { type: "yes_no" } })), 1));
  });
  await ask({}, { kind: { type: "choice" } });
  assert.deepEqual(sent.map((s) => s.body.turn), ["q17-3", "q17-3", "q17-3", undefined]);
  // two sentences side by side keep their own
  sent.length = 0;
  await Promise.all([withTurn("a", () => ask({}, {})), withTurn("b", () => ask({}, {}))]);
  assert.deepEqual(sent.map((s) => s.body.turn).sort(), ["a", "b"]);
  // no id: as outside
  sent.length = 0;
  await withTurn("", () => ask({}, {}));
  assert.equal(sent[0].body.turn, undefined);
  assert.equal(currentTurn(), "");
  // direct (developer key): the model service is not sent it
  const direct = [];
  const dev = createDecider({ key: async () => "dev", env: {}, fetch: answered(direct), kbState: new Map() });
  await withTurn("q1", () => dev({}, {}));
  assert.equal(direct[0].body.turn, undefined);
});

test("turnId: [A-Za-z0-9_-] up to 64 kept as is; anything else hashed into that shape, the same id for the same input", () => {
  assert.equal(turnId("q17-3_a"), "q17-3_a");
  assert.equal(turnId("x".repeat(TURN_MAX)), "x".repeat(TURN_MAX));
  for (const raw of ["x".repeat(TURN_MAX + 1), "sess:42-3", "会话-1", "a b"]) {
    const id = turnId(raw);
    assert.match(id, /^[A-Za-z0-9_-]{1,64}$/);
    assert.equal(turnId(raw), id);
    assert.notEqual(id, raw);
  }
  assert.notEqual(turnId("sess:1"), turnId("sess:2"));
  assert.equal(turnId(""), "");
  assert.equal(turnId(undefined), "");
});

test("background work leaves the sentence: a job started inside a sentence (jobsApart) runs, and asks later, with no turn; noTurn too; the jobs' other methods work as before", async () => {
  const sent = [];
  const ask = createDecider({ key: async () => undefined, env: { KB_BASE_URL: KB, KB_API_KEY: "k" }, fetch: answered(sent), kbState: new Map() });
  class Jobs {
    #runs = [];
    start(spec) { this.#runs.push(spec.run); setTimeout(() => spec.run({ id: 1 }), 5); return "j1"; }
    count() { return this.#runs.length; }
  }
  const jobs = jobsApart(new Jobs());
  let later = null;
  let done;
  const finished = new Promise((r) => { done = r; });
  await withTurn("q-sentence-1", async () => {
    await ask({}, {});
    assert.equal(jobs.start({ run: () => { setTimeout(async () => { later = currentTurn(); await ask({}, {}); done(); }, 20); } }), "j1");
    await noTurn(() => ask({}, {}));
  });
  await finished;
  assert.equal(later, "");
  assert.deepEqual(sent.map((s) => s.body.turn), ["q-sentence-1", undefined, undefined]);
  assert.equal(jobs.count(), 1, "private fields still reached");
  assert.equal(jobsApart(undefined), undefined);
});

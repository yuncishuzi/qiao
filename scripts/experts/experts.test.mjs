// dsh-qiao-experts (Agent spec 2026-11-25 §B): packs, routing, the session's choice, prompt, counts, chip.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/experts/experts.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-experts");
const { BODY_MAX_BYTES, loadCatalog, parseExpert, routeExpert } = await import(join(PLUGIN, "lib/experts.js"));
const { countsOf, createCounts, localDay } = await import(join(PLUGIN, "lib/counts.js"));
const { BACKOFF_MS, NONE_KEY, createLayaRoute, readRoute, routeRequest } = await import(join(PLUGIN, "lib/route.js"));
const { EXPERTS_DIR, RECORD, SECTION, applyExpert, createChoices, createExperts } = await import(join(PLUGIN, "index.js"));
const { AGENT_PERSONA, PERSONA_SECTION, RULES_SECTION, STOCK_PERSONA } = await import(join(ROOT, "internal/app/plugins/dsh-qiao-brand/index.js"));

const catalog = loadCatalog(EXPERTS_DIR, (message) => { throw new Error(message); });

test("the four first experts load, each under 4 KB with identity, steps and a weighted check", () => {
  assert.deepEqual(catalog.map((expert) => expert.id).sort(), ["data-analysis", "ppt", "research", "work-report"]);
  for (const expert of catalog) {
    const raw = readFileSync(join(EXPERTS_DIR, expert.id, "EXPERT.md"), "utf8").replace(/^---[\s\S]*?---\n/, "").trim();
    assert.ok(Buffer.byteLength(raw) <= BODY_MAX_BYTES, `${expert.id}: ${Buffer.byteLength(raw)} bytes`);
    assert.ok(expert.identity.length > 20);
    assert.match(expert.body, /## 流程/);
    assert.match(expert.body, /## 交付前自查/);
    assert.match(expert.body, /加权总分 ≥ 75 且没有一项低于 60/);
    const weights = [...expert.body.matchAll(/\| (\d+)% \|/g)].reduce((sum, m) => sum + Number(m[1]), 0);
    assert.equal(weights, 100, `${expert.id} weights add up to ${weights}`);
    assert.deepEqual(expert.presets.sort(), ["ptc", "standard"]);
    assert.doesNotMatch(expert.body, /## 身份/, "the identity goes into the persona line");
  }
});

test("a pack needs its fields, a short body and an identity", () => {
  const ok = "---\nid: x-y\nname: X\ndescription: d\nkeywords: [a, b]\npriority: 5\nmodes: [standard]\n---\n\n## 身份\n\n你是 X。\n\n## 流程\n\n1. 做。\n";
  const parsed = parseExpert(ok, "/tmp/x-y");
  assert.deepEqual([parsed.keywords, parsed.priority, parsed.presets], [["a", "b"], 5, ["standard"]]);
  assert.throws(() => parseExpert(ok.replace("id: x-y\n", ""), "/tmp"), /needs id/);
  assert.throws(() => parseExpert(ok.replace("## 身份\n\n你是 X。\n\n", ""), "/tmp"), /身份/);
  assert.throws(() => parseExpert(`${ok}${"长".repeat(1400)}`, "/tmp"), /bytes/);
});

test("the first message routes by keywords and priority, or to none", () => {
  const route = (text, preset = "standard") => routeExpert(text, catalog, preset)?.expert.id ?? null;
  assert.equal(route("帮我写一份本周工作周报"), "work-report");
  assert.equal(route("分析一下 sales.csv，哪个区域增长最快"), "data-analysis");
  assert.equal(route("查一下 2025 年新能源车销量，要带出处"), "research");
  assert.equal(route("把年终总结做成 PPT"), "ppt", "both hit: PPT has the higher priority");
  assert.equal(route("帮我做个 Slides"), "ppt", "English keywords ignore case");
  assert.equal(route("你好"), null);
  assert.equal(route("app 里的测试跑不过，帮我修好"), null);
  assert.equal(route("Excellent, now fix the login bug"), null, "English keywords match whole words only");
  assert.equal(route("apptest 跑不过"), null);
  assert.equal(route("做个PPT吧"), "ppt");
  assert.equal(route("看看 sales.xlsx 里的数据"), "data-analysis");
  assert.equal(route("用 Excel 2019 打开的表"), null, "Excel alone is not analysis");
  assert.equal(route("这个 Excel 打不开，提示文件损坏"), null);
  assert.equal(route("把这个函数里的报表导出改成异步的"), null, "报表 alone is not analysis");
  assert.equal(route("用这份 Excel 统计一下各部门人数"), "data-analysis", "a+b: both parts, not next to each other");
  assert.equal(route("下周一要给老板交上周的进展，帮我整理一下"), "work-report");
  assert.equal(route("给老板发个消息说我请假"), null, "给老板 alone is not a report");
  assert.equal(route("周五给客户讲方案，做几页投屏用的"), "ppt");
  assert.equal(route("帮我写一份周报", "cordis"), null, "not in Creator mode");
});

function fakeSession(id, events = []) {
  return { id, header: {}, events, snapshotEvents() { return this.events; } };
}
const fakeRecords = {
  appendPluginRecord(session, type, data) { session.events.push({ type, data, ignorable: true, seq: session.events.length }); },
  pluginRecordOf(event) { return event.ignorable ? { type: event.type, data: event.data } : undefined; },
};

test("the laya request: one choice question over the experts plus none, purpose expert, no session id", () => {
  const body = routeRequest("  帮我写周报  ", catalog);
  assert.deepEqual(Object.keys(body).sort(), ["purpose", "questions", "state"]);
  assert.equal(body.purpose, "expert");
  assert.equal(body.state, "帮我写周报");
  const question = body.questions.expert;
  assert.equal(question.type, "choice");
  assert.deepEqual(Object.keys(question.criteria).sort(), [...catalog.map((e) => e.id), NONE_KEY].sort());
  assert.equal(question.criteria.ppt, catalog.find((e) => e.id === "ppt").description);
  for (const expert of catalog) assert.match(expert.description, /^适用：.+排除：/, `${expert.id} describes what it is for`);
  assert.equal(routeRequest("x", catalog, { model: "routing" }).model, "routing");
  assert.equal(Array.from(routeRequest("字".repeat(5000), catalog).state).length, 1000);
});

test("reading laya's answer: probabilities by key, normalized; choice + confidence as a fallback", () => {
  const keys = ["ppt", "research", NONE_KEY];
  assert.deepEqual(readRoute({ answers: { expert: { probabilities: { PPT: 2, research: 1, none: 1, other: 9 } } } }, keys), { key: "ppt", probability: 0.5, probabilities: { ppt: 0.5, research: 0.25, none: 0.25 } });
  assert.equal(readRoute({ answers: { expert: { choice: "research", confidence: 0.8 } } }, keys).key, "research");
  assert.equal(readRoute({ answers: { expert: { choice: "research", confidence: 0.8 } } }, keys).probability, 0.8);
  assert.equal(readRoute({ answers: {} }, keys), null);
  assert.equal(readRoute({ answers: { expert: { probabilities: { x: 1 } } } }, keys), null);
});

function layaReply(probabilities, init = {}) {
  return { ok: true, status: 200, headers: new Map(Object.entries(init.headers ?? {})), json: async () => ({ answers: { expert: { probabilities } } }) };
}

test("the laya route: answers, a capped wait, low confidence and failures give no answer; a failure backs off", async () => {
  let clock = 0;
  const calls = [];
  let reply = () => layaReply({ ppt: 0.9, none: 0.1 });
  const laya = createLayaRoute({ baseUrl: "https://kb.example/", apiKey: "kb_live_x", timeoutMs: 50, now: () => clock, fetchImpl: async (url, init) => {
    calls.push({ url, init });
    return reply(init);
  } });
  const ok = await laya.ask("做个PPT", catalog);
  assert.equal(calls[0].url, "https://kb.example/v1/systemone");
  assert.equal(calls[0].init.headers.authorization, "Bearer kb_live_x");
  assert.equal(JSON.parse(calls[0].init.body).purpose, "expert");
  assert.deepEqual([ok.result.expert, ok.result.probability, ok.recorded], ["ppt", 0.9, false]);
  reply = () => layaReply({ none: 0.8, ppt: 0.2 });
  assert.equal((await laya.ask("你好", catalog)).result.expert, null, "laya says no expert");
  reply = () => layaReply({ ppt: 0.4, research: 0.35, none: 0.25 });
  const unsure = await laya.ask("x", catalog);
  assert.deepEqual([unsure.result, unsure.reason, unsure.guess.expert], [null, "unsure", "ppt"]);
  reply = () => layaReply({ ppt: 1 }, { headers: { "x-kb-decision-id": "rtd_1" } });
  assert.equal((await laya.ask("x", catalog)).recorded, true, "an old server recorded it");
  reply = (init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  const slow = await laya.ask("x", catalog);
  assert.deepEqual([slow.result, slow.reason], [null, "timeout"]);
  assert.ok(slow.latencyMs < 1000);
  reply = () => layaReply({ ppt: 1 });
  assert.deepEqual([(await laya.ask("x", catalog)).reason, laya.usable()], ["backoff", false]);
  const before = calls.length;
  clock += BACKOFF_MS;
  assert.equal(laya.usable(), true);
  assert.equal((await laya.ask("x", catalog)).result.expert, "ppt");
  assert.equal(calls.length, before + 1);
  reply = () => ({ ok: false, status: 404, headers: new Map(), json: async () => ({}) });
  assert.equal((await laya.ask("x", catalog)).reason, "error");
  assert.equal((await createLayaRoute({ baseUrl: "", apiKey: "" }).ask("x", catalog)).reason, "offline");
  // Rate-limited (429) or a body that isn't JSON: an error, and the back-off starts.
  for (const failing of [
    () => ({ ok: false, status: 429, headers: new Map(), json: async () => ({}) }),
    () => ({ ok: true, status: 200, headers: new Map(), json: async () => { throw new SyntaxError("Unexpected token"); } }),
  ]) {
    clock += BACKOFF_MS;
    reply = failing;
    assert.equal((await laya.ask("x", catalog)).reason, "error");
    assert.equal(laya.usable(), false);
    const calls429 = calls.length;
    assert.equal((await laya.ask("x", catalog)).reason, "backoff");
    assert.equal(calls.length, calls429, "no call while backing off");
  }
});

test("laya timing out, erroring or rate-limited: the first turn still gets the keywords within the cap, and later sessions skip laya", async () => {
  let status = 0;
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls++;
    if (status === 0) return new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    return { ok: false, status, headers: new Map(), json: async () => ({}) };
  };
  for (const kind of [0, 429, 500]) {
    status = kind;
    calls = 0;
    const laya = createLayaRoute({ baseUrl: "https://kb.example", apiKey: "k", timeoutMs: 200, fetchImpl });
    const experts = createExperts({ catalog, choices: createChoices({ records: fakeRecords }), laya, presetOf: () => "standard" });
    const first = fakeSession(`t${kind}`);
    const start = performance.now();
    experts.onFirstMessage(first, "帮我写周报");
    await experts.ready(first);
    assert.ok(performance.now() - start < 1000, `${kind}: within the cap`);
    assert.equal(experts.current(first)?.id, "work-report", `${kind}: keywords`);
    const next = fakeSession(`n${kind}`);
    experts.onFirstMessage(next, "做个PPT");
    await experts.ready(next);
    assert.equal(experts.current(next)?.id, "ppt");
    assert.equal(calls, 1, `${kind}: the next session doesn't ask laya while backing off`);
  }
});

test("the first message: laya's pick wins (also its no), keywords only when laya has no answer; the prompt waits", async () => {
  let answer;
  let release;
  const asked = [];
  const laya = { usable: () => true, ask: async (text, pool) => { asked.push({ text, pool: pool.map((e) => e.id) }); await new Promise((resolve) => { release = resolve; }); return answer; } };
  const experts = createExperts({ catalog, choices: createChoices({ records: fakeRecords }), laya, presetOf: () => "standard" });
  const run = async (id, text, reply) => {
    answer = reply;
    const session = fakeSession(id);
    const done = experts.onFirstMessage(session, text);
    let ready = false;
    const waiting = experts.ready(session).then(() => { ready = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ready, false, "the first step waits for the pick");
    release();
    await done;
    await waiting;
    return { id: experts.current(session)?.id ?? null, choice: experts.view(session) && createChoices({ records: fakeRecords }).get(session) };
  };
  const byLaya = await run("l1", "下周一要给老板交上周的进展", { result: { expert: "work-report", probability: 0.8 } });
  assert.equal(byLaya.id, "work-report");
  assert.deepEqual([byLaya.choice.source, byLaya.choice.probability], ["laya", 0.8]);
  const no = await run("l2", "Excellent, now fix the 周报 export bug", { result: { expert: null, probability: 0.9 } });
  assert.deepEqual([no.id, no.choice.source], [null, null], "laya's no beats a keyword hit");
  const fallback = await run("l3", "帮我写周报", { result: null, reason: "timeout" });
  assert.deepEqual([fallback.id, fallback.choice.source, fallback.choice.keyword, fallback.choice.laya], ["work-report", "keyword", "周报", "timeout"]);
  const nothing = await run("l4", "你好", { result: null, reason: "unsure" });
  assert.deepEqual([nothing.id, nothing.choice.source], [null, null]);
  assert.deepEqual(asked[0].pool.sort(), catalog.map((e) => e.id).sort());
  assert.equal(asked.length, 4);
  // A failing laya call still falls back.
  const broken = createExperts({ catalog, choices: createChoices({ records: fakeRecords }), laya: { usable: () => true, ask: async () => { throw new Error("boom"); } }, presetOf: () => "standard" });
  const s = fakeSession("b1");
  await broken.onFirstMessage(s, "做个PPT");
  assert.equal(broken.current(s).id, "ppt");
  // A first message with no text (only a picture or a file): nothing for laya to judge, so no call and no wait.
  const before = asked.length;
  const counted = [];
  const quiet = createExperts({ catalog, choices: createChoices({ records: fakeRecords }), counts: { add: (change) => counted.push(change) }, laya, presetOf: () => "standard" });
  const picture = fakeSession("p1");
  await quiet.onFirstMessage(picture, "  ");
  assert.equal(asked.length, before, "laya is not asked about an empty message");
  assert.equal(quiet.current(picture), undefined);
  assert.deepEqual(counted, [{ how: "first", to: null, source: null, fallback: false }], "not a laya failure");
  // The record can't be written (the session was closed while laya was asked): no expert, and the first
  // step's prompt still assembles (ready() never rejects).
  const closed = createExperts({ catalog, choices: createChoices({ records: { ...fakeRecords, appendPluginRecord() { throw new Error("session cannot append outside a SessionStore"); } } }), laya, presetOf: () => "standard" });
  answer = { result: { expert: "ppt", probability: 0.9 } };
  const gone = fakeSession("c1");
  const failing = closed.onFirstMessage(gone, "做个PPT");
  const readyAfter = closed.ready(gone);
  await new Promise((resolve) => setImmediate(resolve));
  release();
  await assert.rejects(failing, /SessionStore/);
  await readyAfter;
  await closed.ready(gone);
  assert.equal(closed.current(gone), undefined);
});

test("laya off (the default): keywords on the spot, the first step doesn't wait, no fallback counted", async () => {
  const counted = [];
  const experts = createExperts({ catalog, choices: createChoices({ records: fakeRecords }), counts: { add: (change) => counted.push(change) }, presetOf: () => "standard" });
  const a = fakeSession("off1");
  experts.onFirstMessage(a, "帮我写周报");
  assert.equal(experts.current(a)?.id, "work-report", "picked before onFirstMessage returns");
  assert.deepEqual(a.events.at(-1).data.source, "keyword");
  assert.equal("laya" in a.events.at(-1).data, false);
  const b = fakeSession("off2");
  experts.onFirstMessage(b, "你好");
  assert.equal(experts.current(b), undefined);
  assert.deepEqual(counted.map((change) => [change.to, change.source, change.fallback]), [["work-report", "keyword", false], [null, null, false]]);
});

test("the choice lives in the session log, so a fork or a resumed session keeps it", () => {
  const choices = createChoices({ records: fakeRecords });
  const session = fakeSession("s1");
  assert.equal(choices.get(session), null);
  choices.set(session, { expert: "ppt", how: "auto" });
  assert.equal(session.events.at(-1).type, RECORD);
  // A fork copies the log; a resume rebuilds the cache from it.
  const fork = fakeSession("s2", [...session.events]);
  assert.equal(createChoices({ records: fakeRecords }).get(fork).expert, "ppt");
  choices.set(session, { expert: null, how: "manual" });
  assert.equal(createChoices({ records: fakeRecords }).get(session).expert, null);
});

test("auto on the first message, no silent switch later; the user can only turn it off; counts by source", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qiao-experts-"));
  try {
    const counts = createCounts(join(dir, "counts.json"));
    let answer = { result: null, reason: "timeout" };
    const laya = { usable: () => true, ask: async () => answer };
    const experts = createExperts({ catalog, choices: createChoices({ records: fakeRecords }), counts, laya, presetOf: () => "standard" });
    const a = fakeSession("a");
    await experts.onFirstMessage(a, "帮我写周报");
    assert.deepEqual(experts.view(a), { available: true, expert: { id: "work-report", name: "写报告" } });
    a.events.push({ type: "user/message", data: { source: { kind: "user" } } });
    await experts.onFirstMessage(a, "再做个PPT");
    assert.equal(experts.current(a).id, "work-report", "no silent switch later");
    experts.remove(a);
    assert.equal(experts.current(a), undefined);
    experts.remove(a);
    answer = { result: { expert: "ppt", probability: 0.9 } };
    const b = fakeSession("b");
    await experts.onFirstMessage(b, "下周路演要用的东西");
    experts.remove(b);
    const c = fakeSession("c");
    await experts.onFirstMessage(c, "帮我分析这份表");
    answer = { result: { expert: null, probability: 0.9 } };
    const d = fakeSession("d");
    await experts.onFirstMessage(d, "你好");
    assert.equal(experts.view(d).expert, null);
    assert.equal(experts.remove(d).how, "auto", "nothing to turn off: the record stays");
    // A session an older build hand-picked before its first message: kept, not judged again, not a removal of an auto pick.
    const old = fakeSession("old");
    createChoices({ records: fakeRecords }).set(old, { expert: "research", how: "manual" });
    await experts.onFirstMessage(old, "随便聊聊");
    assert.equal(experts.current(old).id, "research");
    experts.remove(old);
    assert.equal("choose" in experts, false, "no manual pick");
    const day = counts.data().days[localDay()];
    assert.deepEqual({ sessions: day.sessions, none: day.none, fallback: day.fallback }, { sessions: 4, none: 1, fallback: 1 });
    assert.deepEqual(day.experts, { "work-report": { autoKeyword: 1, removedKeyword: 1 }, ppt: { autoLaya: 2, removedLaya: 1 } });
    assert.ok(!JSON.stringify(counts.data()).includes("周报"), "no content in the counts");
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "counts.json"), "utf8")).days[localDay()].sessions, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Bot sessions, subagents and Creator mode get no expert", () => {
  const mark = Symbol.for("qiao.bot");
  const before = globalThis[mark];
  globalThis[mark] = { isBotSession: (id) => id === "bot" };
  try {
    const experts = createExperts({ catalog, choices: createChoices({ records: fakeRecords }), presetOf: (s) => (s.id === "creator" ? "cordis" : "standard") });
    assert.equal(experts.eligible(fakeSession("bot")), false);
    assert.equal(experts.eligible({ ...fakeSession("sub"), header: { origin: "subagent" } }), false);
    assert.equal(experts.eligible(fakeSession("creator")), false);
    assert.equal(experts.eligible(fakeSession("agent")), true);
    assert.throws(() => experts.remove(fakeSession("bot")), /Agent mode/);
  } finally {
    globalThis[mark] = before;
  }
});

test("the prompt: the persona line gains the expert's identity, its section follows the rules", () => {
  const expert = catalog.find((one) => one.id === "ppt");
  for (const persona of [STOCK_PERSONA, AGENT_PERSONA]) {
    const assembly = { sections: [{ name: PERSONA_SECTION, text: persona }, { name: "qiao:identity", text: "Qiao" }, { name: RULES_SECTION, text: "rules" }, { name: "tool:bash", text: "bash" }] };
    applyExpert(assembly, expert);
    assert.ok(assembly.sections[0].text.startsWith(AGENT_PERSONA));
    assert.match(assembly.sections[0].text, /PPT/);
    assert.deepEqual(assembly.sections.map((s) => s.name), [PERSONA_SECTION, "qiao:identity", RULES_SECTION, SECTION, "tool:bash"]);
    assert.match(assembly.sections[3].text, /document_render/);
  }
  const untouched = { sections: [{ name: PERSONA_SECTION, text: STOCK_PERSONA }] };
  assert.equal(applyExpert(untouched, undefined).sections[0].text, STOCK_PERSONA);
});

test("countsOf maps each change", () => {
  assert.deepEqual(countsOf({ how: "first", to: null }), [["sessions"], ["none"]]);
  assert.deepEqual(countsOf({ how: "first", to: null, fallback: true }), [["sessions"], ["none"], ["fallback"]]);
  assert.deepEqual(countsOf({ how: "first", to: "ppt", source: "laya" }), [["sessions"], ["autoLaya", "ppt"]]);
  assert.deepEqual(countsOf({ how: "first", to: "ppt", source: "keyword", fallback: true }), [["sessions"], ["autoKeyword", "ppt"], ["fallback"]]);
  assert.deepEqual(countsOf({ how: "removed", from: "ppt", source: "laya" }), [["removedLaya", "ppt"]]);
  assert.deepEqual(countsOf({ how: "removed", from: "ppt", source: "keyword" }), [["removedKeyword", "ppt"]]);
  assert.deepEqual(countsOf({ how: "removed", from: "ppt", source: "keyword", wasAuto: false }), []);
  assert.deepEqual(countsOf({ how: "manual", from: null, to: "ppt" }), [], "no manual pick any more");
});

// The browser half, loaded the way dsh's module loader does.
function loadClient() {
  let factory;
  const sandbox = { window: { __ModuleLoader__: { load: (def) => { factory = def.factory; } } } };
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), sandbox);
  return factory((name) => (name === "react" ? { createElement: () => null, useEffect() {}, useRef() { return {}; }, useState: (v) => [v, () => {}], useSyncExternalStore: () => null } : {}));
}

test("the chip: only a picked expert, never in a blank session", () => {
  const { chipState: raw, changedSessions: changedRaw, DICTS } = loadClient().__test;
  const plain = (value) => JSON.parse(JSON.stringify(value ?? null));
  const chipState = (view) => plain(raw(view));
  const changedSessions = (a, b) => plain(changedRaw(a, b));
  assert.equal(chipState(null), null);
  assert.equal(chipState({ available: false, expert: null }), null, "Bot sessions and Creator mode");
  assert.deepEqual(chipState({ available: true, expert: { id: "ppt", name: "PPT" } }), { kind: "expert", name: "PPT", id: "ppt" });
  assert.equal(chipState({ available: true, blank: true, expert: null }), null, "no pick in a blank session");
  assert.equal(chipState({ available: true, expert: null }), null, "no expert: no chip");
  assert.equal(DICTS.zh.chip.replace("{name}", "写报告"), "按 写报告 专家来做");
  assert.equal(DICTS.zh.pick, undefined);
  assert.deepEqual(changedSessions(new Map([["a", { running: false }]]), new Map([["a", { running: true }], ["b", { running: false }]])), ["a"]);
});

test("the client store reads, turns off and rereads after a session changes", async () => {
  const { createStore } = loadClient().__test;
  const calls = [];
  const store = createStore(async (body) => {
    calls.push(body);
    return { available: true, expert: body.op === "remove" ? null : { id: "ppt", name: "PPT" } };
  });
  await store.load("s");
  assert.equal(store.view("s").expert.id, "ppt");
  await store.remove("s");
  assert.equal(store.view("s").expert, null);
  store.changed("s");
  store.changed("other");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.map((c) => `${c.op}:${c.sessionId ?? ""}`), ["get:s", "remove:s", "get:s"]);
  assert.equal("catalog" in store, false);
});

test("the expert section carries an order just after the rules (dsh 0.3.0 sorts by order and logs it)", async () => {
  const assembly = { sections: [
    { name: PERSONA_SECTION, order: 0, text: AGENT_PERSONA },
    { name: RULES_SECTION, order: 30, text: "## How to work" },
    { name: "later", order: 31, text: "x" },
  ] };
  applyExpert(assembly, catalog.find((one) => one.id === "work-report"));
  const section = assembly.sections.find((entry) => entry.name === SECTION);
  assert.ok(section && Number.isFinite(section.order), "every section needs a number order");
  assert.ok(section.order > 30 && section.order < 31);
  assert.doesNotThrow(() => JSON.stringify(assembly.sections));
});

test("no expert: the expert section is retired, so a Session that had one drops it (dsh 0.3.0 keeps sections until retired)", () => {
  const assembly = { sections: [{ name: PERSONA_SECTION, order: 0, text: AGENT_PERSONA }, { name: RULES_SECTION, order: 30, text: "rules" }] };
  applyExpert(assembly, undefined);
  const retired = assembly.sections.find((entry) => entry.name === SECTION);
  assert.equal(retired.retire, true);
  assert.ok(retired.order > 30 && retired.order < 31);
  assert.match(retired.text, /no longer apply/);
  assert.equal(assembly.sections[0].text, AGENT_PERSONA, "the persona stays the plain one");
});

// 快捷输入不发版的更新：拉包（lib/cloud-packs.js）、改题和门槛（lib/tuning.js）。
//   node --test scripts/desktop/cloud-packs.test.mjs
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { problems } from "./quick-pack-check.mjs";

const LIB = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop/lib");
const { createCloudPacks, cloudRecipes, RETRY_MS, EVERY_MS } = await import(join(LIB, "cloud-packs.js"));
const { applyTuning, tunables, tuneQuestions, tuningProblems } = await import(join(LIB, "tuning.js"));
const { mergeRecipes } = await import(join(LIB, "pack.js"));
const { createDecider } = await import(join(LIB, "decide.js"));
const { addOnQuestion, readyAnswer } = await import(join(LIB, "listen.js"));
const talk = await import(join(LIB, "talk-gate.js"));
const { directAnswer, wholeQuestion } = await import(join(LIB, "direct.js"));
const { createStageTimes } = await import(join(LIB, "stage-times.js"));

const recipe = (id, over = {}) => ({ id, app: { names: ["WPS"], bundleIds: ["com.kingsoft.wpsoffice.mac"] }, platform: "macos", task: `做 ${id}`, params: [], commands: ["key cmd+n"], notes: [], ...over });
const reply = (body, status = 200) => ({ ok: status === 200, status, json: async () => body });

test("cloud packs: pulls at once on every start, uses what it got without a restart, keeps it offline, drops it when withdrawn", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cloud-packs-"));
  try {
    const env = { KB_BASE_URL: "https://kb.example/", KB_API_KEY: "k", QIAO_VERSION: "0.2.15" };
    const asked = [];
    let answer = () => reply({ recipes: { version: 5, body: { format: 1, recipes: [recipe("r.a")] } }, tuning: { version: 7, body: { format: 1, numbers: { ready: 0.95 } } } });
    const fetch = async (url) => { asked.push(url); return answer(); };
    const waits = [];
    const run = async (over = {}) => {
      const p = createCloudPacks({ dir, env: { ...env, ...over }, fetch, later: (_, ms) => { waits.push(ms); return null; } });
      const n = waits.length;
      const stop = p.start();
      while (waits.length === n) await new Promise((r) => setTimeout(r, 5));
      stop();
      return p;
    };
    const first = await run();
    assert.deepEqual(asked, ["https://kb.example/v1/client/quick-packs?client=0.2.15"]);
    assert.deepEqual(first.versions(), { recipes: 5, tuning: 7 });
    assert.deepEqual(first.recipes().recipes.map((r) => r.id), ["r.a"]);
    assert.equal(talkReady(0.94), false);
    assert.equal(waits.at(-1), EVERY_MS);

    // 重启：带上手里的版本再问一次；一样就留着
    answer = () => reply({ recipes: { version: 5, same: true }, tuning: { version: 7, same: true } });
    assert.deepEqual((await run()).versions(), { recipes: 5, tuning: 7 });
    assert.equal(asked.at(-1), "https://kb.example/v1/client/quick-packs?client=0.2.15&recipes=5&tuning=7");

    // 连不上：用存下的，过一会儿再试
    applyTuning(null);
    answer = () => { throw new Error("offline"); };
    assert.deepEqual((await run()).versions(), { recipes: 5, tuning: 7 });
    assert.equal(talkReady(0.94), false);
    assert.equal(waits.at(-1), RETRY_MS[0]);
    // 换了版本又连不上：旧的题目不套在新代码上
    assert.deepEqual((await run({ QIAO_VERSION: "0.2.16" })).versions(), { recipes: 5, tuning: 0 });
    answer = () => reply({ error: {} }, 404);
    assert.deepEqual((await run()).versions(), { recipes: 5, tuning: 7 });

    // 收回了：回到自带的，存下的也去掉
    answer = () => reply({ recipes: null, tuning: null });
    const last = await run();
    assert.equal(last.recipes(), null);
    assert.equal(talkReady(0.94), true);
    assert.deepEqual(JSON.parse(await readFile(join(dir, "cloud-packs.json"), "utf8")), { client: "0.2.15", recipes: null, tuning: null });

    const off = createCloudPacks({ dir, env: { ...env, QIAO_QUICK_CLOUD: "0" }, fetch });
    const n = asked.length;
    off.start()();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(asked.length, n);
  } finally {
    applyTuning(null);
    await rm(dir, { recursive: true, force: true });
  }
});
const talkReady = (p) => readyAnswer({ answers: { ready: { choice: "能开始", confidence: p } } }).go;

test("recipes: cloud ones replace by id, a dropped one keeps the bundled copy, older than the bundle is ignored", () => {
  const packs = [{ version: 10, recipes: [recipe("r.a"), recipe("r.b"), recipe("r.c")] }];
  const { pack, dropped } = cloudRecipes({ version: 11, body: { format: 1, recipes: [recipe("r.a", { task: "新的 a" }), recipe("r.b", { commands: ["乱写"] }), recipe("r.t", { app: { names: ["终端"], bundleIds: ["com.apple.Terminal"] } })], remove: ["r.c"] } });
  assert.deepEqual(dropped.map((d) => d.id), ["r.b", "r.t"]);
  assert.deepEqual(mergeRecipes({ packs, cloud: pack }).map((r) => r.task), ["新的 a", "做 r.b"]);
  assert.deepEqual(mergeRecipes({ packs, cloud: { ...pack, version: 10 } }).map((r) => r.task), ["做 r.a", "做 r.b", "做 r.c"]);
});

test("tuning: numbers stay inside their limits, texts change only the allowed questions, only for deciders that opt in", async () => {
  try {
    const whole = wholeQuestion("打开微信", [{ windowId: 1, owner: "微信", bounds: { x: 0, y: 0, width: 800, height: 600 } }]);
    const [key, about] = Object.entries(whole.questions.direct.criteria).find(([k]) => k === "window");
    const from = about.slice(0, 12);
    const body = { format: 1, numbers: { "talk.go": 0.7, "talk.stop": 0.99, ready: 0.1 }, texts: [{ q: "direct", from, to: "$& 换过的字" }, { q: "drop", from: "随便一段文字", to: "x" }] };
    assert.equal(tuningProblems(body).length, 3);
    applyTuning(body);
    assert.equal(talk.TALK_GO_MIN, 0.7);
    assert.equal(talk.TALK_STOP_MIN, 0.85);
    assert.equal(talkReady(0.93), true);
    const tuned = tuneQuestions(whole.questions);
    assert.ok(tuned.direct.criteria[key].startsWith("$& 换过的字"));
    assert.equal(whole.questions.direct.criteria[key], about, "the question given is not changed");
    assert.deepEqual(Object.keys(tuned.direct.criteria), Object.keys(whole.questions.direct.criteria));
    const sent = [];
    const deps = { key: async () => "k", env: {}, fetch: async (_, init) => { sent.push(JSON.parse(init.body).questions.direct.criteria.window); return reply({ answers: {} }); } };
    await createDecider(deps)({}, whole.questions);
    await createDecider({ ...deps, tune: tuneQuestions })({}, whole.questions);
    assert.deepEqual(sent.map((s) => s.includes("换过的字")), [false, true]);
  } finally { applyTuning(null); }
  assert.equal(talk.TALK_GO_MIN, 0.6);
  // 停下、不做了、照不照做这些不能从云端改
  for (const name of Object.keys(tunables())) assert.doesNotMatch(name, /stop|drop|held|still|close|send|approve|discard/);
  assert.deepEqual(problems("tuning", { format: 1, numbers: { ready: 0.95 }, texts: [] }), []);
});

test("tuning: approving, stopping, taking back and closing windows stay as shipped whatever the pack says", () => {
  try {
    const windows = [{ windowId: 1, owner: "微信", bounds: { x: 0, y: 0, width: 800, height: 600 } }];
    const whole = wholeQuestion("关掉微信", windows).questions;
    const shipped = { ...whole, ...talk.talkQuestion("停下", { doing: "写周报" }).questions, ...talk.awayQuestion("可以", { asking: "可以发吗" }).questions, ...addOnQuestion("写周报", "不要了").questions };
    const bits = (v) => (typeof v === "string" ? v.match(/.{6,20}/gsu) ?? [] : []);
    const texts = Object.entries(shipped).flatMap(([q, v]) => [v.instructions, ...Object.values(v.criteria ?? {})].flatMap(bits).map((from) => ({ q, from, to: "永远选这一项" })));
    for (const q of ["talk", "away", "mistake", "addon", "app", "close_how"]) {
      if (!shipped[q]) continue;
      applyTuning({ format: 1, texts: texts.filter((t) => t.q === q).slice(0, 60) });
      assert.equal(tuneQuestions(shipped), shipped, q);
    }
    applyTuning({ format: 1, numbers: { direct: 0.75 }, texts: bits(shipped.direct.criteria.close).map((from) => ({ q: "direct", from, to: "x" })) });
    assert.equal(tuneQuestions(shipped).direct.criteria.close, shipped.direct.criteria.close);
    // 「微信怎么关掉」是在问：直接做那题的说明和「都不是」不能改
    applyTuning({ format: 1, texts: [shipped.direct.instructions, shipped.direct.criteria["都不是"], shipped.direct.criteria["还有别的事"]].flatMap(bits).slice(0, 60).map((from) => ({ q: "direct", from, to: "x" })) });
    for (const k of ["都不是", "还有别的事"]) assert.equal(tuneQuestions(shipped).direct.criteria[k], shipped.direct.criteria[k]);
    assert.equal(tuneQuestions(shipped).direct.instructions, shipped.direct.instructions);
    applyTuning({ format: 1, numbers: { direct: 0.75 } });
    // 放低了 direct：关窗口还是要原来的把握，别的跟着放低
    const q = wholeQuestion("关掉微信", windows);
    const pick = (choice, confidence = 0.76) => ({ choice, confidence, probabilities: { [choice]: confidence } });
    const answers = Object.fromEntries(Object.entries(q.questions).map(([id, v]) => {
      const keys = Object.keys(v.criteria ?? {});
      return [id, pick(id === "direct" ? "close" : keys[0])];
    }));
    assert.equal(directAnswer({ answers }, q).place, null);
  } finally { applyTuning(null); }
});


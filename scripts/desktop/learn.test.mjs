// 学到的做法按「应用 + 网站」分开存、分开取；用户中途停下、做完后纠正，给照着做的那份记失败，连续两次删掉。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/desktop/learn.test.mjs
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-desktop");
const { asRecipe, createMemoryStore, reviewInput, siteKey } = await import(join(PLUGIN, "lib/memory.js"));
const { createLearner, userStopped } = await import(join(PLUGIN, "lib/learn.js"));
const { recipesFor, recipesForApp, recipeNote } = await import(join(PLUGIN, "lib/recipes.js"));
const { createCorrectionJudge, CORRECT_MS, CORRECT_MIN } = await import(join(PLUGIN, "lib/corrected.js"));
const { yesOf } = await import(join(PLUGIN, "lib/decide.js"));
const { appsInUse, createDeskBusy, createDeskLock, createHeard, createStopMarks, noteSite, pageUrlInText, siteOf, withRecipes } = await import(join(PLUGIN, "index.js"));
const { createAgentState } = await import(join(PLUGIN, "lib/run.js"));

const memFs = () => {
  const files = new Map();
  return {
    files,
    readFile: async (f) => { if (!files.has(f)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); return files.get(f); },
    writeFile: async (f, data) => { files.set(f, String(data)); },
    mkdir: async () => {},
    rename: async (a, b) => { files.set(b, files.get(a)); files.delete(a); },
  };
};
const BROWSER = { name: "浏览器", bundleId: "example.browser" };
const EDITOR = { name: "编辑器", bundleId: "example.editor" };
const userMsg = (text) => ({ type: "user/message", surfaceOp: "append", data: { source: { kind: "user" }, content: [{ type: "text", text }] } });
const end = (kind = "completed", inner) => ({ type: "turn/end", data: { reason: { kind, ...(inner ? { reason: { kind: inner } } : {}) } } });
const step = (app, site, commands, text) => ({ app, ...(site ? { site } : {}), args: { op: "act", commands }, text });
const search = { task: "搜索{关键词}", params: ["关键词"], commands: ["fill 搜索 = {关键词}", "key return"], notes: [] };
const searchRan = (site, word = "小猫") => step(BROWSER, site, `fill 搜索 = ${word}\nkey return`, `✓ fill 搜索 = ${word}（读回：${word}）\n✓ key return\n全部做完，已核对。`);

test("siteKey keeps only the host name (no path or query), is idempotent, keeps ports only for local hosts", () => {
  assert.equal(siteKey("https://www.A.example:8443/path/x?q=secret#h"), "a.example");
  assert.equal(siteKey("b.example/path?q=1"), "b.example");
  assert.equal(siteKey("a.example."), "a.example");
  assert.equal(siteKey("www.www.a.example"), "a.example");
  assert.equal(siteKey("https://例子.example/页"), siteKey(siteKey("https://例子.example/页")));
  assert.match(siteKey("https://例子.example/页"), /^xn--/);
  assert.equal(siteKey("http://localhost:3000/app"), "localhost:3000");
  assert.equal(siteKey("http://192.168.1.10:8080/"), "192.168.1.10:8080");
  assert.equal(siteKey("http://intranet:9000/x"), "intranet:9000");
  assert.equal(siteKey("http://[::1]:5173/"), "[::1]:5173");
  for (const x of ["https://www.A.example:8443/p?q=1", "localhost:3000", "http://192.168.1.10:8080/", "[::1]:5173", "www.www.a.example", "https://例子.example/"]) {
    assert.equal(siteKey(siteKey(x)), siteKey(x), x);
  }
  assert.equal(siteKey("about:blank"), null);
  assert.equal(siteKey("file:///Users/x/a.html"), null);
  assert.equal(siteKey(""), null);
  assert.equal(siteKey("not a host"), null);
  assert.equal(siteKey(undefined), null);
});

test("store: one browser, two sites kept apart; site-less (old) entries are the app's general ones", async () => {
  const fs = memFs();
  // 旧文件：没有 site 的条目照常读进来，当作这个应用通用的；site 不合格的丢掉
  fs.files.set("/h/m.json", JSON.stringify({ version: 1, memories: [
    { id: "old", app: BROWSER, ...search },
    { id: "bad-site", app: BROWSER, site: "a.example/path?q=1", ...search },
  ] }));
  const store = createMemoryStore({ file: "/h/m.json", fs });
  assert.deepEqual((await store.load()).map((m) => m.id), ["old"]);
  await store.put({ id: "on-a", app: BROWSER, site: "https://www.a.example/list?page=2", ...search });
  await store.put({ id: "on-b", app: BROWSER, site: "b.example", ...search });
  const saved = JSON.parse(fs.files.get("/h/m.json")).memories;
  assert.equal(saved.find((m) => m.id === "on-a").site, "a.example", "只存主机名");
  assert.doesNotMatch(fs.files.get("/h/m.json"), /list|page=2/);
  // 取：同网站的在前，然后通用的；别的网站的不给
  assert.deepEqual((await store.forApp(BROWSER, "a.example")).map((m) => m.id), ["on-a", "old"]);
  assert.deepEqual((await store.forApp(BROWSER, "b.example")).map((m) => m.id), ["on-b", "old"]);
  assert.deepEqual((await store.forApp(BROWSER)).map((m) => m.id), ["old"], "不知道在哪个网站：只给通用的");
  // 做法的形状带上 site，按应用 + 网站取
  const recipes = (await store.load()).map((m) => asRecipe(m, "macos"));
  assert.deepEqual(recipesForApp(BROWSER, recipes, "macos", "a.example").map((r) => r.id), ["on-a", "old"]);
  assert.deepEqual(recipesForApp(BROWSER, recipes, "macos", null).map((r) => r.id), ["old"]);
  assert.deepEqual(recipesForApp(BROWSER, recipes, "macos", "c.example").map((r) => r.id), ["old"]);
  assert.deepEqual(recipesFor("用浏览器搜一下", recipes, "macos", "b.example").map((r) => r.id), ["on-b", "old"]);
  assert.match(recipeNote(recipesForApp(BROWSER, recipes, "macos", "a.example").slice(0, 1)), /「浏览器」在 a\.example 上搜索/);
});

test("learner: a turn on a site is saved for that site; the same thing on another site is a separate entry", async () => {
  const fs = memFs();
  const store = createMemoryStore({ file: "/h/m.json", fs });
  const seen = [];
  const inputs = [];
  const logs = [];
  let siteOnly = true;
  const review = async (trace, existing) => {
    seen.push(existing.map((m) => m.id));
    inputs.push(reviewInput(trace, existing));
    return { ok: true, same_as: null, site_only: siteOnly, ...search };
  };
  const learner = createLearner({ store, review, log: (m) => logs.push(m) });
  const turn = async (sid, site, before = []) => {
    const s = { id: sid };
    learner.onEvent(s, userMsg("搜一下小猫"));
    learner.onEvent(s, { type: "step/start" });
    for (const b of before) learner.onDesktop(sid, b);
    learner.onDesktop(sid, searchRan(site));
    learner.onEvent(s, end());
    await learner.settle();
  };
  await turn("s1", "a.example");
  // 先在 a 网站上看了一眼（没动手），再到 b 网站做：按 b 存
  await turn("s2", "b.example", [step(BROWSER, "a.example", "", "窗口：浏览器")]);
  const all = await store.load();
  assert.deepEqual(all.map((m) => m.site).sort(), ["a.example", "b.example"]);
  assert.deepEqual(seen, [[], []], "复盘 b 网站时看不到 a 网站的做法");
  assert.match(inputs[0], /这次是在网站 a\.example 的网页上做的/);
  assert.ok(logs.length && logs.every((m) => !/a\.example|b\.example/.test(m)), "日志里不写网站");
  // 复盘说不是网页专用的：存成应用通用的
  siteOnly = false;
  await turn("s3", "c.example");
  assert.equal((await store.load()).filter((m) => !m.site).length, 1);
  assert.equal((await store.load()).length, 3);
  // 一轮在两个网站上都动了手：说不清是哪个网站的，不存新的
  const s = { id: "two" };
  learner.onEvent(s, userMsg("搜一下"));
  learner.onDesktop("two", searchRan("a.example"));
  learner.onDesktop("two", searchRan("b.example"));
  learner.onEvent(s, end());
  await learner.settle();
  assert.equal((await store.load()).length, 3);
  assert.equal(seen.length, 3);
  // 不是网页的应用：照旧按应用存（没有 site）
  const e = { id: "ed" };
  learner.onEvent(e, userMsg("搜一下"));
  learner.onDesktop("ed", step(EDITOR, null, "fill 搜索 = 小猫\nkey return", "✓ fill 搜索 = 小猫\n✓ key return\n全部做完，已核对。"));
  learner.onEvent(e, end());
  await learner.settle();
  const ed = (await store.load()).find((m) => m.app.bundleId === EDITOR.bundleId);
  assert.ok(ed && !("site" in ed));
});

test("learner: improving a general entry on a site: page-only → a new site copy, the general one untouched; otherwise it stays general", async () => {
  const better = ["fill 搜索 = {关键词}", "wait 1s", "key return"];
  const run = async (siteOnly) => {
    const store = createMemoryStore({ file: "/h/m.json", fs: memFs() });
    await store.put({ id: "old", app: BROWSER, ...search });
    const learner = createLearner({ store, review: async () => ({ ok: true, same_as: "old", site_only: siteOnly, ...search, commands: better }) });
    const s = { id: "s" };
    learner.onEvent(s, userMsg("搜一下小猫"));
    for (let i = 0; i < 5; i += 1) learner.onEvent(s, { type: "step/start" });
    learner.onDesktop("s", step(BROWSER, "a.example", "fill 搜索 = 小猫\nwait 1s\nkey return", "✓ fill 搜索 = 小猫\n✓ wait 1s\n✓ key return\n全部做完，已核对。"));
    learner.onEvent(s, end());
    await learner.settle();
    return store.load();
  };
  const pageOnly = await run(true);
  assert.equal(pageOnly.length, 2);
  const general = pageOnly.find((m) => m.id === "old");
  assert.ok(!general.site);
  assert.deepEqual(general.commands, search.commands, "通用那份不动");
  const copy = pageOnly.find((m) => m.id !== "old");
  assert.equal(copy.site, "a.example");
  assert.deepEqual(copy.commands, better);
  const shared = await run(false);
  assert.equal(shared.length, 1);
  assert.ok(!shared[0].site, "不是网页专用：保持通用");
  assert.deepEqual(shared[0].commands, better);
});

test("learner: on a site, a review without site_only saves a site copy (the general one untouched); a correction then fails that copy", async () => {
  const better = ["fill 搜索 = {关键词}", "wait 1s", "key return"];
  const store = createMemoryStore({ file: "/h/m.json", fs: memFs() });
  await store.put({ id: "old", app: BROWSER, ...search });
  await store.put({ id: "other", app: BROWSER, task: "打开{页面}", params: ["页面"], commands: ["click {页面}"], notes: [] });
  let answer = { ok: true, same_as: "old", ...search, commands: better }; // 没回 site_only
  const learner = createLearner({ store, review: async () => answer, corrected: async () => true });
  const turn = async (sid, said) => {
    const s = { id: sid };
    learner.onEvent(s, userMsg("搜一下小猫"));
    for (let i = 0; i < 5; i += 1) learner.onEvent(s, { type: "step/start" });
    learner.onDesktop(sid, step(BROWSER, "a.example", "fill 搜索 = 小猫\nwait 1s\nkey return", "✓ fill 搜索 = 小猫\n✓ wait 1s\n✓ key return\n全部做完，已核对。"));
    learner.onEvent(s, end());
    await learner.settle();
    if (said) {
      learner.onEvent(s, userMsg(said));
      await learner.settle();
    }
  };
  await turn("s", "不对");
  const list = await store.load();
  const general = list.find((m) => m.id === "old");
  assert.deepEqual(general.commands, search.commands, "通用那份不动");
  assert.equal(general.fails, 0);
  const copy = list.find((m) => m.site === "a.example");
  assert.ok(copy, "存下的那份带网站");
  assert.deepEqual(copy.commands, better);
  assert.equal(copy.fails, 1, "从通用那份另存的网站版：下一句纠正记它一次失败");
  // 新的一件事、模型也没回 site_only：一样按网站存
  answer = { ok: true, same_as: null, task: "打开{页面}", params: ["页面"], commands: ["fill 搜索 = {页面}", "wait 1s", "key return"], notes: [] };
  await turn("t");
  assert.equal((await store.load()).filter((m) => m.site === "a.example").length, 2);
});

test("store: one app keeps at most 60 entries across its sites, dropping its own oldest; other apps are untouched", async () => {
  let clock = 1;
  const store = createMemoryStore({ file: "/h/m.json", fs: memFs(), now: () => clock++ });
  await store.put({ id: "ed", app: EDITOR, ...search });
  for (let i = 0; i < 61; i += 1) await store.put({ id: `s${i}`, app: BROWSER, site: `s${i}.example`, ...search });
  const list = await store.load();
  assert.equal(list.filter((m) => m.app.bundleId === BROWSER.bundleId).length, 60);
  assert.equal(list.find((m) => m.id === "s0"), undefined, "丢的是这个应用最久没更新的");
  assert.ok(list.find((m) => m.id === "ed"));
});

test("store: over the per-app cap only site entries are dropped (an early general one stays); a recently used one counts as fresh", async () => {
  let clock = 1;
  const store = createMemoryStore({ file: "/h/m.json", fs: memFs(), now: () => clock++ });
  await store.put({ id: "general", app: BROWSER, ...search });
  for (let i = 0; i < 59; i += 1) await store.put({ id: `s${i}`, app: BROWSER, site: `s${i}.example`, ...search });
  // s0 存得早，但刚照着做成过：不算最久没碰的
  await store.used("s0", true);
  await store.put({ id: "s59", app: BROWSER, site: "s59.example", ...search });
  const list = await store.load();
  assert.equal(list.length, 60);
  assert.ok(list.find((m) => m.id === "general"), "通用的留着");
  assert.ok(list.find((m) => m.id === "s0"), "刚用过的留着");
  assert.equal(list.find((m) => m.id === "s1"), undefined);
});

test("learner: the user stopping a turn counts one failure for the recipe being followed; two in a row delete it", async () => {
  const store = createMemoryStore({ file: "/h/m.json", fs: memFs() });
  await store.put({ id: "m1", app: BROWSER, site: "a.example", ...search });
  await store.put({ id: "m2", app: BROWSER, task: "打开{页面}", params: ["页面"], commands: ["click {页面}"], notes: [] });
  const learner = createLearner({ store, review: null, incognito: (s) => s.id === "inc" });
  const stopTurn = async (sid, reason, opts) => {
    const s = { id: sid };
    learner.onEvent(s, userMsg("搜一下小猫"));
    learner.delivered(sid, ["m1", "m2"]);
    // 只做了第一行就被停下
    learner.onDesktop(sid, step(BROWSER, "a.example", "fill 搜索 = 小猫", "✓ fill 搜索 = 小猫"));
    learner.onEvent(s, reason, opts);
    await learner.settle();
  };
  const get = async (id) => (await store.load()).find((m) => m.id === id);
  // 不是用户停的（插话打断重来、撤回、说一半不说了、上层停下、出错、会话关掉）：不记
  await stopTurn("r", end("aborted", "user"), { stopped: false });
  await stopTurn("p", end("aborted", "parent"));
  await stopTurn("x", end("aborted", "disposed"));
  await stopTurn("e", end("error"));
  // 无痕会话：不记
  await stopTurn("inc", end("aborted", "user"));
  assert.equal((await get("m1")).fails, 0);
  await stopTurn("s1", end("aborted", "user"));
  assert.equal((await get("m1")).fails, 1);
  assert.equal((await get("m2")).fails, 0, "送过但没开始照着做的那份不记");
  await stopTurn("s2", end("aborted", "user"));
  assert.equal(await get("m1"), undefined, "连续两次被停下，删掉");
  assert.ok(await get("m2"));
  assert.equal(userStopped({ kind: "aborted", reason: { kind: "user" } }), true);
  assert.equal(userStopped({ kind: "aborted", reason: { kind: "parent" } }), false);
  assert.equal(userStopped({ kind: "aborted", reason: { kind: "disposed" } }), false);
  assert.equal(userStopped({ kind: "completed" }), false);
});

test("learner: a correction right after a turn counts one failure; not asked when no recipe was used or it is too late", async () => {
  let clock = 1_000_000;
  const store = createMemoryStore({ file: "/h/m.json", fs: memFs(), now: () => clock });
  await store.put({ id: "m1", app: BROWSER, site: "a.example", ...search });
  const asked = [];
  let verdict = true;
  const corrected = async (q) => { asked.push(q); return verdict; };
  const learner = createLearner({ store, review: null, corrected, now: () => clock });
  const get = async (id) => (await store.load()).find((m) => m.id === id);
  const turn = async (sid, { use = true, said = "不对，搜错了" } = {}) => {
    const s = { id: sid };
    learner.onEvent(s, userMsg("搜一下小猫"));
    if (use) learner.delivered(sid, ["m1"]);
    learner.onEvent(s, { type: "step/start" });
    learner.onDesktop(sid, searchRan("a.example"));
    learner.onEvent(s, { type: "assistant/message", data: { message: { content: [{ type: "text", text: "搜好了" }] } } });
    learner.onEvent(s, end());
    await learner.settle();
    clock += 30_000;
    learner.onEvent(s, userMsg(said));
    await learner.settle();
  };
  // 照着做、核对做成了：先记一次成功；下一句是纠正：记一次失败
  await turn("a");
  assert.equal(asked.length, 1);
  assert.equal(asked[0].ask, "搜一下小猫");
  assert.equal(asked[0].reply, "搜好了");
  assert.equal(asked[0].text, "不对，搜错了");
  assert.equal((await get("m1")).uses, 1);
  assert.equal((await get("m1")).fails, 1);
  // 不是纠正：不记
  verdict = false;
  await turn("b", { said: "谢谢" });
  assert.equal(asked.length, 2);
  assert.equal((await get("m1")).fails, 0, "这一轮顺利做成清零，后面那句不是纠正");
  // 这一轮没用上本地做法：不问
  verdict = true;
  await turn("c", { use: false });
  assert.equal(asked.length, 2);
  // 隔太久才说：不问
  const s = { id: "late" };
  learner.onEvent(s, userMsg("搜一下小猫"));
  learner.delivered("late", ["m1"]);
  learner.onDesktop("late", searchRan("a.example"));
  learner.onEvent(s, end());
  await learner.settle();
  clock += CORRECT_MS + 1;
  learner.onEvent(s, userMsg("不对"));
  await learner.settle();
  assert.equal(asked.length, 2);
  // 两次纠正（中间没有顺利的）：删掉
  await turn("d1");
  assert.equal((await get("m1")).fails, 1);
  const s2 = { id: "d2" };
  learner.onEvent(s2, userMsg("搜一下小猫"));
  learner.delivered("d2", ["m1"]);
  learner.onDesktop("d2", step(BROWSER, "a.example", "fill 搜索 = 小猫\nkey return", "✓ fill 搜索 = 小猫\n✓ key return"));
  learner.onEvent(s2, end());
  await learner.settle();
  clock += 1000;
  learner.onEvent(s2, userMsg("还是不对"));
  await learner.settle();
  assert.equal(await get("m1"), undefined);
});

test("learner: a recipe saved in a turn the user then corrects gets a failure too", async () => {
  const store = createMemoryStore({ file: "/h/m.json", fs: memFs() });
  const learner = createLearner({ store, review: async () => ({ ok: true, same_as: null, site_only: true, ...search }), corrected: async () => true });
  const s = { id: "s" };
  learner.onEvent(s, userMsg("搜一下小猫"));
  learner.onDesktop("s", searchRan("a.example"));
  learner.onEvent(s, end());
  // 复盘还没做完就来了下一句：等它存好再记
  learner.onEvent(s, userMsg("不是这个"));
  await learner.settle();
  await learner.settle();
  const [m] = await store.load();
  assert.equal(m.site, "a.example");
  assert.equal(m.fails, 1);
});

test("learner: one failure per turn: a turn that already failed with ✗ is not failed again by a correction; an improved recipe is not blamed", async () => {
  const store = createMemoryStore({ file: "/h/m.json", fs: memFs() });
  await store.put({ id: "m1", app: BROWSER, site: "a.example", ...search });
  let answer = null;
  const learner = createLearner({ store, review: async () => answer, corrected: async () => true });
  const get = async (id) => (await store.load()).find((m) => m.id === id);
  const turn = async (sid, steps, requests = 1) => {
    const s = { id: sid };
    learner.onEvent(s, userMsg("搜一下小猫"));
    learner.delivered(sid, ["m1"]);
    for (let i = 0; i < requests; i += 1) learner.onEvent(s, { type: "step/start" });
    for (const st of steps) learner.onDesktop(sid, st);
    learner.onEvent(s, end());
    await learner.settle();
    learner.onEvent(s, userMsg("不对"));
    await learner.settle();
  };
  // 照着做出了 ✗（记一次失败），复盘没给新做法，下一句又是纠正：同一轮不再记，不删
  await turn("x", [
    step(BROWSER, "a.example", "fill 搜索 = 小猫\nkey return", "✓ fill 搜索 = 小猫\n✗ key return：没反应"),
    step(BROWSER, "a.example", "key return", "✓ key return\n全部做完，已核对。"),
  ]);
  assert.equal((await get("m1")).fails, 1);
  // 走了弯路、复盘改进了这一份：纠正的是这一轮照着做的旧版本，改进后的不记
  answer = { ok: true, same_as: "m1", site_only: true, ...search, commands: ["fill 搜索 = {关键词}", "wait 1s", "key return"] };
  await turn("y", [step(BROWSER, "a.example", "fill 搜索 = 小猫\nwait 1s\nkey return", "✓ fill 搜索 = 小猫\n✓ wait 1s\n✓ key return\n全部做完，已核对。")], 5);
  const m = await get("m1");
  assert.ok(m, "没被删掉");
  assert.equal(m.fails, 0);
  assert.equal(m.site, "a.example");
});

test("correction judge: only the decision model decides, above the threshold; no model means no correction", async () => {
  const calls = [];
  const decide = (p) => async (state, questions) => { calls.push({ state, questions }); return { answers: { corrected: { noul: p } } }; };
  assert.equal(await createCorrectionJudge({ decide: decide(CORRECT_MIN + 0.05), yesOf })({ ask: "搜一下", text: "不对", minutes: 1 }), true);
  assert.equal(await createCorrectionJudge({ decide: decide(CORRECT_MIN - 0.05), yesOf })({ ask: "搜一下", text: "谢谢", minutes: 1 }), false);
  assert.ok(calls[0].questions.corrected);
  assert.equal(calls[0].state.new_message, "不对");
  assert.equal(await createCorrectionJudge({ decide: undefined, yesOf })({ ask: "搜一下", text: "不对" }), false);
  assert.equal(await createCorrectionJudge({ decide: async () => null, yesOf })({ ask: "搜一下", text: "不对" }), false);
  assert.equal(await createCorrectionJudge({ decide: async () => { throw new Error("x"); }, yesOf })({ ask: "搜一下", text: "不对" }), false);
});

const pageTree = (...pages) => {
  const rows = [{ role: "AXWindow", name: "浏览器", parent: -1, depth: 0 }];
  for (const p of pages) {
    rows.push({ role: "AXWebArea", url: p.url, bounds: p.bounds, parent: 0, depth: 1 });
    // 网页里嵌的小网页（广告、评论框）：不算
    if (p.inner) rows.push({ role: "AXWebArea", url: p.inner, bounds: [0, 0, 5000, 5000], parent: rows.length - 1, depth: 2 });
  }
  return { rows };
};

test("desktop state: the site comes from the outermost, largest web page in the host's latest tree; unreadable pages clear it", () => {
  const state = createAgentState();
  state.appInfo = BROWSER;
  state.current = pageTree(
    { url: "https://www.a.example/list?q=secret", bounds: [0, 80, 1200, 900], inner: "https://ads.example/x" },
    { url: "https://side.example/", bounds: [0, 0, 200, 100] },
  );
  noteSite(state, "窗口：浏览器");
  assert.equal(siteOf(state), "a.example");
  noteSite(state, "✓ key return");
  assert.equal(siteOf(state), "a.example", "这次没重读界面：沿用");
  // 新读的树里网页不是 http(s)：清掉，不沿用 a
  state.current = pageTree({ url: "about:blank", bounds: [0, 80, 1200, 900] });
  noteSite(state, '#3 WebArea "旧" url="https://a.example/"');
  assert.equal(siteOf(state), null);
  // 新读的树里没有网页、结果里也没有地址：清掉
  state.current = pageTree({ url: "https://a.example/", bounds: [0, 0, 10, 10] });
  noteSite(state, "");
  assert.equal(siteOf(state), "a.example");
  state.current = { rows: [{ role: "AXWindow", name: "设置", parent: -1, depth: 0 }] };
  noteSite(state, "窗口：设置");
  assert.equal(siteOf(state), null);
  // 树里没有网页时，结果文字里的地址栏也认
  state.current = { rows: [{ role: "AXWindow", name: "浏览器", parent: -1, depth: 0 }] };
  noteSite(state, '#3 WebArea "列表" url="https://www.a.example/list?q=secret"');
  assert.equal(siteOf(state), "a.example");
});

test("desktop state: results attach only this site's recipes; a new site's recipes come when it shows up; another app clears the site", () => {
  const state = createAgentState();
  state.appInfo = BROWSER;
  state.current = pageTree({ url: "https://www.a.example/list", bounds: [0, 80, 1200, 900] });
  noteSite(state, "");
  assert.equal(siteOf(state), "a.example");
  const recipes = [
    asRecipe({ id: "on-a", app: BROWSER, site: "a.example", ...search }, "macos"),
    asRecipe({ id: "on-b", app: BROWSER, site: "b.example", ...search }, "macos"),
    asRecipe({ id: "any", app: BROWSER, ...search }, "macos"),
  ];
  const out = withRecipes(state, { ok: true, text: "✓ key return" }, recipes, "macos");
  assert.deepEqual([...state.recipesShown], ["on-a", "any"]);
  assert.match(out.text, /在 a\.example 上/);
  assert.doesNotMatch(out.text, /b\.example/);
  // 换到 b 网站：b 的做法这时再附
  state.current = pageTree({ url: "https://b.example/", bounds: [0, 80, 1200, 900] });
  noteSite(state, "");
  withRecipes(state, { ok: true, text: "" }, recipes, "macos");
  assert.deepEqual([...state.recipesShown], ["on-a", "any", "on-b"]);
  // 换了应用（还没重读）：不再算在网站上
  state.appInfo = EDITOR;
  noteSite(state, "✓ key return");
  assert.equal(siteOf(state), null);
});

test("desktop state: a page in the tree without a url falls back to the address in the result text, port kept for local hosts", () => {
  assert.equal(pageUrlInText('#3 WebArea "应用" url="http://localhost:3000/app?x=1"'), "http://localhost:3000/app?x=1");
  assert.equal(pageUrlInText('#2 TextField "地址栏" = "https://b.example:8443/p"'), "https://b.example:8443/p");
  assert.equal(pageUrlInText("✓ key return"), null);
  const state = createAgentState();
  state.appInfo = BROWSER;
  state.current = pageTree({ url: "", bounds: [0, 80, 1200, 900] });
  noteSite(state, '#3 WebArea "应用" url="http://localhost:3000/app"');
  assert.equal(siteOf(state), "localhost:3000");
  // 树里没有网页、文字里有带端口的网址
  state.current = { rows: [{ role: "AXWindow", name: "浏览器", parent: -1, depth: 0 }] };
  noteSite(state, '#2 TextField "地址栏" = "http://192.168.1.10:8080/admin"');
  assert.equal(siteOf(state), "192.168.1.10:8080");
});

test("stop marks: only the user's own stop counts; a restart, or a take-back / dropped half sentence while a turn runs, does not; an old take-back mark is cleared when the next turn starts", () => {
  const running = new Set(["s"]);
  const stops = createStopMarks({ busy: (sid) => running.has(sid) });
  const user = { kind: "aborted", reason: { kind: "user" } };
  assert.deepEqual(stops.turnEnd("s", user), { restart: false, finished: false, userStop: true });
  // 插话打断重来
  stops.restart("s", true);
  assert.deepEqual(stops.turnEnd("s", user), { restart: true, finished: false, userStop: false });
  // 撤回、说一半不说了（停下之前报 on）
  stops.withdraw("s", true);
  assert.deepEqual(stops.turnEnd("s", user), { restart: false, finished: false, userStop: false });
  // 停没停成（off）：照常算
  stops.withdraw("s", true);
  stops.withdraw("s", false);
  assert.equal(stops.turnEnd("s", user).userStop, true);
  // 会话没在跑一轮时报的撤回不记：之后用户真按停止照常算
  stops.withdraw("idle", true);
  assert.equal(stops.turnEnd("idle", user).userStop, true);
  // 撤回标记没被一轮结束用掉（停止请求晚了），新的一轮开始时清掉
  stops.withdraw("s", true);
  stops.turnStarts("s");
  assert.equal(stops.turnEnd("s", user).userStop, true);
  // 上层停下、出错不算
  assert.equal(stops.turnEnd("s", { kind: "aborted", reason: { kind: "parent" } }).userStop, false);
  assert.equal(stops.turnEnd("s", { kind: "error" }).userStop, false);
  // 只剩收尾的话、宿主替它收了尾（12-21 N1）：照做完算，不算用户停的；没停成（off）照常算
  stops.finish("s", true);
  assert.deepEqual(stops.turnEnd("s", user), { restart: false, finished: true, userStop: false });
  stops.finish("s", true);
  stops.finish("s", false);
  assert.deepEqual(stops.turnEnd("s", user), { restart: false, finished: false, userStop: true });
  // 收尾标记没被一轮结束用掉，新的一轮开始时清掉：之后用户按停止照常算（复审）
  stops.finish("s", true);
  stops.turnStarts("s");
  assert.deepEqual(stops.turnEnd("s", user), { restart: false, finished: false, userStop: true });
});

test("desk busy (12-21 N1 review): a desktop call counts from its tool/call to its result, and while it really runs; other tools and other sessions do not", () => {
  const busy = createDeskBusy();
  assert.equal(busy.on("s"), false);
  busy.event("s", { type: "tool/call", data: { callId: "c1", name: "bash" } });
  assert.equal(busy.on("s"), false);
  busy.event("s", { type: "tool/call", data: { callId: "c2", name: "desktop" } });
  assert.equal(busy.on("s"), true);
  assert.equal(busy.on("t"), false);
  busy.event("s", { type: "tool/result", data: { message: { toolCallId: "c2" } } });
  assert.equal(busy.on("s"), false);
  const done = busy.run("s");
  assert.equal(busy.on("s"), true);
  done();
  done();
  assert.equal(busy.on("s"), false);
  busy.event("s", { type: "tool/call", data: { callId: "c3", name: "desktop" } });
  busy.event("s", { type: "turn/end", data: {} });
  assert.equal(busy.on("s"), false, "a turn's end clears what was left");
  // 卡住没回来的执行：一轮结束就不算；它后来回来了也不动新的
  const hung = busy.run("s");
  busy.event("s", { type: "turn/end", data: {} });
  assert.equal(busy.on("s"), false);
  const fresh = busy.run("s");
  hung();
  assert.equal(busy.on("s"), true);
  fresh();
  assert.equal(busy.on("s"), false);
});

test("desk busy (定稿 §5): a run marked weighty (typing, sending) counts as weighty only while it runs; the apps it writes are listed while they run", () => {
  const busy = createDeskBusy();
  const look = busy.run("s", { weighty: false, app: "微信" });
  assert.equal(busy.weighty("s"), false);
  assert.deepEqual(busy.apps("s"), ["微信"]);
  const typing = busy.run("s", { weighty: true, app: " 飞书 " });
  assert.equal(busy.weighty("s"), true);
  assert.equal(busy.weighty("t"), false);
  assert.deepEqual(busy.apps("s"), ["微信", "飞书"]);
  typing();
  assert.equal(busy.weighty("s"), false);
  look();
  assert.deepEqual(busy.apps("s"), []);
});

test("apps in use (复审 2): a name the model wrote becomes the installed app's bundle id (by name or id, one match only); the last picked app and the app opened ahead are listed too", () => {
  const apps = [
    { id: "com.tencent.xinWeChat", names: ["微信", "WeChat"] },
    { id: "com.apple.calculator", names: ["计算器", "Calculator"] },
    { id: "com.example.a", names: ["同名"] },
    { id: "com.example.b", names: ["同名"] },
  ];
  // in-flight runs: names → bundle ids, case and spacing aside; an id written as is; unknown or ambiguous keep an empty id
  assert.deepEqual(appsInUse({ running: ["wechat", " 计算器 ", "COM.APPLE.CALCULATOR", "没装的", "同名"], apps }), [
    { name: "wechat", id: "com.tencent.xinWeChat" },
    { name: "计算器", id: "com.apple.calculator" },
    { name: "COM.APPLE.CALCULATOR", id: "com.apple.calculator" },
    { name: "没装的", id: "" },
    { name: "同名", id: "" },
  ]);
  // the last picked app (with its bundle id, or a name to look up) and the app opened ahead (a bundle id)
  assert.deepEqual(appsInUse({ last: { name: "微信", id: "com.tencent.xinWeChat" }, apps }), [{ name: "微信", id: "com.tencent.xinWeChat" }]);
  assert.deepEqual(appsInUse({ last: { name: "Calculator", id: "" }, apps }), [{ name: "Calculator", id: "com.apple.calculator" }]);
  assert.deepEqual(appsInUse({ pre: "com.apple.calculator" }), [{ name: "", id: "com.apple.calculator" }]);
  assert.deepEqual(appsInUse({}), []);
  assert.deepEqual(appsInUse({ running: ["微信"], apps: [{ id: "x" }] }), [{ name: "微信", id: "" }], "an index entry without names does not break the lookup");
});

test("desk lock (用户 12-21 保险): two quick sessions never run a desktop batch at once — the second waits for the first; the same session does not wait; a stop or a long wait gives up", async () => {
  const lock = createDeskLock({ maxWaitMs: 200 });
  const order = [];
  const a = await lock.acquire("s1");
  assert.equal(lock.holder(), "s1");
  const again = await lock.acquire("s1"); // same session (a subtask, back to back): no wait
  const b = lock.acquire("s2").then((release) => { order.push("s2"); return release; });
  const c = lock.acquire("s2").then((release) => { order.push("s2 again"); return release; });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(order, [], "s2 waits while s1 runs a batch");
  a();
  a(); // twice is fine
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(order, [], "s1 still has one batch running");
  again();
  const [rb, rc] = await Promise.all([b, c]);
  assert.deepEqual(order, ["s2", "s2 again"], "both of s2's go together once s1 is done");
  assert.equal(lock.holder(), "s2");
  // a stop while waiting: gives up with the stop's reason
  const stop = new AbortController();
  const waiting = lock.acquire("s3", stop.signal);
  stop.abort(new Error("用户停下了"));
  await assert.rejects(waiting, /用户停下了/);
  // too long: gives up with an error the model can read
  await assert.rejects(lock.acquire("s4"), /另一件正在操作电脑/);
  rb();
  rc();
  assert.equal(lock.holder(), null);
  // 占着的是熟悉软件：照实说。
  const manual = await lock.acquire("inbox:manual:com.demo.shop");
  await assert.rejects(lock.acquire("s4"), /正在熟悉一个软件/);
  manual();
  const d = await lock.acquire("s5");
  assert.equal(lock.holder(), "s5");
  d();
});

test("desk lock: a queue that keeps moving is not a stuck one — only one batch held for too long gives up; an own limit counts from the start", async () => {
  const lock = createDeskLock({ maxWaitMs: 100 });
  const held = [];
  const first = await lock.acquire("a");
  const step = (sid) => lock.acquire(sid).then((r) => { held.push(sid); setTimeout(r, 60); });
  const all = [step("b"), step("c"), step("d"), step("e")];
  const short = assert.rejects(lock.acquire("f", undefined, { maxMs: 90 }), /等了太久/);
  setTimeout(first, 60);
  await Promise.all([...all, short]);
  assert.deepEqual(held, ["b", "c", "d", "e"]);
});

test("heard (12-21 N2): words put into a session after a call began count for that call and that session only", () => {
  const heard = createHeard({ keep: 2 });
  heard.said("s1");
  const early = heard.since("s1");
  const other = heard.since("s2");
  assert.equal(early(), false, "words before the call began");
  heard.said("s1");
  assert.equal(early(), true);
  assert.equal(other(), false);
  assert.equal(heard.since(undefined)(), false);
  heard.said("s2");
  heard.said("s3");
  heard.said("s4"); // s1 is dropped (only the last two kept): a call still on it reads it as nothing new
  assert.equal(heard.since("s1")(), false);
});

test("learner: the note added after misheard words is not part of what the user said, neither the task nor a correction", async () => {
  const store = createMemoryStore({ file: "/h/m.json", fs: memFs() });
  await store.put({ id: "m1", app: BROWSER, site: "a.example", ...search });
  const asked = [];
  const learner = createLearner({ store, review: null, corrected: async (q) => { asked.push(q); return false; } });
  const NOTE = "\n[Qiao] 名字多半听错了：说的应该是「甲」（正开着）。";
  const s = { id: "n" };
  learner.onEvent(s, userMsg(`搜一下小猫${NOTE}`));
  learner.delivered("n", ["m1"]);
  learner.onEvent(s, { type: "step/start" });
  learner.onDesktop("n", searchRan("a.example"));
  learner.onEvent(s, end());
  await learner.settle();
  learner.onEvent(s, userMsg(`关掉佳${NOTE}`));
  await learner.settle();
  assert.deepEqual(asked.map((q) => [q.ask, q.text]), [["搜一下小猫", "关掉佳"]]);
});

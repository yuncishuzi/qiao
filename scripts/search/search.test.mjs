// vendor/dsh/node --test scripts/search/search.test.mjs
// dsh-qiao-search (global search palette): the session index (node:sqlite, trigram FTS), Bot parts
// collapsed to one row, delivered files, project files through dsh's packaged rg, the open allow
// list, and the browser half's store and layout (stub loader and stub React, no DOM).
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-search");
const host = await import(join(PLUGIN, "index.js"));

function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => (name === "react" ? { createElement: () => null, Fragment: "f" } : {});
  new Function("window", readFileSync(join(PLUGIN, "client.js"), "utf8"))(window);
  return exported;
}
const client = loadClient().__test;

const text = (value) => [{ type: "text", text: value }];
const user = (seq, time, value) => ({ type: "user/message", seq, time, data: { content: text(value) } });
const reply = (seq, time, value) => ({ type: "assistant/message", seq, time, data: { message: { content: [{ type: "reasoning", text: "思考里的季度报告不算" }, ...text(value)] } } });
const titled = (seq, time, value) => ({ type: "session/title", seq, time, data: { title: value } });
const presented = (seq, time, paths) => ({ type: "deliverables/presented", seq, time, data: { turn: 1, callId: "c", files: paths.map((path) => ({ path })) } });

/** A fake corpus: id → { header, events, revision }. */
function corpus(sessions) {
  const store = new Map(sessions.map((session) => [session.header.id, { revision: "1", ...session }]));
  const reads = [];
  return {
    store,
    reads,
    listSnapshots: async () => [...store.values()].map(({ header, revision }) => ({ header, revision })),
    readEvents: async (id) => {
      reads.push(id);
      return store.get(id)?.events;
    },
  };
}
const header = (id, createdAt = 1, extra = {}) => ({ id, createdAt, cwd: "/Users/me/经营分析", ...extra });

async function indexOf(sessions) {
  const source = corpus(sessions);
  const index = host.createSessionIndex({ DatabaseSync, listSnapshots: source.listSnapshots, readEvents: source.readEvents });
  await index.sync();
  return { index, source };
}

test("a Chinese phrase matches inside a long sentence; a two-character word goes through instr", async () => {
  const { index } = await indexOf([
    { header: header("a", 1), events: [titled(1, 10, "收入拆分"), user(2, 11, "把Q3季度报告的收入部分改成按渠道拆分，图表用柱状图")] },
    { header: header("b", 2), events: [user(1, 20, "竞品的定价整理成表")] },
  ]);
  const hits = index.searchSessions("季度报告");
  assert.deepEqual(hits.map((hit) => hit.id), ["a"]);
  assert.match(hits[0].snippet, /季度报告/);
  assert.deepEqual(index.searchSessions("定价").map((hit) => hit.id), ["b"]);
  assert.deepEqual(index.searchSessions("q3季").map((hit) => hit.id), ["a"], "case-insensitive");
  // reasoning is not indexed
  assert.deepEqual(index.searchSessions("思考里的"), []);
});

test("title hits come before body hits, each newest first; one row per session", async () => {
  const { index } = await indexOf([
    { header: header("old-title", 1), events: [titled(1, 100, "季度报告初稿")] },
    { header: header("new-body", 2), events: [user(1, 500, "季度报告周五前给老板"), user(2, 501, "季度报告另做一份 PPT")] },
    { header: header("new-title", 3), events: [titled(1, 300, "季度报告数据核对"), user(2, 300, "季度报告里退款对不上")] },
  ]);
  const hits = index.searchSessions("季度报告");
  assert.deepEqual(hits.map((hit) => [hit.id, hit.titleHit]), [["new-title", true], ["old-title", true], ["new-body", false]]);
});

test("subagent sessions stay out; a changed revision is read again, a gone session dropped", async () => {
  const { index, source } = await indexOf([
    { header: header("main", 1), events: [user(1, 10, "海报主标题换成囤货季")] },
    { header: header("sub", 2, { origin: "subagent", parentSession: "main" }), events: [user(1, 20, "海报子任务")] },
  ]);
  assert.deepEqual(index.searchSessions("海报").map((hit) => hit.id), ["main"]);
  assert.deepEqual(source.reads, ["main"]);
  source.store.get("main").events.push(user(2, 30, "按钮保留品牌蓝"));
  source.store.get("main").revision = "2";
  await index.sync();
  assert.deepEqual(index.searchSessions("品牌蓝").map((hit) => hit.id), ["main"]);
  source.store.delete("main");
  await index.sync();
  assert.deepEqual(index.searchSessions("海报"), []);
});

test("the query is a literal: quotes, *, % and FTS words change nothing", async () => {
  const { index } = await indexOf([
    { header: header("q", 1), events: [user(1, 10, 'he said "OR" 50% *done* NEAR x')] },
    { header: header("other", 2), events: [user(1, 20, "nothing here at all, done")] },
  ]);
  assert.deepEqual(index.searchSessions('"OR"').map((hit) => hit.id), ["q"]);
  assert.deepEqual(index.searchSessions("50%").map((hit) => hit.id), ["q"]);
  assert.deepEqual(index.searchSessions("*done*").map((hit) => hit.id), ["q"]);
  assert.deepEqual(index.searchSessions("%").map((hit) => hit.id), ["q"]);
  assert.deepEqual(index.searchSessions('" OR "'), []);
  assert.deepEqual(index.searchSessions("NEAR(x"), []);
  assert.equal(host.normalizeQuery("x".repeat(500)).length, host.MAX_QUERY);
});

test("a Bot's parts and a group's member Sessions collapse to one row; a deleted Bot's are hidden", () => {
  const hits = [{ id: "p2" }, { id: "agent" }, { id: "p1" }, { id: "g1" }, { id: "g2" }, { id: "gone" }];
  const owners = { p1: { kind: "bot", botId: "b" }, p2: { kind: "bot", botId: "b" }, g1: { kind: "room", roomId: "r" }, g2: { kind: "room", roomId: "r" }, gone: { kind: "hidden" } };
  const rows = host.collapseOwners(hits, (id) => owners[id] ?? { kind: "agent" });
  assert.deepEqual(rows.map((row) => row.id), ["p2", "agent", "g1"]);
});

test("delivered files: one row per path (the newest), matched by name or session title, missing checked", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qiao-search-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const here = join(dir, "Q3 季度报告.docx");
  writeFileSync(here, "x");
  const gone = join(dir, "季度报告-数据底稿.xlsx");
  const { index } = await indexOf([
    { header: header("a", 1), events: [titled(1, 1, "Q3 季度报告初稿"), presented(2, 10, [here]), presented(3, 50, [here])] },
    { header: header("b", 2), events: [titled(1, 1, "数据核对"), presented(2, 20, [gone])] },
  ]);
  const files = index.deliveredFiles();
  assert.deepEqual(files.map((file) => [file.name, file.time]), [["Q3 季度报告.docx", 50], ["季度报告-数据底稿.xlsx", 20]]);
  assert.deepEqual(host.matchDelivered(files, "初稿").map((file) => file.name), ["Q3 季度报告.docx"]);
  const handler = host.createHandler({ index, project: null, bot: () => undefined, skills: () => undefined });
  const value = await handler.handle({ op: "local", q: "季度报告" });
  assert.deepEqual(value.files.map((file) => [file.name, file.delivered, file.missing]), [["Q3 季度报告.docx", true, false], ["季度报告-数据底稿.xlsx", true, true]]);
  assert.deepEqual(value.sessions.map((session) => session.id), ["a"]);
  // Only paths of a result open; a missing one says so.
  const opened = [];
  const opener = host.createHandler({ index, project: null, bot: () => undefined, skills: () => undefined, open: async (path) => opened.push(path) });
  await opener.handle({ op: "local", q: "季度报告" });
  await assert.rejects(opener.handle({ op: "open", path: "/etc/passwd" }), { code: "search/not-found" });
  await assert.rejects(opener.handle({ op: "open", path: gone }), { code: "search/missing" });
  assert.deepEqual(await opener.handle({ op: "open", path: here }), { opened: true });
  assert.deepEqual(opened, [here]);
});

test("Bot sessions come back as one row per Bot or group with its names; memories and MCP from the team", async () => {
  const { index } = await indexOf([
    { header: header("chat-1", 1), events: [user(1, 10, "季度报告退款对不上")] },
    { header: header("chat-2", 2), events: [user(1, 20, "季度报告再核一次")] },
    { header: header("room-a", 3), events: [user(1, 30, "季度报告周五给老板")] },
    { header: header("room-b", 4), events: [user(1, 40, "季度报告 PPT 另做")] },
  ]);
  const owners = { "chat-1": { kind: "bot", botId: "b1" }, "chat-2": { kind: "bot", botId: "b1" }, "room-a": { kind: "room", roomId: "r1" }, "room-b": { kind: "room", roomId: "r1" } };
  const bot = {
    searchContext: async () => ({ owner: (id) => owners[id] ?? { kind: "agent" }, bots: { b1: { id: "b1", name: "财务小陈", color: "green" }, b2: { id: "b2", name: "小巧", color: null } }, rooms: { r1: { id: "r1", name: "经营周会", members: ["b1", "b2"] } }, botWorkspace: () => false }),
    memorySearch: async () => [{ scope: "own", botId: "b1", text: "季度报告的退款口径用到账日" }, { scope: "group", roomId: "r1", text: "老板看季度报告只看前两页" }],
    mcpServers: async () => [{ name: "飞书文档", description: "读写飞书云文档" }],
  };
  const skills = { general: async () => ({ personal: [{ name: "季度报告", description: "从数据底稿生成季度报告初稿" }], team: [], builtin: [{ name: "ppt-maker", description: "按大纲生成演示文稿" }] }) };
  const handler = host.createHandler({ index, project: null, bot: () => bot, skills: () => skills });
  const value = await handler.handle({ op: "local", q: "季度报告" });
  // Each row opens the Bot or group at the message the snippet comes from (the newest hit of the newest part).
  assert.deepEqual(value.sessions.map((row) => [row.kind, row.open]), [["room", { kind: "bot", id: "r1", at: { sessionId: "room-b", seq: 1, time: 40 } }], ["bot", { kind: "bot", id: "b1", at: { sessionId: "chat-2", seq: 1, time: 20 } }]]);
  assert.equal(value.sessions[0].room.members.length, 2);
  assert.deepEqual(value.botMemories.map((row) => [row.scope, row.bot?.name ?? row.room?.name]), [["own", "财务小陈"], ["group", "经营周会"]]);
  assert.deepEqual(value.extensions.map((row) => [row.type, row.name]), [["skill", "季度报告"]]);
  assert.deepEqual((await handler.handle({ op: "local", q: "飞书" })).extensions.map((row) => row.type), ["mcp"]);
});

test("a hit's message travels to the page: seq, time and turn of the matched message, through the collapsed row", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qiao-search-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const picture = join(dir, "自画像.png");
  writeFileSync(picture, "x");
  const turnStart = (seq, time, turn) => ({ type: "turn/start", seq, time, data: { turn } });
  const said = (seq, time, value, turn) => ({ type: "assistant/message", seq, time, data: { turn, message: { content: text(value) } } });
  // A long Bot chat in two parts: the hit is far back in the earlier part; the newer part matches only by title.
  const older = [titled(0, 1, "小巧")];
  for (let i = 1; i <= 300; i += 1) older.push(i === 39 ? turnStart(i, 1039, 9) : i === 40 ? user(i, 1040, "画一个你的自画像") : i % 2 ? user(i, 1000 + i, `第 ${i} 句`) : said(i, 1000 + i, `回 ${i}`, 7));
  older.push({ type: "deliverables/presented", seq: 301, time: 2000, data: { turn: 9, files: [{ path: picture, description: "自画像" }] } });
  const { index } = await indexOf([
    { header: header("part-1", 1), events: older },
    { header: header("part-2", 2), events: [titled(1, 3000, "小巧的自画像"), user(2, 3001, "今天天气")] },
    { header: header("seat", 3), events: [said(5, 500, "群里交的自画像草稿", 2)] },
    { header: header("work", 4), events: [turnStart(1, 600, 3), user(2, 601, "自画像的配色")] },
  ]);
  const owners = { "part-1": { kind: "bot", botId: "m1" }, "part-2": { kind: "bot", botId: "m1" }, seat: { kind: "room", roomId: "r1", botId: "b2" } };
  const bot = { searchContext: async () => ({ owner: (id) => owners[id] ?? { kind: "agent" }, bots: { m1: { id: "m1", name: "小巧" }, b2: { id: "b2", name: "阿岚" } }, rooms: { r1: { id: "r1", name: "周会", members: ["m1", "b2"] } }, botWorkspace: () => false }) };
  const hits = index.searchSessions("自画像");
  assert.deepEqual(hits.find((hit) => hit.id === "part-1").at, { sessionId: "part-1", seq: 40, time: 1040, turn: 9 });
  assert.equal(hits.find((hit) => hit.id === "part-2").at, null, "a title-only hit has no message");
  const handler = host.createHandler({ index, project: null, bot: () => bot });
  const value = await handler.handle({ op: "local", q: "自画像" });
  const rows = Object.fromEntries(value.sessions.map((row) => [row.kind, row]));
  // The Bot's row is the newer part (title hit) but lands on the earlier part's message.
  assert.deepEqual(rows.bot.open, { kind: "bot", id: "m1", at: { sessionId: "part-1", seq: 40, time: 1040, turn: 9 } });
  assert.match(rows.bot.snippet, /自画像/);
  // A group member's seat: the member goes along, the page matches its post in the group by time.
  assert.deepEqual(rows.room.open, { kind: "bot", id: "r1", at: { sessionId: "seat", seq: 5, time: 500, turn: 2, botId: "b2" } });
  // An Agent session: seq and turn (the user message belongs to the turn started before it).
  assert.deepEqual(rows.agent.open, { kind: "session", id: "work", at: { sessionId: "work", seq: 2, time: 601, turn: 3 } });
  // A delivered file goes back to the message that handed it over.
  const file = value.files.find((row) => row.path === picture);
  assert.deepEqual(file.open, { kind: "bot", id: "m1", at: { sessionId: "part-1", seq: 301, time: 2000, turn: 9 } });
  assert.equal(file.seq, undefined, "seq rides in open, not on the row");
  // Short queries (instr path) carry the message too.
  assert.equal(index.searchSessions("画像").find((hit) => hit.id === "part-1").at.seq, 40);
});

test("Bot avatars: each Bot carries its face key (rows, group members, memories); a group row is titled with the group's name", async () => {
  const { index } = await indexOf([
    { header: header("chat-1", 1), events: [titled(1, 10, "小巧"), user(2, 10, "季度报告退款")] },
    { header: header("seat-1", 2), events: [titled(1, 20, "阿岚 · Qiao 迭代小组"), user(2, 20, "季度报告周五给老板")] },
  ]);
  const owners = { "chat-1": { kind: "bot", botId: "m1" }, "seat-1": { kind: "room", roomId: "r1" } };
  const bot = {
    searchContext: async () => ({ owner: (id) => owners[id] ?? { kind: "agent" }, bots: { m1: { id: "m1", name: "小巧", color: null, face: "a1b2c3d4e5f6" }, b2: { id: "b2", name: "阿岚", color: "green", face: null } }, rooms: { r1: { id: "r1", name: "Qiao 迭代小组", members: ["m1", "b2"] } }, botWorkspace: () => false }),
    memorySearch: async () => [{ scope: "own", botId: "m1", text: "季度报告用公司模板" }],
  };
  const handler = host.createHandler({ index, project: null, bot: () => bot });
  const value = await handler.handle({ op: "local", q: "季度报告" });
  const room = value.sessions.find((row) => row.kind === "room");
  assert.equal(room.title, "Qiao 迭代小组");
  assert.deepEqual(room.room.members.map((member) => [member.name, member.face]), [["小巧", "a1b2c3d4e5f6"], ["阿岚", null]]);
  const own = value.sessions.find((row) => row.kind === "bot");
  assert.deepEqual([own.title, own.bot.face], ["小巧", "a1b2c3d4e5f6"]);
  assert.equal(value.botMemories[0].bot.face, "a1b2c3d4e5f6");
  // Recent (empty query): the same row, the same title.
  assert.equal((await handler.handle({ op: "local", q: "" })).sessions.find((row) => row.kind === "room").title, "Qiao 迭代小组");
  // The page asks for the picture by Bot id and key; no key, no picture (the initial stays).
  assert.equal(client.faceUrl({ id: "m1", face: "a1b2c3d4e5f6" }), "api/qiao-search/face?bot=m1&v=a1b2c3d4e5f6");
  assert.equal(client.faceUrl({ id: "b2", face: null }), null);
  assert.equal(client.faceUrl({ id: "a&b", face: "k" }), "api/qiao-search/face?bot=a%26b&v=k");
});

test("face route: the Bot's picture from qiao-bot, cacheable; unknown Bot or no team is a 404", async () => {
  const asked = [];
  const team = { avatar: async (id) => (asked.push(id), id === "m1" ? { type: "image/svg+xml", body: "<svg/>" } : null) };
  const ok = await host.faceResponse(new Request("http://x/api/qiao-search/face?bot=m1&v=k"), () => team);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "image/svg+xml");
  assert.match(ok.headers.get("cache-control"), /max-age/);
  assert.match(ok.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(await ok.text(), "<svg/>");
  assert.equal((await host.faceResponse(new Request("http://x/api/qiao-search/face?bot=gone"), () => team)).status, 404);
  assert.equal((await host.faceResponse(new Request("http://x/api/qiao-search/face"), () => team)).status, 404);
  assert.deepEqual(asked, ["m1", "gone"]);
  assert.equal((await host.faceResponse(new Request("http://x/api/qiao-search/face?bot=m1"), () => undefined)).status, 404);
  assert.equal((await host.faceResponse(new Request("http://x/api/qiao-search/face?bot=m1"), () => ({ avatar: async () => { throw new Error("x"); } }))).status, 404);
});

test("cloud: a 404 (older knowledge base) or no sign-in is unavailable, not an error", async () => {
  const unsigned = host.createHandler({ index: null, project: null });
  assert.deepEqual(await unsigned.handle({ op: "cloud", q: "x" }), { unavailable: true });
  const old = host.createHandler({ index: null, project: null, cloudFetch: async () => new Response("{}", { status: 404 }) });
  assert.deepEqual(await old.handle({ op: "cloud", q: "x" }), { unavailable: true });
  let asked = null;
  const current = host.createHandler({ index: null, project: null, cloudFetch: async (q) => {
    asked = q;
    return Response.json({ documents: [{ id: "d", name: "季度报告.pdf", status: "processing" }], memories: [] });
  } });
  assert.deepEqual(await current.handle({ op: "cloud", q: "  季度报告 " }), { documents: [{ id: "d", name: "季度报告.pdf", status: "processing" }], memories: [] });
  assert.equal(asked, "季度报告");
});

const rg = host.resolveRg();
test("project files: rg keeps .gitignore, a list past the cap is cut, names match without case", { skip: rg === null && "no packaged rg here" }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "qiao-search-proj-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // Not a git repository: .gitignore still counts (most Qiao projects are plain folders).
  mkdirSync(join(root, "build"));
  writeFileSync(join(root, ".gitignore"), "build/\n");
  writeFileSync(join(root, "Pricing_Calc.py"), "");
  writeFileSync(join(root, "build", "pricing-out.py"), "");
  for (let i = 0; i < 5; i++) writeFileSync(join(root, `n${i}.txt`), "");
  const project = host.createProjectFiles({ roots: () => [root], list: (dir) => host.listFiles(rg, dir) });
  const found = await project.search("PRICING", 20, 5000);
  assert.deepEqual(found.files.map((file) => file.name), ["Pricing_Calc.py"]);
  assert.equal(found.loading, false);
  const capped = await host.listFiles(rg, root, { max: 3 });
  assert.equal(capped.files.length, 3);
  assert.equal(capped.truncated, true);
});

test("project files: delivered first, a path both delivered and in a project shows once", () => {
  const merged = host.mergeFiles([{ path: "/p/a.docx", name: "a.docx" }], [{ path: "/p/a.docx", name: "a.docx" }, { path: "/p/b.docx", name: "b.docx" }]);
  assert.deepEqual(merged.map((file) => [file.path, file.delivered]), [["/p/a.docx", true], ["/p/b.docx", false]]);
});

test("the indexer yields to the host between slices", async () => {
  const sessions = Array.from({ length: 30 }, (_, i) => ({ header: header(`s${i}`, i), events: [user(1, i, `第 ${i} 个会话的内容`)] }));
  const source = corpus(sessions);
  let clock = 0;
  const index = host.createSessionIndex({ DatabaseSync, listSnapshots: source.listSnapshots, readEvents: async (id) => {
    clock += 5;
    return source.readEvents(id);
  }, now: () => clock, sliceMs: 8 });
  // Reads that resolve at once never leave the microtask queue: only a yield lets this run before the sync ends.
  let ran = false;
  setImmediate(() => {
    ran = true;
  });
  await index.sync();
  assert.ok(ran, "the host got a turn while indexing");
  assert.equal(index.searchSessions("会话的内容").length, 30);
});

test("palette: no knowledge base here — no tab, no group, no deep search; memory waits for the cloud half and hides without it", () => {
  const base = { open: true, q: "季度报告", tab: "all", sel: 0, seq: 1, local: { q: "季度报告", data: { sessions: [{ id: "a", kind: "agent", title: "Q3 季度报告", open: { kind: "session", id: "a" } }], files: [], botMemories: [], extensions: [] } }, deep: { q: null, state: "idle", hits: [] } };
  const loading = client.layoutOf({ ...base, cloud: { q: "季度报告", state: "loading", data: null } });
  assert.deepEqual(loading.groups.map((group) => [group.key, group.spin]), [["sess", false], ["mem", true]]);
  const gone = client.layoutOf({ ...base, cloud: { q: "季度报告", state: "unavailable", data: { unavailable: true } } });
  assert.deepEqual(gone.groups.map((group) => group.key), ["sess"]);
  const none = client.layoutOf({ ...base, local: { q: "季度报告", data: { sessions: [], files: [], botMemories: [], extensions: [] } }, cloud: { q: "季度报告", state: "unavailable", data: { unavailable: true } } });
  assert.equal(none.empty, true);
  assert.deepEqual(none.items.map((it) => it.k), ["arch"]);
  assert.equal(client.parsing({ status: "pending" }), true);
  assert.equal(client.parsing({ status: "processing" }), true);
  assert.equal(client.parsing({ status: "failed" }), false);
  assert.equal(client.parsing({ status: "ready" }), false);
  assert.equal(client.parsing({}), false);
});

test("palette store: local after 80 ms, cloud after 300 ms, a newer query aborts the older", async () => {
  const calls = [];
  const timers = [];
  const store = client.createStore({
    postImpl: (body, signal) => {
      calls.push({ ...body, signal });
      return new Promise(() => {});
    },
    schedule: (fn, ms) => (timers.push({ fn, ms }), timers.length - 1),
    cancel: (id) => {
      timers[id].fn = null;
    },
  });
  store.open();
  timers[0].fn();
  timers[0].fn = null;
  store.setQuery("季");
  store.setQuery("季度");
  assert.deepEqual(timers.filter((timer) => timer.fn !== null).map((timer) => timer.ms), [80, 300]);
  for (const timer of timers) timer.fn?.();
  assert.deepEqual(calls.map((call) => [call.op, call.q]), [["local", ""], ["local", "季度"], ["cloud", "季度"]]);
  assert.equal(calls[0].signal.aborted, true);
  store.close();
  store.open();
  assert.equal(store.getSnapshot().q, "季度", "the query stays for the next open");
});

// ---- fix/search-thumbs ----

test("thumbnails: the route is registered with a buffered body (a streamed GET body made dsh's bridge answer 400)", async () => {
  const routes = [];
  const disposers = [];
  const ctx = {
    inject: () => {},
    effect: (fn) => {
      const dispose = fn();
      if (typeof dispose === "function") disposers.push(dispose);
    },
    connection: { fetch: { register: (route) => (routes.push(route), () => {}) } },
    sessionPersistence: { list: async () => [] },
  };
  host.apply(ctx, {});
  for (const dispose of disposers) dispose();
  const thumb = routes.find((route) => route.path === host.THUMB_ROUTE);
  assert.deepEqual(thumb.methods, ["GET"]);
  assert.equal(thumb.requestBody, "buffered");
  // What the bridge does for a route without one: a GET Request with a body stream, which throws.
  assert.throws(() => new Request("http://x/api/qiao-search/thumb", { method: "GET", body: new ReadableStream(), duplex: "half" }), TypeError);
  for (const route of routes) assert.equal(route.requestBody, "buffered", route.path);
});

test("thumbnails: only absolute image paths of recent results; content-length is the file actually sent", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "qiao-search-thumb-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const png = join(dir, "门店人流.png");
  const other = join(dir, "other.png");
  const small = join(dir, "small.png");
  writeFileSync(png, Buffer.alloc(300, 1));
  writeFileSync(other, Buffer.alloc(10, 2));
  writeFileSync(small, Buffer.alloc(42, 3));
  const allowed = host.createAllowList();
  allowed.add([png, "relative/a.png", "-rf.png"]);
  const get = (path, make) => host.thumbResponse(new Request(`http://x/api/qiao-search/thumb?path=${encodeURIComponent(path)}`), () => allowed, make);
  assert.equal((await get(png, async () => null)).status, 404, "no thumbnail");
  const original = await get(png, async (path) => ({ path, type: "image/png" }));
  assert.equal(original.status, 200);
  assert.equal(original.headers.get("content-length"), "300");
  assert.equal((await original.arrayBuffer()).byteLength, 300);
  // The thumbnail file is what goes out, with its own size.
  const resized = await get(png, async () => ({ path: small, type: "image/png" }));
  assert.equal(resized.headers.get("content-length"), "42");
  assert.equal((await resized.arrayBuffer()).byteLength, 42);
  assert.equal((await get(other, async (path) => ({ path, type: "image/png" }))).status, 404, "not in a result");
  assert.equal((await get("relative/a.png", async (path) => ({ path, type: "image/png" }))).status, 404, "relative paths never enter the list");
  assert.equal((await get("-rf.png", async (path) => ({ path, type: "image/png" }))).status, 404);
  assert.equal(allowed.has("relative/a.png"), false);
  assert.equal((await host.thumbResponse(new Request(`http://x/t?path=${encodeURIComponent(png)}`), () => null)).status, 404, "before the first search");
});

test("allow list: a bounded LRU of paths, wide enough for fast typing with lazy thumbnails", () => {
  const list = host.createAllowList(3);
  list.add(["/a", "/b"]);
  for (let i = 0; i < 10; i++) list.add([]);
  assert.equal(list.has("/a"), true, "empty result sets do not push paths out");
  list.add(["/c"]);
  list.add(["/a"]);
  list.add(["/d"]);
  assert.deepEqual(["/a", "/b", "/c", "/d"].map((path) => list.has(path)), [true, false, true, true]);
  assert.equal(list.size, 3);
  assert.equal(host.ALLOWED_PATHS >= 500, true);
});

test("session time is the last user or assistant message, not events written when the app starts", async () => {
  const { index } = await indexOf([
    { header: header("old", 5), events: [titled(1, 10, "打开示例页面"), user(2, 1000, "打开示例页面获取标题"), reply(3, 2000, "好的"), { type: "model/selection", seq: 4, time: 9_000_000, data: {} }, { type: "session/end-seed", seq: 5, time: 9_000_001, data: {} }] },
    { header: header("new", 6), events: [user(1, 5000, "今日工作安排")] },
    { header: header("blank", 7), events: [{ type: "permission/preset", seq: 0, time: 9_000_002, data: {} }] },
  ]);
  assert.deepEqual(index.recentSessions(10).map((session) => [session.id, session.updatedAt]), [["new", 5000], ["old", 2000]], "an empty draft is not recent");
  assert.equal(index.session("blank").updatedAt, 7, "no messages: the creation time");
});

test("delivered paths: relative ones resolve against the session's folder; open never takes a relative path", async () => {
  const { index } = await indexOf([{ header: header("a", 1, { cwd: "/Users/me/经营分析" }), events: [presented(1, 10, ["交付/门店人流.png", "/abs/x.md"])] }]);
  assert.deepEqual(index.deliveredFiles().map((file) => [file.path, file.name]), [["/Users/me/经营分析/交付/门店人流.png", "门店人流.png"], ["/abs/x.md", "x.md"]]);
  assert.equal(host.deliveredPath("a.png", undefined), "a.png");
  const { index: loose } = await indexOf([{ header: header("b", 1, { cwd: undefined }), events: [presented(1, 10, ["-x.png"])] }]);
  const opened = [];
  const handler = host.createHandler({ index: loose, project: null, bot: () => undefined, skills: () => undefined, open: async (path) => opened.push(path), statFile: async () => ({ isFile: () => true }) });
  const value = await handler.handle({ op: "local", q: "" });
  assert.deepEqual(value.files.map((file) => [file.path, file.missing]), [["-x.png", true]]);
  await assert.rejects(handler.handle({ op: "open", path: "-x.png" }), { code: "search/not-found" });
  assert.deepEqual(opened, []);
});

test("only what the user wrote: injected user/message (runtime context, turn notes, Bot relays) stays out", async () => {
  const injected = (seq, kind, value) => ({ type: "user/message", seq, time: seq, data: { content: text(value), source: { kind } } });
  const { index } = await indexOf([{ header: header("bot", 1), events: [
    injected(1, "runtime-context", "运行环境说明季度报告"),
    injected(2, "qiao-turn-note", "给助手的说明季度报告"),
    injected(3, "bot", "别的助手转来的季度报告"),
    { type: "user/message", seq: 4, time: 4, data: { content: text("用户自己问的季度报告"), source: { kind: "user" } } },
    injected(5, "schedule", "定时任务：每周季度报告"),
  ] }]);
  assert.equal(index.session("bot").docs, 2);
  assert.equal(index.searchSessions("运行环境").length, 0);
  assert.equal(index.searchSessions("转来的").length, 0);
  assert.equal(index.searchSessions("用户自己问").length, 1);
  assert.equal(index.searchSessions("定时任务").length, 1);
});

test("delivered files match by what the user asked, the description and the reply of that turn", async () => {
  const { index } = await indexOf([{ header: header("bot", 1), events: [
    { type: "user/message", seq: 1, time: 1, data: { turn: 31, content: text("画一个你的自画像"), source: { kind: "user" } } },
    { type: "user/message", seq: 2, time: 2, data: { turn: 31, content: text("Time sampled while preparing turn 31"), source: { kind: "time-context" } } },
    { type: "assistant/message", seq: 3, time: 3, data: { turn: 31, message: { content: text("画好了，手绘水彩的底子") } } },
    { type: "deliverables/presented", seq: 4, time: 4, data: { turn: 31, files: [{ path: "/w/231543-插画-1.png" }, { path: "/w/b.pdf", description: "门店人流对比图表" }] } },
    { type: "deliverables/presented", seq: 5, time: 5, data: { turn: 32, files: [{ path: "/w/自画像说明.md" }] } },
  ] }]);
  const files = index.deliveredFiles();
  assert.deepEqual(host.matchDelivered(files, "自画像").map((file) => file.name), ["自画像说明.md", "231543-插画-1.png", "b.pdf"], "name hits first");
  assert.deepEqual(host.matchDelivered(files, "水彩").map((file) => file.name), ["231543-插画-1.png", "b.pdf"], "the reply only for files of its own turn");
  assert.deepEqual(host.matchDelivered(files, "人流").map((file) => file.name), ["b.pdf"]);
  const handler = host.createHandler({ index, project: null, bot: () => undefined, skills: () => undefined });
  const value = await handler.handle({ op: "local", q: "人流" });
  assert.equal(value.files[0].description, "门店人流对比图表");
  assert.equal(value.files[0].ask, undefined, "match-only context is not sent to the page");
});

test("index memory: newest messages per session, a global budget that drops the oldest sessions' bodies first", async () => {
  const many = Array.from({ length: 8 }, (_, i) => user(i, 100 + i, `第${i}条消息内容`));
  const source = corpus([
    { header: header("old", 1), events: [titled(0, 1, "老会话标题"), user(1, 10, "很久以前的季度报告讨论内容"), presented(2, 11, ["/p/old.docx"])] },
    { header: header("long", 2), events: many },
    { header: header("new", 3), events: [user(1, 500, "最近的季度报告讨论内容")] },
  ]);
  const index = host.createSessionIndex({ DatabaseSync, listSnapshots: source.listSnapshots, readEvents: source.readEvents, maxDocs: 3, maxChars: 40 });
  await index.sync();
  assert.deepEqual(index.searchSessions("条消息内容").map((hit) => hit.id), ["long"]);
  assert.equal(index.searchSessions("第4条").length, 0, "only the newest 3 of 8");
  assert.equal(index.searchSessions("第7条").length, 1);
  assert.equal(index.session("long").docs, 3);
  // 40 chars: the oldest session's body goes; its title and delivered file stay.
  assert.deepEqual(index.searchSessions("季度报告讨论").map((hit) => hit.id), ["new"]);
  assert.equal(index.session("old").dropped, true);
  assert.deepEqual(index.searchSessions("老会话").map((hit) => hit.id), ["old"]);
  assert.deepEqual(index.deliveredFiles().map((file) => file.path), ["/p/old.docx"]);
  assert.ok(index.stats().chars <= 40);
});

test("index updates: a changed session reads only its new events; a history rewrite reads it all again", async () => {
  const source = corpus([{ header: header("a", 1), events: [user(0, 10, "第一句话在这里"), reply(1, 11, "第二句回答在这里")] }]);
  const froms = [];
  const index = host.createSessionIndex({ DatabaseSync, listSnapshots: source.listSnapshots, readEvents: async (id, from) => {
    froms.push(from);
    return source.store.get(id).events; // more than asked: the index filters by seq
  }, maxDocs: 3 });
  await index.sync();
  const s = source.store.get("a");
  s.events.push(user(2, 20, "第三句追加内容"), reply(3, 21, "第四句追加回答"));
  s.revision = "2";
  await index.sync();
  assert.deepEqual(froms, [0, 2]);
  assert.deepEqual(index.searchSessions("追加").map((hit) => hit.id), ["a"]);
  assert.equal(index.searchSessions("第一句").length, 0, "past the per-session cap, the oldest goes");
  assert.equal(index.session("a").docs, 3);
  assert.equal(index.session("a").updatedAt, 21);
  // A replace surfaceOp rewrites earlier events: the whole session is read again.
  s.events.push({ type: "assistant/message", seq: 4, time: 30, surfaceOp: { startSeq: 1, endSeq: 3 }, data: { message: { content: text("改写后的回答") } } });
  s.revision = "3";
  await index.sync();
  assert.deepEqual(froms, [0, 2, 4, 0]);
  assert.deepEqual(index.searchSessions("改写后").map((hit) => hit.id), ["a"]);
  // A big session is written in batches with yields in between.
  const big = corpus([{ header: header("big", 1), events: Array.from({ length: 180 }, (_, i) => user(i, i, `大会话第${i}条`)) }]);
  let clock = 0;
  const slow = host.createSessionIndex({ DatabaseSync, listSnapshots: big.listSnapshots, readEvents: big.readEvents, now: () => (clock += 10), sliceMs: 8 });
  let turns = 0;
  const tick = () => setImmediate(() => {
    turns += 1;
    if (turns < 50) tick();
  });
  tick();
  await slow.sync();
  assert.ok(turns >= 3, `the host got turns inside one session (${turns})`);
  assert.equal(slow.searchSessions("大会话第17").length, 1);
});

test("one- and two-character queries fold case the JS way (not SQLite's ASCII lower())", async () => {
  const { index } = await indexOf([{ header: header("a", 1), events: [user(1, 10, "ÄÖ Straße")] }, { header: header("b", 2), events: [user(1, 20, "nothing")] }]);
  assert.deepEqual(index.searchSessions("äö").map((hit) => hit.id), ["a"]);
  assert.deepEqual(index.searchSessions("Ä").map((hit) => hit.id), ["a"]);
});

test("background warm-up: the index builds ~10 s after start without a query; stopping first cancels it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let listed = 0;
  const disposers = [];
  const ctx = {
    inject: () => {},
    effect: (fn) => {
      const dispose = fn();
      if (typeof dispose === "function") disposers.push(dispose);
    },
    connection: { fetch: { register: () => () => {} } },
    sessionPersistence: { list: async () => (listed += 1, []) },
  };
  host.apply(ctx, {});
  t.mock.timers.tick(host.WARM_DELAY_MS - 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(listed, 0, "not during startup");
  t.mock.timers.tick(1);
  for (let i = 0; i < 20 && listed === 0; i++) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(listed, 1, "built in the background");
  for (const dispose of disposers) dispose();
  let ran = false;
  const cancel = host.scheduleWarmUp(() => (ran = true), 100);
  cancel();
  t.mock.timers.tick(200);
  assert.equal(ran, false);
});

test("delivered file source: a Bot or group name already in the session title is not repeated", () => {
  const t = (key) => (key === "untitled" ? "未命名会话" : key);
  const room = { id: "r", name: "Qiao 迭代小组", members: [] };
  assert.equal(client.sourceText(t, { sessionTitle: "小满 · Qiao 迭代小组", room }), "小满 · Qiao 迭代小组");
  assert.equal(client.sourceText(t, { sessionTitle: "Qiao 迭代小组", room }), "Qiao 迭代小组");
  assert.equal(client.sourceText(t, { sessionTitle: "小满", bot: { id: "b", name: "小满" } }), "小满");
  assert.equal(client.sourceText(t, { sessionTitle: "经营周会", bot: { id: "b", name: "小巧" } }), "经营周会 · 小巧");
  assert.equal(client.sourceText(t, { sessionTitle: "", room }), "Qiao 迭代小组");
  assert.equal(client.sourceText(t, { sessionTitle: "Q3 季度报告初稿" }), "Q3 季度报告初稿");
  assert.equal(client.sourceText(t, { sessionTitle: "" }), "未命名会话");
});

test("⌘K: not taken while a visible modal is open or the terminal has focus; popovers and hidden dialogs do not block it", () => {
  const mod = client.IS_MAC ? { metaKey: true } : { ctrlKey: true };
  const key = { code: "KeyK", ...mod };
  // A tiny DOM: attributes, closest() over a parent chain, rects, computed style.
  const el = ({ attrs = {}, parent = null, rects = 1, style = {}, cls = "" } = {}) => ({
    attrs, parent, cls,
    getClientRects: () => Array.from({ length: rects }),
    style,
    matches(selector) {
      return selector.split(",").map((part) => part.trim()).some((part) => {
        if (part.startsWith(".")) return this.cls.split(" ").includes(part.slice(1));
        const m = part.match(/^\[([\w-]+)(?:='([^']*)')?\]$/);
        return m !== null && (m[2] === undefined ? m[1] in this.attrs : this.attrs[m[1]] === m[2]);
      });
    },
    closest(selector) {
      for (let node = this; node; node = node.parent) if (node.matches(selector)) return node;
      return null;
    },
  });
  const doc = (nodes, active = null) => ({
    activeElement: active,
    defaultView: { getComputedStyle: (node) => ({ visibility: node.style.visibility ?? "visible", display: node.style.display ?? "block" }) },
    querySelectorAll: (selector) => nodes.filter((node) => node.matches(selector)),
  });
  assert.equal(client.shortcutAllowed(key, doc([])), true);
  assert.equal(client.shortcutAllowed({ ...key, shiftKey: true }, doc([])), false);
  assert.equal(client.shortcutAllowed({ code: "KeyK" }, doc([])), false);
  assert.equal(client.shortcutAllowed(key, doc([], el({ parent: el({ cls: "xterm" }) }))), false, "terminal");
  // Modal-like and visible: blocks.
  assert.equal(client.shortcutAllowed(key, doc([el({ attrs: { role: "dialog", "aria-modal": "true" } })])), false, "dsh Modal / Qiao dialog");
  assert.equal(client.shortcutAllowed(key, doc([el({ attrs: { role: "alertdialog" } })])), false, "alertdialog");
  assert.equal(client.shortcutAllowed(key, doc([el({ attrs: { "data-shortcut-modal": "" } })])), false, "dsh shortcut modal marker");
  // Non-modal popovers (role=dialog only): do not block.
  assert.equal(client.shortcutAllowed(key, doc([el({ attrs: { role: "dialog", "aria-label": "名片" }, cls: "qbt-name-card" })])), true, "popover");
  // Modal but not on screen: does not block.
  assert.equal(client.shortcutAllowed(key, doc([el({ attrs: { "aria-modal": "true" }, rects: 0 })])), true, "display:none (no boxes)");
  assert.equal(client.shortcutAllowed(key, doc([el({ attrs: { "aria-modal": "true" }, style: { visibility: "hidden" } })])), true, "visibility:hidden");
  // The palette's own dialog: ⌘K closes it.
  assert.equal(client.shortcutAllowed(key, doc([el({ attrs: { "aria-modal": "true" }, parent: el({ cls: "qsr-scrim" }) })])), true);
});

test("phone app: no sidebar row, no overlay, no shortcut", () => {
  globalThis.__QIAO_PHONE__ = true;
  try {
    const touched = [];
    const ctx = new Proxy({}, { get: (_, key) => (touched.push(key), () => {}) });
    loadClient().apply(ctx);
    assert.deepEqual(touched, []);
  } finally {
    delete globalThis.__QIAO_PHONE__;
  }
});

test("while the index builds: spinner and skeleton rows in the sessions group, no empty state, polled every second until done", async () => {
  const replies = [];
  const timers = [];
  const store = client.createStore({
    postImpl: (body) => new Promise((resolve) => replies.push({ body, resolve })),
    schedule: (fn, ms) => (timers.push({ fn, ms }), timers.length - 1),
    cancel: (id) => {
      timers[id].fn = null;
    },
  });
  const pending = () => timers.filter((timer) => timer.fn !== null);
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const fire = (timer) => {
    const fn = timer.fn;
    timer.fn = null;
    fn();
  };
  store.open();
  fire(pending()[0]);
  const building = { sessions: [], files: [], botMemories: [], extensions: [], indexing: true };
  replies.shift().resolve(building);
  await flush();
  let view = client.layoutOf(store.getSnapshot());
  assert.deepEqual(view.groups.map((group) => [group.key, group.label, group.spin, group.skeleton]), [["sess", "group.recentSess", true, 3]]);
  assert.equal(view.items.length, 0, "skeleton rows are not selectable");
  assert.deepEqual(pending().map((timer) => timer.ms), [1000]);
  // A query with nothing found yet: still the loading group, not 「没有找到」.
  const typed = { ...store.getSnapshot(), q: "季度", local: { q: "季度", data: building }, cloud: { q: "季度", state: "unavailable", data: { unavailable: true } } };
  view = client.layoutOf(typed);
  assert.equal(view.empty, false);
  assert.deepEqual(view.groups.map((group) => [group.key, group.spin, group.skeleton]), [["sess", true, 3]]);
  // Some sessions already in: spinner stays, no skeleton.
  view = client.layoutOf({ ...typed, local: { q: "季度", data: { ...building, sessions: [{ id: "a", kind: "agent", title: "季度报告" }] } } });
  assert.deepEqual(view.groups.map((group) => [group.key, group.spin, group.skeleton]), [["sess", true, 0]]);
  // The poll fires, the build is done: normal rows, no more polling.
  fire(pending()[0]);
  replies.shift().resolve({ sessions: [{ id: "a", kind: "agent", title: "季度报告", updatedAt: 1 }], files: [], botMemories: [], extensions: [], indexing: false });
  await flush();
  view = client.layoutOf(store.getSnapshot());
  assert.deepEqual(view.groups.map((group) => [group.key, group.spin, group.skeleton]), [["sess", false, 0]]);
  assert.equal(view.items.length, 1);
  assert.equal(pending().length, 0, "polling stopped");
  // Done and nothing found: the empty state is back.
  view = client.layoutOf({ ...typed, local: { q: "季度", data: { ...building, indexing: false } } });
  assert.equal(view.empty, true);
  // Closing stops a poll.
  store.close();
  store.open();
  fire(pending().at(-1));
  replies.shift().resolve(building);
  await flush();
  assert.equal(pending().length, 1);
  store.close();
  assert.equal(pending().length, 0);
});

test("index memory: the budget holds during the first build too, newest sessions keep their bodies", async () => {
  const N = 50;
  const body = (i) => Array.from({ length: 10 }, (_, k) => user(k, 1000 * i + k, `会话${i}的第${k}条 ${"a".repeat(1000)}`));
  // createdAt order differs from activity order: the build reads newest-created first, the budget goes by activity.
  const source = corpus(Array.from({ length: N }, (_, i) => ({ header: header(`s${i}`, N - i), events: [titled(20, 1, `标题${i}`), ...body(i)] })));
  let peak = 0;
  let index;
  const sample = () => {
    if (index) peak = Math.max(peak, index.stats().chars);
  };
  index = host.createSessionIndex({ DatabaseSync, listSnapshots: source.listSnapshots, readEvents: async (id, from) => (sample(), source.readEvents(id, from)), maxChars: 25000, now: () => 0 });
  await index.sync();
  sample();
  const oneSession = 10 * 1012;
  assert.ok(peak <= 25000 + oneSession, `peak ${peak}`);
  assert.ok(index.stats().chars <= 25000);
  const kept = [...Array(N).keys()].filter((i) => index.session(`s${i}`).chars > 0);
  assert.deepEqual(kept, [48, 49], "the two most recently active sessions");
  assert.deepEqual(index.searchSessions("标题3").map((hit) => hit.id).sort(), ["s3", "s30", "s31", "s32", "s33", "s34", "s35", "s36", "s37", "s38", "s39"].sort(), "titles of dropped sessions stay searchable");
  // A throw in the middle still leaves the index within budget.
  const failing = corpus([{ header: header("x", 1), events: body(1) }, { header: header("y", 2), events: body(2) }]);
  let calls = 0;
  const broken = host.createSessionIndex({ DatabaseSync, listSnapshots: failing.listSnapshots, readEvents: async (id, from) => {
    calls += 1;
    if (calls === 2) throw new Error("boom");
    return failing.readEvents(id, from);
  }, maxChars: 5000 });
  await broken.sync();
  assert.ok(broken.stats().chars <= 5000);
});

test("index memory: making room does not sort all sessions per write", async () => {
  // Many sessions over budget: every write evicts from the front of the kept order, so the build stays fast and correct.
  const N = 2000;
  const source = corpus(Array.from({ length: N }, (_, i) => ({ header: header(`s${i}`, i), events: [user(0, 10 + ((i * 7919) % N), `会话${String(i).padStart(4, "0")} ${"b".repeat(90)}`)] })));
  const index = host.createSessionIndex({ DatabaseSync, listSnapshots: source.listSnapshots, readEvents: source.readEvents, maxChars: 97 * 100, now: () => 0 });
  const sort = Array.prototype.sort;
  let sorts = 0;
  Array.prototype.sort = function (...args) {
    sorts += 1;
    return sort.apply(this, args);
  };
  const started = performance.now();
  try {
    await index.sync();
  } finally {
    Array.prototype.sort = sort;
  }
  const took = performance.now() - started;
  assert.ok(sorts <= 3, `${sorts} sorts in one build`);
  assert.ok(index.stats().chars <= 97 * 100);
  const kept = [...Array(N).keys()].filter((i) => index.session(`s${i}`).chars > 0).map((i) => index.session(`s${i}`).updatedAt).sort((a, b) => a - b);
  assert.equal(kept.length, 100);
  assert.equal(kept[0], 10 + N - 100, "the 100 most recently active");
  assert.ok(took < 5000, `${took} ms`);
});

test("session rows: a Bot's chat carries the 「Bot」 tag, a group's does not (its subtitle says 群聊 · N 个 Bot)", () => {
  // The palette with a createElement that keeps the tree, so a row can be looked into.
  let exported;
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() });
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? { createElement, Fragment: "f" } : {})); } } };
  new Function("window", readFileSync(join(PLUGIN, "client.js"), "utf8"))(window);
  const { Row, DICTS } = exported.__test;
  const t = (key, vars = {}) => String(DICTS.zh[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? "");
  const nodes = (node) => (node && typeof node === "object" ? [node, ...(node.children ?? []).flatMap(nodes)] : []);
  const texts = (node) => (node && typeof node === "object" ? (node.children ?? []).flatMap(texts) : node == null || node === false ? [] : [String(node)]);
  const row = (s) => Row({ t, it: { k: "sess", s }, q: "", on: false, index: 0, onPick() {}, onHover() {} });
  const tags = (s) => nodes(row(s)).filter((node) => node.props?.className === "qsr-tag").map((node) => texts(node).join(""));
  const bot = { id: "m1", name: "小巧", face: null };
  assert.deepEqual(tags({ kind: "bot", title: "小巧", bot, updatedAt: 0 }), ["Bot"]);
  const room = { kind: "room", title: "Qiao 迭代小组", room: { id: "r1", name: "Qiao 迭代小组", members: [bot, { id: "b2", name: "阿岚" }] }, updatedAt: 0 };
  assert.deepEqual(tags(room), []);
  assert.ok(nodes(row(room)).some((node) => node.props?.className === "qsr-s" && texts(node).join("") === "群聊 · 2 个 Bot"));
  assert.deepEqual(tags({ kind: "agent", title: "周报", project: "经营分析", updatedAt: 0 }), []);
});

test("a model's search refuses while the Bot team (its privacy check) isn't ready; the palette still searches", async () => {
  const { index } = await indexOf([{ header: header("chat-1", 1), events: [user(1, 10, "季度报告退款对不上")] }]);
  const handler = host.createHandler({ index, project: null, bot: () => ({}), skills: () => undefined });
  await assert.rejects(handler.toolLocal("季度报告", new Set(["sessions"]), "caller-1"));
  await assert.rejects(handler.canRead("caller-1", "chat-1"));
  const palette = await handler.handle({ op: "local", q: "季度报告" });
  assert.deepEqual(palette.sessions.map((session) => session.id), ["chat-1"]);
});

test("archived: a Bot's or group's earlier part (dsh archives it when a new part starts) is still searched; an archived Agent session is not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qiao-search-archived-"));
  const picture = join(dir, "cat.png");
  writeFileSync(picture, "x");
  const { index } = await indexOf([
    { header: header("bot-old", 1), events: [user(1, 100, "画一只猫"), presented(2, 101, [picture])] },
    { header: header("seat-old", 2), events: [user(1, 200, "群里那只猫")] },
    { header: header("agent-old", 3), events: [user(1, 300, "归档的猫")] },
    { header: header("agent-live", 4), events: [user(1, 400, "还开着的猫")] },
  ]);
  const owners = { "bot-old": { kind: "bot", botId: "m1" }, "seat-old": { kind: "room", roomId: "r1", botId: "m1" } };
  const bot = { searchContext: async () => ({ owner: (id) => owners[id] ?? { kind: "agent" }, bots: { m1: { id: "m1", name: "小巧" } }, rooms: { r1: { id: "r1", name: "周会", members: ["m1"] } }, botWorkspace: () => false }) };
  const archived = () => new Set(["bot-old", "seat-old", "agent-old"]);
  const handler = host.createHandler({ index, project: null, bot: () => bot, archived });
  const value = await handler.handle({ op: "local", q: "猫" });
  assert.deepEqual(value.sessions.map((row) => row.id).sort(), ["agent-live", "bot-old", "seat-old"]);
  assert.deepEqual(value.files.map((row) => row.path), [picture]);
  assert.equal(await handler.canRead(undefined, "bot-old"), true);
  assert.equal(await handler.canRead(undefined, "agent-old"), false);
  // 「在已归档会话中查找」: archived Agent sessions too, marked.
  const all = await handler.handle({ op: "local", q: "猫", archived: true });
  assert.deepEqual(all.sessions.map((row) => row.id).sort(), ["agent-live", "agent-old", "bot-old", "seat-old"]);
  assert.deepEqual(all.sessions.filter((row) => row.archived).map((row) => row.id), ["agent-old"]);
  rmSync(dir, { recursive: true, force: true });
});

test("palette store: 「在已归档会话中查找」 asks local with archived: true for that q only", async () => {
  const calls = [];
  const store = client.createStore({
    postImpl: async (body) => {
      calls.push(body);
      return body.op === "local" ? { sessions: body.archived ? [{ id: "old", kind: "agent", title: "旧的", archived: true, open: { kind: "session", id: "old" } }] : [], files: [], botMemories: [], extensions: [] } : { unavailable: true };
    },
    schedule: (fn) => { fn(); return 0; },
    cancel: () => {},
  });
  store.setQuery("旧事");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.filter((c) => c.op === "local").at(-1).archived, undefined);
  store.searchArchived();
  assert.equal(store.getSnapshot().archived.busy, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.filter((c) => c.op === "local").at(-1).archived, true);
  assert.deepEqual(store.getSnapshot().archived, { q: "旧事", busy: false });
  assert.equal(store.getSnapshot().local.data.sessions[0].archived, true);
  store.setQuery("别的");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.filter((c) => c.op === "local").at(-1).archived, undefined, "a new query goes back to unarchived");
});

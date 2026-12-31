// node --test scripts/move/move.test.mjs
// dsh-qiao-move (move a default-workspace chat into its own project): reading
// session logs, picking files and AGENTS.md lines, the move itself with undo,
// the new session's context, and the browser half's store. The browser half is
// one ModuleLoader factory, loaded with a stub loader and stub React; nothing
// here touches the DOM. Moves run against temp folders with fake dsh services.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { constants, zstdCompressSync } from "node:zlib";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-move");
const host = await import(join(PLUGIN, "index.js"));

function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => (name === "react" ? { createElement: () => null } : {});
  new Function("window", readFileSync(join(PLUGIN, "client.js"), "utf8"))(window);
  return exported;
}
const client = loadClient().__test;

const T0 = 1_800_000_000_000;
const line = (event) => JSON.stringify(event);
const user = (seq, text, kind = "user") => ({ type: "user/message", seq, time: T0 + seq * 1000, data: { content: [{ type: "text", text }], source: { kind }, role: "user" } });
const reply = (seq, text) => ({ type: "assistant/message", seq, time: T0 + seq * 1000, data: { turn: 1, step: 1, message: { role: "assistant", content: [{ type: "reasoning", text: "" }, { type: "text", text }] } } });
const call = (seq, name, args) => ({ type: "tool/call", seq, time: T0 + seq * 1000, data: { name, arguments: JSON.stringify(args) } });

function logOf(header, events) {
  return [line({ type: "session", version: 4, ...header }), ...events.map(line)].join("\n") + "\n";
}

test("session facts: user turns, written files, AGENTS.md writes, title and transcript", () => {
  const cwd = "/w/default-workspace";
  const { events } = host.parseLog(logOf({ id: "s1", cwd }, [
    { type: "session/title", seq: 1, time: T0, data: { title: "京都五天行程" } },
    user(2, "Current runtime context", "runtime-context"),
    user(3, "帮我排京都五天行程"),
    call(4, "write", { file_path: "京都行程.md", content: "…" }),
    call(5, "edit", { file_path: `${cwd}/AGENTS.md`, old_string: "a", new_string: "b" }),
    call(6, "present", { files: [{ path: "酒店对比.md" }] }),
    call(7, "read", { file_path: "别的.md" }),
    reply(8, "排好了"),
    user(9, "再算交通费"),
  ]));
  const facts = host.sessionFacts(events, cwd);
  assert.equal(facts.userTurns, 2);
  assert.equal(facts.title, "京都五天行程");
  assert.equal(facts.wroteMemory, true);
  assert.deepEqual([...facts.written].sort(), [`${cwd}/京都行程.md`, `${cwd}/酒店对比.md`]);
  assert.deepEqual(facts.transcript.map((entry) => entry.role), ["user", "assistant", "user"]);
  assert.equal(facts.firstTime, T0);
});

test("compressed session logs are read frame by frame", () => {
  const text = logOf({ id: "s1", cwd: "/w" }, [user(1, "你好")]);
  const [first, ...rest] = text.split("\n").filter(Boolean);
  const frame = (part) => zstdCompressSync(Buffer.from(`${part}\n`, "utf8"), { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
  const buffer = Buffer.concat([frame(first), ...rest.map(frame)]);
  assert.equal(host.logText("session.v4.jsonl.zstd", buffer), text);
  assert.equal(host.parseLog(host.logText("session.v4.jsonl.zstd", buffer)).header.id, "s1");
});

test("candidate files: tool writes, shell-made files named in the chat, whole folders, files other chats use", () => {
  const cwd = "/w/default-workspace";
  const facts = { written: new Set([`${cwd}/行程.md`, `${cwd}/AGENTS.md`, "/elsewhere/x.md"]), firstTime: T0, lastTime: T0 + 600_000 };
  const listing = [
    { rel: "行程.md", mtime: T0 + 1000 },
    { rel: "预算表.xlsx", mtime: T0 + 2000 },
    { rel: "旧文件.txt", mtime: T0 - 86_400_000 },
    { rel: "照片/1.jpg", mtime: T0 + 3000 },
    { rel: "照片/2.jpg", mtime: T0 + 3000 },
    { rel: "护照信息.txt", mtime: T0 + 4000 },
    { rel: "混合/a.md", mtime: T0 + 5000 },
    { rel: "混合/b.md", mtime: T0 - 86_400_000 },
  ];
  const log = "python3 make.py > 预算表.xlsx; mv a 照片/1.jpg 照片/2.jpg; cat 护照信息.txt; 混合/a.md; 旧文件.txt";
  const items = host.candidateFiles({ cwd, facts, log, listing, others: ["…护照信息.txt…"] });
  assert.deepEqual(items.map((item) => [item.rel, item.kind, item.count, item.shared]), [
    ["护照信息.txt", "file", 1, true],
    ["混合/a.md", "file", 1, false],
    ["照片/", "dir", 2, false],
    ["行程.md", "file", 1, false],
    ["预算表.xlsx", "file", 1, false],
  ]);
});

test("AGENTS.md lines: headings skipped, removed exactly once, appended under existing text", () => {
  const text = "# 项目记忆\n\n- 订酒店预算每晚 800 以内\n- 周报用表格\n\n- 交通费按 ICOCA 实付算\n";
  assert.deepEqual(host.memoryLines(text), ["- 订酒店预算每晚 800 以内", "- 周报用表格", "- 交通费按 ICOCA 实付算"]);
  const { text: left, removed } = host.removeLines(text, ["- 订酒店预算每晚 800 以内", "- 交通费按 ICOCA 实付算", "- 不存在"]);
  assert.deepEqual(removed, ["- 订酒店预算每晚 800 以内", "- 交通费按 ICOCA 实付算"]);
  assert.equal(left, "# 项目记忆\n\n- 周报用表格\n\n");
  assert.equal(host.appendLines(null, ["- a"]), "- a\n");
  assert.equal(host.appendLines("# 记忆\n", ["- a", "- b"]), "# 记忆\n\n- a\n- b\n");
});

test("project names are folder-safe and unique; clashing files get a number", async () => {
  assert.equal(host.safeName(" 京都/旅行: 计划? "), "京都 旅行 计划");
  assert.equal(host.safeName("..."), "新项目");
  assert.equal(host.safeName("default-workspace"), "新项目");
  assert.equal([...host.safeName("长".repeat(60))].length, host.MAX_NAME_CHARS);
  const taken = new Set(["京都旅行"]);
  assert.equal(await host.uniqueName("京都旅行", taken, async (name) => name === "京都旅行 2"), "京都旅行 3");
  assert.equal(await host.freePath("/p/a.md", async (path) => path === "/p/a.md"), "/p/a 2.md");
  assert.equal(await host.freePath("/p/照片", async (path) => path === "/p/照片"), "/p/照片 2");
});

test("the light model's answer: name plus line numbers that exist", () => {
  const lines = ["- a", "- b"];
  assert.deepEqual(host.parsePrepared('好的 {"name":"京都旅行","memories":[2, 2, 9, "1"]}', lines), { name: "京都旅行", memories: ["- b"] });
  assert.equal(host.parsePrepared("没有 JSON", lines), null);
  const prompt = host.preparePrompt({ title: "t", transcript: [{ role: "user", text: "q" }], memories: lines });
  assert.match(prompt, /1\. - a\n2\. - b/);
});

test("the excerpt keeps the latest lines within budget; the context names old and new paths", () => {
  const transcript = Array.from({ length: 50 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `第${i}条 ${"字".repeat(300)}` }));
  const excerpt = host.clip(transcript, 2000);
  assert.ok(excerpt.reduce((sum, entry) => sum + entry.text.length, 0) <= 2000);
  assert.match(excerpt.at(-1).text, /^第49条/);
  const text = host.contextText({ from: "s1", fromTitle: "京都五天行程", project: "京都旅行", paths: [["/d/a.md", "/p/a.md"]], memories: ["- 预算 800"], excerpt: [{ role: "user", text: "你好" }] });
  assert.match(text, /\/d\/a\.md → \/p\/a\.md/);
  assert.match(text, /预算 800/);
  assert.match(text, /User: 你好/);
});

//#region moves against temp folders

/** A default workspace folder with one chat's log; fake dsh services around it. */
function setup({ turns = 3, ask = null, createFails = false, nested = false, project = false, botDir = null, fork = null, file: stateFile = null, mentionedBy2 = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "qiao-move-"));
  const docs = join(root, "docs");
  const cwd = join(docs, "default-workspace");
  const store = join(root, "sessions");
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "行程.md"), "行程");
  mkdirSync(join(cwd, "照片"));
  writeFileSync(join(cwd, "照片", "1.jpg"), "jpg");
  writeFileSync(join(cwd, "周报.md"), "别的对话的");
  writeFileSync(join(cwd, "AGENTS.md"), "- 订酒店预算每晚 800 以内\n- 周报用表格\n");
  const old = (T0 - 86_400_000) / 1000;
  utimesSync(join(cwd, "周报.md"), old, old);
  const events = [{ type: "session/title", seq: 0, time: T0, data: { title: "京都五天行程" } }];
  for (let i = 0; i < turns; i++) events.push(user(1 + i * 3, `第${i}轮`), call(2 + i * 3, "write", { file_path: "行程.md" }), reply(3 + i * 3, "好"));
  events.push(call(100, "bash", { command: "cp x 照片/1.jpg" }));
  const now = Date.now() / 1000;
  utimesSync(join(cwd, "照片", "1.jpg"), (T0 + 5000) / 1000, (T0 + 5000) / 1000);
  utimesSync(join(cwd, "行程.md"), now, now);
  if (nested) {
    // 用户在默认文件夹里面建的项目：它的文件被 s1 写过，它自己的会话 s3 的工作目录就在里面。
    mkdirSync(join(cwd, "店铺上新"));
    writeFileSync(join(cwd, "店铺上新", "上新.md"), "上新");
    utimesSync(join(cwd, "店铺上新", "上新.md"), (T0 + 5000) / 1000, (T0 + 5000) / 1000);
    events.push(call(101, "write", { file_path: "店铺上新/上新.md" }));
  }
  const headers = [{ id: "s1", cwd }, { id: "s2", cwd }];
  if (nested) headers.push({ id: "s3", cwd: join(cwd, "店铺上新") });
  // 用户自己的项目（不在默认文件夹里）：s4 在里面写了报告，AGENTS.md 有两行。
  const projectDir = join(docs, "资料库");
  if (project) {
    mkdirSync(projectDir);
    writeFileSync(join(projectDir, "报告.md"), "报告");
    writeFileSync(join(projectDir, "AGENTS.md"), "- 报告用中文\n- 引用标出处\n");
    headers.push({ id: "s4", cwd: projectDir });
  }
  const logs = {
    s1: logOf(headers[0], events),
    s2: logOf(headers[1], [user(1, "周报"), call(2, "write", { file_path: "周报.md" }), ...mentionedBy2.map((rel, i) => call(3 + i, "read", { file_path: rel }))]),
    s3: logOf({ id: "s3", cwd: join(cwd, "店铺上新") }, [user(1, "a"), user(2, "b"), user(3, "c"), call(4, "write", { file_path: "上新.md" })]),
    s4: logOf({ id: "s4", cwd: projectDir }, [{ type: "session/title", seq: 0, time: T0, data: { title: "季度报告" } }, user(1, "a"), user(2, "b"), user(3, "c"), call(4, "write", { file_path: "报告.md" })]),
  };
  // 格式升级留下的旧一代：轮数少，读到它就出不了卡片。
  mkdirSync(join(store, "s1"), { recursive: true });
  writeFileSync(join(store, "s1", "session.v3.jsonl"), logOf(headers[0], [user(1, "旧")]));
  for (const header of headers) {
    mkdirSync(join(store, header.id), { recursive: true });
    writeFileSync(join(store, header.id, "session.v4.jsonl"), logs[header.id]);
  }
  const workspaces = [{ id: "w0", title: "default-workspace", path: cwd, sessionIds: ["s1", "s2"] }];
  if (nested) workspaces.push({ id: "wn", title: "店铺上新", path: join(cwd, "店铺上新"), sessionIds: ["s3"] });
  if (project) workspaces.push({ id: "wp", title: "资料库", path: projectDir, sessionIds: ["s4"] });
  const registry = {
    archivedSessionIds: [],
    list: () => workspaces,
    async create(path, title) {
      const workspace = { id: `w${workspaces.length}`, title, path, sessionIds: [] };
      workspaces.push(workspace);
      return workspace;
    },
    async delete(id) {
      workspaces.splice(workspaces.findIndex((workspace) => workspace.id === id), 1);
    },
    archived: [],
    async archiveSession(id) {
      this.archived.push(id);
    },
  };
  const persistence = {
    list: async () => headers.map((header) => ({ header })),
    locate: (header) => ({ path: join(store, header.id, "session.v4.jsonl") }),
  };
  const created = [];
  const sessions = {
    async create({ workspaceId }) {
      if (createFails) throw new Error("boom");
      created.push(workspaceId);
      return { sessionId: "s-new" };
    },
    renamed: [],
    async rename(request) {
      this.renamed.push(request);
    },
  };
  const file = stateFile ?? join(root, "home", "qiao-move.json");
  const mover = host.createMover({ registry, persistence, sessions, ask, file, botDir, fork });
  return { root, docs, cwd, projectDir, registry, workspaces, sessions, created, mover, file, persistence };
}

const askFor = (answer) => {
  const calls = [];
  const ask = async (text) => {
    calls.push(text);
    return answer;
  };
  ask.calls = calls;
  return ask;
};

test("no card before three user turns, or outside the default workspace", async () => {
  const { mover } = setup({ turns: 2 });
  assert.deepEqual(await mover.check("s1"), { suggest: null });
  assert.deepEqual(await mover.check("nope"), { suggest: null });
});

test("the card names the project and counts files and notes; one model call per turn count", async () => {
  const ask = askFor('{"name":"京都旅行","memories":[1]}');
  const { mover } = setup({ ask });
  const first = await mover.check("s1");
  assert.deepEqual(first, { suggest: { name: "京都旅行", files: 2, memories: 1 } });
  await mover.check("s1");
  assert.equal(ask.calls.length, 1);
  const plan = await mover.prepare("s1");
  assert.deepEqual(plan.files.map((item) => item.rel), ["照片/", "行程.md"]);
  assert.deepEqual(plan.memories, ["- 订酒店预算每晚 800 以内"]);
});

test("without a light model the session title names the project", async () => {
  const { mover } = setup();
  const plan = await mover.prepare("s1");
  assert.equal(plan.name, "京都五天行程");
  assert.deepEqual(plan.memories, []);
});

test("dismissed chats get no card, unless the model asked on the user's behalf", async () => {
  const { mover } = setup({ ask: askFor('{"name":"京都旅行","memories":[]}') });
  await mover.dismiss("s1");
  assert.deepEqual(await mover.check("s1"), { suggest: null });
  assert.match(mover.request("s1", "京都"), /card/);
  assert.equal((await mover.check("s1")).suggest.name, "京都");
  assert.match(mover.request("s9", ""), /can't be moved/);
});

test("move: new folder and project, files and picked notes moved, new session, record kept", async () => {
  const { docs, cwd, workspaces, sessions, created, mover, file } = setup({ ask: askFor('{"name":"京都旅行","memories":[1]}') });
  const plan = await mover.prepare("s1");
  const result = await mover.move({ sessionId: "s1", name: plan.name, files: ["行程.md", "照片/", "../outside"], memories: plan.memories });
  const folder = join(docs, "京都旅行");
  assert.equal(result.project, "京都旅行");
  assert.equal(result.sessionId, "s-new");
  assert.equal(workspaces.at(-1).path, folder);
  assert.deepEqual(created, [workspaces.at(-1).id]);
  assert.deepEqual(sessions.renamed, [{ sessionId: "s-new", title: "京都五天行程" }]);
  assert.ok(existsSync(join(folder, "行程.md")) && !existsSync(join(cwd, "行程.md")));
  assert.ok(existsSync(join(folder, "照片", "1.jpg")) && !existsSync(join(cwd, "照片")));
  assert.ok(existsSync(join(cwd, "周报.md")));
  assert.equal(readFileSync(join(folder, "AGENTS.md"), "utf8"), "- 订酒店预算每晚 800 以内\n");
  assert.equal(readFileSync(join(cwd, "AGENTS.md"), "utf8"), "- 周报用表格\n");
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saved.movedFrom.s1.to, "s-new");
  assert.equal(saved.moves["s-new"].from, "s1");
  assert.match(mover.context("s-new"), /京都五天行程/);
  assert.match(mover.context("s-new"), new RegExp(`${join(folder, "行程.md").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.equal(mover.context("s1"), "");
  const view = await mover.state();
  assert.deepEqual(view.sessionIds, ["s2"]);
  assert.deepEqual(view.movedTo["s-new"], { from: "s1", fromTitle: "京都五天行程", project: "京都旅行", started: false });
  await mover.dismiss("s-new");
  assert.equal((await mover.state()).movedTo["s-new"].started, true);
  // 页面没收到结果又点了一次：回上一次的结果，不再移、不报错。
  const again = await mover.move({ sessionId: "s1", name: "x", files: [], memories: [] });
  assert.deepEqual([again.sessionId, again.project, again.moved], ["s-new", "京都旅行", result.moved]);
  assert.equal(created.length, 1);
});

test("files other chats use too are copied, not left behind; only real files count, not the folder's name", async () => {
  const { docs, cwd, mover } = setup({ mentionedBy2: ["照片/1.jpg"] });
  const plan = await mover.prepare("s1");
  assert.deepEqual(plan.files.map((item) => [item.rel, item.shared, item.copy]), [["照片/", true, true], ["行程.md", false, false]]);
  await mover.move({ sessionId: "s1", name: "京都旅行", files: ["照片/", "行程.md"], memories: [] });
  assert.ok(existsSync(join(docs, "京都旅行", "照片", "1.jpg")) && existsSync(join(cwd, "照片", "1.jpg")));
  assert.ok(existsSync(join(docs, "京都旅行", "行程.md")) && !existsSync(join(cwd, "行程.md")));
  const named = setup({ mentionedBy2: ["照片/"] });
  assert.equal((await named.mover.prepare("s1")).files.find((item) => item.rel === "照片/").shared, false);
});

test("a folder goes into the target's folder of the same name, so relative paths in the chat still work; undone when the move fails", async () => {
  for (const createFails of [false, true]) {
    const { cwd, projectDir, mover } = setup({ project: true, createFails });
    mkdirSync(join(projectDir, "照片"));
    writeFileSync(join(projectDir, "照片", "旧.jpg"), "old");
    const moving = mover.move({ sessionId: "s1", files: ["照片/"], memories: [], targetWorkspaceId: "wp" });
    if (createFails) {
      await assert.rejects(moving, { code: "move/failed" });
      assert.ok(existsSync(join(cwd, "照片", "1.jpg")) && !existsSync(join(projectDir, "照片", "1.jpg")));
    } else {
      await moving;
      assert.ok(existsSync(join(projectDir, "照片", "1.jpg")) && !existsSync(join(cwd, "照片")));
    }
    assert.equal(readFileSync(join(projectDir, "照片", "旧.jpg"), "utf8"), "old");
    assert.ok(!existsSync(join(projectDir, "照片 2")));
  }
});

test("old paths of moved files become the new ones, in every form a chat writes them; other files stay", () => {
  const rewrite = host.pathRewriter([["/Users/a/qiao/default/图", "/Users/a/qiao/面馆/图"], ["/Users/a/qiao/default/a b.md", "/Users/a/qiao/面馆/a b.md"]], "/Users/a");
  assert.equal(rewrite("![](/Users/a/qiao/default/图/1.png)"), "![](/Users/a/qiao/面馆/图/1.png)");
  assert.equal(rewrite("/Users/a/qiao/default/a b.md已写好。"), "/Users/a/qiao/面馆/a b.md已写好。");
  assert.equal(rewrite(encodeURI("file:///Users/a/qiao/default/a b.md")), encodeURI("file:///Users/a/qiao/面馆/a b.md"));
  assert.equal(rewrite("~/qiao/default/图/1.png"), "/Users/a/qiao/面馆/图/1.png");
  for (const same of ["/Users/a/qiao/default/图集/1.png", "/Users/a/qiao/default/图 2/1.png", "/Users/a/qiao/default/a b.md.bak", "/Users/a/qiao/default/c.md", "/x/Users/a/qiao/default/图/1.png"]) assert.equal(rewrite(same), same);
  const win = host.pathRewriter([["C:\\qiao\\default\\a.md", "C:\\qiao\\new\\a.md"]]);
  assert.equal(win("C:/qiao/default/a.md"), "C:/qiao/new/a.md");
  assert.equal(win(JSON.stringify({ path: "C:\\qiao\\default\\a.md" })), JSON.stringify({ path: "C:\\qiao\\new\\a.md" }));
  assert.equal(host.pathRewriter([]), null);
});

test("a copied event: paths split across streamed pieces are rewritten too; untouched events are returned as they are", () => {
  const rewrite = host.pathRewriter([["/old/a.md", "/longer/new/a.md"]]);
  const event = Object.freeze({ type: "assistant/message", seq: 3, data: Object.freeze({ message: { content: [{ type: "text", text: "见 /old/a.md。" }] }, stream: Object.freeze([{ type: "text-chunks", index: 0, dt: [1, 1], texts: Object.freeze(["见 /ol", "d/a.", "md。"]) }]) }) });
  const next = host.rewriteEvent(event, rewrite);
  assert.equal(next.data.message.content[0].text, "见 /longer/new/a.md。");
  assert.equal(next.data.stream[0].texts.join(""), "见 /longer/new/a.md。");
  assert.equal(next.data.stream[0].texts.length, 3);
  assert.equal(event.data.stream[0].texts[0], "见 /ol");
  const other = { type: "turn/end", data: { turn: 1, list: ["x"] } };
  assert.equal(host.rewriteEvent(other, rewrite), other);
});

test("the copy gets the old paths rewritten, earlier moves first", async () => {
  const rewrites = [];
  const { docs, cwd, mover } = setup({ fork: async (_from, _workspace, rewrite) => { rewrites.push(rewrite); return "s-forked"; } });
  await mover.move({ sessionId: "s1", name: "京都旅行", files: ["行程.md"], memories: [] });
  assert.equal(rewrites[0](join(cwd, "行程.md")), join(docs, "京都旅行", "行程.md"));
  const old = setup({ fork: async (_from, _workspace, rewrite) => { rewrites.push(rewrite); return "s-forked"; } });
  old.mover._state.moves.s1 = { from: "s0", paths: [["/p1/行程.md", join(old.cwd, "行程.md")]], history: [{ paths: [["/p0/行程.md", "/p1/行程.md"]] }], memories: [] };
  await old.mover.move({ sessionId: "s1", name: "京都旅行", files: ["行程.md"], memories: [] });
  assert.equal(rewrites[1]("/p0/行程.md"), join(old.docs, "京都旅行", "行程.md"));
});

test("a chat that was moved in can be a drop spot and can be moved again; the archived original can't", async () => {
  const { workspaces, mover } = setup();
  const result = await mover.move({ sessionId: "s1", name: "京都旅行", files: [], memories: [] });
  workspaces.find((workspace) => workspace.id === result.workspaceId).sessionIds.push(result.sessionId);
  const view = await mover.state();
  assert.equal(view.homes[result.sessionId], result.workspaceId);
  assert.ok(view.sessionIds.includes(result.sessionId));
  assert.equal(mover.movable(result.sessionId), true);
  assert.equal(mover.movable("s1"), false);
  assert.equal(view.homes.s1, undefined);
});

test("a moved-in chat: excerpt recorded when not carried over in full, no suggestion card, dismiss records both", async () => {
  const { workspaces, mover } = setup();
  const first = await mover.move({ sessionId: "s1", name: "京都旅行", files: ["行程.md"], memories: [] });
  const project = workspaces.find((workspace) => workspace.id === first.workspaceId);
  project.sessionIds.push(first.sessionId);
  const record = mover._state.moves[first.sessionId];
  assert.equal(record.forked, false);
  assert.ok(record.excerpt.length > 0);
  assert.deepEqual(await mover.check(first.sessionId), { suggest: null });
  await mover.dismiss(first.sessionId);
  assert.equal(mover._state.moves[first.sessionId].started, true);
  assert.ok(mover._state.dismissed.includes(first.sessionId));
});

test("the context lists earlier moves and the earlier excerpt when the chat moved more than once", () => {
  const text = host.contextText({
    from: "A", fromTitle: "t", project: "P2", folder: "/p2", oldFolder: "/p1", forked: true,
    paths: [["/p1/a.md", "/p2/a.md"]], memories: [],
    history: [{ oldFolder: "/p0", folder: "/p1", paths: [["/p0/a.md", "/p1/a.md"], ["/p0/b.md", "/p1/b.md"]] }],
    excerpt: [{ role: "user", text: "最早的问题" }],
  });
  assert.match(text, /\/p1\/a\.md → \/p2\/a\.md/);
  assert.match(text, /moved from \/p0 to \/p1/);
  assert.match(text, /\/p0\/b\.md → \/p1\/b\.md/);
  assert.match(text, /User: 最早的问题/);
  assert.match(text, /carried over in full/);
});

test("move: a clashing project name gets a number", async () => {
  const { docs, mover } = setup();
  mkdirSync(join(docs, "京都旅行"));
  const result = await mover.move({ sessionId: "s1", name: "京都旅行", files: [], memories: [] });
  assert.equal(result.project, "京都旅行 2");
});

test("move: when the new session can't be created, everything goes back", async () => {
  const { docs, cwd, workspaces, mover, file } = setup({ createFails: true });
  await assert.rejects(mover.move({ sessionId: "s1", name: "京都旅行", files: ["行程.md", "照片/"], memories: ["- 订酒店预算每晚 800 以内"] }), { code: "move/failed" });
  assert.ok(existsSync(join(cwd, "行程.md")) && existsSync(join(cwd, "照片", "1.jpg")));
  assert.equal(readFileSync(join(cwd, "AGENTS.md"), "utf8"), "- 订酒店预算每晚 800 以内\n- 周报用表格\n");
  assert.ok(!existsSync(join(docs, "京都旅行")));
  assert.equal(workspaces.length, 1);
  assert.ok(!existsSync(file));
});

test("a project registered inside the default folder is left alone: no card for its chats, its files never move", async () => {
  const { cwd, mover } = setup({ nested: true, ask: askFor('{"name":"京都旅行","memories":[]}') });
  assert.deepEqual(await mover.check("s3"), { suggest: null });
  const plan = await mover.prepare("s1");
  assert.ok(plan.files.every((item) => !item.rel.startsWith("店铺上新")), JSON.stringify(plan.files));
  await mover.move({ sessionId: "s1", name: "京都旅行", files: ["店铺上新/", "店铺上新/上新.md", "行程.md"], memories: [] });
  assert.ok(existsSync(join(cwd, "店铺上新", "上新.md")));
  assert.ok(!existsSync(join(cwd, "行程.md")));
});

test("move: when the record can't be saved, everything goes back and nothing is remembered", async () => {
  const root = mkdtempSync(join(tmpdir(), "qiao-move-blocked-"));
  writeFileSync(join(root, "not-a-dir"), "");
  const { cwd, docs, workspaces, registry, mover } = setup({ file: join(root, "not-a-dir", "qiao-move.json") });
  await assert.rejects(mover.move({ sessionId: "s1", name: "京都旅行", files: ["行程.md"], memories: [] }), { code: "move/failed" });
  assert.ok(existsSync(join(cwd, "行程.md")));
  assert.ok(!existsSync(join(docs, "京都旅行")));
  assert.equal(workspaces.length, 1);
  assert.deepEqual(registry.archived, ["s-new"]);
  assert.deepEqual((await mover.state()).movedFrom, {});
  assert.deepEqual((await mover.state()).sessionIds, ["s1", "s2"]);
});

test("the old chat as runtime context is not template-interpolated (excerpts often carry {{…}})", async () => {
  const { registry, persistence, sessions } = setup();
  let entry = null;
  const registered = [];
  const scope = {
    systemPrompt: { context: (value) => { entry = value; }, getContextOrder: () => 110 },
    tools: { register: (tool) => { registered.push(tool.name); return () => {}; } },
    on: () => () => {},
    effect: (fn) => fn(),
  };
  const ctx = {
    llm: {}, workspaceRegistry: registry, sessionPersistence: persistence, sessionController: sessions,
    connection: { fetch: { register: () => () => {} } },
    inject: (_names, fn) => fn(scope),
    effect: (fn) => fn(),
  };
  host.apply(ctx, {});
  assert.equal(entry.interpolate, false);
  assert.equal(entry.order, 113);
  // Lab 12-16: the import of registerToolWhen was lost (ce8d900f) and the plugin's catch hid it: no tool at all.
  assert.deepEqual(registered, ["move_to_new_project"]);
  assert.equal(entry.text({ agent: { id: "nobody" } }), "");
  assert.match(host.contextText({ from: "s1", fromTitle: "t", project: "p", paths: [], memories: [], excerpt: [{ role: "user", text: "style={{ color }} ${{ secrets.X }}" }] }), /\{\{ color \}\}/);
});

test("any project's chat can be moved from the menu: no card, files unticked by default, notes copied not removed", async () => {
  const { docs, mover } = setup({ project: true, ask: askFor('{"name":"季度报告","memories":[1]}') });
  assert.ok((await mover.state()).sessionIds.includes("s4"));
  assert.deepEqual(await mover.check("s4"), { suggest: null });
  const plan = await mover.prepare("s4");
  assert.equal(plan.fromDefault, false);
  assert.equal(plan.location, docs);
  assert.deepEqual(plan.files.map((item) => item.rel), ["报告.md"]);
  const result = await mover.move({ sessionId: "s4", name: plan.name, files: ["报告.md"], memories: plan.memories });
  const folder = join(docs, "季度报告");
  assert.equal(result.folder, folder);
  assert.ok(existsSync(join(folder, "报告.md")) && !existsSync(join(docs, "资料库", "报告.md")));
  assert.equal(readFileSync(join(folder, "AGENTS.md"), "utf8"), "- 报告用中文\n");
  assert.equal(readFileSync(join(docs, "资料库", "AGENTS.md"), "utf8"), "- 报告用中文\n- 引用标出处\n");
  assert.match(mover.context("s-new"), /the project "资料库"/);
  assert.match(mover.context("s-new"), /copied/);
});

test("a folder is offered as one item only when every entry in it was listed, and never from the user's own projects", async () => {
  const { cwd, docs, mover } = setup({ project: true });
  // 默认工作区：照片/ 里多一个隐藏文件，就不能整个搬。
  writeFileSync(join(cwd, "照片", ".DS_Store"), "");
  let plan = await mover.prepare("s1");
  assert.deepEqual(plan.files.map((item) => item.rel), ["照片/1.jpg", "行程.md"]);
  // 别的项目：会话写过的文件夹里只有它写的文件，也逐个列。
  mkdirSync(join(docs, "资料库", "图"));
  writeFileSync(join(docs, "资料库", "图", "a.png"), "");
  const facts = { written: new Set([join(docs, "资料库", "图", "a.png")]), firstTime: 0, lastTime: 0 };
  const items = host.candidateFiles({ cwd: join(docs, "资料库"), facts, log: "", listing: [{ rel: "图/a.png", mtime: 0 }], fold: () => false });
  assert.deepEqual(items.map((item) => item.rel), ["图/a.png"]);
  plan = await mover.prepare("s4");
  assert.ok(plan.files.every((item) => item.kind === "file"));
});

test("dragged onto an existing project: files and notes go into it, no new folder, the new session opens there", async () => {
  const { cwd, docs, workspaces, created, mover } = setup({ project: true });
  const before = workspaces.length;
  const view = await mover.state();
  assert.equal(view.homes.s1, "w0");
  assert.equal(view.titles.w0, "");
  assert.equal(view.titles.wp, "资料库");
  writeFileSync(join(docs, "资料库", "行程.md"), "资料库里本来就有的");
  const result = await mover.move({ sessionId: "s1", files: ["行程.md"], memories: ["- 订酒店预算每晚 800 以内"], targetWorkspaceId: "wp" });
  assert.equal(result.project, "资料库");
  assert.equal(result.workspaceId, "wp");
  assert.equal(workspaces.length, before);
  assert.deepEqual(created, ["wp"]);
  assert.equal(readFileSync(join(docs, "资料库", "行程.md"), "utf8"), "资料库里本来就有的");
  assert.ok(existsSync(join(docs, "资料库", "行程 2.md")) && !existsSync(join(cwd, "行程.md")));
  assert.equal(readFileSync(join(docs, "资料库", "AGENTS.md"), "utf8"), "- 报告用中文\n- 引用标出处\n\n- 订酒店预算每晚 800 以内\n");
  assert.equal(readFileSync(join(cwd, "AGENTS.md"), "utf8"), "- 周报用表格\n");
  assert.ok(!existsSync(join(docs, "京都五天行程")));
});

test("dragged onto its own project or the Bot team's: refused, nothing changes", async () => {
  const botDir = mkdtempSync(join(tmpdir(), "qiao-move-bot-"));
  writeFileSync(join(botDir, "state.json"), JSON.stringify({ workspaceId: "wp" }));
  const { cwd, mover } = setup({ project: true, botDir });
  await assert.rejects(mover.move({ sessionId: "s1", files: ["行程.md"], memories: [], targetWorkspaceId: "w0" }), { code: "move/target" });
  await assert.rejects(mover.move({ sessionId: "s1", files: ["行程.md"], memories: [], targetWorkspaceId: "wp" }), { code: "move/target" });
  await assert.rejects(mover.move({ sessionId: "s1", files: [], memories: [], targetWorkspaceId: "nope" }), { code: "move/target" });
  assert.ok(existsSync(join(cwd, "行程.md")));
});

test("Bot chats and the Bot team's workspace never get the menu and can't be moved", async () => {
  const botDir = mkdtempSync(join(tmpdir(), "qiao-move-bot-"));
  writeFileSync(join(botDir, "state.json"), JSON.stringify({ workspaceId: "wp" }));
  writeFileSync(join(botDir, "qiao-ui.json"), JSON.stringify({ hide: { sessionIds: ["s2"] } }));
  const { mover } = setup({ project: true, botDir });
  assert.deepEqual((await mover.state()).sessionIds, ["s1"]);
  await assert.rejects(mover.prepare("s4"), { code: "move/unavailable" });
  await assert.rejects(mover.prepare("s2"), { code: "move/unavailable" });
  assert.match(mover.request("s4", ""), /can't be moved/);
});

test("with the full history carried over, the record keeps no excerpt and no 「接着」 card shows; a failed fork falls back to an empty session", async () => {
  const forks = [];
  const { mover, created } = setup({ fork: async (from, workspace) => {
    forks.push([from, workspace.title]);
    return "s-forked";
  } });
  const result = await mover.move({ sessionId: "s1", name: "京都旅行", files: [], memories: [] });
  assert.equal(result.sessionId, "s-forked");
  assert.deepEqual(forks, [["s1", "京都旅行"]]);
  assert.deepEqual(created, []);
  assert.equal(mover._state.moves["s-forked"].forked, true);
  assert.deepEqual(mover._state.moves["s-forked"].excerpt, []);
  assert.equal((await mover.state()).movedTo["s-forked"].started, true);
  assert.match(mover.context("s-forked"), /carried over in full/);
  const second = setup({ fork: async () => { throw new Error("no agents service"); } });
  const fallback = await second.mover.move({ sessionId: "s1", name: "京都旅行", files: [], memories: [] });
  assert.equal(fallback.sessionId, "s-new");
  assert.equal(second.mover._state.moves["s-new"].forked, false);
});

test("fork boundary: up to the last finished turn, never into the next one", () => {
  const events = [
    { type: "turn/start", seq: 0 }, { type: "turn/end", seq: 1 }, { type: "session/title", seq: 2 },
    { type: "user/message", seq: 3, surfaceOp: "append" }, { type: "turn/start", seq: 4 },
  ];
  assert.equal(host.latestCompletedPrefixBoundary(events), 2);
  assert.equal(host.latestCompletedPrefixBoundary([{ type: "turn/start", seq: 0 }]), undefined);
});

test("multi-line AGENTS.md entries move as one: indented lines and code blocks stay with their item", () => {
  const text = "# 记忆\n\n- 部署用脚本\n  先跑 build\n  ```sh\n  task build\n  ```\n- 周报用表格\n\n段落一行\n接着一行\n";
  const entries = host.memoryLines(text);
  assert.deepEqual(entries, ["- 部署用脚本\n  先跑 build\n  ```sh\n  task build\n  ```", "- 周报用表格", "段落一行\n接着一行"]);
  const { text: left, removed } = host.removeLines(text, [entries[0]]);
  assert.deepEqual(removed, [entries[0]]);
  assert.equal(left, "# 记忆\n\n- 周报用表格\n\n段落一行\n接着一行\n");
});

test("AGENTS.md removal only takes whole parsed entries; an unclosed code fence doesn't swallow the rest", () => {
  // 前面有一条首行相同的多行条目、代码块里也有一行「- foo」：选中的单行「- foo」删的是它自己。
  const text = "- foo\n  bar\n\n```\n- foo\n```\n\n- foo\n- baz\n";
  const { text: left, removed } = host.removeLines(text, ["- foo"]);
  assert.deepEqual(removed, ["- foo"]);
  assert.equal(left, "- foo\n  bar\n\n```\n- foo\n```\n\n- baz\n");
  // 只删得掉解析出来的整条，半条删不掉。
  assert.deepEqual(host.removeLines("- foo\n  bar\n", ["- foo"]).removed, []);
  assert.deepEqual(host.memoryLines("- a\n```\n- b\n\n- c\n"), ["- a\n```", "- b", "- c"]);
});

test("paths in logs are matched in both slash styles and JSON-escaped (Windows)", () => {
  assert.equal(host.mentions(JSON.stringify({ p: "C:\\w\\sub\\f.md" }), "sub/f.md"), true);
  assert.equal(host.mentions(JSON.stringify({ p: "C:\\w\\sub\\f.md" }), "C:\\w\\sub\\f.md"), true);
  assert.equal(host.mentions("cat sub/f.md", "sub\\f.md"), true);
  assert.equal(host.mentions("cat other.md", "sub/f.md"), false);
});

test("written files are found in Batch dispatches, apply_patch and shell edits of AGENTS.md", () => {
  const cwd = "/w";
  const facts = host.sessionFacts([
    { type: "tool/ptc-dispatch", seq: 1, time: T0, data: { name: "write", arguments: { file_path: "批量.md" } } },
    call(2, "apply_patch", { input: "*** Begin Patch\n*** Add File: a.md\n+x\n*** Update File: b.md\n*** Delete File: c.md\n*** End Patch" }),
    call(3, "str_replace_editor", { path: "d.md" }),
    call(4, "bash", { command: "echo '- 记一条' >> AGENTS.md" }),
  ], cwd);
  assert.deepEqual([...facts.written].sort(), ["/w/a.md", "/w/b.md", "/w/d.md", "/w/批量.md"]);
  assert.equal(facts.wroteMemory, true);
  assert.equal(host.sessionFacts([call(1, "bash", { command: "cat AGENTS.md" })], cwd).wroteMemory, false);
});

test("Windows device names never become folder names", () => {
  assert.equal(host.safeName("CON"), "CON_");
  assert.equal(host.safeName("nul.txt"), "nul.txt_");
  assert.equal(host.safeName("Console"), "Console");
});

test("a cross-disk move that fails half way leaves things as they were", async () => {
  const root = mkdtempSync(join(tmpdir(), "qiao-move-exdev-"));
  const from = join(root, "a");
  mkdirSync(from);
  writeFileSync(join(from, "1.txt"), "1");
  const exdev = async () => { throw Object.assign(new Error("cross-device"), { code: "EXDEV" }); };
  const { cp, rm } = await import("node:fs/promises");
  // 复制到一半失败：半份拷贝删掉，原处不动。
  await assert.rejects(host.moveEntry(from, join(root, "b"), { rename: exdev, cp: async (src, dst, opts) => { await cp(src, dst, opts); throw new Error("disk full"); }, rm }), /disk full/);
  assert.ok(existsSync(join(from, "1.txt")) && !existsSync(join(root, "b")));
  // 删原处删到一半失败：用拷贝补回原处，拷贝删掉。
  await assert.rejects(host.moveEntry(from, join(root, "c"), { rename: exdev, cp, rm: async (path) => { await rm(join(path, "1.txt")); throw new Error("busy"); } }), /busy/);
  assert.ok(existsSync(join(from, "1.txt")) && !existsSync(join(root, "c")));

  // 补不回原处（文件被占用）：完整的拷贝留着，当作已经移过去，绝不删。
  writeFileSync(join(from, "2.txt"), "2");
  await host.moveEntry(from, join(root, "d"), {
    rename: exdev,
    cp: async (src, dst, opts) => { if (dst === from) throw new Error("EBUSY"); await cp(src, dst, opts); },
    rm: async (path) => { await rm(join(path, "1.txt")); throw new Error("busy"); },
  });
  assert.ok(existsSync(join(root, "d", "1.txt")) && existsSync(join(root, "d", "2.txt")));
});

//#endregion
//#region browser half

test("browser: the card asks once the chat's composer is on screen, and counts as seen on the next send", async () => {
  const posts = [];
  const store = client.createStore(async (body) => {
    posts.push(body.op);
    if (body.op === "state") return { sessionIds: ["s1"], homes: { s1: "w1" }, targets: ["w1", "w2"], titles: { w1: "", w2: "资料库" }, movedFrom: {}, movedTo: { n1: { from: "s0", fromTitle: "旧", project: "P" } } };
    if (body.op === "check") return { suggest: { name: "京都旅行", files: 2, memories: 1 } };
    return {};
  });
  await store.reload();
  assert.equal(store.isMovable("s1"), true);
  assert.equal(store.isMovable("s9"), false);
  store.finished("s1");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(posts.includes("check"), false);
  const unmount = store.mount("s1");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(store.suggestion("s1"), { name: "京都旅行", files: 2, memories: 1 });
  store.started("s1");
  assert.equal(store.suggestion("s1"), null);
  assert.equal(posts.at(-1), "dismiss");
  assert.equal(store.canDrop("s1", "w2"), true);
  assert.equal(store.canDrop("s1", "w1"), false);
  assert.equal(store.canDrop("s1", "bot"), false);
  assert.equal(store.canDrop("s9", "w2"), false);
  assert.equal(store.title("w1"), null);
  assert.equal(store.title("w2"), "资料库");
  store.started("n1");
  assert.equal(store.view().movedTo.n1.started, true);
  unmount();
});

test("browser: status changes, card line and the move request", () => {
  const prev = new Map([["a", { running: true }], ["b", { running: true }]]);
  const next = new Map([["a", { running: false }], ["b", { running: false, pendingInteraction: true }], ["c", { running: true }]]);
  assert.deepEqual(client.statusChanges(prev, next), { started: ["c"], finished: ["a"] });
  const t = (key, vars) => client.DICTS.zh[key].replace("{n}", vars?.n);
  assert.equal(client.suggestLine({ files: 3, memories: 2 }, t), "3 个文件 · 2 条记忆一起移过去");
  assert.equal(client.suggestLine({ files: 0, memories: 0 }, t), null);
  const plan = { name: "京都旅行", files: [{ rel: "a.md", shared: false }, { rel: "b.md", shared: true }], memories: ["- x"] };
  const choice = client.initialChoice(plan);
  assert.deepEqual([...choice.files], ["a.md", "b.md"]);
  assert.deepEqual(client.moveRequest("s1", plan, { ...choice, name: "  " }), { op: "move", sessionId: "s1", name: "京都旅行", files: ["a.md", "b.md"], memories: ["- x"] });
  // 从别的项目移：只先勾复制过去的（这次对话生成的图）。
  assert.deepEqual([...client.initialChoice({ ...plan, fromDefault: false, files: [...plan.files, { rel: "生成的图片/", copy: true }] }).files], ["生成的图片/"]);
  assert.deepEqual([...client.initialChoice({ ...plan, fromDefault: false }).files], []);
  assert.equal(client.moveRequest("s1", plan, choice, { id: "w2", title: "资料库" }).targetWorkspaceId, "w2");
});

test("browser: after the host moved the chat, wait for it in the list, open it, then archive the old one; a failure there never throws", async () => {
  const run = async ({ open, listed = true }) => {
    const did = [];
    const byId = {};
    const listeners = new Set();
    const sessions = { list: { getSnapshot: () => ({ byId }), subscribe: (f) => { listeners.add(f); return () => listeners.delete(f); } }, refresh: async () => { did.push("refresh"); } };
    const workspace = { openSession: (id) => { did.push(`open ${id}`); open?.(); if (byId[id] === undefined) throw new Error(`unknown session ${id}`); }, archiveSession: async (id) => { did.push(`archive ${id}`); } };
    if (listed) setTimeout(() => { byId.n1 = {}; for (const f of listeners) f(); }, 10);
    await client.afterMove({ ctx: { get: (name) => ({ uiWorkspace: workspace, sessions })[name] }, store: { reload: async () => { did.push("reload"); } }, target: { sessionId: "s1" }, result: { sessionId: "n1" }, timeout: 50 });
    assert.equal(listeners.size, 0);
    return did;
  };
  assert.deepEqual(await run({}), ["refresh", "open n1", "archive s1", "reload"]);
  assert.deepEqual(await run({ listed: false }), ["refresh", "open n1", "reload"]);
  assert.deepEqual(await run({ open: () => { throw new Error("boom"); } }), ["refresh", "open n1", "reload"]);
});

test("browser: the dialog gets every service it reads (a missing ctx broke each move after 0.3.0)", () => {
  const source = readFileSync(join(PLUGIN, "client.js"), "utf8");
  assert.match(source, /function createDialog\(\{ ctx, store, t, statusHolder \}\)/);
  assert.match(source, /createDialog\(\{ ctx, store, t, statusHolder \}\)\)/);
});

test("browser: session menu 「移到项目 ›」 lists New project first, then the other projects; the list refreshes on open", async () => {
  let states = 0;
  const store = client.createStore(async (body) => {
    if (body.op === "state") {
      states += 1;
      return { sessionIds: ["s1"], homes: { s1: "w1" }, targets: ["w1", "w2", "w3"], titles: { w1: "", w2: "资料库", w3: "刚建的" }, movedFrom: {}, movedTo: {} };
    }
    return {};
  });
  const t = (key) => client.DICTS.zh[key];
  assert.deepEqual(client.menuFor("s1", store, t), []);
  await store.reload();
  store.refresh();
  assert.equal(states, 1);
  const [item] = client.menuFor("s1", store, t);
  assert.equal(item.label, "移到项目");
  assert.deepEqual(item.children.map((child) => child.label), ["新项目…", "资料库", "刚建的"]);
  assert.equal(item.children[1].separatorBefore, true);
  item.children[2].run();
  assert.deepEqual(client.pending(), { sessionId: "s1", target: { id: "w3", title: "刚建的" } });
  item.children[0].run();
  assert.deepEqual(client.pending(), { sessionId: "s1" });
  client.setPending(null);
  assert.deepEqual(client.menuFor("s9", store, t), []);
});

test("browser: one state request at a time; the menu signal fires only when the list changes", async () => {
  let calls = 0;
  let answer = { sessionIds: ["s1"], homes: {}, targets: ["w1"], titles: {}, movedFrom: {}, movedTo: {} };
  const store = client.createStore(async (body) => {
    if (body.op === "state") {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return answer;
    }
    return {};
  });
  let signals = 0;
  store.viewSignal.subscribe(() => { signals += 1; });
  const first = store.reload();
  assert.equal(store.reload(), first);
  await first;
  assert.equal(calls, 1);
  assert.equal(signals, 1);
  await store.reload();
  assert.equal(signals, 1);
  answer = { ...answer, targets: ["w1", "w2"] };
  await store.reload();
  assert.equal(signals, 2);
});

test("browser: dropped on another project's session, the moved one lands at that spot in the sidebar order", () => {
  assert.deepEqual(client.insertAt(["a", "b", "c"], "n", { sessionId: "b", half: "before" }), ["a", "n", "b", "c"]);
  assert.deepEqual(client.insertAt(["a", "b", "c"], "n", { sessionId: "c", half: "after" }), ["a", "b", "c", "n"]);
  assert.deepEqual(client.insertAt(["a", "b"], "n", { sessionId: "gone", half: "after" }), ["n", "a", "b"]);
  const calls = [];
  const workspace = { view: { setSessionOrder: (...args) => calls.push(args) } };
  const storage = (state) => ({ getItem: (key) => (key === "dsh.workspace.view.v5" ? JSON.stringify(state) : null) });
  // 已经是手动排序：在存着的顺序里插，别的项目的顺序原样带上。
  const manual = { orderBy: "manual", sessionOrderByAccount: { w2: ["a", "b"], w9: ["x"] } };
  client.placeSession({ workspace }, "w2", "n", { sessionId: "a", half: "after" }, storage(manual));
  assert.deepEqual(calls.at(-1), ["w2", ["a", "n", "b"], manual.sessionOrderByAccount]);
  // 按更新时间排：每一组现在的顺序全部冻结（别的组看起来不变），目标组里插到落点。
  const byId = Object.fromEntries(Object.entries({
    a: { updatedAt: 30 }, b: { updatedAt: 10 }, p: { updatedAt: 20 }, x: { updatedAt: 5 }, u: { updatedAt: 40 },
    sub: { updatedAt: 99, origin: "subagent" }, cur: { updatedAt: 1, blank: true, retainedBy: { mainView: 1 } },
  }).map(([id, summary]) => [id, { id, ...summary }]));
  const workspaces = { list: { getSnapshot: () => ({ items: [{ workspaceId: "w2", sessionIds: ["b", "a", "p"] }, { workspaceId: "w9", sessionIds: ["x", "cur"] }] }) } };
  const sessions = { list: { getSnapshot: () => ({ ids: ["a", "b", "p", "x", "u", "sub", "cur"], byId }) } };
  client.placeSession({ workspace, workspaces, sessions }, "w2", "n", { sessionId: "p", half: "after" }, storage({ orderBy: "updated" }));
  const [key, order, initial] = calls.at(-1);
  assert.equal(key, "w2");
  assert.deepEqual(order, ["a", "p", "n", "b"]);
  assert.deepEqual(initial, { w2: ["a", "p", "b"], w9: ["cur", "x"], "": ["sub", "u"], __flat_session_order__: ["cur", "u", "a", "p", "b", "x"] });
  // 落在置顶会话上：排到第一个不置顶的前面。
  const pinnedWorkspaces = { list: { getSnapshot: () => ({ items: [{ workspaceId: "w2", sessionIds: ["b", "a", "p"] }], pinnedSessionIds: ["a"] }) } };
  client.placeSession({ workspace, workspaces: pinnedWorkspaces, sessions }, "w2", "n", { sessionId: "a", half: "before" }, storage({ orderBy: "updated" }));
  assert.deepEqual(calls.at(-1)[1], ["a", "n", "p", "b"]);
  calls.pop();
  // 按更新时间但拿不到会话名单：不排，照 dsh 的规则显示。
  client.placeSession({ workspace }, "w2", "n", { sessionId: "a", half: "after" }, storage({ orderBy: "updated" }));
  assert.equal(calls.length, 2);
  // dsh 改了 store：什么都不做，不报错。
  client.placeSession({ workspace: { view: {} } }, "w2", "n", { sessionId: "a", half: "after" }, storage(manual));
  assert.equal(calls.length, 2);
});

test("browser: file drags from the OS are never taken for a session drag", () => {
  assert.equal(client.fromOs({ dataTransfer: { types: ["Files"] } }), true);
  assert.equal(client.fromOs({ dataTransfer: { types: ["text/plain"] } }), false);
  assert.equal(client.fromOs({}), false);
});

test("browser: icons are the Iconify lucide bodies", () => {
  for (const body of Object.values(client.ICONS)) assert.match(body, /stroke="currentColor"/);
});

//#endregion

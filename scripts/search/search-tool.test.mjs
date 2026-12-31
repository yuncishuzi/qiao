import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createHandler, createSessionIndex } from "../../internal/app/plugins/dsh-qiao-search/index.js";
import { contextAround, createSearchTool, isSearchFile, RESULT_LIMIT, waitForIndex } from "../../internal/app/plugins/dsh-qiao-search/tool.js";

const phrase = "自画像";
const path = (name) => join(tmpdir(), name);
const foundFile = path("drawing.png");
const missingFile = path("missing.png");
const privatePath = path("private.png");
const user = (seq, text, kind) => ({
  seq, type: "user/message", time: seq * 10,
  data: { content: [{ type: "text", text }], ...(kind ? { source: { kind } } : {}) },
});
const assistant = (seq, text) => ({ seq, time: seq * 10, type: "assistant/message", data: { message: { content: [{ type: "text", text }] } } });
const delivered = (seq, files) => ({ seq, time: seq * 10, type: "deliverables/presented", data: { files: files.map((path) => ({ path })) } });
const makeSession = (id) => ({ id, header: {} });

test("the tool awaits the first index and returns compact, bounded hits from the palette's sources", async (t) => {
  const sessions = {
    agent: [user(0, "三天前画的自画像"), user(1, "宿主塞进来的提醒", "qiao"), assistant(2, "已经画好"), delivered(3, [foundFile, missingFile, privatePath])],
    bot: [user(4, phrase, "schedule")],
    room: [user(5, phrase, "user")],
    hidden: [user(9, phrase)],
  };
  let finishReading;
  const reading = new Promise((resolve) => { finishReading = resolve; });
  const index = createSessionIndex({
    DatabaseSync,
    listSnapshots: () => Object.keys(sessions).map((id) => ({ header: { id, createdAt: 10 }, revision: 1 })),
    readEvents: async (id) => { await reading; return sessions[id]; },
  });
  t.after(() => index.close());
  const handler = createHandler({
    index, project: null,
    statFile: async (file) => file === missingFile ? undefined : { isFile: () => true },
    bot: () => ({
      searchContext: async (caller) => ({
        owner: (id) => ({ bot: { kind: "bot", botId: "b" }, room: { kind: "room", roomId: "r" }, hidden: { kind: "hidden" } }[id] ?? { kind: "agent" }),
        bots: { b: { id: "b", name: "小巧" } }, rooms: { r: { id: "r", name: "工作群", members: ["b"] } },
        hidesPath: (file) => caller !== undefined && file === privatePath,
      }),
      memorySearch: async () => Array.from({ length: 15 }, () => ({ botId: "b", text: phrase.repeat(300) })),
    }),
    cloudFetch: async () => Response.json({ documents: Array.from({ length: 12 }, (_, id) => ({ id, name: `${phrase}-${id}.pdf` })), memories: [{ text: "unrequested" }] }),
  });
  const tool = createSearchTool({
    handlerReady: async () => handler,
    available: () => true,
    readContext: (_caller, id, seq) => contextAround(sessions[id], seq),
  });
  const session = makeSession("caller");
  const exec = { agent: { session }, signal: new AbortController().signal };
  let done = false;
  const pending = tool.execute({ query: phrase }, exec).then((value) => { done = true; return value; });
  await new Promise(setImmediate);
  assert.equal(done, false);
  finishReading();
  const value = await pending;
  assert.deepEqual(new Set(value.sessions.map((row) => row.kind)), new Set(["agent", "bot", "room"]));
  assert.deepEqual(value.files.map(({ path, context, missing }) => [path, context, missing]), [
    [foundFile, "三天前画的自画像", false], [missingFile, "三天前画的自画像", true],
  ]);
  assert.equal(value.botMemories.length, RESULT_LIMIT);
  assert.equal(value.botMemories[0].snippet.length, 180);
  assert.equal(value.knowledgeFiles.length, RESULT_LIMIT);
  assert.ok(!handler.allowed.has(foundFile), "a tool hit does not grant the palette's open route");
  assert.ok(isSearchFile(session, foundFile));
  assert.ok(!isSearchFile(session, missingFile));
  assert.ok(!isSearchFile(session, privatePath));
  assert.ok(!isSearchFile(makeSession("caller"), foundFile));
  const context = { op: "context", sessionId: "agent", seq: 0 };
  assert.deepEqual((await tool.execute(context, exec)).messages.map(({ role, seq }) => [role, seq]), [["user", 0], ["assistant", 2]]);
  assert.ok((await tool.execute({ ...context, sessionId: "hidden" }, exec)).error);
  assert.ok((await tool.execute(context, { agent: { session: makeSession("another") } })).error);
  assert.deepEqual(Object.keys(await tool.execute({ query: phrase, categories: ["files"] }, exec)), ["files"]);
  // 无痕会话（dsh-qiao-kb 的「无痕」）：Bot 和群的记忆不搜，别的照常。
  const KB = Symbol.for("qiao.kb.scope");
  const saved = globalThis[KB];
  globalThis[KB] = { incognito: (s) => s === session };
  try {
    const ghost = await tool.execute({ query: phrase }, exec);
    assert.equal(ghost.botMemories, undefined);
    assert.ok(ghost.sessions.length > 0);
    assert.deepEqual(Object.keys(await tool.execute({ query: phrase, categories: ["bot_memories"] }, exec)), []);
  } finally {
    if (saved === undefined) delete globalThis[KB];
    else globalThis[KB] = saved;
  }
});

test("only returned (including the actual matched Bot part) sessions and files can be read or presented", async () => {
  const rows = Array.from({ length: 10 }, (_, seq) => ({ id: "title-part", open: { at: { sessionId: `body-part-${seq}`, seq } } }));
  const files = Array.from({ length: 10 }, (_, seq) => ({ path: path(`hit-${seq}`), sessionId: `file-session-${seq}`, open: {} }));
  const tool = createSearchTool({
    handlerReady: async () => ({ toolLocal: async () => ({ sessions: rows, files }) }),
    available: () => true,
    readContext: () => [],
  });
  const session = makeSession("caller");
  const exec = { agent: { session } };
  const value = await tool.execute({ query: "hit", categories: ["sessions", "files"] }, exec);
  assert.equal(value.sessions.length, RESULT_LIMIT);
  assert.equal(value.files.length, RESULT_LIMIT);
  const read = (sessionId) => tool.execute({ op: "context", sessionId, seq: 0 }, exec);
  assert.deepEqual(await read("body-part-0"), { messages: [] });
  assert.deepEqual(await read("file-session-0"), { messages: [] });
  assert.ok((await read("body-part-9")).error);
  assert.ok((await read("title-part")).error);
  assert.ok(isSearchFile(session, files[0].path));
  assert.ok(!isSearchFile(session, files[9].path));
});

// 「无痕」（dsh-qiao-kb，含无痕项目里的会话，用户 12-17）：别的会话搜不到无痕会话的对话和交付的文件；它自己（和它的
// 子代理）照常能搜到自己的。
test("incognito sessions' chats and files are hidden from other sessions' searches", async () => {
  const rows = [
    { id: "ghost", kind: "agent", open: { at: { sessionId: "ghost", seq: 1 } } },
    { id: "title", kind: "agent", open: { at: { sessionId: "normal", seq: 2 } } },
  ];
  const files = [
    { path: path("ghost.png"), sessionId: "ghost", open: {} },
    { path: path("normal.png"), sessionId: "normal", open: {} },
  ];
  const tool = createSearchTool({
    handlerReady: async () => ({ toolLocal: async () => ({ sessions: rows, files }) }),
    available: () => true,
    readContext: () => [],
  });
  const KB = Symbol.for("qiao.kb.scope");
  const saved = globalThis[KB];
  globalThis[KB] = { incognito: () => false, incognitoIds: () => new Set(["ghost"]) };
  try {
    const other = await tool.execute({ query: "x", categories: ["sessions", "files"] }, { agent: { session: makeSession("caller") } });
    assert.deepEqual(other.sessions.map((row) => row.sessionId), ["normal"]);
    assert.deepEqual(other.files.map((row) => row.sessionId), ["normal"]);
    assert.ok((await tool.execute({ op: "context", sessionId: "ghost", seq: 1 }, { agent: { session: makeSession("caller") } })).error);
    const own = await tool.execute({ query: "x", categories: ["sessions", "files"] }, { agent: { session: makeSession("ghost") } });
    assert.deepEqual(own.sessions.map((row) => row.sessionId), ["ghost", "normal"]);
    const child = await tool.execute({ query: "x", categories: ["files"] }, { agent: { session: { id: "sub", header: { parentSession: "ghost" } } } });
    assert.deepEqual(child.files.map((row) => row.sessionId), ["ghost", "normal"]);
  } finally {
    if (saved === undefined) delete globalThis[KB];
    else globalThis[KB] = saved;
  }
});

test("index wait has a deadline and respects cancellation", async () => {
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const never = () => new Promise(() => {});
    await assert.rejects(waitForIndex(never, undefined, 10), { name: "TimeoutError" });
    const controller = new AbortController();
    const pending = waitForIndex(never, controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
  } finally {
    clearTimeout(keepAlive);
  }
});

test("delivery arriving on a later index sync keeps its request and reply", async (t) => {
  const events = [
    { seq: 0, type: "turn/start", data: { turn: 1 } }, user(1, "画自画像", "user"), assistant(2, "已画好衣服"),
  ];
  let revision = 0;
  const index = createSessionIndex({
    DatabaseSync,
    listSnapshots: () => [{ header: { id: "bot" }, revision }],
    readEvents: (id, from) => events.slice(from),
  });
  t.after(() => index.close());
  await index.sync();
  events.push({ ...delivered(3, [foundFile]), data: { turn: 1, files: [{ path: foundFile }] } });
  revision++;
  await index.sync();
  const [file] = index.deliveredFiles();
  assert.equal(file.ask, "画自画像");
  assert.equal(file.reply, "已画好衣服");
});

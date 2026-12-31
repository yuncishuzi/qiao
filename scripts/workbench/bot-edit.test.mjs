// Bot 也能像 Agent 一样改工作台（设计稿 §16 第 5 条）：编辑绑在 Bot 的聊天上、放弃换回快照、Bot 右栏的「编辑」和「创建工作台」。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/workbench/bot-edit.test.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createEdits } from "../../internal/app/plugins/dsh-qiao-workbench/lib/edits.js";
import { createRoutes, PREFIX } from "../../internal/app/plugins/dsh-qiao-workbench/lib/routes.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-workbench");
const base = mkdtempSync(join(tmpdir(), "qwb-botedit-"));
after(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const setup = () => {
  const root = join(base, `r${++n}`);
  const userDir = join(root, "user");
  mkdirSync(join(userDir, "board", "ui"), { recursive: true });
  writeFileSync(join(userDir, "board", "workbench.json"), '{"id":"board"}');
  writeFileSync(join(userDir, "board", "ui", "index.html"), "v1");
  return { root, userDir, edits: createEdits({ root: join(root, "edits"), userDir, now: () => 7 }) };
};
const call = (handler, method, path, body) => new Promise((resolve) => {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  const req = { method, url: `${PREFIX}/${path}`, headers: body === undefined ? {} : { "content-type": "application/json" }, async *[Symbol.asyncIterator]() { yield* chunks; } };
  handler(req, { statusCode: 200, writeHead(status) { this.statusCode = status; }, end(text) { resolve({ status: this.statusCode, body: text ? JSON.parse(text) : null }); } });
});

test("编辑绑在 Bot 的聊天上：只有它能保存、放弃；别人不能接手；放弃换回快照", () => {
  const { userDir, edits } = setup();
  assert.deepEqual(edits.start("board", { chat: "bot:xq" }), { at: 7, session: null, chat: "bot:xq" });
  assert.equal(edits.ownerOf("board"), "bot:xq");
  writeFileSync(join(userDir, "board", "ui", "index.html"), "v2 Bot 改的");
  assert.throws(() => edits.start("board"), { status: 409 }, "Agent 不能接手");
  assert.throws(() => edits.start("board", { chat: "bot:am" }), { status: 409 }, "别的 Bot 不能接手");
  assert.throws(() => edits.remember("board", "agent-s1"), { status: 409 }, "Agent 的会话不记上去");
  assert.throws(() => edits.finish("board", { keep: false }), { status: 409 }, "Agent 的编辑栏结束不了 Bot 的");
  assert.throws(() => edits.finish("board", { keep: true, chat: "room:r1" }), { status: 409 });
  assert.equal(edits.start("board", { chat: "bot:xq" }).at, 7, "同一个聊天再进：不重拍");
  assert.deepEqual(edits.finish("board", { keep: false, chat: "bot:xq" }), { restored: true, session: null, undo: false });
  assert.equal(readFileSync(join(userDir, "board", "ui", "index.html"), "utf8"), "v1");
  assert.equal(edits.ownerOf("board"), undefined);
});

test("Agent 的编辑照旧；Bot 也接不过去", () => {
  const { userDir, edits } = setup();
  edits.start("board");
  edits.remember("board", "s1");
  assert.equal(edits.ownerOf("board"), null);
  assert.throws(() => edits.start("board", { chat: "bot:xq" }), { status: 409 });
  assert.throws(() => edits.finish("board", { keep: false, chat: "bot:xq" }), { status: 409 });
  writeFileSync(join(userDir, "board", "ui", "index.html"), "v2");
  assert.deepEqual(edits.finish("board", { keep: true }), { restored: false, session: "s1", undo: true });
  assert.equal(edits.sessionOf("board"), "s1");
});

test("接口：edit-start / edit-finish 带 where.chat；种类表告诉页面谁在改；Agent 的请求照旧", async () => {
  const { userDir, edits } = setup();
  const finished = [];
  const registry = { packs: new Map([["board", { id: "board", label: "看板", source: "user", free: true, ui: "ui/index.html", dir: join(userDir, "board") }]]), kinds: new Map(), broken: [] };
  const handler = createRoutes({ reject: () => undefined, registry, cwdOf: async () => null, store: { userDir }, edits, onEditFinish: (id, run) => (finished.push(id), run()) });
  const started = await call(handler, "POST", "edit-start", { kind: "board", where: { chat: "bot:xq" } });
  assert.equal(started.status, 200);
  assert.equal(started.body.chat, "bot:xq");
  assert.equal(started.body.session, null, "Bot 的编辑不给 Agent 的会话");
  const kinds = (await call(handler, "GET", "kinds")).body.kinds;
  assert.deepEqual([kinds[0].editing, kinds[0].editChat, kinds[0].free], [true, "bot:xq", true]);
  assert.equal((await call(handler, "POST", "edit-start", { kind: "board" })).status, 409, "Agent 的「编辑」进不来");
  assert.equal((await call(handler, "POST", "edit-finish", { kind: "board", keep: false })).status, 409, "Agent 那边结束不了");
  assert.equal((await call(handler, "POST", "edit-finish", { kind: "board", keep: true, where: { chat: "bot:other" } })).status, 409);
  assert.equal((await call(handler, "POST", "edit-session", { kind: "board", session: "s9" })).status, 409);
  writeFileSync(join(userDir, "board", "ui", "index.html"), "v2");
  const done = await call(handler, "POST", "edit-finish", { kind: "board", keep: false, where: { chat: "bot:xq" } });
  assert.deepEqual([done.status, done.body.restored], [200, true]);
  assert.ok(finished.every((id) => id === "board") && finished.length >= 1, "结束都经过 onEditFinish（Bot 做的记录跟着换文件夹）");
  assert.equal(readFileSync(join(userDir, "board", "ui", "index.html"), "utf8"), "v1");
  // Agent：不带 where，和以前一样
  assert.equal((await call(handler, "POST", "edit-start", { kind: "board" })).status, 200);
  assert.equal((await call(handler, "POST", "edit-finish", { kind: "board", keep: true })).status, 200);
  assert.equal((await call(handler, "POST", "edit-start", { kind: "board", where: { chat: "evil chat" } })).body.chat, undefined, "不像聊天的 where 当 Agent 的");
  assert.ok(existsSync(join(userDir, "board")));
});

test("接口（用户 12-12）：用户点「编辑」是 manual；AI 自己改的不是", async () => {
  const { userDir, edits } = setup();
  const registry = { packs: new Map([["board", { id: "board", label: "看板", source: "user", free: true, ui: "ui/index.html", dir: join(userDir, "board") }]]), kinds: new Map(), broken: [] };
  const handler = createRoutes({ reject: () => undefined, registry, cwdOf: async () => null, store: { userDir }, edits, onEditFinish: (id, run) => run() });
  const kind = async () => (await call(handler, "GET", "kinds")).body.kinds[0];
  // AI 自己开始（宿主调 edits.start，不经接口）：没有 editManual
  edits.start("board", { chat: "bot:xq" });
  assert.deepEqual([(await kind()).editing, (await kind()).editManual], [true, undefined]);
  // 用户在同一个聊天点「编辑」：变成 manual
  await call(handler, "POST", "edit-start", { kind: "board", where: { chat: "bot:xq" } });
  assert.equal((await kind()).editManual, true);
  assert.equal((await call(handler, "POST", "edit-undo", { kind: "board" })).status, 404, "没有撤销接口（用户跟 Bot 说）");
});

const plain = (value) => JSON.parse(JSON.stringify(value));
function client({ replies = {} } = {}) {
  let mod;
  const calls = [];
  const added = [];
  const g = {};
  g[Symbol.for("qiao.refs")] = { add: (where, refs, opts) => (added.push({ where, refs, opts }), true) };
  const fetchImpl = async (url, init) => {
    const path = url.slice("/qiao-workbench/v1/".length);
    calls.push([path, init.body ? JSON.parse(init.body) : null]);
    return { ok: true, json: async () => replies[path] ?? {} };
  };
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window: { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } } }, globalThis: g, fetch: fetchImpl });
  const t = (key, vars = {}) => key.replace(/./, (c) => c) + (Object.keys(vars).length ? `:${JSON.stringify(vars)}` : "");
  return { T: mod.__test, calls, added, t };
}

test("页面：编辑栏只出在主人的右栏（Bot 的在它的聊天，Agent 的在 Agent 会话）", () => {
  const { T } = client();
  T.editBus.set("board", true, "bot:xq");
  assert.equal(T.editShownIn("board", { chat: "bot:xq" }), true);
  assert.equal(T.editShownIn("board", { chat: "bot:am" }), false);
  assert.equal(T.editShownIn("board", { session: "s1" }), false, "Agent 的右栏不出 Bot 的编辑栏");
  T.editBus.set("board", true, null);
  assert.equal(T.editShownIn("board", { session: "s1" }), true, "Agent 照旧");
  assert.equal(T.editShownIn("board", null), true);
  assert.equal(T.editShownIn("board", { chat: "bot:xq" }), false, "Bot 的右栏不出 Agent 的编辑栏");
  T.editBus.set("board", false);
  assert.equal(T.editShownIn("board", { session: "s1" }), false);
});

test("页面：Bot 右栏的「编辑」——只给用户自己做的、不带 kind.js、有界面的；进编辑、输入框放引用和一句话", async () => {
  const { T, calls, added, t } = client({ replies: { "edit-start": { at: 1, chat: "room:r1" } } });
  assert.equal(T.botEditable({ id: "a", user: true, ui: true, free: true }), true);
  assert.equal(T.botEditable({ id: "b", user: true, ui: true }), false, "带 kind.js 的");
  assert.equal(T.botEditable({ id: "c", user: false, ui: true, free: true }), false, "云端的");
  assert.equal(T.botEditable({ id: "d", user: true, ui: false, free: true }), false);
  T.editBus.set("e", true, "bot:xq");
  assert.equal(T.botEditable({ id: "e", user: true, ui: true, free: true }), false, "有人在改");
  T.kindsById.set("board", { id: "board", label: "看板", user: true, ui: true, free: true });
  await T.startBotEdit("board", { chat: "room:r1" }, t);
  assert.deepEqual(calls.at(-1), ["edit-start", { kind: "board", where: { chat: "room:r1" } }]);
  assert.equal(T.editBus.ownerOf("board"), "room:r1", "群里的座位：绑在群的聊天上");
  assert.deepEqual(plain(added.at(-1).where), { chat: "room:r1" }, "引用放进群的输入框");
  assert.equal(added.at(-1).refs[0].kind, "board.workbench");
  assert.match(added.at(-1).opts.text, /edit\.botAsk/);
  assert.equal(added.at(-1).opts.send, undefined, "不替用户发：用户自己发出去的话才算本人的要求");
  await assert.rejects(T.startBotEdit("board", { session: "s1" }, t), /no chat/, "Agent 会话不走这条");
  await T.finishEdit("board", false, { chat: "room:r1" });
  assert.deepEqual(calls.at(-1), ["edit-finish", { kind: "board", keep: false, where: { chat: "room:r1" } }]);
  await T.finishEdit("board", true, { session: "s1" });
  assert.deepEqual(calls.at(-1), ["edit-finish", { kind: "board", keep: true }], "Agent 照旧不带 where");
});

test("页面：Bot 右栏的「创建工作台」只往输入框里填一句", () => {
  const { T, calls, added, t } = client();
  assert.equal(T.askCreateIn({ chat: "bot:xq" }, t), true);
  assert.deepEqual(plain(added.at(-1)), { where: { chat: "bot:xq" }, refs: [], opts: { text: "create.botAsk" } });
  assert.equal(T.askCreateIn({ session: "s1" }, t), false);
  assert.equal(calls.length, 0, "不调接口");
});

test("复审二：放弃换回快照记下时间（Bot 的记录对不上文件夹时「信任」照样不给）", () => {
  const { edits } = setup();
  edits.start("board", { chat: "bot:xq" });
  assert.equal(edits.restoredAt("board"), null);
  edits.finish("board", { keep: false, chat: "bot:xq" });
  assert.equal(edits.restoredAt("board"), 7);
  assert.equal(edits.ownerOf("board"), undefined);
  edits.start("board");
  assert.equal(edits.finish("board", { keep: true }).restored, false);
  assert.equal(edits.restoredAt("board"), 7, "保存不抹掉");
});

test("§17 提议的接口：Bot 在忙时不给；回答只认 make / open / no", async () => {
  const { userDir, edits } = setup();
  let busy = false;
  const answers = [];
  const registry = { packs: new Map(), kinds: new Map(), broken: [] };
  const handler = createRoutes({ reject: () => undefined, registry, cwdOf: async () => null, store: { userDir }, edits, activity: { state: () => ({ busy, turns: 0 }) }, suggestions: { get: (bot) => (bot === "xq" ? { match: "new", title: "项目管理", text: "要不要做" } : null), answer: async (bot, answer) => (answers.push([bot, answer]), true) } });
  assert.equal((await call(handler, "GET", "suggest?bot=xq")).body.suggestion.title, "项目管理");
  busy = true;
  assert.equal((await call(handler, "GET", "suggest?bot=xq")).body.suggestion, null, "在忙：等空下来");
  assert.equal((await call(handler, "GET", "suggest?bot=a%20b")).status, 400);
  assert.equal((await call(handler, "POST", "suggest-answer", { bot: "xq", answer: "delete" })).status, 400);
  assert.equal((await call(handler, "POST", "suggest-answer", { bot: "xq", answer: "no" })).body.ok, true);
  assert.deepEqual(answers, [["xq", "no"]]);
});

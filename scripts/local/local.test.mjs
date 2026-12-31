// 社区版的本机记忆、无痕记录、自己的模型怎么分工：qiao-bot/qiao/local-memory.js、dsh-qiao-local。
//   vendor/dsh/node --test scripts/local/local.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { localMemory, profileOf } from "../../internal/app/plugins/qiao-bot/qiao/local-memory.js";
import { createIncognitoSessions, printOf } from "../../internal/app/plugins/dsh-qiao-local/lib/incognito-sessions.js";
import { apply, installModels, MODELS } from "../../internal/app/plugins/dsh-qiao-local/index.js";

import { createAsk } from "../../internal/app/plugins/dsh-qiao-local/lib/ask.js";

const folder = (t) => { const dir = mkdtempSync(join(tmpdir(), "qiao-local-")); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const post = (call, content, more = {}) => call("POST", "/v1/memory", { content, type: "fact", ...more });

test("本机记忆：存、一样的不重复存、替换、删；重开还在；同时来的几次写都留下", async (t) => {
  const file = join(folder(t), "a", "user.json");
  const call = localMemory(file);
  const { memory } = await post(call, "喜欢简短的回复");
  assert.equal((await post(call, "喜欢简短的回复。")).deduplicated, true);
  const changed = await post(call, "喜欢详细的回复", { replaces: [memory.id] });
  assert.deepEqual(changed.superseded, [memory.id]);
  await Promise.all(Array.from({ length: 20 }, (_, i) => post(call, `第 ${i} 件事`)));
  const again = localMemory(file);
  assert.equal((await again("GET", "/v1/memory")).memories.length, 21);
  await again("DELETE", `/v1/memory/${changed.memory.id}`);
  assert.equal((await again("GET", "/v1/memory")).memories.length, 20);
  await assert.rejects(post(again, "新的", { replaces: ["mem_none"] }), { status: 409 });
  await assert.rejects(again("GET", "/v1/memory/tidy"), { status: 404 });
});

test("本机记忆：文件坏了不覆盖", async (t) => {
  const file = join(folder(t), "user.json");
  writeFileSync(file, "{ 坏了");
  await assert.rejects(post(localMemory(file), "新的一条"), /damaged/);
  assert.equal(readFileSync(file, "utf8"), "{ 坏了");
});

test("开头带的那份：不能做的事全带，其余新的先带，装不下的不带", () => {
  const item = (id, type, day, content) => ({ id, type, content, updated_at: `2026-01-${day}` });
  const got = profileOf([item("f", "fact", "01", "旧"), item("big", "fact", "09", "长".repeat(3000)), item("p", "preference", "02", "偏好"), item("c", "constraint", "01", "不能")]);
  assert.deepEqual(got.map((x) => x.id), ["c", "p", "f"]);
});

test("无痕记录：重开还在；分叉的也算；读不出来时都当无痕、不覆盖", (t) => {
  const file = join(folder(t), "incognito.json");
  const event = { type: "user/message", time: 5, data: { source: { kind: "user" }, content: "你好" } };
  const marks = createIncognitoSessions(file);
  marks.mark("a", { print: printOf(event), since: 10 });
  const again = createIncognitoSessions(file);
  assert.deepEqual([again.has("a"), again.has("b"), again.inherits(printOf(event), 12), again.inherits(printOf(event), 9)], [true, false, true, false]);
  again.forget(["a"]);
  assert.equal(createIncognitoSessions(file).has("a"), false);
  writeFileSync(file, "坏");
  const bad = createIncognitoSessions(file);
  bad.mark("c");
  assert.deepEqual([bad.has("随便"), readFileSync(file, "utf8")], [true, "坏"]);
});

test("插件：普通会话不是无痕；无痕项目里的是，移出去以后也是；无痕的、子代理、助手的会话都看不到记忆", async (t) => {
  const listeners = new Map();
  let section, tool;
  const ctx = {
    on: (name, fn) => { listeners.set(name, fn); return () => {}; },
    effect: (fn) => { const off = fn(); if (typeof off === "function") t.after(off); },
    inject: (_names, fn) => fn(ctx),
    systemPrompt: { section: (value) => { section = value; return () => {}; } },
    tools: { register: (value) => { tool = value; return () => {}; } },
    connection: { fetch: { register: () => () => {} } },
  };
  const keep = ["qiao.workspaces", "qiao.bot", "qiao.user-memory"].map((key) => [Symbol.for(key), globalThis[Symbol.for(key)]]);
  t.after(() => { for (const [key, value] of keep) if (value === undefined) delete globalThis[key]; else globalThis[key] = value; });
  let projects = ["/秘密"];
  globalThis[Symbol.for("qiao.workspaces")] = { incognitoOf: (cwd) => projects.includes(cwd) };
  globalThis[Symbol.for("qiao.bot")] = { isBotSession: (id) => id === "bot" };
  let lines = ["喜欢表格"];
  globalThis[Symbol.for("qiao.user-memory")] = { profile: () => lines, list: async () => [{ id: "1", text: "喜欢表格" }] };
  apply(ctx, {}, { home: folder(t), defineTool: (value) => value });
  const scope = globalThis[Symbol.for("qiao.kb.scope")];
  const plain = { id: "plain", header: { cwd: "/普通" } };
  const secret = { id: "secret", header: { cwd: "/秘密" } };
  const child = { id: "child", header: { cwd: "/普通", origin: "subagent", parentSession: "secret" } };
  assert.deepEqual([scope.incognito(plain), scope.incognito(secret), scope.incognito(child)], [false, true, false]);
  listeners.get("session/event")(secret, { type: "turn/start", time: 1 });
  projects = [];
  assert.deepEqual([scope.incognito(secret), scope.incognito(child), [...scope.incognitoIds()]], [true, true, ["secret"]]);
  const text = (session) => section.text({ agent: { session } });
  assert.match(text(plain), /喜欢表格/);
  lines = ["别的"];
  assert.match(text(plain), /喜欢表格/);
  for (const session of [secret, child, { id: "bot", header: {} }, { id: "sub", header: { origin: "subagent", parentSession: "plain" } }]) {
    assert.equal(text(session), "");
    assert.ok((await tool.execute({ op: "read" }, { agent: { session } })).error);
  }
  assert.deepEqual((await tool.execute({ op: "read" }, { agent: { session: plain } })).entries, [{ id: "1", text: "喜欢表格" }]);
});

/** 假的 dsh：模型目录、默认模型、凭据；回设置页那个接口和给别的插件用的那一份。 */
function modelsHost(t, { catalog = {}, now } = {}) {
  const state = { catalog, now, keys: {} };
  let route;
  const ctx = {
    on: () => () => {},
    effect: (fn) => { const off = fn(); if (typeof off === "function") t.after(off); },
    inject: (_names, fn) => fn(ctx),
    agentDefaultModel: { currentSelection: () => state.now },
    llm: { listProviders: () => Object.keys(state.catalog).map((id) => ({ id, name: id })), listModels: async (id) => state.catalog[id].map((m) => (typeof m === "string" ? { id: m } : m)) },
    credentials: { resolve: async (ref) => (ref in state.keys ? { value: state.keys[ref] } : undefined), set: async (ref, value) => { state.keys[ref] = value; }, unset: async (ref) => { delete state.keys[ref]; } },
    connection: { fetch: { register: (value) => { route = value; return () => {}; } } },
  };
  installModels(ctx, folder(t));
  const ask = async (body, headers = { "x-qiao-own-models": "1" }) => (await route.fetch(new Request("http://localhost/api/qiao-own-models", { method: "POST", headers, body: JSON.stringify(body) }))).json();
  return { state, ask, own: globalThis[MODELS] };
}

test("小任务模型：选过的优先；没选用默认那家的轻量模型；都没有用默认；自己跑起来的小事不拿贵的默认模型做", async (t) => {
  const { state, ask, own } = modelsHost(t, { catalog: { mine: ["big", "x-flash"], other: ["y-mini", "z"], "local-agent": ["cli"], "qiao-debug": ["dbg"] }, now: { provider: "mine", model: "big" } });
  assert.deepEqual([await own.small(), await own.background()], [{ provider: "mine", model: "x-flash" }, { provider: "mine", model: "x-flash" }]);
  const first = (await ask({ op: "get" })).value;
  assert.deepEqual([first.small, first.auto, first.models.map((m) => m.id)], [null, { name: "x-flash", light: true }, ["big", "x-flash", "y-mini", "z"]]);
  state.catalog.mine = ["big"];
  assert.deepEqual([await own.small(), await own.background()], [{ provider: "mine", model: "big" }, null], "不会自己换到另一家去");
  assert.equal((await ask({ op: "small", route: { provider: "other", model: "nope" } })).error.code, "models/gone");
  assert.deepEqual((await ask({ op: "small", route: { provider: "other", model: "z" } })).value.small, { provider: "other", model: "z" });
  assert.deepEqual([await own.small(), own.smallNow(), await own.background()], Array(3).fill({ provider: "other", model: "z" }));
  delete state.catalog.other;
  assert.deepEqual(await own.small(), { provider: "mine", model: "big" }, "选的那家删了");
  state.catalog = {};
  assert.deepEqual([await own.small(), await own.background(), (await ask({ op: "get" })).value.models], [null, null, []]);
});

test("快捷输入要看图：默认模型明说不收图时换成用户加的能看图的，不然不换", async (t) => {
  const { state, own } = modelsHost(t, { catalog: { mine: [{ id: "blind", inputModalities: ["text"] }, { id: "eyes" }] }, now: { provider: "mine", model: "blind" } });
  assert.deepEqual(await own.sight(), { provider: "mine", model: "eyes" });
  state.now = { provider: "mine", model: "eyes" };
  assert.equal(await own.sight(), null);
});

test("百炼：默认都关着；两种 Key 的地址和能用的不一样；接口不回 Key，别的网页调不了", async (t) => {
  const before = process.env.MY_BAILIAN_API_KEY;
  delete process.env.MY_BAILIAN_API_KEY;
  t.after(() => { if (before !== undefined) process.env.MY_BAILIAN_API_KEY = before; });
  const { state, ask, own } = modelsHost(t);
  assert.equal((await ask({ op: "get" }, {})).error.code, "models/forbidden");
  assert.equal((await ask({ op: "get" }, { "x-qiao-own-models": "1", "sec-fetch-site": "cross-site" })).error.code, "models/forbidden");
  const set = (body) => ask({ op: "bailian", ...body });
  assert.equal((await set({ decide: true })).error.code, "bailian/key");
  assert.equal((await set({ key: "'sk-abcdefghijk'" })).error.code, "bailian/key");
  const PAID = "sk-paid-abcdefgh", PLAN = "sk-sp-abcdefgh";
  const paid = await set({ key: PAID });
  assert.deepEqual(paid.value.bailian, { decide: false, voice: false, space: "", key: true, plan: false, decideReady: false, voiceReady: true });
  assert.ok(!JSON.stringify(paid).includes(PAID));
  assert.deepEqual([await own.decide(), await own.voice()], [null, null], "填了 Key 还没打开");
  assert.equal((await set({ decide: true })).error.code, "bailian/space");
  assert.equal((await set({ space: "https://" })).error?.code, "bailian/space");
  await set({ space: "https://ws-1.cn-beijing.maas.aliyuncs.com/x", decide: true, voice: true });
  assert.deepEqual([await own.decide(), await own.voice()], [{ key: PAID, base: "https://ws-1.cn-beijing.maas.aliyuncs.com/compatible-mode/v1" }, PAID]);
  const plan = (await set({ key: PLAN })).value.bailian;
  assert.deepEqual([plan.plan, plan.decide, plan.voice, plan.voiceReady], [true, true, false, false], "套餐没有实时语音，开着的也关上");
  assert.equal((await own.decide()).base, "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1");
  assert.equal((await set({ voice: true })).error.code, "bailian/plan");
  assert.equal((await set({ key: null })).value.bailian.decide, false);
  assert.deepEqual([await own.decide(), state.keys], [null, {}]);
});

test("页面里问 AI：用用户自己的模型，不带工具、不进会话；带图时换成能看图的；没有模型就直说", async () => {
  const calls = [];
  const llm = { prepareCall: async (input, _signal, controls) => ({ config: controls({ provider: input.provider, model: input.model }), stream: async function* (request) { calls.push({ route: `${input.provider}:${input.model}`, request }); yield { type: "text-delta", text: "好" }; yield { type: "text-delta", text: "的" }; yield { type: "finish", reason: { kind: "stop" } }; } }) };
  const saved = [];
  const attachments = { saveImages: async (list) => { saved.push(...list); return list.map((one, i) => ({ attachmentId: `a${i}` })); } };
  const roles = { small: async () => ({ provider: "own", model: "small" }), sight: async () => ({ provider: "own", model: "eyes" }) };
  const make = (more = {}) => createAsk({ llm: () => llm, attachments: () => attachments, roles, current: () => ({ provider: "own", model: "main" }), ...more });
  assert.equal(await make()({ text: "起个标题", system: "短一点" }), "好的");
  await make()({ text: "归个类", light: true });
  await make()({ text: "图里是什么", images: [{ data: Buffer.from("abc").toString("base64"), mediaType: "image/png" }] });
  assert.deepEqual(calls.map((one) => one.route), ["own:main", "own:small", "own:eyes"]);
  for (const { request } of calls) assert.deepEqual([request.tools, request.sessionId, request.toolHistory], [[], undefined, undefined]);
  assert.equal(calls[0].request.system, "短一点");
  assert.equal(Buffer.from(saved[0].data).toString(), "abc");
  assert.deepEqual(calls[2].request.messages[0].content[1], { type: "image", attachment: { attachmentId: "a0" } });
  await assert.rejects(make({ llm: () => undefined })({ text: "x" }), { code: "no-model" });
  await assert.rejects(make({ current: () => null, roles: { small: async () => null, sight: async () => null } })({ text: "x" }), { code: "no-model" });
});

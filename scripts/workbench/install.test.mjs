// 第 5 步：安装卡（lib/install.js）、workbench_install 工具（lib/tool.js）、给 Bot 打开（lib/bot.js enableForBot）、接口。
// 跑：node --test scripts/workbench/install.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import { createInstallDesk } from "../../internal/app/plugins/dsh-qiao-workbench/lib/install.js";
import { createInstallTool } from "../../internal/app/plugins/dsh-qiao-workbench/lib/tool.js";
import { enableForBot } from "../../internal/app/plugins/dsh-qiao-workbench/lib/bot.js";
import { createRoutes, PREFIX } from "../../internal/app/plugins/dsh-qiao-workbench/lib/routes.js";

const tick = () => new Promise((r) => setTimeout(r, 5));
const catalogOf = (extra = {}) => () => [
  { id: "video", label: "剪辑", pitch: "一起剪片子", installed: null, loaded: null, needsNewerQiao: false, size: 70_000, download: { required: 46e6, background: 61e6 }, ...extra },
  { id: "cad", label: "CAD", pitch: "画图纸", installed: null, loaded: null, needsNewerQiao: true, size: 1, download: null },
];

test("安装卡：用户点「安装」→ 装、给 Bot 打开，工具接着走；点「不用」、一直不点都告诉模型", async () => {
  const done = [];
  let timeoutFn = null;
  const desk = createInstallDesk({
    install: async (id) => done.push(`install ${id}`),
    enable: async (botId, id) => done.push(`enable ${botId} ${id}`),
    describe: (id) => ({ label: id === "video" ? "剪辑" : id, size: 107e6 }),
    setTimer: (fn, ms) => (ms > 60_000 ? (timeoutFn = fn) : null, { unref() {} }),
  });
  const asked = desk.ask({ sessionId: "s1", botId: "b1", id: "video", why: "剪三段素材" });
  await tick();
  const [card] = desk.pending("s1");
  assert.deepEqual({ ...card, ticket: "x" }, { ticket: "x", bot: true, id: "video", label: "剪辑", size: 107e6, pitch: null, why: "剪三段素材", state: "asking", error: null });
  assert.deepEqual(desk.pending("s2"), [], "别的会话看不到");
  assert.deepEqual(await desk.decide(card.ticket, true), { state: "installed" });
  assert.deepEqual(await asked, { decision: "installed" });
  assert.deepEqual(done, ["install video", "enable b1 video"]);
  assert.equal(await desk.decide(card.ticket, true), null, "处理过的不再处理");

  const no = desk.ask({ sessionId: "s1", id: "video" });
  await desk.decide(desk.pending("s1").find((c) => c.state === "asking").ticket, false);
  assert.equal((await no).decision, "declined");

  const late = desk.ask({ sessionId: "s1", id: "video" });
  timeoutFn();
  assert.equal((await late).decision, "timeout");
});

test("安装卡：装失败了卡还在、显示原因，可以再点一次", async () => {
  let fail = true;
  const desk = createInstallDesk({ install: async () => { if (fail) throw new Error("下载工作台失败（HTTP 502）"); }, enable: async () => {}, describe: () => ({ label: "剪辑" }) });
  const asked = desk.ask({ sessionId: "s", id: "video" });
  const { ticket } = desk.pending("s")[0];
  assert.deepEqual(await desk.decide(ticket, true), { state: "failed", error: "下载工作台失败（HTTP 502）" });
  assert.equal(desk.pending("s")[0].error, "下载工作台失败（HTTP 502）");
  fail = false;
  await desk.decide(ticket, true);
  assert.equal((await asked).decision, "installed");
});

test("workbench_install：不给 id 列出来；已能用的直接说用 workbench_open；要更新 Qiao 的报错；Bot 已装没打开的也出卡", async () => {
  const asks = [];
  const desk = { ask: async (a) => (asks.push(a), { decision: "installed" }) };
  const registry = { packs: new Map([["video", {}]]) };
  const bot = { botIdOf: (s) => (s === "bot-session" ? "b1" : null), kindsOf: () => [] };
  const tool = createInstallTool({ catalog: catalogOf({ installed: "1.0.0", loaded: "1.0.0" }), registry, desk, bot });
  const list = await tool.execute({}, { agent: { session: { id: "bot-session" } } });
  assert.match(list.text, /video（剪辑）：一起剪片子 · 已装，这个 Bot 还没打开/);
  assert.match(list.text, /cad（CAD）.*要更新 Qiao/);
  // Agent 会话：装了就能用
  assert.match((await tool.execute({ id: "video" }, { agent: { session: { id: "agent" } } })).text, /已经可以用了：用 workbench_open/);
  // Bot 会话：装了但没打开 → 出卡
  const out = await tool.execute({ id: "video", why: "剪片子" }, { agent: { session: { id: "bot-session" } } });
  assert.match(out.text, /用户装好了「剪辑」/);
  assert.deepEqual(asks.map((a) => [a.botId, a.id, a.why]), [["b1", "video", "剪片子"]]);
  await assert.rejects(tool.execute({ id: "cad" }, {}), /更新 Qiao/);
  await assert.rejects(tool.execute({ id: "nope" }, {}), /没有「nope」/);
  const declined = createInstallTool({ catalog: catalogOf(), registry: { packs: new Map() }, desk: { ask: async () => ({ decision: "declined" }) } });
  assert.match((await declined.execute({ id: "video" }, {})).text, /用户没要装「剪辑」.*别再问/);
});

test("给 Bot 打开：合进原来的设置、记进 suggested；qiao-bot 太旧时说清楚", async () => {
  const saved = [];
  const rt = { pluginSettingsOf: () => ({ kinds: ["cad"], suggested: ["cad"], other: 1 }), setPluginSettings: async (...a) => saved.push(a) };
  await enableForBot("b1", "video", rt);
  assert.deepEqual(saved, [["b1", "qiao-workbench", { kinds: ["cad", "video"], suggested: ["cad", "video"], other: 1 }]]);
  await enableForBot("b1", "cad", rt);
  assert.equal(saved.length, 1, "已经开了不再写");
  await assert.rejects(enableForBot("b1", "video", { pluginSettingsOf: () => ({}) }), /手动打开/);
});

test("接口：按会话取待确认的卡、点了回结果；调试接口只在开发版给", async () => {
  const desk = createInstallDesk({ install: async () => {}, enable: async () => {}, describe: () => ({ label: "剪辑" }) });
  const call = (handler, method, path, body) => new Promise((resolve) => {
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
    const req = { method, url: `${PREFIX}/${path}`, headers: body === undefined ? {} : { "content-type": "application/json" }, async *[Symbol.asyncIterator]() { yield* chunks; } };
    handler(req, { statusCode: 200, writeHead(s) { this.statusCode = s; }, end(t) { resolve({ status: this.statusCode, body: t ? JSON.parse(t) : null }); } });
  });
  const registry = { packs: new Map(), kinds: new Map(), broken: [] };
  const handler = createRoutes({ reject: () => undefined, registry, cwdOf: async () => null, desk });
  const asked = desk.ask({ sessionId: "s1", id: "video" });
  const { tickets } = (await call(handler, "GET", "install/pending?session=s1")).body;
  assert.equal(tickets.length, 1);
  assert.deepEqual((await call(handler, "POST", "install/decide", { ticket: tickets[0].ticket, yes: true })).body, { state: "installed" });
  assert.equal((await asked).decision, "installed");
  assert.equal((await call(handler, "POST", "install/decide", { ticket: tickets[0].ticket, yes: true })).status, 404);
  assert.equal((await call(handler, "POST", "debug/prune", {})).status, 404, "没给 debug：没有这个接口");
  const dev = createRoutes({ reject: () => undefined, registry, cwdOf: async () => null, desk, debug: { prune: () => ["openfilm/0.5.5-1"], verify: () => ({ ok: [], broken: [], user: [] }) } });
  assert.deepEqual((await call(dev, "POST", "debug/prune", {})).body, { removed: ["openfilm/0.5.5-1"] });
});

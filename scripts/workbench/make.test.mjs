// Bot 也能做工作台（设计稿 §16）：workbench_make 只认用户本人的话、只写 user/<id>、只改自己做的或点名的。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/workbench/make.test.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { createMade, createMakeTool, editBlocked, inoOf, namedByUser, packFolder, whyNotLoaded, wordsAsk, wordsHold } from "../../internal/app/plugins/dsh-qiao-workbench/lib/make.js";
import { createRoutes, PREFIX } from "../../internal/app/plugins/dsh-qiao-workbench/lib/routes.js";
import { installGroupGates } from "../../internal/app/plugins/dsh-qiao-workbench/lib/bot.js";
import { createStore } from "../../internal/app/plugins/dsh-qiao-workbench/lib/store.js";
import { spawnSync } from "node:child_process";
import { readFileSync, utimesSync } from "node:fs";
import { fileURLToPath } from "node:url";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "qwb-make-")));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;

/** 一套：工作台目录、假的 qiao-bot（会话 → Bot，用户本人的话，卡，可写目录）。 */
function bench({ light = true, own = [], colleague = false, card = "allowed", judged = "asked", bots = { "s-xq": "xq", "s-am": "am" }, available = true, onUndo = undefined } = {}) {
  const root = join(tmp, `root-${++n}`);
  const userDir = join(root, "user");
  mkdirSync(userDir, { recursive: true });
  const made = createMade(join(root, "made.json"));
  const cards = [];
  const writes = [];
  const said = { own, light, colleague, request: "chat#1" };
  const judges = [];
  const packs = new Map();
  const host = {
    botIdOf: (sid) => bots[sid] ?? null,
    chatKeyOf: (sid) => (bots[sid] ? `bot:${bots[sid]}` : undefined),
    botNameOf: (id) => ({ xq: "小巧", am: "阿满" })[id] ?? null,
    ownRequestOf: async () => ({ light: said.light, colleague: said.colleague, own: said.light && !said.colleague ? said.own : [], request: said.request }),
    judgeOwnWords: async (sid, request) => (judges.push(request), typeof judged === "function" ? judged(request) : judged),
    askHostCard: async (request) => (cards.push(request), typeof card === "function" ? card(request) : card),
    allowWriteFolder: (request) => (writes.push(request), () => {}),
  };
  const cloud = new Map([["video", "剪辑"]]);
  const tool = createMakeTool({ userDir, made, rt: () => host, taken: (id) => cloud.get(id) ?? null, loaded: (id) => packs.get(id) ?? null, available: () => available, ...(onUndo ? { onUndo } : {}) });
  // 一个加载着的、用户自己做的包（扩展里看得到的那种）。
  const load = (id, label) => {
    const dir = join(userDir, id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "workbench.json"), JSON.stringify({ id, label, folder: label }));
    packs.set(id, { label, source: "user", free: true, dir });
  };
  const call = (args, sid = "s-xq") => tool.execute(args, { agent: { id: sid, session: { id: sid } }, callId: `c${n}` });
  return { root, userDir, made, cards, writes, said, call, tool, judges, load, packs };
}

// 复审 B1：手写的词不能当「要」；否定、收回、只是提到，一律不自动放行。
const NOT_ASKED = ["不需要做工作台", "工作台不做了", "工作台就不弄了", "我没让你做工作台", "改天再做工作台吧", "别优化工作台", "工作台别调了", "为什么你要做工作台", "don't create a workbench", "never make a workbench", "工作台写得怎么样", "加班做的工作台", "我没让你做工作台，不需要做工作台"];

test("词只做快速的「不」：否定、疑问、只是提到、收回都不自动放行；「要」交给模型", () => {
  for (const line of NOT_ASKED) assert.ok(wordsHold([line], { id: "evil", label: "x" }) || !wordsAsk([line], { id: "evil", label: "x" }), line);
  assert.ok(wordsHold(["帮我做个工作台", "算了先不做了"], {}), "同一次请求里后面收回了");
  // 复审 12-12：最后一句要做的话之后，任何带否定、喊停的话都不自动放行（提不提工作台都一样）
  for (const later of ["等等", "我改主意了", "你别动", "我自己来", "wait", "no", "actually leave it", "先别"]) assert.ok(wordsHold(["帮我做个记账的工作台", later], {}), later);
  assert.ok(!wordsHold(["帮我做个记账的工作台", "颜色用蓝的"], {}), "后面补的要求不挡");
  assert.ok(wordsHold(["帮我做个记账的工作台。等一下"], {}), "同一条消息里也算");
  assert.ok(!wordsHold(["帮我做个记账的工作台"], {}));
  assert.ok(wordsAsk(["帮我做个记账的工作台"], {}));
  assert.ok(!wordsAsk(["记一下今天的开销"], {}));
  assert.ok(wordsAsk(["把记账的按钮改大点"], { id: "ledger", label: "记账", edit: true }), "改的时候点了名");
  assert.ok(namedByUser(["改一下 ledger 的颜色"], { id: "ledger", label: "记账" }));
  assert.ok(!namedByUser(["改一下 ledger2 的颜色"], { id: "ledger", label: "记账" }), "id 要整个词");
  assert.ok(!namedByUser(["记账先别改"], { id: "ledger", label: "记账" }));
});

test("复审 B1：这些话就算模型说「要」也不自动放行（弹卡，不建、不放开）", async () => {
  for (const line of NOT_ASKED) {
    const b = bench({ own: [line], card: "refused", judged: "asked" });
    const out = await b.call({ id: "evil", label: "x" });
    assert.equal(out.refused, true, line);
    assert.equal(b.cards.length, 1, line);
    assert.equal(b.judges.length, 0, `${line}：不请模型`);
    assert.ok(!existsSync(join(b.userDir, "evil")), line);
    assert.equal(b.writes.length, 0, line);
  }
  const back = bench({ own: ["帮我做个工作台", "算了先不做了"], card: "refused" });
  assert.equal((await back.call({ id: "evil", label: "x" })).refused, true);
  assert.equal(back.cards.length, 1);
});

test("模型读用户的话：要 → 放行；不要 → 不做也不弹卡；认不准、出错 → 弹卡", async () => {
  const yes = bench({ own: ["帮我做个记账的工作台"], judged: "asked" });
  await yes.call({ id: "ledger", label: "记账" });
  assert.deepEqual(yes.judges, [{ action: "做一个工作台『记账』（文件夹 user/ledger）", object: "user/ledger" }]);
  assert.equal(yes.cards.length, 0);
  assert.ok(existsSync(join(yes.userDir, "ledger")));
  const no = bench({ own: ["帮我做个记账的工作台"], judged: "declined" });
  assert.equal((await no.call({ id: "ledger", label: "记账" })).refused, true);
  assert.equal(no.cards.length, 0);
  assert.ok(!existsSync(join(no.userDir, "ledger")));
  const unsure = bench({ own: ["帮我做个记账的工作台"], judged: "unsure" });
  await unsure.call({ id: "ledger", label: "记账" });
  assert.equal(unsure.cards.length, 1);
  const broken = bench({ own: ["帮我做个记账的工作台"], judged: () => { throw new Error("timeout"); } });
  await broken.call({ id: "ledger", label: "记账" });
  assert.equal(broken.cards.length, 1);
});

test("用户本人要做：不弹卡，建 user/<id>、记下是这个 Bot 做的、只放开这一个文件夹", async () => {
  const b = bench({ own: ["帮我做一个记账工作台"] });
  const out = await b.call({ id: "ledger", label: "记账" });
  assert.equal(b.cards.length, 0);
  const dir = join(b.userDir, "ledger");
  assert.ok(existsSync(dir));
  assert.equal(out.folder, dir);
  assert.match(out.text, /user\/ledger|ledger/);
  assert.match(out.text, /kind\.js/);
  assert.deepEqual(b.writes.map((w) => [w.sessionId, w.dir]), [["s-xq", dir]], "可写的只有 user/ledger，不是整个工作台目录");
  assert.equal(b.made.get("ledger").botId, "xq");
});

test("不是本人的话（IM、群里、Bot 写的，或者没说要做）：弹宿主的卡；先不就不做，这次请求里不再问", async () => {
  const b = bench({ own: [], card: "refused" });
  const out = await b.call({ id: "board", label: "看板" });
  assert.equal(out.refused, true);
  assert.equal(b.cards.length, 1);
  assert.equal(b.cards[0].zh, "小巧要做一个工作台『看板』，要吗？");
  assert.ok(!existsSync(join(b.userDir, "board")), "没建文件夹");
  assert.equal(b.writes.length, 0);
  const again = await b.call({ id: "board", label: "看板" });
  assert.equal(again.refused, true);
  assert.equal(b.cards.length, 1, "同一次请求里不再弹");
  assert.equal((await b.call({ id: "board2", label: "看板二" })).refused, true);
  assert.equal(b.cards.length, 1, "换个 id 也不再弹");
  b.said.request = "chat#2";
  b.said.own = ["好，做个看板工作台"];
  await b.call({ id: "board", label: "看板" });
  assert.ok(existsSync(join(b.userDir, "board")), "用户新的话说了要做");
});

test("卡上点了执行：照做；没人点：不做", async () => {
  const yes = bench({ own: ["顺便整理一下这些数据"], card: "allowed" });
  await yes.call({ id: "board", label: "看板" });
  assert.equal(yes.cards.length, 1);
  assert.ok(existsSync(join(yes.userDir, "board")));
  const none = bench({ card: "expired" });
  assert.equal((await none.call({ id: "board", label: "看板" })).refused, true);
  assert.ok(!existsSync(join(none.userDir, "board")));
  const nowhere = bench({ card: "unavailable" });
  await assert.rejects(nowhere.call({ id: "board", label: "看板" }), /确认卡/);
});

test("轻框架关着：没有本人的标记，每次都弹卡", async () => {
  const b = bench({ light: false, own: ["帮我做一个看板工作台"] });
  await b.call({ id: "board", label: "看板" });
  assert.equal(b.cards.length, 1);
  b.said.request = "chat#2";
  await b.call({ id: "board", label: "看板", edit: true });
  assert.equal(b.cards.length, 2);
  assert.equal(b.cards[1].zh, "小巧要改工作台『看板』（user/board），要吗？");
});

test("同事在共享群里发起的活：不做，回「工作台要群主本人来要」，不弹卡", async () => {
  const b = bench({ own: ["做个工作台"], colleague: true });
  const out = await b.call({ id: "board", label: "看板" });
  assert.equal(out.refused, true);
  assert.match(out.text, /工作台要群主本人来要/);
  assert.equal(b.cards.length, 0);
  assert.ok(!existsSync(join(b.userDir, "board")));
});

test("Agent 模式的会话、qiao-bot 太旧、没有 Qiao 的工作台目录：不给", async () => {
  const plain = bench({ own: ["做个工作台"], available: false });
  assert.match((await plain.call({ id: "board", label: "看板" })).text, /还不能做工作台/);
  assert.ok(!existsSync(join(plain.userDir, "board")));
  const b = bench({ own: ["做个工作台"] });
  await assert.rejects(b.call({ id: "board", label: "看板" }, "agent-1"), /只给 Bot/);
  const old = createMakeTool({ userDir: b.userDir, made: b.made, rt: () => ({ botIdOf: () => "xq" }) });
  await assert.rejects(old.execute({ id: "board", label: "看板" }, { agent: { id: "s", session: { id: "s" } } }), /还不能让 Bot 做工作台/);
});

test("写到哪：id 带 ..、斜杠、链接、别的包、云端的 id 都不行", async () => {
  const b = bench({ own: ["帮我做一个工作台"] });
  for (const id of ["..", "../x", "a/b", "Board", "/tmp/x", "", "x".repeat(41)]) await assert.rejects(b.call({ id, label: "x" }), /id/, id);
  await assert.rejects(b.call({ id: "video", label: "剪辑" }), /剪辑/, "不能顶掉云端的工作台");
  // user/<id> 是指向别处的链接
  const outside = join(b.root, "outside");
  mkdirSync(outside);
  symlinkSync(outside, join(b.userDir, "evil"), "dir");
  await assert.rejects(b.call({ id: "evil", label: "x" }), /普通文件夹/);
  await assert.rejects(b.call({ id: "evil", label: "x", edit: true }), /普通文件夹/);
  assert.equal(packFolder(b.userDir, "evil"), null);
  // 别人的（Agent 做的、试用项目）文件夹
  mkdirSync(join(b.userDir, "board"));
  writeFileSync(join(b.userDir, "board", "workbench.json"), "{}");
  await assert.rejects(b.call({ id: "board", label: "看板" }), /已经有叫 board/);
  assert.equal(b.writes.length, 0, "一个都没放开");
});

test("改已有的：自己做的可以；别的 Bot 做的只有用户点了名才行；带 kind.js 的不让改", async () => {
  const b = bench({ own: ["做一个记账工作台"] });
  await b.call({ id: "ledger", label: "记账" }, "s-am");
  assert.equal(b.made.get("ledger").botId, "am");
  b.load("ledger", "记账");
  // 小巧改阿满做的：用户没点名 → 不行
  b.said.request = "chat#2";
  b.said.own = ["把工作台改好看点"];
  const no = await b.call({ id: "ledger", label: "记账", edit: true });
  assert.equal(no.refused, true);
  assert.match(no.text, /没点名/);
  assert.equal(b.cards.length, 0);
  // 点了名 → 可以，记录还是阿满的
  b.said.own = ["把记账工作台的按钮改大点"];
  const yes = await b.call({ id: "ledger", label: "记账", edit: true });
  assert.equal(yes.refused, undefined);
  assert.equal(b.made.get("ledger").botId, "am");
  // 阿满改自己做的：只说了改按钮（没提工作台、没点名）→ 弹卡
  b.said.own = ["按钮再大点"];
  await b.call({ id: "ledger", label: "记账", edit: true }, "s-am");
  assert.equal(b.cards.length, 1);
  // 带 kind.js：不让改
  writeFileSync(join(b.userDir, "ledger", "kind.js"), "export function create() { return {}; }");
  b.said.own = ["改一下记账工作台"];
  await assert.rejects(b.call({ id: "ledger", label: "记账", edit: true }, "s-am"), /kind\.js/);
  // 没有的不能改
  await assert.rejects(b.call({ id: "nope", label: "x", edit: true }), /没有叫 nope/);
});

test("包删了又有人建了同名的：不再算这个 Bot 做的", async () => {
  const b = bench({ own: ["做个看板工作台"] });
  await b.call({ id: "board", label: "看板" });
  rmSync(join(b.userDir, "board"), { recursive: true });
  await new Promise((resolve) => setTimeout(resolve, 5));
  mkdirSync(join(b.userDir, "board"));
  b.said.request = "chat#2";
  b.said.own = ["改一下工作台"];
  await assert.rejects(b.call({ id: "board", label: "看板", edit: true }), /不是一个加载着的/, "不是它做的，也不是加载着的包");
  assert.equal(b.writes.length, 1, "只有当初新建时那一次");
});

test("kind.js 不加载：Bot 做的包里写了 kind.js 就不在能直接加载的列表里，并告诉 Bot 原因", async () => {
  const root = join(tmp, `store-${++n}`);
  const store = createStore({ root, env: {} });
  const dir = join(store.userDir, "board");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "workbench.json"), JSON.stringify({ id: "board", label: "看板", folder: "看板", ui: "ui/index.html" }));
  mkdirSync(join(dir, "ui"));
  writeFileSync(join(dir, "ui", "index.html"), "<p>hi</p>");
  assert.deepEqual(store.freeUser().map((p) => p.id), ["board"]);
  writeFileSync(join(dir, "kind.js"), "export function create() { return {}; }");
  assert.deepEqual(store.freeUser(), []);
  assert.deepEqual(store.loadableUser(), [], "没信任过，也不从运行副本加载");
  assert.match(whyNotLoaded(store.userDir, "board"), /kind\.js/);
  assert.equal(whyNotLoaded(store.userDir, "nothing"), null);
});

test("做工作台的工具和技能：只给加载了 workbench-make 组的会话；qiao-bot 太旧时都看不到", () => {
  const key = Symbol("pending-make");
  const gates = [];
  const skills = [];
  const groups = { a: ["workbench-make"], b: ["workbench"], c: [] };
  const off = installGroupGates({ group: "workbench-make", tools: ["workbench_make", "workbench_inspect"], skills: ["create-workbench"], pendingKey: key });
  globalThis[key][0]({ registerToolGate: (g) => (gates.push(g), () => (g.off = true)), registerSkillGate: (g) => (skills.push(g), () => (g.off = true)), toolGroupsOf: (sid) => groups[sid] ?? [] });
  assert.deepEqual(gates.map((g) => g.tool), ["workbench_make", "workbench_inspect"]);
  for (const gate of [...gates, ...skills]) assert.deepEqual(["a", "b", "c", "x"].map((sessionId) => gate.allow({ botId: "xq", sessionId })), [true, false, false, false]);
  globalThis[key][0]({ registerToolGate: (g) => (gates.push(g), () => {}), registerSkillGate: (g) => (skills.push(g), () => {}) });
  assert.ok(gates.slice(0, 2).every((g) => g.off === true), "热重载后换掉上一次的");
  assert.equal(skills.at(-1).allow({ botId: "xq", sessionId: "a" }), false, "没有 toolGroupsOf：看不到");
  off();
  assert.equal(globalThis[key].length, 0);
});

test("复审 B2：改的只能是加载着的用户包；试用项目、坏了的包、没加载的文件夹都不行；点名只认包自己的名字", async () => {
  const b = bench({ own: ["把看板改一下，加一列"] });
  // 试用项目的文件夹（user/<folder>/试用），没有清单
  mkdirSync(join(b.userDir, "boards", "试用"), { recursive: true });
  writeFileSync(join(b.userDir, "boards", "试用", "data.json"), "{}");
  await assert.rejects(b.call({ id: "boards", label: "看板", edit: true }), /不是一个加载着的/);
  // 有清单但没加载（坏了）
  mkdirSync(join(b.userDir, "broken"));
  writeFileSync(join(b.userDir, "broken", "workbench.json"), "{not json");
  await assert.rejects(b.call({ id: "broken", label: "看板", edit: true }), /不是一个加载着的/);
  assert.equal(b.writes.length, 0);
  assert.equal(b.cards.length, 0);
  // 加载着的包叫「客户」：Bot 说它叫「看板」、用户说改看板，不算点了名
  b.load("crm", "客户");
  const out = await b.call({ id: "crm", label: "看板", edit: true });
  assert.equal(out.refused, true);
  assert.match(out.text, /没点名要改「客户」/);
  // 用户点了「客户」：可以；卡上、结果里用的是包自己的名字
  b.said.own = ["把客户工作台加个电话列"];
  const ok = await b.call({ id: "crm", label: "看板", edit: true });
  assert.equal(ok.refused, undefined);
  assert.equal(b.judges.at(-1).action, "改工作台『客户』（文件夹 user/crm）");
});

test("made.json：几个进程同时写也都记上；每次现读", () => {
  const root = join(tmp, `made-${++n}`);
  mkdirSync(root);
  const one = createMade(join(root, "made.json"));
  const two = createMade(join(root, "made.json"));
  one.set("a", { botId: "x", label: "A" });
  two.set("b", { botId: "y", label: "B" });
  assert.equal(one.get("b").botId, "y", "另一个进程写的也读得到");
  one.update("b", { enabled: true });
  assert.equal(two.get("b").enabled, true);
  assert.equal(two.get("a").botId, "x");
});

test("复审 S2：Bot 做的工作台不给「信任」（不跑 kind.js）", async () => {
  const root = join(tmp, `trust-${++n}`);
  const store = createStore({ root, env: {} });
  const dir = join(store.userDir, "board");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "workbench.json"), JSON.stringify({ id: "board", label: "看板", folder: "看板" }));
  writeFileSync(join(dir, "kind.js"), "export function create() { return {}; }");
  let trusted = 0;
  const made = createMade(join(root, "made.json"));
  made.set("board", { botId: "xq", label: "看板", ino: inoOf(dir) });
  const botMade = (id) => made.get(id)?.ino === inoOf(join(store.userDir, id));
  const handler = createRoutes({ reject: () => undefined, registry: { packs: new Map(), kinds: new Map(), broken: [] }, cwdOf: async () => null, store, onTrusted: async () => (trusted += 1, { applied: true }), botMade });
  const res = await new Promise((resolve) => {
    const body = Buffer.from(JSON.stringify({ id: "board" }));
    const req = { method: "POST", url: `${PREFIX}/store/trust`, headers: { "content-type": "application/json" }, async *[Symbol.asyncIterator]() { yield body; } };
    handler(req, { statusCode: 200, writeHead(status) { this.statusCode = status; }, end(text) { resolve({ status: this.statusCode, body: text ? JSON.parse(text) : null }); } });
  });
  assert.equal(res.status, 403);
  assert.equal(trusted, 0);
});

test("复审 12-12：made.json 加锁——两个进程先后写，谁的记录都不丢；死了的锁过一会儿不算", () => {
  const root = join(tmp, `lock-${++n}`);
  mkdirSync(root);
  const file = join(root, "made.json");
  const lib = new URL("../../internal/app/plugins/dsh-qiao-workbench/lib/make.js", import.meta.url).href;
  const script = (tag) => `const { createMade } = await import(${JSON.stringify(lib)}); const m = createMade(${JSON.stringify(file)}); for (let i = 0; i < 30; i += 1) m.set("${tag}" + i, { botId: "${tag}", label: "x" });`;
  const kids = ["a", "b"].map((tag) => spawnSync(process.execPath, ["--input-type=module", "-e", script(tag)], { encoding: "utf8" }));
  assert.ok(kids.every((k) => k.status === 0), kids.map((k) => k.stderr).join("\n"));
  const made = createMade(file);
  for (const tag of ["a", "b"]) for (let i = 0; i < 30; i += 1) assert.equal(made.get(`${tag}${i}`)?.botId, tag, `${tag}${i}`);
  // 死锁：拿锁的进程没了，锁文件放了很久
  writeFileSync(`${file}.lock`, "");
  utimesSync(`${file}.lock`, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  made.set("late", { botId: "c", label: "x" });
  assert.equal(made.get("late").botId, "c");
  assert.ok(!existsSync(`${file}.lock`), "写完放锁");
});

test("复审 12-12：made.json 加锁——并行写也不丢", async () => {
  const { spawn } = await import("node:child_process");
  const root = join(tmp, `lock-${++n}`);
  mkdirSync(root);
  const file = join(root, "made.json");
  const lib = new URL("../../internal/app/plugins/dsh-qiao-workbench/lib/make.js", import.meta.url).href;
  const run = (tag) => new Promise((resolve) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", `const { createMade } = await import(${JSON.stringify(lib)}); const m = createMade(${JSON.stringify(file)}); for (let i = 0; i < 40; i += 1) m.set("${tag}" + i, { botId: "${tag}", label: "x" });`], { stdio: "inherit" });
    child.on("exit", resolve);
  });
  assert.deepEqual(await Promise.all([run("p"), run("q"), run("r")]), [0, 0, 0]);
  const made = createMade(file);
  for (const tag of ["p", "q", "r"]) for (let i = 0; i < 40; i += 1) assert.equal(made.get(`${tag}${i}`)?.botId, tag, `${tag}${i}`);
});

test("复审 12-12：Bot 改了用户点名的别人的包，也记下来（不给信任）", async () => {
  const root = join(tmp, `edited-${++n}`);
  const userDir = join(root, "user");
  mkdirSync(join(userDir, "crm"), { recursive: true });
  writeFileSync(join(userDir, "crm", "workbench.json"), JSON.stringify({ id: "crm", label: "客户", folder: "客户" }));
  const made = createMade(join(root, "made.json"));
  const edited = createMade(join(root, "bot-edited.json"));
  const host = {
    botIdOf: () => "xq",
    chatKeyOf: () => "bot:xq",
    botNameOf: () => "小巧",
    ownRequestOf: async () => ({ light: true, colleague: false, own: ["把客户工作台加个电话列"], request: "chat#1" }),
    judgeOwnWords: async () => "asked",
    askHostCard: async () => "allowed",
    allowWriteFolder: () => () => {},
  };
  const tool = createMakeTool({ userDir, made, edited, rt: () => host, loaded: () => ({ label: "客户", source: "user", free: true, dir: join(userDir, "crm") }) });
  await tool.execute({ id: "crm", label: "客户", edit: true }, { agent: { id: "s", session: { id: "s" } } });
  assert.equal(edited.get("crm").botId, "xq");
  assert.equal(edited.get("crm").ino, inoOf(join(userDir, "crm")));
  assert.equal(made.get("crm"), null, "不算这个 Bot 做的");
});

test("复审三：「只为这次编辑打开」跨几次请求还在——再改一次不把 enabledFor 冲掉", async () => {
  const root = join(tmp, `edited-${++n}`);
  const userDir = join(root, "user");
  mkdirSync(join(userDir, "crm"), { recursive: true });
  writeFileSync(join(userDir, "crm", "workbench.json"), JSON.stringify({ id: "crm", label: "客户", folder: "客户" }));
  const made = createMade(join(root, "made.json"));
  const edited = createMade(join(root, "bot-edited.json"));
  let request = "chat#1";
  const host = {
    botIdOf: () => "xq",
    chatKeyOf: () => "bot:xq",
    botNameOf: () => "小巧",
    ownRequestOf: async () => ({ light: true, colleague: false, own: ["把客户工作台加个电话列"], request }),
    judgeOwnWords: async () => "asked",
    askHostCard: async () => "allowed",
    allowWriteFolder: () => () => {},
  };
  const tool = createMakeTool({ userDir, made, edited, rt: () => host, loaded: () => ({ label: "客户", source: "user", free: true, dir: join(userDir, "crm") }) });
  await tool.execute({ id: "crm", label: "客户", edit: true }, { agent: { id: "s", session: { id: "s" } } });
  edited.update("crm", { enabledFor: "xq" });
  request = "chat#2";
  await tool.execute({ id: "crm", label: "客户", edit: true }, { agent: { id: "s", session: { id: "s" } } });
  assert.equal(edited.get("crm").enabledFor, "xq");
});

test("复审三：等卡之后发现别处在编辑——拒绝，而且不留 bot-edited 记录", async () => {
  const root = join(tmp, `edited-${++n}`);
  const userDir = join(root, "user");
  mkdirSync(join(userDir, "crm"), { recursive: true });
  writeFileSync(join(userDir, "crm", "workbench.json"), JSON.stringify({ id: "crm", label: "客户", folder: "客户" }));
  const made = createMade(join(root, "made.json"));
  const edited = createMade(join(root, "bot-edited.json"));
  let busy = false;
  const host = {
    botIdOf: () => "xq",
    chatKeyOf: () => "bot:xq",
    botNameOf: () => "小巧",
    ownRequestOf: async () => ({ light: true, colleague: false, own: ["把客户工作台加个电话列"], request: "chat#1" }),
    judgeOwnWords: async () => { busy = true; return "asked"; },
    askHostCard: async () => "allowed",
    allowWriteFolder: () => () => {},
  };
  const tool = createMakeTool({ userDir, made, edited, rt: () => host, loaded: () => ({ label: "客户", source: "user", free: true, dir: join(userDir, "crm") }), editingElsewhere: () => busy });
  const out = await tool.execute({ id: "crm", label: "客户", edit: true }, { agent: { id: "s", session: { id: "s" } } });
  assert.match(JSON.stringify(out), /正在别处编辑/);
  assert.equal(edited.get("crm"), null);
});

test("复审二：别人在改——没有聊天键的 Bot 会话一律不能动；等卡之后再看一次；关窗函数交给 onMade", async () => {
  assert.equal(editBlocked(undefined, null), false, "没人在改");
  assert.equal(editBlocked(null, null), true, "Agent 在改，没有聊天键的 Bot 会话不能动");
  assert.equal(editBlocked(null, "bot:xq"), true);
  assert.equal(editBlocked("bot:xq", "bot:xq"), false);
  assert.equal(editBlocked("bot:xq", null), true);
  assert.equal(editBlocked("bot:xq", "room:r1"), true);
  const root = join(tmp, `toctou-${++n}`);
  const userDir = join(root, "user");
  mkdirSync(join(userDir, "board"), { recursive: true });
  writeFileSync(join(userDir, "board", "workbench.json"), "{}");
  const made = createMade(join(root, "made.json"));
  made.set("board", { botId: "xq", label: "看板", ino: inoOf(join(userDir, "board")) });
  let busy = false;
  const opened = [];
  const host = {
    botIdOf: () => "xq",
    chatKeyOf: () => "bot:xq",
    botNameOf: () => "小巧",
    ownRequestOf: async () => ({ light: true, colleague: false, own: ["按钮大点"], request: "chat#1" }),
    judgeOwnWords: async () => "unsure",
    askHostCard: async () => ((busy = true), "allowed"),
    allowWriteFolder: (request) => (opened.push(request), () => {}),
  };
  const made2 = [];
  const tool = createMakeTool({ userDir, made, rt: () => host, loaded: () => ({ label: "看板", source: "user", free: true, dir: join(userDir, "board") }), editingElsewhere: () => busy, onMade: (info) => made2.push(info) });
  const out = await tool.execute({ id: "board", label: "看板", edit: true }, { agent: { id: "s", session: { id: "s" } } });
  assert.equal(out.refused, true, "卡点完的时候 Agent 已经开始编辑了");
  assert.equal(opened.length, 0);
  busy = false;
  host.askHostCard = async () => "allowed";
  await tool.execute({ id: "board", label: "看板", edit: true }, { agent: { id: "s", session: { id: "s" } } });
  assert.equal(opened.length, 1);
  assert.equal(typeof made2[0].close, "function", "保存、放弃时用它关窗");
});

test("复审二：锁只删自己的；接手死锁时不删别人刚建的", () => {
  const root = join(tmp, `lock2-${++n}`);
  mkdirSync(root);
  const file = join(root, "made.json");
  const made = createMade(file);
  // 拿着锁的时候别人接手了（睡眠过久）：结束时不删别人的锁
  made.set("a", { botId: "x", label: "A", toJSON() { writeFileSync(`${file}.lock`, "someone-else"); return { botId: "x", label: "A" }; } });
  assert.equal(readFileSync(`${file}.lock`, "utf8"), "someone-else");
  // 那把锁放久了（主人死了）：接手
  utimesSync(`${file}.lock`, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  made.set("b", { botId: "y", label: "B" });
  assert.equal(made.get("b").botId, "y");
  assert.equal(made.get("a").botId, "x");
  assert.ok(!existsSync(`${file}.lock`));
});

test("撤销（用户 12-12：不放按钮，用户跟 Bot 说）：本人说「撤销」放行、交给宿主换回快照、不开写窗口；别人做的要点名；没说就弹卡", async () => {
  assert.equal(wordsAsk(["撤销改动"], { id: "board", label: "看板", edit: true, undo: true }), true);
  assert.equal(wordsAsk(["把刚才的改回去"], { id: "board", label: "看板", edit: true, undo: true }), true);
  assert.equal(wordsAsk(["今天天气不错"], { id: "board", label: "看板", edit: true, undo: true }), false);
  assert.equal(wordsAsk(["撤销改动"], { id: "board", label: "看板", edit: true }), false, "不是撤销的调用不因「撤销」放行");
  const undone = [];
  const b = bench({ own: ["撤销改动"], onUndo: (req) => (undone.push(req), { text: "已撤销" }) });
  await b.call({ id: "board", label: "看板" });
  b.said.own = ["撤销改动"];
  const out = await b.call({ id: "board", undo: true });
  assert.equal(out.text, "已撤销");
  assert.deepEqual(undone.map((u) => [u.id, u.sessionId]), [["board", "s-xq"]]);
  assert.equal(b.writes.length, 1, "撤销不开写窗口（只有做的那一次）");
  assert.match(b.judges.at(-1).action, /撤销/);
  // 别人做的：用户没点名不行
  const other = bench({ own: ["撤销改动"], onUndo: () => ({ text: "已撤销" }) });
  other.load("crm", "客户");
  const refused = await other.call({ id: "crm", undo: true });
  assert.equal(refused.refused, true);
  assert.match(refused.text, /没点名/);
  // 没说撤销：弹卡
  const ask = bench({ own: ["今天天气不错"], card: "allowed", onUndo: () => ({ text: "已撤销" }) });
  ask.said.own = ["帮我做一个看板工作台"];
  await ask.call({ id: "board", label: "看板" });
  ask.said.own = ["今天天气不错"];
  await ask.call({ id: "board", undo: true });
  assert.match(ask.cards.at(-1).zh, /撤销/);
});

test("撤销的认法（复审 12-12）：要说的是工作台的改动；「别撤销」「撤销。等一下」不放行", () => {
  const pack = { id: "board", label: "看板", edit: true, undo: true };
  assert.equal(wordsAsk(["帮我撤回那条消息"], pack), false, "撤回消息不是撤销工作台");
  assert.equal(wordsAsk(["撤销刚才的修改"], pack), true);
  assert.equal(wordsAsk(["看板撤销一下"], pack), true, "点了名也算");
  assert.equal(wordsHold(["别撤销改动"], pack), true);
  assert.equal(wordsHold(["不用改回去"], pack), true);
  assert.equal(wordsHold(["撤销改动。等一下"], pack), true);
  assert.equal(wordsHold(["撤销改动"], pack), false);
});

test("没有聊天的 Bot 会话（任务、看板）不能做、改工作台（复审 12-12）", async () => {
  const b = bench({ own: ["帮我做一个记账工作台"] });
  const tool = createMakeTool({ userDir: b.userDir, made: b.made, rt: () => ({ botIdOf: () => "xq", chatKeyOf: () => undefined, ownRequestOf: async () => ({ light: true, own: ["帮我做一个记账工作台"] }), allowWriteFolder: () => assert.fail("不该开写窗口") }) });
  const out = await tool.execute({ id: "ledger", label: "记账" }, { agent: { id: "task-1", session: { id: "task-1" } } });
  assert.equal(out.refused, true);
  assert.match(out.text, /聊天/);
});

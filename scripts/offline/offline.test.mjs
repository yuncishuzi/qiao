// 断网也能用的那些功能：起一个真的 dsh，只许连本机（模型是本机的假服务），不设任何云端地址和 Key。
// 每次从商业版同步新内容，都要先过这里。新增能离线用的功能，也在这里补一条。
//   vendor/dsh/node --test scripts/offline/offline.test.mjs
// Mac 上用 sandbox-exec 真的把外网断掉；别的系统上只检查没有云端配置、功能能用。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { DSH_PACKAGE, NM, PLUGINS, ROOT, RT, renderedPatch } from "../dsh-compat/runtime.mjs";
import { startGateway } from "../dsh-compat/stub-gateway.mjs";

const NODE = existsSync(join(RT, "node")) ? join(RT, "node") : process.execPath;
const work = mkdtempSync(join(tmpdir(), "qiao-offline-"));
const home = join(work, "dsh");
const user = join(work, "home");
const patch = join(work, "patch.yml");
const FENCE = '(version 1)(allow default)(deny network-outbound (remote ip))(allow network-outbound (remote ip "localhost:*"))';
const FACT = "我对花生过敏，点餐不要放花生";
let gateway, dsh;

async function boot() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DSH_|QIAO_|KB_)|_PROXY$/i.test(k)));
  const args = [join(NM, "@deepseek-ai", "dsh", "lib", "bin.js"), "--profile", "web", "--patch", patch, "--no-open", "--port", "0"];
  const fenced = process.platform === "darwin";
  const child = spawn(fenced ? "/usr/bin/sandbox-exec" : NODE, fenced ? ["-p", FENCE, NODE, ...args] : args, {
    cwd: work, env: { ...env, HOME: user, USERPROFILE: user, DSH_HOME: home, QIAO_ACCOUNT: '{"orgId":"local","accountId":"local"}', QIAO_VERSION: "0.0.0-offline", QIAO_DSH_PACKAGE: DSH_PACKAGE },
  });
  dsh = { child, log: "" };
  const first = await new Promise((ok, no) => {
    const timer = setTimeout(() => no(new Error(`60 秒没起来：\n${dsh.log.slice(-3000)}`)), 60_000);
    const on = (d) => { dsh.log += d; const m = /dsh web: (https?:\/\/\S+)/.exec(dsh.log); if (m) { clearTimeout(timer); ok(m[1]); } };
    child.stdout.on("data", on); child.stderr.on("data", on);
    child.on("exit", (code) => { clearTimeout(timer); no(new Error(`dsh 退出了（${code}）：\n${dsh.log.slice(-3000)}`)); });
  });
  const res = await fetch(first, { redirect: "manual" });
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const url = res.headers.get("location") ? new URL(res.headers.get("location"), first).href : first;
  const post = async (path, body) => {
    const r = await fetch(new URL(path, url), { method: "POST", headers: { "content-type": "application/json", origin: new URL(url).origin, cookie }, body: JSON.stringify(body) });
    const out = JSON.parse(await r.text());
    assert.equal(out.ok, true, JSON.stringify(out).slice(0, 800));
    return out.value;
  };
  dsh.models = (op, body = {}) => post("api/qiao-custom-models", { op, ...body });
  dsh.own = async (body) => {
    const r = await fetch(new URL("api/qiao-own-models", url), { method: "POST", headers: { "content-type": "application/json", "x-qiao-own-models": "1", origin: new URL(url).origin, cookie }, body: JSON.stringify(body) });
    return (await r.json()).value;
  };
  dsh.agent = (op, payload = {}) => post("api/compat-agent", { op, ...payload });
  dsh.projects = async (method, payload) => {
    const r = await fetch(new URL("api/qiao-workspaces", url), { method: "POST", headers: { "content-type": "application/json", origin: new URL(url).origin, cookie }, body: JSON.stringify({ method, payload }) });
    return r.json();
  };
  dsh.bot = (endpoint, payload = {}) => post("api/bot", { endpoint, payload });
  // 插件一个个起来：问得到助手才算好。
  await until(async () => { try { return (await dsh.bot("state", { since: -1, locale: "zh-CN" })).bots.length > 0; } catch { return false; } }, "助手没起来");
}
async function stop() {
  const child = dsh?.child;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((ok) => { const kill = setTimeout(() => child.kill("SIGKILL"), 10_000); child.on("exit", () => { clearTimeout(kill); ok(); }); child.kill("SIGTERM"); });
}
async function until(fn, why, ms = 45_000) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((ok) => setTimeout(ok, 200))) { const v = await fn(); if (v) return v; }
  assert.fail(`${why}\n${dsh?.log.slice(-3000)}`);
}
const mainBot = async () => { const s = await dsh.bot("state", { since: -1, locale: "zh-CN" }); return s.bots.find((b) => s.mainBotIds.includes(b.id)); };
/** 某个目录下所有小文本文件的内容。 */
const textIn = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.(md|json|jsonl)$/.test(e.name)).map((e) => readFileSync(join(e.parentPath, e.name), "utf8")).join("\n") : "");

before(async () => {
  gateway = await startGateway();
  mkdirSync(home); mkdirSync(join(user, "Documents"), { recursive: true });
  // agent-driver：只在测试里有，用来开任务、发消息。
  writeFileSync(patch, `${renderedPatch(PLUGINS)}\n- insert:\n    - id: compat-agent-driver\n      name: ${JSON.stringify(join(ROOT, "scripts/dsh-compat/agent-driver/index.js"))}\n`);
  await boot();
  await dsh.models("save", { name: "Local", api: "openai-completions", baseURL: `${gateway.url}/v1`, key: "sk-local", models: ["local-model"] });
});
after(async () => { await stop(); await gateway?.close(); if (process.env.QIAO_KEEP !== "1") rmSync(work, { recursive: true, force: true }); else console.log(work); });

test("默认配置里没有云端：不设 KB_*，也没有要它才起得来的插件", () => {
  const text = readFileSync(join(ROOT, "internal/app/qiao.patch.yml"), "utf8").replace(/^\s*#.*$/gm, "");
  assert.doesNotMatch(text, /\$\{?KB_|KB_(BASE_URL|API_KEY)|dsh-qiao-(kb|gateway|remote|auto)\b/);
});

test("断网时外面真的连不上（不然下面几条说明不了什么）", { skip: process.platform !== "darwin" }, async () => {
  const code = await new Promise((ok) => spawn("/usr/bin/sandbox-exec", ["-p", FENCE, NODE, "-e", "require('net').connect(443,'1.1.1.1').on('connect',()=>process.exit(7)).on('error',()=>process.exit(0))"]).on("exit", ok));
  assert.equal(code, 0);
});

test("记忆：助手记下一句，存在本机；重开以后还记得，新的对话带着它", { timeout: 150_000 }, async () => {
  const bot = await mainBot();
  let asked = false;
  gateway.script = (chat) => {
    const has = (chat.tools ?? []).some((t) => (t.function?.name ?? t.name) === "remember");
    if (!has || asked) return undefined;
    asked = true;
    return { id: "call_remember", name: "remember", arguments: { text: FACT } };
  };
  await dsh.bot("send", { sessionId: bot.id, text: `记一下：${FACT}` });
  await until(() => textIn(join(home, "bot", "memory")).includes(FACT), "本机没有存下这条记忆", 12_000).catch((e) => { const last = gateway.chats.flatMap((c) => c.messages ?? []).filter((m) => m.role === "tool").map((m) => JSON.stringify(m.content).slice(0, 600)); throw new Error(`${e.message}\n工具：${asked} ${last.join("\n")}`); });
  gateway.script = undefined;
  await stop();
  await boot();
  assert.ok(textIn(join(home, "bot", "memory")).includes(FACT), "重开以后记忆没了");
  const from = gateway.chats.length;
  // 记忆在每段对话开始时读一次：新建一个助手，看它一开口带没带着（和用户有关的记忆，所有助手共用）。
  const made = await dsh.bot("create-bot", { name: "阿远", model: bot.model });
  const other = made.id ?? made.bot?.id ?? (await dsh.bot("state", { since: -1, locale: "zh-CN" })).bots.find((b) => b.name === "阿远").id;
  await dsh.bot("send", { sessionId: other, text: "帮我想想午饭吃什么" });
  const chat = await until(() => gateway.chats.slice(from).find((c) => (c.tools ?? []).length > 0), "助手没有回话");
  const system = (chat.messages ?? []).filter((m) => m.role === "system").map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");
  assert.ok(system.includes(FACT), "新对话的系统提示里没有这条记忆");
});

const systemOf = (chat) => (chat.messages ?? []).filter((m) => m.role === "system").map((m) => JSON.stringify(m.content)).join("\n");
const hasTool = (chat, name) => (chat.tools ?? []).some((t) => (t.function?.name ?? t.name) === name);
/** 开一个任务，返回它发给模型的第一个请求。 */
async function task(text, cwd) {
  const { sessionId } = await dsh.agent("create", { cwd, preset: "standard" });
  await dsh.agent("model", { sessionId, provider: "my-local", model: "local-model" });
  await dsh.agent("prompt", { sessionId, text });
  return until(() => gateway.chats.find((c) => (c.tools ?? []).length > 0 && JSON.stringify(c.messages).includes(text)), "任务没有发出请求");
}

test("任务模式：也带着这条记忆，自己也能记", { timeout: 100_000 }, async () => {
  let asked = false;
  gateway.script = (chat) => {
    if (asked || !hasTool(chat, "user_memory")) return undefined;
    asked = true;
    return { id: "call_memory", name: "user_memory", arguments: { op: "save", text: "周报用表格写", type: "preference" } };
  };
  const chat = await task("写一份周报", join(user, "Documents"));
  assert.ok(systemOf(chat).includes(FACT), "任务模式的系统提示里没有这条记忆");
  await until(() => textIn(join(home, "bot", "memory")).includes("周报用表格写"), "任务模式没有记下来");
  gateway.script = undefined;
});

test("无痕项目里的任务：看不到记忆，也没有记忆工具", { timeout: 100_000 }, async () => {
  const path = join(user, "Documents", "secret");
  mkdirSync(path);
  const made = await dsh.projects("create", { title: "无痕", paths: [path], incognito: true });
  assert.equal(made.incognito, true, JSON.stringify(made));
  const chat = await task("无痕里问一句", made.path);
  assert.ok(!systemOf(chat).includes(FACT));
  assert.equal(hasTool(chat, "user_memory"), false);
});

test("新电脑、没有 Key：语音默认能用（运行时带着识别程序，缺的只是会自己下的模型）；百炼的两项都关着；小任务用自己的模型", async () => {
  const { createHearing, HearPreparing } = await import(join(PLUGINS, "dsh-qiao-desktop/lib/hear.js"));
  const env = { DSH_HOME: join(work, "new-computer"), QIAO_DSH_PACKAGE: DSH_PACKAGE };
  let asked = 0;
  // 不真的下 240 MB：只看它会去下
  const hearing = createHearing({ env, ensure: async () => { asked += 1; } });
  assert.equal(await hearing.usable(), true);
  await assert.rejects(hearing.hear("AAAA"), (error) => error instanceof HearPreparing && /先下载识别模型/.test(error.message));
  assert.equal(asked, 1);
  hearing.dispose();
  const own = await dsh.own({ op: "get" });
  assert.deepEqual([own.bailian.key, own.bailian.decide, own.bailian.voice], [false, false, false]);
  assert.deepEqual([own.models.map((m) => m.id), own.auto], [["local-model"], { name: own.models[0].name, light: false }]);
});

test("本机的模型服务、助手对话：全程没有别的请求", () => {
  assert.deepEqual([...new Set(gateway.requests)].filter((r) => !/\/v1\/(chat\/completions|models)/.test(r)), []);
});

test("发给模型的话里没有这个版本没有的东西：知识库、云电脑、用户的其他电脑、手机 App", () => {
  const said = new Map();
  const RX = /[^.。\n"]{0,80}(knowledge base|知识库|cloud computer|云电脑|other computers|其他电脑|phone app|手机 App|list_devices|message_remote_bot|subscription plan|team skills)[^.。\n"]{0,80}/gi;
  for (const chat of gateway.chats) {
    for (const tool of chat.tools ?? []) for (const m of JSON.stringify(tool).matchAll(RX)) said.set(m[0], tool.function?.name ?? tool.name);
    for (const m of systemOf(chat).matchAll(RX)) said.set(m[0], "system");
  }
  // 连接器（飞书、钉钉的知识库）和用户自己的东西不算。
  assert.deepEqual([...said].filter(([text]) => !/feishu|lark|dingtalk|dws|wecom|tencent|飞书|钉钉|企业微信/i.test(text)).map(([text, where]) => `${where}: ${text}`), []);
});

test("不往外传用户的东西：没有上传反馈、用时、原话、计数的代码", () => {
  const dir = new URL("../../internal/app/plugins/", import.meta.url);
  const bad = [];
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.m?js$/.test(entry.name) || /node_modules/.test(entry.parentPath)) continue;
    const file = join(entry.parentPath, entry.name);
    if (/\/v1\/(feedback|insights|quick-turns)|feedback_submit|improve_qiao|share_quick_text/.test(readFileSync(file, "utf8"))) bad.push(file);
  }
  assert.deepEqual(bad, []);
});

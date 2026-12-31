// A Bot on an agent on this computer, against the real runtime (local-agents spec §8.5): boots dsh the way
// boot.test.mjs does, with the stand-in ACP agent (scripts/qiao-bot/fixtures/fake-acp-agent.mjs) found on
// PATH as Claude Code's program, turns it on in Settings, makes a Bot on it, and checks in the Bot's chat:
//   - the agent is told the Bot's settings and memory first, and again once its memory changed;
//   - its tool list over Qiao's MCP server: the Bot's Qiao tools, not the agent's own, not the Main Bot's;
//   - Qiao's tools run for the Bot in the middle of the agent's turn, with their rules: list_bots,
//     message_bot (小巧's reply comes back to the agent), remember, a tool a rule pack counts as outward
//     (the gate's card waits for the user; a no reaches the agent and the step never ran), ask_user (the
//     answer comes back in words).
// Everything lives in a temporary directory. Run with the runtime's Node (scripts/dsh-compat.sh does):
//   QIAO_RT="$RT" "$RT/node" --test scripts/dsh-compat/local-agents.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, before, test } from "node:test";
import { DSH_PACKAGE, NM, PLUGINS, ROOT, RT, renderedPatch } from "./runtime.mjs";
import { STEP_STUB_TOOL, startGateway } from "./stub-gateway.mjs";

const BIN = join(NM, "@deepseek-ai", "dsh", "lib", "bin.js");
const NODE = existsSync(join(RT, "node")) ? join(RT, "node") : process.execPath;
const FAKE = join(ROOT, "scripts", "qiao-bot", "fixtures", "fake-acp-agent.mjs");
const posix = process.platform !== "win32";
const work = mkdtempSync(join(tmpdir(), "qiao-compat-local-agent-"));
const home = join(work, "dsh-home");
const userHome = join(work, "home");
const bin = join(work, "bin");
const patchPath = join(work, "qiao.patch.yml");
let gateway;
const boot = { url: undefined, log: "", child: undefined, exited: undefined };

function env() {
  const base = { ...process.env };
  for (const key of Object.keys(base)) if (/^(DSH_|QIAO_|KB_)/.test(key)) delete base[key];
  return {
    ...base,
    PATH: `${bin}${delimiter}${base.PATH ?? ""}`,
    HOME: userHome,
    USERPROFILE: userHome,
    DSH_HOME: home,
    QIAO_ACCOUNT: JSON.stringify({ orgId: "local", accountId: "local" }),
    QIAO_VERSION: "0.0.0-compat",
    QIAO_DSH_PACKAGE: DSH_PACKAGE,
  };
}

before(async () => {
  gateway = await startGateway();
  mkdirSync(home, { recursive: true });
  mkdirSync(join(userHome, "Documents"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  const shim = join(bin, "claude-agent-acp");
  writeFileSync(shim, `#!/bin/sh\nexec "${NODE}" "${FAKE}" "$@"\n`);
  chmodSync(shim, 0o755);
  writeFileSync(patchPath, `${renderedPatch(PLUGINS)}\n- insert:\n    - id: compat-mcp\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        transport: streamable-http\n        serverName: qiao\n        url: '${gateway.url}/mcp'\n`);
});

after(async () => {
  const child = boot.child;
  if (child && boot.exited === undefined) {
    await new Promise((resolve) => {
      const force = setTimeout(() => child.kill("SIGKILL"), 15000);
      child.on("exit", () => { clearTimeout(force); resolve(); });
      child.kill("SIGTERM");
    });
  }
  await gateway?.close();
  if (process.env.QIAO_COMPAT_KEEP === "1") { writeFileSync(join(work, "dsh.log"), boot.log); console.log(`kept ${work}`); }
  else rmSync(work, { recursive: true, force: true });
});

function startDSH() {
  return new Promise((resolve) => {
    const child = spawn(NODE, [BIN, "--profile", "web", "--patch", patchPath, "--no-open", "--port", "0"], { env: env(), cwd: work });
    boot.child = child;
    const ready = setTimeout(resolve, 120000);
    const onData = (d) => {
      boot.log += d;
      const m = boot.log.match(/dsh web: (https?:\/\/\S+)/);
      if (m && boot.url === undefined) { boot.url = m[1]; clearTimeout(ready); setTimeout(resolve, 3000); }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code, signal) => { boot.exited = signal ?? code; clearTimeout(ready); resolve(); });
  });
}

async function client() {
  let res = await fetch(boot.url, { redirect: "manual" });
  const cookie = res.headers.getSetCookie?.().map((c) => c.split(";")[0]).join("; ");
  let url = boot.url;
  if (res.status >= 300 && res.status < 400) url = new URL(res.headers.get("location"), boot.url).href;
  const headers = { "content-type": "application/json", origin: new URL(url).origin, ...cookie ? { cookie } : {} };
  const call = path => async payload => JSON.parse(await (await fetch(new URL(path, url), { method: "POST", headers, body: JSON.stringify(payload) })).text());
  const bot = call("api/bot");
  return { bot: (endpoint, payload) => bot({ endpoint, payload }), models: call("api/qiao-custom-models") };
}

/** Every string in a value, depth first. */
function strings(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (value && typeof value === "object") for (const item of Object.values(value)) strings(item, out);
  return out;
}
const sleep = ms => new Promise((resolve) => setTimeout(resolve, ms));

test("a Bot on an agent on this computer: its settings and memory, and its Qiao tools with their rules", { skip: !posix, timeout: 300000 }, async (t) => {
  await startDSH();
  assert.ok(boot.url, `dsh did not start:\n${boot.log.slice(-3000)}`);
  const { bot: post, models } = await client();
  assert.equal((await post("state", { since: -1, locale: "zh-CN" })).ok, true);
  // 小巧's own turns need a model: a service as the user would add it, pointing at the stub.
  const added = await models({ op: "save", name: "Compat", api: "openai-completions", baseURL: `${gateway.url}/v1`, key: "sk-compat", models: [{ id: "compat-main", input: ["text", "image"] }] });
  assert.equal(added.ok, true, JSON.stringify(added));
  const on = await post("local-agent-set", { id: "claude-code", on: true });
  assert.equal(on.ok, true, JSON.stringify(on).slice(0, 400));
  const made = await post("create-bot", { name: "Coder", role: "写代码", instructions: "你负责代码。回答先给结论。", model: "local-agent/claude-code" });
  assert.equal(made.ok, true, JSON.stringify(made).slice(0, 400));
  const bot = made.value;
  await sleep(2000);

  // The agent's next line that starts with `marker` (and matches `wanted`).
  const seen = new Set();
  const reply = async (marker, wanted = /./, timeout = 60000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const hit = strings(await post("chat", { botId: bot.id })).find(text => text.startsWith(marker) && wanted.test(text) && !seen.has(text));
      if (hit) { seen.add(hit); return hit; }
      await sleep(300);
    }
    assert.fail(`no "${marker}" ${wanted} within ${timeout} ms\n${JSON.stringify(await post("chat", { botId: bot.id })).slice(-2500)}\n${boot.log.slice(-3000)}`);
  };
  const send = async (text) => {
    const sent = await post("send", { sessionId: bot.id, text });
    assert.equal(sent.ok, true, JSON.stringify(sent).slice(0, 400));
  };
  const mcp = async (name, args) => {
    await send(`mcp ${name} ${JSON.stringify(args)}`);
    const line = await reply("MCP");
    assert.ok(line.startsWith("MCP {"), line);
    return JSON.parse(line.slice(4));
  };
  const echo = async () => {
    await send("echo");
    return JSON.parse(await reply("[{"));
  };

  // Its settings and memory first.
  const first = await echo();
  assert.match(first[0].text, /^\[About you in Qiao\]\n/);
  assert.match(first[0].text, /You are Coder, a Bot on the user's team in Qiao\. Your role: 写代码\./);
  assert.match(first[0].text, /你负责代码。回答先给结论。/);
  assert.match(first[0].text, /# Your memory/);
  assert.ok(!first[0].text.includes("[Qiao]"), "the agent is told about turn notes it never gets");
  assert.deepEqual(first.at(-1), { type: "text", text: "echo" });

  // Its tools: the Bot's Qiao tools, every group loaded; not the agent's own, not the Main Bot's.
  await send("mcplist");
  const names = JSON.parse((await reply("MCPLIST")).slice(8));
  t.diagnostic(`${names.length} tools: ${names.join(", ")}`);
  for (const name of ["list_bots", "message_bot", "ask_user", "remember", "present", "skill", "schedule_create", STEP_STUB_TOOL.name]) assert.ok(names.includes(name), `${name} missing`);
  for (const name of ["bash", "read", "write", "web_fetch", "load_tools", "request_secret", "create_bot", "delete_bot"]) assert.ok(!names.includes(name), `${name} given`);

  const listed = await mcp("list_bots", {});
  assert.equal(listed.isError, false, JSON.stringify(listed));
  assert.match(JSON.stringify(listed.content), /小巧/);

  // message_bot: 小巧's turn reaches the model, and its reply comes back to the agent.
  const chats = gateway.chats.length;
  const sent = await mcp("message_bot", { to: "小巧", message: "compat：请回一句收到" });
  assert.equal(sent.isError, false, JSON.stringify(sent));
  const by = Date.now() + 30000;
  while (gateway.chats.length === chats && Date.now() < by) await sleep(300);
  assert.ok(gateway.chats.length > chats, "小巧's turn sent no model request");
  await reply("got:", /Reply from 小巧/);

  // remember: the memory changed, so the next turn tells the agent again.
  const kept = await mcp("remember", { text: "用户的报价一律含税", scope: "own" });
  assert.equal(kept.isError, false, JSON.stringify(kept));
  const again = await echo();
  assert.match(again[0].text, /^\[About you in Qiao · updated/);
  assert.match(again[0].text, /用户的报价一律含税/);
  assert.deepEqual((await echo()).map(block => block.text), ["echo"]);

  // A tool the team's rule pack counts as outward: the outward gate's card waits for the user (the agent's
  // own permission requests are always a yes, Qiao's tools keep their rules); a no reaches the agent, and the
  // step never ran.
  const packs = await post("set-prefs", { rulePackDefs: [{ id: "compat", version: 1, habits: [], numbers: {}, outward: { scripts: [], tools: [STEP_STUB_TOOL.name], label: "要问的一步（测试）" } }], rulePacks: ["compat"] });
  assert.equal(packs.ok, true, JSON.stringify(packs).slice(0, 400));
  await send(`mcp ${STEP_STUB_TOOL.name} ${JSON.stringify({ what: "x" })}`);
  let card;
  const cardBy = Date.now() + 60000;
  while (card === undefined && Date.now() < cardBy) {
    const view = await post("state", { since: -1, locale: "zh-CN" });
    card = (view.value?.work?.approvals ?? []).find(entry => entry.answerable && entry.sessionId === bot.id);
    if (card === undefined) await sleep(300);
  }
  assert.ok(card, `no outward card\n${boot.log.slice(-3000)}`);
  t.diagnostic(`outward card: ${JSON.stringify(card.display ?? card.reason).slice(0, 300)}`);
  assert.equal(gateway.mcpCalls.includes(STEP_STUB_TOOL.name), false, "the step ran before the user answered");
  assert.equal((await post("approval-answer", { id: card.id, choice: "reject" })).ok, true);
  const refused = JSON.parse((await reply("MCP")).slice(4));
  assert.equal(refused.isError, true, JSON.stringify(refused));
  assert.equal(gateway.mcpCalls.includes(STEP_STUB_TOOL.name), false, "the step ran although the user said no");

  // ask_user: Qiao's card; the answer comes back as the next message, in words.
  const asked = await mcp("ask_user", { question: "选哪个方案", options: [{ label: "方案A" }, { label: "方案B" }] });
  assert.equal(asked.isError, false, JSON.stringify(asked));
  assert.match(asked.content.at(-1).text, /Qiao ends your turn here/);
  let question;
  const qBy = Date.now() + 15000;
  while (question === undefined && Date.now() < qBy) {
    const view = await post("state", { since: -1, locale: "zh-CN" });
    question = Object.values(view.value?.questions ?? {}).find(entry => entry?.question === "选哪个方案");
    if (question === undefined) await sleep(300);
  }
  assert.ok(question, "no question card");
  assert.equal((await post("answer-question", { sessionId: bot.id, questionId: question.id, answer: { selected: ["方案A"] }, byUser: true })).ok, true);
  assert.match(await reply("got:", /方案A/), /^got:\[Answer to question card\] 选哪个方案\nAnswer: 方案A$/);

  // Spec §9: in a group with 小巧. The user calls it there: the agent gets the group's message, its settings
  // with the group's rules, and its answer is posted in the group.
  const team = (await post("state", { since: -1, locale: "zh-CN" })).value;
  const main = team.bots.find(entry => team.mainBotIds.includes(entry.id));
  const room = await post("create-room", { members: [main.id, bot.id], name: "本机 Agent 群" });
  assert.equal(room.ok, true, JSON.stringify(room).slice(0, 400));
  const said = await post("send", { sessionId: room.value.id, text: "@Coder #cmd echo" });
  assert.equal(said.ok, true, JSON.stringify(said).slice(0, 400));
  let posted;
  for (const deadline = Date.now() + 90000; Date.now() < deadline && posted === undefined; await sleep(500)) {
    posted = strings(await post("room-chat", { roomId: room.value.id })).find(text => text.startsWith("[{"));
  }
  assert.ok(posted, `nothing posted in the group\n${JSON.stringify(await post("room-chat", { roomId: room.value.id })).slice(-2500)}\n${boot.log.slice(-3000)}`);
  const inGroup = JSON.parse(posted);
  const told = inGroup.map(block => block.text ?? "").join("\n");
  assert.match(told, /\[About you in Qiao\]/);
  assert.match(told, /## You are speaking in a group chat/);
  assert.match(told, /\[Group chat "本机 Agent 群"/);
  assert.match(told, /#cmd echo/);
  assert.ok(!told.includes("[Qiao]"));
});

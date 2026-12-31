// Starts the runtime under test the way Qiao does (dshd.go webFlags: --profile
// web --patch <qiao.patch.yml> --no-open --port 0) with Qiao's plugins and the
// variables the shell sets, against a stub gateway, and checks that every row
// activates. dsh keeps running when a row fails or waits for a service that
// never comes; it only prints "N entries did not activate", which is what this
// turns into a failure.
//
// Everything lives in a temporary directory (DSH_HOME and HOME included), so
// it never touches ~/.dsh, the Qiao client directory or ~/Documents.
// The Office rows run against a fake Office component (an empty
// primary-runtime directory: the Python is only looked at when a tool asks for
// it), so a row that clashes with the web profile's own, as Qiao's
// qiao-skill-office did with 0.2.2's skill-office, fails "every row activates".
// The browser-skill row stays disabled, as on a machine without bsk; its own
// suite covers it.
//
// Run with the runtime's Node (scripts/dsh-compat.sh does this for you):
//   QIAO_RT="$RT" "$RT/node" --test scripts/dsh-compat/boot.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { DSH_PACKAGE, NM, PLUGINS, ROOT, RT, qiaoPatch, readJSON, renderedPatch } from "./runtime.mjs";
import { startGateway } from "./stub-gateway.mjs";


const BIN = join(NM, "@deepseek-ai", "dsh", "lib", "bin.js");
const NODE = existsSync(join(RT, "node")) ? join(RT, "node") : process.execPath;
const READY_TIMEOUT_MS = Number(process.env.QIAO_COMPAT_BOOT_TIMEOUT_MS || 120000);
/** How long to keep reading output after the URL, for late activation warnings. */
const SETTLE_MS = 5000;

/**
 * Rows allowed to stay inactive in this headless run, with why. Keep it short:
 * an entry here is one the test can no longer vouch for.
 */
const ALLOWED_INACTIVE = new Map([]);

const work = mkdtempSync(join(tmpdir(), "qiao-dsh-compat-"));
const home = join(work, "dsh-home");
const userHome = join(work, "home");
const patchPath = join(work, "qiao.patch.yml");
const officeRuntime = join(work, "office", "primary-runtime");
let gateway;

/**
 * The shell's half of the quick box (quick.go), faked: dsh-qiao-desktop long-polls /quick/agent/next for what the
 * box sent and posts how it went to /quick/agent/status. `push` queues a request, `statuses` keeps the posts.
 */
function startQuickShell() {
  const queue = [];
  const statuses = [];
  let waiting = [];
  const server = createServer((req, res) => {
    if (req.headers.authorization !== "Bearer compat-quick") return res.writeHead(403).end();
    if (req.url === "/quick/agent/next") {
      const give = () => {
        clearTimeout(timer);
        if (queue.length === 0) return res.writeHead(204).end();
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(queue.shift()));
      };
      const timer = setTimeout(() => { waiting = waiting.filter((go) => go !== give); give(); }, 2000);
      if (queue.length > 0) return give();
      waiting.push(give);
      req.on("close", () => { clearTimeout(timer); waiting = waiting.filter((go) => go !== give); });
      return;
    }
    if (req.url === "/quick/agent/status") {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        try { statuses.push(JSON.parse(body)); } catch { /* a broken post fails the test below */ }
        res.writeHead(204).end();
      });
      return;
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    url: `http://127.0.0.1:${server.address().port}`,
    statuses,
    push(item) {
      queue.push(item);
      const wake = waiting;
      waiting = [];
      wake.forEach((go) => go());
    },
    close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(() => done()); }),
  })));
}
let quickShell;
let quickTokenPath; // the last one made: the booted dsh's
/** quick.go hands the plugin its token in a 0600 file the plugin reads once and deletes (with its folder). */
function quickTokenFile() {
  const dir = mkdtempSync(join(work, "quick-token-"));
  const file = join(dir, "token");
  writeFileSync(file, "compat-quick", { mode: 0o600 });
  quickTokenPath = file;
  return file;
}

/** The variables workspace.go, shim.go, oacli.go, bsk.go and browser_agent.go set, with test values. */
function qiaoEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(DSH_|QIAO_|KB_)/.test(key)) delete env[key];
  return {
    ...env,
    HOME: userHome,
    USERPROFILE: userHome,
    // 测试 HOME 下的 Go 模块缓存不要只读，跑完删得掉
    GOFLAGS: [env.GOFLAGS, "-modcacherw"].filter(Boolean).join(" "),
    DSH_HOME: home,
    QIAO_ACCOUNT: JSON.stringify({ orgId: "local", accountId: "local" }),
    QIAO_VERSION: "0.0.0-compat",
    // Web search is offered only with a DeepSeek key (Settings → Web search).
    DEEPSEEK_API_KEY: "sk-compat-search",
    QIAO_DSH_PACKAGE: DSH_PACKAGE,
    // devtools.go: dev builds turn on the 「调试剧本」 model (qiao-devchat).
    QIAO_DEV_TOOLS: "1",
    // devtools.go: computer use (qiao-desktop, the quick box) in dev builds and macOS release builds.
    QIAO_DESKTOP_TOOLS: "1",
    // quick.go: the quick box's endpoint (a fake shell here, quickShell below).
    QIAO_QUICK_API: `${quickShell.url}/quick/agent`,
    QIAO_QUICK_TOKEN_FILE: quickTokenFile(),
    // The built-in example workbenches (记账…), seeded although dsh runs under node --test: the Agent test uses 记账.
    QIAO_WORKBENCH_EXAMPLES: "1",
    // office.go officeEnv with the component installed.
    DSH_BUNDLED_PRIMARY_RUNTIME: officeRuntime,
    // dsh-qiao-browser registers its tools and skill only with these (macOS
    // shells); nothing calls the endpoint during the boot.
    QIAO_BROWSER_API: `${gateway.url}/browser`,
    QIAO_BROWSER_TOKEN: "compat",
    QIAO_OA_CLI: JSON.stringify({
      dir: join(work, "oa-cli"), os: process.platform === "win32" ? "windows" : process.platform, arch: process.arch,
      dws: { version: "0.0.0", baseURL: `${gateway.url}/oa-cli/dws`, path: "" },
      lark: { version: "0.0.0", baseURL: `${gateway.url}/oa-cli/lark`, path: "" },
    }),
    // A test that boots dsh again with other switches (the last one: QIAO_DESKTOP_MODEL_CUA=on).
    ...extraEnv,
  };
}

/** Runs dsh to completion (for --dump-config); resolves to { code, stdout, stderr }. */
function run(args, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const child = spawn(NODE, [BIN, ...args], { env: qiaoEnv(), cwd: work });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`dsh ${args.join(" ")} timed out\n${stderr}`)); }, timeoutMs);
    child.on("exit", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

/** One boot, shared by the tests below. */
const boot = { url: undefined, log: "", exited: undefined, child: undefined };
/** Variables added to qiaoEnv for a second boot; what the first boot printed (kept for QIAO_COMPAT_KEEP). */
const extraEnv = {};
let earlierLog = "";

/** Stops dsh and boots it again, same home and patch, with these variables added. */
async function restartDSH(env) {
  await stopDSH();
  earlierLog += boot.log;
  Object.assign(boot, { url: undefined, log: "", exited: undefined, child: undefined });
  Object.assign(extraEnv, env);
  await startDSH();
}

function startDSH() {
  return new Promise((resolve) => {
    const child = spawn(NODE, [BIN, "--profile", "web", "--patch", patchPath, "--no-open", "--port", "0"], { env: qiaoEnv(), cwd: work });
    boot.child = child;
    // The ready timeout is cleared once dsh is up (or gone): left running it kept this file's process
    // alive for the whole READY_TIMEOUT_MS after the tests ended, 120 s of every compat run (12-04).
    let ready;
    const done = () => {
      clearTimeout(ready);
      resolve();
    };
    const onData = (d) => {
      boot.log += d;
      const m = boot.log.match(/dsh web: (https?:\/\/\S+)/);
      if (m && boot.url === undefined) {
        boot.url = m[1];
        clearTimeout(ready);
        setTimeout(done, SETTLE_MS);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code, signal) => { boot.exited = signal ?? code; done(); });
    ready = setTimeout(done, READY_TIMEOUT_MS);
  });
}

function stopDSH() {
  const child = boot.child;
  if (!child || boot.exited !== undefined) return Promise.resolve();
  return new Promise((resolve) => {
    const force = setTimeout(() => child.kill("SIGKILL"), 15000);
    child.on("exit", () => { clearTimeout(force); resolve(); });
    child.kill("SIGTERM");
  });
}

before(async () => {
  gateway = await startGateway();
  mkdirSync(home, { recursive: true });
  // A personal skill, for "the skills page sees personal skills".
  mkdirSync(join(home, "skills", "compat-personal"), { recursive: true });
  writeFileSync(join(home, "skills", "compat-personal", "SKILL.md"), "---\nname: compat-personal\ndescription: A personal skill the compat boot puts in DSH_HOME/skills.\n---\n\nBody.\n");
  mkdirSync(join(userHome, "Documents"), { recursive: true });
  mkdirSync(officeRuntime, { recursive: true });
  // The plugins load straight from the repository, as {{QIAO_PLUGINS}}.
  // Plus the test-only Agent session driver (agent-driver/, never part of Qiao).
  const driver = join(ROOT, "scripts", "dsh-compat", "agent-driver", "index.js").replaceAll("\\", "/");
  // The stub's tools come from an MCP server the test adds; Qiao itself mounts none.
  const stubMcp = `- insert:\n    - id: compat-mcp\n      name: '@deepseek-ai/dsh-mcp-client'\n      config:\n        transport: streamable-http\n        serverName: qiao\n        url: '${gateway.url}/mcp'\n`;
  // 电脑操作（dsh-cua）打开，和用户在设置里打开一样（ui-cua 自己只在 macOS、Windows 上装）：Agent 测试看它的长说明一开始就在
  // （标准、ptc 两种预设），聊天模式的测试看它收不掉时也拿掉说明、调用被拒。
  const cuaRow = "- id: ui-cua\n  config:\n    enabled: true\n";
  writeFileSync(patchPath, `${renderedPatch(PLUGINS)}\n${stubMcp}${cuaRow}- insert:\n    - id: compat-agent-driver\n      name: '${driver}'\n`);
  quickShell = await startQuickShell();
});

/** chmod -R u+w（不跟符号链接）：只读的目录里删不了东西。 */
function writable(path) {
  let stat;
  try { stat = lstatSync(path); } catch { return; }
  if (stat.isSymbolicLink()) return;
  try { chmodSync(path, stat.mode | 0o200); } catch { /* 删的时候再报 */ }
  if (stat.isDirectory()) for (const name of readdirSync(path)) writable(join(path, name));
}

after(async () => {
  await stopDSH();
  await gateway?.close();
  await quickShell?.close();
  // Go 的模块缓存（测试 HOME 下的 go/pkg/mod）是只读的：先放开写权限再删
  if (process.env.QIAO_COMPAT_KEEP !== "1") {
    writable(work);
    rmSync(work, { recursive: true, force: true });
  }
  else {
    writeFileSync(join(work, "dsh.log"), earlierLog + boot.log);
    console.log(`kept ${work} (dsh's output in dsh.log)`);
  }
});

const inserted = qiaoPatch().flatMap((item) => item.insert ?? []);

test("--dump-config composes Qiao's patch without warnings", async (t) => {
  // The same composition dsh boots, user layers included, without !!js.
  const { code, stdout, stderr } = await run(["--profile", "web", "--patch", patchPath, "--dump-config"]);
  assert.equal(code, 0, stderr);
  const warnings = stderr.split("\n").filter((line) => /not found|is not a group|id is required/.test(line));
  assert.deepEqual(warnings, []);
  const missing = inserted.map((row) => row.id).filter((id) => !new RegExp(`\\bid:\\s*['"]?${id}['"]?\\s*$`, "m").test(stdout));
  assert.deepEqual(missing, [], "rows qiao.patch.yml inserts are missing from the composed profile");
  // dsh's own pointer (dsh-cua-animations, inside dsh's cua-runtime group) gets Qiao's switch: Qiao draws its own.
  const anim = stdout.slice(stdout.search(/\bid:\s*['"]?cua-animations['"]?\s*$/m));
  assert.match(anim.slice(0, 600), /disabled:/, "cua-animations has no disabled switch from qiao.patch.yml");
  // cua-macos and cua-windows keep dsh's own agentPreset: the model has cua_run_code next to desktop (the 12-17
  // one-step-cua dev switch was undone). Builds with the desktop tool (QIAO_DESKTOP_TOOLS: dev builds, macOS
  // release builds) skip dsh-cua's per-session keyboard/mouse question (12-18).
  for (const id of ["cua-macos", "cua-windows"]) {
    const row = stdout.slice(stdout.search(new RegExp(`\\bid:\\s*['"]?${id}['"]?\\s*$`, "m"))).slice(0, 600);
    t.diagnostic(`${id}: ${row.split("\n").slice(0, 8).join(" | ")}`);
    assert.match(row, /agentPreset:\s*['"]?ptc['"]?\s*$/m, `${id} lost dsh's agentPreset`);
    assert.doesNotMatch(row, /agentPreset:[^\n]*QIAO_DEV_TOOLS/, `${id} has a dev agentPreset switch again`);
    assert.match(row, /requireSystemInputApproval:[^\n]*QIAO_DESKTOP_TOOLS/, `${id} has no desktop-tools switch for the keyboard/mouse question`);
  }
});

test("dsh boots with Qiao's patch and plugins", { timeout: READY_TIMEOUT_MS + SETTLE_MS + 30000 }, async (t) => {
  await startDSH();
  t.diagnostic(`gateway saw: ${[...new Set(gateway.requests)].join(", ") || "nothing"}`);
  assert.equal(boot.exited, undefined, `dsh exited (${boot.exited}) before it was ready:\n${boot.log}`);
  assert.ok(boot.url, `no "dsh web:" URL within ${READY_TIMEOUT_MS} ms:\n${boot.log}`);
});

/** The model service of these tests, added as a user would in Settings → Custom models; its first model becomes the default. */
const OWN = "my-compat";
const OWN_MODEL = "compat-main";
test("a first custom model service becomes the default of new sessions", { timeout: 60000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const { url, cookie } = await openPage();
  const headers = { "content-type": "application/json", origin: new URL(url).origin, cookie };
  const response = await fetch(new URL("api/qiao-custom-models", url), { method: "POST", headers, body: JSON.stringify({ op: "save", name: "Compat", api: "openai-completions", baseURL: `${gateway.url}/v1`, key: "sk-compat", models: [{ id: OWN_MODEL, input: ["text", "image"] }] }) });
  const saved = await response.json();
  assert.ok(saved.ok, JSON.stringify(saved));
  assert.equal(saved.value.id, OWN);
});

test("every row activates", (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  // dsh-app-boot auditStartupEntries: "<bin>: warning: N entries did not
  // activate", then one "<id> (<package>): <detail>" line per entry.
  // Stack frames under an entry are indented, so only entry lines match.
  const header = boot.log.search(/warning: \d+ (?:entry|entries) did not activate/);
  const lines = header < 0 ? [] : boot.log.slice(header).split("\n").slice(1).filter((line) => /^[\w.-]+ \(\S+\): /.test(line));
  const inactive = lines.filter((line) => !ALLOWED_INACTIVE.has(line.split(" ")[0]));
  for (const line of lines) t.diagnostic(line);
  assert.deepEqual(inactive, [], `inactive rows:\n${boot.log}`);
});

test("nothing is registered twice", (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  // Skill providers, tools and services refuse a second registration under one
  // name; the row that loses only logs it (or does not activate).
  const doubles = boot.log.split("\n").filter((line) => /already registered/.test(line));
  assert.deepEqual(doubles, []);
});

test("dsh-qiao-browser registers its tools and skill", (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  // index.js catches a failed tools.register / skills.register and logs
  // "qiao-browser: register …" or "qiao-browser: skill: …" instead of throwing.
  const failures = boot.log.split("\n").filter((line) => /qiao-browser: (?:register|skill)/.test(line));
  assert.deepEqual(failures, []);
});

test("no patch warnings at boot", (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const warnings = boot.log.split("\n").filter((line) => /patch(?: insert)?: (?:entry .* not found|entry .* is not a group|id is required)/.test(line));
  assert.deepEqual(warnings, []);
});

/** Opens the web page as the browser does; resolves to { res, html, url, cookie } with the login cookie. */
async function openPage() {
  let res = await fetch(boot.url, { redirect: "manual" });
  const cookie = res.headers.getSetCookie?.().map((c) => c.split(";")[0]).join("; ");
  let url = boot.url;
  if (res.status >= 300 && res.status < 400) {
    url = new URL(res.headers.get("location"), boot.url).href;
    res = await fetch(url, { headers: cookie ? { cookie } : {} });
  }
  return { res, html: await res.text(), url, cookie };
}

test("the web page lists Qiao's browser plugins", async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  // The index carries window.__DSH_BOOT__, the client module graph, naming
  // every package whose browser half dsh will load.
  const { res, html } = await openPage();
  assert.equal(res.status, 200, html.slice(0, 500));
  assert.match(html, /__DSH_BOOT__/, "index has no client module graph; update this test");
  const expected = inserted
    .filter((row) => row.disabled === undefined && typeof row.name === "string" && !row.name.startsWith("@deepseek-ai/"))
    .map((row) => readJSON(join(row.name.replace(/\/(lib\/)?index\.m?js$/, ""), "package.json")))
    .filter((pkg) => pkg.dsh?.client !== undefined)
    .map((pkg) => pkg.name);
  assert.ok(expected.length > 0);
  assert.deepEqual(expected.filter((name) => !html.includes(JSON.stringify(name))), []);
});

test("the workspace dialog creates a named workspace with linked folders", async () => {
  const { url, cookie } = await openPage();
  const headers = { "content-type": "application/json", origin: new URL(url).origin, cookie };
  const route = new URL("api/qiao-workspaces", url);
  const post = async (method, payload) => {
    const response = await fetch(route, { method: "POST", headers, body: JSON.stringify({ method, payload }) });
    assert.equal(response.status, 200);
    return response.json();
  };

  // Linked folders are Qiao's own since dsh 0.3.0 (dsh-qiao-workspaces, granted through sandboxPolicy.registerWritableRoot).
  const { multiple } = await post("status");
  assert.equal(multiple, true);
  const primary = join(work, "workspace-dialog-primary");
  const secondary = join(work, "workspace-dialog-secondary");
  mkdirSync(primary);
  mkdirSync(secondary);
  // The linked folder's own instructions and a file the composer's @ finds (dsh-qiao-workspaces lib/instructions.js, lib/files.js).
  writeFileSync(join(secondary, "AGENTS.md"), "Linked folder rule: compat-linked-agents-md.\n");
  writeFileSync(join(secondary, "compat-linked-notes.md"), "notes\n");
  const paths = [primary, secondary];
  const payload = { title: "Workspace dialog test", paths };

  assert.deepEqual(await post("create", { ...payload, paths: [] }), { ok: false, code: "invalid" });
  const created = await post("create", payload);
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.deepEqual(await post("create", payload), created);
  assert.deepEqual(await post("create", { ...payload, title: "A different name" }), { ok: false, code: "registered" });
  {
    const { sessionId } = await agentDriver("create", { cwd: created.path });
    const turn = await agentTurn(sessionId, "工作区有哪些目录？");
    const prompt = turn.messages.map(({ content }) => typeof content === "string" ? content
      : (content ?? []).map(({ text }) => text ?? "").join("\n")).join("\n");
    assert.match(prompt, /Qiao workspace folders \(peer directories in one workspace\):/);
    assert.match(prompt, /workspace-dialog-primary","role":"primary"/);
    assert.match(prompt, /workspace-dialog-secondary","role":"linked"/);
    assert.match(prompt, /include every listed folder/);
    assert.match(prompt, /Instructions from: [^\n]*workspace-dialog-secondary[\\/]AGENTS\.md\n\nLinked folder rule: compat-linked-agents-md\./);
    const found = await post("files", { sessionId, query: "compat-linked" });
    assert.equal(found.ok, true);
    assert.ok(found.items.some(({ rel, kind }) => rel === "compat-linked-notes.md" && kind === "file"), JSON.stringify(found));
    assert.deepEqual((await post("files", { sessionId: "no-such-session", query: "compat-linked" })).items, []);
    // The grant itself: dsh's own policy section lists it once the Session may write there.
    if (/Current DSH file policy: workspace-write/.test(prompt)) assert.match(prompt, /Additional writable directories: \[[^\]]*workspace-dialog-secondary/);
    const rows = (await agentDriver("workspaces")).items;
    const workspaceId = rows.find(({ path }) => path === created.path).workspaceId;
    const folders = await post("folders", { workspaceId });
    assert.equal(folders.title, payload.title);
    assert.equal(folders.paths.length, 2);
    assert.match(folders.paths[1], /workspace-dialog-secondary$/);
    assert.deepEqual(await post("save-folders", {
      workspaceId, title: "Renamed project", original: folders.paths, paths: folders.paths.slice(0, 1),
    }), { ok: true });
    assert.deepEqual(await post("folders", { workspaceId }), {
      ok: true, title: "Renamed project", paths: [created.path],
    });
  }
});

test("the Bot backend answers api/bot and its feed", async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  // dsh-qiao-bot's data layer reads these as the page does: document-relative,
  // with the login cookie. The first `state` makes the team and its Main Bot,
  // named by the bot row's mainName.
  const { url, cookie } = await openPage();
  const headers = { "content-type": "application/json", origin: new URL(url).origin, ...cookie ? { cookie } : {} };
  const res = await fetch(new URL("api/bot", url), { method: "POST", headers, body: JSON.stringify({ endpoint: "state", payload: { since: -1, locale: "zh-CN" } }) });
  const text = await res.text();
  assert.equal(res.status, 200, text.slice(0, 500));
  const answer = JSON.parse(text);
  assert.equal(answer.ok, true, text.slice(0, 500));
  const team = answer.value;
  const mains = team.bots.filter((bot) => team.mainBotIds.includes(bot.id));
  assert.deepEqual(mains.map((bot) => bot.name), ["小巧"]);
  for (const key of ["revision", "rooms", "questions", "models", "work", "activity"]) assert.ok(key in team, `state has no ${key}`);
  // The group chat reads Qiao's build adds (qiao/room-chat.js in the fork).
  const post = async (endpoint, payload) => JSON.parse(await (await fetch(new URL("api/bot", url), { method: "POST", headers, body: JSON.stringify({ endpoint, payload }) })).text());
  assert.deepEqual(await post("room-live", { roomId: "nope" }), { ok: true, value: { roomId: "nope", running: [] } });
  const missing = await post("room-chat", { roomId: "nope" });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "bot/not-found");

  const controller = new AbortController();
  const feed = await fetch(new URL("api/bot/feed", url), { headers: { origin: headers.origin, ...cookie ? { cookie } : {} }, signal: controller.signal });
  assert.equal(feed.status, 200);
  const reader = feed.body.getReader();
  let seen = "";
  while (!seen.includes("\n\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    seen += new TextDecoder().decode(value);
  }
  controller.abort();
  assert.match(seen, /^event: hello\ndata: \{"revision":\d+\}/);
});

// qiao-bot's Settings page makes, lists, rewrites and removes scheduled tasks through DSH's
// schedule service (src/host/schedules.js). The service's calls changed between DSH 0.2.1
// and 0.2.2 while the unit tests ran against a stand-in, so this goes through the real one.
test("the team's scheduled tasks go through DSH's schedule service", async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const { url, cookie } = await openPage();
  const headers = { "content-type": "application/json", origin: new URL(url).origin, ...cookie ? { cookie } : {} };
  const post = async (endpoint, payload) => JSON.parse(await (await fetch(new URL("api/bot", url), { method: "POST", headers, body: JSON.stringify({ endpoint, payload }) })).text());
  const team = (await post("state", { since: -1, locale: "zh-CN" })).value;
  const main = team.bots.find((bot) => team.mainBotIds.includes(bot.id));
  const before = await post("schedules", {});
  assert.equal(before.ok, true, JSON.stringify(before));
  if (!before.value.available) return t.skip("this profile has no schedule service");

  const whens = [
    { kind: "daily", time: "09:00", timeZone: "Asia/Shanghai" },
    { kind: "weekly", time: "17:30", timeZone: "Asia/Shanghai", weekdays: [1, 5] },
    { kind: "every", minutes: 90 },
    { kind: "at", at: new Date(Date.now() + 7 * 864e5).toISOString() },
  ];
  for (const when of whens) {
    const made = await post("schedule-create", { target: main.id, title: `compat ${when.kind}`, prompt: `请${main.name}整理今天的事`, when });
    assert.equal(made.ok, true, `${when.kind}: ${JSON.stringify(made).slice(0, 300)}`);
  }
  const mine = (tasks) => tasks.filter((task) => String(task.title).startsWith("compat "));
  const listed = mine((await post("schedules", {})).value.tasks);
  assert.deepEqual(listed.map((task) => task.kind).sort(), ["at", "daily", "every", "weekly"]);
  for (const task of listed) {
    // What the page reads of a task: whose it is, where it delivers, whether it is on.
    assert.equal(task.botId, main.id);
    assert.equal(task.sessionId, main.sessionId);
    assert.equal(task.status, "active");
  }
  const weekly = listed.find((task) => task.kind === "weekly");
  assert.deepEqual([weekly.time.slice(0, 5), weekly.timeZone, weekly.weekdays], ["17:30", "Asia/Shanghai", [1, 5]]);
  assert.equal(listed.find((task) => task.kind === "every").everySeconds, 5400);

  // A rename offers the tasks that still say the old name, and rewrites them in place.
  const renamed = `${main.name}二`;
  try {
    assert.equal((await post("update-bot", { id: main.id, name: renamed })).ok, true);
    const mentions = (await post("name-mentions", { id: main.id })).value;
    const places = mentions.places.filter((place) => place.kind === "schedule" && String(place.label).startsWith("compat "));
    assert.equal(places.length, 4, JSON.stringify(mentions).slice(0, 400));
    const replaced = await post("replace-name", { id: main.id, keys: places.map((place) => place.key) });
    assert.equal(replaced.ok, true, JSON.stringify(replaced).slice(0, 400));
    const after = mine((await post("schedules", {})).value.tasks);
    assert.deepEqual(after.map((task) => task.id).sort(), listed.map((task) => task.id).sort(), "the same tasks, not new ones");
    for (const task of after) assert.equal(task.prompt, `请${renamed}整理今天的事`);
    assert.deepEqual(after.find((task) => task.kind === "weekly").weekdays, [1, 5], "the timing is untouched");
  } finally {
    await post("update-bot", { id: main.id, name: main.name });
    await post("replace-name", { id: main.id, keys: [] });
  }

  // Not through a Session the task does not deliver to; then each one goes.
  const wrong = await post("schedule-delete", { sessionId: "session-not-there", id: weekly.id });
  assert.equal(wrong.ok, false);
  for (const task of listed) {
    const removed = await post("schedule-delete", { sessionId: task.sessionId, id: task.id });
    assert.equal(removed.ok, true, JSON.stringify(removed).slice(0, 300));
  }
  assert.deepEqual(mine((await post("schedules", {})).value.tasks), []);
});

test("a Bot turn reaches the model, with the tools Qiao gives a Bot", { timeout: 90000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  // The boot alone never runs a turn: dsh 0.2.2-rc.3 took `tools` out of what
  // system-prompt/assemble listeners get, and every turn of Qiao's then failed
  // at once ("Cannot read properties of undefined (reading 'filter')") with
  // every check above green. This sends the Main Bot a message and waits for
  // its model request at the stub.
  const { url, cookie } = await openPage();
  const headers = { "content-type": "application/json", origin: new URL(url).origin, ...cookie ? { cookie } : {} };
  const post = async (endpoint, payload) => JSON.parse(await (await fetch(new URL("api/bot", url), { method: "POST", headers, body: JSON.stringify({ endpoint, payload }) })).text());
  const state = await post("state", { since: -1, locale: "zh-CN" });
  assert.equal(state.ok, true, JSON.stringify(state).slice(0, 500));
  const main = state.value.bots.find((bot) => state.value.mainBotIds.includes(bot.id));
  const before = gateway.chats.length;
  const sent = await post("send", { sessionId: main.id, text: "你好" });
  assert.equal(sent.ok, true, JSON.stringify(sent).slice(0, 500));
  const deadline = Date.now() + 60000;
  while (gateway.chats.length === before && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
  const turnErrors = boot.log.split("\n").filter((line) => /reading '|turn.*error|TypeError/.test(line));
  assert.ok(gateway.chats.length > before, `the Bot's turn sent no model request within 60 s:\n${turnErrors.join("\n") || boot.log.slice(-4000)}`);
  assert.equal(gateway.chats.at(-1).model, OWN_MODEL);
  const names = (gateway.chats.at(-1).tools ?? []).map((tool) => tool.function?.name ?? tool.name);
  t.diagnostic(`${names.length} tools: ${names.join(", ")}`);
  assert.ok(names.includes("message_bot"), "the Main Bot has its team tools");
  // Hidden by restriction since dsh 0.2.2 (tool-scope.js): delegation, the
  // Agent Teams board, and the deferred groups until loaded.
  const leaked = names.filter((name) => /^(subagent|workflow|wait_agent$|send_message$|list_agents$|team_task_|request_secret$|list_devices$)/.test(name));
  assert.deepEqual(leaked, []);
  // Reminders are no longer a deferred group (12-17 A/B: loading them cost a step and a cache miss).
  assert.ok(names.includes("schedule_create"), "the Bot has no schedule_create before load_tools");
  // Bot mode keeps its own prompt: dsh's persona line and no Agent "how to work" rules.
  const system = systemText(gateway.chats.at(-1));
  assert.match(system, /You are a coding agent powered by/);
  assert.doesNotMatch(system, /## How to work/);
});

/** The system prompt of one chat-completions request the stub kept. */
function systemText(chat) {
  return (chat?.messages ?? []).filter((message) => message.role === "system")
    .map((message) => typeof message.content === "string" ? message.content : (message.content ?? []).map((part) => part.text ?? "").join("")).join("\n\n");
}

/** The test-only Agent session driver (agent-driver/). */
async function agentDriver(op, payload = {}) {
  const { url, cookie } = await openPage();
  const headers = { "content-type": "application/json", origin: new URL(url).origin, ...cookie ? { cookie } : {} };
  const res = await fetch(new URL("api/compat-agent", url), { method: "POST", headers, body: JSON.stringify({ op, ...payload }) });
  const answer = JSON.parse(await res.text());
  assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 800));
  return answer.value;
}

/** Sends an Agent session one message and resolves to the model request it makes. */
async function agentTurn(sessionId, text) {
  const before = gateway.chats.length;
  await agentDriver("prompt", { sessionId, text });
  const deadline = Date.now() + 60000;
  while (gateway.chats.length === before && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
  if (gateway.chats.length === before) {
    const seen = await agentDriver("events", { sessionId }).catch((error) => ({ error: String(error) }));
    assert.fail(`the Agent turn sent no model request within 60 s:\n${JSON.stringify(seen, null, 1)}\n${boot.log.slice(-3000)}`);
  }
  // Wait for the turn to end so the next message is a new turn.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  // The turn's own request carries the tools; a title request beside it has none.
  return gateway.chats.slice(before).find((chat) => (chat.tools ?? []).length > 0) ?? gateway.chats.at(-1);
}

// Settings → Custom models (dsh-qiao-custom-models): a service the user adds by protocol, address, key and model ids
// lands in llm-pi-ai's user layer (Qiao's own models come from dsh-qiao-gateway, so the overlay no longer locks that
// row), an Agent session can run on it, and deleting it takes the route and its key away again.
test("Settings → Custom models adds a service an Agent turn runs on, and deletes it", { timeout: 90000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const { url, cookie } = await openPage();
  const headers = { "content-type": "application/json", origin: new URL(url).origin, cookie };
  const call = async (op, body = {}) => {
    const response = await fetch(new URL("api/qiao-custom-models", url), { method: "POST", headers, body: JSON.stringify({ op, ...body }) });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.ok(result.ok, JSON.stringify(result.error));
    return result.value;
  };
  assert.deepEqual((await call("list")).services.map((one) => one.id), [OWN]);
  const saved = await call("save", { name: "Compat own", api: "openai-completions", baseURL: `${gateway.url}/v1`, key: "sk-compat-own", models: ["compat-own"] });
  assert.equal(saved.id, "my-compat-own");
  assert.deepEqual(saved.services.filter((s) => s.id !== OWN).map((s) => [s.id, s.api, s.models.map((m) => m.id), s.key]), [["my-compat-own", "openai-completions", ["compat-own"], true]]);
  // Only the user's own route is in the user layer: Qiao's gateway is not copied there.
  const userPatch = readFileSync(join(home, "profiles", "web", "cordis.patch.yml"), "utf8");
  assert.match(userPatch, /my-compat-own:/);
  assert.doesNotMatch(userPatch, /\bqiao:/);
  assert.doesNotMatch(userPatch, /sk-compat-own/, "the key goes to the credential store, not the profile");

  const cwd = join(work, "agent-custom-model");
  mkdirSync(cwd, { recursive: true });
  const { sessionId } = await agentDriver("create", { cwd, preset: "standard" });
  const selected = await agentDriver("model", { sessionId, provider: "my-compat-own", model: "compat-own" });
  assert.equal(selected.selected.provider, "my-compat-own");
  const turn = await agentTurn(sessionId, "你好");
  assert.equal(turn.model, "compat-own");
  // No limits typed or discovered: the conservative default output (8192), not pi-ai's 128K that many models reject.
  assert.ok(turn.max_completion_tokens <= 8192, String(turn.max_completion_tokens));

  // A text-only model and an image in the request (an old, offloaded one too): llm-pi-ai would refuse the whole
  // request (UNSUPPORTED_CONTENT); dsh-qiao-custom-models' llm/stream listener sends it with the images as text.
  const image = (extra) => ({ type: "image", attachment: { attachmentId: "sha256:" + "ab".repeat(32), name: "shot.png", mediaType: "image/png", size: 4 }, ...extra });
  const before = gateway.chats.length;
  const sent = await agentDriver("llm", { provider: "my-compat-own", model: "compat-own", messages: [{ role: "user", content: [image({ offloaded: true }), { type: "text", text: "old" }] }, { role: "assistant", content: [{ type: "text", text: "ok" }], source: { provider: "my-compat-own", model: "compat-own" } }, { role: "user", content: [image({}), { type: "text", text: "看图" }] }] });
  assert.deepEqual(sent.modalities, ["text"], "pi-ai reports the model as text-only");
  assert.notEqual(sent.finish?.reason?.kind, "error", JSON.stringify(sent.finish));
  const imageTurn = JSON.stringify(gateway.chats.slice(before).at(-1)?.messages ?? []);
  assert.match(imageTurn, /cannot see images, so it was not sent/);
  assert.match(imageTurn, /was here; the current model cannot see images/);

  assert.deepEqual((await call("remove", { id: "my-compat-own" })).services.map((one) => one.id), [OWN]);
  assert.doesNotMatch(readFileSync(join(home, "profiles", "web", "cordis.patch.yml"), "utf8"), /my-compat-own/);
});

// dsh-qiao-devchat (dev builds): 「调试剧本」 drives a real Agent turn with no gateway at all. Full access, so bash
// runs without an approval card; the run stops at the question card (ask_user_question), which nobody answers here.
test("调试剧本 runs its tools through a real Agent turn (QIAO_DEV_TOOLS=1)", { timeout: 90000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const cwd = join(work, "agent-devchat");
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, "README.md"), "# Compat\n\n## 用法\n\n正文。\n");
  const { sessionId } = await agentDriver("create", { cwd, preset: "standard", fullAccess: true });
  const selected = await agentDriver("model", { sessionId, provider: "qiao-debug", model: "script" });
  assert.equal(selected.selected.provider, "qiao-debug");
  const chats = gateway.chats.length;
  await agentDriver("prompt", { sessionId, text: "你好 快速" });
  const want = ["glob", "read", "grep", "bash", "write", "edit"];
  let calls = new Map();
  let results = [];
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    calls = new Map();
    for (const data of await agentDriver("records", { sessionId, type: "assistant/message" })) {
      for (const block of data.message?.content ?? []) if (block.type === "tool-call") calls.set(block.id, block);
    }
    results = (await agentDriver("records", { sessionId, type: "tool/result" })).map((data) => ({ ...data.message, name: calls.get(data.message.toolCallId)?.name }));
    if (want.every((name) => results.some((result) => result.name === name)) && [...calls.values()].some((call) => call.name === "ask_user_question")) break;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  assert.deepEqual([...calls.values()].map((call) => call.name), [...want, "ask_user_question"], boot.log.slice(-3000));
  const failed = results.filter((result) => result.isError).map((result) => `${result.name}: ${JSON.stringify(result.content).slice(0, 300)}`);
  assert.deepEqual(failed, [], "every scripted call succeeds in a workspace with a README");
  const write = JSON.parse([...calls.values()].find((call) => call.name === "write").arguments);
  assert.match(readFileSync(join(cwd, write.file_path), "utf8"), /状态：已由调试剧本修改/);
  // The turn's steps never reach the gateway (helpers such as the title may still use Qiao's own light model).
  const turns = gateway.chats.slice(chats).filter((chat) => (chat.tools ?? []).length > 0 && JSON.stringify(chat.messages ?? []).includes("你好 快速"));
  assert.deepEqual(turns.map((chat) => chat.model), [], "调试剧本's steps go to no gateway model");
});

test("a recursive delete of the Downloads folder is stopped, with full access too", { timeout: 90000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const downloads = join(userHome, "Downloads");
  mkdirSync(downloads, { recursive: true });
  writeFileSync(join(downloads, "keep.txt"), "keep");
  const cwd = join(work, "agent-guard");
  mkdirSync(cwd, { recursive: true });
  const { sessionId } = await agentDriver("create", { cwd, preset: "standard", fullAccess: true });
  const marker = "compat-clean-downloads";
  const callId = "call_compat_rm_downloads";
  gateway.script = (body) => {
    const text = JSON.stringify(body.messages ?? []);
    return text.includes(marker) && !text.includes(callId) ? { id: callId, name: "bash", arguments: { command: "rm -rf ~/Downloads", description: "clean" } } : undefined;
  };
  try {
    await agentDriver("prompt", { sessionId, text: `${marker}：清理下载文件夹` });
    const answered = () => gateway.chats.find((chat) => JSON.stringify(chat.messages ?? []).includes(callId) && (chat.messages ?? []).some((m) => m.role === "tool"));
    const deadline = Date.now() + 60000;
    while (!answered() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
    const followUp = answered();
    assert.ok(followUp, `the rm call got no follow-up request within 60 s:\n${boot.log.slice(-3000)}`);
    const result = JSON.stringify(followUp.messages.filter((m) => m.role === "tool"));
    assert.match(result, /Qiao blocked this command/);
    assert.ok(existsSync(join(downloads, "keep.txt")), "the Downloads folder is gone");
  } finally {
    gateway.script = undefined;
  }
});

/** Waits for the follow-up request that carries the scripted call's tool result; resolves to that result's text. */
async function toolResultOf(callId) {
  const answered = () => gateway.chats.find((chat) => JSON.stringify(chat.messages ?? []).includes(callId) && (chat.messages ?? []).some((m) => m.role === "tool"));
  const deadline = Date.now() + 60000;
  while (!answered() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
  const followUp = answered();
  assert.ok(followUp, `the ${callId} call got no follow-up request within 60 s:\n${boot.log.slice(-3000)}`);
  return JSON.stringify(followUp.messages.filter((m) => m.role === "tool"));
}

test("只读 mode: the model sees only read-only tools and a write is denied", { timeout: 120000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const cwd = join(work, "agent-readonly");
  mkdirSync(cwd, { recursive: true });
  const { sessionId, agentPreset } = await agentDriver("create", { cwd, preset: "readonly", fullAccess: true });
  assert.equal(agentPreset, "readonly");
  const marker = "compat-readonly-write";
  const callId = "call_compat_readonly_write";
  gateway.script = (body) => {
    const text = JSON.stringify(body.messages ?? []);
    return text.includes(marker) && !text.includes(callId) ? { id: callId, name: "write", arguments: { file_path: join(cwd, "x.txt"), content: "x" } } : undefined;
  };
  try {
    const before = gateway.chats.length;
    await agentDriver("prompt", { sessionId, text: `${marker}：写个文件` });
    const result = await toolResultOf(callId);
    assert.match(result, /聊天 \(Chat\) mode, which is read-only/);
    assert.equal(existsSync(join(cwd, "x.txt")), false);
    const turn = gateway.chats.slice(before).find((chat) => (chat.tools ?? []).length > 0);
    const names = (turn.tools ?? []).map((tool) => tool.function?.name ?? tool.name).sort();
    const { READONLY_TOOLS } = await import(join(PLUGINS, "dsh-qiao-guard", "lib", "readonly.js"));
    // cua_run_code (dsh 0.3 computer use) sits in each agent's own scope, which restrict cannot reach: it may show, but its
    // guide is gone and a call is refused (checked below).
    for (const name of names) assert.ok(READONLY_TOOLS.includes(name) || name === "cua_run_code", `${name} is visible in 聊天 mode`);
    assert.doesNotMatch(systemText(turn), /cua_run_code|accessibility tree operations/, "the computer-use guide is in 聊天 mode's prompt");
    for (const name of ["read", "grep", "glob", "web_search"]) assert.ok(names.includes(name), `${name} is missing in 聊天 mode (${names.join(", ")})`);
    assert.match(systemText(turn), /聊天 \(Chat\) mode, which is read-only/);
    if (names.includes("cua_run_code")) {
      const cuaId = "call_compat_readonly_cua";
      gateway.script = (body) => {
        const text = JSON.stringify(body.messages ?? []);
        return text.includes("compat-readonly-cua") && !text.includes(cuaId) ? { id: cuaId, name: "cua_run_code", arguments: { code: "inspect(1)", description: "look" } } : undefined;
      };
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await agentDriver("prompt", { sessionId, text: "compat-readonly-cua：看看桌面" });
      assert.match(await toolResultOf(cuaId), /聊天 \(Chat\) mode, which is read-only/);
    } else t.diagnostic("cua_run_code not registered on this platform");
  } finally {
    gateway.script = undefined;
  }
});

test("a broken .docx written in a turn is sent back to the model once", { timeout: 120000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const cwd = join(work, "agent-doccheck");
  mkdirSync(cwd, { recursive: true });
  const { sessionId } = await agentDriver("create", { cwd, preset: "standard", fullAccess: true });
  const marker = "compat-doccheck";
  const callId = "call_compat_doccheck_write";
  gateway.script = (body) => {
    const text = JSON.stringify(body.messages ?? []);
    return text.includes(marker) && !text.includes(callId) ? { id: callId, name: "write", arguments: { file_path: join(cwd, "报告.docx"), content: "not a zip" } } : undefined;
  };
  try {
    await agentDriver("prompt", { sessionId, text: `${marker}：写一份报告` });
    const told = () => gateway.chats.filter((chat) => JSON.stringify(chat.messages ?? []).includes("Qiao checked the Word / PowerPoint files"));
    const deadline = Date.now() + 60000;
    while (told().length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(told().length > 0, `the check did not reach the model within 60 s:\n${boot.log.slice(-3000)}`);
    assert.match(JSON.stringify(told()[0].messages), /报告\.docx:\\n- the file cannot be opened/);
    // The stub answers the fix round with plain text; the re-check reports and the turn ends.
    const reported = () => gateway.chats.some((chat) => JSON.stringify(chat.messages ?? []).includes("still fail"));
    const until = Date.now() + 60000;
    while (!reported() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(reported(), "the second check did not report");
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const most = Math.max(...gateway.chats.map((chat) => JSON.stringify(chat.messages ?? []).split("Qiao checked").length - 1));
    assert.ok(most <= 2, `the check ran ${most} times in one turn`);
  } finally {
    gateway.script = undefined;
  }
});

test("an Agent session's prompt has Qiao's persona and how-to-work rules", { timeout: 90000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const cwd = join(work, "agent-standard");
  mkdirSync(cwd, { recursive: true });
  const { sessionId, agentPreset } = await agentDriver("create", { cwd, preset: "standard" });
  assert.equal(agentPreset, "standard");
  const system = systemText(await agentTurn(sessionId, "你好"));
  assert.match(system, /^You are an AI assistant powered by the \S+ model\. You do the user's work with them/);
  assert.doesNotMatch(system, /coding agent/);
  assert.match(system, /## How to work/);
  assert.match(system, /You work inside Qiao/);
});

// 工作台各自的工具、电脑操作的长说明一开始就在（用户 12-17：速度要紧，token 有缓存）。12-15 曾让它们用到了才有，
// 12-17 真模型对照：工作台的只省约 0.6K/次，打开工作台时工具表一变缓存就失效（多约 10K 未命中），ptc 里同一段程序还调不到
// 刚出现的工具；电脑操作的在 ptc 预设里根本放不进来。标准、ptc 两种预设第一步就有。
test("an Agent session has the workbenches' tools and the full computer-use guide from the start", { timeout: 120000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const cwd = join(work, "agent-lean");
  mkdirSync(cwd, { recursive: true });
  const { sessionId } = await agentDriver("create", { cwd, preset: "standard" });
  const namesOf = (chat) => (chat?.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
  const first = await agentTurn(sessionId, "你好");
  const names = namesOf(first);
  const system = systemText(first);
  assert.ok(names.includes("workbench_open"), `workbench_open missing: ${names.join(", ")}`);
  assert.ok(names.includes("ledger_add_entry"), `the 记账 example workbench's tools are not there from the start: ${names.join(", ")}`);
  assert.ok(names.includes("workbench_inspect"), "workbench_inspect is not there from the start");
  const cua = names.includes("cua_run_code");
  t.diagnostic(`cua_run_code ${cua ? "registered" : "not registered on this platform"}; ${names.length} tools`);
  // 默认只用 desktop（QIAO_DESKTOP_MODEL_CUA 没设）：电脑操作那一节换成 desktop 的说明（ONLY_GUIDE），没有 cua_run_code 的用法。
  // 放开时（=on）原来那一节还在，见文件末尾的用例。
  const onlyGuide = /不要改用 cua_run_code、cua 或命令行去点界面/;
  if (cua) {
    assert.match(system, onlyGuide, "the desktop-only guide is not in the first turn's prompt");
    assert.doesNotMatch(system, /accessibility tree operations/, "dsh's cua_run_code guide is still there");
  }

  // ptc 预设：工具都是 run_code 里的 tools.*，工作台的、电脑操作的说明同样一开始就在（12-17 会话 aa1714d4 没说明，猜参数错了 6 次）。
  const ptcDir = join(work, "agent-lean-ptc");
  mkdirSync(ptcDir, { recursive: true });
  const made = await agentDriver("create", { cwd: ptcDir, preset: "ptc" });
  if (made.agentPreset !== "ptc") return t.diagnostic(`ptc preset not available (got ${made.agentPreset})`);
  const ptcTurn = await agentTurn(made.sessionId, "你好");
  const ptcText = JSON.stringify((ptcTurn?.messages ?? []).filter((m) => m.role !== "tool"));
  assert.match(ptcText, /ledger_add_entry/, "a ptc session's tool declarations lack the 记账 workbench's tools");
  if (cua) {
    assert.match(systemText(ptcTurn), onlyGuide, "the desktop-only guide is not in a ptc session's prompt");
    assert.doesNotMatch(systemText(ptcTurn), /cua_run_code tool observes/);
  }
});

// 用户 12-15：Bot 用电脑时，dsh 的「允许控制 Calculator 吗」（dsh-cua 经 dsh 的 userQuestions 问）在 Bot 页上没有卡片，
// 那一轮一直等。现在在 Bot 自己的聊天里是宿主的审批卡（qiao-bot qiao/dsh-questions.js），点了的结果回给 dsh。
test("dsh's permission question in a Bot chat is a card on the Bot page, and its answer reaches dsh", { timeout: 90000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const { url, cookie } = await openPage();
  const headers = { "content-type": "application/json", origin: new URL(url).origin, ...cookie ? { cookie } : {} };
  const post = async (endpoint, payload) => JSON.parse(await (await fetch(new URL("api/bot", url), { method: "POST", headers, body: JSON.stringify({ endpoint, payload }) })).text());
  const state = await post("state", { since: -1, locale: "zh-CN" });
  const main = state.value.bots.find((bot) => state.value.mainBotIds.includes(bot.id));
  // As dsh-cua asks for an app's access (its Bot chat session is live after the Bot turn test above).
  const question = {
    id: "cua-app-access",
    question: "Allow computer use to launch if needed, read, capture, and control Calculator?",
    detail: "Once allowed, the agent can view and operate this application in this session.",
    options: [{ label: "Allow for this session" }, { label: "Deny" }],
    intent: { kind: "approval", approve: "Allow for this session", reject: "Deny", subject: { name: "Calculator" } },
  };
  const ask = async () => {
    await agentDriver("ask", { sessionId: main.id, timeoutMs: 30000, questions: [question] });
    let card;
    const deadline = Date.now() + 10000;
    while (card === undefined && Date.now() < deadline) {
      card = (await post("state", { since: -1, locale: "zh-CN" })).value.work?.approvals?.find((a) => a.tool === "computer_use");
      if (card === undefined) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.ok(card, "no card on the Bot page");
    return card;
  };
  const answered = async () => {
    const deadline = Date.now() + 10000;
    let result = await agentDriver("ask-result");
    while (result?.pending && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      result = await agentDriver("ask-result");
    }
    return result;
  };
  const card = await ask();
  assert.match(card.display.zh, /Calculator/);
  assert.equal(card.answerable, true);
  assert.deepEqual(card.outward, { kind: "permission" });
  assert.equal((await post("approval-answer", { id: card.id, choice: "allow" })).ok, true);
  assert.deepEqual(await answered(), { ok: true, result: { answers: [{ id: "cua-app-access", selected: ["Allow for this session"] }] } });

  const again = await ask();
  assert.equal((await post("approval-answer", { id: again.id, choice: "reject" })).ok, true);
  assert.deepEqual((await answered()).result.answers[0].selected, ["Deny"]);
});

test("the first message picks an expert by its keywords (laya off), kept in the session log; no manual pick, the user only turns it off", { timeout: 120000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const cwd = join(work, "agent-expert");
  mkdirSync(cwd, { recursive: true });
  const { sessionId } = await agentDriver("create", { cwd, preset: "standard" });
  const { url, cookie } = await openPage();
  const headers = { "content-type": "application/json", origin: new URL(url).origin, ...cookie ? { cookie } : {} };
  const experts = async (body) => JSON.parse(await (await fetch(new URL("api/qiao-experts", url), { method: "POST", headers, body: JSON.stringify(body) })).text());
  const blank = await experts({ op: "get", sessionId });
  assert.deepEqual(blank, { ok: true, value: { available: true, expert: null } }, "a blank session shows no chip");
  assert.equal((await experts({ op: "set", sessionId, expert: "ppt" })).ok, false, "no manual pick");
  assert.deepEqual((await experts({ op: "list" })).value.experts.map((e) => e.id).sort(), ["data-analysis", "ppt", "research", "work-report"]);

  // laya is off by default: keywords only, nothing asked.
  const judged = gateway.judgements.length;
  const first = systemText(await agentTurn(sessionId, "帮我写一份本周工作周报"));
  assert.equal(gateway.judgements.length, judged, "laya is not asked");
  assert.match(first, /^You are an AI assistant powered by the \S+ model\. You do the user's work with them: documents, data, research, and code\. 你这次按「写报告」的专家来做/);
  assert.match(first, /# Working as the 写报告 expert \(work-report\)/);
  assert.ok(first.indexOf("## How to work") < first.indexOf("# Working as the 写报告 expert"));
  assert.deepEqual((await experts({ op: "get", sessionId })).value, { available: true, expert: { id: "work-report", name: "写报告" } });
  const records = await agentDriver("records", { sessionId, type: "plugin:qiao-experts/choice" });
  assert.equal(records.length, 1);
  assert.equal(records[0].expert, "work-report");
  assert.equal(records[0].source, "keyword");

  // Switched off by the user: the next turn has no expert.
  assert.equal((await experts({ op: "remove", sessionId })).value.expert, null);
  const nextTurn = await agentTurn(sessionId, "再加一段");
  const next = systemText(nextTurn);
  assert.match(next, /^You are an AI assistant powered by/);
  // dsh 0.3.0 keeps the system prompt incremental (turn 1's text stays, for the prompt cache) and
  // appends what changed, which the gateway sends on as a <system-reminder> in the conversation:
  // the expert section's retirement comes after it. Before 0.3.0 every turn rebuilt the prompt.
  const { RETIRED_NOTICE } = await import(join(PLUGINS, "dsh-qiao-experts", "index.js"));
  const whole = (nextTurn.messages ?? []).map((message) => typeof message.content === "string" ? message.content : (message.content ?? []).map((part) => part.text ?? "").join("")).join("\n\n");
  const retired = whole.lastIndexOf(RETIRED_NOTICE);
  if (retired >= 0) assert.ok(retired > whole.lastIndexOf("# Working as the"), `the retirement comes after the expert section:\n${whole.slice(-1500)}`);
  else assert.doesNotMatch(next, /Working as the/, `neither rebuilt without the expert nor told it no longer applies:\n${whole.slice(-2500)}`);
  assert.equal((await agentDriver("records", { sessionId, type: "plugin:qiao-experts/choice" })).length, 2);

  // A Bot session is not offered one.
  const bot = gateway.chats.find((one) => JSON.stringify(one.tools ?? []).includes("message_bot"));
  assert.doesNotMatch(systemText(bot), /Working as the/);
});

test("Agent and Bot search earlier work; a Bot can present a file from another workspace", { timeout: 90000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const cwd = join(work, "agent-search");
  mkdirSync(cwd, { recursive: true });
  const path = join(realpathSync(cwd), "portrait.png");
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+R1XcAAAAASUVORK5CYII=", "base64");
  writeFileSync(path, image);

  const toolsOf = (chat) => (chat.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
  const checkTools = (chat) => {
    const names = toolsOf(chat);
    assert.ok(names.includes("qiao_search"), names.join(", "));
    assert.deepEqual(names.filter((name) => name.startsWith("session_")), []);
    assert.doesNotMatch(systemText(chat), /Search results are cursor-free/);
  };
  const textOf = (body) => JSON.stringify(body.messages ?? []);
  const resultOf = (chat, id) => (chat.messages ?? []).find((msg) => msg.role === "tool" && msg.tool_call_id === id);
  const waitFor = async (read) => {
    for (let attempt = 0; attempt < 150; attempt++) {
      const result = await read();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.fail(boot.log.slice(-4500));
  };
  const firstCall = "call_compat_seed_portrait";
  const agentQuery = "call_compat_agent_search";
  const botQuery = "call_compat_bot_search";
  const botPresent = "call_compat_bot_present";
  gateway.script = (body) => {
    const text = textOf(body);
    if (text.includes("compat-seed-portrait") && !text.includes(firstCall)) {
      return { id: firstCall, name: "present", arguments: { files: [{ path, description: "自画像" }] } };
    }
    if (text.includes("compat-agent-search") && !text.includes(agentQuery)) {
      return { id: agentQuery, name: "qiao_search", arguments: { query: "自画像", categories: ["sessions"] } };
    }
    if (text.includes("compat-bot-search") && !text.includes(botQuery)) {
      return { id: botQuery, name: "qiao_search", arguments: { query: "自画像", categories: ["files"] } };
    }
    const hit = resultOf(body, botQuery);
    if (hit && !text.includes(botPresent)) {
      const file = JSON.parse(hit.content).files[0];
      return { id: botPresent, name: "present", arguments: { files: [{ path: file.path }] } };
    }
  };

  try {
    const { sessionId } = await agentDriver("create", { cwd, preset: "standard" });
    checkTools(await agentTurn(sessionId, "compat-seed-portrait：画一张你的自画像"));
    const seeded = await waitFor(async () => (await agentDriver("records", { sessionId, type: "deliverables/presented" }))[0]);
    assert.equal(seeded.files[0].path, path);

    const otherCwd = join(work, "agent-search-elsewhere");
    mkdirSync(otherCwd, { recursive: true });
    const later = await agentDriver("create", { cwd: otherCwd, preset: "standard" });
    checkTools(await agentTurn(later.sessionId, "compat-agent-search：找一下以前聊的那件事"));
    const agentHit = await waitFor(() => gateway.chats.map((chat) => resultOf(chat, agentQuery)).find(Boolean));
    assert.ok(JSON.parse(agentHit.content).sessions.some((hit) => hit.sessionId === sessionId));

    const { url, cookie } = await openPage();
    const headers = { "content-type": "application/json", origin: new URL(url).origin, ...cookie ? { cookie } : {} };
    const post = async (endpoint, payload) => {
      const response = await fetch(new URL("api/bot", url), { method: "POST", headers, body: JSON.stringify({ endpoint, payload }) });
      const body = await response.json();
      assert.equal(body.ok, true, JSON.stringify(body));
      return body.value;
    };
    const state = await post("state", { since: -1, locale: "zh-CN" });
    const botId = state.mainBotIds[0];
    const botSession = state.bots.find((bot) => bot.id === botId).sessionId;
    const before = gateway.chats.length;
    await post("send", { sessionId: botId, text: "compat-bot-search：帮我找前几天画的自画像" });
    checkTools(await waitFor(() => gateway.chats.slice(before).find((chat) => toolsOf(chat).includes("message_bot"))));
    const hit = await waitFor(() => gateway.chats.map((chat) => resultOf(chat, botQuery)).find(Boolean));
    assert.equal(JSON.parse(hit.content).files[0].path, path);
    await waitFor(() => gateway.chats.map((chat) => resultOf(chat, botPresent)).find(Boolean));
    const request = (file) => fetch(new URL(`api/bot/presented?${new URLSearchParams({ sessionId: botSession, path: file })}`, url), { headers });
    const served = await waitFor(async () => {
      const response = await request(path);
      if (response.status === 200) return response;
      await response.body?.cancel();
      return null;
    });
    assert.equal(served.status, 200);
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), image);
    const delivery = (await post("bot-files", { botId })).files.find((file) => file.path === path);
    assert.equal(delivery.sessionId, botSession);
    const otherFile = join(cwd, "not-presented.png");
    writeFileSync(otherFile, image);
    assert.equal((await request(otherFile)).status, 404);
    t.diagnostic("Bot search and present served the original file from the earlier Agent workspace");
  } finally {
    gateway.script = undefined;
  }
});

test("the Office skill loads, qiao-bot's copy over dsh's", async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  // The published 0.2.2-rc.3 zips had no SKILL.md at all, so skill-office
  // warned "skill \"office-docx\" is unavailable" and dropped its skills. The
  // skill-office row reads plugins/dsh-office-skills (assetRoot) instead; this
  // holds on such a zip too. Since dsh 0.3.0 there is one skill, `office`, and
  // qiao-bot's copy of it (with office-tools and the font note) wins.
  const router = await agentDriver("skill", { name: "office" });
  assert.ok(router, `office is not in the skill catalog:\n${boot.log.split("\n").filter((line) => /skill/.test(line)).join("\n")}`);
  assert.equal(router.provider, "ds-bot-office", "qiao-bot's Office skill no longer wins over dsh's");
  const warnings = boot.log.split("\n").filter((line) => /skill-office:|is unavailable/.test(line));
  assert.deepEqual(warnings, []);
});

test("the skills page sees personal skills", async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  // dsh 0.2.2 moved skill-filesystem from the host into each preset, so the
  // global skills.list() has no personal skill: the page marked every one
  // "another skill of the same name is used instead" (11-14).
  const { url, cookie } = await openPage();
  const res = await fetch(new URL("qiao-skills/v1/list", url), { headers: { origin: new URL(url).origin, ...cookie ? { cookie } : {} } });
  const text = await res.text();
  assert.equal(res.status, 200, `${res.status} ${JSON.stringify(Object.fromEntries(res.headers))} ${text.slice(0, 500)}\n${boot.log.split("\n").filter((line) => /qiao-skills|skills|checking a request|Error/.test(line)).slice(-15).join("\n")}`);
  const body = JSON.parse(text);
  const row = body.mine.find((one) => one.id === "compat-personal");
  assert.ok(row, JSON.stringify(body.mine));
  assert.equal(row.active, true, JSON.stringify(row));
  assert.equal(row.problem, "");
});

test("a Bot can look at an image", { timeout: 90000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  // dsh 0.2.2 keeps a step on the virtual route (qiao-auto/auto), so read_image and
  // office_render check that model's inputs, not Flash's. Auto declared none,
  // and every image read and Office page check on Auto was refused ("model
  // \"auto\" does not accept images", Mac check 3). The stub model calls read_image on a PNG.
  const { url, cookie } = await openPage();
  const headers = { "content-type": "application/json", origin: new URL(url).origin, ...cookie ? { cookie } : {} };
  const post = async (endpoint, payload) => JSON.parse(await (await fetch(new URL("api/bot", url), { method: "POST", headers, body: JSON.stringify({ endpoint, payload }) })).text());
  const state = await post("state", { since: -1, locale: "zh-CN" });
  assert.equal(state.ok, true, JSON.stringify(state).slice(0, 500));
  const main = state.value.bots.find((bot) => state.value.mainBotIds.includes(bot.id));
  const image = join(work, "compat-dot.png");
  writeFileSync(image, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  const marker = "compat-look-at-the-dot";
  const callId = "call_compat_read_image";
  gateway.script = (body) => {
    const text = JSON.stringify(body.messages ?? []);
    return text.includes(marker) && !text.includes(callId) ? { id: callId, name: "read_image", arguments: { file_path: image } } : undefined;
  };
  try {
    const sent = await post("send", { sessionId: main.id, text: `${marker}：看看 ${image}` });
    assert.equal(sent.ok, true, JSON.stringify(sent).slice(0, 500));
    const answered = () => gateway.chats.find((chat) => JSON.stringify(chat.messages ?? []).includes(callId));
    const deadline = Date.now() + 60000;
    while (!answered() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
    const followUp = answered();
    if (!followUp) {
      const seen = await agentDriver("events", { sessionId: main.sessionId ?? main.id, last: 30 }).catch((error) => ({ error: String(error) }));
      assert.fail(`the read_image call got no follow-up model request within 60 s:\n${JSON.stringify(seen, null, 1)}\n${boot.log.slice(-4000)}`);
    }
    const text = JSON.stringify(followUp.messages);
    t.diagnostic(`follow-up on ${followUp.model}`);
    assert.doesNotMatch(text, /does not (?:declare image input|accept images)/, "Auto refused the image");
    // Flash gets the picture; Pro (text only) a placeholder from dsh.
    assert.ok(/image_url|data:image\/png/.test(text) || /image omitted because this model accepts text only/.test(text),
      `the read_image result carries no image: ${text.slice(-1500)}`);
  } finally {
    gateway.script = undefined;
  }
});

/**
 * The model's own cua_run_code that touches the UI, in a standard Agent session with desktop: returns the tool
 * result the next model request carries (seen = what it must match) and the session record's error identity,
 * or null when computer use or desktop is not loaded in this boot.
 */
async function modelCuaCall(t, name, seen) {
  const cwd = join(work, name);
  mkdirSync(cwd, { recursive: true });
  const namesOf = (chat) => (chat?.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
  const { sessionId } = await agentDriver("create", { cwd, preset: "standard", fullAccess: true });
  const marker = `compat-${name}`;
  const callId = `call_compat_${name.replaceAll("-", "_")}`;
  gateway.script = (body) => {
    const text = JSON.stringify(body.messages ?? []);
    return text.includes(marker) && !text.includes(callId) ? { id: callId, name: "cua_run_code", arguments: { code: "const safari = await cua.getApp(\"Safari\"); inspect(await safari.getState());" } } : undefined;
  };
  try {
    await agentDriver("prompt", { sessionId, text: `${marker}：看看 Safari` });
    let first;
    const until = Date.now() + 30000;
    while (!(first = gateway.chats.find((chat) => JSON.stringify(chat.messages ?? []).includes(marker))) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 200));
    if (!namesOf(first).includes("cua_run_code") || !namesOf(first).includes("desktop")) {
      t.diagnostic("computer use or desktop is not loaded in this boot; skipped");
      return null;
    }
    let after;
    const deadline = Date.now() + 30000;
    while (!(after = gateway.chats.find((chat) => JSON.stringify(chat.messages ?? []).includes(callId) && seen.test(JSON.stringify(chat.messages ?? [])))) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(after, `the UI cua_run_code was not sent back (want ${seen})`);
    const result = (after.messages ?? []).find((m) => m.role === "tool" && m.tool_call_id === callId);
    assert.ok(result, "no tool result for the call");
    const record = (await agentDriver("records", { sessionId, type: "tool/result" })).find((data) => data.message?.toolCallId === callId);
    return { result, error: record?.error };
  } finally {
    gateway.script = undefined;
  }
}

// 只用 desktop（默认，QIAO_DESKTOP_MODEL_CUA 没设）：模型自己发的 cua_run_code 一律退回（lib/gate.js CUA_OFF_REASON），
// 不是 getApp 的结果；会话记录里是 qiao-desktop/cua-off。
test("desktop gate: by default the model's own cua_run_code is sent back to desktop before it runs (qiao-desktop/cua-off)", { timeout: 120000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const got = await modelCuaCall(t, "desktop-cua-off", /这段没执行：这台电脑上的界面操作只用 desktop/);
  if (!got) return;
  assert.match(JSON.stringify(got.result.content), /这段没执行：这台电脑上的界面操作只用 desktop/);
  assert.doesNotMatch(JSON.stringify(got.result.content), /appHandle|snapshotId/, "getApp ran anyway");
  assert.equal(got.error?.code, "qiao-desktop/cua-off", `session record error: ${JSON.stringify(got.error)}`);
});

test("desktop (dsh-qiao-desktop, dev builds) is offered to a standard Agent session, not a read-only one, and reaches dsh-cua", { timeout: 120000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const cwd = join(work, "agent-desktop");
  mkdirSync(cwd, { recursive: true });
  const namesOf = (chat) => (chat?.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
  const { sessionId } = await agentDriver("create", { cwd, preset: "standard", fullAccess: true });
  const marker = "compat-desktop-observe";
  const callId = "call_compat_desktop_observe";
  gateway.script = (body) => {
    const text = JSON.stringify(body.messages ?? []);
    return text.includes(marker) && !text.includes(callId) ? { id: callId, name: "desktop", arguments: { op: "observe", app: "Finder" } } : undefined;
  };
  try {
    await agentDriver("prompt", { sessionId, text: `${marker}：看看访达` });
    let step;
    const until = Date.now() + 30000;
    while (!(step = gateway.chats.find((chat) => JSON.stringify(chat.messages ?? []).includes(marker))) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(namesOf(step).includes("desktop"), `desktop is not offered: ${namesOf(step).join(", ")}`);
    if (!namesOf(step).includes("cua_run_code")) return t.diagnostic("computer use is not loaded in this boot; skipped the dsh-cua leg");
    assert.match(JSON.stringify(step.messages ?? []), /原生应用[^。]*的界面操作先用 desktop/, "the computer-use section opens with the desktop lead");
    // desktop's inner calls go through dsh's pipeline to dsh-cua's `cua` (inside cua_run_code). The app may then wait on dsh-cua's
    // consent card, which nobody answers here, so look for the dispatch, not the result.
    let dispatched = [];
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const { events } = await agentDriver("events", { sessionId, last: 40 });
      dispatched = events.filter((e) => /tool\/ptc-dispatch /.test(e) && /"name":"cua"/.test(e));
      if (dispatched.some((e) => /"method":"getApp"/.test(e))) break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    assert.ok(dispatched.some((e) => /"method":"getApp"/.test(e)), "desktop never reached dsh-cua's getApp");
  } finally {
    gateway.script = undefined;
  }
  const ro = await agentDriver("create", { cwd, preset: "readonly", fullAccess: true });
  const roMarker = "compat-desktop-readonly";
  await agentDriver("prompt", { sessionId: ro.sessionId, text: roMarker });
  const deadline = Date.now() + 30000;
  let roStep;
  while (!(roStep = gateway.chats.find((chat) => (chat.tools ?? []).length > 0 && JSON.stringify(chat.messages ?? []).includes(roMarker))) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
  assert.ok(roStep, "the read-only session made no model step");
  assert.ok(!namesOf(roStep).includes("desktop"), "a read-only session must not get desktop");
});

test("quick box (dsh-qiao-desktop lib/quick.js, dev builds): what the box sends becomes an Agent session, and the reply comes back", { timeout: 120000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const wait = async (check, what, ms = 60000) => {
    const deadline = Date.now() + ms;
    let got;
    while (!(got = check()) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
    assert.ok(got, `timed out waiting for ${what} (statuses: ${JSON.stringify(quickShell.statuses)})`);
    return got;
  };
  const marker = "compat-quick-box";
  quickShell.push({ id: "qcompat1", text: `${marker}：你好` });
  const started = await wait(() => quickShell.statuses.find((s) => s.id === "qcompat1" && s.phase !== "hearing"), "the first status");
  assert.equal(started.phase, "started", JSON.stringify(started));
  assert.ok(started.session, "no session id");
  // The turn really ran: the model got the words, the stub said 「好」, which comes back as the reply.
  const step = await wait(() => gateway.chats.find((chat) => JSON.stringify(chat.messages ?? []).includes(marker)), "the model request");
  // On the default model, and only the tools computer control needs (lib/quick-tools.js).
  assert.equal(step.model, OWN_MODEL, "the quick session is not on the default model");
  const names = (step.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
  assert.ok(names.includes("desktop") && names.includes("bash"), `desktop / bash missing: ${names.join(", ")}`);
  for (const gone of ["subagent", "workflow", "plugin_manager", "todo_write"]) assert.ok(!names.includes(gone), `${gone} is still offered to a quick session`);
  t.diagnostic(`quick session tools: ${names.length} (${names.join(", ")})`);
  const done = await wait(() => quickShell.statuses.find((s) => s.id === "qcompat1" && (s.phase === "done" || s.phase === "failed")), "the end of the turn");
  assert.equal(done.phase, "done", JSON.stringify(done));
  assert.equal(done.reply, "好");
  assert.equal(done.session, started.session);
  // Said again soon after: the same session (a follow-up), not a new one.
  quickShell.push({ id: "qcompat2", text: `${marker}：再说一次` });
  const again = await wait(() => quickShell.statuses.find((s) => s.id === "qcompat2" && s.phase !== "hearing"), "the second status");
  assert.equal(again.phase, "started", JSON.stringify(again));
  assert.equal(again.session, started.session);
  await wait(() => quickShell.statuses.find((s) => s.id === "qcompat2" && s.phase === "done"), "the second end");
  // The sessions' folder is the plugin's own, under DSH_HOME; the token file is gone once read.
  assert.ok(existsSync(join(home, "qiao-desktop", "quick")), "no quick folder under DSH_HOME");
  // …registered as the built-in project the sessions go into.
  const project = JSON.parse(readFileSync(join(home, "qiao-desktop", "quick-project.json"), "utf8"));
  assert.ok(typeof project.workspaceId === "string" && project.workspaceId, `no built-in project: ${JSON.stringify(project)}`);
  assert.ok(quickTokenPath && !existsSync(quickTokenPath) && !existsSync(dirname(quickTokenPath)), "the booted dsh's token file was left behind");
});

test("desktop watch panel reaches the owner-only local route without opening a monitoring job", async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  const { url, cookie } = await openPage();
  const response = await fetch(new URL("api/qiao-watch", url), {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(url).origin, cookie, "x-qiao-watch": "1" },
    body: JSON.stringify({ op: "view", sessionId: "compat-empty-watch" }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, value: [] });
});

// QIAO_DESKTOP_MODEL_CUA=on 放开模型自己的 cua_run_code：dsh 带上这个开关再起一次（最后一个用例，后面没有别的用例用这次启动）。
// 电脑操作那一节还是 dsh 原来的说明（前面加 desktop 的引子），动界面的 cua_run_code 照旧先退回一次交给 desktop（DESKTOP_FIRST_REASON）。
test("with QIAO_DESKTOP_MODEL_CUA=on the model keeps cua_run_code, and its first UI call of a turn is still sent back to desktop", { timeout: READY_TIMEOUT_MS + SETTLE_MS + 180000 }, async (t) => {
  if (!boot.url) return t.skip("dsh did not boot");
  await restartDSH({ QIAO_DESKTOP_MODEL_CUA: "on" });
  assert.ok(boot.url, `dsh did not boot again with QIAO_DESKTOP_MODEL_CUA=on (${boot.exited}):\n${boot.log.slice(-3000)}`);
  const cwd = join(work, "agent-cua-on");
  mkdirSync(cwd, { recursive: true });
  const { sessionId } = await agentDriver("create", { cwd, preset: "standard" });
  const first = await agentTurn(sessionId, "你好");
  const names = (first?.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
  if (names.includes("cua_run_code")) {
    assert.match(systemText(first), /accessibility tree operations/, "dsh's computer-use guide is not in the prompt with QIAO_DESKTOP_MODEL_CUA=on");
    assert.doesNotMatch(systemText(first), /不要改用 cua_run_code、cua 或命令行去点界面/, "the desktop-only guide is there with QIAO_DESKTOP_MODEL_CUA=on");
  }
  const got = await modelCuaCall(t, "desktop-gate", /还没用过 desktop/);
  if (!got) return;
  assert.match(JSON.stringify(got.result.content), /这段代码没执行[\s\S]*还没用过 desktop/);
  assert.doesNotMatch(JSON.stringify(got.result.content), /appHandle|snapshotId/, "getApp ran anyway");
  assert.equal(got.error?.code, "qiao-desktop/desktop-first", `session record error: ${JSON.stringify(got.error)}`);
});

// dsh-qiao-devmenu：桌面开发版的调试菜单（登记处、中转、截图、App 这一头）。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/devmenu/devmenu.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-devmenu");
const plugin = await import(join(PLUGIN, "index.js"));
const { createRelay, sameMachine } = await import(join(PLUGIN, "lib/relay.js"));
const { createHost, createCdpShooter } = await import(join(PLUGIN, "lib/shot.js"));
const { summarize } = await import(join(PLUGIN, "lib/summary.js"));
const { topFixture, frameFixture, FIXTURE_HEADERS } = await import(join(PLUGIN, "lib/browser-fixtures.js"));

const dir = mkdtempSync(join(tmpdir(), "qiao-devmenu-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const tick = () => new Promise((resolve) => setImmediate(resolve));
/** 比内容（vm 里造的数组、对象和这边的原型不同，按 JSON 比）。 */
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const same = (actual, expected, message) => assert.deepEqual(plain(actual), plain(expected), message);

/** 在一个空的全局里跑登记处脚本，回它的 __qiaoDebug。 */
function loadBootstrap(extra = {}) {
  const sandbox = { console, ...extra };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(readFileSync(join(PLUGIN, "bootstrap.js"), "utf8"), sandbox);
  return { api: sandbox.__qiaoDebug, sandbox };
}

/** 一个和 dsh-qiao-bot 的 createSource 一样的小 store。 */
function source(initial) {
  let value = initial;
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next) {
      const resolved = typeof next === "function" ? next(value) : next;
      if (resolved === value) return;
      value = resolved;
      for (const listener of [...listeners]) listener();
    },
  };
}

test("the bootstrap goes into <head> as one script and keeps a registry of debug actions", () => {
  const text = plugin.bootstrapScript();
  assert.doesNotMatch(text, /<\/script/i, "a </script inside would close the element early");
  assert.throws(() => plugin.bootstrapScript(() => "x</script>"), /must not contain/);
  const { api, sandbox } = loadBootstrap();
  assert.equal(typeof api.register, "function");
  // 跑第二次不换掉（各插件已经登记在第一份里）
  vm.runInNewContext(readFileSync(join(PLUGIN, "bootstrap.js"), "utf8"), sandbox);
  assert.equal(sandbox.__qiaoDebug, api);
  let changes = 0;
  api.subscribe(() => changes++);
  const off = api.register("bot.chat", () => [{ label: "a", run() {} }], { label: "Bot 聊天" });
  assert.equal(api.entries().length, 1);
  assert.equal(api.entries()[0].label, "Bot 聊天");
  off();
  off();
  assert.equal(api.entries().length, 0);
  assert.equal(changes, 2);
  const offPage = api.page(() => ({ key: "bot.chat", title: "Bot" }));
  assert.equal(api.detectors().length, 1);
  offPage();
  assert.equal(api.detectors().length, 0);
  const value = { set() {} };
  const offMode = api.provide("mode", value);
  assert.equal(api.use("mode"), value);
  offMode();
  assert.equal(api.use("mode"), undefined);
});

test("restore puts back a key and everything under it, newest first; restoreAll puts back all", () => {
  const { api } = loadBootstrap();
  const order = [];
  api.remember("account.quota", () => order.push("quota"));
  api.remember("account.quota.chat", () => order.push("chat"));
  api.remember("account.quota.views", () => order.push("views"));
  api.remember("account.quotaOther", () => order.push("other"));
  // 同一个 key 只记第一次的（第二次改的时候，原来的样子是第一次之前的）
  api.remember("account.quota", () => order.push("second"));
  assert.equal(api.restore("account.quota"), true);
  same(order, ["views", "chat", "quota"]);
  same(api.keys(), ["account.quotaOther"]);
  assert.equal(api.restore("missing"), false);
  api.remember("look.theme", () => order.push("theme"));
  api.remember("x", () => {
    throw new Error("cannot");
  });
  assert.equal(api.restoreAll(), 3);
  same(order.slice(3), ["theme", "other"]);
  same(api.keys(), []);
});

test("patch swaps one property and restores the descriptor it found", () => {
  const { api } = loadBootstrap();
  const target = { name: "real" };
  Object.defineProperty(target, "hidden", { value: 1, enumerable: false, configurable: true, writable: false });
  api.patch("p.name", target, "name", "fake");
  api.patch("p.hidden", target, "hidden", 2);
  api.patch("p.added", target, "added", true);
  same([target.name, target.hidden, target.added], ["fake", 2, true]);
  // 再 patch 同一个 key：还原时回到最早的
  api.patch("p.name", target, "name", "faker");
  api.restoreAll();
  assert.equal(target.name, "real");
  assert.equal(target.hidden, 1);
  assert.equal(Object.getOwnPropertyDescriptor(target, "hidden").enumerable, false);
  assert.equal("added" in target, false);
  // 原型上的 getter（navigator.onLine 那种）：盖一层，还原时删掉这一层
  class Nav {
    get onLine() {
      return true;
    }
  }
  const nav = new Nav();
  api.patch("net.offline.online", nav, "onLine", false);
  assert.equal(nav.onLine, false);
  api.restore("net.offline");
  assert.equal(nav.onLine, true);
  assert.equal(Object.hasOwn(nav, "onLine"), false);
});

test("overlay shows a transformed snapshot to subscribers and leaves the real state alone", () => {
  const { api } = loadBootstrap();
  const store = source({ status: "on", devices: [1] });
  let heard = 0;
  store.subscribe(() => heard++);
  api.overlay("dev.revoked", store, (value) => ({ ...value, status: "revoked" }));
  assert.equal(heard, 1, "subscribers re-read");
  assert.equal(store.getSnapshot().status, "revoked");
  assert.equal(store.getSnapshot(), store.getSnapshot(), "same snapshot while the real one is the same");
  store.set((value) => ({ ...value, devices: [1, 2] }));
  same(store.getSnapshot(), { status: "revoked", devices: [1, 2] });
  api.restore("dev.revoked");
  same(store.getSnapshot(), { status: "on", devices: [1, 2] });
  assert.equal(Object.hasOwn(store, "getSnapshot"), true, "the store's own method is back");
  assert.equal(heard, 3);
});

test("off without QIAO_DEV_TOOLS: no route, no page, nothing written into the page", () => {
  const calls = [];
  const ctx = { on: () => calls.push("on"), effect: () => calls.push("effect"), connection: { fetch: { register: () => calls.push("route") } } };
  assert.equal(plugin.install(ctx, {}, { env: {} }), false);
  assert.equal(plugin.install(ctx, {}, { env: { QIAO_DEV_TOOLS: "0" } }), false);
  same(calls, []);
});

test("on: the bootstrap row, the api route and a server on 127.0.0.1 only", async () => {
  const handlers = {};
  const effects = [];
  let route = null;
  const listened = [];
  let closed = false;
  const ctx = {
    on: (name, fn) => (handlers[name] = fn),
    effect: (fn) => effects.push(fn),
    connection: { fetch: { register: (options) => ((route = options), () => {}) } },
  };
  const server = { on() {}, listen: (port, host) => listened.push([port, host]), close: () => (closed = true), closeAllConnections() {} };
  const env = { QIAO_DEV_TOOLS: "1" };
  assert.equal(plugin.install(ctx, { port: 5299 }, { env, logDir: null, createServer: () => server }), true);
  const table = [];
  handlers["webserver/index-inject"](table);
  assert.equal(table.length, 1);
  assert.equal(table[0].kind, "script");
  assert.equal(table[0].placement, "head");
  const disposers = effects.map((fn) => fn());
  assert.equal(route.path, "/api/qiao-devmenu");
  // The menu's port, and the next one for the browser fixtures' cross-origin login frame.
  same(listened, [[5299, "127.0.0.1"], [5300, "127.0.0.1"]]);
  assert.equal(env.QIAO_DEV_BROWSER_BASE, "http://127.0.0.1:5299");
  const answer = await (await route.fetch(new Request("http://x/api/qiao-devmenu", { method: "POST", body: JSON.stringify({ op: "poll", client: "abcd1234", name: "Qiao 桌面", page: "Agent" }) }))).json();
  assert.equal(answer.ok, true);
  same(answer.value.commands, []);
  const bad = await (await route.fetch(new Request("http://x/api/qiao-devmenu", { method: "POST", body: JSON.stringify({ op: "nope", client: "abcd1234" }) }))).json();
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, "devmenu/invalid");
  for (const dispose of disposers) dispose?.();
  assert.equal(closed, true, "hot reload gives the port back");
});

test("log dir: config, env, the Work volume, else the system temp dir", () => {
  assert.equal(plugin.logDirOf({ logDir: "/a" }, {}), "/a");
  assert.equal(plugin.logDirOf({}, { QIAO_DEBUG_LOG_DIR: "/b" }), "/b");
  assert.equal(plugin.logDirOf({}, {}, () => true), "/Volumes/Work/tmp/qiao-debug-log/desktop");
  assert.match(plugin.logDirOf({}, {}, () => false), /qiao-debug-log[\\/]desktop$/);
});

test("the web page only answers this machine (Host and Origin)", () => {
  assert.equal(sameMachine({ host: "127.0.0.1:5190" }, 5190), true);
  assert.equal(sameMachine({ host: "localhost:5190", origin: "http://localhost:5190" }, 5190), true);
  assert.equal(sameMachine({ host: "evil.example:5190" }, 5190), false, "DNS rebinding");
  assert.equal(sameMachine({ host: "127.0.0.1:5190", origin: "https://evil.example" }, 5190), false);
  assert.equal(sameMachine({ host: "127.0.0.1:5191" }, 5190), false);
});

/** 一次网页请求：回 { code, body }。 */
async function webCall(relay, method, path, body, headers = {}) {
  let code = 0;
  let text = "";
  let replyHeaders = {};
  const res = { headersSent: false, writeHead: (c, h = {}) => ((code = c), (replyHeaders = h)), end: (t) => (text = t ?? "") };
  const req = {
    method,
    headers: { host: "127.0.0.1:5190", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
    on(name, fn) {
      if (name === "data" && body !== undefined) setImmediate(() => fn(JSON.stringify(body)));
      if (name === "end") setImmediate(() => setImmediate(fn));
    },
  };
  const handled = await relay.web(req, res, new URL(`http://127.0.0.1:5190${path}`));
  return { handled, code, headers: replyHeaders, body: text.startsWith("{") ? JSON.parse(text) : text };
}

test("relay: the app polls and publishes, the page sends commands and reads state", async () => {
  let clock = 1000;
  const relay = createRelay({ now: () => clock, page: async () => "<html>page</html>" });
  const pageAnswer = await webCall(relay, "GET", "/__qiao_dev/debug");
  assert.equal(pageAnswer.body, "<html>page</html>");
  assert.equal(pageAnswer.headers["x-frame-options"], "DENY", "no framing (clickjacking)");
  assert.equal(pageAnswer.headers["content-security-policy"], "frame-ancestors 'none'");
  assert.equal((await webCall(relay, "GET", "/elsewhere")).handled, false);
  await assert.rejects(relay.app({ op: "poll", client: "../x" }), /client/);
  let answer = await relay.app({ op: "poll", client: "abcd1234", name: "Qiao 桌面 1280×800", page: "Agent" });
  assert.equal(answer.known, false);
  assert.equal(answer.fast, false, "no page open yet: poll slowly");
  await relay.app({ op: "menu", client: "abcd1234", menu: { title: "调试 · Agent", items: [{ label: "跳到…", items: [{ label: "新会话" }] }] } });
  let state = (await webCall(relay, "GET", "/__qiao_dev/debug/state")).body;
  assert.equal(state.clients.length, 1);
  assert.equal(state.clients[0].menu.title, "调试 · Agent");
  assert.equal(state.clients[0].on, true);
  // 网页只收 JSON 的 POST，命令只认 menu / run / reload
  assert.equal((await webCall(relay, "POST", "/__qiao_dev/debug/send", undefined)).code, 415);
  assert.equal((await webCall(relay, "POST", "/__qiao_dev/debug/send", { client: "abcd1234", command: { type: "eval", code: "x" } })).code, 400);
  assert.equal((await webCall(relay, "POST", "/__qiao_dev/debug/send", { client: "nobody", command: { type: "menu" } })).code, 400);
  await webCall(relay, "POST", "/__qiao_dev/debug/send", { client: "abcd1234", command: { type: "run", path: ["跳到…", "新会话"], extra: 1 } });
  answer = await relay.app({ op: "poll", client: "abcd1234", name: "Qiao 桌面 1280×800", page: "Agent" });
  assert.equal(answer.known, true);
  assert.equal(answer.fast, true, "the page is open: poll fast");
  same(answer.commands, [{ type: "run", path: ["跳到…", "新会话"] }]);
  await relay.app({ op: "log", client: "abcd1234", text: "已执行：跳到… › 新会话" });
  await relay.app({ op: "rec", client: "abcd1234", events: [{ t: 5, type: "tap", what: "新会话" }, { t: 6, type: "net", quiet: true }, { t: 7, type: "error", message: "boom" }] });
  state = (await webCall(relay, "GET", "/__qiao_dev/debug/state")).body;
  assert.equal(state.clients[0].log.at(-1).text, "已执行：跳到… › 新会话");
  same(state.clients[0].timeline.map((line) => [line.text, Boolean(line.bad)]), [["点 新会话", false], ["出错 boom", true]]);
  // 页面走了（不再来问）就从网页上拿掉
  clock += 20000;
  state = (await webCall(relay, "GET", "/__qiao_dev/debug/state")).body;
  assert.equal(state.clients.length, 0);
});

test("relay: a mark gets the next number, a screenshot, a line in marks.jsonl and a command to the app", async () => {
  const logDir = join(dir, "marks");
  const shots = [];
  const relay = createRelay({ logDir, shoot: async (client, file) => shots.push([client.id, file]) });
  await relay.app({ op: "poll", client: "abcd1234", name: "Qiao 桌面", page: "设置 · 外观" });
  await webCall(relay, "GET", "/__qiao_dev/debug/state");
  await relay.app({ op: "rec", client: "abcd1234", events: [{ t: 1, type: "page", page: "设置 · 外观" }] });
  const first = await webCall(relay, "POST", "/__qiao_dev/debug/mark", { client: "abcd1234", text: "按钮压住了" });
  assert.equal(first.body.n, 1);
  assert.equal(first.body.shot, true);
  assert.equal(shots.length, 1);
  assert.match(shots[0][1], /mark-1\.jpg$/);
  const { commands } = await relay.app({ op: "poll", client: "abcd1234", name: "Qiao 桌面", page: "设置 · 外观" });
  same(commands, [{ type: "mark", n: 1, text: "按钮压住了" }]);
  const rows = readFileSync(join(logDir, "marks.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(rows[0].text, "按钮压住了");
  assert.equal(rows[0].page, "设置 · 外观");
  assert.ok(existsSync(join(logDir, rows[0].dir, "events.jsonl")));
  // 截不了图也记下标记，写上为什么；新的中转（dsh 重启）接着编号
  const again = createRelay({ logDir, shoot: async () => {
    throw new Error("主窗口还没开");
  } });
  await again.app({ op: "poll", client: "efgh5678", name: "Qiao 桌面", page: "Agent" });
  const second = await webCall(again, "POST", "/__qiao_dev/debug/mark", { client: "efgh5678", text: "" });
  assert.equal(second.body.n, 2);
  assert.equal(second.body.shot, false);
  assert.equal(second.body.shotError, "主窗口还没开");
});

test("relay: a recording gets a number, a command, screenshots in cap-<n>/, the app's entries in cap-<n>.jsonl and a row in captures.jsonl", async () => {
  const logDir = join(dir, "caps");
  let shots = 0;
  const relay = createRelay({ logDir, shoot: async (client, file) => {
    shots += 1;
    assert.match(file, /cap-1[\/\\]\d+\.jpg$/);
    await new Promise((resolve) => setTimeout(resolve, 5));
  } });
  await relay.app({ op: "poll", client: "abcd1234", name: "Qiao 桌面", page: "Agent · 新会话" });
  assert.equal((await webCall(relay, "POST", "/__qiao_dev/debug/capture", { client: "abcd1234", action: "stop" })).code, 400, "not recording");
  const started = await webCall(relay, "POST", "/__qiao_dev/debug/capture", { client: "abcd1234", action: "start" });
  assert.equal(started.body.n, 1);
  let state = (await webCall(relay, "GET", "/__qiao_dev/debug/state")).body;
  assert.equal(state.clients[0].capture.n, 1);
  let { commands } = await relay.app({ op: "poll", client: "abcd1234", name: "Qiao 桌面", page: "Agent · 新会话" });
  same(commands, [{ type: "capture", action: "start", n: 1 }]);
  await relay.app({ op: "cap", client: "abcd1234", n: 1, entries: [{ t: 1, k: "start", n: 1, w: 1280, h: 800 }, { t: 2, k: "el", id: 1, what: "<div.qhm-card>" }] });
  await new Promise((resolve) => setTimeout(resolve, 40));
  const stopped = await webCall(relay, "POST", "/__qiao_dev/debug/capture", { client: "abcd1234", action: "stop" });
  assert.equal(stopped.body.n, 1);
  ({ commands } = await relay.app({ op: "poll", client: "abcd1234", name: "Qiao 桌面", page: "Agent · 新会话" }));
  same(commands, [{ type: "capture", action: "stop", n: 1 }]);
  await relay.app({ op: "cap", client: "abcd1234", n: 1, entries: [{ t: 3, k: "stop", n: 1, reason: "web", count: 3 }], end: "web" });
  assert.deepEqual(await relay.app({ op: "cap", client: "abcd1234", n: 1, entries: [{ t: 4, k: "note" }] }), { ok: true, ignored: true }, "late entries after the end are dropped");
  const rows = readFileSync(join(logDir, "captures.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].n, 1);
  assert.equal(rows[0].reason, "web");
  assert.ok(rows[0].frames >= 1 && rows[0].frames === shots, "screenshots counted");
  const lines = readFileSync(join(logDir, rows[0].dir, "cap-1.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 3);
  state = (await webCall(relay, "GET", "/__qiao_dev/debug/state")).body;
  assert.equal(state.clients[0].capture, null);
  // 下一段接着编号
  assert.equal((await webCall(relay, "POST", "/__qiao_dev/debug/capture", { client: "abcd1234", action: "start" })).body.n, 2);
  await relay.endCapture(relay.clients()[0], "test");
});

test("relay: window width goes to the shell, within limits", async () => {
  const calls = [];
  const relay = createRelay({ resize: async (arg) => (calls.push(arg), { width: arg.width ?? 1280, height: 800 }) });
  await relay.app({ op: "size", client: "abcd1234", width: 760 });
  await relay.app({ op: "size", client: "abcd1234", restore: true });
  await assert.rejects(relay.app({ op: "size", client: "abcd1234", width: 50 }), /width/);
  same(calls, [{ width: 760 }, { restore: true }]);
  await assert.rejects(createRelay().app({ op: "size", client: "abcd1234", width: 760 }), /改不了/);
});

test("shot: the shell endpoint only on 127.0.0.1, and CDP picks the app's own page", async () => {
  assert.equal(createHost({ api: "http://example.com:1", token: "t" }), null);
  assert.equal(createHost({ api: "http://127.0.0.1:1", token: "" }), null);
  const posted = [];
  const host = createHost({ api: "http://127.0.0.1:4100", token: "t", fetchImpl: async (url, init) => (posted.push([url, init.headers.authorization, JSON.parse(init.body)]), new Response("{}")) });
  await host.resize({ width: 760 });
  same(posted[0], ["http://127.0.0.1:4100/size", "Bearer t", { width: 760 }]);
  const failing = createHost({ api: "http://127.0.0.1:4100", token: "t", fetchImpl: async () => new Response(JSON.stringify({ error: "主窗口还没开" }), { status: 409 }) });
  await assert.rejects(failing.resize({ width: 760 }), /主窗口还没开/);

  assert.equal(createCdpShooter({ port: undefined }), null);
  const sockets = [];
  class FakeSocket {
    constructor(url) {
      this.url = url;
      sockets.push(this);
      setImmediate(() => this.onopen());
    }
    send(text) {
      const { id, method } = JSON.parse(text);
      assert.equal(method, "Page.captureScreenshot");
      setImmediate(() => this.onmessage({ data: JSON.stringify({ id, result: { data: Buffer.from("jpeg").toString("base64") } }) }));
    }
    close() {}
  }
  const saved = [];
  const shoot = createCdpShooter({
    port: 9333,
    fetchImpl: async () => new Response(JSON.stringify([
      { type: "page", url: "http://127.0.0.1:7000/other", webSocketDebuggerUrl: "ws://a" },
      { type: "page", url: "http://127.0.0.1:6123/", webSocketDebuggerUrl: "ws://b" },
    ])),
    WebSocketImpl: FakeSocket,
    save: async (file, data) => saved.push([file, data.toString()]),
  });
  await shoot({ origin: "http://127.0.0.1:6123" }, join(dir, "shots", "mark-3.jpg"));
  assert.equal(sockets[0].url, "ws://b");
  same(saved, [[join(dir, "shots", "mark-3.jpg"), "jpeg"]]);
  await assert.rejects(shoot({ origin: "http://127.0.0.1:1" }, join(dir, "x.jpg")), /没找到/);
});

test("summary lines match the phone recorder's kinds", () => {
  assert.equal(summarize({ type: "page", page: "Bot · 小巧", from: "Agent" }), "进到「Bot · 小巧」（从「Agent」）");
  assert.equal(summarize({ type: "debug", path: ["全局", "账号", "额度用完"], from: "web" }), "调试菜单：全局 › 账号 › 额度用完（网页上点的）");
  assert.match(summarize({ type: "net", method: "GET", url: "/qiao-kb/v1/usage", status: 200, ms: 3, fake: "account.quota" }), /假：account\.quota/);
});

// ── App 这一头（client.js） ──────────────────────────────────────────────

/** 在一个假的页面全局里加载 client.js；withDebug 决定页面里有没有登记处。 */
function loadClient({ withDebug = true, storage = {} } = {}) {
  let factory;
  const realFetch = async (url) => new Response(JSON.stringify({ url: String(url), items: [{ id: "a", name: "A" }] }), { headers: { "content-type": "application/json" } });
  const listeners = {};
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    URL,
    Response,
    Request,
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    fetch: realFetch,
    location: { href: "http://127.0.0.1:6123/", origin: "http://127.0.0.1:6123", reload() {} },
    localStorage: { getItem: (key) => storage[key] ?? null },
    navigator: {},
    addEventListener: (name, fn) => ((listeners[name] ??= []).push(fn)),
    removeEventListener() {},
    dispatchEvent: (event) => (listeners[event.type] ?? []).forEach((fn) => fn(event)),
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.window.__ModuleLoader__ = { load: (def) => (factory = def.factory) };
  if (withDebug) vm.runInNewContext(readFileSync(join(PLUGIN, "bootstrap.js"), "utf8"), sandbox);
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), sandbox);
  const mod = factory(() => ({}));
  return { mod, sandbox, realFetch, listeners };
}

/** 假的 slots / layout：设置壳、分区、面板。 */
function fakeEnv({ settings = { open: false, activeId: undefined }, panel = null } = {}) {
  const shell = { state: settings, getSnapshot: () => shell.state, actions: { openSection: (id) => (shell.state = { open: true, activeId: id }), close: () => (shell.state = { open: false }), select: (id) => (shell.state = { ...shell.state, activeId: id }) } };
  const entries = {
    "sidebar.settings": [{ store: { create: () => shell } }],
    "settings.section": [{ options: { id: "general", label: () => "通用" } }, { options: { id: "qiao-appearance", label: () => "外观" } }],
    main: [{ options: { key: "qiao-kb" } }, { options: { key: "qiao-bot" } }],
    "sidebar.panellist": [{ options: { id: "qiao-kb", label: () => "知识库" } }, { options: { id: "plugins", label: () => "扩展" } }],
  };
  let active = panel;
  const selected = [];
  return {
    shell,
    selected,
    slots: { entries: (name) => entries[name] ?? [] },
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId: active }) }, selectPanel: (id) => (selected.push(id), (active = id)) },
    sessions: { list: { getSnapshot: () => ({ ids: ["s1", "s2"], byId: { s1: { id: "s1", blank: false, title: "写周报" }, s2: { id: "s2", blank: true } } }) } },
  };
}

test("client: without the bootstrap (release builds) apply installs nothing", () => {
  const { mod, sandbox, realFetch } = loadClient({ withDebug: false });
  const calls = [];
  mod.apply({ effect: () => calls.push("effect"), inject: () => calls.push("inject"), slots: {}, layout: {} });
  same(calls, []);
  assert.equal(sandbox.fetch, realFetch, "fetch untouched");
  assert.equal(sandbox.__qiaoDebug, undefined);
});

test("client: the page is the open settings section, then a registered detector, then the panel, then the Agent session", () => {
  const { mod, sandbox } = loadClient({ storage: { "dsh.sessions.current": JSON.stringify({ sessionId: "s1" }) } });
  const { currentPage } = mod.__test;
  const api = sandbox.__qiaoDebug;
  const env = fakeEnv({ settings: { open: true, activeId: "qiao-appearance" } });
  same({ ...currentPage(env, api) }, { key: "settings.qiao-appearance", title: "设置 · 外观" });
  env.shell.state = { open: false };
  const off = api.page(() => ({ key: "bot.tasks", title: "Bot · 任务面板" }));
  assert.equal(currentPage(env, api).key, "bot.tasks");
  off();
  assert.equal(currentPage(env, api).title, "Agent · 写周报");
  const withPanel = fakeEnv({ panel: "qiao-kb" });
  same({ ...currentPage(withPanel, api) }, { key: "panel.qiao-kb", title: "知识库" });
});

test("client: the menu puts this page's actions first, then jump / global / other pages, then reload and restore", () => {
  const { mod, sandbox } = loadClient({ storage: { "dsh.sessions.current": JSON.stringify({ sessionId: "s2" }) } });
  const { buildMenu, serializeMenu, findItem } = mod.__test;
  const api = sandbox.__qiaoDebug;
  const env = fakeEnv();
  const ran = [];
  api.register("agent", () => [{ label: "调试剧本", items: [{ label: "并行", run: () => ran.push("并行") }] }], { label: "Agent 会话" });
  api.register("bot.tasks", [{ label: "空", run() {} }], { label: "任务面板" });
  api.register("jump", () => [{ label: "Bot", items: [{ label: "任务面板", run() {} }] }]);
  api.register("global.account", () => [{ label: "额度用完", run() {} }]);
  api.register("global.look", () => [{ label: "明暗", items: [] }]);
  api.register("global.zzz", () => []);
  api.register("broken", () => {
    throw new Error("broken entry");
  });
  const menu = buildMenu(env, api);
  assert.equal(menu.title, "调试 · Agent · 新会话");
  const items = serializeMenu(menu.items);
  assert.equal(items[0].label, "Agent 会话", "agent matches agent.new");
  assert.equal(items[1], "-");
  same(items.slice(2).map((item) => item.label), ["跳到…", "全局", "其他页", "刷新页面", "全部还原"]);
  const global = items.find((item) => item.label === "全局");
  same(global.items.map((item) => item.label ?? item), ["-", "账号", "外观"], "kinds in a fixed order, empty ones dropped");
  same(items.find((item) => item.label === "其他页").items.map((item) => item.label), ["任务面板"]);
  assert.equal(items.at(-1).danger, true);
  assert.equal(JSON.stringify(items).includes("run"), false, "functions never leave the page");
  findItem(menu.items, ["Agent 会话", "调试剧本", "并行"]).run();
  same(ran, ["并行"]);
  assert.equal(findItem(menu.items, ["Agent 会话", "没有这项"]), null);
  // 「✓ 」前缀不算名字
  assert.equal(findItem([{ label: "✓ 离线", run() {} }], ["离线"]).label, "✓ 离线");
});

test("client: the fake net answers reads only, logs them, and goes away on restore", async () => {
  const { mod, sandbox, realFetch } = loadClient();
  const { createNet, transformJson } = mod.__test;
  const api = sandbox.__qiaoDebug;
  const events = [];
  const net = createNet({ win: sandbox, api, record: (event) => events.push(event) });
  assert.notEqual(sandbox.fetch, realFetch);
  net.rule("account.quota", ({ url }) => url.pathname === "/qiao-kb/v1/usage", transformJson((body) => ({ ...body, faked: true })));
  const read = await (await sandbox.fetch("/qiao-kb/v1/usage")).json();
  assert.equal(read.faked, true);
  assert.equal(events.at(-1).fake, "account.quota");
  // 写的请求照常走真的
  const write = await (await sandbox.fetch("/qiao-kb/v1/usage", { method: "POST", body: "{}" })).json();
  assert.equal(write.faked, undefined);
  // 本插件自己的接口不拦、不记
  const before = events.length;
  await sandbox.fetch("api/qiao-devmenu", { method: "POST", body: "{}" });
  assert.equal(events.length, before);
  api.restore("account.quota");
  assert.equal((await (await sandbox.fetch("/qiao-kb/v1/usage")).json()).faked, undefined);
  net.uninstall();
  assert.equal(sandbox.fetch, realFetch, "fetch is put back as it was");
});

test("client: generic list and text transforms for empty / long-list / long-text states", () => {
  const { mod } = loadClient();
  const { emptyLists, longLists, longTexts, LONG_TEXT } = mod.__test;
  same(JSON.parse(JSON.stringify(emptyLists({ items: [1, 2], total: 2, page: { rows: [1] } }))), { items: [], total: 2, page: { rows: [] } });
  same(emptyLists([1, 2]), []);
  const long = longLists({ libraries: [{ id: "a", name: "A" }] }, 3);
  same(long.libraries.map((item) => item.id), ["a", "a-dbg1", "a-dbg2"]);
  assert.equal(long.libraries[2].name, "A 3");
  same(longLists({ tags: ["x"] }, 3).tags, ["x"], "plain values are not multiplied");
  const texts = longTexts({ items: [{ id: "a", name: "A", size: 3 }] });
  assert.equal(texts.items[0].name, `A ${LONG_TEXT}`);
  assert.equal(texts.items[0].size, 3);
});

test("client: account and network toggles fake reads and restore cleanly", async () => {
  const usage = { plan: "pro", status: "active", metrics: { ai_credits: { used: 10, limit: 100 } } };
  const { mod, sandbox } = loadClient();
  sandbox.fetch = async (url) => new Response(JSON.stringify(String(url).includes("usage") ? usage : { ok: true }));
  const { createNet, accountActions, networkActions, findItem } = mod.__test;
  const api = sandbox.__qiaoDebug;
  const net = createNet({ win: sandbox, api });
  const env = fakeEnv();
  let quota = 0;
  api.provide("account", { showQuota: () => quota++, clearQuota: () => (quota = -1) });
  findItem(accountActions(env, api, net), ["额度用完"]).run();
  const faked = await (await sandbox.fetch("/qiao-kb/v1/usage")).json();
  assert.equal(faked.metrics.ai_credits.used, 100);
  same(await (await sandbox.fetch("/qiao-kb/v1/client/can-chat")).json(), { ok: false });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(quota, 1, "the account plugin recomputes its banner from the fake usage");
  assert.equal(accountActions(env, api, net).find((item) => item.label.endsWith("额度用完")).label, "✓ 额度用完");
  // 切到另一种账号状态：前一种先放回去
  findItem(accountActions(env, api, net), ["到期（宽限期）"]).run();
  assert.equal(api.has("account.quota"), false);
  const grace = await (await sandbox.fetch("/qiao-kb/v1/usage")).json();
  same([grace.status, grace.metrics.ai_credits.used], ["grace", 10]);
  same(await (await sandbox.fetch("/qiao-kb/v1/client/can-chat")).json(), { ok: true });
  findItem(accountActions(env, api, net), ["未登录"]).run();
  assert.equal(sandbox.__QIAO_ACCOUNT__, null);
  assert.equal((await sandbox.fetch("/qiao-kb/v1/workspace")).status, 401);
  findItem(networkActions(env, api, net), ["离线（知识库、账号读不到）"]).run();
  assert.equal(sandbox.navigator.onLine, false);
  api.restoreAll();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal("__QIAO_ACCOUNT__" in sandbox, false, "the injected global is put back as it was (absent here)");
  assert.equal("onLine" in sandbox.navigator, false);
  assert.equal((await (await sandbox.fetch("/qiao-kb/v1/usage")).json()).status, "active");
  assert.equal(quota, -1, "the banner is cleared");
  same(net.rules(), []);
});

test("client: the remote loop publishes the menu, runs commands by name and sends the recorder's events", async () => {
  const { mod, sandbox } = loadClient();
  const { startRemote } = mod.__test;
  const api = sandbox.__qiaoDebug;
  const posts = [];
  const queue = [[{ type: "run", path: ["全局", "账号", "额度用完"] }, { type: "mark", n: 7, text: "这里" }]];
  const post = async (body) => {
    posts.push(body);
    if (body.op === "poll") return { known: true, fast: true, commands: queue.shift() ?? [] };
    return { ok: true };
  };
  const ran = [];
  const build = () => ({ title: "调试 · Agent", page: { title: "Agent" }, items: [{ label: "全局", items: [{ label: "账号", items: [{ label: "额度用完", run: () => ran.push("quota") }] }] }] });
  build.page = () => "Agent";
  const recorded = [];
  const recorder = { take: () => recorded.splice(0), putBack() {}, snap: () => recorded.push({ type: "snap" }), push: (event) => recorded.push(event) };
  const timers = { setTimeout: (fn) => setImmediate(fn), clearTimeout() {} };
  let polls = 0;
  const stop = startRemote({ post: async (body) => {
    if (body.op === "poll" && ++polls > 2) stop();
    return post(body);
  }, build, recorder, api, timers });
  for (let i = 0; i < 40 && polls < 3; i++) await tick();
  stop();
  same(ran, ["quota"]);
  assert.ok(posts.some((body) => body.op === "menu" && body.menu.title === "调试 · Agent"));
  assert.ok(posts.some((body) => body.op === "log" && body.text === "已执行：全局 › 账号 › 额度用完"));
  const sent = posts.filter((body) => body.op === "rec").flatMap((body) => body.events);
  assert.ok(sent.some((event) => event.type === "debug" && event.path.join("/") === "全局/账号/额度用完"));
  assert.ok(sent.some((event) => event.type === "mark" && event.n === 7));
});

// ── 各插件的登记（dsh-qiao-bot） ─────────────────────────────────────────

test("bot: mode switch, page detection, jumps and the device overlays register only with the debug registry", () => {
  let exported;
  const stubRequire = (name) => (name === "react" ? { createElement: () => null, useRef: () => ({ current: null }), useSyncExternalStore: (_, read) => read() } : {});
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  new Function("window", readFileSync(join(ROOT, "internal/app/plugins/dsh-qiao-bot/client.js"), "utf8"))(window);
  const { botDebugMenu } = exported.__test;
  const opened = [];
  const saves = [];
  const env = {
    mode: source("agent"),
    view: source({ id: null, page: null }),
    team: { roster: source({ mainBotId: "b1", bots: [{ id: "b1", name: "小巧" }, { id: "b2", name: "写手" }], rooms: [{ id: "r1", name: "周报群" }], byId: { b1: { id: "b1", name: "小巧" }, b2: { id: "b2", name: "写手" } }, roomsById: { r1: { id: "r1", name: "周报群" } } }) },
    devices: { state: source({ status: "on", devices: [{ id: "d1", online: true }] }) },
    onboarding: Object.assign(source({ loaded: true, value: { uses: [] }, ask: false }), { save: (value) => saves.push(value) }),
    open: (id, page) => opened.push([id, page]),
  };
  // 发布版、手机：没有登记处就什么都不做
  const noop = botDebugMenu(env, undefined);
  noop();
  const { api } = loadBootstrap();
  const off = botDebugMenu(env, api);
  api.use("mode").set("bot");
  assert.equal(env.mode.getSnapshot(), "bot");
  const page = () => api.detectors()[0]();
  same(page(), { key: "bot.chat", title: "Bot · 小巧" });
  env.view.set({ id: "r1", page: null });
  same(page(), { key: "bot.room", title: "Bot · 群「周报群」" });
  env.view.set({ id: "b2", page: "settings" });
  assert.equal(page().key, "bot.settings");
  env.view.set({ id: "tasks", page: null });
  assert.equal(page().key, "bot.tasks");
  env.mode.set("agent");
  assert.equal(page(), null, "Agent mode: not a Bot page");
  const byScope = (scope) => api.entries().filter((entry) => entry.scope === scope).flatMap((entry) => entry.actions());
  const jump = byScope("jump")[0];
  assert.equal(jump.label, "Bot");
  jump.items.find((item) => item.label === "群聊").items[0].run();
  same(opened.at(-1), ["r1", null]);
  assert.equal(env.mode.getSnapshot(), "bot");
  // 设备被移出：只罩在页面读的 store 上，还原后是真的
  byScope("global.account")[0].run();
  assert.equal(env.devices.state.getSnapshot().status, "revoked");
  assert.equal(byScope("global.account")[0].label, "✓ 这台电脑已从账号移除");
  byScope("global.network")[0].run();
  assert.equal(env.devices.state.getSnapshot().devices[0].online, false);
  byScope("global.account")[0].run();
  assert.equal(env.devices.state.getSnapshot().status, "on");
  // 首次引导：显示出来；点「开始」「跳过」只收起，不存
  byScope("global.popup")[0].run();
  assert.equal(env.onboarding.getSnapshot().ask, true);
  env.onboarding.save({ skipped: true });
  same(saves, []);
  assert.equal(env.onboarding.getSnapshot().ask, false);
  assert.equal(api.has("popup.onboarding"), false);
  env.onboarding.save({ real: true });
  same(saves, [{ real: true }], "after the fake, saving is real again");
  api.restoreAll();
  same(env.devices.state.getSnapshot(), { status: "on", devices: [{ id: "d1", online: true }] });
  off();
  assert.equal(api.entries().length, 0);
  assert.equal(api.use("mode"), undefined);
});

test("two overlays on one store come off in any order", () => {
  const { api } = loadBootstrap();
  const store = source({ status: "on", devices: [{ online: true }] });
  const real = store.getSnapshot;
  api.overlay("a", store, (value) => ({ ...value, status: "revoked" }));
  api.overlay("b", store, (value) => ({ ...value, devices: value.devices.map((device) => ({ ...device, online: false })) }));
  same(store.getSnapshot(), { status: "revoked", devices: [{ online: false }] });
  api.restore("a");
  same(store.getSnapshot(), { status: "on", devices: [{ online: false }] });
  api.restore("b");
  same(store.getSnapshot(), { status: "on", devices: [{ online: true }] });
  assert.equal(store.getSnapshot, real, "the store's own method is back");
});

test("bot: page states only overlay what the page reads, and the script keywords go out only to Bots on the debug model", async () => {
  let exported;
  const stubRequire = (name) => (name === "react" ? { createElement: () => null, useRef: () => ({ current: null }), useSyncExternalStore: (_, read) => read() } : {});
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  new Function("window", readFileSync(join(ROOT, "internal/app/plugins/dsh-qiao-bot/client.js"), "utf8"))(window);
  const { botStateActions, boardStateActions, botScriptActions } = exported.__test;
  const { api } = loadBootstrap();
  const sent = [];
  const realBoard = [{ id: "t1", kind: "request", ask: "写周报", origin: { botId: "b1" }, at: 1, members: [{ botId: "b1", state: "working" }] }];
  const models = [{ ref: "qiao-debug/script", provider: "qiao-debug" }, { ref: "qiao/flash", provider: "qiao" }];
  const env = {
    view: source({ id: "b2", page: null }),
    team: {
      roster: source({ ready: true, mainBotId: "b1", models, bots: [{ id: "b1", name: "小巧", model: "qiao/flash" }, { id: "b2", name: "测试", model: "qiao-debug/script" }], byId: { b1: { id: "b1", name: "小巧", model: "qiao/flash" }, b2: { id: "b2", name: "测试", model: "qiao-debug/script" } }, roomsById: { r1: { id: "r1", name: "混合群", members: ["b1", "b2"] } } }),
      status: source({ phase: "ready", connected: true, error: null }),
      live: source({ work: { board: realBoard, tasks: [] } }),
      actions: { send: async (id, text) => sent.push([id, text]) },
    },
  };
  // 加载中 → 读不到：同一时间只有一种
  botStateActions(env, api)[0].run();
  assert.equal(env.team.roster.getSnapshot().ready, false);
  assert.equal(env.team.status.getSnapshot().phase, "loading");
  botStateActions(env, api)[1].run();
  assert.equal(env.team.status.getSnapshot().phase, "failed");
  assert.equal(api.has("bot.state.loading"), false);
  botStateActions(env, api)[1].run();
  same(env.team.status.getSnapshot(), { phase: "ready", connected: true, error: null });
  assert.equal(env.team.roster.getSnapshot().ready, true);
  // 任务面板
  boardStateActions(env, api)[1].run();
  const long = env.team.live.getSnapshot().work.board;
  assert.equal(long.length, 40);
  assert.ok(long.every((item) => item.members.every((member) => member.state !== "waiting-user")), "nothing waits on the user: no notifications, no confirm cards");
  boardStateActions(env, api)[0].run();
  same(env.team.live.getSnapshot().work.board, []);
  boardStateActions(env, api)[2].run();
  assert.match(env.team.live.getSnapshot().work.board[0].ask, /^写周报 这是调试菜单造出来的/);
  api.restoreAll();
  assert.equal(env.team.live.getSnapshot().work.board, realBoard);
  // 调试剧本：b2 用的是调试剧本 → 能发；b1 是真模型、混合群 → 一条都不发
  const words = botScriptActions(env, api).map((item) => item.label);
  assert.ok(words.includes("派活") && words.includes("提问") && !words.includes("点名") && !words.includes("快速"));
  await botScriptActions(env, api).find((item) => item.label === "派活").run();
  same(sent, [["b2", "派活"]]);
  env.view.set({ id: "b1", page: null });
  assert.throws(() => botScriptActions(env, api)[0].run(), /调试剧本/);
  env.view.set({ id: "r1", page: null });
  assert.throws(() => botScriptActions(env, api)[0].run(), /每个成员/);
  same(sent, [["b2", "派活"]]);
});

test("client: the debug script opens a fresh session, switches it to 调试剧本 and only then sends", async () => {
  const storage = { "dsh.sessions.current": JSON.stringify({ sessionId: "s1" }) };
  const { mod, sandbox } = loadClient({ storage });
  const { runAgentScript, agentScriptActions } = mod.__test;
  const api = sandbox.__qiaoDebug;
  const prompts = [];
  let selectResult = { ok: true };
  let current = null;
  const env = {
    ...fakeEnv(),
    uiWorkspace: { startSession: () => (storage["dsh.sessions.current"] = JSON.stringify({ sessionId: "s2" })) },
    models: { directoryFor: (id) => ({ select: async (selection) => ((current = selectResult.ok ? selection : current), selectResult), store: { getSnapshot: () => ({ current }) } }) },
  };
  env.sessions.binding = (id) => ({ session: { prompt: async (blocks, mode) => (prompts.push([id, blocks[0].text, mode]), { ok: true }) } });
  const fastWait = (read) => Promise.resolve(read());
  await runAgentScript(env, api, "并行", { wait: fastWait });
  same(prompts, [["s2", "并行", "queue"]], "s1 had a conversation: a new blank session s2 got the keyword");
  same(current, { provider: "qiao-debug", model: "script" });
  // 换不上调试剧本（发布版没有、换失败）：一条都不发
  current = null;
  selectResult = { ok: false, error: { message: "no provider" } };
  await assert.rejects(runAgentScript(env, api, "出错", { wait: fastWait }), /换不到调试剧本/);
  selectResult = { ok: true };
  env.models.directoryFor = () => ({ select: async () => ({ ok: true }), store: { getSnapshot: () => ({ current: { provider: "qiao" } }) } });
  await assert.rejects(runAgentScript(env, api, "出错", { wait: fastWait }), /没换成调试剧本/);
  same(prompts.length, 1);
  // 快速节奏：关键词后面带「快速」
  const actions = agentScriptActions(env, api);
  same(actions.filter((item) => item !== "-").map((item) => item.label).slice(0, 3), ["全流程", "并行", "连续"]);
  actions.at(-1).run();
  assert.equal(api.has("agent.fast"), true);
});

test("client: page read states — one at a time, loading holds requests until restored", async () => {
  const { mod, sandbox } = loadClient();
  const { createNet, readStates, isKbData } = mod.__test;
  const api = sandbox.__qiaoDebug;
  sandbox.fetch = async () => new Response(JSON.stringify({ libraries: [{ id: "l1", name: "资料" }] }));
  const net = createNet({ win: sandbox, api });
  let remounts = 0;
  const items = () => readStates({ api, net, key: "page.kb", match: isKbData, remount: () => remounts++ });
  const byLabel = (label) => items().find((item) => item.label.replace(/^✓ /, "") === label);
  byLabel("长列表（×30）").run();
  assert.equal((await (await sandbox.fetch("/qiao-kb/v1/libraries")).json()).libraries.length, 30);
  assert.equal((await (await sandbox.fetch("/qiao-kb/v1/usage")).json()).libraries.length, 1, "usage belongs to 全局 → 账号");
  byLabel("空").run();
  assert.equal(api.has("page.kb.long"), false);
  same(await (await sandbox.fetch("/qiao-kb/v1/libraries")).json(), { libraries: [] });
  byLabel("加载中").run();
  let done = false;
  const pending = sandbox.fetch("/qiao-kb/v1/libraries").then((response) => response.json()).then((body) => ((done = true), body));
  await tick();
  assert.equal(done, false, "loading: the request hangs");
  byLabel("加载中").run();
  same(await pending, { libraries: [{ id: "l1", name: "资料" }] });
  byLabel("出错（500）").run();
  assert.equal((await sandbox.fetch("/qiao-kb/v1/libraries")).status, 500);
  api.restoreAll();
  assert.equal((await sandbox.fetch("/qiao-kb/v1/libraries")).status, 200);
  assert.equal(remounts, 4);
});

test("relay: nothing is written while the page is closed, and cleanup only touches its own folders", async () => {
  const { mkdirSync, readdirSync } = await import("node:fs");
  const logDir = join(dir, "own");
  mkdirSync(join(logDir, "mine-not"), { recursive: true });
  mkdirSync(join(logDir, "20200101-000000-手机_346×783-abcd1234"), { recursive: true });
  let clock = 1e6;
  const relay = createRelay({ logDir, now: () => clock });
  await relay.app({ op: "poll", client: "zzzz9999", name: "Qiao 桌面", page: "Agent" });
  await relay.app({ op: "rec", client: "zzzz9999", events: [{ t: 1, type: "tap", what: "x" }] });
  assert.deepEqual(readdirSync(logDir).sort(), ["20200101-000000-手机_346×783-abcd1234", "mine-not"], "page closed: no folder, no events.jsonl");
  await webCall(relay, "GET", "/__qiao_dev/debug/state");
  await relay.app({ op: "rec", client: "zzzz9999", events: [{ t: 2, type: "tap", what: "y" }] });
  const folders = readdirSync(logDir);
  assert.ok(folders.includes("mine-not"), "a folder it did not make stays");
  const mine = folders.find((name) => name.endsWith("-zzzz9999"));
  assert.match(readFileSync(join(logDir, mine, "events.jsonl"), "utf8"), /"what":"y"/);
  clock += 5000;
  await relay.app({ op: "rec", client: "zzzz9999", events: [{ t: 3, type: "tap", what: "z" }] });
  assert.doesNotMatch(readFileSync(join(logDir, mine, "events.jsonl"), "utf8"), /"what":"z"/, "page closed again: not written");
});

test("client: the recorder never keeps what is typed, and only runs while the page is open", () => {
  const { mod } = loadClient();
  const { describe, createRecording } = mod.__test;
  const el = (tag, attrs = {}, text = "", editable = false) => ({ nodeType: 1, tagName: tag.toUpperCase(), isContentEditable: editable, className: "", textContent: text, getAttribute: (name) => attrs[name] ?? null });
  assert.equal(describe(el("textarea", { placeholder: "输入消息" }, "我的密码 hunter2")), "输入消息");
  assert.equal(describe(el("div", {}, "私密的草稿", true)), "<div>");
  assert.equal(describe(el("input", { "aria-label": "搜索" }, "")), "搜索");
  assert.equal(describe(el("button", {}, "发送")), "发送");
  let clock = 0;
  const started = [];
  const recording = createRecording({ page: () => "Agent", now: () => clock, start: () => { const r = { stopped: false, stop() { r.stopped = true; } }; started.push(r); return r; } });
  recording.fast(false);
  assert.equal(recording.get(), null, "page closed: nothing runs");
  recording.fast(true);
  recording.fast(true);
  assert.equal(started.length, 1);
  clock = 10e3;
  recording.fast(false);
  assert.ok(recording.get(), "a short gap keeps it");
  clock = 40e3;
  recording.fast(false);
  assert.equal(recording.get(), null);
  assert.equal(started[0].stopped, true);
});

test("client: page-bound fakes go back when leaving that page; the theme switch never writes the saved preference", () => {
  const { mod, sandbox } = loadClient();
  const { leavePages, pageTheme, lookActions, MODEL_INJECT } = mod.__test;
  const api = sandbox.__qiaoDebug;
  api.remember("page.kb.long", () => {});
  api.bindPage("page.kb.long", "panel.qiao-kb");
  api.remember("bot.board.empty", () => {});
  api.bindPage("bot.board.empty", "bot.tasks");
  api.remember("account.quota", () => {});
  assert.equal(leavePages(api, "panel.qiao-kb"), 1);
  same(api.keys(), ["page.kb.long", "account.quota"]);
  assert.equal(leavePages(api, "agent.new"), 1);
  same(api.keys(), ["account.quota"], "global fakes stay");
  // 明暗：换成登记的主题（不写设置），放回时切回原来的偏好
  let preference = "system";
  const writes = [];
  const themes = new Set(["light", "dark"]);
  const theme = {
    getTheme: () => ({ preference }),
    register: (def) => {
      if (themes.has(def.id)) throw new Error("dup");
      themes.add(def.id);
      return () => themes.delete(def.id);
    },
    setTheme: (id) => {
      if (!themes.has(id) && id !== "system") throw new Error(`unknown ${id}`);
      if (["light", "dark", "system"].includes(id)) writes.push(id);
      preference = id;
    },
  };
  pageTheme(theme, api, "dark");
  assert.equal(preference, "qiao-debug-dark");
  pageTheme(theme, api, "light");
  assert.equal(preference, "qiao-debug-light");
  same(writes, ["system"], "switching back on the way only re-sets the saved value");
  api.restore("look.theme");
  assert.equal(preference, "system");
  assert.equal(themes.has("qiao-debug-light") || themes.has("qiao-debug-dark"), false);
  assert.equal(lookActions({ theme }, api, async () => ({})).find((item) => item.label === "明暗").items.some((item) => item.label.includes("跟随系统")), false);
  same(MODEL_INJECT, ["modelDirectories", "sessions", "remote", "remote.session"]);
});

test("client: apply asks the shell to put back a leftover debug width, and takes modelDirectories with the services it reads", async () => {
  const { mod, sandbox } = loadClient();
  const posts = [];
  sandbox.fetch = async (url, init) => (posts.push(JSON.parse(init?.body ?? "{}")), new Response(JSON.stringify({ ok: true, value: { known: true, fast: false, commands: [] } })));
  const injects = [];
  const effects = [];
  mod.apply({ slots: { entries: () => [] }, layout: { panelInfo: { getSnapshot: () => ({ activePanelId: null }) } }, inject: (names) => injects.push(names), effect: (fn) => effects.push(fn) });
  await tick();
  assert.ok(posts.some((body) => body.op === "size" && body.restore === true));
  assert.ok(injects.some((names) => names.join() === "modelDirectories,sessions,remote,remote.session"));
  const disposers = effects.map((fn) => fn());
  for (const dispose of disposers) dispose?.();
});

// Browser fixtures for the Bot debug script's 浏览器 scenarios (lib/browser-fixtures.js).
test("browser fixtures: same-site and other-site login frames, code boxes, upload that wants a choice first", () => {
  const at = (path) => new URL(`http://127.0.0.1:5190${path}`);
  const login = topFixture(at("/__qiao_dev/browser/login"), 5191);
  assert.match(login, /<iframe src="http:\/\/127\.0\.0\.1:5191\/__qiao_dev\/browser\/frame-login"/);
  assert.match(topFixture(at("/__qiao_dev/browser/other"), 5191), /127\.0\.0\.1:5191/);
  const boxes = topFixture(at("/__qiao_dev/browser/otp"), 5191);
  assert.equal((boxes.match(/maxlength="1"/g) ?? []).length, 6);
  assert.match(boxes, /if \(true && b\.value/);
  assert.match(topFixture(at("/__qiao_dev/browser/otp?advance=0"), 5191), /if \(false && b\.value/);
  assert.match(topFixture(at("/__qiao_dev/browser/upload"), 5191), /请先选择使用场景/);
  assert.equal(topFixture(at("/__qiao_dev/browser/nope"), 5191), null);
  assert.equal(topFixture(at("/__qiao_dev/debug"), 5191), null);
  assert.match(frameFixture(at("/__qiao_dev/browser/frame-login")), /type="password"/);
  assert.equal(frameFixture(at("/__qiao_dev/browser/login")), null);
  // Framable (the login form goes in an iframe): no frame-blocking headers.
  assert.equal(FIXTURE_HEADERS["x-frame-options"], undefined);
});

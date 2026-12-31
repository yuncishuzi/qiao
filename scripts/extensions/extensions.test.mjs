// Unit tests for the dsh-qiao-extensions plugin's node half: the component
// status the Extensions page reads comes from the launch env the shell sets
// (office.go officeEnv, bsk.go bskEnv), and the browser card's routes.
// Run with the runtime's Node: "$RT/node" --test scripts/extensions/extensions.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

const { componentStatus, createRoutes, externalBrowser, officeStatus } = await import("../../internal/app/plugins/dsh-qiao-extensions/index.js");

test("componentStatus without the components", () => {
  assert.deepEqual(componentStatus({}), {
    office: { ready: false, render: false, error: "", installed: false, installing: false, external: "", waiting: "", at: "" },
    browser: { ready: false, on: false },
  });
});

test("componentStatus reads why the last Office install failed", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const file = join(mkdtempSync(join(tmpdir(), "qiao-office-status-")), "office-status.json");

  writeFileSync(file, JSON.stringify({ ready: false, error: "下载 office.zip 中断（下到 4096/54525952 字节）" }));
  assert.deepEqual(officeStatus(file), { installed: false, installing: false, error: "下载 office.zip 中断（下到 4096/54525952 字节）", external: "", waiting: "", at: "" });
  assert.deepEqual(componentStatus({ QIAO_OFFICE_STATUS_FILE: file }).office, {
    ready: false,
    render: false,
    error: "下载 office.zip 中断（下到 4096/54525952 字节）",
    installed: false,
    installing: false,
    external: "",
    waiting: "",
    at: "",
  });

  // Installed after this launch started (background install, retry): this launch's env is
  // still the old one, so the row says "installed, turns on when idle".
  writeFileSync(file, JSON.stringify({ ready: true, at: "2026-12-01T12:45:00.1Z" }));
  assert.deepEqual(componentStatus({ QIAO_OFFICE_STATUS_FILE: file }).office, {
    ready: false,
    render: false,
    error: "",
    installed: true,
    installing: false,
    external: "",
    waiting: "",
    at: "2026-12-01T12:45:00.1Z",
  });

  // Still installing in the background (dsh started without it): not a failure.
  writeFileSync(file, JSON.stringify({ ready: false, installing: true }));
  assert.equal(componentStatus({ QIAO_OFFICE_STATUS_FILE: file }).office.installing, true);
  assert.equal(componentStatus({ QIAO_OFFICE_STATUS_FILE: file }).office.error, "");
  // Asked to enable while a task runs.
  writeFileSync(file, JSON.stringify({ ready: true, waiting: "busy" }));
  assert.equal(componentStatus({ QIAO_OFFICE_STATUS_FILE: file }).office.waiting, "busy");
  // This launch has Office: a stale "installing" never shows.
  writeFileSync(file, JSON.stringify({ ready: false, installing: true }));
  assert.equal(componentStatus({ QIAO_OFFICE_STATUS_FILE: file, DSH_BUNDLED_PRIMARY_RUNTIME: "/c/office/primary-runtime" }).office.installing, false);

  // An external dsh (DSH_EXE): disabled on purpose, and the row says which one.
  writeFileSync(file, JSON.stringify({ ready: false, error: "当前用的是外部的 dsh（C:/x/dsh.cmd）", external: "C:/x/dsh.cmd" }));
  assert.deepEqual(componentStatus({ QIAO_OFFICE_STATUS_FILE: file }).office, {
    ready: false,
    render: false,
    error: "当前用的是外部的 dsh（C:/x/dsh.cmd）",
    installed: false,
    installing: false,
    external: "C:/x/dsh.cmd",
    waiting: "",
    at: "",
  });

  // No file, bad json, or no path at all: nothing to say beyond "not ready".
  assert.deepEqual(officeStatus(join(tmpdir(), "qiao-no-such-status.json")), {});
  writeFileSync(file, "{not json");
  assert.deepEqual(officeStatus(file), {});
  assert.deepEqual(officeStatus(""), {});
});

test("componentStatus with Office and bsk installed", () => {
  const env = {
    DSH_BUNDLED_PRIMARY_RUNTIME: "/c/office/primary-runtime",
    DSH_BUNDLED_OFFICE_SKILLS: "/c/office/office-skills",
    DSH_BUNDLED_OFFICE_NODE: "/r/node",
    QIAO_BSK_PATH: "/c/bsk/bsk",
  };
  assert.deepEqual(componentStatus(env), {
    office: { ready: true, render: true, error: "", installed: false, installing: false, external: "", waiting: "", at: "" },
    browser: { ready: true, on: true },
  });
});

test("componentStatus when the runtime has no LibreOffice Kit", () => {
  // officeEnv sets DSH_BUNDLED_OFFICE_CLI to "" to switch rendering off.
  const status = componentStatus({ DSH_BUNDLED_PRIMARY_RUNTIME: "/c/office/primary-runtime", DSH_BUNDLED_OFFICE_CLI: "" });
  assert.deepEqual(status.office, { ready: true, render: false, error: "", installed: false, installing: false, external: "", waiting: "", at: "" });
});

test("componentStatus on the cloud computer: Office ready from the image's Python, no component", () => {
  assert.deepEqual(componentStatus({ QIAO_CLOUD_COMPUTER: "1" }).office, { ready: true, render: true, error: "", installed: false, installing: false, external: "", waiting: "", at: "" });
});

/** Calls the handler with a minimal req/res and returns { status, body }. */
async function call(handler, method, path, headers = {}) {
  let status = 200;
  let text = "";
  const res = {
    set statusCode(v) { status = v; },
    writeHead(s) { status = s; },
    end(t = "") { text = t; },
  };
  await handler({ method, url: `/qiao-extensions/v1/${path}`, headers }, res);
  return { status, body: text === "" ? null : JSON.parse(text) };
}

test("browser routes", async () => {
  const calls = [];
  const handler = createRoutes({
    reject: (req) => (req.headers.bad ? 403 : undefined),
    status: async () => ({ browsers: [], connected: calls.length }),
    prepare: async () => {
      calls.push("prepare");
      throw new Error("请告诉用户：安装扩展");
    },
  });
  assert.equal((await call(handler, "GET", "browser", { bad: "1" })).status, 403);
  assert.deepEqual(await call(handler, "GET", "browser"), { status: 200, body: { browsers: [], connected: 0 } });
  assert.equal((await call(handler, "POST", "browser/prepare")).status, 403);
  // ensureBrowser's refusal is for the agent; the page just gets the new status.
  assert.deepEqual(await call(handler, "POST", "browser/prepare", { "x-qiao-extensions": "1" }), { status: 200, body: { browsers: [], connected: 1 } });
  assert.equal((await call(handler, "GET", "nope")).status, 404);
});

test("the office status route answers even without bsk", async () => {
  const handler = createRoutes({
    reject: () => undefined,
    status: async () => ({ ready: false }),
    prepare: async () => {},
    office: () => ({ ready: false, render: false, error: "解压到 office.tmp 时失败（已解开 12 个文件）", installed: false }),
  });
  assert.deepEqual(await call(handler, "GET", "office/status"), {
    status: 200,
    body: { ready: false, render: false, error: "解压到 office.tmp 时失败（已解开 12 个文件）", installed: false },
  });
});

// The external browser's switch is the shell's (extbrowser.go writes the file);
// without the file the launch env is the best guess.
test("externalBrowser reads the shell's switch", async () => {
  const { mkdtemp, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "qex-ext-"));
  const file = join(dir, "external-browser.json");
  assert.deepEqual(externalBrowser({}), { on: false, fetching: false, installed: false, error: "", active: false });
  assert.deepEqual(externalBrowser({ QIAO_BSK_PATH: "/b/bsk", QIAO_EXTERNAL_BROWSER_FILE: file }), { on: true, fetching: false, installed: true, error: "", active: true });
  await writeFile(file, JSON.stringify({ on: true, fetching: true, installed: false }));
  assert.deepEqual(externalBrowser({ QIAO_EXTERNAL_BROWSER_FILE: file }), { on: true, fetching: true, installed: false, error: "", active: false });
  await writeFile(file, JSON.stringify({ on: false, installed: true }));
  assert.deepEqual(componentStatus({ QIAO_EXTERNAL_BROWSER_FILE: file }).browser, { ready: false, on: false });
});

// The Office card reads two separate facts: `ready` (this launch's env, fixed
// for the process) and `installed` (the last install, which a retry updates).
// Judging the retry by `ready` left the user stuck on "not ready" forever.
function loadClient() {
  const { readFileSync } = process.getBuiltinModule("node:fs");
  const { dirname, join } = process.getBuiltinModule("node:path");
  const { fileURLToPath } = process.getBuiltinModule("node:url");
  const file = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-extensions/client.js");
  let exported;
  const window = {
    __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? { createElement: () => null } : {})); } },
  };
  new Function("window", readFileSync(file, "utf8"))(window);
  return { client: exported, window };
}

test("the Office card tells 'this launch works' from 'installed, enable pending' from a failure", () => {
  const { client, window } = loadClient();
  const { officeState, officeAction } = client;
  const t = (key, vars) => (vars ? `${key}:${Object.values(vars).join(",")}` : key);
  window.__QIAO_EXTENSIONS__ = {};
  const row = (live, busy) => {
    const s = officeState(t, live, busy);
    return { kind: s.kind, tone: s.tone, text: s.text, action: officeAction(s.kind) };
  };

  // Installed after this dsh started (the 12-01 Windows case): not an error — no yellow
  // dot (tone is not attention), and the button is 立即启用, not 重试.
  assert.deepEqual(row({ installed: true, ready: false, error: "" }), { kind: "pending", tone: "idle", text: "office.pending", action: "enable" });
  // Asked to enable while a task runs: says it waits for the task.
  assert.deepEqual(row({ installed: true, waiting: "busy" }), { kind: "pending", tone: "idle", text: "office.waitBusy", action: "enable" });
  // Still installing in the background: progress, no dot, no button.
  assert.deepEqual(row({ installing: true }), { kind: "installing", tone: "busy", text: "office.installing", action: "" });
  // A retry or an enable in flight: progress, no button.
  assert.deepEqual(row({ installed: false }, "retrying"), { kind: "retrying", tone: "busy", text: "office.retrying", action: "" });
  assert.deepEqual(row({ installed: true }, "enabling"), { kind: "enabling", tone: "busy", text: "office.enabling", action: "" });
  // Last attempt failed: the reason, shortened for the row, and 重试.
  const failed = row({ installed: false, error: "下载 office.zip 中断" });
  assert.equal(failed.tone, "attention");
  assert.equal(failed.action, "retry");
  assert.match(failed.text, /^office.reason:下载 office.zip 中断/);
  // An external dsh (DSH_EXE): a deliberate mode, explained, no retry offered.
  assert.deepEqual(officeState(t, { external: "C:/x/dsh.cmd", error: "现在用的是外部的 dsh" }), {
    kind: "external",
    tone: "idle",
    text: "office.external",
    external: "C:/x/dsh.cmd",
  });
  assert.equal(officeAction("external"), "");
  // Even while a retry is in flight, an external dsh keeps that explanation.
  assert.equal(officeState(t, { external: "C:/x/dsh.cmd" }, "retrying").text, "office.external");
  // Nothing recorded at all: still a problem, with 重试.
  assert.deepEqual(row(null), { kind: "missing", tone: "attention", text: "office.missing", action: "retry" });
  // This launch has it: the row is ready and offers nothing.
  window.__QIAO_EXTENSIONS__ = { office: { ready: true, render: false } };
  assert.deepEqual(row({ installed: true }), { kind: "ok", tone: "ok", text: "office.noRender", action: "" });
});


// MCP servers: the library the Bots know, the status of every Bot using one,
// and the two calls that change it. The approve call is what was missing: with
// no page calling it, a stdio MCP stayed at needs-approval for good.
test("the MCP rows join the library with each Bot's status", () => {
  const { capabilityRows, capabilityStatus } = loadClient().client;
  const t = (key, vars) => (vars ? `${key}:${Object.values(vars).join(",")}` : key);
  const library = [
    { name: "fs", kind: "mcp", transport: "stdio", command: "npx", args: ["-y", "fs-server"], approved: false },
    { name: "kb", kind: "mcp", transport: "streamable-http", url: "https://kb.example/mcp", approved: true },
    { name: "notes", kind: "skill", content: "..." },
    { name: "pack", kind: "pack", items: ["fs"] },
  ];
  const bots = [
    { id: "b1", name: "小巧", capabilities: ["fs", { name: "kb" }] },
    { id: "b2", name: "陆离", capabilities: ["kb"] },
    { id: "b3", name: "阿岚", capabilities: [] },
  ];
  const statuses = { b1: { fs: { state: "needs-approval" }, kb: { state: "ready" } }, b2: { kb: { state: "error", error: "spawn failed" } } };

  const rows = capabilityRows(library, bots, statuses);
  assert.deepEqual(rows.map((one) => one.name), ["kb", "fs"], "only MCP servers, the ones needing attention first");
  const fs = rows.find((one) => one.name === "fs");
  const kb = rows.find((one) => one.name === "kb");
  assert.deepEqual(fs, {
    name: "fs",
    transport: "stdio",
    command: "npx -y fs-server",
    approved: false,
    off: false,
    scope: "bots",
    status: "needs-approval",
    oauth: false,
    preset: "",
    description: "",
    error: "",
    bots: ["小巧"],
    botIds: ["b1"],
  });
  // A remote one with OAuth and a preset (连接 → Notion…): marked so, and listed with the presets, not here.
  const notion = capabilityRows([{ name: "notion", kind: "mcp", transport: "streamable-http", url: "https://mcp.notion.com/mcp", approved: true, oauth: {}, preset: "notion", scope: "all", description: "Notion" }], bots, {}, { notion: { state: "needs-auth" } })[0];
  assert.equal(notion.oauth, true);
  assert.equal(notion.preset, "notion");
  assert.equal(notion.status, "needs-auth");
  assert.deepEqual(capabilityStatus(t, notion), { tone: "attention", text: "cap.needsAuth" });
  // Turned off in 扩展 (user 12-12): its process ended, whatever the Sessions said before.
  const off = capabilityRows([{ name: "kb", kind: "mcp", transport: "streamable-http", url: "https://kb.example/mcp", approved: true, off: true }], bots, statuses)[0];
  assert.equal(off.status, "off");
  assert.deepEqual(capabilityStatus(t, off), { tone: "idle", text: "cap.off" });
  // kb is ready for one Bot and broken for another: the row shows the one that needs attention.
  assert.equal(kb.status, "error");
  assert.equal(kb.error, "spawn failed");
  assert.equal(kb.command, "https://kb.example/mcp");
  assert.deepEqual(kb.bots, ["小巧", "陆离"]);

  assert.deepEqual(capabilityStatus(t, fs), { tone: "attention", text: "cap.needs" });
  assert.deepEqual(capabilityStatus(t, kb), { tone: "attention", text: "cap.error:spawn failed" });
  assert.deepEqual(capabilityStatus(t, { status: "ready" }), { tone: "ok", text: "cap.ready" });
  assert.deepEqual(capabilityStatus(t, { status: "idle" }), { tone: "idle", text: "cap.idle" });
  assert.deepEqual(capabilityStatus(t, { status: "unattached" }), { tone: "idle", text: "cap.unattached" });

  // Ordering with the states that need no action mixed in: error first, then
  // needs-approval, and idle/unattached last (they used to come first, on -1).
  const mixed = capabilityRows(
    [
      { name: "allowed-idle", kind: "mcp", transport: "stdio", command: "a", approved: true },
      { name: "broken", kind: "mcp", transport: "stdio", command: "b", approved: true },
      { name: "needs", kind: "mcp", transport: "stdio", command: "c", approved: false },
    ],
    [{ id: "b1", name: "小满", capabilities: ["allowed-idle", "broken", "needs"] }],
    { b1: { "allowed-idle": { state: "ready" }, broken: { state: "error", error: "boom" }, needs: { state: "needs-approval" } } },
  );
  assert.deepEqual(mixed.map((one) => one.name), ["broken", "needs", "allowed-idle"]);
  const withIdle = capabilityRows(
    [
      { name: "idle-one", kind: "mcp", transport: "stdio", command: "x", approved: true },
      { name: "broken", kind: "mcp", transport: "stdio", command: "y", approved: true },
      { name: "needs", kind: "mcp", transport: "stdio", command: "z", approved: false },
    ],
    [{ id: "b1", name: "小满", capabilities: ["broken", "needs"] }],
    { b1: { broken: { state: "error", error: "boom" }, needs: { state: "needs-approval" } } },
  );
  assert.deepEqual(withIdle.map((one) => one.name), ["broken", "needs", "idle-one"], "an unused or idle row must not jump the queue");

  // An allowed server nobody uses, and an allowed one without a status yet.
  const idle = capabilityRows([{ name: "solo", kind: "mcp", transport: "stdio", command: "solo", approved: true }], bots, {});
  assert.equal(idle[0].status, "unattached");

  // A server for all Sessions takes its status from the host-wide mount, never "unattached".
  const shared = capabilityRows(
    [
      { name: "ctx7", kind: "mcp", scope: "all", transport: "stdio", command: "npx", approved: true },
      { name: "fresh", kind: "mcp", scope: "all", transport: "stdio", command: "npx", approved: true },
    ],
    [{ id: "b1", name: "小满", capabilities: ["ctx7"] }],
    { b1: { ctx7: { state: "error", error: "per-Bot status is not used" } } },
    { ctx7: { state: "ready" } },
  );
  const ctx7 = shared.find((one) => one.name === "ctx7");
  assert.equal(ctx7.scope, "all");
  assert.equal(ctx7.status, "ready");
  assert.equal(ctx7.error, "");
  assert.deepEqual(ctx7.botIds, ["b1"]);
  assert.equal(shared.find((one) => one.name === "fresh").status, "idle");
});

test("the MCP section reads again while a server is connecting, and stops after", () => {
  const { capabilityPollDelay } = loadClient().client;
  const connecting = [{ name: "a", status: "ready" }, { name: "b", status: "connecting" }];
  assert.equal(capabilityPollDelay(connecting, 0), 1500);
  assert.equal(capabilityPollDelay(connecting, 19), 1500);
  assert.equal(capabilityPollDelay(connecting, 20), 5000);
  assert.equal(capabilityPollDelay([{ name: "a", status: "ready" }, { name: "c", status: "error" }], 0), null);
  assert.equal(capabilityPollDelay([], 0), null);
  assert.equal(capabilityPollDelay(null, 0), null);
});

test("allow and delete post to the Bot endpoint the panel reads", async () => {
  const { approveCapability, deleteCapability, setCapabilityScope } = loadClient().client;
  const sent = [];
  const call = async (endpoint, payload) => (sent.push({ endpoint, payload }), { name: payload.name });

  await approveCapability("fs", call);
  await deleteCapability("fs", call);
  await setCapabilityScope("fs", "all", undefined, call);
  await setCapabilityScope("fs", "bots", ["b1"], call);
  assert.deepEqual(sent, [
    { endpoint: "capability-approve", payload: { name: "fs" } },
    { endpoint: "capability-delete", payload: { name: "fs" } },
    { endpoint: "capability-scope", payload: { name: "fs", scope: "all" } },
    { endpoint: "capability-scope", payload: { name: "fs", scope: "bots", bots: ["b1"] } },
  ]);
});

test("Add on the MCP section: arguments split like a shell line, quotes kept together", () => {
  const { splitArgs } = loadClient().client;
  assert.deepEqual(splitArgs("mcp"), ["mcp"]);
  assert.deepEqual(splitArgs("  mcp   --port 8080 "), ["mcp", "--port", "8080"]);
  assert.deepEqual(splitArgs(`--root "/Volumes/My Disk" 'a b'`), ["--root", "/Volumes/My Disk", "a b"]);
  assert.deepEqual(splitArgs(`--name ""`), ["--name", ""]);
  assert.deepEqual(splitArgs(""), []);
  assert.equal(splitArgs(`"open`), null);
});

test("Add on the MCP section: the form becomes a local-command save for every Session", async () => {
  const { mcpDraft, addCapability } = loadClient().client;
  const exe = "/Applications/CQAIOT Access.app/Contents/MacOS/cqaiot-access";
  const draft = mcpDraft({ name: " cqaiot-access ", command: `"${exe}"`, args: "mcp" }, ["notes"]);
  assert.deepEqual(draft, { payload: { name: "cqaiot-access", kind: "mcp", transport: "stdio", scope: "all", command: exe, args: ["mcp"] } });

  // Names follow qiao-bot's validateCapabilityName; any kind in the library counts as taken.
  assert.equal(mcpDraft({ name: "Bad_Name", command: "x" }).error, "cap.addBadName");
  assert.equal(mcpDraft({ name: "github", command: "x" }).error, "cap.addBadName");
  assert.equal(mcpDraft({ name: "a".repeat(33), command: "x" }).error, "cap.addBadName");
  assert.deepEqual(mcpDraft({ name: "notes", command: "x" }, ["notes"]), { error: "cap.addTaken", field: "name", name: "notes" });
  assert.equal(mcpDraft({ name: "ok", command: "  " }).field, "command");
  assert.equal(mcpDraft({ name: "ok", command: "x", args: `"open` }).field, "args");

  const sent = [];
  await addCapability(draft.payload, async (endpoint, payload) => (sent.push({ endpoint, payload }), payload));
  assert.deepEqual(sent, [{ endpoint: "capability-save", payload: draft.payload }]);
});

test("the MCP section's Add text exists in both languages", () => {
  const src = readFileSync(new URL("../../internal/app/plugins/dsh-qiao-extensions/client.js", import.meta.url), "utf8");
  for (const key of ["cap.add", "cap.addTitle", "cap.addName", "cap.addCommand", "cap.addArgs", "cap.addNote", "cap.addSave", "cap.addCancel", "cap.added", "cap.addBadName", "cap.addTaken", "cap.addNoCommand", "cap.addBadQuote", "cap.addByAgent", "cap.agentPrompt"]) {
    assert.equal(src.split(`"${key}":`).length - 1, 2, key);
  }
});

// The More menus of dsh's entry-customization keep only "Create your plugin": a priority -1 registration in the same
// cell reuses dsh's component and inject, with a pluginNavigation store that is always false.
function fakeSlots() {
  const entries = new Map();
  const listeners = new Map();
  const notify = (slot) => { for (const fn of listeners.get(slot) ?? []) fn(); };
  const list = (slot) => entries.get(slot) ?? [];
  return {
    entries: list,
    subscribe(slot, fn) {
      listeners.set(slot, [...(listeners.get(slot) ?? []), fn]);
      return () => listeners.set(slot, (listeners.get(slot) ?? []).filter((x) => x !== fn));
    },
    register(options, component) {
      const { name, inject, locale, ...rest } = options;
      const entry = { component, inject, locale, options: rest };
      entries.set(name, [...list(name), entry]);
      notify(name);
      return () => { entries.set(name, list(name).filter((x) => x !== entry)); notify(name); };
    },
  };
}

test("the More menus lose 'Browse more plugins' and keep dsh's menu", () => {
  const { shadowEntryMenu } = loadClient().client;
  const slots = fakeSlots();
  const slot = "sidebar.panellist.actions";
  const Menu = () => null;
  const stockHooks = { pluginNavigation: { getSnapshot: () => true, subscribe: () => () => {} }, other: "kept" };
  const browse = () => {};
  const stop = shadowEntryMenu(slots, slot);
  assert.equal(slots.entries(slot).length, 0, "nothing to shadow before dsh registers");

  const offStock = slots.register({ name: slot, id: "entry-customization", locale: "entryCustomization", inject: () => ({ hooks: stockHooks, browsePlugins: browse }) }, Menu);
  const [, shadow] = slots.entries(slot);
  assert.equal(slots.entries(slot).length, 2, "one shadow, not a loop of them");
  assert.equal(shadow.component, Menu);
  assert.equal(shadow.options.id, "entry-customization");
  assert.equal(shadow.options.priority, -1);
  assert.equal(shadow.locale, "entryCustomization");
  const injected = shadow.inject();
  assert.equal(injected.hooks.pluginNavigation.getSnapshot(), false);
  assert.equal(injected.hooks.other, "kept");
  assert.equal(injected.browsePlugins, browse);

  offStock();
  assert.equal(slots.entries(slot).length, 0, "the shadow goes with dsh's entry");
  slots.register({ name: slot, id: "entry-customization", inject: () => ({ hooks: stockHooks }) }, Menu);
  assert.equal(slots.entries(slot).length, 2, "and comes back with it");
  stop();
  assert.equal(slots.entries(slot).length, 1);
});


// client.js reads the global navigator, as in the page.
function setPlatform(platform) {
  Object.defineProperty(globalThis, "navigator", { value: { platform }, configurable: true, writable: true });
}

// The external browser is off by default (2026-12): off, downloading, waiting
// for a restart and "not checked yet" never light the sidebar dot; only a real
// problem while it is on does.
test("the external browser card's states", () => {
  const { client, window } = loadClient();
  const { browserCardState } = client;
  const t = (key, vars) => (vars ? `${key}:${Object.values(vars).join(",")}` : key);
  setPlatform("MacIntel");
  const ext = (fields) => ({ externalBrowser: { on: true, fetching: false, installed: false, error: "", ...fields } });
  const pick = (s) => s && { kind: s.kind, tone: s.tone };

  // A new user: off, nothing fetched.
  assert.deepEqual(pick(browserCardState(t, { ready: false, on: false }, null)), { kind: "off", tone: "idle" });
  assert.deepEqual(pick(browserCardState(t, { ready: false, on: false }, ext({ on: false }))), { kind: "off", tone: "idle" });
  // An old env without `on`: no row means off.
  assert.deepEqual(pick(browserCardState(t, { ready: false }, null)), { kind: "off", tone: "idle" });
  // Turned off while this launch still has the row.
  assert.deepEqual(pick(browserCardState(t, { ready: true, on: true }, ext({ on: false, installed: true }))), { kind: "restart", tone: "idle" });
  // Turned on in this launch: downloading (also before the shell wrote anything), then restart.
  assert.deepEqual(pick(browserCardState(t, { ready: false, on: false }, ext({ fetching: true }))), { kind: "downloading", tone: "busy" });
  assert.deepEqual(pick(browserCardState(t, { ready: false, on: false }, ext({}))), { kind: "downloading", tone: "busy" });
  assert.deepEqual(pick(browserCardState(t, { ready: false, on: false }, ext({ installed: true }))), { kind: "restart", tone: "idle" });
  // A download that gave up is a real problem.
  assert.deepEqual(pick(browserCardState(t, { ready: false, on: true }, ext({ error: "HTTP 404" }))), { kind: "failed", tone: "attention" });
  assert.match(browserCardState(t, { ready: false, on: true }, ext({ error: "HTTP 404" })).text, /^browser.failed:HTTP 404/);
  // On in this launch: not checked yet, then the browser check.
  assert.equal(browserCardState(t, { ready: true, on: true }, null), null);
  assert.equal(browserCardState(t, { ready: true, on: true }, ext({ installed: true })), null);
  assert.deepEqual(pick(browserCardState(t, { ready: true, on: true }, { ...ext({ fetching: true }), downloading: true, browsers: [], connected: 0 })), { kind: "downloading", tone: "busy" });
  assert.deepEqual(pick(browserCardState(t, { ready: true, on: true }, { ...ext({ installed: true }), browsers: [], connected: 1 })), { kind: "connected", tone: "ok" });
  assert.deepEqual(pick(browserCardState(t, { ready: true, on: true }, { ...ext({ error: "boom" }), downloading: true, browsers: [], connected: 0 })), { kind: "failed", tone: "attention" });
});

// Windows has the built-in browser too (dsh-qiao-browser nativeAvailable), so
// an extension that is offline there is not something to fix.
test("builtinBrowser matches dsh-qiao-browser's nativeAvailable", () => {
  const { client, window } = loadClient();
  const t = (key) => key;
  const offline = { browsers: [{ name: "Edge", installed: true, extension: true }], connected: 0 };
  setPlatform("Win32");
  window.chrome = { webview: { postMessage() {} } };
  assert.equal(client.builtinBrowser(), true);
  assert.equal(client.browserState(t, offline).tone, "idle");
  delete window.chrome;
  setPlatform("MacIntel");
  window.webkit = { messageHandlers: { external: { postMessage() {} } } };
  assert.equal(client.builtinBrowser(), true);
  delete window.webkit;
  setPlatform("Linux x86_64");
  assert.equal(client.builtinBrowser(), false);
  assert.equal(client.browserState(t, offline).tone, "attention");
});

// 12-15: an extension older than 0.6 never reaches bsk 0.7; the card says so and offers the update.
test("an extension too old to connect: 扩展版本太旧, not 还没连上", () => {
  const { client } = loadClient();
  const t = (key, vars) => (vars ? `${key}:${Object.values(vars).join(",")}` : key);
  const old = (v) => ({ name: "Chrome", installed: true, extension: true, version: v, outdated: v === "0.5.0" });
  assert.deepEqual(client.browserState(t, { browsers: [old("0.5.0")], connected: 0 }).kind, "outdated");
  assert.equal(client.browserState(t, { browsers: [old("0.5.0")], connected: 0 }).text, "browser.outdated:Chrome");
  // One current extension elsewhere: that one just needs connecting.
  const edge = { name: "Edge", installed: true, extension: true, version: "0.7.0", outdated: false };
  assert.equal(client.browserState(t, { browsers: [old("0.5.0"), edge], connected: 0 }).kind, "offline");
  assert.equal(client.browserState(t, { browsers: [old("0.5.0"), edge], connected: 0 }).name, "Edge");
  // Connected wins, and an older status without versions reads as before.
  assert.equal(client.browserState(t, { browsers: [old("0.5.0")], connected: 1 }).kind, "connected");
  assert.equal(client.browserState(t, { browsers: [{ name: "Chrome", installed: true, extension: true }], connected: 0 }).kind, "offline");
});

// User 12-12: REA, inserted by an Agent straight into the workspace's cordis.patch.yml, ran with 263
// tools and the page showed nothing. MCP servers not added here show too, read only, with where they come from.
test("MCP servers not added on this page show with their tools and where they come from", () => {
  const { otherMcpRows, otherStatus } = loadClient().client;
  const t = (key, vars) => (vars ? `${key}:${Object.values(vars).join(",")}` : key);
  const rows = otherMcpRows([
    { name: "rea", id: "rea-mcp", source: "config", transport: "stdio", command: "node rea.mjs mcp", disabled: false, tools: 263 },
    { name: "acme", id: "acme", source: "plugin", plugin: "@acme/dsh-plugin-acmemcp", transport: "http", command: "https://acme.example/mcp", disabled: false, tools: 12 },
    { name: "old", source: "manager", disabled: true, tools: 0 },
    { name: "reg", source: "registered", tools: 3 },
    { name: "" },
    null,
  ]);
  assert.deepEqual(rows.map((row) => row.name), ["acme", "old", "rea", "reg"]);
  assert.equal(otherStatus(t, rows[3]).text, "cap.otherTools:3 · cap.fromRegistered");
  assert.deepEqual(otherStatus(t, rows[2]), { tone: "ok", text: "cap.otherTools:263 · cap.fromConfig" });
  assert.deepEqual(otherStatus(t, rows[0]), { tone: "ok", text: "cap.otherTools:12 · cap.fromPlugin:@acme/dsh-plugin-acmemcp" });
  assert.deepEqual(otherStatus(t, rows[1]), { tone: "idle", text: "cap.otherOff · cap.fromManager" });
});

test("MCP form: local command with a secret env value, remote URL with a Bearer token or OAuth; edit keeps stored secrets", () => {
  const { mcpFormPayload, formFromItem, secretName } = loadClient().client;
  assert.equal(secretName("notion-x", "api key"), "MCP_NOTION_X_API_KEY");
  const stdio = mcpFormPayload({ name: "fs", transport: "stdio", command: '"/opt/My Tools/fs"', args: `--root "/a b"`, cwd: " /w ", env: [{ key: "API_KEY", value: "s3cret", secret: true }, { key: "MODE", value: "ro" }, { key: "", value: "" }] }, { taken: ["other"] });
  assert.deepEqual(stdio.payload, { name: "fs", kind: "mcp", transport: "stdio", command: "/opt/My Tools/fs", args: ["--root", "/a b"], env: { API_KEY: "$DSH_SECRET_MCP_FS_API_KEY", MODE: "ro" }, cwd: "/w", scope: "all" });
  assert.deepEqual(stdio.secrets, [{ name: "MCP_FS_API_KEY", value: "s3cret" }]);
  assert.equal(stdio.probe.env.API_KEY, "s3cret", "the test uses the value just typed");
  assert.equal(mcpFormPayload({ name: "other", transport: "stdio", command: "x" }, { taken: ["other"] }).error, "cap.addTaken");
  assert.equal(mcpFormPayload({ name: "fs", transport: "stdio", command: "x", env: [{ key: "bad key", value: "v" }] }).error, "cap.badKey");
  const bearer = mcpFormPayload({ name: "api", transport: "streamable-http", url: "https://api.example/mcp", auth: "bearer", token: "tok", headers: [{ key: "X-Team", value: "a" }] });
  assert.deepEqual(bearer.payload.headers, { "X-Team": "a", Authorization: "Bearer $DSH_SECRET_MCP_API_TOKEN" });
  assert.equal(bearer.probe.headers.Authorization, "Bearer tok");
  assert.equal(mcpFormPayload({ name: "api", transport: "streamable-http", url: "ftp://x" }).error, "cap.badUrl");
  assert.equal(mcpFormPayload({ name: "api", transport: "streamable-http", url: "https://x", auth: "bearer", token: "" }).error, "cap.badToken");
  const oauth = mcpFormPayload({ name: "docs", transport: "streamable-http", url: "https://docs.example/mcp", auth: "oauth", clientId: " cid ", oauthScope: "" });
  assert.deepEqual(oauth.payload.oauth, { clientId: "cid" });
  assert.equal(mcpFormPayload({ name: "docs", transport: "streamable-http", url: "https://d", auth: "oauth" }).payload.oauth, true);
  // Edit: stored secrets come back as "leave empty to keep", and saving again keeps the reference.
  const form = formFromItem({ name: "api", transport: "streamable-http", url: "https://api.example/mcp", headers: { "X-Team": "a", Authorization: "Bearer $DSH_SECRET_MCP_API_TOKEN", "X-Key": "$DSH_SECRET_K" } });
  assert.equal(form.auth, "bearer");
  assert.equal(form.tokenStored, "MCP_API_TOKEN");
  assert.deepEqual(form.headers, [{ key: "X-Team", value: "a", secret: false, stored: "" }, { key: "X-Key", value: "", secret: true, stored: "K" }]);
  const again = mcpFormPayload(form, { editing: true });
  assert.deepEqual(again.payload.headers, { "X-Team": "a", "X-Key": "$DSH_SECRET_K", Authorization: "Bearer $DSH_SECRET_MCP_API_TOKEN" });
  assert.deepEqual(again.secrets, []);
  assert.equal(again.payload.scope, undefined, "an edit keeps who may use it");
  assert.equal(formFromItem({ name: "s", transport: "stdio", command: "c", args: ["a b", "x"], env: {} }).args, `"a b" x`);
  assert.equal(formFromItem({ name: "o", transport: "streamable-http", url: "https://o", oauth: { scope: "read" } }).oauthScope, "read");
});

test("MCP sign-in: opens the authorization page once and waits until the attempt ends", async () => {
  const { signIn, probeText } = loadClient().client;
  const opened = [];
  const views = [{ phase: "starting" }, { phase: "waiting-browser", authorizationUrl: "https://auth.example/x" }, { phase: "exchanging" }, { phase: "authorized" }];
  const calls = [];
  const call = async (endpoint, body) => {
    calls.push(endpoint);
    return endpoint === "capability-authorize" ? views.shift() : { attempt: views.shift() };
  };
  const result = await signIn("notion", { call, open: (url) => opened.push(url), wait: async () => {} });
  assert.deepEqual(result, { phase: "authorized", error: "" });
  assert.deepEqual(opened, ["https://auth.example/x"]);
  assert.deepEqual(calls, ["capability-authorize", "capability-authorize-status", "capability-authorize-status", "capability-authorize-status"]);
  const t = (key, vars) => (vars ? `${key}:${Object.values(vars).join(",")}` : key);
  assert.equal(probeText(t, { ok: true, tools: 3 }), "cap.testOk:3");
  assert.equal(probeText(t, { ok: false, needsAuth: true }), "cap.needsAuth");
  assert.equal(probeText(t, { ok: false, message: "boom" }), "cap.testFail:boom");
});

test("connector previews: the official svg for the language, only for known connectors, none when the package is absent", async () => {
  const { connectorPreview } = await import("../../internal/app/plugins/dsh-qiao-extensions/index.js");
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = process.getBuiltinModule("node:fs");
  const { join } = process.getBuiltinModule("node:path");
  const { tmpdir } = process.getBuiltinModule("node:os");
  const { pathToFileURL } = process.getBuiltinModule("node:url");
  const root = mkdtempSync(join(tmpdir(), "qiao-preview-"));
  try {
    mkdirSync(join(root, "lib", "assets", "previews"), { recursive: true });
    writeFileSync(join(root, "lib", "index.js"), "");
    writeFileSync(join(root, "lib", "assets", "previews", "notion.zh-aaa.svg"), "<svg>zh</svg>");
    writeFileSync(join(root, "lib", "assets", "previews", "notion-bbb.svg"), "<svg>en</svg>");
    const resolve = () => pathToFileURL(join(root, "lib", "index.js")).href;
    assert.equal(connectorPreview("notion", "zh", { resolve }), "<svg>zh</svg>");
    assert.equal(connectorPreview("notion", "en", { resolve }), "<svg>en</svg>");
    assert.equal(connectorPreview("linear", "zh", { resolve }), null, "no file for it");
    assert.equal(connectorPreview("../secret", "zh", { resolve }), null, "only known connectors");
    assert.equal(connectorPreview("notion", "zh", { resolve: () => { throw new Error("not installed"); } }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// 「插件」分区直接列出用户自己装的插件（同 dsh「已安装」里非官方的那些），能按包名搜。
test("the plugins section lists the user's own installed bundles, not shipped ones", () => {
  const { client } = loadClient();
  const rows = client.pluginRows([
    { name: "@deepseek-ai/dsh-base", official: true, installed: true, enabled: true },
    { name: "@deepseek-ai/dsh-client-ui-connectors", official: true, installed: false, enabled: false },
    { name: "zeta-tool", official: false, installed: true, enabled: false, description: "manifest text" },
    { name: "acmemcp-qiao", official: false, installed: true, enabled: true, meta: { title: { en: "CQ MCP", zh: "远山" }, description: "工具", icon: "data:image/png;base64,AA" } },
    { name: "broken-one", official: false, installed: false, enabled: true, error: { code: "operation-error" } },
    { name: "not-mine", official: false, installed: false, enabled: false },
    { name: "evil-icon", official: false, installed: true, enabled: true, meta: { icon: "javascript:alert(1)" } },
  ]);
  assert.deepEqual(rows.map((row) => row.name), ["broken-one", "acmemcp-qiao", "evil-icon", "zeta-tool"]);
  const acme = rows.find((row) => row.name === "acmemcp-qiao");
  assert.equal(acme.enabled, true);
  assert.equal(acme.description, "工具");
  assert.equal(acme.icon, "data:image/png;base64,AA");
  assert.equal(rows.find((row) => row.name === "evil-icon").icon, "");
  assert.equal(rows.find((row) => row.name === "zeta-tool").description, "manifest text");
  assert.equal(rows.find((row) => row.name === "broken-one").broken, true);
  assert.deepEqual(client.pluginRows(undefined), []);
});

test("the plugins section's text exists in both languages", () => {
  const src = readFileSync(new URL("../../internal/app/plugins/dsh-qiao-extensions/client.js", import.meta.url), "utf8");
  const keys = [...new Set([...src.matchAll(/t\("((?:plugins|install)\.[A-Za-z]+)"/g)].map((m) => m[1]))];
  assert.ok(keys.length > 10);
  for (const key of keys) assert.equal(src.split(`"${key}":`).length - 1, 2, key);
});

// 网页选的 .tgz 拿不到本机路径：传上来存一份，回绝对路径给 dsh 装。
test("plugin-package saves a gzip .tgz under the package dir and returns its path", async () => {
  const { mkdtemp, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join, isAbsolute } = await import("node:path");
  const dir = join(await mkdtemp(join(tmpdir(), "qex-pkg-")), "pkgs");
  const handler = createRoutes({ reject: () => undefined, status: async () => ({}), prepare: async () => {}, packages: dir });
  const post = async (name, bytes, headers = { "x-qiao-extensions": "1" }) => {
    let status = 0;
    let text = "";
    const req = {
      method: "POST",
      url: `/qiao-extensions/v1/plugin-package?name=${encodeURIComponent(name)}`,
      headers,
      async *[Symbol.asyncIterator]() { yield Buffer.from(bytes); },
    };
    await handler(req, { set statusCode(v) { status = v; }, writeHead(s) { status = s; }, end(t = "") { text = t; } });
    return { status, body: text === "" ? null : JSON.parse(text) };
  };
  const gz = [0x1f, 0x8b, 8, 0, 1, 2, 3];
  assert.equal((await post("a.tgz", gz, {})).status, 403);
  const ok = await post("../../我的 插件-1.0.0.tgz", gz);
  assert.equal(ok.status, 200);
  assert.ok(isAbsolute(ok.body.path));
  assert.ok(ok.body.path.startsWith(dir + "/") || ok.body.path.startsWith(dir + "\\"));
  assert.match(ok.body.path, /[0-9a-f]{12}-1\.0\.0\.tgz$|[0-9a-f]{12}-[A-Za-z0-9._-]*1\.0\.0\.tgz$/);
  assert.deepEqual([...await readFile(ok.body.path)], gz);
  // Same bytes again land on the same file.
  assert.equal((await post("../../我的 插件-1.0.0.tgz", gz)).body.path, ok.body.path);
  assert.equal((await post("x.zip", gz)).status, 400);
  assert.equal((await post("x.tgz", [1, 2, 3])).body.error.code, "not_gzip");
  assert.equal((await post("x.tar.gz", gz)).status, 200);
  // A name that is all Chinese keeps its extension: the stem falls back to "package".
  const zh = await post("我的插件.TGZ", gz);
  assert.equal(zh.status, 200);
  assert.match(zh.body.path, /[0-9a-f]{12}-package\.tgz$/);
});

// 不是 .tgz 的压缩包用系统 tar 解开，回插件那层文件夹（外面多套一层、带 __MACOSX 也能找到）。
test("plugin-package unpacks other archives and finds the plugin folder", async (t) => {
  const { mkdtemp, mkdir, writeFile, readFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const { savePackage, packageRoot } = await import("../../internal/app/plugins/dsh-qiao-extensions/index.js");
  const work = await mkdtemp(join(tmpdir(), "qex-arc-"));
  const src = join(work, "src");
  await mkdir(join(src, "my-plugin", "lib"), { recursive: true });
  await mkdir(join(src, "__MACOSX"), { recursive: true });
  await writeFile(join(src, "my-plugin", "package.json"), '{"name":"my-plugin"}');
  await writeFile(join(src, "my-plugin", "lib", "index.js"), "export {}");
  execFileSync("tar", ["-cf", join(work, "p.tar"), "-C", src, "my-plugin", "__MACOSX"]);
  const dir = join(work, "pkgs");
  const tarBytes = await readFile(join(work, "p.tar"));
  const path = await savePackage(dir, "我的插件.tar", tarBytes);
  assert.ok(path.startsWith(join(dir, "")));
  assert.ok(path.endsWith(join("-package", "my-plugin")), path);
  assert.equal(await readFile(join(path, "package.json"), "utf8"), '{"name":"my-plugin"}');
  // Same content again: the folder already unpacked is reused.
  assert.equal(await savePackage(dir, "我的插件.tar", tarBytes), path);
  // No package.json anywhere: not a plugin.
  await mkdir(join(work, "empty", "a"), { recursive: true });
  await writeFile(join(work, "empty", "a", "x.txt"), "x");
  execFileSync("tar", ["-cf", join(work, "e.tar"), "-C", join(work, "empty"), "a"]);
  await assert.rejects(savePackage(dir, "e.tar", await readFile(join(work, "e.tar"))), { code: "not_plugin" });
  await assert.rejects(savePackage(dir, "bad.zip", Buffer.from("not a zip at all")), { code: "bad_archive" });
  await assert.rejects(savePackage(dir, "x.exe", tarBytes), { code: "bad_name" });
  // A picked folder with one wrapper level.
  assert.equal(await packageRoot(src), join(src, "my-plugin"));
  assert.equal(await packageRoot(join(work, "empty")), null);
  // zip needs bsdtar (macOS, Windows); GNU tar cannot read it.
  let bsd = false;
  try { bsd = /bsdtar/.test(execFileSync("tar", ["--version"]).toString()); } catch {}
  if (!bsd) { t.diagnostic("no bsdtar: zip not checked"); return; }
  execFileSync("zip", ["-qr", join(work, "p.zip"), "my-plugin", "__MACOSX"], { cwd: src });
  const zipped = await savePackage(dir, "p.zip", await readFile(join(work, "p.zip")));
  assert.ok(zipped.endsWith(join("-p", "my-plugin")), zipped);
});

test("plugin-folder answers the plugin level of a picked folder", async () => {
  const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const work = await mkdtemp(join(tmpdir(), "qex-fold-"));
  await mkdir(join(work, "outer", "inner"), { recursive: true });
  await writeFile(join(work, "outer", "inner", "package.json"), "{}");
  const handler = createRoutes({ reject: () => undefined, status: async () => ({}), prepare: async () => {} });
  const h = { "x-qiao-extensions": "1" };
  assert.deepEqual(await call(handler, "POST", `plugin-folder?path=${encodeURIComponent(join(work, "outer"))}`, h), { status: 200, body: { path: join(work, "outer", "inner") } });
  assert.equal((await call(handler, "POST", `plugin-folder?path=${encodeURIComponent(work + "/nope")}`, h)).status, 400);
  assert.equal((await call(handler, "POST", "plugin-folder?path=relative/dir", h)).status, 400);
});

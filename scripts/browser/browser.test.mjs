// Unit tests for the dsh-qiao-browser plugin's pure parts: what the address
// bar opens and how host reports become tab state. The browser half is one
// ModuleLoader factory, so it is loaded with a stub loader and stub React;
// nothing here touches the DOM or the native view.
// Run with the runtime's Node: "$RT/node" --test scripts/browser/browser.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-browser/client.js");

const win = {};

function loadClient(origin = "http://127.0.0.1:51234") {
  let exported;
  const window = Object.assign(win, {
    location: { origin },
    __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } },
  });
  const stubRequire = (name) => {
    if (name === "react") return { createElement: () => null };
    return {};
  };
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  return exported;
}

const client = loadClient();
const { DICTS, resolveInput, receive, states, lastUrls, openers, snapshotters } = client.__test;

test("the plugin exports apply and its injected services", () => {
  assert.equal(typeof client.apply, "function");
  assert.deepEqual(client.inject, ["locale", "slots", "sidebarRight", "sidebarRightTabs"]);
});

test("dictionaries carry the same keys", () => {
  assert.deepEqual(Object.keys(DICTS.en).sort(), Object.keys(DICTS.zh).sort());
});

test("addresses open as typed, bare hosts get https", () => {
  assert.deepEqual(resolveInput("https://example.com/a?b=1"), { url: "https://example.com/a?b=1" });
  assert.deepEqual(resolveInput("  example.com/docs "), { url: "https://example.com/docs" });
  assert.deepEqual(resolveInput("localhost:3000"), { url: "http://localhost:3000/" });
  assert.deepEqual(resolveInput("127.0.0.1:8080/x"), { url: "http://127.0.0.1:8080/x" });
  assert.deepEqual(resolveInput("http://localhost:3000"), { url: "http://localhost:3000/" });
  assert.equal(resolveInput("   "), null);
});

test("anything else is searched", () => {
  assert.deepEqual(resolveInput("wails 内嵌浏览器"), { url: "https://www.bing.com/search?q=" + encodeURIComponent("wails 内嵌浏览器") });
  assert.deepEqual(resolveInput("qiao"), { url: "https://www.bing.com/search?q=qiao" });
  assert.deepEqual(resolveInput("javascript:alert(1)"), { url: "https://www.bing.com/search?q=" + encodeURIComponent("javascript:alert(1)") });
  assert.deepEqual(resolveInput("file:///etc/passwd"), { url: "https://www.bing.com/search?q=" + encodeURIComponent("file:///etc/passwd") });
});

test("credentials are dropped and Qiao's own origin is refused", () => {
  assert.deepEqual(resolveInput("https://user:pw@example.com/"), { url: "https://example.com/" });
  assert.deepEqual(resolveInput("http://127.0.0.1:51234/#/settings"), { error: "error.application" });
});

test("host reports become tab state; a failure stays until the next load starts", () => {
  receive({ id: "t1", url: "https://a.com/", title: "A", loading: true, canGoBack: false, canGoForward: false });
  assert.deepEqual(states.get("t1"), { url: "https://a.com/", title: "A", loading: true, canGoBack: false, canGoForward: false, agentActive: false, takenOver: false, remote: "", remoteAway: "", awayPicture: "", profile: "", askAt: 0, error: undefined });
  receive({ id: "t1", url: "https://a.com/", title: "A", loading: true, agentActive: true });
  assert.equal(states.get("t1").agentActive, true);
  receive({ id: "t1", url: "https://a.com/", title: "A", loading: true, takenOver: true });
  assert.deepEqual([states.get("t1").agentActive, states.get("t1").takenOver], [false, true]);
  assert.equal(lastUrls.get("t1"), "https://a.com/");

  receive({ id: "t1", url: "https://a.com/", title: "A", loading: false, canGoBack: true, error: { code: -1003, description: "找不到服务器" } });
  assert.deepEqual(states.get("t1").error, { code: -1003, description: "找不到服务器" });
  receive({ id: "t1", url: "https://a.com/", title: "A", loading: false, canGoBack: true });
  assert.equal(states.get("t1").error.code, -1003);
  receive({ id: "t1", url: "https://b.com/", title: "", loading: true, canGoBack: true });
  assert.equal(states.get("t1").error, undefined);
});

test("the host's ask to take over is kept with when it came, until the next ask", () => {
  receive({ id: "ask", url: "https://a.com/", agentActive: true });
  assert.equal(states.get("ask").askAt, 0);
  const before = Date.now();
  receive({ id: "ask", url: "https://a.com/", agentActive: true, askTakeover: true });
  const at = states.get("ask").askAt;
  assert.ok(at >= before);
  // Later reports without the ask keep the time: the card stays up for its while.
  receive({ id: "ask", url: "https://a.com/", agentActive: true });
  assert.equal(states.get("ask").askAt, at);
});

test("a popup request goes to the tab's opener; junk is ignored", () => {
  const opened = [];
  openers.set("t2", (url) => opened.push(url));
  receive({ id: "t2", url: "https://a.com/", open: "https://b.com/x" });
  assert.deepEqual(opened, ["https://b.com/x"]);
  receive(null);
  receive({ url: "https://no-id.com/" });
  assert.equal(states.has(undefined), false);
});

test("a snapshot goes to the tab that asked for it and is not kept as state", () => {
  const got = [];
  snapshotters.set("t3", (url) => got.push(url));
  receive({ id: "t3", url: "https://a.com/", title: "A", loading: false, snapshot: "data:image/jpeg;base64,AAAA" });
  receive({ id: "t3", url: "https://a.com/", title: "A", loading: false, snapshot: "" });
  receive({ id: "t4", url: "https://b.com/", snapshot: "data:image/jpeg;base64,BBBB" });
  assert.deepEqual(got, ["data:image/jpeg;base64,AAAA", ""]);
  assert.equal("snapshot" in states.get("t3"), false);
});

test("freeze carries the colour of the dialog masks over the whole tab", () => {
  const { maskOver, parseColor } = client.__test;
  assert.deepEqual(parseColor("rgba(0, 0, 0, 0.24)"), [0, 0, 0, 0.24]);
  assert.deepEqual(parseColor("rgb(10 20 30 / 50%)"), [10, 20, 30, 0.5]);
  assert.equal(parseColor("transparent"), null);
  const rect = { left: 800, top: 100, right: 1400, bottom: 900, width: 600, height: 800 };
  const el = (box, styles, contains = false) => ({ getBoundingClientRect: () => box, contains: () => contains, styles });
  const full = { left: 0, top: 0, right: 1440, bottom: 900 };
  const base = { content: "none", display: "block", visibility: "visible", backgroundColor: "rgba(0, 0, 0, 0)", opacity: "1", animationName: "none", transitionProperty: "all", transitionDuration: "0s" };
  const style = (over) => ({ ...base, ...over });
  const run = (stack) => {
    const saved = [globalThis.document, globalThis.getComputedStyle];
    globalThis.document = { elementsFromPoint: () => stack };
    globalThis.getComputedStyle = (e, pseudo) => e.styles[pseudo ?? ""] ?? base;
    try {
      return maskOver(rect, {});
    } finally {
      [globalThis.document, globalThis.getComputedStyle] = saved;
    }
  };
  const page = el(full, { "": style({ backgroundColor: "rgb(255, 255, 255)" }) }, true);
  // Qiao's settings: a 24% black mask; the dialog panel beside the tab does not count.
  const panel = el({ left: 320, top: 100, right: 1120, bottom: 800 }, { "": style({ backgroundColor: "rgb(255, 255, 255)" }) });
  assert.deepEqual(run([panel, el(full, { "": style({ backgroundColor: "rgba(0, 0, 0, 0.24)" }) }), page]), [0, 0, 0, 0.24]);
  // dsh's mask: the colour is on ::after, fading in, so it counts at its end.
  const fading = el(full, { "::after": style({ content: '""', backgroundColor: "rgba(20, 30, 40, 0.4)", opacity: "0.1", animationName: "enter" }) });
  assert.deepEqual(run([fading, page]), [20, 30, 40, 0.4]);
  // Two masks stack.
  const top = el(full, { "": style({ backgroundColor: "rgba(255, 255, 255, 0.5)" }) });
  const under = el(full, { "": style({ backgroundColor: "rgba(0, 0, 0, 0.5)" }) });
  assert.deepEqual(run([top, under, page]), [170, 170, 170, 0.75]);
  // No mask (a menu), or something opaque over the whole tab: nothing to lay.
  assert.equal(run([page]), null);
  assert.equal(run([el(full, { "": style({ backgroundColor: "rgb(30, 30, 30)" }) }), page]), null);
});

test("the Windows host's placed receipt goes to the tab waiting to drop its freeze picture", () => {
  const { placers } = client.__test;
  let calls = 0;
  placers.set("t5", () => { calls++; });
  receive({ id: "t5", url: "https://a.com/", placed: true });
  receive({ id: "t5", url: "https://a.com/" });
  receive({ id: "t6", url: "https://b.com/", placed: true });
  receive({ id: "t5", url: "https://a.com/", placed: "yes" });
  assert.equal(calls, 1);
  assert.equal("placed" in states.get("t5"), false);
  placers.delete("t5");
});

test("the host's open request reuses the session's agent tab and reveals it", () => {
  const { agentOpener, agentTabs } = client.__test;
  const posted = [];
  win.webkit = { messageHandlers: { external: { postMessage: (m) => posted.push(JSON.parse(m.slice("qiao:browser:".length))) } } };
  const calls = [];
  const actions = { setExpanded: (s, v) => calls.push(["expand", s, v]), focusTab: (s, id) => calls.push(["focus", s, id]) };
  const sidebar = {
    mounted: { getSnapshot: () => "s1" },
    actionsFor: (s) => (s === "s1" ? actions : undefined),
    tabsIn: () => [{ id: "tab-7" }],
    openTabIn: (...args) => calls.push(["open", ...args]),
  };
  const open = agentOpener(sidebar);

  agentTabs.set("s1", "tab-7");
  open({ req: 4, session: "s1", url: "https://a.com/" });
  assert.deepEqual(posted.pop(), { op: "bind", req: 4, id: "tab-7", session: "s1", fresh: false });
  assert.deepEqual(calls, [["expand", "s1", true], ["focus", "s1", "tab-7"]]);

  // The tab was closed: open a new one in that session; its body answers once mounted.
  calls.length = 0;
  agentTabs.delete("s1");
  open({ req: 5, session: "s1", url: "https://b.com/" });
  assert.equal(posted.length, 0);
  assert.deepEqual(calls[1], ["open", "s1", "browser", { params: { url: "https://b.com/", agent: "s1", req: 5, profile: "" } }]);
  open({ req: 8, session: "s1", url: "", profile: "11111111-2222-4333-8444-555555555555" });
  assert.equal(calls.at(-1)[3].params.profile, "11111111-2222-4333-8444-555555555555");
});

test("the host's close request takes the session's agent tab out of the sidebar", () => {
  const { agentCloser, agentTabs } = client.__test;
  const closed = [];
  const sidebar = { closeIn: (...args) => closed.push(args) };
  const close = agentCloser(sidebar);

  agentTabs.set("s9", "tab-9");
  close({ session: "s9", view: "tab-9" });
  assert.deepEqual(closed, [["s9", "tab-9"]]);

  // A tab that is not this session's agent tab, or a request that makes no sense, closes nothing.
  close({ session: "s9", view: "tab-other" });
  close({ session: "s0", view: "tab-9" });
  close({ req: 1 });
  close(null);
  assert.equal(closed.length, 1);
  agentTabs.delete("s9");
});

test("tabs with the same dsh id in different sessions get their own native view", () => {
  const { viewId, tabIdOf, agentOpener, agentCloser, agentTabs } = client.__test;
  // dsh numbers tabs per session (tab1, tab2, …): the native view id carries the session.
  const a = viewId("sess-a", "tab2");
  const b = viewId("sess-b", "tab2");
  assert.notEqual(a, b);
  assert.match(a, /^[A-Za-z0-9:_.-]{1,128}$/);
  assert.match(viewId("x".repeat(200), "tab12"), /^[A-Za-z0-9:_.-]{1,128}$/);
  assert.equal(tabIdOf(a), "tab2");
  assert.equal(tabIdOf("bot-s1"), "bot-s1");
  // The Bot column passes no session: its ids are per session already.
  assert.equal(viewId(undefined, "bot-s1"), "bot-s1");

  const posted = [];
  win.webkit = { messageHandlers: { external: { postMessage: (m) => posted.push(JSON.parse(m.slice("qiao:browser:".length))) } } };
  const calls = [];
  const actions = { setExpanded: () => {}, focusTab: (s, id) => calls.push(["focus", s, id]) };
  const sidebar = {
    mounted: { getSnapshot: () => "sess-a" },
    actionsFor: () => actions,
    tabsIn: () => [{ id: "tab2" }],
    openTabIn: () => assert.fail("opened"),
    closeIn: (...args) => calls.push(["close", ...args]),
  };
  agentTabs.set("sess-a", a);
  agentOpener(sidebar)({ req: 40, session: "sess-a", url: "" });
  assert.deepEqual(posted.pop(), { op: "bind", req: 40, id: a, session: "sess-a", fresh: false });
  assert.deepEqual(calls.pop(), ["focus", "sess-a", "tab2"]);
  agentCloser(sidebar)({ session: "sess-a", view: a });
  assert.deepEqual(calls.pop(), ["close", "sess-a", "tab2"]);
  agentTabs.delete("sess-a");
});

test("the host's open request fails fast for a session not on screen", () => {
  const { agentOpener } = client.__test;
  const posted = [];
  win.webkit = { messageHandlers: { external: { postMessage: (m) => posted.push(JSON.parse(m.slice("qiao:browser:".length))) } } };
  const sidebar = { mounted: { getSnapshot: () => "other" }, actionsFor: () => ({}), tabsIn: () => [], openTabIn: () => assert.fail("opened") };
  agentOpener(sidebar, 0)({ req: 6, session: "s1", url: "" });
  assert.deepEqual(posted, [{ op: "bindfail", req: 6, reason: "other-session" }]);
  agentOpener({ actionsFor: () => undefined, openTabIn: () => assert.fail("opened") }, 0)({ req: 7, session: "s2", url: "" });
  assert.deepEqual(posted[1], { op: "bindfail", req: 7, reason: "not-ready" });
});

test("the host's open request waits for a sidebar that is still setting up", async () => {
  const { agentOpener } = client.__test;
  const posted = [];
  win.webkit = { messageHandlers: { external: { postMessage: (m) => posted.push(JSON.parse(m.slice("qiao:browser:".length))) } } };
  let ready = false;
  const opened = [];
  const sidebar = {
    mounted: { getSnapshot: () => (ready ? "s3" : undefined) },
    actionsFor: () => (ready ? { setExpanded: () => {} } : undefined),
    tabsIn: () => [],
    openTabIn: (...args) => opened.push(args),
  };
  agentOpener(sidebar, 2000)({ req: 9, session: "s3", url: "https://a.com/" });
  setTimeout(() => { ready = true; }, 300);
  await new Promise((r) => setTimeout(r, 700));
  assert.deepEqual(posted, []);
  assert.equal(opened.length, 1);
  assert.equal(opened[0][0], "s3");
});

test("the profile list from the host is kept and names resolve with the default as fallback", () => {
  const { receiveProfiles, profileName, getProfiles } = client.__test;
  receiveProfiles({ profiles: [{ id: "a", name: "默认" }, { id: "b", name: "工作号" }, { id: 3 }], default: "a", supported: true, error: "" });
  assert.deepEqual(getProfiles().profiles, [{ id: "a", name: "默认" }, { id: "b", name: "工作号" }]);
  assert.equal(profileName(getProfiles(), "b"), "工作号");
  assert.equal(profileName(getProfiles(), "gone"), "默认");
  receiveProfiles({ profiles: [{ id: "a", name: "默认" }], default: "a", supported: false });
  assert.equal(getProfiles().supported, false);
  receiveProfiles(null);
  assert.equal(getProfiles().profiles.length, 1, "junk is ignored");
});

test("host reports keep the tab's profile", () => {
  receive({ id: "t9", url: "https://a.com/", profile: "b" });
  assert.equal(states.get("t9").profile, "b");
});

test("off macOS the plugin registers nothing (Windows comes later)", () => {
  const saved = win.webkit;
  delete win.webkit;
  try {
    const touched = [];
    const ctx = new Proxy({}, { get: (_t, key) => (key === "then" ? undefined : (...args) => touched.push([key, args])) });
    client.apply(ctx);
    assert.deepEqual(touched, []);
  } finally {
    if (saved !== undefined) win.webkit = saved;
  }
});

test("on macOS it adds a 内置浏览器 card ahead of the external browser on the 扩展 page", () => {
  const savedNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const savedDoc = globalThis.document;
  const savedWebkit = win.webkit;
  Object.defineProperty(globalThis, "navigator", { value: { platform: "MacIntel" }, configurable: true });
  globalThis.document = { getElementById: () => ({}) };
  win.webkit = { messageHandlers: { external: { postMessage() {} } } };
  try {
    const registered = [];
    const ctx = {
      locale: { register() {}, bind: () => (key) => key },
      effect() {},
      inject() {},
      sidebarRight: {},
      sidebarRightTabs: { register() {} },
      slots: { inject: (_name, make) => make(), register: (options, component) => registered.push({ options, component }) },
    };
    client.apply(ctx);
    const card = registered.find((r) => r.options.name === "qiao.extensions.ability");
    assert.ok(card, "registered on the 扩展 page");
    assert.equal(card.options.id, "qiao-browser");
    assert.ok(card.options.order < 0, "before the external browser card");
    assert.equal(card.options.label(), "ext.title");
    // Bot mode: the Bot page's browser column and its header switch.
    assert.ok(registered.some((r) => r.options.name === "qiao.bot.side"), "fills the Bot page's browser column");
    assert.ok(registered.some((r) => r.options.name === "qiao.bot.head.tool"), "fills the Bot header's browser switch");
  } finally {
    if (savedNav) Object.defineProperty(globalThis, "navigator", savedNav);
    else delete globalThis.navigator;
    if (savedDoc === undefined) delete globalThis.document;
    else globalThis.document = savedDoc;
    if (savedWebkit === undefined) delete win.webkit;
    else win.webkit = savedWebkit;
  }
});

// Bot mode: dsh's right sidebar is hidden behind the Bot page (a panel), so a
// Bot's browser lives in the Bot page's own right column (qiao.bot.side).
const seen = { isConnected: true, getClientRects: () => [{}] };
const hiddenEl = { isConnected: true, getClientRects: () => [] };

function capture() {
  const posted = [];
  win.webkit = { messageHandlers: { external: { postMessage: (m) => posted.push(JSON.parse(m.slice("qiao:browser:".length))) } } };
  return posted;
}

test("Bot column ids: one tab per session; background ids follow the host's safeName", () => {
  const { sideTabId, backgroundId } = client.__test;
  assert.equal(sideTabId("2f6c-ab_9"), "bot-2f6c-ab_9");
  assert.equal(sideTabId("a/b:c"), "bot-abc");
  assert.match(sideTabId("x".repeat(300)), /^[A-Za-z0-9:_.-]{1,128}$/, "fits the shell's tab id pattern");
  assert.equal(backgroundId("s:1/2"), "bg-s12");
  assert.equal(backgroundId("y".repeat(100)), "bg-" + "y".repeat(64), "safeName stops at 64");
});

test("a Bot on screen with its column closed works off screen: the column does not pop open (§27)", () => {
  const { agentOpener, claimSide, sideOf, setSide } = client.__test;
  const posted = capture();
  const sidebar = { openTabIn: () => assert.fail("used dsh's sidebar"), actionsFor: () => assert.fail("asked dsh's sidebar") };
  const release = claimSide("b1", seen);
  try {
    agentOpener(sidebar, 0)({ req: 21, session: "b1", url: "https://a.com/", profile: "" });
    assert.equal(sideOf("b1").open, false, "stays closed");
    assert.deepEqual(posted, [{ op: "bindfail", req: 21, reason: "other-session" }], "the host opens a background page");
  } finally {
    release();
    setSide("b1", { open: false, ask: null, dismissed: false });
  }
});

test("the Bot's page size is the column's page: its width, 16:9", () => {
  const { botPageSize } = client.__test;
  assert.deepEqual(botPageSize(720), { w: 703, h: 395 });
  assert.deepEqual(botPageSize(100), { w: 240, h: 135 });
});

test("with the column already open its tab body takes the request", () => {
  const { agentOpener, claimSide, setSide, starters, sideTabId } = client.__test;
  capture();
  const asked = [];
  const release = claimSide("b2", seen);
  starters.set(sideTabId("b2"), (ask) => asked.push(ask));
  try {
    setSide("b2", { open: true, ask: null });
    agentOpener({}, 0)({ req: 22, session: "b2", url: "", profile: "" });
    assert.deepEqual(asked, [{ req: 22, url: "", profile: "" }]);
  } finally {
    starters.delete(sideTabId("b2"));
    release();
    setSide("b2", { open: false, ask: null });
  }
});

test("in Bot mode another Bot's session fails fast and gets a background page", () => {
  const { agentOpener, claimSide } = client.__test;
  const posted = capture();
  const release = claimSide("b3", seen);
  try {
    agentOpener({ actionsFor: () => undefined }, 4000)({ req: 23, session: "other", url: "" });
    assert.deepEqual(posted, [{ op: "bindfail", req: 23, reason: "other-session" }], "no 4 s wait for a sidebar that is hidden");
  } finally {
    release();
  }
});

test("a Bot page that is mounted but hidden does not count as on screen", () => {
  const { agentOpener, claimSide, sideOf } = client.__test;
  const posted = capture();
  const release = claimSide("b4", hiddenEl);
  try {
    agentOpener({ actionsFor: () => undefined }, 0)({ req: 24, session: "b4", url: "" });
    assert.equal(sideOf("b4").open, false);
    assert.deepEqual(posted, [{ op: "bindfail", req: 24, reason: "not-ready" }], "back to the Agent-mode path");
  } finally {
    release();
  }
});

test("the host's close request for a Bot column page drops it and hides the column", () => {
  const { agentCloser, agentTabs, setSide, sideOf, sideTabId } = client.__test;
  const id = sideTabId("b5");
  agentTabs.set("b5", id);
  receive({ id, url: "https://a.com/" });
  setSide("b5", { open: true, ask: { req: 1, url: "", profile: "" } });
  agentCloser({ closeIn: () => assert.fail("closed in dsh's sidebar") })({ session: "b5", view: id });
  assert.equal(agentTabs.has("b5"), false);
  assert.equal(states.has(id), false);
  assert.equal(lastUrls.has(id), false);
  assert.deepEqual([sideOf("b5").open, sideOf("b5").ask], [false, null]);
});

test("closing the Bot browser by hand destroys its column page and background page, not just hides them", () => {
  const { userCloseSide, agentTabs, setSide, sideOf, sideTabId, backgroundId, starters } = client.__test;
  const posted = capture();
  const id = sideTabId("b6");
  const bg = backgroundId("b6");
  agentTabs.set("b6", id);
  receive({ id, url: "https://a.com/" });
  receive({ id: bg, url: "https://b.com/" });
  setSide("b6", { open: true, ask: { req: 61, url: "", profile: "" } });
  userCloseSide("b6");
  assert.deepEqual(posted, [
    { op: "bindfail", req: 61, reason: "closed" },
    { op: "close", id },
    { op: "close", id: bg },
  ]);
  assert.equal(agentTabs.has("b6"), false);
  assert.equal(states.has(id) || states.has(bg), false);
  assert.deepEqual([sideOf("b6").open, sideOf("b6").ask, sideOf("b6").dismissed], [false, null, true]);
  assert.equal(starters.has(id), false);
  setSide("b6", { dismissed: false });
});

test("a room's column: the member list comes from members, a private chat's from session and name", () => {
  const { memberList } = client.__test;
  const bot = { id: "b1", name: "小巧" };
  assert.deepEqual(memberList({ session: "s1", name: "小巧", bot }), [{ session: "s1", name: "小巧", bot }]);
  assert.deepEqual(memberList({ members: [{ session: "g1", name: "阿岚", bot }, { session: "", name: "空" }, { name: "无" }, null, { session: "g2" }] }), [{ session: "g1", name: "阿岚", bot }, { session: "g2", name: "", bot: null }]);
  assert.deepEqual(memberList({}), []);
});

test("a room shows one member at a time: the latest opened, and the others close", () => {
  const { setSide, sideOf, shownMember, keepOnlyShown } = client.__test;
  const posted = capture();
  const list = [{ session: "r1", name: "阿岚" }, { session: "r2", name: "陆离" }];
  try {
    assert.equal(shownMember(list), null);
    setSide("r1", { open: true, ask: null });
    setSide("r2", { open: true, ask: { req: 31, url: "", profile: "" } });
    assert.equal(shownMember(list), list[1], "the later one wins");
    setSide("r1", { open: true, ask: { req: 32, url: "https://a.com/", profile: "" } });
    const shown = shownMember(list);
    assert.equal(shown, list[0]);
    keepOnlyShown(list, shown);
    assert.equal(sideOf("r2").open, false);
    assert.deepEqual(posted, [{ op: "bindfail", req: 31, reason: "other-session" }], "its waiting open request goes to a background page");
    assert.equal(sideOf("r1").open, true);
  } finally {
    setSide("r1", { open: false, ask: null });
    setSide("r2", { open: false, ask: null });
  }
});

test("opening a room's column by hand picks the member in the browser, then one with a page", () => {
  const { pickMember, sideTabId, backgroundId } = client.__test;
  const list = [{ session: "p1", name: "甲" }, { session: "p2", name: "乙" }, { session: "p3", name: "丙" }];
  assert.equal(pickMember(list), list[0], "nobody has a page: the first");
  receive({ id: backgroundId("p3"), url: "https://c.com/" });
  assert.equal(pickMember(list), list[2], "a background page");
  receive({ id: sideTabId("p2"), url: "https://b.com/", agentActive: true });
  assert.equal(pickMember(list), list[1], "the one working");
  receive({ id: sideTabId("p2"), url: "https://b.com/", agentActive: true, takenOver: true });
  receive({ id: backgroundId("p3"), url: "https://c.com/", agentActive: true });
  assert.equal(pickMember(list), list[2], "taken over by the user is not working; the one working comes first");
  assert.equal(pickMember([]), null);
  for (const id of [backgroundId("p3"), sideTabId("p2")]) states.delete(id);
});

test("in a room the host's open request goes to the member's column when it is open", () => {
  const { agentOpener, claimSide, sideOf, setSide } = client.__test;
  capture();
  const element = seen;
  const releases = ["m1", "m2"].map((s) => claimSide(s, element));
  try {
    const posted = capture();
    agentOpener({}, 0)({ req: 33, session: "m2", url: "https://a.com/", profile: "" });
    assert.equal(sideOf("m2").open, false, "closed: works off screen");
    assert.deepEqual(posted, [{ op: "bindfail", req: 33, reason: "other-session" }]);
    setSide("m2", { open: true, ask: null });
    agentOpener({}, 0)({ req: 34, session: "m2", url: "https://a.com/", profile: "" });
    assert.deepEqual(sideOf("m2").ask, { req: 34, url: "https://a.com/", profile: "" }, "open on that member: its column takes it");
    assert.equal(sideOf("m1").open, false);
  } finally {
    releases.forEach((release) => release());
    setSide("m2", { open: false, ask: null });
  }
});

test("the Bot browser popover hangs under the globe, its right edge 8px from the window's", () => {
  const { popoverPlace } = client.__test;
  const anchor = { left: 1240, right: 1268, bottom: 44 };
  const place = popoverPlace(anchor, 720, { width: 1440, height: 900 });
  assert.equal(place.right, 8);
  assert.equal(place.top, 54);
  assert.equal(place.width, 720);
  assert.equal(place.arrow, 1440 - 8 - 1254, "the arrow points at the button's middle");
  assert.equal(popoverPlace(anchor, 720, { width: 600, height: 900 }).width, 580, "a narrow window narrows it");
});

test("the popover width the host kept comes back on a fresh page", () => {
  const { receiveBotSize, readSideWidth } = client.__test;
  receiveBotSize({ pref: 200 });
  assert.notEqual(readSideWidth(), 200, "too narrow is ignored");
  receiveBotSize({ pref: 960 });
  assert.equal(readSideWidth(), 960);
});

// A link clicked in a Bot chat with 「网页链接默认打开方式」 = 应用内侧边栏
// (dsh-qiao-bot → qiao:browser:open): opens in the on-screen Bot page's browser,
// like typing it into the address bar; false sends it to the system browser.
test("a Bot chat link opens in the on-screen Bot's browser column", () => {
  const { openInBotSide, claimSide, anchors, setSide, sideOf, pendingLoads, loaders, sideTabId } = client.__test;
  const posted = capture();
  assert.equal(openInBotSide("https://qiao.bot"), false, "no Bot page on screen");
  const release = claimSide("l1", seen);
  anchors.set("l1", seen);
  try {
    assert.equal(openInBotSide("mailto:a@b.c"), false, "only web links");
    assert.equal(openInBotSide("https://qiao.bot"), true);
    assert.deepEqual([sideOf("l1").open, sideOf("l1").dismissed, sideOf("l1").ask], [true, false, null]);
    assert.equal(pendingLoads.get(sideTabId("l1")), "https://qiao.bot/", "the column's tab loads it when it mounts");
    assert.deepEqual(posted, []);

    const loaded = [];
    loaders.set(sideTabId("l1"), (url) => loaded.push(url));
    assert.equal(openInBotSide("https://example.com/b"), true);
    assert.deepEqual(loaded, ["https://example.com/b"], "column already open: its tab loads it now");
  } finally {
    pendingLoads.delete(sideTabId("l1"));
    loaders.delete(sideTabId("l1"));
    anchors.delete("l1");
    release();
    setSide("l1", { open: false, ask: null, dismissed: false });
  }
});

// A workbench (自媒体分发 accounts) opens a login page in a named profile so the user logs in by hand:
// a new profile is created without a tab id (no default change), then the tab uses it.
test("a workbench opens a page in the Bot's column under a named profile, creating it without changing the default", async () => {
  const { openInBotSide, claimSide, anchors, setSide, pendingLoads, loaders, sideTabId, receiveProfiles, lastProfiles } = client.__test;
  const posted = capture();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  receiveProfiles({ profiles: [{ id: "p1", name: "默认" }], default: "p1" });
  const release = claimSide("l9", seen);
  anchors.set("l9", seen);
  const id = sideTabId("l9");
  try {
    assert.equal(openInBotSide("https://creator.douyin.com/", { profile: "没有的号" }), false, "missing profile and no create: refuse");
    assert.equal(openInBotSide("https://creator.douyin.com/", { profile: "抖音·工作号", create: true }), true);
    await sleep(50);
    assert.deepEqual(posted.filter((m) => m.op === "profilecreate"), [{ op: "profilecreate", name: "抖音·工作号" }], "created without a tab id");
    receiveProfiles({ profiles: [{ id: "p1", name: "默认" }, { id: "p2", name: "抖音·工作号" }], default: "p1" });
    await sleep(250);
    assert.equal(lastProfiles.get(id), "p2", "the new view starts in that profile");
    assert.equal(pendingLoads.get(id), "https://creator.douyin.com/");
    // The tab body was already mounted with the old profile: once the view exists, switch and reload.
    receive({ id, url: "https://creator.douyin.com/", profile: "p1" });
    await sleep(250);
    assert.deepEqual(posted.filter((m) => m.op === "profileswitch" || m.op === "load").slice(-2), [{ op: "profileswitch", id, profile: "p2" }, { op: "load", id, url: "https://creator.douyin.com/" }]);
    // View exists in the right profile: just load.
    receive({ id, url: "https://creator.douyin.com/", profile: "p2" });
    posted.length = 0;
    assert.equal(openInBotSide("https://creator.douyin.com/x", { profile: "抖音·工作号" }), true);
    await sleep(20);
    assert.deepEqual(posted, [{ op: "load", id, url: "https://creator.douyin.com/x" }]);
  } finally {
    pendingLoads.delete(id);
    loaders.delete(id);
    lastProfiles.delete(id);
    states.delete(id);
    anchors.delete("l9");
    release();
    setSide("l9", { open: false, ask: null, dismissed: false });
  }
});

test("a Bot chat link does not take the page of a Bot that is using its browser, nor go to a hidden Bot page", () => {
  const { openInBotSide, claimSide, anchors, sideTabId, sideOf } = client.__test;
  capture();
  const hidden = claimSide("l2", hiddenEl);
  anchors.set("l2", hiddenEl);
  const release = claimSide("l3", seen);
  anchors.set("l3", seen);
  receive({ id: sideTabId("l3"), url: "https://work.com/", agentActive: true });
  try {
    assert.equal(openInBotSide("https://qiao.bot"), false);
    assert.equal(sideOf("l3").open, false);
    receive({ id: sideTabId("l3"), url: "https://work.com/", takenOver: true });
    assert.equal(openInBotSide("https://qiao.bot"), true, "taken over by the user: fine");
  } finally {
    states.delete(sideTabId("l3"));
    client.__test.pendingLoads.delete(sideTabId("l3"));
    for (const s of ["l2", "l3"]) anchors.delete(s);
    hidden();
    release();
    client.__test.setSide("l3", { open: false, ask: null, dismissed: false });
  }
});

test("in a group the link goes to the member whose browser is showing", () => {
  const { openInBotSide, claimSide, anchors, setSide, pendingLoads, sideTabId } = client.__test;
  capture();
  const releases = ["g1", "g2"].map((s) => claimSide(s, seen));
  for (const s of ["g1", "g2"]) anchors.set(s, seen);
  setSide("g2", { open: true, ask: null });
  try {
    assert.equal(openInBotSide("https://qiao.bot"), true);
    assert.equal(pendingLoads.get(sideTabId("g2")), "https://qiao.bot/");
    assert.equal(pendingLoads.has(sideTabId("g1")), false);
  } finally {
    for (const s of ["g1", "g2"]) {
      pendingLoads.delete(sideTabId(s));
      anchors.delete(s);
      setSide(s, { open: false, ask: null, dismissed: false });
    }
    releases.forEach((r) => r());
  }
});

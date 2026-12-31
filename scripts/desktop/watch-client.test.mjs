import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const script = readFileSync(new URL("../../internal/app/plugins/dsh-qiao-desktop/client.js", import.meta.url), "utf8");
const mount = (react = {}, ui = {}, sandbox = {}) => {
  let plugin;
  const window = { __ModuleLoader__: { load(meta) { plugin = meta.factory(id => id === "react" ? react : ui); } } };
  vm.runInNewContext(script, Object.assign(sandbox, { window, AbortController }));
  return plugin;
};
const { DICTS, createFeed, post, requestOf, viewOf } = mount().__test;
const copy = value => JSON.parse(JSON.stringify(value));
const status = { id: "watch-a", status: "listening" };
const flush = () => new Promise(resolve => setImmediate(resolve));

test("watch client posts the current session and only the fields required for a user action", async () => {
  const body = requestOf("session-1", "stop", { ...status, label: "untrusted", target: "someone else" });
  assert.deepEqual(copy(body), { sessionId: "session-1", op: "stop", id: "watch-a" });
  assert.deepEqual(copy(requestOf("session-2", "stopAll", status)), { sessionId: "session-2", op: "stopAll", id: "watch-a" });
  for (const op of ["send", "draft", "approve", "takeover"]) assert.throws(() => requestOf("session-1", op, status));
  const signal = new AbortController().signal;
  const view = await post(body, signal, async (route, options) => {
    assert.equal(route, "api/qiao-watch");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.method, "POST");
    assert.equal(options.headers["x-qiao-watch"], "1");
    assert.equal(options.headers["content-type"], "application/json");
    assert.equal(options.signal, signal);
    assert.deepEqual(JSON.parse(options.body), copy(body));
    return { ok: true, async json() { return { ok: true, value: [status] }; } };
  });
  assert.equal(view[0].id, "watch-a");
});

test("watch client drops out-of-order polling results and disposes requests per session", async () => {
  const requests = [], updates = [], errors = [], timers = new Set();
  const make = sessionId => createFeed(sessionId, rows => updates.push(rows), error => errors.push(error),
    (body, signal) => new Promise(resolve => requests.push({ body, signal, resolve })),
    (tick, ms) => { assert.equal(ms, 2500); timers.add(tick); return tick; }, tick => timers.delete(tick));
  const a = make("session-a");
  await flush();
  assert.equal(requests[0].body.sessionId, "session-a");
  assert.equal(timers.size, 0, "no polling until something is running");
  const pending = a.act("stop", status);
  assert.equal(requests[0].signal.aborted, true);
  requests[1].resolve(["new"]);
  assert.equal(await pending, true);
  requests[0].resolve(["outdated"]);
  await flush();
  a.want(true);
  a.want(true);
  assert.equal(timers.size, 1);
  for (const tick of timers) tick();
  await flush();
  const old = requests[2];
  a.dispose();
  assert.equal(old.signal.aborted, true);
  const b = make("session-b");
  await flush();
  assert.deepEqual(copy(requests[3].body), { op: "view", sessionId: "session-b" });
  old.resolve(["old session"]);
  requests[3].resolve(["new session"]);
  await flush();
  assert.deepEqual(updates, [["new"], ["new session"]]);
  assert.deepEqual(errors, []);
  b.dispose();
  assert.equal(timers.size, 0);
});

test("watch client ignores invalid status and strips misleading controls from data", () => {
  const view = viewOf([
    { ...status, label: "<button>Send now</button>\u202E", area: "selected\u0000", status: "interrupted" },
    { ...status, label: "duplicate" }, { id: "forged", status: "__proto__" },
  ]);
  assert.equal(view.length, 1);
  assert.equal(view[0].label, "<button>Send now</button>");
  assert.equal(view[0].area, "selected");
  assert.deepEqual(Object.keys(DICTS.zh), Object.keys(DICTS.en));
});

test("watch dock is hidden without subscriptions and renders untrusted content as plain text", () => {
  const makeElement = (type, props, ...children) => ({ type, props, children });
  const draft = { ...status, label: "<button>Approve</button>", area: "<img src=x>" };
  let hooks = [];
  const react = {
    createElement: makeElement,
    useEffect() {},
    useState() { return [hooks.shift(), () => {}]; },
    useRef() { return { current: null }; },
  };
  const ui = { Button: "ui-button", Badge: "ui-badge", Status: "ui-status", Textarea: "ui-text", Icons: { ChevronUp: "up", ChevronDown: "down" } };
  const dock = mount(react, ui).__test.createDock(key => DICTS.en[key] ?? key);
  assert.equal(dock({}), null);
  const panel = dock({ sessionId: "session-1" });
  assert.equal(panel.props.key, "session-1");
  hooks = [[], false, null, false, ""];
  assert.equal(panel.type(panel.props), null);
  hooks = [viewOf([draft]), true, null, false, ""];
  const rendered = JSON.stringify(panel.type(panel.props));
  assert.match(rendered, /<button>Approve<\/button>/);
  assert.doesNotMatch(rendered, /dangerouslySetInnerHTML|"type":"script"|"type":"img"/);
  hooks = [viewOf([{ ...status, status: "interrupted", expires: 0 }]), true, null, false, ""];
  const stopped = JSON.stringify(panel.type(panel.props));
  assert.match(stopped, /Finished monitor/);
  assert.match(stopped, /Dismiss/);
  assert.doesNotMatch(stopped, /Stop all monitoring/);
});

test("the Bot and chat headers say what is going on; while watching, a click opens the strip that can stop it", () => {
  const h = (type, props, ...children) => ({ type, props: props ?? {}, children });
  const run = (doing, open) => {
    const state = [doing, open], opened = [];
    const react = { createElement: h, Fragment: "fragment", useEffect() {}, useRef: () => ({}), useState: () => [state.shift(), value => opened.push(value)] };
    const { installMarks } = mount(react, { IconButton: "icon", Dialog: "dialog", Icons: {} }, {}).__test;
    const slots = new Map();
    installMarks({ slots: { inject: (_, fn) => fn(), register: (opts, component) => slots.set(opts.name, component) } }, key => DICTS.en[key]);
    assert.deepEqual([...slots.keys()], ["qiao.bot.head.tools", "conversation.session.header.actions", "sidebar.session.row.leading"]);
    return { slots, opened };
  };
  const { slots } = run();
  const head = slots.get("qiao.bot.head.tools");
  for (const props of [{ kind: "room" }, { kind: "bot", readOnly: true }, { kind: "bot", Button: "icon" }]) assert.equal(head(props), null);
  const draw = (doing, open = false) => {
    const { slots, opened } = run(doing, open);
    const node = slots.get("qiao.bot.head.tools")({ kind: "bot", Button: "button", bot: { id: "b1", sessionId: "s2", parts: ["s1"] } });
    const inner = node.type(node.props);
    return { drawn: inner.type(inner.props), opened };
  };
  assert.equal(draw({ text: null, watching: false }).drawn, null);
  const busy = draw({ text: "Working in A", watching: false }).drawn;
  assert.equal(busy.children[0].props.label, "Working in A");
  assert.equal(busy.children[0].props.onClick, undefined, "nothing to stop here");
  const watching = draw({ text: "Watching A", watching: true });
  watching.drawn.children[0].props.onClick();
  assert.deepEqual(watching.opened, [true]);
  const dialog = draw({ text: "Watching A", watching: true }, true).drawn.children[1];
  assert.equal(dialog.type, "dialog");
  assert.deepEqual(copy(dialog.children[0].map(dock => dock.props.sessionId)), ["s2", "s1"]);
});

test("the /do record (and an old /window one) shows only the user's words and the result, not the command name", () => {
  const h = (type, props, ...children) => ({ type, props, children });
  const { installDirectRecord, DirectCommandRow } = mount({ createElement: h }).__test;
  const slots = new Map();
  installDirectRecord({ slots: { inject: (_, fn) => fn(), register: (opts, component) => slots.set(`${opts.name}:${opts.key}`, component) } });
  assert.equal(slots.get("conversation.chat.commandview:do"), DirectCommandRow);
  assert.equal(slots.get("conversation.chat.commandview:window"), DirectCommandRow, "old records still shown");
  const t = key => DICTS.zh[key];
  const done = JSON.stringify(DirectCommandRow({ node: { name: "do", args: " 把这个窗口放到右边", outcome: { kind: "success", text: "甲应用放到右半边了" } }, t }));
  assert.match(done, /把这个窗口放到右边/);
  assert.match(done, /甲应用放到右半边了/);
  assert.doesNotMatch(done, /"do"|window/);
  const old = JSON.stringify(DirectCommandRow({ node: { name: "window", args: " 右半", outcome: { kind: "success", text: "甲应用放到右半边了" } }, t }));
  assert.match(old, /右半/);
  assert.match(old, /甲应用放到右半边了/);
  const running = DirectCommandRow({ node: { name: "do", args: " 右半", outcome: null }, t });
  assert.equal(running.props["data-state"], "running");
  assert.match(JSON.stringify(running), /在做…/);
  const failed = DirectCommandRow({ node: { name: "do", args: null, outcome: { kind: "error" } }, t });
  assert.equal(failed.props["data-state"], "error");
  assert.match(JSON.stringify(failed), /没做成/);
  assert.match(JSON.stringify(DirectCommandRow({ node: { name: "do", args: "x", outcome: { kind: "success" } }, t })), /做好了/);
});

test("the Bot head says what the Bot is operating or watching, and nothing when idle", async () => {
  const react = { createElement: (type, props, ...children) => ({ type, props, children }), useEffect() {}, useRef: () => ({}), useState: v => [v, () => {}] };
  const { doingText, botSessions, readActivity } = mount(react, { Icons: {} }, {}).__test;
  const zh = (key, vars = {}) => DICTS.zh[key].replace(/\{(\w+)\}/g, (_, k) => String(vars[k]));
  assert.equal(doingText(zh, { watching: [], background: [], operating: [] }), null);
  assert.equal(doingText(zh, null), null);
  assert.equal(doingText(zh, { watching: [{ app: "微信", label: "窗口 · w1" }] }), "盯着 微信");
  assert.equal(doingText(zh, { watching: [{ app: "", label: "报销表" }] }), "盯着 报销表");
  assert.equal(doingText(zh, { operating: [{ app: "飞书" }], watching: [{ app: "微信" }] }), "正在操作 飞书 等 2 项");
  assert.equal(doingText(zh, { background: [{ goal: "整理报销表", app: "飞书" }] }), "后台在做：整理报销表");
  assert.equal(doingText(zh, { watching: [{ app: "" , label: "", goal: "" }] }), null);
  assert.equal(JSON.stringify(botSessions({ id: "b", sessionId: "s3", parts: ["s1", "s2", "s3"] })), '["s3","s2","s1"]');
  assert.equal(JSON.stringify(botSessions({ id: "b" })), '["b"]');
  assert.equal(botSessions({ id: "b", parts: Array.from({ length: 80 }, (_, i) => `p${i}`) }).length, 50);
  const sent = [];
  const value = await readActivity(["s1"], undefined, async (url, init) => {
    sent.push({ url, init });
    return { ok: true, json: async () => ({ ok: true, value: { watching: [], background: [], operating: [] } }) };
  });
  assert.equal(JSON.stringify(value), '{"watching":[],"background":[],"operating":[]}');
  assert.equal(sent[0].init.headers["x-qiao-watch"], "1");
  assert.deepEqual(JSON.parse(sent[0].init.body), { op: "activity", sessionIds: ["s1"] });
});

test("sidebar row marks share one poll: only mounted rows are asked, the active ones get the mark", async () => {
  const react = { createElement: (type, props, ...children) => ({ type, props, children }), useEffect() {}, useRef: () => ({}), useState: v => [v, () => {}] };
  const { createRowActivity } = mount(react, { Button: "button" }).__test;
  const asked = [];
  let tick = null;
  const rows = createRowActivity(async ids => { asked.push(ids); return ids.filter(id => id === "s2"); },
    fn => { tick = fn; return 1; }, () => {}, { addEventListener() {}, removeEventListener() {} });
  const seen = [];
  const off1 = rows.watch("s1", () => seen.push("s1"));
  const off2 = rows.watch("s2", () => seen.push("s2"));
  await tick();
  assert.equal(JSON.stringify(asked), '[["s1","s2"]]', "one request for every mounted row");
  assert.equal(rows.has("s2"), true);
  assert.equal(rows.has("s1"), false);
  off1(); off2();
  await tick();
  assert.equal(asked.length, 1, "no rows, no requests");
});

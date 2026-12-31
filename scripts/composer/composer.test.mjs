// node --test scripts/composer/composer.test.mjs
// dsh-qiao-composer (Qiao's Agent input box; spec knowledge-base 2026-12-02-qiao-agent-chat-design.md §2.4):
// that apply registers every entry under dsh's slot names / priorities / ids and unloading releases them all,
// that the access-mode picker shows dsh's presets and wording and switches through `/permission <preset>` with dsh's
// risk confirmations, that the plan toggle enters with `/plan` and leaves with `/plan off`, that the attachment rail
// hands every owner callback through unchanged, that the queue strip sends dsh's queue actions, and the context
// meter's arithmetic. The browser half is one ModuleLoader factory, loaded with a stub loader and a tiny hook runtime;
// nothing here touches a real DOM.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-composer");
const host = await import(join(PLUGIN, "index.js"));

// ── a hook runtime just big enough to render one component again and again ──
function hooks() {
  let slots = [];
  let cursor = 0;
  let effects = [];
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children: children.flat() } }),
    Fragment: "Fragment",
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (value) => { slots[i] = typeof value === "function" ? value(slots[i]) : value; }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useMemo(fn) {
      cursor++;
      return fn();
    },
    useEffect(fn) {
      cursor++;
      effects.push(fn);
    },
    useSyncExternalStore: (_subscribe, get) => get(),
  };
  return {
    react,
    render(component, props) {
      cursor = 0;
      effects = [];
      return component(props);
    },
    runEffects() {
      const run = effects;
      effects = [];
      return run.map((fn) => fn());
    },
  };
}

// ui.skin 用真的（dsh-qiao-ui 产物里的 createSkin + components.css）：外观名、选项写错会在加载时抛错，这里能测出来。
const SKIN = (() => {
  let ex;
  const loader = { __ModuleLoader__: { load: ({ factory }) => { ex = factory((name) => (name === "react" ? { createContext: () => ({}), forwardRef: (f) => f, memo: (f) => f } : {})); } } };
  new Function("window", "document", readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-ui/client.js"), "utf8"))(loader, undefined);
  return ex.skin;
})();
const UI = new Proxy({ skin: SKIN, Icons: new Proxy({}, { get: (_, name) => `Icon.${String(name)}` }) }, { get: (target, name) => (name in target ? target[name] : `ui.${String(name)}`) });
const LIGHTBOX = "primitives.ImageLightbox";

function loadClient(runtime = hooks(), { css } = {}) {
  let exported;
  const portals = [];
  const reactDom = { createPortal: (node, target) => { portals.push({ node, target }); return { type: "Portal", props: { children: [node] } }; } };
  const primitives = { ImageLightbox: LIGHTBOX };
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? runtime.react : name === "react-dom" ? reactDom : name === "dsh-qiao-ui" ? UI : name === "@deepseek-ai/dsh-client-ui-primitives" ? primitives : {})); } } };
  const document = css ?? { querySelector: () => null, createElement: () => ({ dataset: {} }), head: { appendChild() {} }, body: "BODY" };
  new Function("window", "document", readFileSync(join(PLUGIN, "client.js"), "utf8"))(window, document);
  return exported;
}

/** Walks a rendered tree (plain objects from createElement, function components not expanded). */
function* walk(node) {
  if (node === null || node === undefined || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) yield* walk(child);
    return;
  }
  if (!("type" in node) || typeof node.props !== "object") return;
  yield node;
  for (const value of Object.values(node.props)) if (value !== null && typeof value === "object") yield* walk(value);
}
const all = (tree, type) => [...walk(tree)].filter((n) => n.type === type);
const textOf = (node) => [...walk(node)].flatMap((n) => n.props.children ?? []).filter((c) => typeof c === "string" || typeof c === "number").join("");

// dsh's own dictionaries for the namespaces the plugin borrows, enough of them for the assertions below.
const PERMISSION_ZH = {
  "mode": "访问模式，当前：{name}", "close": "关闭",
  "preset.readOnly": "仅可查看", "preset.workspaceWrite": "工作区内修改", "preset.fullAccess": "完全权限",
  "confirm.title": "确认启用完全权限？", "confirm.description": "启用完全权限后……", "confirm.acknowledge": "我已了解风险，并愿意继续",
  "confirm.cancel": "取消", "confirm.enable": "启用完全权限",
  "auto.label": "自动审查", "auto.badge": "EXP", "auto.description": "无沙箱运行……",
  "auto.confirm.title": "确认启用自动审查（实验）？", "auto.confirm.description": "自动审查不使用沙箱……",
  "auto.confirm.acknowledge": "我已了解这些风险，并愿意继续", "auto.confirm.enable": "启用自动审查",
};
const CONVERSATION_ZH = {
  "file.label": "文件", "file.uploading": "上传中…", "image.pending": "待发送图片", "image.original": "原图", "image.preview": "图片预览", "image.closePreview": "关闭预览",
  "attachment.pending": "待发送附件", "attachment.dropTitle": "文件或图片拖动到此处即可添加", "attachment.dropDesc": "图片限制：最多 {count} 张，每张 {size}", "attachment.dropBlocked": "当前无法添加文件或图片",
  "queue.count": "{n} 条排队消息", "queue.sending": "发送中…", "queue.image": "排队消息图片", "queue.edit": "编辑排队消息", "queue.edit.unsupported": "包含非文本内容，暂不支持编辑",
  "queue.save": "保存排队消息", "queue.cancelEdit": "取消编辑", "queue.remove": "删除排队消息", "queue.steer": "插话发送", "queue.steer.unavailable": "仅运行中可插话发送",
  "queue.editFailed": "编辑失败：这条消息可能已经开始发送。", "queue.removeFailed": "删除失败：这条消息可能已经开始发送。", "queue.steerFailed": "插话发送失败，请重试。",
  "context.aria": "上下文已用 {percent}", "context.used": "上下文已用", "context.system": "系统提示词", "context.tools": "工具定义", "context.messages": "对话消息",
  "number.thousand": "{value}K", "number.million": "{value}M",
};
const fill = (dict) => (key, vars) => {
  const template = dict[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name) => (vars && name in vars ? String(vars[name]) : `{${name}}`));
};
const tp = fill(PERMISSION_ZH);
const tc = fill(CONVERSATION_ZH);

test("the node half only keeps the dragged input height: api/qiao-composer prefs / set, checked, kept in stateFile", async () => {
  assert.equal(host.name, "qiao-composer");
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "qiao-composer-"));
  try {
    const file = join(dir, "sub", "qiao-composer.json");
    const store = host.createPrefsStore(file);
    assert.deepEqual(await host.handle(store, { op: "prefs" }), { inputHeight: null }, "nothing saved yet: auto");
    assert.deepEqual(await host.handle(store, { op: "set", inputHeight: 200 }), { inputHeight: 200 });
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { inputHeight: 200 });
    assert.deepEqual(await host.handle(host.createPrefsStore(file), { op: "prefs" }), { inputHeight: 200 }, "a restart reads it back");
    for (const bad of [10, 100.5, "200", 5000, undefined]) await assert.rejects(host.handle(store, { op: "set", inputHeight: bad }), (e) => e.code === "composer/invalid", String(bad));
    assert.deepEqual(await host.handle(store, { op: "set", inputHeight: null }), { inputHeight: null }, "null is back to auto");
    await assert.rejects(host.handle(store, { op: "nope" }), (e) => e.code === "composer/invalid");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  // the route registers through ctx.inject(["connection"]) and answers JSON; the branch-usage projection through ["sessionProjections"]
  let route;
  const projections = [];
  const services = {
    connection: { fetch: { register: (r) => { route = r; return () => {}; } } },
    sessionProjections: { register: (def) => { projections.push(def.key); return () => {}; } },
  };
  host.apply({ inject: (names, fn) => fn({ effect: (f) => f(), ...Object.fromEntries(names.map((n) => [n, services[n]])) }) }, { stateFile: "" });
  assert.equal(route.path, "/api/qiao-composer");
  assert.deepEqual(projections, ["qiaoBranchUsage"]);
  const answer = await (await route.fetch(new Request("http://x/api/qiao-composer", { method: "POST", body: JSON.stringify({ op: "set", inputHeight: 120 }) }))).json();
  assert.deepEqual(answer, { ok: true, value: { inputHeight: 120 } });
  const refused = await (await route.fetch(new Request("http://x/api/qiao-composer", { method: "POST", body: "{}" }))).json();
  assert.equal(refused.error.code, "composer/invalid");
});

test("input height: drag clamps (below the floor is auto, above the cap is the cap), paints <html>, saves, loads once", async () => {
  const { MIN_HEIGHT, clampHeight, createHeightStore } = loadClient().__test;
  assert.equal(clampHeight(MIN_HEIGHT - 1, 500), null);
  assert.equal(clampHeight(123.6, 500), 124);
  assert.equal(clampHeight(900, 500), 500);
  const attrs = new Map();
  const props = new Map();
  const root = { style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) }, setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k) };
  const sent = [];
  let saved = 240;
  const store = createHeightStore({ root, post: async (body) => { sent.push(body); return body.op === "prefs" ? { inputHeight: saved } : { inputHeight: body.inputHeight }; } });
  let ticks = 0;
  store.subscribe(() => ticks++);
  await store.load();
  assert.equal(store.get(), 240);
  assert.equal(props.get("--qcm-input-h"), "240px");
  assert.ok(attrs.has("data-qcm-input-h"));
  store.set(300);
  await store.save();
  assert.deepEqual(sent.at(-1), { op: "set", inputHeight: 300 });
  store.set(null);
  assert.equal(props.has("--qcm-input-h"), false);
  assert.equal(attrs.has("data-qcm-input-h"), false);
  assert.equal(ticks, 3);
  // dragged before the saved value came back: the drag wins
  saved = 400;
  const late = createHeightStore({ root, post: async () => { late.set(200); return { inputHeight: saved }; } });
  await late.load();
  assert.equal(late.get(), 200);
  // unload takes the variable off
  late.clear();
  assert.equal(props.has("--qcm-input-h"), false);
});

test("dragging the grip only touches the text area, once per frame; the store (and <html>) and the host get it on release", async () => {
  const tips = [];
  const element = () => ({ dataset: {}, style: {}, children: [], setAttribute() {}, appendChild(child) { this.children.push(child); }, remove() { this.removed = true; } });
  const doc = { querySelector: () => null, createElement: element, head: { appendChild() {} }, body: { appendChild: (el) => tips.push(el) }, documentElement: { setAttribute: (k) => htmlAttrs.add(k), removeAttribute: (k) => htmlAttrs.delete(k) } };
  const client = loadClient(hooks(), { css: doc });
  const { createHeightStore, InputGrip, MIN_HEIGHT } = client.__test;
  const saves = [];
  let paints = 0;
  const store = createHeightStore({ root: null, post: async (body) => { saves.push(body); return {}; } });
  store.subscribe(() => paints++);
  // Its box is 67px: 60 of content, plus the 6px padding and 1px dashed line under it (min-height counts content only).
  const scroll = { style: {}, getBoundingClientRect: () => ({ height: 67 }) };
  // The card is the text area plus 40px of toolbar; it grows with the text area.
  let hero = false;
  const htmlAttrs = new Set();
  const region = { getBoundingClientRect: () => ({ top: 50, left: 200, width: 600 }) };
  // The scroller is the conversation area minus its 8px scrollbar: the hint centres on what the composer centres on.
  const scroller = { clientWidth: 592, getBoundingClientRect: () => ({ left: 200 }) };
  const card = { style: {}, closest: (q) => (q === "[data-conversation-content]" ? region : q === "[data-conversation-scroll]" ? scroller : hero && q === '[data-content-phase="hero"]' ? {} : null), querySelector: (q) => (q === "[data-input-scroll]" ? scroll : null), getBoundingClientRect: () => ({ top: 700, left: 220, width: 560, height: 40 + (parseFloat(scroll.style.minHeight) > 60 ? parseFloat(scroll.style.minHeight) : 60) }) };
  const listeners = {};
  const gripEl = { closest: () => card, setPointerCapture() {}, setAttribute() {}, removeAttribute() {}, addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener: (t) => { delete listeners[t]; } };
  const frames = [];
  const saved = { raf: globalThis.requestAnimationFrame, caf: globalThis.cancelAnimationFrame, gcs: globalThis.getComputedStyle };
  globalThis.requestAnimationFrame = (f) => frames.push(f);
  globalThis.cancelAnimationFrame = () => {};
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => "336px", boxSizing: "content-box", paddingTop: "0px", paddingBottom: "6px", borderTopWidth: "0px", borderBottomWidth: "1px" });
  try {
    const g = hooks().render(InputGrip, { store, label: "x", hint: "拖动调整输入框高度" });
    g.props.ref.current = gripEl;
    g.props.onPointerDown({ button: 0, clientY: 500, pointerId: 1, preventDefault() {} });
    // Pressing and moving 0px changes nothing (no jump): the start is the content height, 60.
    listeners.pointermove({ clientY: 500 });
    frames.shift()();
    assert.equal(scroll.style.minHeight, "60px", "no jump at the start of a drag");
    listeners.pointermove({ clientY: 450 });
    listeners.pointermove({ clientY: 400 });
    assert.ok(htmlAttrs.has("data-qcm-resizing"), "while dragging the message list is hidden (CSS keys on html[data-qcm-resizing])");
    assert.equal(frames.length, 1, "two moves, one frame");
    assert.equal(paints, 0, "nothing goes through the store while dragging");
    frames.shift()();
    assert.equal(scroll.style.minHeight, "160px");
    assert.equal(scroll.style.maxHeight, "max(160px, 336px)");
    assert.equal(card.style.marginTop, "-100px", "the card floats up by what it grew: the composer seat keeps its height, the chat does not reflow");
    assert.equal(tips.length, 1, "a hint over the hidden list");
    assert.equal(tips[0].className, "qcm-resize-hint");
    assert.equal(tips[0].children[0].textContent, "拖动调整输入框高度");
    assert.deepEqual([tips[0].style.top, tips[0].style.left, tips[0].style.width], ["50px", "200px", "592px"], "over the conversation area, scrollbar left out");
    assert.equal(tips[0].style.height, "550px", "down to the card's top edge as it floats up (700 - 100 - 50)");
    listeners.pointermove({ clientY: 600 + MIN_HEIGHT });
    frames.shift()();
    assert.equal(scroll.style.minHeight, "0px", "dragged below the floor: auto, over any saved height");
    listeners.pointermove({ clientY: 300 });
    listeners.pointerup({});
    assert.equal(store.get(), 260);
    assert.equal(paints, 1);
    assert.equal(scroll.style.minHeight, "", "inline height handed back to the <html> variable");
    assert.equal(card.style.marginTop, "");
    assert.equal(htmlAttrs.has("data-qcm-resizing"), false, "the list is back on release");
    assert.equal(tips[0].removed, true, "and the hint is gone");
    // the new-session page's composer does not resize
    hero = true;
    g.props.onPointerDown({ button: 0, clientY: 500, pointerId: 2, preventDefault() {} });
    assert.equal(listeners.pointermove, undefined);
    assert.deepEqual(saves, [{ op: "set", inputHeight: 260 }]);
    assert.equal(listeners.pointermove, undefined);
    const { CSS } = client.__test;
    assert.ok(CSS.includes("html[data-qcm-resizing] [data-chat-flow]{visibility:hidden}"), "the list is only not painted: layout and scroll position stay");
    assert.ok(CSS.includes("html[data-qcm-resizing] [data-conversation-scroll] div:has(>div>[data-chat-turn-spacer])+div>button{visibility:hidden}"), "the to-bottom button hides with the list");
    assert.ok(CSS.includes("html[data-qcm-resizing] [data-conversation-composer-overlay]{visibility:hidden}"), "full-page views under the composer (轨迹, 统计) hide too");
    assert.ok(CSS.includes('[data-content-phase="hero"] .qcm-grip{display:none}'));
    assert.ok(CSS.includes(':not([data-content-phase="hero"] *) [data-input-scroll]{min-height:var(--qcm-input-h)'), "the saved height is not used on the new-session page");
  } finally {
    globalThis.requestAnimationFrame = saved.raf;
    globalThis.cancelAnimationFrame = saved.caf;
    globalThis.getComputedStyle = saved.gcs;
  }
});

test("the grip sits in the attachments slot as a separator: keyboard steps, Home back to auto, double-click back to auto", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const { createAttachments, createHeightStore, MIN_HEIGHT } = client.__test;
  const saves = [];
  const store = createHeightStore({ root: null, post: async (body) => { saves.push(body); return {}; } });
  const Attachments = createAttachments({ store, label: "拖动调整输入框高度" });
  const props = { attachments: [], uploads: {}, canAcceptDrop: true, onAddFiles: () => {}, onRemoveAttachment: () => {}, onRetryFile: () => {}, uploadFailureText: () => "", readFileDrag: () => undefined, t: tc };
  const tree = runtime.render(Attachments, props);
  assert.ok(Array.isArray(tree), "grip and rail side by side; the grip is absolutely placed, not a row of the card");
  const gripRuntime = hooks();
  const grip = () => gripRuntime.render(tree[0].type, tree[0].props); // rendered again each time, as React would after a store change
  assert.equal(grip().props.role, "separator");
  assert.equal(grip().props["aria-label"], "拖动调整输入框高度");
  const key = (k) => grip().props.onKeyDown({ key: k, preventDefault() {} });
  globalThis.window ??= { innerHeight: 1000 };
  store.set(100);
  key("ArrowUp");
  assert.equal(store.get(), 116);
  key("ArrowDown");
  key("ArrowDown");
  assert.equal(store.get(), 84);
  store.set(MIN_HEIGHT);
  key("ArrowDown");
  assert.equal(store.get(), null, "below the floor is auto");
  store.set(200);
  key("Home");
  assert.equal(store.get(), null);
  store.set(200);
  grip().props.onDoubleClick();
  assert.equal(store.get(), null);
  assert.ok(saves.length >= 5 && saves.every((b) => b.op === "set"));
});

// ── registrations: on at apply, released on unload ─────────────────────────

function fakeCtx({ missing = [] } = {}) {
  const live = new Map();
  let next = 0;
  const teardowns = [];
  const commands = [];
  const services = {
    remote: {
      commands: { execute: async (sessionId, line, attachments) => { commands.push({ sessionId, line, attachments }); return { ok: true, value: { kind: "success" } }; } },
      permissionPresets: { catalog: async () => ({ ok: true, value: { options: [], defaultOptions: [], defaultPreset: "workspace-write" } }) },
      $on: () => () => {},
    },
    connection: { generation: { getSnapshot: () => ({ id: 1 }), subscribe: () => () => {} } },
    fileDrag: { read: () => undefined },
    conversation: {},
    sessions: { scope: () => undefined },
    uiConversation: { imageUrl: async () => "blob:x", userText: { rules: [], register(rule) { this.rules.push(rule); return () => this.rules.splice(this.rules.indexOf(rule), 1); } } },
    configForms: { get: () => ({ getSnapshot: () => ({ value: {} }), subscribe: () => () => {} }) },
    inputTriggers: {
      sources: [],
      registerSource(source) {
        this.sources.push(source);
        return () => this.sources.splice(this.sources.indexOf(source), 1);
      },
    },
    modelDirectories: { directoryFor: () => { throw new Error("no session"); } },
  };
  const ctx = {
    locale: { register: () => () => {}, bind: () => fill({}) },
    slots: {
      inject(_name, callback) {
        const dispose = callback();
        return () => dispose();
      },
      register(spec, component) {
        const id = next++;
        live.set(id, { spec, component });
        return () => live.delete(id);
      },
    },
    effect(fn) {
      teardowns.push(fn());
    },
    inject(names, callback) {
      const needed = names.filter((name) => name !== "slots").map((name) => name.split(".")[0]);
      if (names.some((name) => missing.includes(name))) return;
      callback({ ...ctx, ...Object.fromEntries(needed.map((name) => [name, services[name]])) });
    },
  };
  const entries = () => [...live.values()].map((entry) => entry.spec);
  return { ctx, live, entries, commands, triggers: services.inputTriggers.sources, unload: () => teardowns.forEach((teardown) => typeof teardown === "function" && teardown()) };
}

test("apply registers every entry at once under dsh's slot names, priorities and ids; unloading releases them all", () => {
  const client = loadClient();
  const fake = fakeCtx();
  client.apply(fake.ctx);
  const got = fake.entries().map(({ name, priority, id, order, locale }) => ({ name, priority, id, order, locale }));
  assert.deepEqual(got.sort((a, b) => a.name.localeCompare(b.name)), [
    { name: "conversation.composer.dock", priority: undefined, id: "qiao-context", order: 10, locale: "conversation" },
    // dsh's two stat pills (dsh-client-ui-chat activity / usage) replaced by one reading, the second id emptied.
    { name: "conversation.composer.dock", priority: -1, id: "activity", order: 0, locale: "conversation" },
    { name: "conversation.composer.dock", priority: -1, id: "usage", order: 1, locale: undefined },
    // The queue strip takes dsh's QueueDock's place: same list id, same order, under it.
    { name: "conversation.input.attachments", priority: -1, id: undefined, order: undefined, locale: "conversation" },
    { name: "conversation.input.dock", priority: -1, id: "queue", order: 20, locale: "conversation" },
    // 引用（qiao.refs）：输入框里看不见的锚点（拿每个会话的 inputActions），消息里 <qiao-ref> 的卡片。
    { name: "conversation.input.overlay", priority: undefined, id: "qiao-refs", order: 95, locale: "qiaoComposer" },
    // single slots: dsh's own entries sit at the default priority, -1 renders ahead of them (as dsh-qiao-model does).
    { name: "conversation.input.permission", priority: -1, id: undefined, order: undefined, locale: "permission.access" },
    { name: "conversation.input.plan", priority: -1, id: undefined, order: undefined, locale: undefined },
    { name: "conversation.user.text.node", priority: undefined, id: undefined, order: undefined, locale: "qiaoComposer" },
  ]);
  // Never the composer bar itself: InputBar stays the host of every input.* slot.
  assert.ok(!fake.entries().some((entry) => entry.name === "conversation.composer.bar"));
  // No entry declares children (a child slot can only be declared once, and those are InputBar's).
  assert.ok(fake.entries().every((entry) => entry.children === undefined));
  fake.unload();
  assert.equal(fake.live.size, 0);
});

test("a missing service only drops its own part", () => {
  const client = loadClient();
  const fake = fakeCtx({ missing: ["remote.permissionPresets", "uiConversation"] });
  client.apply(fake.ctx);
  const names = fake.entries().map((entry) => entry.name).sort();
  assert.deepEqual(names, ["conversation.composer.dock", "conversation.composer.dock", "conversation.composer.dock", "conversation.input.attachments", "conversation.input.overlay", "conversation.input.plan"]);
  fake.unload();
  assert.equal(fake.live.size, 0);
});

test("the CSS goes in once at apply and comes out at unload; it only keys on data-* anchors, never dsh's hashed classes", () => {
  const added = [];
  let present = null;
  const document = {
    querySelector: (selector) => (selector.includes("dsh-qiao-composer/main") ? present : null),
    createElement: () => ({ dataset: {}, remove() { present = null; } }),
    head: { appendChild(tag) { added.push(tag); present = tag; } },
  };
  const client = loadClient(hooks(), { css: document });
  const fake = fakeCtx();
  client.apply(fake.ctx);
  assert.equal(added.length, 1);
  assert.equal(added[0].dataset.pluginCss, "dsh-qiao-composer/main");
  const css = added[0].textContent;
  assert.doesNotMatch(css, /\[class\*=/);
  for (const anchor of ["[data-composer-card]", "[data-input-scroll]", "[data-composer-placeholder]", "[data-composer-dock]", "button[aria-busy]"]) assert.ok(css.includes(anchor), anchor);
  // 发送是实心主题色钮（primary 的底 + 浅色字），停止同款。
  assert.match(css, /button\[aria-busy\]:not\(\.qu-btn\)[^{]*\{[^}]*background(-color)?:\s*var\(--qu-primary\)/);
  assert.match(css, /button\[aria-busy\]:not\(\.qu-btn\)[^{]*\{[^}]*color:\s*var\(--qu-on-primary\)/);
  assert.match(css, /rect\[rx="3"\]\)[^{]*\{[^}]*background(-color)?:\s*var\(--qu-primary\)/);
  // 发送中的转圈画在伪元素上，按钮里的图（发送中 / 平时同一个 svg 节点）不带动画，箭头不会被转（看桌面 #35）。
  assert.ok(css.includes("button[aria-busy]:not(.qu-btn)>svg{animation:none}"));
  assert.match(css, /button\[data-sending\]:not\(\.qu-btn\)::after\{[^}]*animation:qu-spin/);
  // dsh 的 activity 盒子里槽位锚点空着时收掉，不多占一个 gap。
  assert.ok(css.includes('div:has(>[data-slot="conversation.input.activity"]:empty){display:none}'));
  fake.unload();
  assert.equal(present, null);
});

// ── access mode (conversation.input.permission) ─────────────────────────────

const CATALOG = {
  options: [
    { value: "read-only", name: "read-only" },
    { value: "workspace-write", name: "Workspace Write", description: "Edit files in the workspace" },
    { value: "danger-full-access", name: "danger-full-access" },
    { value: "auto", name: "auto" },
    { value: "team-review", name: "team-review", description: "Host-configured" },
  ],
  defaultOptions: [],
  defaultPreset: "workspace-write",
};

test("labels and descriptions are dsh's: built-in presets from its dictionary unless the host renamed them, Auto review from the dictionary", () => {
  const { permissionLabel, permissionDescription, displayPresetName } = loadClient().__test;
  assert.equal(permissionLabel("read-only", "read-only", tp), "仅可查看");
  assert.equal(permissionLabel("workspace-write", "Workspace Write", tp), "工作区内修改");
  assert.equal(permissionLabel("danger-full-access", "danger-full-access", tp), "完全权限");
  assert.equal(permissionLabel("auto", "auto", tp), "自动审查");
  // A host that renamed a built-in preset keeps its own name; other names are title-cased when they are kebab-case.
  assert.equal(permissionLabel("read-only", "只看不改", tp), "只看不改");
  assert.equal(permissionLabel("team-review", "team-review", tp), "Team Review");
  assert.equal(displayPresetName("Already Named"), "Already Named");
  assert.equal(permissionDescription({ value: "auto" }, tp), "无沙箱运行……");
  assert.equal(permissionDescription(CATALOG.options[1], tp), "Edit files in the workspace");
  assert.equal(permissionDescription(CATALOG.options[0], tp), undefined);
});

test("picking: the current one does nothing, Full access and Auto review ask first, the rest switch at once", () => {
  const { permissionChoice, confirmationCopy } = loadClient().__test;
  assert.equal(permissionChoice("workspace-write", "workspace-write"), "none");
  assert.equal(permissionChoice("read-only", "workspace-write"), "submit");
  assert.equal(permissionChoice("team-review", "workspace-write"), "submit");
  assert.equal(permissionChoice("danger-full-access", "workspace-write"), "confirm");
  assert.equal(permissionChoice("auto", "workspace-write"), "confirm");
  assert.deepEqual(confirmationCopy("danger-full-access", tp), { title: "确认启用完全权限？", description: "启用完全权限后……", acknowledge: "我已了解风险，并愿意继续", enable: "启用完全权限", cancel: "取消" });
  assert.deepEqual(confirmationCopy("auto", tp), { title: "确认启用自动审查（实验）？", description: "自动审查不使用沙箱……", acknowledge: "我已了解这些风险，并愿意继续", enable: "启用自动审查", cancel: "取消" });
});

function staticCatalog(value) {
  return { getSnapshot: () => value, subscribe: () => () => {} };
}

test("the picker lists every catalog preset, marks the current one, and switches through `/permission <preset>`", async () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const { QiaoPermission } = client.__test;
  const selected = [];
  const props = {
    locked: false,
    useProjection: (key) => (key === "permissions" ? { currentValue: "workspace-write" } : undefined),
    catalog: staticCatalog(CATALOG),
    select: async (preset) => { selected.push(preset); return true; },
    t: tp,
  };
  let tree = runtime.render(QiaoPermission, props);
  const dropdown = all(tree, "ui.Dropdown")[0];
  assert.deepEqual(dropdown.props.items.map((item) => [item.key, item.checked, item.radio]), [
    ["read-only", false, true], ["workspace-write", true, true], ["danger-full-access", false, true], ["auto", false, true], ["team-review", false, true],
  ]);
  // Auto review carries dsh's EXP badge.
  assert.match(textOf(dropdown.props.items[3].label), /自动审查EXP/);
  const trigger = dropdown.props.trigger;
  assert.equal(textOf(trigger), "工作区内修改");
  assert.equal(trigger.props["aria-label"], "访问模式，当前：工作区内修改");
  assert.equal(trigger.props.title, "Edit files in the workspace");
  assert.equal(trigger.props.disabled, false);
  // A plain preset switches at once.
  dropdown.props.onSelect("read-only");
  assert.deepEqual(selected, ["read-only"]);
  // While the switch is in flight the picker shows the pick and is disabled (dsh's `pick`).
  tree = runtime.render(QiaoPermission, props);
  assert.equal(textOf(all(tree, "ui.Dropdown")[0].props.trigger), "仅可查看");
  assert.equal(all(tree, "ui.Dropdown")[0].props.trigger.props.disabled, true);
});

test("Full access waits for the acknowledgement in a confirmation, then switches; cancelling switches nothing", () => {
  const runtime = hooks();
  const { QiaoPermission } = loadClient(runtime).__test;
  const selected = [];
  const props = {
    locked: false,
    useProjection: () => ({ currentValue: "workspace-write" }),
    catalog: staticCatalog(CATALOG),
    select: async (preset) => { selected.push(preset); return true; },
    t: tp,
  };
  let tree = runtime.render(QiaoPermission, props);
  all(tree, "ui.Dropdown")[0].props.onSelect("danger-full-access");
  assert.deepEqual(selected, []);
  tree = runtime.render(QiaoPermission, props);
  let dialog = all(tree, "ui.ConfirmDialog")[0];
  assert.equal(dialog.props.title, "确认启用完全权限？");
  assert.equal(dialog.props.danger, true);
  assert.equal(dialog.props.confirmText, "启用完全权限");
  assert.equal(dialog.props.confirmDisabled, true, "not before the risk is acknowledged");
  const box = all(tree, "ui.Checkbox")[0];
  assert.equal(textOf(box), "我已了解风险，并愿意继续");
  box.props.onChange(true);
  tree = runtime.render(QiaoPermission, props);
  dialog = all(tree, "ui.ConfirmDialog")[0];
  assert.equal(dialog.props.confirmDisabled, false);
  dialog.props.onConfirm();
  assert.deepEqual(selected, ["danger-full-access"]);
  tree = runtime.render(QiaoPermission, props);
  assert.equal(all(tree, "ui.ConfirmDialog").length, 0);
  // Cancel: Auto review asked, then cancelled.
  all(tree, "ui.Dropdown")[0].props.onSelect("auto");
  tree = runtime.render(QiaoPermission, props);
  assert.equal(all(tree, "ui.ConfirmDialog")[0].props.title, "确认启用自动审查（实验）？");
  all(tree, "ui.ConfirmDialog")[0].props.onCancel();
  tree = runtime.render(QiaoPermission, props);
  assert.equal(all(tree, "ui.ConfirmDialog").length, 0);
  assert.deepEqual(selected, ["danger-full-access"]);
});

test("the picker renders nothing without the permissions projection or before the catalog arrives (as dsh); locked disables it", () => {
  const runtime = hooks();
  const { QiaoPermission } = loadClient(runtime).__test;
  const base = { locked: false, catalog: staticCatalog(CATALOG), select: async () => true, t: tp };
  assert.equal(runtime.render(QiaoPermission, { ...base, useProjection: () => undefined }), null);
  assert.equal(hooks().render(QiaoPermission, { ...base, catalog: staticCatalog(null), useProjection: () => ({ currentValue: "read-only" }) }), null);
  const tree = hooks().render(QiaoPermission, { ...base, locked: true, useProjection: () => ({ currentValue: "danger-full-access" }) });
  const trigger = all(tree, "ui.Dropdown")[0].props.trigger;
  assert.equal(trigger.props.disabled, true);
  assert.equal(trigger.props["data-qcm-permission"], "danger-full-access");
});

test("the switch is the same command line dsh sends: `/permission <preset>` with no attachments; a refusal or an unknown command fails", async () => {
  const client = loadClient();
  const fake = fakeCtx();
  client.apply(fake.ctx);
  const entry = fake.entries().find((spec) => spec.name === "conversation.input.permission");
  const injected = entry.inject("ses_1");
  assert.equal(await injected.select("read-only"), true);
  assert.deepEqual(fake.commands, [{ sessionId: "ses_1", line: "/permission read-only", attachments: [] }]);
  const { runCommand } = client.__test;
  await assert.rejects(runCommand(async () => ({ ok: false, error: { code: "x", message: "no" } }), "s", "/permission auto"));
  await assert.rejects(runCommand(async () => ({ ok: true, value: undefined }), "s", "/permission auto"), /unknown command/);
});

test("the preset catalog reads once someone looks, rereads when the host says it changed or the connection is new, and keeps only the latest answer", async () => {
  const { createPermissionCatalog } = loadClient().__test;
  let reads = 0;
  let changed;
  let generationListener;
  let generation = { id: 1 };
  const answers = [];
  const catalog = createPermissionCatalog({
    read: () => {
      reads++;
      return new Promise((resolve) => answers.push(resolve));
    },
    onChanged: (listener) => { changed = listener; return () => { changed = undefined; }; },
    generation: { getSnapshot: () => generation, subscribe: (listener) => { generationListener = listener; return () => {}; } },
  });
  assert.equal(reads, 0, "nothing is read before a picker subscribes");
  const seen = [];
  catalog.subscribe(() => seen.push(catalog.getSnapshot()));
  await Promise.resolve();
  assert.equal(reads, 1);
  changed();
  await Promise.resolve();
  assert.equal(reads, 2);
  answers[1]({ ok: true, value: CATALOG });
  answers[0]({ ok: true, value: { options: [] } }); // a stale answer is dropped
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(catalog.getSnapshot(), CATALOG);
  generation = { id: 2 };
  generationListener();
  assert.equal(catalog.getSnapshot(), null, "a new connection drops the old catalog at once");
  await Promise.resolve();
  assert.equal(reads, 3);
  catalog.dispose();
  assert.equal(changed, undefined);
});

// ── plan mode (conversation.input.plan) ─────────────────────────────────────

test("plan: the target follows dsh's fold (pending flips it); only shown while on (entering is the + menu's 计划), and it leaves with `/plan off`", async () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const { planTarget, planCommand, createPlanToggle } = client.__test;
  assert.equal(planTarget(undefined), undefined);
  assert.equal(planTarget({ active: false, pending: false }), false);
  assert.equal(planTarget({ active: true, pending: false }), true);
  assert.equal(planTarget({ active: false, pending: true }), true);
  assert.equal(planTarget({ active: true, pending: true }), false);
  assert.equal(planCommand(false), "/plan");
  assert.equal(planCommand(true), "/plan off");

  const Plan = createPlanToggle(fill(client.__test.DICTS.zh));
  const lines = [];
  const run = async (line) => { lines.push(line); };
  // Not composed (no plan projection): nothing, as dsh.
  assert.equal(runtime.render(Plan, { locked: false, useProjection: () => undefined, run }), null);
  // Off: nothing on the toolbar (and dsh's own plan button stays shadowed).
  assert.equal(hooks().render(Plan, { locked: false, useProjection: () => ({ active: false, pending: false }), run }), null);
  assert.equal(hooks().render(Plan, { locked: false, useProjection: () => ({ active: true, pending: true }), run }), null, "leaving: already off");
  // On: a pressed button that leaves.
  const onRuntime = hooks();
  let tree = onRuntime.render(Plan, { locked: false, useProjection: () => ({ active: true, pending: false }), run });
  assert.equal(tree.type, "ui.Button");
  assert.equal(tree.props.pressed, true);
  assert.equal(tree.props["data-qcm-plan"], "on");
  assert.equal(textOf(tree), "计划模式");
  tree.props.onClick();
  assert.deepEqual(lines, ["/plan off"]);
  // Locked disables it.
  assert.equal(hooks().render(Plan, { locked: true, useProjection: () => ({ active: true, pending: false }), run }).props.disabled, true);
});

test("plan: the toggle runs the line as a session command (same call dsh's plan chip makes), and a failure is said in one short line", async () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const fake = fakeCtx();
  client.apply(fake.ctx);
  const entry = fake.entries().find((spec) => spec.name === "conversation.input.plan");
  await entry.inject("ses_9").run("/plan off");
  assert.deepEqual(fake.commands, [{ sessionId: "ses_9", line: "/plan off", attachments: [] }]);

  const Plan = client.__test.createPlanToggle(fill(client.__test.DICTS.zh));
  const props = { locked: false, useProjection: () => ({ active: true, pending: false }), run: () => Promise.reject(new Error("no")) };
  const tree = runtime.render(Plan, props);
  runtime.runEffects();
  tree.props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  const after = runtime.render(Plan, props);
  assert.match(textOf(after), /没能退出计划模式/);
});

// ── attachments (conversation.input.attachments + input.left) ───────────────

const file = (name, size) => ({ name, size });

test("attachment states as dsh shows them: files upload with progress, fail and retry; images refused by the host explain why and can only be removed", () => {
  const { attachmentView } = loadClient().__test;
  const failureText = (reason) => `refused:${reason}`;
  const f = { id: "a1", kind: "file", file: file("report.pdf", 2048) };
  assert.deepEqual(attachmentView(f, {}, tc, failureText), { kind: "file", name: "report.pdf", size: 2048, uploading: true, progress: undefined, failed: false, retryable: false, refusal: undefined });
  assert.equal(attachmentView(f, { a1: { status: "uploading", loaded: 512, total: 2048 } }, tc, failureText).progress, 25);
  assert.equal(attachmentView(f, { a1: { status: "uploading", loaded: 0 } }, tc, failureText).progress, undefined);
  assert.equal(attachmentView(f, { a1: { status: "ready" } }, tc, failureText).uploading, false);
  assert.deepEqual(attachmentView(f, { a1: { status: "error", reason: "too-large" } }, tc, failureText).retryable, true);
  assert.equal(attachmentView({ id: "a0", kind: "file", file: file("", 1) }, {}, tc, failureText).name, "文件");
  const img = { id: "i1", kind: "image", file: file("shot.png", 99), previewUrl: "blob:shot" };
  assert.equal(attachmentView(img, {}, tc, failureText).uploading, false, "an image without an upload sends inline");
  assert.equal(attachmentView(img, {}, tc, failureText).thumb, "blob:shot");
  const refused = attachmentView(img, { i1: { status: "error", reason: "image-too-large" } }, tc, failureText);
  assert.equal(refused.refusal, "refused:image-too-large");
  assert.equal(refused.retryable, false);
  assert.equal(attachmentView(img, { i1: { status: "error" } }, tc, failureText).retryable, true);
  assert.equal(attachmentView({ ...img, file: file("", 1) }, {}, tc, failureText).name, "待发送图片");
});

test("the rail hands every owner callback through: remove and retry by id, refusals in a tooltip, images open the original", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const { createAttachments } = client.__test;
  const Attachments = createAttachments();
  const removed = [];
  const retried = [];
  const props = {
    attachments: [
      { id: "a1", kind: "file", file: file("report.pdf", 2048) },
      { id: "i1", kind: "image", file: file("shot.png", 99), previewUrl: "blob:shot" },
      { id: "i2", kind: "image", file: file("big.png", 99), previewUrl: "blob:big" },
    ],
    uploads: { a1: { status: "error" }, i2: { status: "error", reason: "image-too-large" } },
    canAcceptDrop: true,
    onAddFiles: () => {},
    onRemoveAttachment: (id) => removed.push(id),
    onRetryFile: (id) => retried.push(id),
    uploadFailureText: (reason) => `原因：${reason}`,
    dropLimits: { count: 9, size: "10 MB" },
    readFileDrag: () => undefined,
    t: tc,
  };
  let tree = runtime.render(Attachments, props);
  const cards = all(tree, "ui.FileCard");
  assert.deepEqual(cards.map((card) => [card.props.name, card.props.status]), [["report.pdf", "error"], ["shot.png", undefined], ["big.png", "error"]]);
  cards[0].props.onRetry();
  assert.equal(cards[2].props.onRetry, undefined, "a refused image is not retried");
  for (const card of cards) card.props.onRemove();
  assert.deepEqual(retried, ["a1"]);
  assert.deepEqual(removed, ["a1", "i1", "i2"]);
  const tip = all(tree, "ui.Tooltip")[0];
  assert.equal(tip.props.content, "原因：image-too-large");
  assert.equal(cards[1].props.thumb, "blob:shot");
  cards[1].props.onClick();
  tree = runtime.render(Attachments, props);
  const lightbox = all(tree, LIGHTBOX)[0];
  assert.equal(lightbox.props.src, "blob:shot");
  assert.deepEqual(lightbox.props.labels, { dialog: "图片预览", close: "关闭预览" });
  // An empty rail still renders its (empty) holder, so the Add files button can find this card's rail.
  const empty = hooks().render(Attachments, { ...props, attachments: [] });
  assert.equal(empty.type, "div");
  assert.equal(all(empty, "ui.FileCard").length, 0);
});

function dropHarness({ canAcceptDrop = true, readFileDrag = () => undefined } = {}) {
  const listeners = {};
  const doc = {
    documentElement: "HTML", body: "BODY",
    addEventListener: (type, fn) => { listeners[type] = fn; },
    removeEventListener: (type) => { delete listeners[type]; },
  };
  const win = { innerWidth: 1000, innerHeight: 800, addEventListener: (type, fn) => { listeners[`win:${type}`] = fn; }, removeEventListener: (type) => { delete listeners[`win:${type}`]; } };
  const added = [];
  const active = [];
  return { doc, win, listeners, added, active, args: { doc, win, canAcceptDrop, onAddFiles: (files, dirs) => added.push({ files, dirs }), setDragActive: (on) => active.push(on), readFileDrag } };
}
const dragEvent = (types, files = [], target = { closest: () => null }) => {
  const event = { dataTransfer: { types, files, items: files.map(() => ({ kind: "file" })), dropEffect: "" }, target, clientX: 10, clientY: 10, prevented: false };
  event.preventDefault = () => { event.prevented = true; };
  return event;
};

test("dropping files anywhere adds them through onAddFiles (the composer's own validation), with the invitation shown while dragging", () => {
  const { installDropEvents } = loadClient().__test;
  const drop = dropHarness();
  const uninstall = installDropEvents(drop.args);
  const files = [file("a.txt", 1), file("b.png", 2)];
  drop.listeners.dragenter(dragEvent(["Files"], files));
  assert.deepEqual(drop.active, [true]);
  const over = dragEvent(["Files"], files);
  drop.listeners.dragover(over);
  assert.equal(over.dataTransfer.dropEffect, "copy");
  const event = dragEvent(["Files"], files);
  drop.listeners.drop(event);
  assert.equal(event.prevented, true);
  assert.deepEqual(drop.added.map((a) => a.files), [files]);
  assert.deepEqual(drop.active, [true, false]);
  // Text drags are not ours.
  const text = dragEvent(["text/plain"]);
  drop.listeners.drop(text);
  assert.equal(text.prevented, false);
  uninstall();
  assert.deepEqual(Object.keys(drop.listeners), []);
});

test("a drop that cannot be taken now adds nothing; a file dragged from inside Qiao only counts on the input card", () => {
  const { installDropEvents } = loadClient().__test;
  const blocked = dropHarness({ canAcceptDrop: false });
  installDropEvents(blocked.args);
  const over = dragEvent(["Files"], [file("a", 1)]);
  blocked.listeners.dragover(over);
  assert.equal(over.dataTransfer.dropEffect, "none");
  blocked.listeners.drop(dragEvent(["Files"], [file("a", 1)]));
  assert.deepEqual(blocked.added, []);

  const original = file("original.png", 5);
  const inside = dropHarness({ readFileDrag: () => original });
  installDropEvents(inside.args);
  const offCard = dragEvent(["application/x-dsh-file"], []);
  inside.listeners.drop(offCard);
  assert.equal(offCard.prevented, false);
  const onCard = dragEvent(["application/x-dsh-file"], [], { closest: (selector) => (selector === "[data-composer-card]" ? {} : null) });
  inside.listeners.dragenter(onCard);
  assert.deepEqual(inside.active, [], "an in-app drag shows no full-page invitation (dsh's own drag feedback does)");
  inside.listeners.drop(onCard);
  assert.deepEqual(inside.added.map((a) => a.files), [[original]]);
});

test("the drag count survives a reinstall mid-drag, so moving onto the input keeps the invitation up", () => {
  const { installDropEvents } = loadClient().__test;
  const drop = dropHarness();
  const depth = { current: 0 };
  const files = [file("a.txt", 1)];
  let uninstall = installDropEvents({ ...drop.args, depth });
  drop.listeners.dragenter(dragEvent(["Files"], files)); // into the window
  uninstall();
  uninstall = installDropEvents({ ...drop.args, depth }); // a re-render reinstalled the listeners
  // Moving onto the input: enter on the new element first, then leave on the old one.
  drop.listeners.dragenter(dragEvent(["Files"], files));
  drop.listeners.dragleave(dragEvent(["Files"], files));
  assert.equal(drop.active.at(-1), true, "the invitation is still shown over the input");
  uninstall();
});

test("listeners read the latest props, so a change mid-drag needs no reinstall", () => {
  const { installDropEvents } = loadClient().__test;
  const drop = dropHarness();
  const added = [];
  const latest = { current: { canAcceptDrop: false, onAddFiles: () => assert.fail("stale callback"), readFileDrag: () => undefined } };
  installDropEvents({ ...drop.args, latest });
  latest.current = { canAcceptDrop: true, onAddFiles: (files) => added.push(files), readFileDrag: () => undefined };
  const over = dragEvent(["Files"], [file("a", 1)]);
  drop.listeners.dragover(over);
  assert.equal(over.dataTransfer.dropEffect, "copy");
  drop.listeners.drop(dragEvent(["Files"], [file("a", 1)]));
  assert.equal(added.length, 1);
});

// ── queue strip (conversation.input.dock id queue) ──────────────────────────

const text = (t) => ({ type: "text", text: t });

test("queue rows as dsh splits them: admitted rows minus the ones already echoed in the chat, plus queued submissions not yet admitted", () => {
  const { queueRows, queueText, queueAttachments } = loadClient().__test;
  const inbox = { "next-turn": [
    { id: "m1", content: [text("one")], source: { kind: "user", rpcId: "r1" } },
    { id: "m2", content: [text("two")], source: { kind: "user", rpcId: "r2" } },
    { id: "m3", content: [text("three")], source: { kind: "system" } },
  ] };
  const pending = [
    { requestId: "r2", placement: "transcript" },
    { requestId: "r1", placement: "queued" },
    { requestId: "r4", placement: "queued", text: "four" },
  ];
  const { queue, pendingQueue } = queueRows(inbox, pending);
  assert.deepEqual(queue.map((row) => row.id), ["m1", "m3"]);
  assert.deepEqual(pendingQueue.map((row) => row.requestId), ["r4"]);
  assert.deepEqual(queueRows(undefined, undefined), { queue: [], pendingQueue: [] });
  assert.equal(queueText([text("a"), text("b")]), "ab");
  assert.equal(queueText([text("a"), { type: "image", attachment: {} }]), null);
  assert.deepEqual(queueAttachments([text("a"), { type: "image", attachment: { attachmentId: "x" } }, { type: "image" }, { type: "file", attachment: { name: "f" } }]), [
    { type: "image", attachment: { attachmentId: "x" } }, { type: "file", attachment: { name: "f" } },
  ]);
});

function queueProps(overrides = {}) {
  const calls = [];
  const notes = [];
  const state = { pendingSubmissions: [], running: true, subagent: null, ...overrides.session };
  return {
    calls,
    notes,
    props: {
      useSession: (select) => select(state),
      useProjection: (key) => (key === "inbox" ? overrides.inbox : undefined),
      updateQueue: overrides.updateQueue ?? (async (id, action) => { calls.push([id, action]); }),
      notify: (level, message) => notes.push([level, message]),
      loadImage: async () => "blob:q",
      renderFactorySlot: (name, props) => ({ type: `factory:${name}`, props: { ...props, children: [] } }),
      t: tc,
    },
  };
}

test("queue: steer, remove and edit send dsh's queue actions for that row", async () => {
  const runtime = hooks();
  const { QiaoQueue } = loadClient(runtime).__test;
  const { props, calls } = queueProps({ inbox: { "next-turn": [{ id: "m1", content: [text("看看 refresh")], source: { kind: "user", rpcId: "r1" } }] } });
  let tree = runtime.render(QiaoQueue, props);
  assert.equal(tree.props["data-queue-dock"], "");
  // The text goes through dsh's user.text factory (chips, secret masks), one line.
  const factory = all(tree, "factory:conversation.user.text")[0];
  assert.deepEqual({ text: factory.props.text, interactive: factory.props.interactive, ellipsis: factory.props.ellipsis }, { text: "看看 refresh", interactive: false, ellipsis: true });
  const steer = all(tree, "ui.Button").find((b) => textOf(b) === "插话发送");
  steer.props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  const remove = all(tree, "ui.IconButton").find((b) => b.props.label === "删除排队消息");
  remove.props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  const edit = all(tree, "ui.IconButton").find((b) => b.props.label === "编辑排队消息");
  edit.props.onClick();
  tree = runtime.render(QiaoQueue, props);
  const input = all(tree, "ui.Input")[0];
  assert.equal(input.props.value, "看看 refresh");
  input.props.onValueChange("改成这句");
  tree = runtime.render(QiaoQueue, props);
  all(tree, "ui.Input")[0].props.onKeyDown({ key: "Enter", preventDefault() {}, stopPropagation() {}, nativeEvent: {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [
    ["m1", { kind: "steer" }],
    ["m1", { kind: "remove" }],
    ["m1", { kind: "edit", content: [{ type: "text", text: "改成这句" }] }],
  ]);
});

test("queue: a failed action says dsh's line in the composer's notice; steering waits for a running turn; non-text rows cannot be edited", async () => {
  const runtime = hooks();
  const { QiaoQueue } = loadClient(runtime).__test;
  const { props, notes } = queueProps({
    inbox: { "next-turn": [{ id: "m1", content: [text("x"), { type: "image", attachment: { attachmentId: "i" } }], source: { kind: "user" } }] },
    session: { running: false },
    updateQueue: async () => { throw new Error("gone"); },
  });
  const tree = runtime.render(QiaoQueue, props);
  const steer = all(tree, "ui.Button").find((b) => textOf(b) === "插话发送");
  assert.equal(steer.props.disabled, true);
  assert.equal(steer.props.title, "仅运行中可插话发送");
  const edit = all(tree, "ui.IconButton").find((b) => b.props.icon === "Icon.Edit" || textOf(b.props.icon) === "");
  assert.equal(all(tree, "ui.IconButton").find((b) => b.props.label === "包含非文本内容，暂不支持编辑").props.disabled, true);
  assert.ok(edit);
  all(tree, "ui.IconButton").find((b) => b.props.label === "删除排队消息").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(notes, [["error", "删除失败：这条消息可能已经开始发送。"]]);
});

test("queue: several rows fold under「N 条排队消息」; rows still on their way show 发送中… and no actions; nothing queued renders nothing", () => {
  const runtime = hooks();
  const { QiaoQueue } = loadClient(runtime).__test;
  const inbox = { "next-turn": [{ id: "m1", content: [text("a")], source: { kind: "user" } }] };
  const { props } = queueProps({ inbox, session: { pendingSubmissions: [{ requestId: "r9", placement: "queued", text: "b", attachments: [] }] } });
  let tree = runtime.render(QiaoQueue, props);
  const head = all(tree, "ui.Button").find((b) => b.props.className === "qcm-q-head");
  assert.match(textOf(head), /^2 条排队消息/);
  assert.equal(head.props["aria-expanded"], false);
  assert.equal(all(tree, "li").length, 0);
  head.props.onClick();
  tree = runtime.render(QiaoQueue, props);
  const rows = all(tree, "li");
  assert.equal(rows.length, 2);
  assert.equal(rows[1].props["data-pending"], "");
  assert.match(textOf(rows[1]), /发送中…/);
  assert.equal(all(rows[1], "ui.IconButton").length + all(rows[1], "ui.Button").length, 0);
  assert.equal(hooks().render(QiaoQueue, queueProps({ inbox: { "next-turn": [] } }).props), null);
  // A read-only subagent: rows show, no actions.
  const readOnly = hooks().render(QiaoQueue, queueProps({ inbox, session: { subagent: { address: { mode: "fixed" } } } }).props);
  assert.equal(all(readOnly, "ui.IconButton").length, 0);
});

test("queue: the entry's services come from the session scope the way dsh's QueueDock gets them", async () => {
  const client = loadClient();
  const fake = fakeCtx();
  const calls = [];
  const conversation = {
    updateQueue: async (id, action) => calls.push(["update", id, action]),
    input: { for: (scope) => ({ notify: (level, message) => calls.push(["notify", scope.id, level, message]) }) },
  };
  const actx = { id: "scope_1", get: (name) => (name === "conversation" ? conversation : undefined) };
  const original = fake.ctx.inject;
  fake.ctx.inject = (names, callback) => original(names, (scope) => callback({ ...scope, sessions: { scope: (id) => (id === "ses_1" ? actx : undefined) }, uiConversation: { imageUrl: async (id, ref) => `url:${id}:${ref.attachmentId}` } }));
  client.apply(fake.ctx);
  const entry = fake.entries().find((spec) => spec.name === "conversation.input.dock");
  const injected = entry.inject("ses_1");
  await injected.updateQueue("m1", { kind: "remove" });
  injected.notify("error", "x");
  assert.equal(await injected.loadImage({ attachmentId: "a" }), "url:ses_1:a");
  assert.deepEqual(calls, [["update", "m1", { kind: "remove" }], ["notify", "scope_1", "error", "x"]]);
  assert.throws(() => entry.inject("ses_unknown"), /resolved no scope/);
});

// ── context meter (conversation.composer.dock) ──────────────────────────────

test("context usage is dsh's arithmetic: projected tokens first, capped at 100%, nothing until both numbers are known", () => {
  const { contextOccupancy, formatTokens } = loadClient().__test;
  assert.equal(contextOccupancy(undefined), null);
  assert.equal(contextOccupancy({ pressureTokens: 10 }), null);
  assert.equal(contextOccupancy({ contextWindow: 1000 }), null);
  assert.deepEqual(contextOccupancy({ pressureTokens: 420, contextWindow: 1000 }), { percent: 42, usedTokens: 420, contextWindow: 1000 });
  assert.deepEqual(contextOccupancy({ pressureTokens: 420, projectedTokens: 455, contextWindow: 1000 }), { percent: 46, usedTokens: 455, contextWindow: 1000 });
  assert.equal(contextOccupancy({ pressureTokens: 5000, contextWindow: 1000 }).percent, 100);
  assert.equal(contextOccupancy({ pressureTokens: 0, contextWindow: 1000 }).percent, 0);
  assert.equal(formatTokens(999, tc), "999");
  assert.equal(formatTokens(55300, tc), "55.3K");
  assert.equal(formatTokens(131072, tc), "131K");
  assert.equal(formatTokens(2500000, tc), "2.5M");
});

test("the meter reads「上下文 42%」, turns to the warning tone from 85%, and its panel lists dsh's breakdown and compacts with `/compact`", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const own = fill(client.__test.DICTS.zh);
  const Meter = client.__test.createContextMeter(own);
  const lines = [];
  const base = { useSession: (select) => select({ running: false }), run: async (line) => { lines.push(line); }, t: tc };
  assert.equal(runtime.render(Meter, { ...base, useProjection: () => undefined }), null);
  const projections = { contextPressure: { pressureTokens: 55300, contextWindow: 131072 }, contextBreakdown: { systemTokens: 12000, toolsTokens: 9000, messageTokens: 34300 } };
  let tree = hooks().render(Meter, { ...base, useProjection: (key) => projections[key] });
  const dropdown = all(tree, "ui.Dropdown")[0];
  assert.equal(textOf(dropdown.props.trigger), "上下文 42%");
  assert.equal(dropdown.props.trigger.props["aria-label"], "上下文已用 42%");
  assert.equal(dropdown.props.trigger.props["data-high"], undefined);
  const panel = dropdown.props.content;
  assert.match(textOf(panel), /~55.3K \/ 131K/);
  // Breakdown rows: name left, figure right (dt / dd in a flex row).
  assert.deepEqual(all(panel, "dt").map((dt, i) => [textOf(dt), textOf(all(panel, "dd")[i])]), [["系统提示词", "~12K"], ["工具定义", "~9K"], ["对话消息", "~34.3K"]]);
  const compact = all(panel, "ui.Button").find((b) => textOf(b) === "现在压缩");
  assert.equal(compact.props.block, true, "full width");
  assert.ok(compact.props.icon, "with an icon");
  compact.props.onClick();
  assert.deepEqual(lines, ["/compact"]);
  projections.contextPressure = { pressureTokens: 120000, contextWindow: 131072 };
  tree = hooks().render(Meter, { ...base, useProjection: (key) => projections[key] });
  const high = all(tree, "ui.Dropdown")[0].props.trigger;
  assert.equal(high.props["data-high"], "");
  assert.equal(all(high, "ui.Progress")[0].props.tone, "warn");
  // While a turn runs, compacting waits.
  tree = hooks().render(Meter, { ...base, useSession: (select) => select({ running: true }), useProjection: (key) => projections[key] });
  assert.equal(all(all(tree, "ui.Dropdown")[0].props.content, "ui.Button").find((b) => textOf(b) === "现在压缩").props.disabled, true);
});

test("the stats row reads「总 token · 速度 · 缓存命中」, without turn and step counts, and drops what it has no figure for", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const own = fill(client.__test.DICTS.zh);
  const { formatSpeed, cacheHitPercent, createStatsReading } = client.__test;
  assert.equal(formatSpeed(94.4), "94");
  assert.equal(formatSpeed(7.26), "7.3");
  assert.equal(cacheHitPercent(0, 0), null);
  assert.equal(cacheHitPercent(80, 100), "80");
  assert.equal(cacheHitPercent(100, 100), "100");
  assert.equal(cacheHitPercent(9996, 10000), "99.96", "not a full hit: never rounds up to 100");
  const Reading = createStatsReading(own);
  const usage = { uncachedInputTokens: 100000, cacheReadTokens: 600000, cacheWriteTokens: 50000, outputTokens: 32000 };
  const stats = { decodeTokens: 9400, decodeMs: 100000, turns: 2, steps: 16 };
  const read = (projections) => runtime.render(Reading, { t: tc, useProjection: (key) => projections[key] });
  const tree = read({ tokenUsage: usage, sessionStats: stats });
  assert.equal(tree.props.title, "782K tok · 94 tok/s · 缓存命中 80%");
  assert.equal(tree.props["data-composer-stat"], "activity", "keeps the dock's clipping rules");
  assert.ok(!/轮|步/.test(textOf(all(tree, "ui.Dropdown")[0].props.trigger)), "the row itself: no turns or steps (the panel may list them)");
  assert.equal(read({ tokenUsage: usage }).props.title, "782K tok · 缓存命中 80%", "no timing yet: no speed");
  assert.equal(read({ sessionStats: stats }), null, "nothing billed yet: nothing shown");
  assert.equal(read({ tokenUsage: { uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 } }), null);
});

test("clicking the stats row opens the breakdown: Token 用量 and 会话统计, name left and figure right", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const own = fill(client.__test.DICTS.zh);
  const { createStatsReading, formatDuration } = client.__test;
  assert.equal(formatDuration(3240, own), "3.2 秒");
  assert.equal(formatDuration(42400, own), "42 秒");
  assert.equal(formatDuration(125000, own), "2 分 5 秒");
  const Reading = createStatsReading(own);
  const usage = { uncachedInputTokens: 100000, cacheReadTokens: 600000, cacheWriteTokens: 50000, outputTokens: 32000 };
  const stats = { turns: 2, steps: 16, llmMs: 125000, toolMs: 8000, ttftMs: 16000, ttftSteps: 16, decodeTokens: 9400, decodeMs: 100000 };
  const tree = runtime.render(Reading, { t: tc, useProjection: (key) => ({ tokenUsage: usage, sessionStats: stats })[key] });
  const dropdown = all(tree, "ui.Dropdown")[0];
  assert.match(textOf(dropdown.props.trigger), /^782K tok94 tok\/s/, "the whole row is the trigger");
  const panel = dropdown.props.content;
  assert.match(textOf(panel), /Token 用量/);
  assert.match(textOf(panel), /会话统计/);
  assert.deepEqual(all(panel, "dt").map((dt, i) => [textOf(dt), textOf(all(panel, "dd")[i])]), [
    ["合计", "782K"], ["未缓存输入", "100K"], ["缓存读取", "600K"], ["缓存写入", "50K"], ["输出", "32K"], ["缓存命中", "80%"],
    ["轮次", "2 轮 16 步"], ["模型用时", "2 分 5 秒"], ["工具调用用时", "8 秒"], ["首 token 平均", "1 秒"], ["输出速度", "94 tok/s"]
  ]);
  const onlyTokens = runtime.render(Reading, { t: tc, useProjection: (key) => ({ tokenUsage: usage })[key] });
  assert.ok(!/会话统计/.test(textOf(all(onlyTokens, "ui.Dropdown")[0].props.content)), "no timing yet: no session group");
});

test("the stats row follows 设置「性能与用量」: 简洁 drops the token total, 详细 (dsh's default) keeps it, and a change shows at once", () => {
  const runtime = hooks();
  const client = loadClient(runtime);
  const own = fill(client.__test.DICTS.zh);
  const { createStatsReading, statsModeOf } = client.__test;
  assert.equal(statsModeOf(null), "detailed");
  assert.equal(statsModeOf({ getSnapshot: () => ({ value: { performanceUsage: "bogus" } }) }), "detailed");
  let value = { performanceUsage: "compact" };
  const listeners = new Set();
  const form = { getSnapshot: () => ({ value }), subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); } };
  const Reading = createStatsReading(own, form);
  const usage = { uncachedInputTokens: 100000, cacheReadTokens: 600000, cacheWriteTokens: 50000, outputTokens: 32000 };
  const stats = { decodeTokens: 9400, decodeMs: 100000 };
  const read = () => runtime.render(Reading, { t: tc, useProjection: (key) => ({ tokenUsage: usage, sessionStats: stats })[key] });
  assert.equal(read().props.title, "94 tok/s · 缓存命中 80%");
  value = { performanceUsage: "detailed" };
  assert.equal(read().props.title, "782K tok · 94 tok/s · 缓存命中 80%");
  assert.equal(statsModeOf(form), "detailed");
});

test("without the settings service the stats row is not replaced: dsh's own two pills stay", () => {
  const client = loadClient();
  const fake = fakeCtx({ missing: ["configForms"] });
  client.apply(fake.ctx);
  assert.deepEqual(fake.entries().filter((e) => e.name === "conversation.composer.dock").map((e) => e.id), ["qiao-context"]);
});

test("only one context meter: the CSS hides the ring dsh draws under the card (not a slot), never ours", () => {
  const { CSS } = loadClient().__test;
  assert.match(CSS, /\[data-composer-dock\]>:not\(\.qcm-ctx-root\):has\(button\[aria-haspopup=dialog\]>svg>circle\+circle\)\{display:none\}/);
});

test("the dictionaries have the same keys in Chinese and English", () => {
  const { DICTS } = loadClient().__test;
  assert.deepEqual(Object.keys(DICTS.en).sort(), Object.keys(DICTS.zh).sort());
  const zh = JSON.parse(readFileSync(join(PLUGIN, "locale/zh.json"), "utf8"));
  const en = JSON.parse(readFileSync(join(PLUGIN, "locale/en.json"), "utf8"));
  assert.ok(zh.meta.title && en.meta.title);
});

// ── 调试剧本的「/」命令（开发版的 qiao-debug 模型）：并进 dsh 的「/」菜单，另一组 ──

test("调试命令：和 dsh-qiao-devchat/script.js 的 KEYWORDS 同样的词、同样的顺序，后面是「继续」「快速」；中英文案都有", async () => {
  const { DEBUG_KEYWORDS, DICTS } = loadClient().__test;
  const { pathToFileURL } = await import("node:url");
  const devchat = join(PLUGIN, "../dsh-qiao-devchat");
  const script = await import(pathToFileURL(join(devchat, "script.js")).href);
  assert.deepEqual(DEBUG_KEYWORDS.slice(0, -2).map((entry) => [entry.word, entry.id]), script.KEYWORDS);
  assert.deepEqual(DEBUG_KEYWORDS.slice(-2).map((entry) => entry.word), ["继续", script.FAST_WORD]);
  assert.match(readFileSync(join(devchat, "script.js"), "utf8"), /\^\\s\*继续/);
  for (const entry of DEBUG_KEYWORDS) {
    assert.ok(DICTS.zh[`debug.${entry.id}`], entry.id);
    assert.ok(DICTS.en[`debug.${entry.id}`], entry.id);
  }
});

test("调试命令：apply 往 ctx.inputTriggers 注册一组「/」来源（排在 dsh 指令后面，不参与 Space / Enter 判定），卸载时撤掉", () => {
  const client = loadClient();
  const fake = fakeCtx();
  client.apply(fake.ctx);
  assert.equal(fake.triggers.length, 1);
  const [source] = fake.triggers;
  assert.equal(source.trigger, "/");
  assert.equal(source.name, "qiao-debug");
  assert.ok(source.order > 0);
  assert.equal(source.matchSpace, undefined);
  assert.equal(source.matchEnter, undefined);
  assert.equal(source.matchClaim, undefined);
  fake.unload();
  assert.equal(fake.triggers.length, 0);
  // 没有 inputTriggers（旧运行时）：只少这一块。
  const without = fakeCtx({ missing: ["inputTriggers"] });
  client.apply(without.ctx);
  assert.equal(without.triggers.length, 0);
  without.unload();
});

test("调试命令：只有会话当前的模型是调试剧本时才有候选，按关键词过滤", async () => {
  const { createDebugSource, debugSessionOf, DICTS, DEBUG_KEYWORDS } = loadClient().__test;
  const current = { s1: { provider: "qiao-debug", model: "script" }, s2: { provider: "qiao", model: "flash" }, s3: null };
  const models = { directoryFor: (id) => { if (!(id in current)) throw new Error("no scope"); return { store: { getSnapshot: () => ({ current: current[id] }) } }; } };
  const isDebug = debugSessionOf(models);
  assert.equal(isDebug("s1"), true);
  assert.equal(isDebug("s2"), false);
  assert.equal(isDebug("s3"), false);
  assert.equal(isDebug("gone"), false);
  const source = createDebugSource(isDebug, fill(DICTS.zh));
  const ask = (sessionId, query) => source.candidates({ sessionId }, { query, position: "leading", drilled: false, signal: new AbortController().signal });
  assert.deepEqual(await ask("s2", ""), []);
  assert.deepEqual(await ask("gone", ""), []);
  const all = await ask("s1", "");
  assert.equal(all.length, DEBUG_KEYWORDS.length);
  assert.deepEqual(all[0], { name: "帮助", value: "help", description: "列出所有场景的说明", section: "调试剧本" });
  assert.deepEqual((await ask("s1", "文")).map((c) => c.name), ["长文"]);
  assert.deepEqual((await ask("s1", "截")).map((c) => c.name), ["截断"]);
  assert.deepEqual((await ask("s1", "par")).map((c) => c.name), ["并行"]);
  assert.deepEqual(await ask("s1", "没有"), []);
});

test("调试命令：选中换成关键词本身（不带斜杠）；「快速」换成「快速 /」，菜单接着开着", async () => {
  const { createDebugSource, DICTS } = loadClient().__test;
  const source = createDebugSource(() => true, fill(DICTS.zh));
  const pick = (value) => source.onPick({ candidate: { name: "x", value }, session: { sessionId: "s1" }, position: "inline", via: "menu", action: "pick", span: { start: 0, end: 2, draftRev: 1 } });
  assert.deepEqual(pick("cut"), { text: "截断 " });
  assert.deepEqual(pick("resume"), { text: "继续 " });
  assert.deepEqual(pick("fast"), { text: "快速 /", continue: true });
  assert.equal(pick("unknown"), undefined);
});

// ── 引用（qiao.refs）───────────────────────────────────────────────────────

test("引用：收拾字段、写成 <qiao-ref> 再读回来一样；属性和正文里的 < > \" & 都转义，换行收成一行", () => {
  const { cleanRef, formatRef, findRef, splitRefs } = loadClient().__test;
  assert.equal(cleanRef({ kind: "Video", label: "x" }), null);
  assert.equal(cleanRef({ kind: "video.clip" }), null);
  const ref = { kind: "video.clip", label: "a \"b\" <c>", detail: "0.0–3.0 秒", link: "/p/剪辑/片子/film.html#shot1", icon: "video", text: "clip `shot1`\n& more <x>", extra: "drop" };
  const tag = formatRef(ref);
  assert.ok(!tag.includes("\n"));
  assert.match(tag, /^<qiao-ref kind="video\.clip" label="a &quot;b&quot; &lt;c&gt;" detail="0\.0–3\.0 秒" link="[^"]+" icon="video">clip `shot1` &amp; more &lt;x&gt;<\/qiao-ref>$/);
  const back = findRef(`前面\n${tag}\n后面`);
  assert.deepEqual(back.ref, { kind: "video.clip", label: "a \"b\" <c>", detail: "0.0–3.0 秒", link: "/p/剪辑/片子/film.html#shot1", icon: "video", text: "clip `shot1` & more <x>" });
  // Agent 的输入框把卡片当引用块发：前面的「> 」也算在这一段里。
  const quoted = `> ${tag}\n\n这里字幕往上挪`;
  assert.equal(findRef(quoted).start, 0);
  assert.deepEqual(splitRefs(quoted), { body: "这里字幕往上挪", refs: [back.ref] });
  assert.deepEqual(splitRefs("没有引用"), { body: "没有引用", refs: [] });
  // 认不出的属性、kind 不合格的整段不算。
  assert.equal(findRef('<qiao-ref kind="BAD" label="x">t</qiao-ref>'), undefined);
});

test("引用：add 放进 Bot / 群的输入框走 qiao:ref 事件，放进 Agent 会话走 inputActions.insertQuote；没有地方放回 false", () => {
  const events = [];
  const window = { dispatchEvent: (event) => { events.push(event); if (event.type === "qiao:ref") event.detail.handled = event.detail.draftKey === "bot:b1"; return true; } };
  globalThis.CustomEvent ??= class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
  let exported;
  const loader = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? hooks().react : name === "dsh-qiao-ui" ? UI : {})); } } };
  new Function("window", "document", readFileSync(join(PLUGIN, "client.js"), "utf8"))({ ...loader, ...window }, { querySelector: () => null });
  const { addRefs, agentInputs, refSummary, formatRef } = exported.__test;
  const ref = { kind: "video.clip", label: "shot1", detail: "0.0–3.0 秒", text: "clip shot1" };
  assert.equal(addRefs({ chat: "bot:b1" }, ref), true);
  assert.equal(events[0].type, "qiao:ref");
  assert.deepEqual(events[0].detail.refs, [ref]);
  assert.equal(addRefs({ chat: "room:r1" }, [ref]), false);
  assert.equal(addRefs({ chat: "nope" }, [ref]), false);
  assert.equal(addRefs({ session: "s1" }, [ref]), false);
  const calls = [];
  agentInputs.set("s1", new Set([{ actions: { insertQuote: (text, summary) => { calls.push(["quote", text, summary]); return true; }, captureInsertion: () => "here", insertText: (text, span) => { calls.push(["text", text, span]); return true; } } }]));
  assert.equal(addRefs({ session: "s1" }, [ref, { kind: "bad" }], { text: "讲讲这是怎么做的" }), true);
  assert.deepEqual(calls, [["quote", formatRef(ref), refSummary(ref)], ["text", "讲讲这是怎么做的", "here"]]);
  assert.deepEqual(refSummary(ref), { label: "shot1 · 0.0–3.0 秒", title: "shot1", detail: "0.0–3.0 秒", body: "clip shot1" });
  agentInputs.clear();
});

test("引用：add 带 send 替用户发出去——Bot 由 qiao-bot 直接发（不动草稿），Agent 输入框空着才 submit，有字只放进去", () => {
  const events = [];
  const window = { dispatchEvent: (event) => { events.push(event); if (event.type === "qiao:ref" && event.detail.draftKey === "bot:b1") { event.detail.handled = true; event.detail.sent = event.detail.send; } return true; } };
  globalThis.CustomEvent ??= class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
  let exported;
  const loader = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? hooks().react : name === "dsh-qiao-ui" ? UI : {})); } } };
  new Function("window", "document", readFileSync(join(PLUGIN, "client.js"), "utf8"))({ ...loader, ...window }, { querySelector: () => null });
  const { addRefs, agentInputs } = exported.__test;
  const ref = { kind: "workbench.action", label: "发布到 2 个平台", text: "act" };
  assert.equal(addRefs({ chat: "bot:b1" }, ref, { send: true }), "sent");
  assert.equal(events[0].detail.send, true);
  assert.equal(addRefs({ chat: "room:x" }, ref, { send: true }), false);
  // 不带 send 照旧回 true。
  assert.equal(addRefs({ chat: "bot:b1" }, ref), true);
  const calls = [];
  const actions = (span) => ({ insertQuote: () => (calls.push("quote"), true), captureInsertion: () => span, insertText: () => true, submit: () => calls.push("submit") });
  agentInputs.set("s1", new Set([{ actions: actions({ start: 0, end: 0, draftRev: 1 }) }]));
  assert.equal(addRefs({ session: "s1" }, ref, { send: true }), "sent");
  assert.deepEqual(calls, ["quote", "submit"]);
  calls.length = 0;
  agentInputs.set("s1", new Set([{ actions: actions({ start: 5, end: 5, draftRev: 1 }) }]));
  assert.equal(addRefs({ session: "s1" }, ref, { send: true }), "draft");
  assert.deepEqual(calls, ["quote"]);
  assert.equal(addRefs({ session: "none" }, ref, { send: true }), false);
  agentInputs.clear();
});

test("引用：apply 挂上 globalThis[qiao.refs] 和消息规则，卸载时都拿掉", () => {
  const client = loadClient();
  const fake = fakeCtx();
  client.apply(fake.ctx);
  const api = globalThis[Symbol.for("qiao.refs")];
  assert.equal(typeof api?.add, "function");
  assert.equal(typeof api.RefChip, "function");
  const rule = client.__test.refRule;
  const text = `看这里 ${api.format({ kind: "video.clip", label: "shot1", text: "t" })}`;
  assert.deepEqual(rule.match(text, 0), { id: "qiao-ref", start: 4, end: text.length, data: { kind: "video.clip", label: "shot1", text: "t" } });
  fake.unload();
  assert.equal(globalThis[Symbol.for("qiao.refs")], undefined);
});

// ── branch usage (branch-usage.js + branchFigures): a forked Session counts only what it did after the fork ──
const branch = await import(join(PLUGIN, "branch-usage.js"));

function foldBranch(events, inherited) {
  const def = branch.branchUsageProjection;
  let state = def.init({}, inherited);
  for (const event of events) state = def.apply(state, event);
  return { state, view: def.wire.view(state) };
}

// one turn of one tool step and one final step, numbered from `seq`, `turn`, at time `t`
function turnEvents(seq, turn, t, usage) {
  const e = (type, data, dt) => ({ seq: seq++, time: t + dt, type, data });
  return [
    e("turn/start", { turn }, 0),
    e("step/start", { turn, step: 0 }, 1),
    e("assistant/message", { turn, step: 0, usage: usage[0], stream: [] }, 11),
    e("tool/call", { turn, step: 0, callId: `c${turn}` }, 12),
    e("tool/result", { turn, step: 0, message: { source: { callId: `c${turn}` } } }, 32),
    e("step/end", { turn, step: 0 }, 33),
    e("step/start", { turn, step: 1 }, 34),
    // usage from the stream's last usage chunk instead of data.usage
    e("assistant/attempt", { turn, step: 1, stream: [{ type: "chunk", time: 40, chunk: { type: "usage", usage: usage[1] } }] }, 40),
    e("assistant/message", { turn, step: 1, stream: [{ type: "chunk", time: 40, chunk: { type: "usage", usage: usage[1] } }] }, 44),
    e("step/end", { turn, step: 1 }, 45),
    e("turn/end", { turn }, 46),
  ];
}

test("branch usage: an unforked Session has no value, so the row keeps dsh's figures", () => {
  const events = turnEvents(0, 0, 1000, [{ inputTokens: 100, outputTokens: 10 }, { inputTokens: 5, outputTokens: 7, cacheReadTokens: 100 }]);
  const { view } = foldBranch(events, 0);
  assert.equal(view, null);
  const { branchFigures } = loadClient().__test;
  const dsh = { usage: { uncachedInputTokens: 1 }, stats: { turns: 3 } };
  assert.deepEqual(branchFigures(dsh.usage, dsh.stats, null), dsh);
  assert.deepEqual(branchFigures(dsh.usage, dsh.stats, undefined), dsh);
});

test("branch usage: the inherited prefix is skipped, the rest sums like dsh's tokenUsage and sessionStats", () => {
  const inherited = turnEvents(0, 0, 1000, [{ inputTokens: 900, outputTokens: 90 }, { inputTokens: 900, outputTokens: 90 }]);
  const own = turnEvents(inherited.length, 1, 5000, [{ inputTokens: 100, outputTokens: 10, cacheWriteTokens: 3 }, { inputTokens: 5, outputTokens: 7, cacheReadTokens: 100 }]);
  const { view } = foldBranch([...inherited, ...own], inherited.length);
  assert.deepEqual(view, {
    uncachedInputTokens: 105, outputTokens: 17, cacheReadTokens: 100, cacheWriteTokens: 3,
    turns: 1, steps: 2, llmMs: 10 + 10, toolMs: 20,
  });
});

test("branch usage: a step's newer sample replaces the older, a retry bills both, an unchanged view keeps its object", () => {
  const def = branch.branchUsageProjection;
  let state = def.init({}, 1);
  const at = (seq, type, data) => ({ seq, time: seq, type, data });
  state = def.apply(state, at(1, "turn/start", { turn: 0 }));
  state = def.apply(state, at(1, "assistant/attempt", { turn: 0, step: 0, stream: [{ type: "chunk", chunk: { type: "usage", usage: { inputTokens: 10, outputTokens: 1 } } }] }));
  state = def.apply(state, at(2, "assistant/message", { turn: 0, step: 0, usage: { inputTokens: 10, outputTokens: 4 } }));
  assert.equal(def.wire.view(state).outputTokens, 4, "replaced, not added");
  state = def.apply(state, at(3, "llm/retry-started", { turn: 0, step: 0 }));
  state = def.apply(state, at(4, "assistant/message", { turn: 0, step: 0, usage: { inputTokens: 10, outputTokens: 4 } }));
  assert.equal(def.wire.view(state).uncachedInputTokens, 20, "the failed attempt stays billed");
  const before = def.wire.view(state);
  const same = def.apply(state, at(5, "user/message", {}));
  assert.equal(same, state, "an event it ignores returns the same state");
  const moved = def.apply(state, at(6, "step/start", { turn: 1, step: 0 }));
  assert.notEqual(moved, state);
  assert.equal(def.wire.view(moved), before, "state moved, figures did not: same view object");
  // checkpoint round trip
  const back = def.stateSchema.parse(JSON.parse(JSON.stringify(moved)));
  assert.deepEqual(def.wire.view(back), before);
  assert.equal(def.wire.viewSchema.parse(null), null);
  assert.throws(() => def.wire.viewSchema.parse({ ...before, turns: -1 }));
});

test("branch usage: branchFigures swaps the token buckets, counts and times, keeps dsh's speed and first-token figures", () => {
  const { branchFigures, statsParts } = loadClient().__test;
  const dshUsage = { uncachedInputTokens: 48000, outputTokens: 800, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const dshStats = { turns: 3, steps: 5, llmMs: 9000, toolMs: 100, ttftMs: 900, ttftSteps: 3, decodeMs: 1000, decodeTokens: 198 };
  const own = { uncachedInputTokens: 1000, outputTokens: 50, cacheReadTokens: 49000, cacheWriteTokens: 0, turns: 1, steps: 1, llmMs: 4000, toolMs: 0 };
  const { usage, stats } = branchFigures(dshUsage, dshStats, own);
  assert.deepEqual(usage, { uncachedInputTokens: 1000, outputTokens: 50, cacheReadTokens: 49000, cacheWriteTokens: 0 });
  assert.deepEqual(stats, { ...dshStats, turns: 1, steps: 1, llmMs: 4000, toolMs: 0 });
  const t = (key, vars) => (key === "tokens.k" ? `${vars.count}K` : `${key}:${JSON.stringify(vars)}`);
  const parts = statsParts(usage, stats, t, (key, vars) => `${key}:${JSON.stringify(vars)}`);
  assert.equal(parts.length, 3);
});

test("branch usage: a fork cut mid-turn does not count the source's open turn that dsh closes after the prefix", () => {
  const prefix = turnEvents(0, 0, 1000, [{ inputTokens: 900, outputTokens: 90 }, { inputTokens: 900, outputTokens: 90 }]);
  // the source is inside turn 1, step 0 when the side conversation is opened
  let seq = prefix.length;
  const e = (type, data, time) => ({ seq: seq++, time, type, data });
  const open = [e("turn/start", { turn: 1 }, 2000), e("step/start", { turn: 1, step: 0 }, 2001), e("tool/call", { turn: 1, step: 0, callId: "x" }, 2002)];
  const inherited = seq;
  // dsh-session buildForkSeed: end-seed, then openTurnClosers in the source's turn and step numbers
  const closers = [
    e("session/end-seed", { inherited: true }, 2003),
    e("tool/result", { turn: 1, step: 0, message: { source: { callId: "x" } } }, 2003),
    e("step/end", { turn: 1, step: 0 }, 2003),
    e("turn/end", { turn: 1, reason: { kind: "forked" } }, 2003),
  ];
  const before = foldBranch([...prefix, ...open, ...closers], inherited).view;
  assert.deepEqual(before, { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, turns: 0, steps: 0, llmMs: 0, toolMs: 0 });
  const own = turnEvents(seq, 2, 5000, [{ inputTokens: 10, outputTokens: 1 }, { inputTokens: 20, outputTokens: 2 }]);
  const { view, state } = foldBranch([...prefix, ...open, ...closers, ...own], inherited);
  assert.equal(view.turns, 1);
  assert.equal(view.steps, 2);
  assert.equal(view.uncachedInputTokens, 30);
  // a checkpoint keeps whether the branch's own work has begun; one without the field is refused (dsh re-folds it)
  assert.equal(branch.branchUsageProjection.stateSchema.parse(JSON.parse(JSON.stringify(state))).owned, true);
  const { owned: _o, ...old } = JSON.parse(JSON.stringify(state));
  assert.throws(() => branch.branchUsageProjection.stateSchema.parse(old));
});

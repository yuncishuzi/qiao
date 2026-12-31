// node --test scripts/brand/edge-glow.test.mjs
// 能拖动调整的边缘：主题色细线跟着鼠标走（dsh-qiao-brand watchEdgeGlow + EDGE_GLOW_CSS）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CLIENT = join(ROOT, "internal/app/plugins/dsh-qiao-brand/client.js");

function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => (name === "react/jsx-runtime" ? { jsx: () => null, jsxs: () => null } : {});
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  return exported;
}

const { watchEdgeGlow, watchFrameAnimation, EDGE_GLOW_CSS, EDGE_SELECTOR, WIDTH_EDGE_SELECTOR, EDGE_FRAME } = loadClient().__test;

let frames = [];
globalThis.requestAnimationFrame = (fn) => (frames.push(fn), frames.length);
globalThis.cancelAnimationFrame = () => {};
const flush = () => { const run = frames; frames = []; for (const fn of run) fn(); };

function element(rect, { edge = true, width = true, frame = true } = {}) {
  const listeners = new Map();
  const props = new Map();
  const el = {
    captured: false,
    hovered: true,
    style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) },
    props,
    listeners,
    getBoundingClientRect: () => (el.rectReads++, rect),
    hasPointerCapture: () => el.captured,
    rectReads: 0,
    matches: (sel) => (sel === ":hover" ? el.hovered : sel === WIDTH_EDGE_SELECTOR ? width : sel === EDGE_FRAME ? frame : false),
    closest: (sel) => (edge && sel === EDGE_SELECTOR ? el : null),
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type); },
    fire: (type, event = {}) => listeners.get(type)?.({ pointerId: 1, ...event }),
  };
  return el;
}

function fakeDoc({ active = true } = {}) {
  const listeners = new Map();
  const attrs = new Map();
  const body = [];
  const node = () => {
    const n = { style: {}, children: [], setAttribute() {}, appendChild: (c) => n.children.push(c), remove: () => { const i = body.indexOf(n); if (i >= 0) body.splice(i, 1); } };
    return n;
  };
  const scroller = { scrollTop: 1200, isConnected: true, offsetWidth: 1176, clientWidth: 1168 };
  const content = { getBoundingClientRect: () => ({ top: 60, left: 300, width: 1000, height: 800, right: 1300 }), querySelector: (sel) => (sel.includes("[data-conversation-scroll]") ? scroller : null) };
  return {
    scroller,
    listeners,
    attrs,
    body: { appendChild: (n) => body.push(n), nodes: body },
    vars: new Map(),
    defaultView: { innerWidth: 1440 },
    documentElement: { setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k), style: null },
    querySelector: (sel) => (sel.startsWith('[data-content-phase="active"]') && active ? content : null),
    createElement: () => node(),
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type, fn) => { if (listeners.get(type) === fn) listeners.delete(type); },
    over: (target, event) => listeners.get("pointerover")?.({ target, ...event }),
  };
}
function withStyle(doc) {
  doc.documentElement.style = { setProperty: (k, v) => doc.vars.set(k, v), removeProperty: (k) => doc.vars.delete(k) };
  return doc;
}

test("a vertical edge gets the pointer's y, a horizontal edge its x, at most once per frame", () => {
  const doc = withStyle(fakeDoc());
  const stop = watchEdgeGlow(doc);
  const side = element({ left: 260, top: 0, width: 8, height: 900 });
  doc.over(side, { clientX: 262, clientY: 300 });
  assert.equal(side.props.get("--qe-pos"), "300px");
  side.fire("pointermove", { clientX: 262, clientY: 310 });
  side.fire("pointermove", { clientX: 262, clientY: 320.4 });
  assert.equal(frames.length, 1);
  flush();
  assert.equal(side.props.get("--qe-pos"), "320px");

  const grip = element({ left: 400, top: 700, width: 600, height: 9 });
  doc.over(grip, { clientX: 450, clientY: 704 });
  assert.equal(grip.props.get("--qe-pos"), "50px");
  stop();
});

test("leaving stops listening, except while the drag holds the pointer; unload cleans up", () => {
  const doc = withStyle(fakeDoc());
  const stop = watchEdgeGlow(doc);
  const side = element({ left: 0, top: 0, width: 8, height: 900 });
  doc.over(side, { clientX: 2, clientY: 10 });
  side.captured = true;
  side.fire("pointerleave");
  assert.ok(side.listeners.has("pointermove"), "kept while dragging");
  side.captured = false;
  side.hovered = false;
  side.fire("lostpointercapture");
  assert.ok(!side.listeners.has("pointermove"), "released outside → stopped");

  doc.over(side, { clientX: 2, clientY: 10 });
  side.fire("pointerleave");
  assert.ok(!side.listeners.has("pointermove"));

  const other = element({ left: 0, top: 0, width: 100, height: 100 }, { edge: false });
  doc.over(other, { clientX: 1, clientY: 1 });
  assert.equal(other.props.size, 0);

  doc.over(side, { clientX: 2, clientY: 10 });
  stop();
  assert.ok(!doc.listeners.has("pointerover"));
  assert.ok(!side.listeners.has("pointermove"));
  assert.ok(!side.props.has("--qe-pos"));
});

test("every resize edge is covered and the line uses the theme colour", () => {
  for (const sel of ["[data-side=sidebar]", "[data-side=rightbar]", "[data-width-handle]", ".qcm-grip", ".qbr-side-handle", ".qbt-rb-handle", ".qbt-step-resize"]) {
    assert.ok(EDGE_SELECTOR.includes(sel), sel);
    assert.ok(EDGE_GLOW_CSS.includes(sel), sel);
  }
  assert.match(EDGE_GLOW_CSS, /color-mix\(in srgb,var\(--qu-primary\) 50%,transparent\)/);
  assert.match(EDGE_GLOW_CSS, /var\(--qe-pos,50%\)/);
  assert.match(EDGE_GLOW_CSS, /\[data-dragging\]::after/);
  assert.match(EDGE_GLOW_CSS, /html\[data-qcm-resizing\] \.qcm-grip::after/);
  // 浏览器侧栏不再自己画那条整高的线，免得和这里打架。
  const browser = readFileSync(join(ROOT, "internal/app/plugins/dsh-qiao-browser/client.js"), "utf8");
  assert.doesNotMatch(browser, /\.qbr-side-handle::after/);
  const bot = readFileSync(join(ROOT, "internal/app/plugins/dsh-qiao-bot/client.js"), "utf8");
  assert.doesNotMatch(bot, /\.qbt-(rb-handle|step-resize)[^{]*::after/);
});

test("dragging the sidebar edge in an open conversation hides it, freezes the column and shows the hint until release", () => {
  const doc = withStyle(fakeDoc());
  const stop = watchEdgeGlow(doc, () => "拖动调整宽度");
  const side = element({ left: 260, top: 0, width: 8, height: 900 });
  doc.over(side, { clientX: 262, clientY: 300 });
  side.fire("pointerdown", { button: 0 });
  assert.ok(doc.attrs.has("data-qiao-width-drag"));
  assert.ok(doc.attrs.has("data-qiao-frame-drag"));
  assert.equal(doc.vars.get("--qiao-frozen-w"), "1440px");
  assert.equal(doc.vars.get("--qiao-width-hint"), '"拖动调整宽度"');
  assert.equal(doc.vars.get("--qiao-hint-sb"), "8px", "hint centre leaves out the scrollbar");
  // 拖动中不再量边的位置
  const reads = side.rectReads;
  for (let i = 0; i < 5; i++) { side.fire("pointermove", { clientX: 262 + i * 10, clientY: 300 + i }); flush(); }
  assert.equal(side.rectReads, reads);
  assert.equal(side.props.get("--qe-pos"), "304px");
  doc.scroller.scrollTop = 0; // WebKit dropped the offset while the content was hidden
  side.fire("pointerup");
  assert.ok(!doc.attrs.has("data-qiao-width-drag"));
  assert.ok(!doc.attrs.has("data-qiao-frame-drag"));
  assert.equal(doc.vars.size, 0);
  assert.equal(doc.scroller.scrollTop, 1200, "scroll position put back");

  side.fire("pointerdown", { button: 0 });
  side.fire("lostpointercapture");
  assert.ok(!doc.attrs.has("data-qiao-width-drag"), "lost capture also ends it");

  side.fire("pointerdown", { button: 2 });
  assert.ok(!doc.attrs.has("data-qiao-width-drag"), "right button does nothing");
  stop();
});

test("the chat width handle hides the conversation but does not freeze the column", () => {
  const doc = withStyle(fakeDoc());
  const stop = watchEdgeGlow(doc, () => "x");
  const handle = element({ left: 300, top: 0, width: 10, height: 800 }, { frame: false });
  doc.over(handle, { clientX: 305, clientY: 300 });
  handle.fire("pointerdown", { button: 0 });
  assert.ok(doc.attrs.has("data-qiao-width-drag"));
  assert.ok(!doc.attrs.has("data-qiao-frame-drag"));
  handle.fire("pointerup");
  stop();
});

test("no hiding on the new-session page or for the composer grip", () => {
  const hero = withStyle(fakeDoc({ active: false }));
  const stopHero = watchEdgeGlow(hero, () => "x");
  const side = element({ left: 260, top: 0, width: 8, height: 900 });
  hero.over(side, { clientX: 262, clientY: 300 });
  side.fire("pointerdown", { button: 0 });
  assert.ok(!hero.attrs.has("data-qiao-width-drag"));
  assert.equal(hero.vars.size, 0);
  stopHero();

  const doc = withStyle(fakeDoc());
  const stop = watchEdgeGlow(doc, () => "x");
  const grip = element({ left: 400, top: 700, width: 600, height: 9 }, { width: false });
  doc.over(grip, { clientX: 450, clientY: 704 });
  grip.fire("pointerdown", { button: 0 });
  assert.ok(!doc.attrs.has("data-qiao-width-drag"));
  stop();
});

test("the active conversation is hidden while dragging (whole on Mac, list on Chromium), keeping its laid-out size", () => {
  assert.ok(EDGE_GLOW_CSS.includes(':is([data-content-phase="active"],[data-content-phase="active"] [data-chat-flow]){contain-intrinsic-block-size:auto 0px}'));
  // Mac（WebKit）整块会话区，其他（Chromium）只消息列表。
  assert.ok(EDGE_GLOW_CSS.includes('html[data-qiao-width-drag] [data-content-phase="active"]{visibility:hidden}'));
  assert.ok(EDGE_GLOW_CSS.includes('html[data-qiao-width-drag][data-platform=darwin] [data-content-phase="active"]{content-visibility:hidden}'));
  assert.ok(EDGE_GLOW_CSS.includes('html[data-qiao-width-drag]:not([data-platform=darwin]) [data-content-phase="active"] [data-chat-flow]{content-visibility:hidden}'));
  const chat = readFileSync(join(ROOT, "internal/app/plugins/dsh-qiao-chat/client.js"), "utf8");
  assert.ok(chat.includes("html[data-qiao-width-drag] ${TO_BOTTOM_SLOT}>button{visibility:hidden}"), "to-bottom hidden while dragging");
  // 冻住：主面板定成窗口宽、靠右；提示画在中间栏伪元素上。
  assert.match(EDGE_GLOW_CSS, /html\[data-qiao-frame-drag\] \[class\*='_centerCol'\]:has\(\[data-content-phase="active"\],\.qbt-page\)>\[class\*='_mainPanel'\]\{align-self:flex-end;[^}]*width:var\(--qiao-frozen-w\)/);
  assert.match(EDGE_GLOW_CSS, /::after\{content:var\(--qiao-width-hint,""\)/);
  assert.ok(!EDGE_GLOW_CSS.includes("hero"));
  assert.ok(!WIDTH_EDGE_SELECTOR.includes("[data-width-handle]") && !WIDTH_EDGE_SELECTOR.includes("qcm-grip"), "message-width handle keeps messages visible");
});

test("dragging the right panel edge freezes the column anchored left; a Bot page counts as an open page", () => {
  const doc = withStyle(fakeDoc());
  const stop = watchEdgeGlow(doc, () => "x");
  const right = element({ left: 788, top: 0, width: 8, height: 900 });
  right.getAttribute = (k) => (k === "data-side" ? "rightbar" : null);
  doc.over(right, { clientX: 790, clientY: 300 });
  right.fire("pointerdown", { button: 0 });
  assert.equal(doc.attrs.get("data-qiao-frame-drag"), "rightbar");
  right.fire("pointerup");
  stop();
  assert.match(EDGE_GLOW_CSS, /html\[data-qiao-frame-drag=rightbar\] [^{]*>\[class\*='_mainPanel'\]\{align-self:flex-start\}/);
  assert.ok(EDGE_GLOW_CSS.includes("html[data-qiao-width-drag] .qbt-page>:not(.qbt-bp){visibility:hidden}"));
  assert.ok(EDGE_GLOW_CSS.includes("html[data-qiao-width-drag] .qbt-page>.qbt-scroll{content-visibility:hidden}"));
  assert.ok(EDGE_GLOW_CSS.includes("[class*='_centerCol']:has([data-content-phase=\"active\"],.qbt-page)"));
});

test("a panel open/close animation freezes the column at its start width, by side, and ends with the animation", () => {
  const observers = [];
  const saved = globalThis.MutationObserver;
  globalThis.MutationObserver = class { constructor(cb) { this.cb = cb; observers.push(this); } observe(t, o) { this.opts = o; } disconnect() { this.off = true; } };
  const doc = withStyle(fakeDoc());
  doc.body = {};
  const fattrs = new Set();
  const main = { getBoundingClientRect: () => ({ width: 1176.4 }) };
  const frame = { hasAttribute: (k) => fattrs.has(k), querySelector: (sel) => (sel.includes("_mainPanel") ? main : null) };
  const stop = watchFrameAnimation(doc);
  const mo = observers.at(-1);
  assert.deepEqual(mo.opts.attributeFilter, ["data-animating", "data-sidebar-collapsed", "data-rightbar-collapsed"]);
  fattrs.add("data-animating");
  mo.cb([{ attributeName: "data-rightbar-collapsed", target: frame }, { attributeName: "data-animating", target: frame }]);
  assert.equal(doc.attrs.get("data-qiao-frame-anim"), "rightbar");
  assert.equal(doc.vars.get("--qiao-anim-w"), "1176px");
  fattrs.delete("data-animating");
  mo.cb([{ attributeName: "data-animating", target: frame }]);
  assert.ok(!doc.attrs.has("data-qiao-frame-anim"));
  assert.ok(!doc.vars.has("--qiao-anim-w"));
  fattrs.add("data-animating");
  mo.cb([{ attributeName: "data-animating", target: frame }]);
  assert.equal(doc.attrs.get("data-qiao-frame-anim"), "sidebar");
  stop();
  assert.ok(mo.off && !doc.attrs.has("data-qiao-frame-anim"));
  assert.match(EDGE_GLOW_CSS, /html\[data-qiao-frame-anim=rightbar\] [^{]*\{align-self:flex-start\}/);
  assert.match(EDGE_GLOW_CSS, /html\[data-qiao-frame-anim\] [^{]*\{align-self:flex-end;[^}]*width:var\(--qiao-anim-w\)/);
  globalThis.MutationObserver = saved;
});

test("the Bot side panel edge hides the chat (not the panel) and centres the hint on the chat", () => {
  const doc = withStyle(fakeDoc());
  const stop = watchEdgeGlow(doc, () => "x");
  const panel = { getBoundingClientRect: () => ({ left: 900 }) };
  const handle = element({ left: 896, top: 0, width: 8, height: 900 }, { frame: false });
  handle.closest = (sel) => (sel === EDGE_SELECTOR ? handle : sel === ".qbt-bp" ? panel : null);
  doc.over(handle, { clientX: 900, clientY: 300 });
  handle.fire("pointerdown", { button: 0 });
  assert.ok(doc.attrs.has("data-qiao-width-drag"));
  assert.ok(!doc.attrs.has("data-qiao-frame-drag"));
  assert.equal(doc.vars.get("--qiao-hint-sb"), "400px", "content right 1300 − panel left 900");
  handle.fire("pointerup");
  stop();
  assert.ok(EDGE_SELECTOR.includes(".qbt-bp-resize>.qu-resize") && WIDTH_EDGE_SELECTOR.includes(".qbt-bp-resize>.qu-resize"));
  assert.ok(EDGE_GLOW_CSS.includes("html[data-qiao-width-drag] .qbt-page>:not(.qbt-bp){visibility:hidden}"));
  assert.ok(EDGE_GLOW_CSS.includes(".qbt-bp-resize>.qu-resize>.qu-resize-bar{display:none}"));
});

test("dragging the Bot side panel: the hint is a body float that follows the panel by ResizeObserver, no per-frame <html> writes", () => {
  const observers = [];
  const savedRO = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { constructor(fn) { this.fn = fn; this.on = true; observers.push(this); } observe() {} disconnect() { this.on = false; } };
  const doc = withStyle(fakeDoc());
  const stop = watchEdgeGlow(doc, () => "x");
  let left = 900;
  const panel = { getBoundingClientRect: () => ({ left }) };
  const handle = element({ left: 896, top: 0, width: 8, height: 900 }, { frame: false });
  handle.closest = (sel) => (sel === EDGE_SELECTOR ? handle : sel === ".qbt-bp" ? panel : null);
  doc.over(handle, { clientX: 900, clientY: 300 });
  handle.fire("pointerdown", { button: 0 });
  assert.ok(doc.attrs.has("data-qiao-hint-float"));
  const float = doc.body.nodes.at(-1);
  assert.equal(float.style.width, "600px", "content left 300 → panel left 900");
  const writes = doc.vars.size;
  left = 1000;
  handle.fire("pointermove", { clientX: 1000, clientY: 300 });
  flush();
  observers[0].fn();
  assert.equal(float.style.width, "700px", "follows the panel");
  assert.equal(doc.vars.size, writes, "no <html> variable written while dragging");
  handle.fire("pointerup");
  assert.ok(!doc.attrs.has("data-qiao-hint-float"));
  assert.ok(!doc.body.nodes.includes(float), "float removed on release");
  assert.equal(observers[0].on, false);
  stop();
  globalThis.ResizeObserver = savedRO;
  assert.ok(EDGE_GLOW_CSS.includes(".qiao-hint-float{position:fixed"));
});

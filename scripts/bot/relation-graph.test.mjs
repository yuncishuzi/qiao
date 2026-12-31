// 通用关系图（knowledge-base 整理设计稿 §9.4）：3d-force-graph 的分包是 scripts/sync-force-graph.mjs 按这个版本生成的、
// 注册成 dsh-qiao-bot 的分包、不碰全局；组件挂在 globalThis[Symbol.for("qiao.graph")] 上给别的插件用。
// Run with the runtime's Node: "$RT/node" --test scripts/bot/relation-graph.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { banner, CHUNK, OWNER, target, wrap } from "../sync-force-graph.mjs";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");

/** 同 bot.test.mjs：用桩 require 跑一遍 client.js 的 factory，拿到导出。 */
function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => {
    if (name === "react") return { createElement: () => null, useRef: () => ({ current: null }), useSyncExternalStore: (_, read) => read() };
    return {};
  };
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  return exported;
}

test("the 3d-force-graph chunk is the pinned version, registered as a dsh-qiao-bot chunk", () => {
  const text = readFileSync(target(), "utf8");
  assert.ok(text.startsWith(banner), "run scripts/sync-force-graph.mjs");
  assert.ok(text.includes(`\tid: ${JSON.stringify(OWNER)},\n\tchunk: ${JSON.stringify(CHUNK)},\n`));
  assert.ok(text.includes("return { ForceGraph3D: module.exports.ForceGraph3D, THREE: module.exports.THREE };"));
  assert.ok(!text.includes("sourceMappingURL"));
  assert.match(text, /内含的依赖及许可证：three（MIT/);
});

test("the wrapper hands the CommonJS bundle a local module, so nothing lands on the page's globals", () => {
  const wrapped = wrap('"use strict";var T={Sprite:function Sprite(){}};module.exports={ForceGraph3D:function ForceGraph3D(){},THREE:T};\n//# sourceMappingURL=x.map\n', "MIT License\nCopyright");
  let spec;
  new Function("window", wrapped)({ __ModuleLoader__: { load: (value) => { spec = value; } } });
  assert.equal(spec.chunk, CHUNK);
  const out = spec.factory(() => { throw new Error("no require"); });
  assert.equal(typeof out.ForceGraph3D, "function");
  assert.equal(typeof out.THREE.Sprite, "function");
  assert.equal(globalThis.ForceGraph3D, undefined);
  assert.equal(globalThis.THREE, undefined);
});

test("the chunk's entry exports the three parts the star look builds with, from the same three the graph uses", () => {
  const entry = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../force-graph/entry.mjs"), "utf8");
  const source = readFileSync(CLIENT, "utf8");
  const body = source.slice(source.indexOf("//#region 关系图"), source.indexOf("globalThis[GRAPH] ="));
  const used = new Set([...body.matchAll(/\bTHREE\.(\w+)/g)].map((m) => m[1]));
  assert.ok(used.size > 5);
  for (const name of used) assert.match(entry, new RegExp(`\\b${name}\\b`), `entry.mjs exports THREE.${name}`);
  const lock = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../force-graph/package-lock.json"), "utf8"));
  assert.deepEqual(Object.keys(lock.packages).filter((key) => key.endsWith("node_modules/three")), ["node_modules/three"], "one three in the bundle");
});

test("RelationGraph is shared on Symbol.for('qiao.graph'); the neighbourhood is the node and the ones linked to it", () => {
  const client = loadClient();
  assert.equal(globalThis[Symbol.for("qiao.graph")]?.RelationGraph, client.__test.RelationGraph);
  const { graphNeighborhood } = client.__test;
  const links = [{ source: "a", target: "h" }, { source: { id: "b" }, target: { id: "h" } }, { source: "c", target: "d", kind: "suspect" }];
  assert.deepEqual([...graphNeighborhood(links, "h")].sort(), ["a", "b", "h"]);
  assert.deepEqual([...graphNeighborhood(links, "c")].sort(), ["c", "d"]);
  assert.equal(graphNeighborhood(links, null).size, 0);
});

test("a memory tidy shows as one line in the chat, at its time, with what it changed", () => {
  const { chatRows, tidyCountsText, DICTS } = loadClient().__test;
  const rows = chatRows([
    { kind: "user", text: "周报写好了吗", time: 1000 },
    { kind: "bot", text: "写好了", time: 3000 },
  ], [], { memory: { at: 2000, op: "tidy", text: "", counts: { merge: 2, remove: 1, edit: 0 } } });
  const at = rows.findIndex((row) => row.type === "memory");
  assert.ok(at > 0, "the tidy line is there, though it has no text");
  assert.equal(rows[at].item.op, "tidy");
  assert.deepEqual(rows[at].item.counts, { merge: 2, remove: 1, edit: 0 });
  assert.ok(rows.findIndex((row) => row.type === "message" && row.item.text === "写好了") > at, "before the reply that came after it");
  const t = (key, vars = {}) => String(DICTS.zh[key] ?? key).replace(/\{(\w+)\}/g, (all, name) => vars[name] ?? all);
  assert.equal(tidyCountsText(t, { merge: 2, remove: 1, edit: 0 }), "合并 2 条 · 去掉过时 1 条");
});

// ── 选中与回到全图（2026-11-25 Mac 上发现：点了一个分类 / 节点之后回不到全部）────────────────────────────

// 不走 React 的替身：元素就是 { type, props }；useState 按调用顺序取预置值，setter 记下设了什么；effect 不跑。
let hookPlan = [];
let hookAt = 0;
const sets = [];
const stubReact = {
  createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.length <= 1 ? children[0] : children } }),
  Component: class { constructor(props) { this.props = props; } },
  Fragment: "Fragment",
  useRef: () => ({ current: null }),
  useSyncExternalStore: (_, read) => read(),
  useState: (init) => {
    const at = hookAt++;
    const value = at < hookPlan.length && hookPlan[at] !== undefined ? hookPlan[at] : typeof init === "function" ? init() : init;
    return [value, (next) => sets.push([at, next])];
  },
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: (make) => make(),
  useCallback: (fn) => fn,
};
// dsh-qiao-ui 的替身：任何组件名都当成一个元素类型（字符串 "ui.Button"、"ui.Icons.ChevronLeft"），渲染树照样能查。
const stubUi = new Proxy({}, { get: (_, key) => (key === "Icons" ? new Proxy({}, { get: (__, icon) => `ui.Icons.${String(icon)}` }) : key === "toast" ? () => {} : `ui.${String(key)}`) });
function loadWith(file) {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory, chunk }) => { if (!chunk) exported = factory((name) => (name === "react" ? stubReact : name === "dsh-qiao-ui" ? stubUi : {})); } } };
  new Function("window", readFileSync(file, "utf8"))(window);
  return exported;
}
function renderWith(component, props, plan = []) {
  hookPlan = plan;
  hookAt = 0;
  sets.length = 0;
  return component(props);
}
function findAll(node, match, out = []) {
  if (Array.isArray(node)) { for (const child of node) findAll(child, match, out); return out; }
  if (!node || typeof node !== "object" || !("type" in node)) return out;
  if (match(node)) out.push(node);
  findAll(node.props?.children, match, out);
  return out;
}
const textOf = (node) => (Array.isArray(node) ? node.map(textOf).join("") : node && typeof node === "object" ? textOf(node.props?.children) : node == null || node === false ? "" : String(node));
const bot = loadWith(CLIENT).__test;
const tz = (key, vars = {}) => String(bot.DICTS.zh[key] ?? key).replace(/\{(\w+)\}/g, (all, name) => vars[name] ?? all);
const LABELS = { zoomIn: "+", zoomOut: "-", fit: "fit", reset: "回到全图", failed: "x", loading: "…" };

test("graphToggle: the same node or row a second time clears the selection", () => {
  const { graphToggle } = bot;
  assert.equal(graphToggle(null, "a"), "a");
  assert.equal(graphToggle("a", "a"), null);
  assert.equal(graphToggle("a", "b"), "b");
});

test("RelationGraph shows 「回到全图」 only while something is selected, and it clears the selection", () => {
  const { RelationGraph } = bot;
  const picked = [];
  const props = { nodes: [{ id: "a", kind: "item" }], links: [], onSelect: (id) => picked.push(id), labels: LABELS };
  // 「回到全图」是 qiao-ui 的按钮（替身里类型是 "ui.Button"）。
  const isReset = (node) => node.type === "ui.Button" && node.props.className === "qgr-reset";
  // useState 的顺序：ready、failed。
  assert.equal(findAll(renderWith(RelationGraph, { ...props, selected: null }, [true, false]), isReset).length, 0);
  assert.equal(findAll(renderWith(RelationGraph, { ...props, selected: undefined }, [true, false]), isReset).length, 0);
  const [reset] = findAll(renderWith(RelationGraph, { ...props, selected: "a" }, [true, false]), isReset);
  assert.equal(textOf(reset), "回到全图");
  assert.equal(reset.props.title, "回到全图");
  reset.props.onClick();
  assert.deepEqual(picked, [null]);
  // 还在加载、没加载出来：不出按钮。
  assert.equal(findAll(renderWith(RelationGraph, { ...props, selected: "a" }, [false, false]), isReset).length, 0);
  assert.equal(findAll(renderWith(RelationGraph, { ...props, selected: "a" }, [true, true]), isReset).length, 0);
  assert.equal(typeof bot.DICTS.en["memory.graphReset"], "string");
});

test("destroyGraph lets go of the WebGL context and the scene three-render-objects puts on window", () => {
  const { destroyGraph } = bot;
  const calls = [];
  const scene = {};
  const graph = { renderer: () => ({ forceContextLoss: () => calls.push("lost") }), scene: () => scene, _destructor: () => calls.push("destructor") };
  globalThis.scene = scene;
  destroyGraph(graph);
  assert.deepEqual(calls, ["destructor", "lost"]);
  assert.equal("scene" in globalThis, false);
  // 别人的 window.scene 不动；拆的时候抛错也要放掉上下文。
  const other = {};
  globalThis.scene = other;
  const broken = { renderer: () => ({ forceContextLoss: () => calls.push("lost2") }), scene: () => ({}), _destructor: () => { throw new Error("boom"); } };
  destroyGraph(broken);
  assert.equal(globalThis.scene, other);
  assert.ok(calls.includes("lost2"));
  delete globalThis.scene;
  destroyGraph(null);
});

test("RelationGraph tears the graph down in a layout effect, while the canvas is still in the document", () => {
  // OrbitControls unbinds its keydown from canvas.getRootNode(); after unmount that is the detached tree, not document.
  const source = readFileSync(CLIENT, "utf8");
  const body = source.slice(source.indexOf("function RelationGraph("), source.indexOf("globalThis[GRAPH] ="));
  assert.match(body, /useLayoutEffect\(\(\) => \(\) => \{\s*const graph = graphRef\.current;\s*graphRef\.current = null;\s*destroyGraph\(graph\);/);
  assert.doesNotMatch(body, /_destructor/, "only destroyGraph takes a graph apart");
  assert.match(body, /\}\)\.catch\(\(error\) => \{/, "a graph that cannot be built (no WebGL) shows the failed state");
});

test("RelationGraph stops turning and drawing when nobody touches it, and only rewrites labels that changed", () => {
  // 2026-12: autoRotate kept WebGL drawing (and the label layer rewritten) for as long as the page was open.
  const source = readFileSync(CLIENT, "utf8");
  const body = source.slice(source.indexOf("function RelationGraph("), source.indexOf("globalThis[GRAPH] ="));
  assert.match(source, /const GRAPH_IDLE_MS = 12e3;/);
  assert.match(body, /const next = !\(visible && focused\) \|\| idle;/, "idle pauses like hidden / blurred");
  assert.match(body, /const POKE_EVENTS = \["pointerdown", "pointermove", "wheel", "keydown"\];/, "a pointer or a key over the graph wakes it");
  assert.match(body, /restyle\(\);\s*\/\/[^\n]*\n\s*if \(changed\) pokeRef\.current\?\.\(\);\s*\}, \[nodes, restyle\]\);/, "changed colours or labels wake it; a plain re-render does not");
  for (const deps of ["\\[structure\\]", "\\[selected, restyle, calm\\]"]) {
    const effect = new RegExp(`restyle\\(\\);\\s*pokeRef\\.current\\?\\.\\(\\);[\\s\\S]*?\\}, ${deps}\\);`);
    assert.match(body, effect, `new data or a new selection wakes it (${deps})`);
  }
  assert.match(body, /if \(html !== lastLabels\) \{\s*lastLabels = html;\s*box\.innerHTML = html;/);
  assert.doesNotMatch(body, /box\.innerHTML = out\.join/);
});

test("Bot memory graph: a picked topic row clears on a second click, and the overview comes back", () => {
  const entries = [
    { scope: "own", topic: "feedback", text: "用中文写提交说明", about: [] },
    { scope: "own", topic: "feedback", text: "周报写短一点", about: [] },
  ];
  const props = { t: tz, entries, layers: ["own", "team"] };
  const overview = renderWith(bot.BotMemoryGraph, props, [null]);
  const graph = findAll(overview, (node) => node.type === bot.RelationGraph)[0];
  assert.equal(graph.props.labels.reset, "回到全图");
  const topRow = findAll(overview, (node) => node.type === "button" && textOf(node).startsWith("反馈"))[0];
  topRow.props.onClick();
  assert.deepEqual(sets, [[0, "t:own:feedback"]]);

  const picked = renderWith(bot.BotMemoryGraph, props, ["t:own:feedback"]);
  const head = findAll(picked, (node) => node.type === "button" && node.props["aria-pressed"] === true);
  assert.equal(head.length, 1, "the picked topic shows as a pressed row");
  assert.match(textOf(head[0]), /^反馈/);
  head[0].props.onClick();
  assert.deepEqual(sets, [[0, null]]);
  // 列表里的一条：点它选中，再点（它已选中）取消。
  const member = findAll(picked, (node) => node.type === "button" && textOf(node) === "周报写短一点")[0];
  member.props.onClick();
  assert.deepEqual(sets.at(-1), [0, "own:feedback:周报写短一点"]);
  const onEntry = renderWith(bot.BotMemoryGraph, props, ["own:feedback:周报写短一点"]);
  assert.ok(findAll(onEntry, (node) => node.type === bot.RelationGraph)[0].props.selected === "own:feedback:周报写短一点");
});

test("Bot memory graph in the big layer: the graph is full width, the overview floats on it and a pick opens a floating card", () => {
  const entries = [
    { scope: "own", topic: "feedback", text: "用中文写提交说明", about: [] },
    { scope: "own", topic: "feedback", text: "周报写短一点", about: [] },
  ];
  const info = (tree) => findAll(tree, (node) => node.props?.className === "qbt-mem-graph-info")[0];
  const section = (tree) => findAll(tree, (node) => node.props?.className === "qbt-mem-graph")[0];
  const layer = { t: tz, entries, layers: ["own"], overlay: true };
  assert.equal(section(renderWith(bot.BotMemoryGraph, layer, [null])).props["data-overlay"], "");
  assert.equal(info(renderWith(bot.BotMemoryGraph, layer, [null])).props["data-mode"], "top");
  assert.equal(info(renderWith(bot.BotMemoryGraph, layer, ["t:own:feedback"])).props["data-mode"], "detail");
  assert.equal(info(renderWith(bot.BotMemoryGraph, layer, ["own:feedback:周报写短一点"])).props["data-mode"], "detail");
  assert.equal(info(renderWith(bot.BotMemoryGraph, layer, ["gone"])).props["data-mode"], "top", "a pick that is no longer there shows the overview");
  assert.equal(section(renderWith(bot.BotMemoryGraph, { ...layer, overlay: false }, [null])).props["data-overlay"], undefined, "the drawer keeps info under the graph");
  const source = readFileSync(CLIENT, "utf8");
  assert.match(source, /h\(BotMemoryGraph, \{ t, entries, layers, refit: true, overlay: true, onForget \}\)/);
  assert.doesNotMatch(source, /\.qbt-graph-layer-body \.qbt-mem-graph-info\{flex:none;width/, "no right-hand column in the big layer");
});

// 用户 12-05：关系图里选中一条记忆，卡片右下角「删除」，同列表两次点击；只读（没给 onForget）不画；选中主题时没有。
test("Bot memory graph: the card of one picked memory deletes it on a second click", async () => {
  const entries = [
    { scope: "own", topic: "feedback", text: "用中文写提交说明", about: [] },
    { scope: "own", topic: "feedback", text: "周报写短一点", about: [] },
  ];
  const key = "own:feedback:周报写短一点";
  const forgot = [];
  const props = { t: tz, entries, layers: ["own"], overlay: true, onForget: async (entry) => { forgot.push(entry.text); } };
  const del = (tree) => findAll(tree, (node) => node.props?.className === "qbt-mem-delete");
  assert.equal(del(renderWith(bot.BotMemoryGraph, { ...props, onForget: null }, [key])).length, 0, "read-only: no delete");
  assert.equal(del(renderWith(bot.BotMemoryGraph, props, ["t:own:feedback"])).length, 0, "a picked topic has no delete");
  const first = del(renderWith(bot.BotMemoryGraph, props, [key]))[0];
  assert.equal(textOf(first), "删除");
  first.props.onClick();
  assert.deepEqual(sets, [[1, key]], "the first click only asks to confirm");
  assert.equal(forgot.length, 0);
  const second = del(renderWith(bot.BotMemoryGraph, props, [key, key]))[0];
  assert.equal(textOf(second), tz("memory.confirmDelete"));
  assert.equal(second.props["data-confirm"], "");
  second.props.onClick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(forgot, ["周报写短一点"]);
  assert.ok(sets.some(([at, value]) => at === 4 && value === key), "the delete remembers which card it ran on");
  assert.ok(sets.some(([at, value]) => at === 0 && value === null), "the card closes after the delete");
  // 删除失败：报错只在删的那一条的卡片上（hook 顺序：selected, confirming, busy, error, failedOn）。
  const err = (tree) => findAll(tree, (node) => node.props?.key === "e" && "error" in node.props);
  assert.equal(err(renderWith(bot.BotMemoryGraph, props, [key, null, false, new Error("x"), key]))[0].props.error.message, "x");
  assert.equal(err(renderWith(bot.BotMemoryGraph, props, ["own:feedback:用中文写提交说明", null, false, new Error("x"), key])).length, 0, "another pick does not carry the old error");
});

test("graph colours: var(--x) and var(--x, fallback) read the token, else the fallback (nested too)", () => {
  const { graphResolve } = bot;
  const tokens = { "--qu-primary": "#b85a3a", "--qu-empty": "" };
  const saved = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ getPropertyValue: (name) => tokens[name] ?? "" });
  try {
    assert.equal(graphResolve({}, "var(--qu-primary)"), "#b85a3a");
    assert.equal(graphResolve({}, "var(--qu-primary, #000)"), "#b85a3a", "the token wins over the fallback");
    assert.equal(graphResolve({}, "var(--qu-missing, #6C7BE0)"), "#6C7BE0");
    assert.equal(graphResolve({}, "var(--qu-missing, var(--qu-primary))"), "#b85a3a");
    assert.equal(graphResolve({}, "var(--qu-empty)"), null, "no token, no fallback");
    assert.equal(graphResolve({}, "teal"), "teal");
  } finally {
    globalThis.getComputedStyle = saved;
  }
});

test("graph background: the canvas clear colour is an rgba that the chunk's colour parser takes (not \"transparent\")", () => {
  // three-render-objects 用 polished 的 parseToRgb 拆 backgroundColor；"transparent" 它不认，抛错后 scene.visible 一直是 false，
  // 球和线都不画，只剩标签层（2026-12，迁 qiao-ui 时 "rgba(0,0,0,0)" 被换成了 "transparent"）。
  const { GRAPH_CLEAR } = bot;
  assert.match(GRAPH_CLEAR, /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0\s*\)$/);
  const source = readFileSync(CLIENT, "utf8");
  const body = source.slice(source.indexOf("function RelationGraph("), source.indexOf("globalThis[GRAPH] ="));
  const calls = [...body.matchAll(/\.backgroundColor\(([^)]*)\)/g)].map((m) => m[1]);
  assert.deepEqual(calls, ["GRAPH_CLEAR"]);
  // 分包里 polished 的颜色名表（短写的 "0ff" 是它）确实没有 transparent。
  const chunk = readFileSync(join(dirname(CLIENT), "client.forcegraph.js"), "utf8");
  const names = /aliceblue:"f0f8ff",antiquewhite:"faebd7",aqua:"0ff"[^}]*\}/.exec(chunk);
  assert.ok(names, "polished's colour-name table is in the chunk");
  assert.doesNotMatch(names[0], /transparent/);
});

test("graph colours: graphTint turns what the canvas normalises to into #rrggbbaa, alpha never 0 or NaN", () => {
  const { graphTint } = bot;
  const tokens = { "--qu-subtle": "#71706e", "--qu-glass": "rgba(255, 255, 255, 0.5)" };
  // canvas 的 fillStyle：不透明的规整成 "#rrggbb"，带透明度的成 "rgba(r, g, b, a)"；认不出的保持上一个值。
  const normalise = (value) => {
    const hex = /^#([0-9a-f]{6})$/i.exec(value);
    if (hex) return `#${hex[1].toLowerCase()}`;
    if (/^rgba\(/.test(value)) return value;
    if (value === "gray") return "#808080";
    return null;
  };
  let fill = "#000000";
  const ctx = { get fillStyle() { return fill; }, set fillStyle(value) { fill = normalise(value) ?? fill; } };
  const saved = { gcs: globalThis.getComputedStyle, document: globalThis.document };
  globalThis.getComputedStyle = () => ({ getPropertyValue: (name) => tokens[name] ?? "" });
  globalThis.document = { createElement: () => ({ getContext: () => ctx }) };
  try {
    assert.equal(graphTint({}, "var(--qu-subtle)", .5), "#71706e80");
    assert.equal(graphTint({}, "var(--qu-glass)", 1), "#ffffff80");
    assert.equal(graphTint({}, "var(--qu-missing)", 1), "#808080ff", "unknown token → gray, still visible");
    assert.equal(graphTint({}, "nonsense()", .95), "#808080f2", "unparseable colour → gray");
    for (const out of [graphTint({}, "var(--qu-subtle)", .1), graphTint({}, "#1c1c1f", .95)]) assert.match(out, /^#[0-9a-f]{6}(?!00)[0-9a-f]{2}$/);
  } finally {
    globalThis.getComputedStyle = saved.gcs;
    if (saved.document === undefined) delete globalThis.document;
    else globalThis.document = saved.document;
  }
});

test("star look: hubs are warm white, items are the caller's colour lifted toward white, waiting items get a red halo", () => {
  const { graphStarColors, graphMix } = bot;
  assert.equal(graphMix("#000000", "#ffffff", .5), "#808080");
  assert.equal(graphMix("#96502c", "#96502c", .3), "#96502c");
  const saved = { gcs: globalThis.getComputedStyle, document: globalThis.document };
  let fill = "#000000";
  const ctx = { get fillStyle() { return fill; }, set fillStyle(value) { if (/^#[0-9a-f]{6}$/i.test(value)) fill = value.toLowerCase(); else if (value === "gray") fill = "#808080"; } };
  globalThis.getComputedStyle = () => ({ getPropertyValue: (name) => (name === "--qu-accent-blue" ? "#4f7be8" : "") });
  globalThis.document = { createElement: () => ({ getContext: () => ctx }) };
  try {
    const hub = graphStarColors({}, { kind: "hub", color: "var(--qu-subtle)" });
    assert.deepEqual(hub, { core: "#fff4dc", halo: "#ffd9a0" });
    const item = graphStarColors({}, { kind: "item", color: "var(--qu-accent-blue)" });
    assert.equal(item.core, graphMix("#4f7be8", "#ffffff", .45));
    assert.equal(item.halo, graphMix("#4f7be8", "#ffffff", .15));
    assert.equal(graphStarColors({}, { kind: "item", color: "#4f7be8", warn: true }).halo, "#ff8a80");
  } finally {
    globalThis.getComputedStyle = saved.gcs;
    if (saved.document === undefined) delete globalThis.document;
    else globalThis.document = saved.document;
  }
});

test("star look: a frame eases dimming and twinkles the halo; reduced motion jumps straight there and does not twinkle", () => {
  const { graphStarFrame } = bot;
  const part = () => ({ material: { opacity: 1 }, scale: { x: 0, setScalar(v) { this.x = v; } } });
  const make = (dim) => ({ __qgrDim: dim, __threeObj: { userData: { qgrStar: { core: part(), halo: part(), spikes: part(), haloAlpha: .5, haloScale: 10, spikesScale: 20, dim: 1, phase: 0, speed: 2 } } } });
  const calm = make(.15);
  graphStarFrame([calm, { id: "plain" }], 1.3, true);
  const c = calm.__threeObj.userData.qgrStar;
  assert.equal(c.core.material.opacity, .15);
  assert.equal(c.halo.material.opacity, .5 * .15);
  assert.equal(c.halo.scale.x, 10);
  const moving = make(.15);
  const m = moving.__threeObj.userData.qgrStar;
  graphStarFrame([moving], 0, false);
  assert.ok(m.dim < 1 && m.dim > .15, "eases toward the target");
  const seen = new Set();
  for (let t = 0; t < 4; t += .25) {
    moving.__qgrDim = 1;
    m.dim = 1;
    graphStarFrame([moving], t, false);
    assert.ok(m.halo.material.opacity <= .5 + 1e-9 && m.halo.material.opacity >= .5 * .44 - 1e-9);
    seen.add(m.halo.material.opacity.toFixed(3));
  }
  assert.ok(seen.size > 3, "the halo twinkles over time");
});

test("star look: the dust is a fixed far shell of points that never catches clicks", () => {
  const { graphStarDust } = bot;
  class BufferAttribute { constructor(array, size) { this.array = array; this.itemSize = size; } }
  class BufferGeometry { constructor() { this.attributes = {}; } setAttribute(name, value) { this.attributes[name] = value; } }
  class PointsMaterial { constructor(options) { Object.assign(this, options); } }
  class Points { constructor(geometry, material) { this.geometry = geometry; this.material = material; } }
  const THREE = { BufferAttribute, BufferGeometry, PointsMaterial, Points };
  const a = graphStarDust(THREE, 50), b = graphStarDust(THREE, 50);
  assert.deepEqual([...a.geometry.attributes.position.array], [...b.geometry.attributes.position.array], "same sky every time");
  const p = a.geometry.attributes.position.array;
  for (let i = 0; i < 50; i += 1) {
    const d = Math.hypot(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
    assert.ok(d >= 499 && d <= 1201, `point ${i} at ${d}`);
  }
  assert.equal(a.material.sizeAttenuation, false);
  assert.equal(typeof a.raycast, "function");
  assert.equal(a.raycast(), undefined);
});

test("RelationGraph draws the star look unless a caller asks for the old balls", () => {
  const source = readFileSync(CLIENT, "utf8");
  assert.match(source, /function RelationGraph\(\{[^)]*look = "star" \}\)/);
  assert.match(source, /"data-look": look/);
});

test("the graph stylesheet is replaced when an older copy is already on the page (hot reload / update without a refresh)", () => {
  const { ensureGraphCss, GRAPH_CSS } = bot;
  const head = [];
  const old = { id: "qiao-graph-css", textContent: ".qgr{}" };
  const saved = globalThis.document;
  globalThis.document = { getElementById: (id) => head.find((el) => el.id === id) ?? null, createElement: () => ({}), head: { appendChild: (el) => head.push(el) } };
  try {
    ensureGraphCss();
    assert.equal(head.length, 1);
    assert.equal(head[0].textContent, GRAPH_CSS);
    head[0] = old;
    ensureGraphCss();
    assert.equal(head.length, 1);
    assert.equal(old.textContent, GRAPH_CSS);
    assert.match(GRAPH_CSS, /\.qgr\[data-look=star\]\{background:/);
  } finally {
    if (saved === undefined) delete globalThis.document;
    else globalThis.document = saved;
  }
});


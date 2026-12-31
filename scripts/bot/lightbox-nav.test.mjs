// Previous / next in the Bot page's picture viewer (dsh-qiao-bot client.js, 2026-11-30): only within
// one message (its attachments, the delivered pictures, the pictures in a reply's text), in thumbnail
// order, one per address, stopping at both ends. Two round buttons and a 「2 / 5」 count; a single
// picture looks as before. Switching is off while the picture is being edited.
// Run with the runtime's Node: "$RT/node" --test scripts/bot/lightbox-nav.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");

/** The client with a tiny React stand-in (same as image-edit.test.mjs): createElement builds a plain tree, hooks are stubs. */
const hooks = { states: [] };
function loadClient() {
  let exported;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    Fragment: "fragment",
    // `hooks.states` feeds useState in call order (missing ones use the initial value).
    useState: (initial) => [hooks.states.length > 0 ? hooks.states.shift() : typeof initial === "function" ? initial() : initial, () => {}],
    useRef: (value = null) => ({ current: value }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: (make) => make(),
    useCallback: (fn) => fn,
    useSyncExternalStore: (_, read) => read(),
  };
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? react : {})); } } };
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  return exported;
}

const client = loadClient();
const { DICTS, galleryImages, swipeStep, pictureName, Lightbox, useImageMenu } = client.__test;
const fill = (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ""));
const zh = (key, values) => fill(DICTS.zh[key] ?? key, values);

function nodes(tree) {
  const out = [];
  const walk = (node) => {
    if (node === null || node === undefined || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    out.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return out;
}
const textOf = (node) => (node.children ?? []).map((child) => (typeof child === "string" ? child : child && typeof child === "object" ? textOf(child) : "")).join("");

/** Lightbox → its view element → the rendered tree (the stand-in has no portal, so the box itself). */
function render(props) {
  const element = Lightbox({ t: zh, onClose: () => {}, ...props });
  return { element, box: element.type(element.props) };
}

test("a message's pictures: thumbnail order, not-yet-loaded ones skipped, one per address", () => {
  const a = { url: "blob:a", name: "a.png" };
  const b = { url: "blob:b", name: "b.png" };
  assert.deepEqual(galleryImages([a, null, undefined, { url: "" }, { name: "no url" }, b, { url: "blob:a", name: "again" }]), [a, b]);
  assert.deepEqual(galleryImages(undefined), []);
});

test("a swipe turns the page only when it is long enough and mostly sideways", () => {
  assert.equal(swipeStep(-80, 10), 1);
  assert.equal(swipeStep(80, -10), -1);
  assert.equal(swipeStep(-30, 0), 0);
  assert.equal(swipeStep(-80, 70), 0);
  assert.equal(swipeStep(0, 200), 0);
});

test("a reply's web pictures are named after their file; data: pictures have no name", () => {
  assert.equal(pictureName("https://example.com/x/%E5%9B%BE.png?w=2#f"), "图.png");
  assert.equal(pictureName("data:image/png;base64,AAAA"), "");
  assert.equal(pictureName("https://example.com/%E0%A4%A"), "");
});

const three = [{ url: "blob:1", name: "1.png" }, { url: "blob:2", name: "2.png" }, { url: "blob:3", name: "3.png" }];

test("one picture (or no list): no arrows, no count — as before", () => {
  for (const props of [{ open: three[0] }, { open: three[0], images: [three[0]], onPick: () => {} }, { open: three[0], images: three }]) {
    const { element, box } = render(props);
    assert.equal(element.props.nav, null);
    assert.equal(nodes(box).filter((node) => node.props?.className === "qbt-lightbox-nav" || node.props?.className === "qbt-lightbox-count").length, 0);
  }
});

test("several: a count and the arrows that lead somewhere; each switch remounts the view on the new picture", () => {
  const picked = [];
  const middle = render({ open: three[1], images: three, onPick: (image) => picked.push(image.url) });
  assert.equal(middle.element.key ?? middle.element.props.key, "blob:2");
  const arrows = nodes(middle.box).filter((node) => node.props?.className === "qbt-lightbox-nav");
  // 箭头是 qiao-ui 的 IconButton（on-media）：名字在 label 上，组件转成 aria-label 和提示。
  assert.deepEqual(arrows.map((node) => [node.props["data-side"], node.props.label]), [["prev", "上一张"], ["next", "下一张"]]);
  assert.equal(textOf(nodes(middle.box).find((node) => node.props?.className === "qbt-lightbox-count")), "2 / 3");
  const stop = { stopPropagation() {} };
  arrows[0].props.onClick(stop);
  arrows[1].props.onClick(stop);
  assert.deepEqual(picked, ["blob:1", "blob:3"]);

  // At the ends only one arrow; no wrapping.
  const first = render({ open: three[0], images: three, onPick: (image) => picked.push(image.url) });
  assert.deepEqual(nodes(first.box).filter((node) => node.props?.className === "qbt-lightbox-nav").map((node) => node.props["data-side"]), ["next"]);
  const last = render({ open: three[2], images: three, onPick: () => {} });
  assert.deepEqual(nodes(last.box).filter((node) => node.props?.className === "qbt-lightbox-nav").map((node) => node.props["data-side"]), ["prev"]);
  assert.equal(textOf(nodes(last.box).find((node) => node.props?.className === "qbt-lightbox-count")), "3 / 3");
});

test("← / → switch on the box; at an end nothing happens; other keys still go to zoom", () => {
  const picked = [];
  const { box } = render({ open: three[0], images: three, onPick: (image) => picked.push(image.url) });
  const key = (name) => {
    let prevented = false;
    box.props.onKeyDown({ key: name, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  assert.equal(key("ArrowLeft"), true);
  assert.equal(key("ArrowRight"), true);
  assert.deepEqual(picked, ["blob:2"]);
  assert.equal(key("a"), false);
});

const arrowsOf = (box) => nodes(box).filter((node) => node.props?.className === "qbt-lightbox-nav");
/** The view with its first three states: the save note, the applied edit's address, the address that was kept. */
function renderEdited(edited, kept, picked) {
  hooks.states = [null, edited, kept];
  try {
    return render({ open: three[1], images: three, onPick: (image) => picked.push(image.url) }).box;
  } finally {
    hooks.states = [];
  }
}
const tryAll = (box) => {
  arrowsOf(box).forEach((node) => node.props.onClick({ stopPropagation() {} }));
  box.props.onKeyDown({ key: "ArrowLeft", preventDefault() {} });
  box.props.onKeyDown({ key: "ArrowRight", preventDefault() {} });
};

test("after a markup is applied (an edited picture only this viewer holds) the arrows are grey and keys do nothing", () => {
  const picked = [];
  const box = renderEdited("blob:edited", null, picked);
  assert.deepEqual(arrowsOf(box).map((node) => node.props["aria-disabled"]), [true, true]);
  tryAll(box);
  assert.deepEqual(picked, []);
});

test("once the edited picture is kept (saved, shared, downloaded, copied, quoted) the arrows work again; a newer edit locks again", () => {
  const picked = [];
  const kept = renderEdited("blob:edited", "blob:edited", picked);
  assert.deepEqual(arrowsOf(kept).map((node) => node.props["aria-disabled"]), [undefined, undefined]);
  kept.props.onKeyDown({ key: "ArrowRight", preventDefault() {} });
  assert.deepEqual(picked, ["blob:3"]);
  const again = renderEdited("blob:edited-2", "blob:edited", picked);
  assert.deepEqual(arrowsOf(again).map((node) => node.props["aria-disabled"]), [true, true]);
  tryAll(again);
  assert.deepEqual(picked, ["blob:3"]);
});

/** useImageMenu with its menu open on an edited picture; returns the menu's onSelect and what was reported kept. */
function openMenu() {
  const kept = [];
  hooks.states = [{ x: 1, y: 1, open: { url: "blob:edited", name: "a-edited.png" } }, null];
  const menu = useImageMenu(zh, null, undefined, (url) => kept.push(url));
  hooks.states = [];
  const select = nodes(menu.overlay).find((node) => typeof node.props?.onSelect === "function").props.onSelect;
  return { select, kept };
}

test("the picture menu reports the picture kept after a download or a copy that worked, not after a failed copy", async () => {
  const saved = { document: globalThis.document, fetch: globalThis.fetch, ClipboardItem: globalThis.ClipboardItem, navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator") };
  let clipboardFails = false;
  globalThis.document = { createElement: () => ({ click() {}, remove() {} }), body: { appendChild() {} } };
  globalThis.fetch = async () => ({ ok: true, blob: async () => ({ type: "image/png" }) });
  globalThis.ClipboardItem = class { constructor(items) { this.items = items; } };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { write: async (items) => { await Promise.all(items.flatMap((item) => Object.values(item.items))); if (clipboardFails) throw new Error("denied"); } } } });
  try {
    const download = openMenu();
    download.select("download");
    assert.deepEqual(download.kept, ["blob:edited"]);

    const copied = openMenu();
    copied.select("copy");
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(copied.kept, ["blob:edited"]);

    clipboardFails = true;
    const failed = openMenu();
    failed.select("copy");
    for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(failed.kept, []);
  } finally {
    globalThis.document = saved.document;
    globalThis.fetch = saved.fetch;
    globalThis.ClipboardItem = saved.ClipboardItem;
    if (saved.navigator) Object.defineProperty(globalThis, "navigator", saved.navigator);
  }
});

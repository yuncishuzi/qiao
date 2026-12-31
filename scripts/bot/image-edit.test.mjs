// The picture editor's AI actions in the Bot page (dsh-qiao-bot client.js, 2026-11-27): 移除背景 and
// 调整大小 go to the host as a structured request (api/bot image-edit), not as a prompt in a chat
// message. The chat shows the user's action as a pending bubble marked `edit` until the host's record
// arrives; the toolbar groups markup and AI tools and the resize menu offers five ratios.
// Run with the runtime's Node: "$RT/node" --test scripts/bot/image-edit.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-bot/client.js");

/**
 * The client with a tiny React stand-in: createElement builds a plain tree, hooks are stubs.
 * `states` feeds useState in call order (missing ones use the initial value).
 */
function loadClient(file = CLIENT) {
  let exported;
  const hooks = { states: [] };
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    Fragment: "fragment",
    useState: (initial) => [hooks.states.length > 0 ? hooks.states.shift() : typeof initial === "function" ? initial() : initial, () => {}],
    useRef: (value = null) => ({ current: value }),
    useEffect: () => {},
    useMemo: (make) => make(),
    useCallback: (fn) => fn,
    useSyncExternalStore: (_, read) => read(),
  };
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? react : {})); } } };
  new Function("window", readFileSync(file, "utf8"))(window);
  return { client: exported, hooks };
}

const { client, hooks } = loadClient();
const { createChat, createRoomChat, createSource, BotError } = client;
const { indexRoster, DICTS, EDIT_ASPECTS, imageEditHostText, imageEditLabel, imageEditErrorText, chatImageEdit, imageEditingOf, ResizeMenu, AspectIcon, useImageEditor, chatRows, editEntry, editRetry, dropEdited, editRetryable, MessageAttachments } = client.__test;

const fill = (text, values = {}) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key] ?? ""));
const tOf = (lang) => (key, values) => fill(DICTS[lang][key] ?? key, values);
const zh = tOf("zh");
const en = tOf("en");
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** Every node of a tree, depth first. */
function nodes(tree) {
  const out = [];
  const walk = (node) => {
    if (node === null || node === undefined || typeof node !== "object") return;
    out.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return out;
}
const textOf = (node) => (node.children ?? []).map((child) => (typeof child === "string" ? child : child && typeof child === "object" ? textOf(child) : "")).join("");

test("the resize menu offers the five ratios, in order, in both languages", () => {
  assert.deepEqual(EDIT_ASPECTS.map((aspect) => aspect.ratio), ["1:1", "3:4", "9:16", "4:3", "16:9"]);
  assert.deepEqual(EDIT_ASPECTS.map((aspect) => zh(`imageEditor.aspect.${aspect.key}`)), ["正方形", "竖向", "故事版式", "横向", "宽屏"]);
  assert.deepEqual(EDIT_ASPECTS.map((aspect) => en(`imageEditor.aspect.${aspect.key}`)), ["Square", "Portrait", "Story", "Landscape", "Widescreen"]);
  // The outline icon has the ratio's shape.
  const box = (ratio) => nodes(AspectIcon({ ratio })).find((node) => node.type === "rect").props;
  assert.deepEqual([box("1:1").width, box("1:1").height], [14, 14]);
  assert.ok(box("16:9").width > box("16:9").height);
  assert.ok(box("9:16").width < box("9:16").height);
  assert.equal(Math.round(box("3:4").width / box("3:4").height * 100), 75);
});

test("the resize menu: a button that says it opens a menu; open, one menuitem per ratio with icon, label and ratio", () => {
  const picked = [];
  hooks.states = [false];
  const closed = ResizeMenu({ t: zh, disabled: false, onPick: (ratio) => picked.push(ratio) });
  const button = nodes(closed).find((node) => node.type === "button");
  assert.equal(button.props["aria-haspopup"], "menu");
  assert.equal(button.props["aria-expanded"], false);
  assert.equal(textOf(button), "调整大小");
  assert.ok(button.children.some((node) => node.props?.name === "resize"), "the button has the resize icon");
  assert.equal(button.props["aria-pressed"], false);
  assert.equal(nodes(closed).some((node) => node.props?.role === "menu"), false);
  hooks.states = [true];
  const open = ResizeMenu({ t: en, disabled: false, onPick: (ratio) => picked.push(ratio) });
  const menu = nodes(open).find((node) => node.props?.role === "menu");
  assert.ok(menu, "the menu shows when open");
  const items = nodes(menu).filter((node) => node.props?.role === "menuitem");
  assert.deepEqual(items.map(textOf), ["Square1:1", "Portrait3:4", "Story9:16", "Landscape4:3", "Widescreen16:9"]);
  assert.ok(items.every((item) => nodes(item).some((node) => node.type === AspectIcon)));
  items[4].props.onClick();
  assert.deepEqual(picked, ["16:9"]);
  assert.equal(typeof menu.props.onKeyDown, "function", "arrow keys move between the items");
  hooks.states = [];
});

function editorTree(options) {
  hooks.states = [];
  const editor = useImageEditor({ t: zh, open: { url: "blob:x", name: "a.png", path: "/w/生成的图片/a.png" }, onChange() {}, onReset: null, onClose() {}, menu: { show() {} }, ...options });
  return editor.toolbar;
}

test("the toolbar groups markup apart from the AI actions; the AI actions come only with the host's edit path", () => {
  const groups = (tree) => nodes(tree).filter((node) => node.props?.role === "group").map((node) => node.props["aria-label"]);
  const withEdit = editorTree({ imageEdit: async () => ({ ok: true }) });
  assert.deepEqual(groups(withEdit), ["标注工具", "AI 编辑"]);
  const ai = nodes(withEdit).find((node) => node.props?.["aria-label"] === "AI 编辑");
  assert.equal(textOf(nodes(ai).find((node) => node.type === "button")), "移除背景");
  assert.ok(nodes(ai).some((node) => node.type === ResizeMenu), "调整大小 is the ratio menu");
  // No pixel-scale input any more; on the desktop 添加评论 is still there.
  assert.equal(nodes(withEdit).some((node) => node.type === "input" && node.props.type === "number"), false);
  assert.ok(nodes(withEdit).some((node) => node.type === "button" && textOf(node) === "添加评论"));
  assert.equal(withEdit.props["data-phone"], undefined, "the desktop toolbar is the one-line pill");
  // Without a host edit (a picture shown somewhere nothing can edit it): no AI group at all.
  assert.deepEqual(groups(editorTree({})), ["标注工具"]);
  assert.equal(nodes(editorTree({})).some((node) => node.type === ResizeMenu), false);
});

/** A second copy of the client loaded as the phone app (PHONE is read from globalThis.__QIAO_PHONE__ at load time). */
function loadPhoneClient() {
  const had = Object.hasOwn(globalThis, "__QIAO_PHONE__");
  const saved = globalThis.__QIAO_PHONE__;
  globalThis.__QIAO_PHONE__ = true;
  try {
    return loadClient(CLIENT);
  } finally {
    if (had) globalThis.__QIAO_PHONE__ = saved;
    else delete globalThis.__QIAO_PHONE__;
  }
}

/** The phone editor with useState fed in call order: editing, tool, ink, texts, history, typing, aiOpen, error, busy, working, spent. */
function phoneEditor(states = [], options = {}) {
  const phone = loadPhoneClient();
  phone.hooks.states = states;
  const editor = phone.client.__test.usePhoneImageEditor({ t: zh, open: { url: "blob:x", name: "a.png" }, onChange() {}, onReset: null, onClose() {}, menu: { show() {} }, ...options });
  phone.hooks.states = [];
  return { editor, phone };
}
const EMPTY = { past: [], future: [] };
const labelsOf = (tree) => nodes(tree).filter((node) => node.type === "button").map((node) => node.props["aria-label"] ?? textOf(node));

test("phone: no toolbar until 编辑 (top-left button) is tapped", () => {
  const { editor } = phoneEditor([], { imageEdit: async () => ({ ok: true }) });
  assert.equal(editor.editing, false);
  assert.equal(editor.toolbar, null);
  assert.equal(editor.surface, null);
  assert.equal(editor.top, null);
  assert.equal(editor.start.type, "button");
  assert.equal(editor.start.props.className, "qbt-lightbox-edit");
  assert.equal(editor.start.props["aria-label"], "编辑");
  const css = readFileSync(CLIENT, "utf8");
  assert.match(css, /\.qbt-lightbox-edit\{position:absolute;top:max\(14px,env\(safe-area-inset-top\)\);left:14px/);
  // Save / share are two small round icons left of the close button, not big pills at the bottom.
  assert.match(css, /\.qbt-lightbox-actions\{position:absolute;top:max\(14px,env\(safe-area-inset-top\)\);right:60px/);
  assert.match(css, /\.qbt-lightbox-actions button\{display:grid;place-items:center;width:36px;height:36px/);
  // While an AI edit is running there is no way back into editing.
  assert.equal(phoneEditor([false, null, "#FA5151", [], EMPTY, null, false, null, false, true]).editor.start, null);
});

test("phone editing: 取消 + undo/redo on top; 标注 / 文字 / 调整大小 (no stickers, no crop); AI 处理 left, 完成 right", () => {
  const { editor } = phoneEditor([true], { imageEdit: async () => ({ ok: true }) });
  assert.deepEqual(labelsOf(editor.top), ["取消", "撤销", "重做"]);
  assert.ok(nodes(editor.top).filter((node) => node.type === "button").slice(1).every((node) => node.props.disabled), "nothing to undo yet");
  const tools = nodes(editor.toolbar).find((node) => node.props?.className === "qbt-image-tools");
  assert.deepEqual(labelsOf(tools), ["标注", "文字", "调整大小"]);
  const foot = nodes(editor.toolbar).find((node) => node.props?.className === "qbt-image-foot");
  assert.deepEqual(labelsOf(foot), ["AI 处理", "完成"]);
  assert.equal(nodes(editor.toolbar).some((node) => node.props?.className === "qbt-image-inks"), false, "the colour row waits for 标注");
  assert.equal(editor.sheet, null);
  // No host edit, no chat to send to, nothing to reset: no AI button, no 调整大小, no 恢复原图.
  const plain = phoneEditor([true]).editor;
  assert.deepEqual(labelsOf(nodes(plain.toolbar).find((node) => node.props?.className === "qbt-image-foot")), ["完成"]);
  assert.deepEqual(labelsOf(nodes(plain.toolbar).find((node) => node.props?.className === "qbt-image-tools")), ["标注", "文字"]);
  // An edited picture: 恢复原图 joins the tool row.
  assert.deepEqual(labelsOf(nodes(phoneEditor([true], { onReset() {} }).editor.toolbar).find((node) => node.props?.className === "qbt-image-tools")), ["标注", "文字", "恢复原图"]);
});

test("phone 标注: an extra row with 擦除 and seven colours; the chosen one is pressed", () => {
  const { editor, phone } = phoneEditor([true, "pen", "#FA5151"]);
  const inks = nodes(editor.toolbar).find((node) => node.props?.className === "qbt-image-inks");
  assert.ok(inks);
  const buttons = nodes(inks).filter((node) => node.type === "button");
  assert.equal(buttons[0].props["aria-label"], "擦除标注");
  assert.equal(buttons[0].props["aria-pressed"], false);
  const swatches = buttons.slice(1);
  assert.deepEqual(swatches.map((node) => node.props.style.background), phone.client.__test.PHONE_INKS);
  assert.equal(swatches.length, 7);
  assert.deepEqual(swatches.map((node) => node.props["aria-pressed"]), [false, false, true, false, false, false, false]);
  const draw = nodes(editor.toolbar).find((node) => node.props?.["aria-label"] === "标注");
  assert.equal(draw.props["aria-pressed"], true);
  // Erasing: the eraser is pressed, no colour is.
  const erasing = nodes(phoneEditor([true, "erase", "#FA5151"]).editor.toolbar).find((node) => node.props?.className === "qbt-image-inks");
  const erasingButtons = nodes(erasing).filter((node) => node.type === "button");
  assert.equal(erasingButtons[0].props["aria-pressed"], true);
  assert.ok(erasingButtons.slice(1).every((node) => node.props["aria-pressed"] === false));
});

test("phone 文字: type first on a layer (colour + background), then the text sits on the picture and can be dragged", () => {
  const draft = { id: null, text: "评论文本\n第二行", color: "#FFFFFF", bg: false };
  const { editor } = phoneEditor([true, null, "#FA5151", [], EMPTY, draft]);
  assert.ok(editor.sheet);
  assert.deepEqual(labelsOf(nodes(editor.sheet).find((node) => node.props?.className === "qbt-image-top")), ["取消", "完成"]);
  const area = nodes(editor.sheet).find((node) => node.type === "textarea");
  assert.equal(area.props.autoFocus, true);
  assert.equal(area.props.value, draft.text);
  assert.equal(area.props.rows, 2);
  const row = nodes(editor.sheet).find((node) => node.props?.className === "qbt-image-inks");
  const rowButtons = nodes(row).filter((node) => node.type === "button");
  assert.equal(rowButtons[0].props["aria-label"], "文字底色");
  assert.equal(rowButtons.length, 8);
  assert.equal(rowButtons[1].props["aria-pressed"], true, "white is the default text colour");
  // A placed text: positioned by its centre as a fraction of the picture, draggable, background → dark text on light.
  const texts = [{ id: 1, text: "放这里", color: "#FFC300", bg: true, x: .25, y: .8 }];
  const placed = phoneEditor([true, null, "#FA5151", texts, { past: [{ kind: "texts", texts: [] }], future: [] }]).editor;
  const label = nodes(placed.surface).find((node) => node.props?.className === "qbt-image-text");
  assert.equal(textOf(label), "放这里");
  assert.deepEqual([label.props.style.left, label.props.style.top], ["25%", "80%"]);
  assert.equal(label.props["data-bg"], "");
  assert.deepEqual([label.props.style.background, label.props.style.color], ["#FFC300", "#000000"]);
  for (const handler of ["onPointerDown", "onPointerMove", "onPointerUp", "onPointerCancel"]) assert.equal(typeof label.props[handler], "function", handler);
  assert.equal(nodes(placed.top).find((node) => node.props?.["aria-label"] === "撤销").props.disabled, false, "the text can be undone");
});

test("phone 调整大小: an extra row with the five ratios; each one goes to the host", async () => {
  const requests = [];
  const { editor } = phoneEditor([true, "resize"], { imageEdit: async (request) => { requests.push(request); return { ok: true }; } });
  const row = nodes(editor.toolbar).find((node) => node.props?.className === "qbt-image-inks qbt-image-ratios");
  assert.ok(row);
  const buttons = nodes(row).filter((node) => node.type === "button");
  assert.deepEqual(buttons.map(textOf), ["正方形1:1", "竖向3:4", "故事版式9:16", "横向4:3", "宽屏16:9"]);
  assert.equal(nodes(editor.toolbar).find((node) => node.props?.["aria-label"] === "调整大小" && node.props?.className === "qbt-image-tool").props["aria-pressed"], true);
  assert.equal(nodes(editor.toolbar).find((node) => node.props?.["aria-label"] === "标注").props["aria-pressed"], false);
  const saved = { fetch: globalThis.fetch, FileReader: globalThis.FileReader };
  globalThis.fetch = async () => ({ ok: true, blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }) });
  globalThis.FileReader = class {
    readAsDataURL() { this.result = "data:image/png;base64,AQID"; queueMicrotask(() => this.onload()); }
  };
  try {
    buttons[4].props.onClick();
    await settle();
  } finally {
    Object.assign(globalThis, saved);
  }
  assert.equal(requests.length, 1);
  assert.deepEqual([requests[0].op, requests[0].aspect], ["reframe", "16:9"]);
});

test("phone AI 处理: 移除背景 and 说说怎么改 only; 说说怎么改 puts the picture into this chat's input and closes", async () => {
  const quoting = { draftKey: "bot:b1", off: false };
  let closed = 0;
  const { editor } = phoneEditor([true, null, "#FA5151", [], EMPTY, null, true], { imageEdit: async () => ({ ok: true }), onReset() {}, quoting, onClose() { closed += 1; } });
  const menu = nodes(editor.toolbar).find((node) => node.props?.role === "menu");
  const items = nodes(menu).filter((node) => node.props?.role === "menuitem");
  assert.deepEqual(items.map(textOf), ["移除背景", "说说怎么改"]);
  const events = [];
  const realDispatch = globalThis.dispatchEvent;
  globalThis.dispatchEvent = (event) => events.push(event);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, blob: async () => new Blob([new Uint8Array([1])], { type: "image/png" }) });
  try {
    items[1].props.onClick();
    assert.equal(closed, 1);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, "qiao:attach-image");
    assert.equal(events[0].detail.draftKey, "bot:b1");
    const file = await events[0].detail.file();
    assert.equal(file.name, "a.png");
  } finally {
    globalThis.fetch = realFetch;
    globalThis.dispatchEvent = realDispatch;
  }
  // A read-only chat (or none): no 说说怎么改.
  const readOnly = phoneEditor([true, null, "#FA5151", [], EMPTY, null, true], { imageEdit: async () => ({ ok: true }), quoting: { draftKey: "x", off: true } }).editor;
  assert.deepEqual(nodes(nodes(readOnly.toolbar).find((node) => node.props?.role === "menu")).filter((node) => node.props?.role === "menuitem").map(textOf), ["移除背景"]);
});

test("phone back: closes the typing layer, then the AI menu, then leaves editing; nothing left → the lightbox closes", () => {
  const draft = { id: null, text: "x", color: "#FFFFFF", bg: false };
  assert.equal(phoneEditor([true, null, "#FA5151", [], EMPTY, draft]).editor.back(), true, "typing layer");
  assert.equal(phoneEditor([true, null, "#FA5151", [], EMPTY, null, true], { imageEdit: async () => ({ ok: true }) }).editor.back(), true, "AI menu");
  assert.equal(phoneEditor([true]).editor.back(), true, "editing");
  assert.equal(phoneEditor([]).editor.back(), false, "just viewing: the lightbox closes");
  // The lightbox takes qiao:back in the capture phase, ahead of the shell's own page-pop.
  assert.match(readFileSync(CLIENT, "utf8"), /globalThis\.addEventListener\("qiao:back", back, true\)/);
});

test("a sent image keeps its local preview when the record arrives (no blank thumbnail while the phone fetches it back)", () => {
  const { settledPending, attachmentUrls } = client.__test;
  const entry = { kind: "user", text: "看图", time: 1000, uploads: [{ key: "u1", kind: "image", url: "blob:local-1" }, { key: "u2", kind: "file", name: "a.pdf" }, { key: "u3", kind: "image", url: "blob:local-2" }] };
  const item = { kind: "user", text: "看图", time: 1200, attachments: [{ id: "att-a", kind: "image", sessionId: "s" }, { id: "att-f", kind: "file" }, { id: "att-b", kind: "image", sessionId: "s" }] };
  assert.deepEqual(settledPending([entry], [item]), []);
  assert.equal(attachmentUrls.get("att-a").url, "blob:local-1");
  assert.equal(attachmentUrls.get("att-b").url, "blob:local-2");
  assert.equal(attachmentUrls.has("att-f"), false);
  // Counts that do not line up: nothing is guessed.
  settledPending([{ ...entry, time: 2000 }], [{ ...item, time: 2100, attachments: [{ id: "att-c", kind: "image" }] }]);
  assert.equal(attachmentUrls.has("att-c"), false);
  for (const id of ["att-a", "att-b"]) attachmentUrls.delete(id);
});

test("phone text is drawn into the picture at the same size and place as on screen", () => {
  const { phone } = phoneEditor();
  const calls = [];
  const context = { save() {}, restore() {}, beginPath() {}, rect() {}, roundRect(...args) { calls.push(["box", ...args]); }, fill() {}, measureText: (text) => ({ width: text.length * 10 }), fillText: (...args) => calls.push(["text", ...args]) };
  phone.client.__test.drawEditText(context, { text: "ab\ncd", color: "#FA5151", bg: true, x: .5, y: .5 }, 1000, 800);
  assert.match(context.font, /^600 60px /, "6% of the picture width");
  const lines = calls.filter((call) => call[0] === "text");
  assert.deepEqual(lines.map((call) => call[1]), ["ab", "cd"]);
  assert.ok(lines.every((call) => call[2] === 500), "centred on x");
  assert.equal(context.textAlign, "center");
  const box = calls.find((call) => call[0] === "box");
  assert.equal(box[4], 2 * 60 * 1.3 + 2 * 18, "two lines + padding");
  // The on-screen style uses the same factor.
  assert.match(readFileSync(CLIENT, "utf8"), /\.qbt-image-text\{[^}]*font:600 calc\(var\(--qbt-edit-w,320px\) \* \.06\)\/1\.3/);
});

test("desktop markup ink is still one fixed red dot, not a colour picker", () => {
  hooks.states = ["draw"];
  const toolbar = useImageEditor({ t: zh, open: { url: "blob:x", name: "a.png" }, onChange() {}, onReset: null, onClose() {}, menu: { show() {} } }).toolbar;
  hooks.states = [];
  assert.equal(toolbar.props["data-drawing"], "");
  const inks = nodes(toolbar).filter((node) => node.props?.className === "qbt-image-edit-ink");
  assert.equal(inks.length, 1);
  assert.equal(inks[0].props.style.background, "#FF3B30");
  assert.ok(nodes(toolbar).some((node) => node.type === "input" && node.props.type === "range"));
  assert.deepEqual(nodes(toolbar).filter((node) => node.type === "button").map(textOf), ["画笔", "箭头", "矩形", "擦除标注", "撤销", "重做", "应用", "取消编辑"]);
  assert.deepEqual(nodes(toolbar).filter((node) => node.props?.role === "group").map((node) => node.props["aria-label"]), ["标注工具", "撤销和重做", "图片编辑"]);
});

test("the user's bubble words the action in the page's language; the pending text is the host's record text", () => {
  assert.equal(imageEditLabel(zh, { op: "background" }), "移除背景");
  assert.equal(imageEditLabel(zh, { op: "reframe", aspect: "16:9" }), "调整为 16:9 宽屏");
  assert.equal(imageEditLabel(en, { op: "reframe", aspect: "9:16" }), "Resize to Story (9:16)");
  assert.equal(imageEditLabel(en, { op: "background" }), "Remove background");
  assert.equal(imageEditHostText({ op: "background" }), "移除背景");
  assert.equal(imageEditHostText({ op: "reframe", aspect: "4:3" }), "调整为 4:3 横向");
});

test("failures are one short sentence per reason, nothing internal; unknown reasons say it failed", () => {
  assert.equal(imageEditErrorText(zh, new BotError("x", "bot/image-credits")), "用量不够了，充值或升级套餐后再试。");
  assert.equal(imageEditErrorText(en, { code: "bot/image-moderation" }), "This image did not pass content review. Try another one.");
  assert.equal(imageEditErrorText(zh, { code: "bot/image-whatever" }), "图片处理失败，请重试。");
  assert.equal(imageEditErrorText(zh, { code: "bot/network" }), "图片处理失败，请重试。");
  for (const lang of ["zh", "en"]) {
    for (const [key, text] of Object.entries(DICTS[lang])) {
      if (!key.startsWith("imageEditor.")) continue;
      assert.doesNotMatch(text, /gpt|openai|magpie|generate_image|mcp|生成的图片\//i, key);
    }
  }
  // No prompt-in-a-message any more (Agent mode is structured too); the pixel scale is gone (the ratio menu replaces it).
  for (const key of ["imageEditor.scale", "imageEditor.backgroundPrompt", "imageEditor.backgroundReference", "imageEditor.backgroundFailed"]) assert.equal(DICTS.zh[key], undefined, key);
  assert.equal(zh("imageEditor.unsaved"), "没能存进工作文件夹，可以直接下载这张图");
});

test("AI actions only in a Bot's chat that can send; the pending edit row is the one that shimmers", () => {
  const chat = { imageEdit: async () => ({ ok: true }) };
  assert.equal(typeof chatImageEdit(chat, { off: false }), "function");
  assert.equal(chatImageEdit(chat, { off: true }), undefined);
  assert.equal(chatImageEdit(chat, null), undefined);
  assert.equal(chatImageEdit({ send() {} }, { off: false }), undefined, "a group chat has no imageEdit");
  assert.equal(imageEditingOf({ pending: true, item: { edit: { op: "background" } } }), true);
  assert.equal(imageEditingOf({ pending: true, item: { edit: { op: "background" }, failed: true } }), false);
  assert.equal(imageEditingOf({ pending: false, item: { edit: { op: "background" } } }), false);
  // A message whose words merely start like the old prompt is no edit.
  assert.equal(imageEditingOf({ pending: true, item: { text: "请用在线图片编辑移除这张图的背景" } }), false);
  // The host's record (kind user with `edit`) is a user row like any other.
  const rows = chatRows([{ kind: "user", text: "移除背景", edit: { op: "background" }, time: 1 }, { kind: "files", files: [{ path: "/w/a.png", name: "a.png", sessionId: "s" }], time: 2 }], []);
  assert.ok(rows.some((row) => row.type === "message" && row.side === "user" && row.item.edit?.op === "background"));
});

const ROSTER = { revision: 1, mainBotIds: ["b1"], bots: [{ id: "b1", name: "小巧", sessionId: "b1", parts: [] }], rooms: [] };

function editTeam(answer) {
  const roster = createSource(indexRoster(ROSTER));
  const listeners = new Set();
  const calls = [];
  return {
    roster,
    feed: { on(listener) { listeners.add(listener); return () => listeners.delete(listener); } },
    push: (event, data) => { for (const listener of [...listeners]) listener(event, data); },
    calls,
    actions: {
      chat: async () => ({ sessionId: "b1", items: [], cursor: null }),
      send: async (botId, text) => { calls.push(["send", botId, text]); },
      imageEdit: async (botId, request) => {
        calls.push(["image-edit", botId, request]);
        return answer(request, calls.length);
      },
    },
  };
}

test("a retry keeps the requestId (the host dedupes it); a billed failure (save) is no retry; the host's record clears a failed row", () => {
  const entry = editEntry({ op: "background", image: { path: "/w/a.png" }, preview: "blob:x" });
  const retry = editRetry({ ...entry, failed: true, error: { code: "bot/network" } });
  assert.equal(retry.request.requestId, entry.request.requestId);
  assert.equal(retry.failed, undefined);
  assert.notEqual(editEntry({ op: "background", image: {} }).request.requestId, entry.request.requestId);
  assert.equal(editRetryable({ code: "bot/network" }), true);
  assert.equal(editRetryable({ code: "bot/image-save" }), false);
  // A relay time-out said 失败 but the host finished: its record removes the failed row too.
  const failed = { ...entry, failed: true };
  const other = { kind: "user", text: "别的" };
  assert.deepEqual(dropEdited([failed, other], [{ kind: "user", requestId: entry.request.requestId }]), [other]);
  const pending = [failed, other];
  assert.equal(dropEdited(pending, [{ kind: "user", requestId: "nope-nope-nope" }]), pending);
});

test("phone undo-send: the send button becomes 撤回 with a countdown ring that resumes where it is; taps right after sending do nothing", () => {
  const { UnsendButton, UNSEND_MS } = client.__test;
  assert.equal(UNSEND_MS, 1500);
  let undone = 0;
  const now = Date.now();
  const fresh = UnsendButton({ t: zh, since: now, onUndo: () => (undone += 1) });
  assert.equal(fresh.type, "button");
  assert.equal(fresh.props.className, "qbt-send qbt-unsend");
  assert.equal(fresh.props["aria-label"], "撤回");
  assert.equal(fresh.props.title, "撤回");
  assert.equal(textOf(fresh), "", "an icon, no text (user 12-05)");
  assert.ok(nodes(fresh).some((node) => node.type?.name === "UndoIcon"));
  fresh.props.onClick();
  assert.equal(undone, 0, "a double tap on send does not undo");
  const later = UnsendButton({ t: en, since: now - 900, onUndo: () => (undone += 1) });
  assert.equal(later.props["aria-label"], "Undo send");
  const ring = nodes(later).find((node) => node.props?.className === "qbt-unsend-ring");
  assert.equal(ring.props.style["--qbt-unsend-ms"], "1500ms");
  assert.match(ring.props.style["--qbt-unsend-delay"], /^-9\d\dms$/, "the ring picks up where it was");
  later.props.onClick();
  assert.equal(undone, 1);
});

// Bot 页的插件插槽（工作台设计稿 2026-12-10 §12；dsh-qiao-bot/SLOTS.md）：页面这边的纯函数（插槽条目、面板标签、
// 右栏开关、qiao:bot-side、compose 的追加、插件设置的校验和读写），宿主这边的 qiao-bot/qiao/plugin-api.js
// （设置的合并校验、工具闸门、排队的插件），和闸门并进 qiao/tool-scope.js 的 restrict。
// Run with the runtime's Node: "$RT/node" --test scripts/bot/plugin-slots.test.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CLIENT = join(ROOT, "internal/app/plugins/dsh-qiao-bot/client.js");
const PLUGIN_API = join(ROOT, "internal/app/plugins/qiao-bot/qiao/plugin-api.js");
const TOOL_SCOPE = join(ROOT, "internal/app/plugins/qiao-bot/qiao/tool-scope.js");

/** client.js 换成只搭树的 React；hook 直接算（useMemo 跑一遍、useState 给初值）。 */
function loadClient() {
  let exported;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    Fragment: "fragment",
    isValidElement: (value) => value !== null && typeof value === "object" && "type" in value && "props" in value,
    useState: (initial) => [typeof initial === "function" ? initial() : initial, () => {}],
    useRef: (value = null) => ({ current: value }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: (make) => make(),
    useCallback: (fn) => fn,
    useSyncExternalStore: (_, read) => read(),
  };
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === "react" ? react : {})); } } };
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  return { exported, window };
}
const loaded = loadClient();
const T = loaded.exported.__test;
/** client.js 里的 `window` 是加载时给的这个对象。 */
const clientWindow = loaded.window;

test("the plugin slots: names and kinds as SLOTS.md lists them", () => {
  assert.deepEqual(T.PLUGIN_SLOTS, {
    "qiao.bot.head.tools": { kind: "list", scope: "root" },
    "qiao.bot.sides": { kind: "keyed", scope: "root" },
    "qiao.bot.panel.tabs": { kind: "keyed", scope: "root" },
    "qiao.bot.composer.tools": { kind: "list", scope: "root" },
    "qiao.bot.message.actions": { kind: "list", scope: "root" },
    "qiao.bot.banners": { kind: "list", scope: "root" },
    "qiao.bot.settings.sections": { kind: "list", scope: "root" },
  });
  assert.equal(T.SIDE_EVENT, "qiao:bot-side");
});

test("slot entries: one per key or id (the first), sorted by order, ties in registration order", () => {
  const entries = [
    { options: { key: "b", order: 5 } },
    { options: { key: "a" } },
    { options: { key: "b", order: -1 } },
    { options: { id: "c", order: -2 } },
    { options: {} },
    null,
  ];
  assert.deepEqual(T.slotOptionsOf(entries).map((options) => options.key ?? options.id), ["c", "a", "b"]);
  assert.deepEqual(T.slotOptionsOf(undefined), []);
});

test("panel tabs: plugin:<key>, label as string or function, kinds limit where a tab shows", () => {
  const Icon = () => null;
  const options = [
    { key: "wb", label: () => "工作台", icon: Icon },
    { key: "notes", label: "笔记", kinds: ["room"] },
    { key: "raw" },
    { key: "" },
    { key: "bad", label: () => { throw new Error("x"); } },
  ];
  assert.deepEqual(T.pluginTabsOf(options, "bot").map(({ id, key, label }) => ({ id, key, label })), [
    { id: "plugin:wb", key: "wb", label: "工作台" },
    { id: "plugin:raw", key: "raw", label: "raw" },
    { id: "plugin:bad", key: "bad", label: "bad" },
  ]);
  assert.deepEqual(T.pluginTabsOf(options, "room").map((tab) => tab.id), ["plugin:wb", "plugin:notes", "plugin:raw", "plugin:bad"]);
  const plugin = { tabs: T.pluginTabsOf(options, "bot") };
  assert.equal(T.pluginTabLabel(plugin, "plugin:wb"), "工作台");
  assert.equal(T.pluginTabLabel(plugin, "tasks"), undefined, "a built-in tab keeps its own label");
  assert.equal(T.pluginTabIcons(plugin)["plugin:wb"].type, Icon, "a component icon is drawn");
  assert.equal(T.pluginTabIcons(plugin)["plugin:raw"], null);
});

test("side state: one open per chat, kept per chat, toggle and close", () => {
  const sides = T.createSideStore();
  let calls = 0;
  sides.subscribe(() => { calls += 1; });
  assert.equal(sides.current("bot:b1"), null, "a new page starts closed");
  sides.open("bot:b1", "wb");
  sides.open("room:r1", "notes");
  assert.equal(sides.current("bot:b1"), "wb");
  sides.open("bot:b1", "notes");
  assert.equal(sides.current("bot:b1"), "notes", "only one at a time: opening another replaces it");
  assert.equal(sides.current("room:r1"), "notes", "each chat keeps its own");
  sides.toggle("bot:b1", "notes");
  assert.equal(sides.current("bot:b1"), null);
  sides.toggle("bot:b1", "wb");
  assert.equal(sides.current("bot:b1"), "wb");
  const before = calls;
  sides.open("bot:b1", "wb");
  sides.open("bot:b1", "");
  sides.open("bot:b1", 3);
  assert.equal(calls, before, "the same key again, or no key, changes nothing");
  sides.close("bot:b1");
  assert.equal(sides.current("bot:b1"), null);
  assert.deepEqual(sides.getSnapshot(), { "room:r1": "notes" });
});

test("qiao:bot-side: botId or roomId, a key or null to close", () => {
  assert.deepEqual(T.sideEventOf({ botId: "b1", key: "wb" }), { chat: "bot:b1", key: "wb" });
  assert.deepEqual(T.sideEventOf({ roomId: "r1", key: null }), { chat: "room:r1", key: null });
  assert.equal(T.sideEventOf({ botId: "b1" }), null);
  assert.equal(T.sideEventOf({ key: "wb" }), null);
  assert.equal(T.sideEventOf({ botId: "", key: "wb" }), null);
  assert.equal(T.sideEventOf(null), null);
});

test("compose appends: empty box takes the text, else a new line after what is there; blank text does nothing", () => {
  assert.equal(T.composeAppend("", "看一下第 3 段"), "看一下第 3 段");
  assert.equal(T.composeAppend("  \n", "a"), "a");
  assert.equal(T.composeAppend("先这样", "再那样"), "先这样\n再那样");
  assert.equal(T.composeAppend("先这样\n\n", "再那样"), "先这样\n再那样");
  assert.equal(T.composeAppend("先这样", "   "), "先这样");
  assert.equal(T.composeAppend(undefined, "a"), "a");
});

test("compose goes to the open composer (qiao:compose with append), else into that chat's draft; never sends", () => {
  const saved = { dispatch: clientWindow.dispatchEvent, CustomEvent: globalThis.CustomEvent };
  const seen = [];
  try {
    globalThis.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init?.detail; } };
    clientWindow.dispatchEvent = (event) => { seen.push(event); if (event.detail.draftKey === "bot:b8") event.detail.handled = true; };
    T.composeInto("bot:b8", "框里接了");
    assert.equal(seen[0].type, "qiao:compose");
    assert.deepEqual({ ...seen[0].detail }, { draftKey: "bot:b8", text: "框里接了", append: true, handled: true });
    assert.equal(T.composerDrafts.get("bot:b8").text, "", "the open composer took it: no draft written");
    // 没有输入框接（设置页、别的聊天）：追加进那个聊天的草稿，切过去时在框里。
    T.composerDrafts.set("bot:b9", { text: "原来的字" });
    T.composeInto("bot:b9", "第一句");
    T.composeInto("bot:b9", "第二句");
    assert.equal(T.composerDrafts.get("bot:b9").text, "原来的字\n第一句\n第二句");
    const count = seen.length;
    T.composeInto("bot:b9", "  ");
    assert.equal(seen.length, count, "blank text does not even dispatch");
    T.composerDrafts.set("bot:b9", {});
  } finally {
    clientWindow.dispatchEvent = saved.dispatch;
    globalThis.CustomEvent = saved.CustomEvent;
  }
});

test("plugin settings on the page: namespace, JSON, 16 KB, 32 namespaces; null deletes", () => {
  assert.equal(T.pluginSettingError({}, "qiao-workbench", { on: true }), null);
  assert.equal(T.pluginSettingError({}, "qiao-workbench", null), null);
  assert.match(T.pluginSettingError({}, "Qiao", 1), /namespace/);
  assert.match(T.pluginSettingError({}, "9a", 1), /namespace/);
  assert.match(T.pluginSettingError({}, `a${"b".repeat(40)}`, 1), /namespace/);
  assert.match(T.pluginSettingError({}, "a", 1n), /not JSON/);
  assert.match(T.pluginSettingError({}, "a", () => 1), /not JSON/);
  assert.match(T.pluginSettingError({}, "a", "字".repeat(6000)), /over 16384/, "bytes, not characters");
  const full = Object.fromEntries(Array.from({ length: 32 }, (_, at) => [`p${at}`, 1]));
  assert.equal(T.pluginSettingError(full, "p3", 2), null, "an existing namespace can change");
  assert.match(T.pluginSettingError(full, "p32", 2), /up to 32/);
});

test("settings are bound to the entry's namespace: ns, else key or id", () => {
  assert.equal(T.slotNsOf({ id: "qiao-workbench" }), "qiao-workbench");
  assert.equal(T.slotNsOf({ key: "my-notes" }), "my-notes");
  assert.equal(T.slotNsOf({ id: "notes-button", ns: "my-plugin" }), "my-plugin");
  assert.equal(T.slotNsOf({}), "");
});

test("an entry's settings: get() / set(value) on its own ns; the old get(ns) / set(ns, value) only for that ns", async () => {
  const calls = [];
  const env = { team: { actions: { updateBot: async (id, patch) => { calls.push([id, patch]); return { id }; } } } };
  const bot = { id: "b1", plugins: { "qiao-workbench": { on: true }, other: { secret: 1 } } };
  const settings = T.entrySettingsApi({ env, bot, ns: "qiao-workbench" });
  assert.deepEqual(settings.get(), { on: true });
  assert.deepEqual(settings.get("qiao-workbench"), { on: true }, "the old form, own ns");
  assert.throws(() => settings.get("other"), /only its own namespace "qiao-workbench"/);
  await settings.set({ on: false });
  await settings.set("qiao-workbench", { on: 2 });
  await settings.set(null);
  await settings.set(undefined);
  assert.deepEqual(calls, [
    ["b1", { plugins: { "qiao-workbench": { on: false } } }],
    ["b1", { plugins: { "qiao-workbench": { on: 2 } } }],
    ["b1", { plugins: { "qiao-workbench": null } }],
    ["b1", { plugins: { "qiao-workbench": null } }],
  ]);
  await assert.rejects(settings.set("other", { secret: 2 }), /only its own namespace/, "cannot overwrite another plugin's settings");
  assert.equal(T.entrySettingsApi({ env, bot, ns: "toString" }).get(), undefined, "nothing from the prototype");
  await assert.rejects(T.entrySettingsApi({ env, bot, ns: "a", readOnly: true }).set(1), /read only/);
  await assert.rejects(T.entrySettingsApi({ env: { ...env, remote: {} }, bot, ns: "a" }).set(1), /this computer/);
  await assert.rejects(T.entrySettingsApi({ env, bot, ns: "my_plugin" }).set(1), /ns: "<your-plugin-name>"/, "an id that is not a valid ns says to declare ns");
  assert.equal(calls.length, 4);
});

test("entry props: settings per ns (null in a group), the same object for the same ns, extras kept", () => {
  const env = { team: { actions: { updateBot: async () => ({}) } } };
  const api = { kind: "bot", bot: { id: "b1", plugins: { a: 1, b: 2 } }, readOnly: false, settings: null };
  const extras = { Section: "S" };
  const propsOf = T.slotEntryProps(api, env, extras);
  const a = propsOf({ id: "a" });
  assert.equal(a.settings.get(), 1);
  assert.equal(propsOf({ id: "b" }).settings.get(), 2);
  assert.equal(propsOf({ id: "x", ns: "a" }), a, "same ns, same props: rows do not redraw");
  assert.equal(a.Section, "S");
  assert.equal(T.slotEntryProps({ kind: "room", room: { id: "r1" }, readOnly: false }, env)({ id: "a" }).settings, null);
});

test("list slots are drawn one entry at a time (renderSlot only), each with its own props", () => {
  const calls = [];
  const renderSlot = (name, props, options) => { calls.push({ name, props, options }); return "x"; };
  const propsOf = (options) => ({ ns: T.slotNsOf(options) });
  // 没有账本（读不到条目）：整个插槽一起画。
  assert.equal(T.renderEntries(renderSlot, "qiao.bot.banners", [], propsOf), "x");
  assert.deepEqual(calls.splice(0), [{ name: "qiao.bot.banners", props: { ns: "" }, options: { fallback: null } }]);
  T.setSlotLedger({ entries: () => [] });
  try {
  assert.equal(T.renderEntries(renderSlot, "qiao.bot.banners", [], propsOf), null);
  const out = T.renderEntries(renderSlot, "qiao.bot.message.actions", [{ id: "a" }, { id: "b", ns: "c" }], propsOf, { message: { id: "m" } });
  assert.equal(out.length, 2);
  assert.deepEqual(calls.map((call) => [call.name, call.props, call.options]), [
    ["qiao.bot.message.actions", { ns: "a", message: { id: "m" } }, { only: "a", fallback: null }],
    ["qiao.bot.message.actions", { ns: "c", message: { id: "m" } }, { only: "b", fallback: null }],
  ]);
  } finally {
    T.setSlotLedger(null);
  }
});

test("the slot api: bot or room fields, browserKey, side bound to the chat, same SidePane per chat and key", () => {
  T.pluginSides.close("bot:api1");
  const bot = { id: "api1", name: "阿岚" };
  const api = T.useBotSlotApi({ kind: "bot", bot, readOnly: false });
  assert.equal(api.kind, "bot");
  assert.equal(api.bot, bot);
  assert.equal(api.browserKey, "bot:api1");
  assert.equal(api.readOnly, false);
  assert.equal(typeof api.Button, "function");
  assert.equal(typeof api.compose, "function");
  assert.equal(api.side.current, null);
  api.side.open("wb");
  assert.equal(T.pluginSides.current("bot:api1"), "wb");
  api.side.toggle("wb");
  assert.equal(T.pluginSides.current("bot:api1"), null);
  assert.equal(T.sidePaneFor("bot:api1", "wb"), T.sidePaneFor("bot:api1", "wb"));
  assert.notEqual(T.sidePaneFor("bot:api1", "wb"), T.sidePaneFor("room:x", "wb"));
  const member = { id: "b2", name: "小林" };
  const room = T.useBotSlotApi({ kind: "room", room: { id: "r1", name: "周报" }, members: [member], readOnly: true });
  assert.equal(room.kind, "room");
  assert.equal(room.bot, undefined);
  assert.equal(room.browserKey, null);
  assert.equal(room.readOnly, true);
  assert.deepEqual(room.members, [{ id: "b2", name: "小林", bot: member }]);
});

test("the open side renders only when its plugin is there, keyed by it, with sideKey and its own SidePane", () => {
  T.pluginSides.open("bot:s1", "wb");
  const api = T.useBotSlotApi({ kind: "bot", bot: { id: "s1", name: "A" } });
  const calls = [];
  const renderSlot = (...args) => { calls.push(args); return "drawn"; };
  assert.equal(T.pluginSide(renderSlot, api, []), null, "the plugin is not loaded: nothing");
  assert.equal(T.pluginSide(renderSlot, api, [{ key: "wb" }]), "drawn");
  assert.equal(T.pluginSide(renderSlot, api, [{ key: "wb", ns: "qiao-workbench" }], (options) => ({ ...api, own: T.slotNsOf(options) })), "drawn");
  assert.equal(calls[1][1].own, "qiao-workbench", "the side gets its own entry's props");
  const [name, props, options] = calls[0];
  assert.equal(name, "qiao.bot.sides");
  assert.equal(props.sideKey, "wb");
  assert.equal(props.SidePane, T.sidePaneFor("bot:s1", "wb"));
  assert.deepEqual(options, { entryKey: "wb", fallback: null });
  T.pluginSides.close("bot:s1");
});

test("side width: per key, default 480, at least 320; the chat keeps 360", () => {
  const items = new Map([["qiao.bot.side.width.wb", "600"], ["qiao.bot.side.width.tiny", "100"], ["qiao.bot.side.width.junk", "x"]]);
  const storage = { getItem: (key) => items.get(key) ?? null };
  assert.equal(T.sideWidthOf(storage, "wb"), 600);
  assert.equal(T.sideWidthOf(storage, "tiny"), 480);
  assert.equal(T.sideWidthOf(storage, "junk"), 480);
  assert.equal(T.sideWidthOf(storage, "none"), 480);
  assert.equal(T.sideWidthOf({ getItem() { throw new Error("no"); } }, "wb"), 480);
  assert.equal(T.sideWidthMax(1200), 840);
  assert.equal(T.sideWidthMax(500), 320, "never under the narrowest");
  assert.equal(T.sideWidthMax(1200, 400), 440, "the browser side next to it counts");
  assert.equal(T.sideWidthMax(900, 400), 320);
  assert.equal(T.sideWidthMax(1200, NaN), 840);
  // 插件给的默认宽（剪辑工作台：并排区域的 60%，用户 12-10）：夹在 [320, 上限]；没给、算不出来 480；拖过的优先
  assert.equal(T.sideDefaultWidth((w) => w * 0.6, 1400, T.sideWidthMax(1400)), 840);
  assert.equal(T.sideDefaultWidth((w) => w * 0.6, 1000, T.sideWidthMax(1000)), 600);
  assert.equal(T.sideDefaultWidth((w) => w * 0.9, 1000, T.sideWidthMax(1000)), 640, "chat keeps 360");
  assert.equal(T.sideDefaultWidth((w) => w * 0.6, 400, T.sideWidthMax(400)), 320);
  assert.equal(T.sideDefaultWidth(undefined, 1400), 480);
  assert.equal(T.sideDefaultWidth(() => { throw new Error("x"); }, 1400), 480);
  assert.equal(T.savedSideWidth(storage, "wb"), 600);
  assert.equal(T.savedSideWidth(storage, "none"), null);
  const box = (width, cls = "") => ({ classList: { contains: (name) => name === cls }, getBoundingClientRect: () => ({ width }) });
  const self = box(480, "qbt-xside");
  assert.equal(T.sideOthersWidth([box(900, "qbt-page"), box(0), box(400), self, box(12.5)], self), 412.5, "not the chat, not itself");
  assert.equal(T.sideOthersWidth(undefined, self), 0);
  assert.equal(T.sideShown("wb", [{ key: "wb" }]), true);
  assert.equal(T.sideShown("wb", []), false, "open but its plugin is not loaded");
  assert.equal(T.sideShown(null, [{ key: "wb" }]), false);
});

test("the message a message action gets: id, text, time, seq, botId", () => {
  assert.deepEqual(T.slotMessageOf({ key: "m:12", item: { text: "**好的**", time: "2026-12-10T01:00:00.000Z", seq: 12 } }, { id: "b1" }), { id: "m:12", text: "**好的**", time: Date.parse("2026-12-10T01:00:00.000Z"), seq: 12, botId: "b1" });
  assert.deepEqual(T.slotMessageOf({ key: "x", item: { time: 5 } }, null), { id: "x", text: "", time: 5, botId: null });
});

test("the composer tool cell: nothing when both are empty", () => {
  assert.equal(T.bothOrNull(null, undefined), null);
  assert.notEqual(T.bothOrNull("kb", null), null);
});

// ---- 宿主（qiao-bot） ----

test("host: plugin settings merge into the Bot's, null deletes, bad patches change nothing", async () => {
  const { cleanPluginSettings } = await import(PLUGIN_API);
  assert.deepEqual(cleanPluginSettings(undefined, { "qiao-workbench": { on: true } }), { "qiao-workbench": { on: true } });
  assert.deepEqual(cleanPluginSettings({ a: 1, b: 2 }, { a: null, c: [1] }), { b: 2, c: [1] });
  assert.equal(cleanPluginSettings({ a: 1 }, { a: null }), undefined, "the last one gone: no field");
  assert.deepEqual(cleanPluginSettings({}, { a: { at: new Date(0), skip: undefined } }), { a: { at: "1970-01-01T00:00:00.000Z" } }, "kept as JSON");
  const current = { a: 1 };
  assert.throws(() => cleanPluginSettings(current, { a: 2, Bad: 1 }), /not a valid plugin name/);
  assert.deepEqual(current, { a: 1 }, "the Bot's own object is not touched");
  assert.throws(() => cleanPluginSettings({}, { a: "字".repeat(6000) }), /over 16384/);
  assert.throws(() => cleanPluginSettings({}, { a: 1n }), /not JSON/);
  assert.throws(() => cleanPluginSettings({}, [1]), /object/);
  assert.throws(() => cleanPluginSettings(Object.fromEntries(Array.from({ length: 32 }, (_, at) => [`p${at}`, 1])), { q: 1 }), /up to 32/);
});

test("host: a gate that says no (or throws, or answers anything but true) hides its tool; served tools only", async () => {
  const { gatedFor } = await import(PLUGIN_API);
  const asked = [];
  const gates = new Set([
    { tool: "workbench_open", allow: (who) => { asked.push(who); return who.botId === "b1"; } },
    { tool: "workbench_open", allow: () => true },
    { tool: "broken", allow: () => { throw new Error("x"); } },
    { tool: "vague", allow: () => "yes" },
    { tool: "absent", allow: () => false },
  ]);
  const served = ["workbench_open", "broken", "vague", "read"];
  assert.deepEqual(gatedFor(gates, { botId: "b1", sessionId: "s1" }, served), ["broken", "vague"]);
  assert.deepEqual(gatedFor(gates, { botId: "b2", sessionId: "s2" }, served), ["broken", "vague", "workbench_open"]);
  assert.deepEqual(asked, [{ botId: "b1", sessionId: "s1" }, { botId: "b2", sessionId: "s2" }]);
  assert.deepEqual(gatedFor(undefined, { botId: "b1" }, served), []);
});

test("host: plugins waiting in globalThis[Symbol.for('qiao.bot.pending')] run on start, later ones at once, again after a restart", async () => {
  const { servePending, PENDING } = await import(PLUGIN_API);
  assert.equal(PENDING, Symbol.for("qiao.bot.pending"));
  const target = {};
  const ran = [];
  (target[PENDING] ??= []).push((api) => ran.push(["early", api.name]));
  const stop = servePending(target, { name: "v1" });
  assert.deepEqual(ran, [["early", "v1"]]);
  target[PENDING].push(() => { throw new Error("broken plugin"); }, (api) => ran.push(["late", api.name]));
  assert.deepEqual(ran, [["early", "v1"], ["late", "v1"]], "one that throws does not stop the others");
  stop();
  target[PENDING].push((api) => ran.push(["while down", api?.name]));
  assert.equal(ran.length, 2, "nothing runs while qiao-bot is down");
  const warned = [];
  servePending(target, { name: "v2" }, (error) => warned.push(error.message));
  assert.deepEqual(ran.slice(2), [["early", "v2"], ["late", "v2"], ["while down", "v2"]]);
  assert.deepEqual(warned, ["broken plugin"]);
});

test("host: rt.botIdOf, rt.pluginSettingsOf (a copy) and rt.registerToolGate (rescopes, cancel once)", async () => {
  const { install, PENDING } = await import(PLUGIN_API);
  const saved = globalThis[PENDING];
  delete globalThis[PENDING];
  const effects = [];
  let rescoped = 0;
  const bots = { b1: { id: "b1", plugins: { wb: { on: true } } } };
  const rt = {
    ctx: { effect: (fn) => effects.push(fn()) },
    botOf: (id) => bots[id],
    isBotSession: (id) => id === "chat1" || id === "seat1",
    chatOwners: new Map([["chat1", "b1"]]),
    groupOwners: new Map([["seat1", { botId: "b2", roomId: "r1" }]]),
    qiaoRescopeAll: () => { rescoped += 1; },
  };
  try {
    install(rt);
    assert.equal(rt.botIdOf("chat1"), "b1");
    assert.equal(rt.botIdOf("seat1"), "b2");
    assert.equal(rt.botIdOf("agent-session"), null);
    assert.equal(rt.botIdOf(undefined), null);
    const value = rt.pluginSettingsOf("b1", "wb");
    value.on = false;
    assert.deepEqual(bots.b1.plugins.wb, { on: true }, "a copy");
    assert.equal(rt.pluginSettingsOf("b1", "other"), undefined);
    assert.equal(rt.pluginSettingsOf("nobody", "wb"), undefined);
    const off = rt.registerToolGate({ tool: "workbench_open", allow: () => false });
    assert.equal(rt.qiaoToolGates.size, 1);
    assert.equal(rescoped, 1);
    off();
    off();
    assert.equal(rt.qiaoToolGates.size, 0);
    assert.equal(rescoped, 2);
    assert.throws(() => rt.registerToolGate({ tool: "x" }), /registerToolGate/);
    // 排队的插件拿到的 api 是同一套。
    let gateOff = null;
    globalThis[PENDING].push((api) => { gateOff = api.registerToolGate({ tool: "t", allow: () => true }); });
    assert.equal(rt.qiaoToolGates.size, 1);
    gateOff();
    assert.equal(rt.qiaoToolGates.size, 0);
    effects.forEach((dispose) => dispose?.());
  } finally {
    if (saved === undefined) delete globalThis[PENDING];
    else globalThis[PENDING] = saved;
  }
});

test("host: tool-scope hides a gated tool from a Bot Session only, and lifts it when the gate says yes", async (t) => {
  // tool-scope.js 经 src/dsh 从 dsh 运行时取 defineTool：容器里没有 "$RT/node" 时用仓库里的 vendor/dsh。
  const vendored = join(process.env.QIAO_RT || join(ROOT, "vendor/dsh"), "node_modules/@deepseek-ai/dsh/package.json");
  if (!process.env.QIAO_DSH_PACKAGE && existsSync(vendored)) process.env.QIAO_DSH_PACKAGE = vendored;
  let scope;
  try {
    scope = await import(TOOL_SCOPE);
  } catch (error) {
    t.skip(`no dsh runtime here: ${error.message}`);
    return;
  }
  const { install: installGates } = await import(PLUGIN_API);
  const global = ["read", "workbench_open", "load_tools"];
  const ctx = {
    tools: { schemas: () => global.map((name) => ({ name })), guard: () => {} },
    on: () => {},
    effect: () => {},
  };
  let allowed = false;
  const rt = {
    ctx,
    state: { rooms: {} },
    load: async () => {},
    save: async () => {},
    warn: () => {},
    isBotSession: (id) => id === "bot-chat",
    selfOf: (id) => (id === "bot-chat" ? "b1" : undefined),
    botOf: (id) => (id === "b1" ? { id: "b1" } : undefined),
    isMain: () => false,
    isAdminOf: () => false,
    groupOwners: new Map(),
    chatOwners: new Map([["bot-chat", "b1"]]),
    ofTeam: () => false,
    teamOnlyTools: [],
  };
  scope.install(rt);
  installGates(rt);
  const agentFor = (id) => {
    // 现在生效的那份 restrict（被它的取消函数撤掉后是空的）。
    const held = { deny: [] };
    const restrict = ({ deny }) => {
      const mine = [...deny];
      held.deny = mine;
      return () => { if (held.deny === mine) held.deny = []; };
    };
    return { held, agent: { id, session: { id }, ctx: { tools: { restrict, register: () => {} }, on: () => {} } } };
  };
  const gate = rt.registerToolGate({ tool: "workbench_open", allow: ({ botId, sessionId }) => allowed && botId === "b1" && sessionId === "bot-chat" });
  const bot = agentFor("bot-chat");
  rt.qiaoScopeTools(bot.agent);
  assert.ok(bot.held.deny.includes("workbench_open"), "the gate says no: hidden");
  const agentMode = agentFor("agent-chat");
  rt.qiaoScopeTools(agentMode.agent);
  assert.ok(!agentMode.held.deny.includes("workbench_open"), "Agent mode is not gated");
  allowed = true;
  rt.qiaoRescopeAll();
  assert.ok(!bot.held.deny.includes("workbench_open"), "the gate says yes now: back");
  allowed = false;
  rt.qiaoRescopeAll();
  assert.ok(bot.held.deny.includes("workbench_open"), "no again: hidden again");
  gate();
  assert.ok(!bot.held.deny.includes("workbench_open"), "the gate gone: back, and the Session was scoped again");
});

test("host: skill gates: a gate that says no (or throws) hides the skill; any gate is enough", async () => {
  const { gatedSkillsFor } = await import(PLUGIN_API);
  const gates = new Set([
    { skill: "workbench-video", allow: ({ botId }) => botId === "b1" },
    { skill: "broken", allow: () => { throw new Error("x"); } },
    { skill: "fine", allow: () => true },
  ]);
  assert.deepEqual(gatedSkillsFor(gates, { botId: "b1", sessionId: "s" }), ["broken"]);
  assert.deepEqual(gatedSkillsFor(gates, { botId: "b2", sessionId: "s" }), ["broken", "workbench-video"]);
  assert.deepEqual(gatedSkillsFor(undefined, { botId: "b1" }), []);
});

test("host: rt.registerSkillGate takes a skill name, rescopes, cancels once; the pending api has it too", async () => {
  const { install, PENDING } = await import(PLUGIN_API);
  const saved = globalThis[PENDING];
  delete globalThis[PENDING];
  let rescoped = 0;
  const rt = { ctx: { effect: (fn) => fn() }, qiaoRescopeAll: () => { rescoped += 1; } };
  try {
    install(rt);
    const off = rt.registerSkillGate({ skill: "workbench-video", allow: () => false });
    assert.equal(rt.qiaoSkillGates.size, 1);
    off();
    off();
    assert.equal(rt.qiaoSkillGates.size, 0);
    assert.equal(rescoped, 2);
    assert.throws(() => rt.registerSkillGate({ skill: "Workbench Video", allow: () => true }), /registerSkillGate/);
    assert.throws(() => rt.registerSkillGate({ skill: "x" }), /registerSkillGate/);
    let gateOff = null;
    globalThis[PENDING].push((api) => { gateOff = api.registerSkillGate({ skill: "a", allow: () => true }); });
    assert.equal(rt.qiaoSkillGates.size, 1);
    gateOff();
  } finally {
    if (saved === undefined) delete globalThis[PENDING];
    else globalThis[PENDING] = saved;
  }
});

test("host: dsh's real skill registry: the mask in the Bot agent's scope hides a global skill from its catalog and its loads only", async (t) => {
  const dsh = join(process.env.QIAO_RT || join(ROOT, "vendor/dsh"), "node_modules/@deepseek-ai");
  if (!existsSync(join(dsh, "dsh-skill/lib/index.js"))) {
    t.skip("no vendored dsh here");
    return;
  }
  const { pathToFileURL } = await import("node:url");
  const load = (path) => import(pathToFileURL(join(dsh, path)).href);
  const { Context } = await load("cordis/lib/index.js");
  const { SkillRegistry, isModelInvocable, isUserInvocable } = await load("dsh-skill/lib/index.js");
  const { createScope } = await load("dsh-scope/lib/index.js");
  const { skillMaskPlugin } = await import(PLUGIN_API);
  const ctx = new Context();
  ctx.plugin(SkillRegistry);
  await new Promise((resolve) => setTimeout(resolve, 10));
  ctx.plugin({ name: "a-workbench", inject: ["skills"], apply(c) { c.effect(() => c.skills.register({ name: "workbench-video", description: "edit videos", content: "steps" })); } });
  const bot = {};
  const other = {};
  createScope(ctx, other);
  const scoped = createScope(ctx, bot);
  const mask = scoped.ctx.plugin(skillMaskPlugin(["workbench-video"]));
  await mask.await?.();
  const catalog = async (scope) => (await ctx.skills.list({ scope })).filter(isModelInvocable).map((skill) => skill.name);
  assert.deepEqual(await catalog(bot), [], "not in the Bot's catalog");
  const loaded = await ctx.skills.get("workbench-video", { scope: bot });
  assert.equal(isModelInvocable(loaded) || isUserInvocable(loaded), false, "the skill tool and the user's own invocation refuse it");
  assert.equal(loaded.content.includes("steps"), false, "its instructions are not reachable");
  assert.deepEqual(await catalog(other), ["workbench-video"], "another agent (Agent mode) keeps it");
  await mask.dispose();
  assert.deepEqual(await catalog(bot), ["workbench-video"], "the mask gone: back");
});

test("host: tool-scope puts the skill mask on a Bot Session's agent, changes it when gates change, never on Agent mode", async (t) => {
  const vendored = join(process.env.QIAO_RT || join(ROOT, "vendor/dsh"), "node_modules/@deepseek-ai/dsh/package.json");
  if (!process.env.QIAO_DSH_PACKAGE && existsSync(vendored)) process.env.QIAO_DSH_PACKAGE = vendored;
  let scope;
  try {
    scope = await import(TOOL_SCOPE);
  } catch (error) {
    t.skip(`no dsh runtime here: ${error.message}`);
    return;
  }
  const { install: installGates } = await import(PLUGIN_API);
  const ctx = { tools: { schemas: () => [{ name: "read" }], guard: () => {} }, on: () => {}, effect: () => {} };
  let allowed = false;
  const rt = {
    ctx, state: { rooms: {} }, load: async () => {}, save: async () => {}, warn: () => {},
    isBotSession: (id) => id === "bot-chat", selfOf: (id) => (id === "bot-chat" ? "b1" : undefined),
    botOf: (id) => (id === "b1" ? { id: "b1" } : undefined), isMain: () => false, isAdminOf: () => false,
    groupOwners: new Map(), chatOwners: new Map([["bot-chat", "b1"]]), ofTeam: () => false, teamOnlyTools: [],
  };
  scope.install(rt);
  installGates(rt);
  const agentFor = (id) => {
    const mounted = [];
    const plugin = (p) => {
      const names = [];
      p.apply({ effect: (fn) => fn(), skills: { register: (skill) => { names.push(skill.name); assert.deepEqual(skill.invocation, { modelInvocable: false, userInvocable: false }); return () => {}; } } });
      const fiber = { names, live: true, dispose() { this.live = false; }, await: async () => {} };
      mounted.push(fiber);
      return fiber;
    };
    return { mounted, live: () => mounted.filter((fiber) => fiber.live).map((fiber) => fiber.names), agent: { id, session: { id }, ctx: { plugin, tools: { restrict: () => () => {}, register: () => {} }, on: () => {} } } };
  };
  const off = rt.registerSkillGate({ skill: "workbench-video", allow: () => allowed });
  const bot = agentFor("bot-chat");
  await rt.qiaoScopeTools(bot.agent);
  assert.deepEqual(bot.live(), [["workbench-video"]], "the gate says no: masked");
  await rt.qiaoScopeTools(bot.agent);
  assert.equal(bot.mounted.length, 1, "the same set again: not mounted twice");
  const agentMode = agentFor("agent-chat");
  await rt.qiaoScopeTools(agentMode.agent);
  assert.deepEqual(agentMode.mounted, [], "Agent mode has no mask");
  allowed = true;
  rt.qiaoRescopeAll();
  assert.deepEqual(bot.live(), [], "yes now: the mask is lifted");
  allowed = false;
  rt.qiaoRescopeAll();
  assert.deepEqual(bot.live(), [["workbench-video"]]);
  off();
  assert.deepEqual(bot.live(), [], "the gate gone: lifted");
});

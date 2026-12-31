// node --test scripts/settings/settings.test.mjs
// dsh-qiao-settings 浏览器半边：设置壳的插槽契约和 dsh 一致、store 的动作、菜单分组（不认识的分区进「应用」）、搜索、
// 通用 / 外观两页分行、⌘, 快捷键、主题色启动时套用和选了以后存下、引导步骤的挑法。
// 浏览器半边用 stub 加载器载入（同 scripts/brand 下的测试）；契约那一条读运行时包，没有运行时（QIAO_RT / vendor/dsh）时跳过。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CLIENT = join(ROOT, "internal/app/plugins/dsh-qiao-settings/client.js");
const PATCH = readFileSync(join(ROOT, "internal/app/qiao.patch.yml"), "utf8");

const PALETTES = [{ value: "cocoa" }, { value: "dusk" }, { value: "ink" }];
const closed = [];
// ui.skin 用真的（dsh-qiao-ui 产物里的 createSkin + components.css）：外观名、选项写错会在加载时抛错。
const SKIN = (() => {
	let ex;
	const loader = { __ModuleLoader__: { load: ({ factory }) => { ex = factory((name) => (name === "react" ? { createContext: () => ({}), forwardRef: (f) => f, memo: (f) => f } : {})); } } };
	new Function("window", "document", readFileSync(join(ROOT, "internal/app/plugins/dsh-qiao-ui/client.js"), "utf8"))(loader, undefined);
	return ex;
})();
const uiStub = {
	skin: SKIN.skin,
	dom: SKIN.dom,
	PALETTES,
	DEFAULT_PALETTE: "cocoa",
	setPalette: (value) => fakeDocument.documentElement.setAttribute("data-qu-palette", PALETTES.some((p) => p.value === value) ? value : "cocoa")
};
const primStub = { closeTopModal: (doc) => closed.push(doc) };
const attrs = new Map();
const fakeDocument = {
	documentElement: {
		getAttribute: (name) => attrs.get(name) ?? null,
		setAttribute: (name, value) => attrs.set(name, String(value))
	}
};

function loadClient() {
	let exported;
	const stubRequire = (name) => (name === "dsh-qiao-ui" ? uiStub : name === "@deepseek-ai/dsh-client-ui-primitives" ? primStub : {});
	const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
	new Function("window", readFileSync(CLIENT, "utf8"))(window);
	return exported.__test;
}
const T = loadClient();

/** 运行时目录：和 scripts/dsh-compat/runtime.mjs 同样的找法。 */
function runtimeLib(pkg) {
	const rt = resolve(process.env.QIAO_RT || process.env.DSH_VENDOR_DIR || join(ROOT, "vendor", "dsh"));
	const file = join(rt, "node_modules", pkg, "lib", "client.js");
	return existsSync(file) ? readFileSync(file, "utf8") : null;
}

test("声明的子插槽与 dsh 设置壳（ui-settings-general）的声明一模一样", (t) => {
	const code = runtimeLib("@deepseek-ai/dsh-client-ui-settings-general");
	if (code === null) return t.skip("没有 dsh 运行时");
	// 可读版和压缩版都认：去空白、引号统一成 "。
	const flat = code.replace(/[`']/g, '"').replace(/\s+/g, "");
	const dsh = {};
	for (const m of flat.matchAll(/"(settings\.[a-z.]+)":\{kind:"(\w+)",scope:"(\w+)"(,inline:(?:!0|true))?\}/g)) {
		dsh[m[1]] = { kind: m[2], scope: m[3], ...(m[4] ? { inline: true } : {}) };
	}
	assert.ok(Object.keys(dsh).length >= 9, "dsh 的声明写法变了，更新这条测试的解析");
	assert.deepEqual(T.SHELL_CHILDREN, dsh);
	// sidebar.settings 是 dsh 设置壳占的那一格，登记在同一个包里。
	assert.match(flat, /name:"sidebar\.settings"/);
});

test("store：open / close / select / openSection 和 dsh 的一样；create() 永远是同一个实例", () => {
	const { handle, instance } = T.createShellStore();
	assert.equal(handle.create(), instance);
	assert.equal(handle.create(), handle.create());
	assert.deepEqual(instance.getSnapshot(), { open: false, activeId: undefined });
	instance.actions.open();
	assert.equal(instance.getSnapshot().open, true);
	instance.actions.select("general");
	assert.equal(instance.getSnapshot().activeId, "general");
	instance.actions.close();
	assert.deepEqual(instance.getSnapshot(), { open: false, activeId: undefined });
	let calls = 0;
	const off = instance.subscribe(() => calls++);
	instance.actions.openSection("qiao-backup");
	assert.deepEqual(instance.getSnapshot(), { open: true, activeId: "qiao-backup" });
	assert.equal(calls, 1);
	off();
	assert.deepEqual(Object.keys(T.SHELL_STORE_DEF.actions).sort(), ["close", "open", "openSection", "select"]);
});

const SECTIONS = [
	{ id: "qiao-account", order: -10, label: "账号" },
	{ id: "qiao-members", order: -9, label: "成员" },
	{ id: "qiao-devices", order: -8, label: "设备" },
	{ id: "general", order: 0, label: "通用" },
	{ id: "qiao-appearance", order: 1, label: "外观" },
	{ id: "qiao-chat", order: 2, label: "对话" },
	{ id: "qiao-shortcuts", order: 3, label: "快捷键" },
	{ id: "qiao-privacy", order: 4, label: "隐私与权限" },
	{ id: "agent-presets", order: 20, label: "Agent 预设" },
	{ id: "someone-new", order: 21, label: "新来的" },
	{ id: "qiao-backup", order: 25, label: "备份与恢复" },
	{ id: "qiao-about", order: 1000, label: "关于 Qiao" }
];

test("分组：账号 / 偏好 / AI 能力 / 数据与隐私 / 插件 / 帮助；不认识的分区按 order 落进「插件」，一个不丢；空组不显示", () => {
	const groups = T.groupSections(SECTIONS);
	assert.deepEqual(groups.map((g) => [g.id, g.rows.map((r) => r.id)]), [
		["account", ["qiao-account", "qiao-members", "qiao-devices"]],
		["prefs", ["general", "qiao-appearance", "qiao-chat", "qiao-shortcuts"]],
		["ai", ["agent-presets"]],
		["data", ["qiao-privacy", "qiao-backup"]],
		["plugins", ["someone-new"]],
		["about", ["qiao-about"]]
	]);
	assert.equal(groups.flatMap((g) => g.rows).length, SECTIONS.length);
	// 没登录：没有账号组，第一个看到的是通用
	const out = SECTIONS.filter((s) => !s.id.startsWith("qiao-account") && s.id !== "qiao-members" && s.id !== "qiao-devices");
	assert.deepEqual(T.groupSections(out).map((g) => g.id), ["prefs", "ai", "data", "plugins", "about"]);
	assert.equal(T.firstShown(out).id, "general");
	assert.equal(T.firstShown(SECTIONS).id, "qiao-account");
});

test("搜索：菜单名、id 和关键词都算，每个词都要中；按分组过滤", () => {
	assert.equal(T.settingsMatch("", "x"), true);
	assert.equal(T.settingsMatch("Theme", "general theme"), true);
	assert.equal(T.settingsMatch("theme backup", "general theme"), false);
	const ids = (q) => T.filterSections(SECTIONS, q).map((s) => s.id);
	assert.deepEqual(ids("主题"), ["qiao-appearance"]);
	assert.deepEqual(ids("界面大小"), ["qiao-appearance"]);
	assert.deepEqual(ids("恢复"), ["qiao-backup"]);
	assert.deepEqual(ids("快捷键"), ["qiao-shortcuts"]);
	assert.deepEqual(ids("回车"), ["qiao-chat"]);
	assert.deepEqual(ids("默认权限"), ["qiao-privacy"]);
	assert.deepEqual(ids("开机"), ["general"]);
	assert.deepEqual(ids("新来"), ["someone-new"]);
	assert.deepEqual(T.groupSections(T.filterSections(SECTIONS, "关于")).map((g) => g.id), ["about"]);
	assert.deepEqual(ids("没有这个词"), []);
});

test("通用里的行分页：外观 / 对话 / 快捷键 / 隐私与权限各取各的，其余（含不认识的）留在通用", () => {
	const items = [
		{ id: "qiao-autostart", order: -100 }, { id: "permission", order: -20 }, { id: "language", order: 0 },
		{ id: "appearance", order: 10 }, { id: "qiao-theme-mode", order: 10 }, { id: "font-size", order: 11 },
		{ id: "qiao-font-size", order: 11 }, { id: "qiao-ui-zoom", order: 11.5 }, { id: "qiao-backdrop", order: 11.6 }, { id: "qiao-fonts", order: 12 },
		{ id: "transcript-view", order: 12 }, { id: "qiao-transcript-view", order: 12 }, { id: "developer-tools", order: 15 },
		{ id: "shortcuts", order: 16 }, { id: "link-opening", order: 17 }, { id: "composer-enter", order: 20 },
		{ id: "qiao-suggest", order: 20 }, { id: "qiao-kb-save-nudge", order: 22 }, { id: "qiao-heatmap", order: 25 },
		{ id: "performance-usage", order: 30 }, { id: "qiao-improve", order: 50 }, { id: "brand-new-row", order: 60 }
	];
	assert.deepEqual(T.splitItems(items), {
		general: ["qiao-autostart", "language", "link-opening", "performance-usage", "brand-new-row"],
		// dsh 的明暗三方块和字号组由本插件的行代替，哪页都不画
		appearance: ["qiao-theme-mode", "qiao-font-size", "qiao-ui-zoom", "qiao-backdrop", "qiao-fonts"],
		// dsh 的工作步骤展示（transcript-view）由本插件的四档（qiao-transcript-view）代替
		chat: ["qiao-transcript-view", "developer-tools", "composer-enter", "qiao-suggest", "qiao-kb-save-nudge", "qiao-heatmap"],
		// 快捷键页整页由本插件自己画（ShortcutsPage），dsh 的「编辑快捷键」那一行不画
		shortcuts: [],
		privacy: ["permission", "qiao-improve"]
	});
});

test("菜单右侧标签：字符串默认 info，对象带 tone，函数随语言变；空的、坏的当没有", () => {
	assert.deepEqual(T.resolveBadge("Beta"), { text: "Beta", tone: "info" });
	assert.deepEqual(T.resolveBadge({ text: "New", tone: "ok" }), { text: "New", tone: "ok" });
	assert.deepEqual(T.resolveBadge(() => ({ text: "新", tone: "nope" })), { text: "新", tone: "info" });
	for (const bad of [undefined, null, "", {}, { text: "" }, () => null, 3]) assert.equal(T.resolveBadge(bad), null);
	const slots = { entries: () => [
		{ options: { id: "a", order: 1, label: "甲", badge: { text: "Beta", tone: "info" } } },
		{ options: { id: "b", order: 2, label: "乙" } }
	] };
	assert.deepEqual(T.listEntries(slots, "settings.section", true), [
		{ id: "a", order: 1, label: "甲", badge: { text: "Beta", tone: "info" } },
		{ id: "b", order: 2, label: "乙" }
	]);
});

test("登记表投影：按 order 排，同 id 只留第一条，label 可以是随语言变的函数", () => {
	const slots = { entries: () => [
		{ options: { id: "b", order: 2, label: () => "乙" } },
		{ options: { id: "a", order: 1, label: "甲" } },
		{ options: { id: "b", order: 0, label: "重复" } },
		{ options: { order: 3 } }
	] };
	assert.deepEqual(T.listEntries(slots, "settings.section", true), [{ id: "a", order: 1, label: "甲" }, { id: "b", order: 2, label: "乙" }]);
	assert.deepEqual(T.listEntries(slots, "settings.general.item", false), [{ id: "a", order: 1 }, { id: "b", order: 2 }]);
});

test("⌘,：设置开着时关最上层，别的弹窗开着时不管，否则打开", () => {
	const { instance } = T.createShellStore();
	assert.deepEqual(T.resolveShortcut("dialog", instance), { status: "blocked", reason: "modal" });
	const open = T.resolveShortcut(null, instance);
	assert.equal(open.status, "handled");
	open.run();
	assert.equal(instance.getSnapshot().open, true);
	closed.length = 0;
	T.resolveShortcut("settings", instance, "doc").run();
	assert.deepEqual(closed, ["doc"]);
	assert.deepEqual(T.SHORTCUT_DEFAULTS["desktop:macos"], { code: "Comma", modifiers: ["primary"] });
});

test("主题色：启动时套上存下的（认识的才套），选了以后存到宿主，存不上换回去", async () => {
	attrs.clear();
	attrs.set("data-qu-palette", "cocoa");
	assert.equal(T.applyStoredPalette(fakeDocument, { palette: "ink" }), "ink");
	assert.equal(attrs.get("data-qu-palette"), "ink");
	assert.equal(T.applyStoredPalette(fakeDocument, { palette: "no-such" }), null);
	assert.equal(attrs.get("data-qu-palette"), "ink");
	assert.equal(T.applyStoredPalette(fakeDocument, undefined), null);

	globalThis.document = fakeDocument;
	try {
		const sent = [];
		assert.equal(await T.choosePalette("dusk", async (body) => (sent.push(body), { palette: body.palette })), "dusk");
		assert.deepEqual(sent, [{ op: "palette", palette: "dusk" }]);
		assert.equal(attrs.get("data-qu-palette"), "dusk");
		await assert.rejects(T.choosePalette("ink", async () => { throw new Error("offline"); }));
		assert.equal(attrs.get("data-qu-palette"), "dusk", "存不上时换回原来的");
		assert.equal(T.currentPalette(fakeDocument), "dusk");
	} finally {
		delete globalThis.document;
	}
});

test("引导步骤：点名的优先；空白主会话时按顺序第一个没做完的；DeepSeek 的引导步骤在 Qiao 里不存在", () => {
	const steps = [{ id: "a", order: -1 }, { id: "b", order: 0 }];
	assert.equal(T.pickOnboarding(steps, "b", false, new Set()).id, "b");
	assert.equal(T.pickOnboarding(steps, undefined, true, new Set(["a"])).id, "b");
	assert.equal(T.pickOnboarding(steps, undefined, false, new Set()), undefined);
	assert.equal(T.blankMain({ phase: "ready", byId: {} }), true);
	assert.equal(T.blankMain({ phase: "ready", byId: { s: { retainedBy: { mainView: 1 }, blank: false } } }), false);
	assert.equal(T.blankMain({ phase: "loading", byId: {} }), false);
	// welcome-notice（DeepSeek 预览版须知）和 deepseek-official 是 ui-settings-models 的步骤：那一行关着，步骤就不存在。
	// 要是打开 ui-settings-models，预览版须知会在首次启动时弹出来（Qiao 已不再替它记「已读」），得先重新处理；这里会红。
	assert.match(PATCH, /- id: ui-settings-models\n  disabled: true\n/);
	assert.match(PATCH, /- id: ui-settings-general\n  disabled: true\n/);
	assert.match(PATCH, /- id: qiao-settings\n      name: '\{\{QIAO_PLUGINS\}\}\/dsh-qiao-settings\/index\.js'/);
});

test("文案中英文键一致；样式不靠 :has()，窄窗口有自己的排法", () => {
	for (const dicts of [T.DICTS, T.PAGE_DICTS]) assert.deepEqual(Object.keys(dicts.en).sort(), Object.keys(dicts.zh).sort());
	for (const group of T.GROUPS) assert.ok(T.PAGE_DICTS.zh[`group.${group.id}`], group.id);
	assert.equal(T.GROUPS.filter((g) => g.rest).length, 1);
	// 设置页开着这件事不靠 :has(面板)（qiao-ui 输入框自己规则里的 :has(.qu-input-clear) 不算）
	assert.ok(!/:has\((\[data-shortcut-modal|\.qst)/.test(T.CSS), "Qiao 的 WebKit 上 :has() 不可靠，用挂载时设的属性");
	assert.ok(T.CSS.includes(":root[data-platform=darwin][data-qiao-settings-page] #root{opacity:0}"));
	assert.ok(T.CSS.includes("@media (max-width:767px){"));
	// dsh-qiao-account 的账号按钮按类名后缀 _triggerRow 找这一行
	assert.ok(T.CSS.includes(".qst_triggerRow{"));
});

test("卡片里 dsh 画的行套 qiao-ui 设置行的样子：只认 data-qst-item / data-slot 和结构，不认哈希类名", () => {
	const css = T.CSS;
	const ROW = "[data-qst-item]>[data-slot]>[data-slot-item]>:not(.qu-row):not([data-qst-extra])";
	// 行（.qu-row 那条：最小高 52、左右 16）、文字块、标题、说明、控件，都是 qiao-ui 挑出来换了选择器的
	assert.ok(css.includes(`${ROW}{display: flex;`));
	// 和 .qu-row 一样是 border-box：min-height 52 含 padding，单行行 52 高（没有这条时 dsh 的行是 52 + 20 = 72）
	assert.ok(css.includes(`${ROW}{box-sizing: border-box;}`));
	assert.ok(css.includes(`${ROW}>:first-child>:first-child{font-size: var(--qu-fs-md);`));
	assert.ok(css.includes(`${ROW}>:first-child>:nth-child(2){font-size: var(--qu-fs-sm);`));
	assert.ok(css.includes(`${ROW}>:last-child:not(:first-child){flex: none;`));
	// 行间线：卡片里一行一个 [data-qst-item]，藏起来的不算；同一格里画了几行时也有线，行下另带的一块（主题色卡片）不算
	assert.ok(css.includes("[data-qst-item]:not([hidden])~[data-qst-item]:not([hidden]){border-top: 1px solid var(--qu-border);"));
	assert.ok(css.includes(`${ROW}+:not([data-qst-extra]){border-top: 1px solid var(--qu-border);`));
	assert.ok(css.includes("[data-qst-item]>[data-slot]>[data-slot-item]>.qu-row+:not([data-qst-extra]){border-top: 1px solid var(--qu-border);"));
	// 下拉：Select 的按钮（sm），展开时箭头转过来；快捷键的「查看」是次要按钮
	assert.ok(css.includes('[data-qst-item] button[aria-haspopup="menu"]:not(.qu-btn){appearance: none;'));
	assert.ok(css.includes('[data-qst-item] button[aria-haspopup="menu"]:not(.qu-btn){height: var(--qu-h-sm);'), "下拉和分段、输入框一样是 sm");
	assert.ok(css.includes('[data-qst-item] button[aria-haspopup="menu"]:not(.qu-btn)[aria-expanded="true"]>svg{transform: rotate(180deg);'));
	// dsh 的「编辑快捷键」那一行已由快捷键整页代替（REPLACED_ITEMS），给它按钮套皮的规则也删了
	assert.ok(!css.includes('[data-qst-item="shortcuts"] button'));
	// dsh 的明暗、字号两格不画了，也就没有它们的专用规则；不认 dsh 的哈希类名，也不再手写行的样子
	assert.ok(!css.includes('data-qst-item="font-size"') && !css.includes('data-qst-item="appearance"'));
	assert.ok(!/\[class[*$^]?=/.test(css));
	assert.ok(!/\.qst-item[^s]/.test(css));
});

test("每行左边有图标：按行 id 配，ITEM_PAGES 里各页的行都有，没配的用兜底", () => {
	const css = T.CSS;
	for (const ids of Object.values(T.ITEM_PAGES)) for (const id of ids) assert.ok(T.ROW_ICONS[id], `${id} 没配图标`);
	for (const name of [...Object.values(T.ROW_ICONS), T.ICON_FALLBACK]) assert.ok(SKIN.Icons[name], `qiao-ui 没有图标 ${name}`);
	assert.ok(css.includes('[data-qst-item]{--qst-icon:url("data:image/svg+xml,'));
	assert.ok(css.includes('[data-qst-item][data-qst-item="language"]{--qst-icon:url("data:image/svg+xml,'));
	assert.ok(css.includes('[data-qst-item][data-qst-item="qiao-transcript-view"]>[data-slot]>[data-slot-item]>:nth-child(2){--qst-icon:'));
	// 字体那一格画了五行，第 2–5 行各有图标
	assert.ok(css.includes('[data-qst-item][data-qst-item="qiao-fonts"]>[data-slot]>[data-slot-item]>:nth-child(5){--qst-icon:'));
	// 图标是 qiao-ui 设置行图标那条规则（muted 色，没有底），形状用 mask 画；Qiao 的行和 dsh 的行都有
	const ROW = "[data-qst-item]>[data-slot]>[data-slot-item]>:not(.qu-row):not([data-qst-extra])";
	assert.ok(css.includes(`${ROW}::before{color: var(--qu-muted);`));
	assert.ok(css.includes(`${ROW}::before{content:"";width:18px;height:18px;background-color:currentColor;`));
	assert.ok(css.includes("[data-qst-item]>[data-slot]>[data-slot-item]>.qu-row::before{color: var(--qu-muted);"));
	assert.ok(css.includes("mask:var(--qst-icon) center/16px 16px no-repeat"));
	assert.ok(!/\[data-qst-item\][^{,]*::after/.test(css), "行图标只用一个伪元素，没有方块底");
	assert.ok(!/::before\{[^}]*(background: var\(--qu-fill\)|border-radius)/.test(css), "图标没有底");
});

test("设置页顶部能拖窗口：根节点 data-window-drag-page，左栏顶部和右边大标题那一条 data-window-drag", () => {
	// 页面挂在 #root 外面：外壳 immersiveJS 只认带 data-window-drag-page 的根里的拖动行（immersive_test.go 守着那半边）。
	const src = readFileSync(CLIENT, "utf8");
	assert.match(src, /className: "qst-overlay", role: "presentation", "data-window-drag-page": ""/);
	assert.match(src, /className: "qst-head", "data-window-drag": ""/);
	assert.match(src, /className: "qst-top", "data-window-drag": ""/);
	assert.equal(src.match(/"data-window-drag": ""/g).length, 2);
});

// ── 外观页：界面样式（主题模式 + 主题色卡片、文字大小、界面大小）、字体 ──────────────────────────────
/** 用能画的 react 桩再载一份：createElement 记成 { type, props, children }，hooks 直接取快照。 */
function loadRenderable() {
	let exported;
	const react = {
		createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
		useSyncExternalStore: (_subscribe, get) => get(),
		Fragment: "Fragment"
	};
	const ui = {
		...uiStub,
		SettingsRow: "SettingsRow", Select: "Select", PaletteCards: "PaletteCards", Input: "Input",
		Icons: { Sun: "Sun", Moon: "Moon", Laptop: "Laptop" }
	};
	const stubRequire = (name) => (name === "react" ? react : name === "dsh-qiao-ui" ? ui : name === "@deepseek-ai/dsh-client-ui-primitives" ? primStub : {});
	const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
	new Function("window", readFileSync(CLIENT, "utf8"))(window);
	return exported.__test;
}
const R = loadRenderable();
const t = (key) => key;
/** 假的 dsh theme 服务：记下写入，快照跟着变。 */
function fakeTheme(snapshot) {
	const calls = [];
	let snap = { preference: "system", fontSizes: { text: 14, code: 11, terminal: 13 }, fontFamilies: { text: "", code: "", terminal: "" }, ...snapshot };
	return {
		calls,
		getTheme: () => snap,
		setTheme: (id) => { calls.push(["setTheme", id]); snap = { ...snap, preference: id }; },
		setFontSize: (role, px) => { calls.push(["setFontSize", role, px]); snap = { ...snap, fontSizes: { ...snap.fontSizes, [role]: px } }; },
		setFontFamily: (role, value) => { calls.push(["setFontFamily", role, value]); snap = { ...snap, fontFamilies: { ...snap.fontFamilies, [role]: value } }; }
	};
}
const sourceOf = (theme) => ({ getSnapshot: () => theme.getTheme(), subscribe: () => () => {} });

test("外观页：两张带小节标题的卡片（界面样式：主题模式、文字大小、界面大小；字体），dsh 的明暗、字号格不画", () => {
	assert.deepEqual(T.REPLACED_ITEMS, ["appearance", "font-size", "shortcuts", "transcript-view"]);
	assert.deepEqual(T.appearanceGroups(["qiao-theme-mode", "qiao-font-size", "qiao-ui-zoom", "qiao-backdrop", "qiao-fonts"]), [
		{ id: "style", ids: ["qiao-theme-mode", "qiao-font-size", "qiao-ui-zoom", "qiao-backdrop"] },
		{ id: "fonts", ids: ["qiao-fonts"] }
	]);
	// 界面大小（只在外壳里有）不在时卡片照样在；只有字体时只有一张
	assert.deepEqual(T.appearanceGroups(["qiao-fonts"]), [{ id: "fonts", ids: ["qiao-fonts"] }]);
	for (const key of ["appearance.style", "appearance.fonts", "themeMode.title", "themeMode.desc", "fontSize.title", "fontSize.desc"]) assert.ok(T.PAGE_DICTS.zh[key], key);
	assert.equal(T.PAGE_DICTS.zh["appearance.style"], "界面样式");
	assert.equal(T.PAGE_DICTS.zh["themeMode.desc"], "选择 Qiao 的界面主题和明暗模式");
	assert.equal(T.PAGE_DICTS.zh["fontSize.desc"], "调整对话内容和输入框的字号");
	// 小节标题是 qiao-ui 的（SettingsGroup strong → SectionTitle），不在插件里写样子
	assert.ok(!T.CSS.includes("qu-settings-title") && !T.CSS.includes("qst-titled"));
	assert.ok(readFileSync(CLIENT, "utf8").includes('h(ui.SettingsGroup, { className: "qst-card", title, strong: true }'));
	assert.ok(T.CSS.includes(".qst-extra{padding:0 16px 16px 46px}"));
});

test("主题模式：一行（标题 + 一句说明 + 带图标的下拉），选了写进 dsh 的 theme.setTheme；下面一排主题色卡片", () => {
	const theme = fakeTheme({ preference: "dark" });
	const tree = R.ThemeModeRow({ t, source: sourceOf(theme), theme });
	assert.equal(tree.type, "Fragment");
	const [row, extra] = tree.children;
	assert.equal(row.type, "SettingsRow");
	assert.equal(row.props.title, "themeMode.title");
	assert.equal(row.props.desc, "themeMode.desc");
	const select = row.props.control;
	assert.equal(select.type, "Select");
	assert.equal(select.props.size, "sm");
	assert.equal(select.props.value, "dark");
	assert.deepEqual(select.props.options.map((o) => [o.value, o.icon?.type]), [["light", "Sun"], ["dark", "Moon"], ["system", "Laptop"]]);
	select.props.onChange("light");
	select.props.onChange("light");
	select.props.onChange("sepia");
	assert.deepEqual(theme.calls, [["setTheme", "light"]], "没变、不认识的值不写");
	// 主题色卡片：行下另带的一块（不算一行），qiao-ui PaletteCards
	assert.equal(extra.props["data-qst-extra"], "");
	const cards = extra.children[0];
	assert.equal(cards.type, "PaletteCards");
	assert.equal(cards.props.value, "cocoa");
	assert.equal(typeof cards.props.onChange, "function");
});

test("主题色存到外壳（整台电脑一份）：发 qiao:palette:<key>，等 get 读到这个值；没有外壳、外壳不认、超时都算失败", async () => {
	const sent = [];
	let stored = "cocoa";
	const shell = (message) => {
		sent.push(message);
		const key = message.slice("qiao:palette:".length);
		if (["cocoa", "dusk", "ink"].includes(key)) setTimeout(() => { stored = key; }, 5);
		return true;
	};
	const read = async () => ({ palette: stored });
	const wait = (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 5)));
	assert.deepEqual(await T.savePaletteViaShell({ op: "palette", palette: "dusk" }, { send: shell, read, wait }), { palette: "dusk" });
	assert.deepEqual(sent, ["qiao:palette:dusk"]);
	await assert.rejects(T.savePaletteViaShell({ palette: "nope" }, { send: shell, read, wait, timeoutMs: 30 }), /did not save/);
	await assert.rejects(T.savePaletteViaShell({ palette: "ink" }, { send: () => false, read, wait }), /no Qiao shell/);
	// 读失败（接口一时不通）不算结果，接着等
	let flaky = 0;
	const readFlaky = async () => { if (flaky++ < 2) throw new Error("down"); return { palette: stored }; };
	assert.deepEqual(await T.savePaletteViaShell({ palette: "ink" }, { send: shell, read: readFlaky, wait }), { palette: "ink" });
	// 主题色卡片选了走的就是这个（choosePalette 的默认保存）
	const theme = fakeTheme({});
	const cards = R.ThemeModeRow({ t, source: sourceOf(theme), theme }).children[1].children[0];
	assert.equal(typeof cards.props.onChange, "function");
	assert.ok(readFileSync(CLIENT, "utf8").includes("async function choosePalette(palette, postImpl = savePaletteViaShell)"));
});

test("文字大小：下拉档位（小 / 中 / 大 / 特大），当前值不在档位里时多一项「自定义（N px）」选中它；写进 dsh 的 setFontSize", () => {
	const label = (key) => (key === "size.custom" ? "自定义（{n} px）" : key);
	assert.deepEqual(T.fontSizeOptions("text", 14, label), [
		{ value: "13", label: "size.small" }, { value: "14", label: "size.medium" }, { value: "16", label: "size.large" }, { value: "18", label: "size.xlarge" }
	]);
	// 用户以前调成 15：按大小插在中和大之间，原值不丢
	assert.deepEqual(T.fontSizeOptions("text", 15, label).map((o) => [o.value, o.label]), [
		["13", "size.small"], ["14", "size.medium"], ["15", "自定义（15 px）"], ["16", "size.large"], ["18", "size.xlarge"]
	]);
	assert.equal(T.fontSizeOptions("text", 22, label).at(-1).value, "22");
	// 档位都在 dsh 的范围里，「中」是 dsh 的默认值
	for (const [role, tiers] of Object.entries(T.FONT_TIERS)) {
		for (const px of tiers) assert.ok(px >= T.FONT_SPECS[role].min && px <= T.FONT_SPECS[role].max, `${role} ${px}`);
	}
	assert.deepEqual([T.FONT_TIERS.text[1], T.FONT_TIERS.code[1], T.FONT_TIERS.terminal[1]], [14, 11, 13]);
	const theme = fakeTheme({ fontSizes: { text: 15, code: 11, terminal: 13 } });
	const row = R.FontSizeRow({ t, source: sourceOf(theme), theme });
	assert.equal(row.props.title, "fontSize.title");
	assert.equal(row.props.desc, "fontSize.desc");
	const select = row.props.control.type(row.props.control.props);
	assert.equal(select.type, "Select");
	assert.equal(select.props.size, "sm");
	assert.equal(select.props.value, "15");
	assert.ok(select.props.options.some((o) => o.value === "15"));
	select.props.onChange("16");
	select.props.onChange("16");
	select.props.onChange("99");
	assert.deepEqual(theme.calls, [["setFontSize", "text", 16]], "没变、超出 dsh 范围的不写");
});

test("字体：dsh 字号组展开后的五行都保留（正文 / 代码 / 终端字体是输入框，代码 / 终端字号是下拉），写进 dsh", () => {
	const theme = fakeTheme({ fontFamilies: { text: "", code: "JetBrains Mono", terminal: "" }, fontSizes: { text: 14, code: 12, terminal: 17 } });
	const tree = R.FontsRows({ t, source: sourceOf(theme), theme });
	const rows = tree.children;
	assert.deepEqual(rows.map((r) => r.props.title), ["fonts.text.title", "fonts.code.title", "fonts.codeSize.title", "fonts.terminal.title", "fonts.terminalSize.title"]);
	for (const r of rows) assert.ok(r.props.desc && !r.props.desc.includes("\n"));
	const render = (el) => el.type(el.props);
	// 字体输入框（qiao-ui Input sm）：显示 dsh 的当前值，离开时写入（去掉首尾空白）
	const codeFont = render(rows[1].props.control);
	assert.equal(codeFont.type, "Input");
	assert.equal(codeFont.props.size, "sm");
	assert.equal(codeFont.props.defaultValue, "JetBrains Mono");
	codeFont.props.onBlur({ currentTarget: { value: "  Fira Code " } });
	// 终端字号 17 不在档位里：自定义项
	const termSize = render(rows[4].props.control);
	assert.equal(termSize.type, "Select");
	assert.equal(termSize.props.value, "17");
	assert.ok(termSize.props.options.some((o) => o.value === "17"));
	termSize.props.onChange("14");
	assert.deepEqual(theme.calls, [["setFontFamily", "code", "Fira Code"], ["setFontSize", "terminal", 14]]);
});

test("主题色快速连选 A、B：A 存失败不回滚已经换上、存好的 B；只有最后一次的失败才回滚", async () => {
	globalThis.document = fakeDocument;
	try {
		attrs.set("data-qu-palette", "cocoa");
		let failA;
		const a = T.choosePalette("dusk", () => new Promise((_, reject) => { failA = reject; }));
		const b = T.choosePalette("ink", async () => ({ palette: "ink" }));
		assert.equal(await b, "ink");
		failA(new Error("offline"));
		await assert.rejects(a);
		assert.equal(attrs.get("data-qu-palette"), "ink", "前一次失败不盖掉后一次");
		// 最后一次失败：照旧换回它之前的颜色
		await assert.rejects(T.choosePalette("dusk", async () => { throw new Error("offline"); }));
		assert.equal(attrs.get("data-qu-palette"), "ink");
	} finally {
		delete globalThis.document;
	}
});

test("主题色回滚到宿主里最后存成功的那个：A、B 都失败回到初始；A 失败 B 成功停在 B；A 成功 B 失败回到 A", async () => {
	globalThis.document = fakeDocument;
	const deferred = () => {
		let resolve, reject;
		const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
		return { promise, resolve, reject, post: () => promise };
	};
	const start = () => {
		T.resetPaletteState();
		attrs.set("data-qu-palette", "cocoa");
	};
	try {
		// A、B 都失败（宿主不可达，连点两下）：回到启动时的 cocoa，不停在 dusk
		start();
		let a = deferred(), b = deferred();
		let pa = T.choosePalette("dusk", a.post), pb = T.choosePalette("ink", b.post);
		a.reject(new Error("offline"));
		await assert.rejects(pa);
		b.reject(new Error("offline"));
		await assert.rejects(pb);
		assert.equal(attrs.get("data-qu-palette"), "cocoa");
		// B 先失败、A 后失败：一样回到 cocoa
		start();
		a = deferred(); b = deferred();
		pa = T.choosePalette("dusk", a.post); pb = T.choosePalette("ink", b.post);
		b.reject(new Error("offline"));
		await assert.rejects(pb);
		a.reject(new Error("offline"));
		await assert.rejects(pa);
		assert.equal(attrs.get("data-qu-palette"), "cocoa");
		// A 失败、B 成功：停在 B
		start();
		a = deferred(); b = deferred();
		pa = T.choosePalette("dusk", a.post); pb = T.choosePalette("ink", b.post);
		a.reject(new Error("offline"));
		await assert.rejects(pa);
		b.resolve({ palette: "ink" });
		assert.equal(await pb, "ink");
		assert.equal(attrs.get("data-qu-palette"), "ink");
		// A 成功、B 失败：回到 A
		start();
		a = deferred(); b = deferred();
		pa = T.choosePalette("dusk", a.post); pb = T.choosePalette("ink", b.post);
		a.resolve({ palette: "dusk" });
		assert.equal(await pa, "dusk");
		b.reject(new Error("offline"));
		await assert.rejects(pb);
		assert.equal(attrs.get("data-qu-palette"), "dusk");
		// B 先失败、A 后成功：宿主存的是 A，界面也换成 A
		start();
		a = deferred(); b = deferred();
		pa = T.choosePalette("dusk", a.post); pb = T.choosePalette("ink", b.post);
		b.reject(new Error("offline"));
		await assert.rejects(pb);
		assert.equal(attrs.get("data-qu-palette"), "cocoa");
		a.resolve({ palette: "dusk" });
		await pa;
		assert.equal(attrs.get("data-qu-palette"), "dusk");
		// 宿主注入过颜色时，「初始」按它算
		T.resetPaletteState();
		attrs.set("data-qu-palette", "cocoa");
		globalThis.__QIAO_SETTINGS__ = { palette: "ink" };
		await assert.rejects(T.choosePalette("dusk", async () => { throw new Error("offline"); }));
		assert.equal(attrs.get("data-qu-palette"), "ink");
	} finally {
		delete globalThis.__QIAO_SETTINGS__;
		delete globalThis.document;
		T.resetPaletteState();
	}
});

test("分区自带、和页面大标题同名的标题藏起来：只看第一个标题，按文字比；换了页面标题就摘掉标记", () => {
	const el = (tag, text) => {
		const attrs = new Map();
		return { tagName: tag, textContent: text, hasAttribute: (k) => attrs.has(k), setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k), attrs };
	};
	const h2 = el("H2", " Agent 预设 ");
	const h3 = el("H3", "内置");
	const root = {
		querySelector: () => h2,
		querySelectorAll: () => [h2, h3].filter((x) => x.attrs.has("data-qst-dup-title"))
	};
	assert.equal(T.markDuplicateTitle(root, "Agent 预设"), h2);
	assert.ok(h2.attrs.has("data-qst-dup-title"));
	assert.ok(!h3.attrs.has("data-qst-dup-title"));
	assert.equal(T.markDuplicateTitle(root, "关于 Qiao"), null);
	assert.ok(!h2.attrs.has("data-qst-dup-title"));
	assert.equal(T.markDuplicateTitle({ querySelector: () => null, querySelectorAll: () => [] }, "账号"), null);
	assert.ok(T.CSS.includes("[data-qst-dup-title]{display:none}"));
});

test("Agent 预设页排成设置行：小节标题 + 一张卡、一个模式一行，只在设置页这个分区里", () => {
	const css = T.CSS;
	const P = '.qst-body[data-qst-section="agent-presets"]>[data-slot]>section';
	const CARD = `${P} li[data-agent-preset-id]`;
	assert.ok(css.includes(`${P}>section>h3{flex: 1;`) && css.includes(`${P}>section>h3{letter-spacing:normal;text-transform:none}`), "「内置」「自定义」是 qiao-ui 小节标题（section-title）");
	assert.ok(css.includes(`${P}>section>ul{grid-template-columns:minmax(0,1fr);gap:0}`) && css.includes(`${P}>section>ul{border: 1px solid var(--qu-border);`), "列表是一张卡（settings-box），一列");
	assert.ok(css.includes(`${CARD}{display: flex;`) && /li\[data-agent-preset-id\]\{[^}]*min-height: \d+px;/.test(css), "每个模式是 SettingsRow");
	assert.ok(css.includes(`${CARD}:not([data-qiao-moved])~li[data-agent-preset-id]{border-top: 1px solid var(--qu-border);}`), "行间线：上面还有没藏起来的行");
	assert.ok(css.includes(`${CARD}{flex-direction:row;border:0;`), "dsh 的卡片框去掉");
	assert.ok(css.includes(`${CARD}>button[aria-pressed="true"]::after{border-color:var(--qu-primary);`), "选中 = 单选点");
	assert.ok(css.includes(`${CARD}>button>span:first-child>code{display:none}`), "英文 id 不显示");
	assert.ok(css.includes(`${CARD}>button>span:nth-child(2){font-size: var(--qu-fs-sm);`), "说明是行说明");
	assert.ok(css.includes(`${CARD}>div{flex: none;`), "右边按钮是行控件");
	assert.ok(css.includes(`${CARD}>button>span:first-child>span:first-child>span:last-child:not(:first-child){display: inline-flex;`), "标签是 qiao-ui Tag");
	assert.ok(css.includes(`${CARD} [data-qiao-tag]::after{display: inline-flex;`), "「适合高级用户」也是 Tag");
	assert.ok(css.includes(`${CARD}>button:not([aria-pressed="true"])>span:first-child>span:first-child>span:last-child:not(:first-child){display:none}`), "「内置 / 自定义」标签不显示，只留「新任务默认」");
	assert.ok(css.includes(`${CARD}>div>div>button{appearance: none;`), "模式说明 / 如何使用是 qiao-ui 按钮");
	assert.ok(css.includes(`${P}>section>button{appearance: none;`), "创建按钮是 qiao-ui 按钮");
	assert.ok(!css.includes(`${CARD}{border: 1px solid var(--qu-border);`), "不再是一张张 Card");
	// 只在这个分区：所有预设规则都以设置页的分区开头
	for (const rule of css.split("}")) if (rule.includes("data-agent-preset-id")) assert.ok(rule.trimStart().replace(/^@media[^{]*\{/, "").startsWith('.qst-body[data-qst-section="agent-presets"]'), rule.slice(0, 80));
});

test("设置页真的渲染一遍（hooks 照调用顺序跑）：渲染时不抛错，各页都有 data-qst-section，顶部两处能拖窗口", () => {
	let exported;
	const react = {
		createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
		useSyncExternalStore: (_subscribe, get) => get(),
		useState: (init) => [typeof init === "function" ? init() : init, () => {}],
		useRef: (value) => ({ current: value }),
		useId: () => "id",
		useEffect: () => {},
		useLayoutEffect: () => {},
		useMemo: (fn) => fn(),
		useCallback: (fn) => fn,
		Fragment: "Fragment"
	};
	const reactDom = { createPortal: (node) => node };
	const ui = { ...uiStub, Button: "Button", SearchInput: "SearchInput", Tag: "Tag", Icons: {} };
	const stubRequire = (name) => (name === "react" ? react : name === "react-dom" ? reactDom : name === "dsh-qiao-ui" ? ui : name === "@deepseek-ai/dsh-client-ui-primitives" ? primStub : {});
	const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
	new Function("window", readFileSync(CLIENT, "utf8"))(window);
	const { SettingsPage } = exported.__test;
	const rows = [{ id: "general", order: 0, label: "通用" }, { id: "agent-presets", order: 20, label: "Agent 预设" }];
	const renderSlot = (name, props, opts) => ({ type: "slot", props: { name, ...props, opts }, children: [] });
	const pageT = (key) => key;
	globalThis.document = { body: "BODY" };
	try {
		for (const activeId of [void 0, "agent-presets"]) {
			const page = SettingsPage({ rows, renderSlot, activeId, onSelect: () => {}, onClose: () => {}, pageT });
			const all = [];
			const walk = (n) => { if (n && typeof n === "object") { all.push(n); for (const c of n.children ?? []) walk(c); } };
			walk(page);
			assert.equal(page.props["data-window-drag-page"], "");
			assert.equal(all.filter((n) => n.props?.["data-window-drag"] === "").length, 2);
			const body = all.find((n) => n.props?.className === "qst-body");
			assert.equal(body.props["data-qst-section"], activeId ?? "general");
		}
	} finally {
		delete globalThis.document;
	}
});

test("设置行的说明每条一句、一行内（中文 ≤ 25 字），不写积分数：Qiao 各插件画的行", () => {
	const plugin = (name) => readFileSync(join(ROOT, "internal/app/plugins", name, "client.js"), "utf8");
	const zh = [
		T.DICTS.zh["developerTools.description"],
		...Object.entries(T.PAGE_DICTS.zh).filter(([key]) => /desc$/.test(key)).map(([, value]) => value),
		plugin("dsh-qiao-suggest").match(/zh: \{[\s\S]*?description: "([^"]+)"/)[1],
		plugin("dsh-qiao-heatmap").match(/zh: \{[\s\S]*?description: "([^"]+)"/)[1],
		plugin("dsh-qiao-backup").match(/backupHow: "([^"]+)"/)[1],
		plugin("dsh-qiao-backup").match(/restoreHow: "([^"]+)"/)[1]
	];
	for (const text of zh) {
		assert.ok(text.length <= 25, text);
		assert.equal(text.replace(/。$/, "").split(/[。；]/).length, 1, `只一句：${text}`);
		assert.doesNotMatch(text, /\d\s*(积分|点)/, `不写具体积分数：${text}`);
		assert.doesNotMatch(text, /。$/, `说明末尾不带句号：${text}`);
	}
});

test("有说明的行：左边图标对着标题那一行（qiao-ui settings-row-icon withDesc）；预设页单选点同一个偏移、卡框是 settings-box", () => {
	const css = T.CSS;
	const ROW = "[data-qst-item]>[data-slot]>[data-slot-item]>:not(.qu-row):not([data-qst-extra])";
	assert.ok(css.includes(`${ROW}:has(>:first-child>:nth-child(2))::before{align-self: flex-start;`));
	assert.ok(css.includes("[data-qst-item]>[data-slot]>[data-slot-item]>.qu-row:has(>:first-child>:nth-child(2))::before{align-self: flex-start;"));
	assert.ok(css.includes("margin-top: calc((var(--qu-row-title-lh) - 18px) / 2)"));
	assert.ok(css.includes("align-self:start;margin-top:calc((var(--qu-row-title-lh) - 16px) / 2)"), "单选点用同一个行高变量");
	assert.ok(!css.includes("grid-row:1/3;align-self:center"));
	const LIST = '.qst-body[data-qst-section="agent-presets"]>[data-slot]>section>section>ul';
	assert.ok(css.includes(`${LIST}{border: 1px solid var(--qu-border);`), "卡框来自 qiao-ui settings-box");
	assert.ok(!css.includes("border-radius:var(--qu-r-xl);background:var(--qu-surface);overflow:hidden"));
});

test("快捷键页：按分组排（常用、会话、界面与布局、项目与文件、浏览器与终端、其他，再是只读的输入 / 菜单 / 审批），搜索只留匹配的行", () => {
	const row = (id, label, keys = ["⌘", "K"]) => ({ id, label, aliases: [], keys, aria: keys.join("+"), binding: keys.length ? {} : null, modified: false });
	const catalog = [
		row("session.new", "新会话"), row("settings.open", "打开设置", ["⌘", ","]), row("sidebar.left.toggle", "左侧栏"),
		row("workspace.files", "文件"), row("terminal.new", "新终端"), row("zzz.plugin", "插件命令", []), row("shortcuts.open", "快捷键速查", ["⌘", "/"])
	];
	const fixed = [{ id: "fixed.move", label: "移动菜单选择", keys: ["↑", "↓"], group: "menus" }, { id: "response.stop", label: "停止", keys: ["Esc"], group: "input" }];
	const sections = T.shortcutSections(catalog, fixed, "");
	assert.deepEqual(sections.map((s) => [s.id, s.editable, s.rows.map((r) => r.id)]), [
		["general", true, ["shortcuts.open", "settings.open"]],
		["session", true, ["session.new"]],
		["layout", true, ["sidebar.left.toggle"]],
		["workspace", true, ["workspace.files"]],
		["tools", true, ["terminal.new"]],
		["other", true, ["zzz.plugin"]],
		["input", false, ["response.stop"]],
		["menus", false, ["fixed.move"]]
	]);
	// 按名字、按键都能搜；搜不到时一个分组都没有
	assert.deepEqual(T.shortcutSections(catalog, fixed, "设置").flatMap((s) => s.rows.map((r) => r.id)), ["settings.open"]);
	assert.deepEqual(T.shortcutSections(catalog, fixed, "⌘/").flatMap((s) => s.rows.map((r) => r.id)), ["shortcuts.open"]);
	assert.deepEqual(T.shortcutSections(catalog, fixed, "没有这个"), []);
	// 已自定义的条数：当前 runtime:platform 档里写了几条
	assert.equal(T.customizedCount({ document: { profiles: { "web:macos": { a: 1, b: 2 }, "desktop:macos": { c: 3 } } } }, "web", "macos"), 2);
	assert.equal(T.customizedCount({ document: { profiles: {} } }, "web", "macos"), 0);
	// 保存失败的说明用 dsh 的词典
	const st = (key, vars) => (vars ? `${key}:${JSON.stringify(vars)}` : key);
	assert.equal(T.shortcutFailure({ status: "conflict", conflicts: ["session.new"] }, catalog, st, "web"), 'conflict:{"commands":"新会话"}');
	assert.equal(T.shortcutFailure({ status: "write-failed" }, catalog, st, "web"), "write-failed");
	assert.equal(T.shortcutFailure({ status: "rejected", issue: "reserved" }, catalog, st, "web"), "reserved");
});

test("快捷键页真的渲染一遍：搜索卡 + 各分组卡；改过的行有恢复默认，没键的行显示「暂无快捷键」", () => {
	let exported;
	const react = {
		createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
		useSyncExternalStore: (_subscribe, get) => get(),
		useState: (init) => [typeof init === "function" ? init() : init, () => {}],
		useRef: (value) => ({ current: value }),
		useId: () => "id",
		useEffect: () => {},
		useLayoutEffect: () => {},
		useMemo: (fn) => fn(),
		useCallback: (fn) => fn,
		Fragment: "Fragment"
	};
	const ui = { ...uiStub, Button: "Button", SearchInput: "SearchInput", SettingsGroup: "SettingsGroup", SettingsRow: "SettingsRow", IconButton: "IconButton", Kbd: "Kbd", ConfirmDialog: "ConfirmDialog", Icons: {}, toast: () => {} };
	const stubRequire = (name) => (name === "react" ? react : name === "dsh-qiao-ui" ? ui : name === "@deepseek-ai/dsh-client-ui-primitives" ? primStub : {});
	const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
	new Function("window", readFileSync(CLIENT, "utf8"))(window);
	const { ShortcutsPage } = exported.__test;
	const obs = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} });
	const svc = {
		runtime: "web", platform: "macos",
		catalog: obs([
			{ id: "settings.open", label: "打开设置", aliases: [], keys: ["⌘", ","], binding: {}, modified: true },
			{ id: "session.new", label: "新会话", aliases: [], keys: [], binding: null, modified: false }
		]),
		fixedCatalog: obs([{ id: "fixed.select", label: "选择菜单项", keys: ["Enter"], group: "menus" }]),
		config: obs({ status: "ready", revision: 1, document: { profiles: { "web:macos": { "settings.open": {} } } } }),
		describeBinding: () => ({ keys: [], issue: null, conflicts: [] }), edit: async () => ({ status: "saved" }), recording: async () => {}
	};
	const st = (key) => `st:${key}`;
	const pageT = (key, vars) => (vars ? `${key}:${vars.total}/${vars.custom}` : key);
	const tree = ShortcutsPage({ svc, st, pageT, checkQuick: () => false });
	const all = [];
	const walk = (n) => { if (n && typeof n === "object") { all.push(n); for (const c of n.children ?? []) walk(c); if (n.props?.control) walk(n.props.control); } };
	walk(tree);
	// 组件是函数时（行），再展开一层
	const expand = (n) => (typeof n.type === "function" ? n.type(n.props) : n);
	const groups = all.filter((n) => n.type === "SettingsGroup");
	assert.equal(groups.length, 4, "搜索卡 + 常用 + 会话 + 菜单");
	assert.deepEqual(groups.slice(1).map((g) => g.props.title), ["shortcuts.group.general", "shortcuts.group.session", "st:menus"]);
	const search = all.find((n) => n.type === "SettingsRow");
	assert.equal(search.props.desc, "shortcuts.count:2/1");
	const rows = all.filter((n) => typeof n.type === "function").map(expand);
	const flat = [];
	const walk2 = (n) => { if (n && typeof n === "object") { flat.push(n); for (const c of n.children ?? []) walk2(c); if (n.props?.control) walk2(n.props.control); } };
	rows.forEach(walk2);
	const labels = flat.filter((n) => n.type === "IconButton").map((n) => n.props.label);
	assert.ok(labels.includes("st:reset"), "改过的行有恢复默认");
	assert.ok(labels.includes("st:clear"), "有键的行能移除");
	assert.ok(flat.some((n) => n.props?.className === "qst-unbound"), "没键的行显示暂无快捷键");

	// 打开这页：先让外壳重看一遍（check），再读；外壳写回要一会儿，过一下再读一次
	const calls = [];
	const effects = [];
	const saved = react.useEffect;
	react.useEffect = (fn) => effects.push(fn);
	ShortcutsPage({ svc, st, pageT, checkQuick: () => (calls.push("check"), true), readQuick: async () => (calls.push("read"), { available: false }), wait: async () => calls.push("wait") });
	react.useEffect = saved;
	effects.forEach((fn) => fn());
	return new Promise((resolve) => setTimeout(resolve, 10)).then(() => {
		assert.deepEqual(calls, ["check", "read", "wait", "read"]);
	});
});

/** 用假的 react 画一次组件；effects 收下副作用。 */
const loadShortcuts = (toasts = []) => {
	let exported;
	const states = [];
	let at = 0;
	const react = {
		createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
		useSyncExternalStore: (_s, get) => get(),
		useState: (init) => { const i = at++; if (!(i in states)) states[i] = typeof init === "function" ? init() : init; return [states[i], (v) => { states[i] = typeof v === "function" ? v(states[i]) : v; }]; },
		useRef: (value) => ({ current: value }), useId: () => "id", useEffect: () => {}, useLayoutEffect: () => {}, useMemo: (fn) => fn(), useCallback: (fn) => fn, Fragment: "Fragment"
	};
	const ui = { ...uiStub, Button: "Button", SearchInput: "SearchInput", SettingsGroup: "SettingsGroup", SettingsRow: "SettingsRow", IconButton: "IconButton", Kbd: "Kbd", ConfirmDialog: "ConfirmDialog", Icons: {}, toast: (text) => toasts.push(text) };
	const stubRequire = (name) => (name === "react" ? react : name === "dsh-qiao-ui" ? ui : name === "@deepseek-ai/dsh-client-ui-primitives" ? primStub : {});
	new Function("window", readFileSync(CLIENT, "utf8"))({ __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } });
	return { T: exported.__test, states, draw: (fn) => { at = 0; return fn(); } };
};
const nodesOf = (tree) => { const out = []; const walk = (n) => { if (n && typeof n === "object") { out.push(n); for (const c of n.children ?? []) walk(c); if (n.props?.control) walk(n.props.control); } }; walk(tree); return out; };
const still = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} });

test("录键按钮：点一下把焦点要回来（WebKit 里鼠标点按钮不给焦点，没焦点按什么都不录）", () => {
	const svc = { runtime: "web", platform: "macos", config: still({ status: "ready", revision: 1, document: { profiles: {} } }), describeBinding: () => ({ keys: [], issue: null, conflicts: [] }), recording: async () => {} };
	const { T: X, draw } = loadShortcuts();
	for (const tree of [
		draw(() => X.ShortcutRecorder({ target: { id: "a", label: "A" }, svc, st: (k) => k, rows: [], onDone: () => {} })),
		loadShortcuts().T.QuickKeyRecorder({ pageT: (k) => k, st: (k) => k, onPick: () => {}, onDone: () => {}, busy: false })
	]) {
		const button = nodesOf(tree).find((n) => n.props?.className === "qst-record");
		let focused = 0;
		button.props.onClick({ currentTarget: { focus: () => { focused += 1; } } });
		assert.equal(focused, 1);
	}
	assert.match(T.CSS, /\.qst-record:focus\{outline:/);
});

test("恢复全部默认：只改过快捷输入的键也能点，点了换回默认；都没改过是灰的", async () => {
	const edits = [], saves = [];
	const svc = { runtime: "web", platform: "macos", catalog: still([]), fixedCatalog: still([]), config: still({ status: "ready", revision: 7, document: { profiles: {} } }), describeBinding: () => ({ keys: [], conflicts: [] }), edit: async (...a) => (edits.push(a), { status: "saved" }), recording: async () => {} };
	const { T: X, states, draw } = loadShortcuts();
	const page = () => draw(() => X.ShortcutsPage({ svc, st: (k) => k, pageT: (k, v) => (v ? `${v.total}/${v.custom}` : k), checkQuick: () => false, saveQuick: async (v) => (saves.push(v), { available: true, key: "Fn", default: "Fn", source: "default" }) }));
	const reset = (tree) => nodesOf(tree).find((n) => n.type === "Button" && n.children.includes("reset-all"));
	assert.equal(reset(page()).props.disabled, true);
	const quickAt = states.length - 1;
	states[quickAt] = { available: true, key: "Cmd+K", default: "Fn", source: "user" };
	assert.equal(reset(page()).props.disabled, false);
	assert.equal(nodesOf(page()).find((n) => n.type === "SettingsRow").props.desc, "1/1");
	reset(page()).props.onClick();
	await nodesOf(page()).find((n) => n.type === "ConfirmDialog").props.onConfirm();
	assert.deepEqual([saves, edits.length], [["default"], 0]);
	assert.equal(reset(page()).props.disabled, true);
});

test("快捷键存到宿主：改了才发，启动时那份不重发；没读好不发；没存上说一声、下次再发", async () => {
	const { T: X } = loadShortcuts();
	let now = { status: "loading", document: { schemaVersion: 1, profiles: {} } }, tell;
	const config = { getSnapshot: () => now, subscribe: (fn) => { tell = fn; return () => {}; } };
	const doc = (code) => ({ schemaVersion: 1, profiles: { "web:macos": { "session.new": { code, modifiers: ["meta"] } } } });
	const sent = []; let ok = true, failed = 0;
	X.watchShortcuts(config, { stored: doc("KeyN"), send: async (v) => { if (!ok) throw new Error("no"); sent.push(v); }, failed: () => { failed += 1; } });
	const set = async (value) => { now = value; tell(); await new Promise((r) => setTimeout(r, 0)); };
	await set({ status: "ready", document: doc("KeyN") });
	await set({ status: "unreadable", document: doc("KeyX") });
	assert.equal(sent.length, 0);
	await set({ status: "ready", document: doc("KeyJ") });
	assert.deepEqual(sent, [doc("KeyJ")]);
	ok = false;
	await set({ status: "ready", document: doc("KeyL") });
	assert.equal(failed, 1);
	ok = true;
	await set({ status: "ready", document: doc("KeyL") });
	assert.equal(sent.length, 2);
	await set({ status: "ready", document: { schemaVersion: 1, profiles: {} } });
	assert.deepEqual(sent.at(-1).profiles, {}, "恢复全部默认也要存");
});

test("快捷键页：改键时去搜索先退出改键；配置过期时换成最新 revision 再按一次能存；恢复全部默认用弹确认框时的 revision；单行操作不重入", () => {
	const src = readFileSync(CLIENT, "utf8");
	const page = src.slice(src.indexOf("//#region 快捷键页"), src.indexOf("//#endregion", src.indexOf("//#region 快捷键页")));
	assert.match(page, /onValueChange: \(value\) => \{[\s\S]*?setEditing\(null\);[\s\S]*?setQuery\(value\);/);
	assert.match(page, /if \(stale\) \{[\s\S]*?setRevision\(config\.revision\);[\s\S]*?report\(st\("stale"\)\)/);
	assert.match(page, /setConfirming\(config\.revision\)/);
	assert.match(page, /edit\(\{ type: "reset-all" \}, confirming\)/);
	assert.match(page, /if \(pending\.current\) return;/);
});

test("工作步骤展示四档：简洁 / 标准 / 完全展开是 dsh 原样；详细 = dsh standard + 巧的运行中自动展开（on）", () => {
	T.resetOpenRunningState();
	assert.deepEqual(T.TRANSCRIPT_CHOICES, ["compact", "standard", "detailed", "verbose"]);
	assert.equal(T.currentOpenRunning(), "on", "没设过：默认详细");
	assert.equal(T.transcriptChoice(undefined), "detailed", "dsh 没存过（网页默认 detailed）显示成详细");
	assert.equal(T.transcriptChoice({ transcriptView: "standard" }, "on"), "detailed");
	assert.equal(T.transcriptChoice({ transcriptView: "standard" }, "off"), "standard");
	assert.equal(T.transcriptChoice({ transcriptView: "compact" }, "on"), "compact");
	assert.equal(T.transcriptChoice({ transcriptView: "verbose" }, "on"), "verbose");

	const writes = [];
	const sent = [];
	let value = { transcriptView: "compact" };
	const form = { getSnapshot: () => ({ value }), subscribe: () => () => {}, set: (field, v) => { writes.push([field, v]); value = { ...value, [field]: v }; return Promise.resolve(); } };
	const send = (message) => { sent.push(message); return true; };
	T.chooseTranscript(form, "standard", send);
	assert.deepEqual(writes, [["transcriptView", "standard"]]);
	assert.deepEqual(sent, ["off"]);
	T.chooseTranscript(form, "detailed", send);
	assert.deepEqual(writes, [["transcriptView", "standard"]], "已经是 standard，不再写 dsh");
	assert.deepEqual(sent, ["off", "on"]);
	T.chooseTranscript(form, "verbose", send);
	assert.deepEqual(writes.at(-1), ["transcriptView", "verbose"]);
	T.chooseTranscript(form, "compact", send);
	assert.deepEqual(writes.at(-1), ["transcriptView", "compact"]);
	assert.equal(sent.length, 2, "简洁 / 完全展开不动开关");
	T.chooseTranscript(form, "bogus", send);
	assert.equal(writes.length, 3);
	T.resetOpenRunningState();
});

test("工作步骤展示：外壳存的开关启动就用；dsh 的 detailed（或没存过）只改一次成巧的详细；<html> 属性跟着走", () => {
	globalThis.__QIAO_SETTINGS__ = { stepGroupsOpen: "off" };
	T.resetOpenRunningState();
	assert.equal(T.currentOpenRunning(), "off");
	delete globalThis.__QIAO_SETTINGS__;
	T.resetOpenRunningState();

	const docAttrs = new Map();
	const doc = { documentElement: { setAttribute: (k, v) => docAttrs.set(k, v), removeAttribute: (k) => docAttrs.delete(k) } };
	const listeners = new Set();
	let value = {};
	const writes = [];
	const form = {
		getSnapshot: () => ({ value }),
		subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
		set: (field, v) => { writes.push([field, v]); value = { ...value, [field]: v }; for (const fn of [...listeners]) fn(); return Promise.resolve(); }
	};
	const sent = [];
	const stop = T.watchTranscript(form, { doc, send: (m) => { sent.push(m); return true; } });
	assert.deepEqual(writes, [["transcriptView", "standard"]], "没存过：改成 standard（巧的详细）");
	assert.equal(docAttrs.has(T.OPEN_RUNNING_ATTR), true);
	T.setOpenRunning("off", () => true);
	assert.equal(docAttrs.has(T.OPEN_RUNNING_ATTR), false, "标准：组照 dsh 收着");
	form.set("transcriptView", "detailed");
	assert.deepEqual(writes.at(-1), ["transcriptView", "detailed"], "只改一次：之后不再自动写");
	stop();
	assert.equal(docAttrs.has(T.OPEN_RUNNING_ATTR), false);
	// dsh 拒收：值一直是 detailed，表单再刷新也只写一次。
	value = { transcriptView: "detailed" };
	const refused = [];
	const stuck = { getSnapshot: () => ({ value }), subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); }, set: (field, v) => { refused.push([field, v]); for (const fn of [...listeners]) fn(); return Promise.resolve(false); } };
	const stop2 = T.watchTranscript(stuck, { doc, send: () => true });
	assert.deepEqual(refused, [["transcriptView", "standard"]]);
	stop2();
	T.resetOpenRunningState();
});

test("工作步骤展示那一格能画出来：dsh 的表单是类（subscribe / getSnapshot 用 this），绑好再给 React；完全展开时没有「收起后显示的回复」", () => {
	let exported;
	const react = {
		createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children } }),
		Fragment: "Fragment",
		useCallback: (fn) => fn,
		useSyncExternalStore: (subscribe, get) => { subscribe(() => {})(); return get(); }
	};
	const stubRequire = (name) => (name === "react" ? react : name === "dsh-qiao-ui" ? { ...uiStub, SettingsRow: "SettingsRow", Select: "Select" } : name === "@deepseek-ai/dsh-client-ui-primitives" ? primStub : {});
	new Function("window", readFileSync(CLIENT, "utf8"))({ __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } });
	const C = exported.__test;
	C.resetOpenRunningState();
	class Form {
		constructor(value) { this.store = { value, listeners: new Set() }; }
		getSnapshot() { return { value: this.store.value }; }
		subscribe(listener) { this.store.listeners.add(listener); return () => this.store.listeners.delete(listener); }
		set() { return Promise.resolve(true); }
	}
	const rows = C.TranscriptViewRows({ t: (k) => k, form: new Form({ transcriptView: "standard", foldedReplies: "final" }), send: () => true }).props.children;
	assert.deepEqual(rows.map((r) => r.props.control.props.value), ["detailed", "completion", "final"]);
	assert.deepEqual(rows[0].props.control.props.options.map((o) => o.value), ["compact", "standard", "detailed", "verbose"]);
	const verbose = C.TranscriptViewRows({ t: (k) => k, form: new Form({ transcriptView: "verbose" }), send: () => true }).props.children;
	assert.equal(verbose[2], null);
	assert.ok(!PATCH.match(/^- id: ui-chat$/m), "ui-chat 的设置不能放在启动补丁里（会锁死设置页）");
});

test("debug menu (dev builds): the connection row can be shown as reconnecting / broken and goes back; release builds keep dsh's state", () => {
	let real = "connected";
	const heard = [];
	const state = { getSnapshot: () => real, subscribe: (fn) => (heard.push(fn), () => {}) };
	// 发布版：页面里没有 __qiaoDebug，原样用 dsh 的
	assert.equal(T.debugConnection(state, undefined).source, state);
	const restores = new Map();
	const entries = [];
	const api = {
		register: (scope, make) => (entries.push([scope, make]), () => {}),
		has: (key) => restores.has(key),
		remember: (key, undo) => restores.has(key) || restores.set(key, undo),
		restore: (key) => {
			for (const item of [...restores.keys()].reverse()) if (item === key || item.startsWith(`${key}.`)) {
				const undo = restores.get(item);
				restores.delete(item);
				undo();
			}
		},
	};
	const link = T.debugConnection(state, api);
	let notified = 0;
	link.source.subscribe(() => notified++);
	link.register();
	assert.equal(entries[0][0], "global.network");
	const items = () => entries[0][1]();
	items()[0].run();
	assert.equal(link.source.getSnapshot(), "connecting");
	assert.equal(items()[0].label.startsWith("✓ "), true);
	items()[1].run();
	assert.equal(link.source.getSnapshot(), "disconnected", "one fake state at a time");
	items()[1].run();
	assert.equal(link.source.getSnapshot(), "connected");
	real = "connecting";
	assert.equal(link.source.getSnapshot(), "connecting", "the real state shows through again");
	assert.ok(notified >= 3);
	assert.equal(heard.length, 1, "subscribers still hear dsh's own changes");
});

const quickT = (key, vars) => ({ "quick.rightOption": "右 ⌥", "quick.rightCommand": "右 ⌘", "quick.fn": "Fn", "quick.title": "快捷输入" })[key] ?? (vars ? `${key}:${JSON.stringify(vars)}` : key);

test("快捷输入录键：按下的组合 → 外壳的写法（修饰键 ⌃⌥⇧⌘ 排）；不带修饰、只带 ⇧ 的普通键和不认识的键不算", () => {
	const ev = (code, mods = {}) => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });
	assert.equal(T.quickKeyOf(ev("Space", { altKey: true })), "Option+Space");
	assert.equal(T.quickKeyOf(ev("KeyK", { metaKey: true, shiftKey: true })), "Shift+Cmd+K");
	assert.equal(T.quickKeyOf(ev("Digit2", { ctrlKey: true, metaKey: true })), "Ctrl+Cmd+2");
	assert.equal(T.quickKeyOf(ev("Period", { altKey: true })), "Option+.");
	assert.equal(T.quickKeyOf(ev("F5")), "F5");
	assert.equal(T.quickKeyOf(ev("KeyK")), null);
	assert.equal(T.quickKeyOf(ev("KeyK", { shiftKey: true })), null);
	assert.equal(T.quickKeyOf(ev("IntlRo", { altKey: true })), null);
	assert.deepEqual(T.quickKeyCaps("Shift+Cmd+K", quickT), ["⇧", "⌘", "K"]);
	assert.deepEqual(T.quickKeyCaps("Option+Return", quickT), ["⌥", "Enter"]);
	assert.deepEqual(T.quickKeyCaps("RightOption", quickT), ["右 ⌥"]);
	assert.deepEqual(T.quickKeyCaps("off", quickT), []);
});

test("快捷输入冲突：注册不上、系统搜索、切换输入法、系统常用键、Fn 被系统占、dsh 已用的组合，各一句；没冲突是空", () => {
	const rows = [{ id: "settings.open", label: "打开设置", keys: ["⌘", ","] }, { id: "session.new", label: "新会话", keys: ["⇧", "⌘", "K"] }];
	const c = (key, status = {}) => T.quickConflict(key, { key, ...status }, rows, quickT);
	assert.equal(c("Option+Space"), "");
	assert.equal(c("Option+Space", { error: "taken" }), "quick.taken");
	assert.equal(c("Cmd+Space"), "quick.conflict.search");
	assert.equal(c("Ctrl+Space"), "quick.conflict.input");
	for (const key of ["Cmd+Q", "Cmd+W", "Cmd+Tab"]) assert.equal(c(key), "quick.conflict.system", key);
	assert.equal(c("Cmd+,"), "quick.conflict.system", "系统常用键先于 dsh 的");
	assert.equal(c("Shift+Cmd+K"), 'quick.conflict.app:{"name":"新会话"}');
	assert.equal(c("Fn", { fn: "dictation" }), "quick.conflict.dictation");
	assert.equal(c("Fn", { fn: "input" }), "quick.conflict.input");
	assert.equal(c("Fn"), "");
	assert.equal(c("RightOption"), "");
	assert.equal(c("off"), "");
	// 只带 ⌥（再加 ⇧）的字母、数字、标点：⌥ 打特殊字符的键，不收；⌥ 空格、带 ⌘/⌃ 的、F 键可以
	for (const key of ["Option+E", "Option+Shift+E", "Option+2", "Option+-", "Option+Shift+/"]) assert.ok(T.quickOptionChar(key), key);
	for (const key of ["Option+Space", "Option+Shift+Space", "Ctrl+Option+E", "Option+Cmd+E", "Option+F3", "Option+Return", "Shift+Cmd+K", "RightOption"]) assert.ok(!T.quickOptionChar(key), key);
	// 搜索：名字、键都能搜到这一行
	assert.ok(T.quickMatches("快捷", "Option+Space", quickT));
	assert.ok(T.quickMatches("⌥space", "Option+Space", quickT));
	assert.ok(!T.quickMatches("新会话", "Option+Space", quickT));
});

test("快捷输入改键：发 qiao:quick-key:<键> 给外壳，等 quick-key.json 读到它；恢复默认等 source 不是 user；没有外壳、超时是 null", async () => {
	const sent = [];
	let file = { available: true, key: "Option+Space", default: "RightOption", source: "default" };
	const opts = { send: (m) => (sent.push(m), true), read: async () => file, wait: () => new Promise((resolve) => setTimeout(resolve, 1)), timeoutMs: 200 };
	setTimeout(() => (file = { ...file, key: "RightOption", source: "user" }), 5);
	assert.equal((await T.saveQuickKey("RightOption", opts))?.key, "RightOption");
	assert.deepEqual(sent, ["qiao:quick-key:RightOption"]);
	file = { ...file, key: "Option+Space", source: "default" };
	assert.equal((await T.saveQuickKey("default", opts)).source, "default");
	assert.equal(await T.saveQuickKey("Shift+Cmd+K", { ...opts, timeoutMs: 0 }), null, "没写回");
	assert.equal(await T.saveQuickKey("off", { ...opts, send: () => false }), null, "没有外壳");
	file = { ...file, key: "Ctrl+Option+J", source: "env" };
	assert.equal((await T.saveQuickKey("off", opts)).key, "Ctrl+Option+J", "环境变量占着：读到就算完（改不了）");
});

test("快捷输入一行：键帽 + 修改 / 关闭 / 恢复默认；冲突写在说明里；环境变量定的只显示；不可用时不画；改键时是录键框和三个单键", () => {
	let exported;
	const react = {
		createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
		useState: (init) => [typeof init === "function" ? init() : init, () => {}],
		useRef: (value) => ({ current: value }),
		useEffect: () => {},
		useLayoutEffect: () => {},
		useMemo: (fn) => fn(),
		Fragment: "Fragment"
	};
	const ui = { ...uiStub, Button: "Button", SettingsRow: "SettingsRow", IconButton: "IconButton", Kbd: "Kbd", Icons: {}, toast: () => {} };
	const stubRequire = (name) => (name === "react" ? react : name === "dsh-qiao-ui" ? ui : name === "@deepseek-ai/dsh-client-ui-primitives" ? primStub : {});
	new Function("window", readFileSync(CLIENT, "utf8"))({ __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } });
	const { QuickKeyRow } = exported.__test;
	const st = (key) => `st:${key}`;
	const flat = (n, out = []) => {
		if (n && typeof n === "object") {
			if (typeof n.type === "function") return flat(n.type(n.props), out);
			out.push(n);
			for (const c of n.children ?? []) flat(c, out);
			if (n.props?.control) flat(n.props.control, out);
		}
		return out;
	};
	const row = (status, extra = {}) => QuickKeyRow({ pageT: quickT, st, rows: [], status, setStatus: () => {}, editing: false, onEdit() {}, onDone() {}, disabled: false, ...extra });
	assert.equal(row({ available: false }), null);
	assert.equal(row(null), null);
	const base = { available: true, default: "RightOption", source: "user" };
	let tree = row({ ...base, key: "Cmd+Space" });
	assert.equal(tree.props.title, "快捷输入");
	assert.equal(tree.props.desc, "quick.conflict.search");
	let nodes = flat(tree);
	assert.deepEqual(nodes.filter((n) => n.type === "Kbd").map((n) => n.children[0]), ["⌘", "Space"]);
	assert.deepEqual(nodes.filter((n) => n.type === "IconButton").map((n) => n.props.label), ['st:edit-label', "quick.turnOff", "st:reset"]);
	tree = row({ ...base, key: "RightOption", source: "default" });
	assert.equal(tree.props.desc, undefined, "没冲突不写说明");
	assert.deepEqual(flat(tree).filter((n) => n.type === "IconButton").map((n) => n.props.label), ["st:edit-label", "quick.turnOff"], "默认键没有恢复默认");
	tree = row({ ...base, key: "off" });
	nodes = flat(tree);
	assert.ok(nodes.some((n) => n.props?.className === "qst-unbound" && n.children[0] === "quick.off"));
	assert.deepEqual(nodes.filter((n) => n.type === "IconButton").map((n) => n.props.label), ["st:edit-label", "st:reset"]);
	tree = row({ ...base, key: "Ctrl+Option+J", source: "env" });
	assert.equal(flat(tree).filter((n) => n.type === "IconButton").length, 0, "环境变量定的：不能改");
	nodes = flat(row({ ...base, key: "Option+Space" }, { editing: true }));
	assert.deepEqual(nodes.filter((n) => n.type === "Button").map((n) => n.children[0]), ["st:record", "右 ⌥", "右 ⌘", "Fn"]);
	assert.ok(nodes.some((n) => n.type === "IconButton" && n.props.label === "st:cancel"));
});

test("快捷输入在「常用」第一行；录键时先请外壳放开现在的键（pause），退出时 resume", () => {
	const src = readFileSync(CLIENT, "utf8");
	assert.match(src, /return \[\{ id: "general", editable: true, quick: true, rows: \[\] \}, \.\.\.out\];/);
	assert.match(src, /section\.quick \? h\(QuickKeyRow,/);
	assert.match(src, /postShell\("qiao:quick-key:pause"\);[\s\S]*?postShell\("qiao:quick-key:resume"\);/);
	assert.ok(T.PAGE_DICTS.zh["quick.title"] && T.PAGE_DICTS.en["quick.title"]);
});

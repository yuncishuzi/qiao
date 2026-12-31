// node --test scripts/settings/app-icon.test.mjs
// dsh-qiao-settings「外观 → 应用图标」：图形和 build/appicon.svg 一致；发给外壳的 qiao:app-icon:<json> 只带影响图标的字段
// （跟随时的明暗、主题色时的两档底色），和外壳存的原文一样时不发；只在桌面外壳里有；一行 + 两张卡照设计稿排。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CLIENT = process.env.QIAO_SETTINGS_CLIENT || join(ROOT, "internal/app/plugins/dsh-qiao-settings/client.js");

const PALETTES = [{ value: "cocoa", light: "#96502c", dark: "#e0a07a" }, { value: "dusk", light: "#B85A3A", dark: "#e08a68" }, { value: "ink", light: "#1c1c1f", dark: "#ececef" }];
// 和 scripts/settings/settings.test.mjs 一样用真的 qiao-ui skin（CSS 里引用的外观名写错会在加载时抛错）。
const SKIN = (() => {
	let ex;
	const loader = { __ModuleLoader__: { load: ({ factory }) => { ex = factory((name) => (name === "react" ? { createContext: () => ({}), forwardRef: (f) => f, memo: (f) => f } : {})); } } };
	new Function("window", "document", readFileSync(join(ROOT, "internal/app/plugins/dsh-qiao-ui/client.js"), "utf8"))(loader, undefined);
	return ex;
})();
const react = {
	createElement: (type, props, ...children) => ({ type: typeof type === "function" ? type.name : type, fn: typeof type === "function" ? type : null, props: props ?? {}, children: children.flat() }),
	useSyncExternalStore: (_subscribe, get) => get(),
	useState: (init) => [typeof init === "function" ? init() : init, () => {}],
	useRef: (value) => ({ current: value }),
	useEffect: () => {},
	useLayoutEffect: () => {},
	useMemo: (fn) => fn(),
	Fragment: "Fragment"
};
const ui = { skin: SKIN.skin, dom: SKIN.dom, PALETTES, DEFAULT_PALETTE: "cocoa", SettingsRow: "SettingsRow", Select: "Select", setPalette: () => {} };
function loadClient() {
	let exported;
	const stubRequire = (name) => (name === "react" ? react : name === "dsh-qiao-ui" ? ui : {});
	const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
	new Function("window", readFileSync(CLIENT, "utf8"))(window);
	return exported.__test;
}
const T = loadClient();
const t = (key) => key;

/** 最小的 document：<html> 和 <body> 上的属性。 */
function fakeDoc({ palette = "cocoa", dark = false, themed = true, platform = "darwin" } = {}) {
	const el = (attrs) => ({
		getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
		setAttribute: (k, v) => attrs.set(k, String(v)),
		removeAttribute: (k) => attrs.delete(k),
		hasAttribute: (k) => attrs.has(k)
	});
	const html = new Map([["data-qu-palette", palette], ["data-platform", platform]]);
	if (themed) html.set("data-ds-theme-source", dark ? "dark" : "light");
	const body = new Map(dark ? [["data-ds-dark-theme", ""]] : []);
	return { documentElement: el(html), body: el(body) };
}
const macWin = (sent) => ({ webkit: { messageHandlers: { external: { postMessage: (m) => sent.push(m) } } } });

function withSettings(value, fn) {
	const had = "__QIAO_SETTINGS__" in globalThis;
	const old = globalThis.__QIAO_SETTINGS__;
	globalThis.__QIAO_SETTINGS__ = value;
	T.resetAppIconState();
	try {
		return fn();
	} finally {
		if (had) globalThis.__QIAO_SETTINGS__ = old;
		else delete globalThis.__QIAO_SETTINGS__;
		T.resetAppIconState();
	}
}

test("图形取自 build/appicon.svg：两条 path、Q 的 transform、画布", () => {
	const svg = readFileSync(join(ROOT, "build/appicon.svg"), "utf8");
	assert.ok(svg.includes(`d="${T.APP_ICON_TILE}"`));
	assert.ok(svg.includes(`d="${T.APP_ICON_Q}"`));
	assert.ok(svg.includes(`transform="${T.APP_ICON_Q_TRANSFORM}"`));
	assert.ok(svg.includes(`viewBox="${T.APP_ICON_VIEWBOX}"`));
	// 外壳画的是同一份（appicon.go）
	const go = readFileSync(join(ROOT, "internal/app/appicon.go"), "utf8");
	assert.ok(go.includes(T.APP_ICON_TILE) && go.includes(T.APP_ICON_Q));
});

test("主题色：浅色是配色的主色，深色压暗一档；不认识的配色按巧克力", () => {
	assert.equal(T.shadeHex("#96502c"), "#6e3a20");
	assert.deepEqual(T.paletteTint("cocoa"), { light: "#96502c", dark: "#6e3a20" });
	assert.deepEqual(T.paletteTint("dusk"), { light: "#b85a3a", dark: T.shadeHex("#b85a3a") });
	assert.deepEqual(T.paletteTint("nope"), T.paletteTint("cocoa"));
	assert.deepEqual(T.appIconFaces("qiao", "dusk"), { light: { tile: "#ffffff", q: "#111111" }, dark: { tile: "#000000", q: "#ffffff" } });
	assert.deepEqual(T.appIconFaces("tint", "cocoa"), { light: { tile: "#96502c", q: "#ffffff" }, dark: { tile: "#6e3a20", q: "#ffffff" } });
});

test("消息只带影响图标的字段，字段顺序和外壳存的一样", () => {
	assert.equal(T.appIconMessage({ style: "qiao", look: "auto" }, "cocoa", false), '{"style":"qiao","look":"auto"}');
	assert.equal(T.appIconMessage({ style: "qiao", look: "auto" }, "cocoa", true), '{"style":"qiao","look":"auto","dark":true}');
	assert.equal(T.appIconMessage({ style: "qiao", look: "light" }, "dusk", true), '{"style":"qiao","look":"light"}');
	assert.equal(T.appIconMessage({ style: "tint", look: "dark" }, "cocoa", false), '{"style":"tint","look":"dark","tint":{"light":"#96502c","dark":"#6e3a20"}}');
	assert.deepEqual(T.normalizeAppIcon({ style: "x", look: "y" }), { style: "qiao", look: "auto" });
	assert.deepEqual(T.normalizeAppIcon(undefined), { style: "qiao", look: "auto" });
});

test("只在桌面外壳的主窗口里：WebView2 或 WKWebView 的消息口；手机、网页没有", () => {
	assert.equal(T.hasAppIconShell({}), false);
	assert.equal(T.hasAppIconShell(macWin([])), true);
	assert.equal(T.hasAppIconShell({ chrome: { webview: { postMessage: () => {} } } }), true);
	globalThis.__QIAO_PHONE__ = true;
	try {
		assert.equal(T.hasAppIconShell(macWin([])), false);
	} finally {
		delete globalThis.__QIAO_PHONE__;
	}
});

test("同步：和外壳存的一样不发；明暗没套上前不发（不闪）；跟随时明暗变了发，固定外观时不发", () => {
	withSettings({ appIcon: { style: "qiao", look: "auto" }, appIconRaw: '{"style":"qiao","look":"auto","dark":true}' }, () => {
		const sent = [];
		const send = (m) => (sent.push(m), true);
		assert.equal(T.syncAppIcon({ send, doc: fakeDoc({ themed: false }), win: macWin([]) }), false, "明暗还没套上");
		assert.equal(T.syncAppIcon({ send, doc: fakeDoc({ dark: true }), win: macWin([]) }), false, "和存的一样");
		assert.equal(T.syncAppIcon({ send, doc: fakeDoc({ dark: false }), win: macWin([]) }), true);
		assert.deepEqual(sent, ['qiao:app-icon:{"style":"qiao","look":"auto"}']);
		assert.equal(globalThis.__QIAO_SETTINGS__.appIconRaw, '{"style":"qiao","look":"auto"}', "热替换后从这里读起");
		assert.equal(T.syncAppIcon({ send, doc: fakeDoc({ dark: false, palette: "dusk" }), win: macWin([]) }), false, "Qiao 样式不管配色");
		assert.equal(T.syncAppIcon({ send, doc: fakeDoc(), win: {} }), false, "没有外壳");
	});
	withSettings({ appIcon: { style: "tint", look: "light" }, appIconRaw: '{"style":"tint","look":"light","tint":{"light":"#96502c","dark":"#6e3a20"}}' }, () => {
		const sent = [];
		const send = (m) => (sent.push(m), true);
		assert.equal(T.syncAppIcon({ send, doc: fakeDoc({ dark: true, themed: false }), win: macWin([]) }), false, "固定外观不等明暗，也不管明暗");
		assert.equal(T.syncAppIcon({ send, doc: fakeDoc({ palette: "dusk" }), win: macWin([]) }), true, "主题色跟着配色");
		assert.match(sent[0], /"tint":\{"light":"#b85a3a"/);
	});
});

test("选样式 / 外观：当场发给外壳，订阅的行跟着变；没变不发", () => {
	withSettings({}, () => {
		const sent = [];
		const opts = { send: (m) => (sent.push(m), true), doc: fakeDoc(), win: macWin([]) };
		let notified = 0;
		const off = T.subscribeAppIcon(() => notified++);
		assert.deepEqual(T.currentAppIcon(), { style: "qiao", look: "auto" });
		T.chooseAppIcon({ style: "tint" }, opts);
		T.chooseAppIcon({ style: "tint" }, opts);
		T.chooseAppIcon({ look: "dark" }, opts);
		T.chooseAppIcon({ look: "bogus" }, opts);
		off();
		assert.equal(notified, 3, "bogus 归一成 auto，也算一次变化");
		assert.deepEqual(sent, [
			'qiao:app-icon:{"style":"tint","look":"auto","tint":{"light":"#96502c","dark":"#6e3a20"}}',
			'qiao:app-icon:{"style":"tint","look":"dark","tint":{"light":"#96502c","dark":"#6e3a20"}}',
			'qiao:app-icon:{"style":"tint","look":"auto","tint":{"light":"#96502c","dark":"#6e3a20"}}'
		]);
	});
});

test("一行 + 两张卡：图标样式 / 程序坞（Windows 任务栏），右边「图标外观」下拉；卡片左浅右深、单选、默认 Qiao", () => {
	const sent = [];
	const oldWindow = globalThis.window;
	globalThis.window = macWin(sent);
	try {
		withSettings({}, () => {
			for (const [platform, desc] of [["darwin", "appIcon.descDock"], ["windows", "appIcon.desc"]]) {
				const tree = T.AppIconRow({ t, doc: fakeDoc({ platform }) });
				assert.equal(tree.type, "Fragment");
				const [row, extra] = tree.children;
				assert.equal(row.type, "SettingsRow");
				assert.equal(row.props.title, "appIcon.title");
				assert.equal(row.props.desc, desc);
				const [label, select] = row.props.control.children;
				assert.equal(label.children[0], "appIcon.look");
				assert.equal(select.type, "Select");
				assert.equal(select.props.size, "sm");
				assert.equal(select.props.value, "auto");
				assert.deepEqual(select.props.options.map((o) => o.value), ["auto", "light", "dark"]);
				assert.equal(extra.props["data-qst-extra"], "");
				const cards = extra.children[0].fn(extra.children[0].props);
				assert.equal(cards.props.role, "radiogroup");
				const buttons = cards.children;
				assert.deepEqual(buttons.map((b) => [b.props["data-style"], b.props["aria-checked"], b.props.tabIndex]), [["qiao", true, 0], ["tint", false, -1]]);
				const [thumb, name] = buttons[1].children;
				assert.equal(name.children[0], "appIcon.style.tint");
				const [light, dark, radio] = thumb.children;
				assert.deepEqual([light.props["data-look"], dark.props["data-look"], radio.props.className], ["light", "dark", "qst-icard-radio"]);
				const glyph = light.children[0].fn(light.children[0].props);
				assert.equal(glyph.props.viewBox, T.APP_ICON_VIEWBOX);
				assert.equal(glyph.children[0].props.fill, "#96502c");
				assert.equal(glyph.children[1].props.fill, "#ffffff");
			}
		});
		// 不在外壳里时不画
		globalThis.window = {};
		assert.equal(T.AppIconRow({ t, doc: fakeDoc() }), null);
	} finally {
		globalThis.window = oldWindow;
	}
});

test("外观页：应用图标一节排在界面样式下面、字体上面；行左边有图标；中英文键一致；选中态是 45% 主色边", () => {
	assert.deepEqual(T.appearanceGroups(["qiao-theme-mode", "qiao-font-size", "qiao-ui-zoom", "qiao-backdrop", "qiao-app-icon", "qiao-fonts"]), [
		{ id: "style", ids: ["qiao-theme-mode", "qiao-font-size", "qiao-ui-zoom", "qiao-backdrop"] },
		{ id: "icon", ids: ["qiao-app-icon"] },
		{ id: "fonts", ids: ["qiao-fonts"] }
	]);
	assert.ok(T.ITEM_PAGES.appearance.includes("qiao-app-icon"));
	assert.equal(T.ROW_ICONS["qiao-app-icon"], "Grid");
	assert.equal(T.PAGE_DICTS.zh["appearance.icon"], "应用图标");
	assert.equal(T.PAGE_DICTS.zh["appIcon.descDock"], "选择 Qiao 在程序坞里用的图标");
	assert.equal(T.PAGE_DICTS.zh["appIcon.desc"], "选择 Qiao 在任务栏里用的图标");
	assert.deepEqual(Object.keys(T.PAGE_DICTS.en).sort(), Object.keys(T.PAGE_DICTS.zh).sort());
	assert.ok(T.CSS.includes(T.APP_ICON_CSS));
	assert.ok(T.APP_ICON_CSS.includes(".qst-icard[aria-checked=true] .qst-icard-thumb{border-color:color-mix(in srgb,var(--qu-primary) 45%,var(--qu-border));background:color-mix(in srgb,var(--qu-primary) 4%,var(--qu-surface))}"));
	assert.ok(!T.APP_ICON_CSS.includes(":has("));
});

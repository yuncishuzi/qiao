// dist/mobile.js 的单测：Mac 上 `node --test scripts/mobile-build.test.mjs`（会先跑一遍 build.mjs）。
// 用 vendor/ 里的 React UMD 和一个假的模块加载器（同手机 App 的 mobile/web/src/host/modules.js）把 client.js、mobile.js 跑起来。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const { MOBILE_ID } = await import("./build.mjs");
const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

/** 跑 UMD：exports / module / require 给它，按 CommonJS 分支走。 */
function umd(source, require = () => undefined) {
	const module = { exports: {} };
	new Function("exports", "module", "require", source)(module.exports, module, require);
	return module.exports;
}

/** 只有用到的那几样：head 里的 <style> 列表、按 data-plugin-css 找。 */
function fakeDocument() {
	const styles = [];
	const match = (tag, selector) => {
		const css = /data-plugin-css="([^"]+)"/.exec(selector);
		if (css) return tag.dataset.pluginCss === css[1];
		return false;
	};
	const head = {
		styles,
		querySelector: (selector) => styles.find((tag) => /^style\[data-plugin\^="dsh-qiao-"\]/.test(selector) && tag.dataset.plugin !== "dsh-qiao-ui" && tag.dataset.plugin !== MOBILE_ID) ?? null,
		insertBefore: (tag, before) => {
			const at = before ? styles.indexOf(before) : -1;
			if (at < 0) styles.push(tag);
			else styles.splice(at, 0, tag);
		},
	};
	return {
		head,
		documentElement: { setAttribute() {}, getAttribute: () => null, hasAttribute: () => false },
		body: null,
		querySelector: (selector) => styles.find((tag) => match(tag, selector)) ?? null,
		createElement: () => ({ dataset: {} }),
	};
}

test("mobile.js：模块加载器格式，require 到 dsh-qiao-ui 的同一个实例，导出移动端组件和版本", async () => {
	const React = umd(await read("../vendor/react.production.min.js"));
	const ReactDOM = umd(await read("../vendor/react-dom.production.min.js"), (name) => (name === "react" ? React : undefined));
	const saved = { window: globalThis.window, document: globalThis.document };
	const factories = new Map();
	const done = new Map();
	const listeners = [];
	globalThis.window = {
		addEventListener: (type) => listeners.push(type),
		__ModuleLoader__: { load: ({ id, factory }) => factories.set(id, factory) },
	};
	globalThis.document = fakeDocument();
	try {
		const shared = { react: React, "react-dom": ReactDOM };
		const require = (name) => {
			if (name in shared) return shared[name];
			if (!done.has(name)) done.set(name, factories.get(name)(require));
			return done.get(name);
		};
		new Function(await read("../dist/client.js"))();
		new Function(await read("../dist/mobile.js"))();
		assert.deepEqual([...factories.keys()], ["dsh-qiao-ui", MOBILE_ID]);
		const m = require(MOBILE_ID);
		const pkg = JSON.parse(await read("../package.json"));
		assert.equal(m.version, pkg.version);
		for (const name of ["MobileRoot", "Stack", "useStack", "Page", "NavBar", "TabBar", "Sheet", "ActionSheet", "FeedbackHost", "usePageScroller", "setBridge", "useBack", "createQiaoMobile", "Composer", "ComposerDraft", "ChatMessage", "MessageRow", "ThinkingRow", "ToolRunGroup", "ToolStep", "CodeBlock", "JumpToLatest", "anchoredToastOffset"]) assert.equal(typeof m[name], "function", name);
		assert.equal(typeof m.CSS, "string");
		assert.match(m.CSS, /\.qum-root\b/);
		assert.match(m.CSS, /\.qum-stack-page\b/);
		assert.match(m.CSS, /\.qum-composer-card\b/);
		// 全局没被污染：注册表、返回栈都在包内
		assert.equal(globalThis.qiaoMobileModule, undefined);
		assert.equal(globalThis.createQiaoMobile, undefined);
		// 返回键接在真的 window 上（qiao:back、Esc）
		assert.ok(listeners.includes("qiao:back"));
		// 样式：组件库在前、移动端在后，各一份
		const styles = globalThis.document.head.styles.map((tag) => tag.dataset.pluginCss);
		assert.deepEqual(styles, ["dsh-qiao-ui/ui", `${MOBILE_ID}/ui`]);
	} finally {
		globalThis.window = saved.window;
		globalThis.document = saved.document;
	}
});

test("mobile.js：别的 Qiao 插件样式已经在时，移动端样式插在它前面；已经注入过就不再插", async () => {
	const doc = fakeDocument();
	const plugin = { dataset: { plugin: "dsh-qiao-bot", pluginCss: "dsh-qiao-bot/ui" } };
	doc.head.styles.push(plugin);
	const saved = { window: globalThis.window, document: globalThis.document };
	const factories = new Map();
	globalThis.window = { addEventListener() {}, __ModuleLoader__: { load: ({ id, factory }) => factories.set(id, factory) } };
	globalThis.document = doc;
	try {
		const React = umd(await read("../vendor/react.production.min.js"));
		const ReactDOM = umd(await read("../vendor/react-dom.production.min.js"), () => React);
		const ui = {};
		new Function(await read("../dist/client.js"))();
		const require = (name) => (name === "react" ? React : name === "react-dom" ? ReactDOM : name === "dsh-qiao-ui" ? (ui.v ??= factories.get("dsh-qiao-ui")(require)) : undefined);
		new Function(await read("../dist/mobile.js"))();
		factories.get(MOBILE_ID)(require);
		factories.get(MOBILE_ID)(require);
		assert.deepEqual(doc.head.styles.map((tag) => tag.dataset.pluginCss), ["dsh-qiao-ui/ui", `${MOBILE_ID}/ui`, "dsh-qiao-bot/ui"]);
	} finally {
		globalThis.window = saved.window;
		globalThis.document = saved.document;
	}
});

test("软键盘：keyboardState 按挡住的高度算 open；keyboardInset=false（宿主已经让过键盘）时 height 报 0、open 照算", async () => {
	const React = umd(await read("../vendor/react.production.min.js"));
	const ReactDOM = umd(await read("../vendor/react-dom.production.min.js"), () => React);
	const saved = { window: globalThis.window, document: globalThis.document };
	const factories = new Map();
	globalThis.window = { addEventListener() {}, __ModuleLoader__: { load: ({ id, factory }) => factories.set(id, factory) } };
	globalThis.document = fakeDocument();
	try {
		new Function(await read("../dist/client.js"))();
		new Function(await read("../dist/mobile.js"))();
		let ui;
		const require = (name) => (name === "react" ? React : name === "react-dom" ? ReactDOM : (ui ??= factories.get("dsh-qiao-ui")(require)));
		const m = factories.get(MOBILE_ID)(require);
		assert.deepEqual(m.keyboardState(336, true), { open: true, height: 336 });
		assert.deepEqual(m.keyboardState(336, false), { open: true, height: 0 });
		assert.deepEqual(m.keyboardState(40, true), { open: false, height: 40 });
		assert.deepEqual(m.keyboardState(-5, true), { open: false, height: 0 });
		// 源码：useKeyboard 按 MobileRoot 的 keyboardInset 算，Sheet 的 --qum-kb 来自 useKeyboard().height
		const core = await read("../src/mobile/core.js");
		assert.match(core, /keyboardInset = true/);
		assert.match(core, /keyboardState\(height, inset\)/);
		const feedback = await read("../src/mobile/feedback.js");
		assert.match(feedback, /"--qum-kb": kb\.height \+ "px"/);
	} finally {
		globalThis.window = saved.window;
		globalThis.document = saved.document;
	}
});

test("软键盘：useKeyboard 收到外壳的 qiao:keyboard——默认报挡住的高度；MobileRoot keyboardInset=false 时只报 open、height 0", async () => {
	const React = umd(await read("../vendor/react.production.min.js"));
	const ReactDOM = umd(await read("../vendor/react-dom.production.min.js"), () => React);
	const saved = { window: globalThis.window, document: globalThis.document };
	const factories = new Map();
	const handlers = {};
	globalThis.window = {
		addEventListener: (type, fn) => (handlers[type] = fn),
		removeEventListener() {},
		__ModuleLoader__: { load: ({ id, factory }) => factories.set(id, factory) },
	};
	globalThis.document = fakeDocument();
	try {
		new Function(await read("../dist/client.js"))();
		new Function(await read("../dist/mobile.js"))();
		let ui;
		const require = (name) => (name === "react" ? React : name === "react-dom" ? ReactDOM : (ui ??= factories.get("dsh-qiao-ui")(require)));
		const real = factories.get(MOBILE_ID)(require);
		/**
		 * 一个只够跑一个 hook 的「渲染器」：useState / useEffect / useContext 换成自己的，effect 立刻跑；
		 * useContext 拿到 MobileRoot 给的 keyboardInset（它是唯一缺省值为布尔 true 的 context）。
		 */
		const run = (inset) => {
			const slots = [];
			let i = 0;
			const fake = Object.assign(Object.create(React), {
				useState: (init) => {
					const at = i++;
					if (!(at in slots)) slots[at] = typeof init === "function" ? init() : init;
					return [slots[at], (next) => (slots[at] = typeof next === "function" ? next(slots[at]) : next)];
				},
				useEffect: (fn) => {
					i++;
					fn();
				},
				useContext: (ctx) => (ctx._currentValue === true ? inset : ctx._currentValue),
			});
			const m = real.createQiaoMobile(fake, ReactDOM, ui);
			const render = () => {
				i = 0;
				return m.useKeyboard();
			};
			assert.deepEqual(render(), { open: false, height: 0 });
			handlers["qiao:keyboard"]({ detail: { height: 336, duration: 250 } });
			const open = render();
			handlers["qiao:keyboard"]({ detail: { height: 0 } });
			return [open, render()];
		};
		assert.deepEqual(run(true), [{ open: true, height: 336 }, { open: false, height: 0 }]);
		assert.deepEqual(run(false), [{ open: true, height: 0 }, { open: false, height: 0 }]);
	} finally {
		globalThis.window = saved.window;
		globalThis.document = saved.document;
	}
});

test("TabBar 胶囊（variant=float）：样式进了 mobile.js 的 CSS；不写字时名字在 aria-label / title 上", async () => {
	const nav = await read("../src/mobile/nav.js");
	assert.match(nav, /variant = "bar"/);
	assert.match(nav, /const labels = props\.labels != null \? props\.labels !== false : !float && !plain && variant !== "rail";/);
	const { MOBILE_CSS } = await import("./build.mjs");
	assert.ok(MOBILE_CSS.includes("nav.css"));
	const css = (await read("../src/mobile/nav.css")).replace(/\/\*[\s\S]*?\*\//g, "");
	const rule = (sel) => new RegExp(sel.replace(/[[\]().*+?^$|\\]/g, "\\$&") + "\\s*\\{([^}]*)\\}").exec(css)?.[1] ?? "";
	const bar = rule('.qum-tabbar[data-variant="float"]');
	assert.match(bar, /border-radius: var\(--qu-r-pill\)/);
	assert.match(bar, /background: var\(--qu-surface\)/);
	assert.doesNotMatch(bar, /backdrop-filter/);
	// 选中底是滑块（同 segmented），不再是每项自己的 ::before
	assert.match(nav, /const slide = seg \|\| float;/);
	assert.match(rule('.qum-tabbar[data-variant="float"] .qum-tabbar-thumb'), /background: var\(--qu-selected\)/);
	assert.doesNotMatch(css, /data-variant="float"\] \.qum-tabbar-item[^{]*::before/);
});

test("TabBar 一排图标（variant=plain）：没有底色、细线、外框、投影，选中不垫底，选中深色、没选中灰色；缺省不写字", async () => {
	const nav = await read("../src/mobile/nav.js");
	assert.match(nav, /const labels = props\.labels != null \? props\.labels !== false : !float && !plain && variant !== "rail";/);
	const css = (await read("../src/mobile/nav.css")).replace(/\/\*[\s\S]*?\*\//g, "");
	const rule = (sel) => new RegExp(sel.replace(/[[\]().*+?^$|\\]/g, "\\$&") + "\\s*\\{([^}]*)\\}").exec(css)?.[1] ?? "";
	const bar = rule('.qum-tabbar[data-variant="plain"]');
	assert.match(bar, /border-top: 0/);
	assert.match(bar, /background: transparent/);
	assert.doesNotMatch(css, /data-variant="plain"\][^{]*::before/);
	assert.doesNotMatch(bar, /box-shadow|border-radius/);
	assert.match(rule('.qum-tabbar[data-variant="plain"] .qum-tabbar-item[aria-selected="true"]'), /color: var\(--qu-fg\)/);
	assert.match(rule('.qum-tabbar[data-variant="plain"] .qum-tabbar-item'), /color: var\(--qu-subtle\)/);
});

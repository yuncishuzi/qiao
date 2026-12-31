// node --test scripts/brand/backdrop.test.mjs
// dsh-qiao-brand 「模糊与玻璃效果」：只在宿主装了 window.__qiaoBackdrop（Windows 11 能显示亚克力）或 macOS 的桌面外壳里出现；
// 换实色前后的罩子就是实色布局的颜色。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CLIENT = join(ROOT, "internal/app/plugins/dsh-qiao-brand/client.js");

function loadClient(win) {
	let exported;
	const stubRequire = (name) => (name === "react/jsx-runtime" ? { jsx: () => null, jsxs: () => null } : {});
	win.__ModuleLoader__ = { load: ({ factory }) => { exported = factory(stubRequire); } };
	new Function("window", readFileSync(CLIENT, "utf8"))(win);
	return exported.__test;
}

const win = {};
const { BACKDROP_DICTS, hasBackdrop, macShell, markMacSolid, MAC_SOLID_CSS } = loadClient(win);

// 最小的 document：只有 <html> 上的属性。
function fakeDocument() {
	const attrs = new Map();
	return {
		documentElement: {
			getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
			setAttribute: (k, v) => attrs.set(k, String(v)),
			removeAttribute: (k) => attrs.delete(k),
			hasAttribute: (k) => attrs.has(k),
		},
	};
}

test("模糊与玻璃效果中英文字典键一致", () => {
	assert.deepEqual(Object.keys(BACKDROP_DICTS.en).sort(), Object.keys(BACKDROP_DICTS.zh).sort());
	assert.equal(BACKDROP_DICTS.zh.title, "模糊与玻璃效果");
});

test("只在能显示毛玻璃的桌面外壳里", () => {
	assert.equal(hasBackdrop(), false);
	win.__qiaoBrand = true;
	try {
		assert.equal(hasBackdrop(), false, "Windows 10：没有 __qiaoBackdrop");
		win.__qiaoBackdrop = () => {};
		assert.equal(hasBackdrop(), true);
		globalThis.__QIAO_PHONE__ = true;
		assert.equal(hasBackdrop(), false);
	} finally {
		delete globalThis.__QIAO_PHONE__;
		delete win.__qiaoBrand;
		delete win.__qiaoBackdrop;
	}
});

test("过渡用的罩子就是实色，且排在失焦那几条后面", () => {
	const src = readFileSync(CLIENT, "utf8");
	const solid = src.indexOf("[data-qiao-solid] body,");
	assert.ok(solid > 0, "缺 data-qiao-solid 规则");
	assert.ok(solid > src.lastIndexOf("[data-qiao-inactive] body[data-ds-dark-theme]"), "必须盖过失焦的罩子");
	assert.match(src.slice(solid, solid + 200), /--qiao-win-side:var\(--qiao-win-side-solid\)/);
});

test("macOS 桌面端也有：关着时 html 挂 data-qiao-mac-solid，侧栏和缝换成实色", () => {
	globalThis.document = fakeDocument();
	win.__qiaoBrand = true;
	try {
		assert.equal(macShell(), false, "没有 data-platform=darwin 不算");
		document.documentElement.setAttribute("data-platform", "darwin");
		assert.equal(macShell(), true);
		assert.equal(hasBackdrop(), true, "macOS 不用 __qiaoBackdrop 也出现");
		markMacSolid(true);
		assert.equal(document.documentElement.hasAttribute("data-qiao-mac-solid"), true);
		markMacSolid(false);
		assert.equal(document.documentElement.hasAttribute("data-qiao-mac-solid"), false);
		globalThis.__QIAO_PHONE__ = true;
		assert.equal(hasBackdrop(), false, "手机不出");
	} finally {
		delete globalThis.__QIAO_PHONE__;
		delete globalThis.document;
		delete win.__qiaoBrand;
	}
	// 实色跟主题色走（和 Windows 实色布局同一套）：浅色 --qu-fill，深色 --qu-surface；直接铺在外框和 body 上，
	// 不改 dsh-qiao-theme 写在 body 上的 --dsw-specific-sidebar-tint。
	assert.match(MAC_SOLID_CSS, /\[data-qiao-mac-solid\] body\{--qiao-mac-solid:var\(--qu-fill\);background-color:var\(--qiao-mac-solid\)\}/);
	assert.match(MAC_SOLID_CSS, /\[data-qiao-mac-solid\] body\[data-ds-dark-theme\]\{--qiao-mac-solid:var\(--qu-surface\)\}/);
	assert.match(MAC_SOLID_CSS, /\[data-qiao-mac-solid\] \[class\*='_frame'\]:not\(\[data-sidebar-drawer\]\):has\(>\[data-rightbar-col\]\)\{background-color:var\(--qiao-mac-solid\)\}/);
	assert.doesNotMatch(MAC_SOLID_CSS, /--dsw-specific-sidebar-tint/);
});

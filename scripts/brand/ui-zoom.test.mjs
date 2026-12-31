// node --test scripts/brand/ui-zoom.test.mjs
// dsh-qiao-brand 「界面大小」：只在桌面外壳里出现；macOS 上整页放大后，顶栏上和红绿灯同一行的东西仍对准红绿灯（窗口顶下 27pt）。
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
const { UI_ZOOM_DICTS, UI_ZOOM_DARWIN_CSS, inDesktopShell } = loadClient(win);

test("界面大小中英文字典键一致", () => {
	assert.deepEqual(Object.keys(UI_ZOOM_DICTS.en).sort(), Object.keys(UI_ZOOM_DICTS.zh).sort());
});

test("只在桌面外壳、不在手机上", () => {
	assert.equal(inDesktopShell(), false);
	win.__qiaoBrand = true;
	assert.equal(inDesktopShell(), true);
	globalThis.__QIAO_PHONE__ = true;
	try {
		assert.equal(inDesktopShell(), false);
	} finally {
		delete globalThis.__QIAO_PHONE__;
		delete win.__qiaoBrand;
	}
});

/** 取 CSS 里某条声明的 calc(…)，代入缩放 z 和自身高度 h（50% 是 h/2），算出 CSS 像素。 */
function evalDecl(selectorPart, prop, z, h = 0) {
	const rule = UI_ZOOM_DARWIN_CSS.split("}").find((r) => r.includes(selectorPart));
	assert.ok(rule, selectorPart);
	const m = new RegExp(`${prop}:(?:0 )?(calc\\(.*?\\))(?:;|$)`).exec(rule.slice(rule.indexOf("{") + 1));
	assert.ok(m, `${selectorPart} ${prop}`);
	const expr = m[1].replace(/var\(--qiao-ui-zoom,1\)/g, String(z)).replace(/50%/g, String(h / 2)).replace(/px/g, "").replace(/^calc/, "");
	return Function(`return ${expr}`)();
}

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test("每一档顶栏都对准红绿灯，100% 时和原来一样", () => {
	for (const z of [1, 1.1, 1.25]) {
		// 侧栏顶条里的开关：不挪时中心在 25px（顶条 52 去掉 2px 底边距的一半）。
		near((25 + evalDecl("_toggle", "translate", z)) * z, 27);
		// 收起时的那组按钮：top 11，高度不论多少，中心都回到不缩放时的位置（11 + h/2 + 2）。
		for (const h of [28, 32]) near((11 + h / 2 + evalDecl("_leadingSeat", "translate", z, h)) * z, 13 + h / 2);
		near(evalDecl("_leadingSeat", "left", z) * z, 88);
		near(evalDecl("_frame']:is", "--dsh-frame-leading-clearance", z) * z, 88 + 72 * z);
		// 卡片顶上 6px 外边距加净空，中心在 27pt。
		near((6 + evalDecl("{--dsh-frame-top-clearance", "--dsh-frame-top-clearance", z) / 2) * z, 27);
	}
	near(evalDecl("_toggle", "translate", 1), 2);
	near(evalDecl("_leadingSeat", "translate", 1, 28), 2);
	near(evalDecl("{--dsh-frame-top-clearance", "--dsh-frame-top-clearance", 1), 42);
	near(evalDecl("_frame']:is", "--dsh-frame-leading-clearance", 1), 160);
	// 全屏（没有红绿灯）不改。
	for (const rule of UI_ZOOM_DARWIN_CSS.split("}").filter((r) => r.includes("--dsh") || r.includes("translate"))) assert.match(rule, /:not\(\[data-fullscreen\]\)/);
});

test("设置里的「界面大小」是一行：标题 + 一句说明 + 下拉（标准 / 大 / 特大）", () => {
	const w = { __qiaoBrand: true };
	let exported;
	const jsx = (type, props) => ({ type, props });
	const stubRequire = (name) => name === "react/jsx-runtime" ? { jsx, jsxs: jsx }
		: name === "react" ? { useState: () => [110, () => {}], useEffect: () => {} }
		: name === "dsh-qiao-ui" ? { SettingsRow: "SettingsRow", Select: "Select", Segmented: "Segmented" } : {};
	w.__ModuleLoader__ = { load: ({ factory }) => { exported = factory(stubRequire); } };
	new Function("window", readFileSync(CLIENT, "utf8"))(w);
	const prev = globalThis.window;
	globalThis.window = w;
	try {
		const row = exported.__test.UIZoomRow({ t: (key) => key });
		assert.equal(row.type, "SettingsRow");
		assert.equal(row.props.title, "title");
		assert.equal(row.props.desc, "description");
		assert.equal(row.props.control.type, "Select");
		assert.equal(row.props.control.props.size, "sm");
		assert.equal(row.props.control.props.value, "110");
		assert.deepEqual(row.props.control.props.options.map((o) => o.value), ["100", "110", "125"]);
	} finally {
		globalThis.window = prev;
	}
});

test("设置里 dsh 行的说明改短：每条一句、一行内（中文 ≤ 25 字），不写积分数", () => {
	const { SETTINGS_TEXT, settingsText } = loadClient({}).valueOf();
	for (const [ns, keys] of Object.entries(SETTINGS_TEXT)) for (const [key, text] of Object.entries(keys)) {
		assert.ok(text.zh.length <= 25, `${ns} ${key}: ${text.zh}`);
		assert.equal(text.zh.replace(/。$/, "").split(/[。；]/).length, 1, `${ns} ${key} 只一句`);
		assert.doesNotMatch(text.zh, /积分|\d+ ?点/);
		assert.doesNotMatch(text.zh, /。$/, "说明末尾不带句号");
		assert.doesNotMatch(text.en, /\.$/);
	}
	assert.equal(settingsText("conversation", "settings.enter.description", ["zh"]), "智能体运行时按 Enter 的发送方式");
	assert.equal(settingsText("conversation", "settings.enter.description", ["ja"]), undefined, "别的语言用 dsh 原文");
	assert.equal(settingsText("conversation", "other", ["zh"]), undefined);
});

test("界面大小的说明末尾不带句号", () => {
	assert.doesNotMatch(UI_ZOOM_DICTS.zh.description, /。$/);
	assert.doesNotMatch(UI_ZOOM_DICTS.en.description, /\.$/);
});

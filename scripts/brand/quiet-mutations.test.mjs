// node --test scripts/brand/quiet-mutations.test.mjs
// dsh-qiao-brand 盯整页的 MutationObserver 不为会动的头像、关系图标签层、流式输出的回答重扫整页（2026-12 发热）；
// 别处的变化照样扫。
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

const { quietOnly } = loadClient({});

/** 只认一个选择器的假元素：自己或祖先里有 quiet 就算在里面。 */
function el(quiet, parent = null) {
	return { nodeType: 1, parentElement: parent, closest: () => (quiet || (parent && parent.closest()) ? {} : null) };
}
const text = (parent) => ({ nodeType: 3, parentElement: parent });

test("只在头像、标签层、流式回答里的变化不触发扫描", () => {
	const avatar = el(true);
	const bubble = el(true);
	assert.equal(quietOnly([{ target: avatar }]), true);
	assert.equal(quietOnly([{ target: avatar }, { target: text(bubble) }]), true, "流式文字（characterData 的目标是文字节点）");
});

test("夹着别处的变化（换页、设置卡片、菜单）就照样扫", () => {
	const avatar = el(true);
	const page = el(false);
	assert.equal(quietOnly([{ target: avatar }, { target: page }]), false);
	assert.equal(quietOnly([{ target: text(page) }]), false);
	assert.equal(quietOnly([{ target: { nodeType: 3, parentElement: null } }]), false, "摘下来的文字节点：不确定就扫");
});

test("选择器覆盖头像、关系图标签层和两种回答", () => {
	const source = readFileSync(CLIENT, "utf8");
	const m = /const QUIET_MUTATIONS = "([^"]+)"/.exec(source);
	assert.ok(m);
	assert.deepEqual(m[1].split(",").sort(), [".qbt-av-live", ".qbt-bubble", ".qbt-stream", ".qgr-labels", "[data-chat-turn]"].sort());
});

test("Agent 右栏的标签栏补上 data-window-drag（外壳按它拖窗口）；只找右栏里的，已经有的不重复设", () => {
	const { markRightbarDrag, RIGHTBAR_HEADER } = loadClient({});
	assert.match(RIGHTBAR_HEADER, /_rightbarCol/);
	assert.match(RIGHTBAR_HEADER, /:not\(\[data-window-drag\]\)/);
	const header = { attrs: {}, setAttribute(name, value) { this.attrs[name] = value; } };
	let asked = null;
	markRightbarDrag({ querySelectorAll: (selector) => { asked = selector; return [header]; } });
	assert.equal(asked, RIGHTBAR_HEADER);
	assert.deepEqual(header.attrs, { "data-window-drag": "true" });
});

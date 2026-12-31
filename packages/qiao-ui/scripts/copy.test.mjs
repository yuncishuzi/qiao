// copyText 的最后一招（Qiao 外壳的原生剪贴板 qiao:copy:）：只在 Qiao 窗口自己的页面里用。
// 在 iframe 里（工作台包的页面）外壳不认这条消息（qiao app.go 的 frameGate），不能报「已复制」。
// 跑：node --test scripts/copy.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const umd = (source, require = () => undefined) => {
	const module = { exports: {} };
	new Function("exports", "module", "require", source)(module.exports, module, require);
	return module.exports;
};
const React = umd(await read("../vendor/react.production.min.js"));
const ReactDOM = umd(await read("../vendor/react-dom.production.min.js"), () => React);
const SOURCE = await read("../src/qiao-ui.js");

/** 浏览器剪贴板和 execCommand 都不行的页面；inFrame 时 window.top 是别的窗口。 */
function load({ inFrame }) {
	const posted = [];
	const window = { webkit: { messageHandlers: { external: { postMessage: (m) => posted.push(m) } } } };
	window.self = window;
	window.top = inFrame ? {} : window;
	const body = { appendChild() {}, removeChild() {} };
	const document = { activeElement: null, body, documentElement: { lang: "zh" }, createElement: () => ({ setAttribute() {}, style: {}, select() {} }), execCommand: () => false, contains: () => false };
	const scope = { window, document, navigator: {}, console };
	scope.globalThis = scope;
	vm.runInNewContext(SOURCE, scope);
	return { ui: scope.createQiaoUI(React, ReactDOM), posted };
}

test("Qiao 窗口自己的页面：浏览器剪贴板不行时交给外壳，算复制了", async () => {
	const { ui, posted } = load({ inFrame: false });
	assert.equal(await ui.copyText("你好"), true);
	assert.deepEqual(posted, ["qiao:copy:你好"]);
});

test("iframe 里：不发外壳消息（发了也被丢），报没复制", async () => {
	const { ui, posted } = load({ inFrame: true });
	assert.equal(await ui.copyText("你好"), false);
	assert.deepEqual(posted, []);
});

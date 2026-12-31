// 移动端组件在真浏览器里的行为测试（焦点、系统选区、键盘、点按）：Mac 上 `node --test scripts/mobile-dom.test.mjs`。
// 用本机的 Chrome（无头，DevTools 协议，Node 自带 WebSocket）打开 preview/mobile/index.html（源码直接加载），
// 在页面里另建一份 ui / m 挂测试用的组件；点按、按键走 Input.dispatch*（真的按下 / 抬起，默认动作——清选区、移焦点——照常发生）。
// 找不到 Chrome（CHROME 环境变量、Mac 的 Google Chrome、Linux 的 chromium）时整组跳过。
// 另外把整个预览页（浅色、深色）各加载一遍，不许有报错。
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const CHROME = [process.env.CHROME, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/chromium", "/usr/bin/google-chrome", "/usr/bin/chromium-browser"].find((p) => p && existsSync(p));
const GALLERY = pathToFileURL(new URL("../preview/mobile/index.html", import.meta.url).pathname).href;
const skip = CHROME ? false : "没有 Chrome / Chromium";

let browser = null;

/** 起一个无头 Chrome，返回一个页面会话：send(method, params)、事件监听、关闭。 */
async function launch() {
	const dir = await mkdtemp(join(tmpdir(), "qum-dom-"));
	const args = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--allow-file-access-from-files", "--window-size=430,932", "about:blank"];
	if (process.getuid && process.getuid() === 0) args.push("--no-sandbox");
	const proc = spawn(CHROME, args, { stdio: ["ignore", "ignore", "pipe"] });
	const wsUrl = await new Promise((resolve, reject) => {
		let buf = "";
		const timer = setTimeout(() => reject(new Error("Chrome 20 秒内没起来")), 20000);
		proc.stderr.on("data", (d) => {
			buf += d;
			const m = /DevTools listening on (ws:\S+)/.exec(buf);
			if (m) {
				clearTimeout(timer);
				resolve(m[1]);
			}
		});
		proc.on("exit", (code) => reject(new Error("Chrome 退出 " + code)));
	});
	const ws = new WebSocket(wsUrl);
	await new Promise((resolve, reject) => {
		ws.onopen = resolve;
		ws.onerror = reject;
	});
	let seq = 0;
	const pending = new Map();
	const listeners = new Set();
	ws.onmessage = (ev) => {
		const msg = JSON.parse(ev.data);
		if (msg.id && pending.has(msg.id)) {
			const { resolve, reject } = pending.get(msg.id);
			pending.delete(msg.id);
			if (msg.error) reject(new Error(msg.error.message));
			else resolve(msg.result);
		} else for (const f of listeners) f(msg);
	};
	const raw = (method, params = {}, sessionId) =>
		new Promise((resolve, reject) => {
			const id = ++seq;
			pending.set(id, { resolve, reject });
			ws.send(JSON.stringify({ id, method, params, sessionId }));
		});
	const { targetId } = await raw("Target.createTarget", { url: "about:blank" });
	const { sessionId } = await raw("Target.attachToTarget", { targetId, flatten: true });
	const send = (method, params) => raw(method, params, sessionId);
	await send("Page.enable");
	await send("Runtime.enable");
	await send("Log.enable");
	return {
		send,
		on: (f) => (listeners.add(f), () => listeners.delete(f)),
		async close() {
			try {
				ws.close();
			} catch {}
			proc.kill();
			await new Promise((r) => setTimeout(r, 200));
			await rm(dir, { recursive: true, force: true }).catch(() => {});
		},
	};
}

/**
 * 不算报错的：Chrome 拦下没点过页面时的 navigator.vibrate（介入提示，不是页面出错）；
 * 头像演示里故意给的坏图片地址（演示加载失败回到首字）。
 */
const EXPECTED = [/Blocked call to navigator\.vibrate/, /ERR_INVALID_URL data:image\/png;base64,x/];

/** 打开一个地址，等 load；返回这段时间里的报错（console.error、未捕获异常、Log error）。 */
async function open(url, settle = 600) {
	const errors = [];
	const off = browser.on((msg) => {
		if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
		if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") errors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
		if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") errors.push(msg.params.entry.text + " " + (msg.params.entry.url || ""));
	});
	const loaded = new Promise((resolve) => {
		const stop = browser.on((msg) => {
			if (msg.method === "Page.loadEventFired") {
				stop();
				resolve();
			}
		});
	});
	await browser.send("Page.navigate", { url });
	await loaded;
	await new Promise((r) => setTimeout(r, settle));
	off();
	return errors.filter((e) => !EXPECTED.some((re) => re.test(e)));
}

/** 在页面里跑一段（async）代码，拿回可序列化的结果。 */
async function run(fn, ...args) {
	const expression = `(${fn})(window.T, ...${JSON.stringify(args)})`;
	const r = await browser.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
	if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
	return r.result.value;
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** 元素中心（页面坐标）。 */
const center = (sel) =>
	run((T, s) => {
		const el = document.querySelector(s);
		if (!el) throw new Error("找不到 " + s);
		// 在视口外（内容比屏幕长）先滚进来，再按它的中心点
		const r0 = el.getBoundingClientRect();
		if (r0.bottom > innerHeight || r0.top < 0) el.scrollIntoView({ block: "center" });
		const r = el.getBoundingClientRect();
		return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
	}, sel);
/** 真的鼠标点一下。 */
async function click(sel) {
	const { x, y } = await center(sel);
	for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await browser.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
	await pause(60);
}
/** 真的手指点一下（触摸）。 */
async function tap(sel) {
	const { x, y } = await center(sel);
	await browser.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
	await browser.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	await pause(80);
}
/** 在当前焦点上按回车。 */
async function enter() {
	await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
	await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
	await pause(60);
}

/** 按一个键（keyDown + keyUp）：name 如 "ArrowDown" / "Escape" / "Enter"。 */
const KEYS = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27, Tab: 9, ArrowRight: 39, ArrowLeft: 37 };
async function press(name) {
	const k = { key: name, code: name, windowsVirtualKeyCode: KEYS[name] };
	await browser.send("Input.dispatchKeyEvent", Object.assign({ type: "keyDown" }, k, name === "Enter" ? { text: "\r" } : {}));
	await browser.send("Input.dispatchKeyEvent", Object.assign({ type: "keyUp" }, k));
	await pause(60);
}
/** 往有焦点的输入框里打字（真的输入事件）。 */
async function type(text) {
	await browser.send("Input.insertText", { text });
	await pause(60);
}

/** 页面里的测试工具：另建一份 ui / m（预览页自己那份不动），mount(元素) 挂在一个铺满的 MobileRoot 里。 */
const SETUP = () => {
	// 预览页自己的内容（吸顶工具条）会盖住测试的东西：藏起来
	document.getElementById("root").style.display = "none";
	const ui = createQiaoUI(React, ReactDOM);
	ui.setLocale("zh");
	const m = createQiaoMobile(React, ReactDOM, ui);
	const h = React.createElement;
	let root = null;
	let host = null;
	const wait = (ms) => new Promise((r) => setTimeout(r, ms || 0));
	window.T = {
		ui,
		m,
		h,
		log: [],
		wait,
		async mount(el) {
			if (root) root.unmount();
			if (host) host.remove();
			host = document.createElement("div");
			host.id = "t-host";
			host.style.cssText = "position:fixed;inset:0;z-index:2147483000;overflow:auto";
			document.body.appendChild(host);
			root = ReactDOM.createRoot(host);
			ReactDOM.flushSync(() => root.render(h(m.MobileRoot, null, el)));
			await wait(80);
		},
		async render(el) {
			ReactDOM.flushSync(() => root.render(h(m.MobileRoot, null, el)));
			await wait(80);
		},
		attr: (sel, name) => {
			const el = document.querySelector(sel);
			return el ? el.getAttribute(name) : "__none__";
		},
		has: (sel) => !!document.querySelector(sel),
	};
	return true;
};

before(async () => {
	if (skip) return;
	browser = await launch();
	await browser.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
});
after(async () => {
	if (browser) await browser.close();
});

test("预览页：浅色、深色整页加载（全部演示），没有报错、没有演示出错", { skip }, async () => {
	for (const q of ["", "?mode=dark", "?mode=dark&lang=en&palette=plum"]) {
		const errors = await open(GALLERY + q, 1500);
		assert.deepEqual(errors, [], "报错 " + q);
		const r = await run(() => ({ shots: document.querySelectorAll(".mg-shot").length, broken: Array.from(document.querySelectorAll(".mg-missing")).map((e) => e.textContent) }));
		assert.ok(r.shots >= 50, "演示数 " + r.shots);
		assert.deepEqual(r.broken, [], "演示出错 " + q);
	}
});

test("页面工具就绪", { skip }, async () => {
	const errors = await open(GALLERY + "?only=__none__", 300);
	assert.deepEqual(errors, []);
	assert.equal(await run(`(${SETUP})`), true);
});

test("G3 ActionSheet modal={false} keepSelection：没有遮罩、不抢焦点、点按（鼠标和手指）不清页面选区；onClick 返回 false 不关", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		const App = () => {
			const [label, setLabel] = React.useState("复制全文");
			return h(
				"div",
				null,
				h("p", { id: "t-text", style: { padding: 80, fontSize: 18 } }, "长按选中的这一段字"),
				h("button", { id: "t-before" }, "原来的焦点"),
				h(m.ActionSheet, {
					open: true,
					modal: false,
					keepSelection: true,
					cancelText: false,
					onClose: (r) => T.log.push("close:" + r),
					actions: [
						{ key: "copy", label, onClick: () => (T.log.push("copy"), setLabel("已复制"), false) },
						{ key: "quote", label: "引用", onClick: () => T.log.push("quote") },
					],
				})
			);
		};
		await T.mount(h(App));
		document.getElementById("t-before").focus();
		await T.wait(80);
		const sel = getSelection();
		sel.removeAllRanges();
		const range = document.createRange();
		range.selectNodeContents(document.getElementById("t-text"));
		sel.addRange(range);
	});
	assert.equal(await run((T) => T.has(".qum-overlay")), false, "不模态：没有遮罩");
	assert.equal(await run(() => document.activeElement && document.activeElement.id), "t-before", "打开时不抢焦点");
	assert.equal(await run((T) => T.attr(".qum-as", "aria-modal")), null);
	await click(".qum-as-item:nth-child(1)");
	let r = await run((T) => ({ log: T.log, sel: getSelection().toString(), focus: document.activeElement.id, label: document.querySelector(".qum-as-item").textContent, open: T.attr(".qum-as", "data-state") }));
	assert.deepEqual(r.log, ["copy"], "鼠标点：触发一次");
	assert.equal(r.sel, "长按选中的这一段字", "鼠标按下没清选区");
	assert.equal(r.focus, "t-before", "鼠标按下没移焦点");
	assert.equal(r.label, "已复制", "开着时文字跟着变");
	assert.equal(r.open, "open", "onClick 返回 false：不关");
	await tap(".qum-as-item:nth-child(2)");
	r = await run((T) => ({ log: T.log, sel: getSelection().toString() }));
	assert.deepEqual(r.log, ["copy", "quote", "close:select"], "手指点：抬起时触发一次，然后关");
	assert.equal(r.sel, "长按选中的这一段字", "手指按下没清选区");
});

test("G3 对照：缺省（模态）的 ActionSheet 有遮罩、焦点移进面板；Sheet modal={false} 也不抢焦点", { skip }, async () => {
	// 先有焦点、再打开面板
	const openWith = (kind) =>
		run(async (T, kind) => {
			const { h, m } = T;
			const page = (open) =>
				h(
					"div",
					null,
					h("button", { id: "t-before" }, "焦点"),
					kind === "as" ? h(m.ActionSheet, { open, onClose() {}, actions: [{ key: "a", label: "一" }] }) : h(m.Sheet, { open, modal: false, onClose() {}, title: "面板" }, "正文")
				);
			await T.mount(page(false));
			document.getElementById("t-before").focus();
			await T.render(page(true));
			await T.wait(120);
		}, kind);
	await openWith("as");
	assert.equal(await run((T) => T.has(".qum-overlay")), true);
	assert.equal(await run(() => !!document.activeElement.closest(".qum-as")), true);
	await openWith("sheet");
	assert.equal(await run((T) => T.has(".qum-sheet")), true);
	assert.equal(await run((T) => T.has(".qum-overlay")), false);
	assert.equal(await run(() => document.activeElement.id), "t-before");
});

test("G4 CheckList / Selector：点已选中项报 onReselect，不报 onChange；点别的照常 onChange", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		const opts = [{ value: "a", label: "甲" }, { value: "b", label: "乙" }];
		await T.mount(
			h(
				"div",
				null,
				h(m.CheckList, { id: "t-cl", options: opts, value: "a", onChange: (v) => T.log.push("cl-change:" + v), onReselect: (v, o) => T.log.push("cl-again:" + v + ":" + o.label) }),
				h(m.Selector, { id: "t-sel", options: opts, value: "b", onChange: (v) => T.log.push("sel-change:" + v), onReselect: (v) => T.log.push("sel-again:" + v) })
			)
		);
	});
	await click("#t-cl [role=option]:nth-child(1)");
	await click("#t-cl [role=option]:nth-child(2)");
	await click("#t-sel button:nth-child(2)");
	await click("#t-sel button:nth-child(1)");
	assert.deepEqual(await run((T) => T.log), ["cl-again:a:甲", "cl-change:b", "sel-again:b", "sel-change:a"]);
});

test("G5 Cell：传入的 role / aria-checked 不被盖掉；checked 自动 role=radio + 打勾", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		await T.mount(
			h(
				m.CellGroup,
				null,
				h(m.Cell, { id: "c1", title: "一", role: "radio", "aria-checked": true, onClick() {} }),
				h(m.Cell, { id: "c2", title: "二", checked: true, onClick() {} }),
				h(m.Cell, { id: "c3", title: "三", checked: false, onClick() {} }),
				h(m.Cell, { id: "c4", title: "四", role: "option", "aria-selected": true, onClick() {} }),
				h(m.Cell, { id: "c5", title: "五", onClick() {} })
			)
		);
	});
	const r = await run((T) => ["c1", "c2", "c3", "c4", "c5"].map((id) => [T.attr("#" + id, "role"), T.attr("#" + id, "aria-checked"), T.attr("#" + id, "aria-selected"), T.has("#" + id + " .qum-cell-check"), T.has("#" + id + " .qum-cell-arrow")]));
	assert.deepEqual(r, [
		["radio", "true", null, false, true],
		["radio", "true", null, true, false],
		["radio", "false", null, false, false],
		["option", null, "true", false, true],
		["button", null, null, false, true],
	]);
});

test("G6 Cell action：第二个点按区和整行不嵌套；在 action 上回车只触发 action，点内容触发整行", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		await T.mount(
			h(
				m.CellGroup,
				null,
				h(m.Cell, { id: "row", title: "我的 MacBook", desc: "在线", onClick: () => T.log.push("row"), action: { label: "更多", icon: h(T.ui.Icons.More), onClick: () => T.log.push("more") } })
			)
		);
	});
	const shape = await run(() => {
		const act = document.querySelector("#row .qum-cell-action");
		const hit = document.querySelector("#row .qum-cell-hit");
		return { nested: !!act.parentElement.closest("button,[role=button]"), rowRole: document.querySelector("#row").getAttribute("role"), hitName: hit.getAttribute("aria-labelledby") ? document.getElementById(hit.getAttribute("aria-labelledby")).textContent : null, actName: act.getAttribute("aria-label") };
	});
	assert.deepEqual(shape, { nested: false, rowRole: null, hitName: "我的 MacBook", actName: "更多" });
	await run(() => document.querySelector("#row .qum-cell-action").focus());
	await enter();
	assert.deepEqual(await run((T) => T.log), ["more"], "action 上回车");
	await run(() => document.querySelector("#row .qum-cell-hit").focus());
	await enter();
	assert.deepEqual(await run((T) => T.log), ["more", "row"], "整行点按区上回车");
	await click("#row .qum-cell-title");
	await click("#row .qum-cell-action");
	assert.deepEqual(await run((T) => T.log), ["more", "row", "row", "more"], "点标题 → 整行；点 action → 只 action");
});

test("G13 Segmented：aria-label / aria-labelledby 透传到 radiogroup", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		await T.mount(h("div", null, h(m.Segmented, { id: "s1", "aria-label": "外观", options: [{ value: 1, label: "一" }, { value: 2, label: "二" }] }), h(m.Segmented, { "aria-labelledby": "lab", options: [{ value: 1, label: "一" }] })));
	});
	assert.deepEqual(await run(() => Array.from(document.querySelectorAll(".qum-seg")).map((e) => [e.getAttribute("role"), e.getAttribute("aria-label"), e.getAttribute("aria-labelledby")])), [
		["radiogroup", "外观", null],
		["radiogroup", null, "lab"],
	]);
});

test("G15 Cell 里的行内输入：点行上别处聚焦输入框；行标题是它的名字", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		await T.mount(h(m.CellGroup, null, h(m.Cell, { id: "f", title: "名字", extra: h(m.Input, { variant: "flush", defaultValue: "小巧", placeholder: "写个名字" }) })));
	});
	await click("#f .qum-cell-title");
	const r = await run(() => {
		const inp = document.querySelector("#f input");
		return { focused: document.activeElement === inp, name: document.getElementById(inp.getAttribute("aria-labelledby")).textContent, flush: inp.closest(".qum-input").getAttribute("data-variant"), align: getComputedStyle(inp).textAlign };
	});
	assert.deepEqual(r, { focused: true, name: "名字", flush: "flush", align: "right" });
});

test("G11 手机模式：Dialog / Drawer 画成移动端 Sheet，Dropdown 是移动端 ActionSheet，Tooltip 不出；关掉 / PhoneMode on={false} 回到桌面", { skip }, async () => {
	try {
		await run(async (T) => {
			const { h, m, ui } = T;
			T.log = [];
			m.enablePhoneMode();
			const btn = h(ui.Button, { id: "t-btn" }, "确定");
			T.view = (extra, noDialog) =>
				h(
					"div",
					null,
					noDialog ? null : h(ui.Dialog, { open: true, title: "新建助手", onClose() {}, footer: btn }, "正文"),
					h(ui.Tooltip, { content: "提示" }, h("button", { id: "t-tip" }, "有提示")),
					h(ui.Dropdown, { trigger: h("button", { id: "t-dd" }, "菜单"), items: [{ key: "rename", label: "重命名" }, { key: "del", label: "删除", danger: true }], onSelect: (k) => T.log.push("pick:" + k) }),
					extra || null
				);
			await T.mount(T.view());
		});
		let r = await run((T) => ({ sheet: T.has(".qum-sheet .qum-bridge-foot #t-btn"), title: document.querySelector(".qum-sheet-title")?.textContent, desk: T.has(".qu-dialog") }));
		assert.deepEqual(r, { sheet: true, title: "新建助手", desk: false });
		assert.equal(await run((T) => T.has("#t-tip") && !T.has(".qu-tip")), true);
		await run(async (T) => {
			await T.mount(T.view(null, true));
			await T.wait(400);
		});
		await click("#t-dd");
		await pause(300);
		assert.equal(await run((T) => document.querySelectorAll(".qum-as .qum-as-item").length >= 2), true, "移动端底部菜单");
		await click(".qum-as .qum-as-item:nth-child(1)");
		assert.deepEqual(await run((T) => T.log), ["pick:rename"]);
		// 已经挂着的树：全局关掉后跟着重画成桌面的
		await run(async (T) => {
			await T.mount(T.view());
			T.m.enablePhoneMode(false);
			await T.wait(100);
		});
		r = await run((T) => ({ sheet: T.has(".qum-bridge-foot"), desk: T.has(".qu-dialog") }));
		assert.deepEqual(r, { sheet: false, desk: true }, "全局关掉");
		await run(async (T) => {
			const { h, m } = T;
			m.enablePhoneMode();
			await T.mount(h(m.PhoneMode, { on: false }, T.view()));
			await T.wait(100);
		});
		r = await run((T) => ({ sheet: T.has(".qum-bridge-foot"), desk: T.has(".qu-dialog") }));
		assert.deepEqual(r, { sheet: false, desk: true }, "子树关掉优先");
		await run((T) => T.m.enablePhoneMode(false));
	} finally {
		// 中途失败也要关掉，不然后面的测试都在手机模式里
		await run((T) => T.m.enablePhoneMode(false)).catch(() => {});
	}
});

test("G11 不在 MobileRoot 里的桌面 Dialog：手机模式下自己在 body 上挂一层 MobileRoot", { skip }, async () => {
	try {
		await run(async (T) => {
			const { h, m, ui } = T;
			m.enablePhoneMode();
			const div = document.createElement("div");
			document.body.appendChild(div);
			T.bare = ReactDOM.createRoot(div);
			ReactDOM.flushSync(() => T.bare.render(h(ui.ConfirmDialog, { open: true, title: "删除这个助手？", onConfirm() {}, onCancel() {} }, "删了找不回来")));
			await T.wait(150);
		});
		const r = await run((T) => ({ root: T.has("body > .qum-bridge-root .qum-sheet"), btns: document.querySelectorAll(".qum-bridge-root .qum-bridge-foot .qu-btn").length }));
		assert.deepEqual(r, { root: true, btns: 2 });
		await run(async (T) => {
			T.bare.unmount();
			T.m.enablePhoneMode(false);
		});
	} finally {
		// 中途失败也要关掉，不然后面的测试都在手机模式里
		await run((T) => T.m.enablePhoneMode(false)).catch(() => {});
	}
});

test("G11 之后手机模式是关着的（上面两条中途失败也在 finally 里关掉），后面的测试画的是桌面组件", { skip }, async () => {
	await run(async (T) => {
		const { h, ui } = T;
		await T.mount(h(ui.Dialog, { open: true, title: "桌面", onClose() {} }, "正文"));
		await T.wait(100);
	});
	assert.deepEqual(await run((T) => ({ desk: T.has(".qu-dialog"), sheet: T.has(".qum-sheet") })), { desk: true, sheet: false });
	await run((T) => T.mount(T.h("div")));
});

test("G1 / G2 / G7：文字钮、可点标题、聊天页头、面包屑", { skip }, async () => {
	await run(async (T) => {
		const { h, m, ui } = T;
		T.log = [];
		await T.mount(
			h(
				"div",
				null,
				h(m.NavBar, {
					id: "nb",
					title: "技能",
					back: true,
					onBack() {},
					titleIcon: h("i", { id: "ti" }),
					onTitleClick: () => T.log.push("title"),
					right: [h(m.NavBar.Button, { key: 1, text: "完成", onClick: () => T.log.push("done") }), h(m.NavBar.Button, { key: 2, text: "2 件等你确认", icon: h(ui.Icons.Tasks), tone: "warn", fill: true, label: "任务板 · 2 件等你确认" })],
				}),
				h("div", { style: { position: "relative", height: 160, marginTop: 40 } }, h(m.NavBar, { variant: "float", title: "小巧", status: "工作中", statusTone: "busy", avatar: h(m.Avatar, { name: "巧", size: 52 }), back: true, onBack: () => T.log.push("back"), onTitleClick: () => T.log.push("face"), right: [h(m.NavBar.Button, { key: "g", icon: h(ui.Icons.Globe), label: "浏览器", visible: true })] })),
				h(m.Breadcrumb, { items: [{ key: "/", label: "电脑" }, { key: "/a", label: "文稿" }, { key: "/a/b", label: "周报" }], onSelect: (it, i) => T.log.push("crumb:" + it.key + ":" + i) })
			)
		);
	});
	const r = await run(() => {
		const btns = Array.from(document.querySelectorAll(".qum-navbar-bar .qum-navbar-side[data-side=right] .qum-navbar-btn"));
		return {
			texts: btns.map((b) => [b.textContent, b.getAttribute("data-tone"), b.getAttribute("aria-label")]),
			titleBtn: document.querySelector(".qum-navbar-bar .qum-navbar-titlebtn")?.tagName,
			floatCenter: document.querySelector(".qum-navbar-float-center")?.getAttribute("aria-label"),
			fabs: document.querySelectorAll(".qum-navbar-float .qum-navbar-btn").length,
			current: document.querySelector(".qum-crumbs [aria-current=page]")?.textContent,
			crumbBtns: document.querySelectorAll(".qum-crumbs-btn").length,
		};
	});
	assert.deepEqual(r, {
		texts: [
			["完成", null, null],
			["2 件等你确认", "warn", "任务板 · 2 件等你确认"],
		],
		titleBtn: "BUTTON",
		floatCenter: "小巧 · 工作中",
		fabs: 2,
		current: "周报",
		crumbBtns: 2,
	});
	await click(".qum-navbar-bar .qum-navbar-titlebtn");
	await click(".qum-navbar-float-center");
	await click(".qum-crumbs-btn");
	assert.deepEqual(await run((T) => T.log), ["title", "face", "crumb:/:0"]);
});

test("G8 / G9 / G10 / G12：色块 / 图像格、头像放外部内容 + 状态、新图标、文件卡进度 / 失败、音视频卡", { skip }, async () => {
	await run(async (T) => {
		const { h, m, ui } = T;
		T.log = [];
		await T.mount(
			h(
				"div",
				null,
				h(m.Selector, { id: "sw", variant: "swatch", value: "cocoa", options: [{ value: "cocoa", label: "巧克力", color: "#96502c" }, { value: "plum", label: "绛紫", color: "#7b3f9e" }] }),
				h(m.Selector, { id: "im", variant: "image", value: "p1", options: [{ value: "p1", label: "预设一", image: h("i", { className: "face" }) }, { value: "p2", label: "预设二", image: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }] }),
				h(m.Avatar, { id: "av", size: 40, status: "working", name: "巧" }, h("canvas", { width: 40, height: 40 })),
				h(m.FileCard, { id: "fc", name: "周报.pdf", size: 1024, progress: true, progressText: "已下载 1.2 MB", transfer: "download" }),
				h(m.FileCard, { id: "fe", name: "周报.pdf", error: "网络断了" }),
				h(m.FileCard, { id: "fs", className: "fs", name: "周报.pdf", status: "error", transfer: "download", error: "电脑上找不到这个文件了", onRetry: () => {} }),
				h(m.MediaCard, { id: "mc", kind: "audio", name: "录音.m4a", onPlay: () => T.log.push("play") }),
				h(m.MediaCard, { id: "mv", kind: "video", name: "演示.mp4", src: "data:video/mp4;base64," })
			)
		);
	});
	const r = await run((T) => ({
		swatch: Array.from(document.querySelectorAll(".qum-selector[data-variant=swatch] .qum-selector-item")).map((b) => [b.getAttribute("aria-checked"), !!b.querySelector(".qum-selector-swatch svg"), b.textContent]),
		image: Array.from(document.querySelectorAll(".qum-selector[data-variant=image] .qum-selector-item")).map((b) => [b.getAttribute("aria-label"), !!b.querySelector(".qum-selector-tick")]),
		avatar: [T.attr(".qum-avatar", "aria-label"), T.has(".qum-avatar-face[data-content] canvas"), T.attr(".qum-avatar-status", "data-status")],
		indet: T.has(".qum-file-progress[data-indeterminate]"),
		sub: document.querySelector(".qum-file .qum-file-sub").textContent,
		err: document.querySelectorAll(".qum-file-error")[0]?.textContent,
		video: T.has(".qum-media[data-kind=video] video.qum-media-el"),
		// 失败又有原因：第二行写原因，不另起一行；只有原因的那一行红字和文件名对齐
		failed: [document.querySelector(".fs .qum-file-sub").textContent, !!document.querySelector(".fs .qum-file-error")],
		errAlign: Math.round(document.querySelectorAll(".qum-file-error")[0].getBoundingClientRect().left + parseFloat(getComputedStyle(document.querySelectorAll(".qum-file-error")[0]).paddingLeft) - document.querySelectorAll(".qum-file-error")[0].closest(".qum-file").querySelector(".qum-file-name").getBoundingClientRect().left),
		icons: ["NewChat", "Scan", "Sliders", "Quote", "Stop", "StopFill", "Tasks", "Chart", "Bot", "Swap", "UserOff", "LogOut", "Motion", "Share", "Feedback", "Handset", "Mail", "Image", "Camera", "Face", "Fingerprint"].filter((k) => typeof T.ui.Icons[k] !== "function" || T.ui.Icons[k].vb !== 24),
	}));
	assert.deepEqual(r, {
		swatch: [
			["true", true, "巧克力"],
			["false", false, "绛紫"],
		],
		image: [
			["预设一", true],
			["预设二", false],
		],
		avatar: ["巧，工作中", true, "working"],
		indet: true,
		sub: "已下载 1.2 MB",
		err: "网络断了",
		video: true,
		failed: ["电脑上找不到这个文件了", false],
		errAlign: 0,
		icons: [],
	});
	await click(".qum-media-play");
	assert.deepEqual(await run((T) => T.log), ["play"]);
});

test("FileGroup：一张卡一行一个文件、行之间细线、超过 max 收成「查看全部 N 个」；行里的文件卡去掉自己的底和边框", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		const files = ["a.xlsx", "b.md", "c.pdf", "d.txt"];
		await T.mount(
			h(
				"div",
				null,
				h(m.FileGroup, { className: "g1", title: "交付了 4 个文件", max: 2, onMore: () => T.log.push("more") }, files.map((name) => h(m.FileCard, { key: name, name, onClick: () => T.log.push(name) }))),
				h(m.FileGroup, { className: "g2", max: 2 }, files.map((name) => h("div", { key: name, className: "hold" }, h(m.FileCard, { name })))),
				// 外层是按内容宽度居中的 flex 竖排（Bot 聊天的交付区）：组还是和外层一样宽，不因为长名字撑出去
				h("div", { className: "narrow", style: { display: "flex", flexDirection: "column", alignItems: "center", width: "200px" } }, h(m.FileGroup, { title: "交付了 2 个文件" }, h(m.FileCard, { name: "一个名字特别特别特别特别特别长的交付文件-final-final-v3.pdf" }), h(m.FileCard, { name: "b.md" })))
			)
		);
	});
	const r = await run((T) => {
		const g1 = document.querySelector(".g1");
		const g2 = document.querySelector(".g2");
		const card = g1.querySelector(".qum-filegroup-row .qum-file");
		const style = getComputedStyle(card);
		return {
			head: g1.querySelector(".qum-filegroup-head").textContent,
			rows: g1.querySelectorAll(".qum-filegroup-row").length,
			more: g1.querySelector(".qum-filegroup-more")?.textContent,
			line: getComputedStyle(g1.querySelectorAll(".qum-filegroup-row")[1], "::before").borderTopStyle,
			first: getComputedStyle(g1.querySelectorAll(".qum-filegroup-row")[0], "::before").content,
			bare: [style.backgroundColor, style.boxShadow],
			narrow: (() => {
				const outer = document.querySelector(".narrow").getBoundingClientRect();
				const group = document.querySelector(".narrow .qum-filegroup").getBoundingClientRect();
				return [Math.round(group.left - outer.left), Math.round(group.width - outer.width)];
			})(),
			noOnMore: [g2.querySelectorAll(".qum-filegroup-row .hold .qum-file").length, !!g2.querySelector(".qum-filegroup-more"), !!g2.querySelector(".qum-filegroup-head")],
		};
	});
	assert.deepEqual(r, { head: "交付了 4 个文件", rows: 2, more: "查看全部 4 个", line: "solid", first: "none", bare: ["rgba(0, 0, 0, 0)", "none"], narrow: [0, 0], noOnMore: [4, false, false] });
	await click(".g1 .qum-filegroup-row:nth-child(2) .qum-file");
	await click(".g1 .qum-filegroup-more");
	assert.deepEqual(await run((T) => T.log), ["b.md", "more"]);
});

test("G15 只认这一行的 flush 输入框：普通输入框、只读、滑块点标题不聚焦；focusField 打开后普通输入框也聚焦", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		await T.mount(
			h(
				m.CellGroup,
				null,
				h(m.Cell, { id: "plain", title: "普通", desc: "说明" }, h(m.Input, { defaultValue: "x" })),
				h(m.Cell, { id: "ro", title: "只读", extra: h(m.Input, { variant: "flush", readOnly: true, defaultValue: "x" }) }),
				h(m.Cell, { id: "range", title: "滑块", extra: h(m.Input, { variant: "flush", type: "range" }) }),
				h(m.Cell, { id: "opt", title: "打开了", focusField: true }, h(m.Textarea, { defaultValue: "x" }))
			)
		);
	});
	const focused = async (id) => {
		await run(() => document.activeElement && document.activeElement.blur());
		await click("#" + id + " .qum-cell-title");
		return run((T, id) => !!document.activeElement && document.querySelector("#" + id).contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName), id);
	};
	assert.equal(await focused("plain"), false, "普通输入框");
	assert.equal(await focused("ro"), false, "只读");
	assert.equal(await focused("range"), false, "滑块");
	assert.equal(await focused("opt"), true, "focusField");
	assert.equal(await run(() => document.querySelector("#plain input").getAttribute("aria-labelledby")), null, "普通输入框不拿行标题当名字");
});

test("G15 行标题只给这一行的 flush 输入框：弹层里的输入框、有 <label for> 的不拿", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		await T.mount(
			h(
				m.CellGroup,
				null,
				h(m.Cell, {
					id: "row",
					title: "行标题",
					extra: [h(m.Input, { key: "a", id: "own", variant: "flush" }), h(m.Sheet, { key: "s", open: true, modal: false, title: "面板" }, h(m.Input, { id: "in-sheet", variant: "flush" }))],
				}),
				h(m.Cell, { id: "lab", title: h("label", { htmlFor: "lab-in" }, "自己的名字"), extra: h(m.Input, { id: "lab-in", variant: "flush" }) })
			)
		);
		await T.wait(120);
	});
	const r = await run(() => {
		const name = (id) => {
			const v = document.getElementById(id).getAttribute("aria-labelledby");
			return v ? document.getElementById(v).textContent : null;
		};
		return { own: name("own"), sheet: name("in-sheet"), lab: name("lab-in"), inSheet: !!document.getElementById("in-sheet").closest(".qum-sheet") };
	});
	assert.deepEqual(r, { own: "行标题", sheet: null, lab: null, inSheet: true });
});

/* ------------------------------------------------------------ 0.16.2 */

test("Composer mentions：打 @ 出列表、焦点一直在输入框；↑↓ 换高亮（aria-activedescendant）、回车插入、Esc 收起不关别的、点一项也不失焦", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		const App = () => {
			const [v, setV] = React.useState("");
			T.value = v;
			m.useBack(true, () => (T.log.push("back"), true));
			return h(
				"div",
				{ style: { position: "absolute", left: 0, right: 0, bottom: 0 } },
				h(m.Composer, { value: v, onValueChange: setV, mentions: { items: [{ key: "xq", label: "小巧" }, { key: "xz", label: "写作助手", desc: "周报" }, { key: "sj", label: "数据分析" }], onPick: (it) => void T.log.push("pick:" + it.key) } })
			);
		};
		await T.mount(h(App));
		document.querySelector(".qum-composer-input").focus();
	});
	const state = () =>
		run((T) => {
			const ta = document.querySelector(".qum-composer-input");
			const act = ta.getAttribute("aria-activedescendant");
			return { focus: document.activeElement === ta, open: !!document.querySelector(".qum-mention"), items: Array.from(document.querySelectorAll(".qum-mention-item")).map((e) => e.querySelector(".qum-mention-label").textContent), active: act ? document.getElementById(act).querySelector(".qum-mention-label").textContent : null, value: T.value, caret: ta.selectionStart, log: T.log.slice() };
		});
	await type("看下 @写");
	let s = await state();
	assert.deepEqual([s.focus, s.items, s.active], [true, ["写作助手"], "写作助手"]);
	await press("Enter");
	s = await state();
	assert.deepEqual([s.focus, s.open, s.value, s.caret, s.log], [true, false, "看下 @写作助手 ", 9, ["pick:xz"]], "回车插入、光标在空格后、焦点没走");
	await type("@");
	s = await state();
	assert.deepEqual(s.items, ["小巧", "写作助手", "数据分析"]);
	await press("ArrowDown");
	await press("ArrowDown");
	assert.equal((await state()).active, "数据分析");
	await press("ArrowUp");
	assert.equal((await state()).active, "写作助手");
	await press("Escape");
	s = await state();
	assert.deepEqual([s.open, s.focus, s.log], [false, true, ["pick:xz"]], "Esc 只收列表，不去关页面 / 弹层");
	await type("数");
	assert.equal((await state()).open, false, "同一个 @ 收起后不再弹");
	await type(" @小");
	await click(".qum-mention-item");
	s = await state();
	assert.deepEqual([s.focus, s.open, s.value.endsWith("@小巧 "), s.log], [true, false, true, ["pick:xz", "pick:xq"]], "点一项：焦点留在输入框");
});

test("ChatMessage bubbleProps / statusText，ThinkingRow onClick，JumpToLatest dot", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		await T.mount(
			h(
				m.Page,
				{ float: h(m.JumpToLatest, { visible: true, dot: true }) },
				h(m.ChatMessage, { id: "a", side: "user", text: "你好", bubbleProps: { "data-row": "r1", className: "mine", onClick: () => T.log.push("bubble") } }),
				h(m.ChatMessage, { id: "b", text: "长按我", menu: [{ key: "copy", label: "复制" }], bubbleProps: { "data-row": "r2" } }),
				h(m.ChatMessage, { id: "c", text: "画到一半", status: "failed", statusText: "电脑休眠了", onRetry: () => T.log.push("retry") }),
				h(m.ThinkingRow, { label: "正在读表", onClick: () => T.log.push("thinking") })
			)
		);
	});
	const r = await run((T) => ({
		a: [T.attr("#a .qum-msg-bubble", "data-row"), document.querySelector("#a .qum-msg-bubble").classList.contains("mine")],
		b: [T.attr("#b .qum-msg-bubble", "data-row"), document.querySelector("#b .qum-msg-bubble").classList.contains("qum-lpm")],
		status: document.querySelector("#c .qum-msg-status span").textContent,
		thinking: document.querySelector(".qum-thinking").tagName,
		dot: [T.has(".qum-backtop-count[data-dot]"), T.attr(".qum-backtop", "aria-label")],
	}));
	assert.deepEqual(r, { a: ["r1", true], b: ["r2", true], status: "电脑休眠了", thinking: "BUTTON", dot: [true, "有新消息，跳到最新"] });
	await click("#a .qum-msg-bubble");
	await click("#c .qum-msg-retry");
	await run(() => document.querySelector(".qum-thinking").focus());
	await press("Enter");
	assert.deepEqual(await run((T) => T.log), ["bubble", "retry", "thinking"]);
});

test("ImagePreview：top / topBar / bottom 口子拿到 ctx；locked 不翻页；onBack 返回 true 不关；gestures=false 标在根上", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		const imgs = [1, 2, 3].map((i) => ({ src: "data:image/gif;base64,R0lGODlhAQABAAAAACw=", alt: "图" + i }));
		T.view = (extra) => {
			const App = () => {
				const [i, setI] = React.useState(0);
				T.idx = i;
				return h(
					m.ImagePreview,
					Object.assign(
						{
							open: true,
							images: imgs,
							index: i,
							onIndexChange: setI,
							onClose: () => T.log.push("close"),
							top: h("button", { id: "edit" }, "编辑"),
							bottom: (ctx) => h("span", { id: "where" }, ctx.index + 1 + "/" + ctx.count),
						},
						extra
					)
				);
			};
			return h(App);
		};
		await T.mount(T.view({}));
		await T.wait(150);
	});
	assert.deepEqual(await run((T) => [T.has(".qum-ipv-top #edit"), document.getElementById("where").textContent]), [true, "1/3"]);
	await press("ArrowRight");
	assert.deepEqual(await run(() => document.getElementById("where").textContent), "2/3", "没锁：→ 翻页");
	await run(async (T) => {
		await T.mount(T.view({ locked: true, gestures: false, onBack: () => (T.log.push("back"), true), topBar: T.h("span", { id: "editing" }, "标注") }));
		await T.wait(150);
	});
	await press("ArrowRight");
	await press("Escape");
	const r = await run((T) => ({ where: document.getElementById("where").textContent, log: T.log, bar: T.has(".qum-ipv-top #editing") && !T.has(".qum-ipv-close"), gestures: T.attr(".qum-ipv", "data-gestures"), locked: T.attr(".qum-ipv", "data-locked") }));
	assert.deepEqual(r, { where: "1/3", log: ["back"], bar: true, gestures: "off", locked: "" });
	await run((T) => T.mount(T.h("div")));
});

test("Popover 开着时锚点挪了 / 窗口变了会重新放；toast 的 anchor ref 晚挂上也贴过去", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		const App = (p) =>
			h(
				"div",
				null,
				h("button", { id: "anchor", style: { position: "absolute", left: 20, top: p.top } }, "锚点"),
				h(m.Popover, { open: true, anchorRef: { get current() { return document.getElementById("anchor"); } }, actions: [{ key: "a", label: "一" }] })
			);
		T.App = App;
		await T.mount(h(App, { top: 100 }));
		await T.wait(120);
	});
	const top1 = await run(() => document.querySelector(".qum-bubble").getBoundingClientRect().top);
	await run(async (T) => {
		document.getElementById("anchor").style.top = "300px";
		window.dispatchEvent(new Event("resize"));
		await T.wait(120);
	});
	const top2 = await run(() => document.querySelector(".qum-bubble").getBoundingClientRect().top);
	assert.ok(top2 - top1 > 150, "气泡跟着锚点往下挪了 " + (top2 - top1));
	await run(async (T) => {
		const { h, m } = T;
		const ref = { current: null };
		T.ref = ref;
		const App = (p) => h("div", null, p.card ? h("div", { ref, id: "card", style: { position: "absolute", left: 0, right: 0, bottom: 200, height: 60 } }) : null, h(m.ToastHost, { scope: "t-anchor", anchor: ref }));
		T.App2 = App;
		await T.mount(h(App, { card: false }));
		m.toast("贴着输入框", { scope: "t-anchor", duration: 0 });
		await T.wait(80);
		await T.render(h(App, { card: true }));
		await T.wait(200);
	});
	const r = await run(() => {
		const slot = document.querySelector(".qum-toast-slot");
		const card = document.getElementById("card").getBoundingClientRect();
		const toast = slot.getBoundingClientRect();
		return { anchored: slot.getAttribute("data-anchored"), gap: Math.round(card.top - toast.bottom) };
	});
	assert.equal(r.anchored, "top");
	assert.ok(r.gap >= 8 && r.gap <= 16, "toast 底边在卡片上方约 12px：" + r.gap);
	await run((T) => T.mount(T.h("div")));
});

test("Popover 单选菜单：checked 的项尾部打勾、role=menuitemradio；项多时在 .qum-menu-scroll 里滚；align=end 右边和锚点齐、arrow=false 没箭头", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		const actions = Array.from({ length: 14 }, (_, i) => ({ key: "b" + i, label: "助手 " + i, checked: i === 2 }));
		await T.mount(
			h(
				"div",
				null,
				h("button", { id: "anchor", style: { position: "absolute", right: 16, top: 60 } }, "锚点"),
				h(m.Popover, { open: true, align: "end", arrow: false, anchorRef: { get current() { return document.getElementById("anchor"); } }, actions })
			)
		);
		await T.wait(150);
	});
	const r = await run(() => {
		const bubble = document.querySelector(".qum-bubble");
		const scroll = bubble.querySelector(":scope > .qum-menu-scroll");
		const items = Array.from(bubble.querySelectorAll(".qum-menu-item"));
		return {
			roles: [...new Set(items.map((el) => el.getAttribute("role")))],
			checked: items.filter((el) => el.getAttribute("aria-checked") === "true").length,
			ticks: bubble.querySelectorAll(".qum-menu-check").length,
			scrolls: scroll.scrollHeight > scroll.clientHeight + 40,
			bubbleOverflow: getComputedStyle(bubble).overflow,
			rightGap: Math.round(document.getElementById("anchor").getBoundingClientRect().right - bubble.getBoundingClientRect().right),
			arrow: bubble.hasAttribute("data-arrow"),
			fits: bubble.getBoundingClientRect().bottom <= window.innerHeight,
		};
	});
	assert.deepEqual(r, { roles: ["menuitemradio"], checked: 1, ticks: 1, scrolls: true, bubbleOverflow: "visible", rightGap: 0, arrow: false, fits: true });
	await run((T) => T.mount(T.h("div")));
});

test("ActionSheet 左对齐（用户 12-04）：标题、说明、各项靠左，有图标的项小字和名字对齐；取消居中", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		await T.mount(h(m.ActionSheet, { open: true, title: "标题", description: "一段比较长的说明文字，会换行的那种，看左边线齐不齐", actions: [{ key: "a", label: "短", icon: h("svg", { viewBox: "0 0 16 16" }), desc: "小字" }, { key: "b", label: "长一点的一项", danger: true }] }));
		await T.wait(450);
	});
	const r = await run(() => {
		const left = (sel) => Math.round(document.querySelector(sel).getBoundingClientRect().left);
		const head = document.querySelector(".qum-as-head");
		const items = document.querySelectorAll(".qum-as-item:not(.qum-as-cancel)");
		const label = (el) => Math.round(el.querySelector(".qum-as-label").getBoundingClientRect().left);
		const text = items[0].querySelector(".qum-as-label").lastChild;
		const range = document.createRange();
		range.selectNodeContents(text);
		const cancel = document.querySelector(".qum-as-cancel");
		const cr = cancel.getBoundingClientRect();
		const ct = document.createRange();
		ct.selectNodeContents(cancel);
		const tr = ct.getBoundingClientRect();
		return {
			align: getComputedStyle(head).textAlign,
			sameLeft: left(".qum-as-title") === left(".qum-as-desc") && left(".qum-as-title") === label(items[0]) && label(items[0]) === label(items[1]),
			subUnderName: (() => {
				const sub = document.createRange();
				sub.selectNodeContents(items[0].querySelector(".qum-as-sub"));
				return Math.abs(sub.getBoundingClientRect().left - range.getBoundingClientRect().left) <= 1;
			})(),
			cancelCentered: Math.abs(tr.left + tr.width / 2 - (cr.left + cr.width / 2)) <= 2,
		};
	});
	assert.deepEqual(r, { align: "left", sameLeft: true, subUnderName: true, cancelCentered: true });
	await run((T) => T.mount(T.h("div")));
});

test("NavBar 返回钮（用户 12-04）：立体圆钮 36（secondary），外缘离左边 16", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		await T.mount(h("div", { style: { position: "absolute", left: 0, top: 0, width: "390px" } }, h(m.NavBar, { title: "任务面板", back: true })));
		await T.wait(60);
	});
	const r = await run(() => {
		const b = document.querySelector(".qum-navbar-side[data-side=left] > .qum-navbar-back");
		const box = b.getBoundingClientRect();
		return { variant: b.getAttribute("data-variant"), left: Math.round(box.left), w: Math.round(box.width), h: Math.round(box.height), round: getComputedStyle(b).borderTopLeftRadius === "50%" || parseFloat(getComputedStyle(b).borderTopLeftRadius) >= 18, label: b.getAttribute("aria-label") !== null || b.getAttribute("title") !== null };
	});
	assert.deepEqual(r, { variant: "secondary", left: 16, w: 36, h: 36, round: true, label: true });
	await run((T) => T.mount(T.h("div")));
});

test("Stack split（Pad）：根页面常驻左栏、一直能点；左栏推页面是换右栏（clear），右栏第一页没有返回；切回单栏页面不重挂", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		window.__mounts = 0;
		const Detail = ({ name }) => {
			const st = m.useStack();
			React.useEffect(() => {
				window.__mounts++;
			}, []);
			return h(m.Page, { nav: h(m.NavBar, { title: name, back: true }) }, h("button", { id: "more-" + name, onClick: () => st.push(h(Detail, { name: name + "+" })) }, "more"));
		};
		const Root = () => {
			const st = m.useStack();
			return h("div", null, h("button", { id: "open-a", onClick: () => st.push(h(Detail, { name: "A" })) }, "A"), h("button", { id: "open-c", onClick: () => st.push(h(Detail, { name: "C" })) }, "C"));
		};
		window.__stackApi = { current: null };
		window.__split = (split) => h("div", { style: { position: "absolute", left: 0, top: 0, width: "900px", height: "600px" } }, h(m.Stack, { apiRef: window.__stackApi, split, splitWidth: 300, splitEmpty: h("i", { id: "empty" }) }, h(Root)));
		await T.mount(window.__split(true));
	});
	const state = () =>
		run(() => {
			const pages = Array.from(document.querySelectorAll(".qum-stack > .qum-stack-page"));
			return {
				depth: window.__stackApi.current.depth,
				pages: pages.map((p) => {
					const r = p.getBoundingClientRect();
					return { root: p.hasAttribute("data-root"), left: Math.round(r.left), w: Math.round(r.width), inert: p.hasAttribute("inert"), back: !!p.querySelector(".qum-navbar-back"), title: (p.querySelector(".qum-navbar-title") || {}).textContent || null };
				}),
			};
		});
	let r = await state();
	assert.equal(r.depth, 1);
	assert.deepEqual(r.pages, [{ root: true, left: 0, w: 300, inert: false, back: false, title: null }]);
	assert.equal(await run(() => !!document.querySelector(".qum-stack-empty #empty")), true);
	await tap("#open-a");
	await pause(450);
	r = await state();
	assert.equal(r.depth, 2);
	assert.deepEqual(r.pages.map((p) => [p.root, p.left, p.inert, p.back]), [[true, 0, false, false], [false, 300, false, false]], "右栏第一页没有返回，左栏没有变成 inert");
	await tap("#more-A");
	await pause(600);
	r = await state();
	assert.equal(r.depth, 3);
	assert.equal(r.pages[r.pages.length - 1].back, true, "右栏第二页有返回");
	// 左栏再选一项：右栏换成它，原来的两页都去掉
	await tap("#open-c");
	await pause(450);
	r = await state();
	assert.equal(r.depth, 2);
	assert.deepEqual(r.pages.map((p) => p.title), [null, "C"]);
	// 外面整块 visibility: hidden（iOS 上切走的标签）时左栏也跟着藏
	assert.equal(
		await run(() => {
			const stack = document.querySelector(".qum-stack");
			stack.parentElement.style.visibility = "hidden";
			const v = getComputedStyle(stack.querySelector(".qum-stack-page[data-root]")).visibility;
			stack.parentElement.style.visibility = "";
			return v;
		}),
		"hidden"
	);
	const mounts = await run(() => window.__mounts);
	// 切回单栏：同一份页面，不重挂；右栏那页铺满、有返回，根页面盖在下面
	await run((T) => T.render(window.__split(false)));
	r = await state();
	assert.equal(await run(() => window.__mounts), mounts, "切换宽窄不重挂页面");
	const top = r.pages[r.pages.length - 1];
	assert.deepEqual([top.left, top.w, top.back], [0, 900, true]);
	assert.equal(r.pages[0].inert, true);
	await run((T) => T.mount(T.h("div")));
});

test("手机模式：菜单留着分组线和小红点；Dialog 的 width 当最宽、initialFocus 照用", { skip }, async () => {
	try {
		await run(async (T) => {
			const { h, m, ui } = T;
			m.enablePhoneMode();
			await T.mount(
				h(
					"div",
					null,
					h(ui.Dropdown, { trigger: h("button", { id: "dd" }, "菜单"), items: [{ key: "a", label: "重命名", icon: h(ui.Icons.Edit), dot: true }, "-", { key: "b", label: "删除", danger: true }] }),
					h(ui.Dialog, { open: true, title: "新建", width: 320, initialFocus: "#second", onClose() {} }, h("input", { id: "first" }), h("input", { id: "second" }))
				)
			);
			await T.wait(200);
		});
		const d = await run(() => ({ max: getComputedStyle(document.querySelector(".qum-bridge-sheet")).maxWidth, focus: document.activeElement.id }));
		assert.deepEqual(d, { max: "320px", focus: "second" });
		await run(async (T) => {
			const { h, ui } = T;
			await T.mount(h(ui.Dropdown, { trigger: h("button", { id: "dd" }, "菜单"), items: [{ key: "a", label: "重命名", icon: h(ui.Icons.Edit), dot: true }, "-", { key: "b", label: "删除", danger: true }] }));
		});
		await click("#dd");
		await pause(300);
		const r = await run(() => ({ sep: document.querySelectorAll(".qum-as .qum-as-sep").length, dot: !!document.querySelector(".qum-as .qum-as-icon[data-dot]"), items: document.querySelectorAll(".qum-as .qum-as-item:not(.qum-as-cancel)").length }));
		assert.deepEqual(r, { sep: 1, dot: true, items: 2 });
	} finally {
		await run((T) => T.m.enablePhoneMode(false)).catch(() => {});
	}
});

test("Cell href + action：根元素不是链接，点按区是铺满的 <a>，action 是它的兄弟；flush 输入框的 extra 打 data-field（不靠 :has）", { skip }, async () => {
	await run(async (T) => {
		const { h, m, ui } = T;
		await T.mount(
			h(
				m.CellGroup,
				null,
				h(m.Cell, { id: "l", title: "官网", href: "#site", action: { icon: h(ui.Icons.More), label: "更多", onClick() {} } }),
				h(m.Cell, { id: "f", title: "名字", extra: h(m.Input, { variant: "flush" }) })
			)
		);
	});
	const r = await run(() => {
		const row = document.getElementById("l");
		const act = row.querySelector(".qum-cell-action");
		return { root: row.tagName, hit: row.querySelector("a.qum-cell-hit") && row.querySelector("a.qum-cell-hit").getAttribute("href"), nested: !!act.parentElement.closest("a,button"), field: !!document.querySelector("#f .qum-cell-extra[data-field]") };
	});
	assert.deepEqual(r, { root: "DIV", hit: "#site", nested: false, field: true });
});

test("ImagePreview：actions 写成函数也能用（不崩）；换了顶栏时焦点给大图本身；手势开着时 overlay 不接点按", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		const imgs = [1, 2].map((i) => ({ src: "data:image/gif;base64,R0lGODlhAQABAAAAACw=", alt: "图" + i }));
		await T.mount(h(m.ImagePreview, { open: true, images: imgs, onClose() {}, overlay: h("i", { id: "ov" }), actions: (ctx) => [{ key: "q", label: "引用第 " + (ctx.index + 1) + " 张", onClick: () => T.log.push("quote") }] }));
		await T.wait(150);
	});
	let r = await run(() => ({ action: document.querySelector(".qum-ipv-action") && document.querySelector(".qum-ipv-action").textContent, overlay: getComputedStyle(document.querySelector(".qum-ipv-overlay")).pointerEvents }));
	assert.deepEqual(r, { action: "引用第 1 张", overlay: "none" });
	await click(".qum-ipv-action");
	assert.deepEqual(await run((T) => T.log), ["quote"]);
	await run(async (T) => {
		const { h, m } = T;
		await T.mount(h(m.ImagePreview, { open: true, gestures: false, images: [{ src: "data:image/gif;base64,R0lGODlhAQABAAAAACw=" }], onClose() {}, overlay: h("i"), topBar: h("span", null, "标注") }));
		await T.wait(150);
	});
	r = await run(() => ({ focus: document.activeElement === document.querySelector(".qum-ipv"), overlay: getComputedStyle(document.querySelector(".qum-ipv-overlay")).pointerEvents }));
	assert.deepEqual(r, { focus: true, overlay: "auto" });
	await run((T) => T.mount(T.h("div")));
});

test("mentions：中文后面的 @、全角 ＠ 都弹，a@b 不弹；失焦只是藏起来（回来接着打照样弹）；返回键（qiao:back）先收列表", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		const App = () => {
			const [v, setV] = React.useState("");
			T.value = v;
			m.useBack(true, () => (T.log.push("page-back"), true), { page: true });
			return h("div", { style: { position: "absolute", left: 0, right: 0, bottom: 0 } }, h("button", { id: "away" }, "别处"), h(m.Composer, { value: v, onValueChange: setV, mentions: { items: [{ key: "xq", label: "小巧" }, { key: "ab", label: "bob" }] } }));
		};
		await T.mount(h(App));
		document.querySelector(".qum-composer-input").focus();
	});
	const open = () => run(() => !!document.querySelector(".qum-mention"));
	await type("你好@小");
	assert.equal(await open(), true, "中文后面的 @");
	await run(async (T) => {
		const ta = document.querySelector(".qum-composer-input");
		const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
		set.call(ta, "");
		ta.dispatchEvent(new Event("input", { bubbles: true }));
		await T.wait(60);
	});
	await type("你好＠小");
	assert.equal(await open(), true, "全角 ＠");
	await run(async (T) => {
		const ta = document.querySelector(".qum-composer-input");
		const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
		set.call(ta, "");
		ta.dispatchEvent(new Event("input", { bubbles: true }));
		await T.wait(60);
	});
	await type("mail a@b");
	assert.equal(await open(), false, "a@b 不弹");
	for (const url of [" x.com/@", " https://youtube.com/@ab", " ?u=@", " a:@", " #@"]) {
		await type(url);
		assert.equal(await open(), false, "网址里的 @ 不弹：" + url);
	}
	await type(" @小");
	assert.equal(await open(), true);
	await run(() => document.getElementById("away").focus());
	await pause(60);
	assert.equal(await open(), false, "失焦藏起来");
	await run(() => document.querySelector(".qum-composer-input").focus());
	await type("巧");
	assert.equal(await open(), true, "回来接着打还弹（失焦不算不要了）");
	await run(async (T) => {
		const e = new Event("qiao:back", { cancelable: true });
		window.dispatchEvent(e);
		T.backPrevented = e.defaultPrevented;
		await T.wait(60);
	});
	const r = await run((T) => ({ open: !!document.querySelector(".qum-mention"), log: T.log, prevented: T.backPrevented }));
	assert.deepEqual(r, { open: false, log: [], prevented: true }, "返回键只收了列表，没退页面");
	await run((T) => T.mount(T.h("div")));
});

test("ThinkingRow onClick：头像在按钮里只当图（包一层、读屏不念），头像自己的 onClick 去掉、没有嵌套按钮", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		await T.mount(h(m.ThinkingRow, { avatar: h(m.Avatar, { name: "巧", onClick() {} }), onClick() {} }));
	});
	const r = await run(() => {
		const row = document.querySelector("button.qum-thinking");
		return { nested: row.querySelectorAll("button,[role=button],a[href]").length, wrap: row.querySelector(".qum-thinking-av").getAttribute("aria-hidden") };
	});
	assert.deepEqual(r, { nested: 0, wrap: "true" });
});

test("高度（0.16.3）：plain 标签栏一行 44 + 底部安全区；输入框一行 44（按钮 36），字的行盒在卡的正中；展开后照旧", { skip }, async () => {
	const measure = (safe) =>
		run(async (T, safe) => {
			const { h, m } = T;
			const icon = h("svg", { viewBox: "0 0 24 24" }, h("circle", { cx: 12, cy: 12, r: 9 }));
			await T.mount(
				h(
					"div",
					{ style: { height: "100%", display: "flex", flexDirection: "column" } },
					h("div", { style: { flex: 1 } }),
					h(m.Composer, { dock: true, placeholder: "发消息", onAdd() {}, onMic() {} }),
					h(m.TabBar, { variant: "plain", value: "a", items: ["a", "b", "c"].map((v) => ({ value: v, label: v, icon })) })
				)
			);
			// 外壳注入的底部安全区（MobileRoot 外面那层）
			document.getElementById("t-host").style.setProperty("--qm-safe-bottom", safe + "px");
			await T.wait(30);
			const box = (sel) => document.querySelector(sel).getBoundingClientRect();
			const ta = document.querySelector(".qum-composer-input");
			const cs = getComputedStyle(ta);
			const card = box(".qum-composer-card");
			const t = box(".qum-composer-input");
			const btn = box(".qum-composer-btn");
			const lineCenter = t.top + parseFloat(cs.paddingTop) + parseFloat(cs.lineHeight) / 2;
			return { tabbar: box(".qum-tabbar").height, tabItem: box(".qum-tabbar-item").height, card: card.height, btn: btn.height, textarea: t.height, offCard: Math.abs(lineCenter - (card.top + card.height / 2)), offBtn: Math.abs(lineCenter - (btn.top + btn.height / 2)), sum: parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.lineHeight) };
		}, safe);
	for (const safe of [34, 20]) {
		const r = await measure(safe);
		assert.equal(r.tabItem, 44, "标签一行");
		assert.equal(r.tabbar, 44 + safe, "标签栏 = 44 + 安全区 " + safe);
		assert.deepEqual([r.card, r.btn, r.textarea, r.sum], [44, 36, 36, 36], "输入卡 44、按钮 36、输入框 36 = 内边距 + 行高");
		assert.ok(r.offCard < 0.5 && r.offBtn < 0.5, "字的行盒居中：" + r.offCard + " / " + r.offBtn);
	}
	// 展开（多行）：卡变高，按钮在下面一排，照旧贴底
	await run(async (T) => {
		const { h, m } = T;
		await T.mount(h("div", { style: { position: "absolute", left: 0, right: 0, bottom: 0 } }, h(m.Composer, { defaultValue: "第一行\n第二行\n第三行", onAdd() {}, onSubmit() {} })));
		await T.wait(80);
	});
	const s = await run(() => ({ layout: document.querySelector(".qum-composer").getAttribute("data-layout"), card: document.querySelector(".qum-composer-card").getBoundingClientRect().height }));
	assert.equal(s.layout, "stacked");
	assert.ok(s.card > 80, "展开后变高 " + s.card);
	await run((T) => T.mount(T.h("div")));
});

test("字号 15 / 开关 40 × 24：列表标题、输入框、按钮按正文 15；开关点按区 44（边上 10px 也点得到）；手机模式下桌面 ui.Switch 画成移动端开关", { skip }, async () => {
	try {
		await run(async (T) => {
			const { h, m, ui } = T;
			T.log = [];
			await T.mount(
				h(
					"div",
					{ style: { padding: 40 } },
					h(m.CellGroup, null, h(m.Cell, { id: "c", title: "通知", extra: h(m.Switch, { id: "sw", "aria-label": "通知", onChange: (v) => T.log.push(v) }) })),
					h(m.Input, { id: "in", defaultValue: "x" }),
					h(m.Button, { id: "btn" }, "好"),
					h(ui.Switch, { id: "desk", "aria-label": "桌面开关" })
				)
			);
		});
		const fs = await run(() => ["#c .qum-cell-title", "#in", "#btn"].map((s) => getComputedStyle(document.querySelector(s)).fontSize));
		assert.deepEqual(fs, ["15px", "15px", "15px"]);
		const sw = await run(() => {
			const r = document.getElementById("sw").getBoundingClientRect();
			return { w: r.width, h: r.height, edge: document.elementFromPoint(r.left + r.width / 2, r.top - 8)?.id, thumb: document.querySelector("#sw .qum-switch-thumb").getBoundingClientRect().height };
		});
		assert.deepEqual(sw, { w: 40, h: 24, edge: "sw", thumb: 20 });
		await run(async (T) => {
			T.m.enablePhoneMode();
			await T.wait(80);
		});
		assert.deepEqual(await run(() => { const d = document.getElementById("desk"); return [d.className.includes("qum-switch"), d.getBoundingClientRect().width]; }), [true, 40]);
	} finally {
		await run((T) => T.m.enablePhoneMode(false)).catch(() => {});
	}
});

test("0.16.4：plain 标签栏写字一行 50（不写字 44）、字颜色跟图标；NavBar.Button 能拿 ref；Avatar 角标放右下；输入框的 ＋ / 麦克风是桌面 secondary 按钮（36）", { skip }, async () => {
	const tab = (labels) =>
		run(
			async (T, labels) => {
				const { h, m } = T;
				const icon = h("svg", { viewBox: "0 0 24 24" }, h("circle", { cx: 12, cy: 12, r: 9 }));
				await T.mount(h("div", { style: { height: "100%", display: "flex", flexDirection: "column" } }, h("div", { style: { flex: 1 } }), h(m.TabBar, { variant: "plain", labels, value: "a", items: [["a", "小巧"], ["b", "电脑"], ["c", "我"]].map(([value, label]) => ({ value, label, icon })) })));
				document.getElementById("t-host").style.setProperty("--qm-safe-bottom", "34px");
				await T.wait(30);
				const bar = document.querySelector(".qum-tabbar").getBoundingClientRect();
				const items = Array.from(document.querySelectorAll(".qum-tabbar-item"));
				const lab = items.map((b) => b.querySelector(".qum-tabbar-label"));
				return {
					bar: bar.height,
					item: items[0].getBoundingClientRect().height,
					labels: lab.map((l) => (l ? l.textContent : null)),
					colors: lab[0] ? [getComputedStyle(lab[0]).color === getComputedStyle(items[0]).color, getComputedStyle(lab[1]).color === getComputedStyle(items[1]).color, getComputedStyle(lab[0]).color !== getComputedStyle(lab[1]).color] : null,
					bg: getComputedStyle(document.querySelector(".qum-tabbar")).backgroundColor,
				};
			},
			labels
		);
	const on = await tab(true);
	assert.deepEqual([on.item, on.bar, on.labels, on.colors, on.bg], [50, 84, ["小巧", "电脑", "我"], [true, true, true], "rgba(0, 0, 0, 0)"]);
	const off = await tab(false);
	assert.deepEqual([off.item, off.bar, off.labels], [44, 78, [null, null, null]]);

	const r = await run(async (T) => {
		const { h, m, ui } = T;
		const ref = React.createRef();
		await T.mount(
			h(
				"div",
				{ style: { padding: 60 } },
				h(m.NavBar, { title: "群", right: [h(m.NavBar.Button, { key: "g", ref, icon: h(ui.Icons.Globe), label: "浏览器" })] }),
				h(m.Avatar, { className: "t-big", name: "巧", size: 88, badge: h("i", { id: "pen", style: { display: "block", width: 24, height: 24 } }), badgePlacement: "bottom-right" }),
				h("div", { style: { position: "relative", height: 80 } }, h("div", { style: { position: "absolute", left: 0, right: 0, bottom: 0 } }, h(m.Composer, { onAdd() {}, onMic() {} })))
			)
		);
		const av = document.querySelector(".t-big").getBoundingClientRect();
		const pen = document.getElementById("pen").getBoundingClientRect();
		const add = document.querySelector('[data-role="add"]');
		const cs = getComputedStyle(add);
		const probe = document.createElement("i");
		probe.style.color = "var(--qu-surface)";
		add.parentElement.appendChild(probe);
		const surface = getComputedStyle(probe).color;
		probe.remove();
		return {
			ref: ref.current && ref.current.tagName + "." + ref.current.className,
			pen: [pen.bottom > av.bottom - 12, pen.top > av.top + av.height / 2, pen.right > av.right - 12],
			add: [add.classList.contains("qu-btn"), add.getAttribute("data-variant"), add.getBoundingClientRect().width, add.getBoundingClientRect().height, cs.backgroundColor === surface, cs.boxShadow !== "none"],
			mic: document.querySelector('[data-role="mic"]').getAttribute("data-variant"),
		};
	});
	assert.deepEqual(r, { ref: "BUTTON.qum-navbar-btn", pen: [true, true, true], add: [true, "secondary", 36, 36, true, true], mic: "secondary" });
	await run((T) => T.mount(T.h("div")));
});

test("0.16.5 / 方案 B：输入卡圆角 22，里面的图标钮是圆形，引用条和卡同心（= 卡圆角 − 内边距）", { skip }, async () => {
	const r = await run(async (T) => {
		const { h, m } = T;
		await T.mount(
			h(
				"div",
				{ style: { position: "absolute", left: 0, right: 0, bottom: 0 } },
				h(m.Composer, { id: "c1", value: "有字", onValueChange() {}, onAdd() {}, onSubmit() {} }),
				h(m.Composer, { value: "", onAdd() {}, onMic() {}, top: h(m.ComposerDraft, { onClose() {} }, "引用一段") })
			)
		);
		const px = (v) => parseFloat(v);
		const cards = Array.from(document.querySelectorAll(".qum-composer-card"));
		const cs = getComputedStyle(cards[0]);
		const want = px(cs.borderTopLeftRadius) - px(cs.paddingLeft);
		const rad = (sel) => Array.from(document.querySelectorAll(sel)).map((e) => getComputedStyle(e).borderTopLeftRadius);
		return { card: px(cs.borderTopLeftRadius), inset: px(cs.paddingLeft), want, add: rad('[data-role="add"]'), send: rad('[data-role="send"]'), mic: rad('[data-role="mic"]'), draft: rad(".qum-composer-draft"), size: document.querySelector('[data-role="send"]').offsetWidth };
	});
	assert.deepEqual(r, { card: 22, inset: 4, want: 18, add: ["50%", "50%"], send: ["50%"], mic: ["50%"], draft: ["18px"], size: 36 });
	await run((T) => T.mount(T.h("div")));
});

test("0.17.10 TabBar note + Composer float（用户 12-04 豆包底栏）：小字在胶囊下面、让出安全区；键盘弹起一起藏；输入卡白底细边投影；贴底那块圆角肩部以上透明、以下铺页面底色；标签栏四周铺页面底色", { skip }, async () => {
	const r = await run(async (T) => {
		const { h, m } = T;
		const icon = h("svg", { viewBox: "0 0 24 24" }, h("circle", { cx: 12, cy: 12, r: 9 }));
		await T.mount(
			h(
				"div",
				{ style: { height: "100%", display: "flex", flexDirection: "column" } },
				h("div", { style: { flex: 1 } }),
				h(m.Composer, { dock: true, variant: "float", value: "", onValueChange() {}, onAdd() {}, onSubmit() {} }),
				h(m.TabBar, { variant: "float", note: "AI 生成，可能有误", value: "a", items: [{ value: "a", label: "甲", icon }, { value: "b", label: "乙", icon }] })
			)
		);
		document.getElementById("t-host").style.setProperty("--qm-safe-bottom", "34px");
		await T.wait(60);
		const wrap = document.querySelector(".qum-tabbar-wrap");
		const bar = wrap.querySelector(".qum-tabbar");
		const note = wrap.querySelector(".qum-tabbar-note");
		const b = bar.getBoundingClientRect();
		const n = note.getBoundingClientRect();
		const host = document.getElementById("t-host").getBoundingClientRect();
		const card = getComputedStyle(document.querySelector(".qum-composer-card"));
		const dock = getComputedStyle(document.querySelector(".qum-composer"));
		return {
			text: note.textContent,
			below: n.top >= b.bottom - 0.5,
			noteBottomPad: parseFloat(getComputedStyle(note).paddingBottom),
			toBottom: Math.round(host.bottom - n.bottom),
			barMarginBottom: getComputedStyle(bar).marginBottom,
			cardBg: card.backgroundColor,
			cardH: Math.round(document.querySelector(".qum-composer-card").getBoundingClientRect().height),
			cardBorder: card.borderTopStyle,
			cardShadow: card.boxShadow !== "none",
			dockBg: dock.backgroundColor,
			fill: (() => { const c = document.querySelector(".qum-composer-card"); const b = getComputedStyle(c, "::before"); const cr = c.getBoundingClientRect(); const dr = document.querySelector(".qum-composer").getBoundingClientRect(); return { bg: b.backgroundColor, top: parseFloat(b.top), left: Math.round(cr.left - dr.left) + parseFloat(b.left), bottomGap: Math.round(dr.bottom - cr.bottom) + parseFloat(b.bottom), z: b.zIndex }; })(),
			wrapBg: getComputedStyle(wrap).backgroundColor,
			pageBg: (() => { const e = document.createElement("div"); e.style.background = "var(--qu-bg)"; wrap.appendChild(e); const c = getComputedStyle(e).backgroundColor; e.remove(); return c; })(),
			dockPad: dock.paddingLeft,
		};
	});
	assert.equal(r.text, "AI 生成，可能有误");
	assert.ok(r.below, "小字在胶囊下面");
	assert.equal(r.noteBottomPad, 34, "整行让出安全区 34（0.18.24：减 12 时安卓手势条和字挨太近）");
	assert.equal(r.toBottom, 0);
	assert.equal(r.barMarginBottom, "0px");
	assert.equal(r.cardBg, "rgb(255, 255, 255)");
	assert.equal(r.cardBorder, "solid");
	assert.ok(r.cardShadow);
	assert.notEqual(r.pageBg, "rgba(0, 0, 0, 0)");
	assert.equal(r.dockBg, "rgba(0, 0, 0, 0)", "贴底那块本身透明，消息从圆角旁边穿过");
	assert.equal(r.fill.bg, r.pageBg, "肩部以下铺页面底色");
	assert.equal(r.fill.top, 24, "从卡片上沿往下 24（float 的圆角）开始");
	// 细边 0.5：测试页 1 倍屏上 Chromium 画成 1px（多出 1），手机上（3 倍屏）正好 48
	assert.ok(r.cardH >= 48 && r.cardH <= 49, `浮起输入卡一行 48（用户 12-04），实际 ${r.cardH}`);
	assert.equal(r.fill.left, 0, "左边铺到贴底那块的边");
	assert.equal(r.fill.bottomGap, -2, "一直铺到底，再多出 2 盖住取整漏的缝");
	assert.equal(r.fill.z, "-1");
	assert.equal(r.wrapBg, r.pageBg);
	assert.equal(r.dockPad, "16px");
	await run((T) => T.mount(T.h("div")));
});

test("0.17.16 顶栏没有底色和细线（用户 12-04「顶栏背景都去掉，换成和助手聊天时顶部的渐变」）：滚开后栏下面淡出一条页面底色渐变", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		await T.mount(
			h("div", { style: { height: "400px" } }, h(m.Page, { nav: h(m.NavBar, { title: "设置", back: true }) }, h("div", { style: { height: "1600px" } }, "内容")))
		);
		await T.wait(60);
	});
	const look = () =>
		run(() => {
			const nav = document.querySelector(".qum-navbar");
			const cs = getComputedStyle(nav);
			const fade = getComputedStyle(nav, "::after");
			return { bg: cs.backgroundColor, border: cs.borderBottomWidth, line: nav.hasAttribute("data-line"), fade: fade.opacity, img: fade.backgroundImage.startsWith("linear-gradient"), h: fade.height, pe: fade.pointerEvents };
		});
	const a = await look();
	assert.equal(a.bg, "rgba(0, 0, 0, 0)", "栏不铺底色");
	assert.equal(a.border, "0px", "没有细线");
	assert.deepEqual([a.line, a.fade, a.img, a.h, a.pe], [false, "0", true, "28px", "none"], "在顶上：渐变藏着");
	await run(async (T) => {
		document.querySelector(".qum-page-body").scrollTop = 200;
		await T.wait(300);
	});
	const b = await look();
	assert.deepEqual([b.line, b.fade], [true, "1"], "滚开后渐变出来");
	await run((T) => T.mount(T.h("div")));
});

test("0.17.14 TabBar float 滑块（用户 12-04「选中背景左边距很大」「切换没有滑块动画」）：选中底铺满一格、四周 6；换项后滑过去，只动 transform", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		const icon = h("svg", { viewBox: "0 0 24 24" }, h("circle", { cx: 12, cy: 12, r: 9 }));
		const App = () => {
			const [v, setV] = React.useState("a");
			return h("div", { style: { height: "100%", display: "flex", flexDirection: "column" } }, h("div", { style: { flex: 1 } }), h(m.TabBar, { variant: "float", value: v, onChange: setV, items: ["a", "b", "c"].map((value) => ({ value, label: value, icon })) }));
		};
		await T.mount(h(App));
		await T.wait(120);
	});
	const geo = () =>
		run(() => {
			const bar = document.querySelector(".qum-tabbar").getBoundingClientRect();
			const th = document.querySelector(".qum-tabbar-thumb");
			const t = th.getBoundingClientRect();
			const sel = document.querySelector('.qum-tabbar-item[aria-selected="true"]').getBoundingClientRect();
			return { left: Math.round(t.left - bar.left), top: Math.round(t.top - bar.top), bottom: Math.round(bar.bottom - t.bottom), w: Math.round(t.width), selW: Math.round(sel.width), selLeft: Math.round(sel.left), tLeft: Math.round(t.left), anim: th.hasAttribute("data-animate"), transition: getComputedStyle(th).transitionProperty };
		});
	const a = await geo();
	// 细边 0.5，量出来四舍五入后 6 或 7
	assert.ok(a.left >= 6 && a.left <= 7, "左边 6：" + a.left);
	assert.ok(a.top >= 6 && a.top <= 7 && a.bottom >= 6 && a.bottom <= 7, "上下 6");
	assert.equal(a.w, a.selW, "铺满一格");
	await run(async (T) => {
		document.querySelectorAll(".qum-tabbar-item")[2].click();
		await T.wait(400);
	});
	const c = await geo();
	assert.equal(c.tLeft, c.selLeft, "滑到第三格");
	assert.ok(c.anim, "换项时有动画");
	assert.equal(c.transition, "transform");
	await run((T) => T.mount(T.h("div")));
});

test("0.17.18 Composer showSend（用户 12-04「发送按钮默认显示」）：没字时发送钮在、灰着点不了；有字时能点；不传时没字不显示", { skip }, async () => {
	const r = await run(async (T) => {
		const { h, m } = T;
		T.sent = [];
		const App = () => {
			const [v, setV] = React.useState("");
			return h("div", null, h(m.Composer, { id: "a", showSend: true, value: v, onValueChange: setV, onSubmit: (x) => T.sent.push(x) }), h(m.Composer, { id: "b", value: "", onValueChange() {}, onSubmit() {} }));
		};
		await T.mount(h(App));
		const [a, b] = document.querySelectorAll(".qum-composer");
		await T.wait(300); // 透明度有过渡，等它停
		const sb = a.querySelector('[data-role="send"]');
		const idle = { action: a.getAttribute("data-action"), btn: !!sb, disabled: sb?.disabled, other: !!b.querySelector('[data-role="send"]'), variant: sb?.getAttribute("data-variant"), opacity: sb ? getComputedStyle(sb).opacity : null, plus: null };
		return idle;
	});
	assert.deepEqual(r, { action: "send-idle", btn: true, disabled: true, other: false, variant: "secondary", opacity: "1", plus: null }, "没字时是白色立体钮（同 ＋），不变淡");
	await run((T) => T.mount(T.h("div")));
});

test("0.16.6 TabBar segmented：槽 52、离边 16、底下安全区 + 6；滑块和选中项对齐、换项后跟过去；只动 transform；缺省写字；再点当前项报 onReselect", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		const icon = h("svg", { viewBox: "0 0 24 24" }, h("circle", { cx: 12, cy: 12, r: 9 }));
		const App = () => {
			const [v, setV] = React.useState("a");
			return h(
				"div",
				{ style: { height: "100%", display: "flex", flexDirection: "column" } },
				h("div", { style: { flex: 1 } }),
				h(m.TabBar, { variant: "segmented", value: v, onChange: (x) => (T.log.push("change:" + x), setV(x)), onReselect: (x) => T.log.push("again:" + x), items: [["a", "小巧"], ["b", "电脑"], ["c", "任务"], ["d", "我"]].map(([value, label]) => ({ value, label, icon, dot: value === "b" })) })
			);
		};
		await T.mount(h(App));
		document.getElementById("t-host").style.setProperty("--qm-safe-bottom", "34px");
		await T.wait(120);
	});
	const geo = () =>
		run(() => {
			const bar = document.querySelector(".qum-tabbar").getBoundingClientRect();
			const track = document.querySelector(".qum-tabbar-track").getBoundingClientRect();
			const thumbEl = document.querySelector(".qum-tabbar-thumb");
			const th = thumbEl.getBoundingClientRect();
			const sel = document.querySelector('.qum-tabbar-item[aria-selected="true"]').getBoundingClientRect();
			const cs = getComputedStyle(thumbEl);
			return {
				track: track.height,
				left: Math.round(track.left - bar.left),
				right: Math.round(bar.right - track.right),
				below: Math.round(bar.bottom - track.bottom),
				thumb: [Math.round(th.left), Math.round(th.width)],
				sel: [Math.round(sel.left), Math.round(sel.width)],
				transition: cs.transitionProperty,
				labels: Array.from(document.querySelectorAll(".qum-tabbar-label")).map((l) => l.textContent),
				dot: !!document.querySelectorAll(".qum-tabbar-item")[1].querySelector(".qum-nav-badge[data-dot]"),
				bg: getComputedStyle(document.querySelector(".qum-tabbar")).backgroundColor,
			};
		});
	let g = await geo();
	assert.deepEqual([g.track, g.left, g.right, g.below, g.labels, g.dot, g.bg], [52, 16, 16, 40, ["小巧", "电脑", "任务", "我"], true, "rgba(0, 0, 0, 0)"]);
	assert.deepEqual(g.thumb, g.sel, "滑块垫在选中项下面");
	assert.equal(g.transition, "transform", "只动 transform");
	await click(".qum-tabbar-item:nth-child(4)"); // 第 1 个子元素是滑块
	await pause(450);
	g = await geo();
	assert.deepEqual(g.thumb, g.sel, "换项后滑块跟过去");
	assert.ok(g.sel[0] > 150, "选中的是第三项（任务）");
	await click('.qum-tabbar-item[aria-selected="true"]');
	assert.deepEqual(await run((T) => T.log), ["change:c", "again:c"]);
	await run((T) => T.mount(T.h("div")));
});

test("0.17 PendingCard：按下的动作转圈、别的不能点，成了收成一行结果（role=status）；失败红字、动作回来；选项钮直接收成「已选」；ComputerBar 三态；StatusDot 四种", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		T.resolve = null;
		T.reject = null;
		await T.mount(
			h(
				"div",
				{ style: { padding: 16 } },
				h(
					m.PendingCard,
					{ onAll: () => T.log.push("all") },
					h(m.PendingCard.Item, { className: "i1", name: "文书", kind: "发邮件", text: "发给李总", consequence: "发出后不可撤回", actions: [{ key: "look", label: "先看看", variant: "ghost", onClick: () => T.log.push("look") }, { key: "send", label: "同意发送", result: "已发送", onClick: () => new Promise((r) => (T.resolve = r)) }] }),
					h(m.PendingCard.Item, { className: "i2", name: "小满", text: "按哪个口径？", actions: [{ key: "a", label: "按上周", variant: "secondary", result: "已选：按上周" }, { key: "b", label: "按新季度", variant: "secondary", result: "已选：按新季度" }] }),
					h(m.PendingCard.Item, { className: "i3", name: "阿蓝", text: "发布", actions: [{ key: "go", label: "发布", result: "已发布", onClick: () => new Promise((_, j) => (T.reject = j)) }] })
				),
				h(m.ComputerBar, { className: "pc1", name: "MacBook", state: "online", onAction: () => T.log.push("switch") }),
				h(m.ComputerBar, { className: "pc2", name: "Mac mini", state: "offline", onAction() {} }),
				h(m.ComputerBar, { className: "pc3", name: "云电脑", state: "reconnecting" }),
				["working", "waiting", "offline", "done"].map((s) => h(m.StatusDot, { key: s, status: s, size: 12 }))
			)
		);
	});
	const head = await run(() => ({ count: document.querySelector(".qum-pending-count").textContent, title: document.querySelector(".qum-pending-title").textContent }));
	assert.deepEqual(head, { count: "3", title: "待处理" });
	await click(".i1 .qum-xcard-btn:nth-child(1)");
	assert.deepEqual(await run((T) => [T.log, document.querySelector(".i1").getAttribute("data-state")]), [["look"], "pending"], "没有结果字的动作不收起");
	await click(".i1 .qum-xcard-btn:nth-child(2)");
	let r = await run(() => ({ busy: document.querySelector(".i1").getAttribute("aria-busy"), loading: document.querySelector(".i1 .qum-xcard-btn:nth-child(2)").getAttribute("aria-busy"), other: document.querySelector(".i1 .qum-xcard-btn:nth-child(1)").disabled }));
	assert.deepEqual(r, { busy: "true", loading: "true", other: true });
	await run(async (T) => {
		T.resolve();
		await T.wait(60);
	});
	r = await run(() => ({ state: document.querySelector(".i1").getAttribute("data-state"), line: !!document.querySelector(".i1 [role=status]") && document.querySelector(".i1 .qum-pending-done-name").textContent + document.querySelector(".i1 .qum-pending-done-result").textContent, btns: document.querySelectorAll(".i1 button").length }));
	assert.deepEqual(r, { state: "done", line: "文书已发送", btns: 0 });
	// 键盘：Tab 到选项钮、回车
	await run(() => document.querySelector(".i2 .qum-xcard-btn:nth-child(2)").focus());
	await press("Enter");
	assert.equal(await run(() => document.querySelector(".i2 [role=status] .qum-pending-done-result").textContent), "已选：按新季度");
	await click(".i3 .qum-xcard-btn");
	await run(async (T) => {
		T.reject(new Error("网络断了"));
		await T.wait(60);
	});
	r = await run(() => ({ state: document.querySelector(".i3").getAttribute("data-state"), err: document.querySelector(".i3 [role=alert]").textContent, btn: !document.querySelector(".i3 .qum-xcard-btn").disabled }));
	assert.deepEqual(r, { state: "error", err: "网络断了", btn: true });
	r = await run(() => ({
		pc: [".pc1", ".pc2", ".pc3"].map((s) => { const e = document.querySelector(s); return [e.getBoundingClientRect().height, e.querySelector(".qum-computer-state").textContent, e.querySelector(".qum-computer-act")?.textContent || null]; }),
		dots: Array.from(document.querySelectorAll(".qum-dot:not(.qum-avatar-status)")).slice(-4).map((d) => [d.getAttribute("data-status"), !!d.querySelector("svg"), getComputedStyle(d).backgroundColor === "rgba(0, 0, 0, 0)"]),
		ring: getComputedStyle(document.querySelector('.qum-dot[data-status="working"]'), "::after").content,
	}));
	assert.deepEqual(r.pc, [[44, "在线", "切换"], [44, "离线", "唤醒"], [44, "正在重连", null]]);
	assert.deepEqual(r.dots, [["working", false, false], ["waiting", false, false], ["offline", false, true], ["done", true, false]]);
	assert.equal(r.ring, '""', "在忙有呼吸环");
	await click(".pc1 .qum-computer-act");
	await click(".qum-pending-all");
	assert.deepEqual(await run((T) => T.log), ["look", "switch", "all"]);
	await run((T) => T.mount(T.h("div")));
});

test("0.17 ConfirmCard / HandoffCard / PushCard：确认转圈 → 已发送、取消 → 已取消、失败红字；交接进度 / 完成 / 失败；推送反馈和收起（键盘）", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		await T.mount(
			// 内容比屏幕长：包一层能滚的（根是 overflow: clip，不会被滚来露出下面的卡片）
			h(
				"div",
				{ style: { height: "100%", overflowY: "auto", padding: 16, display: "grid", gap: 8, alignContent: "start" } },
				h(m.ConfirmCard, { className: "c1", title: "发给李总？", fields: [{ label: "收件人", value: "李建国" }, { label: "附件", value: "报价.xlsx" }], actions: [{ key: "edit", label: "改一下", variant: "ghost", cancel: true, result: "已取消" }, { key: "send", label: "同意发送", result: "已发送", onClick: () => new Promise((r) => (T.ok = r)) }] }),
				h(m.ConfirmCard, { className: "c2", title: "发群里？", actions: [{ key: "edit", label: "改一下", variant: "ghost", cancel: true, result: "已取消" }, { key: "send", label: "发送", result: "已发送" }] }),
				h(m.ConfirmCard, { className: "c3", title: "发布？", actions: [{ key: "go", label: "发布", result: "已发布", onClick: () => Promise.reject(new Error("电脑休眠了")) }] }),
				h(m.HandoffCard, { className: "h1", name: "文书", computer: "MacBook", step: "排版", stepIndex: 3, stepCount: 4, progress: 72 }),
				h(m.HandoffCard, { className: "h2", name: "小满", state: "done", step: "写好了" }),
				h(m.HandoffCard, { className: "h3", name: "阿蓝", state: "failed", progress: 40, error: "电脑休眠了" }),
				h(m.PushCard, { className: "p1", name: "小巧", time: "刚刚", collapsible: true, note: "不相关", onFeedback: (v) => T.log.push(v) }, "周报模板更新了")
			)
		);
	});
	let r = await run(() => ({ fields: Array.from(document.querySelectorAll(".c1 dt")).map((e) => e.textContent), head: document.querySelector(".c1 .qum-confirm-head").textContent }));
	assert.deepEqual(r, { fields: ["收件人", "附件"], head: "发送前确认" });
	await click(".c1 .qum-xcard-btn:nth-child(2)");
	assert.equal(await run(() => document.querySelector(".c1 .qum-xcard-btn:nth-child(2)").getAttribute("aria-busy")), "true");
	await run(async (T) => {
		T.ok();
		await T.wait(60);
	});
	await click(".c2 .qum-xcard-btn:nth-child(1)");
	await click(".c3 .qum-xcard-btn");
	await pause(60);
	r = await run(() => ({
		c1: [document.querySelector(".c1").getAttribute("data-state"), document.querySelector(".c1 [role=status]").textContent, document.querySelectorAll(".c1 button").length],
		c2: [document.querySelector(".c2").getAttribute("data-state"), document.querySelector(".c2 [role=status]").textContent],
		c3: [document.querySelector(".c3").getAttribute("data-state"), document.querySelector(".c3 [role=alert]").textContent, document.querySelectorAll(".c3 .qum-xcard-btn").length],
		h1: [document.querySelector(".h1 [role=progressbar]").getAttribute("aria-valuenow"), document.querySelector(".h1 [role=progressbar]").getAttribute("aria-label"), document.querySelector(".h1 .qum-handoff-step em").textContent, document.querySelector(".h1 .qum-handoff-bar i").style.width],
		h2: [!!document.querySelector('.h2 .qum-dot[data-status="done"]'), !!document.querySelector(".h2 .qum-handoff-bar")],
		h3: [document.querySelector(".h3").getAttribute("data-state"), document.querySelector(".h3 [role=alert]").textContent],
	}));
	assert.deepEqual(r, {
		c1: ["done", "已发送", 0],
		c2: ["cancelled", "已取消"],
		c3: ["error", "电脑休眠了", 1],
		h1: ["72", "进度 72%", "3/4", "72%"],
		h2: [true, false], // 没给 progress：完成只有绿勾，不画条（0.17.1）
		h3: ["failed", "电脑休眠了"],
	});
	assert.equal(await run(() => document.querySelector(".p1 .qum-push-note")), null, "没答过不出 note");
	await click(".p1 .qum-push-btn:nth-child(1)");
	await click(".p1 .qum-push-btn:nth-child(1)");
	r = await run((T) => ({ log: T.log, pressed: Array.from(document.querySelectorAll(".p1 .qum-push-btn")).map((b) => [b.textContent, b.getAttribute("aria-pressed")]), note: document.querySelector(".p1 .qum-push-actions .qum-push-note")?.textContent }));
	// 答过只留选中的那颗（0.18.36），note 跟在同一排
	assert.deepEqual(r, { log: ["useful"], pressed: [["有用", "true"]], note: "不相关" }, "再点同一个不重复报");
	await run(() => document.querySelector(".p1 .qum-push-head").focus());
	await press("Enter");
	r = await run(() => ({ collapsed: document.querySelector(".p1").hasAttribute("data-collapsed"), expanded: document.querySelector(".p1 .qum-push-head").getAttribute("aria-expanded"), btns: document.querySelectorAll(".p1 .qum-push-btn").length }));
	assert.deepEqual(r, { collapsed: true, expanded: "false", btns: 0 });
	await run((T) => T.mount(T.h("div")));
});

test("0.17.1：Tag onClick 是按钮（外形 24、点按区 44、键盘）、带 × 时并排不嵌套；PushCard feedback=false 不出反馈；HandoffCard 不给 progress 不画环和条", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		T.log = [];
		await T.mount(
			h(
				"div",
				{ style: { padding: 40, display: "grid", gap: 12, justifyItems: "start" } },
				h(m.Tag, { className: "t1", onClick: () => T.log.push("t1") }, "只看等你的"),
				h(m.Tag, { className: "t2", onClick: () => T.log.push("t2"), onClose: () => T.log.push("x") }, "文书"),
				h(m.PushCard, { className: "p0", name: "小巧", feedback: false }, "开会提醒"),
				h(m.PushCard, { className: "p1", name: "小巧", showFeedback: false }, "开会提醒"),
				h(m.HandoffCard, { className: "h0", name: "数据分析", step: "读表" }),
				h(m.HandoffCard, { className: "h1", name: "数据分析", step: "读表", state: "failed", error: "断了" })
			)
		);
	});
	const r = await run(() => {
		const t1 = document.querySelector(".t1");
		const b = t1.getBoundingClientRect();
		const hit = document.elementFromPoint(b.left + b.width / 2, b.top - 8);
		const t2 = document.querySelector(".t2");
		return {
			t1: [t1.tagName, Math.round(b.height), hit === t1],
			t2: [t2.tagName, t2.querySelectorAll("button").length, !!t2.querySelector("button button")],
			fb: [document.querySelectorAll(".p0 .qum-push-btn").length, document.querySelectorAll(".p1 .qum-push-btn").length],
			h0: [!!document.querySelector(".h0 .qum-handoff-ring"), !!document.querySelector(".h0 .qum-handoff-bar"), document.querySelector(".h0 .qum-dot")?.getAttribute("data-status")],
			h1: document.querySelector(".h1 .qum-dot")?.getAttribute("data-status"),
		};
	});
	assert.deepEqual(r, { t1: ["BUTTON", 24, true], t2: ["SPAN", 2, false], fb: [0, 0], h0: [false, false, "working"], h1: "error" });
	await run(() => document.querySelector(".t1").focus());
	await press("Enter");
	await click(".t2 .qum-tag-main");
	await click(".t2 .qum-tag-close");
	assert.deepEqual(await run((T) => T.log), ["t1", "t2", "x"]);
	await run((T) => T.mount(T.h("div")));
});

test("0.17.2：发送 / 停止是桌面 primary 按钮（立体：sheen + shadow 和桌面一样）、36 圆钮；移动端 Button primary 和卡上的主按钮同一套立体；深色也一样", { skip }, async () => {
	for (const mode of ["light", "dark"]) {
		const r = await run(async (T, mode) => {
			const { h, m, ui } = T;
			document.documentElement.setAttribute("data-qu-mode", mode);
			await T.mount(
				h(
					"div",
					{ style: { padding: 20, display: "grid", gap: 10 } },
					h(ui.Button, { variant: "primary", className: "desk" }, "桌面"),
					h(m.Button, { variant: "primary", className: "mob" }, "手机"),
					h(m.ConfirmCard, { title: "发？", actions: [{ key: "x", label: "不发", variant: "ghost" }, { key: "s", label: "发送", result: "已发送" }] }),
					h("div", { style: { position: "relative", height: 70 } }, h("div", { style: { position: "absolute", left: 0, right: 0, bottom: 0 } }, h(m.Composer, { value: "有字", onValueChange() {}, onSubmit() {} })))
				)
			);
			await T.wait(300); // 发送钮弹出来的动画播完
			const look = (sel) => {
				const cs = getComputedStyle(document.querySelector(sel));
				return [cs.backgroundColor, cs.backgroundImage, cs.boxShadow];
			};
			const send = document.querySelector('[data-role="send"]');
			const card = getComputedStyle(document.querySelector(".qum-composer-card"));
			return {
				desk: look(".desk"),
				send: look('[data-role="send"]'),
				mob: look(".mob"),
				card: look(".qum-confirm .qum-xcard-btn:nth-child(2)"),
				size: [send.offsetWidth, send.offsetHeight, parseFloat(getComputedStyle(send).borderTopLeftRadius), parseFloat(card.borderTopLeftRadius) - parseFloat(card.paddingLeft)],
				isDesk: send.classList.contains("qu-btn") && send.getAttribute("data-variant") === "primary",
			};
		}, mode);
		assert.ok(r.desk[1] !== "none" && r.desk[2] !== "none", mode + " 桌面 primary 有立体");
		assert.deepEqual(r.send, r.desk, mode + " 发送钮和桌面 primary 一样");
		assert.deepEqual(r.mob, r.desk, mode + " 移动端 Button primary 一样");
		assert.deepEqual(r.card, r.desk, mode + " 卡上的主按钮一样");
		assert.deepEqual(r.size, [36, 36, 50, 18]); // 圆钮（border-radius 50%）、卡圆角 22 − 内边距 4
		assert.equal(r.isDesk, true);
	}
	await run(async (T) => {
		document.documentElement.setAttribute("data-qu-mode", "light");
		await T.mount(T.h("div"));
	});
});

test("0.17.3：NavBar.Button variant=secondary 和输入框的 ＋ 一个样子（底色 / 阴影 / 圆角 / 36），文字钮 36 高，角标在右上角，点按区 44；深色也一样", { skip }, async () => {
	for (const mode of ["light", "dark"]) {
		const r = await run(async (T, mode) => {
			const { h, m, ui } = T;
			document.documentElement.setAttribute("data-qu-mode", mode);
			await T.mount(
				h(
					"div",
					null,
					h(m.NavBar, { title: "助手", right: [h(m.NavBar.Button, { key: "a", className: "nb", variant: "secondary", icon: h(ui.Icons.Tasks), label: "任务", badge: 3 }), h(m.NavBar.Button, { key: "b", className: "nt", variant: "secondary", text: "新建", icon: h(ui.Icons.Plus) })] }),
					h("div", { style: { position: "relative", height: 70 } }, h("div", { style: { position: "absolute", left: 0, right: 0, bottom: 0 } }, h(m.Composer, { onAdd() {} })))
				)
			);
			await T.wait(80);
			const look = (sel) => {
				const e = document.querySelector(sel);
				const cs = getComputedStyle(e);
				return [cs.backgroundColor, cs.backgroundImage, cs.boxShadow, cs.borderTopLeftRadius, e.offsetWidth, e.offsetHeight];
			};
			const nb = document.querySelector(".nb").getBoundingClientRect();
			const badge = document.querySelector(".nb .qum-nav-badge").getBoundingClientRect();
			return {
				nav: look(".nb"),
				plus: look('[data-role="add"]'),
				text: [document.querySelector(".nt").offsetHeight, getComputedStyle(document.querySelector(".nt")).backgroundColor === getComputedStyle(document.querySelector(".nb")).backgroundColor],
				badge: [badge.right > nb.right - 4, badge.top < nb.top + 4],
				hit: document.elementFromPoint(nb.left + nb.width / 2, nb.top - 3) === document.querySelector(".nb"),
			};
		}, mode);
		assert.deepEqual(r.nav, r.plus, mode + "：和 ＋ 一样");
		assert.equal(r.nav[4], 36);
		assert.deepEqual(r.text, [36, true]);
		assert.deepEqual(r.badge, [true, true]);
		assert.equal(r.hit, true, "上沿外 3px 也点得到");
	}
	await run(async (T) => {
		document.documentElement.setAttribute("data-qu-mode", "light");
		await T.mount(T.h("div"));
	});
});

test("0.17.37 Sheet 正文里套着一层自己滚的（用户 12-04）：那层没在顶时往下拉是它在滚、面板不动；滚到顶再拉才拉面板", { skip }, async () => {
	await run(async (T) => {
		const { h, m } = T;
		const rows = Array.from({ length: 40 }, (_, i) => h("div", { key: i, style: { height: "44px" } }, "第 " + i + " 行"));
		await T.mount(h(m.Sheet, { open: true, onClose() {}, title: "面板" }, h("div", { id: "inner", style: { height: "300px", overflowY: "auto" } }, rows)));
		await T.wait(450);
		document.getElementById("inner").scrollTop = 600;
		await T.wait(60);
	});
	const pull = async () => {
		const { x, y } = await center("#inner");
		await browser.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
		for (let i = 1; i <= 8; i++) {
			await browser.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + i * 15 }] });
			await pause(16);
		}
		const mid = await run(() => ({ panel: getComputedStyle(document.querySelector(".qum-sheet")).transform, top: document.getElementById("inner").scrollTop }));
		await browser.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
		await pause(400);
		return mid;
	};
	const a = await pull();
	assert.equal(a.panel, "none", "里面那层没到顶：面板不跟着走");
	assert.ok(a.top < 600, "里面那层往回滚了：" + a.top);
	await run(async (T) => {
		document.getElementById("inner").scrollTop = 0;
		await T.wait(60);
	});
	const b = await pull();
	assert.notEqual(b.panel, "none", "到顶了：往下拉拉的是面板");
	await run((T) => T.mount(T.h("div")));
});

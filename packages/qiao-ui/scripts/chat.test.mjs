// 移动端聊天组件（src/mobile/chat.js 等）的行为测试：Mac 上 `node --test scripts/chat.test.mjs`。
// 没有 DOM：直接跑源码（同预览页的加载顺序），React 的 hook 换成一个最小的「浅渲染」——调组件函数拿到元素树，
// 按属性找按钮、输入框，调它们的 onClick / onKeyDown，再渲染一遍看结果。子组件（c.Button 这些）不展开。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const { MOBILE_JS } = await import("./build.mjs");
const read = (path) => readFile(new URL(path, import.meta.url), "utf8");

function umd(source, require = () => undefined) {
	const module = { exports: {} };
	new Function("exports", "module", "require", source)(module.exports, module, require);
	return module.exports;
}
const React = umd(await read("../vendor/react.production.min.js"));
const ReactDOM = umd(await read("../vendor/react-dom.production.min.js"), () => React);
const SOURCES = [await read("../src/qiao-ui.js"), ...(await Promise.all(MOBILE_JS.map((f) => read("../src/mobile/" + f))))];

/** 一个能反复渲染同一个组件的小宿主：hook 状态按调用顺序存，effect 在渲染后按依赖跑。 */
/** opts.context(ctx)：换掉 useContext 的值（给 ToastHost 一个弹层容器）；返回 undefined 时用默认值。 */
function harness(opts = {}) {
	let slots = [];
	let i = 0;
	let pending = [];
	const same = (a, b) => a && b && a.length === b.length && a.every((x, k) => Object.is(x, b[k]));
	const fake = Object.assign(Object.create(React), {
		useState: (init) => {
			const at = i++;
			if (!(at in slots)) slots[at] = { v: typeof init === "function" ? init() : init };
			const s = slots[at];
			return [s.v, (next) => (s.v = typeof next === "function" ? next(s.v) : next)];
		},
		useRef: (init) => {
			const at = i++;
			if (!(at in slots)) slots[at] = { current: init };
			return slots[at];
		},
		useMemo: (fn, deps) => {
			const at = i++;
			if (!(at in slots) || !same(slots[at].deps, deps)) slots[at] = { v: fn(), deps };
			return slots[at].v;
		},
		useCallback: (fn, deps) => fake.useMemo(() => fn, deps),
		useEffect: (fn, deps) => {
			const at = i++;
			const prev = slots[at];
			if (prev && deps && same(prev.deps, deps)) return;
			slots[at] = { deps, cleanup: prev && prev.cleanup };
			pending.push(() => {
				if (slots[at].cleanup) slots[at].cleanup();
				const out = fn();
				slots[at].cleanup = typeof out === "function" ? out : null;
			});
		},
		useContext: (ctx) => {
			const v = opts.context ? opts.context(ctx) : undefined;
			return v === undefined ? ctx._currentValue : v;
		},
		useId: () => ":r" + i++ + ":",
		useImperativeHandle: () => {},
		useSyncExternalStore: (sub, get) => get(),
	});
	fake.useLayoutEffect = fake.useEffect;
	const scope = {};
	// 同 build.mjs：nav.js、form.js 直接调 qiaoMobileModule，按参数给
	for (const src of SOURCES) new Function("globalThis", "qiaoMobileModule", src)(scope, scope.qiaoMobileModule);
	const ui = scope.createQiaoUI(fake, ReactDOM);
	ui.setLocale("zh");
	const m = scope.createQiaoMobile(fake, ReactDOM, ui);
	/** render(Comp, props)：渲染一遍（跑完 effect），返回元素树。 */
	const render = (Comp, props) => {
		i = 0;
		pending = [];
		const tree = Comp(props);
		const run = pending;
		pending = [];
		run.forEach((f) => f());
		return tree;
	};
	return { m, ui, render, reset: () => (slots = []) };
}

/** 元素树里所有元素（含字符串类型和函数类型，不展开函数组件）。 */
function all(node, out = []) {
	if (node == null || typeof node !== "object") return out;
	if (Array.isArray(node)) {
		node.forEach((n) => all(n, out));
		return out;
	}
	if (node.props) {
		out.push(node);
		all(node.props.children, out);
	} else if (node.containerInfo) all(node.children, out); // createPortal 的产物
	return out;
}
const find = (tree, pred) => all(tree).find(pred);
const byRole = (tree, role) => find(tree, (e) => e.props["data-role"] === role);
const textOf = (node) => (node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : Array.isArray(node) ? node.map(textOf).join("") : textOf(node.props && node.props.children));
const key = (k, more) => Object.assign({ key: k, preventDefault() { this.defaultPrevented = true; }, defaultPrevented: false, nativeEvent: {} }, more);

/* ------------------------------------------------------------ Composer */

test("Composer：空着右边是麦克风；有字换成发送；在答（busy + onStop）时是停止，不管有没有字", () => {
	const { m, render } = harness();
	const base = { onAdd() {}, onMic() {}, onStop() {}, onSubmit() {} };
	let tree = render(m.Composer, Object.assign({ value: "" }, base));
	assert.ok(byRole(tree, "add"));
	assert.ok(byRole(tree, "mic"));
	assert.equal(byRole(tree, "send"), undefined);
	assert.equal(tree.props["data-action"], "mic");
	tree = render(m.Composer, Object.assign({ value: "  " }, base));
	assert.equal(tree.props["data-action"], "mic", "只有空格不算有字");
	tree = render(m.Composer, Object.assign({ value: "你好" }, base));
	assert.ok(byRole(tree, "send"));
	assert.equal(byRole(tree, "mic"), undefined);
	tree = render(m.Composer, Object.assign({ value: "你好", busy: true }, base));
	assert.ok(byRole(tree, "stop"));
	assert.equal(byRole(tree, "send"), undefined);
	tree = render(m.Composer, Object.assign({ value: "", busy: true }, base));
	assert.equal(tree.props["data-action"], "stop");
	// 没给 onStop：busy 不出停止，照常按字切换
	tree = render(m.Composer, { value: "你好", busy: true, onSubmit() {} });
	assert.equal(tree.props["data-action"], "send");
	// 自定义 right 在空着时显示；sendable 覆盖「有没有字」（只有附件也能发）
	tree = render(m.Composer, { value: "", right: "R", onSubmit() {} });
	assert.equal(tree.props["data-action"], "right");
	tree = render(m.Composer, { value: "", sendable: true, onSubmit() {} });
	assert.equal(tree.props["data-action"], "send");
	// 不能用 / 只读：不出发送
	assert.equal(render(m.Composer, { value: "你好", disabled: true, onSubmit() {} }).props["data-action"], "none");
	assert.equal(render(m.Composer, { value: "你好", readOnly: true, onSubmit() {}, onMic() {} }).props["data-action"], "none");
});

test("Composer：点发送交出去掉首尾空格的字、清空、失焦；onSubmit 返回 false 时留着；点停止调 onStop", () => {
	const { m, render } = harness();
	const sent = [];
	let value = "  帮我总结  ";
	const changes = [];
	let blurred = 0;
	const props = () => ({ value, onValueChange: (v) => (changes.push(v), (value = v)), onSubmit: (t) => sent.push(t) });
	let tree = render(m.Composer, props());
	const area = find(tree, (e) => e.type === "textarea");
	area.ref({ value, style: {}, scrollHeight: 40, blur: () => blurred++ });
	byRole(tree, "send").props.onClick();
	assert.deepEqual(sent, ["帮我总结"]);
	assert.deepEqual(changes, [""]);
	assert.equal(blurred, 1);
	// 发送按钮按下时不抢焦点（不先收键盘）
	const ev = { preventDefault() { this.done = true; } };
	value = "再来";
	tree = render(m.Composer, props());
	byRole(tree, "send").props.onPointerDown(ev);
	assert.equal(ev.done, true);
	// 返回 false：不清空
	tree = render(m.Composer, { value: "留着", onValueChange: (v) => changes.push(v), onSubmit: () => false });
	byRole(tree, "send").props.onClick();
	assert.deepEqual(changes, [""]);
	let stopped = 0;
	tree = render(m.Composer, { value: "", busy: true, onStop: () => stopped++ });
	byRole(tree, "stop").props.onClick();
	assert.equal(stopped, 1);
});

test("Composer：回车默认换行；enterSends 时回车发送、Shift+回车换行；输入法组字中的回车不算；⌘/Ctrl+回车总是发送", () => {
	const { m, render } = harness();
	const sent = [];
	const area = (props) => find(render(m.Composer, Object.assign({ value: "早上好", onSubmit: (t) => sent.push(t) }, props)), (e) => e.type === "textarea");
	let e = key("Enter");
	area({}).props.onKeyDown(e);
	assert.equal(e.defaultPrevented, false);
	assert.deepEqual(sent, []);
	e = key("Enter");
	area({ enterSends: true }).props.onKeyDown(e);
	assert.equal(e.defaultPrevented, true);
	assert.deepEqual(sent, ["早上好"]);
	e = key("Enter", { shiftKey: true });
	area({ enterSends: true }).props.onKeyDown(e);
	assert.equal(e.defaultPrevented, false);
	e = key("Enter", { nativeEvent: { isComposing: true } });
	area({ enterSends: true }).props.onKeyDown(e);
	assert.equal(e.defaultPrevented, false);
	e = key("Enter", { keyCode: 229 });
	area({ enterSends: true }).props.onKeyDown(e);
	assert.equal(e.defaultPrevented, false);
	e = key("Enter", { metaKey: true });
	area({}).props.onKeyDown(e);
	assert.equal(e.defaultPrevented, true);
	assert.deepEqual(sent, ["早上好", "早上好"]);
	// 键盘提示：enterSends 时显示「发送」
	assert.equal(area({ enterSends: true }).props.enterKeyHint, "send");
	assert.equal(area({}).props.enterKeyHint, "enter");
});

test("Composer：随字长高，到 maxHeight 封顶后里面滚；一行放不下 / 有换行 / 上面有东西时字在上（stacked），清空回一行", () => {
	const { m, render } = harness();
	const el = { value: "", style: {}, scrollHeight: 40 };
	let tree = render(m.Composer, { value: "" });
	assert.equal(tree.props["data-layout"], "inline");
	find(tree, (e) => e.type === "textarea").ref(el);
	// 一行
	el.value = "短";
	el.scrollHeight = 40;
	tree = render(m.Composer, { value: "短" });
	assert.equal(el.style.height, "40px");
	assert.equal(el.style.overflowY, "hidden");
	assert.equal(tree.props["data-layout"], "inline");
	// 三行：长高、展开
	el.value = "很长的一段字";
	el.scrollHeight = 84;
	render(m.Composer, { value: "很长的一段字" });
	tree = render(m.Composer, { value: "很长的一段字" });
	assert.equal(el.style.height, "84px");
	assert.equal(tree.props["data-layout"], "stacked");
	// 很多行：封顶
	el.value = "非常长";
	el.scrollHeight = 600;
	render(m.Composer, { value: "非常长", maxHeight: 160 });
	assert.equal(el.style.height, "160px");
	assert.equal(el.style.overflowY, "auto");
	// 清空：回一行、不量
	el.value = "";
	render(m.Composer, { value: "" });
	tree = render(m.Composer, { value: "" });
	assert.equal(el.style.height, "");
	assert.equal(tree.props["data-layout"], "inline");
	// 上面有附件 / 引用：直接 stacked；layout 可以写死
	assert.equal(render(m.Composer, { value: "", top: "引用" }).props["data-layout"], "stacked");
	assert.equal(render(m.Composer, { value: "", top: [null, false] }).props["data-layout"], "inline");
	assert.equal(render(m.Composer, { value: "", top: "引用", layout: "inline" }).props["data-layout"], "inline");
});

test("Composer：不受控时自己存字，发送后清空；dock 时带 --qum-kb", () => {
	const { m, render } = harness();
	const sent = [];
	let tree = render(m.Composer, { onSubmit: (t) => sent.push(t), dock: true });
	assert.equal(tree.props.style["--qum-kb"], "0px");
	assert.ok("data-dock" in tree.props);
	find(tree, (e) => e.type === "textarea").props.onChange({ target: { value: "自己存" } });
	tree = render(m.Composer, { onSubmit: (t) => sent.push(t), dock: true });
	assert.equal(find(tree, (e) => e.type === "textarea").props.value, "自己存");
	byRole(tree, "send").props.onClick();
	tree = render(m.Composer, { onSubmit: (t) => sent.push(t), dock: true });
	assert.deepEqual(sent, ["自己存"]);
	assert.equal(find(tree, (e) => e.type === "textarea").props.value, "");
});

test("Composer：suggestion 在输入框空着、上面没东西时出在卡上面；点了填进输入框并通知 onAcceptSuggestion；有字 / 有附件 / 不能用时不出", () => {
	const { m, render } = harness();
	const accepted = [];
	const changes = [];
	const props = (more) => Object.assign({ value: "", suggestion: "帮我做成图表", onAcceptSuggestion: (t) => accepted.push(t), onValueChange: (v) => changes.push(v) }, more);
	let tree = render(m.Composer, props());
	const chip = () => find(tree, (e) => e.props.className === "qum-composer-suggest");
	assert.ok(chip());
	const wrap = () => find(tree, (e) => e.props.className === "qum-composer-guess");
	assert.equal(tree.props.children[0], wrap(), "在输入卡前面（上面），占位置");
	assert.equal(wrap().props["data-open"], "");
	const ev = { preventDefault() { this.done = true; } };
	chip().props.onMouseDown(ev);
	assert.equal(ev.done, true, "按下不抢焦点");
	chip().props.onClick();
	assert.deepEqual(changes, ["帮我做成图表"]);
	assert.deepEqual(accepted, ["帮我做成图表"]);
	// 收起：外框收着（inert），字留到动画完；点了也不填
	tree = render(m.Composer, props({ value: "有字" }));
	tree = render(m.Composer, props({ value: "有字" }));
	assert.equal(wrap().props["data-open"], undefined);
	assert.equal(wrap().props.inert, "");
	assert.equal(chip().props.tabIndex, -1);
	chip().props.onClick();
	assert.deepEqual(accepted, ["帮我做成图表"]);
	// 一开始就不出：外框还在（高 0），出现时才有展开的过渡
	for (const more of [{ value: "有字" }, { top: "附件" }, { disabled: true }, { suggestion: "  " }]) {
		const fresh = harness();
		tree = fresh.render(fresh.m.Composer, props(more));
		assert.equal(chip(), undefined);
		assert.ok(wrap());
		assert.equal(wrap().props["data-open"], undefined);
		assert.equal(wrap().props.inert, "");
	}
});

test("Composer：above 在猜测和输入卡中间（Bot 的任务条）；没给时不画", () => {
	const { m, render } = harness();
	let tree = render(m.Composer, { value: "", suggestion: "猜一句", above: "任务条", onValueChange() {} });
	const kids = tree.props.children.filter(Boolean);
	assert.equal(kids[0].props.className, "qum-composer-guess");
	assert.equal(kids[1].props.className, "qum-composer-above");
	assert.equal(kids[1].props.children, "任务条");
	assert.equal(kids[2].props.className, "qum-composer-card");
	tree = render(m.Composer, { value: "" });
	assert.equal(find(tree, (e) => e.props.className === "qum-composer-above"), undefined);
});

/* ------------------------------------------------------------ ToolRunGroup */

test("ToolRunGroup：默认收着，点组头展开 / 再点收起并通知 onOpenChange；受控时听 open；组头文案按在跑 / 次数", () => {
	const { m, render } = harness();
	const items = [{ key: 1, title: "读取 a.ts" }, { key: 2, title: "终端 · npm test", state: "error" }];
	const changes = [];
	let tree = render(m.ToolRunGroup, { items, onOpenChange: (o) => changes.push(o) });
	const head = () => find(tree, (e) => e.props.className === "qum-tools-head");
	assert.equal(head().props["aria-expanded"], false);
	assert.equal(find(tree, (e) => e.type === "ol"), undefined);
	assert.equal(textOf(find(tree, (e) => e.props.className === "qum-tools-summary")), "执行工具 2 次");
	head().props.onClick();
	tree = render(m.ToolRunGroup, { items, onOpenChange: (o) => changes.push(o) });
	assert.equal(head().props["aria-expanded"], true);
	const list = find(tree, (e) => e.type === "ol");
	assert.equal(list.props.children.length, 2);
	assert.equal(list.props.children[1].props.state, "error");
	head().props.onClick();
	tree = render(m.ToolRunGroup, { items, onOpenChange: (o) => changes.push(o) });
	assert.equal(head().props["aria-expanded"], false);
	assert.deepEqual(changes, [true, false]);
	// 受控：点了只通知，open 不变
	tree = render(m.ToolRunGroup, { items, open: false, onOpenChange: (o) => changes.push(o) });
	head().props.onClick();
	tree = render(m.ToolRunGroup, { items, open: false, onOpenChange: (o) => changes.push(o) });
	assert.equal(head().props["aria-expanded"], false);
	assert.deepEqual(changes, [true, false, true]);
	// 文案
	const t = (k, p) => ({ "m.chat.toolsRunning": "正在执行中", "m.chat.seconds": p && p.n + " 秒", "m.chat.toolsDone": p && "执行工具 " + p.n + " 次", "m.chat.done": "已完成" })[k];
	assert.equal(m.toolRunSummary({ running: true, seconds: 5.4, current: "npm test" }, t), "正在执行中 · 5 秒 · npm test");
	assert.equal(m.toolRunSummary({ running: true, seconds: 0.4 }, t), "正在执行中");
	assert.equal(m.toolRunSummary({ count: 0 }, t), "已完成");
	assert.equal(m.toolRunSummary({ count: 7 }, t), "执行工具 7 次");
	tree = render(m.ToolRunGroup, { items, running: true, summary: "过程", defaultOpen: true });
	assert.equal(textOf(find(tree, (e) => e.props.className === "qum-tools-summary")), "过程");
	assert.ok("data-running" in tree.props);
});

test("ToolStep：有 detail 才能点开（按钮 + aria-expanded），没有就是一行字；状态写在 data-state", () => {
	const { m, render } = harness();
	let tree = render(m.ToolStep, { title: "读取 a.ts", state: "done" });
	assert.equal(tree.props["data-state"], "done");
	assert.equal(find(tree, (e) => e.type === "button"), undefined);
	tree = render(m.ToolStep, { title: "终端", state: "error", detail: "Traceback" });
	const row = find(tree, (e) => e.type === "button");
	assert.equal(row.props["aria-expanded"], false);
	row.props.onClick();
	tree = render(m.ToolStep, { title: "终端", state: "error", detail: "Traceback" });
	assert.equal(textOf(find(tree, (e) => e.props.className === "qum-step-detail")), "Traceback");
});

/* ------------------------------------------------------------ ChatMessage / ThinkingRow */

test("ChatMessage：助手有头像行（接着说的没有），用户灰色气泡（同电脑）靠右没有头像行；失败出重发；菜单用 LongPressMenu 包气泡", () => {
	const { m, render } = harness();
	let tree = render(m.ChatMessage, { name: "小巧", time: "10:24", children: "你好" });
	assert.equal(tree.props["data-side"], "assistant");
	const head = find(tree, (e) => e.props.className === "qum-msg-head");
	assert.ok(head);
	assert.match(textOf(head), /小巧10:24/);
	tree = render(m.ChatMessage, { name: "小巧", continued: true, children: "接着说" });
	assert.equal(find(tree, (e) => e.props.className === "qum-msg-head"), undefined);
	assert.ok("data-cont" in tree.props);
	tree = render(m.ChatMessage, { side: "user", name: "我", children: "在吗" });
	assert.equal(tree.props["data-side"], "user");
	assert.equal(tree.props["data-tone"], "fill");
	assert.equal(find(tree, (e) => e.props.className === "qum-msg-head"), undefined);
	assert.equal(render(m.ChatMessage, { side: "user", tone: "primary", children: "x" }).props["data-tone"], "primary");
	// 失败 + 重发
	let retried = 0;
	tree = render(m.ChatMessage, { side: "user", children: "发给店长", status: "failed", onRetry: () => retried++ });
	find(tree, (e) => e.props.className === "qum-msg-retry").props.onClick();
	assert.equal(retried, 1);
	assert.equal(tree.props["data-status"], "failed");
	// 长按菜单：气泡就是 LongPressMenu
	tree = render(m.ChatMessage, { children: "长按我", menu: [{ key: "copy", label: "复制" }] });
	const bubble = find(tree, (e) => e.props.className === "qum-msg-bubble");
	assert.equal(bubble.type, m.LongPressMenu);
	// text 走 Markdown，代码块换成手机 CodeBlock
	tree = render(m.ChatMessage, { text: "```js\nx\n```" });
	const md = find(tree, (e) => e.props.text === "```js\nx\n```");
	assert.equal(typeof md.props.renderCode, "function");
	assert.equal(md.props.renderCode({ code: "x", language: "js" }).type, m.CodeBlock);
	// bubble=false：不包气泡
	tree = render(m.ChatMessage, { side: "user", bubble: false, attachments: "图" });
	assert.equal(find(tree, (e) => e.props.className === "qum-msg-bubble"), undefined);
	assert.equal(textOf(find(tree, (e) => e.props.className === "qum-msg-atts")), "图");
});

test("ThinkingRow：role=status、三个点、默认「正在思考」，可以换字", () => {
	const { m, render } = harness();
	let tree = render(m.ThinkingRow, {});
	assert.equal(tree.props.role, "status");
	assert.equal(find(tree, (e) => e.props.className === "qum-dots").props.children.length, 3);
	assert.equal(textOf(find(tree, (e) => e.props.className === "qum-thinking-text")), "正在思考");
	tree = render(m.ThinkingRow, { label: "正在查资料" });
	assert.equal(textOf(find(tree, (e) => e.props.className === "qum-thinking-text")), "正在查资料");
});

/* ------------------------------------------------------------ CodeBlock */

test("CodeBlock（手机）：用的是桌面 ui.CodeBlock；头部一直在；diff 按行分类、头部带增删数；复制换成手机按钮", () => {
	const { m, ui, render } = harness();
	let tree = render(m.CodeBlock, { code: "npm test" });
	assert.equal(tree.type, ui.CodeBlock);
	assert.match(tree.props.className, /qum-code/);
	assert.equal(textOf(tree.props.title), "代码", "没有语言、文件名时头部写「代码」，复制按钮不浮在右上角");
	assert.equal(tree.props.renderCopy().props.text, "npm test");
	tree = render(m.CodeBlock, { code: "x", file: "src/a.ts", language: "ts" });
	assert.equal(textOf(tree.props.title), "src/a.ts");
	const diff = "--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n+more\n ctx";
	tree = render(m.CodeBlock, { code: diff, language: "diff" });
	assert.equal(tree.props.diff, true);
	assert.match(textOf(tree.props.title), /\+2−1/);
	// 桌面 CodeBlock：diff 每行一个 span，按 diffKind 分类；不传 diff 时原样（桌面默认外观不变）
	const desk = render(ui.CodeBlock, tree.props);
	const kinds = all(desk).filter((e) => e.props.className === "qu-diff-line").map((e) => e.props["data-kind"]);
	assert.deepEqual(kinds, ["meta", "meta", "hunk", "del", "add", "add", "ctx"]);
	const plain = render(ui.CodeBlock, { code: "a\nb", language: "txt" });
	assert.equal(find(plain, (e) => e.type === "code").props.children, "a\nb");
	assert.equal(find(plain, (e) => e.type === "pre").props["data-diff"], undefined);
});

/* ------------------------------------------------------------ Uploader strip / toast anchor / JumpToLatest */

test("Uploader layout=strip：横条、默认没有添加格；文件显示名字 + 大小", () => {
	const { m, render } = harness();
	let tree = render(m.Uploader, { layout: "strip", items: [{ id: 1, name: "周报.xlsx", size: 48213 }] });
	assert.equal(tree.props["data-layout"], "strip");
	assert.equal(find(tree, (e) => e.props.className === "qum-up-add"), undefined);
	tree = render(m.Uploader, { layout: "strip", addable: true, items: [] });
	assert.ok(find(tree, (e) => e.props.className === "qum-up-add"));
	tree = render(m.Uploader, { items: [] });
	assert.equal(tree.props["data-layout"], "grid");
	assert.ok(find(tree, (e) => e.props.className === "qum-up-add"), "宫格默认照旧有添加格");
	// 格子本身是子组件：单独渲染一格
	const tile = all(render(m.Uploader, { layout: "strip", items: [{ id: 1, name: "周报.xlsx", size: 48213, status: "error" }] })).find((e) => e.props.item);
	const face = render(tile.type, tile.props);
	assert.equal(face.props["data-kind"], "file");
	assert.match(textOf(face), /周报\.xlsx47 KB/);
});

test("toast 贴着 anchor：默认在它上方 gap 12（相对弹层容器的 bottom），placement=bottom 时在它下方", () => {
	const { m } = harness();
	const layer = { top: 0, bottom: 800 };
	const composer = { top: 700, bottom: 756 };
	assert.deepEqual(m.anchoredToastOffset(composer, layer), { bottom: 112 });
	assert.deepEqual(m.anchoredToastOffset(composer, layer, "top", 8), { bottom: 108 });
	assert.deepEqual(m.anchoredToastOffset(composer, layer, "bottom"), { top: 768 });
	// 弹层容器不在页面顶上（预览的手机框）：按容器算
	assert.deepEqual(m.anchoredToastOffset({ top: 500.4, bottom: 540 }, { top: 100, bottom: 860 }, "top", 12), { bottom: 372 });
	// anchor 在容器下面（键盘把它挤出去了）：不出负数
	assert.deepEqual(m.anchoredToastOffset({ top: 900, bottom: 950 }, layer, "top", 12), { bottom: 0 });
});

/** 弹层里的一条 toast：ToastHost 拿到假的弹层容器，找到 ToastItem 元素后单独渲染（effect 跑完再渲染一次）。 */
function toastSlot(anchor, scope) {
	const layer = { nodeType: 1, isConnected: true, getBoundingClientRect: () => ({ top: 0, bottom: 800, width: 375, height: 800 }) };
	const { m, render } = harness({ context: (ctx) => (ctx._currentValue === null ? layer : undefined) });
	m.toast("已删除", { scope, anchor, action: { label: "撤销", onClick() {} } });
	const item = find(render(m.ToastHost, { scope }), (e) => e.props.item);
	const first = render(item.type, item.props);
	return { first, second: render(item.type, item.props) };
}

test("toast anchor 量不到时按普通 toast 显示：ref 空着（这一页没有输入框）、元素 0×0（display:none）、不在页面上；量得到时只藏第一帧", () => {
	const empty = toastSlot({ current: null }, "a1");
	for (const el of [empty.first, empty.second]) {
		assert.equal(el.props.style, undefined, "ref 空着：不藏、不改位置");
		assert.equal(el.props["data-anchored"], undefined);
	}
	const zero = toastSlot({ current: { isConnected: true, getBoundingClientRect: () => ({ top: 0, bottom: 0, width: 0, height: 0 }) } }, "a2");
	assert.deepEqual(zero.first.props.style, { visibility: "hidden" }, "绑上了、还没量：只藏这一帧");
	assert.equal(zero.second.props.style, undefined, "量出 0×0：退回老位置，不跑到屏幕上面");
	assert.equal(zero.second.props["data-anchored"], undefined);
	const gone = toastSlot({ current: { isConnected: false, getBoundingClientRect: () => ({ top: 700, bottom: 756, width: 300, height: 56 }) } }, "a3");
	assert.equal(gone.second.props.style, undefined);
	const ok = toastSlot({ current: { isConnected: true, getBoundingClientRect: () => ({ top: 700, bottom: 756, width: 300, height: 56 }) } }, "a4");
	assert.deepEqual(ok.second.props.style, { bottom: 112 });
	assert.equal(ok.second.props["data-anchored"], "top");
});

test("Composer dock 放进 Page 底栏：给 .qum-page-bottom 打 data-flush（不靠 :has），卸掉 / 不 dock 时去掉", async () => {
	const { m, render } = harness();
	const attrs = new Set();
	const bar = { setAttribute: (k) => attrs.add(k), removeAttribute: (k) => attrs.delete(k) };
	const wrap = { closest: (sel) => (sel === ".qum-page-bottom" ? bar : null) };
	let tree = render(m.Composer, { dock: true });
	tree.ref({ parentElement: wrap });
	render(m.Composer, { dock: true });
	assert.ok(attrs.has("data-flush"));
	render(m.Composer, { dock: false });
	assert.equal(attrs.has("data-flush"), false);
	const css = (await read("../src/mobile/chat.css")).replace(/\/\*[\s\S]*?\*\//g, "");
	assert.match(css, /\.qum-page-bottom\[data-flush\]\s*\{[^}]*padding: 0;[^}]*border-top: 0;/);
	assert.doesNotMatch(css, /\.qum-page-bottom\[data-flush\],\s*\n?\.qum-page-bottom:has/, "不和 :has 写在同一条选择器列表里");
});

test("Composer 在答（busy + onStop）时键盘不发：enterSends 的回车、⌘+回车都不发；猜测也不出，点猜测同步聚焦", () => {
	const { m, render } = harness();
	const sent = [];
	let tree = render(m.Composer, { value: "排队的话", busy: true, onStop() {}, enterSends: true, onSubmit: (t) => sent.push(t) });
	const area = find(tree, (e) => e.type === "textarea");
	for (const more of [{}, { metaKey: true }]) {
		const e = key("Enter", more);
		area.props.onKeyDown(e);
		assert.equal(e.defaultPrevented, true);
	}
	assert.deepEqual(sent, []);
	tree = render(m.Composer, { value: "", busy: true, onStop() {}, suggestion: "猜一句" });
	assert.equal(find(tree, (e) => e.props.className === "qum-composer-suggest"), undefined);
	let focused = 0;
	tree = render(m.Composer, { value: "", suggestion: "猜一句", onValueChange() {} });
	find(tree, (e) => e.type === "textarea").ref({ value: "", style: {}, focus: () => focused++ });
	find(tree, (e) => e.props.className === "qum-composer-suggest").props.onClick();
	assert.equal(focused, 1, "点按里同步聚焦，不等 setTimeout");
});

test("JumpToLatest：BackTop 的到底模式（BackTop 本来就是圆角方形）、居中", () => {
	const { m, render } = harness();
	const el = render(m.JumpToLatest, { count: 3 });
	assert.equal(el.type, m.BackTop);
	assert.equal(el.props.mode, "bottom");
	assert.equal(el.props.align, "center");
	assert.equal(el.props.count, 3);
	assert.equal(render(m.JumpToLatest, { align: "end" }).props.align, "end");
});

test("样式：输入卡灰色实心圆角 22（无边框投影），发送是圆钮（方案 B）；气泡用 --qu-r 令牌；chat.css 进了 mobile.js", async () => {
	const { MOBILE_CSS } = await import("./build.mjs");
	assert.ok(MOBILE_CSS.includes("chat.css"));
	assert.ok(MOBILE_JS.includes("chat.js"));
	const css = (await read("../src/mobile/chat.css")).replace(/\/\*[\s\S]*?\*\//g, "");
	const rule = (sel) => new RegExp(sel.replace(/[[\]().*+?^$|\\]/g, "\\$&") + "\\s*\\{([^}]*)\\}").exec(css)?.[1] ?? "";
	const card = rule(".qum-composer-card");
	assert.match(card, /--qum-composer-r: 22px;/);
	assert.match(card, /border-radius: var\(--qum-composer-r\)/);
	assert.match(card, /background: var\(--qu-fill\)/);
	assert.match(card, /border: 0/);
	assert.match(card, /box-shadow: none/);
	assert.doesNotMatch(css, /backdrop-filter/);
	assert.doesNotMatch(rule(".qum-composer[data-layout=\"stacked\"] .qum-composer-card"), /border-radius/, "展开后圆角不变");
	assert.match(rule(".qum-composer-btn,\n.qum-composer-send"), /border-radius: var\(--qum-r-icon\)/);
	assert.match(rule(".qum-msg-bubble"), /border-radius: var\(--qu-r-2xl\)/);
});

test("ToolRunGroup：项里 key 是 undefined 时用下标（不盖掉），空项跳过", () => {
	const { m, render } = harness();
	const tree = render(m.ToolRunGroup, { open: true, items: [{ key: undefined, title: "读表" }, null, { title: "画图" }, { key: "k3", title: "发出去" }] });
	const ol = find(tree, (e) => e.type === "ol");
	assert.deepEqual(ol.props.children.map((e) => e.key), ["0", "1", "k3"]);
});

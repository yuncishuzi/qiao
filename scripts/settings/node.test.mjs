// node --test scripts/settings/node.test.mjs
// dsh-qiao-settings node 半边：主题色读外壳的 shell-prefs.json（整台电脑一份），接口只读，页面 <head> 里那段一打开就套上主题色的脚本。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const mod = await import("../../internal/app/plugins/dsh-qiao-settings/index.js");
const tmp = () => mkdtempSync(join(tmpdir(), "qiao-settings-"));

test("读外壳的 shell-prefs.json：palette 之外的键不管；没有、坏了、值不对都当没设过", () => {
	const file = join(tmp(), "shell-prefs.json");
	assert.deepEqual(mod.readState(file), {});
	writeFileSync(file, JSON.stringify({ "ui-zoom": "110", palette: "plum", theme: "dark" }));
	assert.deepEqual(mod.readState(file), { palette: "plum" });
	writeFileSync(file, "{oops");
	assert.deepEqual(mod.readState(file), {});
	writeFileSync(file, JSON.stringify({ palette: "</script>" }));
	assert.deepEqual(mod.readState(file), {});
	assert.deepEqual(mod.readState(null), {});
});

test("接口只有 get，每次现读文件（外壳改了马上读得到）；改颜色不经这里", () => {
	const file = join(tmp(), "shell-prefs.json");
	const handler = mod.createHandler({ file });
	assert.deepEqual(handler.handle({ op: "get" }), {});
	writeFileSync(file, JSON.stringify({ palette: "dusk" }));
	assert.deepEqual(handler.handle({ op: "get" }), { palette: "dusk" });
	assert.throws(() => handler.handle({ op: "palette", palette: "ink" }), (e) => e.code === "settings/invalid");
	assert.deepEqual(mod.createHandler({ file: null }).handle({ op: "get" }), {});
});

test("启动时套用：index-inject 放全局和 <head> 脚本，取外壳里的值；换了值下次出页面就是新的", () => {
	const file = join(tmp(), "shell-prefs.json");
	writeFileSync(file, JSON.stringify({ palette: "ink" }));
	let inject;
	const ctx = {
		on: (name, fn) => { if (name === "webserver/index-inject") inject = fn; },
		effect: () => {},
		connection: { fetch: { register: () => () => {} } }
	};
	mod.apply(ctx, { shellPrefsFile: file });
	const table = [];
	inject(table);
	assert.deepEqual(table[0], { kind: "global", name: "__QIAO_SETTINGS__", value: { palette: "ink" } });
	assert.equal(table[1].kind, "script");
	assert.equal(table[1].placement, "head");
	const attrs = {};
	new Function("document", table[1].text)({ documentElement: { setAttribute: (k, v) => { attrs[k] = v; } } });
	assert.deepEqual(attrs, { "data-qu-palette": "ink" });
	writeFileSync(file, JSON.stringify({ palette: "green" }));
	const again = [];
	inject(again);
	assert.deepEqual(again[0].value, { palette: "green" });
	// 没设过：只放全局，不写属性（qiao-ui 用默认色）
	const empty = [];
	let injectEmpty;
	mod.apply({ ...ctx, on: (name, fn) => { if (name === "webserver/index-inject") injectEmpty = fn; } }, { shellPrefsFile: join(tmp(), "none.json") });
	injectEmpty(empty);
	assert.equal(empty.length, 1);
	assert.equal(mod.paletteScript({ palette: "x\"<" }), "");
});

test("应用图标：shell-prefs.json 的 app-icon（外壳写的 JSON 文本）读成 appIcon + 原文，放进 __QIAO_SETTINGS__；坏的当没设过", () => {
	const file = join(tmp(), "shell-prefs.json");
	const raw = '{"style":"tint","look":"auto","dark":true,"tint":{"light":"#96502c","dark":"#6e3a20"}}';
	writeFileSync(file, JSON.stringify({ palette: "dusk", "app-icon": raw }));
	assert.deepEqual(mod.readState(file), { palette: "dusk", appIcon: { style: "tint", look: "auto" }, appIconRaw: raw });
	for (const bad of ['{"style":"x","look":"auto"}', '{"style":"qiao"}', "{oops", "", 3]) {
		writeFileSync(file, JSON.stringify({ "app-icon": bad }));
		assert.deepEqual(mod.readState(file), {}, String(bad));
	}
	writeFileSync(file, JSON.stringify({ "app-icon": '{"style":"qiao","look":"light"}' }));
	let inject;
	mod.apply({ on: (name, fn) => { if (name === "webserver/index-inject") inject = fn; }, effect: () => {}, connection: { fetch: { register: () => () => {} } } }, { shellPrefsFile: file });
	const table = [];
	inject(table);
	assert.deepEqual(table[0].value, { appIcon: { style: "qiao", look: "light" }, appIconRaw: '{"style":"qiao","look":"light"}' });
	assert.equal(table.length, 1, "没有主题色时不写 <head> 脚本");
});

test("工作步骤展示「详细」的运行中自动展开：每个工作区一份（$DSH_HOME/qiao-work-steps.json），get 带上它，step-groups-open 写它", () => {
	const dir = tmp();
	const file = join(dir, "shell-prefs.json");
	const workStepsFile = join(dir, "home", "qiao-work-steps.json");
	writeFileSync(file, JSON.stringify({ palette: "ink", "step-groups-open": "off" }));
	const handler = mod.createHandler({ file, workStepsFile });
	assert.deepEqual(handler.handle({ op: "get" }), { palette: "ink" }, "shell-prefs 里的不算（那是整台电脑一份）");
	assert.deepEqual(handler.handle({ op: "step-groups-open", value: "off" }), { palette: "ink", stepGroupsOpen: "off" });
	assert.deepEqual(JSON.parse(readFileSync(workStepsFile, "utf8")), { stepGroupsOpen: "off" });
	assert.deepEqual(handler.state(), { palette: "ink", stepGroupsOpen: "off" }, "启动时注入的也带上");
	assert.throws(() => handler.handle({ op: "step-groups-open", value: "maybe" }), (e) => e.code === "settings/invalid");
	writeFileSync(workStepsFile, "{oops");
	assert.deepEqual(mod.readWorkSteps(workStepsFile), {});
	const other = mod.createHandler({ file, workStepsFile: join(dir, "other", "qiao-work-steps.json") });
	assert.deepEqual(other.handle({ op: "get" }), { palette: "ink" }, "另一个工作区没设过");
	assert.deepEqual(mod.createHandler({ file: null }).handle({ op: "step-groups-open", value: "on" }), {}, "没有路径（开发）：不写");
});

test("快捷输入：quick-key 现读外壳写的 quick-key.json；没有、坏了、不可用都是 available: false，不认识的字段丢掉", () => {
	const dir = tmp();
	const quickKeyFile = join(dir, "quick-key.json");
	const handler = mod.createHandler({ file: null, quickKeyFile });
	assert.deepEqual(handler.handle({ op: "quick-key" }), { available: false });
	writeFileSync(quickKeyFile, JSON.stringify({ available: true, key: "Shift+Cmd+K", default: "RightOption", source: "user", error: "taken", fn: "dictation" }));
	assert.deepEqual(handler.handle({ op: "quick-key" }), { available: true, key: "Shift+Cmd+K", default: "RightOption", source: "user", error: "taken", fn: "dictation" });
	writeFileSync(quickKeyFile, JSON.stringify({ available: true, key: "RightOption", default: "RightOption", source: "?", error: "boom", fn: "?" }));
	assert.deepEqual(handler.handle({ op: "quick-key" }), { available: true, key: "RightOption", default: "RightOption", source: "default" });
	for (const bad of ["{oops", JSON.stringify({ available: false, key: "off", default: "RightOption" }), JSON.stringify({ available: true, key: "<script>", default: "RightOption" })]) {
		writeFileSync(quickKeyFile, bad);
		assert.deepEqual(handler.handle({ op: "quick-key" }), { available: false }, bad);
	}
	assert.deepEqual(mod.createHandler({ file: null }).handle({ op: "quick-key" }), { available: false }, "没有路径（开发）");
	assert.deepEqual(handler.state(), {}, "不放进启动时注入的全局");
});

test("快捷键：存在 shell-prefs.json 旁边，出页面时先放回 localStorage；没存过不写；坏的不收", () => {
	const dir = tmp();
	let inject, route;
	const ctx = { on: (name, fn) => { if (name === "webserver/index-inject") inject = fn; }, effect: (fn) => fn(), connection: { fetch: { register: (r) => { route = r; return () => {}; } } } };
	mod.apply(ctx, { shellPrefsFile: join(dir, "shell-prefs.json") });
	const page = () => { const table = []; inject(table); const store = {}; for (const x of table) if (x.kind === "script") new Function("localStorage", "document", x.text)({ setItem: (k, v) => { store[k] = v; } }, null); return { table, store }; };
	assert.deepEqual(page().store, {});
	const doc = { schemaVersion: 1, profiles: { "web:macos": { "session.new": { code: "KeyJ", modifiers: ["meta"] }, "page.close": null } } };
	const ask = async (value) => (await route.fetch({ json: async () => ({ op: "shortcuts", value }) })).json();
	return (async () => {
		assert.equal((await ask(doc)).ok, true);
		assert.deepEqual(JSON.parse(readFileSync(join(dir, "qiao-shortcuts.json"), "utf8")), doc);
		const got = page();
		assert.deepEqual(JSON.parse(got.store["dsh.keybindings.v1"]), doc);
		assert.deepEqual(got.table[0].value.shortcuts, doc);
		for (const bad of [null, [], { schemaVersion: 3, profiles: {} }, { schemaVersion: 1, profiles: { "</script>": {} } }, { schemaVersion: 1, profiles: { "web:macos": { x: "a".repeat(70000) } } }]) assert.equal((await ask(bad)).ok, false);
		assert.deepEqual(JSON.parse(readFileSync(join(dir, "qiao-shortcuts.json"), "utf8")), doc);
		assert.ok(!mod.shortcutsScript({ schemaVersion: 1, profiles: { "web:macos": { "</script>": null } } }).includes("</script>"));
	})();
});

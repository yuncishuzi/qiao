// node --test scripts/brand/about.test.mjs
// dsh-qiao-brand 关于页：更新日志（外壳 update-notes.json 的 recent，经 /qiao-account/v1/update）与中英文字典对齐。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const CLIENT = join(ROOT, "internal/app/plugins/dsh-qiao-brand/client.js");

function loadClient() {
	let exported;
	const stubRequire = (name) => (name === "react/jsx-runtime" ? { jsx: () => null, jsxs: () => null } : {});
	const win = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
	new Function("window", readFileSync(CLIENT, "utf8"))(win);
	return exported;
}

const { notesToReleases, ABOUT_DICTS } = loadClient().__test;

test("关于页中英文字典键一致", () => {
	assert.deepEqual(Object.keys(ABOUT_DICTS.en).sort(), Object.keys(ABOUT_DICTS.zh).sort());
});

test("认不出的条目和分组跳过，没有 versions 时用 version", () => {
	const releases = notesToReleases([
		{ version: "0.2.0", date: "2026-12-02", groups: [{ type: "新增", items: ["第一条", " ", 3] }, { type: "别的", items: ["第三条"] }, { type: "修复", items: [] }] },
		{ version: "", groups: [{ type: "新增", items: ["x"] }] },
		{ version: "0.1.99", groups: [] },
		null,
		{ version: "0.1.98", versions: ["0.1.98", "0.1.97"], groups: [{ type: "修复", items: ["修了一个"] }] }
	]);
	assert.equal(releases.length, 2);
	assert.equal(releases[0].versions, "0.2.0");
	assert.deepEqual(releases[0].groups.map((g) => [g.label, g.kind, g.items.length]), [["新增", "add", 1], ["别的", null, 1]]);
	assert.equal(releases[1].versions, "0.1.98 / 0.1.97");
	assert.equal(releases[1].date, "");
	assert.equal(releases[1].groups[0].kind, "fix");
});

test("没有数据时为空列表", () => {
	assert.deepEqual(notesToReleases(undefined), []);
	assert.deepEqual(notesToReleases([]), []);
	assert.deepEqual(notesToReleases({}), []);
});

// 真渲染一遍（hooks 照调用顺序跑，元素是 { type, props }）：页头 + 更新 / 版本信息 / 更多三节，都是 qiao-ui 设置行。
function renderAbout(about) {
	let exported;
	const el = (type, props) => ({ type, props: props ?? {} });
	const react = {
		useState: (init) => [typeof init === "function" ? init() : init, () => {}],
		useEffect: () => {},
		useRef: (value) => ({ current: value }),
		useMemo: (fn) => fn(),
		useCallback: (fn) => fn
	};
	const ui = new Proxy({ Icons: new Proxy({}, { get: (_, name) => `Icon.${String(name)}` }) }, { get: (target, name) => target[name] ?? `ui.${String(name)}` });
	const stubRequire = (name) => (name === "react/jsx-runtime" ? { jsx: el, jsxs: el } : name === "react" ? react : name === "dsh-qiao-ui" ? ui : {});
	const win = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
	new Function("window", readFileSync(CLIENT, "utf8"))(win);
	const { AboutSection, CreditsDialog, LicenseDialog, ABOUT_DICTS } = exported.__test;
	const t = (key, vars) => (ABOUT_DICTS.zh[key] ?? `?${key}`).replace(/\{(\w+)\}/g, (_, k) => String(vars?.[k] ?? `{${k}}`));
	globalThis.__QIAO_ABOUT__ = about;
	try {
		const all = [];
		const walk = (n) => {
			if (Array.isArray(n)) return n.forEach(walk);
			if (!n || typeof n !== "object" || !("type" in n)) return;
			all.push(n);
			for (const value of Object.values(n.props)) walk(value);
		};
		walk(AboutSection({ t }));
		const credits = [];
		const walkC = (n) => { if (Array.isArray(n)) return n.forEach(walkC); if (n && typeof n === "object" && "type" in n) { credits.push(n); for (const v of Object.values(n.props)) walkC(v); } };
		walkC(CreditsDialog({ t, licenses: about.licenses ?? [], onClose: () => {} }));
		return { all, credits, license: JSON.stringify(LicenseDialog({ t, onClose: () => {} })), t, win };
	} finally {
		delete globalThis.__QIAO_ABOUT__;
	}
}

test("关于页真的渲染一遍：三节设置行，没有功能卡和「打不开？」，文案键都在字典里", () => {
	const { all, credits, win } = renderAbout({ version: "0.1.83", dshVersion: "0.2.2", platform: "darwin", arch: "arm64", home: "/Users/a/Library/Qiao", licenses: [{ name: "x", version: "1.0.0", license: "MIT" }] });
	const text = JSON.stringify(all.concat(credits));
	assert.ok(!text.includes("\"?"), "没有缺的文案键");
	assert.ok(!/qiao-about-grid|feature\./.test(text));
	const groups = all.filter((n) => n.type === "ui.SettingsGroup");
	assert.deepEqual(groups.filter((g) => g.props.strong).map((g) => g.props.title), ["更新", "更多"]);
	const rows = all.filter((n) => n.type === "ui.SettingsRow");
	assert.deepEqual(rows.map((r) => r.props.title), ["检查更新", "更新日志", "Qiao", "运行时（dsh）", "系统", "数据目录", "官网", "诊断信息", "开源协议", "开源与致谢"]);
	assert.equal(rows[0].props.desc, "当前版本 0.1.83");
	assert.equal(rows[0].props.control.type, "ui.Button");
	assert.equal(typeof rows[1].props.onClick, "function");
	assert.equal(rows[4].props.control.props.children, "macOS · Apple 芯片");
	assert.equal(rows[5].props.control.props.title, "/Users/a/Library/Qiao");
	const menu = rows[6].props.control;
	assert.equal(menu.type, "ui.Dropdown");
	assert.deepEqual(menu.props.items.map((i) => i.label), ["国际站 qiao.bot", "国内站 qiao.iyunci.cn"]);
	assert.equal(rows[7].props.desc, "版本、系统和最近的运行日志，已去掉密钥");
	assert.equal(rows[7].props.control.type, "ui.Button");
	assert.equal(rows[8].props.desc, "AGPL-3.0");
	assert.equal(typeof rows[8].props.onClick, "function");
	assert.ok(!/禁止商用|不能商用/.test(text));
	assert.equal(rows[9].props.desc, "基于开源项目 DeepSeek Harness 构建");
	assert.equal(typeof rows[9].props.onClick, "function");
	const lists = credits.filter((n) => n.type === "ul");
	assert.equal(lists.length, 2);
	assert.ok(JSON.stringify(credits).includes("x 1.0.0 — MIT"));
});

test("关于页没有数据目录、运行时清单时少一行、少一张清单", () => {
	const { all, credits } = renderAbout({});
	const rows = all.filter((n) => n.type === "ui.SettingsRow").map((r) => r.props.title);
	assert.ok(!rows.includes("数据目录"));
	assert.equal(credits.filter((n) => n.type === "ul").length, 1);
});

test("「诊断信息 → 复制」发给外壳的消息和 Go 那边一致", () => {
	const go = readFileSync(join(ROOT, "internal/app/prep.go"), "utf8");
	assert.match(go, /copyDiagnosticsEvent = "qiao:copy-diagnostics"/);
	assert.match(readFileSync(CLIENT, "utf8"), /const COPY_DIAGNOSTICS_MESSAGE = "qiao:copy-diagnostics";/);
});

test("开源协议：写明 AGPL-3.0 和商业授权，带原文链接和署名；中英文条数一样", () => {
	const { license } = renderAbout({});
	assert.match(license, /AGPL-3\.0 开源，另有商业授权/);
	assert.match(license, /gnu\.org\/licenses\/agpl-3\.0\.html/);
	assert.match(license, /Copyright © 2026 iyunci/);
	assert.match(license, /备注「商业授权」/);
	assert.match(license, /data:image\/png;base64,/);
	assert.ok(!/禁止商用|不能商用|PolyForm/.test(readFileSync(CLIENT, "utf8")));
	assert.ok(!license.includes("\"?"), "没有缺的文案键");
	const source = readFileSync(CLIENT, "utf8");
	for (const key of ["licenseCanList", "licenseCannotList"]) {
		const [zh, en] = [...source.matchAll(new RegExp(`${key}: "([^"]*)"`, "g"))].map((m) => m[1].split("|").length);
		assert.equal(zh, en, key);
	}
});

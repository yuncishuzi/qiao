// 移动端外形规矩（用户 12-03 方案 B，替换早先的「按钮一律圆角矩形」）：只有图标、单独放的按钮是圆形，一律用 --qum-r-icon；
// 带字的按钮、表单输入框圆角矩形 --qum-r-btn（12）；搜索框胶囊；聊天输入框固定 22。其余圆形只给头像、状态点 / 角标、单选圈、
// 开关钮、进度环 / 转圈、色块这类。src/mobile/*.css 里每条写死的圆形（50% / 999px / pill / 高的一半）规则都要在下面的白名单里，
// 按钮要圆就用 --qum-r-icon，不进白名单。Mac 上 `node --test scripts/mobile-shapes.test.mjs`。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const dir = new URL("../src/mobile/", import.meta.url);

/** 可以是圆的（不是按钮）：文件 → 选择器。 */
const ROUND_OK = {
	"chat.css": [
		".qum-dots > i", // 「正在…」三个点
		'.qum-step-row > .qum-step-mark:is([data-state="running"], [data-state="stopped"])::before', // 工具步骤在跑的转圈环
		".qum-composer-suggest", // 输入卡上面下一句的猜测：胶囊（用户 12-04）
	],
	"display.css": [
		".qum-avatar", // 头像
		".qum-dot", // 状态点（StatusDot）
		'.qum-dot[data-status="working"]::after', // 在干活的呼吸环
		".qum-tag[data-round]", // 标签（不是按钮），调用方明确要 round 才圆
		".qum-tag-dot",
		".qum-ipv-ring", // 看图的加载环
		".qum-tl-dot::after", // 时间线的点
	],
	"feedback.css": [".qum-spinner", ".qum-pbar", ".qum-result-icon", ".qum-as-icon[data-dot]::after"], // 转圈、细进度条、结果页的大图标底、菜单图标的小红点
	"form.css": [
		".qum-fspin",
		".qum-search-field", // 搜索框胶囊（方案 B）
		".qum-code-dot", // 验证码格里的点
		".qum-switch-thumb",
		".qum-choice-mark", // 勾选 / 单选圈
		".qum-choice-dot",
		".qum-selector-swatch, .qum-selector-image", // 色块、头像格
		".qum-selector-image > img, .qum-selector-image > :not(.qum-selector-tick)",
		".qum-selector-tick",
		".qum-cal-day[data-today] .qum-cal-num::after", // 今天下面的点
		".qum-slider-mark",
		".qum-slider-thumb",
	],
	"list.css": [".qum-list-spin"],
	"cards.css": [".qum-handoff-ring", ".qum-handoff-ring::before"], // 交接卡的进度环
	"nav.css": [
		".qum-navbar-float-avatar",
		".qum-navbar-float-status > i",
		'.qum-tabbar[data-variant="float"]', // 用户定的浮动胶囊标签栏（0.15.2）
		'.qum-tabbar[data-variant="rail"] .qum-tabbar-item', // 竖排标签栏（Pad）：选中底同浮动胶囊的选中滑块
		".qum-step-rail > .qum-step-mark", // 步骤圆点
		".qum-indexbar-pop", // 字母索引的大字气泡（不是按钮）
		".qum-seg", // 分段器胶囊（用户 12-04「直接改吧」）：外框、滑块、项
		".qum-seg-thumb",
		".qum-seg-item",
		".qum-navbar-btn.qu-btn[data-variant]", // 顶栏白底钮：文字钮胶囊（用户 12-04），只有图标的另有规则是圆形
	],
};

/** 一份 CSS 里所有圆形规则的选择器。 */
function roundRules(css) {
	const out = [];
	const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
	for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
		const sel = m[1].trim().replace(/\s+/g, " ");
		const r = /border-radius:\s*([^;]+);/.exec(m[2]);
		if (!r) continue;
		const v = r[1].trim();
		if (/\b50%|999|--qu-r-pill|\/ 2\)/.test(v)) out.push(sel);
	}
	return out;
}

test("移动端 CSS：圆形规则都在白名单里（按钮一律圆角矩形）", async () => {
	const files = (await readdir(dir)).filter((f) => f.endsWith(".css"));
	const bad = [];
	for (const f of files) {
		const css = await readFile(new URL(f, dir), "utf8");
		const ok = ROUND_OK[f] || [];
		for (const sel of roundRules(css)) if (!ok.includes(sel)) bad.push(f + "  " + sel);
	}
	assert.deepEqual(bad, [], "这些规则是圆的；只有图标的按钮用 --qum-r-icon，带字的按钮用 --qum-r-btn，确实不是按钮再加进白名单");
});

test("按钮类规则用的是圆角令牌：只有图标的按钮 --qum-r-icon（顶栏、回到顶部、IconButton、看图关闭、播放、输入框里的钮），带字的 --qum-r-btn", async () => {
	const read = (f) => readFile(new URL(f, dir), "utf8");
	const rule = (css, sel) => new RegExp(sel.replace(/[[\]().*+?^$|\\]/g, "\\$&") + "\\s*\\{([^}]*)\\}").exec(css.replace(/\/\*[\s\S]*?\*\//g, ""))?.[1] ?? "";
	const nav = await read("nav.css");
	const form = await read("form.css");
	const display = await read("display.css");
	const chat = await read("chat.css");
	const base = await read("base.css");
	assert.match(base, /--qum-r-icon: 50%;/);
	assert.match(rule(nav, ".qum-navbar-btn,\n.qum-navbar-back"), /border-radius: var\(--qum-r-icon\)/);
	assert.match(rule(nav, ".qum-navbar-btn[data-text]"), /border-radius: var\(--qum-r-btn\)/);
	assert.match(rule(nav, ".qum-backtop"), /border-radius: var\(--qum-r-icon\)/);
	assert.match(rule(nav, ".qum-navbar-float .qum-navbar-btn:not(.qu-btn)"), /border-radius: var\(--qum-r-icon\)/);
	// 顶栏白底文字钮是胶囊（用户 12-04），只有图标的是圆形
	assert.match(rule(nav, ".qum-navbar-btn.qu-btn[data-variant]"), /border-radius: 9999px/);
	assert.match(rule(nav, ".qum-navbar-btn.qu-btn[data-variant][data-icon-only]"), /border-radius: var\(--qum-r-icon\)/);
	assert.match(rule(form, ".qum-iconbtn-face"), /border-radius: var\(--qum-r-icon\)/);
	assert.match(rule(form, ".qum-input"), /border-radius: var\(--qum-r-btn\)/);
	assert.match(rule(form, ".qum-search-field"), /border-radius: var\(--qu-r-pill\)/);
	assert.match(rule(form, ".qum-cal-num"), /border-radius: var\(--qum-r-btn\)/);
	assert.match(rule(display, ".qum-ipv-close"), /border-radius: var\(--qum-r-icon\)/);
	assert.match(rule(display, ".qum-media-play"), /border-radius: var\(--qum-r-icon\)/);
	assert.match(rule(chat, ".qum-composer-btn,\n.qum-composer-send"), /border-radius: var\(--qum-r-icon\)/);
	assert.match(rule(chat, ".qum-composer-card"), /--qum-composer-r: 22px;/);
	assert.match(rule(nav, ".qum-seg"), /border-radius: var\(--qu-r-pill\)/);
	assert.match(rule(nav, ".qum-seg-thumb"), /border-radius: var\(--qu-r-pill\)/);
	assert.match(nav, /--qum-tabseg-r: 9999px;/);
});

test("TabBar 一排图标（variant=plain）：图标 22，行高 --qum-tab-h-plain（44；用户 12-03「tab 图标有点大」「tab 栏有点高」）", async () => {
	const css = (await readFile(new URL("nav.css", dir), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "");
	const rule = (sel) => new RegExp(sel.replace(/[[\]().*+?^$|\\]/g, "\\$&") + "\\s*\\{([^}]*)\\}").exec(css)?.[1] ?? "";
	assert.match(rule('.qum-tabbar[data-variant="plain"] .qum-tabbar-icon,\n.qum-tabbar[data-variant="plain"] .qum-tabbar-icon > svg'), /width: 22px;\s*height: 22px;/);
	assert.match(rule('.qum-tabbar[data-variant="plain"] .qum-tabbar-item'), /height: var\(--qum-tab-h-plain\)/);
});

/**
 * 把 CSS 拆成规则：[{ sel, decls: [{ prop, value }], at: 外层 @ 规则（"" 是顶层） }]。只认本库这种写法（不处理字符串里的花括号）。
 */
function parseRules(css) {
	const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
	const out = [];
	const walk = (text, at) => {
		let i = 0;
		while (i < text.length) {
			const open = text.indexOf("{", i);
			if (open < 0) break;
			const head = text.slice(i, open).trim();
			let depth = 1;
			let j = open + 1;
			while (j < text.length && depth) {
				if (text[j] === "{") depth++;
				else if (text[j] === "}") depth--;
				j++;
			}
			const body = text.slice(open + 1, j - 1);
			if (head.startsWith("@")) {
				if (!/^@(keyframes|font-face)/.test(head)) walk(body, head.replace(/\s+/g, " "));
			} else {
				const decls = body
					.split(";")
					.map((d) => d.trim())
					.filter(Boolean)
					.map((d) => ({ prop: d.slice(0, d.indexOf(":")).trim(), value: d.slice(d.indexOf(":") + 1).trim() }));
				out.push({ sel: head.replace(/\s+/g, " "), decls, at });
			}
			i = j;
		}
	};
	walk(src, "");
	return out;
}
const NO_MIX = "@supports not (color: color-mix(in srgb, red 50%, blue))";

test("老 WebView（Chrome 90–110 不认 color-mix）：每条带 var() 的 color-mix 声明，在同一个文件的 @supports not (color-mix) 里都有同选择器、同属性的普通颜色", async () => {
	const files = (await readdir(dir)).filter((f) => f.endsWith(".css"));
	const bad = [];
	for (const f of files) {
		const rules = parseRules(await readFile(new URL(f, dir), "utf8"));
		const plain = new Set(rules.filter((r) => r.at === NO_MIX).flatMap((r) => r.decls.filter((d) => !d.value.includes("color-mix")).map((d) => r.sel + " | " + d.prop)));
		for (const r of rules) {
			if (r.at === NO_MIX) continue;
			for (const d of r.decls) if (d.value.includes("color-mix(") && d.value.includes("var(") && !plain.has(r.sel + " | " + d.prop)) bad.push(f + "  " + r.sel + " { " + d.prop + " }");
		}
	}
	assert.deepEqual(bad, [], "这些 color-mix 里有 var()（解析时总合法、会盖掉前面的普通颜色），要在文件末尾的 @supports not (color-mix) 里给同选择器同属性的普通颜色");
});

test("老 WebView：值是 color-mix 的令牌（tokens.css）移动端在用的，base.css 的 @supports not (color-mix) 里都换掉，选择器盖过 tokens.css、也盖到嵌套主题", async () => {
	const files = (await readdir(dir)).filter((f) => f.endsWith(".css"));
	const tokens = await readFile(new URL("../src/tokens.css", import.meta.url), "utf8");
	const mixed = [...new Set([...tokens.matchAll(/(--qu-[\w-]+):\s*color-mix/g)].map((m) => m[1]))];
	const all = (await Promise.all(files.map((f) => readFile(new URL(f, dir), "utf8")))).join("\n");
	const used = mixed.filter((tk) => new RegExp("var\\(" + tk + "[,)]").test(all));
	const rules = parseRules(await readFile(new URL("base.css", dir), "utf8")).filter((r) => r.at === NO_MIX && r.decls.some((d) => d.prop.startsWith("--qu-")));
	assert.equal(rules.length, 1);
	const r = rules[0];
	assert.deepEqual(used.filter((tk) => !r.decls.some((d) => d.prop === tk && !d.value.includes("color-mix"))), [], "这些令牌是 color-mix，移动端在用");
	for (const s of [":root", ".qum-root", ".qum-root [data-qu-mode]", ".qum-root [data-qu-palette]", "[data-qu-mode][data-qu-mode]", "[data-qu-palette][data-qu-palette]"]) assert.ok(r.sel.split(",").map((x) => x.trim()).includes(s), s);
});

test("字号只用 base.css 的那几档：src/mobile/*.css 里没有写死的 px 字号，也不用老名字（--qum-fs / -sm / -xs / -xxs / -lg / -xl）", async () => {
	const files = (await readdir(dir)).filter((f) => f.endsWith(".css"));
	const bad = [];
	for (const f of files) {
		const rules = parseRules(await readFile(new URL(f, dir), "utf8"));
		for (const r of rules)
			for (const d of r.decls) {
				if (f === "base.css" && d.prop.startsWith("--qum-fs")) continue; // 档位定义本身
				if (d.prop === "font-size" && /\d(\.\d+)?px/.test(d.value) && !/calc\(/.test(d.value)) bad.push(f + "  " + r.sel + " { font-size: " + d.value + " }");
				if (/var\(--qum-fs(-sm|-xs|-xxs|-lg|-xl)?\)/.test(d.value) || /var\(--qum-fs(-sm|-xs|-xxs|-lg|-xl)?,/.test(d.value)) bad.push(f + "  " + r.sel + " 用了老字号名：" + d.value);
			}
	}
	assert.deepEqual(bad, []);
	const base = parseRules(await readFile(new URL("base.css", dir), "utf8")).find((r) => r.sel === ".qum-root");
	const tok = Object.fromEntries(base.decls.filter((d) => d.prop.startsWith("--qum-fs-")).map((d) => [d.prop, d.value]));
	assert.deepEqual(
		["--qum-fs-title-lg", "--qum-fs-display", "--qum-fs-title", "--qum-fs-sheet", "--qum-fs-body", "--qum-fs-sub", "--qum-fs-cap", "--qum-fs-badge"].map((k) => tok[k]),
		["26px", "22px", "17px", "16px", "15px", "13px", "12px", "11px"]
	);
});

test("Switch：40 × 24、钮 20、开时移 16；点按区 ::before 补到 44 × 44", async () => {
	const rules = parseRules(await readFile(new URL("form.css", dir), "utf8"));
	const get = (sel) => Object.fromEntries((rules.find((r) => r.sel === sel) || { decls: [] }).decls.map((d) => [d.prop, d.value]));
	const sw = get(".qum-switch");
	assert.deepEqual([sw.width, sw.height], ["40px", "24px"]);
	assert.deepEqual([get(".qum-switch-thumb").width, get(".qum-switch-thumb").height], ["20px", "20px"]);
	assert.match(get('.qum-switch[aria-checked="true"] .qum-switch-thumb').transform, /translateX\(16px\)/);
	assert.equal(get(".qum-switch::before").inset, "-10px -2px");
});

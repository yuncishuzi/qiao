// ui.skin.css 的单测：Mac 上 `node --test scripts/skin.test.mjs`。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

await import("../src/qiao-ui.js");
const css = (await readFile(new URL("../src/tokens.css", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("../src/components.css", import.meta.url), "utf8"));
const skin = globalThis.createSkin(css);
const T = "[data-card] button[aria-busy]";

test("button secondary toolbar 图标钮：带上基础、尺寸、变体和各状态", () => {
	const out = skin.css("button", T, { variant: "secondary", size: "toolbar", iconOnly: true, tone: "primary" });
	assert.match(out, /\[data-card\] button\[aria-busy\]\{appearance: none;/); // .qu-btn 基础
	assert.match(out, /button\[aria-busy\] svg\{/); // 后代 svg
	assert.match(out, /button\[aria-busy\]:focus-visible/); // 和别的类同列的规则只取自己那条
	assert.match(out, /button\[aria-busy\]:disabled,\[data-card\] button\[aria-busy\]\[aria-disabled="true"\]\{/);
	assert.match(out, /height: 26px/);
	assert.match(out, /width: 26px/);
	assert.match(out, /box-shadow: var\(--qu-shadow-raised\)/);
	assert.match(out, /button\[aria-busy\]:active,\[data-card\] button\[aria-busy\]\[aria-expanded="true"\]\{/);
	assert.match(out, /color: var\(--qu-primary\)/);
	// 别的尺寸、变体、内部结构、data-* 状态都不带
	assert.doesNotMatch(out, /height: 22px|qu-spinner|qu-btn|data-loading|data-variant|qu-shadow-primary/);
	// 顺序跟 components.css：尺寸在基础之后，tone 在变体之后
	assert.ok(out.indexOf("height: 26px") > out.indexOf("appearance: none"));
	assert.ok(out.lastIndexOf("color: var(--qu-primary)") > out.indexOf("var(--qu-shadow-raised)"));
});

test("round：胶囊圆角", () => {
	assert.match(skin.css("button", T, { iconOnly: true, round: true }), /border-radius: var\(--qu-r-pill\)/);
	assert.doesNotMatch(skin.css("button", T, { iconOnly: true }), /--qu-r-pill/);
});

test("不带 .qu-btn-group 这类同前缀的类", () => {
	assert.doesNotMatch(skin.css("button", T), /qu-btn-group/);
});

test("composer：base:false 只出 teal 那层", () => {
	const all = skin.css("composer", "[data-card]");
	assert.match(all, /\[data-card\]:focus-within\{/);
	assert.doesNotMatch(all, /accent-teal/);
	const teal = skin.css("composer", "[data-card]:has(.on)", { base: false, tone: "teal" });
	assert.match(teal, /accent-teal/);
	assert.doesNotMatch(teal, /border-radius/);
});

test("其余外观都挑得出规则", () => {
	for (const name of skin.names()) assert.ok(skin.css(name, ".x").length > 0, name);
	assert.match(skin.css("activity-row", ".x", { tone: "subtle" }), /\.x:hover:not\(:disabled\)\{/);
});

test("写错就抛错", () => {
	assert.throws(() => skin.css("buton", T), /没有外观/);
	assert.throws(() => skin.css("button", T, { variant: "secundary" }), /挑不出规则/);
	assert.throws(() => skin.css("button", T, { colour: "x" }), /没有选项/);
	assert.throws(() => skin.css("button", "a, b"), /不能带逗号/);
});

test("settings-row：行、各部分和行间线都取 SettingsRow 的那份", () => {
	const row = skin.css("settings-row", ".r");
	assert.match(row, /\.r\{display: flex;/);
	assert.match(row, /min-height: 56px/);
	assert.match(row, /padding: 14px 16px/);
	assert.doesNotMatch(row, /border-top|data-plain|data-clickable|flex-wrap/); // 行间线、plain、可点、stacked 都不带
	const stacked = skin.css("settings-row", ".r", { stacked: true });
	assert.match(stacked, /\.r\{flex-wrap: wrap;/);
	const divider = skin.css("settings-row", ".a ~ .b", { base: false, divider: true });
	assert.equal(divider.replace(/\s+/g, ""), ".a~.b{border-top:1pxsolidvar(--qu-border);}");
	assert.match(skin.css("settings-row-title", ".t"), /\.t\{font-size: var\(--qu-fs-md\);/);
	assert.match(skin.css("settings-row-desc", ".d"), /color: var\(--qu-muted\)/);
	assert.match(skin.css("settings-row-desc", ".d"), /margin-top: 3px;/);
	const control = skin.css("settings-row-control", ".c", { stacked: true });
	assert.match(control, /\.c\{flex: none;/);
	assert.match(control, /\.c > svg\{/);
	assert.match(control, /\.c\{flex: 1 1 100%;/);
});

test("select-trigger / select-chev：下拉按钮的状态和展开时的箭头", () => {
	const trigger = skin.css("select-trigger", ".s");
	assert.match(trigger, /\.s:focus-visible\{/);
	assert.match(trigger, /\.s:hover\{/);
	assert.match(trigger, /\.s:disabled\{/);
	assert.doesNotMatch(trigger, /qu-select-chev|data-size/);
	assert.match(skin.css("select-trigger", ".s", { base: false, size: "sm" }), /height: var\(--qu-h-sm\)/);
	assert.match(skin.css("select-chev", ".s[aria-expanded=true] svg", { base: false, open: true }), /rotate\(180deg\)/);
});

test("settings-row-icon / input / 控件让出图标那一格", () => {
	const icon = skin.css("settings-row-icon", ".r::before");
	assert.match(icon, /\.r::before\{color: var\(--qu-muted\);/);
	assert.doesNotMatch(icon, /background|border-radius/); // 只有图标本身，没有底
	assert.match(skin.css("settings-row-control", ".c", { base: false, icon: true }), /\.c\{margin-left: 30px;/);
	const input = skin.css("input", ".i", { size: "sm" });
	assert.match(input, /\.i\{position: relative;/);
	assert.match(input, /\.i input,\.i textarea\{|\.i input\{/);
	assert.match(input, /height: var\(--qu-h-sm\)/);
	assert.match(input, /\.i:focus-within\{/);
});

test("套在伪元素上时不出后代规则", () => {
	assert.doesNotMatch(skin.css("settings-row-icon", ".r::before"), /::before svg/);
	assert.match(skin.css("settings-row-icon", ".r .x"), /\.r \.x svg\{/);
});

test("带上 qiao-ui 元素的 border-box（只出选项那层时不带）", () => {
	assert.ok(skin.css("settings-row", ".r").startsWith(".r{box-sizing: border-box;}"));
	assert.ok(skin.css("button", ".b").startsWith(".b{box-sizing: border-box;}"));
	assert.doesNotMatch(skin.css("settings-row", ".a ~ .b", { base: false, divider: true }), /box-sizing/);
});

test("card / tag：外框、可点悬停、选中；标签色调和尺寸", () => {
	const card = skin.css("card", ".c");
	assert.match(card, /\.c\{border: 1px solid var\(--qu-border\);/);
	const sel = skin.css("card", ".c.on", { base: false, interactive: true, selected: true });
	assert.match(sel, /\.c\.on:hover\{border-color: var\(--qu-border-strong\);/);
	assert.match(sel, /color-mix\(in srgb, var\(--qu-primary\) 45%, var\(--qu-border\)\)/);
	assert.match(sel, /color-mix\(in srgb, var\(--qu-primary\) 4%, var\(--qu-surface\)\)/);
	const tag = skin.css("tag", ".t", { size: "sm", tone: "primary" });
	assert.match(tag, /\.t\{display: inline-flex;/);
	assert.match(tag, /height: 18px/);
	assert.match(tag, /var\(--qu-primary-deep\)/);
	assert.doesNotMatch(tag, /qu-tag-close|data-outline/);
});

test("section-title：小节标题那行字", () => {
	const css = skin.css("section-title", ".h");
	assert.match(css, /\.h\{flex: 1;/);
	assert.match(css, /font-weight: var\(--qu-fw-semibold\)/);
	assert.match(css, /color: var\(--qu-fg\)/);
});

test("行图标对着标题行（有说明时），settings-box 卡框", () => {
	const icon = skin.css("settings-row-icon", ".r:has(.d)::before", { base: false, withDesc: true });
	assert.match(icon, /\.r:has\(\.d\)::before\{align-self: flex-start;/);
	assert.match(icon, /margin-top: calc\(\(var\(--qu-row-title-lh\) - 18px\) \/ 2\)/);
	assert.match(skin.css("settings-row-title", ".t"), /line-height: var\(--qu-row-title-lh\)/);
	const box = skin.css("settings-box", ".b");
	assert.match(box, /\.b\{border: 1px solid var\(--qu-border\);/);
	assert.match(box, /border-radius: var\(--qu-r-xl\)/);
	assert.match(box, /overflow: hidden/);
});

test("头像 / 大图块（SettingsRow avatar）不跟小图标一起对标题行：没有 align-self，始终和文字整体居中", () => {
	const avatarRules = css.match(/\.qu-row-avatar[^{]*\{[^}]*\}/g) ?? [];
	assert.ok(avatarRules.length > 0);
	for (const rule of avatarRules) assert.doesNotMatch(rule, /align-self|margin-top/);
	// 顶对齐那条只管 .qu-row-icon
	assert.match(css, /\.qu-row:has\(> \.qu-row-text > \.qu-row-desc\) > \.qu-row-icon \{\s*align-self: flex-start;/);
	assert.doesNotMatch(css, /qu-row-desc\) > \.qu-row-avatar/);
	// 没名字的头像是人像图标
	assert.match(css, /\.qu-avatar > svg \{/);
});

test("list-item：ListItem 的行、可点悬停、选中、折行，图标 / 文字 / 标题 / 说明各取各的", () => {
	const row = skin.css("list-item", ".r", { clickable: true, wrap: true });
	assert.match(row, /\.r\{display: flex;/);
	assert.match(row, /min-height: 32px/);
	assert.match(row, /\.r:hover\{background: var\(--qu-hover\);/);
	assert.match(row, /\.r:focus-visible\{outline: 2px solid var\(--qu-primary\);/);
	assert.match(row, /\.r\{align-items: flex-start;/); // wrap
	assert.doesNotMatch(row, /qu-item/);
	const on = skin.css("list-item", ".r[aria-expanded=\"true\"]", { base: false, selected: true });
	assert.match(on, /\.r\[aria-expanded="true"\]\{background: var\(--qu-selected\);/);
	assert.doesNotMatch(on, /min-height/);
	assert.match(skin.css("list-item-icon", ".r>svg", { wrap: true }), /\.r>svg\{margin-top: 2px;/);
	assert.match(skin.css("list-item-title", ".t"), /\.t\{overflow: hidden;/);
	const desc = skin.css("list-item-desc", ".d", { wrap: true });
	assert.match(desc, /color: var\(--qu-muted\)/);
	assert.match(desc, /white-space: normal/);
	assert.match(skin.css("list", ".l"), /\.l\{display: flex;/);
});

test("tabs / tab：胶囊一排，每项的悬停、选中（选中可套在 aria-pressed 上）", () => {
	const bar = skin.css("tabs", ".b", { variant: "pill" });
	assert.match(bar, /\.b\{border-bottom: 0;/);
	const tab = skin.css("tab", ".t", { variant: "pill" });
	assert.match(tab, /\.t\{appearance: none;/);
	assert.match(tab, /\.t:hover\{/);
	assert.match(tab, /border-radius: var\(--qu-r-lg\)/);
	const on = skin.css("tab", ".t[aria-pressed=\"true\"]", { base: false, variant: "pill", selected: true });
	assert.match(on, /\.t\[aria-pressed="true"\]\{background: var\(--qu-hover\);/);
	assert.match(on, /\.t\[aria-pressed="true"\]::after\{display: none;/);
	// 下划线版：选中那项带下划线
	assert.match(skin.css("tab", ".u[aria-pressed=\"true\"]", { base: false, selected: true }), /\.u\[aria-pressed="true"\]::after\{content: "";/);
});

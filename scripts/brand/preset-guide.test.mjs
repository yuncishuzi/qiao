// dsh-qiao-brand：「设置 → Agent 预设」的说明弹窗（qiao-ui）和只读模式的说明。
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/brand/preset-guide.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE = readFileSync(join(ROOT, "internal/app/plugins/dsh-qiao-brand/client.js"), "utf8");

function loadClient() {
	let exported;
	const stubRequire = (name) => (name === "react/jsx-runtime" ? { jsx: () => null, jsxs: () => null } : {});
	const win = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
	new Function("window", SOURCE)(win);
	return exported;
}
const { guideText, guideRequest, guideExamples, TAG_DICTS } = loadClient().__test;

/** 假的文案运行时：bind(ns)(key) → "ns:key"，只读模式那几条从本插件字典取。 */
const locale = { bind: (ns) => (key) => (ns === "qiaoBrand" ? TAG_DICTS.zh[key] : `${ns}:${key}`) };

test("内置预设的说明用 dsh 的字典，只读模式用本插件的，自定义预设没有（交回 dsh）", () => {
	assert.deepEqual(guideText("cordis", locale), {
		intro: "settings.agentPreset:guideCordisIntro",
		explanation: "settings.agentPreset:guideCordisExplanation",
		usage: "settings.agentPreset:guideCordisUsage"
	});
	assert.equal(guideText("ptc", locale).usage, "settings.agentPreset:guidePtcUsage");
	const readonly = guideText("readonly", locale);
	assert.match(readonly.intro, /聊天模式/);
	assert.match(readonly.explanation, /^### /);
	assert.equal(guideExamples(readonly.usage).length, 2);
	assert.equal(guideText("my-review", locale), null);
});

test("只读模式说明中英两份，键一样；「如何使用」每段有标题、示例（引用）和预期产出", () => {
	assert.deepEqual(Object.keys(TAG_DICTS.zh).sort(), Object.keys(TAG_DICTS.en).sort());
	for (const lang of ["zh", "en"]) {
		for (const example of guideExamples(TAG_DICTS[lang].guideReadonlyUsage)) {
			assert.ok(example.title !== "");
			assert.match(example.body, /^> /);
		}
	}
	assert.deepEqual(guideExamples("### 甲\n\n> 做点事\n\n预期产出：好\n\n### 乙\n\n> 再做"), [
		{ title: "甲", body: "> 做点事\n\n预期产出：好" },
		{ title: "乙", body: "> 再做" }
	]);
});

test("点到卡片里那组按钮的第 1 / 2 个 → 模式说明 / 如何使用；别的按钮不接", () => {
	class El {
		constructor(parent, attrs = {}) { this.parentElement = parent; this.attrs = attrs; this.kids = []; parent?.kids.push(this); }
		closest(sel) {
			for (let e = this; e; e = e.parentElement) if (e.attrs.match?.includes(sel)) return e;
			return null;
		}
		querySelector() { return { textContent: " 聊天模式 " }; }
		querySelectorAll() { return this.kids; }
		get dataset() { return { agentPresetId: this.attrs.id }; }
	}
	globalThis.Element = El;
	try {
		const card = new El(null, { match: ["li[data-agent-preset-id]"], id: "readonly" });
		const foot = new El(card);
		const group = new El(foot);
		const [explain, usage] = [0, 1].map(() => new El(group, { match: ["li[data-agent-preset-id]>div>div>button"] }));
		assert.deepEqual(guideRequest(explain), { id: "readonly", name: "聊天模式", page: "explanation" });
		assert.equal(guideRequest(usage).page, "usage");
		assert.equal(guideRequest(new El(foot, { match: ["button"] })), null);
		assert.equal(guideRequest("text"), null);
	} finally {
		delete globalThis.Element;
	}
});

test("接管点击在 window 捕获阶段；弹窗是 qiao-ui Dialog + 分段 + Markdown，挂在 shell.overlay", () => {
	assert.match(SOURCE, /window\.addEventListener\("click", onClick, true\)/);
	assert.match(SOURCE, /jsx\(ui\.Dialog, \{[\s\S]{0,200}className: "qiao-guide"/);
	assert.match(SOURCE, /jsx\(ui\.Segmented, \{[\s\S]{0,120}role: "tablist"/);
	assert.match(SOURCE, /id: "qiao-brand-preset-guide"/);
	// 只读副本排在创造模式前面，补上的说明按钮不参与「转给原卡」的序号
	assert.match(SOURCE, /builtIn\.insertBefore\(clone, before\)/);
	assert.match(SOURCE, /button\.closest\("\[data-qiao-guide-buttons\]"\) !== null\) return;/);
});

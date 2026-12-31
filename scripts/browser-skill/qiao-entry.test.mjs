// The vendored plugin as qiao.patch.yml loads it (internal/app/plugins/browser-skill/qiao-entry.mjs),
// against a stand-in ctx. Its one dsh import comes from the runtime, so run it like dsh-compat:
//   QIAO_DSH_PACKAGE="$RT/node_modules/@deepseek-ai/dsh/package.json" "$RT/node" --test scripts/browser-skill/qiao-entry.test.mjs
// Without QIAO_DSH_PACKAGE it uses vendor/dsh.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
process.env.QIAO_DSH_PACKAGE ||= join(ROOT, "vendor", "dsh", "node_modules", "@deepseek-ai", "dsh", "package.json");
const MISSING = join(ROOT, "no-such-dir", "bsk");

function fakeCtx() {
	const effects = [];
	const listeners = {};
	const skills = [];
	const logs = [];
	const ctx = {
		logger: { info: (m) => logs.push(m), warn: (m) => logs.push(m), debug() {} },
		effect: (fn) => {
			const dispose = fn();
			if (typeof dispose === "function") effects.push(dispose);
		},
		on: (name, fn) => {
			(listeners[name] ??= []).push(fn);
			return () => {};
		},
		get: (name) =>
			name === "skills"
				? { register: (skill) => (skills.push(skill), () => skills.splice(skills.indexOf(skill), 1)) }
				: undefined,
	};
	return { ctx, effects, listeners, skills, logs, dispose: () => effects.reverse().forEach((d) => d()) };
}

test("the dsh runtime is there", () => {
	assert.ok(existsSync(process.env.QIAO_DSH_PACKAGE), process.env.QIAO_DSH_PACKAGE);
});

test("browser-skill loads as Qiao's entry: Qiao's skill text, no daemon of its own while bsk is missing", async () => {
	const entry = await import(join(ROOT, "internal", "app", "plugins", "browser-skill", "qiao-entry.mjs"));
	assert.equal(entry.name, "@wxg-prc-cpg/browser-skill-dsh-plugin");
	assert.equal(typeof entry.Config, "function");

	const before = process.env.BSK_AUTO_START;
	const f = fakeCtx();
	entry.apply(f.ctx, entry.Config({ bskPath: MISSING }));
	assert.equal(process.env.BSK_AUTO_START, "0");

	assert.equal(f.skills.length, 1);
	const [skill] = f.skills;
	assert.equal(skill.name, "browser-skill");
	assert.match(skill.description, /^Backup browser: the user's own Chrome or Edge/);
	assert.match(skill.content, /^## Browser component not ready/);
	assert.match(skill.content, /## In Qiao/);
	assert.match(skill.content, /# browser-skill/);
	assert.doesNotMatch(skill.content, /install-bsk|AGENT_INSTALL/);

	// Only shell commands that open a session wait on ensureBrowser; everything else passes straight through.
	const [middleware] = f.listeners["tools/execute"];
	let ran = 0;
	const next = async () => ++ran;
	await middleware({ name: "bash", arguments: { command: "bsk sync" } }, next);
	await middleware({ name: "browser_tab_open", arguments: { command: "bsk open x" } }, next);
	assert.equal(ran, 2);

	f.dispose();
	assert.equal(process.env.BSK_AUTO_START, before);
});

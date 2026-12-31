// node --test scripts/browser-skill/qiao-browser.test.mjs
// (with the dsh runtime's node: "$RT/node" --test ...)
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { browserStatus, ensureBrowser, extensionVersion, hasExtension, MIN_EXTENSION, opensBrowser, outdatedExtension, waitForBsk } from "./qiao-browser.mjs";

const chrome = { name: "Chrome", installed: true, userData: "chrome", store: "https://chrome.store" };
const edge = { name: "Edge", installed: true, userData: "edge", store: "https://edge.store" };

let clock = 0;

/** Deps for ensureBrowser with every side effect recorded. */
function fake({ connected = [[]], candidates = [chrome, edge], extensionIn = [], versions = {}, reachable = [], sidebar = false } = {}) {
	const calls = { connected: [], launch: [], open: [] };
	let round = 0;
	clock += 60 * 60 * 1000;
	return {
		calls,
		deps: {
			present: () => true,
			connected: async (_bsk, waitMs) => {
				calls.connected.push(waitMs);
				return connected[Math.min(round++, connected.length - 1)];
			},
			candidates: () => candidates,
			hasExtension: (dir) => extensionIn.includes(dir),
			extensionVersion: (dir) => versions[dir],
			launch: async (b) => calls.launch.push(b.name),
			open: async (b, url) => calls.open.push(`${b.name} ${url}`),
			reachable: async (url) => reachable.includes(url),
			now: () => clock,
			sidebar: () => sidebar,
		},
	};
}

test("a connected extension needs nothing", async () => {
	const { deps, calls } = fake({ connected: [[{ instance_id: "a" }]] });
	await ensureBrowser("bsk", deps);
	assert.deepEqual(calls.launch, []);
	assert.deepEqual(calls.open, []);
});

test("a browser with the extension is started in the background", async () => {
	const { deps, calls } = fake({ connected: [[], [{ instance_id: "a" }]], extensionIn: ["edge"] });
	await ensureBrowser("bsk", deps);
	assert.deepEqual(calls.launch, ["Edge"]);
	assert.equal(calls.connected.length, 2);
});

test("an extension that stays offline asks for the local connection", async () => {
	const { deps } = fake({ extensionIn: ["chrome"] });
	await assert.rejects(ensureBrowser("bsk", deps), /Chrome 里装了 BrowserSkill 扩展，但它没有连上/);
});

test("unreadable profiles are started before falling back to the store", async () => {
	const connectsAfterLaunch = fake({ connected: [[], [{ instance_id: "a" }]], extensionIn: [] });
	connectsAfterLaunch.deps.hasExtension = () => undefined;
	await ensureBrowser("bsk", connectsAfterLaunch.deps);
	assert.deepEqual(connectsAfterLaunch.calls.launch, ["Chrome", "Edge"]);
	assert.deepEqual(connectsAfterLaunch.calls.open, []);

	const offline = fake({ reachable: [chrome.store] });
	offline.deps.hasExtension = (dir) => (dir === "chrome" ? undefined : false);
	await assert.rejects(ensureBrowser("bsk", offline.deps), /还没装的话点「添加至 Chrome」/);
	assert.deepEqual(offline.calls.launch, ["Chrome"]);
	assert.deepEqual(offline.calls.open, ["Chrome https://chrome.store"]);
});

test("no extension opens the Chrome store when it is reachable", async () => {
	const { deps, calls } = fake({ reachable: [chrome.store, edge.store] });
	await assert.rejects(ensureBrowser("bsk", deps), /已在 Chrome 里打开/);
	assert.deepEqual(calls.open, ["Chrome https://chrome.store"]);
});

test("an unreachable Chrome store falls back to Edge", async () => {
	const { deps, calls } = fake({ reachable: [edge.store] });
	await assert.rejects(ensureBrowser("bsk", deps), /已在 Edge 里打开.*「获取」/);
	assert.deepEqual(calls.open, ["Edge https://edge.store"]);
});

test("the store page opens once per window", async () => {
	const first = fake({ reachable: [edge.store] });
	await assert.rejects(ensureBrowser("bsk", first.deps));
	const again = { ...first.deps, now: () => clock + 1000 };
	await assert.rejects(ensureBrowser("bsk", again));
	assert.equal(first.calls.open.length, 1);
});

test("no reachable store and no Edge suggests installing Edge", async () => {
	const { deps } = fake({ candidates: [chrome, { ...edge, installed: false }] });
	await assert.rejects(ensureBrowser("bsk", deps), /请告诉用户安装 Edge/);
});

test("no Chrome or Edge at all", async () => {
	const { deps } = fake({ candidates: [{ ...chrome, installed: false }] });
	await assert.rejects(ensureBrowser("bsk", deps), /没有 Chrome 或 Edge/);
});

test("an extension too old to connect: its browser is not started, its store page opens, and the agent hears how to update", async () => {
	const { deps, calls } = fake({ extensionIn: ["chrome"], versions: { chrome: "0.5.0" }, candidates: [chrome] });
	await assert.rejects(ensureBrowser("bsk", deps), /Chrome（0\.5\.0） 里的 BrowserSkill 扩展版本太旧.*chrome:\/\/extensions.*「开发者模式」，点「更新」；还是旧版的话，在已经打开的商店页面里/);
	assert.deepEqual(calls.launch, []);
	assert.deepEqual(calls.open, ["Chrome https://chrome.store"]);
	// The agent again soon after: the store page is not opened again, and the words do not say it was.
	const again = { ...deps };
	await assert.rejects(ensureBrowser("bsk", again), /到扩展商店里先移除/);
	assert.deepEqual(calls.open, ["Chrome https://chrome.store"]);
	// The user's click on the Extensions page always opens it.
	await assert.rejects(ensureBrowser("bsk", again, { force: true }), /已经打开的商店页面/);
	assert.deepEqual(calls.open, ["Chrome https://chrome.store", "Chrome https://chrome.store"]);
	// Edge names its own page.
	const e = fake({ extensionIn: ["edge"], versions: { edge: "0.4.1" }, candidates: [edge] });
	await assert.rejects(ensureBrowser("bsk", e.deps), /edge:\/\/extensions/);
});

test("an old extension in one browser and a current one in the other: the current one is started, nothing is opened", async () => {
	const { deps, calls } = fake({ connected: [[], [{ instance_id: "e" }]], extensionIn: ["chrome", "edge"], versions: { chrome: "0.4.1", edge: "0.6.0" } });
	await ensureBrowser("bsk", deps);
	assert.deepEqual(calls.launch, ["Edge"]);
	assert.deepEqual(calls.open, []);
});

test("a current or unknown version is not outdated", () => {
	assert.equal(MIN_EXTENSION, "0.6.0");
	assert.equal(outdatedExtension("0.5.9"), true);
	assert.equal(outdatedExtension("0.4.1"), true);
	assert.equal(outdatedExtension("0.6.0"), false);
	assert.equal(outdatedExtension("0.7.0"), false);
	assert.equal(outdatedExtension("1.0.0"), false);
	assert.equal(outdatedExtension(undefined), false);
	assert.equal(outdatedExtension("weird"), false);
	assert.equal(outdatedExtension("0.5.0.1"), true);
	assert.equal(outdatedExtension("0.6.0.1"), false);
});

test("extensionVersion reads the newest version folder across profiles and both store ids", () => {
	const root = mkdtempSync(join(tmpdir(), "qiao-browser-"));
	assert.equal(extensionVersion(root), undefined);
	assert.equal(extensionVersion(join(root, "missing")), undefined);
	mkdirSync(join(root, "Default", "Extensions", "hhcmgoofomhgciiibhipgmgkgnoenaoi", "0.5.0_0"), { recursive: true });
	assert.equal(extensionVersion(root), "0.5.0");
	mkdirSync(join(root, "Default", "Extensions", "hhcmgoofomhgciiibhipgmgkgnoenaoi", "0.10.0_1"), { recursive: true });
	mkdirSync(join(root, "Default", "Extensions", "hhcmgoofomhgciiibhipgmgkgnoenaoi", "Temp"), { recursive: true });
	assert.equal(extensionVersion(root), "0.10.0");
	mkdirSync(join(root, "System Profile", "Extensions", "emacgiaaaiojkkpkddmmdfhmokgmnikg", "9.0.0_0"), { recursive: true });
	assert.equal(extensionVersion(root), "0.10.0");
	mkdirSync(join(root, "Profile 3", "Extensions", "emacgiaaaiojkkpkddmmdfhmokgmnikg", "1.2.0_0"), { recursive: true });
	assert.equal(extensionVersion(root), "1.2.0");
	mkdirSync(join(root, "Profile 3", "Extensions", "emacgiaaaiojkkpkddmmdfhmokgmnikg", "1.2.0.4_0"), { recursive: true });
	assert.equal(extensionVersion(root), "1.2.0.4");
});

test("browserStatus says which version is installed and whether it is too old", async () => {
	const { deps } = fake({ candidates: [chrome, edge], extensionIn: ["chrome", "edge"], versions: { chrome: "0.5.0", edge: "0.7.0" } });
	assert.deepEqual((await browserStatus("bsk", deps)).browsers, [
		{ name: "Chrome", installed: true, extension: true, version: "0.5.0", outdated: true },
		{ name: "Edge", installed: true, extension: true, version: "0.7.0", outdated: false },
	]);
});

test("hasExtension looks in Default and numbered profiles for either store id", () => {
	const root = mkdtempSync(join(tmpdir(), "qiao-browser-"));
	assert.equal(hasExtension(root), false);
	assert.equal(hasExtension(join(root, "missing")), false);
	assert.equal(hasExtension(join(root, "missing", "deeper")), false);
	mkdirSync(join(root, "System Profile", "Extensions", "hhcmgoofomhgciiibhipgmgkgnoenaoi"), { recursive: true });
	assert.equal(hasExtension(root), false);
	mkdirSync(join(root, "Profile 2", "Extensions", "emacgiaaaiojkkpkddmmdfhmokgmnikg"), { recursive: true });
	assert.equal(hasExtension(root), true);
});

test("opensBrowser picks out the shell commands that start a browser session", () => {
	for (const command of [
		"bsk open https://example.com",
		'bsk open "https://a.com/?q=1" --compact',
		"cd /tmp && bsk open https://a.com",
		'"/Users/me/Library/Application Support/Qiao/bsk/bsk" open https://a.com',
		'& "C:\\Users\\me\\AppData\\Local\\Qiao\\bsk\\bsk.exe" open https://a.com',
		"bsk.exe open https://a.com",
		"bsk session start --scope a",
	]) assert.equal(opensBrowser(command), true, command);
	for (const command of [
		"bsk sync",
		"bsk click @e3",
		"bsk browsers --json",
		"echo open",
		"mybsk open x",
		"git open",
		undefined,
	]) assert.equal(opensBrowser(command), false, String(command));
});

test("an agent call waits for the CLI to finish downloading", async () => {
	let checks = 0;
	await waitForBsk("/c/bsk/bsk", () => ++checks >= 3, 1000, 1);
	assert.equal(checks, 3);
});

test("a CLI still downloading refuses once the wait runs out", async () => {
	await assert.rejects(waitForBsk("/nonexistent/bsk", undefined, 20, 5), /还没下载好/);
	const { deps, calls } = fake({ connected: [[{ instance_id: "a" }]] });
	deps.present = () => false;
	await assert.rejects(ensureBrowser("/nonexistent/bsk", deps), /还没下载好/);
	assert.deepEqual(await browserStatus("/nonexistent/bsk", deps), { downloading: true, browsers: [], connected: 0 });
	assert.deepEqual(calls.connected, []);
});

test("browserStatus reports browsers and connections without side effects", async () => {
	const { deps, calls } = fake({ connected: [[{ instance_id: "a" }]], candidates: [chrome, { ...edge, installed: false }], extensionIn: ["chrome"] });
	assert.deepEqual(await browserStatus("bsk", deps), {
		browsers: [
			{ name: "Chrome", installed: true, extension: true },
			{ name: "Edge", installed: false, extension: false },
		],
		connected: 1,
	});
	assert.deepEqual(calls.launch, []);
	assert.deepEqual(calls.open, []);
});

test("with Qiao's sidebar browser, no extension means the sidebar browser, no store page", async () => {
	const { deps, calls } = fake({ reachable: [chrome.store, edge.store], sidebar: true });
	await assert.rejects(ensureBrowser("bsk", deps), /改用 Qiao 的侧栏浏览器做（browser_tab_\* 工具/);
	assert.deepEqual(calls.open, [], "the store page stays closed");
	const none = fake({ candidates: [{ ...chrome, installed: false }], sidebar: true });
	await assert.rejects(ensureBrowser("bsk", none.deps), /改用 Qiao 的侧栏浏览器/);
});

test("with the sidebar browser, an offline extension also points to it", async () => {
	const { deps } = fake({ extensionIn: ["chrome"], sidebar: true });
	await assert.rejects(ensureBrowser("bsk", deps), /没有连上.*也可以直接改用 Qiao 的侧栏浏览器/s);
});

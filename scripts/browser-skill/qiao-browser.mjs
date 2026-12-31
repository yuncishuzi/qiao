// Qiao's gate in front of every browser start (qiao-entry.mjs runs
// ensureBrowser before a shell command that opens a browser session, see
// opensBrowser). The agent should not have to know whether the user's browser
// is open or the BrowserSkill extension is installed, so before `bsk open` and
// `bsk session start`:
//
// 1. A connected extension: go ahead.
// 2. Chrome or Edge has the extension, or its profiles cannot be read: start
//    that browser in the background (no window) and wait for the extension to
//    connect. A known install still offline means its local connection is
//    off, which only the user can turn on.
// 3. No extension: where Qiao has its own sidebar browser (the browser_tab_*
//    tools, macOS), tell the agent to use that instead; the user asked for
//    the built-in browser to be the default when the extension is missing.
//    Elsewhere open its store page in Chrome, or in Edge when Chrome is
//    missing or the Chrome Web Store is unreachable (Edge Add-ons usually is
//    reachable in mainland China), and tell the agent to have the user
//    install it.
//
// Every refusal is an Error whose message the agent relays to the user.
//
// The shell downloads the bsk CLI in the background (bsk.go
// fetchBSKInBackground) and hands its path in before the file is there, so
// every bsk call first checks that it exists. An agent call waits for a
// download in progress; the Extensions page does not.
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const CHROME_STORE_ID = "hhcmgoofomhgciiibhipgmgkgnoenaoi";
const EDGE_STORE_ID = "emacgiaaaiojkkpkddmmdfhmokgmnikg";
const EXTENSION_IDS = [CHROME_STORE_ID, EDGE_STORE_ID];

const CONNECTED_WAIT_MS = 2000;
const LAUNCH_WAIT_MS = 20000;
const STORE_PROBE_MS = 4000;
// The store page opens once per this window, so retries do not pile up tabs.
const STORE_REOPEN_MS = 10 * 60 * 1000;

// The oldest BrowserSkill extension the pinned bsk talks to: 0.6 moved to
// protocol 2.x (an Edge 0.6.0 connected to bsk 0.7.0 on 2026-12-15; Chrome
// 0.4.1 / 0.5.0 never reach the daemon at all). An older one sits in the
// browser until the store's auto-update gets to it, which can take hours.
export const MIN_EXTENSION = "0.6.0";

/**
 * Chrome and Edge as installed on this machine, in the order Qiao prefers
 * them. `userData` holds the profiles; `open` launches the browser (macOS:
 * the app name for `open -a`, Windows: the executable).
 */
export function browserCandidates(platform = process.platform, env = process.env, home = homedir()) {
	if (platform === "darwin") {
		const apps = (name) => [join("/Applications", `${name}.app`), join(home, "Applications", `${name}.app`)];
		return [
			{
				name: "Chrome",
				app: "Google Chrome",
				installed: apps("Google Chrome").some(existsSync),
				userData: join(home, "Library", "Application Support", "Google", "Chrome"),
				store: `https://chromewebstore.google.com/detail/${CHROME_STORE_ID}`,
			},
			{
				name: "Edge",
				app: "Microsoft Edge",
				installed: apps("Microsoft Edge").some(existsSync),
				userData: join(home, "Library", "Application Support", "Microsoft Edge"),
				store: `https://microsoftedge.microsoft.com/addons/detail/browserskill/${EDGE_STORE_ID}`,
			},
		];
	}
	if (platform === "win32") {
		const local = env.LOCALAPPDATA ?? join(home, "AppData", "Local");
		const roots = [env.ProgramFiles, env["ProgramFiles(x86)"], local].filter(Boolean);
		const find = (...rel) => roots.map((root) => join(root, ...rel)).find(existsSync);
		const chrome = find("Google", "Chrome", "Application", "chrome.exe");
		const edge = find("Microsoft", "Edge", "Application", "msedge.exe");
		return [
			{
				name: "Chrome",
				exe: chrome,
				installed: chrome !== undefined,
				userData: join(local, "Google", "Chrome", "User Data"),
				store: `https://chromewebstore.google.com/detail/${CHROME_STORE_ID}`,
			},
			{
				name: "Edge",
				exe: edge,
				installed: edge !== undefined,
				userData: join(local, "Microsoft", "Edge", "User Data"),
				store: `https://microsoftedge.microsoft.com/addons/detail/browserskill/${EDGE_STORE_ID}`,
			},
		];
	}
	return [];
}

/**
 * Whether any profile under userData has BrowserSkill from either store, or
 * undefined when the profiles cannot be read: macOS privacy protection can
 * refuse another app's data folder (EPERM), and that says nothing about the
 * extension.
 */
export function hasExtension(userData) {
	let profiles;
	try {
		profiles = readdirSync(userData, { withFileTypes: true });
	} catch (error) {
		return error?.code === "ENOENT" || error?.code === "ENOTDIR" ? false : undefined;
	}
	return profiles.some(
		(entry) =>
			entry.isDirectory() &&
			(entry.name === "Default" || entry.name.startsWith("Profile ")) &&
			EXTENSION_IDS.some((id) => existsSync(join(userData, entry.name, "Extensions", id))),
	);
}

// An extension version: two to four dotted numbers ("0.5.0", "0.5.0.1").
const VERSION = /^\d+(\.\d+){1,3}$/;

/** "0.5.0" < "0.6.0" < "0.6.0.1"; a version that is not dotted numbers sorts as unknown (0). */
function compareVersions(a, b) {
	if (!VERSION.test(a) || !VERSION.test(b)) return 0;
	const pa = a.split(".").map(Number);
	const pb = b.split(".").map(Number);
	for (let i = 0; i < 4; i++) {
		const x = pa[i] ?? 0;
		const y = pb[i] ?? 0;
		if (x !== y) return x < y ? -1 : 1;
	}
	return 0;
}

/**
 * The newest BrowserSkill version in any profile under userData ("0.5.0"),
 * read from the extension's folder names (Extensions/<id>/<version>_<n>), or
 * undefined when there is none or the profiles cannot be read.
 */
export function extensionVersion(userData) {
	let profiles;
	try {
		profiles = readdirSync(userData, { withFileTypes: true });
	} catch {
		return undefined;
	}
	let newest;
	for (const entry of profiles) {
		if (!entry.isDirectory() || !(entry.name === "Default" || entry.name.startsWith("Profile "))) continue;
		for (const id of EXTENSION_IDS) {
			let versions;
			try {
				versions = readdirSync(join(userData, entry.name, "Extensions", id));
			} catch {
				continue;
			}
			for (const folder of versions) {
				const version = folder.replace(/_\d+$/, "");
				if (!VERSION.test(version)) continue;
				if (newest === undefined || compareVersions(version, newest) > 0) newest = version;
			}
		}
	}
	return newest;
}

/** Whether an installed extension is too old for the pinned bsk (undefined: not known, so not old). */
export function outdatedExtension(version) {
	return version !== undefined && compareVersions(version, MIN_EXTENSION) < 0;
}

function run(command, args, options = {}) {
	return new Promise((resolve) => {
		let stdout = "";
		let child;
		try {
			child = spawn(command, args, { windowsHide: true, ...options });
		} catch {
			resolve({ code: -1, stdout });
			return;
		}
		child.stdout?.on("data", (chunk) => (stdout += chunk));
		child.on("error", () => resolve({ code: -1, stdout }));
		child.on("close", (code) => resolve({ code, stdout }));
	});
}

// Start a program and return once it is running, without waiting for it: a
// chrome.exe that finds no running Chrome becomes the browser and never exits.
function detach(command, args) {
	return new Promise((resolve) => {
		let child;
		try {
			child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: false });
		} catch {
			resolve();
			return;
		}
		child.on("error", () => resolve());
		child.on("spawn", () => {
			child.unref();
			resolve();
		});
	});
}

/** Connected extensions, waiting up to waitMs for the first one (`bsk browsers`). */
async function connectedBrowsers(bskPath, waitMs) {
	const { code, stdout } = await run(bskPath, ["browsers", "--json"], {
		env: { ...process.env, BSK_BROWSER_WAIT_MS: String(waitMs) },
	});
	if (code !== 0) return [];
	try {
		const list = JSON.parse(stdout);
		return Array.isArray(list) ? list.filter((b) => !b.unresponsive) : [];
	} catch {
		return [];
	}
}

/** Start the browser without a window, or leave a running one as it is. */
function launchInBackground(browser) {
	if (process.platform === "darwin") {
		return run("open", ["-g", "-a", browser.app, "--args", "--no-startup-window"]);
	}
	return detach(browser.exe, ["--no-startup-window"]);
}

/** Open url in the browser in front of the user. */
function openInFront(browser, url) {
	if (process.platform === "darwin") return run("open", ["-a", browser.app, url]);
	return detach(browser.exe, [url]);
}

async function reachable(url) {
	try {
		const res = await fetch(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(STORE_PROBE_MS) });
		return res.status < 500;
	} catch {
		return false;
	}
}

const DOWNLOADING =
	"浏览器组件还没下载好：Qiao 正在后台下载，网络不好时会过一会儿重试，下载好就能用，不用重启。请告诉用户过几分钟再试；一直不行就重启 Qiao。";

// How long an agent call waits for a CLI the shell is still downloading
// before giving up with DOWNLOADING. The shell installs the CLI by renaming
// a finished folder into place, so once the file is there it is complete.
const DOWNLOAD_WAIT_MS = 90 * 1000;
const DOWNLOAD_POLL_MS = 1000;

/** Whether the CLI is there; a bare name is left to PATH. */
function bskPresent(bskPath) {
	return !isAbsolute(bskPath) || existsSync(bskPath);
}

/** Wait up to waitMs for the CLI to appear, then throw DOWNLOADING. */
export async function waitForBsk(bskPath, present = bskPresent, waitMs = DOWNLOAD_WAIT_MS, pollMs = DOWNLOAD_POLL_MS) {
	const deadline = Date.now() + waitMs;
	while (!present(bskPath)) {
		if (Date.now() >= deadline) throw new Error(DOWNLOADING);
		await new Promise((resolve) => setTimeout(resolve, pollMs));
	}
}

let storeOpenedAt = 0;

/** Whether Qiao's sidebar browser is there (the shell sets these on macOS). */
function sidebarBrowser(env = process.env) {
	return Boolean(env.QIAO_BROWSER_API && env.QIAO_BROWSER_TOKEN);
}

const USE_SIDEBAR =
	"用户的 Chrome / Edge 里没有装 BrowserSkill 扩展：这件事改用 Qiao 的侧栏浏览器做（browser_tab_* 工具，用法见 sidebar-browser skill），不用请用户装扩展。" +
	"网站要登录的，请用户在侧栏浏览器里点「接管」登录一次，profile 会记住。" +
	"只有用户点名要用自己的 Chrome、或者非得用 Chrome 里已开的标签时，才告诉用户可以装 BrowserSkill 扩展（不要自己打开安装页）。";

async function ensureBrowserOnce(bskPath, deps, force = false) {
	if (!deps.present(bskPath)) throw new Error(DOWNLOADING);
	if ((await deps.connected(bskPath, CONNECTED_WAIT_MS)).length > 0) return;

	const installed = deps.candidates().filter((b) => b.installed);
	if (installed.length === 0 && deps.sidebar()) throw new Error(USE_SIDEBAR);
	if (installed.length === 0) {
		throw new Error(
			"这台电脑没有 Chrome 或 Edge，浏览器功能用不了。请告诉用户先安装其中一个（国内网络建议 Edge：https://www.microsoft.com/edge），装好后再试。",
		);
	}

	// A browser whose profiles cannot be read may have the extension too, so
	// it is started as well; only a known install rules out the store page.
	const checked = installed.map((b) => ({ browser: b, extension: deps.hasExtension(b.userData) }));
	const withExtension = checked.filter((c) => c.extension === true).map((c) => c.browser);
	const unknown = checked.filter((c) => c.extension === undefined).map((c) => c.browser);
	// An extension older than MIN_EXTENSION never connects: starting its browser only waits out LAUNCH_WAIT_MS.
	const versions = new Map(withExtension.map((b) => [b, deps.extensionVersion(b.userData)]));
	const outdated = withExtension.filter((b) => outdatedExtension(versions.get(b)));
	const current = withExtension.filter((b) => !outdated.includes(b));
	const maybe = [...current, ...unknown];
	if (maybe.length > 0) {
		await Promise.all(maybe.map((b) => deps.launch(b)));
		if ((await deps.connected(bskPath, LAUNCH_WAIT_MS)).length > 0) return;
	}
	if (current.length === 0 && outdated.length > 0) {
		// The store page is the fallback (remove, then add again); the agent's own calls open it at most
		// once in STORE_REOPEN_MS, the user's 「更新扩展」 click (force) every time.
		const target = outdated[0];
		const now = deps.now();
		let opened = false;
		if (force || now - storeOpenedAt > STORE_REOPEN_MS) {
			storeOpenedAt = now;
			await deps.open(target, target.store);
			opened = true;
		}
		const which = outdated.map((b) => `${b.name}（${versions.get(b)}）`).join("、");
		const page = target.name === "Edge" ? "edge://extensions" : "chrome://extensions";
		throw new Error(
			`${which} 里的 BrowserSkill 扩展版本太旧，连不上现在的 Qiao（要 ${MIN_EXTENSION} 以上）。请告诉用户更新它：在 ${target.name} 地址栏输入 ${page}，打开「开发者模式」，点「更新」；` +
				(opened ? `还是旧版的话，在已经打开的商店页面里先移除扩展再重新添加。` : `还是旧版的话，到扩展商店里先移除扩展再重新添加。`) +
				`更新好后点工具栏的 BrowserSkill 图标打开本地连接，看到 Connected 后再让你重试。`,
		);
	}
	if (withExtension.length > 0) {
		const names = withExtension.map((b) => b.name).join(" 或 ");
		const alt = deps.sidebar()
			? "侧栏浏览器是默认的：除非用户点名要用自己的 Chrome，也可以直接改用 Qiao 的侧栏浏览器（browser_tab_* 工具），要登录就请用户在侧栏里登一次。"
			: "";
		throw new Error(
			`${names} 里装了 BrowserSkill 扩展，但它没有连上。请告诉用户：在 ${names} 工具栏点开 BrowserSkill 扩展（拼图图标里能找到），打开本地连接，看到 Connected 后再让你重试。${alt}`,
		);
	}
	if (deps.sidebar()) throw new Error(USE_SIDEBAR);

	let target;
	for (const browser of installed) {
		if (await deps.reachable(browser.store)) {
			target = browser;
			break;
		}
	}
	if (target === undefined) {
		const edge = installed.some((b) => b.name === "Edge");
		throw new Error(
			edge
				? "浏览器功能需要 BrowserSkill 扩展，但 Chrome 应用商店和 Edge 扩展商店现在都打不开。请告诉用户检查网络后再试。"
				: "浏览器功能需要 BrowserSkill 扩展，但 Chrome 应用商店打不开。请告诉用户安装 Edge（https://www.microsoft.com/edge，国内可以直接访问它的扩展商店），或检查网络后再试。",
		);
	}
	const now = deps.now();
	if (now - storeOpenedAt > STORE_REOPEN_MS) {
		storeOpenedAt = now;
		await deps.open(target, target.store);
	}
	const add = target.name === "Edge" ? "获取" : "添加至 Chrome";
	throw new Error(
		unknown.length > 0
			? `浏览器功能需要 BrowserSkill 扩展，已在 ${target.name} 里打开它的安装页面。请告诉用户：还没装的话点「${add}」安装；装好后（或本来就装了）点工具栏的 BrowserSkill 图标打开本地连接，看到 Connected 后再让你重试。`
			: `浏览器功能需要 BrowserSkill 扩展，已在 ${target.name} 里打开它的安装页面。请告诉用户：点「${add}」安装，装好后点工具栏的 BrowserSkill 图标打开本地连接，看到 Connected 后再让你重试。`,
	);
}

const defaultDeps = {
	present: bskPresent,
	connected: connectedBrowsers,
	candidates: () => browserCandidates(),
	hasExtension,
	extensionVersion,
	launch: launchInBackground,
	open: openInFront,
	reachable,
	now: () => Date.now(),
	sidebar: () => sidebarBrowser(),
};

let pending;

// How long the Extensions page's status check waits for a connected extension.
const STATUS_WAIT_MS = 1500;

/**
 * What the Extensions page shows (dsh-qiao-extensions): each browser, whether
 * it has the extension (undefined when its profiles cannot be read), and the
 * connected extensions; with the extension, its `version` and whether it is
 * `outdated` (older than MIN_EXTENSION); `downloading` while the CLI is not
 * there yet. Starts and opens nothing.
 */
export async function browserStatus(bskPath, deps = defaultDeps) {
	if (!deps.present(bskPath)) return { downloading: true, browsers: [], connected: 0 };
	const connected = await deps.connected(bskPath, STATUS_WAIT_MS);
	const browsers = deps.candidates().map((b) => {
		const extension = b.installed ? deps.hasExtension(b.userData) : false;
		const version = extension === true ? deps.extensionVersion(b.userData) : undefined;
		return {
			name: b.name,
			installed: b.installed,
			extension,
			...(version !== undefined ? { version, outdated: outdatedExtension(version) } : {}),
		};
	});
	return { browsers, connected: connected.length };
}

/**
 * Make sure a browser with BrowserSkill is connected, or throw what the user must do.
 * `force`: the user clicked on the Extensions page, so a store page opens even if one opened lately.
 */
export function ensureBrowser(bskPath, deps = defaultDeps, { force = false } = {}) {
	pending ??= ensureBrowserOnce(bskPath, deps, force).finally(() => {
		pending = undefined;
	});
	return pending;
}

/**
 * Whether a shell command starts (or reuses) a browser session: `bsk open …`
 * or `bsk session start …`, anywhere in the command, with the CLI named bare,
 * by path, or quoted (`& "C:\\…\\bsk.exe" open`). qiao-entry.mjs runs
 * ensureBrowser before these.
 */
export function opensBrowser(command) {
	if (typeof command !== "string") return false;
	return /(?:^|[\s;&|(`'"\\/])bsk(?:\.exe)?["']?\s+(?:open|session\s+start)\b/i.test(command);
}

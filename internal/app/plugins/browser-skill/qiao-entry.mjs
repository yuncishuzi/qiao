// Qiao's entry for the vendored BrowserSkill dsh plugin (qiao.patch.yml's
// browser-skill row loads this file, not lib/index.mjs). Since 0.6 the
// upstream plugin has no tools of its own: it registers the browser-skill
// skill, and the agent drives the browser with `bsk` commands in the shell,
// as in every other agent harness. Upstream's apply() runs unchanged; Qiao
// adds two things around those shell commands:
//
// 1. The daemon belongs to this host: `bsk daemon start --foreground` runs in
//    dsh's own (unsandboxed) process, through upstream's ensureManagedDaemon
//    (which reuses a daemon that already answers). dsh runs with
//    BSK_AUTO_START=0: a daemon auto-started by a sandboxed command would
//    inherit the sandbox (no writes to ~/.bsk) and, on Windows, cannot leave
//    Qiao's job object. Upstream's own supervision (manageDaemon, off in the
//    row) gives up when bsk is not there yet; Qiao downloads it in the
//    background, so this waits for the file. A daemon left running by an
//    older bsk that the new CLI cannot talk to is stopped and replaced once.
// 2. Before a shell command opens a browser session (`bsk open`,
//    `bsk session start`), qiao-browser.mjs's ensureBrowser starts the
//    user's Chrome or Edge in the background, or opens the extension's store
//    page, in this process (a browser started from the sandbox would inherit
//    it). A refusal fails the command with what the agent should tell the
//    user, as the guarded tools did before 0.6.
import { execFile } from "node:child_process";
import { ensureManagedDaemon } from "./lib/daemon.mjs";
import { resolveBskExecutable } from "./lib/env.mjs";
import * as upstream from "./lib/index.mjs";
import { ensureBrowser, opensBrowser, waitForBsk } from "./qiao-browser.mjs";

export const name = upstream.name;
export const Config = upstream.Config;

// dsh's shell tools: bash on macOS and Linux, PowerShell on Windows.
const SHELL_TOOLS = /^(bash|pwsh|powershell|shell)$/i;

const POLL_MS = 5000;
const INCOMPATIBLE = /running bsk daemon is incompatible with the installed CLI/;

function stopDaemon(executable) {
	return new Promise((resolve) => {
		execFile(executable, ["daemon", "stop"], { env: { ...process.env, BSK_AUTO_START: "0" }, windowsHide: true, timeout: 15000 }, () => resolve());
	});
}

function superviseDaemon(ctx, bskPath) {
	let disposed = false;
	let handle = null;
	let timer;
	const log = (message) => ctx.logger.info(message);
	const start = async (executable, replace) => {
		let incompatible = false;
		const started = await ensureManagedDaemon({
			executable,
			log,
			warn: (message) => {
				if (INCOMPATIBLE.test(message)) incompatible = true;
				ctx.logger.warn(message);
			},
		});
		if (disposed) return started.dispose();
		handle = started;
		if (incompatible && replace) {
			ctx.logger.warn("browser-skill: stopping the old bsk daemon to start the current one");
			await stopDaemon(executable);
			if (!disposed) await start(executable, false);
		}
	};
	const poll = () => {
		if (disposed) return;
		const executable = resolveBskExecutable(bskPath);
		if (executable === null) {
			timer = setTimeout(poll, POLL_MS);
			return;
		}
		start(executable, true).catch((error) => ctx.logger.warn(`browser-skill: bsk daemon: ${error?.message ?? error}`));
	};
	poll();
	ctx.effect?.(() => () => {
		disposed = true;
		clearTimeout(timer);
		handle?.dispose();
	});
}

export function apply(ctx, config = {}) {
	upstream.apply(ctx, { ...config, manageDaemon: false });
	const bskPath = config.bskPath ?? "bsk";
	superviseDaemon(ctx, bskPath);

	// dsh's shellEnv takes only DSH_* keys, so this goes on the process
	// environment the shell inherits, as upstream's ensureBskInPath does for PATH.
	const before = process.env.BSK_AUTO_START;
	process.env.BSK_AUTO_START = "0";
	ctx.effect?.(() => () => {
		if (before === undefined) delete process.env.BSK_AUTO_START;
		else process.env.BSK_AUTO_START = before;
	});

	ctx.on("tools/execute", async (exec, next) => {
		if (!SHELL_TOOLS.test(String(exec?.name ?? "")) || !opensBrowser(exec?.arguments?.command)) return next();
		await waitForBsk(bskPath);
		await ensureBrowser(bskPath);
		return next();
	});
}

/**
 * Foreground `bsk` daemon supervision for hosts that cannot detach one.
 *
 * Windows GUI hosts (DSH Desktop / Electron) run the host process inside a Job
 * Object that does not allow breakaway, so `bsk`'s detached auto-start fails
 * with `os error 5` (`cannot start an independent Windows daemon`). The
 * documented remedy is to keep `bsk daemon start --foreground` alive in a
 * persistent host task and to probe readiness with
 * `BSK_AUTO_START=0 bsk status --json`
 * (`docs/sandboxed-agents.md#windows-gui-hosts`).
 *
 * The long-lived Cordis plugin host is that task. This module reuses a daemon
 * that already answers, otherwise owns exactly one foreground child, and stops
 * only a child it started itself.
 */
import { spawn } from "node:child_process";
import { BSK_MIN_COMPATIBLE_PROTOCOL, BSK_PROTOCOL_VERSION } from "./skill-content.generated.mjs";
import { EXPECTED_BSK_VERSION, isProtocolCompatible, isVersionOutdated } from "./version.mjs";
/** Readiness probe budget for one `bsk status --json` child. */
const PROBE_TIMEOUT_MS = 3_000;
/** Upper bound on waiting for a freshly spawned daemon to answer on IPC. */
const READY_DEADLINE_MS = 10_000;
/** Delay between readiness probes. */
const READY_POLL_INTERVAL_MS = 250;
/**
 * The plugin owns this daemon for the host's lifetime, so keep it past the
 * CLI's 10-minute idle exit: a later client would otherwise run into the very
 * breakaway failure this supervision exists to avoid.
 */
const MANAGED_DAEMON_IDLE = "24h";
/** Ignore absurdly large status output rather than buffering it forever. */
const MAX_STATUS_BYTES = 64 * 1024;
/** A handle that owns nothing: reused (external) daemon, missing binary, or failed start. */
function inertHandle() {
    return {
        owned: false,
        child: null,
        dispose() {
            // An external daemon is not ours to stop.
        },
    };
}
function ownedHandle(child) {
    let disposed = false;
    return {
        owned: true,
        child,
        dispose() {
            if (disposed)
                return;
            disposed = true;
            if (child.exitCode !== null || child.signalCode !== null)
                return;
            try {
                child.kill();
            }
            catch {
                // Best effort: a daemon that already exited needs no stop.
            }
        },
    };
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function extractIncompatibleMessage(stdout, stderr) {
    let candidate = "";
    try {
        const parsed = JSON.parse(stdout);
        if (parsed && typeof parsed === "object") {
            if (typeof parsed.message === "string") {
                candidate = parsed.message.trim();
            }
            if (parsed.code === "version_too_old" ||
                /daemon protocol\s+\S+\s+is incompatible with CLI/i.test(candidate)) {
                return candidate || "running daemon protocol is incompatible with the installed CLI";
            }
        }
    }
    catch {
        // Fall back to plain-text stderr/stdout inspection.
    }
    const combined = `${stdout}\n${stderr}`.trim();
    if (/daemon protocol\s+\S+\s+is incompatible with CLI/i.test(combined)) {
        const matchingLine = combined
            .split(/\r?\n/)
            .find((line) => /daemon protocol\s+\S+\s+is incompatible with CLI/i.test(line));
        return (matchingLine ?? combined).trim();
    }
    return null;
}
/**
 * `bsk status --json` is the narrowest proof that the daemon answers on its IPC
 * endpoint, which is exactly what later `bsk` client invocations need. With
 * `BSK_AUTO_START=0` it never falls back to the breakaway-prone auto-start, and
 * `BSK_BROWSER_WAIT_MS=0` skips the 5s "wait for a browser to connect" that
 * `bsk status` otherwise performs when no extension is attached.
 */
function probeDaemon(executable, env, timeoutMs) {
    return new Promise((resolve) => {
        let settled = false;
        let timer;
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            if (timer !== undefined)
                clearTimeout(timer);
            resolve(result);
        };
        let child;
        try {
            child = spawn(executable, ["status", "--json"], {
                env: { ...env, BSK_AUTO_START: "0", BSK_BROWSER_WAIT_MS: "0" },
                shell: false,
                windowsHide: true,
                stdio: ["ignore", "pipe", "pipe"],
            });
        }
        catch {
            finish({ kind: "absent" });
            return;
        }
        let stdout = "";
        let stderr = "";
        child.stdout?.setEncoding("utf8");
        child.stdout?.on("data", (chunk) => {
            if (stdout.length < MAX_STATUS_BYTES)
                stdout += chunk;
        });
        child.stderr?.setEncoding("utf8");
        child.stderr?.on("data", (chunk) => {
            if (stderr.length < MAX_STATUS_BYTES)
                stderr += chunk;
        });
        child.on("error", () => finish({ kind: "absent" }));
        child.on("close", (code) => {
            if (code === 0) {
                const status = parseReadyStatus(stdout);
                finish(status !== null ? { kind: "ready", status } : { kind: "absent" });
                return;
            }
            const incompatible = extractIncompatibleMessage(stdout, stderr);
            finish(incompatible !== null
                ? { kind: "incompatible", message: incompatible }
                : { kind: "absent" });
        });
        timer = setTimeout(() => {
            child.kill();
            finish({ kind: "absent" });
        }, timeoutMs);
    });
}
/** A status snapshot carrying a live daemon pid; a wrapper's noise does not count. */
function parseReadyStatus(stdout) {
    try {
        const raw = JSON.parse(stdout);
        if (!raw || typeof raw !== "object" || typeof raw.pid !== "number" || raw.pid <= 0) {
            return null;
        }
        return {
            pid: raw.pid,
            daemon_version: typeof raw.daemon_version === "string" ? raw.daemon_version : undefined,
            protocol_version: typeof raw.protocol_version === "string" ? raw.protocol_version : undefined,
            version_skew_browsers: Array.isArray(raw.version_skew_browsers)
                ? raw.version_skew_browsers
                : undefined,
            last_protocol_mismatch: raw.last_protocol_mismatch && typeof raw.last_protocol_mismatch === "object"
                ? raw.last_protocol_mismatch
                : null,
        };
    }
    catch {
        return null;
    }
}
function reportDaemonHealthWarnings(status, context) {
    const upgradeCmd = context.installerScript
        ? `\`node ${JSON.stringify(context.installerScript)}\` (or \`bsk update -y\`)`
        : "`bsk update -y`";
    const daemonVer = status.daemon_version;
    const daemonProto = status.protocol_version;
    let warnedVersion = false;
    if (daemonProto &&
        !isProtocolCompatible(daemonProto, context.expectedProtocolVersion, context.minCompatibleProtocol)) {
        const versionSuffix = daemonVer ? ` (bsk ${daemonVer})` : "";
        const floorSuffix = context.minCompatibleProtocol
            ? `, min ${context.minCompatibleProtocol}`
            : "";
        context.warn(`browser-skill: running bsk daemon speaks protocol ${daemonProto}${versionSuffix}, ` +
            `incompatible with plugin protocol ${context.expectedProtocolVersion}${floorSuffix}; ` +
            `browser extensions on newer protocols will be rejected. Run ${upgradeCmd} and restart the daemon or DSH.`);
        warnedVersion = true;
    }
    if (!warnedVersion && isVersionOutdated(daemonVer, context.cliVersion)) {
        context.warn(`browser-skill: running bsk daemon is ${daemonVer}, while installed bsk CLI is ${context.cliVersion}. ` +
            `Restart the daemon (\`bsk daemon restart\`, or restart DSH if it manages the foreground daemon) to use ${context.cliVersion}.`);
        warnedVersion = true;
    }
    if (!warnedVersion && isVersionOutdated(daemonVer, context.expectedVersion)) {
        context.warn(`browser-skill: running bsk daemon is ${daemonVer}, older than plugin ${context.expectedVersion}. ` +
            `Run ${upgradeCmd} and restart the daemon or DSH.`);
    }
    const mismatch = status.last_protocol_mismatch;
    if (mismatch && (mismatch.reason || mismatch.peer_protocol_version)) {
        const detail = mismatch.reason ?? `peer protocol ${mismatch.peer_protocol_version}`;
        const versions = mismatch.peer_version && mismatch.daemon_version
            ? ` (ext v${mismatch.peer_version}, daemon v${mismatch.daemon_version})`
            : "";
        context.warn(`browser-skill: browser extension handshake was rejected due to protocol mismatch: ${detail}${versions}. ` +
            `Update bsk (${upgradeCmd}) or the browser extension, then restart the daemon or DSH.`);
    }
    if (status.version_skew_browsers && status.version_skew_browsers.length > 0) {
        const summary = status.version_skew_browsers
            .map((entry) => {
            const id = entry.instance_id || "browser";
            const extProto = entry.client_protocol_version || "unknown";
            const srvProto = entry.server_protocol_version || "unknown";
            return `${id} (ext ${extProto} vs daemon ${srvProto})`;
        })
            .join(", ");
        context.warn(`browser-skill: ${status.version_skew_browsers.length} connected browser extension(s) report protocol drift: ${summary}. ` +
            `Upgrade bsk (${upgradeCmd}) or the browser extension soon.`);
    }
}
/**
 * Start one hidden foreground daemon. It inherits this process's environment
 * (so `BSK_HOME`, when set, points at the same discovery directory later
 * clients use) plus `BSK_AUTO_START=0`.
 */
function spawnForegroundDaemon(executable, env, log) {
    try {
        const child = spawn(executable, ["daemon", "start", "--foreground", "--daemon-idle", MANAGED_DAEMON_IDLE], {
            env: { ...env, BSK_AUTO_START: "0" },
            shell: false,
            windowsHide: true,
            stdio: "ignore",
        });
        // The daemon must outlive tool calls, but must not keep the host's event
        // loop alive on its own; disposal still stops this child.
        child.unref();
        return child;
    }
    catch (error) {
        log(`browser-skill: could not start the foreground bsk daemon: ${errorMessage(error)}`);
        return null;
    }
}
/**
 * Reuse a daemon that already answers, or start and own a foreground daemon.
 *
 * Never throws and never kills an external daemon. When a spawned daemon does
 * not answer within the deadline it is still returned as owned: publication can
 * race the final probe, so an unanswered probe is not cancellation authority.
 * The caller's disposal stops it.
 */
export async function ensureManagedDaemon(options) {
    const { executable, env = process.env, readyDeadlineMs = READY_DEADLINE_MS, pollIntervalMs = READY_POLL_INTERVAL_MS, probeTimeoutMs = PROBE_TIMEOUT_MS, log = () => { }, warn = log, cliVersion = null, expectedVersion = EXPECTED_BSK_VERSION, expectedProtocolVersion = BSK_PROTOCOL_VERSION, minCompatibleProtocol = BSK_MIN_COMPATIBLE_PROTOCOL, installerScript, } = options;
    const warningContext = {
        warn,
        cliVersion,
        expectedVersion,
        expectedProtocolVersion,
        minCompatibleProtocol,
        installerScript,
    };
    if (executable === null) {
        log("browser-skill: bsk executable not found; foreground daemon supervision skipped");
        return inertHandle();
    }
    const existingProbe = await probeDaemon(executable, env, probeTimeoutMs);
    if (existingProbe.kind === "ready") {
        log("browser-skill: reusing the daemon that already answers bsk status");
        reportDaemonHealthWarnings(existingProbe.status, warningContext);
        return inertHandle();
    }
    if (existingProbe.kind === "incompatible") {
        warn(`browser-skill: a running bsk daemon is incompatible with the installed CLI (${existingProbe.message}). ` +
            "Skipped starting another foreground daemon; restart the existing daemon (`bsk daemon restart`, or restart the host app that owns it) so the upgraded CLI takes effect.");
        return inertHandle();
    }
    const child = spawnForegroundDaemon(executable, env, log);
    if (child === null) {
        return inertHandle();
    }
    log(`browser-skill: started bsk daemon start --foreground (pid ${child.pid ?? "unknown"})`);
    let spawnError = null;
    child.on("error", (error) => {
        spawnError = error;
    });
    const deadline = Date.now() + readyDeadlineMs;
    while (Date.now() < deadline) {
        await delay(pollIntervalMs);
        if (spawnError !== null || child.exitCode !== null || child.signalCode !== null)
            break;
        const remaining = Math.max(1, deadline - Date.now());
        const readyProbe = await probeDaemon(executable, env, Math.min(probeTimeoutMs, remaining));
        if (readyProbe.kind === "ready") {
            log("browser-skill: foreground bsk daemon is ready");
            reportDaemonHealthWarnings(readyProbe.status, warningContext);
            return ownedHandle(child);
        }
        if (readyProbe.kind === "incompatible") {
            warn(`browser-skill: a running bsk daemon is incompatible with the installed CLI (${readyProbe.message}). ` +
                "Restart the existing daemon (`bsk daemon restart`, or restart the host app that owns it) so the upgraded CLI takes effect.");
            ownedHandle(child).dispose();
            return inertHandle();
        }
    }
    if (spawnError !== null || child.exitCode !== null || child.signalCode !== null) {
        const reason = spawnError !== null ? `: ${errorMessage(spawnError)}` : "";
        log(`browser-skill: foreground bsk daemon exited before it became ready${reason}`);
        return inertHandle();
    }
    log(`browser-skill: foreground bsk daemon did not answer within ${readyDeadlineMs}ms; ` +
        "leaving it to plugin disposal");
    return ownedHandle(child);
}

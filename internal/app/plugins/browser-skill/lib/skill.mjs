/**
 * Progressive disclosure of the unified BrowserSkill CLI skill through DeepSeek
 * Harness's official skill registry (`ctx.skills`), paired with on-demand
 * `bsk` CLI setup guidance when `bsk` is not yet installed on the host.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BSK_SKILL_DESCRIPTION, BSK_SKILL_MARKDOWN, BSK_SKILL_NAME, } from "./skill-content.generated.mjs";
import { inspectBskInstallation } from "./version.mjs";
const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
const SKILL_DIRECTORY = join(PACKAGE_ROOT, "skill");
export const INSTALLER_SCRIPT = join(PACKAGE_ROOT, "bin", "install-bsk.mjs");
const QIAO_NOTE = "## In Qiao\n\n- `bsk` is on PATH. Qiao installed it and runs its daemon: never run `bsk daemon start|stop|restart`, `bsk install-skill` or an installer. If a command says the daemon is not running, tell the user to restart Qiao.\n- `bsk open` first starts the user's Chrome or Edge in the background when it has the BrowserSkill extension. When the command fails with a message for the user (install the extension, turn on its local connection), relay it in your own words and stop; do not retry until the user says it is done.\n- Show a screenshot by saving it with `--out <file>.png` and embedding that file in your reply.\n\n";
const AGENT_INSTALL_GUIDE = join(PACKAGE_ROOT, "AGENT_INSTALL.md");
/**
 * Render the skill markdown for DSH. When `bsk` is already installed and up to
 * date, returns the canonical `SKILL.md` body unchanged (zero extra token
 * overhead). When `bsk` is missing or older than this plugin's release,
 * prepends concise setup/upgrade instructions pointing to the bundled local
 * installer and `AGENT_INSTALL.md`.
 */
export function buildDshSkillContent(bskPath) {
    // Qiao (scripts/browser-skill/patch.py): Qiao downloads, pins and runs bsk.
    const body = QIAO_NOTE + BSK_SKILL_MARKDOWN;
    const inspection = inspectBskInstallation(bskPath);
    if (inspection.status === "missing") {
        return ("## Browser component not ready\n\n" +
            "Qiao is still downloading `bsk` in the background. Tell the user to try again in a minute or two; " +
            "do not install it yourself.\n\n" + body);
    }
    if (inspection.status === "outdated") {
        return (`## Update required (\`bsk\` ${inspection.installedVersion} is older than ${inspection.expectedVersion})\n\n` +
            "Run `bsk update -y`, then tell the user to restart Qiao so its daemon runs the new version.\n\n" + body);
    }
    return body;
}
/**
 * Register `browser-skill` into the given Cordis context's `skills` service.
 * Degrades silently when the composition omits the `skills` service.
 */
export function registerBskSkill(ctx, bskPath) {
    const skills = ctx.get?.("skills");
    if (skills == null || typeof skills.register !== "function") {
        return () => { };
    }
    return skills.register({
        name: BSK_SKILL_NAME,
        description: BSK_SKILL_DESCRIPTION,
        content: buildDshSkillContent(bskPath),
        source: "bundled",
        resourceBase: {
            kind: "directory",
            path: SKILL_DIRECTORY,
        },
    });
}
/**
 * Register `browser-skill` into every exact agent scope so stale filesystem
 * copies in `~/.agents/skills/browser-skill` do not shadow the plugin, and so
 * new conversations automatically drop the first-time setup banner once `bsk`
 * has been installed on demand.
 */
export function armAgentScopedBskSkill(ctx, bskPath) {
    const registrations = new Map();
    let active = true;
    const registerForAgent = (agent) => {
        if (!active || registrations.has(agent))
            return;
        registrations.set(agent, registerBskSkill(agent.ctx, bskPath));
    };
    const syncExistingAgents = (targetCtx) => {
        const agents = targetCtx.get?.("agents");
        if (agents != null && typeof agents.list === "function") {
            for (const agent of agents.list()) {
                registerForAgent(agent);
            }
        }
    };
    let stopCreated = () => { };
    let stopDisposed = () => { };
    const eventCtx = ctx;
    if (typeof eventCtx.on === "function") {
        stopCreated = eventCtx.on("agent/created", ({ agent }) => {
            registerForAgent(agent);
            return undefined;
        });
        stopDisposed = eventCtx.on("agent/disposed", ({ agent }) => {
            registrations.delete(agent);
            return undefined;
        });
    }
    syncExistingAgents(ctx);
    if (typeof ctx.inject === "function") {
        ctx.inject(["agents"], (injected) => {
            syncExistingAgents(injected);
        });
    }
    return () => {
        if (!active)
            return;
        active = false;
        stopDisposed();
        stopCreated();
        for (const unregister of [...registrations.values()].reverse()) {
            unregister();
        }
        registrations.clear();
    };
}

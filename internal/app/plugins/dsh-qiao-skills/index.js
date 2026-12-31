/**
 * dsh 插件：Qiao 内置的通用 skill（目前是 skill-creator：帮用户写、改、试 skill）。
 *
 * skills/ 下每个目录一个 skill，启动时注册进 `ctx.skills`。正文里的 `{{USER_SKILLS_DIR}}` 换成本工作区的
 * 个人 skill 目录 `$DSH_HOME/skills`：dsh 的 skill-filesystem 会扫这个目录并监听变化，新写的 skill 不用重启就出现在目录里。
 * Qiao 下 DSH_HOME 按工作区分（workspace.go），模型自己拿不到这个路径，所以由插件填进去。
 *
 * 另外补上斜杠菜单的刷新：网页端 dsh-client-ui-skill 按会话缓存 skill 列表，只在 `plugin-manager/changed` 等事件时清掉，
 * 而目录变化时 dsh 发的 `skills/change` 不转发给网页（dsh-api-remotes 的白名单里没有），新写的 skill 要新开会话才出现在 `/` 菜单里。
 * 这里把 `skills/change` 合并后转成一次 `plugin-manager/changed`。副作用：插件页、插件市场若已打开会各重新拉一次列表。
 * dsh 把 `skills/change` 加进转发白名单、或菜单自己监听它之后，这段可以删掉。
 *
 * 网页半边（client.js）在扩展页「能力」分区放「技能」卡片和它的子页（已安装的技能，可启用 / 停用），
 * 子页的接口在 lib/manage.js，挂在 dsh web server 的 `/qiao-skills/v1/*`。
 *
 * 团队技能（lib/team.js）：工作区管理员发布到知识库平台的技能，启动时与之后每 10 分钟同步到本机并注册进 dsh；
 * 需要配置里的 `baseUrl` / `apiKey`（qiao.patch.yml 与 dsh-qiao-kb 同一来源），没有就只显示本机的。
 *
 * 个人技能同步（lib/personal.js）：「我的技能」经知识库平台同步到本人的其他电脑和云电脑，同一份配置；
 * 启动时、每 10 分钟、技能目录有变化后 10 秒（新写的、Bot 学到的技能尽快上去）各同步一次。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRoutes, generalSkills, PREFIX } from "./lib/manage.js";
import { createPersonalSync } from "./lib/personal.js";
import { createTeamSkills } from "./lib/team.js";
import { requestRejection } from "../qiao-bot/src/dsh/connection.js";

export const name = "qiao-skills";
/** 给 qiao-bot 的通用技能目录（`{ general() }`）放在 globalThis 上的键。 */
export const SKILL_CATALOG = Symbol.for("qiao.skills");

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = join(PLUGIN_DIR, "skills");

/** 本工作区的个人 skill 目录，与 dsh-skill-filesystem 的 `user-dsh` 根一致。 */
export function userSkillsDir(env = process.env) {
  return join(env.DSH_HOME || join(homedir(), ".dsh"), "skills");
}

/** 解析 SKILL.md 的 frontmatter（与 dsh-qiao-kb 同一写法），并填入个人 skill 目录。 */
export function parseSkill(path, skillsDir) {
  const raw = readFileSync(path, "utf8");
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(raw);
  if (match === null) throw new Error(`${path}: missing frontmatter`);
  const meta = {};
  for (const line of match[1].split("\n")) {
    const pair = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    if (pair !== null) meta[pair[1]] = pair[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return {
    name: meta.name,
    description: meta.description,
    path,
    source: "bundled",
    resourceBase: { kind: "directory", path: dirname(path) },
    content: raw
      .slice(match[0].length)
      .replace(/^\s+/, "")
      .replaceAll("{{USER_SKILLS_DIR}}", skillsDir),
  };
}

/** 一次新建 skill 会连着触发好几次 `skills/change`（建目录、写文件、监听器稳定后），合成一次。 */
const CHANGE_DEBOUNCE_MS = 300;

/**
 * 把 `skills/change` 合并后转成 `plugin-manager/changed`，让网页的斜杠菜单丢掉旧的 skill 列表。
 * dsh 0.3.0 的 dsh-plugin-recommendations 收到 `plugin-manager/changed` 会当场让技能缓存失效，又发一次 `skills/change`；
 * 转发期间收到的就是这种回声，不理它，否则每 `delay` 毫秒转一圈，空闲时也停不下来。
 * @returns 停止转发并取消未发出的一次。
 */
export function forwardSkillChanges(ctx, delay = CHANGE_DEBOUNCE_MS) {
  let timer;
  let forwarding = false;
  const forward = () => {
    forwarding = true;
    try {
      ctx.emit("plugin-manager/changed", { reason: "qiao-skills" });
    } finally {
      forwarding = false;
    }
  };
  const stop = ctx.on("skills/change", () => {
    if (forwarding) return;
    clearTimeout(timer);
    timer = setTimeout(forward, delay);
  });
  return () => {
    clearTimeout(timer);
    stop();
  };
}

/**
 * dsh 的技能目录，按默认预设看：dsh 0.2.2 的 web 配置关掉了宿主层的 skill-filesystem，改由每个预设各挂一份
 * （dsh-web-app cordis.patch.yml），`$DSH_HOME/skills` 与 `~/.agents/skills` 只在预设那一层。不带 scope 的
 * `skills.list()` 只看得到全局层，个人技能一个都没有，子页把它们全标成「和同名技能冲突」。
 * 用 `agentPresets.acquireScope()` 借默认预设的 scope（不建 Agent），与新会话看到的一致；拿不到时（没有预设
 * 服务、默认预设坏了）退回全局层，页面照样打开。
 */
export async function presetSkillCatalog(scope) {
  const presets = scope.get?.("agentPresets");
  let lease;
  try {
    if (typeof presets?.acquireScope === "function") lease = await presets.acquireScope();
  } catch {
    lease = undefined;
  }
  if (lease === undefined) return scope.skills.list();
  try {
    return await scope.skills.list({ scope: lease.key });
  } finally {
    await lease[Symbol.asyncDispose]?.();
  }
}

/** 团队技能多久同步一次（另外打开技能页、发布、删除后各同步一次）。 */
export const TEAM_SYNC_INTERVAL_MS = 10 * 60_000;
/** 个人技能：定时同步的间隔，与技能目录变化后等多久再同步（一次写技能会连着触发好几次变化）。 */
export const PERSONAL_SYNC_INTERVAL_MS = 10 * 60_000;
export const PERSONAL_SYNC_SETTLE_MS = 10_000;

/** 技能目录一有变化就（合并后）同步一次个人技能。@returns 停止。 */
export function syncOnSkillChanges(ctx, sync, delay = PERSONAL_SYNC_SETTLE_MS) {
  let timer;
  const stop = ctx.on("skills/change", () => {
    clearTimeout(timer);
    timer = setTimeout(sync, delay);
    timer.unref?.();
  });
  return () => {
    clearTimeout(timer);
    stop();
  };
}

export function apply(ctx, config = {}) {
  const warn = (message) => ctx.logger?.warn?.(`qiao-skills: ${message}`);
  const skillsDir = userSkillsDir();

  ctx.effect(() => forwardSkillChanges(ctx), "qiao-skills: refresh slash menu");

  ctx.inject(["skills"], (scope) => {
    for (const dir of readdirSync(SKILLS_DIR)) {
      try {
        scope.skills.register(parseSkill(join(SKILLS_DIR, dir, "SKILL.md"), skillsDir));
      } catch (error) {
        warn(`skill ${dir}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });

  const kb = {
    baseUrl: typeof config.baseUrl === "string" ? config.baseUrl.replace(/\/+$/, "") : "",
    apiKey: typeof config.apiKey === "string" ? config.apiKey : "",
  };
  const personal = createPersonalSync({ home: dirname(skillsDir), ...kb, warn });
  ctx.effect(() => {
    if (!personal.configured) return () => {};
    personal.sync();
    const timer = setInterval(() => personal.sync(), PERSONAL_SYNC_INTERVAL_MS);
    timer.unref?.();
    const stop = syncOnSkillChanges(ctx, () => personal.sync());
    return () => {
      clearInterval(timer);
      stop();
    };
  }, "qiao-skills: personal skills sync");

  let team;
  ctx.inject(["skills"], (scope) => {
    team = createTeamSkills({
      home: dirname(skillsDir),
      ...kb,
      register: (definition) => scope.skills.register(definition),
      warn,
    });
    const current = team;
    scope.effect(() => {
      current.sync();
      const timer = setInterval(() => current.sync(), TEAM_SYNC_INTERVAL_MS);
      timer.unref?.();
      return () => {
        clearInterval(timer);
        current.dispose();
      };
    }, "qiao-skills: team skills");
  });

  // Bot 模式的「技能」抽屉要列通用技能（qiao-bot 的 qiao/skills-view.js），同 dsh-qiao-connectors 的做法放在 globalThis 上。
  ctx.inject(["skills"], (scope) => {
    scope.effect(() => {
      const catalog = { general: async () => generalSkills(await presetSkillCatalog(scope)) };
      globalThis[SKILL_CATALOG] = catalog;
      return () => {
        if (globalThis[SKILL_CATALOG] === catalog) delete globalThis[SKILL_CATALOG];
      };
    }, "qiao-skills: catalog for Bot mode");
  });

  ctx.inject(["skills", "webServer", "connection"], (scope) => {
    const handler = createRoutes({
      reject: (req) => requestRejection(scope.connection, req),
      dir: skillsDir,
      list: () => presetSkillCatalog(scope),
      personal,
      get team() {
        return team;
      },
    });
    scope.effect(() => scope.webServer.register({ kind: "prefix", path: PREFIX, handler }), `qiao-skills: ${PREFIX}`);
  });
}

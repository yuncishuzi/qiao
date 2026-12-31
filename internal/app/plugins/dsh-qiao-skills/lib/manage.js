/**
 * 扩展页「技能」子页的本机接口：列出已安装的技能，启用 / 停用「我的技能」。
 *
 * dsh 没有停用技能的配置，只认扫描目录里的东西（dsh-skill-filesystem 的 roots），所以停用 = 把这一项
 * （`<名字>/` 目录或单文件 `<名字>.md`）从 `$DSH_HOME/skills` 移到 `$DSH_HOME/skills-disabled`，启用 = 移回来。
 * dsh 的目录监听看到变化会自己刷新目录，index.js 的 forwardSkillChanges 再刷新斜杠菜单。
 * 移回时那边已有同名的一项就报冲突，不覆盖。
 *
 * 列表分三块：
 * - mine：`$DSH_HOME/skills` 与 `skills-disabled` 里的每一项，自己扫目录，好把 dsh 静默忽略掉的（格式不对、
 *   被同名技能盖住）也列出来，并说明原因；生效与否按 `ctx.skills.list()` 的结果判断（按 SKILL.md 的真实路径对上，软链解析后再比）。
 * - shared：`~/.agents/skills`（本机其他 AI 工具也在用），只读，只列生效的。
 * - team：团队技能（lib/team.js 同步到本机的），本机可启用 / 停用；同名的个人技能优先，这时标出来。
 * - builtin：Qiao 与 dsh 自带的（插件注册的、运行时带的），只读，只给名字。
 * - sync：个人技能同步的状态（lib/personal.js snapshot），mine 的每一项另带 `sync`（这一项的同步状态）。
 *
 * GET  list                   `{ dir, mine: [...], shared: [...], team: { ... }, builtin: [...] }`
 * POST disable/:id            停用；id 是这一项在目录里的文件名（目录名或 `x.md`）
 * POST enable/:id             启用
 * POST delete/:id             删除（启用、停用的都行）：整项挪进 `skills-sync-trash`，个人同步开着时随后同步一次，删除带到平台和别的设备
 * POST team/sync              马上同步一次团队技能
 * POST team/enable/:name      本机启用一个团队技能（team/disable/:name 停用）
 * POST team/publish/:id       把「我的技能」里的一项发布到团队（管理员；平台判断权限）
 * POST team/remove/:name      从团队删掉一个技能（管理员）
 * POST sync/now               马上同步一次个人技能（lib/personal.js）
 * POST sync/on | sync/off     这台设备的个人技能同步总开关
 * POST sync/skill-on/:name    这一个技能在这台设备上恢复同步（sync/skill-off/:name 不同步）
 * POST sync/include/:name     只能在 Mac 上用的技能仍然装到这里
 *
 * 只用 Node 标准库。
 */
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep, isAbsolute } from "node:path";

export const PREFIX = "/qiao-skills/v1";

/** dsh-skill 的 SKILL_NAME。 */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 这些来源是用户自己的目录；其余（插件注册的 runtime、运行时自带的 bundled 等）算内置。 */
const USER_SOURCES = new Set(["user-dsh", "user-agents", "project-dsh", "project-agents", "custom"]);
/** lib/team.js 注册团队技能时用的 source。 */
const TEAM_SOURCE = "team";

/** 带 code 的错误，路由原样把 code 交给网页挑文案。 */
export class SkillError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SkillError";
    this.code = code;
  }
}

/**
 * 读 frontmatter 里的几个字段，只为了给「没生效」的那项找原因、给停用的那项显示描述。
 * 支持 `key: value`、带引号的值和 `|` / `>` 块；不是完整的 YAML，生效的技能以 dsh 的解析为准。
 * @returns `{ ok: true, data }`，或 `{ ok: false, problem }`（missing-frontmatter）。
 */
export function readFrontmatter(raw) {
  const text = String(raw).replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (match === null) return { ok: false, problem: "missing-frontmatter" };
  const lines = match[1].split("\n");
  const data = {};
  for (let i = 0; i < lines.length; i += 1) {
    const pair = /^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/.exec(lines[i]);
    if (pair === null) continue;
    let value = pair[2].trim();
    if (/^[|>][+-]?$/.test(value)) {
      const block = [];
      while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]) || lines[i + 1] === "")) block.push(lines[++i].trim());
      value = block.join(value.startsWith(">") ? " " : "\n").trim();
    } else {
      value = value.replace(/^(["'])(.*)\1$/, "$2");
    }
    data[pair[1]] = value;
  }
  return { ok: true, data };
}

/**
 * 一项为什么没被 dsh 收进目录（与 dsh-skill-filesystem 的 parseSkillFile 同样的几条规则）。
 * @returns 问题代码，或 "" 表示格式上看不出问题（那就看目录里有没有同名的：有是被盖住了，没有是 dsh 没加载它）。
 */
export function formatProblem(parsed) {
  if (!parsed.ok) return parsed.problem;
  const { data } = parsed;
  if (!data.name || !data.description) return "missing-fields";
  if (!SKILL_NAME.test(data.name)) return "invalid-name";
  for (const key of ["disableModelInvocation", "modelInvocable", "userInvocable"]) if (key in data) return "camel-case";
  return "";
}

/** 目录里的一项 → SKILL.md 的路径（与 discoverRoot 一致：目录取 `<dir>/SKILL.md`，单文件只认 `.md`）。 */
function skillFileOf(root, name) {
  const path = join(root, name);
  let stat;
  try {
    // 跟着软链走（技能目录里常有指向别处的链接，如 superpowers-dsh），挪的时候挪的是链接本身。
    stat = statSync(path);
  } catch {
    return undefined;
  }
  if (stat.isDirectory()) return join(path, "SKILL.md");
  if (stat.isFile() && name.endsWith(".md")) return path;
  return undefined;
}

/** 扫一个根目录：每一项 `{ id, file, parsed }`。目录不存在时是空的。 */
function scanRoot(root) {
  let names;
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const items = [];
  for (const id of names.sort((a, b) => a.localeCompare(b))) {
    if (id.startsWith(".")) continue;
    const file = skillFileOf(root, id);
    if (file === undefined) continue;
    let parsed;
    try {
      parsed = readFrontmatter(readFileSync(file, "utf8"));
    } catch {
      parsed = { ok: false, problem: "unreadable" };
    }
    items.push({ id, file, parsed });
  }
  return items;
}

/**
 * 比对用的路径：跟着软链走到真实位置。dsh 记的 `path` 是读文件时解析过的（realpath / fs.processPath），
 * 目录里那一项是软链、或上级目录经过软链时，和这里拼出来的路径字面不同，按字面比会把生效的技能当成被盖住。
 */
function canonical(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function summaryOf(skill) {
  return {
    name: skill.name,
    description: typeof skill.description === "string" ? skill.description : "",
    manualOnly: skill.invocation?.modelInvocable === false,
    hidden: skill.invocation?.userInvocable === false,
  };
}

/**
 * 子页的列表。
 * @param deps.dir - 本工作区的个人技能目录（`$DSH_HOME/skills`）。
 * @param deps.list - () => Promise<dsh 技能目录（ctx.skills.list() 的结果）>。
 * @param deps.team - lib/team.js 的实例（没接上团队同步时不给）。
 */
export async function listSkills({ dir, list, team, personal }) {
  const active = await list();
  const byPath = new Map();
  const byName = new Map();
  for (const skill of Array.isArray(active) ? active : []) {
    if (typeof skill?.path === "string") byPath.set(canonical(skill.path), skill);
    if (typeof skill?.name === "string") byName.set(skill.name, skill);
  }
  const mine = [];
  for (const [root, enabled] of [[dir, true], [disabledDir(dir), false]]) {
    for (const { id, file, parsed } of scanRoot(root)) {
      const live = enabled ? byPath.get(canonical(file)) : undefined;
      const data = parsed.ok ? parsed.data : {};
      const row = {
        id,
        name: live?.name ?? (data.name || id.replace(/\.md$/, "")),
        description: live?.description ?? data.description ?? "",
        enabled,
        active: live !== undefined,
        manualOnly: live ? live.invocation?.modelInvocable === false : data["disable-model-invocation"] === "true",
        path: dirname(file) === root ? file : dirname(file),
        problem: "",
      };
      if (enabled && live === undefined) {
        const problem = formatProblem(parsed);
        if (problem !== "") row.problem = problem;
        else {
          const winner = byName.get(data.name);
          if (winner === undefined) row.problem = "not-loaded";
          else {
            row.problem = "shadowed";
            row.shadowedBy = USER_SOURCES.has(winner.source) ? winner.source : "builtin";
          }
        }
      }
      mine.push(row);
    }
  }
  mine.sort((a, b) => a.name.localeCompare(b.name));
  const sync = personal?.snapshot();
  if (sync !== undefined) for (const row of mine) row.sync = sync.skills[row.name] ?? null;
  const shared = [];
  const builtin = [];
  for (const skill of byName.values()) {
    if (skill.source === "user-agents") shared.push({ ...summaryOf(skill), path: skill.path ?? "" });
    else if (!USER_SOURCES.has(skill.source) && skill.source !== TEAM_SOURCE) builtin.push(summaryOf(skill));
  }
  return { dir, mine, shared, team: teamRows(team, byName), builtin, sync: syncBlock(sync) };
}

/**
 * Bot 模式「技能」抽屉和团队页的「通用技能」（qiao-bot 的 qiao/skills-view.js）：所有会话都有的技能，按来源分成
 * 个人（自己目录里的，含 `~/.agents/skills`）、团队、自带（Qiao 与 dsh 带的），每项只给名字和说明。
 * @param active - dsh 技能目录（presetSkillCatalog 的结果）。
 */
export function generalSkills(active) {
  const groups = { personal: [], team: [], builtin: [] };
  const seen = new Set();
  for (const skill of Array.isArray(active) ? active : []) {
    if (typeof skill?.name !== "string" || seen.has(skill.name)) continue;
    seen.add(skill.name);
    const group = USER_SOURCES.has(skill.source) ? "personal" : skill.source === TEAM_SOURCE ? "team" : "builtin";
    groups[group].push({ name: skill.name, description: typeof skill.description === "string" ? skill.description : "" });
  }
  for (const list of Object.values(groups)) list.sort((a, b) => a.name.localeCompare(b.name));
  return groups;
}

/**
 * 团队技能一块：每项的版本、作者、本机启用与否，以及生效没有——同名的个人技能在用时 `shadowedBy: "mine"`。
 * 没接上团队同步（未登录知识库）时只给 `configured: false`。
 */
function teamRows(team, byName) {
  if (team === undefined) return { configured: false, available: false, canPublish: false, error: "", skills: [] };
  const snapshot = team.snapshot();
  return {
    configured: snapshot.configured,
    available: snapshot.available,
    canPublish: snapshot.canPublish,
    error: snapshot.error,
    skills: snapshot.skills.map((skill) => {
      const live = byName.get(skill.name);
      const row = {
        name: skill.name,
        description: skill.description ?? "",
        version: skill.version,
        updatedBy: skill.updatedBy ?? null,
        updatedAt: skill.updatedAt ?? null,
        enabled: skill.enabled,
        active: skill.enabled && live?.source === TEAM_SOURCE,
        path: skill.path,
        problem: "",
      };
      if (skill.enabled && live !== undefined && live.source !== TEAM_SOURCE) {
        row.problem = "shadowed";
        row.shadowedBy = USER_SOURCES.has(live.source) ? "mine" : "builtin";
      } else if (skill.enabled && live === undefined) {
        row.problem = "not-loaded";
      }
      return row;
    }),
  };
}

/** 个人技能同步一块（每项的状态已经放进 mine 里了）。 */
function syncBlock(sync) {
  if (sync === undefined) return { configured: false, available: false, enabled: false, error: "", lastSyncAt: null, macOnly: [], events: [], trash: "" };
  const { skills: _skills, ...rest } = sync;
  return rest;
}

export function disabledDir(dir) {
  return join(dirname(dir), "skills-disabled");
}

/** id 只能是根目录下的一项（不能带路径、不能是隐藏项），算出来的路径还要在根里。 */
function entryPath(root, id) {
  if (typeof id !== "string" || id === "" || id.startsWith(".") || id.includes("/") || id.includes("\\") || id.includes("\0")) {
    throw new SkillError("invalid", `Invalid skill id: ${id}`);
  }
  const path = join(root, id);
  const rel = relative(root, path);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel) || rel.includes(sep)) throw new SkillError("invalid", `Invalid skill id: ${id}`);
  return path;
}

/** 这一项在不在（软链按链接本身算，坏掉的链接也算在）。 */
function present(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * 启用 / 停用一项：在 `skills` 与 `skills-disabled` 之间挪。
 * @throws SkillError not_found（那一项不在）/ conflict（另一边已有同名的一项）/ invalid。
 */
export function setEnabled(dir, id, enabled) {
  const [from, to] = enabled ? [disabledDir(dir), dir] : [dir, disabledDir(dir)];
  const source = entryPath(from, id);
  const target = entryPath(to, id);
  if (!present(source)) {
    // 已经是想要的状态（比如连点了两下）：当作成功。
    if (present(target)) return;
    throw new SkillError("not_found", `Skill not found: ${id}`);
  }
  if (present(target)) throw new SkillError("conflict", `Already exists: ${basename(target)}`);
  mkdirSync(to, { recursive: true });
  renameSync(source, target);
}

/**
 * 删除一项「我的技能」：不真删，整项（软链就是链接本身）挪进 `$DSH_HOME/skills-sync-trash/<时间>-<id>`，
 * 与个人同步的回收站同一个目录（lib/personal.js 只留最近 30 项）。启用、停用的都找。
 * @throws SkillError not_found / invalid。
 */
export function removeSkill(dir, id, now = Date.now()) {
  const source = [entryPath(dir, id), entryPath(disabledDir(dir), id)].find(present);
  if (source === undefined) throw new SkillError("not_found", `Skill not found: ${id}`);
  const trash = join(dirname(dir), "skills-sync-trash");
  mkdirSync(trash, { recursive: true });
  const target = join(trash, `${new Date(now).toISOString().replace(/[:.]/g, "-")}-${id}`);
  renameSync(source, target);
  return target;
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/**
 * 与 dsh-qiao-extensions 同一套防护：先过 dsh 的 Host/Origin 围栏与浏览器登录凭证，写操作另要求 `x-qiao-skills: 1`。
 * @param deps.reject - (req) => 拒绝用的状态码或 undefined。
 * @param deps.dir - 个人技能目录。
 * @param deps.list - () => Promise<dsh 技能目录>。
 */
export function createRoutes(deps) {
  return async (req, res) => {
    const rejection = deps.reject(req);
    if (rejection !== undefined) {
      res.statusCode = rejection;
      res.end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const rest = url.pathname.slice(PREFIX.length + 1);
    const method = req.method ?? "GET";
    if (method !== "GET" && req.headers["x-qiao-skills"] !== "1") {
      send(res, 403, { error: { code: "forbidden", message: "Missing x-qiao-skills header." } });
      return;
    }
    try {
      if (method === "GET" && rest === "list") {
        send(res, 200, await listSkills(deps));
        return;
      }
      const toggle = /^(enable|disable)\/([^/]+)$/.exec(rest);
      if (method === "POST" && toggle !== null) {
        let id;
        try {
          id = decodeURIComponent(toggle[2]);
        } catch {
          throw new SkillError("invalid", "Invalid skill id.");
        }
        const enable = toggle[1] === "enable";
        setEnabled(deps.dir, id, enable);
        // dsh 的目录监听稍后才让目录缓存失效：刚启用的那项先等它出现在目录里（最多约 2 秒），
        // 不然会被误报成「没生效」。它真有问题时等满了照样返回，问题照实显示。
        let body = await listSkills(deps);
        for (let i = 0; enable && i < (deps.settleTries ?? 10); i += 1) {
          if (body.mine.find((row) => row.id === id)?.active !== false) break;
          await new Promise((done) => setTimeout(done, deps.settleMs ?? 200));
          body = await listSkills(deps);
        }
        send(res, 200, body);
        return;
      }
      const del = /^delete\/([^/]+)$/.exec(rest);
      if (method === "POST" && del !== null) {
        let id;
        try {
          id = decodeURIComponent(del[1]);
        } catch {
          throw new SkillError("invalid", "Invalid skill id.");
        }
        removeSkill(deps.dir, id);
        // 同步开着：马上同步一次，删除带到平台（同步关着时 personal.sync 什么都不做）。同步出错不影响本机已删。
        if (deps.personal !== undefined) await deps.personal.sync({ manual: true }).catch(() => {});
        send(res, 200, await listSkills(deps));
        return;
      }
      const team = /^team\/(sync|enable|disable|publish|remove)(?:\/([^/]+))?$/.exec(rest);
      if (method === "POST" && team !== null && deps.team !== undefined) {
        let arg = "";
        try {
          arg = decodeURIComponent(team[2] ?? "");
        } catch {
          throw new SkillError("invalid", "Invalid skill id.");
        }
        if (team[1] === "sync") await deps.team.sync();
        else if (team[1] === "enable" || team[1] === "disable") deps.team.setEnabled(arg, team[1] === "enable");
        else if (team[1] === "publish") await deps.team.publish(entryPath(deps.dir, arg));
        else await deps.team.remove(arg);
        send(res, 200, await listSkills(deps));
        return;
      }
      const sync = /^sync\/(now|on|off|skill-on|skill-off|include)(?:\/([^/]+))?$/.exec(rest);
      if (method === "POST" && sync !== null && deps.personal !== undefined) {
        let arg = "";
        try {
          arg = decodeURIComponent(sync[2] ?? "");
        } catch {
          throw new SkillError("invalid", "Invalid skill name.");
        }
        if (sync[1] === "now") await deps.personal.sync({ manual: true });
        else if (sync[1] === "on" || sync[1] === "off") await deps.personal.setEnabled(sync[1] === "on");
        else if (sync[1] === "include") await deps.personal.include(arg);
        else await deps.personal.setSkill(arg, sync[1] === "skill-on");
        send(res, 200, await listSkills(deps));
        return;
      }
      send(res, 404, { error: { code: "not_found", message: "Not found." } });
    } catch (error) {
      const code = typeof error?.code === "string" && error.code !== "" ? error.code : "failed";
      const status =
        code === "conflict" ? 409
        : code === "not_found" || code === "team_skill_not_found" ? 404
        : code === "insufficient_scope" ? 403
        : code === "invalid" || code.startsWith("team_skill_") || code === "single_file" || code === "too_large" ? 400
        : code === "not_configured" ? 409
        : 500;
      send(res, status, {
        error: { code, message: error instanceof Error ? error.message : String(error), ...(error?.details ? { details: error.details } : {}) },
      });
    }
  };
}

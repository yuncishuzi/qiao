/**
 * Qiao 的备份与恢复（没有云同步时换电脑用）。备份一个知识库工作区在本机的全部数据：dsh home（Agent 模式的会话、
 * 工作区列表、Bot 团队、记忆、定时任务、规则、头像……）；用户勾选时再带上 Qiao 自己建的工作文件夹
 * （dsh home 里的团队文件夹已在 home 里，另加「文稿/qiao/<工作区 id>/」）。用户自己选的项目文件夹不打包。
 *
 * 用户自己做的工作台不在 home 里（QIAO_WORKBENCH_DIR 的 user/，几个工作区共用一份），整份备份时一个个带上，恢复时一个个
 * 换上：同名的旧的放一边，别的不动。「信任过」不带：要运行程序的，换了电脑再确认一次。
 *
 * 不进备份的：密钥（`.credentials.yaml`、`bot/secrets.json*`，只在清单里记下密钥名，恢复后提示重填）、IM 机器人的
 * 配置与令牌（`integrations/`，换电脑本来就要重新绑定）、浏览器登录态与下载、日志、锁文件、可以重建的缓存。
 * SQLite 用 `VACUUM INTO` 拍一份一致的快照，不拷正在写的 -wal / -shm。
 *
 * 恢复分两步：这里把备份解到 `<home>.restore.tmp/`，校验是同一个工作区，把旧电脑的路径（用户目录、dsh home、
 * Qiao 文件夹）换成这台电脑的（包括压缩的会话日志），会话目录按新路径重新归位，最后改名成 `<home>.restore/`；
 * 外壳下次拉起 dsh 之前（dshd.go launchOnce → applyStagedRestore）把旧 home 整个挪成 `<home>.archived-<时间>`，
 * 换上暂存的这份。旧数据不删，出问题能退回。
 *
 * 可以只备份一部分（2026-11-01）：「Agent」= Agent 模式的会话和它们的工作区，「Bot」= `bot/` 目录、团队工作区里的会话、
 * qiao-bot 记在别的工作区里的 Bot 会话（qiao-ui.json 的 hide.sessionIds）；子 Agent 会话跟着它的根会话走。只含一部分的
 * 备份恢复时只换那一部分（外壳按 restore.json 的 merge 计划把这台电脑上的那一部分挪进归档、放进备份里的，工作区列表在
 * 重启那一刻对着当时的列表合并），另一部分和共用的设置原样不动。
 */
import { createWriteStream } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { constants, createGunzip, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { createTarWriter, readTar } from "./tar.js";

export const FORMAT = "qiao-backup";
export const VERSION = 1;
export const RESTORE_DIR_SUFFIX = ".restore";
const TMP_SUFFIX = ".restore.tmp";
const QIAO_DIR = "qiao";
/** 与外壳（workspace.go）同一口径。 */
const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;

export class BackupError extends Error {
  constructor(status, code, message, details = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// ── 哪些不进备份 ────────────────────────────────────────────────────────────

/** 相对 dsh home 的路径（用 / 分隔）整个跳过，目录连同里面的东西。 */
const SKIP_PATHS = [
  ".credentials.yaml",
  "integrations",
  "bot/browser-profiles",
  "bot/browser-downloads",
  "bot/logs",
  "bot/inflight.json",
  "storages/session_projcache",
  // 跨设备协作的设备钥匙、配对和远端缓存（dsh-qiao-remote）：属于这台电脑，换电脑恢复时不能带过去。
  "remote",
  // 旧版共用 home 的归属文件（lib/team-import.js HOME_OWNER_FILE）：属于这台电脑上的这个目录。
  ".qiao-owner",
  // 快捷输入的分段耗时（dsh-qiao-desktop lib/stage-times.js）：只留在本机，不进备份。
  "qiao-desktop/stage-times.jsonl",
  "qiao-desktop/stage-times.1.jsonl",
  "qiao-desktop/stage-upload.json",
  "qiao-desktop/cloud-packs.json",
  // 开发版、测试包留的记录（聊天原文、截图也在里面）：只留在本机。
  "qiao-desktop/debug",
];
/** 文件名规则：Qiao 自己的数据里跳过（锁、SQLite 的日志文件，库本身另拍快照）。工作文件夹里不用这条，用户的 yarn.lock 之类照拷。 */
const SKIP_NAMES = [/\.lock$/, /\.sqlite-(wal|shm|journal)$/, /^\.DS_Store$/];
/** 工作文件夹里只跳过系统留的垃圾。 */
const SKIP_WORK_NAMES = [/^\.DS_Store$/];
const lastPart = (rel) => rel.split("/").at(-1);

/**
 * 相对 dsh home 的一个路径要不要跳过。
 * @param rel - 用 / 分隔的相对路径。
 * @param options.files - 是否带工作文件：不带时团队文件夹 `bot/workspace` 里的东西跳过（文件夹本身保留）。
 */
export function skipped(rel, { files = true } = {}) {
  if (rel === "bot/secrets.json" || rel.startsWith("bot/secrets.json.")) return true;
  if (SKIP_PATHS.some((path) => rel === path || rel.startsWith(`${path}/`))) return true;
  if (rel.startsWith("bot/workspace/")) return !files || SKIP_WORK_NAMES.some((pattern) => pattern.test(lastPart(rel)));
  return SKIP_NAMES.some((pattern) => pattern.test(lastPart(rel)));
}

// ── 路径 ───────────────────────────────────────────────────────────────────

/**
 * Qiao 自己建的工作文件夹的根：工作区列表里形如 `…/qiao/[<账号 id>/]<工作区 id>/<叶子>` 的路径的上一级（「文稿/qiao/<工作区 id>」）。
 * @param workspacePaths - dsh 工作区列表里的路径。
 */
export function qiaoRoots(workspacePaths, orgId) {
  const roots = new Set();
  for (const path of workspacePaths) {
    if (typeof path !== "string" || !isAbsolute(path)) continue;
    const parent = dirname(path);
    // 文稿/qiao/<工作区 id>，或按账号分的 文稿/qiao/<账号 id>/<工作区 id>（dsh-qiao-account qiaoDefaultDirectory）。
    if (basename(parent) === orgId && (basename(dirname(parent)) === QIAO_DIR || basename(dirname(dirname(parent))) === QIAO_DIR)) roots.add(parent);
  }
  return [...roots];
}

/** `inner` 在 `outer` 里面（或就是它）。 */
export function within(outer, inner) {
  const rel = relative(outer, inner);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * 旧电脑的路径 → 这台电脑的：用户目录下的按相对位置搬到这台的用户目录下，其他原样。
 */
export function mapUnderHome(path, oldHome, newHome) {
  return within(oldHome, path) ? join(newHome, relative(oldHome, path)) : path;
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * 文字里的路径前缀替换：长的先换；只换完整的路径段（后面是分隔符、引号或结尾），`/Users/bob` 不会换掉 `/Users/bobby`。
 * JSON 里转义过的写法（Windows 的反斜杠）一起换。
 * @param pairs - `[旧, 新]`，相同的会被忽略。
 * @returns `(text) => text`；没有要换的时为 null。
 */
export function pathRewriter(pairs) {
  const forms = [];
  for (const [from, to] of pairs) {
    if (typeof from !== "string" || typeof to !== "string" || from === "" || from === to) continue;
    forms.push([from, to]);
    const escapedFrom = JSON.stringify(from).slice(1, -1);
    if (escapedFrom !== from) forms.push([escapedFrom, JSON.stringify(to).slice(1, -1)]);
  }
  if (forms.length === 0) return null;
  forms.sort((a, b) => b[0].length - a[0].length);
  const table = new Map(forms);
  const pattern = new RegExp(`(${forms.map(([from]) => escapeRegExp(from)).join("|")})(?=[/\\\\"'\\s]|$)`, "gm");
  return (text) => text.replace(pattern, (match) => table.get(match) ?? match);
}

/**
 * dsh 会话存储里项目目录的名字：与 dsh-session-persistence-jsonl 的 projectKey 逐字相同
 * （dsh-compat 测试盯着它）。恢复后会话按新的 cwd 重新归位要用。
 */
export function projectKey(cwd) {
  if (cwd.length === 0) throw new Error("cannot encode an empty project path");
  let readable = "";
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === "/" || ch === "\\" || ch === ":") {
      if (!separatorRun) readable += "-";
      separatorRun = true;
    } else if (ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += "~" + code.toString(16).toUpperCase().padStart(4, "0");
      separatorRun = false;
    }
  }
  return `--${(readable.replace(/^-+/, "") || "root").slice(0, 251)}--`;
}

// ── 读 home 里的东西 ────────────────────────────────────────────────────────

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

/** dsh 工作区列表里的路径（storages/workspace.json）。 */
export async function workspacePaths(home) {
  const registry = await readJson(join(home, "storages", "workspace.json"));
  const table = registry?.tables?.workspaces;
  if (table === null || typeof table !== "object") return [];
  return Object.values(table).map((entry) => entry?.path).filter((path) => typeof path === "string");
}

/** Bot 团队的密钥名（不含值）。 */
export async function secretNames(home) {
  const file = await readJson(join(home, "bot", "secrets.json"));
  const list = Array.isArray(file) ? file : Array.isArray(file?.secrets) ? file.secrets : file && typeof file === "object" ? Object.values(file) : [];
  return list.map((entry) => entry?.name).filter((name) => typeof name === "string" && name !== "").sort();
}

/** dsh 凭据文件里 refs 一节的名字（不含值）：模型服务的 Key。Qiao 自己登录用的不算。 */
export async function modelKeyNames(home) {
  const text = await readFile(join(home, ".credentials.yaml"), "utf8").catch(() => "");
  const refs = /^refs:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m.exec(text)?.[1] ?? "";
  return [...refs.matchAll(/^ {2}["']?([A-Za-z_][A-Za-z0-9_]*)["']?:/gm)].map((match) => match[1]).filter((name) => !/^KB_/.test(name)).sort();
}

// ── 用户自己做的工作台 ─────────────────────────────────────────────────────

const WORKBENCH_ID = /^[a-z][a-z0-9-]{0,63}$/;
/** `<工作台目录>/user/` 下的每一个：`[{ id, path, entries }]`。没有工作台目录（单独跑 dsh）时为空。 */
async function userWorkbenches(workbenchDir) {
  if (typeof workbenchDir !== "string" || workbenchDir === "") return [];
  const root = join(workbenchDir, "user");
  const out = [];
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !WORKBENCH_ID.test(entry.name)) continue;
    const path = join(root, entry.name);
    const entries = await walk(path, (rel) => !SKIP_WORK_NAMES.some((pattern) => pattern.test(lastPart(rel))));
    if (entries.some((file) => file.rel === "workbench.json")) out.push({ id: entry.name, path, entries });
  }
  return out;
}
/** 两个文件夹里的文件一模一样。 */
async function sameFolder(a, b) {
  const files = async (root) => new Map((await walk(root, (rel) => !SKIP_WORK_NAMES.some((pattern) => pattern.test(lastPart(rel))))).filter((entry) => !entry.directory).map((entry) => [entry.rel, entry]));
  const [left, right] = await Promise.all([files(a), files(b)]);
  if (left.size !== right.size) return false;
  for (const [rel, entry] of left) {
    const other = right.get(rel);
    if (other === undefined || other.size !== entry.size || !(await readFile(entry.path)).equals(await readFile(other.path))) return false;
  }
  return true;
}

// ── 两部分：Agent 与 Bot ───────────────────────────────────────────────────

export const PARTS = ["agent", "bot"];

/** 清单里的部分；旧备份（没有 parts）两部分都有。 */
export function partsOf(manifest) {
  const list = Array.isArray(manifest?.parts) ? manifest.parts.filter((part) => PARTS.includes(part)) : PARTS;
  return { agent: list.includes("agent"), bot: list.includes("bot") };
}

/** home 里的会话目录：`{ rel, id, cwd, parent }`。 */
export async function sessionIndex(home) {
  const out = [];
  const root = join(home, "sessions");
  for (const project of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!project.isDirectory()) continue;
    for (const session of await readdir(join(root, project.name), { withFileTypes: true }).catch(() => [])) {
      if (!session.isDirectory()) continue;
      const header = await sessionHeader(join(root, project.name, session.name));
      out.push({
        rel: `sessions/${project.name}/${session.name}`,
        id: typeof header?.id === "string" ? header.id : session.name,
        cwd: typeof header?.cwd === "string" ? header.cwd : null,
        parent: typeof header?.parentSession === "string" ? header.parentSession : null
      });
    }
  }
  return out;
}

/**
 * 把 home 里的会话和工作区分成 Agent / Bot 两部分。团队工作区：bot/state.json 的 workspaceId（退而用 qiao-ui.json 的
 * hide.workspaceId）。一个会话：在 hide.sessionIds 里或登记在团队工作区下 → Bot；登记在别的工作区 → Agent；没登记的
 * （子 Agent 会话）跟它的上级走，再不行按 cwd 是否在团队文件夹里。
 * @returns `{ registry, teamId, sessions: [{ rel, id, part, … }], workspaceParts: { [工作区 id]: part } }`
 */
export async function classify(home) {
  const registry = await readJson(join(home, "storages", "workspace.json"));
  const table = registry?.tables?.workspaces && typeof registry.tables.workspaces === "object" ? registry.tables.workspaces : {};
  const state = await readJson(join(home, "bot", "state.json"));
  const prefs = await readJson(join(home, "bot", "qiao-ui.json"));
  const teamId = typeof state?.workspaceId === "string" ? state.workspaceId : typeof prefs?.hide?.workspaceId === "string" ? prefs.hide.workspaceId : null;
  const teamPath = teamId !== null && typeof table[teamId]?.path === "string" ? table[teamId].path : join(home, "bot", "workspace");
  const botIds = new Set(Array.isArray(prefs?.hide?.sessionIds) ? prefs.hide.sessionIds.filter((id) => typeof id === "string") : []);
  const workspaceOf = new Map();
  for (const [id, entry] of Object.entries(table)) for (const sessionId of Array.isArray(entry?.sessionIds) ? entry.sessionIds : []) workspaceOf.set(sessionId, id);
  const sessions = await sessionIndex(home);
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const own = (session) => {
    if (botIds.has(session.id)) return "bot";
    const workspace = workspaceOf.get(session.id);
    if (workspace !== undefined) return workspace === teamId ? "bot" : "agent";
    return null;
  };
  const partOf = (session) => {
    const seen = new Set();
    for (let at = session; at !== undefined && !seen.has(at.id); at = at.parent ? byId.get(at.parent) : undefined) {
      seen.add(at.id);
      const part = own(at);
      if (part !== null) return part;
    }
    return session.cwd !== null && within(teamPath, session.cwd) ? "bot" : "agent";
  };
  for (const session of sessions) session.part = partOf(session);
  const workspaceParts = Object.fromEntries(Object.keys(table).map((id) => [id, id === teamId ? "bot" : "agent"]));
  return { registry, teamId, sessions, workspaceParts };
}

/** qiao-kb 里每个会话一个文件（session-<id>.json）：文件名 → 会话 id。 */
const kbSessionId = (rel) => /^qiao-kb\/(.+)\.json$/.exec(rel)?.[1] ?? null;

/** 目录里所有文件（递归，不跟符号链接），带相对路径（/ 分隔）、大小、修改时间。 */
export async function walk(root, keep = () => true) {
  const out = [];
  const visit = async (dir, prefix) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      if (!keep(rel, entry.isDirectory())) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push({ rel, path, directory: true });
        await visit(path, rel);
      } else if (entry.isFile()) {
        const info = await stat(path).catch(() => null);
        if (info) out.push({ rel, path, size: info.size, mtime: info.mtimeMs });
      }
    }
  };
  await visit(root, "");
  return out;
}

const totalSize = (entries) => entries.reduce((sum, entry) => sum + (entry.size ?? 0), 0);

/**
 * 备份前给界面看的，按部分分开算：
 * - `agent`：Agent 会话（会话日志、附件、知识库会话状态）、Agent 的工作文件（「文稿/qiao/<工作区>」）；
 * - `bot`：Bot 团队（bot/ 目录：团队状态、记忆、头像、用量与聊天索引的数据库……）加 Bot 会话，团队文件夹里的工作文件；
 * - `otherBytes`：共用的设置（模型选择、profile 配置等），只在两部分都选时备份。
 */
export async function backupInfo({ home, orgId, workbenchDir = "" }) {
  const entries = await walk(home, (rel) => !skipped(rel, { files: true }));
  const { sessions } = await classify(home);
  const partOfRel = new Map(sessions.map((session) => [session.rel, session.part]));
  const partOfId = new Map(sessions.map((session) => [session.id, session.part]));
  const sizes = { agent: { dataBytes: 0, filesBytes: 0, sessions: 0 }, bot: { dataBytes: 0, filesBytes: 0, sessions: 0 } };
  let otherBytes = 0;
  for (const session of sessions) sizes[session.part].sessions++;
  for (const entry of entries) {
    if (entry.directory) continue;
    if (entry.rel.startsWith("bot/workspace/")) {
      sizes.bot.filesBytes += entry.size;
      continue;
    }
    if (entry.rel.startsWith("bot/")) {
      sizes.bot.dataBytes += entry.size;
      continue;
    }
    const sessionDir = entry.rel.startsWith("sessions/") ? entry.rel.split("/").slice(0, 3).join("/") : null;
    const part = sessionDir !== null ? partOfRel.get(sessionDir) : kbSessionId(entry.rel) !== null ? partOfId.get(kbSessionId(entry.rel)) : undefined;
    if (part !== undefined) sizes[part].dataBytes += entry.size;
    else otherBytes += entry.size;
  }
  for (const root of qiaoRoots(await workspacePaths(home), orgId).filter((root) => !within(home, root))) sizes.agent.filesBytes += totalSize(await walk(root));
  for (const bench of await userWorkbenches(workbenchDir)) otherBytes += totalSize(bench.entries);
  return { orgId, agent: sizes.agent, bot: sizes.bot, otherBytes };
}

// ── 备份 ───────────────────────────────────────────────────────────────────

/** 正在写的 SQLite 拍一份一致的快照；拍不了（库被锁、没有 node:sqlite）时返回 null，照原样拷文件。 */
async function sqliteSnapshot(path, scratch) {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const target = join(scratch, `${Math.random().toString(36).slice(2)}.sqlite`);
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
    } finally {
      db.close();
    }
    return target;
  } catch {
    return null;
  }
}

/**
 * 写一份备份到 `out`（gzip 流）。tar 里：`manifest.json`、`home/…`、`files/<序号>/…`、`files/workbench/<id>/…`。
 * @param options.home - dsh home；options.orgId / workspace - 工作区；options.files - 是否带工作文件。
 */
export async function writeBackup(out, { home, orgId, workbenchDir = "", workspace = null, files = true, parts = { agent: true, bot: true }, qiaoVersion = null, now = Date.now() }) {
  if (!parts.agent && !parts.bot) throw new BackupError(400, "nothing_selected", "Choose Agent sessions, the Bot team, or both.");
  const tar = createTarWriter(out);
  const whole = parts.agent && parts.bot;
  const { sessions, teamId } = await classify(home);
  const chosenDirs = new Set(sessions.filter((session) => parts[session.part]).map((session) => session.rel));
  const chosenIds = new Set(sessions.filter((session) => parts[session.part]).map((session) => session.id));
  // 只备份一部分时：那一部分的东西，加上工作区列表（恢复时按它合并）；共用的设置不带。
  const keep = (rel) => {
    if (skipped(rel, { files })) return false;
    if (whole) return true;
    if (rel === "bot" || rel.startsWith("bot/")) return parts.bot;
    if (rel === "sessions" || /^sessions\/[^/]+$/.test(rel)) return true;
    if (rel.startsWith("sessions/")) return chosenDirs.has(rel.split("/").slice(0, 3).join("/"));
    if (rel === "qiao-kb") return true;
    if (rel.startsWith("qiao-kb/")) return chosenIds.has(kbSessionId(rel));
    return rel === "storages" || rel === "storages/workspace.json";
  };
  const roots = files && parts.agent ? qiaoRoots(await workspacePaths(home), orgId).filter((root) => !within(home, root)) : [];
  const benches = whole ? await userWorkbenches(workbenchDir) : [];
  const manifest = {
    format: FORMAT,
    version: VERSION,
    createdAt: new Date(now).toISOString(),
    qiaoVersion,
    orgId,
    workspace,
    platform: process.platform,
    paths: { home: homedir(), dshHome: home },
    parts: PARTS.filter((part) => parts[part]),
    teamWorkspaceId: teamId,
    includesFiles: files,
    files: roots.map((path, index) => ({ index, path })),
    workbenches: benches.map((bench) => bench.id),
    secrets: parts.bot ? await secretNames(home) : [],
    modelKeys: whole ? await modelKeyNames(home) : []
  };
  await tar.buffer("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2)), now);
  const scratch = join(tmpdir(), `qiao-backup-${process.pid}-${now}`);
  await mkdir(scratch, { recursive: true });
  try {
    await tar.directory("home/", now);
    for (const entry of await walk(home, keep)) {
      const name = `home/${entry.rel}`;
      if (entry.directory) {
        await tar.directory(name, now);
        continue;
      }
      if (entry.rel.endsWith(".sqlite") && !entry.rel.startsWith("bot/workspace/")) {
        const snapshot = await sqliteSnapshot(entry.path, scratch);
        if (snapshot) {
          const info = await stat(snapshot);
          await tar.file(name, snapshot, info.size, entry.mtime);
          await rm(snapshot, { force: true });
          continue;
        }
      }
      await tar.file(name, entry.path, entry.size, entry.mtime);
    }
    for (const [index, root] of roots.entries()) {
      await tar.directory(`files/${index}/`, now);
      for (const entry of await walk(root, (rel) => !SKIP_WORK_NAMES.some((pattern) => pattern.test(lastPart(rel))))) {
        if (entry.directory) await tar.directory(`files/${index}/${entry.rel}`, now);
        else await tar.file(`files/${index}/${entry.rel}`, entry.path, entry.size, entry.mtime);
      }
    }
    for (const bench of benches) {
      await tar.directory(`files/workbench/${bench.id}/`, now);
      for (const entry of bench.entries) {
        if (entry.directory) await tar.directory(`files/workbench/${bench.id}/${entry.rel}`, now);
        else await tar.file(`files/workbench/${bench.id}/${entry.rel}`, entry.path, entry.size, entry.mtime);
      }
    }
    await tar.finish();
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  return manifest;
}

// ── 恢复：解开、改路径、归位 ────────────────────────────────────────────────

/** tar 里的名字 → 暂存目录里的路径；`..`、绝对路径之类一律拒绝。 */
export function safeTarget(base, name) {
  const clean = name.replace(/\/+$/, "");
  if (clean === "" || clean.split("/").some((part) => part === ".." || part === "") || isAbsolute(clean) || /^[A-Za-z]:/.test(clean) || clean.includes("\\")) return null;
  const target = resolve(base, ...clean.split("/"));
  return within(base, target) && target !== base ? target : null;
}

/** 解开上传的备份到 `dir`；返回清单。 */
export async function extractBackup(input, dir) {
  let manifest = null;
  await readTar(input.pipe(createGunzip()), async ({ name, type }) => {
    if (name === "manifest.json" && type === "file") {
      const parts = [];
      const { Writable } = await import("node:stream");
      return new Writable({
        write(chunk, _encoding, done) {
          parts.push(chunk);
          done();
        },
        final(done) {
          try {
            manifest = JSON.parse(Buffer.concat(parts).toString("utf8"));
          } catch {
            manifest = null;
          }
          done();
        }
      });
    }
    if (!(name.startsWith("home/") || name.startsWith("files/"))) return null;
    const target = safeTarget(dir, name);
    if (target === null) throw new BackupError(400, "bad_backup", `Unsafe path in the backup: ${name}`);
    if (type === "directory") {
      await mkdir(target, { recursive: true });
      return null;
    }
    await mkdir(dirname(target), { recursive: true });
    return createWriteStream(target);
  });
  return manifest;
}

/** 清单能不能用在这个工作区。 */
export function checkManifest(manifest, orgId) {
  if (manifest === null || typeof manifest !== "object" || manifest.format !== FORMAT) {
    throw new BackupError(400, "not_a_backup", "This file is not a Qiao backup.");
  }
  if (manifest.version !== VERSION) {
    throw new BackupError(400, "unsupported_version", `This backup was made by a different version of Qiao (format ${manifest.version}).`, { version: manifest.version });
  }
  if (!ORG_ID.test(String(manifest.orgId ?? "")) || manifest.orgId !== orgId) {
    throw new BackupError(409, "other_workspace", "This backup belongs to another workspace.", { workspace: manifest.workspace ?? null, orgId: manifest.orgId ?? null });
  }
}

const TEXT_FILE = /\.(json|jsonl|ya?ml|md|txt)$/i;
const ZSTD_MAGIC = 0xfd2fb528;

/**
 * dsh 的会话日志是一串独立的 zstd 帧（头一帧，之后每批事件追加一帧，帧带校验和）；Node 的 zstd 解码只认第一帧，
 * 所以要先按帧结构切开。与 dsh-session-persistence-jsonl 的 scanZstdFrames 同一套规则（dsh-compat 盯着它）。
 * @returns `{ frames: [{ start, end }], tornStart }`：完整的帧，和最后一帧没写完时它的起点。
 */
export function zstdFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    const start = offset;
    if (buffer.length - offset < 5) return { frames, tornStart: start };
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) throw new Error(`not a Zstandard frame at byte ${offset}`);
    offset += 4;
    const descriptor = buffer.readUInt8(offset);
    offset += 1;
    const contentSizeFlag = descriptor >>> 6;
    const singleSegment = (descriptor & 32) !== 0;
    const checksum = (descriptor & 4) !== 0;
    const dictionaryFlag = descriptor & 3;
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
    const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
    offset += (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
    if (offset > buffer.length) return { frames, tornStart: start };
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start };
      const blockHeader = buffer.readUIntLE(offset, 3);
      offset += 3;
      const blockType = (blockHeader >>> 1) & 3;
      if (blockType === 3) throw new Error(`reserved Zstandard block type at byte ${offset - 3}`);
      const payload = blockType === 1 ? 1 : blockHeader >>> 3;
      if (buffer.length - offset < payload) return { frames, tornStart: start };
      offset += payload;
      if ((blockHeader & 1) !== 0) break;
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start };
      offset += 4;
    }
    frames.push({ start, end: offset });
  }
  return { frames };
}

/** 会话日志逐帧解开（不含没写完的尾巴）。 */
export function zstdLogText(buffer) {
  return zstdFrames(buffer).frames.map(({ start, end }) => zstdDecompressSync(buffer.subarray(start, end)).toString("utf8")).join("");
}

/**
 * 逐帧改写会话日志里的路径：改了的帧重新压（带校验和，同 dsh），没改的帧和没写完的尾巴原样保留，帧的边界不变。
 * @returns 新的内容；没有要改的时为 null。
 */
export function rewriteZstdLog(buffer, rewrite) {
  const { frames, tornStart } = zstdFrames(buffer);
  const parts = [];
  let changed = false;
  for (const { start, end } of frames) {
    const raw = buffer.subarray(start, end);
    const text = zstdDecompressSync(raw).toString("utf8");
    const next = rewrite(text);
    if (next === text) {
      parts.push(raw);
      continue;
    }
    changed = true;
    parts.push(zstdCompressSync(Buffer.from(next, "utf8"), { params: { [constants.ZSTD_c_checksumFlag]: 1 } }));
  }
  if (tornStart !== undefined) parts.push(buffer.subarray(tornStart));
  return changed ? Buffer.concat(parts) : null;
}

/**
 * 暂存的 home 里把旧路径换成新的：文本文件直接换，zstd 压缩的会话日志解开换完再压；然后每个会话按日志头里的 cwd
 * 挪到 `sessions/<projectKey(cwd)>/` 下。
 * @returns 改过的文件数。
 */
export async function rewriteHome(stagedHome, rewrite) {
  let changed = 0;
  if (rewrite) {
    for (const entry of await walk(stagedHome)) {
      if (entry.directory) continue;
      if (entry.rel.endsWith(".jsonl.zstd")) {
        let next = null;
        try {
          next = rewriteZstdLog(await readFile(entry.path), rewrite);
        } catch {
          // 读不懂的日志原样留着，dsh 打开时自己判断。
          continue;
        }
        if (next !== null) {
          await writeFile(entry.path, next);
          changed++;
        }
      } else if (TEXT_FILE.test(entry.rel) && entry.size < 64 * 1024 * 1024) {
        const text = await readFile(entry.path, "utf8");
        const next = rewrite(text);
        if (next !== text) {
          await writeFile(entry.path, next);
          changed++;
        }
      }
    }
  }
  await rehomeSessions(join(stagedHome, "sessions"));
  return changed;
}

/** 会话日志的头一行（会话的 id 与 cwd）。 */
async function sessionHeader(dir) {
  const files = await readdir(dir).catch(() => []);
  const log = files.find((name) => /^session\.v\d+\.jsonl(\.zstd)?$/.test(name));
  if (!log) return null;
  try {
    const raw = await readFile(join(dir, log));
    const text = log.endsWith(".zstd") ? zstdLogText(raw.subarray(0, zstdFrames(raw).frames[0]?.end ?? 0)) : raw.toString("utf8");
    return JSON.parse(text.slice(0, text.indexOf("\n") >= 0 ? text.indexOf("\n") : undefined));
  } catch {
    return null;
  }
}

/** 每个会话目录挪到它的 cwd 对应的项目目录下（cwd 没变的不动）。 */
export async function rehomeSessions(root) {
  const projects = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const project of projects) {
    if (!project.isDirectory() || project.name === "_no-cwd") continue;
    const projectPath = join(root, project.name);
    for (const session of await readdir(projectPath, { withFileTypes: true }).catch(() => [])) {
      if (!session.isDirectory()) continue;
      const header = await sessionHeader(join(projectPath, session.name));
      if (typeof header?.cwd !== "string" || header.cwd === "") continue;
      const key = projectKey(header.cwd);
      if (key === project.name) continue;
      await mkdir(join(root, key), { recursive: true });
      await rename(join(projectPath, session.name), join(root, key, session.name));
    }
    if ((await readdir(projectPath).catch(() => [null])).length === 0) await rm(projectPath, { recursive: true, force: true });
  }
}

/**
 * 只含一部分的备份：外壳换上时怎么合并（restore.go applyMerge）。
 * - `incoming`：暂存 home 里要放进来的相对路径（`bot`、会话目录、qiao-kb 的会话文件）；
 * - `replace`：这台电脑上那一部分现在的相对路径，先挪进归档；
 * - `registry`：工作区列表的改动，外壳在重启那一刻对着当时的列表做：去掉这一部分的会话和工作区（还装着另一部分会话的
 *   工作区留下），加上备份里的（同一个 id 或同一个路径的工作区合并会话列表）。
 */
export async function mergePlan(home, stagedHome, manifest, parts) {
  const target = await classify(home);
  const incomingSessions = await sessionIndex(stagedHome);
  const incomingIds = new Set(incomingSessions.map((session) => session.id));
  const incoming = [];
  if (parts.bot && (await stat(join(stagedHome, "bot")).catch(() => null))?.isDirectory()) incoming.push("bot");
  incoming.push(...incomingSessions.map((session) => session.rel));
  for (const name of await readdir(join(stagedHome, "qiao-kb")).catch(() => [])) incoming.push(`qiao-kb/${name}`);
  const replaced = target.sessions.filter((session) => parts[session.part]);
  const replacedIds = new Set(replaced.map((session) => session.id));
  const replace = [...(parts.bot ? ["bot"] : []), ...replaced.map((session) => session.rel)];
  for (const name of await readdir(join(home, "qiao-kb")).catch(() => [])) {
    if (replacedIds.has(name.replace(/\.json$/, ""))) replace.push(`qiao-kb/${name}`);
  }
  const backupRegistry = await readJson(join(stagedHome, "storages", "workspace.json"));
  const table = backupRegistry?.tables?.workspaces && typeof backupRegistry.tables.workspaces === "object" ? backupRegistry.tables.workspaces : {};
  const teamId = typeof manifest.teamWorkspaceId === "string" ? manifest.teamWorkspaceId : null;
  const addWorkspaces = {};
  for (const [id, entry] of Object.entries(table)) {
    const sessionIds = (Array.isArray(entry?.sessionIds) ? entry.sessionIds : []).filter((sessionId) => incomingIds.has(sessionId));
    if (parts[id === teamId ? "bot" : "agent"] || sessionIds.length > 0) addWorkspaces[id] = { ...entry, sessionIds };
  }
  const global = backupRegistry?.global ?? {};
  const onlyIncoming = (list) => (Array.isArray(list) ? list : []).filter((id) => incomingIds.has(id));
  return {
    incoming,
    replace,
    registry: {
      removeWorkspaceIds: Object.entries(target.workspaceParts).filter(([, part]) => parts[part]).map(([id]) => id),
      removeSessionIds: [...replacedIds],
      addWorkspaces,
      workspaceOrder: (Array.isArray(global.workspaceIds) ? global.workspaceIds : []).filter((id) => id in addWorkspaces),
      archivedSessionIds: onlyIncoming(global.archivedSessionIds),
      pinnedSessionIds: onlyIncoming(global.pinnedSessionIds)
    }
  };
}

/**
 * 把上传的备份暂存好，等外壳下次拉起 dsh 前换上。
 * @param input - 上传的 gzip 流。
 * @returns 给界面的摘要：备份的时间与工作区、要重填的密钥、这台电脑上不存在的工作区文件夹。
 */
export async function stageRestore(input, { home, orgId, workbenchDir = "" }) {
  const tmp = `${home}${TMP_SUFFIX}`;
  const ready = `${home}${RESTORE_DIR_SUFFIX}`;
  await rm(tmp, { recursive: true, force: true });
  await mkdir(tmp, { recursive: true });
  try {
    const manifest = await extractBackup(input, tmp);
    checkManifest(manifest, orgId);
    const stagedHome = join(tmp, "home");
    await mkdir(stagedHome, { recursive: true });
    const oldHome = String(manifest.paths?.home ?? "");
    const newHome = homedir();
    const files = Array.isArray(manifest.files) ? manifest.files : [];
    const moves = [];
    const pairs = [[String(manifest.paths?.dshHome ?? ""), home]];
    for (const entry of files) {
      if (!Number.isInteger(entry?.index) || typeof entry.path !== "string") continue;
      const target = mapUnderHome(entry.path, oldHome, newHome);
      pairs.push([entry.path, target]);
      const from = join(tmp, "files", String(entry.index));
      if ((await lstat(from).catch(() => null))?.isDirectory()) moves.push({ from: join("files", String(entry.index)), to: target });
    }
    for (const id of workbenchDir === "" || !Array.isArray(manifest.workbenches) ? [] : manifest.workbenches) {
      if (typeof id !== "string" || !WORKBENCH_ID.test(id)) continue;
      const from = join(tmp, "files", "workbench", id);
      const to = join(workbenchDir, "user", id);
      // 这台电脑上已经有一模一样的（自带的示例多半是）：不用换，免得每恢复一次多一份旧的。
      if ((await lstat(from).catch(() => null))?.isDirectory() && !(await sameFolder(from, to))) moves.push({ from: join("files", "workbench", id), to });
    }
    pairs.push([oldHome, newHome]);
    await rewriteHome(stagedHome, pathRewriter(pairs));
    const parts = partsOf(manifest);
    const whole = parts.agent && parts.bot;
    const merge = whole ? null : await mergePlan(home, stagedHome, manifest, parts);
    // 恢复后工作区列表里在这台电脑上找不到的文件夹（用户自己的项目文件夹），告诉用户。
    const missing = [];
    const restoredPaths = merge === null ? await workspacePaths(stagedHome) : Object.values(merge.registry.addWorkspaces).map((entry) => entry?.path).filter((path) => typeof path === "string");
    for (const path of restoredPaths) {
      if (within(home, path) || moves.some((move) => within(move.to, path))) continue;
      if (!(await stat(path).catch(() => null))) missing.push(path);
    }
    const summary = {
      parts: PARTS.filter((part) => parts[part]),
      backupCreatedAt: manifest.createdAt ?? null,
      workspace: manifest.workspace ?? null,
      includesFiles: manifest.includesFiles === true,
      // 这台电脑的密钥、IM 绑定会留着（外壳 keepLocalOnly）：只提示这里没有的。
      secrets: await (async () => {
        const here = new Set(await secretNames(home));
        return (Array.isArray(manifest.secrets) ? manifest.secrets : []).filter((name) => typeof name === "string" && !here.has(name));
      })(),
      // 模型服务的 Key 也不在备份里：这台电脑上没有的，恢复后要重填（界面上只说一句，不列名字）。
      modelKeysMissing: await (async () => {
        const here = new Set(await modelKeyNames(home));
        return (Array.isArray(manifest.modelKeys) ? manifest.modelKeys : []).some((name) => typeof name === "string" && !here.has(name));
      })(),
      imKept: (await stat(join(home, "integrations")).catch(() => null))?.isDirectory() === true,
      missingFolders: missing
    };
    const plan = { version: 1, mode: whole ? "replace" : "merge", stagedAt: new Date().toISOString(), moves, ...(merge ?? {}), ...summary };
    await writeFile(join(tmp, "restore.json"), JSON.stringify(plan, null, 2));
    await rm(ready, { recursive: true, force: true });
    await rename(tmp, ready);
    return summary;
  } catch (error) {
    await rm(tmp, { recursive: true, force: true });
    throw error;
  }
}

/** 已暂存、等重启换上的恢复；没有时为 null。 */
export async function pendingRestore(home) {
  const plan = await readJson(join(`${home}${RESTORE_DIR_SUFFIX}`, "restore.json"));
  if (plan === null) return null;
  const { moves: _moves, incoming: _incoming, replace: _replace, registry: _registry, ...summary } = plan;
  return summary;
}

/** 取消暂存的恢复。 */
export async function cancelRestore(home) {
  await rm(`${home}${RESTORE_DIR_SUFFIX}`, { recursive: true, force: true });
}

/** 外壳换上恢复后在新 home 里留的记号（applyStagedRestore 写）：界面提示一次「已从备份恢复」，旧数据放在哪。 */
export async function restoredNotice(home) {
  return readJson(join(home, ".qiao-restored.json"));
}

export async function dismissRestoredNotice(home) {
  await rm(join(home, ".qiao-restored.json"), { force: true });
}

export { sep };

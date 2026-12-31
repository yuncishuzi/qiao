/**
 * 个人工作区的本地内容带到团队（个人内容带到团队设计稿 §5）：同一台电脑上，把个人工作区的 dsh home 复制一份给团队。
 *
 * 和恢复备份走同一条路（lib/backup.js）：这里把个人工作区的 home 复制到团队 home 旁边的暂存目录
 * `<团队 home>.restore/home/`，把路径里的个人 home 换成团队 home（会话目录按新路径归位，压缩的会话日志也换），写
 * `restore.json`（`mode: "import"`）；外壳下次拉起团队的 dsh 之前（dshd.go launchOnce → applyStagedRestore → applyImport）
 * 把团队里还没有的东西放进去，工作区列表只加不减。复制期间个人工作区的东西不改；唯一改个人工作区的是「IM 绑定移到团队」，
 * 也由外壳在换入那一刻做（那时个人工作区的 dsh 已经停了）。
 *
 * 类别（D8，按类别勾选）：
 * - `bot`：Bot 团队（`bot/`）、Bot 会话、群聊记录（`integrations/dsh-im/`）。整个团队只带一次（2026-11-14 用户选定）：
 *   团队里没有 Bot 团队 → 带过去；有但从没用过（没有一条 Bot 会话，第一次打开时自动建的）→ 换成个人的，原来的挪进归档；
 *   用过 → 这一类跳过。
 * - `sessions`：Agent 会话、它们的知识库会话状态（`qiao-kb/`）和工作区列表里的工作区。
 * - `skills`：`skills/`、`skills-disabled/` 下的每个技能，同名跳过。
 * - `extensions`：dsh 的 profile（模型、MCP 等扩展配置）与密钥文件（`.credentials.yaml`）。同一台电脑，原样复制。
 * - `connectors`：`qiao-connectors/`（只存身份标识，凭证在各 CLI 自己的钥匙串里）。
 * - `prefs`：其余的本机设置文件。按排除清单复制：dsh 和插件以后新加的文件默认会跟过去。
 * - IM 绑定（D5）：`move` 把各平台的配置（`integrations/dsh-<平台>/`）带给团队，个人工作区那份挪到
 *   `integrations.moved/`，个人工作区不再连接；`keep` 不带。只在 Bot 团队带过去时才移。
 *
 * 不复制：设备身份与远程信任（`remote/`）、锁文件、进行中的状态（`bot/inflight.json`）、SQLite 的 -wal / -shm（库本身用
 * `VACUUM INTO` 拍一份一致的快照）、可以重建的缓存、恢复留下的记号、盯消息的记录（个人的联系人不带到团队）。
 */
import { randomUUID } from "node:crypto";
import { copyFile, link, mkdir, readFile, readdir, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { BackupError, classify, pathRewriter, rewriteHome, sessionIndex, walk, within } from "./backup.js";

export const IMPORT_CATEGORIES = ["bot", "sessions", "skills", "extensions", "connectors", "prefs"];
const RESTORE_DIR = ".restore";
const TMP_DIR = ".import.tmp";
/** 与外壳（workspace.go）同一口径。 */
const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** 相对 home 的路径（/ 分隔）整个不复制。 */
const SKIP_PATHS = [
  "remote", "bot/inflight.json", "storages/session_projcache", "storages/workspace.json", ".qiao-restored.json", "qiao-import.json", "integrations.moved", ".qiao-owner",
  // 盯消息记下的人和聊天是个人那边的。
  "qiao-desktop/inbox.json",
  // 开发版、测试包留的记录，里面有个人那边客户的聊天。
  "qiao-desktop/debug",
  // 快捷输入记着的那个会话是个人的：带过去的话，团队里会接着它说，停着的事也接着来。团队里从新会话开始。
  "qiao-desktop/quick-session.json",
  // 软件说明书：照个人那边的窗口记的，团队里自己重新看。
  "qiao-desktop/software-manual.json",
];
const SKIP_NAMES = [/\.lock$/, /\.sqlite-(wal|shm|journal)$/, /^\.DS_Store$/];

export function importSkipped(rel) {
  if (SKIP_PATHS.some((path) => rel === path || rel.startsWith(`${path}/`))) return true;
  const name = rel.split("/").at(-1);
  return SKIP_NAMES.some((pattern) => pattern.test(name));
}

/** IM 平台的配置目录（`integrations/dsh-<平台>`，不含共用的 `dsh-im`）。 */
/**
 * dsh 首次使用自动建的项目的标题（dsh-api-workspace-controller DEFAULT_WORKSPACE_DIRECTORY）。界面按这个标题显示成
 * 本地化的「默认工作区」，所以个人工作区的那个带进团队时要换个标题，不然和团队自己的默认项目同名。
 */
const DEFAULT_WORKSPACE_TITLE = "default-workspace";
/** 客户端没给标题时用的。 */
const PERSONAL_DEFAULT_TITLE = "默认工作区（个人）";

const isImPlatform = (rel) => /^integrations\/dsh-[^/]+$/.test(rel) && rel !== "integrations/dsh-im";

/**
 * 一个路径属于哪一类、作为哪个「单元」放进团队（单元整体判断团队里有没有，有就跳过）。
 * @returns `{ category, unit }`；`category` 为 `im` 的是 IM 平台配置。
 */
export function unitOf(rel, sessionParts) {
  const parts = rel.split("/");
  if (parts[0] === "bot") return { category: "bot", unit: "bot" };
  if (rel === "integrations/dsh-im" || rel.startsWith("integrations/dsh-im/")) return { category: "bot", unit: "integrations/dsh-im" };
  if (parts[0] === "integrations" && parts.length >= 2) {
    const unit = `integrations/${parts[1]}`;
    return isImPlatform(unit) ? { category: "im", unit } : { category: "prefs", unit: rel };
  }
  if (parts[0] === "sessions" && parts.length >= 3) {
    const unit = parts.slice(0, 3).join("/");
    return { category: sessionParts.get(unit) === "bot" ? "bot" : "sessions", unit };
  }
  if (parts[0] === "qiao-kb" && parts.length >= 2) {
    const id = /^(.+)\.json$/.exec(parts[1])?.[1] ?? null;
    return { category: sessionParts.get(`id:${id}`) === "bot" ? "bot" : "sessions", unit: rel };
  }
  if ((parts[0] === "skills" || parts[0] === "skills-disabled") && parts.length >= 2) return { category: "skills", unit: parts.slice(0, 2).join("/") };
  if (parts[0] === "profiles" || rel === ".credentials.yaml") return { category: "extensions", unit: rel };
  if (parts[0] === "qiao-connectors") return { category: "connectors", unit: rel };
  return { category: "prefs", unit: rel };
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

async function exists(path) {
  return (await stat(path).catch(() => null)) !== null;
}

/**
 * 团队里的 Bot 团队：没有 → `add`；有但没有一条 Bot 会话（第一次打开时自动建的空团队）→ `replace`；用过 → `skip`。
 */
export async function botMode(targetHome) {
  if (!(await exists(join(targetHome, "bot", "state.json")))) return "add";
  const { sessions } = await classify(targetHome);
  return sessions.some((session) => session.part === "bot") ? "skip" : "replace";
}

/**
 * 旧版共用 home（`workspaces/<org>`）的归属文件：里面是账号 id。与外壳 workspace.go 的 homeOwnerFile 同一口径。
 * 备份、导入、恢复都不带它。
 */
export const HOME_OWNER_FILE = ".qiao-owner";

/**
 * 外壳的 home 按账号分（workspace.go workspaceHomeDir）：`accounts/<账号>/<工作区>`；旧版的 `workspaces/<工作区>`
 * 原地保留，属于归属文件里的账号，没人认领时第一个登录这个工作区的账号认领。同一台电脑上别的账号进了同一个团队，
 * 拿不到这一份。返回外壳的配置目录；开发模式（所有工作区共用 `DSH_HOME`）返回 null。
 */
function shellRoot(home) {
  const parent = dirname(home);
  if (basename(parent) === "workspaces") return dirname(parent);
  if (ORG_ID.test(basename(parent)) && basename(dirname(parent)) === "accounts") return dirname(dirname(parent));
  return null;
}

/** 归属文件里的账号 id；没有或是空的（认领到一半断了）为 ""。 */
async function readOwner(path) {
  try {
    return (await readFile(path, "utf8")).trim();
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
}

/**
 * 账号在某个工作区的 home，规则同 workspace.go resolveHome / ownsLegacyHome：旧 home 没人认领（归属文件没有或为空）
 * 时认领它——先写临时文件再硬链接过去，归属文件不会出现空的；写不进去时照样用旧 home（给原主人一个空目录看起来像丢了
 * 数据）；归属文件读不了时报错，不猜。
 */
export async function homeOf(root, accountId, orgId, roots = {}) {
  const legacy = join(roots.workspaces || join(root, "workspaces"), orgId);
  const fresh = roots.accountDir ? join(roots.accountDir, orgId) : join(root, "accounts", accountId, orgId);
  const isDir = await stat(legacy).then((s) => s.isDirectory(), () => false);
  if (!isDir) return fresh;
  const ownerPath = join(legacy, HOME_OWNER_FILE);
  const unreadable = (error) => new BackupError(500, "home_owner", `Cannot read ${ownerPath}: ${error?.message ?? error}`);
  const owner = await readOwner(ownerPath).catch((error) => { throw unreadable(error); });
  if (owner !== "") return owner === accountId ? legacy : fresh;
  const tmp = `${ownerPath}.tmp-${randomUUID()}`;
  try {
    await writeFile(tmp, `${accountId}\n`, { mode: 0o600 });
    try {
      await link(tmp, ownerPath);
    } catch (error) {
      if (error?.code !== "EEXIST" || (await readOwner(ownerPath)) !== "") throw error;
      await rename(tmp, ownerPath);
    }
  } catch (error) {
    const again = await readOwner(ownerPath).catch(() => "");
    if (again !== "") return again === accountId ? legacy : fresh;
    console.warn(`[qiao-backup] claim ${legacy}: ${error?.message ?? error}; using it unclaimed`);
    return legacy;
  } finally {
    await rm(tmp, { force: true });
  }
  return (await readOwner(ownerPath).catch(() => accountId)) === accountId ? legacy : fresh;
}

/**
 * 导入的两头：现在登录的这一头就是 `home`，另一头按同一账号算。开发模式不支持。
 * `roots`（外壳的 QIAO_WORKSPACES_DIR / QIAO_ACCOUNT_DIR）给了就按它找另一头：Windows 上迁移可能把 workspaces
 * 留在 %APPDATA%\Qiao、accounts 在 %LOCALAPPDATA%\Qiao，从 `home` 推不出另一个目录。
 */
export async function homesFor(home, { orgId, accountId }, sourceOrgId, targetOrgId, roots = {}) {
  if (!ORG_ID.test(sourceOrgId ?? "") || !ORG_ID.test(targetOrgId ?? "") || sourceOrgId === targetOrgId) {
    throw new BackupError(400, "invalid_workspace", "Pick a personal workspace and a different team.");
  }
  const root = shellRoot(home);
  if (root === null) throw new BackupError(501, "shared_home", "In development mode all workspaces share one home.");
  if (!ORG_ID.test(accountId ?? "")) throw new BackupError(501, "unsupported", "The signed-in account is unknown.");
  const given = { workspaces: roots?.workspaces || "", accountDir: roots?.accountDir && basename(roots.accountDir) === accountId ? roots.accountDir : "" };
  const other = async (id) => (id === orgId ? home : homeOf(root, accountId, id, given));
  return { sourceHome: await other(sourceOrgId), targetHome: await other(targetOrgId) };
}

/**
 * 导入页要显示的：各类有多少、Bot 团队会怎么处理、绑了哪些 IM、大约多大、磁盘够不够。
 */
export async function importInfo({ sourceHome, targetHome }) {
  if (!(await exists(sourceHome))) return { available: false };
  const { sessions } = await classify(sourceHome);
  const sessionParts = partsMap(sessions);
  const counts = { bot: 0, sessions: 0, skills: 0, extensions: 0, connectors: 0, prefs: 0 };
  const bytes = { bot: 0, sessions: 0, skills: 0, extensions: 0, connectors: 0, prefs: 0, im: 0 };
  const units = new Set();
  const im = new Set();
  for (const entry of await walk(sourceHome, (rel) => !importSkipped(rel))) {
    if (entry.directory) continue;
    const { category, unit } = unitOf(entry.rel, sessionParts);
    bytes[category] += entry.size;
    if (category === "im") im.add(unit.slice("integrations/dsh-".length));
    else if (!units.has(unit) && (category === "skills" || category === "connectors" || category === "extensions")) {
      units.add(unit);
      if (category === "skills") counts.skills++;
    }
  }
  counts.sessions = sessions.filter((session) => session.part === "agent").length;
  const state = await readJson(join(sourceHome, "bot", "state.json"));
  const bots = Array.isArray(state?.bots) ? state.bots.length : Array.isArray(state?.members) ? state.members.length : 0;
  counts.bot = (await exists(join(sourceHome, "bot", "state.json"))) ? Math.max(bots, 1) : 0;
  counts.connectors = (await readdir(join(sourceHome, "qiao-connectors")).catch(() => [])).length;
  counts.extensions = (await readdir(join(sourceHome, "profiles")).catch(() => [])).length;
  const total = Object.values(bytes).reduce((sum, value) => sum + value, 0);
  const free = await freeBytes(dirname(targetHome));
  return {
    available: true,
    counts,
    bytes,
    totalBytes: total,
    freeBytes: free,
    botMode: await botMode(targetHome),
    im: [...im].sort(),
    lastImport: await readJson(join(targetHome, "qiao-import.json")),
    pending: await readJson(join(`${targetHome}${RESTORE_DIR}`, "restore.json"))
  };
}

async function freeBytes(dir) {
  try {
    const info = await statfs(dir);
    return Number(info.bavail) * Number(info.bsize);
  } catch {
    return null;
  }
}

function partsMap(sessions) {
  const map = new Map();
  for (const session of sessions) {
    map.set(session.rel, session.part);
    map.set(`id:${session.id}`, session.part);
  }
  return map;
}

/** SQLite 拍一份一致的快照到 `target`；拍不了时照原样拷文件。 */
async function copySqlite(source, target) {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(source, { readOnly: true });
    try {
      db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
    } finally {
      db.close();
    }
  } catch {
    await copyFile(source, target);
  }
}

/**
 * 暂存一次导入，等外壳下次拉起团队的 dsh 前换入。
 * @param options.parts - 要带的类别（{@link IMPORT_CATEGORIES} 的子集）；options.im - `move` | `keep`；
 *   options.defaultTitle - 个人工作区的默认项目带过去后的标题（界面语言），缺省「默认工作区（个人）」。
 * @returns 给界面的摘要。
 */
export async function stageImport({ sourceHome, targetHome, sourceOrgId, targetOrgId, parts, im = "move", kb = false, defaultTitle, now = new Date() }) {
  const personalDefaultTitle = typeof defaultTitle === "string" && defaultTitle.trim() !== "" && defaultTitle.trim() !== DEFAULT_WORKSPACE_TITLE ? defaultTitle.trim().slice(0, 80) : PERSONAL_DEFAULT_TITLE;
  const chosen = new Set((Array.isArray(parts) ? parts : IMPORT_CATEGORIES).filter((part) => IMPORT_CATEGORIES.includes(part)));
  if (chosen.size === 0) throw new BackupError(400, "nothing_selected", "Choose at least one kind of content.");
  if (!(await exists(sourceHome))) throw new BackupError(404, "no_personal_workspace", "This computer has no data of the personal workspace.");
  const ready = `${targetHome}${RESTORE_DIR}`;
  if (await exists(join(ready, "restore.json"))) throw new BackupError(409, "pending", "A restore or import is already waiting for a restart.");
  const info = await importInfo({ sourceHome, targetHome });
  if (info.freeBytes !== null && info.totalBytes > info.freeBytes) {
    throw new BackupError(507, "disk_full", "Not enough disk space.", { needed: info.totalBytes, free: info.freeBytes });
  }
  const mode = chosen.has("bot") ? info.botMode : "skip";
  const moveIm = im === "move" && mode !== "skip";

  const { sessions, registry, teamId } = await classify(sourceHome);
  const sessionParts = partsMap(sessions);
  const keepCategory = (category) => (category === "im" ? moveIm : category === "bot" ? mode !== "skip" : chosen.has(category));

  const tmp = `${targetHome}${TMP_DIR}`;
  await rm(tmp, { recursive: true, force: true });
  const stagedHome = join(tmp, "home");
  await mkdir(stagedHome, { recursive: true });
  try {
    const incoming = new Set();
    const botIncoming = new Set();
    for (const entry of await walk(sourceHome, (rel) => !importSkipped(rel))) {
      const { category, unit } = unitOf(entry.rel, sessionParts);
      if (!keepCategory(category)) continue;
      const target = join(stagedHome, ...entry.rel.split("/"));
      if (entry.directory) {
        await mkdir(target, { recursive: true });
        continue;
      }
      await mkdir(dirname(target), { recursive: true });
      if (entry.rel.endsWith(".sqlite") && !entry.rel.startsWith("bot/workspace/")) await copySqlite(entry.path, target);
      else await copyFile(entry.path, target);
      (category === "bot" || category === "im" ? botIncoming : incoming).add(unit);
    }
    await rewriteHome(stagedHome, pathRewriter([[sourceHome, targetHome]]));
    // 归位后会话目录的名字变了（目录名里编码着路径）：单元按暂存 home 里实际的目录重算。
    const placed = await placedSessions(stagedHome, sessions);

    const table = registry?.tables?.workspaces && typeof registry.tables.workspaces === "object" ? registry.tables.workspaces : {};
    const copiedIds = new Set(sessions.filter((session) => keepCategory(session.part === "bot" ? "bot" : "sessions")).map((session) => session.id));
    const rewrite = pathRewriter([[sourceHome, targetHome]]);
    const addWorkspaces = {};
    const addBotWorkspaces = {};
    for (const [id, entry] of Object.entries(table)) {
      const isTeam = id === teamId;
      if (isTeam ? mode === "skip" : !chosen.has("sessions")) continue;
      const sessionIds = (Array.isArray(entry?.sessionIds) ? entry.sessionIds : []).filter((sessionId) => copiedIds.has(sessionId));
      const copied = rewrite === null ? { ...entry } : JSON.parse(rewrite(JSON.stringify(entry)));
      if (!isTeam && copied.title === DEFAULT_WORKSPACE_TITLE) copied.title = personalDefaultTitle;
      (isTeam ? addBotWorkspaces : addWorkspaces)[id] = { ...copied, sessionIds };
    }
    const global = registry?.global ?? {};
    const onlyCopied = (list) => (Array.isArray(list) ? list : []).filter((id) => copiedIds.has(id));
    const order = (Array.isArray(global.workspaceIds) ? global.workspaceIds : []).filter((id) => id in addWorkspaces || id in addBotWorkspaces);

    const units = (set) => [...set].filter((unit) => !unit.startsWith("sessions/"));
    const plan = {
      version: 1,
      mode: "import",
      stagedAt: now.toISOString(),
      sourceHome,
      sourceOrgId,
      targetOrgId,
      botMode: mode,
      incoming: [...units(incoming), ...placed.filter((session) => session.part === "agent").map((session) => session.rel)],
      botIncoming: [...units(botIncoming), ...placed.filter((session) => session.part === "bot").map((session) => session.rel)],
      imMove: moveIm ? [...botIncoming].filter(isImPlatform) : [],
      registry: { removeWorkspaceIds: [], removeSessionIds: [], addWorkspaces, workspaceOrder: order, archivedSessionIds: onlyCopied(global.archivedSessionIds), pinnedSessionIds: onlyCopied(global.pinnedSessionIds) },
      botRegistry: { removeWorkspaceIds: [], removeSessionIds: [], addWorkspaces: addBotWorkspaces, workspaceOrder: order.filter((id) => id in addBotWorkspaces), archivedSessionIds: [], pinnedSessionIds: [] },
      parts: [...chosen],
      im: moveIm ? "move" : "keep",
      // 知识库在服务端，要用团队的 key：进了团队后由账号菜单接着导（dsh-qiao-account useKbImportFollowUp）。
      kb: kb === true
    };
    await writeFile(join(tmp, "restore.json"), JSON.stringify(plan, null, 2));
    await rm(ready, { recursive: true, force: true });
    await rename(tmp, ready);
    return { botMode: mode, im: plan.im, parts: plan.parts, sessions: placed.length, imMoved: plan.imMove.map((rel) => rel.slice("integrations/dsh-".length)) };
  } catch (error) {
    await rm(tmp, { recursive: true, force: true });
    throw error;
  }
}

/** 暂存 home 里归位后的会话目录：`{ rel, part }`（按会话日志头里的 id 对回原来的归类）。 */
async function placedSessions(stagedHome, sessions) {
  const partOf = new Map(sessions.map((session) => [session.id, session.part]));
  return (await sessionIndex(stagedHome)).map((session) => ({ rel: session.rel, part: partOf.get(session.id) ?? "agent" }));
}

/** 团队 home 里上次导入的结果（外壳 applyImport 写）。 */
export async function lastImport(targetHome) {
  return readJson(join(targetHome, "qiao-import.json"));
}

const KB_STATES = ["done", "waiting_subscription", "skipped"];

/** 进了团队后知识库那一步的结果写回 `qiao-import.json` 的 `kb`。没有导入记录时什么也不做。 */
export async function markKbImport(targetHome, state) {
  if (!KB_STATES.includes(state)) throw new BackupError(400, "invalid_state", "Unknown state.");
  const path = join(targetHome, "qiao-import.json");
  const record = await readJson(path);
  if (record === null) return { ok: false };
  await writeFile(path, JSON.stringify({ ...record, kb: state }, null, 2), { mode: 0o600 });
  return { ok: true };
}

export { within };

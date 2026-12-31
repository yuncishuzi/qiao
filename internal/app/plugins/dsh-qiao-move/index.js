/**
 * dsh-qiao-move 的 node 半边：把默认工作区里的一个对话移到新项目（设计稿 knowledge-base design/qiao-move-to-project）。
 *
 * 很多用户从不建项目，一直在默认工作区（dsh 首次使用自动建的 `default-workspace` 文件夹）里聊，文件全堆在那里，
 * 项目记忆（AGENTS.md）也全写在那里。dsh 会话的 cwd 写在日志头里、改不了，工作区登记会话时又核对 cwd，所以不能把
 * 会话「挪」过去；这里做的是：建新文件夹并登记成项目，把这次对话的文件和相关的 AGENTS.md 行搬过去，在新项目里开一个
 * 新会话，它每轮都带着原对话的摘录和新旧路径对照（systemPrompt.context），原对话由网页半边归档。不改 dsh 的会话文件。
 *
 * 接口：POST api/qiao-move，body `{ op, ... }`，回 `{ ok: true, value }` 或 `{ ok: false, error: { code, message } }`。
 *  - `state`：`{ sessionIds, movedFrom: { 原会话: { to, project } }, movedTo: { 新会话: { from, fromTitle, project, started } } }`，
 *    网页半边据此决定菜单项（sessionIds：能移的 Agent 会话，任何项目里的都行，Bot 的不算）、原对话的横条、新会话的「接着」卡片。
 *  - `check` `{ sessionId }`：一轮结束后问要不要出建议卡片。回 `{ suggest: { name, files, memories } | null }`。
 *    条件：在默认工作区、不是子会话、没移过、没点过「不用」、用户说过 ≥ 3 轮、这次对话写过文件或 AGENTS.md；
 *    模型调过 move_to_new_project 的跳过门槛（「不用」过也出）。
 *  - `prepare` `{ sessionId }`：确认框的内容 `{ name, location, fromDefault, files: [{ rel, kind, count, shared, copy }], memories: [string] }`。
 *    从默认工作区移：文件默认勾上、记忆搬走；copy 的文件（别的对话也用到的、别的项目里这次对话生成的图）复制一份，原处的留着；从别的项目移（会话菜单）：那多半是用户自己的代码仓库或资料夹，文件默认不勾（copy 的勾）、
 *    记忆只复制一份，原项目的 AGENTS.md 不动。新项目都建在默认工作区文件夹旁边。
 *  - `move` `{ sessionId, name, files: [rel], memories: [string], targetWorkspaceId? }`：执行，回 `{ sessionId: 新会话, workspaceId, project, folder }`。
 *    给了 targetWorkspaceId（侧栏里把会话拖到别的项目上）就移进那个已有的项目：不建文件夹，文件放进它的主文件夹（重名加序号），
 *    记忆加到它的 AGENTS.md 末尾，新会话开在它下面。
 *    哪一步失败都把做过的撤回（文件移回去、AGENTS.md 写回去、删掉新登记的项目和空文件夹）。
 *  - `dismiss` `{ sessionId }`：这个对话不再出卡片。
 *
 * 记录存在本行 config 的 `stateFile`（`$DSH_HOME/qiao-move.json`），备份和「个人内容带到团队」跟着 home 走。
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { constants, readFileSync } from "node:fs";
import { cp, lstat, mkdir, readFile, readdir, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import { registerToolWhen } from "../qiao-bot/src/dsh/tool-when.js";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { zstdDecompress } from "node:zlib";
import {
  DEFAULT_WORKSPACE_DIR, MAX_SCAN_DEPTH, MAX_SCAN_FILES, MEMORY_FILE, MIN_USER_TURNS, PREPARE_SYSTEM,
  appendLines, candidateFiles, clip, contextText, freePath, isGeneratedImage, memoryLines, parseLog, parsePrepared, pathRewriter, zstdFrames,
  preparePrompt, removeLines, rewriteEvent, safeName, sessionFacts, slash, uniqueName, within,
} from "./core.js";

export * from "./core.js";

export const name = "qiao-move";
export const inject = ["llm", "connection", "workspaceRegistry", "sessionPersistence", "sessionController"];

export const ROUTE = "/api/qiao-move";
export const TOOL_NAME = "move_to_new_project";
const MAX_TOKENS = 300;
const TIMEOUT_MS = 20_000;
/** 别的会话的日志太大时不读（只用来判断文件是不是别的对话也用到）。 */
const MAX_OTHER_LOG_BYTES = 30 * 1024 * 1024;
const MAX_DISMISSED = 500;
/** 一次清单最多读多少字节的别的会话日志（判断「别的对话也用到」）；超出的不读。 */
const OTHER_LOGS_BUDGET = 64 * 1024 * 1024;
/** 读过的日志按路径、大小、修改时间缓存，最多这么多份。 */
const LOG_CACHE_ENTRIES = 48;

/**
 * 能复制到哪一条事件为止：最后一个做完的回合之后、下一个回合开始之前。与 dsh-api-session-controller 的
 * latestCompletedPrefixBoundary 同一规则（dsh-compat 盯着它）。没有做完的回合时 undefined。
 */
export function latestCompletedPrefixBoundary(events) {
  const lastTurnEnd = events.findLast((event) => event.type === "turn/end");
  if (lastTurnEnd === undefined) return undefined;
  let boundary = lastTurnEnd.seq;
  for (const next of events.slice(boundary + 1)) {
    if (next.type === "turn/start" || (next.type === "user/message" && next.surfaceOp === "append") || next.type === "agent/inbox/spliced") break;
    boundary = next.seq;
  }
  return boundary;
}

export class MoveError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** 小任务用用户自己的哪个模型（dsh-qiao-local lib/roles.js）；没有为 null。 */
export const ownModel = async () => (await globalThis[Symbol.for("qiao.own-models")]?.small?.()) ?? null;

/** 问一次轻量模型（最低思考档），回它写的全部文字。与 dsh-qiao-suggest 的 complete 同一写法。 */
export async function complete(llm, model, { system, text, purpose, maxTokens = MAX_TOKENS }, signal) {
  const route = await model();
  if (!route) throw new Error("no model for small tasks");
  const call = await llm.prepareCall({ provider: route.provider, model: route.model, maxTokens }, signal, (controls, info) => {
    const effort = info?.reasoning?.efforts?.[0]?.id;
    return effort === undefined ? controls : { ...controls, reasoningEffort: effort };
  });
  let out = "";
  let finish;
  for await (const chunk of call.stream({ ...call.config, system, messages: [{ role: "user", content: [{ type: "text", text }] }], purpose, signal })) {
    if (chunk?.type === "text-delta" && typeof chunk.text === "string") out += chunk.text;
    else if (chunk?.type === "finish") finish = chunk.reason;
  }
  if (finish?.kind === "error" || finish?.kind === "aborted") throw new Error(finish.failure?.message ?? finish.kind);
  return out;
}

//#region 记录

const emptyState = () => ({ version: 1, dismissed: [], moves: {}, movedFrom: {} });

export function readState(file) {
  if (file === null) return emptyState();
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    return {
      version: 1,
      dismissed: Array.isArray(value?.dismissed) ? value.dismissed.filter((id) => typeof id === "string") : [],
      moves: value?.moves && typeof value.moves === "object" ? value.moves : {},
      movedFrom: value?.movedFrom && typeof value.movedFrom === "object" ? value.movedFrom : {},
    };
  } catch {
    return emptyState();
  }
}

async function writeState(file, state) {
  if (file === null) return;
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`);
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

//#endregion
//#region 文件

const exists = async (path) => (await lstat(path).catch(() => null)) !== null;

/**
 * 项目文件夹里的文件：跳过点开头的和依赖目录，最多 MAX_SCAN_FILES 个、MAX_SCAN_DEPTH 层。
 * @param skip - 不进去的文件夹（建在里面、单独登记的项目）。
 * @returns `{ files: [{ rel, mtime }], truncated, partial: Set<顶层名> }`：truncated 是撞了上限；partial 是里面有没列出来的东西
 *   （跳过的、太深的、嵌套项目）的顶层文件夹——这些文件夹不能整个搬（搬的会比列出来的多）。
 */
export async function listFiles(root, skip = []) {
  // 项目就是用户目录时不进 ~/Library（应用数据，还会触发 macOS 的访问权限弹窗）。
  if (relative(homedir(), root) === "") skip = [...skip, join(root, "Library")];
  const files = [];
  const partial = new Set();
  let truncated = false;
  const topOf = (path) => slash(relative(root, path)).split("/")[0];
  async function walk(dir, depth) {
    if (depth > MAX_SCAN_DEPTH) {
      partial.add(topOf(dir));
      return;
    }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (entries === null) {
      if (dir !== root) partial.add(topOf(dir));
      return;
    }
    for (const entry of entries) {
      if (files.length >= MAX_SCAN_FILES) {
        truncated = true;
        return;
      }
      const path = join(dir, entry.name);
      const skipped = entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "__pycache__"
        || (entry.isDirectory() && skip.some((other) => within(other, path)))
        || (!entry.isDirectory() && !entry.isFile());
      if (skipped) {
        if (dir !== root) partial.add(topOf(dir));
        continue;
      }
      if (entry.isDirectory()) await walk(path, depth + 1);
      else {
        const info = await stat(path).catch(() => null);
        if (info !== null) files.push({ rel: slash(relative(root, path)), mtime: info.mtimeMs });
      }
    }
  }
  await walk(root, 0);
  return { files, truncated, partial };
}

/**
 * 移一个文件或文件夹；跨磁盘（EXDEV）时复制后删掉原来的。to 是新路径（freePath 给的，原来不存在）。
 * 复制到一半失败：删掉半份拷贝；删原来的删到一半失败：用完整的拷贝把原处补全，再删掉拷贝——两种都回到移动前、再报错。
 */
export async function moveEntry(from, to, fs = { rename, cp, rm }) {
  await mkdir(dirname(to), { recursive: true });
  try {
    await fs.rename(from, to);
    return;
  } catch (error) {
    if (error?.code !== "EXDEV") throw error;
  }
  try {
    await fs.cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
  } catch (error) {
    await rm(to, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  try {
    await fs.rm(from, { recursive: true, force: true });
  } catch (error) {
    // 原处删掉了一部分：先把它补全。补全成功才删拷贝、报错回到移动前；补不全（文件被占用等）就留着完整的拷贝，
    // 当作已经移过去——拷贝是唯一完整的一份，绝不能删。
    try {
      await fs.cp(to, from, { recursive: true, force: true, preserveTimestamps: true });
    } catch {
      console.warn(`dsh-qiao-move: ${from} was only partly removed after copying to ${to}; keeping the copy`);
      return;
    }
    await rm(to, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/** 复制一份过去，原处的不动（同一个磁盘上能克隆就克隆，不多占地方）。复制到一半失败时删掉半份。 */
async function copyEntry(from, to) {
  await mkdir(dirname(to), { recursive: true });
  try {
    await cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE });
  } catch (error) {
    await rm(to, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

/**
 * 把一个文件夹并进已经有的同名文件夹时，要逐个放的文件 `[相对路径]`。整个改名成「生成的图片 2」的话，对话里按相对路径显示的图就都断了。
 */
async function filesInside(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) for (const rel of await filesInside(join(dir, entry.name))) out.push(join(entry.name, rel));
    else out.push(entry.name);
  }
  return out;
}

/** 删掉一个文件夹里剩下的空文件夹（连它自己）；里面还有东西的留着。 */
async function removeEmpty(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) if (entry.isDirectory()) await removeEmpty(join(dir, entry.name));
  await rmdir(dir).catch(() => {});
}

async function readText(path) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

//#endregion
//#region 会话

/** 默认工作区：dsh 首次使用自动建的那个。先认文件夹名 default-workspace（自动建的就叫这个），再认标题。 */
export function defaultWorkspace(registry) {
  const list = registry.list();
  return list.find((workspace) => basename(workspace.path) === DEFAULT_WORKSPACE_DIR) ?? list.find((workspace) => workspace.title === DEFAULT_WORKSPACE_DIR) ?? null;
}

const zstdAsync = promisify(zstdDecompress);
/** 会话日志文件的内容 → 文字；压缩的逐帧异步解开（不卡 dsh 的主线程）。 */
async function logTextAsync(name, buffer) {
  if (!name.endsWith(".zstd")) return buffer.toString("utf8");
  const parts = [];
  for (const { start, end } of zstdFrames(buffer)) parts.push((await zstdAsync(buffer.subarray(start, end))).toString("utf8"));
  return parts.join("");
}
const logCache = new Map();

/**
 * 会话日志的原文；读不到时 null。先读 locate() 给的当前那一代；它不在时取同一文件夹里版本号最大的
 * （格式升级后旧的一代原样留着，读到旧的会缺最近的内容）。
 */
async function readLog(persistence, header) {
  const located = persistence.locate(header);
  if (typeof located?.path !== "string") return null;
  let path = located.path;
  if (!(await exists(path))) {
    const dir = dirname(located.path);
    const version = (file) => Number(/^session\.v(\d+)\.jsonl(\.zstd)?$/.exec(file)?.[1] ?? -1);
    const newest = (await readdir(dir).catch(() => [])).filter((file) => version(file) >= 0).sort((a, b) => version(b) - version(a))[0];
    if (newest === undefined) return null;
    path = join(dir, newest);
  }
  const name = basename(path);
  const info = await stat(path).catch(() => null);
  if (info === null || info.size > MAX_OTHER_LOG_BYTES) return null;
  const cached = logCache.get(path);
  if (cached !== undefined && cached.size === info.size && cached.mtime === info.mtimeMs) return cached.text;
  try {
    const text = await logTextAsync(name, await readFile(path));
    logCache.delete(path);
    logCache.set(path, { size: info.size, mtime: info.mtimeMs, text });
    while (logCache.size > LOG_CACHE_ENTRIES) logCache.delete(logCache.keys().next().value);
    return text;
  } catch {
    return null;
  }
}

/** 日志文件的大小（读之前算预算用）；拿不到时 0。 */
async function logSize(persistence, header) {
  const located = persistence.locate(header);
  if (typeof located?.path !== "string") return 0;
  return (await stat(located.path).catch(() => null))?.size ?? 0;
}

//#endregion

/**
 * 接口和工具共用的逻辑。依赖都从外面给，测试换成假的。
 * @param deps.registry - dsh 的 workspaceRegistry。
 * @param deps.persistence - dsh 的 sessionPersistence（list / locate）。
 * @param deps.sessions - `{ create({ workspaceId }), rename({ sessionId, title }) }`（dsh 的 sessionController）。
 * @param deps.ask - (text, signal) => 模型的回答；没有轻量模型时 null。
 * @param deps.file - 记录文件；null 时只记在内存里。
 * @param deps.botDir - `$DSH_HOME/bot`（认 Bot 团队的工作区和 Bot 会话）。
 * @param deps.linkedRoots - (项目主文件夹) => 它关联的其他文件夹（dsh-qiao-workspaces 记的；没有时空）。
 * @param deps.fork - (原会话 id, 目标项目, 旧路径换成新路径的函数或 null) => 新会话 id：带着原对话的完整记录在目标项目里开新会话（见 apply 的 forkInto）；
 *   做不到时回 null，退回开一个空会话、靠上下文里的摘录接着聊。
 */
export function createMover({ registry, persistence, sessions, ask = null, file = null, botDir = null, linkedRoots = () => [], fork = null }) {
  const state = readState(file);
  /** 模型调了 move_to_new_project 的会话 → 它建议的名字。 */
  const requested = new Map();
  /** 准备好的清单：会话 → { turns, plan }。 */
  const plans = new Map();
  const save = () => writeState(file, state);

  async function headers() {
    return (await persistence.list()).map((snapshot) => snapshot.header).filter((header) => typeof header?.id === "string");
  }

  /** Bot 团队的工作区和 Bot 的会话（同 dsh-qiao-backup 的 classify）：不出菜单、不能移。读文件，缓存 2 秒（工具的 when 每步都问）。 */
  let botsCache = null;
  function bots() {
    if (botsCache !== null && Date.now() - botsCache.at < 2000) return botsCache.value;
    const value = readBots();
    botsCache = { at: Date.now(), value };
    return value;
  }
  function readBots() {
    const read = (name) => {
      if (botDir === null) return null;
      try {
        return JSON.parse(readFileSync(join(botDir, name), "utf8"));
      } catch {
        return null;
      }
    };
    const team = read("state.json");
    const prefs = read("qiao-ui.json");
    const owned = read("qiao-bot-sessions.json");
    const workspaceIds = new Set([team?.workspaceId, prefs?.hide?.workspaceId].filter((id) => typeof id === "string"));
    // 团队文件还没写出来时，按团队文件夹的默认位置认（同 dsh-qiao-backup 的 classify）。
    if (botDir !== null) for (const workspace of registry.list()) if (workspace.path === join(botDir, "workspace")) workspaceIds.add(workspace.id);
    const sessionIds = new Set([...(Array.isArray(prefs?.hide?.sessionIds) ? prefs.hide.sessionIds : []), ...(Array.isArray(owned?.sessionIds) ? owned.sessionIds : [])].filter((id) => typeof id === "string"));
    return { workspaceIds, sessionIds };
  }

  /** 会话所在的项目：登记在它下面的，或者工作目录就是它的主文件夹（没登记上的老会话）。Bot 的为 null。 */
  function workspaceOf(sessionId, cwd) {
    const { workspaceIds, sessionIds } = bots();
    if (sessionIds.has(sessionId)) return null;
    const list = registry.list().filter((workspace) => !workspaceIds.has(workspace.id));
    return list.find((workspace) => workspace.sessionIds.includes(sessionId))
      ?? (typeof cwd === "string" ? list.find((workspace) => relative(workspace.path, cwd) === "") : void 0)
      ?? null;
  }

  /** 新项目建在哪：默认工作区文件夹旁边（`<文稿>/qiao/<工作区 id>/`）；没有默认工作区时在原项目旁边。 */
  function parentFor(workspace) {
    const fallback = defaultWorkspace(registry);
    return dirname((fallback ?? workspace).path);
  }

  /**
   * 落在这个项目文件夹里面、属于别的项目的文件夹：别的项目的主文件夹，和别的项目关联进来的文件夹。
   * 它们的会话不算这个项目的，里面的文件也不搬。
   */
  function nestedRoots(workspace) {
    const roots = [];
    for (const other of registry.list()) {
      if (other.id === workspace.id) continue;
      for (const path of [other.path, ...safeLinked(other.path)]) {
        if (path !== workspace.path && within(workspace.path, path)) roots.push(path);
      }
    }
    return roots;
  }

  function safeLinked(primary) {
    try {
      const list = linkedRoots(primary);
      return Array.isArray(list) ? list.filter((path) => typeof path === "string" && path !== "") : [];
    } catch {
      return [];
    }
  }

  const isDefaultWorkspace = (workspace) => basename(workspace.path) === DEFAULT_WORKSPACE_DIR || workspace.title === DEFAULT_WORKSPACE_DIR;

  /**
   * 能移的会话：返回 `{ workspace, fromDefault, header, all, log, facts }`，否则 null。
   * @param defaultOnly - 只认默认工作区里的（建议卡片）。
   */
  async function load(sessionId, defaultOnly = false) {
    if (typeof sessionId !== "string" || sessionId === "") return null;
    // 已经移走的原会话（归档了）不能再移；移过来的新会话可以再移。
    if (state.movedFrom[sessionId] !== undefined) return null;
    const all = await headers();
    const header = all.find((item) => item.id === sessionId);
    if (header === undefined || typeof header.parentSession === "string") return null;
    // 子文件夹里的会话可能属于嵌套的项目：只认登记关系或者工作目录正好是项目主文件夹。
    const workspace = workspaceOf(sessionId, header.cwd);
    if (workspace === null) return null;
    const fromDefault = workspace.id === defaultWorkspace(registry)?.id;
    if (defaultOnly && !fromDefault) return null;
    const log = await readLog(persistence, header);
    if (log === null) return null;
    const { events } = parseLog(log);
    return { workspace, fromDefault, header, all, log, facts: sessionFacts(events, header.cwd ?? workspace.path) };
  }

  /**
   * 清单：候选文件、项目名、要搬的记忆。同一个会话、同样的轮数只算一次。
   * @param mode - "full" 一定问模型（确认框）；"card" 有候选文件或写过记忆才问（建议卡片，省积分）；"files" 不问（执行移动时核对文件）。
   */
  async function plan(loaded, signal, mode = "full") {
    const { workspace, fromDefault, header, all, log, facts } = loaded;
    const cached = plans.get(header.id);
    // 执行移动时（files）总是重扫：确认框开着的时候文件夹里可能多了东西。
    if (mode !== "files" && cached !== undefined && cached.turns === facts.userTurns && (cached.plan.named || mode !== "full")) return cached.plan;
    const nested = nestedRoots(workspace);
    const scan = await listFiles(workspace.path, nested);
    const listing = scan.files;
    // 会话写过、但扫描没碰到的文件（大项目撞了上限、太深）直接补进来。
    const seen = new Set(listing.map((entry) => entry.rel));
    const realRoot = await realpath(workspace.path).catch(() => workspace.path);
    for (const absolute of facts.written) {
      if (!within(workspace.path, absolute) || nested.some((root) => within(root, absolute))) continue;
      const rel = slash(relative(workspace.path, absolute));
      if (rel === "" || seen.has(rel) || rel.split("/").some((part) => part.startsWith(".") || part === "node_modules" || part === "__pycache__")) continue;
      // 路径中间经过符号链接（指到项目外面）的不要：搬的会是外面那个真文件。
      const real = await realpath(absolute).catch(() => null);
      if (real === null || relative(realRoot, real) !== slash(rel).split("/").join(sep)) continue;
      const info = await lstat(absolute).catch(() => null);
      if (info?.isFile()) {
        listing.push({ rel, mtime: info.mtimeMs });
        seen.add(rel);
        scan.partial.add(rel.split("/")[0]);
      }
    }
    // 整个文件夹合成一项：只在默认工作区、扫描完整、文件夹里没有没列出来的东西时（别的项目多半是用户自己的仓库，逐个列）。
    const fold = !scan.truncated ? (top) => (fromDefault || isGeneratedImage(`${top}/`)) && !scan.partial.has(top) : () => false;
    let files = candidateFiles({ cwd: workspace.path, facts, log, listing, fold });
    if (files.length > 0 && fromDefault) {
      // 有候选文件才读别的会话的日志，标出别的对话也用到的。
      const others = [];
      let budget = OTHER_LOGS_BUDGET;
      for (const other of all) {
        if (other.id === header.id || typeof other.cwd !== "string" || !within(workspace.path, other.cwd)) continue;
        budget -= await logSize(persistence, other);
        if (budget < 0) break;
        const text = await readLog(persistence, other);
        if (text !== null) others.push(text);
      }
      files = candidateFiles({ cwd: workspace.path, facts, log, listing, others, fold });
    }
    files = files.map((item) => ({ ...item, copy: item.shared || (!fromDefault && isGeneratedImage(item.rel)) }));
    const lines = memoryLines(await readText(join(workspace.path, MEMORY_FILE)));
    const named = mode === "full" || (mode === "card" && (files.length > 0 || facts.wroteMemory || requested.has(header.id)));
    let prepared = null;
    if (named && ask !== null) {
      try {
        prepared = parsePrepared(await ask(preparePrompt({ title: facts.title, transcript: facts.transcript, memories: lines }), signal), lines);
      } catch (error) {
        if (signal?.aborted) throw error;
        console.warn("dsh-qiao-move: prepare failed:", error instanceof Error ? error.message : error);
      }
    }
    const result = {
      name: safeName(requested.get(header.id) || prepared?.name || facts.title, "新项目"),
      location: parentFor(workspace),
      fromDefault,
      files,
      memories: prepared?.memories ?? [],
      wroteMemory: facts.wroteMemory,
      named,
    };
    if (mode !== "files") plans.set(header.id, { turns: facts.userTurns, plan: result });
    return result;
  }

  async function stateView() {
    const { workspaceIds, sessionIds: botSessions } = bots();
    const archived = new Set(registry.archivedSessionIds ?? []);
    const movedTo = {};
    for (const [id, record] of Object.entries(state.moves)) movedTo[id] = { from: record.from, fromTitle: record.fromTitle, project: record.project, started: record.started === true || record.forked === true };
    const movedFrom = {};
    for (const [id, record] of Object.entries(state.movedFrom)) movedFrom[id] = { to: record.to, project: record.project };
    const projects = registry.list().filter((workspace) => !workspaceIds.has(workspace.id));
    // 子 Agent 的会话不能单独移。
    const children = new Set((await headers()).filter((header) => typeof header.parentSession === "string").map((header) => header.id));
    // 会话 → 它所在的项目（侧栏拖拽判断「拖到了别的项目上」用）。
    const homes = {};
    for (const workspace of projects) {
      for (const id of workspace.sessionIds) {
        if (!archived.has(id) && !botSessions.has(id) && !children.has(id) && movedFrom[id] === undefined) homes[id] ??= workspace.id;
      }
    }
    return {
      sessionIds: Object.keys(homes),
      homes,
      targets: projects.map((workspace) => workspace.id),
      // 项目名（确认框标题用）；默认工作区显示成本地化的名字，由网页半边换。
      titles: Object.fromEntries(projects.map((workspace) => [workspace.id, isDefaultWorkspace(workspace) ? "" : workspace.title])),
      movedFrom,
      movedTo,
    };
  }

  async function check(sessionId, signal) {
    const forced = requested.has(sessionId);
    if (!forced && state.dismissed.includes(sessionId)) return { suggest: null };
    // 移过来的会话不主动建议（刚移进默认工作区就劝人再移走没道理）；模型替用户要的不算。
    if (!forced && state.moves[sessionId] !== undefined) return { suggest: null };
    // 主动建议只给默认工作区；模型替用户要的（move_to_new_project）哪个项目都行。
    const loaded = await load(sessionId, !forced);
    if (loaded === null) return { suggest: null };
    if (!forced && loaded.facts.userTurns < MIN_USER_TURNS) return { suggest: null };
    // 写过文件或记忆才值得移：没有候选文件、也没写过 AGENTS.md 时不问模型。
    const result = await plan(loaded, signal, "card");
    if (!forced && result.files.length === 0 && !result.wroteMemory) return { suggest: null };
    return { suggest: { name: result.name, files: result.files.filter((item) => result.fromDefault || item.copy).length, memories: result.memories.length } };
  }

  async function prepare(sessionId, signal) {
    const loaded = await load(sessionId);
    if (loaded === null) throw new MoveError("move/unavailable", "This conversation can't be moved.");
    const result = await plan(loaded, signal);
    return { name: result.name, location: result.location, fromDefault: result.fromDefault, files: result.files, memories: result.memories };
  }

  /** 不再出建议卡片；对移过来的新会话是「已经开聊」，不再出「接着」卡片。 */
  async function dismiss(sessionId) {
    if (typeof sessionId !== "string" || sessionId === "") throw new MoveError("move/invalid", "sessionId is required.");
    // 移过来的新会话：记成「已经开聊」（不再出「接着」卡片）；它也可能出过建议卡片，一并记成不再出。
    const record = state.moves[sessionId];
    let changed = false;
    if (record !== undefined && record.started !== true) {
      record.started = true;
      changed = true;
    }
    requested.delete(sessionId);
    if (!state.dismissed.includes(sessionId)) {
      state.dismissed.push(sessionId);
      if (state.dismissed.length > MAX_DISMISSED) state.dismissed.splice(0, state.dismissed.length - MAX_DISMISSED);
      changed = true;
    }
    if (changed) await save();
    return {};
  }

  let pending = Promise.resolve();
  /** 同一时间只移一个（两个对话同时移可能抢同一个文件夹名）。 */
  function move(body) {
    const run = pending.then(() => doMove(body));
    pending = run.catch(() => {});
    return run;
  }

  async function doMove(body) {
    // 已经移过了（上一次移成了，但页面没收到结果，用户又点了一次）：回上一次的结果，不报错。
    const done = state.movedFrom[body?.sessionId];
    const earlier = done === undefined ? undefined : state.moves[done.to];
    if (earlier !== undefined) return { sessionId: done.to, workspaceId: done.workspaceId, project: earlier.project, folder: earlier.folder, moved: earlier.paths.length, memories: earlier.memories.length };
    const loaded = await load(body?.sessionId);
    if (loaded === null) throw new MoveError("move/unavailable", "This conversation can't be moved.");
    const { workspace, fromDefault, header, facts } = loaded;
    // 只要文件清单（用来核对 files），不问模型。
    const current = await plan(loaded, void 0, "files");
    const nested = nestedRoots(workspace);
    const allowed = new Map(current.files.map((item) => [item.rel, item]));
    const files = (Array.isArray(body.files) ? body.files : []).filter((rel) => typeof rel === "string" && allowed.has(rel));
    const memories = (Array.isArray(body.memories) ? body.memories : []).filter((line) => typeof line === "string" && line.trim() !== "");
    let target = null;
    if (body.targetWorkspaceId !== undefined) {
      const { workspaceIds } = bots();
      target = registry.list().find((item) => item.id === body.targetWorkspaceId) ?? null;
      if (target === null || workspaceIds.has(target.id) || target.id === workspace.id) throw new MoveError("move/target", "That project can't take this conversation.");
    }

    const undo = [];
    const paths = [];
    try {
      let created;
      let project;
      if (target !== null) {
        created = target;
        // 默认工作区记成空名字：界面显示本地化的「默认工作区」，不显示 default-workspace。
        project = isDefaultWorkspace(target) ? "" : target.title;
      } else {
        const parent = parentFor(workspace);
        const taken = new Set(registry.list().map((item) => item.title));
        project = await uniqueName(safeName(body.name, current.name), taken, (candidate) => exists(join(parent, candidate)));
        const folder = join(parent, project);
        await mkdir(folder);
        undo.push(() => rmdir(folder));
        created = await registry.create(folder, project);
        undo.push(() => registry.delete(created.id));
      }

      for (const rel of files) {
        const clean = rel.replace(/\/$/, "");
        const from = join(workspace.path, ...clean.split("/"));
        if (!within(workspace.path, from) || from === workspace.path || !(await exists(from))) continue;
        // 别的项目的文件夹、或者装着别的项目的文件夹，都不动。
        if (nested.some((root) => within(root, from) || within(from, root))) continue;
        // 目标项目就在这个文件夹里面：不能把文件夹移进它自己。
        if (within(from, created.path)) continue;
        const wanted = join(created.path, ...clean.split("/"));
        const place = async (source, target) => {
          const to = await freePath(target, exists);
          if (allowed.get(rel).copy) {
            await copyEntry(source, to);
            undo.push(() => rm(to, { recursive: true, force: true }));
          } else {
            await moveEntry(source, to);
            undo.push(() => moveEntry(to, source));
          }
          paths.push([source, to]);
        };
        const info = await lstat(from);
        if (info.isDirectory() && (await lstat(wanted).catch(() => null))?.isDirectory()) {
          for (const inner of await filesInside(from)) await place(join(from, inner), join(wanted, inner));
          if (!allowed.get(rel).copy) await removeEmpty(from);
        } else await place(from, wanted);
      }

      let moved = [];
      if (memories.length > 0) {
        const oldFile = join(workspace.path, MEMORY_FILE);
        const newFile = join(created.path, MEMORY_FILE);
        const oldText = await readText(oldFile);
        if (oldText !== null) {
          const { text, removed } = removeLines(oldText, memories);
          if (removed.length > 0) {
            const newText = await readText(newFile);
            await writeFile(newFile, appendLines(newText, removed));
            undo.push(() => (newText === null ? rm(newFile, { force: true }) : writeFile(newFile, newText)));
            // 别的项目的 AGENTS.md 多半属于那个项目（常在代码仓库里）：只复制，不删。
            if (fromDefault) {
              await writeFile(oldFile, text);
              undo.push(() => writeFile(oldFile, oldText));
            }
            moved = removed;
          }
        }
      }

      let newId = null;
      if (fork !== null) {
        try {
          // 从最早的一次移动开始换：以前移过、旧路径没换的对话，再移一次也能接上。
          const before = state.moves[header.id];
          const steps = [...(before?.history ?? []).map((step) => step.paths ?? []), before?.paths ?? [], paths].map((step) => pathRewriter(step, homedir())).filter((step) => step !== null);
          newId = await fork(header.id, created, steps.length === 0 ? null : (text) => steps.reduce((value, step) => step(value), text));
        } catch (error) {
          console.warn("dsh-qiao-move: fork into the project failed, opening an empty session:", error instanceof Error ? error.message : error);
        }
      }
      const forked = newId !== null;
      if (!forked) newId = (await sessions.create({ workspaceId: created.id })).sessionId;
      undo.push(() => registry.archiveSession?.(newId));
      const fromTitle = facts.title || "";
      if (fromTitle !== "") {
        try {
          await sessions.rename({ sessionId: newId, title: fromTitle });
        } catch (error) {
          console.warn("dsh-qiao-move: rename failed:", error instanceof Error ? error.message : error);
        }
      }
      const at = Date.now();
      // 这个会话本身是移过来的：之前每一次的路径对照接着带上（继承的历史大半发生在更早的文件夹里）；
      // 上一次没带上完整记录（空会话＋摘录）时，那段摘录也接上，不然更早的对话就看不到了。
      const prior = state.moves[header.id];
      const history = prior === undefined ? [] : [...(prior.history ?? []), { oldFolder: prior.oldFolder, folder: prior.folder, paths: prior.paths ?? [] }];
      const priorExcerpt = prior !== undefined && prior.forked !== true ? prior.excerpt ?? [] : [];
      if (prior !== undefined) prior.superseded = newId;
      state.moves[newId] = { from: header.id, fromTitle, project, folder: created.path, oldFolder: workspace.path, oldProject: fromDefault ? "" : workspace.title, linked: safeLinked(workspace.path), copiedMemories: !fromDefault, forked, paths, history, memories: moved, excerpt: forked ? clip(priorExcerpt) : clip([...priorExcerpt, ...facts.transcript]), at };
      state.movedFrom[header.id] = { to: newId, project, workspaceId: created.id, at };
      try {
        await save();
      } catch (error) {
        // 记录没写上：内存里也不留，后面的撤回把文件、记忆、项目都还原。
        delete state.moves[newId];
        delete state.movedFrom[header.id];
        if (prior !== undefined) delete prior.superseded;
        throw error;
      }
      requested.delete(header.id);
      plans.delete(header.id);
      return { sessionId: newId, workspaceId: created.id, project, folder: created.path, moved: paths.length, memories: moved.length };
    } catch (error) {
      for (const step of undo.reverse()) {
        try {
          await step();
        } catch (undoError) {
          console.warn("dsh-qiao-move: undo failed:", undoError instanceof Error ? undoError.message : undoError);
        }
      }
      if (error instanceof MoveError) throw error;
      throw new MoveError("move/failed", error instanceof Error ? error.message : String(error));
    }
  }

  /** 这个会话能不能移（工具只对这些会话开放）。 */
  function movable(sessionId) {
    return typeof sessionId === "string" && workspaceOf(sessionId) !== null && state.movedFrom[sessionId] === undefined;
  }

  /** 模型调 move_to_new_project：记下来，这一轮结束时网页半边的 check 会出卡片。 */
  function request(sessionId, suggestedName) {
    if (workspaceOf(sessionId) === null) return "This conversation can't be moved (it is a Bot conversation or not in any project).";
    if (state.movedFrom[sessionId] !== undefined) return "This conversation was already moved to a project.";
    requested.set(sessionId, typeof suggestedName === "string" ? suggestedName : "");
    plans.delete(sessionId);
    return "Done: when this turn ends, the user sees a card offering to move this conversation (its files and related AGENTS.md notes) into a new project, and decides there. Do not move or copy files yourself. Tell the user in one short line to use the card below.";
  }

  /** 新会话每轮带的上下文；不是移过来的会话为空。 */
  function context(sessionId) {
    const record = state.moves[sessionId];
    return record === undefined ? "" : contextText(record);
  }

  return { state: stateView, check, prepare, dismiss, move, request, movable, context, _state: state };
}

export function apply(ctx, config) {
  const file = typeof config?.stateFile === "string" && config.stateFile !== "" ? config.stateFile : null;
  const ask = (text, signal) => complete(ctx.llm, ownModel, { system: PREPARE_SYSTEM, text, purpose: "qiao-move-prepare" }, signal);
  const botDir = typeof config?.botDir === "string" && config.botDir !== "" ? config.botDir : null;
  // 带历史的移动：和 dsh 自己的「复制会话」（session-controller 的 fork）同一套做法，只是工作目录换成目标项目。
  let forkScope;
  ctx.inject(["agents", "sessionQuery", "agentDefaultModel", "sessionData"], (scope) => {
    forkScope = scope;
    return () => {
      forkScope = undefined;
    };
  });
  let workingDirectory;
  ctx.inject(["workingDirectory"], (scope) => {
    workingDirectory = scope.workingDirectory;
    return () => {
      workingDirectory = undefined;
    };
  });
  const forkInto = async (sessionId, workspace, rewrite) => {
    const scope = forkScope;
    const owner = ctx.sessionController?.agents;
    if (scope === undefined || typeof owner?.composeAgent !== "function" || typeof owner?.presetForObservation !== "function") return null;
    const observed = await scope.sessionQuery.observeSession(sessionId);
    let childId;
    let handle;
    try {
      const boundary = latestCompletedPrefixBoundary(observed.events);
      if (boundary === undefined || observed.events[boundary]?.seq !== boundary) return null;
      const composition = await owner.composeAgent(owner.presetForObservation(observed));
      const { provider, model } = scope.agentDefaultModel.currentSelection();
      childId = `session-${randomUUID()}`;
      const preset = composition.agentPreset === undefined ? {} : { agentPreset: composition.agentPreset };
      const { forkAgent } = await import("../qiao-bot/src/dsh/fork.js");
      handle = await forkAgent(scope, observed, { childId, at: boundary, meta: { cwd: workspace.path, ...preset }, agentOptions: { provider, model }, setup: composition.setup, ...(rewrite ? { rewriteEvent: (event) => rewriteEvent(event, rewrite) } : {}) });
    } finally {
      observed?.[Symbol.dispose]?.();
    }
    try {
      // 原对话里 cd 过：复制过来的记录会把工作目录带回旧文件夹。改回目标项目。
      const agent = handle?.agent;
      if (agent !== undefined && workingDirectory !== undefined && workingDirectory.get(agent.session) !== workspace.path) {
        // 改不过来也不要紧（下一轮 dsh 会核对工作目录，上下文里也写了新目录），不为这个丢掉整段历史。
        try {
          await workingDirectory.set(agent, workspace.path);
        } catch (error) {
          console.warn("dsh-qiao-move: couldn't move the copied chat's working directory:", error instanceof Error ? error.message : error);
        }
      }
      await workspace.attachSession(childId);
    } catch (error) {
      // 挂不到项目上：这个会话不在任何项目里，归档掉，退回开空会话。
      await ctx.workspaceRegistry.archiveSession?.(childId).catch(() => {});
      await Promise.resolve(handle?.dispose?.()).catch(() => {});
      throw error;
    }
    // 交还给 dsh：会话已经存好，这里关掉本插件建的这个 Agent，dsh 打开会话时按需恢复，之后归 dsh 管。
    await Promise.resolve(handle?.dispose?.()).catch(() => {});
    return childId;
  };
  // 关联文件夹（多文件夹项目）：dsh-qiao-workspaces 记的，它没装时当没有。
  const linkedRoots = (primary) => globalThis[Symbol.for("qiao.workspaces")]?.linkedFolders?.(primary) ?? [];
  const mover = createMover({ registry: ctx.workspaceRegistry, persistence: ctx.sessionPersistence, sessions: ctx.sessionController, ask, file, botDir, linkedRoots, fork: forkInto });

  ctx.inject(["systemPrompt"], (scope) => {
    scope.systemPrompt.context({
      name: "qiao:moved-from",
      order: scope.systemPrompt.getContextOrder("SANDBOX_POLICY") + 3,
      // 原对话的摘录里常有 {{…}}（React、模板、GitHub Actions）：不做变量替换，否则 dsh 组装提示词时报错，新会话每轮都起不来。
      interpolate: false,
      text: ({ agent }) => mover.context(agent?.id ?? agent?.session?.id),
    });
  });

  // dsh 0.3.0 没有 register 的 when 了：按 agent 用 tools.restrict 拿掉（registerToolWhen）。
  ctx.inject(["tools"], (scope) => {
    try {
      scope.effect(() => registerToolWhen(scope, {
        name: TOOL_NAME,
        description: "Offer to move this conversation into its own new project folder (the user picks which files and AGENTS.md notes go along). Only when the user asks for that. The user confirms on a card; nothing moves before.",
        parameters: {
          type: "object",
          properties: { name: { type: "string", description: "Suggested project name in the user's language, short" } },
          additionalProperties: false,
        },
        output: { schema: {}, render: (_args, value) => [{ type: "text", text: String(value) }] },
        execute: async (args, exec) => mover.request(exec?.agent?.id ?? exec?.agent?.session?.id, args?.name),
      }, ({ agent }) => {
        try {
          return mover.movable(agent?.id ?? agent?.session?.id);
        } catch {
          return false;
        }
      }, (message) => console.warn("dsh-qiao-move:", message)), `qiao-move: ${TOOL_NAME}`);
    } catch (error) {
      console.warn("dsh-qiao-move: tool registration failed:", error instanceof Error ? error.message : error);
    }
  });

  const reply = (value) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE,
    methods: ["POST"],
    requestBody: "buffered",
    fetch: async (request) => {
      if (!request.headers.get("content-type")?.startsWith("application/json")) return Response.json({ ok: false, error: { code: "move/invalid", message: "JSON only." } }, { status: 415 });
      const body = await request.json().catch(() => ({}));
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(TIMEOUT_MS * 3)].filter(Boolean));
      try {
        switch (body?.op) {
          case "state": return reply({ ok: true, value: await mover.state() });
          case "check": return reply({ ok: true, value: await mover.check(body.sessionId, signal) });
          case "prepare": return reply({ ok: true, value: await mover.prepare(body.sessionId, signal) });
          case "dismiss": return reply({ ok: true, value: await mover.dismiss(body.sessionId) });
          case "move": return reply({ ok: true, value: await mover.move(body) });
          default: return reply({ ok: false, error: { code: "move/invalid", message: "Unknown op." } });
        }
      } catch (error) {
        const code = typeof error?.code === "string" && error.code.startsWith("move/") ? error.code : "move/failed";
        if (code === "move/failed") console.warn("dsh-qiao-move:", error instanceof Error ? error.message : error);
        return reply({ ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } });
      }
    },
  }), "qiao-move: api route");
}

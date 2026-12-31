/**
 * dsh-qiao-search 的 node 半边：全局搜索面板（⌘K）的本地数据（设计稿 knowledge-base
 * docs/superpowers/specs/2026-11-30-qiao-global-search-design.md）。
 *
 * 接口：POST api/qiao-search，body `{ op, ... }`，回 `{ ok: true, value }` 或 `{ ok: false, error: { code, message } }`。
 *  - `local` `{ q, archived? }`：`{ sessions, files, botMemories, extensions, indexing }`。archived: true 时用户归档了的
 *    Agent 会话（和它们交付的文件）也搜，行上带 archived: true（Bot、群的旧段不管这个开关，一直搜）。q 为空时 sessions 是最近 4 个会话、
 *    files 是最近 3 个交付的文件。会话来自本插件自己的索引（core.js），交付文件也是；项目文件来自 rg（files.js）；
 *    Bot 记忆、Bot 会话属于谁、MCP 来自 qiao-bot（globalThis[Symbol.for("qiao.bot")]）；技能来自 dsh-qiao-skills。
 *  - `cloud` `{ q }`：代知识库调 `GET /v1/find`，回 `{ documents, memories }`；没登录或知识库是不认识这个接口的老版本
 *    （404）时回 `{ unavailable: true }`。
 *  - `open` `{ path, reveal? }`：用默认应用打开（或在访达里显示）一个文件。只接受最近几次 local 结果里出现过的路径。
 * GET api/qiao-search/thumb?path=：图片缩略图（最长边 96px），同样只接受出现过的路径。
 * GET api/qiao-search/face?bot=&v=：Bot 的头像（同 Bot 页：上传的照片，否则巧仔头像的静止正脸 SVG），来自 qiao-bot 的
 *   avatar(botId)。结果里每个 Bot 只带一个短的 face 键（头像换了键就变），页面按它缓存，每行不带图。
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */
import { spawn, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, open as openFile, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, sep } from "node:path";
import { Readable } from "node:stream";
import { collapseOwners, createSessionIndex, matchDelivered, mergeFiles, normalizeQuery, FILE_LIMIT, SESSION_LIMIT } from "./core.js";
import { contextAround, createSearchTool, waitForIndex } from "./tool.js";
import { installSessionSearch, searchToolAvailable } from "./session-search.js";
import { createProjectFiles, listFiles, resolveRg } from "./files.js";
import { canInspectLog, inspectLog } from "../qiao-bot/src/dsh/session-log.js";
import { registerToolWhen } from "../qiao-bot/src/dsh/tool-when.js";
export * from "./core.js";
export { createProjectFiles, listFiles, resolveRg } from "./files.js";

export const name = "qiao-search";
export const inject = ["connection", "sessionPersistence"];

export const ROUTE = "/api/qiao-search";
export const THUMB_ROUTE = "/api/qiao-search/thumb";
export const FACE_ROUTE = "/api/qiao-search/face";
const BOT = Symbol.for("qiao.bot");
const SKILLS = Symbol.for("qiao.skills");
/** 查询前同步索引最多等多久；没同步完就先用已有的。 */
export const SYNC_WAIT_MS = 60;
/** 两次同步至少隔多久。 */
export const SYNC_THROTTLE_MS = 1500;
export const CLOUD_TIMEOUT_MS = 8000;
export const EXTENSION_LIMIT = 5;
/** 插件起来后多久开始在后台建索引。 */
export const WARM_DELAY_MS = 10_000;
export const MEMORY_LIMIT = 20;
/** 打开、缩略图接受最近出现在结果里的这么多个路径（打字快、缩略图懒加载时，几次结果之前的行还在屏幕上）。 */
export const ALLOWED_PATHS = 500;
const IMAGE_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const THUMB_MAX_BYTES = 8 * 1024 * 1024;

const invalid = (message) => Object.assign(new Error(message), { code: "search/invalid" });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.());

/**
 * 过 delayMs 后跑一次 warm（后台建索引），不挡启动；返回取消函数（插件停掉时调）。
 * @param warm - () => Promise，出错自己处理。
 */
export function scheduleWarmUp(warm, delayMs = WARM_DELAY_MS, { setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let done = false;
  const timer = setTimer(() => {
    if (done) return;
    done = true;
    void warm();
  }, delayMs);
  timer?.unref?.();
  return () => {
    done = true;
    clearTimer(timer);
  };
}

/** 打开文件的命令，同 qiao-bot qiao/attachments.js 的 openCommand。 */
export function openCommand(path, reveal = false, platform = process.platform) {
  if (platform === "darwin") return reveal ? ["open", ["-R", path]] : ["open", [path]];
  if (platform === "win32") return ["explorer.exe", reveal ? [`/select,${path}`] : [path]];
  return ["xdg-open", [reveal ? dirname(path) : path]];
}

function launch(path, reveal) {
  // 只开绝对路径：以 - 开头的会被 open / xdg-open 当成选项。
  if (!isAbsolute(path)) return Promise.reject(Object.assign(new Error("Not found"), { code: "search/not-found" }));
  const [command, args] = openCommand(path, reveal);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.once("error", reject);
    if (process.platform !== "darwin") {
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
      return;
    }
    const timer = setTimeout(() => {
      child.unref();
      resolve();
    }, 5000);
    child.once("exit", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(Object.assign(new Error(`No app on this computer opens ${basename(path)}`), { code: "search/no-app" }));
    });
  });
}

/** 最近出现在结果里的路径，最多 keep 个（LRU：再出现一次就挪到最新）。只收绝对路径。 */
export function createAllowList(keep = ALLOWED_PATHS) {
  const paths = new Set();
  return {
    add(list) {
      for (const path of list) {
        if (typeof path !== "string" || !isAbsolute(path)) continue;
        paths.delete(path);
        paths.add(path);
      }
      for (const path of paths) {
        if (paths.size <= keep) break;
        paths.delete(path);
      }
    },
    has: (path) => typeof path === "string" && path !== "" && paths.has(path),
    get size() {
      return paths.size;
    },
  };
}

/** 文件所在目录，家目录写成 ~，末尾带分隔符。 */
export function tildeDir(path, home = homedir()) {
  const dir = dirname(path);
  const short = home && (dir === home || dir.startsWith(home + sep)) ? `~${dir.slice(home.length)}` : dir;
  return short.endsWith(sep) ? short : short + sep;
}

const textMatch = (q, ...values) => {
  const wanted = q.toLowerCase();
  return values.some((value) => typeof value === "string" && value.toLowerCase().includes(wanted));
};

/**
 * 接口本体，与 dsh 解耦，方便测试。
 * @param deps.index - createSessionIndex 的结果，没有 node:sqlite 时 null。
 * @param deps.project - createProjectFiles 的结果。
 * @param deps.bot - () => qiao.bot 全局（可能 undefined）。
 * @param deps.skills - () => qiao.skills 全局（可能 undefined）。
 * @param deps.workspaces - () => dsh 的项目列表 [{ id, path, title, sessionIds? }]。
 * @param deps.archived - () => 归档了的会话 id 集合。
 * @param deps.statFile - async (path) => stat 或 undefined。
 * @param deps.cloudFetch - async (q, signal) => Response，没登录时 null。
 * @param deps.open - async (path, reveal) => void。
 */
export function createHandler({ index, project, bot = () => globalThis[BOT], skills = () => globalThis[SKILLS], workspaces = () => [], archived = () => new Set(), statFile = (path) => stat(path).catch(() => undefined), cloudFetch = null, open = launch, syncWaitMs = SYNC_WAIT_MS }) {
  const allowed = createAllowList();

  async function team(callerId) {
    const api = bot();
    if (typeof api?.searchContext !== "function") {
      // 模型调用：拿不到 Bot 的隐私判断就不搜，绝不当成「全都看得到」（启动那一小段 qiao-bot 还没就绪时）。
      if (callerId !== undefined) throw new Error("Search is unavailable until the Bot team is ready.");
      return { owner: () => ({ kind: "agent" }), bots: {}, rooms: {}, botWorkspace: () => false };
    }
    try {
      return await api.searchContext(callerId);
    } catch (error) {
      if (callerId !== undefined) throw error;
      return { owner: () => ({ kind: "agent" }), bots: {}, rooms: {}, botWorkspace: () => false };
    }
  }

  const botInfo = (ctx, id) => {
    const value = ctx.bots[id];
    return value === undefined ? null : { id: value.id, name: value.name, color: value.color ?? null, face: typeof value.face === "string" && value.face !== "" ? value.face : null };
  };
  const roomInfo = (ctx, id) => {
    const value = ctx.rooms[id];
    return value === undefined ? null : { id: value.id, name: value.name, members: value.members.map((member) => botInfo(ctx, member)).filter(Boolean) };
  };

  /**
   * 点了跳到哪条消息（`open.at`）：Bot 和群的聊天页按 { sessionId, seq, time } 找到那条（群成员席位会话里的那条按 botId 和时间
   * 对上群里的帖子），Agent 会话按 seq 和 turn。没有命中正文（只命中标题）时不带。
   */
  const atOf = (at, owner) => at ? { sessionId: at.sessionId, seq: at.seq, time: at.time, ...(Number.isInteger(at.turn) ? { turn: at.turn } : {}), ...(owner?.kind === "room" && typeof owner.botId === "string" ? { botId: owner.botId } : {}) } : null;
  const withAt = (open, at) => (at === null ? open : { ...open, at });
  /**
   * 搜索不收的会话：被删掉的 Bot 的（owner hidden），和用户归档了的 Agent 会话。Bot 和群的旧段 dsh 里也是归档的
   * （换段时 qiao-bot 把上一段归档，不让它出现在 Agent 模式的列表里），但它们还是这个 Bot / 群的聊天，照样搜。
   */
  const excluded = (id, owner, shut) => owner.kind === "hidden" || (owner.kind === "agent" && shut.has(id));
  /** `withArchived`（面板「在已归档会话中查找」）：归档了的 Agent 会话也收，行上带 archived: true。 */
  const shutFor = (withArchived) => (withArchived ? new Set() : archived());
  const archivedFlag = (id, owner, withArchived) => (withArchived && owner.kind === "agent" && archived().has(id) ? { archived: true } : {});

  function sessionRows(hits, ctx, withArchived = false) {
    const shut = shutFor(withArchived);
    const projects = workspaces();
    const projectOf = (cwd) => projects.find((workspace) => workspace.path === cwd)?.title ?? (cwd ? basename(cwd) : "");
    return collapseOwners(hits, ctx.owner).filter((hit) => !excluded(hit.id, hit.owner, shut)).slice(0, SESSION_LIMIT).map((hit) => {
      const { owner } = hit;
      const base = { id: hit.id, title: hit.title, updatedAt: hit.updatedAt, titleHit: hit.titleHit, snippet: hit.snippet };
      const at = atOf(hit.at, owner);
      if (owner.kind === "bot") return { ...base, kind: "bot", bot: botInfo(ctx, owner.botId), open: withAt({ kind: "bot", id: owner.botId }, at) };
      // 群的会话一行代表整个群：标题写群名，不写命中的那个成员席位的会话标题（「阿岚 · Qiao 迭代小组」）。
      if (owner.kind === "room") {
        const room = roomInfo(ctx, owner.roomId);
        return { ...base, title: room?.name || hit.title, kind: "room", room, open: withAt({ kind: "bot", id: owner.roomId }, at) };
      }
      return { ...base, kind: "agent", project: projectOf(hit.cwd), open: withAt({ kind: "session", id: hit.id }, at), ...archivedFlag(hit.id, owner, withArchived) };
    });
  }

  /** 交付文件带上来源（会话、Bot 或群）和 missing；已删除的 Bot 的、归档了的 Agent 会话的不收（excluded）。 */
  async function deliveredRows(files, ctx, forTool = false, withArchived = false) {
    const shut = shutFor(withArchived);
    const out = [];
    for (const file of files) {
      const owner = ctx.owner(file.sessionId);
      if (excluded(file.sessionId, owner, shut)) continue;
      if (forTool && (!isAbsolute(file.path) || await ctx.hidesPath?.(file.path))) continue;
      // 「回到会话」跳到交付的那条（交付事件的 seq）。
      const at = Number.isInteger(file.seq) ? atOf({ sessionId: file.sessionId, seq: file.seq, time: file.time, turn: file.turn }, owner) : null;
      const source = owner.kind === "bot" ? { bot: botInfo(ctx, owner.botId), open: withAt({ kind: "bot", id: owner.botId }, at) }
        : owner.kind === "room" ? { room: roomInfo(ctx, owner.roomId), open: withAt({ kind: "bot", id: owner.roomId }, at) }
          : { open: withAt({ kind: "session", id: file.sessionId }, at) };
      // ask / reply 只用来匹配，不回给页面。
      const { ask: _ask, reply: _reply, seq: _seq, turn: _turn, ...row } = file;
      out.push({ ...row, ...source, ...(forTool ? { ask: _ask, reply: _reply } : {}) });
      if (forTool && out.length >= FILE_LIMIT) break;
    }
    return out;
  }

  async function withMissing(files) {
    return Promise.all(files.map(async (file) => {
      // 相对路径（老会话里可能有）不知道相对谁：当作不在了，也不进白名单。
      const info = isAbsolute(file.path) ? await statFile(file.path) : undefined;
      return { ...file, dir: tildeDir(file.path), missing: info === undefined || !info.isFile(), image: Object.hasOwn(IMAGE_TYPES, extname(file.path).toLowerCase()) };
    }));
  }

  async function extensionRows(q) {
    const rows = [];
    try {
      const catalog = await skills()?.general?.();
      for (const group of ["personal", "team", "builtin"]) {
        for (const skill of catalog?.[group] ?? []) {
          if (textMatch(q, skill.name, skill.description)) rows.push({ type: "skill", name: skill.name, description: skill.description ?? "" });
        }
      }
    } catch {
      // 没有技能目录
    }
    try {
      for (const server of await bot()?.mcpServers?.() ?? []) {
        if (textMatch(q, server.name, server.description)) rows.push({ type: "mcp", name: server.name, description: server.description ?? "" });
      }
    } catch {
      // 没有 Bot 团队
    }
    return rows.slice(0, EXTENSION_LIMIT);
  }

  async function memoryRows(q, ctx) {
    let found = [];
    try {
      found = await bot()?.memorySearch?.(q, MEMORY_LIMIT, ctx.hidesBot) ?? [];
    } catch {
      found = [];
    }
    return found.map((entry) => entry.scope === "group"
      ? { scope: "group", roomId: entry.roomId, room: roomInfo(ctx, entry.roomId), text: entry.text, topic: entry.topic ?? null }
      : { scope: "own", botId: entry.botId, bot: botInfo(ctx, entry.botId), text: entry.text, topic: entry.topic ?? null }).filter((entry) => entry.bot !== null || entry.room !== null);
  }

  async function matchingRows(q, ctx, { sessions = true, files = true, memories = true, forTool = false, withArchived = false } = {}) {
    const matchedSessions = sessions && index !== null ? sessionRows(index.searchSessions(q, 200), ctx, withArchived) : [];
    const delivered = files && index !== null ? (await deliveredRows(matchDelivered(index.deliveredFiles(), q), ctx, forTool, withArchived)).slice(0, FILE_LIMIT) : [];
    return { sessions: matchedSessions, delivered, botMemories: memories ? await memoryRows(q, ctx) : [] };
  }

  async function toolLocal(q, categories, callerId, signal) {
    const ctx = await team(callerId);
    const sessions = categories.has("sessions");
    const files = categories.has("files");
    if (sessions || files) {
      if (index === null) throw new Error("The local search index is unavailable.");
      try {
        await waitForIndex(() => index.sync(SYNC_THROTTLE_MS), signal);
      } catch (error) {
        signal?.throwIfAborted();
        if (error?.name === "TimeoutError") throw new Error("Local search is still indexing. Try again shortly.");
        throw error;
      }
    }
    const rows = await matchingRows(q, ctx, { sessions, files, memories: categories.has("bot_memories"), forTool: true });
    return { sessions: rows.sessions, files: await withMissing(rows.delivered), botMemories: rows.botMemories };
  }

  async function local(rawQ, withArchived = false) {
    const q = normalizeQuery(rawQ);
    const ctx = await team();
    let indexing = false;
    if (index !== null) {
      const syncing = index.sync(SYNC_THROTTLE_MS).catch((error) => console.warn("dsh-qiao-search: indexing sessions failed:", error instanceof Error ? error.message : error));
      await Promise.race([syncing, sleep(syncWaitMs)]);
      indexing = !index.built;
    }
    const roots = () => workspaces().filter((workspace) => !ctx.botWorkspace(workspace)).map((workspace) => workspace.path).filter((path) => typeof path === "string" && path !== "");
    let value;
    if (q === "") {
      project?.warm(roots);
      const sessions = index === null ? [] : sessionRows(index.recentSessions(60), ctx).slice(0, 4);
      const delivered = index === null ? [] : (await withMissing((await deliveredRows(index.deliveredFiles().slice(0, 30), ctx)).slice(0, 3))).map((file) => ({ ...file, delivered: true }));
      value = { sessions, files: delivered, botMemories: [], extensions: [], indexing };
    } else {
      const [{ sessions, delivered, botMemories }, projectHits, extensions] = await Promise.all([
        matchingRows(q, ctx, { withArchived }),
        project === null ? { files: [], loading: false } : project.search(q, FILE_LIMIT, 0, roots),
        extensionRows(q),
      ]);
      const files = await withMissing(mergeFiles(delivered, projectHits.files));
      value = { sessions, files, botMemories, extensions, indexing: indexing || projectHits.loading };
    }
    allowed.add(value.files.map((file) => file.path));
    return value;
  }

  async function cloud(rawQ, signal) {
    const q = normalizeQuery(rawQ);
    if (q === "" || cloudFetch === null) return { unavailable: true };
    const response = await cloudFetch(q, signal);
    if (response.status === 404) return { unavailable: true };
    const body = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error(body?.error?.message ?? `HTTP ${response.status}`), { code: "search/cloud" });
    return { documents: Array.isArray(body?.documents) ? body.documents : [], memories: Array.isArray(body?.memories) ? body.memories : [] };
  }

  return {
    allowed,
    toolLocal,
    async canRead(callerId, id) {
      return !excluded(id, (await team(callerId)).owner(id) ?? { kind: "agent" }, archived());
    },
    async handle(body, signal) {
      const op = body?.op;
      if (op === "local") return local(body.q, body.archived === true);
      if (op === "cloud") return cloud(body.q, signal);
      if (op === "open") {
        const path = body.path;
        if (!allowed.has(path) || !isAbsolute(path)) throw Object.assign(new Error("Not found"), { code: "search/not-found" });
        const info = await statFile(path);
        if (info === undefined || !info.isFile()) throw Object.assign(new Error(`${basename(path)} is not on the computer any more`), { code: "search/missing" });
        await open(path, body.reveal === true);
        return { opened: true };
      }
      throw invalid(`Unknown op ${String(op)}`);
    },
  };
}

/** macOS 用 sips 缩成最长边 96px 的 PNG，缓存在临时目录；别的系统、缩不了时给原图（不超过 THUMB_MAX_BYTES）。path 是绝对路径。 */
export async function thumbnail(path, info, { platform = process.platform, dir = join(tmpdir(), "qiao-search-thumbs"), edge = 96, resize, run = execFile, originalFallback = true } = {}) {
  if ((platform === "darwin" || resize) && isAbsolute(path)) {
    const out = join(dir, `${createHash("sha256").update(`${path}\0${info.mtimeMs}\0${info.size}`).digest("hex").slice(0, 32)}.png`);
    const made = await stat(out).catch(() => undefined);
    if (made?.isFile()) return { path: out, type: "image/png" };
    try {
      await mkdir(dir, { recursive: true });
      if (platform === "darwin") {
        await new Promise((resolve, reject) => run("sips", ["-s", "format", "png", "-Z", String(edge), path, "--out", out], { timeout: 5000 }, (error) => (error ? reject(error) : resolve())));
      } else {
        await resize(path, out, edge);
      }
      return { path: out, type: "image/png" };
    } catch {
      // 落到原图
    }
  }
  if (!originalFallback || info.size > THUMB_MAX_BYTES) return null;
  return { path, type: IMAGE_TYPES[extname(path).toLowerCase()] };
}

/**
 * GET api/qiao-search/thumb?path= 的本体。
 * @param allowed - () => 白名单（createAllowList），还没有时 null。
 * @param makeThumb - async (path, info) => `{ path, type }` 或 null。
 */
export async function thumbResponse(request, allowed, makeThumb = thumbnail) {
  const missing = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const path = new URL(request.url).searchParams.get("path") ?? "";
  const list = allowed();
  if (list === null || list === undefined || !isAbsolute(path) || !list.has(path) || !Object.hasOwn(IMAGE_TYPES, extname(path).toLowerCase())) return missing();
  const info = await stat(path).catch(() => undefined);
  if (info === undefined || !info.isFile()) return missing();
  const thumb = await makeThumb(path, info);
  if (thumb === null) return missing();
  // 长度取真正发出去的那个文件（打开后 fstat），不取之前 stat 的。
  let handle;
  try {
    handle = await openFile(thumb.path, "r");
    const sent = await handle.stat();
    if (!sent.isFile() || sent.size > THUMB_MAX_BYTES) {
      await handle.close();
      return missing();
    }
    const body = Readable.toWeb(handle.createReadStream({ autoClose: true }));
    return new Response(body, { status: 200, headers: { "content-type": thumb.type, "content-length": String(sent.size), "cache-control": "private, max-age=300" } });
  } catch {
    await handle?.close().catch(() => {});
    return missing();
  }
}

/**
 * GET api/qiao-search/face?bot= 的本体。
 * @param bot - () => qiao.bot 全局（可能 undefined）。
 */
export async function faceResponse(request, bot = () => globalThis[BOT]) {
  const id = new URL(request.url).searchParams.get("bot") ?? "";
  let face = null;
  try {
    face = id === "" ? null : await bot()?.avatar?.(id) ?? null;
  } catch {
    face = null;
  }
  if (face === null || typeof face.type !== "string" || face.body === undefined) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  // 地址里带着 v（头像的键），头像换了地址就变：可以放心缓存。
  return new Response(face.body, { status: 200, headers: { "content-type": face.type, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'" } });
}

export function apply(ctx, config) {
  installSessionSearch(ctx, (message) => console.warn("dsh-qiao-search:", message));
  const text = (value) => (typeof value === "string" ? value : "");
  const baseUrl = text(config?.kbBaseUrl).replace(/\/+$/, "");
  const apiKey = text(config?.kbApiKey);
  let sessionQuery = null;
  ctx.inject(["sessionQuery"], (scope) => {
    sessionQuery = scope.sessionQuery;
    scope.effect(() => () => {
      sessionQuery = null;
    }, "qiao-search: session query");
  });
  let registry = null;
  ctx.inject(["workspaceRegistry"], (scope) => {
    registry = scope.workspaceRegistry;
    scope.effect(() => () => {
      registry = null;
    }, "qiao-search: workspaces");
  });
  const workspaces = () => {
    try {
      const list = registry?.list?.();
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  };
  const archived = () => {
    try {
      return new Set(registry?.archivedSessionIds ?? []);
    } catch {
      return new Set();
    }
  };
  const readEvents = async (id, from = 0, signal) => {
    const query = sessionQuery;
    if (!canInspectLog(query)) return undefined;
    // 只取 from 起的新事件（增量）；按下标切，from 超过末尾时是空数组。
    const timeout = AbortSignal.timeout(10_000);
    const events = await inspectLog(query, id, (session) => [...session.snapshotEvents(from)], signal ? AbortSignal.any([signal, timeout]) : timeout);
    return Array.isArray(events) ? events : undefined;
  };
  // 索引在内存里，每次启动重建：插件起来 WARM_DELAY_MS 后在后台开始建（分批让出，同查询时一样），
  // 第一次 ⌘K 通常就不用等；没建完时第一次查询照旧现建（ensureIndex 只建一次）。
  let index = null;
  let indexReady = null;
  const ensureIndex = () => indexReady ??= import("node:sqlite").then(({ DatabaseSync }) => {
    index = createSessionIndex({ DatabaseSync, listSnapshots: () => ctx.sessionPersistence.list(), readEvents });
    return index;
  }, (error) => {
    console.warn("dsh-qiao-search: node:sqlite is unavailable, sessions are not searched:", error instanceof Error ? error.message : error);
    return null;
  });
  ctx.effect(() => scheduleWarmUp(() => ensureIndex().then((made) => made?.sync()).catch((error) => console.warn("dsh-qiao-search: indexing sessions failed:", error instanceof Error ? error.message : error))), "qiao-search: background indexing");
  const rg = resolveRg();
  const project = rg === null ? null : createProjectFiles({ list: (root) => listFiles(rg, root) });
  if (rg === null) console.warn("dsh-qiao-search: the packaged ripgrep was not found, project files are not searched");
  const cloudFetch = baseUrl === "" || apiKey === "" ? null : (q, signal) => fetch(`${baseUrl}/v1/find?${new URLSearchParams({ q, limit: "10" })}`, {
    headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
    signal: signal === undefined ? AbortSignal.timeout(CLOUD_TIMEOUT_MS) : AbortSignal.any([signal, AbortSignal.timeout(CLOUD_TIMEOUT_MS)]),
  });
  let handler = null;
  const handlerReady = () => ensureIndex().then((made) => handler ??= createHandler({ index: made, project, workspaces, archived, cloudFetch }));
  ctx.inject(["tools", "agentPresets"], async (scope) => {
    const { dshImport } = await import("../qiao-bot/src/dsh/load.js");
    const { defineTool } = await dshImport("@deepseek-ai/dsh-tools");
    const available = (agent) => searchToolAvailable(agent, (session) => scope.agentPresets.presetForSession(session));
    const tool = createSearchTool({
      handlerReady,
      available,
      async readContext(callerId, id, seq, signal) {
        if (!await (await handlerReady()).canRead(callerId, id)) return null;
        return contextAround(await readEvents(id, 0, signal), seq);
      },
    });
    // dsh 0.3.0 没有 register 的 when 了：按 agent 用 tools.restrict 拿掉（registerToolWhen）。
    scope.effect(() => registerToolWhen(scope, defineTool(tool), ({ agent }) => available(agent), (message) => console.warn("dsh-qiao-search:", message)), "qiao-search: search_sessions");
  });
  ctx.effect(() => () => index?.close(), "qiao-search: index");
  const reply = (value) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE,
    methods: ["POST"],
    requestBody: "buffered",
    fetch: async (request) => {
      let body;
      try {
        body = await request.json();
      } catch {
        body = {};
      }
      try {
        return reply({ ok: true, value: await (await handlerReady()).handle(body, request.signal) });
      } catch (error) {
        const aborted = error?.name === "AbortError" || error?.name === "TimeoutError" || request.signal?.aborted;
        const code = typeof error?.code === "string" && error.code.startsWith("search/") ? error.code : aborted ? "search/aborted" : "search/failed";
        if (code === "search/failed") console.warn("dsh-qiao-search: search failed:", error instanceof Error ? error.message : error);
        return reply({ ok: false, error: { code, message: error instanceof Error ? error.message : String(error) } });
      }
    },
  }), "qiao-search: api route");
  ctx.effect(() => ctx.connection.fetch.register({
    path: THUMB_ROUTE,
    methods: ["GET"],
    // 必须写：不写时 dsh 的桥把请求体当流接上，GET 带 body 的 Request 构造直接抛错，回 400（缩略图一直是灰块）。
    requestBody: "buffered",
    fetch: (request) => thumbResponse(request, () => handler?.allowed ?? null),
  }), "qiao-search: thumbnails");
  ctx.effect(() => ctx.connection.fetch.register({
    path: FACE_ROUTE,
    methods: ["GET"],
    requestBody: "buffered",
    fetch: (request) => faceResponse(request),
  }), "qiao-search: Bot avatars");
}

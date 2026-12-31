/**
 * dsh-qiao-sessions 的 node 半边：删除会话。dsh 只有「归档」（会话藏起来，文件还在），没有删除。
 * 浏览器半边先照常归档（还有在跑的工作或定时任务时先列给用户，确认后带 stopActivity 归档；当前打开的会话会被关掉），再请求这里把会话的文件夹从
 * 会话存储里删掉，连同它派生的子 Agent 会话（header.parentSession 指向它的，逐层往下）。
 *
 * 会话存储每个会话一个文件夹：`<存储根>/<项目目录>/<会话 id>/`，路径由 `sessionPersistence.locate(header)`
 * 给出（日志文件所在的目录即会话文件夹）。dsh 每次列会话都重新扫磁盘，搜索索引对账时也会删掉不在的会话，
 * 所以删掉文件夹后列表自然不再有它。归档集合里留下的 id 不用清：dsh 对找不到会话的归档 id 照常处理。
 *
 * 只删已归档的会话：归档那一步做过「是否还在运行」的检查，这里不再重复。
 *
 * 本次运行里打开过的会话还加载在 dsh 内存里（dsh 没有单独卸载一个会话的接口），文件删了它仍在会话列表里，
 * 「显示已归档」时会冒出来，直到 dsh 重启。所以这里记下本次运行删掉的 id，经 `webserver/index-inject` 作为
 * 全局 `__QIAO_DELETED_SESSIONS__` 写进网页，浏览器半边把这些行藏起来。
 */
import { rm } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { requestRejection } from "../qiao-bot/src/dsh/connection.js";

export const name = "qiao-sessions";

export const PREFIX = "/qiao-sessions/v1";
/** 给别的插件（手机 Agent 模式的 agent-host）用的服务：`globalThis[SERVICE] = { delete(sessionId), deleted() }`（插件之间不互相 import）。 */
export const SERVICE = Symbol.for("qiao.sessions");

export class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * 要删的会话：rootId 和它派生的子会话（parentSession 逐层往下），rootId 在最前。
 * @param headers - 存储里所有会话的 header。
 * @param rootId - 用户点删除的会话。
 * @returns 会话 id 列表；rootId 不在 headers 里时只有它自己。
 */
export function sessionTree(headers, rootId) {
  const children = new Map();
  for (const header of headers) {
    if (typeof header.parentSession !== "string") continue;
    const list = children.get(header.parentSession) ?? [];
    list.push(header.id);
    children.set(header.parentSession, list);
  }
  const ids = [rootId];
  const seen = new Set(ids);
  for (let i = 0; i < ids.length; i++) {
    for (const child of children.get(ids[i]) ?? []) {
      if (seen.has(child)) continue;
      seen.add(child);
      ids.push(child);
    }
  }
  return ids;
}

/**
 * 会话文件夹：locate 给出的日志文件所在目录。只认存储根下正好两层（项目目录/会话目录）的路径，
 * 别的一律拒绝，免得 dsh 改了布局时删错地方。
 * @param persistence - dsh 的 sessionPersistence。
 * @param header - 会话的 header。
 * @returns 会话文件夹的绝对路径。
 */
export function sessionDir(persistence, header) {
  if (typeof persistence?.locate !== "function" || typeof persistence.root !== "string") {
    throw new HttpError(501, "unsupported", "Session storage does not expose its layout.");
  }
  const located = persistence.locate(header);
  if (typeof located?.path !== "string" || !isAbsolute(located.path)) {
    throw new HttpError(501, "unsupported", "Session storage returned no log path.");
  }
  const dir = dirname(resolve(located.path));
  const parts = relative(resolve(persistence.root), dir).split(sep);
  if (parts.length !== 2 || parts.some((part) => part === "" || part === "..")) {
    throw new HttpError(501, "unsupported", `Unexpected session folder ${dir}.`);
  }
  return dir;
}

/**
 * 删除一个已归档的会话和它的子会话的文件夹。
 * @param deps.registry - dsh 的 workspaceRegistry（读归档集合）。
 * @param deps.persistence - dsh 的 sessionPersistence。
 * @param deps.remove - (dir) => Promise<void>，测试时替换。
 * @param sessionId - 要删的会话。
 * @returns `{ deleted }`：删掉了文件夹的会话 id。会话从没写进存储（空白会话）时为空。
 */
export async function deleteSession(deps, sessionId) {
  if (typeof sessionId !== "string" || sessionId === "") throw new HttpError(400, "bad_request", "sessionId is required.");
  if (!deps.registry.archivedSessionIds.includes(sessionId)) {
    throw new HttpError(409, "not_archived", "Archive the session before deleting it.");
  }
  const headers = (await deps.persistence.list()).map((snapshot) => snapshot.header);
  const byId = new Map(headers.map((header) => [header.id, header]));
  const ids = sessionTree(headers, sessionId).filter((id) => byId.has(id));
  const dirs = ids.map((id) => sessionDir(deps.persistence, byId.get(id)));
  const remove = deps.remove ?? ((dir) => rm(dir, { recursive: true, force: true }));
  for (const dir of dirs) await remove(dir);
  return { deleted: ids };
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 4096) throw new HttpError(413, "too_large", "Request body is too large.");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "bad_request", "Request body must be JSON.");
  }
}

/**
 * @param deps.reject - (req) => 拒绝用的状态码或 undefined（dsh 的连接鉴权）。
 * @param deps.registry / deps.persistence - 见 deleteSession。
 * @param deps.onDeleted - (ids) => void，删除成功后收到这次删掉的会话 id（含没写进存储的那个）。
 */
export function createRoutes(deps) {
  const onDeleted = deps.onDeleted ?? (() => {});
  return async (req, res) => {
    const rejection = deps.reject(req);
    if (rejection !== undefined) {
      res.statusCode = rejection;
      res.end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const rest = url.pathname.slice(PREFIX.length + 1);
    if (req.method !== "POST" || rest !== "delete") {
      send(res, 404, { error: { code: "not_found", message: "Not found." } });
      return;
    }
    if (req.headers["x-qiao-sessions"] !== "1") {
      send(res, 403, { error: { code: "forbidden", message: "Missing x-qiao-sessions header." } });
      return;
    }
    try {
      const body = await readJson(req);
      const result = await deleteSession(deps, body?.sessionId);
      onDeleted([body.sessionId, ...result.deleted]);
      send(res, 200, result);
    } catch (error) {
      if (error instanceof HttpError) {
        send(res, error.status, { error: { code: error.code, message: error.message } });
        return;
      }
      send(res, 500, { error: { code: "failed", message: error instanceof Error ? error.message : String(error) } });
    }
  };
}

export function apply(ctx) {
  const deleted = new Set();
  ctx.on("webserver/index-inject", (table) => {
    table.push({ kind: "global", name: "__QIAO_DELETED_SESSIONS__", value: [...deleted] });
  });
  ctx.inject(["webServer", "connection", "workspaceRegistry", "sessionPersistence"], (scope) => {
    const handler = createRoutes({
      reject: (req) => requestRejection(scope.connection, req),
      registry: scope.workspaceRegistry,
      persistence: scope.sessionPersistence,
      onDeleted: (ids) => {
        for (const id of ids) deleted.add(id);
      },
    });
    scope.effect(() => scope.webServer.register({ kind: "prefix", path: PREFIX, handler }), `qiao-sessions: ${PREFIX}`);
    // 手机删会话（已经归档了的，同网页）：删完记进 deleted，列表据此藏掉还在 dsh 内存里的那几个
    scope.effect(() => {
      const service = {
        delete: async (sessionId) => {
          const result = await deleteSession({ registry: scope.workspaceRegistry, persistence: scope.sessionPersistence }, sessionId);
          for (const id of [sessionId, ...result.deleted]) deleted.add(id);
          return result;
        },
        deleted: () => new Set(deleted),
      };
      globalThis[SERVICE] = service;
      return () => {
        if (globalThis[SERVICE] === service) delete globalThis[SERVICE];
      };
    }, "qiao-sessions: service");
  });
}

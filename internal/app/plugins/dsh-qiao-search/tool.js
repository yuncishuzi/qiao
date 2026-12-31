// Model-facing search. The palette keeps its own response shape and file allowlist.
import { isAbsolute, normalize } from "node:path";
import { digest, normalizeQuery } from "./core.js";

export const SEARCH_TOOL = "qiao_search";
export const CATEGORIES = ["sessions", "files", "bot_memories", "knowledge_files"];
export const RESULT_LIMIT = 6;
const CONTEXT_RADIUS = 2;
const MAX_REMEMBERED = 100;
const INDEX_WAIT_MS = 30_000;
const exposedFiles = new WeakMap();

const clip = (text, limit = 180) => [...String(text ?? "").replace(/\s+/g, " ").trim()].slice(0, limit).join("");
const sourceOf = (row) => clip(row.bot?.name || row.room?.name || row.sessionTitle || row.title);
const remember = (set, value) => {
  if (typeof value !== "string" || value === "") return;
  set.delete(value);
  set.add(value);
  if (set.size > MAX_REMEMBERED) set.delete(set.values().next().value);
};

// The original present tool still resolves and validates the file. The Bot host
// can publish that exact returned path once a successful present records it.
export function isSearchFile(session, path) {
  return isAbsolute(path) && exposedFiles.get(session)?.has(normalize(path)) === true;
}

/** dsh-qiao-kb 的「无痕」：这个会话（含子代理）不读记忆。没有知识库插件时 false。 */
function incognitoSession(session) {
  try {
    return globalThis[Symbol.for("qiao.kb.scope")]?.incognito?.(session) === true;
  } catch {
    return false;
  }
}

/**
 * 无痕会话（dsh-qiao-kb，含无痕项目里的）的 id：别的会话搜不到它们（用户 12-17：无痕的内容不进别的对话）。
 * 搜的会话自己（和开它的会话）不算在里面。拿不到时空集合。
 */
function hiddenSessions(session) {
  let ids;
  try {
    ids = globalThis[Symbol.for("qiao.kb.scope")]?.incognitoIds?.();
  } catch {
    ids = undefined;
  }
  const hidden = new Set(ids instanceof Set ? ids : []);
  hidden.delete(session.id);
  if (typeof session.header?.parentSession === "string") hidden.delete(session.header.parentSession);
  return hidden;
}

export function contextAround(events, seq) {
  if (!Array.isArray(events) || !events.some((event) => event.seq === seq)) return null;
  const { docs } = digest({}, events);
  const before = docs.filter((doc) => doc.seq < seq).slice(-CONTEXT_RADIUS);
  const after = docs.filter((doc) => doc.seq >= seq).slice(0, CONTEXT_RADIUS + 1);
  if (after[0]?.seq !== seq) after.splice(CONTEXT_RADIUS);
  return [...before, ...after].map(({ seq, role, time, text }) => ({ seq, role, time, text: clip(text, 360) }));
}

export function waitForIndex(sync, signal, timeout = INDEX_WAIT_MS) {
  const deadline = AbortSignal.timeout(timeout);
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
  stop.throwIfAborted();
  let abort;
  const stopped = new Promise((_, reject) => {
    abort = () => reject(stop.reason);
    stop.addEventListener("abort", abort, { once: true });
  });
  return Promise.race([Promise.resolve().then(sync), stopped]).finally(() => stop.removeEventListener("abort", abort));
}

export function createSearchTool({ handlerReady, available, readContext }) {
  const seen = new WeakMap();
  return {
    name: SEARCH_TOOL,
    description: "Find earlier work by keyword in chats, delivered files, Bot memories or knowledge-base filenames. Use a hit's sessionId and seq with context to read nearby messages. Use present to hand over an existing file found here.",
    parameters: {
      op: { type: "string", enum: ["search", "context"], description: "Search is the default. Context needs sessionId and seq from a hit." },
      query: { type: "string", description: "A short name or phrase that appeared in the earlier work." },
      categories: { type: "array", items: { type: "string", enum: CATEGORIES }, description: "Omit to search all categories." },
      sessionId: { type: "string", description: "Session ID from a search result." },
      seq: { type: "integer", description: "Message or delivery sequence number from a hit." },
    },
    output: {
      schema: { type: "object", additionalProperties: true },
      render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const session = exec.agent?.session;
      if (!session || !available(exec.agent)) return { error: "Search is unavailable in this session." };
      if (args.op === "context") {
        if (!seen.get(session)?.has(args.sessionId) || !Number.isSafeInteger(args.seq) || args.seq < 0) {
          return { error: "Search first, then use a returned sessionId and seq." };
        }
        const messages = await readContext(session.id, args.sessionId, args.seq, exec.signal);
        return messages === null ? { error: "That part of the conversation is unavailable." } : { messages };
      }
      const query = normalizeQuery(args.query);
      if (query === "") return { error: "Enter a keyword to search for." };
      const categories = new Set(args.categories?.length ? args.categories : CATEGORIES);
      // 无痕会话（dsh-qiao-kb）不读记忆：Bot 和群的记忆也不搜。
      if (incognitoSession(session)) categories.delete("bot_memories");
      const handler = await handlerReady();
      const localRequested = CATEGORIES.slice(0, 3).some((category) => categories.has(category));
      let local, cloud;
      try {
        [local, cloud] = await Promise.all([
          localRequested ? handler.toolLocal(query, categories, session.id, exec.signal) : null,
          categories.has("knowledge_files") ? handler.handle({ op: "cloud", q: query }, exec.signal).catch(() => ({ unavailable: true })) : null,
        ]);
      } catch (error) {
        exec.signal?.throwIfAborted();
        // e.g. the Bot team isn't ready yet: say so, never search without the privacy check.
        return { error: "Search is unavailable right now. Try again in a moment." };
      }
      exec.signal?.throwIfAborted();
      const permitted = seen.get(session) ?? new Set();
      seen.set(session, permitted);
      const files = exposedFiles.get(session) ?? new Set();
      exposedFiles.set(session, files);
      const result = {};
      const hidden = hiddenSessions(session);
      if (categories.has("sessions")) result.sessions = local.sessions.filter((row) => !hidden.has(row.open?.at?.sessionId ?? row.id)).slice(0, RESULT_LIMIT).map((row) => {
        const at = row.open.at;
        const sessionId = at?.sessionId ?? row.id;
        remember(permitted, sessionId);
        return { source: sourceOf(row), kind: row.kind, time: at?.time ?? row.updatedAt, snippet: clip(row.snippet), sessionId, seq: at?.seq ?? null };
      });
      if (categories.has("files")) result.files = local.files.filter((row) => !hidden.has(row.sessionId)).slice(0, RESULT_LIMIT).map((row) => {
        remember(permitted, row.sessionId);
        if (!row.missing) remember(files, normalize(row.path));
        return { path: row.path, time: row.time, source: sourceOf(row), context: clip(row.ask || row.description || row.reply), missing: row.missing, sessionId: row.sessionId, seq: row.open.at?.seq ?? null };
      });
      if (categories.has("bot_memories")) result.botMemories = local.botMemories.slice(0, RESULT_LIMIT).map((row) => ({
        source: sourceOf(row), topic: clip(row.topic, 80), snippet: clip(row.text),
      }));
      if (cloud !== null) {
        result.knowledgeFiles = (cloud.documents ?? []).filter((doc) => typeof doc?.name === "string").slice(0, RESULT_LIMIT).map(({ id, name, status }) => ({
          id, name: clip(name), ...(typeof status === "string" ? { status: clip(status, 40) } : {}),
        }));
        if (cloud.unavailable) result.knowledgeFilesUnavailable = true;
      }
      return result;
    },
  };
}

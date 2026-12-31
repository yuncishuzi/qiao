/**
 * 主动推送的只读查询（知识库仓库设计稿 2026-11-29-qiao-proactive-push-design.md §2.2、§5）：
 * qiao-bot 的巡检经 `Symbol.for('qiao.connectors')` 上的 `readOnly(provider, query)` 读飞书、钉钉的待办和日程。
 *
 * - `query` 只能取下面表里的固定值，每个对应一条写死的列表 / 查询命令；调用方（和模型）选不了命令、给不了参数。
 * - 每条命令过一遍 tools.js 的 isWriteCommand，判成写的不跑（表写错了也挡住）。
 * - 超时 20 秒，失败就抛错，不重试。输出只留标题、时间、链接、状态和截短的描述。
 *
 * 命令按两家 CLI 的文档（lark-cli 的 skills/lark-task、lark-calendar；dws 的 skills/mono/references/products/todo、calendar）：
 *   飞书 tasks.mine     lark-cli task +get-my-tasks --complete=false --due-end <3 天后> --as user --format json
 *   飞书 calendar.next  lark-cli calendar +agenda --start <现在> --end <36 小时后> --as user --format json
 *   钉钉 tasks.mine     dws todo task list --page 1 --size 50 --status false --format json
 *   钉钉 calendar.next  dws calendar event list --start <现在> --end <36 小时后> --limit 100 --format json
 * 输出字段两家的文档写得不全，下面按常见的几种名字都认（normalize*）。
 */
import { isWriteCommand } from "./tools.js";

export const READ_ONLY_TIMEOUT_MS = 20_000;
export const QUERIES = /** @type {const} */ (["tasks.mine", "calendar.next"]);
const DAY_MS = 24 * 60 * 60_000;
const DESCRIPTION_MAX = 500;

/** 带本地时区偏移的 ISO 时间（两家都认 ISO 8601）。 */
export function isoLocal(ms) {
  const date = new Date(ms);
  const pad = (n) => String(Math.trunc(Math.abs(n))).padStart(2, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(offset / 60)}:${pad(offset % 60)}`;
}

/**
 * 一次查询的命令参数（不含钉钉由 runFor 补上的 --profile）。
 * @returns 参数数组；provider / query 不认识时 undefined。
 */
export function readOnlyArgs(provider, query, now = Date.now()) {
  if (provider === "feishu") {
    if (query === "tasks.mine") return ["task", "+get-my-tasks", "--complete=false", "--due-end", isoLocal(now + 3 * DAY_MS), "--as", "user", "--format", "json"];
    if (query === "calendar.next") return ["calendar", "+agenda", "--start", isoLocal(now), "--end", isoLocal(now + 36 * 60 * 60_000), "--as", "user", "--format", "json"];
  }
  if (provider === "dingtalk") {
    if (query === "tasks.mine") return ["todo", "task", "list", "--page", "1", "--size", "50", "--status", "false", "--format", "json"];
    if (query === "calendar.next") return ["calendar", "event", "list", "--start", isoLocal(now), "--end", isoLocal(now + 36 * 60 * 60_000), "--limit", "100", "--format", "json"];
  }
  return undefined;
}

const LIST_KEYS = ["items", "tasks", "todoCards", "todos", "events", "event_list", "list", "records", "instances", "data", "result"];
/** 输出里那一串条目：按常见的键找，找不到时取第一个对象数组（最多往下三层）。 */
export function listIn(json, depth = 0) {
  if (Array.isArray(json)) return json.filter((item) => item !== null && typeof item === "object");
  if (json === null || typeof json !== "object" || depth > 3) return [];
  for (const key of LIST_KEYS) {
    const value = json[key];
    if (Array.isArray(value)) return value.filter((item) => item !== null && typeof item === "object");
  }
  for (const key of LIST_KEYS) {
    if (json[key] !== null && typeof json[key] === "object") {
      const found = listIn(json[key], depth + 1);
      if (found.length > 0) return found;
    }
  }
  return [];
}

/** 时间：毫秒或秒的数字（字符串也认）、ISO、{ timestamp | date_time | dateTime | date }。 */
export function timeOf(value) {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value === "object") {
    for (const key of ["timestamp", "date_time", "dateTime", "datetime", "time", "date"]) {
      const found = timeOf(value[key]);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (typeof value === "number" || /^\d+$/.test(String(value))) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return n < 1e12 ? n * 1000 : n;
  }
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : undefined;
}

const first = (item, keys) => {
  for (const key of keys) {
    const value = item?.[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
};
const text = (value, max = 200) => {
  const flat = String(value ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};
const link = (value) => (typeof value === "string" && /^https?:\/\//i.test(value) ? value : undefined);

/** 一条待办 → { id, title, due?, done, url?, description? }；没有 id 或标题的丢掉。 */
export function normalizeTask(item) {
  const id = first(item, ["guid", "task_guid", "taskId", "task_id", "id"]);
  const title = first(item, ["summary", "subject", "title", "name", "content"]);
  if (id === undefined || title === undefined) return undefined;
  const completed = first(item, ["completed_at", "completedAt", "finishTime"]);
  const status = String(first(item, ["status", "taskStatus"]) ?? "").toLowerCase();
  const done = item.done === true || item.isDone === true || item.completed === true || item.finished === true
    || (completed !== undefined && completed !== "0" && completed !== 0) || ["done", "completed", "finished", "true"].includes(status);
  const due = timeOf(first(item, ["due", "due_time", "dueTime", "due_at", "dueAt", "deadline", "end_time"]));
  const description = first(item, ["description", "desc", "note", "notes"]);
  return {
    id: String(id),
    title: text(title),
    ...(due === undefined ? {} : { due }),
    done,
    ...(link(first(item, ["url", "app_link", "applink", "appLink", "detailUrl", "detail_url", "link"])) ? { url: link(first(item, ["url", "app_link", "applink", "appLink", "detailUrl", "detail_url", "link"])) } : {}),
    ...(description === undefined ? {} : { description: text(description, DESCRIPTION_MAX) }),
  };
}

/** 一条日程 → { id, title, start?, end?, url?, description? }。 */
export function normalizeEvent(item) {
  const id = first(item, ["event_id", "eventId", "id", "instance_id"]);
  const title = first(item, ["summary", "title", "subject", "name"]);
  if (id === undefined || title === undefined) return undefined;
  const start = timeOf(first(item, ["start_time", "startTime", "start", "begin_time", "beginTime"]));
  const end = timeOf(first(item, ["end_time", "endTime", "end"]));
  const url = link(first(item, ["app_link", "applink", "appLink", "url", "htmlLink", "link", "detailUrl"]));
  const description = first(item, ["description", "desc"]);
  return {
    id: String(id),
    title: text(title),
    ...(start === undefined ? {} : { start }),
    ...(end === undefined ? {} : { end }),
    ...(url ? { url } : {}),
    ...(description === undefined ? {} : { description: text(description, DESCRIPTION_MAX) }),
  };
}

/**
 * readOnly 的实现。
 * @param deps.connected - provider → 这一家现在连着没有。
 * @param deps.run - (provider, args, { timeoutMs }) → 解析后的 JSON（runCli）。
 * @returns { items } 或抛错。
 */
export function createReadOnly({ connected, run, now = Date.now }) {
  return async (provider, query) => {
    if (provider !== "feishu" && provider !== "dingtalk") throw new Error("unknown provider");
    if (!QUERIES.includes(query)) throw new Error("unknown query");
    if (!connected(provider)) throw new Error("not connected");
    const args = readOnlyArgs(provider, query, now());
    if (args === undefined || isWriteCommand(args)) throw new Error("not a read-only query");
    const json = await run(provider, args, { timeoutMs: READ_ONLY_TIMEOUT_MS });
    const normalize = query === "tasks.mine" ? normalizeTask : normalizeEvent;
    return { items: listIn(json).map(normalize).filter(Boolean).slice(0, 100) };
  };
}

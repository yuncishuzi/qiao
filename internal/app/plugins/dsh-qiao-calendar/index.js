/**
 * dsh-qiao-calendar 的 node 半边：给 agent 读写用户 Mac 上系统日历的工具 calendar_list / calendar_create /
 * calendar_update / calendar_delete（改和删都先经 dsh 的审批，用户点允许才落盘），
 * 和扩展页「日历」卡片（client.js）读写开关用的本机接口。
 *
 * 日历由 Qiao 的 Go 外壳经 EventKit 读写。外壳在启动 dsh 时给出 QIAO_CALENDAR_API（http://127.0.0.1:PORT/calendar）
 * 、QIAO_CALENDAR_TOKEN 和 QIAO_CALENDAR_ENABLED；每次调用 POST { op, args }，带 `Authorization: Bearer <token>`，
 * 回 `{ ok: true, value }` 或 `{ ok: false, error: { code, message } }`。
 * 外壳在 macOS 上总是起这个接口（开关关着也起，卡片要靠它把开关打开），关着时只拒绝日历操作；
 * QIAO_CALENDAR_ENABLED 为 "0" 或前两个变量缺失（非 macOS、外壳没起服务）时，一个工具都不注册。
 *
 * 卡片的接口挂在 dsh web server 的 `/qiao-calendar/v1/*`，与 dsh-qiao-extensions 同一套防护：先过 dsh 的
 * Host/Origin 围栏与浏览器登录凭证（`connection.requestRejection`），写操作另要求自定义头 `x-qiao-calendar: 1`。
 * 网页只能读写开关（op=settings），读不到日程、建不了日程。
 *
 * POST settings   body `{ enabled? }` → 转给外壳 `{ op: "settings", args: { enabled? } }`；
 *                 不带 enabled 是读。回 `{ ok, value: { enabled } }` 或 `{ ok: false, error }`
 *
 * 只用 Node 标准库：本插件用绝对路径加载，解析不到 dsh 的依赖。
 */

import { requestRejection } from "../qiao-bot/src/dsh/connection.js";

export const name = "qiao-calendar";

export const PREFIX = "/qiao-calendar/v1";

export const TOOL_NAMES = ["calendar_list", "calendar_create", "calendar_update", "calendar_delete"];

/** 外壳第一次访问日历时系统会弹窗问用户，等用户点完要一会儿。 */
const REQUEST_MS = 120_000;
const TIMEOUT_MS = REQUEST_MS + 10_000;
/** 改 / 删要等用户在审批卡上点，给足。 */
const APPROVAL_TIMEOUT_MS = 10 * 60_000 + TIMEOUT_MS;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const DEFAULT_MINUTES = 30;
const MAX_ALARM_MINUTES = 40_320; // 28 天
const MAX_INTERVAL = 365;
const FREQUENCIES = ["daily", "weekly", "monthly", "yearly"];
const FREQUENCY_TEXT = { daily: "天", weekly: "周", monthly: "月", yearly: "年" };

//#region 错误

const EVENT_NOT_FOUND = "这条日程已经不在了（可能被改过或删掉），请重新列一次日历。";

/** 带 code 的错误：工具抛给 dsh，message 给模型转告用户，code 是外壳的原错误码（本地校验是 invalid_argument）。 */
export class CalendarError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CalendarError";
    this.code = code;
  }
}

function invalid(message) {
  return new CalendarError("invalid_argument", message);
}

/**
 * 外壳的错误 → 一句人话。
 * @param error - 外壳回的 `{ code, message, calendar? }`。
 * @param args - 这次调用的参数（日历名从这里补）。
 * @param op - 外壳的 op（只读日历按建 / 改 / 删说不同的话）。
 */
export function errorMessage(error, args = {}, op = "create") {
  const code = typeof error?.code === "string" ? error.code : "";
  const detail = typeof error?.message === "string" ? error.message.trim() : "";
  const named = typeof error?.calendar === "string" && error.calendar !== "" ? error.calendar : typeof args?.calendar === "string" && args.calendar !== "" ? args.calendar : "";
  switch (code) {
    case "permission_denied":
      return "Qiao 还没有日历权限。请在 系统设置 → 隐私与安全性 → 日历 里打开 Qiao，然后重试。";
    case "permission_restricted":
      return "这台电脑的日历访问被系统限制（家长控制或描述文件），Qiao 用不了。";
    case "calendar_read_only":
      if (op === "update") return `「${named || "这个日历"}」是只读日历（订阅或共享），里面的日程不能修改。`;
      if (op === "delete") return `「${named || "这个日历"}」是只读日历（订阅或共享），里面的日程不能删除。`;
      return `「${named || "这个日历"}」是只读日历（订阅或共享），不能往里建日程。`;
    case "event_not_found":
      return EVENT_NOT_FOUND;
    case "calendar_not_found":
      // 点名的日历找不到，和系统里一个可写日历都没有，是两件事。
      return named
        ? `系统日历里没有「${named}」。先用 calendar_list 看有哪些日历，再用列出的 id 或名字。`
        : "系统里没有可写的日历，请在系统日历里至少保留一个可写日历。";
    case "too_many_occurrences":
      return "重复次数超过 100 次上限，请在 until 里给个结束日期。";
    case "invalid_argument":
      return detail ? `日历参数不对：${detail}。改正后再试。` : "日历参数不对，改正后再试。";
    case "calendar_disabled":
      return "日历还没打开：请在扩展页里打开「日历」，然后重启 Qiao。";
    case "unsupported_platform":
      return "此功能目前只支持 macOS。";
    case "unsupported":
      return "这个版本的 Qiao 还不支持这个日历操作，需要更新 Qiao。";
    default:
      return detail ? `Qiao 的日历服务出错了：${detail}` : "Qiao 的日历服务没有正常回应，请稍后重试；一直不行就重启 Qiao。";
  }
}

//#endregion

//#region 时间

const STAMP = /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|z|[+-]\d{2}:\d{2}))?$/;

/**
 * 解析 RFC3339 时间（必须带时区偏移），`dateOnly` 时也认 `YYYY-MM-DD`。
 * @returns `{ y, mo, d, h, mi, s, offset, ms }`；offset 是分钟，日期没有时间时为 null，ms 是时刻（只有日期时按 UTC 零点）。
 */
export function parseStamp(value, { dateOnly = false } = {}) {
  if (typeof value !== "string") return null;
  const m = STAMP.exec(value.trim());
  if (m === null) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const hasTime = m[4] !== undefined;
  if (!hasTime && !dateOnly) return null;
  const [h, mi, s] = hasTime ? [Number(m[4]), Number(m[5]), Number(m[6] ?? 0)] : [0, 0, 0];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null;
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCMonth() !== mo - 1) return null; // 2 月 30 日之类
  let offset = null;
  if (hasTime) {
    const z = m[8];
    offset = z === "Z" || z === "z" ? 0 : (z[0] === "-" ? -1 : 1) * (Number(z.slice(1, 3)) * 60 + Number(z.slice(4, 6)));
  }
  const ms = Date.UTC(y, mo - 1, d, h, mi, s) - (offset ?? 0) * 60_000;
  return { y, mo, d, h, mi, s, offset, ms };
}

const pad = (n) => String(n).padStart(2, "0");

/** 时刻 + 时区偏移（分钟）→ RFC3339，墙上时间按这个偏移写。 */
export function formatStamp(ms, offset) {
  const t = new Date(ms + offset * 60_000);
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  const zone = offset === 0 ? "Z" : `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}T${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}${zone}`;
}

function validZone(zone) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

//#endregion

//#region 参数校验（不合格的在本地就拒，不发请求）

function optionalText(args, key, out) {
  const value = args?.[key];
  if (value === undefined || value === null) return;
  if (typeof value !== "string") throw invalid(`${key} 要是文字`);
  const trimmed = value.trim();
  if (trimmed !== "") out[key] = trimmed;
}

/** calendar_list 的参数 → 发给外壳的 args。 */
export function listArgs(args = {}) {
  const out = {};
  for (const key of ["from", "to"]) {
    const value = args?.[key];
    if (value === undefined || value === null || value === "") continue;
    if (parseStamp(value) === null) throw invalid(`${key} 要是带时区的 RFC3339 时间，如 2026-11-05T00:00:00+08:00`);
    out[key] = value.trim();
  }
  if (out.from && out.to && parseStamp(out.to).ms < parseStamp(out.from).ms) throw invalid("to 不能早于 from");
  optionalText(args, "calendar", out);
  const limit = args?.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw invalid(`limit 要是 1 到 ${MAX_LIMIT} 之间的整数`);
  out.limit = limit;
  return out;
}

/** calendar_create 的参数 → 发给外壳的 args（end 不给时按 start 后 30 分钟补上）。 */
export function createArgs(args = {}) {
  const title = typeof args?.title === "string" ? args.title.trim() : "";
  if (title === "") throw invalid("要给日程一个标题（title）");
  const allDay = args?.allDay === true;
  if (args?.allDay !== undefined && typeof args.allDay !== "boolean") throw invalid("allDay 要是 true 或 false");
  if (args?.start === undefined || args?.start === null || args?.start === "") throw invalid("要给开始时间（start）");
  const start = parseStamp(args.start, { dateOnly: allDay });
  if (start === null) {
    throw invalid(allDay ? "start 要是日期 2026-11-05 或带时区的 RFC3339 时间" : "start 要是带时区的 RFC3339 时间，如 2026-11-05T14:00:00+08:00；全天日程带 allDay: true");
  }
  const out = { title, start: args.start.trim(), allDay };
  if (args?.end !== undefined && args?.end !== null && args?.end !== "") {
    const end = parseStamp(args.end, { dateOnly: allDay });
    if (end === null) throw invalid(allDay ? "end 要是日期或带时区的 RFC3339 时间" : "end 要是带时区的 RFC3339 时间");
    if (end.ms < start.ms) throw invalid("结束时间（end）早于开始时间（start）");
    out.end = args.end.trim();
  } else if (!allDay) {
    out.end = formatStamp(start.ms + DEFAULT_MINUTES * 60_000, start.offset);
  }
  for (const key of ["location", "notes", "calendar"]) optionalText(args, key, out);
  optionalText(args, "timezone", out);
  if (out.timezone !== undefined && !validZone(out.timezone)) throw invalid(`timezone「${out.timezone}」不是有效的时区名，要像 Asia/Shanghai 这样`);
  if (args?.recurrence !== undefined && args?.recurrence !== null) out.recurrence = recurrenceArgs(args.recurrence, start);
  if (args?.alarmMinutesBefore !== undefined && args?.alarmMinutesBefore !== null) {
    const minutes = args.alarmMinutesBefore;
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_ALARM_MINUTES) throw invalid(`alarmMinutesBefore 要是 0 到 ${MAX_ALARM_MINUTES} 之间的整数（分钟）`);
    out.alarmMinutesBefore = minutes;
  }
  return out;
}

function recurrenceArgs(rec, start) {
  if (typeof rec !== "object" || Array.isArray(rec)) throw invalid("recurrence 要是对象，如 { frequency: \"weekly\" }");
  if (!FREQUENCIES.includes(rec.frequency)) throw invalid(`recurrence.frequency 要是 ${FREQUENCIES.join(" / ")} 之一`);
  const out = { frequency: rec.frequency };
  if (rec.interval !== undefined && rec.interval !== null) {
    if (!Number.isInteger(rec.interval) || rec.interval < 1 || rec.interval > MAX_INTERVAL) throw invalid(`recurrence.interval 要是 1 到 ${MAX_INTERVAL} 之间的整数`);
    out.interval = rec.interval;
  }
  if (rec.until !== undefined && rec.until !== null && rec.until !== "") {
    const until = parseStamp(rec.until, { dateOnly: true });
    if (until === null) throw invalid("recurrence.until 要是日期 2026-12-31 或带时区的 RFC3339 时间");
    if (until.ms < start.ms - 24 * 3600_000) throw invalid("recurrence.until 早于开始时间");
    out.until = rec.until.trim();
  }
  return out;
}

//#endregion

//#region 结果写成文字

/** 「11月5日」，不是今年时带年份。 */
function dayText(p, year) {
  return `${p.y !== year ? `${p.y}年` : ""}${p.mo}月${p.d}日`;
}

function clock(p) {
  return `${pad(p.h)}:${pad(p.mi)}`;
}

/**
 * 一段时间写成「11月5日 14:00–15:00」「11月5日 全天」「11月5日–11月7日 全天」。
 * 按外壳给的时间串里的墙上时间写（外壳给的是这台 Mac 所在时区）。
 */
export function spanText(start, end, allDay, year = new Date().getFullYear()) {
  const a = parseStamp(start, { dateOnly: true });
  if (a === null) return String(start ?? "");
  const b = parseStamp(end, { dateOnly: true });
  if (allDay) {
    // 全天日程的结束：EventKit 给最后一天的 23:59:59，有的写法给第二天零点（不含），都算到前一天为止。
    let last = b;
    if (b !== null && b.h === 0 && b.mi === 0 && b.s === 0 && b.ms > a.ms) {
      const prev = new Date(Date.UTC(b.y, b.mo - 1, b.d - 1));
      last = { y: prev.getUTCFullYear(), mo: prev.getUTCMonth() + 1, d: prev.getUTCDate() };
    }
    const same = last === null || (last.y === a.y && last.mo === a.mo && last.d === a.d);
    return same ? `${dayText(a, year)} 全天` : `${dayText(a, year)}–${dayText(last, year)} 全天`;
  }
  if (b === null) return `${dayText(a, year)} ${clock(a)}`;
  const sameDay = a.y === b.y && a.mo === b.mo && a.d === b.d;
  return sameDay ? `${dayText(a, year)} ${clock(a)}–${clock(b)}` : `${dayText(a, year)} ${clock(a)}–${dayText(b, year)} ${clock(b)}`;
}

/** 日历写成「工作 · iCloud」。event.calendar 可以是日历 id、标题或对象。 */
export function calendarLabel(ref, calendars = []) {
  const found = typeof ref === "string" ? calendars.find((c) => c?.id === ref) ?? calendars.find((c) => c?.title === ref) : ref;
  if (found && typeof found === "object") return [found.title, found.source].filter(Boolean).join(" · ");
  return typeof ref === "string" ? ref : "";
}

/** 一条日程写成一句：「11月5日 14:00–15:00 周会（工作 · iCloud）· 地点：3 楼会议室」。 */
export function eventLine(event, calendars = [], year) {
  const title = String(event?.title ?? "").trim() || "（无标题）";
  const where = calendarLabel(event?.calendar, calendars);
  const place = typeof event?.location === "string" && event.location.trim() !== "" ? `· 地点：${event.location.trim()}` : "";
  return `${spanText(event?.start, event?.end, event?.allDay === true, year)} ${title}${where ? `（${where}）` : ""}${place}`;
}

export function listText(value, args = {}, year) {
  const calendars = Array.isArray(value?.calendars) ? value.calendars : [];
  const events = Array.isArray(value?.events) ? value.events : [];
  const lines = [];
  lines.push(calendars.length === 0 ? "系统日历里没有日历。" : "日历（calendar_create 的 calendar 参数用这里的 id 或名字）：");
  for (const c of calendars) {
    lines.push(`- ${calendarLabel(c)}${c.writable === false ? "（只读，不能建日程）" : ""} [id: ${c.id}]`);
  }
  const range = args.from || args.to ? `（${args.from ?? "…"} 到 ${args.to ?? "…"}）` : "";
  lines.push("");
  lines.push(events.length === 0 ? `这段时间${range}没有日程。` : `日程 ${events.length} 条${range}：`);
  // 重复日程的每一次 id 相同；改 / 删其中一次要把这一次的 start 当 occurrenceStart 传回来。
  for (const e of events) lines.push(`- ${eventLine(e, calendars, year)}${e.id ? ` [id: ${e.id}]` : ""}${e.recurring === true && e.start ? ` [occurrenceStart: ${e.start}]` : ""}`);
  if (value?.truncated) lines.push(`（只列了前 ${events.length} 条，后面还有；缩小 from / to，或把 limit 调大，最多 ${MAX_LIMIT}）`);
  return lines.join("\n");
}

export function createText(value, args = {}, year) {
  const where = calendarLabel(value?.calendar) || "默认日历";
  const span = spanText(value?.start ?? args.start, value?.end ?? args.end, value?.allDay ?? args.allDay === true, year);
  const rec = args.recurrence ? `，每${args.recurrence.interval > 1 ? ` ${args.recurrence.interval} ` : ""}${FREQUENCY_TEXT[args.recurrence.frequency] ?? ""}重复${args.recurrence.until ? `到 ${args.recurrence.until}` : ""}` : "";
  const alarm = Number.isInteger(args.alarmMinutesBefore) ? `，提前 ${args.alarmMinutesBefore} 分钟提醒` : "";
  return `已在「${where}」建好日程：${span} ${args.title ?? ""}${rec}${alarm}${value?.eventId ? ` [id: ${value.eventId}]` : ""}`;
}

function text(value) {
  return [{ type: "text", text: value }];
}

//#endregion

//#region 请求外壳

/**
 * 发一次请求给外壳，回 value；外壳回 ok:false 时抛 CalendarError（code 是原错误码），不吞。
 * @param deps.fetch - 测试用。
 * @param hint - 只给错误文案用（如 `{ calendar }`：改 / 删时日历名从 op=get 来），不发给外壳。
 */
export async function callShell({ api, token, fetch = globalThis.fetch }, op, args, signal, hint = {}) {
  const signals = [AbortSignal.timeout(REQUEST_MS), signal].filter(Boolean);
  let res;
  try {
    res = await fetch(api, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ op, args: args ?? {} }),
      signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (error?.name === "TimeoutError") {
      throw new CalendarError("unavailable", "Qiao 的日历服务 2 分钟没有回应（可能在等用户在系统弹窗里允许访问日历），请稍后重试。");
    }
    throw new CalendarError("unavailable", "连不上 Qiao 的日历服务，请稍后重试；一直不行就重启 Qiao。");
  }
  let out;
  try {
    out = await res.json();
  } catch {
    throw new CalendarError("unavailable", `Qiao 的日历服务没有正常回应（HTTP ${res.status}），请稍后重试；一直不行就重启 Qiao。`);
  }
  if (out?.ok === true) return out.value ?? {};
  const code = typeof out?.error?.code === "string" && out.error.code !== "" ? out.error.code : "unavailable";
  throw new CalendarError(code, errorMessage(out?.error, { ...args, ...hint }, op));
}

//#endregion

//#region 改 / 删一条日程

const FIELD_TEXT = { title: "标题", start: "开始", end: "结束", allDay: "全天", location: "地点", notes: "备注", timezone: "时区" };
const NOTES_CLIP = 40;

function eventIdOf(args) {
  const id = typeof args?.eventId === "string" ? args.eventId.trim() : "";
  if (id === "") throw invalid("要给日程的 id（eventId，calendar_list 每条日程后面的 [id: …]）");
  return id;
}

function given(args, key) {
  return args?.[key] !== undefined && args?.[key] !== null;
}

/**
 * 重复日程的每一次在 calendar_list 里 id 相同，靠 occurrenceStart（那一行的 start）指明是哪一次；
 * 外壳拿它当基准算位移、写时间。不给就以整条序列（主事件）为准。
 */
function occurrenceOf(args) {
  if (!given(args, "occurrenceStart") || args.occurrenceStart === "") return undefined;
  if (parseStamp(args.occurrenceStart, { dateOnly: true }) === null) throw invalid(`occurrenceStart 要是 calendar_list 那一行给的 start（${STAMP_HINT}）`);
  return args.occurrenceStart.trim();
}

/** 发给外壳、用来找到这条日程（和这一次）的参数。 */
function locator(req) {
  return { eventId: req.eventId, ...(req.occurrenceStart !== undefined ? { occurrenceStart: req.occurrenceStart } : {}) };
}

/**
 * 重复日程要多说的一句。没指明哪一次时外壳给 seriesStart（主事件的时间），写成「整条序列从 X 开始」。
 * @param verb - 「修改」或「删除」。
 */
function seriesLine(event, verb, year) {
  if (event?.recurring !== true && !event?.seriesStart) return "";
  const from = event?.seriesStart ? `整条序列从 ${spanText(event.seriesStart, undefined, event?.allDay === true, year)} 开始，` : "";
  return `这是一条重复日程，${from}将${verb}全部重复。`;
}

/**
 * calendar_update 的参数先在本地查一遍（时间格式、时区名）；只留传进来的字段。
 * location / notes 给空字符串是清空。
 */
export function updateRequest(args = {}) {
  const out = { eventId: eventIdOf(args) };
  const occurrenceStart = occurrenceOf(args);
  if (occurrenceStart !== undefined) out.occurrenceStart = occurrenceStart;
  if (given(args, "title")) {
    if (typeof args.title !== "string" || args.title.trim() === "") throw invalid("title 不能是空的；不改标题就别传");
    out.title = args.title.trim();
  }
  if (given(args, "allDay")) {
    if (typeof args.allDay !== "boolean") throw invalid("allDay 要是 true 或 false");
    out.allDay = args.allDay;
  }
  for (const key of ["start", "end"]) {
    if (!given(args, key) || args[key] === "") continue;
    if (parseStamp(args[key], { dateOnly: true }) === null) throw invalid(`${key} 要是${STAMP_HINT}；全天日程可只写日期 2026-11-05`);
    out[key] = args[key].trim();
  }
  if (out.start && out.end && parseStamp(out.end, { dateOnly: true }).ms < parseStamp(out.start, { dateOnly: true }).ms) throw invalid("结束时间（end）早于开始时间（start）");
  for (const key of ["location", "notes"]) {
    if (!given(args, key)) continue;
    if (typeof args[key] !== "string") throw invalid(`${key} 要是文字`);
    out[key] = args[key].trim();
  }
  if (given(args, "timezone")) {
    const zone = typeof args.timezone === "string" ? args.timezone.trim() : "";
    if (zone === "" || !validZone(zone)) throw invalid(`timezone「${args.timezone}」不是有效的时区名，要像 Asia/Shanghai 这样`);
    out.timezone = zone;
  }
  return out;
}

/** 两个时间算不算同一刻；全天日程只比日期。 */
function sameTime(a, b, allDay) {
  if (a === null || b === null) return a === b;
  return allDay ? a.y === b.y && a.mo === b.mo && a.d === b.d : a.ms === b.ms;
}

/** 时间串平移 ms 毫秒；只有日期的按日期平移。 */
function shiftStamp(p, ms) {
  if (p.offset === null) {
    const t = new Date(p.ms + ms);
    return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  }
  return formatStamp(p.ms + ms, p.offset);
}

function clip(value) {
  const t = String(value ?? "");
  return t.length <= NOTES_CLIP ? t : `${t.slice(0, NOTES_CLIP)}…`;
}

/**
 * 旧值（op=get）+ 这次要改的 → 真正变了的字段（发给 op=update 的就是这些）和审批卡上的「改前 → 改后」。
 * 和外壳同一套规则：只给 start 按原时长平移，只给 end 起点不动。
 * @returns `{ send, lines }`；send 为空就是什么都没变。
 */
export function planUpdate(old, req, year = new Date().getFullYear()) {
  const send = {};
  const lines = [];
  const oldAllDay = old?.allDay === true;
  const allDay = req.allDay ?? oldAllDay;
  const oldTitle = String(old?.title ?? "");

  if (req.title !== undefined && req.title !== oldTitle) {
    send.title = req.title;
    lines.push(`标题：${oldTitle || "（无标题）"} → ${req.title}`);
  }
  if (req.allDay !== undefined && req.allDay !== oldAllDay) send.allDay = req.allDay;

  const os = parseStamp(old?.start, { dateOnly: true });
  const oe = parseStamp(old?.end, { dateOnly: true });
  let newStart = old?.start;
  let newEnd = old?.end;
  if (req.start !== undefined || req.end !== undefined) {
    if (os === null || oe === null) throw new CalendarError("calendar_failed", "读不出这条日程原来的时间，改不了时间；请重新列一次日历。");
    const ns = req.start !== undefined ? parseStamp(req.start, { dateOnly: allDay }) : os;
    if (ns === null) throw invalid(`start 要是${STAMP_HINT}；全天日程带 allDay: true`);
    const startMoves = req.start !== undefined && !sameTime(ns, os, allDay);
    if (startMoves) {
      send.start = req.start;
      newStart = req.start;
    }
    // 外壳不收 end 时会怎么定：起点挪了就保持原时长，否则不动。
    const fallback = startMoves ? shiftStamp(ns, oe.ms - os.ms) : old.end;
    newEnd = fallback;
    if (req.end !== undefined) {
      const ne = parseStamp(req.end, { dateOnly: allDay });
      if (ne === null) throw invalid(`end 要是${STAMP_HINT}`);
      if (!sameTime(ne, parseStamp(fallback, { dateOnly: true }), allDay)) send.end = req.end;
      newEnd = req.end;
    }
    if (parseStamp(newEnd, { dateOnly: true }).ms < parseStamp(newStart, { dateOnly: true }).ms) throw invalid("改完后结束时间早于开始时间");
  }
  if (send.start !== undefined || send.end !== undefined || send.allDay !== undefined) {
    lines.push(`时间：${spanText(old?.start, old?.end, oldAllDay, year)} → ${spanText(newStart, newEnd, allDay, year)}`);
  }
  for (const [key, label, show] of [["location", "地点", String], ["notes", "备注", clip]]) {
    const before = String(old?.[key] ?? "");
    if (req[key] === undefined || req[key] === before) continue;
    send[key] = req[key];
    lines.push(`${label}：${before === "" ? "（无）" : show(before)} → ${req[key] === "" ? "（清空）" : show(req[key])}`);
  }
  if (req.timezone !== undefined && req.timezone !== (old?.timezone ?? "")) {
    send.timezone = req.timezone;
    lines.push(`时区：${old?.timezone || "（跟随系统）"} → ${req.timezone}`);
  }
  return { send, lines };
}

/** calendar_delete 的参数。 */
export function deleteRequest(args = {}) {
  const eventId = eventIdOf(args);
  const occurrenceStart = occurrenceOf(args);
  if (given(args, "confirm") && typeof args.confirm !== "boolean") throw invalid("confirm 要是 true 或 false");
  return { eventId, ...(occurrenceStart !== undefined ? { occurrenceStart } : {}), confirm: args?.confirm === true };
}

const NO_CHANNEL = "没有确认通道：改动或删除日程要用户在 Qiao 里点确认，现在确认不了，没有执行。把要做的事告诉用户，请用户自己在「日历」App 里改。";

/** dsh 的审批服务；拿不到（没组合、不是 agent 调的）就不执行。 */
function approvalFor(deps, exec) {
  const approval = typeof deps?.approval === "function" ? deps.approval() : undefined;
  if (approval === undefined || approval === null || typeof approval.request !== "function" || exec?.agent === undefined) {
    throw new CalendarError("approval_unavailable", NO_CHANNEL);
  }
  return approval;
}

/** 请用户确认；只有「允许这一次」才继续，其余一律不落盘。 */
async function confirmWithUser({ approval, exec, toolName, zh, en, what }) {
  // 会话是「完全访问」（审批策略 never）时不问：用户选了不要审批提示，dsh 在 never 下对任何审批一律答 rejected。
  if (approval.effectivePolicy?.(exec.agent.session) === "never") return;
  const outcome = await approval.request({
    agent: exec.agent,
    toolName,
    callId: exec.callId,
    reason: en,
    displayReason: { zh, en },
    ...(exec.signal ? { signal: exec.signal } : {}),
  });
  if (outcome === "allowed-once") return;
  if (outcome === "rejected") throw new CalendarError("rejected", `用户没有同意${what}，日历没有改动。不要换别的工具或方式去做同一件事；停下来，问用户要怎么办。`);
  if (outcome === "cancelled") throw new CalendarError("cancelled", `${what}的确认被取消了，日历没有改动。`);
  throw new CalendarError("approval_unavailable", NO_CHANNEL);
}

/** op=get 说是只读日历的，审批前就拒。 */
function refuseReadOnly(old, op) {
  if (old?.calendar?.writable !== false) return;
  throw new CalendarError("calendar_read_only", errorMessage({ code: "calendar_read_only" }, { calendar: old.calendar.title }, op));
}

function titleOf(event) {
  return String(event?.title ?? "").trim() || "（无标题）";
}

/** 日程的「标题 · 时间 · 日历」三件事，删除确认和审批卡都用。 */
function describe(old, year) {
  return { title: titleOf(old), span: spanText(old?.start, old?.end, old?.allDay === true, year), where: calendarLabel(old?.calendar) || "未知日历" };
}

async function runUpdate(deps, args, exec) {
  const req = updateRequest(args ?? {});
  const approval = approvalFor(deps, exec);
  const old = await callShell(deps, "get", locator(req), exec?.signal);
  refuseReadOnly(old, "update");
  const { send, lines } = planUpdate(old, req);
  const { title, where } = describe(old);
  if (Object.keys(send).length === 0) return { updated: false, title, calendar: old.calendar, changes: [] };
  const series = seriesLine(old, "修改");
  const zh = [`修改日程「${title}」（${where}）：`, ...lines, ...(series ? [series] : [])].join("\n");
  const en = `Change the calendar event "${title}" (${where}): ${Object.keys(send).join(", ")}${series ? ". This is a repeating event; every repeat changes." : ""}`;
  await confirmWithUser({ approval, exec, toolName: "calendar_update", zh, en, what: "这次修改" });
  return callShell(deps, "update", { ...locator(req), ...send }, exec?.signal, { calendar: old?.calendar?.title });
}

async function runDelete(deps, args, exec) {
  const req = deleteRequest(args ?? {});
  // 第一步只读、不删，不要审批：没有确认通道也能把确认的话说出来。
  const approval = req.confirm ? approvalFor(deps, exec) : undefined;
  const old = await callShell(deps, "get", locator(req), exec?.signal);
  refuseReadOnly(old, "delete");
  const { title, span, where } = describe(old);
  const series = seriesLine(old, "删除");
  if (!req.confirm) {
    return {
      deleted: false,
      confirmRequired: true,
      eventId: req.eventId,
      message: `确认要删除「${title}」（${span}，${where}）吗？删除后无法恢复。${series}确定就再调用一次，带 confirm: true。`,
    };
  }
  const zh = [`删除日程「${title}」`, `时间：${span}`, `日历：${where}`, ...(series ? [series] : []), "删除后无法恢复。"].join("\n");
  const en = `Delete the calendar event "${title}" (${span}, ${where}). This cannot be undone.${series ? " This is a repeating event; every repeat is deleted." : ""}`;
  await confirmWithUser({ approval, exec, toolName: "calendar_delete", zh, en, what: "删除这条日程" });
  return callShell(deps, "delete", locator(req), exec?.signal, { calendar: old?.calendar?.title });
}

export function updateText(value, year) {
  const title = String(value?.title ?? "").trim() || "（无标题）";
  if (value?.updated !== true) return `没有要改的：「${title}」传进来的内容和现在一样，什么都没动。`;
  const where = calendarLabel(value?.calendar);
  const lines = [`已修改「${title}」${where ? `（${where}）` : ""}：`];
  for (const c of Array.isArray(value?.changes) ? value.changes : []) {
    const show = (v) =>
      c.field === "start" || c.field === "end" ? spanText(v, undefined, false, year)
      : c.field === "allDay" ? (v === "true" ? "是" : "否")
      : v === "" ? (c.field === "timezone" ? "（跟随系统）" : "（无）")
      : c.field === "notes" ? clip(v) : v;
    lines.push(`- ${FIELD_TEXT[c.field] ?? c.field}：${show(c.from)} → ${show(c.to)}`);
  }
  const series = seriesLine(value, "修改", year);
  if (series) lines.push(series.replace("将修改全部重复", "全部重复都已修改"));
  const conflicts = Array.isArray(value?.conflicts) ? value.conflicts : [];
  if (conflicts.length > 0) {
    lines.push("注意，改后的时间和这些日程重叠（已照改，没有拦下）：");
    for (const e of conflicts) lines.push(`- ${spanText(e.start, e.end, false, year)} ${titleOf(e)}`);
  }
  return lines.join("\n");
}

export function deleteText(value, year) {
  if (value?.confirmRequired) return String(value.message ?? "");
  const where = calendarLabel(value?.calendar);
  const series = seriesLine(value, "删除", year).replace("将删除全部重复", "全部重复都已删除");
  return `已删除「${titleOf(value)}」（${spanText(value?.start, value?.end, value?.allDay === true, year)}${where ? `，${where}` : ""}）。${series}`;
}

//#endregion

//#region 工具

const STAMP_HINT = "带时区偏移的 RFC3339 时间，如 2026-11-05T14:00:00+08:00";

/**
 * @param deps.api - 外壳的地址（QIAO_CALENDAR_API）。
 * @param deps.token - 令牌（QIAO_CALENDAR_TOKEN）。
 * @param deps.fetch - 测试用。
 * @param deps.approval - () => dsh 的 approval 服务（未组合时 undefined）；calendar_update / calendar_delete 没有它不执行。
 * @returns dsh 的 ToolDefinition 列表（直接给出，不 import dsh 的 defineTool：解析不到 dsh 的包）。
 */
export function createTools(deps) {
  return [
    {
      name: "calendar_list",
      description:
        "读用户 Mac 上系统日历（「日历」App，含 iCloud、Exchange、Google 等账户）里的日程，并列出有哪些日历。" +
        "返回里每个日历的 id / 名字用于 calendar_create 的 calendar 参数；只读日历（订阅、共享）不能建日程。" +
        "每条日程已写成一句话，如「11月5日 14:00–15:00 周会（工作 · iCloud）」，转告用户时照着说即可。" +
        "要看某段时间就给 from / to。第一次使用时系统会弹窗请用户允许 Qiao 访问日历。",
      parameters: {
        type: "object",
        properties: {
          from: { type: "string", description: `起始时间（含），${STAMP_HINT}` },
          to: { type: "string", description: `结束时间（不含），${STAMP_HINT}` },
          calendar: { type: "string", description: "只看这个日历：日历的 id 或名字；不给就看全部日历" },
          limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT, description: `最多返回几条日程，默认 ${DEFAULT_LIMIT}，最多 ${MAX_LIMIT}` },
        },
        additionalProperties: false,
      },
      output: { schema: {}, render: (args, value) => text(listText(value, safe(listArgs, args))) },
      timeoutMs: TIMEOUT_MS,
      execute: async (args, exec) => {
        const body = listArgs(args ?? {});
        return callShell(deps, "list", body, exec?.signal);
      },
    },
    {
      name: "calendar_create",
      description:
        "在用户 Mac 上的系统日历里新建一个日程（会同步到这个日历所在的账户，如 iCloud）。只在用户明确要建日程时调用；" +
        "时间、标题不清楚就先问用户，不要猜。不给 calendar 时建在系统的默认日历里；要放进别的日历，先用 calendar_list 看有哪些可写日历。" +
        "end 不给时默认开始后 30 分钟。重复日程最多 100 次，次数多时在 recurrence.until 里给结束日期。",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "日程标题" },
          start: { type: "string", description: `开始时间，${STAMP_HINT}；全天日程（allDay: true）可只写日期 2026-11-05` },
          end: { type: "string", description: `结束时间，${STAMP_HINT}；不给就是开始后 30 分钟，全天日程不给就是当天` },
          allDay: { type: "boolean", description: "全天日程" },
          location: { type: "string", description: "地点" },
          notes: { type: "string", description: "备注" },
          calendar: { type: "string", description: "建在哪个日历：calendar_list 给出的日历 id 或名字；不给就用系统默认日历" },
          timezone: { type: "string", description: "日程的时区（IANA 名，如 Asia/Shanghai）；不给就用这台 Mac 的时区" },
          recurrence: {
            type: "object",
            description: "重复规则；不重复就不给",
            properties: {
              frequency: { type: "string", enum: FREQUENCIES, description: "每天 / 每周 / 每月 / 每年" },
              interval: { type: "integer", minimum: 1, maximum: MAX_INTERVAL, description: "每几个周期一次，默认 1（如每 2 周给 2）" },
              until: { type: "string", description: "重复到哪天为止（含），日期 2026-12-31 或 RFC3339 时间" },
            },
            required: ["frequency"],
            additionalProperties: false,
          },
          alarmMinutesBefore: { type: "integer", minimum: 0, maximum: MAX_ALARM_MINUTES, description: "提前几分钟提醒（0 是开始时提醒）；不给就不加提醒" },
        },
        required: ["title", "start"],
        additionalProperties: false,
      },
      output: { schema: {}, render: (args, value) => text(createText(value, safe(createArgs, args) ?? args ?? {})) },
      timeoutMs: TIMEOUT_MS,
      execute: async (args, exec) => {
        const body = createArgs(args ?? {});
        return callShell(deps, "create", body, exec?.signal);
      },
    },
    {
      name: "calendar_update",
      description:
        "修改用户系统日历里已有的一条日程。eventId 用 calendar_list 每条日程后面的 [id: …]；" +
        "重复日程同时把那一行的 [occurrenceStart: …] 原样传上，新时间按用户说的那一次算位移，整条序列一起挪。" +
        "只传要改的字段，没传的不动：只给 start 按原时长整体挪，只给 end 只改结束。location / notes 给空字符串是清空。" +
        "改之前会弹卡片请用户确认，用户不同意就没有改动，不要换别的办法绕过。重复日程会改全部重复。" +
        "改后时间和别的日程重叠时照改，结果里会列出重叠的日程，转告用户。",
      parameters: {
        type: "object",
        properties: {
          eventId: { type: "string", description: "要改的日程 id（calendar_list 给出的 [id: …]）" },
          occurrenceStart: { type: "string", description: "重复日程要传：calendar_list 里那一行的 start，指明用户说的是哪一次；新时间按这一次算位移，整条序列一起挪" },
          title: { type: "string", description: "新标题" },
          start: { type: "string", description: `新的开始时间，${STAMP_HINT}；全天日程可只写日期` },
          end: { type: "string", description: `新的结束时间，${STAMP_HINT}` },
          allDay: { type: "boolean", description: "改成全天 / 不全天" },
          location: { type: "string", description: "新地点；空字符串是清空" },
          notes: { type: "string", description: "新备注；空字符串是清空" },
          timezone: { type: "string", description: "日程的时区（IANA 名，如 Asia/Shanghai）；不给就不动" },
        },
        required: ["eventId"],
        additionalProperties: false,
      },
      output: { schema: {}, render: (_args, value) => text(updateText(value)) },
      timeoutMs: APPROVAL_TIMEOUT_MS,
      execute: async (args, exec) => runUpdate(deps, args, exec),
    },
    {
      name: "calendar_delete",
      description:
        "删除用户系统日历里的一条日程，删除后无法恢复。分两步：第一次只传 eventId，会回一句确认的话（标题、时间、日历），" +
        "把它告诉用户、等用户明确说删；用户同意后再调用一次并带 confirm: true，这时会弹卡片请用户最后确认，允许才删。" +
        "重复日程会删除全部重复。eventId 用 calendar_list 给出的 [id: …]，重复日程同时传那一行的 [occurrenceStart: …]。",
      parameters: {
        type: "object",
        properties: {
          eventId: { type: "string", description: "要删的日程 id（calendar_list 给出的 [id: …]）" },
          occurrenceStart: { type: "string", description: "重复日程要传：calendar_list 里那一行的 start，确认的话里写的就是这一次的时间" },
          confirm: { type: "boolean", description: "用户已经明确同意删除时才给 true；第一次调用不要给" },
        },
        required: ["eventId"],
        additionalProperties: false,
      },
      output: { schema: {}, render: (_args, value) => text(deleteText(value)) },
      timeoutMs: APPROVAL_TIMEOUT_MS,
      execute: async (args, exec) => runDelete(deps, args, exec),
    },
  ];
}

/** render 时重新整理参数（拿到补上的 end 等）；参数不合格时 execute 已经抛过错，这里不再抛。 */
function safe(fn, args) {
  try {
    return fn(args ?? {});
  } catch {
    return undefined;
  }
}

//#endregion

//#region 扩展页卡片的接口

/** 这次启动外壳给的日历服务；缺一个就是 null。 */
export function calendarEnv(env = process.env) {
  const api = env.QIAO_CALENDAR_API;
  const token = env.QIAO_CALENDAR_TOKEN;
  if (!api || !token) return null;
  // The shell serves the endpoint even while the switch is off (the card has to
  // be able to switch it on); only the tools are gated on this flag.
  return { api, token, enabled: env.QIAO_CALENDAR_ENABLED === "1" };
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req, limit = 16 * 1024) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) throw new Error("body too large");
  }
  return raw === "" ? {} : JSON.parse(raw);
}

/**
 * @param deps.reject - (req) => 拒绝用的状态码或 undefined。
 * @param deps.service - calendarEnv() 的结果（null：这次启动没有日历服务）。
 * @param deps.fetch - 测试用。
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
    if (req.method !== "POST" || rest !== "settings") {
      send(res, 404, { ok: false, error: { code: "not_found", message: "Not found." } });
      return;
    }
    if (req.headers["x-qiao-calendar"] !== "1") {
      send(res, 403, { ok: false, error: { code: "forbidden", message: "Missing x-qiao-calendar header." } });
      return;
    }
    let body;
    try {
      body = await readJson(req);
    } catch {
      send(res, 400, { ok: false, error: { code: "invalid_argument", message: "Bad JSON." } });
      return;
    }
    if (deps.service === null) {
      send(res, 200, { ok: false, error: { code: "unavailable", message: "这次启动没有日历服务。" } });
      return;
    }
    const args = typeof body?.enabled === "boolean" ? { enabled: body.enabled } : {};
    try {
      const value = await callShell({ ...deps.service, fetch: deps.fetch }, "settings", args);
      send(res, 200, { ok: true, value: { enabled: value?.enabled === true } });
    } catch (error) {
      send(res, 200, { ok: false, error: { code: error?.code ?? "unavailable", message: error instanceof Error ? error.message : String(error) } });
    }
  };
}

//#endregion

/**
 * @param ctx - dsh 的插件上下文。
 * @param env - 测试用。
 */
export function apply(ctx, env = process.env) {
  const warn = (message) => ctx.logger?.warn?.(`qiao-calendar: ${message}`);
  const service = calendarEnv(env);

  ctx.on("webserver/index-inject", (table) => {
    table.push({ kind: "global", name: "__QIAO_CALENDAR__", value: { available: service !== null } });
  });
  ctx.inject(["webServer", "connection"], (scope) => {
    const handler = createRoutes({ reject: (req) => requestRejection(scope.connection, req), service });
    scope.effect(() => scope.webServer.register({ kind: "prefix", path: PREFIX, handler }), `qiao-calendar: ${PREFIX}`);
  });

  if (service === null || !service.enabled) return;
  ctx.inject(["tools"], (scope) => {
    for (const tool of createTools({ ...service, approval: () => ctx.get?.("approval") })) {
      try {
        scope.effect(() => scope.tools.register(tool), `qiao-calendar: ${tool.name}`);
      } catch (error) {
        warn(`register ${tool.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });
}

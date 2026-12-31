/**
 * dsh-qiao-heatmap 的纯计算部分：哪些会话算数，按本地日期数一数。node 半边（index.js）和测试共用。
 */

/** 最多统计多少天：53 周，够画满一整年的格子。 */
export const MAX_DAYS = 53 * 7;

/**
 * 本地日期的键，`YYYY-MM-DD`。Qiao 的 dsh 跑在用户自己的电脑上，进程的时区就是用户的时区。
 * @param time - 毫秒时间戳或 Date。
 * @returns 日期键。
 */
export function dayKey(time) {
  const date = time instanceof Date ? time : new Date(time);
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 算数的会话：Agent 模式和 Bot 模式（助手、群聊）的都算，归档的也算。只有子 Agent（header.origin 为
 * subagent）不算：它是会话自己派生出来干活的，算上会让一件事数成好几个会话。
 * @param headers - 会话存储里每个会话的 header（id、createdAt、origin）。
 * @returns 算数的会话 `{ id, createdAt }`：id 是会话 id（header 里没有就是 null，这种只在本机算），createdAt 毫秒。
 */
export function countedSessions(headers) {
  const sessions = [];
  for (const header of headers) {
    if (header === null || typeof header !== "object") continue;
    if (header.origin === "subagent") continue;
    if (typeof header.createdAt !== "number" || !Number.isFinite(header.createdAt)) continue;
    sessions.push({ id: typeof header.id === "string" && header.id !== "" ? header.id : null, createdAt: header.createdAt });
  }
  return sessions;
}

/**
 * 算数的会话的创建时间，规则同 countedSessions。
 * @param headers - 会话 header。
 * @returns 创建时间（毫秒）。
 */
export function countedTimes(headers) {
  return countedSessions(headers).map((session) => session.createdAt);
}

/**
 * 统计窗口的第一天（MAX_DAYS 天前、本地零点）。
 * @param now - 现在。
 * @returns 毫秒时间戳。
 */
export function windowStart(now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (MAX_DAYS - 1)).getTime();
}

/**
 * 按本地日期数会话，只留最近 MAX_DAYS 天（含今天）。
 * @param times - 会话的创建时间（毫秒）。
 * @param now - 现在，测试时传入。
 * @returns `{ today, days }`：today 是今天的日期键，days 是日期键 → 当天会话数（没有会话的日子不在里面）。
 */
export function countByDay(times, now = new Date()) {
  const start = windowStart(now);
  const days = {};
  for (const time of times) {
    if (time < start || time > now.getTime()) continue;
    const key = dayKey(time);
    days[key] = (days[key] ?? 0) + 1;
  }
  return { today: dayKey(now), days };
}

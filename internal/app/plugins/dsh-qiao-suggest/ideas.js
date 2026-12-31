/**
 * 习惯预测的共用部分：照用户的记录猜他这会儿多半要做的事。手机小巧的新对话页（mobile/web/src/talk/ideas.js）
 * 和电脑 Agent 的新会话页（本插件 index.js）共用；各端只是「能做什么」的提示词、类别和记录从哪来不一样。
 *
 * 记录是 [{ t, text }]（时间、问过的话或会话标题，旧的在前）。什么时候重写（shouldRefresh）：攒够 MIN_LOG 条以后
 * 第一次写；换了时段（上午 / 下午 / 晚上、换天）；新增 REFRESH_QUESTIONS 条以上且过了 REFRESH_MIN_MS。
 * 模型回一个 JSON 数组，每项 { title, sub（依据）, prompt, computer?, kind }，cleanIdeas 收拾。
 *
 * 纯函数，不引任何东西：手机的网页和 dsh 的 node 半边都直接 import。
 */

/** 最多几条建议。 */
export const IDEA_COUNT = 4;
/** 记录最多留几条、几天。 */
export const MAX_LOG = 300;
export const DAYS = 90;
/** 记录少于这么多条不写。 */
export const MIN_LOG = 3;
/** 给模型看最近多少条。 */
export const MAX_LINES = 150;
const REFRESH_QUESTIONS = 3;
const REFRESH_MIN_MS = 2 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

const pad = (n) => String(n).padStart(2, "0");
/** 11-24 周一 09:12 */
export const whenText = (time) => {
  const d = new Date(time);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${WEEK[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** 哪一天的哪个时段（上午 / 下午 / 晚上）：换了就重写，按时间的规律才跟得上。 */
export const slotOf = (time) => {
  const d = new Date(time);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}-${d.getHours() < 11 ? 0 : d.getHours() < 17 ? 1 : 2}`;
};

/** 要不要重写。saved：上次写的 { at, list } 或 null；log：记录 [{ t, text }]。 */
export function shouldRefresh(saved, log, now = Date.now()) {
  if ((log?.length ?? 0) < MIN_LOG) return false;
  if (!saved) return true;
  if (slotOf(saved.at) !== slotOf(now)) return true;
  const fresh = log.filter((entry) => entry.t > saved.at).length;
  return fresh >= REFRESH_QUESTIONS && now - saved.at >= REFRESH_MIN_MS;
}

/** 给模型看的记录：问过的话（带时间，旧的在前）；比记录更早的会话只给标题和日期。 */
export function activityText(log, sessions = [], now = Date.now()) {
  const questions = (log ?? []).slice(-MAX_LINES).map((entry) => `${whenText(entry.t)} ${entry.text}`);
  const since = log?.[0]?.t ?? now;
  const older = (sessions ?? [])
    .filter((entry) => entry.title && (entry.created ?? entry.updated ?? now) < since && now - (entry.created ?? entry.updated ?? now) < DAYS * DAY_MS)
    .slice(0, 60)
    .reverse()
    .map((entry) => `${whenText(entry.created ?? entry.updated)} （会话）${entry.title}`);
  return [...older, ...questions].join("\n");
}

/** 发给模型的那段话：现在几点、对用户的了解、记录。 */
export function ideasRequest(activity, { profile = "", now = Date.now() } = {}) {
  return `现在是 ${whenText(now)}。\n\n${profile ? `对用户的了解：\n${String(profile).slice(0, 1500)}\n\n` : ""}他的记录（时间 内容，旧的在前）：\n${activity}\n\n按规律预测他这会儿多半要做的事，最多 ${IDEA_COUNT} 条。`;
}

/** 收拾模型回的：解析 JSON 数组，长度、字段不对的丢掉。kinds：认的类别，不在里面的记成 null。 */
export function cleanIdeas(text, kinds = []) {
  const match = String(text ?? "").match(/\[[\s\S]*\]/);
  if (!match) return [];
  let list;
  try {
    list = JSON.parse(match[0]);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const str = (value, max) => (typeof value === "string" && value.trim() && value.trim().length <= max ? value.trim() : null);
  const out = [];
  for (const item of list) {
    const title = str(item?.title, 24);
    const sub = str(item?.sub, 32);
    const prompt = str(item?.prompt, 300);
    const kind = kinds.includes(item?.kind) ? item.kind : null;
    if (title && sub && prompt && !out.some((idea) => idea.prompt === prompt)) out.push({ title, sub, prompt, computer: item.computer === true, kind });
    if (out.length >= IDEA_COUNT) break;
  }
  return out;
}

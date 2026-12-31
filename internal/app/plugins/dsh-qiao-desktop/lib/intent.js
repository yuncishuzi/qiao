/**
 * 排进下一轮的用户消息（agent/inbox/spliced，比 user/message 早到）：用户亲口说的话；不是就 null。
 * 早一点拿到，这一轮第一次请求的上下文就能带上（做法），不用第一步之后再整段重发运行环境。
 */
export function splicedUserText(event) {
  if (event?.type !== "agent/inbox/spliced" || event.data?.target !== "next-turn") return null;
  const items = (event.data?.inserted ?? []).filter((i) => i?.source?.kind === "user" && Array.isArray(i.content));
  if (!items.length) return null;
  return items.map((i) => i.content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n")).join("\n");
}

/**
 * 用户在问题卡上的回答（source.kind 是 user-question-reply）：选中的选项、自己填的字连成一句；
 * 浏览器交还这类没有字的回答回 ""；不是这种消息回 null。
 */
export function questionReplyText(event) {
  if (event?.type !== "user/message" || event.surfaceOp !== "append" || event.data?.source?.kind !== "user-question-reply") return null;
  const content = Array.isArray(event.data?.content) ? event.data.content : [];
  const text = content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
  let value;
  try { value = JSON.parse(text); } catch { return ""; }
  const answers = Array.isArray(value?.answers) ? value.answers : [];
  return answers.map((a) => [...(Array.isArray(a?.selected) ? a.selected.filter((s) => typeof s === "string") : []), ...(typeof a?.custom === "string" && a.custom.trim() ? [a.custom.trim()] : [])].join("、")).filter(Boolean).join("；");
}

/** 问题卡上的回答回的是哪几个问题（问题的字连成一句）；不是这种消息、读不出回 ""。 */
export function questionReplyAsked(event) {
  if (event?.type !== "user/message" || event.data?.source?.kind !== "user-question-reply") return "";
  const content = Array.isArray(event.data?.content) ? event.data.content : [];
  const text = content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
  let value;
  try { value = JSON.parse(text); } catch { return ""; }
  return (Array.isArray(value?.questions) ? value.questions : []).map((q) => (typeof q?.question === "string" ? q.question.trim() : "")).filter(Boolean).join("；");
}

/** dsh 会话事件里用户亲口说的话（注入的上下文、技能正文也是 user 角色，不算）。不是就 null。 */
export function userTextOf(event) {
  if (event?.type !== "user/message" || event.surfaceOp !== "append" || event.data?.source?.kind !== "user") return null;
  const content = event.data?.content;
  if (!Array.isArray(content)) return null;
  return content.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
}

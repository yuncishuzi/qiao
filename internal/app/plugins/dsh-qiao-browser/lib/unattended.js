/**
 * 这一轮是不是定时任务开的（2026-11-26）。只有定时任务开的这一轮才算「没人可问」：点发布 / 付款 / 删除类按钮时，
 * 外壳才不弹确认卡直接点（工具带 unattended: true）。原来外壳看的是「是不是后台页面」，可 Bot 会话、用户此刻
 * 没在看的会话都用后台页面，用户其实就在旁边，于是平时对话里的 Bot 也会不问就点付款。
 *
 * 看的是 dsh 会话事件：每一轮开头（turn/start）先算「有人」；这一轮里收到来源是 schedule 的消息（到点的提醒，
 * 不是「[SCHEDULE CHANGE]」那种改了日程的通知）就算定时任务开的；之后用户又说了话、答了卡片，就又算有人。
 * 别的来源（别的 Bot 转来的、宿主插的说明）不改：定时任务交给成员的活，成员那边照样问，宁可多问一次。
 */
const CHANGE_NOTICE = /^\[SCHEDULE CHANGE\]/;
const textOf = (content) => (Array.isArray(content) ? content : []).map((block) => (block?.type === undefined || block.type === "text" ? block?.text ?? "" : "")).join("\n");

export function createUnattended() {
  const scheduled = new Set();
  return {
    /** dsh 的 session/event：(session, event)。 */
    note(session, event) {
      const id = session?.id;
      if (typeof id !== "string") return;
      if (event?.type === "turn/start") { scheduled.delete(id); return; }
      if (event?.type !== "user/message") return;
      const kind = event.data?.source?.kind;
      if (kind === "schedule" && !CHANGE_NOTICE.test(textOf(event.data?.content).trim())) scheduled.add(id);
      else if (kind === "user" || kind === "user-question-reply") scheduled.delete(id);
    },
    /** 这个会话当前这一轮是定时任务开的。 */
    is(sessionId) { return typeof sessionId === "string" && scheduled.has(sessionId); },
    forget(sessionId) { scheduled.delete(sessionId); },
  };
}

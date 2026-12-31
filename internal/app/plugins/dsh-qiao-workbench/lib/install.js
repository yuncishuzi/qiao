/**
 * 安装卡（云端设计稿 §7）：Bot 或 Agent 想用一个还没装（或这个 Bot 还没打开）的工作台时，工具 workbench_install 在对话里
 * 出一张卡，工具停在那里等用户点（和审批卡一样）。用户点「安装」：没装的装上（store.install + 加载），Bot 的会话再替它
 * 打开这个工作台（用户点的，所以能改 Bot 的设置）；点「不用」或者一直没点：工具告诉模型用户没要。
 *
 * 待确认的单子只在内存里（Qiao 重启了工具调用也就没了）。
 */
import { randomBytes } from "node:crypto";

/** 等用户点多久。 */
export const ASK_MS = 15 * 60 * 1000;

/**
 * @param install - async (id) => 装好（没装才装；装上后加载进注册表）。
 * @param enable - async (botId, id) => 给这个 Bot 打开这种工作台（写 Bot 的插件设置）。
 * @param describe - (id) => `{ label, size, pitch }` 卡上显示的（目录里的或已装的）。
 */
export function createInstallDesk({ install, enable, describe, askMs = ASK_MS, setTimer = setTimeout }) {
  const tickets = new Map(); // ticket → { ticket, sessionId, botId, id, label, size, pitch, why, state, error, resolve }

  function finish(entry, outcome) {
    if (entry.done) return;
    entry.done = true;
    clearTimeout(entry.timer);
    entry.state = outcome.decision;
    entry.error = outcome.error ?? null;
    entry.resolve(outcome);
    // 卡片还要读结果：留一会儿再删。
    const t = setTimer(() => tickets.delete(entry.ticket), 60_000);
    t?.unref?.();
  }

  return {
    /**
     * 出一张卡，等用户点。
     * @returns `{ decision: "installed" | "declined" | "timeout" | "failed", error? }`。
     */
    ask({ sessionId, botId = null, id, why = "", signal }) {
      const ticket = randomBytes(8).toString("hex");
      const info = describe(id) ?? { label: id };
      return new Promise((resolve) => {
        const entry = { ticket, sessionId: String(sessionId ?? ""), botId, id, label: info.label ?? id, size: info.size ?? null, pitch: info.pitch ?? null, why: String(why ?? "").slice(0, 200), state: "asking", error: null, resolve, done: false };
        entry.timer = setTimer(() => finish(entry, { decision: "timeout" }), askMs);
        entry.timer?.unref?.();
        signal?.addEventListener?.("abort", () => finish(entry, { decision: "declined" }), { once: true });
        tickets.set(ticket, entry);
      });
    },
    /** 这个会话等着用户点的卡（页面的工具卡片按会话来取）。 */
    pending(sessionId) {
      return [...tickets.values()].filter((e) => e.sessionId === String(sessionId ?? "")).map(({ ticket, botId, id, label, size, pitch, why, state, error }) => ({ ticket, bot: botId !== null, id, label, size, pitch, why, state, error }));
    },
    /** 用户点了。yes：装（和打开）完了才回；失败了卡上显示原因。 */
    async decide(ticket, yes) {
      const entry = tickets.get(String(ticket ?? ""));
      if (entry === undefined || entry.done) return null;
      if (!yes) {
        finish(entry, { decision: "declined" });
        return { state: entry.state };
      }
      if (entry.state === "installing") return { state: entry.state };
      entry.state = "installing";
      try {
        await install(entry.id);
        if (entry.botId !== null) await enable(entry.botId, entry.id);
        finish(entry, { decision: "installed" });
      } catch (error) {
        // 装失败：卡上显示原因，用户可以再点一次（单子还在）。
        entry.state = "asking";
        entry.error = error instanceof Error ? error.message : String(error);
        return { state: "failed", error: entry.error };
      }
      return { state: entry.state };
    },
  };
}

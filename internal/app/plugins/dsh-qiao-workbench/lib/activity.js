/**
 * 工作台页面看 Bot / Agent 在不在忙（wb.bot、wb.onBot、wb.waitIdle；用户 12-11「可以和 Bot、Agent 协作」）：
 * 记每个会话走到哪了——每走一步（agent/pre-step）算在忙，一轮停下（agent/turn-stopping）后 settleMs 里没再走下一步才算
 * 回完了（有的检查会在停下时把这一轮推回去接着跑，别让页面以为已经好了）。
 *
 * 页面在哪儿（where）：Agent 会话 { session }；Bot 私聊 { chat: "bot:<id>" }；群 { chat: "room:<id>" }。Bot、群按
 * chatKeyOf（qiao-bot 放在全局上的）把会话归到聊天：其中有一个在忙就算忙，回完的轮数加在一起。
 *
 * 只用 Node 标准库。
 */

export const SETTLE_MS = 1500;

/**
 * @param options.chatKeyOf - (sessionId) => "bot:<id>" / "room:<id>" / undefined（不是 Bot 的会话）。
 * @param options.now - 测试用。
 */
export function createActivity({ chatKeyOf = () => undefined, now = () => Date.now(), settleMs = SETTLE_MS } = {}) {
  /** sessionId → { step（最后一步的时间）, stop（停下的时间）, turns（回完了几轮）, counted } */
  const sessions = new Map();
  const of = (id) => {
    let s = sessions.get(id);
    if (s === undefined) {
      s = { step: 0, stop: 0, turns: 0, counted: true };
      sessions.set(id, s);
      while (sessions.size > 2000) sessions.delete(sessions.keys().next().value);
    }
    return s;
  };
  /** 这个会话现在：停下够久了就把这一轮记成回完。 */
  const settle = (s, at) => {
    if (s.step > 0 && s.stop >= s.step && !s.counted && at - s.stop >= settleMs) {
      s.turns += 1;
      s.counted = true;
    }
    return { busy: s.step > 0 && !(s.stop >= s.step && at - s.stop >= settleMs), turns: s.turns };
  };
  return {
    step(id) {
      if (typeof id !== "string" || id === "") return;
      const s = of(id);
      s.step = now();
      s.counted = false;
    },
    stop(id) {
      if (typeof id !== "string" || id === "" || !sessions.has(id)) return;
      sessions.get(id).stop = now();
    },
    drop(id) {
      sessions.delete(id);
    },
    /** where 里的会话最后一次走一步或停下的时间（没有回 0）。宿主自动结束 AI 的编辑前要安静够久（停下时的检查可能把这一轮推回去）。 */
    lastAt(where) {
      let last = 0;
      for (const [id, s] of sessions) {
        let hit;
        if (typeof where?.session === "string") hit = id === where.session;
        else {
          try {
            hit = typeof where?.chat === "string" && chatKeyOf(id) === where.chat;
          } catch {
            hit = false;
          }
        }
        if (hit) last = Math.max(last, s.step, s.stop);
      }
      return last;
    },
    /** where → { busy, turns }。 */
    state(where) {
      const at = now();
      if (typeof where?.session === "string") {
        const s = sessions.get(where.session);
        return s === undefined ? { busy: false, turns: 0 } : settle(s, at);
      }
      const chat = typeof where?.chat === "string" ? where.chat : null;
      if (chat === null) return { busy: false, turns: 0 };
      let busy = false;
      let turns = 0;
      for (const [id, s] of sessions) {
        let key;
        try {
          key = chatKeyOf(id);
        } catch {
          key = undefined;
        }
        if (key !== chat) continue;
        const one = settle(s, at);
        busy ||= one.busy;
        turns += one.turns;
      }
      return { busy, turns };
    },
  };
}

/** 在等用户点的确认卡：挂上、等答案、撤下（index.js 用）。 */

/** 卡等多久没人点就算没答。 */
export const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * @param deps.timeoutMs - 卡等多久。
 * @param deps.now - 时钟。
 * @param deps.newId - 生成卡的 id。
 */
export function createCards({ timeoutMs = DEFAULT_TIMEOUT_MS, now = () => Date.now(), newId = () => Math.random().toString(36).slice(2) } = {}) {
  const pending = new Map();
  const waiters = new Set();
  let version = 0;
  const changed = () => {
    version += 1;
    for (const wake of [...waiters]) wake();
  };
  const view = () => ({ version, pending: [...pending.values()].map(({ settle: _settle, ...item }) => item) });

  return {
    /**
     * @param topic - 卡的主题（界面按它取文案，如 "mcp-add"）。
     * @param fields - 卡上显示的字段（字符串），按 topic 解释。
     * @returns "allow" | "deny" | "timeout" | "cancel"。
     */
    ask({ sessionId, topic, fields = {}, signal }) {
      const clean = {};
      for (const [key, value] of Object.entries(fields ?? {})) clean[key] = String(value ?? "");
      return new Promise((resolve) => {
        const id = newId();
        let timer;
        const settle = (choice) => {
          if (!pending.has(id)) return;
          pending.delete(id);
          clearTimeout(timer);
          signal?.removeEventListener?.("abort", onAbort);
          changed();
          resolve(choice);
        };
        const onAbort = () => settle("cancel");
        pending.set(id, { id, sessionId, topic: String(topic ?? ""), fields: clean, at: now(), settle });
        timer = setTimeout(() => settle("timeout"), timeoutMs);
        timer.unref?.();
        signal?.addEventListener?.("abort", onAbort, { once: true });
        changed();
        if (signal?.aborted) settle("cancel");
      });
    },
    answer(id, choice) {
      const entry = pending.get(String(id ?? ""));
      if (entry === undefined) throw Object.assign(new Error("This confirmation is no longer open"), { code: "confirm/stale" });
      if (!["allow", "deny"].includes(choice)) throw Object.assign(new Error("Choose allow or deny"), { code: "confirm/invalid" });
      entry.settle(choice);
    },
    /** 给界面：版本号和在等的卡。 */
    view,
    /** 等到版本号不是 since（或超时）再回。 */
    wait(since, maxMs = 25_000) {
      if (since !== version) return Promise.resolve(view());
      return new Promise((resolve) => {
        const done = () => {
          waiters.delete(done);
          clearTimeout(timer);
          resolve(view());
        };
        const timer = setTimeout(done, maxMs);
        timer.unref?.();
        waiters.add(done);
      });
    },
  };
}

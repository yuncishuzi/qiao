// 测试用：合并调用那条路（lib/quick.js askSentence）。quick-merged.test.mjs 设 globalThis.QUICK_MERGED_RUN 再引
// quick / direct / fast 那几个测试文件：每个用例给的分开问的 gate（kindGate、judge、dropGate、addOnGate）拼成一个 sentenceGate
// （同时问各题，照 index.js 回 { kind, follow, drop, addOn }），同一组用例再走一遍。用例自己给了 sentenceGate 的不动。

/** 照分开问的那几个 gate 回合并调用的回答。 */
export function sentenceGateOf(o) {
  return async (text, signal, { kind: withKind = true, windows, fast, follow, drop, addOn } = {}) => {
    const out = {};
    const jobs = [];
    if (withKind !== false && typeof o.kindGate === "function") {
      jobs.push((async () => {
        const extra = { ...(windows ? { windows } : {}), ...(fast ? { fast } : {}) };
        try {
          const got = await o.kindGate(text, signal, Object.keys(extra).length ? extra : undefined);
          const obj = got && typeof got === "object" ? got : {};
          const early = got && typeof got === "object" ? got.early : got;
          out.kind = { early: early === true ? true : early === false ? false : null, choice: typeof obj.choice === "string" ? obj.choice : "", place: obj.place ?? null, fast: obj.fast ?? null };
        } catch {
          out.kind = { early: null, choice: "", place: null, fast: null };
        }
      })());
    }
    if (follow && typeof o.judge === "function") {
      jobs.push((async () => {
        const at = (o.now ?? Date.now)();
        try {
          out.follow = await o.judge({ asks: follow.asks, reply: follow.reply, text, endedAt: at - follow.minutes * 60_000, now: at, signal });
        } catch {
          out.follow = { follow: false, by: "error" };
        }
      })());
    }
    if (drop && typeof o.dropGate === "function") {
      jobs.push((async () => {
        try { const v = await o.dropGate(text, signal, drop.doing); out.drop = v === "end" || v === "back" || v === "end-do" ? v : v === true; } catch { out.drop = false; }
      })());
    }
    if (addOn && typeof o.addOnGate === "function") {
      jobs.push((async () => {
        let v = null;
        try { v = await o.addOnGate(addOn.doing, text, signal, addOn.latest); } catch { v = null; }
        out.addOn = v === true ? "add" : v === "ask" ? "ask" : v === false ? "fix" : v === "other" ? "other" : null;
      })());
    }
    await Promise.all(jobs);
    return out;
  };
}

/** createQuick → 合并调用那一遍时换成带 sentenceGate 的；平常原样。 */
export function quickFor(createQuick) {
  return globalThis.QUICK_MERGED_RUN === true ? (o) => createQuick(o?.sentenceGate ? o : { ...o, sentenceGate: sentenceGateOf(o) }) : createQuick;
}

/**
 * 快捷输入的思考档位（用户 12-21：默认不思考，做不成再开）。
 *
 * - 平时：会话建好时就换成最低一档（lib/quick-model.js baseLevel，有「关闭」就关）。index.js quickModel 换模型时一起定，
 *   这个模型认得哪些档位、默认是哪档也在那时取好，按会话记在这里（记失败的地方是同步的，不能现场去问）。
 * - 做不成才往上调：这一轮里 desktop 的结果出了 ✗ 开头的行或「⚠ 看起来没做成」，或者快捷输入的快路没做完交给大模型
 *   （出错、卡住；要用户确认、用户在动键盘这类不算）：一次 → 低（low），两次及以上 → 高（high）；模型没有那一档就用往上
 *   最近的一档，已经不低于它就不动。
 * - 调档位走 agent.model.select（只改档位，dsh 不插「换了模型」的提示），在记失败的当下做，都在下一步准备之前。
 *   dsh 0.3.0 一步准备好以后不许 agent/request 再改档位（dsh-agent-loop agent.ts prepareRequest 会抛错），所以不在那里改。
 * - 一轮结束清零，档位换回最低（推迟到通知外面；只换自己调上去的，用户这期间自己改了就不动）。快路没做完发生在两轮之间，
 *   记下的次数等接手的那一轮开始时才算；没接上（用户撤了、下一句不是交接的那句）就不带进下一轮。
 * - 只看宿主自己写的结构（✗ 开头的行、「⚠ 看起来没做成」、快路的失败类别），不看用户的话、不用词表。
 */
import { keptLines } from "./memory.js";
import { LEVELS } from "./quick-model.js";

/** 第几次做不成 → 想要的档位（没有就往上找）。 */
const WANT = ["low", "high"];
/** 快路没做完的这些原因跟难不难无关，不调档位。 */
const NOT_HARD = new Set(["用户在操作", "要确认", "要用户决定"]);
/** 自动：每轮自己挑模型和档位，不管。 */
/** 最多记几个会话（同 index.js 别的按会话记的表）。 */
const MAX_SESSIONS = 64;

const rank = (level) => (typeof level === "string" ? LEVELS.indexOf(level) : -1);

/**
 * 跟难不难无关的失败：用户在动键盘鼠标（run.js 的 ✗ 行、画画被打断），用户或系统没给权限、审批被拒（批里写成
 * `✗ 指令：CODE: …`，抛错时是 error.code）。同快路的「用户在操作」（lib/fast.js fastFailKind）。index.js notHardError 也用它。
 */
export const NOT_HARD_TEXT =
  /用户正在用键盘|用户动了键盘|先别动键盘鼠标|USER_ACTIVE|INPUT_GAP_TIMEOUT|INPUT_BUSY|APP_ACCESS_DENIED|SYSTEM_INPUT_(?:DENIED|APPROVAL_CANCELLED)|APPROVAL_(?:REJECTED|CANCELLED)/u;

/**
 * desktop 一次的结果里有没有做不成的行：✗ 开头的，或「⚠ 看起来没做成」（核对没过）。
 * 别的 ⚠（读不出控件树这类提醒）、用户在动键盘鼠标的 ✗ 不算。
 */
export function failedResult(text) {
  return keptLines(text).some((line) => !NOT_HARD_TEXT.test(line) && (/^✗/u.test(line) || /^⚠\s*看起来没做成/u.test(line)));
}

/**
 * 做不成 n 次时用哪一档。
 * @param list - 模型认得的档位，从低到高（lib/quick-model.js levels）。
 * @param current - 现在实际用的档位（没写的先换成模型默认的那档）；不知道是哪档（undefined、不认得）就不调：
 *   没写可能是模型默认的 high，不能当最低。
 * @returns 要换成的档位；不用换为 undefined。
 */
export function raised(list, n, current) {
  if (!Array.isArray(list) || list.length === 0 || !(n > 0) || rank(current) < 0) return undefined;
  const want = WANT[Math.min(n, WANT.length) - 1];
  const target = list.find((level) => rank(level) >= rank(want)) ?? list[list.length - 1];
  return rank(target) > rank(current) ? target : undefined;
}

/**
 * @param deps.agentOf(sid) - 会话 id → dsh 的 Agent（model.current / model.select）；拿不到为 undefined。
 * @param deps.log - 开发日志（可选）。
 * @param deps.defer - 推迟执行（默认 queueMicrotask：一轮结束的通知里不同步写会话）。
 */
export function createGears({ agentOf, log, defer = queueMicrotask } = {}) {
  const routes = new Map(); // 会话 id → { provider, model, levels, base, defaultEffort, raisedTo? }（quickModel 定的）
  const fails = new Map(); // 会话 id → 这一轮做不成几次
  const handed = new Map(); // 会话 id → 快路没做完交出去了（1；接手那一轮开始时并进 fails）
  const keep = (map, sid, value) => {
    map.delete(sid);
    map.set(sid, value);
    while (map.size > MAX_SESSIONS) map.delete(map.keys().next().value);
  };
  const same = (a, b) => a?.provider === b?.provider && a?.model === b?.model;
  const currentOf = (agent) => {
    try { return agent?.model?.current?.(); } catch { return undefined; }
  };
  /** 按这一轮的次数调高：只在 quickModel 定的那个模型上（用户在会话里换了模型就不管）、不是自动时。 */
  const raise = (sid) => {
    const route = routes.get(sid);
    const n = fails.get(sid) ?? 0;
    if (!route || n === 0) return;
    const agent = agentOf?.(sid);
    const now = currentOf(agent);
    if (!now || !same(now, route) || typeof agent?.model?.select !== "function") return;
    const next = raised(route.levels, n, now.reasoningEffort ?? route.defaultEffort);
    if (next === undefined) return;
    try {
      agent.model.select({ provider: now.provider, model: now.model, reasoningEffort: next });
      route.raisedTo = next;
      log?.(`quick: ${sid}: ${n} step(s) did not work, thinking ${now.reasoningEffort ?? "default"} → ${next}`);
    } catch { /* 换不了就照旧 */ }
  };
  const bump = (sid) => {
    keep(fails, sid, (fails.get(sid) ?? 0) + 1);
    raise(sid);
  };
  /** 换回最低：只在还是自己调上去的那档时。 */
  const restore = (sid) => {
    const route = routes.get(sid);
    if (!route || route.raisedTo === undefined) return;
    const raisedTo = route.raisedTo;
    delete route.raisedTo;
    const agent = agentOf?.(sid);
    const now = currentOf(agent);
    if (!now || !same(now, route) || now.reasoningEffort !== raisedTo || typeof agent?.model?.select !== "function") return;
    try {
      agent.model.select({ provider: now.provider, model: now.model, ...(route.base === undefined ? {} : { reasoningEffort: route.base }) });
    } catch { /* 换不了就照旧 */ }
  };
  return {
    /** quickModel 换好模型时：这个会话用的模型、认得的档位、最低档（base）、不写档位时模型默认的那档。 */
    setup(sid, { provider, model, levels = [], base, defaultEffort } = {}) {
      if (sid === undefined || !provider || !model) return;
      keep(routes, sid, { provider, model, levels: [...levels], base, defaultEffort });
    },
    /** desktop 一次的结果（index.js onResult）：这个会话正跑着一轮时才算（一轮外的 /do、后台的不算）。 */
    result(sid, text, { inTurn = true } = {}) {
      if (sid === undefined || !inTurn || !routes.has(sid) || !failedResult(text)) return;
      bump(sid);
    },
    /** 快路（lib/fast.js runFast）没做完、交给大模型：kind 是 fastFailKind 的类别。接手那一轮开始时才算（turnStart）。 */
    fastFailed(sid, kind) {
      if (sid === undefined || !routes.has(sid)) return;
      if (NOT_HARD.has(kind)) {
        handed.delete(sid); // 前一次没接上的也不带过来
        return;
      }
      // 一次快路只记一次（不累加）：没接上的交接不会留到下次、直接跳到高档
      keep(handed, sid, 1);
    },
    /**
     * 一轮开始（会话收进这一轮的第一条消息，下一步准备之前）：上一轮没换回去的先换回去；是快路交接的那句，
     * 把记下的次数并进来、调高。
     * @param fromHandoff - 这一轮是不是快路没做完交出来的那句（index.js 的 fastHanded）。
     */
    turnStart(sid, { fromHandoff = false } = {}) {
      if (sid === undefined) return;
      fails.delete(sid);
      const n = handed.get(sid) ?? 0;
      handed.delete(sid);
      restore(sid);
      if (fromHandoff && n > 0) {
        keep(fails, sid, n);
        raise(sid);
      }
    },
    /** 一轮结束：清零，档位换回最低（推迟到通知外面做）。 */
    turnEnd(sid) {
      if (sid === undefined) return;
      fails.delete(sid);
      if (routes.get(sid)?.raisedTo !== undefined) defer(() => restore(sid));
    },
    /** 会话删了、归档了、卸下了：全忘掉。 */
    forget(sid) {
      routes.delete(sid);
      fails.delete(sid);
      handed.delete(sid);
    },
    count: (sid) => fails.get(sid) ?? 0,
  };
}

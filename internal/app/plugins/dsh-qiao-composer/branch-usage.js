/**
 * 分支会话（侧边对话、「分支到新对话」）自己的用量：输入框下面那行用量读 dsh 的 tokenUsage / sessionStats，两者都把
 * 整份日志加起来，分支出来的会话把继承来的那段（来源会话分支前的全部轮次）也算进去，侧边对话一开就显示主对话的用量
 * （用户 12-15：主对话 48.8K、侧边对话问了一句就是 98.9K）。
 *
 * 这里注册一个 projection `qiaoBranchUsage`：dsh 在 init 里给出继承前缀的长度（inheritedEventCount，事件的 seq 就是
 * 它在日志里的位置），seq 落在前缀里的事件一律跳过，其余照 dsh 的规则累加。不是分支的会话（前缀为 0）view 是 null，
 * 页面照旧用 dsh 的两份数字，所以两边只在分支会话上不同。
 *
 * 累加规则抄自 dsh 0.3：
 *  - token：dsh-token-meter 的 tokenUsageProjectionDefinition（assistant/message 带的 usage，或 assistant/attempt 流里
 *    最后一个 usage 块；同一步的新样本替换旧样本；llm/retry-started 之后同一步重新累加，失败那次照样计费）。
 *  - 轮次、步数、模型用时、工具用时：dsh-session-stats 的 sessionStatsProjectionDefinition 里对应的那几项。首 token 时间和
 *    输出速度要解析打包过的流，不抄，页面上这两项仍是 dsh 的整段平均（平均值带上继承的部分也不误导）。
 * 分支自己的活从它的第一个 turn/start 算起（前缀后面 dsh 补的来源那一轮的收尾不算）。
 * scripts/composer/composer.test.mjs 拿同一串事件核对；dsh 改了这两份规则，scripts/dsh-compat 的锚点会报出来。
 *
 * 只用 Node 标准库（本插件用绝对路径加载，解析不到 dsh 的依赖），schema 是只有 parse 的小对象。
 */

export const BRANCH_USAGE_KEY = "qiaoBranchUsage";

const BUCKETS = ["uncachedInputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"];
const TIMES = ["llmMs", "toolMs"];
const COUNTS = ["turns", "steps"];

const isCount = (value) => Number.isInteger(value) && value >= 0;
const isTime = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const nonNegative = (value) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

function zeroTokens() {
  return { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
}

/** 一次 usage 样本换成四个计费桶（同 dsh 的 bucketsFrom）。 */
function bucketsFrom(usage) {
  return {
    uncachedInputTokens: nonNegative(usage.inputTokens),
    outputTokens: nonNegative(usage.outputTokens),
    cacheReadTokens: nonNegative(usage.cacheReadTokens),
    cacheWriteTokens: nonNegative(usage.cacheWriteTokens)
  };
}

const sameBuckets = (a, b) => BUCKETS.every((key) => a[key] === b[key]);

/** assistant/message 的 usage，或流里最后一个 usage 块（同 dsh 的 usageOf + lastAssistantStreamChunk）。 */
export function usageOf(event) {
  if (event.type === "assistant/message" && event.data?.usage !== undefined) return event.data.usage;
  if (event.type !== "assistant/message" && event.type !== "assistant/attempt") return undefined;
  const stream = Array.isArray(event.data?.stream) ? event.data.stream : [];
  for (let i = stream.length - 1; i >= 0; i -= 1) {
    const record = stream[i];
    if (record?.type === "chunk" && record.chunk?.type === "usage") return record.chunk.usage;
  }
  return undefined;
}

export function initBranchUsage(inheritedEventCount) {
  const state = {
    inherited: isCount(Number(inheritedEventCount)) ? Number(inheritedEventCount) : 0,
    owned: false,
    tokens: zeroTokens(),
    last: null,
    turns: 0,
    steps: 0,
    lastTurn: null,
    llmMs: 0,
    toolMs: 0,
    openStep: null,
    pendingCalls: {},
    view: null
  };
  state.view = viewOf(state);
  return state;
}

function applyTokens(state, event) {
  if (event.type === "llm/retry-started") {
    return state.last !== null && state.last.turn === event.data?.turn && state.last.step === event.data?.step ? { ...state, last: null } : state;
  }
  const sample = usageOf(event);
  if (sample === undefined || sample === null || typeof sample !== "object") return state;
  const { turn, step } = event.data;
  const buckets = bucketsFrom(sample);
  const previous = state.last !== null && state.last.turn === turn && state.last.step === step ? state.last.buckets : undefined;
  if (previous !== undefined && sameBuckets(previous, buckets)) return state;
  const tokens = {};
  for (const key of BUCKETS) tokens[key] = state.tokens[key] - (previous?.[key] ?? 0) + buckets[key];
  return { ...state, tokens, last: { turn, step, buckets } };
}

function applyStats(state, event) {
  switch (event.type) {
    case "step/start":
      return { ...state, openStep: { turn: event.data.turn, step: event.data.step, startTime: event.time } };
    case "assistant/message": {
      const open = state.openStep;
      if (open === null || open.turn !== event.data.turn || open.step !== event.data.step) return state;
      return { ...state, llmMs: state.llmMs + Math.max(0, event.time - open.startTime), openStep: null };
    }
    case "tool/call":
      return { ...state, pendingCalls: { ...state.pendingCalls, [event.data.callId]: event.time } };
    case "tool/result": {
      const callId = event.data?.message?.source?.callId;
      if (!Object.hasOwn(state.pendingCalls, callId)) return state;
      const pendingCalls = { ...state.pendingCalls };
      const dispatched = pendingCalls[callId];
      delete pendingCalls[callId];
      return { ...state, toolMs: state.toolMs + Math.max(0, event.time - dispatched), pendingCalls };
    }
    case "step/end":
      return {
        ...state,
        turns: state.lastTurn === event.data.turn ? state.turns : state.turns + 1,
        steps: state.steps + 1,
        lastTurn: event.data.turn,
        openStep: null
      };
    case "turn/end":
      return Object.keys(state.pendingCalls).length === 0 ? state : { ...state, pendingCalls: {} };
    default:
      return state;
  }
}

/** 页面拿到的值：四个 token 桶 + 轮次、步数、两项用时。 */
function viewOf(state) {
  return { ...state.tokens, turns: state.turns, steps: state.steps, llmMs: state.llmMs, toolMs: state.toolMs };
}

const VIEW_KEYS = [...BUCKETS, ...COUNTS, ...TIMES];

/**
 * 一个事件：继承前缀里的跳过（同一个引用，dsh 就不往下推），其余先算 token 再算轮次和用时。数字没变时沿用上一个
 * view 对象：dsh 按引用比较 view，换了对象就会推一次。
 */
export function applyBranchUsage(state, event) {
  if (state.inherited === 0 || typeof event?.seq !== "number" || event.seq < state.inherited) return state;
  // 前缀后面 dsh 还接着补几条：session/end-seed，以及分支时没结束的那一轮的收尾（补的 tool/result、step/end、turn/end，
  // 带的是来源那一轮的编号，dsh-session 的 buildForkSeed / openTurnClosers）。那是来源的活：从分支自己的第一个
  // turn/start 起才算。
  if (!state.owned) {
    if (event.type !== "turn/start") return state;
    state = { ...state, owned: true };
  }
  const next = applyStats(applyTokens(state, event), event);
  if (next === state) return state;
  const view = viewOf(next);
  next.view = state.view !== null && VIEW_KEYS.every((key) => state.view[key] === view[key]) ? state.view : view;
  return next;
}

/** 不是分支会话时 null（页面用 dsh 的数字）。 */
export function branchUsageView(state) {
  return state.inherited === 0 ? null : state.view;
}

const fail = (what) => {
  throw new Error(`qiao-composer: ${BRANCH_USAGE_KEY} ${what}`);
};

const stateSchema = {
  parse(value) {
    if (value === null || typeof value !== "object") fail("state is not an object");
    if (!isCount(value.inherited)) fail("state.inherited is not a count");
    if (typeof value.owned !== "boolean") fail("state.owned is not a boolean");
    const out = initBranchUsage(value.inherited);
    out.owned = value.owned;
    for (const key of BUCKETS) out.tokens[key] = isCount(value.tokens?.[key]) ? value.tokens[key] : fail(`state.tokens.${key} is not a count`);
    for (const key of COUNTS) out[key] = isCount(value[key]) ? value[key] : fail(`state.${key} is not a count`);
    for (const key of TIMES) out[key] = isTime(value[key]) ? value[key] : fail(`state.${key} is not a duration`);
    out.lastTurn = isCount(value.lastTurn) ? value.lastTurn : null;
    const last = value.last;
    out.last = last && isCount(last.turn) && isCount(last.step) && last.buckets && BUCKETS.every((key) => isCount(last.buckets[key]))
      ? { turn: last.turn, step: last.step, buckets: { ...last.buckets } }
      : null;
    const open = value.openStep;
    out.openStep = open && isCount(open.turn) && isCount(open.step) && isTime(open.startTime) ? { turn: open.turn, step: open.step, startTime: open.startTime } : null;
    out.pendingCalls = {};
    if (value.pendingCalls && typeof value.pendingCalls === "object") {
      for (const [id, time] of Object.entries(value.pendingCalls)) if (isTime(time)) out.pendingCalls[id] = time;
    }
    out.view = viewOf(out);
    return out;
  }
};

const viewSchema = {
  parse(value) {
    if (value === null) return null;
    if (typeof value !== "object") fail("view is not an object");
    const out = {};
    for (const key of [...BUCKETS, ...COUNTS]) out[key] = isCount(value[key]) ? value[key] : fail(`view.${key} is not a count`);
    for (const key of TIMES) out[key] = isTime(value[key]) ? value[key] : fail(`view.${key} is not a duration`);
    return out;
  }
};

export const branchUsageProjection = {
  key: BRANCH_USAGE_KEY,
  stateVersion: 2,
  stateSchema,
  init: (_header, inheritedEventCount) => initBranchUsage(inheritedEventCount),
  apply: applyBranchUsage,
  // 不进会话列表的摘要：只有打开的会话的输入框读它。
  wire: { viewSchema, view: branchUsageView, summary: false }
};

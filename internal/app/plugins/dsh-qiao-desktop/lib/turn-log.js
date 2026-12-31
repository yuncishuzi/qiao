/**
 * 宿主自己发的电脑操作调用，不在会话日志里留下一轮之外的程序子调用记录。
 *
 * desktop 经 dsh 的工具管道调 cua（lib/driver.js）：程序模式下发的是 cua_run_code，程序里每调一次 cua，
 * dsh 的程序工具都往会话里记一条 tool/ptc-dispatch-start 和一条 tool/ptc-dispatch，不管这次调用有没有记进会话。
 * 会话的格式要求这两种记录只能出现在一轮（turn/start…turn/end）里面；一轮之外的读回来时整个会话算坏的：
 * 打不开，「新建会话」挑中它复用时也建不了（12-21 预览版：快捷输入的 /do 一条命令记下 30 多条，新建会话失败）。
 * 这是 dsh 的问题（程序子调用的记录不看根调用记没记）；dsh 修好以后删掉这一层（scripts/desktop/turn-log.test.mjs 第一条会提醒）。
 *
 * 一轮之外调电脑操作的有：会话里的 /do（快捷输入、用户自己打、手机发的；B 路也在它里面），后台做的 task、后台盯（job 跑着时这一轮早结束了），
 * 还有一轮里发出、一轮结束后才回来的调用。dsh 没有不记这两种记录的调法：在会话的 append 上加一层，只拦这两种记录、
 * 只拦宿主自己发的调用（根调用 id 是 ownCallId 起的）、只在这时没有开着的一轮时拦。别的记录、模型自己的调用、一轮里面的记录原样写。
 * 结尾那条只在它的开头写进去了、这时又开着一轮时才写（不然读回来是「没有开头」或「在一轮之外」）；只剩开头读得回来。
 * 拦下的开头照样交给 onHostDispatch 的监听（快捷输入的授权卡要拿调用的参数，lib/quick.js noteCall）。
 */

const GUARD = Symbol.for("qiao.desktop.turnLog");
const ROOTS = Symbol.for("qiao.desktop.hostRoots");
const LISTENERS = Symbol.for("qiao.desktop.hostDispatchListeners");
const PTC_START = "tool/ptc-dispatch-start";
const PTC_END = "tool/ptc-dispatch";
/** 根调用跑完以后还认多久（程序子调用的结尾记录可能晚到）。跑着的一直认，不按条数挤掉。 */
export const ROOT_GRACE_MS = 10 * 60_000;
const SUBS_MAX = 8192;

/** 宿主发过的根调用 id → 认到什么时候（跑着的是 Infinity）。挂在全局上：插件重载后旧的那层也认新的。 */
function roots() {
  if (!(globalThis[ROOTS] instanceof Map)) globalThis[ROOTS] = new Map();
  return globalThis[ROOTS];
}

function prune(map, now) {
  for (const [id, until] of map) if (until < now) map.delete(id);
}

/** 记下一个宿主自己发的根调用 id（lib/driver.js ownCallId），跑完之前一直认。 */
export function markHostRoot(id, now = Date.now()) {
  if (typeof id !== "string" || !id) return;
  const map = roots();
  if (map.size > 256) prune(map, now);
  map.set(id, Infinity);
}

/** 根调用跑完了（lib/driver.js releaseCallId）：再认 graceMs，之后不认。 */
export function releaseHostRoot(id, graceMs = ROOT_GRACE_MS, now = Date.now()) {
  const map = roots();
  if (map.has(id)) map.set(id, now + graceMs);
}

export function isHostRoot(id, now = Date.now()) {
  if (typeof id !== "string") return false;
  const until = roots().get(id);
  return until !== undefined && until >= now;
}

function listeners() {
  if (!(globalThis[LISTENERS] instanceof Set)) globalThis[LISTENERS] = new Set();
  return globalThis[LISTENERS];
}

/** 拦下的宿主子调用开头：listener(session, data)，data 和 tool/ptc-dispatch-start 的一样。@returns 取消 */
export function onHostDispatch(listener) {
  const set = listeners();
  set.add(listener);
  return () => { set.delete(listener); };
}

function capped(set, value) {
  set.add(value);
  while (set.size > SUBS_MAX) set.delete(set.values().next().value);
}

/**
 * 给一个会话加上这一层（每个会话对象只加一次；再加只换「现在有没有开着的一轮」的问法）。
 * @param session - dsh 的会话（agent.session）。
 * @param turnOpen - () => 这个会话现在有没有开着的一轮；出错当没有。
 * @returns 加上了没有（没有 append、对象加不了属性的不加）。
 */
export function guardTurnLog(session, turnOpen) {
  if (!session || typeof session.append !== "function" || typeof turnOpen !== "function") return false;
  const have = session[GUARD];
  if (have) {
    have.turnOpen = turnOpen;
    return true;
  }
  if (!Object.isExtensible(session)) return false;
  // written：写进去了开头的子调用（结尾只跟着它们写）；dropped：拦下了开头的（根调用过了宽限期，结尾也认得出来）
  const state = { turnOpen, written: new Set(), dropped: new Set() };
  const open = () => {
    try { return state.turnOpen() === true; } catch { return false; }
  };
  const keep = (type, data) => {
    if (type !== PTC_START && type !== PTC_END) return true;
    const sub = data?.subCallId;
    if (type === PTC_END) {
      if (state.written.delete(sub)) return open();
      if (state.dropped.delete(sub)) return false;
      return !isHostRoot(data?.rootCallId);
    }
    if (!isHostRoot(data?.rootCallId)) return true;
    if (open()) {
      capped(state.written, sub);
      return true;
    }
    capped(state.dropped, sub);
    for (const listener of listeners()) {
      try { listener(session, data); } catch { /* 只是通知 */ }
    }
    return false;
  };
  const original = session.append;
  const append = function (type, ...rest) {
    if (typeof type === "string") return keep(type, rest[0]) ? original.call(session, type, ...rest) : undefined;
    if (Array.isArray(type)) {
      // 一批里有要拦的才动：写剩下的，回的数组和输入一一对应（拦下的那几个位置是 undefined）
      const kept = type.map((input) => !Array.isArray(input) || keep(input[0], input[1]));
      if (kept.every(Boolean)) return original.call(session, type, ...rest);
      const inputs = type.filter((_, i) => kept[i]);
      const committed = inputs.length ? original.call(session, inputs, ...rest) : [];
      let at = 0;
      return type.map((_, i) => (kept[i] ? committed[at++] : undefined));
    }
    return original.call(session, type, ...rest);
  };
  try {
    session.append = append;
  } catch {
    return false;
  }
  if (session.append !== append) return false;
  try {
    Object.defineProperty(session, GUARD, { value: state });
  } catch {
    // 记不上标记：换回去，免得下次再套一层
    try { session.append = original; } catch { /* 换不回也只是多一层 */ }
    return false;
  }
  return true;
}

/** 按 dsh 的轮次投影问「现在有没有开着的一轮」（ctx 拿不到 agents 时当没有）。 */
export function turnOpenFor(ctx, session) {
  return () => {
    const agents = ctx?.get?.("agents");
    return agents?.turnBoundaryOf?.(session)?.openTurnStartSeq != null;
  };
}

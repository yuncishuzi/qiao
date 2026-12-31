// 电脑操作这一轮、每一步的宿主核对结论（按会话 id）。desktop 插件记，社区版里没有自动选模型，暂时没人读：
// - 这一轮算不算电脑操作轮（快捷输入框发起的，或上一轮调过 desktop，每轮重算）：Auto 第一步不等选模型的判断；
// - 上一步是不是宿主真核对过的结果：Auto 把下一步的思考档降到最低（QIAO_CUA_EFFORT_STEP）。
// 两个插件在同一个进程里，经 globalThis[Symbol.for("qiao.cua.steps")] 交接（和 qiao.bot 那些一样）。

const KEY = Symbol.for("qiao.cua.steps");
const MAX_SESSIONS = 200;

/**
 * desktop 这一次调用的结果是不是宿主核对过的「做成了」：run.js 在宿主真核对过（看了截图、读回对上）时记 stats.verified（{ did, app }，快捷框先出结果也用它）；
 * 结果里还有 ✗、⚠、✘ 开头的行（act 有一行没成、按 goal 接着做的那种，前面的行还在）、出错、被拦下的都不算。
 * @param result - dsh 工具结果（value 是 desktop execute 的返回）。
 */
export function verifiedResult(result) {
  if (!result || result.isError === true) return false;
  const value = result.value;
  if (!value || value.ok === false || !value.stats?.verified) return false;
  const lines = Array.isArray(value.lines) ? value.lines : [];
  return !lines.some((l) => /^\s*[✗⚠✘]/.test(String(l)));
}

/** 会话事件里是不是排进了用户的话（下一轮的、这一轮插进来的都算）。 */
export function userSpliced(event) {
  if (event?.type !== "agent/inbox/spliced") return false;
  return (event.data?.inserted ?? []).some((i) => i?.source?.kind === "user");
}

export function createStepBoard() {
  // 会话 id → { quick: 这一轮从快捷输入框来, nextQuick: 一轮还没结束时排进来的下一轮是不是从快捷输入框来,
  //             running: 有一轮在跑, usedNow / usedPrev: 这一轮、上一轮调过 desktop,
  //             calls / ok / bad: 这一步的工具调用数、核对过的数、有没有没核对上的, last: 上一步核对过 }
  const sessions = new Map();
  const at = (sid) => {
    let s = sessions.get(sid);
    if (!s) {
      s = { quick: false, nextQuick: undefined, running: false, usedNow: false, usedPrev: false, calls: 0, ok: 0, bad: false, last: false };
      sessions.set(sid, s);
      while (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    }
    return s;
  };
  const valid = (sid) => typeof sid === "string" && sid.length > 0;
  const resetStep = (s) => { s.calls = 0; s.ok = 0; s.bad = false; };
  return {
    /** 用户发了新消息：上一步的结论作废。 */
    said(sid) {
      if (!valid(sid)) return;
      const s = at(sid);
      resetStep(s);
      s.last = false;
    },
    /** 一轮开始：一轮还在跑时排进来的那句话，这时才算这一轮的。 */
    turnStart(sid) {
      if (!valid(sid)) return;
      const s = at(sid);
      s.running = true;
      if (s.nextQuick !== undefined) { s.quick = s.nextQuick; s.nextQuick = undefined; }
    },
    /**
     * 一轮结束：这一轮的都清掉，「调过 desktop」挪成上一轮的。没有新用户消息的下一轮（后台任务做完、监听叫醒）
     * 不沿用快捷输入的标记；有新消息的，那句话排进来时会重新记。
     */
    turnEnd(sid) {
      if (!valid(sid) || !sessions.has(sid)) return;
      const s = at(sid);
      resetStep(s);
      s.last = false;
      s.running = false;
      s.quick = false;
      s.usedPrev = s.usedNow;
      s.usedNow = false;
    },
    /** 这一轮（用户这句话）是不是从快捷输入框来的。一轮还在跑时排进来的，等下一轮开始再算。 */
    quick(sid, on) {
      if (!valid(sid)) return;
      const s = at(sid);
      if (s.running) s.nextQuick = Boolean(on);
      else s.quick = Boolean(on);
    },
    /** 模型发起的一次工具调用开始（desktop 自己的内层调用不记）。 */
    call(sid) { if (valid(sid)) at(sid).calls++; },
    /** 这次调用的结果：desktop 记这一轮调过；核对过记 ok，否则这一步不算核对过。 */
    result(sid, { desktop = false, verified = false } = {}) {
      if (!valid(sid)) return;
      const s = at(sid);
      if (desktop) s.usedNow = true;
      if (verified) s.ok++;
      else s.bad = true;
    },
    /** 一步结束：这一步每个调用都核对过（且至少有一个）才算。没走到结果的调用（数对不上）也不算。 */
    stepEnd(sid) {
      if (!valid(sid) || !sessions.has(sid)) return;
      const s = at(sid);
      s.last = s.calls > 0 && !s.bad && s.ok === s.calls;
      resetStep(s);
    },
    /** 电脑操作轮：快捷输入框发起的，或上一轮（这一轮也算）调过 desktop。只用过一次很久以前的不算。 */
    cuaTurn(sid) {
      const s = valid(sid) ? sessions.get(sid) : undefined;
      return Boolean(s && (s.quick || s.usedNow || s.usedPrev));
    },
    lastVerified(sid) { return Boolean(valid(sid) && sessions.get(sid)?.last); },
  };
}

/** 进程里共用的那一份（没有就建）。 */
export function stepBoard(g = globalThis) {
  if (!g[KEY]) g[KEY] = createStepBoard();
  return g[KEY];
}

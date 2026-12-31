/**
 * 实时盘面的计时（lib/live.js 用，所有实时解法共用）：按下去的键要多久才在画面上生效、游戏多快、现在该提前几步。
 * 宿主知道每个键是照哪一帧决定的、什么时候按的；解法只回报它看到了什么（parseReply 的 seen / tick 两种行）：
 *   seen 键 帧时间：这个键在这一帧生效了（蛇转了向、挡板往那边动了）；
 *   tick 帧时间：游戏在这一帧走了一步（一格一格走的玩法才回；连续动的不回）。
 * 宿主每帧把 clock（view）交给解法：{ lagMs, delayMs, periodMs, lead, calibrated, n, pending: [{ key, t, n, due }] }。
 * lagMs：照一帧决定的键大约在这一帧时间 t 之后多久发出去（截帧、程序算、按前核对、发键，实测的中位数；没按过键时
 * 发键那段先按 PRESS_GUESS_MS 算），一上来就有。游戏收到键还要自己反应一下：看到过生效（seen）以后 delayMs 是帧到画面上生效的实测，含 lagMs。
 * n：数到第几步了（tick 数，掉帧补过）；pending 里的 n 是按下那时第几步。一格一格走的玩法按 n 算还在路上的键哪一步生效
 * （按毫秒算会被取帧的几十毫秒误差带偏一格）。
 * 解法还可以回 forget 键：这个键不计时（比如起步试探的那一键，游戏可能是被它开起来的），宿主把它从 pending 里拿掉。
 *
 * 延迟：一个键第一次在帧 t 看到生效，前一次能看出来却没看出来的时刻是 prev（一格一格走的玩法是上一步，
 * 连续动的是上一帧），延迟就落在 (prev − 决定那帧, t − 决定那帧] 这一段里。从新往旧取交集（最多 5 个），
 * 交不上就停；单独一个怪样本交不上前面两个以上就不算；用交集中点。不同速度下量的样本交起来更准。
 * 一个样本不算（一次慢不等于一直慢）：两个起才给 delayMs。
 * 每格时长：最近 5 段一共用了多久 ÷ 步数；一下隔了一步半以上、中间帧断过（掉帧，那几步没看到）按时间补上步数；
 * 帧一直在来、只是这一步慢了，算一步、这段不进每格时长（连着慢两步才算真变慢）。
 * 提前几步（lead）= 延迟 ÷ 每格时长取整，0～4；游戏变快变慢、延迟变了都现算，不用重新学。
 * （12-19 真机贪吃蛇：掉帧把提前量清零，要再确认两次转弯才恢复；12-20 模拟：用 15 步中位数认不出 200→150 ms 的变速。）
 */

/** 最多提前几步。 */
export const MAX_LEAD = 4;
/** 延迟样本留几个。 */
const SAMPLES = 5;
/** 每格时长看最近几步。 */
const SPAN = 5;
/** 等生效最多等多久（没学到延迟时），过了算这个键没起作用。 */
const GIVE_UP_MS = 2000;
/** lagMs 看最近几次。 */
const LAG_SAMPLES = 9;
/** 还没按过键时，从回了键到键发出去（按前核对读界面、发键）先按这么久算（12-20 真机记录：读界面常要 90～110 ms，发键 50～60 ms）。 */
export const PRESS_GUESS_MS = 150;
const mid = (a) => a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : null;
const keep = (a, v, max) => { if (Number.isFinite(v) && v >= 0) { a.push(v); if (a.length > max) a.shift(); } };

export function liveClock() {
  const marks = []; // 最近几步 { t, n }（n：第几步，掉帧补过）
  const frames = []; // 最近几帧的时间（连续动的玩法，找「上一帧」）
  const delays = []; // { lo, hi }
  const pending = []; // 按了、还没看到生效的键 { key, t（决定那帧）, n（那时第几步） }
  let n = 0, last = null, slowRun = 0;
  const decides = [], presses = []; // 帧时间 → 程序回话；回话 → 键发出去（毫秒）

  const spans = []; // 每格时长的样本 { ms, steps }：最近 SPAN 段
  const period = () => {
    let ms = 0, steps = 0;
    for (const p of spans) { ms += p.ms; steps += p.steps; }
    return steps ? ms / steps : null;
  };
  const span = (from) => {
    let lo = -Infinity, hi = Infinity, k = 0;
    for (let i = delays.length - 1 - from; i >= 0; i--) {
      const a = Math.max(lo, delays[i].lo), b = Math.min(hi, delays[i].hi);
      if (a >= b) break;
      lo = a; hi = b; k++;
    }
    return { lo, hi, k };
  };
  const delay = () => {
    if (delays.length < 2) return null;
    let s = span(0);
    if (s.k === 1 && delays.length >= 3) {
      const older = span(1);
      if (older.k >= 2) s = older;
    }
    return (Math.max(0, s.lo) + s.hi) / 2;
  };
  const lead = () => {
    const d = delay(), P = period();
    return d == null || !P ? 0 : Math.min(MAX_LEAD, Math.max(0, Math.floor(d / P)));
  };
  // 第一个样本就看得出不用提前（第一步、第一帧就生效了）也算学到了
  const calibrated = () => delays.length >= 2 || (delays.length === 1 && delays[0].lo <= 0);

  /** 太久没生效的键丢掉（按了没起作用：反方向、游戏没接）。 */
  function expire(t) {
    const d = delay(), P = period();
    // 学到延迟：过了延迟再两格半；只知道每格多长：最多提前几步再一格半；都不知道：GIVE_UP_MS
    const limit = d != null && P ? d + 2.5 * P : P ? (MAX_LEAD + 1.5) * P : GIVE_UP_MS;
    while (pending.length && t - pending[0].t > limit) pending.shift();
  }

  return {
    /** 每一帧交给解法之前（时间是宿主的 performance.now()）。 */
    frame(t) {
      if (!Number.isFinite(t) || (frames.length && t <= frames.at(-1))) return;
      frames.push(t);
      if (frames.length > 64) frames.shift();
    },
    /** 太久没生效的键丢掉：宿主收完这一次回复的 seen / tick 以后调（一批帧里早的那帧还能认出生效）。 */
    expire(t) {
      if (Number.isFinite(t)) expire(t);
    },
    /** 解法说这个键不计时：拿掉最近按的那个。 */
    forget(key) {
      for (let i = pending.length - 1; i >= 0; i--) if (pending[i].key === key) { pending.splice(i, 1); return; }
    },
    /** 解法看到游戏在帧 t 走了一步。 */
    tick(t) {
      if (!Number.isFinite(t) || (last != null && t <= last)) return;
      const P = period();
      // 隔了一步半以上才报：中间那段帧一直在来（最大帧间隔不到一格），就是这一步慢了，只算一步；
      // 帧断过（卡了一下）才按时间补步数。不然一次偏短的间隔把每格时长估成一半后，正常的每一步都被当成两步，再也纠正不回来
      // （12-20 模拟：开头一帧晚到，每格 200 ms 被认成 100 ms，备用键按早一格撞墙）。
      let steps = 1, slow = false;
      if (last != null && P && t - last > 1.5 * P) {
        slow = true;
        const seen = frames.filter((f) => f >= last && f <= t);
        let gap = seen.length ? Math.max(seen[0] - last, t - seen.at(-1)) : t - last;
        for (let i = 1; i < seen.length; i++) gap = Math.max(gap, seen[i] - seen[i - 1]);
        if (gap > P) { steps = Math.round((t - last) / P); slow = false; }
      }
      // 帧一直在来、这一步却慢了（应用卡了一下、或者报晚了）：步数照加 1，但这段不算进每格时长，免得一次慢把它拉长。
      // 连着慢两步就是真变慢了，照收
      slowRun = slow ? slowRun + 1 : 0;
      if (last != null && (!slow || slowRun >= 2)) { spans.push({ ms: t - last, steps }); if (spans.length > SPAN) spans.shift(); }
      n += steps;
      last = t;
      marks.push({ t, n });
      if (marks.length > SPAN + 1) marks.shift();
    },
    /** 宿主照帧 t 的决定按了 key。 */
    /** 按了一个键：t 是做决定那帧的时间；at 是那时第几步（宿主替解法按的备用键要给，默认现在）。 */
    sent(key, t, at = n) {
      pending.push({ key, t, n: at });
    },
    /** 解法看到 key 在帧 t 生效了：回这一条样本（记耗时用），对不上回 null。排在它前面、没生效的键丢掉。 */
    seen(key, t) {
      const i = pending.findIndex((p) => p.key === key && p.t < t);
      if (i < 0) return null;
      const p = pending[i];
      pending.splice(0, i + 1);
      // 前一次能看出来的时刻：一格一格走的是帧 t 之前的上一步，连续动的是上一帧
      const ticked = marks.length >= 2;
      const before = ticked ? marks.filter((m) => m.t < t).at(-1)?.t : frames.filter((f) => f < t).at(-1);
      const lo = Math.max(0, (before ?? p.t) - p.t), hi = t - p.t;
      if (hi > 0) {
        delays.push({ lo: Math.min(lo, hi - 1e-6), hi });
        if (delays.length > SAMPLES) delays.shift();
      }
      // 记进耗时：不记按了哪个键（耗时记录里不放盘面内容）
      return { elapsed: Math.round(hi), lo: Math.round(lo), lead: lead(), delayMs: delay() == null ? null : Math.round(delay()) };
    },
    /** 程序照帧 t 回了话（宿主的时间）。 */
    decided(t, at) {
      keep(decides, at - t, LAG_SAMPLES);
    },
    /** 回话以后过了 ms 毫秒键才发出去（按前核对 + 发键）。 */
    pressed(ms) {
      keep(presses, ms, LAG_SAMPLES);
    },
    /** 交给解法的那一份。due：预计生效的时刻（还没学到延迟时没有）。 */
    view() {
      const d = delay();
      return {
        lagMs: Math.round((mid(decides) ?? 0) + (mid(presses) ?? PRESS_GUESS_MS)),
        delayMs: d == null ? null : Math.round(d),
        periodMs: period() == null ? null : Math.round(period() * 10) / 10,
        lead: lead(),
        calibrated: calibrated(),
        n,
        pending: pending.map((p) => ({ key: p.key, t: p.t, n: p.n, ...(d != null ? { due: p.t + d } : {}) })),
      };
    },
    summary() {
      const v = this.view();
      return { lagMs: v.lagMs, delayMs: v.delayMs, periodMs: v.periodMs, lead: v.lead, samples: delays.length };
    },
  };
}

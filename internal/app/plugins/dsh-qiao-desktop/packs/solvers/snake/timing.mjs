import { adjacentCells, directionBetween } from "./board.mjs";
const median = samples => samples.length ? [...samples].sort((a,b)=>a-b)[samples.length>>1] : null;
const push = (list, value) => { list.push(value); if (list.length>15) list.shift(); };

// 按键要多久生效、游戏多快、该提前几步，宿主算好放在每帧的 clock 里（插件 lib/live-clock.js，各实时玩法共用）；
// 这里只回报看到了什么（main.mjs：链走了一步回 tick，转到某个按过的方向回 seen），再把 clock 换成定方向要的样子。

/** 截图到交给解法过了多久（只记进耗时）：两边的钟起点不同，按最快的那次对齐。 */
export function frameAge() {
  let offset=Infinity;
  const pipeline=[];
  return {
    capture(frame, now) {
      const cost=(frame.cap ?? 0)+(frame.ms ?? 0);
      offset=Math.min(offset,now-frame.t-cost);
      const age=Math.max(cost,now-frame.t-offset);
      push(pipeline,age);
      return age;
    },
    median: () => median(pipeline),
  };
}

/**
 * clock（宿主给的）+ 还没生效的键（pending，去掉了起步试探的那一键、本帧已经回报生效的）→ 定方向要的：
 * lead（先走定的几步）、cautious（还不知道延迟：别等最后一刻才转）、ahead（还在路上的键从现在起第几步生效）、能不能再按。
 */
const ASSUME_LEAD = 2;
/** 最多提前几步（和宿主的一样）。 */
const MAX_LEAD = 4;
/**
 * seen：自己数的、最近几个键各晚了几步才生效（按下那步之后先走定了几步，main.mjs 记）。
 * 按键常常正好落在游戏换格的边上，同样的时机有时下一步就生效、有时晚一步（12-20 真机：1 步、2 步交替）。
 * 宿主的估计在样本对不上时只信最新那个，可能掉回 0；这里取近几个里最晚的那个当提前量：早一格转弯还能补，晚一格常常就撞了。
 */
export function flight(clock, pending, t, steps = 0, seen = []) {
  // 还没学到延迟：至少当作提前 ASSUME_LEAD 步规划（宁可早转弯；12-20 模拟 450ms：开局撞墙从 72/200 局降到几乎没有）
  const base = clock?.calibrated ? clock?.lead ?? 0 : Math.max(clock?.lead ?? 0, ASSUME_LEAD), P = clock?.periodMs;
  const lead = Math.min(MAX_LEAD, Math.max(base, ...seen));
  // 第几步生效：按步数算（按下那时第 p.n 步，先走定 lead 步，下一步才是它；现在是第 clock.n + steps 步，
  // steps 是这次回复里报的、宿主还没算进 clock.n 的 tick），
  // 不按毫秒（取帧的几十毫秒误差会少算一格）；没有步数时才按毫秒
  const raw = (p) => p.n != null && clock?.n != null ? p.n + lead + 1 - clock.n - steps
    : p.due != null && P ? Math.ceil((p.due - t) / P) : 1;
  // 该生效的那一步过去了、再多等一步也没看到：这一键没起作用（游戏没接、被同一格里后按的键盖掉），
  // 不再等它，也不再因为它不让按（不然要等宿主两三格以后才丢掉它，这期间一个键都发不出去）
  const live = pending.filter((p) => raw(p) >= 0);
  const ahead = lead && P ? live.map((p) => ({ key: p.key, at: Math.max(1, raw(p)) })) : undefined;
  return {
    lead,
    cautious: !clock?.calibrated && !live.length,
    queued: lead ? live.at(-1)?.key : undefined,
    ahead,
    canSend: (key) => !live.length || (live.length <= lead && live.at(-1).key !== key),
  };
}

// Only a newly occupied point adjacent to the previous endpoint can
// acknowledge a direction. Removing a trailing point isn't a movement.
// .wrap(rows)：中途认出四边相通（宿主帧里带 wrap），之后按环绕算，已经看到的不丢。
export function displacement(width, wrapRows=0) {
  let previous, head;
  return Object.assign((cells, explicit) => {
    const old=previous;
    previous=new Set(cells);
    if (!old) { head=explicit; return; }
    const added=cells.filter(p=>!old.has(p));
    if (added.length!==1) {
      if (added.length>1) head=explicit;
      return;
    }
    const p=added[0];
    const neighbors=Object.values(adjacentCells(p,width,wrapRows)).filter(v=>old.has(v));
    const from=neighbors.includes(head) ? head : neighbors.length===1 ? neighbors[0] : null;
    head=explicit ?? p;
    if (from==null || head!==p) return;
    return directionBetween(from,p,width,wrapRows);
  }, { wrap: (rows) => { wrapRows=rows; } });
}

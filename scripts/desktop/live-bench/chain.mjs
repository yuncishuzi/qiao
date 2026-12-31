export { chainTracker } from "../solver-packs/snake/main.mjs";

/**
 * 节拍：每次链走了 steps 格（steps > 0）记下这一帧的 t。
 *   median：相邻两次之间的毫秒 ÷ 后一次走的格数，取中位数（帧间隔会让它跳成整帧的倍数）；
 *   fit：t 对「累计走了几格」做直线拟合的斜率（帧的整数化误差前后抵消）。
 */
export function tempoEstimator() {
  const ev = []; // [t, 累计格数]
  let total = 0;
  return {
    feed(t, steps) {
      if (!steps) return;
      total += steps;
      ev.push([t, total]);
    },
    get n() {
      return total;
    },
    estimate() {
      if (ev.length < 2) return { median: null, fit: null };
      const per = [];
      for (let i = 1; i < ev.length; i++) per.push((ev[i][0] - ev[i - 1][0]) / (ev[i][1] - ev[i - 1][1]));
      per.sort((a, b) => a - b);
      const median = per.length % 2 ? per[(per.length - 1) / 2] : (per[per.length / 2 - 1] + per[per.length / 2]) / 2;
      const n = ev.length;
      const mx = ev.reduce((s, e) => s + e[1], 0) / n, my = ev.reduce((s, e) => s + e[0], 0) / n;
      let sxy = 0, sxx = 0;
      for (const [t, x] of ev) {
        sxy += (x - mx) * (t - my);
        sxx += (x - mx) ** 2;
      }
      return { median, fit: sxx ? sxy / sxx : null };
    },
  };
}

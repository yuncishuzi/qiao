/**
 * 按画面等（watch 的 change，12-19）：盯窗口里的一块，等它变了、或者停下不动了。通用的等：页面加载完、下载走完、
 * 按钮变可点、对方回了消息、进度条走完、某块区域变了或停住了。
 *
 * 纯函数：算要盯的那一块、按一帧帧的变化判断等到没有。截图、连续截（lib/seer.js live）由 run.js 做。
 * 每一帧给两个数（都是这一块里变了的面积占几成，0～1）：
 * - d：和开始时（第一帧）比；
 * - dp：和上一帧比。live 写出去的帧之间可能丢过帧（读得慢时被顶掉），dp 是和上一张截到的比，丢掉的那几张之间的变化
 *   dp 看不到，所以「在动」也看 d 和上一行的 d 差了多少（协议第 16 条）。
 */

/** 默认变了多少才算（这一块的面积占几成）：和比两张截图的 PRINT_MIN 一样。 */
export const WATCH_MIN = 0.003;
/** 「停下不动了」：连着这么久没变。 */
export const STILL_MS = 1000;
export const WATCH_CHANGES = ["changed", "still"];

/**
 * 要盯的那一块（窗口里的点 `[x, y, w, h]`，取整、夹在窗口里）。
 * @param spec - 不给：整个窗口；`#编号`：这个控件本身；`x,y,宽,高`：截图上的像素（frame 给了且不是 points 时）或窗口里的点。
 * @param boundsOf - `#编号` → 控件在屏幕上的 `[x, y, w, h]`，没有为 undefined。
 * @param win - 窗口在屏幕上的位置 `{x, y, width, height}`。
 * @param frame - 截图怎么换算（lib/coords.js）。
 * @returns `{ rect }` 或 `{ error }`。
 */
export function watchArea(spec, boundsOf, win, frame = null) {
  const s = String(spec ?? "").trim();
  if (!s) return { rect: [0, 0, Math.floor(win.width), Math.floor(win.height)] };
  const px = Boolean(frame) && !frame.points;
  const ref = /^#(\d+)$/.exec(s);
  const box = /^(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(\d+(?:\.\d+)?)\s*[,，×x\s]\s*(\d+(?:\.\d+)?)$/.exec(s);
  let r;
  if (ref) {
    const b = boundsOf(ref[1]);
    if (!b || !(b[2] > 0) || !(b[3] > 0)) return { error: `area ${s}：读不到这个控件的位置，换成 x,y,宽,高` };
    r = { x: b[0] - win.x, y: b[1] - win.y, w: b[2], h: b[3] };
  } else if (box) {
    r = { x: Number(box[1]), y: Number(box[2]), w: Number(box[3]), h: Number(box[4]) };
    if (px) r = { x: (r.x * frame.bw) / frame.w, y: (r.y * frame.bh) / frame.h, w: (r.w * frame.bw) / frame.w, h: (r.h * frame.bh) / frame.h };
  } else {
    return { error: `area 写 #编号 或 x,y,宽,高（和 zoom 一样），不认识「${s}」` };
  }
  // 往外取整、夹在窗口里。
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(Math.floor(win.width), Math.ceil(r.x + r.w));
  const y1 = Math.min(Math.floor(win.height), Math.ceil(r.y + r.h));
  if (!(x1 > x0) || !(y1 > y0)) return { error: `area ${s}：这一块不在窗口里` };
  return { rect: [x0, y0, x1 - x0, y1 - y0] };
}

/**
 * 按一帧帧的变化判断等到没有。
 * @param change - "changed"（和开始时比变了 min 以上）或 "still"（连着 stillMs 每帧的变化都不到 min）。
 * @param min - 变了多少才算（面积占几成）。
 * @returns `{ feed({ t, d, dp }) }`：t 是毫秒；d、dp 拿不到（大小对不上）给 null，算在动。等到了回
 *   `{ change, at, amount, moved }`（at：从第一帧起多少毫秒；amount：changed 是那一刻的 d，still 是等的时候 d 最大到过多少；
 *   moved：still 时等的中间动过没有），没等到回 null。
 */
/** 「变了」至少变这么大一片（点²，约两个字；12-19 真机：900×400 里冒出一行字只占 0.3%，整窗里一个词 0.1%，按比例漏掉）。 */
export const CHANGE_PT2 = 150;
/** 「还在动」至少变这么大一片（点²：比一格进度条小）。 */
export const MOVE_PT2 = 60;
/** 和之前出现过的样子差不到这么多（点²）算「变回去了」：光标一亮一灭、来回闪的不算在动（12-19 真机：光标闪得停不下来）。 */
const SAME_PT2 = 12;
/** 一秒里变了超过这么多次算在动，哪怕都是变回去（转圈、动画；光标一秒闪两下）。 */
const BUSY_PER_S = 4;

/**
 * 一帧帧判断等到没有。
 * @param min - 调用方写的「变了几成才算」（0～1）；不写按面积：WATCH_MIN 和约两个字那么大，哪个小用哪个。
 * @param area - 盯的那一块多大（点²），按面积定默认门槛用。
 */
export function createJudge({ change, min = null, area = 0, stillMs = STILL_MS }) {
  const by = (pt2) => (area > 0 ? Math.min(WATCH_MIN, pt2 / area) : WATCH_MIN);
  const changeMin = min ?? by(CHANGE_PT2);
  const moveMin = min ?? by(MOVE_PT2);
  const same = area > 0 ? SAME_PT2 / area : WATCH_MIN / 4;
  const tiny = area > 0 ? 1 / area : 0;
  let t0 = null;
  let quietFrom = null;
  // 「停下」：新出现的样子（d 和见过的都不一样）攒够 moveMin 算动；变回见过的样子不算（光标闪）；一秒里变太多次也算动（转圈）。
  // 慢慢走的进度条每两帧差得很少，攒起来才看得出在动（12-19 真机 + 复审）。
  let seen = [];
  let sumNew = 0;
  let lastD = 0;
  let flips = [];
  let peak = 0;
  let moved = false;
  return {
    get peak() { return peak; },
    feed({ t, d, dp }) {
      if (t0 === null) {
        t0 = t;
        quietFrom = t;
        lastD = typeof d === "number" ? d : 0;
        seen = [lastD];
        return null;
      }
      if (typeof d === "number") peak = Math.max(peak, d);
      if (change === "changed") {
        if (typeof d === "number" && d >= changeMin) return { change, at: t - t0, amount: d, moved: true };
        return null;
      }
      if (typeof d !== "number") {
        moved = true;
        quietFrom = t;
        return null;
      }
      const step = Math.max(typeof dp === "number" ? dp : 0, Math.abs(d - lastD));
      lastD = d;
      if (step >= tiny) flips.push(t);
      flips = flips.filter((x) => t - x < 1000);
      const fresh = !seen.some((v) => Math.abs(d - v) < same);
      if (fresh && step >= tiny) {
        sumNew += step;
        seen.push(d);
        if (seen.length > 32) seen.shift();
      }
      // 一秒里变太多次：只在这一帧也变了时算（停下以后不再拖一秒）。
      if (sumNew >= moveMin || (step >= tiny && flips.length > BUSY_PER_S)) {
        moved = true;
        quietFrom = t;
        sumNew = 0;
        return null;
      }
      if (t - quietFrom >= stillMs) return { change, at: t - t0, amount: peak, moved };
      return null;
    },
  };
}

/** 几成 → 「12%」「0.4%」。 */
export function pct(x) {
  const p = Math.max(0, Number(x) || 0) * 100;
  return p >= 10 ? `${Math.round(p)}%` : `${Math.round(p * 10) / 10}%`;
}

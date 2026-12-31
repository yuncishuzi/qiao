/**
 * 放大截图的一块（第三步，12-17）：模型、决策模型都看不清网页工具栏里的小图标、小色块，模型就去命令行用 sips 裁图、
 * 放大，再 read_image（12-17 三轮画画都这么做，一轮裁 1～4 次）。desktop 自己裁好放大附上。
 *
 * 纯函数：算区域、倍数；截图、裁剪（sharp）、存附件由 index.js / run.js 做。
 * 这里的区域都是窗口里的点（左上角 0,0）。模型写的 x,y,宽,高 是截图上的像素（lib/coords.js，12-18），带着 frame 进来先换成点；
 * 开关关着时模型写的就是窗口里的点，和 observe where: true 写的「@x,y 宽×高」一样。
 */

/** 放大图长边的目标像素：再大模型那边会缩回去，白放大。 */
const LONG_SIDE = 1400;
const MAX_SCALE = 4;
/**
 * 放大图的面积上限。模型那边的路由按面积缩图（DeepSeek 一张图最多 1024 个 token：1400×1400 到模型手里是 1302×1302，
 * 「除以 k」就差出 20 多个点，12-17 审查实测）；不超过这个面积就是原样。
 */
const MAX_AREA = 1280 * 1280;
/** 一块最小多大（点）：太小没有上下文，认不出是哪一排。 */
const MIN_W = 240;
const MIN_H = 120;

/**
 * 解析 zoom 参数：`#12`（这个控件和它周围）或 `x,y,宽,高`（截图上的像素；开关关着时是窗口里的点）。
 * @param spec - 模型写的 zoom。
 * @param boundsOf - `#编号` → 控件在屏幕上的 `[x, y, w, h]`，没有为 undefined。
 * @param win - 窗口在屏幕上的位置 `{x, y, width, height}`。
 * @param frame - 截图怎么换算（lib/coords.js frameOf）；不给或 points 时 x,y,宽,高 就是窗口里的点。
 * @returns `{ region: {x, y, w, h} }`（窗口里的点，已夹在窗口里）或 `{ error }`。
 */
export function zoomRegion(spec, boundsOf, win, frame = null) {
  const px = Boolean(frame) && !frame.points;
  const s = String(spec ?? "").trim();
  let r = null;
  const ref = /^#?(\d+)$/.exec(s);
  const box = /^(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(-?\d+(?:\.\d+)?)\s*[,，\s]\s*(\d+(?:\.\d+)?)\s*[,，×x\s]\s*(\d+(?:\.\d+)?)$/.exec(s);
  if (ref && s.startsWith("#")) {
    const b = boundsOf(ref[1]);
    if (!b || !(b[2] > 0) || !(b[3] > 0)) return { error: `zoom ${s}：读不到这个控件的位置，换成 x,y,宽,高（observe where: true 看位置）` };
    const w = Math.max(MIN_W, b[2] * 3);
    const h = Math.max(MIN_H, b[3] * 3);
    r = { x: b[0] - win.x + b[2] / 2 - w / 2, y: b[1] - win.y + b[3] / 2 - h / 2, w, h };
  } else if (box) {
    r = { x: Number(box[1]), y: Number(box[2]), w: Number(box[3]), h: Number(box[4]) };
    if (!(r.w > 0) || !(r.h > 0)) return { error: `zoom ${s}：宽、高要大于 0` };
    // 截图上的像素 → 窗口里的点。
    if (px) r = { x: (r.x * frame.bw) / frame.w, y: (r.y * frame.bh) / frame.h, w: (r.w * frame.bw) / frame.w, h: (r.h * frame.bh) / frame.h };
  } else {
    return { error: px ? `zoom 写 #编号 或 x,y,宽,高（截图上的像素：左上角和宽高），不认识「${s}」` : `zoom 写 #编号 或 x,y,宽,高（窗口里的点，observe where: true 给的那种），不认识「${s}」` };
  }
  return { region: fit(r, win) };
}

/** 区域补到最小尺寸、夹进窗口里，取整。 */
export function fit(r, win) {
  let { x, y, w, h } = r;
  if (w < MIN_W) { x -= (MIN_W - w) / 2; w = MIN_W; }
  if (h < MIN_H) { y -= (MIN_H - h) / 2; h = MIN_H; }
  w = Math.min(w, win.width);
  h = Math.min(h, win.height);
  x = Math.max(0, Math.min(x, win.width - w));
  y = Math.max(0, Math.min(y, win.height - h));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/** 放大几倍：长边放到约 1400 像素，最多 4 倍，最少 1 倍；取到 0.5。 */
export function zoomScale(region, { shrink = false } = {}) {
  const fitArea = Math.sqrt(MAX_AREA / Math.max(1, region.w * region.h));
  const k = Math.min(LONG_SIDE / Math.max(region.w, region.h), fitArea);
  // 原样就超了面积（给模型看的那一块很大）：缩小到不超，倍数照实写。
  if (shrink && fitArea < 1) return Math.floor(fitArea * 10) / 10;
  return Math.max(1, Math.min(MAX_SCALE, Math.floor(k * 2) / 2));
}

/** 只有图标、看不出名字的按钮（图标字，或者什么名字都没有）。 */
export function iconLike(row) {
  // 只认按钮类。Cell、Image 不算：Safari 网页表格的 AXCell 没有名字、字在子节点里（12-17 审查，r25 实录），会被当成图标区。
  if (!/Button|RadioButton|CheckBox/.test(row?.role ?? "")) return false;
  if (row.help || row.description) return false;
  const name = String(row.name ?? "");
  return !name.trim() || /^[-\s]+$/u.test(name);
}

/**
 * 按意思找图标时给决策模型看哪一块：窗口里所有「只有图标」的控件的外框（至少 3 个、外框不到窗口的三分之一）。
 * @returns 窗口里的点 `{x, y, w, h}`，或 null（不放大，用整窗截图）。
 */
export function iconArea(rows, win) {
  const boxes = rows.filter((r) => iconLike(r) && r.bounds && r.bounds[2] > 0 && r.bounds[3] > 0
    && r.bounds[0] >= win.x - 1 && r.bounds[1] >= win.y - 1 && r.bounds[0] + r.bounds[2] <= win.x + win.width + 1 && r.bounds[1] + r.bounds[3] <= win.y + win.height + 1)
    .map((r) => r.bounds);
  if (boxes.length < 3) return null;
  const x0 = Math.min(...boxes.map((b) => b[0])) - win.x - 12;
  const y0 = Math.min(...boxes.map((b) => b[1])) - win.y - 12;
  const x1 = Math.max(...boxes.map((b) => b[0] + b[2])) - win.x + 12;
  const y1 = Math.max(...boxes.map((b) => b[1] + b[3])) - win.y + 12;
  const r = fit({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, win);
  if (r.w * r.h > (win.width * win.height) / 3) return null;
  return r;
}

/** 告诉模型放大图和窗口位置怎么换算。 */
export function zoomNote(region, k) {
  return `（附上${k >= 1 ? "放大" : "缩小"}图：窗口里 @${region.x},${region.y} 起 ${region.w}×${region.h} 这一块，${k >= 1 ? "放大" : "缩到"} ${k} 倍。图里的位置除以 ${k}，再加上 ${region.x},${region.y}，就是窗口里的位置）`;
}

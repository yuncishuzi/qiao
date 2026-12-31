/**
 * 截图上没有字的图标（看屏回包里的 icons）：宿主编成 #i1、#i2…，附给模型的截图上在每个图标旁边画上小号编号，
 * 模型写 click #i3 就行，不用对着截图估坐标。
 *
 * - icons 是窗口里的点 `[[x, y, w, h], …]`，最多 MAX_ICONS 个，看屏那边已经按从上到下、从左到右排好。
 * - 编号画在图标外面（上、下、右、左，挨着图标），不压住任何一个图标，也不和别的编号叠在一起；哪儿都放不下时挑压得最少的地方。
 * - 字是自带的 5×7 点阵数字：不靠字体，哪台电脑画出来都一样。底色块加白字，外面一圈白边，深色界面上也分得出来。
 *
 * 纯函数：解码、贴图、编码由 index.js（markShot）做。
 */
import { NAME_MAX } from "./icon-print.js";

/** 一次最多编多少个（和看屏回包的上限一样）。 */
export const MAX_ICONS = 60;
/** 编号的底色（紫）。 */
export const MARK_FILL = [109, 40, 217];
/** 编号的字、外圈（白）。 */
export const MARK_INK = [255, 255, 255];

// 5×7 点阵数字，每行 5 位（左边是高位）。
const DIGITS = {
  0: [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
  1: [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  2: [0b01110, 0b10001, 0b00001, 0b00010, 0b00100, 0b01000, 0b11111],
  3: [0b11111, 0b00010, 0b00100, 0b00010, 0b00001, 0b10001, 0b01110],
  4: [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
  5: [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
  6: [0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110],
  7: [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
  8: [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
  9: [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
};

const validBox = (b) => Array.isArray(b) && b.length === 4 && b.every((v) => Number.isFinite(v)) && b[2] > 0 && b[3] > 0;
const centre = (b) => [b[0] + b[2] / 2, b[1] + b[3] / 2];
/** 两个框（[x, y, w, h]）重叠的面积。 */
const overlap = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));

/**
 * 看屏回包里的 icons（截图像素，和 lines 一样）→ `[{ id: "i1", box }]`（窗口里的点：除以每点几像素）。
 * 框不对的、中心不在窗口里的、和认出的块或格子重叠的（游戏盘上的块也会被当成图标）丢掉，最多 MAX_ICONS 个，顺序照回包。
 * @param win - 窗口边框（点），只用宽高。
 * @param ppp - 每个窗口点几个截图像素。
 * @param avoid - 认出的块、格子的框（窗口里的点）。
 */
export function iconsFrom(raw, win, ppp = 1, avoid = []) {
  if (!Array.isArray(raw) || !(win?.width > 0) || !(win?.height > 0) || !(ppp > 0)) return [];
  const out = [];
  for (const px of raw) {
    if (out.length >= MAX_ICONS) break;
    if (!validBox(px)) continue;
    const b = px.map((v) => Math.round((v / ppp) * 10) / 10);
    const [cx, cy] = centre(b);
    if (cx < 0 || cy < 0 || cx > win.width || cy > win.height) continue;
    if (avoid.some((a) => validBox(a) && overlap(a, b) > 0)) continue;
    out.push({ id: `i${out.length + 1}`, box: b });
  }
  return out;
}

/**
 * 给模型的一行（附了画好编号的截图时才写）。按样子认出名字的（namedIcons 写上的 name）跟在后面：`#i3 像「撤销」`
 * （说「像」：没问过模型，只是样子像记下的那个）。
 */
export function iconLine(icons) {
  if (!icons?.length) return "";
  const range = icons.length === 1 ? "#i1" : `#i1–#i${icons.length}`;
  const named = icons.filter((it) => typeof it.name === "string" && it.name).slice(0, 20).map((it) => `#${it.id} 像「${it.name}」`);
  return `无字图标：${range}（编号标在截图上，紫底白字的数字 N 就是 #iN，click #iN 点它）${named.length ? `；${named.join("，")}` : ""}`;
}

/**
 * 编了号的无字图标按样子对记忆里的名字（lib/icons.js 的 recallIcon；设计稿 2026-12-18 §4.4 第 2 条）。
 * 门槛比认同一个图标严（NAME_MAX）；一个名字只给最像的那一个图标（成对的、出现两次的不都叫它）。
 * 对上的写上 name；两种名字都像、分不清的写上 ambiguous（不给名字）。原地改 icons，回起了名字的个数。
 * @param raw - 截图像素的一片（deps.pixels 回的，带 left、top：这一片在整张截图里的偏移）。
 * @param ppp - 每个窗口点几个截图像素。
 * @param recall - `(print) => { name, d } | { ambiguous } | null`。
 * @param printAt - lib/icons.js 的 printAt（`(raw, box, ppp, padPt) => 指纹`）。看屏回的框贴着笔画，四周多取 3 点。
 */
export function namedIcons(icons, raw, ppp, recall, printAt, max = NAME_MAX) {
  if (!Array.isArray(icons) || !raw || !(ppp > 0) || typeof recall !== "function" || typeof printAt !== "function") return 0;
  const best = new Map(); // 名字 → { it, d }
  for (const it of icons) {
    const print = printAt(raw, it.box, ppp, 3);
    if (!print) continue;
    it.print = print;
    const hit = recall(print);
    if (hit?.ambiguous) { it.ambiguous = hit.ambiguous; continue; }
    if (!hit?.name || !(hit.d <= max)) continue;
    const had = best.get(hit.name);
    if (!had || hit.d < had.d) best.set(hit.name, { it, d: hit.d });
  }
  for (const [name, { it }] of best) it.name = name;
  return best.size;
}

/**
 * 重看一次以后认同一个图标，按中心附近找、放宽一点：同一排紧挨着的按钮有时只框到里面的图形（框小了，中心一样），
 * 识字那边也会有少量时有时无的框。中心挪了不到 0.6 个图标（至少 8 点）、大小差不到 3 倍的里面最近的那个；没有回 null。
 */
export function sameIcon(old, icons) {
  if (!old || !Array.isArray(icons)) return null;
  const [ox, oy] = centre(old.box);
  const near = Math.max(8, Math.max(old.box[2], old.box[3]) * 0.6);
  let best = null;
  let bestD = Infinity;
  for (const it of icons) {
    const [x, y] = centre(it.box);
    const d = Math.hypot(x - ox, y - oy);
    if (d > near) continue;
    const rw = it.box[2] / old.box[2];
    const rh = it.box[3] / old.box[3];
    if (rw < 1 / 3 || rw > 3 || rh < 1 / 3 || rh > 3) continue;
    if (d < bestD) [best, bestD] = [it, d];
  }
  return best;
}

/** 一个点阵格放大几倍：截图长边每 1000 像素一倍，最少 2 倍（数字 14 像素高）。 */
export function markScale(width, height) {
  return Math.max(2, Math.round(Math.max(width, height) / 1000));
}

/** 编号块多大（像素，含一圈白边）。 */
export function labelSize(n, scale) {
  const digits = String(n).length;
  return { width: 2 + 2 * scale + digits * 5 * scale + (digits - 1) * scale, height: 2 + 2 * scale + 7 * scale };
}

/**
 * 画一个编号块：RGBA 像素 `{ data, width, height }`。一圈白边，里面底色，数字白色。
 */
export function labelPixels(n, scale) {
  const { width, height } = labelSize(n, scale);
  const data = new Uint8Array(width * height * 4);
  const put = (x, y, [r, g, b]) => {
    const i = (y * width + x) * 4;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) put(x, y, x === 0 || y === 0 || x === width - 1 || y === height - 1 ? MARK_INK : MARK_FILL);
  }
  let left = 1 + scale;
  for (const ch of String(n)) {
    const rows = DIGITS[ch];
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 5; c += 1) {
        if (!(rows[r] & (1 << (4 - c)))) continue;
        for (let dy = 0; dy < scale; dy += 1) for (let dx = 0; dx < scale; dx += 1) put(left + c * scale + dx, 1 + scale + r * scale + dy, MARK_INK);
      }
    }
    left += 6 * scale;
  }
  return { data, width, height };
}


/**
 * 每个编号放在哪（截图像素）。
 * @param icons - `[{ n, box }]`，box 已经换成截图像素。
 * @returns `[{ n, x, y, width, height, scale }]`，都在图里面。
 */
export function placeLabels(icons, width, height) {
  const scale = markScale(width, height);
  const placed = [];
  const boxes = icons.map((it) => it.box);
  for (const it of icons) {
    const size = labelSize(it.n, scale);
    const [x, y, w, h] = it.box;
    const lw = size.width;
    const lh = size.height;
    // 挨着图标：上面（靠右对齐）、下面、右边、左边，再试四个角外面。
    const right = Math.round(x + w - lw);
    const cands = [
      [right, Math.round(y - lh - 1)],
      [right, Math.round(y + h + 1)],
      [Math.round(x + w + 1), Math.round(y + h / 2 - lh / 2)],
      [Math.round(x - lw - 1), Math.round(y + h / 2 - lh / 2)],
      [Math.round(x + w + 1), Math.round(y - lh - 1)],
      [Math.round(x + w + 1), Math.round(y + h + 1)],
      [Math.round(x - lw - 1), Math.round(y - lh - 1)],
      [Math.round(x - lw - 1), Math.round(y + h + 1)],
    ].map(([cx, cy]) => [Math.min(Math.max(0, cx), Math.max(0, width - lw)), Math.min(Math.max(0, cy), Math.max(0, height - lh))]);
    let best = null;
    let bestCost = Infinity;
    for (const [cx, cy] of cands) {
      const r = [cx, cy, lw, lh];
      // 压着自己的图标最不行，其次是别的图标，再次是别的编号。
      const own = overlap(r, it.box);
      const others = boxes.reduce((s, b) => (b === it.box ? s : s + overlap(r, b)), 0);
      const labels = placed.reduce((s, p) => s + overlap(r, [p.x, p.y, p.width, p.height]), 0);
      const cost = own * 1000 + others * 10 + labels;
      if (cost < bestCost) [best, bestCost] = [r, cost];
      if (cost === 0) break;
    }
    placed.push({ n: it.n, x: best[0], y: best[1], width: lw, height: lh, scale });
  }
  return placed;
}

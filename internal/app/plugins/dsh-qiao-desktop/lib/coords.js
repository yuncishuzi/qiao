/**
 * 窗口里的位置怎么写（12-18）：模型读、写的位置都按这个窗口最近一张整窗截图的像素算——模型看到的那张（dsh 存的附件，
 * 不是原始截屏：Retina 是 2 倍，dsh 还会按模型那边的上限再缩），宿主换成窗口里的点再动手。click / doubleclick / find @x,y、
 * observe where: true、zoom、canvas + draw、截图说明、窗口大小和「不在窗口里」的话都用它，没有一处还用点。
 *
 * 对照实验（deepseek-v4.1-flash，看一眼截图就点）：第一轮自拟写法，截图像素 85.6% 点中、
 * 窗口里的点 76.5%、0–1000 比例 72.7%；第二轮用插件原话（52 个目标）两种打平（72.4% / 71.8%），稳定的差别只在 Retina 2x：
 * 两轮合起来 98.7% 对 88.5%。按点写时模型要自己除以 2，会除错、除两次（12-17 邮件工具栏 3165 像素宽，模型把已经像点的数
 * 又乘 0.54，偏了 500 多点）；1x 上两种写法数字一样，命中也一样。放大以后再点两种都是九成（模型照说明自己换算也算得对）。
 * 3440 宽的 1x 窗口第一眼两种都只中一成多：图在模型那边被缩得太小，要靠放大，换坐标写法帮不上。
 *
 * QIAO_DESKTOP_PIXEL_COORDS=0 退回窗口里的点（每一处都回到原来的写法）。
 *
 * 纯函数：读图片大小、换算、给模型的几句话。截图、记下哪张、窗口变没变在 run.js。
 */

/** 开着（默认）：位置按截图像素；QIAO_DESKTOP_PIXEL_COORDS=0 关掉，按窗口里的点。 */
export function pixelCoordsOn(env = process.env) {
  return env?.QIAO_DESKTOP_PIXEL_COORDS !== "0";
}

/**
 * 图片文件头里的宽高（PNG、JPEG、WebP、GIF）：模型看到的是 dsh 存的那张，大小按文件算，不信附件上写的。
 * @returns `{ width, height }`，认不出回 null。
 */
export function imageSize(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : null;
  if (!b || b.length < 24) return null;
  const be16 = (i) => (b[i] << 8) | b[i + 1];
  const le16 = (i) => b[i] | (b[i + 1] << 8);
  const be32 = (i) => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
  const le24 = (i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  const tag = (i, s) => [...s].every((ch, k) => b[i + k] === ch.charCodeAt(0));
  const ok = (width, height) => (width > 0 && height > 0 ? { width, height } : null);
  if (b[0] === 0x89 && tag(1, "PNG") && tag(12, "IHDR")) return ok(be32(16), be32(20));
  if (tag(0, "GIF8")) return ok(le16(6), le16(8));
  if (tag(0, "RIFF") && tag(8, "WEBP")) {
    if (tag(12, "VP8 ") && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return ok(le16(26) & 0x3fff, le16(28) & 0x3fff);
    if (tag(12, "VP8L") && b.length >= 25 && b[20] === 0x2f) {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return ok((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (tag(12, "VP8X") && b.length >= 30) return ok(le24(24) + 1, le24(27) + 1);
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    // 一段段往后找 SOF（C0–CF，C4 DHT、C8、CC DAC 不是）：长度、精度、高、宽。
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i += 1; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i += 1; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return ok(be16(i + 7), be16(i + 5));
      i += 2 + be16(i + 2);
    }
  }
  return null;
}

/**
 * 一张截图怎么换算：图 `w×h` 像素，截的时候窗口 `bw×bh` 点。
 * @param bounds - 截图时窗口的位置大小（点）`{ width, height }`。
 */
export function frameOf(width, height, bounds) {
  if (!(width > 0) || !(height > 0) || !(bounds?.width > 0) || !(bounds?.height > 0)) return null;
  return { w: Math.round(width), h: Math.round(height), bw: bounds.width, bh: bounds.height };
}

/** 开关关着：位置就是窗口里的点。 */
export function pointsFrame(bounds) {
  return { w: bounds.width, h: bounds.height, bw: bounds.width, bh: bounds.height, points: true };
}

/** 窗口大小和截图时一样（差 1 点以内）：截图上量的位置还对得上。只挪了位置不算变：位置按窗口左上角算。 */
export function sameSize(frame, bounds) {
  return Boolean(frame && bounds) && Math.abs(frame.bw - bounds.width) <= 1 && Math.abs(frame.bh - bounds.height) <= 1;
}

/** 截图上的位置 → 窗口里的点。 */
export function toWindow(frame, [x, y]) {
  return [(x * frame.bw) / frame.w, (y * frame.bh) / frame.h];
}

/** 窗口里的点 → 截图上的位置（取整）。 */
export function toShot(frame, [x, y]) {
  return [Math.round((x * frame.w) / frame.bw), Math.round((y * frame.h) / frame.bh)];
}

/** 窗口里的一块 `[x, y, w, h]`（点）→ 截图上的一块（像素，取整，按两个角算，宽高不会多出一点）。 */
export function boxToShot(frame, [x, y, w, h]) {
  const [x0, y0] = toShot(frame, [x, y]);
  const [x1, y1] = toShot(frame, [x + w, y + h]);
  return [x0, y0, x1 - x0, y1 - y0];
}

/**
 * 放大图上的位置 → 窗口里的点：模型不用自己除倍数、加起点（12-17 放大图的说明要模型「除以 k 再加上 x,y」）。
 * @param zoom - `{ region: {x, y, w, h}（窗口里的点）, outW, outH }`：放大图是窗口里这一块，放到 outW×outH 像素。
 */
export function fromZoom(zoom, [x, y]) {
  return [zoom.region.x + (x * zoom.region.w) / zoom.outW, zoom.region.y + (y * zoom.region.h) / zoom.outH];
}

/**
 * board 参数（x y 宽 高 …）从截图上的像素换成窗口里的点，后面的行列和其余参数原样留着。没写范围（空的、auto）原样回；
 * 范围出了截图回 null。按两个角换、各自取整，换完不超出窗口。
 */
export function boardToWindow(frame, board, bounds) {
  const text = String(board ?? "").trim();
  const parts = text.split(/\s+/);
  const n = parts.slice(0, 4).map(Number);
  if (n.length < 4 || !n.every(Number.isFinite)) return text;
  const [x, y, w, h] = n;
  // 截图上量的边可以差一两个像素。
  if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > frame.w + 2 || y + h > frame.h + 2) return null;
  const [x0, y0] = toWindow(frame, [x, y]).map(Math.round);
  const [x1, y1] = toWindow(frame, [x + w, y + h]);
  const right = Math.min(Math.floor(bounds.width), Math.round(x1)), bottom = Math.min(Math.floor(bounds.height), Math.round(y1));
  return [x0, y0, right - x0, bottom - y0, ...parts.slice(4)].join(" ");
}

/** 反过来：窗口里的点的 board → 截图上的像素（存过的范围给模型看时用）。 */
export function boardToShot(frame, board) {
  const parts = String(board ?? "").trim().split(/\s+/);
  const n = parts.slice(0, 4).map(Number);
  if (n.length < 4 || !n.every(Number.isFinite)) return parts.join(" ");
  return [...boxToShot(frame, n), ...parts.slice(4)].join(" ");
}

/** 截图说明：整张图就是整个窗口，位置都照这张图的像素写。 */
export function shotNote(frame) {
  return `（附上窗口截图：整张图就是整个窗口，${frame.w}×${frame.h} 像素，左上角 0,0；click @x,y、where、zoom、draw 的位置都照这张图上的像素写）`;
}

/** 「窗口：」那一行的大小：截图多大（模型看过这个窗口、大小没变时）。 */
export function shotSize(frame) {
  return `（截图 ${frame.w}×${frame.h} 像素）`;
}

/** 位置出了截图。 */
export function offShot([x, y], frame) {
  return `@${x},${y} 不在截图里（截图 ${frame.w}×${frame.h} 像素，左上角 0,0）`;
}

/** 放大图怎么用：放大图上量的位置加「放大图」，宿主换回去。 */
export function zoomShotNote([x, y, w, h], outW, outH) {
  const bigger = outW >= w;
  return `（附上${bigger ? "放大" : "缩小"}图：截图上 @${x},${y} 起 ${w}×${h} 这一块，${bigger ? "放大" : "缩小"}成 ${outW}×${outH}。在这张图上量的位置写 click @x,y 放大图，宿主换回窗口里；不写「放大图」的照整张截图算）`;
}

/** 截图之后窗口大小变了：布局跟着变，按比例换算会点到别的东西上，不点。 */
export const RESIZED = "窗口大小和截图时不一样了，截图上量的位置对不上：先 observe shot: true 看一眼，照新截图写位置";
/** 截不到图：截图上的位置没法换算。 */
export const NO_SHOT = "截不到这个窗口的图，截图上的位置换算不了：用控件的名字或编号";
/** 上一张是放大图，写的位置又不在放大的那块里：多半是放大图上量的忘了写「放大图」。 */
export function zoomGuess([x, y], [rx, ry, rw, rh]) {
  return `上一张是放大图（截图上 @${rx},${ry} 起 ${rw}×${rh} 那一块），@${x},${y} 不在那块里，没点：在放大图上量的写 click @${x},${y} 放大图；真是整张截图上的位置就照原样再写一次`;
}

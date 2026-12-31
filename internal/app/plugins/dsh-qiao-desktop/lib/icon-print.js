/**
 * 图标指纹（设计稿 2026-12-18 §4.4 第 2 条）：截图上图标那一小块像素 → 一串短字，同一个图标换了位置、换了倍屏（1 / 1.25 / 1.5 / 2）、
 * 深浅色主题（反相）、悬停时多了一块底色，算出来还很近；不同的图标离得远。记忆（lib/icons.js）按它认名字，不再按位置。
 *
 * 怎么算：
 * 1. 底色：一圈最外面的像素里最多的那种颜色。按钮里还垫着一整块别的颜色（悬停高亮、选中的底板：占得多、铺满大半块、
 *    上面还有第三种颜色的笔画）也算底色。
 * 2. 每个像素的「墨」= 和最近的底色差多少（各通道差的最大值）。只看差多少、不看深浅：浅底黑图标和深底白图标一样。
 * 3. 墨连成块。铺满整块、里面还套着别的笔画的那一圈（按钮的边框）不算；整个贴在最外一圈（多取的边 + 不到一成）里的
 *    （断开的边框、圆角外面的角、隔壁按钮）不算。
 * 4. 剩下的墨框出图标本身，按长边放进正方形、居中，缩成 16×16，每格 0～15（按这个图标自己最浓的墨归一：淡的、禁用的也一样）。
 *    再记长宽比、墨的颜色（灰的不记）。和图标在哪、框留了多少边、多大都没关系。墨占了六成以上的实心一团、长边不到 10 像素的不算图标（回 null）。
 * 5. 比两个指纹：墨和轮廓（每格和邻格差多少）各做一次 3×3 模糊（1 倍屏的细线和 2 倍屏的会差一格），按格子算
 *    「交集 ÷ 并集」，距离 = 1 − 它，取墨和 0.8 × 轮廓里大的那个；长宽比、颜色差得多，都是实心的而占的比例差得多，再加一点；
 *    「一笔之差」（一边的浓墨在另一边放宽一格还找不到，放大 / 缩小、锁 / 解锁、静音这种）每格加 0.3。
 *
 * 门槛（SAME_MAX、NAME_MAX、AMBIG_GAP、BLOB）是在自己画的 57 个图标渲染的样例页上量的：1 / 1.25 / 1.5 / 2 倍屏、浅色 / 深色 /
 * 彩色主题、16 / 20 / 24 点、随机悬停底板和边框、打乱位置。只换一样（倍屏、主题、大小）SAME_MAX 内召回 99.3% 以上，
 * 不同图标两两落进 SAME_MAX 0.03%（实心小形状为主）。只差一小笔的成对图标（放大 / 缩小、锁 / 解锁）2 倍屏上分得开，
 * 1～1.5 倍屏 16～20 点的小图标上 56 对里还有 6 对在 NAME_MAX 里。日常基准的编辑器工具栏按 2 倍浅色记、
 * 拿 1 / 1.25 / 1.5 倍、深色、换了布局去认，63 个在 SAME_MAX 里全对，59 个到 NAME_MAX。
 *
 * 纯函数，不依赖别的模块。输入是截图像素 `{ data, width, height, channels }`（channels 3 或 4）。
 */

/** 指纹格子边长。 */
export const GRID = 16;
/** 距离不到这么多算同一个图标（样例页：同图标跨倍屏、主题、悬停 p99 0.36；不同的线条图标 p0.1 0.36）。 */
export const SAME_MAX = 0.35;
/**
 * 给没问过模型的图标直接起名（#i 编号、任务套件按样子认）用更严的门槛：只差一小笔的成对图标（锁 / 解锁、放大 / 缩小）
 * 在 1 倍屏的小图标上偶尔还落在 SAME_MAX 里，起错名字比不起名字糟。
 */
export const NAME_MAX = 0.2;
/** 两个不同名字都在 SAME_MAX 以内、而且最近的和次近的差不到这么多时算分不清。 */
export const AMBIG_GAP = 0.08;
/** 墨占框六成以上的一团不当图标（实心的圆、方块、六边形在 16×16 里只差几个角，分不开）。 */
const BLOB = 0.6;
/** 图标本身（墨的框）长边至少几像素。 */
const GLYPH_MIN = 10;
/** 指纹字串的版本前缀（算法改了换前缀，旧的就比不上，不会认错）。 */
export const PRINT_TAG = "p1";

const CELLS = GRID * GRID;
/** 一格墨多浓算笔画（相对这个图标最浓的墨）。 */
const INK_EDGE = 0.25;
/** 墨的绝对下限（0～1）：差这么少的是噪声、压缩痕迹。 */
const INK_MIN = 0.1;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * 算一个图标的指纹。
 * @param raw - 截图像素 `{ data, width, height, channels }`。
 * @param box - 图标在 raw 里的 `[x, y, w, h]`（像素，可以带小数）。最好比图标本身多留一两点的边（调用的地方按每点几像素给 pad）。
 * @param opts.pad - 四周再多取几像素（默认 0）。
 * @returns 指纹字串，或 null（太小、一片空白、出了图）。
 */
export function iconPrint(raw, box, { pad = 0 } = {}) {
  if (!raw?.data || !(raw.width > 0) || !(raw.height > 0) || !Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || !Number.isFinite(pad)) return null;
  const ch = raw.channels || 3;
  const x0 = clamp(Math.floor(box[0] - pad), 0, raw.width), y0 = clamp(Math.floor(box[1] - pad), 0, raw.height);
  const x1 = clamp(Math.ceil(box[0] + box[2] + pad), 0, raw.width), y1 = clamp(Math.ceil(box[1] + box[3] + pad), 0, raw.height);
  const w = x1 - x0, h = y1 - y0;
  if (w < 6 || h < 6 || w * h > 400 * 400) return null;
  const n = w * h;
  const R = new Uint8Array(n), G = new Uint8Array(n), B = new Uint8Array(n);
  for (let y = 0; y < h; y += 1) {
    let i = ((y0 + y) * raw.width + x0) * ch;
    for (let x = 0; x < w; x += 1, i += ch) { const k = y * w + x; R[k] = raw.data[i]; G[k] = raw.data[i + 1]; B[k] = raw.data[i + 2]; }
  }
  const bucket = (k) => ((R[k] >> 4) << 8) | ((G[k] >> 4) << 4) | (B[k] >> 4);
  // 1. 底色：最外一圈最多的颜色（按每通道高 4 位分桶，取桶里的平均）。
  const ringCount = new Map();
  const ringSum = new Map();
  const addRing = (k) => {
    const b = bucket(k);
    ringCount.set(b, (ringCount.get(b) ?? 0) + 1);
    const s = ringSum.get(b) ?? [0, 0, 0];
    s[0] += R[k]; s[1] += G[k]; s[2] += B[k];
    ringSum.set(b, s);
  };
  for (let x = 0; x < w; x += 1) { addRing(x); addRing((h - 1) * w + x); }
  for (let y = 1; y < h - 1; y += 1) { addRing(y * w); addRing(y * w + w - 1); }
  let ringBest = -1, ringMax = 0;
  for (const [b, c] of ringCount) if (c > ringMax) [ringBest, ringMax] = [b, c];
  const bgs = [ringSum.get(ringBest).map((v) => v / ringMax)];
  const dist = (k, c) => Math.max(Math.abs(R[k] - c[0]), Math.abs(G[k] - c[1]), Math.abs(B[k] - c[2])) / 255;
  // 底板：离第一种底色远的像素里最多的那种颜色，占整块三成以上、铺开大半块、上面还有第三种颜色的笔画。
  {
    const cnt = new Map();
    for (let k = 0; k < n; k += 1) if (dist(k, bgs[0]) > INK_MIN) { const b = bucket(k); cnt.set(b, (cnt.get(b) ?? 0) + 1); }
    let pb = -1, pc = 0;
    for (const [b, c] of cnt) if (c > pc) [pb, pc] = [b, c];
    if (pc >= 0.3 * n) {
      let sx0 = w, sy0 = h, sx1 = -1, sy1 = -1;
      const sum = [0, 0, 0];
      for (let k = 0; k < n; k += 1) {
        if (bucket(k) !== pb || dist(k, bgs[0]) <= INK_MIN) continue;
        const x = k % w, y = (k / w) | 0;
        if (x < sx0) sx0 = x; if (x > sx1) sx1 = x; if (y < sy0) sy0 = y; if (y > sy1) sy1 = y;
        sum[0] += R[k]; sum[1] += G[k]; sum[2] += B[k];
      }
      const plate = sum.map((v) => v / pc);
      if (sx1 - sx0 + 1 >= 0.7 * w && sy1 - sy0 + 1 >= 0.7 * h) {
        // 第三种颜色：离两种底色之间那条线（两种底色混出来的抗锯齿边）也远的像素。实心图标套在留了边的框里时，
        // 图标自己占得多像底板，可它的边只是图标色和底色混出来的，没有第三种颜色，不算底板。
        const a = bgs[0];
        const seg = [plate[0] - a[0], plate[1] - a[1], plate[2] - a[2]];
        const segLen2 = seg[0] * seg[0] + seg[1] * seg[1] + seg[2] * seg[2] || 1;
        let third = 0;
        for (let k = 0; k < n; k += 1) {
          const t = clamp(((R[k] - a[0]) * seg[0] + (G[k] - a[1]) * seg[1] + (B[k] - a[2]) * seg[2]) / segLen2, 0, 1);
          const off = Math.max(Math.abs(R[k] - a[0] - t * seg[0]), Math.abs(G[k] - a[1] - t * seg[1]), Math.abs(B[k] - a[2] - t * seg[2])) / 255;
          if (off > 0.2) third += 1;
        }
        if (third >= Math.max(4, 0.004 * n)) bgs.push(plate);
      }
    }
  }
  // 2. 墨。
  const ink = new Float32Array(n);
  let top = 0;
  for (let k = 0; k < n; k += 1) {
    let d = 1;
    for (const c of bgs) d = Math.min(d, dist(k, c));
    ink[k] = d < INK_MIN ? 0 : d;
    if (ink[k] > top) top = ink[k];
  }
  if (top < 0.15) return null;
  // 归一用浓的那一截的平均（不用最大值：一两个噪点不改变整体）。
  let hiSum = 0, hiN = 0;
  for (let k = 0; k < n; k += 1) if (ink[k] >= top * 0.6) { hiSum += ink[k]; hiN += 1; }
  const ref = hiSum / hiN;
  const edge = Math.max(INK_MIN, ref * INK_EDGE);
  // 3. 连通的笔画（8 连通），铺满整块、里面还有别的笔画的那一个（按钮边框）去掉。
  const comp = new Int32Array(n).fill(-1);
  const comps = [];
  const stack = [];
  for (let s = 0; s < n; s += 1) {
    if (comp[s] !== -1 || ink[s] < edge) continue;
    const c = { id: comps.length, x0: w, y0: h, x1: -1, y1: -1, px: 0, depth: 0, touch: false };
    comps.push(c);
    comp[s] = c.id;
    stack.push(s);
    while (stack.length) {
      const k = stack.pop();
      const x = k % w, y = (k / w) | 0;
      c.px += 1;
      const dep = Math.min(x, y, w - 1 - x, h - 1 - y);
      if (dep > c.depth) c.depth = dep;
      if (dep === 0) c.touch = true;
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      for (let dy = -1; dy <= 1; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const kk = yy * w + xx;
          if (comp[kk] === -1 && ink[kk] >= edge) { comp[kk] = c.id; stack.push(kk); }
        }
      }
    }
  }
  if (!comps.length) return null;
  const drop = new Set();
  // 贴着边的（按钮框断开的几段、圆角外面的角、半截别的按钮）：整个都在最外一圈 band（多取的边 + 一成不到）里。
  // 全是这样的（框贴着图标、没留边）就都留着。
  const band = Math.round(pad) + Math.floor(Math.min(w, h) * 0.07) + 1;
  // 多取了边（pad）时，碰到最外一圈的是旁边的东西（隔壁按钮的底板、边框、图标）。
  const edgy = comps.filter((c) => c.depth < band || (pad > 0 && c.touch));
  if (edgy.length < comps.length) for (const c of edgy) drop.add(c.id);
  for (const c of comps) {
    const big = c.x1 - c.x0 + 1 >= 0.85 * w && c.y1 - c.y0 + 1 >= 0.85 * h;
    const hollow = c.px < 0.45 * (c.x1 - c.x0 + 1) * (c.y1 - c.y0 + 1);
    if (!big || !hollow) continue;
    const inner = comps.some((o) => o !== c && o.px >= 3 && o.x0 > c.x0 && o.x1 < c.x1 && o.y0 > c.y0 && o.y1 < c.y1);
    if (inner) drop.add(c.id);
  }
  // 4. 图标本身的框。
  let gx0 = w, gy0 = h, gx1 = -1, gy1 = -1;
  for (const c of comps) {
    if (drop.has(c.id) || c.px < 2) continue;
    gx0 = Math.min(gx0, c.x0); gy0 = Math.min(gy0, c.y0); gx1 = Math.max(gx1, c.x1); gy1 = Math.max(gy1, c.y1);
  }
  if (gx1 < 0) return null;
  const val = (x, y) => {
    if (x < gx0 || y < gy0 || x > gx1 || y > gy1) return 0;
    const k = y * w + x;
    return comp[k] !== -1 && drop.has(comp[k]) ? 0 : Math.min(1, ink[k] / ref);
  };
  // 双线性取样（像素中心在 +0.5）：图标比 16 像素小、大都能取。
  const sample = (fx, fy) => {
    const px = fx - 0.5, py = fy - 0.5;
    const ix = Math.floor(px), iy = Math.floor(py);
    const ax = px - ix, ay = py - iy;
    return val(ix, iy) * (1 - ax) * (1 - ay) + val(ix + 1, iy) * ax * (1 - ay) + val(ix, iy + 1) * (1 - ax) * ay + val(ix + 1, iy + 1) * ax * ay;
  };
  const gw = gx1 - gx0 + 1, gh = gy1 - gy0 + 1;
  // 图标本身不到 GLYPH_MIN 像素（1 倍屏上 8 像素的方框和圆圈）：像素太少，方的圆的分不开，不算。
  if (Math.max(gw, gh) < GLYPH_MIN) return null;
  const side = Math.max(gw, gh);
  const ox = gx0 + (gw - side) / 2, oy = gy0 + (gh - side) / 2;
  const cell = side / GRID;
  const SUB = 4;
  const grid = new Uint8Array(CELLS);
  for (let gy = 0; gy < GRID; gy += 1) {
    for (let gx = 0; gx < GRID; gx += 1) {
      let s = 0;
      for (let sy = 0; sy < SUB; sy += 1) for (let sx = 0; sx < SUB; sx += 1) s += sample(ox + (gx + (sx + 0.5) / SUB) * cell, oy + (gy + (sy + 0.5) / SUB) * cell);
      grid[gy * GRID + gx] = Math.round(clamp(s / (SUB * SUB), 0, 1) * 15);
    }
  }
  const aspect = clamp(Math.round(Math.log2(gw / gh) * 4), -8, 7);
  // 墨的颜色：浓的那些像素的平均色。灰的（黑、白、灰，换主题会反过来）记 0，不比；有颜色的记色相（15° 一档）和深浅（三档）：
  // 调色板的色块、红的删除和绿的完成形状一样也分得开。
  const sum = [0, 0, 0];
  let cn = 0;
  for (let y = gy0; y <= gy1; y += 1) {
    for (let x = gx0; x <= gx1; x += 1) {
      const k = y * w + x;
      if (val(x, y) < 0.6) continue;
      sum[0] += R[k]; sum[1] += G[k]; sum[2] += B[k]; cn += 1;
    }
  }
  const color = cn ? inkColor(sum.map((v) => v / cn)) : 0;
  // 实心的一团（色块、圆点、方块、圆角方块、六边形：墨占了框的七成以上）：16×16 里只差几个角，分不开，不当图标记
  // （色块按颜色叫，lib/icons.js swatchColor）。
  let mass = 0;
  for (let i = 0; i < CELLS; i += 1) mass += grid[i];
  if (mass / (CELLS * 15) >= BLOB) return null;
  return encode(aspect, color, grid);
}

/** 平均色 → 一个字节：0 是灰（不比颜色），否则 1 + 色相档（0～23）× 3 + 深浅档（0～2）。 */
function inkColor([r, g, b]) {
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max - min < 48) return 0;
  const d = max - min;
  let hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  if (hue < 0) hue += 6;
  const step = Math.round(hue * 4) % 24;
  const light = (max + min) / 2;
  const tier = light < 85 ? 0 : light < 170 ? 1 : 2;
  return 1 + step * 3 + tier;
}

const HEAD = 2;

function encode(aspect, color, grid) {
  const bytes = new Uint8Array(HEAD + CELLS / 2);
  bytes[0] = aspect + 8;
  bytes[1] = color;
  for (let i = 0; i < CELLS; i += 2) bytes[HEAD + i / 2] = (grid[i] << 4) | grid[i + 1];
  return `${PRINT_TAG}${Buffer.from(bytes).toString("base64url")}`;
}

/** 指纹字串 → `{ aspect, soft }`（soft：模糊过的 16×16，比的时候用）；不是这一版的回 null。同一个字串只解一次。 */
const decoded = new Map();
export function decodePrint(print) {
  if (typeof print !== "string" || !print.startsWith(PRINT_TAG)) return null;
  const hit = decoded.get(print);
  if (hit) return hit;
  let bytes;
  try { bytes = Buffer.from(print.slice(PRINT_TAG.length), "base64url"); } catch { return null; }
  if (bytes.length !== HEAD + CELLS / 2) return null;
  const grid = new Float32Array(CELLS);
  for (let i = 0; i < CELLS; i += 2) { grid[i] = (bytes[HEAD + i / 2] >> 4) / 15; grid[i + 1] = (bytes[HEAD + i / 2] & 15) / 15; }
  // 轮廓：每格和上下左右差得最多的那个（实心的圆、方块、六边形填满了框，只看墨分不开，看轮廓分得开）。
  const at = (x, y) => (x >= 0 && y >= 0 && x < GRID && y < GRID ? grid[y * GRID + x] : 0);
  const edge = new Float32Array(CELLS);
  for (let y = 0; y < GRID; y += 1) {
    for (let x = 0; x < GRID; x += 1) {
      const v = at(x, y);
      edge[y * GRID + x] = Math.max(Math.abs(v - at(x + 1, y)), Math.abs(v - at(x - 1, y)), Math.abs(v - at(x, y + 1)), Math.abs(v - at(x, y - 1)));
    }
  }
  // 墨占图标框的几成（按长边的正方形算）：实心的方块 ≈ 1、圆 ≈ 0.79、菱形 ≈ 0.5；线条图标一两成。
  let fill = 0;
  for (let i = 0; i < CELLS; i += 1) fill += grid[i];
  // 墨放宽一格（3×3 里最浓的）：比「一笔之差」用。
  const wide = new Float32Array(CELLS);
  for (let y = 0; y < GRID; y += 1) {
    for (let x = 0; x < GRID; x += 1) {
      let m = 0;
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) m = Math.max(m, at(x + dx, y + dy));
      wide[y * GRID + x] = m;
    }
  }
  const out = { aspect: bytes[0] - 8, color: bytes[1], fill: fill / CELLS, grid, wide, soft: blur3(grid), edge: blur3(edge) };
  decoded.set(print, out);
  if (decoded.size > 5000) decoded.delete(decoded.keys().next().value);
  return out;
}

/** 3×3 模糊，中间权重 4、上下左右 2、斜角 1（1 倍屏的细线和 2 倍屏的会差一格）。 */
function blur3(g) {
  const out = new Float32Array(CELLS);
  for (let y = 0; y < GRID; y += 1) {
    for (let x = 0; x < GRID; x += 1) {
      let s = 0, wsum = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const xx = x + dx, yy = y + dy;
          const wt = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
          wsum += wt;
          if (xx >= 0 && yy >= 0 && xx < GRID && yy < GRID) s += g[yy * GRID + xx] * wt;
        }
      }
      out[y * GRID + x] = s / wsum;
    }
  }
  return out;
}

/** 「交集 ÷ 并集」的距离：1 − Σmin ÷ Σmax。 */
function ruzicka(A, B) {
  let lo = 0, hi = 0;
  for (let i = 0; i < CELLS; i += 1) {
    const x = A[i], y = B[i];
    if (x < y) { lo += x; hi += y; } else { lo += y; hi += x; }
  }
  return hi > 0 ? 1 - lo / hi : 1;
}

/**
 * 两个指纹的距离（0 一样 ～ 1 完全不同）；有一个不认得回 1。
 */
export function printDistance(a, b) {
  const A = decodePrint(a), B = decodePrint(b);
  if (!A || !B) return 1;
  const ds = ruzicka(A.soft, B.soft), de = ruzicka(A.edge, B.edge);
  // 都是实心的（墨占四成以上）：占的比例差得多就是不同的形状（方块和圆只差四个角，轮廓、墨都很像）。
  const solid = Math.min(A.fill, B.fill) >= 0.4 ? Math.max(0, Math.abs(A.fill - B.fill) - 0.05) * 2 : 0;
  // 墨和轮廓取差得多的那个（轮廓打八折：细线图标的轮廓跟着线宽变，比墨抖得多）。
  const d = solid + Math.max(ds, 0.8 * de) + strokeGap(A, B);
  // 长宽比差一档（约 19%）以内不算；再多每档加 0.06。
  const da = Math.abs(A.aspect - B.aspect);
  return Math.min(1, d + Math.max(0, da - 1) * 0.06 + colorGap(A.color, B.color));
}

/** 墨多浓算一笔（strokeGap）。 */
const STROKE = 0.4;
/** 「一笔之差」每格加多少（放大 / 缩小、锁 / 解锁这种只差一小笔的，整体很像）。 */
const STROKE_STEP = 0.3;

/**
 * 一笔之差：一边的浓墨格，另一边放宽一格还是空的，有几格（两边取大）。同一个图标换倍屏、主题、粗细，放宽一格都盖得住
 * （样例页同图标两两比几乎都是 0）；多了、少了一笔（放大镜里的竖杠、锁扣开着）就盖不住。每格加 STROKE_STEP。
 */
function strokeGap(A, B) {
  let u1 = 0, u2 = 0;
  for (let i = 0; i < CELLS; i += 1) {
    if (A.grid[i] >= STROKE && B.wide[i] < STROKE) u1 += 1;
    if (B.grid[i] >= STROKE && A.wide[i] < STROKE) u2 += 1;
  }
  return Math.min(0.6, Math.max(u1, u2) * STROKE_STEP);
}

/**
 * 颜色差多少加多少：都是灰的不加；一个有颜色一个没有只加一点（选中的工具常常变成主题色，还得认得）；
 * 都有颜色、色相差两档（30°）以上算不同；深浅差两档加一些。
 */
function colorGap(a, b) {
  if (!a && !b) return 0;
  if (!a || !b) return 0.05;
  const ha = Math.floor((a - 1) / 3), hb = Math.floor((b - 1) / 3);
  const dh = Math.min(Math.abs(ha - hb), 24 - Math.abs(ha - hb));
  if (dh >= 2) return 0.5;
  return Math.abs(((a - 1) % 3) - ((b - 1) % 3)) >= 2 ? 0.2 : 0;
}

/** 两个指纹算不算同一个图标。 */
export const samePrint = (a, b, max = SAME_MAX) => printDistance(a, b) <= max;

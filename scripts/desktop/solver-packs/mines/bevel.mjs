// 立体格子（老式按钮样子）：未开和已开的底色一样，只有未开的格子左上是亮边、右下是暗边。
// 格线自己从画面上量（等距的一排亮边起点和细暗线），给的范围不一定正好贴着盘边。

const lum = (p) => (p[0] * 3 + p[1] * 6 + p[2]) / 10;

/** 一个方向的格线：{ off, pitch }。profile[i] 是这一列（行）像格线的点占几成；对不齐、不明显回 null。 */
function lines(profile, length, count) {
  const guess = length / count;
  // 格子太小、字又缩得发虚时，颜色混成灰的会认错（2、7 像 8）：不认。
  if (guess < 23.5 || count < 4) return null;
  // 格宽不是整数，格线会落在相邻两列：旁边一列算一半。
  const soft = profile.map((v, i) => v + 0.5 * Math.max(profile[i - 1] ?? 0, profile[i + 1] ?? 0));
  const slack = Math.min(10, guess * 0.3);
  let best = null;
  for (let pitch = (length - slack) / count; pitch <= (length + slack) / count; pitch += 0.25 / count)
    for (let off = -slack; off <= slack; off += 0.5) {
      let sum = 0, n = 0, hits = 0;
      for (let k = 0; k <= count; k++) {
        const x = Math.round(off + k * pitch);
        if (x < 3 || x >= length - 3) continue;
        sum += soft[x];
        if (soft[x] > 0.3) hits++;
        n++;
      }
      if (n >= count - 1 && (!best || sum / n > best.score)) best = { score: sum / n, off, pitch, hits: hits / n };
    }
  return best && best.score > 0.5 && best.hits > 0.8 ? { off: best.off, pitch: best.pitch } : null;
}

/** 整盘的格线和底色；不是立体格子回 null。 */
export function bevelGrid({ width, height, data }, rows, cols) {
  const v = new Float32Array(width * height);
  const tally = new Map();
  for (let i = 0, k = 0; i < v.length; i++, k += 3) {
    v[i] = lum([data[k], data[k + 1], data[k + 2]]);
    if (Math.max(data[k], data[k + 1], data[k + 2]) - Math.min(data[k], data[k + 1], data[k + 2]) < 24) {
      const t = Math.round(v[i] / 4);
      tally.set(t, (tally.get(t) ?? 0) + 1);
    }
  }
  // 底色：中间亮度里最多的那个灰（亮边、暗边不算）。
  const face = [...tally].filter(([t]) => t * 4 > 140 && t * 4 < 226).sort((a, b) => b[1] - a[1])[0]?.[0] * 4;
  if (!face) return null;
  // 像格线的点：右（下）边那格的亮边从这里开始，或者两边都是底色、中间一条细暗线（已开的格子之间）。
  const profile = (length, cross, step, other) => {
    const out = new Array(length).fill(0);
    for (let i = 3; i < length - 3; i++) {
      let n = 0;
      for (let j = 0; j < cross; j++) {
        const k = i * step + j * other, before = v[k - 2 * step], after = v[k + step];
        if (after > face + 28 && after - before > 45) n++;
        else if (v[k] < face - 35 && v[k - 3 * step] > face - 15 && v[k + 3 * step] > face - 15) n++;
      }
      out[i] = n / cross;
    }
    return out;
  };
  const x = lines(profile(width, height, 1, width), width, cols), y = x && lines(profile(height, width, width, 1), height, rows);
  return x && y ? { x, y, face } : null;
}

// 数字 1～8 通常的颜色。显示器颜色配置会让截图里的值偏一些，按最近的认，两个差不多近就不认。
const INK = [[0, 0, 255], [0, 128, 0], [255, 0, 0], [0, 0, 128], [128, 0, 0], [0, 128, 128], [0, 0, 0], [128, 128, 128]];
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** 一格（同 main.mjs 的 cellAt）：-1 未开、-2 已标记、0～8、"lost" 踩到了、null 认不出。 */
export function bevelCell(at, { x, y, face }, r, c) {
  const w = x.pitch, h = y.pitch, x0 = x.off + c * w, y0 = y.off + r * h;
  const spots = [0.3, 0.4, 0.5, 0.6, 0.7];
  const mid = (a) => a.sort((p, q) => p - q)[a.length >> 1];
  // 从格边往里几个像素里最亮、最暗的，沿边取几处的中位数。
  const depth = Math.max(2, Math.round(Math.min(w, h) * 0.12));
  // 一边都在画面外面（给的范围切掉了一点盘边）回 null，不拿画面边上的像素顶替。
  const inner = (pick, side) => {
    const v = spots.map((s) => {
      let best = null;
      for (let d = 1; d <= depth; d++) {
        const p = side === "left" ? at(x0 + d, y0 + s * h) : side === "top" ? at(x0 + s * w, y0 + d) : side === "right" ? at(x0 + w - d, y0 + s * h) : at(x0 + s * w, y0 + h - d);
        if (!p) return null;
        best = best === null ? lum(p) : Math[pick](best, lum(p));
      }
      return best;
    }).filter((x) => x !== null);
    return v.length < 3 ? null : mid(v);
  };
  const lights = ["left", "top"].map((s) => inner("max", s)).filter((v) => v !== null).map((v) => v > face + 28);
  const darks = ["right", "bottom"].map((s) => inner("min", s)).filter((v) => v !== null).map((v) => v < face - 28);
  if (lights.length + darks.length < 2) return null;
  const raised = lights.every(Boolean) && darks.every(Boolean);
  // 亮边一边都看不到时，暗边也都没有才算已开。
  const flat = lights.length ? !lights.some(Boolean) : !darks.some(Boolean);
  // 贴着边框里侧的一圈（数字一般伸不到）：整圈红是踩到的那颗；应该是底色。
  const ring = [[0.17, 0.17], [0.5, 0.17], [0.83, 0.17], [0.17, 0.5], [0.83, 0.5], [0.17, 0.83], [0.5, 0.83], [0.83, 0.83]].map(([a, b]) => at(x0 + a * w, y0 + b * h)).filter(Boolean);
  if (ring.filter((p) => p[0] > 170 && p[1] < 90 && p[2] < 90).length >= 4) return "lost";
  if (ring.length < 3 || ring.filter((p) => Math.abs(lum(p) - face) < 28).length < ring.length * 0.6) return null;
  let red = 0, black = 0, white = 0, inked = 0, n = 0;
  const colors = new Map();
  for (let j = Math.ceil(y0 + h * 0.18); j < y0 + h * 0.82; j++)
    for (let i = Math.ceil(x0 + w * 0.22); i < x0 + w * 0.78; i++) {
      const p = at(i, j);
      if (!p) continue;
      n++;
      if (Math.abs(lum(p) - face) < 20 && Math.max(...p) - Math.min(...p) < 30) continue;
      inked++;
      if (p[0] > 150 && p[1] < 90 && p[2] < 90) red++;
      if (Math.max(...p) < 70) black++;
      if (Math.min(...p) > 225 && Math.abs(i - x0 - w / 2) < w * 0.25 && Math.abs(j - y0 - h / 2) < h * 0.25) white++;
      const key = p.map((v) => v >> 4).join();
      const e = colors.get(key) ?? { n: 0, sum: [0, 0, 0] };
      e.n++;
      p.forEach((v, k) => { e.sum[k] += v; });
      colors.set(key, e);
    }
  if (raised) return inked < n * 0.04 ? -1 : red >= 3 && black >= 2 ? -2 : null;
  if (!flat) return null;
  // 已开的格子之间有细暗线（挨着未开的是亮边、暗边）：上下、左右都至少看得到一条才算一格。
  // 盘外面同样底色的一条（范围偏了一整行）没有这些线，不能当成「0」。
  const edged = (side) => {
    const v = spots.map((s) => {
      let any = false, off = false;
      for (let d = -2; d <= 2; d++) {
        const p = side === "left" ? at(x0 + d, y0 + s * h) : side === "right" ? at(x0 + w + d, y0 + s * h) : side === "top" ? at(x0 + s * w, y0 + d) : at(x0 + s * w, y0 + h + d);
        if (!p) off = true;
        else if (Math.abs(lum(p) - face) > 28) any = true;
      }
      return any ? true : off ? null : false;
    });
    return v.filter((x) => x === true).length >= 3;
  };
  if (!(edged("left") || edged("right")) || !(edged("top") || edged("bottom"))) return null;
  if (inked < n * 0.04) return 0;
  // 雷：一大块黑、中间带白色反光；数字 7 没有反光。
  if (black > n * 0.2 && white >= 1) return "lost";
  const top = [...colors.values()].sort((a, b) => b.n - a.n)[0];
  const ink = top.sum.map((v) => v / top.n);
  const near = INK.map((v, i) => [far(v, ink), i + 1]).sort((a, b) => a[0] - b[0]);
  // 8 是纯灰的；彩色的字边混进底色也发灰，不算。
  if (near[0][1] === 8 && Math.max(...ink) - Math.min(...ink) > 16) return null;
  return near[0][0] < 90 && near[1][0] - near[0][0] > 15 ? near[0][1] : null;
}

/** 整盘；一个未开的立体格子都没有（不是这种样子）回 null。lattice 给了就用它（量准过一次以后不再量）。 */
export function readBevel(pixels, rows, cols, lattice = null) {
  const grid = lattice ?? bevelGrid(pixels, rows, cols);
  if (!grid) return null;
  const { width, height, data } = pixels;
  const at = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return null;
    const k = 3 * (Math.floor(y) * width + Math.floor(x));
    return [data[k], data[k + 1], data[k + 2]];
  };
  const cells = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => bevelCell(at, grid, r, c)));
  if (cells.flat().includes("lost")) return { lost: true, lattice: grid };
  if (!lattice && !cells.some((row) => row.includes(-1))) return null;
  // 0 旁边不会有未开的格子（点开 0 会连片翻开）：有就是认错了位置，或者正在翻，这一格先不认。
  const odd = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (cells[r][c] !== 0) continue;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if (cells[r + i]?.[c + j] === -1) odd.push([r, c]);
  }
  for (const [r, c] of odd) cells[r][c] = null;
  return { grid: cells, lattice: grid };
}

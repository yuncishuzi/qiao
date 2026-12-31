// 一种底色、靠细线分格的盘面（surface.mjs 量的是两种底色交错的）：先从重复的细线量出格子在哪，再从格子里认链和目标。
// 两步分开：格子可以在开局之前量好（盖着半透明的提示层也看得到线），开局后只看一眼格子里有什么。
// 不靠固定位置、已知配色：链是一串连着的、同一个色相的格（深浅可以渐变），目标是另外单独的一格（什么颜色都行，图案也行）。
import { axis, polyline } from "./surface.mjs";
import { adjacentCells } from "./board.mjs";

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const median = (a) => a.sort((x, y) => x - y)[a.length >> 1];
const middle = (samples) => [0, 1, 2].map((k) => median(samples.map((s) => s[k])));

/** 一个点和底色差这么多才算「有东西」（宿主认格子时离底色 60 以内的算底色，lib/live.js 的 start）。 */
const OFF = 60;
/** 一格里取的 9 个点（和宿主认格子取的位置一样）。 */
const SPOTS = [0.3, 0.5, 0.7];
/** 宿主一次最多收几种颜色。 */
const MAX_CLASSES = 16;
/** 目标的颜色会换（每次一种图案）：常见的颜色都算目标，太像底色和链的去掉。 */
const ANY = [[240, 240, 240], [225, 60, 60], [245, 150, 40], [250, 215, 70], [245, 120, 185], [150, 85, 215], [65, 125, 235], [85, 200, 240], [140, 85, 45], [165, 170, 178], [120, 35, 55], [45, 65, 140]];

function cellSamples(px, { rect: [x, y, w, h], rows, cols }, id) {
  const r = Math.floor(id / cols), c = id % cols, out = [];
  for (const dy of SPOTS) for (const dx of SPOTS) {
    const i = (Math.min(px.height - 1, Math.floor(y + ((r + dy) * h) / rows)) * px.width + Math.min(px.width - 1, Math.floor(x + ((c + dx) * w) / cols))) * 3;
    out.push([px.data[i], px.data[i + 1], px.data[i + 2]]);
  }
  return out;
}

/** 底色：多数格子中间的颜色；一种底色的格子要占到六成（盖着半透明的层时也是一种）。 */
function baseOf(px, geo) {
  const mids = [];
  for (let id = 0; id < geo.rows * geo.cols; id++) mids.push(middle(cellSamples(px, geo, id)));
  const base = middle(mids.slice());
  return mids.filter((m) => distance(m, base) < 24).length >= mids.length * 0.6 ? base : null;
}

/** 格子的边上真有线（和格子里的颜色不一样），而且多数边都有：平白一块颜色不算格子。 */
function lined(px, geo, base) {
  const { rect: [x, y, w, h], rows, cols } = geo;
  const at = (X, Y) => { const i = (Math.min(px.height - 1, Math.max(0, Math.round(Y))) * px.width + Math.min(px.width - 1, Math.max(0, Math.round(X)))) * 3; return [px.data[i], px.data[i + 1], px.data[i + 2]]; };
  const ink = (X, Y, dx, dy) => Math.max(...[-2, -1, 0, 1, 2].map((d) => distance(at(X + d * dx, Y + d * dy), base)));
  let hit = 0, all = 0;
  for (let r = 0; r < rows; r++) for (let c = 1; c < cols; c++) { all++; if (ink(x + (c * w) / cols, y + ((r + 0.5) * h) / rows, 1, 0) >= 3.5) hit++; }
  for (let c = 0; c < cols; c++) for (let r = 1; r < rows; r++) { all++; if (ink(x + ((c + 0.5) * w) / cols, y + (r * h) / rows, 0, 1) >= 3.5) hit++; }
  return hit >= all * 0.7;
}

/** 盘边上的一行（一列）是不是真的格子：格子里是底色、格子之间也有线。外框的边、留白都不算。k 是第几行（列），-1 是盘外挨着的那一行。 */
function belongs(px, geo, base, k, row) {
  const { rect: [x, y, w, h], rows, cols } = geo, cw = w / cols, ch = h / rows, n = row ? cols : rows;
  const at = (X, Y) => { const a = Math.round(X), b = Math.round(Y); if (a < 0 || b < 0 || a >= px.width || b >= px.height) return null; const i = (b * px.width + a) * 3; return [px.data[i], px.data[i + 1], px.data[i + 2]]; };
  const spot = (along, across) => (row ? at(x + along * cw, y + (k + across) * ch) : at(x + (k + across) * cw, y + along * ch));
  let plain = 0, lines = 0;
  for (let j = 0; j < n; j++) {
    if ([0.25, 0.5, 0.75].filter((a) => { const c = spot(j + 0.5, a); return c && distance(c, base) < 6; }).length >= 2) plain++;
    if (j && [-2, -1, 0, 1, 2].some((d) => { const c = spot(j + d / (row ? cw : ch), 0.35); return c && distance(c, base) >= 3.5; })) lines++;
  }
  return plain >= n * 0.6 && lines >= (n - 1) * 0.6;
}

/** 去掉外框、留白凑成的边行边列，补上漏掉的（盘边和外框颜色接近时，重复的线会少数一格）。 */
function settle(px, geo, base) {
  let g = geo;
  for (const row of [true, false]) {
    const key = row ? "rows" : "cols", o = row ? 1 : 0;
    const move = (first, add) => {
      const step = g.rect[o + 2] / g[key], rect = g.rect.slice();
      if (first) rect[o] = Math.round(rect[o] - add * step);
      rect[o + 2] = Math.round(rect[o + 2] + add * step);
      g = { ...g, rect, [key]: g[key] + add };
    };
    for (const first of [true, false]) {
      for (let i = 0; i < 2 && g[key] > 5 && !belongs(px, g, base, first ? 0 : g[key] - 1, row); i++) move(first, -1);
      for (let i = 0; i < 3 && g[key] < 64 && belongs(px, g, base, first ? -1 : g[key], row); i++) move(first, 1);
    }
  }
  const [x, y, w, h] = g.rect;
  return x >= 0 && y >= 0 && x + w <= px.width && y + h <= px.height ? g : geo;
}

/**
 * 从重复的细线量格子：回 { rect, rows, cols } 或 null。want（{ rows, cols }）给了就只要这么多行列的。
 * 线很淡（盖着半透明的层）时换更灵敏的再量。
 */
export function lineGrid(px, want = null) {
  if (!px || px.channels !== 3 || px.data?.length !== px.width * px.height * 3 || Math.max(px.width, px.height) > 4096) return null;
  for (const level of [7, 4, 3]) {
    const xs = axis(px, false, level), ys = axis(px, true, level), fits = [];
    for (const x of xs) for (const y of ys) {
      if (Math.abs(x.step - y.step) > 1.5 || Math.min(x.count, y.count) < 5) continue;
      const raw = { rect: [x.start, y.start, x.end - x.start, y.end - y.start], rows: y.count, cols: x.count };
      const base = baseOf(px, raw);
      const geo = base && settle(px, raw, base);
      if (!geo || (want?.rows && (geo.rows !== want.rows || geo.cols !== want.cols))) continue;
      if (lined(px, geo, base)) fits.push(geo);
    }
    // 同一块量出几种（多带了一格边、少了一格）：取格子最多的那种；几块不相干的说不准，不猜。
    fits.sort((a, b) => b.rows * b.cols - a.rows * a.cols);
    const [best] = fits;
    if (!best) continue;
    const within = ({ rect: [x, y, w, h] }) => x >= best.rect[0] - 3 && y >= best.rect[1] - 3 && x + w <= best.rect[0] + best.rect[2] + 3 && y + h <= best.rect[1] + best.rect[3] + 3;
    if (fits.every(within)) return best;
  }
  return null;
}

/** 连在一起的几格（上下左右；环绕时四边相通）。 */
function groupsOf(ids, cols, wrapRows) {
  const left = new Set(ids), out = [];
  for (const id of ids) {
    if (!left.delete(id)) continue;
    const g = [id];
    for (let i = 0; i < g.length; i++) for (const n of Object.values(adjacentCells(g[i], cols, wrapRows))) if (left.delete(n)) g.push(n);
    out.push(g);
  }
  return out;
}

/**
 * 看一眼格子里有什么。认出来回 { base, stroke, path（格子序号）, head（看得出头在哪端时那一格）, point（目标，-1 是没看到）, classes }；
 * 认不出回 { why }：给大模型看的原因。
 */
export function readLines(px, geo, wrap = false) {
  const { rows, cols } = geo, wrapRows = wrap ? rows : 0;
  const base = baseOf(px, geo);
  if (!base) return { why: "格子里不是一种底色，可能还盖着别的东西" };
  const on = [];
  for (let id = 0; id < rows * cols; id++) {
    const samples = cellSamples(px, geo, id).filter((s) => distance(s, base) >= OFF);
    if (samples.length >= 5) on.push({ id, rgb: middle(samples), solid: samples.filter((s) => distance(s, middle(samples.slice())) < 40).length >= 5 });
  }
  if (!on.length) return { why: "格子里是空的，没看到要操作的那一条" };
  if (on.length > rows * cols * 0.5) return { why: "格子上还盖着别的东西" };
  // 同一条链：离开底色的方向（色相）一样，深浅可以不一样。
  const dir = (rgb) => { const v = rgb.map((x, k) => x - base[k]), n = Math.hypot(...v); return v.map((x) => x / n); };
  const alike = (a, b) => { const p = dir(a), q = dir(b); return p[0] * q[0] + p[1] * q[1] + p[2] * q[2] >= 0.965; };
  const hues = [];
  for (const cell of on.filter((c) => c.solid)) {
    const g = hues.find((h) => alike(h[0].rgb, cell.rgb));
    if (g) g.push(cell); else hues.push([cell]);
  }
  const chains = hues.flatMap((h) => groupsOf(h.map((c) => c.id), cols, wrapRows).filter((g) => g.length >= 2));
  if (!chains.length) return { why: "没看到连着的一条" };
  if (chains.length > 1) return { why: "看到不止一条，或者盖着字和按钮" };
  const path = polyline(chains[0], cols, wrapRows);
  if (!path) return { why: "连着的那一条串不成一条线，可能盖着字和按钮" };
  const others = on.filter((c) => !path.includes(c.id));
  if (others.length > 1) return { why: `除了那一条还看到 ${others.length} 处东西，目标定不下来（可能盖着字和按钮）` };
  const target = others[0] ?? null;
  const rgbOf = (id) => on.find((c) => c.id === id).rgb;
  const far = (id) => distance(rgbOf(id), base);
  const stroke = path.map(rgbOf).sort((a, b) => distance(b, base) - distance(a, base))[0];
  // 头那端常常最鲜明，往后越来越淡：两端差得明显时先当它是头（头错了，看到移动会改过来）。
  const [a, z] = [far(path[0]), far(path.at(-1))];
  const head = Math.max(a, z) >= Math.min(a, z) * 1.12 ? (a > z ? path[0] : path.at(-1)) : null;
  // 链的深浅：从最鲜明的往底色淡下去都算（淡到离底色不远为止）。
  const strokes = [stroke];
  for (const f of [0.8, 0.62, 0.48]) {
    const c = stroke.map((v, k) => Math.round(base[k] + (v - base[k]) * f));
    if (distance(c, base) >= OFF * 1.25) strokes.push(c);
  }
  const apart = (c) => distance(c, base) >= OFF * 1.2 && strokes.every((s) => distance(c, s) >= OFF * 1.2);
  const targets = [];
  for (const c of [...(target ? [target.rgb] : []), ...ANY]) {
    if (1 + strokes.length + targets.length >= MAX_CLASSES) break;
    if (apart(c) && targets.every((t) => distance(c, t) >= 25)) targets.push(c);
  }
  return { base, stroke, path, head, point: target?.id ?? -1,
    classes: [{ k: ".", rgb: base }, ...strokes.map((rgb) => ({ k: "S", rgb })), ...targets.map((rgb) => ({ k: "F", rgb }))] };
}

/**
 * 每帧的格子理一理：目标是图案、颜色会换，有时认成别的字。单独一格、不挨着链的东西就是目标；
 * 看到过的目标在链走到之前一直算。回理好的行（没把握的留 ?）。
 */
export function targetKeeper(cols, wrapRows = 0) {
  let at = -1, raw = null;
  return Object.assign((rows) => {
    const cells = [...rows.join("")];
    const touches = (i) => Object.values(adjacentCells(i, cols, wrapRows)).some((n) => cells[n] === "S");
    const count = cells.filter((c) => c === "S").length;
    const spots = cells.flatMap((c, i) => (c === "F" || c === "?" || (c === "S" && count > 2 && !touches(i)) ? [i] : []));
    const lone = spots.filter((i) => i !== at && !touches(i));
    let next = -1;
    if (lone.length === 1) next = lone[0];
    else if (at >= 0 && !lone.length && cells[at] !== "." && cells[at] === raw) next = at;
    else if (!lone.length) { const f = spots.filter((i) => cells[i] === "F"); if (f.length === 1) next = f[0]; }
    if (next >= 0) {
      if (next !== at) raw = cells[next];
      at = next;
      for (const i of spots) if (i !== next && cells[i] === "F") cells[i] = "?";
      cells[next] = "F";
    } else at = -1;
    const text = cells.join("");
    return rows.map((_, r) => text.slice(r * cols, (r + 1) * cols));
  }, { wrap: (n) => { wrapRows = n; } });
}

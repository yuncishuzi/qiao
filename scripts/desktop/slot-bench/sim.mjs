// 叠层消除的离线模拟器：造局面、按露出面积模拟宿主看到的局面、一步步跑完一局。
// 只用 node 自带的东西。种子固定，同一个种子造出同一局、同样的「认错」。
//
// 局面：几层网格互相错开半格（越往上网格越小，像金字塔），再加几摞牌堆（每张错开几像素，只露一条边；
// 或者斜着错开半格，露出一大半）。种类、每种几块可调，每种都是 3 的倍数，块随机分到各个位置。
// 宿主看到的：每块按外框算露出面积，露出够多的给 type，露得太少的给 null，完全压住的不给；
// top、under、box、z 和宿主的格式一样（z 是按 under 往下数的层数，不是真的层号）。

export const W = 52;
export const H = 56;

/** 难度档（easy 48 块 10 种、mid 63 块 14 种、hard 78 块 18 种）：types 种、每种 per 块；layers 层网格（cols×rows，往上每层少一行一列）；stacks 牌堆（n 张，每张错开 dx、dy 像素）。 */
export const LEVELS = {
  easy: { types: 10, per: [3, 6, 3], layers: 4, cols: 6, rows: 6, stacks: [{ n: 4, dx: 8, dy: 0 }] },
  mid: { types: 14, per: [6, 3], layers: 5, cols: 7, rows: 7, stacks: [{ n: 6, dx: 8, dy: 0 }, { n: 3, dx: 26, dy: -28 }] },
  hard: { types: 18, per: [6, 3, 6, 3, 3], layers: 5, cols: 7, rows: 8, stacks: [{ n: 8, dx: 8, dy: 0 }, { n: 8, dx: -8, dy: 0 }, { n: 3, dx: 26, dy: -28 }] },
};

/** 可复现的伪随机数（0~1）。 */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(a, r) {
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** 造一局：回 [{x, y, z, type}]，z 是真的叠放高度（越大越上面），type 是 0 起的种类号。 */
export function generate(level, seed) {
  const L = typeof level === "string" ? LEVELS[level] : level;
  const r = rng(seed);
  // per：每种几块（一个数），或者每种各几块（数组，按种类轮着用）。
  const perOf = (t) => (Array.isArray(L.per) ? L.per[t % L.per.length] : L.per);
  let total = 0;
  for (let t = 0; t < L.types; t += 1) total += perOf(t);
  const stackN = L.stacks.reduce((a, s) => a + s.n, 0);
  const gridN = total - stackN;
  // 每层的网格：往上一层少一列一行、居中（这样上下两层错开半格）。
  const grids = [];
  for (let k = 0; k < L.layers; k += 1) {
    const cols = Math.max(3, L.cols - k);
    const rows = Math.max(3, L.rows - k);
    // 少一列居中，正好错开半格；缩到头了按奇偶层错开。
    const ox = ((L.cols - cols) * W) / 2 + (cols === 3 && k % 2 ? W / 2 : 0);
    const oy = ((L.rows - rows) * H) / 2 + (rows === 3 && k % 2 ? H / 2 : 0);
    const cells = [];
    for (let c = 0; c < cols; c += 1) for (let rr = 0; rr < rows; rr += 1) cells.push([ox + c * W, oy + rr * H]);
    grids.push(cells);
  }
  const cellsAll = grids.reduce((a, g) => a + g.length, 0);
  // 每层分到的块数和格数成比例，余数给下面的层。
  const counts = grids.map((g) => Math.floor((gridN * g.length) / cellsAll));
  let rest = gridN - counts.reduce((a, b) => a + b, 0);
  for (let k = 0; rest > 0; k = (k + 1) % counts.length) {
    if (counts[k] < grids[k].length) { counts[k] += 1; rest -= 1; }
  }
  const pos = [];
  grids.forEach((g, k) => {
    for (const [x, y] of shuffle(g.slice(), r).slice(0, counts[k])) pos.push({ x: Math.round(x), y: Math.round(y), z: k * 2 });
  });
  // 牌堆放在网格下面一排，从左往右摆开。
  let sx = 0;
  const sy = L.rows * H + H;
  for (const s of L.stacks) {
    const x0 = s.dx < 0 ? sx + (s.n - 1) * -s.dx : sx;
    const y0 = s.dy < 0 ? sy + (s.n - 1) * -s.dy : sy;
    for (let i = 0; i < s.n; i += 1) pos.push({ x: x0 + i * s.dx, y: y0 + i * s.dy, z: 100 + i });
    sx += W + (s.n - 1) * Math.abs(s.dx) + W / 2;
  }
  const types = [];
  for (let t = 0; t < L.types; t += 1) for (let i = 0; i < perOf(t); i += 1) types.push(t);
  shuffle(types, r);
  return pos.map((p, i) => ({ ...p, type: types[i] }));
}

/** 一块被几块盖住的面积（几块矩形的并，坐标压缩算）。 */
function coveredArea(b, rects) {
  if (!rects.length) return 0;
  const xs = new Set([b.x, b.x + W]);
  const ys = new Set([b.y, b.y + H]);
  const cl = rects.map((o) => [Math.max(b.x, o.x), Math.max(b.y, o.y), Math.min(b.x + W, o.x + W), Math.min(b.y + H, o.y + H)]);
  for (const [x0, y0, x1, y1] of cl) { xs.add(x0); xs.add(x1); ys.add(y0); ys.add(y1); }
  const X = [...xs].sort((a, c) => a - c);
  const Y = [...ys].sort((a, c) => a - c);
  let area = 0;
  for (let i = 0; i + 1 < X.length; i += 1) {
    const mx = (X[i] + X[i + 1]) / 2;
    for (let j = 0; j + 1 < Y.length; j += 1) {
      const my = (Y[j] + Y[j + 1]) / 2;
      if (cl.some(([x0, y0, x1, y1]) => mx > x0 && mx < x1 && my > y0 && my < y1)) area += (X[i + 1] - X[i]) * (Y[j + 1] - Y[j]);
    }
  }
  return area;
}

const overlap = (a, b) => a.x < b.x + W && b.x < a.x + W && a.y < b.y + H && b.y < a.y + H;

/**
 * 一局：tiles 是 generate 的结果。view() 给宿主格式的局面，click(id) 点一块。
 * 可见性 vis：normal（露出 ≥ see 的给 type、露得少于 see 但 ≥ min 的给 null、更少的不给）、
 * none（被压着的一律 null）、full（所有剩下的块都给、都带 type，不加噪声）。
 * noise：被压着、给了 type 的块有这么大的概率认成别的种类（每一轮重新抽）。
 */
export class Game {
  constructor(tiles, { cap = 7, vis = "normal", see = 0.25, min = 0.04, noise = 0, seed = 1, relabel = true } = {}) {
    this.tiles = tiles.map((t, i) => ({ ...t, i, gone: false }));
    this.cap = cap;
    this.vis = vis;
    this.see = see;
    this.min = min;
    this.noise = vis === "full" ? 0 : noise;
    this.relabel = relabel;
    this.r = rng(seed ^ 0x5bd1e995);
    this.slot = [];
    this.round = 0;
    this.T = Math.max(...tiles.map((t) => t.type)) + 1;
    this.ids = null;
    for (const a of this.tiles) a.over = this.tiles.filter((b) => b.z > a.z && overlap(a, b));
  }

  left() { return this.tiles.filter((t) => !t.gone).length; }

  /** 宿主格式的局面。每一轮字母重新编、编号重新排（解法不能靠跨轮记）。 */
  view() {
    this.round += 1;
    const letters = Array.from({ length: this.T }, (_, i) => i);
    if (this.relabel) shuffle(letters, this.r);
    const name = (t) => (t >= 26 ? "A" + String.fromCharCode(65 + (t - 26)) : String.fromCharCode(65 + t));
    const label = (t) => name(letters[t]);
    const seen = [];
    for (const t of this.tiles) {
      if (t.gone) continue;
      const above = t.over.filter((o) => !o.gone);
      const exposed = 1 - coveredArea(t, above) / (W * H);
      const top = above.length === 0;
      let type = null;
      let listed = true;
      if (this.vis === "full") type = t.type;
      else if (top) type = t.type;
      else if (exposed < this.min) listed = false;
      else if (this.vis === "none" || exposed < this.see) type = null;
      else {
        type = t.type;
        if (this.noise && this.r() < this.noise) type = (t.type + 1 + Math.floor(this.r() * (this.T - 1))) % this.T;
      }
      if (listed) seen.push({ t, top, type, above });
    }
    // 编号按位置排（从上到下、从左到右），和宿主一样每轮重编。
    seen.sort((a, b) => a.t.y - b.t.y || a.t.x - b.t.x || a.t.z - b.t.z);
    this.ids = new Map();
    const idOf = new Map();
    seen.forEach((s, k) => { idOf.set(s.t, `t${k + 1}`); this.ids.set(`t${k + 1}`, s.t); });
    // under：它压着的、列出来的块；z：按 under 往下数的层数。
    const under = new Map(seen.map((s) => [s.t, []]));
    for (const s of seen) for (const o of s.above) if (under.has(o)) under.get(o).push(s.t);
    const z = new Map();
    const zOf = (t) => {
      if (z.has(t)) return z.get(t);
      let v = 0;
      for (const u of under.get(t)) v = Math.max(v, zOf(u) + 1);
      z.set(t, v);
      return v;
    };
    const tiles = seen.map((s) => ({
      id: idOf.get(s.t),
      type: s.type === null ? null : label(s.type),
      top: s.top,
      box: [s.t.x, s.t.y, W, H],
      under: under.get(s.t).map((u) => idOf.get(u)),
      z: zOf(s.t),
    }));
    return { round: this.round, seen: true, grid: null, blocks: null, tiles, slot: this.slot.map(label), slotCap: this.cap, stuck: [] };
  }

  /** 点一块：回 "ok"、"win"、"lose"（槽满）或 "bad"（没这块、被压着）。 */
  click(id) {
    const t = this.ids?.get(id);
    if (!t || t.gone || t.over.some((o) => !o.gone)) return "bad";
    t.gone = true;
    this.slot.push(t.type);
    if (this.slot.filter((x) => x === t.type).length >= 3) this.slot = this.slot.filter((x) => x !== t.type);
    if (this.slot.length >= this.cap) return "lose";
    return this.left() === 0 ? "win" : "ok";
  }
}

/**
 * 跑完一局：step(board) → 一行或几行（几行 click 是一次连着点几块，点完才再看画面；一批最多 6 行）。
 * 回 {win, left, steps, views, why, ms, maxMs}：steps 点了几块，views 看了几次画面。
 */
export function play(step, level, seed, opts = {}) {
  const g = new Game(generate(level, seed), { ...opts, seed });
  let ms = 0;
  let maxMs = 0;
  let steps = 0;
  const end = (win, why, views) => ({ win, left: g.left(), steps, views, why, ms, maxMs });
  for (let n = 0; n < 500; n += 1) {
    const board = g.view();
    if (opts.accuracyFirst) board.accuracyFirst = true;
    const t0 = performance.now();
    const out = String(step(board) ?? "").trim();
    const dt = performance.now() - t0;
    ms += dt;
    if (dt > maxMs) maxMs = dt;
    const lines = out.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 6);
    if (!lines.length) return end(false, "没写下一步", n + 1);
    let clicks = 0;
    for (const line of lines) {
      // 等待不改变局面，也不消耗点击。下一轮重新观察，仍受总轮数限制。
      if (/^wait \d+(?:\.\d+)?s$/.test(line)) continue;
      const m = /^click #(\S+)$/.exec(line);
      if (!m) return end(false, line.slice(0, 40), n + 1);
      const res = g.click(m[1]);
      steps += 1;
      if (res === "win") return end(true, "", n + 1);
      if (res === "lose") return end(false, "槽满", n + 1);
      if (res === "bad") return end(false, "点了被压着的", n + 1);
      if (opts.accuracyFirst && ++clicks === 3) break;
    }
  }
  return end(false, "步数太多", 500);
}

// 数字华容道的解法（解法包 slide）：n×n 格子里 1..n²−1 和一个空格，点空格旁边的数把它滑过去，排成从小到大、空格在最后。
// 标准输入读宿主的局面 JSON（grid：二维数组，空格 null），标准输出写接下来的 1～3 步（click 格 行,列）。
// 每步都从当前局面重新算，算法是定的，所以前后两步走的是同一条路。3×3 走最少步；4×4 加权搜索（步数接近最少、算得快）；
// 5×5 先一行一列地排好、缩成小的再解。不用参数。只用 node 自带的东西，不读写文件。
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SHOW = 3;

// ---------- 估价：曼哈顿距离 + 同行同列的互相挡路（m×m，0 是空格，v 的目标格是 v−1） ----------
function heur(b, m) {
  let h = 0;
  for (let i = 0; i < b.length; i += 1) {
    const v = b[i];
    if (!v) continue;
    const t = v - 1;
    h += Math.abs(((i / m) | 0) - ((t / m) | 0)) + Math.abs((i % m) - (t % m));
  }
  // 同一行里目标也在这一行的两块顺序反了，至少多走两步（每行、每列按要挪开的最少块数算）。
  for (let r = 0; r < m; r += 1) {
    const ts = [];
    for (let c = 0; c < m; c += 1) {
      const v = b[r * m + c];
      if (v && (((v - 1) / m) | 0) === r) ts.push((v - 1) % m);
    }
    h += 2 * (ts.length - lis(ts));
  }
  for (let c = 0; c < m; c += 1) {
    const ts = [];
    for (let r = 0; r < m; r += 1) {
      const v = b[r * m + c];
      if (v && (v - 1) % m === c) ts.push(((v - 1) / m) | 0);
    }
    h += 2 * (ts.length - lis(ts));
  }
  return h;
}

// 最长上升子序列的长度（最多 5 个数）。
function lis(a) {
  if (a.length < 2) return a.length;
  const tails = [];
  for (const x of a) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < x) lo = mid + 1; else hi = mid;
    }
    tails[lo] = x;
  }
  return tails.length;
}

function nbrs(p, m) {
  const r = (p / m) | 0;
  const c = p % m;
  const out = [];
  if (r > 0) out.push(p - m);
  if (r < m - 1) out.push(p + m);
  if (c > 0) out.push(p - 1);
  if (c < m - 1) out.push(p + 1);
  return out;
}

// ---------- 最少步：IDA*（3×3 用）。回空格依次走到的格子 ----------
export function optimal(start, m) {
  const b = Uint8Array.from(start);
  let blank = b.indexOf(0);
  const path = [];
  const adj = Array.from({ length: m * m }, (_, p) => nbrs(p, m));
  let bound = heur(b, m);
  const dfs = (g, prev) => {
    const h = heur(b, m);
    if (h === 0) return true;
    if (g + h > bound) { next = Math.min(next, g + h); return false; }
    for (const q of adj[blank]) {
      if (q === prev) continue;
      const p = blank;
      b[p] = b[q]; b[q] = 0; blank = q; path.push(q);
      if (dfs(g + 1, p)) return true;
      path.pop(); b[q] = b[p]; b[p] = 0; blank = p;
    }
    return false;
  };
  let next;
  for (;;) {
    next = Infinity;
    if (dfs(0, -1)) return path;
    if (next === Infinity) return null;
    bound = next;
  }
}

// ---------- 加权 A*（4×4 用）：按展开的个数截止（不按时间，结果才每次一样） ----------
export function weighted(start, m, w, budget) {
  const states = [Uint8Array.from(start)];
  const parent = [-1];
  const moved = [-1];
  const gs = [0];
  const fs = [w * heur(states[0], m)];
  const seen = new Map([[String.fromCharCode(...states[0]), 0]]);
  const heap = [0];
  const less = (a, b) => fs[a] < fs[b] || (fs[a] === fs[b] && (gs[a] > gs[b] || (gs[a] === gs[b] && a < b)));
  const push = (x) => {
    heap.push(x);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(heap[i], heap[p])) break;
      [heap[i], heap[p]] = [heap[p], heap[i]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let s = i;
        if (l < heap.length && less(heap[l], heap[s])) s = l;
        if (r < heap.length && less(heap[r], heap[s])) s = r;
        if (s === i) break;
        [heap[i], heap[s]] = [heap[s], heap[i]];
        i = s;
      }
    }
    return top;
  };
  const adj = Array.from({ length: m * m }, (_, p) => nbrs(p, m));
  for (let n = 0; heap.length && n < budget; n += 1) {
    const x = pop();
    const b = states[x];
    const blank = b.indexOf(0);
    for (const q of adj[blank]) {
      const c = b.slice();
      c[blank] = c[q];
      c[q] = 0;
      const key = String.fromCharCode(...c);
      const g = gs[x] + 1;
      const old = seen.get(key);
      if (old !== undefined && gs[old] <= g) continue;
      const h = heur(c, m);
      if (h === 0) {
        const path = [q];
        for (let y = x; parent[y] >= 0; y = parent[y]) path.push(moved[y]);
        return path.reverse();
      }
      const id = states.length;
      states.push(c);
      parent.push(x);
      moved.push(q);
      gs.push(g);
      fs.push(g + w * h);
      seen.set(key, id);
      push(id);
    }
  }
  return null;
}

// ---------- 一行一列地排（5×5，或者 4×4 搜不出来时） ----------
// 第 k 层：先排第 k 行（前面的一块一块排，最后两块一起排），再排第 k 列（同样）；一层排完缩成右下的 (n−k−1)² 个格子。
function groups(n) {
  const out = [];
  for (let k = 0; n - k > 3; k += 1) {
    for (let c = k; c < n - 2; c += 1) out.push([k * n + c]);
    out.push([k * n + n - 2, k * n + n - 1]);
    for (let r = k + 1; r < n - 2; r += 1) out.push([r * n + k]);
    out.push([(n - 2) * n + k, (n - 1) * n + k]);
  }
  return out;
}

// 只管这一组的块和空格，别的块当成随便哪块，排好的格子不进去：宽度优先，走最少步。
function placeGroup(b, n, cells, locked) {
  const N = n * n;
  const want = cells.map((p) => p + 1);
  const where = want.map((v) => b.indexOf(v));
  const blank0 = b.indexOf(0);
  const size = N ** (cells.length + 1);
  const enc = (bl, ps) => ps.reduce((a, p) => a * N + p, bl);
  const prev = new Int32Array(size).fill(-1);
  const start = enc(blank0, where);
  prev[start] = start;
  const adj = Array.from({ length: N }, (_, p) => nbrs(p, n).filter((q) => !locked[q]));
  let queue = [start];
  let goal = -1;
  const dec = (s) => {
    const ps = [];
    let x = s;
    for (let i = 0; i < cells.length; i += 1) { ps.unshift(x % N); x = Math.floor(x / N); }
    return { bl: x, ps };
  };
  const done = (ps) => ps.every((p, i) => p === cells[i]);
  if (done(where)) return [];
  while (queue.length && goal < 0) {
    const next = [];
    for (const s of queue) {
      const { bl, ps } = dec(s);
      for (const q of adj[bl]) {
        const nps = ps.map((p) => (p === q ? bl : p));
        const t = enc(q, nps);
        if (prev[t] >= 0) continue;
        prev[t] = s;
        if (done(nps)) { goal = t; break; }
        next.push(t);
      }
      if (goal >= 0) break;
    }
    queue = next;
  }
  if (goal < 0) return null;
  const path = [];
  for (let s = goal; s !== start; s = prev[s]) path.push(dec(s).bl);
  return path.reverse();
}

// 右下角剩下的 3×3 换成标准的小盘再解。
function solveCorner(b, n) {
  const k = n - 3;
  const local = [];
  for (let r = k; r < n; r += 1) {
    for (let c = k; c < n; c += 1) {
      const v = b[r * n + c];
      if (!v) { local.push(0); continue; }
      const t = v - 1;
      local.push((((t / n) | 0) - k) * 3 + (t % n) - k + 1);
    }
  }
  const path = optimal(local, 3);
  return path && path.map((p) => (k + ((p / 3) | 0)) * n + k + (p % 3));
}

/** 一行一列地排：从现在这一组起，接下来的几步。 */
export function reduce(b, n) {
  const locked = new Uint8Array(n * n);
  for (const cells of groups(n)) {
    if (cells.every((p) => b[p] === p + 1)) { for (const p of cells) locked[p] = 1; continue; }
    return placeGroup(b, n, cells, locked);
  }
  return solveCorner(b, n);
}

/** 解法：空格依次走到的格子（就是要点的格子）。 */
export function plan(b, n) {
  if (n === 3) return optimal(b, 3);
  if (n === 4) {
    for (const [w, budget] of [[1.4, 30000], [2, 40000], [4, 60000]]) {
      const p = weighted(b, 4, w, budget);
      if (p) return p;
    }
  }
  return reduce(b, n);
}

/** 解不解得开：逆序数的奇偶（边长偶数时再加上空格在倒数第几行）。 */
export function solvable(b, n) {
  const seq = b.filter((v) => v);
  let inv = 0;
  for (let i = 0; i < seq.length; i += 1) for (let j = i + 1; j < seq.length; j += 1) if (seq[i] > seq[j]) inv += 1;
  if (n % 2) return inv % 2 === 0;
  const fromBottom = n - Math.floor(b.indexOf(0) / n);
  return (inv + fromBottom) % 2 === 1;
}

/** 局面 → 接下来的 1～3 行。 */
export function step(board) {
  if (!board?.seen) return "fail 这一轮没读到画面";
  const g = board.grid;
  const n = Array.isArray(g) ? g.length : 0;
  if (n < 3 || n > 5 || g.some((row) => !Array.isArray(row) || row.length !== n)) return "fail 格子读得不对（要 3×3 到 5×5 的正方形）";
  const b = [];
  for (const row of g) for (const v of row) b.push(v === null || v === undefined || v === "" ? 0 : v);
  const vals = b.filter((v) => v !== 0);
  if (vals.length !== n * n - 1) return "fail 格子读得不对（要正好一个空格）";
  if (new Set(vals).size !== vals.length || !vals.every((v) => Number.isInteger(v) && v >= 1 && v < n * n)) return "fail 格子里的数读得不对（要 1 到格数−1 各一个）";
  if (b.every((v, i) => v === (i + 1) % (n * n))) return "done";
  if (!solvable(b, n)) return "fail 这个排列解不开";
  const path = plan(b, n);
  if (!path?.length) return "fail 没算出解法";
  return path.slice(0, SHOW).map((p) => `click 格 ${Math.floor(p / n) + 1},${(p % n) + 1}`).join("\n");
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => { raw += c; });
  process.stdin.on("end", () => {
    let board;
    try { board = JSON.parse(raw); } catch { process.stdout.write("fail 局面不是 JSON\n"); return; }
    process.stdout.write(`${step(board, process.argv[2] ?? null)}\n`);
  });
}

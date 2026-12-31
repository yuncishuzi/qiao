// 滑动合并的解法（解法包 merge）：同样的数相撞合成两倍、每步随机冒一个 2 或 4 的正方形格子，四个方向键走。
// 标准输入读宿主的局面 JSON（grid：二维数组，空格 null；stuck：上一步按了没变的方向），标准输出写下一步。
// 参数：目标数（可选），最大的数到了它就写 done。只用 node 自带的东西，不读写文件。
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const STEP_MS = 60;
const DIRS = ["left", "right", "up", "down"];

function slide(line) {
  const vals = line.filter((v) => v);
  const out = [];
  let gain = 0;
  for (let i = 0; i < vals.length; i += 1) {
    if (i + 1 < vals.length && vals[i] === vals[i + 1]) {
      out.push(vals[i] + 1);
      gain += 2 ** (vals[i] + 1);
      i += 1;
    } else out.push(vals[i]);
  }
  while (out.length < line.length) out.push(0);
  return { out, gain };
}

export function move(b, n, dir) {
  const nb = b.slice();
  let gain = 0;
  let moved = false;
  for (let k = 0; k < n; k += 1) {
    const idx = [];
    for (let j = 0; j < n; j += 1) {
      if (dir === "left") idx.push(k * n + j);
      else if (dir === "right") idx.push(k * n + (n - 1 - j));
      else if (dir === "up") idx.push(j * n + k);
      else idx.push((n - 1 - j) * n + k);
    }
    const r = slide(idx.map((i) => b[i]));
    gain += r.gain;
    for (let j = 0; j < n; j += 1) {
      if (nb[idx[j]] !== r.out[j]) moved = true;
      nb[idx[j]] = r.out[j];
    }
  }
  return { b: nb, gain, moved };
}

// 打分：空格多、相邻差得少、行列单调、最大的在角上。
function score(b, n) {
  let empty = 0;
  let smooth = 0;
  let max = 0;
  for (let i = 0; i < b.length; i += 1) {
    const v = b[i];
    if (!v) { empty += 1; continue; }
    if (v > max) max = v;
    if (i % n !== n - 1 && b[i + 1]) smooth -= Math.abs(v - b[i + 1]);
    if (i + n < b.length && b[i + n]) smooth -= Math.abs(v - b[i + n]);
  }
  let mono = 0;
  for (let k = 0; k < n; k += 1) {
    let incR = 0, decR = 0, incC = 0, decC = 0;
    for (let j = 0; j + 1 < n; j += 1) {
      const a = b[k * n + j], c = b[k * n + j + 1];
      if (a > c) decR += a - c; else incR += c - a;
      const x = b[j * n + k], y = b[(j + 1) * n + k];
      if (x > y) decC += x - y; else incC += y - x;
    }
    mono += Math.min(incR, decR) + Math.min(incC, decC);
  }
  const corner = [b[0], b[n - 1], b[n * (n - 1)], b[n * n - 1]].includes(max) ? 2 * max : 0;
  return 2.7 * empty + smooth - mono + 0.6 * max + corner;
}

// 期望值搜索，一层层加深，到时间用算完的最深那层。
export function best(b, n, avoid = [], ms = STEP_MS) {
  const deadline = Date.now() + ms;
  const options = DIRS.filter((d) => !avoid.includes(d)).map((d) => ({ d, ...move(b, n, d) })).filter((o) => o.moved);
  if (!options.length) return null;
  if (options.length === 1) return options[0].d;
  let nodes = 0;
  let aborted = false;
  const late = () => {
    if (aborted) return true;
    nodes += 1;
    if ((nodes & 255) === 0 && Date.now() > deadline) aborted = true;
    return aborted;
  };
  let memo = new Map();
  const player = (x, depth) => {
    let top = -Infinity;
    for (const d of DIRS) {
      const m = move(x, n, d);
      if (!m.moved) continue;
      const v = m.gain / 64 + (depth <= 0 ? score(m.b, n) : chance(m.b, depth));
      if (v > top) top = v;
      if (late()) break;
    }
    return top === -Infinity ? -1e6 : top;
  };
  const chance = (x, depth) => {
    if (late()) return score(x, n);
    const key = `${depth}:${x.join(",")}`;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    const empties = [];
    for (let i = 0; i < x.length; i += 1) if (!x[i]) empties.push(i);
    if (!empties.length) return score(x, n);
    let total = 0;
    for (const i of empties) {
      const y = x.slice();
      y[i] = 1;
      total += 0.9 * player(y, depth - 1);
      y[i] = 2;
      total += 0.1 * player(y, depth - 1);
    }
    const v = total / empties.length;
    memo.set(key, v);
    return v;
  };
  let result = options.reduce((a, o) => {
    const v = o.gain / 64 + score(o.b, n);
    return v > a.v ? { d: o.d, v } : a;
  }, { d: options[0].d, v: -Infinity }).d;
  for (let depth = 1; depth <= 8; depth += 1) {
    memo = new Map();
    let pick = null;
    let pickV = -Infinity;
    for (const o of options) {
      const v = o.gain / 64 + chance(o.b, depth);
      if (aborted) break;
      if (v > pickV) { pickV = v; pick = o.d; }
    }
    if (aborted || !pick) break;
    result = pick;
    if (Date.now() > deadline) break;
  }
  return result;
}

const power = (v) => Number.isInteger(v) && v >= 2 && (v & (v - 1)) === 0;

/** 局面 → 下一步那一行。 */
export function step(board, target = null) {
  // 常驻跑时参数是字（lib/solver-host.mjs）：和命令行一样换成数。
  target = Number(target) > 2 ? Number(target) : null;
  if (!board?.seen) return "fail 这一轮没读到画面";
  const g = board.grid;
  const n = Array.isArray(g) ? g.length : 0;
  if (n < 3 || n > 8 || g.some((row) => !Array.isArray(row) || row.length !== n)) return "fail 格子读得不对（要正方形）";
  const b = [];
  for (const row of g) {
    for (const v of row) {
      if (v === null || v === undefined || v === "") b.push(0);
      else if (power(v)) b.push(Math.log2(v));
      else {
        // 多半是截在动画半路（两块叠着、数字没出全）：等一下再看，连着 3 轮都这样才说做不下去。
        odd += 1;
        return odd <= 3 ? "wait 0.2s" : `fail 格子里有读不懂的数：${String(v).slice(0, 12)}`;
      }
    }
  }
  odd = 0;
  if (!b.some((v) => v)) return "fail 格子是空的";
  if (target && 2 ** Math.max(...b) >= target) return "done";
  const stuck = Array.isArray(board.stuck) ? board.stuck : [];
  // 上一步按下去以后趁动画预先算好的（lookAhead）：新块冒的正是那一格就直接用。
  if (job) job.stop = true;
  const hit = stuck.length ? null : ahead.get(b.join(","));
  ahead = new Map();
  const d = hit ?? best(b, n, stuck);
  if (!d) return "fail 哪个方向都走不动了";
  const d2 = sure(b, n, d, target);
  if (d2) return `key ${d}\nkey ${d2}`;
  if (lookahead) lookAhead(b, n, d);
  return `key ${d}`;
}

/**
 * 按下 d 以后，游戏播动画、宿主截图认数字的那一两百毫秒里，解法本来闲着（用户 12-19：每步算 60 ms 都排在等的后面）：
 * 常驻跑时趁这段时间把新块可能冒的每一格（先算冒 2 的，最常见）的下一步先算好，下一轮局面对上了直接回、不再算。
 * 每格 AHEAD_MS，一格一格让出去（setImmediate）：下一轮局面一到就停（step 开头）。只在常驻时算（命令行跑一次就退）。
 */
const AHEAD_MS = 25;
let ahead = new Map();
/** 连着几轮格子里有读不懂的数（常驻时跨轮记着）。 */
let odd = 0;
let job = null;
let lookahead = true;
/** 预先算好了几个局面（测试看）。 */
export const aheadCount = () => ahead.size;
function lookAhead(b, n, d) {
  const m = move(b, n, d);
  if (!m.moved) return;
  const todo = [];
  for (const v of [1, 2]) for (let i = 0; i < m.b.length; i += 1) if (!m.b[i]) todo.push([i, v]);
  const me = { stop: false };
  job = me;
  const next = () => {
    if (me.stop || !todo.length) return;
    const [i, v] = todo.shift();
    const y = m.b.slice();
    y[i] = v;
    const e = best(y, n, [], AHEAD_MS);
    if (e && !me.stop) ahead.set(y.join(","), e);
    setImmediate(next);
  };
  setImmediate(next);
}

/**
 * 走完 d 以后，新块不管冒在哪个空格、是 2 还是 4，下一步都该走同一个方向：那就连着走两步，省一次截图、读画面
 * （用户 12-19：每步 0.54 秒里截图加读画面约 0.27 秒；新块随机，没把握的不连走）。走完就到目标的不连走（下一轮说做完）。
 * 空格多时每种情况只算很浅，总共约 SURE_MS。回第二步的方向，没把握回 null。
 */
const SURE_MS = 40;
export function sure(b, n, d, target = null) {
  const m = move(b, n, d);
  if (!m.moved) return null;
  if (target && 2 ** Math.max(...m.b) >= target) return null;
  const empties = [];
  for (let i = 0; i < m.b.length; i += 1) if (!m.b[i]) empties.push(i);
  if (!empties.length) return null;
  const per = Math.max(1, Math.floor(SURE_MS / (empties.length * 2)));
  let pick = null;
  for (const i of empties) {
    for (const v of [1, 2]) {
      const y = m.b.slice();
      y[i] = v;
      const e = best(y, n, [], per);
      if (!e || (pick && e !== pick)) return null;
      pick = e;
    }
  }
  return pick;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  lookahead = false;
  const target = Number(process.argv[2]) > 2 ? Number(process.argv[2]) : null;
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => { raw += c; });
  process.stdin.on("end", () => {
    let board;
    try { board = JSON.parse(raw); } catch { process.stdout.write("fail 局面不是 JSON\n"); return; }
    process.stdout.write(`${step(board, target)}\n`);
  });
}

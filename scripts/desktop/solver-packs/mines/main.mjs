// 扫雷（实时盘面，frames 喂法，宿主协议见插件的 lib/live.js）：每轮拿到整盘像素，按几种常见配色认出每格，
// 推出安全格点开、确定的雷右键标记；认不全时先在原范围里微调格线（align.mjs），微调前后已认出的格子要一致。
// 未开、已开底色一样、只靠立体边框区分的（bevel.mjs）先认：按底色配不出来。
import { alignGrid } from "./align.mjs";
import { readBevel } from "./bevel.mjs";

// 只根据可见数字推导。-1 未开，-2 已知雷，0..8 是已开格。
export function solve(grid, total, guess = false) {
  const cols = grid[0].length,
    cells = grid.flat(),
    safe = new Set(),
    flags = new Set();
  const hidden = () => cells.flatMap((v, i) => (v === -1 ? [i] : []));
  let groups;
  for (;;) {
    const rules = new Map();
    let changed = false;
    function add(list, n) {
      if (n < 0 || n > list.length) throw Error("数字与雷数不一致");
      if (!list.length) return;
      const key = list.join(",");
      if (rules.has(key)) {
        if (rules.get(key).n !== n) throw Error("数字相互矛盾");
        return;
      }
      rules.set(key, { list, n });
    }
    for (const [i, v] of cells.entries()) {
      if (v < 0) continue;
      const list = [];
      let n = v;
      for (let r = -1; r <= 1; r++)
        for (let c = -1; c <= 1; c++) {
          const j = i + r * cols + c;
          if ((i % cols) + c < 0 || (i % cols) + c >= cols) continue;
          if (cells[j] === -2) n--;
          if (cells[j] === -1) list.push(j);
        }
      add(list, n);
    }
    const unknown = hidden(),
      left = total - cells.filter((v) => v === -2).length;
    if (left < 0 || left > unknown.length) throw Error("总雷数不符");
    if (left === 0 || left === unknown.length || unknown.length <= 16) add(unknown, left);
    groups = [...rules.values()];
    // 子集相减：若 A 里有 n 颗，A+B 里有 m 颗，则 B 里有 m-n 颗。
    for (const a of groups)
      for (const b of groups) {
        if (a.list.length >= b.list.length || !a.list.every((i) => b.list.includes(i))) continue;
        add(
          b.list.filter((i) => !a.list.includes(i)),
          b.n - a.n,
        );
      }
    for (const { list, n } of rules.values()) {
      if (n === 0) for (const i of list) safe.add(i);
      if (n === list.length)
        for (const i of list) {
          flags.add(i);
          cells[i] = -2;
          changed = true;
        }
    }
    if ([...safe].some((i) => cells[i] === -2)) throw Error("安全格与雷位冲突");
    if (safe.size) return { safe: [...safe], flags: [...flags] };
    if (!changed) break;
  }
  const unknown = hidden();
  if (!unknown.length) return { done: true, flags: [...flags] };
  if (flags.size) return { flags: [...flags] };
  const remaining = total - cells.filter((v) => v === -2).length;
  const exact = enumerate(groups, unknown, remaining);
  if (exact) {
    const certain = unknown.filter((i) => exact.get(i) === 0);
    if (certain.length) return { safe: certain };
    if (guess) return { safe: [unknown.sort((a, b) => exact.get(a) - exact.get(b))[0]], guess: true };
  }
  if (!guess) return { uncertain: true };
  // 局部密度是启发式风险估计。无证据时只有显式允许才猜。
  const base = (total - cells.filter((v) => v === -2).length) / unknown.length;
  const risk = (i) => {
    const local = groups.filter((g) => g.list.includes(i));
    return local.length ? Math.max(...local.map((g) => g.n / g.list.length)) : base;
  };
  return { safe: [unknown.sort((a, b) => risk(a) - risk(b))[0]], guess: true };
}

export function decide({ grid, total }, arg) {
  if (!grid || grid.flat().some((v) => !Number.isInteger(v) || v < -2 || v > 8)) return "wait";
  const result = solve(grid, total, arg === "guess");
  if (result.flags?.length) return "flag " + result.flags[0];
  if (result.done) return "done";
  if (result.uncertain) return "fail 需要猜测，已停下";
  return (result.guess ? "guess " : "open ") + result.safe.slice(0, 1).join(" ");
}

// 仅在局部规则不再推进时枚举前沿。未接触数字的格子按剩余雷数的组合数加权。
// 超出预算时丢掉整次枚举，不能拿局部样本断言安全。
function enumerate(groups, unknown, left) {
  const byCell = new Map();
  for (const { list, n } of groups) {
    const rule = { need: n, free: list.length };
    for (const i of list) {
      if (!byCell.has(i)) byCell.set(i, []);
      byCell.get(i).push(rule);
    }
  }
  const vars = [...byCell.keys()].sort((a, b) => byCell.get(b).length - byCell.get(a).length);
  if (vars.length > 80 || unknown.length > 800) return null;
  const outside = unknown.length - vars.length;
  const weight = new Map(unknown.map((i) => [i, 0]));
  let budget = 120000,
    solutions = 0,
    outsideRisk = 0;
  const marked = [];
  function visit(depth, rem) {
    if (--budget < 0 || rem < 0 || rem > unknown.length - depth) return;
    if (depth === vars.length) {
      let ways = 1;
      for (let j = 1; j <= Math.min(rem, outside - rem); j++) ways *= (outside - j + 1) / j;
      solutions += ways;
      if (outside) outsideRisk += (ways * rem) / outside;
      for (const i of marked) weight.set(i, weight.get(i) + ways);
      return;
    }
    const i = vars[depth],
      rules = byCell.get(i);
    for (const value of [0, 1]) {
      for (const rule of rules) {
        rule.free--;
        rule.need -= value;
      }
      if (value) marked.push(i);
      if (rules.every((r) => r.need >= 0 && r.need <= r.free)) visit(depth + 1, rem - value);
      if (value) marked.pop();
      for (const rule of rules) {
        rule.free++;
        rule.need += value;
      }
    }
  }
  visit(0, left);
  if (budget < 0) return null;
  if (!solutions) throw Error("棋盘无一致解");
  for (const i of unknown) if (!byCell.has(i)) weight.set(i, outsideRisk);
  return weight;
}

// ── 从像素认盘面 ──

const rgb = (hex) => hex.match(/../g).map((c) => parseInt(c, 16));
const diff = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
// 每套配色：未开底色、已开底色、数字 1～8 的颜色。
const themes = [
  ["cbbb97", "f0e7d6", "2454a8", "237d3e", "bf332c", "18236c", "801d16", "147773", "222222", "797573"],
  ["c6c6c6", "ecebe6", "1f5fd1", "2a8a3a", "d2302e", "1a2f8a", "8a2a1a", "1e8a8a", "222222", "7a7a7a"],
  ["4a505c", "2b2f38", "7fb0ff", "7fe09a", "ff8a84", "9fb4ff", "ffb37a", "7fe6e6", "f0f0f0", "b5b5b5"],
  ...["5a7fbf 2f9d8f", "3b4f73 1f6f67"].map((s) => [...s.split(" "), "ffffff", "bcffaf", "ffb5af", "b6dbff", "fff58f", "ffc97e", "f6b4ff", "bffff8"]),
].map((colors) => colors.map(rgb));

/** 一格：-1 未开、-2 已标记、0～8 已开的数字、"lost" 踩到了、null 认不出。 */
function cellAt(at, x, y, w, h) {
  const bg = at(x + 0.17 * w, y + 0.2 * h);
  if (diff(bg, [220, 38, 38]) < 10) return "lost";
  const theme = themes.find((a) => diff(a[0], bg) < 12 || diff(a[1], bg) < 12);
  if (!theme) return null;
  const hidden = diff(bg, theme[0]) < 12;
  let red = 0, dark = 0, max = 0, ink;
  for (let j = Math.floor(h * 0.17); j < h * 0.83; j++)
    for (let i = Math.floor(w * 0.25); i < w * 0.75; i++) {
      const p = at(x + i, y + j), d = diff(p, bg);
      if (p[0] > 150 && p[0] - Math.max(p[1], p[2]) > 70) red++;
      if (Math.max(...p) < 100 && d > 40) dark++;
      if (d > max) { ink = p; max = d; }
    }
  if (hidden) return max < 25 ? -1 : red >= 3 && dark >= 2 ? -2 : null;
  if (max < 18) return 0;
  const distances = theme.slice(2).map((c) => diff(ink, c));
  const best = Math.min(...distances);
  return best < 20 ? distances.indexOf(best) + 1 : null;
}

/** 整盘：{ grid } 或 { lost: true }；立体格子的另带 lattice（量好的格线，下一轮接着用）。 */
export function readMines({ width, height, data }, rows, cols, lattice = null) {
  const bevel = readBevel({ width, height, data }, rows, cols, lattice);
  if (bevel) return bevel;
  const at = (x, y) => {
    const k = 3 * (Math.floor(y) * width + Math.floor(x));
    return [data[k], data[k + 1], data[k + 2]];
  };
  const w = width / cols, h = height / rows;
  const grid = Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => cellAt(at, c * w, r * h, w, h)));
  return grid.some((row) => row.includes("lost")) ? { lost: true } : { grid };
}

// ── 实时盘面 ──

let g;
const tally = () => `（标记 ${g.flags} 次，猜测 ${g.guesses} 次）`;
export function step(msg, arg) {
  if (msg?.live === "end") return g ? `fail 到达时间上限，结果以画面为准${tally()}` : "wait";
  if (msg?.live !== "frame" || !msg.pixels || !msg.rows) return "wait";
  const total = Number(msg.extra);
  if (!Number.isInteger(total) || total < 1 || total >= msg.rows * msg.cols) return "fail board 在行列后面要接总雷数";
  if (msg.round === 1) g = { count: 0, flags: 0, guesses: 0, last: null, changed: msg.t, acted: null, want: null, flag: null, uncertain: 0, aligned: false, proposed: null, previous: null, lattice: null };
  // 上一轮回的动作宿主做了几个：右键标记要等画面上确实出现标记才算。
  g.count += msg.acted ?? 0;
  if (g.want !== null && msg.acted) g.flag = g.want;
  g.want = null;
  const pixels = { ...msg.pixels, data: Buffer.from(msg.pixels.data, "base64") };
  const board = readMines(pixels, msg.rows, msg.cols, g.lattice);
  // 格线量准（整盘都认出来）过一次就一直用它：快玩完时未开的格子少，重新量不一定量得准。
  if (board.lattice && board.grid && !board.grid.some((row) => row.includes(null))) g.lattice = board.lattice;
  const lattice = board.lattice;
  delete board.lattice;
  if (board.lost) return `fail 踩雷了${tally()}`;
  // 认不全时不急着算。两次独立测量一致才在原范围里微调一次格线，只在第一次操作之前。
  if (board.grid.some((row) => row.includes(null))) {
    if (!g.count) g.last = null;
    if (++g.uncertain >= 5) return g.flag !== null ? "fail 标记未确认，已停止，避免重复右键" + tally() : (g.count ? "fail " : "unread ") + "连续多次无法确认所有格子，请重新核对范围和行列数" + tally();
    if (!g.count && !g.aligned) {
      const candidate = alignGrid(pixels, { rect: msg.rect, rows: msg.rows, cols: msg.cols });
      const values = board.grid.flat();
      if (candidate && candidate.join() === g.proposed?.join() && JSON.stringify(g.previous) === JSON.stringify(values)) {
        g.aligned = true;
        return "rect " + candidate.join(" ");
      }
      g.proposed = candidate;
      g.previous = values;
    }
    return "wait";
  }
  if (g.uncertain && !g.aligned) g.proposed = g.previous = null;
  g.uncertain = 0;
  if (!g.count && g.aligned && g.previous.some((v, i) => v !== null && v !== board.grid[Math.floor(i / msg.cols)]?.[i % msg.cols]))
    return "fail 校准前后内容不一致，请重新确认区域";
  // 画面刚变：等它停稳一轮再算。
  const sig = JSON.stringify(board);
  if (g.last !== sig) {
    g.changed = msg.t;
    g.last = sig;
    g.acted = null;
    return "wait";
  }
  if (msg.t - g.changed > 3000) return "stuck 当前区域没有变化，请核对启动提示和操作范围";
  if (g.acted === sig) return "wait";
  if (g.flag !== null) {
    if (board.grid.flat()[g.flag] !== -2) return "fail 标记未确认，已停止，避免重复右键" + tally();
    g.flags++;
    g.flag = null;
  }
  const line = decide({ grid: board.grid, total }, arg);
  if (line === "done") return "done 操作策略判断已完成，请核对画面" + tally();
  if (line === "wait" || line.startsWith("fail ")) return line;
  const m = /^(flag|open|guess) (\d{1,4})$/.exec(line.split(" ").slice(0, 2).join(" "));
  if (!m || board.grid.flat()[Number(m[2])] !== -1) return "fail 目标已变化，没点";
  g.acted = sig;
  // 量过格线的按格线点（给的范围可能偏了几个点，按范围平分会点到旁边一格）。
  const spot = lattice ? spotOf(lattice, Number(m[2]), msg) : m[2];
  if (m[1] === "guess") g.guesses++;
  if (m[1] === "flag") {
    g.want = Number(m[2]);
    return "rclick " + spot;
  }
  return "click " + spot;
}

/** 第 i 格的中心（区域里的点）；pixels 缩过的按 scale 换回来。 */
function spotOf({ x, y }, i, { cols, rect, scale = 1 }) {
  const at = (axis, k, size) => Math.min(size - 1, Math.max(0, Math.round((axis.off + (k + 0.5) * axis.pitch) / scale)));
  return `@${at(x, i % cols, rect[2])},${at(y, Math.floor(i / cols), rect[3])}`;
}

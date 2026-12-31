// 连连看的解法（解法包 link）：两块一样的图案，用不超过两个拐弯的线连上（只走空位，可以绕到最外一圈）就一起消掉。
// 标准输入读宿主的局面 JSON（blocks：二维数组，字母一样图案一样，空位 null，「?」看不清、不和谁配），标准输出写两行点击。
// 不用参数。只用 node 自带的东西，不读写文件。
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const STEP_MS = 200;
const DIRS = [[0, 1], [1, 0], [0, -1], [-1, 0]];

// 外面加一圈空位：b 是一维数组（0 空，-1 看不清，其余是字母的编号），宽 W、高 H。
function padded(blocks) {
  const R = blocks.length;
  const C = blocks[0].length;
  const W = C + 2;
  const H = R + 2;
  const b = new Int32Array(W * H);
  const ids = new Map();
  for (let r = 0; r < R; r += 1) {
    for (let c = 0; c < C; c += 1) {
      const v = blocks[r][c];
      let x = 0;
      if (v === "?") x = -1;
      else if (v !== null && v !== undefined && v !== "") {
        if (!ids.has(v)) ids.set(v, ids.size + 1);
        x = ids.get(v);
      }
      b[(r + 1) * W + c + 1] = x;
    }
  }
  return { b, W, H };
}

// 从 a 出发不超过三段直线碰到的块：一样的记进 out（only 为真时只要排在 a 后面的，免得一对算两次）；hits 给了的话碰到的块都记进去。
function partners(b, W, H, a, seg, out, { want = b[a], only = true, hits = null } = {}) {
  seg.fill(9);
  let front = [a];
  seg[a] = 0;
  for (let s = 1; s <= 3 && front.length; s += 1) {
    const next = [];
    for (const p of front) {
      const pr = (p / W) | 0;
      const pc = p - pr * W;
      for (const [dr, dc] of DIRS) {
        let r = pr + dr;
        let c = pc + dc;
        while (r >= 0 && r < H && c >= 0 && c < W) {
          const q = r * W + c;
          if (b[q] !== 0) {
            if (hits && b[q] > 0) hits.add(q);
            if (b[q] === want && q !== a && (!only || q > a) && !out.includes(q)) out.push(q);
            break;
          }
          if (seg[q] > s) { seg[q] = s; next.push(q); }
          r += dr;
          c += dc;
        }
      }
    }
    front = next;
  }
}

/** 现在能消的所有对 [[a, b]]。 */
export function pairs(b, W, H) {
  const seg = new Uint8Array(W * H);
  const all = [];
  for (let a = 0; a < b.length; a += 1) {
    if (b[a] <= 0) continue;
    const out = [];
    partners(b, W, H, a, seg, out);
    for (const q of out) all.push([a, q]);
  }
  return all;
}

/** 局面 → 下一步那两行。 */
export function step(board, _arg = null, ms = STEP_MS) {
  if (!board?.seen) return "fail 这一轮没读到画面";
  const g = board.blocks;
  // 没有 blocks 不等于消完了（12-19 复审）：剩的块太少时宿主不给，写 fail 让宿主换回看画面的接着做、核对，不写 done。
  if (!Array.isArray(g) || !g.length || !Array.isArray(g[0]) || !g[0].length) return "fail 没读到排成网格的块（剩的块太少时读不出来），消完没有要看画面";
  if (g.some((row) => !Array.isArray(row) || row.length !== g[0].length)) return "fail 块的网格读得不对（每行不一样长）";
  if (g.flat().some((v) => v !== null && v !== undefined && typeof v !== "string")) return "fail 块里有读不懂的东西";
  const { b, W, H } = padded(g);
  if (!b.some((v) => v !== 0)) return "done";
  const now = pairs(b, W, H);
  if (!now.length) return b.some((v) => v > 0) ? "fail 没有能连的了" : "fail 剩下的块都看不清";
  // 往后看一步：消掉这一对之后还能消的对越多越好。消掉只会让路更通，所以只重算从 a、q 三段以内碰得到的块。
  const deadline = Date.now() + ms;
  const N = W * H;
  const seg = new Uint8Array(N);
  const key = (x, y) => (x < y ? x * N + y : y * N + x);
  let pick = now[0];
  let top = -1;
  for (const [a, q] of now) {
    const x = b[a];
    b[a] = 0;
    b[q] = 0;
    const near = new Set();
    partners(b, W, H, a, seg, [], { want: -2, hits: near });
    partners(b, W, H, q, seg, [], { want: -2, hits: near });
    const after = new Set();
    for (const [u, v] of now) if (u !== a && u !== q && v !== a && v !== q) after.add(key(u, v));
    for (const u of near) {
      const out = [];
      partners(b, W, H, u, seg, out, { only: false });
      for (const v of out) after.add(key(u, v));
    }
    b[a] = x;
    b[q] = x;
    if (after.size > top) { top = after.size; pick = [a, q]; }
    if (Date.now() > deadline) break;
  }
  const cell = (p) => `${((p / W) | 0)},${p % W}`;
  return `click 块 ${cell(pick[0])}\nclick 块 ${cell(pick[1])}`;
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

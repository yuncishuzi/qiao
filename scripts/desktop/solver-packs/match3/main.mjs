// 三消的解法（解法包 match3）：交换相邻两块，横或竖连成三个以上一样的就消掉，上面的掉下来。
// 标准输入读宿主的局面 JSON（blocks：铺满的二维数组，字母一样图案一样；「?」看不清、空位 null 都不动它、不算连上），
// 标准输出写两行点击（先点一块、再点旁边那块）。不用参数。只用 node 自带的东西，不读写文件。
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

// 连成三个以上的格子（0 是空或看不清，不算）。
function lines(b, R, C) {
  const hit = new Uint8Array(R * C);
  let bonus = 0;
  for (let r = 0; r < R; r += 1) {
    for (let c = 0; c < C;) {
      const v = b[r * C + c];
      let e = c + 1;
      while (e < C && b[r * C + e] === v) e += 1;
      if (v > 0 && e - c >= 3) {
        for (let k = c; k < e; k += 1) hit[r * C + k] = 1;
        bonus += e - c - 3;
      }
      c = e;
    }
  }
  for (let c = 0; c < C; c += 1) {
    for (let r = 0; r < R;) {
      const v = b[r * C + c];
      let e = r + 1;
      while (e < R && b[e * C + c] === v) e += 1;
      if (v > 0 && e - r >= 3) {
        for (let k = r; k < e; k += 1) hit[k * C + c] = 1;
        bonus += e - r - 3;
      }
      r = e;
    }
  }
  let n = 0;
  for (let i = 0; i < hit.length; i += 1) n += hit[i];
  return { hit, n, bonus };
}

// 消掉、往下掉；上面补进来的不知道是什么，记 0（不算连上）。
function settle(b, R, C, hit) {
  for (let c = 0; c < C; c += 1) {
    let w = R - 1;
    for (let r = R - 1; r >= 0; r -= 1) {
      if (!hit[r * C + c]) { b[w * C + c] = b[r * C + c]; w -= 1; }
    }
    for (; w >= 0; w -= 1) b[w * C + c] = 0;
  }
}

/** 换一下 i、j 之后能消几块（连着掉下来再消的也算，连成四个、五个的多给分）。 */
export function gain(b0, R, C, i, j) {
  const b = b0.slice();
  [b[i], b[j]] = [b[j], b[i]];
  let total = 0;
  for (let round = 0; round < 20; round += 1) {
    const { hit, n, bonus } = lines(b, R, C);
    if (!n) break;
    total += n + 2 * bonus;
    settle(b, R, C, hit);
  }
  return total;
}

/** 局面 → 下一步那两行。 */
export function step(board) {
  if (!board?.seen) return "fail 这一轮没读到画面";
  const g = board.blocks;
  if (!Array.isArray(g) || !g.length || !Array.isArray(g[0]) || g[0].length < 3) return "fail 没读到排成网格的块";
  const R = g.length;
  const C = g[0].length;
  if (g.some((row) => !Array.isArray(row) || row.length !== C)) return "fail 块的网格读得不对（每行不一样长）";
  const ids = new Map();
  const b = new Int32Array(R * C);
  let known = 0;
  for (let r = 0; r < R; r += 1) {
    for (let c = 0; c < C; c += 1) {
      const v = g[r][c];
      if (v === null || v === undefined || v === "" || v === "?") continue;
      if (typeof v !== "string") return "fail 块里有读不懂的东西";
      if (!ids.has(v)) ids.set(v, ids.size + 1);
      b[r * C + c] = ids.get(v);
      known += 1;
    }
  }
  if (known < (R * C) / 2) return "fail 块读得太少（一半以上是空或看不清）";
  // 每个能消的交换打分：消得多的好，一样多的选靠下的（下面消了上面掉下来，容易接着消）。
  let pick = null;
  let top = 0;
  for (let i = 0; i < R * C; i += 1) {
    if (!b[i]) continue;
    for (const j of [i + 1, i + C]) {
      if ((j === i + 1 && (i + 1) % C === 0) || j >= R * C || !b[j] || b[i] === b[j]) continue;
      const n = gain(b, R, C, i, j);
      if (!n) continue;
      const v = n + (Math.floor(j / C) + 1) / (R + 1);
      if (v > top) { top = v; pick = [i, j]; }
    }
  }
  if (!pick) return "fail 没有能消的了";
  const cell = (p) => `${Math.floor(p / C) + 1},${(p % C) + 1}`;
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

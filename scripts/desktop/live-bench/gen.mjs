#!/usr/bin/env node
// 造回放素材：程序画的帧序列（不录屏幕），每段一个目录：
//   000.png …、index.json（[{f, t}]，t 毫秒）、truth.json（每帧的正确答案）、meta.json（相当于开局校准的结果：
//   grid 的框、行列、各类代表色、tol；要看的 areas）。
// 用法：node gen.mjs <输出目录>（默认 /Volumes/Work/tmp/live-1219/rec）。sharp 从 node 自带的模块里找（和桌面插件一样）。
// 图案、配色都是这里随手定的，只为量认法：格子棋盘上一条会走会长的链、一片会被打掉的块、一个窗口里的进度条和弹窗。

import { createRequire } from "node:module";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Canvas, mix, rng } from "./draw.mjs";

const sharp = createRequire(process.execPath)("sharp");
const OUT = process.argv[2] || "/Volumes/Work/tmp/live-1219/rec";

/** 帧时间：interval 毫秒一帧，jitter 毫秒上下抖（单调增）。 */
function frameTimes(n, interval, jitter, rand) {
  const ts = [];
  for (let i = 0; i < n; i++) {
    const t = i * interval + (jitter ? (rand() * 2 - 1) * jitter : 0);
    ts.push(Math.round(Math.max(t, i ? ts[i - 1] + 1 : 0) * 10) / 10);
  }
  return ts;
}

/** 存一帧：可先按 2 倍画再缩成 1 倍，可存成有损再读回（压缩噪点）。 */
async function saveFrame(cv, path, { scale = 1, jpeg = 0 }) {
  let img = sharp(cv.pix, { raw: { width: cv.w, height: cv.h, channels: 3 } });
  if (scale !== 1) {
    const { data, info } = await img
      .resize(Math.round(cv.w / scale), Math.round(cv.h / scale), { kernel: "lanczos3" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    img = sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } });
  }
  if (jpeg) {
    const buf = await img.jpeg({ quality: jpeg, chromaSubsampling: "4:2:0" }).toBuffer();
    img = sharp(buf);
  }
  await img.png({ compressionLevel: 1 }).toFile(path);
}

async function writeSeg(name, frames, truth, meta, opts) {
  const dir = join(OUT, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const index = [];
  for (let i = 0; i < frames.length; i++) {
    const f = `${String(i).padStart(3, "0")}.png`;
    await saveFrame(frames[i].cv, join(dir, f), opts);
    index.push({ f, t: frames[i].t });
  }
  writeFileSync(join(dir, "index.json"), JSON.stringify(index));
  writeFileSync(join(dir, "truth.json"), JSON.stringify(truth));
  writeFileSync(join(dir, "meta.json"), JSON.stringify({ name, ...meta, effects: opts }, null, 1));
  console.log(`${name}: ${frames.length} 帧`);
}

// ── 格子上的链（会走、吃到点会变长） ──

const DIRS = [[0, 1], [1, 0], [0, -1], [-1, 0]];

/** 走 steps 步：每一步的蛇身（头在前）和点的位置。吃到点那一步尾巴不动。 */
// mode：food 朝点走；wall 贴着边走（绕大圈）；tail 追着自己的尾巴走（头常常走进刚空出来的尾格）。
function simChain({ rows, cols, steps, rand, len = 4, mode = "food" }) {
  // 起始的链：短的是一条横线；长的来回折成几行（头在右上，朝右）
  const w = Math.min(len, Math.floor(cols / 2)), r0 = Math.floor(rows / 2) - Math.floor(len / w / 2), x0 = Math.floor(cols / 4);
  let body = [];
  for (let i = 0; i < len; i++) {
    const row = Math.floor(i / w), k = i % w;
    body.push([r0 + row, row % 2 === 0 ? x0 + w - 1 - k : x0 + k]);
  }
  let dir = 0;
  const key = (p) => p[0] * cols + p[1];
  const placeFood = () => {
    const [hr, hc] = body[0];
    const occ = new Set(body.map(key));
    for (let tries = 0; tries < 500; tries++) {
      const r = Math.floor(rand() * rows), c = Math.floor(rand() * cols);
      const dist = Math.abs(r - hr) + Math.abs(c - hc);
      if (!occ.has(r * cols + c) && dist >= 3 && dist <= 7 && r !== hr) return [r, c];
    }
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (!occ.has(r * cols + c)) return [r, c];
    return null;
  };
  let food = placeFood();
  const states = [{ body: body.map((p) => [...p]), food: food && [...food] }];
  const space = (start, blocked) => {
    // 从 start 能走到几格（看会不会把自己堵死）
    const seen = new Set([key(start)]);
    const q = [start];
    while (q.length && seen.size < 400) {
      const [r, c] = q.pop();
      for (const [dr, dc] of DIRS) {
        const n = [r + dr, c + dc];
        if (n[0] < 0 || n[1] < 0 || n[0] >= rows || n[1] >= cols || blocked.has(key(n)) || seen.has(key(n))) continue;
        seen.add(key(n));
        q.push(n);
      }
    }
    return seen.size;
  };
  for (let s = 0; s < steps; s++) {
    const [hr, hc] = body[0];
    let best = null;
    for (let d = 0; d < 4; d++) {
      if (d === (dir + 2) % 4) continue;
      const n = [hr + DIRS[d][0], hc + DIRS[d][1]];
      if (n[0] < 0 || n[1] < 0 || n[0] >= rows || n[1] >= cols) continue;
      const eats = food && n[0] === food[0] && n[1] === food[1];
      const after = eats ? body : body.slice(0, -1);
      const blocked = new Set(after.map(key));
      if (blocked.has(key(n))) continue;
      blocked.add(key(n));
      const room = space(n, blocked);
      const fd = food ? Math.abs(n[0] - food[0]) + Math.abs(n[1] - food[1]) : 0;
      const walls = [n[0] === 0, n[1] === 0, n[0] === rows - 1, n[1] === cols - 1].filter(Boolean).length;
      const tail = body.at(-1), td = Math.abs(n[0] - tail[0]) + Math.abs(n[1] - tail[1]);
      const aim = mode === "tail" ? td * 2 : mode === "wall" ? fd * 0.2 - walls * 3 : fd;
      const score = (room < body.length + 4 ? 1000 : 0) + aim + (d === dir ? -0.3 : 0) + rand() * 0.5;
      if (!best || score < best.score) best = { d, n, eats, score };
    }
    if (!best) throw new Error("链被堵死了，换个种子");
    dir = best.d;
    body = [best.n, ...(best.eats ? body : body.slice(0, -1))];
    if (best.eats) food = placeFood();
    states.push({ body: body.map((p) => [...p]), food: food && [...food], ate: best.eats });
  }
  return states;
}

function chainSeg(o) {
  const rand = rng(o.seed);
  const n = o.frames + (o.drops || 0) * 3;
  const ts = frameTimes(n, o.interval, o.jitter, rand);
  const tStart = -rand() * o.speed; // 第一步落在第 0 帧之后 0～speed 毫秒
  const moveCount = Math.ceil((ts[n - 1] - tStart) / o.speed) + 1;
  const states = simChain({ rows: o.rows, cols: o.cols, steps: moveCount, rand, len: o.len || 4, mode: o.mode });
  // 这一步头走进了上一步刚空出来的尾格
  const intoTail = (k) => k > 0 && states[k].body[0][0] === states[k - 1].body.at(-1)[0] && states[k].body[0][1] === states[k - 1].body.at(-1)[1];
  const stepAt = (t) => Math.max(0, Math.floor((t - tStart) / o.speed));
  // 掉帧：挑几处连着去掉帧，让前后两帧之间链正好走了两格。
  const keep = ts.map(() => true);
  let dropped = 0;
  for (let i = 8; i < n - 6 && dropped < (o.drops || 0); i++) {
    for (let m = 1; m <= 3; m++) {
      const a = stepAt(ts[i - 1]), b = stepAt(ts[i + m]);
      if (b - a === 2 && (!o.dropIntoTail || intoTail(a + 1) || intoTail(b))) {
        for (let k = i; k < i + m; k++) keep[k] = false;
        dropped++;
        i += m + 8;
        break;
      }
    }
  }
  const kept = ts.filter((_, i) => keep[i]).slice(0, o.frames);
  const S = o.scale || 1, cell = o.cell * S;
  const pad = 20 * S, top = 30 * S;
  const bw = o.cols * cell, bh = o.rows * cell;
  const W = bw + pad * 2, H = bh + pad + top;
  const frames = [], truthFrames = [];
  for (const t of kept) {
    const st = states[stepAt(t)];
    const cv = new Canvas(W, H, o.bg);
    // 上面一条：几块不会变的「标签」、一块随长度变宽的「分数条」（格子外的变化）
    cv.rect(pad, 8 * S, 60 * S, 12 * S, mix(o.bg, [128, 128, 128], 0.4));
    cv.rect(W - pad - 4 * S * st.body.length, 8 * S, 4 * S * st.body.length, 12 * S, o.food);
    cv.rect(pad, top, bw, bh, o.board);
    if (o.lines) {
      const lw = o.lines * S;
      for (let i = 0; i <= o.rows; i++) cv.rect(pad, top + i * cell - (i === o.rows ? lw : 0), bw, lw, o.lineColor);
      for (let j = 0; j <= o.cols; j++) cv.rect(pad + j * cell - (j === o.cols ? lw : 0), top, lw, bh, o.lineColor);
    }
    const gap = (o.gap || 0) * S;
    const cellBox = (r, c) => [pad + c * cell + gap, top + r * cell + gap, cell - 2 * gap, cell - 2 * gap];
    if (o.emptyCell) for (let r = 0; r < o.rows; r++) for (let c = 0; c < o.cols; c++) {
      const [x, y, w, h] = cellBox(r, c);
      cv.roundRect(x, y, w, h, 2 * S, o.emptyCell);
    }
    if (st.food) {
      const [x, y, w, h] = cellBox(st.food[0], st.food[1]);
      if (o.foodShape === "circle") cv.circle(x + w / 2, y + h / 2, cell * (o.foodR || 0.4), o.food);
      else cv.roundRect(x + w * 0.08, y + h * 0.08, w * 0.84, h * 0.84, 3 * S, o.food);
    }
    // 平滑移动：头那格只画出走进去的 u 那一截，刚空出来的尾巴那格还剩 1 - u 一截（逻辑上已经走了一格）
    const k = stepAt(t), u = (t - tStart) / o.speed - k;
    const part = ([r, c], [fr, fc], frac, col) => {
      // 从挨着 (fr, fc) 的那条边起，画 frac 那么长
      const [x, y, w, h] = cellBox(r, c);
      if (fc < c) cv.rect(x, y, w * frac, h, col);
      else if (fc > c) cv.rect(x + w * (1 - frac), y, w * frac, h, col);
      else if (fr < r) cv.rect(x, y, w, h * frac, col);
      else cv.rect(x, y + h * (1 - frac), w, h * frac, col);
    };
    if (o.smooth && k > 0) {
      const prev = states[k - 1];
      const vac = prev.body.at(-1);
      if (!st.body.some((p) => p[0] === vac[0] && p[1] === vac[1])) part(vac, st.body.at(-1), 1 - u, o.snake);
    }
    st.body.forEach(([r, c], k) => {
      const col = k === 0 && o.head ? o.head : o.snake2 ? mix(o.snake, o.snake2, k / Math.max(1, st.body.length - 1)) : o.snake;
      const [x, y, w, h] = cellBox(r, c);
      if (o.smooth && k === 0 && st.body.length > 1) return part([r, c], st.body[1], u, col);
      if (o.gap) cv.roundRect(x, y, w, h, 3 * S, col);
      else cv.rect(x + (o.lines ? o.lines * S : 0), y + (o.lines ? o.lines * S : 0), w - (o.lines ? o.lines * S : 0), h - (o.lines ? o.lines * S : 0), col);
    });
    frames.push({ cv, t });
    const grid = [];
    for (let r = 0; r < o.rows; r++) {
      let s = "";
      for (let c = 0; c < o.cols; c++) s += ".";
      grid.push(s.split(""));
    }
    if (st.food) grid[st.food[0]][st.food[1]] = "F";
    st.body.forEach(([r, c], k) => (grid[r][c] = k === 0 && o.head ? "H" : "S"));
    // 平滑移动时画面上的链比逻辑上晚半步：bodyPrev 是上一步的链（bench 用来区分「落后半步」和真串错）
    truthFrames.push({ t, step: stepAt(t), grid: grid.map((r) => r.join("")), body: st.body, ...(o.smooth && stepAt(t) > 0 ? { bodyPrev: states[stepAt(t) - 1].body } : {}) });
  }
  const moves = [];
  for (let k = 1; k <= stepAt(kept.at(-1)); k++) moves.push(Math.round((tStart + k * o.speed) * 10) / 10);
  const classes = [
    { k: ".", rgb: o.emptyCell || o.board },
    { k: "S", rgb: o.snake2 ? mix(o.snake, o.snake2, 0.5) : o.snake },
    { k: "F", rgb: o.food },
  ];
  if (o.head) classes.push({ k: "H", rgb: o.head });
  const meta = {
    kind: "chain",
    grid: { b: [pad / S, top / S, bw / S, bh / S], rows: o.rows, cols: o.cols, classes, tol: o.tol || 60 },
    areas: [{ name: "board", b: [pad / S, top / S, bw / S, bh / S] }, { name: "score", b: [W / S - pad / S - 160, 8, 160, 12] }],
    speed: o.speed, interval: o.interval, jitter: o.jitter || 0, drops: dropped, smooth: !!o.smooth,
  };
  const truth = { kind: "chain", rows: o.rows, cols: o.cols, speed: o.speed, moves, frames: truthFrames, dropAt: kept.map((t, i) => i).filter((i) => i && truthFrames[i].step - truthFrames[i - 1].step >= 2) };
  return { frames, truth, meta, opts: { scale: S, jpeg: o.jpeg || 0 } };
}

const CHAINS = [
  // 带格线，深底，等间隔帧
  { name: "chain-a", seed: 11, rows: 20, cols: 20, cell: 20, lines: 1, lineColor: [44, 48, 58], bg: [16, 17, 20], board: [26, 28, 34], snake: [86, 196, 120], food: [232, 76, 64], foodShape: "circle", speed: 150, interval: 33.3, frames: 64 },
  // 格子之间没有缝，浅底，帧间隔抖动
  { name: "chain-b", seed: 22, rows: 30, cols: 40, cell: 12, bg: [210, 206, 196], board: [238, 236, 228], snake: [40, 92, 200], food: [240, 150, 24], speed: 100, interval: 25, jitter: 5, frames: 64 },
  // 每格一块圆角方块（块之间露底），链身颜色由亮到暗，头另一种颜色，有损压缩
  { name: "chain-c", seed: 33, rows: 24, cols: 30, cell: 16, gap: 1, bg: [14, 24, 32], board: [14, 24, 32], emptyCell: [30, 46, 60], snake: [250, 204, 70], snake2: [196, 150, 36], head: [250, 250, 236], food: [236, 80, 150], foodShape: "circle", foodR: 0.36, speed: 120, interval: 33.3, jpeg: 55, frames: 64 },
  // 2 倍画再缩成 1 倍，带格线，抖动
  { name: "chain-d", seed: 44, rows: 18, cols: 24, cell: 16, scale: 2, lines: 1, lineColor: [58, 40, 74], bg: [24, 16, 30], board: [36, 24, 46], snake: [222, 100, 182], food: [120, 222, 240], foodShape: "circle", speed: 180, interval: 33.3, jitter: 5, frames: 64 },
  // 掉帧：有几处前后两帧之间链走了两格
  { name: "chain-e", seed: 55, rows: 20, cols: 20, cell: 18, bg: [20, 20, 20], board: [40, 40, 44], snake: [150, 220, 60], food: [250, 220, 80], speed: 100, interval: 50, jitter: 5, drops: 5, frames: 64 },
  // 小格子（10 像素）、带格线、慢
  { name: "chain-f", seed: 66, rows: 32, cols: 32, cell: 10, lines: 1, lineColor: [210, 214, 220], bg: [250, 250, 250], board: [244, 246, 248], snake: [30, 150, 140], food: [210, 60, 60], foodShape: "circle", foodR: 0.38, speed: 200, interval: 40, frames: 64 },
  // 最难：2 倍缩 1 倍后一格只有 7 像素，有损压缩、抖动、掉帧、链身渐变、没有缝
  { name: "chain-g", seed: 77, rows: 30, cols: 40, cell: 7, scale: 2, bg: [8, 10, 18], board: [18, 22, 36], snake: [100, 180, 255], snake2: [60, 120, 200], food: [255, 120, 60], speed: 120, interval: 33.3, jitter: 5, drops: 4, jpeg: 65, frames: 64 },
  // 平滑移动：头尾在格子之间滑（逻辑上一步一格，画面上一帧挪一点）；truth 按逻辑上的格
  // 长链（起始 24 格，折成几行）贴着边绕大圈
  { name: "chain-i", seed: 99, rows: 24, cols: 30, cell: 14, len: 24, mode: "wall", lines: 1, lineColor: [40, 44, 50], bg: [18, 18, 22], board: [28, 30, 36], snake: [120, 210, 230], food: [250, 170, 60], foodShape: "circle", speed: 100, interval: 50, jitter: 5, frames: 64 },
  // 追着自己的尾巴绕圈，掉帧正好落在头走进刚空出来的尾格的时候
  { name: "chain-j", seed: 111, rows: 16, cols: 16, cell: 20, len: 10, mode: "tail", bg: [24, 20, 16], board: [40, 34, 28], snake: [230, 200, 120], food: [120, 200, 250], speed: 100, interval: 50, drops: 5, dropIntoTail: true, frames: 64 },
  { name: "chain-h", seed: 88, rows: 20, cols: 24, cell: 18, smooth: true, bg: [30, 30, 36], board: [44, 46, 54], snake: [240, 240, 240], food: [255, 90, 90], foodShape: "circle", speed: 160, interval: 25, frames: 64 },
];

// ── 打块：一个球、一块挡板、一片块 ──

function blocksSeg(o) {
  const rand = rng(o.seed);
  const S = o.scale || 1;
  const W = 360, H = 280;
  const bricks = [];
  const bx0 = 24, by0 = 44, bwid = 36, bht = 12, gx = 3, gy = 4;
  for (let r = 0; r < 5; r++) for (let c = 0; c < 8; c++) bricks.push({ x: bx0 + c * (bwid + gx), y: by0 + r * (bht + gy), w: bwid, h: bht, row: r, alive: true });
  const field = [bx0, by0, 8 * (bwid + gx) - gx, 5 * (bht + gy) - gy];
  const ts = frameTimes(o.frames, o.interval, o.jitter, rand);
  let ball = { x: 180 + rand() * 40, y: 200, vx: o.v * (rand() < 0.5 ? -0.6 : 0.6), vy: -o.v * 0.8, r: 5 };
  let pad = { x: 150, y: 250, w: 56, h: 8 };
  const frames = [], tf = [];
  let now = 0;
  const removedAt = [];
  for (const t of ts) {
    for (; now < t; now++) {
      ball.x += ball.vx;
      ball.y += ball.vy;
      if (ball.x < ball.r || ball.x > W - ball.r) ball.vx = -ball.vx;
      if (ball.y < 30 + ball.r) ball.vy = Math.abs(ball.vy);
      if (ball.y > pad.y - ball.r && ball.y < pad.y + 4 && ball.x > pad.x - 4 && ball.x < pad.x + pad.w + 4 && ball.vy > 0) ball.vy = -ball.vy;
      if (ball.y > H) ball = { ...ball, y: 200, vy: -Math.abs(ball.vy) };
      for (const b of bricks) {
        if (!b.alive) continue;
        const nx = Math.max(b.x, Math.min(ball.x, b.x + b.w)), ny = Math.max(b.y, Math.min(ball.y, b.y + b.h));
        if ((nx - ball.x) ** 2 + (ny - ball.y) ** 2 <= ball.r * ball.r) {
          b.alive = false;
          removedAt.push(now);
          ball.vy = -ball.vy;
          break;
        }
      }
      const target = ball.x - pad.w / 2;
      pad.x += Math.max(-0.3, Math.min(0.3, target - pad.x));
      pad.x = Math.max(0, Math.min(W - pad.w, pad.x));
    }
    const cv = new Canvas(W * S, H * S, o.bg);
    cv.rect(0, 0, W * S, 26 * S, mix(o.bg, [255, 255, 255], 0.08));
    cv.rect(10 * S, 8 * S, 40 * S, 10 * S, mix(o.bg, [255, 255, 255], 0.3));
    for (const b of bricks) if (b.alive) cv.roundRect(b.x * S, b.y * S, b.w * S, b.h * S, 2 * S, o.rowColors[b.row]);
    cv.roundRect(pad.x * S, pad.y * S, pad.w * S, pad.h * S, 4 * S, o.pad);
    cv.circle(ball.x * S, ball.y * S, ball.r * S, o.ball);
    frames.push({ cv, t });
    tf.push({ t, ball: [ball.x, ball.y].map((v) => Math.round(v * 10) / 10), paddle: [Math.round(pad.x * 10) / 10, pad.y, pad.w], bricks: bricks.filter((b) => b.alive).length, ballInField: ball.x + ball.r > field[0] && ball.x - ball.r < field[0] + field[2] && ball.y + ball.r > field[1] && ball.y - ball.r < field[1] + field[3] });
  }
  const meta = {
    kind: "blocks",
    areas: [{ name: "bricks", b: field }, { name: "paddle", b: [0, 244, W, 20] }, { name: "all", b: [0, 0, W, H] }],
    interval: o.interval, brickArea: bwid * bht, fieldArea: field[2] * field[3],
  };
  return { frames, truth: { kind: "blocks", frames: tf, removedAt }, meta, opts: { scale: S, jpeg: o.jpeg || 0 } };
}

const BLOCKS = [
  { name: "blocks-a", seed: 101, frames: 60, interval: 16.7, v: 0.42, bg: [22, 24, 38], pad: [230, 230, 240], ball: [255, 255, 255], rowColors: [[240, 90, 90], [240, 160, 70], [230, 210, 80], [100, 200, 110], [80, 150, 240]] },
  { name: "blocks-b", seed: 202, frames: 60, interval: 33.3, v: 0.36, jitter: 5, jpeg: 60, bg: [240, 236, 226], pad: [60, 60, 70], ball: [200, 40, 60], rowColors: [[60, 100, 180], [60, 140, 160], [70, 160, 110], [150, 170, 70], [190, 140, 60]] },
  { name: "blocks-c", seed: 303, frames: 60, interval: 25, v: 0.4, scale: 2, bg: [10, 30, 30], pad: [250, 200, 90], ball: [250, 250, 200], rowColors: [[180, 80, 220], [150, 90, 230], [120, 100, 240], [90, 120, 240], [60, 140, 240]] },
];

// ── 窗口：进度条、弹窗、整页切换、只有光标在闪 ──

const PANEL = { W: 480, H: 320, bar: [40, 230, 400, 10], dialog: [120, 80, 240, 140], field: [40, 120, 400, 32] };

function drawPanel(cv, S, { scene = 0, progress = 0, dialog = 0, caret = false, theme }) {
  const th = theme;
  const R = (x, y, w, h, c, a) => cv.rect(x * S, y * S, w * S, h * S, c, a);
  if (scene === 0) {
    R(0, 0, PANEL.W, 28, th.title);
    R(12, 9, 10, 10, th.dot);
    R(28, 9, 10, 10, th.dot);
    R(0, 28, PANEL.W, PANEL.H - 28, th.body);
    for (let i = 0; i < 3; i++) R(40, 52 + i * 18, [300, 360, 220][i], 8, th.text);
    R(...PANEL.field, th.fieldBorder);
    R(PANEL.field[0] + 1, PANEL.field[1] + 1, PANEL.field[2] - 2, PANEL.field[3] - 2, th.field);
    R(PANEL.field[0] + 10, PANEL.field[1] + 12, 120, 8, th.text);
    if (caret) R(PANEL.field[0] + 136, PANEL.field[1] + 8, 2, 16, th.caret);
    R(40, 200, 140, 8, th.text);
    R(...PANEL.bar, th.track);
    if (progress > 0) cv.roundRect(PANEL.bar[0] * S, PANEL.bar[1] * S, PANEL.bar[2] * progress * S, PANEL.bar[3] * S, 3 * S, th.fill);
    R(360, 270, 80, 26, th.button);
  } else {
    // 另一页：深色，左边一栏、右边几块卡片
    R(0, 0, PANEL.W, PANEL.H, [28, 30, 36]);
    R(0, 0, 120, PANEL.H, [38, 40, 48]);
    for (let i = 0; i < 6; i++) R(16, 40 + i * 28, 80, 10, [90, 94, 104]);
    for (let i = 0; i < 4; i++) cv.roundRect((140 + (i % 2) * 165) * S, (40 + Math.floor(i / 2) * 130) * S, 150 * S, 110 * S, 8 * S, [52, 56, 66]);
  }
  if (dialog > 0) {
    const [x, y, w, h] = PANEL.dialog;
    cv.roundRect((x + 3) * S, (y + 4) * S, w * S, h * S, 10 * S, [0, 0, 0], 0.18 * dialog);
    cv.roundRect(x * S, y * S, w * S, h * S, 10 * S, th.dialog, dialog);
    R(x + 20, y + 24, 160, 10, th.text, dialog);
    R(x + 20, y + 46, 200, 8, th.text, dialog * 0.6);
    cv.roundRect((x + w - 100) * S, (y + h - 44) * S, 80 * S, 28 * S, 6 * S, th.fill, dialog);
  }
}

const LIGHT = { title: [232, 234, 238], dot: [200, 204, 210], body: [248, 249, 251], text: [160, 166, 176], field: [255, 255, 255], fieldBorder: [210, 214, 222], caret: [30, 30, 30], track: [226, 229, 235], fill: [64, 132, 240], button: [220, 224, 230], dialog: [255, 255, 255] };
const DARKISH = { title: [44, 46, 52], dot: [80, 84, 92], body: [34, 36, 42], text: [110, 116, 128], field: [26, 28, 32], fieldBorder: [70, 74, 84], caret: [230, 230, 230], track: [56, 60, 70], fill: [90, 200, 140], button: [64, 68, 78], dialog: [52, 56, 64] };

function panelSeg(o) {
  const rand = rng(o.seed);
  const S = o.scale || 1;
  const ts = frameTimes(o.frames, o.interval, o.jitter, rand);
  const frames = [], tf = [];
  ts.forEach((t, i) => {
    const st = o.state(i, t);
    const cv = new Canvas(PANEL.W * S, PANEL.H * S, [0, 0, 0]);
    drawPanel(cv, S, { ...st, theme: o.theme });
    frames.push({ cv, t });
    tf.push({ t, progress: Math.round((st.progress || 0) * 1000) / 1000, dialog: (st.dialog || 0) > 0, scene: st.scene || 0, caret: !!st.caret });
  });
  const meta = {
    kind: "panel", event: o.event,
    areas: [{ name: "bar", b: PANEL.bar }, { name: "dialog", b: PANEL.dialog }, { name: "field", b: PANEL.field }, { name: "all", b: [0, 0, PANEL.W, PANEL.H] }],
    interval: o.interval,
  };
  return { frames, truth: { kind: "panel", event: o.event, frames: tf }, meta, opts: { scale: S, jpeg: o.jpeg || 0 } };
}

// 进度：前面停着，中间快慢不匀地走，到满以后停住。
const ease = (u) => Math.min(1, Math.max(0, u + 0.06 * Math.sin(u * 9)));
const PANELS = [
  { name: "panel-progress", event: "progress", seed: 401, frames: 64, interval: 33.3, theme: LIGHT, state: (i) => ({ progress: i < 6 ? 0 : i >= 50 ? 1 : ease((i - 6) / 44) }) },
  { name: "panel-dialog", event: "dialog", seed: 402, frames: 64, interval: 33.3, jitter: 5, jpeg: 70, theme: LIGHT, state: (i) => ({ progress: 0.1 + i * 0.004, dialog: i < 30 ? 0 : Math.min(1, (i - 29) / 3) }) },
  { name: "panel-switch", event: "switch", seed: 403, frames: 64, interval: 33.3, scale: 2, theme: DARKISH, state: (i) => ({ scene: i < 35 ? 0 : 1, progress: 0.4 }) },
  { name: "panel-blink", event: "blink", seed: 404, frames: 96, interval: 33.3, jitter: 5, jpeg: 75, theme: LIGHT, state: (i, t) => ({ progress: 0.3, caret: Math.floor(t / 530) % 2 === 0 }) },
];

mkdirSync(OUT, { recursive: true });
for (const o of CHAINS) {
  const s = chainSeg(o);
  await writeSeg(o.name, s.frames, s.truth, s.meta, s.opts);
}
for (const o of BLOCKS) {
  const s = blocksSeg(o);
  await writeSeg(o.name, s.frames, s.truth, s.meta, s.opts);
}
for (const o of PANELS) {
  const s = panelSeg(o);
  await writeSeg(o.name, s.frames, s.truth, s.meta, s.opts);
}

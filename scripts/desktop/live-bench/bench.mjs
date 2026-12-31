#!/usr/bin/env node
// 回放 bench：用 qiao-see 的 live op 回放 gen.mjs 造的每段素材，和 truth.json 对比。
// 量：每帧耗时（cap 读图解码、ms 认）、格子认得准不准、链串对没有、节拍准不准、区域变化延了几帧 / 有没有误报。
// 用法：node bench.mjs [--rec 素材目录] [--bin qiao-see] [--runs 3] [--out 结果目录]
//   不给 --bin 就在 cmd/qiao-see 里 go build 一个到结果目录。结果写 results.json 和 bench.md。

import { execFileSync, spawn } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chainTracker, tempoEstimator } from "./chain.mjs";

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const REC = arg("rec", "/Volumes/Work/tmp/live-1219/rec");
const OUT = arg("out", dirname(REC));
const RUNS = Number(arg("runs", 3));
mkdirSync(OUT, { recursive: true });
let BIN = arg("bin");
if (!BIN) {
  BIN = join(OUT, "qiao-see-bench");
  const src = join(dirname(fileURLToPath(import.meta.url)), "../../../cmd/qiao-see");
  execFileSync("go", ["build", "-o", BIN, "."], { cwd: src, stdio: "inherit" });
}

// 门槛（区域变化，都是「变了的像素占几成」；一个像素三个通道有一个差超过 32 才算变）
const TH = {
  small: 0.02, // 「动了」：闪光标、压缩噪点要在这以下
  big: 0.1, // 「大变」：弹窗出来、整页换了（浅色窗口上的白弹窗只变两成多，见报告）
  barStart: 0.01, // 进度条开始走：条上 dp
  barFull: 0.999, // 进度条满了：条上 d（另一种：d ≥ 0.95 且连着两帧 dp 是 0，见 judgePanel）
};

// ── 跑 qiao-see ──

const proc = spawn(BIN, ["-tiles"], { stdio: ["pipe", "pipe", "inherit"] });
const waiting = new Map();
createInterface({ input: proc.stdout }).on("line", (line) => {
  const m = JSON.parse(line);
  const w = waiting.get(JSON.stringify(m.id));
  if (!w) return;
  if ("ok" in m) {
    waiting.delete(JSON.stringify(m.id));
    m.ok ? w.resolve({ frames: w.frames, end: m }) : w.reject(new Error(m.error));
  } else w.frames.push(m);
});
let nextId = 1;
function live(req) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(JSON.stringify(id), { frames: [], resolve, reject });
    proc.stdin.write(JSON.stringify({ id, op: "live", ...req }) + "\n");
  });
}

// ── 统计小工具 ──

const pct = (v, p) => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
};
const stat = (v) => ({ p50: pct(v, 0.5), p99: pct(v, 0.99), max: v.length ? Math.max(...v) : null, n: v.length });
const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
const pc = (a, b) => (b ? Math.round((a / b) * 10000) / 100 : null);

// ── 各类素材怎么比 ──

/** 每帧行按 t 对上正确答案（跳过的帧、掉的帧不会错位）；对不上就报错。每项多一个 idx：在 truth.frames 里第几个。 */
function align(frames, truth) {
  const byT = new Map(truth.frames.map((f, idx) => [f.t, { ...f, idx }]));
  return frames.map((f) => {
    const t = byT.get(f.t);
    if (!t) throw new Error(`t=${f.t} 的帧在 truth 里没有`);
    return t;
  });
}

function judgeChain(seg, frames, truth, meta) {
  const T = align(frames, truth);
  const nCells = meta.grid.rows * meta.grid.cols;
  let right = 0, unk = 0, allRight = 0;
  const wrongKinds = {};
  frames.forEach((f, i) => {
    const want = T[i].grid;
    let ok = 0;
    f.grid.rows.forEach((row, r) => {
      for (let c = 0; c < row.length; c++) {
        if (row[c] === want[r][c]) ok++;
        else if (row[c] === "?") unk++;
        else wrongKinds[`${want[r][c]}→${row[c]}`] = (wrongKinds[`${want[r][c]}→${row[c]}`] || 0) + 1;
      }
    });
    right += ok;
    if (ok === nCells) allRight++;
  });
  const total = nCells * frames.length;
  // 链
  const hasHead = meta.grid.classes.some((c) => c.k === "H");
  const tr = chainTracker({ rows: meta.grid.rows, cols: meta.grid.cols, head: hasHead ? "H" : null });
  const tempo = tempoEstimator();
  const counts = { ok: 0, wrong: 0, unsure: 0, lost: 0, none: 0 };
  let firstWrong = null;
  let lag = 0;
  const before = {}, after = { wrong: 0, unsure: 0, lost: 0, none: 0 };
  const dropFrames = new Set(truth.dropAt.filter((k) => T.some((t) => t.idx === k)));
  let dropOk = 0;
  const curve = []; // 看了几格以后的估计
  frames.forEach((f, i) => {
    const res = tr.feed(f.grid);
    const want = T[i].body.map(([r, c]) => r * meta.grid.cols + c).join(",");
    let kind = res.state;
    if (res.state === "ok" && res.chain.join(",") !== want) kind = "wrong";
    // 平滑移动：画面上还没走到（和上一步的链一样），或者走到一半（头进了新格、尾还没离开旧格，或者反过来），不算错
    const bp = T[i].bodyPrev?.map(([r, c]) => r * meta.grid.cols + c);
    if (kind === "wrong" && bp) {
      const head = T[i].body[0][0] * meta.grid.cols + T[i].body[0][1];
      const halfway = [bp, [head, ...bp], bp.slice(0, -1)].map((b) => b.join(","));
      if (halfway.includes(res.chain.join(","))) {
        kind = "ok";
        lag++;
      }
    }
    counts[kind]++;
    if (kind === "ok" && dropFrames.has(T[i].idx)) dropOk++;
    // 第一次走之前分不出头尾（拿不准是对的），单独数；之后的才算问题
    if (T[i].step === T[0].step) {
      before[kind] = (before[kind] || 0) + 1;
      if (kind === "wrong" && !firstWrong) firstWrong = { frame: i, kind, why: "第一次走之前就串成了另一条链" };
    } else if (kind !== "ok") {
      after[kind]++;
      if (!firstWrong) firstWrong = { frame: i, kind, why: kind === "wrong" ? "串成了另一条链" : res.why };
    }
    // 节拍：链走了几格；拿不准时用「新长出的链格数」
    const steps = res.steps ?? f.grid.diff.filter(([, , a, b]) => "SH".includes(b) && !"SH".includes(a)).length;
    if (steps) {
      tempo.feed(f.t, steps);
      const e = tempo.estimate();
      curve.push({ n: tempo.n, median: e.median, fit: e.fit });
    }
  });
  const est = tempo.estimate();
  const conv = (k) => {
    // 从第几格起误差一直 < 10ms
    let at = null;
    for (let i = curve.length - 1; i >= 0; i--) {
      if (curve[i][k] == null || Math.abs(curve[i][k] - truth.speed) >= 10) break;
      at = curve[i].n;
    }
    return at;
  };
  return {
    cells: { right: pc(right, total), unk: pc(unk, total), framesAllRight: pc(allRight, frames.length), wrongKinds },
    chain: { ...counts, frames: frames.length, okPct: pc(counts.ok, frames.length), beforeFirstMove: before, afterFirstMove: after, drops: dropFrames.size, dropOk, firstWrong, lag },
    tempo: {
      truth: truth.speed, interval: meta.interval, steps: tempo.n,
      median: r3(est.median), medianErr: r3(est.median - truth.speed),
      fit: r3(est.fit), fitErr: r3(est.fit - truth.speed),
      medianConvAt: conv("median"), fitConvAt: conv("fit"),
    },
  };
}

function judgeBlocks(seg, frames, truth, meta) {
  const T = align(frames, truth);
  const removal = [], ballOnly = [], quiet = [];
  frames.forEach((f, i) => {
    if (!i) return;
    const dp = f.areas.bricks.dp;
    const gone = T[i - 1].bricks - T[i].bricks;
    if (gone > 0) removal.push(dp);
    else if (T[i].ballInField || T[i - 1].ballInField) ballOnly.push(dp);
    else quiet.push(dp);
  });
  const last = frames.length - 1;
  const removedFrac = ((T[0].bricks - T[last].bricks) * meta.brickArea) / meta.fieldArea;
  // 门槛：一块砖面积的一半
  const th = (meta.brickArea / meta.fieldArea) * 0.5;
  const hit = removal.filter((d) => d >= th).length, falseHit = ballOnly.filter((d) => d >= th).length + quiet.filter((d) => d >= th).length;
  return {
    removed: T[0].bricks - T[last].bricks,
    dpOnRemoval: stat(removal), dpBallOnly: stat(ballOnly), dpQuiet: stat(quiet),
    dEnd: frames[last].areas.bricks.d, removedFrac: r3(removedFrac),
    brickThreshold: r3(th), hit, miss: removal.length - hit, falseHit,
    paddleMovingFrames: frames.filter((f, i) => i && f.areas.paddle.dp >= TH.small).length,
  };
}

function judgePanel(seg, frames, truth) {
  const T = align(frames, truth);
  const first = (pred) => {
    const i = frames.findIndex(pred);
    return i < 0 ? null : i;
  };
  const truthAt = (pred) => {
    const i = T.findIndex(pred);
    return i < 0 ? null : i;
  };
  const out = { event: truth.event };
  const a = (f, n) => f.areas[n];
  if (truth.event === "progress") {
    const start = truthAt((t) => t.progress > 0), full = truthAt((t) => t.progress >= 1);
    const seenStart = first((f) => a(f, "bar").dp >= TH.barStart), seenFull = first((f) => a(f, "bar").d >= TH.barFull);
    const errs = frames.map((f, i) => Math.abs(a(f, "bar").d - T[i].progress));
    out.start = { truth: start, seen: seenStart, delay: seenStart - start };
    out.full = { truth: full, seen: seenFull, delay: seenFull == null ? null : seenFull - full };
    // 另一种看法：条快满了、连着两帧不再变
    const still = first((f, i) => i >= 2 && a(f, "bar").d >= 0.95 && a(f, "bar").dp === 0 && a(frames[i - 1], "bar").dp === 0);
    out.fullStill = { truth: full, seen: still, delay: still == null ? null : still - full };
    out.dVsProgress = { meanAbs: r3(errs.reduce((s, e) => s + e, 0) / errs.length), max: r3(Math.max(...errs)) };
  } else if (truth.event === "dialog") {
    const on = truthAt((t) => t.dialog);
    const seen = first((f) => a(f, "dialog").d >= TH.big);
    const seenSmall = first((f) => a(f, "dialog").dp >= TH.small);
    out.dialog = { truth: on, seen, delay: seen - on, firstSmall: seenSmall, dAt: frames.slice(on, on + 4).map((f) => a(f, "dialog").d) };
    out.falseBefore = frames.slice(1, on).filter((f) => a(f, "dialog").dp >= TH.small || a(f, "dialog").d >= TH.small).length;
  } else if (truth.event === "switch") {
    const on = truthAt((t) => t.scene === 1);
    const seen = first((f) => a(f, "all").dp >= TH.big);
    out.switch = { truth: on, seen, delay: seen - on, dpAt: a(frames[on], "all").dp };
    out.falseOther = frames.filter((f, i) => i && i !== on && a(f, "all").dp >= TH.small).length;
  } else if (truth.event === "blink") {
    let maxD = 0, maxDp = 0, alarms = 0;
    for (const f of frames.slice(1)) {
      let hit = false;
      for (const v of Object.values(f.areas)) {
        maxD = Math.max(maxD, v.d);
        maxDp = Math.max(maxDp, v.dp);
        if (v.d >= TH.small || v.dp >= TH.small) hit = true;
      }
      if (hit) alarms++;
    }
    const toggles = T.filter((t, i) => i && t.caret !== T[i - 1].caret).length;
    out.blink = { toggles, maxD, maxDp, alarms, fieldDpOnToggle: stat(frames.filter((f, i) => i && T[i].caret !== T[i - 1].caret).map((f) => a(f, "field").dp)) };
  }
  // 静止帧的噪点底（这一帧和上一帧 truth 一样时 all 的 dp）
  const still = frames.filter((f, i) => i && JSON.stringify({ ...T[i], t: 0, idx: 0 }) === JSON.stringify({ ...T[i - 1], t: 0, idx: 0 })).map((f) => a(f, "all").dp);
  out.stillDpAll = stat(still);
  return out;
}

// ── 主流程 ──

const segs = readdirSync(REC).filter((d) => !d.startsWith(".")).sort();
const results = { thresholds: TH, segs: {} };
const timing = { gridCap: [], gridMs: [], areasCap: [], areasMs: [], bothMs: [] };
for (const name of segs) {
  const dir = join(REC, name);
  const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  const truth = JSON.parse(readFileSync(join(dir, "truth.json"), "utf8"));
  const res = { kind: meta.kind, effects: meta.effects };
  let frames;
  if (meta.kind === "chain") {
    // 只认格子：量格子这一项的耗时；跑 RUNS 遍取所有帧
    const ms = [], cap = [];
    for (let k = 0; k < RUNS; k++) {
      const r = await live({ source: { dir }, grid: meta.grid });
      frames = r.frames;
      for (const f of r.frames) {
        ms.push(f.ms);
        cap.push(f.cap);
      }
      res.end = r.end;
    }
    timing.gridMs.push(...ms);
    timing.gridCap.push(...cap);
    res.timing = { cap: stat(cap), ms: stat(ms) };
    Object.assign(res, judgeChain(name, frames, truth, meta));
    const both = await live({ source: { dir }, grid: meta.grid, areas: meta.areas });
    timing.bothMs.push(...both.frames.map((f) => f.ms));
    res.timingGridAndAreas = stat(both.frames.map((f) => f.ms));
    // tol 有多少余量：调小 tol 再认一遍，看对的、? 的各占几成
    res.tolSweep = {};
    for (const tol of [15, 25, 40]) {
      const r = await live({ source: { dir }, grid: { ...meta.grid, tol } });
      const c = judgeChain(name, r.frames, truth, meta).cells;
      res.tolSweep[tol] = { right: c.right, unk: c.unk };
    }
    res.size = { rows: meta.grid.rows, cols: meta.grid.cols, cell: meta.grid.b[2] / meta.grid.cols };
    Object.assign(res, { drops: meta.drops, jitter: meta.jitter, smooth: !!meta.smooth });
  } else {
    const ms = [], cap = [];
    for (let k = 0; k < RUNS; k++) {
      const r = await live({ source: { dir }, areas: meta.areas });
      frames = r.frames;
      for (const f of r.frames) {
        ms.push(f.ms);
        cap.push(f.cap);
      }
      res.end = r.end;
    }
    timing.areasMs.push(...ms);
    timing.areasCap.push(...cap);
    res.timing = { cap: stat(cap), ms: stat(ms) };
    Object.assign(res, meta.kind === "blocks" ? judgeBlocks(name, frames, truth, meta) : judgePanel(name, frames, truth));
  }
  results.segs[name] = res;
  console.error(`${name} 完`);
}
results.timing = Object.fromEntries(Object.entries(timing).map(([k, v]) => [k, stat(v)]));
proc.stdin.end();

writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 1));

// ── 表 ──
const L = [];
const t = (o) => (o ? `${o.p50} / ${o.p99} / ${o.max}` : "-");
L.push("## 耗时（毫秒，p50 / p99 / 最大）", "", "| 段 | 盘 | cap | ms |", "|---|---|---|---|");
for (const [n, r] of Object.entries(results.segs)) L.push(`| ${n} | ${r.size ? `${r.size.cols}×${r.size.rows}，格 ${r.size.cell}` : "-"} | ${t(r.timing.cap)} | ${t(r.timing.ms)} |`);
L.push("", `格子合计：cap ${t(results.timing.gridCap)}，ms ${t(results.timing.gridMs)}；格子+区域一起 ms ${t(results.timing.bothMs)}；只区域：cap ${t(results.timing.areasCap)}，ms ${t(results.timing.areasMs)}`);
L.push("", "## 格子 / 链 / 节拍", "", "| 段 | 效果 | 格对 % | ? % | 整帧全对 % | 认错 | 链准 % | 走之前 错/拿不准 | 走之后 错/拿不准/串不上 | 拿不准 % | 掉帧处串对 | 第一次没串对 | 节拍真值 | 中位数（误差） | 拟合（误差） | 中位数收敛 | 拟合收敛 |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const [n, r] of Object.entries(results.segs)) {
  if (r.kind !== "chain") continue;
  const e = r.effects, ef = [e.scale !== 1 && "2→1 倍", e.jpeg && `有损 q${e.jpeg}`, r.drops && `掉帧 ${r.drops} 处`, r.jitter && "抖 ±5ms", r.smooth && "平滑移动"].filter(Boolean).join("，") || "-";
  const fw = r.chain.firstWrong ? `第 ${r.chain.firstWrong.frame} 帧：${r.chain.firstWrong.why}` : "-";
  L.push(`| ${n} | ${ef} | ${r.cells.right} | ${r.cells.unk} | ${r.cells.framesAllRight} | ${JSON.stringify(r.cells.wrongKinds)} | ${r.chain.okPct}${r.chain.lag ? `（含落后不到一步 ${r.chain.lag} 帧）` : ""} | ${r.chain.beforeFirstMove.wrong || 0}/${r.chain.beforeFirstMove.unsure || 0} | ${r.chain.afterFirstMove.wrong}/${r.chain.afterFirstMove.unsure}/${r.chain.afterFirstMove.lost} | ${pc(r.chain.unsure, r.chain.frames)} | ${r.chain.dropOk}/${r.chain.drops} | ${fw} | ${r.tempo.truth} | ${r.tempo.median}（${r.tempo.medianErr}） | ${r.tempo.fit}（${r.tempo.fitErr}） | ${r.tempo.medianConvAt ?? "没有"} | ${r.tempo.fitConvAt ?? "没有"} |`);
}
L.push("", "## tol 余量（格对 % / ? %）", "", "| 段 | tol 15 | tol 25 | tol 40 | tol 60 |", "|---|---|---|---|---|");
for (const [n, r] of Object.entries(results.segs)) if (r.kind === "chain") L.push(`| ${n} | ${[15, 25, 40].map((k) => `${r.tolSweep[k].right} / ${r.tolSweep[k].unk}`).join(" | ")} | ${r.cells.right} / ${r.cells.unk} |`);
L.push("", "## 打块（bricks 区 dp）", "", "| 段 | 打掉 | 打掉那帧 dp | 只有球 dp | 静 dp | 末帧 d / 打掉面积比 | 门槛 | 中/漏/误 |", "|---|---|---|---|---|---|---|---|");
for (const [n, r] of Object.entries(results.segs)) if (r.kind === "blocks") L.push(`| ${n} | ${r.removed} | ${t(r.dpOnRemoval)} | ${t(r.dpBallOnly)} | ${t(r.dpQuiet)} | ${r.dEnd} / ${r.removedFrac} | ${r.brickThreshold} | ${r.hit}/${r.miss}/${r.falseHit} |`);
L.push("", "## 窗口", "");
for (const [n, r] of Object.entries(results.segs)) if (r.kind === "panel") L.push(`- ${n}：${JSON.stringify({ ...r, timing: undefined, end: undefined, effects: undefined, kind: undefined })}`);
writeFileSync(join(OUT, "bench.md"), L.join("\n") + "\n");
console.log(L.join("\n"));

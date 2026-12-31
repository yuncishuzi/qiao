#!/usr/bin/env node
// 实时盘面每帧耗时：真装一个连续画面的解法包（默认 snake）、真起常驻进程，假窗口按 30 帧每秒送格子画面，
// 量每帧交给解法的往返耗时、从收到画面到发出按键的耗时。不碰真窗口。
// 用法（Mac，仓库根目录）：vendor/dsh/node scripts/desktop/live-bench/stream-loop.mjs [秒数，默认 8] [包名，默认 snake]
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createDesktopTool } from "../../../internal/app/plugins/dsh-qiao-desktop/index.js";
import { createSolverStore } from "../../../internal/app/plugins/dsh-qiao-desktop/lib/solvers.js";
import { createResident } from "../../../internal/app/plugins/dsh-qiao-desktop/lib/resident.js";

const seconds = Number(process.argv[2]) || 8;
const pack = process.argv[3] || "snake";
const home = await fs.mkdtemp(join(tmpdir(), "qiao-live-bench-"));
execFileSync(process.execPath, [join(import.meta.dirname, "../solver-packs/install.mjs"), home, pack]);
const solvers = createSolverStore({ dir: join(home, "solvers"), fs });
await solvers.load();

const W = 15, H = 16, delta = { up: -W, down: W, left: -1, right: 1 };
let body = [94, 93, 92], dir = 1, food = 112, seed = 7, ate = 0, deaths = 0;
const spawn = () => { do { seed = (1664525 * seed + 1013904223) >>> 0; food = (seed >>> 8) % (W * H); } while (body.includes(food)); };
const rows = () => {
  const c = Array(W * H).fill(".");
  for (const p of body) c[p] = "S";
  c[food] = "F";
  return c.join("").match(new RegExp(`.{${W}}`, "g"));
};
const tick = () => {
  const head = body[0] + dir;
  const bad = head < 0 || head >= W * H || (Math.abs(dir) === 1 && Math.floor(head / W) !== Math.floor(body[0] / W)) || body.slice(0, -1).includes(head);
  if (bad) { deaths++; body = [94, 93, 92]; dir = 1; spawn(); return; }
  body.unshift(head);
  if (head === food) { ate++; spawn(); } else body.pop();
};

const runs = [], decided = [], toKey = [];
let lastFeed = 0;
const residents = [];
const call = async (method, p) => {
  if (method === "getApp") return { appHandle: "app", name: "Demo", running: true };
  if (method === "activate") return { dispatched: true, foregroundChanged: false };
  if (method === "getState") return { appHandle: "app", focusedWindowId: "1", snapshotId: "s", tree: '- AXWindow "Demo"', windows: [{ windowId: "1", title: "Demo", bounds: { x: 0, y: 0, width: 300, height: 320 } }] };
  if (method === "pressKey") {
    toKey.push(performance.now() - lastFeed);
    const d = delta[p.key];
    if (d && d !== -dir) dir = d;
    return { dispatched: true };
  }
  throw Error(method);
};
const tool = createDesktopTool({
  driverFor: () => ({ call, shell: () => { throw Error("shell"); } }),
  solvers,
  residentFor: (sol) => {
    const r = createResident(sol);
    residents.push(r);
    return { run: async (...a) => { const t = performance.now(); const out = await r.run(...a); const ms = performance.now() - t; runs.push(ms); if (/^note /m.test(out?.stdout ?? "") || (!a[0]?.live && !a[0]?.warmup)) decided.push(ms); return out; }, close: r.close };
  },
  region: async (id, { rect, pixels }) => {
    const width = pixels ?? rect[2], height = Math.round((rect[3] * width) / rect[2]);
    return { ok: true, rect, scale: 1, pixels: { width, height, channels: 3, data: Buffer.alloc(width * height * 3) } };
  },
  watchLive: async (id, req, feed, signal) => {
    const t0 = 60000, end = performance.now() + seconds * 1000;
    for (let n = 0; performance.now() < end && !signal?.aborted; n++) {
      if (n && n % 6 === 0) tick();
      lastFeed = performance.now();
      if (feed({ t: t0 + n * 33, cap: 6, ms: 0.2, scale: 1, grid: { rows: rows() } })) break;
      await sleep(33);
    }
    return { ok: true, done: "seconds" };
  },
});
const manual = "0 0 300 320 16 15 000000 00ff00 ff0000 -";
const out = await tool.execute({ op: "task", goal: "bench", app: "Demo", policy: `solver ${pack}`, board: manual, seconds: seconds + 2 }, { agent: {} });
for (const r of residents) r.close();
await fs.rm(home, { recursive: true, force: true });
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2) : "-"; };
console.log(out.text);
console.log(`解法调用 ${runs.length} 次（含起进程那次）：中位 ${q(runs.slice(1), 0.5)} ms，p90 ${q(runs.slice(1), 0.9)} ms，最大 ${q(runs.slice(1), 1)} ms`);
console.log(`其中定方向的帧 ${decided.length} 次：中位 ${q(decided.slice(1), 0.5)} ms，p90 ${q(decided.slice(1), 0.9)} ms`);
console.log(`按键 ${toKey.length} 次，收到画面到发出按键：中位 ${q(toKey, 0.5)} ms，p90 ${q(toKey, 0.9)} ms`);
console.log(`吃到 ${ate}，撞了 ${deaths} 次`);

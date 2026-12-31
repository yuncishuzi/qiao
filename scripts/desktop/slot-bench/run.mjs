// 跑模拟：几档难度各跑几百局，统计胜率、平均剩几块、每步用时。多开几个线程并行跑。
// 用法：node run.mjs [--solver 解法的 main.mjs] [--levels easy,mid,hard] [--games 200] [--seed 1]
//       [--vis normal|none|full] [--noise 0.05] [--see 0.25] [--accuracy-first] [--threads n] [--out 结果.json]
// 解法要导出 step(board)，每一局从 round 1 数起（解法跨轮记的东西按 round 1 清掉）。
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { availableParallelism } from "node:os";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { play } from "./sim.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

if (!isMainThread) {
  const { solver, jobs, opts } = workerData;
  const { step } = await import(pathToFileURL(solver).href);
  for (const [level, seed] of jobs) parentPort.postMessage({ level, seed, ...play(step, level, seed, opts) });
  parentPort.postMessage(null);
} else {
  const arg = (k, d) => {
    const i = process.argv.indexOf(`--${k}`);
    return i > 0 ? process.argv[i + 1] : d;
  };
  const solver = resolve(arg("solver", resolve(HERE, "../solver-packs/slot/main.mjs")));
  const levels = arg("levels", "easy,mid,hard").split(",");
  const games = Number(arg("games", 200));
  const seed0 = Number(arg("seed", 1));
  const opts = { accuracyFirst: process.argv.includes("--accuracy-first"), vis: arg("vis", "normal"), noise: Number(arg("noise", 0.05)), see: Number(arg("see", 0.25)) };
  const threads = Number(arg("threads", Math.max(1, availableParallelism() - 1)));
  const jobs = [];
  for (const level of levels) for (let i = 0; i < games; i += 1) jobs.push([level, seed0 + i * 7919]);
  const t0 = Date.now();
  const results = [];
  await Promise.all(Array.from({ length: threads }, (_, w) => new Promise((done, fail) => {
    const mine = jobs.filter((_, k) => k % threads === w);
    const wk = new Worker(fileURLToPath(import.meta.url), { workerData: { solver, jobs: mine, opts } });
    wk.on("message", (m) => { if (m) results.push(m); else { wk.terminate(); done(); } });
    wk.on("error", fail);
  })));
  const summary = {};
  for (const level of levels) {
    const rs = results.filter((r) => r.level === level);
    const steps = rs.reduce((a, r) => a + r.steps, 0);
    const why = {};
    for (const r of rs) if (!r.win) why[r.why] = (why[r.why] ?? 0) + 1;
    summary[level] = {
      games: rs.length,
      win: +(rs.filter((r) => r.win).length / rs.length).toFixed(3),
      left: +(rs.reduce((a, r) => a + r.left, 0) / rs.length).toFixed(1),
      views: +(rs.reduce((a, r) => a + r.views, 0) / rs.length).toFixed(1),
      clicks: +(steps / rs.length).toFixed(1),
      msStep: +(rs.reduce((a, r) => a + r.ms, 0) / Math.max(1, rs.reduce((a, r) => a + r.views, 0))).toFixed(1),
      maxMs: Math.round(Math.max(...rs.map((r) => r.maxMs))),
      why,
    };
  }
  const line = { solver, opts, games, seed: seed0, secs: Math.round((Date.now() - t0) / 1000), summary };
  console.log(JSON.stringify(line));
  const out = arg("out", null);
  if (out) {
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(resolve(out), JSON.stringify({ ...line, results: results.sort((a, b) => (a.level < b.level ? -1 : a.level > b.level ? 1 : a.seed - b.seed)) }, null, 1));
  }
}

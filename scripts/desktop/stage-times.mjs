// 快捷输入的分段耗时统计（lib/stage-times.js 写的 stage-times.jsonl）：各段的 p50、p90，全部的和按层（L0 / L1 / L3）分开的。
//   cd /Volumes/Work/<仓库> && vendor/dsh/node scripts/desktop/stage-times.mjs [文件或目录…] [--since 天数]
// 不给文件时找本机的：$DSH_HOME/qiao-desktop/，以及 Qiao 数据目录（Mac 的 ~/Library/Application Support/Qiao，Windows 的
// %LOCALAPPDATA%\Qiao、%APPDATA%\Qiao）下的 workspaces/<组织>/qiao-desktop/ 和 accounts/<账号>/<组织>/qiao-desktop/
// （连同换下来的 stage-times.1.jsonl）。
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** 由各时刻（row.t）算的几段：[从, 到]。 */
const GAPS = { hear: ["speech", "first"], cut: ["quiet", "final"], act: ["quiet", "step"], whole: ["quiet", "done"] };
const SEGMENTS = [
  ["hear", "开口 → 第一个字"],
  ["cut", "话音落 → 断句"],
  ["hand", "说完 → 交出"],
  ["route", "交出 → 路由定了"],
  ["step", "路由 → 第一步开始"],
  ["done", "第一步 → 做完"],
  ["wait", "说完 → 第一步开始"],
  ["total", "说完 → 做完"],
  ["act", "话音落 → 第一步开始"],
  ["whole", "话音落 → 做完"],
];

/** 本机可能放日志的目录。 */
export function defaultDirs(env = process.env, home = homedir()) {
  const dirs = [];
  if (env.DSH_HOME) dirs.push(join(env.DSH_HOME, "qiao-desktop"));
  const bases = [join(home, "Library", "Application Support", "Qiao")];
  if (env.LOCALAPPDATA) bases.push(join(env.LOCALAPPDATA, "Qiao"));
  if (env.APPDATA) bases.push(join(env.APPDATA, "Qiao"));
  const list = (dir) => { try { return readdirSync(dir); } catch { return []; } };
  for (const base of bases) {
    // workspaces/<组织>/qiao-desktop
    for (const n of list(join(base, "workspaces"))) dirs.push(join(base, "workspaces", n, "qiao-desktop"));
    // accounts/<账号>/<组织>/qiao-desktop
    for (const a of list(join(base, "accounts"))) for (const o of list(join(base, "accounts", a))) dirs.push(join(base, "accounts", a, o, "qiao-desktop"));
  }
  return dirs;
}

/** 目录 → 里面的 stage-times*.jsonl；文件原样。 */
export function filesOf(paths) {
  const out = [];
  for (const p of paths) {
    let st = null;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) {
      for (const n of ["stage-times.1.jsonl", "stage-times.jsonl"]) if (existsSync(join(p, n))) out.push(join(p, n));
    } else out.push(p);
  }
  return [...new Set(out)];
}

/** 读出每一行（坏行跳过）。 */
export function readRows(files) {
  const rows = [];
  for (const f of files) {
    let text = "";
    try { text = readFileSync(f, "utf8"); } catch { continue; }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        if (r && typeof r === "object" && r.ms && typeof r.ms === "object") rows.push(r);
      } catch { /* 坏行 */ }
    }
  }
  return rows;
}

/** 第 q 分位（最近秩）；没有数回 null。 */
export function quantile(values, q) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil(q * v.length) - 1))];
}

const gapOf = (r, [a, b]) => (Number.isFinite(r.t?.[a]) && Number.isFinite(r.t?.[b]) ? Math.max(0, r.t[b] - r.t[a]) : null);
const valueOf = (r, key) => (GAPS[key] ? gapOf(r, GAPS[key]) : key === "wait" || key === "total" ? r[key] : r.ms?.[key]);

/** 一组行的各段 `{ 段: { n, p50, p90 } }`。 */
export function summarize(rows) {
  const out = {};
  for (const [key] of SEGMENTS) {
    const v = rows.map((r) => valueOf(r, key)).filter(Number.isFinite);
    out[key] = { n: v.length, p50: quantile(v, 0.5), p90: quantile(v, 0.9) };
  }
  return out;
}

/** 写成几行字：全部一组，再按层各一组。 */
export function report(rows) {
  const ms = (x) => (x == null ? "-" : x >= 10000 ? `${(x / 1000).toFixed(1)} s` : `${Math.round(x)} ms`);
  const lines = [];
  const groups = [["全部", rows], ...["L0", "L1", "L3"].map((l) => [l, rows.filter((r) => r.layer === l)])];
  for (const [name, list] of groups) {
    if (!list.length) continue;
    const via = list.filter((r) => r.via).length;
    const early = list.filter((r) => r.early).length;
    lines.push(`${name}：${list.length} 句${via ? `（其中 ${via} 句是上一层没做成交下来的）` : ""}${early ? `（${early} 句说到一半就开始了）` : ""}`);
    const s = summarize(list);
    for (const [key, label] of SEGMENTS) {
      if (!s[key].n) continue;
      lines.push(`  ${label.padEnd(12, "　")}  p50 ${ms(s[key].p50).padStart(8)}   p90 ${ms(s[key].p90).padStart(8)}   （${s[key].n} 句）`);
    }
  }
  return lines.length ? lines.join("\n") : "没有记录。";
}

async function main(argv) {
  const args = argv.slice(2);
  let since = null;
  const i = args.indexOf("--since");
  if (i >= 0) {
    since = Number(args[i + 1]);
    args.splice(i, 2);
  }
  const files = filesOf(args.length ? args : defaultDirs());
  let rows = readRows(files);
  if (Number.isFinite(since) && since > 0) rows = rows.filter((r) => Number(r.at) >= Date.now() - since * 86400_000);
  console.log(files.length ? `读了 ${files.length} 个文件：\n${files.map((f) => `  ${f}`).join("\n")}` : "没找到 stage-times.jsonl（发布版、开发版都会写；无痕会话不记）。");
  console.log(report(rows));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main(process.argv);

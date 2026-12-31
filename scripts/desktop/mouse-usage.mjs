// 借用户真鼠标的统计：读开发版记下的 mouse-YYYY-MM-DD.jsonl（dsh-qiao-desktop lib/mouse-log.js），
// 看什么情况下动了用户的鼠标，按次数一个个消掉。
//   cd /Volumes/Work/<仓库> && vendor/dsh/node scripts/desktop/mouse-usage.mjs [--days N] [--dir 目录]…
// 不给 --dir 时找：$DSH_HOME/qiao-desktop/debug、~/.dsh/qiao-desktop/debug、
// ~/Library/Application Support/Qiao*/workspaces/*/qiao-desktop/debug、Qiao*/accounts/*/*/qiao-desktop/debug（每个组织一份）。
// 输出：按原因的次数和占比，按应用的前 15 名，按原因 × 应用的前 15 名，平均耗时。
import { promises as fsp } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 前几名。 */
export const TOP = 15;

/** 命令行参数。 */
export function parseArgs(argv) {
  const out = { days: null, dirs: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--days") out.days = Number(argv[(i += 1)]);
    else if (a.startsWith("--days=")) out.days = Number(a.slice(7));
    else if (a === "--dir") out.dirs.push(argv[(i += 1)]);
    else if (a.startsWith("--dir=")) out.dirs.push(a.slice(6));
  }
  if (out.days !== null && !(out.days > 0)) throw new Error("--days 要写正数");
  return out;
}

/** 默认找日志的目录。 */
export async function defaultDirs(env = process.env, home = homedir()) {
  const dirs = new Set();
  if (env.DSH_HOME) dirs.add(join(env.DSH_HOME, "qiao-desktop", "debug"));
  dirs.add(join(home, ".dsh", "qiao-desktop", "debug"));
  const support = join(home, "Library", "Application Support");
  for (const app of (await fsp.readdir(support).catch(() => [])).filter((n) => n.startsWith("Qiao"))) {
    const spaces = join(support, app, "workspaces");
    for (const ws of await fsp.readdir(spaces).catch(() => [])) dirs.add(join(spaces, ws, "qiao-desktop", "debug"));
    // 按账号分开的：accounts/<账号>/<组织>/qiao-desktop/debug
    const accounts = join(support, app, "accounts");
    for (const account of await fsp.readdir(accounts).catch(() => [])) {
      for (const org of await fsp.readdir(join(accounts, account)).catch(() => [])) dirs.add(join(accounts, account, org, "qiao-desktop", "debug"));
    }
  }
  return [...dirs];
}

/** 读几个目录里的 mouse-*.jsonl；坏行跳过。since：只要这个时间以后的（毫秒）。 */
export async function readRows(dirs, since = 0) {
  const rows = [];
  for (const dir of dirs) {
    for (const f of (await fsp.readdir(dir).catch(() => [])).filter((n) => /^mouse-\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort()) {
      const text = await fsp.readFile(join(dir, f), "utf8").catch(() => "");
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (row && typeof row === "object" && Number(row.at) >= since) rows.push(row);
        } catch { /* 写到一半的行 */ }
      }
    }
  }
  return rows;
}

const pct = (n, total) => (total ? `${((n / total) * 100).toFixed(1)}%` : "0%");
const avg = (list) => (list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : 0);

function tally(rows, keyOf) {
  const map = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    const t = map.get(key) ?? { key, count: 0, ms: [], failed: 0, userActive: 0 };
    t.count += 1;
    t.ms.push(Number(row.ms) || 0);
    if (row.ok === false) t.failed += 1;
    if (row.userActive === true) t.userActive += 1;
    map.set(key, t);
  }
  return [...map.values()].map((t) => ({ key: t.key, count: t.count, avgMs: avg(t.ms), failed: t.failed, userActive: t.userActive }))
    .sort((a, b) => b.count - a.count || String(a.key).localeCompare(String(b.key)));
}

/** 汇总。纯函数。 */
export function summarize(rows, top = TOP) {
  const app = (r) => r.app || "(不知道)";
  return {
    total: rows.length,
    avgMs: avg(rows.map((r) => Number(r.ms) || 0)),
    failed: rows.filter((r) => r.ok === false).length,
    userActive: rows.filter((r) => r.userActive === true).length,
    from: rows.length ? rows.reduce((m, r) => Math.min(m, Number(r.at)), Infinity) : null,
    to: rows.length ? rows.reduce((m, r) => Math.max(m, Number(r.at)), -Infinity) : null,
    byReason: tally(rows, (r) => r.reason || "unlabeled"),
    byApp: tally(rows, app).slice(0, top),
    byReasonApp: tally(rows, (r) => `${r.reason || "unlabeled"} × ${app(r)}`).slice(0, top),
    byKind: tally(rows, (r) => r.kind || "(不知道)"),
    byTried: tally(rows, (r) => `${(r.tried ?? []).join("+") || "(没试)"} → ${r.whyNot || "(没说)"}`),
  };
}

const p2 = (n) => String(n).padStart(2, "0");
const day = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`; };

/** 排成几张表。纯函数。 */
export function format(s) {
  if (!s.total) return "没有借用真鼠标的记录（开发版、非无痕会话才记）。";
  const lines = [];
  lines.push(`共 ${s.total} 次借用真鼠标（${day(s.from)} – ${day(s.to)}），平均 ${s.avgMs} ms；出错 ${s.failed} 次，其中用户正在动键盘鼠标 ${s.userActive} 次`);
  const table = (title, list, withPct) => {
    lines.push("", title);
    const width = list.reduce((m, t) => Math.max(m, [...String(t.key)].length), 4);
    for (const t of list) {
      const key = String(t.key);
      lines.push(`  ${key}${" ".repeat(width - [...key].length)}  ${String(t.count).padStart(5)}${withPct ? `  ${pct(t.count, s.total).padStart(6)}` : ""}  平均 ${String(t.avgMs).padStart(6)} ms${t.failed ? `  出错 ${t.failed}` : ""}${t.userActive ? `  用户在动 ${t.userActive}` : ""}`);
    }
  };
  table("按原因：", s.byReason, true);
  table(`按应用（前 ${TOP}）：`, s.byApp, true);
  table(`按原因 × 应用（前 ${TOP}）：`, s.byReasonApp, true);
  table("按动作：", s.byKind, true);
  table("试过的无鼠标办法 → 为什么不行：", s.byTried, true);
  return lines.join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const dirs = args.dirs.length ? args.dirs.map((d) => resolve(d)) : await defaultDirs();
  const since = args.days ? Date.now() - args.days * 86_400_000 : 0;
  console.log(format(summarize(await readRows(dirs, since))));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error?.message ?? error);
    process.exit(1);
  });
}

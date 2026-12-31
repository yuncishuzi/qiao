// 读表格「像合计 / 像小计」提示的误报率和认出率：随机表（不该报）和真合计、真小计表（该全认出）。
//   cd /Volumes/Work/<仓库> && vendor/dsh/node scripts/desktop/table-totals-rate.mjs
// 每类随机表跑 3 个种子、每个种子 1000 张，误报率要 ≤ 8%；真合计、真小计表要全部认出。不达标时退出码 1。
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const T = await import(join(ROOT, "internal/app/plugins/dsh-qiao-desktop/lib/table.js"));

/** 误报率上限。 */
export const RATE_MAX = 0.08;

/** 固定种子的随机数。 */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NOW = Date.UTC(2026, 11, 20, 12);
const run = (tsv, spec) => T.tableAnswer(T.delimitedTable(tsv), T.tableSpec(spec), { now: NOW }).text;
const int = (r, a, b) => a + Math.floor(r() * (b - a + 1));
const spaced = (v) => {
  const s = String(v);
  return s.length > 3 ? `${s.slice(0, -3)} ${s.slice(-3)}` : s;
};
const tsvOf = (head, rows) => [head.join("\t"), ...rows.map((x) => x.join("\t"))].join("\n");

/** 随机表：回 [表头, 每行的格子, 要求和的列]。 */
const RANDOM = {
  "数量 1~5": (r, n) => [["项目", "数"], Array.from({ length: n }, (_, i) => [`x${i + 1}`, String(int(r, 1, 5))]), ["数"]],
  "9.9 的倍数": (r, n) => [["项目", "数"], Array.from({ length: n }, (_, i) => [`x${i + 1}`, (9.9 * int(r, 1, 10)).toFixed(1)]), ["数"]],
  "0/10/20 稀疏": (r, n) => [["项目", "数"], Array.from({ length: n }, (_, i) => [`x${i + 1}`, ["0", "0", "0", "10", "20"][int(r, 0, 4)]]), ["数"]],
  "两位小数": (r, n) => [["项目", "数"], Array.from({ length: n }, (_, i) => [`x${i + 1}`, (int(r, 1, 99999) / 100).toFixed(2)]), ["数"]],
  "数量+单价+金额": (r, n) => [
    ["品名", "数量", "单价", "金额"],
    Array.from({ length: n }, (_, i) => {
      const q = int(r, 1, 5);
      const p = int(r, 1, 99);
      return [`品${i + 1}`, String(q), String(p), String(q * p)];
    }),
    ["数量", "金额"],
  ],
  "带空格千分位": (r, n) => [["项目", "金额"], Array.from({ length: n }, (_, i) => [`x${i + 1}`, spaced(int(r, 1000, 99999))]), ["金额"]],
  "带负数": (r, n) => [["项目", "金额"], Array.from({ length: n }, (_, i) => [`x${i + 1}`, String(int(r, 1, 100) * (r() < 0.3 ? -1 : 1))]), ["金额"]],
  "收入支出分两列": (r, n) => [
    ["摘要", "收入", "支出"],
    Array.from({ length: n }, (_, i) => (r() < 0.5 ? [`笔${i + 1}`, String(int(r, 1, 500)), ""] : [`笔${i + 1}`, "", String(int(r, 1, 500))])),
    ["收入", "支出"],
  ],
  "分组标题+每组两笔同额": (r, n) => {
    const rows = [];
    for (let g = 0; g < Math.max(2, Math.floor(n / 3)); g += 1) {
      const v = String(int(r, 1, 500));
      rows.push([`第${g + 1}组`, ""], [`项${g + 1}-1`, v], [`项${g + 1}-2`, v]);
    }
    return [["项目", "金额"], rows, ["金额"]];
  },
  "考勤": (r, n) => [
    ["姓名", "应出勤", "实出勤", "出勤率"],
    Array.from({ length: n }, (_, i) => {
      const due = int(r, 21, 23);
      const got = due - int(r, 0, 3);
      return [`人${i + 1}`, String(due), String(got), `${((got / due) * 100).toFixed(1)}%`];
    }),
    ["应出勤", "实出勤"],
  ],
};

/** 明细用的数：整数或两位小数，回 [显示的字, 放大成整数的值]。 */
const detailOf = (r, dec) => {
  const v = dec ? int(r, 1, 99999) : int(r, 1, 50);
  return [dec ? (v / 100).toFixed(2) : String(v), v];
};
const show = (v, dec) => (dec ? (v / 100).toFixed(2) : String(v));
const marksIn = (out) => new Map([...out.matchAll(/^(\d+)（(像合计|像小计)）｜/gm)].map((m) => [Number(m[1]), m[2]]));
const same = (got, want) => got.size === want.size && [...want].every(([k, v]) => got.get(k) === v);

/** 真合计、真小计表：make(r, t) 回 `{ tsv, want: Map 行号 → 像合计/像小计 }`。 */
const TRUTH = {
  // 一列的合计：明细 3～15 行，合计行在最后或最前。
  "一列的合计": (r, t) => {
    const dec = t % 2 === 1;
    const n = int(r, 3, 15);
    const rows = [];
    let sum = 0;
    for (let i = 0; i < n; i += 1) {
      const [s, v] = detailOf(r, dec);
      rows.push([`项${i + 1}`, s]);
      sum += v;
    }
    const top = t % 4 < 2;
    if (top) rows.unshift(["合计", show(sum, dec)]);
    else rows.push(["合计", show(sum, dec)]);
    return { tsv: tsvOf(["项目", "金额"], rows), want: new Map([[top ? 1 : n + 1, "像合计"]]) };
  },
  // 分组小计：2～4 组，每组 2～6 行明细加一行小计；一半有分组标题，三分之一最后有合计。
  "分组小计": (r, t) => {
    const dec = t % 2 === 1;
    const titled = t % 4 < 2;
    const grand = t % 3 === 0;
    const rows = [];
    const want = new Map();
    let all = 0;
    const groups = int(r, 2, 4);
    for (let g = 0; g < groups; g += 1) {
      if (titled) rows.push([`第${g + 1}组`, ""]);
      let sum = 0;
      const n = int(r, 2, 6);
      for (let i = 0; i < n; i += 1) {
        const [s, v] = detailOf(r, dec);
        rows.push([`项${g + 1}-${i + 1}`, s]);
        sum += v;
      }
      rows.push(["小计", show(sum, dec)]);
      want.set(rows.length, "像小计");
      all += sum;
    }
    if (grand) {
      rows.push(["合计", show(all, dec)]);
      want.set(rows.length, "像合计");
    }
    return { tsv: tsvOf(["项目", "金额"], rows), want };
  },
  // 一组只有一笔：每组有分组标题，第二组只有一笔，最后有合计。
  "一组只有一笔的分组表": (r, t) => {
    const dec = t % 2 === 1;
    const rows = [];
    const want = new Map();
    let all = 0;
    const groups = int(r, 3, 4);
    for (let g = 0; g < groups; g += 1) {
      rows.push([`第${g + 1}组`, ""]);
      let sum = 0;
      const n = g === 1 ? 1 : int(r, 2, 5);
      for (let i = 0; i < n; i += 1) {
        const [s, v] = detailOf(r, dec);
        rows.push([`项${g + 1}-${i + 1}`, s]);
        sum += v;
      }
      rows.push(["小计", show(sum, dec)]);
      want.set(rows.length, "像小计");
      all += sum;
    }
    rows.push(["合计", show(all, dec)]);
    want.set(rows.length, "像合计");
    return { tsv: tsvOf(["项目", "金额"], rows), want };
  },
  // 多列的合计：合计行里有一列不是和（发票的均价和税率、流水的期末余额、考勤的平均出勤率）。
  "多列的合计": (r, t) => {
    const n = int(r, 3, 12);
    if (t % 3 === 0) {
      const rows = [];
      let q = 0;
      let m = 0;
      for (let i = 0; i < n; i += 1) {
        const a = int(r, 1, 9);
        const p = int(r, 10, 99);
        rows.push([`品${i + 1}`, String(a), String(p), String(a * p), "13%"]);
        q += a;
        m += a * p;
      }
      rows.push(["合计", String(q), String(Math.round(m / q)), String(m), "13%"]);
      return { tsv: tsvOf(["品名", "数量", "单价", "金额", "税率"], rows), want: new Map([[n + 1, "像合计"]]) };
    }
    if (t % 3 === 1) {
      const rows = [];
      let bal = 1000;
      let ins = 0;
      let outs = 0;
      for (let i = 0; i < n + 3; i += 1) {
        const income = i % 2 === 0;
        const v = int(r, 1, 300);
        bal += income ? v : -v;
        if (income) ins += v;
        else outs += v;
        rows.push([`笔${i + 1}`, income ? String(v) : "", income ? "" : String(v), String(bal)]);
      }
      rows.push(["合计", String(ins), String(outs), String(bal)]);
      return { tsv: tsvOf(["摘要", "收入", "支出", "余额"], rows), want: new Map([[n + 4, "像合计"]]) };
    }
    const rows = [];
    let due = 0;
    let got = 0;
    for (let i = 0; i < n; i += 1) {
      const d = int(r, 21, 23);
      const g = d - int(r, 0, 3);
      rows.push([`人${i + 1}`, String(d), String(g), `${((g / d) * 100).toFixed(1)}%`]);
      due += d;
      got += g;
    }
    rows.push(["合计", String(due), String(got), `${((got / due) * 100).toFixed(1)}%`]);
    return { tsv: tsvOf(["姓名", "应出勤", "实出勤", "出勤率"], rows), want: new Map([[n + 1, "像合计"]]) };
  },
};

/**
 * 算一遍。
 * @returns `{ random: [{ kind, tables, flagged, rate }], truth: [{ kind, tables, found }] }`
 */
export function totalsRates({ seeds = [20261220, 7, 99], perSeed = 1000, truthPer = 300 } = {}) {
  const random = [];
  for (const [kind, gen] of Object.entries(RANDOM)) {
    let flagged = 0;
    let tables = 0;
    for (const seed of seeds) {
      const r = rng(seed);
      for (let t = 0; t < perSeed; t += 1) {
        const [head, rows, cols] = gen(r, int(r, 4, 30));
        const out = run(tsvOf(head, rows), { sum: cols, rows: 0 });
        tables += 1;
        if (/像合计|像小计/.test(out)) flagged += 1;
      }
    }
    random.push({ kind, tables, flagged, rate: flagged / tables });
  }
  const truth = [];
  for (const [kind, make] of Object.entries(TRUTH)) {
    const r = rng(seeds[0]);
    let found = 0;
    for (let t = 0; t < truthPer; t += 1) {
      const { tsv, want } = make(r, t);
      if (same(marksIn(run(tsv, { rows: 50 })), want)) found += 1;
    }
    truth.push({ kind, tables: truthPer, found });
  }
  return { random, truth };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const res = totalsRates();
  console.log("| 随机表 | 张数 | 报了「像…」 | 误报率 |");
  console.log("|---|---|---|---|");
  for (const x of res.random) console.log(`| ${x.kind} | ${x.tables} | ${x.flagged} | ${(x.rate * 100).toFixed(1)}% |`);
  console.log("");
  console.log("| 真合计、真小计表 | 张数 | 认出 |");
  console.log("|---|---|---|");
  for (const x of res.truth) console.log(`| ${x.kind} | ${x.tables} | ${x.found} |`);
  const bad = res.random.some((x) => x.rate > RATE_MAX) || res.truth.some((x) => x.found < x.tables);
  process.exitCode = bad ? 1 : 0;
}

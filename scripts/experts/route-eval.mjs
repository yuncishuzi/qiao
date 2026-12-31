// Offline eval of the expert pick (Agent spec 2026-11-25 §B8): laya through the knowledge base's
// POST /v1/systemone, the request the plugin sends (lib/route.js), against the keywords, over
// route-cases.json (a first message and the expert it should get, null = none; "set": "holdout" marks the
// cases written after the keywords were tuned, reported apart).
//
//   cd /Volumes/Work/qiao-expert-route && KB_API_KEY=kb_live_… vendor/dsh/node scripts/experts/route-eval.mjs
//   vendor/dsh/node scripts/experts/route-eval.mjs --keywords-only     (no key, no network)
//
// Options: --base <kb url> (default https://qiao.iyunci.cn), --timeout <ms> for each call (default 5000, so
// the real latency shows; the plugin waits 1500), --cap <ms> the plugin's wait (1500), --min <p> the plugin's
// minProbability (0.5), --model <laya model>, --repeat <n>, --json <file> for the raw rows.
// The key is read from the KB_API_KEY environment variable only. If the server records a call in
// routing_decisions (an older kb without purpose "expert"), the eval stops after that one call.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN = join(HERE, "../../internal/app/plugins/dsh-qiao-experts");
const EXPERTS_DIR = join(PLUGIN, "experts");
const { loadCatalog, routeExpert } = await import(join(PLUGIN, "lib/experts.js"));
const { createLayaRoute } = await import(join(PLUGIN, "lib/route.js"));

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : fallback;
};
const base = option("base", "https://qiao.iyunci.cn").replace(/\/+$/, "");
const timeoutMs = Number(option("timeout", "5000"));
const capMs = Number(option("cap", "1500"));
const minProbability = Number(option("min", "0.5"));
const model = option("model", "");
const repeat = Math.max(1, Number(option("repeat", "1")));
const keywordsOnly = flag("keywords-only");
const apiKey = process.env.KB_API_KEY ?? "";

const catalog = loadCatalog(EXPERTS_DIR, (message) => { throw new Error(message); });
const cases = JSON.parse(readFileSync(join(HERE, "route-cases.json"), "utf8"));
const labels = [...catalog.map((expert) => expert.id), null];
const name = (id) => (id === null ? "none" : id);

if (!keywordsOnly && apiKey === "") {
  console.error("Set KB_API_KEY (your own kb key), or pass --keywords-only.");
  process.exit(2);
}

/** One laya call with a fresh router (no back-off between cases). */
async function askLaya(text) {
  const laya = createLayaRoute({ baseUrl: base, apiKey, timeoutMs, minProbability: 0, ...(model ? { model } : {}) });
  const asked = await laya.ask(text, catalog);
  if (asked.recorded) {
    console.error(`Stopped: ${base} recorded this call in routing_decisions (it predates purpose "expert"). Deploy kb feat/expert-route first, or turn 「帮助 Qiao 改善」 off for this account while evaluating.`);
    process.exit(3);
  }
  return asked;
}

const rows = [];
if (!keywordsOnly) await askLaya("你好"); // warm the connection; not counted
for (let round = 0; round < repeat; round++) {
  for (const { text, want, set } of cases) {
    const keyword = routeExpert(text, catalog, "standard")?.expert.id ?? null;
    const row = { text, want, keyword, ...(set ? { set } : {}) };
    if (!keywordsOnly) {
      const asked = await askLaya(text);
      row.latencyMs = asked.latencyMs ?? null;
      row.laya = asked.result ? asked.result.expert : undefined;
      row.probability = asked.result ? asked.result.probability : null;
      row.failed = asked.result ? null : asked.reason;
    }
    rows.push(row);
  }
}

/** What the plugin would pick: laya when it answered within the cap with enough confidence, else the keywords. */
const plugin = (row, min = minProbability, cap = capMs) => (row.laya !== undefined && row.latencyMs <= cap && row.probability >= min ? row.laya : row.keyword);
const pct = (hit, n) => (n === 0 ? "-" : `${Math.round((hit / n) * 100)}% (${hit}/${n})`);
const quantile = (values, q) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)];
};

const columns = keywordsOnly ? ["keywords"] : ["keywords", "laya", `plugin (min ${minProbability}, cap ${capMs} ms)`];
const pick = { keywords: (row) => row.keyword, laya: (row) => (row.laya === undefined ? "__failed" : row.laya) };
pick[columns[2]] = (row) => plugin(row);
// Cases marked "set": "holdout" were written after the keywords were tuned on the others: report them apart.
const sets = [["tuning", rows.filter((row) => row.set !== "holdout")], ["holdout", rows.filter((row) => row.set === "holdout")]].filter(([, subset]) => subset.length > 0);
for (const [setName, setRows] of sets) {
  console.log(`\n${setName} (${setRows.length}):`);
  console.log(`| expected | n | ${columns.join(" | ")} |`);
  console.log(`|---|---|${columns.map(() => "---").join("|")}|`);
  for (const label of [...labels, "all"]) {
    const subset = label === "all" ? setRows : setRows.filter((row) => row.want === label);
    const cells = columns.map((column) => pct(subset.filter((row) => pick[column](row) === row.want).length, subset.length));
    console.log(`| ${label === "all" ? "**all**" : name(label)} | ${subset.length} | ${cells.join(" | ")} |`);
  }
}

if (!keywordsOnly) {
  const latencies = rows.map((row) => row.latencyMs).filter((value) => typeof value === "number");
  const failed = rows.filter((row) => row.failed);
  console.log(`\nlaya latency (ms, client side, ${latencies.length} calls): median ${quantile(latencies, 0.5)}, P90 ${quantile(latencies, 0.9)}, max ${Math.max(...latencies)}; over ${capMs} ms: ${latencies.filter((value) => value > capMs).length}; failed: ${failed.length}${failed.length ? ` (${[...new Set(failed.map((row) => row.failed))].join(", ")})` : ""}`);
  console.log("\nthreshold sweep (plugin pick, keywords below the threshold):");
  console.log("| min | accuracy | laya used |");
  console.log("|---|---|---|");
  for (const min of [0, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
    const used = rows.filter((row) => row.laya !== undefined && row.latencyMs <= capMs && row.probability >= min).length;
    console.log(`| ${min} | ${pct(rows.filter((row) => plugin(row, min) === row.want).length, rows.length)} | ${pct(used, rows.length)} |`);
  }
}

const wrong = rows.filter((row) => (keywordsOnly ? row.keyword : row.laya) !== row.want);
console.log(`\n${keywordsOnly ? "keyword" : "laya"} misses:`);
for (const row of wrong) {
  const got = keywordsOnly ? row.keyword : row.laya === undefined ? `(${row.failed})` : row.laya;
  console.log(`- ${row.set === "holdout" ? "[holdout] " : ""}want ${name(row.want)}, got ${got === null ? "none" : got}${keywordsOnly ? "" : ` p=${row.probability?.toFixed(2) ?? "-"} kw=${name(row.keyword)}`}: ${row.text}`);
}
const out = option("json", "");
if (out) writeFileSync(out, JSON.stringify(rows, null, 2));

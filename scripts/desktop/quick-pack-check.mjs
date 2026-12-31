// 发快捷输入的包之前先查一遍（运营后台「快捷输入下发」）：哪几条客户端不会用、题目的字在这个版本的代码里找不找得到。
//   node scripts/desktop/quick-pack-check.mjs recipes|tuning <包.json>
//   node scripts/desktop/quick-pack-check.mjs list          列出能改的门槛（自带的值、上下限）和能改字的题
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const LIB = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-desktop/lib");
const lib = (name) => import(pathToFileURL(join(LIB, name)).href);
// 门槛在各自的模块里登记
export const TUNED_MODULES = ["quick.js", "direct.js", "fast.js", "replay.js", "talk-gate.js", "listen.js", "resume-gate.js"];
for (const name of TUNED_MODULES) await lib(name);
const { tunables, tuningProblems, TUNED_QUESTIONS } = await lib("tuning.js");
const { cloudRecipes } = await lib("cloud-packs.js");

/** @returns {string[]} 用不上的地方；空的就是都能用 */
export function problems(kind, body) {
  if (kind === "recipes") {
    const { pack, dropped, why } = cloudRecipes({ version: 1, body });
    return [...(pack ? [] : [why]), ...dropped.map((d) => `${d.id}：${d.why}`)];
  }
  const out = tuningProblems(body);
  // 拼出来的题（模板里带变量）逐字找不到，只提醒
  const source = readdirSync(LIB).filter((f) => f.endsWith(".js")).map((f) => readFileSync(join(LIB, f), "utf8")).join("\n");
  for (const t of body?.texts ?? []) if (typeof t?.from === "string" && !source.includes(t.from)) out.push(`代码里没有逐字的这一段（中间有变量，或者写错了）：${t.from.slice(0, 40)}`);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [kind, file] = process.argv.slice(2);
  if (kind === "list") {
    console.table(tunables());
    console.log([...TUNED_QUESTIONS].join(" "));
  } else if (!["recipes", "tuning"].includes(kind) || !file) {
    console.error("用法：quick-pack-check.mjs recipes|tuning <包.json> ｜ list");
    process.exitCode = 2;
  } else {
    const bad = problems(kind, JSON.parse(readFileSync(file, "utf8")));
    console.log(bad.length ? bad.join("\n") : "都能用");
    process.exitCode = bad.length ? 1 : 0;
  }
}

#!/usr/bin/env node
/**
 * 把这里的解法生成到插件目录里（internal/app/plugins/dsh-qiao-desktop/packs/solvers/<name>/），随安装包带上：
 * solver.json 里补好 main、parts 的 sha256，插件第一次启动、版本更高时装到 <desktopHome>/solvers（lib/solvers.js installBundled）。
 *
 * 用法（Mac 上，仓库根目录）：
 *   vendor/dsh/node scripts/desktop/solver-packs/build.mjs          生成
 *   vendor/dsh/node scripts/desktop/solver-packs/build.mjs --check  只核对生成的文件是不是最新（测试里跑）
 * 改了解法要把它 solver.json 的 version 加一：装过的电脑只在版本更高时换新的。
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSolver } from "../../../internal/app/plugins/dsh-qiao-desktop/lib/solvers.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const OUT = join(HERE, "../../../internal/app/plugins/dsh-qiao-desktop/packs/solvers");
const shaOf = (b) => createHash("sha256").update(b).digest("hex");

/** 要带的文件：Map<"<name>/<文件>", 内容>；不写文件。 */
export function build(dir = HERE) {
  const out = new Map();
  for (const d of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const read = (f) => readFileSync(join(dir, d.name, f));
    const meta = JSON.parse(read("solver.json").toString("utf8"));
    const parts = Array.isArray(meta.parts) ? meta.parts : [];
    meta.sha256 = shaOf(read(meta.main));
    if (parts.length) meta.parts = Object.fromEntries(parts.map((f) => [f, shaOf(read(f))]));
    if (checkSolver(meta)?.name !== d.name) throw new Error(`${d.name}：solver.json 不合规矩`);
    for (const f of [meta.main, ...parts]) out.set(`${d.name}/${f}`, read(f));
    out.set(`${d.name}/solver.json`, Buffer.from(`${JSON.stringify(meta, null, 2)}\n`));
  }
  return out;
}

/** 生成的目录里现在有的文件。 */
function present(dir = OUT) {
  try {
    return readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? readdirSync(join(dir, d.name)).map((f) => `${d.name}/${f}`) : [d.name]));
  } catch {
    return [];
  }
}

/** 和源对不上的文件（少的、多的、内容不同的）。 */
export function stale() {
  const want = build();
  const have = present();
  return [...have.filter((f) => !want.has(f)), ...[...want].filter(([f, b]) => !have.includes(f) || !readFileSync(join(OUT, f)).equals(b)).map(([f]) => f)];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes("--check")) {
    const bad = stale();
    if (bad.length) {
      console.error(`随包带的解法不是最新：${bad.join("、")}；跑一遍 scripts/desktop/solver-packs/build.mjs`);
      process.exit(1);
    }
    console.log("随包带的解法是最新的");
  } else {
    const want = build();
    for (const f of present()) if (!want.has(f)) rmSync(join(OUT, f));
    for (const [f, b] of want) {
      mkdirSync(dirname(join(OUT, f)), { recursive: true });
      writeFileSync(join(OUT, f), b);
    }
    console.log(`${new Set([...want.keys()].map((f) => f.split("/")[0])).size} 个解法，${want.size} 个文件`);
  }
}

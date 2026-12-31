// 内置示例的「发出去过的版本」指纹（lib/examples.js 判断用户那份是不是原样，原样的才跟着升级）。
// 用法（发版前、改了示例之后）：node scripts/workbench/example-history.mjs <提交…>
// 每个提交里 examples/<id>/ 的指纹并进 internal/app/plugins/dsh-qiao-workbench/examples/history.json。
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashFiles } from "../../internal/app/plugins/dsh-qiao-workbench/lib/examples.js";

const ROOT = "internal/app/plugins/dsh-qiao-workbench/examples";
const out = join(ROOT, "history.json");
let history = {};
try {
  history = JSON.parse(readFileSync(out, "utf8"));
} catch {}
const git = (...args) => execFileSync("git", args, { encoding: "buffer", maxBuffer: 64 << 20 });
for (const commit of process.argv.slice(2)) {
  const names = git("ls-tree", "-r", "--name-only", commit, `${ROOT}/`).toString("utf8").split("\n").filter(Boolean);
  const byId = new Map();
  for (const name of names) {
    const rel = name.slice(ROOT.length + 1);
    const [id, ...rest] = rel.split("/");
    if (rest.length === 0) continue;
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push([rest.join("/"), git("show", `${commit}:${name}`)]);
  }
  for (const [id, files] of byId) {
    const hash = hashFiles(files);
    history[id] = [...new Set([...(history[id] ?? []), hash])];
    console.log(commit, id, hash.slice(0, 12));
  }
}
writeFileSync(out, `${JSON.stringify(history, null, 2)}\n`);

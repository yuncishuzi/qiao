#!/usr/bin/env node
// 新建工作台：node scripts/new.mjs <id> <名字>   例：node scripts/new.mjs sheet 表格
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [id, label] = process.argv.slice(2);
if (!/^[a-z][a-z0-9-]{0,39}$/.test(id ?? "") || !label) {
  console.error("用法：node scripts/new.mjs <id：小写字母开头，字母数字和 -> <名字>");
  process.exit(2);
}
const dest = join(root, "workbenches", id);
if (existsSync(dest)) {
  console.error(`已经有 workbenches/${id}`);
  process.exit(1);
}
cpSync(join(root, "templates", "basic"), dest, { recursive: true });
const fill = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) fill(full);
    else writeFileSync(full, readFileSync(full, "utf8").replaceAll("__ID__", id).replaceAll("__LABEL__", label));
    if (name.includes("__ID__")) renameSync(full, join(dir, name.replaceAll("__ID__", id)));
  }
};
fill(dest);
console.log(`workbenches/${id} 建好了。改 workbench.json（hints、pitch、依赖）、SKILL.md、README.md，然后 npm run check。`);

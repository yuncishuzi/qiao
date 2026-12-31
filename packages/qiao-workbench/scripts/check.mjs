#!/usr/bin/env node
// 检查所有工作台（CI 和提交前跑）：清单合法、id 不重复、能打包、改了内容就要升版本（对比上一个 <id>@<版本> 的 tag）。
// 用法：node scripts/check.mjs            全部
//       node scripts/check.mjs video      只查一个
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBundle, digestOf, packDir } from "../lib/bundle.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ID = /^[a-z][a-z0-9-]{0,39}$/;
const SEMVER = /^\d+\.\d+\.\d+(-[0-9a-z.-]+)?$/;
const STAGES = new Set(["required", "background"]);
const only = process.argv[2];
const problems = [];
const ids = new Set();

const git = (...args) => {
  try {
    return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
};

for (const name of readdirSync(join(root, "workbenches")).sort()) {
  const dir = join(root, "workbenches", name);
  if (!statSync(dir).isDirectory() || (only && name !== only)) continue;
  const say = (msg) => problems.push(`${name}: ${msg}`);
  let m;
  try {
    m = JSON.parse(readFileSync(join(dir, "workbench.json"), "utf8"));
  } catch (e) {
    say(`workbench.json 读不了：${e.message}`);
    continue;
  }
  if (m.id !== name) say(`id（${m.id}）要和目录名一样`);
  if (!ID.test(m.id ?? "")) say("id 不合法");
  if (ids.has(m.id)) say("id 重复");
  ids.add(m.id);
  if (!SEMVER.test(m.version ?? "")) say("version 要是语义化版本号");
  if (!Number.isInteger(m.framework) || m.framework < 1) say("framework 要是正整数");
  for (const f of ["label", "folder"]) if (typeof m[f] !== "string" || m[f] === "") say(`缺 ${f}`);
  for (const f of ["SKILL.md", "README.md", "CHANGELOG.md"]) if (!existsSync(join(dir, f))) say(`缺 ${f}`);
  if (existsSync(join(dir, "CHANGELOG.md")) && !readFileSync(join(dir, "CHANGELOG.md"), "utf8").includes(`## ${m.version}`)) say(`CHANGELOG.md 里没有 ## ${m.version}`);
  for (const r of m.requires ?? []) {
    if (!ID.test(r.id ?? "")) say(`依赖 id 不合法：${r.id}`);
    if (!STAGES.has(r.stage)) say(`依赖 ${r.id} 的 stage 要是 required 或 background`);
    if (r.from === undefined && typeof r.version !== "string") say(`依赖 ${r.id} 缺 version`);
  }
  const bundle = packDir(dir);
  for (const p of checkBundle(bundle)) say(p);
  // 改了内容就要升版本：上一个 tag <id>@<version> 的包和现在比。
  const tags = (git("tag", "--list", `${m.id}@*`, "--sort=-v:refname") ?? "").split("\n").filter(Boolean);
  if (tags.includes(`${m.id}@${m.version}`)) {
    const listed = git("ls-tree", "-r", "--name-only", `${m.id}@${m.version}`, `workbenches/${name}`);
    if (listed) {
      const files = listed.split("\n").filter((p) => !p.split("/").some((s) => s.startsWith(".") || s === "node_modules")).map((p) => {
        const content = execFileSync("git", ["show", `${m.id}@${m.version}:${p}`], { cwd: root });
        const rel = p.slice(`workbenches/${name}/`.length);
        return { path: rel, content };
      });
      const sameFiles = files.length === bundle.files.length && files.every((f) => bundle.files.some((b) => b.path === f.path && Buffer.from(b.content, "base64").equals(f.content)));
      if (!sameFiles) say(`内容和 tag ${m.id}@${m.version} 不一样了，要升 version（并写 CHANGELOG）`);
    }
  }
  if (problems.every((p) => !p.startsWith(`${name}:`))) console.log(`✓ ${name} ${m.version} · ${bundle.files.length} 个文件 · ${digestOf(bundle).toString("hex").slice(0, 12)}`);
}
if (problems.length > 0) {
  console.error(`\n有问题：\n- ${problems.join("\n- ")}`);
  process.exit(1);
}

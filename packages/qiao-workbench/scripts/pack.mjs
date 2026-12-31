#!/usr/bin/env node
// 打包：待发布副本 dist/staged/<id>（scripts/assets.mjs 生成，依赖地址已填）→ dist/<id>-<version>.json（+ .sha256）。
// 用法：node scripts/pack.mjs <id> [--allow-local]
// 检查：每个自己下载的依赖（没有 from）都有资产、地址是 https（--allow-local 时放过 http://127.0.0.1，只给本地测试用）。
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBundle, digestOf, packDir, stableStringify } from "../lib/bundle.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const id = process.argv[2];
const allowLocal = process.argv.includes("--allow-local");
if (!id) {
  console.error("用法：node scripts/pack.mjs <工作台 id> [--allow-local]");
  process.exit(2);
}
const staged = join(root, "dist", "staged", id);
if (!existsSync(staged)) {
  console.error(`没有 ${staged}：先 node scripts/assets.mjs ${id} <依赖下载地址>`);
  process.exit(1);
}
const bundle = packDir(staged);
const problems = checkBundle(bundle);
for (const req of bundle.manifest.requires ?? []) {
  if (req.from !== undefined) continue;
  const assets = Object.entries(req.assets ?? {});
  if (assets.length === 0) problems.push(`依赖 ${req.id} 没有资产`);
  for (const [plat, a] of assets) {
    for (const x of [a, a.fallback].filter(Boolean)) {
      const local = /^http:\/\/127\.0\.0\.1[:/]/.test(x.url ?? "");
      if (!(String(x.url).startsWith("https://") || (allowLocal && local))) problems.push(`依赖 ${req.id} ${plat} 的地址不是 https：${x.url}`);
      if (!/^[0-9a-f]{64}$/.test(x.sha256 ?? "") || !(x.size > 0)) problems.push(`依赖 ${req.id} ${plat} 缺 sha256 或大小`);
    }
  }
}
if (problems.length > 0) {
  console.error(`包有问题：\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
const { version } = bundle.manifest;
mkdirSync(join(root, "dist"), { recursive: true });
const out = join(root, "dist", `${id}-${version}.json`);
writeFileSync(out, stableStringify(bundle));
const digest = digestOf(bundle).toString("hex");
writeFileSync(`${out}.sha256`, `${digest}\n`);
console.log(`${out}\n  ${bundle.files.length} 个文件 · sha256 ${digest}`);

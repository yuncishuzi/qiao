#!/usr/bin/env node
// 把打好的依赖（dist/deps/*.json）的地址、sha256、大小填进一个工作台清单的 requires[].assets（主文件 xz，zstd 作后备），
// 生成「待发布」的副本 dist/staged/<id>/（源码里的 workbench.json 不动：资产地址只在发布时才定）。
// 用法：node scripts/assets.mjs <id> <base 地址> [--layout release|flat]
//   release（默认）：<base>/wb-<依赖>-<版本>/<文件>（qiao-runtime 的 release，tag wb-<依赖>-<版本>）
//   flat：<base>/<文件>（本地测试服务）
import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [id, base, flag, layoutArg] = process.argv.slice(2);
const layout = flag === "--layout" ? layoutArg : "release";
if (!id || !base || !["release", "flat"].includes(layout)) {
  console.error("用法：node scripts/assets.mjs <id> <base 地址> [--layout release|flat]");
  process.exit(2);
}
const depsDir = join(root, "dist", "deps");
const built = existsSync(depsDir) ? readdirSync(depsDir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(depsDir, f), "utf8"))).filter((b) => b.xz && b.zstd) : [];
const src = join(root, "workbenches", id);
const out = join(root, "dist", "staged", id);
rmSync(out, { recursive: true, force: true });
cpSync(src, out, { recursive: true, filter: (p) => !p.includes(`${id}/test`) });
const manifest = JSON.parse(readFileSync(join(out, "workbench.json"), "utf8"));
const missing = [];
for (const req of manifest.requires ?? []) {
  if (req.from !== undefined) continue;
  const mine = built.filter((b) => b.id === req.id && b.version === req.version);
  if (mine.length === 0) {
    missing.push(`${req.id} ${req.version}`);
    continue;
  }
  const urlOf = (b, file) => (layout === "flat" ? `${base}/${file}` : `${base}/wb-${b.id}-${b.version}/${file}`);
  // 主文件 xz；zstd 作后备（客户端的 xz 解码器加载不了时用）。
  req.assets = Object.fromEntries(mine.map((b) => [b.platform, { url: urlOf(b, b.xz.file), sha256: b.xz.sha256, size: b.xz.size, format: "xz", fallback: { url: urlOf(b, b.zstd.file), sha256: b.zstd.sha256, size: b.zstd.size, format: "zstd" } }]));
}
if (missing.length > 0) {
  console.error(`这些依赖还没打包（dist/deps 里没有）：${missing.join("、")}`);
  process.exit(1);
}
writeFileSync(join(out, "workbench.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`${out}\n${(manifest.requires ?? []).filter((r) => r.assets).map((r) => `  ${r.id} ${r.version}：${Object.keys(r.assets).join(" ")}`).join("\n")}`);

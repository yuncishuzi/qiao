#!/usr/bin/env node
// 打 OpenFilm 依赖包：npm 装 openfilm@<版本>（不要开发依赖），去掉 sourcemap 和类型定义，打成一个包（xz + zstd；各平台通用：
// OpenFilm 的依赖都是纯 JS / WebAssembly，没有原生模块）。
// 用法：node deps/openfilm/build.mjs [openfilm 版本] [打包序号]   → dist/deps/openfilm-<版本>-<序号>.tar.xz / .tar.zst / .json
// 包里是 node_modules/…，装到 runtime/openfilm/<版本>-<序号>/，入口 node_modules/openfilm/bin/openfilm.mjs。
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { collect } from "../../lib/collect.mjs";
import { writeDep } from "../../lib/write-dep.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const version = process.argv[2] ?? "0.5.5";
const pack = process.argv[3] ?? "1";
const stage = mkdtempSync(join(tmpdir(), "openfilm-build-"));
try {
  writeFileSync(join(stage, "package.json"), JSON.stringify({ name: "stage", private: true }));
  execFileSync("npm", ["install", "--omit=dev", "--no-package-lock", "--no-audit", "--no-fund", "--ignore-scripts", `openfilm@${version}`], { cwd: stage, stdio: "inherit" });
  const got = JSON.parse(readFileSync(join(stage, "node_modules", "openfilm", "package.json"), "utf8")).version;
  if (got !== version) throw new Error(`装到的是 ${got}，不是 ${version}`);
  const files = collect(join(stage, "node_modules"), { into: "node_modules", skip: (rel, name) => name.endsWith(".map") || rel === "@types" || rel.startsWith("@types/") || name === ".package-lock.json" || name === ".bin" });
  writeDep({ out: join(root, "dist", "deps"), name: `openfilm-${version}-${pack}`, id: "openfilm", version: `${version}-${pack}`, platform: "any", files });
} finally {
  rmSync(stage, { recursive: true, force: true });
}

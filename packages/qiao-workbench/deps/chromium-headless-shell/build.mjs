#!/usr/bin/env node
// 打无头 Chromium 依赖包（OpenFilm 截帧、导出用，钉住 Playwright 的那一版）：从 Playwright 的 CDN 取各平台的 zip
// （国内要代理：HTTPS_PROXY），按 Playwright 认的目录结构重新打包（xz + zstd，lib/compress.mjs）：
//   chromium_headless_shell-<修订号>/chrome-headless-shell-<平台>/…  + INSTALLATION_COMPLETE + DEPENDENCIES_VALIDATED
// 客户端解到 runtime/chromium-headless-shell/<版本>/，PLAYWRIGHT_BROWSERS_PATH 指向那里。
// 用法：node deps/chromium-headless-shell/build.mjs [平台…]   默认 mac-arm64 mac-x64 win64
// 需要系统的 unzip（只解官方 zip，不用来打包）。
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { collect } from "../../lib/collect.mjs";
import { writeDep } from "../../lib/write-dep.mjs";

// 和 OpenFilm 0.5.5 的 playwright-core 1.64.1 对上（browsers.json：chromium-headless-shell 修订 1248，Chrome 156.0.8078.4）。
const CHROME = "156.0.8078.4";
const REVISION = "1248";
const PACK = "1";
const PLATFORMS = { "mac-arm64": "darwin-arm64", "mac-x64": "darwin-x64", win64: "win32-x64" };
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const wanted = process.argv.slice(2).length > 0 ? process.argv.slice(2) : Object.keys(PLATFORMS);
const out = join(root, "dist", "deps");
mkdirSync(out, { recursive: true });

for (const plat of wanted) {
  if (!PLATFORMS[plat]) throw new Error(`不认识的平台 ${plat}（${Object.keys(PLATFORMS).join(" ")}）`);
  const stage = mkdtempSync(join(tmpdir(), `chs-${plat}-`));
  try {
    const url = `https://cdn.playwright.dev/builds/cft/${CHROME}/${plat}/chrome-headless-shell-${plat}.zip`;
    const zip = join(stage, "shell.zip");
    execFileSync("curl", ["-fL", "--retry", "3", "-o", zip, url], { stdio: "inherit" });
    execFileSync("unzip", ["-q", zip, "-d", join(stage, "x")], { stdio: "inherit" });
    const files = collect(join(stage, "x"), { into: `chromium_headless_shell-${REVISION}`, skip: (_rel, name) => name === ".DS_Store" });
    for (const marker of ["INSTALLATION_COMPLETE", "DEPENDENCIES_VALIDATED"]) files.push({ path: `chromium_headless_shell-${REVISION}/${marker}`, mode: 0o644, content: Buffer.alloc(0) });
    writeDep({ out, name: `chromium-headless-shell-${CHROME}-${PACK}-${PLATFORMS[plat]}`, id: "chromium-headless-shell", version: `${CHROME}-${PACK}`, platform: PLATFORMS[plat], files });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

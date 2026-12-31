#!/usr/bin/env node
// 打「手机」工作台的 Manina 依赖包：从 Manina 官方 GitHub release 取各平台的 tar.gz（国内慢，可设 HTTPS_PROXY），
// 先按官方 SHA256SUMS 校验，再原样（目录结构不变：manina-darwin-<arch>/manina、native/…）重新打成 xz + zstd，
// 发到 qiao-runtime CDN（tag wb-manina-<版本>，scripts/assets.mjs 填地址）。客户端解到 runtime/manina/<版本>/。
// Manina 是 BUSL-1.1（用户 12-11 定：转存到我们的 CDN）；包里带它的 LICENSE、THIRD_PARTY_LICENSES，AirPlay 接收端（GPL-3.0）
// 的源码在官方包的 native/receiver-source/ 里一起转存。
// 用法：node deps/manina/build.mjs [平台…]   默认 darwin-arm64 darwin-x64
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { collect } from "../../lib/collect.mjs";
import { writeDep } from "../../lib/write-dep.mjs";

// 和 workbenches/phone/manina.js 的 MANINA_VERSION、workbench.json 的依赖版本一致。
const VERSION = "0.2.10";
const PACK = "1";
const PLATFORMS = ["darwin-arm64", "darwin-x64"];
const ARCH = { "darwin-arm64": "arm64", "darwin-x64": "x64" };
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const wanted = process.argv.slice(2).length > 0 ? process.argv.slice(2) : PLATFORMS;
const out = join(root, "dist", "deps");
mkdirSync(out, { recursive: true });
const base = `https://github.com/Manina-AI/manina/releases/download/v${VERSION}`;

const stage0 = mkdtempSync(join(tmpdir(), "manina-sums-"));
const sumsFile = join(stage0, "SHA256SUMS");
execFileSync("curl", ["-fL", "--retry", "3", "-o", sumsFile, `${base}/SHA256SUMS`], { stdio: "inherit" });
const sums = readFileSync(sumsFile, "utf8");
rmSync(stage0, { recursive: true, force: true });

for (const plat of wanted) {
  if (!ARCH[plat]) throw new Error(`不认识的平台 ${plat}（${PLATFORMS.join(" ")}）`);
  const asset = `manina-darwin-${ARCH[plat]}.tar.gz`;
  const expected = new RegExp(`^([0-9a-f]{64})\\s+\\*?${asset.replace(/\./g, "\\.")}$`, "m").exec(sums)?.[1];
  if (!expected) throw new Error(`SHA256SUMS 里没有 ${asset}`);
  const stage = mkdtempSync(join(tmpdir(), `manina-${plat}-`));
  try {
    const archive = join(stage, asset);
    execFileSync("curl", ["-fL", "--retry", "3", "-o", archive, `${base}/${asset}`], { stdio: "inherit" });
    const got = createHash("sha256").update(readFileSync(archive)).digest("hex");
    if (got !== expected) throw new Error(`${asset} 校验不对：${got}`);
    mkdirSync(join(stage, "x"));
    execFileSync("tar", ["-xzf", archive, "-C", join(stage, "x")], { stdio: "inherit" });
    const files = collect(join(stage, "x"), { skip: (_rel, name) => name === ".DS_Store" });
    writeDep({ out, name: `manina-${VERSION}-${PACK}-${plat}`, id: "manina", version: `${VERSION}-${PACK}`, platform: plat, files });
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

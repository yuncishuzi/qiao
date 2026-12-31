// 打好的依赖写到 dist/deps：<名字>.tar.xz、<名字>.tar.zst 和描述文件 <名字>.json（scripts/assets.mjs 读它）。
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compressBoth } from "./compress.mjs";
import { createTar } from "./tar.mjs";

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const mb = (n) => (n / 1048576).toFixed(1);

export function writeDep({ out, name, id, version, platform, files }) {
  mkdirSync(out, { recursive: true });
  const tar = createTar(files);
  const { xz, zstd } = compressBoth(tar);
  const describe = (format, buf) => {
    const file = `${name}.tar.${format === "xz" ? "xz" : "zst"}`;
    writeFileSync(join(out, file), buf);
    return { format, file, sha256: sha256(buf), size: buf.length };
  };
  const info = { id, version, platform, unpacked: tar.length, files: files.length, xz: describe("xz", xz), zstd: describe("zstd", zstd) };
  writeFileSync(join(out, `${name}.json`), `${JSON.stringify(info, null, 2)}\n`);
  console.log(`${name}：${files.length} 个文件，tar ${mb(tar.length)} MB → xz ${mb(xz.length)} MB，zstd ${mb(zstd.length)} MB`);
  return info;
}

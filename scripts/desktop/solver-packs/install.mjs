#!/usr/bin/env node
/**
 * 把这里的解法装到一台电脑的 qiao-desktop 目录（<desktopHome>/solvers/<name>/），和以后云端下发后落地的样子一样：
 * solver.json 里补上程序文件的 sha256，插件读的时候核对（lib/solvers.js）。
 *
 * 用法（Mac 上，仓库根目录）：
 *   vendor/dsh/node scripts/desktop/solver-packs/install.mjs "$HOME/Library/Application Support/Qiao/workspaces/<org>/qiao-desktop"
 * 只装某几个：后面再跟名字（merge link …）。装好要重启（或者等插件下次加载）才读到。
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [home, ...only] = process.argv.slice(2);
if (!home) {
  console.error("用法：install.mjs <qiao-desktop 目录> [名字…]");
  process.exit(2);
}
for (const name of await readdir(here, { withFileTypes: true })) {
  if (!name.isDirectory() || (only.length && !only.includes(name.name))) continue;
  const src = join(here, name.name);
  const meta = JSON.parse(await readFile(join(src, "solver.json"), "utf8"));
  const code = await readFile(join(src, meta.main));
  meta.sha256 = createHash("sha256").update(code).digest("hex");
  const dst = join(home, "solvers", name.name);
  await mkdir(dst, { recursive: true });
  // 先写程序再写 solver.json，都是先写临时文件再改名：读的那边不会读到写了一半的。
  // parts（源里写文件名列表）：main 会加载的同目录文件，装的时候换成 { 文件名: sha256 }，插件逐个核对。
  const parts = Array.isArray(meta.parts) ? meta.parts : [];
  if (parts.length) meta.parts = {};
  for (const [file, body] of [...await Promise.all(parts.map(async (f) => [f, await readFile(join(src, f))])), [meta.main, code]]) {
    if (file !== meta.main) meta.parts[file] = createHash("sha256").update(body).digest("hex");
    await writeFile(join(dst, `${file}.tmp`), body, { mode: 0o644 });
    await rename(join(dst, `${file}.tmp`), join(dst, file));
  }
  await writeFile(join(dst, "solver.json.tmp"), `${JSON.stringify(meta, null, 2)}\n`);
  await rename(join(dst, "solver.json.tmp"), join(dst, "solver.json"));
  console.log(`装好 ${name.name}（${meta.sha256.slice(0, 12)}）→ ${dst}`);
}

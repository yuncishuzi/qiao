#!/usr/bin/env node
/**
 * 做法包流水线（设计稿 §8.5，第 1 步：先在本地跑通）。
 *
 *   sources/*.json（改写好的条目 + 出处）+ lib/recipes.js 里内置的保底做法
 *     → 宿主检查（lib/pack.js checkPack，和插件读包时同一套）
 *     → internal/app/plugins/dsh-qiao-desktop/packs/desktop-recipes.json（和以后云端下发同一个格式）
 *     → internal/app/plugins/dsh-qiao-desktop/packs/THIRD_PARTY.md（第三方来源的版权声明和许可证；没有第三方来源就没有这个文件）
 *
 * 用法（Mac 上，仓库根目录）：
 *   vendor/dsh/node scripts/desktop/recipe-packs/build.mjs          生成
 *   vendor/dsh/node scripts/desktop/recipe-packs/build.mjs --check  只核对生成的文件是不是最新（测试里跑）
 * 改了源文件要把 VERSION 加一（插件和云端缓存取 version 大的那份）。
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_RECIPES } from "../../../internal/app/plugins/dsh-qiao-desktop/lib/recipes.js";
import { checkPack, PACK_FORMAT } from "../../../internal/app/plugins/dsh-qiao-desktop/lib/pack.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "../../../internal/app/plugins/dsh-qiao-desktop/packs");

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;
const LICENSES = { MIT };

/** 生成包和第三方声明；不写文件，返回文字。 */
export function build(dir = HERE) {
  const version = Number(readFileSync(join(dir, "VERSION"), "utf8").trim());
  const files = readdirSync(join(dir, "sources")).filter((f) => f.endsWith(".json")).sort();
  const sources = [];
  const recipes = BUILTIN_RECIPES.map((r) => ({ ...r, source: "qiao" }));
  for (const f of files) {
    const doc = JSON.parse(readFileSync(join(dir, "sources", f), "utf8"));
    const s = doc.source;
    if (s.id !== "qiao") {
      if (!LICENSES[s.license]) throw new Error(`${f}：许可证 ${s.license} 没登记，不能收（先确认能商用、署名要求）`);
      if (!s.copyright || !s.url || !s.commit) throw new Error(`${f}：出处要写全（copyright、url、commit）`);
      sources.push({ id: s.id, name: s.name, url: s.url, license: s.license, copyright: s.copyright, commit: s.commit });
    }
    for (const r of doc.recipes) {
      const { from: _from, ...rest } = r;
      recipes.push({ ...rest, source: s.id });
    }
  }
  const raw = { format: PACK_FORMAT, version, sources, recipes };
  const { pack, dropped, why } = checkPack(raw);
  if (!pack) throw new Error(`做法包不合格：${why}`);
  if (dropped.length) throw new Error(`这些条目没过宿主检查：\n${dropped.map((d) => `  ${d.id}：${d.why}`).join("\n")}`);
  // 没有第三方来源就没有声明文件（null）。
  const notice = !sources.length ? null : [
    "# 做法包里的第三方内容",
    "",
    "下面这些来源的内容经过改写（只取应用行为，按 Qiao 的 desktop 指令重写），按各自的许可证使用。",
    "",
    ...sources.flatMap((s) => [
      `## ${s.name}`,
      "",
      `- 来源：${s.url}（commit ${s.commit}）`,
      `- 许可证：${s.license}`,
      `- 用到的条目：${pack.recipes.filter((r) => r.source === s.id).map((r) => r.id).join("、")}`,
      "",
      "```",
      s.copyright,
      "",
      LICENSES[s.license],
      "```",
      "",
    ]),
  ].join("\n");
  return { json: `${JSON.stringify(pack, null, 2)}\n`, notice, pack };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { json, notice, pack } = build();
  if (process.argv.includes("--check")) {
    const same = (f, text) => { try { return readFileSync(join(OUT, f), "utf8") === text; } catch { return text === null; } };
    if (!same("desktop-recipes.json", json) || !same("THIRD_PARTY.md", notice)) {
      console.error("做法包不是最新的：跑一次 scripts/desktop/recipe-packs/build.mjs");
      process.exit(1);
    }
    console.log("做法包是最新的");
  } else {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, "desktop-recipes.json"), json);
    if (notice !== null) writeFileSync(join(OUT, "THIRD_PARTY.md"), notice);
    else rmSync(join(OUT, "THIRD_PARTY.md"), { force: true });
    const by = {};
    for (const r of pack.recipes) by[r.source] = (by[r.source] ?? 0) + 1;
    console.log(`version ${pack.version}：${pack.recipes.length} 份做法（${Object.entries(by).map(([k, v]) => `${k} ${v}`).join("，")}）`);
  }
}

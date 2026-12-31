// 从 src/qiao-ui.js 的 Icons（都来自 Iconify / lucide）生成 src/icons.css：普通网页（工作台、小窗）不用 React 也能用同一套图标。
// 用法：<i class="qu-i" data-icon="close"></i>，颜色跟文字（currentColor），大小跟字号（1em，可以改 font-size 或 width/height）。
// 名字是 Icons 的键转成小写连字符：Close → close、ChevronDown → chevron-down、More → more。
// 改了 Icons 之后跑：node scripts/icons-css.mjs（scripts/build.mjs 也会先跑它）。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "src/qiao-ui.js"), "utf8");
const lp = /const LP = (\{[^}]*\});/.exec(src);
if (!lp) throw new Error("没找到 LP");
const LP = Function(`return ${lp[1]}`)();
const start = src.indexOf("const Icons = {");
const end = src.indexOf("\n\t\t};", start);
if (start < 0 || end < 0) throw new Error("没找到 Icons");
const block = src.slice(start, end);

const kebab = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
const attrs = (o) => Object.entries(o).map(([k, v]) => `${k}="${v}"`).join(" ");
const out = [];
for (const line of block.split("\n")) {
	const m = /^\s*([A-Z][A-Za-z0-9]*): icon\((.*)\),\s*(?:\/\/.*)?$/.exec(line);
	if (!m) continue;
	// 参数是 JS 字面量（自己的源码）：当成数组求值
	const [paths, opts = {}] = Function("LP", `return [${m[2]}]`)(LP);
	const vb = opts.vb || 16;
	const pad = opts.pad || 0;
	const sw = opts.sw || 1.5;
	const body = paths.map((p) => (typeof p === "string" ? `<path d="${p}"/>` : `<${p[0]} ${attrs(p[1])}/>`)).join("");
	const size = vb + 2 * pad;
	// 带上 width / height：WebKit 遇到只有 viewBox 的 SVG 遮罩有时算不出尺寸
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${-pad} ${-pad} ${size} ${size}" fill="none" stroke="#000" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
	out.push(`.qu-i[data-icon="${kebab(m[1])}"] { --qu-i: url("data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, "%27")}"); }`);
}
if (out.length < 10) throw new Error(`只认出 ${out.length} 个图标，格式变了？`);
const css = `/* 生成的文件：scripts/icons-css.mjs 从 src/qiao-ui.js 的 Icons 生成，别手改。 */
/* 普通网页用：<i class="qu-i" data-icon="close"></i>。颜色跟文字，大小 1em。 */
.qu-i {
  display: inline-block;
  flex: none;
  width: 1em;
  height: 1em;
  vertical-align: -0.125em;
  background-color: currentColor;
  /* 拆成逐项写：简写 mask 带 var() 时 WebKit（Qiao 的 Mac 版）会整条作废，只剩一个方块（12-11 实测） */
  -webkit-mask-image: var(--qu-i);
  mask-image: var(--qu-i);
  -webkit-mask-size: contain;
  mask-size: contain;
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
}
${out.join("\n")}
`;
writeFileSync(join(root, "src/icons.css"), css);
console.log(`icons.css: ${out.length} 个图标`);

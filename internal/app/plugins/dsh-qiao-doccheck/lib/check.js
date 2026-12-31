/**
 * .docx / .pptx 的确定性检查（宿主兜底规格 2026-11-25 §2）：不调模型，只放能写成规则、误报少的项。
 *
 *  - 能打开：是完整的 ZIP，主体 XML 能解析；
 *  - 没有空白页（docx：按显式分页符、分节符切开后没有内容的一页）/ 空白幻灯片（没有文字、图片、表格、图表）；
 *  - 标题：docx 正文超过 800 字却没有一个标题算一项；标题层级不跳级（H1 后面直接 H3）；pptx 标题占位符是空的；
 *  - 没有残留占位符：「在此输入」「Lorem ipsum」「XXX」「TODO」「{{」，pptx 另加模板里的「单击此处添加」；
 *  - 图片、图表都在文件里：引用的关系存在、指向的部件在包里且不是空的；外链图片算一项；
 *  - pptx：带文字的文本框超出幻灯片边界（按形状的位置和大小算，容差 1%；组合里的形状坐标系不同，不算；
 *    框里的字有没有溢出框算不准，不做）；
 *  - 字体：正文（标题以外）实际用到的字体不超过 3 种（主题字体 +mn-lt 之类不算）。docx 按每段文字实际生效的字体算：
 *    文字块自己的 → 段落样式（沿 basedOn）→ 文档默认；中文字看 eastAsia，其他字看 ascii。被覆盖掉、没用上的默认字体不算。
 *
 * 问题文字写给模型看（英文），带页码 / 幻灯片序号，最多列前几处。
 */
import { readFileSync, statSync } from "node:fs";
import { extname, posix } from "node:path";

import { ZipTooLargeError, openZip } from "./zip.js";
import { child, children, descendants, find, parseXml, textOf } from "./xml.js";

/** 超过这个大小的文件不查（读进内存太大，也不像是这一轮刚写的普通文档）。 */
export const MAX_BYTES = 200 * 1024 * 1024;
/** docx 正文超过这么多字才要求有标题：短通知、便条没有标题很正常。 */
export const HEADING_MIN_CHARS = 800;
export const MAX_FONTS = 3;
const EACH = 5;

const PLACEHOLDERS = [
  { re: /在此输入/, label: "在此输入" },
  { re: /lorem ipsum/i, label: "Lorem ipsum" },
  { re: /(?<![A-Za-z])X{3,}(?![A-Za-z])/, label: "XXX" },
  { re: /(?<![A-Za-z])TODO(?![A-Za-z])/, label: "TODO" },
  { re: /\{\{/, label: "{{" },
];
const SLIDE_PLACEHOLDERS = [...PLACEHOLDERS, { re: /单击此处添加|click to add/i, label: "单击此处添加" }];

function snippet(text, index) {
  const start = Math.max(0, index - 12);
  return text.slice(start, start + 40).replace(/\s+/g, " ").trim();
}

function placeholderHits(text, patterns = PLACEHOLDERS) {
  const hits = [];
  for (const { re, label } of patterns) {
    const m = re.exec(text);
    if (m !== null) hits.push({ label, near: snippet(text, m.index) });
  }
  return hits;
}

function issue(code, message) {
  return { code, message };
}

function more(list, render) {
  const shown = list.slice(0, EACH).map(render).join("; ");
  return list.length > EACH ? `${shown}; and ${list.length - EACH} more` : shown;
}

// ── 关系（_rels）与引用的部件 ──────────────────────────────────────────────

function relsPath(part) {
  return posix.join(posix.dirname(part), "_rels", `${posix.basename(part)}.rels`);
}

function readRels(zip, part) {
  const path = relsPath(part);
  if (!zip.has(path)) return new Map();
  const tree = parseXml(zip.text(path));
  const map = new Map();
  for (const rel of descendants(tree, "Relationship")) {
    map.set(rel.attrs.Id, { type: rel.attrs.Type ?? "", target: rel.attrs.Target ?? "", external: rel.attrs.TargetMode === "External" });
  }
  return map;
}

function resolveTarget(part, target) {
  if (target.startsWith("/")) return target.slice(1);
  return posix.normalize(posix.join(posix.dirname(part), target));
}

/** 一个部件里图片、图表引用的问题：关系缺了、外链、部件不在或是空的。 */
function mediaProblems(zip, part, tree) {
  const rels = readRels(zip, part);
  const out = [];
  const refs = [];
  for (const node of descendants(tree, ["a:blip", "v:imagedata", "c:chart", "a:imagedata"])) {
    for (const attr of ["r:embed", "r:link", "r:id"]) {
      if (node.attrs[attr] !== undefined && node.attrs[attr] !== "") refs.push({ id: node.attrs[attr], kind: node.name === "c:chart" ? "chart" : "image" });
    }
  }
  for (const ref of refs) {
    const rel = rels.get(ref.id);
    if (rel === undefined) {
      out.push(`${ref.kind} reference ${ref.id} points to nothing`);
      continue;
    }
    if (rel.external) {
      out.push(`${ref.kind} is linked from ${rel.target.slice(0, 80)} instead of embedded`);
      continue;
    }
    const path = resolveTarget(part, rel.target);
    if (!zip.has(path)) out.push(`${ref.kind} ${path} is missing from the file`);
    else if ((zip.size(path) ?? 0) === 0) out.push(`${ref.kind} ${path} is empty`);
  }
  return out;
}

// ── docx ─────────────────────────────────────────────────────────────────

function onOff(node) {
  if (node === undefined) return false;
  const val = node.attrs["w:val"];
  return val === undefined || !["0", "false", "off"].includes(val);
}

function readStyles(zip) {
  const styles = new Map();
  let defaults = {};
  if (!zip.has("word/styles.xml")) return { styles, defaults };
  const tree = parseXml(zip.text("word/styles.xml"));
  const docDefaults = find(tree, "w:docDefaults");
  const defFonts = docDefaults === undefined ? undefined : find(docDefaults, "w:rFonts");
  if (defFonts !== undefined) defaults = fontSlots(defFonts);
  for (const style of descendants(tree, "w:style")) {
    const id = style.attrs["w:styleId"];
    if (id === undefined) continue;
    const name = child(style, "w:name")?.attrs["w:val"] ?? "";
    const outline = find(child(style, "w:pPr"), "w:outlineLvl")?.attrs["w:val"];
    const rFonts = find(child(style, "w:rPr"), "w:rFonts");
    styles.set(id, {
      type: style.attrs["w:type"],
      name,
      basedOn: child(style, "w:basedOn")?.attrs["w:val"],
      outline: outline === undefined ? undefined : Number(outline),
      fonts: rFonts === undefined ? {} : fontSlots(rFonts),
      isDefault: style.attrs["w:default"] === "1" || style.attrs["w:default"] === "true",
    });
  }
  return { styles, defaults };
}

/** 西文、中文两个字体槽。主题字体（w:asciiTheme 等，Word 里压过同一槽的显式字体）记作 THEME，不算数。 */
const SLOTS = [["ascii", "w:ascii", "w:asciiTheme"], ["eastAsia", "w:eastAsia", "w:eastAsiaTheme"]];
const THEME = Symbol("theme");

function fontSlots(rFonts) {
  const slots = {};
  for (const [slot, attr, theme] of SLOTS) {
    const value = rFonts.attrs[attr];
    if (rFonts.attrs[theme] !== undefined) slots[slot] = THEME;
    else if (typeof value === "string" && value.trim() !== "") slots[slot] = value.trim();
  }
  return slots;
}

/** 中日韩文字：这些字用 eastAsia 槽的字体，其他可见字符用 ascii 槽。 */
const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/u;
const NON_CJK = /[^\s\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef\uac00-\ud7af]/u;

/** 样式名 / 大纲级别 → 标题级别：0 是文档标题（Title），1–9 是各级标题，undefined 是正文。 */
function styleLevel(styles, id, depth = 0) {
  const style = styles.get(id);
  if (style === undefined || depth > 10) return undefined;
  const name = style.name.trim().toLowerCase();
  const m = /^(?:heading|标题)\s*(\d)$/.exec(name);
  if (m !== null) return Number(m[1]);
  if (name === "title" || name === "标题") return 0;
  if (style.outline !== undefined && style.outline >= 0 && style.outline <= 8) return style.outline + 1;
  return style.basedOn === undefined ? undefined : styleLevel(styles, style.basedOn, depth + 1);
}

/** 段落样式沿 basedOn 给出的某个槽的字体；样式里都没写时 undefined。 */
function styleFont(styles, id, slot, depth = 0) {
  const style = styles.get(id);
  if (style === undefined || depth > 10) return undefined;
  if (style.fonts[slot] !== undefined) return style.fonts[slot];
  return style.basedOn === undefined ? undefined : styleFont(styles, style.basedOn, slot, depth + 1);
}

/** body 下按顺序的段落和表格（内容控件 w:sdt 展开）。 */
function* blocks(node) {
  for (const item of node.children) {
    if (item.name === "w:p" || item.name === "w:tbl") yield item;
    else if (item.name === "w:sdt") {
      const content = child(item, "w:sdtContent");
      if (content !== undefined) yield* blocks(content);
    }
  }
}

const VISUAL = new Set(["w:drawing", "w:pict", "w:object"]);

export function checkDocx(zip) {
  const issues = [];
  if (!zip.has("word/document.xml")) return [issue("open", "the file has no word/document.xml, so Word cannot open it")];
  const tree = parseXml(zip.text("word/document.xml"));
  const body = find(tree, "w:body");
  if (body === undefined) return [issue("open", "word/document.xml has no body, so Word cannot open it")];
  const { styles, defaults } = readStyles(zip);
  const defaultParagraph = [...styles.entries()].find(([, style]) => style.type === "paragraph" && style.isDefault)?.[0];

  // 分页：显式分页符、段前分页、非连续分节符。
  const pages = [false];
  const newPage = () => pages.push(false);
  const headings = [];
  const bodyFonts = new Set();
  let bodyChars = 0;
  let allText = "";
  for (const block of blocks(body)) {
    if (block.name === "w:tbl") {
      pages[pages.length - 1] = true;
      const text = textOf(block, "w:t");
      bodyChars += text.trim().length;
      allText += `${text}\n`;
      continue;
    }
    const pPr = child(block, "w:pPr");
    if (onOff(child(pPr, "w:pageBreakBefore"))) newPage();
    const styleId = child(pPr, "w:pStyle")?.attrs["w:val"] ?? defaultParagraph;
    const direct = child(pPr, "w:outlineLvl")?.attrs["w:val"];
    const level = direct !== undefined && Number(direct) <= 8 ? Number(direct) + 1 : styleLevel(styles, styleId);
    let text = "";
    for (const node of descendants(block, ["w:t", "w:br", ...VISUAL])) {
      if (node.name === "w:t") {
        const piece = node.children.map((c) => c.text ?? "").join("");
        text += piece;
        if (piece.trim() !== "") pages[pages.length - 1] = true;
      } else if (node.name === "w:br") {
        if (node.attrs["w:type"] === "page") newPage();
      } else pages[pages.length - 1] = true;
    }
    allText += `${text}\n`;
    if (level !== undefined && level >= 1 && text.trim() !== "") headings.push({ level, text: text.trim() });
    if (level === undefined) {
      bodyChars += text.trim().length;
      for (const run of children(block, "w:r").concat(children(block, "w:hyperlink").flatMap((link) => children(link, "w:r")))) {
        const runText = textOf(run, "w:t");
        if (runText.trim() === "") continue;
        const rFonts = find(child(run, "w:rPr"), "w:rFonts");
        const own = rFonts === undefined ? {} : fontSlots(rFonts);
        for (const [slot] of SLOTS) {
          if (!(slot === "eastAsia" ? CJK : NON_CJK).test(runText)) continue;
          const font = own[slot] ?? styleFont(styles, styleId, slot) ?? defaults[slot];
          if (typeof font === "string") bodyFonts.add(font);
        }
      }
    }
    const sect = child(pPr, "w:sectPr");
    if (sect !== undefined && (child(sect, "w:type")?.attrs["w:val"] ?? "nextPage") !== "continuous") newPage();
  }

  if (!pages.some(Boolean)) issues.push(issue("blank", "the document has no content at all"));
  else {
    const blank = pages.map((has, i) => (has ? 0 : i + 1)).filter(Boolean);
    if (blank.length > 0) {
      issues.push(issue("blank", `blank page${blank.length > 1 ? "s" : ""} (counting explicit page and section breaks): ${more(blank, (n) => `page ${n}`)}`));
    }
  }

  if (headings.length === 0 && bodyChars > HEADING_MIN_CHARS) {
    issues.push(issue("headings", `the document has about ${bodyChars} characters of text but no headings (use Heading 1/2/3 styles)`));
  }
  const jumps = [];
  for (let i = 0; i < headings.length; i++) {
    const prev = i === 0 ? 1 : headings[i - 1].level;
    if (headings[i].level > prev + 1) jumps.push({ from: i === 0 ? 0 : prev, ...headings[i] });
  }
  if (jumps.length > 0) {
    issues.push(issue("heading-levels", `heading levels skip: ${more(jumps, (j) => `"${j.text.slice(0, 30)}" is H${j.level} ${j.from === 0 ? "as the first heading" : `right after an H${j.from}`}`)}`));
  }

  for (const name of zip.names) {
    if (/^word\/(header|footer)\d*\.xml$/.test(name)) allText += `${textOf(parseXml(zip.text(name)), "w:t")}\n`;
  }
  const hits = placeholderHits(allText);
  if (hits.length > 0) issues.push(issue("placeholder", `leftover placeholder text: ${more(hits, (h) => `"${h.label}" near "${h.near}"`)}`));

  const media = [];
  for (const name of zip.names) {
    if (name === "word/document.xml" || /^word\/(header|footer)\d*\.xml$/.test(name)) {
      media.push(...mediaProblems(zip, name, name === "word/document.xml" ? tree : parseXml(zip.text(name))));
    }
  }
  if (media.length > 0) issues.push(issue("media", `images or charts not in the file: ${more(media, (m) => m)}`));

  if (bodyFonts.size > MAX_FONTS) {
    issues.push(issue("fonts", `body text uses ${bodyFonts.size} fonts (${[...bodyFonts].join(", ")}); keep it to at most ${MAX_FONTS}`));
  }
  return issues;
}

// ── pptx ─────────────────────────────────────────────────────────────────

function slideParts(zip) {
  const pres = parseXml(zip.text("ppt/presentation.xml"));
  const rels = readRels(zip, "ppt/presentation.xml");
  const size = find(pres, "p:sldSz");
  const parts = [];
  for (const id of descendants(find(pres, "p:sldIdLst"), "p:sldId")) {
    const rel = rels.get(id.attrs["r:id"]);
    if (rel !== undefined) parts.push(resolveTarget("ppt/presentation.xml", rel.target));
  }
  return { parts, width: Number(size?.attrs.cx ?? 0), height: Number(size?.attrs.cy ?? 0) };
}

function placeholderType(shape) {
  const ph = find(child(shape, "p:nvSpPr"), "p:ph");
  return ph === undefined ? undefined : (ph.attrs.type ?? "body");
}

function isTitle(shape) {
  const type = placeholderType(shape);
  return type === "title" || type === "ctrTitle";
}

function slideFonts(shape, into) {
  for (const node of descendants(shape, ["a:latin", "a:ea"])) {
    const face = node.attrs.typeface;
    if (typeof face === "string" && face.trim() !== "" && !face.startsWith("+")) into.add(face.trim());
  }
}

export function checkPptx(zip) {
  if (!zip.has("ppt/presentation.xml")) return [issue("open", "the file has no ppt/presentation.xml, so PowerPoint cannot open it")];
  const { parts, width, height } = slideParts(zip);
  if (parts.length === 0) return [issue("blank", "the presentation has no slides")];
  const issues = [];
  const blank = [];
  const emptyTitles = [];
  const hits = [];
  const overflow = [];
  const media = [];
  const fonts = new Set();
  parts.forEach((part, index) => {
    const n = index + 1;
    if (!zip.has(part)) {
      media.push(`slide ${n} (${part}) is missing from the file`);
      return;
    }
    const tree = parseXml(zip.text(part));
    const tree0 = find(tree, "p:spTree");
    const text = textOf(tree, "a:t");
    const visual = find(tree, "p:pic") !== undefined || find(tree, "p:graphicFrame") !== undefined || find(find(tree, "p:bg"), "a:blip") !== undefined;
    if (text.trim() === "" && !visual) blank.push(n);
    for (const hit of placeholderHits(text, SLIDE_PLACEHOLDERS)) hits.push({ ...hit, n });
    for (const shape of tree0?.children ?? []) {
      if (shape.name === "p:sp" && isTitle(shape) && textOf(shape, "a:t").trim() === "" && text.trim() !== "") emptyTitles.push(n);
      if (shape.name === "p:sp" && !isTitle(shape)) slideFonts(shape, fonts);
      if (shape.name === "p:grpSp") for (const inner of descendants(shape, "p:sp")) if (!isTitle(inner)) slideFonts(inner, fonts);
      if (shape.name !== "p:sp" || width <= 0 || height <= 0) continue;
      const shapeText = textOf(shape, "a:t").trim();
      if (shapeText === "") continue;
      const xfrm = child(child(shape, "p:spPr"), "a:xfrm");
      const off = child(xfrm, "a:off");
      const ext = child(xfrm, "a:ext");
      if (off === undefined || ext === undefined) continue;
      const x = Number(off.attrs.x);
      const y = Number(off.attrs.y);
      const cx = Number(ext.attrs.cx);
      const cy = Number(ext.attrs.cy);
      if (![x, y, cx, cy].every(Number.isFinite)) continue;
      const tx = width * 0.01;
      const ty = height * 0.01;
      if (x < -tx || y < -ty || x + cx > width + tx || y + cy > height + ty) {
        overflow.push({ n, text: shapeText.slice(0, 30) });
      }
    }
    media.push(...mediaProblems(zip, part, tree).map((m) => `slide ${n}: ${m}`));
  });
  if (blank.length > 0) issues.push(issue("blank", `blank slide${blank.length > 1 ? "s" : ""}: ${more(blank, (n) => `slide ${n}`)}`));
  if (emptyTitles.length > 0) issues.push(issue("headings", `empty title placeholder: ${more(emptyTitles, (n) => `slide ${n}`)}`));
  if (hits.length > 0) issues.push(issue("placeholder", `leftover placeholder text: ${more(hits, (h) => `slide ${h.n} "${h.label}" near "${h.near}"`)}`));
  if (overflow.length > 0) issues.push(issue("overflow", `text boxes past the slide edge: ${more(overflow, (o) => `slide ${o.n} "${o.text}"`)}`));
  if (media.length > 0) issues.push(issue("media", `images or charts not in the file: ${more(media, (m) => m)}`));
  if (fonts.size > MAX_FONTS) issues.push(issue("fonts", `body text uses ${fonts.size} fonts (${[...fonts].join(", ")}); keep it to at most ${MAX_FONTS}`));
  return issues;
}

/**
 * 查一个文件。
 * @param path - 绝对路径。
 * @returns 问题列表（空 = 过关）；不是 docx/pptx、文件或解压出来太大时 undefined（不查）。
 */
export function checkFile(path) {
  const ext = extname(path).toLowerCase();
  if (ext !== ".docx" && ext !== ".pptx") return undefined;
  let stat;
  try {
    stat = statSync(path);
  } catch {
    return undefined;
  }
  if (!stat.isFile() || stat.size > MAX_BYTES) return undefined;
  try {
    const zip = openZip(readFileSync(path));
    return ext === ".docx" ? checkDocx(zip) : checkPptx(zip);
  } catch (error) {
    // 解压出来太大（压缩炸弹，或者特别大的文档）：不查，也不让模型去「修」。
    if (error instanceof ZipTooLargeError) return undefined;
    return [issue("open", `the file cannot be opened (${error instanceof Error ? error.message : String(error)})`)];
  }
}

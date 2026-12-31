window.__ModuleLoader__.load({
	id: "dsh-qiao-annotate",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		const ui = require("dsh-qiao-ui");
		let reactDom = null;
		try {
			reactDom = require("react-dom");
		} catch {
			reactDom = null;
		}
		const h = react.createElement;
		const { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } = react;
		//#region 文案
		const NS = "qiaoAnnotate";
		const DICTS = {
			zh: {
				action: "标注",
				"action.on": "退出标注",
				"action.hint": "标注：选中一段文字，写下要怎么改",
				"action.hintSheet": "标注：选中单元格，写下要怎么改",
				"action.hintHtml": "标注：点选页面上的元素或选中文字，写下要怎么改",
				"action.hintPdf": "标注：在页面上拖出一个框，写下要怎么改",
				"pop.region": "第 {page} 页 · 框选区域",
				"pop.cells": "标注 {range}",
				"pop.placeholder": "想怎么改？",
				"pop.hint": "Enter 添加 · Shift+Enter 换行",
				"pop.add": "添加",
				"pop.cancel": "取消",
				"dock.title": "标注 {count} 条",
				"dock.clear": "清空",
				"dock.send": "发送",
				"dock.remove": "删除这条",
				"dock.failed": "没发出去：{message}",
				"card.title": "{count} 条文档标注",
				"card.expand": "展开标注",
				"card.collapse": "收起标注",
				"loc.line": "第 {line} 行",
				"loc.lines": "第 {start}–{end} 行",
				"loc.unknown": "位置未能确定",
				"loc.sheet": "工作表「{sheet}」{range}",
				"loc.page": "第 {page} 页",
				"loc.pageUnknown": "第 {page} 页，位置未能确定，请按原文查找",
				"loc.pageRegion": "第 {page} 页（按截图与框选范围找）",
				"loc.slide": "第 {s} 张幻灯片（slides[{si}]）",
				"loc.slideShapeOnly": "第 {s} 张幻灯片 ·「{name}」（slides[{si}]，shape_id {id}）",
				"loc.docxParagraph": "正文第 {n} 段（doc.paragraphs[{i}]）",
				"loc.docxParagraphs": "正文第 {n}–{m} 段（doc.paragraphs[{i}] 到 [{j}]）",
				"loc.docxCell": "表格 {t} 第 {r} 行第 {c} 列第 {p} 段（doc.tables[{ti}].cell({ri}, {ci}).paragraphs[{pi}]）",
				"loc.slideShape": "第 {s} 张幻灯片 ·「{name}」第 {p} 段（slides[{si}]，shape_id {id}，paragraphs[{pi}]）",
				"loc.slideTable": "第 {s} 张幻灯片 · 表格「{name}」第 {r} 行第 {c} 列（slides[{si}]，shape_id {id}，table.cell({ri}, {ci})）",
				"loc.lineSuffix": "（第 {line} 行）",
				"loc.linesSuffix": "（第 {start}–{end} 行）",
				"msg.intro": "请按下面的标注修改文件，改完简要说明每条是怎么改的。",
				"msg.file": "文件：{path}",
				"msg.unknown": "位置未能确定，请按原文查找",
				"msg.quote": "原文：",
				"msg.note": "意见：",
				"msg.omitted": "…（中间省略 {count} 字）…",
				"msg.empty": "（空白单元格）",
				"msg.element": "元素：",
				"msg.image": "截图：附图 {n}",
				"msg.region": "框选范围：横向 {x0}%–{x1}%，纵向 {y0}%–{y1}%（从页面左上角算）",
				"msg.gridMore": "…（只列出前 20 行、10 列）",
				"msg.footer": "定位说明：行号、单元格地址是标注时的位置；文件若已改动，以「原文」为准。同一文件有多条标注时请从后往前改。"
			},
			en: {
				action: "Annotate",
				"action.on": "Stop annotating",
				"action.hint": "Annotate: select a passage and say how to change it",
				"action.hintSheet": "Annotate: select cells and say how to change them",
				"action.hintHtml": "Annotate: click an element or select text on the page and say how to change it",
				"action.hintPdf": "Annotate: drag a box on the page and say how to change it",
				"pop.region": "Page {page} · boxed area",
				"pop.cells": "Note on {range}",
				"pop.placeholder": "What should change?",
				"pop.hint": "Enter to add · Shift+Enter for a new line",
				"pop.add": "Add",
				"pop.cancel": "Cancel",
				"dock.title": "{count} notes",
				"dock.clear": "Clear",
				"dock.send": "Send",
				"dock.remove": "Remove this note",
				"dock.failed": "Not sent: {message}",
				"card.title": "{count} document notes",
				"card.expand": "Show notes",
				"card.collapse": "Hide notes",
				"loc.line": "line {line}",
				"loc.lines": "lines {start}–{end}",
				"loc.unknown": "location not found",
				"loc.sheet": "sheet \"{sheet}\" {range}",
				"loc.page": "page {page}",
				"loc.pageUnknown": "page {page}, location not found; search for the quoted text",
				"loc.pageRegion": "page {page} (find it by the screenshot and the boxed area)",
				"loc.slide": "slide {s} (slides[{si}])",
				"loc.slideShapeOnly": "slide {s} · \"{name}\" (slides[{si}], shape_id {id})",
				"loc.docxParagraph": "body paragraph {n} (doc.paragraphs[{i}])",
				"loc.docxParagraphs": "body paragraphs {n}–{m} (doc.paragraphs[{i}] to [{j}])",
				"loc.docxCell": "table {t}, row {r}, column {c}, paragraph {p} (doc.tables[{ti}].cell({ri}, {ci}).paragraphs[{pi}])",
				"loc.slideShape": "slide {s} · \"{name}\" paragraph {p} (slides[{si}], shape_id {id}, paragraphs[{pi}])",
				"loc.slideTable": "slide {s} · table \"{name}\" row {r}, column {c} (slides[{si}], shape_id {id}, table.cell({ri}, {ci}))",
				"loc.lineSuffix": " (line {line})",
				"loc.linesSuffix": " (lines {start}–{end})",
				"msg.intro": "Please edit the files as the notes below ask, then briefly say how you handled each one.",
				"msg.file": "File: {path}",
				"msg.unknown": "location not found; search for the quoted text",
				"msg.quote": "Quoted: ",
				"msg.note": "Note: ",
				"msg.omitted": "… ({count} characters omitted) …",
				"msg.empty": "(empty cells)",
				"msg.element": "Element: ",
				"msg.image": "Screenshot: image {n}",
				"msg.region": "Boxed area: {x0}%–{x1}% across, {y0}%–{y1}% down (from the page's top left)",
				"msg.gridMore": "… (first 20 rows and 10 columns only)",
				"msg.footer": "About locations: line numbers and cell addresses are from when the note was made; if the file has changed since, go by the quoted text. When a file has several notes, edit from the last one up."
			}
		};
		//#endregion
		//#region 定位：选中的文字 → 源文件行号
		/**
		 * 渲染后的文字与源码不一样（Markdown 记号、列表序号、链接地址、PDF 的连字与全角字），所以两边都只留字母、数字、汉字，
		 * 按 NFKC 归一后再比。
		 * `map[i]` 是规范化后第 i 个 UTF-16 单元在原文里的位置。
		 */
		const KEEP = /[\p{L}\p{N}]/u;
		function normalize(text) {
			let norm = "";
			const map = [];
			for (let i = 0; i < text.length;) {
				const ch = String.fromCodePoint(text.codePointAt(i));
				if (KEEP.test(ch)) {
					const low = ch.normalize("NFKC").toLowerCase();
					for (let k = 0; k < low.length; k++) map.push(i);
					norm += low;
				}
				i += ch.length;
			}
			return { norm, map };
		}
		/**
		 * 把渲染后看不见、却含字母数字的 Markdown 源码换成等长空格（位置不变）：围栏行与语言标记、引用式链接定义、
		 * 图片、链接地址、脚注引用、HTML 标签、有序列表序号、任务框、HTML 实体。自动链接 `<https://…>` 会显示出来，不动。
		 */
		function blankMarkdownSyntax(source) {
			const blank = (m) => m.replace(/[^\n]/g, " ");
			return source
				.replace(/^ {0,3}(`{3,}|~{3,}).*$/gm, blank)
				.replace(/^ {0,3}\[[^\]\n]+\]:[ \t]*\S.*$/gm, blank)
				.replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, blank)
				.replace(/\]\([^)\n]*\)/g, blank)
				.replace(/\[\^[^\]\n]+\]/g, blank)
				.replace(/<\/?[A-Za-z][\w-]*(?:\s[^>\n]*)?\/?>/g, blank)
				.replace(/^([ \t>]*)\d{1,9}[.)](?=[ \t])/gm, blank)
				.replace(/^([ \t>]*)[-*+][ \t]+\[[ xX]\](?=[ \t])/gm, blank)
				.replace(/&(?:[A-Za-z]+|#\d+|#x[0-9A-Fa-f]+);/g, blank);
		}
		/** 规范化串里 needle 的所有起点（可重叠，与 countOccurrences 一致）。 */
		function occurrences(hay, needle, limit = 10000) {
			const hits = [];
			if (needle === "") return hits;
			for (let at = hay.indexOf(needle); at !== -1 && hits.length < limit; at = hay.indexOf(needle, at + 1)) hits.push(at);
			return hits;
		}
		function countOccurrences(hay, needle) {
			return occurrences(hay, needle).length;
		}
		function lineStarts(text) {
			const starts = [0];
			for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
			return starts;
		}
		/** 原文位置所在的行，从 1 数。 */
		function lineAt(starts, offset) {
			let lo = 0;
			let hi = starts.length - 1;
			while (lo < hi) {
				const mid = (lo + hi + 1) >> 1;
				if (starts[mid] <= offset) lo = mid;
				else hi = mid - 1;
			}
			return lo + 1;
		}
		/**
		 * 在源文件里找选中的文字。同一段文字出现多次时，用它在渲染结果里是第几次出现（`occurrence`，从 0 数）来挑；
		 * 两边出现次数不一致（`total` 是渲染结果里的次数）时按比例换算。
		 * @returns `{ start, end }` 行号（从 1 数），找不到为 null。
		 */
		function locateQuote(source, quote, { markdown = false, occurrence = 0, total = 0 } = {}) {
			const needle = normalize(quote).norm;
			if (needle === "") return null;
			const { norm, map } = normalize(markdown ? blankMarkdownSyntax(source) : source);
			const hits = occurrences(norm, needle);
			if (hits.length === 0) return null;
			let index = occurrence;
			if (total > 0 && total !== hits.length) index = Math.round(occurrence * (hits.length - 1) / Math.max(1, total - 1));
			const at = hits[Math.min(Math.max(index, 0), hits.length - 1)];
			const starts = lineStarts(source);
			return { start: lineAt(starts, map[at]), end: lineAt(starts, map[at + needle.length - 1]) };
		}
		/** 去掉标题里的行内记号，只留显示出来的文字。 */
		function plainHeading(text) {
			return text
				.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
				.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
				.replace(/[*_`~]/g, "")
				.trim();
		}
		/** 某一行之前最近的各级 ATX 标题，如「风险 › 预算」；跳过 frontmatter 与代码块。 */
		function headingPath(source, line) {
			const lines = source.split("\n");
			let from = 0;
			if (/^---\s*$/.test(lines[0] ?? "")) {
				for (let i = 1; i < lines.length; i++) if (/^(---|\.\.\.)\s*$/.test(lines[i])) {
					from = i + 1;
					break;
				}
			}
			const stack = [];
			let fence = null;
			for (let i = from; i < Math.min(line - 1, lines.length); i++) {
				const text = lines[i];
				const f = /^ {0,3}(`{3,}|~{3,})/.exec(text);
				if (f !== null) {
					if (fence === null) fence = f[1];
					else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null;
					continue;
				}
				if (fence !== null) continue;
				const m = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(text);
				if (m === null) continue;
				const level = m[1].length;
				while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
				stack.push({ level, title: plainHeading(m[2]) });
			}
			return stack.map((s) => s.title).filter(Boolean).join(" › ");
		}
		//#endregion
		//#region 定位：表格选区
		/** 列号（从 0 数）→ A、B…Z、AA。 */
		function columnName(index) {
			let name = "";
			for (let n = index; n >= 0; n = Math.floor(n / 26) - 1) name = String.fromCharCode(65 + n % 26) + name;
			return name;
		}
		/** 行列下标（从 0 数）→ `B3` 或 `B3:D8`，与 Excel、openpyxl 的写法一致。 */
		function rangeLabel(rows, cols) {
			const first = `${columnName(cols[0])}${rows[0] + 1}`;
			return rows[0] === rows[1] && cols[0] === cols[1] ? first : `${first}:${columnName(cols[1])}${rows[1] + 1}`;
		}
		/** 名称框里的文字（`B3`、`B3:D8`，可能带 `表名!`）→ 行列下标；整行、整列与认不出的返回 null。 */
		function parseRangeLabel(text) {
			const m = /^(?:.*!)?([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(text.trim());
			if (m === null) return null;
			const col = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
			const c0 = col(m[1]);
			const r0 = Number(m[2]) - 1;
			const c1 = m[3] === void 0 ? c0 : col(m[3]);
			const r1 = m[4] === void 0 ? r0 : Number(m[4]) - 1;
			return { rows: [Math.min(r0, r1), Math.max(r0, r1)], cols: [Math.min(c0, c1), Math.max(c0, c1)] };
		}
		/** fortune-sheet 单元格显示出来的文字：富文本拼起来，其余取格式化后的 `m`，没有再取原值 `v`。 */
		function cellText(cell) {
			if (cell == null) return "";
			if (Array.isArray(cell.ct?.s)) return cell.ct.s.map((part) => part?.v ?? "").join("");
			const value = cell.m ?? cell.v;
			return value == null ? "" : String(value);
		}
		const GRID_ROWS = 20;
		const GRID_COLS = 10;
		/** 选区里的值，一行一行、单元格之间用制表符；最多 20 行 × 10 列，末尾的空行、空格不留。 */
		function gridText(data, rows, cols) {
			const lastRow = Math.min(rows[1], rows[0] + GRID_ROWS - 1);
			const lastCol = Math.min(cols[1], cols[0] + GRID_COLS - 1);
			const lines = [];
			for (let r = rows[0]; r <= lastRow; r++) {
				const cells = [];
				for (let c = cols[0]; c <= lastCol; c++) cells.push(cellText(data?.[r]?.[c]).replace(/[\t\r\n]+/g, " "));
				lines.push(cells.join("\t").replace(/\t+$/, ""));
			}
			while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
			return { text: lines.join("\n"), truncated: rows[1] > lastRow || cols[1] > lastCol };
		}
		/**
		 * CSV / TSV 的第几条记录在源文件的哪几行：预览按 papaparse `header: false, skipEmptyLines: false` 解析，
		 * 表格第 r 行就是第 r 条记录；引号里的换行不算新记录。
		 */
		function csvLines(text, rows) {
			const starts = [1];
			let line = 1;
			let quoted = false;
			for (let i = 0; i < text.length; i++) {
				const ch = text[i];
				if (ch === "\"") quoted = !quoted;
				else if (ch === "\n") {
					line++;
					if (!quoted) starts.push(line);
				}
			}
			if (rows[0] >= starts.length) return null;
			const lastRecord = Math.min(rows[1], starts.length - 1);
			return { start: starts[rows[0]], end: lastRecord + 1 < starts.length ? starts[lastRecord + 1] - 1 : line };
		}
		//#endregion
		//#region 定位：Word、PPT 原文件
		/** 读 zip 的中央目录（Office 文件不用 ZIP64）。 */
		function readZip(bytes) {
			const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
			let end = -1;
			for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) if (view.getUint32(i, true) === 0x06054b50) {
				end = i;
				break;
			}
			if (end === -1) return null;
			const entries = new Map();
			const decoder = new TextDecoder();
			let at = view.getUint32(end + 16, true);
			for (let n = view.getUint16(end + 10, true); n > 0 && at + 46 <= bytes.length && view.getUint32(at, true) === 0x02014b50; n--) {
				const nameLength = view.getUint16(at + 28, true);
				const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
				entries.set(name, { method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), offset: view.getUint32(at + 42, true) });
				at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
			}
			return { bytes, view, entries };
		}
		/** 解出一个条目的文字（deflate 用浏览器自带的 DecompressionStream）；没有这个条目为 null。 */
		async function zipText(zip, name) {
			const entry = zip.entries.get(name);
			if (entry === void 0) return null;
			const { bytes, view } = zip;
			const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
			const raw = bytes.subarray(start, start + entry.size);
			if (entry.method === 0) return new TextDecoder().decode(raw);
			if (entry.method !== 8) return null;
			const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
			return new TextDecoder().decode(await new Response(stream).arrayBuffer());
		}
		const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: "\"", apos: "'" };
		function decodeEntities(text) {
			return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => name[0] === "#" ? String.fromCodePoint(name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1))) : ENTITIES[name] ?? whole);
		}
		/** 够读 Office XML 的极简解析：元素树（name、attrs、children），文字节点为 `{ text }`；不处理 DTD。 */
		function parseXml(xml) {
			const root = { name: "#root", attrs: {}, children: [] };
			const stack = [root];
			const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!(?:[^>]*)>|<(\/?)([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
			for (let m = token.exec(xml); m !== null; m = token.exec(xml)) {
				const top = stack[stack.length - 1];
				if (m[1] !== void 0) top.children.push({ text: m[1] });
				else if (m[6] !== void 0) top.children.push({ text: decodeEntities(m[6]) });
				else if (m[3] === void 0) continue;
				else if (m[2] === "/") {
					if (stack.length > 1) stack.pop();
				} else {
					const attrs = {};
					for (const a of (m[4] ?? "").matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decodeEntities(a[2] ?? a[3]);
					const node = { name: m[3], attrs, children: [] };
					top.children.push(node);
					if (m[5] !== "/") stack.push(node);
				}
			}
			return root;
		}
		const childrenNamed = (node, name) => node.children.filter((child) => child.name === name);
		function descendantsNamed(node, name, out = []) {
			for (const child of node.children ?? []) {
				if (child.name === name) out.push(child);
				if (child.children !== void 0) descendantsNamed(child, name, out);
			}
			return out;
		}
		/** 一段的文字：`textTag` 里的字拼起来，换行、制表符标记换成对应字符。 */
		function runText(node, textTag, breaks) {
			let out = "";
			for (const child of node.children ?? []) {
				if (child.text !== void 0) continue;
				if (child.name === textTag) out += child.children.map((c) => c.text ?? "").join("");
				else if (breaks[child.name] !== void 0) out += breaks[child.name];
				else out += runText(child, textTag, breaks);
			}
			return out;
		}
		const W_BREAKS = { "w:tab": "\t", "w:br": "\n", "w:cr": "\n" };
		const A_BREAKS = { "a:br": "\n" };
		/**
		 * Word 正文按文档顺序拆成可定位的单元：正文段落（python-docx `doc.paragraphs` 的下标，即 body 下直接的 w:p）、
		 * 表格单元格里的段落（`doc.tables[i].cell(行, 网格列)`，合并单元格按 gridSpan 算网格列）；内容控件里的段落
		 * python-docx 不给下标，记为 other，只参与匹配。
		 */
		function docxUnits(documentXml) {
			const body = descendantsNamed(parseXml(documentXml), "w:body")[0];
			if (body === void 0) return [];
			const units = [];
			let paragraph = 0;
			let table = 0;
			for (const child of body.children) {
				if (child.name === "w:p") units.push({ kind: "p", paragraph: paragraph++, text: runText(child, "w:t", W_BREAKS) });
				else if (child.name === "w:tbl") {
					const t = table++;
					childrenNamed(child, "w:tr").forEach((tr, row) => {
						let col = 0;
						for (const tc of childrenNamed(tr, "w:tc")) {
							const span = Number(descendantsNamed(tc, "w:gridSpan")[0]?.attrs["w:val"] ?? 1) || 1;
							childrenNamed(tc, "w:p").forEach((p, index) => units.push({ kind: "cell", table: t, row, col, paragraph: index, text: runText(p, "w:t", W_BREAKS) }));
							for (const nested of childrenNamed(tc, "w:tbl")) for (const p of descendantsNamed(nested, "w:p")) units.push({ kind: "other", text: runText(p, "w:t", W_BREAKS) });
							col += span;
						}
					});
				} else for (const p of descendantsNamed(child, "w:p")) units.push({ kind: "other", text: runText(p, "w:t", W_BREAKS) });
			}
			return units;
		}
		/** 形状的 id 与名字（python-pptx 的 shape_id、name），取它自己的 cNvPr。 */
		function shapeInfo(node) {
			const props = descendantsNamed(node, "p:cNvPr")[0]?.attrs ?? {};
			return { id: Number(props.id) || null, name: props.name ?? "" };
		}
		/** 一张幻灯片里的文字单元：文本框的段落（含组合里的形状）与表格单元格，带形状的 id、名字。 */
		function pptxUnits(slideXml) {
			const tree = descendantsNamed(parseXml(slideXml), "p:spTree")[0];
			const units = [];
			const walk = (container) => {
				for (const child of container.children ?? []) {
					if (child.name === "p:grpSp") walk(child);
					else if (child.name === "p:sp") {
						const info = shapeInfo(child);
						for (const body of childrenNamed(child, "p:txBody")) childrenNamed(body, "a:p").forEach((p, index) => units.push({ kind: "shape", ...info, paragraph: index, text: runText(p, "a:t", A_BREAKS) }));
					} else if (child.name === "p:graphicFrame") {
						const info = shapeInfo(child);
						for (const tbl of descendantsNamed(child, "a:tbl")) childrenNamed(tbl, "a:tr").forEach((tr, row) => childrenNamed(tr, "a:tc").forEach((tc, col) => {
							for (const p of descendantsNamed(tc, "a:p")) units.push({ kind: "table", ...info, row, col, text: runText(p, "a:t", A_BREAKS) });
						}));
					}
				}
			};
			if (tree !== void 0) walk(tree);
			return units;
		}
		const SHAPE_TAGS = new Set(["p:sp", "p:pic", "p:cxnSp", "p:graphicFrame", "p:grpSp"]);
		const emu = (value) => {
			const n = Number(value);
			return Number.isFinite(n) ? n : 0;
		};
		/** 形状的位置与大小（EMU）；组合另带子坐标系（chOff / chExt）。占位符没写 xfrm（继承版式）时为 null。 */
		function frameOf(node) {
			const table = node.name === "p:graphicFrame";
			const holder = table ? node : childrenNamed(node, node.name === "p:grpSp" ? "p:grpSpPr" : "p:spPr")[0];
			const xfrm = holder === void 0 ? void 0 : childrenNamed(holder, table ? "p:xfrm" : "a:xfrm")[0];
			const off = xfrm === void 0 ? void 0 : childrenNamed(xfrm, "a:off")[0]?.attrs;
			const ext = xfrm === void 0 ? void 0 : childrenNamed(xfrm, "a:ext")[0]?.attrs;
			if (off === void 0 || ext === void 0) return null;
			const frame = { x: emu(off.x), y: emu(off.y), w: emu(ext.cx), h: emu(ext.cy) };
			const chOff = childrenNamed(xfrm, "a:chOff")[0]?.attrs;
			const chExt = childrenNamed(xfrm, "a:chExt")[0]?.attrs;
			if (chOff !== void 0 && chExt !== void 0) frame.child = { x: emu(chOff.x), y: emu(chOff.y), w: emu(chExt.cx) || 1, h: emu(chExt.cy) || 1 };
			return frame;
		}
		/** 一张幻灯片上各形状在幻灯片坐标里的框（组合里的按组合的子坐标系换算），组合本身也算一个。 */
		function pptxShapeBoxes(slideXml) {
			const tree = descendantsNamed(parseXml(slideXml), "p:spTree")[0];
			const boxes = [];
			const walk = (container, place) => {
				for (const child of container.children ?? []) {
					if (!SHAPE_TAGS.has(child.name)) continue;
					const frame = frameOf(child);
					const box = frame === null ? null : place(frame);
					if (box !== null) boxes.push({ ...shapeInfo(child), group: child.name === "p:grpSp", ...box });
					if (child.name !== "p:grpSp") continue;
					const space = frame?.child;
					walk(child, box === null || space === void 0 ? place : (f) => ({
						x: box.x + (f.x - space.x) * box.w / space.w,
						y: box.y + (f.y - space.y) * box.h / space.h,
						w: f.w * box.w / space.w,
						h: f.h * box.h / space.h
					}));
				}
			};
			if (tree !== void 0) walk(tree, (f) => ({ x: f.x, y: f.y, w: f.w, h: f.h }));
			return boxes;
		}
		/** 框选最像哪个形状：重叠部分占框与占形状的比例取平均，低于 0.2 算没框住形状。 */
		function pickShape(boxes, rect) {
			const area = rect.w * rect.h;
			if (!(area > 0)) return null;
			let best = null;
			for (const box of boxes) {
				if (!(box.w > 0 && box.h > 0)) continue;
				const ix = Math.min(rect.x + rect.w, box.x + box.w) - Math.max(rect.x, box.x);
				const iy = Math.min(rect.y + rect.h, box.y + box.h) - Math.max(rect.y, box.y);
				if (ix <= 0 || iy <= 0) continue;
				const score = (ix * iy / area + ix * iy / (box.w * box.h)) / 2;
				if (best === null || score > best.score) best = { box, score };
			}
			return best !== null && best.score >= 0.2 ? best.box : null;
		}
		/** 幻灯片尺寸（EMU），PDF 页面与它同比例。 */
		function slideSize(presentationXml) {
			const attrs = descendantsNamed(parseXml(presentationXml), "p:sldSz")[0]?.attrs;
			const cx = Number(attrs?.cx);
			const cy = Number(attrs?.cy);
			return cx > 0 && cy > 0 ? { cx, cy } : null;
		}
		/** 幻灯片的顺序（presentation.xml 的 sldIdLst，不按文件名）：`[{ index, path }]`，path 是 zip 里的条目名。 */
		function slideOrder(presentationXml, relsXml) {
			const targets = new Map(descendantsNamed(parseXml(relsXml), "Relationship").map((rel) => [rel.attrs.Id, rel.attrs.Target]));
			return descendantsNamed(parseXml(presentationXml), "p:sldId").map((sld, index) => {
				const target = targets.get(sld.attrs["r:id"]) ?? "";
				const parts = [];
				for (const part of (target.startsWith("/") ? target.slice(1) : `ppt/${target}`).split("/")) {
					if (part === "..") parts.pop();
					else if (part !== "." && part !== "") parts.push(part);
				}
				return { index, path: parts.join("/") };
			});
		}
		function commonSuffix(a, b) {
			let n = 0;
			while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
			return n;
		}
		function commonPrefix(a, b) {
			let n = 0;
			while (n < a.length && n < b.length && a[n] === b[n]) n++;
			return n;
		}
		/**
		 * 在单元里找 PDF 上选中的文字：所有单元的文字连成一串比；出现多次时，用 PDF 上选区前后的文字打分，最像的一处胜出；
		 * 分数并列（分不出来）返回 null。
		 * @returns 选区起止所在的单元 `{ first, last }`。
		 */
		function matchUnits(units, quote, before = "", after = "") {
			const needle = normalize(quote).norm;
			if (needle === "") return null;
			let stream = "";
			const owner = [];
			units.forEach((unit, index) => {
				const norm = normalize(unit.text).norm;
				stream += norm;
				for (let k = 0; k < norm.length; k++) owner.push(index);
			});
			const hits = occurrences(stream, needle);
			if (hits.length === 0) return null;
			const head = normalize(before).norm.slice(-60);
			const tail = normalize(after).norm.slice(0, 60);
			let best = null;
			let tie = false;
			for (const at of hits) {
				const score = commonSuffix(stream.slice(Math.max(0, at - 60), at), head) + commonPrefix(stream.slice(at + needle.length, at + needle.length + 60), tail);
				if (best === null || score > best.score) {
					best = { at, score };
					tie = false;
				} else if (score === best.score) tie = true;
			}
			if (tie) return null;
			return { first: units[owner[best.at]], last: units[owner[best.at + needle.length - 1]] };
		}
		/** Word：选区 → 段落或表格单元格。 */
		function locateDocx(documentXml, quote, before, after) {
			const hit = matchUnits(docxUnits(documentXml), quote, before, after);
			if (hit === null || hit.first.kind === "other") return null;
			if (hit.first.kind === "cell") return { kind: "cell", table: hit.first.table, row: hit.first.row, col: hit.first.col, paragraph: hit.first.paragraph };
			return { kind: "p", paragraph: hit.first.paragraph, to: hit.last.kind === "p" ? hit.last.paragraph : hit.first.paragraph };
		}
		/**
		 * PPT：第 page 页是第 page 张不隐藏的幻灯片（LibreOffice 导出 PDF 时跳过隐藏的）。框里有字先按字找（这一张找不到再全文找），
		 * 定位到段落；没字或对不上时按框的位置找框住的形状，什么都没框住就是这张幻灯片本身（比如改背景）。
		 * @param slides - 按顺序的 `[{ index, xml }]`。
		 * @param options - `quote`、`before`、`after`（PDF 上的字与前后文），`region`（框，页面比例 0–1），`size`（幻灯片 EMU）。
		 */
		function locatePptx(slides, page, { quote = "", before = "", after = "", region = null, size = null } = {}) {
			const parsed = slides.map((slide) => ({ index: slide.index, xml: slide.xml, hidden: /<p:sld\b[^>]*\bshow="(?:0|false)"/.test(slide.xml), units: pptxUnits(slide.xml) }));
			const search = (list) => matchUnits(list.flatMap((slide) => slide.units.map((unit) => ({ ...unit, slide: slide.index }))), quote, before, after);
			const target = parsed.filter((slide) => !slide.hidden)[page - 1];
			const hit = normalize(quote).norm === "" ? null : (target === void 0 ? null : search([target])) ?? search(parsed);
			if (hit !== null) {
				const { kind, slide, id, name } = hit.first;
				return kind === "table" ? { kind, slide, id, name, row: hit.first.row, col: hit.first.col } : { kind, slide, id, name, paragraph: hit.first.paragraph };
			}
			if (region === null || size === null || target === void 0) return null;
			const box = pickShape(pptxShapeBoxes(target.xml), { x: region.x0 * size.cx, y: region.y0 * size.cy, w: (region.x1 - region.x0) * size.cx, h: (region.y1 - region.y0) * size.cy });
			return box === null ? { kind: "slide", slide: target.index } : { kind: "shape", slide: target.index, id: box.id, name: box.name, paragraph: null };
		}
		/**
		 * 原文件字节 → 位置；不是 zip（老格式 doc、ppt）或对不上为 null。
		 * @param options - `{ page, quote, before, after, region }`。
		 */
		async function locateOffice(format, bytes, { page, quote = "", before = "", after = "", region = null }) {
			const zip = readZip(bytes);
			if (zip === null) return null;
			if (format === "docx") {
				if (normalize(quote).norm === "") return null;
				const xml = await zipText(zip, "word/document.xml");
				return xml === null ? null : locateDocx(xml, quote, before, after);
			}
			const presentation = await zipText(zip, "ppt/presentation.xml");
			const rels = await zipText(zip, "ppt/_rels/presentation.xml.rels");
			if (presentation === null || rels === null) return null;
			const slides = [];
			for (const { index, path } of slideOrder(presentation, rels)) {
				const xml = await zipText(zip, path);
				if (xml !== null) slides.push({ index, xml });
			}
			return locatePptx(slides, page, { quote, before, after, region, size: slideSize(presentation) });
		}
		/** 预览是 PDF 的文件：docx、pptx 能换回原文件位置，其余（pdf、老格式、odt 等）只给页码。 */
		function officeFormat(path) {
			const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
			return ext === "docx" || ext === "pptx" || ext === "pdf" ? ext : "other";
		}
		//#endregion
		//#region 定位：HTML 元素
		/** 这些元素的内容是纯文本，里面的 `<` 不是标签。 */
		const RAW_TEXT = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript", "plaintext"]);
		/**
		 * 给源码里每个开始标签打上 `data-qiao-src="<行号>"`，只在标签名后面插入，其余原样保留；注释、`<!…>`、结束标签
		 * 和纯文本元素的内容不动。不是完整的 HTML 解析，只认标签边界（属性值里的 `>` 按引号跳过）。
		 */
		function tagSourceLines(html) {
			const n = html.length;
			let out = "";
			let line = 1;
			let i = 0;
			const advance = (to) => {
				for (let k = i; k < to; k++) if (html.charCodeAt(k) === 10) line++;
				out += html.slice(i, to);
				i = to;
			};
			while (i < n) {
				const lt = html.indexOf("<", i);
				if (lt === -1) {
					advance(n);
					break;
				}
				advance(lt);
				if (html.startsWith("<!--", i)) {
					const end = html.indexOf("-->", i + 4);
					advance(end === -1 ? n : end + 3);
					continue;
				}
				const next = html[i + 1];
				if (next === "!" || next === "?" || next === "/") {
					const end = html.indexOf(">", i + 1);
					advance(end === -1 ? n : end + 1);
					continue;
				}
				const m = /^<([A-Za-z][A-Za-z0-9:-]*)/.exec(html.slice(i, i + 80));
				if (m === null) {
					advance(i + 1);
					continue;
				}
				out += `<${m[1]} data-qiao-src="${line}"`;
				i += m[0].length;
				let j = i;
				let quote = null;
				for (; j < n; j++) {
					const ch = html[j];
					if (quote !== null) {
						if (ch === quote) quote = null;
					} else if (ch === "\"" || ch === "'") quote = ch;
					else if (ch === ">") break;
				}
				const selfClosing = html[j - 1] === "/";
				advance(Math.min(n, j + 1));
				const name = m[1].toLowerCase();
				if (RAW_TEXT.has(name) && !selfClosing) {
					const close = new RegExp(`</${name}`, "ig");
					close.lastIndex = i;
					const found = close.exec(html);
					advance(found === null ? n : found.index);
				}
			}
			return out;
		}
		/** 与内置基础模式同一套限制，只多放行带 nonce 的选取脚本：页面自己的脚本、内联事件、javascript: 都不跑。 */
		function staticPolicy(nonce) {
			return `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`;
		}
		/**
		 * 选取描边的颜色。sandbox iframe 里读不到页面的 --qu-* 令牌，由外面在这里求出实际值（rgb / color() 字符串）传进去，
		 * 主题变了再经 postMessage 送一次。用 qiao-ui 的 info 蓝：iframe 里是用户自己的网页（不跟深浅色），蓝色在黑白页面上都看得见。
		 */
		const PICK_COLOR_EXPR = {
			hover: "var(--qu-info)",
			hoverFill: "color-mix(in srgb, var(--qu-info) 8%, transparent)",
			mark: "var(--qu-info-text)",
			markFill: "color-mix(in srgb, var(--qu-info-text) 14%, transparent)"
		};
		/** 在当前页面上把 PICK_COLOR_EXPR 求成实际颜色；求不出（没有 document）时返回 null，选取脚本用系统高亮色。 */
		function pickColors(doc = typeof document === "undefined" ? null : document) {
			if (doc === null || doc.body === null) return null;
			const probe = doc.createElement("span");
			probe.setAttribute("aria-hidden", "true");
			probe.style.cssText = "position:absolute;width:0;height:0;overflow:hidden;visibility:hidden";
			doc.body.appendChild(probe);
			try {
				const out = {};
				for (const [key, expr] of Object.entries(PICK_COLOR_EXPR)) {
					probe.style.color = "";
					probe.style.color = expr;
					out[key] = doc.defaultView.getComputedStyle(probe).color;
				}
				return out;
			} finally {
				probe.remove();
			}
		}
		/**
		 * 在 iframe 里运行的选取脚本（以源码字符串注入，不能引用外面的变量）。悬停描边，点击选中元素并拦住它的默认动作
		 * （链接、提交），拖选文字则报文字选区；只经 postMessage 把结果交给外面，外面不往里传回调。
		 * colors 是外面求好的描边色（pickColors），主题变了外面发 { type: "theme", colors } 换掉。
		 */
		function pickerMain(token, colors) {
			let tint = colors ?? { hover: "Highlight", hoverFill: "color-mix(in srgb, Highlight 8%, transparent)", mark: "Highlight", markFill: "color-mix(in srgb, Highlight 14%, transparent)" };
			const post = (data) => parent.postMessage(Object.assign({ source: "qiao-annotate", token }, data), "*");
			let hover = null;
			let mark = null;
			const paint = (el, css) => Object.assign(el.style, css);
			const ensure = () => {
				if (hover !== null || document.documentElement === null) return;
				hover = document.createElement("div");
				mark = document.createElement("div");
				for (const el of [hover, mark]) {
					el.setAttribute("data-qiao-overlay", "");
					paint(el, { position: "fixed", pointerEvents: "none", zIndex: "2147483647", boxSizing: "border-box", borderRadius: "3px", display: "none" });
					document.documentElement.appendChild(el);
				}
				recolor();
			};
			const recolor = () => {
				if (hover === null) return;
				paint(hover, { outline: `1.5px solid ${tint.hover}`, background: tint.hoverFill });
				paint(mark, { outline: `2px solid ${tint.mark}`, background: tint.markFill });
			};
			const place = (el, target) => {
				const r = target.getBoundingClientRect();
				paint(el, { display: "block", left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
			};
			const own = (el) => el?.closest?.("[data-qiao-overlay]") != null;
			const elementOf = (node) => (node?.nodeType === 1 ? node : node?.parentElement ?? null);
			const lineOf = (node) => {
				const el = elementOf(node)?.closest("[data-qiao-src]");
				const line = el == null ? NaN : Number(el.getAttribute("data-qiao-src"));
				return Number.isFinite(line) ? line : null;
			};
			const selectorOf = (target) => {
				const parts = [];
				for (let el = target; el !== null && el.nodeType === 1 && el !== document.documentElement; el = el.parentElement) {
					if (el.id) {
						parts.unshift(`#${CSS.escape(el.id)}`);
						break;
					}
					let part = el.localName;
					const classes = [...el.classList].slice(0, 2);
					if (classes.length > 0) part += `.${classes.map((name) => CSS.escape(name)).join(".")}`;
					const siblings = el.parentElement === null ? [] : [...el.parentElement.children].filter((other) => other.localName === el.localName);
					if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(el) + 1})`;
					parts.unshift(part);
					if (el.localName === "body") break;
				}
				return parts.join(" > ");
			};
			const snippet = (el) => {
				const copy = el.cloneNode(true);
				for (const node of [copy, ...copy.querySelectorAll("[data-qiao-src]")]) node.removeAttribute?.("data-qiao-src");
				const html = copy.outerHTML;
				return html.length > 600 ? `${html.slice(0, 600)}…` : html;
			};
			const rectOf = (target) => {
				const r = target.getBoundingClientRect();
				return { left: r.left, top: r.top, bottom: r.bottom };
			};
			let lastText = 0;
			addEventListener("mousemove", (event) => {
				ensure();
				const target = elementOf(event.target);
				if (hover === null || target === null || own(target)) return;
				place(hover, target);
			}, true);
			document.addEventListener("mouseleave", () => {
				if (hover !== null) hover.style.display = "none";
			});
			addEventListener("mouseup", () => {
				const selection = getSelection();
				if (selection === null || selection.isCollapsed || selection.rangeCount === 0) return;
				const quote = selection.toString().trim();
				if (quote === "") return;
				const range = selection.getRangeAt(0);
				const el = elementOf(range.startContainer);
				lastText = Date.now();
				if (mark !== null) mark.style.display = "none";
				post({ type: "pick", mode: "text", line: lineOf(range.startContainer), selector: el === null ? "" : selectorOf(el), quote, rect: rectOf(range) });
			}, true);
			addEventListener("click", (event) => {
				const target = elementOf(event.target);
				if (target === null || own(target)) return;
				event.preventDefault();
				event.stopImmediatePropagation();
				// 拖选文字结束时也会触发 click，那一次已经按文字报过了。
				if (Date.now() - lastText < 400) return;
				ensure();
				if (mark !== null) place(mark, target);
				post({ type: "pick", mode: "element", line: lineOf(target), selector: selectorOf(target), tag: target.localName, text: (target.innerText || target.textContent || "").trim().slice(0, 200), quote: snippet(target), rect: rectOf(target) });
			}, true);
			addEventListener("submit", (event) => event.preventDefault(), true);
			addEventListener("keydown", (event) => {
				if (event.key === "Escape") post({ type: "cancel" });
			}, true);
			addEventListener("message", (event) => {
				if (event.data?.source !== "qiao-annotate-host" || event.data.token !== token) return;
				if (event.data.type === "clear" && mark !== null) mark.style.display = "none";
				if (event.data.type === "theme" && event.data.colors !== null && typeof event.data.colors === "object") {
					tint = Object.assign({}, tint, event.data.colors);
					recolor();
				}
			});
		}
		function randomToken() {
			const bytes = new Uint8Array(12);
			crypto.getRandomValues(bytes);
			return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
		}
		const MAX_ASSETS = 64;
		/** 交互模式与内置预览一样，把同目录下直接引用的 .js、.css 内联进来（opaque 源的 iframe 读不到工作区文件）。 */
		async function inlineAssets(doc, readAsset) {
			let count = 0;
			for (const el of [...doc.querySelectorAll("script[src],link[href]")]) {
				const script = el.localName === "script";
				const type = (el.getAttribute("type") ?? "").trim().toLowerCase();
				if (script && !["", "text/javascript", "application/javascript"].includes(type)) continue;
				if (!script && !(el.getAttribute("rel") ?? "").toLowerCase().split(/\s+/).includes("stylesheet")) continue;
				const reference = el.getAttribute(script ? "src" : "href");
				const cut = reference.search(/[?#]/);
				const path = cut === -1 ? reference : reference.slice(0, cut);
				if (/^(?:[a-z][a-z\d+.-]*:|[/\\#?])/i.test(reference) || !(script ? /\.js$/i : /\.css$/i).test(path) || count >= MAX_ASSETS) continue;
				let text = null;
				try {
					text = await readAsset(decodeURIComponent(path));
				} catch {
					text = null;
				}
				if (text === null) continue;
				count++;
				const replacement = doc.createElement(script ? "script" : "style");
				if (script) {
					for (const attribute of el.attributes) if (attribute.name !== "src") replacement.setAttribute(attribute.name, attribute.value);
					replacement.textContent = text.replace(/<\/script/gi, "<\\/script");
				} else {
					for (const name of ["media", "data-qiao-src"]) if (el.hasAttribute(name)) replacement.setAttribute(name, el.getAttribute(name));
					replacement.textContent = text;
				}
				el.replaceWith(replacement);
			}
		}
		/**
		 * 标注模式下我们自己 iframe 的文档：源码打上行号，选取脚本放在 head 最前面。在父页面用 DOMParser 解析（不执行任何东西）。
		 * `scripts` 跟随内置预览当前的模式：内置是基础模式（不跑脚本）时，这里也用 CSP 只放行选取脚本。
		 */
		async function buildAnnotateDocument({ html, scripts, token, nonce, readAsset, colors = null }) {
			const doc = new DOMParser().parseFromString(tagSourceLines(html), "text/html");
			let first = null;
			if (scripts) {
				if (doc.querySelector("base[href]") === null) await inlineAssets(doc, readAsset);
			} else {
				for (const meta of doc.querySelectorAll("meta[http-equiv]")) meta.remove();
				first = doc.createElement("meta");
				first.setAttribute("http-equiv", "Content-Security-Policy");
				first.setAttribute("content", staticPolicy(nonce));
				doc.head.prepend(first);
			}
			const picker = doc.createElement("script");
			picker.setAttribute("nonce", nonce);
			picker.textContent = `(${pickerMain.toString()})(${JSON.stringify(token)}, ${JSON.stringify(colors).replace(/</g, "\\u003c")});`;
			if (first === null) doc.head.prepend(picker);
			else first.after(picker);
			return `<!doctype html>${doc.documentElement.outerHTML}`;
		}
		//#endregion
		//#region 拼给 agent 的文本
		const QUOTE_MAX = 400;
		function truncateQuote(t, quote) {
			if (quote.length <= QUOTE_MAX) return quote;
			const head = quote.slice(0, 200);
			const tail = quote.slice(-150);
			return `${head}\n${t("msg.omitted", { count: quote.length - head.length - tail.length })}\n${tail}`;
		}
		function locationLabel(t, item) {
			if (item.kind === "office") {
				const at = item.location;
				if (at == null) {
					if (item.format === "pdf") return t("loc.page", { page: item.page });
					return item.quote ? t("loc.pageUnknown", { page: item.page }) : t("loc.pageRegion", { page: item.page });
				}
				if (at.kind === "slide") return t("loc.slide", { s: at.slide + 1, si: at.slide });
				if (at.kind === "p") return at.to > at.paragraph ? t("loc.docxParagraphs", { n: at.paragraph + 1, m: at.to + 1, i: at.paragraph, j: at.to }) : t("loc.docxParagraph", { n: at.paragraph + 1, i: at.paragraph });
				if (at.kind === "cell") return t("loc.docxCell", { t: at.table + 1, r: at.row + 1, c: at.col + 1, p: at.paragraph + 1, ti: at.table, ri: at.row, ci: at.col, pi: at.paragraph });
				if (at.kind === "table") return t("loc.slideTable", { s: at.slide + 1, si: at.slide, id: at.id, name: at.name, r: at.row + 1, c: at.col + 1, ri: at.row, ci: at.col });
				if (at.paragraph == null) return t("loc.slideShapeOnly", { s: at.slide + 1, si: at.slide, id: at.id, name: at.name });
				return t("loc.slideShape", { s: at.slide + 1, si: at.slide, id: at.id, name: at.name, p: at.paragraph + 1, pi: at.paragraph });
			}
			if (item.kind === "html") {
				const line = item.start == null ? t("loc.unknown") : t("loc.line", { line: item.start });
				return item.selector ? `${line} · ${item.selector}` : line;
			}
			if (item.kind === "sheet") {
				const where = item.sheet ? t("loc.sheet", { sheet: item.sheet, range: item.range }) : item.range;
				if (item.lines == null) return where;
				return where + (item.lines.start === item.lines.end ? t("loc.lineSuffix", { line: item.lines.start }) : t("loc.linesSuffix", { start: item.lines.start, end: item.lines.end }));
			}
			if (item.start == null) return t("loc.unknown");
			return item.start === item.end ? t("loc.line", { line: item.start }) : t("loc.lines", { start: item.start, end: item.end });
		}
		function quoteBlock(t, quote, label = t("msg.quote")) {
			if (quote === "") return `${label}${t("msg.empty")}`;
			const text = truncateQuote(t, quote);
			if (!text.includes("\n")) return `${label}「${text}」`;
			const fence = text.includes("```") ? "~~~~" : "```";
			return `${label}\n${fence}\n${text}\n${fence}`;
		}
		/** 发出去的顺序：同一文件的标注归在一起（按第一次出现的顺序），文件内按行号（页码）排，定位不到的排最后。附图按这个顺序编号。 */
		function orderedAnnotations(items) {
			const groups = new Map();
			for (const item of items) {
				if (!groups.has(item.path)) groups.set(item.path, []);
				groups.get(item.path).push(item);
			}
			return [...groups.values()].flatMap((list) => [...list].sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity)));
		}
		const percent = (value) => Math.round(value * 100);
		function formatAnnotations(t, items) {
			const out = [t("msg.intro")];
			let path = null;
			let figure = 0;
			let n = 0;
			for (const item of orderedAnnotations(items)) {
				if (item.path !== path) {
					path = item.path;
					out.push("", t("msg.file", { path }));
				}
				{
					n++;
					const located = item.kind === "sheet" || item.kind === "html" || item.kind === "office" || item.start != null;
					const where = located ? `${locationLabel(t, item)}${item.heading ? `（${item.heading}）` : ""}` : t("msg.unknown");
					out.push(`[${n}] ${where}`);
					if (item.region != null) out.push(t("msg.region", { x0: percent(item.region.x0), x1: percent(item.region.x1), y0: percent(item.region.y0), y1: percent(item.region.y1) }));
					if (item.image != null) out.push(t("msg.image", { n: ++figure }));
					if (item.quote != null) out.push(quoteBlock(t, item.quote, item.kind === "html" && item.mode === "element" ? t("msg.element") : t("msg.quote")));
					out.push(`${t("msg.note")}${item.note}`);
				}
			}
			out.push("", t("msg.footer"));
			return out.join("\n");
		}
		/**
		 * 发出去的消息：拼好的文字包在 `<qiao-annotations>` 里。agent 读到的是整段文字；聊天里由 annotationsRule
		 * 认出这一段，换成一张「N 条文档标注」卡片（AnnotationsCard），不把提示词原样摊在对话里。
		 */
		const TAG_OPEN = "<qiao-annotations>";
		const TAG_CLOSE = "</qiao-annotations>";
		function annotationsMessage(t, items) {
			return `${TAG_OPEN}\n${formatAnnotations(t, items)}\n${TAG_CLOSE}`;
		}
		/** 前缀从两种语言的文案里取：消息按发送时的语言写，显示时界面语言可能已经换了。 */
		const prefixOf = (key) => Object.values(DICTS).map((dict) => dict[key].split("{")[0]);
		const FILE_PREFIXES = prefixOf("msg.file");
		const NOTE_PREFIXES = prefixOf("msg.note");
		const QUOTE_PREFIXES = [...prefixOf("msg.quote"), ...prefixOf("msg.element")];
		const FOOTER_LINES = Object.values(DICTS).map((dict) => dict["msg.footer"]);
		/** 从发出去的消息里读回每条标注的文件、位置与意见，给卡片用；不是本插件写的格式时 items 为空。 */
		function parseAnnotationsMessage(raw) {
			const lines = raw.replace(TAG_OPEN, "").replace(TAG_CLOSE, "").split("\n");
			const items = [];
			let file = "";
			let current = null;
			let inNote = false;
			for (const line of lines) {
				const fileHit = FILE_PREFIXES.find((prefix) => line.startsWith(prefix));
				const numbered = /^\[(\d+)\] (.*)$/.exec(line);
				if (fileHit !== void 0) {
					file = line.slice(fileHit.length).replace(/\\/g, "/").split("/").pop();
					inNote = false;
				} else if (numbered !== null) {
					current = { file, where: numbered[2], note: "" };
					items.push(current);
					inNote = false;
				} else if (current !== null && NOTE_PREFIXES.some((prefix) => line.startsWith(prefix))) {
					current.note = line.slice(NOTE_PREFIXES.find((prefix) => line.startsWith(prefix)).length);
					inNote = true;
				} else if (inNote && line !== "" && !FOOTER_LINES.includes(line) && !QUOTE_PREFIXES.some((prefix) => line.startsWith(prefix))) {
					current.note += `\n${line}`;
				} else {
					inNote = false;
				}
			}
			return { items };
		}
		/** 用户消息的显示规则（dsh-client-ui-conversation 的 userText 规则表）：整段 `<qiao-annotations>…</qiao-annotations>` 是一个节点。 */
		const annotationsRule = {
			id: "qiao-annotations",
			order: 5,
			match(text, from) {
				const start = text.indexOf(TAG_OPEN, from);
				if (start === -1) return void 0;
				const close = text.indexOf(TAG_CLOSE, start);
				if (close === -1) return void 0;
				const end = close + TAG_CLOSE.length;
				return { id: "qiao-annotations", start, end, data: parseAnnotationsMessage(text.slice(start, end)) };
			}
		};
		//#endregion
		//#region 标注列表（按会话）与正文高亮
		/** 标注只活在这个会话的网页里，发出去就清空；不写文件、不跨会话。 */
		const EMPTY = [];
		const bySession = new Map();
		const listeners = new Set();
		let nextId = 1;
		function itemsOf(sessionId) {
			return bySession.get(sessionId) ?? EMPTY;
		}
		function setItems(sessionId, items) {
			if (items.length === 0) bySession.delete(sessionId);
			else bySession.set(sessionId, items);
			for (const listener of listeners) listener();
		}
		function subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		}
		function useAnnotations(sessionId) {
			return useSyncExternalStore(subscribe, () => itemsOf(sessionId));
		}
		/** 已加入的标注在正文上的淡色高亮（CSS Custom Highlight，不改预览的 DOM）；预览重画后旧 Range 失效，高亮随之消失。 */
		const ranges = new Map();
		let pendingRange = null;
		function syncHighlights() {
			const registry = globalThis.CSS?.highlights;
			if (registry === void 0 || typeof globalThis.Highlight !== "function") return;
			registry.set("qiao-annotate", new globalThis.Highlight(...ranges.values()));
			if (pendingRange === null) registry.delete("qiao-annotate-pending");
			else registry.set("qiao-annotate-pending", new globalThis.Highlight(pendingRange));
		}
		function setPendingRange(range) {
			pendingRange = range;
			syncHighlights();
		}
		/** 框选截图在标注条里的缩略图（blob URL），标注删掉、发出去时释放。 */
		const thumbs = new Map();
		function dropThumb(id) {
			const url = thumbs.get(id);
			if (url !== void 0) URL.revokeObjectURL(url);
			thumbs.delete(id);
		}
		function addAnnotation(sessionId, item, range) {
			const id = nextId++;
			if (range !== null) ranges.set(id, range);
			if (item.image != null) thumbs.set(id, URL.createObjectURL(item.image));
			setItems(sessionId, [...itemsOf(sessionId), { ...item, id }]);
			syncHighlights();
		}
		function removeAnnotation(sessionId, id) {
			ranges.delete(id);
			dropThumb(id);
			setItems(sessionId, itemsOf(sessionId).filter((item) => item.id !== id));
			syncHighlights();
		}
		function clearAnnotations(sessionId) {
			for (const item of itemsOf(sessionId)) {
				ranges.delete(item.id);
				dropThumb(item.id);
			}
			setItems(sessionId, EMPTY);
			syncHighlights();
		}
		//#endregion
		//#region 预览 DOM：找正文、认格式、读选区
		/**
		 * 页头的 actions 插槽与正文是兄弟：从本插件在页头的节点往上找，第一个直接含 `[data-textpreview-body]` 的祖先里就是本 tab 的正文。
		 * 依赖 dsh-client-ui-sidebar-documentpreview 的 data 属性，写在 dsh-compat 的锚点里。
		 */
		function findBody(anchor) {
			for (let el = anchor?.parentElement ?? null; el !== null; el = el.parentElement) {
				// dsh 0.2.2-rc.5 起正文包在 [data-textpreview-content] 里（和文件导航并排），早先是预览的直接子元素。
				const body = el.querySelector(":scope > [data-textpreview-body], :scope > [data-textpreview-content] > [data-textpreview-body]");
				if (body !== null) return body;
			}
			return null;
		}
		/** 支持的正文：表格（Excel / CSV 预览）、HTML、PDF（含转成 PDF 的 Word、PPT）、Markdown、代码（带行号的 CodeBlock）、纯文本（按行渲染）。其余格式不出「标注」按钮。 */
		function bodyKind(body) {
			if (body.querySelector("[data-excel-preview]") !== null) return "sheet";
			if (body.querySelector("iframe[data-html-preview]") !== null) return "html";
			if (body.querySelector("[data-pdf-preview]") !== null) return "pdf";
			if (body.querySelector("[data-document-markdown]") !== null) return "markdown";
			if (body.querySelector("[data-code-preview]") !== null) return "code";
			if (body.querySelector("[data-textpreview-line]") !== null) return "text";
			return null;
		}
		function elementOf(node) {
			return node?.nodeType === 1 ? node : node?.parentElement ?? null;
		}
		/** 代码预览一行一个 `span.line`（行号是 CSS 计数器），选区端点落在两行之间的换行文字上时取相邻的一行。 */
		function codeLine(lines, node, side) {
			let line = elementOf(node)?.closest(".line") ?? null;
			if (line === null && node?.nodeType === 3) {
				const near = side === "start" ? node.nextSibling : node.previousSibling;
				if (near?.nodeType === 1 && near.classList.contains("line")) line = near;
			}
			const index = line === null ? -1 : lines.indexOf(line);
			return index === -1 ? null : index + 1;
		}
		function textLine(node) {
			const value = elementOf(node)?.closest("[data-textpreview-line]")?.getAttribute("data-textpreview-line");
			const line = value == null ? NaN : Number(value);
			return Number.isFinite(line) ? line : null;
		}
		/**
		 * 读正文里当前的选区。代码与纯文本直接从 DOM 读出行号；Markdown 记下选中文字在渲染结果里是第几次出现，
		 * 加入时再到源文件里换算（locateQuote）。
		 */
		function captureSelection(body, kind) {
			const selection = window.getSelection();
			if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return null;
			const range = selection.getRangeAt(0);
			if (!body.contains(range.commonAncestorContainer)) return null;
			const quote = selection.toString().replace(/ /g, " ").replace(/^\s+|\s+$/g, "");
			if (quote === "") return null;
			let position = null;
			let occurrence = 0;
			let total = 0;
			if (kind === "markdown") {
				const root = body.querySelector("[data-document-markdown]");
				if (root === null || !root.contains(range.startContainer)) return null;
				const needle = normalize(quote).norm;
				if (needle === "") return null;
				const before = document.createRange();
				before.selectNodeContents(root);
				before.setEnd(range.startContainer, range.startOffset);
				occurrence = countOccurrences(normalize(before.toString()).norm, needle);
				total = countOccurrences(normalize(root.textContent ?? "").norm, needle);
			} else if (kind === "code") {
				const lines = [...body.querySelectorAll("[data-code-block-content] .line")];
				const start = codeLine(lines, range.startContainer, "start");
				let end = codeLine(lines, range.endContainer, "end");
				if (end !== null && start !== null && end > start && range.endOffset === 0) end -= 1;
				if (start !== null && end !== null) position = { start, end: Math.max(start, end) };
			} else {
				const start = textLine(range.startContainer);
				let end = textLine(range.endContainer);
				if (end !== null && start !== null && end > start && range.endOffset === 0) end -= 1;
				if (start !== null && end !== null) position = { start, end: Math.max(start, end) };
			}
			return { kind, quote, range: range.cloneRange(), position, occurrence, total };
		}
		/** 框（视口坐标）→ 页面上的比例 0–1，与缩放无关。 */
		function regionOf(page, rect) {
			const box = page.getBoundingClientRect();
			const clamp = (value) => Math.min(1, Math.max(0, value));
			return { x0: clamp((rect.left - box.left) / box.width), y0: clamp((rect.top - box.top) / box.height), x1: clamp((rect.right - box.left) / box.width), y1: clamp((rect.bottom - box.top) / box.height) };
		}
		/** 比例 → 视口坐标，页面滚动、缩放后框跟着走。 */
		function regionRect(page, region) {
			const box = page.getBoundingClientRect();
			return { left: box.left + region.x0 * box.width, top: box.top + region.y0 * box.height, right: box.left + region.x1 * box.width, bottom: box.top + region.y1 * box.height };
		}
		/**
		 * PDF 页面上框住的文字：pdf.js 文字层里与框相交的 span，按文档顺序拼（换行处补换行）；另给第一段连续的字与它前后的字，
		 * 供在 docx / pptx 里定位（框可能跨栏，整段拼起来在原文件里不一定连续）。
		 */
		function regionText(page, rect) {
			const spans = [...page.querySelectorAll("[data-pdf-text] span")].filter((span) => span.childElementCount === 0 && (span.textContent ?? "").trim() !== "");
			const hits = [];
			spans.forEach((span, index) => {
				const b = span.getBoundingClientRect();
				if (b.right > rect.left && b.left < rect.right && b.bottom > rect.top && b.top < rect.bottom) hits.push(index);
			});
			if (hits.length === 0) return { quote: "", head: "", before: "", after: "" };
			const join = (indexes) => {
				let text = "";
				let lastTop = null;
				for (const index of indexes) {
					const top = spans[index].getBoundingClientRect().top;
					if (lastTop !== null && Math.abs(top - lastTop) > 3) text += "\n";
					text += spans[index].textContent;
					lastTop = top;
				}
				return text;
			};
			const run = [hits[0]];
			while (hits[run.length] === run[run.length - 1] + 1) run.push(hits[run.length]);
			const words = (from, to) => spans.slice(Math.max(0, from), Math.max(0, to)).map((span) => span.textContent).join("");
			return {
				quote: join(hits).trim(),
				head: join(run).trim(),
				before: words(run[0] - 12, run[0]).slice(-80),
				after: words(run[run.length - 1] + 1, run[run.length - 1] + 13).slice(0, 80)
			};
		}
		/** 框住区域的截图：从这一页的画布上裁下来，最长边不超过 1600 像素，PNG。画布还没画好时为 null。 */
		function cropPage(page, region) {
			const canvas = page.querySelector("canvas");
			if (canvas === null || canvas.width === 0 || canvas.height === 0) return Promise.resolve(null);
			const c = canvas.getBoundingClientRect();
			const r = regionRect(page, region);
			if (c.width === 0 || c.height === 0) return Promise.resolve(null);
			const sx = Math.max(0, (r.left - c.left) * canvas.width / c.width);
			const sy = Math.max(0, (r.top - c.top) * canvas.height / c.height);
			const sw = Math.min(canvas.width, (r.right - c.left) * canvas.width / c.width) - sx;
			const sh = Math.min(canvas.height, (r.bottom - c.top) * canvas.height / c.height) - sy;
			if (sw < 2 || sh < 2) return Promise.resolve(null);
			const scale = Math.min(1, 1600 / Math.max(sw, sh));
			const out = document.createElement("canvas");
			out.width = Math.max(1, Math.round(sw * scale));
			out.height = Math.max(1, Math.round(sh * scale));
			out.getContext("2d")?.drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
			return new Promise((resolve) => out.toBlob((blob) => resolve(blob), "image/png"));
		}
		/**
		 * fortune-sheet 把选区与单元格放在 WorkbookContext 里，DOM 上只有画布。从名称框的 React fiber 往上找到这个
		 * Provider，读最后一个选区（`luckysheet_select_save`）与当前工作表的数据（显示值 `m`）。依赖 React 的 fiber 键名与
		 * fortune-sheet 的字段名，写在 dsh-compat 的锚点里；找不到时退回读名称框的文字（只有地址，没有值）。
		 */
		function workbookContextOf(element) {
			const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
			for (let fiber = key === void 0 ? null : element[key]; fiber != null; fiber = fiber.return) {
				const value = fiber.memoizedProps?.value;
				if (Array.isArray(value?.context?.luckysheetfile) && value.context.luckysheet_select_save !== void 0) return value.context;
			}
			return null;
		}
		function captureSheet(body) {
			const box = body.querySelector(".fortune-name-box");
			if (box === null) return null;
			const context = workbookContextOf(box);
			const last = context?.luckysheet_select_save?.at(-1);
			let rows;
			let cols;
			let sheet = "";
			let data = null;
			if (Array.isArray(last?.row) && Array.isArray(last?.column) && last.row[0] != null && last.column[0] != null) {
				rows = [last.row[0], last.row[1] ?? last.row[0]];
				cols = [last.column[0], last.column[1] ?? last.column[0]];
				const file = context.luckysheetfile.find((item) => item.id === context.currentSheetId);
				sheet = file?.name ?? "";
				data = file?.data ?? null;
			} else {
				const parsed = parseRangeLabel(box.textContent ?? "");
				if (parsed === null) return null;
				({ rows, cols } = parsed);
				sheet = body.querySelector(".luckysheet-sheets-item-active .luckysheet-sheets-item-name")?.textContent?.trim() ?? "";
			}
			const grid = data === null ? null : gridText(data, rows, cols);
			const anchor = [...body.querySelectorAll(".luckysheet-cell-selected")].pop() ?? null;
			return { kind: "sheet", sheet, rows, cols, cells: rangeLabel(rows, cols), grid, anchor, range: null, position: null };
		}
		/** 整个文件读成文本（按页读，与预览同一个接口）。行数过多就不读，定位退回「按原文查找」。 */
		const MAX_PAGES = 64;
		async function readSource(files, sessionId, path) {
			const parts = [];
			let offset = 1;
			for (let page = 0; page < MAX_PAGES; page++) {
				const result = await files.read(sessionId, path, { offset });
				if (result?.ok === false) throw result.error;
				const value = result?.ok === true ? result.value : result;
				if (value.lines > 0) parts.push(value.text);
				if (value.eof || value.lines === 0) return parts.join("\n");
				offset += value.lines;
			}
			throw new Error("file too long");
		}
		/** 整个文件的字节（Word、PPT 原文件，用来换算 PDF 上的选区）。 */
		async function readFileBytes(files, sessionId, path) {
			const result = await files.readBytes(sessionId, path, {});
			if (result?.ok === false) throw result.error;
			return (result?.ok === true ? result.value : result).data;
		}
		//#endregion
		//#region 样式
		// 按钮、输入框、角标是 qiao-ui；正文上的高亮、框选、浮框外壳、标注栏、聊天里的卡片是页面版式。颜色只用 --qu-* 令牌。
		const CSS = ".qan-anchor{display:contents}" +
			".qan-tool-wrap{position:relative;display:inline-flex}" +
			".qan-count{position:absolute;top:-3px;right:-4px;pointer-events:none;display:inline-flex}" +
			"[data-qiao-annotating] [data-document-markdown],[data-qiao-annotating] [data-code-preview],[data-qiao-annotating] [data-textpreview-line]{cursor:text}" +
			/* PDF 上拖框：十字光标，文字层不让选（压过 pdf.js 文字层 span 上的 user-select:text）。 */
			"[data-qiao-annotating] [data-pdf-page],[data-qiao-annotating] [data-pdf-page] [data-pdf-text] :is(span,br){cursor:crosshair;-webkit-user-select:none;user-select:none}" +
			".qan-region{position:fixed;z-index:999;box-sizing:border-box;border:1.5px solid var(--qu-primary);border-radius:var(--qu-r-xs);background:color-mix(in srgb,var(--qu-primary) 10%,transparent);pointer-events:none}" +
			".qan-dock-thumb{flex:none;width:36px;height:26px;border:1px solid var(--qu-border);border-radius:var(--qu-r-sm);object-fit:cover;background:var(--qu-bg)}" +
			"::highlight(qiao-annotate){background-color:color-mix(in srgb,var(--qu-warn) 28%,transparent)}" +
			"::highlight(qiao-annotate-pending){background-color:color-mix(in srgb,var(--qu-primary) 22%,transparent)}" +
			".qan-pop{position:fixed;z-index:1000;box-sizing:border-box;width:320px;padding:10px;border:1px solid var(--qu-border);border-radius:var(--qu-r-lg);background:var(--qu-surface);box-shadow:var(--qu-shadow-pop);color:var(--qu-fg);font-family:var(--qu-font);font-size:var(--qu-fs-md);line-height:20px}" +
			".qan-html-frame{display:block;width:100%;height:100%;min-height:240px;border:0;background:var(--qu-bg)}" +
			".qan-pop-pill{width:auto;padding:var(--qu-s-1)}" +
			".qan-quote{display:-webkit-box;margin:0 0 var(--qu-s-2);padding-left:var(--qu-s-2);border-left:2px solid var(--qu-border-strong);overflow:hidden;-webkit-line-clamp:4;-webkit-box-orient:vertical;color:var(--qu-subtle);font-size:var(--qu-fs-sm);line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere}" +
			".qan-pop-foot{display:flex;align-items:center;gap:var(--qu-s-2);margin-top:var(--qu-s-2)}" +
			".qan-hint{flex:1;min-width:0;color:var(--qu-subtle);font-size:var(--qu-fs-xs);line-height:18px}" +
			/* 宽度与位置照 dsh 的排队条（QueueDock 的 dock / panel）：比输入框卡片左右各收 dock-inset，贴在卡片上沿。 */
			".qan-dock{flex:none;box-sizing:border-box;width:calc(100% - 2 * var(--dsh-composer-side-clearance,0px));max-width:var(--dsh-composer-card-max-width,776px);margin:0 auto calc(0px - var(--dsh-composer-stack-gap,0px) - 3px);padding:0 var(--dsh-composer-dock-inset,8px)}" +
			".qan-dock-panel{position:relative;box-sizing:border-box;width:100%;padding:5px 6px 7px var(--qu-s-2);border:1px solid var(--qu-border);border-bottom:0;border-radius:var(--qu-r-lg) var(--qu-r-lg) 0 0;background:var(--qu-surface);color:var(--qu-fg);font-family:var(--qu-font);font-size:var(--qu-fs-md);line-height:20px}" +
			".qan-dock-head{display:flex;align-items:center;gap:var(--qu-s-2)}" +
			".qan-dock-toggle{font-weight:var(--qu-fw-medium)}.qan-dock-toggle svg{transition:transform var(--qu-dur-fast)}" +
			".qan-dock-toggle[aria-expanded=true] svg{transform:rotate(90deg)}" +
			".qan-dock-failed{flex:1;min-width:0;overflow:hidden;color:var(--qu-danger-text);font-size:var(--qu-fs-sm);text-overflow:ellipsis;white-space:nowrap}" +
			".qan-dock-gap{flex:1}" +
			".qan-dock-list{max-height:180px;margin:6px 0 2px;padding:0;overflow:auto;list-style:none}" +
			".qan-dock-item{display:flex;align-items:flex-start;gap:var(--qu-s-2);padding:5px 0 5px var(--qu-s-1);border-top:1px solid var(--qu-border)}" +
			".qan-dock-n{flex:none;min-width:18px;color:var(--qu-subtle);font-variant-numeric:tabular-nums}" +
			".qan-dock-main{flex:1;min-width:0}" +
			".qan-dock-where{display:block;overflow:hidden;color:var(--qu-subtle);font-size:var(--qu-fs-sm);line-height:18px;text-overflow:ellipsis;white-space:nowrap}" +
			".qan-dock-note{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
			/* 聊天里的「N 条文档标注」卡片：用户文字是行内节点，卡片用 span 撑成块。 */
			".qan-card{display:block;box-sizing:border-box;min-width:min(260px,100%);margin:2px 0;padding:6px 10px;border:1px solid var(--qu-border);border-radius:var(--qu-r-md);background:var(--qu-surface);color:var(--qu-fg);font-size:var(--qu-fs-md);line-height:20px;white-space:normal}" +
			".qan-card[data-compact]{display:inline;margin:0;padding:0;border:0;background:none}" +
			".qan-card-head{display:flex;align-items:center;gap:6px;width:100%;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left}" +
			"button.qan-card-head{cursor:pointer;border-radius:var(--qu-r-sm)}button.qan-card-head:focus-visible{outline:2px solid var(--qu-primary);outline-offset:2px}" +
			".qan-card-head>svg:first-child{flex:none;color:var(--qu-muted)}" +
			".qan-card-title{font-weight:var(--qu-fw-medium)}" +
			".qan-card-files{flex:1;min-width:0;overflow:hidden;color:var(--qu-subtle);text-overflow:ellipsis;white-space:nowrap}" +
			".qan-card-head>.qan-chevron{flex:none;color:var(--qu-subtle);transition:transform var(--qu-dur-fast)}" +
			".qan-card-head[aria-expanded=true]>.qan-chevron{transform:rotate(90deg)}" +
			".qan-card-list{display:block;margin:6px 0 2px;padding:0}" +
			".qan-card-item{display:block;padding:5px 0;border-top:1px solid var(--qu-border)}" +
			".qan-card-where{display:block;color:var(--qu-subtle);font-size:var(--qu-fs-sm);line-height:18px}" +
			".qan-card-note{display:block;white-space:pre-wrap;overflow-wrap:anywhere}";
		function installCss() {
			if (document.querySelector("style[data-plugin-css='dsh-qiao-annotate/main']") !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-qiao-annotate";
			tag.dataset.pluginCss = "dsh-qiao-annotate/main";
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}
		//#endregion
		//#region 图标
		/** 「标注」：一支笔加一行字（16 格线性）。 */
		function NoteIcon() {
			return h("svg", { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.3, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M10.2 2.8l3 3L6.5 12.5 3 13l.5-3.5 6.7-6.7Z" }), h("path", { d: "M9 14h4.5" }));
		}
		function ChevronIcon() {
			return h("svg", { className: "qan-chevron", width: 12, height: 12, viewBox: "0 0 12 12", fill: "none", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M4.5 2.5L8 6l-3.5 3.5" }));
		}
		//#endregion
		//#region 写意见的小框
		const POP_WIDTH = 320;
		let nextDraft = 1;
		/** 表格标注的「原文」：选区里的值；读不到值（只认出了名称框）时为 null，消息里不写原文。 */
		function sheetQuote(t, grid) {
			if (grid === null) return null;
			return grid.truncated ? `${grid.text}\n${t("msg.gridMore")}` : grid.text;
		}
		/** 小框顶上那一行：表格写位置，再跟选区里的值。 */
		function sheetPreview(t, captured, csv) {
			const where = csv || captured.sheet === "" ? captured.cells : t("loc.sheet", { sheet: captured.sheet, range: captured.cells });
			const quote = sheetQuote(t, captured.grid);
			return quote ? `${where}\n${quote}` : where;
		}
		/** 小框贴着的位置：文字选区的 Range；表格的选区框（重画后失效时用松开鼠标的位置）。 */
		function draftRect(draft) {
			if (draft.range != null) return draft.range.getBoundingClientRect();
			if (draft.pageEl?.isConnected && draft.region != null) return regionRect(draft.pageEl, draft.region);
			if (draft.anchor?.isConnected) return draft.anchor.getBoundingClientRect();
			return draft.point ?? { left: 8, top: 8, bottom: 8 };
		}
		/** 贴着选区下方（放不下就上方），随正文滚动跟着选区走。 */
		function popPosition(rect, width, height) {
			const left = Math.min(Math.max(8, rect.left), window.innerWidth - width - 8);
			const below = rect.bottom + 6;
			const top = below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : below;
			return { left, top };
		}
		/** 页面上的框：拖动时与写意见时都显示，随滚动、缩放跟着页面走。 */
		function RegionMark({ page, region }) {
			const [, setTick] = useState(0);
			useLayoutEffect(() => {
				const follow = () => setTick((n) => n + 1);
				window.addEventListener("scroll", follow, true);
				window.addEventListener("resize", follow);
				return () => {
					window.removeEventListener("scroll", follow, true);
					window.removeEventListener("resize", follow);
				};
			}, []);
			if (!page.isConnected) return null;
			const r = regionRect(page, region);
			const mark = h("div", { className: "qan-region", style: { left: r.left, top: r.top, width: r.right - r.left, height: r.bottom - r.top } });
			return reactDom?.createPortal ? reactDom.createPortal(mark, document.body) : mark;
		}
		function NotePopover({ t, draft, onAdd, onCancel }) {
			const [note, setNote] = useState("");
			const [expanded, setExpanded] = useState(!draft.collapsed);
			const [, setTick] = useState(0);
			const ref = useRef(null);
			const height = ref.current?.offsetHeight ?? 140;
			const width = ref.current?.offsetWidth ?? POP_WIDTH;
			const style = popPosition(draftRect(draft), width, height);
			useLayoutEffect(() => {
				const follow = () => setTick((n) => n + 1);
				window.addEventListener("scroll", follow, true);
				window.addEventListener("resize", follow);
				return () => {
					window.removeEventListener("scroll", follow, true);
					window.removeEventListener("resize", follow);
				};
			}, []);
			useEffect(() => {
				const outside = (event) => {
					if (ref.current !== null && !ref.current.contains(event.target)) onCancel();
				};
				document.addEventListener("pointerdown", outside, true);
				return () => document.removeEventListener("pointerdown", outside, true);
			}, [onCancel]);
			const text = note.trim();
			const submit = () => {
				if (text !== "") onAdd(text);
			};
			if (!expanded) {
				const pill = h("div", { ref, className: "qan-pop qan-pop-pill", style }, h(ui.Button, { size: "sm", variant: "ghost", icon: h(NoteIcon), onClick: () => setExpanded(true) }, t("pop.cells", { range: draft.cells })));
				return reactDom?.createPortal ? reactDom.createPortal(pill, document.body) : pill;
			}
			const pop = h("div", { ref, className: "qan-pop", role: "dialog", "aria-label": t("action"), style },
				h("p", { className: "qan-quote" }, draft.preview),
				h(ui.Textarea, {
					autoFocus: true,
					rows: 2,
					value: note,
					placeholder: t("pop.placeholder"),
					onChange: (event) => setNote(event.currentTarget.value),
					onKeyDown: (event) => {
						if (event.nativeEvent.isComposing) return;
						if (event.key === "Escape") {
							event.preventDefault();
							onCancel();
						} else if (event.key === "Enter" && !event.shiftKey) {
							event.preventDefault();
							submit();
						}
					}
				}),
				h("div", { className: "qan-pop-foot" },
					h("span", { className: "qan-hint" }, t("pop.hint")),
					h(ui.Button, { size: "sm", onClick: onCancel }, t("pop.cancel")),
					h(ui.Button, { variant: "primary", size: "sm", disabled: text === "", onClick: submit }, t("pop.add"))));
			return reactDom?.createPortal ? reactDom.createPortal(pop, document.body) : pop;
		}
		//#endregion
		const inject = ["locale", "slots"];
		/**
		 * 文档标注（知识库仓库 docs/superpowers/specs/2026-10-30-qiao-doc-annotation-design.md，第一期：Markdown、代码、纯文本）。
		 *
		 * - 预览页头 `sidebar.right.tab.document.actions`：「标注」开关与本文件的标注数。开着时在本 tab 的正文上监听选区，
		 *   选中一段就浮出小框写意见。不替换 dsh 的预览，正文照旧由内置实现渲染。
		 * - 输入框上方 `conversation.input.dock`：本会话攒下的标注，「发送」直接发成一条消息（会话级 `conversation.send`，
		 *   不动输入框里的草稿；agent 正在跑时排队）。消息包在 `<qiao-annotations>` 里，聊天里经 userText 规则显示成卡片。
		 * - Markdown 的行号：读源文件（`remote.workspaceFiles.read`，与预览同一个接口），用 locateQuote 换算。
		 * @param ctx - client cordis context.
		 */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTS), "qiao-annotate: dictionaries");
			installCss();
			const t = ctx.locale.bind(NS);
			ctx.inject(["uiConversation"], (scope) => {
				scope.effect(() => scope.uiConversation.userText.register(annotationsRule), "qiao-annotate: message rule");
				function AnnotationsCard({ node, interactive }) {
					const [open, setOpen] = useState(false);
					const items = node.data?.items ?? [];
					const files = [...new Set(items.map((item) => item.file).filter(Boolean))].join("、");
					const title = t("card.title", { count: items.length });
					const head = [h(NoteIcon, { key: "icon" }), h("span", { key: "title", className: "qan-card-title" }, title), files === "" ? null : h("span", { key: "files", className: "qan-card-files" }, files)];
					if (!interactive || items.length === 0) return h("span", { className: "qan-card", "data-compact": interactive ? void 0 : "" }, h("span", { className: "qan-card-head" }, head));
					return h("span", { className: "qan-card" },
						h("button", { type: "button", className: "qan-card-head", "aria-expanded": open, "aria-label": open ? t("card.collapse") : t("card.expand"), onClick: () => setOpen((value) => !value) }, head, h(ChevronIcon, { key: "chevron" })),
						open ? h("span", { className: "qan-card-list" }, items.map((item, index) => h("span", { key: index, className: "qan-card-item" },
							h("span", { className: "qan-card-where" }, `${index + 1}. ${item.file ? `${item.file} · ` : ""}${item.where}`),
							h("span", { className: "qan-card-note" }, item.note)))) : null);
				}
				scope.slots.inject("conversation.user.text.node", () => scope.slots.register({
					name: "conversation.user.text.node",
					key: "qiao-annotations",
					locale: NS
				}, AnnotationsCard));
			});
			ctx.inject(["remote", "remote.workspaceFiles", "sessions"], (scope) => {
				const files = scope.remote.workspaceFiles;
				/**
				 * HTML 的标注层：内置预览的 iframe 读不到里面的选区（不透明源，基础模式还不跑脚本），所以标注模式下在它的位置放
				 * 我们自己的 iframe（同样 `sandbox="allow-scripts"`、不透明源），内置的暂时隐藏；退出标注就拆掉、恢复原样。
				 * 文档组装失败时不出这一层，内置预览照常显示。
				 */
				function HtmlOverlay({ body, absolutePath, sessionId, onPick, onCancel, clearRef }) {
					const [state, setState] = useState(null);
					const [revision, setRevision] = useState(0);
					const frameRef = useRef(null);
					useEffect(() => {
						const builtin = body.querySelector("iframe[data-html-preview]");
						if (builtin === null) return;
						const scripts = (builtin.getAttribute("sandbox") ?? "").split(/\s+/).includes("allow-scripts");
						const token = randomToken();
						const nonce = randomToken();
						const readAsset = async (path) => {
							const result = await files.readBytes(sessionId, path, { baseFile: absolutePath });
							if (result?.ok === false) return null;
							const data = (result?.ok === true ? result.value : result).data;
							return data.byteLength > 4 * 1024 * 1024 ? null : new TextDecoder().decode(data);
						};
						let cancelled = false;
						readSource(files, sessionId, absolutePath)
							.then((html) => buildAnnotateDocument({ html, scripts, token, nonce, readAsset, colors: pickColors() }))
							.then((doc) => {
								if (!cancelled) setState({ builtin, doc, token });
							}, () => {
								if (!cancelled) setState(null);
							});
						return () => {
							cancelled = true;
						};
					}, [body, absolutePath, sessionId, revision]);
					useEffect(() => {
						if (state === null) return;
						const hide = () => {
							for (const frame of body.querySelectorAll("iframe[data-html-preview]")) {
								frame.style.display = "none";
								// 文件改了、内置预览换了新的 iframe：按新内容重建这一层。
								if (frame !== state.builtin) setRevision((n) => n + 1);
							}
						};
						hide();
						const observer = new MutationObserver(hide);
						observer.observe(body, { childList: true, subtree: true });
						return () => {
							observer.disconnect();
							for (const frame of body.querySelectorAll("iframe[data-html-preview]")) frame.style.display = "";
						};
					}, [state, body]);
					useEffect(() => {
						if (state === null) return;
						const listen = (event) => {
							const frame = frameRef.current;
							const data = event.data;
							if (frame === null || event.source !== frame.contentWindow || data?.source !== "qiao-annotate" || data.token !== state.token) return;
							if (data.type === "cancel") onCancel();
							if (data.type !== "pick") return;
							const box = frame.getBoundingClientRect();
							const rect = data.rect ?? {};
							onPick({
								mode: data.mode === "text" ? "text" : "element",
								line: Number.isInteger(data.line) && data.line > 0 ? data.line : null,
								selector: typeof data.selector === "string" ? data.selector.slice(0, 300) : "",
								text: typeof data.text === "string" ? data.text.slice(0, 200) : "",
								quote: typeof data.quote === "string" ? data.quote.slice(0, 4000) : "",
								point: { left: box.left + (Number(rect.left) || 0), top: box.top + (Number(rect.top) || 0), bottom: box.top + (Number(rect.bottom) || 0) }
							});
						};
						window.addEventListener("message", listen);
						clearRef.current = () => frameRef.current?.contentWindow?.postMessage({ source: "qiao-annotate-host", token: state.token, type: "clear" }, "*");
						// 主题色、深浅色变了（html 上的 data-qu-palette / data-qu-mode）：把新的描边色送进 iframe。
						const retint = new MutationObserver(() => frameRef.current?.contentWindow?.postMessage({ source: "qiao-annotate-host", token: state.token, type: "theme", colors: pickColors() }, "*"));
						retint.observe(document.documentElement, { attributes: true, attributeFilter: ["data-qu-palette", "data-qu-mode"] });
						return () => {
							retint.disconnect();
							window.removeEventListener("message", listen);
							clearRef.current = null;
						};
					}, [state, onPick, onCancel, clearRef]);
					const host = state?.builtin.parentElement ?? null;
					if (state === null || host === null || !reactDom?.createPortal) return null;
					return reactDom.createPortal(h("iframe", { ref: frameRef, className: "qan-html-frame", srcDoc: state.doc, sandbox: "allow-scripts", title: t("action"), "data-qiao-annotate-frame": "" }), host);
				}
				function AnnotateAction({ absolutePath, sessionId }) {
					const anchorRef = useRef(null);
					const [body, setBody] = useState(null);
					const [kind, setKind] = useState(null);
					const [on, setOn] = useState(false);
					const [draft, setDraft] = useState(null);
					const [dragBox, setDragBox] = useState(null);
					const clearFrame = useRef(null);
					const count = useAnnotations(sessionId).filter((item) => item.path === absolutePath).length;
					useEffect(() => {
						const found = findBody(anchorRef.current);
						setBody(found);
						if (found === null) return;
						let frame = 0;
						const update = () => {
							frame = 0;
							setKind(bodyKind(found));
						};
						update();
						const observer = new MutationObserver(() => {
							if (frame === 0) frame = requestAnimationFrame(update);
						});
						observer.observe(found, { childList: true, subtree: true });
						return () => {
							observer.disconnect();
							if (frame !== 0) cancelAnimationFrame(frame);
						};
					}, []);
					useEffect(() => {
						if (kind === null) setOn(false);
					}, [kind]);
					useEffect(() => {
						// HTML 的选取在我们自己的 iframe 里（HtmlOverlay），正文上不用监听。
						if (!on || body === null || kind === null || kind === "html") return;
						body.setAttribute("data-qiao-annotating", "");
						const format = officeFormat(absolutePath);
						if (kind === "pdf") {
							// PDF（含 Word、PPT）：在页面上拖一个框。框里的字用来定位，框住的区域截图发给 agent，PPT 还按位置找框住的形状。
							let drag = null;
							const span = (a, b) => ({ left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), right: Math.max(a.x, b.x), bottom: Math.max(a.y, b.y) });
							const clip = (r, page) => {
								const p = page.getBoundingClientRect();
								return { left: Math.max(r.left, p.left), top: Math.max(r.top, p.top), right: Math.min(r.right, p.right), bottom: Math.min(r.bottom, p.bottom) };
							};
							const move = (event) => {
								if (drag === null) return;
								const rect = clip(span(drag.start, { x: event.clientX, y: event.clientY }), drag.page);
								setDragBox({ page: drag.page, region: regionOf(drag.page, rect) });
							};
							const stop = () => {
								window.removeEventListener("pointermove", move, true);
								window.removeEventListener("pointerup", up, true);
							};
							const up = (event) => {
								stop();
								if (drag === null) return;
								const page = drag.page;
								const rect = clip(span(drag.start, { x: event.clientX, y: event.clientY }), page);
								drag = null;
								setDragBox(null);
								if (rect.right - rect.left < 6 || rect.bottom - rect.top < 6) return;
								const region = regionOf(page, rect);
								const text = regionText(page, rect);
								const pageNo = Number(page.getAttribute("data-pdf-page"));
								setDraft({
									kind: "pdfRegion",
									id: nextDraft++,
									pageEl: page,
									page: pageNo,
									region,
									...text,
									range: null,
									anchor: null,
									preview: text.quote === "" ? t("pop.region", { page: pageNo }) : `${t("pop.region", { page: pageNo })}\n${text.quote}`,
									image: cropPage(page, region).catch(() => null),
									source: format === "docx" || format === "pptx" ? readFileBytes(files, sessionId, absolutePath).catch(() => null) : null
								});
							};
							const onPage = (event) => elementOf(event.target)?.closest("[data-pdf-page]") ?? null;
							const down = (event) => {
								if (event.button !== 0) return;
								const page = onPage(event);
								if (page === null || !body.contains(page)) return;
								event.preventDefault();
								event.stopPropagation();
								close();
								drag = { page, start: { x: event.clientX, y: event.clientY } };
								window.addEventListener("pointermove", move, true);
								window.addEventListener("pointerup", up, true);
							};
							// 不让拖动变成选文字。
							const noSelect = (event) => {
								if (onPage(event) !== null) event.preventDefault();
							};
							body.addEventListener("pointerdown", down, true);
							body.addEventListener("mousedown", noSelect, true);
							return () => {
								stop();
								setDragBox(null);
								body.removeAttribute("data-qiao-annotating");
								body.removeEventListener("pointerdown", down, true);
								body.removeEventListener("mousedown", noSelect, true);
							};
						}
						let timer = 0;
						const csv = /\.(csv|tsv)$/i.test(absolutePath);
						const pickSheet = (point) => {
							const captured = captureSheet(body);
							if (captured === null) return;
							// 同一个选区不重开：方向键、在同一格上再点一次都会走到这里。
							setDraft((previous) => previous?.kind === "sheet" && previous.cells === captured.cells && previous.sheet === captured.sheet ? previous : {
								...captured,
								id: nextDraft++,
								point,
								collapsed: true,
								preview: sheetPreview(t, captured, csv),
								source: csv ? readSource(files, sessionId, absolutePath).catch(() => null) : null
							});
						};
						const pickText = () => {
							const captured = captureSelection(body, kind);
							if (captured === null) return;
							const source = kind === "markdown" || captured.position === null ? readSource(files, sessionId, absolutePath).catch(() => null) : null;
							setPendingRange(captured.range);
							setDraft({ ...captured, id: nextDraft++, preview: captured.quote, source });
						};
						const pick = (event) => {
							if (kind === "sheet") {
								// 只认单元格区与行列表头上的点击；滚动条、工作表标签、公式栏不算选区。
								if (event.type === "pointerup" && elementOf(event.target)?.closest(".fortune-cell-area, .fortune-col-header, .fortune-row-header") == null) return;
							} else if (event.type === "keyup" && !event.shiftKey) return;
							const point = event.type === "pointerup" ? { left: event.clientX, top: event.clientY, bottom: event.clientY } : null;
							clearTimeout(timer);
							// fortune-sheet 在自己的鼠标事件里提交选区，稍等它提交再读。
							timer = setTimeout(() => (kind === "sheet" ? pickSheet(point) : pickText()), kind === "sheet" ? 30 : 0);
						};
						body.addEventListener("pointerup", pick, true);
						body.addEventListener("keyup", pick, true);
						return () => {
							clearTimeout(timer);
							body.removeAttribute("data-qiao-annotating");
							body.removeEventListener("pointerup", pick, true);
							body.removeEventListener("keyup", pick, true);
						};
					}, [on, body, kind, absolutePath, sessionId]);
					const close = useCallback(() => {
						setDraft(null);
						setPendingRange(null);
						clearFrame.current?.();
					}, []);
					const pickHtml = useCallback((picked) => {
						const where = locationLabel(t, { kind: "html", start: picked.line, selector: picked.selector });
						setDraft({
							...picked,
							kind: "html",
							id: nextDraft++,
							range: null,
							anchor: null,
							preview: picked.mode === "element" ? `${where}\n${picked.text || picked.quote}` : picked.quote,
							source: null
						});
					}, []);
					useEffect(() => {
						if (!on) close();
					}, [on, close]);
					useEffect(() => close, [close]);
					const add = async (note) => {
						const current = draft;
						close();
						if (current.kind === "pdfRegion") {
							const format = officeFormat(absolutePath);
							const [bytes, image] = await Promise.all([current.source, current.image]);
							let location = null;
							if (bytes != null) {
								try {
									location = await locateOffice(format, bytes, { page: current.page, quote: current.head, before: current.before, after: current.after, region: current.region });
								} catch {
									location = null;
								}
							}
							addAnnotation(sessionId, {
								path: absolutePath,
								kind: "office",
								format,
								page: current.page,
								region: current.region,
								location,
								start: current.page,
								end: current.page,
								heading: "",
								quote: current.quote === "" ? null : current.quote,
								image: image ?? null,
								note
							}, null);
							return;
						}
						if (current.kind === "html") {
							addAnnotation(sessionId, {
								path: absolutePath,
								kind: "html",
								mode: current.mode,
								start: current.line,
								end: current.line,
								selector: current.selector,
								heading: "",
								quote: current.quote,
								note
							}, null);
							return;
						}
						if (current.kind === "sheet") {
							const source = current.source === null ? null : await current.source;
							addAnnotation(sessionId, {
								path: absolutePath,
								kind: "sheet",
								sheet: /\.(csv|tsv)$/i.test(absolutePath) ? "" : current.sheet,
								range: current.cells,
								start: current.rows[0] + 1,
								end: current.rows[1] + 1,
								lines: source === null ? null : csvLines(source, current.rows),
								heading: "",
								quote: sheetQuote(t, current.grid),
								note
							}, null);
							return;
						}
						window.getSelection()?.removeAllRanges();
						let where = current.position;
						let heading = "";
						const source = current.source === null ? null : await current.source;
						if (source !== null) {
							const markdown = current.kind === "markdown";
							where ??= locateQuote(source, current.quote, markdown ? { markdown, occurrence: current.occurrence, total: current.total } : {});
							if (markdown && where !== null) heading = headingPath(source, where.start);
						}
						addAnnotation(sessionId, {
							path: absolutePath,
							kind: current.kind,
							start: where?.start ?? null,
							end: where?.end ?? null,
							heading,
							quote: current.quote,
							note
						}, current.range);
					};
					const label = on ? t("action.on") : t(kind === "sheet" ? "action.hintSheet" : kind === "html" ? "action.hintHtml" : kind === "pdf" ? "action.hintPdf" : "action.hint");
					return h("span", { ref: anchorRef, className: "qan-anchor" },
						kind === null ? null : h("span", { className: "qan-tool-wrap" },
							h(ui.IconButton, { size: "sm", label, icon: h(NoteIcon), pressed: on, onClick: () => setOn((value) => !value) }),
							count > 0 ? h("span", { className: "qan-count", "aria-hidden": true }, h(ui.Badge, { count, tone: "primary" })) : null),
						on && kind === "html" && body !== null ? h(HtmlOverlay, { body, absolutePath, sessionId, onPick: pickHtml, onCancel: close, clearRef: clearFrame }) : null,
						dragBox !== null ? h(RegionMark, dragBox) : draft?.kind === "pdfRegion" ? h(RegionMark, { page: draft.pageEl, region: draft.region }) : null,
						draft === null ? null : h(NotePopover, { key: draft.id, t, draft, onAdd: add, onCancel: close }));
				}
				function AnnotateDock({ sessionId }) {
					const items = useAnnotations(sessionId);
					const [open, setOpen] = useState(false);
					const [sending, setSending] = useState(false);
					const [failure, setFailure] = useState(null);
					useEffect(() => {
						if (items.length === 0) {
							setOpen(false);
							setFailure(null);
						}
					}, [items.length]);
					if (items.length === 0) return null;
					const send = async () => {
						const conversation = scope.sessions.scope(sessionId)?.get("conversation");
						if (conversation?.send === void 0) {
							setFailure(t("dock.failed", { message: "conversation unavailable" }));
							return;
						}
						const sent = items;
						setSending(true);
						setFailure(null);
						try {
							const text = annotationsMessage(t, sent);
							// 截图按消息里「附图 n」的顺序作为图片附件，与输入框发图走同一条路（createDrafts → sendSession）。
							const images = orderedAnnotations(sent).filter((item) => item.image != null).map((item, index) => new File([item.image], `annotation-${index + 1}.png`, { type: "image/png" }));
							if (images.length > 0 && typeof conversation.createDrafts === "function" && typeof conversation.sendSession === "function") {
								const session = scope.sessions.binding(sessionId)?.session;
								if (session === void 0) throw new Error("session unavailable");
								const drafts = conversation.createDrafts(sessionId, images);
								let outcome;
								try {
									outcome = await conversation.sendSession(session, text, drafts.map((draft) => draft.id), "queue");
								} catch (error) {
									conversation.releaseDraftAttachments?.(drafts);
									throw error;
								}
								if (outcome?.kind !== "success") {
									conversation.releaseDraftAttachments?.(drafts);
									throw new Error(outcome?.text ?? "send failed");
								}
							} else await conversation.send(text);
							for (const item of sent) removeAnnotation(sessionId, item.id);
						} catch (error) {
							setFailure(t("dock.failed", { message: error instanceof Error ? error.message : String(error) }));
						} finally {
							setSending(false);
						}
					};
					const fileName = (path) => path.replace(/\\/g, "/").split("/").pop();
					return h("div", { className: "qan-dock", "data-qiao-annotate-dock": true }, h("div", { className: "qan-dock-panel" },
						h("div", { className: "qan-dock-head" },
							h(ui.Button, { size: "sm", variant: "ghost", className: "qan-dock-toggle", icon: h(ui.Icons.ChevronRight), "aria-expanded": open, onClick: () => setOpen((value) => !value) }, t("dock.title", { count: items.length })),
							failure === null ? h("span", { className: "qan-dock-gap" }) : h("span", { className: "qan-dock-failed", role: "status", title: failure }, failure),
							h(ui.Button, { size: "sm", disabled: sending, onClick: () => clearAnnotations(sessionId) }, t("dock.clear")),
							h(ui.Button, { variant: "primary", size: "sm", loading: sending, onClick: send }, t("dock.send"))),
						open ? h("ul", { className: "qan-dock-list" }, items.map((item, index) => h("li", { key: item.id, className: "qan-dock-item" },
							h("span", { className: "qan-dock-n" }, index + 1),
							thumbs.has(item.id) ? h("img", { className: "qan-dock-thumb", src: thumbs.get(item.id), alt: "" }) : null,
							h("span", { className: "qan-dock-main" },
								h("span", { className: "qan-dock-where", title: item.quote == null ? item.path : `${item.path}\n${item.quote}` }, `${fileName(item.path)} · ${locationLabel(t, item)}${item.heading ? ` · ${item.heading}` : ""}`),
								h("span", { className: "qan-dock-note", title: item.note }, item.note)),
							h(ui.IconButton, { size: "sm", label: t("dock.remove"), icon: h(ui.Icons.Close), disabled: sending, onClick: () => removeAnnotation(sessionId, item.id) })))) : null));
				}
				scope.slots.inject("sidebar.right.tab.document.actions", () => scope.slots.register({
					name: "sidebar.right.tab.document.actions",
					id: "qiao-annotate",
					order: -10,
					label: () => t("action"),
					locale: NS
				}, AnnotateAction));
				scope.slots.inject("conversation.input.dock", () => scope.slots.register({
					name: "conversation.input.dock",
					id: "qiao-annotate",
					order: 50,
					label: () => t("dock.title", { count: 0 }),
					locale: NS
				}, AnnotateDock));
			});
		}
		exports.apply = apply;
		exports.inject = inject;
		/** 只给 scripts/annotate/annotate.test.mjs 用的纯函数。 */
		exports.__test = { PICK_COLOR_EXPR, pickColors, DICTS, normalize, blankMarkdownSyntax, locateQuote, headingPath, countOccurrences, truncateQuote, formatAnnotations, annotationsMessage, parseAnnotationsMessage, annotationsRule, columnName, rangeLabel, parseRangeLabel, cellText, gridText, csvLines, sheetQuote, locationLabel, tagSourceLines, staticPolicy, pickerMain, readZip, zipText, parseXml, docxUnits, pptxUnits, slideOrder, matchUnits, locateDocx, locatePptx, locateOffice, officeFormat, pptxShapeBoxes, pickShape, slideSize, orderedAnnotations };
		return module.exports;
	}
});

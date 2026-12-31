// Unit tests for the dsh-qiao-annotate plugin's pure helpers: finding a
// selection from the rendered preview in the source file (line numbers,
// heading path) and the text handed to the agent. The browser half is one
// ModuleLoader factory, so it is loaded with a stub loader and stub React;
// nothing here touches the DOM.
// Run with the runtime's Node: "$RT/node" --test scripts/annotate/annotate.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-annotate/client.js");

function loadClient() {
  let exported;
  const window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(stubRequire); } } };
  const stubRequire = (name) => {
    if (name === "react") return { createElement: () => null };
    return {};
  };
  new Function("window", readFileSync(CLIENT, "utf8"))(window);
  return exported;
}

const client = loadClient();
const { DICTS, locateQuote, headingPath, blankMarkdownSyntax, normalize, formatAnnotations, truncateQuote, annotationsMessage, parseAnnotationsMessage, annotationsRule,
  columnName, rangeLabel, parseRangeLabel, cellText, gridText, csvLines,
  tagSourceLines, staticPolicy, pickerMain,
  readZip, docxUnits, pptxUnits, slideOrder, locateDocx, locatePptx, locateOffice, officeFormat, locationLabel,
  pptxShapeBoxes, pickShape, slideSize, orderedAnnotations } = client.__test;

function translator(lang) {
  return (key, params = {}) => DICTS[lang][key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]));
}
const zh = translator("zh");

test("the plugin exports apply and its injected services", () => {
  assert.equal(typeof client.apply, "function");
  assert.deepEqual(client.inject, ["locale", "slots"]);
});

test("dictionaries carry the same keys", () => {
  assert.deepEqual(Object.keys(DICTS.en).sort(), Object.keys(DICTS.zh).sort());
});

test("normalize keeps letters, digits and CJK and maps back to the source", () => {
  const { norm, map } = normalize("**预算**: 1,200 元 OK");
  assert.equal(norm, "预算1200元ok");
  assert.equal(map[0], 2);
  assert.equal(map[2], 8);
});

test("blankMarkdownSyntax keeps offsets and hides what the preview does not show", () => {
  const source = "1. see [docs](https://x.com/a) and <b>bold</b> &nbsp;\n```js\ncode\n```\n- [x] done[^1]";
  const blanked = blankMarkdownSyntax(source);
  assert.equal(blanked.length, source.length);
  assert.equal(normalize(blanked).norm, "seedocsandbold" + "code" + "done");
});

const DOC = [
  "---",
  "title: 季度报告",
  "---",
  "",
  "# 季度报告",
  "",
  "## 风险",
  "",
  "本季度**预算**超出 [10%](https://x.com/p)，",
  "需要在下季度收回。",
  "",
  "### 预算",
  "",
  "1. 人力成本",
  "2. 云服务成本",
  "",
  "```",
  "## 不是标题",
  "成本",
  "```",
  "",
  "## 结论",
  "",
  "成本可控。",
].join("\n");

test("locateQuote maps a rendered selection to source lines", () => {
  assert.deepEqual(locateQuote(DOC, "本季度预算超出 10%，", { markdown: true }), { start: 9, end: 9 });
  assert.deepEqual(locateQuote(DOC, "超出 10%，\n需要在下季度", { markdown: true }), { start: 9, end: 10 });
});

test("locateQuote ignores ordered-list numbers the preview draws as markers", () => {
  assert.deepEqual(locateQuote(DOC, "人力成本\n云服务成本", { markdown: true }), { start: 14, end: 15 });
});

test("locateQuote picks a repeated passage by its rendered occurrence", () => {
  // "成本" occurs at lines 14, 15, 19 and 24 in the source as in the preview.
  assert.deepEqual(locateQuote(DOC, "成本", { markdown: true, occurrence: 2, total: 4 }), { start: 19, end: 19 });
  assert.deepEqual(locateQuote(DOC, "成本", { markdown: true, occurrence: 3, total: 4 }), { start: 24, end: 24 });
  // Counts that disagree are scaled: the last rendered one is the last in the source.
  assert.deepEqual(locateQuote(DOC, "成本", { markdown: true, occurrence: 2, total: 3 }), { start: 24, end: 24 });
});

test("locateQuote returns null when nothing matches or nothing is left to match", () => {
  assert.equal(locateQuote(DOC, "完全不存在的话", { markdown: true }), null);
  assert.equal(locateQuote(DOC, "，。！", { markdown: true }), null);
});

test("locateQuote works on plain source too", () => {
  const code = "function a() {\n  return total * rate;\n}\n";
  assert.deepEqual(locateQuote(code, "return total * rate;"), { start: 2, end: 2 });
});

test("headingPath follows ATX headings, skipping frontmatter and code fences", () => {
  assert.equal(headingPath(DOC, 9), "季度报告 › 风险");
  assert.equal(headingPath(DOC, 14), "季度报告 › 风险 › 预算");
  assert.equal(headingPath(DOC, 19), "季度报告 › 风险 › 预算");
  assert.equal(headingPath(DOC, 24), "季度报告 › 结论");
  assert.equal(headingPath(DOC, 2), "");
});

test("headingPath strips inline markup from titles", () => {
  assert.equal(headingPath("## **重点** 与 [链接](x) ##\n\ntext", 3), "重点 与 链接");
});

test("truncateQuote keeps the head and tail of a long selection", () => {
  const long = "字".repeat(500);
  const cut = truncateQuote(zh, long);
  assert.ok(cut.startsWith("字".repeat(200)));
  assert.ok(cut.endsWith("字".repeat(150)));
  assert.match(cut, /中间省略 150 字/);
  assert.equal(truncateQuote(zh, "短"), "短");
});

test("formatAnnotations groups by file, sorts by line and numbers across files", () => {
  const items = [
    { path: "/w/a.md", start: 20, end: 21, heading: "风险", quote: "第二处", note: "改成表格" },
    { path: "/w/b.py", start: 3, end: 3, heading: "", quote: "x = 1", note: "改名" },
    { path: "/w/a.md", start: 5, end: 5, heading: "", quote: "第一处", note: "删掉" },
    { path: "/w/a.md", start: null, end: null, heading: "", quote: "行一\n行二", note: "看着改" },
  ];
  assert.equal(formatAnnotations(zh, items), [
    "请按下面的标注修改文件，改完简要说明每条是怎么改的。",
    "",
    "文件：/w/a.md",
    "[1] 第 5 行",
    "原文：「第一处」",
    "意见：删掉",
    "[2] 第 20–21 行（风险）",
    "原文：「第二处」",
    "意见：改成表格",
    "[3] 位置未能确定，请按原文查找",
    "原文：",
    "```",
    "行一\n行二",
    "```",
    "意见：看着改",
    "",
    "文件：/w/b.py",
    "[4] 第 3 行",
    "原文：「x = 1」",
    "意见：改名",
    "",
    "定位说明：行号、单元格地址是标注时的位置；文件若已改动，以「原文」为准。同一文件有多条标注时请从后往前改。",
  ].join("\n"));
});

test("a quote containing a code fence is wrapped in tildes", () => {
  const text = formatAnnotations(zh, [{ path: "/w/a.md", start: 1, end: 3, heading: "", quote: "```\ncode\n```", note: "n" }]);
  assert.match(text, /原文：\n~~~~\n```\ncode\n```\n~~~~/);
});

const SENT = [
  { path: "/w/报告.md", start: 9, end: 10, heading: "风险", quote: "本季度预算超出", note: "改成表格\n按部门列" },
  { path: "C:\\w\\b.py", start: 3, end: 3, heading: "", quote: "x = 1", note: "改名" },
];

test("the sent message wraps the prompt in qiao-annotations", () => {
  const text = annotationsMessage(zh, SENT);
  assert.ok(text.startsWith("<qiao-annotations>\n请按下面的标注修改文件"));
  assert.ok(text.endsWith("从后往前改。\n</qiao-annotations>"));
});

test("parseAnnotationsMessage reads back file, location and multi-line note", () => {
  assert.deepEqual(parseAnnotationsMessage(annotationsMessage(zh, SENT)).items, [
    { file: "报告.md", where: "第 9–10 行（风险）", note: "改成表格\n按部门列" },
    { file: "b.py", where: "第 3 行", note: "改名" },
  ]);
  // English messages parse the same way whatever the current UI language is.
  const en = parseAnnotationsMessage(annotationsMessage(translator("en"), SENT.slice(1))).items;
  assert.deepEqual(en, [{ file: "b.py", where: "line 3", note: "改名" }]);
});

test("annotationsRule matches the whole tagged block and nothing else", () => {
  const message = annotationsMessage(zh, SENT);
  const text = `前面的话 ${message} 后面`;
  const node = annotationsRule.match(text, 0);
  assert.equal(node.id, "qiao-annotations");
  assert.equal(text.slice(node.start, node.end), message);
  assert.equal(node.data.items.length, 2);
  assert.equal(annotationsRule.match(text, node.end), undefined);
  assert.equal(annotationsRule.match("<qiao-annotations> 没有结尾", 0), undefined);
});

// ── phase 2: spreadsheets ────────────────────────────────────────────────

test("columnName and rangeLabel write addresses the way Excel and openpyxl do", () => {
  assert.deepEqual([0, 25, 26, 701, 702].map(columnName), ["A", "Z", "AA", "ZZ", "AAA"]);
  assert.equal(rangeLabel([2, 7], [1, 3]), "B3:D8");
  assert.equal(rangeLabel([0, 0], [0, 0]), "A1");
});

test("parseRangeLabel reads the name box, with or without a sheet prefix", () => {
  assert.deepEqual(parseRangeLabel("B3"), { rows: [2, 2], cols: [1, 1] });
  assert.deepEqual(parseRangeLabel("'明 细'!AA10:B2"), { rows: [1, 9], cols: [1, 26] });
  assert.equal(parseRangeLabel("B:B"), null);
  assert.equal(parseRangeLabel(""), null);
});

test("cellText shows what the preview shows", () => {
  assert.equal(cellText(null), "");
  assert.equal(cellText({ v: 1200, m: "1,200" }), "1,200");
  assert.equal(cellText({ v: 3 }), "3");
  assert.equal(cellText({ ct: { s: [{ v: "a" }, { v: "b" }] } }), "ab");
});

test("gridText joins cells with tabs, trims trailing blanks and caps the size", () => {
  const data = [
    [{ m: "名称" }, { v: "数量" }],
    [{ v: "苹果" }, { m: "1,200", v: 1200 }, null],
    [{ v: "多\n行" }, null],
    [null, null],
  ];
  assert.deepEqual(gridText(data, [0, 3], [0, 2]), { text: "名称\t数量\n苹果\t1,200\n多 行", truncated: false });
  assert.deepEqual(gridText(data, [3, 3], [0, 1]), { text: "", truncated: false });
  const big = gridText([], [0, 30], [0, 0]);
  assert.equal(big.truncated, true);
  assert.equal(gridText([], [0, 0], [0, 15]).truncated, true);
});

test("csvLines maps preview rows to source lines, keeping quoted newlines in one record", () => {
  const text = 'a,b\n"x\ny",2\nc,3\n';
  assert.deepEqual(csvLines(text, [0, 0]), { start: 1, end: 1 });
  assert.deepEqual(csvLines(text, [1, 1]), { start: 2, end: 3 });
  assert.deepEqual(csvLines(text, [0, 2]), { start: 1, end: 4 });
  assert.equal(csvLines(text, [9, 9]), null);
});

const SHEET_ITEMS = [
  { path: "/w/汇总.xlsx", kind: "sheet", sheet: "明细", range: "B3:D8", start: 3, end: 8, lines: null, heading: "", quote: "张三\t1200\n李四\t900", note: "金额改含税" },
  { path: "/w/a.csv", kind: "sheet", sheet: "", range: "A2", start: 2, end: 2, lines: { start: 2, end: 3 }, heading: "", quote: "", note: "补全" },
  { path: "/w/汇总.xlsx", kind: "sheet", sheet: "汇总", range: "A1", start: 1, end: 1, lines: null, heading: "", quote: null, note: "标题改名" },
];

test("formatAnnotations writes sheet, range, CSV lines and cell values", () => {
  assert.equal(formatAnnotations(zh, SHEET_ITEMS), [
    "请按下面的标注修改文件，改完简要说明每条是怎么改的。",
    "",
    "文件：/w/汇总.xlsx",
    "[1] 工作表「汇总」A1",
    "意见：标题改名",
    "[2] 工作表「明细」B3:D8",
    "原文：",
    "```",
    "张三\t1200\n李四\t900",
    "```",
    "意见：金额改含税",
    "",
    "文件：/w/a.csv",
    "[3] A2（第 2–3 行）",
    "原文：（空白单元格）",
    "意见：补全",
    "",
    "定位说明：行号、单元格地址是标注时的位置；文件若已改动，以「原文」为准。同一文件有多条标注时请从后往前改。",
  ].join("\n"));
});

test("the chat card reads sheet notes back", () => {
  assert.deepEqual(parseAnnotationsMessage(annotationsMessage(zh, SHEET_ITEMS)).items, [
    { file: "汇总.xlsx", where: "工作表「汇总」A1", note: "标题改名" },
    { file: "汇总.xlsx", where: "工作表「明细」B3:D8", note: "金额改含税" },
    { file: "a.csv", where: "A2（第 2–3 行）", note: "补全" },
  ]);
});

// ── phase 3: HTML ────────────────────────────────────────────────────────

test("tagSourceLines marks every start tag with its source line and leaves the rest alone", () => {
  const html = [
    "<!doctype html>",
    "<html>",
    "<head><title>a<b</title>",
    "<style>p>a{}</style></head>",
    "<body>",
    "<!-- <p>x</p> -->",
    '<p class="a>b">x</p>',
    "<script>if (a<b) {}</script>",
    "<br/><svg:x></body></html>",
  ].join("\n");
  assert.equal(tagSourceLines(html), [
    "<!doctype html>",
    '<html data-qiao-src="2">',
    '<head data-qiao-src="3"><title data-qiao-src="3">a<b</title>',
    '<style data-qiao-src="4">p>a{}</style></head>',
    '<body data-qiao-src="5">',
    "<!-- <p>x</p> -->",
    '<p data-qiao-src="7" class="a>b">x</p>',
    '<script data-qiao-src="8">if (a<b) {}</script>',
    '<br data-qiao-src="9"/><svg:x data-qiao-src="9"></body></html>',
  ].join("\n"));
});

test("tagSourceLines counts newlines inside a start tag and text", () => {
  assert.equal(tagSourceLines('<div\n  class="x">\n<span>t</span></div>'), '<div data-qiao-src="1"\n  class="x">\n<span data-qiao-src="3">t</span></div>');
  assert.equal(tagSourceLines("a < b and <3"), "a < b and <3");
});

test("the static policy only lets the nonce script run", () => {
  const policy = staticPolicy("abc");
  assert.match(policy, /script-src 'nonce-abc';/);
  assert.match(policy, /default-src 'none'/);
  assert.doesNotMatch(policy, /unsafe-eval|script-src[^;]*unsafe-inline/);
});

test("the in-frame picker is self-contained source", () => {
  // It is injected as text, so it must parse on its own and name no outer helper.
  assert.doesNotThrow(() => new Function(`(${pickerMain.toString()})`));
  for (const outer of ["locateQuote", "normalize", "DICTS", "reactDom"]) assert.ok(!pickerMain.toString().includes(outer), outer);
});

const HTML_ITEMS = [
  { path: "/w/p.html", kind: "html", mode: "text", start: null, end: null, selector: "#app > p", heading: "", quote: "选中的字", note: "删掉" },
  { path: "/w/p.html", kind: "html", mode: "element", start: 12, end: 12, selector: "main > h2.title", heading: "", quote: '<h2 class="title">季度</h2>', note: "改成蓝色" },
];

test("formatAnnotations writes HTML line, selector and the element", () => {
  assert.equal(formatAnnotations(zh, HTML_ITEMS), [
    "请按下面的标注修改文件，改完简要说明每条是怎么改的。",
    "",
    "文件：/w/p.html",
    "[1] 第 12 行 · main > h2.title",
    '元素：「<h2 class="title">季度</h2>」',
    "意见：改成蓝色",
    "[2] 位置未能确定 · #app > p",
    "原文：「选中的字」",
    "意见：删掉",
    "",
    "定位说明：行号、单元格地址是标注时的位置；文件若已改动，以「原文」为准。同一文件有多条标注时请从后往前改。",
  ].join("\n"));
  assert.deepEqual(parseAnnotationsMessage(annotationsMessage(zh, HTML_ITEMS)).items, [
    { file: "p.html", where: "第 12 行 · main > h2.title", note: "改成蓝色" },
    { file: "p.html", where: "位置未能确定 · #app > p", note: "删掉" },
  ]);
});

// ── phase 4: Word and PowerPoint (shown as PDF, located in the original) ──

/** A minimal zip: deflated entries unless `store`, no data descriptors. */
function makeZip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const data = Buffer.from(file.data);
    const body = file.store ? data : deflateRawSync(data);
    const name = Buffer.from(file.name);
    const method = file.store ? 0 : 8;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, body);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, name);
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, directory, end]));
}

const DOCX = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>季度报告</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">成本 </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>超出预算</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>部门</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>成本</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:sdt><w:sdtContent><w:p><w:r><w:t>目录</w:t></w:r></w:p></w:sdtContent></w:sdt>
<w:p><w:r><w:t>成本可控 &amp; 稳定</w:t></w:r><w:r><w:delText>删掉的</w:delText></w:r></w:p>
<w:sectPr/></w:body></w:document>`;

test("docxUnits follows python-docx indexes: body paragraphs, tables by grid column", () => {
  assert.deepEqual(docxUnits(DOCX), [
    { kind: "p", paragraph: 0, text: "季度报告" },
    { kind: "p", paragraph: 1, text: "成本 超出预算" },
    { kind: "cell", table: 0, row: 0, col: 0, paragraph: 0, text: "部门" },
    { kind: "cell", table: 0, row: 0, col: 2, paragraph: 0, text: "成本" },
    { kind: "cell", table: 0, row: 0, col: 2, paragraph: 1, text: "第二段" },
    { kind: "other", text: "目录" },
    { kind: "p", paragraph: 2, text: "成本可控 & 稳定" },
  ]);
});

test("locateDocx finds a paragraph or cell, using the PDF context to tell repeats apart", () => {
  assert.deepEqual(locateDocx(DOCX, "超出预算"), { kind: "p", paragraph: 1, to: 1 });
  assert.deepEqual(locateDocx(DOCX, "季度报告\n成本"), { kind: "p", paragraph: 0, to: 1 });
  assert.deepEqual(locateDocx(DOCX, "成本", "季度报告", "超出"), { kind: "p", paragraph: 1, to: 1 });
  assert.deepEqual(locateDocx(DOCX, "成本", "部门", "第二段"), { kind: "cell", table: 0, row: 0, col: 2, paragraph: 0 });
  // Repeated with no context to choose by, inside a content control, or deleted text: not located.
  assert.equal(locateDocx(DOCX, "成本"), null);
  assert.equal(locateDocx(DOCX, "目录"), null);
  assert.equal(locateDocx(DOCX, "删掉的"), null);
});

const PRESENTATION = '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId3"/><p:sldId id="258" r:id="rId4"/></p:sldIdLst></p:presentation>';
const RELS = '<Relationships><Relationship Id="rId2" Type="slide" Target="slides/slide2.xml"/><Relationship Id="rId3" Target="slides/slide1.xml"/><Relationship Id="rId4" Target="/ppt/slides/slide3.xml"/></Relationships>';
const SLIDE_A = '<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/></p:nvSpPr><p:txBody><a:p><a:r><a:t>季度汇报</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
const SLIDE_HIDDEN = '<p:sld show="0"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/></p:nvSpPr><p:txBody><a:p><a:r><a:t>隐藏页内容</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
const SLIDE_C = `<p:sld><p:cSld><p:spTree>
<p:grpSp><p:nvGrpSpPr><p:cNvPr id="4" name="组合 3"/></p:nvGrpSpPr><p:sp><p:nvSpPr><p:cNvPr id="5" name="说明"/></p:nvSpPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>第一点</a:t></a:r></a:p><a:p><a:r><a:t>成本下降</a:t></a:r><a:br/><a:r><a:t>明显</a:t></a:r></a:p></p:txBody></p:sp></p:grpSp>
<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="7" name="表格 3"/></p:nvGraphicFramePr><a:graphic><a:graphicData><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>项目</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>金额</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>
</p:spTree></p:cSld></p:sld>`;
const SLIDES = [{ index: 0, xml: SLIDE_A }, { index: 1, xml: SLIDE_HIDDEN }, { index: 2, xml: SLIDE_C }];

test("slideOrder follows sldIdLst, not file names", () => {
  assert.deepEqual(slideOrder(PRESENTATION, RELS), [
    { index: 0, path: "ppt/slides/slide2.xml" },
    { index: 1, path: "ppt/slides/slide1.xml" },
    { index: 2, path: "ppt/slides/slide3.xml" },
  ]);
});

test("pptxUnits reads text boxes (also inside groups) and table cells with shape id and name", () => {
  assert.deepEqual(pptxUnits(SLIDE_C), [
    { kind: "shape", id: 5, name: "说明", paragraph: 0, text: "第一点" },
    { kind: "shape", id: 5, name: "说明", paragraph: 1, text: "成本下降\n明显" },
    { kind: "table", id: 7, name: "表格 3", row: 0, col: 0, text: "项目" },
    { kind: "table", id: 7, name: "表格 3", row: 0, col: 1, text: "金额" },
  ]);
});

test("locatePptx maps PDF pages to visible slides and reports python-pptx indexes", () => {
  // Page 2 is the third slide: the second one is hidden and not in the PDF.
  assert.deepEqual(locatePptx(SLIDES, 2, { quote: "金额" }), { kind: "table", slide: 2, id: 7, name: "表格 3", row: 0, col: 1 });
  assert.deepEqual(locatePptx(SLIDES, 2, { quote: "下降 明显" }), { kind: "shape", slide: 2, id: 5, name: "说明", paragraph: 1 });
  // Not on the page's slide: searched in all slides.
  assert.deepEqual(locatePptx(SLIDES, 1, { quote: "隐藏页内容" }), { kind: "shape", slide: 1, id: 2, name: "Title 1", paragraph: 0 });
  assert.equal(locatePptx(SLIDES, 1, { quote: "不存在" }), null);
});

test("locateOffice reads the original zip (deflated and stored entries)", async () => {
  const docx = makeZip([{ name: "[Content_Types].xml", data: "<Types/>" }, { name: "word/document.xml", data: DOCX }]);
  assert.deepEqual(await locateOffice("docx", docx, { page: 1, quote: "超出预算" }), { kind: "p", paragraph: 1, to: 1 });
  const pptx = makeZip([
    { name: "ppt/presentation.xml", data: PRESENTATION },
    { name: "ppt/_rels/presentation.xml.rels", data: RELS, store: true },
    { name: "ppt/slides/slide2.xml", data: SLIDE_A },
    { name: "ppt/slides/slide1.xml", data: SLIDE_HIDDEN },
    { name: "ppt/slides/slide3.xml", data: SLIDE_C, store: true },
  ]);
  assert.deepEqual(await locateOffice("pptx", pptx, { page: 2, quote: "金额", before: "项目" }), { kind: "table", slide: 2, id: 7, name: "表格 3", row: 0, col: 1 });
  assert.equal(readZip(new Uint8Array([1, 2, 3])), null);
  assert.equal(await locateOffice("docx", new TextEncoder().encode("old binary .doc"), { page: 1, quote: "x" }), null);
});

test("officeFormat and the location labels the agent reads", () => {
  assert.deepEqual(["a.DOCX", "b.pptx", "c.pdf", "d.doc", "e"].map(officeFormat), ["docx", "pptx", "pdf", "other", "other"]);
  const label = (format, location, quote = "原文") => locationLabel(zh, { kind: "office", format, page: 4, location, quote });
  assert.equal(label("docx", { kind: "p", paragraph: 1, to: 1 }), "正文第 2 段（doc.paragraphs[1]）");
  assert.equal(label("docx", { kind: "p", paragraph: 0, to: 1 }), "正文第 1–2 段（doc.paragraphs[0] 到 [1]）");
  assert.equal(label("docx", { kind: "cell", table: 0, row: 0, col: 2, paragraph: 0 }), "表格 1 第 1 行第 3 列第 1 段（doc.tables[0].cell(0, 2).paragraphs[0]）");
  assert.equal(label("pptx", { kind: "table", slide: 2, id: 7, name: "表格 3", row: 0, col: 1 }), "第 3 张幻灯片 · 表格「表格 3」第 1 行第 2 列（slides[2]，shape_id 7，table.cell(0, 1)）");
  assert.equal(label("pptx", { kind: "shape", slide: 2, id: 5, name: "说明", paragraph: 1 }), "第 3 张幻灯片 ·「说明」第 2 段（slides[2]，shape_id 5，paragraphs[1]）");
  assert.equal(label("docx", null), "第 4 页，位置未能确定，请按原文查找");
  assert.equal(label("pdf", null), "第 4 页");
  // A box with no text in it: found by the screenshot and the boxed area.
  assert.equal(label("docx", null, null), "第 4 页（按截图与框选范围找）");
  assert.equal(label("pptx", { kind: "shape", slide: 2, id: 6, name: "矩形 5", paragraph: null }), "第 3 张幻灯片 ·「矩形 5」（slides[2]，shape_id 6）");
  assert.equal(label("pptx", { kind: "slide", slide: 2 }), "第 3 张幻灯片（slides[2]）");
});

// ── PDF boxes: geometry, screenshots ─────────────────────────────────────

const PRESENTATION_SIZED = '<p:presentation xmlns:p="p"><p:sldSz cx="12192000" cy="6858000"/></p:presentation>';
const SLIDE_GEOMETRY = `<p:sld><p:cSld><p:spTree>
<p:sp><p:nvSpPr><p:cNvPr id="6" name="矩形 5"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="1000000" y="1000000"/><a:ext cx="4000000" cy="2000000"/></a:xfrm></p:spPr></p:sp>
<p:grpSp><p:nvGrpSpPr><p:cNvPr id="8" name="组合 7"/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="6000000" y="3000000"/><a:ext cx="2000000" cy="2000000"/><a:chOff x="0" y="0"/><a:chExt cx="1000" cy="1000"/></a:xfrm></p:grpSpPr>
<p:sp><p:nvSpPr><p:cNvPr id="9" name="圆 8"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="500" y="0"/><a:ext cx="500" cy="500"/></a:xfrm></p:spPr></p:sp></p:grpSp>
<p:sp><p:nvSpPr><p:cNvPr id="10" name="标题占位符"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>
</p:spTree></p:cSld></p:sld>`;

test("slideSize and pptxShapeBoxes place shapes, including inside groups", () => {
  assert.deepEqual(slideSize(PRESENTATION_SIZED), { cx: 12192000, cy: 6858000 });
  assert.equal(slideSize(PRESENTATION), null);
  assert.deepEqual(pptxShapeBoxes(SLIDE_GEOMETRY), [
    { id: 6, name: "矩形 5", group: false, x: 1000000, y: 1000000, w: 4000000, h: 2000000 },
    { id: 8, name: "组合 7", group: true, x: 6000000, y: 3000000, w: 2000000, h: 2000000 },
    // Child space 1000 x 1000 maps onto the group's 2000000 x 2000000.
    { id: 9, name: "圆 8", group: false, x: 7000000, y: 3000000, w: 1000000, h: 1000000 },
  ]);
});

test("pickShape takes the shape that best matches the box", () => {
  const boxes = pptxShapeBoxes(SLIDE_GEOMETRY);
  assert.equal(pickShape(boxes, { x: 1100000, y: 1100000, w: 3800000, h: 1800000 }).id, 6);
  assert.equal(pickShape(boxes, { x: 7000000, y: 3000000, w: 1000000, h: 1000000 }).id, 9);
  assert.equal(pickShape(boxes, { x: 5900000, y: 2900000, w: 2200000, h: 2200000 }).id, 8);
  assert.equal(pickShape(boxes, { x: 100000, y: 5000000, w: 300000, h: 300000 }), null);
});

test("locatePptx with a box and no text finds the boxed shape, or the slide itself", () => {
  const slides = [{ index: 0, xml: SLIDE_GEOMETRY }];
  const size = slideSize(PRESENTATION_SIZED);
  const region = (x0, y0, x1, y1) => ({ x0: x0 / 12192000, y0: y0 / 6858000, x1: x1 / 12192000, y1: y1 / 6858000 });
  assert.deepEqual(locatePptx(slides, 1, { region: region(1000000, 1000000, 5000000, 3000000), size }), { kind: "shape", slide: 0, id: 6, name: "矩形 5", paragraph: null });
  assert.deepEqual(locatePptx(slides, 1, { region: region(0, 5500000, 500000, 6800000), size }), { kind: "slide", slide: 0 });
  // No box and no text: nothing to go by.
  assert.equal(locatePptx(slides, 1, { size }), null);
});

test("boxed notes carry the area and number screenshots in message order", () => {
  const items = [
    { path: "/w/b.pptx", kind: "office", format: "pptx", page: 3, start: 3, end: 3, region: { x0: 0.1, y0: 0.2, x1: 0.456, y1: 0.5 }, location: { kind: "slide", slide: 2 }, heading: "", quote: null, image: {}, note: "背景改成白色" },
    { path: "/w/a.md", kind: "markdown", start: 4, end: 4, heading: "", quote: "x", note: "n" },
    { path: "/w/b.pptx", kind: "office", format: "pptx", page: 1, start: 1, end: 1, region: { x0: 0, y0: 0, x1: 1, y1: 0.25 }, location: null, heading: "", quote: "标题", image: {}, note: "放大" },
  ];
  assert.deepEqual(orderedAnnotations(items).map((item) => item.note), ["放大", "背景改成白色", "n"]);
  assert.equal(formatAnnotations(zh, items), [
    "请按下面的标注修改文件，改完简要说明每条是怎么改的。",
    "",
    "文件：/w/b.pptx",
    "[1] 第 1 页，位置未能确定，请按原文查找",
    "框选范围：横向 0%–100%，纵向 0%–25%（从页面左上角算）",
    "截图：附图 1",
    "原文：「标题」",
    "意见：放大",
    "[2] 第 3 张幻灯片（slides[2]）",
    "框选范围：横向 10%–46%，纵向 20%–50%（从页面左上角算）",
    "截图：附图 2",
    "意见：背景改成白色",
    "",
    "文件：/w/a.md",
    "[3] 第 4 行",
    "原文：「x」",
    "意见：n",
    "",
    "定位说明：行号、单元格地址是标注时的位置；文件若已改动，以「原文」为准。同一文件有多条标注时请从后往前改。",
  ].join("\n"));
  assert.deepEqual(parseAnnotationsMessage(annotationsMessage(zh, items)).items.map((item) => item.note), ["放大", "背景改成白色", "n"]);
});

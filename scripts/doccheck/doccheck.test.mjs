// dsh-qiao-doccheck: the host's fixed-rule check of Word / PowerPoint files before delivery (host gates spec 2026-11-25 §2).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/doccheck/doccheck.test.mjs
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PLUGIN = join(ROOT, "internal/app/plugins/dsh-qiao-doccheck");
const { checkFile } = await import(join(PLUGIN, "lib/check.js"));
const { MAX_ENTRY, ZipTooLargeError, openZip } = await import(join(PLUGIN, "lib/zip.js"));
const plugin = await import(join(PLUGIN, "index.js"));

// ── a small ZIP writer for fixtures (deflate) ──────────────────────────────
function crc32(buf) {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function zip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const packed = deflateRawSync(data);
    const nameBuf = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(data), 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(data), 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(head, nameBuf, packed);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="r" xmlns:a="a" xmlns:wp="wp" xmlns:c="c"';
const STYLES = `<?xml version="1.0"?><w:styles ${W}>
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="宋体"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:rFonts w:ascii="Arial" w:eastAsia="黑体"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/></w:style>
<w:style w:type="paragraph" w:styleId="MyHead"><w:name w:val="我的标题"/><w:basedOn w:val="Heading2"/></w:style>
</w:styles>`;
const p = (text, style, extra = "") => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ""}<w:r>${extra}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const docx = (body, extra = {}) => zip({
  "[Content_Types].xml": "<Types/>",
  "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`,
  "word/styles.xml": STYLES,
  ...extra,
});
const RELS = (rels) => `<?xml version="1.0"?><Relationships xmlns="r">${rels}</Relationships>`;

const P = 'xmlns:p="p" xmlns:a="a" xmlns:r="r"';
const sp = (text, { x = 100, y = 100, cx = 1000, cy = 500, ph, font } = {}) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="s"/><p:cNvSpPr/><p:nvPr>${ph ? `<p:ph type="${ph}"/>` : ""}</p:nvPr></p:nvSpPr>` +
  `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></p:spPr>` +
  `<p:txBody><a:bodyPr/><a:p><a:r><a:rPr>${font ? `<a:latin typeface="${font}"/>` : ""}</a:rPr><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
const slide = (shapes) => `<?xml version="1.0"?><p:sld ${P}><p:cSld><p:spTree><p:nvGrpSpPr/><p:grpSpPr/>${shapes}</p:spTree></p:cSld></p:sld>`;
const pptx = (slides, extra = {}) => {
  const files = {
    "[Content_Types].xml": "<Types/>",
    "ppt/presentation.xml": `<?xml version="1.0"?><p:presentation ${P}><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join("")}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": RELS(slides.map((_, i) => `<Relationship Id="rId${i + 1}" Type="slide" Target="slides/slide${i + 1}.xml"/>`).join("")),
    ...extra,
  };
  slides.forEach((body, i) => { files[`ppt/slides/slide${i + 1}.xml`] = slide(body); });
  return zip(files);
};

const dir = mkdtempSync(join(tmpdir(), "qiao-doccheck-"));
test.after(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const write = (ext, buf) => {
  const path = join(dir, `f${++n}${ext}`);
  writeFileSync(path, buf);
  return path;
};
const codes = (path) => checkFile(path).map((item) => item.code).sort();

test("the zip reader reads what the fixture writer writes", () => {
  const z = openZip(zip({ "a.txt": "hello", "b/c.xml": "<x/>" }));
  assert.deepEqual(z.names, ["a.txt", "b/c.xml"]);
  assert.equal(z.text("a.txt"), "hello");
  assert.equal(z.text("missing"), undefined);
});

test("zip bombs: inflating stops at the per-entry and per-file caps, and such a file is skipped, not reported", () => {
  const big = "<a:t>x</a:t>".repeat(Math.ceil((MAX_ENTRY + 1) / 12));
  assert.throws(() => openZip(zip({ "a.xml": big })).text("a.xml"), ZipTooLargeError);
  const many = zip({ "a.xml": "x".repeat(600), "b.xml": "y".repeat(600) });
  const z = openZip(many, { maxEntry: 1000, maxTotal: 1000 });
  assert.equal(z.text("a.xml").length, 600);
  assert.throws(() => z.text("b.xml"), ZipTooLargeError, "the file's total is capped too");
  // A small file whose central directory understates the size still stops at the cap.
  const lying = zip({ "a.xml": "z".repeat(5000) });
  lying.writeUInt32LE(10, lying.length - 22 - 46 - 5 + 24);
  assert.throws(() => openZip(lying, { maxEntry: 100, maxTotal: 100 }).text("a.xml"), ZipTooLargeError);
  const slides = Array.from({ length: 3 }, () => `<p:sp><p:txBody>${big}</p:txBody></p:sp>`);
  const bomb = write(".pptx", pptx(slides));
  assert.equal(checkFile(bomb), undefined);
  assert.equal(checkFile(write(".docx", docx(`<w:p><w:r>${big}</w:r></w:p>`))), undefined);
});

test("a clean docx passes", () => {
  const path = write(".docx", docx(p("报告", "Heading1") + p("正文第一段。") + p("小节", "Heading2") + p("更多正文。") + pageBreak + p("第二页的内容")));
  assert.deepEqual(checkFile(path), []);
});

test("broken files are reported as not opening", () => {
  assert.deepEqual(codes(write(".docx", Buffer.from("not a zip"))), ["open"]);
  assert.deepEqual(codes(write(".docx", zip({ "word/other.xml": "<x/>" }))), ["open"]);
  assert.deepEqual(codes(write(".docx", zip({ "word/document.xml": `<w:document ${W}><w:body><w:p></w:body></w:document>` }))), ["open"]);
  assert.deepEqual(codes(write(".pptx", zip({ "ppt/slides/slide1.xml": "<x/>" }))), ["open"]);
  const truncated = docx(p("x"));
  assert.deepEqual(codes(write(".docx", truncated.subarray(0, truncated.length - 30))), ["open"]);
});

test("blank pages: two page breaks in a row, a trailing break, an empty document", () => {
  const twice = checkFile(write(".docx", docx(p("一", "Heading1") + pageBreak + pageBreak + p("三"))));
  assert.deepEqual(twice.map((i) => i.code), ["blank"]);
  assert.match(twice[0].message, /page 2/);
  assert.deepEqual(codes(write(".docx", docx(p("一") + pageBreak))), ["blank"]);
  assert.match(checkFile(write(".docx", docx("<w:p/>")))[0].message, /no content/);
  // A picture or a table is content; a continuous section break is not a page.
  assert.deepEqual(codes(write(".docx", docx(p("一") + pageBreak + "<w:p><w:r><w:drawing/></w:r></w:p>"))), []);
  assert.deepEqual(codes(write(".docx", docx(p("一") + pageBreak + "<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>"))), []);
  assert.deepEqual(codes(write(".docx", docx(p("一") + '<w:p><w:pPr><w:sectPr><w:type w:val="continuous"/></w:sectPr></w:pPr></w:p>' + p("二")))), []);
  assert.deepEqual(codes(write(".docx", docx(p("一") + "<w:p><w:pPr><w:sectPr/></w:pPr></w:p>" + pageBreak + p("二")))), ["blank"]);
});

test("headings: a long text without any, and skipped levels", () => {
  const long = "这是一段很长的正文。".repeat(100);
  assert.deepEqual(codes(write(".docx", docx(p(long)))), ["headings"]);
  assert.deepEqual(codes(write(".docx", docx(p("短通知")))), []);
  const skip = checkFile(write(".docx", docx(p("一", "Heading1") + p("三", "Heading3"))));
  assert.deepEqual(skip.map((i) => i.code), ["heading-levels"]);
  assert.match(skip[0].message, /"三" is H3 right after an H1/);
  assert.deepEqual(codes(write(".docx", docx(p("三", "Heading3") + p("x")))), ["heading-levels"]);
  // H2 first (under a title) is fine; levels come from the style name, basedOn, or outlineLvl.
  assert.deepEqual(codes(write(".docx", docx(p("二", "Heading2") + p("自定义", "MyHead") + p("一", "Heading1")))), []);
  assert.deepEqual(codes(write(".docx", docx(p("一", "Heading1") + '<w:p><w:pPr><w:outlineLvl w:val="3"/></w:pPr><w:r><w:t>四</w:t></w:r></w:p>'))), ["heading-levels"]);
});

test("leftover placeholders, including in headers", () => {
  for (const text of ["在此输入标题", "Lorem ipsum dolor", "XXX公司", "TODO: 补数据", "{{name}}"]) {
    assert.deepEqual(codes(write(".docx", docx(p(text)))), ["placeholder"], text);
  }
  for (const text of ["Xbox 和 TXXXT 不算", "todos", "XX公司"]) assert.deepEqual(codes(write(".docx", docx(p(text)))), [], text);
  const header = write(".docx", docx(p("正文"), { "word/header1.xml": `<w:hdr ${W}>${p("在此输入页眉")}</w:hdr>` }));
  assert.deepEqual(codes(header), ["placeholder"]);
});

test("images and charts must be inside the file", () => {
  const pic = (id, attr = "r:embed") => `<w:p><w:r><w:drawing><a:graphic><a:graphicData><a:blip ${attr}="${id}"/></a:graphicData></a:graphic></w:drawing></w:r></w:p>`;
  const ok = docx(p("图") + pic("rId5"), { "word/_rels/document.xml.rels": RELS('<Relationship Id="rId5" Type="image" Target="media/a.png"/>'), "word/media/a.png": "PNG" });
  assert.deepEqual(codes(write(".docx", ok)), []);
  const missingRel = checkFile(write(".docx", docx(p("图") + pic("rId9"))));
  assert.match(missingRel[0].message, /rId9 points to nothing/);
  const missingPart = checkFile(write(".docx", docx(p("图") + pic("rId5"), { "word/_rels/document.xml.rels": RELS('<Relationship Id="rId5" Type="image" Target="media/a.png"/>') })));
  assert.match(missingPart[0].message, /word\/media\/a.png is missing/);
  const linked = checkFile(write(".docx", docx(p("图") + pic("rId5", "r:link"), { "word/_rels/document.xml.rels": RELS('<Relationship Id="rId5" Type="image" Target="file:///Users/x/a.png" TargetMode="External"/>') })));
  assert.match(linked[0].message, /linked from file:/);
  const chart = checkFile(write(".docx", docx(p("图") + '<w:p><w:r><w:drawing><c:chart r:id="rId7"/></w:drawing></w:r></w:p>', { "word/_rels/document.xml.rels": RELS('<Relationship Id="rId7" Type="chart" Target="charts/chart1.xml"/>') })));
  assert.match(chart[0].message, /chart word\/charts\/chart1.xml is missing/);
});

test("body fonts: at most three; heading fonts and theme fonts do not count", () => {
  const run = (font, east) => `<w:rPr><w:rFonts w:ascii="${font}"${east ? ` w:eastAsia="${east}"` : ""}/></w:rPr>`;
  // Defaults Calibri + 宋体, headings Arial + 黑体: body has two.
  assert.deepEqual(codes(write(".docx", docx(p("一", "Heading1") + p("正文")))), []);
  assert.deepEqual(codes(write(".docx", docx(p("正文", "", run("Times New Roman"))))), []);
  // Latin text uses the ascii slot, CJK text the eastAsia slot: TNR + 宋体 (default) + Georgia + 楷体.
  const many = checkFile(write(".docx", docx(p("a 正文", "", run("Times New Roman")) + p("b 正文", "", run("Georgia", "楷体")))));
  assert.deepEqual(many.map((i) => i.code), ["fonts"]);
  assert.match(many[0].message, /4 fonts/);
  // A slot that a run never uses (楷体 on Latin-only text) does not count.
  assert.deepEqual(codes(write(".docx", docx(p("a", "", run("Times New Roman")) + p("b", "", run("Georgia", "楷体"))))), []);
});

test("body fonts: defaults overridden by the body style are not counted", () => {
  // A typical Chinese template: document defaults Calibri / 宋体, Normal Times New Roman / 仿宋_GB2312,
  // every body run on Normal. Only two fonts show; the unused defaults used to make it four.
  const styles = STYLES.replace('<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>',
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="仿宋_GB2312"/></w:rPr></w:style>');
  const body = p("一、总体要求 2026 年", "") + p("二、Q3 工作安排", "") + p("三、其他事项", "", '<w:rPr><w:rFonts w:eastAsia="黑体"/></w:rPr>');
  assert.deepEqual(codes(write(".docx", docx(body, { "word/styles.xml": styles }))), []);
  // Theme fonts on a run win over the explicit name in the same slot and do not count.
  const themed = p("x 正文", "", '<w:rPr><w:rFonts w:ascii="Georgia" w:asciiTheme="minorHAnsi" w:eastAsia="楷体" w:eastAsiaTheme="minorEastAsia"/></w:rPr>');
  assert.deepEqual(codes(write(".docx", docx(body + themed, { "word/styles.xml": styles }))), []);
});

test("a clean pptx passes", () => {
  const path = write(".pptx", pptx([sp("标题", { ph: "title" }) + sp("要点"), sp("第二页")]));
  assert.deepEqual(checkFile(path), []);
});

test("pptx: blank slides, empty titles, placeholders, shapes past the edge", () => {
  const blank = checkFile(write(".pptx", pptx([sp("一"), "", sp(" ")])));
  assert.deepEqual(blank.map((i) => i.code), ["blank"]);
  assert.match(blank[0].message, /slide 2; slide 3/);
  assert.deepEqual(codes(write(".pptx", pptx([sp("一"), '<p:pic><p:blipFill><a:blip r:embed="rId2"/></p:blipFill></p:pic>'], {
    "ppt/slides/_rels/slide2.xml.rels": RELS('<Relationship Id="rId2" Type="image" Target="../media/i.png"/>'), "ppt/media/i.png": "PNG",
  }))), []);
  assert.deepEqual(codes(write(".pptx", pptx([sp("", { ph: "title" }) + sp("内容")]))), ["headings"]);
  assert.deepEqual(codes(write(".pptx", pptx([sp("单击此处添加标题", { ph: "title" })]))), ["placeholder"]);
  const over = checkFile(write(".pptx", pptx([sp("太宽了", { x: 11000000, cx: 2000000 }) + sp("在里面")])));
  assert.deepEqual(over.map((i) => i.code), ["overflow"]);
  assert.match(over[0].message, /slide 1 "太宽了"/);
  // Within the 1% tolerance, or a shape without text, is not reported.
  assert.deepEqual(codes(write(".pptx", pptx([sp("贴边", { x: 0, cx: 12250000 }) + sp("x")]))), []);
});

test("pptx: images missing and too many fonts", () => {
  const media = checkFile(write(".pptx", pptx([sp("一") + '<p:pic><p:blipFill><a:blip r:embed="rId3"/></p:blipFill></p:pic>'])));
  assert.match(media[0].message, /slide 1: image reference rId3 points to nothing/);
  const fonts = checkFile(write(".pptx", pptx([sp("标题", { ph: "title", font: "Impact" }) + sp("a", { font: "Arial" }) + sp("b", { font: "Georgia" }) + sp("c", { font: "+mn-lt" }), sp("d", { font: "微软雅黑" }) + sp("e", { font: "楷体" })])));
  assert.deepEqual(fonts.map((i) => i.code), ["fonts"]);
  assert.match(fonts[0].message, /4 fonts \(Arial, Georgia, 微软雅黑, 楷体\)/);
});

test("other files are not checked", () => {
  assert.equal(checkFile(write(".xlsx", Buffer.from("x"))), undefined);
  assert.equal(checkFile(join(dir, "nope.docx")), undefined);
});

// ── the turn flow ──────────────────────────────────────────────────────────

test("files written this turn are found by scan and by tool arguments; old and lock files are not", () => {
  const work = mkdtempSync(join(dir, "work-"));
  mkdirSync(join(work, "out"));
  mkdirSync(join(work, "node_modules"));
  const old = join(work, "old.docx");
  writeFileSync(old, "x");
  utimesSync(old, new Date(2020, 0, 1), new Date(2020, 0, 1));
  for (const name of ["out/new.pptx", "~$lock.docx", "node_modules/dep.docx", "note.txt"]) writeFileSync(join(work, name), "x");
  const found = plugin.recentOfficeFiles(work, Date.now() - 60_000).map((path) => path.slice(work.length + 1));
  assert.deepEqual(found, ["out/new.pptx"]);
  const named = plugin.officePathsIn({ path: "out/a.docx", nested: [{ file: "/abs/b.pptx" }], content: "long text mentioning x.docx\nmore" }, work);
  assert.deepEqual([...named], [join(work, "out/a.docx"), "/abs/b.pptx"]);
});

test("one fix round, one re-check, then stop", () => {
  const work = mkdtempSync(join(dir, "turn-"));
  const file = join(work, "report.docx");
  let verdicts = [[{ code: "blank", message: "blank page: page 2" }], [{ code: "blank", message: "blank page: page 2" }]];
  const checks = plugin.createDocCheck({ check: () => verdicts.shift() ?? [] });
  checks.begin("s1", 1);
  writeFileSync(file, "x");
  const first = checks.stopping("s1", 1, work);
  assert.match(first, /report\.docx:\n- blank page: page 2/);
  assert.match(first, /Fix these/);
  const second = checks.stopping("s1", 1, work);
  assert.match(second, /still fail/);
  assert.match(second, /Do not change the files again/);
  assert.equal(checks.stopping("s1", 1, work), undefined, "no third round");
  // A new turn starts over; a pass after the fix ends quietly.
  verdicts = [[{ code: "fonts", message: "too many fonts" }], []];
  checks.begin("s1", 2);
  writeFileSync(file, "y");
  assert.match(checks.stopping("s1", 2, work), /too many fonts/);
  assert.equal(checks.stopping("s1", 2, work), undefined);
  assert.equal(checks.stopping("s1", 2, work), undefined);
  // Nothing written this turn: nothing to say.
  checks.begin("s2", 1);
  assert.equal(plugin.createDocCheck({ check: () => assert.fail("no file to check") }).stopping("s2", 1, mkdtempSync(join(dir, "empty-"))), undefined);
});

test("the host message is a labelled context message, not a user prompt", () => {
  const message = plugin.hostMessage("hi");
  assert.equal(message.role, "user");
  assert.equal(message.source.kind, "qiao-doc-check");
  assert.equal(message.source.form, "snapshot");
  assert.ok(Object.isFrozen(message.content[0]));
});

test("apply steers the agent once per failing check, checks a Bot only on a row, and skips subagent and read-only sessions", async () => {
  const work = mkdtempSync(join(dir, "apply-"));
  const handlers = {};
  plugin.apply({ inject() {}, on: (event, fn) => { handlers[event] = fn; }, logger: { warn() {} } });
  const steered = [];
  const agent = (id, header = {}) => ({ id, session: { id, header: { cwd: work, ...header } }, steer: (m) => steered.push([id, m]) });
  const main = agent("main");
  const sub = agent("sub", { origin: "subagent", parentSession: "main" });
  handlers["agent/inbox/claimed"]({ agent: main, turn: 1 });
  writeFileSync(join(work, "bad.docx"), "not a zip");
  handlers["tools/result"]({ agent: sub, arguments: { path: join(work, "bad.docx") } });
  await handlers["agent/turn-stopping"]({ agent: sub, turn: 1 });
  assert.equal(steered.length, 0, "subagents are not checked on their own turn");
  await handlers["agent/turn-stopping"]({ agent: main, turn: 1 });
  assert.equal(steered.length, 1);
  assert.match(steered[0][1].content[0].text, /bad\.docx:\n- the file cannot be opened/);
  // Bot spec §41.3: a Bot session is checked while it works on a row of a task, else not; what
  // still fails after the one fix goes to qiao-bot for the row's result.
  const unresolved = [];
  globalThis[Symbol.for("qiao.bot")] = { isBotSession: (id) => id === "bot" || id === "member", docCheckRow: (id) => id === "member", docCheckUnresolved: (id, results) => unresolved.push([id, results]) };
  try {
    const bot = agent("bot");
    handlers["agent/inbox/claimed"]({ agent: bot, turn: 1 });
    await handlers["agent/turn-stopping"]({ agent: bot, turn: 1 });
    assert.equal(steered.length, 1, "a Bot session not on a row is not checked");
    const member = agent("member");
    handlers["agent/inbox/claimed"]({ agent: member, turn: 1 });
    writeFileSync(join(work, "bad.docx"), "not a zip either");
    await handlers["agent/turn-stopping"]({ agent: member, turn: 1 });
    assert.equal(steered.length, 2, "a member on a row is checked");
    assert.match(steered[1][1].content[0].text, /Fix these in the files now/);
    assert.equal(unresolved.length, 0);
    await handlers["agent/turn-stopping"]({ agent: member, turn: 1 });
    assert.equal(steered.length, 3);
    assert.match(steered[2][1].content[0].text, /Do not change the files again/);
    assert.deepEqual(unresolved.map(([id, results]) => [id, results.map(entry => entry.file)]), [["member", ["bad.docx"]]]);
    assert.match(unresolved[0][1][0].issues[0], /cannot be opened/);
    await handlers["agent/turn-stopping"]({ agent: member, turn: 1 });
    assert.equal(steered.length, 3, "then it stops");
  } finally {
    delete globalThis[Symbol.for("qiao.bot")];
  }
  // 只读 sessions cannot write: a docx changed meanwhile (the user saving it in Word) is not theirs to fix.
  globalThis[Symbol.for("qiao.guard")] = { denies: (exec) => exec.name === "write" && exec.agent.id === "ro" };
  try {
    const ro = agent("ro");
    handlers["agent/inbox/claimed"]({ agent: ro, turn: 1 });
    writeFileSync(join(work, "bad.docx"), "still not a zip");
    await handlers["agent/turn-stopping"]({ agent: ro, turn: 1 });
    assert.equal(steered.length, 3, "read-only sessions are not checked");
  } finally {
    delete globalThis[Symbol.for("qiao.guard")];
  }
});

test("a Bot member's turn is followed from its start although its row is known only later (Bot spec §41.3)", async () => {
  const work = mkdtempSync(join(dir, "bot-row-"));
  const handlers = {};
  plugin.apply({ inject() {}, on: (event, fn) => { handlers[event] = fn; }, logger: { warn() {} } });
  const steered = [];
  const member = { id: "member", session: { id: "member", header: { cwd: work } }, steer: (m) => steered.push(m) };
  // qiao-bot knows the row once the turn's opening message is read, after the inbox claim.
  let onRow = false;
  globalThis[Symbol.for("qiao.bot")] = { isBotSession: (id) => id === "member", docCheckRow: () => onRow };
  const realNow = Date.now;
  const t0 = realNow();
  try {
    Date.now = () => t0;
    handlers["agent/inbox/claimed"]({ agent: member, turn: 1 });
    onRow = true;
    // Written 5 s into the turn, checked 60 s in: older than the check's slack at the end.
    writeFileSync(join(work, "made.docx"), "not a zip");
    utimesSync(join(work, "made.docx"), new Date(t0 + 5_000), new Date(t0 + 5_000));
    Date.now = () => t0 + 60_000;
    await handlers["agent/turn-stopping"]({ agent: member, turn: 1 });
  } finally {
    Date.now = realNow;
    delete globalThis[Symbol.for("qiao.bot")];
  }
  assert.equal(steered.length, 1, "the docx it wrote during the turn is checked");
  assert.match(steered[0].content[0].text, /made\.docx/);
});

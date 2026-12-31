// dsh 文档预览渲染器在 dsh-qiao-bot 里的副本（scripts/sync-dsh-preview.mjs 生成）：和 vendor 里的 dsh 一致，
// 归属改成了 dsh-qiao-bot，加载得起来，按预览面板给的参数画得出东西。
// Run with the runtime's Node: "$RT/node" --test scripts/bot/preview-chunks.test.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { acornFor, build, loaderHeader, OWNER, previewChunk, rehome, SOURCE_PACKAGE, targetDir } from "../sync-dsh-preview.mjs";

const out = targetDir();
const built = build();
const acorn = acornFor();

test("the copies match this dsh (run scripts/sync-dsh-preview.mjs after a dsh upgrade)", () => {
  assert.deepEqual(Object.keys(built).sort(), ["client.excel.js", "client.pdf.js", "client.preview.js"]);
  for (const [name, text] of Object.entries(built)) assert.ok(readFileSync(join(out, name), "utf8") === text, `${name} is stale`);
});

test("each copy registers as a chunk of dsh-qiao-bot, keeps the license notices and drops dsh's source map", () => {
  for (const [name, text] of Object.entries(built)) {
    assert.equal(text.split(loaderHeader(OWNER, name)).length, 2, name);
    assert.ok(!text.includes("sourceMappingURL"), name);
    assert.ok(!text.includes(SOURCE_PACKAGE + "`,chunk:") && !text.includes(`id: "${SOURCE_PACKAGE}"`), name);
  }
  assert.match(built["client.pdf.js"], /^\/\/ 由 [^\n]*\n\/\/! Bundled PDF\.js license notices\n/);
  assert.match(built["client.excel.js"], /^\/\/ 由 [^\n]*\n\/\/! Bundled spreadsheet license notices\n/);
});

// A tiny main bundle in dsh 0.2.2's shape, for the generator's own rules.
const head = (chunk) => `window.__ModuleLoader__.load({id:\`${SOURCE_PACKAGE}\`,${chunk ? `chunk:\`${chunk}\`,` : ""}factory:require=>{`;
const localeSource = (namespace, zh, en) => `export const zh = {\n  ${zh},\n} satisfies Record<string, string>\nexport const en = {\n  ${en},\n}\ndeclare module 'x' {\n  interface LocaleNamespaceMap {\n    /** copy */\n    ${namespace}: Key\n  }\n}\n`;
const sources = { pdfLocales: localeSource("sidebarPdf", "...zoomZh, title: 'PDF'", "...zoomEn, title: 'PDF'"), excelLocales: localeSource("sidebarExcel", "title: '表格'", "title: 'Spreadsheet'") };
const mini = (parts = {}) => [
  head(),
  "var module={exports:{}};var exports=module.exports;Object.defineProperty(exports,Symbol.toStringTag,{value:`Module`});",
  'let react=require("react");let unused=require("unused");',
  "const other=1;",
  "const css$1=`.a{}`;const tagId$1=`t`;if(typeof document!==`undefined`){document.head.append(tagId$1,css$1)}var Z_module_css_default={surface:`a_surface`};",
  "const helper=()=>1;const shadow=2;",
  parts.zoom ?? "function ZoomViewport(props){const other=helper();function inner(shadow){return shadow}return(0,react.createElement)(`div`,{className:Z_module_css_default.surface},inner(other))}",
  "const zoomSurfaceClass=Z_module_css_default.surface;",
  "const zoomZh={zoomIn:`放大`};const zoomEn={zoomIn:`Zoom in`};",
  `const zh$3={...zoomZh,title:\`PDF\`};const en$3={...zoomEn,title:${parts.pdfTitle ?? "`PDF`"}};const zh={title:\`表格\`};const en={title:\`Spreadsheet\`};`,
  "function apply(ctx){ctx.locale.register(`sidebarPdf`,{zh:zh$3,en:en$3});ctx.locale.register(`sidebarExcel`,{zh,en});ctx.locale.register(`other`,{zh:other})}",
  parts.tail ?? "",
  "exports.apply=apply;return module.exports}});",
].join("\n");

test("the preview chunk takes what ZoomViewport and the copy need, with their style injection, and nothing else", () => {
  const chunk = previewChunk(mini(), "9", sources, acorn);
  const body = chunk.split("\n").slice(2, -7);
  assert.deepEqual(body, [
    'let react=require("react");',
    "const css$1=`.a{}`;",
    "const tagId$1=`t`;",
    "if(typeof document!==`undefined`){document.head.append(tagId$1,css$1)}",
    "var Z_module_css_default={surface:`a_surface`};",
    "const helper=()=>1;",
    "function ZoomViewport(props){const other=helper();function inner(shadow){return shadow}return(0,react.createElement)(`div`,{className:Z_module_css_default.surface},inner(other))}",
    "const zoomSurfaceClass=Z_module_css_default.surface;",
    "const zoomZh={zoomIn:`放大`};",
    "const zoomEn={zoomIn:`Zoom in`};",
    "const zh$3={...zoomZh,title:`PDF`};",
    "const en$3={...zoomEn,title:`PDF`};",
    "const zh={title:`表格`};",
    "const en={title:`Spreadsheet`};",
  ]);
  assert.ok(chunk.includes("exports.pdfLocales={zh:zh$3,en:en$3};\nexports.excelLocales={zh:zh,en:en};\nexports.version=\"9\";\nreturn module.exports}});\n"));
  const exported = {};
  new Function("window", chunk)({ __ModuleLoader__: { load: ({ id, factory }) => { assert.equal(id, OWNER); Object.assign(exported, factory(() => ({ createElement: () => "div" }))); } } });
  assert.equal(exported.zoomSurfaceClass, "a_surface");
  assert.equal(exported.pdfLocales.zh.zoomIn, "放大");
});

test("the generator refuses a dsh that changed shape", () => {
  assert.throws(() => rehome("nothing here", "client.pdf.js", "0"), /expected one loader header .* found 0/);
  assert.throws(() => rehome(`${head("client.pdf.js")}}});\n${head("client.pdf.js")}}});`, "client.pdf.js", "0"), /found 2/);
  assert.equal(rehome(`//! license\n${head("client.pdf.js")}x}});\n//# sourceMappingURL=client.pdf.js.map`, "client.pdf.js", "1").split("\n").slice(1).join("\n"), `//! license\n${loaderHeader(OWNER, "client.pdf.js")}require=>{x}});\n`);
  assert.throws(() => previewChunk(mini({ zoom: "function ZoomView(props){}" }), "0", sources, acorn), /lost ZoomViewport/);
  assert.throws(() => previewChunk(mini({ pdfTitle: "`Pdf`" }), "0", sources, acorn), /sidebarPdf en \(en\$3\) differs/);
  assert.throws(() => previewChunk(mini(), "0", { ...sources, excelLocales: localeSource("sidebarSheet", "title: '表格'", "title: 'Spreadsheet'") }, acorn), /one locale\.register\("sidebarSheet"\), found 0/);
  assert.throws(() => previewChunk(mini({ tail: "zoomSurfaceClass.length;" }), "0", sources, acorn), /outside the copy uses zoomSurfaceClass/);
  assert.throws(() => previewChunk(mini().replace(head(), "window.__ModuleLoader__.load({id:`x`,factory:require=>{"), "0", sources, acorn), /one loader call/);
});

// React 18 from the phone page's dependencies (mobile/web), when installed.
const reactDir = join(out, "../../../../mobile/web/node_modules");
const haveReact = existsSync(join(reactDir, "react-dom/server.js"));

test("the copies load and draw with the props the preview panel gives", { skip: haveReact ? false : "mobile/web/node_modules has no react" }, () => {
  const require = createRequire(join(reactDir, "x.js"));
  const react = require("react");
  const server = require("react-dom/server");
  const fixed = { DOCUMENT_ZOOM: { minimum: 0.25, maximum: 4 } };
  const primitives = new Proxy({}, { get: (_, key) => fixed[key] ?? ((props) => react.createElement("span", { "data-p": String(key) }, props?.children)) });
  const seeds = { react, "react/jsx-runtime": require("react/jsx-runtime"), "@deepseek-ai/dsh-client-ui-primitives": primitives, "@deepseek-ai/dsh-client-ui-primitives/client": primitives, "@deepseek-ai/dsh-client-store": { defineStore: () => ({}) } };
  const chunks = {};
  // Left in place: the libraries keep timers running after the test (this file runs in its own process).
  globalThis.document = { documentElement: { style: {} }, querySelector: () => null, createElement: () => ({ dataset: {}, style: {} }), head: { appendChild() {} } };
  globalThis.window = { requestAnimationFrame: (fn) => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout, __ModuleLoader__: { load: ({ id, chunk, factory }) => { assert.equal(id, OWNER); chunks[chunk] = factory((name) => { if (!(name in seeds)) throw new Error(`require ${name}`); return seeds[name]; }); } } };
  const quiet = console.warn;
  const loud = console.error;
  console.warn = () => {};
  console.error = () => {};
  try {
    for (const [name, text] of Object.entries(built)) new Function("window", text)(globalThis.window);
    const preview = chunks["client.preview.js"];
    assert.equal(typeof preview.ZoomViewport, "function");
    assert.equal(typeof preview.zoomSurfaceClass, "string");
    assert.equal(preview.pdfLocales.zh.zoomIn, "放大", "zoom copy spread into the PDF copy");
    assert.ok(preview.pdfLocales.en.failed.includes("{message}"));
    assert.equal(preview.excelLocales.zh.title, "表格");
    const loading = react.createElement("i", null, "loading");
    const signal = new AbortController().signal;
    const pdf = server.renderToString(react.createElement(chunks["client.pdf.js"].PdfBody, { useTabInfo: () => ({ tab: { id: "t", signal } }), useStore: (select) => select({ byTab: {} }), actions: { page() {}, zoom() {} }, retainTab() {}, t: (key) => key, ZoomViewport: preview.ZoomViewport, zoomSurfaceClass: preview.zoomSurfaceClass, scrollportRef() {}, content: { kind: "bytes", data: new Uint8Array([37]) }, loading }));
    assert.equal(pdf, "<i>loading</i>", "waits for PDF.js");
    const excel = server.renderToString(react.createElement(chunks["client.excel.js"].ExcelBody, { content: { kind: "bytes", data: new Uint8Array([1]) }, format: "xlsx", limits: { maxBytes: 1e6, maxCells: 1e4, timeoutMs: 1e4 }, t: (key) => key, loading }));
    assert.equal(excel, "<i>loading</i>", "waits for the workbook");
    const zoom = server.renderToString(react.createElement(preview.ZoomViewport, { preference: { kind: "fit-width" }, intrinsicWidth: 600, horizontalInset: 24, labels: { controls: "c", menu: "m", out: "o", into: "i", fitWidth: "f", value: (n) => `${n}%` }, signal, scrollportRef() {}, onPreference() {}, onRenderZoom() {}, children: "pages" }));
    assert.match(zoom, /data-document-zoom-frame/);
    assert.match(zoom, /data-p="ZoomControls"/, "the zoom controls come from the host's primitives");
  } finally {
    console.warn = quiet;
    console.error = loud;
  }
});

/** The FunctionDeclaration `name` in a chunk. */
function functionIn(text, name) {
  let found = null;
  const walk = (node) => {
    if (found || node === null || typeof node !== "object") return;
    if (node.type === "FunctionDeclaration" && node.id?.name === name) return void (found = node);
    for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value.type === "string") walk(value);
  };
  walk(acorn.parse(text, { ecmaVersion: "latest", sourceType: "script" }));
  assert.ok(found, `found ${name}`);
  return found;
}

// The panel stands in for dsh's side-bar tab: every prop a renderer reads must come from it. A missing callback
// is only called once the element mounts (server rendering above never gets there): 11-10 the missing
// scrollportRef threw on mount and took the whole Bot page down.
test("the panel gives PdfBody and ExcelBody every prop they read", () => {
  const client = readFileSync(join(out, "client.js"), "utf8");
  const given = (body) => {
    const at = client.indexOf(`h(chunks.body.${body}, {`);
    assert.ok(at >= 0, `the panel draws ${body}`);
    const line = client.lastIndexOf("\n", at);
    const indent = client.slice(line + 1, at).match(/^\t*/)[0];
    const close = client.indexOf(`\n${indent}})`, at);
    const block = client.slice(at, close < 0 ? client.indexOf(");", at) : close);
    return new Set([...block.matchAll(/(?:\{|,|\n)\s*([A-Za-z_$][\w$]*)\s*(?=[:,\n}]|$)/g)].map((match) => match[1]));
  };
  const keys = (pattern) => pattern.properties.map((prop) => prop.key.name);
  // PdfBody(props): props.x reads and `const { … } = props`.
  const pdf = functionIn(built["client.pdf.js"], "PdfBody");
  assert.equal(pdf.params[0].type, "Identifier", "PdfBody takes props whole");
  const name = pdf.params[0].name;
  const read = new Set();
  const walk = (node) => {
    if (node === null || typeof node !== "object") return;
    if (node.type === "MemberExpression" && node.object.type === "Identifier" && node.object.name === name && !node.computed) read.add(node.property.name);
    if (node.type === "VariableDeclarator" && node.init?.type === "Identifier" && node.init.name === name && node.id.type === "ObjectPattern") keys(node.id).forEach((key) => read.add(key));
    for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value.type === "string") walk(value);
  };
  walk(pdf.body);
  assert.ok(read.has("scrollportRef") && read.has("useTabInfo") && read.has("ZoomViewport"), "found what PdfBody reads");
  const pdfGiven = given("PdfBody");
  assert.deepEqual([...read].filter((key) => !pdfGiven.has(key)), [], "PdfBody props the panel leaves out");
  const excel = functionIn(built["client.excel.js"], "ExcelBody");
  assert.equal(excel.params[0]?.type, "ObjectPattern", "ExcelBody takes its props destructured");
  const excelGiven = given("ExcelBody");
  assert.deepEqual(keys(excel.params[0]).filter((key) => !excelGiven.has(key)), [], "ExcelBody props the panel leaves out");
});

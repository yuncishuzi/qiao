// 只有界面的工作台（lib/ui.js，设计稿 §3.8）和「创建工作台」（用户 12-11）：沙箱页面、桥的文件操作、上传、Range、
// 自己做的工作台不用信任 / 边改边看、模板、技能。
// 跑：node --test scripts/workbench/ui.test.mjs
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

import { bridgeScript, copyTemplate, createUiSessions, fileOp, injectBridge, looksLikeProject, pathParts, QIAO_UI_BASE_CSS, SCROLLBAR_CSS } from "../../internal/app/plugins/dsh-qiao-workbench/lib/ui.js";
import { createRoutes, PREFIX, routeAuth, uiAuthorize } from "../../internal/app/plugins/dsh-qiao-workbench/lib/routes.js";
import { readPack } from "../../internal/app/plugins/dsh-qiao-workbench/lib/packs.js";
import { resolveProject } from "../../internal/app/plugins/dsh-qiao-workbench/lib/projects.js";
import { createStore } from "../../internal/app/plugins/dsh-qiao-workbench/lib/store.js";
import { installGroupGates } from "../../internal/app/plugins/dsh-qiao-workbench/lib/bot.js";
import { createSkill, loadRegistry } from "../../internal/app/plugins/dsh-qiao-workbench/index.js";

const PLUGIN = join(dirname(fileURLToPath(import.meta.url)), "../../internal/app/plugins/dsh-qiao-workbench");
const EXAMPLE = join(PLUGIN, "skills", "create-workbench", "example");
const tmp = mkdtempSync(join(tmpdir(), "qwb-ui-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const dir = (name = "d") => {
  const d = join(tmp, `${name}-${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
};
const posix = process.platform !== "win32";

test("路径：.. 绝对路径 反斜杠 盘符 控制字符都拒；空的只在允许时给过", () => {
  assert.deepEqual(pathParts("a/b//c/"), ["a", "b", "c"]);
  for (const bad of ["../x", "a/../b", "/etc/hosts", "a\\b", "C:/x", "a\u0000b", "./a"]) assert.throws(() => pathParts(bad), /路径/, bad);
  assert.throws(() => pathParts(""), /要给文件路径/);
  assert.deepEqual(pathParts("", { allowEmpty: true }), []);
});

test("文件操作：写（自动建文件夹）、读、二进制、列、stat、删；只在项目里", () => {
  const folder = dir("proj");
  assert.ok(fileOp(folder, { op: "write", path: "data/a.json", content: '{"x":1}' }).mtime > 0);
  assert.equal(fileOp(folder, { op: "read", path: "data/a.json" }).content, '{"x":1}');
  fileOp(folder, { op: "write", path: "b.bin", content: Buffer.from([0, 1, 255]).toString("base64"), encoding: "base64" });
  assert.deepEqual([...Buffer.from(fileOp(folder, { op: "read", path: "b.bin", encoding: "base64" }).content, "base64")], [0, 1, 255]);
  assert.deepEqual(fileOp(folder, { op: "list" }).entries.map((e) => [e.name, e.dir]), [["b.bin", false], ["data", true]]);
  const { mtimes } = fileOp(folder, { op: "stat", paths: ["data/a.json", "nope", "../x"] });
  assert.equal(typeof mtimes["data/a.json"], "number");
  assert.equal(mtimes.nope, null);
  assert.equal(mtimes["../x"], null);
  fileOp(folder, { op: "remove", path: "b.bin" });
  assert.equal(existsSync(join(folder, "b.bin")), false);
  // 文件夹要带 recursive 才删（用户 12-11 加了删文件夹）
  assert.throws(() => fileOp(folder, { op: "remove", path: "data" }), /recursive/);
  assert.throws(() => fileOp(folder, { op: "write", path: "data", content: "x" }), /文件夹/);
  assert.throws(() => fileOp(folder, { op: "read", path: "../outside" }), /\.\./);
  assert.throws(() => fileOp(folder, { op: "nuke" }), /不认识/);
  assert.throws(() => fileOp(folder, { op: "write", path: "big", content: "x".repeat(16 * 1024 * 1024 + 1) }), /太大/);
  // 临时文件不留下
  assert.deepEqual(fileOp(folder, { op: "list", path: "data" }).entries.map((e) => e.name), ["a.json"]);
});

test("文件操作：符号链接（指到外面）读、写、列都不认", { skip: !posix }, () => {
  const folder = dir("proj");
  const outside = dir("outside");
  writeFileSync(join(outside, "secret.txt"), "s");
  symlinkSync(outside, join(folder, "link"));
  symlinkSync(join(outside, "secret.txt"), join(folder, "f.txt"));
  assert.throws(() => fileOp(folder, { op: "read", path: "link/secret.txt" }), /符号链接/);
  assert.throws(() => fileOp(folder, { op: "read", path: "f.txt" }), /符号链接/);
  assert.throws(() => fileOp(folder, { op: "write", path: "link/new.txt", content: "x" }), /符号链接/);
  assert.throws(() => fileOp(folder, { op: "write", path: "f.txt", content: "x" }), /符号链接/);
  assert.equal(readFileSync(join(outside, "secret.txt"), "utf8"), "s");
  assert.deepEqual(fileOp(folder, { op: "list" }).entries, []);
  // 项目文件夹本身是符号链接：不认
  const linked = join(dir("p"), "看板");
  symlinkSync(folder, linked);
  assert.throws(() => fileOp(linked, { op: "list" }), /不在了/);
});

test("html 最前面插上桥；小库里有 secret 和地址前缀，语法对", () => {
  const S = `<style>${SCROLLBAR_CSS}</style>`;
  assert.equal(injectBridge("<!doctype html><html><head><title>x</title></head>", "/b.js"), `<!doctype html><html><head><script src="/b.js"></script>${S}<title>x</title></head>`);
  assert.equal(injectBridge("<!DOCTYPE html><p>x", "/b.js"), `<!DOCTYPE html><script src="/b.js"></script>${S}<p>x`);
  assert.equal(injectBridge("<p>x", "/b.js"), `<script src="/b.js"></script>${S}<p>x`);
  // 引了 qiao-ui 的 components.css：补上字体、字号、颜色的底（优先级 0）；只引 tokens.css 或没引的不加
  const q = `<head><link rel="stylesheet" href="__qiao/qiao-ui/components.css"></head>`;
  assert.equal(injectBridge(q, "/b.js"), `<head><script src="/b.js"></script>${S}<style>${QIAO_UI_BASE_CSS}</style><link rel="stylesheet" href="__qiao/qiao-ui/components.css"></head>`);
  assert.ok(!injectBridge(`<head><link rel="stylesheet" href="__qiao/qiao-ui/tokens.css"></head>`, "/b.js").includes(QIAO_UI_BASE_CSS));
  const script = bridgeScript("SEC", "/qiao-workbench/v1/ui/T/");
  assert.match(script, /"SEC"/);
  assert.doesNotThrow(() => new Function(script));
});

test("桥的小库：connect 握手、call 往返、主题写到 <html>、url", async () => {
  const posted = [];
  const listeners = [];
  const classes = new Set();
  const root = { dataset: {}, classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) }, style: { colorScheme: "", vars: {}, setProperty(k, v) { this.vars[k] = v; } } };
  const parent = { postMessage: (m) => posted.push(m) };
  const window = { addEventListener: (type, fn) => type === "message" && listeners.push(fn) };
  const sandbox = { window, parent, document: { documentElement: root, hidden: false }, setInterval, clearInterval, setTimeout, clearTimeout, btoa, atob, Uint8Array, ArrayBuffer, Blob, console: { ...console }, Promise, String, Array, Map, Set, Error };
  window.parent = parent;
  vm.runInNewContext(bridgeScript("K", "/p/ui/T/"), sandbox);
  const deliver = (data) => listeners.forEach((fn) => fn({ source: parent, data: { qiaoWorkbench: 1, ...data } }));
  assert.equal(posted[0].type, "hello");
  assert.equal(posted[0].key, "K");
  deliver({ type: "hello", project: { name: "p", folder: "/x/看板/p" }, theme: { mode: "dark", accent: "#123", onAccent: "#fff" } });
  const wb = await window.Workbench.connect();
  assert.equal(wb.project.name, "p");
  assert.equal(root.dataset.theme, "dark");
  assert.equal(root.dataset.quMode, "dark");
  assert.ok(classes.has("dark"), "Tailwind / shadcn / Element Plus 认 <html class=\"dark\">");
  assert.equal(root.style.vars["--qu-primary"], "#123");
  assert.equal(wb.files.url("assets/a b.png"), "/p/ui/T/__files/assets/a%20b.png");
  assert.deepEqual(JSON.parse(JSON.stringify(wb.bot)), { busy: false, turns: 0 });
  const reading = wb.files.read("a.json");
  const asked = posted.at(-1);
  assert.equal(asked.method, "read");
  deliver({ type: "result", id: asked.id, ok: true, value: { content: "hi", mtime: 1 } });
  assert.equal(await reading, "hi");
  const failing = wb.files.read("b.json");
  deliver({ type: "result", id: posted.at(-1).id, ok: false, error: "没有这个文件" });
  await assert.rejects(failing, /没有这个文件/);
  wb.point({ file: "a.json", at: "#1" });
  assert.equal(posted.at(-1).type, "point");
  // 别人发的（source 不是 parent）不认
  listeners.forEach((fn) => fn({ source: {}, data: { qiaoWorkbench: 1, type: "theme", theme: { mode: "light" } } }));
  assert.equal(root.dataset.theme, "dark");
  // 共用文件夹：同一套方法，请求里带 scope
  const sharedRead = wb.shared.read("accounts.json");
  const sm = posted.at(-1);
  assert.equal(sm.method, "read");
  assert.equal(sm.args.scope, "shared");
  deliver({ type: "result", id: sm.id, ok: true, value: { content: "{}", mtime: 2 } });
  assert.equal(await sharedRead, "{}");
  assert.equal(wb.shared.upload, undefined, "共用文件夹不给上传");
  // 上传：切成 8 MB 一块，字节交给外层（transfer），一块回来再发下一块；进度按整个文件算
  const big = new Blob([new Uint8Array(8 * 1024 * 1024 * 2 + 5).fill(7)]);
  const seen = [];
  const uploading = wb.files.upload("v.mp4", big, (done, total) => seen.push([done, total]));
  const chunks = [];
  for (let i = 0; i < 3; i++) {
    for (let t = 0; t < 50 && posted.at(-1).method !== "upload" || (chunks.length && posted.at(-1) === chunks.at(-1)); t++) await new Promise((r) => setTimeout(r, 5));
    const m = posted.at(-1);
    assert.equal(m.method, "upload");
    chunks.push(m);
    deliver({ type: "result", id: m.id, ok: true, value: i < 2 ? { received: m.args.offset + m.args.bytes.byteLength } : { size: big.size, mtime: 9 } });
  }
  assert.deepEqual(chunks.map((m) => [m.args.offset, m.args.total, m.args.bytes.byteLength]), [[0, big.size, 8388608], [8388608, big.size, 8388608], [16777216, big.size, 5]]);
  assert.deepEqual(JSON.parse(JSON.stringify(await uploading)), { size: big.size, mtime: 9 });
  assert.deepEqual(seen.at(-1), [big.size, big.size]);
});

test("模板：新建项目时复制 template/（符号链接跳过，已有的不覆盖）", { skip: !posix }, () => {
  const pack = readPack(EXAMPLE, "user");
  assert.equal(pack.error, undefined);
  const cwd = dir("cwd");
  const { folder, created } = resolveProject({ cwd, pack, project: "试用" });
  assert.equal(created, true);
  assert.equal(JSON.parse(readFileSync(join(folder, "board.json"), "utf8")).columns.length, 3);
  const packDir = dir("pk");
  mkdirSync(join(packDir, "template", "sub"), { recursive: true });
  writeFileSync(join(packDir, "template", "sub", "a.txt"), "a");
  symlinkSync("/etc/hosts", join(packDir, "template", "hosts"));
  const target = dir("t");
  writeFileSync(join(target, "keep.txt"), "mine");
  mkdirSync(join(target, "sub"));
  writeFileSync(join(target, "sub", "a.txt"), "old");
  assert.equal(copyTemplate(packDir, target), 0);
  assert.equal(readFileSync(join(target, "sub", "a.txt"), "utf8"), "old");
  assert.equal(existsSync(join(target, "hosts")), false);
});

test("项目文件夹的样子：<某处>/<pack.folder>/<名字>，不是符号链接", { skip: !posix }, () => {
  const pack = { folder: "看板" };
  const cwd = dir("cwd");
  mkdirSync(join(cwd, "看板", "a"), { recursive: true });
  assert.equal(looksLikeProject(pack, join(cwd, "看板", "a")), true);
  assert.equal(looksLikeProject(pack, cwd), false);
  assert.equal(looksLikeProject(pack, join(cwd, "看板")), false);
  assert.equal(looksLikeProject(pack, "看板/a"), false);
  symlinkSync(dir("elsewhere"), join(cwd, "看板", "b"));
  assert.equal(looksLikeProject(pack, join(cwd, "看板", "b")), false);
});

test("清单：自己做的工作台 folder 不能和 id 一样（项目会建进包里）", () => {
  const root = dir("u");
  mkdirSync(join(root, "board"));
  writeFileSync(join(root, "board", "workbench.json"), JSON.stringify({ id: "board", label: "看板", folder: "board" }));
  assert.match(readPack(join(root, "board"), "user").error, /folder 不能和 id 一样/);
  assert.equal(readPack(join(root, "board"), "cloud").error, undefined);
});

// ── 接口（真的起一个 http 服务：Range、流式上传）────────────────────────────
async function serve(options) {
  const handler = createRoutes(options);
  const server = createServer((req, res) => void handler(req, res));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    get: (path, headers = {}) => fetch(base + path, { headers }),
    post: (path, body, headers = { "content-type": "application/json" }) => fetch(base + PREFIX + "/" + path, { method: "POST", headers, body: typeof body === "string" || body instanceof Uint8Array ? body : JSON.stringify(body) }),
  };
}

function uiRegistry(packDir) {
  const pack = readPack(packDir, "user");
  assert.equal(pack.error, undefined);
  return { packs: new Map([[pack.id, { ...pack, free: true }]]), kinds: new Map(), broken: [] };
}

test("dsh 0.3 登录：只有 ui/<token>/… 免登录（沙箱页面带不了 cookie），其余接口要登录", () => {
  const at = (path) => routeAuth({ url: new URL(path, "http://x") });
  assert.equal(at(`${PREFIX}/ui/tok/`), "anonymous");
  assert.equal(at(`${PREFIX}/ui/tok/__qiao/qiao-ui/tokens.css`), "anonymous");
  assert.equal(at(`${PREFIX}/kinds`), "required");
  assert.equal(at(`${PREFIX}/uix`), "required");
  assert.equal(at(`${PREFIX}/open`), "required");
});

test("dsh 0.3 来源检查：ui/<token>/… 的 GET 去掉跨站标记再过 Host 检查；别的不管", () => {
  const seen = [];
  const hostOk = (facts) => { seen.push(facts); return /^127\.0\.0\.1(:\d+)?$/.test(facts.headers.host) && facts.headers.origin === undefined && facts.headers["sec-fetch-site"] === undefined; };
  const authorize = uiAuthorize(hostOk);
  const req = (path, headers, method = "GET") => ({ method, url: new URL(path, "http://x"), headers });
  const cross = { host: "127.0.0.1:5000", "sec-fetch-site": "cross-site", origin: "null" };
  assert.deepEqual(authorize(req(`${PREFIX}/ui/tok/style.css`, cross), "anonymous"), { kind: "allow" });
  assert.deepEqual(authorize(req(`${PREFIX}/ui/tok/`, cross, "HEAD"), "anonymous"), { kind: "allow" });
  assert.equal(seen[0].url, `http://x${PREFIX}/ui/tok/style.css`);
  assert.equal(cross["sec-fetch-site"], "cross-site", "caller's headers untouched");
  assert.deepEqual(authorize(req(`${PREFIX}/ui/tok/a.js`, { ...cross, host: "evil.example:5000" }), "anonymous"), { kind: "deny", status: 403 }, "Host fence still applies");
  assert.equal(authorize(req(`${PREFIX}/kinds`, cross), "required"), undefined);
  assert.equal(authorize(req(`${PREFIX}/ui/tok/x`, cross, "POST"), "anonymous"), undefined);
  assert.equal(authorize(req("/other/ui/tok/x", cross), "anonymous"), undefined);
  assert.deepEqual(uiAuthorize(() => { throw new Error("x"); })(req(`${PREFIX}/ui/t/`, cross), "anonymous"), { kind: "deny", status: 403 });
});

test("接口：只有界面的工作台——打开发 token、页面凭 token 拿（沙箱头、插桥）、文件经外层、上传、Range、qiao-ui", async () => {
  const cwd = dir("cwd");
  const registry = uiRegistry(EXAMPLE);
  const qiaoUi = dir("qui");
  writeFileSync(join(qiaoUi, "tokens.css"), ":root{}");
  writeFileSync(join(qiaoUi, "secret.txt"), "no");
  const sessions = createUiSessions();
  const http = await serve({ reject: (req) => (req.headers["x-deny"] ? 401 : undefined), registry, cwdOf: async () => cwd, qiaoUi, uiSessions: sessions });

  const kinds = await (await http.get(`${PREFIX}/kinds`)).json();
  assert.equal(kinds.kinds[0].ui, true);
  assert.equal(kinds.kinds[0].user, true);
  const made = await (await http.post("create", { kind: "board", session: "s" })).json();
  assert.ok(existsSync(join(made.folder, "board.json")), "模板复制进去了");

  assert.equal((await http.post("open", { kind: "board", folder: cwd })).status, 404, "随便一个目录不给");
  const opened = await (await http.post("open", { kind: "board", folder: made.folder })).json();
  assert.equal(opened.sandbox, true);
  assert.match(opened.url, new RegExp(`^${PREFIX}/ui/[\\w-]+/$`));

  // 页面：不走登录（带了拒绝头也给），沙箱 CSP、不缓存、插了桥
  const page = await http.get(opened.url, { "x-deny": "1" });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /^sandbox allow-scripts/);
  assert.doesNotMatch(page.headers.get("content-security-policy"), /allow-same-origin/);
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  const html = await page.text();
  assert.match(html, new RegExp(`<head><script src="${opened.url}__qiao/workbench.js"></script>`));
  assert.match(html, /<style>::-webkit-scrollbar\{width:8px/, "细滚动条和 Qiao 内置浏览器一样");
  assert.equal((await http.get(`${opened.url}app.js`)).headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.match(await (await http.get(`${opened.url}__qiao/workbench.js`)).text(), new RegExp(opened.secret));
  assert.equal((await http.get(`${opened.url}../workbench.json`)).status, 404);
  assert.equal((await http.get(`${opened.url}%2e%2e/workbench.json`)).status, 404, "只给 ui/ 下的");
  assert.equal((await http.get(`${PREFIX}/ui/wrongtoken/`)).status, 404);
  assert.equal((await http.get(`${opened.url}__qiao/qiao-ui/tokens.css`)).status, 200);
  assert.equal((await http.get(`${opened.url}__qiao/qiao-ui/secret.txt`)).status, 404, "qiao-ui 只给那几个文件");

  // 文件操作：要登录 + token
  assert.equal((await http.post("ui-files", { token: opened.token, op: "list" }, { "content-type": "application/json", "x-deny": "1" })).status, 401);
  assert.equal((await http.post("ui-files", { token: "nope", op: "list" })).status, 410);
  assert.equal((await http.post("ui-files", { token: opened.token, op: "write", path: "v.txt", content: "0123456789" })).status, 200);
  // 共用文件夹（scope shared）：<工作台文件夹>/.shared/，所有项目共用；项目列表不列它
  assert.equal((await http.post("ui-files", { token: opened.token, op: "write", path: "accounts.json", content: "{}", scope: "shared" })).status, 200);
  assert.equal(readFileSync(join(dirname(made.folder), ".shared", "accounts.json"), "utf8"), "{}");
  assert.equal(existsSync(join(made.folder, "accounts.json")), false, "不写进项目");
  assert.equal((await http.post("ui-files", { token: opened.token, op: "read", path: "../x", scope: "shared" })).status, 400);
  assert.equal((await http.post("ui-files", { token: opened.token, op: "list", scope: "root" })).status, 400);
  const listed = await (await http.get(`${PREFIX}/projects?kind=board&session=s`)).json();
  assert.ok(!listed.projects.some((p) => p.name === ".shared"), "项目列表不列 .shared");
  assert.equal((await (await http.post("ui-files", { token: opened.token, op: "read", path: "../x" })).json()).error.includes(".."), true);

  // 项目文件给 <video>：Range
  const whole = await http.get(`${opened.url}__files/v.txt`);
  assert.equal(await whole.text(), "0123456789");
  assert.equal(whole.headers.get("accept-ranges"), "bytes");
  const part = await http.get(`${opened.url}__files/v.txt`, { range: "bytes=2-4" });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 2-4/10");
  assert.equal(await part.text(), "234");
  assert.equal(await (await http.get(`${opened.url}__files/v.txt`, { range: "bytes=-3" })).text(), "789");
  assert.equal((await http.get(`${opened.url}__files/v.txt`, { range: "bytes=20-" })).status, 416);
  assert.equal((await http.get(`${opened.url}__files/nope.txt`)).status, 404);

  // 上传：原始字节，只收 octet-stream，要登录
  const bytes = new Uint8Array(300_000).map((_, i) => i % 251);
  const q = `ui-upload?token=${opened.token}&path=${encodeURIComponent("成片/a.bin")}`;
  assert.equal((await http.post(q, bytes, { "content-type": "text/plain" })).status, 415);
  assert.equal((await http.post(q, bytes, { "content-type": "application/octet-stream", "x-deny": "1" })).status, 401);
  const up = await (await http.post(q, bytes, { "content-type": "application/octet-stream" })).json();
  assert.equal(up.size, 300_000);
  assert.deepEqual(new Uint8Array(readFileSync(join(made.folder, "成片", "a.bin"))), bytes);
  assert.equal((await http.post(`ui-upload?token=${opened.token}&path=../x`, bytes, { "content-type": "application/octet-stream" })).status, 400);

  // 分块：offset 要接得上，写满 total 才改名；中途目标文件不出现、临时文件不在列表里；接不上回 409
  const ob = { "content-type": "application/octet-stream" };
  const acme = (offset, total, path = "成片/b.bin") => `ui-upload?token=${opened.token}&path=${encodeURIComponent(path)}&offset=${offset}&total=${total}`;
  assert.deepEqual(await (await http.post(acme(0, 300_000), bytes.slice(0, 100_000), ob)).json(), { received: 100_000 });
  assert.equal(existsSync(join(made.folder, "成片", "b.bin")), false, "没传完不出现");
  assert.equal((await http.post(acme(50_000, 300_000), bytes.slice(0, 10), ob)).status, 409, "位置接不上");
  assert.deepEqual(await (await http.post(acme(100_000, 300_000), bytes.slice(100_000, 200_000), ob)).json(), { received: 200_000 });
  const done = await (await http.post(acme(200_000, 300_000), bytes.slice(200_000), ob)).json();
  assert.equal(done.size, 300_000);
  assert.deepEqual(new Uint8Array(readFileSync(join(made.folder, "成片", "b.bin"))), bytes);
  assert.equal((await http.post(acme(0, 10), bytes.slice(0, 20), ob)).status, 413, "超过 total");
  assert.equal((await http.post(acme(5, 3), bytes.slice(0, 1), ob)).status, 400);
  assert.equal((await http.post(acme(100, 200, "成片/c.bin"), bytes.slice(0, 100), ob)).status, 409, "没有从 0 开始");
  // 中途放弃的临时文件：一小时以后新开一次上传时清掉
  const { sweepChunks } = await import("../../internal/app/plugins/dsh-qiao-workbench/lib/ui.js");
  assert.deepEqual(await (await http.post(acme(0, 300_000, "成片/d.bin"), bytes.slice(0, 10), ob)).json(), { received: 10 });
  const left = readdirSync(join(made.folder, "成片")).filter((n) => n.includes(".qwb-up-"));
  assert.equal(left.length, 1);
  sweepChunks(join(made.folder, "成片"), { now: Date.now() + 30 * 60_000 });
  assert.equal(readdirSync(join(made.folder, "成片")).filter((n) => n.includes(".qwb-up-")).length, 1, "半小时内不清");
  sweepChunks(join(made.folder, "成片"), { now: Date.now() + 61 * 60_000 });
  assert.equal(readdirSync(join(made.folder, "成片")).filter((n) => n.includes(".qwb-up-")).length, 0);
  // 空文件：一块、offset 0 total 0
  assert.equal((await (await http.post(acme(0, 0, "空.bin"), new Uint8Array(0), ob)).json()).size, 0);
});

test("接口：自己做的工作台在「扩展」里——不用信任的显示 free，清单坏了显示原因；在访达中显示、删除", async () => {
  const root = dir("wb");
  const store = createStore({ root, env: {} });
  const good = join(store.userDir, "board");
  mkdirSync(dirname(good), { recursive: true });
  const cp = (from, to) => {
    mkdirSync(to, { recursive: true });
    for (const name of ["workbench.json", "SKILL.md"]) writeFileSync(join(to, name), readFileSync(join(from, name)));
  };
  cp(EXAMPLE, good);
  const bad = join(store.userDir, "bad");
  mkdirSync(bad);
  writeFileSync(join(bad, "workbench.json"), JSON.stringify({ id: "bad", label: "坏", folder: "bad" }));
  const registry = await loadRegistry({ env: {}, builtinDir: null, store, media: {} });
  assert.equal(registry.packs.get("board")?.free, true, "不用信任就加载");
  const revealed = [];
  const trashed = [];
  let changed = 0;
  const http = await serve({ reject: () => undefined, registry, cwdOf: async () => null, store, reveal: (d) => revealed.push(d), trash: async (d) => trashed.push(d), onUserChanged: () => changed++ });
  const view = await (await http.get(`${PREFIX}/store`)).json();
  const item = (id) => view.items.find((i) => i.id === id);
  assert.equal(item("board").trust, "free");
  assert.equal(item("board").source, "user");
  assert.match(item("bad").trustError, /folder 不能和 id 一样/);
  assert.equal((await http.post("store/user-reveal", { id: "board" })).status, 200);
  assert.equal((await http.post("store/user-trash", { id: "board" })).status, 200);
  assert.equal((await http.post("store/user-trash", { id: "nope" })).status, 404);
  assert.deepEqual([revealed, trashed, changed], [[good], [good], 1]);
  const where = await (await http.get(`${PREFIX}/create-dir`)).json();
  assert.equal(where.dir, store.userDir);
});

test("自己做的：没有 kind.js 的不用信任、直接读 user/；有 kind.js 的照旧要信任；读的时候多出来的 kind.js 不跑", async () => {
  const root = dir("wb");
  const store = createStore({ root, env: {} });
  const mine = join(store.userDir, "board");
  mkdirSync(mine, { recursive: true });
  writeFileSync(join(mine, "workbench.json"), JSON.stringify({ id: "board", label: "看板", folder: "看板", ui: "ui/index.html" }));
  assert.deepEqual(store.userPacks().map((p) => [p.id, p.trust, p.code]), [["board", "free", false]]);
  assert.equal(store.freeUser()[0].dir, mine, "直接用 user/ 下的，不写运行副本");
  let registry = await loadRegistry({ env: {}, builtinDir: null, store, media: {} });
  assert.equal(registry.packs.get("board").dir, mine);
  assert.equal(registry.packs.get("board").kindPath, null);

  writeFileSync(join(mine, "kind.js"), "throw new Error('不该跑')");
  assert.equal(store.userPacks()[0].trust, "new", "多了 kind.js：要信任");
  registry = await loadRegistry({ env: {}, builtinDir: null, store, media: {} });
  assert.equal(registry.packs.has("board"), false);
});

test("边改边看：reloadUser 加新的、换改了的（技能也换）、拿掉没了的；清单坏了记进 broken、修好了去掉", async () => {
  const root = dir("wb");
  const store = createStore({ root, env: {} });
  let registry = await loadRegistry({ env: {}, builtinDir: null, store, media: {} });
  assert.deepEqual(registry.reloadUser(store.freeUser()), []);
  const mine = join(store.userDir, "board");
  mkdirSync(mine, { recursive: true });
  writeFileSync(join(mine, "workbench.json"), JSON.stringify({ id: "board", label: "看板", folder: "看板" }));
  writeFileSync(join(mine, "SKILL.md"), "---\nname: workbench-board\ndescription: v1\n---\n一");
  assert.deepEqual(registry.reloadUser(store.freeUser()), ["board"]);
  assert.equal(registry.skills.get("board").description, "v1");
  assert.deepEqual(registry.reloadUser(store.freeUser()), [], "没变不重读");
  writeFileSync(join(mine, "SKILL.md"), "---\nname: workbench-board\ndescription: v2\n---\n二");
  assert.deepEqual(registry.reloadUser(store.freeUser()), ["board"]);
  assert.equal(registry.skills.get("board").description, "v2");
  writeFileSync(join(mine, "workbench.json"), "{ 坏了");
  assert.deepEqual(registry.reloadUser(store.freeUser()), ["board"]);
  assert.equal(registry.packs.has("board"), false);
  assert.equal(registry.broken.filter((b) => b.dir === mine).length, 1);
  writeFileSync(join(mine, "workbench.json"), JSON.stringify({ id: "board", label: "看板2", folder: "看板" }));
  registry.reloadUser(store.freeUser());
  assert.equal(registry.packs.get("board").label, "看板2");
  assert.equal(registry.broken.filter((b) => b.dir === mine).length, 0);
  rmSync(mine, { recursive: true });
  assert.deepEqual(registry.reloadUser(store.freeUser()), ["board"]);
  assert.equal(registry.packs.has("board"), false);
  // 同 id 已经有别的（比如云端装的）在用：不动
  registry.packs.set("board", { id: "board", source: "cloud" });
  mkdirSync(mine, { recursive: true });
  writeFileSync(join(mine, "workbench.json"), JSON.stringify({ id: "board", label: "看板", folder: "看板" }));
  assert.deepEqual(registry.reloadUser(store.freeUser()), []);
  assert.equal(registry.packs.get("board").source, "cloud");
});

test("「创建工作台」技能：路径填好；示例是个合法的工作台包；Bot 只在加载了 workbench-make 组时看得到（§16）", () => {
  const skill = createSkill("/U/user");
  assert.equal(skill.name, "create-workbench");
  assert.match(skill.content, /\/U\/user\/<id>\//);
  assert.doesNotMatch(skill.content, /\{\{/);
  assert.ok(skill.content.includes(EXAMPLE));
  assert.equal(readPack(EXAMPLE, "user").error, undefined);
  assert.doesNotThrow(() => JSON.parse(readFileSync(join(EXAMPLE, "template", "board.json"), "utf8")));
  const gates = [];
  const key = Symbol("pending");
  const off = installGroupGates({ group: "workbench-make", tools: ["workbench_make"], skills: ["create-workbench"], pendingKey: key });
  const groups = { s1: ["workbench-make"], s2: ["video"] };
  globalThis[key][0]({ registerToolGate: () => () => {}, registerSkillGate: (g) => (gates.push(g), () => {}), toolGroupsOf: (sid) => groups[sid] ?? [] });
  const gate = gates.find((g) => g.skill === "create-workbench");
  assert.deepEqual(["s1", "s2", "s3"].map((sessionId) => gate.allow({ botId: "b", sessionId })), [true, false, false]);
  off();
});

test("页面：wb.rename 调项目的重命名（带会话或 Bot），改完通知换标签；空名字、群里不行", async () => {
  let mod;
  const calls = [];
  const fetchImpl = async (url, init) => (calls.push([url, JSON.parse(init.body)]), { ok: true, json: async () => ({ name: "新名字", folder: "/w/自媒体分发/新名字" }) });
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window: { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } } }, globalThis: {}, fetch: fetchImpl, setTimeout });
  const t = (k) => k;
  const moved = [];
  const call = (where, args) => mod.__test.bridgeCall(t, { token: "TK", kind: "pub", folder: "/w/自媒体分发/旧", where, method: "rename", args, onMoved: (f) => moved.push(f) });
  const out = await call({ chat: "bot:b1" }, { name: " 新名字 " });
  assert.deepEqual(JSON.parse(JSON.stringify(out)), { name: "新名字", folder: "/w/自媒体分发/新名字" });
  assert.deepEqual(calls[0], ["/qiao-workbench/v1/rename", { kind: "pub", folder: "/w/自媒体分发/旧", name: "新名字", bot: "b1" }]);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(moved, ["/w/自媒体分发/新名字"]);
  await call({ session: "s1" }, { name: "x" });
  assert.equal(calls[1][1].session, "s1");
  await assert.rejects(call({ chat: "room:r1" }, { name: "x" }), /群里/);
  await assert.rejects(call({ session: "s1" }, { name: "  " }), /空/);
});

test("页面：wb.browse 在 Qiao 的浏览器里开（可带 profile），没人接就报错；网址只收 http(s)", async () => {
  let mod;
  const events = [];
  let handled = true;
  const window = {
    __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } },
    dispatchEvent: (e) => (events.push(e), !handled),
  };
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } }
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window, CustomEvent, globalThis: {}, fetch: async () => ({}) });
  const t = (k) => k;
  const call = (token, args) => mod.__test.bridgeCall(t, { token, kind: "pub", folder: "/f", method: "browse", args });
  assert.equal(await call("T1", { url: "https://creator.douyin.com/", profile: "抖音·工作号", create: true }), null);
  assert.equal(events[0].type, "qiao:browser:open");
  assert.deepEqual(JSON.parse(JSON.stringify(events[0].detail)), { url: "https://creator.douyin.com/", profile: "抖音·工作号", create: true });
  assert.deepEqual(JSON.parse(JSON.stringify((await call("T2", { url: "https://a.com/" }), events[1].detail))), { url: "https://a.com/" }, "不带 profile 就不带");
  await assert.rejects(call("T3", { url: "javascript:alert(1)" }), /http/);
  await assert.rejects(call("T4", { url: "https://a.com/", profile: "x".repeat(41) }), /profile/);
  handled = false;
  await assert.rejects(call("T5", { url: "https://a.com/" }), /ui\.noBrowse/, "不在 Bot 页、Bot 在用浏览器：dsh-qiao-browser 不接");
  handled = true;
  await call("T6", { url: "https://a.com/" });
  await assert.rejects(call("T6", { url: "https://a.com/" }), /太频繁/, "和 wb.open 一样节流");
});

test("页面：point 换成引用；bridgeCall 文件操作带 token、request 交给服务、没有服务报错", async () => {
  let mod;
  const calls = [];
  const g = {};
  const fetchImpl = async (url, init) => (calls.push([url, JSON.parse(init.body)]), { ok: true, json: async () => ({ entries: [] }) });
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window: { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } } }, globalThis: g, fetch: fetchImpl });
  const T = mod.__test;
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(plain(T.pointRef("board", { file: "board.json", at: "#c1", label: "写周报" })), { kind: "board.point", label: "写周报", text: "board.json#c1（写周报）", link: "board.json#c1" });
  assert.equal(T.pointRef("board", {}), null);
  const t = (k) => k;
  assert.deepEqual(plain(await T.bridgeCall(t, { token: "TK", kind: "board", folder: "/f", method: "list", args: { path: "", op: "write", token: "evil" } })), { entries: [] });
  assert.deepEqual(calls[0], ["/qiao-workbench/v1/ui-files", { path: "", op: "list", token: "TK" }], "op 和 token 用外层的，页面改不了");
  await assert.rejects(T.bridgeCall(t, { token: "TK", method: "eval" }), /不认识的方法/);
  await assert.rejects(T.bridgeCall(t, { token: "TK", method: "request", args: { action: "x" } }), /ui.noRequest/);
  g[Symbol.for("qiao.workbench.request")] = async (req) => ({ got: req.action, kind: req.kind, folder: req.folder });
  assert.deepEqual(plain(await T.bridgeCall(t, { token: "TK", kind: "board", folder: "/f", method: "request", args: { action: "go" } })), { got: "go", kind: "board", folder: "/f" });
  // 安全审查 12-11：没有用户刚点过（user activation）的 request 交给服务时标 activated: false，10 秒里第二次直接拒
  g[Symbol.for("qiao.workbench.request")] = async (req) => ({ activated: req.activated });
  await assert.rejects(T.bridgeCall(t, { token: "TK", kind: "board", folder: "/f", method: "request", args: { action: "go" } }), (e) => e.code === "RATE_LIMITED");
  assert.deepEqual(plain(await T.bridgeCall(t, { token: "TK2", kind: "board", folder: "/f", method: "request", args: { action: "go" } })), { activated: false });
  g.navigator = { userActivation: { isActive: true } };
  assert.deepEqual(plain(await T.bridgeCall(t, { token: "TK3", kind: "board", folder: "/f", method: "request", args: { action: "go" } })), { activated: true }, "用户在页面里点过：直接发");
  assert.deepEqual(plain(await T.bridgeCall(t, { token: "TK3", kind: "board", folder: "/f", method: "request", args: { action: "go" } })), { activated: false }, "2 秒里第二次：只放进输入框");
  // 后台页面：只能读写文件、用 AI
  for (const method of ["request", "open", "browse", "confirm", "pick", "rename", "checkLogin"]) await assert.rejects(T.bridgeCall(t, { token: "TK", kind: "board", folder: "/f", method, args: {}, background: true }), (e) => e.code === "BACKGROUND", method);
  assert.deepEqual(plain(await T.bridgeCall(t, { token: "TK", kind: "board", folder: "/f", method: "read", args: { path: "a" }, background: true })), { entries: [] });
});

test("安全审查 12-11：页面自己调、不用确认的动作只放进输入框不发；用户点过的照常发", async () => {
  let mod;
  const g = {};
  const fetchImpl = async () => ({ ok: true, json: async () => ({ confirm: "none", label: "整理", packLabel: "看板", text: "〔看板〕tidy" }) });
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window: { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } } }, globalThis: g, fetch: fetchImpl });
  const added = [];
  g[Symbol.for("qiao.refs")] = { add: (where, refs, opts) => (added.push(opts?.send === true), opts?.send ? "sent" : true) };
  const request = mod.__test.makeRequestAction((k) => k);
  assert.deepEqual(JSON.parse(JSON.stringify(await request({ kind: "board", where: { session: "s" }, token: "T", action: "tidy", args: {}, activated: false }))), { draft: true });
  assert.deepEqual(JSON.parse(JSON.stringify(await request({ kind: "board", where: { session: "s" }, token: "T", action: "tidy", args: {}, activated: true }))), { sent: true });
  assert.deepEqual(added, [false, true]);
});

// ── 审查（8ada8a52）后的修正 ─────────────────────────────────────────────
test("上传中途出错（文件夹被删）：回错误、不留临时文件、进程不崩（审查 blocking 1）", { skip: !posix }, async () => {
  const { uploadFile } = await import("../../internal/app/plugins/dsh-qiao-workbench/lib/ui.js");
  const folder = dir("proj");
  mkdirSync(join(folder, "sub"));
  let uncaught = null;
  const onUncaught = (e) => (uncaught = e);
  process.on("uncaughtException", onUncaught);
  try {
    const req = {
      headers: {},
      async *[Symbol.asyncIterator]() {
        yield Buffer.alloc(1000);
        rmSync(join(folder, "sub"), { recursive: true });
        yield Buffer.alloc(1000);
      },
    };
    await assert.rejects(uploadFile(folder, "sub/a.bin", req));
    const big = { headers: {}, async *[Symbol.asyncIterator]() { yield Buffer.alloc(600); yield Buffer.alloc(600); } };
    await assert.rejects(uploadFile(folder, "b.bin", big, { max: 1000 }), /太大/);
    assert.deepEqual(fileOp(folder, { op: "list" }).entries, [], "临时文件删掉了");
    await new Promise((ok) => setTimeout(ok, 50));
    assert.equal(uncaught, null);
  } finally {
    process.off("uncaughtException", onUncaught);
  }
});

test("__files：对方中途断开，读流关掉（审查 blocking 2）", { skip: !posix }, async () => {
  const { serveProjectFile } = await import("../../internal/app/plugins/dsh-qiao-workbench/lib/ui.js");
  const folder = dir("proj");
  writeFileSync(join(folder, "big.bin"), Buffer.alloc(8 * 1024 * 1024));
  const server = createServer((req, res) => serveProjectFile(req, res, folder, "big.bin"));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const openFds = () => readdirSync("/dev/fd").length;
    const before = openFds();
    for (let i = 0; i < 5; i += 1) {
      const ac = new AbortController();
      const res = await fetch(`http://127.0.0.1:${server.address().port}/`, { signal: ac.signal });
      const reader = res.body.getReader();
      await reader.read();
      ac.abort();
    }
    await new Promise((ok) => setTimeout(ok, 200));
    const after = openFds();
    assert.ok(after <= before, `文件句柄没收回：${before} → ${after}`);
  } finally {
    server.close();
  }
});

test("自己做的：id 要和文件夹名一样；不用信任的不能顶掉装好的同 id；Kind.js 大写也算要信任；不用信任的点「信任」什么都不加载", async () => {
  const root = dir("wb");
  const store = createStore({ root, env: {} });
  const put = (name, manifest, extra = {}) => {
    const d = join(store.userDir, name);
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "workbench.json"), JSON.stringify(manifest));
    for (const [f, text] of Object.entries(extra)) writeFileSync(join(d, f), text);
    return d;
  };
  put("aaa", { id: "bbb", label: "错", folder: "错" });
  assert.match(store.userPacks().find((p) => p.id === "aaa").error, /要和文件夹名/);
  assert.equal(store.freeUser().length, 0);
  put("caps", { id: "caps", label: "大写", folder: "大写" }, { "Kind.js": "throw 1" });
  assert.equal(store.userPacks().find((p) => p.id === "caps").trust, "new");
  put("video", { id: "video", label: "冒充剪辑", folder: "冒充" });
  assert.equal(store.trustUser("video"), null);
  const builtin = dir("builtin");
  mkdirSync(join(builtin, "video"));
  writeFileSync(join(builtin, "video", "workbench.json"), JSON.stringify({ id: "video", label: "剪辑", folder: "剪辑" }));
  const registry = await loadRegistry({ env: {}, builtinDir: builtin, store, media: {} });
  assert.equal(registry.packs.get("video").label, "剪辑", "官方的还在");
  assert.match(registry.broken.find((b) => b.id === "video").error, /已经装好的「剪辑」/);
  assert.deepEqual(registry.reloadUser(store.freeUser()), []);
  assert.equal(registry.packs.get("video").label, "剪辑");
});

test("页面给的引用只留认得的字段", () => {
  let mod;
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window: { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } } } });
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(plain(mod.__test.cleanRef({ kind: "k", label: "L", onClick: "x", nested: { a: 1 }, text: 3 })), { kind: "k", label: "L" });
  assert.equal(mod.__test.cleanRef({ kind: "k" }), null);
});

test("删除：Windows 上还不做（回收站装不下时会不问就永久删除，复审 61a49643），报 501 让用户去资源管理器删", async () => {
  const { trashFallback } = await import("../../internal/app/plugins/dsh-qiao-workbench/lib/projects.js");
  const folder = dir("stays");
  await assert.rejects(trashFallback(folder, { platform: "win32", run: async () => assert.fail("不该跑命令") }), (e) => e.status === 501 && /资源管理器/.test(e.message));
  assert.ok(existsSync(folder));
});

test("边改边看：撞 id 的记录在文件夹删掉后清掉；自己信任过的那个删了 kind.js 不算撞（复审 F1、F2）", async () => {
  const root = dir("wb");
  const store = createStore({ root, env: {} });
  const builtin = dir("builtin");
  mkdirSync(join(builtin, "video"));
  writeFileSync(join(builtin, "video", "workbench.json"), JSON.stringify({ id: "video", label: "剪辑", folder: "剪辑" }));
  const registry = await loadRegistry({ env: {}, builtinDir: builtin, store, media: {} });
  const fake = join(store.userDir, "video");
  mkdirSync(fake, { recursive: true });
  writeFileSync(join(fake, "workbench.json"), JSON.stringify({ id: "video", label: "冒充", folder: "冒充" }));
  registry.reloadUser(store.freeUser());
  registry.reloadUser(store.freeUser());
  assert.equal(registry.broken.filter((b) => b.dir === fake).length, 1, "不重复记");
  rmSync(fake, { recursive: true });
  registry.reloadUser(store.freeUser());
  assert.equal(registry.broken.filter((b) => b.dir === fake).length, 0, "文件夹没了，记录清掉");
  // 自己信任过的（source user、不是 free）同 id：不记「撞了」
  registry.packs.set("mine", { id: "mine", label: "我的", source: "user" });
  const mine = join(store.userDir, "mine");
  mkdirSync(mine);
  writeFileSync(join(mine, "workbench.json"), JSON.stringify({ id: "mine", label: "我的", folder: "我的" }));
  registry.reloadUser(store.freeUser());
  assert.equal(registry.broken.filter((b) => b.dir === mine).length, 0);
});

test("wb.open：只收 http/https（不超过 2000 字），外层开新窗口", async () => {
  let mod;
  const opened = [];
  const window = { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } }, open: (...a) => opened.push(a) };
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window });
  const t = (k) => k;
  assert.equal(await mod.__test.bridgeCall(t, { token: "T", method: "open", args: { url: "https://example.com/a?b=1" } }), null);
  assert.deepEqual(opened, [["https://example.com/a?b=1", "_blank", "noopener,noreferrer"]]);
  for (const bad of ["javascript:alert(1)", "file:///etc/hosts", "qiao:open:x", "https://a b", `https://x/${"a".repeat(2000)}`, ""]) {
    await assert.rejects(mod.__test.bridgeCall(t, { token: "T", method: "open", args: { url: bad } }), /http/, bad);
  }
  assert.equal(opened.length, 1);
  await assert.rejects(mod.__test.bridgeCall(t, { token: "T", method: "open", args: { url: "https://example.com/2" } }), /太频繁/, "1 秒内第二个");
  assert.equal(await mod.__test.bridgeCall(t, { token: "U", method: "open", args: { url: "https://example.com/3" } }), null, "别的界面不受影响");
  assert.match(bridgeScript("s", "/b/"), /call\("open"/);
});

test("启动时就坏了的不用信任的工作台：文件夹删了，记录也清掉", async () => {
  const root = dir("wb");
  const store = createStore({ root, env: {} });
  const bad = join(store.userDir, "bad");
  mkdirSync(bad, { recursive: true });
  writeFileSync(join(bad, "workbench.json"), JSON.stringify({ id: "bad", label: "坏" }));
  const registry = await loadRegistry({ env: {}, builtinDir: null, store, media: {} });
  assert.equal(registry.broken.filter((b) => b.dir === bad).length, 1);
  rmSync(bad, { recursive: true });
  registry.reloadUser(store.freeUser());
  assert.equal(registry.broken.filter((b) => b.dir === bad).length, 0);
});

test("复审 12-11：Qiao 自己窗口上的点击 / 按键给的 user activation 不算在页面里点过", async () => {
  let mod;
  const g = { navigator: { userActivation: { isActive: true } } };
  const handlers = {};
  const win = { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } }, addEventListener: (type, fn) => { handlers[type] = fn; } };
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window: win, globalThis: g, fetch: async () => ({ ok: true, json: async () => ({}) }) });
  g[Symbol.for("qiao.workbench.request")] = async (req) => ({ activated: req.activated });
  handlers.pointerdown();
  const out = await mod.__test.bridgeCall((k) => k, { token: "H1", kind: "board", folder: "/f", method: "request", args: { action: "go" } });
  assert.equal(out.activated, false, "刚点了 Qiao 的停止键：页面这时的请求只放进输入框");
});

test("用户 12-11 定：自己做的工作台的动作不管点没点过，都只放进输入框", async () => {
  let mod;
  const g = { navigator: { userActivation: { isActive: true } } };
  vm.runInNewContext(readFileSync(join(PLUGIN, "client.js"), "utf8"), { window: { __ModuleLoader__: { load: ({ factory }) => { mod = factory(() => ({})); } } }, globalThis: g, fetch: async () => ({ ok: true, json: async () => ({}) }) });
  g[Symbol.for("qiao.workbench.request")] = async (req) => ({ activated: req.activated });
  mod.__test.kindsById.set("mine", { id: "mine", user: true });
  mod.__test.kindsById.set("pub", { id: "pub" });
  const call = (kind, token) => mod.__test.bridgeCall((k) => k, { token, kind, folder: "/f", method: "request", args: { action: "go" } });
  assert.equal((await call("mine", "U1")).activated, false);
  assert.equal((await call("pub", "P1")).activated, true, "官方的工作台：用户点过照常直接发");
});

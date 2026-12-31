// dsh-qiao-workbench 的依赖安装：lib/untar.js（解 qiao-workbench 打的 .tar.xz / .tar.zst / .tgz）、lib/deps.js（下载、断点续传、校验、分阶段、重试）。
// 跑：node --test scripts/workbench/deps.test.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { spawnSync } from "node:child_process";
import { gzipSync, zstdCompressSync } from "node:zlib";

import { createDeps, platformKey } from "../../internal/app/plugins/dsh-qiao-workbench/lib/deps.js";
import { extractTar, extractTarGz, parsePax, safeTarget } from "../../internal/app/plugins/dsh-qiao-workbench/lib/untar.js";

const tmp = mkdtempSync(join(tmpdir(), "qwb-deps-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const dir = (name) => {
  const d = join(tmp, `${name}-${++n}`);
  mkdirSync(d, { recursive: true });
  return d;
};

// ── 测试用的 tar 生成（和 qiao-workbench lib/tar.mjs 一样的格式：ustar + 长路径用 pax 'x'）──
function header({ name, prefix = "", mode = 0o644, size = 0, type = "0" }) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100);
  h.write(`${mode.toString(8).padStart(7, "0")}\0`, 100);
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  h.fill(0x20, 148, 156);
  h.write(type, 156);
  h.write("ustar\0", 257);
  h.write("00", 263);
  h.write(prefix, 345);
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return h;
}
const pad = (len) => Buffer.alloc((512 - (len % 512)) % 512);
function tar(entries, { end = true } = {}) {
  const parts = [];
  for (const e of entries) {
    const content = Buffer.from(e.content ?? "");
    if (e.pax) {
      const body = ` path=${e.pax}\n`;
      let len = Buffer.byteLength(body) + 2;
      while (Buffer.byteLength(`${len}${body}`) !== len) len = Buffer.byteLength(`${len}${body}`);
      const rec = Buffer.from(`${len}${body}`);
      parts.push(header({ name: "PaxHeader", size: rec.length, type: "x" }), rec, pad(rec.length));
    }
    parts.push(header({ name: e.name ?? "x", prefix: e.prefix, mode: e.mode, size: content.length, type: e.type ?? "0" }), content, pad(content.length));
  }
  if (end) parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}
const tarGz = (entries, opts) => gzipSync(tar(entries, opts));
// xz 用 Python 的 lzma 压（和 qiao-workbench lib/compress.mjs 一样：-9e，CRC32）
function xz(buf) {
  const out = spawnSync("python3", ["-c", "import lzma,sys; sys.stdout.buffer.write(lzma.compress(sys.stdin.buffer.read(), format=lzma.FORMAT_XZ, check=lzma.CHECK_CRC32, preset=9 | lzma.PRESET_EXTREME))"], { input: buf, maxBuffer: 1 << 28 });
  assert.equal(out.status, 0, String(out.stderr));
  return out.stdout;
}
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

// ── untar ──

test("解包：普通文件、目录、长路径（pax）、可执行位保留", async () => {
  const long = `node_modules/${"a".repeat(120)}/${"b".repeat(80)}/index.js`;
  const file = join(dir("t"), "x.tgz");
  const out = dir("out");
  writeFileSync(file, tarGz([{ name: "bin/run", mode: 0o755, content: "#!/bin/sh" }, { name: "dir", type: "5" }, { pax: long, name: "short", content: "long ok" }, { name: "empty.txt", content: "" }]));
  const got = await extractTarGz(file, out);
  assert.equal(got.files, 3);
  assert.equal(readFileSync(join(out, long), "utf8"), "long ok");
  assert.ok(statSync(join(out, "bin/run")).mode & 0o100, "可执行位");
  assert.ok(existsSync(join(out, "dir")));
});

test("解包：符号链接、跑出去的路径、不完整的包都拒绝", async () => {
  const bad = async (entries, opts) => {
    const file = join(dir("t"), "x.tgz");
    writeFileSync(file, tarGz(entries, opts));
    return extractTarGz(file, dir("out"));
  };
  await assert.rejects(bad([{ name: "link", type: "2" }]), /不收的条目/);
  await assert.rejects(bad([{ name: "../evil", content: "x" }]), /不安全/);
  await assert.rejects(bad([{ pax: "a/../../evil", name: "x", content: "x" }]), /不安全/);
  await assert.rejects(bad([{ name: "a", content: "x" }], { end: false }), /不完整/);
  assert.throws(() => safeTarget("/r", "/etc/passwd"), /不安全/);
  assert.deepEqual(parsePax("16 path=abc/def\n"), { path: "abc/def" });
});

// ── 依赖安装 ──

function serve(routes) {
  const hits = [];
  const server = createServer((req, res) => {
    const route = routes[req.url];
    hits.push({ url: req.url, range: req.headers.range ?? null });
    if (!route) return res.writeHead(404).end();
    const body = route.body;
    let start = 0;
    const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? "");
    if (m) start = Number(m[1]);
    if (start >= body.length && start > 0) return res.writeHead(416).end();
    res.writeHead(m ? 206 : 200, { "content-length": body.length - start });
    const chunk = body.subarray(start);
    if (route.cutAfter && hits.filter((h) => h.url === req.url).length === 1) {
      res.write(chunk.subarray(0, route.cutAfter));
      return setTimeout(() => res.destroy(), 10);
    }
    res.end(chunk);
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ base: `http://127.0.0.1:${server.address().port}`, hits, close: () => server.close() })));
}

const PLATFORM = platformKey();

test("装依赖：下载、校验、解到 runtime/<id>/<版本>、写 .complete 和状态文件；同时调两次只下一次", async () => {
  const body = tarGz([{ name: "node_modules/openfilm/bin/openfilm.mjs", content: "console.log(1)" }]);
  const srv = await serve({ "/of.tgz": { body } });
  try {
    const runtime = dir("rt");
    const deps = createDeps({ runtime });
    deps.add([{ id: "openfilm", version: "0.5.5-1", stage: "required", assets: { any: { url: `${srv.base}/of.tgz`, sha256: sha(body), size: body.length } } }, { id: "ffmpeg", from: "qiao-video", stage: "required" }]);
    assert.equal(deps.has("ffmpeg"), false, "from 的不归这里");
    const [a, b] = await Promise.all([deps.ready("openfilm"), deps.ready("openfilm")]);
    assert.equal(a, b);
    assert.equal(srv.hits.length, 1, "只下一次");
    assert.ok(existsSync(join(a, ".complete")));
    assert.equal(readFileSync(join(a, "node_modules/openfilm/bin/openfilm.mjs"), "utf8"), "console.log(1)");
    assert.equal(JSON.parse(readFileSync(deps.statusFile("openfilm"), "utf8")).state, "done");
    assert.equal(deps.progress("openfilm").state, "done");
    await deps.ready("openfilm");
    assert.equal(srv.hits.length, 1, "装好了不再下");
  } finally {
    srv.close();
  }
});

test("装依赖：断了接着下（Range），不从头来", async () => {
  const body = tarGz([{ name: "big.bin", content: "x".repeat(200_000) }]);
  const srv = await serve({ "/big.tgz": { body, cutAfter: Math.floor(body.length / 2) } });
  try {
    const deps = createDeps({ runtime: dir("rt") });
    deps.add([{ id: "chs", version: "1", stage: "required", assets: { [PLATFORM]: { url: `${srv.base}/big.tgz`, sha256: sha(body), size: body.length } } }]);
    await assert.rejects(deps.ready("chs"));
    assert.equal(deps.progress("chs").state, "failed");
    await deps.ready("chs");
    const second = srv.hits[1];
    assert.match(second.range ?? "", /^bytes=\d+-$/, "第二次带 Range");
    assert.ok(Number(/\d+/.exec(second.range)[0]) > 0);
    assert.equal(deps.installed("chs"), true);
  } finally {
    srv.close();
  }
});

test("装依赖：校验不对删掉半截、报错；没有这台电脑的包标 unavailable；background 失败排重试", async () => {
  const body = tarGz([{ name: "a", content: "a" }]);
  const srv = await serve({ "/a.tgz": { body } });
  try {
    const timers = [];
    const runtime = dir("rt");
    const deps = createDeps({ runtime, setTimer: (fn, ms) => (timers.push({ fn, ms }), { unref() {} }) });
    deps.add([
      { id: "bad", version: "1", stage: "background", assets: { any: { url: `${srv.base}/a.tgz`, sha256: "0".repeat(64), size: body.length } } },
      { id: "other", version: "1", stage: "required", assets: { "plan9-mips": { url: `${srv.base}/a.tgz`, sha256: sha(body) } } },
    ]);
    await assert.rejects(deps.ready("bad"), /校验不对/);
    assert.ok(!existsSync(join(runtime, ".downloads", `bad-1-${PLATFORM}.gzip.part`)), "坏的半截删了");
    assert.equal(timers.length, 1, "background 排了重试");
    assert.equal(timers[0].ms, 30_000);
    assert.equal(deps.available("other"), false);
    await assert.rejects(deps.ready("other"), /没有这台电脑/);
    assert.equal(deps.progress("other").state, "unavailable");
    assert.equal(timers.length, 1, "unavailable 不重试");
  } finally {
    srv.close();
  }
});

test("prepare：先等 required 装完，background 后台装（不等）", async () => {
  const req = tarGz([{ name: "r", content: "r" }]);
  const bg = tarGz([{ name: "b", content: "b" }]);
  let release;
  const gate = new Promise((ok) => (release = ok));
  const srv = await serve({ "/r.tgz": { body: req }, "/b.tgz": { body: bg } });
  try {
    const deps = createDeps({ runtime: dir("rt"), fetchImpl: async (url, init) => (url.endsWith("/b.tgz") ? (await gate, fetch(url, init)) : fetch(url, init)) });
    deps.add([
      { id: "r", version: "1", stage: "required", assets: { any: { url: `${srv.base}/r.tgz`, sha256: sha(req), size: req.length } } },
      { id: "b", version: "1", stage: "background", assets: { any: { url: `${srv.base}/b.tgz`, sha256: sha(bg), size: bg.length } } },
    ]);
    await deps.prepare();
    assert.equal(deps.installed("r"), true);
    assert.equal(deps.installed("b"), false, "background 还在装，prepare 不等它");
    release();
    await deps.ready("b");
    assert.equal(deps.installed("b"), true);
  } finally {
    srv.close();
  }
});

test("解包：xz（WebAssembly 解码器）和 zstd 都能解，内容一样", async () => {
  const raw = tar([{ name: "a/b.txt", content: "hello ".repeat(5000) }, { name: "bin/x", mode: 0o755, content: "#!/bin/sh" }]);
  for (const [format, body] of [["xz", xz(raw)], ["zstd", zstdCompressSync(raw)]]) {
    const file = join(dir("t"), `x.tar.${format}`);
    writeFileSync(file, body);
    const out = dir("out");
    const got = await extractTar(file, out, { format });
    assert.equal(got.files, 2, format);
    assert.equal(readFileSync(join(out, "a/b.txt"), "utf8"), "hello ".repeat(5000));
  }
  const broken = join(dir("t"), "bad.tar.xz");
  writeFileSync(broken, gzipSync(raw));
  await assert.rejects(extractTar(broken, dir("out"), { format: "xz" }));
  await assert.rejects(extractTar(broken, dir("out"), { format: "lz4" }), /不认识/);
});

test("装依赖：xz 解不开时改用 zstd 后备；下载失败不走后备", async () => {
  const raw = tar([{ name: "node_modules/x/index.js", content: "ok" }]);
  const notXz = gzipSync(raw); // 校验对得上、但 xz 解码器解不开（模拟解码器坏了）
  const zst = zstdCompressSync(raw);
  const srv = await serve({ "/d.tar.xz": { body: notXz }, "/d.tar.zst": { body: zst } });
  try {
    const runtime = dir("rt");
    const logs = [];
    const deps = createDeps({ runtime, log: (m) => logs.push(m) });
    const fallback = { url: `${srv.base}/d.tar.zst`, sha256: sha(zst), size: zst.length, format: "zstd" };
    deps.add([
      { id: "d", version: "1", stage: "required", assets: { any: { url: `${srv.base}/d.tar.xz`, sha256: sha(notXz), size: notXz.length, format: "xz", fallback } } },
      { id: "e", version: "1", stage: "required", assets: { any: { url: `${srv.base}/missing.tar.xz`, sha256: "0".repeat(64), size: 1, format: "xz", fallback } } },
    ]);
    const at = await deps.ready("d");
    assert.equal(readFileSync(join(at, "node_modules/x/index.js"), "utf8"), "ok");
    assert.equal(JSON.parse(readFileSync(join(at, ".complete"), "utf8")).format, "zstd");
    assert.ok(logs.some((m) => m.includes("改用 zstd")));
    assert.ok(!existsSync(join(runtime, ".downloads", `d-1-${PLATFORM}.xz.part`)), "解不开的 xz 删了");
    const before = srv.hits.length;
    await assert.rejects(deps.ready("e"), /HTTP 404/);
    assert.equal(srv.hits.length, before + 1, "下载失败不去下后备");
  } finally {
    srv.close();
  }
});

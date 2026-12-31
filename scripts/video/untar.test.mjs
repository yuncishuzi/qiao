/**
 * untar.test.mjs — .tar.gz 流式解包（src/untar.js），以及 macOS 上 yt-dlp 目录版的安装和迁移
 * （src/media-tools.js 的 ensureYtdlp，platform 强制成 darwin，对着本机假 release）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';

import { extractTarGz } from '../../internal/app/plugins/dsh-qiao-video/src/untar.js';
import {
  YTDLP_DIR_ASSET, YTDLP_TAG, __resetMediaTools, __ytdlpBackground, ensureYtdlp,
} from '../../internal/app/plugins/dsh-qiao-video/src/media-tools.js';
import { discoverYtdlp, useYtdlpPath } from '../../internal/app/plugins/dsh-qiao-video/src/ytdlp.js';

/** 最小 USTAR 写入：entries = [{ name, type:'0'|'5'|'2', mode, data }] */
function ustar(entries) {
  const blocks = [];
  for (const e of entries) {
    const h = Buffer.alloc(512);
    const data = Buffer.from(e.data ?? '');
    h.write(e.name, 0, 100, 'utf8');
    h.write(`${(e.mode ?? 0o644).toString(8).padStart(7, '0')}\0`, 100);
    h.write('0000000\0', 108); h.write('0000000\0', 116);
    h.write(`${((e.type ?? '0') === '0' ? data.length : 0).toString(8).padStart(11, '0')}\0`, 124);
    h.write('00000000000\0', 136);
    h.write('        ', 148);
    h.write(e.type ?? '0', 156);
    h.write('ustar\0', 257); h.write('00', 263);
    let sum = 0; for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    blocks.push(h);
    if (e.type === '0' || e.type === undefined) {
      blocks.push(data, Buffer.alloc((512 - (data.length % 512)) % 512));
    }
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

const fromBuf = (buf) => Readable.from([buf.subarray(0, 700), buf.subarray(700)]);

test('extractTarGz：目录、文件、可执行位都对，跨块边界也能解', async () => {
  const root = await mkdtemp(join(tmpdir(), 'untar-'));
  const big = 'x'.repeat(1500);
  const r = await extractTarGz(fromBuf(ustar([
    { name: '_internal/', type: '5', mode: 0o755 },
    { name: '_internal/lib.txt', data: big },
    { name: 'yt-dlp_macos', data: '#!/bin/sh\necho 1\n', mode: 0o755 },
    { name: 'empty', data: '' },
  ])), root);
  assert.deepEqual(r, { files: 3, dirs: 1 });
  assert.equal(await readFile(join(root, '_internal/lib.txt'), 'utf8'), big);
  if (process.platform !== 'win32') assert.equal(statSync(join(root, 'yt-dlp_macos')).mode & 0o777, 0o755);
  assert.equal(await readFile(join(root, 'empty'), 'utf8'), '');
});

test('extractTarGz：拒绝写到目录外面的路径，拒绝不认识的条目类型', async () => {
  const root = await mkdtemp(join(tmpdir(), 'untar-'));
  await assert.rejects(() => extractTarGz(fromBuf(ustar([{ name: '../evil', data: 'x' }])), root), /不安全的路径/);
  await assert.rejects(() => extractTarGz(fromBuf(ustar([{ name: '/etc/evil', data: 'x' }])), root), /不安全的路径/);
  await assert.rejects(() => extractTarGz(fromBuf(ustar([{ name: 'link', type: '2' }])), root), /不支持的条目类型/);
  assert.ok(!existsSync(join(root, '..', 'evil')));
});

const sha = (b) => createHash('sha256').update(b).digest('hex');
async function serveRelease(assets, version) {
  const files = new Map();
  const sums = [];
  for (const [name, body] of Object.entries(assets)) {
    files.set(`/${YTDLP_TAG}/${name}`, body);
    sums.push(`${sha(body)}  ${name}`);
  }
  files.set(`/${YTDLP_TAG}/SHA256SUMS`, Buffer.from(`${sums.join('\n')}\n`));
  files.set(`/${YTDLP_TAG}/VERSION`, Buffer.from(`${version}\n`));
  const server = createServer((req, res) => {
    const body = files.get(req.url);
    if (!body) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-length': body.length }).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}
const okRun = async () => ({ stdout: '2026.10.26\n', stderr: '', code: 0 });
const dirTar = () => ustar([
  { name: '_internal/', type: '5', mode: 0o755 },
  { name: '_internal/base_library.zip', data: 'lib' },
  { name: 'yt-dlp_macos', data: 'onedir', mode: 0o755 },
]);

test('macOS：没有 yt-dlp 时直接装目录版', async () => {
  __resetMediaTools();
  const home = await mkdtemp(join(tmpdir(), 'ytdir-'));
  const srv = await serveRelease({ [YTDLP_DIR_ASSET]: dirTar(), 'yt-dlp-darwin.gz': gzipSync(Buffer.from('onefile')) }, '2026.10.26');
  try {
    const path = await ensureYtdlp({ env: { DSH_HOME: home, QIAO_RUNTIME_BASE_URL: srv.base }, run: okRun, platform: 'darwin' });
    const bin = join(home, 'qiao-video', 'bin');
    assert.equal(path, join(bin, 'yt-dlp-dir', 'yt-dlp_macos'));
    assert.equal(await readFile(path, 'utf8'), 'onedir');
    assert.ok(existsSync(join(bin, 'yt-dlp-dir', '_internal', 'base_library.zip')));
    assert.ok(!existsSync(join(bin, 'yt-dlp')), '不该再下单文件版');
    assert.ok(!existsSync(join(bin, 'yt-dlp-dir.tar.gz')) && !existsSync(join(bin, 'yt-dlp-dir.new')), '不留中间文件');
    assert.equal((await readFile(join(bin, 'yt-dlp-dir.version'), 'utf8')).trim(), '2026.10.26');
  } finally {
    await srv.close();
    __resetMediaTools();
    useYtdlpPath(null);
  }
});

test('macOS：已经有单文件版的，这次照用，后台换成目录版，换好后删掉单文件版', async () => {
  __resetMediaTools();
  const home = await mkdtemp(join(tmpdir(), 'ytdir-'));
  const bin = join(home, 'qiao-video', 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'yt-dlp'), 'old onefile', { mode: 0o755 });
  const srv = await serveRelease({ [YTDLP_DIR_ASSET]: dirTar() }, '2026.10.26');
  try {
    const env = { DSH_HOME: home, QIAO_RUNTIME_BASE_URL: srv.base };
    const first = await ensureYtdlp({ env, run: okRun, platform: 'darwin' });
    assert.equal(first, join(bin, 'yt-dlp'), '这次先用旧的单文件版');
    await __ytdlpBackground();
    assert.ok(existsSync(join(bin, 'yt-dlp-dir', 'yt-dlp_macos')), '后台装好了目录版');
    assert.ok(!existsSync(join(bin, 'yt-dlp')), '单文件版删掉了');
    const tool = await discoverYtdlp({ env: {}, run: okRun });
    assert.equal(tool.bin, join(bin, 'yt-dlp-dir', 'yt-dlp_macos'), '之后的调用用目录版');
    __resetMediaTools();
    assert.equal(await ensureYtdlp({ env, run: okRun, platform: 'darwin' }), join(bin, 'yt-dlp-dir', 'yt-dlp_macos'));
  } finally {
    await srv.close();
    __resetMediaTools();
    useYtdlpPath(null);
  }
});

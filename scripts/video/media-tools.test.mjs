/**
 * media-tools.test.mjs — ffmpeg / yt-dlp 第一次用到时从 qiao-runtime 下载（src/media-tools.js）。
 *
 * 用一个本机假服务模拟 release 目录（SHA256SUMS + 各平台的 .gz），覆盖：
 *   · 有下载地址：钉死版本下载、校验、解压、可执行，并让全插件默认路径指向它；
 *   · 校验不对：拒绝，不留下半截文件，下次调用重试；
 *   · 没有下载地址（开发版）：用本机找到的，不发任何请求；
 *   · yt-dlp：缺了就下载；每天最多查一次 VERSION，有新版本后台换掉。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

import {
  FFMPEG_PACK, YTDLP_DIR_ASSET, YTDLP_TAG, __resetMediaTools, __ytdlpBackground, ensureFfmpeg, ensureYtdlp, osArch,
  ytdlpAsset,
} from '../../internal/app/plugins/dsh-qiao-video/src/media-tools.js';
import * as binaries from '../../internal/app/plugins/dsh-qiao-video/src/binaries.js';
import { parseSums } from '../../internal/app/plugins/dsh-qiao-video/src/download.js';
import { discoverYtdlp, useYtdlpPath, ytdlpPrefix } from '../../internal/app/plugins/dsh-qiao-video/src/ytdlp.js';

/** 假的 yt-dlp 运行：只回版本号（真文件是文本，跑不起来） */
const okRun = async () => ({ stdout: '2026.10.26\n', stderr: '', code: 0 });

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/** 假 release 服务：files 是 `路径 → Buffer`，记录每次请求 */
async function serve(files) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    const body = files.get(req.url);
    if (!body) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-length': body.length }).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    seen,
    files,
    close: () => new Promise((r) => server.close(r)),
  };
}

function release(tag, assets, extra = {}) {
  const files = new Map();
  const sums = [];
  for (const [name, content] of Object.entries(assets)) {
    const gz = gzipSync(Buffer.from(content));
    files.set(`/${tag}/${name}`, gz);
    sums.push(`${sha(gz)}  ${name}`);
  }
  files.set(`/${tag}/SHA256SUMS`, Buffer.from(`${sums.join('\n')}\n`));
  for (const [name, content] of Object.entries(extra)) files.set(`/${tag}/${name}`, Buffer.from(content));
  return files;
}

const exe = (n) => (process.platform === 'win32' ? `${n}.exe` : n);

/** 目录版（onedir）里的可执行文件名，和 media-tools.js 的 YTDLP_DIR_EXE 一致 */
const DIR_EXE = 'yt-dlp_macos';

/** 造一份只有普通文件的 USTAR tar（release 那边会再 gzip 一层，所以这里给未压缩的字节） */
function tar(entries) {
  const blocks = [];
  for (const [name, content] of Object.entries(entries)) {
    const body = Buffer.from(content, 'utf8');
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'utf8');
    header.write('0000755\0', 100, 8, 'utf8');
    header.write('0000000\0', 108, 8, 'utf8');
    header.write('0000000\0', 116, 8, 'utf8');
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'utf8');
    header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136, 12, 'utf8');
    header.write('        ', 148, 8, 'utf8');
    header.write('0', 156, 1, 'utf8');
    header.write('ustar\0', 257, 6, 'utf8');
    header.write('00', 263, 2, 'utf8');
    header.write(`${header.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `, 148, 8, 'utf8');
    blocks.push(header, body);
    const pad = (512 - (body.length % 512)) % 512;
    if (pad) blocks.push(Buffer.alloc(pad));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

/** 假 release：单文件版 + 目录版都放上（macOS 会挑目录版） */
function ytdlpRelease(version, single, dir) {
  const assets = { [ytdlpAsset()]: single };
  if (dir !== undefined) assets[YTDLP_DIR_ASSET] = tar({ [DIR_EXE]: dir });
  return release(YTDLP_TAG, assets, { VERSION: `${version}\n` });
}


test('osArch / ytdlpAsset：和外壳的 runtimeOSArch 同一套命名', () => {
  assert.equal(osArch('darwin', 'arm64'), 'darwin-arm64');
  assert.equal(osArch('darwin', 'x64'), 'darwin-amd64');
  assert.equal(osArch('win32', 'x64'), 'windows-amd64');
  assert.equal(ytdlpAsset('darwin', 'x64'), 'yt-dlp-darwin.gz', 'yt-dlp_macos 是 universal 的');
  assert.equal(ytdlpAsset('win32', 'x64'), 'yt-dlp-windows-amd64.gz');
});

test('parseSums：认 shasum / sha256sum 两种输出', () => {
  const a = 'a'.repeat(64);
  const b = 'b'.repeat(64);
  const m = parseSums(`${a}  ffmpeg-darwin-arm64.gz\n${b} *yt-dlp-darwin.gz\n\nnot a line\n`);
  assert.equal(m.get('ffmpeg-darwin-arm64.gz'), a);
  assert.equal(m.get('yt-dlp-darwin.gz'), b);
  assert.equal(m.size, 2);
});

test('ensureFfmpeg：有下载地址就下载钉死版本，解压成可执行文件并换掉默认路径', async () => {
  __resetMediaTools();
  const home = await mkdtemp(join(tmpdir(), 'mt-home-'));
  const tag = `video-tools-v${FFMPEG_PACK}`;
  const srv = await serve(release(tag, {
    [`ffmpeg-${osArch()}.gz`]: '#!/bin/sh\necho fake ffmpeg\n',
    [`ffprobe-${osArch()}.gz`]: '#!/bin/sh\necho fake ffprobe\n',
  }));
  try {
    const env = { DSH_HOME: home, QIAO_RUNTIME_BASE_URL: `${srv.base}/` };
    const r = await ensureFfmpeg({ env });
    assert.equal(r.source, 'qiao');
    assert.equal(r.ffmpeg, join(home, 'qiao-video', 'bin', `ffmpeg-${FFMPEG_PACK}`, exe('ffmpeg')));
    assert.equal(await readFile(r.ffmpeg, 'utf8'), '#!/bin/sh\necho fake ffmpeg\n', '要解压，不是存 .gz');
    if (process.platform !== 'win32') assert.ok(statSync(r.ffmpeg).mode & 0o111, '要可执行');
    assert.equal(binaries.DEFAULT_FFMPEG, r.ffmpeg, '全插件默认路径要换成下载的这份');
    assert.equal(binaries.DEFAULT_FFPROBE, r.ffprobe);
    // 第二次（新进程）：文件已在，不再请求
    __resetMediaTools();
    const before = srv.seen.length;
    await ensureFfmpeg({ env });
    assert.equal(srv.seen.length, before, '已经下好就不再请求');
  } finally {
    await srv.close();
    __resetMediaTools();
  }
});

test('ensureFfmpeg：校验不对就拒绝，不留半截文件，下次调用重试', async () => {
  __resetMediaTools();
  const home = await mkdtemp(join(tmpdir(), 'mt-home-'));
  const tag = `video-tools-v${FFMPEG_PACK}`;
  const files = release(tag, {
    [`ffmpeg-${osArch()}.gz`]: 'real',
    [`ffprobe-${osArch()}.gz`]: 'real',
  });
  files.set(`/${tag}/ffprobe-${osArch()}.gz`, gzipSync(Buffer.from('tampered')));
  const srv = await serve(files);
  try {
    const env = { DSH_HOME: home, QIAO_RUNTIME_BASE_URL: srv.base };
    await assert.rejects(() => ensureFfmpeg({ env }), /校验不对/);
    const dir = join(home, 'qiao-video', 'bin', `ffmpeg-${FFMPEG_PACK}`);
    assert.ok(!existsSync(join(dir, exe('ffprobe'))), '校验失败不能留下文件');
    // 修好之后下一次调用会重试
    files.set(`/${tag}/ffprobe-${osArch()}.gz`, release(tag, { [`ffprobe-${osArch()}.gz`]: 'real' }).get(`/${tag}/ffprobe-${osArch()}.gz`));
    files.set(`/${tag}/SHA256SUMS`, release(tag, { [`ffmpeg-${osArch()}.gz`]: 'real', [`ffprobe-${osArch()}.gz`]: 'real' }).get(`/${tag}/SHA256SUMS`));
    const r = await ensureFfmpeg({ env });
    assert.equal(await readFile(r.ffprobe, 'utf8'), 'real');
  } finally {
    await srv.close();
    __resetMediaTools();
  }
});

test('ensureFfmpeg：没有下载地址（开发版）就用本机找到的，不发请求', async () => {
  __resetMediaTools();
  const home = await mkdtemp(join(tmpdir(), 'mt-home-'));
  let called = false;
  const r = await ensureFfmpeg({
    env: { DSH_HOME: home, DSH_FFMPEG_PATH: '/opt/x/ffmpeg', DSH_FFPROBE_PATH: '/opt/x/ffprobe' },
    fetchImpl: async () => { called = true; throw new Error('不该请求'); },
  });
  assert.equal(r.source, 'system');
  assert.equal(r.ffmpeg, '/opt/x/ffmpeg');
  assert.equal(called, false);
  __resetMediaTools();
});

test('ensureYtdlp：缺了就下载；过了一天查 VERSION，有新版本后台换掉（单文件版）', async () => {
  __resetMediaTools();
  const home = await mkdtemp(join(tmpdir(), 'mt-home-'));
  // 按 linux 跑：macOS 上「已有单文件版」会走「后台换成目录版」，那条路径另有用例；
  // 这条盯的是单文件版自己每天查 VERSION 的更新，不该跟着跑测试的机器变
  const platform = 'linux';
  const files = ytdlpRelease('2026.10.26', 'yt-dlp v1');
  const srv = await serve(files);
  try {
    const env = { DSH_HOME: home, QIAO_RUNTIME_BASE_URL: srv.base };
    const path = await ensureYtdlp({ env, run: okRun, platform });
    assert.equal(path, join(home, 'qiao-video', 'bin', exe('yt-dlp')));
    assert.equal(await readFile(path, 'utf8'), 'yt-dlp v1');
    assert.equal((await readFile(`${path}.version`, 'utf8')).trim(), '2026.10.26');

    // 当天再用：不查
    __resetMediaTools();
    const before = srv.seen.length;
    await ensureYtdlp({ env, run: okRun, platform });
    assert.equal(srv.seen.length, before, '一天内不重复查版本');

    // 一天后：发现新版本，后台换掉（这次调用立即返回旧的）
    for (const [k, v] of ytdlpRelease('2026.11.02', 'yt-dlp v2')) files.set(k, v);
    await writeFile(join(home, 'qiao-video', 'bin', 'yt-dlp.checked'), String(Date.now() - 25 * 60 * 60 * 1000));
    __resetMediaTools();
    assert.equal(await ensureYtdlp({ env, run: okRun, platform }), path);
    await __ytdlpBackground();
    assert.equal((await readFile(`${path}.version`, 'utf8')).trim(), '2026.11.02');
    assert.equal(await readFile(path, 'utf8'), 'yt-dlp v2');
  } finally {
    await srv.close();
    __resetMediaTools();
  }
});

test('ensureYtdlp：macOS 第一次就装目录版（不用解压，启动快），到点后后台换新版', async () => {
  __resetMediaTools();
  const home = await mkdtemp(join(tmpdir(), 'mt-home-'));
  const bin = join(home, 'qiao-video', 'bin');
  const dirRoot = join(bin, 'yt-dlp-dir');
  const dirExe = join(dirRoot, DIR_EXE);
  const files = ytdlpRelease('2026.10.26', 'yt-dlp single', 'yt-dlp dir v1');
  const srv = await serve(files);
  try {
    const env = { DSH_HOME: home, QIAO_RUNTIME_BASE_URL: srv.base };
    assert.equal(await ensureYtdlp({ env, run: okRun, platform: 'darwin' }), dirExe, 'macOS 首选目录版');
    assert.equal(await readFile(dirExe, 'utf8'), 'yt-dlp dir v1', '要解开目录，不是存 .tar.gz');
    if (process.platform !== 'win32') assert.ok(statSync(dirExe).mode & 0o111, '要保留可执行位');
    assert.equal((await readFile(`${dirRoot}.version`, 'utf8')).trim(), '2026.10.26');
    assert.ok(!existsSync(join(bin, exe('yt-dlp'))), '装了目录版就不该再落一份单文件版');

    // 一天后：后台换成新版本，这次调用仍返回旧的目录版
    for (const [k, v] of ytdlpRelease('2026.11.02', 'yt-dlp single 2', 'yt-dlp dir v2')) files.set(k, v);
    await writeFile(join(bin, 'yt-dlp.checked'), String(Date.now() - 25 * 60 * 60 * 1000));
    __resetMediaTools();
    assert.equal(await ensureYtdlp({ env, run: okRun, platform: 'darwin' }), dirExe);
    await __ytdlpBackground();
    assert.equal((await readFile(dirExe, 'utf8')), 'yt-dlp dir v2');
    assert.equal((await readFile(`${dirRoot}.version`, 'utf8')).trim(), '2026.11.02');
  } finally {
    await srv.close();
    __resetMediaTools();
  }
});

test('ensureYtdlp：macOS 上原来装的单文件版，这次先用，后台换成目录版后删掉单文件', async () => {
  __resetMediaTools();
  const home = await mkdtemp(join(tmpdir(), 'mt-home-'));
  const bin = join(home, 'qiao-video', 'bin');
  const single = join(bin, exe('yt-dlp'));
  const dirExe = join(bin, 'yt-dlp-dir', DIR_EXE);
  // 先按非 mac 装一份单文件版（release 里没有目录版）
  const files = ytdlpRelease('2026.10.26', 'yt-dlp v1');
  const srv = await serve(files);
  try {
    const env = { DSH_HOME: home, QIAO_RUNTIME_BASE_URL: srv.base };
    assert.equal(await ensureYtdlp({ env, run: okRun, platform: 'linux' }), single);
    // 换成带目录版的 release，按 macOS 用：这次先给旧的单文件版
    for (const [k, v] of ytdlpRelease('2026.10.26', 'yt-dlp v1', 'yt-dlp dir v1')) files.set(k, v);
    __resetMediaTools();
    assert.equal(await ensureYtdlp({ env, run: okRun, platform: 'darwin' }), single, '换了也要先用能用的旧版');
    await __ytdlpBackground();
    assert.equal(await readFile(dirExe, 'utf8'), 'yt-dlp dir v1');
    assert.ok(!existsSync(single), '目录版装好了就把单文件版删掉');
    assert.ok(!existsSync(`${single}.version`));
  } finally {
    await srv.close();
    __resetMediaTools();
  }
});

test('ensureYtdlp：没有下载地址就交给 discoverYtdlp（返回 null）', async () => {
  __resetMediaTools();
  assert.equal(await ensureYtdlp({ env: { DSH_HOME: await mkdtemp(join(tmpdir(), 'mt-')) } }), null);
  __resetMediaTools();
});

test('ytdlpPrefix：新版 yt-dlp 用 Qiao 的 node 解析 YouTube，老版本不加参数', () => {
  assert.deepEqual(ytdlpPrefix('2026.10.26', '/q/node'), ['--js-runtimes', 'node:/q/node']);
  assert.deepEqual(ytdlpPrefix('2025.11.12', '/q/node'), ['--js-runtimes', 'node:/q/node']);
  assert.deepEqual(ytdlpPrefix('2025.10.22', '/q/node'), []);
  assert.deepEqual(ytdlpPrefix('', '/q/node'), []);
});

test('ensureYtdlp：下载完试跑失败就不装上，报出原因', async () => {
  __resetMediaTools();
  const home = await mkdtemp(join(tmpdir(), 'mt-home-'));
  const srv = await serve(release(YTDLP_TAG, { [ytdlpAsset()]: 'broken' }, { VERSION: '2026.10.26\n' }));
  try {
    const env = { DSH_HOME: home, QIAO_RUNTIME_BASE_URL: srv.base };
    const slow = async () => { throw new Error('yt-dlp timed out after 120s'); };
    await assert.rejects(() => ensureYtdlp({ env, run: slow }), /timed out after 120s/);
    const dest = join(home, 'qiao-video', 'bin', exe('yt-dlp'));
    assert.ok(!existsSync(dest), '跑不起来的不能装上');
    assert.ok(!existsSync(`${dest}.new`), '也不留临时文件');
  } finally {
    await srv.close();
    __resetMediaTools();
  }
});

test('discoverYtdlp：Qiao 下载的那份跑不起来时报它的原因，不再说"没装 yt-dlp"', async () => {
  useYtdlpPath('/q/bin/yt-dlp');
  try {
    await assert.rejects(
      () => discoverYtdlp({ env: {}, run: async () => ({ stdout: '', stderr: 'line1\n[PYI-1234:ERROR] Failed to extract', code: 255 }) }),
      (error) => {
        assert.equal(error.code, 'YTDLP_BROKEN');
        assert.match(error.message, /Qiao 下载的 yt-dlp 运行失败/);
        assert.match(error.message, /退出码 255.*Failed to extract/);
        assert.doesNotMatch(error.message, /dev build/);
        return true;
      },
    );
    const ok = await discoverYtdlp({ env: {}, run: okRun });
    assert.equal(ok.bin, '/q/bin/yt-dlp');
    assert.deepEqual(ok.prefix.slice(0, 1), ['--js-runtimes']);
  } finally {
    useYtdlpPath(null);
  }
});

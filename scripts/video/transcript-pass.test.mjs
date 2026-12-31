/**
 * transcript-pass.test.mjs — 「这一段的字从哪来」。
 *
 * 改写自 dsh-video-storyboard 的同名测试（Apache-2.0）：上游测的是 HTTP 转写和给陪看用的
 * prefetchTranscript，Qiao 版只有本地 SenseVoice（经 `localAsr` 传进来），这里用假的 localAsr。
 * 每一条都对应一种"看起来跑通了、其实给错了"的情形：
 *
 *   · 没有声音 / 没有本地识别 → 老实说不行（no-audio / no-asr），不要假装"没人说话"；
 *   · 内嵌字幕优先于 ASR，有字幕就不去转写；
 *   · 模型还在下载 → asr-preparing，画面照常；识别出错 → asr-failed 并带原因；
 *   · 缓存已覆盖窗口 → 不再调转写。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { resolveTranscript } from '../../internal/app/plugins/dsh-qiao-video/src/transcript-pass.js';
import { DEFAULT_FFMPEG, probeVideo } from '../../internal/app/plugins/dsh-qiao-video/src/probe.js';
import { AsrPreparingError } from '../../internal/app/plugins/dsh-qiao-video/src/sensevoice/engine.js';

const run = promisify(execFile);
let hasFfmpeg = false;
try { await run(DEFAULT_FFMPEG, ['-version']); hasFfmpeg = true; } catch { /* 无 ffmpeg 就跳过 */ }

// 隔离本机配置和缓存
process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'tp-home-'));

async function makeMedia(dir, { audio = true } = {}) {
  const out = join(dir, audio ? 'with-audio.mp4' : 'silent.mp4');
  const args = ['-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=10:d=12'];
  if (audio) args.push('-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', '-c:a', 'aac');
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', out);
  await run(DEFAULT_FFMPEG, args);
  return out;
}

/** 带音轨 + 内嵌 mov_text 字幕的本地片：用来验证"内嵌字幕优先于 ASR" */
async function makeMediaWithSubtitles(dir) {
  const srt = join(dir, 'embedded.srt');
  const out = join(dir, 'with-subtitles.mp4');
  await writeFile(srt, [
    '1', '00:00:00,000 --> 00:00:02,500', '内嵌第一句', '',
    '2', '00:00:02,500 --> 00:00:05,500', '内嵌第二句', '',
  ].join('\n'));
  await run(DEFAULT_FFMPEG, [
    '-hide_banner', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=10:d=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-i', srt,
    '-map', '0:v', '-map', '1:a', '-map', '2:s',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-c:s', 'mov_text', out,
  ]);
  return out;
}

/** 假的本地转写：记录调用次数 */
function fakeAsr(impl) {
  const calls = [];
  return {
    available: true,
    id: 'fake:sensevoice',
    calls,
    async transcribe(o) {
      calls.push(o);
      return impl(o);
    },
  };
}

async function pass(input, localAsr, extra = {}) {
  const info = await probeVideo(input);
  return resolveTranscript({
    input, info, winStart: 0, winDur: info.duration, ffmpegPath: DEFAULT_FFMPEG, localAsr, ...extra,
  });
}

test('没有音轨：no-audio，不调转写', { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tp-'));
  const asr = fakeAsr(() => { throw new Error('不该被调用'); });
  const r = await pass(await makeMedia(dir, { audio: false }), asr);
  assert.equal(r.transcriptInfo.source, 'no-audio');
  assert.equal(asr.calls.length, 0);
});

test('没有本地识别：no-asr，并带上原因（不是"没人说话"）', { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tp-'));
  const r = await pass(await makeMedia(dir), { available: false, reason: '运行时里没有 sherpa-onnx' });
  assert.equal(r.transcriptInfo.source, 'no-asr');
  assert.match(r.transcriptInfo.reason, /sherpa-onnx/);
});

test('内嵌字幕优先：有字幕轨就不去转写', { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tp-'));
  const asr = fakeAsr(() => { throw new Error('不该被调用'); });
  const r = await pass(await makeMediaWithSubtitles(dir), asr);
  assert.equal(r.transcriptInfo.source, 'subtitle');
  assert.deepEqual(r.transcriptInfo.segments.map((s) => s.text), ['内嵌第一句', '内嵌第二句']);
  assert.equal(asr.calls.length, 0);
});

test('本地转写：句子和声音标签都带出来，窗口参数传对', { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tp-'));
  const asr = fakeAsr(({ start }) => ({
    segments: [{ from: start + 1, to: start + 3, text: '第一句[开心]' }],
    model: 'fake', language: 'auto', empty: false,
    tags: { seconds: 2, languages: { zh: 2 }, emotions: { 开心: 2 }, events: {} },
  }));
  const r = await pass(await makeMedia(dir), asr, { cache: false });
  assert.equal(r.transcriptInfo.source, 'asr');
  assert.equal(r.transcriptInfo.segments[0].text, '第一句[开心]');
  assert.deepEqual(r.transcriptInfo.tags.emotions, { 开心: 2 });
  assert.equal(asr.calls.length, 1);
  assert.equal(asr.calls[0].start, 0);
  assert.ok(asr.calls[0].end > 11);
});

test('缓存已覆盖窗口：第二次不再调转写', { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tp-'));
  const input = await makeMedia(dir);
  const asr = fakeAsr(() => ({
    segments: [{ from: 1, to: 3, text: '缓存里的一句' }], model: 'fake', language: 'auto', empty: false,
  }));
  const first = await pass(input, asr);
  assert.equal(first.transcriptInfo.source, 'asr');
  const second = await pass(input, asr);
  assert.equal(second.transcriptInfo.segments[0].text, '缓存里的一句');
  assert.equal(asr.calls.length, 1, '同一窗口第二次应命中缓存');
});

test('模型还在下载：asr-preparing，带上进度说明', { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tp-'));
  const asr = fakeAsr(() => {
    throw new AsrPreparingError('语音识别模型正在下载（10/239 MB）', { done: 10, total: 239 });
  });
  const r = await pass(await makeMedia(dir), asr, { cache: false });
  assert.equal(r.transcriptInfo.source, 'asr-preparing');
  assert.match(r.transcriptInfo.message, /正在下载/);
});

test('识别出错：asr-failed，失败要带原因，不能静默返回空句子', { skip: !hasFfmpeg }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tp-'));
  const asr = fakeAsr(() => { throw new Error('语音识别进程退出了（SIGKILL）'); });
  const r = await pass(await makeMedia(dir), asr, { cache: false });
  assert.equal(r.transcriptInfo.source, 'asr-failed');
  assert.match(r.transcriptInfo.error, /SIGKILL/);
  assert.match(r.transcriptInfo.error, /本地 SenseVoice/);
});

/**
 * progress.test.mjs — 进度卡的数据（src/progress.js）、yt-dlp 进度行（runProcess 的 onLine）、
 * 进度卡认标题（client.js 的 titleOf）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readProgress, startProgress, __resetProgress } from '../../internal/app/plugins/dsh-qiao-video/src/progress.js';
import { runProcess } from '../../internal/app/plugins/dsh-qiao-video/src/ytdlp.js';

const PLUGIN = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'internal', 'app', 'plugins', 'dsh-qiao-video');

test('链接：下载 0–40、找切点 40–70、取帧 70–97，单调不倒退', () => {
  __resetProgress();
  const p = startProgress('c1', { link: true });
  p.stage('download', 0.5);
  assert.equal(readProgress('c1').percent, 20);
  p.stage('download', 0.3); // DASH 第二个文件从 0 开始：不倒退
  assert.equal(readProgress('c1').percent, 20);
  p.stage('scan', 0.5);
  assert.equal(readProgress('c1').percent, 55);
  p.stage('frames', 1);
  assert.equal(readProgress('c1').percent, 97);
  p.finish();
  assert.deepEqual(readProgress('c1'), { kind: 'done', title: null, percent: 100 });
});

test('本地文件没有下载段；准备组件先显示，开始干活后换成"正在看视频"并从 0 算', () => {
  __resetProgress();
  const p = startProgress('c2');
  p.prepare(0.5);
  assert.deepEqual(readProgress('c2'), { kind: 'prepare', title: null, percent: 50 });
  p.title('发布会.mp4');
  p.stage('scan', 0.5);
  assert.deepEqual(readProgress('c2'), { kind: 'watch', title: '发布会.mp4', percent: 28 });
});

test('没有 callId（测试、老宿主）：什么都不记，也不报错', () => {
  __resetProgress();
  const p = startProgress(undefined);
  p.prepare(1); p.title('x'); p.stage('scan', 1); p.finish(); p.fail();
  assert.equal(readProgress(undefined), null);
});

test('runProcess onLine：进度行交给回调、不进 stdout，其余行照常', async () => {
  const lines = [];
  const script = "process.stdout.write('[info] start\\nqvprog  12.5%\\nqvprog 100.0%\\n'); process.stdout.write('done');";
  const r = await runProcess({ bin: process.execPath, prefix: ['-e', script] }, [], {
    onLine: (line) => { if (line.startsWith('qvprog')) { lines.push(line.trim()); return true; } return false; },
  });
  assert.deepEqual(lines, ['qvprog  12.5%', 'qvprog 100.0%']);
  assert.equal(r.stdout, '[info] start\ndone');
});

test('client.js titleOf：链接用 video 行的标题，本地文件用文件名', () => {
  let exported = null;
  globalThis.window = { __ModuleLoader__: { load: ({ factory }) => { exported = factory(() => ({})); } } };
  try {
    new Function(readFileSync(join(PLUGIN, 'client.js'), 'utf8'))();
  } finally {
    delete globalThis.window;
  }
  const { titleOf } = exported;
  assert.equal(titleOf('<storyboard path="/x/y.mp4" duration="1">\nvideo: "让 AI 做视频" · by 鱼皮 (site metadata; …)'), '让 AI 做视频');
  assert.equal(titleOf('<storyboard path="/Users/me/Downloads/发布会 录屏.mov" duration="3">'), '发布会 录屏.mov');
  assert.equal(titleOf('<storyboard-plan path="C:\\\\v\\\\a.mp4" duration="3" />'), 'a.mp4');
  assert.equal(titleOf('nothing'), '');
});

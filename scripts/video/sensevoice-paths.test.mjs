// SenseVoice 模型放哪（dsh-qiao-video src/sensevoice/paths.js 的 modelFiles）：缺省和 dsh 语音输入共用
// <DSH_HOME>/speech-to-text/sensevoice/models；云电脑镜像预置在固定目录，宿主经 QIAO_SENSEVOICE_MODELS 给出。
//   node --test scripts/video/sensevoice-paths.test.mjs
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { MODELS_ENV, modelFiles } from '../../internal/app/plugins/dsh-qiao-video/src/sensevoice/paths.js';

const assets = {
  models: { int8: { name: 'model.int8.onnx', bytes: 1, sha256: 'a' } },
  tokens: { name: 'tokens.txt', bytes: 1, sha256: 'b' },
  vad: { name: 'silero_vad.onnx', bytes: 1, sha256: 'c' },
};

test('缺省在 DSH_HOME 下，和 dsh 语音输入同一个位置', () => {
  const root = join('/d', 'speech-to-text', 'sensevoice', 'models');
  assert.deepEqual(modelFiles(assets, { DSH_HOME: '/d' }).map((file) => file.path), [
    join(root, 'sensevoice-onnx', 'model.int8.onnx'),
    join(root, 'sensevoice-onnx', 'tokens.txt'),
    join(root, 'silero', 'silero_vad.onnx'),
  ]);
});

test('设了 QIAO_SENSEVOICE_MODELS 就用它（同样的布局）；空的不算', () => {
  assert.equal(MODELS_ENV, 'QIAO_SENSEVOICE_MODELS');
  assert.deepEqual(modelFiles(assets, { DSH_HOME: '/d', QIAO_SENSEVOICE_MODELS: '/opt/sensevoice' }).map((file) => [file.kind, file.dir, file.path]), [
    ['model', '/opt/sensevoice/sensevoice-onnx', '/opt/sensevoice/sensevoice-onnx/model.int8.onnx'],
    ['tokens', '/opt/sensevoice/sensevoice-onnx', '/opt/sensevoice/sensevoice-onnx/tokens.txt'],
    ['vad', '/opt/sensevoice/silero', '/opt/sensevoice/silero/silero_vad.onnx'],
  ]);
  assert.equal(modelFiles(assets, { DSH_HOME: '/d', QIAO_SENSEVOICE_MODELS: ' ' })[0].dir, join('/d', 'speech-to-text', 'sensevoice', 'models', 'sensevoice-onnx'));
});

test('下载源：最先连得上的排前面；都连不上时按原来的顺序', async () => {
  const { orderOrigins } = await import('../../internal/app/plugins/dsh-qiao-video/src/sensevoice/models.js');
  const origins = ['https://a.example', 'https://b.example'];
  const hang = (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const fetchImpl = (url, { signal }) => (url.startsWith('https://b.example/m/x') ? Promise.resolve(new Response(null)) : hang(signal));
  assert.deepEqual(await orderOrigins('https://a.example/m/x', origins, { fetchImpl }), ['https://b.example', 'https://a.example']);
  assert.deepEqual(await orderOrigins('https://a.example/m/x', origins, { fetchImpl: async () => { throw new Error('offline'); } }), origins);
});

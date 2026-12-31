/**
 * sensevoice/paths.js — 找到 dsh 运行时里的 sherpa-onnx 和 SenseVoice 模型位置。
 *
 * Qiao 的 dsh 运行时依赖 `@deepseek-ai/dsh-experimental-voice-input-bundle`（dsh 的语音输入），
 * 它带 `dsh-experimental-speech-to-text-sensevoice`，后者依赖 `sherpa-onnx-node`。所以原生库
 * 本来就在运行时里，这里只负责找到它们：
 *
 *   QIAO_DSH_PACKAGE（运行时的 @deepseek-ai/dsh/package.json，Qiao 启动 dsh 时给出）
 *     → @deepseek-ai/dsh-experimental-speech-to-text-sensevoice/package.json
 *       → sherpa-onnx-node（入口）和 runtime/assets.json（模型的固定版本、大小、sha256）
 *
 * 模型文件和 dsh 语音输入共用同一个目录（`<DSH_HOME>/speech-to-text/sensevoice/models`，
 * 布局照 sensevoice 包 `lib/index.js` 的 `modelRoot`），谁先下载，另一边就直接用。
 *
 * 本插件用绝对路径加载，裸包名解析不到 dsh 的依赖，所以一律从 QIAO_DSH_PACKAGE 出发用 createRequire。
 */

import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const SENSEVOICE_PKG = '@deepseek-ai/dsh-experimental-speech-to-text-sensevoice/package.json';

/** dsh 的数据目录：Qiao 启动 dsh 时设 DSH_HOME；没有就是 ~/.dsh（和 dsh 自己的默认一致）。 */
export function dshHome(env = process.env) {
  return env.DSH_HOME && env.DSH_HOME.trim() !== '' ? env.DSH_HOME : join(homedir(), '.dsh');
}

/**
 * 运行时的 @deepseek-ai/dsh/package.json。优先 QIAO_DSH_PACKAGE；Qiao 只在给 bsk 设环境时顺带设它，
 * 开发版可能没有，就从 dsh 进程的入口（`<runtime>/node_modules/@deepseek-ai/dsh/lib/bin.js`）往上找。
 */
export function dshPackagePath(env = process.env, argv = process.argv) {
  if (env.QIAO_DSH_PACKAGE && existsSync(env.QIAO_DSH_PACKAGE)) return env.QIAO_DSH_PACKAGE;
  const entry = argv?.[1];
  if (typeof entry !== 'string' || entry === '') return null;
  let dir = dirname(entry);
  for (let i = 0; i < 6; i += 1) {
    const pkg = join(dir, 'package.json');
    try {
      if (JSON.parse(readFileSync(pkg, 'utf8')).name === '@deepseek-ai/dsh') return pkg;
    } catch { /* 往上一层 */ }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/**
 * 找运行时里的 sherpa-onnx-node 和模型清单。找不到返回 `{ ok:false, reason }`，绝不抛。
 *
 * @param {object} [env]
 * @returns {{ok:true, sherpaEntry:string, assets:object, assetsPath:string}
 *   | {ok:false, reason:string}}
 */
export function locateRuntime(env = process.env, argv = process.argv) {
  const dshPackage = dshPackagePath(env, argv);
  if (!dshPackage) {
    return { ok: false, reason: '找不到 dsh 运行时（不在 Qiao 里运行，或运行时不完整）' };
  }
  let sensevoicePkg;
  try {
    sensevoicePkg = createRequire(dshPackage).resolve(SENSEVOICE_PKG);
  } catch {
    return { ok: false, reason: '这个版本的 dsh 运行时没有 SenseVoice 语音识别包' };
  }
  let sherpaEntry;
  try {
    sherpaEntry = createRequire(sensevoicePkg).resolve('sherpa-onnx-node');
  } catch {
    return { ok: false, reason: 'dsh 运行时里找不到 sherpa-onnx-node' };
  }
  const assetsPath = join(dirname(sensevoicePkg), 'runtime', 'assets.json');
  let assets;
  try {
    assets = JSON.parse(readFileSync(assetsPath, 'utf8'));
  } catch {
    return { ok: false, reason: `读不了模型清单 ${assetsPath}` };
  }
  if (!assets?.models?.int8 || !assets?.tokens || !assets?.vad) {
    return { ok: false, reason: '模型清单格式不认识（dsh 运行时可能升级过）' };
  }
  return { ok: true, sherpaEntry, assets, assetsPath };
}

/** 预置模型目录的环境变量：云电脑镜像把模型烤在固定位置（scripts/cloud-host/Dockerfile），宿主 host.mjs 设它。 */
export const MODELS_ENV = 'QIAO_SENSEVOICE_MODELS';

/**
 * 模型文件放哪（和 dsh 语音输入同一个位置）。设了 QIAO_SENSEVOICE_MODELS 就用它（布局一样：
 * `sensevoice-onnx/`、`silero/`），云电脑每次唤醒都是新沙箱，不用每次重下 239MB、也不进存档。
 *
 * @param {object} assets  runtime/assets.json
 * @param {object} [env]
 */
export function modelFiles(assets, env = process.env) {
  const preset = String(env[MODELS_ENV] ?? '').trim();
  const root = preset !== '' ? preset : join(dshHome(env), 'speech-to-text', 'sensevoice', 'models');
  const modelDir = join(root, 'sensevoice-onnx');
  const vadDir = join(root, 'silero');
  return [
    { kind: 'model', dir: modelDir, path: join(modelDir, assets.models.int8.name), asset: assets.models.int8 },
    { kind: 'tokens', dir: modelDir, path: join(modelDir, assets.tokens.name), asset: assets.tokens },
    { kind: 'vad', dir: vadDir, path: join(vadDir, assets.vad.name), asset: assets.vad },
  ];
}

/**
 * sensevoice/engine.js — 本地语音转写：管一个 SenseVoice 子进程（worker.mjs），对外给 pipeline 一个
 * 和上游 `hostAsr` 同形的转写函数。
 *
 *   const asr = localAsr();            // 运行时没有 sherpa-onnx 时返回 { available:false, reason }
 *   await asr.transcribe({ input, ffmpegPath, start, end, signal, words })
 *     → { segments:[{from,to,text}], model, language, empty, tags, timed? }
 *   words: true 时多一个 timed = [{from,to,text,chars:[[字,起点秒],…]}]（没过滤标签的原始段；剪辑工作台的字幕用）。
 *
 * - 模型没下载：第一次调用时在后台开始下载（约 240MB），这一次直接抛 `AsrPreparingError`，
 *   pipeline 把它记成"语音识别模型正在准备"，画面照常出；下载完之后的调用就有台词。
 * - 子进程串行识别；空闲 5 分钟退出，释放模型内存（模型文件留在磁盘上）。
 * - 取消：杀掉子进程（sherpa 的 decode 是同步的，没有别的办法停），下次调用重新拉起。
 */

import { fork } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';

import { locateRuntime, modelFiles } from './paths.js';
import { ensureModels, modelStatus } from './models.js';
import { summarizeTags, toSegments } from './tags.js';

export const LOCAL_ASR_ID = 'local:sensevoice-int8';
const WORKER = fileURLToPath(new URL('./worker.mjs', import.meta.url));
const IDLE_MS = 5 * 60 * 1000;
const LOAD_TIMEOUT_MS = 120_000;

export class AsrPreparingError extends Error {
  constructor(message, progress) {
    super(message);
    this.name = 'AsrPreparingError';
    this.progress = progress;
  }
}

/** 下载状态（整个进程共用一份：模型只有一套） */
const download = { running: null, done: 0, total: 0, error: null };

function startDownload(assets, total) {
  if (download.running) return download.running;
  download.done = 0;
  download.total = total;
  download.error = null;
  const finished = new Map();
  download.running = ensureModels(assets, {
    onProgress: ({ kind, done }) => {
      finished.set(kind, done);
      download.done = [...finished.values()].reduce((a, b) => a + b, 0);
    },
  }).catch((error) => {
    download.error = String(error?.message ?? error);
  }).finally(() => {
    download.running = null;
  });
  return download.running;
}

const mb = (bytes) => Math.round(bytes / 1024 / 1024);

/**
 * @param {{env?:object, threads?:number}} [o]
 */
export function createLocalAsr({ env = process.env, threads } = {}) {
  const runtime = locateRuntime(env);
  if (!runtime.ok) {
    return { available: false, reason: runtime.reason, id: LOCAL_ASR_ID };
  }
  const nThreads = threads ?? Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
  let child = null;
  let ready = null;
  let idleTimer = null;
  let nextId = 1;
  const waiting = new Map();

  const stop = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    if (child) {
      child.removeAllListeners();
      child.kill('SIGKILL');
    }
    child = null;
    ready = null;
    for (const { reject } of waiting.values()) reject(new Error('语音识别进程已停止'));
    waiting.clear();
  };

  const touch = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { if (waiting.size === 0) stop(); }, IDLE_MS);
    idleTimer.unref?.();
  };

  const start = () => {
    if (ready) return ready;
    const files = Object.fromEntries(modelFiles(runtime.assets, env).map((f) => [f.kind, f.path]));
    ready = new Promise((resolve, reject) => {
      const proc = fork(WORKER, [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], serialization: 'json' });
      child = proc;
      let stderr = '';
      proc.stderr?.on('data', (d) => { if (stderr.length < 4000) stderr += d.toString(); });
      const timer = setTimeout(() => {
        reject(new Error('语音识别模型加载超时'));
        stop();
      }, LOAD_TIMEOUT_MS);
      proc.on('message', (msg) => {
        if (msg?.type === 'ready') {
          clearTimeout(timer);
          resolve();
        } else if (msg?.type === 'error') {
          clearTimeout(timer);
          reject(new Error(`语音识别模型加载失败：${msg.message}`));
          stop();
        } else if (msg?.type === 'result' || msg?.type === 'failed') {
          const w = waiting.get(msg.id);
          if (!w) return;
          waiting.delete(msg.id);
          if (msg.type === 'result') w.resolve(msg);
          else w.reject(new Error(msg.message));
          touch();
        }
      });
      proc.on('exit', (code, signal) => {
        clearTimeout(timer);
        if (child !== proc) return;
        const why = `语音识别进程退出了（${signal ?? code}）${stderr ? `：${stderr.trim().slice(-300)}` : ''}`;
        reject(new Error(why));
        child = null;
        ready = null;
        for (const { reject: r } of waiting.values()) r(new Error(why));
        waiting.clear();
      });
      proc.send({
        type: 'init', sherpaEntry: runtime.sherpaEntry,
        model: files.model, tokens: files.tokens, vad: files.vad, threads: nThreads,
      });
    });
    ready.catch(() => {});
    return ready;
  };

  /**
   * 模型在不在；不在就在后台开始下载并抛 AsrPreparingError。
   */
  async function ensureReady() {
    const status = await modelStatus(runtime.assets, env);
    if (status.ready) return;
    if (download.error && !download.running) {
      const error = download.error;
      download.error = null;
      throw new Error(`语音识别模型下载失败：${error}（下次调用会重试）`);
    }
    startDownload(runtime.assets, status.missingBytes);
    const total = download.total || status.missingBytes;
    throw new AsrPreparingError(
      `语音识别模型正在下载（${mb(download.done)}/${mb(total)} MB，只需下载一次），这次先没有台词，下载完再调用就有`,
      { done: download.done, total },
    );
  }

  async function transcribe({
    input, ffmpegPath, start: from = 0, end, language = 'auto', signal, words = false,
  } = {}) {
    if (!(end > from)) throw new RangeError('end must be greater than start');
    await ensureReady();
    await start();
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    const id = nextId;
    nextId += 1;
    const result = await new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      const onAbort = () => {
        waiting.delete(id);
        reject(signal.reason ?? new Error('aborted'));
        stop();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.send({ type: 'transcribe', id, input, ffmpegPath, start: from, end, language, words: words === true });
    }).finally(() => touch());
    const segments = toSegments(result.segments);
    return {
      segments,
      model: LOCAL_ASR_ID,
      language,
      empty: segments.length === 0,
      tags: summarizeTags(result.segments),
      audioSeconds: result.audioSeconds,
      inferenceSeconds: result.inferenceSeconds,
      ...(words === true ? { timed: result.segments.filter((s) => Array.isArray(s.chars)).map(({ from: f, to, text, lang, chars }) => ({ from: f, to, text, lang, chars })) } : {}),
    };
  }

  return {
    available: true,
    id: LOCAL_ASR_ID,
    transcribe,
    /** 状态行用：模型齐不齐、在不在下载 */
    async status() {
      const s = await modelStatus(runtime.assets, env);
      return {
        modelReady: s.ready,
        downloading: Boolean(download.running),
        done: download.done,
        total: download.total || s.missingBytes,
        lastError: download.error,
      };
    },
    dispose: stop,
  };
}

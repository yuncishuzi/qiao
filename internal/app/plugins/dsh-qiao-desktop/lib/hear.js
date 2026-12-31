/**
 * hear.js — 快捷输入的语音识别：管一个本地 SenseVoice 子进程（hear-worker.mjs），一段录音换一句话。
 *
 * sherpa-onnx 和模型都不另带：sherpa 在 dsh 运行时里（dsh 语音输入的依赖），模型和 dsh 语音输入、dsh-qiao-video
 * 共用 `<DSH_HOME>/speech-to-text/sensevoice/models`，找路径、查模型、下载都用 dsh-qiao-video 的那几个函数，
 * 谁先下好另外两边就直接用。
 *
 *   const hearing = createHearing();
 *   const { text } = await hearing.hear(wavBase64);   // 模型没下好：后台开始下，这次抛 HearPreparing（带进度）
 *
 * 子进程空闲 5 分钟退出（模型约 240 MB 内存）；第一次识别要加载模型，一两秒。
 *
 * 社区版默认下（localModelsOn，QIAO_LOCAL_ASR=0 不下）；用户在设置里开了实时语音时先用流式识别（lib/realtime.js），连不上再用这里。
 * 不下时模型已经在的（以前下好的、别处下好的）照用；没有就抛 HearOff（安静地不能用，调用的地方不提示），usable() 先问一声。
 */

import { fork } from "node:child_process";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";

import { locateRuntime, modelFiles } from "../../dsh-qiao-video/src/sensevoice/paths.js";
import { ensureModels, modelStatus } from "../../dsh-qiao-video/src/sensevoice/models.js";

const WORKER = fileURLToPath(new URL("./hear-worker.mjs", import.meta.url));
const LOAD_TIMEOUT_MS = 60_000;
const HEAR_TIMEOUT_MS = 60_000;

/** 本机识别模型下不下：社区版没有自己的语音服务，第一次说话时就下（QIAO_LOCAL_ASR=0 不下）。 */
export function localModelsOn(env = process.env) {
  return String(env.QIAO_LOCAL_ASR ?? "").trim() !== "0";
}

/** 本机没有识别模型、也不下：这一路不能用（调用的地方安静地换别的路、或者不出声地放弃）。 */
export class HearOff extends Error {
  constructor(message = "本机没有语音识别模型") {
    super(message);
    this.name = "HearOff";
  }
}

/** 模型还在下载（或刚开始下）：这一句先听不了。message 是给用户看的一句话。 */
export class HearPreparing extends Error {
  constructor(message, progress) {
    super(message);
    this.name = "HearPreparing";
    this.progress = progress;
  }
}

const mb = (bytes) => Math.max(0, Math.round(bytes / 1024 / 1024));

/**
 * @param {object} [o]
 * @param {Function} [o.forkImpl] 换成假的 fork 做测试
 */
export function createHearing({
  env = process.env, idleMs = 5 * 60_000, forkImpl = fork, locate = locateRuntime, status = modelStatus, ensure = ensureModels,
  threads = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2))), download: downloadOn = localModelsOn(env),
} = {}) {
  // 下载状态整个进程一份：热更新重新加载本插件时，旧实例还在下的那份接着用，不再开一份（同一个进程的临时文件名一样，会互相覆盖）
  const download = (globalThis.__qiaoHearDownload ??= { running: null, done: 0, total: 0, error: null });
  let child = null;
  let ready = null;
  let idle = null;
  let nextId = 1;
  const waiting = new Map();
  // 模型下好了告诉谁（quick.js：叫起输入框说一声）。下载状态整个进程一份，下完叫最近一个实例的（热更新以后是新的那个）。
  let readyFn = null;

  const stop = () => {
    if (idle) clearTimeout(idle);
    idle = null;
    if (child) {
      child.removeAllListeners();
      child.kill("SIGKILL");
    }
    child = null;
    ready = null;
    for (const { reject } of waiting.values()) reject(new Error("语音识别停了"));
    waiting.clear();
  };

  const touch = () => {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => { if (waiting.size === 0) stop(); }, idleMs);
    idle.unref?.();
  };

  const start = (runtime) => {
    if (ready) return ready;
    const files = Object.fromEntries(modelFiles(runtime.assets, env).map((file) => [file.kind, file.path]));
    ready = new Promise((resolve, reject) => {
      const proc = forkImpl(WORKER, [], { stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "json" });
      child = proc;
      let stderr = "";
      proc.stderr?.on("data", (chunk) => { if (stderr.length < 4000) stderr += String(chunk); });
      const timer = setTimeout(() => { reject(new Error("语音识别模型加载超时")); stop(); }, LOAD_TIMEOUT_MS);
      proc.on("message", (msg) => {
        if (msg?.type === "ready") {
          clearTimeout(timer);
          resolve();
        } else if (msg?.type === "error") {
          clearTimeout(timer);
          reject(new Error(`语音识别模型加载失败：${msg.message}`));
          stop();
        } else if (msg?.type === "heard" || msg?.type === "failed") {
          const wait = waiting.get(msg.id);
          if (!wait) return;
          waiting.delete(msg.id);
          if (msg.type === "heard") wait.resolve({ text: String(msg.text ?? "").trim(), seconds: msg.seconds, inferenceSeconds: msg.inferenceSeconds });
          else wait.reject(new Error(String(msg.message ?? "识别失败")));
          touch();
        }
      });
      proc.on("exit", (code, signal) => {
        clearTimeout(timer);
        if (child !== proc) return;
        const why = new Error(`语音识别进程退出了（${signal ?? code}）${stderr ? `：${stderr.trim().slice(-300)}` : ""}`);
        reject(why);
        child = null;
        ready = null;
        for (const { reject: fail } of waiting.values()) fail(why);
        waiting.clear();
      });
      proc.send({ type: "init", sherpaEntry: runtime.sherpaEntry, model: files.model, tokens: files.tokens, threads });
    });
    ready.catch(() => {});
    return ready;
  };

  /** 模型齐不齐；不齐就在后台开始下（只下一份），这次抛 HearPreparing。 */
  async function ensureReady(runtime) {
    const now = await status(runtime.assets, env);
    if (now.ready) return;
    if (!downloadOn) throw new HearOff();
    if (download.error && !download.running) {
      const error = download.error;
      download.error = null;
      throw new Error(`语音识别模型下载失败：${error}（再说一次会重试）`);
    }
    if (!download.running) {
      download.done = 0;
      download.total = now.missingBytes;
      const finished = new Map();
      download.running = ensure(runtime.assets, {
        env,
        onProgress: ({ kind, done }) => {
          finished.set(kind, done);
          download.done = [...finished.values()].reduce((a, b) => a + b, 0);
        },
      }).then(() => {
        try { download.onDone?.(); } catch { /* 说一声不影响识别 */ }
      }).catch((error) => {
        download.error = String(error?.message ?? error);
      }).finally(() => {
        download.running = null;
      });
    }
    download.onDone = () => readyFn?.();
    const total = download.total || now.missingBytes;
    throw new HearPreparing(`第一次用语音要先下载识别模型（${mb(download.done)}/${mb(total)} MB），下好了会告诉你；现在可以先打字`, { done: download.done, total });
  }

  async function hear(wav) {
    const runtime = locate(env);
    if (!runtime.ok) throw downloadOn ? new Error(`用不了本地语音识别：${runtime.reason}`) : new HearOff(`用不了本地语音识别：${runtime.reason}`);
    await ensureReady(runtime);
    await start(runtime);
    const id = nextId;
    nextId += 1;
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error("语音识别太久没回"));
        stop();
      }, HEAR_TIMEOUT_MS);
      waiting.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      try {
        child.send({ type: "hear", id, wav });
      } catch (error) {
        waiting.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    }).finally(() => touch());
  }

  /** 下载完成时叫 fn（只叫一次：之后模型就在了）。 */
  const onReady = (fn) => {
    readyFn = typeof fn === "function" ? fn : null;
    if (download.running) download.onDone = () => readyFn?.(); // 热更新时旧实例开的下载：下完叫这个
  };

  /** 这一路现在能不能用：运行时在，并且模型在或者会下。不抛错。 */
  async function usable() {
    try {
      const runtime = locate(env);
      if (!runtime.ok) return false;
      if (downloadOn) return true;
      return (await status(runtime.assets, env))?.ready === true;
    } catch {
      return false;
    }
  }

  return { hear, usable, onReady, dispose: () => { readyFn = null; stop(); } };
}

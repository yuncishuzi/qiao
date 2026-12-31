/**
 * sensevoice/worker.mjs — 跑在独立 Node 子进程里的 SenseVoice 识别（engine.js 用 fork 拉起）。
 *
 * 为什么单独一个进程：sherpa-onnx 的 decode 是同步的，几分钟的音频放在 dsh 主进程里跑会卡住整个 dsh。
 * dsh 自己的语音输入也是这么做的（托管子进程串行推理）；参数照它的默认（VAD 阈值 0.5、
 * 最短语音 0.25 秒、静音 0.5 秒、单段最长 30 秒、窗口 512）。
 *
 * 和 dsh 语音输入不同的地方：我们要**每一句的起止时间、语言、情绪、声音事件**（台词要挂到格子上），
 * 所以逐个 VAD 段识别、逐段回报，而不是拼成一整段文字。
 *
 * 协议（IPC 消息）：
 *   → { type:'init', sherpaEntry, model, tokens, vad, threads }
 *   ← { type:'ready' } | { type:'error', message }
 *   → { type:'transcribe', id, input, ffmpegPath, start, end, language, words? }
 *   ← { type:'result', id, segments:[{from,to,text,lang,emotion,event,chars?}], audioSeconds, inferenceSeconds }
 *   words：每段再带 chars = [[字, 起点秒], …]（sherpa 给的逐 token 时间，绝对时间）；剪辑工作台的字幕要逐字对齐。
 *   ← { type:'failed', id, message }
 * 取消由主进程直接杀掉本进程。
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';

const RATE = 16000;
const WINDOW = 512;
/** 冷启动时 VAD 报的起点偏晚，第一段往前补这么多（dsh 用的 vadOnsetPaddingSeconds 同义）。 */
const ONSET_PAD = Math.round(0.3 * RATE);
/** 只为第一段补头保留开头这么多采样，不把整段音频留在内存里。 */
const HEAD_KEEP = 30 * RATE;

let recognizer = null;
let detector = null;
let nativeConfig = null;

function send(message) {
  if (process.send) process.send(message);
}

function init(msg) {
  const sherpa = createRequire(msg.sherpaEntry)(msg.sherpaEntry);
  const threads = Math.max(1, Math.min(4, Number(msg.threads) || 2));
  nativeConfig = {
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: {
      senseVoice: { model: msg.model, language: 'auto', useInverseTextNormalization: 1 },
      tokens: msg.tokens,
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
  };
  recognizer = new sherpa.OfflineRecognizer(nativeConfig);
  detector = new sherpa.Vad({
    sileroVad: {
      model: msg.vad,
      threshold: 0.5,
      minSilenceDuration: 0.5,
      minSpeechDuration: 0.25,
      maxSpeechDuration: 30,
      windowSize: WINDOW,
    },
    sampleRate: RATE,
    numThreads: 1,
    provider: 'cpu',
    debug: 0,
  }, 30 + 0.5 + 1);
}

/** ffmpeg 把这一段音频解成 16k 单声道 s16le，边读边喂 VAD。 */
function transcribe(msg) {
  return new Promise((resolve, reject) => {
    const start = Math.max(0, Number(msg.start) || 0);
    const args = ['-hide_banner', '-v', 'error', '-nostdin'];
    if (start > 0) args.push('-ss', String(start));
    if (Number.isFinite(msg.end) && msg.end > start) args.push('-t', String(msg.end - start));
    args.push('-i', msg.input, '-vn', '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-');
    const ff = spawn(msg.ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });

    const language = typeof msg.language === 'string' && msg.language ? msg.language : 'auto';
    nativeConfig.modelConfig.senseVoice.language = language;
    recognizer.setConfig(nativeConfig);
    detector.reset();

    const started = performance.now();
    const segments = [];
    const head = new Float32Array(HEAD_KEEP);
    let total = 0;            // 已经喂进去的采样数
    let first = true;
    let carry = null;         // 上一块剩下的半个采样（字节数是奇数时）
    let pending = new Float32Array(0);
    let stderr = '';

    const drain = () => {
      while (!detector.isEmpty()) {
        const seg = detector.front(false);
        let speech = seg.samples;
        let from = seg.start;
        if (first) {
          first = false;
          const padFrom = Math.max(0, seg.start - ONSET_PAD);
          if (padFrom < seg.start && seg.start <= HEAD_KEEP) {
            const restored = new Float32Array(seg.start - padFrom + speech.length);
            restored.set(head.subarray(padFrom, seg.start));
            restored.set(speech, seg.start - padFrom);
            speech = restored;
            from = padFrom;
          }
        }
        const stream = recognizer.createStream();
        stream.acceptWaveform({ sampleRate: RATE, samples: speech });
        recognizer.decode(stream);
        const r = recognizer.getResult(stream);
        const segFrom = start + from / RATE;
        const chars = msg.words === true && Array.isArray(r.tokens) && Array.isArray(r.timestamps) && r.tokens.length === r.timestamps.length
          ? r.tokens.map((token, i) => [String(token), +(segFrom + Number(r.timestamps[i])).toFixed(3)])
          : undefined;
        segments.push({
          ...(chars ? { chars } : {}),
          from: +segFrom.toFixed(3),
          to: +(start + (seg.start + seg.samples.length) / RATE).toFixed(3),
          text: String(r.text ?? '').trim(),
          lang: r.lang ?? '',
          emotion: r.emotion ?? '',
          event: r.event ?? '',
        });
        detector.pop();
      }
    };

    const feed = (samples) => {
      if (total < HEAD_KEEP) head.set(samples.subarray(0, HEAD_KEEP - total), total);
      // VAD 要整窗喂：攒够 512 个再送
      let buf = samples;
      if (pending.length > 0) {
        buf = new Float32Array(pending.length + samples.length);
        buf.set(pending);
        buf.set(samples, pending.length);
      }
      let offset = 0;
      for (; offset + WINDOW <= buf.length; offset += WINDOW) {
        detector.acceptWaveform(buf.subarray(offset, offset + WINDOW));
        drain();
      }
      pending = buf.slice(offset);
      total += samples.length;
    };

    ff.stdout.on('data', (chunk) => {
      let bytes = chunk;
      if (carry) {
        bytes = Buffer.concat([carry, chunk]);
        carry = null;
      }
      if (bytes.length % 2 === 1) {
        carry = bytes.subarray(bytes.length - 1);
        bytes = bytes.subarray(0, bytes.length - 1);
      }
      const n = bytes.length / 2;
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i += 1) samples[i] = bytes.readInt16LE(i * 2) / 32768;
      try {
        feed(samples);
      } catch (error) {
        ff.kill('SIGKILL');
        reject(error);
      }
    });
    ff.stderr.on('data', (d) => { if (stderr.length < 2000) stderr += d.toString(); });
    ff.on('error', reject);
    ff.on('close', (code) => {
      if (code !== 0 && total === 0) {
        reject(new Error(`ffmpeg 解不出音频（退出码 ${code}）：${stderr.trim().slice(0, 300)}`));
        return;
      }
      try {
        if (pending.length > 0) {
          const last = new Float32Array(WINDOW);
          last.set(pending);
          detector.acceptWaveform(last);
        }
        detector.flush();
        drain();
      } catch (error) {
        reject(error);
        return;
      }
      resolve({
        segments,
        audioSeconds: +(total / RATE).toFixed(2),
        inferenceSeconds: +((performance.now() - started) / 1000).toFixed(2),
      });
    });
  });
}

let chain = Promise.resolve();

process.on('message', (msg) => {
  if (msg?.type === 'init') {
    try {
      init(msg);
      send({ type: 'ready' });
    } catch (error) {
      send({ type: 'error', message: String(error?.message ?? error) });
    }
    return;
  }
  if (msg?.type === 'transcribe') {
    // 串行：sherpa 的识别器不是可重入的
    chain = chain.then(async () => {
      try {
        const result = await transcribe(msg);
        send({ type: 'result', id: msg.id, ...result });
      } catch (error) {
        send({ type: 'failed', id: msg.id, message: String(error?.message ?? error) });
      }
    });
  }
});

process.on('disconnect', () => process.exit(0));

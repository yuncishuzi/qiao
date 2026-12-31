/**
 * hear-worker.mjs — 快捷输入的语音识别子进程（hear.js 用 fork 拉起）：本地 SenseVoice，一段按住说话的录音转成一句话。
 *
 * 单独一个进程：sherpa-onnx 的 decode 是同步的，放在 dsh 主进程里会卡住整个 dsh（dsh 语音输入、dsh-qiao-video 也这么做）。
 * 录音是输入框页面录好的标准 WAV（16 kHz、单声道、16 位），不用 ffmpeg；按住说话一般几秒，整段识别，
 * 超过 25 秒的按 25 秒切开再拼（SenseVoice 一次吃太长会掉字）。
 *
 * 协议（IPC 消息）：
 *   → { type:'init', sherpaEntry, model, tokens, threads }
 *   ← { type:'ready' } | { type:'error', message }
 *   → { type:'hear', id, wav }（wav 是 base64）
 *   ← { type:'heard', id, text, seconds, inferenceSeconds } | { type:'failed', id, message }
 */

import { createRequire } from "node:module";

const RATE = 16000;
const PIECE = 25 * RATE;

let recognizer = null;

function send(message) {
  if (process.send) process.send(message);
}

function init(msg) {
  const sherpa = createRequire(msg.sherpaEntry)(msg.sherpaEntry);
  recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: {
      // 语言定成中文：auto 会把含糊的中文判成韩语、日语，出一串别的文字（12-21 真机「关 그럼야지」）。
      // 定成中文以后，整句英语和中文里夹的英文词照样认成英文（12-21 用合成语音试过），只是不再落到别的语言上。
      senseVoice: { model: msg.model, language: "zh", useInverseTextNormalization: 1 },
      tokens: msg.tokens,
      numThreads: Math.max(1, Math.min(4, Number(msg.threads) || 2)),
      provider: "cpu",
      debug: 0,
    },
  });
}

/** 标准 16 kHz 单声道 PCM16 WAV → Float32 采样；不是就报错。 */
export function samplesOf(bytes) {
  if (bytes.length < 46 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WAVE"
    || bytes.toString("ascii", 12, 16) !== "fmt " || bytes.readUInt16LE(20) !== 1 || bytes.readUInt16LE(22) !== 1
    || bytes.readUInt32LE(24) !== RATE || bytes.readUInt16LE(34) !== 16 || bytes.toString("ascii", 36, 40) !== "data") {
    throw new Error("录音格式不对（要 16 kHz 单声道 16 位 WAV）");
  }
  const count = Math.floor(Math.min(bytes.readUInt32LE(40), bytes.length - 44) / 2);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) out[i] = bytes.readInt16LE(44 + i * 2) / 32768;
  return out;
}

function hear(msg) {
  const samples = samplesOf(Buffer.from(String(msg.wav ?? ""), "base64"));
  const started = performance.now();
  const parts = [];
  for (let from = 0; from < samples.length; from += PIECE) {
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: RATE, samples: samples.subarray(from, Math.min(samples.length, from + PIECE)) });
    recognizer.decode(stream);
    const text = String(recognizer.getResult(stream)?.text ?? "").trim();
    if (text) parts.push(text);
  }
  return { text: parts.join(""), seconds: samples.length / RATE, inferenceSeconds: (performance.now() - started) / 1000 };
}

process.on("message", (msg) => {
  if (msg?.type === "init") {
    try {
      init(msg);
      send({ type: "ready" });
    } catch (error) {
      send({ type: "error", message: String(error?.message ?? error) });
    }
  } else if (msg?.type === "hear") {
    try {
      send({ type: "heard", id: msg.id, ...hear(msg) });
    } catch (error) {
      send({ type: "failed", id: msg.id, message: String(error?.message ?? error) });
    }
  }
});

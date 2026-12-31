/**
 * voice-owner-core.mjs — 听出一句话是不是录过声音的那个人说的：取有人声的部分、算特征、比对。
 * 子进程（voice-owner-worker.mjs）和录入脚本（scripts/desktop/voice-owner-enroll.mjs）用同一份，录入和比对才是一样的算法。
 */
import { createRequire } from "node:module";

export const RATE = 16000;
const FRAME = 320; // 20 毫秒
const PAD = 5; // 有声的帧前后各留 100 毫秒
/** 3 秒以上的一句再按 1.5 秒一段、每 0.75 秒看一次：前后是不是同一个人。 */
const LONG_S = 3;
const PART = 1.5 * RATE;
const HOP = 0.75 * RATE;

export function samplesOf(pcm) {
  const out = new Float32Array(pcm.length >> 1);
  for (let i = 0; i < out.length; i += 1) out[i] = pcm.readInt16LE(i * 2) / 32768;
  return out;
}

/** 只留有声音的帧：音量过这一句里响的地方的十分之一（最低 0.002）。全是安静回空的。 */
export function voiced(a) {
  const n = Math.floor(a.length / FRAME);
  const level = new Float32Array(n);
  for (let f = 0; f < n; f += 1) {
    let sum = 0;
    for (let i = f * FRAME; i < (f + 1) * FRAME; i += 1) sum += a[i] * a[i];
    level[f] = Math.sqrt(sum / FRAME);
  }
  const loud = Float32Array.from(level).sort()[Math.floor(n * 0.95)] ?? 0;
  const line = Math.max(0.002, loud * 0.1);
  const keep = new Uint8Array(n);
  let spoken = 0;
  for (let f = 0; f < n; f += 1) {
    if (level[f] < line) continue;
    spoken += 1;
    keep.fill(1, Math.max(0, f - PAD), Math.min(n, f + PAD + 1));
  }
  const out = new Float32Array(keep.reduce((s, k) => s + k, 0) * FRAME);
  let at = 0;
  for (let f = 0; f < n; f += 1) {
    if (!keep[f]) continue;
    out.set(a.subarray(f * FRAME, (f + 1) * FRAME), at);
    at += FRAME;
  }
  return { samples: spoken ? out : new Float32Array(0), secs: (spoken * FRAME) / RATE };
}

export function unit(v) {
  let sum = 0;
  for (const x of v) sum += x * x;
  const len = Math.sqrt(sum) || 1;
  return Float32Array.from(v, (x) => x / len);
}
export function dot(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i];
  return sum;
}
/** 录的几句合成一份。 */
export function ownerOf(vectors) {
  const sum = new Float32Array(vectors[0].length);
  for (const v of vectors) for (let i = 0; i < sum.length; i += 1) sum[i] += v[i];
  return unit(sum);
}

export function createEmbedder({ sherpaEntry, model }) {
  const sherpa = createRequire(sherpaEntry)(sherpaEntry);
  const extractor = new sherpa.SpeakerEmbeddingExtractor({ model, numThreads: 1, debug: false, provider: "cpu" });
  return (samples) => {
    const stream = extractor.createStream();
    stream.acceptWaveform({ samples, sampleRate: RATE });
    stream.inputFinished();
    return extractor.isReady(stream) ? unit(extractor.compute(stream, false)) : null;
  };
}

/** 一句的分：`{ secs 人声多长, score 和录的多像（太短算不出是 null）, low 长句里最不像的那一段（不长是 null） }`。 */
export function scoreOf(embed, owner, pcm) {
  const { samples, secs } = voiced(samplesOf(pcm));
  const e = samples.length ? embed(samples) : null;
  let low = null;
  if (e && samples.length >= LONG_S * RATE) {
    for (let at = 0; at + PART <= samples.length; at += HOP) {
      const v = embed(samples.subarray(at, at + PART));
      if (v) low = Math.min(low ?? 1, dot(owner, v));
    }
  }
  return { secs, score: e ? dot(owner, e) : null, low };
}

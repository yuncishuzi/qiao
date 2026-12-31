/**
 * asr.js — 台词层的公共部分（Qiao 版）。
 *
 * 来源：dsh-video-storyboard 0.6.7 `src/storyboard/asr.js`（Apache-2.0），已修改：
 * 去掉了 OpenAI 兼容 HTTP 转写、asr.json 读取和云端 key 判断——Qiao 只用本地 SenseVoice
 * （`sensevoice/engine.js`）。留下的是和转写来源无关的部分：字幕解析、内嵌字幕轨、
 * 台词贴格子、切片、合并、幻觉过滤、术语校正、语音曲线。
 *
 * 台词来源的优先级不变：显式转写文件 > 站点字幕 > 内嵌字幕轨 > 本地 ASR；都没有就不出台词，
 * **绝不让整个分镜失败**。ASR 对纯音乐可能编出"歌词"，由 filterSuspectSegments 兜住。
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { DEFAULT_FFMPEG } from './probe.js';
import { readVideoFile } from './user-config.js';

const run = promisify(execFile);

/**
 * 转写设置：`<DSH_HOME>/qiao-video.json` 的 `asr` 段。
 *   { "asr": { "enabled": true, "language": "auto", "terms": { "错写": "正写" } } }
 * 环境变量 QIAO_VIDEO_ASR=0 关掉本地转写。
 */
export function resolveAsrConfig(env = process.env) {
  const asr = readVideoFile(env).asr;
  const cfg = asr && typeof asr === 'object' && !Array.isArray(asr) ? asr : {};
  return {
    enabled: env.QIAO_VIDEO_ASR !== '0' && cfg.enabled !== false,
    language: typeof cfg.language === 'string' && cfg.language.trim() ? cfg.language.trim() : 'auto',
    terms: cfg.terms && typeof cfg.terms === 'object' ? cfg.terms : undefined,
  };
}


/** 把 Node 的 fetch 错误展开成可读原因（fetch failed 本身什么都不说） */
export function explainFetchError(error) {
  const parts = [String(error?.message ?? error)];
  const cause = error?.cause;
  if (cause) {
    const code = cause.code || cause.errno || '';
    const msg = cause.message || String(cause);
    if (msg && msg !== parts[0]) parts.push(`${code ? `${code}: ` : ''}${msg}`.trim());
  }
  return parts.join(' — ');
}

const SRT_RE = /(\d+)\s*\n(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*\n([\s\S]*?)(?=\n\s*\n|\s*$)/g;

/** 解析 SRT 文本 → [{from,to,text}] */
export function parseSrt(text) {
  const out = [];
  const src = String(text).replace(/\r\n/g, '\n').trim();
  for (const m of src.matchAll(SRT_RE)) {
    const toSec = (h, mi, s, ms) => (+h) * 3600 + (+mi) * 60 + (+s) + (+ms) / 1000;
    const from = toSec(m[2], m[3], m[4], m[5]);
    const to = toSec(m[6], m[7], m[8], m[9]);
    const body = m[10].split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
    if (body) out.push({ from, to, text: body });
  }
  return out;
}

/** 从容器里抽字幕轨（有就直接用，比 ASR 准且免费） */
export async function extractSubtitleTrack({ input, ffmpegPath = DEFAULT_FFMPEG, timeoutMs = 60_000 } = {}) {
  try {
    const { stdout } = await run(ffmpegPath, [
      '-hide_banner', '-v', 'error', '-nostdin', '-i', input,
      '-map', '0:s:0', '-f', 'srt', '-',
    ], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: timeoutMs });
    const segments = parseSrt(stdout);
    return segments.length > 0 ? segments : null;
  } catch {
    return null;                                  // 没有字幕轨就是常态，不算错误
  }
}


/**
 * 把台词按时间重叠贴到每一格上。
 * 一句跨两格时两边都保留（宁可重复，也别让某一格"没话说"）。
 */
/** `10:09.4` —— 内联时间戳用，比 `00:10:09.40` 省一半字符 */
export function shortStamp(seconds) {
  const t = Math.max(0, Number(seconds) || 0);
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

/** 相邻两句之间出现这么长的静默，就认为格内存在一个"断点"，值得标出来 */
export const CELL_BREAK_GAP = 1.0;

/**
 * 把台词贴到格子上。
 *
 * **不再是简单 join。** 一格常常跨两三句，而 `join(' ')` 抹掉了每句自己的起点 ——
 * 模型只能拿 `cell.from` 当整段的锚点，结果整段被提前几十秒（实测被错位 30s）。
 *
 * 折中做法：只在**真有断点**的地方插内联时间戳（相邻句间隔 ≥ CELL_BREAK_GAP），
 * 而不是每句都插 —— 每句都插会让 120 字的台词预算被 `[10:09.4]` 吃掉四分之一。
 * 同时把 `lines`（每条带自己的 from/to）留给渲染层，将来要"一格多行"不必再改这里。
 */
export function alignCells(cells, segments) {
  return cells.map((cell) => {
    const hits = segments.filter((s) => s.to > cell.from && s.from < cell.to);
    const parts = [];
    for (let i = 0; i < hits.length; i++) {
      if (i > 0 && hits[i].from - hits[i - 1].to >= CELL_BREAK_GAP) {
        parts.push(`[${shortStamp(hits[i].from)}]`);
      }
      parts.push(hits[i].text);
    }
    const text = parts.join(' ').trim();
    const dur = Math.max(0.1, cell.to - cell.from);
    return {
      text,
      chars: text.length,
      charsPerSec: +(text.length / dur).toFixed(2),
      segments: hits.length,
      // 每句自己的时间轴：信息本来就有，之前被 join 丢掉了
      lines: hits.map((s) => ({
        from: +Number(s.from).toFixed(2),
        to: +Number(s.to).toFixed(2),
        text: s.text,
      })),
      // 格内存在断点时为 true —— 渲染层可以据此提示"这一格跨了两件事"
      broken: hits.length > 1 && hits.some((s, i) => i > 0 && s.from - hits[i - 1].to >= CELL_BREAK_GAP),
    };
  });
}

/**
 * 把 [start, end] 切成若干不超过 maxChunk 秒的请求窗口，**切点优先落在静音中间**。
 *
 * 为什么客户端也要切：实测 SEACO-Paraformer 单次请求 299s 会把时间码压早 13s
 * （约 4.5% 压缩，像是把停顿吃掉了）。这个行为和"服务端实现"无关，任何不认识的后端
 * 都可能这样，所以必须在**调用侧**给上限。
 *
 * 为什么切在静音而不是固定 45s：固定切会把词劈成两半（实测多出 2 个碎段），
 * 而静音处切开既不掉字，也不会让一句话跨请求。
 */
export function chunkWindows({ start, end, silences = [], maxChunk = 45, minChunk = 8 }) {
  const from0 = Number(start) || 0;
  const to0 = Number(end);
  if (!(to0 > from0)) throw new RangeError('end must be greater than start');
  const total = to0 - from0;
  if (total <= maxChunk) return [{ from: from0, to: to0 }];

  // 候选切点：静音中点；没有静音就用固定步长
  const mids = silences
    .map((s) => (Math.max(from0, s.from) + Math.min(to0, s.to)) / 2)
    .filter((m) => m > from0 && m < to0)
    .sort((a, b) => a - b);

  const windows = [];
  let cursor = from0;
  while (to0 - cursor > maxChunk) {
    const ideal = cursor + maxChunk;
    const lower = cursor + Math.max(minChunk, maxChunk * 0.5);
    const candidate = mids
      .filter((m) => m > lower && m <= ideal)
      .at(-1);
    const cut = candidate ?? ideal;
    windows.push({ from: cursor, to: cut });
    cursor = cut;
  }
  windows.push({ from: cursor, to: to0 });
  return windows;
}

/** 合并相邻段：同一个词被两次请求各识别一次时只留一个 */
export function mergeSegments(segments, { gap = 0.5 } = {}) {
  const sorted = [...segments].sort((a, b) => a.from - b.from || a.to - b.to);
  const out = [];
  for (const seg of sorted) {
    const last = out.at(-1);
    // 跨片重复：同一句在上一片的尾巴和这一片的开头各出现一次 → 合并成一条
    if (last && last.text === seg.text && seg.from <= last.to + gap) {
      last.to = Math.max(last.to, seg.to);
      continue;
    }
    out.push({ ...seg });
  }
  return out;
}


/**
 * 过滤"疑似音乐段幻觉"。
 *
 * 背景（实测）：概念 PV 只有一句真台词，但 ASR 在纯音乐段吐出一条
 * `45.35–74.33`（29 秒、9 个字）的假句子。`alignCells` 按时间重叠贴，
 * 这一条会命中 5 个格子，把同一句垃圾复制五遍——比直接丢掉更糟。
 *
 * 两条判据：
 *  - **长时段 + 极低字/秒**：正常口播 2–6 字/秒（实测三条素材：5.60 / 2.07 / 0.32），
 *    超过 8 秒却不到 0.8 字/秒，几乎必然是音乐/噪声被"翻译"成了字；
 *  - **没有实义字符**：只剩标点或空白的段直接丢。
 *
 * 丢掉的段不贴到格子，但会在清单里报出来——过滤不能变成静默丢数据。
 */
export function filterSuspectSegments(segments, { minDur = 8, minCharsPerSec = 0.8 } = {}) {
  const kept = [];
  const dropped = [];
  for (const seg of segments ?? []) {
    const dur = Math.max(0.1, seg.to - seg.from);
    const text = String(seg.text ?? '').trim();
    const meaningful = text.replace(/[\s\p{P}\p{S}]/gu, '').length;
    if (meaningful === 0) {
      dropped.push({ ...seg, reason: 'punctuation-only', charsPerSec: 0 });
      continue;
    }
    const cps = meaningful / dur;
    if (dur > minDur && cps < minCharsPerSec) {
      dropped.push({ ...seg, reason: 'music-like', charsPerSec: +cps.toFixed(2) });
      continue;
    }
    kept.push(seg);
  }
  return { kept, dropped };
}

/**
 * 术语校正表。
 *
 * 实测 ASR 对专业名词必错（`彗差→绘插`、`八羽怪→巴与怪`、`沧野→苍野`、`收光圈→烧光圈`）。
 * 与其让模型自己猜，不如给一份用户词典做**确定性替换**，并把替换次数报出来（不静默改写原文）。
 *
 * 长词优先匹配，避免 `像散` 被 `像` 抢先替换掉。
 *
 * @param {Array<{text:string}>} segments
 * @param {Record<string,string>} terms 错误写法 → 正确写法
 * @returns {{segments:Array, replaced:number, touched:number}}
 */
export function applyTermMap(segments, terms) {
  const entries = Object.entries(terms ?? {})
    .filter(([from, to]) => typeof from === 'string' && from && typeof to === 'string');
  if (entries.length === 0) return { segments: segments ?? [], replaced: 0, touched: 0 };

  // 一次扫描、单遍替换：用"长词优先"的交替式正则，避免替换出来的新文本被后面的短词二次命中
  // （踩过：像散→像散(AST) 之后，"像"又把新文本里的"像"替换掉）
  const map = new Map(entries);
  const pattern = entries
    .map(([from]) => from)
    .sort((a, b) => b.length - a.length)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const re = new RegExp(pattern, 'g');

  let replaced = 0;
  let touched = 0;
  const out = (segments ?? []).map((seg) => {
    const text = String(seg.text ?? '');
    let hit = false;
    const next = text.replace(re, (m) => {
      replaced += 1;
      hit = true;
      return map.get(m) ?? m;
    });
    if (!hit) return seg;
    touched += 1;
    return { ...seg, text: next };
  });
  return { segments: out, replaced, touched };
}

/** 语音密度曲线：每秒字数，按 bin 采样（供 planCellRanges 当第三条密度信号） */
export function speechCurve(segments, { duration, bin = 0.1 }) {
  const bins = Math.max(1, Math.ceil(duration / bin));
  const out = new Float64Array(bins);
  if (!segments?.length) return { bins, curve: out, mean: 0 };
  for (const s of segments) {
    const a = Math.max(0, Math.floor(s.from / bin));
    const b = Math.min(bins, Math.ceil(s.to / bin));
    const len = Math.max(1, b - a);
    const per = s.text.length / len;
    for (let i = a; i < b; i++) out[i] += per;
  }
  const mean = out.reduce((x, y) => x + y, 0) / bins;
  return { bins, curve: out, mean };
}

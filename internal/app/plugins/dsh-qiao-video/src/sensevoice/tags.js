/**
 * sensevoice/tags.js — SenseVoice 的语言 / 情绪 / 声音事件标签，翻成清单里给模型看的中文。
 *
 * SenseVoice 每段输出形如 `<|zh|>`、`<|HAPPY|>`、`<|BGM|>` 的标签。中性情绪和"普通说话"不标，
 * 其余跟在台词后面（`[开心]`、`[背景音乐]`），模型据此判断语气和配乐——这是"风格"的声音线索。
 * 另外按时长汇总一份，清单开头写一行"声音：背景音乐约 40% · 笑声 3 次 · 情绪以开心为主"。
 */

const strip = (tag) => String(tag ?? '').replace(/^<\|/, '').replace(/\|>$/, '').trim();

export const EMOTION_LABELS = {
  HAPPY: '开心',
  SAD: '难过',
  ANGRY: '生气',
  FEARFUL: '害怕',
  DISGUSTED: '厌恶',
  SURPRISED: '惊讶',
};

export const EVENT_LABELS = {
  BGM: '背景音乐',
  Applause: '掌声',
  Laughter: '笑声',
  Cry: '哭声',
  Sneeze: '喷嚏',
  Cough: '咳嗽',
  Breath: '呼吸声',
};

export const LANG_LABELS = {
  zh: '中文', en: '英语', yue: '粤语', ja: '日语', ko: '韩语',
};

export function emotionLabel(tag) {
  return EMOTION_LABELS[strip(tag)] ?? null;
}

export function eventLabel(tag) {
  return EVENT_LABELS[strip(tag)] ?? null;
}

export function langCode(tag) {
  const code = strip(tag);
  return code && code !== 'nospeech' ? code : null;
}

/**
 * worker 的原始段 → pipeline 认的台词段 `{from, to, text}`，标签拼在文字后面。
 * 没有文字的段（纯音乐、纯笑声）不进台词，只进汇总：时长长、字极少的段会被幻觉过滤当成"音乐编的字"丢掉，
 * 而且它们本来就不是台词。
 */
/** 有没有实义字符（字母、数字、汉字等）：纯音乐段 SenseVoice 常常只吐一个"。"或"." */
const MEANINGFUL = /[\p{L}\p{N}]/u;

export function toSegments(raw) {
  const out = [];
  for (const seg of raw) {
    const text = String(seg.text ?? '').trim();
    // 只有标点的段不进台词：拼上标签后会变成 ".[背景音乐]"，躲过幻觉过滤的"只有标点"那条（2026-11-05 实测）
    if (!MEANINGFUL.test(text)) continue;
    const tags = [emotionLabel(seg.emotion), eventLabel(seg.event)].filter(Boolean);
    out.push({
      from: seg.from,
      to: seg.to,
      text: tags.length > 0 ? `${text}${tags.map((t) => `[${t}]`).join('')}` : text,
    });
  }
  return out;
}

/**
 * 按时长汇总语言、情绪、声音事件。
 * @returns {{seconds:number, languages:Object<string,number>, emotions:Object<string,number>,
 *   events:Object<string,{seconds:number,count:number}>}}
 */
export function summarizeTags(raw) {
  const languages = {};
  const emotions = {};
  const events = {};
  let seconds = 0;
  for (const seg of raw) {
    const dur = Math.max(0, Number(seg.to) - Number(seg.from));
    seconds += dur;
    const lang = langCode(seg.lang);
    if (lang && MEANINGFUL.test(String(seg.text ?? ''))) languages[lang] = (languages[lang] ?? 0) + dur;
    const emo = emotionLabel(seg.emotion);
    if (emo) emotions[emo] = (emotions[emo] ?? 0) + dur;
    const ev = eventLabel(seg.event);
    if (ev) {
      const cur = events[ev] ?? { seconds: 0, count: 0 };
      events[ev] = { seconds: cur.seconds + dur, count: cur.count + 1 };
    }
  }
  return { seconds: +seconds.toFixed(1), languages, emotions, events };
}

/**
 * 汇总 → 清单里的一行。没有任何可说的就返回 null（不出空行）。
 * @param {ReturnType<typeof summarizeTags>|null|undefined} summary
 * @param {number} windowSeconds  这一段视频多长（算占比用）
 */
export function describeTags(summary, windowSeconds) {
  if (!summary) return null;
  const parts = [];
  const pct = (s) => (windowSeconds > 0 ? Math.round((s / windowSeconds) * 100) : 0);
  const langs = Object.entries(summary.languages).sort((a, b) => b[1] - a[1]);
  if (langs.length > 0) parts.push(`语言：${langs.map(([c]) => LANG_LABELS[c] ?? c).join('、')}`);
  const events = Object.entries(summary.events).sort((a, b) => b[1].seconds - a[1].seconds);
  for (const [label, v] of events) {
    parts.push(label === '背景音乐'
      ? `背景音乐约 ${Math.max(1, pct(v.seconds))}% 的时长`
      : `${label} ${v.count} 次`);
  }
  const emos = Object.entries(summary.emotions).sort((a, b) => b[1] - a[1]);
  if (emos.length > 0) parts.push(`语气以${emos[0][0]}为主${emos.length > 1 ? `（还有${emos.slice(1, 3).map(([e]) => e).join('、')}）` : ''}`);
  return parts.length > 0 ? `声音（机器识别）：${parts.join(' · ')}` : null;
}

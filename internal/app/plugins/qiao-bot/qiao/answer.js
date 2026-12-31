// The answer a turn hands the Bot that asked (Bot spec §21.3 part 1). Upstream joined
// every line the turn wrote, so "我先看看" and "开始写了" went into the answer too, and the
// prompt had to tell Bots not to write progress in such turns. Now the answer is the
// turn's last message, with the longer messages before it that carry content: a line
// shorter than ANSWER_LINE_MIN before the last one is taken for progress.
export const ANSWER_LINE_MIN = 200

export function finalAnswer(texts) {
  const kept = (Array.isArray(texts) ? texts : []).map(text => String(text ?? '').trim()).filter(Boolean)
  if (kept.length === 0) return ''
  const last = kept.length - 1
  return kept.filter((text, index) => index === last || text.length >= ANSWER_LINE_MIN).join('\n\n')
}

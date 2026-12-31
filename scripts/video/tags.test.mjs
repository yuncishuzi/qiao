/**
 * tags.test.mjs — SenseVoice 的情绪 / 声音事件标签（src/sensevoice/tags.js）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { describeTags, summarizeTags, toSegments } from '../../internal/app/plugins/dsh-qiao-video/src/sensevoice/tags.js';

const seg = (from, to, text, extra = {}) => ({ from, to, text, lang: '<|zh|>', emotion: '<|NEUTRAL|>', event: '<|Speech|>', ...extra });

test('toSegments：中性情绪、普通说话不标；其余标签拼在台词后面', () => {
  const out = toSegments([
    seg(0, 2, '大家好'),
    seg(2, 4, '太好了', { emotion: '<|HAPPY|>', event: '<|Laughter|>' }),
  ]);
  assert.deepEqual(out.map((s) => s.text), ['大家好', '太好了[开心][笑声]']);
});

test('toSegments：只有标点的段（纯音乐时常见）不进台词，只进汇总', () => {
  const raw = [seg(0, 12, '.', { event: '<|BGM|>', lang: '<|nospeech|>' }), seg(12, 14, '。', { event: '<|BGM|>' })];
  assert.deepEqual(toSegments(raw), []);
  const summary = summarizeTags(raw);
  assert.deepEqual(summary.languages, {}, '没有字就不算某种语言');
  assert.equal(summary.events['背景音乐'].count, 2);
  assert.match(describeTags(summary, 30), /背景音乐约 47% 的时长/);
});

test('describeTags：什么都没有就不出行', () => {
  assert.equal(describeTags(summarizeTags([seg(0, 2, '你好', { lang: '' })]), 10), null);
});

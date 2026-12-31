// Unit tests for qiao/away.js: when a Bot's steward is asked after the user was away.
//
//   node --test qiao/away.test.mjs
import assert from 'node:assert/strict'
import { HANDOFF_ACK, HANDOFF_ACK_ZH, handoffAck } from '../../internal/app/plugins/qiao-bot/src/host/constants.js'
import { test } from 'node:test'
import { awayNote, awaySince, onlyHandoff } from '../../internal/app/plugins/qiao-bot/qiao/away.js'

const at = (text) => new Date(text).getTime()

test('a night away counts; a short or same-day break does not', () => {
  assert.equal(awaySince(at('2026-10-29T23:00:00'), at('2026-10-30T08:30:00')), 9)
  assert.equal(awaySince(new Date(at('2026-10-29T18:00:00')).toISOString(), at('2026-10-30T09:00:00')), 15)
  assert.equal(awaySince(at('2026-10-29T23:50:00'), at('2026-10-30T00:10:00')), undefined, 'past midnight but only 20 minutes')
  assert.equal(awaySince(at('2026-10-30T08:00:00'), at('2026-10-30T20:00:00')), undefined, 'twelve hours on the same day')
  for (const bad of [undefined, null, 'not a time']) assert.equal(awaySince(bad, at('2026-10-30T09:00:00')), undefined)
})

test('the steward sees the hours and the new message, cut when long', () => {
  const note = awayNote(9, [{ content: [{ type: 'text', text: '帮我写今天的日报' }, { type: 'image' }] }])
  assert.match(note, /about 9 hours away/)
  assert.match(note, /帮我写今天的日报/)
  assert.match(note, /"compact" means the conversation simply goes on as it is/)
  assert.match(awayNote(10, []), /\(no text\)/)
  assert.ok(awayNote(10, [{ content: [{ type: 'text', text: 'x'.repeat(5000) }] }]).includes('x'.repeat(1500) + ' …'))
})

// §19.5 item 3 (远山 12-11): 十一's parts 2–7 held only the handoff, the injected context and the fixed "Noted".
const handoff = { role: 'user', source: { kind: 'bot', form: 'relay', role: 'handoff', senderName: 'Qiao', handoff: true }, content: [{ type: 'text', text: '[Handoff · part 7]\n…' }] }
const injected = [
  { role: 'user', source: { kind: 'runtime-context', form: 'snapshot' }, content: [{ type: 'text', text: '<system-reminder>…' }] },
  { role: 'user', source: { kind: 'skill-catalog', form: 'catalog' }, content: [{ type: 'text', text: '<system-reminder>…' }] },
  { role: 'user', source: { kind: 'time-context', form: 'snapshot' }, content: [{ type: 'text', text: 'Time sampled …' }] },
]
const noted = { role: 'assistant', content: [{ type: 'text', text: 'Noted. I have my handoff note and carry on from here.' }] }
const system = { role: 'system', content: [{ type: 'text', text: 'You are …' }] }

test('a part with only its handoff and the fixed reply has nothing since', () => {
  assert.equal(onlyHandoff([system, handoff, ...injected, noted]), true)
  assert.equal(onlyHandoff([system, handoff, ...injected]), true, 'the reply not written yet')
  // Lab 12-17: the fixed reply is in the app's language now; either one is it.
  const zh = { role: 'assistant', content: [{ type: 'text', text: HANDOFF_ACK_ZH }] }
  assert.equal(onlyHandoff([system, handoff, ...injected, zh]), true)
  assert.equal(handoffAck('English'), HANDOFF_ACK)
  assert.equal(handoffAck('Chinese (简体中文)'), HANDOFF_ACK_ZH)
  assert.equal(handoffAck(undefined), HANDOFF_ACK_ZH, 'as Qiao\'s other lines: Chinese unless English')
})

test('a message from the user or a Bot, a reply of its own, or a tool call counts', () => {
  const user = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '出一下本周待审核清单' }] }
  const bot = { role: 'user', source: { kind: 'bot', role: 'request', senderName: '小巧' }, content: [{ type: 'text', text: '帮我查 11-13 那条扣分' }] }
  const group = { role: 'user', source: { kind: 'bot', role: 'room', roomId: 'r1' }, content: [{ type: 'text', text: '@十一 看下' }] }
  const answer = { role: 'user', source: { kind: 'user-question-reply' }, content: [{ type: 'text', text: '确认' }] }
  const own = { role: 'assistant', content: [{ type: 'text', text: '好的，我看一下。' }] }
  const call = { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'read_own_chat', input: {} }] }
  const result = { role: 'tool', content: [{ type: 'tool-result', id: 'c1', output: 'x' }] }
  for (const message of [user, bot, group, answer]) assert.equal(onlyHandoff([system, handoff, ...injected, noted, message]), false, JSON.stringify(message.source))
  assert.equal(onlyHandoff([system, handoff, noted, own]), false)
  assert.equal(onlyHandoff([system, handoff, noted, call, result]), false)
  const resumed = { ...handoff, source: { ...handoff.source, resume: true } }
  assert.equal(onlyHandoff([system, resumed, noted]), false, 'a handoff that resumes a stopped turn is work')
})

test('a part without a handoff is never taken for an empty one', () => {
  assert.equal(onlyHandoff([]), false)
  assert.equal(onlyHandoff([system, ...injected]), false)
  assert.equal(onlyHandoff(undefined), false)
})

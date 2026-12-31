// The lead's words that only announce a hand-off (qiao/handoff-note.js), and the host marking them as it builds
// a chat's items (src/host/parts.js), also one event at a time as the live feed does.
//
//   node --test scripts/qiao-bot/handoff-note.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handsOff } from '../../internal/app/plugins/qiao-bot/qiao/handoff-note.js'

test('handsOff: a hand-off tool call in a message', () => {
  assert.equal(handsOff([{ type: 'text', text: 'x' }, { type: 'tool-call', name: 'message_bot', arguments: '{}' }]), true)
  assert.equal(handsOff([{ type: 'tool-call', name: 'read', arguments: '{}' }]), false)
  assert.equal(handsOff(undefined), false)
  // create_bot hands work on only with a task.
  assert.equal(handsOff([{ type: 'tool-call', name: 'create_bot', arguments: '{"name":"小账","task":"做 11 月汇总"}' }]), true)
  assert.equal(handsOff([{ type: 'tool-call', name: 'create_bot', arguments: '{"name":"小账"}' }]), false)
  assert.equal(handsOff([{ type: 'tool-call', name: 'post_to_group', arguments: '{}' }]), false)
})

// ---------------------------------------------------------------------------
// The host marks them as it builds the chat's items (src/host/parts.js).
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PLUGIN } from './source.mjs'
import { fakeContext } from './fake-ctx.js'

const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)
const TEAM = {
  version: 1, mainBotIds: ['a'],
  bots: { a: { id: 'a', name: '小巧', role: '助理', sessionId: 'a', createdAt: 1 }, b: { id: 'b', name: '映川', role: '方案', sessionId: 'b', createdAt: 2 } },
  rooms: {}, agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, prefs: {}, revision: 0,
}

test('displayItems: every word of a turn that handed work on is marked handoff, whatever it says; in a page and one event at a time', () => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-handoff-note-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const rt = plugin.createRuntime(fakeContext(), { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  const said = text => ({ type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text }] } } })
  const events = [
    { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
    { type: 'assistant/message', seq: 2, time: 2, data: { turn: 1, message: { content: [{ type: 'tool-call', id: 'c1', name: 'message_bot', arguments: '{"to":"映川"}' }] } } },
    { ...said('我已经把三亚行程方案交给映川去做，做好后告诉你。\n\n另外，12 月 5 日已经过了。'), seq: 3, time: 3 },
    { type: 'turn/start', seq: 4, time: 4, data: { turn: 2 } },
    { type: 'assistant/message', seq: 5, time: 5, data: { turn: 2, message: { content: [{ type: 'text', text: '方案做好了，在「方案」文件夹里。' }] } } },
  ]
  const all = rt.displayItems('a', events)
  const page = all.filter(item => item.kind === 'bot')
  assert.deepEqual(page.map(item => item.handoff === true), [true, false])
  // Live: one event at a time, in another chat.
  const live = events.map(event => rt.displayItems('a2', [event])).flat().filter(item => item.kind === 'bot')
  assert.deepEqual(live.map(item => item.handoff === true), [true, false])
})

test('displayItems: a turn another Bot\'s reply opened is the report: handing the next piece on there leaves its words a reply (review 12-16)', () => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-handoff-report-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const rt = plugin.createRuntime(fakeContext(), { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  const userMsg = (seq, kind, extra = {}) => ({ type: 'user/message', seq, time: seq, data: { message: { content: [{ type: 'text', text: 'x' }] }, source: { kind, ...extra } } })
  const events = [
    { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
    userMsg(2, 'user'),
    { type: 'assistant/message', seq: 3, time: 3, data: { turn: 1, message: { content: [{ type: 'text', text: '交给映川做初稿。' }, { type: 'tool-call', id: 'c1', name: 'message_bot', arguments: '{"to":"映川"}' }] } } },
    { type: 'turn/start', seq: 4, time: 4, data: { turn: 2 } },
    userMsg(5, 'bot', { role: 'reply', senderName: '映川' }),
    { type: 'assistant/message', seq: 6, time: 6, data: { turn: 2, message: { content: [{ type: 'text', text: '初稿好了，在「方案」里。标题要不要改？排版我交给青禾了。' }, { type: 'tool-call', id: 'c2', name: 'message_bot', arguments: '{"to":"青禾"}' }] } } },
    { type: 'assistant/message', seq: 7, time: 7, data: { turn: 2, message: { content: [{ type: 'text', text: '标题你定了告诉我。' }] } } },
    // A resume Qiao sends is not a Bot's reply: handing on there is narration as before.
    { type: 'turn/start', seq: 8, time: 8, data: { turn: 3 } },
    userMsg(9, 'bot', { role: 'resume', senderName: 'Qiao' }),
    { type: 'assistant/message', seq: 10, time: 10, data: { turn: 3, message: { content: [{ type: 'text', text: '接着交给映川。' }, { type: 'tool-call', id: 'c3', name: 'message_bot', arguments: '{"to":"映川"}' }] } } },
  ]
  const marks = items => items.filter(item => item.kind === 'bot').map(item => item.handoff === true)
  assert.deepEqual(marks(rt.displayItems('a', events)), [true, false, false, true])
  assert.deepEqual(marks(events.map(event => rt.displayItems('a3', [event])).flat()), [true, false, false, true], 'one event at a time')
})

test('qiaoReportStreams: a hidden turn another Bot\'s answer for the user\'s request opened, with nothing out, streams; others do not (preview 12-16)', () => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-report-streams-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify({ ...TEAM, exchangeTurns: { a: [5] }, works: { 'qiao-root-1': { root: true, to: 'a', ask: '让映川说几句', open: [] }, w2: { from: 'a', to: 'b', parent: 'qiao-root-1', open: [] } } }))
  const rt = plugin.createRuntime(fakeContext(), { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  rt.live.set('a', { turn: 5, info: { kind: 'bot', role: 'reply', work: 'qiao-root-1', senderName: '映川' } })
  assert.equal(rt.qiaoReportStreams('a', 5), true)
  assert.equal(rt.qiaoReportStreams('a', 6), false, 'another turn')
  rt.state.works['qiao-root-1'].open = ['w3']
  assert.equal(rt.qiaoReportStreams('a', 5), false, 'something still out')
  rt.state.works['qiao-root-1'].open = []
  rt.live.set('a', { turn: 5, info: { kind: 'bot', role: 'request', work: 'qiao-root-1', senderName: '小巧' } })
  assert.deepEqual(rt.qiaoReportStreams('a', 5), { to: '小巧' }, 'in its own chat, an answer to another Bot streams as that answer')
  rt.live.set('a', { turn: 5, info: { kind: 'bot', role: 'request', audience: 'user', senderName: '小巧' } })
  assert.equal(rt.qiaoReportStreams('a', 5), false, 'one the user sees is no hidden answer')
})

test('displayItems: a hidden turn another Bot\'s request opened shows its answer as answerTo; its words between tool calls do not (user 12-16)', () => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-answer-to-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify({ ...TEAM, exchangeTurns: { a: [1, 2] } }))
  const rt = plugin.createRuntime(fakeContext(), { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  const userMsg = (seq, extra) => ({ type: 'user/message', seq, time: seq, data: { message: { content: [{ type: 'text', text: 'x' }] }, source: { kind: 'bot', form: 'relay', ...extra } } })
  const said = (seq, turn, text, tool = false) => ({ type: 'assistant/message', seq, time: seq, data: { turn, message: { content: [{ type: 'text', text }, ...(tool ? [{ type: 'tool-call', id: `c${seq}`, name: 'read', arguments: '{}' }] : [])] } } })
  const events = [
    { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
    userMsg(2, { role: 'request', senderName: '小巧' }),
    said(3, 1, '我先看看代码。', true),
    said(4, 1, '最该先改：任务卡点开要直接看到结果。'),
    // A reply that came back to it (it asked someone) stays hidden as before.
    { type: 'turn/start', seq: 5, time: 5, data: { turn: 2 } },
    userMsg(6, { role: 'reply', senderName: '陆离' }),
    said(7, 2, '收到陆离的复核。'),
  ]
  // Its own kind: a page that does not know it leaves it out (no notice, no unread on an older phone bundle).
  const said2 = items => items.filter(item => item.kind === 'bot' || item.kind === 'answerTo').map(item => [item.kind, item.text, item.to])
  const want = [['answerTo', '最该先改：任务卡点开要直接看到结果。', '小巧']]
  assert.deepEqual(said2(rt.displayItems('a', events)), want)
  assert.deepEqual(said2(events.map(event => rt.displayItems('a', [event])).flat()), want, 'one event at a time')
})

test('displayItems: an answer a turn says again word for word (a message cut in after it) shows once; a page read again shows it still (lab 12-16)', () => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-said-twice-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const rt = plugin.createRuntime(fakeContext(), { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  const answer = '苏木说，最容易让人找不到东西的是已装技能和团队技能这两块。'
  const said = (seq, turn, text) => ({ type: 'assistant/message', seq, time: seq, data: { turn, message: { content: [{ type: 'text', text }] } } })
  const events = [
    { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
    said(2, 1, answer),
    { type: 'user/message', seq: 3, time: 3, data: { message: { content: [{ type: 'text', text: '今天汇率多少？' }] }, source: { kind: 'user' } } },
    said(4, 1, `${answer}\n`),
    { type: 'turn/start', seq: 5, time: 5, data: { turn: 2 } },
    said(6, 2, answer),
  ]
  const texts = items => items.filter(item => item.kind === 'bot').map(item => item.time)
  assert.deepEqual(texts(rt.displayItems('a', events)), [2, 6], 'the repeat in turn 1 goes; turn 2 may say it again')
  assert.deepEqual(texts(rt.displayItems('a', events)), [2, 6], 'the same page again')
  assert.deepEqual(texts(events.map(event => rt.displayItems('a3', [event])).flat()), [2, 6], 'live, one event at a time')
})

test('displayItems: said first with a tool call (a step), then as the answer: the answer still shows (review 12-16)', () => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-said-step-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const rt = plugin.createRuntime(fakeContext(), { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  const answer = '下周五是 12 月 25 日，那天是圣诞节，很多公司放假。'
  const events = [
    { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
    { type: 'assistant/message', seq: 2, time: 2, data: { turn: 1, message: { content: [{ type: 'text', text: answer }, { type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' }] } } },
    { type: 'assistant/message', seq: 3, time: 3, data: { turn: 1, message: { content: [{ type: 'text', text: answer }] } } },
  ]
  const shown = rt.displayItems('a', events).filter(item => item.kind === 'bot')
  assert.deepEqual(shown.map(item => [item.time, item.step === true]), [[2, true], [3, false]])
})

test('displayItems: after a quiet side answer (the turn had said its words), only its next words go; earlier words, later answers and work show, page and live alike (review 12-16)', () => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-side-quiet-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const rt = plugin.createRuntime(fakeContext(), { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  const said = (seq, turn, text, tool = false) => ({ type: 'assistant/message', seq, time: seq, data: { turn, message: { content: [{ type: 'text', text }, ...(tool ? [{ type: 'tool-call', id: `c${seq}`, name: 'read', arguments: '{}' }] : [])] } } })
  const note = (seq, quiet) => ({ type: 'user/message', seq, time: seq, data: { message: { content: [{ type: 'text', text: '[Qiao] …' }] }, source: { kind: 'qiao-side-answer', form: 'snapshot', ...(quiet !== undefined ? { quiet } : {}) } } })
  const user = (seq, text) => ({ type: 'user/message', seq, time: seq, data: { message: { content: [{ type: 'text', text }] }, source: { kind: 'user' } } })
  const events = [
    { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
    said(2, 1, '苏木说：维持现在的 3 档就行。'),
    user(3, '2 的 20 次方是多少？'),
    note(4, 1),
    said(5, 1, '2²⁰ = 1,048,576。'),
    said(6, 1, '再补一句别的。'),
    // A quiet note, then a host check sends the turn back: its correction shows.
    user(7, '12 乘以 12？'),
    note(8, 1),
    { type: 'user/message', seq: 9, time: 9, data: { message: { content: [{ type: 'text', text: '[Qiao] 你说了做完但没做' }] }, source: { kind: 'qiao-turn-check' } } },
    said(10, 1, '更正：那件还没做成。'),
    // Quiet, then it works on: shows.
    note(11, 1),
    said(12, 1, '顺手再查一下。', true),
    { type: 'turn/start', seq: 13, time: 13, data: { turn: 2 } },
    note(14, false),
    said(15, 2, '这一轮照常。'),
  ]
  const texts = items => items.filter(item => item.kind === 'bot').map(item => item.time)
  const want = [2, 6, 10, 12, 15]
  assert.deepEqual(texts(rt.displayItems('a', events)), want)
  assert.deepEqual(texts(rt.displayItems('a', events)), want, 'the same chat read again: the answer before the note still shows')
  assert.deepEqual(texts(events.map(event => rt.displayItems('b', [event])).flat()), want, 'live, one event at a time')
  // A page that ends on the note: the words that come live next are the ones that go.
  const head = events.slice(0, 4)
  assert.deepEqual(texts(rt.displayItems('c', head)), [2])
  assert.deepEqual(texts(rt.displayItems('c', [events[4]])), [])
  assert.deepEqual(texts(rt.displayItems('c', [events[5]])), [6])
})

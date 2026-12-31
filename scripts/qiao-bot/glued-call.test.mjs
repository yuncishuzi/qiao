// A tool call whose arguments were two JSON objects glued together ends the turn on an error; the
// host runs it again once, and says in the chat when the retry ended the same way
// (qiao/glued-call.js, kb rule-packs design §19.1-2, F4).
//
//   vendor/dsh/node --test scripts/qiao-bot/glued-call.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GLUED_TEXT, gluedCall, gluedLine } from '../../internal/app/plugins/qiao-bot/qiao/glued-call.js'
import { failureItem } from '../../internal/app/plugins/qiao-bot/qiao/turn-failure.js'
import { settle, start, team, waitFor } from './sheet-harness.js'

const GLUED = { code: 'MALFORMED_RESPONSE', message: 'Tool call "pwsh": Unexpected non-whitespace character after JSON at position 57' }
const glued = { kind: 'error', error: GLUED }

test('only the gateway\'s words for two glued JSON objects count', () => {
  assert.equal(gluedCall(GLUED), 'pwsh')
  assert.equal(gluedCall({ code: 'MALFORMED_RESPONSE', message: 'Tool call "write": Unexpected non-whitespace character after JSON at position 3 (line 1 column 4)' }), 'write')
  for (const failure of [
    undefined, null, {},
    { code: 'MALFORMED_RESPONSE', message: 'Tool call "pwsh": Unexpected end of JSON input' },
    { code: 'MALFORMED_RESPONSE', message: 'Tool call "pwsh": Expected property name or \'}\' in JSON at position 1' },
    { code: 'SERVER', message: 'Tool call "pwsh": Unexpected non-whitespace character after JSON at position 57' },
    { code: 'TRANSPORT', message: 'Stream ended without finish_reason' },
    { code: 'ABORTED', message: 'aborted' },
  ]) assert.equal(gluedCall(failure), undefined, JSON.stringify(failure))
  assert.match(GLUED_TEXT, /two JSON objects glued together/)
  assert.match(GLUED_TEXT, /Call one tool at a time/)
  assert.match(gluedLine(), /这件事没做完/)
  assert.match(gluedLine(true), /was not finished/)
})

test('the chat shows no failure notice for it (the host says it in its own words)', () => {
  assert.equal(failureItem({ type: 'turn/end', time: 1, data: { reason: glued } }, 'b'), undefined)
  assert.equal(failureItem({ type: 'turn/end', time: 1, data: { reason: { kind: 'error', error: { code: 'SERVER', message: 'x' } } } }, 'b').code, 'SERVER')
})

async function crewWithLines(t) {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const lines = []
  h.rt.qiaoHostLine = async (sessionId, data) => { lines.push({ sessionId, ...data }) }
  const retries = () => h.sent.filter(entry => entry.sessionId === crew.chat && entry.message?.source?.retried === true)
  const userTurn = async (turn, text = '把进度表里 A3 那行改成已完成') => {
    await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
    await h.emit(crew.chat, { type: 'turn/start', data: { turn } })
  }
  const end = (turn, reason) => h.emit(crew.chat, { type: 'turn/end', data: { turn, reason } })
  return { h, crew, lines, retries, userTurn, end }
}

test('in the Bot\'s own chat: once it goes on in another turn; the second time the user reads one line, and no third turn', async (t) => {
  const { h, crew, lines, retries, userTurn, end } = await crewWithLines(t)
  await userTurn(1)
  await end(1, glued)
  const [again] = await waitFor(() => (retries().length === 1 ? retries() : undefined))
  assert.equal(again.message.source.role, 'retry')
  assert.match(again.message.content.map(block => block.text).join(''), /two JSON objects glued together/)
  assert.deepEqual(lines, [], 'no line while it goes on')

  // The retried turn breaks the same way.
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 2 } })
  await h.emit(crew.chat, { type: 'user/message', data: { source: again.message.source, content: again.message.content } })
  await end(2, glued)
  await waitFor(() => lines.length === 1)
  assert.equal(lines[0].sessionId, crew.chat)
  assert.equal(lines[0].reason, 'glued-call')
  assert.match(lines[0].text, /没做完/)
  await settle(30)
  assert.equal(retries().length, 1, 'no third turn')

  // A turn that went well starts the count over.
  await userTurn(3)
  await end(3, { kind: 'completed' })
  await userTurn(4)
  await end(4, glued)
  await waitFor(() => retries().length === 2)
})

test('a stop, a restart, another error or a cut reply are not taken for it', async (t) => {
  const { h, crew, lines, retries, userTurn, end } = await crewWithLines(t)
  let turn = 0
  for (const reason of [
    { kind: 'aborted', reason: { kind: 'user' } },
    { kind: 'interrupted' },
    { kind: 'error', error: { code: 'SERVER', message: 'Tool call "pwsh": Unexpected non-whitespace character after JSON at position 5' } },
    { kind: 'error', error: { code: 'MALFORMED_RESPONSE', message: 'Tool call "pwsh": Unexpected end of JSON input' } },
    { kind: 'error', error: { code: 'QUOTA', message: 'quota' } },
  ]) {
    turn += 1
    await userTurn(turn)
    await end(turn, reason)
  }
  await settle(50)
  assert.deepEqual(retries(), [])
  assert.deepEqual(lines, [])
  assert.equal(h.sent.filter(entry => entry.sessionId === crew.chat && /glued/.test(JSON.stringify(entry.message ?? {}))).length, 0)
})

test('a member\'s request keeps its exchange: the asker hears only the real answer', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await crew.inTurn(exec => crew.tool('message_bot', { to: 'Dev', message: '把台账里 3 号机那行的状态改成停机' }, exec))
  const devChat = h.rt.chatOf(crew.ids.Dev)
  const request = await waitFor(() => h.sent.find(entry => entry.sessionId === devChat && entry.message?.source?.role === 'request'))
  await h.emit(devChat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(devChat, { type: 'user/message', data: { source: request.message.source, content: request.message.content } })
  await h.emit(devChat, { type: 'turn/end', data: { turn: 1, reason: glued } })
  const again = await waitFor(() => h.sent.find(entry => entry.sessionId === devChat && entry.message?.source?.retried === true))
  assert.deepEqual([again.message.source.role, again.message.source.exchangeId], ['request', request.message.source.exchangeId])
  await settle(30)
  assert.equal(h.sent.filter(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply').length, 0, 'nothing went back yet')

  await h.emit(devChat, { type: 'turn/start', data: { turn: 2 } })
  await h.emit(devChat, { type: 'user/message', data: { source: again.message.source, content: again.message.content } })
  await h.emit(devChat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '改好了，3 号机那行状态是停机，已回读确认。' }] } } })
  await h.emit(devChat, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  const reply = await waitFor(() => h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply'))
  assert.match(reply.message.content.map(block => block.text).join(''), /已回读确认/)
  assert.doesNotMatch(reply.message.content.map(block => block.text).join(''), /could not answer/)
})

test('§19.8 follow-up: in a group the second glued turn gives one notice: the failure notice in plain words, no extra post', async (t) => {
  const h = start()
  t.after(() => h.stop())
  await team(h)
  const posts = []
  h.rt.postToRoom = async (...args) => { posts.push(args) }
  h.rt.groupOwners.set('seat-x', { roomId: 'r1', botId: 'b1' })
  const out = h.rt.qiaoGluedGaveUp('seat-x', GLUED)
  assert.equal(out.code, 'MALFORMED_RESPONSE')
  assert.match(out.message, /这件事没做完/)
  assert.equal(gluedCall(out), undefined, 'it is no longer taken for a glued call')
  await settle(20)
  assert.deepEqual(posts, [], 'no second post')
  h.rt.groupOwners.delete('seat-x')
})

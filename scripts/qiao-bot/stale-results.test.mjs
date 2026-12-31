// Tests for qiao-bot's qiao/stale-results.js: big tool results of turns already answered keep
// their beginning, only when that pays or the cache is gone, and never in the running turn.
// Run with the runtime's Node: "$RT/node" --test scripts/qiao-bot/stale-results.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COLD_MS, KEEP_CHARS, MIN_CHARS, SHORTENED, installOn, plan, shorten } from '../../internal/app/plugins/qiao-bot/qiao/stale-results.js'

const lines = (label, count) => Array.from({ length: count }, (_, i) => `${label} line ${i + 1}: some output a command printed, long enough to fill a line`).join('\n')
const node = (kind, text, extra = {}) => ({ kind, text, chars: text.length, sent: true, ...extra })
const result = (text, tool = 'bash', sent = true) => node('result', text, { tool, sent })

test('a result keeps its beginning up to a line end, and says what was left out', () => {
  const text = lines('ls', 200)
  const out = shorten(text, 'bash')
  assert.ok(out.length < KEEP_CHARS + 120, String(out.length))
  assert.ok(out.startsWith('ls line 1: '))
  assert.ok(out.split('\n').at(-3).startsWith('ls line '), 'cut at a line end')
  assert.match(out.split('\n').at(-1), new RegExp(`^${SHORTENED}，后面的 \\d+ 字已省略。要用就重新运行 bash）$`))
})

test('only results before the last answer, big enough, and not shortened already', () => {
  const big = lines('a', 200)
  const nodes = [node('other', '看看日志'), result(big), result('small'), node('reply', '日志里有三个错误'), node('other', '再看看配置'), result(big)]
  const changes = plan(nodes, { cold: true })
  assert.deepEqual(changes.map(change => change.index), [1])
  assert.ok(nodes[1].text.length >= MIN_CHARS)
  // Shortened once, it is left alone.
  nodes[1] = result(changes[0].text)
  assert.deepEqual(plan(nodes, { cold: true }), [])
})

test('the running turn is never touched', () => {
  const nodes = [node('other', '跑一下测试'), result(lines('t', 300)), result(lines('u', 300))]
  assert.deepEqual(plan(nodes, { cold: true }), [])
})

test('while the cache is warm, only when the saving covers what is read again', () => {
  const big = lines('a', 400)
  // Right after the answer: little comes after the result, it pays.
  const cheap = [node('other', '看看日志'), result(big), node('reply', '好了'), node('other', '下一个', { sent: false })]
  assert.deepEqual(plan(cheap).map(change => change.index), [1])
  // A long conversation after it: reading all of it again costs more than the result saves.
  const dear = [node('other', '看看日志'), result(big), node('reply', '好了'), node('other', 'x'.repeat(80_000)), node('reply', 'y'.repeat(40_000))]
  assert.deepEqual(plan(dear), [])
  assert.deepEqual(plan(dear, { cold: true }).map(change => change.index), [1])
})

// A Session as stale-results.js uses it (the same shape as stale-pages' test).
function fakeSession() {
  const log = []
  const surface = { nodes: [] }
  let clock = 1_000
  const add = (type, data, shown = true) => {
    log.push({ type, data, time: clock })
    if (shown) surface.nodes.push(log.length - 1)
    return log.length - 1
  }
  let calls = 0
  return {
    id: 's1',
    surface,
    log,
    eventAt: seq => log[seq],
    deriveEventMessage: event => event.data.message ?? { role: 'user', content: event.data.content },
    append(type, data, options) {
      const seq = add(type, data, false)
      const op = options?.surfaceOp
      if (op?.op === 'replace') surface.nodes.splice(surface.nodes.indexOf(op.startSeq), 1, seq)
      return { seq }
    },
    user: text => add('user/message', { content: [{ type: 'text', text }] }),
    reply: text => add('assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text }] } }),
    tool(name, content, { isError = false } = {}) {
      const id = `call-${++calls}`
      add('assistant/message', { message: { role: 'assistant', content: [{ type: 'tool-call', id, name, arguments: '{}' }] } })
      return add('tool/result', { callId: id, message: { role: 'tool', toolCallId: id, content: typeof content === 'string' ? [{ type: 'text', text: content }] : content, ...(isError ? { isError: true } : {}) } })
    },
    tick: (ms) => { clock += ms },
    now: () => clock,
    text: seq => log[surface.nodes.find(at => log[at].data?.callId === log[seq].data.callId && log[at].type === 'tool/result')].data.message.content[0].text,
  }
}

function setup() {
  const session = fakeSession()
  const ctx = { on() {}, get: name => (name === 'tokenMeter' ? { estimateMessage: message => Math.ceil(message.content[0].text.length / 2) } : undefined), logger: { warn: message => assert.fail(message), info() {} } }
  return { session, prune: installOn(ctx, { now: session.now }).prune }
}

test('in a Session: replaced on the surface, priced, the original kept in the log, once', () => {
  const { session, prune } = setup()
  session.user('看看日志')
  const big = session.tool('bash', lines('log', 300))
  assert.deepEqual(prune(session), [], 'not while the turn runs')
  session.reply('日志里有三个错误')
  session.user('修第一个')
  const done = prune(session)
  assert.deepEqual(done.map(item => item.seq), [big])
  const [shadow, replacement] = session.log.slice(-2)
  assert.equal(shadow.type, 'compaction/prune')
  assert.deepEqual(shadow.data.shadowedSeqs, [big])
  assert.equal(replacement.data.callId, session.log[big].data.callId)
  assert.ok(Object.isFrozen(replacement.data.message.content[0]))
  assert.ok(session.text(big).includes(SHORTENED))
  assert.equal(session.log[big].data.message.content[0].text, lines('log', 300))
  assert.deepEqual(prune(session), [])
})

test('skills, memory, pages, errors and images stay whole', () => {
  const { session, prune } = setup()
  session.user('开始')
  const kept = [
    session.tool('skill', lines('skill', 300)),
    session.tool('recall', lines('memory', 300)),
    session.tool('browser_tab_observe', lines('page', 300)),
    session.tool('bash', lines('err', 300), { isError: true }),
    session.tool('read', [{ type: 'text', text: lines('img', 300) }, { type: 'image', data: 'x', mimeType: 'image/png' }]),
  ]
  const shortened = session.tool('mcp__qiao__list_documents', lines('doc', 300))
  session.reply('好了')
  session.tick(COLD_MS + 1)
  session.user('下一件事')
  assert.deepEqual(prune(session).map(item => item.seq), [shortened])
  for (const seq of kept) assert.ok(!session.log[session.surface.nodes.find(at => session.log[at].data?.callId === session.log[seq].data.callId && session.log[at].type === 'tool/result')].data.message.content[0].text.includes(SHORTENED))
})

// A turn cut off at the output limit goes on in another turn on the same trigger
// (qiao/cutoff.js), through the built bundle. Found in the bot lab (2026-11-02): a Bot
// asked for a plan was cut off in its first long write; its one line before the cut went
// to the Main Bot as the answer, which told the user the files were on their way.
//
//   vendor/dsh/node --test scripts/qiao-bot/cutoff.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

// Chief in its own chat 'a'; Writer, the admin of group 'r1', speaks there from 'gb'.
const seed = () => ({
  version: 1,
  mainBotIds: ['a'],
  bots: {
    a: { id: 'a', name: 'Chief', role: 'Boss', sessionId: 'a', createdAt: 1 },
    b: { id: 'b', name: 'Writer', role: 'Write', sessionId: 'b', createdAt: 2 },
  },
  rooms: { r1: { id: 'r1', name: 'Ops', members: ['a', 'b'], mode: 'admin', admin: 'b', named: true, sessions: { b: 'gb' }, log: [], seq: 0, seen: {} } },
  agents: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
  prefs: {},
  revision: 0,
})

async function start(t) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-cutoff-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(seed()))
  const ctx = fakeContext()
  const agents = new Map()
  const agentOf = (sessionId) => {
    if (!agents.has(sessionId)) {
      const calls = []
      const inbox = { nextStep: [], nextTurn: [], remove: () => false }
      const keep = (message) => { calls.push(message) }
      agents.set(sessionId, { session: { id: sessionId }, calls, inbox, followup: keep, steer: keep, cancel() {} })
    }
    return agents.get(sessionId)
  }
  Object.assign(ctx, {
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: {
      create: async () => ({ sessionId: 's1' }),
      resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }),
      selectModel: async () => {},
      inspect: async () => ({ events: [] }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  plugin.apply(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false })
  let seq = 0
  const emit = (id, type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener({ id }, { type, seq: ++seq, time: Date.now(), data })
    }
  }
  const tool = (name, args, sessionId, exec = {}) => ctx.registeredTools.get(name).execute(args, { agent: { id: sessionId }, ...exec })
  await tool('list_bots', {}, 'a')
  t.after(async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  return { ctx, agentOf, emit, tool }
}

const settle = async (check) => {
  const until = Date.now() + 3000
  while (!check() && Date.now() < until) await new Promise(resolve => setImmediate(resolve))
  assert.ok(check(), 'condition not reached')
}
const text = message => message.content.map(block => block.text ?? '').join('\n')
const run = (host, sessionId, turn, message) => {
  host.emit(sessionId, 'turn/start', { turn })
  host.emit(sessionId, 'user/message', { content: message.content, source: message.source })
}
const say = (host, sessionId, words) => host.emit(sessionId, 'assistant/message', { message: { content: [{ type: 'text', text: words }] } })

test('a request cut off at the output limit goes on under the same exchange; the asker hears only the real answer', async (t) => {
  const host = await start(t)
  await host.tool('message_bot', { to: 'Writer', message: '写运营方案和首批笔记，做成两个文件' }, 'a')
  const request = host.agentOf('b').calls[0]
  run(host, 'b', 1, request)
  say(host, 'b', '我先核对一下日期和工作目录，然后开始写两份文件。')
  host.emit('b', 'turn/end', { turn: 1, reason: { kind: 'max-tokens' } })

  await settle(() => host.agentOf('b').calls.length === 2)
  const again = host.agentOf('b').calls[1]
  assert.deepEqual([again.source.role, again.source.retried, again.source.exchangeId], ['request', true, request.source.exchangeId])
  assert.match(text(again), /^\[Your last reply was cut off at the output limit\]\nYour last reply hit the output limit and was cut off/)
  assert.match(text(again), /Write long content in parts/)
  // Nothing of the cut turn went to the asker.
  assert.equal(host.agentOf('a').calls.length, 0)

  run(host, 'b', 2, again)
  say(host, 'b', '两个文件都写好了：运营方案.md、首批笔记.md。')
  host.emit('b', 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  await settle(() => host.agentOf('a').calls.length === 1)
  const reply = host.agentOf('a').calls[0]
  assert.deepEqual([reply.source.role, reply.source.replyTo], ['reply', request.source.exchangeId])
  assert.match(text(reply), /两个文件都写好了/)
  assert.doesNotMatch(text(reply), /我先核对一下日期/)
})

test('a group turn cut off goes on in the same round slot', async (t) => {
  const host = await start(t)
  let result
  const stop = new AbortController()
  t.after(() => stop.abort())
  void host.tool('group_relay', {}, 'r1', { callId: 'c1', signal: stop.signal }).then((value) => { result = JSON.parse(value) })
  await settle(() => host.agentOf('gb').calls.length === 1)
  run(host, 'gb', 1, host.agentOf('gb').calls[0])
  say(host, 'gb', '我来整理排期。')
  host.emit('gb', 'turn/end', { turn: 1, reason: { kind: 'max-tokens' } })
  await settle(() => host.agentOf('gb').calls.length === 2)
  const again = host.agentOf('gb').calls[1]
  assert.deepEqual([again.source.role, again.source.retried, again.source.exchangeId], ['room', true, host.agentOf('gb').calls[0].source.exchangeId])
  assert.match(text(again), /^\[Group chat "Ops" · your last reply was cut off\]/)
  assert.equal(result, undefined, 'the round still waits')

  run(host, 'gb', 2, again)
  say(host, 'gb', '排期表放在 排期.md 了。')
  host.emit('gb', 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  await settle(() => result !== undefined)
  assert.match(result.replies.map(item => item.text).join('\n'), /排期表放在 排期\.md 了/)
})

test('in its own chat a cut turn goes on; after two retries the asker hears the work is not done', async (t) => {
  const host = await start(t)
  run(host, 'b', 1, { content: [{ type: 'text', text: '把方案写出来' }], source: { kind: 'user' } })
  say(host, 'b', '好，开始写。')
  host.emit('b', 'turn/end', { turn: 1, reason: { kind: 'max-tokens' } })
  await settle(() => host.agentOf('b').calls.length === 1)
  assert.deepEqual([host.agentOf('b').calls[0].source.role, host.agentOf('b').calls[0].source.retried], ['retry', true])

  // It finishes: the count starts over.
  run(host, 'b', 2, host.agentOf('b').calls[0])
  say(host, 'b', '写完了。')
  host.emit('b', 'turn/end', { turn: 2, reason: { kind: 'completed' } })

  // A Bot's request cut three times: two more turns, then its text goes up.
  await host.tool('message_bot', { to: 'Writer', message: '再写一版' }, 'a')
  let message = host.agentOf('b').calls[1]
  for (let turn = 3; turn <= 5; turn += 1) {
    run(host, 'b', turn, message)
    say(host, 'b', `第 ${turn} 轮写到一半。`)
    host.emit('b', 'turn/end', { turn, reason: { kind: 'max-tokens' } })
    if (turn < 5) {
      await settle(() => host.agentOf('b').calls.length === turn)
      message = host.agentOf('b').calls.at(-1)
    }
  }
  await settle(() => host.agentOf('a').calls.length === 1)
  // The asker hears the work is not done, not the half line as an answer.
  assert.match(text(host.agentOf('a').calls[0]), /Writer could not finish: its replies were cut off at the output limit 3 times in a row, so the work is not done and nothing more is coming\. What it wrote last: "第 5 轮写到一半。"/)
  assert.equal(host.agentOf('b').calls.length, 4, 'no third retry')
})

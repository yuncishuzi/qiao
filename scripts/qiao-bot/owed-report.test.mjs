// The report the Main Bot owes in its own chat when work it posted to a group is done
// (qiao/owed-report.js). 2026-11-09: the user said "现在发版吧" in 小巧's chat, the group
// released 0.1.34, the user had read the group, and all 小巧 wrote back was "[无待办]".
//
//   vendor/dsh/node --test scripts/qiao-bot/owed-report.test.mjs
import { PLUGIN } from './source.mjs'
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
  const home = mkdtempSync(join(tmpdir(), 'qiao-owed-report-'))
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

const owed = await import(pathToFileURL(join(DIST, 'qiao', 'owed-report.js')).href)

const progress = (note, extra = {}) => ({
  content: [{ type: 'text', text: `[Group chat "Ops" · done with the work you posted]\n"Ops" is done with the work you posted 10 minutes ago.` }],
  source: { kind: 'bot', role: 'progress', roomId: 'r1', note, ...extra },
})

test('a bracketed "nothing" is a placeholder; a real line is not', () => {
  for (const said of ['[无待办]', '[PASS]', '【无】', '（无需回复）', ' [ no action ] ', '[None]', '[暂无]', '（无需回复，已答。）', '[none, done]']) assert.equal(owed.quietPlaceholder(said), true, said)
  for (const said of ['0.1.34 发好了', '[无待办] 0.1.34 已发布', '[完成]', '无待办', '[见群里]', '']) assert.equal(owed.quietPlaceholder(said), false, said)
})

test('only a done note for posted work owes a report, and only once', () => {
  assert.equal(owed.owesReport({ role: 'progress', note: 'done-read' }, '[无待办]'), true)
  assert.equal(owed.owesReport({ role: 'progress', note: 'done' }, ''), true)
  assert.equal(owed.owesReport({ role: 'progress', note: 'done-read' }, '0.1.34 已发布，7 项自检全过。'), false)
  assert.equal(owed.owesReport({ role: 'progress', note: 'waiting' }, ''), false)
  assert.equal(owed.owesReport({ role: 'progress' }, ''), false, 'a check-in while it runs may stay quiet')
  assert.equal(owed.owesReport({ role: 'report' }, ''), false)
  assert.equal(owed.owesReport({ role: 'progress', note: 'done-read', retried: true }, '[PASS]'), false)
})

test('a done-read turn that wrote only "[无待办]" gets one more turn asking for the report; a report ends it', async (t) => {
  const host = await start(t)
  run(host, 'a', 1, progress('done-read'))
  say(host, 'a', '[无待办]')
  host.emit('a', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await settle(() => host.agentOf('a').calls.length === 1)
  const again = host.agentOf('a').calls[0]
  assert.deepEqual([again.source.role, again.source.retried], ['retry', true])
  assert.match(text(again), /They are waiting here for your word, even if they read the group/)

  // The asked-for turn writes nothing again: no third turn.
  run(host, 'a', 2, again)
  say(host, 'a', '[PASS]')
  host.emit('a', 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(host.agentOf('a').calls.length, 1)
})

test('a done turn that reports, a stopped one, or a check-in gets no extra turn', async (t) => {
  const host = await start(t)
  run(host, 'a', 1, progress('done-read'))
  say(host, 'a', '0.1.34 发好了，7 项自检全过。')
  host.emit('a', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  run(host, 'a', 2, progress('done'))
  host.emit('a', 'turn/end', { turn: 2, reason: { kind: 'aborted' } })
  run(host, 'a', 3, progress(undefined))
  host.emit('a', 'turn/end', { turn: 3, reason: { kind: 'completed' } })
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(host.agentOf('a').calls.length, 0)
})

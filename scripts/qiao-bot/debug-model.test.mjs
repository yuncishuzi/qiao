// The dev-only 「调试剧本」 (provider qiao-debug) kept apart from a Bot's real work
// (internal/app/plugins/qiao-bot/qiao/debug-model.js): a part that ran on it is marked from the
// model selection on; leaving the debug model moves the part on clean (no note, no latest
// messages); what other modules read leaves the debug stretch out; remember in a debug turn
// never writes the user memory and what it wrote goes when the Bot leaves.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../../internal/app/plugins/qiao-bot/index.js'
import { DEBUG_PROVIDER, isDebugRef } from '../../internal/app/plugins/qiao-bot/qiao/debug-model.js'
import { fakeContext } from './fake-ctx.js'

const DEBUG = 'qiao-debug/script'
const REAL = 'deepseek/v4'

function team({ model = DEBUG } = {}) {
  return {
    version: 1,
    mainBotIds: ['a'],
    workspaceId: 'w1',
    bots: {
      a: { id: 'a', name: '小巧', role: 'Boss', sessionId: 'a', createdAt: 1, model: REAL, appliedModel: REAL },
      b: { id: 'b', name: 'Writer', role: 'Write', sessionId: 'b', createdAt: 2, model, appliedModel: model },
    },
    rooms: {},
    agents: {},
    exchanges: [],
    exchangeTurns: {},
    questions: {},
    prefs: {},
    revision: 0,
  }
}

const said = (seq, text, kind = 'user') => ({ seq, time: 1000 + seq, type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind } } })
const answered = (seq, text) => ({ seq, time: 1000 + seq, type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })

async function start({ model = DEBUG } = {}) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'qiao-debug-model-')))
  const home = join(root, 'dsh', 'bot')
  const folder = join(home, 'workspace')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(home, 'state.json'), JSON.stringify(team({ model })))

  const ctx = fakeContext()
  const warnings = []
  ctx.logger = { warn: (...args) => warnings.push(args.map(String).join(' ')), info() {} }
  // Each Session's log, oldest first.
  const logs = new Map()
  const created = []
  const archived = []
  const selected = []
  const agents = new Map()
  const agentOf = (sessionId) => {
    if (!agents.has(sessionId)) {
      const calls = []
      const nextStep = []
      const nextTurn = []
      agents.set(sessionId, {
        id: sessionId,
        session: { id: sessionId, get seq() { return (logs.get(sessionId)?.at(-1)?.seq ?? 0) + 1 }, header: { cwd: folder }, requestHeader: () => undefined, deriveMessages: () => [] },
        calls,
        status: 'idle',
        followup(message) { calls.push(['followup', message]) },
        steer(message) { calls.push(['steer', message]) },
        inject(message) { calls.push(['inject', message]) },
        send(message, target) { (target === 'next-turn' ? nextTurn : nextStep).push(message) },
        cancel() {},
        async whenIdle() {},
        async runMaintenance(fn) { return fn(AbortSignal.timeout(60_000)) },
        inbox: {
          nextStep,
          nextTurn,
          prepend(target, message) { (target === 'next-turn' ? nextTurn : nextStep).unshift(message) },
          append(target, message) { (target === 'next-turn' ? nextTurn : nextStep).push(message) },
          remove(id) {
            for (const list of [nextStep, nextTurn]) {
              const at = list.findIndex(message => message.id === id)
              if (at !== -1) { list.splice(at, 1); return true }
            }
            return false
          },
        },
      })
    }
    return agents.get(sessionId)
  }
  const providers = { 'qiao-debug': [{ id: 'script' }], deepseek: [{ id: 'v4' }] }
  Object.assign(ctx, {
    llm: {
      listProviders: () => Object.keys(providers).map(id => ({ id })),
      listModels: async id => providers[id] ?? [],
      resolveModelInfo: async () => ({}),
      // A note would be written through here; a clean move never asks for one.
      stream() { throw new Error('no model call expected') },
    },
    workspaceRegistry: {
      get: () => undefined,
      list: () => [{ id: 'w1', path: folder }],
      resolveByPath: async () => undefined,
      create: async path => ({ id: 'w-new', path }),
      archiveSession: async (sessionId) => { archived.push(sessionId) },
    },
    sessionController: {
      create: async (options) => {
        const sessionId = `s${created.length + 1}`
        created.push(options)
        return { sessionId }
      },
      resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }),
      selectModel: async (selection) => { selected.push(selection) },
      page: async ({ address }) => ({ records: (logs.get(address.sessionId) ?? []).map(event => ({ event })), hasMore: false }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const rt = createRuntime(ctx, { home })
  const tool = (name, args, sessionId) => ctx.registeredTools.get(name).execute(args, { agent: agentOf(sessionId), name, callId: 'c1' })
  const preStep = (sessionId, messages = [], step = 1) => ctx.listeners.get('agent/pre-step').find(listener => String(listener).includes('askSteward'))(
    { agent: agentOf(sessionId), messages, step, signal: AbortSignal.timeout(60_000) }, async () => 'next')
  // Session events as dsh emits them, to every session/event listener.
  const event = (sessionId, value) => {
    logs.set(sessionId, [...(logs.get(sessionId) ?? []), value])
    for (const listener of ctx.listeners.get('session/event') ?? []) listener({ id: sessionId }, value)
  }
  const lines = async (sessionId) => {
    const out = []
    for await (const line of rt.partLines(sessionId, AbortSignal.timeout(5000), { pages: Infinity })) out.push(line.text)
    return out.reverse()
  }
  const memoryText = () => {
    const all = []
    const walk = (dir) => {
      let names = []
      try { names = readdirSync(dir) } catch { return }
      for (const name of names) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (name.endsWith('.md')) all.push(readFileSync(path, 'utf8'))
      }
    }
    walk(join(home, 'memory'))
    return all.join('\n')
  }
  await tool('list_bots', {}, 'a')
  const stop = async () => {
    await ctx.dispose()
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
  return { ctx, rt, home, logs, created, archived, selected, agentOf, tool, preStep, event, lines, memoryText, warnings, stop }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20))
const until = async (check, ms = 3000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('until: the condition did not hold')
    await settle()
  }
}
const text = message => message.content.map(block => block.text ?? '').join('\n')

// A real exchange, then the Bot is put on the debug script and runs a turn on it.
function debugRun(host, sessionId = 'b') {
  host.event(sessionId, said(0, 'real question about the budget'))
  host.event(sessionId, answered(1, 'real answer: 42'))
  host.event(sessionId, { seq: 2, time: 1002, type: 'model/selection', data: { provider: 'qiao-debug', model: 'script' } })
  host.event(sessionId, said(3, '派活'))
  host.event(sessionId, { seq: 4, time: 1004, type: 'turn/start', data: {} })
  host.event(sessionId, answered(5, 'scripted reply from the debug script'))
}

test('the provider id lives in one place and only its refs count', () => {
  assert.equal(DEBUG_PROVIDER, 'qiao-debug')
  assert.equal(isDebugRef(DEBUG), true)
  assert.equal(isDebugRef({ provider: 'qiao-debug', model: 'script' }), true)
  assert.equal(isDebugRef('qiao-debugger/x'), false)
  assert.equal(isDebugRef(REAL), false)
  assert.equal(isDebugRef(undefined), false)
})

test('a part that ran on the debug script is marked from its selection, and readers leave that stretch out', async (t) => {
  const host = await start()
  t.after(host.stop)
  debugRun(host)
  assert.equal(host.rt.state.qiaoDebugParts.b.from, 2)
  assert.equal(host.rt.qiaoDebugEvent('b', 1), false)
  assert.equal(host.rt.qiaoDebugEvent('b', 3), true)
  assert.equal(host.rt.qiaoBotOnDebug('b'), true)
  assert.deepEqual(await host.lines('b'), ['User: real question about the budget', 'You: real answer: 42'])
  // read_own_chat's index and search.
  const found = await host.rt.searchOwnChat('b', 'scripted')
  assert.deepEqual(found.lines, [])
  const real = await host.rt.searchOwnChat('b', 'budget')
  assert.equal(real.lines.length, 1)
  assert.match(real.lines[0], /real question about the budget/)
  // The Main Bot on a real model is not marked.
  host.event('a', { seq: 0, time: 1000, type: 'turn/start', data: {} })
  assert.equal(host.rt.state.qiaoDebugParts.a, undefined)
})

test('leaving the debug model moves the part on clean: no note, no latest messages, waiting input carried', async (t) => {
  const host = await start()
  t.after(host.stop)
  debugRun(host)
  const waiting = { id: 'w1', role: 'user', content: [{ type: 'text', text: 'a message that waited' }], source: { kind: 'user', exchangeId: 'e-wait' } }
  host.agentOf('b').inbox.nextTurn.push(waiting)
  const bot = host.rt.botOf('b')
  bot.model = REAL
  await host.rt.applyModel(bot)
  await until(() => host.archived.includes('b'))
  assert.equal(bot.sessionId, 's1')
  assert.equal(bot.appliedModel, REAL)
  const segment = bot.segments.at(-1)
  assert.equal(segment.sessionId, 'b')
  assert.equal(segment.fallback, 'debug')
  assert.equal(segment.note, undefined)
  const fresh = host.agentOf('s1')
  const handoff = text(fresh.calls.find(([kind, message]) => kind === 'followup' && message.source?.handoff === true)[1])
  assert.match(handoff, /developer test on Qiao's debug script/)
  assert.match(handoff, /## Latest messages \(oldest first\)\n\(none\)/)
  assert.doesNotMatch(handoff, /real answer|scripted reply|派活/)
  assert.match(handoff, /Nothing needs an answer now/)
  // The input that waited goes on in the fresh part.
  assert.ok(fresh.calls.some(([kind, message]) => kind === 'followup' && text(message) === 'a message that waited'))
  assert.equal(host.agentOf('b').inbox.nextTurn.length, 0)
  assert.ok(host.selected.some(selection => selection.sessionId === 's1' && selection.provider === 'deepseek'))
  // read_own_chat's part note for the debug part.
  assert.match(host.rt.noteText(host.rt.partsOf('b')[0]), /developer test/)
  // The fresh part is not marked; a turn there is real.
  host.event('s1', { seq: 0, time: 2000, type: 'turn/start', data: {} })
  assert.equal(host.rt.qiaoDebugSession('s1'), false)
})

test('a part still marked at the first step of a turn on a real model moves on clean then', async (t) => {
  const host = await start()
  t.after(host.stop)
  debugRun(host)
  // The model changed without the move (a restart in between).
  const bot = host.rt.botOf('b')
  bot.model = REAL
  bot.appliedModel = REAL
  const message = { id: 'm1', role: 'user', content: [{ type: 'text', text: 'first real message' }], source: { kind: 'user', exchangeId: 'e1' } }
  assert.deepEqual(await host.preStep('b', [message]), { kind: 'reject' })
  await until(() => host.archived.includes('b'))
  const fresh = host.agentOf('s1')
  const handoff = text(fresh.calls.find(([kind, msg]) => kind === 'followup' && msg.source?.handoff === true)[1])
  assert.doesNotMatch(handoff, /real answer|scripted reply/)
  assert.ok(fresh.calls.some(([kind, msg]) => kind === 'followup' && text(msg) === 'first real message'))
})

test('remember in a debug turn writes no user memory and replaces nothing; what it added goes when the Bot leaves', async (t) => {
  const host = await start()
  t.after(host.stop)
  debugRun(host)
  await assert.rejects(host.tool('remember', { text: 'the user likes tea', scope: 'user' }, 'b'), /debug script/)
  await host.tool('remember', { text: 'a real fact kept before', scope: 'own' }, 'a')
  await assert.rejects(host.tool('remember', { text: 'changed', replace: 'a real fact', scope: 'own' }, 'b'), /only adds entries/)
  const saved = await host.tool('remember', { text: '调试剧本的测试记忆：只用来看样子', scope: 'own' }, 'b')
  assert.match(saved, /Saved to your memory/)
  assert.deepEqual(host.rt.state.qiaoDebugMemory.map(entry => [entry.botId, entry.scope, entry.text]), [['b', 'bot:b', '调试剧本的测试记忆：只用来看样子']])
  assert.match(host.memoryText(), /调试剧本的测试记忆/)
  const bot = host.rt.botOf('b')
  bot.model = REAL
  await host.rt.applyModel(bot)
  await until(() => host.rt.state.qiaoDebugMemory.length === 0)
  assert.doesNotMatch(host.memoryText(), /调试剧本的测试记忆/)
  assert.match(host.memoryText(), /a real fact kept before/)
})

test('without the debug model nothing changes', async (t) => {
  const host = await start({ model: REAL })
  t.after(host.stop)
  host.event('b', said(0, 'hello'))
  host.event('b', { seq: 1, time: 1001, type: 'turn/start', data: {} })
  assert.equal(host.rt.qiaoDebugSession('b'), false)
  await host.tool('remember', { text: 'an own fact', scope: 'own' }, 'b')
  assert.equal(host.rt.state.qiaoDebugMemory, undefined)
  assert.equal(await host.preStep('b', []), 'next')
  const bot = host.rt.botOf('b')
  bot.model = 'qiao-debug/script'
  await host.rt.applyModel(bot)
  bot.model = REAL
  await host.rt.applyModel(bot)
  await settle()
  assert.equal(host.created.length, 0)
  assert.deepEqual(await host.lines('b'), ['User: hello'])
})

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../../../internal/app/plugins/qiao-bot/index.js'
import { fakeContext } from '../fake-ctx.js'

// Some routes (OpenCode Go among them) turn down every model request that names no
// Session. Qiao's own requests name the Session they serve, and the hooks that act
// on a Session's own rounds still leave them alone.

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '帮你安排、分派任务', model: 'deepseek/v4', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: 'Writer', role: 'Writing', model: 'deepseek/v4', instructions: '', createdAt: 2 },
    b3: { id: 'b3', sessionId: 'b3', name: 'Coder', role: 'Code', model: 'deepseek/v4', instructions: '', createdAt: 3 },
  },
  rooms: {
    r1: { id: 'r1', name: 'Launch', named: true, members: ['b2', 'b3'], admin: 'b3', mode: 'everyone', notice: '', sessions: { b3: 'g3' }, seq: 0, log: [] },
  },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

const MISSING = '400: {"type":"MissingSessionID","message":"Request is missing x-opencode-session"}'
const attachment = { attachmentId: `sha256:${'a'.repeat(64)}`, name: 'triangle.png' }
const userText = text => ({ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] })

async function drain(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

// `ctx.llm.stream` runs the plugin's `llm/stream` listeners in order, as DSH does,
// and then a route that turns down a request without a Session. `respond` gives the
// text of each answer the route lets through.
function start(config = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-session-identity-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const bench = { tokens: 0, compacted: 0, condensedNow: 0, regions: [], nodes: undefined, respond: () => '', requests: [], fails: false }
  const compaction = {
    summarize() {},
    async compactIfNeeded() {
      bench.compacted += 1
      if (bench.fails) return null
      bench.tokens = 100
      return {}
    },
    async compactNow(_agent, signal) {
      bench.condensedNow += 1
      // A summary that takes long: it ends only when its signal does.
      if (bench.hang) {
        try {
          await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
        } finally {
          bench.stopped = (bench.stopped ?? 0) + 1
        }
      }
    },
    async compactRegion(start, end) {
      bench.regions.push([start, end])
      bench.tokens = bench.afterRegion ?? 100
      return {}
    },
  }
  const ctx = fakeContext({ services: { compaction, tokenMeter: { measure: () => ({ totalTokens: bench.tokens, ...(bench.nodes ? { nodes: bench.nodes } : {}) }) } } })
  async function* route(options) {
    bench.requests.push(options)
    if (options.sessionId === undefined) {
      yield { type: 'finish', reason: { kind: 'error', failure: { message: MISSING } } }
      return
    }
    yield { type: 'text-delta', index: 0, text: bench.respond(options) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'v4' }, { id: 'vision', inputModalities: ['text', 'image'] }],
      resolveModelInfo: async (_provider, model) => ({
        inputModalities: model === 'vision' ? ['text', 'image'] : ['text'],
        context: { contextWindow: 100_000 },
        defaultMaxTokens: 8_000,
        reasoning: { efforts: [{ id: 'off' }, { id: 'high' }] },
      }),
      stream(options) {
        const chain = ctx.listeners.get('llm/stream') ?? []
        const run = index => (index < chain.length ? chain[index](options, () => run(index + 1)) : route(options))
        return run(0)
      },
    },
    sessionController: {
      resolveAgent: async sessionId => ({ agent: { id: sessionId, session: { id: sessionId, seq: 2 } } }),
      selectModel: async () => {},
      page: async () => ({
        records: [
          { event: { seq: 0, time: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep working on the report' }] } } },
          { event: { seq: 1, time: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Working on it.' }] } } } },
        ],
        hasMore: false,
      }),
    },
    sessions: { messageProjections: [] },
    workspaceRegistry: { archiveSession: async () => {} },
  })
  const rt = createRuntime(ctx, { home, ...config })
  const hook = pattern => ctx.listeners.get('llm/stream').find(listener => pattern.test(String(listener)))
  const stop = async () => {
    await ctx.dispose()
    // A reading is cached on disk in the background.
    if (bench.requests.some(request => request.model === 'vision' && request.sessionId !== undefined)) {
      for (let tries = 0; tries < 100 && !existsSync(join(home, 'ocr.json')); tries += 1) await new Promise(resolve => setTimeout(resolve, 10))
    }
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { ctx, rt, bench, hook, stop }
}

for (const sessionId of ['b2', 'g3']) {
  test(`the context steward names the Session it decides for (${sessionId}), and the part is condensed in place`, async (t) => {
    const { ctx, bench, stop } = start()
    t.after(stop)
    bench.tokens = 95_000
    bench.respond = () => '{"action":"compact"}'
    const session = { id: sessionId, seq: 2, requestHeader: () => ({ config: { provider: 'deepseek', model: 'v4' } }), deriveMessages: () => [], toolHistory: () => [] }
    const preStep = ctx.listeners.get('agent/pre-step').find(listener => /adoptCompaction/.test(String(listener)))
    const next = { kind: 'continue' }
    const result = await preStep({ agent: { id: sessionId, session }, messages: [], step: 2, signal: new AbortController().signal }, () => next)
    assert.equal(result, next)
    assert.equal(bench.compacted, 1)
    assert.deepEqual(bench.requests.map(request => [request.sessionId, request.purpose]), [[sessionId, 'compaction']])
  })
}

// With a check line of 20,000 the turn line is 30,000, far below the hard line of this
// 100,000-token window.
test('a turn of many steps past the turn line is condensed between two steps, and nobody is asked', async (t) => {
  const { ctx, bench, stop } = start({ checkCap: 20_000 })
  t.after(stop)
  const session = { id: 'b2', seq: 2, requestHeader: () => ({ config: { provider: 'deepseek', model: 'v4' } }), deriveMessages: () => [], toolHistory: () => [] }
  const preStep = ctx.listeners.get('agent/pre-step').find(listener => /adoptCompaction/.test(String(listener)))
  const next = { kind: 'continue' }
  const step = number => preStep({ agent: { id: 'b2', session }, messages: [], step: number, signal: new AbortController().signal }, () => next)

  // Below the turn line nothing happens, and a turn's first step is left to the check
  // at the end of the turn before it.
  bench.tokens = 29_000
  assert.equal(await step(2), next)
  bench.tokens = 40_000
  assert.equal(await step(1), next)
  assert.equal(bench.compacted, 0)

  assert.equal(await step(2), next)
  assert.equal(bench.compacted, 1)
  assert.equal(bench.tokens, 100)
  assert.deepEqual(bench.requests, [], 'the steward is not asked in the middle of a turn')
})

test('a part that cannot be condensed between two steps is left alone until it has grown again', async (t) => {
  const { ctx, bench, stop } = start({ checkCap: 20_000 })
  t.after(stop)
  bench.fails = true
  const session = { id: 'b2', seq: 2, requestHeader: () => ({ config: { provider: 'deepseek', model: 'v4' } }), deriveMessages: () => [], toolHistory: () => [] }
  const preStep = ctx.listeners.get('agent/pre-step').find(listener => /adoptCompaction/.test(String(listener)))
  const next = { kind: 'continue' }
  const step = number => preStep({ agent: { id: 'b2', session }, messages: [], step: number, signal: new AbortController().signal }, () => next)

  bench.tokens = 40_000
  assert.equal(await step(2), next)
  assert.equal(bench.compacted, 1)
  bench.tokens = 42_000
  assert.equal(await step(3), next)
  assert.equal(bench.compacted, 1, 'not tried again at every step')
  // A quarter of the check line later it is.
  bench.tokens = 45_000
  assert.equal(await step(4), next)
  assert.equal(bench.compacted, 2)
  assert.deepEqual(bench.requests, [])
})

// Qiao (2026-11-16): a session of a system prompt, the user's request and `steps` tool
// steps (an assistant call, then its result), each node `each` tokens.
function stepsSession(id, steps, each) {
  const events = [
    { seq: 0, type: 'system/message', data: {} },
    { seq: 1, type: 'user/message', data: {} },
  ]
  for (let index = 0; index < steps; index += 1) {
    events.push({ seq: events.length, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: `step ${index}` }, { type: 'tool-call', id: `c${index}` }] } } })
    events.push({ seq: events.length, type: 'tool/result', data: {} })
  }
  const session = {
    id, seq: events.length,
    surface: { nodes: events.map(event => event.seq), replaceGeneration: 0 },
    eventAt: seq => events[seq],
    requestHeader: () => ({ config: { provider: 'deepseek', model: 'v4' } }), deriveMessages: () => [], toolHistory: () => [],
  }
  return { session, nodes: events.map(event => ({ seq: event.seq, tokens: each })) }
}

test('a condense between two steps keeps the latest steps word for word and condenses only the older ones', async (t) => {
  const { ctx, bench, stop } = start({ checkCap: 20_000 })
  t.after(stop)
  // Keep budget: 35% of the 20,000 check line, 7,000 tokens, so the last call and its
  // result (2 × 5,000) stay; the cut falls before that call, not between it and its result.
  const { session, nodes } = stepsSession('b2', 4, 5_000)
  bench.nodes = nodes
  bench.tokens = 40_000
  const preStep = ctx.listeners.get('agent/pre-step').find(listener => /adoptCompaction/.test(String(listener)))
  const next = { kind: 'continue' }
  assert.equal(await preStep({ agent: { id: 'b2', session }, messages: [], step: 5, signal: new AbortController().signal }, () => next), next)
  assert.deepEqual(bench.regions, [[1, 7]])
  assert.equal(bench.compacted, 0, 'the overflow path, which keeps only the last step, is not used')
})

test('a condense between two steps that keeps the latest steps but stays at the check line condenses all but the last step', async (t) => {
  const { ctx, bench, stop } = start({ checkCap: 20_000 })
  t.after(stop)
  const { session, nodes } = stepsSession('b2', 4, 5_000)
  bench.nodes = nodes
  bench.tokens = 40_000
  bench.afterRegion = 25_000
  const preStep = ctx.listeners.get('agent/pre-step').find(listener => /adoptCompaction/.test(String(listener)))
  const next = { kind: 'continue' }
  assert.equal(await preStep({ agent: { id: 'b2', session }, messages: [], step: 5, signal: new AbortController().signal }, () => next), next)
  assert.equal(bench.regions.length, 1)
  assert.equal(bench.compacted, 1)
  assert.equal(bench.tokens, 100)
})

// Qiao (2026-11-15): a part left idle is condensed while the cache is warm, once nothing
// has happened since its turn ended.
test('a part left idle below the check line is condensed while the cache is warm, only if nothing happened since', async (t) => {
  const { ctx, bench, stop } = start({ checkCap: 80_000, idleCondenseMs: 20, idleCondenseMin: 30_000 })
  t.after(stop)
  const session = { id: 'b2', seq: 2, requestHeader: () => ({ config: { provider: 'deepseek', model: 'v4' } }), deriveMessages: () => [], toolHistory: () => [] }
  const status = ctx.listeners.get('agent/status').find(listener => /checkContext/.test(String(listener)))
  const agent = { id: 'b2', session }
  const idle = () => status({ agent, status: 'idle' })
  const wait = () => new Promise(resolve => setTimeout(resolve, 80))
  // The turn that just ended went through its steps, which adopt the Session's compaction.
  const preStep = ctx.listeners.get('agent/pre-step').find(listener => /adoptCompaction/.test(String(listener)))
  await preStep({ agent, messages: [], step: 1, signal: new AbortController().signal }, () => ({ kind: 'continue' }))

  bench.tokens = 50_000
  idle()
  await wait()
  assert.equal(bench.condensedNow, 1)
  assert.deepEqual(bench.requests, [], 'the steward is not asked')

  // A new turn came in meanwhile: left alone.
  idle()
  session.seq = 3
  await wait()
  assert.equal(bench.condensedNow, 1)

  // Too small to be worth a call.
  bench.tokens = 20_000
  idle()
  await wait()
  assert.equal(bench.condensedNow, 1)
})

// Preview 12-16: Qiao's idle condensing held a message the user wrote for 88 s (DSH waits for maintenance).
test('idle condensing gives way when a person writes; a Bot\'s reply waits for it', async (t) => {
  const { ctx, bench, stop } = start({ checkCap: 80_000, idleCondenseMs: 20, idleCondenseMin: 30_000 })
  t.after(stop)
  const session = { id: 'b2', seq: 2, requestHeader: () => ({ config: { provider: 'deepseek', model: 'v4' } }), deriveMessages: () => [], toolHistory: () => [] }
  const status = ctx.listeners.get('agent/status').find(listener => /checkContext/.test(String(listener)))
  const agent = { id: 'b2', session }
  const preStep = ctx.listeners.get('agent/pre-step').find(listener => /adoptCompaction/.test(String(listener)))
  await preStep({ agent, messages: [], step: 1, signal: new AbortController().signal }, () => ({ kind: 'continue' }))
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const spliced = source => {
    for (const listener of ctx.listeners.get('session/event') ?? []) listener(session, { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [{ role: 'user', source, content: [{ type: 'text', text: 'hi' }] }] } })
  }
  bench.tokens = 50_000
  bench.hang = true
  const warned = []
  const warn = ctx.logger.warn
  ctx.logger.warn = (...args) => { warned.push(args.join(' ')); return warn?.(...args) }
  status({ agent, status: 'idle' })
  await wait(60)
  assert.equal(bench.condensedNow, 1, 'condensing')
  spliced({ kind: 'bot', role: 'reply', senderName: 'Writer' })
  await wait(20)
  assert.equal(bench.stopped, undefined, 'a Bot\'s reply waits')
  const before = warned.length
  spliced({ kind: 'user', rpcId: 'r1' })
  await wait(20)
  assert.equal(bench.stopped, 1, 'the user\'s message: it gave way')
  assert.equal(warned.slice(before).filter(line => /condensing .* failed/.test(line)).length, 0, 'gave way: no failure')
  // It stopped: a later idle pass may start again.
  bench.hang = false
  session.seq = 2
  status({ agent, status: 'idle' })
  await wait(60)
  assert.equal(bench.condensedNow, 2)
})

test('an image in a Bot chat is read for that chat, and the chat gets the reading', async (t) => {
  const { ctx, bench, stop } = start()
  t.after(stop)
  bench.respond = options => (options.model === 'vision' ? 'A red triangle.' : 'It is a triangle.')
  const message = { role: 'user', source: { kind: 'user' }, content: [{ type: 'image', attachment }, { type: 'text', text: 'What is this?' }] }
  const chunks = await drain(ctx.llm.stream({ provider: 'deepseek', model: 'v4', sessionId: 'b2', messages: [message] }))
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.deepEqual(bench.requests.map(request => [request.model, request.sessionId]), [['vision', 'b2'], ['v4', 'b2']])
  assert.equal(bench.requests[0].messages[0].content[0].type, 'image')
  assert.match(bench.requests[1].messages[0].content[0].text, /A red triangle\./)
})

test('an image in a group is read for the group, and the group still relays its own rounds', async (t) => {
  const { ctx, rt, bench, stop } = start()
  t.after(stop)
  bench.respond = () => 'A red triangle.'
  const [reading] = await rt.imagesForGroup([attachment], 'r1')
  assert.match(reading, /read by vision:\]\nA red triangle\./)
  assert.deepEqual(bench.requests.map(request => [request.model, request.sessionId]), [['vision', 'r1']])

  const chunks = await drain(ctx.llm.stream({ provider: 'deepseek', model: 'v4', sessionId: 'r1', messages: [userText('Discuss the picture')], tools: [{ name: 'group_relay' }] }))
  assert.ok(chunks.some(chunk => chunk.type === 'tool-call-delta' && chunk.name === 'group_relay'))
  assert.equal(bench.requests.length, 1)
})

test('the Session hooks pass Qiao\'s own requests through, and still act on a Session\'s own rounds', async (t) => {
  const { rt, hook, stop } = start()
  t.after(stop)
  await rt.load()
  const own = (sessionId, messages) => ({ provider: 'deepseek', model: 'v4', sessionId, messages: rt.tagUsage([...messages], { sessionId, kind: 'memory' }) })
  const round = (sessionId, messages) => ({ provider: 'deepseek', model: 'v4', sessionId, messages })
  const passed = (async function* () {})()
  const pass = () => passed

  const relay = hook(/relayOrPass/)
  assert.equal(relay(own('r1', [userText('Read this')]), pass), passed)
  assert.ok((await drain(relay({ ...round('r1', [userText('Read this')]), tools: [{ name: 'group_relay' }] }, pass))).some(chunk => chunk.name === 'group_relay'))

  const handoff = [{ role: 'user', source: { kind: 'bot', handoff: true }, content: [{ type: 'text', text: 'Handoff note' }] }]
  const acknowledge = hook(/acknowledge/)
  assert.equal(acknowledge(own('b2', handoff), pass), passed)
  assert.ok((await drain(acknowledge(round('b2', handoff), pass))).some(chunk => chunk.type === 'text-delta'))

  const picture = [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'image', attachment }] }]
  const images = hook(/imagesAsTextOrPass/)
  assert.equal(images(own('b2', picture), pass), passed)
  assert.notEqual(images(round('b2', picture), pass), passed)
})

// Qiao: the one part of DS-Bot #840 that applies here (Qiao registers the team tools
// globally, so the rest of that fix, for tools scoped per Session, does not).
test('a group round without its relay tool says so in the chat instead of going silent', async (t) => {
  const { ctx, stop } = start()
  t.after(stop)
  const hook = pattern => ctx.listeners.get('llm/stream').find(listener => pattern.test(String(listener)))
  const chunks = await drain(hook(/relayOrPass/)({ provider: 'deepseek', model: 'v4', sessionId: 'r1', messages: [userText('Read this')] }, async function* () {}))
  assert.equal(chunks.some(chunk => chunk.name === 'group_relay'), false)
  assert.match(chunks.find(chunk => chunk.type === 'text-delta')?.text ?? '', /could not pass the message on/)
})

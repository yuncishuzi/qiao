// Progress the user hears while work runs long (qiao/progress.js), through the plugin: a
// quiet Bot is asked for a line in a turn the user is behind. Work posted into a group:
// group-work.test.mjs.
//
//   vendor/dsh/node --test scripts/qiao-bot/progress.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)
const MIN = 60_000

function start() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-progress-'))
  const ctx = fakeContext()
  const workspaces = new Map()
  const sent = []
  let sessions = 0
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'deepseek-v4-flash' }],
      resolveModelInfo: async () => ({}),
    },
    workspaceRegistry: {
      get: id => workspaces.get(id),
      resolveByPath: async () => undefined,
      create: async (path) => {
        const workspace = { id: `w${workspaces.size + 1}`, path }
        workspaces.set(workspace.id, workspace)
        return workspace
      },
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: `s${++sessions}` }),
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: message => sent.push({ sessionId, message }), steer: message => sent.push({ sessionId, message }) } }),
      selectModel: async () => {},
      prompt: async () => ({ accepted: true }),
      page: async () => ({ events: [] }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    route = options
    return register(options)
  }
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false })
  const call = async (endpoint, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  const emit = async (sessionId, event) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) await listener({ id: sessionId }, event)
  }
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { call, emit, stop, sent, ctx, rt }
}

// A running turn of a Bot's own chat that began `ago` ms back; `byBot` when a Bot's
// message opened it.
const ownTurn = (rt, botId, ago, { byBot = false, steeredAt } = {}) => {
  const id = rt.chatOf(botId)
  rt.live.set(id, {
    turn: 7, texts: [], shown: 0, since: Date.now() - ago,
    ...(byBot ? { info: { kind: 'bot', role: 'request', exchangeId: randomUUID() } } : {}),
    ...(steeredAt ? { steeredAt } : {}),
  })
  return id
}

test('a Bot quiet for minutes in a turn the user opened is asked for a line, as context only', async (t) => {
  const h = start()
  t.after(h.stop)
  const { call, emit, ctx, rt } = h
  const chief = (await call('state', {})).value.mainBotId
  const id = ownTurn(rt, chief, 4 * MIN)

  // The step hook adds the note to the step's messages under its own source kind.
  const hook = (ctx.listeners.get('agent/pre-step') ?? []).find(listener => String(listener).includes('qiaoNudge'))
  assert.ok(hook, 'a pre-step hook is installed')
  const decision = await hook({ agent: { id, session: { id } }, signal: new AbortController().signal }, async () => ({ kind: 'continue', messages: [] }))
  assert.equal(decision.messages.length, 1)
  const note = decision.messages[0]
  assert.equal(note.source.kind, 'qiao-progress')
  assert.match(note.content[0].text, /^The user has not heard from you for 4 minutes\. Before your next step, tell them in one short line what you are doing now/)

  // Once asked, not again until it has been quiet that long once more.
  const now = Date.now()
  assert.equal(rt.qiaoNudge(id, now + 1000), undefined)
  // A line it writes counts as heard.
  await emit(id, { type: 'assistant/message', time: now + 2 * MIN, data: { message: { content: [{ type: 'text', text: '在跑测试，还剩两项' }, { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{}' }] } } })
  assert.equal(rt.qiaoNudge(id, now + 4 * MIN), undefined)
  assert.match(rt.qiaoNudge(id, now + 5.5 * MIN), /for 4 minutes/)
  // A tool step with no words does not.
  await emit(id, { type: 'assistant/message', time: now + 6 * MIN, data: { message: { content: [{ type: 'tool-call', id: 'c2', name: 'bash', arguments: '{}' }] } } })
  assert.match(rt.qiaoNudge(id, now + 8.6 * MIN), /for 3 minutes/)
})

test('极简模式: a quiet Bot is not asked for a line', async (t) => {
  const h = start()
  t.after(h.stop)
  const { call, rt } = h
  const chief = (await call('state', {})).value.mainBotId
  rt.state.prefs.brief = true
  assert.equal(rt.qiaoNudge(ownTurn(rt, chief, 5 * MIN)), undefined)
  delete rt.state.prefs.brief
  assert.match(rt.qiaoNudge(ownTurn(rt, chief, 5 * MIN)), /for 5 minutes/)
})

test('only the user\'s turns of a Bot\'s own chat are nudged', async (t) => {
  const h = start()
  t.after(h.stop)
  const { call, rt } = h
  const chief = (await call('state', {})).value.mainBotId
  const writer = (await call('create-bot', { name: 'Writer' })).value

  // Another Bot's request: the asker waits for the answer, not the user.
  const asked = ownTurn(rt, writer.id, 10 * MIN, { byBot: true })
  assert.equal(rt.qiaoNudge(asked), undefined)
  // ...until the user writes into it.
  rt.live.get(asked).steeredAt = Date.now() - 5 * MIN
  assert.match(rt.qiaoNudge(asked), /for 5 minutes/)
  // Any Bot's own chat, not only the Main Bot's.
  assert.match(rt.qiaoNudge(ownTurn(rt, chief, 3 * MIN)), /for 3 minutes/)
  // A turn that just began, a Session that is no Bot's chat, and no running turn.
  assert.equal(rt.qiaoNudge(ownTurn(rt, chief, MIN)), undefined)
  rt.live.set('group-session', { turn: 1, since: Date.now() - 10 * MIN })
  assert.equal(rt.qiaoNudge('group-session'), undefined)
  rt.live.set(rt.chatOf(chief), { turn: undefined })
  assert.equal(rt.qiaoNudge(rt.chatOf(chief)), undefined)
})

test('eight looking steps in a row with no word, no work and nothing handed out: asked once to ask the user instead of guessing (preview 12-16)', async (t) => {
  const h = start()
  t.after(h.stop)
  const { call, emit, ctx, rt } = h
  const chief = (await call('state', {})).value.mainBotId
  const id = ownTurn(rt, chief, 0)
  const step = (...names) => emit(id, { type: 'assistant/message', time: Date.now(), data: { message: { content: names.map((name, n) => name.startsWith('「') ? { type: 'text', text: name } : { type: 'tool-call', id: `c${n}`, name, arguments: '{}' }) } } })
  await emit(id, { type: 'turn/start', time: Date.now(), data: { turn: 7 } })
  // A step counts once, however many calls it makes; looking at the knowledge base or a job's output is looking too.
  await step('bash', 'qiao_search', 'read', 'read')
  await step('read_own_chat', 'todo_write')
  await step('search_knowledge')
  await step('job_output')
  await step('list_bots')
  await step('grep', 'glob')
  await step('browser_click')
  await step('read')
  await step('read_group_chat')
  assert.equal(rt.qiaoLookAsk(id), undefined, 'seven looking steps')
  await step('bash')
  const hook = (ctx.listeners.get('agent/pre-step') ?? []).find(listener => String(listener).includes('qiaoLookAsk'))
  const decision = await hook({ agent: { id, session: { id } }, signal: new AbortController().signal }, async () => ({ kind: 'continue', messages: [] }))
  const note = decision.messages.at(-1)
  assert.match(note.content[0].text, /^You have looked around 8 times .* ask the user now/)
  assert.deepEqual(note.source.sections.map(section => section.name), ['qiao-look-ask'], 'its own section: not counted as a progress line')
  assert.equal(rt.qiaoLookAsk(id), undefined, 'once a turn')

  // A word to the user, or the user writing in, starts the count again; doing something (a write, a hand-off) ends it.
  await emit(id, { type: 'turn/start', time: Date.now(), data: { turn: 8 } })
  for (let n = 0; n < 5; n += 1) await step('bash')
  await step('「我先翻一下最近的文件」', 'read')
  await emit(id, { type: 'user/message', time: Date.now(), data: { source: { kind: 'user' }, content: [{ type: 'text', text: '是周会那份' }] } })
  for (let n = 0; n < 7; n += 1) await step('read')
  assert.equal(rt.qiaoLookAsk(id), undefined)
  await step('read', 'write')
  for (let n = 0; n < 9; n += 1) await step('read')
  assert.equal(rt.qiaoLookAsk(id), undefined, 'it did something')

  // Another Bot's request is not the user's turn.
  const writer = (await call('create-bot', { name: 'Writer' })).value
  const asked = rt.chatOf(writer.id)
  await emit(asked, { type: 'turn/start', time: Date.now(), data: { turn: 7 } })
  ownTurn(rt, writer.id, 0, { byBot: true })
  for (let n = 0; n < 9; n += 1) await emit(asked, { type: 'assistant/message', time: Date.now(), data: { message: { content: [{ type: 'tool-call', id: `x${n}`, name: 'read', arguments: '{}' }] } } })
  assert.equal(rt.qiaoLookAsk(asked), undefined)
})

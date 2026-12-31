// The user's messages still waiting in an inbox, for the Bot page (qiao/queued.js),
// through the built bundle.
//
//   vendor/dsh/node --test scripts/qiao-bot/queued.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

test('the first chat page and a group\'s live view list the user\'s messages waiting in the inbox', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-queued-'))
  const ctx = fakeContext()
  const inboxes = new Map()
  let sessions = 0
  Object.assign(ctx, {
    llm: { listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }], listModels: async () => [{ id: 'deepseek-v4-flash' }], resolveModelInfo: async () => ({}) },
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: {
      create: async () => ({ sessionId: `s${++sessions}` }),
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId, seq: 0 }, inbox: inboxes.get(sessionId) ?? { nextStep: [], nextTurn: [] }, followup: () => {}, steer: () => {} } }),
      selectModel: async () => {},
      prompt: async () => ({ accepted: true }),
      page: async () => ({ records: [], events: [] }),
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
  t.after(async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const call = async (endpoint, payload) => (await (await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))).json())
  const user = (id, text, extra = []) => ({ id, role: 'user', source: { kind: 'user', rpcId: id }, content: [{ type: 'text', text }, ...extra] })

  const chief = (await call('state', {})).value.mainBotId
  const writer = (await call('create-bot', { name: 'Writer' })).value
  const room = (await call('create-room', { name: 'R1', members: [chief, writer.id] })).value
  inboxes.set(rt.chatOf(chief), {
    nextStep: [user('m0', '先停一下')],
    nextTurn: [
      user('m1', '再加一项：导出 PDF'),
      { id: 'b1', role: 'user', source: { kind: 'bot', role: 'request' }, content: [{ type: 'text', text: '[Message from Writer]\n帮我看看' }] },
      user('m2', '', [{ type: 'image', attachment: {} }]),
      user('m3', '还有封面'),
    ],
  })
  inboxes.set(room.id, { nextStep: [], nextTurn: [user('r1', '@Writer 换个标题')] })

  const page = await call('chat', { botId: chief })
  assert.equal(page.ok, true, JSON.stringify(page.error))
  assert.deepEqual(page.value.queued, [
    { id: 'm0', text: '先停一下' },
    { id: 'm1', text: '再加一项：导出 PDF', turn: true },
    { id: 'm3', text: '还有封面', turn: true },
  ], 'the user\'s, with words, next-step first; not a Bot\'s message')
  const earlier = await call('chat', { botId: chief, cursor: { part: 0 } })
  assert.equal(earlier.value.queued, undefined, 'only the first page')

  const live = await call('room-live', { roomId: room.id })
  assert.deepEqual(live.value.queued, [{ id: 'r1', text: '@Writer 换个标题', turn: true }])
  assert.deepEqual(live.value.running, [])
})

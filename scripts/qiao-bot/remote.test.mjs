// The routes published for the user's other computers (qiao/remote-edits.mjs), through
// the built bundle: globalThis[Symbol.for('qiao.bot.remote')] carries `api` (the same
// answers as POST /api/bot) and `feed` (the same SSE as GET /api/bot/feed), and both go
// away when the plugin is disposed.
//
//   vendor/dsh/node --test scripts/qiao-bot/remote.test.mjs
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
const MARK = Symbol.for('qiao.bot.remote')

function start() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-remote-'))
  const ctx = fakeContext()
  const workspaces = new Map()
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
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: () => {}, steer: () => {} } }),
      selectModel: async () => {},
      prompt: async () => ({ accepted: true }),
      page: async () => ({ events: [] }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const routes = new Map()
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    routes.set(options.path, options)
    return register(options)
  }
  plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false })
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { ctx, routes, stop }
}

async function firstEvent(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  while (!text.includes('\n\n')) {
    const { done, value } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
  }
  return { text, reader }
}

test('api and feed are published for dsh-qiao-remote, answer like the routes, and go away on dispose', async () => {
  const h = start()
  try {
    const mark = globalThis[MARK]
    assert.equal(typeof mark?.api, 'function')
    assert.equal(typeof mark?.feed, 'function')

    const local = await (await h.routes.get('/api/bot').fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint: 'models', payload: {} }) }))).json()
    const remote = await mark.api('models', {})
    assert.deepEqual(remote, local)
    const unknown = await mark.api('no-such-endpoint', {})
    assert.equal(unknown.ok, false)

    const controller = new AbortController()
    const response = await mark.feed(new Request('http://qiao-remote.local/api/bot/feed', { signal: controller.signal }))
    assert.match(response.headers.get('content-type'), /text\/event-stream/)
    const { text, reader } = await firstEvent(response)
    assert.match(text, /^event: hello\ndata: \{"revision":/)
    controller.abort()
    await reader.cancel().catch(() => {})
  } finally {
    await h.stop()
  }
  assert.equal(globalThis[MARK]?.api, undefined)
  assert.equal(globalThis[MARK]?.feed, undefined)
})

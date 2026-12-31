// A Bot renamed (qiao/rename.js): it is still found and called by the name it had, and
// where that name is still written is listed for the user, who can have it replaced.
//
//   vendor/dsh/node --test scripts/qiao-bot/rename.test.mjs
import { PLUGIN } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'

const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)
const { mentionSpans } = await import(pathToFileURL(join(PLUGIN, 'src', 'shared', 'mentions.js')).href)

async function team() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-rename-'))
  const ctx = fakeContext()
  const workspaces = new Map()
  let sessions = 0
  Object.assign(ctx, {
    llm: { listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }], listModels: async () => [{ id: 'deepseek-v4-flash' }], resolveModelInfo: async () => ({}) },
    workspaceRegistry: {
      get: id => workspaces.get(id),
      resolveByPath: async () => undefined,
      create: async (path) => { const workspace = { id: `w${workspaces.size + 1}`, path }; workspaces.set(workspace.id, workspace); return workspace },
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
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => { route = options; return register(options) }
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false })
  const call = async (endpoint, payload) => (await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))).json()
  const main = (await call('state', {})).value.mainBotId
  const dev = (await call('create-bot', { name: '小满', instructions: '做完把结果报给小巧，小巧拍板后再推。' })).value
  const room = (await call('create-room', { name: '迭代小组', members: [main, dev.id] })).value
  await call('update-room', { id: room.id, notice: '小巧拆任务；小满开发。' })
  const stop = async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) }
  return { rt, call, main, dev, room, stop }
}

test('a renamed Bot keeps the name it had: found by it, and "@" on it still calls it', async (t) => {
  const h = await team()
  t.after(h.stop)
  const renamed = await h.call('update-bot', { id: h.main, name: '阿巧' })
  assert.equal(renamed.ok, true)
  const bot = h.rt.botOf(h.main)
  assert.deepEqual(bot.formerNames, ['小巧'])
  assert.equal(bot.renamePending.from, '小巧')
  assert.equal(h.rt.findBot('小巧')?.id, h.main)
  assert.equal(h.rt.findBot('@小巧')?.id, h.main)
  const spans = mentionSpans('@小巧 看一下，`@小巧` 也算', Object.values(h.rt.state.bots))
  assert.deepEqual(spans.map(span => [span.bot.id, span.as]), [[h.main, '小巧'], [h.main, '小巧']])
  // The view the client draws "@" from carries the names it had.
  const view = (await h.call('state', {})).value
  assert.deepEqual(view.bots.find(entry => entry.id === h.main).formerNames, ['小巧'])
})

test('a Bot that takes a name another had makes it its own, and renaming back clears the list', async (t) => {
  const h = await team()
  t.after(h.stop)
  await h.call('update-bot', { id: h.main, name: '阿巧' })
  const other = (await h.call('create-bot', { name: '小巧' })).value
  assert.equal(h.rt.findBot('小巧')?.id, other.id, 'the Bot that goes by the name now wins')
  assert.deepEqual(mentionSpans('@小巧', Object.values(h.rt.state.bots)).map(span => span.bot.id), [other.id])
  assert.equal(h.rt.botOf(h.main).formerNames, undefined, 'the name left the renamed Bot')

  await h.call('update-bot', { id: h.dev.id, name: '小满满' })
  await h.call('update-bot', { id: h.dev.id, name: '小满' })
  const dev = h.rt.botOf(h.dev.id)
  assert.deepEqual(dev.formerNames, ['小满满'])
  assert.equal(dev.renamePending, undefined, 'back to its first name: nothing to list')
})

test('where the old name is still written is listed, and replaced in the places the user picks', async (t) => {
  const h = await team()
  t.after(h.stop)
  await h.call('update-bot', { id: h.main, name: '阿巧' })
  const listed = (await h.call('name-mentions', { id: h.main })).value
  assert.equal(listed.from, '小巧')
  assert.equal(listed.to, '阿巧')
  assert.deepEqual(listed.places.map(place => place.kind).sort(), ['bot', 'notice'])
  const instructions = listed.places.find(place => place.kind === 'bot')
  assert.equal(instructions.id, h.dev.id)
  assert.match(instructions.excerpt, /报给小巧/)

  const replaced = (await h.call('replace-name', { id: h.main, keys: [instructions.key] })).value
  assert.deepEqual(replaced, { done: [instructions.key], failed: [] })
  assert.equal(h.rt.botOf(h.dev.id).instructions, '做完把结果报给阿巧，阿巧拍板后再推。')
  assert.equal(h.rt.roomOf(h.room.id).notice, '小巧拆任务；小满开发。', 'the notice was not picked')
  assert.equal(h.rt.botOf(h.main).renamePending, undefined, 'the list is closed')
  assert.deepEqual((await h.call('name-mentions', { id: h.main })).value.places, [])
})

test('leaving the old name where it is closes the list and changes nothing', async (t) => {
  const h = await team()
  t.after(h.stop)
  await h.call('update-bot', { id: h.main, name: '阿巧' })
  assert.deepEqual((await h.call('replace-name', { id: h.main, keys: [] })).value, { done: [], failed: [] })
  assert.equal(h.rt.botOf(h.main).renamePending, undefined)
  assert.match(h.rt.botOf(h.dev.id).instructions, /报给小巧/)
  assert.equal(h.rt.findBot('小巧')?.id, h.main, 'the old name still reaches it')
})

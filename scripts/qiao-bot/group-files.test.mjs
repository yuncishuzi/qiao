// A Bot edits its groups' files from its own chat without asking (qiao/group-files.js),
// through the built bundle.
//
//   vendor/dsh/node --test scripts/qiao-bot/group-files.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

async function start(t) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-group-files-'))
  // Not under DS Bot's data folder, which is never a group's folder.
  const project = mkdtempSync(join(tmpdir(), 'qiao-project-'))
  mkdirSync(join(project, 'drafts'), { recursive: true })
  writeFileSync(join(project, 'drafts', 'opening.md'), 'x')
  const ctx = fakeContext()
  let sessions = 0
  Object.assign(ctx, {
    llm: { listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }], listModels: async () => [{ id: 'deepseek-v4-flash' }], resolveModelInfo: async () => ({}) },
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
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
  t.after(async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
    rmSync(project, { recursive: true, force: true, maxRetries: 5 })
  })
  return { ctx, rt, call, project, home }
}

// The hook asks DS Bot's answerers in order; the first that answers wins.
const ask = (ctx, sessionId, tool, args, reason = 'escalate sandbox to danger-full-access: the file is outside the workspace') => {
  const hook = (ctx.listeners.get('approval/request') ?? []).find(listener => String(listener).includes('qiaoGroupFolderOf'))
  assert.ok(hook, 'the hook is installed')
  return { hook, run: (rt) => {
    const callId = `c${Math.random()}`
    rt.live.set(sessionId, { ...(rt.live.get(sessionId) ?? {}), turn: 1, texts: [], shown: 0, calls: new Map([[callId, { name: tool, args: JSON.stringify(args) }]]) })
    return hook({ agent: { session: { id: sessionId } }, toolName: tool, callId, reason }, async () => 'asked the user')
  } }
}

test('a member writes a file in its group\'s folder from its own chat without a card; elsewhere it still asks', async (t) => {
  const { ctx, rt, call, project, home } = await start(t)
  const writer = (await call('create-bot', { name: '阿杰' })).value
  const other = (await call('create-bot', { name: '小郑' })).value
  const room = (await call('create-room', { name: '外呼小组', members: [writer.id, other.id] })).value
  await call('update-room', { id: room.id, workDir: project })
  const own = rt.chatOf(writer.id)

  const edit = ask(ctx, own, 'edit', { file_path: join(project, 'drafts', 'opening.md') })
  assert.equal(await edit.run(rt), 'allowed-once')
  // A new file in a new subfolder of the group's folder too.
  assert.equal(await ask(ctx, own, 'write', { file_path: join(project, 'new', 'b.md') }).run(rt), 'allowed-once')
  // Outside the folder, a shell command, or another kind of request: the user is asked.
  assert.equal((await call('state', {})).value.rooms.find(r => r.id === room.id)?.workDir !== undefined, true)
  assert.equal(await ask(ctx, own, 'write', { file_path: join(home, 'elsewhere.md') }).run(rt), 'asked the user')
  assert.equal(await ask(ctx, own, 'bash', { command: `rm -rf ${project}` }).run(rt), 'asked the user')
  assert.equal(await ask(ctx, own, 'write', { file_path: join(project, 'c.md') }, 'network access').run(rt), 'asked the user')
  // A Bot that is not in the group asks.
  const stranger = (await call('create-bot', { name: '林知' })).value
  assert.equal(await ask(ctx, rt.chatOf(stranger.id), 'write', { file_path: join(project, 'd.md') }).run(rt), 'asked the user')
  // "../" out of the folder does not count as in it.
  assert.equal(await ask(ctx, own, 'write', { file_path: `${project}/../outside.md` }).run(rt), 'asked the user')
})

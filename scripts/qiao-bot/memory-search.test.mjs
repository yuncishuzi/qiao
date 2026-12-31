// What the global search (dsh-qiao-search) reads from the Bot team (qiao/search-api.js and
// memory.js memorySearch): each Bot's own memory and each group's, never the archive of a
// deleted Bot or the user memory ("team", searched in the knowledge base); and whose a Session is.
//
//   vendor/dsh/node --test scripts/qiao-bot/memory-search.test.mjs
import { PLUGIN } from './source.mjs'
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'

const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)
const searchApiModule = await import(pathToFileURL(join(PLUGIN, 'qiao', 'search-api.js')).href)
const MARK = Symbol.for('qiao.bot')

const PRESETS = JSON.parse(readFileSync(join(PLUGIN, 'qiao', 'pfp', 'presets.json'), 'utf8'))
const REDRAWN = PRESETS.find(preset => (preset.former ?? []).length > 0)
const FORMER = REDRAWN.former[0]
const PHOTO = `data:image/png;base64,${Buffer.from('not really a png').toString('base64')}`

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '秘书', model: 'deepseek/v4', instructions: '', createdAt: 1, segments: [{ sessionId: 'm1-old' }] },
    b2: { id: 'b2', sessionId: 'b2', name: '财务小陈', role: '财务', model: 'deepseek/v4', instructions: '', createdAt: 2 },
    // A redrawn preset's old spelling (presets.json former): drawn as the current look.
    b3: { id: 'b3', sessionId: 'b3', name: '阿岚', role: '运营', model: 'deepseek/v4', instructions: '', createdAt: 3, avatar: { pfp: FORMER } },
    b5: { id: 'b5', sessionId: 'b5', name: '小新', role: '运营', model: 'deepseek/v4', instructions: '', createdAt: 5, avatar: { pfp: REDRAWN.pfp } },
    b4: { id: 'b4', sessionId: 'b4', name: '小照', role: '设计', model: 'deepseek/v4', instructions: '', createdAt: 4, avatar: { image: PHOTO } },
  },
  rooms: {
    r1: { id: 'r1', name: '经营周会', members: ['m1', 'b2'], sessions: { m1: 'r1-m1', b2: 'r1-b2' } },
  },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

const memoryFile = (dir, lines) => {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'MEMORY.md'), ['# Memory', '', ...lines.map(line => `- ${line} [added: 2026-11-20]`), ''].join('\n'))
}

async function start() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-memory-search-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  memoryFile(join(home, 'memory', 'bots', 'b2'), ['季度报告的退款口径用「到账日」', 'Uses Excel for the books'])
  memoryFile(join(home, 'memory', 'bots', 'm1'), ['用户周五交周报'])
  memoryFile(join(home, 'memory', 'groups', 'r1'), ['老板看季度报告只看前两页'])
  memoryFile(join(home, 'memory', 'team'), ['季度报告默认用公司模板'])
  memoryFile(join(home, 'memory', 'archive', 'bots', 'gone'), ['季度报告是已删除助手记的'])
  const ctx = fakeContext()
  Object.assign(ctx, {
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    sessionController: { resolveAgent: async sessionId => ({ agent: { session: { id: sessionId, seq: 1 } } }), selectModel: async () => {}, page: async () => ({ records: [], hasMore: false }) },
    sessions: { messageProjections: [] },
    workspaceRegistry: { archiveSession: async () => {} },
  })
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  await rt.load()
  return { rt, home, stop: async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  } }
}

test('memorySearch finds own and group entries, ignoring case; not the archive, not the user memory', async (t) => {
  const { rt, stop } = await start()
  t.after(stop)
  const found = await rt.memorySearch('季度报告', 20)
  assert.deepEqual(found.map(entry => [entry.scope, entry.botId ?? entry.roomId, entry.text]), [
    ['own', 'b2', '季度报告的退款口径用「到账日」'],
    ['group', 'r1', '老板看季度报告只看前两页'],
  ])
  assert.deepEqual((await rt.memorySearch('excel', 20)).map(entry => entry.text), ['Uses Excel for the books'])
  assert.deepEqual(await rt.memorySearch('  ', 20), [])
  assert.equal((await rt.memorySearch('季度报告', 1)).length, 1)
})

test('the qiao.bot global: memorySearch, and whose a Session is', async (t) => {
  const { stop } = await start()
  t.after(stop)
  const api = globalThis[MARK]
  assert.equal(typeof api?.memorySearch, 'function')
  assert.equal((await api.memorySearch('季度报告', 20)).length, 2)
  const team = await api.searchContext()
  assert.deepEqual(team.owner('m1'), { kind: 'bot', botId: 'm1' })
  assert.deepEqual(team.owner('m1-old'), { kind: 'bot', botId: 'm1' })
  // A member's seat names the member: search lands on its post in the group.
  assert.deepEqual(team.owner('r1-b2'), { kind: 'room', roomId: 'r1', botId: 'b2' })
  assert.deepEqual(team.owner('someone-elses'), { kind: 'agent' })
  assert.deepEqual(team.rooms.r1.members, ['m1', 'b2'])
  assert.equal(team.bots.b2.name, '财务小陈')
  assert.deepEqual(await api.mcpServers(), [])
})

test('the qiao.bot global: each Bot\'s face key and picture, as the Bot page shows it', async (t) => {
  const { stop } = await start()
  t.after(stop)
  const api = globalThis[MARK]
  const team = await api.searchContext()
  for (const id of ['m1', 'b2', 'b3', 'b4', 'b5']) assert.match(team.bots[id].face, /^[0-9a-f]{12}$/, id)
  assert.equal(new Set(['m1', 'b2', 'b3', 'b4'].map(id => team.bots[id].face)).size, 4)
  // The same key every time (the page caches the picture by it).
  assert.equal((await api.searchContext()).bots.m1.face, team.bots.m1.face)
  // A look worked out for a Bot without one, drawn as a still frontal face.
  const main = await api.avatar('m1')
  assert.equal(main.type, 'image/svg+xml')
  assert.match(main.body, /^<svg[^>]*viewBox="0 0 512 512"/)
  // A former spelling draws the preset it became (QIAO_FORMER_LOOKS in the page); clip ids aside.
  const former = await api.avatar('b3')
  const current = await api.avatar('b5')
  const plain = svg => svg.replace(/\bq\d+([a-z])\b/g, 'q$1')
  assert.equal(former.type, 'image/svg+xml')
  assert.equal(plain(former.body), plain(current.body))
  // Drawn once per look.
  assert.equal((await api.avatar('b5')).body, current.body)
  // An uploaded photo comes back as its bytes.
  const photo = await api.avatar('b4')
  assert.equal(photo.type, 'image/png')
  assert.equal(Buffer.from(photo.body).toString(), 'not really a png')
  assert.equal(await api.avatar('nobody'), null)
  assert.equal(await api.avatar('constructor'), null)
})

test('the face route draws a hostile look without markup in it (avatar params are untrusted)', () => {
  const svg = searchApiModule.faceSvg('bgColor="/><script>alert(1)</script>&hairColor=red" onload="a()&hair=constructor')
  assert.match(svg, /^<svg[^>]*viewBox="0 0 512 512"/)
  assert.doesNotMatch(svg, /script|onload|function/)
})

test('an avatar engine that failed to load is tried again after a minute, not given up for good', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qiao-pfp-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'pfp.js')
  let now = 1_000
  const load = searchApiModule.engineLoader(file, { now: () => now })
  assert.equal(load(), null, 'no file yet')
  copyFileSync(join(PLUGIN, 'qiao', 'pfp', 'pfp.js'), file)
  now += searchApiModule.ENGINE_RETRY_MS - 1
  assert.equal(load(), null, 'not before the minute is up')
  now += 1
  const engine = load()
  assert.equal(typeof engine?.pfp.render, 'function', 'loaded on the next try')
  rmSync(file)
  assert.equal(load(), engine, 'once loaded, kept')
})

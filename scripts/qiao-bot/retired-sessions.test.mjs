// The dsh Sessions of a deleted team (qiao-retired.json, written by Qiao's
// scripts/reset-bot-team.sh) are archived on the host's next start, through the built
// bundle (dist/qiao; qiao/retired-sessions.js).
//
//   vendor/dsh/node --test scripts/qiao-bot/retired-sessions.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: { m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '助理', model: 'deepseek/v4', instructions: '', createdAt: 1 } },
  rooms: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

function start({ retired, failing = new Set(), team = TEAM } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-retired-'))
  if (team !== undefined) writeFileSync(join(home, 'state.json'), JSON.stringify(team))
  if (retired !== undefined) writeFileSync(join(home, 'qiao-retired.json'), typeof retired === 'string' ? retired : JSON.stringify(retired))
  const ctx = fakeContext()
  const archived = []
  Object.assign(ctx, {
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    workspaceRegistry: {
      get: () => undefined,
      resolveByPath: async () => undefined,
      create: async path => ({ id: 'w1', path }),
      archiveSession: async (id, options) => {
        if (failing.has(id)) throw new Error('busy')
        archived.push([id, options])
      },
    },
    sessionController: {
      create: async () => ({ sessionId: 's1' }),
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: () => {} } }),
      selectModel: async () => {},
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  const file = join(home, 'qiao-retired.json')
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { rt, archived, file, stop }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20))
async function until(check, what) {
  for (let tries = 0; tries < 100; tries += 1) {
    if (check()) return
    await settle()
  }
  assert.fail(`${what} did not happen within 2 s`)
}

test('the deleted team\'s Sessions are archived once on start, and the list goes', async (t) => {
  const { archived, file, stop } = start({ retired: { sessionIds: ['old-main', 'old-writer', 'old-group', 'old-main'] } })
  t.after(stop)
  await until(() => !existsSync(file), 'the list to go')
  assert.deepEqual(archived, [['old-main', { stopActivity: true }], ['old-writer', { stopActivity: true }], ['old-group', { stopActivity: true }]])
})

test('a Session the current team uses is never archived', async (t) => {
  const { archived, file, stop } = start({ retired: { sessionIds: ['m1', 'old-writer'] } })
  t.after(stop)
  await until(() => !existsSync(file), 'the list to go')
  assert.deepEqual(archived.map(([id]) => id), ['old-writer'])
})

test('a Session that cannot be archived waits for the next start, and is dropped after three tries', async (t) => {
  const failing = new Set(['stuck'])
  const first = start({ retired: { sessionIds: ['stuck', 'old-writer'] }, failing })
  t.after(first.stop)
  await until(() => first.archived.length === 1 && JSON.parse(readFileSync(first.file, 'utf8')).failures?.stuck === 1, 'the first try')
  assert.deepEqual(JSON.parse(readFileSync(first.file, 'utf8')), { sessionIds: ['stuck'], failures: { stuck: 1 } })
  // The third failed start gives up on it.
  await first.rt.archiveRetired()
  assert.deepEqual(JSON.parse(readFileSync(first.file, 'utf8')).failures, { stuck: 2 })
  await first.rt.archiveRetired()
  assert.equal(existsSync(first.file), false)
})

test('a list that does not parse archives nothing and goes', async (t) => {
  const { archived, file, stop } = start({ retired: 'not json' })
  t.after(stop)
  await settle()
  await settle()
  assert.deepEqual(archived, [])
  assert.equal(existsSync(file), false, 'an unreadable list is dropped: nothing in it can be archived')
})

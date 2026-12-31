// Background reviews that fail (kb rule-packs spec §19.4 item 11, F11): budgets that hold a
// thinking model's answer, a call that broke on the way tried again with a pause, and three
// failures in a row of one kind shown in the Bot's panel until one works.
//
//   vendor/dsh/node --test scripts/qiao-bot/background-health.test.mjs
import { PLUGIN } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { BACKGROUND_BUDGETS, BACKGROUND_RETRIES, THINK_ROOM, modelTimeoutFor, outputLimitOf, retryDelay, retryableFailure } from '../../internal/app/plugins/qiao-bot/src/host/memory.js'
import { TIDY } from '../../internal/app/plugins/qiao-bot/qiao/memory-tidy.js'
import { BACKGROUND_KINDS, healthBook, quotaFailure } from '../../internal/app/plugins/qiao-bot/qiao/background-health.js'

const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '秘书', model: 'deepseek/v4', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: 'Writer', role: '写作', model: 'deepseek/v4', instructions: '', createdAt: 2 },
  },
  rooms: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

const OWN = [
  '# Memory',
  '',
  '- 用户喜欢简洁的幻灯片 [added: 2026-10-01]',
  '- 用户要幻灯片黑白、简洁 [added: 2026-10-12]',
  '- 用户每周五写周报 [added: 2026-10-02]',
  '- 用户把周报改到了周一 [added: 2026-10-20]',
  '- 用户用 Keynote [added: 2026-10-04]',
  '- 用户在上海办公 [added: 2026-10-05]',
  '',
].join('\n')

// `script`: what each model call does, in turn — a string is its answer; { fail: message, code } ends the stream with that failure.
async function start({ script = [], config = {}, before, info = { reasoning: { efforts: [{ id: 'low' }] } } } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-background-health-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  mkdirSync(join(home, 'memory', 'bots', 'b2'), { recursive: true })
  writeFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), OWN)
  before?.(home)
  const ctx = fakeContext()
  const requests = []
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'v4' }],
      resolveModelInfo: async () => info,
      async* stream(request) {
        requests.push(request)
        const step = script.shift() ?? JSON.stringify({ changes: [] })
        if (typeof step === 'object') {
          yield { type: 'finish', reason: { kind: 'error', failure: { message: step.fail, ...(step.code ? { code: step.code } : {}) } } }
          return
        }
        yield { type: 'text-delta', index: 0, text: step }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
    sessionController: {
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId, seq: 1 } } }),
      selectModel: async () => {},
      page: async () => ({ records: [], hasMore: false }),
    },
    sessions: { messageProjections: [] },
    workspaceRegistry: { archiveSession: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    route = options
    return register(options)
  }
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false, backgroundRetryMs: 1, ...config })
  const call = async (endpoint, payload) => (await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))).json()
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  await call('state', {})
  return { rt, home, call, requests, stop }
}

test('the background budgets hold a thinking model\'s answer, past the ones that ran out at a customer', () => {
  // Ran out in December 2026 (diagnostics): the daily review at 2,000 / 4,000, the tidy at 8,192 / 16,384.
  assert.ok(BACKGROUND_BUDGETS.daily[0] > 4_000 && BACKGROUND_BUDGETS.tidy[0] > 16_384)
  for (const [name, [first, retry]] of Object.entries(BACKGROUND_BUDGETS)) {
    assert.ok(first >= THINK_ROOM + 4_096, `${name}: room to think and to answer`)
    assert.ok(retry >= first && retry <= 32_768, `${name}: the retry has more room, never past 32,768`)
  }
  assert.deepEqual(TIDY.budgets, BACKGROUND_BUDGETS.tidy)
  // A big budget gets time to be written: 120 s cut the tidy off.
  assert.equal(modelTimeoutFor(2_048), 120_000)
  assert.ok(modelTimeoutFor(BACKGROUND_BUDGETS.tidy[1]) >= 600_000)
})

test('only a call that broke on the way is tried again, never one turned down or cut off', () => {
  for (const failure of [
    { message: 'Stream ended without finish_reason' },
    { message: 'qiao gateway stream ended before completion for model "deepseek-v4.1-flash"' },
    { message: 'fetch failed' },
    { message: 'Request timed out.: Connect Timeout Error (attempted address: qiao.iyunci.cn:443, timeout: 10000ms) (UND_ERR_CONNECT_TIMEOUT)' },
    { message: '503 upstream busy' },
    { message: 'an empty reply (the model answered nothing; try again)' },
    { message: 'anything', code: 'TRANSPORT' },
    { message: 'anything', code: 'RATE_LIMIT' },
  ]) assert.equal(retryableFailure(failure), true, failure.message)
  for (const failure of [
    { message: '402 insufficient credits' },
    { message: '401 Unauthorized' },
    { message: 'anything', code: 'QUOTA_EXCEEDED' },
    { message: 'anything', code: 'AUTH' },
    { message: 'qiao gateway request aborted by caller', code: 'ABORTED' },
    { message: 'No complete answer fit in the output budget (2048 and 8192 tokens, thinking included)' },
    { message: 'Request was aborted' },
    undefined,
  ]) assert.equal(retryableFailure(failure), false, failure?.message)
  assert.deepEqual([0, 1].map(attempt => retryDelay(attempt)), [2_000, 8_000])
  assert.equal(retryDelay(0, { providerRetryAfterMs: 90_000 }), 30_000)
  assert.equal(BACKGROUND_RETRIES, 2)
})

test('a background call whose stream broke is tried again and its answer used; one turned down is not', async (t) => {
  const { rt, requests, stop } = await start({ script: [{ fail: 'Stream ended without finish_reason', code: 'TRANSPORT' }, 'ok', { fail: 'Stream ended without finish_reason', code: 'TRANSPORT' }, 'not asked'] })
  t.after(stop)
  const route = { provider: 'deepseek', model: 'v4' }
  assert.equal(await rt.oneShot(route, 'system', 'text', undefined, [100, 200], { retries: BACKGROUND_RETRIES }), 'ok')
  assert.equal(requests.length, 2)
  // Without retries (a call the user waits on), the first break is the answer.
  await assert.rejects(rt.oneShot(route, 'system', 'text', undefined, [100], {}), /Stream ended/)
  assert.equal(requests.length, 3)
  // Fails the same way every time: tried 1 + BACKGROUND_RETRIES times, then given up.
  const broken = await start({ script: Array.from({ length: 5 }, () => ({ fail: 'fetch failed' })) })
  t.after(broken.stop)
  await assert.rejects(broken.rt.oneShot(route, 's', 't', undefined, [100], { retries: BACKGROUND_RETRIES }), /fetch failed/)
  assert.equal(broken.requests.length, 1 + BACKGROUND_RETRIES)
  // No credits: one call, not paid for again.
  const broke = await start({ script: [{ fail: '402 insufficient credits', code: 'QUOTA_EXCEEDED' }, 'never'] })
  t.after(broke.stop)
  await assert.rejects(broke.rt.oneShot(route, 's', 't', undefined, [100], { retries: BACKGROUND_RETRIES }), /insufficient/)
  assert.equal(broke.requests.length, 1)
})

test('the health book: three failures in a row show, one success clears, unknown kinds and gone Bots do not', () => {
  let clock = 1
  const book = healthBook({}, { now: () => clock++ })
  assert.equal(book.failed('b2', 'memory-tidy', new Error('Stream ended')), true)
  assert.equal(book.failed('b2', 'memory-tidy', new Error('Stream ended')), true)
  assert.deepEqual(book.view(), {})
  book.failed('b2', 'memory-tidy', new Error('Request was aborted'))
  book.failed('b2', 'learning', new Error('x'))
  assert.deepEqual(book.view(), { b2: [{ kind: 'memory-tidy', count: 3, since: 1, at: 3 }] })
  assert.equal(book.store.b2['memory-tidy'].message, 'Request was aborted')
  assert.deepEqual(book.view(id => id !== 'b2'), {})
  assert.equal(book.failed('b2', 'something-else', new Error('x')), false)
  assert.equal(book.ok('b2', 'memory-tidy'), true)
  assert.equal(book.ok('b2', 'memory-tidy'), false)
  assert.deepEqual(book.view(), {})
  assert.ok(BACKGROUND_KINDS.includes('daily-review') && BACKGROUND_KINDS.includes('corrections'))
})

test('a memory tidy that fails three times shows in its Bot\'s panel, survives a restart, and goes when one works', async (t) => {
  const broken = () => ({ fail: 'Stream ended without finish_reason', code: 'TRANSPORT' })
  // Each tidy: the call and its two retries all break.
  const script = Array.from({ length: 3 * (1 + BACKGROUND_RETRIES) }, broken)
  const { rt, call, requests, stop } = await start({ script })
  t.after(stop)
  for (let pass = 1; pass <= 3; pass += 1) {
    assert.equal(await rt.memoryTidyRun('bot:b2'), 0)
    const shown = (await call('state', {})).value.backgroundTrouble
    if (pass < 3) assert.deepEqual(shown, {}, `not after ${pass}`)
    else assert.deepEqual(shown.b2.map(item => [item.kind, item.count]), [['memory-tidy', 3]])
  }
  assert.equal(requests.length, 3 * (1 + BACKGROUND_RETRIES))
  assert.equal(requests[0].maxTokens, BACKGROUND_BUDGETS.tidy[0])
  await rt.qiaoBackgroundSettle()
  // The next start reads the count back; a tidy that answers clears it.
  const again = await start({ script: [JSON.stringify({ changes: [] })], before: home => writeFileSync(join(home, 'background-health.json'), JSON.stringify({ b2: { 'memory-tidy': { count: 3, since: 1, at: 2, message: 'x' } } })) })
  t.after(again.stop)
  assert.deepEqual((await again.call('state', {})).value.backgroundTrouble.b2.map(item => item.kind), ['memory-tidy'])
  assert.equal(await again.rt.memoryTidyRun('bot:b2'), 0)
  assert.deepEqual((await again.call('state', {})).value.backgroundTrouble, {})
})

test('§19.8 follow-up: an exhausted quota is no failure in a row; the default model\'s go is not retried; a BYOK model\'s 400 on the budget is asked again at its limit', async (t) => {
  const book = healthBook({}, { shownAfter: 2 })
  book.failed('b2', 'learning', new Error('x'))
  assert.equal(book.failed('b2', 'learning', Object.assign(new Error('402 insufficient credits'), { code: 'QUOTA_EXCEEDED' })), false)
  assert.equal(book.failed('b2', 'learning', new Error('a/b: 额度已用完; c/d: 额度已用完')), false)
  assert.equal(book.store.b2.learning.count, 1, 'neither added nor cleared')
  assert.equal(quotaFailure({ code: 'QUOTA', message: 'x' }), true)
  assert.equal(quotaFailure(new Error('Stream ended')), false)

  // The Bot's own model breaks every time (1 + BACKGROUND_RETRIES calls); the default model is tried once.
  const fell = await start({ script: Array.from({ length: 8 }, () => ({ fail: 'fetch failed', code: 'TRANSPORT' })) })
  t.after(fell.stop)
  fell.rt.defaultModel = async () => 'deepseek/other'
  await assert.rejects(fell.rt.botShot(fell.rt.botOf('b2'), 's', 't', undefined, [100], { retries: BACKGROUND_RETRIES }), /deepseek\/other: fetch failed/)
  assert.equal(fell.requests.length, 1 + BACKGROUND_RETRIES + 1)
  // Both turned down for quota: the code goes along.
  const empty = await start({ script: [{ fail: 'no credits', code: 'QUOTA_EXCEEDED' }, { fail: 'no credits', code: 'QUOTA_EXCEEDED' }] })
  t.after(empty.stop)
  empty.rt.defaultModel = async () => 'deepseek/other'
  await assert.rejects(empty.rt.botShot(empty.rt.botOf('b2'), 's', 't', undefined, [100], {}), error => error.code === 'QUOTA_EXCEEDED')

  // BYOK with an 8K limit: the first budget past it is a 400; asked again at 8192, once.
  assert.equal(outputLimitOf({ code: 'INVALID_REQUEST', message: '400 Invalid max_tokens value, the valid range of max_tokens is [1, 8192]' }, {}, 24_576), 8192)
  assert.equal(outputLimitOf({ code: 'INVALID_REQUEST', message: '400 max_tokens too large' }, { defaultMaxTokens: 8192 }, 24_576), 8192)
  assert.equal(outputLimitOf({ code: 'INVALID_REQUEST', message: '400 bad messages' }, { defaultMaxTokens: 8192 }, 24_576), undefined)
  assert.equal(outputLimitOf({ code: 'TRANSPORT', message: 'max_tokens 8192' }, {}, 24_576), undefined)
  const byok = await start({ script: [{ fail: '400 Invalid max_tokens value, the valid range of max_tokens is [1, 8192]', code: 'INVALID_REQUEST' }, 'ok'] })
  t.after(byok.stop)
  assert.equal(await byok.rt.oneShot({ provider: 'mine', model: 'm' }, 's', 't', undefined, [24_576, 32_768], { retries: BACKGROUND_RETRIES }), 'ok')
  assert.deepEqual(byok.requests.map(request => request.maxTokens), [24_576, 8192])
  // Still turned down at its limit: no third call.
  const still = await start({ script: Array.from({ length: 4 }, () => ({ fail: '400 Invalid max_tokens value, the valid range of max_tokens is [1, 8192]', code: 'INVALID_REQUEST' })) })
  t.after(still.stop)
  await assert.rejects(still.rt.oneShot({ provider: 'mine', model: 'm' }, 's', 't', undefined, [24_576, 32_768], { retries: BACKGROUND_RETRIES }), /max_tokens/)
  assert.equal(still.requests.length, 2)
})

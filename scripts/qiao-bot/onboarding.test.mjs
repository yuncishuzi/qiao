// Unit tests for qiao/onboarding.js: the first-run answer and the Main Bot's greeting from it.
//
//   node --test scripts/qiao-bot/onboarding.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cleanOnboarding, mainKickoff, memoryOf, install } from '../../internal/app/plugins/qiao-bot/qiao/onboarding.js'
import { cleanPatch, install as installPrefs } from '../../internal/app/plugins/qiao-bot/qiao/ui-prefs.js'

test('the answer keeps known uses once, who, and the page flags', () => {
  assert.deepEqual(cleanOnboarding({ uses: ['doc', 'sheet', 'doc'], who: 'team', at: 5, introSeen: true, other: 1 }), { uses: ['doc', 'sheet'], who: 'team', at: 5, introSeen: true })
  assert.deepEqual(cleanOnboarding({ skipped: true }), { uses: [], who: null, skipped: true })
  assert.throws(() => cleanOnboarding({ uses: ['games'] }), /onboarding.uses/)
  assert.throws(() => cleanOnboarding({ uses: 'doc' }), /onboarding.uses/)
  assert.throws(() => cleanOnboarding({ who: 'family' }), /onboarding.who/)
})

test('the answer keeps a known industry, and the text only for other', () => {
  assert.deepEqual(cleanOnboarding({ uses: [], industry: 'ecom', industryText: 'x', who: 'solo' }), { uses: [], who: 'solo', industry: 'ecom' })
  assert.deepEqual(cleanOnboarding({ industry: 'other', industryText: '  装修  ', who: null }), { uses: [], who: null, industry: 'other', industryText: '装修' })
  assert.equal(cleanOnboarding({ industry: 'other', industryText: 'x'.repeat(80) }).industryText.length, 40)
  assert.deepEqual(cleanOnboarding({ industry: null }), { uses: [], who: null })
  assert.equal(cleanOnboarding({ industry: 'edu', teamAt: 12.7 }).teamAt, 12)
  assert.throws(() => cleanOnboarding({ industry: 'mining' }), /onboarding.industry/)
})

test('an industry greeting goes on to the setup; code keeps the starter cards', () => {
  const setup = mainKickoff({ uses: [], industry: 'media', who: null }, 'Chinese')
  assert.match(setup, /social media and content/)
  assert.match(setup, /small team you lead/)
  assert.doesNotMatch(setup, /starter cards/)
  assert.doesNotMatch(setup, /Do not call any tool/)
  assert.match(mainKickoff({ uses: [], industry: 'other', industryText: '装修', who: null }, 'Chinese'), /"装修"/)
  const code = mainKickoff({ uses: [], industry: 'code', who: null }, 'Chinese')
  assert.match(code, /starter cards/)
})

test('the memory entry names the industry', () => {
  assert.deepEqual(memoryOf({ uses: [], industry: 'sales', who: 'team' }, 'Chinese'), { text: '用户在这个工作区的行业：销售/外贸，带团队用。', key: 'industry:sales:|team' })
  assert.equal(memoryOf({ uses: [], industry: 'other', industryText: '装修', who: null }, 'English').text, 'In this workspace the user works in 装修.')
  assert.equal(memoryOf({ uses: [], who: null }, 'Chinese'), null)
})

test('ui-prefs saves onboarding through the same check', () => {
  assert.deepEqual(cleanPatch({ onboarding: { uses: ['code'], who: null } }), { onboarding: { uses: ['code'], who: null } })
  assert.deepEqual(cleanPatch({ onboarding: null }), { onboarding: null })
  assert.throws(() => cleanPatch({ onboarding: { uses: ['x'] } }), error => error.code === 'bot/invalid')
  assert.throws(() => cleanPatch({ onboarding: [] }), error => error.code === 'bot/invalid')
})

test('the greeting names the uses, points at the starter cards and asks no open question', () => {
  const text = mainKickoff({ uses: ['doc', 'team'], who: 'team' }, 'Chinese')
  assert.match(text, /writing documents and reports, running a team's work/)
  assert.match(text, /They use it with a team\./)
  assert.match(text, /starter cards/)
  assert.match(text, /Do not ask an open question/)
  assert.match(text, /Write in Chinese\./)
  assert.doesNotMatch(text, /ask in one short question/)
  const plain = mainKickoff(undefined, undefined)
  assert.doesNotMatch(plain, /mainly want it for/)
  assert.doesNotMatch(plain, /Tie one example/)
  assert.match(plain, /otherwise Chinese/)
})

test('rt.qiaoMainKickoff reads the saved answer at send time', async () => {
  const home = mkdtempSync(join(tmpdir(), 'onboarding-'))
  try {
    const rt = { home: join(home, 'bot'), uiLanguage: () => 'English' }
    installPrefs(rt)
    install(rt)
    assert.doesNotMatch(await rt.qiaoMainKickoff(), /mainly want it for/)
    await rt.saveUiPrefs({ onboarding: { uses: ['sheet'], who: 'solo' } })
    const text = await rt.qiaoMainKickoff()
    assert.match(text, /spreadsheets and data/)
    assert.match(text, /on their own/)
    assert.match(text, /Write in English\./)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('the memory entry names the uses in the UI language and changes with the answer', async () => {
  const { memoryOf, wouldAsk } = await import('../../internal/app/plugins/qiao-bot/qiao/onboarding.js')
  assert.deepEqual(memoryOf({ uses: ['doc', 'sheet'], who: 'team' }, 'Chinese (简体中文)'), { text: '用户在这个工作区主要用 Qiao 做：写文档/汇报、表格和数据；带团队用。', key: 'doc,sheet|team' })
  assert.equal(memoryOf({ uses: ['code'], who: null }, 'English').text, 'In this workspace the user mainly uses Qiao for writing code.')
  assert.equal(memoryOf({ uses: [], who: 'solo', skipped: true }, 'Chinese'), null)
  assert.equal(wouldAsk({}), true)
  assert.equal(wouldAsk({ seen: { b: 1 } }), false)
  assert.equal(wouldAsk({ onboarding: { uses: [], who: null } }), false)
  assert.deepEqual(cleanOnboarding({ uses: [], who: null, starters: ['team', 'team'], firstAt: 9.5, memory: { id: 'm1', key: 'k' } }), { uses: [], who: null, starters: ['team'], firstAt: 9, memory: { id: 'm1', key: 'k' } })
  assert.throws(() => cleanOnboarding({ starters: ['x'] }), /onboarding.starters/)
  assert.deepEqual(cleanOnboarding({ uses: [], who: null, industry: 'ecom', examples: ['team', 'bot', 'team'] }), { uses: [], who: null, industry: 'ecom', examples: ['team', 'bot'] })
  assert.throws(() => cleanOnboarding({ examples: ['x'] }), /onboarding.examples/)
})

test('the answer follows the workspace: read from the knowledge base when this computer has none, and sent there when saved', async () => {
  const home = mkdtempSync(join(tmpdir(), 'onboarding-kb-'))
  const realFetch = globalThis.fetch
  const calls = []
  let remote = { uses: ['learn'], who: 'solo', introSeen: true }
  let usage = { ok: false, reason: 'none', retry_at: null }
  globalThis.fetch = async (url, init = {}) => {
    calls.push([init.method ?? 'GET', String(url), init.body ?? null, init.headers?.authorization])
    if (String(url).endsWith('/v1/client/onboarding')) {
      if (init.method === 'PUT') return new Response(null, { status: 204 })
      return Response.json({ onboarding: remote })
    }
    if (String(url).endsWith('/v1/client/can-chat')) return Response.json(usage)
    if (String(url).endsWith('/v1/memory')) {
      const body = JSON.parse(init.body)
      return Response.json({ memory: { id: `mem_${body.content.length}_${calls.length}` } })
    }
    return new Response('no', { status: 404 })
  }
  try {
    const rt = { home: join(home, 'bot'), config: { kbBaseUrl: 'https://kb.example/', kbApiKey: 'k1' }, uiLanguage: () => 'English', warn() {} }
    installPrefs(rt)
    install(rt)
    // A new computer: nothing here, the workspace's answer comes back and is kept here.
    const prefs = await rt.readUiPrefs()
    assert.deepEqual(prefs.onboarding, { uses: ['learn'], who: 'solo', introSeen: true })
    assert.deepEqual(calls[0], ['GET', 'https://kb.example/v1/client/onboarding', null, 'Bearer k1'])
    await rt.readUiPrefs()
    assert.equal(calls.filter(([, url]) => url.endsWith('/onboarding')).length, 1, 'once kept here, not asked again')
    // Saving goes to the knowledge base too, and the uses go into the user memory once.
    await rt.saveUiPrefs({ onboarding: { uses: ['doc'], who: null, at: 3 } })
    await rt.qiaoOnboardingSettled()
    const puts = calls.filter(([method]) => method === 'PUT')
    assert.deepEqual(puts[0].slice(0, 3), ['PUT', 'https://kb.example/v1/client/onboarding', JSON.stringify({ uses: ['doc'], who: null, at: 3 })])
    const posts = calls.filter(([method, url]) => method === 'POST' && url.endsWith('/v1/memory'))
    assert.equal(posts.length, 1)
    assert.deepEqual(JSON.parse(posts[0][2]), { content: 'In this workspace the user mainly uses Qiao for documents and reports.', type: 'fact', origin: 'manual', agent: 'qiao-bot' })
    const remembered = (await rt.readUiPrefs()).onboarding.memory
    assert.equal(remembered.key, 'doc|')
    assert.deepEqual(JSON.parse(puts.at(-1)[2]).memory, remembered, 'the entry goes to the knowledge base with the answer')
    // The page saves the answer again without the entry (a starter card): it is kept, nothing written.
    await rt.saveUiPrefs({ onboarding: { uses: ['doc'], who: null, at: 3, starters: ['memory'] } })
    await rt.qiaoOnboardingSettled()
    assert.deepEqual((await rt.readUiPrefs()).onboarding.memory, remembered)
    assert.equal(calls.filter(([method, url]) => method === 'POST' && url.endsWith('/v1/memory')).length, 1)
    // A new answer replaces the entry.
    await rt.saveUiPrefs({ onboarding: { uses: ['doc', 'code'], who: 'team', at: 4 } })
    await rt.qiaoOnboardingSettled()
    const replaced = calls.filter(([method, url]) => method === 'POST' && url.endsWith('/v1/memory'))
    assert.equal(replaced.length, 2)
    assert.deepEqual(JSON.parse(replaced[1][2]).replaces, [remembered.id])
    // A computer that already used Bot mode is not asked and does not ask the knowledge base.
    remote = null
    const used = { home: join(home, 'bot2'), config: rt.config, warn() {} }
    installPrefs(used)
    install(used)
    await used.saveUiPrefs({ seen: { b1: 1 } })
    const before = calls.length
    assert.equal((await used.readUiPrefs()).onboarding, undefined)
    assert.equal(calls.length, before)
    // Credits: a team not subscribed has none; a paid one has.
    assert.equal(await rt.qiaoCreditsLeft(), false)
    assert.deepEqual(await rt.qiaoCanChat(), { ok: false, reason: 'none', retry_at: null })
    usage = { ok: true }
    assert.equal(await rt.qiaoCreditsLeft(), true)
    // Not signed in: nothing is fetched, credits count as left.
    const offline = { home: join(home, 'bot3'), config: {}, warn() {} }
    installPrefs(offline)
    install(offline)
    const count = calls.length
    assert.deepEqual(await offline.readUiPrefs(), {})
    assert.equal(await offline.qiaoCreditsLeft(), true)
    assert.equal(calls.length, count)
  } finally {
    globalThis.fetch = realFetch
    rmSync(home, { recursive: true, force: true })
  }
})

test('QIAO_ONBOARDING_ALWAYS asks on every launch, starts the setup over once answered, and keeps it all on this computer', async (t) => {
  let prefs = { onboarding: { uses: [], industry: 'ecom', who: null }, seen: { b1: 5 } }
  let restarts = 0
  const rt = {
    config: { env: { QIAO_ONBOARDING_ALWAYS: '1' }, kbBaseUrl: 'http://kb.test', kbApiKey: 'k' },
    readUiPrefs: async () => prefs,
    saveUiPrefs: async (patch) => (prefs = { ...prefs, ...patch }),
    qiaoRestartSetup: async () => { restarts += 1 },
    warn: () => {},
  }
  const realFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => { calls += 1; return new Response('{}', { status: 200 }) }
  t.after(() => { globalThis.fetch = realFetch })
  install(rt)
  const asked = await rt.readUiPrefs()
  assert.equal(asked.onboarding, null)
  assert.equal(asked.onboardingAlways, true)
  assert.deepEqual(asked.seen, { b1: 5 }, 'read marks stay')
  await rt.saveUiPrefs({ onboarding: { uses: [], industry: 'media', who: null } })
  assert.equal(restarts, 1)
  assert.equal((await rt.readUiPrefs()).onboarding.industry, 'media')
  await rt.saveUiPrefs({ onboarding: { uses: [], industry: 'media', who: null, introSeen: true } })
  assert.equal(restarts, 1, 'only the first answer of a launch starts over')
  await rt.qiaoOnboardingSettled?.()
  assert.equal(calls, 0, 'a test run sends nothing to the knowledge base, nor to the user memory')
  // Without the switch nothing changes.
  const plain = { config: {}, readUiPrefs: async () => prefs, saveUiPrefs: async (patch) => patch, warn: () => {} }
  install(plain)
  assert.equal((await plain.readUiPrefs()).onboardingAlways, undefined)
})

// A Bot hands Qiao's browser to the user with browser_tab_handoff
// (qiao/browser-handoff.js): a card marked `handoff` in its chat, its turn
// ends, and the user's "done" or "skip" reaches it like an answer to a
// question card. Through the built bundle (dist/qiao) on fake dsh agents.
//
//   vendor/dsh/node --test scripts/qiao-bot/browser-handoff.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { handoffCard, handoffDescription } from '../../internal/app/plugins/qiao-bot/qiao/browser-handoff.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '助理', model: 'deepseek/v4', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: '阿岚', role: '市场', instructions: '', createdAt: 2 },
  },
  rooms: {
    r1: { id: 'r1', name: '周报群', named: true, members: ['m1', 'b2'], admin: 'm1', mode: 'everyone', sessions: { b2: 'g2' }, seq: 0, log: [] },
  },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

function start({ browser = true, cloud = false } = {}) {
  // The tool registers only where the shell serves the built-in browser (hasBrowser).
  if (browser) Object.assign(process.env, { QIAO_BROWSER_API: 'http://127.0.0.1:1/browser', QIAO_BROWSER_TOKEN: 'tok' })
  else for (const key of ['QIAO_BROWSER_API', 'QIAO_BROWSER_TOKEN']) delete process.env[key]
  // The cloud computer's browser service (cmd/qiao-browserd): no password card there yet.
  if (cloud) Object.assign(process.env, { QIAO_CLOUD_COMPUTER: '1', QIAO_BROWSER_CREDENTIAL: 'off' })
  else for (const key of ['QIAO_CLOUD_COMPUTER', 'QIAO_BROWSER_CREDENTIAL']) delete process.env[key]
  const home = mkdtempSync(join(tmpdir(), 'qiao-handoff-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const ctx = fakeContext()
  const delivered = new Map()
  const agentOf = id => ({
    id,
    session: { id },
    inbox: { nextTurn: [], nextStep: [], remove: () => false },
    followup(message) { delivered.set(id, [...(delivered.get(id) ?? []), message]) },
    steer() {},
    cancel() {},
  })
  Object.assign(ctx, {
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {}, get: () => undefined },
  })
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (route) => { ctx.route = route; return register(route) }
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  const call = async (endpoint, payload) => (await ctx.route.fetch(new Request('http://localhost/api/bot', {
    method: 'POST', body: JSON.stringify({ endpoint, payload }),
  }))).json()
  let concluded = 0
  const handoff = (args, caller = 'm1') => ctx.registeredTools.get('browser_tab_handoff').execute(args, { agent: { id: caller }, callId: 'c1', concludeTurn: () => { concluded++ } })
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { rt, ctx, call, handoff, delivered, concludedCount: () => concluded, stop }
}

test('the card speaks the note\'s language and keeps what the page draws from', () => {
  const zh = handoffCard({ reason: 'login', site: 'xiaohongshu.com', note: '用小红书账号扫码登录' }, 'c1')
  assert.equal(zh.question, '需要你在浏览器里登录：xiaohongshu.com')
  assert.deepEqual(zh.options.map(o => o.label), ['已完成', '跳过'])
  assert.deepEqual(zh.handoff, { reason: 'login', site: 'xiaohongshu.com' })
  assert.equal(zh.callId, 'c1')
  assert.equal(zh.detail, '用小红书账号扫码登录')
  const en = handoffCard({ reason: 'captcha', site: 'example.com', note: 'Solve the slider' })
  assert.equal(en.question, 'You need to pass a check in the browser: example.com')
  assert.deepEqual(en.options.map(o => o.label), ['Done', 'Skip'])
  assert.equal(handoffCard({ reason: 'nonsense' }).handoff.reason, 'other')
})

test('a Bot\'s handoff puts the card in its chat and ends its turn; the answer reaches it', async (t) => {
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  const told = await team.handoff({ reason: 'login', site: 'xiaohongshu.com', note: '扫码登录' })
  assert.match(told, /card is on screen/)
  assert.equal(team.concludedCount(), 1)
  const card = team.rt.state.questions.m1
  assert.equal(card.handoff.reason, 'login')
  const roster = await team.call('state', { since: -1 })
  assert.equal(roster.value.questions.m1.handoff.site, 'xiaohongshu.com', 'the page sees the handoff mark')
  const answered = await team.call('answer-question', { sessionId: 'm1', questionId: card.id, answer: { selected: ['已完成'] } })
  assert.equal(answered.ok, true, JSON.stringify(answered))
  assert.equal(team.rt.state.questions.m1, undefined)
  const text = team.delivered.get('m1')?.[0]?.content?.[0]?.text ?? ''
  assert.match(text, /answer_to_pending_question/)
  assert.match(text, /已完成/)
  assert.match(text, /需要你在浏览器里登录/)
})

test('in a group or outside the team the Bot is told to ask in its message', async (t) => {
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  assert.match(await team.handoff({ reason: 'login' }, 'g2'), /only works in your own chat/)
  assert.match(await team.handoff({ reason: 'login' }, 'stranger'), /Only Bots on the team/)
  assert.deepEqual(Object.keys(team.rt.state.questions), [])
})

test('a browser handed back wakes the Bot that waited for it with a hidden note, unless a card asked', async (t) => {
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  const back = await team.call('browser-handed-back', { sessionId: 'm1' })
  assert.equal(back.ok, true, JSON.stringify(back))
  assert.equal(back.value, true)
  const note = team.delivered.get('m1')?.at(-1)
  assert.equal(note?.source?.kind, 'qiao-browser')
  assert.match(note?.content?.[0]?.text ?? '', /handed your browser back/)
  // A member's Session in a group counts too; strangers do not.
  assert.equal((await team.call('browser-handed-back', { sessionId: 'g2' })).value, true)
  assert.equal((await team.call('browser-handed-back', { sessionId: 'nobody' })).value, false)
  // With a handoff card open, the card's answer is the note.
  await team.handoff({ reason: 'login', site: 'a.example' })
  const before = team.delivered.get('m1').length
  assert.equal((await team.call('browser-handed-back', { sessionId: 'm1' })).value, false)
  assert.equal(team.delivered.get('m1').length, before)
})

test('without a built-in browser (the cloud computer) neither browser_tab_handoff nor browser_tab_credential is registered', async (t) => {
  const team = start({ browser: false })
  t.after(team.stop)
  await team.rt.load()
  assert.equal(team.ctx.registeredTools.has('browser_tab_handoff'), false)
  assert.equal(team.ctx.registeredTools.has('browser_tab_credential'), false)
  // The page's handback still answers (nothing waits on it).
  assert.equal((await team.call('browser-handed-back', { sessionId: 'nobody' })).value, false)
})

test('on the cloud computer the handoff is there, the password card is not, and the Bot hears QR sign-in cannot work', async (t) => {
  const team = start({ cloud: true })
  t.after(team.stop)
  await team.rt.load()
  assert.equal(team.ctx.registeredTools.has('browser_tab_handoff'), true)
  assert.equal(team.ctx.registeredTools.has('browser_tab_credential'), false)
  const description = team.ctx.registeredTools.get('browser_tab_handoff').description
  assert.match(description, /QR-code sign-in cannot work/)
  assert.match(description, /SMS-code or password sign-in/)
  assert.match(description, /on their phone/)
  assert.doesNotMatch(description, /browser_tab_credential/)
  assert.doesNotMatch(description, /beside/)
  assert.match(await team.handoff({ reason: 'login', site: 'jd.com', note: '用短信验证码登录' }), /on their phone/)
})

test('the desktop description stays as it was', () => {
  const desktop = handoffDescription({ QIAO_BROWSER_API: 'http://127.0.0.1:1/browser', QIAO_BROWSER_TOKEN: 'tok' })
  assert.match(desktop, /opens the browser beside it/)
  assert.match(desktop, /use browser_tab_credential instead/)
  assert.doesNotMatch(desktop, /QR-code sign-in cannot work/)
  // The card off without the cloud (a shell that sets the switch): no card in the text either.
  assert.doesNotMatch(handoffDescription({ QIAO_BROWSER_API: 'x', QIAO_BROWSER_TOKEN: 'y', QIAO_BROWSER_CREDENTIAL: 'off' }), /browser_tab_credential/)
})

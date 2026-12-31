// The password card (qiao/browser-credential.js, Bot spec §33): a Bot asks for an
// account and password (or a one-time code) with a card; the page's answer goes
// straight to the shell's loopback endpoint as credential-fill and never into the
// chat, the Session or state.json. The Bot hears the fields were filled, account masked.
//
//   vendor/dsh/node --test scripts/qiao-bot/browser-credential.test.mjs
import { PLUGIN } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { credentialCard, filledText } from '../../internal/app/plugins/qiao-bot/qiao/browser-credential.js'

const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '助理', model: 'deepseek/v4', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: '书禾', role: '上架', instructions: '', createdAt: 2 },
  },
  rooms: {
    r1: { id: 'r1', name: '上架群', named: true, members: ['m1', 'b2'], admin: 'm1', mode: 'everyone', sessions: { b2: 'g2' }, seq: 0, log: [] },
  },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

const SECRET = 'example-pass1.'

/** The shell's endpoint, answering like browser_credentials.go. */
async function shell(page = { open: true, host: 'open.example.com', user: true, password: true, code: false, saved: [] }) {
  const seen = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const got = { auth: req.headers.authorization, ...JSON.parse(body) }
      seen.push(got)
      res.setHeader('Content-Type', 'application/json')
      const value = got.op === 'credential-page' ? page
        : got.op === 'credential-fill' ? (got.credential.kind === 'code' ? { host: page.host, filled: ['code'] } : { host: page.host, filled: ['username', 'password'], username: '138****0000', saved: got.credential.save === true })
          : got.op === 'credential-list' ? [{ id: 'abcdef0123456789', host: 'open.example.com', username: '13800000000', savedAt: 1 }]
            : true
      res.end(JSON.stringify({ ok: true, value }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  process.env.QIAO_BROWSER_API = `http://127.0.0.1:${server.address().port}/browser`
  process.env.QIAO_BROWSER_TOKEN = 'tok'
  return { seen, close: () => new Promise(resolve => server.close(resolve)), set: (next) => { page = next } }
}

function start() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-cred-'))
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
  const ask = (args, caller = 'm1') => ctx.registeredTools.get('browser_tab_credential').execute(args, { agent: { id: caller, session: { id: caller } }, callId: 'c1', concludeTurn: () => { concluded++ } })
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  // The tools/post-execute waterfall, as dsh runs it after a browser tool.
  const after = async (name, value, caller = 'm1') => {
    const chain = ctx.listeners.get('tools/post-execute') ?? []
    let ended = 0
    const exec = { name, arguments: {}, callId: 'o1', agent: { id: caller, session: { id: caller } }, signal: new AbortController().signal, concludeTurn: () => { ended++ } }
    const result = { isError: false, value, content: [{ type: 'text', text: 'page' }] }
    const run = i => i >= chain.length ? Promise.resolve({ kind: 'accept' }) : chain[i](exec, result, () => run(i + 1))
    const decision = await run(0)
    return { decision, ended }
  }
  return { rt, home, call, ask, after, delivered, concludedCount: () => concluded, stop }
}

test('the card names the host the shell will type into, in the note\'s language', () => {
  const zh = credentialCard({ kind: 'password', note: '填好我来点登录' }, { host: 'open.example.com', user: true }, 'c1')
  assert.equal(zh.question, '在 open.example.com 填账号密码')
  assert.deepEqual(zh.credential, { kind: 'password', host: 'open.example.com', account: true })
  assert.deepEqual(zh.options, [{ label: '取消' }])
  const en = credentialCard({ kind: 'code', note: 'The SMS code' }, { host: 'a.com' })
  assert.equal(en.question, 'Enter the code for a.com')
  assert.equal(en.options[0].label, 'Cancel')
  assert.equal(filledText(zh, { filled: ['username', 'password'], username: '138****0000', saved: true }), '已经填进登录页：账号 138****0000 和 密码，密码已存进系统钥匙串，下次可以直接用')
})

test('the answer goes to the shell only; the Bot hears it was filled, never the password', async (t) => {
  const browser = await shell()
  t.after(browser.close)
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  assert.match(await team.ask({ kind: 'password', note: 'OPPO 开放平台' }), /card is on screen/)
  assert.equal(team.concludedCount(), 1)
  const card = team.rt.state.questions.m1
  assert.equal(card.credential.host, 'open.example.com')
  const roster = await team.call('state', { since: -1 })
  assert.equal(roster.value.questions.m1.credential.kind, 'password', 'the page sees the card')

  const stale = await team.call('credential-submit', { sessionId: 'm1', questionId: 'nope', username: 'u', password: SECRET })
  assert.equal(stale.ok, false)
  const done = await team.call('credential-submit', { sessionId: 'm1', questionId: card.id, username: '13800000000', password: SECRET, save: true })
  assert.equal(done.ok, true, JSON.stringify(done))
  const fill = browser.seen.find(item => item.op === 'credential-fill')
  assert.deepEqual(fill.credential, { kind: 'password', username: '13800000000', password: SECRET, save: true, host: 'open.example.com' })
  assert.equal(fill.session, 'm1')
  // 页面按 Bot 认（和 browser_tab_* 工具同一个页面）。
  assert.equal(fill.key, 'bot:m1')
  assert.equal(browser.seen.find(item => item.op === 'credential-page').key, 'bot:m1')
  assert.equal(fill.auth, 'Bearer tok')
  assert.equal(team.rt.state.questions.m1, undefined)
  const text = team.delivered.get('m1')?.[0]?.content?.[0]?.text ?? ''
  assert.match(text, /已经填进登录页/)
  assert.match(text, /138\*\*\*\*0000/)
  // The user's own answer: a Bot on a local agent goes on with it (local-agents spec §9.5).
  assert.equal(team.delivered.get('m1')?.[0]?.source?.qiaoOwner, true)
  assert.doesNotMatch(text, /example-pass1|13800000000/)
  await team.rt.save()
  assert.doesNotMatch(readFileSync(join(team.home, 'state.json'), 'utf8'), /example-pass1/)
})

test('a code card fills the code; cancel answers like any card', async (t) => {
  const browser = await shell({ open: true, host: 'a.com', user: true, password: false, code: true, saved: [] })
  t.after(browser.close)
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  await team.ask({ kind: 'code', note: '短信验证码' })
  const card = team.rt.state.questions.m1
  const done = await team.call('credential-submit', { sessionId: 'm1', questionId: card.id, code: ' 866999 ' })
  assert.equal(done.ok, true, JSON.stringify(done))
  assert.equal(browser.seen.at(-1).credential.code, '866999')
  assert.equal(browser.seen.at(-1).credential.host, 'a.com', 'the code goes to the site the card asked about')
  assert.match(team.delivered.get('m1')[0].content[0].text, /验证码已经填进页面/)

  await team.ask({ kind: 'code' })
  const again = team.rt.state.questions.m1
  const cancelled = await team.call('answer-question', { sessionId: 'm1', questionId: again.id, answer: { selected: ['取消'] } })
  assert.equal(cancelled.ok, true)
  assert.match(team.delivered.get('m1').at(-1).content[0].text, /取消/)
})

test('no card without the page for it, in a group, or with a password already kept', async (t) => {
  const browser = await shell({ open: false })
  t.after(browser.close)
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  assert.match(await team.ask({ kind: 'password' }), /browser_tab_open first/)
  browser.set({ open: true, host: 'a.com', user: false, password: false, code: false, saved: [] })
  assert.match(await team.ask({ kind: 'password' }), /no account or password box/)
  assert.match(await team.ask({ kind: 'code' }), /no box for a code/)
  browser.set({ open: true, host: 'a.com', user: true, password: true, code: false, saved: ['138****0000'] })
  assert.match(await team.ask({ kind: 'password' }), /action "login"/)
  assert.match(await team.ask({ kind: 'password' }, 'g2'), /only works in your own chat/)
  assert.deepEqual(Object.keys(team.rt.state.questions), [])
  assert.match(await team.ask({ kind: 'password', again: true }), /card is on screen/)
})

test('a sign-in page puts the card up by itself and ends the turn; once per site, not with a password kept, not in a group', async (t) => {
  const browser = await shell({ open: true, host: 'open.example.com', user: true, password: true, code: false, saved: [] })
  t.after(browser.close)
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  const page = { url: 'https://open.example.com/login', text: '登录', password: true }

  const { decision, ended } = await team.after('browser_tab_observe', page)
  assert.equal(ended, 1, 'the turn ends')
  const card = team.rt.state.questions.m1
  assert.equal(card.credential.host, 'open.example.com')
  assert.equal(card.callId, 'o1')
  assert.deepEqual(decision.value, page, 'the page stays the result')
  assert.match(decision.additionalContexts.at(-1).content[0].text, /put the password card on screen/)

  // A card up: no second one, and no shell call for it.
  const asked = browser.seen.length
  assert.equal((await team.after('browser_tab_observe', page)).ended, 0)
  assert.equal(browser.seen.length, asked)
  // Cancelled: the next look at the same site does not bring it back.
  await team.call('answer-question', { sessionId: 'm1', questionId: card.id, answer: { selected: ['取消'] } })
  assert.equal(team.rt.state.questions.m1, undefined)
  assert.equal((await team.after('browser_tab_open', page)).ended, 0)
  assert.equal(team.rt.state.questions.m1, undefined)
  // Another site does get one.
  browser.set({ open: true, host: 'b.com', user: true, password: true, code: false, saved: [] })
  assert.equal((await team.after('browser_tab_open', page)).ended, 1)
  assert.equal(team.rt.state.questions.m1.credential.host, 'b.com')
  delete team.rt.state.questions.m1

  // Not: a saved password (the Bot uses action "login"), no password box, another tool, a group.
  browser.set({ open: true, host: 'c.com', user: true, password: true, code: false, saved: ['138****0000'] })
  assert.equal((await team.after('browser_tab_observe', page)).ended, 0)
  browser.set({ open: true, host: 'd.com', user: true, password: true, code: false, saved: [] })
  const before = browser.seen.length
  assert.equal((await team.after('browser_tab_observe', { ...page, password: false })).ended, 0)
  assert.equal((await team.after('browser_tab_act', page)).ended, 0)
  assert.equal(browser.seen.length, before, 'no shell call when the page has no password box or for other tools')
  assert.equal((await team.after('browser_tab_observe', page, 'g2')).ended, 0)
  assert.deepEqual(Object.keys(team.rt.state.questions), [])
})

test('no card by itself right after one the Bot asked for, nor while Qiao holds the password for the site', async (t) => {
  const browser = await shell({ open: true, host: 'a.com', user: true, password: true, code: false, saved: [] })
  t.after(browser.close)
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  const page = { url: 'https://a.com/login', text: '登录', password: true }
  // The Bot asks with the tool; the user fills it without saving; the Bot looks again before clicking sign in.
  await team.ask({ kind: 'password' })
  const card = team.rt.state.questions.m1
  assert.equal((await team.call('credential-submit', { sessionId: 'm1', questionId: card.id, username: 'u', password: SECRET })).ok, true)
  assert.equal((await team.after('browser_tab_observe', page)).ended, 0, 'the filled page does not bring another card')
  assert.equal(team.rt.state.questions.m1, undefined)
  // Two-step sign-in: the password page of a site whose password Qiao holds (pending).
  browser.set({ open: true, host: 'b.com', user: false, password: true, code: false, saved: [], pending: true })
  assert.equal((await team.after('browser_tab_observe', page)).ended, 0)
  assert.equal(team.rt.state.questions.m1, undefined)
})

test('the settings page lists and deletes through the shell', async (t) => {
  const browser = await shell()
  t.after(browser.close)
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  const list = await team.call('credentials', {})
  assert.equal(list.value[0].host, 'open.example.com')
  assert.equal((await team.call('credential-delete', { id: 'abcdef0123456789' })).ok, true)
  assert.deepEqual(browser.seen.at(-1).credential, { id: 'abcdef0123456789' })
  assert.equal(browser.seen.at(-1).key, undefined, 'the settings list is no Bot\'s page')
  assert.equal((await team.call('credential-delete', { id: '../x' })).ok, false)
})

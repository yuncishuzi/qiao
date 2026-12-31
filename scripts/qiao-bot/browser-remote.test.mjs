// A Bot's browser worked from a phone or another computer (qiao/browser-remote.js,
// Bot spec §27): api/bot browser-remote checks the Session is the Bot's and passes
// the op on to the shell's loopback endpoint as remote-<op> with only that op's fields.
//
//   vendor/dsh/node --test scripts/qiao-bot/browser-remote.test.mjs
import { PLUGIN } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { remoteArgs } from '../../internal/app/plugins/qiao-bot/qiao/browser-remote.js'

const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)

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

/** The shell's endpoint: records what it got, answers like browser_remote.go. */
async function shell(answer = () => ({ ok: true, value: { state: { url: 'https://a.com/', takenOver: true, remote: 'iPhone' } } })) {
  const seen = []
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const got = { auth: req.headers.authorization, ...JSON.parse(body) }
      seen.push(got)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(answer(got)))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}/browser`, seen, close: () => new Promise(resolve => server.close(resolve)) }
}

function start() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-bremote-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const ctx = fakeContext()
  const agentOf = id => ({ id, session: { id }, inbox: { nextTurn: [], nextStep: [], remove: () => false }, followup() {}, steer() {}, cancel() {} })
  Object.assign(ctx, {
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {}, get: () => undefined },
  })
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { rt, stop }
}

test('each op passes on only its own fields', () => {
  assert.deepEqual(remoteArgs('tap', { x: 10, y: 20, script: 'alert(1)' }), { x: 10, y: 20 })
  assert.deepEqual(remoteArgs('hold', { device: 'spoofed' }, { name: '我的 iPhone' }), { device: '我的 iPhone' })
  assert.deepEqual(remoteArgs('hold', {}, undefined), { device: 'This computer' })
  assert.deepEqual(remoteArgs('frame', { maxWidth: 720.4, after: 'abc', url: 'x' }), { maxWidth: 720, after: 'abc' })
  assert.deepEqual(remoteArgs('drag', { from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, durationMs: 600 }), { from: { x: 1, y: 2 }, to: { x: 3, y: 4 }, durationMs: 600 })
  assert.throws(() => remoteArgs('tap', { x: 'a', y: 1 }), /x and y/)
  assert.deepEqual(remoteArgs('pointer', { phase: 'move', x: 1, y: 2, extra: 1 }), { phase: 'move', x: 1, y: 2 })
  assert.throws(() => remoteArgs('pointer', { phase: 'hover', x: 1, y: 2 }), /phase/)
  assert.throws(() => remoteArgs('text', { text: '' }), /empty/)
  assert.deepEqual(remoteArgs('files', { paths: ['/Users/a/x.pdf'], script: 1 }), { paths: ['/Users/a/x.pdf'] })
  assert.deepEqual(remoteArgs('files', {}), { paths: [] }, 'no paths cancels the chooser')
  assert.throws(() => remoteArgs('files', { paths: [1] }), /paths/)
  assert.throws(() => remoteArgs('files', { paths: Array(51).fill('/a') }), /paths/)
  // 带上是谁的尺寸：电脑侧栏写「某某正在看这个网页」（用户 12-11）
  assert.deepEqual(remoteArgs('size', { w: 1199.6, h: 674.4, x: 1, url: 'x' }, { name: '我的 iPhone' }), { w: 1200, h: 674, device: '我的 iPhone' })
  assert.deepEqual(remoteArgs('unsize', { w: 1 }), {})
  // 手机捏小：那台电脑把网页缩小（用户 12-11）
  assert.deepEqual(remoteArgs('zoom', { zoom: 0.6666, x: 1 }), { zoom: 0.67 })
  assert.throws(() => remoteArgs('zoom', { zoom: 0.2 }), /zoom needs/)
  assert.throws(() => remoteArgs('zoom', { zoom: 1.5 }), /zoom needs/)
  // 左右滑（比手机宽的网页）
  assert.deepEqual(remoteArgs('scroll', { dx: -120, x: 1 }), { dx: -120 })
  assert.deepEqual(remoteArgs('scroll', { dy: 80 }), { dy: 80 })
  assert.throws(() => remoteArgs('scroll', {}), /dy or dx/)
  assert.throws(() => remoteArgs('size', { w: 100, h: 674 }), /size needs/)
  assert.throws(() => remoteArgs('size', { w: 1200, h: 5000 }), /size needs/)
  assert.throws(() => remoteArgs('size', { w: '1200', h: 674 }), /size needs/)
})

test('the page size the device shows goes to the shell as remote-size', async () => {
  const sh = await shell()
  process.env.QIAO_BROWSER_API = sh.url
  const { rt, stop } = start()
  try {
    await rt.browserRemote({ botId: 'm1', sessionId: 'm1', op: 'size', w: 1180, h: 664, quality: 1 }, { name: 'MacBook' })
    assert.deepEqual(sh.seen.map(s => [s.session, s.op, s.remote]), [['m1', 'remote-size', { w: 1180, h: 664, device: 'MacBook' }]])
  } finally {
    await stop()
    await sh.close()
  }
})

test('a phone holds and taps the Bot\'s tab through the shell', async () => {
  const sh = await shell()
  process.env.QIAO_BROWSER_API = sh.url
  process.env.QIAO_BROWSER_TOKEN = 'tok'
  const { rt, stop } = start()
  try {
    const held = await rt.browserRemote({ botId: 'm1', sessionId: 'm1', op: 'hold' }, { device: 'p1', name: '我的 iPhone', platform: 'ios' })
    assert.equal(held.state.remote, 'iPhone')
    await rt.browserRemote({ botId: 'b2', sessionId: 'g2', op: 'tap', x: 5, y: 6 }, { name: 'iPhone' })
    assert.deepEqual(sh.seen.map(s => [s.auth, s.session, s.op, s.remote]), [
      ['Bearer tok', 'm1', 'remote-hold', { device: '我的 iPhone' }],
      ['Bearer tok', 'g2', 'remote-tap', { x: 5, y: 6 }],
    ])
    // 页面按 Bot 认：私聊和群里座位是同一个 Bot 的同一个页面。
    assert.deepEqual(sh.seen.map(s => s.key), ['bot:m1', 'bot:b2'])
  } finally {
    await stop()
    await sh.close()
  }
})

test('only the Bot\'s own Sessions, only the listed ops', async () => {
  const sh = await shell()
  process.env.QIAO_BROWSER_API = sh.url
  const { rt, stop } = start()
  try {
    await assert.rejects(rt.browserRemote({ botId: 'm1', sessionId: 'b2', op: 'frame' }), { code: 'bot/invalid' })
    await assert.rejects(rt.browserRemote({ botId: 'm1', sessionId: 'g2', op: 'frame' }), { code: 'bot/invalid' })
    await assert.rejects(rt.browserRemote({ botId: 'm1', sessionId: 'm1', op: 'eval' }), { code: 'bot/invalid' })
    await assert.rejects(rt.browserRemote({ botId: 'nobody', sessionId: 'm1', op: 'frame' }), { code: 'bot/not-found' })
    assert.equal(sh.seen.length, 0)
  } finally {
    await stop()
    await sh.close()
  }
})

test('the shell\'s refusals keep their code; no shell browser is unavailable', async () => {
  const sh = await shell(() => ({ ok: false, error: 'remote/taken-back：电脑上收回了这个浏览器' }))
  process.env.QIAO_BROWSER_API = sh.url
  const { rt, stop } = start()
  try {
    await assert.rejects(rt.browserRemote({ botId: 'm1', sessionId: 'm1', op: 'tap', x: 1, y: 1 }), { code: 'bot/browser-taken-back', message: /电脑上收回了/ })
    delete process.env.QIAO_BROWSER_API
    await assert.rejects(rt.browserRemote({ botId: 'm1', sessionId: 'm1', op: 'frame' }), { code: 'bot/unavailable' })
  } finally {
    await stop()
    await sh.close()
  }
})

test('a hand-back from the phone the Bot waited for wakes the Bot without the computer\'s page', async () => {
  const sh = await shell(({ op }) => ({ ok: true, value: { state: {}, waited: op === 'remote-release' } }))
  process.env.QIAO_BROWSER_API = sh.url
  const { rt, stop } = start()
  try {
    const woken = []
    rt.browserHandedBack = async (id) => { woken.push(id); return true }
    await rt.browserRemote({ botId: 'm1', sessionId: 'm1', op: 'release' }, { name: 'iPhone' })
    assert.deepEqual(woken, ['m1'])
  } finally {
    await stop()
    await sh.close()
  }
})

test('a Bot\'s chat and its group seats share one browser key; other Sessions have none', async () => {
  const { rt, stop } = start()
  try {
    await rt.load()
    assert.equal(rt.browserKeyOf('m1'), 'bot:m1')
    assert.equal(rt.browserKeyOf('b2'), 'bot:b2')
    assert.equal(rt.browserKeyOf('g2'), 'bot:b2', 'the group seat uses the Bot\'s page')
    assert.equal(rt.browserKeyOf('agent-session'), undefined)
    assert.equal(rt.browserPlaceOf('g2'), '群「周报群」')
    assert.equal(rt.browserPlaceOf('m1'), '私聊')
    assert.equal(rt.browserPlaceOf('agent-session'), undefined)
    // dsh-qiao-browser 经全局的桥拿同一个键。
    const bridge = globalThis[Symbol.for('qiao.bot')]
    assert.equal(bridge?.browserKeyOf?.('g2'), 'bot:b2')
    assert.equal(bridge?.browserPlaceOf?.('m1'), '私聊')
  } finally {
    await stop()
  }
})

test('a hand-back from the phone wakes the Session that waited, which may be the Bot\'s group seat', async () => {
  const sh = await shell(({ op }) => ({ ok: true, value: { state: {}, waited: op === 'remote-release', session: 'g2' } }))
  process.env.QIAO_BROWSER_API = sh.url
  const { rt, stop } = start()
  try {
    const woken = []
    rt.browserHandedBack = async (id) => { woken.push(id); return true }
    await rt.browserRemote({ botId: 'b2', sessionId: 'b2', op: 'release' }, { name: 'iPhone' })
    assert.deepEqual(woken, ['g2'])
  } finally {
    await stop()
    await sh.close()
  }
})

test('the phone\'s 交还 (notify) tells the Bot even when it had not stopped; a plain release does not', async () => {
  const sh = await shell(() => ({ ok: true, value: { state: {}, waited: false } }))
  process.env.QIAO_BROWSER_API = sh.url
  const { rt, stop } = start()
  try {
    const woken = []
    rt.browserHandedBack = async (id) => { woken.push(id); return true }
    await rt.browserRemote({ botId: 'm1', sessionId: 'm1', op: 'release' }, { name: 'iPhone' })
    assert.deepEqual(woken, [], 'closing the sheet wakes nobody')
    await rt.browserRemote({ botId: 'm1', sessionId: 'm1', op: 'release', notify: true }, { name: 'iPhone' })
    assert.deepEqual(woken, ['m1'])
  } finally {
    await stop()
    await sh.close()
  }
})

// 用户 12-11「agent 模式下手机上看不了浏览器」：Agent 会话的页面按会话本身（不带 Bot 的页面键），Bot 的会话不走这条
test('a phone works an Agent Session\'s own page; Bot Sessions and bad ids are refused', async () => {
  const sh = await shell(({ op }) => (op === 'remote-state' ? { ok: false, error: 'remote/no-tab：浏览器已经关了' } : { ok: true, value: { state: { url: 'https://a.com/', remote: 'iPhone' } } }))
  process.env.QIAO_BROWSER_API = sh.url
  process.env.QIAO_BROWSER_TOKEN = 'tok'
  const { rt, stop } = start()
  try {
    const held = await rt.agentBrowserRemote({ sessionId: 'session-abc', op: 'hold' }, { device: 'p1', name: '我的 iPhone' })
    assert.equal(held.state.remote, 'iPhone')
    assert.deepEqual(sh.seen.map(s => [s.session, s.key, s.op, s.remote]), [['session-abc', undefined, 'remote-hold', { device: '我的 iPhone' }]])
    await assert.rejects(rt.agentBrowserRemote({ sessionId: 'session-abc', op: 'state' }), { code: 'bot/browser-no-tab' })
    await assert.rejects(rt.agentBrowserRemote({ sessionId: 'm1', op: 'frame' }), { code: 'bot/invalid' }, 'a Bot\'s chat goes through browserRemote')
    await assert.rejects(rt.agentBrowserRemote({ sessionId: 'bot:m1', op: 'frame' }), { code: 'bot/invalid' }, 'not a page key')
    await assert.rejects(rt.agentBrowserRemote({ sessionId: '', op: 'frame' }), { code: 'bot/invalid' })
    await assert.rejects(rt.agentBrowserRemote({ sessionId: 'session-abc', op: 'eval' }), { code: 'bot/invalid' })
    assert.equal(sh.seen.length, 2)
  } finally {
    await stop()
    await sh.close()
  }
})

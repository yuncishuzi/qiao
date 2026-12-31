// One piece of work runs once (qiao/one-run.js, Bot spec §39.5): a member that already
// has open work from the Main Bot for the same request, in its own chat or in a group,
// does not get a second run started in another place. The cases are the team log of
// 2026-11-21 to 11-25.
//
//   vendor/dsh/node --test scripts/qiao-bot/one-run.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../../internal/app/plugins/qiao-bot/index.js'
import { normalized, sameText } from '../../internal/app/plugins/qiao-bot/qiao/one-run.js'
import { fakeContext } from './fake-ctx.js'

// 小巧 leads; 苏木 and 陆离 are members of 「Qiao 迭代小组」 (seats gb, gc).
const seed = () => ({
  version: 1,
  mainBotIds: ['a'],
  bots: {
    a: { id: 'a', name: '小巧', role: '团队负责人', sessionId: 'a', createdAt: 1 },
    b: { id: 'b', name: '苏木', role: '架构', sessionId: 'b', createdAt: 2 },
    c: { id: 'c', name: '陆离', role: '复核', sessionId: 'c', createdAt: 3 },
  },
  rooms: { r1: { id: 'r1', name: 'Qiao 迭代小组', members: ['a', 'b', 'c'], mode: 'admin', admin: 'a', named: true, sessions: { a: 'ga', b: 'gb', c: 'gc' }, log: [], seq: 0, seen: {} } },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
  prefs: {},
  revision: 0,
})

async function start(t) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-one-run-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(seed()))
  const ctx = fakeContext()
  const agents = new Map()
  const agentOf = (sessionId) => {
    if (!agents.has(sessionId)) {
      const calls = []
      const nextStep = []
      const nextTurn = []
      const inbox = {
        nextStep,
        nextTurn,
        remove(id) {
          for (const list of [nextStep, nextTurn]) {
            const at = list.findIndex(message => message.id === id)
            if (at !== -1) { list.splice(at, 1); return true }
          }
          return false
        },
      }
      const keep = list => message => { calls.push(message); list.push(message) }
      agents.set(sessionId, { id: sessionId, session: { id: sessionId }, calls, inbox, followup: keep(nextTurn), steer: keep(nextStep), inject: keep(nextStep), cancel() {} })
    }
    return agents.get(sessionId)
  }
  Object.assign(ctx, {
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { create: async () => ({ sessionId: 's1' }), resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const rt = createRuntime(ctx, { home })
  t.after(async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  let seq = 0
  const turns = new Map()
  const emit = (id, type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener({ id }, { type, seq: ++seq, time: Date.now(), data })
    }
  }
  const tool = (name, args, sessionId = 'a') => ctx.registeredTools.get(name).execute(args, { agent: { id: sessionId } })
  // A turn of a Session: opened by the user, or by a message from the team (`source`).
  const turn = (sessionId, source = { kind: 'user' }, text = '…') => {
    const number = (turns.get(sessionId) ?? 0) + 1
    turns.set(sessionId, number)
    emit(sessionId, 'turn/start', { turn: number })
    emit(sessionId, 'user/message', { content: [{ type: 'text', text }], source })
  }
  const end = (sessionId) => emit(sessionId, 'turn/end', { turn: turns.get(sessionId), reason: { kind: 'completed' } })
  await tool('list_bots', {})
  const posts = () => agentOf('r1').calls.map(message => message.content[0].text)
  return { rt, ctx, agentOf, emit, tool, turn, end, posts }
}

const QUERY = '只读查生产库（k3s 命名空间 kb），不要改任何数据。要 balance_settings 那一行的 cents_per_credit、min_topup_cents，原样贴数值。'

test('2026-11-23: message_bot, then the same work posted in the group in that turn, runs once (in the own chat)', async (t) => {
  const h = await start(t)
  h.turn('a', { kind: 'user' }, '充值 500 元大概能用多少 token？')
  assert.match(await h.tool('message_bot', { to: '苏木', message: QUERY }), /^Delivered to 苏木/)
  await assert.rejects(h.tool('post_to_group', { group: 'Qiao 迭代小组', message: `@苏木 ${QUERY}` }),
    /^Error: Not posted in "Qiao 迭代小组"\. 苏木 was not called: it already works on this in its own chat, where you sent it in this turn/)
  assert.deepEqual(h.posts(), [], 'nothing reached the group')
  assert.equal(h.agentOf('b').calls.length, 1, 'one run, in its own chat')
})

test('a post that also calls others goes on without the member already at it, who is only mentioned', async (t) => {
  const h = await start(t)
  h.turn('a')
  await h.tool('message_bot', { to: '苏木', message: QUERY })
  const result = await h.tool('post_to_group', { group: 'Qiao 迭代小组', message: `@苏木 @陆离 ${QUERY}` })
  assert.match(result, /^Posted in "Qiao 迭代小组"\./)
  assert.match(result, /苏木 was not called: it already works on this in its own chat/)
  const [post] = h.posts()
  assert.match(post, /苏木 @陆离/)
  assert.doesNotMatch(post, /@苏木/)
})

test('2026-11-24: a later turn that sends a member an addition and posts it in the group too sends it once', async (t) => {
  const h = await start(t)
  h.turn('a', { kind: 'user' }, 'windows 下插件页打开一直在加载，怎么回事')
  await h.tool('message_bot', { to: '苏木', message: '只查不改：插件页一直加载，查扩展页接管和扫描缓存。' })
  h.end('a')
  // The user's next message is a turn of its own; the lead hands the new fact on both ways.
  h.turn('a', { kind: 'user' }, '我刚才换了台电脑，可以打开')
  assert.match(await h.tool('message_bot', { to: '苏木', message: '补充一条新事实：换台电脑能打开，收窄到单机原因。' }), /^Delivered to 苏木/)
  await assert.rejects(h.tool('post_to_group', { group: 'Qiao 迭代小组', message: '@苏木 刚才私聊发你的那条，以这里为准。换台电脑能打开，收窄到单机原因。' }), /^Error: Not posted/)
  assert.deepEqual(h.posts(), [])
})

test('a later turn of the same request: a repeat in the group is not posted, an addition goes into the own chat', async (t) => {
  const h = await start(t)
  h.turn('a', { kind: 'user' }, '充值 500 元能用多少 token')
  await h.tool('message_bot', { to: '苏木', message: QUERY })
  await h.tool('message_bot', { to: '陆离', message: '核一下迁移 087 写的单价。' })
  h.end('a')
  // 陆离's answer comes back: the lead's next turn goes on with the same request.
  const asked = h.agentOf('c').calls.at(-1).source
  const root = h.rt.state.works[asked.exchangeId].parent
  assert.ok(h.rt.qiaoIsRoot(root))
  h.turn('a', { kind: 'bot', form: 'relay', role: 'reply', replyTo: asked.exchangeId, work: root, senderSessionId: 'c', senderName: '陆离' }, '0.15 分 / 积分')
  await assert.rejects(h.tool('post_to_group', { group: 'Qiao 迭代小组', message: `@苏木 ${QUERY}` }), /^Error: Not posted .*苏木 was not called: it already works on this in its own chat, and a second copy here would run the same work twice\. It answers there\./)
  const added = await h.tool('post_to_group', { group: 'Qiao 迭代小组', message: '@苏木 另外把 credit_rates 里 chat_usd 的最新一行也贴上。' })
  assert.match(added, /^Not posted in "Qiao 迭代小组"\. 苏木 already works on this request in its own chat, so your words went there instead of calling it here: Delivered to 苏木/)
  assert.deepEqual(h.posts(), [])
  assert.match(h.agentOf('b').calls.at(-1).content[0].text, /credit_rates 里 chat_usd/)
  assert.doesNotMatch(h.agentOf('b').calls.at(-1).content[0].text, /@苏木/)
})

test('a member at work in the group for the request gets an addition there, not a second run in its own chat', async (t) => {
  const h = await start(t)
  h.turn('a', { kind: 'user' }, '插件页一直加载')
  assert.match(await h.tool('post_to_group', { group: 'Qiao 迭代小组', message: '@苏木 只查不改：插件页一直加载，查扩展页接管。' }), /^Posted/)
  await h.tool('message_bot', { to: '陆离', message: '看一下 0.1.69 的发版记录。' })
  // 苏木 works on it in the group.
  h.turn('gb', { kind: 'bot', form: 'relay', role: 'room', roomId: 'r1', exchangeId: 'x1' }, '[Group chat · your turn]')
  h.end('a')
  const asked = h.agentOf('c').calls.at(-1).source
  const root = h.rt.state.works[asked.exchangeId].parent
  h.turn('a', { kind: 'bot', form: 'relay', role: 'reply', replyTo: asked.exchangeId, work: root, senderSessionId: 'c', senderName: '陆离' }, '没有相关改动')
  await assert.rejects(h.tool('message_bot', { to: '苏木', message: '只查不改：插件页一直加载，查扩展页接管。' }), /^Error: Not sent: 苏木 already works on this in group "Qiao 迭代小组"/)
  const sent = await h.tool('message_bot', { to: '苏木', message: '陆离说 0.1.69 没有相关改动，往单机状态上查。' })
  assert.match(sent, /^Not sent to 苏木's own chat: it already works on this request in group "Qiao 迭代小组", so your message went there/)
  assert.deepEqual(h.agentOf('b').calls, [], 'nothing went to its own chat')
  assert.match(h.posts().at(-1), /^\[Group post from 小巧\]\n@苏木 陆离说 0\.1\.69 没有相关改动/)
  // Once it is done there, new work for it in its own chat goes again.
  h.end('gb')
  h.end('a')
  h.turn('a', { kind: 'user' }, '再查一下日志在哪')
  assert.match(await h.tool('message_bot', { to: '苏木', message: '再查一下 Windows 的日志位置。' }), /^Delivered to 苏木/)
})

test('work for another request, and members with nothing open for it, go as before', async (t) => {
  const h = await start(t)
  h.turn('a', { kind: 'user' }, '查一下计费')
  await h.tool('message_bot', { to: '苏木', message: QUERY })
  h.end('a')
  // A new request of the user: another root.
  h.turn('a', { kind: 'user' }, '另外，把发版清单整理一下')
  assert.match(await h.tool('post_to_group', { group: 'Qiao 迭代小组', message: '@苏木 整理 0.1.70 的发版清单。' }), /^Posted/)
  assert.match(await h.tool('post_to_group', { group: 'Qiao 迭代小组', message: '@陆离 复核发版清单。' }), /^Posted/)
  assert.equal(h.posts().length, 2)
})

test('"basically the same" ignores calls and punctuation, not the substance', () => {
  assert.equal(normalized('@苏木 只读查生产库，原样贴！'), '只读查生产库原样贴')
  assert.ok(sameText(`@苏木 ${QUERY}`, QUERY))
  assert.ok(sameText(QUERY, `${QUERY}谢谢`))
  assert.ok(!sameText(QUERY, '另外把 credit_rates 里 chat_usd 的最新一行也贴上。'))
  assert.ok(!sameText('', ''))
})

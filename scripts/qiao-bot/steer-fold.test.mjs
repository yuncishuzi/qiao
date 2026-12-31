// Messages a Bot steers into another Bot's running work are answered with that work,
// and a reply's header quotes what it answers, through the plugin (internal/app/plugins/qiao-bot
// qiao/steer-fold.js, qiao/steer-fold-edits.mjs).
//
//   vendor/dsh/node --test scripts/qiao-bot/steer-fold.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { answeredLine, headOf, install } from '../../internal/app/plugins/qiao-bot/qiao/steer-fold.js'
import { RULES } from '../../internal/app/plugins/qiao-bot/qiao/turn-guide.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

const TEAM = {
  version: 1,
  mainBotIds: ['a'],
  bots: {
    a: { id: 'a', name: '小巧', role: '助理', sessionId: 'a', createdAt: 1 },
    b: { id: 'b', name: '陆离', role: '幻灯片', sessionId: 'b', createdAt: 2 },
    c: { id: 'c', name: '阿岚', role: '案例', sessionId: 'c', createdAt: 3 },
  },
  rooms: {},
  agents: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
  prefs: {},
  revision: 0,
}

// A runtime whose agents record what they are sent, as test/bot-messages.test.js does.
async function start() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-steer-fold-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const ctx = fakeContext()
  const agents = new Map()
  const agentOf = (sessionId) => {
    if (!agents.has(sessionId)) {
      const calls = []
      agents.set(sessionId, {
        session: { id: sessionId, requestHeader: () => undefined },
        id: sessionId,
        calls,
        status: 'idle',
        followup(message) { calls.push(['followup', message]) },
        steer(message) { calls.push(['steer', message]) },
        inject(message) { calls.push(['inject', message]) },
        cancel(cause) { calls.push(['cancel', cause]) },
        async whenIdle() {},
        async runMaintenance(fn) { return fn(AbortSignal.timeout(60_000)) },
        inbox: { nextStep: [], nextTurn: [], remove: () => false },
      })
    }
    return agents.get(sessionId)
  }
  Object.assign(ctx, {
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: {
      create: async () => ({ sessionId: 's1' }),
      resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }),
      selectModel: async () => {},
      page: async () => ({ records: [], hasMore: false }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  let seq = 0
  const emit = (id, type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener({ id }, { type, seq: ++seq, data })
    }
  }
  const tool = (name, args, sessionId) => ctx.registeredTools.get(name).execute(args, { agent: { id: sessionId } })
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  await tool('list_bots', {}, 'a')
  return { rt, agents, emit, tool, stop }
}

const textOf = content => content.map(block => block.text ?? '').join('\n')
const sentTo = (agents, id) => agents.get(id)?.calls ?? []
async function until(check, what) {
  for (let count = 0; count < 200; count += 1) {
    if (check()) return
    await delay(5)
  }
  assert.fail(`${what} did not happen within 1 s`)
}
// The message a Bot was sent last, emitted into its Session as DSH would.
const take = (agents, emit, id) => {
  const [, message] = sentTo(agents, id).at(-1)
  emit(id, 'user/message', { content: message.content, source: message.source })
  return message
}

test('a reply header quotes the message it answers, on one line, and the ones folded into it', () => {
  assert.equal(headOf('页面 11–15、18、22 的内容要换，用下面这版（比之前的更贴行业、细节更硬）。其余页面不变。'), '页面 11–15、18、22 的内容要换，用下面这版（比之前的更贴行业、细节更硬…')
  // A lead-in up to a colon: quoted from what follows (preview 12-16: two asks headed alike were taken for each other).
  assert.equal(headOf('苏木，Alex 请你用一句话直接回到我这边（不用写文件）：Qiao 的新会话页该不该默认显示热力图？只回这一条，不用展开。'), 'Qiao 的新会话页该不该默认显示热力图？只回这一条，不用展开。')
  assert.equal(headOf('苏木，Alex 请你用一句话直接回到我这边（不用写文件）：Qiao 的工作台列表该按什么排序？'), 'Qiao 的工作台列表该按什么排序？')
  // A link's or a time's colon is not one; too little after it neither.
  assert.equal(headOf('看一下 https://example.com/a 这页'), '看一下 https://example.com/a 这页')
  assert.equal(headOf('明天 10:30 开会，帮我把议程整理好'), '明天 10:30 开会，帮我把议程整理好')
  assert.equal(headOf('注意：别动'), '注意：别动')
  // Review 12-16: a short label before the colon tells asks apart; a full-width time, a port or a path is no lead-in.
  assert.equal(headOf('P11：把图表换成柱状图并加上数据来源'), 'P11：把图表换成柱状图并加上数据来源')
  assert.equal(headOf('明天 10：30 开会，帮我把议程整理好'), '明天 10：30 开会，帮我把议程整理好')
  assert.equal(headOf('打开 localhost:3000/foo 看看页面是不是空白的'), '打开 localhost:3000/foo 看看页面是不是空白的')
  assert.equal(headOf('请看 C:\\Users\\alex\\a.txt 里的内容'), '请看 C:\\Users\\alex\\a.txt 里的内容')
  assert.equal(headOf('[P1]\n "封面"  再改'), 'P1 封面 再改')
  assert.equal(answeredLine('make the deck'), ' · answers your message "make the deck"')
  assert.equal(answeredLine('make the deck', ['fix P11', 'cover']), ' · answers your message "make the deck" and the 2 messages you sent while it worked on it: "fix P11"; "cover"')
  assert.equal(answeredLine(undefined, ['cover']), ' · answers the message you sent while it worked on it: "cover"')
  assert.equal(answeredLine(undefined), '')
  // The request's title from the board, when it has one (user 12-16: replies are matched by id; the words are for the
  // model, and two asks may read alike).
  assert.equal(answeredLine('工作台列表该按什么排序？', [], '工作台列表排序'), ' · answers your message for the task "工作台列表排序" "工作台列表该按什么排序？"')
  assert.equal(answeredLine('工作台列表该按什么排序？', [], ''), ' · answers your message "工作台列表该按什么排序？"')
})

test('qiaoAnswered names the title of the request the message was sent for, once it has one', () => {
  const rt = { state: { exchanges: [{ id: 'x1', text: '苏木，请你一句话回我：热力图该不该默认显示？' }], works: { r1: { root: true, title: '热力图默认显示' }, x1: { parent: 'r1' } } }, qiaoTopOf: id => (id === 'x1' ? 'r1' : id) }
  install(rt)
  assert.equal(rt.qiaoAnswered('x1'), ' · answers your message for the task "热力图默认显示" "热力图该不该默认显示？"')
  delete rt.state.works.r1.title
  assert.equal(rt.qiaoAnswered('x1'), ' · answers your message "热力图该不该默认显示？"')
  rt.qiaoTopOf = id => id
  assert.equal(rt.qiaoAnswered('x1'), ' · answers your message "热力图该不该默认显示？"', 'the work is gone: the words only')
})

test('what the asking Bot steers into the work is answered with it, once; another Bot\'s message keeps its own turn', async (t) => {
  const { rt, agents, emit, tool, stop } = await start()
  t.after(stop)
  // 小巧 hands 陆离 the deck; 陆離 starts on it.
  await tool('message_bot', { to: '陆离', message: '开始做这份 PPT：24 页' }, 'a')
  emit('b', 'turn/start', { turn: 1 })
  const asked = take(agents, emit, 'b')
  // While it works, 小巧 sends two corrections and 阿岚 a question; all steer in.
  await tool('message_bot', { to: '陆离', message: '页面 11–15 的内容要换' }, 'a')
  take(agents, emit, 'b')
  await tool('message_bot', { to: '陆离', message: '封面去掉名字和日期' }, 'a')
  take(agents, emit, 'b')
  await tool('message_bot', { to: '陆离', message: 'P3 的数据从哪来？' }, 'c')
  take(agents, emit, 'b')
  assert.deepEqual(sentTo(agents, 'b').map(([kind]) => kind), ['steer', 'steer', 'steer', 'steer'])
  assert.equal(Object.keys(rt.state.works).length, 4)
  emit('b', 'assistant/message', { message: { content: [{ type: 'text', text: '做完了，24 页；11–15 已换，封面已去掉名字和日期。' }] } })
  emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await until(() => sentTo(agents, 'a').length >= 1 && sentTo(agents, 'b').length >= 5, 'the reply and the hand-back')
  await delay(30)
  // One reply to 小巧, naming all three of its messages.
  const replies = sentTo(agents, 'a')
  assert.equal(replies.length, 1)
  assert.equal(textOf(replies[0][1].content), '[Reply from 陆离 · answers your message "开始做这份 PPT：24 页" and the 2 messages you sent while it worked on it: "页面 11–15 的内容要换"; "封面去掉名字和日期"]\n做完了，24 页；11–15 已换，封面已去掉名字和日期。')
  assert.equal(replies[0][1].source.replyTo, asked.source.exchangeId)
  // Both sides' chats name the exchange, so the page opens that one: the request in 陆离's, the reply in 小巧's.
  const pill = message => rt.displayItems(message.source.senderSessionId === 'a' ? 'b' : 'a', [{ type: 'user/message', seq: 99, time: 1, data: { content: message.content, source: message.source } }])[0]
  assert.equal(pill(asked).exchange, asked.source.exchangeId)
  assert.equal(pill(replies[0][1]).exchange, asked.source.exchangeId)
  // Only 阿岚's question comes back to 陆离 to answer; 小巧 waits on nothing.
  const handedBack = sentTo(agents, 'b').slice(4)
  assert.equal(handedBack.length, 1)
  assert.equal(textOf(handedBack[0][1].content), '[Message from 阿岚 · you read it during your last task; answer it now]\nP3 的数据从哪来？')
  assert.deepEqual(Object.values(rt.state.works).map(work => [work.from, work.to]), [['c', 'b']])
})

test('a turn that is stopped answers each steered message as before', async (t) => {
  const { agents, emit, tool, stop } = await start()
  t.after(stop)
  await tool('message_bot', { to: '陆离', message: '开始做这份 PPT' }, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  await tool('message_bot', { to: '陆离', message: '封面去掉名字' }, 'a')
  take(agents, emit, 'b')
  emit('b', 'turn/end', { turn: 1, reason: { kind: 'aborted' } })
  await until(() => sentTo(agents, 'a').length >= 2, 'both answers')
  assert.deepEqual(sentTo(agents, 'a').map(([, message]) => textOf(message.content)), [
    '[Reply from 陆离 · answers your message "开始做这份 PPT"]\n陆离 was stopped before it could answer your message.',
    '[Reply from 陆离 · answers your message "封面去掉名字"]\n陆离 was stopped before it could answer your message.',
  ])
})

test('work the asking Bot does for another waits only on the reply that answers it all', async (t) => {
  const { rt, agents, emit, tool, stop } = await start()
  t.after(stop)
  // 阿岚 asks 小巧; 小巧, working on it, hands 陆离 two messages for it.
  await tool('message_bot', { to: '小巧', message: '帮我要一份 PPT' }, 'c')
  emit('a', 'turn/start', { turn: 1 })
  const asked = take(agents, emit, 'a')
  const work = asked.source.exchangeId
  await tool('message_bot', { to: '陆离', message: '做 PPT' }, 'a')
  emit('b', 'turn/start', { turn: 1 })
  const first = take(agents, emit, 'b').source.exchangeId
  await tool('message_bot', { to: '陆离', message: '封面去掉名字' }, 'a')
  const second = take(agents, emit, 'b').source.exchangeId
  assert.deepEqual(rt.state.works[work].open, [first, second])
  emit('b', 'assistant/message', { message: { content: [{ type: 'text', text: '做好了，封面也改了' }] } })
  emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await until(() => sentTo(agents, 'a').length >= 2, 'the reply to 小巧')
  // 小巧's work no longer waits on the folded message: only the reply, until 小巧 reads it.
  assert.deepEqual(rt.state.works[work].open, [first])
  assert.equal(rt.state.works[second], undefined)
  assert.deepEqual(rt.state.works[work].results.map(result => [result.name, result.text]), [['陆离', '做好了，封面也改了']])
})

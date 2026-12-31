// Work across the user's computers (qiao/remote-work.js), through the built bundle: one
// runtime plays both computers, with a bridge that hands what "公司 MacBook" sends to
// "家里的 iMac" back to the same team (小巧 asks there, 陆离 does the work), so the
// request, the turn that answers it, the answer's way back and the approvals run the
// real code paths.
//
//   vendor/dsh/node --test scripts/qiao-bot/remote-work.test.mjs
import './with-remote.mjs'
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeAttachments, fakeContext } from './fake-ctx.js'
import { ANSWER_FILE_ROUTE, devicesText, findDevice, sizeText } from '../../internal/app/plugins/qiao-bot/qiao/remote-work.js'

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
async function start({ services, state = {} } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-remote-work-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify({ ...TEAM, ...state }))
  const ctx = fakeContext({ services: typeof services === 'function' ? services(home) : services })
  const agents = new Map()
  const agentOf = (sessionId) => {
    if (!agents.has(sessionId)) {
      const calls = []
      agents.set(sessionId, {
        session: { id: sessionId, requestHeader: () => undefined, append: (type, data) => calls.push(['append', { type, data }]) },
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
      if (listener.length >= 2) listener(agentOf(id).session, { type, seq: ++seq, time: Date.now(), data })
    }
  }
  const tool = (name, args, sessionId) => ctx.registeredTools.get(name).execute(args, { agent: { id: sessionId, session: agentOf(sessionId).session } })
  // The note a turn's first step gets (and what the other pre-step listeners do then).
  const preStep = async (sessionId, messages, turn = 1) => {
    let decision = { kind: 'enter', messages }
    for (const listener of ctx.listeners.get('agent/pre-step') ?? []) {
      decision = await listener({ agent: agentOf(sessionId), messages, turn, step: 1, signal: AbortSignal.timeout(5000) }, async () => decision)
    }
    return decision.messages.filter(message => message.source?.kind === 'qiao-turn-note').map(message => message.content[0].text).join('\n')
  }
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  await tool('list_bots', {}, 'a')
  return { rt, agents, emit, tool, preStep, home, stop }
}

const textOf = content => content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
const sentTo = (agents, id) => (agents.get(id)?.calls ?? []).filter(([kind]) => kind !== 'append')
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


const MARK = Symbol.for('qiao.bot.remote')
const BRIDGE = Symbol.for('qiao.remote')
const HOME = { id: 'devB', name: '家里的 iMac', online: true }
const OFFICE = { id: 'devA', name: '公司 MacBook' }

// The two computers are one team here: what "公司 MacBook" sends reaches "家里的 iMac"
// (this team, as devB), and what devB sends back reaches devA (this team again).
function loopback({ online = true, files = 'serve' } = {}) {
  const calls = []
  const mark = () => globalThis[MARK]
  globalThis[BRIDGE] = {
    devices: async ({ bots = true } = {}) => [{ ...HOME, online, ...(bots ? { bots: [{ name: '小巧', role: '助理', main: true }, { name: '陆离', role: '幻灯片', main: false, workDir: '/Users/me/deck' }] } : {}) }],
    delegate: async (device, payload) => { calls.push(['delegate', device, payload]); return mark().delegate(payload, OFFICE.id, OFFICE.name) },
    answer: async (device, payload) => { calls.push(['answer', device, payload]); return mark().answer(payload, HOME.id, HOME.name) },
    approval: async (device, payload) => { calls.push(['approval', device, payload]); return mark().approval(payload, HOME.id, HOME.name) },
    approvalGone: async (device, payload) => { calls.push(['approvalGone', device, payload]); return mark().approvalGone(payload, HOME.id, HOME.name) },
    answerApproval: async (device, payload) => { calls.push(['answerApproval', device, payload]); return mark().answerApproval(payload, OFFICE.id, OFFICE.name) },
    card: async (device, payload) => { calls.push(['card', device, payload]); return mark().card(payload, HOME.id, HOME.name) },
    cardGone: async (device, payload) => { calls.push(['cardGone', device, payload]); return mark().cardGone(payload, HOME.id, HOME.name) },
    withdraw: async (device, payload) => { calls.push(['withdraw', device, payload]); return mark().withdraw(payload, OFFICE.id, OFFICE.name) },
    // dsh-qiao-remote's `answer` route: it fills in the computer that asks (公司 MacBook).
    file: async (device, route, query) => {
      calls.push(['file', device, route, query])
      if (files === 'offline') throw Object.assign(new Error('offline'), { code: 'remote/offline' })
      const params = new URLSearchParams(query)
      // The computer that asks: 公司 MacBook fetching from 家里的 iMac, or the other way (files sent with a request).
      params.set('device', device === OFFICE.id ? HOME.id : OFFICE.id)
      return mark().routes[ANSWER_FILE_ROUTE](new Request(`http://qiao-remote.local${ANSWER_FILE_ROUTE}?${params}`))
    },
  }
  return calls
}

test('finding a computer by name or id, and what list_devices says', () => {
  const devices = [{ id: 'devB', name: '家里的 iMac', online: true, bots: [{ name: '小巧', role: '助理', main: true }, { name: '陆离', role: '幻灯片', workDir: '/d' }] }, { id: 'devC', name: 'Office PC', online: false }]
  assert.equal(findDevice(devices, '家里的 imac')?.id, 'devB')
  assert.equal(findDevice(devices, 'devC')?.name, 'Office PC')
  assert.equal(findDevice(devices, 'office pc')?.id, 'devC')
  assert.equal(findDevice(devices, ''), undefined)
  const text = devicesText(devices)
  assert.match(text, /^家里的 iMac \(online\)\n  - 小巧 \(Main Bot\): 助理\n  - 陆离: 幻灯片 — folder \/d\nOffice PC \(offline\): its Bots cannot be reached until it is back\.$/)
  assert.match(devicesText([]), /^The user has no other computer signed in/)
  // Not connected yet (§32.11.3): listed, and it can still take work.
  assert.match(devicesText([{ id: 'devD', name: '书房 Mac', online: true, connected: false }]), /^书房 Mac \(online, not connected to this computer yet\): it has the same team as here[^\n]*message_remote_bot[^\n]*allow the connection/)
  assert.match(devicesText([{ id: 'devD', name: '书房 Mac', online: false, connected: false }]), /^书房 Mac \(offline, not connected to this computer yet\): it cannot be reached until it is back\.$/)
})

test('小巧 hands work to a Bot on another computer; it gets it as another Bot\'s request, and the answer comes back as a reply', async (t) => {
  const calls = loopback()
  const { rt, agents, emit, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })

  assert.match(await tool('list_devices', {}, 'a'), /家里的 iMac \(online\)[\s\S]*陆离: 幻灯片/)
  const result = await tool('message_remote_bot', { computer: '家里的 imac', to: '陆离', message: '把 ~/deck 里的周报做成 10 页 PPT' }, 'a')
  assert.match(result, /^Delivered to 陆离 on 家里的 iMac\. Its reply will arrive later/)
  const [, device, payload] = calls[0]
  assert.equal(device, 'devB')
  assert.equal(payload.from, '小巧')
  // Two works: the one 小巧 waits on (A) and the one 陆离 does (B).
  const works = Object.entries(rt.state.works)
  assert.equal(works.length, 2)
  const asked = works.find(([, work]) => work.from === 'a')
  const doing = works.find(([, work]) => work.to === 'b')
  assert.deepEqual(asked[1].remote, { device: 'devB', deviceName: '家里的 iMac', bot: '陆离', label: '家里的 iMac · 陆离' })
  assert.equal(doing[1].remote.label, '公司 MacBook · 小巧')
  assert.equal(doing[1].remote.id, asked[0])

  // 陆离 gets it as a request from 公司 MacBook · 小巧, steered in; not the user's word,
  // and not one of this team's exchanges.
  const [kind, message] = sentTo(agents, 'b').at(-1)
  assert.equal(kind, 'steer')
  assert.match(textOf(message.content), /^\[Message from 公司 MacBook · 小巧\]\n把 ~\/deck 里的周报做成 10 页 PPT$/)
  assert.equal(message.source.role, 'request')
  assert.equal(message.source.senderSessionId, undefined)
  assert.equal(rt.state.exchanges.length, 0)

  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  emit('b', 'assistant/message', { message: { content: [{ type: 'text', text: '做好了：~/deck/周报.pptx，10 页。' }] } })
  emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await until(() => sentTo(agents, 'a').length >= 1, 'the reply to 小巧')
  const [, reply] = sentTo(agents, 'a').at(-1)
  assert.match(textOf(reply.content), /^\[Reply from 家里的 iMac · 陆离[^\]]*\]\n做好了：~\/deck\/周报\.pptx，10 页。$/)
  assert.equal(reply.source.role, 'reply')
  assert.equal(reply.source.replyTo, asked[0])
  assert.deepEqual(calls.map(([name]) => name), ['delegate', 'answer'])
  assert.equal(calls[1][1], 'devA')
  assert.deepEqual(rt.state.works, {})
})

// 用户 12-12：在「分发」里让 MacBook Air 推仓库，它没有这两个工具，绕了三轮才托小巧转过去。
test('a Bot that is not the Main Bot hands work to another computer itself, and the reply comes back to it', async (t) => {
  const calls = loopback()
  const { rt, agents, emit, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })

  assert.match(await tool('list_devices', {}, 'c'), /家里的 iMac \(online\)/)
  assert.match(await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '把博客仓库推上去' }, 'c'), /^Delivered to 陆离 on 家里的 iMac/)
  assert.equal(calls[0][2].from, '阿岚')
  const asked = Object.entries(rt.state.works).find(([, work]) => work.from === 'c')
  assert.ok(asked, 'the work 阿岚 waits on')
  assert.match(textOf(sentTo(agents, 'b').at(-1)[1].content), /^\[Message from 公司 MacBook · 阿岚\]\n把博客仓库推上去$/)

  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  emit('b', 'assistant/message', { message: { content: [{ type: 'text', text: '推好了。' }] } })
  emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await until(() => sentTo(agents, 'c').length >= 1, 'the reply to 阿岚')
  const [, reply] = sentTo(agents, 'c').at(-1)
  assert.match(textOf(reply.content), /^\[Reply from 家里的 iMac · 陆离[^\]]*\]\n推好了。$/)
  assert.equal(reply.source.replyTo, asked[0])
  assert.equal(sentTo(agents, 'a').length, 0, '小巧 is not in the way')
})

test('approvals of the remote work show on the asking Bot\'s chat there; answered from there, it is answered here; no "always"', async (t) => {
  const calls = loopback()
  const { rt, agents, emit, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '用飞书把周报发给团队' }, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')

  // 陆离's connector call waits for approval on 家里的 iMac.
  const ctx = rt.ctx
  const listener = (ctx.listeners.get('approval/request') ?? []).find(listener => String(listener).includes('yieldRoomTurn'))
  const decided = listener({ agent: { id: 'b', session: { id: 'b' } }, toolName: 'feishu_cli', reason: 'lark-cli im +messages-send', displayReason: { zh: '以你的身份在飞书发消息', en: 'Send a Feishu message as you' } }, () => 'unavailable')
  rt.qiaoSyncApprovals()
  await until(() => rt.approvalsView().some(entry => entry.id.startsWith('remote:')), 'the approval on 公司 MacBook')
  const shown = rt.approvalsView().find(entry => entry.id.startsWith('remote:'))
  assert.equal(shown.botId, 'a')
  assert.equal(shown.sessionId, 'a')
  assert.equal(shown.answerable, true)
  assert.equal(shown.always, undefined)
  assert.equal(shown.display.zh, '「家里的 iMac · 陆离」：以你的身份在飞书发消息')
  await assert.rejects(rt.allowAlways(shown.id), /only be given on the computer that runs the work/)

  await rt.answerApproval(shown.id, 'allow')
  assert.equal(await decided, 'allowed-once')
  rt.qiaoSyncApprovals()
  await until(() => !rt.approvalsView().some(entry => entry.id.startsWith('remote:')), 'the card gone')
  assert.deepEqual(calls.map(([name]) => name), ['delegate', 'approval', 'answerApproval', 'approvalGone'])
})

test('an approval answered on the computer doing the work disappears from the asking one', async (t) => {
  loopback()
  const { rt, agents, emit, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '删掉旧文件' }, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  const listener = (rt.ctx.listeners.get('approval/request') ?? []).find(listener => String(listener).includes('yieldRoomTurn'))
  const decided = listener({ agent: { id: 'b', session: { id: 'b' } }, toolName: 'bash', reason: 'rm old.pptx' }, () => 'unavailable')
  rt.qiaoSyncApprovals()
  await until(() => rt.approvalsView().some(entry => entry.id.startsWith('remote:')), 'the approval on 公司 MacBook')
  const local = rt.approvalsView().find(entry => !entry.id.startsWith('remote:'))
  rt.answerApproval(local.id, 'reject')
  assert.equal(await decided, 'rejected')
  rt.qiaoSyncApprovals()
  await until(() => !rt.approvalsView().some(entry => entry.id.startsWith('remote:')), 'the card gone there')
})

test('any Bot, from its own chat, to a computer that is online; an unknown Bot there is refused and nothing waits', async (t) => {
  loopback({ online: false })
  const { rt, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  await assert.rejects(tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: 'x' }, 'c'), /家里的 iMac is offline/)
  await assert.rejects(tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: 'x' }, 'a'), /家里的 iMac is offline/)
  await assert.rejects(tool('message_remote_bot', { computer: 'nowhere', to: '陆离', message: 'x' }, 'a'), /no computer named "nowhere"/)
  loopback()
  await assert.rejects(tool('message_remote_bot', { computer: '家里的 iMac', to: '没有这个人', message: 'x' }, 'a'), /no Bot named 没有这个人 there/)
  assert.deepEqual(rt.state.works, {})
  delete globalThis[BRIDGE]
  await assert.rejects(tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: 'x' }, 'a'), /not connected to the user's other computers/)
  assert.match(await tool('list_devices', {}, 'a'), /not connected to the user's other computers/)
})

test('the user-memory rule points to list_devices', async (t) => {
  const { stop } = await start()
  t.after(stop)
  const bundle = pluginSource()
  assert.match(bundle, /so do not make it again; list_devices shows the user\\?'s other computers and their Bots\./)
})

// 陆离, working for 公司 MacBook, shows a card: the turn ends with it (and its answer goes
// back), and the card still shows on 公司 MacBook, on 小巧's chat.
async function remoteTurn(t, message) {
  const calls = loopback()
  const h = await start()
  t.after(async () => { await h.stop(); delete globalThis[BRIDGE] })
  await h.tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message }, 'a')
  h.emit('b', 'turn/start', { turn: 1 })
  take(h.agents, h.emit, 'b')
  return { ...h, calls }
}
const endTurn = async (h, text) => {
  h.emit('b', 'assistant/message', { message: { content: [{ type: 'text', text }] } })
  h.emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await until(() => sentTo(h.agents, 'a').length >= 1, 'the answer to 小巧')
}

test('a question card a Bot shows for remote work shows on the asking computer, after the answer came; answered there, it goes away', async (t) => {
  const h = await remoteTurn(t, '帮我定周报的格式')
  await h.tool('ask_user', { question: '周报用哪种格式？', options: [{ label: 'Word' }, { label: 'PPT' }] }, 'b')
  await endTurn(h, '我先问一下用户要哪种格式。')
  // The work closed with that answer; the card still finds 小巧.
  assert.deepEqual(h.rt.state.works, {})
  h.rt.qiaoSyncCards()
  await until(() => h.rt.qiaoRemoteCards().length === 1, 'the card on 公司 MacBook')
  const [card] = h.rt.qiaoRemoteCards()
  assert.equal(card.kind, 'question')
  assert.equal(card.for, 'a')
  assert.equal(card.device, 'devB')
  assert.equal(card.deviceName, '家里的 iMac')
  assert.equal(card.botId, 'b')
  assert.equal(card.botName, '陆离')
  assert.equal(card.question.question, '周报用哪种格式？')
  assert.equal(card.question.callId, undefined)
  // The page draws it from live state.
  const live = await globalThis[MARK].api('state', {})
  assert.equal(live.value.remoteCards.length, 1)

  // Answered (from either computer, it is answered on 家里的 iMac): gone on both.
  const answered = await globalThis[MARK].api('answer-question', { sessionId: 'b', questionId: card.question.id, answer: { selected: ['PPT'] } })
  assert.equal(answered.ok, true)
  h.rt.qiaoSyncCards()
  await until(() => h.rt.qiaoRemoteCards().length === 0, 'the card gone')
  assert.deepEqual(h.calls.map(([name]) => name).filter(name => name === 'card' || name === 'cardGone'), ['card', 'cardGone'])
})

test('a key card for remote work shows there too, without the value; canceling it clears it on both', async (t) => {
  const h = await remoteTurn(t, '帮我查门店人流')
  const asked = await h.tool('request_secret', { name: 'MAP_API_KEY', purpose: '查门店周边的人流' }, 'b')
  assert.match(String(asked), /card/i)
  await endTurn(h, '需要地图的 key，卡片已经发给用户。')
  h.rt.qiaoSyncCards()
  await until(() => h.rt.qiaoRemoteCards().some(card => card.kind === 'secret'), 'the key card on 公司 MacBook')
  const card = h.rt.qiaoRemoteCards().find(entry => entry.kind === 'secret')
  assert.equal(card.request.name, 'MAP_API_KEY')
  assert.equal(card.request.status, 'pending')
  assert.equal(card.for, 'a')
  assert.equal(JSON.stringify(card).includes('value'), false)
  const canceled = await globalThis[MARK].api('secret-cancel', { requestId: card.request.id })
  assert.equal(canceled.ok, true)
  h.rt.qiaoSyncCards()
  await until(() => h.rt.qiaoRemoteCards().length === 0, 'the key card gone')
})

test('cards of the Bot\'s own work (not from another computer) stay here', async (t) => {
  const h = await remoteTurn(t, '做周报')
  await endTurn(h, '好的。')
  // The user talks to 陆离 directly on 家里的 iMac: a new turn, not for 公司 MacBook.
  h.emit('b', 'turn/start', { turn: 2 })
  h.emit('b', 'user/message', { content: [{ type: 'text', text: '顺便问你个事' }], source: { kind: 'user' } })
  await h.tool('ask_user', { question: '晚饭吃什么？', options: [{ label: '面' }] }, 'b')
  h.emit('b', 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  h.rt.qiaoSyncCards()
  await delay(50)
  assert.deepEqual(h.rt.qiaoRemoteCards(), [])
})

test('drop_queued with computer: work not running there is withdrawn on both computers', async (t) => {
  const calls = loopback()
  const { rt, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '做周报' }, 'a')
  assert.equal(Object.keys(rt.state.works).length, 2)
  const result = await tool('drop_queued', { computer: '家里的 iMac', reason: '用户说不用了' }, 'a')
  assert.match(result, /^Withdrew the work handed to 家里的 iMac · 陆离; no answer comes for it\.$/)
  assert.deepEqual(rt.state.works, {})
  assert.deepEqual(calls.at(-1).slice(0, 2), ['withdraw', 'devB'])
  assert.match(await tool('drop_queued', { computer: '家里的 iMac' }, 'a'), /^Nothing handed to 家里的 iMac is open\.$/)
})

test('without stop, work running there goes on and its answer still comes; with stop it ends, and a late answer wakes no one', async (t) => {
  loopback()
  const { rt, agents, emit, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '做周报' }, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  assert.match(await tool('drop_queued', { computer: '家里的 iMac', bot: '陆离' }, 'a'), /^Still running there now: 家里的 iMac · 陆离; its answer will still come\./)
  assert.equal(Object.keys(rt.state.works).length, 2)

  const stopped = await tool('drop_queued', { computer: '家里的 iMac', stop: true }, 'a')
  assert.match(stopped, /^Withdrew the work handed to 家里的 iMac · 陆离; no answer comes for it\. Stopped what 陆离 on 家里的 iMac was doing for it\.$/)
  assert.ok(sentTo(agents, 'b').some(([kind]) => kind === 'cancel'))
  assert.deepEqual(rt.state.works, {})
  // The stopped turn ends: nothing reaches 小巧.
  emit('b', 'turn/end', { turn: 1, reason: { kind: 'aborted' } })
  await delay(50)
  assert.deepEqual(sentTo(agents, 'a'), [])
})

test('drop_queued everyone also withdraws the work on other computers', async (t) => {
  loopback()
  const { rt, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '做周报' }, 'a')
  const result = await tool('drop_queued', { everyone: true }, 'a')
  assert.match(result, /Withdrew the work handed to 家里的 iMac · 陆离; no answer comes for it\./)
  assert.deepEqual(rt.state.works, {})
  await assert.rejects(tool('drop_queued', { computer: '家里的 iMac', group: 'x' }, 'a'), /Name a computer alone/)
})

test('the file, presented-file (and its PDF) and export routes are published for other computers to download', async (t) => {
  const { stop } = await start()
  t.after(stop)
  const routes = globalThis[MARK].routes
  assert.deepEqual(Object.keys(routes).sort(), ['/api/bot/answer-file', '/api/bot/export', '/api/bot/file', '/api/bot/presented', '/api/bot/presented/pdf', '/api/bot/presented/thumb', '/api/bot/task-export'])
  const response = await routes['/api/bot/presented'](new Request('http://x/api/bot/presented?sessionId=nope&path=x.png'))
  assert.equal(response.ok, false)
})

// Bot spec §20.17: what the Bot there hands over comes back with its answer.
const userSays = (emit, id, text, turn = 1) => {
  emit(id, 'user/message', { content: [{ type: 'text', text }], source: { kind: 'user' } })
  emit(id, 'turn/start', { turn })
}
const says = (emit, id, text) => emit(id, 'assistant/message', { message: { content: [{ type: 'text', text }] } })
const ends = (emit, id, turn = 1) => emit(id, 'turn/end', { turn, reason: { kind: 'completed' } })

// 用户 12-12：小巧把素材放在本机局域网的 HTTP 服务上，另一台不在同一网络，拿不到。
test('files named in message_remote_bot go over with the work and reach the Bot there attached; a missing file is refused', async (t) => {
  const calls = loopback()
  let saved
  const { rt, agents, tool, home, stop } = await start({ services: home => ({ attachments: (saved = fakeAttachments({ dir: join(home, 'attachments') })) }) })
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  const post = join(home, 'out', '语泡-博客版.md')
  mkdirSync(dirname(post), { recursive: true })
  writeFileSync(post, '# 语泡开源了')

  await assert.rejects(tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '发博客', files: [join(home, 'out', 'nope.png')] }, 'c'), /no file at .*nope\.png/)
  assert.deepEqual(rt.state.works, {})

  assert.match(await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '把这篇发到博客', files: [post] }, 'c'), /^Delivered to 陆离 on 家里的 iMac, with the file/)
  const sent = calls.find(([name]) => name === 'delegate')[2]
  assert.deepEqual(sent.files.map(file => ({ name: file.name, size: file.size })), [{ name: '语泡-博客版.md', size: Buffer.byteLength('# 语泡开源了') }])
  // Only 家里的 iMac fetches it, by its token.
  assert.equal(rt.state.qiaoAnswerFiles[sent.files[0].token].device, 'devB')

  await until(() => sentTo(agents, 'b').length >= 1, 'the request to 陆离')
  const [, request] = sentTo(agents, 'b').at(-1)
  assert.match(textOf(request.content), /^\[Message from 公司 MacBook · 阿岚\]\n把这篇发到博客\n\n\[Files sent with this request: 语泡-博客版\.md \([^)]*\)\. They are attached below and saved on this computer\.\]$/)
  const block = request.content.find(part => part.type === 'file')
  assert.equal(block.attachment.name, '语泡-博客版.md')
  assert.equal([...saved.files.values()][0].toString(), '# 语泡开源了')
  assert.deepEqual(calls.filter(([name]) => name === 'file').map(([, device]) => device), ['devA'])
})

test('a request whose files were still coming when Qiao restarted is fetched again and reaches the Bot', async (t) => {
  loopback()
  const dir = mkdtempSync(join(tmpdir(), 'qiao-remote-files-'))
  const post = join(dir, 'post.md')
  writeFileSync(post, 'hello')
  const state = {
    works: { x1: { to: 'b', open: [], results: [], at: Date.now(), remote: { device: 'devA', deviceName: '公司 MacBook', id: 'ask1', label: '公司 MacBook · 阿岚', incoming: { text: '发博客', files: [{ token: 'tok1', name: 'post.md', size: 5 }] } } } },
    qiaoAnswerFiles: { tok1: { device: 'devB', path: post, at: Date.now() } },
  }
  let saved
  const { rt, agents, stop } = await start({ state, services: home => ({ attachments: (saved = fakeAttachments({ dir: join(home, 'attachments') })) }) })
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  await until(() => sentTo(agents, 'b').length >= 1, 'the request to 陆离 after the restart')
  assert.match(textOf(sentTo(agents, 'b').at(-1)[1].content), /^\[Message from 公司 MacBook · 阿岚\]\n发博客\n\n\[Files sent with this request: post\.md/)
  assert.equal(rt.state.works.x1.remote.incoming, undefined)
  assert.equal([...saved.files.values()][0].toString(), 'hello')
})

test('withdrawn while its files come: the fetch stops and the Bot gets nothing', async (t) => {
  const calls = loopback()
  let release
  const bridge = globalThis[BRIDGE]
  const file = bridge.file
  let signalSeen
  bridge.file = async (device, route, query, signal) => { signalSeen = signal; await new Promise(resolve => { release = resolve }); return file(device, route, query, signal) }
  let saved
  const { rt, agents, home, tool, stop } = await start({ services: home => ({ attachments: (saved = fakeAttachments({ dir: join(home, 'attachments') })) }) })
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  const post = join(home, 'post.md')
  writeFileSync(post, 'x')
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '发博客', files: [post] }, 'c')
  await until(() => release !== undefined, 'the fetch started')
  const asked = Object.entries(rt.state.works).find(([, work]) => work.from === 'c')[0]
  await globalThis[MARK].withdraw({ id: asked }, OFFICE.id, OFFICE.name)
  assert.equal(signalSeen.aborted, true)
  release()
  await delay(30)
  assert.equal(sentTo(agents, 'b').length, 0)
  assert.equal(calls.filter(([name]) => name === 'answer').length, 0, 'no "[Not delivered]" for withdrawn work')
})

test('a file gone from this computer by the time the work goes is named, not blamed on the other Qiao', async (t) => {
  loopback()
  const { home, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  const bridge = globalThis[BRIDGE]
  const a = join(home, 'a.md')
  const b = join(home, 'b.md')
  writeFileSync(a, 'a')
  writeFileSync(b, 'b')
  // b.md goes away between the check and the hand-over.
  const devices = bridge.devices
  bridge.devices = async (options) => { rmSync(b); bridge.devices = devices; return devices(options) }
  const result = await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '发博客', files: [a, b] }, 'c')
  assert.match(result, /with the file \(/)
  assert.match(result, /Not sent with it: b\.md: no longer on this computer/)
  assert.doesNotMatch(result, /too old/)
})

test('a computer with an older Qiao takes the work but not the files: the asking Bot is told', async (t) => {
  const calls = loopback()
  const { home, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  // An older Qiao there: its receipt says nothing of files.
  const bridge = globalThis[BRIDGE]
  const delegate = bridge.delegate
  bridge.delegate = async (device, payload) => { const { files: _files, ...rest } = payload; const receipt = await delegate(device, rest); return receipt }
  const post = join(home, 'post.md')
  writeFileSync(post, 'x')
  const result = await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '发博客', files: [post] }, 'c')
  assert.match(result, /^Delivered to 陆离 on 家里的 iMac\. /)
  assert.match(result, /The files did not go with it: Qiao on 家里的 iMac is too old to take files/)
  assert.equal(calls.filter(([name]) => name === 'file').length, 0)
})

test('a file the Bot there presents goes back with its answer, is saved here, attached to the reply and handed to the user with the report', async (t) => {
  const calls = loopback()
  let saved
  const { rt, agents, emit, tool, preStep, home, stop } = await start({ services: home => ({ attachments: (saved = fakeAttachments({ dir: join(home, 'attachments') })) }) })
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  const picture = join(home, 'Downloads', 'qiao.png')
  mkdirSync(dirname(picture), { recursive: true })
  writeFileSync(picture, Buffer.alloc(120 * 1024, 7))

  // The user asks 小巧 on 公司 MacBook; 小巧 hands it to 陆离 on 家里的 iMac.
  userSays(emit, 'a', '把 iMac 下载文件夹里的 qiao.png 发我')
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '把 ~/Downloads/qiao.png 发回来' }, 'a')
  ends(emit, 'a')

  // There, the turn note tells 陆离 the file goes back with its answer, before other ways.
  emit('b', 'turn/start', { turn: 1 })
  const request = take(agents, emit, 'b')
  const note = await preStep('b', [{ role: 'user', content: request.content, source: request.source }])
  emit('b', 'deliverables/presented', { turn: 1, callId: 'p1', files: [{ path: picture }] })
  says(emit, 'b', '找到了，发回去了。')
  ends(emit, 'b')

  await until(() => sentTo(agents, 'a').length >= 1, 'the reply to 小巧')
  const answer = calls.find(([name]) => name === 'answer')[2]
  assert.deepEqual(answer.files.map(file => ({ name: file.name, size: file.size })), [{ name: 'qiao.png', size: 120 * 1024 }])
  // Only 公司 MacBook can fetch it, by its token.
  const token = answer.files[0].token
  assert.equal(rt.state.qiaoAnswerFiles[token].device, 'devA')
  const route = globalThis[MARK].routes[ANSWER_FILE_ROUTE]
  assert.equal((await route(new Request(`http://x${ANSWER_FILE_ROUTE}?token=${token}&device=devC`))).status, 404)
  assert.equal((await route(new Request(`http://x${ANSWER_FILE_ROUTE}?token=nope&device=devA`))).status, 404)

  const [, reply] = sentTo(agents, 'a').at(-1)
  assert.match(textOf(reply.content), /^\[Reply from 家里的 iMac · 陆离[^\]]*\]\n找到了，发回去了。\n\n\[Files sent back with this reply: qiao\.png \(120 KB\)\. They are attached below and saved on this computer; when you report to the user, Qiao hands them over with your answer\.\]$/)
  const block = reply.content.find(part => part.type === 'file')
  assert.equal(block.attachment.name, 'qiao.png')
  assert.equal(block.attachment.bytes, 120 * 1024)
  assert.deepEqual([...saved.files.values()][0], Buffer.alloc(120 * 1024, 7))

  // 小巧's report turn hands the saved copy to the user (it is not in a Bot folder).
  take(agents, emit, 'a')
  emit('a', 'turn/start', { turn: 2 })
  await preStep('a', [], 2)
  says(emit, 'a', '图发你了。')
  ends(emit, 'a', 2)
  await until(() => agents.get('a').calls.some(([kind]) => kind === 'append'), 'the files card')
  const [, appended] = agents.get('a').calls.find(([kind]) => kind === 'append')
  assert.deepEqual(appended.data.files.map(file => file.path), [saved.fileHostPath(block.attachment)])
  assert.deepEqual(rt.state.works, {})
})

test('a file that does not come over is named in the reply, with what to do; the answer is taken only once', async (t) => {
  const calls = loopback({ files: 'offline' })
  const { rt, agents, emit, tool, home, stop } = await start({ services: { attachments: fakeAttachments() } })
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  const deck = join(home, '周报.pptx')
  writeFileSync(deck, 'x'.repeat(5000))
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '把周报发回来' }, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  emit('b', 'deliverables/presented', { turn: 1, callId: 'p1', files: [{ path: deck }] })
  says(emit, 'b', '发了。')
  ends(emit, 'b')
  await until(() => sentTo(agents, 'a').length >= 1, 'the reply to 小巧')
  const [, reply] = sentTo(agents, 'a').at(-1)
  assert.match(textOf(reply.content), /\n\n\[Not brought over: 周报\.pptx \(5 KB\): the other computer went offline\. If the user still needs it, ask 家里的 iMac · 陆离 to send it another way\.\]$/)
  assert.equal(reply.content.some(part => part.type === 'file'), false)
  // The same answer sent again (its acknowledgement was lost) is not delivered twice.
  const answer = calls.find(([name]) => name === 'answer')[2]
  assert.equal(await globalThis[MARK].answer(answer, HOME.id, HOME.name), false)
  await delay(20)
  assert.equal(sentTo(agents, 'a').length, 1)
  assert.equal(rt.state.works[answer.id], undefined)
})

test('an answer with no files carries none; sizes read as people write them', async (t) => {
  const calls = loopback()
  const { agents, emit, tool, stop } = await start({ services: { attachments: fakeAttachments() } })
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '几点了' }, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  says(emit, 'b', '三点。')
  ends(emit, 'b')
  await until(() => sentTo(agents, 'a').length >= 1, 'the reply')
  assert.equal(calls.find(([name]) => name === 'answer')[2].files, undefined)
  assert.equal(calls.some(([name]) => name === 'file'), false)
  assert.deepEqual([sizeText(900), sizeText(120 * 1024), sizeText(5 * 1024 * 1024), sizeText(1536 * 1024 * 1024)], ['900 B', '120 KB', '5 MB', '1.5 GB'])
})

// ── A computer not connected yet (§32.11.3) ────────────────────────────────────

// As loopback, but 家里的 iMac is not connected to this computer: `pair` answers as
// `answers` says, and `fire` plays dsh-qiao-remote's events (paired, denied).
function notConnected(answers = { status: 'asking', code: '482 913' }) {
  const calls = loopback()
  const listeners = new Set()
  let connected = false
  const base = globalThis[BRIDGE]
  globalThis[BRIDGE] = {
    ...base,
    devices: async ({ bots = true } = {}) => [connected
      ? { ...HOME, ...(bots ? { bots: [{ name: '小巧', role: '助理', main: true }, { name: '陆离', role: '幻灯片', main: false }] } : {}) }
      : { ...HOME, connected: false }],
    pair: async (device, why) => {
      calls.push(['pair', device, why])
      const answer = typeof answers === 'function' ? answers() : answers
      if (answer.status === 'trusted') connected = true
      return answer
    },
    cancelPair: async (device) => { calls.push(['cancelPair', device]) },
    watch: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const fire = (event, data) => {
    if (event === 'paired') connected = true
    for (const listener of listeners) listener(event, data)
  }
  return { calls, fire }
}
const named = (calls, name) => calls.filter(([kind]) => kind === name)

test('work for a computer not connected yet waits for it to allow the connection, then goes over in order', async (t) => {
  const { calls, fire } = notConnected()
  const { rt, agents, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })

  assert.match(await tool('list_devices', {}, 'a'), /^家里的 iMac \(online, not connected to this computer yet\)/)
  const result = await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '把相册按地点分好' }, 'a')
  assert.match(result, /^Waiting for 家里的 iMac to allow the connection \(code 482 913\)/)
  assert.match(result, /Do not call message_remote_bot again for this work\./)
  assert.deepEqual(named(calls, 'pair'), [['pair', 'devB', { from: '小巧', to: '陆离' }]])
  const [id, work] = Object.entries(rt.state.works).find(([, entry]) => entry.from === 'a')
  assert.match(result, new RegExp(`Hand-off id: ${id}\\.$`))
  assert.equal(work.remote.pairing.code, '482 913')
  assert.equal(work.remote.pairing.message, '把相册按地点分好')
  assert.deepEqual(rt.qiaoHandoffs().map(entry => [entry.id, entry.for, entry.computer, entry.bot, entry.state, entry.code]), [[id, 'a', '家里的 iMac', '陆离', 'waiting', '482 913']])
  assert.equal(named(calls, 'delegate').length, 0)
  assert.equal(sentTo(agents, 'b').length, 0)

  // More work for it meanwhile waits on the same request.
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '再挑十张做相册封面' }, 'a')
  assert.equal(named(calls, 'pair').length, 1)

  // Allowed there: both go over, first one first.
  await rt.qiaoSweepPairing()
  fire('paired', { device: 'devB' })
  await until(() => named(calls, 'delegate').length === 2, 'both hand-offs')
  assert.deepEqual(named(calls, 'delegate').map(([, , payload]) => payload.message), ['把相册按地点分好', '再挑十张做相册封面'])
  assert.equal(named(calls, 'delegate')[0][2].id, id)
  await until(() => rt.qiaoHandoffs().every(entry => entry.state === 'sent'), 'the cards to say handed over')
  assert.equal(rt.state.works[id].remote.pairing, undefined)
  await until(() => sentTo(agents, 'b').length === 2, '陆离 to get both')
  assert.match(textOf(sentTo(agents, 'b')[0][1].content), /^\[Message from 公司 MacBook · 小巧\]\n把相册按地点分好$/)
})

test('work that waited for the connection: a file gone by then is named to the asking Bot in a note', async (t) => {
  const { fire } = notConnected()
  const { rt, agents, emit, home, tool, preStep, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  const post = join(home, 'post.md')
  writeFileSync(post, 'x')
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '发博客', files: [post] }, 'c')
  rmSync(post)
  await rt.qiaoSweepPairing()
  fire('paired', { device: 'devB' })
  await until(() => sentTo(agents, 'c').length >= 1, 'the note to 阿岚')
  const [, note] = sentTo(agents, 'c').at(-1)
  assert.match(textOf(note.content), /^\[Qiao · work you handed to another computer\]\n家里的 iMac · 陆离: the work went over once 家里的 iMac was connected\. The files did not go with it: no longer on this computer/)
  // Its turn tells the user (not the guide for a group's news).
  take(agents, emit, 'c')
  emit('c', 'turn/start', { turn: 1 })
  const guide = await preStep('c', [{ role: 'user', content: note.content, source: note.source }])
  assert.match(guide, /Some files did not go with work you handed to another computer\. Tell the user/)
  assert.doesNotMatch(guide, /News from the group/)
})

test('declined there, the asking Bot is told it was not delivered; the card says so', async (t) => {
  const { calls, fire } = notConnected()
  const { rt, agents, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '整理照片' }, 'a')
  const [id] = Object.entries(rt.state.works).find(([, entry]) => entry.from === 'a')
  await rt.qiaoSweepPairing()
  fire('denied', { device: 'devB', reason: 'denied' })
  await until(() => sentTo(agents, 'a').length >= 1, 'the note to 小巧')
  const [, note] = sentTo(agents, 'a').at(-1)
  assert.match(textOf(note.content), /^\[Not delivered to 家里的 iMac · 陆离[^\]]*\]\n\[家里的 iMac declined the connection, so the work never reached it\.\] Tell the user; do not ask that computer to connect again on your own\.$/)
  assert.equal(note.source.role, 'reply')
  assert.equal(note.source.replyTo, id)
  assert.equal(rt.state.works[id], undefined)
  assert.deepEqual(rt.qiaoHandoffs().map(entry => [entry.id, entry.state]), [[id, 'declined']])
  assert.equal(named(calls, 'delegate').length, 0)
})

test('answered at once: with auto-trust there the work goes over now', async (t) => {
  const { calls } = notConnected({ status: 'trusted' })
  const { rt, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  assert.match(await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: 'x' }, 'a'), /^Delivered to 陆离 on 家里的 iMac\./)
  assert.equal(named(calls, 'delegate').length, 1)
  assert.deepEqual(rt.qiaoHandoffs(), [])
})

test('answered at once: access turned off there, or declined, refuses the call and keeps no work', async (t) => {
  let answer = { status: 'disabled' }
  notConnected(() => answer)
  const { rt, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  await assert.rejects(tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: 'x' }, 'a'), /does not allow access from the user's other computers/)
  answer = { status: 'denied' }
  await assert.rejects(tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: 'x' }, 'a'), /家里的 iMac declined the connection/)
  assert.deepEqual(Object.values(rt.state.works).filter(work => work.remote !== undefined), [])
})

test('nobody answers in time, or the user cancels: not delivered, and the request there is taken back', async (t) => {
  const { calls } = notConnected()
  const { rt, agents, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '一' }, 'a')
  const [first] = Object.entries(rt.state.works).find(([, entry]) => entry.from === 'a')
  rt.state.works[first].remote.pairing.until = Date.now() - 1
  await rt.qiaoSweepPairing()
  await until(() => sentTo(agents, 'a').length >= 1, 'the timeout note')
  assert.match(textOf(sentTo(agents, 'a').at(-1)[1].content), /\[Nobody allowed the connection on 家里的 iMac within 10 minutes, so the work never reached it\.\]/)
  assert.deepEqual(named(calls, 'cancelPair'), [['cancelPair', 'devB']])
  assert.equal(rt.qiaoHandoffs().find(entry => entry.id === first).state, 'timeout')

  // Asked again for new work; the user cancels it from the card.
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '二' }, 'a')
  assert.equal(named(calls, 'pair').length, 2)
  const [second] = Object.entries(rt.state.works).find(([, entry]) => entry.from === 'a' && entry.remote?.pairing !== undefined)
  assert.deepEqual(await rt.qiaoCancelHandoff(second), { ok: true })
  await until(() => sentTo(agents, 'a').length >= 2, 'the cancel note')
  assert.match(textOf(sentTo(agents, 'a').at(-1)[1].content), /\[The user cancelled the connection to 家里的 iMac, so the work never reached it\.\]/)
  assert.equal(named(calls, 'cancelPair').length, 2)
  assert.equal(rt.qiaoHandoffs().find(entry => entry.id === second).state, 'cancelled')
  assert.deepEqual(await rt.qiaoCancelHandoff(second), { ok: false })

  // drop_queued withdraws one still waiting without calling that computer.
  await tool('message_remote_bot', { computer: '家里的 iMac', to: '陆离', message: '三' }, 'a')
  assert.match(await tool('drop_queued', { computer: '家里的 iMac' }, 'a'), /^Withdrew the work handed to 家里的 iMac · 陆离/)
  assert.equal(named(calls, 'withdraw').length, 0)
  assert.equal(named(calls, 'cancelPair').length, 3)
})

test('task sheet on: message_remote_bot is checked as message_bot is: done_when, then the simplest form', async (t) => {
  loopback()
  const { rt, tool, stop } = await start()
  t.after(async () => { await stop(); delete globalThis[BRIDGE] })
  rt.state.prefs = { ...(rt.state.prefs ?? {}), taskSheet: true }
  await assert.rejects(tool('message_remote_bot', { computer: '家里的 imac', to: '陆离', message: '把周报做成 PPT' }, 'a'), /done_when is missing/)
  assert.deepEqual(rt.state.works, {}, 'nothing went over')
  // The second miss in a row: who and what are enough.
  assert.match(await tool('message_remote_bot', { computer: '家里的 imac', to: '陆离', message: '把周报做成 PPT' }, 'a'), /^Delivered to 陆离 on 家里的 iMac/)
  assert.match(await tool('message_remote_bot', { computer: '家里的 imac', to: '陆离', message: '再把月报做成 PPT', done_when: '10 页的 PPT 文件' }, 'a'), /^Delivered to 陆离 on 家里的 iMac/)
})

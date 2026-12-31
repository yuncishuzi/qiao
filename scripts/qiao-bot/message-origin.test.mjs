// "本条来自：Qiao 客户端" (qiao/message-origin.js), through the built bundle: a message the
// user typed in the Bot page is marked by its requestId and the Bot hears where it came
// from; a message from the IM bots (no mark) or a relay from another Bot hears nothing new;
// the Bot page does not show the line.
//
//   vendor/dsh/node --test scripts/qiao-bot/message-origin.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { HOST_SENDER, SOURCE_KIND, USER_SENDER } from '../../internal/app/plugins/qiao-bot/src/host/constants.js'
import { transcriptOf } from '../../internal/app/plugins/qiao-bot/qiao/export.js'
import { createMessageOrigins, install as installOrigins, originLine } from '../../internal/app/plugins/qiao-bot/qiao/message-origin.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)
const LINE = '本条来自：Qiao 客户端（这台电脑）'
const AWAY_BASE = '用户不在这台电脑前：这台电脑上的文件路径、在这里打开的窗口，他都看不到；要给他的文件作为附件发。'
const AWAY = AWAY_BASE + '你的浏览器（browser_tab_*）例外：要他登录、过验证、付款时照样用 browser_tab_handoff 发交接卡，他在手机或另一台电脑上点开卡片就能看到并接管这个浏览器，不用回到这台电脑前。'
// The shell's browser endpoint (macOS / Windows); the cloud computer has none.
const BROWSER = { QIAO_BROWSER_API: 'http://127.0.0.1:1/browser', QIAO_BROWSER_TOKEN: 't' }

function start() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-origin-'))
  // The attachment store a message with pictures or files goes through (qiao/attachments.js).
  const attachments = {
    saveImages: async inputs => inputs.map((input, index) => ({ attachmentId: `sha256:i${index}`, mediaType: input.mediaType })),
    admitEncodedFile: async file => ({ attachmentId: `sha256:${file.name}`, name: file.name, bytes: 3 }),
  }
  const ctx = fakeContext({ services: { attachments } })
  const workspaces = new Map()
  const prompts = []
  const steered = []
  let sessions = 0
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'deepseek-v4-flash' }],
      resolveModelInfo: async () => ({}),
    },
    workspaceRegistry: {
      get: id => workspaces.get(id),
      resolveByPath: async () => undefined,
      create: async (path) => {
        const workspace = { id: `w${workspaces.size + 1}`, path }
        workspaces.set(workspace.id, workspace)
        return workspace
      },
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: `s${++sessions}` }),
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: () => {}, steer: message => steered.push(message) } }),
      selectModel: async () => {},
      prompt: async (request) => {
        prompts.push(request)
        return { accepted: true }
      },
      page: async () => ({ events: [] }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    route = options
    return register(options)
  }
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false })
  const call = async (endpoint, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  const hooks = (ctx.listeners.get('agent/pre-step') ?? []).filter(listener => String(listener).includes('rpcId'))
  assert.equal(hooks.length, 1, 'one pre-step hook reads the request ids')
  const [hook] = hooks
  const step = (messages, kind = 'continue', signal = new AbortController().signal) =>
    hook({ agent: { id: 's1', session: { id: 's1' } }, signal }, async () => ({ kind, messages }))
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { call, ctx, rt, prompts, steered, step, stop }
}

const said = (text, source) => ({ role: 'user', content: [{ type: 'text', text }], source })

test('by default a mark lasts two hours (a message queued behind a long turn is taken late)', () => {
  let time = 1_000
  const origins = createMessageOrigins({ now: () => time })
  origins.mark('queued')
  origins.mark('stale')
  time += 90 * 60 * 1000
  assert.equal(origins.take('queued'), 'client')
  time += 31 * 60 * 1000
  assert.equal(origins.take('stale'), undefined)
})

test('mark and take: once, not after it expired, the oldest dropped past maxEntries', () => {
  let time = 1_000
  const origins = createMessageOrigins({ now: () => time, ttlMs: 100, maxEntries: 2 })
  origins.mark('a')
  assert.equal(origins.take('a'), 'client')
  assert.equal(origins.take('a'), undefined)

  origins.mark('late')
  time += 100
  assert.equal(origins.take('late'), undefined)

  origins.mark('x')
  origins.mark('y')
  origins.mark('z')
  assert.equal(origins.take('x'), undefined)
  assert.equal(origins.take('y'), 'client')
  assert.equal(origins.take('z'), 'client')

  assert.doesNotThrow(() => {
    origins.mark(undefined)
    origins.mark(42)
    origins.mark({ id: 'a' })
  })
  assert.equal(origins.take(undefined), undefined)
})

test('a message typed in the Bot page hears where it came from, once, right after it', async (t) => {
  const h = start()
  t.after(h.stop)
  assert.equal(h.rt.clientRequestId('r1'), 'r1')

  const before = said('先看一下这个', { kind: 'user', rpcId: 'r0' })
  const typed = said('帮我整理周报', { kind: 'user', rpcId: 'r1' })
  const after = said('note', { kind: 'qiao-elsewhere' })
  const decision = await h.step([before, typed, after])
  assert.equal(decision.messages.length, 4)
  assert.equal(decision.messages[0], before)
  assert.equal(decision.messages[1], typed)
  assert.equal(decision.messages[3], after)
  const line = decision.messages[2]
  assert.equal(line.role, 'user')
  assert.deepEqual(line.content, [{ type: 'text', text: LINE }])
  assert.equal(line.source.kind, 'qiao-origin')
  assert.equal(line.source.form, 'notice')
  assert.deepEqual(line.source.sections, [{ name: 'qiao-origin', text: LINE }])

  // The same request in a later step: nothing again.
  const again = [typed]
  assert.equal((await h.step(again)).messages, again)
})

test('several client messages in one step get one line, after the last of them', async (t) => {
  const h = start()
  t.after(h.stop)
  h.rt.clientRequestId('a')
  h.rt.clientRequestId('b')
  const im = said('[IM]', { kind: 'user', rpcId: 'im-1' })
  const a = said('一', { kind: 'user', rpcId: 'a' })
  const b = said('二', { kind: 'user', rpcId: 'b' })
  const decision = await h.step([a, b, im])
  assert.deepEqual(decision.messages.map(message => message.content[0].text), ['一', '二', LINE, '[IM]'])
})

test('qiaoOwnUserMessage: a Bot\'s own chat takes only the user\'s own marked words; groups never; Agent Sessions left to the caller', async (t) => {
  const h = start()
  t.after(h.stop)
  const own = h.rt.qiaoOwnUserMessage
  h.rt.chatOwners.set('c1', 'b1')
  h.rt.groupOwners.set('g1', { roomId: 'room1', botId: 'b1' })
  h.rt.clientRequestId('r1')
  assert.equal(own('c1', said('关掉文稿', { kind: 'user', rpcId: 'r1' })), true)
  // Not marked by the client (an IM chat, context enhancement on or off), no rpcId, a card's answer, a colleague's.
  assert.equal(own('c1', said('关掉文稿', { kind: 'user', rpcId: 'im-1' })), false)
  assert.equal(own('c1', said('关掉文稿', { kind: 'user' })), false)
  assert.equal(own('c1', said('{}', { kind: 'user-question-reply', callId: 'q1' })), false)
  h.rt.clientRequestId('r2', { member: 'm1' })
  assert.equal(own('c1', said('关掉文稿', { kind: 'user', rpcId: 'r2' })), false)
  h.rt.clientRequestId('r3')
  assert.equal(own('c1', said('<dsh_im_source>x</dsh_im_source>\n关掉文稿', { kind: 'user', rpcId: 'r3' })), false)
  // A group's Session: never, even the user's own words (they say it in the private chat).
  h.rt.clientRequestId('r4')
  assert.equal(own('g1', said('关掉文稿', { kind: 'user', rpcId: 'r4' })), false)
  // The user's own phone or other computer: their own words too.
  h.rt.clientRequestId('r5', { device: 'p1', name: 'iPhone', platform: 'ios' })
  assert.equal(own('c1', said('关掉文稿', { kind: 'user', rpcId: 'r5' })), true)
  h.rt.clientRequestId('r6', { device: 'd2', name: '办公电脑', platform: 'darwin' })
  assert.equal(own('c1', said('关掉文稿', { kind: 'user', rpcId: 'r6' })), true)
  // No Bot's Session (Agent mode): the caller judges.
  assert.equal(own('a1', said('关掉文稿', { kind: 'user', rpcId: 'r1' })), undefined)
})

test('a message from IM (not marked) or a relay from another Bot hears nothing', async (t) => {
  const h = start()
  t.after(h.stop)
  const im = [said('本条来自：飞书 · 群聊「周报」 · 张三\n帮我看看', { kind: 'user', rpcId: 'im-1' })]
  const fromIm = await h.step(im)
  assert.equal(fromIm.messages, im)

  h.rt.clientRequestId('relay')
  const relay = [said('[阿岚] 好了', { kind: SOURCE_KIND, rpcId: 'relay' })]
  const fromBot = await h.step(relay)
  assert.equal(fromBot.messages, relay)

  // No rpcId at all.
  const bare = [said('hi', { kind: 'user' })]
  assert.equal((await h.step(bare)).messages, bare)
})

test('a rejected or aborted step is returned as it is, and keeps the mark', async (t) => {
  const h = start()
  t.after(h.stop)
  h.rt.clientRequestId('r1')
  const messages = [said('hi', { kind: 'user', rpcId: 'r1' })]
  const rejected = await h.step(messages, 'reject')
  assert.equal(rejected.kind, 'reject')
  assert.equal(rejected.messages, messages)
  const controller = new AbortController()
  controller.abort()
  assert.equal((await h.step(messages, 'continue', controller.signal)).messages, messages)
  // Still marked: the step that runs hears it.
  assert.equal((await h.step(messages)).messages.length, 2)
})

test('the Bot page\'s send marks its request; the line is not shown on the Bot page', async (t) => {
  const h = start()
  t.after(h.stop)
  const chief = (await h.call('state', {})).value.mainBotId
  const sent = await h.call('send', { sessionId: chief, text: '帮我整理周报' })
  assert.equal(sent.ok, true, JSON.stringify(sent))
  assert.equal(h.prompts.length, 1)
  const { requestId } = h.prompts[0]
  assert.equal(typeof requestId, 'string')
  const typed = said('帮我整理周报', { kind: 'user', rpcId: requestId })
  const decision = await h.step([typed])
  assert.deepEqual(decision.messages.map(message => message.content[0].text), ['帮我整理周报', LINE])

  // The Bot page: the user's message shows, the origin line does not.
  const chat = h.rt.chatOf(chief)
  const event = (seq, message) => ({ type: 'user/message', seq, time: seq, data: { content: message.content, source: message.source } })
  const shown = h.rt.displayItems(chat, [event(1, decision.messages[0])])
  assert.equal(shown.length, 1)
  assert.equal(shown[0].kind, 'user')
  assert.equal(shown[0].text, '帮我整理周报')
  assert.deepEqual(h.rt.displayItems(chat, [event(2, decision.messages[1])]), [])
})

test('a message with a file, steered into the running turn, hears the same line at the next step, once', async (t) => {
  const h = start()
  t.after(h.stop)
  const chief = (await h.call('state', {})).value.mainBotId
  const sent = await h.call('send', { sessionId: chief, text: '看看这个表', files: [{ name: '周报.xlsx', data: Buffer.from('abc').toString('base64') }] })
  assert.equal(sent.ok, true, JSON.stringify(sent))
  // It took the uploads path: steered into the Session, no prompt RPC.
  assert.equal(h.prompts.length, 0)
  assert.equal(h.steered.length, 1)
  const [message] = h.steered
  assert.equal(message.source.kind, 'user')
  assert.equal(typeof message.source.rpcId, 'string')
  assert.deepEqual(message.content.map(block => block.type), ['text', 'file'])

  // The next step reads the steered message: the line follows it.
  const decision = await h.step([message])
  assert.equal(decision.messages.length, 2)
  assert.equal(decision.messages[0], message)
  assert.equal(decision.messages[1].source.kind, 'qiao-origin')
  assert.deepEqual(decision.messages[1].content, [{ type: 'text', text: LINE }])
  // Only once: the step after that hears nothing new.
  const again = [message]
  assert.equal((await h.step(again)).messages, again)
})

test('a message from the user\'s phone or another computer says which', () => {
  assert.equal(originLine('client', BROWSER), LINE)
  assert.equal(originLine({ device: 'd1', name: '小米 14', platform: 'android' }, BROWSER), `本条来自：手机上的 Qiao（Android · 小米 14）。`)
  assert.equal(originLine({ device: 'd2', name: '', platform: 'ios' }, BROWSER), `本条来自：手机上的 Qiao（iOS）。`)
  assert.equal(originLine({ device: 'd3', name: '公司 MacBook', platform: 'mac' }, BROWSER), `本条来自：另一台电脑「公司 MacBook」（Mac）上的 Qiao。`)
  assert.equal(originLine({ device: 'd4', name: '', platform: '' }, BROWSER), `本条来自：另一台电脑上的 Qiao。`)
})

test('without a built-in browser (the cloud computer) the line does not send the Bot to browser_tab_handoff', () => {
  assert.equal(originLine({ device: 'd1', name: '小米 14', platform: 'android' }, {}), `本条来自：手机上的 Qiao（Android · 小米 14）。`)
  assert.equal(originLine({ device: 'd3', name: '', platform: 'mac' }, { QIAO_CLOUD_COMPUTER: '1' }), `本条来自：另一台电脑（Mac）上的 Qiao。`)
  assert.equal(originLine('client', {}), LINE)
})

test('send relayed from a phone marks its request with that device', async (t) => {
  const h = start()
  t.after(h.stop)
  const chief = (await h.call('state', {})).value.mainBotId
  const api = globalThis[Symbol.for('qiao.bot.remote')].api
  const phone = { device: 'p1', name: 'iPhone', platform: 'ios' }
  const sent = await api('send', { sessionId: chief, text: '把周报发我' }, undefined, phone)
  assert.equal(sent.ok, true, JSON.stringify(sent))
  const typed = said('把周报发我', { kind: 'user', rpcId: h.prompts[0].requestId })
  const decision = await h.step([typed])
  assert.deepEqual(decision.messages.map(message => message.content[0].text), ['把周报发我', originLine(phone)])

  // With pictures or files too.
  await api('send', { sessionId: chief, text: '看图', images: [{ data: Buffer.from('png').toString('base64'), mediaType: 'image/png' }] }, undefined, phone)
  const steered = h.steered.at(-1)
  const step = await h.step([steered])
  assert.equal(step.messages.at(-1).content[0].text, originLine(phone))
})

// 2026-11-27: a group's replies handed back to the poster (src/host/groups.js reportRound) come
// from no Bot, so deliver() names the sender 'You' — a word for the model. The Bot page showed
// "You 把工作交还给你"; the event now carries no name, only the group it came from.
test('a relay no Bot sent carries no name on the Bot page; a Bot\'s keeps its name', async (t) => {
  const h = start()
  t.after(h.stop)
  const chief = (await h.call('state', {})).value.mainBotId
  const chat = h.rt.chatOf(chief)
  const relay = (seq, source) => ({ type: 'user/message', seq, time: seq, data: { content: [{ type: 'text', text: 'Replies to your post (oldest first):\nA: ok' }], source: { kind: SOURCE_KIND, form: 'relay', exchangeId: `x${seq}`, ...source } } })
  const [fromGroup] = h.rt.displayItems(chat, [relay(1, { role: 'report', senderName: 'You', roomId: 'room-1' })])
  assert.equal(fromGroup.kind, 'event')
  assert.equal(fromGroup.role, 'report')
  assert.equal(fromGroup.name, null)
  assert.equal(fromGroup.botId, null)
  assert.equal(fromGroup.roomId, 'room-1')
  const [fromBot] = h.rt.displayItems(chat, [relay(2, { role: 'report', senderName: '小满', senderSessionId: 'session-b' })])
  assert.equal(fromBot.name, '小满')
  assert.equal(fromBot.botId, 'session-b')
  // A Bot on the user's other computer has a label and no Session here: its name stays.
  const [remote] = h.rt.displayItems(chat, [relay(3, { role: 'reply', senderName: '小巧（公司电脑）' })])
  assert.equal(remote.name, '小巧（公司电脑）')
})

// 2026-11-27: Qiao's own notes to a Bot (deliver's byHost: what is left of a task, a call held,
// what the user said more…) showed as "Qiao 回复了", a row that opened nothing. They are for the
// model only: no row, the same text to the model as before, and Sessions from before the mark
// (no sender, 'Qiao') are left out too. The group's replies and other computers' Bots still show.
test('a note of Qiao\'s own is not a row on the Bot page; the model reads it as before', async (t) => {
  const h = start()
  t.after(h.stop)
  const chief = (await h.call('state', {})).value.mainBotId
  const chat = h.rt.chatOf(chief)
  await h.rt.deliver({ toId: chief, role: 'reply', work: 'w1', note: 'rows-back', byHost: true, steer: true, text: 'Where it stands: A done.' })
  const marked = h.steered.at(-1)
  assert.equal(marked.source.byHost, true)
  assert.equal(marked.source.senderName, HOST_SENDER)
  assert.equal(marked.source.senderSessionId, undefined)
  // How these notes went before the mark: from a label 'Qiao'. The model's text is the same.
  await h.rt.deliver({ toId: chief, role: 'reply', work: 'w1', note: 'rows-back', remoteLabel: 'Qiao', steer: true, text: 'Where it stands: A done.' })
  const before = h.steered.at(-1)
  assert.deepEqual(marked.content, before.content)
  assert.equal(before.source.byHost, undefined)
  const logged = (seq, message) => ({ type: 'user/message', seq, time: seq, data: { content: message.content, source: message.source } })
  assert.deepEqual(h.rt.displayItems(chat, [logged(1, marked)]), [], 'marked')
  assert.deepEqual(h.rt.displayItems(chat, [logged(2, before)]), [], 'from before the mark')
  // The export still says what it was.
  const jsonl = [JSON.stringify({ id: chat }), JSON.stringify(logged(3, marked)), JSON.stringify(logged(4, before))].join('\n')
  assert.equal((transcriptOf(jsonl).match(/\*\*Qiao 的提醒（reply）\*\*/g) ?? []).length, 2)

  // A Bot on another computer that is not down: its reply still shows under its name, and so
  // does a group's replies handed back; Qiao's word that the work never went over does not.
  const relay = (seq, source) => ({ type: 'user/message', seq, time: seq, data: { content: [{ type: 'text', text: 'x' }], source: { kind: SOURCE_KIND, form: 'relay', exchangeId: `x${seq}`, ...source } } })
  const [remote] = h.rt.displayItems(chat, [relay(5, { role: 'reply', senderName: '小巧（公司电脑）' })])
  assert.equal(remote.kind, 'event')
  assert.equal(remote.name, '小巧（公司电脑）')
  await h.rt.deliver({ toId: chief, role: 'reply', note: 'undelivered', replyTo: 'x9', remoteLabel: '小巧（公司电脑）', byHost: true, steer: true, text: 'That computer did not connect.' })
  const undelivered = h.steered.at(-1)
  assert.equal(undelivered.source.senderName, '小巧（公司电脑）', 'the model hears it as before')
  assert.match(undelivered.content[0].text, /小巧（公司电脑）/)
  assert.deepEqual(h.rt.displayItems(chat, [logged(6, undelivered)]), [])
  const [fromGroup] = h.rt.displayItems(chat, [relay(7, { role: 'report', senderName: USER_SENDER, roomId: 'room-1' })])
  assert.equal(fromGroup.kind, 'event')
  assert.equal(fromGroup.roomId, 'room-1')
  assert.equal(fromGroup.name, null)
})

// local-agents spec §9.5 (review 12-18): a message the user sent while a long turn ran is still theirs when its step
// comes, past 10 minutes; a card's answer is theirs from Qiao's page (`byUser`) or their own device, not from IM.
test('who sent a request is kept a day; who answered a card', () => {
  const realNow = Date.now
  let now = realNow()
  Date.now = () => now
  try {
    const rt = { ctx: { on: () => {} }, chatOwners: new Map() }
    installOrigins(rt)
    rt.clientRequestId('u2')
    now += 12 * 60 * 1000
    assert.equal(rt.qiaoUserRequest('u2'), true)
    now += 25 * 60 * 60 * 1000
    assert.equal(rt.qiaoUserRequest('u2'), false)
    assert.equal(rt.qiaoUserAnswer(undefined, true), true)
    assert.equal(rt.qiaoUserAnswer(undefined, undefined), false)
    assert.equal(rt.qiaoUserAnswer({ device: 'p', name: 'iPhone', platform: 'ios' }), true)
    assert.equal(rt.qiaoUserAnswer({ member: { name: '张三' } }, true), false)
  } finally { Date.now = realNow }
})

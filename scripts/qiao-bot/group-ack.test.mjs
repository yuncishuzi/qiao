// A person's 「收到」 in a group calls no Bot (qiao/group-ack.js, 2026-12-08: a colleague
// answered 「1」 to the Main Bot's hand-off and it asked what 「1」 meant).
//
//   vendor/dsh/node --test scripts/qiao-bot/group-ack.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

import { ackOnly, asksSomething, isAck } from '../../internal/app/plugins/qiao-bot/qiao/group-ack.js'

test('isAck: the ways a work chat says 收到, and nothing more', () => {
  for (const text of ['1', '11', '１', '收到', '收到！', '收到👍', '好的', '好滴~', '嗯嗯', 'OK', 'ok了', '👌', '👍👍', '🙏', '明白了', '知道了。', '收到，谢谢', '好的，辛苦了', '没问题', 'got it', 'Thanks!']) {
    assert.equal(isAck(text), true, text)
  }
  for (const text of ['行吧，就这样', '先这样吧', '那就这样']) assert.equal(isAck(text), true, text)
  for (const text of ['这样不行', '就这样改', '先这样改一下标题']) assert.equal(isAck(text), false, text)
  for (const text of ['', '1个', '收到，明天下午到', '好的，但设备还没到', '@小巧 收到', '12', '2', '为什么', '好的\n还有一件事', '不行', '收到了吗', '明天去']) {
    assert.equal(isAck(text), false, text)
  }
})

test('asksSomething: a question near the end or numbered choices wait for an answer', () => {
  assert.equal(asksSomething('@方志远 东湖明辉供热明天（12.9 周三）过去调试，麻烦现场配合一下，调试完把结果发群里。'), false)
  assert.equal(asksSomething('要我把跟踪表也一起更新吗？'), true)
  assert.equal(asksSomething('Shall I update the sheet too?'), true)
  assert.equal(asksSomething('能去的回复1'), true)
  assert.equal(asksSomething('两个方案：\n1. 周三去\n2. 周四去'), true)
  // Waiting with no question mark (lab 12-17 ack-private-offer): its 「可以」 is a go-ahead, not a 收到.
  assert.equal(asksSomething('这段先发给你看，还没存成文件。你看这样行不行，要改哪里尽管说；你说可以了，我再保存成「活动/店庆通知.md」。'), true)
  assert.equal(asksSomething('草稿放在上面了，您确认了我就发出去。'), true)
  assert.equal(asksSomething('三个方案都列好了，等你定。'), true)
  assert.equal(asksSomething('写好了，看看合不合适。'), true)
  // The waiting line before a long draft; conditional go-aheads (review 1e1bd1c7).
  assert.equal(asksSomething('草稿写好了，你看行不行，可以的话我再保存：\n\n' + '各位顾客：店庆三周年，十二月二十日全场第二杯半价，欢迎光临。'.repeat(8)), true)
  assert.equal(asksSomething('草稿如下，没问题的话我就保存成文件。'), true)
  assert.equal(asksSomething('草稿如下，可以的话我再发到群里。'), true)
  assert.equal(asksSomething('如果可以，我就直接保存。'), true)
  assert.equal(asksSomething('是不是该把旧文件删掉，这个你来定。'), true)
  assert.equal(asksSomething('Draft below; once you confirm I will save it.'), true)
  // A plain report still takes a 「好的」 as a 收到.
  assert.equal(asksSomething('页面时不时会卡一下，已经修好了。'), false)
  assert.equal(asksSomething('这个接口动不动就超时，现在稳定了。'), false)
  assert.equal(asksSomething('通知已经存好了，放在「活动/店庆通知.md」。'), false)
  assert.equal(asksSomething('已经发给你了，明天上午我再看一眼回复。'), false)
})

test('ackOnly: judged against the latest Bot line before it', () => {
  const told = { seq: 1, who: '小巧', botId: 'm1', text: '@方志远 明天过去调试，调试完把结果发群里。' }
  const asked = { seq: 1, who: '小巧', botId: 'm1', text: '明天能过去吗？' }
  const own = { seq: 2, who: '方志远', by: { account: 'a' }, text: '1' }
  assert.equal(ackOnly('1', [told, own], 2), true)
  assert.equal(ackOnly('1', [asked, own], 2), false)
  // No Bot spoke yet: the Bots answer as before.
  assert.equal(ackOnly('好的', [own], 2), false)
})

// The rounds harness of test/rounds.test.js on the built bundle: member answers are
// played back through session events, so a round runs with no model.
function start() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-group-ack-'))
  const ctx = fakeContext()
  const workspaces = new Map()
  const sent = []
  const inboxes = new Map()
  const inboxOf = (sessionId) => {
    if (!inboxes.has(sessionId)) {
      const inbox = { nextTurn: [], nextStep: [], remove: () => false }
      inboxes.set(sessionId, inbox)
    }
    return inboxes.get(sessionId)
  }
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
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: message => sent.push({ sessionId, message }), steer: message => sent.push({ sessionId, message }) } }),
      selectModel: async () => {},
      prompt: async () => ({ accepted: true }),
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
  const emit = async (sessionId, event) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) await listener({ id: sessionId }, event)
  }
  const userMessage = text => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
  const relay = (roomId, callId) => ctx.registeredTools.get('group_relay')
    .execute({}, { agent: { id: roomId, inbox: inboxOf(roomId) }, callId, signal: new AbortController().signal })
  const answer = async (sessionId, exchangeId, text, turn) => {
    await emit(sessionId, { type: 'turn/start', data: { turn } })
    await emit(sessionId, { type: 'user/message', data: { source: { kind: 'bot', role: 'room', exchangeId }, content: [{ type: 'text', text }] } })
    await emit(sessionId, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
    await emit(sessionId, { type: 'turn/end', data: { reason: { kind: 'stop' } } })
  }
  // A message DS Bot sent a Session reaches it, as DSH would hand it over.
  const arrive = async entry => emit(entry.sessionId, { type: 'user/message', data: { source: entry.message.source, content: entry.message.content } })
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { call, emit, userMessage, relay, answer, arrive, stop, sent, ctx, rt }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20))
const waitFor = async (check) => {
  for (let at = 0; at < 100; at += 1) {
    const value = check()
    if (value !== undefined) return value
    await settle()
  }
  return undefined
}
const turnFor = (sent, ...earlier) => waitFor(() => sent.find(entry => !earlier.includes(entry) && entry.message.source.role === 'room'))


async function group(h) {
  const { call, sent } = h
  const writer = (await call('create-bot', { name: 'Writer' })).value
  const editor = (await call('create-bot', { name: 'Editor' })).value
  const made = (await call('create-room', { name: 'R1', members: [writer.id, editor.id] })).value
  await call('update-room', { id: made.id, mode: 'admin' })
  sent.length = 0
  const room = h.rt.state.rooms[made.id]
  room.log ??= []
  room.seq ??= 0
  return { writer, editor, room }
}

test('the user\'s 「1」 after a Bot hands out work goes into the log and opens no turn', async (t) => {
  const h = start()
  t.after(h.stop)
  const { writer, room } = await group(h)
  h.rt.qiaoAppendRoom(room, { who: 'Writer', botId: writer.id, text: '明天过去调试，调试完把结果发群里。' })
  await h.emit(room.id, h.userMessage('1'))
  const result = JSON.parse(await h.relay(room.id, 'relay-ack'))
  assert.equal(room.log.at(-1).text, '1')
  assert.equal(h.sent.filter(entry => entry.message.source.role === 'room').length, 0, 'no Bot is called')
  assert.equal(result.replies.filter(reply => reply.kind !== 'user').length, 0)
})

test('the user\'s 「好的」 to a Bot\'s question still calls the Bots', async (t) => {
  const h = start()
  t.after(h.stop)
  const { writer, room } = await group(h)
  h.rt.qiaoAppendRoom(room, { who: 'Writer', botId: writer.id, text: '要我把跟踪表也一起更新吗？' })
  await h.emit(room.id, h.userMessage('好的'))
  const running = h.relay(room.id, 'relay-yes')
  let finished = false
  void running.then(() => { finished = true })
  const turns = []
  for (let n = 1; n <= 4 && !finished; n += 1) {
    const turn = await turnFor(h.sent, ...turns)
    if (turn === undefined) break
    turns.push(turn)
    await h.answer(turn.sessionId, turn.message.source.exchangeId, '好，这就更新。', n)
  }
  assert.ok(turns.length >= 1, 'a Bot is called')
  await running
})

// Answers turns until the round ends; how many were called.
async function playRound(h, running) {
  let finished = false
  void running.then(() => { finished = true })
  const turns = []
  for (let n = 1; n <= 4 && !finished; n += 1) {
    const turn = await turnFor(h.sent, ...turns)
    if (turn === undefined) break
    turns.push(turn)
    await h.answer(turn.sessionId, turn.message.source.exchangeId, '好，这就改。', n)
  }
  await running
  return turns.length
}

test('a request queued with a 「谢谢」 after it is still answered: the thanks does not pick the speakers', async (t) => {
  const h = start()
  t.after(h.stop)
  const { writer, room } = await group(h)
  h.rt.qiaoAppendRoom(room, { who: 'Writer', botId: writer.id, text: '第二节改好了。' })
  await h.emit(room.id, h.userMessage('再帮我把第三节改短一点'))
  await h.emit(room.id, h.userMessage('谢谢'))
  assert.ok(await playRound(h, h.relay(room.id, 'relay-both')) >= 1, 'a Bot is called for the request')
})

test('a 「1」 typed while a Bot\'s question card is open in the group answers it: not an ack', async (t) => {
  const h = start()
  t.after(h.stop)
  const { writer, room } = await group(h)
  h.rt.qiaoAppendRoom(room, { who: 'Writer', botId: writer.id, text: '我整理了两个方案。' })
  h.rt.qiaoAppendRoom(room, { who: 'User', text: '1' })
  assert.equal(h.rt.qiaoAckOnly(room, { text: '1' }), true)
  h.rt.state.questions.seat = { id: 'q1', roomId: room.id, botId: writer.id, question: '用哪个？', options: [{ label: 'A' }, { label: 'B' }], askedAt: Date.now() }
  assert.equal(h.rt.qiaoAckOnly(room, { text: '1' }), false)
  // A card in another group does not count.
  h.rt.state.questions.seat.roomId = 'elsewhere'
  assert.equal(h.rt.qiaoAckOnly(room, { text: '1' }), true)
})

test('a colleague\'s 「收到👍」 after a hand-off calls no one either', async (t) => {
  const h = start()
  t.after(h.stop)
  const { writer, room } = await group(h)
  h.rt.qiaoAppendRoom(room, { who: 'Writer', botId: writer.id, text: '@方志远 明天过去调试，调试完把结果发群里。' })
  const by = { account: 'acc_kang', name: '方志远' }
  h.rt.qiaoAppendRoom(room, { who: by.name, by, text: '收到👍' })
  assert.equal(h.rt.qiaoAckOnly(room, { text: '收到👍', by }), true)
  assert.equal(h.rt.qiaoAckOnly(room, { text: '收到👍', by, images: [{}] }), false)
})

test('an ack gets a 👍 from the Bot that spoke last, kept by its request id, and the chat item carries it', async (t) => {
  const h = start()
  t.after(h.stop)
  const { writer, room } = await group(h)
  h.rt.qiaoAppendRoom(room, { who: 'Writer', botId: writer.id, text: '明天过去调试，调试完把结果发群里。' })
  const published = []
  h.rt.qiaoPublishRoom = (roomId, data) => published.push([roomId, data])
  const event = { type: 'user/message', data: { source: { kind: 'user', rpcId: 'rq-1' }, content: [{ type: 'text', text: '收到' }] } }
  await h.emit(room.id, event)
  await h.relay(room.id, 'relay-thumb')
  assert.equal(room.qiaoAcks['rq-1'].botId, writer.id)
  // An open chat gets the 👍 as a patch to the item it already has, a moment later (like a person who read it).
  assert.equal(published.length, 0)
  await waitFor(() => (published.length > 0 ? true : undefined))
  assert.deepEqual(published.map(([roomId, data]) => [roomId, data.ack?.rid, data.ack?.botId]), [[room.id, 'rq-1', writer.id]])
  const [item] = h.rt.roomItems([{ seq: 9, time: 9, ...event }], room.id)
  assert.equal(item.ack.botId, writer.id)
  assert.equal(item.rid, 'rq-1')
  assert.ok(Number.isFinite(item.ack.at))
})

test('a short line the word list does not know is asked of the model; its answer decides, a failure means a reply', async (t) => {
  const h = start()
  t.after(h.stop)
  const { writer, room } = await group(h)
  h.rt.qiaoAppendRoom(room, { who: 'Writer', botId: writer.id, text: '明天过去调试。' })
  const asked = []
  h.rt.botShot = async (_bot, _system, text) => {
    asked.push(text)
    if (text.includes('炸了')) throw new Error('offline')
    return text.includes('好嘞收到') ? '{"ack": true}' : '{"ack": false}'
  }
  const posts = [{ text: '好嘞收到' }, { text: '设备还没到' }, { text: '收到' }, { text: '炸了吗' }, { text: '这条消息长得已经超过了十二个字' }, { text: '提醒：开会', schedule: true }]
  for (const post of posts) h.rt.qiaoAppendRoom(room, { who: 'User', text: post.text })
  await h.rt.qiaoAckJudge(room, posts)
  assert.deepEqual(posts.map(post => post.qiaoAck), [true, false, true, false, false, undefined])
  // The word list's 「收到」 and the long line never reach the model.
  assert.equal(asked.length, 3)
})

test('a 「收到」 written mid-round keeps its request id in the round, and its item gets the 👍', async () => {
  const { replyItem } = await import('../../internal/app/plugins/qiao-bot/qiao/room-chat.js')
  const acks = { 'rq-9': { botId: 'b2', at: 7 } }
  assert.deepEqual(replyItem({ kind: 'user', text: '收到', time: 5, rid: 'rq-9' }, 'c1', rid => acks[rid]), { callId: 'c1', time: 5, kind: 'user', text: '收到', rid: 'rq-9', ack: { botId: 'b2', at: 7 } })
  assert.deepEqual(replyItem({ kind: 'user', text: '再改改', time: 6, rid: 'rq-8' }, 'c1', rid => acks[rid]), { callId: 'c1', time: 6, kind: 'user', text: '再改改', rid: 'rq-8' })
  assert.deepEqual(replyItem({ kind: 'user', text: '我说', time: 6 }, 'c1'), { callId: 'c1', time: 6, kind: 'user', text: '我说' })
})

// The user, 2026-12-08: every Bot chat, not only groups.
test('in a Bot\'s own chat, 「收到」 after its answer is written with its 👍 and starts no turn; a question, work or a card lets it through', async (t) => {
  const h = start()
  t.after(h.stop)
  const bot = (await h.call('create-bot', { name: 'Writer' })).value
  const sessionId = h.rt.chatOf(bot.id)
  let last = { who: 'you', text: 'You: 第二节改好了，按你说的去掉了表格。' }
  let before = { who: 'user', text: 'User: 把第二节的表格去掉' }
  h.rt.partLines = async function* () {
    yield last
    if (before) yield before
  }
  const records = []
  h.rt.qiaoAppendRecord = (_session, type, data) => records.push({ type, data })
  const ack = (text, requestId) => h.rt.qiaoChatAck({ sessionId, text, requestId })

  assert.equal(await ack('收到👍'), true)
  assert.equal(records[0].type, 'plugin:qiao-bot/user-said')
  assert.equal(records[0].data.text, '收到👍')
  assert.equal(records[0].data.ack.botId, bot.id)
  assert.ok(records[0].data.ack.at > Date.now(), 'shown a moment later')
  // The chat item carries it.
  const [item] = h.rt.displayItems(sessionId, [{ type: records[0].type, seq: 1, time: 5, data: records[0].data, ignorable: true }])
  assert.deepEqual([item.kind, item.text, item.ack.botId], ['user', '收到👍', bot.id])

  // Not an acknowledgement, or one the Bot's answer waits for: to the Bot as before.
  assert.equal(await ack('帮我把第三节也改了'), false)
  last = { who: 'you', text: 'You: 要我把表格也一起删掉吗？' }
  assert.equal(await ack('好的'), false)
  // An offer without a question mark: 「好的」 means go ahead.
  last = { who: 'you', text: 'You: 改好了。如果需要，我可以把第三节也一起改。' }
  assert.equal(await ack('好的'), false)
  last = { who: 'you', text: 'You: 草稿在这里，确认后我就发出去。' }
  assert.equal(await ack('好的'), false)
  // The newest answer is to work another Bot handed over (hidden from the user): the
  // user's 「好的」 may be for an earlier question.
  last = { who: 'you', text: 'You: 已改好。' }
  before = { who: 'bot', text: '小巧: 把第二节改短' }
  assert.equal(await ack('好的'), false)
  before = { who: 'user', text: 'User: 把第二节的表格去掉' }
  // The user spoke last: the Bot has not answered yet.
  last = { who: 'user', text: 'User: 改一下第二节' }
  assert.equal(await ack('好的'), false)
  last = { who: 'you', text: 'You: 改好了。' }
  // The Bot at work, or a question card of its open.
  h.rt.live.set(sessionId, { turn: 3 })
  assert.equal(await ack('好的'), false)
  h.rt.live.delete(sessionId)
  h.rt.state.questions[sessionId] = { id: 'q', question: '用哪个？', options: [] }
  assert.equal(await ack('好的'), false)
  delete h.rt.state.questions[sessionId]
  assert.equal(await ack('好的', 'phone-req-0001'), true)
  assert.equal(records.length, 2)
  // The phone sends the same request again: written once.
  assert.equal(await ack('好的', 'phone-req-0001'), true)
  assert.equal(records.length, 2)
  // A form (show_view) open in the chat: through to the Bot.
  h.rt.state.views[sessionId] = { id: 'v' }
  assert.equal(await ack('好的'), false)
  delete h.rt.state.views[sessionId]
})

test('the ack tool: the Bot puts its pick on the user\'s latest message and ends its turn; only in its own chat', async (t) => {
  const h = start()
  t.after(h.stop)
  const bot = (await h.call('create-bot', { name: 'Writer' })).value
  const sessionId = h.rt.chatOf(bot.id)
  // This turn, newest first: what the Bot wrote, the user's message that opened it, its start.
  let turnEvents = [
    { type: 'assistant/message', seq: 9, data: {} },
    { type: 'user/message', seq: 8, data: { source: { kind: 'user' } } },
    { type: 'turn/start', seq: 7, data: { turn: 3 } },
    { type: 'user/message', seq: 5, data: { source: { kind: 'user' } } },
  ]
  h.rt.eventsBackwards = async function* () { yield* turnEvents }
  const records = []
  h.rt.qiaoAppendRecord = (_session, type, data) => records.push({ type, data })
  const tool = h.ctx.registeredTools.get('ack')
  let ended = 0
  const exec = { agent: { id: sessionId, session: { id: sessionId } }, concludeTurn: () => { ended += 1 } }
  // The model is told what each icon shows (it took thanks for 🙏 and said there was no heart).
  const said = JSON.stringify(tool.parameters ?? tool.inputSchema ?? tool)
  assert.match(said, /thanks: a red heart/)
  assert.match(said, /not emoji/)
  assert.match(await tool.execute({ reaction: 'thanks' }, exec), /^Done/)
  assert.equal(ended, 1)
  assert.deepEqual([records[0].type, records[0].data.botId, records[0].data.of, records[0].data.kind], ['plugin:qiao-bot/ack', bot.id, 8, 'thanks'])
  // Left out: like. (One it does not know is refused by dsh's own check of the enum.)
  await tool.execute({}, exec)
  assert.equal(records[1].data.kind, 'like')
  await assert.rejects(tool.execute({ reaction: 'rocket' }, exec), /must be one of/)
  // The chat item it makes, which the page folds onto that message.
  const [item] = h.rt.displayItems(sessionId, [{ type: records[0].type, seq: 10, time: 5, data: records[0].data, ignorable: true }])
  assert.deepEqual([item.kind, item.of, item.reaction], ['ack', 8, 'thanks'])
  // A turn the user did not open (a schedule, a report): refused, the turn goes on to a reply.
  const userTurn = turnEvents
  turnEvents = [{ type: 'user/message', seq: 8, data: { source: { kind: 'schedule' } } }, { type: 'turn/start', seq: 7, data: { turn: 3 } }]
  assert.match(await tool.execute({}, exec), /did not write this turn/)
  // A turn opened by what the user asked while the Bot worked (side-answer AFTER, 12-15 「等会给我个爱心」):
  // the icon goes on the user's latest message before it.
  turnEvents = [{ type: 'user/message', seq: 12, data: { source: { kind: 'bot', role: 'progress', note: 'side-after', byHost: true } } }, { type: 'turn/start', seq: 11, data: { turn: 4 } }, { type: 'assistant/message', seq: 10, data: {} }, { type: 'user/message', seq: 9, data: { source: { kind: 'user' } } }]
  assert.match(await tool.execute({ reaction: 'thanks' }, exec), /^Done/)
  assert.deepEqual([records.at(-1).data.of, records.at(-1).data.kind], [9, 'thanks'])
  turnEvents = userTurn
  // A turn another Bot opened in this chat (hidden work it handed over): refused.
  h.rt.live.set(sessionId, { turn: 3 })
  h.rt.state.exchangeTurns[sessionId] = [3]
  assert.match(await tool.execute({}, exec), /not the user's/)
  delete h.rt.state.exchangeTurns[sessionId]
  h.rt.live.delete(sessionId)
  // Said while the Bot was at work (a tool call before this one in the turn): the 👍 shows, the work goes on.
  turnEvents = [{ type: 'tool/call', seq: 10, data: { name: 'bash' } }, ...userTurn]
  assert.match(await tool.execute({}, exec), /Go on with the work/)
  assert.equal(ended, 3, 'the turn was not ended')
  assert.equal(records.length, 4)
  turnEvents = userTurn
  // Anywhere else (a group seat): refused, nothing written.
  assert.match(await tool.execute({}, { agent: { id: 'not-a-chat' }, concludeTurn: () => { ended += 1 } }), /only in your own chat/)
  assert.equal(records.length, 4)
  assert.equal(ended, 3)
})

// The user, 2026-12-08: Bots coordinating in a group react instead of a 「收到」 line.
test('in a group, a member\'s ack goes on the line that called it, the turn goes on, and the round counts it as acknowledged', async (t) => {
  const h = start()
  t.after(h.stop)
  const { writer, editor, room } = await group(h)
  const tool = h.ctx.registeredTools.get('ack')
  // A round where Editor's post called Writer.
  const slot = { id: writer.id, name: 'Writer', status: 'speaking', by: editor.id }
  const round = { roomId: room.id, slots: [slot], replies: [], passed: [] }
  h.rt.roomProgress.set('call-1', round)
  h.rt.groupOwners.set('seat-w', { roomId: room.id, botId: writer.id })
  let ended = 0
  const exec = { agent: { id: 'seat-w' }, concludeTurn: () => { ended += 1 } }
  assert.match(await tool.execute({ reaction: 'fire' }, exec), /on Editor's message\. If it gave you work, do it now/)
  assert.equal(ended, 0, 'the member goes on with the work')
  assert.equal(slot.acked, true)
  const [reply] = round.replies
  assert.deepEqual([reply.kind, reply.botId, reply.on, reply.reaction], ['ack', writer.id, { botId: editor.id }, 'fire'])
  // Once per call.
  assert.match(await tool.execute({}, exec), /reacted already/)
  assert.equal(round.replies.length, 1)
  // The chat item the page folds onto Editor's line.
  const { replyItem } = await import('../../internal/app/plugins/qiao-bot/qiao/room-chat.js')
  assert.deepEqual(replyItem(reply, 'call-1'), { callId: 'call-1', time: reply.time, kind: 'ack', botId: writer.id, on: { botId: editor.id }, reaction: 'fire' })
  // A callback (the work it asked for is done), a late result or a task row: no line called it,
  // so it answers; no 👍 on the user's old message.
  slot.acked = false
  delete slot.by
  assert.match(await tool.execute({}, exec), /your cue to answer/)
  assert.equal(round.replies.length, 1)
  // Called by the user's own message: on the user's.
  slot.byUser = true
  assert.match(await tool.execute({}, exec), /on the user's message/)
  assert.deepEqual(round.replies[1].on, { user: true })
  // Not speaking in a round now: refused.
  slot.status = 'posted'
  assert.match(await tool.execute({}, exec), /Nothing called you/)
  h.rt.roomProgress.delete('call-1')
})

test('a member that reacted and wrote nothing is not counted as silent in the round', async (t) => {
  const h = start()
  t.after(h.stop)
  const { writer, room } = await group(h)
  h.rt.qiaoAppendRoom(room, { who: 'Writer', botId: writer.id, text: '开场写好了。' })
  await h.emit(room.id, h.userMessage('@Writer 再加一句结尾'))
  const running = h.relay(room.id, 'relay-react')
  const turn = await turnFor(h.sent)
  assert.ok(turn)
  // The member reacts (the ack tool sets this) and its turn ends with no text.
  for (const round of h.rt.roomProgress.values()) for (const slot of round.slots) if (slot.id === writer.id) slot.acked = true
  await h.answer(turn.sessionId, turn.message.source.exchangeId, '', 1)
  const result = JSON.parse(await running)
  assert.deepEqual(result.passed, [])
})

test('a member the user\'s message called is marked so; one a Bot\'s post called carries who', async (t) => {
  const h = start()
  t.after(h.stop)
  const { writer, room } = await group(h)
  await h.emit(room.id, h.userMessage('@Writer 写一段开场'))
  const running = h.relay(room.id, 'relay-by-user')
  const turn = await turnFor(h.sent)
  const slots = [...h.rt.roomProgress.values()].flatMap(round => round.slots)
  assert.equal(slots.find(slot => slot.id === writer.id).byUser, true)
  await h.answer(turn.sessionId, turn.message.source.exchangeId, '写好了。', 1)
  await running
})

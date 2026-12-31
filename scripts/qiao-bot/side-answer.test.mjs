// 宿主旁答 and the whole-message "stop" (Bot spec §39.10, qiao/side-answer.js, qiao/stop-words.js).
// The three cases the team log of 2026-11-21..25 showed: 小满 asked "怎么这么慢" while it worked
// (8 s to write an answer, 116 s until the page showed it); 小巧 told mid-turn "这个技能作为个人技能
// 就行" (146 s until it answered); "@小满 现在在干嘛？" asked in a group while its seat worked.
//
//   vendor/dsh/node --test scripts/qiao-bot/side-answer.test.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../../internal/app/plugins/qiao-bot/index.js'
import { SOURCE_KIND } from '../../internal/app/plugins/qiao-bot/src/host/constants.js'
import { USER_WHILE_BUSY_KIND, USER_WHILE_BUSY_NOTE, languageName } from '../../internal/app/plugins/qiao-bot/src/host/channel.js'
import { ROOM_BUSY_NOTE, SIDE_KIND, SIDE_SYSTEM, sideTags, SIDE_RECORD, SAID_RECORD, NOTICE_RECORD, conversationLines, replyText, tiesToOthers, waitLine, baseLines } from '../../internal/app/plugins/qiao-bot/qiao/side-answer.js'
import { STOP_ALL, STOP_ONE, stopKind } from '../../internal/app/plugins/qiao-bot/qiao/stop-words.js'
import { dshImport } from '../../internal/app/plugins/qiao-bot/src/dsh/load.js'
import { fakeContext } from './fake-ctx.js'

const settle = () => new Promise(resolve => setTimeout(resolve, 10))
const waitFor = async (check, ms = 2000) => {
  for (let at = 0; at < ms; at += 10) {
    const value = check()
    if (value) return value
    await settle()
  }
  return undefined
}
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function start(config = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-side-'))
  const ctx = fakeContext()
  const workspaces = new Map()
  const prompts = []
  const injected = []
  const cancelled = []
  const followed = []
  const conversations = new Map()
  const agents = new Map()
  let sessions = 0
  const agentOf = (sessionId) => {
    if (!agents.has(sessionId)) {
      const inbox = { nextStep: [], nextTurn: [], remove: () => false }
      agents.set(sessionId, {
        id: sessionId,
        inbox,
        session: { id: sessionId, deriveMessages: () => conversations.get(sessionId) ?? [], requestHeader: () => ({}) },
        followup(message) { followed.push({ sessionId, message }) },
        steer(message) { inbox.nextStep.push(message) },
        inject(message) { injected.push({ sessionId, message }) },
        cancel(reason) { cancelled.push({ sessionId, reason }) },
      })
    }
    return agents.get(sessionId)
  }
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
      resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }),
      selectModel: async () => {},
      prompt: async (request) => {
        prompts.push(request)
        return { accepted: true }
      },
      page: async () => ({ records: [], hasMore: false }),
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
  const rt = createRuntime(ctx, { home, ...config })
  const call = async (endpoint, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  let seq = 0
  const emit = (id, type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) listener({ id }, { type, seq: ++seq, time: Date.now(), data })
  }
  // The records Qiao writes into a Session (a real one takes them as plugin records).
  const records = []
  rt.qiaoAppendRecord = (session, type, data) => {
    const event = { type, seq: ++seq, time: Date.now(), data: structuredClone(data), ignorable: true }
    records.push({ sessionId: session.id, event })
    return event.seq
  }
  // The side call: each one is recorded, and answers when the test says.
  const shots = []
  rt.botShot = (bot, system, text, tag, budgets, options) => {
    const shot = { bot, system, text, tag, budgets, options, ...deferred() }
    shots.push(shot)
    return shot.promise
  }
  const hook = (ctx.listeners.get('agent/pre-step') ?? []).find(listener => String(listener).includes('byKey'))
  assert.ok(hook, 'side answers have a pre-step hook')
  const step = (messages, signal = new AbortController().signal, turn = 4) => hook({ agent: { id: 'x' }, signal, turn }, async () => ({ kind: 'continue', messages }))
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { ctx, rt, call, emit, prompts, injected, cancelled, followed, conversations, records, shots, step, stop, agentOf }
}

async function team(h) {
  const chief = (await h.call('state', {})).value.mainBotId
  const member = (await h.call('create-bot', { name: '小满', role: '客户端开发' })).value.id
  return { chief, member, chiefChat: h.rt.chatOf(chief), memberChat: h.rt.chatOf(member) }
}
// 小满 at work in its own chat on what 小巧 handed it, running the client's tests.
function memberAtWork(h, { memberChat, chief }) {
  h.emit(memberChat, 'turn/start', { turn: 4 })
  h.emit(memberChat, 'user/message', { source: { kind: SOURCE_KIND, role: 'request', senderName: '小巧', senderSessionId: chief, exchangeId: 'x-work' }, content: [{ type: 'text', text: '[Message from 小巧]\n插件页一直加载，查一下客户端这边的原因' }] })
  h.emit(memberChat, 'assistant/message', { turn: 4, message: { content: [{ type: 'text', text: '先跑一遍客户端的测试。' }, { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{}' }] } })
  h.emit(memberChat, 'tool/call', { turn: 4, callId: 'c1', name: 'bash', arguments: JSON.stringify({ command: 'npm test', description: '跑客户端测试' }) })
  h.conversations.set(memberChat, [
    { role: 'user', source: { kind: SOURCE_KIND, senderName: '小巧' }, content: [{ type: 'text', text: '[Message from 小巧]\n插件页一直加载，查一下客户端这边的原因' }] },
    { role: 'assistant', content: [{ type: 'text', text: '先跑一遍客户端的测试。' }, { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{"command":"npm test"}' }] },
  ])
}
const userMessage = (text, rpcId) => ({ id: randomUUID(), role: 'user', source: { kind: 'user', rpcId }, content: [{ type: 'text', text }] })
const notesIn = messages => messages.filter(message => message.source?.kind === SIDE_KIND || message.source?.kind === USER_WHILE_BUSY_KIND)

test('11-24 "怎么这么慢" to 小满 at work: Qiao answers at once as 小满, and the step that reads it hears so', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  const sent = await h.call('send', { sessionId: ids.member, text: '怎么这么慢' })
  assert.equal(sent.ok, true, JSON.stringify(sent))
  // The message still steers the running turn; the note of before is not added.
  assert.equal(h.prompts.length, 1)
  assert.equal(h.prompts[0].mode, 'steer')
  assert.deepEqual(h.injected.filter(item => item.message.source?.kind === USER_WHILE_BUSY_KIND), [])
  // One call, on 小满's own model, thinking off (botShot), under its own usage kind.
  await waitFor(() => h.shots.length === 1)
  const [shot] = h.shots
  assert.equal(shot.bot.name, '小满')
  assert.deepEqual(shot.tag, { sessionId: ids.memberChat, kind: 'side-answer' })
  assert.ok(shot.options.signal instanceof AbortSignal)
  // What it is given: who, what it works on and for whom, what it does now, the conversation, the message.
  assert.match(shot.text, /^Member: 小满 \(客户端开发\)/)
  assert.match(shot.text, /handed to it .* ago by 小巧\): \[Message from 小巧\] 插件页一直加载/)
  assert.match(shot.text, /What it does right now: running bash \(跑客户端测试\)/)
  assert.match(shot.text, /The latest thing it wrote while working: 先跑一遍客户端的测试。/)
  assert.match(shot.text, /小满: 先跑一遍客户端的测试。/)
  assert.match(shot.text, /"怎么这么慢"$/)
  assert.match(shot.system, /Never make up progress/)
  shot.resolve('小满：在跑客户端的测试，跑完就把结论发你。')
  // Shown in 小满's chat as its message, the name prefix gone.
  const shown = await waitFor(() => h.records.find(item => item.event.type === SIDE_RECORD))
  assert.equal(shown.sessionId, ids.memberChat)
  assert.deepEqual(shown.event.data.asks, ['怎么这么慢'])
  assert.equal(shown.event.data.text, '在跑客户端的测试，跑完就把结论发你。')
  const [item] = h.rt.displayItems(ids.memberChat, [shown.event])
  assert.equal(item.kind, 'bot')
  assert.equal(item.side, true)
  assert.equal(item.text, '在跑客户端的测试，跑完就把结论发你。')
  // The step that reads the message reads right after it that Qiao answered.
  const message = userMessage('怎么这么慢', h.prompts[0].requestId)
  const decision = await h.step([message])
  assert.equal(decision.messages[0], message)
  const notes = notesIn(decision.messages)
  assert.equal(notes.length, 1)
  assert.equal(notes[0].source.kind, SIDE_KIND)
  assert.match(notes[0].content[0].text, /Qiao already answered the user's message above for you, as you, in this chat: "在跑客户端的测试，跑完就把结论发你。"\. Do not answer it again\. If it changes your work/)
  assert.match(notes[0].content[0].text, /The user takes that answer as your word: do what it says you do, and if you do not or cannot, say so plainly in your next message\./)
  // Once: a later step hears nothing more.
  const later = [userMessage('怎么这么慢', h.prompts[0].requestId)]
  assert.equal((await h.step(later)).messages, later)
})

test('11-24 a changed requirement to 小巧 mid-turn: the step waits for the answer; 小巧 is told the team\'s work', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  h.emit(ids.chiefChat, 'turn/start', { turn: 9 })
  h.emit(ids.chiefChat, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '把这个做成技能，团队都能用' }] })
  h.emit(ids.chiefChat, 'tool/call', { turn: 9, callId: 'c9', name: 'write_file', arguments: JSON.stringify({ path: '/team/skills/发版/SKILL.md' }) })
  await h.call('send', { sessionId: ids.chief, text: '这个技能作为个人技能就行' })
  // Not the task board's title for this work, asked for as she runs her first command.
  const answers = () => h.shots.filter(entry => entry.tag?.kind !== 'title')
  await waitFor(() => answers().length === 1)
  const [shot] = answers()
  assert.equal(shot.bot.name, '小巧')
  assert.match(shot.text, /handed to it .* ago by the user\): 把这个做成技能，团队都能用/)
  assert.match(shot.text, /What it does right now: running write_file on SKILL\.md/)
  assert.match(shot.text, /Its team at work now:\n- 小满: at work in its own chat, for \d+ s, now running bash \(跑客户端测试\)/)
  // Its next step comes before the answer: it waits, then reads the message with the answer.
  const message = userMessage('这个技能作为个人技能就行', h.prompts[0].requestId)
  let decided
  const stepping = h.step([message]).then((decision) => { decided = decision })
  await settle()
  assert.equal(decided, undefined, 'the step waits for the answer')
  shot.resolve('好，改成只放在我的个人技能里，团队技能那份不建了，下一步就按这个改。')
  await stepping
  const notes = notesIn(decided.messages)
  assert.equal(notes.length, 1)
  assert.match(notes[0].content[0].text, /"好，改成只放在我的个人技能里/)
  assert.ok(h.records.some(item => item.event.type === SIDE_RECORD && item.sessionId === ids.chiefChat))
})

test('a group line that calls 小满 while its seat works: a line of 小满 that calls nobody, and the seat hears it', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  const room = (await h.call('create-room', { name: 'Qiao 迭代小组', members: [ids.chief, ids.member] })).value
  const posts = []
  h.rt.postToRoom = async (target, sender, text, extra) => { posts.push({ roomId: target.id, sender: sender.name, text, extra }) }
  const line = { who: 'User', text: '@小满 现在在干嘛？' }
  const asked = h.rt.qiaoSideAskInRoom({ room: h.rt.roomOf(room.id), member: h.rt.botOf(ids.member), sessionId: 'seat-b', exchangeId: 'x-room', line, files: [] })
  assert.equal(asked, true)
  await waitFor(() => h.shots.length === 1)
  assert.match(h.shots[0].text, /Where the user wrote: the group chat "Qiao 迭代小组", where the user called it with @/)
  h.shots[0].resolve('在查插件页为什么一直加载，正在看客户端的请求日志。')
  await waitFor(() => posts.length === 1)
  assert.deepEqual(posts[0], { roomId: room.id, sender: '小满', text: '在查插件页为什么一直加载，正在看客户端的请求日志。', extra: { progress: true, quiet: true, aud: 'user' } })
  // For the user under every 工作过程 (qiao/group-process.js); 极简模式 does not rewrite it.
  assert.equal(h.rt.qiaoSidePosted(room.id, posts[0].text), true)
  const call = { id: 'm1', role: 'user', source: { kind: SOURCE_KIND, role: 'room', roomId: room.id, exchangeId: 'x-room' }, content: [{ type: 'text', text: '[Group chat "Qiao 迭代小组" · the user mentioned you]\nUser: @小满 现在在干嘛？' }] }
  const decision = await h.step([call])
  assert.equal(notesIn(decision.messages).length, 1)
  assert.equal(decision.messages[1].source.kind, SIDE_KIND)
  // Not for: "@all", a line with no @ to it, a scheduled task, a card's answer, a line with files.
  const not = extra => h.rt.qiaoSideAskInRoom({ room: h.rt.roomOf(room.id), member: h.rt.botOf(ids.member), sessionId: 'seat-c', exchangeId: randomUUID(), files: [], ...extra })
  assert.equal(not({ line: { who: 'User', text: '@all 都说下进度' } }), false)
  assert.equal(not({ line: { who: 'User', text: '现在都在干嘛' } }), false)
  assert.equal(not({ line: { who: 'User', text: '[Scheduled task] @小满 每天汇报' } }), false)
  assert.equal(not({ line: { who: 'User', text: '@小满 现在在干嘛？' }, files: [{ name: 'a.png' }] }), false)
  assert.equal(not({ line: { who: '小巧', botId: ids.chief, text: '@小满 现在在干嘛？' } }), false)
  h.rt.qiaoSideCardLine(room.id, '@小满 选第二个')
  assert.equal(not({ line: { who: 'User', text: '@小满 选第二个' } }), false)
})

test('the call fails or is too slow: the step hears the answer-first note of before, and nothing is shown', async (t) => {
  const h = start({ sideTimeoutMs: 60 })
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  await h.call('send', { sessionId: ids.member, text: '好了吗' })
  await waitFor(() => h.shots.length === 1)
  h.shots[0].reject(new Error('503'))
  const decision = await h.step([userMessage('好了吗', h.prompts[0].requestId)])
  const notes = notesIn(decision.messages)
  assert.equal(notes.length, 1)
  assert.equal(notes[0].source.kind, USER_WHILE_BUSY_KIND)
  assert.equal(notes[0].content[0].text, USER_WHILE_BUSY_NOTE)
  // Too slow: the step that waits gives up after the time, with the same note; a late answer is dropped.
  await h.call('send', { sessionId: ids.member, text: '还要多久' })
  await waitFor(() => h.shots.length === 2)
  const slow = await h.step([userMessage('还要多久', h.prompts[1].requestId)])
  assert.equal(notesIn(slow.messages)[0].source.kind, USER_WHILE_BUSY_KIND)
  assert.equal(h.shots[1].options.signal.aborted, true, 'the late call is called off')
  h.shots[1].resolve('快好了')
  await settle()
  assert.equal(h.records.filter(item => item.event.type === SIDE_RECORD).length, 0)
  // A group seat's fallback: the group's note, and its next line goes out at once.
  const room = (await h.call('create-room', { name: 'G', members: [ids.chief, ids.member] })).value
  h.rt.qiaoSideAskInRoom({ room: h.rt.roomOf(room.id), member: h.rt.botOf(ids.member), sessionId: 'seat-g', exchangeId: 'x-g', line: { who: 'User', text: '@小满 到哪了' }, files: [] })
  await waitFor(() => h.shots.length === 3)
  h.shots[2].reject(new Error('down'))
  const call = { id: 'm2', role: 'user', source: { kind: SOURCE_KIND, role: 'room', exchangeId: 'x-g' }, content: [{ type: 'text', text: '...' }] }
  assert.equal(notesIn((await h.step([call])).messages)[0].content[0].text, ROOM_BUSY_NOTE)
})

test('pictures or files, or a Bot that is not at work: no side call, as before', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  await h.call('send', { sessionId: ids.member, text: '你好' })
  assert.equal(h.prompts.length, 1)
  memberAtWork(h, ids)
  h.rt.sendWithUploads = async () => {}
  await h.call('send', { sessionId: ids.member, text: '看看这个', files: [{ name: 'a.txt', data: Buffer.from('abc').toString('base64') }] })
  await settle()
  assert.equal(h.shots.length, 0)
})

test('「繁忙时的发送行为」: a message the page queues waits for the next turn: no side call, no answer-first note; steer and callers from before steer', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  const idle = await h.call('send', { sessionId: ids.member, text: '你好', mode: 'queue' })
  assert.deepEqual(idle, { ok: true, value: true }, 'an idle Bot: the message opens a turn, nothing waits')
  assert.equal(h.prompts[0].mode, 'queue')
  memberAtWork(h, ids)
  const queued = await h.call('send', { sessionId: ids.member, text: '做完这个再看看日志', mode: 'queue' })
  assert.deepEqual(queued, { ok: true, value: { queued: true } }, 'the page marks it as waiting for the next turn')
  assert.equal(h.prompts[1].mode, 'queue')
  await settle()
  assert.equal(h.shots.length, 0, 'no side answer for a queued message')
  assert.deepEqual(h.injected.filter(item => item.message.source?.kind === USER_WHILE_BUSY_KIND), [], 'no answer-first note')
  const steered = await h.call('send', { sessionId: ids.member, text: '怎么这么慢', mode: 'steer' })
  assert.deepEqual(steered, { ok: true, value: true })
  assert.equal(h.prompts[2].mode, 'steer')
  await waitFor(() => h.shots.length === 1)
  assert.equal(h.shots.length, 1, 'a steered message still gets the side answer')
  await h.call('send', { sessionId: ids.member, text: '还有', mode: 'later' })
  await h.call('send', { sessionId: ids.member, text: '还有呢' })
  assert.deepEqual(h.prompts.slice(3).map(prompt => prompt.mode), ['steer', 'steer'], 'unknown or no mode steers as before')
})

test('「繁忙时的发送行为」: a queued message with pictures or files goes to the host queued too, with no note', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  const uploads = []
  h.rt.sendWithUploads = async (...args) => { uploads.push(args) }
  const sent = await h.call('send', { sessionId: ids.member, text: '看看这个', mode: 'queue', files: [{ name: 'a.txt', data: Buffer.from('abc').toString('base64') }] })
  assert.deepEqual(sent.value, { queued: true })
  assert.equal(uploads[0][4], 'queue')
  await settle()
  assert.equal(h.injected.filter(item => item.message.source?.kind === USER_WHILE_BUSY_KIND).length, 0)
})

test('the turn ends before the answer is ready: it is dropped; the message opens the next turn as any message', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  await h.call('send', { sessionId: ids.member, text: '结果呢' })
  await waitFor(() => h.shots.length === 1)
  h.emit(ids.memberChat, 'turn/end', { turn: 4, reason: { kind: 'completed' } })
  assert.equal(h.shots[0].options.signal.aborted, true)
  h.shots[0].resolve('快好了')
  await settle()
  assert.equal(h.records.length, 0)
  const next = [userMessage('结果呢', h.prompts[0].requestId)]
  assert.equal((await h.step(next)).messages, next)
})

test('a second message while the call is out: one call answers both, in one message', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  await h.call('send', { sessionId: ids.member, text: '怎么这么慢' })
  await waitFor(() => h.shots.length === 1)
  await h.call('send', { sessionId: ids.member, text: '换台电脑能打开' })
  await waitFor(() => h.shots.length === 2)
  assert.equal(h.shots[0].options.signal.aborted, true, 'the first call is called off')
  assert.match(h.shots[1].text, /answer these messages together, in one message\):\n"怎么这么慢"\n"换台电脑能打开"$/)
  h.shots[0].resolve('第一句的回答')
  h.shots[1].resolve('在跑测试；换台电脑能打开这条我记下了，下一步先查这台电脑的缓存。')
  await waitFor(() => h.records.some(item => item.event.type === SIDE_RECORD))
  await settle()
  const shown = h.records.filter(item => item.event.type === SIDE_RECORD)
  assert.equal(h.records.filter(item => item.event.type === SIDE_RECORD).length, 1)
  assert.deepEqual(shown[0].event.data.asks, ['怎么这么慢', '换台电脑能打开'])
  const decision = await h.step([userMessage('怎么这么慢', h.prompts[0].requestId), userMessage('换台电脑能打开', h.prompts[1].requestId)])
  assert.equal(decision.messages.length, 3)
  assert.equal(decision.messages[2].source.kind, SIDE_KIND)
  assert.match(decision.messages[2].content[0].text, /the user's messages above/)
})

test('reply text and conversation lines', () => {
  assert.equal(replyText('**小满**：「在跑测试」', '小满'), '在跑测试')
  assert.equal(replyText('[PASS]', '小满'), '')
  const lines = conversationLines([
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '看看能发版吗' }] },
    { role: 'user', source: { kind: 'qiao-origin' }, content: [{ type: 'text', text: '本条来自：Qiao 客户端' }] },
    { role: 'assistant', content: [{ type: 'tool-call', id: 'a', name: 'read_file', arguments: '{"path":"x"}' }] },
    { role: 'tool', content: [{ type: 'text', text: 'ok' }] },
  ], '阿岚')
  assert.deepEqual(lines, ['User: 看看能发版吗', '(阿岚 ran read_file {"path":"x"})', '(result: ok)'])
})

test('the record is a plugin record a real dsh Session keeps out of the model\'s messages', async () => {
  const { appendPluginRecord, pluginRecordOf } = await dshImport('@deepseek-ai/dsh-session-store')
  const { detachedSession } = await import('./dsh-session.mjs')
  const session = await detachedSession('s-real')
  const seq = appendPluginRecord(session, SIDE_RECORD, { text: '在跑测试', asks: ['怎么这么慢'] })
  const event = session.snapshotEvents(0).at(-1)
  assert.equal(event.seq, seq)
  assert.equal(event.ignorable, true)
  assert.deepEqual(pluginRecordOf(event).data, { text: '在跑测试', asks: ['怎么这么慢'] })
  assert.deepEqual(session.deriveMessages(), [])
})

// ---------------------------------------------------------------------------
// The whole-message "stop".

test('the stop words: whole messages only; the near misses go to the Bot', () => {
  for (const word of STOP_ONE) assert.equal(stopKind(word), 'one', word)
  for (const word of STOP_ALL) assert.equal(stopKind(word), 'all', word)
  assert.equal(stopKind(' 停下！'), 'one')
  assert.equal(stopKind('Stop.'), 'one')
  assert.equal(stopKind('STOP ALL'), 'all')
  assert.equal(stopKind('全部停下。'), 'all')
  assert.equal(stopKind('@小满 停', ['小满']), 'one')
  assert.equal(stopKind('@all 都停下', ['小满']), 'all')
  for (const near of ['不要停', '别停', '停一下，先看看这个', '停车场在哪', '先停下这个，改做那个', '暂停', '停了吗', '都停了', 'stop the build and push', 'don\'t stop', '算了', '不用了', '']) {
    assert.equal(stopKind(near), undefined, near)
  }
})

test('"停下" to a member at work in its chat: its work there stops, no model call, and the chat says so', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  const stopped = []
  h.rt.qiaoStopSession = async (sessionId) => { stopped.push(sessionId) }
  const sent = await h.call('send', { sessionId: ids.member, text: '停下' })
  assert.equal(sent.ok, true)
  assert.equal(h.prompts.length, 0, 'not sent to the Bot')
  assert.equal(h.shots.length, 0, 'no model call')
  assert.deepEqual(stopped, [ids.memberChat])
  assert.deepEqual(h.records.map(item => [item.sessionId, item.event.type, item.event.data]), [
    [ids.memberChat, SAID_RECORD, { text: '停下' }],
    [ids.memberChat, NOTICE_RECORD, { reason: 'stopped', botId: ids.member }],
  ])
  assert.deepEqual(h.rt.displayItems(ids.memberChat, h.records.map(item => item.event)).map(item => [item.kind, item.text ?? item.reason]), [['user', '停下'], ['notice', 'stopped']])
  assert.match(h.injected.at(-1).message.content[0].text, /The user wrote "停下" in this chat, and Qiao stopped what you were doing/)
})

test('"停" to 小巧: its one open task stops as the board\'s 停止任务; with two it goes to 小巧; idle goes to the Bot', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  const tasks = [{ id: 't1', kind: 'request', origin: { botId: ids.chief }, members: [] }]
  h.rt.qiaoBoardView = () => tasks
  const calls = []
  h.rt.qiaoStopTask = async (id, reason) => { calls.push([id, reason]); return { stopped: ['小满'] } }
  await h.call('send', { sessionId: ids.chief, text: '先别做了' })
  assert.deepEqual(calls, [['t1', '用户在聊天里说「先别做了」']])
  assert.equal(h.prompts.length, 0)
  assert.deepEqual(h.records.at(-1).event.data, { reason: 'stopped', botId: ids.chief, name: '小满' })
  tasks.push({ id: 't2', kind: 'request', origin: { botId: ids.chief }, members: [] })
  await h.call('send', { sessionId: ids.chief, text: '先别做了' })
  assert.equal(calls.length, 1, 'which one is not guessed')
  assert.equal(h.prompts.length, 1, 'the message goes to 小巧')
  tasks.length = 0
  await h.call('send', { sessionId: ids.member, text: '停' })
  assert.equal(h.prompts.length, 2, 'nothing at work: as before')
})

test('the Stop button in a Bot\'s own chat: every open task of that chat stops, then its own turn; idle does nothing', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  const tasks = [
    { id: 't1', kind: 'request', origin: { botId: ids.chief }, members: [] },
    { id: 't2', kind: 'solo', origin: { botId: ids.chief }, members: [] },
    { id: 't3', kind: 'request', origin: { botId: ids.member }, members: [] },
  ]
  h.rt.qiaoBoardView = () => tasks
  const calls = []
  h.rt.qiaoStopTask = async (id, reason) => { calls.push([id, reason]); return { stopped: ['小满'] } }
  const sessions = []
  h.rt.qiaoStopSession = async (sessionId) => { sessions.push(sessionId) }
  const sent = await h.call('stop-chat', { botId: ids.chief })
  assert.equal(sent.value, true)
  assert.deepEqual(calls, [['t1', '用户在聊天里点了停止'], ['t2', '用户在聊天里点了停止']], 'both of 小巧\'s tasks, not 小满\'s')
  assert.deepEqual(sessions, [], 'its own turn was not at work')
  assert.equal(h.prompts.length, 0)
  assert.equal(h.shots.length, 0)
  assert.deepEqual(h.records.map(item => [item.sessionId, item.event.type, item.event.data]), [
    [ids.chiefChat, NOTICE_RECORD, { reason: 'stopped', botId: ids.chief, name: '小满' }],
  ], 'no words of the user written')
  assert.match(h.injected.at(-1).message.content[0].text, /The user pressed Stop in this chat/, 'a task of its own: told')
  // A member at work in its chat with no task: its turn stops.
  tasks.length = 0
  memberAtWork(h, ids)
  assert.equal((await h.call('stop-chat', { botId: ids.member })).value, true)
  assert.deepEqual(sessions, [ids.memberChat])
  assert.deepEqual(h.records.at(-1).event.data, { reason: 'stopped', botId: ids.member })
  // Nothing at work: nothing done.
  const before = h.records.length
  assert.equal((await h.call('stop-chat', { botId: ids.chief })).value, false)
  assert.equal(h.records.length, before)
})

test('"全部停下" anywhere: the stop-everything action; in a group, @ a member stops it there, no @ stops the group', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  const all = []
  h.rt.qiaoStopAll = async (reason) => { all.push(reason); return { text: '', alsoStopped: ['小满'] } }
  await h.call('send', { sessionId: ids.chief, text: '全部停下' })
  assert.deepEqual(all, ['用户在聊天里说「全部停下」'])
  assert.deepEqual(h.records.at(-1).event.data, { reason: 'stopped', all: true, name: '小满' })
  const room = (await h.call('create-room', { name: 'Qiao 迭代小组', members: [ids.chief, ids.member] })).value
  const members = []
  const rooms = []
  h.rt.stopMemberWork = async (roomId, botId) => { members.push([roomId, botId]); return true }
  h.rt.stopRoomWork = async (roomId) => { rooms.push(roomId); return true }
  h.rt.roomWorkView = () => ({ [room.id]: [{ botId: ids.member }] })
  const before = h.prompts.length
  await h.call('send', { sessionId: room.id, text: '@小满 停一下' })
  assert.deepEqual(members, [[room.id, ids.member]])
  assert.deepEqual(h.records.at(-1), { sessionId: room.id, event: h.records.at(-1).event })
  assert.equal(h.records.at(-1).event.type, SAID_RECORD)
  // The group's chat shows the user's words.
  assert.deepEqual(h.rt.roomItems([h.records.at(-1).event], room.id).map(item => [item.kind, item.text]), [['user', '@小满 停一下']])
  await h.call('send', { sessionId: room.id, text: '停' })
  assert.deepEqual(rooms, [room.id])
  assert.equal(h.prompts.length, before, 'none of it reached the group')
  await h.call('send', { sessionId: room.id, text: '@小满 不要停' })
  assert.equal(h.prompts.length, before + 1, 'a near miss goes to the group')
  // A colleague in a shared group stops nothing here.
  assert.equal(await h.rt.qiaoStopWords({ sessionId: room.id, text: '停', origin: { member: { account: 'u2', name: '同事' } } }), false)
})

test('through a real round: the member\'s seat is at work, the user calls it with @; no answer-first note, and the answer goes in the group', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  const room = (await h.call('create-room', { name: 'Qiao 迭代小组', members: [ids.chief, ids.member] })).value
  await h.call('update-room', { id: room.id, mode: 'admin' })
  // The seat exists and is at work on an earlier call.
  const seat = 'seat-xm'
  h.rt.roomOf(room.id).sessions = { ...h.rt.roomOf(room.id).sessions, [ids.member]: seat }
  h.rt.groupOwners.set(seat, { botId: ids.member, roomId: room.id })
  h.emit(seat, 'turn/start', { turn: 2 })
  h.emit(seat, 'tool/call', { turn: 2, callId: 'g1', name: 'bash', arguments: JSON.stringify({ description: '看客户端请求日志' }) })
  h.emit(room.id, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '@小满 现在在干嘛？' }] })
  const relay = ctx => ctx.registeredTools.get('group_relay').execute({}, { agent: { id: room.id, inbox: h.agentOf(room.id).inbox }, callId: randomUUID(), signal: new AbortController().signal })
  const running = relay(h.ctx)
  await waitFor(() => h.shots.length === 1)
  const delivered = await waitFor(() => h.agentOf(seat).inbox.nextStep.find(message => message.source?.role === 'room'))
  assert.ok(delivered, 'the call steers the seat')
  assert.doesNotMatch(delivered.content[0].text, /answer the user here in a sentence or two first/)
  assert.match(h.shots[0].text, /What it does right now: running bash \(看客户端请求日志\)/)
  h.shots[0].resolve('在看客户端的请求日志，找插件页卡住的那一步。')
  // In the round when it still runs; after it, a post of 小满 into the group that calls nobody.
  const said = '在看客户端的请求日志，找插件页卡住的那一步。'
  const posted = await waitFor(() => (h.rt.roomOf(room.id).log ?? []).find(line => line.text === said)
    ?? h.followed.find(entry => entry.sessionId === room.id && entry.message.content[0].text.endsWith(said)))
  assert.ok(posted, 'the answer went to the group')
  if (posted.message !== undefined) {
    assert.equal(posted.message.source.senderSessionId, ids.member)
    assert.equal(posted.message.source.quiet, true)
  } else assert.equal(posted.botId, ids.member)
  await running
  const decision = await h.step([delivered])
  assert.equal(decision.messages[1]?.source.kind, SIDE_KIND)
})

// 2026-11-25 lab s6: with each work run once, 小满 worked in its own chat; the user's "@小满 做到哪了？"
// in the group opened its idle seat there, whose first lines were steps, and the user saw an answer
// after 21–37 s (6–9 s before, when 小满 also, wrongly, worked in the group).
test('through a real round: the member\'s seat is free but it works in its own chat; the user\'s @ is answered at once from that chat', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  const room = (await h.call('create-room', { name: 'Qiao 迭代小组', members: [ids.chief, ids.member] })).value
  await h.call('update-room', { id: room.id, mode: 'admin' })
  memberAtWork(h, ids)
  h.emit(room.id, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '@小满 做到哪了？' }] })
  const relay = ctx => ctx.registeredTools.get('group_relay').execute({}, { agent: { id: room.id, inbox: h.agentOf(room.id).inbox }, callId: randomUUID(), signal: new AbortController().signal })
  const running = relay(h.ctx)
  await waitFor(() => h.shots.length === 1)
  assert.equal(h.shots.length, 1, 'one side call')
  assert.match(h.shots[0].text, /runs in its own chat/)
  assert.match(h.shots[0].text, /What it does right now: running bash \(跑客户端测试\)/)
  assert.match(h.shots[0].text, /插件页一直加载/)
  const said = '在自己那边跑客户端的测试，查插件页一直加载的原因，还没结论。'
  h.shots[0].resolve(said)
  const posted = await waitFor(() => (h.rt.roomOf(room.id).log ?? []).find(line => line.text === said)
    ?? h.followed.find(entry => entry.sessionId === room.id && entry.message.content[0].text.endsWith(said)))
  assert.ok(posted, 'the answer went to the group')
  // The seat's turn reads the message and, right after, that Qiao answered it.
  const seat = h.rt.roomOf(room.id).sessions?.[ids.member]
  const delivered = await waitFor(() => h.prompts.find(request => request.sessionId === seat)?.content
    ?? h.agentOf(seat ?? 'none').inbox.nextTurn.find(message => message.source?.role === 'room')
    ?? h.followed.find(entry => entry.sessionId === seat)?.message)
  assert.ok(delivered, 'the call still reaches the seat')
  const message = h.followed.find(entry => entry.sessionId === seat)?.message
  if (message !== undefined) {
    const decision = await h.step([message])
    assert.equal(decision.messages[1]?.source.kind, SIDE_KIND)
  }
  for (const waiter of h.rt.roomWaiters.values()) waiter.resolve('[PASS]')
  await running
})

test('a colleague\'s @ of a member at work in the owner\'s own chat gets no side answer from that chat', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  const room = (await h.call('create-room', { name: 'Qiao 迭代小组', members: [ids.chief, ids.member] })).value
  memberAtWork(h, ids)
  const answered = h.rt.qiaoSideAskInRoom({ room: h.rt.roomOf(room.id), member: h.rt.botOf(ids.member), sessionId: 'seat', exchangeId: 'e1', line: { text: '@小满 做到哪了？', by: { name: '王总' } }, elsewhere: ids.memberChat })
  assert.equal(answered, false)
  assert.equal(h.shots.length, 0)
})

// ---------------------------------------------------------------------------
// Between Bots (2026-11-25): a question to a Bot at work is answered at once on its behalf.

// The side calls (a step's name is a call of its own, qiao/steps.js).
const sides = h => h.shots.filter(shot => shot.tag?.kind === 'side-answer')
const repliesTo = (h, sessionId) => h.followed.filter(entry => entry.sessionId === sessionId && entry.message.source?.role === 'reply').map(entry => entry.message)
// 小巧, in a turn of its own chat, asks 小满 (at work) with message_bot.
async function chiefAsks(h, ids, args) {
  h.emit(ids.chiefChat, 'turn/start', { turn: 9 })
  h.emit(ids.chiefChat, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '问问小满测试连的哪个环境' }] })
  const out = await h.ctx.registeredTools.get('message_bot').execute({ to: '小满', ...args }, { agent: { id: ids.chiefChat }, callId: `mb${Math.random()}` })
  const question = h.agentOf(ids.memberChat).inbox.nextStep.findLast(message => message.source?.role === 'request' && message.source.senderSessionId === ids.chief)
  return { out, question }
}

test('语言: the host writes in the language the page sends (the app setting), zh/en by name, others named for the model, never collapsed to English', async (t) => {
  const h = start()
  t.after(h.stop)
  assert.equal(h.rt.uiLanguage(), undefined, 'nothing sent yet: callers fall back as before')
  await h.call('state', { locale: 'zh' })
  assert.equal(h.rt.uiLanguage(), 'Chinese (简体中文)')
  await h.call('state', { locale: 'en' })
  assert.equal(h.rt.uiLanguage(), 'English')
  await h.call('state', { locale: 'ja' })
  assert.equal(h.rt.uiLanguage(), 'Japanese')
  await h.call('state', { locale: 'pt-BR' })
  assert.match(h.rt.uiLanguage(), /Portuguese/)
  await h.call('state', { locale: 'not a locale!' })
  assert.match(h.rt.uiLanguage(), /Portuguese/, 'a malformed locale is ignored')
  assert.equal(languageName('qqq'), 'qqq', 'a code Intl cannot name stays as its code')
})

test('sideTags: a leading AFTER line; AFTER further down is text', () => {
  assert.deepEqual(sideTags('AFTER\n好，测完就整理周报。'), { after: true, done: false, text: '好，测完就整理周报。' })
  assert.deepEqual(sideTags('[AFTER]\n收到'), { after: true, done: false, text: '收到' })
  assert.deepEqual(sideTags('在跑测试。\nAFTER'), { after: false, done: false, text: '在跑测试。\nAFTER' })
  assert.deepEqual(sideTags('在跑测试。'), { after: false, done: false, text: '在跑测试。' })
  // On one line, with a colon, bold, the name or quotes before it (review 12-15 B2); "After" in a sentence is text.
  for (const raw of ['AFTER 好', 'AFTER: 好', 'AFTER：好', '**AFTER**\n好', '[AFTER] 好']) assert.deepEqual(sideTags(raw, '小满'), { after: true, done: false, text: '好' }, raw)
  assert.deepEqual(sideTags('小满：AFTER\n好', '小满'), { after: true, done: false, text: '好' })
  assert.equal(sideTags('"AFTER\n好"', '小满').after, true)
  assert.equal(sideTags('After the tests I will look.').after, false)
  assert.equal(sideTags('AFTERWARDS').after, false)
  // The required first line (12-15 real model: told it was optional, no model wrote it).
  assert.deepEqual(sideTags('NOW\n在跑测试。', '小满'), { after: false, done: false, text: '在跑测试。' })
  assert.deepEqual(sideTags('现在\n不辛苦。', '小满'), { after: false, done: false, text: '不辛苦。' })
  assert.deepEqual(sideTags('之后\n好。', '小满'), { after: true, done: false, text: '好。' })
  assert.deepEqual(sideTags('现在在跑测试。', '小满'), { after: false, done: false, text: '现在在跑测试。' })
  assert.equal(sideTags('Now I am testing.').after, false)
  assert.deepEqual(sideTags('「AFTER」好的', '小满'), { after: true, done: false, text: '好的' })
  assert.match(SIDE_SYSTEM, /first line that is exactly DONE, NOW or AFTER/)
  // DONE (lab 12-16): answered, nothing for the work.
  assert.deepEqual(sideTags('DONE\n在跑测试，跑完告诉你。', '小满'), { after: false, done: true, text: '在跑测试，跑完告诉你。' })
  assert.deepEqual(sideTags('**DONE** 不辛苦', '小满'), { after: false, done: true, text: '不辛苦' })
  assert.deepEqual(sideTags('完成\n不客气。', '小满'), { after: false, done: true, text: '不客气。' })
  assert.equal(sideTags('DONEish').done, false)
})

// User 12-15: 「谢谢，等会给我个爱心」 to a Bot at work got 「忙完给你比个心」, and no heart ever came.
test('something new to do while 小满 works (AFTER): the turn is told to finish first; it is handed over as a message for the next turn', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  await h.call('send', { sessionId: ids.member, text: '谢谢，等会给我个爱心' })
  await waitFor(() => h.shots.length === 1)
  h.shots[0].resolve('AFTER\n不客气，忙完就给你比个心～')
  await waitFor(() => h.records.some(item => item.event.type === SIDE_RECORD))
  assert.equal(h.records.find(item => item.event.type === SIDE_RECORD).event.data.text, '收到，我手上这件做完就看。', 'put off in the user\'s own chat: only the host\'s line (user 12-16)')
  const decision = await h.step([userMessage('谢谢，等会给我个爱心', h.prompts[0].requestId)])
  const [note] = notesIn(decision.messages)
  assert.match(note.content[0].text, /Qiao hands it to you again as soon as this turn ends\. Finish your current work first/)
  const handed = await waitFor(() => h.followed.find(item => item.message.source?.note === 'side-after'))
  assert.ok(handed, 'handed over for the next turn (a follow-up, not a steer)')
  assert.equal(handed.message.source.follow, true, 'it carries on what the user asked: IM sends it where they asked it')
  assert.equal(handed.sessionId, ids.memberChat)
  assert.equal(handed.message.source.byHost, true)
  assert.match(handed.message.content[0].text, /^\[Qiao · what the user asked while you were working\]\nWhile you were working, the user wrote "谢谢，等会给我个爱心", and Qiao answered for you: "收到，我手上这件做完就看。"\. Your work then is done; do this now\./)
  // Once.
  await h.step([userMessage('谢谢，等会给我个爱心', h.prompts[0].requestId)])
  await settle()
  assert.equal(h.followed.filter(item => item.message.source?.note === 'side-after').length, 1)
})

// Preview 12-16: 「12 月 21 日是星期几？」 while 小巧 waited on 苏木 got 「等苏木那两句回话回来，我就给你查」; it was taken up 17 s later.
test('something new put off until another member is back: the host says plainly it is taken up once the current step is done; the call hears what was handed out', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  h.rt.state.works = { ...(h.rt.state.works ?? {}), w1: { from: ids.member, to: ids.chief, open: [] } }
  await h.call('send', { sessionId: ids.member, text: '12 月 21 日是星期几？' })
  await waitFor(() => h.shots.length === 1)
  assert.match(h.shots[0].text, /It handed parts of its work to 小巧 and only waits for their answers/)
  assert.match(h.shots[0].text, /^Member: 小满.*\nNow: \w+day, \d{4}-\d\d-\d\d/)
  assert.match(h.shots[0].system, /answer it now, exactly, and only that \(nothing about the work or other members unless asked\); that is DONE\. Anything that changes \(prices, rates, weather/)
  assert.match(h.shots[0].system, /Never tie it to another member's work or answer/)
  h.shots[0].resolve('AFTER\n收到。等小巧那两句回话回来，我就给你查 12 月 21 日是星期几。')
  await waitFor(() => h.records.some(item => item.event.type === SIDE_RECORD))
  assert.equal(h.records.find(item => item.event.type === SIDE_RECORD).event.data.text, '收到，我手上这件做完就看。')
})

test('baseLines: the time with its weekday, and the latest workspace note the member saw', () => {
  const at = Date.parse('2026-12-16T12:14:00Z')
  const messages = [
    { role: 'user', source: { kind: 'qiao-profile-note' }, content: [{ type: 'text', text: '旧的' }] },
    { role: 'user', source: { kind: 'qiao-workspace' }, content: [{ type: 'text', text: '团队工作区 /Users/x/qiao' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '你好' }] },
    { role: 'user', source: { kind: 'qiao-workspace' }, content: [{ type: 'text', text: '个人工作区 /Users/x/me' }] },
  ]
  // The notice that its own role changed (qiao-profile-note) is not read: the role is given live already.
  assert.deepEqual(baseLines(messages, at, 'Asia/Shanghai'), [
    'Now: Wednesday, 2026-12-16, 20:14 GMT+8.',
    'Where it works: 个人工作区 /Users/x/me',
  ])
  assert.deepEqual(baseLines([], at, 'UTC'), ['Now: Wednesday, 2026-12-16, 12:14 UTC.'])
})

test('tiesToOthers and waitLine', () => {
  const names = ['苏木', '陆离']
  assert.ok(tiesToOthers('收到。等苏木那两句关于设置页的回话回来，我就给你查', names))
  assert.ok(tiesToOthers('好的，等陆离复核完我再看', names))
  assert.ok(tiesToOthers('Sure, once 苏木 is back I will check', names))
  assert.equal(tiesToOthers('收到，手上这件做完就看', names), false)
  assert.equal(tiesToOthers('苏木那边在写，我这边马上查', names), false)
  assert.equal(waitLine('几号？'), '收到，我手上这件做完就看。')
  assert.match(waitLine('what day is it'), /^Got it/)
})

test('a DONE reply that still puts the message off is AFTER: handed over, not dropped; a progress answer stays DONE (review 12-16)', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  await h.call('send', { sessionId: ids.member, text: '今天美元汇率多少？' })
  await waitFor(() => h.shots.length === 1)
  h.shots[0].resolve('DONE\n这个我手上这件做完就查给你。')
  await waitFor(() => h.records.some(item => item.event.type === SIDE_RECORD))
  const decision = await h.step([userMessage('今天美元汇率多少？', h.prompts[0].requestId)])
  const [note] = notesIn(decision.messages)
  assert.match(note.content[0].text, /Qiao hands it to you again as soon as this turn ends/)
  assert.doesNotMatch(note.content[0].text, /Nothing in it is for your work/)
})

test('a DONE reply that waits on a member and then looks (「等小巧回来再查」): handed over, said plainly (review 12-16)', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  await h.call('send', { sessionId: ids.member, text: '帮我看看下周有没有假期' })
  await waitFor(() => h.shots.length === 1)
  h.shots[0].resolve('DONE\n好的，等小巧回来再查。')
  await waitFor(() => h.records.some(item => item.event.type === SIDE_RECORD))
  assert.equal(h.records.find(item => item.event.type === SIDE_RECORD).event.data.text, '收到，我手上这件做完就看。')
  const decision = await h.step([userMessage('帮我看看下周有没有假期', h.prompts[0].requestId)])
  assert.match(notesIn(decision.messages)[0].content[0].text, /Qiao hands it to you again as soon as this turn ends/)
})

test('a progress answer that reports once the work is done stays DONE', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  await h.call('send', { sessionId: ids.member, text: '做到哪了？' })
  await waitFor(() => h.shots.length === 1)
  h.shots[0].resolve('DONE\n前两步做完了，在等小巧回复，做完就告诉你结果。')
  await waitFor(() => h.records.some(item => item.event.type === SIDE_RECORD))
  assert.equal(h.records.find(item => item.event.type === SIDE_RECORD).event.data.text, '前两步做完了，在等小巧回复，做完就告诉你结果。', 'waiting for a member, said truly, stays as written')
  const decision = await h.step([userMessage('做到哪了？', h.prompts[0].requestId)])
  const [note] = notesIn(decision.messages)
  assert.match(note.content[0].text, /Nothing in it is for your work/)
})

// Review 12-15 B1: a second message while the first's AFTER reply waits to be read keeps the first's note and hand-over.
test('AFTER reply made, then 「谢谢」 before the step reads either: both get their note; the first is still handed over', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  await h.call('send', { sessionId: ids.member, text: '弄完再帮我把周报整理一下' })
  await waitFor(() => h.shots.length === 1)
  h.shots[0].resolve('AFTER 好，手上这个弄完就整理周报。')
  await waitFor(() => h.records.some(item => item.event.type === SIDE_RECORD))
  assert.equal(h.records.find(item => item.event.type === SIDE_RECORD).event.data.text, '收到，我手上这件做完就看。')
  await h.call('send', { sessionId: ids.member, text: '谢谢' })
  await waitFor(() => h.shots.length === 2)
  h.shots[1].resolve('不客气～')
  await waitFor(() => h.records.filter(item => item.event.type === SIDE_RECORD).length === 2)
  const decision = await h.step([userMessage('弄完再帮我把周报整理一下', h.prompts[0].requestId), userMessage('谢谢', h.prompts[1].requestId)])
  const notes = notesIn(decision.messages)
  assert.equal(notes.length, 2)
  assert.match(notes[0].content[0].text, /"收到，我手上这件做完就看。".*Qiao hands it to you again as soon as this turn ends/)
  assert.match(notes[1].content[0].text, /"不客气～"/)
  await waitFor(() => h.followed.some(item => item.message.source?.note === 'side-after'))
  assert.equal(h.followed.filter(item => item.message.source?.note === 'side-after').length, 1)
})

// Lab 12-16: 「做到哪了？」 answered for 小巧, which then read it with 「do not answer it again」, checked its team and said the
// progress once more. DONE: the note says nothing in it is for the work and ends the turn when the work is reported.
test('sideNote: DONE tells the turn to write nothing about it', async () => {
  const { sideNote } = await import('../../internal/app/plugins/qiao-bot/qiao/side-answer.js')
  const done = sideNote('在写第三门，写完告诉你。', [{ text: '做到哪了？' }], { done: true })
  assert.match(done, /Do not answer it again\. Nothing in it is for your work: write nothing about it \(not that it came, nor that it was answered\), check nothing for it\. Write what you were going to write as if it had not come;.*end your turn with no text/)
  assert.doesNotMatch(sideNote('好，改成四门。', [{ text: '变频器那门不写了' }]), /end your turn with no text/)
})

test('the turn had said its closing words (only waits for answers): AFTER is done in this turn, not handed over; DONE ends the turn silent (preview 12-16)', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  h.emit(ids.memberChat, 'assistant/message', { turn: 4, message: { content: [{ type: 'text', text: '已经问过小巧，等他回复了转给你。' }] } })
  await h.call('send', { sessionId: ids.member, text: '查一下这周日杭州会不会下雨。' })
  await waitFor(() => h.shots.length === 1)
  h.shots[0].resolve('AFTER\n收到，查完告诉你。')
  await waitFor(() => h.records.some(item => item.event.type === SIDE_RECORD))
  const decision = await h.step([userMessage('查一下这周日杭州会不会下雨。', h.prompts[0].requestId)])
  const [note] = notesIn(decision.messages)
  assert.match(note.content[0].text, /You already wrote what you had to say in this turn, so your work is done: do what it asks now, in this turn\./)
  await settle()
  assert.equal(h.followed.filter(item => item.message.source?.note === 'side-after').length, 0, 'not handed over a second time')

  // A DONE answer then: the turn ends with no text (it had said its line already).
  h.emit(ids.memberChat, 'assistant/message', { turn: 4, message: { content: [{ type: 'text', text: '周日杭州雨渐止。' }] } })
  await h.call('send', { sessionId: ids.member, text: '1280 乘以 0.85 等于多少' })
  await waitFor(() => h.shots.length === 2)
  h.shots[1].resolve('DONE\n1088。')
  await waitFor(() => h.records.filter(item => item.event.type === SIDE_RECORD).length === 2)
  const second = await h.step([userMessage('1280 乘以 0.85 等于多少', h.prompts[1].requestId)])
  assert.match(notesIn(second.messages)[0].content[0].text, /nothing in it is for your work: end your turn now with no text\./)
  assert.equal(notesIn(second.messages)[0].source.quiet, 4, 'the turn\'s next words are not shown (its turn named)')
  assert.equal(note.source.quiet, undefined, 'AFTER done in this turn: its words show')
})

test('closed turn, then: an AFTER it was to do itself is handed over when the turn does not complete; DONE with a picture or an AFTER beside it is no quiet note (review 12-16)', async (t) => {
  const h = start()
  t.after(h.stop)
  const ids = await team(h)
  memberAtWork(h, ids)
  h.emit(ids.memberChat, 'assistant/message', { turn: 4, message: { content: [{ type: 'text', text: '已经问过小巧，等他回复了转给你。' }] } })
  await h.call('send', { sessionId: ids.member, text: '查一下这周日杭州会不会下雨。' })
  await waitFor(() => h.shots.length === 1)
  h.shots[0].resolve('AFTER\n收到，查完告诉你。')
  await waitFor(() => h.records.some(item => item.event.type === SIDE_RECORD))
  await h.step([userMessage('查一下这周日杭州会不会下雨。', h.prompts[0].requestId)])
  await settle()
  assert.equal(h.followed.filter(item => item.message.source?.note === 'side-after').length, 0)
  h.emit(ids.memberChat, 'turn/end', { turn: 4, reason: { kind: 'error' } })
  const handed = await waitFor(() => h.followed.find(item => item.message.source?.note === 'side-after'))
  assert.ok(handed, 'the turn failed: handed over after all')

  // A turn the user stopped: nothing handed over (a stop means nothing more starts).
  const h2 = start()
  t.after(h2.stop)
  const ids2 = await team(h2)
  memberAtWork(h2, ids2)
  h2.emit(ids2.memberChat, 'assistant/message', { turn: 4, message: { content: [{ type: 'text', text: '已经问过小巧。' }] } })
  await h2.call('send', { sessionId: ids2.member, text: '查一下明天上海的天气。' })
  await waitFor(() => h2.shots.length === 1)
  h2.shots[0].resolve('AFTER\n收到。')
  await waitFor(() => h2.records.some(item => item.event.type === SIDE_RECORD))
  await h2.step([userMessage('查一下明天上海的天气。', h2.prompts[0].requestId)])
  h2.emit(ids2.memberChat, 'turn/end', { turn: 4, reason: { kind: 'aborted' } })
  await settle()
  assert.equal(h2.followed.filter(item => item.message.source?.note === 'side-after').length, 0)

  // DONE read together with a message it does not cover (a picture): no quiet note, no "end your turn".
  const h3 = start()
  t.after(h3.stop)
  const ids3 = await team(h3)
  memberAtWork(h3, ids3)
  h3.emit(ids3.memberChat, 'assistant/message', { turn: 4, message: { content: [{ type: 'text', text: '已经问过小巧。' }] } })
  await h3.call('send', { sessionId: ids3.member, text: '12 乘以 12 是多少' })
  await waitFor(() => h3.shots.length === 1)
  h3.shots[0].resolve('DONE\n144。')
  await waitFor(() => h3.records.some(item => item.event.type === SIDE_RECORD))
  const picture = { id: randomUUID(), role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '看看这张图' }] }
  const decision = await h3.step([userMessage('12 乘以 12 是多少', h3.prompts[0].requestId), picture])
  const [done] = notesIn(decision.messages)
  assert.equal(done.source.quiet, undefined)
  assert.doesNotMatch(done.content[0].text, /end your turn now with no text/)
})

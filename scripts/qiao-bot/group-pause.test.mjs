// A group that pauses on idle chatter, for the Main Bot (qiao/group-pause.js), and a
// group's folder as its project (qiao/group-folder.js). Bots call each other as long as
// the work needs (no relay limit since 2026-11-04); a group pauses only when its Bots go
// back and forth ROOM_IDLE_RELAY_LIMIT times without progress. The report a Main Bot
// waits for says so, and its post behind the user's message brings the waiting calls in.
//
//   vendor/dsh/node --test scripts/qiao-bot/group-pause.test.mjs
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

// The rounds harness of test/rounds.test.js on the built bundle: member answers are
// played back through session events, so a round runs with no model.
function start() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-group-pause-'))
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

// A turn of the Main Bot's own chat; `byBot` when a Bot's message or a notice opened it.
const mainTurn = (rt, chief, byBot) => {
  const id = rt.chatOf(chief)
  rt.live.set(id, { turn: 7, texts: [], shown: 0, ...(byBot ? { info: { kind: 'bot', role: 'report', exchangeId: randomUUID() } } : {}) })
  return { agent: { id, session: { id } }, callId: randomUUID() }
}

// Writer and Editor, in a group the Main Bot is not in, so its report comes back.
async function pair(h) {
  const { call, sent } = h
  const chief = (await call('state', {})).value.mainBotId
  const writer = (await call('create-bot', { name: 'Writer' })).value
  const editor = (await call('create-bot', { name: 'Editor' })).value
  const made = (await call('create-room', { name: 'R1', members: [writer.id, editor.id] })).value
  await call('update-room', { id: made.id, mode: 'admin' })
  sent.length = 0
  return { chief, writer, editor, room: h.rt.state.rooms[made.id] }
}

test('Bots that go back and forth without progress pause the group, and the report the Main Bot waits for says so', async (t) => {
  const h = start()
  t.after(h.stop)
  const { chief, writer, editor, room } = await pair(h)
  const post = h.ctx.registeredTools.get('post_to_group')
  await post.execute({ group: 'R1', message: '@Writer 写一段', report_back: true }, mainTurn(h.rt, chief, false))
  await h.arrive(h.sent.find(entry => entry.sessionId === room.id && entry.message.source.role === 'post'))
  const running = h.relay(room.id, 'relay')
  let finished = false
  void running.then(() => { finished = true })
  const turns = []
  // Each says thanks and calls the other back: no tool, nothing new.
  for (let n = 1; n <= 12 && !finished; n += 1) {
    const turn = await turnFor(h.sent, ...turns)
    if (turn === undefined) break
    turns.push(turn)
    const other = turn.sessionId === room.sessions[writer.id] ? 'Editor' : 'Writer'
    await h.answer(turn.sessionId, turn.message.source.exchangeId, `@${other} 收到，谢谢`, n)
  }
  const result = JSON.parse(await running)
  assert.ok(turns.length >= 6 && turns.length < 12, `paused after the idle limit, not before (${turns.length} turns)`)
  const paused = result.replies.filter(reply => reply.kind === 'paused')
  assert.equal(paused.length, 1)
  assert.equal(room.paused.length, 1)
  assert.equal(room.paused[0].idle, true)
  const report = await waitFor(() => h.sent.find(entry => entry.message.source.role === 'report'))
  assert.ok(report, 'the report comes back')
  assert.match(report.message.content[0].text, /Paused: .* went back and forth 6 times without progress \(no tool used, only thanks or repeats\), so the calls to @(Writer|Editor) wait for the user's next message in "R1"/)
  assert.equal(h.sent.filter(entry => entry.message.source.role === 'paused').length, 0, 'no separate notice')
  void editor
})

test('the Main Bot\'s post behind the user\'s message brings the calls the chatter left waiting in; on its own it leaves them', async (t) => {
  const h = start()
  t.after(h.stop)
  const { chief, writer, editor, room } = await pair(h)
  const post = h.ctx.registeredTools.get('post_to_group')
  room.paused = [{ id: writer.id, name: 'Writer', note: 'Editor mentioned you', by: editor.id, idle: true }]

  const alone = await post.execute({ group: 'R1', message: '@Editor 看一下', report_back: true }, mainTurn(h.rt, chief, true))
  assert.doesNotMatch(alone, /paused/)
  const first = h.sent.find(entry => entry.sessionId === room.id && entry.message.source.role === 'post')
  assert.equal(first.message.source.release, undefined)
  await h.arrive(first)
  const own = h.relay(room.id, 'relay-1')
  const editorTurn = await turnFor(h.sent)
  assert.equal(editorTurn.sessionId, room.sessions[editor.id])
  await h.answer(editorTurn.sessionId, editorTurn.message.source.exchangeId, '看过了', 1)
  await own
  assert.equal(room.paused.length, 1, 'a post of its own does not bring the chatter back')

  h.sent.length = 0
  const answer = await post.execute({ group: 'R1', message: '@Editor 先把大纲写出来' }, mainTurn(h.rt, chief, false))
  assert.match(answer, /"R1" had paused because its Bots went back and forth without progress; your post comes from the user, so the calls that waited \(@Writer\) go on too\./)
  const posted = h.sent.find(entry => entry.sessionId === room.id && entry.message.source.role === 'post')
  assert.equal(posted.message.source.release, 'user')
  await h.arrive(posted)
  const running = h.relay(room.id, 'relay-2')
  const turns = []
  for (let n = 2; n <= 3; n += 1) {
    const turn = await turnFor(h.sent, ...turns)
    turns.push(turn)
    await h.answer(turn.sessionId, turn.message.source.exchangeId, n === 2 ? '大纲好了' : 'OK', n)
  }
  await running
  assert.deepEqual(new Set(turns.map(turn => turn.sessionId)), new Set([room.sessions[editor.id], room.sessions[writer.id]]), 'the member the post calls and the call that waited')
  assert.equal(room.paused, undefined)
})

// A group's folder is its project (qiao/group-folder.js).
test('update_group holds back a folder change on a group with a conversation until the user says it is the same work', async (t) => {
  const h = start()
  t.after(h.stop)
  const { call, rt } = h
  const chief = (await call('state', {})).value.mainBotId
  const writer = (await call('create-bot', { name: 'Writer' })).value
  const fresh = (await call('create-room', { name: '新群', members: [chief, writer.id] })).value
  const tool = h.ctx.registeredTools.get('update_group')
  // The plugin keeps a folder by its real path: macOS's temp folder is a link (/var → /private/var).
  const folderA = realpathSync.native(mkdtempSync(join(tmpdir(), 'qiao-project-a-')))
  const folderB = realpathSync.native(mkdtempSync(join(tmpdir(), 'qiao-project-b-')))
  t.after(() => { rmSync(folderA, { recursive: true, force: true }); rmSync(folderB, { recursive: true, force: true }) })
  rt.approveFolder = async () => {}
  const exec = mainTurn(rt, chief, false)

  // A group just made, with only the admin's greeting, is set up at once.
  rt.state.rooms[fresh.id].log = [{ seq: 1, who: rt.botOf(chief).name, botId: chief, text: '这个群做什么？' }]
  rt.state.rooms[fresh.id].seq = 1
  assert.match(await tool.execute({ group: '新群', work_dir: folderA }, exec), /^Updated "新群"/)
  assert.equal(rt.state.rooms[fresh.id].workDir, folderA)

  // Once the user wrote there, moving it asks first.
  rt.state.rooms[fresh.id].log.push({ seq: 2, who: 'User', text: '开始做 A' })
  const held = await tool.execute({ group: '新群', work_dir: folderB }, exec)
  assert.match(held, /^Not changed yet: "新群" already has a conversation/)
  assert.match(held, /suggest a new group with the same members/)
  assert.equal(rt.state.rooms[fresh.id].workDir, folderA, 'nothing changed')
  // The same folder, or other changes, go through.
  assert.match(await tool.execute({ group: '新群', work_dir: folderA, notice: '周五交' }, exec), /^Updated "新群"/)
  assert.match(await tool.execute({ group: '新群', work_dir: folderB, same_project: true }, exec), /^Updated "新群"/)
  assert.equal(rt.state.rooms[fresh.id].workDir, folderB)

  // The rooms view tells the settings page which groups have a conversation.
  const rooms = (await call('state', {})).value.rooms
  assert.equal(rooms.find(room => room.id === fresh.id).talked, true)
})


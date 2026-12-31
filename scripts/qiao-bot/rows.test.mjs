// The rows of a task (Bot spec §39.4, qiao/rows.js and qiao/steps.js): each piece of work
// handed out is a row with a state the host sets, opened in one place from every way work
// is handed out. The group cases run real rounds (groups.js), as group-handoff.test.mjs does.
//
//   vendor/dsh/node --test scripts/qiao-bot/rows.test.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../../internal/app/plugins/qiao-bot/index.js'
import { ROW_ENDS, endOf, isRowEnd } from '../../internal/app/plugins/qiao-bot/qiao/rows.js'
import { fakeContext } from './fake-ctx.js'

export function start({ home = mkdtempSync(join(tmpdir(), 'qiao-rows-')), config = {} } = {}) {
  const ctx = fakeContext()
  const workspaces = new Map()
  const sent = []
  // Sessions archived through the workspace registry, in order.
  const archived = []
  const inboxes = new Map()
  const inboxOf = (sessionId) => {
    if (!inboxes.has(sessionId)) {
      const inbox = { nextTurn: [], nextStep: [] }
      inbox.remove = (id) => {
        for (const list of ['nextTurn', 'nextStep']) {
          const at = inbox[list].findIndex(message => message.id === id)
          if (at !== -1) {
            inbox[list] = inbox[list].toSpliced(at, 1)
            return true
          }
        }
        return false
      }
      inboxes.set(sessionId, inbox)
    }
    return inboxes.get(sessionId)
  }
  let sessions = 0
  const keep = sessionId => message => sent.push({ sessionId, message })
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
      archiveSession: async (id) => { archived.push(id) },
    },
    sessionController: {
      create: async () => ({ sessionId: `s${++sessions}` }),
      resolveAgent: async sessionId => ({ agent: { id: sessionId, session: { id: sessionId }, inbox: inboxOf(sessionId), followup: keep(sessionId), steer: keep(sessionId), inject: keep(sessionId), cancel: () => sent.push({ sessionId, cancel: true }) } }),
      selectModel: async () => {},
      prompt: async (request) => {
        const inbox = inboxOf(request.sessionId)
        inbox[request.mode === 'steer' ? 'nextStep' : 'nextTurn'].push({ id: randomUUID(), role: 'user', source: { kind: 'user', rpcId: request.requestId }, content: request.content })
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
  const rt = createRuntime(ctx, { home, rowSettleMs: 20, ...config })
  rt.botShot = async () => 'x'
  const call = async (endpoint, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  // Session events arrive one at a time in DSH; awaiting each listener keeps that order.
  const emit = async (sessionId, event) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) await listener({ id: sessionId }, { time: Date.now(), ...event })
  }
  const compose = (sessionId, content, mode = 'queue') => ctx.sessionController.prompt({ requestId: randomUUID(), sessionId, mode, content: [{ type: 'text', text: content }] })
  // Rounds still running when a test ends are stopped, so a failed test does not hang.
  const rounds = []
  const relay = (roomId, callId = randomUUID()) => {
    const controller = new AbortController()
    rounds.push(controller)
    return ctx.registeredTools.get('group_relay').execute({}, { agent: { id: roomId, inbox: inboxOf(roomId) }, callId, signal: controller.signal })
  }
  const answered = new Set()
  // A group turn: it takes the call, says `text`, and ends with `reason`.
  const answer = async (sessionId, exchangeId, text, turn, reason = { kind: 'completed' }, between = async () => {}) => {
    answered.add(exchangeId)
    await emit(sessionId, { type: 'turn/start', data: { turn } })
    await emit(sessionId, { type: 'user/message', data: { source: { kind: 'bot', role: 'room', exchangeId }, content: [{ type: 'text', text: 'your turn' }] } })
    await between()
    await emit(sessionId, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
    await emit(sessionId, { type: 'turn/end', data: { turn, reason } })
  }
  const stop = async ({ keep: kept = false } = {}) => {
    for (const controller of rounds) controller.abort()
    await ctx.dispose()
    if (!kept) rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { call, emit, compose, relay, inboxOf, answer, answered, stop, sent, archived, ctx, home, rt }
}

export const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))
export const waitFor = async (check, ms = 2000) => {
  for (let at = 0; at < ms; at += 10) {
    const value = check()
    if (value !== undefined && value !== false) return value
    await settle(10)
  }
  return undefined
}
export const roomTurns = sent => sent.filter(entry => entry.message?.source?.role === 'room')
export const turnFor = (sent, ...earlier) => waitFor(() => roomTurns(sent).find(entry => !earlier.includes(entry)))

// 小巧 (the Main Bot) and three members in one group 小巧 leads.
export async function team(h, names = ['Dev', 'Review', 'Release']) {
  const { call, sent, rt } = h
  const chief = (await call('state', {})).value.mainBotId
  const ids = {}
  for (const name of names) ids[name] = (await call('create-bot', { name })).value.id
  const room = (await call('create-room', { name: 'Ship', members: [chief, ...names.map(name => ids[name])] })).value
  await call('update-room', { id: room.id, mode: 'admin' })
  sent.length = 0
  const chat = rt.chatOf(chief)
  let turn = 6
  // A turn of 小巧's own chat the user opened; `fn` runs inside it.
  const inTurn = async (fn, text = '把这两处改了再发版') => {
    turn += 1
    // DSH's order: the turn starts, then it reads the message.
    await h.emit(chat, { type: 'turn/start', data: { turn } })
    await h.emit(chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
    const out = await fn({ agent: { id: chat }, callId: randomUUID() })
    return out
  }
  const endTurn = () => h.emit(chat, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
  const tool = (name, args, exec) => h.ctx.registeredTools.get(name).execute(args, exec)
  // 小巧 posts from its own chat, and the group's relay opens the round.
  const post = async (args) => {
    const result = await inTurn(exec => tool('post_to_group', { group: 'Ship', ...args }, exec))
    const delivered = sent.findLast(entry => entry.sessionId === room.id && entry.message.source.role === 'post')
    await h.emit(room.id, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
    return { result, running: h.relay(room.id) }
  }
  const seatOf = name => rt.state.rooms[room.id].sessions[ids[name]]
  const nameOf = entry => Object.entries(rt.state.rooms[room.id].sessions).find(([, id]) => id === entry.sessionId)?.[0]
  const who = entry => Object.keys(ids).find(name => ids[name] === nameOf(entry)) ?? (nameOf(entry) === chief ? 'chief' : undefined)
  return { chief, chat, ids, room, post, inTurn, endTurn, tool, seatOf, who }
}

// Every row kept, as [name, kind, row, by].
const rowsOf = (rt, names) => Object.values(rt.state.qiaoSteps ?? {}).flat().filter(step => typeof step.row === 'string')
  .map(step => [names[step.botId] ?? step.botId, step.kind, step.row, step.by === 'user' ? 'user' : names[step.by] ?? step.by])
const namesOf = (rt, ids, chief) => ({ ...Object.fromEntries(Object.entries(ids).map(([name, id]) => [id, name])), [chief]: 'chief' })

test('the row states and which of them are ends', () => {
  assert.deepEqual([...ROW_ENDS], ['returned', 'timeout', 'failed', 'passed'])
  assert.ok(isRowEnd('failed') && !isRowEnd('background') && !isRowEnd('waiting-user'))
  assert.equal(endOf('failed'), 'stopped', 'a page that knows no rows never reads it as done')
  assert.equal(endOf('passed'), 'done')
})

test('a post that hands two members work opens a row for each at once; each is taken up and handed back', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { chief, ids, post, who, chat } = await team(h)
  const names = namesOf(h.rt, ids, chief)
  const { result, running } = await post({ message: '@Dev 改两处 @Review 复核' })
  assert.match(result, /^Posted in "Ship"/)
  // Rows from the post itself, before any turn: the hand-off's second one is queued too.
  assert.deepEqual(rowsOf(h.rt, names), [['Dev', 'group', 'queued', 'chief'], ['Review', 'group', 'queued', 'chief']])
  const rows = Object.values(h.rt.state.qiaoSteps).flat().filter(step => step.row !== undefined)
  assert.ok(rows.every(step => step.turnKey === `${chat}#7` && step.where === 'group'), 'with the turn that handed them out')
  const [taskId] = Object.keys(h.rt.state.qiaoSteps)
  assert.ok(h.rt.qiaoIsRoot(taskId), 'on the user\'s request')

  const dev = await turnFor(h.sent)
  assert.equal(who(dev), 'Dev')
  await h.answer(dev.sessionId, dev.message.source.exchangeId, '改完了，提交 abc123', 1, { kind: 'completed' }, async () => {
    assert.deepEqual(rowsOf(h.rt, names)[0], ['Dev', 'group', 'working', 'chief'])
  })
  await waitFor(() => rowsOf(h.rt, names)[0][2] === 'returned')
  assert.deepEqual(rowsOf(h.rt, names)[0], ['Dev', 'group', 'returned', 'chief'])
  const review = await turnFor(h.sent, dev)
  await h.answer(review.sessionId, review.message.source.exchangeId, '通过', 2)
  await waitFor(() => rowsOf(h.rt, names)[1][2] === 'returned')
  // The lead's seat is called back for the results: that hands nothing out, so no row.
  for (let n = 3; ; n += 1) {
    const next = roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId))
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  await running
  assert.deepEqual(rowsOf(h.rt, names), [['Dev', 'group', 'returned', 'chief'], ['Review', 'group', 'returned', 'chief']])
  // Kept in the team file, so a restart has them.
  const saved = JSON.parse(readFileSync(join(h.home, 'state.json'), 'utf8'))
  await waitFor(() => Object.values(JSON.parse(readFileSync(join(h.home, 'state.json'), 'utf8')).qiaoSteps ?? {}).flat().filter(step => step.row === 'returned').length === 2)
  assert.ok(saved.qiaoSteps !== undefined)
  // The board carries the row with the words every page knows.
  const item = h.rt.qiaoBoardView().find(entry => entry.id === taskId)
  const step = item.steps.find(entry => entry.name === 'Dev')
  assert.deepEqual([step.state, step.row, step.by, step.where], ['done', 'returned', chief, 'group'])
  // The note that the group is done opens 小巧's turn in its own chat; it reads the results and
  // sends nothing back: they passed.
  await h.emit(chat, { type: 'turn/start', data: { turn: 20 } })
  await h.emit(chat, { type: 'user/message', data: { source: { kind: 'bot', role: 'progress', note: 'done', roomId: Object.keys(h.rt.state.rooms)[0], exchangeId: 'n1' }, content: [{ type: 'text', text: 'done' }] } })
  await h.emit(chat, { type: 'turn/end', data: { turn: 20, reason: { kind: 'completed' } } })
  await waitFor(() => rowsOf(h.rt, names).every(row => row[2] === 'passed'))
  assert.deepEqual(rowsOf(h.rt, names).map(row => row[2]), ['passed', 'passed'])
})

test('the user\'s @ of a member in a group opens a row on the group\'s task; a plain message opens none', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { chief, ids, room } = await team(h)
  const names = namesOf(h.rt, ids, chief)
  await h.compose(room.id, '大家早')
  await h.emit(room.id, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '大家早' }] } })
  const plain = h.relay(room.id)
  for (let n = 1; ; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 200)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '早', n)
  }
  await plain
  assert.deepEqual(rowsOf(h.rt, names), [], 'members answering a plain message are handed no work')

  await h.compose(room.id, '@Dev 看下昨晚的构建为什么挂了')
  await h.emit(room.id, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '@Dev 看下昨晚的构建为什么挂了' }] } })
  const running = h.relay(room.id)
  const dev = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)))
  assert.deepEqual(rowsOf(h.rt, names), [['Dev', 'group', 'queued', 'user']])
  const taskId = Object.entries(h.rt.state.qiaoSteps).find(([, steps]) => steps.some(step => step.row !== undefined))[0]
  assert.match(taskId, /^qiao-group-/, 'the group\'s own task on the board')
  await h.answer(dev.sessionId, dev.message.source.exchangeId, '缓存满了，清掉就好', 9)
  await running
  await waitFor(() => rowsOf(h.rt, names)[0][2] === 'returned')
  assert.deepEqual(rowsOf(h.rt, names), [['Dev', 'group', 'returned', 'user']])
})

test('a member that calls another hands it a row that comes after its own; one that reports to the lead hands out nothing', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { chief, ids, post, who } = await team(h)
  const names = namesOf(h.rt, ids, chief)
  const { running } = await post({ message: '@Dev 修一下登录页' })
  const dev = await turnFor(h.sent)
  await h.answer(dev.sessionId, dev.message.source.exchangeId, '改好了，@Review 帮我看一下 diff；@小巧 我这边好了', 1)
  const review = await waitFor(() => roomTurns(h.sent).find(entry => who(entry) === 'Review'))
  const steps = Object.values(h.rt.state.qiaoSteps).flat()
  const devRow = steps.find(step => step.botId === ids.Dev && step.row !== undefined)
  const reviewRow = steps.find(step => step.botId === ids.Review && step.row !== undefined)
  assert.deepEqual([reviewRow.by, reviewRow.byRow, reviewRow.after], [ids.Dev, devRow.id, [devRow.id]])
  assert.ok(!steps.some(step => step.botId === chief && step.row !== undefined), 'a call to the Main Bot is no row')
  await h.answer(review.sessionId, review.message.source.exchangeId, '没问题', 2)
  for (let n = 3; ; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 200)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  await running
  // Dev's was read by 小巧's seat, which Dev called, and nothing sent it back: it passed.
  await waitFor(() => rowsOf(h.rt, names)[0][2] === 'passed')
  const [first, second] = rowsOf(h.rt, names)
  assert.deepEqual(first, ['Dev', 'group', 'passed', 'chief'])
  assert.deepEqual([second[0], second[3]], ['Review', 'Dev'])
  assert.ok(isRowEnd(second[2]))
})

test('message_bot hands out a row; a question (ask) is a step, not a row', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { chief, ids, inTurn, tool } = await team(h)
  const names = namesOf(h.rt, ids, chief)
  await inTurn(async (exec) => {
    h.rt.live.get(exec.agent.id) ?? h.rt.live.set(exec.agent.id, { turn: 7, texts: [], shown: 0, since: Date.now() })
    assert.match(await tool('message_bot', { to: 'Dev', message: '把登录页的报错查一下' }, exec), /^Delivered to Dev/)
    assert.match(await tool('message_bot', { to: 'Review', message: '上次发版是哪天？', ask: true }, exec), /^Delivered to Review/)
  })
  assert.deepEqual(rowsOf(h.rt, names), [['Dev', 'work', 'queued', 'chief']])
  const steps = Object.values(h.rt.state.qiaoSteps).flat()
  assert.ok(steps.some(step => step.botId === ids.Review && step.kind === 'work' && step.row === undefined), 'the question is drawn, but is no row')
  assert.equal(steps.find(step => step.row !== undefined).where, 'chat')
})

// The row of `name`, newest first.
const rowOf = (h, id) => Object.values(h.rt.state.qiaoSteps ?? {}).flat().filter(step => step.botId === id && typeof step.row === 'string').at(-1)
// One round in which the lead posts `message`; `play` answers each turn as it comes.
async function round(h, t, message, play) {
  const { post, who } = t
  const { running } = await post({ message })
  for (let n = 1; ; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
    if (next === undefined) break
    await play(next, who(next), n)
  }
  await running
}

test('a member\'s turn that ends in an error, or cut off, does not get its row done; it never reads as done', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  h.rt.qiaoCutRetry = () => false
  await round(h, crew, '@Dev 改两处 @Review 复核', async (next, name, n) => {
    if (name === 'Dev') await h.answer(next.sessionId, next.message.source.exchangeId, '改到一半', n, { kind: 'error', error: { code: 'QUOTA', message: 'no quota' } })
    else if (name === 'Review') await h.answer(next.sessionId, next.message.source.exchangeId, '复核到一半', n, { kind: 'max-tokens' })
    else await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  })
  await waitFor(() => rowOf(h, crew.ids.Review)?.row === 'failed')
  assert.deepEqual([rowOf(h, crew.ids.Dev).row, rowOf(h, crew.ids.Dev).reason], ['failed', 'error'])
  assert.deepEqual([rowOf(h, crew.ids.Review).row, rowOf(h, crew.ids.Review).reason], ['failed', 'cut'])
  const item = h.rt.qiaoBoardView().find(entry => entry.steps?.some(step => step.name === 'Dev'))
  assert.deepEqual(item.steps.filter(step => step.kind === 'group').map(step => [step.name, step.state, step.row, step.reason]), [['Dev', 'stopped', 'failed', 'error'], ['Review', 'stopped', 'failed', 'cut']])
})

test('the user stopping a member ends its row 没做成 (stopped); a Bot\'s stop_bot withdraws it', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const { running } = await crew.post({ message: '@Dev 改登录页' })
  const dev = await turnFor(h.sent)
  await h.emit(dev.sessionId, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(dev.sessionId, { type: 'user/message', data: { source: { kind: 'bot', role: 'room', exchangeId: dev.message.source.exchangeId }, content: [{ type: 'text', text: 'your turn' }] } })
  h.answered.add(dev.message.source.exchangeId)
  assert.equal(rowOf(h, crew.ids.Dev).row, 'working')
  await h.rt.stopMemberWork(crew.room.id, crew.ids.Dev)
  await h.emit(dev.sessionId, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'hook' } } } })
  await waitFor(() => rowOf(h, crew.ids.Dev).row === 'failed')
  assert.deepEqual([rowOf(h, crew.ids.Dev).row, rowOf(h, crew.ids.Dev).reason], ['failed', 'stopped'])
  for (let n = 3; ; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 200)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  await running
  // Review works in its own chat on what 小巧 sent it; 小巧 stops it with stop_bot.
  await crew.inTurn(async (exec) => {
    h.rt.live.get(exec.agent.id) ?? h.rt.live.set(exec.agent.id, { turn: 7, texts: [], shown: 0, since: Date.now() })
    await crew.tool('message_bot', { to: 'Review', message: '查发版记录' }, exec)
  })
  const chat = h.rt.chatOf(crew.ids.Review)
  const { message } = h.sent.findLast(entry => entry.sessionId === chat && entry.message?.source?.role === 'request')
  await h.emit(chat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(chat, { type: 'user/message', data: { source: message.source, content: message.content } })
  assert.equal(rowOf(h, crew.ids.Review).row, 'working')
  await crew.inTurn(exec => crew.tool('stop_bot', { bot: 'Review' }, exec), '先别查了')
  await h.emit(chat, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'hook' } } } })
  await settle()
  assert.deepEqual([rowOf(h, crew.ids.Review).row, rowOf(h, crew.ids.Review).reason], ['failed', 'withdrawn'])
})

test('work in a member\'s own chat: an error ends it 没做成 though its answer went up; one handed back passes at the lead\'s next turn', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await crew.inTurn(async (exec) => {
    h.rt.live.get(exec.agent.id) ?? h.rt.live.set(exec.agent.id, { turn: 7, texts: [], shown: 0, since: Date.now() })
    await crew.tool('message_bot', { to: 'Dev', message: '查登录页报错' }, exec)
    await crew.tool('message_bot', { to: 'Review', message: '查发版记录' }, exec)
  })
  await crew.endTurn()
  const take = async (name, text, reason) => {
    const chat = h.rt.chatOf(crew.ids[name])
    const { message } = h.sent.findLast(entry => entry.sessionId === chat && entry.message?.source?.role === 'request')
    await h.emit(chat, { type: 'turn/start', data: { turn: 1 } })
    await h.emit(chat, { type: 'user/message', data: { source: message.source, content: message.content } })
    assert.equal(rowOf(h, crew.ids[name]).row, 'working')
    await h.emit(chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
    await h.emit(chat, { type: 'turn/end', data: { turn: 1, reason } })
  }
  await take('Dev', '查到一半', { kind: 'error', error: { code: 'NETWORK', message: 'down' } })
  await settle()
  assert.deepEqual([rowOf(h, crew.ids.Dev).row, rowOf(h, crew.ids.Dev).reason], ['failed', 'error'])
  assert.ok(h.sent.some(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply'), 'the lead still hears it failed')
  await take('Review', '上次发版是 11-20', { kind: 'completed' })
  await settle()
  assert.equal(rowOf(h, crew.ids.Review).row, 'returned')
  // 小巧's turn on the request reads what came back and hands nothing back: it passes.
  const reply = h.sent.findLast(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply')
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 9 } })
  await h.emit(crew.chat, { type: 'user/message', data: { source: reply.message.source, content: reply.message.content } })
  await h.emit(crew.chat, { type: 'turn/end', data: { turn: 9, reason: { kind: 'completed' } } })
  await settle()
  assert.equal(rowOf(h, crew.ids.Review).row, 'passed')
  assert.equal(rowOf(h, crew.ids.Dev).row, 'failed', 'a failed row stays as it is')
})

test('an approval card holds a row for the user; a job left running is 后台在跑 until it is over', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  let jobs = false
  h.rt.qiaoHasJobs = () => jobs
  await round(h, crew, '@Dev 跑一遍全量测试', async (next, name, n) => {
    if (name !== 'Dev') return h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
    await h.answer(next.sessionId, next.message.source.exchangeId, '测试在后台跑着', n, { kind: 'completed' }, async () => {
      h.rt.noteApproval(next.sessionId, { tool: 'bash', reason: 'npm test' })
      assert.equal(rowOf(h, crew.ids.Dev).row, 'waiting-user')
      h.rt.noteApproval(next.sessionId, undefined)
      assert.equal(rowOf(h, crew.ids.Dev).row, 'working')
      jobs = true
    })
  })
  await waitFor(() => rowOf(h, crew.ids.Dev).row === 'background')
  assert.equal(rowOf(h, crew.ids.Dev).row, 'background')
  jobs = false
  h.rt.qiaoGroupJobChanged(crew.seatOf('Dev'))
  await waitFor(() => rowOf(h, crew.ids.Dev).row === 'returned')
  assert.equal(rowOf(h, crew.ids.Dev).row, 'returned')
})

const notes = (h, chat) => h.sent.filter(entry => entry.sessionId === chat && entry.message?.source?.role === 'progress')

test('posted work is over once every row is at an end, not after 30 quiet seconds; a row still open holds it however quiet', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await round(h, crew, '@Dev 改两处 @Review 复核', async (next, name, n) => {
    if (name === 'Review') await h.answer(next.sessionId, next.message.source.exchangeId, '复核到一半', n, { kind: 'error', error: { code: 'QUOTA', message: 'no quota' } })
    else await h.answer(next.sessionId, next.message.source.exchangeId, name === 'Dev' ? '改完了' : '[PASS]', n)
  })
  await crew.endTurn()
  await waitFor(() => rowOf(h, crew.ids.Review)?.row === 'failed')
  // A call waits for Release there (a row not at an end): however long the group is quiet, not over.
  const [taskId] = Object.keys(h.rt.state.qiaoSteps)
  const waiting = h.rt.qiaoOpenRow({ taskId, kind: 'group', botId: crew.ids.Release, roomId: crew.room.id, by: crew.chief })
  await h.rt.qiaoGroupCheck(Date.now() + 10 * 60 * 1000)
  assert.equal(notes(h, crew.chat).length, 0)
  h.rt.qiaoSetRow(waiting, 'returned')
  await h.rt.qiaoGroupCheck(Date.now() + 3000)
  const [note] = notes(h, crew.chat)
  assert.ok(note, 'told seconds after the last row ended')
  assert.equal(note.message.source.note, 'done')
  // With what it already had (Bot spec §41.1, qiao/partial.js).
  assert.match(note.message.content[0].text, /Not done: Review \("@Review 复核"\): its model call failed \(Review did not finish this part\. Its hand-over: "复核到一半"/)
})

test('a post that handed nobody work still ends by the quiet rule', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await round(h, crew, '大家这周辛苦了', async (next, name, n) => h.answer(next.sessionId, next.message.source.exchangeId, '谢谢', n))
  await crew.endTurn()
  assert.deepEqual(Object.values(h.rt.state.qiaoSteps ?? {}).flat().filter(step => step.row !== undefined), [])
  await h.rt.qiaoGroupCheck(Date.now() + 3000)
  assert.equal(notes(h, crew.chat).length, 0, 'not after a few seconds')
  await h.rt.qiaoGroupCheck(Date.now() + 40_000)
  assert.equal(notes(h, crew.chat).length, 1)
})

// 小巧 hands Dev work in its own chat; Dev answers. Returns the request and Dev's row.
async function handedOut(h, crew) {
  await crew.inTurn(async (exec) => {
    h.rt.live.get(exec.agent.id) ?? h.rt.live.set(exec.agent.id, { turn: 7, texts: [], shown: 0, since: Date.now() })
    await crew.tool('message_bot', { to: 'Dev', message: '查登录页报错' }, exec)
  })
  await crew.endTurn()
  const root = Object.keys(h.rt.state.works).find(id => h.rt.qiaoIsRoot(id))
  return { root, row: rowOf(h, crew.ids.Dev) }
}

test('an open row the host sees no work for ends 没做成 (lost) after a while, and the Bot that waits hears it', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const { row } = await handedOut(h, crew)
  // The request reached Dev's inbox; it waits there, so it is not lost.
  await h.rt.qiaoRowsCheck(Date.now())
  await h.rt.qiaoRowsCheck(Date.now() + 10 * 60 * 1000)
  assert.equal(row.row, 'queued')
  // Dev took it up, and then its Session lost it (no turn, nothing waiting).
  const chat = h.rt.chatOf(crew.ids.Dev)
  const { message } = h.sent.findLast(entry => entry.sessionId === chat && entry.message?.source?.role === 'request')
  await h.emit(chat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(chat, { type: 'user/message', data: { source: message.source, content: message.content } })
  h.rt.live.get(chat).turn = undefined
  assert.equal(row.row, 'working')
  const now = Date.now()
  await h.rt.qiaoRowsCheck(now)
  await h.rt.qiaoRowsCheck(now + 60_000)
  assert.equal(row.row, 'working', 'not at once')
  await h.rt.qiaoRowsCheck(now + 3 * 60_000)
  assert.deepEqual([row.row, row.reason], ['failed', 'lost'])
  const told = h.sent.findLast(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply')
  assert.match(told.message.content[0].text, /Qiao lost track of it/)
})

test('stop-all closes requests from two groups even with missing children, without waking their lead', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const other = (await h.call('create-room', { name: 'Other', members: [crew.chief, crew.ids.Review] })).value
  const { root, row } = await handedOut(h, crew)
  h.rt.qiaoSetRow(row, 'returned')
  const original = h.rt.state.works[root]
  original.groups = [{ roomId: crew.room.id }]
  original.open = ['missing-child-one']
  const second = 'qiao-root-second'
  h.rt.state.works[second] = { ...original, title: 'Second request', groups: [{ roomId: other.id }], open: ['missing-child-two'] }
  h.rt.state.qiaoSteps[second] = [{ ...row, id: 'second-row' }]

  // One check already saw these idle. Run another while withdrawal is in progress.
  const now = Date.now()
  await h.rt.qiaoRowsCheck(now)
  const dropQueued = h.rt.qiaoDropQueued
  h.rt.qiaoDropQueued = async (...args) => {
    await h.rt.qiaoRowsCheck(now + 60_000)
    assert.equal(h.rt.state.works[root].qiaoNudgedAt, undefined)
    assert.equal(h.rt.state.works[second].qiaoNudgedAt, undefined)
    h.inboxOf(crew.chat).nextTurn.push({ id: 'queued-nudge', source: { kind: 'bot', role: 'reply', work: second } })
    return dropQueued(...args)
  }
  h.sent.length = 0
  const response = await h.call('stop-all', {})
  assert.equal(response.ok, true)
  assert.equal(h.inboxOf(crew.chat).nextTurn.some(message => message.id === 'queued-nudge'), false)
  await h.rt.qiaoRowsCheck(now + 90_000)
  await h.rt.qiaoRowsCheck(now + 120_000)
  for (const id of [root, second]) {
    assert.equal(h.rt.state.works[id], undefined)
    const item = h.rt.qiaoBoardView().find(entry => entry.id === id)
    assert.equal(item.done, true)
    assert.equal(item.stopped, true)
    assert.equal(item.stuck, undefined)
  }
  assert.equal(h.sent.some(entry => entry.message?.source?.role === 'reply'), false)
})

test('no wake-up while the Bot\'s own model calls fail', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const { root, row } = await handedOut(h, crew)
  h.rt.qiaoSetRow(row, 'returned')
  h.rt.state.works[root].open.push('ghost')
  h.rt.state.works.ghost = { from: crew.chief, parent: root, open: [], results: [], at: Date.now() }
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 40 } })
  await h.emit(crew.chat, { type: 'turn/end', data: { turn: 40, reason: { kind: 'error', error: { code: 'QUOTA' } } } })
  h.sent.length = 0
  const now = Date.now()
  await h.rt.qiaoRowsCheck(now)
  await h.rt.qiaoRowsCheck(now + 60_000)
  assert.equal(h.sent.length, 0)
  assert.equal(h.rt.state.works[root].qiaoNudgedAt, undefined)
})

test('where the user asked from, in one word', async () => {
  const { originKind } = await import('../../internal/app/plugins/qiao-bot/qiao/message-origin.js')
  assert.equal(originKind('client'), 'desktop')
  assert.equal(originKind({ platform: 'ios', name: 'iPhone' }), 'phone')
  assert.equal(originKind({ platform: 'mac', name: 'MBP' }), 'other-computer')
  assert.equal(originKind({ member: { name: '张三' } }), 'colleague')
})

// Dev takes up work 小巧 handed it in its own chat; Qiao stops while it works.
async function cutOff(t) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-rows-restart-'))
  const h = start({ home })
  const crew = await team(h)
  await crew.inTurn(async (exec) => {
    h.rt.live.get(exec.agent.id) ?? h.rt.live.set(exec.agent.id, { turn: 7, texts: [], shown: 0, since: Date.now() })
    await crew.tool('message_bot', { to: 'Dev', message: '查登录页报错' }, exec)
  })
  await crew.endTurn()
  const chat = h.rt.chatOf(crew.ids.Dev)
  const { message } = h.sent.findLast(entry => entry.sessionId === chat && entry.message?.source?.role === 'request')
  await h.emit(chat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(chat, { type: 'user/message', data: { source: message.source, content: message.content } })
  assert.equal(rowOf(h, crew.ids.Dev).row, 'working')
  await settle(50)
  await h.stop({ keep: true })
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  return { home, crew, chat }
}

test('restart: a row whose turn cannot be picked up again ends 没做成 (重启打断), and the Bot that handed it out hears it', async (t) => {
  const { home, crew } = await cutOff(t)
  // The note of the running turn is gone, so nothing picks it up again.
  rmSync(join(home, 'inflight.json'), { force: true })
  const h = start({ home })
  t.after(() => h.stop({ keep: true }))
  await h.rt.load()
  await h.rt.qiaoResumeDone()
  const row = rowOf(h, crew.ids.Dev)
  assert.deepEqual([row.row, row.reason], ['failed', 'restart'])
  const told = await waitFor(() => h.sent.find(entry => entry.sessionId === h.rt.chatOf(crew.chief) && entry.message?.source?.role === 'reply'))
  assert.match(told.message.content[0].text, /was cut off when Qiao restarted and could not pick it up again/)
})

test('restart: a row whose turn is picked up again goes on', async (t) => {
  const { home, crew, chat } = await cutOff(t)
  const h = start({ home })
  t.after(() => h.stop({ keep: true }))
  await h.rt.load()
  // resume.js picks the turn up a moment after the start, then says it is done.
  await waitFor(() => h.sent.some(entry => entry.sessionId === chat && entry.message?.source?.resumed === true), 6000)
  await settle(50)
  const row = rowOf(h, crew.ids.Dev)
  assert.notEqual(row.row, 'failed')
  const { message } = h.sent.find(entry => entry.sessionId === chat && entry.message?.source?.resumed === true)
  await h.emit(chat, { type: 'turn/start', data: { turn: 2 } })
  await h.emit(chat, { type: 'user/message', data: { source: message.source, content: message.content } })
  assert.equal(rowOf(h, crew.ids.Dev).row, 'working')
})

// 2026-11-30: a workspace switch killed DSH while members worked in a group with no request
// above it; the group's task lives in memory, so after the start the board no longer listed it
// and its rows were let go before the pick-up could end them 没做成.
test('restart: a member\'s row on a group\'s own task is kept until the pick-up, which ends it 没做成 (重启打断)', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-rows-restart-'))
  const h = start({ home })
  const { ids, room } = await team(h)
  await h.compose(room.id, '@Dev 看下昨晚的构建为什么挂了')
  await h.emit(room.id, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '@Dev 看下昨晚的构建为什么挂了' }] } })
  void h.relay(room.id)
  const dev = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)))
  await h.emit(dev.sessionId, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(dev.sessionId, { type: 'user/message', data: { source: dev.message.source, content: dev.message.content } })
  assert.equal(rowOf(h, ids.Dev).row, 'working')
  await settle(50)
  await h.stop({ keep: true })
  // Nothing picks the turn up again.
  rmSync(join(home, 'inflight.json'), { force: true })
  const again = start({ home })
  t.after(() => again.stop())
  await again.rt.load()
  // The page reads the board before the pick-up runs.
  again.rt.qiaoBoardView()
  assert.ok(rowOf(again, ids.Dev), 'kept for the pick-up')
  await again.rt.qiaoResumeDone()
  const row = rowOf(again, ids.Dev)
  assert.deepEqual([row.row, row.reason], ['failed', 'restart'])
})

// A member working for the Main Bot posts to a group and waits for the replies (report_back).
// Only the round that takes the post in answers it, and rounds live in memory: after a stop the
// work stayed open, so the member, 小巧 and the user's request waited for good.
// Dev, working on what 小巧 handed it, posts to the group and waits for the replies; Qiao stops.
async function groupPost(t, { opens = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-rows-restart-'))
  const h = start({ home })
  const crew = await team(h)
  await handedOut(h, crew)
  const chat = h.rt.chatOf(crew.ids.Dev)
  const { message } = h.sent.findLast(entry => entry.sessionId === chat && entry.message?.source?.role === 'request')
  const work = message.source.exchangeId
  await h.emit(chat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(chat, { type: 'user/message', data: { source: message.source, content: message.content } })
  const said = await crew.tool('post_to_group', { group: 'Ship', message: '@Review 帮我看下这个改动', report_back: true }, { agent: { id: chat }, callId: randomUUID() })
  assert.doesNotMatch(String(said), /Not posted|Nobody would answer/)
  const sub = Object.entries(h.rt.state.works).find(([, entry]) => entry.room === crew.room.id && entry.to === undefined)?.[0]
  assert.ok(sub, 'the group\'s work')
  if (opens) {
    // The post opens the group's round: the round keeps the work it answers.
    const delivered = h.sent.findLast(entry => entry.sessionId === crew.room.id && entry.message.source.role === 'post')
    await h.emit(crew.room.id, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
    void h.relay(crew.room.id)
    const round = await waitFor(() => [...h.rt.roomProgress.values()].find(item => item.roomId === crew.room.id))
    assert.deepEqual(round.subs, [sub])
  }
  await h.emit(chat, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await settle(50)
  await h.stop({ keep: true })
  return { home, crew, chat, work, sub }
}
const reportsTo = (h, chat) => h.sent.filter(entry => entry.sessionId === chat && entry.message?.source?.role === 'report')

// Only the round that takes the post in answers it, and rounds live in memory: after a stop the
// work stayed open, so the member, 小巧 and the user's request waited for good.
test('restart: replies a member waited for from a group are told cut off, so the work above them goes on', async (t) => {
  const { home, chat, work, sub } = await groupPost(t)
  const again = start({ home })
  t.after(() => again.stop())
  await again.rt.load()
  const told = await waitFor(() => reportsTo(again, chat)[0], 6000)
  assert.ok(told, 'Dev hears it')
  assert.match(told.message.content[0].text, /Qiao restarted while "Ship" worked on your post/)
  assert.match(told.message.content[0].text, /Check what got done before you post the work again/)
  assert.equal(told.message.source.work, work, 'its turn goes on with the work it was doing')
  assert.equal(again.rt.state.works[sub], undefined)
  // The group's step (no row: its members' rows are where the work is) ends stopped, not done.
  const node = Object.values(again.rt.state.qiaoSteps).flat().find(step => step.id === sub)
  assert.equal(node.end, 'stopped')
  assert.ok(again.rt.state.works[work], 'Dev\'s own work goes on')
})

test('restart: work a running round opened with is not told cut off', async (t) => {
  const { home, crew, chat, sub } = await groupPost(t, { opens: true })
  const again = start({ home })
  t.after(() => again.stop())
  await again.rt.load()
  // A round that took the post in again runs by the time the check looks.
  again.rt.roomProgress.set('picked-up', { roomId: crew.room.id, subs: [sub], replies: [], slots: [], passed: [], failed: [], started: [] })
  await settle(3500)
  assert.deepEqual(reportsTo(again, chat), [])
  assert.ok(again.rt.state.works[sub], 'still waits for that round')
  again.rt.roomProgress.delete('picked-up')
})

test('restart: group work left from long ago goes without a word', async (t) => {
  const { home, chat, work, sub } = await groupPost(t)
  const file = join(home, 'state.json')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  saved.works[sub].at = Date.now() - 7 * 60 * 60 * 1000
  writeFileSync(file, JSON.stringify(saved))
  const again = start({ home })
  t.after(() => again.stop())
  await again.rt.load()
  await waitFor(() => again.rt.state.works[sub] === undefined, 6000)
  assert.equal(again.rt.state.works[sub], undefined)
  await settle(50)
  assert.deepEqual(reportsTo(again, chat), [], 'nobody is woken')
  assert.deepEqual(again.rt.state.works[work].open, [], 'Dev\'s work no longer waits for it')
  const node = Object.values(again.rt.state.qiaoSteps).flat().find(step => step.id === sub)
  assert.deepEqual([node.end, node.reason ?? 'restart'], ['stopped', 'restart'])
})

test('editing a private message forks before the original and deletes the previous chat', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const original = [
    { seq: 0, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'prefix' }] } },
    { seq: 1, type: 'assistant/message', data: { content: [{ type: 'text', text: 'reply' }] } },
    { seq: 2, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'original' }] } },
    { seq: 3, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'later' }] } },
  ]
  const branch = 'edited-chat'
  const resolveAgent = h.rt.resolveAgent
  h.rt.resolveAgent = async (id) => {
    const agent = await resolveAgent(id)
    agent.session.requestHeader = () => undefined
    return agent
  }
  let inherited
  h.ctx.sessionController.page = async ({ address, beforeSeq }) => ({
    records: (address.sessionId === crew.chat ? original : inherited ?? []).filter(event => beforeSeq === undefined || event.seq < beforeSeq).map(event => ({ event })),
    hasMore: false,
  })
  h.ctx.sessionController.fork = async ({ sessionId, atSeq }) => {
    assert.equal(sessionId, crew.chat)
    assert.equal(atSeq, 1)
    inherited = original.filter(event => event.seq <= atSeq)
    return { sessionId: branch }
  }
  const first = await h.call('fork-chat-send', { botId: crew.chief, expectedSession: crew.chat, sourceId: crew.chat, seq: 2, text: 'edited' })
  assert.deepEqual(first, { ok: true, value: branch })
  assert.deepEqual(inherited.map(event => event.seq), [0, 1])
  assert.equal(h.rt.chatOf(crew.chief), branch)
  assert.equal(h.inboxOf(branch).nextTurn[0].content[0].text, 'edited')
  assert.equal(h.inboxOf(crew.chat).nextTurn.length, 0)
  assert.equal(h.rt.botOf(crew.chief).chatBranches, undefined)
  assert.deepEqual(h.archived, [crew.chat])
  assert.equal(h.rt.selfOf(crew.chat), undefined, 'the old chat no longer belongs to the Bot')
})

test('chat branches kept by an older version are archived and dropped at load', async (t) => {
  const first = start()
  const crew = await team(first)
  await first.stop({ keep: true })
  const path = join(first.home, 'state.json')
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  // The old fork kept the chat's earlier parts on the branch too: those stay.
  saved.bots[crew.chief].segments = [{ sessionId: 'shared-part' }]
  saved.bots[crew.chief].chatBranches = [{ sessionId: 'old-branch', segments: [{ sessionId: 'shared-part' }, { sessionId: 'old-part' }], at: 1 }]
  writeFileSync(path, JSON.stringify(saved))
  const h = start({ home: first.home })
  t.after(() => h.stop())
  await h.rt.load()
  assert.equal(h.rt.botOf(crew.chief).chatBranches, undefined)
  assert.deepEqual(h.archived, ['old-branch', 'old-part'])
  assert.equal(h.rt.selfOf('old-branch'), undefined)
  assert.equal(h.rt.selfOf('shared-part'), crew.chief)
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).bots[crew.chief].chatBranches, undefined)
})

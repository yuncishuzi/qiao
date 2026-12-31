// A Bot's post that calls several members hands the work on, one after another
// (groups.js openingCall `sequence` → `handoff` slots, startable), unless it asks for
// them together; and "`@Name`" alone in inline code is a call (shared/mentions.js).
// On 2026-11-08 小巧 called the developer, the reviewer and the releaser in one post:
// all three started at once, the releaser got ready and ended its turn to wait, and the
// developer's "`@阿岚` 可以起全量了" called nobody, so 0.1.32 never started.
//
//   vendor/dsh/node --test scripts/qiao-bot/group-handoff.test.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../../internal/app/plugins/qiao-bot/index.js'
import { mentionsIn } from '../../internal/app/plugins/qiao-bot/src/host/groups.js'
import { HANDOFF_POLL_MS } from '../../internal/app/plugins/qiao-bot/src/host/constants.js'
import { fakeContext } from './fake-ctx.js'

function start({ home = mkdtempSync(join(tmpdir(), 'ds-bot-rounds-')) } = {}) {
  const ctx = fakeContext()
  const workspaces = new Map()
  const sent = []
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
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: message => sent.push({ sessionId, message }) } }),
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
  const rt = createRuntime(ctx, { home })
  const call = async (endpoint, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  // Session events arrive one at a time in DSH; awaiting each listener keeps that order.
  const emit = async (sessionId, event) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) await listener({ id: sessionId }, event)
  }
  const userMessage = text => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
  // What the shell's composer does: prompt the group's Session directly.
  const compose = (sessionId, content, mode = 'queue') => ctx.sessionController.prompt({
    requestId: randomUUID(),
    sessionId,
    mode,
    content: typeof content === 'string' ? [{ type: 'text', text: content }] : content,
  })
  const relay = (roomId, callId, signal = new AbortController().signal) => ctx.registeredTools.get('group_relay')
    .execute({}, { agent: { id: roomId, inbox: inboxOf(roomId) }, callId, signal })
  // The Bot's answer to its group turn: a delivery source plus the reply text.
  const answered = new Set()
  const answer = async (sessionId, exchangeId, text, turn) => {
    answered.add(exchangeId)
    await emit(sessionId, { type: 'turn/start', data: { turn } })
    await emit(sessionId, { type: 'user/message', data: { source: { kind: 'bot', role: 'room', exchangeId }, content: [{ type: 'text', text: 'your turn' }] } })
    await emit(sessionId, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
    await emit(sessionId, { type: 'turn/end', data: { reason: { kind: 'stop' } } })
  }
  const stop = async ({ keep = false } = {}) => {
    await ctx.dispose()
    if (!keep) rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { call, emit, userMessage, compose, relay, inboxOf, answer, answered, stop, sent, ctx, home, rt }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20))
const waitFor = async (check, ms = 2000) => {
  for (let at = 0; at < ms; at += 20) {
    const value = check()
    if (value !== undefined) return value
    await settle()
  }
  return undefined
}
const roomTurns = sent => sent.filter(entry => entry.message.source.role === 'room')
const turnFor = (sent, ...earlier) => waitFor(() => roomTurns(sent).find(entry => !earlier.includes(entry)))
const promptOf = entry => entry.message.content[0].text
// The round ends once every turn left is answered; the lead's seat, woken when its
// callees are done, passes.
async function finish(h, running) {
  let done = false
  void running.then(() => { done = true })
  for (let n = 100; !done; n += 1) {
    const next = roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId))
    if (next === undefined) {
      await settle()
      continue
    }
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  return JSON.parse(await running)
}

// The Main Bot, a developer, a reviewer and a releaser in one group the Main Bot leads.
async function team(h, names = ['Dev', 'Review', 'Release']) {
  const { call, sent, rt } = h
  const chief = (await call('state', {})).value.mainBotId
  const ids = {}
  for (const name of names) ids[name] = (await call('create-bot', { name })).value.id
  const room = (await call('create-room', { name: 'Ship', members: [chief, ...names.map(name => ids[name])] })).value
  await call('update-room', { id: room.id, mode: 'admin' })
  sent.length = 0
  // The Main Bot posts from its own chat, as 小巧 did.
  const post = async (args) => {
    const chat = rt.chatOf(chief)
    rt.live.set(chat, { turn: 7, texts: [], shown: 0, since: Date.now() })
    const result = await h.ctx.registeredTools.get('post_to_group').execute({ group: 'Ship', ...args }, { agent: { id: chat }, callId: randomUUID() })
    rt.live.set(chat, { turn: undefined })
    // The group Session takes the post in, and its relay opens the round.
    const delivered = sent.findLast(entry => entry.sessionId === room.id && entry.message.source.role === 'post')
    await h.emit(room.id, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
    return { result, running: h.relay(room.id, randomUUID()) }
  }
  const nameOf = entry => Object.entries(rt.state.rooms[room.id].sessions).find(([, id]) => id === entry.sessionId)?.[0]
  const who = entry => Object.keys(ids).find(name => ids[name] === nameOf(entry))
  // A post while the round runs: it joins that round (groups.js postToRoom → callPost).
  const postMore = async (args) => {
    const chat = rt.chatOf(chief)
    rt.live.set(chat, { turn: 8, texts: [], shown: 0, since: Date.now() })
    const result = await h.ctx.registeredTools.get('post_to_group').execute({ group: 'Ship', ...args }, { agent: { id: chat }, callId: randomUUID() })
    rt.live.set(chat, { turn: undefined })
    return result
  }
  return { chief, ids, room, post, postMore, who }
}

test('"`@Name`" alone in inline code calls that member; code with more in it, or a fenced block, does not', () => {
  const members = [{ name: '阿岚' }, { name: 'Writer' }]
  const names = ({ all, found }) => ({ all, found: found.map(bot => bot.name) })
  assert.deepEqual(names(mentionsIn('`@阿岚` 可以从 `b6f7fde` 起 0.1.32 的全量了', members)), { all: false, found: ['阿岚'] })
  assert.deepEqual(names(mentionsIn('ask ` @writer ` now', members)), { all: false, found: ['Writer'] })
  assert.deepEqual(names(mentionsIn('`@all`', members)), { all: true, found: [] })
  assert.deepEqual(names(mentionsIn('run `notify @阿岚 done`', members)), { all: false, found: [] })
  assert.deepEqual(names(mentionsIn('```\n@阿岚\n```', members)), { all: false, found: [] })
  assert.deepEqual(names(mentionsIn('`@阿岚s`', members)), { all: false, found: [] })
})

// Qiao: the Bot page sends a quoted passage as "> " lines ahead of what the user says.
test('an "@Name" in the quote that opens a message calls nobody; the message under it still does', () => {
  const members = [{ name: '阿岚' }, { name: 'Writer' }]
  const names = ({ all, found }) => ({ all, found: found.map(bot => bot.name) })
  assert.deepEqual(names(mentionsIn('> @阿岚 周五前交两份\n\n这个改到周四', members)), { all: false, found: [] })
  assert.deepEqual(names(mentionsIn('> @阿岚 周五前交两份\n> @all 都看下\n\n@Writer 这个改到周四', members)), { all: false, found: ['Writer'] })
  assert.deepEqual(names(mentionsIn('> 只有引用 @阿岚', members)), { all: false, found: [] })
  // Only the quote a message opens with: one written further down is ordinary text.
  assert.deepEqual(names(mentionsIn('先说一句\n> @阿岚 看下', members)), { all: false, found: ['阿岚'] })
})

test('members a Main Bot calls in one post take the work one after another, in the order named', async (t) => {
  const h = start()
  t.after(h.stop)
  const { sent, answer } = h
  const { post, who } = await team(h)
  const { result, running } = await post({ message: '@Dev 改两处 @Review 复核 @Release 通过后准备发版' })
  assert.match(result, /Dev → Review → Release take it one after another, in that order\./)

  const dev = await turnFor(sent)
  assert.equal(who(dev), 'Dev')
  assert.match(promptOf(dev), /The work is handed on one after another: Dev → Review → Release\. You are number 1 of 3\. You go first\./)
  assert.match(promptOf(dev), /Review, Release start after you, once your part is done, background work included, and any member you call for it has finished; you need not call them\./)
  await settle()
  assert.equal(roomTurns(sent).length, 1, 'the reviewer waits for the change')
  await answer(dev.sessionId, dev.message.source.exchangeId, '改完了，提交 abc123', 1)

  const review = await turnFor(sent, dev)
  assert.equal(who(review), 'Review')
  assert.match(promptOf(review), /You are number 2 of 3\. Dev went before you and finished; what they did is in this round above/)
  assert.match(promptOf(review), /改完了，提交 abc123/, 'it reads what the developer did')
  await settle()
  assert.equal(roomTurns(sent).length, 2, 'the releaser waits for the review')
  await answer(review.sessionId, review.message.source.exchangeId, '通过', 2)

  const release = await turnFor(sent, dev, review)
  assert.equal(who(release), 'Release')
  assert.match(promptOf(release), /You are number 3 of 3\..*You are the last\./s)
  await answer(release.sessionId, release.message.source.exchangeId, '0.1.32 打好了', 3)
  const replies = (await finish(h, running)).replies.map(reply => reply.text)
  assert.deepEqual(replies.slice(-3), ['改完了，提交 abc123', '通过', '0.1.32 打好了'])
})

test('with order "together" the members called start at once, as before', async (t) => {
  const h = start()
  t.after(h.stop)
  const { sent, answer } = h
  const { post } = await team(h)
  const { result, running } = await post({ message: '@Dev 查日志 @Review 查监控', order: 'together' })
  assert.doesNotMatch(result, /one after another/)
  const first = await turnFor(sent)
  const second = await turnFor(sent, first)
  assert.ok(first && second, 'both start before either answers')
  assert.ok([first, second].every(entry => /Called together with you/.test(promptOf(entry))))
  await answer(first.sessionId, first.message.source.exchangeId, 'a', 1)
  await answer(second.sessionId, second.message.source.exchangeId, 'b', 2)
  await finish(h, running)
})

test('the next member waits while the one before still works in the background after its turn', async (t) => {
  const h = start()
  t.after(h.stop)
  const { sent, answer, rt } = h
  const { post, who } = await team(h)
  const { running } = await post({ message: '@Dev 改 @Review 复核' })
  const dev = await turnFor(sent)
  // The developer hands the change to a background job and ends its turn.
  const jobs = new Set([dev.sessionId])
  rt.qiaoSeatBackground = sessionId => ({ jobs: jobs.has(sessionId) ? [{ id: 'j1', label: 'claude' }] : [], subagents: 0 })
  await answer(dev.sessionId, dev.message.source.exchangeId, '已派给 claude 在改', 1)
  await new Promise(resolve => setTimeout(resolve, HANDOFF_POLL_MS + 500))
  assert.equal(roomTurns(sent).length, 1, 'no review while the change is still being made')
  jobs.clear()
  const review = await waitFor(() => roomTurns(sent).find(entry => entry !== dev), HANDOFF_POLL_MS + 2000)
  assert.equal(who(review), 'Review', 'the review starts once the job is over')
  await answer(review.sessionId, review.message.source.exchangeId, '通过', 2)
  await finish(h, running)
})

// 2026-11-08: 小满, first of 小满 → 陆离 → 阿岚, ended with "`@陆离` 复核这条时留意…" while
// its full test run went on in the background, and 陆离 started at once.
test('a call from the member before still waits for its background work; one from outside the hand-off starts at once', async (t) => {
  const h = start()
  t.after(h.stop)
  const { sent, answer, rt } = h
  const { post, postMore, who } = await team(h)
  const { running } = await post({ message: '@Dev 改 @Review 复核 @Release 发版' })
  const dev = await turnFor(sent)
  const jobs = new Set([dev.sessionId])
  rt.qiaoSeatBackground = sessionId => ({ jobs: jobs.has(sessionId) ? [{ id: 'j1', label: 'dsh-compat' }] : [], subagents: 0 })
  await answer(dev.sessionId, dev.message.source.exchangeId, '改好了，全套在后台跑。`@Review` 复核时留意深色模式', 1)
  await new Promise(resolve => setTimeout(resolve, HANDOFF_POLL_MS + 500))
  assert.equal(roomTurns(sent).length, 1, 'the reviewer the developer named still waits for its tests')

  // The Main Bot's own call is not part of the hand-off: it starts the releaser at once.
  await postMore({ message: '@Release 先把交接单的模板备好' })
  const early = await turnFor(sent, dev)
  assert.equal(who(early), 'Release')
  await answer(early.sessionId, early.message.source.exchangeId, '模板好了', 2)
  await settle()
  assert.equal(roomTurns(sent).length, 2, 'and the reviewer still waits')

  jobs.clear()
  const review = await waitFor(() => roomTurns(sent).find(entry => entry !== dev && entry !== early), HANDOFF_POLL_MS + 2000)
  assert.equal(who(review), 'Review', 'the review starts once the tests are through')
  assert.match(promptOf(review), /You are number 2 of 3\./, 'in its place in the hand-off')
  assert.match(promptOf(review), /复核时留意深色模式/, 'with the note the developer left')
  await answer(review.sessionId, review.message.source.exchangeId, '通过', 3)
  await finish(h, running)
})

test('rework the reviewer sends back runs before the releaser starts', async (t) => {
  const h = start()
  t.after(h.stop)
  const { sent, answer } = h
  const { post, who } = await team(h)
  const { running } = await post({ message: '@Dev 改 @Review 复核 @Release 发版' })
  const dev = await turnFor(sent)
  await answer(dev.sessionId, dev.message.source.exchangeId, '改好了', 1)
  const review = await turnFor(sent, dev)
  await answer(review.sessionId, review.message.source.exchangeId, '不通过，@Dev 漏了一处', 2)
  const fix = await turnFor(sent, dev, review)
  assert.equal(who(fix), 'Dev', 'the call back to the developer starts at once')
  await settle()
  assert.equal(roomTurns(sent).length, 3, 'the releaser waits for the rework')
  await answer(fix.sessionId, fix.message.source.exchangeId, '补上了，@Review 再看', 3)
  const again = await turnFor(sent, dev, review, fix)
  assert.equal(who(again), 'Review')
  await settle()
  assert.equal(roomTurns(sent).length, 4, 'and for the second review')
  await answer(again.sessionId, again.message.source.exchangeId, '通过', 4)
  const release = await turnFor(sent, dev, review, fix, again)
  assert.equal(who(release), 'Release')
  await answer(release.sessionId, release.message.source.exchangeId, '发好了', 5)
  await finish(h, running)
})

// 2026-11-08: steps mixes the two (one member alongside, others after), and a hand-off
// waits only for its own earlier steps, not for members working outside it.
test('steps: the members of a step start together, and the next step waits for all of them', async (t) => {
  const h = start()
  t.after(h.stop)
  const { sent, answer } = h
  const { post, who } = await team(h, ['Dev', 'Research', 'Review'])
  const { result, running } = await post({ message: '@Dev 改 @Research 查资料 @Review 都好了再复核', steps: [['Dev', 'Research'], ['Review']] })
  assert.match(result, /Dev \+ Research → Review take it in steps: the members of a step at the same time, each step once the one before is done\./)
  const first = await turnFor(sent)
  const second = await turnFor(sent, first)
  assert.deepEqual(new Set([who(first), who(second)]), new Set(['Dev', 'Research']), 'both of step 1 start at once')
  const dev = who(first) === 'Dev' ? first : second
  const research = dev === first ? second : first
  assert.match(promptOf(dev), /The work is handed on in steps: Dev \+ Research → Review\. Members of one step work at the same time; a step starts once the step before is done\. You are in step 1 of 2, together with Research/)
  await answer(dev.sessionId, dev.message.source.exchangeId, '改完了', 1)
  await settle()
  assert.equal(roomTurns(sent).length, 2, 'the review waits for the research too')
  await answer(research.sessionId, research.message.source.exchangeId, '资料在 notes.md', 2)
  const review = await turnFor(sent, first, second)
  assert.equal(who(review), 'Review')
  assert.match(promptOf(review), /You are in step 2 of 2\. Dev, Research went before you and finished/)
  assert.match(promptOf(review), /Yours is the last step\./)
  await answer(review.sessionId, review.message.source.exchangeId, '通过', 3)
  await finish(h, running)
})

test('a member working outside the hand-off, from another post, does not hold its next step', async (t) => {
  const h = start()
  t.after(h.stop)
  const { sent, answer } = h
  const { post, postMore, who } = await team(h, ['Dev', 'Review', 'Research'])
  const { running } = await post({ message: '@Dev 改 @Review 复核' })
  const dev = await turnFor(sent)
  assert.equal(who(dev), 'Dev')
  assert.match(await postMore({ message: '@Research 另外查一下竞品' }), /^Posted in "Ship"/)
  const research = await turnFor(sent, dev)
  assert.equal(who(research), 'Research', 'the other post starts at once')
  await answer(dev.sessionId, dev.message.source.exchangeId, '改完了', 1)
  const review = await turnFor(sent, dev, research)
  assert.equal(who(review), 'Review', 'the review starts while Research is still at it')
  await answer(research.sessionId, research.message.source.exchangeId, '竞品查完', 2)
  await answer(review.sessionId, review.message.source.exchangeId, '通过', 3)
  await finish(h, running)
})

test('steps must name members of the group, each once, and match the message\'s @ calls', async (t) => {
  const h = start()
  t.after(h.stop)
  const { post } = await team(h)
  const tool = h.ctx.registeredTools.get('post_to_group')
  const chat = h.rt.chatOf((await h.call('state', {})).value.mainBotId)
  const run = args => tool.execute({ group: 'Ship', ...args }, { agent: { id: chat }, callId: randomUUID() })
  assert.match(await run({ message: '@Dev @Review', steps: [['Dev'], ['Nobody']] }), /^Not posted: Nobody is not a member of "Ship" you can call\./)
  assert.match(await run({ message: '@Dev @Review', steps: [['Dev', 'Dev'], ['Review']] }), /^Not posted: Dev is in one step twice/)
  assert.match(await run({ message: '@Dev 改', steps: [['Dev'], ['Review']] }), /^Not posted: steps names Review, but your message does not call it\. Write "@Review" in the message too/)
  assert.match(await run({ message: '@Dev @Review @Release', steps: [['Dev'], ['Review']] }), /^Not posted: your message calls @Release, but steps does not name it\./)
  assert.match(await run({ message: '@all 看一下', steps: [['Dev'], ['Review']] }), /^Not posted: steps names who works in which step/)
  assert.equal(h.sent.filter(entry => entry.message.source.role === 'post').length, 0, 'nothing was posted')
  void post
})

test('a rework call from a later step still holds the step after it', async (t) => {
  const h = start()
  t.after(h.stop)
  const { sent, answer } = h
  const { post, who } = await team(h, ['Dev', 'Docs', 'Review', 'Release'])
  const { running } = await post({ message: '@Dev 改 @Docs 写说明 @Review 复核 @Release 发版', steps: [['Dev', 'Docs'], ['Review'], ['Release']] })
  const a = await turnFor(sent)
  const b = await turnFor(sent, a)
  await answer(a.sessionId, a.message.source.exchangeId, '好了', 1)
  await answer(b.sessionId, b.message.source.exchangeId, '好了', 2)
  const review = await turnFor(sent, a, b)
  assert.equal(who(review), 'Review')
  await answer(review.sessionId, review.message.source.exchangeId, '不通过，@Docs 漏了一节', 3)
  const fix = await turnFor(sent, a, b, review)
  assert.equal(who(fix), 'Docs')
  await settle()
  assert.equal(roomTurns(sent).length, 4, 'the release waits for the rework the review asked for')
  await answer(fix.sessionId, fix.message.source.exchangeId, '补上了', 4)
  const release = await turnFor(sent, a, b, review, fix)
  assert.equal(who(release), 'Release')
  await answer(release.sessionId, release.message.source.exchangeId, '发好了', 5)
  await finish(h, running)
})

// A hand-off keeps its members by id (2026-11-08): one renamed while it runs keeps its place.
test('a member renamed while the hand-off runs keeps its step', async (t) => {
  const h = start()
  t.after(h.stop)
  const { sent, answer, call } = h
  const { post, ids, who } = await team(h)
  const { running } = await post({ message: '@Dev 改 @Review 复核 @Release 发版' })
  const dev = await turnFor(sent)
  assert.equal((await call('update-bot', { id: ids.Review, name: 'Check' })).ok, true)
  await settle()
  assert.equal(roomTurns(sent).length, 1, 'the renamed reviewer still waits for the change')
  await answer(dev.sessionId, dev.message.source.exchangeId, '改完了', 1)
  const review = await turnFor(sent, dev)
  assert.equal(who(review), 'Review')
  assert.match(promptOf(review), /Dev → Check → Release\. You are number 2 of 3\./, 'the prompt shows the name it has now')
  await settle()
  assert.equal(roomTurns(sent).length, 2, 'the releaser waits for the renamed reviewer')
  await answer(review.sessionId, review.message.source.exchangeId, '通过', 2)
  const release = await turnFor(sent, dev, review)
  assert.equal(who(release), 'Release')
  await answer(release.sessionId, release.message.source.exchangeId, '发好了', 3)
  await finish(h, running)
})

// On 2026-11-08 小巧 wrote steps [["小满","苏木"],["陆离"],["小满"]] (the developer pushes
// after the review) and was refused; a member may be in more than one step.
test('a member in two steps works again after the step between, and a rework call does not take the place of its later step', async (t) => {
  const h = start()
  t.after(h.stop)
  const { sent, answer } = h
  const { post, who } = await team(h)
  const { result, running } = await post({ message: '@Dev 改 @Review 复核，通过后 @Dev 推', steps: [['Dev'], ['Review'], ['Dev']] })
  assert.match(result, /Dev → Review → Dev take it in steps/)
  const dev = await turnFor(sent)
  assert.equal(who(dev), 'Dev')
  assert.match(promptOf(dev), /Dev → Review → Dev\. You are number 1 of 3\. You go first\./)
  assert.match(promptOf(dev), /Review, you again start after you/)
  await answer(dev.sessionId, dev.message.source.exchangeId, '改好了', 1)
  const review = await turnFor(sent, dev)
  assert.equal(who(review), 'Review')
  await answer(review.sessionId, review.message.source.exchangeId, '不通过，@Dev 漏了一处', 2)
  const fix = await turnFor(sent, dev, review)
  assert.equal(who(fix), 'Dev', 'the rework starts at once')
  await settle()
  assert.equal(roomTurns(sent).length, 3)
  await answer(fix.sessionId, fix.message.source.exchangeId, '补上了，@Review 再看', 3)
  const again = await turnFor(sent, dev, review, fix)
  assert.equal(who(again), 'Review')
  await settle()
  assert.equal(roomTurns(sent).length, 4, 'the push waits for the second review')
  await answer(again.sessionId, again.message.source.exchangeId, '通过', 4)
  const push = await turnFor(sent, dev, review, fix, again)
  assert.equal(who(push), 'Dev', 'the developer\'s later step is still there')
  assert.match(promptOf(push), /You are number 3 of 3\. Review went before you and finished; this is your next part of it, after your earlier one/)
  await answer(push.sessionId, push.message.source.exchangeId, '推上去了', 5)
  await finish(h, running)
})

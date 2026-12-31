// Background jobs of Bots (qiao/background-jobs.js): a Bot that ends its turn while a
// job it started still runs keeps the answer it owes for the job's end, the page shows
// the job, and stopping the Bot stops the job. Also the queued messages a turn takes in at
// its start (qiao/batch-turns.js), which the same harness drives.
//
//   vendor/dsh/node --test scripts/qiao-bot/background-jobs.test.mjs
import { PLUGIN } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { createServer } from 'node:net'

const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)
const background = await import(pathToFileURL(join(PLUGIN, 'qiao', 'background-jobs.js')).href)

// dsh's job registry as qiao-bot reads it: list by owner, kill, and settle events.
function fakeJobs() {
  const all = []
  const listeners = []
  let next = 0
  return {
    all,
    list: owner => all.filter(job => job.owner === owner),
    kill(id) {
      const job = all.find(entry => entry.id === id)
      if (job !== undefined) job.status = 'killed'
    },
    events: { subscribe: (_options, listener) => { listeners.push(listener); return () => {} } },
    start(owner, label) {
      const job = { id: `j${++next}`, kind: 'bash', label, owner, status: 'running', startedAt: Date.now(), printed: '' }
      all.push(job)
      for (const listener of listeners) listener({ type: 'started', job })
      return job
    },
    // What a job prints: an output event names it by id and owner, as dsh-jobs-local does.
    print(job, text) {
      job.printed += text
      for (const listener of listeners) listener({ type: 'output', id: job.id, owner: job.owner, total: job.printed.length })
    },
    readAt(id, from) {
      const job = all.find(entry => entry.id === id)
      return { chunks: job ? [{ at: 0, text: job.printed.slice(from) }] : [], next: job?.printed.length ?? 0, lossy: false }
    },
    settle(job) {
      job.status = 'completed'
      for (const listener of listeners) listener({ type: 'settled', job })
    },
  }
}

const TEAM = {
  version: 1,
  mainBotIds: ['a'],
  bots: {
    // 也能干活, set on purpose: these tests are about other guards (no level is 少干活 since 2026-11-27).
    a: { id: 'a', name: '小巧', role: '助理', sessionId: 'a', createdAt: 1, lead: 'auto' },
    b: { id: 'b', name: '阿岚', role: '调研', sessionId: 'b', createdAt: 2 },
    c: { id: 'c', name: '陆离', role: '幻灯片', sessionId: 'c', createdAt: 3 },
  },
  rooms: {
    r1: { id: 'r1', name: '竞品群', named: true, members: ['a', 'b', 'c'], admin: 'a', mode: 'admin', sessions: { a: 'ga', b: 'gb', c: 'gc' }, seq: 0, log: [] },
  },
  agents: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
  prefs: {},
  revision: 0,
}

async function start({ seed = TEAM, home: kept } = {}) {
  const home = kept ?? mkdtempSync(join(tmpdir(), 'qiao-jobs-'))
  if (kept === undefined) writeFileSync(join(home, 'state.json'), JSON.stringify(seed))
  const jobs = fakeJobs()
  const ctx = fakeContext({ services: { jobs } })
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
        inbox: { nextStep: [], nextTurn: [], remove: () => false, clear: () => {} },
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
  // The note a turn's first step gets, and what other pre-step listeners add.
  const preStep = async (sessionId, messages, turn = 1) => {
    let decision = { kind: 'enter', messages }
    for (const listener of ctx.listeners.get('agent/pre-step') ?? []) {
      decision = await listener({ agent: agentOf(sessionId), messages, turn, step: 1, signal: AbortSignal.timeout(5000) }, async () => decision)
    }
    return decision.messages.filter(message => message.source?.kind === 'qiao-turn-note').map(message => message.content[0].text).join('\n')
  }
  const stop = async ({ keep = false } = {}) => {
    await ctx.dispose()
    if (!keep) rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  await tool('list_bots', {}, 'a')
  return { rt, ctx, agents, emit, tool, preStep, stop, home, jobs }
}

const textOf = content => content.map(block => block.text ?? '').join('\n')
const sentTo = (agents, id) => (agents.get(id)?.calls ?? []).filter(([kind]) => kind === 'followup' || kind === 'steer')
async function until(check, what) {
  for (let count = 0; count < 600; count += 1) {
    if (check()) return
    await delay(5)
  }
  assert.fail(`${what} did not happen within 3 s`)
}
const take = (agents, emit, id) => {
  const [, message] = sentTo(agents, id).at(-1)
  emit(id, 'user/message', { content: message.content, source: message.source })
  return message
}
const userSays = (emit, id, text, turn = 1) => {
  emit(id, 'user/message', { content: [{ type: 'text', text }], source: { kind: 'user' } })
  emit(id, 'turn/start', { turn })
}
const says = (emit, id, text) => emit(id, 'assistant/message', { message: { content: [{ type: 'text', text }] } })
const ends = (emit, id, turn = 1) => emit(id, 'turn/end', { turn, reason: { kind: 'completed' } })

const replies = (agents, id) => sentTo(agents, id).filter(([, message]) => message.source?.role === 'reply')
const notice = job => ({ content: [{ type: 'text', text: `background job ${job.id} (bash: ${job.label}) finished [status: completed]` }], source: { kind: 'tool-jobs', form: 'notice' } })

test('a Bot whose turn ends while its job runs holds the answer, and answers in the turn the job\'s end opens', async (t) => {
  const { agents, emit, tool, stop, jobs, rt } = await start()
  t.after(stop)
  userSays(emit, 'a', '让阿岚跑一下测试')
  await tool('message_bot', { to: '阿岚', message: '跑一遍全部测试，告诉我结果' }, 'a')
  ends(emit, 'a')
  take(agents, emit, 'b')
  emit('b', 'turn/start', { turn: 1 })
  const job = jobs.start('b', 'npm test')
  says(emit, 'b', '测试在后台跑，跑完告诉你。')
  ends(emit, 'b')
  await delay(20)
  assert.equal(replies(agents, 'a').length, 0, 'nothing goes back while the job runs')
  assert.equal(rt.workView().b.background, true)
  assert.equal(rt.workView().b.note, 'npm test')
  assert.equal(rt.activityView().b, 'working')

  jobs.settle(job)
  // dsh hands the notice to the idle Bot as a new turn; it may land before turn/start.
  emit('b', 'user/message', notice(job))
  emit('b', 'turn/start', { turn: 2 })
  assert.equal(rt.live.get('b').info?.role, 'request', 'the turn takes the held work up again')
  says(emit, 'b', '全部 128 个测试通过。')
  ends(emit, 'b', 2)
  await until(() => replies(agents, 'a').length === 1, 'the answer')
  assert.match(textOf(replies(agents, 'a')[0][1].content), /全部 128 个测试通过/)
  assert.doesNotMatch(textOf(replies(agents, 'a')[0][1].content), /后台跑/)
  assert.deepEqual(rt.state.qiaoHeldJobs ?? {}, {})
})

test('a job that ends while the Bot does something else hands the held work back after that turn', async (t) => {
  const { agents, emit, tool, stop, jobs, rt } = await start()
  t.after(stop)
  userSays(emit, 'a', '让阿岚跑一下测试')
  await tool('message_bot', { to: '阿岚', message: '跑一遍测试' }, 'a')
  ends(emit, 'a')
  take(agents, emit, 'b')
  emit('b', 'turn/start', { turn: 1 })
  const job = jobs.start('b', 'npm test')
  ends(emit, 'b')
  // The user writes to 阿岚 meanwhile; the job's notice lands inside that turn.
  userSays(emit, 'b', '你好', 2)
  jobs.settle(job)
  emit('b', 'user/message', notice(job))
  assert.equal(rt.live.get('b').info, undefined, 'the user\'s turn stays the user\'s')
  says(emit, 'b', '你好！')
  ends(emit, 'b', 2)
  await until(() => sentTo(agents, 'b').some(([, message]) => message.source?.retried === true), 'the work handed back')
  const back = sentTo(agents, 'b').find(([, message]) => message.source?.retried === true)[1]
  assert.match(textOf(back.content), /^\[Your background work for 小巧 finished\]/)
  assert.equal(back.source.role, 'request')
})

// 2026-11-06: a member handed the group's work to a background job and ended its turn;
// two minutes later the card closed the request while the job still ran.
test('a request posted to a group stays open while a member works on it in the background, not for a job from before', async (t) => {
  const { rt, emit, tool, stop, jobs } = await start()
  t.after(stop)
  // The group's turns are driven by hand here, so the post's rows (qiao/steps.js) would never
  // move on: this is work posted before rows, which ends by the quiet rule (rows.test.mjs).
  rt.qiaoGroupCalled = () => undefined
  // A dev server 阿岚 left running in the group before the post.
  const old = jobs.start('gb', 'npm run dev')
  old.startedAt = Date.now() - 60 * 60 * 1000
  userSays(emit, 'a', '竞品分析放群里做')
  await tool('post_to_group', { group: '竞品群', message: '@阿岚 先整理资料' }, 'a').catch(() => {})
  ends(emit, 'a')
  const groupRow = () => rt.qiaoTasksView().find(entry => !entry.done)?.children.find(child => child.roomId === 'r1')
  assert.equal(groupRow()?.state, 'idle', 'the old job is not this work')

  const job = jobs.start('gb', 'claude -p "整理资料"')
  job.startedAt = Date.now() + 1
  const member = rt.roomWorkView().r1.find(item => item.botId === 'b')
  assert.equal(member.background, true, 'the group shows the member at work')
  assert.equal(member.note, 'claude -p "整理资料"')
  assert.equal(groupRow()?.state, 'background', 'the card says the group works in the background')
  assert.equal(groupRow()?.detail, 'claude -p "整理资料"')
  rt.qiaoSweepRoots(Date.now() + 3 * 60 * 1000)
  rt.qiaoSweepRoots(Date.now() + 6 * 60 * 1000)
  assert.ok(groupRow(), 'still open while the job runs')

  // The work's own looks (qiao/group-work.js) keep it open while the job runs.
  await rt.qiaoGroupCheck(Date.now() + 3 * 60 * 1000)
  assert.ok(groupRow(), 'still open at the work\'s own look')

  jobs.settle(job)
  assert.equal(groupRow()?.state, 'idle')
  await rt.qiaoGroupCheck(Date.now() + 7 * 60 * 1000)
  await rt.qiaoGroupCheck(Date.now() + 8 * 60 * 1000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(rt.qiaoTasksView().filter(entry => !entry.done).length, 0, 'closed once the work there is over')
})

test('a job declared left running holds nothing: not the answer, the group, or the page', async (t) => {
  const { rt, emit, tool, preStep, stop, jobs } = await start()
  t.after(stop)
  const server = jobs.start('gb', 'npm run dev')
  const build = jobs.start('gb', 'npm run build')
  assert.equal(rt.hasSubagents('gb'), true)
  assert.match(await tool('leave_running', { job_id: 'nope' }, 'gb'), /No running job nope of yours\. Yours: j1, j2\./)
  assert.match(await tool('leave_running', { job_id: server.id }, 'gc'), /You have no background job running\./, 'only its own jobs')
  assert.match(await tool('leave_running', { job_id: server.id }, 'gb'), /npm run dev is left running; nothing waits on it any more\./)
  assert.deepEqual(rt.qiaoWorkJobs('gb').map(job => job.label), ['npm run build'])
  assert.equal(rt.roomWorkView().r1.find(item => item.botId === 'b').note, 'npm run build')
  jobs.settle(build)
  assert.equal(rt.hasSubagents('gb'), false, 'the round and call batch do not wait on a server')
  assert.equal(rt.roomWorkView().r1?.some(item => item.botId === 'b') ?? false, false, 'the page does not show it at work')
  assert.equal(rt.qiaoBusy('gb'), true, 'stopping the Bot still stops it')
  assert.match(rt.statusOf('b'), /npm run dev \(left running\)/)

  // A turn that starts a server and declares it does not hold its answer.
  const dev = jobs.start('b', 'vite --port 5173')
  await tool('leave_running', { job_id: dev.id }, 'b')
  assert.equal(rt.qiaoHoldForJobs('b', { exchangeId: 'x1', role: 'request' }, { since: 0 }), false)
})

test('stop_bot stops a Bot whose only work is a background job, and the asker hears', async (t) => {
  const { agents, emit, tool, stop, jobs, rt } = await start()
  t.after(stop)
  userSays(emit, 'a', '让阿岚跑一下测试')
  await tool('message_bot', { to: '阿岚', message: '跑一遍测试' }, 'a')
  take(agents, emit, 'b')
  emit('b', 'turn/start', { turn: 1 })
  const job = jobs.start('b', 'npm test')
  ends(emit, 'b')
  const answer = await tool('stop_bot', { bot: '阿岚' }, 'a')
  assert.match(answer, /^Stopped 阿岚/)
  assert.equal(job.status, 'killed')
  await until(() => replies(agents, 'a').some(([, message]) => /阿岚 was stopped before it could answer/.test(textOf(message.content))), 'the asker told')
  assert.equal(rt.qiaoBusy('b'), false)
})

test('work held for a job when Qiao restarts is handed back once it is up', async (t) => {
  const first = await start()
  userSays(first.emit, 'a', '让阿岚跑一下测试')
  await first.tool('message_bot', { to: '阿岚', message: '跑一遍测试' }, 'a')
  take(first.agents, first.emit, 'b')
  first.emit('b', 'turn/start', { turn: 1 })
  first.jobs.start('b', 'npm test')
  ends(first.emit, 'b')
  await delay(50)
  await first.stop({ keep: true })

  const again = await start({ home: first.home })
  t.after(again.stop)
  // Picked up after RESUME_DELAY_MS, as resume.js does.
  for (let waited = 0; waited < 5000 && !sentTo(again.agents, 'b').some(([, message]) => message.source?.retried === true); waited += 50) await delay(50)
  const back = sentTo(again.agents, 'b').find(([, message]) => message.source?.retried === true)[1]
  assert.match(textOf(back.content), /Qiao restarted while your background work for this was running/)
})

// Queued messages a turn takes in at its start (qiao/batch-turns.js).
const { joinable, MERGE_MAX } = await import(pathToFileURL(join(PLUGIN, 'qiao', 'batch-turns.js')).href)
const user = (id, text) => ({ id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
const bot = (id, role, extra = {}) => ({ id, role: 'user', content: [{ type: 'text', text: role }], source: { kind: 'bot', form: 'relay', role, exchangeId: `x${id}`, ...extra } })

test('a turn takes the user\'s next queued messages, and news for the same work, but never a request or another work\'s news', () => {
  assert.deepEqual(joinable(user('u1', 'a'), [user('u2', 'b'), user('u3', 'c'), bot('r1', 'request'), user('u4', 'd')]).map(message => message.id), ['u2', 'u3'])
  assert.deepEqual(joinable(user('u1', 'a'), [bot('r1', 'reply', { work: 'w1' })]), [])
  const opener = bot('a1', 'reply', { work: 'w1', replyTo: 'q1' })
  assert.deepEqual(joinable(opener, [bot('a2', 'reply', { work: 'w1', replyTo: 'q2' }), bot('p1', 'progress'), bot('a3', 'reply', { work: 'w2', replyTo: 'q3' }), bot('a4', 'reply', { work: 'w1' })]).map(message => message.id), ['a2', 'p1'])
  assert.deepEqual(joinable(opener, [bot('s1', 'stopped')]), [])
  assert.deepEqual(joinable(opener, [{ id: 'j1', source: { kind: 'tool-jobs' } }]), [])
  assert.deepEqual(joinable(bot('q1', 'request'), [bot('q2', 'request')]), [], 'a request opens a turn of its own')
  assert.equal(joinable(user('u0', 'x'), Array.from({ length: 20 }, (_, n) => user(`u${n + 1}`, 'y'))).length, MERGE_MAX)
})

test('three messages the user queued from an IM chat are one turn, and they leave the queue', async (t) => {
  const { agents, stop, ctx } = await start()
  t.after(stop)
  const agent = agents.get('a') ?? (await ctx.sessionController.resolveAgent('a')).agent
  agent.inbox.nextTurn = [user('u2', '还有，标题改一下'), user('u3', '再加一页总结'), bot('r9', 'request')]
  agent.inbox.remove = id => {
    const at = agent.inbox.nextTurn.findIndex(message => message.id === id)
    if (at === -1) return false
    agent.inbox.nextTurn.splice(at, 1)
    return true
  }
  let decision = { kind: 'enter', messages: [user('u1', '帮我做个 PPT')] }
  for (const listener of ctx.listeners.get('agent/pre-step') ?? []) {
    decision = await listener({ agent, messages: decision.messages, turn: 1, step: 1, signal: AbortSignal.timeout(5000) }, async () => decision)
  }
  assert.deepEqual(decision.messages.filter(message => message.source?.kind === 'user').map(message => message.id), ['u1', 'u2', 'u3'])
  assert.deepEqual(agent.inbox.nextTurn.map(message => message.id), ['r9'], 'the request stays for a turn of its own')
})

test('a question answered while a job runs is answered at once; only the work that started the job waits', async (t) => {
  const { agents, emit, tool, stop, jobs, rt } = await start()
  t.after(stop)
  userSays(emit, 'a', '让阿岚跑一下测试')
  await tool('message_bot', { to: '阿岚', message: '跑一遍测试' }, 'a')
  ends(emit, 'a')
  take(agents, emit, 'b')
  emit('b', 'turn/start', { turn: 1 })
  jobs.start('b', 'npm test')
  ends(emit, 'b')
  await delay(5)
  userSays(emit, 'a', '阿岚在干嘛', 2)
  await tool('message_bot', { to: '阿岚', message: '你现在在干嘛？' }, 'a')
  ends(emit, 'a', 2)
  take(agents, emit, 'b')
  emit('b', 'turn/start', { turn: 2 })
  says(emit, 'b', '测试还在后台跑，跑了一半。')
  ends(emit, 'b', 2)
  await until(() => replies(agents, 'a').length === 1, 'the status answer')
  assert.match(textOf(replies(agents, 'a')[0][1].content), /还在后台跑/)
  assert.equal(rt.state.qiaoHeldJobs.b.length, 1, 'only the test run waits')
})

test('the turn a job\'s notice opens takes the held work up at its first step, so its note is the asker\'s', async (t) => {
  const { agents, emit, tool, preStep, stop, jobs, rt } = await start()
  t.after(stop)
  userSays(emit, 'a', '让阿岚跑一下测试')
  await tool('message_bot', { to: '阿岚', message: '跑一遍测试' }, 'a')
  ends(emit, 'a')
  take(agents, emit, 'b')
  emit('b', 'turn/start', { turn: 1 })
  const job = jobs.start('b', 'npm test')
  ends(emit, 'b')
  jobs.settle(job)
  // dsh: turn/start, the first step's pre-step, and only then the notice in the log.
  emit('b', 'turn/start', { turn: 2 })
  const note = await preStep('b', [{ role: 'user', ...notice(job) }], 2)
  assert.match(note, /^\[Qiao\] 小巧 asked you this\. The last thing you write in this turn goes back to 小巧/)
  emit('b', 'user/message', notice(job))
  says(emit, 'b', '测试全过。')
  ends(emit, 'b', 2)
  await until(() => replies(agents, 'a').length === 1, 'the answer')
  await delay(20)
  assert.equal(sentTo(agents, 'b').filter(([, message]) => message.source?.retried === true).length, 0, 'no second hand-back')
  assert.deepEqual(rt.state.qiaoHeldJobs ?? {}, {})
})

test('other Bots read that a Bot runs something in the background, not that it is idle', async (t) => {
  const { stop, jobs, rt } = await start()
  t.after(stop)
  assert.equal(rt.statusOf('b'), 'idle')
  jobs.start('b', 'npm test')
  assert.match(rt.statusOf('b'), /^running in the background: npm test \(1 min so far\); it can be talked to meanwhile$/)
})

// 2026-11-06 (Bot spec §26): Bots were told to declare servers, and did when someone
// reminded them. The host tells a server by itself: a port it names answers here.
test('a job serving on a port it names, or watching for changes, is left running by itself, and work held for it goes back', async (t) => {
  const { rt, agents, emit, stop, jobs } = await start()
  t.after(stop)
  const server = createServer(() => {})
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address()

  // 阿岚 starts the preview server for 小巧's request and ends its turn: the answer is held.
  emit('b', 'turn/start', { turn: 1 })
  const info = { kind: 'bot', role: 'request', exchangeId: 'x1', senderSessionId: 'a' }
  const preview = jobs.start('b', `python3 -m http.server ${port}`)
  assert.equal(rt.qiaoHoldForJobs('b', info, { since: 0 }), true)
  emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  assert.equal(rt.hasSubagents('b'), true)

  // It says where it listens; the port answers.
  jobs.print(preview, `Serving HTTP on 0.0.0.0 port ${port} (http://0.0.0.0:${port}/) ...\n`)
  await until(() => rt.state.qiaoServices?.[preview.id] !== undefined, 'the server found')
  assert.deepEqual([rt.state.qiaoServices[preview.id].auto, rt.state.qiaoServices[preview.id].reason], [true, `listening on port ${port}`])
  assert.equal(rt.hasSubagents('b'), false, 'nothing waits on it')
  await until(() => sentTo(agents, 'b').some(([, message]) => /serves \(listening on port/.test(textOf(message.content))), 'the held work handed back')
  assert.match(rt.statusOf('b'), new RegExp(`left running, listening on port ${port}`))

  // A watcher says so.
  const watch = jobs.start('gc', 'npx tsc --watch')
  jobs.print(watch, '[10:01:02] Starting compilation in watch mode...\n[10:01:04] Found 0 errors. Watching for file changes.\n')
  await until(() => rt.state.qiaoServices?.[watch.id]?.reason === 'watching for changes', 'the watcher found')

  // A build that prints a URL on a port nobody listens on is still work.
  const build = jobs.start('gc', 'npm run build')
  jobs.print(build, 'fetching http://localhost:1/registry ...\nbuilding...\n')
  await delay(2000)
  assert.equal(rt.state.qiaoServices?.[build.id], undefined)
  assert.equal(rt.hasSubagents('gc'), true)
})

// Bot spec §26.9: what the host saw, handed to the Bots instead of left to their guess.
test('a stop says which background jobs it ended, how long they ran and how much they printed', async (t) => {
  const { rt, tool, stop, jobs } = await start()
  t.after(stop)
  const loop = jobs.start('gb', 'for i in $(seq 1 60); do node --test; sleep 5; done')
  loop.startedAt = Date.now() - 31_000
  jobs.print(loop, 'round 1 ok\nround 2 ok\n\n')
  const said = await tool('drop_queued', { bot: '阿岚', stop: true }, 'a')
  assert.match(said, /Background jobs stopped: 阿岚: for i in \$\(seq 1 60\); do node --test; sleep 5; done \(had run 31 s, printed 2 lines\)\. Say what ran only from these facts\./)
  assert.equal(loop.status, 'killed')
  assert.equal(rt.qiaoStoppedJobsText(Date.now() + 1), '', 'only what this stop ended')
})

// Bot spec §30 (2026-11-08): 小满's full test run hung 14 minutes after its last line; the
// page said only "running in the background" and the Main Bot found out with `ps`.
test('the page lists a Bot\'s jobs with run time, quiet time and last lines, and stops one of them', async (t) => {
  const { stop, jobs, rt } = await start()
  t.after(stop)
  const own = jobs.start('b', 'npm test')
  jobs.print(own, '\x1b[32m✔\x1b[0m one\n✔ two\r\n')
  const seat = jobs.start('gb', 'bash scripts/dsh-compat.sh')
  const list = rt.qiaoBotJobs('b')
  assert.deepEqual(list.map(job => [job.label, job.roomName ?? null]), [['npm test', null], ['bash scripts/dsh-compat.sh', '竞品群']])
  assert.deepEqual(list[0].tail, ['✔ one', '✔ two'], 'colour codes and blank lines go')
  assert.ok(list[0].quietMs < 1000 && list[1].tail.length === 0)
  assert.deepEqual(list.map(job => job.printed), [true, false], 'one that has printed nothing is not shown as just printed')
  assert.equal(rt.qiaoStopJob('b', seat.id), true)
  assert.equal(seat.status, 'killed')
  assert.equal(own.status, 'running', 'the other job runs on')
  assert.equal(rt.qiaoStopJob('c', own.id), false, 'only the Bot\'s own jobs')
  assert.match(rt.qiaoStoppedJobsText(0), /阿岚: bash scripts\/dsh-compat\.sh \(had run 1 s, printed 0 lines\)/)
})

test('a job quiet for ten minutes is marked on the page and to other Bots, until it prints again', async (t) => {
  const { stop, jobs, rt } = await start()
  t.after(stop)
  const job = jobs.start('gb', 'bash scripts/dsh-compat.sh')
  job.startedAt = Date.now() - 17 * 60_000
  assert.equal(rt.roomWorkView().r1.find(entry => entry.botId === 'b').quietMin, 17)
  assert.equal(rt.workView().b.quietMin, 17)
  assert.match(rt.statusOf('b'), /bash scripts\/dsh-compat\.sh \(17 min so far, no output for 17 min\)/)
  assert.equal(rt.qiaoJobQuietMs(job.id, 'gb') >= 17 * 60_000, true)
  jobs.print(job, 'ℹ tests 39\n')
  assert.equal(rt.workView().b.quietMin, undefined)
  assert.doesNotMatch(rt.statusOf('b'), /no output/)
  assert.equal(rt.qiaoJobQuietMs(job.id, 'gb'), undefined)
})

// 2026-11-08: 小满 ran `bash scripts/dsh-compat.sh > /tmp/compat.log 2>&1` in the
// background; the page said "no output yet" to the end and would have called it stuck.
test('the file a command sends its output to is where the page reads it', () => {
  const { redirectTarget } = background
  assert.equal(redirectTarget('cd /w/qiao && bash scripts/dsh-compat.sh > /tmp/c.log 2>&1'), '/tmp/c.log')
  assert.equal(redirectTarget('npm test >> "/tmp/a b.log"'), '/tmp/a b.log')
  assert.equal(redirectTarget('go test ./... &>/tmp/go.log'), '/tmp/go.log')
  assert.equal(redirectTarget('make 2>/tmp/err.log >/tmp/out.log'), '/tmp/out.log', 'stdout before stderr')
  assert.equal(redirectTarget('make 2>/tmp/err.log'), '/tmp/err.log')
  assert.equal(redirectTarget('cd /w/qiao && npm test > logs/t.log'), '/w/qiao/logs/t.log')
  assert.equal(redirectTarget('npm test > logs/t.log'), undefined, 'relative without a cd')
  assert.equal(redirectTarget('npm test > /dev/null 2>&1'), undefined)
  assert.equal(redirectTarget('echo hi >&2; npm test'), undefined)
  assert.equal(redirectTarget('npm test > $LOG'), undefined)
  assert.equal(redirectTarget('[ 3 -gt 2 ] && npm test'), undefined)
  assert.equal(redirectTarget('npm test | tee /tmp/x'), undefined)
})

test('a job writing to a file shows that file\'s last lines and is quiet by its change time', async (t) => {
  const { stop, jobs, rt } = await start()
  t.after(stop)
  const dir = mkdtempSync(join(tmpdir(), 'qiao-job-file-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'compat.log')
  writeFileSync(log, 'old run\n')
  utimesSync(log, new Date(Date.now() - 60 * 60_000), new Date(Date.now() - 60 * 60_000))
  const job = jobs.start('b', `bash scripts/dsh-compat.sh > ${log} 2>&1`)
  let [entry] = rt.qiaoBotJobs('b')
  assert.deepEqual([entry.tail, entry.printed, entry.file], [[], false, log], 'a file from an earlier run is not this job\'s output')
  writeFileSync(log, `${'x'.repeat(9000)}\n== qiao-bot\n\x1b[32m✔\x1b[0m 935 pass\n\nall checks passed\n`)
  ;[entry] = rt.qiaoBotJobs('b')
  assert.deepEqual(entry.tail, ['== qiao-bot', '✔ 935 pass', 'all checks passed'], 'its last lines, the cut first line dropped')
  assert.equal(entry.printed, true)
  assert.ok(entry.quietMs < 5000)
  job.startedAt = Date.now() - 30 * 60_000
  utimesSync(log, new Date(Date.now() - 12 * 60_000), new Date(Date.now() - 12 * 60_000))
  assert.equal(rt.workView().b.quietMin, 12, 'quiet since the file last changed, not since the start')
})

test('an assistant starts watching only after the local user taps Start on the host card', async (t) => {
  const { rt, stop, jobs } = await start()
  t.after(stop)
  const api = globalThis[Symbol.for('qiao.bot')]
  const text = { zh: '要盯着「示例应用」的「购物清单」窗口，最长 1 小时。', en: 'Watch the "购物清单" window of Sample App for up to 1 h.' }
  const cards = []
  let reply = 'allowed-once'
  rt.askUserApproval = async request => { cards.push(request); return reply }
  // 群里的席位、不是助理的会话都不出卡。
  assert.deepEqual(await api.confirmWatch({ sessionId: 'gb', text }), { answer: 'unavailable' })
  assert.deepEqual(await api.confirmWatch({ sessionId: 'nobody', text }), { answer: 'unavailable' })
  assert.equal(cards.length, 0)
  // 「不用了」、没人点、停下了：都不开始，也不留下可以用的确认。
  for (const outcome of ['rejected', 'cancelled']) {
    reply = outcome
    assert.deepEqual(await api.confirmWatch({ sessionId: 'b', text }), { answer: 'declined' })
  }
  const job = jobs.start('b', 'desktop · 盯着')
  job.kind = 'desktop'
  assert.equal(api.bindWatchJob({ sessionId: 'b', jobId: job.id }), false, 'no Start, no monitor')
  // 点了「开始」：卡上是宿主写的那句，按钮由 watch 这类卡决定；这张卡发一个 token，只起一个监听。
  reply = 'allowed-once'
  const started = await api.confirmWatch({ sessionId: 'b', text })
  assert.equal(started.answer, 'started')
  assert.equal(typeof started.token, 'string')
  const card = cards.at(-1)
  assert.equal(card.qiaoOutward.kind, 'watch')
  assert.equal(card.displayReason.zh, text.zh)
  assert.equal(card.agent.session.id, 'b')
  assert.equal(api.bindWatchJob({ sessionId: 'b', jobId: job.id }), false, 'no token, no monitor')
  assert.equal(api.bindWatchJob({ sessionId: 'b', jobId: job.id, token: 'guess' }), false, 'a made-up token is not a card')
  assert.equal(api.bindWatchJob({ sessionId: 'a', jobId: job.id, token: started.token }), false, 'another chat cannot use the pass')
  assert.equal(api.bindWatchJob({ sessionId: 'b', jobId: job.id, token: started.token }), true)
  assert.equal(api.bindWatchJob({ sessionId: 'b', jobId: job.id, token: started.token }), false)
  const other = jobs.start('b', 'desktop · 盯着')
  other.kind = 'desktop'
  assert.equal(api.bindWatchJob({ sessionId: 'b', jobId: other.id, token: started.token }), false, 'one Start starts one monitor')
})

test('two cards in one chat: each Start belongs to its own card', async (t) => {
  const { rt, stop, jobs } = await start()
  t.after(stop)
  const api = globalThis[Symbol.for('qiao.bot')]
  rt.askUserApproval = async () => 'allowed-once'
  const text = { zh: '要盯着「示例应用」的窗口。' }
  const first = await api.confirmWatch({ sessionId: 'b', text })
  const second = await api.confirmWatch({ sessionId: 'b', text })
  assert.notEqual(first.token, second.token)
  const a = jobs.start('b', 'desktop · 盯着')
  a.kind = 'desktop'
  const b = jobs.start('b', 'desktop · 盯着')
  b.kind = 'desktop'
  // 第二张卡的「开始」不会被第一张卡的监听用掉。
  assert.equal(api.bindWatchJob({ sessionId: 'b', jobId: a.id, token: first.token }), true)
  assert.equal(api.bindWatchJob({ sessionId: 'b', jobId: b.id, token: first.token }), false)
  assert.equal(api.bindWatchJob({ sessionId: 'b', jobId: b.id, token: second.token }), true)
})

test('the watch card is the host card: no always-allow, and a colleague in a group cannot answer it', async (t) => {
  const { rt, stop } = await start()
  t.after(stop)
  const api = globalThis[Symbol.for('qiao.bot')]
  const asking = api.confirmWatch({ sessionId: 'b', text: { zh: '要盯着「示例应用」的窗口，最长 1 小时。' } })
  await delay(0)
  const [entry] = rt.approvalsView().filter(item => item.outward?.kind === 'watch')
  assert.ok(entry, 'the card is out in the assistant chat')
  assert.equal(entry.roomId, undefined)
  assert.equal(entry.always, undefined)
  await assert.rejects(rt.allowAlways(entry.id))
  rt.answerApproval(entry.id, 'allow')
  assert.equal((await asking).answer, 'started')
})

test('a trusted watch job does not hold replies or cause a quiet nudge and is stopped on session rotation', async (t) => {
  const { rt, stop, jobs, agents } = await start()
  t.after(stop)
  const api = globalThis[Symbol.for('qiao.bot')]
  rt.askUserApproval = async () => 'allowed-once'
  const watch = jobs.start('b', 'label cannot grant service status')
  watch.startedAt -= 3600000
  const { answer, token } = await api.confirmWatch({ sessionId: 'b', text: { zh: '要盯着「示例应用」的窗口。' } })
  assert.equal(answer, 'started')
  const input = { sessionId: 'b', jobId: watch.id, token }
  assert.equal(api.bindWatchJob(input), false, 'a normal shell job cannot be claimed')
  watch.kind = 'desktop'
  assert.equal(api.bindWatchJob({ ...input, sessionId: 'a' }), false)
  assert.equal(api.bindWatchJob(input), true)
  assert.equal(api.bindWatchJob(input), false)
  assert.equal(rt.qiaoHasJobs('b'), false)
  assert.equal(rt.qiaoHoldForJobs('b', { kind: 'request' }), false)
  assert.equal(rt.qiaoBotJobs('b')[0].service, true)
  assert.equal(rt.qiaoStopJob('a', watch.id), false)
  assert.equal(rt.qiaoJobQuietMs(watch.id, 'b'), undefined)
  assert.equal(sentTo(agents, 'b').length, 0)
  const other = jobs.start('b', watch.label)
  other.kind = 'desktop'
  assert.equal(api.bindWatchJob({ ...input, jobId: other.id }), false, 'one Start cannot start another monitor')
  assert.deepEqual(rt.qiaoWorkJobs('b'), [other])
  rt.botOf('b').sessionId = 'b-next'
  rt.indexSessions()
  assert.equal(watch.status, 'killed')
  assert.equal(other.status, 'running')
})

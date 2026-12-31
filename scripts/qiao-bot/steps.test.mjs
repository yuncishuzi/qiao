// The steps of a task (Bot spec §38, qiao/steps.js): who was handed which part, in what
// order, how each goes, one step's detail, and stopping or redoing one step alone.
//
//   vendor/dsh/node --test scripts/qiao-bot/steps.test.mjs
import { PLUGIN } from './source.mjs'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { effortNear } from '../../internal/app/plugins/qiao-bot/src/host/memory.js'
import { GAP_MS, SHELF_DIR, clip, newestOf, partFor, targetOf, traceOf } from '../../internal/app/plugins/qiao-bot/qiao/steps.js'

const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)

const TEAM = {
  version: 1,
  mainBotIds: ['a'],
  bots: {
    a: { id: 'a', name: '小巧', role: '助理', sessionId: 'a', createdAt: 1 },
    b: { id: 'b', name: '阿岚', role: '调研', sessionId: 'b', createdAt: 2 },
    c: { id: 'c', name: '陆离', role: '幻灯片', sessionId: 'c', createdAt: 3 },
  },
  rooms: {
    r1: { id: 'r1', name: '竞品群', named: true, members: ['a', 'b', 'c'], admin: 'a', mode: 'admin', sessions: { a: 'ga', b: 'gb', c: 'gc' }, seq: 1, log: [{ who: 'User', text: '@阿岚 把上周三家竞品的价格变化整理成一张表', seq: 1 }] },
  },
  agents: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
  prefs: {},
  revision: 0,
}

async function start(config = {}, seed = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-steps-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify({ ...TEAM, ...seed }))
  const ctx = fakeContext()
  const logs = new Map()
  const agents = new Map()
  const agentOf = (sessionId) => {
    if (!agents.has(sessionId)) {
      const calls = []
      agents.set(sessionId, {
        session: { id: sessionId, seq: 1e9, requestHeader: () => undefined, append: (type, data) => calls.push(['append', { type, data }]) },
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
      page: async ({ address }) => ({ records: (logs.get(address.sessionId) ?? []).map(event => ({ event })), hasMore: false }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false, ...config })
  // Titles: what the model would say, and what it was asked.
  const titleAsks = []
  rt.botShot = async (bot, system, text, tag, budgets, options) => {
    titleAsks.push({ bot: bot.name, text, tag, ...(options?.think ? { think: options.think } : {}) })
    return '「竞品分析报告」。'
  }
  let seq = 0
  const emit = (id, type, data, time = Date.now()) => {
    const event = { type, seq: ++seq, time, data }
    logs.set(id, [...(logs.get(id) ?? []), event])
    for (const listener of ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener(agentOf(id).session, event)
    }
  }
  const tool = (name, args, sessionId) => ctx.registeredTools.get(name).execute(args, { agent: { id: sessionId, session: agentOf(sessionId).session } })
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  await tool('list_bots', {}, 'a')
  return { rt, ctx, agents, emit, tool, stop, titleAsks, home }
}

const sentTo = (agents, id) => (agents.get(id)?.calls ?? []).filter(([kind]) => kind === 'followup' || kind === 'steer')
async function until(check, what) {
  for (let count = 0; count < 200; count += 1) {
    if (check()) return
    await delay(5)
  }
  assert.fail(`${what} did not happen within 1 s`)
}
const take = (agents, emit, id) => {
  const [, message] = sentTo(agents, id).at(-1)
  emit(id, 'user/message', { content: message.content, source: message.source })
  return message
}
const userSays = (emit, id, text, turn = 1, kind = 'user') => {
  emit(id, 'user/message', { content: [{ type: 'text', text }], source: { kind } })
  emit(id, 'turn/start', { turn })
}
const says = (emit, id, text) => emit(id, 'assistant/message', { message: { content: [{ type: 'text', text }] } })
const ends = (emit, id, turn = 1) => emit(id, 'turn/end', { turn, reason: { kind: 'completed' } })
const open = (rt, now) => rt.qiaoBoardView(now).filter(item => item.done !== true)
const row = (item, name) => item.members.find(member => member.name === name)

const stepsOf = (rt, kind = 'request') => open(rt).find(item => item.kind === kind)?.steps ?? []
const stepOf = (rt, name, kind) => stepsOf(rt, kind).find(step => step.name === name && step.lead !== true)

test('a finished task is reviewed once and kept, and its whole log exports as one ZIP', async (t) => {
  const { rt, agents, emit, tool, stop, titleAsks } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  ends(emit, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  emit('b', 'tool/call', { name: 'web_search', callId: 's1', arguments: '{"query":"竞品 A"}' })
  emit('b', 'tool/result', { callId: 's1', message: { isError: true, content: [{ type: 'text', text: 'timeout' }] } })
  says(emit, 'b', '整理好了。')
  ends(emit, 'b')
  await until(() => sentTo(agents, 'a').length >= 1, 'the answer')
  const id = open(rt)[0].id
  await rt.qiaoStopTask(id)
  const before = titleAsks.length
  const review = await rt.qiaoTaskReview(id)
  assert.equal(review.text, '「竞品分析报告」。')
  const asked = titleAsks.slice(before).find(ask => ask.tag.kind === 'review')
  assert.ok(asked, 'the lead Bot\'s model reviews it')
  assert.equal(asked.think, 'high', 'thought through, not at the least effort')
  assert.match(asked.text, /### Step 2: 阿岚/)
  assert.match(asked.text, /\[The team now\]\n#### 小巧 \(lead\)\n- role: 助理/, 'the team as it is now comes first')
  assert.match(asked.text, /#### 阿岚\n- role: 调研; model: \(team default\)\n- instructions: \(none\)/)
  assert.match(asked.text, /failed calls: web_search 竞品 A \(timeout\)/)
  assert.deepEqual(await rt.qiaoTaskReview(id), review, 'kept: not asked again')
  assert.equal(titleAsks.filter(ask => ask.tag.kind === 'review').length, 1, 'once')
  assert.equal(rt.qiaoBoardView().find(item => item.id === id).reviewed, true)
  // Written as it streams: while the model writes, the review says what it has so far.
  const shot = rt.botShot
  let release
  rt.botShot = async (bot, system, text, tag, budgets, options) => {
    options?.onText?.('## 总结\n做')
    await new Promise(resolve => { release = resolve })
    return shot(bot, system, text, tag, budgets, options)
  }
  const writing = rt.qiaoTaskReview(id, { say: '先看看' })
  await until(() => rt.qiaoTaskReviewOf(id)?.drafting !== undefined, 'the draft')
  assert.deepEqual(rt.qiaoTaskReviewOf(id).drafting, { text: '## 总结\n做', say: '先看看' })
  await assert.rejects(rt.qiaoTaskReview(id, { say: '再来' }), /being reviewed already/)
  release()
  await writing
  assert.equal(rt.qiaoTaskReviewOf(id).drafting, undefined)
  rt.botShot = shot
  await rt.qiaoTaskReview(id, { again: true })
  // Talked over: rewritten with what the user said, which is kept.
  const revised = await rt.qiaoTaskReview(id, { say: '不要换模型，只改职责说明' })
  assert.deepEqual(revised.talk.map(entry => entry.text), ['不要换模型，只改职责说明'])
  assert.deepEqual(revised.thread.map(entry => [entry.who, entry.text]), [['bot', '「竞品分析报告」。'], ['user', '不要换模型，只改职责说明'], ['bot', '「竞品分析报告」。']], 'kept as a talk, oldest first')
  const rewrite = titleAsks.filter(ask => ask.tag.kind === 'review').at(-1).text
  assert.match(rewrite, /\[The review as it stands\]\n「竞品分析报告」。/)
  assert.match(rewrite, /- 不要换模型，只改职责说明$/)
  const fresh = await rt.qiaoTaskReview(id, { again: true })
  assert.deepEqual([fresh.talk, fresh.thread.length], [undefined, 1], 'reviewed again from scratch')
  const { zip } = await rt.qiaoTaskZip(id)
  const text = Buffer.from(zip).toString('latin1')
  for (const name of ['task.json', 'steps/01-', 'steps/02-', '.events.jsonl', 'review.md', 'README.md']) assert.ok(text.includes(name), name)
})

test('a call that should think asks for the level nearest below what it wants', () => {
  const efforts = ids => ids.map(id => ({ id }))
  assert.equal(effortNear(efforts(['off', 'low', 'medium', 'high', 'max'])), 'high')
  assert.equal(effortNear(efforts(['off', 'low', 'medium'])), 'medium', 'none that high: the nearest below')
  assert.equal(effortNear(efforts(['auto', 'high', 'max']), 'medium'), 'high', 'nothing at or below: the least it has')
  assert.equal(effortNear([]), undefined)
})

test('a chat answered at once costs no naming call; a step is named once its task is on the board', async (t) => {
  const { rt, emit, stop, titleAsks } = await start()
  t.after(stop)
  userSays(emit, 'b', '你好')
  says(emit, 'b', '你好！')
  ends(emit, 'b')
  await delay(10)
  assert.equal(titleAsks.length, 0, 'no model call for a short chat')
  userSays(emit, 'b', '把上周三家竞品的价格变化整理成一张表', 2)
  emit('b', 'tool/call', { name: 'bash', callId: 'c1', arguments: '{"command":"ls"}' })
  await delay(10)
  assert.equal(titleAsks.length, 0, 'not before anything asks for the board')
  open(rt)
  await until(() => titleAsks.length >= 2, 'the task title and the step name')
})

test('the newest of some steps are those none of the others came after', () => {
  const after = { a: [], b: [], c: ['a', 'b'], d: ['c'] }
  assert.deepEqual(newestOf(['a', 'b'], id => after[id]), ['a', 'b'])
  assert.deepEqual(newestOf(['a', 'b', 'c'], id => after[id]), ['c'])
  assert.deepEqual(newestOf(['a', 'd'], id => after[id]), ['d'])
})

test('text cut for the page ends in an ellipsis', () => {
  assert.equal(clip('短的', 10), '短的')
  assert.equal(clip('一二三四五六七八九十十一', 6), '一二三四五…')
  assert.equal(clip('😀😀😀😀', 3).endsWith('…'), true)
  assert.equal(targetOf({ query: 'x'.repeat(200) }).length, 80)
  assert.ok(targetOf({ query: 'x'.repeat(200) }).endsWith('…'))
})

test('a message that calls several members is cut to each one\'s part', () => {
  const post = 'alex 要做个小测试。第一步（同时做）：@若溪 查 flomo 和 Notion 个人版的价格，列成表；@阿澈 在终端运行 sleep 200，跑完告诉我。第二步：两份都回来后 @文文 写成文件。'
  const team = ['若溪', '阿澈', '文文']
  assert.equal(partFor(post, '若溪', team.filter(n => n !== '若溪')), '@若溪 查 flomo 和 Notion 个人版的价格，列成表')
  assert.equal(partFor(post, '阿澈', team.filter(n => n !== '阿澈')), '@阿澈 在终端运行 sleep 200，跑完告诉我。第二步：两份都回来后')
  assert.equal(partFor(post, '文文', team.filter(n => n !== '文文')), '@文文 写成文件')
  assert.equal(partFor('帮我查一下价格', '若溪', team), '帮我查一下价格', 'not called by name: the whole message')
})

test('a call is named by what it acts on', () => {
  assert.equal(targetOf('{"file_path":"/tmp/报告/定价对比.md"}'), '定价对比.md')
  assert.equal(targetOf('{"url":"https://example.com/pricing?a=1"}'), 'example.com')
  assert.equal(targetOf({ command: 'npm   test' }), 'npm test')
  assert.equal(targetOf('not json'), '')
})

test('an open step says where it is stuck: repeated failures, the same call again and again, a long pause', async (t) => {
  const { rt, emit, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  const t0 = Date.now() - 20 * 60_000
  emit('b', 'user/message', { content: [{ type: 'text', text: '查一下竞品 A 的价格' }], source: { kind: 'user' } }, t0)
  emit('b', 'turn/start', { turn: 1 }, t0 + 10)
  emit('b', 'tool/call', { name: 'bash', callId: 'go', arguments: '{"command":"ls"}' }, t0 + 20)
  emit('b', 'tool/result', { callId: 'go', message: {} }, t0 + 30)
  for (let i = 0; i < 4; i += 1) {
    emit('b', 'tool/call', { name: 'browser_open', callId: `o${i}`, arguments: '{"url":"https://a.example.com/p"}' }, t0 + 60_000 * (i + 1))
    emit('b', 'tool/result', { callId: `o${i}`, message: i < 2 ? {} : { isError: true, content: [{ type: 'text', text: 'net::ERR_TIMED_OUT' }] } }, t0 + 60_000 * (i + 1) + 1000)
  }
  emit('b', 'deliverables/presented', { files: [{ path: '/tmp/价格.md' }] }, t0 + 5 * 60_000)
  const [item] = open(rt)
  const detail = await rt.qiaoStepDetail(item.id, 'solo')
  assert.deepEqual(detail.stuck.map(entry => entry.kind), ['errors', 'repeat', 'quiet'])
  assert.deepEqual([detail.stuck[0].tool, detail.stuck[0].target, detail.stuck[0].n, detail.stuck[0].error], ['browser_open', 'a.example.com', 2, 'net::ERR_TIMED_OUT'])
  assert.equal(detail.stuck[1].n, 4)
  assert.deepEqual(detail.outFiles.map(file => [file.name, file.sessionId]), [['价格.md', 'b']], 'the files it handed over')
  // Answered: nothing holds it up any more.
  emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await delay(5)
})

test('the detail lists what a Bot said and called, with the long pauses', () => {
  const t0 = 1_000_000
  const events = [
    { type: 'turn/start', time: t0, data: { turn: 1 } },
    { type: 'assistant/message', time: t0 + 1000, data: { message: { content: [{ type: 'text', text: '我先把定价表整理出来' }] } } },
    { type: 'tool/call', time: t0 + 2000, data: { name: 'read', callId: 'c1', arguments: '{"path":"/x/定价对比.md"}' } },
    { type: 'tool/result', time: t0 + 4000, data: { callId: 'c1', message: {} } },
    { type: 'tool/call', time: t0 + 4000 + GAP_MS + 60_000, data: { name: 'browser_open', callId: 'c2', arguments: '{"url":"https://a.example/pricing"}' } },
    { type: 'tool/result', time: t0 + 4000 + GAP_MS + 100_000, data: { callId: 'c2', message: { isError: true } } },
  ]
  const now = t0 + 4000 + GAP_MS + 100_000 + GAP_MS * 2
  const trace = traceOf(events, { running: true, now })
  assert.deepEqual(trace.rows.map(row => [row.k, row.tool ?? row.text ?? '', row.ms]), [
    ['say', '我先把定价表整理出来', undefined],
    ['tool', 'read', 2000],
    ['gap', '', GAP_MS + 60_000],
    ['tool', 'browser_open', 40_000],
    ['gap', '', GAP_MS * 2],
  ])
  assert.equal(trace.rows[1].target, '定价对比.md')
  assert.equal(trace.rows[3].err, true)
  assert.equal(trace.rows[4].open, true, 'the pause that still lasts')
  assert.deepEqual([trace.tools, trace.toolMs, trace.quietMs], [2, 42_000, GAP_MS * 3 + 60_000])
  // Over: nothing is open at the end.
  assert.equal(traceOf(events).rows.length, 4)
})

test('work handed out together stands side by side; work handed on later comes out of the lead\'s round that read what was back', async (t) => {
  const { rt, agents, emit, tool, stop, titleAsks } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析，下周一之前给我')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料，价格、功能、口碑各一段' }, 'a')
  let steps = stepsOf(rt)
  assert.deepEqual(steps.map(step => [step.kind, step.name, step.state, step.after]), [
    ['lead', '小巧', 'working', []],
    ['work', '阿岚', 'queued', ['lead']],
    ['report', '小巧', 'waiting', [steps[1].id]],
  ])
  assert.equal(steps[1].part, '整理三家竞品的资料，价格、功能、口碑各一段')
  // Its node says what it is responsible for: a short name the model gives, once.
  await until(() => stepsOf(rt)[1].duty !== undefined, 'the step name')
  assert.equal(stepsOf(rt)[1].duty, '竞品分析报告')
  assert.ok(titleAsks.some(ask => ask.text === 'Member: 阿岚\nMessage it was handed:\n整理三家竞品的资料，价格、功能、口碑各一段'), 'named from what it was asked, knowing whose part it is')
  says(emit, 'a', '交给阿岚了。')
  ends(emit, 'a')
  assert.equal(stepsOf(rt)[0].state, 'done')

  // 阿岚 works: its step says so and counts its calls.
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  emit('b', 'tool/call', { name: 'web_search', callId: 's1', arguments: '{"query":"竞品 A 定价"}' })
  emit('b', 'tool/result', { callId: 's1', message: {} })
  emit('b', 'tool/call', { name: 'read', callId: 'r1', arguments: '{"path":"/x/定价对比.md"}' })
  assert.deepEqual(stepOf(rt, '阿岚').doing, { tool: 'read', target: '定价对比.md' }, 'what it does now, for its node')
  emit('b', 'tool/result', { callId: 'r1', message: {} })
  assert.deepEqual([stepOf(rt, '阿岚').state, stepOf(rt, '阿岚').tools], ['working', 2])
  says(emit, 'b', '三家都查到了，C 家上个月刚涨过价。')
  ends(emit, 'b')
  await until(() => sentTo(agents, 'a').length >= 1, 'the answer')
  const first = stepOf(rt, '阿岚')
  assert.equal(first.state, 'done')
  assert.ok(first.endedAt >= first.startedAt)

  // 小巧 reads the answer and hands the next part on: that turn is a node of its own, after
  // what it read, and the new part comes out of it.
  emit('a', 'turn/start', { turn: 2 })
  take(agents, emit, 'a')
  await tool('message_bot', { to: '陆离', message: '按调研结果做成 PPT' }, 'a')
  steps = stepsOf(rt)
  assert.deepEqual(steps.map(step => [step.kind, step.name, step.state]), [['lead', '小巧', 'done'], ['work', '阿岚', 'done'], ['relay', '小巧', 'working'], ['work', '陆离', 'queued'], ['report', '小巧', 'waiting']])
  assert.deepEqual([steps[2].after, steps[2].reads], [[first.id], 1])
  assert.deepEqual(steps[3].after, [steps[2].id])
  assert.deepEqual(steps[4].after, [steps[3].id], 'the report waits for the newest step only')

  // The detail of a step: what it was handed, what it did, what it handed back.
  const item = open(rt)[0]
  const detail = await rt.qiaoStepDetail(item.id, first.id)
  assert.equal(detail.ask, '整理三家竞品的资料，价格、功能、口碑各一段')
  assert.equal(detail.from, '小巧')
  assert.deepEqual(detail.rows.map(row => [row.k, row.tool ?? row.text]), [['tool', 'web_search'], ['tool', 'read'], ['say', '三家都查到了，C 家上个月刚涨过价。']])
  assert.equal(detail.rows[0].target, '竞品 A 定价')
  assert.match(detail.result, /三家都查到了/)
  assert.equal(detail.stats.tools, 2)
  await assert.rejects(rt.qiaoStepDetail(item.id, 'nothing'), /not kept/)
})

test('work handed to a group as a whole is a node named by the group, with the post and a state of its own', async (t) => {
  const { rt, agents, emit, tool, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  ends(emit, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  // 阿岚 asks the group and waits for its answer (11-30: the node was blank, 「排队中」).
  const said = await tool('post_to_group', { group: '竞品群', message: '@陆离 按这张表做一页 PPT', report_back: true }, 'b')
  assert.doesNotMatch(String(said), /Not posted|Could not/)
  const node = stepsOf(rt).find(step => step.kind === 'work' && step.roomId === 'r1' && step.botId === undefined)
  assert.ok(node, 'the group\'s node')
  assert.deepEqual([node.name, node.part, node.state], ['竞品群', '@陆离 按这张表做一页 PPT', 'waiting'])
})

test('work held for another step waits for it, but comes out of the lead\'s turn', async (t) => {
  const { rt, emit, tool, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析，要有 PPT')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  await tool('message_bot', { to: '陆离', message: '按调研结果做成 PPT', after: '阿岚' }, 'a')
  const steps = stepsOf(rt)
  assert.deepEqual([steps[2].name, steps[2].state, steps[2].after, steps[2].waits], ['陆离', 'after', ['lead'], [steps[1].id]])
  assert.deepEqual(steps[3].after, [steps[1].id, steps[2].id])
})

test('two rounds of work: the lead\'s round reads what was back, what it did not read goes to the report', async (t) => {
  const { rt, agents, emit, tool, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  const answer = (id, turn, text) => {
    emit(id, 'turn/start', { turn })
    take(agents, emit, id)
    says(emit, id, text)
    ends(emit, id, turn)
  }
  userSays(emit, 'a', '做一份竞品分析，要有 PPT')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  await tool('message_bot', { to: '陆离', message: '先搭一个 PPT 的框架' }, 'a')
  ends(emit, 'a')
  // 阿岚 answers; 小巧 reads it and hands one more part on: that turn is a node of its own.
  answer('b', 1, '资料整理好了。')
  await until(() => sentTo(agents, 'a').length >= 1, 'the answer')
  emit('a', 'turn/start', { turn: 2 })
  take(agents, emit, 'a')
  await tool('message_bot', { to: '阿岚', message: '补一页三家的价格表' }, 'a')
  ends(emit, 'a', 2)
  let steps = stepsOf(rt)
  const [lead, research, slides, relay, table, report] = steps
  assert.deepEqual(steps.map(step => [step.kind, step.name]), [['lead', '小巧'], ['work', '阿岚'], ['work', '陆离'], ['relay', '小巧'], ['work', '阿岚'], ['report', '小巧']])
  assert.deepEqual([relay.after, relay.reads, relay.state], [[research.id], 1, 'done'])
  assert.deepEqual([research.after, slides.after, table.after], [['lead'], ['lead'], [relay.id]])
  assert.deepEqual(report.after, [slides.id, table.id], '陆离 was not read by the round: it goes straight to the report')
  assert.equal(lead.state, 'done')
  // 陆离 comes back and 小巧 only reads it, then the table and 小巧 reports: both turns are the
  // report, which has no node of its own before.
  answer('c', 1, 'PPT 框架好了。')
  await until(() => sentTo(agents, 'a').length >= 2, 'the second answer')
  emit('a', 'turn/start', { turn: 3 })
  take(agents, emit, 'a')
  assert.equal(stepsOf(rt).at(-1).state, 'working', 'the report is at work while 小巧 reads')
  says(emit, 'a', '收到，等价格表。')
  ends(emit, 'a', 3)
  assert.equal(stepsOf(rt).at(-1).state, 'waiting')
  answer('b', 2, '价格表好了。')
  await until(() => sentTo(agents, 'a').length >= 3, 'the third answer')
  emit('a', 'turn/start', { turn: 4 })
  take(agents, emit, 'a')
  says(emit, 'a', '都齐了，报告和 PPT 在这里。')
  ends(emit, 'a', 4)
  const item = rt.qiaoBoardView().find(entry => entry.kind === 'request')
  assert.deepEqual(item.steps.map(step => [step.kind, step.state]), [['lead', 'done'], ['work', 'done'], ['work', 'done'], ['relay', 'done'], ['work', 'done'], ['report', 'done']])
  const detail = await rt.qiaoStepDetail(item.id, 'report')
  assert.match(detail.result, /都齐了/)
  assert.deepEqual(detail.rows.filter(row => row.k === 'say').map(row => row.text), ['收到，等价格表。', '都齐了，报告和 PPT 在这里。'])
})

test('one step is stopped alone, and the Bot that waits for it is told', async (t) => {
  const { rt, agents, emit, tool, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析，要有 PPT')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  await tool('message_bot', { to: '陆离', message: '先搭一个 PPT 的框架' }, 'a')
  says(emit, 'a', '都交出去了。')
  ends(emit, 'a')
  emit('c', 'turn/start', { turn: 1 })
  take(agents, emit, 'c')
  const item = open(rt)[0]
  const step = stepOf(rt, '陆离')
  assert.equal(step.state, 'working')
  const result = await rt.qiaoStopStep(item.id, step.id, '不用做 PPT 了')
  assert.deepEqual(result.stopped, ['陆离'])
  assert.ok(agents.get('c').calls.some(([kind]) => kind === 'cancel'))
  assert.deepEqual([stepOf(rt, '陆离').state, stepOf(rt, '阿岚').state], ['stopped', 'queued'], 'the rest of the task goes on')
  await until(() => sentTo(agents, 'a').length >= 1, 'the note to 小巧')
  const [, note] = sentTo(agents, 'a').at(-1)
  assert.match(note.content[0].text, /The user stopped 陆离's part of this request on the task board \("先搭一个 PPT 的框架"\)/)
  assert.match(note.content[0].text, /The user's reason: 不用做 PPT 了/)
  await assert.rejects(rt.qiaoStopStep(item.id, step.id), /over already/)
})

test('a step is done again by the same Bot, with what it was handed', async (t) => {
  const { rt, agents, emit, tool, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析，要有 PPT')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  await tool('message_bot', { to: '陆离', message: '先搭一个 PPT 的框架' }, 'a')
  says(emit, 'a', '都交出去了。')
  ends(emit, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  const item = open(rt)[0]
  const old = stepOf(rt, '阿岚')
  const before = sentTo(agents, 'b').length
  const { id } = await rt.qiaoRedoStep(item.id, old.id)
  assert.ok(agents.get('b').calls.some(([kind]) => kind === 'cancel'), 'what it was doing stops')
  const steps = stepsOf(rt).filter(step => step.name === '阿岚')
  assert.deepEqual(steps.map(step => [step.id, step.state, step.redone, step.redoOf]), [[old.id, 'stopped', true, undefined], [id, 'queued', undefined, old.id]])
  assert.deepEqual(steps[1].after, old.after)
  assert.equal(sentTo(agents, 'b').length, before + 1)
  assert.match(sentTo(agents, 'b').at(-1)[1].content[0].text, /整理三家竞品的资料/)
  const [, told] = agents.get('a').calls.find(([kind]) => kind === 'inject')
  assert.match(told.content[0].text, /the user had 阿岚 do its part of ".*" again, and what it was doing was stopped/)
  // The report waits for the new step, not for the one that was done again.
  assert.ok(!stepsOf(rt).at(-1).after.includes(old.id))
  // With other words.
  const again = await rt.qiaoRedoStep(item.id, id, '整理三家竞品的资料，只要价格')
  assert.match(sentTo(agents, 'b').at(-1)[1].content[0].text, /只要价格/)
  assert.equal(stepsOf(rt).find(step => step.id === again.id).part, '整理三家竞品的资料，只要价格')
})

test('a Bot working alone is one step; handing work on makes it the lead of a request', async (t) => {
  const { rt, emit, tool, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析')
  emit('a', 'tool/call', { name: 'bash', callId: 'c1', arguments: '{"command":"ls"}' })
  let [item] = open(rt)
  assert.deepEqual(item.steps.map(step => [step.kind, step.name, step.state, step.tools]), [['solo', '小巧', 'working', 1]])
  // Said from the board into its own chat and logged there too: listed once.
  await rt.qiaoStepNote(item.id, 'solo', '先列大纲')
  emit('a', 'user/message', { content: [{ type: 'text', text: '先列大纲' }], source: { kind: 'user' } })
  const detail = await rt.qiaoStepDetail(item.id, 'solo')
  assert.deepEqual(detail.rows.map(row => [row.k, row.tool ?? row.text, row.running]), [['user', '做一份竞品分析', undefined], ['tool', 'bash', true], ['user', '先列大纲', undefined]], 'what the user wrote opens it')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  ;[item] = open(rt)
  assert.deepEqual(item.steps.map(step => [step.kind, step.tools]), [['lead', 1], ['work', undefined], ['report', undefined]])
  assert.equal(Object.keys(rt.state.qiaoSteps).length, 1, 'the steps of the task it was before are let go')
})

test('members at work in a group are steps; one called by another comes after it', async (t) => {
  const { rt, agents, emit, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  await rt.deliver({ toId: 'b', sessionId: 'gb', role: 'room', roomId: 'r1', text: '把上周三家竞品的价格变化整理成一张表' })
  emit('gb', 'turn/start', { turn: 1 })
  take(agents, emit, 'gb')
  let steps = stepsOf(rt, 'group')
  assert.deepEqual(steps.map(step => [step.kind, step.name, step.state, step.after]), [['group', '阿岚', 'working', []]])
  assert.equal(steps[0].part, '@阿岚 把上周三家竞品的价格变化整理成一张表', 'what the user wrote in the group')
  // 阿岚 calls 陆离, and goes on itself: 陆离's step comes after 阿岚's.
  rt.state.rooms.r1.log.push({ botId: 'b', who: '阿岚', text: '我先查着，@陆离 按这张表做一页 PPT', seq: 2 })
  await rt.deliver({ toId: 'c', sessionId: 'gc', role: 'room', roomId: 'r1', text: 'Members: the user, 小巧 (admin)… This round so far: 阿岚: 我先查着，@陆离 按这张表做一页 PPT', askedBy: 'b' })
  emit('gc', 'turn/start', { turn: 1 })
  take(agents, emit, 'gc')
  steps = stepsOf(rt, 'group')
  assert.deepEqual(steps.map(step => [step.name, step.state, step.after]), [['阿岚', 'working', []], ['陆离', 'working', [steps[0].id]]])
  assert.equal(steps[1].part, '@陆离 按这张表做一页 PPT', 'its own part of the line that called it, not the brief its Session was handed')
  const called = await rt.qiaoStepDetail(open(rt).find(entry => entry.kind === 'group').id, steps[1].id)
  assert.deepEqual([called.ask, called.from], ['@陆离 按这张表做一页 PPT', '阿岚'])
  says(emit, 'gb', '表整理好了。')
  ends(emit, 'gb')
  await delay(5)
  assert.equal(stepsOf(rt, 'group')[0].state, 'done')
  const item = open(rt).find(entry => entry.kind === 'group')
  const detail = await rt.qiaoStepDetail(item.id, steps[0].id)
  assert.match(detail.result, /表整理好了/)
  // What the user says to a step from the board shows in its record at once.
  await rt.qiaoStepNote(item.id, steps[1].id, '只做一页，不要动画')
  const noted = await rt.qiaoStepDetail(item.id, steps[1].id)
  assert.deepEqual(noted.rows.filter(row => row.k === 'user').map(row => row.text), ['只做一页，不要动画'])
  await assert.rejects(rt.qiaoStepNote(item.id, steps[1].id, '  '), /over already/)
  // Stopping one member's step there leaves the group's task.
  await rt.qiaoStopStep(item.id, steps[1].id)
  assert.ok(agents.get('gc').calls.some(([kind]) => kind === 'cancel'))
})

test('the steps of a finished task stay with it, all of them over', async (t) => {
  const { rt, agents, emit, tool, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  ends(emit, 'a')
  const item = open(rt)[0]
  await rt.qiaoStopTask(item.id)
  const done = rt.qiaoBoardView().find(entry => entry.id === item.id)
  assert.equal(done.done, true)
  assert.deepEqual(done.steps.map(step => [step.kind, step.state]), [['lead', 'done'], ['work', 'stopped'], ['report', 'stopped']])
  assert.ok(agents.size > 0)
})

test('a finished task keeps its flow for the week the board lists it, out of state.json', async (t) => {
  const { rt, emit, tool, stop, home } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  ends(emit, 'a')
  const item = open(rt)[0]
  await rt.qiaoStopTask(item.id)
  const closedAt = rt.qiaoBoardView().find(entry => entry.id === item.id).closedAt
  // Past the hours the live view carries steps: they leave state.json for a file of their own.
  const later = closedAt + 7 * 3600_000
  assert.equal(rt.qiaoBoardView(later).find(entry => entry.id === item.id)?.steps, undefined)
  assert.equal(rt.state.qiaoSteps[item.id], undefined, 'not in state.json any more')
  const file = join(home, SHELF_DIR, `${encodeURIComponent(item.id)}.json`)
  await until(() => existsSync(file), 'the shelf file')
  // The week's list (api/bot board-done) still has them, and a step's detail still opens.
  const kept = rt.qiaoBoardDoneView(later).find(entry => entry.id === item.id)
  assert.deepEqual(kept.steps.map(step => [step.kind, step.state]), [['lead', 'done'], ['work', 'stopped'], ['report', 'stopped']])
  const work = kept.steps.find(step => step.kind === 'work')
  assert.equal((await rt.qiaoStepDetail(item.id, work.id)).id, work.id)
  // Gone from the board after a week: the file goes too.
  rt.qiaoBoardView(closedAt + 8 * 24 * 3600_000)
  await until(() => !existsSync(file), 'the shelf file cleared')
})

test('without a page reading the board, the steps kept are capped as steps are added (oldest go first)', async (t) => {
  const old = Date.now() - 3 * 60 * 60 * 1000
  const seed = {}
  for (let i = 0; i < 205; i += 1) seed[`t-old${i}`] = [{ id: 'solo', kind: 'solo', botId: 'a', after: [], at: old + i, lastAt: old + i, spans: [], tools: 0 }]
  const { rt, emit, stop } = await start({ boardAfterMs: 0 }, { qiaoSteps: seed })
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析')
  const ids = Object.keys(rt.state.qiaoSteps)
  assert.equal(ids.length, 200, 'capped without anyone opening the page')
  assert.ok(!ids.includes('t-old0'), 'the oldest went first')
  assert.ok(ids.includes('t-old204'))
  assert.ok(ids.some(id => !id.startsWith('t-old')), 'the new task is kept')
})

test('a span left open by a restart ends at the step\'s last event', async (t) => {
  const at = Date.now() - 60_000
  const steps = { 't-x': [{ id: 'solo', kind: 'solo', botId: 'a', after: [], at, startedAt: at, lastAt: at + 5000, spans: [{ s: 'a', a: at }, { s: 'a', a: at + 1000, b: at + 2000 }], tools: 0 }] }
  const { rt, stop } = await start({ boardAfterMs: 0 }, { qiaoSteps: steps })
  t.after(stop)
  const [step] = rt.state.qiaoSteps['t-x']
  assert.deepEqual(step.spans.map(span => span.b), [at + 5000, at + 2000])
})

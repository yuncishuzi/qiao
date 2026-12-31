// The task board (Bot spec §34, qiao/board.js): what the team does for the user in one list.
//
//   vendor/dsh/node --test scripts/qiao-bot/board.test.mjs
import { PLUGIN } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { BOARD_AFTER_MS, CONTEXT_LINES, RESULT_SHOWN, TITLE_MAX, firstSentence, titleFrom, titleRequest } from '../../internal/app/plugins/qiao-bot/qiao/board.js'
import { LIVE_DONE_MS } from '../../internal/app/plugins/qiao-bot/qiao/flow.js'
import { DUTY_SYSTEM } from '../../internal/app/plugins/qiao-bot/qiao/steps.js'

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

async function start(config = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-board-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const ctx = fakeContext()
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
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false, ...config })
  // Titles: what the model would say, and what it was asked.
  const titleAsks = []
  rt.botShot = async (bot, system, text, tag) => {
    // Steps are named too (qiao/steps.js); those calls are not the task's title.
    if (system === DUTY_SYSTEM) return '查资料'
    titleAsks.push({ bot: bot.name, text, tag })
    return '「竞品分析报告」。'
  }
  let seq = 0
  const emit = (id, type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener(agentOf(id).session, { type, seq: ++seq, time: Date.now(), data })
    }
  }
  const tool = (name, args, sessionId) => ctx.registeredTools.get(name).execute(args, { agent: { id: sessionId, session: agentOf(sessionId).session } })
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  await tool('list_bots', {}, 'a')
  return { rt, ctx, agents, emit, tool, stop, titleAsks }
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
const LATER = () => Date.now() + BOARD_AFTER_MS + 1000
const open = (rt, now) => rt.qiaoBoardView(now).filter(item => item.done !== true)
const row = (item, name) => item.members.find(member => member.name === name)

test('a title call that fails is made once more a little later', async (t) => {
  const { rt, emit, stop, titleAsks } = await start({ boardAfterMs: 0, boardTitleRetryMs: 20 })
  t.after(stop)
  let calls = 0
  const shot = rt.botShot
  rt.botShot = async (...args) => {
    if (args[1] === DUTY_SYSTEM) return shot(...args)
    calls += 1
    if (calls === 1) throw new Error('model busy')
    return shot(...args)
  }
  userSays(emit, 'b', '把上周三家竞品的价格变化整理成一张表')
  open(rt)
  await until(() => calls === 1, 'the first call')
  await delay(40)
  open(rt)
  await until(() => open(rt)[0].title !== undefined, 'the title on the second try')
  assert.equal(open(rt)[0].title, '竞品分析报告')
  assert.equal(calls, 2)
  assert.ok(titleAsks.length >= 1)
})

test('a title is one short line without quotes', () => {
  assert.equal(titleFrom('「竞品分析报告」。'), '竞品分析报告')
  assert.equal(titleFrom('标题：发版 0.1.55\n其余的不要'), '发版 0.1.55')
  assert.equal(titleFrom('"Release notes for 0.1.55, both platforms"').length, TITLE_MAX)
  assert.equal(titleFrom('   \n'), '')
})

test('a request shows who is on which part, and takes a title once', async (t) => {
  const { rt, agents, emit, tool, stop, titleAsks } = await start()
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析，要有人挑刺，下周一之前给我')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料，价格、功能、口碑各一段' }, 'a')
  await tool('message_bot', { to: '陆离', message: '按调研结果做成 PPT', after: '阿岚' }, 'a')
  let [item] = open(rt)
  assert.equal(item.kind, 'request')
  assert.deepEqual(item.origin, { botId: 'a' })
  assert.equal(item.ask, '做一份竞品分析，要有人挑刺，下周一之前给我')
  assert.deepEqual(item.members.map(member => [member.name, member.state]), [['小巧', 'working'], ['阿岚', 'queued'], ['陆离', 'after']])
  assert.equal(item.members[0].lead, true)
  assert.equal(row(item, '阿岚').part, '整理三家竞品的资料，价格、功能、口碑各一段')
  assert.equal(row(item, '陆离').after, '阿岚')
  await until(() => open(rt)[0].title !== undefined, 'the title')
  assert.equal(open(rt)[0].title, '竞品分析报告')
  assert.equal(titleAsks.length, 1, 'asked once')
  assert.deepEqual([titleAsks[0].bot, titleAsks[0].tag.kind], ['小巧', 'title'])
  says(emit, 'a', '交给阿岚和陆离了。')
  ends(emit, 'a')
  assert.equal(row(open(rt)[0], '小巧').state, 'waiting')

  // 阿岚 answers: its row says so and keeps its part; the held message goes to 陆离.
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  assert.equal(row(open(rt)[0], '阿岚').state, 'working')
  says(emit, 'b', '资料整理好了。')
  ends(emit, 'b')
  await until(() => sentTo(agents, 'a').length >= 1, 'the answer')
  ;[item] = open(rt)
  assert.deepEqual([row(item, '阿岚').state, row(item, '阿岚').part], ['done', '整理三家竞品的资料，价格、功能、口碑各一段'])
  assert.equal(titleAsks.length, 1)

  // Stopped from the board: what is out is withdrawn, the request closes, 小巧 hears it.
  await until(() => sentTo(agents, 'c').length >= 1, 'the held message')
  emit('c', 'turn/start', { turn: 1 })
  take(agents, emit, 'c')
  const result = await rt.qiaoStopTask(item.id, '用户在任务板上停了这件事')
  assert.deepEqual(result.stopped, ['陆离'])
  assert.ok(agents.get('c').calls.some(([kind]) => kind === 'cancel'))
  assert.equal(open(rt).length, 0)
  const done = rt.qiaoBoardView().find(entry => entry.id === item.id)
  assert.deepEqual([done.done, done.title, done.stopped], [true, '竞品分析报告', true], 'among the finished it reads as stopped')
  const [, note] = agents.get('a').calls.find(([kind]) => kind === 'inject')
  assert.match(note.content[0].text, /The user stopped one task on the task board: "竞品分析报告"\. Stopped: 陆离\./)
})

test('a Bot working alone shows after the threshold, short answers never do', async (t) => {
  const { rt, emit, stop, titleAsks } = await start()
  t.after(stop)
  userSays(emit, 'b', '查一下竞品 A 的价格')
  assert.equal(open(rt).length, 0, 'not in the first 30 s')
  const [item] = open(rt, LATER())
  assert.deepEqual([item.kind, item.title, item.ask, item.origin.botId], ['solo', undefined, '查一下竞品 A 的价格', 'b'], 'what the user wrote is not the title, however short')
  assert.deepEqual(item.members.map(member => [member.name, member.state, member.lead]), [['阿岚', 'working', true]])
  await until(() => open(rt, LATER())[0].title !== undefined, 'the title')
  assert.equal(open(rt, LATER())[0].title, '竞品分析报告')
  assert.deepEqual(titleAsks.map(ask => ask.text), ['查一下竞品 A 的价格'], 'the model names it, once')
  says(emit, 'b', '199 元。')
  ends(emit, 'b')
  await delay(5)
  assert.equal(rt.qiaoBoardView(LATER()).length, 0, 'over before it would have shown: not among the finished either')
})

test('work that ran long enough stays among the finished, with its title', async (t) => {
  const { rt, emit, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'b', '把上周三家竞品的价格变化整理成一张表，再写两段结论', 1, 'schedule')
  const [item] = open(rt)
  assert.deepEqual([item.kind, item.origin.schedule], ['schedule', true])
  await until(() => open(rt)[0].title !== undefined, 'the title')
  ends(emit, 'b')
  await delay(5)
  const [done] = rt.qiaoBoardView()
  assert.deepEqual([done.id, done.done, done.title, done.kind], [item.id, true, '竞品分析报告', 'schedule'])
  assert.deepEqual(done.members.map(member => member.name), ['阿岚'])
  assert.ok(rt.state.qiaoBoardDone.length === 1)
})

test('a turn that hands work on is one task, not two', async (t) => {
  const { rt, emit, tool, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析，要有人挑刺，下周一之前给我')
  assert.equal(open(rt)[0].kind, 'solo')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  const items = open(rt)
  assert.deepEqual(items.map(item => item.kind), ['request'])
  ends(emit, 'a')
  await delay(5)
  assert.deepEqual(rt.qiaoBoardView().map(item => [item.kind, item.done === true]), [['request', false]])
})

test('work the user starts in a group is a task of that group', async (t) => {
  const { rt, agents, emit, stop } = await start()
  t.after(stop)
  emit('gb', 'turn/start', { turn: 1 })
  assert.equal(open(rt).length, 0)
  const [item] = open(rt, LATER())
  assert.deepEqual([item.kind, item.origin.roomId, item.ask], ['group', 'r1', '@阿岚 把上周三家竞品的价格变化整理成一张表'])
  assert.deepEqual(item.members.map(member => [member.name, member.state, member.roomId]), [['阿岚', 'working', 'r1']])
  await rt.qiaoStopTask(item.id)
  assert.ok(agents.get('gb').calls.some(([kind]) => kind === 'cancel'))
  await assert.rejects(rt.qiaoStopTask('nothing'), /over already/)
})

test('a Bot that acts shows at once, one that only looks things up waits', async (t) => {
  const { rt, emit, stop } = await start()
  t.after(stop)
  userSays(emit, 'b', '查一下竞品 A 的价格')
  for (const name of ['web_search', 'recall', 'read', 'todo_write']) emit('b', 'tool/call', { name, callId: name, arguments: '{}' })
  assert.equal(open(rt).length, 0, 'a search and a read are not yet work on a task')
  emit('b', 'tool/call', { name: 'bash', callId: 'c1', arguments: '{"command":"curl example.com"}' })
  const [item] = open(rt)
  assert.deepEqual([item.kind, item.ask, item.members[0].name], ['solo', '查一下竞品 A 的价格', '阿岚'], 'on the board with the first command')
  ends(emit, 'b')
  await delay(5)
  const [done] = rt.qiaoBoardView()
  assert.deepEqual([done.id, done.done], [item.id, true], 'it showed, so it stays among the finished')

  userSays(emit, 'c', '把这页改成深色', 1)
  emit('c', 'tool/ptc-dispatch-start', { name: 'edit' })
  assert.deepEqual(open(rt).map(entry => entry.members[0].name), ['陆离'], 'a call from a program counts too')
})

test('a group member that acts puts the group task on the board at once', async (t) => {
  const { rt, emit, stop } = await start()
  t.after(stop)
  emit('gb', 'turn/start', { turn: 1 })
  emit('gb', 'tool/call', { name: 'post_to_group', callId: 'p1', arguments: '{}' })
  assert.equal(open(rt).length, 0, 'talk in the group is not work yet')
  emit('gb', 'tool/call', { name: 'write', callId: 'w1', arguments: '{}' })
  assert.deepEqual(open(rt).map(item => [item.kind, item.origin.roomId]), [['group', 'r1']])
})

test('a card that waits for the user shows on the member row', async (t) => {
  const { rt, emit, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'b', '整理 11 月的用户反馈')
  rt.state.questions.b = { id: 'q1', question: '要读取 feedback 表里 11 月的 213 条记录，可以吗？' }
  const [item] = open(rt)
  assert.deepEqual([item.members[0].state, item.members[0].detail], ['waiting-user', '要读取 feedback 表里 11 月的 213 条记录，可以吗？'])
})

test('the model names a request with the lines of the chat before it', async (t) => {
  const { rt, emit, tool, stop, titleAsks } = await start()
  t.after(stop)
  assert.equal(titleRequest('查价格'), '查价格', 'alone when nothing was said before')

  // A first request and its answer, then one that only makes sense after them.
  userSays(emit, 'b', '把上周三家竞品的价格变化整理成一张表')
  says(emit, 'b', '表整理好了：A 降了 5%，B 没变，C 涨了 3%。')
  ends(emit, 'b')
  await delay(5)
  userSays(emit, 'b', '继续，把结论也写上', 2)
  open(rt, LATER())
  await until(() => titleAsks.length === 1, 'the title call')
  assert.equal(titleAsks[0].text, [
    '[Earlier in this chat, oldest first, only to show what the request refers to]',
    'User: 把上周三家竞品的价格变化整理成一张表',
    '阿岚: 表整理好了：A 降了 5%，B 没变，C 涨了 3%。',
    '',
    '[The request to name]',
    '继续，把结论也写上',
  ].join('\n'))
  ends(emit, 'b', 2)
  await delay(5)

  // A request that is handed on is read the same way; only the last lines are kept.
  for (let count = 0; count < CONTEXT_LINES + 2; count += 1) says(emit, 'a', `第 ${count + 1} 句`)
  userSays(emit, 'a', '按刚才说的做', 3)
  await tool('message_bot', { to: '阿岚', message: '按第二版报价重算' }, 'a')
  open(rt)
  await until(() => titleAsks.length === 2, 'the title call for the request')
  const lines = titleAsks[1].text.split('\n')
  assert.equal(lines.length, CONTEXT_LINES + 4)
  assert.deepEqual([lines[1], lines[CONTEXT_LINES], lines.at(-1)], ['小巧: 第 3 句', `小巧: 第 ${CONTEXT_LINES + 2} 句`, '按刚才说的做'])
})

test('work asked for in a group is named with what was said there before', async (t) => {
  const { rt, emit, stop, titleAsks } = await start()
  t.after(stop)
  const room = rt.state.rooms.r1
  room.log = [
    { seq: 1, who: 'User', text: '下周要给云栖报价' },
    { seq: 2, who: '阿岚', botId: 'b', text: '第二版报价单在共享文件夹里' },
    { seq: 3, who: 'User', text: '@阿岚 就按这个发' },
  ]
  room.seq = 3
  emit('gb', 'turn/start', { turn: 1 })
  open(rt, LATER())
  await until(() => titleAsks.length === 1, 'the title call')
  assert.equal(titleAsks[0].text, '[Earlier in this chat, oldest first, only to show what the request refers to]\nUser: 下周要给云栖报价\n阿岚: 第二版报价单在共享文件夹里\n\n[The request to name]\n@阿岚 就按这个发')
})

test('the first sentence of a report, without Markdown', () => {
  assert.equal(firstSentence('## 结论\n\n**0.1.72 可以发**：三端安装包都过了检查。更新说明还差一条。'), '0.1.72 可以发：三端安装包都过了检查。')
  assert.equal(firstSentence('- [清单](a.md) 已经整理好\n第二行'), '清单 已经整理好')
  assert.equal(firstSentence('Done with it. More later'), 'Done with it.')
  assert.equal(firstSentence('See e.g. the table. Next'), 'See e.g. the table.')
  assert.equal([...firstSentence('长'.repeat(300))].length, RESULT_SHOWN)
  assert.equal(firstSentence(''), '')
  // Review 2026-11-25: a short opening runs on; underscores in names stay; code and tables are skipped.
  assert.equal(firstSentence('好的！表做好了：只有 A 涨了价。其余没变。'), '好的！表做好了：只有 A 涨了价。')
  assert.equal(firstSentence('搞定!\n详情如下'), '搞定! 详情如下')
  assert.equal(firstSentence('存成了 竞品_价格_v2.xlsx，字段 user_profile 没动。'), '存成了 竞品_价格_v2.xlsx，字段 user_profile 没动。')
  assert.equal(firstSentence('```json\n{"a":1}\n```\n配置改好了。'), '配置改好了。')
  assert.equal(firstSentence('| 文件 | 说明 |\n|---|---|\n| a | b |\n表在上面，请过目。'), '表在上面，请过目。')
})

test('a finished task keeps the first sentence of its report, its files and where the report is', async (t) => {
  const { rt, emit, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'b', '把上周三家竞品的价格变化整理成一张表')
  emit('b', 'deliverables/presented', { files: [{ path: '/tmp/竞品价格.xlsx' }, { path: '/tmp/竞品价格.xlsx' }] })
  emit('c', 'deliverables/presented', { files: [{ path: '/tmp/别人的.pptx' }] })
  says(emit, 'b', '**表做好了**：三家里只有 A 涨了价。细节见附件。')
  ends(emit, 'b')
  await delay(5)
  const [done] = rt.qiaoBoardView()
  assert.equal(done.result, '表做好了：三家里只有 A 涨了价。')
  assert.deepEqual(done.files.map(file => [file.name, file.sessionId]), [['竞品价格.xlsx', 'b']], 'only what its own Session presented, once')
  assert.deepEqual(done.report, { botId: 'b', sessionId: 'b', turn: 1 })
  assert.equal(rt.qiaoBoardFile('b', '/tmp/竞品价格.xlsx'), true, 'the board may serve it before the chat is read')
  assert.equal(rt.qiaoBoardFile('b', '/etc/passwd'), false)
})

test('a finished task\'s files carry their size as handed over (phone done list shows it); a missing file has none', async (t) => {
  const { rt, emit, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  const dir = mkdtempSync(join(tmpdir(), 'board-size-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const made = join(dir, '报表.csv')
  writeFileSync(made, 'a,b\n1,2\n')
  userSays(emit, 'b', '做一张报表')
  emit('b', 'deliverables/presented', { files: [{ path: made }, { path: join(dir, '不在了.md') }] })
  says(emit, 'b', '报表做好了。')
  ends(emit, 'b')
  await delay(5)
  const [done] = rt.qiaoBoardView()
  assert.deepEqual(done.files.map(file => [file.name, file.size]), [['报表.csv', 8], ['不在了.md', undefined]])
})

test('files the host hands over after the report turn join the task', async (t) => {
  const { rt, emit, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'b', '做一份竞品价格表')
  says(emit, 'b', '表做好了，在附件里。')
  ends(emit, 'b')
  await delay(5)
  // qiao/turn-files.js appends this a moment after turn/end, for the turn that ended.
  emit('b', 'deliverables/presented', { turn: 1, callId: 'qiao-auto-present', files: [{ path: '/tmp/价格表.xlsx' }] })
  const [done] = rt.qiaoBoardView()
  assert.deepEqual(done.files.map(file => file.name), ['价格表.xlsx'])
  assert.equal(rt.qiaoBoardFile('b', '/tmp/价格表.xlsx'), true)
})

test('the report is the last turn: words from earlier turns are not its result', async (t) => {
  const { rt, emit, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'b', '整理竞品价格', 1)
  says(emit, 'b', '我先去看看 A 的官网。')
  ends(emit, 'b', 1)
  emit('b', 'turn/start', { turn: 2 })
  // The last turn only calls tools.
  ends(emit, 'b', 2)
  await delay(5)
  const [done] = rt.qiaoBoardView()
  assert.equal(done.done, true)
  assert.equal(done.result, undefined, 'nothing rather than words from the middle')
})

test('a stopped task shows no outcome', async (t) => {
  const { rt, emit, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  userSays(emit, 'b', '整理竞品价格')
  says(emit, 'b', '先看了 A 的官网。')
  const [item] = open(rt)
  await rt.qiaoStopTask(item.id)
  ends(emit, 'b')
  await delay(5)
  const [done] = rt.qiaoBoardView()
  assert.deepEqual([done.done, done.stopped, done.result, done.files], [true, true, undefined, undefined])
})

test('a group task takes what its lead wrote, not a thank-you after it', async (t) => {
  const { rt, emit, stop } = await start({ boardAfterMs: 0 })
  t.after(stop)
  const room = rt.roomOf('r1')
  emit('gb', 'turn/start', { turn: 1 })
  const [item] = open(rt)
  room.log.push({ who: '阿岚', botId: 'b', text: '表做好了：只有 A 涨价，B、C 没变。', seq: ++room.seq })
  room.log.push({ who: '小巧', botId: 'a', text: '汇总一下：A 涨了 8%，其余持平。', seq: ++room.seq })
  room.log.push({ who: '陆离', botId: 'c', text: '收到，辛苦了！', seq: ++room.seq })
  emit('gb', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await delay(5)
  const done = rt.qiaoBoardView().find(entry => entry.id === item.id)
  assert.equal(done.result, '汇总一下：A 涨了 8%，其余持平。', 'the group admin (小巧) is its lead')
  assert.deepEqual(done.report, { roomId: 'r1' })
})

test('the board keeps finished tasks for days; the live view only the last day and a half', async (t) => {
  const { rt, stop } = await start()
  t.after(stop)
  const now = Date.now()
  const entry = (id, ago) => ({ id, kind: 'solo', ask: id, origin: { botId: 'b' }, at: now - ago - 1000, closedAt: now - ago, members: [{ botId: 'b', name: '阿岚' }], result: `${id} 做完了。` })
  rt.state.qiaoBoardDone = [entry('today', 60_000), { ...entry('days', 3 * 24 * 3600_000), accept: { verdict: 'fail', rounds: 3, missing: ['Dev：说的是电脑上的'] } }, entry('old', 9 * 24 * 3600_000)]
  assert.deepEqual(rt.qiaoBoardView(now).map(item => item.id), ['today'])
  assert.ok(LIVE_DONE_MS < 3 * 24 * 3600_000)
  assert.deepEqual(rt.qiaoBoardDoneView(now).map(item => [item.id, item.result]), [['today', 'today 做完了。'], ['days', 'days 做完了。']], 'a week, older ones gone')
  // Its acceptance verdict (Bot spec §39.8) goes along for the finished list; none without one.
  assert.deepEqual(rt.qiaoBoardDoneView(now).map(item => item.accept), [undefined, { verdict: 'fail', rounds: 3, missing: ['Dev：说的是电脑上的'] }])
})

test('a request keeps the turn that closed it; one group work closed waits for that group\'s note', async (t) => {
  const { rt, emit, stop } = await start()
  t.after(stop)
  const at = Date.now() - 1000
  // Closed as its report turn ended (flow.js passes the turn): its words and its files, not a member's other work.
  userSays(emit, 'a', '做一份竞品分析', 3)
  emit('b', 'deliverables/presented', { files: [{ path: '/tmp/阿岚的周报.docx' }] })
  emit('a', 'deliverables/presented', { turn: 3, files: [{ path: '/tmp/竞品分析.pptx' }] })
  says(emit, 'a', '# 汇报\n竞品分析做完了：A 最便宜，C 口碑最好。')
  ends(emit, 'a', 3)
  const now = { id: 'qiao-root-now', botId: 'a', ask: '做一份竞品分析', at, closedAt: Date.now(), children: ['阿岚'] }
  rt.qiaoBoardClosing(now, { to: 'a', session: 'a', at }, 3)
  assert.equal(now.result, '竞品分析做完了：A 最便宜，C 口碑最好。')
  assert.deepEqual(now.files.map(file => file.name), ['竞品分析.pptx'], 'not what 阿岚 presented in its own chat')
  assert.deepEqual(now.report, { botId: 'a', sessionId: 'a', turn: 3 })

  // Closed by group work with 小巧 busy on something else: that turn is not the report.
  const later = { id: 'qiao-root-later', botId: 'a', ask: '竞品价格', at, closedAt: Date.now(), children: [] }
  const other = { id: 'qiao-root-other', botId: 'a', ask: '海报', at, closedAt: Date.now(), children: [] }
  rt.state.qiaoDone = [later, other]
  emit('a', 'turn/start', { turn: 4 })
  says(emit, 'a', '我查一下天气预报，稍等一会儿。')
  rt.qiaoBoardClosing(later, { to: 'a', session: 'a', at, groups: [{ roomId: 'r1' }] })
  rt.qiaoBoardClosing(other, { to: 'a', session: 'a', at, groups: [{ roomId: 'r2' }] })
  assert.equal(later.result, undefined, 'not the words of an unrelated turn')
  says(emit, 'a', '今天晴，二十度。')
  ends(emit, 'a', 4)
  // The user asks something else: still not the report.
  userSays(emit, 'a', '明天呢？', 5)
  says(emit, 'a', '明天多云。')
  ends(emit, 'a', 5)
  assert.equal(later.result, undefined)
  // The group's 「done」 note opens 小巧's next turn: that one is the report, of this request only.
  emit('a', 'user/message', { content: [{ type: 'text', text: '[竞品群] done' }], source: { kind: 'ds-bot', role: 'progress', note: 'done', roomId: 'r1' } })
  emit('a', 'turn/start', { turn: 6 })
  says(emit, 'a', '群里做完了：价格表已经更新。')
  ends(emit, 'a', 6)
  assert.equal(later.result, '群里做完了：价格表已经更新。')
  assert.equal(later.report.turn, 6)
  assert.equal(other.result, undefined, 'another request waiting in the same chat gets nothing from it')
  emit('a', 'deliverables/presented', { turn: 6, callId: 'qiao-auto-present', files: [{ path: '/tmp/价格表.xlsx' }] })
  assert.deepEqual(later.files.map(file => file.name), ['价格表.xlsx'])
  assert.equal(other.files, undefined)
})

test('end to end: a request handed on and reported keeps the report turn', async (t) => {
  const { rt, agents, emit, tool, stop } = await start()
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析', 1)
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  says(emit, 'a', '交给阿岚了。')
  ends(emit, 'a', 1)
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  says(emit, 'b', '资料整理好了。')
  ends(emit, 'b', 1)
  await until(() => sentTo(agents, 'a').length >= 1, 'the answer')
  emit('a', 'turn/start', { turn: 2 })
  take(agents, emit, 'a')
  says(emit, 'a', '竞品分析做完了：A 最便宜。')
  ends(emit, 'a', 2)
  await until(() => rt.qiaoBoardView().some(item => item.done === true && item.kind === 'request'), 'the request to close')
  const done = rt.qiaoBoardView().find(item => item.done === true && item.kind === 'request')
  assert.equal(done.result, '竞品分析做完了：A 最便宜。')
  assert.deepEqual(done.report, { botId: 'a', sessionId: 'a', turn: 2 })
})

test('a request swept closed before its report turn gets that turn when it ends', async (t) => {
  const { rt, emit, stop } = await start()
  t.after(stop)
  const at = Date.now() - 1000
  const entry = { id: 'qiao-root-early', botId: 'a', ask: '竞品分析', at, closedAt: Date.now(), children: ['阿岚'] }
  rt.state.qiaoDone = [entry]
  rt.qiaoBoardClosing(entry, { to: 'a', session: 'a', at })
  assert.equal(entry.result, undefined)
  emit('a', 'turn/start', { turn: 7 })
  says(emit, 'a', '竞品分析做完了：A 最便宜。')
  ends(emit, 'a', 7)
  // turns.js finishes the turn of the closed root: flow.js says the turn is the report.
  rt.qiaoRootTurnEnded('qiao-root-early', 'a', 7)
  assert.equal(entry.result, '竞品分析做完了：A 最便宜。')
  assert.equal(entry.report.turn, 7)
})

test('dsh 0.3: the turn starts before the message that opened it; the work has begun', async (t) => {
  const { rt, emit, stop } = await start()
  t.after(stop)
  emit('b', 'turn/start', { turn: 1 })
  userSays(emit, 'b', '查一下竞品 A 的价格')
  assert.deepEqual([rt.qiaoBoardSoloOf('b').started, rt.qiaoBoardSoloOf('b').firstTurn], [true, 1])
})

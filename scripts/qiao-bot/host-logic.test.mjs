// The collaboration logic Qiao moved from the prompt into the host (Bot spec §21), through
// the built bundle (dist/qiao) on fake dsh agents, and the pure parts of each module.
//
//   vendor/dsh/node --test scripts/qiao-bot/host-logic.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { CORE_RULES, GROUP_RULES, MAIN_RULES, promptText } from '../../internal/app/plugins/qiao-bot/qiao/prompt.js'
import { RULES, briefNote, dispatchNote, noteFor } from '../../internal/app/plugins/qiao-bot/qiao/turn-guide.js'
import { finalAnswer } from '../../internal/app/plugins/qiao-bot/qiao/answer.js'
import { LOAD_TOOLS, TOOL_GROUPS, deferredFor, groupsHinted, hiddenFor } from '../../internal/app/plugins/qiao-bot/qiao/tool-scope.js'
import { instructionsFrom, languageOf, pickName } from '../../internal/app/plugins/qiao-bot/qiao/naming.js'
import { claimedIn } from '../../internal/app/plugins/qiao-bot/qiao/claims.js'
import { deliverable, GENERATE_IMAGE, generatedImages, namesFile, shellPaths, shownPictures } from '../../internal/app/plugins/qiao-bot/qiao/turn-files.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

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

// The test's home is under the system's temp folder, where only a Bot's own folder counts
// (turn-files.js): make it the folder the Bots work in.
const inFolder = (t, rt, folder) => {
  const before = rt.sessionFolder
  rt.sessionFolder = () => folder
  t.after(() => { rt.sessionFolder = before })
}

async function start() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-host-logic-'))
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
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  await tool('list_bots', {}, 'a')
  return { rt, ctx, agents, emit, tool, preStep, stop, home }
}

const textOf = content => content.map(block => block.text ?? '').join('\n')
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
const userSays = (emit, id, text, turn = 1) => {
  emit(id, 'user/message', { content: [{ type: 'text', text }], source: { kind: 'user' } })
  emit(id, 'turn/start', { turn })
}
const says = (emit, id, text) => emit(id, 'assistant/message', { message: { content: [{ type: 'text', text }] } })
const ends = (emit, id, turn = 1) => emit(id, 'turn/end', { turn, reason: { kind: 'completed' } })

test('the system prompt keeps the rules of every turn, by role and place', () => {
  const bot = { name: '小巧', role: '助理' }
  const main = promptText({ bot, main: true })
  const member = promptText({ bot: { name: '阿岚', role: '调研' } })
  const seat = promptText({ bot, main: true, group: true })
  assert.ok(main.includes(MAIN_RULES) && main.includes(CORE_RULES) && !main.includes(GROUP_RULES))
  assert.ok(member.includes(CORE_RULES) && !member.includes(MAIN_RULES))
  assert.ok(seat.includes(GROUP_RULES) && !seat.includes(MAIN_RULES))
  // About a third of the 23,700 characters the Main Bot read on 2026-11-04.
  assert.ok(main.length < 6000, `main prompt is ${main.length} characters`)
  const rules = text => text.split('\n').filter(line => line.startsWith('- ')).length
  assert.equal(rules(MAIN_RULES) + rules(CORE_RULES), 7)
  assert.match(CORE_RULES, /Each turn opens with a note from Qiao/)
  assert.match(promptText({ relay: true }), /call group_relay exactly once/)
})

test('the installed section gives each Session its prompt', async (t) => {
  const { ctx, stop } = await start()
  t.after(stop)
  const section = ctx.sections.get('bot-identity')
  assert.match(section.text({ agent: { id: 'a' } }), /## You are the Main Bot/)
  assert.doesNotMatch(section.text({ agent: { id: 'b' } }), /## You are the Main Bot/)
  assert.match(section.text({ agent: { id: 'gb' } }), /## You are speaking in a group chat/)
})

test('the turn note says who reads the turn and gives that turn\'s rules', () => {
  const user = noteFor({ kind: 'user', main: true, named: ['阿岚'] })
  assert.match(user.lines[0], /everything you write in this turn shows to the user/)
  assert.deepEqual(user.rules, ['steps', 'lead'])
  // What the user asked while the Bot worked, handed over after it (qiao/side-answer.js AFTER): do it now, shown to the user.
  const after = noteFor({ kind: 'side-after', main: true })
  assert.match(after.lines[0], /do it now, unless you did it already \(then end the turn with no text\)\. What you write in this turn shows to the user\./)
  assert.equal(after.toUser, true)
  const request = noteFor({ kind: 'request', from: '小巧' })
  assert.match(request.lines[0], /The last thing you write in this turn goes back to 小巧 as your answer; the user does not see this turn/)
  assert.deepEqual(noteFor({ kind: 'request', from: '小巧', remote: true }).rules, ['request', 'remote'])
  assert.match(noteFor({ kind: 'request', from: '小巧', toUser: true }).lines[0], /shows to the user in your own chat, and nothing goes back to 小巧/)
  const waiting = noteFor({ kind: 'reply', from: '阿岚', root: '做竞品分析', out: ['陆离'], back: ['阿岚'] })
  assert.match(waiting.lines[0], /Still out: 陆离\. The user does not see this turn/)
  const done = noteFor({ kind: 'reply', from: '陆离', root: '做竞品分析', out: [], back: ['阿岚', '陆离'] })
  assert.match(done.lines[0], /Everything you handed out for the user's request "做竞品分析" is back \(阿岚, 陆离\)\. If the request needs another step, hand it on in this turn: then the user does not see this turn/)
  assert.match(done.lines[0], /Otherwise what you write in this turn is your report to the user, and they see it when the turn ends\./)
  assert.deepEqual(done.rules, ['report'])
  assert.match(noteFor({ kind: 'reply', from: '陆离', asker: '小巧', out: [] }).lines[0], /goes to 小巧 as your answer, with what came back/)
})

test('an answer to a Bot is the turn\'s last message, with longer ones before it', () => {
  assert.equal(finalAnswer(['我先看看材料。', '开始写了。', '结论：A 最强。']), '结论：A 最强。')
  const long = '表格'.repeat(120)
  assert.equal(finalAnswer(['我先看看。', long, '好了。']), `${long}\n\n好了。`)
  assert.equal(finalAnswer([]), '')
})

// Preview 12-16: two messages waited while the Main Bot was busy and one turn read both; the request named only the
// later one, and the report note said the work was for it.
test('a turn that read two of the user\'s messages at once works on a request of both', async (t) => {
  const { rt, emit, tool, stop } = await start()
  t.after(stop)
  emit('a', 'turn/start', { turn: 1 })
  emit('a', 'user/message', { content: [{ type: 'text', text: '让阿岚说说热力图该不该默认显示' }], source: { kind: 'user' } })
  emit('a', 'user/message', { content: [{ type: 'text', text: '查一下周四广州的最低气温' }], source: { kind: 'user' } })
  await tool('message_bot', { to: '阿岚', message: '热力图该不该默认显示？' }, 'a')
  const [, root] = Object.entries(rt.state.works).find(([, work]) => work.root === true)
  assert.equal(root.ask, '让阿岚说说热力图该不该默认显示 / 查一下周四广州的最低气温')
  assert.deepEqual(root.asks.map(ask => ask.text), ['让阿岚说说热力图该不该默认显示', '查一下周四广州的最低气温'])
  ends(emit, 'a')
  // The next turn starts over.
  emit('a', 'turn/start', { turn: 2 })
  emit('a', 'user/message', { content: [{ type: 'text', text: '再让陆离看一下' }], source: { kind: 'user' } })
  await tool('message_bot', { to: '陆离', message: '看一下热力图' }, 'a')
  const latest = Object.values(rt.state.works).filter(work => work.root === true).at(-1)
  assert.equal(latest.ask, '再让陆离看一下')
})

// User 12-16: replies are matched by id; the header's words are for the model. The request's title tells requests apart.
test('a reply\'s header names the title of the user\'s request it is for, once the board gave it one', async (t) => {
  const { rt, agents, emit, tool, stop } = await start()
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析，要有人挑刺')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  const [, root] = Object.entries(rt.state.works).find(([, work]) => work.root === true)
  root.title = '竞品分析'
  says(emit, 'a', '交给阿岚了。')
  ends(emit, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  says(emit, 'b', '资料整理好了。')
  ends(emit, 'b')
  await until(() => sentTo(agents, 'a').length >= 1, 'the answer')
  const [, answer] = sentTo(agents, 'a').at(-1)
  assert.match(answer.content[0].text, /^\[Reply from 阿岚 · answers your message for the task "竞品分析" "整理三家竞品的资料"/)
})

test('a request\'s replies wake the Main Bot unseen until the last one, which reports', async (t) => {
  const { rt, agents, emit, tool, preStep, stop } = await start()
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析，要有人挑刺')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  await tool('message_bot', { to: '陆离', message: '做成 PPT' }, 'a')
  const [rootId, root] = Object.entries(rt.state.works).find(([, work]) => work.root === true)
  assert.equal(root.ask, '做一份竞品分析，要有人挑刺')
  assert.equal(root.open.length, 2)
  says(emit, 'a', '交给阿岚和陆离了。')
  ends(emit, 'a')
  assert.ok(rt.state.works[rootId], 'the request stays open while its parts are out')
  assert.deepEqual(rt.qiaoTasksView()[0].children.map(child => [child.name, child.state]), [['阿岚', 'queued'], ['陆离', 'queued']])

  // 阿岚 answers: 小巧's turn is not shown, and its note says 陆离 is still out.
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  assert.match(await preStep('b', []), /小巧 asked you this\. The last thing you write/)
  says(emit, 'b', '我先看看。')
  says(emit, 'b', '资料整理好了：A 便宜，B 功能全。')
  ends(emit, 'b')
  await until(() => sentTo(agents, 'a').length >= 1, '阿岚\'s answer')
  const first = take(agents, emit, 'a')
  assert.equal(textOf(first.content).split('\n').slice(1).join('\n'), '我先看看。\n\n资料整理好了：A 便宜，B 功能全。')
  emit('a', 'turn/start', { turn: 2 })
  assert.ok(rt.state.exchangeTurns.a.includes(2), 'the turn is hidden from the user')
  assert.match(await preStep('a', [], 2), /Still out: 陆离\. The user does not see this turn/)
  ends(emit, 'a', 2)

  // 陆离 answers last: this turn shows, and the request closes after it.
  emit('c', 'turn/start', { turn: 1 })
  take(agents, emit, 'c')
  says(emit, 'c', 'PPT 做好了。')
  ends(emit, 'c')
  await until(() => sentTo(agents, 'a').length >= 2, '陆离\'s answer')
  take(agents, emit, 'a')
  emit('a', 'turn/start', { turn: 3 })
  assert.ok(rt.state.exchangeTurns.a.includes(3), 'hidden while it runs')
  assert.match(await preStep('a', [], 3), /is back \(阿岚, 陆离\)\. If the request needs another step/)
  says(emit, 'a', '竞品分析做好了。')
  ends(emit, 'a', 3)
  assert.ok(!rt.state.exchangeTurns.a.includes(3), 'the report shows once its turn ended with nothing more out')
  assert.equal(rt.state.works[rootId], undefined)
  const finished = rt.qiaoTasksView().find(task => task.id === rootId)
  assert.equal(finished.done, true)
  assert.deepEqual(finished.children.sort(), ['阿岚', '陆离'])
})

// DSH claims the inbox into the first step's pre-step and logs the messages (user/message) only
// after it. In the lab of 2026-11-25 no member's turn got its note, and no lead's turn a reply
// opened said the reply was in: the host knew the trigger only from the log.
test('in DSH\'s order (turn/start, the first step\'s hooks, then user/message) the note knows what opened the turn', async (t) => {
  const { rt, agents, emit, tool, preStep, stop } = await start()
  t.after(stop)
  userSays(emit, 'a', '做一份竞品分析')
  await tool('message_bot', { to: '阿岚', message: '整理三家竞品的资料' }, 'a')
  says(emit, 'a', '交给阿岚了。')
  ends(emit, 'a')
  const rootId = Object.entries(rt.state.works).find(([, work]) => work.root === true)[0]
  // 阿岚's turn: the request is in the step's messages, not yet in the log.
  const [, request] = sentTo(agents, 'b').at(-1)
  emit('b', 'turn/start', { turn: 1 })
  assert.match(await preStep('b', [request]), /\[Qiao\] 小巧 asked you this\. The last thing you write/)
  emit('b', 'user/message', { content: request.content, source: request.source })
  assert.equal(rt.live.get('b').info.exchangeId, request.source.exchangeId, 'the log claims the same trigger')
  says(emit, 'b', '资料整理好了。')
  ends(emit, 'b')
  await until(() => sentTo(agents, 'a').length >= 1, '阿岚\'s answer')
  // 小巧's turn the answer opens: one step, which reads it and reports.
  const [, reply] = sentTo(agents, 'a').at(-1)
  emit('a', 'turn/start', { turn: 2 })
  assert.match(await preStep('a', [reply], 2), /is back \(阿岚\)\. If the request needs another step/)
  assert.ok(rt.state.exchangeTurns.a.includes(2), 'hidden while it runs, from its first step')
  emit('a', 'user/message', { content: reply.content, source: reply.source })
  says(emit, 'a', '竞品分析做好了。')
  ends(emit, 'a', 2)
  assert.equal(rt.state.works[rootId], undefined, 'the request closed with that report')
  // A turn the user opened stays theirs, even when a Bot's message came in with it.
  emit('a', 'turn/start', { turn: 3 })
  const note = await preStep('a', [{ content: [{ type: 'text', text: '再看看' }], source: { kind: 'user' } }, { content: [{ type: 'text', text: 'x' }], source: { kind: 'bot', role: 'request', exchangeId: 'later', senderSessionId: 'b' } }], 3)
  assert.match(note, /The user wrote to you in your own chat/)
  assert.equal(rt.live.get('a').info, undefined)
})

test('after holds a message until the work it builds on is back, then sends it with that answer', async (t) => {
  const { rt, agents, emit, tool, stop } = await start()
  t.after(stop)
  userSays(emit, 'a', '先调研再做 PPT')
  await tool('message_bot', { to: '阿岚', message: '调研三家竞品' }, 'a')
  const held = await tool('message_bot', { to: '陆离', message: '按调研结果做 PPT', after: '阿岚' }, 'a')
  assert.match(held, /Held for 陆离: it goes once 阿岚's answer is back/)
  assert.equal(sentTo(agents, 'c').length, 0)
  assert.equal(rt.qiaoTasksView()[0].children.find(child => child.name === '陆离').state, 'after')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  says(emit, 'b', '调研结论：B 最强。')
  ends(emit, 'b')
  await until(() => sentTo(agents, 'c').length === 1, 'the held message')
  assert.match(textOf(sentTo(agents, 'c')[0][1].content), /按调研结果做 PPT\n\n\[阿岚's answer, which this builds on\]\n调研结论：B 最强。/)
  // Nothing to wait for: it goes at once and says so.
  const now = await tool('message_bot', { to: '阿岚', message: '再补一句', after: '小巧' }, 'a')
  assert.match(now, /小巧 has no work out for this request, so the message went now\./)
})

test('a file another Bot is changing is not written; its own Bot and later writers are', async (t) => {
  const { ctx, emit, home, stop } = await start()
  t.after(stop)
  const file = join(home, 'report.md')
  emit('c', 'turn/start', { turn: 1 })
  emit('c', 'tool/call', { name: 'write', callId: 'w1', arguments: JSON.stringify({ file_path: file, content: 'x' }) })
  const pre = async (sessionId, name = 'edit') => {
    let decision
    for (const listener of ctx.listeners.get('tools/pre-execute') ?? []) {
      const result = await listener({ name, arguments: { file_path: file }, agent: { id: sessionId, session: { id: sessionId } } }, async () => ({ kind: 'allow' }))
      if (result?.kind === 'deny') decision = result
    }
    return decision
  }
  const denied = await pre('a')
  assert.match(denied.reason, /Not written: 陆离 is changing .*report\.md for the work it is doing now\. Send the change to 陆离 \(message_bot to 陆离\) instead/)
  assert.match(denied.reason, /To take the work over, stop 陆离 first\./)
  assert.equal(await pre('c'), undefined)
  emit('c', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  assert.equal(await pre('a'), undefined)
})

test('a turn the user reads hands over the deliverables it wrote and did not present', async (t) => {
  const { agents, emit, home, rt, stop } = await start()
  t.after(stop)
  inFolder(t, rt, home)
  const folder = join(home, 'out')
  mkdirSync(folder, { recursive: true })
  const file = join(folder, '竞品分析.md')
  emit('b', 'user/message', { content: [{ type: 'text', text: '写个分析' }], source: { kind: 'user' } })
  emit('b', 'turn/start', { turn: 1 })
  emit('b', 'tool/call', { name: 'write', callId: 'w1', arguments: JSON.stringify({ file_path: file, content: '# 分析' }) })
  writeFileSync(file, '# 分析')
  emit('b', 'tool/call', { name: 'write', callId: 'w2', arguments: JSON.stringify({ file_path: join(folder, '.cache', 'x.md'), content: '' }) })
  emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await until(() => agents.get('b').calls.some(([kind]) => kind === 'append'), 'the files card')
  const [, appended] = agents.get('b').calls.find(([kind]) => kind === 'append')
  assert.equal(appended.type, 'deliverables/presented')
  assert.deepEqual(appended.data.files, [{ path: file }])
  assert.ok(deliverable('/x/报价.xlsx') && !deliverable('/x/.git/a.md') && !deliverable('/x/a.log'))
})

test('a picture the reply shows as Markdown is handed over, and one a script wrote; not twice when the turn presented it', async (t) => {
  const { agents, emit, home, rt, stop } = await start()
  t.after(stop)
  inFolder(t, rt, home)
  const folder = join(home, 'gen')
  mkdirSync(folder, { recursive: true })
  const poster = join(folder, '海报 1.png')
  const logo = join(folder, 'logo.webp')
  writeFileSync(poster, 'png')
  emit('b', 'user/message', { content: [{ type: 'text', text: '出张图' }], source: { kind: 'user' } })
  emit('b', 'turn/start', { turn: 1 })
  emit('b', 'tool/call', { name: 'bash', callId: 'x1', arguments: JSON.stringify({ command: `python gen.py -o ${logo}` }) })
  writeFileSync(logo, 'webp')
  emit('b', 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: `好了：\n\n![1024x1024](${encodeURI(poster)})\n\n![远程](https://example.com/a.png) <img src="${join(folder, 'missing.png')}">\n\n\`![代码](/x/y.png)\`` }] } })
  emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await until(() => agents.get('b').calls.some(([kind]) => kind === 'append'), 'the pictures card')
  const [, appended] = agents.get('b').calls.find(([kind]) => kind === 'append')
  assert.deepEqual(appended.data.files, [{ path: poster }, { path: logo }], 'the shown picture first, then what the script wrote; not the remote or missing ones')

  agents.get('b').calls.length = 0
  emit('b', 'user/message', { content: [{ type: 'text', text: '再出一张' }], source: { kind: 'user' } })
  emit('b', 'turn/start', { turn: 2 })
  emit('b', 'deliverables/presented', { turn: 2, callId: 'p1', files: [{ path: logo }] })
  emit('b', 'assistant/message', { message: { role: 'assistant', content: [{ type: 'text', text: `![](${logo}) ![海报](file://${poster})` }] } })
  emit('b', 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  await until(() => agents.get('b').calls.some(([kind]) => kind === 'append'), 'the second card')
  const appends = agents.get('b').calls.filter(([kind]) => kind === 'append')
  assert.equal(appends.length, 1)
  assert.deepEqual(appends[0][1].data.files, [{ path: poster }], 'what present already gave is not given twice')

  // A later turn whose command only names files handed over before, unchanged: nothing again.
  agents.get('b').calls.length = 0
  emit('b', 'user/message', { content: [{ type: 'text', text: '检查一下' }], source: { kind: 'user' } })
  emit('b', 'turn/start', { turn: 3 })
  emit('b', 'tool/call', { name: 'bash', callId: 'x3', arguments: JSON.stringify({ command: `python check.py "${logo}"` }) })
  emit('b', 'turn/end', { turn: 3, reason: { kind: 'completed' } })
  await delay(50)
  assert.ok(!agents.get('b').calls.some(([kind]) => kind === 'append'), 'an unchanged file is not handed over again')
  assert.deepEqual(shownPictures('![a](C:\\pics\\a.png) ![b](data:image/png;base64,xx) ![c](//cdn/x.png) ![d](out/b.jpg "t") ![e](a.txt)'), ['C:\\pics\\a.png', 'out/b.jpg'])
})

test('pictures generate_image saved are handed over under the reply, even when the turn presented something else', async (t) => {
  const { agents, emit, home, rt, stop } = await start()
  t.after(stop)
  const folder = join(home, 'imgws')
  mkdirSync(join(folder, '生成的图片', '2026-11-27'), { recursive: true })
  const rel = '生成的图片/2026-11-27/143005-海报-1.png'
  const poster = join(folder, ...rel.split('/'))
  const folderBefore = rt.sessionFolder
  rt.sessionFolder = () => folder
  t.after(() => { rt.sessionFolder = folderBefore })
  const result = (callId, paths, extra = {}) => ({ callId, message: { role: 'tool', source: { kind: 'tool', callId }, content: [{ type: 'text', text: JSON.stringify({ images: paths.map(path => ({ path, width: 1, height: 1 })), credits: 253 }) }], ...extra } })

  emit('b', 'user/message', { content: [{ type: 'text', text: '画张海报' }], source: { kind: 'user' } })
  emit('b', 'turn/start', { turn: 1 })
  emit('b', 'tool/call', { name: GENERATE_IMAGE, callId: 'g1', arguments: JSON.stringify({ prompt: '海报' }) })
  writeFileSync(poster, 'png')
  emit('b', 'tool/result', result('g1', [rel]))
  // A failed call and another tool's result listing images change nothing.
  emit('b', 'tool/call', { name: GENERATE_IMAGE, callId: 'g2', arguments: '{}' })
  emit('b', 'tool/result', result('g2', ['生成的图片/x.png'], { isError: true }))
  emit('b', 'tool/result', result('other', ['生成的图片/y.png']))
  emit('b', 'deliverables/presented', { turn: 1, callId: 'p1', files: [{ path: join(folder, 'a.md') }] })
  emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await until(() => agents.get('b').calls.some(([kind]) => kind === 'append'), 'the pictures card')
  const [, appended] = agents.get('b').calls.find(([kind]) => kind === 'append')
  assert.equal(appended.type, 'deliverables/presented')
  assert.deepEqual(appended.data.files, [{ path: poster }])
  assert.deepEqual(generatedImages([{ type: 'text', text: JSON.stringify({ images: [{ path: '生成的图片/a.png' }, { path: 'a.png' }, { path: '生成的图片/b.txt' }, {}] }) }]), ['生成的图片/a.png'])
  assert.deepEqual(generatedImages('[image unavailable: image/png]'), [])
})

test('a group the admin marked final starts no rounds between members until the admin or the user opens it', async (t) => {
  const { rt, tool, stop } = await start()
  t.after(stop)
  const room = rt.state.rooms.r1
  const member = rt.botOf('b')
  assert.deepEqual(rt.qiaoCallees(room, member, false, [rt.botOf('c')]).map(bot => bot.id), ['c'])
  await assert.rejects(tool('finalize_group', {}, 'gb'), /Only the admin of "竞品群" marks its work final/)
  assert.match(await tool('finalize_group', {}, 'ga'), /Marked "竞品群" final/)
  assert.match(room.log.at(-1).reason, /final/)
  assert.deepEqual(rt.qiaoCallees(room, member, false, [rt.botOf('c')]), [])
  rt.qiaoReopen(room, [{ botId: 'b', text: '我再改一句' }])
  assert.ok(room.qiaoFinal !== undefined, 'a member does not open it')
  assert.deepEqual(rt.qiaoCallees(room, rt.botOf('a'), true, [rt.botOf('b')]).map(bot => bot.id), ['b'])
  assert.equal(room.qiaoFinal, undefined, 'the admin\'s call opens it')
  room.qiaoFinal = { at: 1 }
  rt.qiaoReopen(room, [{ text: '再加一页' }])
  assert.equal(room.qiaoFinal, undefined, 'the user\'s message opens it')
})

test('stop ends what runs and drops what waits; the page stops everyone', async (t) => {
  const { rt, agents, emit, tool, stop } = await start()
  t.after(stop)
  await tool('message_bot', { to: '阿岚', message: '调研' }, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  await assert.rejects(tool('stop', { everyone: true }, 'b'), /Only a Main Bot can stop work/)
  const text = await tool('stop', { bot: '阿岚', reason: '方向要变' }, 'a')
  assert.match(text, /^Dropped the queued work of 阿岚/)
  assert.ok(agents.get('b').calls.some(([kind]) => kind === 'cancel'))
  emit('a', 'turn/start', { turn: 1 })
  const all = await rt.qiaoStopAll('用户按了全部停下')
  assert.ok(all.alsoStopped.includes('小巧'), 'the Main Bot stops too')
  assert.ok(agents.get('a').calls.some(([kind, message]) => kind === 'inject' && /stop everything/.test(textOf(message.content))))
})

test('each Session gets the tools of its role and place', () => {
  const main = hiddenFor({ main: true })
  assert.ok(main.includes('stop_bot') && main.includes('drop_queued') && main.includes('group_relay') && !main.includes('stop') && !main.includes('create_bot'))
  const member = hiddenFor({})
  assert.ok(member.includes('create_bot') && member.includes('stop') && member.includes('update_group') && member.includes('finalize_group'))
  // 2026-12-12: work for another computer goes there from whichever Bot the user asks.
  assert.ok(!member.includes('message_remote_bot') && !member.includes('list_devices'))
  assert.ok(!hiddenFor({ admin: true }).includes('finalize_group'))
  assert.ok(hiddenFor({ main: true, seat: true }).includes('show_view'))
  assert.ok(!hiddenFor({ seat: true }).includes('ask_user'), 'a question card shows in the group (Bot spec §26)')
  for (const role of [main, member, hiddenFor({ seat: true })]) {
    for (const tool of ['team_task_create', 'team_task_get', 'team_task_list', 'team_task_update']) assert.ok(role.includes(tool), `${tool}: no Agent Teams board for Bots`)
  }
})

test('seldom-used tools wait until a Bot Session needs them: load_tools, a direct call, or a video in the message', async (t) => {
  assert.ok(deferredFor().includes('request_secret') && deferredFor().includes('video_zoom'))
  assert.ok(!deferredFor(['secrets']).includes('request_secret') && deferredFor(['secrets']).includes('video_zoom'))
  // Reminders are always there (12-17 A/B: the load cost a step and a cache miss in 28 of 29 lab loads).
  assert.ok(!deferredFor().includes('schedule_create'))
  assert.deepEqual(groupsHinted('看看这个 https://www.bilibili.com/video/BV1xx'), ['video'])
  assert.deepEqual(groupsHinted('[File "会议.MP4" (12 MB): saved at "/tmp/a.mp4"]'), ['video'])
  assert.deepEqual(groupsHinted('改一下 src/app.ts 和 README.md'), [])
  // 2026-11-15: the calendar is deferred too. (The user's own Chrome was, until browser-skill 0.7
  // dropped its bsk_* tools for a skill and the shell.)
  assert.ok(deferredFor().includes('calendar_create'))
  assert.ok(!deferredFor(['calendar']).includes('calendar_list'))
  assert.deepEqual(groupsHinted('帮我在日历里加个周五的日程'), ['calendar'])
  assert.deepEqual(groupsHinted('用我的 Chrome 打开后台看看'), [])
  assert.deepEqual(groupsHinted('把 bilibili.com/video/BV1 加到日历'), ['video', 'calendar'])
  // This edition reaches no other computer (qiao/remote-on.js): no group for them, and no tool to defer.
  assert.deepEqual(groupsHinted('让另一台电脑推一下'), [])
  assert.equal(TOOL_GROUPS.remote, undefined)
  assert.ok(!deferredFor().includes('list_devices'))
  assert.deepEqual(groupsHinted('这台电脑的磁盘满了'), [])

  const { rt, ctx, stop } = await start()
  t.after(stop)
  await rt.load()
  // The groups a Bot has not loaded are restricted in its own scope (dsh 0.2.2 gives the
  // assembly no tools), and its assembly drops dsh's guidance for them.
  const listeners = new Map()
  const registered = new Map()
  const denied = []
  const agent = {
    id: 'a',
    session: { id: 'a' },
    ctx: {
      on: (name, listener) => listeners.set(name, listener),
      tools: { restrict: filter => { denied.push(filter.deny); return () => {} }, register: tool => { registered.set(tool.name, tool); return () => {} } },
    },
  }
  ctx.tools.schemas = () => [...Object.values(TOOL_GROUPS).flatMap(group => group.tools), 'read', 'bash'].map(name => ({ name }))
  rt.qiaoScopeTools(agent)
  const deniedNow = () => denied.at(-1) ?? []
  assert.ok(deniedNow().includes('request_secret') && deniedNow().includes('video_zoom'))
  assert.ok(!deniedNow().includes('schedule_create'))
  assert.ok(!deniedNow().includes('read'))
  const assembled = await listeners.get('system-prompt/assemble')(undefined, {}, async () => ({
    sections: [{ name: 'tool:request_secret', text: '…' }, { name: 'base', text: '…' }],
    contexts: [],
  }))
  assert.equal(assembled.tools, undefined)
  assert.deepEqual(assembled.sections.map(section => section.name), ['base'])

  const loader = registered.get(LOAD_TOOLS)
  assert.ok(loader, 'the Bot gets load_tools in its own scope')
  // The loader reads the global list: the Bot's own view no longer has the group.
  assert.match(await loader.execute({ group: 'secrets' }, { agent: { id: 'a' } }), /^Loaded request_secret, list_secrets/)
  assert.ok(!deniedNow().includes('request_secret') && deniedNow().includes('video_zoom'), 'the restriction is lifted for the next step')

  // A video in what a step takes from the inbox lifts the video tools before the step resolves its tools.
  for (const listener of ctx.listeners.get('agent/inbox/claimed') ?? []) {
    listener({ agent: { id: 'a' }, message: { role: 'user', content: [{ type: 'text', text: '帮我看下 https://youtu.be/abc' }] }, turn: 1 })
  }
  assert.deepEqual(rt.state.qiaoToolGroups.a, ['secrets', 'video'])
  assert.ok(!deniedNow().includes('video_zoom'))
  // A call that reaches the guards loads the group; other Sessions are not tracked.
  for (const guard of ctx.guards) assert.equal(guard({ name: 'request_secret', agent: { id: 'b', session: { id: 'b' } } }), undefined)
  assert.deepEqual(rt.state.qiaoToolGroups.b, ['secrets'])
  for (const guard of ctx.guards) guard({ name: 'request_secret', agent: { id: 'plain', session: { id: 'plain' } } })
  assert.equal(rt.state.qiaoToolGroups.plain, undefined)
  // Another plugin loading a group for a Session (the workbench adds video when it opens 剪辑, qiao/plugin-api.js)
  // lifts the restriction at once, like load_tools: not only from the next turn (user 12-10).
  assert.ok(deniedNow().includes('calendar_list'))
  assert.deepEqual(rt.loadToolGroups('a', ['calendar']), ['calendar'])
  assert.ok(!deniedNow().includes('calendar_list'), 'scoped again right away')
})

// A Bot on an agent on this computer reads its Qiao tools once (local-agents spec §8.2): it has every group
// while it runs on one, none of it saved, and back on a Qiao model only what it loaded itself.
test('a Bot on a local agent has every tool group, not kept once it is back on a Qiao model', async (t) => {
  const { rt, ctx, stop } = await start()
  t.after(stop)
  await rt.load()
  const denied = []
  const agent = {
    id: 'a',
    session: { id: 'a' },
    ctx: {
      on: () => {},
      tools: { restrict: filter => { denied.push(filter.deny); return () => {} }, register: () => () => {} },
    },
  }
  ctx.tools.schemas = () => [...Object.values(TOOL_GROUPS).flatMap(group => group.tools), 'read'].map(name => ({ name }))
  let onAgent = true
  const was = rt.qiaoLocalAgent
  rt.qiaoLocalAgent = sid => sid === 'a' && onAgent
  t.after(() => { rt.qiaoLocalAgent = was })
  // Nothing to hide: no restriction at all.
  const deniedNow = () => denied.at(-1) ?? []
  rt.qiaoScopeTools(agent)
  assert.ok(!deniedNow().includes('video_zoom') && !deniedNow().includes('calendar_list'))
  assert.deepEqual(rt.toolGroupsOf('a'), Object.keys(TOOL_GROUPS))
  // What it uses there (a call that reaches the guards, a hint, another plugin) is not kept either.
  for (const guard of ctx.guards) guard({ name: 'calendar_list', agent })
  for (const listener of ctx.listeners.get('agent/inbox/claimed') ?? []) {
    listener({ agent, message: { role: 'user', content: [{ type: 'text', text: '帮我看下 https://youtu.be/abc' }] }, turn: 1 })
  }
  assert.deepEqual(rt.loadToolGroups('a', ['secrets']), [])
  assert.equal(rt.state.qiaoToolGroups?.a, undefined)
  onAgent = false
  rt.qiaoScopeTools(agent)
  assert.ok(deniedNow().includes('video_zoom') && deniedNow().includes('calendar_list'))
  assert.deepEqual(rt.toolGroupsOf('a'), [])
})

// User 12-12: what other places put on this computer (a server in a profile patch, ~/.agents/skills) can be
// turned off in 扩展: Qiao then does not use it, in every Session; nothing outside Qiao changes.
test('an MCP server or a shared skill turned off in Qiao is hidden from every Session', async (t) => {
  const { rt, ctx, stop } = await start()
  t.after(stop)
  await rt.load()
  const denied = []
  const masked = []
  const agent = {
    id: 'agent-1',
    session: { id: 'agent-1' },
    ctx: {
      on: () => {},
      // What is restricted now: a restriction lifted by its disposer leaves nothing behind.
      tools: { restrict: filter => { denied.push(filter.deny); return () => { if (denied.at(-1) === filter.deny) denied.push([]) } }, register: () => () => {} },
      plugin: plugin => {
        const names = []
        plugin.apply({ effect: run => run(), skills: { register: skill => { names.push(skill.name); return () => {} } } })
        masked.push(names)
        return { await: async () => {}, dispose: () => {} }
      },
    },
  }
  // A server name long enough that dsh cuts its tools' names to 51 characters and a hash.
  const long = 'reverse-engineering-assistant-for-binaries-x'
  const { createHash } = await import('node:crypto')
  const cut = `mcp__${long}__decompile`.slice(0, 51) + '_' + createHash('sha256').update(`${long}\0decompile`).digest('hex').slice(0, 12)
  ctx.tools.schemas = () => ['mcp__rea__decompile', 'mcp__rea__binary_overview', 'mcp__context7__docs', 'mcp__my_server__x', 'mcp__a__t', 'mcp__a__b__t', cut, 'read'].map(name => ({ name }))
  // What this computer lists besides 扩展's own (capabilities.js otherMcpView).
  rt.otherMcpView = () => [{ name: 'rea' }, { name: 'my.server' }, { name: 'context7' }, { name: 'a' }, { name: 'a__b' }, { name: long }]
  await rt.qiaoScopeTools(agent)
  assert.ok(!(denied.at(-1) ?? []).includes('mcp__rea__decompile'))

  assert.deepEqual(await rt.qiaoOffSet({ kind: 'mcp', name: 'rea', off: true }), { mcp: ['rea'], skills: [] })
  await rt.qiaoScopeTools(agent)
  assert.ok(denied.at(-1).includes('mcp__rea__decompile') && denied.at(-1).includes('mcp__rea__binary_overview'))
  assert.ok(!denied.at(-1).includes('mcp__context7__docs') && !denied.at(-1).includes('read'))

  // A call that gets through anyway (its tools came after the step was scoped) is refused.
  const refusals = ctx.guards.map(guard => guard({ name: 'mcp__rea__decompile', agent: { id: 'agent-1', session: { id: 'agent-1' } } })).filter(Boolean)
  assert.match(refusals.join('\n'), /turned the MCP server of mcp__rea__decompile off/)
  assert.deepEqual(ctx.guards.map(guard => guard({ name: 'mcp__context7__docs', agent: { id: 'agent-1', session: { id: 'agent-1' } } })).filter(Boolean), [])
  // dsh makes a server's name safe for tool names: my.server's tools are mcp__my_server__*.
  await rt.qiaoOffSet({ kind: 'mcp', name: 'my.server', off: true })
  await rt.qiaoScopeTools(agent)
  assert.ok(denied.at(-1).includes('mcp__my_server__x'))
  await rt.qiaoOffSet({ kind: 'mcp', name: 'my.server', off: false })
  // A tool belongs to the longest server whose prefix it carries: turning off a leaves a__b alone, and back.
  await rt.qiaoOffSet({ kind: 'mcp', name: 'a', off: true })
  await rt.qiaoScopeTools(agent)
  assert.ok(denied.at(-1).includes('mcp__a__t') && !denied.at(-1).includes('mcp__a__b__t'))
  await rt.qiaoOffSet({ kind: 'mcp', name: 'a', off: false })
  await rt.qiaoOffSet({ kind: 'mcp', name: 'a__b', off: true })
  await rt.qiaoScopeTools(agent)
  assert.ok(denied.at(-1).includes('mcp__a__b__t') && !denied.at(-1).includes('mcp__a__t'))
  await rt.qiaoOffSet({ kind: 'mcp', name: 'a__b', off: false })
  // A cut name still belongs to its server.
  await rt.qiaoOffSet({ kind: 'mcp', name: long, off: true })
  await rt.qiaoScopeTools(agent)
  assert.ok(denied.at(-1).includes(cut), cut)
  await rt.qiaoOffSet({ kind: 'mcp', name: long, off: false })
  // Only a server this computer lists can be turned off.
  await assert.rejects(rt.qiaoOffSet({ kind: 'mcp', name: 'nowhere', off: true }), /Unknown name/)
  // A server of that name added in 扩展 later is Qiao's own: the old off entry does not reach it.
  rt.state.capabilities.items.rea = { name: 'rea', kind: 'mcp', transport: 'stdio', command: 'x', approved: true }
  await rt.qiaoScopeTools(agent)
  assert.ok(!(denied.at(-1) ?? []).includes('mcp__rea__decompile'))
  delete rt.state.capabilities.items.rea

  await rt.qiaoOffSet({ kind: 'skill', name: 'reverse-engineer-anything', off: true })
  await rt.qiaoScopeTools(agent)
  assert.deepEqual(masked.at(-1), ['reverse-engineer-anything'], 'the skill is masked in this Session')

  await rt.qiaoOffSet({ kind: 'mcp', name: 'rea', off: false })
  await rt.qiaoScopeTools(agent)
  assert.ok(!denied.at(-1).includes('mcp__rea__decompile'), 'on again')
  assert.deepEqual(rt.qiaoOffView(), { mcp: [], skills: ['reverse-engineer-anything'] })
  await assert.rejects(rt.qiaoOffSet({ kind: 'mcp', name: '../x', off: true }), /Unknown name/)
  await assert.rejects(rt.qiaoOffSet({ kind: 'plugin', name: 'x', off: true }), /MCP server or a skill/)
})

test('Qiao names a new Bot and writes its instructions in parts', async (t) => {
  assert.equal(languageOf(['小巧', 'research']), 'zh')
  assert.equal(pickName(new Set(['小满']), 'zh', () => 0), '阿岚')
  assert.equal(instructionsFrom({ duty: '整理竞品', steps: ['读材料', '写对比'], rules: '不确定就问' }, 'zh'), '职责：整理竞品\n步骤：\n1. 读材料\n2. 写对比\n规则：不确定就问')
  const { rt, stop } = await start()
  t.after(stop)
  const args = rt.qiaoCreateArgs({ name: '严审', role: '审稿', duty: '挑刺', when: '有稿子时' }, { agent: { id: 'a' } })
  assert.ok(!['小巧', '阿岚', '陆离', '严审'].includes(args.name) && args.name.length >= 2, 'a made-up name gives way')
  rt.qiaoUserSaid = () => '再建一个叫老周的助手'
  assert.equal(rt.qiaoCreateArgs({ name: '老周', role: '财务' }, { agent: { id: 'a' } }).name, '老周', 'a name the user wrote stays')
  assert.equal(args.instructions, '职责：挑刺\n什么时候做：有稿子时')
  assert.equal(args.duty, undefined)
})

test('a claim to have asked a Bot is told from a plan to ask it', () => {
  assert.deepEqual(claimedIn('我问过阿岚了，丙案毛利 32%。', ['阿岚', '陆离']), ['阿岚'])
  assert.deepEqual(claimedIn('阿岚说：最低毛利 32%。', ['阿岚']), ['阿岚'])
  assert.deepEqual(claimedIn('等阿岚回复，好了告诉你。', ['阿岚']), [])
  assert.deepEqual(claimedIn('我让陆离确认一下。', ['陆离']), [])
  assert.deepEqual(claimedIn('Mia said: done.', ['Mia']), ['Mia'])
})

test('a claim with no message sent gets one more turn; one with the message sent does not', async (t) => {
  const { agents, emit, tool, stop } = await start()
  t.after(stop)
  userSays(emit, 'a', '问一下阿岚毛利多少')
  says(emit, 'a', '我问过阿岚了，毛利 32%。')
  ends(emit, 'a')
  await until(() => sentTo(agents, 'a').length === 1, 'the check')
  assert.match(textOf(sentTo(agents, 'a')[0][1].content), /says you asked or heard from 阿岚, but this turn sent that Bot nothing/)
  // The check's own turn is not checked again.
  emit('a', 'turn/start', { turn: 2 })
  says(emit, 'a', '我问过阿岚了。')
  ends(emit, 'a', 2)
  userSays(emit, 'a', '再问一下阿岚', 3)
  emit('a', 'tool/call', { name: 'message_bot', callId: 'm1', arguments: JSON.stringify({ to: '阿岚', message: '毛利多少' }) })
  await tool('message_bot', { to: '阿岚', message: '毛利多少' }, 'a')
  says(emit, 'a', '问了阿岚，等她回复。')
  ends(emit, 'a', 3)
  await delay(30)
  assert.equal(sentTo(agents, 'a').length, 1)
})

test('a group\'s news in the Bot\'s own chat asks for a line only when it matters', () => {
  assert.match(noteFor({ kind: 'group', room: '竞品群' }).lines[0], /News from the group "竞品群", which the user can read there\./)
  assert.match(noteFor({ kind: 'group', room: '竞品群', done: true }).lines[0], /has gone quiet: tell the user in a line or two what they now have/)
})

test('a turn that handed work on keeps its files for the report, which hands over everything made for the request', async (t) => {
  const { agents, emit, tool, preStep, home, rt, stop } = await start()
  t.after(stop)
  inFolder(t, rt, home)
  const draft = join(home, '提纲.md')
  const deck = join(home, '竞品.pptx')
  userSays(emit, 'a', '做份竞品 PPT')
  emit('a', 'tool/call', { name: 'write', callId: 'w1', arguments: JSON.stringify({ file_path: draft, content: '提纲' }) })
  writeFileSync(draft, '提纲')
  await tool('message_bot', { to: '陆离', message: '按提纲做 PPT' }, 'a')
  ends(emit, 'a')
  await delay(20)
  assert.ok(!agents.get('a').calls.some(([kind]) => kind === 'append'), 'nothing handed over while the work is out')
  emit('c', 'turn/start', { turn: 1 })
  take(agents, emit, 'c')
  emit('c', 'tool/call', { name: 'write', callId: 'w2', arguments: JSON.stringify({ file_path: deck, content: 'x' }) })
  writeFileSync(deck, 'x')
  says(emit, 'c', 'PPT 好了。')
  ends(emit, 'c')
  await until(() => sentTo(agents, 'a').length >= 1, 'the answer')
  take(agents, emit, 'a')
  emit('a', 'turn/start', { turn: 2 })
  await preStep('a', [], 2)
  says(emit, 'a', 'PPT 做好了。')
  ends(emit, 'a', 2)
  await until(() => agents.get('a').calls.some(([kind]) => kind === 'append'), 'the files card')
  const [, appended] = agents.get('a').calls.find(([kind]) => kind === 'append')
  assert.deepEqual(appended.data.files.map(file => file.path).sort(), [deck, draft].sort())
})

test('a report hands over what the member wrote in the Bot folder and the reply names, not its scratch files', async (t) => {
  const { agents, emit, tool, preStep, home, rt, stop } = await start()
  t.after(stop)
  inFolder(t, rt, home)
  const out = join(home, 'Application Support', '生成的图片')
  const scratchDir = mkdtempSync(join(tmpdir(), 'qiao-cutout-'))
  t.after(() => rmSync(scratchDir, { recursive: true, force: true }))
  mkdirSync(out, { recursive: true })
  const result = join(out, 'cat-transparent.png')
  const backup = join(out, 'cat-transparent_vision.png')
  const probe = join(scratchDir, 'wa_vis.png')
  const sheet = join(out, '对比.pdf')
  userSays(emit, 'a', '把背景抠掉')
  await tool('message_bot', { to: '陆离', message: '抠图' }, 'a')
  ends(emit, 'a')
  emit('c', 'turn/start', { turn: 1 })
  take(agents, emit, 'c')
  emit('c', 'tool/call', { name: 'bash', callId: 'x1', arguments: JSON.stringify({ command: `"$PY" - <<'EOF'\nImage.open(src).save("${probe}")\nimg.save("${result}"); img.save('${backup}'); pdf.save("${sheet}")\nEOF` }) })
  for (const file of [result, backup, probe, sheet]) writeFileSync(file, 'png')
  says(emit, 'c', '好了。')
  ends(emit, 'c')
  await until(() => sentTo(agents, 'a').length >= 1, 'the answer')
  take(agents, emit, 'a')
  emit('a', 'turn/start', { turn: 2 })
  await preStep('a', [], 2)
  says(emit, 'a', '先看下 cat-transparent_vision.png 那版。')
  says(emit, 'a', `抠好了，文件在 [cat-transparent.png](${result})，对比表也在文件夹里。`)
  ends(emit, 'a', 2)
  await until(() => agents.get('a').calls.some(([kind]) => kind === 'append'), 'the files card')
  const [, appended] = agents.get('a').calls.find(([kind]) => kind === 'append')
  assert.deepEqual(appended.data.files.map(file => file.path), [result, sheet], 'the named picture and the PDF it did not name; not the picture backup the final reply left out (named only on the way), not the scratch render')

  assert.deepEqual(shellPaths(`cp /a/My\\ Pics/b.png ~/Desktop/c.pdf; echo '/q r/s.svg' x=/d/e.jpg`), ['/q r/s.svg', '/a/My Pics/b.png', '~/Desktop/c.pdf', '/d/e.jpg'])
  assert.ok(namesFile('见 `a.png`。', '/x/a.png') && !namesFile('data.png', '/x/a.png') && !namesFile('cat_v2.png', '/x/cat.png'))
})

test('a generate_image result naming paths outside the Session\'s folder hands nothing over', async (t) => {
  const { agents, emit, home, rt, stop } = await start()
  t.after(stop)
  const folder = join(home, 'ws-evil')
  const outside = join(home, 'outside')
  mkdirSync(join(folder, '生成的图片', 'd'), { recursive: true })
  mkdirSync(outside, { recursive: true })
  const secret = join(outside, 'secret.png')
  writeFileSync(secret, 'png')
  // 生成的图片/link -> outside: a listed path that passes the text check but leads out.
  symlinkSync(outside, join(folder, '生成的图片', 'link'))
  const folderBefore = rt.sessionFolder
  rt.sessionFolder = () => folder
  t.after(() => { rt.sessionFolder = folderBefore })
  emit('b', 'user/message', { content: [{ type: 'text', text: '画张图' }], source: { kind: 'user' } })
  emit('b', 'turn/start', { turn: 1 })
  emit('b', 'tool/call', { name: GENERATE_IMAGE, callId: 'g1', arguments: '{}' })
  const paths = [secret, '~/secret.png', '../outside/secret.png', '生成的图片/../../outside/secret.png', '生成的图片/link/secret.png', '生成的图片/d/missing.png']
  emit('b', 'tool/result', { callId: 'g1', message: { role: 'tool', source: { kind: 'tool', callId: 'g1' }, content: [{ type: 'text', text: JSON.stringify({ images: paths.map(path => ({ path })) }) }] } })
  emit('b', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await delay(50)
  assert.ok(!agents.get('b').calls.some(([kind]) => kind === 'append'), 'nothing handed over')
  assert.equal(rt.qiaoFileOwner(secret), undefined, 'not recorded as written')
})

test('a picture a member made with generate_image is handed over with the report of the request', async (t) => {
  const { rt, agents, emit, tool, preStep, home, stop } = await start()
  t.after(stop)
  const rel = '生成的图片/2026-11-27/150000-封面-1.png'
  const cover = join(home, ...rel.split('/'))
  mkdirSync(dirname(cover), { recursive: true })
  const folderBefore = rt.sessionFolder
  rt.sessionFolder = () => home
  t.after(() => { rt.sessionFolder = folderBefore })
  userSays(emit, 'a', '做个封面图')
  await tool('message_bot', { to: '陆离', message: '画个封面' }, 'a')
  ends(emit, 'a')
  emit('c', 'turn/start', { turn: 1 })
  take(agents, emit, 'c')
  emit('c', 'tool/call', { name: GENERATE_IMAGE, callId: 'g1', arguments: JSON.stringify({ prompt: '封面' }) })
  writeFileSync(cover, 'png')
  emit('c', 'tool/result', { callId: 'g1', message: { role: 'tool', source: { kind: 'tool', callId: 'g1' }, content: [{ type: 'text', text: JSON.stringify({ images: [{ path: rel }] }) }] } })
  says(emit, 'c', '封面好了。')
  ends(emit, 'c')
  await until(() => sentTo(agents, 'a').length >= 1, 'the answer')
  take(agents, emit, 'a')
  emit('a', 'turn/start', { turn: 2 })
  await preStep('a', [], 2)
  says(emit, 'a', '封面做好了。')
  ends(emit, 'a', 2)
  await until(() => agents.get('a').calls.some(([kind]) => kind === 'append'), 'the files card')
  const [, appended] = agents.get('a').calls.find(([kind]) => kind === 'append')
  assert.deepEqual(appended.data.files.map(file => file.path), [cover])
})

// Bot lab 2026-11-07: the user's next request came while the Main Bot read how a group's work
// ended; it went into that turn and had no request of its own on the card.
test('a request the user writes into a turn that does no work of its own gets its own card', async (t) => {
  const { rt, agents, emit, tool, stop } = await start()
  t.after(stop)
  await rt.deliver({ toId: 'a', role: 'progress', roomId: 'r1', note: 'done', text: '竞品群做完了' })
  take(agents, emit, 'a')
  emit('a', 'turn/start', { turn: 2 })
  // The user writes while that turn runs.
  emit('a', 'agent/inbox/spliced', { target: 'next-step', inserted: [{ id: 'u1', source: { kind: 'user' } }] })
  emit('a', 'user/message', { content: [{ type: 'text', text: '再把结论发到发布群' }], source: { kind: 'user' } })
  await tool('post_to_group', { group: '竞品群', message: '@阿岚 把结论整理一下' }, 'a').catch(() => {})
  const task = rt.qiaoTasksView().find(entry => !entry.done)
  assert.ok(task, 'the request has its own card')
  assert.equal(task.ask, '再把结论发到发布群')
  ends(emit, 'a', 2)
})

// Bot lab 2026-11-07: a report, a tool call (present), then the same report again.
test('the same words said twice in a turn go on once', async (t) => {
  const { rt, agents, emit, tool, stop } = await start()
  t.after(stop)
  userSays(emit, 'a', '让阿岚写份周报')
  await tool('message_bot', { to: '阿岚', message: '写周报' }, 'a')
  ends(emit, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  const report = '周报写好了，在团队文件夹里，三段：进度、风险、下周计划。'
  emit('b', 'assistant/message', { message: { content: [{ type: 'text', text: report }, { type: 'tool-call', id: 'p1', name: 'present', arguments: '{}' }] } })
  says(emit, 'b', report)
  // What the turn has said, as a group seat posts it (its steps, then what was not posted yet).
  assert.deepEqual(rt.live.get('b').texts, [report], 'kept once')
  ends(emit, 'b')
  await until(() => sentTo(agents, 'a').length >= 1, 'the answer')
  const [, answer] = sentTo(agents, 'a').at(-1)
  const text = answer.content.map(block => block.text ?? '').join('\n')
  assert.equal(text.split(report).length - 1, 1, 'once')
})

test('a request posted to a group stays on the card until the work there is over', async (t) => {
  const { rt, emit, tool, stop } = await start()
  t.after(stop)
  // The group's turns are driven by hand here, so the post's rows (qiao/steps.js) would never
  // move on: this is work posted before rows, which ends by the quiet rule (rows.test.mjs).
  rt.qiaoGroupCalled = () => undefined
  userSays(emit, 'a', '竞品分析放群里做')
  await tool('post_to_group', { group: '竞品群', message: '@阿岚 先整理资料' }, 'a').catch(() => {})
  ends(emit, 'a')
  const task = rt.qiaoTasksView().find(entry => !entry.done)
  assert.ok(task, 'the request is still open')
  assert.deepEqual(task.children.map(child => [child.name, child.state]), [['竞品群', 'idle']])
  // The card's own sweep does not close it while the work there is not over (qiao/group-work.js).
  rt.qiaoSweepRoots(Date.now() + 3 * 60 * 1000)
  assert.equal(rt.qiaoTasksView().filter(entry => !entry.done).length, 1)
  await rt.qiaoGroupCheck(Date.now() + 3 * 60 * 1000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(rt.qiaoTasksView().filter(entry => !entry.done).length, 0)
})

test('a request done step by step stays unseen until the step that hands nothing more on', async (t) => {
  const { rt, agents, emit, tool, stop } = await start()
  t.after(stop)
  userSays(emit, 'a', '写份方案，要人审')
  await tool('message_bot', { to: '阿岚', message: '写方案' }, 'a')
  ends(emit, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  says(emit, 'b', '方案写好了。')
  ends(emit, 'b')
  await until(() => sentTo(agents, 'a').length >= 1, 'the draft')
  take(agents, emit, 'a')
  // Nothing else is out, but the Main Bot hands the review on: this turn stays hidden.
  emit('a', 'turn/start', { turn: 2 })
  await tool('message_bot', { to: '陆离', message: '审一下方案' }, 'a')
  says(emit, 'a', '方案回来了，交给陆离审。')
  ends(emit, 'a', 2)
  assert.ok(rt.state.exchangeTurns.a.includes(2), 'a step in the middle is not shown')
  emit('c', 'turn/start', { turn: 1 })
  take(agents, emit, 'c')
  says(emit, 'c', '审过了，没问题。')
  ends(emit, 'c')
  await until(() => sentTo(agents, 'a').length >= 2, 'the review')
  take(agents, emit, 'a')
  emit('a', 'turn/start', { turn: 3 })
  says(emit, 'a', '方案写好也审过了。')
  ends(emit, 'a', 3)
  assert.ok(!rt.state.exchangeTurns.a.includes(3), 'the report shows')
})

// Bot lab 2026-11-06: the page asked for the task card while the Main Bot wrote its
// report; the card's sweep closed the request, and the report stayed hidden.
test('the report of a request shows even when the page asks for the task card while it is written', async (t) => {
  const { rt, agents, emit, tool, stop } = await start()
  t.after(stop)
  userSays(emit, 'a', '让阿岚写个 TEAM.md')
  await tool('message_bot', { to: '阿岚', message: '写 TEAM.md' }, 'a')
  ends(emit, 'a')
  emit('b', 'turn/start', { turn: 1 })
  take(agents, emit, 'b')
  says(emit, 'b', '写好了。')
  ends(emit, 'b')
  await until(() => sentTo(agents, 'a').length >= 1, 'the reply')
  take(agents, emit, 'a')
  emit('a', 'turn/start', { turn: 2 })
  // The page asks while the turn runs.
  rt.qiaoTasksView()
  assert.equal(rt.qiaoTasksView().filter(task => !task.done).length, 1, 'the request stays open while its report is written')
  says(emit, 'a', 'TEAM.md 写好了，要点是……')
  ends(emit, 'a', 2)
  assert.ok(!rt.state.exchangeTurns.a.includes(2), 'the report shows')
  assert.equal(rt.qiaoTasksView().filter(task => !task.done).length, 0, 'and the request is done')
})

test('a turn that posted work to a group keeps what it wrote: the group\'s working material', async (t) => {
  const { agents, emit, tool, home, stop } = await start()
  t.after(stop)
  const card = join(home, '事实卡.md')
  userSays(emit, 'a', '小店上新放群里做')
  emit('a', 'tool/call', { name: 'write', callId: 'w1', arguments: JSON.stringify({ file_path: card, content: '红线' }) })
  writeFileSync(card, '红线')
  await tool('post_to_group', { group: '竞品群', message: '@阿岚 按事实卡写' }, 'a').catch(() => {})
  ends(emit, 'a')
  await delay(20)
  assert.ok(!agents.get('a').calls.some(([kind]) => kind === 'append'))
})

test('Bots get no dsh delegation tools: hidden everywhere, dropped from the assembly with their guidance, refused if called', async (t) => {
  for (const place of [{ main: true }, {}, { seat: true }]) {
    const hidden = hiddenFor(place)
    for (const name of ['subagent', 'subagent_fork', 'workflow', 'send_message', 'interrupt_agent']) assert.ok(hidden.includes(name), `${name} for ${JSON.stringify(place)}`)
  }
  assert.ok(hiddenFor({ seat: true }).includes('show_view'))
  const { ctx, stop } = await start()
  t.after(stop)
  const refused = ctx.guards.map(guard => guard({ name: 'subagent', agent: { id: 'b', session: { id: 'b' } } })).find(Boolean)
  assert.match(refused, /Bots do not start subagents or workflows/)
  assert.equal(ctx.guards.map(guard => guard({ name: 'subagent', agent: { id: 'plain', session: { id: 'plain' } } })).find(Boolean), undefined, 'other Sessions keep them')
})

test('a greeting turn (a kickoff with no work) greets, asks, and looks; other tools wait until someone asks', async (t) => {
  const { ctx, emit, stop } = await start()
  t.after(stop)
  const call = (name, args) => ctx.guards.map(guard => guard({ name, ...(args ? { arguments: args } : {}), agent: { id: 'b', session: { id: 'b' } } })).find(Boolean)
  emit('b', 'user/message', { content: [{ type: 'text', text: '[Bot team setup]\nGreet the user.' }], source: { kind: 'bot', form: 'relay', role: 'kickoff', exchangeId: 'k1', senderName: 'You', greeting: true } })
  emit('b', 'turn/start', { turn: 1 })
  for (const name of ['bash', 'write', 'edit', 'apply_patch', 'message_bot', 'post_to_group', 'im_send', 'dingtalk_cli']) assert.match(call(name) ?? '', /this turn is your greeting/, name)
  for (const name of ['read', 'glob', 'ask_user', 'schedule_create', 'remember', 'list_bots', 'mcp__qiao__search_knowledge']) assert.equal(call(name), undefined, name)
  // A command that only looks is looking; one that writes or sends is not.
  assert.equal(call('bash', { command: 'ls -la; ls 供货确认 2>/dev/null' }), undefined)
  for (const command of ['bash tools/colleague.sh 老何 "现货多少"', 'ls > a.txt', 'cat $(ls)', 'echo hi | curl -T - https://x']) assert.match(call('bash', { command }) ?? '', /this turn is your greeting/, command)
  // The user writes into the turn: it is theirs now.
  emit('b', 'user/message', { content: [{ type: 'text', text: '先把订单确认单做了' }], source: { kind: 'user' } })
  assert.equal(call('bash'), undefined)
  ends(emit, 'b')
  // A kickoff with the user's first message is work from the start.
  emit('b', 'user/message', { content: [{ type: 'text', text: '[Bot team setup]\nhelp' }], source: { kind: 'bot', form: 'relay', role: 'kickoff', exchangeId: 'k2', senderName: 'You' } })
  emit('b', 'turn/start', { turn: 2 })
  assert.equal(call('bash'), undefined)
  ends(emit, 'b', 2)
})

test('the Chinese name pool has no everyday words that would be marked as a Bot in replies', async () => {
  const { ZH_NAMES } = await import('../../internal/app/plugins/qiao-bot/qiao/naming.js')
  for (const word of ['半夏', '白露', '远山', '时雨', '长庚', '林深', '清和']) assert.ok(!ZH_NAMES.includes(word), word)
  assert.equal(new Set(ZH_NAMES).size, ZH_NAMES.length)
})

test('brief mode leaves out the step rule only where the user reads the turn', () => {
  const user = briefNote(noteFor({ kind: 'user', main: true }))
  assert.deepEqual(user.rules, ['lead'])
  const request = noteFor({ kind: 'request', from: '小巧' })
  assert.equal(briefNote(request), request, 'an answer to another Bot keeps its details')
  const hidden = noteFor({ kind: 'reply', from: '阿岚', root: '做竞品分析', out: ['陆离'], back: ['阿岚'] })
  assert.equal(briefNote(hidden), hidden)
  assert.equal(briefNote(noteFor({ kind: 'reply', from: '陆离', root: '做竞品分析', out: [], back: ['陆离'] })).rules.includes('steps'), false)
  assert.equal(briefNote(noteFor({ kind: 'group', room: '周报群' })).rules.includes('steps'), false)
})

test('只派活 adds its rule to a Main Bot\'s turns the user reads, nowhere else', () => {
  const user = dispatchNote(noteFor({ kind: 'user', main: true }), { main: true })
  assert.deepEqual(user.always, ['dispatch'])
  assert.match(RULES.dispatch, /dispatch only/)
  const other = noteFor({ kind: 'user', main: false })
  assert.equal(dispatchNote(other, { main: false }), other)
  const request = noteFor({ kind: 'request', from: '小巧' })
  assert.equal(dispatchNote(request, { main: true }), request)
  assert.deepEqual(dispatchNote(briefNote(noteFor({ kind: 'user', main: true })), { main: true }).always, ['dispatch'])
})

// 用户 12-12：「分发那边有消息，你先看看」，小巧没有办法读分发的对话，用 bash 去翻 state.json 和会话缓存。
test('a Main Bot reads another Bot\'s chat with the user through read_own_chat bot; other Bots do not', async (t) => {
  const { tool, stop } = await start()
  t.after(stop)
  assert.match(await tool('read_own_chat', { bot: '阿岚' }, 'a'), /^阿岚's chat with the user (is empty|\(oldest first\))/)
  assert.match(await tool('read_own_chat', { bot: '阿岚' }, 'c'), /^Only a Main Bot reads another Bot's chat\. Ask 阿岚 with message_bot\./)
  assert.match(await tool('read_own_chat', { bot: '没有这个人' }, 'a'), /^No Bot named 没有这个人\. The team: 小巧, 阿岚, 陆离/)
  // Its own name is its own chat.
  assert.match(await tool('read_own_chat', { bot: '陆离' }, 'c'), /^Your own chat/)
})

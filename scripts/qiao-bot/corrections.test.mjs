// Learning preferences from the user's corrections (corrections spec 2026-11-27 §1, qiao/corrections.js).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/corrections.test.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { correctionsRequest, effortStep, install, leadStep, parseCorrections, prefProblem, saysForLater } from '../../internal/app/plugins/qiao-bot/qiao/corrections.js'

const DAY = 24 * 60 * 60_000

// A host with two Bots: m1 leads the team, b2 does work. `reply`: the review model's answer,
// or a function of the request.
function host({ reply = '{"items":[]}', prefs = {}, home = mkdtempSync(join(tmpdir(), 'qiao-corr-')) } = {}) {
  const listeners = new Map()
  const disposers = []
  const ctx = {
    on(name, listener) { listeners.set(name, [...(listeners.get(name) ?? []), listener]) },
    effect(execute) { const dispose = execute(); if (typeof dispose === 'function') disposers.push(dispose) },
  }
  const state = {
    mainBotIds: ['m1'],
    prefs,
    bots: {
      m1: { id: 'm1', name: '小巧', role: '安排', model: 'p/m', permission: 'ask' },
      b2: { id: 'b2', name: '小写', role: '写作', model: 'p/m', permission: 'ask', effort: 'high' },
    },
    qiaoSteps: {},
  }
  const lines = { 'chat-m1': [], 'chat-b2': [] }
  const memory = { team: [], own: {} }
  const shots = []
  const counts = []
  const updates = []
  const checks = []
  const clock = { now: 10_000_000_000 }
  const rt = {
    ctx, state, home,
    config: { now: () => clock.now, correctionsTimes: { tickMs: 1e9 } },
    readOnly: () => undefined,
    warn() {},
    botOf: id => state.bots[id],
    chatOf: id => `chat-${id}`,
    chatOwners: new Map([['chat-m1', 'm1'], ['chat-b2', 'b2']]),
    isBotSession: id => typeof id === 'string' && id.startsWith('chat-'),
    isMain: id => state.mainBotIds.includes(id),
    workView: () => ({}),
    sessionFolder: () => home,
    uiLanguage: () => undefined,
    async* partLines(sessionId) {
      for (const line of [...(lines[sessionId] ?? [])].reverse()) yield line
    },
    async botShot(bot, system, text, tag, budgets, options) {
      shots.push({ bot, system, text, options })
      return typeof reply === 'function' ? reply(text) : reply
    },
    memoryTidyKit: {
      TEAM: { kind: 'team' },
      ownScope: botId => ({ kind: 'bot', botId }),
      today: () => '2026-11-27',
      labelOf: () => 'memory',
      async addEntry({ scope, text, topic }) {
        const list = scope.kind === 'team' ? memory.team : (memory.own[scope.botId] ??= [])
        list.push({ text, topic })
        return { changed: true }
      },
      async removeEntry({ scope, match, actor }) {
        const list = scope.kind === 'team' ? memory.team : (memory.own[scope.botId] ??= [])
        const at = list.findIndex(entry => entry.text === match)
        if (at === -1) throw Object.assign(new Error('No entry in memory matches'), { code: 'memory/no-match' })
        list.splice(at, 1)
        return { changed: true, actor }
      },
    },
    async reasoningOf() {
      return { efforts: [{ id: 'off', name: '不思考' }, { id: 'low', name: '低' }, { id: 'high', name: '高' }, { id: 'max', name: '最高' }] }
    },
    async updateBot(id, patch) {
      updates.push({ id, patch })
      const bot = state.bots[id]
      for (const key of Object.keys(patch)) if (!['effort', 'lead'].includes(key)) throw new Error(`unexpected ${key}`)
      if (patch.effort !== undefined) { if (patch.effort === null) delete bot.effort; else bot.effort = patch.effort }
      if (patch.lead !== undefined) bot.lead = patch.lead === null ? 'auto' : patch.lead
      return bot
    },
    async save() {},
    qiaoInsightsCorrection: (what, key) => counts.push(key === undefined ? what : `${what}.${key}`),
    qiaoSuggestBrief: botId => { counts.push(`brief-card.${botId}`); return true },
    // The memory tidy's check after a write (qiao/memory-tidy.js memoryConflictCheck).
    async memoryConflictCheck(asked) { checks.push(asked); return 0 },
  }
  install(rt)
  const emit = (name, ...args) => { for (const listener of listeners.get(name) ?? []) listener(...args) }
  const said = (sessionId, text, kind = 'user') => {
    lines[sessionId].push({ text: kind === 'user' ? `User: ${text}` : text, who: kind === 'user' ? 'user' : 'bot', time: clock.now })
    emit('session/event', { id: sessionId }, { type: 'user/message', data: { source: { kind }, content: [{ type: 'text', text }] } })
  }
  const botSaid = (sessionId, text) => lines[sessionId].push({ text, who: 'bot', time: clock.now })
  const later = (ms = 120_000) => { clock.now += ms }
  const done = () => Promise.allSettled(disposers.map(dispose => dispose())).then(() => rmSync(home, { recursive: true, force: true }))
  const dispose = () => Promise.allSettled(disposers.splice(0).map(run => run()))
  return { rt, state, lines, memory, shots, counts, updates, checks, clock, emit, said, botSaid, later, done, dispose, home }
}

const answer = items => JSON.stringify({ items })

test('the sieve for said: words for later, not ordinary requests', () => {
  assert.equal(saysForLater('以后汇报先说结论'), true)
  assert.equal(saysForLater('别再给我发英文了'), true)
  assert.equal(saysForLater("Don't add emojis again"), true)
  assert.equal(saysForLater('From now on, keep it short'), true)
  assert.equal(saysForLater('帮我写一份周报'), false)
  assert.equal(saysForLater('please fix the login page'), false)
})

test('the host marks moments it can see, and not in turns a schedule opened', async () => {
  const h = host()
  // said, in the Bot's own chat
  h.said('chat-b2', '以后表格都用中文表头')
  // a stop: dsh's Stop ends the user's turn as aborted by the user
  h.later()
  h.emit('session/event', { id: 'chat-b2' }, { type: 'turn/start' })
  h.said('chat-b2', '写个总结')
  h.emit('session/event', { id: 'chat-b2' }, { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  // a turn a schedule opened, stopped: not marked
  h.later()
  h.emit('session/event', { id: 'chat-m1' }, { type: 'turn/start' })
  h.emit('session/event', { id: 'chat-m1' }, { type: 'user/message', data: { source: { kind: 'schedule' }, content: [{ type: 'text', text: '[SCHEDULE REMINDER]' }] } })
  h.emit('session/event', { id: 'chat-m1' }, { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  // a host stop nobody pressed (a Bot's stop_bot): not marked
  h.emit('session/event', { id: 'chat-m1' }, { type: 'turn/start' })
  h.said('chat-m1', '查一下天气')
  h.emit('session/event', { id: 'chat-m1' }, { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'ds-bot/stopped' } } } })
  // the same after a Stop button: marked
  h.later()
  h.emit('session/event', { id: 'chat-m1' }, { type: 'turn/start' })
  h.said('chat-m1', '查一下汇率')
  h.rt.qiaoInsightsStop('button')
  h.emit('session/event', { id: 'chat-m1' }, { type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind: 'hook', reason: 'ds-bot/stopped' } } } })
  // an undo of a §40 skill update (learning.js calls this)
  h.later()
  h.rt.qiaoCorrectionMark('b2', 'undo', { detail: 'its update of the skill release-checks' })
  assert.deepEqual(h.counts.filter(item => item.startsWith('marked.')), ['marked.said', 'marked.stop', 'marked.stop', 'marked.undo'])
  // prefs.corrections false: nothing is marked
  h.state.prefs.corrections = false
  h.said('chat-b2', '以后不要用表格')
  assert.equal(h.counts.filter(item => item === 'marked.said').length, 1)
  await h.done()
})

test('a redo on the task board marks the Bot whose part it was', async () => {
  const listeners = []
  const h = host()
  // install wraps qiaoRedoStep only when it exists: a second host with one.
  const rt = { ...h.rt, ctx: { on: () => {}, effect: () => {} }, qiaoRedoStep: async () => ({ ok: true }) }
  rt.state.qiaoSteps.t1 = [{ id: 's1', botId: 'b2' }]
  rt.qiaoInsightsCorrection = what => listeners.push(what)
  install(rt)
  assert.deepEqual(await rt.qiaoRedoStep('t1', 's1', ''), { ok: true })
  assert.deepEqual(listeners, ['marked'])
  await h.done()
})

test('edit: a file the Bot wrote changed outside its turn is marked once; a Bot\'s own rewrite is not', async () => {
  const h = host()
  const file = join(h.home, 'notes.md')
  writeFileSync(file, 'v1')
  h.emit('tools/result', { name: 'write', arguments: { file_path: file }, agent: { id: 'chat-b2', session: { id: 'chat-b2' } } }, {})
  // the Bot's turn ends: whatever it left is the Bot's
  writeFileSync(file, 'v2 by a command')
  h.emit('agent/status', { agent: { id: 'chat-b2' }, status: 'idle' })
  h.said('chat-b2', '好的')
  assert.equal(h.counts.filter(item => item === 'marked.edit').length, 0)
  // the user changes it, then writes
  h.later()
  writeFileSync(file, 'v3 by the user')
  h.said('chat-b2', '我改了一下')
  h.later()
  h.said('chat-b2', '再看看')
  assert.equal(h.counts.filter(item => item === 'marked.edit').length, 1)
  // a subagent's write is not tracked
  const other = join(h.home, 'other.md')
  writeFileSync(other, 'a')
  h.emit('tools/result', { name: 'write', arguments: { file_path: other }, agent: { id: 'sub', session: { id: 'sub', header: { parentSession: 'chat-b2' } } } }, {})
  writeFileSync(other, 'b')
  h.later()
  h.said('chat-b2', '继续')
  assert.equal(h.counts.filter(item => item === 'marked.edit').length, 1)
  await h.done()
})

test('the host filter: secrets, paths, versions, dates, turned-down ideas, unknown refs, lead settings of a Bot that does not lead', () => {
  assert.equal(prefProblem('汇报先给结论'), undefined)
  assert.equal(prefProblem('密码是 hunter2'), 'secret')
  assert.equal(prefProblem('Use key sk-abcdefghijklmnopqrstuvwxyz'), 'secret')
  assert.equal(prefProblem('结果放到 /Users/me/out 目录'), 'path')
  assert.equal(prefProblem('先改 report.docx'), 'path')
  assert.equal(prefProblem('用 v2.3 的接口'), 'version')
  assert.equal(prefProblem('2026-11-30 前交'), 'date')
  assert.equal(prefProblem('11月30日前交'), 'date')
  const reply = '```json\n' + answer([
    { i: 1, answer: 'pref', text: '汇报先给结论', why: '用户说看不到重点', scope: 'user', explicit: false },
    { i: 2, answer: 'pref', text: '文件放到 /tmp/x 里', why: '', scope: 'bot' },
    { i: 3, answer: 'pref', text: '回复用英文', why: '', scope: 'user' },
    { i: 4, answer: 'same', ref: 9 },
    { i: 5, answer: 'setting', setting: 'lead_more_dispatch' },
    { i: 6, answer: 'setting', setting: 'permission_full' },
    { i: 7, answer: 'same', ref: 1 },
    { i: 7, answer: 'pref', text: 'dup' },
    { i: 99, answer: 'none' },
    { i: 8, answer: 'setting', setting: 'effort_down' },
  ]) + '\n```'
  const items = parseCorrections(reply, { count: 8, prefs: [{ n: 1, state: 'pending', text: '表格用中文表头' }], rejected: ['回复用英文'], lead: false })
  assert.deepEqual(items.map(item => [item.i, item.answer, item.dropped ?? null]), [
    [1, 'pref', null], [2, 'none', 'path'], [3, 'none', 'turned down'], [4, 'none', 'unknown ref'],
    [5, 'none', 'not in the table'], [6, 'none', 'not in the table'], [7, 'same', null], [8, 'setting', null],
  ])
  assert.equal(items[0].scope, 'user')
  assert.equal(parseCorrections(answer([{ i: 1, answer: 'setting', setting: 'lead_more_self' }]), { count: 1, lead: true })[0].setting, 'lead_more_self')
  assert.deepEqual(parseCorrections('not json', { count: 2 }), [])
})

test('the request: numbered preferences, turned-down ideas, moments with their place marked', () => {
  const text = correctionsRequest({
    bot: { name: '小写', role: '写作' },
    prefs: [{ n: 1, state: 'pending', text: 'A' }, { n: 2, state: 'active', text: 'B' }],
    rejected: ['C'],
    moments: [{ kind: 'stop', lines: [{ text: 'User: 写' }, { text: 'Bot: 好', after: true }] }],
    language: 'Chinese (简体中文)',
  })
  assert.match(text, /1\. \[pending\] A/)
  assert.match(text, /2\. \[kept\] B/)
  assert.match(text, /never again:\n- C/)
  assert.match(text, /User: 写\n>>> here the user stopped the Bot's work\nBot: 好/)
})

test('steps: thinking levels and the way of working move one place and stop at the ends', () => {
  const efforts = [{ id: 'high' }, { id: 'off' }, { id: 'low' }, { id: 'reflex' }]
  assert.equal(effortStep(efforts, 'low', false), 'off')
  assert.equal(effortStep(efforts, 'low', true), 'high')
  assert.equal(effortStep(efforts, 'high', true), undefined)
  assert.equal(effortStep(efforts, 'reflex', true), undefined)
  assert.equal(leadStep('', true), 'dispatch')
  assert.equal(leadStep('dispatch', true), 'strict')
  assert.equal(leadStep('strict', true), undefined)
  assert.equal(leadStep('auto', false), undefined)
})

test('a new preference waits; the same again makes it active, written to the user memory with a status line', async () => {
  let round = 0
  const h = host({ reply: () => (++round === 1
    ? answer([{ i: 1, answer: 'pref', text: '汇报先给结论', why: '用户要先看结果', scope: 'user' }])
    : answer([{ i: 1, answer: 'same', ref: 1 }])) })
  h.botSaid('chat-b2', '这是一份很长的过程说明')
  h.later()
  h.said('chat-b2', '以后先说结论')
  assert.equal(await h.rt.qiaoCorrectionsRun('b2'), 0)
  assert.equal(h.memory.team.length, 0)
  assert.match(h.shots[0].text, /Listed preferences: none yet/)
  assert.match(h.shots[0].text, /User: 以后先说结论\n>>> here/)
  // A moment reviewed is not read again.
  assert.equal(await h.rt.qiaoCorrectionsRun('b2'), 0)
  assert.equal(h.shots.length, 1)
  h.later()
  h.said('chat-b2', '别再写这么长的过程了，下次直接给结果')
  assert.equal(await h.rt.qiaoCorrectionsRun('b2'), 1)
  assert.match(h.shots[1].text, /1\. \[pending\] 汇报先给结论/)
  assert.deepEqual(h.memory.team, [{ text: '汇报先给结论（用户要先看结果）', topic: 'preference' }])
  const lines = h.rt.qiaoCorrectionsView().b2
  assert.equal(lines.length, 1)
  assert.equal(lines[0].kind, 'correction-pref')
  assert.equal(lines[0].where, 'user')
  // Seen again once active: counted, nothing written.
  round = 1
  h.later()
  h.said('chat-b2', '以后都先说结论')
  await h.rt.qiaoCorrectionsRun('b2')
  assert.match(h.shots[2].text, /1\. \[kept\] 汇报先给结论/)
  assert.equal(h.memory.team.length, 1)
  assert.ok(h.counts.includes('repeatAfterActive'))
  assert.deepEqual(h.counts.filter(item => item.startsWith('verdicts.')), ['verdicts.pref', 'verdicts.same', 'verdicts.same'])
  await h.done()
})

test('explicit goes active at once, into the Bot\'s own memory when it is about the work; undo removes it and the idea never comes back', async () => {
  const h = host({ reply: answer([{ i: 1, answer: 'pref', text: '改完代码先跑测试再汇报', why: '用户说过每次都要', scope: 'bot', explicit: true }]) })
  h.said('chat-b2', '以后每次都先跑测试')
  assert.equal(await h.rt.qiaoCorrectionsRun('b2'), 1)
  assert.deepEqual(h.memory.own.b2, [{ text: '改完代码先跑测试再汇报（用户说过每次都要）', topic: undefined }])
  const [line] = h.rt.qiaoCorrectionsView().b2
  await assert.rejects(h.rt.qiaoCorrectionsUndo(line.id, { device: 'phone' }), /computer itself/)
  assert.deepEqual(await h.rt.qiaoCorrectionsUndo(line.id), { undone: true })
  assert.deepEqual(h.memory.own.b2, [])
  assert.equal(h.rt.qiaoCorrectionsView().b2[0].undone, true)
  await assert.rejects(h.rt.qiaoCorrectionsUndo(line.id), /already undone/)
  // The undo is itself a correction; the idea is listed as turned down, and the host drops it.
  assert.ok(h.counts.includes('marked.undo'))
  assert.ok(h.counts.includes('undone'))
  h.later()
  h.said('chat-b2', '以后每次都先跑测试')
  assert.equal(await h.rt.qiaoCorrectionsRun('b2'), 0)
  assert.match(h.shots.at(-1).text, /never again:\n- 改完代码先跑测试再汇报/)
  assert.deepEqual(h.memory.own.b2, [])
  await h.done()
})

test('a setting said twice changes it, with a status line whose undo puts the value back; permissions never change', async () => {
  const h = host({ reply: answer([{ i: 1, answer: 'setting', setting: 'effort_down' }]) })
  h.said('chat-b2', '别想那么久，下次直接做')
  assert.equal(await h.rt.qiaoCorrectionsRun('b2'), 0)
  assert.equal(h.state.bots.b2.effort, 'high')
  h.later()
  h.said('chat-b2', '以后直接做，别想了')
  assert.equal(await h.rt.qiaoCorrectionsRun('b2'), 1)
  assert.equal(h.state.bots.b2.effort, 'low')
  assert.deepEqual(h.updates, [{ id: 'b2', patch: { effort: 'low' } }])
  const [line] = h.rt.qiaoCorrectionsView().b2
  assert.deepEqual([line.field, line.before, line.after, line.beforeName, line.afterName], ['effort', 'high', 'low', '高', '低'])
  await h.rt.qiaoCorrectionsUndo(line.id)
  assert.equal(h.state.bots.b2.effort, 'high')
  // Undone: the same change is never made again on its own.
  h.later(); h.said('chat-b2', '以后别想那么久'); await h.rt.qiaoCorrectionsRun('b2')
  h.later(); h.said('chat-b2', '下次别想那么久'); await h.rt.qiaoCorrectionsRun('b2')
  assert.equal(h.state.bots.b2.effort, 'high')
  for (const bot of Object.values(h.state.bots)) assert.equal(bot.permission, 'ask')
  assert.ok(h.updates.every(update => Object.keys(update.patch).every(key => key === 'effort' || key === 'lead')))
  await h.done()
})

test('the way of working of a Bot that leads moves one place; a hand change in settings stands and refuses the undo', async () => {
  const h = host({ reply: answer([{ i: 1, answer: 'setting', setting: 'lead_more_dispatch' }]) })
  h.said('chat-m1', '以后别自己做，派给他们')
  await h.rt.qiaoCorrectionsRun('m1')
  h.later()
  h.said('chat-m1', '下次别自己做')
  assert.equal(await h.rt.qiaoCorrectionsRun('m1'), 1)
  // unset was 少干活 (dispatch); one place on is 只派活
  assert.equal(h.state.bots.m1.lead, 'strict')
  const [line] = h.rt.qiaoCorrectionsView().m1
  assert.deepEqual([line.field, line.before, line.beforeLevel, line.after], ['lead', null, 'dispatch', 'strict'])
  // The user sets it by hand: the undo would undo them, so it is refused.
  h.state.bots.m1.lead = 'auto'
  await assert.rejects(h.rt.qiaoCorrectionsUndo(line.id), /changed since this change/)
  assert.equal(h.state.bots.m1.lead, 'auto')
  // And no more automatic steps of that setting.
  h.later(); h.said('chat-m1', '以后派给他们'); await h.rt.qiaoCorrectionsRun('m1')
  h.later(); h.said('chat-m1', '以后都派给他们'); await h.rt.qiaoCorrectionsRun('m1')
  assert.equal(h.state.bots.m1.lead, 'auto')
  await h.done()
})

test('an undo of a way of working the Bot had no value for clears it again', async () => {
  const h = host({ reply: answer([{ i: 1, answer: 'setting', setting: 'lead_more_self' }]) })
  h.said('chat-m1', '以后你自己做就行'); await h.rt.qiaoCorrectionsRun('m1')
  h.later(); h.said('chat-m1', '下次你自己做'); await h.rt.qiaoCorrectionsRun('m1')
  assert.equal(h.state.bots.m1.lead, 'auto')
  await h.rt.qiaoCorrectionsUndo(h.rt.qiaoCorrectionsView().m1[0].id)
  assert.equal(h.state.bots.m1.lead, undefined)
  await h.done()
})

test('brief said twice puts up the suggestion card, once in 30 days, and changes nothing', async () => {
  const h = host({ reply: answer([{ i: 1, answer: 'setting', setting: 'brief' }]) })
  for (let n = 0; n < 4; n += 1) {
    h.later()
    h.said('chat-b2', '以后不用每步都告诉我')
    await h.rt.qiaoCorrectionsRun('b2')
  }
  assert.deepEqual(h.counts.filter(item => item.startsWith('brief-card')), ['brief-card.b2'])
  assert.equal(h.state.prefs.brief, undefined)
  assert.equal(h.rt.qiaoCorrectionsView().b2, undefined)
  await h.done()
})

test('a pending preference not seen for 30 days goes', async () => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-corr-'))
  mkdirSync(join(home, 'corrections', 'b2'), { recursive: true })
  writeFileSync(join(home, 'corrections', 'b2', 'prefs-learned.json'), JSON.stringify({
    next: 1, through: 0,
    pending: [{ id: 'old', text: '旧的偏好', scope: 'bot', at: 10_000_000_000 - 31 * DAY, lastAt: 10_000_000_000 - 31 * DAY }, { id: 'new', text: '新的偏好', scope: 'bot', at: 10_000_000_000 - DAY, lastAt: 10_000_000_000 - DAY }],
  }))
  const h = host({ home, reply: answer([{ i: 1, answer: 'none' }]) })
  h.said('chat-b2', '以后再说')
  await h.rt.qiaoCorrectionsRun('b2')
  assert.doesNotMatch(h.shots[0].text, /旧的偏好/)
  assert.match(h.shots[0].text, /1\. \[pending\] 新的偏好/)
  assert.deepEqual(h.counts.filter(item => item.startsWith('noneBy')), ['noneBy.said'])
  await h.done()
})

test('the user\'s next message makes the review give way: nothing written, the moment waits', async () => {
  let h
  h = host({ reply: () => {
    h.said('chat-m1', '新的请求')
    return answer([{ i: 1, answer: 'pref', text: '先给结论', scope: 'user', explicit: true }])
  } })
  h.said('chat-b2', '以后先给结论')
  assert.equal(await h.rt.qiaoCorrectionsRun('b2'), 0)
  assert.equal(h.memory.team.length, 0)
  assert.equal(h.shots.at(-1).options.signal.aborted, true)
  // Read again next time.
  h.later()
  await h.rt.qiaoCorrectionsRun('b2')
  assert.match(h.shots.at(-1).text, /以后先给结论/)
  await h.done()
})

test('one background review at a time: the lock learning.js shares', async () => {
  const h = host({ reply: answer([]) })
  h.said('chat-b2', '以后先给结论')
  h.rt.qiaoReviewLock.holder = 'learning'
  assert.equal(await h.rt.qiaoCorrectionsRun('b2'), 0)
  assert.equal(h.shots.length, 0)
  h.rt.qiaoReviewLock.holder = undefined
  await h.rt.qiaoCorrectionsRun('b2')
  assert.equal(h.shots.length, 1)
  assert.equal(h.rt.qiaoReviewLock.holder, undefined)
  await h.done()
})

// The status line's words (dsh-qiao-bot client.js correctionText, correctionsOf). The client's own
// harness (preview-labels.test.mjs) loads the whole file; these two are read out of it alone.
test('the client: a status line per change, in the Bot\'s own chat, from the first message read on', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../../internal/app/plugins/dsh-qiao-bot/client.js', import.meta.url), 'utf8')
  const pick = name => new RegExp(`\\n\\t\\tfunction ${name}\\([\\s\\S]*?\\n\\t\\t}\\n`).exec(source)[0]
  // eslint-disable-next-line no-new-func
  const make = new Function('msOf', `const correctionCache = new Map();${pick('correctionsOf')}${pick('correctionText')}return { correctionsOf, correctionText };`)
  const { correctionsOf, correctionText } = make(time => (typeof time === 'number' ? time : Date.parse(time)))
  const words = { 'corr.pref': '{name}记下了一条偏好', 'corr.prefUndone': '{name}记下了一条偏好 · 已撤销', 'corr.effort': '{name}的思考档位改成了「{after}」', 'corr.lead': '{name}的工作方式改成了「{after}」', 'corr.default': '默认', 'lead.strict': '只派活', 'lead.dispatch': '少干活' }
  const t = (key, vars = {}) => (words[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? '')
  const bot = { id: 'b2', name: '小写' }
  assert.deepEqual(correctionText(t, bot, { kind: 'correction-pref', entry: '先给结论' }), { text: '小写记下了一条偏好', diff: '+ 先给结论' })
  assert.equal(correctionText(t, bot, { kind: 'correction-pref', entry: 'x', undone: true }).text, '小写记下了一条偏好 · 已撤销')
  assert.deepEqual(correctionText(t, bot, { kind: 'correction-setting', field: 'effort', beforeName: '高', afterName: '低', after: 'low' }), { text: '小写的思考档位改成了「低」', diff: '− 高\n+ 低' })
  assert.deepEqual(correctionText(t, bot, { kind: 'correction-setting', field: 'lead', beforeLevel: 'dispatch', after: 'strict' }), { text: '小写的工作方式改成了「只派活」', diff: '− 少干活\n+ 只派活' })
  const live = { corrections: { b2: [{ id: 'a', kind: 'correction-pref', at: 100 }, { id: 'b', kind: 'correction-setting', at: 300 }, { id: 'c', kind: 'skill-update', at: 400 }] } }
  assert.deepEqual(correctionsOf(live, bot, { cursor: 'x', items: [{ time: 200 }] }).map(row => row.line.id), ['b'])
  assert.deepEqual(correctionsOf(live, bot, { cursor: null, items: [] }).map(row => [row.kind, row.time]), [['correction', 100], ['correction', 300]])
})

const gate = () => {
  let open
  const shut = new Promise(resolve => { open = resolve })
  return { shut, open }
}

test('the host closing while a preference is written still saves its status line, and its undo works after a restart', async () => {
  const reply = answer([{ i: 1, answer: 'pref', text: '汇报先给结论', scope: 'user', explicit: true }])
  const h = host({ reply })
  const wait = gate()
  const add = h.rt.memoryTidyKit.addEntry
  h.rt.memoryTidyKit.addEntry = async (...args) => { await wait.shut; return add(...args) }
  h.said('chat-b2', '以后都先给结论')
  const running = h.rt.qiaoCorrectionsRun('b2')
  await new Promise(resolve => setImmediate(resolve))
  const closed = h.dispose()
  wait.open()
  assert.equal(await running, 1)
  await closed
  const again = host({ home: h.home, reply })
  const [line] = again.rt.qiaoCorrectionsView().b2
  assert.equal(line.kind, 'correction-pref')
  assert.deepEqual(await again.rt.qiaoCorrectionsUndo(line.id), { undone: true })
  await again.done()
})

test('the host closing during an undo still saves it: the change is not made again', async () => {
  const h = host({ reply: answer([{ i: 1, answer: 'setting', setting: 'effort_down' }]) })
  h.said('chat-b2', '以后别想那么久'); await h.rt.qiaoCorrectionsRun('b2')
  h.later(); h.said('chat-b2', '下次直接做'); await h.rt.qiaoCorrectionsRun('b2')
  const [line] = h.rt.qiaoCorrectionsView().b2
  const wait = gate()
  const update = h.rt.updateBot
  h.rt.updateBot = async (...args) => { await wait.shut; return update(...args) }
  const undoing = h.rt.qiaoCorrectionsUndo(line.id)
  await new Promise(resolve => setImmediate(resolve))
  const closed = h.dispose()
  wait.open()
  await undoing
  await closed
  const saved = JSON.parse(readFileSync(join(h.home, 'corrections', 'b2', 'prefs-learned.json'), 'utf8'))
  assert.equal(saved.settings.blocked.effort_down, true)
  assert.equal(saved.lines.find(entry => entry.id === line.id).undone, true)
  await h.done()
})

test('a brief suggestion not shown (the user said no to the card lately) is not counted', async () => {
  const h = host({ reply: answer([{ i: 1, answer: 'setting', setting: 'brief' }]) })
  h.rt.qiaoSuggestBrief = () => false
  h.said('chat-b2', '以后不用每步都说'); await h.rt.qiaoCorrectionsRun('b2')
  h.later(); h.said('chat-b2', '下次不用每步都说'); await h.rt.qiaoCorrectionsRun('b2')
  assert.equal(h.counts.filter(item => item === 'settings.brief').length, 0)
  await h.done()
})

// kb rule-packs spec §19.4 item 12 (F12): what the user corrected replaces an older entry that says
// otherwise, by the same check the memory review's writes get, not by sitting beside it.
test('a preference written from a correction is checked at once against the memory it went to', async () => {
  const h = host({ reply: answer([{ i: 1, answer: 'pref', text: '新项目没交代的状态写「未」', why: '用户 12-5 定的', scope: 'user', explicit: true }]) })
  h.said('chat-b2', '以后新项目没说的都写未')
  assert.equal(await h.rt.qiaoCorrectionsRun('b2'), 1)
  assert.equal(h.checks.length, 1)
  assert.equal(h.checks[0].keeper.id, 'b2')
  assert.deepEqual(h.checks[0].written, [{ scope: { kind: 'team' }, text: '新项目没交代的状态写「未」（用户 12-5 定的）' }])
  // Into the Bot's own memory: checked there.
  const own = host({ reply: answer([{ i: 1, answer: 'pref', text: '改完表回读一遍', why: '用户要核对', scope: 'bot', explicit: true }]) })
  own.said('chat-b2', '以后改完都回读')
  assert.equal(await own.rt.qiaoCorrectionsRun('b2'), 1)
  assert.deepEqual(own.checks[0].written, [{ scope: { kind: 'bot', botId: 'b2' }, text: '改完表回读一遍（用户要核对）' }])
  // A background review that answered: the panel's line of failed ones is cleared; one that broke counts.
  const seen = []
  const broken = host({ reply: () => { throw new Error('Stream ended without finish_reason') } })
  broken.rt.qiaoBackgroundFailed = (botId, kind) => seen.push(['failed', botId, kind])
  broken.said('chat-b2', '以后都先说结论')
  assert.equal(await broken.rt.qiaoCorrectionsRun('b2'), 0)
  assert.deepEqual(seen, [['failed', 'b2', 'corrections']])
  await Promise.all([h.done(), own.done(), broken.done()])
})

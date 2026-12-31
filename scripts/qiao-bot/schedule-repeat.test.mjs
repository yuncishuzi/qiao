// A scheduled task that fails again for the reason the user already heard (rule packs spec §10,
// qiao/schedule-repeat.js).
//
//   vendor/dsh/node --test scripts/qiao-bot/schedule-repeat.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dshImport } from '../../internal/app/plugins/qiao-bot/src/dsh/load.js'
import { install, judgeRequest, pausedLine, scheduleIdOf, verdictOf } from '../../internal/app/plugins/qiao-bot/qiao/schedule-repeat.js'

// The user's own small-task model (dsh-qiao-local).
globalThis[Symbol.for('qiao.own-models')] = { smallNow: () => ({ provider: 'gw', model: 'deepseek-v4.1-flash' }) }

const { renderRecurringReminderBatchFraming, renderReminderFraming } = await dshImport('@deepseek-ai/dsh-schedule')

// The framing as the runtime writes it (dsh-schedule 0.2.2): a repeating task that delivers to a
// Session always comes as a batch, also alone; a one-off task as a single reminder.
const AT = '2026-12-10T14:00:00.000Z'
const batch = (ids, prompt = '抓三款京东价') => renderRecurringReminderBatchFraming(ids.map(id => ({ record: { id, prompt }, occurrenceAt: AT })))
const reminder = id => batch([id])
const oneOff = (id, prompt = '抓三款京东价') => renderReminderFraming({ id, prompt, scheduledAt: AT })
const FAILED = '今天这次没抓成：京东商家后台登录失效了，三款一款都没取到价。要你去浏览器里重新登录一下。'
const AGAIN = '今天这次我没让比价助理再跑：登录失效标记还在，脚本一进去就报「京东商家后台登录已失效」。需要你做的还是那一件：重新登录京东商家后台。'
const settled = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)) }

// A host with one Bot (m1, chat-m1) and a group seat. `verdict`: the light model's answer, or a function of the request.
function host({ verdict = '{"failed":false,"cause":"","same":false}', active = () => true, line = () => {}, view = async id => ({ id, title: '每天早上抓三款笔记本京东价' }), config = {}, state: seed = {} } = {}) {
  const listeners = new Map()
  const ctx = { on(name, listener) { listeners.set(name, [...(listeners.get(name) ?? []), listener]) } }
  const state = { works: {}, exchangeTurns: {}, ...seed }
  const live = new Map()
  const asked = []
  const lines = []
  const actives = []
  const revealed = []
  let roots = 0
  const rt = {
    ctx, state, live,
    config: { scheduleJudgeMs: 200, ...config },
    warn() {},
    save: async () => {},
    chatOwners: new Map([['chat-m1', 'm1']]),
    groupOwners: new Map([['seat-1', { roomId: 'r1', botId: 'm1' }]]),
    chatOf: id => `chat-${id}`,
    catalog: async () => [{ id: 'deepseek-v4.1-flash', provider: 'gw' }],
    async oneShot(route, system, text) {
      asked.push(text)
      return typeof verdict === 'function' ? verdict(text) : verdict
    },
    qiaoScheduleView: view,
    async qiaoScheduleActive(id, on) { actives.push([id, on]); return active(on) },
    async qiaoHostLine(sessionId, data) { line(data); lines.push({ sessionId, ...data }) },
    qiaoRevealTurn(sessionId, turn) {
      state.exchangeTurns[sessionId] = (state.exchangeTurns[sessionId] ?? []).filter(other => other !== turn)
      revealed.push([sessionId, turn])
    },
    qiaoRootWork(exec) {
      const id = `qiao-root-${++roots}`
      state.works[id] = { root: true, session: exec.agent.id, to: 'm1', open: ['child'], results: [] }
      return id
    },
  }
  install(rt)
  const event = (sessionId, type, data = {}) => { for (const listener of listeners.get('session/event') ?? []) listener({ id: sessionId }, { type, data }) }
  async function step(sessionId, turn, messages, info) {
    live.set(sessionId, { turn, ...(info ? { info } : {}) })
    let decision
    for (const listener of listeners.get('agent/pre-step') ?? []) decision = await listener({ agent: { id: sessionId }, step: 1, turn, messages }, async () => ({ kind: 'continue', messages: [] }))
    return decision
  }
  // One turn: its first step, what it writes, its end.
  async function turn(sessionId, number, { from = 'schedule', text = reminder('schedule-1'), says = [], hands = false } = {}) {
    await step(sessionId, number, [{ role: 'user', source: { kind: from }, content: [{ type: 'text', text }] }])
    if (hands) rt.qiaoRootWork({ agent: { id: sessionId } })
    for (const said of says) event(sessionId, 'assistant/message', { turn: number, message: { content: [{ type: 'text', text: said }] } })
    event(sessionId, 'turn/end', { turn: number })
    await settled()
  }
  const hidden = (sessionId, number) => (state.exchangeTurns[sessionId] ?? []).includes(number)
  const tool = async (exec) => { for (const listener of listeners.get('tools/post-execute') ?? []) await listener(exec, {}, async () => ({})) }
  return { rt, state, asked, lines, actives, revealed, turn, step, event, hidden, tool }
}

test('a one-off reminder or a batch of one names its task; a batch of several, a notice or a malformed one none', () => {
  assert.match(reminder('schedule-1'), /^\[SCHEDULE REMINDER BATCH\]\n.*\nreminders_json: \[\{"schedule_id":"schedule-1"/)
  assert.equal(scheduleIdOf(reminder('schedule-1')), 'schedule-1')
  assert.equal(scheduleIdOf(oneOff('schedule-2')), 'schedule-2')
  assert.equal(scheduleIdOf(batch(['schedule-1', 'schedule-2'])), undefined)
  assert.equal(scheduleIdOf(batch([])), undefined)
  assert.equal(scheduleIdOf(['[SCHEDULE REMINDER BATCH]', 'framing', 'reminders_json: [{"schedule_id":'].join('\n')), undefined)
  assert.equal(scheduleIdOf(['[SCHEDULE REMINDER BATCH]', 'framing', 'reminders_json: [{"schedule_id":7}]'].join('\n')), undefined)
  assert.equal(scheduleIdOf(['[SCHEDULE REMINDER BATCH]', 'framing', 'reminders_json: {"schedule_id":"x"}'].join('\n')), undefined)
  assert.equal(scheduleIdOf('[SCHEDULE CHANGE] the task was paused'), undefined)
  assert.equal(scheduleIdOf('今天的价格？'), undefined)
  assert.equal(scheduleIdOf('[SCHEDULE REMINDER]\nschedule_id_json: {oops'), undefined)
})

test('the judge counts "same" only with "failed", and nothing out of shape', () => {
  assert.deepEqual(verdictOf('{"failed":true,"cause":"登录失效","same":true}'), { failed: true, cause: '登录失效', same: true })
  assert.deepEqual(verdictOf('好的 {"failed":false,"cause":"","same":true}'), { failed: false, cause: '', same: false })
  assert.equal(verdictOf('{"failed":"yes","same":true}'), undefined)
  assert.equal(verdictOf('same'), undefined)
  assert.equal(verdictOf(''), undefined)
  assert.match(judgeRequest({ title: 't', previous: '登录失效', report: AGAIN }), /Earlier failure the user was told about: 登录失效/)
  assert.match(judgeRequest({ report: FAILED }), /No earlier failure/)
  assert.match(pausedLine({ title: '抓价', cause: '登录失效' }), /^「抓价」这次还是同一个原因没成（登录失效）.*暂停.*补跑/)
})

test('the same failure the next day: hidden, the task paused, one line with the reason', async () => {
  const h = host({ verdict: text => (/Earlier failure/.test(text) ? '{"failed":true,"cause":"京东商家后台登录失效","same":true}' : '{"failed":true,"cause":"京东商家后台登录失效","same":false}') })
  // Day 2: the first failure shows, as always, and is kept.
  await h.turn('chat-m1', 5, { says: [FAILED] })
  assert.equal(h.hidden('chat-m1', 5), false)
  assert.equal(h.state.qiaoScheduleRuns['schedule-1'].cause, '京东商家后台登录失效')
  assert.equal(h.lines.length, 0)
  // Day 3: held from its first step, then kept back.
  await h.step('chat-m1', 8, [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: reminder('schedule-1') }] }])
  assert.equal(h.hidden('chat-m1', 8), true)
  h.event('chat-m1', 'assistant/message', { turn: 8, message: { content: [{ type: 'text', text: AGAIN }] } })
  h.event('chat-m1', 'turn/end', { turn: 8 })
  await settled()
  assert.equal(h.hidden('chat-m1', 8), true)
  assert.deepEqual(h.actives, [['schedule-1', false]])
  assert.equal(h.lines.length, 1)
  assert.equal(h.lines[0].sessionId, 'chat-m1')
  assert.equal(h.lines[0].reason, 'schedule-repeat')
  assert.match(h.lines[0].text, /每天早上抓三款笔记本京东价.*京东商家后台登录失效.*暂停/)
  assert.equal(typeof h.state.qiaoScheduleRuns['schedule-1'].paused, 'number')
  assert.deepEqual(h.state.qiaoScheduleHeld, {})
  // The user's next turn in that chat tells the Bot, with the id to resume.
  const note = h.rt.qiaoSchedulePausedNote('chat-m1')
  assert.match(note, /paused your scheduled task .*schedule-1.*schedule_edit/)
})

test('a run after a failure that succeeds, fails otherwise, or cannot be read shows as usual', async () => {
  for (const [name, verdict, kept] of [
    ['success', '{"failed":false,"cause":"","same":false}', undefined],
    ['another reason', '{"failed":true,"cause":"京东页面改版，找不到价格","same":false}', '京东页面改版，找不到价格'],
    ['out of shape', 'same reason, I think', '京东商家后台登录失效'],
    ['the model fails', () => { throw new Error('gateway down') }, '京东商家后台登录失效'],
    ['the model hangs', () => new Promise(() => {}), '京东商家后台登录失效'],
  ]) {
    const h = host({ verdict: text => (/Earlier failure/.test(text) ? (typeof verdict === 'function' ? verdict() : verdict) : '{"failed":true,"cause":"京东商家后台登录失效","same":false}') })
    await h.turn('chat-m1', 5, { says: [FAILED] })
    await h.turn('chat-m1', 8, { says: [AGAIN] })
    if (name === 'the model hangs') await new Promise(resolve => setTimeout(resolve, 300))
    await settled()
    assert.equal(h.hidden('chat-m1', 8), false, name)
    assert.deepEqual(h.revealed, [['chat-m1', 8]], name)
    assert.equal(h.lines.length, 0, name)
    assert.deepEqual(h.actives, [], name)
    assert.equal(h.state.qiaoScheduleRuns['schedule-1']?.cause, kept, name)
  }
})

test('a pause that fails, or a line that cannot be shown, shows the run and leaves the task on', async () => {
  const same = text => (/Earlier failure/.test(text) ? '{"failed":true,"cause":"登录失效","same":true}' : '{"failed":true,"cause":"登录失效","same":false}')
  const noPause = host({ verdict: same, active: () => false })
  await noPause.turn('chat-m1', 5, { says: [FAILED] })
  await noPause.turn('chat-m1', 8, { says: [AGAIN] })
  assert.equal(noPause.hidden('chat-m1', 8), false)
  assert.equal(noPause.lines.length, 0)
  assert.equal(noPause.state.qiaoScheduleRuns['schedule-1'].paused, undefined)

  const noLine = host({ verdict: same, line: () => { throw new Error('no session') } })
  await noLine.turn('chat-m1', 5, { says: [FAILED] })
  await noLine.turn('chat-m1', 8, { says: [AGAIN] })
  assert.equal(noLine.hidden('chat-m1', 8), false)
  assert.deepEqual(noLine.actives, [['schedule-1', false], ['schedule-1', true]])
  assert.equal(noLine.state.qiaoScheduleRuns['schedule-1'].paused, undefined)
})

test('turns no single task opened are left alone', async () => {
  const h = host({ verdict: '{"failed":true,"cause":"x","same":true}' })
  h.state.qiaoScheduleRuns = { 'schedule-1': { botId: 'm1', cause: '登录失效', at: Date.now() } }
  // The user's own turn, also one where a reminder came along.
  await h.turn('chat-m1', 3, { from: 'user', text: '今天价格怎么样？', says: [AGAIN] })
  await h.step('chat-m1', 4, [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: reminder('schedule-1') }] }, { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '先别跑' }] }])
  // A batch, a turn another Bot opened. (A group's seat: its own test below.)
  await h.turn('chat-m1', 6, { text: batch(['schedule-1', 'schedule-2']), says: [AGAIN] })
  await h.step('chat-m1', 7, [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: reminder('schedule-1') }] }], { kind: 'bot', role: 'request' })
  assert.deepEqual(h.state.exchangeTurns, {})
  assert.equal(h.asked.length, 0)
  assert.equal(h.lines.length, 0)
})

test('work handed on: held until the report, which is read; both turns show unless it is the same failure', async () => {
  for (const same of [true, false]) {
    const h = host({ verdict: text => (/Earlier failure/.test(text) ? `{"failed":true,"cause":"登录失效","same":${same}}` : '{"failed":true,"cause":"登录失效","same":false}') })
    h.state.qiaoScheduleRuns = { 'schedule-1': { botId: 'm1', cause: '登录失效', at: Date.now() } }
    await h.turn('chat-m1', 5, { says: ['今天的抓价已派给比价助理。'], hands: true })
    // The work is out: nothing read yet, the turn stays hidden.
    assert.equal(h.asked.length, 0)
    assert.equal(h.hidden('chat-m1', 5), true)
    // The reply's report turn (hidden while work was out, as flow.js does).
    h.state.exchangeTurns['chat-m1'].push(6)
    h.event('chat-m1', 'assistant/message', { turn: 6, message: { content: [{ type: 'text', text: AGAIN }] } })
    assert.equal(h.rt.qiaoScheduleReport('qiao-root-1', 'chat-m1', 6), true)
    await settled()
    assert.equal(h.asked.length, 1)
    assert.match(h.asked[0], /还是那一件/)
    assert.equal(h.hidden('chat-m1', 5), same)
    assert.equal(h.hidden('chat-m1', 6), same)
    assert.equal(h.lines.length, same ? 1 : 0)
    // The request closing afterwards reads nothing again.
    h.rt.qiaoScheduleRootClosed('qiao-root-1', h.state.works['qiao-root-1'], 6)
    await settled()
    assert.equal(h.asked.length, 1)
  }
})

test('a request that closes without a report shows the held run', async () => {
  const h = host()
  h.state.qiaoScheduleRuns = { 'schedule-1': { botId: 'm1', cause: '登录失效', at: Date.now() } }
  await h.turn('chat-m1', 5, { says: ['已派给比价助理。'], hands: true })
  h.rt.qiaoScheduleRootClosed('qiao-root-1', h.state.works['qiao-root-1'], undefined)
  await settled()
  assert.equal(h.hidden('chat-m1', 5), false)
  assert.equal(h.asked.length, 0)
  assert.equal(h.state.qiaoScheduleRuns['schedule-1'].cause, '登录失效')
})

test('the user writing into a held run shows it; the report is still read', async () => {
  const h = host({ verdict: '{"failed":true,"cause":"登录失效","same":true}' })
  h.state.qiaoScheduleRuns = { 'schedule-1': { botId: 'm1', cause: '登录失效', at: Date.now() } }
  await h.step('chat-m1', 8, [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: reminder('schedule-1') }] }])
  assert.equal(h.hidden('chat-m1', 8), true)
  h.event('chat-m1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '登好了' }] })
  assert.equal(h.hidden('chat-m1', 8), false)
  h.event('chat-m1', 'assistant/message', { turn: 8, message: { content: [{ type: 'text', text: AGAIN }] } })
  h.event('chat-m1', 'turn/end', { turn: 8 })
  await settled()
  assert.equal(h.lines.length, 0)
  assert.deepEqual(h.actives, [])
})

test('a paused task resumed or deleted forgets its failure; the run after a resume reports as usual', async () => {
  const h = host({ verdict: '{"failed":true,"cause":"登录失效","same":true}' })
  h.state.qiaoScheduleRuns = { 'schedule-1': { botId: 'm1', cause: '登录失效', at: Date.now(), paused: Date.now() } }
  assert.match(h.rt.qiaoSchedulePausedNote('chat-m1'), /schedule-1/)
  assert.equal(h.rt.qiaoSchedulePausedNote('chat-other'), undefined)
  await h.tool({ name: 'schedule_edit', arguments: { id: 'schedule-1', action: 'update', active: true } })
  assert.equal(h.state.qiaoScheduleRuns['schedule-1'], undefined)
  assert.equal(h.rt.qiaoSchedulePausedNote('chat-m1'), undefined)

  // Resumed some other way (DSH's own page): its next run is not held.
  h.state.qiaoScheduleRuns = { 'schedule-1': { botId: 'm1', cause: '登录失效', at: Date.now(), paused: Date.now() } }
  await h.turn('chat-m1', 9, { says: [AGAIN] })
  assert.equal(h.hidden('chat-m1', 9), false)
  assert.equal(h.lines.length, 0)

  h.state.qiaoScheduleRuns = { 'schedule-2': { botId: 'm1', cause: 'x', at: Date.now(), paused: Date.now() } }
  await h.tool({ name: 'schedule_edit', arguments: { id: 'schedule-2', action: 'delete' } })
  assert.deepEqual(h.state.qiaoScheduleRuns, {})
})

test('turns a run held when the host stopped show at the first event after it starts again', async () => {
  const h = host({ state: { exchangeTurns: { 'chat-m1': [8] }, qiaoScheduleHeld: { 'schedule-1': { sessionId: 'chat-m1', turns: [8], at: Date.now() } } } })
  h.event('chat-other', 'turn/start', { turn: 1 })
  assert.equal(h.hidden('chat-m1', 8), false)
  assert.deepEqual(h.state.qiaoScheduleHeld, {})
})

const SAME = text => (/Earlier failure/.test(text) ? '{"failed":true,"cause":"登录失效","same":true}' : '{"failed":true,"cause":"登录失效","same":false}')

test('the user writing while a handed-out run reports: never kept back, both turns show', async () => {
  const h = host({ verdict: SAME })
  h.state.qiaoScheduleRuns = { 'schedule-1': { botId: 'm1', cause: '登录失效', at: Date.now() } }
  await h.turn('chat-m1', 5, { says: ['今天的抓价已派给比价助理。'], hands: true })
  // The reply opens the report turn (hidden while work was out); the user steers into it.
  h.state.exchangeTurns['chat-m1'].push(6)
  h.event('chat-m1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '顺便帮我查下 X' }] })
  assert.equal(h.hidden('chat-m1', 5), true, 'the run\'s own turn ended: nothing to show yet')
  h.event('chat-m1', 'assistant/message', { turn: 6, message: { content: [{ type: 'text', text: `${AGAIN}\n\nX 查到了：…` }] } })
  assert.equal(h.rt.qiaoScheduleReport('qiao-root-1', 'chat-m1', 6), true)
  await settled()
  assert.equal(h.hidden('chat-m1', 5), false)
  assert.equal(h.hidden('chat-m1', 6), false)
  assert.equal(h.lines.length, 0)
  assert.deepEqual(h.actives, [])
})

test('a line that fails with a resume that fails too: the run shows, the task stays paused, the line goes again', async () => {
  let fail = true
  const h = host({ verdict: SAME, active: on => on === false, line: () => { if (fail) throw new Error('no session') } })
  await h.turn('chat-m1', 5, { says: [FAILED] })
  await h.turn('chat-m1', 8, { says: [AGAIN] })
  assert.equal(h.hidden('chat-m1', 8), false)
  assert.deepEqual(h.actives, [['schedule-1', false], ['schedule-1', true]])
  const record = h.state.qiaoScheduleRuns['schedule-1']
  assert.equal(typeof record.paused, 'number')
  assert.equal(record.told, false)
  assert.match(h.rt.qiaoSchedulePausedNote('chat-m1'), /may not know yet.*tell them/)
  // The next event in any chat tries the line again; once shown, it is not said again.
  fail = false
  h.event('chat-m1', 'turn/start', { turn: 9 })
  await settled()
  assert.equal(h.lines.length, 1)
  assert.match(h.lines[0].text, /暂停/)
  assert.equal(record.told, true)
  h.event('chat-m1', 'turn/start', { turn: 10 })
  await settled()
  assert.equal(h.lines.length, 1)
})

test('a host that stopped between the pause and its line says it after the restart', async () => {
  const h = host({ state: {
    exchangeTurns: { 'chat-m1': [8] },
    qiaoScheduleHeld: { 'schedule-1': { sessionId: 'chat-m1', turns: [8], at: Date.now() } },
    qiaoScheduleRuns: { 'schedule-1': { botId: 'm1', cause: '登录失效', title: '抓价', at: Date.now(), paused: Date.now(), told: false } },
  } })
  h.event('chat-other', 'turn/start', { turn: 1 })
  await settled()
  assert.equal(h.hidden('chat-m1', 8), false)
  assert.equal(h.lines.length, 1)
  assert.equal(h.lines[0].sessionId, 'chat-m1')
  assert.match(h.lines[0].text, /「抓价」.*登录失效.*暂停/)
  assert.equal(h.state.qiaoScheduleRuns['schedule-1'].told, true)
})

test('a call that hangs while the run is read: past the deadline the run shows', async () => {
  for (const [name, options] of [
    ['the task view', { view: () => new Promise(() => {}) }],
    ['the pause', { active: () => new Promise(() => {}) }],
  ]) {
    const h = host({ verdict: SAME, config: { scheduleSettleMs: 100 }, ...options })
    h.state.qiaoScheduleRuns = { 'schedule-1': { botId: 'm1', cause: '登录失效', at: Date.now() } }
    await h.turn('chat-m1', 8, { says: [AGAIN] })
    assert.equal(h.hidden('chat-m1', 8), true, name)
    await new Promise(resolve => setTimeout(resolve, 150))
    await settled()
    assert.equal(h.hidden('chat-m1', 8), false, name)
    assert.deepEqual(h.state.qiaoScheduleHeld, {}, name)
    assert.equal(h.lines.length, 0, name)
  }
})

test('a one-off task and a repeating one (a batch of one) both count; a batch of several shows as usual', async () => {
  for (const [name, text, held] of [['one-off', oneOff('schedule-1'), true], ['batch of one', reminder('schedule-1'), true], ['batch of two', batch(['schedule-1', 'schedule-2']), false]]) {
    const h = host({ verdict: SAME })
    await h.turn('chat-m1', 5, { text, says: [FAILED] })
    await h.turn('chat-m1', 8, { text, says: [AGAIN] })
    assert.equal(h.hidden('chat-m1', 8), held, name)
    assert.equal(h.lines.length, held ? 1 : 0, name)
    assert.equal(h.asked.length, held ? 2 : 0, name)
  }
})

// Feedback 12-16: a daily 小红书 post set up in a group stopped when the login expired; only the group heard it.
test('a group\'s scheduled task that fails: shown in the group as it is, and told once in the Main Bot\'s chat (again only for another cause)', async () => {
  let answer = '{"failed":true,"cause":"小红书登录过期","same":false}'
  let clock = Date.now()
  const h = host({ verdict: () => answer, view: async id => ({ id, title: '每天发小红书' }), state: { mainBotIds: ['main'] }, config: { now: () => clock } })
  const day = () => { clock += 24 * 3600_000 }
  h.rt.roomOf = id => (id === 'r1' ? { id, name: '自媒体' } : undefined)
  h.rt.botOf = id => ({ id, name: id === 'm1' ? '小红' : '小巧' })
  await h.turn('seat-1', 2, { says: ['今天的笔记没发出去：小红书登录过期了，需要重新登录。'] })
  assert.deepEqual(h.state.exchangeTurns, {})
  assert.equal(h.lines.length, 1)
  assert.equal(h.lines[0].sessionId, 'chat-main')
  assert.equal(h.lines[0].text, '「自媒体」群里小红的定时任务「每天发小红书」这次没做成：小红书登录过期。详情在群里；处理好后在群里说一声。')
  assert.match(h.asked[0], /No earlier failure/)
  // The next day, the same cause: the group hears it, the user is not told again; nothing paused.
  answer = '{"failed":true,"cause":"小红书登录过期","same":true}'
  day()
  await h.turn('seat-1', 3, { says: ['还是登录过期，没发出去。'] })
  assert.match(h.asked[1], /Earlier failure the user was told about: 小红书登录过期/)
  assert.equal(h.lines.length, 1)
  assert.deepEqual(h.actives, [])
  // Another cause: told.
  answer = '{"failed":true,"cause":"图片生成失败","same":false}'
  day()
  await h.turn('seat-1', 4, { says: ['配图没生成出来，今天没发。'] })
  assert.equal(h.lines.length, 2)
  // A success clears it; the next failure is told again.
  answer = '{"failed":false,"cause":"","same":false}'
  day()
  await h.turn('seat-1', 5, { says: ['今天的笔记发好了。'] })
  assert.equal(h.state.qiaoScheduleRuns['schedule-1'], undefined)
  answer = '{"failed":true,"cause":"小红书登录过期","same":false}'
  day()
  await h.turn('seat-1', 6, { says: ['登录又过期了。'] })
  assert.equal(h.lines.length, 3)
})

// The same for a group's task run in the group's own Session: its reminder opens a round (src/host/groups.js).
test('a round a group\'s scheduled task opened: the members\' words are its report; a failure is told in the Main Bot\'s chat once', async () => {
  let answer = '{"failed":true,"cause":"小红书登录过期","same":false}'
  let clock = Date.now()
  const h = host({ verdict: () => answer, view: async id => ({ id, title: '每天发小红书' }), state: { mainBotIds: ['main'] }, config: { now: () => clock } })
  h.rt.botOf = id => ({ id, name: id === 'm1' ? '小红' : '小巧' })
  const room = { id: 'r1', name: '自媒体' }
  h.rt.qiaoGroupScheduleRound(room, 'schedule-9', [{ kind: 'user', text: '[Scheduled task] 发一篇' }, { botId: 'm1', name: '小红', text: '没发出去：小红书登录过期了。' }])
  await settled()
  assert.equal(h.lines.length, 1)
  assert.equal(h.lines[0].sessionId, 'chat-main')
  assert.match(h.lines[0].text, /^「自媒体」群里小红的定时任务「每天发小红书」这次没做成：小红书登录过期。/)
  assert.match(h.asked[0], /小红: 没发出去/)
  // Next day, same cause: not again. A round with nothing said: not read.
  clock += 24 * 3600_000
  answer = '{"failed":true,"cause":"小红书登录过期","same":true}'
  h.rt.qiaoGroupScheduleRound(room, 'schedule-9', [{ botId: 'm1', name: '小红', text: '还是登录过期。' }])
  await settled()
  assert.equal(h.lines.length, 1)
  clock += 24 * 3600_000
  h.rt.qiaoGroupScheduleRound(room, 'schedule-9', [{ kind: 'working', botId: 'm1', name: '小红' }])
  await settled()
  assert.equal(h.asked.length, 2)
  // Not forgotten: on the 3rd failure in a row a card asks the user (我去处理 / 先暂停这个任务 / 不用管它), then the 7th, every 7th.
  h.state.questions = {}
  const day = async () => { clock += 24 * 3600_000; h.rt.qiaoGroupScheduleRound(room, 'schedule-9', [{ botId: 'm1', name: '小红', text: '还是登录过期。' }]); await settled() }
  await day()
  assert.equal(h.lines.length, 1)
  const card = h.state.questions['chat-main']
  assert.match(card.question, /^「自媒体」群里小红的定时任务「每天发小红书」已经连续 3 次没做成（从 \d+ 月 \d+ 日起）：小红书登录过期。要处理一下吗？$/)
  assert.deepEqual(card.options.map(option => option.label), ['我去处理', '先暂停这个任务', '不用管它'])
  // 我去处理: taken by the host, nothing else; the 7th asks again.
  assert.equal(h.rt.qiaoScheduleFailAnswered('chat-main', card, { selected: ['我去处理'] }), true)
  assert.equal(h.state.questions['chat-main'], undefined)
  for (let i = 4; i <= 7; i++) await day()
  const seventh = h.state.questions['chat-main']
  assert.match(seventh.question, /连续 7 次/)
  // 不用管它: this cause is not brought up again; the task keeps running (nothing paused).
  assert.equal(h.rt.qiaoScheduleFailAnswered('chat-main', seventh, { selected: ['不用管它'] }), true)
  await settled()
  assert.match(h.lines.at(-1).text, /照常运行，这个原因不再提醒/)
  for (let i = 8; i <= 21; i++) await day()
  assert.equal(h.state.questions['chat-main'], undefined)
  assert.deepEqual(h.actives, [])
  // Another cause: told again.
  answer = '{"failed":true,"cause":"图片生成失败","same":false}'
  const before = h.lines.length
  await day()
  assert.equal(h.lines.length, before + 1)
  // 先暂停这个任务, on the 3rd failure of that cause.
  answer = '{"failed":true,"cause":"图片生成失败","same":true}'
  await day(); await day()
  const third = h.state.questions['chat-main']
  assert.equal(h.rt.qiaoScheduleFailAnswered('chat-main', third, { selected: ['先暂停这个任务'] }), true)
  await settled()
  assert.deepEqual(h.actives, [['schedule-9', false]])
  assert.match(h.lines.at(-1).text, /已暂停，要恢复时跟我说一声/)
  // Words the user wrote on it go on to the Main Bot.
  const told = h.rt.qiaoScheduleFailAnswered('chat-main', { ...third, id: 'x' }, { selected: [], custom: '我晚上登一下' })
  assert.equal(told.answer.custom, '我晚上登一下')
})

test('a group\'s task that fails every hour, each time "another cause": told once a day; several tasks at most 3 a day; a held-back line goes the next day (review 12-16)', async () => {
  let n = 0
  let k = 0
  let flaky = false
  const answer = () => (flaky && ++k % 2 === 0 ? '{"failed":false,"cause":"","same":false}' : `{"failed":true,"cause":"原因 ${++n}","same":false}`)
  let clock = new Date(2026, 11, 16, 8, 0).getTime()
  const h = host({ verdict: answer, view: async id => ({ id, title: `任务 ${id}` }), state: { mainBotIds: ['main'] }, config: { now: () => clock } })
  h.rt.botOf = id => ({ id, name: '小红' })
  const room = { id: 'r1', name: '自媒体' }
  const run = async task => { h.rt.qiaoGroupScheduleRound(room, task, [{ botId: 'm1', name: '小红', text: '没做成。' }]); await settled() }
  for (let hour = 0; hour < 5; hour++) { await run('t1'); clock += 3600_000 }
  assert.equal(h.lines.length, 1, 'once a day per task')
  // Failing and getting done by turns: a success clears the failure, not the day's count (re-review 12-16).
  flaky = true
  for (let hour = 0; hour < 6; hour++) { await run('t1'); clock += 3600_000 }
  assert.equal(h.lines.length, 1, 'still once that day')
  assert.equal(k, 6, 'failed and got done by turns')
  flaky = false
  // Three more tasks fail the same day: two more lines (3 a day in all), the third's is owed.
  for (const task of ['t2', 't3', 't4']) await run(task)
  assert.equal(h.lines.length, 3)
  assert.equal(h.state.qiaoScheduleRuns.t4.owed, true)
  // The next day t4 fails again: its line goes.
  clock += 24 * 3600_000
  await run('t4')
  assert.equal(h.lines.length, 4)
  assert.match(h.lines.at(-1).text, /任务 t4/)
  assert.equal(h.state.qiaoScheduleRuns.t4.owed, undefined)
})

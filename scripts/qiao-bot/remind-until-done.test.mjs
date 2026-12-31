// A reminder that ends when the user confirms it, and comes back until they do (kb rule packs design
// §19.5 item 1, qiao/remind-until-done.js).
//
//   vendor/dsh/node --test scripts/qiao-bot/remind-until-done.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dshImport } from '../../internal/app/plugins/qiao-bot/src/dsh/load.js'
import { choiceOf, deadlineOf, deferredAt, install, morningAfter, nextWorkDay, reminderCard, scheduleIdsOf } from '../../internal/app/plugins/qiao-bot/qiao/remind-until-done.js'

const { renderRecurringReminderBatchFraming, renderReminderFraming } = await dshImport('@deepseek-ai/dsh-schedule')

const LIGHT = { rulePackDefs: { lab: { id: 'lab', version: 1, habits: [], numbers: {} } }, prefs: { rulePacks: ['lab'] } }
const TITLE = '提醒江州海天预约调试'
// Local clock times, so the test reads the same in any zone. 2026-12-11 is a Friday.
const at = (day, hours, minutes = 0) => new Date(2026, 11, day, hours, minutes).getTime()
const FRIDAY = 11
const MONDAY = 14
const ONCE = 'DTSTART;TZID=Asia/Shanghai:20261211T090000\nRRULE:FREQ=DAILY;COUNT=1'
const DAILY = 'DTSTART;TZID=Asia/Shanghai:20261211T090000\nRRULE:FREQ=DAILY'
const batch = ids => renderRecurringReminderBatchFraming(ids.map(id => ({ record: { id, prompt: TITLE }, occurrenceAt: '2026-12-11T01:00:00.000Z' })))

function host({ light = true } = {}) {
  const listeners = new Map()
  const ctx = {
    on(name, listener) { listeners.set(name, [...(listeners.get(name) ?? []), listener]) },
    tools: { get: name => originals[name] },
  }
  const clock = { t: at(FRIDAY, 9) }
  const state = { questions: {}, ...(light ? LIGHT : {}) }
  const live = new Map()
  const lines = []
  const calls = []
  const actives = []
  const bots = new Set(['m1', 'm2'])
  // dsh's tasks: id → rrule.
  const tasks = new Map([['schedule-1', ONCE], ['schedule-2', DAILY]])
  const unsure = { value: false }
  const originals = {
    schedule_create: {
      name: 'schedule_create', description: 'Create a scheduled task.',
      parameters: { type: 'object', properties: { title: { type: 'string' }, prompt: { type: 'string' }, rrule: { type: 'string' }, target: { type: 'string' } }, required: ['title', 'prompt', 'rrule', 'target'] },
      output: { schema: { oneOf: [{ type: 'object' }, { type: 'array' }] }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args) { calls.push(['create', args]); return { id: 'schedule-1', kind: 'rrule', rrule: args.rrule, title: args.title, prompt: args.prompt, status: 'active' } },
    },
    schedule_edit: {
      name: 'schedule_edit', description: 'Update, pause, resume, or delete one scheduled task by id.',
      parameters: { type: 'object', properties: { id: { type: 'string' }, action: { type: 'string' }, title: { type: 'string' }, active: { type: 'boolean' } }, required: ['id', 'action'] },
      output: { schema: { oneOf: [{ type: 'object' }, { type: 'array' }] }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args) { calls.push(['edit', args]); return args.action === 'delete' ? { id: args.id, deleted: true } : { id: args.id, title: args.title ?? TITLE, status: 'active' } },
    },
  }
  const rt = {
    ctx, state, live,
    config: { now: () => clock.t, untilDoneTickMs: 1e9 },
    warn() {},
    save: async () => {},
    chatOwners: new Map([['chat-m1', 'm1']]),
    groupOwners: new Map([['seat-1', { roomId: 'r1', botId: 'm1' }]]),
    chatOf: id => `chat-${id}`,
    async qiaoHostLine(sessionId, data) { lines.push({ sessionId, ...data }) },
    async qiaoScheduleView(id) { return tasks.has(id) ? { id, title: TITLE, kind: 'rrule', rrule: tasks.get(id) } : undefined },
    // undefined: the schedule service cannot tell (not up yet, an error).
    async qiaoScheduleExists(id) { return unsure.value ? undefined : tasks.has(id) },
    botOf: id => (bots.has(id) ? { id } : undefined),
    async qiaoScheduleActive(id, active) { actives.push([id, active]); return true },
  }
  install(rt)
  const registered = []
  const agent = { id: 'chat-m1', session: { id: 'chat-m1' }, ctx: { tools: { register(definition) { registered.push(definition); return () => { registered.splice(registered.indexOf(definition), 1) } } } } }
  const tool = name => registered.find(definition => definition.name === name)
  const exec = { agent: { id: 'chat-m1', session: { id: 'chat-m1' } } }
  async function step(sessionId, turn, messages) {
    live.set(sessionId, { turn })
    let decision
    for (const listener of listeners.get('agent/pre-step') ?? []) decision = await listener({ agent: { id: sessionId }, step: 1, turn, messages }, async () => ({ kind: 'continue', messages: [] }))
    return decision
  }
  const noteOf = decision => (decision?.messages ?? []).map(message => message.content?.[0]?.text).join('\n')
  const event = (sessionId, type, data = {}) => { for (const listener of listeners.get('session/event') ?? []) listener({ id: sessionId }, { type, data }) }
  // The reminder goes off: its turn, then its end.
  async function goesOff(turn = 3, ids = ['schedule-1']) {
    const note = noteOf(await step('chat-m1', turn, [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: batch(ids) }] }]))
    event('chat-m1', 'turn/end', { turn })
    return note
  }
  const answer = label => rt.qiaoReminderAnswered('chat-m1', state.questions['chat-m1'], { selected: [label] })
  const settled = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)) }
  return { rt, state, clock, lines, calls, actives, bots, tasks, unsure, agent, registered, tool, exec, step, noteOf, event, goesOff, answer, settled }
}

// A host with the variants in place and a task made with until_done.
async function made(options) {
  const h = host(options)
  h.rt.qiaoScheduleVariants(h.agent, 'chat-m1')
  await h.tool('schedule_create').execute({ title: TITLE, prompt: '提醒用户跟海天约调试', rrule: 'DTSTART;TZID=Asia/Shanghai:20261211T090000\nRRULE:FREQ=DAILY;COUNT=1', target: 'this_session', until_done: true }, h.exec)
  return h
}

test('times: the end of the work day, the next work day at the first time, 明天上午', () => {
  assert.equal(deadlineOf(at(FRIDAY, 9)), at(FRIDAY, 18))
  assert.equal(deadlineOf(at(FRIDAY, 9), '17:30'), at(FRIDAY, 17, 30))
  // Shown after the day's end: the end of the next work day.
  assert.equal(deadlineOf(at(FRIDAY, 19)), at(MONDAY, 18))
  assert.equal(nextWorkDay(at(FRIDAY, 9)), at(MONDAY, 9))
  assert.equal(deferredAt(at(FRIDAY, 10, 5), at(FRIDAY, 9)), at(MONDAY, 9))
  assert.equal(deferredAt(at(MONDAY, 9), at(FRIDAY, 9)), at(15, 9))
  assert.equal(morningAfter(at(FRIDAY, 15)), at(MONDAY, 9))
  assert.equal(morningAfter(at(MONDAY, 15)), at(15, 9))
})

test('a framing names its tasks: one reminder, every one of a batch, none when malformed', () => {
  assert.deepEqual(scheduleIdsOf(batch(['schedule-1'])), ['schedule-1'])
  assert.deepEqual(scheduleIdsOf(batch(['schedule-1', 'schedule-2'])), ['schedule-1', 'schedule-2'])
  assert.deepEqual(scheduleIdsOf(renderReminderFraming({ id: 'schedule-3', prompt: 'x', scheduledAt: '2026-12-11T01:00:00.000Z' })), ['schedule-3'])
  assert.deepEqual(scheduleIdsOf('[SCHEDULE REMINDER BATCH]\nreminders_json: {oops'), [])
  assert.deepEqual(scheduleIdsOf('海天约好了'), [])
})

test('the card: four choices, in order', () => {
  const card = reminderCard({ title: TITLE }, { taskId: 'schedule-1', now: at(MONDAY, 9) })
  assert.equal(card.question, `提醒：江州海天预约调试`)
  assert.deepEqual(card.options.map(option => option.label), ['办好了', '1 小时后再提醒', '明天上午再提醒', '不用了'])
  assert.equal(reminderCard({ title: TITLE }, { taskId: 'schedule-1', now: at(FRIDAY, 9) }).options[2].label, '周一上午再提醒')
  assert.equal(reminderCard({ title: TITLE, times: 2 }, { taskId: 'x', now: at(FRIDAY, 9) }).question, `提醒：江州海天预约调试（第 2 次）`)
  assert.deepEqual(['办好了', '1 小时后再提醒', '明天上午再提醒', '不用了', '别的'].map(label => choiceOf(card, { selected: [label] })), ['done', 'later', 'morning', 'drop', undefined])
})

test('the tools: a Bot\'s own chat gets schedule_create / schedule_edit with until_done; not a group seat, not with the switch off', async () => {
  const h = host()
  h.rt.qiaoScheduleVariants({ ...h.agent, id: 'seat-1', session: { id: 'seat-1' } }, 'seat-1')
  assert.equal(h.registered.length, 0)
  h.rt.qiaoScheduleVariants(h.agent, 'chat-m1')
  assert.deepEqual(h.registered.map(definition => definition.name).sort(), ['schedule_create', 'schedule_edit'])
  assert.equal(h.tool('schedule_create').parameters.properties.until_done.type, 'boolean')
  assert.match(h.tool('schedule_create').parameters.properties.until_done.description, /confirm they did/)
  assert.equal(h.tool('schedule_edit').parameters.properties.reminder_done.type, 'boolean')
  assert.deepEqual(h.tool('schedule_create').parameters.required, ['title', 'prompt', 'rrule', 'target'])
  // Scoped again: still one of each.
  h.rt.qiaoScheduleVariants(h.agent, 'chat-m1')
  assert.equal(h.registered.length, 2)
  // dsh's own answer goes through as it is; a line of Qiao's is text.
  assert.equal(h.tool('schedule_create').output.render({}, { id: 'x' })[0].text, '{"id":"x"}')
  assert.equal(h.tool('schedule_create').output.render({}, 'line')[0].text, 'line')
  // Created without until_done: dsh's tool, nothing kept.
  await h.tool('schedule_create').execute({ title: 'a', prompt: 'b', rrule: 'r', target: 'this_session' }, h.exec)
  assert.deepEqual(h.calls, [['create', { title: 'a', prompt: 'b', rrule: 'r', target: 'this_session' }]])
  assert.equal(h.state.qiaoUntilDone?.['schedule-1'], undefined)
})

test('due: the Bot reminds, then the card; 办好了 ends it, dsh\'s tool untouched', async () => {
  const h = await made()
  assert.deepEqual(h.calls[0], ['create', { title: TITLE, prompt: '提醒用户跟海天约调试', rrule: 'DTSTART;TZID=Asia/Shanghai:20261211T090000\nRRULE:FREQ=DAILY;COUNT=1', target: 'this_session' }])
  assert.equal(h.state.qiaoUntilDone['schedule-1'].status, 'set')
  const note = await h.goesOff()
  assert.match(note, /^\[Qiao\] "提醒江州海天预约调试" \(id schedule-1\) is a reminder that waits on the user's word: once your message is out, Qiao shows them a card/)
  const card = h.state.questions['chat-m1']
  assert.equal(card.qiaoReminder.taskId, 'schedule-1')
  assert.equal(card.callId, undefined)
  assert.equal(h.answer('办好了'), true)
  await h.settled()
  assert.equal(h.state.questions['chat-m1'], undefined)
  // A one-off task: nothing is kept once it ended.
  assert.equal(h.state.qiaoUntilDone['schedule-1'], undefined)
  assert.match(h.lines.at(-1).text, /「提醒江州海天预约调试」办好了，不再提醒。/)
  // Nothing more comes, also after the day's end.
  h.clock.t = at(MONDAY, 9)
  await h.rt.qiaoUntilDoneTick()
  assert.equal(h.state.questions['chat-m1'], undefined)
})

test('不用了 ends it too; another card open in the chat is never replaced', async () => {
  const h = await made()
  h.state.questions['chat-m1'] = { id: 'bots-own', question: '要不要…', options: [{ label: '要' }] }
  await h.goesOff()
  assert.equal(h.state.questions['chat-m1'].id, 'bots-own')
  // The other card answered: the reminder's comes at the next tick.
  delete h.state.questions['chat-m1']
  h.clock.t = at(FRIDAY, 9, 5)
  await h.rt.qiaoUntilDoneTick()
  assert.equal(h.state.questions['chat-m1'].qiaoReminder.taskId, 'schedule-1')
  h.answer('不用了')
  await h.settled()
  assert.equal(h.state.questions['chat-m1'], undefined)
  assert.match(h.lines.at(-1).text, /不用了，不再提醒/)
})

test('稍后: in an hour the line and the card again; 明天上午 on the next work day at 9', async () => {
  const h = await made()
  await h.goesOff()
  h.answer('1 小时后再提醒')
  await h.settled()
  assert.equal(h.state.questions['chat-m1'], undefined)
  assert.equal(h.state.qiaoUntilDone['schedule-1'].nextAt, at(FRIDAY, 10))
  assert.match(h.lines.at(-1).text, /今天 10:00 再提醒/)
  h.clock.t = at(FRIDAY, 9, 59)
  await h.rt.qiaoUntilDoneTick()
  assert.equal(h.state.questions['chat-m1'], undefined)
  h.clock.t = at(FRIDAY, 10)
  await h.rt.qiaoUntilDoneTick()
  await h.settled()
  assert.equal(h.state.questions['chat-m1'].question, `提醒：江州海天预约调试（第 2 次）`)
  assert.equal(h.lines.at(-1).text, `提醒：江州海天预约调试`)
  h.answer('周一上午再提醒')
  assert.equal(h.state.qiaoUntilDone['schedule-1'].nextAt, at(MONDAY, 9))
})

test('no answer by the end of the work day: the next work day at the same time, at most 5 times, then a line that it stopped', async () => {
  const h = await made()
  await h.goesOff()
  h.clock.t = at(FRIDAY, 17, 59)
  await h.rt.qiaoUntilDoneTick()
  assert.equal(h.state.qiaoUntilDone['schedule-1'].status, 'waiting')
  h.clock.t = at(FRIDAY, 18)
  await h.rt.qiaoUntilDoneTick()
  const record = h.state.qiaoUntilDone['schedule-1']
  assert.equal(record.status, 'later')
  assert.equal(record.nextAt, at(MONDAY, 9))
  assert.equal(record.defers, 1)
  assert.equal(h.state.questions['chat-m1'], undefined)
  // Monday to Friday of the next week: again each morning, moved each evening.
  const days = [MONDAY, 15, 16, 17, 18]
  for (const [index, day] of days.entries()) {
    h.clock.t = at(day, 9)
    await h.rt.qiaoUntilDoneTick()
    assert.equal(h.state.questions['chat-m1']?.qiaoReminder?.taskId, 'schedule-1', `day ${day}`)
    h.clock.t = at(day, 18)
    await h.rt.qiaoUntilDoneTick()
    if (index < days.length - 1) assert.equal(h.state.qiaoUntilDone['schedule-1'].defers, index + 2)
  }
  await h.settled()
  // Five times moved, six times reminded: it stops.
  assert.equal(h.state.questions['chat-m1'], undefined)
  assert.equal(h.state.qiaoUntilDone['schedule-1'], undefined)
  assert.match(h.lines.at(-1).text, /「提醒江州海天预约调试」已经提醒了 6 天都没回，先不再提醒了/)
  // A one-off task is not paused: dsh ended it already.
  assert.deepEqual(h.actives, [])
  h.clock.t = at(21, 9)
  await h.rt.qiaoUntilDoneTick()
  assert.equal(h.state.questions['chat-m1'], undefined)
})

test('the user says it in the chat: the turn note lists it, the Bot ends it with schedule_edit (no matching of words)', async () => {
  const h = await made()
  await h.goesOff()
  h.clock.t = at(FRIDAY, 11)
  const note = h.noteOf(await h.step('chat-m1', 7, [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '海天约好了，周三去' }] }]))
  assert.match(note, /^\[Qiao\] Reminders waiting on the user's word that they are done: "提醒江州海天预约调试" \(id schedule-1, reminded 今天 09:00\)\. When the user's message says one is done or no longer needed, end it with schedule_edit/)
  // The words alone change nothing.
  assert.equal(h.state.qiaoUntilDone['schedule-1'].status, 'waiting')
  const before = h.calls.length
  const said = await h.tool('schedule_edit').execute({ id: 'schedule-1', action: 'update', reminder_done: true }, h.exec)
  assert.match(said, /^Done: Qiao stops reminding the user of "提醒江州海天预约调试"/)
  assert.equal(h.calls.length, before)
  assert.equal(h.state.questions['chat-m1'], undefined)
  assert.equal(h.state.qiaoUntilDone['schedule-1'], undefined)
  // Nothing waits any more: no note.
  assert.equal(h.noteOf(await h.step('chat-m1', 8, [{ role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '好' }] }])), '')
  assert.match(await h.tool('schedule_edit').execute({ id: 'schedule-1', action: 'update', reminder_done: true }, h.exec), /no reminder waiting/)
})

test('schedule_edit: until_done on an existing task, off again, and a deleted task forgets it', async () => {
  const h = host()
  h.rt.qiaoScheduleVariants(h.agent, 'chat-m1')
  assert.match(await h.tool('schedule_edit').execute({ id: 'schedule-1', action: 'update', until_done: true, day_end: '17:30' }, h.exec), /now waits on the user's word/)
  assert.deepEqual(h.calls, [])
  assert.equal(h.state.qiaoUntilDone['schedule-1'].dayEnd, '17:30')
  assert.equal(h.state.qiaoUntilDone['schedule-1'].title, TITLE)
  assert.match(await h.tool('schedule_edit').execute({ id: 'schedule-1', action: 'update', day_end: '6pm' }, h.exec), /HH:MM/)
  assert.match(await h.tool('schedule_edit').execute({ id: 'nope', action: 'update', until_done: true }, h.exec), /No task nope/)
  // With a change of dsh's too: dsh's tool gets only its own fields.
  await h.tool('schedule_edit').execute({ id: 'schedule-1', action: 'update', title: '约海天', until_done: true }, h.exec)
  assert.deepEqual(h.calls.at(-1), ['edit', { id: 'schedule-1', action: 'update', title: '约海天' }])
  assert.equal(h.state.qiaoUntilDone['schedule-1'].title, '约海天')
  await h.tool('schedule_edit').execute({ id: 'schedule-1', action: 'update', until_done: false }, h.exec)
  assert.equal(h.state.qiaoUntilDone['schedule-1'], undefined)
  await h.tool('schedule_edit').execute({ id: 'schedule-1', action: 'update', until_done: true }, h.exec)
  await h.tool('schedule_edit').execute({ id: 'schedule-1', action: 'delete' }, h.exec)
  assert.deepEqual(h.calls.at(-1), ['edit', { id: 'schedule-1', action: 'delete' }])
  assert.equal(h.state.qiaoUntilDone['schedule-1'], undefined)
})

test('a task deleted (Settings, another computer) or its Bot deleted: no more lines or cards', async () => {
  const h = await made()
  await h.goesOff()
  h.answer('1 小时后再提醒')
  await h.settled()
  const lines = h.lines.length
  // Deleted where Qiao did not see it: the clock finds it gone.
  h.tasks.delete('schedule-1')
  h.clock.t = at(FRIDAY, 10)
  await h.rt.qiaoUntilDoneTick()
  await h.settled()
  assert.equal(h.state.questions['chat-m1'], undefined)
  assert.equal(h.state.qiaoUntilDone['schedule-1'], undefined)
  assert.equal(h.lines.length, lines)
  // Deleted in Settings / by the cloud copy: told at once.
  const s = await made()
  await s.goesOff()
  s.rt.qiaoUntilDoneForget('schedule-1')
  assert.equal(s.state.qiaoUntilDone['schedule-1'], undefined)
  assert.equal(s.state.questions['chat-m1'], undefined)
  // The Bot deleted: told at once, and the clock drops what is left of one it was not told of.
  const b = await made()
  await b.goesOff()
  b.rt.qiaoUntilDoneBotGone('m1')
  assert.deepEqual(b.state.qiaoUntilDone, {})
  const c = await made()
  await c.goesOff()
  c.bots.delete('m1')
  c.clock.t = at(FRIDAY, 18)
  await c.rt.qiaoUntilDoneTick()
  assert.equal(c.state.qiaoUntilDone['schedule-1'], undefined)
})

test('a repeating task: no reminder of Qiao\'s the next day (its own next time is the move); moves add up across occurrences, then it pauses', async () => {
  const h = host()
  h.rt.qiaoScheduleVariants(h.agent, 'chat-m1')
  await h.tool('schedule_edit').execute({ id: 'schedule-2', action: 'update', until_done: true }, h.exec)
  assert.equal(h.state.qiaoUntilDone['schedule-2'].oneOff, false)
  const days = [FRIDAY, MONDAY, 15, 16, 17, 18]
  for (const [index, day] of days.entries()) {
    h.clock.t = at(day, 9)
    await h.goesOff(30 + index, ['schedule-2'])
    assert.equal(h.state.questions['chat-m1']?.qiaoReminder?.taskId, 'schedule-2', `day ${day}`)
    h.clock.t = at(day, 18)
    await h.rt.qiaoUntilDoneTick()
    // The card does not stay overnight.
    assert.equal(h.state.questions['chat-m1'], undefined)
    if (index < days.length - 1) {
      assert.equal(h.state.qiaoUntilDone['schedule-2'].status, 'set')
      assert.equal(h.state.qiaoUntilDone['schedule-2'].nextAt, undefined)
      assert.equal(h.state.qiaoUntilDone['schedule-2'].defers, index + 1)
      // Nothing of Qiao's the next morning: dsh's own occurrence comes.
      h.clock.t = at(day, 23)
      await h.rt.qiaoUntilDoneTick()
      assert.equal(h.state.questions['chat-m1'], undefined)
    }
  }
  await h.settled()
  assert.deepEqual(h.actives, [['schedule-2', false]])
  assert.equal(h.state.qiaoUntilDone['schedule-2'], undefined)
  assert.match(h.lines.at(-1).text, /已经提醒了 6 天都没回/)
  // 办好了 on a repeating task: it stays for its next time, its count starts over.
  const r = host()
  r.rt.qiaoScheduleVariants(r.agent, 'chat-m1')
  await r.tool('schedule_edit').execute({ id: 'schedule-2', action: 'update', until_done: true }, r.exec)
  await r.goesOff(3, ['schedule-2'])
  r.clock.t = at(FRIDAY, 18)
  await r.rt.qiaoUntilDoneTick()
  r.clock.t = at(MONDAY, 9)
  await r.goesOff(4, ['schedule-2'])
  r.answer('办好了')
  assert.equal(r.state.qiaoUntilDone['schedule-2'].status, 'set')
  assert.equal(r.state.qiaoUntilDone['schedule-2'].defers, undefined)
})

test('the card taken away by something else (the user typed, dismissed, another card): it does not come back that day', async () => {
  const h = await made()
  await h.goesOff()
  assert.equal(h.state.questions['chat-m1'].qiaoReminder.taskId, 'schedule-1')
  // 远山 12-15: the user typed, the card went, and a minute later it was back — four times.
  delete h.state.questions['chat-m1']
  for (const minute of [1, 2, 30]) {
    h.clock.t = at(FRIDAY, 9, minute)
    await h.rt.qiaoUntilDoneTick()
    assert.equal(h.state.questions['chat-m1'], undefined)
  }
  assert.equal(h.state.qiaoUntilDone['schedule-1'].card, undefined)
  // Still waiting on the user: the note lists it, and it moves on at the day's end as before.
  assert.match(h.rt.qiaoUntilDoneNote('chat-m1'), /schedule-1/)
  h.clock.t = at(FRIDAY, 18)
  await h.rt.qiaoUntilDoneTick()
  assert.equal(h.state.qiaoUntilDone['schedule-1'].nextAt, at(MONDAY, 9))
  // The next time it goes off, its card is up again (once).
  h.clock.t = at(MONDAY, 9)
  await h.rt.qiaoUntilDoneTick()
  await h.settled()
  assert.equal(h.state.questions['chat-m1'].qiaoReminder.taskId, 'schedule-1')
})

test('the Bot asked with its own card in the reminder turn: no card of Qiao\'s, not later either', async () => {
  const h = await made()
  await h.step('chat-m1', 3, [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: batch(['schedule-1']) }] }])
  // The Bot's ask_user during the turn.
  h.state.questions['chat-m1'] = { id: 'bots-own', question: '【1/12】恒劲的签发资料提交了吗？', options: [{ label: '提交了' }] }
  h.event('chat-m1', 'turn/end', { turn: 3 })
  assert.equal(h.state.questions['chat-m1'].id, 'bots-own')
  assert.equal(h.state.qiaoUntilDone['schedule-1'].covered, true)
  // The user answers the Bot's card: the slot is free, and Qiao's card still does not follow.
  delete h.state.questions['chat-m1']
  h.clock.t = at(FRIDAY, 9, 5)
  await h.rt.qiaoUntilDoneTick()
  assert.equal(h.state.questions['chat-m1'], undefined)
  // A view card (show_view) counts the same.
  const v = await made()
  await v.step('chat-m1', 3, [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: batch(['schedule-1']) }] }])
  v.state.views = { 'chat-m1': { id: 'form-1' } }
  v.event('chat-m1', 'turn/end', { turn: 3 })
  assert.equal(v.state.questions['chat-m1'], undefined)
  assert.equal(v.state.qiaoUntilDone['schedule-1'].covered, true)
})

test('the user answers a card: the turn note lists the reminders still waiting, so the Bot can end one', async () => {
  const h = await made()
  await h.goesOff()
  delete h.state.questions['chat-m1']
  const note = h.noteOf(await h.step('chat-m1', 4, [{ role: 'user', source: { kind: 'user-question-reply' }, content: [{ type: 'text', text: '{}' }] }]))
  assert.match(note, /Reminders waiting on the user's word that they are done: "提醒江州海天预约调试" \(id schedule-1/)
})

test('paused (by the Bot, or in Settings): its card goes and nothing more comes until resumed', async () => {
  const h = await made()
  h.tasks.set('schedule-2', 'x')
  await h.goesOff()
  assert.ok(h.state.questions['chat-m1'])
  await h.tool('schedule_edit').execute({ id: 'schedule-1', action: 'update', active: false }, h.exec)
  assert.deepEqual(h.calls.at(-1), ['edit', { id: 'schedule-1', action: 'update', active: false }])
  assert.equal(h.state.questions['chat-m1'], undefined)
  // Kept (a one-off too) for when it is resumed, but waiting on nothing.
  assert.equal(h.state.qiaoUntilDone['schedule-1'].status, 'set')
  h.clock.t = at(MONDAY, 9)
  await h.rt.qiaoUntilDoneTick()
  assert.equal(h.state.questions['chat-m1'], undefined)
  // In Settings: the clock finds it paused.
  const s = await made()
  await s.goesOff()
  s.rt.qiaoScheduleView = async id => ({ id, title: TITLE, kind: 'rrule', rrule: ONCE, status: 'paused' })
  s.clock.t = at(FRIDAY, 9, 1)
  await s.rt.qiaoUntilDoneTick()
  assert.equal(s.state.questions['chat-m1'], undefined)
  assert.equal(s.state.qiaoUntilDone['schedule-1'].status, 'set')
  assert.equal(s.lines.length, 0)
})

test('the card says what the Bot said when it went off; a later reminder keeps it', async () => {
  const h = await made()
  await h.step('chat-m1', 3, [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: batch(['schedule-1']) }] }])
  h.event('chat-m1', 'assistant/message', { message: { content: [{ type: 'text', text: '老板，该跟江州海天约调试了，第 12 行。' }] } })
  h.event('chat-m1', 'turn/end', { turn: 3 })
  const card = h.state.questions['chat-m1']
  assert.equal(card.question, '提醒：江州海天预约调试')
  assert.equal(card.detail, '老板，该跟江州海天约调试了，第 12 行。')
  h.answer('1 小时后再提醒')
  h.clock.t = at(FRIDAY, 10)
  await h.rt.qiaoUntilDoneTick()
  assert.equal(h.state.questions['chat-m1'].detail, '老板，该跟江州海天约调试了，第 12 行。')
  // Nothing said: the line of before.
  assert.match(reminderCard({ title: TITLE }, { taskId: 'x', now: at(FRIDAY, 9) }).detail, /^办好了吗/)
})

test('the user writes on the card: the choice still counts, and only their words go on to the Bot, with what Qiao did', async () => {
  const h = await made()
  await h.goesOff()
  const card = h.state.questions['chat-m1']
  // Words only: the host keeps waiting, the Bot gets the words.
  const words = h.rt.qiaoReminderAnswered('chat-m1', card, { selected: [], custom: '恒劲客户经理昨天交了' })
  assert.deepEqual(words.answer, { selected: [], custom: '恒劲客户经理昨天交了' })
  assert.deepEqual(words.question.options, [])
  assert.match(words.question.detail, /not yours, for scheduled task schedule-1\. The user picked nothing: Qiao keeps reminding them/)
  assert.equal(h.state.questions['chat-m1'], undefined)
  assert.equal(h.state.qiaoUntilDone['schedule-1'].status, 'waiting')
  // A choice and words: the choice is applied, the Bot hears it is done and gets no pick to act on.
  const k = await made()
  await k.goesOff()
  const both = k.rt.qiaoReminderAnswered('chat-m1', k.state.questions['chat-m1'], { selected: ['办好了'], custom: '已经交了' })
  assert.deepEqual(both.answer.selected, [])
  assert.match(both.question.detail, /picked "办好了": Qiao ended the reminder already/)
  assert.equal(k.state.qiaoUntilDone['schedule-1'], undefined)
  // A choice only: the host's, as before.
  const c = await made()
  await c.goesOff()
  assert.equal(c.rt.qiaoReminderAnswered('chat-m1', c.state.questions['chat-m1'], { selected: ['不用了'] }), true)
})

test('the card body: not what the Bot says after the user steered the reminder turn', async () => {
  const h = await made()
  await h.step('chat-m1', 3, [{ role: 'user', source: { kind: 'schedule' }, content: [{ type: 'text', text: batch(['schedule-1']) }] }])
  h.event('chat-m1', 'assistant/message', { message: { content: [{ type: 'text', text: '该约海天调试了。' }] } })
  h.event('chat-m1', 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '顺便把周报发我' }] })
  h.event('chat-m1', 'assistant/message', { message: { content: [{ type: 'text', text: '周报在这里。' }] } })
  h.event('chat-m1', 'turn/end', { turn: 3 })
  assert.equal(h.state.questions['chat-m1'].detail, '该约海天调试了。')
})

test('reminder_done / until_done: only the Bot whose reminder it is', async () => {
  const h = await made()
  await h.goesOff()
  const other = { agent: { id: 'chat-m2', session: { id: 'chat-m2' } } }
  h.rt.chatOwners.set('chat-m2', 'm2')
  assert.match(await h.tool('schedule_edit').execute({ id: 'schedule-1', action: 'update', reminder_done: true }, other), /another Bot's/)
  assert.match(await h.tool('schedule_edit').execute({ id: 'schedule-1', action: 'update', until_done: false }, other), /another Bot's/)
  assert.equal(h.state.qiaoUntilDone['schedule-1'].status, 'waiting')
})

test('the schedule service cannot tell (not up yet at start or reload, an error): the reminder is kept for the next tick, not dropped', async () => {
  const h = await made()
  await h.goesOff()
  h.answer('1 小时后再提醒')
  await h.settled()
  h.unsure.value = true
  h.clock.t = at(FRIDAY, 10)
  await h.rt.qiaoUntilDoneTick()
  await h.settled()
  assert.notEqual(h.state.qiaoUntilDone['schedule-1'], undefined, 'kept while it cannot tell')
  h.unsure.value = false
  await h.rt.qiaoUntilDoneTick()
  await h.settled()
  assert.ok(h.lines.some(line => /提醒/.test(String(line.text ?? ''))), 'reminded once it can tell')
})

// Lab 12-16: two reminders due at one time, one message of the Bot's — one card for both, its answer for both.
test('reminders that went off in one turn: one card naming them all; its answer is for every one, in one line', async () => {
  const h = await made()
  await h.tool('schedule_edit').execute({ id: 'schedule-2', action: 'update', title: '问明辉测试结果', until_done: true }, h.exec)
  const ids = Object.keys(h.state.qiaoUntilDone)
  assert.equal(ids.length, 2)
  await h.goesOff(3, ids)
  const card = h.state.questions['chat-m1']
  assert.deepEqual(card.qiaoReminder.taskIds, ids)
  assert.equal(card.question, '提醒：江州海天预约调试、问明辉测试结果')
  // No second card once this one is answered.
  const before = h.lines.length
  assert.equal(h.answer('1 小时后再提醒'), true)
  await h.settled()
  assert.equal(h.state.questions['chat-m1'], undefined)
  assert.equal(h.lines.length, before + 1)
  for (const id of ids) assert.equal(h.state.qiaoUntilDone[id].status, 'later')
  await h.rt.qiaoUntilDoneTick()
  assert.equal(h.state.questions['chat-m1'], undefined)
  // An hour on: both again (each its line; one card, the second waits for the first).
  h.clock.t += 61 * 60_000
  await h.rt.qiaoUntilDoneTick()
  assert.equal(h.state.questions['chat-m1']?.qiaoReminder !== undefined, true)
  assert.equal(h.answer('办好了'), true)
  await h.settled()
  await h.rt.qiaoUntilDoneTick()
  if (h.state.questions['chat-m1'] !== undefined) { assert.equal(h.answer('办好了'), true); await h.settled() }
  // The one-off one is gone; the daily one waits for its next time.
  assert.deepEqual(Object.entries(h.state.qiaoUntilDone).map(([id, record]) => [id, record.status]), [['schedule-2', 'set']])
})

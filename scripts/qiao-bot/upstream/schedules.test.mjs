import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../../../internal/app/plugins/qiao-bot/index.js'
import { fakeContext } from '../fake-ctx.js'
import { lowFrequency, reminderText, rruleLowFrequency, scheduleNotice } from '../../../internal/app/plugins/qiao-bot/src/host/schedules.js'

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '帮你安排、分派任务', instructions: '', createdAt: 1 },
    w1: { id: 'w1', sessionId: 'w2', name: 'Writer', role: '', instructions: '', createdAt: 2, segments: [{ sessionId: 'w1', endedAt: 3 }] },
  },
  rooms: { g1: { id: 'g1', name: 'Launch', named: true, members: ['m1', 'w1'], admin: 'm1', mode: 'admin', notice: '', createdAt: 4 } },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

// An in-memory stand-in for the schedule service of DSH 0.2.2, as strict about what it is
// handed as the real one (dsh-schedule lib/index.js: create, catalog, view, edit, notify):
// Qiao: the service changed between 0.2.1 and 0.2.2, and a stand-in that takes anything hid it.
const SELECTORS = { after: 'after_seconds', at: 'at', every: 'every_seconds', daily: 'daily', weekly: 'weekly', cron: 'cron', rrule: 'rrule' }
function scheduleService() {
  const tasks = new Map()
  // Each "[SCHEDULE CHANGE]" notice the real service would inject: [sessionId, change, task id].
  const notices = []
  let next = 1
  const refuse = (code, message) => Object.assign(new Error(message), { code })
  const recordOf = (id, title, prompt, timing) => {
    const keys = Object.keys(timing ?? {})
    if (timing === null || typeof timing !== 'object' || !(timing.kind in SELECTORS) || keys.length !== 2 || !keys.includes(SELECTORS[timing.kind])) throw refuse('invalid_rule', 'timing must contain exactly kind and its matching selector.')
    if (typeof prompt !== 'string' || prompt.trim() === '') throw refuse('invalid_prompt', 'prompt must be non-empty after trimming.')
    const value = timing[SELECTORS[timing.kind]]
    return {
      id, kind: timing.kind, title, prompt: prompt.trim(),
      scheduledAt: timing.kind === 'at' ? value : '2030-01-01T01:00:00.000Z',
      ...(timing.kind === 'every' ? { everySeconds: value } : {}),
      ...(value?.time ? { time: value.time } : {}),
      ...(value?.time_zone ? { timeZone: value.time_zone } : {}),
      ...(value?.weekdays ? { weekdays: value.weekdays } : {}),
      ...(value?.expression ? { expression: value.expression } : {}),
    }
  }
  const targetOf = (target) => {
    if (target?.kind !== 'session' || typeof target.sessionId !== 'string' || Object.keys(target).length !== 2) throw refuse('invalid_rule', 'target')
    return { kind: 'session', sessionId: target.sessionId }
  }
  const entry = task => ({ ...task.record, target: task.target, involvedSessionIds: [...task.involved], status: task.status })
  const notify = (task, actor, change) => { for (const sessionId of task.involved) if (sessionId !== actor) notices.push([sessionId, change, task.record.id]) }
  return {
    tasks,
    notices,
    on: sessionId => [...tasks.values()].filter(task => task.target.sessionId === sessionId),
    async create(request, actorSessionId) {
      if (request === null || typeof request !== 'object') throw new TypeError('create takes a request')
      const id = `schedule-${next++}`
      const target = targetOf(request.target)
      const task = { record: recordOf(id, request.title, request.prompt, request.timing), target, involved: new Set([actorSessionId, target.sessionId].filter(Boolean)), status: 'active' }
      tasks.set(id, task)
      notify(task, actorSessionId, 'created')
      return entry(task)
    },
    async catalog() { return [...tasks.values()].map(entry) },
    async view({ id }) { return tasks.has(id) ? entry(tasks.get(id)) : { id, code: 'schedule_not_found' } },
    async edit(request, actorSessionId) {
      const task = tasks.get(request.id)
      if (request.action === 'update' && Object.keys(request.patch ?? {}).length === 0) throw refuse('invalid_rule', 'An update patch requires at least one field.')
      if (task === undefined) return { id: request.id, code: 'schedule_not_found' }
      if (request.action === 'delete') {
        tasks.delete(request.id)
        notify(task, actorSessionId, 'deleted')
        return { id: request.id, deleted: true }
      }
      if (request.action !== 'update') throw new TypeError('edit takes update or delete')
      const { title, prompt, timing, target, active, ...unknown } = request.patch
      if (Object.keys(unknown).length > 0) throw refuse('invalid_rule', `unknown patch field ${Object.keys(unknown)}`)
      if (target !== undefined) task.target = targetOf(target)
      if (timing !== undefined) task.record = recordOf(task.record.id, title ?? task.record.title, prompt ?? task.record.prompt, timing)
      else task.record = { ...task.record, ...(title === undefined ? {} : { title }), ...(prompt === undefined ? {} : { prompt: prompt.trim() }) }
      if (active === false) task.status = 'paused'
      else if (active === true) task.status = 'active'
      for (const sessionId of [actorSessionId, task.target.sessionId]) if (sessionId) task.involved.add(sessionId)
      notify(task, actorSessionId, 'updated')
      return entry(task)
    },
  }
}
const daily = { kind: 'daily', daily: { time: '09:00:00', time_zone: 'UTC' } }
const hourly = { kind: 'every', every_seconds: 3600 }
const on = sessionId => ({ kind: 'session', sessionId })

function setup(services = {}) {
  const home = mkdtempSync(join(tmpdir(), 'dsb-schedules-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const ctx = fakeContext({ services })
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (route) => { ctx.route = route; return register(route) }
  const rt = createRuntime(ctx, { home })
  const call = async (endpoint, payload) => (await ctx.route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))).json()
  return { ctx, home, call, rt }
}

test('without the schedule service the page says so and creating is refused', async (t) => {
  const { ctx, home, call } = setup()
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  assert.deepEqual((await call('schedules', {})).value, { available: false, tasks: [] })
  const refused = await call('schedule-create', { target: 'm1', title: 'Briefing', prompt: 'Sum up', when: { kind: 'daily', time: '09:00', timeZone: 'Asia/Shanghai' } })
  assert.equal(refused.ok, false)
  assert.match(refused.error.message, /Automation tasks are off/)
})

test('tasks are created on the Bot’s current part, listed by Bot, and deleted', async (t) => {
  const schedule = scheduleService()
  const { ctx, home, call } = setup({ schedule })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  const made = await call('schedule-create', { target: 'w1', title: ' Briefing ', prompt: 'Sum up the day', when: { kind: 'daily', time: '09:00', timeZone: 'Asia/Shanghai' } })
  assert.equal(made.ok, true, JSON.stringify(made))
  const [created] = [...schedule.tasks.values()]
  assert.deepEqual(created.target, { kind: 'session', sessionId: 'w2' })
  assert.deepEqual([created.record.kind, created.record.time, created.record.timeZone], ['daily', '09:00:00', 'Asia/Shanghai'])
  assert.equal(created.record.title, 'Briefing')
  // The page reads a task's Session as `sessionId`, as before.
  assert.deepEqual(made.value.tasks.map(task => [task.title, task.sessionId, task.botId, task.status]), [['Briefing', 'w2', 'w1', 'active']])

  await schedule.create({ title: 'Old part', prompt: 'x', timing: hourly, target: on('w1') }, 'w1')
  await schedule.create({ title: 'Not ours', prompt: 'x', timing: hourly, target: on('outside') }, 'outside')
  const listed = (await call('schedules', {})).value
  assert.equal(listed.available, true)
  assert.deepEqual(listed.tasks.map(task => [task.title, task.botId]), [['Briefing', 'w1'], ['Old part', 'w1']])

  const weekly = await call('schedule-create', { target: 'm1', title: 'Week', prompt: 'Plan', when: { kind: 'weekly', time: '18:30', timeZone: 'UTC', weekdays: [5, 1, 1, 9] } })
  assert.equal(weekly.ok, true, JSON.stringify(weekly))
  assert.deepEqual([[...schedule.tasks.values()].at(-1).record].map(record => [record.kind, record.time, record.timeZone, record.weekdays]), [['weekly', '18:30:00', 'UTC', [1, 5]]])
  const every = await call('schedule-create', { target: 'm1', title: 'Ping', prompt: 'Check', when: { kind: 'every', minutes: 30 } })
  assert.equal([...schedule.tasks.values()].at(-1).record.everySeconds, 1800, JSON.stringify(every))
  const once = await call('schedule-create', { target: 'm1', title: 'Once', prompt: 'Go', when: { kind: 'at', at: '2031-05-06T07:08:00Z' } })
  assert.deepEqual([once.ok, [...schedule.tasks.values()].at(-1).record.scheduledAt], [true, '2031-05-06T07:08:00.000Z'])

  for (const [when, message] of [
    [{ kind: 'at', at: '2000-01-01T00:00:00Z' }, /future/],
    [{ kind: 'weekly', time: '09:00', weekdays: [] }, /at least one day/],
    [{ kind: 'daily', time: '9am' }, /time of day/],
    [{ kind: 'every', minutes: 0 }, /1 minute to 7 days/],
  ]) {
    const refused = await call('schedule-create', { target: 'm1', title: 'x', prompt: 'y', when })
    assert.match(refused.error.message, message)
  }
  assert.match((await call('schedule-create', { target: 'm1', title: '', prompt: 'y', when: { kind: 'every', minutes: 5 } })).error.message, /name/)

  const removed = await call('schedule-delete', { sessionId: 'w2', id: created.record.id })
  assert.deepEqual(removed.value.tasks.map(task => task.title), ['Old part', 'Week', 'Ping', 'Once'])
  assert.match((await call('schedule-delete', { sessionId: 'outside', id: 'schedule-3' })).error.message, /No such task/)
  // Another Bot's task is not deleted by naming this Bot's Session.
  const week = [...schedule.tasks.values()].find(task => task.record.title === 'Week')
  assert.match((await call('schedule-delete', { sessionId: 'w2', id: week.record.id })).error.message, /No such task/)
  assert.equal(schedule.tasks.has(week.record.id), true)
  // What the user does on the page is not told to the Bot as a change "made outside its Session".
  assert.deepEqual(schedule.notices, [])
})

test('a group chat task lives on the group Session and lists under the group', async (t) => {
  const schedule = scheduleService()
  const { ctx, home, call } = setup({ schedule })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  const made = await call('schedule-create', { target: 'g1', title: 'Standup', prompt: 'Where are we?', when: { kind: 'daily', time: '10:00', timeZone: 'UTC' } })
  assert.equal(made.ok, true, JSON.stringify(made))
  assert.equal([...schedule.tasks.values()][0].target.sessionId, 'g1')
  assert.deepEqual(made.value.tasks.map(task => [task.title, task.roomId, task.botId]), [['Standup', 'g1', undefined]])
  assert.match((await call('schedule-create', { target: 'nobody', title: 'x', prompt: 'y', when: { kind: 'every', minutes: 5 } })).error.message, /No such Bot or group chat/)
})

test('a due reminder reaches a group as its prompts', () => {
  const one = ['[SCHEDULE REMINDER]', 'framing', 'schedule_id_json: "s1"', 'occurrence_at: 2030-01-01T00:00:00Z', 'reminder_prompt_json: "Where are we?"'].join('\n')
  assert.equal(reminderText(one), '[Scheduled task] Where are we?')
  const batch = ['[SCHEDULE REMINDER BATCH]', 'framing', `reminders_json: ${JSON.stringify([{ schedule_id: 'a', reminder_prompt: 'One' }, { schedule_id: 'b', reminder_prompt: 'Two' }])}`].join('\n')
  assert.equal(reminderText(batch), '[Scheduled task] One\n[Scheduled task] Two')
  assert.equal(reminderText('plain text'), 'plain text')
})

test('a notice that a task was changed elsewhere is not a reminder', async (t) => {
  const notice = ['[SCHEDULE CHANGE]', 'A scheduled task involving this session was changed outside this session. This notice is not a delivery of the task and needs no action.', 'change: deleted', 'schedule_id_json: "s1"', 'schedule_title_json: "Briefing"'].join('\n')
  assert.equal(scheduleNotice(notice), true)
  assert.equal(scheduleNotice('[SCHEDULE REMINDER]\nreminder_prompt_json: "x"'), false)
  assert.equal(scheduleNotice(undefined), false)
  // The note a turn opens with: a due reminder opens it for the user, the notice opens nothing.
  const { ctx, home, rt } = setup({ schedule: scheduleService() })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  await rt.load()
  const message = text => ({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'schedule' } })
  assert.match(rt.qiaoTurnNote('w2', [message('[SCHEDULE REMINDER]\nreminder_prompt_json: "Sum up"')], 1) ?? '', /scheduled task opened this turn/)
  assert.equal(rt.qiaoTurnNote('w2', [message(notice)], 2), undefined)
})

test('a fresh part takes its tasks along in place; a failed move resumes; ended tasks stay', async (t) => {
  const schedule = scheduleService()
  const { ctx, home, rt } = setup({ schedule })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  const first = await schedule.create({ title: 'Ping', prompt: 'Check', timing: hourly, target: on('w2') }, 'w2')
  const second = await schedule.create({ title: 'Ping', prompt: 'Check', timing: hourly, target: on('w2') }, 'w2')
  const paused = await schedule.create({ title: 'Later', prompt: 'Check', timing: daily, target: on('w2') }, 'w2')
  await schedule.edit({ id: paused.id, action: 'update', patch: { active: false } }, 'w2')
  const ended = await schedule.create({ title: 'Done', prompt: 'Check', timing: daily, target: on('w2') }, 'w2')
  schedule.tasks.get(ended.id).status = 'ended'
  await schedule.create({ title: 'Other Bot', prompt: 'x', timing: hourly, target: on('m1') }, 'm1')

  const edit = schedule.edit
  let attempts = 0
  schedule.edit = async (...args) => {
    if (++attempts === 2) throw new Error('down')
    return edit(...args)
  }
  await assert.rejects(rt.moveSchedules('w2', 's9'), /down/)
  assert.equal(schedule.on('s9').length, 1)

  schedule.edit = edit
  await rt.moveSchedules('w2', 's9')
  // The same tasks, by id, paused one included; the ended one and the other Bot's stay.
  assert.deepEqual(schedule.on('s9').map(task => task.record.id).sort(), [first.id, second.id, paused.id].sort())
  assert.deepEqual(schedule.on('w2').map(task => task.record.title), ['Done'])
  assert.equal(schedule.tasks.get(paused.id).status, 'paused')
  assert.equal(schedule.on('m1').length, 1)
})

test('a task\'s title and prompt are rewritten in place after a rename', async (t) => {
  const schedule = scheduleService()
  const { ctx, home, rt } = setup({ schedule })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  const task = await schedule.create({ title: 'Ask Writer', prompt: 'Have Writer sum up the day', timing: daily, target: on('m1') }, 'm1')
  assert.deepEqual((await rt.scheduleMentions('Writer')).map(place => [place.sessionId, place.id]), [['m1', task.id]])
  schedule.notices.length = 0
  assert.equal(await rt.rewriteSchedule('m1', task.id, text => text.replaceAll('Writer', 'Scribe')), true)
  assert.deepEqual([schedule.tasks.get(task.id).record.title, schedule.tasks.get(task.id).record.prompt, schedule.tasks.get(task.id).record.time], ['Ask Scribe', 'Have Scribe sum up the day', '09:00:00'])
  assert.deepEqual(schedule.notices, [])
  // Not through another Session, and not a task that is gone.
  assert.equal(await rt.rewriteSchedule('w2', task.id, text => text), false)
  assert.equal(await rt.rewriteSchedule('m1', 'schedule-404', text => text), false)
})

// Qiao: what the team shared by the user's computers compares between them (qiao/cloud-snapshot.js).
test('the repeating tasks that are on are listed with what and when, and one is removed when asked', async (t) => {
  const schedule = scheduleService()
  const { ctx, home, rt } = setup({ schedule })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  await rt.load()
  const weekly = await schedule.create({ title: 'Week', prompt: 'Plan', timing: { kind: 'weekly', weekly: { time: '18:30:00', time_zone: 'UTC', weekdays: [1, 5] } }, target: on('m1') }, 'm1')
  await schedule.create({ title: 'Once', prompt: 'Go', timing: { kind: 'at', at: '2031-05-06T07:08:00.000Z' }, target: on('m1') }, 'm1')
  const paused = await schedule.create({ title: 'Off', prompt: 'x', timing: daily, target: on('m1') }, 'm1')
  await schedule.edit({ id: paused.id, action: 'update', patch: { active: false } }, 'm1')
  await schedule.create({ title: 'Group', prompt: 'Standup', timing: hourly, target: on('g1') }, 'g1')
  await schedule.create({ title: 'Not ours', prompt: 'x', timing: hourly, target: on('outside') }, 'outside')
  assert.deepEqual(await rt.qiaoScheduleList(), [
    { sessionId: 'm1', id: weekly.id, owner: 'm1', title: 'Week', prompt: 'Plan', when: 'weekly|18:30:00|UTC|1,5||' },
    { sessionId: 'g1', id: 'schedule-4', owner: 'g1', title: 'Group', prompt: 'Standup', when: 'every||||3600|' },
  ])
  schedule.notices.length = 0
  assert.equal(await rt.qiaoScheduleDelete('g1', weekly.id), false, 'not through another Session')
  assert.equal(await rt.qiaoScheduleDelete('m1', weekly.id), true)
  assert.equal(schedule.tasks.has(weekly.id), false)
  assert.equal(await rt.qiaoScheduleDelete('m1', weekly.id), false, 'gone')
  assert.deepEqual(schedule.notices, [])
})

// Qiao (kb rule-packs design §20.3 H4): a Bot's seldom task runs where the user sees it.
const DAILY_RULE = 'DTSTART;TZID=Asia/Shanghai:20261212T090000\nRRULE:FREQ=DAILY'
const POLL_RULE = 'DTSTART;TZID=Asia/Shanghai:20261212T090000\nRRULE:FREQ=MINUTELY;INTERVAL=5'

test('lowFrequency: one-off, daily, weekly, hourly and slower are seldom; minutes apart are not', () => {
  assert.equal(rruleLowFrequency(DAILY_RULE), true)
  assert.equal(rruleLowFrequency('DTSTART;TZID=UTC:20261212T090000'), true, 'one-off')
  assert.equal(rruleLowFrequency('DTSTART:20261212T090000Z\nRRULE:FREQ=HOURLY;INTERVAL=2'), true)
  assert.equal(rruleLowFrequency('DTSTART:20261212T090000Z\nRRULE:FREQ=MINUTELY;INTERVAL=60'), true)
  assert.equal(rruleLowFrequency(POLL_RULE), false)
  assert.equal(rruleLowFrequency('DTSTART:20261212T090000Z\nRRULE:FREQ=HOURLY;BYMINUTE=0,15,30,45'), false)
  assert.equal(rruleLowFrequency(undefined), false)
  assert.equal(lowFrequency({ kind: 'every', everySeconds: 3600 }), true)
  assert.equal(lowFrequency({ kind: 'every', everySeconds: 600 }), false)
  assert.equal(lowFrequency({ kind: 'cron', expression: '0 9 * * 1-5' }), true)
  assert.equal(lowFrequency({ kind: 'cron', expression: '*/5 * * * *' }), false)
  assert.equal(lowFrequency({ kind: 'daily' }), true)
  assert.equal(lowFrequency({ kind: 'rrule', rrule: POLL_RULE }), false)
})

test('a Bot\'s seldom schedule_create / schedule_edit with target new runs as this_session; polls, seats and Agent mode untouched', async (t) => {
  const schedule = scheduleService()
  const { ctx, home, rt } = setup({ schedule })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  await rt.load()
  rt.groupOwners.set('seat-w1', { botId: 'w1', roomId: 'g1' })
  const run = async (name, args, sessionId) => {
    let seen
    const exec = { name, arguments: Object.freeze(args), agent: { id: sessionId, session: { id: sessionId } } }
    // The whole tools/execute chain, as DSH runs it: each listener wraps the ones after it.
    const chain = (ctx.listeners.get('tools/execute') ?? []).filter(listener => listener.length >= 2)
    const step = index => (index === chain.length ? (seen = exec.arguments, 'ok') : chain[index](exec, () => step(index + 1)))
    await step(0)
    return { seen, after: exec.arguments }
  }
  const made = await run('schedule_create', { title: 'x', prompt: 'p', rrule: DAILY_RULE, target: 'new' }, 'm1')
  assert.equal(made.seen.target, 'this_session')
  assert.equal(made.after.target, 'new', 'the call\'s own record keeps what the model wrote')
  assert.equal((await run('schedule_create', { title: 'x', prompt: 'p', rrule: POLL_RULE, target: 'new' }, 'm1')).seen.target, 'new', 'a frequent poll keeps new Sessions')
  assert.equal((await run('schedule_create', { title: 'x', prompt: 'p', rrule: DAILY_RULE, target: 'new_once' }, 'g1')).seen.target, 'this_session', 'the group\'s own Session')
  assert.equal((await run('schedule_create', { title: 'x', prompt: 'p', rrule: DAILY_RULE, target: 'new' }, 'seat-w1')).seen.target, 'new', 'a seat is not the group')
  assert.equal((await run('schedule_create', { title: 'x', prompt: 'p', rrule: DAILY_RULE, target: 'new' }, 'agent-session')).seen.target, 'new', 'Agent mode is left alone')
  // An edit without a rule reads the task's timing.
  schedule.tasks.set('d1', { record: { id: 'd1', kind: 'daily', title: 'd', prompt: 'p' }, target: on('m1'), involved: new Set(['m1']), status: 'active' })
  schedule.tasks.set('p1', { record: { id: 'p1', kind: 'every', everySeconds: 300, title: 'p', prompt: 'p' }, target: on('m1'), involved: new Set(['m1']), status: 'active' })
  assert.equal((await run('schedule_edit', { id: 'd1', action: 'update', target: 'new' }, 'm1')).seen.target, 'this_session')
  assert.equal((await run('schedule_edit', { id: 'p1', action: 'update', target: 'new' }, 'm1')).seen.target, 'new')
})

test('seldom tasks a Bot made with target new are moved once: a group\'s to the group, a chat\'s to the Bot\'s current chat', async (t) => {
  const schedule = scheduleService()
  const { ctx, home, rt } = setup({ schedule })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  await rt.load()
  rt.groupOwners.set('seat-w1', { botId: 'w1', roomId: 'g1' })
  const raw = (id, target, involved, { status = 'active', record = { kind: 'daily' } } = {}) => schedule.tasks.set(id, { record: { id, title: id, prompt: 'p', ...record }, target, involved: new Set(involved), status })
  raw('n1', { kind: 'new', create: { cwd: '/w' } }, ['m1'])
  raw('n2', { kind: 'new_once', sessionId: 'fresh', create: { cwd: '/w' } }, ['w1', 'fresh'])
  raw('n3', { kind: 'new', create: {} }, ['outside'])
  raw('n4', { kind: 'new', create: {} }, ['m1'], { status: 'ended' })
  raw('n5', { kind: 'new', create: {} }, ['m1'], { record: { kind: 'every', everySeconds: 300 } })
  raw('n6', { kind: 'new', create: {} }, ['seat-w1'])
  raw('n7', { kind: 'new', create: {} }, ['g1'])
  rt.pastOwners.set('old-seat-w1', { botId: 'w1', roomId: 'g1' })
  raw('n8', { kind: 'new', create: {} }, ['old-seat-w1'])
  assert.equal(await rt.qiaoAdoptNewTargets(), 5)
  assert.deepEqual(schedule.tasks.get('n1').target, on('m1'))
  assert.deepEqual(schedule.tasks.get('n2').target, on('w2'), 'a past part\'s Bot goes to its current chat')
  assert.equal(schedule.tasks.get('n3').target.kind, 'new')
  assert.equal(schedule.tasks.get('n4').target.kind, 'new')
  assert.equal(schedule.tasks.get('n5').target.kind, 'new', 'a frequent poll stays')
  assert.deepEqual(schedule.tasks.get('n6').target, on('g1'), 'made from a seat: the group\'s Session')
  assert.deepEqual(schedule.tasks.get('n7').target, on('g1'))
  assert.deepEqual(schedule.tasks.get('n8').target, on('g1'), 'an earlier part of a seat: the group\'s Session, not the Bot\'s chat')
  // Set back to new afterwards (the edit is not turned again), and not moved a second time.
  schedule.tasks.get('n1').target = { kind: 'new', create: {} }
  assert.equal(await rt.qiaoAdoptNewTargets(), 0)
  assert.equal(schedule.tasks.get('n1').target.kind, 'new')
})

// User feedback 12-16 (lab u-group-schedule-fail): a daily task made from a seat ran each day in a Session nobody saw,
// until Qiao restarted. Moved to the group's own Session as soon as it is made.
test('a seldom task a Bot makes from its seat in a group with target new: moved to the group\'s Session right away', async (t) => {
  const schedule = scheduleService()
  const { ctx, home, rt } = setup({ schedule })
  t.after(async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) })
  await rt.load()
  rt.groupOwners.set('seat-w1', { botId: 'w1', roomId: 'g1' })
  const exec = { name: 'schedule_create', arguments: Object.freeze({ title: '发小红书', prompt: 'p', rrule: DAILY_RULE, target: 'new' }), agent: { id: 'seat-w1', session: { id: 'seat-w1' } } }
  const chain = (ctx.listeners.get('tools/execute') ?? []).filter(listener => listener.length >= 2)
  // What DSH's tool does: the task, with its maker among the involved Sessions.
  const step = index => (index === chain.length ? (schedule.tasks.set('s1', { record: { id: 's1', kind: 'daily', title: '发小红书', prompt: 'p' }, target: { kind: 'new', create: {} }, involved: new Set(['seat-w1']), status: 'active' }), 'ok') : chain[index](exec, () => step(index + 1)))
  assert.equal(await step(0), 'ok')
  for (let i = 0; i < 20 && schedule.tasks.get('s1').target.kind === 'new'; i++) await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(schedule.tasks.get('s1').target, on('g1'))
})

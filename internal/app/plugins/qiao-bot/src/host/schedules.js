// Scheduled tasks. DSH's schedule service stores each task with the Session it belongs
// to and, when it is due, sends its prompt to that Session as a new message. This
// module lists the team's tasks for Settings, creates and removes them there, and moves
// a Bot's tasks along when its chat goes on in a fresh part, so the Bot keeps seeing
// them. A group chat's task lives on the group's own Session, so the reminder reaches
// the group like a message from the user (see reminderText). DSH 0.2.0 mounts the service only with its Automation tasks bundle on, so
// the service is optional and every endpoint reports whether it is there.
//
// Qiao: written against the schedule service of DSH 0.2.2 (it changed from 0.2.1):
//  - a task names where it delivers as `target` ({ kind: 'session', sessionId }), and
//    `catalog()` returns it that way; the page and the rest of this plugin still read a
//    task's `sessionId`, which `tasksOf` puts back;
//  - `create(request, actorSessionId)` takes the timing as `{ kind, <its selector> }`;
//  - `edit({ id, action: 'update' | 'delete', patch }, actorSessionId)` renames, moves to
//    another Session and removes a task in place, so a task that follows its Bot to a fresh
//    part keeps its identity and history;
//  - a change made outside a Session involved in a task is told to that Session's live
//    Agent as a "[SCHEDULE CHANGE]" message of source `schedule` (see scheduleNotice). The
//    calls here act as the task's own Session, so what the user does in Settings sends none.

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const MAX_TITLE = 120
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

const invalid = message => Object.assign(new Error(message), { code: 'bot/invalid' })

// DSH 0.2.2's notice that a task was changed outside this Session: it has the source of a
// due reminder but is none — it opens no turn for the user, and is no post to a group.
export const scheduleNotice = text => /^\[SCHEDULE CHANGE\]/.test(String(text ?? ''))

// What a group sees of a due reminder: DSH frames it for one Session's model
// ("[SCHEDULE REMINDER]" with JSON fields); the group gets each prompt as one line.
export function reminderText(text) {
  const prompts = []
  const one = /^reminder_prompt_json: (.*)$/m.exec(text)
  const batch = /^reminders_json: (.*)$/m.exec(text)
  try {
    if (one) prompts.push(JSON.parse(one[1]))
    if (batch) for (const entry of JSON.parse(batch[1])) prompts.push(entry.reminder_prompt)
  } catch {
    // A framing this module cannot read goes to the group as it came.
    return text
  }
  const lines = prompts.filter(prompt => typeof prompt === 'string' && prompt.trim() !== '')
  return lines.length === 0 ? text : lines.map(prompt => `[Scheduled task] ${prompt}`).join('\n')
}

// The settings form's timing as the create request's `timing`: its kind and that kind's selector.
function timingOf(when) {
  const zone = typeof when?.timeZone === 'string' && when.timeZone !== '' ? when.timeZone : 'UTC'
  switch (when?.kind) {
    case 'at': {
      const at = new Date(String(when.at ?? ''))
      if (Number.isNaN(at.getTime())) throw invalid('Pick a date and time')
      if (at.getTime() <= Date.now()) throw invalid('Pick a time in the future')
      return { kind: 'at', at: at.toISOString() }
    }
    case 'daily':
      if (!TIME.test(String(when.time))) throw invalid('Pick a time of day')
      return { kind: 'daily', daily: { time: `${when.time}:00`, time_zone: zone } }
    case 'weekly': {
      if (!TIME.test(String(when.time))) throw invalid('Pick a time of day')
      const weekdays = [...new Set((Array.isArray(when.weekdays) ? when.weekdays : []).map(Number))].filter(day => Number.isInteger(day) && day >= 1 && day <= 7).sort()
      if (weekdays.length === 0) throw invalid('Pick at least one day')
      return { kind: 'weekly', weekly: { time: `${when.time}:00`, time_zone: zone, weekdays } }
    }
    case 'every': {
      const minutes = Number(when.minutes)
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 7 * 24 * 60) throw invalid('Repeat every 1 minute to 7 days')
      return { kind: 'every', every_seconds: minutes * 60 }
    }
    default:
      throw invalid('Pick when it runs')
  }
}

// Whether an RFC 5545 rule (a DTSTART line and an optional RRULE line, as DSH's schedule_create takes it) fires at
// most once an hour: a one-off, or HOURLY and slower, or MINUTELY with INTERVAL of 60 or more, never with several
// BYMINUTE / BYSECOND values (four a hour by BYMINUTE=0,15,30,45). Unknown is not seldom. Pure.
export function rruleLowFrequency(text) {
  const line = String(text ?? '').split(/\r?\n/).map(part => part.trim()).find(part => /^RRULE:/i.test(part))
  if (line === undefined) return typeof text === 'string' && /DTSTART/i.test(text)
  const parts = Object.fromEntries(line.slice(6).split(';').map(part => part.split('=')).map(([key, value]) => [String(key).toUpperCase(), String(value ?? '')]))
  const many = key => (parts[key] ?? '').split(',').filter(Boolean).length > 1
  if (many('BYMINUTE') || many('BYSECOND')) return false
  const interval = Number(parts.INTERVAL ?? 1)
  switch (parts.FREQ?.toUpperCase()) {
    case 'YEARLY': case 'MONTHLY': case 'WEEKLY': case 'DAILY': case 'HOURLY': return true
    case 'MINUTELY': return Number.isInteger(interval) && interval >= 60
    default: return false
  }
}

// Whether a stored task (DSH's catalog entry) fires at most once an hour. Pure.
export function lowFrequency(task) {
  switch (task?.kind) {
    case 'at': case 'after': case 'daily': case 'weekly': return true
    case 'every': return Number(task.everySeconds) >= 3600
    case 'rrule': return rruleLowFrequency(task.rrule)
    case 'cron': return /^\d+$/.test(String(task.expression ?? '').trim().split(/\s+/)[0] ?? '')
    default: return false
  }
}

export function install(rt) {
  const { ctx } = rt
  let service = null

  const attach = (sub) => {
    const own = sub.schedule
    service = own
    sub.effect(() => () => { if (service === own) service = null }, 'ds-bot: schedule service')
    // Qiao (§20.3 H4): tasks Bots made before deliver to their own chat from now on.
    void rt.load?.().then(() => adoptNewTargets()).catch(error => rt.warn?.('ds-bot: Bot tasks in new Sessions not moved: %s', error?.message ?? error))
  }
  if (typeof ctx.inject === 'function') ctx.inject(['schedule'], attach)
  else if (ctx.get?.('schedule') !== undefined) attach({ schedule: ctx.get('schedule'), effect: (execute, label) => ctx.effect(execute, label) })

  // The Bot (and group chat) a task's Session speaks for, the group chat for a group's
  // own Session, or nothing for a Session outside the team.
  const ownerOf = (sessionId) => {
    const chat = rt.chatOwners.get(sessionId)
    if (chat !== undefined) return { botId: chat }
    if (rt.roomOf(sessionId) !== undefined) return { roomId: sessionId }
    return rt.groupOwners.get(sessionId) ?? rt.pastOwners.get(sessionId)
  }
  const known = owner => owner !== undefined && (owner.botId === undefined ? rt.roomOf(owner.roomId) !== undefined : rt.botOf(owner.botId) !== undefined)

  // Every task that delivers to a Session, with that Session as `sessionId` (what the page,
  // the rename list and the owner lookup read). A task that opens a new Session each time has
  // none and is not the team's.
  const tasksOf = async () => (await service.catalog())
    .filter(entry => entry.target?.kind !== 'new' && typeof entry.target?.sessionId === 'string')
    .map(entry => ({ ...entry, sessionId: entry.target.sessionId }))
  // One task, when it delivers to that Session.
  const taskOn = async (sessionId, id) => {
    const task = await service.view({ id })
    return task?.code === undefined && task.target?.kind !== 'new' && task.target?.sessionId === sessionId ? task : undefined
  }
  // An edit that found no task, or one changed since it was read, did nothing.
  const done = result => result?.code === undefined

  async function schedulesView() {
    if (service === null) return { available: false, tasks: [] }
    const tasks = []
    for (const entry of await tasksOf()) {
      const owner = ownerOf(entry.sessionId)
      if (!known(owner)) continue
      tasks.push({ ...entry, ...owner })
    }
    return { available: true, tasks }
  }

  const endpoints = {
    schedules: () => schedulesView(),
    async 'schedule-create'(body) {
      if (service === null) throw invalid('Automation tasks are off in DSH')
      const bot = rt.botOf(body.target)
      const room = rt.roomOf(body.target)
      if (bot === undefined && room === undefined) throw invalid('No such Bot or group chat')
      const title = String(body.title ?? '').trim()
      const prompt = String(body.prompt ?? '').trim()
      if (title === '') throw invalid('Give the task a name')
      if (title.length > MAX_TITLE) throw invalid(`Keep the name under ${MAX_TITLE} characters`)
      if (prompt === '') throw invalid('Say what the Bot should do')
      const sessionId = bot ? rt.chatOf(bot.id) : room.id
      // As the Session itself, so its Agent is not told of a change "made outside" it.
      await service.create({ title, prompt, timing: timingOf(body.when), target: { kind: 'session', sessionId } }, sessionId)
      // Qiao (Bot spec §39.16): a schedule the user made speaks for the user (qiao/user-changes.js).
      rt.qiaoUserSchedule?.(prompt)
      return schedulesView()
    },
    async 'schedule-delete'(body) {
      if (service === null) throw invalid('Automation tasks are off in DSH')
      if (ownerOf(body.sessionId) === undefined || (await taskOn(body.sessionId, body.id)) === undefined) throw invalid('No such task')
      await service.edit({ id: body.id, action: 'delete' }, body.sessionId)
      rt.qiaoScheduleForget?.(body.id)
      rt.qiaoUntilDoneForget?.(body.id)
      return schedulesView()
    },
  }

  // A fresh part takes over the earlier part's tasks, paused ones too: each is pointed at
  // the fresh Session in place, keeping its identity, its next occurrence and its history.
  // A task that cannot be moved throws, so the caller does not stop the earlier part, which
  // would delete the tasks still on it.
  async function moveSchedules(fromId, toId) {
    if (service === null) return
    for (const task of await tasksOf()) {
      if (task.sessionId !== fromId || task.status === 'ended') continue
      await service.edit({ id: task.id, action: 'update', patch: { target: { kind: 'session', sessionId: toId } } }, toId)
    }
  }

  // Qiao (kb rule-packs design §20.3 H4, 远山 甲 景行 「你又忘了每天的定时任务吗？」 3 times): a Bot that made its
  // task with DSH's target "new" / "new_once" had each run open a Session of its own, which no Bot page shows and the
  // team's task list leaves out, so the user never saw what the run did or that it failed. A Bot's task that runs
  // seldom (one-off, daily, weekly, or at least an hour apart: lowFrequency) runs where it was made, as tasks made in
  // Settings do; a frequent poll keeps its new Sessions (in the chat it would flood it and fill its context):
  //  - schedule_create / schedule_edit with target "new" or "new_once" from a Bot's own chat or a group's own Session
  //    run as "this_session". From a Bot's seat in a group "this_session" is the seat, not the group, so that is left
  //    as it was; so is an edit of a task moved here before (the user chose "new" again);
  //  - a task already made so is pointed, once Qiao has the schedule service, at the Session that made it (DSH's
  //    involvedSessionIds): the group's Session for one made in a group, else the Bot's current chat. Each task is
  //    moved once (schedule-adopted.json beside the team): one set back to "new" afterwards stays so. Ended tasks
  //    and frequent ones stay as they are.
  // Sessions outside the team (Agent mode) are left alone.
  const NEW_TARGETS = new Set(['new', 'new_once'])
  const adoptedPath = () => join(rt.home, 'schedule-adopted.json')
  let adopted
  const adoptedIds = () => {
    if (adopted !== undefined) return adopted
    try {
      const raw = JSON.parse(readFileSync(adoptedPath(), 'utf8'))
      adopted = new Set(Array.isArray(raw) ? raw.filter(id => typeof id === 'string') : [])
    } catch {
      adopted = new Set()
    }
    return adopted
  }
  const noteAdopted = (id) => {
    adoptedIds().add(id)
    try {
      writeFileSync(adoptedPath(), JSON.stringify([...adopted].slice(-1000)))
    } catch (error) {
      rt.warn?.('ds-bot: moved tasks not noted: %s', error?.message ?? error)
    }
  }
  // Where "this_session" from this Session is where the task belongs: a Bot's chat, or a group's own Session.
  const deliversHere = sessionId => rt.chatOwners.get(sessionId) !== undefined || rt.pastOwners.get(sessionId) !== undefined || rt.roomOf(sessionId) !== undefined
  ctx.on('tools/execute', async (exec, next) => {
    if (exec?.name !== 'schedule_create' && exec?.name !== 'schedule_edit') return next()
    const original = exec.arguments
    const sessionId = exec.agent?.session?.id ?? exec.agent?.id
    // Qiao (user feedback 12-16, lab u-group-schedule-fail): a task a Bot makes from its seat in a group with "new" ran
    // each time in a Session nobody sees until Qiao restarted and moved it; a 小红书 post failing every day went unseen.
    // Moved to the group's own Session as soon as it is made (adoptNewTargets: seldom ones only).
    if (NEW_TARGETS.has(original?.target) && (rt.groupOwners.get(sessionId) ?? rt.pastOwners.get(sessionId)?.roomId) !== undefined) {
      try {
        return await next()
      } finally {
        void adoptNewTargets().catch(error => rt.warn?.('ds-bot: a group task in a new Session not moved: %s', error?.message ?? error))
      }
    }
    if (!NEW_TARGETS.has(original?.target) || !deliversHere(sessionId)) return next()
    let seldom = false
    try {
      if (exec.name === 'schedule_create') seldom = rruleLowFrequency(original.rrule)
      else if (!adoptedIds().has(String(original.id ?? ''))) {
        if (typeof original.rrule === 'string') seldom = rruleLowFrequency(original.rrule)
        else if (service !== null) {
          const task = await service.view({ id: original.id })
          seldom = task?.code === undefined && lowFrequency(task)
        }
      }
    } catch {
      seldom = false
    }
    if (!seldom) return next()
    exec.arguments = Object.freeze({ ...original, target: 'this_session' })
    try {
      return await next()
    } finally {
      exec.arguments = original
    }
  })
  // The Session a task made from `involved` Sessions belongs to: the group's for one made in a group, else the
  // current chat of the Bot whose chat (or earlier part) made it.
  const homeOf = (involved) => {
    for (const id of involved) {
      if (rt.roomOf(id) !== undefined) return id
      // A seat's current Session, or an earlier part of a seat (pastOwners keeps its group): the group's.
      const roomId = rt.groupOwners.get(id)?.roomId ?? rt.pastOwners.get(id)?.roomId
      if (roomId !== undefined && rt.roomOf(roomId) !== undefined) return roomId
    }
    const botId = involved.map(id => rt.chatOwners.get(id) ?? rt.pastOwners.get(id)?.botId).find(id => id !== undefined && rt.botOf(id) !== undefined)
    const chat = botId === undefined ? undefined : rt.chatOf(botId)
    return typeof chat === 'string' ? chat : undefined
  }
  async function adoptNewTargets() {
    if (service === null) return 0
    let moved = 0
    for (const task of await service.catalog()) {
      if (!NEW_TARGETS.has(task.target?.kind) || task.status === 'ended' || adoptedIds().has(task.id) || !lowFrequency(task)) continue
      const sessionId = homeOf(task.involvedSessionIds ?? [])
      if (sessionId === undefined) continue
      if (done(await service.edit({ id: task.id, action: 'update', patch: { target: { kind: 'session', sessionId } } }, sessionId))) {
        noteAdopted(task.id)
        moved += 1
      }
    }
    return moved
  }

  // Qiao (qiao/rename.js): the team's tasks whose title or prompt holds some text, and a
  // task's text rewritten in place.
  async function scheduleMentions(text) {
    if (service === null || text === '') return []
    return (await schedulesView()).tasks
      .filter(task => String(task.title ?? '').includes(text) || String(task.prompt ?? '').includes(text))
      .map(task => ({ sessionId: task.sessionId, id: task.id, title: task.title, prompt: task.prompt }))
  }
  async function rewriteSchedule(sessionId, id, rewrite) {
    if (service === null) return false
    const task = await taskOn(sessionId, id)
    if (task === undefined) return false
    return done(await service.edit({ id, action: 'update', patch: { title: rewrite(task.title ?? ''), prompt: rewrite(task.prompt ?? '') } }, sessionId))
  }

  // Qiao (qiao/cloud-snapshot.js, Bot spec §32.9.12): tasks stay on each computer, so two
  // computers can hold the same one and both would run it. Each computer lists its repeating
  // tasks that are on (not one-off ones, not paused ones) for the others to compare, and
  // removes one when asked to.
  async function qiaoScheduleList() {
    if (service === null) return []
    return (await schedulesView()).tasks
      .filter(task => task.status === 'active' && ['daily', 'weekly', 'every', 'cron'].includes(task.kind))
      .map(task => ({
        sessionId: task.sessionId, id: task.id, owner: task.botId ?? task.roomId, title: String(task.title ?? ''), prompt: String(task.prompt ?? ''),
        when: [task.kind, task.time ?? '', task.timeZone ?? '', (task.weekdays ?? []).join(','), task.everySeconds ?? '', task.expression ?? ''].join('|'),
      }))
  }
  async function qiaoScheduleDelete(sessionId, id) {
    if (service === null || ownerOf(sessionId) === undefined || (await taskOn(sessionId, id)) === undefined) return false
    const deleted = done(await service.edit({ id, action: 'delete' }, sessionId))
    if (deleted) rt.qiaoUntilDoneForget?.(id)
    return deleted
  }

  // Qiao (qiao/schedule-repeat.js, rule packs spec §10): one task as DSH keeps it, and pausing
  // or resuming it as the Session it delivers to, so its Agent gets no "[SCHEDULE CHANGE]".
  // A miss, a conflict or no service is undefined / false; neither throws.
  async function qiaoScheduleView(id) {
    if (service === null) return undefined
    try {
      const task = await service.view({ id })
      return task?.code === undefined ? task : undefined
    } catch {
      return undefined
    }
  }
  // Whether a task is still there: true, false only when DSH answers that it is not found, undefined when it cannot
  // tell (no service yet at start or reload, an error, another code) — a caller that drops state on false must keep it
  // on undefined (qiao/remind-until-done.js).
  async function qiaoScheduleExists(id) {
    if (service === null) return undefined
    try {
      const task = await service.view({ id })
      if (task?.code === undefined) return task !== undefined && task !== null ? true : undefined
      return /not[_ ]?found/i.test(String(task.code)) ? false : undefined
    } catch {
      return undefined
    }
  }
  async function qiaoScheduleActive(id, active) {
    const task = await qiaoScheduleView(id)
    const sessionId = task?.target?.sessionId
    if (task === undefined || typeof sessionId !== 'string' || service === null) return false
    try {
      return done(await service.edit({ id, action: 'update', patch: { active } }, sessionId))
    } catch {
      return false
    }
  }

  Object.assign(rt, { scheduleEndpoint: (endpoint, body) => endpoints[endpoint](body ?? {}), moveSchedules, qiaoAdoptNewTargets: adoptNewTargets, scheduleMentions, rewriteSchedule, qiaoScheduleList, qiaoScheduleDelete, qiaoScheduleView, qiaoScheduleExists, qiaoScheduleActive })
}

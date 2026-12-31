// A reminder that ends when the user confirms it, and comes back until they do (kb rule packs
// design §19.5 item 1, 远山 12-11).
//
// 远山 on 11-27 (小巧's chat, 14:10–14:22): a reminder went off after the thing was already done
// ("我不是已经有弄了吗"), and four rounds went into settling "a reminder comes with choices, stops
// once confirmed, and moves to the next day when not" — which could only go into the prompt. In
// their schedules "提醒江州海天预约调试（第1/2/3次）" are three separate tasks. Here it is the host's:
//
// - schedule_create / schedule_edit take `until_done` (and `day_end`, "HH:MM", default 18:00). The
//   two tools are dsh's; a Bot's own chat gets them through a per-agent variant (dsh's scoped
//   registration, which shadows the preset's) that adds the parameters and calls dsh's own tool
//   for everything else, so the task, its timing and its card in the chat are dsh's as before.
// - When such a task's reminder opens the Bot's turn, the Bot reminds as usual; once the turn
//   ends the host puts a card in that chat: 办好了 / 1 小时后再提醒 / 明天上午再提醒 / 不用了.
//   办好了 and 不用了 end it, a later choice reminds again then (a line and the card, no turn).
// - One card per reminder, and never over the Bot's own (远山 12-15: the same card four times, one
//   gone before it was tapped, one back after「全暂停」). The chat holds one card: when the Bot's
//   reminder turn put up its own (ask_user, show_view), that card is the question and Qiao's does
//   not follow it; Qiao's card, once up, does not come back after the user typed, dismissed it or
//   another card took its place. A task paused (by the Bot or in Settings) takes its card away.
// - No answer by the end of the work day: it comes back on the next work day (Mon–Fri) at the
//   time it first went off, at most DEFERS_MAX times; then a line says it stopped.
// - The user may say it in the chat instead ("海天约好了"): the Bot's turn note lists the
//   reminders waiting on the user, and the Bot ends one with schedule_edit (reminder_done). The
//   host matches no words itself.
// Only with the light framework on (qiao/rules.js lightOn): off, the tools are dsh's own and
// nothing here adds a word to a turn.
import { randomUUID } from 'node:crypto'
import { REPLY_KIND } from '../src/host/constants.js'
import { scheduleNotice } from '../src/host/schedules.js'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { lightOn } from './rules.js'
import { GUIDE_KIND, imGroupOf } from './turn-guide.js'

export const DAY_END = '18:00'
export const DEFERS_MAX = 5
export const LATER_MS = 60 * 60 * 1000
export const MORNING = '09:00'
export const TICK_MS = 60_000
// A reminder turn that never ended (a restart) still gets its card after this long.
export const TURN_MAX_MS = 10 * 60_000
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/
const PATCH_FIELDS = ['title', 'prompt', 'rrule', 'target', 'active']
const EXTRA_FIELDS = ['until_done', 'day_end', 'reminder_done']
const SHADOW = Symbol.for('qiao.remind-until-done')
// What each option of the card does, in its order.
export const CHOICES = ['done', 'later', 'morning', 'drop']

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)
const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// --- Time (the computer's own clock and zone) ----------------------------------------------------
const hm = text => { const found = TIME.exec(String(text ?? '')); return found ? [Number(found[1]), Number(found[2])] : undefined }
/** `at` on the day of `dayMs`, at hh:mm. Pure. */
export function atTime(dayMs, [hours, minutes]) {
  const day = new Date(dayMs)
  day.setHours(hours, minutes, 0, 0)
  return day.getTime()
}
const workDay = ms => { const day = new Date(ms).getDay(); return day !== 0 && day !== 6 }
/** The next work day (Mon–Fri) after the day of `ms`, at the same clock time. Pure. */
export function nextWorkDay(ms) {
  const day = new Date(ms)
  do day.setDate(day.getDate() + 1)
  while (!workDay(day.getTime()))
  return day.getTime()
}
/** When a reminder shown at `remindedAt` moves on: the end of that work day, or of the next one when it was shown after it. Pure. */
export function deadlineOf(remindedAt, dayEnd = DAY_END) {
  const end = hm(dayEnd) ?? hm(DAY_END)
  const today = atTime(remindedAt, end)
  return remindedAt < today ? today : atTime(nextWorkDay(remindedAt), end)
}
/** Where an unanswered reminder goes: the next work day, at the clock time it first went off. Pure. */
export function deferredAt(remindedAt, firstAt) {
  const first = new Date(firstAt)
  return atTime(nextWorkDay(remindedAt), [first.getHours(), first.getMinutes()])
}
/** 明天上午: the next work day at 9. Pure. */
export const morningAfter = now => atTime(nextWorkDay(now), hm(MORNING))
const clock = ms => { const at = new Date(ms); return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` }
const dayName = (ms, english) => {
  const at = new Date(ms)
  return english ? ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][at.getDay()] : ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][at.getDay()]
}
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString()
const dayWord = (ms, now, english) => {
  if (sameDay(ms, now)) return english ? 'today' : '今天'
  if (sameDay(ms, atTime(now, [12, 0]) + 24 * 60 * 60 * 1000)) return english ? 'tomorrow' : '明天'
  return dayName(ms, english)
}

/** Which day of the work week and when, for a line: "明天 09:00", "周一 09:00". Pure. */
export const whenText = (ms, now, english = false) => `${dayWord(ms, now, english)} ${clock(ms)}`

// What the Bot said when the reminder went off, kept for its card (at most this long).
export const SAID_MAX = 600
// 「提醒询问资料提交进度」 under 「提醒：」 reads 提醒 twice.
const bare = title => title.replace(/^(提醒|reminder)[\s:：,，-]*/i, '') || title

/**
 * The card for a reminder that waits on the user. Its body is what the Bot said when it went off
 * (远山 12-15: the card named only the task, 「看不出是哪个项目」). Pure.
 */
export function reminderCard(record, { taskId, now, english = false, mates = [] }) {
  // Lab 12-16: two reminders due at one time, one message of the Bot's, two cards in a row with that same message
  // and a reply after each. Reminders that went off in one turn share one card; its answer is for all of them.
  const ids = mates.length > 0 ? [taskId, ...mates.map(([id]) => id)] : undefined
  const titles = [record, ...mates.map(([, mate]) => mate)].map(item => bare(clip(flat(item.title), 40))).filter(Boolean)
  const title = (ids !== undefined ? titles.join(english ? '; ' : '、') : bare(clip(flat(record.title), 80))) || (english ? 'Reminder' : '提醒')
  const said = String(record.said ?? '').trim()
  const morning = morningAfter(now)
  const times = record.times ?? 1
  const question = english
    ? `Reminder: ${title}${times > 1 ? ` (${times}th time)` : ''}`
    : `提醒：${title}${times > 1 ? `（第 ${times} 次）` : ''}`
  const day = dayWord(morning, now, english)
  return {
    id: randomUUID(),
    question,
    detail: said !== '' ? said : english ? 'Done? With no answer it comes back the next work day.' : '办好了吗？没回的话，下个工作日同一时间再提醒。',
    options: english
      ? [{ label: 'Done' }, { label: 'In 1 hour' }, { label: `${day === 'tomorrow' ? 'Tomorrow' : day} morning` }, { label: 'No longer needed' }]
      : [{ label: '办好了' }, { label: '1 小时后再提醒' }, { label: `${day}上午再提醒` }, { label: '不用了' }],
    multiSelect: false,
    qiaoReminder: { taskId, ...(ids !== undefined ? { taskIds: ids } : {}) },
    askedAt: now,
  }
}

/** What the user picked on a reminder card: one of CHOICES, or undefined. Pure. */
export function choiceOf(card, answer) {
  const picked = Array.isArray(answer?.selected) ? answer.selected[0] : undefined
  const index = (card?.options ?? []).findIndex(option => option.label === picked)
  return index >= 0 ? CHOICES[index] : undefined
}

/**
 * The ids of the tasks a reminder framing names: one for "[SCHEDULE REMINDER]", each of a
 * "[SCHEDULE REMINDER BATCH]". Malformed framing names none. Pure.
 */
export function scheduleIdsOf(text) {
  const said = String(text ?? '')
  const id = value => (typeof value === 'string' && value !== '' ? [value] : [])
  try {
    if (/^\[SCHEDULE REMINDER\]/.test(said)) {
      const found = /^schedule_id_json: (.*)$/m.exec(said)
      return found === null ? [] : id(JSON.parse(found[1]))
    }
    if (/^\[SCHEDULE REMINDER BATCH\]/.test(said)) {
      const found = /^reminders_json: (.*)$/m.exec(said)
      const reminders = found === null ? [] : JSON.parse(found[1])
      return Array.isArray(reminders) ? [...new Set(reminders.flatMap(entry => id(entry?.schedule_id)))] : []
    }
  } catch {
    // Out of shape: no reminder of ours.
  }
  return []
}

// --- The tools' variants ------------------------------------------------------------------------
const UNTIL_DONE = {
  type: 'boolean',
  description: 'true for a reminder the user has to confirm they did (call a customer, book a visit, send a file): when it is due you remind them as usual, then Qiao shows them a card (办好了 / later / 不用了). Done or not needed ends it; with no answer by the end of the work day it comes back the next work day at the same time (up to 5 times). One task covers the repeats: never create a second, third reminder for the same thing. Leave out for reminders that need no answer and for work you do yourself at that time.',
}
const DAY_END_PARAM = { type: 'string', description: 'With until_done: when the user\'s work day ends, "HH:MM" (default 18:00).' }
const REMINDER_DONE = {
  type: 'boolean',
  description: 'true when the user says the thing an until_done reminder waits on is done or no longer needed (the turn note lists those reminders): Qiao stops reminding and takes its card away. With action update; nothing else needs to change.',
}

const withParameters = (parameters, extra) => ({ ...parameters, properties: { ...(parameters?.properties ?? {}), ...extra } })
// dsh's own value for its task results (its card in the chat reads them), or a line of Qiao's.
const outputOf = (output) => {
  const branches = Array.isArray(output?.schema?.oneOf) ? output.schema.oneOf : [output.schema]
  return {
    ...output,
    schema: { oneOf: [...branches, { type: 'string' }] },
    render: (args, value) => (typeof value === 'string' ? [{ type: 'text', text: value }] : output.render(args, value)),
  }
}
const stripped = args => Object.fromEntries(Object.entries(isObject(args) ? args : {}).filter(([key]) => !EXTRA_FIELDS.includes(key)))
/** Whether a dsh task goes off once (then dsh ends it), or repeats on its own. Pure. */
export const oneOffTask = task => ['at', 'after'].includes(task?.kind) || /(^|;)COUNT=1(;|$)/m.test(String(task?.rrule ?? '').split('\n').find(row => row.startsWith('RRULE:'))?.slice(6) ?? '')
const taskOk = value => isObject(value) && value.code === undefined && typeof value.id === 'string' && value.deleted !== true

/** schedule_create's variant: dsh's tool, plus until_done and day_end. */
export function createVariant(original, hooks) {
  return {
    ...original,
    [SHADOW]: true,
    parameters: withParameters(original.parameters, { until_done: UNTIL_DONE, day_end: DAY_END_PARAM }),
    output: outputOf(original.output),
    async execute(args, exec) {
      const given = isObject(args) ? args : {}
      if (given.until_done !== undefined && typeof given.until_done !== 'boolean') return 'until_done must be true or false. Nothing was created.'
      if (given.day_end !== undefined && hm(given.day_end) === undefined) return 'day_end must be a time of day as "HH:MM", e.g. "18:00". Nothing was created.'
      const value = await original.execute(stripped(given), exec)
      if (given.until_done === true && taskOk(value)) hooks.track(exec, value, given)
      return value
    },
  }
}

/** schedule_edit's variant: dsh's tool, plus until_done, day_end and reminder_done. */
export function editVariant(original, hooks) {
  return {
    ...original,
    [SHADOW]: true,
    parameters: withParameters(original.parameters, { until_done: UNTIL_DONE, day_end: DAY_END_PARAM, reminder_done: REMINDER_DONE }),
    output: outputOf(original.output),
    async execute(args, exec) {
      const given = isObject(args) ? args : {}
      const ours = EXTRA_FIELDS.filter(key => given[key] !== undefined)
      for (const key of ['until_done', 'reminder_done']) if (given[key] !== undefined && typeof given[key] !== 'boolean') return `${key} must be true or false. Nothing was changed.`
      if (given.day_end !== undefined && hm(given.day_end) === undefined) return 'day_end must be a time of day as "HH:MM", e.g. "18:00". Nothing was changed.'
      // Only Qiao's fields: dsh's tool has nothing to change.
      if (given.action === 'update' && ours.length > 0 && !PATCH_FIELDS.some(field => given[field] !== undefined)) return hooks.local(exec, given)
      const value = await original.execute(stripped(given), exec)
      if (given.action === 'delete' && isObject(value) && (value.deleted === true || value.code === 'schedule_not_found')) hooks.forget(String(given.id ?? ''), 'deleted')
      else if (given.action === 'update' && given.active === false && taskOk(value)) hooks.paused(String(given.id ?? ''))
      if (given.action === 'update' && ours.length > 0 && taskOk(value)) await hooks.local(exec, given, value)
      return value
    },
  }
}

export function install(rt) {
  const { ctx, state } = rt
  const records = () => (state.qiaoUntilDone ??= {})
  const now = () => (rt.config?.now ?? Date.now)()
  const on = () => { try { return lightOn(state) } catch { return false } }
  const save = () => void Promise.resolve(rt.save?.()).catch(() => {})
  const warn = (...args) => { try { rt.warn?.(...args) } catch { /* a warning never decides */ } }
  const english = () => { try { return /^English/.test(String(rt.uiLanguage?.() ?? '')) } catch { return false } }
  const defersMax = () => rt.config?.untilDoneDefers ?? DEFERS_MAX
  const sessionOf = exec => exec?.agent?.session?.id ?? exec?.agent?.id
  const ownChat = sessionId => sessionId !== undefined && rt.chatOwners?.has(sessionId) === true && rt.groupOwners?.has(sessionId) !== true
  const chatOfBot = botId => rt.chatOf?.(botId)

  const line = (record, text) => {
    const sessionId = chatOfBot(record.botId)
    if (sessionId === undefined || typeof rt.qiaoHostLine !== 'function') return
    void Promise.resolve()
      .then(() => rt.qiaoHostLine(sessionId, { reason: 'remind-until-done', botId: record.botId, ...(record.title ? { title: record.title } : {}), text }))
      .catch(error => warn('ds-bot: reminder line not shown: %s', error?.message ?? error))
  }
  const ourCard = (sessionId, taskId) => {
    const card = sessionId === undefined ? undefined : state.questions?.[sessionId]
    return card?.qiaoReminder !== undefined && (taskId === undefined || card.qiaoReminder.taskId === taskId || card.qiaoReminder.taskIds?.includes(taskId) === true) ? card : undefined
  }
  const takeCard = (record, taskId) => {
    const sessionId = chatOfBot(record.botId)
    if (ourCard(sessionId, taskId) !== undefined) delete state.questions[sessionId]
    delete record.card
  }
  // The cards in a chat: the question card's id and the view card's id.
  const cardsIn = sessionId => ({ card: state.questions?.[sessionId]?.id, view: state.views?.[sessionId]?.id })
  // Whether the Bot's reminder turn put up a card of its own: one there now that was not there when the turn began.
  const ownCardSince = (sessionId, before = {}) => {
    const card = state.questions?.[sessionId]
    const view = state.views?.[sessionId]
    return (card !== undefined && card.qiaoReminder === undefined && card.id !== before.card) || (view !== undefined && view.id !== before.view)
  }
  // Fields of one occurrence: what was shown and what the turn found.
  const OCCURRENCE = ['shown', 'covered', 'before', 'said', 'steered']

  // The card goes up when the chat has none open (one card per chat); otherwise the tick tries again.
  function showCard(taskId, record, turn = record.turn) {
    const sessionId = chatOfBot(record.botId)
    if (sessionId === undefined) return false
    state.questions ??= {}
    if (state.questions[sessionId] !== undefined) return ourCard(sessionId, taskId) !== undefined
    // The other reminders of this Bot whose card is due now, from the same reminder turn (or brought back together).
    const mates = Object.entries(records()).filter(([id, mate]) => id !== taskId && mate?.botId === record.botId && mate.card === undefined && mate.shown !== true && mate.covered !== true
      && (turn !== undefined ? mate.status === 'reminding' && mate.turn?.sessionId === turn.sessionId && mate.turn?.turn === turn.turn : mate.status === 'waiting' && mate.turn === undefined && Math.abs((mate.remindedAt ?? 0) - (record.remindedAt ?? 0)) < 2 * TICK_MS))
    const card = reminderCard(record, { taskId, now: now(), english: english(), mates })
    state.questions[sessionId] = card
    for (const item of [record, ...mates.map(([, mate]) => mate)]) {
      item.card = card.id
      item.shown = true
      item.status = 'waiting'
      if (item !== record) { delete item.turn; delete item.before }
    }
    save()
    return true
  }

  // A reminder goes off: its first time today (dsh's reminder, the Bot's turn), or again (the host's line).
  function remind(taskId, record, { again = false } = {}) {
    record.remindedAt = now()
    record.times = (record.times ?? 0) + 1
    delete record.nextAt
    if (again) {
      // The same occurrence again: what the Bot said then stays the card's body.
      for (const key of ['shown', 'covered', 'before', 'steered']) delete record[key]
      const title = bare(clip(flat(record.title), 80))
      line(record, english() ? `Reminder: ${title}` : `提醒：${title}`)
      record.status = 'waiting'
      showCard(taskId, record)
    }
    save()
  }

  function end(taskId, how) {
    const record = records()[taskId]
    if (record === undefined) return undefined
    takeCard(record, taskId)
    // A repeating task stays, and waits on the user again at its next time; a deleted one, and a
    // one-off one once it ends, are gone.
    // A paused one stays for when it is resumed.
    if (how === 'deleted' || (record.oneOff === true && how !== 'paused')) delete records()[taskId]
    else {
      for (const key of ['status', 'remindedAt', 'firstAt', 'nextAt', 'times', 'defers', 'card', 'turn', ...OCCURRENCE]) delete record[key]
      record.status = 'set'
    }
    save()
    return record
  }

  const hooks = {
    track(exec, task, args) {
      const sessionId = sessionOf(exec)
      const botId = rt.chatOwners?.get(sessionId)
      if (botId === undefined || !on()) return
      records()[task.id] = { botId, title: String(task.title ?? ''), status: 'set', oneOff: oneOffTask(task), ...(args.day_end ? { dayEnd: args.day_end } : {}), at: now() }
      save()
    },
    forget(taskId) { end(taskId, 'deleted') },
    paused(taskId) { if (records()[taskId] !== undefined) end(taskId, 'paused') },
    // Qiao's fields of an edit; `task` is dsh's answer when it changed something too.
    async local(exec, args, task) {
      const taskId = String(args.id ?? '')
      const record = records()[taskId]
      const botId = rt.chatOwners?.get(sessionOf(exec))
      if (taskId === '') return 'Give the task\'s id.'
      // Only the Bot whose reminder it is changes it.
      if (record !== undefined && record.botId !== botId) return task ?? `Task ${taskId}'s reminder is another Bot's. Nothing was changed.`
      if (args.reminder_done === true) {
        if (record === undefined || !['reminding', 'waiting', 'later'].includes(record.status)) return task ?? `Task ${taskId} has no reminder waiting on the user. Nothing was changed.`
        end(taskId, 'done')
        return task ?? `Done: Qiao stops reminding the user of "${clip(flat(record.title), 60)}" and took its card away.`
      }
      if (args.until_done === false) {
        if (record !== undefined) end(taskId, 'deleted')
        return task ?? `Task ${taskId} no longer waits on the user's word.`
      }
      const viewed = await rt.qiaoScheduleView?.(taskId)
      if (viewed === undefined && task === undefined) return `No task ${taskId}. Nothing was changed.`
      const title = task?.title ?? viewed?.title
      const owner = record?.botId ?? botId
      if (owner === undefined || !on()) return task ?? 'Nothing was changed.'
      const next = record ?? { botId: owner, status: 'set', at: now() }
      next.oneOff = oneOffTask(viewed ?? task)
      if (title !== undefined) next.title = String(title)
      if (args.day_end !== undefined) next.dayEnd = args.day_end
      records()[taskId] = next
      save()
      return task ?? `Task ${taskId} now waits on the user's word: when it is due, Qiao shows them a card, and reminds them again until they answer.`
    },
  }

  // --- The per-agent variants of dsh's two tools -------------------------------------------------
  // agent → { originals, dispose }
  const variants = new WeakMap()
  // Weakly: an Agent that ended takes its entry with it.
  const live = new Set()
  ctx.effect?.(() => () => {
    for (const ref of live) { try { ref.deref()?.dispose?.() } catch { /* gone with the agent */ } }
    live.clear()
  }, 'ds-bot: until_done tool variants')
  // Called by qiao/tool-scope.js each time it scopes an Agent's tools.
  rt.qiaoScheduleVariants = (agent, sessionId) => {
    try {
      const want = on() && ownChat(sessionId)
      const entry = variants.get(agent) ?? { originals: {} }
      variants.set(agent, entry)
      if (!want) {
        if (entry.dispose !== undefined) {
          entry.dispose()
          live.delete(entry.ref)
          entry.dispose = undefined
        }
        return
      }
      if (entry.dispose !== undefined || typeof agent?.ctx?.tools?.register !== 'function') return
      for (const name of ['schedule_create', 'schedule_edit']) {
        if (entry.originals[name] !== undefined) continue
        const found = ctx.tools?.get?.(name, agent)
        if (found !== undefined && found[SHADOW] !== true) entry.originals[name] = found
      }
      // Not served to this Session (a deferred group not loaded yet): nothing to vary.
      if (entry.originals.schedule_create === undefined || entry.originals.schedule_edit === undefined) return
      const off = [
        agent.ctx.tools.register(createVariant(entry.originals.schedule_create, hooks)),
        agent.ctx.tools.register(editVariant(entry.originals.schedule_edit, hooks)),
      ]
      entry.dispose = () => { for (const dispose of off) dispose() }
      for (const ref of live) if (ref.deref() === undefined) live.delete(ref)
      entry.ref = new WeakRef(entry)
      live.add(entry.ref)
    } catch (error) {
      warn('ds-bot: until_done tools for %s not set: %s', sessionId, error?.message ?? error)
    }
  }

  // --- The reminder goes off ---------------------------------------------------------------------
  const noticed = message => message?.source?.kind === 'schedule' && scheduleNotice(textOf(message.content))
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      if (decision?.kind === 'reject' || payload?.signal?.aborted || payload?.step !== 1 || !on()) return decision
      const sessionId = payload.agent?.id
      if (!ownChat(sessionId) || rt.live?.get(sessionId)?.info !== undefined) return decision
      const botId = rt.chatOwners.get(sessionId)
      const messages = [...(payload.messages ?? []), ...(decision?.messages ?? [])]
      const trigger = messages.find(message => ['user', 'schedule', REPLY_KIND].includes(message?.source?.kind) && !noticed(message))
      let text
      if (trigger?.source?.kind === 'schedule') {
        const due = scheduleIdsOf(textOf(trigger.content)).filter(id => records()[id]?.botId === botId)
        for (const id of due) {
          const record = records()[id]
          // A new occurrence starts afresh.
          takeCard(record, id)
          for (const key of OCCURRENCE) delete record[key]
          record.before = cardsIn(sessionId)
          record.status = 'reminding'
          record.firstAt = now()
          // Moves on add up across occurrences until the user answers (end clears them).
          record.times = 0
          record.turn = { sessionId, turn: payload.turn ?? rt.live?.get(sessionId)?.turn }
          remind(id, record)
        }
        if (due.length > 0) {
          const names = due.map(id => `"${clip(flat(records()[id].title), 60)}" (id ${id})`).join(', ')
          text = `[Qiao] ${names} ${due.length === 1 ? 'is a reminder' : 'are reminders'} that wait${due.length === 1 ? 's' : ''} on the user's word: once your message is out, Qiao shows them a card (办好了 / later / 不用了), and with no answer reminds them again on the next work day.`
        }
      } else if ((trigger?.source?.kind === 'user' || trigger?.source?.kind === REPLY_KIND) && imGroupOf(messages) === undefined) {
        // Also when the user answered a card: the answer may be what a reminder waited on.
        text = rt.qiaoUntilDoneNote(sessionId)
      }
      if (text === undefined) return decision
      return {
        ...decision,
        messages: [...(decision.messages ?? []), createUserMessage({ content: [{ type: 'text', text }], source: { kind: GUIDE_KIND, form: 'snapshot', sections: [{ name: GUIDE_KIND, text }] } })],
      }
    } catch (error) {
      warn('ds-bot: until_done reminder not followed: %s', error?.message ?? error)
      return decision
    }
  })

  // The reminders that wait on the user in a Bot's own chat, for a turn the user opened there.
  rt.qiaoUntilDoneNote = (sessionId) => {
    if (!on() || !ownChat(sessionId)) return undefined
    const botId = rt.chatOwners.get(sessionId)
    const waiting = Object.entries(records()).filter(([, record]) => record?.botId === botId && ['reminding', 'waiting', 'later'].includes(record.status))
    if (waiting.length === 0) return undefined
    const list = waiting.map(([id, record]) => `"${clip(flat(record.title), 60)}" (id ${id}, reminded ${whenText(record.remindedAt ?? now(), now())}${record.status === 'later' && record.nextAt ? `, again ${whenText(record.nextAt, now())}` : ''})`).join('; ')
    return `[Qiao] Reminders waiting on the user's word that they are done: ${list}. When the user's message says one is done or no longer needed, end it with schedule_edit (its id, action "update", reminder_done true; load_tools group "schedule" first when it is not listed). Otherwise leave them: Qiao reminds the user itself.`
  }

  ctx.on('session/event', (session, event) => {
    try {
      // What the Bot says in a reminder's turn: the last message is the card's body.
      // A message of the user's in that turn (typed, a card's answer): what the Bot says after it is about that, not the reminder.
      if (event?.type === 'user/message' && on()) {
        const kind = event.data?.source?.kind
        if (kind !== 'user' && kind !== REPLY_KIND) return
        for (const record of Object.values(records())) if (record?.status === 'reminding' && record.turn?.sessionId === session?.id) record.steered = true
        return
      }
      if (event?.type === 'assistant/message' && on()) {
        const said = textOf(event.data?.message?.content).trim()
        if (said === '') return
        for (const record of Object.values(records())) {
          if (record?.status !== 'reminding' || record.turn?.sessionId !== session?.id || record.steered === true) continue
          if (typeof record.turn.turn === 'number' && typeof event.data?.turn === 'number' && event.data.turn !== record.turn.turn) continue
          record.said = said.length > SAID_MAX ? `${said.slice(0, SAID_MAX)}…` : said
        }
        return
      }
      if (event?.type !== 'turn/end' || !on()) return
      for (const [id, record] of Object.entries(records())) {
        if (record?.status !== 'reminding' || record.turn?.sessionId !== session?.id) continue
        if (typeof record.turn.turn === 'number' && event.data?.turn !== record.turn.turn) continue
        const turn = record.turn
        delete record.turn
        record.status = 'waiting'
        // The Bot asked with a card of its own: that card is the question, Qiao's does not follow it.
        if (ownCardSince(session.id, record.before)) {
          record.covered = true
          delete record.before
          save()
        } else {
          delete record.before
          showCard(id, record, turn)
        }
      }
    } catch (error) {
      warn('ds-bot: reminder card not shown: %s', error?.message ?? error)
    }
  })

  // --- The user's answer on the card (src/host/channel.js answer-question) -------------------------
  // true: the host took it all. With words the user wrote, { question, answer } for the Bot: their
  // words only (the pick is applied already, so it is no yes to anything of the Bot's), and the
  // card says what Qiao did with the pick; the turn note lists the reminders still waiting.
  rt.qiaoReminderAnswered = (sessionId, question, answer) => {
    const taskId = question?.qiaoReminder?.taskId
    if (taskId === undefined) return false
    // Claimed by the endpoint already; anyone else's call takes it here.
    if (state.questions?.[sessionId]?.id === question.id) delete state.questions[sessionId]
    const custom = typeof answer?.custom === 'string' ? answer.custom.trim() : ''
    const onward = (did) => custom === '' ? true : {
      question: { ...question, options: [], detail: [question.detail, `(A reminder card of Qiao's, not yours, for scheduled task${(question.qiaoReminder.taskIds?.length ?? 1) > 1 ? `s ${question.qiaoReminder.taskIds.join(', ')}` : ` ${taskId}`}. ${did})`].filter(Boolean).join('\n') },
      answer: { selected: [], custom },
    }
    const ids = Array.isArray(question.qiaoReminder.taskIds) ? question.qiaoReminder.taskIds.map(String) : [taskId]
    const held = ids.map(id => [id, records()[id]]).filter(([, item]) => item !== undefined)
    if (held.length === 0) return onward('The reminder had already ended.')
    const record = held[0][1]
    for (const [, item] of held) delete item.card
    const choice = choiceOf(question, answer)
    const en = english()
    const title = held.map(([, item]) => (en ? `"${clip(flat(item.title), 60)}"` : `「${clip(flat(item.title), 60)}」`)).join(en ? ', ' : '')
    if (choice === 'done' || choice === 'drop') {
      for (const [id] of held) end(id, choice)
      line(record, en ? `${title}: ${choice === 'done' ? 'done' : 'not needed'}; no more reminders.` : `${title}${choice === 'done' ? '办好了' : '不用了'}，不再提醒。`)
    } else if (choice === 'later' || choice === 'morning') {
      const at = choice === 'later' ? now() + (rt.config?.untilDoneLaterMs ?? LATER_MS) : morningAfter(now())
      for (const [, item] of held) { item.status = 'later'; item.nextAt = at }
      line(record, en ? `${title}: reminding again ${whenText(at, now(), true)}.` : `${title}${whenText(at, now())} 再提醒。`)
    }
    save()
    return onward(choice === 'done' || choice === 'drop'
      ? `The user picked "${choice === 'done' ? question.options?.[0]?.label : question.options?.[3]?.label}": Qiao ended the reminder already.`
      : choice !== undefined ? `The user picked "${choice === 'later' ? question.options?.[1]?.label : question.options?.[2]?.label}": Qiao reminds them again then by itself.` : 'The user picked nothing: Qiao keeps reminding them by itself until it is done.')
  }

  // The task deleted elsewhere (Settings, another computer's copy: src/host/schedules.js), or its Bot.
  rt.qiaoUntilDoneForget = taskId => end(String(taskId ?? ''), 'deleted')
  rt.qiaoUntilDoneBotGone = (botId) => {
    for (const [id, record] of Object.entries(records())) if (record?.botId === botId) end(id, 'deleted')
  }

  // --- The clock: later, the end of the work day, and a card that could not go up -----------------
  // Whether a reminder still has its task and its Bot; one that lost either is dropped.
  // Dropped only when the Bot is gone or DSH says the task is not found; when it cannot tell (the schedule service not up
  // yet at start or reload, an error), the reminder waits for the next tick (review a4af8cb8).
  async function still(id, record) {
    if (rt.botOf?.(record.botId) === undefined) { end(id, 'deleted'); return false }
    const exists = typeof rt.qiaoScheduleExists === 'function' ? await rt.qiaoScheduleExists(id) : ((await rt.qiaoScheduleView?.(id)) === undefined ? undefined : true)
    if (exists === false) { end(id, 'deleted'); return false }
    if (exists === undefined) return false
    // Paused (in Settings, or by anyone): nothing more until it is resumed.
    if ((await rt.qiaoScheduleView?.(id))?.status === 'paused') { end(id, 'paused'); return false }
    return records()[id] === record
  }
  async function tick() {
    if (!on()) return
    const at = now()
    for (const [id, record] of Object.entries(records())) {
      if (record === null || typeof record !== 'object') { delete records()[id]; continue }
      // The card went (the user typed instead, another card took its place): it may come again.
      if (record.card !== undefined && state.questions?.[chatOfBot(record.botId)]?.id !== record.card) delete record.card
      if (record.status === 'later' && typeof record.nextAt === 'number' && at >= record.nextAt) {
        // Answered while the tick waited on the service: nothing to remind.
        if ((await still(id, record)) && record.status === 'later') remind(id, record, { again: true })
        continue
      }
      if (record.status === 'reminding' && at - (record.remindedAt ?? at) >= (rt.config?.untilDoneTurnMs ?? TURN_MAX_MS)) {
        delete record.turn
        record.status = 'waiting'
        if (ownCardSince(chatOfBot(record.botId), record.before)) record.covered = true
        delete record.before
      }
      if (record.status !== 'waiting') continue
      const overdue = at >= deadlineOf(record.remindedAt ?? at, record.dayEnd)
      // Not answered today: the card does not stay up overnight, also while the service cannot tell.
      if (overdue) takeCard(record, id)
      // Gone, paused, the service cannot tell yet, or answered while the tick waited on it: nothing this tick.
      if (!(await still(id, record)) || record.status !== 'waiting') continue
      if (overdue) {
        if ((record.defers ?? 0) >= defersMax()) {
          const title = clip(flat(record.title), 60)
          line(record, english() ? `"${title}" was reminded ${record.defers + 1} days with no answer, so it stops here. Say so if it should remind you again.` : `「${title}」已经提醒了 ${record.defers + 1} 天都没回，先不再提醒了；还要提醒的话跟我说一声。`)
          // A repeating task would remind again by itself: it is paused, the user resumes it.
          if (record.oneOff !== true) await rt.qiaoScheduleActive?.(id, false)
          end(id, 'deleted')
          continue
        }
        record.defers = (record.defers ?? 0) + 1
        if (record.oneOff === true) {
          record.status = 'later'
          record.nextAt = deferredAt(record.remindedAt ?? at, record.firstAt ?? record.remindedAt ?? at)
        } else {
          // A repeating task's next occurrence is its move to another day: no second reminder of Qiao's.
          for (const key of ['remindedAt', 'nextAt', 'card', 'turn', ...OCCURRENCE]) delete record[key]
          record.status = 'set'
        }
        save()
        continue
      }
      // Up once per occurrence: not again after it went, and not after the Bot's own card.
      if (record.card === undefined && record.shown !== true && record.covered !== true) showCard(id, record)
    }
  }
  rt.qiaoUntilDoneTick = tick
  let ticking = false
  const timer = setInterval(() => {
    if (ticking) return
    ticking = true
    tick().catch(error => warn('ds-bot: until_done tick failed: %s', error?.message ?? error)).finally(() => { ticking = false })
  }, rt.config?.untilDoneTickMs ?? TICK_MS)
  timer.unref?.()
  ctx.effect?.(() => () => clearInterval(timer), 'ds-bot: until_done clock')
}

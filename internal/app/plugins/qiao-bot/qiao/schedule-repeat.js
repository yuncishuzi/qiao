// A scheduled task that fails again for the reason the user already heard (rule packs spec
// §10, 2026-12-09). In the Bot lab on 12-09 a daily 9:00 price grab ran after the shop's
// login had expired: on day 2 the Main Bot told the user, well; on day 3, same cause, it told
// them again at length, and it would have every day after. In real teams' logs a 小红书 job
// ran empty for 15 days that way.
//
// The host decides; a light model only reads the report:
// - A run is the turn a single task's reminder opens in a Bot's own chat, plus, when that turn
//   hands work on, the turn that reports once the request's work is back (qiao/flow.js). Its
//   report is that last turn's text. DSH 0.2.2 sends every repeating task that delivers to a
//   Session as a "[SCHEDULE REMINDER BATCH]", also when it holds one reminder: a batch of one is
//   that task's run. A batch of several tasks (one turn, several reports), group tasks and every
//   other turn are left alone and show as usual.
// - When a run's report has shown, the light model says whether it failed and why; a failure
//   is kept by task (state.qiaoScheduleRuns), a success clears it.
// - The next run of a task with a failure kept is held back (its turns hidden, as a reply's
//   are while work is out) until its report is in. When the light model says it failed for
//   that same reason with nothing new, the run stays hidden, the task is paused, and the host
//   says so in one line (with the reason). Anything else — a success, another reason, a doubt,
//   no answer, no report, a stop, a restart — shows the run as usual.
// - A paused task stays known: the user's next turn in that chat tells the Bot it is paused, so
//   "登好了" resumes it (schedule_edit) and catches up. A task resumed or deleted forgets the
//   failure, so the first run after it reports as usual.
import { randomUUID } from 'node:crypto'
import { REPLY_KIND, SOURCE_KIND } from '../src/host/constants.js'
import { scheduleNotice } from '../src/host/schedules.js'
import { lightOf } from './group-plain.js'

export const JUDGE_MS = 20_000
export const HOLD_MAX_MS = 3 * 60 * 60 * 1000
// Reading a run's report, pausing its task and saying so: past this the run shows.
export const SETTLE_MS = 60_000
// A paused line that could not be shown is tried again at most this often.
export const RETELL_MS = 60_000
export const RECORD_MS = 30 * 24 * 60 * 60 * 1000
// A task that runs often is read at most this often while nothing is held for it.
export const JUDGE_EVERY_MS = 10 * 60 * 1000
// A group's failing tasks: told in the Main Bot's chat at most this many times a day, all tasks together (each task at
// most once a day).
export const DAY_TOLD_MAX = 3
// The local calendar day of a time, as told-per-day counts it. Pure.
export const dayOf = time => { const at = new Date(time); return `${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()}` }
const BUDGETS = [300, 600]
const REPORT_MAX = 2000
const CAUSE_MAX = 80
const TEXTS_KEPT = 200

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)
const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')

/**
 * The task id of a single task's reminder, or undefined: a batch of several, a notice, anything
 * malformed. DSH frames a one-off task as "[SCHEDULE REMINDER]" (schedule_id_json) and every
 * repeating task that delivers to a Session as "[SCHEDULE REMINDER BATCH]" (reminders_json),
 * also when only one is due; a batch of exactly one reminder is that task's.
 */
export function scheduleIdOf(text) {
  const said = String(text ?? '')
  const id = value => (typeof value === 'string' && value !== '' ? value : undefined)
  try {
    if (/^\[SCHEDULE REMINDER\]/.test(said)) {
      const found = /^schedule_id_json: (.*)$/m.exec(said)
      return found === null ? undefined : id(JSON.parse(found[1]))
    }
    if (/^\[SCHEDULE REMINDER BATCH\]/.test(said)) {
      const found = /^reminders_json: (.*)$/m.exec(said)
      if (found === null) return undefined
      const reminders = JSON.parse(found[1])
      return Array.isArray(reminders) && reminders.length === 1 ? id(reminders[0]?.schedule_id) : undefined
    }
  } catch {
    // Out of shape: no run, the turn shows as usual.
  }
  return undefined
}

export const JUDGE_SYSTEM = [
  'You read the report a scheduled task\'s run gave the user, and answer with one JSON object only: {"failed": true|false, "cause": "...", "same": true|false}.',
  '"failed": true only when the report plainly says the task\'s work did not get done this time (nothing fetched or made, could not log in, blocked, an error, an empty run). Work that got done, also partly, or with a question or news for the user, is false.',
  '"cause": when it failed, why, in at most 20 words in the report\'s language; otherwise "".',
  '"same": only when an earlier failure is given. true when this run failed for that same reason and the report brings nothing new beyond it: no new data, no other or extra reason. Asking again for the same fix (log in again, check the account) or whether to go on running or pause because of it is not new: Qiao pauses the task and tells the user how to resume. A question or news about anything else is new. When unsure, false.',
].join('\n')

/** The judge's request: this run's report, and the earlier failure the user heard, if any. Pure. */
export function judgeRequest({ title, previous, report }) {
  return [
    ...(title ? [`Task: ${title}`] : []),
    ...(previous ? [`Earlier failure the user was told about: ${previous}`] : ['No earlier failure.']),
    `This run's report:\n${clip(String(report ?? '').trim(), REPORT_MAX)}`,
  ].join('\n\n')
}

/** The judge's answer, or undefined when it is out of shape. `same` counts only with `failed`. Pure. */
export function verdictOf(reply) {
  const text = String(reply ?? '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  let body
  try { body = JSON.parse(text.slice(start, end + 1)) } catch { return undefined }
  if (typeof body?.failed !== 'boolean') return undefined
  const cause = typeof body.cause === 'string' ? clip(flat(body.cause), CAUSE_MAX) : ''
  return { failed: body.failed, cause, same: body.failed === true && body.same === true }
}

/**
 * The host's line in the Main Bot's chat with the user when a group's scheduled task did not get done (feedback
 * 12-16: a daily 小红书 post set up in a group stopped when the login expired; the group heard it, the user, who does
 * not open the group, never did). Said on its first failure and when the cause changes, not every day. Pure.
 */
export function groupFailedLine({ room, bot, title, cause, fails = 1, since, english = false }) {
  // User 12-16: told once, the user may forget it — again on the 3rd and 7th failure in a row, then every 7th.
  if (fails > 1) {
    const from = Number.isFinite(since) ? new Date(since) : undefined
    const day = from === undefined ? '' : english ? ` since ${from.getMonth() + 1}/${from.getDate()}` : `（从 ${from.getMonth() + 1} 月 ${from.getDate()} 日起）`
    if (english) return `In the group "${room || 'a group'}", ${bot ? `${bot}'s ` : ''}scheduled task ${title ? `"${title}" ` : ''}has not got done ${fails} times in a row${day}${cause ? `: ${cause}` : ''}. Deal with it?`
    return `「${room || '群'}」群里${bot ? `${bot}的` : ''}定时任务${title ? `「${title}」` : ''}已经连续 ${fails} 次没做成${day}${cause ? `：${cause}` : ''}。要处理一下吗？`
  }
  if (english) return `In the group "${room || 'a group'}", ${bot ? `${bot}'s ` : ''}scheduled task ${title ? `"${title}" ` : ''}did not get done this time${cause ? `: ${cause}` : ''}. Open the group for the details; once it is fixed, say so there.`
  return `「${room || '群'}」群里${bot ? `${bot}的` : ''}定时任务${title ? `「${title}」` : ''}这次没做成${cause ? `：${cause}` : ''}。详情在群里；处理好后在群里说一声。`
}

// What each option of the follow-up card does, in its order.
export const FAIL_CHOICES = ['handle', 'pause', 'ignore']
/** The follow-up card for a group's task that keeps failing: the user picks. Pure. */
export function failCard({ taskId, text, english = false, at }) {
  return {
    id: randomUUID(),
    question: text,
    options: english
      ? [{ label: 'I\'ll deal with it' }, { label: 'Pause the task' }, { label: 'Leave it' }]
      : [{ label: '我去处理' }, { label: '先暂停这个任务' }, { label: '不用管它' }],
    multiSelect: false,
    qiaoScheduleFail: { taskId },
    askedAt: at,
  }
}

/** The host's line when a run is held back and its task paused. Pure. */
export function pausedLine({ title, cause, english = false }) {
  if (english) return `${title ? `"${title}"` : 'The scheduled task'} failed again for the same reason${cause ? ` (${cause})` : ''}; you were told last time, so it is not repeated. The task is paused: once it is fixed, say so here and it resumes and runs once to catch up.`
  return `${title ? `「${title}」` : '定时任务'}这次还是同一个原因没成${cause ? `（${cause}）` : ''}，上次已经说过，就不再重复了。定时先暂停；处理好后在这里说一声，就恢复定时并补跑一次。`
}

export function install(rt) {
  const { ctx, state } = rt
  const records = () => (state.qiaoScheduleRuns ??= {})
  const heldTurns = () => (state.qiaoScheduleHeld ??= {})
  const works = () => state.works ?? {}
  const now = () => (rt.config?.now ?? Date.now)()
  const save = () => void Promise.resolve(rt.save?.()).catch(() => {})
  const warn = (...args) => { try { rt.warn?.(...args) } catch { /* a warning never decides */ } }
  const english = () => { try { return /^English/.test(String(rt.uiLanguage?.() ?? '')) } catch { return false } }

  // Runs going on, by task id: { key, taskId, sessionId, botId, turn, held, at, linked, turnEnded, userWrote, settling, expired, timer }.
  const runs = new Map()
  // When each task's run was last read, for tasks that run often.
  const judged = new Map()
  // What each turn of a chat with a run going on wrote, by `${sessionId}#${turn}`.
  const texts = new Map()
  const tracked = sessionId => [...runs.values()].some(run => run.sessionId === sessionId)

  const hidden = (sessionId, turn) => (state.exchangeTurns?.[sessionId] ?? []).includes(turn)
  const hide = (sessionId, turn) => {
    const turns = (state.exchangeTurns ??= {})[sessionId] ??= []
    if (!turns.includes(turn)) turns.push(turn)
  }
  const show = (sessionId, turn) => {
    if (!hidden(sessionId, turn)) return
    if (typeof rt.qiaoRevealTurn === 'function') rt.qiaoRevealTurn(sessionId, turn)
    else state.exchangeTurns[sessionId] = state.exchangeTurns[sessionId].filter(other => other !== turn)
  }

  // Turns a run held back when this process ended: the run is gone, so they show.
  let swept = false
  const sweepLeftovers = () => {
    if (swept) return
    swept = true
    try {
      for (const [taskId, entry] of Object.entries(heldTurns())) {
        if (runs.has(taskId)) continue
        delete heldTurns()[taskId]
        for (const turn of entry?.turns ?? []) if (typeof entry.sessionId === 'string' && typeof turn === 'number') show(entry.sessionId, turn)
      }
      for (const [taskId, record] of Object.entries(records())) if (!(now() - (record?.at ?? 0) <= RECORD_MS)) delete records()[taskId]
      save()
    } catch (error) {
      warn('ds-bot: held scheduled turns not shown: %s', error?.message ?? error)
    }
  }

  // Show what a held run kept back, and stop holding it.
  const release = (run, turns) => {
    for (const turn of turns) if (typeof turn === 'number') show(run.sessionId, turn)
    delete heldTurns()[run.taskId]
    run.held = false
    save()
  }

  const end = (run) => {
    clearTimeout(run.timer)
    if (runs.get(run.taskId) === run) runs.delete(run.taskId)
    if (!tracked(run.sessionId)) for (const key of texts.keys()) if (key.startsWith(`${run.sessionId}#`)) texts.delete(key)
  }

  // A task paused without its line shown (the line failed and so did the resume, or the host
  // stopped in between): the line goes again, until it is shown once.
  let retoldAt = -Infinity
  // Tasks whose line is going out now (not kept: a restart tries again).
  const telling = new Set()
  const retell = () => {
    if (typeof rt.qiaoHostLine !== 'function') return
    const pending = Object.entries(records()).filter(([taskId, record]) => record?.paused !== undefined && record.told === false && !telling.has(taskId))
    if (pending.length === 0 || now() - retoldAt < (rt.config?.scheduleRetellMs ?? RETELL_MS)) return
    retoldAt = now()
    for (const [taskId, record] of pending) {
      telling.add(taskId)
      void tell(record)
        .then(() => { record.told = true; save() })
        .catch(error => warn('ds-bot: paused line for %s not shown again: %s', taskId, error?.message ?? error))
        .finally(() => telling.delete(taskId))
    }
  }
  const tell = record => Promise.resolve().then(() => rt.qiaoHostLine(rt.chatOf?.(record.botId) ?? record.sessionId, { reason: 'schedule-repeat', botId: record.botId, ...(record.title ? { title: record.title } : {}), text: pausedLine({ title: record.title, cause: record.cause, english: english() }) }))

  // ---------------------------------------------------------------------------
  // A run starts: the first step of a turn a single task's reminder opened in a Bot's own chat.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      if (decision?.kind !== 'reject' && payload?.signal?.aborted !== true && payload?.step === 1) begin(payload, decision)
    } catch (error) {
      warn('ds-bot: scheduled run not tracked: %s', error?.message ?? error)
    }
    return decision
  })

  function begin(payload, decision) {
    sweepLeftovers()
    const sessionId = payload.agent?.id
    // A group's seat too: its runs show in the group as they are (never held), and a failure is told to the user in
    // the Main Bot's chat (groupFailedLine).
    const seat = rt.groupOwners?.get(sessionId)
    const botId = seat?.botId ?? rt.chatOwners?.get(sessionId)
    if (botId === undefined) return
    // A turn another Bot's message opened is no run, also when a reminder came along.
    if (rt.live?.get(sessionId)?.info !== undefined) return
    const messages = [...(payload.messages ?? []), ...(decision?.messages ?? [])]
    const noticed = message => message?.source?.kind === 'schedule' && scheduleNotice(textOf(message.content))
    const trigger = messages.find(message => ['user', 'schedule', REPLY_KIND, SOURCE_KIND].includes(message?.source?.kind) && !noticed(message))
    if (trigger?.source?.kind !== 'schedule') return
    // The user's own words in the same turn: it is theirs too, and shows as it is.
    if (messages.some(message => message?.source?.kind === 'user' || message?.source?.kind === REPLY_KIND)) return
    const taskId = scheduleIdOf(textOf(trigger.content))
    const turn = payload.turn ?? rt.live?.get(sessionId)?.turn
    if (taskId === undefined || typeof turn !== 'number') return
    const before = runs.get(taskId)
    if (before !== undefined) {
      // The earlier run never settled: it shows as it is.
      if (before.held) release(before, [before.turn])
      end(before)
    }
    let record = records()[taskId]
    // A task Qiao paused runs again: someone resumed it, so this run reports as usual.
    if (record?.paused !== undefined) {
      delete records()[taskId]
      record = undefined
      save()
    }
    const run = { key: randomUUID(), taskId, sessionId, botId, turn, held: seat === undefined && record !== undefined, at: now(), ...(seat !== undefined ? { roomId: seat.roomId } : {}) }
    runs.set(taskId, run)
    if (run.held) {
      hide(sessionId, turn)
      heldTurns()[taskId] = { sessionId, turns: [turn], at: run.at }
      save()
      // A run that never settles shows after a while, and its report shows as usual.
      run.timer = setTimeout(() => {
        if (runs.get(taskId) === run && run.held && run.settling !== true) release(run, [run.turn])
      }, rt.config?.scheduleHoldMs ?? HOLD_MAX_MS)
      run.timer.unref?.()
    }
  }

  // The request the run's turn opens is the run's from here (qiao/flow.js).
  const rootWork = rt.qiaoRootWork
  if (typeof rootWork === 'function') {
    rt.qiaoRootWork = (exec) => {
      const id = rootWork(exec)
      try {
        const sessionId = exec?.agent?.id
        const turn = rt.live?.get(sessionId)?.turn
        const run = [...runs.values()].find(other => other.sessionId === sessionId && other.turn === turn && other.settling !== true)
        if (run !== undefined && id !== undefined && works()[id] !== undefined) {
          works()[id].qiaoRun = run.key
          run.linked = true
        }
      } catch (error) {
        warn('ds-bot: scheduled run not linked: %s', error?.message ?? error)
      }
      return id
    }
  }

  const runOfRoot = (root) => {
    const run = typeof root?.qiaoRun === 'string' ? [...runs.values()].find(other => other.key === root.qiaoRun) : undefined
    return run !== undefined && run.settling !== true ? run : undefined
  }

  // The request's report turn ends with nothing out (qiao/flow.js): true when the run is held,
  // so the turn waits for the verdict.
  rt.qiaoScheduleReport = (rootId, sessionId, turn) => {
    try {
      const run = runOfRoot(works()[rootId])
      if (run === undefined || run.sessionId !== sessionId) return false
      void settle(run, turn)
      return run.held
    } catch (error) {
      warn('ds-bot: scheduled report not read: %s', error?.message ?? error)
      return false
    }
  }
  // The request closed some other way (a stop, a group's work, a turn that handed nothing on).
  rt.qiaoScheduleRootClosed = (rootId, root, turn) => {
    try {
      const run = runOfRoot(root)
      if (run !== undefined) void settle(run, turn)
    } catch (error) {
      warn('ds-bot: scheduled run not settled: %s', error?.message ?? error)
    }
  }

  ctx.on('session/event', (session, event) => {
    try {
      sweepLeftovers()
      retell()
      const id = session?.id
      if (id === undefined || !tracked(id)) return
      const turn = event?.data?.turn
      if (event.type === 'user/message' && (event.data?.source?.kind === 'user' || event.data?.source?.kind === REPLY_KIND)) {
        // The user wrote in this chat while a run goes on: it may be in a turn the run holds (its
        // own, or the report a reply opened), so that run is never kept back. Its own turn,
        // still running, shows now.
        for (const run of runs.values()) {
          if (run.sessionId !== id || run.settling === true) continue
          run.userWrote = true
          if (run.held && run.turnEnded !== true) release(run, [run.turn])
        }
      } else if (event.type === 'assistant/message' && typeof turn === 'number') {
        const text = textOf(event.data?.message?.content).trim()
        if (text === '') return
        const key = `${id}#${turn}`
        texts.set(key, [...(texts.get(key) ?? []), text])
        if (texts.size > TEXTS_KEPT) texts.delete(texts.keys().next().value)
      } else if (event.type === 'turn/end') {
        const run = [...runs.values()].find(other => other.sessionId === id && other.turn === turn && other.settling !== true)
        if (run === undefined) return
        run.turnEnded = true
        // Work handed on and still out: the run goes on until its report.
        if (run.linked && Object.values(works()).some(work => work?.root === true && work.qiaoRun === run.key)) return
        void settle(run, turn)
      }
    } catch (error) {
      warn('ds-bot: scheduled run not followed: %s', error?.message ?? error)
    }
  })

  // ---------------------------------------------------------------------------
  // The run's report is in (or there is none): read it, then show or keep it back.
  async function settle(run, reportTurn) {
    if (run.settling === true) return
    run.settling = true
    clearTimeout(run.timer)
    const turns = [...new Set([run.turn, reportTurn].filter(turn => typeof turn === 'number'))]
    if (run.held && heldTurns()[run.taskId] !== undefined) heldTurns()[run.taskId].turns = turns
    // One deadline for all of it (the task's view, the judge, the pause, the line): a call that
    // hangs must not keep the run hidden.
    let timer
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => resolve('late'), rt.config?.scheduleSettleMs ?? SETTLE_MS)
      timer.unref?.()
    })
    try {
      if (await Promise.race([read(run, reportTurn, turns), deadline]) === 'late') {
        run.expired = true
        warn('ds-bot: scheduled run %s not read in time; it shows', run.taskId)
        if (run.held) release(run, turns)
      }
    } catch (error) {
      run.expired = true
      warn('ds-bot: scheduled run %s not read: %s', run.taskId, error?.message ?? error)
      if (run.held) release(run, turns)
    } finally {
      clearTimeout(timer)
      end(run)
    }
  }

  async function read(run, reportTurn, turns) {
    const report = typeof reportTurn === 'number' ? (texts.get(`${run.sessionId}#${reportTurn}`) ?? []).join('\n\n').trim() : ''
    const record = records()[run.taskId]
    // A task that runs often is read once in a while, unless this run is held.
    const reading = report !== '' && (run.held || !(now() - (judged.get(run.taskId) ?? -Infinity) < JUDGE_EVERY_MS))
    if (reading) {
      judged.set(run.taskId, now())
      if (judged.size > TEXTS_KEPT) judged.delete(judged.keys().next().value)
    }
    const task = reading ? await rt.qiaoScheduleView?.(run.taskId) : undefined
    const verdict = reading ? await judge(run, { title: task?.title, previous: run.held || run.roomId !== undefined ? record?.cause : undefined, report }) : undefined
    if (run.expired === true) return
    if (run.roomId !== undefined) return groupRead(run, verdict, task, record)
    // A run the user wrote into while it went on is never kept back: their words may be in it.
    if (run.held && run.userWrote !== true && verdict?.same === true && await quiet(run, verdict, task, record)) return
    if (run.expired === true) return
    if (run.held) release(run, turns)
    // The task stayed paused (its line still owed): that is what is kept.
    if (records()[run.taskId]?.paused !== undefined) return save()
    if (verdict?.failed === true) records()[run.taskId] = { botId: run.botId, cause: verdict.cause, at: now(), ...(task?.title ? { title: String(task.title) } : {}) }
    else if (verdict?.failed === false) delete records()[run.taskId]
    save()
  }

  // A group's task, run in the group's own Session (src/host/schedules.js moves a Bot's task there): its reminder opens
  // a round (src/host/groups.js), and what the members said in it is the report.
  rt.qiaoGroupScheduleRound = (room, taskId, replies) => {
    const said = (Array.isArray(replies) ? replies : []).filter(reply => typeof reply?.botId === 'string' && typeof reply.text === 'string' && reply.text.trim() !== '' && (reply.kind === undefined || reply.kind === 'failed'))
    const report = said.map(reply => `${reply.name ?? ''}: ${reply.kind === 'failed' ? `(failed) ${reply.text}` : reply.text}`).join('\n\n').trim()
    if (report === '' || typeof room?.id !== 'string' || typeof taskId !== 'string') return
    if (now() - (judged.get(taskId) ?? -Infinity) < JUDGE_EVERY_MS) return
    judged.set(taskId, now())
    const run = { key: randomUUID(), taskId, sessionId: room.id, botId: said.at(-1).botId, roomId: room.id, ...(typeof room.name === 'string' ? { roomName: room.name } : {}) }
    void (async () => {
      const task = await rt.qiaoScheduleView?.(taskId)
      const record = records()[taskId]
      const verdict = await judge(run, { title: task?.title, previous: record?.cause, report })
      await groupRead(run, verdict, task, record)
    })().catch(error => warn('ds-bot: scheduled round for %s not read: %s', taskId, error?.message ?? error))
  }

  // A group's run: a failure the user has not heard of (the first, or another cause) is told in the Main Bot's chat.
  async function groupRead(run, verdict, task, record) {
    if (verdict?.failed === false) {
      if (record !== undefined) { delete records()[run.taskId]; save() }
      return
    }
    if (verdict?.failed !== true) return
    const title = task?.title ? String(task.title) : record?.title
    // Failures in a row (any cause) and since when; told on the first, on another cause, and again on the 3rd, the
    // 7th and every 7th after (groupFailedLine), so a fix the user put off is not forgotten.
    // Counted per cause: another cause is a new problem, told and counted afresh.
    const same = record !== undefined && verdict.same === true
    const fails = same ? (record.fails ?? 1) + 1 : 1
    const since = same ? record.since ?? record.at ?? now() : now()
    // 「不用管它」 on the follow-up card: this cause is not told again (another cause, or a success, starts afresh).
    const muted = same && record.muted === true
    // Told at most once a day per task, and at most DAY_TOLD_MAX times a day for all groups' tasks together (review
    // 12-16: the judge says "another cause" when unsure, so a task that runs every hour was told every run). A line
    // held back by that is owed: the task's next failure on another day says it (with the count then).
    const owed = same && !muted && record.owed === true
    const followUp = same && !muted && (owed || fails === 3 || (fails >= 7 && fails % 7 === 0))
    const due = !same || followUp
    // The day's ledger is kept apart from the failure records: a success deletes its task's record, and a task that
    // fails and succeeds by turns would start afresh each time (re-review 12-16).
    const today = dayOf(now())
    if (state.qiaoScheduleToldDay?.day !== today || !Array.isArray(state.qiaoScheduleToldDay.tasks)) state.qiaoScheduleToldDay = { day: today, tasks: [] }
    const ledger = state.qiaoScheduleToldDay
    const fresh = due && !ledger.tasks.includes(run.taskId) && ledger.tasks.length < DAY_TOLD_MAX
    if (fresh) ledger.tasks.push(run.taskId)
    records()[run.taskId] = { botId: run.botId, roomId: run.roomId, cause: verdict.cause !== '' ? verdict.cause : record?.cause ?? '', at: now(), fails, since, ...(muted ? { muted: true } : {}), ...(title ? { title } : {}), ...(due && !fresh ? { owed: true } : {}) }
    save()
    const mainId = state.mainBotIds?.[0]
    const chat = mainId === undefined ? undefined : rt.chatOf?.(mainId)
    if (!fresh || chat === undefined || typeof rt.qiaoHostLine !== 'function') return
    try {
      const room = String(run.roomName ?? rt.roomOf?.(run.roomId)?.name ?? '')
      const bot = run.botId === mainId ? '' : String(rt.botOf?.(run.botId)?.name ?? '')
      const text = groupFailedLine({ room, bot, title, cause: records()[run.taskId].cause, fails: followUp ? fails : 1, since, english: english() })
      // A follow-up is the user's to decide (user 12-16: 「要让用户选择，可以不处理」): a card, when the chat has none open.
      state.questions ??= {}
      if (followUp && state.questions[chat] === undefined) {
        const card = failCard({ taskId: run.taskId, text, english: english(), at: now() })
        state.questions[chat] = card
        records()[run.taskId].card = card.id
        save()
        rt.qiaoLive?.()
        return
      }
      await rt.qiaoHostLine(chat, { reason: 'schedule-group-failed', botId: mainId, ...(title ? { title } : {}), text })
    } catch (error) {
      warn('ds-bot: group task failure for %s not told: %s', run.taskId, error?.message ?? error)
    }
  }

  // The follow-up card's answer (src/host/channel.js answer-question): true when the host took it all; with words the
  // user wrote, { question, answer } for the Main Bot.
  rt.qiaoScheduleFailAnswered = (sessionId, question, answer) => {
    const taskId = question?.qiaoScheduleFail?.taskId
    if (typeof taskId !== 'string') return false
    if (state.questions?.[sessionId]?.id === question.id) delete state.questions[sessionId]
    const custom = typeof answer?.custom === 'string' ? answer.custom.trim() : ''
    const record = records()[taskId]
    if (record !== undefined) delete record.card
    const picked = Array.isArray(answer?.selected) ? answer.selected[0] : undefined
    const choice = FAIL_CHOICES[(question.options ?? []).findIndex(option => option.label === picked)]
    const en = english()
    const title = record?.title ? (en ? `"${record.title}"` : `「${record.title}」`) : en ? 'The task' : '这个定时任务'
    const sayLine = text => { try { void Promise.resolve(rt.qiaoHostLine?.(sessionId, { reason: 'schedule-group-failed-choice', text })).catch(() => {}) } catch { /* a line never decides */ } }
    if (choice === 'pause') {
      void Promise.resolve(rt.qiaoScheduleActive?.(taskId, false)).then((paused) => {
        if (paused === true) delete records()[taskId]
        sayLine(paused === true ? (en ? `${title} is paused. Say so when it should run again.` : `${title}已暂停，要恢复时跟我说一声。`) : (en ? `${title} could not be paused; it is still on.` : `${title}没能暂停，还在照常运行。`))
        save()
      }).catch(error => warn('ds-bot: scheduled task %s not paused: %s', taskId, error?.message ?? error))
    } else if (choice === 'ignore' && record !== undefined) {
      record.muted = true
      sayLine(en ? `${title} keeps running; this failure is not brought up again.` : `${title}照常运行，这个原因不再提醒。`)
    }
    save()
    if (custom === '') return true
    return {
      question: { ...question, options: [], detail: [question.detail, `(A card of Qiao's, not yours, about scheduled task ${taskId}. ${choice === 'pause' ? 'Qiao paused it.' : choice === 'ignore' ? 'Qiao stops reminding about this failure.' : 'Qiao keeps reminding while it fails.'})`].filter(Boolean).join('\n') },
      answer: { selected: [], custom },
    }
  }

  // The same failure again: pause the task, then say so once. The pause is kept (with the line
  // still owed) before the line goes, so a line that fails or a host that stops in between still
  // gets it said (retell). A line that fails resumes the task and shows the run; when the resume
  // fails too, the task stays paused and the line is tried again.
  async function quiet(run, verdict, task, record) {
    if (typeof rt.qiaoScheduleActive !== 'function' || typeof rt.qiaoHostLine !== 'function') return false
    if (run.expired === true || await rt.qiaoScheduleActive(run.taskId, false) !== true) return false
    const title = task?.title ? String(task.title) : record?.title
    const cause = verdict.cause !== '' ? verdict.cause : record?.cause ?? ''
    const paused = { ...(record ?? {}), botId: run.botId, cause, at: now(), paused: now(), told: false, ...(title ? { title } : {}) }
    records()[run.taskId] = paused
    save()
    telling.add(run.taskId)
    try {
      await tell(paused)
    } catch (error) {
      telling.delete(run.taskId)
      warn('ds-bot: paused line for %s not shown: %s', run.taskId, error?.message ?? error)
      if (await rt.qiaoScheduleActive(run.taskId, true) === true) {
        if (record === undefined) delete records()[run.taskId]
        else records()[run.taskId] = record
      }
      save()
      return false
    }
    telling.delete(run.taskId)
    paused.told = true
    delete heldTurns()[run.taskId]
    // A request that waits for the user's word on this report: the line above asks instead.
    for (const work of Object.values(works())) {
      if (work?.root !== true || work.qiaoRun !== run.key || work.waitingForUser === undefined) continue
      delete work.waitingForUser
      delete work.waitingAt
      delete work.waitingTurn
      queueMicrotask(() => { try { rt.qiaoSweepRoots?.() } catch { /* the card's sweep closes it later */ } })
    }
    save()
    return true
  }

  // The light model's reading, or undefined on any doubt: no model, a timeout, an answer out of shape.
  async function judge(run, request) {
    if (typeof rt.oneShot !== 'function') return undefined
    const timer = new AbortController()
    const timeout = setTimeout(() => timer.abort(), rt.config?.scheduleJudgeMs ?? JUDGE_MS)
    timeout.unref?.()
    const call = async () => {
      const light = lightOf(await rt.catalog?.())
      if (light === undefined) return undefined
      return verdictOf(await rt.oneShot(light, JUDGE_SYSTEM, judgeRequest(request), { sessionId: run.sessionId, kind: 'schedule-repeat' }, BUDGETS, { signal: timer.signal }))
    }
    try {
      return await Promise.race([
        call(),
        new Promise((_, fail) => timer.signal.addEventListener('abort', () => fail(new Error('timed out')), { once: true })),
      ])
    } catch (error) {
      warn('ds-bot: scheduled run %s not judged: %s', run.taskId, error?.message ?? error)
      return undefined
    } finally {
      clearTimeout(timeout)
    }
  }

  // ---------------------------------------------------------------------------
  // A paused task, for the turns the user opens in its chat (qiao/turn-guide.js).
  rt.qiaoSchedulePausedNote = (sessionId) => {
    try {
      const botId = rt.chatOwners?.get(sessionId)
      if (botId === undefined) return undefined
      const paused = Object.entries(records()).filter(([, record]) => record?.paused !== undefined && record.botId === botId)
      if (paused.length === 0) return undefined
      return paused.map(([taskId, record]) => `[Qiao] Qiao paused your scheduled task ${record.title ? `"${clip(flat(record.title), 60)}" ` : ''}(id ${taskId}): its last run failed for the same reason as the run before${record.cause ? ` (${record.cause})` : ''}, so ${record.told === false ? 'the user may not know yet: Qiao could not show them its line, so tell them in a sentence that it is paused and why.' : 'the user saw only Qiao\'s line that it is paused, not that run\'s report.'} If the user says it is fixed or asks for it, resume it with schedule_edit (action update, active true; load_tools group "schedule" first when it is not listed) and do the task once now to catch up; otherwise do not bring it up.`).join('\n')
    } catch {
      return undefined
    }
  }

  // A task resumed or deleted forgets its failure.
  rt.qiaoScheduleForget = (taskId) => {
    if (records()[taskId] === undefined) return
    delete records()[taskId]
    save()
  }
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      if (exec?.name === 'schedule_edit' && typeof exec.arguments?.id === 'string' && (exec.arguments.action === 'delete' || exec.arguments.active === true)) rt.qiaoScheduleForget(exec.arguments.id)
    } catch (error) {
      warn('ds-bot: scheduled task change not noted: %s', error?.message ?? error)
    }
    return decision
  })
}

// The rows of a task (Bot spec §39.4, step 2 of §39.12, 2026-11-25): each piece of work a Bot
// or the user hands out is a row with a state the host sets from what it sees.
//
// Until now the host drew a task's steps after the fact (qiao/steps.js, §38) while whether a
// task was over came from message text and quiet time (qiao/group-work.js: the group quiet
// for 30 s). A member's part in a group was only a seat in a round, gone with the round; a
// turn that ended in an error, a stop or a restart read as done on the board. Now each
// piece of handed-out work is a step of qiao/steps.js with a `row` state, opened in one
// place (`rt.qiaoOpenRow`, reached from every way work is handed out) and moved on only by
// what the host sees, by the dispatch tools, or by the user's explicit action (§39.3). Who is
// woken when does not change in this step: the rows are the record, scheduling stays as
// it was (step 3).
//
// The rows live on the steps (state.qiaoSteps), so the task board and the flow page keep
// what they carry: a row adds `row`, `reason`, `by`, `byRow`, `where`; its end still sets
// `endedAt` and `end` ('done', or 'stopped' for a row that did not get done), so a page
// that knows no rows never shows a failed row as done.


/** Row states (§39.4). 到点交回 (`timeout`) is set by step 3; it is an end already. */
export const ROW_STATES = ['queued', 'working', 'background', 'waiting-user', 'returned', 'timeout', 'failed', 'passed']
export const ROW_ENDS = new Set(['returned', 'timeout', 'failed', 'passed'])
export const isRowEnd = state => ROW_ENDS.has(state)
/** Why a row ended 没做成. */
export const FAIL_REASONS = ['error', 'cut', 'stopped', 'withdrawn', 'restart', 'lost', 'overtime']
// What `end` a page that knows no rows reads for each end.
export const endOf = state => (state === 'failed' ? 'stopped' : 'done')

// How often the rows are looked at; how long a task may have nothing at work before its
// Bot hears it; how long an open row may show no sign of its work before it counts as lost.
export const LOOK_EVERY_MS = 30_000
export const LOST_MS = 2 * 60 * 1000
const ROWS_TOLD = 8

// What the user's Bot reads of a row in one line: who, what, where it stands.
const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
const REASONS = { error: 'its model call failed', cut: 'its reply was cut off', stopped: 'the user stopped it', withdrawn: 'it was withdrawn', restart: 'Qiao restarted and it could not go on', lost: 'nothing was left at work on it', overtime: 'Qiao stopped it: it went on past its time limit after two reminders' }
const STATES = { queued: 'queued', working: 'at work', background: 'running in the background', 'waiting-user': 'waiting for the user', returned: 'handed back', timeout: 'handed back what it had at its time limit', passed: 'handed back and read' }
export const rowStateText = step => (step.row === 'failed' ? `not done: ${REASONS[step.reason] ?? 'it did not finish'}` : STATES[step.row] ?? step.row)

/**
 * The invariant of an open task (§39.4): a row not at an end, a card waiting for the user, or
 * a turn of the Bot that handed the work out. When none holds, that Bot gets one turn to
 * hand on or report (`[Qiao · nothing is at work …]`, a reply on the request, so its turn is
 * one of the request's and shows when it closes it); still nothing after that, the task is
 * marked stuck (`qiaoStuck`), which the board shows as waiting for the user. No wake-up while
 * that Bot's own model calls fail. And an open row whose work the host can no longer see
 * anywhere (no turn, no job, no call or message waiting for it, no card) for LOST_MS ends:
 * handed back when it only waited (background, a card the user passed over), else 没做成
 * ('lost'), so a dead row never holds a task open.
 */
export function install(rt) {
  const { ctx, state } = rt
  const works = () => state.works ?? {}
  const save = () => void rt.save().catch(() => {})
  const nameOf = id => rt.botOf(id)?.name
  const turnRuns = sessionId => sessionId !== undefined && rt.live?.get(sessionId)?.turn !== undefined
  const unread = (sessionId, exchangeId) => (rt.unreadOf?.(sessionId) ?? []).some(args => exchangeId === undefined || args.exchangeId === exchangeId)
  const sessionOf = step => (step.roomId !== undefined && step.botId !== undefined ? rt.roomOf?.(step.roomId)?.sessions?.[step.botId] : step.botId !== undefined ? rt.chatOf?.(step.botId) : undefined)
  const switching = sessionId => sessionId !== undefined && rt.qiaoSwitching?.(sessionId) === true
  const cardFor = sessionId => sessionId !== undefined && (state.questions?.[sessionId] !== undefined || (rt.approvalsView?.() ?? []).some(entry => entry.sessionId === sessionId))

  // Whether the host sees the work of an open row anywhere.
  function rowLive(step) {
    const sessionId = sessionOf(step)
    if (turnRuns(sessionId) || switching(sessionId) || rt.qiaoHasJobs?.(sessionId) === true || cardFor(sessionId)) return true
    if (step.kind === 'work') {
      const work = works()[step.id]
      if (work === undefined) return false
      return work.remote !== undefined || (work.open?.length ?? 0) > 0 || rt.qiaoHeldOf?.(step.id) !== undefined || rt.qiaoWaitsUser?.(step.id) === true || rt.qiaoChatQueued?.(step.id) === true || unread(sessionId, step.id) || step.botId === undefined
    }
    const room = rt.roomOf?.(step.roomId)
    if (room === undefined) return false
    if ((room.paused ?? []).some(entry => entry.id === step.botId)) return true
    if (turnRuns(room.id) || unread(room.id) || (sessionId !== undefined && unread(sessionId))) return true
    for (const round of rt.roomProgress?.values?.() ?? []) {
      if (round.roomId === room.id && (round.slots ?? []).some(slot => slot.id === step.botId && ['waiting', 'speaking', 'working', 'waiting-approval'].includes(slot.status))) return true
    }
    return false
  }

  // Rows not seen at work, since when (in memory: after a restart each gets LOST_MS again).
  const unseen = new Map()
  function settleLost(now) {
    for (const [taskId, steps] of Object.entries(state.qiaoSteps ?? {})) {
      for (const step of Array.isArray(steps) ? steps : []) {
        if (typeof step.row !== 'string' || isRowEnd(step.row)) {
          unseen.delete(step.id)
          continue
        }
        if (rowLive(step)) {
          unseen.delete(step.id)
          continue
        }
        if (!unseen.has(step.id)) unseen.set(step.id, now)
        if (now - unseen.get(step.id) < LOST_MS) continue
        unseen.delete(step.id)
        if (step.row === 'background' || step.row === 'waiting-user') rt.qiaoSetRow(step, 'returned', { now })
        else {
          rt.qiaoSetRow(step, 'failed', { reason: 'lost', now })
          settleWork(step, 'was handed this work, but Qiao lost track of it: nothing is at work on it any more')
        }
        void taskId
      }
    }
  }
  // A row that ended 没做成 while its work stays open: the Bot that waits for it hears it, the
  // way a stopped turn tells it (turns.js answerSender), so its request does not wait forever.
  function settleWork(step, how) {
    const work = works()[step.id]
    if (step.kind !== 'work' || work === undefined) return
    const asker = rt.workAsker?.(step.id)
    if (asker?.senderSessionId === undefined || rt.botOf(asker.senderSessionId) === undefined) return
    const partial = rt.qiaoPartialNote?.(step.id) ?? ''
    rt.qiaoTellSender?.(sessionOf(step) ?? rt.chatOf(step.botId), asker, `${nameOf(step.botId) ?? 'The other Bot'} ${how}. ${partial || 'It may have done part of it. Check what is already done before you hand it out again,'}${partial ? ' Tell the user if it matters.' : ' and tell the user if it matters.'}`)
  }
  rt.qiaoSettleFailedWork = settleWork

  // The lead's own model calls failing (no quota, route down): no wake-ups until one goes.
  const failing = new Set()
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || event?.type !== 'turn/end' || !rt.chatOwners?.has(id)) return
    const botId = rt.chatOwners.get(id)
    if (event.data?.reason?.kind === 'error') failing.add(botId)
    else if (event.data?.reason?.kind === 'completed') failing.delete(botId)
  })

  // The invariant of each open request that has rows.
  function holds(id, root, rows) {
    if (rows.some(step => !isRowEnd(step.row))) return true
    const rooms = [...new Set([...rows.map(step => step.roomId), ...(root.groups ?? []).map(group => group.roomId)].filter(Boolean))]
    const seats = rooms.map(roomId => rt.roomOf?.(roomId)?.sessions?.[root.to]).filter(Boolean)
    const sessions = [root.session, rt.chatOf?.(root.to), ...seats].filter(Boolean)
    if (sessions.some(sessionId => turnRuns(sessionId) || unread(sessionId) || switching(sessionId))) return true
    if ([...sessions, ...rows.map(sessionOf)].some(cardFor)) return true
    // Something still runs in a group the request posted to (a member's plain turn, the round).
    if (rooms.some(roomId => { const work = rt.qiaoGroupWorkOf?.(roomId, root.to); return work !== undefined && work.state !== 'idle' })) return true
    return false
  }
  async function checkTasks(now) {
    for (const [id, root] of Object.entries(works())) {
      if (root?.root !== true || !rt.qiaoIsRoot?.(id) || rt.qiaoStoppingRoots?.has(id)) continue
      const rows = rt.qiaoRowsOf?.(id) ?? []
      // A request with no rows (from before rows, or one that handed nothing out) goes the old way.
      if (rows.length === 0) continue
      // The user said more on a task run by the sheet that its Bot has not read, and nothing runs:
      // it gets a turn for it now (Bot spec §39.10), not the once-only wake-up below.
      if (root.sheet === true && (root.asks ?? []).some(ask => ask.seen !== true) && root.qiaoAsksTold !== root.asks.length && !holds(id, root, rows) && rt.botOf(root.to) !== undefined && !failing.has(root.to)) {
        root.qiaoAsksTold = root.asks.length
        save()
        const news = root.asks.filter(ask => ask.seen !== true).map(ask => `- ${ask.to ? `to ${ask.to}` : ask.where ? `in "${ask.where}"` : 'in your chat'}: "${cut(flat(ask.text), 200)}"`)
        await rt.deliver({ toId: root.to, role: 'reply', work: id, note: 'user-said', byHost: true, text: [`The user said more on the request "${cut(flat(root.title ?? root.ask ?? ''), 80)}" since your last turn on it:`, ...news, 'Decide what it changes: hand a part on (a correction to whoever works on it, or a part of its own), or tell the user how it stands.'].join('\n') })
          .catch(error => rt.warn('ds-bot: what the user said on %s was not told: %s', id, error?.message ?? error))
        continue
      }
    }
  }

  // ---------------------------------------------------------------------------
  // What a turn is told of the task's rows (§39.6), in the host's note of that turn, never in
  // the system prompt (the prefix stays cacheable): a member, at the start of its row, the
  // user's own words for the task, where they asked from and the other rows; the Bot that
  // handed rows out, at each of its turns, where each row stands, how long it ran, what its
  // Bot wrote last, and what the user said in the task's groups since its last turn.
  // At the start of a row run by the task sheet (Bot spec §39.6), for the member that works on it: its own terms.
  function startNote(step) {
    if (step.sheet !== true) return undefined
    step.briefed = true
    save()
    return step.doneWhen ? `[Qiao] Your part counts as done when: ${cut(flat(step.doneWhen), 300)}.` : undefined
  }
  // At each turn of the Bot that handed the rows out: its open requests with rows.
  const TASKS_TOLD = 2
  // What the user said that this Bot has not read (R-user-asks, an outcome check).
  function leadNote(botId) {
    const tasks = Object.entries(works()).filter(([id, root]) => root?.root === true && root.to === botId && rt.qiaoIsRoot?.(id) && (rt.qiaoRowsOf?.(id) ?? []).length > 0)
      .sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0)).slice(0, TASKS_TOLD)
    if (tasks.length === 0) return undefined
    const parts = []
    for (const [id, root] of tasks) {
      const rows = rt.qiaoRowsOf(id).slice(-ROWS_TOLD)
      // What the user said in the task's groups since this Bot's last such note. With the task
      // sheet (Bot spec §39.10), everything the user said on the task, wherever, that this Bot has
      // not read: its `asks` (qiao/task-sheet.js); a turn of this Bot has them from now on.
      const seen = (root.qiaoSeen ??= {})
      const said = []
      if (root.sheet === true) {
        for (const ask of (root.asks ?? []).filter(entry => entry.seen !== true)) {
          said.push(`${ask.to ? `to ${ask.to}` : ask.where ? `in "${ask.where}"` : 'here'}${ask.who && ask.who !== 'user' ? ` (${ask.who}, not the user)` : ''}: "${cut(flat(ask.text), 200)}"`)
          ask.seen = true
        }
      }
      for (const roomId of root.sheet === true ? [] : [...new Set(rows.map(step => step.roomId).filter(Boolean))]) {
        const room = rt.roomOf?.(roomId)
        const lines = (room?.log ?? []).filter(line => line.botId === undefined && line.kind === undefined && line.who === 'User')
        const from = seen[roomId] ?? Math.min(...rows.filter(step => step.roomId === roomId).map(step => step.seq ?? room?.seq ?? 0))
        for (const line of lines.filter(entry => entry.seq > from).slice(-3)) said.push(`in "${room.name}": "${cut(flat(line.text), 120)}"`)
        seen[roomId] = room?.seq ?? seen[roomId]
      }
      if (said.length === 0) continue
      parts.push([
        `[Qiao] Where your open request "${cut(flat(root.title ?? root.ask ?? ''), 80)}" stands:`,
        `The user said since your last turn ${said.join('; ')}.`,
      ].join('\n'))
    }
    save()
    if (parts.length === 0) return undefined
    return parts.join('\n\n')
  }
  /**
   * The rows' lines for a turn of `sessionId` (a Bot's own chat), or of a seat in a group
   * (`roomId`, `botId`: groups.js roomPrompt, before the turn starts). Undefined when there is
   * nothing to say.
   */
  rt.qiaoRowsNote = (sessionId, { roomId, botId } = {}) => {
    const self = botId ?? rt.selfOf?.(sessionId)
    if (self === undefined) return undefined
    const lines = []
    let row
    if (roomId !== undefined) row = rt.qiaoOpenRowOf?.(roomId, self)
    else {
      const work = rt.workOf?.(rt.live?.get(sessionId)?.info)
      const found = work === undefined ? undefined : rt.qiaoRowById?.(work)
      if (found !== undefined && !isRowEnd(found.step.row)) row = found
    }
    if (row !== undefined && row.step.briefed !== true) {
      const note = startNote(row.step)
      if (note !== undefined) lines.push(note)
    }
    const lead = leadNote(self)
    if (lead !== undefined) lines.push(lead)
    return lines.length > 0 ? lines.join('\n\n') : undefined
  }

  let running
  rt.qiaoRowsCheck = (now = Date.now()) => {
    if (running !== undefined) return running
    running = (async () => {
      await rt.load()
      if (rt.readOnly?.() !== undefined) return
      settleLost(now)
      await checkTasks(now)
    })().finally(() => { running = undefined })
    return running
  }
  ctx.effect(() => {
    const timer = setInterval(() => void rt.qiaoRowsCheck().catch(error => rt.warn('ds-bot: the rows check failed: %s', error?.message ?? error)), LOOK_EVERY_MS)
    timer.unref?.()
    return () => clearInterval(timer)
  }, 'qiao: rows of open tasks')
}

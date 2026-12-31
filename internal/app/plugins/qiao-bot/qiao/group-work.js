// Work a Main Bot posts into a group, and when it is over (Bot spec §26, 2026-11-06).
//
// Before, three places guessed whether a group was still at it, each its own way: the
// round and the call batch (groups.js) counted a member's background job, the close-out
// and check-ins (qiao/progress.js) and the task card (qiao/flow.js) did not, and the
// last two took two quiet minutes for done. A member handed the work to a background job
// and ended its turn; two minutes later the Main Bot heard the group was done, and when
// the job had really finished, the close-out was gone and nothing told it.
//
// Here each post a Main Bot makes into a group is a record (`state.qiaoGroupWork`), kept
// until the work is over, and what is at work for it is read from the host each time:
//
// - the group's round, or its relay Session taking a post in;
// - a member's turn there, or a call waiting for the user's approval (the turn is held);
// - a member's background job started since the post (qiao/background-jobs.js; one
//   declared left running with leave_running does not count, nor one from before the
//   post, such as a dev server), and a DSH subagent;
// - calls the old relay limit parked (state from before 2026-11-04).
//
// The record's state follows: running, background (only jobs or subagents), waiting-user
// (an approval holds it and nothing else runs but jobs), idle. It is re-read on every
// turn start and end there and every job start and end, and once a minute. Idle for
// SETTLE_MS (it covers a job's end opening the member's next turn, and a reply opening
// the next round) is done.
//
// How it ended is told once, to the Main Bot's own chat, when it posted from there and
// not with report_back (which reports itself):
//
// - done: what was said there since the post and what the activity log has. When the
//   user already read the group past its last line (qiao-ui.json's read marks) it is
//   'done-read': the Main Bot does not retell it, does a step left to it (2026-11-08) and
//   still reports in a line or two, since the user waits in its chat (2026-11-09; a turn
//   that writes nothing gets one more, qiao/owed-report.js);
// - waiting-user: what waits for the user's OK, once it has waited WAIT_TELL_MS and the
//   user has not looked at the group since, at most WAIT_TOLD times per post;
// - interrupted: Qiao restarted while a job of the work ran, and it stopped with it;
// - not done: a day after the post and still at it;
// - stopped: nothing, as the user (or the Main Bot) stopped it.
//
// 2026-11-25 (Bot spec §39.4, step 2 of §39.12): work handed out there is rows (qiao/rows.js),
// each with its state. When the post handed members work, the work is over once every row
// opened there since the post is at an end and nothing runs there (a member's turn, the round,
// a message waiting for a Session): ROWS_SETTLE_MS covers the host's own hand-over from a
// turn's end to the next round, not a guess that a quiet group is done. The 30 s quiet rule
// stays for posts that handed nobody work (plain talk) and for work posted before rows.
// The note says which rows did not get done.
//
// A note waits in the record while the Main Bot is busy (`notice`, kept over a restart),
// and goes when it is not. Check-ins while the work runs long are as before: every
// GROUP_CHECK_MS, at most GROUP_CHECKS per post, not once the user wrote in the group.
// Another post by the same Main Bot into a group it still works in joins that work; the
// check-ins start again.
import { randomUUID } from 'node:crypto'
import { isRowEnd } from './rows.js'
import { ruleValue } from './rules.js'

export const SETTLE_MS = 30 * 1000
export const ROWS_SETTLE_MS = 2 * 1000
export const WORK_MAX_MS = 24 * 60 * 60 * 1000
const LOOK_EVERY_MS = 60 * 1000
const LINES_SHOWN = 8
const LINE_MAX = 300
const LABEL_MAX = 80
const NOTICE_TRIES = 3

const minutes = ms => Math.max(1, Math.round(ms / 60_000))
const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)
const textOf = content => (Array.isArray(content) ? content : [])
  .filter(block => block?.type === 'text' && typeof block.text === 'string')
  .map(block => block.text)
  .join('\n')
  .trim()

// What is at work, from the handles: idle, waiting-user, running or background. A turn,
// a round, a message queued for a Session, work handed to another computer: running. An
// approval card or a question card: waiting for the user, unless something else runs.
export const RUNNING_KINDS = ['round', 'relay', 'turn', 'parked', 'queued', 'remote']
export const WAITING_KINDS = ['approval', 'question']
export function stateOf(handles) {
  if (handles.length === 0) return 'idle'
  if (handles.some(handle => RUNNING_KINDS.includes(handle.kind))) return 'running'
  if (handles.some(handle => WAITING_KINDS.includes(handle.kind))) return 'waiting-user'
  return 'background'
}

export function install(rt) {
  const { ctx, state } = rt
  // Read without writing: a team that never posted work into a group keeps its state as it was.
  const records = () => state.qiaoGroupWork ?? {}
  const keep = record => { (state.qiaoGroupWork ??= {})[record.id] = record }
  const save = () => rt.save()
  const nameOf = id => rt.botOf(id)?.name

  // When each group last said something: a line of the group chat itself, or a member's
  // words in its Session there (the group sees them as they are written). In memory.
  const saidAt = new Map()
  // Records this process has read the host for: the first look after a restart is the
  // one that finds the jobs the restart ended.
  const looked = new Set()
  const timers = new Map()

  // Calls the old relay limit parked wait mid-work; calls parked on idle chatter
  // (`idle`, qiao/group-pause.js) wait after it.
  const parkedMidWork = room => (room.paused ?? []).some(entry => entry.idle !== true)

  const jobLabel = job => clip(String(job.label ?? job.kind ?? 'a command'), LABEL_MAX)

  // What is at work in one group since `since`: its round or its relay Session taking a
  // post in, calls parked mid-work, and for each member its seat there: an approval card or
  // a question card waiting for the user (the turn waits on the first, the second ended
  // it), its turn, what it left in the background since then (rt.qiaoSeatBackground, the
  // one definition the round shares), and work it handed to another computer. Handles of
  // a group the work went on in carry `via`, that group's id.
  const roomHandles = (room, since, via) => {
    const handles = []
    const tag = handle => (via === undefined ? handle : { ...handle, via })
    const round = [...rt.roomProgress.values()].find(item => item.roomId === room.id)
    if (round !== undefined) handles.push(tag({ kind: 'round', ...(round.speaking ? { botId: round.speaking } : {}) }))
    else if (rt.live.get(room.id)?.turn !== undefined) handles.push(tag({ kind: 'relay' }))
    if (parkedMidWork(room)) handles.push(tag({ kind: 'parked' }))
    const approvals = (rt.approvalsView?.() ?? []).filter(entry => entry.roomId === room.id)
    for (const botId of room.members) {
      const sessionId = rt.own(room.sessions, botId)
      if (sessionId === undefined) continue
      const asks = approvals.filter(entry => entry.botId === botId || entry.sessionId === sessionId)
      const question = state.questions?.[sessionId]
      if (asks.length > 0) {
        const ask = asks[0]
        handles.push(tag({ kind: 'approval', botId, label: clip(`${ask.tool}${ask.reason ? `: ${ask.reason}` : ''}`, LABEL_MAX * 2), at: ask.at }))
      } else if (rt.live.get(sessionId)?.turn !== undefined) {
        handles.push(tag({ kind: 'turn', botId }))
      } else if (question !== undefined && question.roomId === room.id) {
        handles.push(tag({ kind: 'question', botId, label: clip(String(question.question ?? ''), LABEL_MAX * 2), at: question.askedAt }))
      }
      const left = rt.qiaoSeatBackground?.(sessionId, since) ?? { jobs: [], subagents: 0 }
      for (const job of left.jobs) handles.push(tag({ kind: 'job', botId, id: job.id, session: sessionId, label: jobLabel(job) }))
      if (left.subagents > 0) handles.push(tag({ kind: 'subagent', botId }))
    }
    // Work a seat here handed to a Bot on another computer (qiao/remote-work.js marks it).
    for (const [id, work] of Object.entries(state.works ?? {})) {
      if (work?.qiaoSeat !== room.id || !(work.at >= since)) continue
      handles.push(tag({ kind: 'remote', id, ...(work.from ? { botId: work.from } : {}), label: clip(String(work.remote?.label ?? 'another computer'), LABEL_MAX) }))
    }
    return handles
  }

  // What is at work for the record: in its group, and in the groups the work went on in
  // (a member there posted into another group it is in), each since the work reached it.
  const handlesOf = (record, room) => {
    const handles = roomHandles(room, record.at)
    const seen = new Set([room.id])
    for (const link of record.links ?? []) {
      if (seen.has(link.room)) continue
      seen.add(link.room)
      const other = rt.roomOf(link.room)
      if (other !== undefined) handles.push(...roomHandles(other, link.at, other.id))
    }
    return handles
  }

  // Messages waiting for a Session there that it has not started on: dsh opens a turn for
  // them in a moment (a job's notice, a reply, the next post), so the work is not over.
  // Read from the agents already loaded; in the looks only, as it waits on them.
  const queuedHandles = async (record, room) => {
    const rooms = [room, ...(record.links ?? []).map(link => rt.roomOf(link.room)).filter(Boolean)]
    const sessions = []
    for (const each of rooms) {
      sessions.push({ sessionId: each.id, ...(each.id !== room.id ? { via: each.id } : {}) })
      for (const botId of each.members) {
        const sessionId = rt.own(each.sessions, botId)
        if (sessionId !== undefined) sessions.push({ sessionId, botId, ...(each.id !== room.id ? { via: each.id } : {}) })
      }
    }
    const handles = []
    for (const { sessionId, ...rest } of sessions) {
      if (!rt.live.has(sessionId) || rt.live.get(sessionId)?.turn !== undefined) continue
      const agent = await rt.resolveAgent(sessionId).catch(() => undefined)
      const waiting = (agent?.inbox?.nextTurn?.length ?? 0) + (agent?.inbox?.nextStep?.length ?? 0)
      if (waiting > 0) handles.push({ kind: 'queued', ...rest })
    }
    return handles
  }

  // Who is at work, by name, for the notes: the Main Bot's own turn there is not news to it.
  const namesAt = (record, handles) => {
    const byBot = new Map()
    for (const handle of handles) {
      if (handle.botId === undefined || (handle.botId === record.lead && handle.via === undefined && handle.kind !== 'remote')) continue
      const name = nameOf(handle.botId)
      if (name === undefined) continue
      const key = `${handle.botId}@${handle.via ?? ''}`
      const entry = byBot.get(key) ?? { name, via: handle.via, turn: false, jobs: [], approval: undefined, question: undefined, remote: [] }
      if (['turn', 'round', 'queued'].includes(handle.kind)) entry.turn = true
      // A job quiet for a while says so: on 2026-11-08 a test run hung 14 minutes after its last
      // line and the check-ins only said it ran in the background (qiao/background-jobs.js).
      if (handle.kind === 'job') {
        const quiet = handle.session === undefined ? undefined : rt.qiaoJobQuietMs?.(handle.id, handle.session)
        entry.jobs.push(quiet === undefined ? handle.label : `${handle.label}, no output for ${Math.floor(quiet / 60_000)} min`)
      }
      if (handle.kind === 'approval') entry.approval = handle.label
      if (handle.kind === 'question') entry.question = handle.label
      if (handle.kind === 'remote') entry.remote.push(handle.label)
      byBot.set(key, entry)
    }
    return [...byBot.values()].map((entry) => {
      const where = entry.via === undefined ? '' : ` in "${rt.roomOf(entry.via)?.name ?? 'another group'}"`
      if (entry.approval !== undefined) return `${entry.name}${where} (waits for the user to approve ${entry.approval})`
      if (entry.question !== undefined) return `${entry.name}${where} (asks the user: ${entry.question})`
      if (entry.turn) return `${entry.name}${where}`
      if (entry.remote.length > 0) return `${entry.name}${where} (handed on to ${entry.remote.join('; ')})`
      if (entry.jobs.length > 0) return `${entry.name}${where} (in the background: ${entry.jobs.join('; ')})`
      return `${entry.name}${where} (in the background)`
    })
  }


  // What the group said after the post; the post itself, its first line when the Main
  // Bot wrote it, is the Main Bot's own words.
  const linesAfter = (room, record) => {
    const after = (room.log ?? []).filter(line => line.seq > record.seq)
    return after[0]?.botId === record.lead && after[0]?.kind === undefined ? after.slice(1) : after
  }


  // Members the last line there hands the work to with "@Name" (code included) who were
  // never given that line: nobody called them, so their part never started. On 2026-11-08
  // the reviewer passed the change, the developer pushed and wrote "`@阿岚` 可以起全量了",
  // which called nobody; the group went quiet, the Main Bot heard it was done and told
  // the user the release was under way. A read mark (room.seen) behind the line is the
  // host's own record that the member never got it.
  const handedTo = (room, record) => {
    const last = linesAfter(room, record).filter(line => line.kind === undefined && (line.text ?? '') !== '').at(-1)
    if (last === undefined) return []
    const text = last.text.toLowerCase()
    return room.members.map(id => rt.botOf(id)).filter(Boolean)
      .filter(bot => bot.id !== last.botId && bot.id !== record.lead && (room.seen?.[bot.id] ?? 0) < last.seq && text.includes(`@${bot.name}`.toLowerCase()))
      .map(bot => ({ name: bot.name, by: last.who }))
  }

  // `read`: the user read the group past its last line, so the Main Bot does not retell
  // it: it does what the group left to it and reports in a line or two.
  const doneText = (room, record, now, read = false) => {
    const waiting = handedTo(room, record)
    const lines = linesAfter(room, record)
      .filter(line => line.kind === undefined && (line.text ?? '') !== '')
      .slice(-LINES_SHOWN)
      .map(line => `${line.botId === record.lead ? 'You' : line.who}: ${clip(line.text, LINE_MAX)}`)
    const actions = (rt.qiaoActivity?.() ?? [])
      .filter(entry => entry.kind === 'action' && entry.place?.room === room.id && entry.at >= record.at && entry.what !== 'team')
      .slice(-LINES_SHOWN)
      .map(entry => `- ${entry.bot === record.lead ? 'you' : nameOf(entry.bot) ?? 'a Bot'}: ${entry.label}${entry.endedAt === undefined ? ' (how it ended is not known)' : entry.ok === false ? ' (failed)' : ' (succeeded)'}`)
    const stopped = (record.stopped ?? []).map(nameOf).filter(Boolean)
    const names = waiting.map(entry => entry.name).join(', ')
    const seenLine = read ? 'The user has read the end of it there.' : 'The user has not read the end of it there.'
    const head = waiting.length === 0
      ? `"${room.name}" is done with the work you posted ${minutes(now - record.at)} minutes ago: nobody has been at work there for ${minutes(now - (record.idleAt ?? now))} minutes. ${seenLine}`
      : `"${room.name}" stopped on the work you posted ${minutes(now - record.at)} minutes ago: nobody has been at work there for ${minutes(now - (record.idleAt ?? now))} minutes, but the last message there, from ${waiting[0].by}, hands it on to ${names}, and nobody called ${waiting.length === 1 ? 'it' : 'them'}: ${names} never got that message, so that part has not started. ${seenLine}`
    return [
      head,
      failedLine(record),
      stopped.length > 0 ? `The user stopped ${stopped.join(', ')} there meanwhile.` : '',
      lines.length > 0 ? `Said there since your post (oldest first):\n${lines.join('\n')}` : 'Nothing was said there since your post.',
      actions.length > 0 ? `Run there, from the activity log:\n${actions.join('\n')}` : '',
      waiting.length === 0 && read
        ? 'The user asked for this here and waits here for your word, though they read how it ended in the group. Read the last lines: if the group left a step of this work to you (a push, a release, a decision), do it now. Then tell the user in one or two lines what came of it (released, pushed, merged, checked — with the version or commit when there is one) and what is left for them, if anything. Do not retell the discussion.'
        : waiting.length === 0
        ? 'Tell the user in two or three sentences how it ended: what was done, anything that cannot be taken back (a release, a push), and what they need to decide or check. Do not retell the discussion; the details are in the group. If it is not actually finished (someone waits for the user or for something else), say what it waits for.'
        : `If the work goes on with ${names}, call ${waiting.length === 1 ? 'it' : 'them'} with post_to_group and tell the user in one line what was done so far; do not tell the user ${names} ${waiting.length === 1 ? 'is' : 'are'} at it before that. If it should stop here, tell the user how it ended and what is left.`,
    ].filter(Boolean).join('\n\n')
  }


  const interruptedText = (room, record, lost) => [
    `"${room.name}": Qiao restarted while the work you posted ran in the background there, so it stopped: ${lost.map(handle => `${nameOf(handle.botId) ?? 'a Bot'} ran ${handle.label}`).join('; ')}.`,
    'Tell the user in one line what stopped and ask whether to run it again. Do not start it again yourself unless they ask.',
  ].join('\n\n')

  const expiredText = (room, record, handles, now) => {
    const names = namesAt(record, handles)
    const why = handles.some(handle => handle.kind === 'parked') ? 'calls there still wait to go on'
      : names.length > 0 ? `still at work there: ${names.join(', ')}` : 'still at work there'
    return [
      `"${room.name}" is not done with the work you posted ${minutes(now - record.at)} minutes ago (${why}). You are not told about this work again.`,
      'Tell the user in one line that it has not finished and what it is stuck on, so they can look at the group or stop it.',
    ].join('\n\n')
  }

  // The rows opened in the record's group, and the groups its work went on in, since the work
  // reached each (qiao/steps.js).
  const rowsOf = record => [
    ...(rt.qiaoRowsIn?.([record.room], record.at) ?? []),
    ...(record.links ?? []).flatMap(link => rt.qiaoRowsIn?.([link.room], link.at) ?? []),
  ].map(entry => entry.step)
  // How long idle counts as done: with rows, once they are all at an end, only the hand-over;
  // with rows still open, not yet; with none, the quiet rule.
  const settleOf = (record) => {
    const rows = rowsOf(record)
    if (rows.length === 0) return SETTLE_MS
    return rows.every(step => isRowEnd(step.row)) ? ROWS_SETTLE_MS : undefined
  }
  const rowName = step => nameOf(step.botId) ?? 'a member'
  const REASON_TEXT = { error: 'its model call failed', cut: 'its reply was cut off', stopped: 'the user stopped it', withdrawn: 'it was withdrawn', restart: 'Qiao restarted and it could not go on', lost: 'nothing was left running for it', overtime: 'Qiao stopped it past its time limit' }
  const failedLine = (record) => {
    const failed = rowsOf(record).filter(step => step.row === 'failed')
    return failed.length === 0 ? '' : `Not done: ${failed.map(step => `${rowName(step)}${step.ask ? ` ("${clip(String(step.ask).replace(/\s+/g, ' '), 60)}")` : ''}: ${REASON_TEXT[step.reason] ?? 'it did not finish'}${rt.qiaoPartialNote?.(step.id) ? ` (${rt.qiaoPartialNote(step.id)})` : ''}`).join('; ')}.`
  }

  const leadBusy = record => rt.live.get(rt.chatOf(record.lead))?.turn !== undefined
  const seenOf = async roomId => (await rt.readUiPrefs?.().catch(() => ({})))?.seen?.[roomId]

  const close = (record, how) => {
    record.closed = how
    record.closedAt ??= Date.now()
    clearTimeout(timers.get(record.id))
    timers.delete(record.id)
    if (pendingNotices(record).length === 0) delete state.qiaoGroupWork?.[record.id]
    // The request on the task card may close with it (qiao/flow.js).
    queueMicrotask(() => rt.qiaoSweepRoots?.())
  }

  // Notes for the Main Bot's own chat, in order; they go when the Main Bot is not busy.
  // A list: one look can owe two (a restart ended a job, and a call now waits for the
  // user); in the lab on 2026-11-07 the second replaced the first, and the user never
  // heard that the job had stopped. `notice` is the one note of state from before.
  const pendingNotices = (record) => {
    if (record.notice !== undefined) {
      record.notices = [...(record.notices ?? []), record.notice]
      delete record.notice
    }
    return record.notices ?? []
  }
  const queue = (record, note, text, now) => {
    record.notices = [...pendingNotices(record), { note, text, at: now, tries: 0 }]
  }
  const flush = async (record) => {
    const room = rt.roomOf(record.room)
    while (pendingNotices(record).length > 0 && !leadBusy(record)) {
      const [notice] = record.notices
      try {
        await rt.deliver({ toId: record.lead, role: 'progress', roomId: record.room, note: notice.note, text: notice.text })
        record.notices.shift()
      } catch (error) {
        notice.tries += 1
        rt.warn('ds-bot: %s of %s not told: %s', notice.note, room?.name ?? record.room, error)
        if (notice.tries >= NOTICE_TRIES) record.notices.shift()
        break
      }
    }
    if (record.notices?.length === 0) delete record.notices
    if (pendingNotices(record).length === 0 && record.closed !== undefined) delete state.qiaoGroupWork?.[record.id]
  }

  // Reads the host for the record: its state, and since when it is idle.
  // `extra`: what only a look finds (queuedHandles).
  const observe = (record, room, now, extra = []) => {
    const handles = [...handlesOf(record, room), ...extra]
    const next = stateOf(handles)
    if (next === 'idle') record.idleAt ??= now
    else delete record.idleAt
    if (next === 'waiting-user') record.waitSince ??= Math.min(now, ...handles.filter(handle => WAITING_KINDS.includes(handle.kind)).map(handle => handle.at ?? now))
    else delete record.waitSince
    record.state = next
    record.pending = handles
    return handles
  }

  // Looks again once the group has been idle long enough to be done.
  const wake = (record) => {
    clearTimeout(timers.get(record.id))
    if (record.idleAt === undefined) return timers.delete(record.id)
    // Rows still open: they move it on themselves (qiaoGroupRowChanged), or the minute's look.
    const settle = settleOf(record)
    if (settle === undefined) return timers.delete(record.id)
    const timer = setTimeout(() => {
      timers.delete(record.id)
      void rt.qiaoGroupCheck().catch(error => rt.warn('ds-bot: group work check failed: %s', error))
    }, Math.max(0, record.idleAt + settle - Date.now()) + 500)
    timer.unref?.()
    timers.set(record.id, timer)
  }

  const openFor = (roomId, lead) => Object.values(records()).find(record => record.room === roomId && record.lead === lead && record.closed === undefined)

  // A Main Bot's post into a group (post_to_group calls rt.qiaoGroupPost, qiao/group-pause.js).
  const posted = rt.qiaoGroupPost
  rt.qiaoGroupPost = async (room, self, exec) => {
    const result = await posted?.(room, self, exec) ?? {}
    const now = Date.now()
    // From a seat in another group: the work there goes on in this group too, so what runs
    // here counts for it (from now on).
    const from = rt.groupOwners?.get(exec?.agent?.id)?.roomId
    if (from !== undefined && from !== room.id) {
      let linked = false
      for (const record of Object.values(records())) {
        if (record.room !== from || record.closed !== undefined || (record.links ?? []).some(link => link.room === room.id)) continue
        record.links = [...(record.links ?? []), { room: room.id, at: now }]
        linked = true
      }
      if (linked) await save()
    }
    if (!rt.isMain(self)) return result
    // From its own chat, the work's end comes back there too. report_back reports itself,
    // unless the poster is in the group and nobody asked it for this work (then
    // post_to_group turns it off, qiao/group-self-edits.mjs).
    const reports = exec?.arguments?.report_back === true && !(room.members.includes(self) && rt.live.get(exec?.agent?.id)?.info === undefined)
    const tell = exec?.agent?.id === rt.chatOf(self) && !reports
    const seq = room.seq ?? 0
    const known = openFor(room.id, self)
    const record = known ?? { id: randomUUID(), room: room.id, lead: self, at: now, seq }
    record.tell = tell
    keep(record)
    looked.add(record.id)
    observe(record, room, now)
    await save()
    return result
  }

  // One look at a record: what it is at, the notes it is owed, whether it is over.
  const step = async (record, now) => {
    const room = rt.roomOf(record.room)
    if (record.closed !== undefined) return flush(record)
    if (room === undefined || !rt.isMain(record.lead) || rt.botOf(record.lead) === undefined) return close(record, 'dropped')
    const before = record.pending ?? []
    const first = !looked.has(record.id)
    looked.add(record.id)
    const handles = observe(record, room, now, await queuedHandles(record, room))

    // After a restart: the jobs the record ran are gone with it.
    if (first) {
      const lost = before.filter(handle => handle.kind === 'job' && !handles.some(other => other.kind === 'job' && other.id === handle.id))
      if (lost.length > 0) {
        if (record.tell) queue(record, 'interrupted', interruptedText(room, record, lost), now)
        if (record.state === 'idle') {
          close(record, 'interrupted')
          return flush(record)
        }
      }
    }

    // How long posted work is followed at most: a habit of the light framework (qiao/rules.js) whose
    // safety value is SAFETY_TIMES as long.
    if (now - record.at > ruleValue(state, 'H-group-work-expire')) {
      if (record.state !== 'idle' && record.tell) queue(record, 'not done', expiredText(room, record, handles, now), now)
      close(record, 'expired')
      return flush(record)
    }

    if (record.state === 'idle') {
      // Done once every row handed out there is at an end (qiao/rows.js); without rows, once
      // the group has been quiet long enough.
      const settle = settleOf(record)
      if (settle === undefined) return flush(record)
      if (now - record.idleAt < settle) return wake(record)
      if (!record.tell || linesAfter(room, record).length === 0) return close(record, 'done')
      // A task run by the task sheet (Bot spec §39.6): each batch of its rows comes back to the
      // chat where the user asked as it ends (qiao/task-sheet.js), so the group's end tells nothing
      // more there, and no report is owed for it (qiao/owed-report.js).
      if (rowsOf(record).some(step => step.sheet === true && step.by === record.lead)) return close(record, 'done')
      // Read there already: the user is not told twice, but the Main Bot still hears it.
      // On 2026-11-08 the reviewer passed the last change and wrote "可以推了" to the
      // Main Bot without an @; the user had the group open, so the work closed with no
      // word, and the push the group left to the Main Bot never ran.
      const seen = await seenOf(room.id)
      const last = saidAt.get(room.id) ?? record.idleAt
      const read = typeof seen === 'number' && seen >= last
      const stalled = handedTo(room, record).length > 0
      queue(record, stalled ? 'stalled' : read ? 'done-read' : 'done', doneText(room, record, now, read), now)
      close(record, 'done')
      return flush(record)
    }

    return flush(record)
  }

  // State from before 2026-11-06: a room's close-out and check-ins become a record.
  const migrate = (room) => {
    if (room.closeout === undefined && room.progress === undefined) return false
    const lead = room.closeout?.lead ?? room.lead
    if (lead !== undefined && openFor(room.id, lead) === undefined) {
      const at = room.closeout?.at ?? room.progress?.at ?? Date.now()
      const id = randomUUID()
      keep({
        id, room: room.id, lead, at, seq: room.closeout?.seq ?? room.progress?.seq ?? 0,
        tell: room.closeout !== undefined,
      })
    }
    delete room.closeout
    delete room.progress
    delete room.lead
    return true
  }

  // One look at every record. `now` for tests.
  rt.qiaoGroupCheck = async (now = Date.now()) => {
    await rt.load()
    let migrated = false
    for (const room of Object.values(state.rooms ?? {})) migrated = migrate(room) || migrated
    if (migrated) await save()
    for (const record of Object.values(records())) {
      const before = JSON.stringify(record)
      await step(record, now)
      if (records()[record.id] === undefined || JSON.stringify(records()[record.id]) !== before) await save()
    }
  }

  // The open work a Main Bot posted into a group, for the task card (qiao/flow.js).
  rt.qiaoGroupWorkOf = (roomId, lead) => {
    const record = openFor(roomId, lead)
    const room = rt.roomOf(roomId)
    if (record === undefined || room === undefined) return undefined
    // Read only: the record moves on at its own looks.
    const handles = handlesOf(record, room)
    return { state: stateOf(handles), at: record.at, pending: handles }
  }

  // Stopped by the user or a Main Bot: the work is over, and nobody is told.
  // Question cards of the seats in a group: the user answered there, or it was stopped.
  const dropQuestions = (roomId) => {
    let dropped = false
    for (const [sessionId, question] of Object.entries(state.questions ?? {})) {
      if (question?.roomId !== roomId) continue
      delete state.questions[sessionId]
      dropped = true
    }
    return dropped
  }
  const stopRoom = (roomId) => {
    let changed = dropQuestions(roomId)
    for (const record of Object.values(records())) {
      if (record.room !== roomId || record.closed !== undefined) continue
      delete record.notice
      delete record.notices
      close(record, 'stopped')
      changed = true
    }
    return changed
  }
  const stopRoomWork = rt.stopRoomWork
  if (typeof stopRoomWork === 'function') {
    rt.stopRoomWork = async (roomId, ...rest) => {
      const stopped = await stopRoomWork(roomId, ...rest)
      if (stopRoom(roomId)) await save()
      return stopped
    }
  }
  // One member stopped: the work goes on with the others, and the end says so.
  const memberStopped = (roomId, botId) => {
    let changed = false
    for (const record of Object.values(records())) {
      if (record.room !== roomId || record.closed !== undefined || botId === undefined) continue
      record.stopped = [...new Set([...(record.stopped ?? []), botId])]
      changed = true
    }
    return changed
  }
  const stopMemberWork = rt.stopMemberWork
  if (typeof stopMemberWork === 'function') {
    rt.stopMemberWork = async (roomId, botId, ...rest) => {
      const stopped = await stopMemberWork(roomId, botId, ...rest)
      if (stopped && memberStopped(roomId, botId)) await save()
      return stopped
    }
  }
  const stopSession = rt.qiaoStopSession
  if (typeof stopSession === 'function') {
    rt.qiaoStopSession = async (sessionId, ...rest) => {
      const owner = rt.groupOwners.get(sessionId)
      const result = await stopSession(sessionId, ...rest)
      if (owner !== undefined) memberStopped(owner.roomId, owner.botId)
      return result
    }
  }
  const stopAll = rt.qiaoStopAll
  if (typeof stopAll === 'function') {
    rt.qiaoStopAll = async (...args) => {
      const result = await stopAll(...args)
      let changed = false
      for (const room of Object.values(state.rooms ?? {})) changed = stopRoom(room.id) || changed
      if (changed) await save()
      return result
    }
  }


  // What happens there moves the record on at once, not at the next look.
  const touched = (roomId, time) => {
    const room = rt.roomOf(roomId)
    if (room === undefined) return
    let changed = false
    for (const record of Object.values(records())) {
      // A record from before a restart keeps what it last saw until its first look, which
      // finds the jobs the restart ended.
      if (record.room !== roomId || record.closed !== undefined || !looked.has(record.id)) continue
      const before = JSON.stringify(record)
      observe(record, room, time)
      wake(record)
      changed = changed || JSON.stringify(record) !== before
    }
    // Saved as it moves: after a restart, what it last saw is what tells a job was cut off.
    if (changed) void save().catch(error => rt.warn('ds-bot: group work not saved: %s', error))
  }
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    const time = typeof event?.time === 'number' ? event.time : Date.now()
    if (rt.roomOf?.(id) !== undefined) {
      if (event?.type === 'user/message' || event?.type === 'tool/result') saidAt.set(id, time)
      // The user writes in the group: that answers (or passes over) the questions asked there.
      if (event?.type === 'user/message' && event.data?.source?.kind === 'user' && dropQuestions(id)) {
        void save().catch(error => rt.warn('ds-bot: answered questions not saved: %s', error))
        queueMicrotask(() => touched(id, time))
      }
      if (event?.type === 'turn/start' || event?.type === 'turn/end') queueMicrotask(() => touched(id, time))
      return
    }
    const owner = rt.groupOwners?.get(id)
    if (owner === undefined) return
    if (event?.type === 'assistant/message') {
      const text = textOf(event.data?.message?.content)
      if (text !== '' && text !== '[PASS]') saidAt.set(owner.roomId, time)
    }
    if (event?.type === 'turn/start' || event?.type === 'turn/end') queueMicrotask(() => touched(owner.roomId, time))
  })
  // A row there moved on (qiao/steps.js): the record looks again at once.
  rt.qiaoGroupRowChanged = (step) => {
    if (step?.roomId === undefined) return
    const rooms = new Set([step.roomId])
    for (const record of Object.values(records())) if ((record.links ?? []).some(link => link.room === step.roomId)) rooms.add(record.room)
    queueMicrotask(() => { for (const roomId of rooms) touched(roomId, Date.now()) })
  }
  // qiao/background-jobs.js, when a job of a group Session starts or ends.
  rt.qiaoGroupJobChanged = (sessionId) => {
    const owner = rt.groupOwners?.get(sessionId)
    if (owner !== undefined) touched(owner.roomId, Date.now())
  }

  ctx.effect(() => {
    const timer = setInterval(() => void rt.qiaoGroupCheck().catch(error => rt.warn('ds-bot: group work check failed: %s', error)), LOOK_EVERY_MS)
    timer.unref?.()
    return () => {
      clearInterval(timer)
      for (const pending of timers.values()) clearTimeout(pending)
      timers.clear()
    }
  }, 'ds-bot: group work')
}

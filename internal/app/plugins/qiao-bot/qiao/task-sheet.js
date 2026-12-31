// The task sheet's scheduling (Bot spec §39.5–§39.10, step 3 of §39.12, 2026-11-25), behind the
// team switch `prefs.taskSheet` (qiao/dispatch.js reads it; a request keeps `sheet` from when it
// was made, so a task open when the switch flips finishes the way it started).
//
// Who a "@" calls (§39.5 "谁写 @ 会叫人"): with the switch on, a Main Bot's words in a group only
// mention; it hands work out with post_to_group and message_bot. On 2026-11-21 小巧's "@苏木 结论我
// 接受了" called 苏木 again, who spent 11 minutes and 69 tool calls on another member's part. A lead
// that forgot its tool ("@陆离 请复核" in its words) is caught by the invariant of qiao/rows.js:
// nothing at work on the task, so it hears so once. The user's "@" and a member's still call. A
// member calling a member in its words, one after another, starts at most two in a row: the
// third (qiao/steps.js `held`) is not placed, and the task's lead decides. A chain declared with
// the tools (post_to_group's steps or parts' `after`) counts for none.

import { randomUUID } from 'node:crypto'
import { pluginRecordOf } from '../src/dsh/dsh-session-store.js'
import { SOURCE_KIND } from '../src/host/constants.js'

// What the host writes into a chat for the user (plugin records, which never reach the model):
// a Bot's `tell_user` line (§39.9), and a line of the host's own (a task marked stuck, §39.4).
export const TELL_RECORD = 'plugin:qiao-bot/tell-user'
export const HOST_RECORD = 'plugin:qiao-bot/host-line'

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

export function install(rt) {
  // A task run by the sheet that closes keeps what one that continues it needs (Bot spec §39.4):
  // the user's words, each row's one-line result, its goal; the report's first sentence is the
  // board's already (qiao/board.js). Kept with the board's finished tasks (7 days).
  rt.qiaoSheetClosing = (entry, id, root) => {
    const rows = (rt.qiaoRowsOf?.(id) ?? []).slice(-8).map(step => ({
      who: rt.botOf(step.botId)?.name ?? 'a member',
      ...(step.ask ? { what: cut(flat(step.ask), 60) } : {}),
      ...(step.doneWhen ? { doneWhen: cut(flat(step.doneWhen), 120) } : {}),
      row: step.row,
      ...(step.reason ? { reason: step.reason } : {}),
      ...(flat(step.result ?? '') !== '' ? { result: cut(flat(step.result), 160) } : {}),
    }))
    entry.asks = (root.asks ?? []).slice(-6).map(ask => ({ who: ask.who ?? 'user', text: cut(flat(ask.text), 200), ...(ask.to ? { to: ask.to } : {}), ...(ask.where ? { where: ask.where } : {}) }))
    entry.rows = rows
    if (root.goal) entry.goal = root.goal
    entry.sheet = true
  }
  installQueue(rt)
  installRounds(rt)
  installTell(rt)
  installAsks(rt)
  const { state } = rt
  const works = () => state.works ?? {}
  const nameOf = id => rt.botOf(id)?.name

  // Calls held for the lead: a request's lead hears it in its own chat (a turn of the request,
  // which the user does not see while work is out); a group's own task, its admin in the round.
  rt.qiaoCallsHeld = (room, round, by, held, taskId) => {
    if (room === undefined || held.length === 0) return
    const names = held.map(bot => bot.name)
    // The words of the call, without its "@": the note names who it was for.
    const line = cut(flat(String(rt.qiaoCallText?.(room, held[0].id, by) ?? '').replace(/[@＠][^\s@＠，,。:：]+/g, ' ')), 200)
    const text = `In "${room.name}", ${nameOf(by) ?? 'a member'} called ${names.join(', ')}${line ? `: "${line}"` : ''}. That is the third hand-off from member to member in a row on this task, so ${names.length === 1 ? 'it was' : 'they were'} not started. Decide: hand it to ${names.join(', ')} yourself with post_to_group if it should be done, or leave it.`
    rt.qiaoInsightsNote?.('callHeld')
    const root = taskId !== undefined && rt.qiaoIsRoot?.(taskId) ? works()[taskId] : undefined
    if (root !== undefined && rt.botOf(root.to) !== undefined) {
      void rt.deliver({ toId: root.to, sessionId: root.session, role: 'reply', work: taskId, note: 'held-call', byHost: true, text })
        .catch(error => rt.warn('ds-bot: the held call in %s was not told: %s', room.name, error?.message ?? error))
      return
    }
    const admin = room.members.map(id => rt.botOf(id)).find(bot => bot !== undefined && rt.isAdminOf?.(room, bot.id) && bot.id !== by)
    if (admin !== undefined && round !== undefined) rt.callInRound?.(round, [admin], `Qiao: ${text}`)
  }
}

// One row at a time in a Session (§39.5 "一件活只有一份"): a Session at work on a row of one task
// takes another task's row only once that row ends. In a group the call is parked (groups.js
// parkRow, qiao/steps.js `queuedBehind`); in a Bot's own chat the message waits here
// (`state.qiaoRowQueue`, kept over a restart) and goes when nothing of another task is open
// there. A question (`ask: true`), the same task's words and any "@" in a group are never
// queued: two members at work asking each other a thing must not both wait.
export function installQueue(rt) {
  const { ctx, state } = rt
  const queue = () => (state.qiaoRowQueue ??= {})
  const save = () => void rt.save().catch(() => {})
  rt.qiaoChatQueued = stepId => state.qiaoRowQueue?.[stepId] !== undefined

  rt.qiaoQueueChat = ({ exchangeId, target, message }) => {
    const found = rt.qiaoRowById?.(exchangeId)
    if (found === undefined || rt.qiaoSheetFor?.(found.taskId) !== true) return undefined
    const blocker = rt.qiaoBlockerOf?.({ botId: target.id, taskId: found.taskId })
    if (blocker === undefined) return undefined
    found.step.queuedBehind = blocker.step.id
    queue()[exchangeId] = { botId: target.id, taskId: found.taskId, behind: blocker.step.id, message, at: Date.now() }
    save()
    const part = String(blocker.step.ask ?? '').replace(/\s+/g, ' ').trim()
    return `Queued for ${target.name}: it is at work on another task in its own chat${part ? ` ("${part.length > 60 ? `${part.slice(0, 59)}…` : part}")` : ''}, and starts on this once that part is back. Its reply will arrive later as a new message; do not wait for it. If this cannot wait, stop that part first (stop_bot) or give this to someone else.`
  }

  // What waits goes once nothing it queues behind is open; what was withdrawn meanwhile goes away.
  let releasing
  async function release() {
    for (const [id, entry] of Object.entries(state.qiaoRowQueue ?? {})) {
      const found = rt.qiaoRowById?.(id)
      if (found === undefined || found.step.endedAt !== undefined || state.works?.[id] === undefined || rt.botOf(entry.botId) === undefined) {
        delete queue()[id]
        save()
        continue
      }
      const blocker = rt.qiaoBlockerOf?.({ botId: entry.botId, taskId: entry.taskId })
      if (blocker !== undefined) {
        if (found.step.queuedBehind !== blocker.step.id) {
          found.step.queuedBehind = blocker.step.id
          save()
        }
        continue
      }
      delete queue()[id]
      delete found.step.queuedBehind
      save()
      try {
        await rt.deliver(entry.message)
      } catch (error) {
        rt.warn('ds-bot: queued work %s not sent: %s', id, error?.message ?? error)
        rt.dropWork?.(id)
      }
    }
    for (const room of Object.values(state.rooms ?? {})) {
      if ((room.paused ?? []).some(entry => entry.qiaoRow !== undefined)) await rt.qiaoReleaseRows?.(room.id)
    }
  }
  rt.qiaoReleaseQueued = () => {
    releasing ??= release().catch(error => rt.warn('ds-bot: queued rows not released: %s', error?.message ?? error)).finally(() => { releasing = undefined })
    return releasing
  }
  // A row at an end lets what queued behind it go. One the user stopped does not (§39.10: what
  // queued behind a stopped row does not start; whoever handed it out decides): those end 没做成
  // ('stopped') too, and the Bot waiting for one in a chat hears it.
  const changed = rt.qiaoRowChanged
  rt.qiaoRowChanged = (step, before) => {
    changed?.(step, before)
    if (before === undefined || step.endedAt === undefined) return
    if (step.row === 'failed' && step.reason === 'stopped') {
      for (const steps of Object.values(state.qiaoSteps ?? {})) {
        for (const other of Array.isArray(steps) ? steps : []) {
          if ((other.queuedBehind !== step.id && !(other.waitsFor ?? []).includes(step.id)) || other.row !== 'queued') continue
          rt.qiaoSetRow?.(other, 'failed', { reason: 'stopped' })
          if (other.kind === 'work') rt.qiaoSettleFailedWork?.(other, 'did not start: it was queued behind work the user stopped')
        }
      }
    }
    queueMicrotask(() => void rt.qiaoReleaseQueued())
  }
  // A stop of a member, a task or everything takes its queued work with it.
  const stopped = rt.qiaoRowsStopped
  rt.qiaoRowsStopped = (match, options = {}) => {
    if (options.after === true) {
      for (const [id, entry] of Object.entries(state.qiaoRowQueue ?? {})) {
        const hit = match.all === true || (match.roomId === undefined && (match.botId === undefined || match.botId === entry.botId) && (match.taskId === undefined || match.taskId === entry.taskId))
        if (!hit) continue
        delete queue()[id]
        save()
        rt.dropWork?.(id)
      }
    }
    return stopped?.(match, options)
  }
  ctx.effect(() => {
    const timer = setInterval(() => void rt.qiaoReleaseQueued(), 30_000)
    timer.unref?.()
    return () => clearInterval(timer)
  }, 'qiao: rows queued behind others')
}

// A task's rounds run in the session where the user asked (§39.6, decided by the user on
// 2026-11-25). A request the user made in a Main Bot's own chat (`askedIn`, the request's
// `session`) hears how each batch of its rows in groups ended there, as one message of the
// request once the batch is all at an end (a batch: the rows one turn handed out); a row of a
// Bot's own chat answers there already (handoffs.js). Its results come cut (RESULT_TOLD), the
// whole text stays on the row and in the group. While rows are still out, those turns are
// hidden from the user, as every reply of a request is (§21.3; qiao/flow.js shows the turn
// once nothing is out). The Main Bot's seat in the group no longer speaks for it: members'
// calls back and the round's "finished the work you asked for" skip it (groups.js
// qiaoSeatQuiet); the user's "@" still opens it. With this, a task run by the sheet gets no
// note that "the group is done" (qiao/group-work.js) and so no extra turn for a report
// (qiao/owed-report.js); a task the user started in a group still runs in the group.
const RESULT_WHOLE = 4000
const RESULT_BUDGET = 10_000
const RESULT_TOLD = 600
export function installRounds(rt) {
  const { state } = rt
  const works = () => state.works ?? {}
  const save = () => void rt.save().catch(() => {})
  const nameOf = id => rt.botOf(id)?.name
  const ended = step => step.endedAt !== undefined
  const sheetRoot = id => rt.qiaoIsRoot?.(id) === true && works()[id]?.sheet === true
  const rowsOf = id => rt.qiaoRowsOf?.(id) ?? []

  rt.qiaoSeatQuiet = (room, botId) => {
    if (room === undefined || rt.isMain?.(botId) !== true) return false
    return Object.entries(works()).some(([id, work]) => work?.root === true && work.sheet === true && work.to === botId && rt.qiaoIsRoot?.(id) && rowsOf(id).some(step => step.roomId === room.id))
  }

  // A member's question to the lead while it works (§39.5: questions never queue). The quiet seat
  // above used to drop every call of a member, so a member that asked 小巧 something mid-work
  // heard nothing until 小巧's next round on the request, which came only once the whole batch
  // was back. Now a call of the lead that is a question, made while the member's turn on its open
  // row runs, goes to the chat where the request runs, as a question from that member (a request
  // turn, hidden from the user like every exchange between Bots); the lead answers there, and
  // Qiao posts the answer in the group as the lead's line calling the member, so it reaches the
  // member's running turn at its next step (groups.js steers a call into a busy member's turn).
  // What stays quiet: a member's result (its turn is over: the batch's results go to the chat,
  // above), an acknowledgement or a progress line mid-work ("@小巧 收到，开始查") and any line of
  // the lead's own. A question is what the member marks as one (message_bot
  // with ask: true from its seat) or a line that reads as one: a question mark, a question word
  // at its end, or one of a few asking forms.
  const QUESTION = /[?？]|(?:吗|么|呢)[\s。.!！~～]*$|是否|要不要|能不能|可不可以|该不该|行不行|需不需要|是不是|有没有|用哪|选哪|哪一?个|哪些/
  rt.qiaoReadsAsQuestion = text => QUESTION.test(flat(String(text ?? '').replace(/[@＠][^\s@＠，,。:：]+/g, ' ')))
  const ASK_MARK_MS = 15_000
  const ASKED_AGAIN_MS = 2 * 60_000
  const marks = new Map()
  const asked = new Map()
  const asks = () => (state.qiaoSeatAsks ??= {})
  rt.qiaoSeatAskMark = (room, sender, target) => {
    if (room === undefined || sender === undefined || target === undefined) return
    marks.set(`${room.id}|${sender.id}|${target.id}`, Date.now())
    if (marks.size > 100) marks.delete(marks.keys().next().value)
  }
  // The request a member's open row in this group belongs to, run by the sheet and led by `leadId`.
  const askedFor = (room, leadId, by) => Object.entries(works()).find(([id, work]) => work?.root === true && work.sheet === true && work.to === leadId && rt.qiaoIsRoot?.(id)
    && rowsOf(id).some(step => step.kind === 'group' && step.roomId === room.id && step.botId === by && !ended(step)))?.[0]
  /** Whether the call of the quiet lead `leadId` by member `by` went to the request's chat. */
  rt.qiaoSeatAsked = (room, leadId, by, said) => {
    if (room === undefined || rt.botOf(by) === undefined || rt.isMain?.(by) === true || rt.botOf(leadId) === undefined) return false
    const taskId = askedFor(room, leadId, by)
    if (taskId === undefined) return false
    // Mid-work: the member's turn in the group runs (a result is posted once it is over).
    const seat = room.sessions?.[by]
    if (seat === undefined || rt.live?.get(seat)?.turn === undefined) return false
    const text = cut(flat(said ?? rt.qiaoCallText?.(room, leadId, by) ?? ''), 2000)
    if (text === '') return false
    const markKey = `${room.id}|${by}|${leadId}`
    const marked = Date.now() - (marks.get(markKey) ?? 0) <= ASK_MARK_MS
    if (!marked && !rt.qiaoReadsAsQuestion(text)) return false
    marks.delete(markKey)
    // The same line again (the step, then the post that carries it) goes once.
    const key = `${room.id}|${by}|${text}`
    if (Date.now() - (asked.get(key) ?? 0) <= ASKED_AGAIN_MS) return true
    asked.set(key, Date.now())
    if (asked.size > 100) asked.delete(asked.keys().next().value)
    const root = works()[taskId]
    const member = rt.botOf(by)
    const exchangeId = randomUUID()
    asks()[exchangeId] = { roomId: room.id, botId: by, leadId, taskId, at: Date.now() }
    for (const [id, entry] of Object.entries(asks())) if (Date.now() - (entry.at ?? 0) > 24 * 60 * 60 * 1000) delete asks()[id]
    save()
    const body = [
      String(text).replace(new RegExp(`[@＠]${rt.botOf(leadId).name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`, 'g'), '').trim() || text,
      '',
      `[Qiao] ${member.name} asks you this in group "${room.name}" while it works on its part of the user's request "${cut(flat(root.title ?? root.ask ?? ''), 80)}". Answer it here, in a few sentences: Qiao posts your answer in the group for ${member.name}, who reads it at its next step. Nothing of this reaches the user.`,
    ].join('\n')
    void rt.deliver({ fromId: by, toId: leadId, role: 'request', exchangeId, steer: true, fromRoomId: room.id, text: body })
      .catch((error) => {
        delete asks()[exchangeId]
        save()
        rt.warn('ds-bot: the question of %s in %s did not reach its lead: %s', member.name, room.name, error?.message ?? error)
      })
    return true
  }
  // The lead's answer to such a question goes to the member in the group (turns.js answerSender).
  const answered = rt.qiaoRemoteAnswer
  rt.qiaoRemoteAnswer = (sessionId, source, text) => {
    const ask = source?.exchangeId === undefined ? undefined : state.qiaoSeatAsks?.[source.exchangeId]
    if (ask === undefined) return answered?.(sessionId, source, text) === true
    delete asks()[source.exchangeId]
    save()
    const room = rt.roomOf?.(ask.roomId)
    const member = rt.botOf(ask.botId)
    const lead = rt.botOf(ask.leadId)
    const said = String(text ?? '').trim()
    if (room === undefined || member === undefined || lead === undefined || said === '' || /^\[PASS\]$/i.test(said)) return true
    // The answer calls the member who asked, and nobody else.
    let line = said
    for (const id of room.members) {
      const other = rt.botOf(id)
      if (other !== undefined && other.id !== member.id) line = line.split(`@${other.name}`).join(other.name)
    }
    void rt.postToRoom(room, lead, line.includes(`@${member.name}`) ? line : `@${member.name} ${line}`, { dispatch: true })
      .catch(error => rt.warn('ds-bot: the answer to %s in %s was not posted: %s', member.name, room.name, error?.message ?? error))
    return true
  }

  // Rows whose results go to the request's chat: a group's, at an end, not told yet.
  const toTell = id => rowsOf(id).filter(step => step.kind === 'group' && ended(step) && step.toldAt === undefined)
  const batchOf = step => step.turnKey ?? step.byRow ?? step.id
  // Whether the request stays open (qiao/flow.js sweep): a row open, results not told, or told
  // and not read yet.
  rt.qiaoSheetHolds = (id) => {
    if (!sheetRoot(id)) return false
    if (rowsOf(id).some(step => !ended(step))) return true
    if (toTell(id).length > 0) return true
    const root = works()[id]
    // The user said more on it that its Bot has not read (§39.10): not closed before it has.
    if ((root.asks ?? []).some(ask => ask.seen !== true)) return true
    return (rt.unreadOf?.(rt.chatOf?.(root.to)) ?? []).some(args => args.work === id)
  }

  const minutes = ms => `${Math.max(1, Math.round(ms / 60_000))} min`
  const REASONS = { error: 'its model call failed', cut: 'its reply was cut off', stopped: 'the user stopped it', withdrawn: 'it was withdrawn', restart: 'Qiao restarted and it could not go on', lost: 'nothing was left at work on it', overtime: 'Qiao stopped it after its time limit' }
  // The seq of the member's line in the group that holds its result: its latest line there that
  // starts as the result does.
  const lineSeqOf = (step) => {
    const room = rt.roomOf?.(step.roomId)
    const head = flat(step.result ?? '').slice(0, 40)
    if (room === undefined || head === '') return undefined
    return (room.log ?? []).findLast(line => line.botId === step.botId && flat(line.text ?? '').startsWith(head))?.seq
  }
  // A row's line; `allowance` is how much of the budget its whole result may take. Returns the line
  // and what it took.
  const lineOf = (step, allowance) => {
    const who = `${nameOf(step.botId) ?? 'a member'}${step.ask ? ` ("${cut(flat(step.ask), 60)}")` : ''}${step.by === 'user' ? ', asked by the user in the group' : ''}`
    const ran = step.startedAt !== undefined ? ` after ${minutes((step.endedAt ?? Date.now()) - step.startedAt)}` : ''
    let how = step.row === 'failed' ? `not done: ${REASONS[step.reason] ?? 'it did not finish'}` : step.row === 'timeout' ? `handed back what it had at its time limit${ran}` : `handed back${ran}`
    const said = String(step.result ?? '').trim()
    // A row not done goes with what it already has (qiao/partial.js, Bot spec §41.1): its files and
    // what it handed on after its state, and its result (the wrap-up's hand-over) as any row's,
    // whole when it fits, not cut to a line. No result kept: what it said last is its hand-over.
    if (step.row === 'failed') {
      const partial = rt.qiaoPartialNote?.(step.id, { said: said === '' }) ?? ''
      if (partial) {
        how = `${how}. ${partial}`
        if (said === '') return { line: `- ${who} — ${how}`, used: Math.min(allowance, partial.length) }
      }
    }
    if (said === '') return { line: `- ${who} — ${how}`, used: 0 }
    if (said.length <= allowance && step.resultClipped !== true) return { line: `- ${who} — ${how}, its whole result:\n${said}`, used: said.length }
    const seq = lineSeqOf(step)
    if (seq !== undefined) step.resultSeq = seq
    const group = rt.roomOf?.(step.roomId)?.name
    const where = group === undefined ? 'its line in the group' : seq !== undefined ? `read_group_chat group "${group}" seq ${seq}` : `read_group_chat group "${group}"`
    return { line: `- ${who} — ${how}: "${cut(flat(said), RESULT_TOLD)}" (cut here; read it whole with ${where})`, used: RESULT_TOLD }
  }
  // read_group_chat's seq once the group's log has moved past the line: the row's kept result.
  rt.qiaoRowResultAt = (roomId, seq) => {
    for (const steps of Object.values(state.qiaoSteps ?? {})) {
      const step = (Array.isArray(steps) ? steps : []).find(other => other.roomId === roomId && other.resultSeq === seq && other.result)
      if (step !== undefined) return { name: nameOf(step.botId) ?? 'a member', text: step.result }
    }
    return undefined
  }
  async function tell(id) {
    const root = works()[id]
    const rows = toTell(id)
    if (root === undefined || rows.length === 0 || rt.botOf(root.to) === undefined) return
    const now = Date.now()
    for (const step of rows) step.toldAt = now
    save()
    const out = rowsOf(id).filter(step => !ended(step))
    const rooms = [...new Set(rows.map(step => rt.roomOf?.(step.roomId)?.name).filter(Boolean))]
    // Shortest first gets the budget, so one long result does not cut all the others.
    let left = RESULT_BUDGET
    const lines = new Map()
    for (const step of [...rows].sort((a, b) => String(a.result ?? '').length - String(b.result ?? '').length)) {
      const { line, used } = lineOf(step, Math.min(RESULT_WHOLE, left))
      left = Math.max(0, left - used)
      lines.set(step, line)
    }
    save()
    const text = [
      `Back for the user's request "${cut(flat(root.title ?? root.ask ?? ''), 80)}":`,
      ...rows.map(step => lines.get(step)),
      out.length > 0 ? `Still at it: ${out.map(step => nameOf(step.botId) ?? 'a member').join(', ')}.` : 'Nothing else is out.',
      ...(rooms.length > 0 ? [`Everything said there is in the group too (read_group_chat "${rooms[0]}").`] : []),
    ].join('\n')
    try {
      await rt.deliver({ toId: root.to, role: 'reply', work: id, note: 'rows-back', byHost: true, text })
    } catch (error) {
      for (const step of rows) delete step.toldAt
      save()
      rt.warn('ds-bot: the results of %s were not told: %s', id, error?.message ?? error)
    }
  }
  const changed = rt.qiaoRowChanged
  rt.qiaoRowChanged = (step, before) => {
    changed?.(step, before)
    if (before === undefined || !ended(step) || step.kind !== 'group') return
    const found = rt.qiaoRowById?.(step.id)
    if (found === undefined || !sheetRoot(found.taskId)) return
    // The batch it was handed out in, all at an end.
    const batch = rowsOf(found.taskId).filter(other => other.kind === 'group' && batchOf(other) === batchOf(step))
    if (batch.some(other => !ended(other))) return
    queueMicrotask(() => void tell(found.taskId))
  }
}

// Second batch on, the user hears first (§39.9): a hand-off made once results of the request
// came back carries `tell_user` (qiao/dispatch.js asks for it), and the host shows it at once
// in the chat where the user asked, as the Bot's line, also in 极简模式 (it is `side`, which the
// page always shows) and while the turn that wrote it stays hidden (§21.3). On 11-25 the user
// would have read "能发，但有两处要先处理；我让小满去提交那 3 个文件" in the 6th minute and could
// have said no.
export function installTell(rt) {
  const { state } = rt
  rt.qiaoTellUser = async (request, sender, text) => {
    const root = state.works?.[request]
    if (root === undefined || sender === undefined || String(text ?? '').trim() === '') return
    try {
      const agent = await rt.resolveAgent(rt.chatOf(root.to))
      rt.qiaoAppendRecord?.(agent.session, TELL_RECORD, { text: String(text).trim(), botId: sender.id, task: request })
      rt.qiaoInsightsTellUser?.(request)
    } catch (error) {
      rt.warn('ds-bot: tell_user of %s not shown: %s', request, error?.message ?? error)
    }
  }
  // A line of the host's own in a chat (`reason` says which; `text` is shown). Old pages know no
  // item of kind 'host' and leave it out.
  rt.qiaoHostLine = async (sessionId, data) => {
    const agent = await rt.resolveAgent(sessionId)
    return rt.qiaoAppendRecord?.(agent.session, HOST_RECORD, data)
  }
  const itemOf = rt.qiaoRecordItem
  rt.qiaoRecordItem = (event) => {
    const item = itemOf?.(event)
    if (item !== undefined) return item
    const record = pluginRecordOf(event)
    const data = record?.data ?? {}
    if (record?.type === TELL_RECORD && typeof data.text === 'string' && data.text !== '') {
      return { kind: 'bot', text: data.text, side: true, tellUser: true, time: record.time }
    }
    if (record?.type === HOST_RECORD && typeof data.reason === 'string') {
      return { kind: 'host', reason: data.reason, ...(typeof data.text === 'string' ? { text: data.text } : {}), ...(typeof data.title === 'string' ? { title: data.title } : {}), ...(typeof data.botId === 'string' ? { botId: data.botId } : {}), ...(typeof data.verdict === 'string' ? { verdict: data.verdict } : {}), ...(Array.isArray(data.missing) ? { missing: data.missing.filter(item => typeof item === 'string') } : {}), time: record.time }
    }
    return undefined
  }
}

// The user's words on a task (§39.10): everything the user says in the task's chats goes into
// its `asks` (who said it, where, to whom): in the chat where they asked (the Bot reads that
// itself, so it counts as read), to a member at work on a row of it in that member's own chat,
// and in a group the task has rows in (a colleague of a shared group is named, §31). The Bot
// that handed the rows out reads the ones it has not at the start of its next turn on the task
// (qiao/rows.js); with nothing at work it gets a turn for them; the task does not close before
// that (qiaoSheetHolds above).
export function installAsks(rt) {
  const { ctx, state } = rt
  const works = () => state.works ?? {}
  const ASKS_MAX = 40
  const TEXT_MAX = 1000
  const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim()
  const sheetRoot = id => rt.qiaoIsRoot?.(id) === true && works()[id]?.sheet === true
  const add = (id, ask) => {
    const root = works()[id]
    if ((root.asks ?? []).some(other => other.text === ask.text && Math.abs((other.at ?? 0) - ask.at) < 60_000)) return
    root.asks = [...(root.asks ?? []), ask].slice(-ASKS_MAX)
    void rt.save().catch(() => {})
  }
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || event?.type !== 'user/message' || event.data?.source?.kind !== 'user') return
    // A card's answer posted into a group is a yes or a no, not the user's words on the task (§39.16).
    if (rt.qiaoIsCardPost?.(event.data.source.rpcId)) return
    const text = cut(textOf(event.data.content), TEXT_MAX)
    if (text === '') return
    const at = Number.isFinite(event.time) ? event.time : Date.now()
    if (rt.chatOwners?.has(id)) {
      // The chat of the task's Bot: the request its running turn is for.
      const root = rt.qiaoRootOf?.({ agent: { id } })
      if (root !== undefined && sheetRoot(root) && works()[root].to === rt.chatOwners.get(id)) return add(root, { who: 'user', text, at, seen: true })
      // A member's own chat at work on a row of a task.
      const work = rt.workOf?.(rt.live?.get(id)?.info)
      const found = work === undefined ? undefined : rt.qiaoRowById?.(work)
      if (found !== undefined && sheetRoot(found.taskId) && found.step.endedAt === undefined) add(found.taskId, { who: 'user', to: rt.botOf(rt.chatOwners.get(id))?.name, text, at })
      return
    }
    const room = rt.roomOf?.(id)
    if (room === undefined) return
    const by = rt.qiaoRoomAuthor?.(room.id, event.data.source.rpcId)
    for (const [taskId, work] of Object.entries(works())) {
      if (work?.root !== true || work.sheet !== true || !rt.qiaoIsRoot?.(taskId)) continue
      if (!(rt.qiaoRowsOf?.(taskId) ?? []).some(step => step.roomId === room.id)) continue
      add(taskId, { who: by?.name ?? 'user', where: room.name, text, at })
    }
  })
}

// The task board (Bot spec §34): everything the team is doing for the user, in one list.
//
// With several Bots at work the user could not tell who was on what (2026-11-17). The
// card above the composer lists only what was asked in the chat it sits in, names a
// request by the first words the user wrote, and shows a state per Bot but not its part.
// And the list behind it (rt.qiaoTasksView, qiao/flow.js) holds only requests a Bot
// handed on: a Bot working alone, work the user started in a group, and a scheduled task
// are not on it.
//
// The board is put together from what the host already knows; no Bot calls anything for
// it and no prompt changes:
//
// - `request`: a root of qiao/flow.js, as before, with each Bot's part (the head of the
//   message that handed it the work) and the members at work in a group it posted to.
// - `solo` / `schedule`: the user, or a task the user scheduled, wrote in a Bot's own chat
//   and the Bot is still at it BOARD_AFTER_MS later without having handed anything on.
//   Short answers never show. It ends when the Session has no turn and no job running.
// - `group`: members at work in a group for longer than BOARD_AFTER_MS, when no open
//   request posted work there. It ends when the group is quiet.
//
// A `solo` or `group` task does not wait for BOARD_AFTER_MS once a Bot acts for it: the
// first tool call that does something (a command, a file written, the browser, a
// connector; any tool not in LOOKUP_TOOLS) puts it on the board at once (the user,
// 2026-11-17: half a minute with nothing on the board is too long). Looking things up
// and the team's own bookkeeping do not count, so a question answered from a search or
// from memory within the threshold still never shows.
//
// Each task gets a title of at most TITLE_MAX characters, once: a scheduled task's own
// title, or else one cheap model call that names the task. What the user wrote is never
// the title, however short (the user, 2026-11-17: the board should name the task, not
// quote the message). Until the title is there, and when the call fails, the page shows
// the head of what the user wrote. The model reads the request with the few lines of the
// chat before it (CONTEXT_LINES, each cut to CONTEXT_LINE_MAX), so "继续" or "按刚才说的做" is
// named by what it goes on with; only what this module heard since Qiao started.
//
// `stop-task` ends one task and leaves the rest of the team alone.
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { headOf } from '../src/host/text.js'
import { scheduleNotice } from '../src/host/schedules.js'
import { BOARD_DONE_KEPT, BOARD_DONE_MS, LIVE_DONE_KEPT, LIVE_DONE_MS } from './flow.js'
import { presentedFiles } from './attachments.js'
import { isRowEnd } from './rows.js'

export const BOARD_AFTER_MS = 30_000
// What a finished task shows of its outcome (Bot spec §34, 2026-11-25): the first sentence of
// the report, cut to RESULT_SHOWN, and up to FILES_KEPT files presented while it ran.
export const RESULT_SHOWN = 120
export const FILES_KEPT = 6
const SENTENCE_MIN = 6
const SAID_KEPT = 2000
// A group task's result: a line at least this long, when its lead wrote none.
const GROUP_RESULT_MIN = 12
// How long a request closed before its report waits for that report.
const REPORT_WAIT_MS = 30 * 60 * 1000
const HEARD_SESSIONS = 300
const PRESENTED_KEPT = 300
const TURNS_KEPT = 8
export const TITLE_MAX = 12
const TITLE_RETRY_MS = 20_000
export const BOARD_STOPPED_KIND = 'qiao-task-stopped'
// Tool calls that are not yet work on a task: looking something up, the Bot's own
// bookkeeping, cards, and talk in a group. Handing work on is here too: that makes a
// request (flow.js), which has no threshold.
export const LOOKUP_TOOLS = new Set([
  'read', 'glob', 'grep', 'read_image', 'web_search', 'recall', 'search_knowledge', 'read_own_chat', 'read_group_chat',
  'remember', 'forget', 'todo_write', 'load_tools', 'skill', 'job_list', 'job_output', 'leave_running',
  'list_bots', 'list_bot_models', 'list_capabilities', 'list_secrets', 'ask_user', 'show_view', 'present',
  'message_bot', 'message_remote_bot', 'post_to_group', 'group_relay', 'finalize_group', 'create_bot', 'create_group',
  'update_bot', 'update_group', 'delete_bot', 'delete_group', 'stop', 'stop_bot', 'stop_group', 'drop_queued',
  // A 👍 instead of a reply (qiao/group-ack.js) is no task.
  'ack',
])
// A message that never opened a turn is not a task.
const NEVER_STARTED_MS = 60_000
const ASK_SHOWN = 200
const ASK_TITLED = 400
export const CONTEXT_LINES = 6
const CONTEXT_LINE_MAX = 200
const CONTEXT_TASKS_KEPT = 200
const PART_SHOWN = 40
const DETAIL_SHOWN = 80
const TITLE_BUDGETS = [256, 2048]
const TITLE_SYSTEM = `You name a task for a task board. Read what the user asked and answer with a name for it of at most ${TITLE_MAX} characters, in the language the user wrote in: what is to be done and on what, as a short noun phrase ("发版 0.1.55", "优惠券二期方案", "11 月用户反馈整理"). Name the task; do not repeat or cut short the user's sentence, and leave out words like "帮我", "请", "一下", "please". One line, no quotes, no punctuation at the end, nothing else. When earlier lines of the chat come with the request, they are only there to show what it refers to: a request like "继续" or "按刚才说的做" is named by the work it goes on with. Name the request, not the earlier talk.`

const textOf = content => (Array.isArray(content) ? content : [])
  .filter(block => block?.type === 'text' && typeof block.text === 'string')
  .map(block => block.text)
  .join('\n')
  .trim()
const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()

/**
 * The first sentence of a report, for the board. Code blocks, tables and headings are skipped;
 * paired Markdown marks (**x**, __x__, `x`, ~~x~~) are dropped but an underscore inside a word
 * stays (`竞品_价格_v2.xlsx`). A sentence ends at 。！？!? or at a full stop before a space and a
 * capital or the end; one shorter than SENTENCE_MIN characters (「好的！」) runs on into the next,
 * across lines too. Cut at RESULT_SHOWN.
 */
export function firstSentence(text) {
  const lines = []
  let fenced = false
  for (const raw of String(text ?? '').split('\n')) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced
      continue
    }
    if (fenced || /^\s*#{1,6}\s/.test(raw) || /^\s*\|/.test(raw)) continue
    const line = raw
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s*(?:[-*+]\s+|>\s*|\d+[.)]\s+)/, '')
      .replace(/(\*\*|__|~~)(\S(?:.*?\S)?)\1/g, '$2')
      .replace(/(^|[^\w*])\*(\S(?:[^*]*?\S)?)\*(?!\w)/g, '$1$2')
      .replace(/`([^`]+)`/g, '$1')
      .trim()
    if (line !== '' && !/^[-=*_ ]+$/.test(line)) lines.push(line)
  }
  const ends = /[。！？!?](?:["'”’」』）)]*)|\.(?=\s+[A-Z\u4e00-\u9fff]|\s*$)/g
  let out = ''
  for (const line of lines) {
    let from = 0
    for (const match of line.matchAll(ends)) {
      const end = match.index + match[0].length
      out += line.slice(from, end)
      from = end
      if ([...out.trim()].length >= SENTENCE_MIN) break
    }
    if ([...out.trim()].length >= SENTENCE_MIN) break
    out += line.slice(from)
    if ([...out.trim()].length >= SENTENCE_MIN) break
    out += ' '
  }
  const chars = [...out.trim()]
  return chars.length > RESULT_SHOWN ? `${chars.slice(0, RESULT_SHOWN - 1).join('')}…` : chars.join('')
}

/** What the model reads to name a task: the request, after the lines of the chat before it when there are any. */
export function titleRequest(said, context = []) {
  const ask = headOf(said, ASK_TITLED)
  if (context.length === 0) return ask
  return `[Earlier in this chat, oldest first, only to show what the request refers to]\n${context.map(line => `${line.who}: ${line.text}`).join('\n')}\n\n[The request to name]\n${ask}`
}

/**
 * Markdown as one plain line, for a title: the heading / list / quote marks at the start of a line (a list number
 * is one or two digits, so「2024.」stays), paired emphasis and code marks (**x** *x* __x__ _x_ ~~x~~ `x`; a lone
 * one inside a word or number — user_id, 3*4, ~/ — stays), a link's address ([text](url) → text), and runs of
 * whitespace go. The user's words often
 * start with「# 标题」and a model may answer with one; the phone showed「# 怎样读懂……」as a task's name
 * (2026-12-03). The Bot page strips titles the same way when it shows them (client.js plainTitle).
 */
export function plainTitle(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => line.replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+|\d{1,2}[.)]\s+)?/, ''))
    .join(' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/~~(?=\S)([^~]+?)(?<=\S)~~/g, '$1')
    .replace(/(^|[^\w*])(\*\*|\*)(?=\S)([^*]+?)(?<=\S)\2(?![\w*])/g, '$1$3')
    .replace(/(^|[^\w_])(__|_)(?=\S)([^_]+?)(?<=\S)\2(?=$|[\s,，。！？!?;；:：)）\]」』])/g, '$1$3')
    .replace(/\s+/g, ' ')
    .trim()
}

/** What a model answered, as a title: one line, no quotes, no Markdown marks, at most TITLE_MAX characters; '' when it is none. */
export function titleFrom(reply) {
  const line = plainTitle(String(reply ?? '').split('\n').map(part => part.trim()).find(part => part !== '') ?? '')
  const bare = line.replace(/^(?:title|name|标题|名称|任务名称)\s*[:：]\s*/i, '').replace(/^["'“”‘’「『《【]+|["'“”‘’」』》】。.!！,，;；:：]+$/g, '').trim()
  return [...bare].slice(0, TITLE_MAX).join('')
}

export function install(rt) {
  const { ctx, state } = rt
  const works = () => (state.works ??= {})
  const save = () => void rt.save().catch(() => {})
  const nameOf = id => rt.botOf(id)?.name
  const liveSoon = () => rt.qiaoLive?.()
  // Tests shorten it.
  const AFTER_MS = rt.config?.boardAfterMs ?? BOARD_AFTER_MS
  const later = (ms) => {
    const timer = setTimeout(liveSoon, ms)
    timer.unref?.()
  }

  // Work in a Bot's own chat that the user or a schedule opened, by Session.
  /** @type {Map<string, {id:string, kind:'solo'|'schedule', sessionId:string, botId:string, ask:string, at:number, started:boolean, root?:string, title?:string}>} */
  const solos = new Map()
  // Work going on in a group that no open request posted there, by group.
  /** @type {Map<string, {id:string, roomId:string, ask:string, at:number, members:Set<string>, title?:string}>} */
  const groups = new Map()
  // The last lines of each Bot's own chat, and of those the ones before the user's latest
  // message there: what a request is read with when it is named.
  const heard = new Map()
  const before = new Map()
  // The lines before a request (a root of flow.js), by its id.
  const rootContext = new Map()
  const hear = (sessionId, who, text) => {
    const line = flat(text)
    if (line === '') return
    heard.set(sessionId, [...(heard.get(sessionId) ?? []), { who, text: headOf(line, CONTEXT_LINE_MAX) }].slice(-CONTEXT_LINES))
  }
  // Tasks whose title was asked for; a failed call is not made again.
  const titled = new Set()
  // A tool call that does something: the task shows without waiting for the threshold.
  const acts = event => (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') && typeof event.data?.name === 'string' && event.data.name !== '' && !LOOKUP_TOOLS.has(event.data.name)
  const shows = (entry, now) => entry.acted === true || now - entry.at >= AFTER_MS
  // For qiao/steps.js: the task a Bot's own chat or a group works on now, shown yet or not.
  rt.qiaoBoardSoloOf = sessionId => solos.get(sessionId)
  rt.qiaoBoardGroupOf = roomId => groups.get(roomId)?.id
  rt.qiaoBoardHolds = id => [...solos.values(), ...groups.values()].some(entry => entry.id === id)

  const running = sessionId => rt.live?.get(sessionId)?.turn !== undefined || rt.qiaoHasJobs?.(sessionId) === true
  const seatOf = (roomId, botId) => rt.roomOf?.(roomId)?.sessions?.[botId]
  const sessionOf = member => (member.roomId !== undefined ? seatOf(member.roomId, member.botId) : member.botId !== undefined ? rt.chatOf(member.botId) : undefined)
  const isRoot = id => works()[id]?.root === true
  // The groups an open request posted work to.
  const posted = () => new Set(Object.values(works()).filter(work => work.root === true).flatMap(work => (work.groups ?? []).map(group => group.roomId)))

  function keepDone(entry) {
    nameless(entry)
    // Its record for the usage insights (qiao/insights.js, Bot spec §39.15): counts only.
    rt.qiaoInsightsTask?.({ id: entry.id, kind: entry.kind, origin: entry.origin?.roomId !== undefined ? rt.qiaoOriginOf?.(entry.origin.roomId) : rt.qiaoOriginOf?.(rt.chatOf?.(entry.origin?.botId)), at: entry.at, closedAt: entry.closedAt, stopped: entry.stopped === true })
    const now = Date.now()
    const done = [entry, ...(state.qiaoBoardDone ?? [])]
    state.qiaoBoardDone = done.filter(other => now - other.closedAt <= BOARD_DONE_MS).slice(0, BOARD_DONE_KEPT)
    save()
  }

  // ---------------------------------------------------------------------------
  // What a finished task came to (2026-11-25): the first sentence of its report, the files the
  // user got with it, and where the report is, so the board shows the outcome without opening
  // the chat. Heard as it happens; after a restart a task still open has only what came since.
  //
  // The report is a turn, known by its number: a solo task's last turn; for a request the turn
  // of its chat that ended as it closed (flow.js passes it), or, when group work ended and
  // closed it, the turn that the group's 「done」 note (qiao/group-work.js) opens in that chat,
  // filled in when that turn ends. Anything else is not taken for the report (review
  // 2026-11-25: the next turn may answer something else the user asked). Only that turn's
  // words count (a hidden turn answering another Bot, or something else said in between, is not
  // the report), and only files given in it, or in the task's own turns, or by members in its
  // groups while it ran; never what the same Bots did for something else meanwhile.

  // Each Session's recent turns: when they ran and the last words of each.
  /** @type {Map<string, {current?:number, last?:number, turns:Map<number, {text:string, startAt:number, endAt?:number}>}>} */
  const sessionTurns = new Map()
  // dsh 0.3 writes turn/start before the message that opened the turn: work written then has begun already
  // (left as not started, it was let go of a minute later, and could no longer be stopped or handed on).
  const liveTurn = (sessionId) => {
    const turn = sessionTurns.get(sessionId)?.current
    return turn === undefined ? { started: false } : { started: true, firstTurn: turn }
  }
  const turnsOf = (sessionId) => {
    let entry = sessionTurns.get(sessionId)
    if (entry === undefined) {
      entry = { turns: new Map() }
      sessionTurns.set(sessionId, entry)
      if (sessionTurns.size > HEARD_SESSIONS) sessionTurns.delete(sessionTurns.keys().next().value)
    }
    return entry
  }
  // Files presented lately, newest last, with the turn they were given in.
  /** @type {{sessionId:string, turn?:number, at:number, files:{path:string, name:string, sessionId:string}[]}[]} */
  const presentedLog = []
  // Requests that group work closed before their report, by the Session the report comes in:
  // each waits for the note that its group is done.
  /** @type {Map<string, {id:string, rooms:string[], until:number}[]>} */
  const awaiting = new Map()
  // The request a 「done」 note just came in for, by Session: the turn that note opens is its report.
  /** @type {Map<string, string>} */
  const noted = new Map()
  const turnText = (sessionId, turn) => (turn === undefined ? '' : firstSentence(sessionTurns.get(sessionId)?.turns.get(turn)?.text ?? ''))
  const filesOf = (pick) => {
    const seen = new Set()
    const files = []
    for (const entry of presentedLog) {
      if (!pick(entry)) continue
      for (const file of entry.files) {
        if (seen.has(file.path)) continue
        seen.add(file.path)
        files.push({ path: file.path, name: file.name, sessionId: file.sessionId, ...(typeof file.size === 'number' ? { size: file.size } : {}) })
      }
    }
    return files.slice(-FILES_KEPT)
  }
  const turnFiles = (sessionId, from, to) => (to === undefined ? [] : filesOf(entry => entry.sessionId === sessionId && entry.turn !== undefined && entry.turn >= (from ?? to) && entry.turn <= to))
  const seatFiles = (seats, since, until) => {
    const wanted = new Set(seats.filter(Boolean))
    return filesOf(entry => wanted.has(entry.sessionId) && entry.at >= since && entry.at <= until)
  }
  // The newest FILES_KEPT, as filesOf keeps: what is handed over last is often the final one.
  const withSize = (file) => {
    try {
      const stat = statSync(file.path, { throwIfNoEntry: false })
      return stat?.isFile() ? { ...file, size: stat.size } : file
    } catch {
      return file
    }
  }
  const mergeFiles = (a = [], b = []) => {
    const seen = new Set(b.map(file => file.path))
    return [...a.filter(file => !seen.has(file.path)), ...b].slice(-FILES_KEPT)
  }
  const outcome = ({ result, files, report }) => ({ ...(result ? { result } : {}), ...(files.length > 0 ? { files } : {}), report })
  const doneEntries = () => [...(state.qiaoDone ?? []), ...(state.qiaoBoardDone ?? [])]
  // What a group task came to: what its lead (the group's admin) last wrote there since it
  // began; else the last line with some substance, so a member's 「收到，辛苦了！」 after the
  // result is not taken for it.
  const groupSaid = (roomId, sinceSeq) => {
    const room = rt.roomOf?.(roomId)
    const lines = (room?.log ?? []).filter(entry => entry.botId !== undefined && entry.kind === undefined && (entry.seq ?? 0) > sinceSeq && flat(entry.text) !== '')
    const line = lines.filter(entry => entry.botId === room?.admin).at(-1) ?? lines.filter(entry => [...flat(entry.text)].length >= GROUP_RESULT_MIN).at(-1) ?? lines.at(-1)
    return line === undefined ? '' : firstSentence(line.text)
  }
  // A request (flow.js) closing. `turn`: the turn of its chat that ended as it closed.
  // `sessionId`: the chat that turn ran in (a chat cut into a new Session goes on under a new id).
  rt.qiaoBoardClosing = (entry, root, turn, turnSession) => {
    nameless(entry)
    if (entry.stopped === true) return
    const now = Date.now()
    const sessionId = turn !== undefined && turnSession !== undefined ? turnSession : root.session
    const seats = (root.groups ?? []).flatMap(group => Object.values(rt.roomOf?.(group.roomId)?.sessions ?? {}))
    Object.assign(entry, outcome({
      result: turnText(sessionId, turn),
      files: mergeFiles(root.previous?.files, mergeFiles(seatFiles(seats, root.at, now), turnFiles(sessionId, turn, turn))),
      report: { botId: root.to, ...(sessionId ? { sessionId } : {}), ...(turn !== undefined ? { turn } : {}) },
    }))
    if (turn === undefined && sessionId !== undefined && (root.groups?.length ?? 0) > 0) {
      awaiting.set(sessionId, [...(awaiting.get(sessionId) ?? []).filter(other => other.until > now), { id: entry.id, rooms: root.groups.map(group => group.roomId), until: now + REPORT_WAIT_MS }])
    }
  }
  // A 「done」 note from a group came into a chat: the request that waits for that group.
  const noteCame = (sessionId, roomId) => {
    const list = (awaiting.get(sessionId) ?? []).filter(other => other.until > Date.now())
    const at = list.findIndex(other => other.rooms.includes(roomId))
    if (at < 0) {
      if (list.length === 0) awaiting.delete(sessionId)
      else awaiting.set(sessionId, list)
      return
    }
    noted.set(sessionId, list[at].id)
    list.splice(at, 1)
    if (list.length === 0) awaiting.delete(sessionId)
    else awaiting.set(sessionId, list)
  }
  // The turn that note opened ended: it is that request's report.
  const reportCame = (sessionId, id, turn) => {
    const entry = doneEntries().find(other => other.id === id)
    if (entry === undefined || entry.stopped === true) return
    const result = turnText(sessionId, turn)
    if (result) entry.result = result
    const files = mergeFiles(entry.files, turnFiles(sessionId, turn, turn))
    if (files.length > 0) entry.files = files
    entry.report = { ...(entry.report ?? {}), sessionId, turn }
    save()
    liveSoon()
  }
  // A request closed before its report turn ran (a sweep between the last answer and that turn):
  // flow.js tells when the turn ends, and its number is sure.
  rt.qiaoBoardReport = (id, sessionId, turn) => {
    const entry = doneEntries().find(other => other.id === id)
    if (entry === undefined || entry.report?.turn !== undefined) return
    reportCame(sessionId, id, turn)
  }
  // A finished task with neither a title nor the user's words gets the first step's ask
  // (qiao/steps.js) now, while its steps are still kept; the board shows it without steps later.
  const nameless = (entry) => {
    if (entry.title || flat(entry.ask) !== '') return
    const ask = rt.qiaoFirstStepAsk?.(entry.id)
    if (ask) entry.ask = ask
  }
  // Files the host hands over itself after a turn ends (qiao/turn-files.js, a moment later):
  // they join the finished task whose report was that turn.
  const lateFiles = (sessionId, turn, files) => {
    let changed = false
    for (const entry of doneEntries()) {
      if (entry.stopped === true || entry.report?.sessionId !== sessionId || entry.report?.turn !== turn) continue
      const merged = mergeFiles(entry.files, files)
      if (merged.length === (entry.files?.length ?? 0)) continue
      entry.files = merged
      changed = true
    }
    if (changed) {
      save()
      liveSoon()
    }
  }
  // Files a finished task lists may be opened from the board (qiao/attachments.js serves only
  // what a Session presented, noted as its chat is read).
  rt.qiaoBoardFile = (sessionId, path) => [...(state.qiaoBoardDone ?? []), ...(state.qiaoDone ?? [])]
    .some(entry => (entry.files ?? []).some(file => file.sessionId === sessionId && file.path === path))

  // ---------------------------------------------------------------------------
  // Work in a Bot's own chat.

  function settleSolo(sessionId, now = Date.now()) {
    const entry = solos.get(sessionId)
    if (entry === undefined) return
    if (!entry.started) {
      if (now - entry.at > NEVER_STARTED_MS) solos.delete(sessionId)
      return
    }
    if (running(sessionId)) return
    solos.delete(sessionId)
    // A request took it over (flow.js), or it was over before it would have shown.
    if (entry.root !== undefined || !shows(entry, now) || rt.botOf(entry.botId) === undefined) return
    keepDone({ id: entry.id, kind: entry.kind, ...(entry.title ? { title: entry.title } : {}), ...(entry.stopped ? { stopped: true } : {}), ask: entry.ask, origin: { botId: entry.botId }, at: entry.at, closedAt: now, members: [{ botId: entry.botId, name: nameOf(entry.botId) }],
      ...(entry.stopped ? {} : (() => {
        const turn = sessionTurns.get(sessionId)?.last
        return outcome({ result: turnText(sessionId, turn), files: turnFiles(sessionId, entry.firstTurn, turn), report: { botId: entry.botId, sessionId, ...(turn !== undefined ? { turn } : {}) } })
      })()) })
    liveSoon()
  }

  function settleGroup(roomId, now = Date.now()) {
    const entry = groups.get(roomId)
    if (entry === undefined) return
    const room = rt.roomOf?.(roomId)
    const busy = room !== undefined && ((rt.roomWorkView?.()?.[roomId]?.length ?? 0) > 0 || rt.roomBusy?.(roomId) === true)
    if (busy) return
    // Work handed out there that is not at an end yet (qiao/rows.js): the task goes on.
    if ((rt.qiaoRowsOf?.(entry.id) ?? []).some(step => !isRowEnd(step.row))) return
    groups.delete(roomId)
    if (room === undefined || !shows(entry, now)) return
    keepDone({ id: entry.id, kind: 'group', ...(entry.title ? { title: entry.title } : {}), ...(entry.stopped ? { stopped: true } : {}), ask: entry.ask, origin: { roomId }, at: entry.at, closedAt: now, members: [...entry.members].filter(id => rt.botOf(id) !== undefined).map(id => ({ botId: id, name: nameOf(id) })),
      ...(entry.stopped ? {} : outcome({ result: groupSaid(roomId, entry.seq ?? 0), files: seatFiles(Object.values(room.sessions ?? {}), entry.at, now), report: { roomId } })) })
    liveSoon()
  }

  // What the user last wrote in a group, as its log keeps it.
  // What was said in the group before that line, for the title.
  const linesBefore = (room) => {
    const log = (room?.log ?? []).filter(entry => entry.kind === undefined && flat(entry.text) !== '')
    const at = log.findLastIndex(entry => entry.botId === undefined)
    return at <= 0 ? [] : log.slice(Math.max(0, at - CONTEXT_LINES), at).map(entry => ({ who: entry.who ?? 'User', text: headOf(flat(entry.text), CONTEXT_LINE_MAX) }))
  }
  const lastUserLine = (room) => {
    const line = (room?.log ?? []).filter(entry => entry.kind === undefined && entry.botId === undefined).at(-1)
    return line === undefined ? '' : headOf(flat(line.text), ASK_SHOWN)
  }

  // The task of work going on in a group no open request posted to: made when a member first
  // works there, or when a call there hands a member work (qiao/steps.js opens its row on it).
  function groupTask(roomId, botId) {
    const known = groups.get(roomId)
    if (known !== undefined) return known.id
    if (posted().has(roomId)) return undefined
    const room = rt.roomOf?.(roomId)
    if (room === undefined) return undefined
    const entry = { id: `qiao-group-${randomUUID()}`, roomId, ask: lastUserLine(room), context: linesBefore(room), at: Date.now(), seq: room?.seq ?? 0, members: new Set(botId === undefined ? [] : [botId]) }
    groups.set(roomId, entry)
    later(AFTER_MS + 100)
    return entry.id
  }
  rt.qiaoBoardGroupTask = roomId => groupTask(roomId)
  // A row there came to an end: the group's task may be over now.
  rt.qiaoBoardRowChanged = (step) => {
    if (step?.roomId !== undefined && isRowEnd(step.row)) queueMicrotask(() => settleGroup(step.roomId))
  }

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    if (event.type === 'turn/start' && typeof event.data?.turn === 'number') {
      // Kept by use, not by when first heard: the Main Bot's chat is the busiest and oldest.
      const own = turnsOf(id)
      sessionTurns.delete(id)
      sessionTurns.set(id, own)
      own.current = event.data.turn
      own.turns.set(event.data.turn, { text: '', startAt: Date.now() })
      for (const old of [...own.turns.keys()].slice(0, -TURNS_KEPT)) own.turns.delete(old)
    } else if (event.type === 'assistant/message') {
      const text = textOf(event.data?.message?.content)
      const turn = sessionTurns.get(id)?.current
      const said = turn === undefined ? undefined : sessionTurns.get(id).turns.get(turn)
      if (said !== undefined && text !== '') said.text = text.slice(0, SAID_KEPT)
    } else if (event.type === 'turn/end') {
      const own = sessionTurns.get(id)
      const turn = typeof event.data?.turn === 'number' ? event.data.turn : own?.current
      if (own !== undefined && turn !== undefined) {
        own.last = turn
        if (own.current === turn) own.current = undefined
        const said = own.turns.get(turn)
        if (said !== undefined) said.endAt = Date.now()
      }
      const waiting = noted.get(id)
      if (turn !== undefined && waiting !== undefined) {
        noted.delete(id)
        reportCame(id, waiting, turn)
      }
    } else if (event.type === 'user/message' && event.data?.source?.role === 'progress' && ['done', 'done-read'].includes(event.data.source.note) && typeof event.data.source.roomId === 'string') {
      noteCame(id, event.data.source.roomId)
    } else if (event.type === 'deliverables/presented') {
      // With each file's size as it was handed over (the phone's done list shows it; user 2026-12-04).
      const files = presentedFiles(event, id).map(withSize)
      if (files.length > 0) {
        const turn = typeof event.data?.turn === 'number' ? event.data.turn : sessionTurns.get(id)?.current
        presentedLog.push({ sessionId: id, ...(turn !== undefined ? { turn } : {}), at: Date.now(), files })
        if (presentedLog.length > PRESENTED_KEPT) presentedLog.splice(0, presentedLog.length - PRESENTED_KEPT)
        if (turn !== undefined && sessionTurns.get(id)?.current !== turn) lateFiles(id, turn, files)
      }
    }
    if (rt.chatOwners?.has(id)) {
      if (event.type === 'assistant/message') hear(id, nameOf(rt.chatOwners.get(id)) ?? 'Bot', textOf(event.data?.message?.content))
      if (event.type === 'user/message' && (event.data?.source?.kind === 'user' || event.data?.source?.kind === 'schedule')) {
        const text = textOf(event.data.content)
        const kind = event.data.source.kind === 'schedule' ? 'schedule' : 'solo'
        if (text === '' || (kind === 'schedule' && scheduleNotice(text))) return
        if (kind === 'solo') {
          before.set(id, heard.get(id) ?? [])
          hear(id, 'User', text)
        }
        settleSolo(id)
        // Written into work that still runs: the same task goes on.
        if (solos.get(id)?.started === true) return
        solos.set(id, { id: `qiao-${kind}-${randomUUID()}`, kind, sessionId: id, botId: rt.chatOwners.get(id), ask: headOf(flat(text), ASK_SHOWN), at: Date.now(), ...liveTurn(id), ...(kind === 'solo' ? { context: before.get(id) ?? [] } : {}) })
        later(AFTER_MS + 100)
      } else if (event.type === 'turn/start') {
        const entry = solos.get(id)
        if (entry !== undefined && entry.started !== true) {
          entry.started = true
          if (typeof event.data?.turn === 'number') entry.firstTurn = event.data.turn
        }
      } else if (event.type === 'turn/end') {
        // The Session's turn is still listed while its end is heard.
        queueMicrotask(() => settleSolo(id))
      } else if (acts(event)) {
        const entry = solos.get(id)
        if (entry !== undefined && entry.started && entry.acted !== true) {
          entry.acted = true
          liveSoon()
        }
      }
      return
    }
    const seat = rt.groupOwners?.get(id)
    if (seat === undefined) return
    if (event.type === 'turn/start') {
      const entry = groups.get(seat.roomId)
      if (entry !== undefined) entry.members.add(seat.botId)
      else groupTask(seat.roomId, seat.botId)
    } else if (event.type === 'turn/end') {
      queueMicrotask(() => settleGroup(seat.roomId))
    } else if (acts(event)) {
      const entry = groups.get(seat.roomId)
      if (entry !== undefined && entry.acted !== true) {
        entry.acted = true
        liveSoon()
      }
    }
  })

  // The turn handed work on: the request (flow.js) is the task from here.
  const rootWork = rt.qiaoRootWork
  if (typeof rootWork === 'function') {
    rt.qiaoRootWork = (exec) => {
      const id = rootWork(exec)
      const entry = solos.get(exec?.agent?.id)
      if (id !== undefined && !rootContext.has(id)) {
        rootContext.set(id, before.get(exec?.agent?.id) ?? [])
        if (rootContext.size > CONTEXT_TASKS_KEPT) rootContext.delete(rootContext.keys().next().value)
      }
      if (id !== undefined && entry !== undefined && entry.root === undefined) {
        entry.root = id
        if (entry.title !== undefined && works()[id] !== undefined && works()[id].title === undefined) works()[id].title = entry.title
        if (entry.kind === 'schedule' && works()[id] !== undefined) works()[id].schedule = true
      }
      return id
    }
  }

  // ---------------------------------------------------------------------------
  // Titles.

  // The task's title goes where the task is kept by now: open, or among the finished.
  function setTitle(id, title) {
    const holder = works()[id] ?? [...solos.values(), ...groups.values()].find(entry => entry.id === id)
      ?? (state.qiaoDone ?? []).find(entry => entry.id === id) ?? (state.qiaoBoardDone ?? []).find(entry => entry.id === id)
    if (holder === undefined || holder.title !== undefined) return
    holder.title = title
    const root = [...solos.values()].find(entry => entry.id === id)?.root
    if (root !== undefined && works()[root] !== undefined && works()[root].title === undefined) works()[root].title = title
    save()
    liveSoon()
  }

  async function scheduleTitle(sessionId, ask) {
    const tasks = await rt.qiaoScheduleList?.().catch(() => []) ?? []
    const same = tasks.find(task => task.sessionId === sessionId && task.title !== '' && headOf(flat(task.prompt), ASK_SHOWN) === ask)
    return same === undefined ? '' : [...plainTitle(flat(same.title))].slice(0, TITLE_MAX).join('')
  }

  // A task whose title call failed or came back empty is asked once more a little later
  // (2026-11-23: some tasks stayed without a name). One with nothing to name it from is
  // not marked as asked, so the steps can name it later (qiao/steps.js).
  const retried = new Set()
  function wantTitle({ id, ask, botId, sessionId, schedule = false, context = [] }) {
    const said = flat(ask)
    if (said === '' || titled.has(id)) return
    titled.add(id)
    if (titled.size > 500) titled.delete(titled.values().next().value)
    const again = (why) => {
      rt.warn('ds-bot: no title for task %s: %s', id, why)
      if (retried.has(id)) return
      retried.add(id)
      if (retried.size > 500) retried.delete(retried.values().next().value)
      const timer = setTimeout(() => {
        titled.delete(id)
        liveSoon()
      }, rt.config?.boardTitleRetryMs ?? TITLE_RETRY_MS)
      timer.unref?.()
    }
    void (async () => {
      if (schedule) {
        const own = await scheduleTitle(sessionId, said)
        if (own !== '') return setTitle(id, own)
      }
      const bot = rt.botOf(botId)
      if (bot === undefined || typeof rt.botShot !== 'function' || rt.config?.boardTitles === false) return
      const reply = await rt.botShot(bot, TITLE_SYSTEM, titleRequest(said, schedule ? [] : context), { sessionId: sessionId ?? rt.chatOf(botId), kind: 'title' }, TITLE_BUDGETS)
      const title = titleFrom(reply)
      if (title !== '') setTitle(id, title)
      else again('the model gave no name')
    })().catch(error => again(error?.message ?? error))
  }
  rt.qiaoBoardWantTitle = wantTitle

  // ---------------------------------------------------------------------------
  // The view.

  // The head of the message that handed the work on.
  const partOf = (workId) => {
    const text = (state.exchanges ?? []).find(entry => entry.id === workId)?.text
    return typeof text === 'string' ? headOf(flat(text), PART_SHOWN) : undefined
  }

  // What a Bot's turn does now, in the place the member row stands for.
  const doingOf = (member, bots, rooms) => {
    const work = member.roomId !== undefined ? (rooms[member.roomId] ?? []).find(item => item.botId === member.botId) : bots[member.botId]?.roomId === undefined ? bots[member.botId] : undefined
    const text = work?.note ?? work?.said ?? work?.target
    return typeof text === 'string' && text !== '' ? headOf(flat(text), DETAIL_SHOWN) : undefined
  }

  // A card that waits for the user in the member's Session.
  const waitOf = (sessionId, approvals) => {
    if (sessionId === undefined) return undefined
    const approval = approvals.find(entry => entry.sessionId === sessionId)
    if (approval !== undefined) return { kind: 'approval', detail: headOf(flat(approval.display?.zh ?? approval.reason ?? approval.tool), DETAIL_SHOWN) }
    const question = state.questions?.[sessionId]
    if (question !== undefined) return { kind: 'question', detail: headOf(flat(question.question ?? ''), DETAIL_SHOWN) }
    return undefined
  }

  function finish(member, { bots, rooms, approvals }) {
    if (member.botId === undefined) return member
    const sessionId = sessionOf(member)
    const wait = member.state === 'done' ? undefined : waitOf(sessionId, approvals)
    const jobs = sessionId === undefined ? 0 : rt.qiaoWorkJobs?.(sessionId)?.length ?? 0
    const doing = member.state === 'working' || member.state === 'background' ? doingOf(member, bots, rooms) : undefined
    return {
      ...member,
      name: member.name ?? nameOf(member.botId) ?? '',
      ...(wait ? { state: 'waiting-user', ...(wait.detail ? { detail: wait.detail } : {}) } : {}),
      ...(doing && !wait ? { doing } : {}),
      ...(jobs > 0 ? { jobs } : {}),
    }
  }

  // The members at work in a group, as rows.
  const roomRows = (roomId, rooms) => (rooms[roomId] ?? []).filter(item => rt.botOf(item.botId) !== undefined).map(item => ({
    botId: item.botId, roomId, state: item.background === true ? 'background' : 'working', since: item.since, ...(item.quietMin ? { quietMin: item.quietMin } : {}),
  }))

  function requestItem(task, context) {
    const root = works()[task.id]
    const turn = rt.live?.get(root?.session ?? rt.chatOf(task.botId))?.turn !== undefined
    const lead = { botId: task.botId, lead: true, state: root?.waitingForUser ? 'waiting-user' : turn ? 'working' : 'waiting', ...(root?.waitingForUser ? { detail: root.waitingForUser } : {}), since: task.at }
    const members = []
    const rowOf = botId => members.find(member => member.botId === botId)
    for (const child of task.children) {
      if (child.id !== undefined) {
        // Work handed to a Bot, here or on another computer.
        const part = partOf(child.id)
        members.push({ ...(rt.botOf(child.botId) ? { botId: child.botId } : {}), name: child.name, state: child.state, since: child.since, ...(part ? { part } : {}), ...(child.after ? { after: child.after } : {}), ...(child.roomId ? { roomId: child.roomId } : {}) })
      } else if (child.roomId !== undefined) {
        const rows = roomRows(child.roomId, context.rooms)
        if (rows.length === 0) {
          members.push({ group: true, roomId: child.roomId, name: child.name ?? '', state: child.state, since: child.since, ...(child.detail ? { detail: child.detail } : {}) })
          continue
        }
        for (const row of rows) {
          if (row.botId === lead.botId) Object.assign(lead, { state: row.state, roomId: row.roomId })
          else if (rowOf(row.botId) === undefined) members.push(row)
        }
      }
    }
    // Who handed its part back, unless it is at work on the request again.
    for (const result of [...(root?.results ?? [])].reverse()) {
      const bot = rt.findBot?.(result.name)
      if (members.some(member => (bot !== undefined ? member.botId === bot.id : member.name === result.name))) continue
      const part = partOf(result.id)
      members.push({ ...(bot ? { botId: bot.id } : {}), name: result.name, state: 'done', ...(part ? { part } : {}) })
    }
    return {
      id: task.id, kind: 'request', ...(root?.title ? { title: root.title } : {}), ask: task.ask, origin: { botId: task.botId, ...(root?.schedule === true ? { schedule: true } : {}) }, at: task.at,
      members: [lead, ...members].map(member => finish(member, context)),
    }
  }

  const doneItem = entry => ({
    id: entry.id, kind: entry.kind ?? 'request', ...(entry.title ? { title: entry.title } : {}), ...(entry.stopped === true ? { stopped: true } : {}), ask: entry.ask ?? '', origin: entry.origin ?? { botId: entry.botId }, at: entry.at, done: true, closedAt: entry.closedAt,
    ...(entry.stopped !== true && entry.result ? { result: entry.result } : {}), ...(entry.stopped !== true && entry.files?.length ? { files: entry.files } : {}), ...(entry.report ? { report: entry.report } : {}),
    // The task's acceptance verdict (Bot spec §39.8, qiao/acceptance.js), for the finished list.
    ...(entry.accept?.verdict ? { accept: { verdict: entry.accept.verdict, ...(Number.isFinite(entry.accept.rounds) ? { rounds: entry.accept.rounds } : {}), ...(Array.isArray(entry.accept.missing) && entry.accept.missing.length > 0 ? { missing: entry.accept.missing } : {}) } } : {}),
    members: entry.members ?? [
      ...[...new Set([nameOf(entry.botId), ...(entry.children ?? [])])].filter(Boolean).map(name => ({ ...(rt.findBot?.(name) ? { botId: rt.findBot(name).id } : {}), name, state: 'done' })),
      ...(entry.groups ?? []).filter(roomId => rt.roomOf?.(roomId) !== undefined).map(roomId => ({ group: true, roomId, name: rt.roomOf(roomId).name, state: 'done' })),
    ],
  })

  rt.qiaoBoardView = (now = Date.now()) => {
    for (const sessionId of [...solos.keys()]) settleSolo(sessionId, now)
    for (const roomId of [...groups.keys()]) settleGroup(roomId, now)
    const tasks = rt.qiaoTasksView?.() ?? []
    const context = { bots: rt.workView?.() ?? {}, rooms: rt.roomWorkView?.() ?? {}, approvals: rt.approvalsView?.() ?? [] }
    const items = []
    for (const task of tasks) {
      if (task.done === true) continue
      wantTitle({ id: task.id, ask: task.ask, botId: task.botId, sessionId: works()[task.id]?.session, schedule: works()[task.id]?.schedule === true, context: rootContext.get(task.id) })
      items.push(requestItem(task, context))
    }
    for (const entry of solos.values()) {
      if (!entry.started || entry.root !== undefined || !shows(entry, now) || rt.botOf(entry.botId) === undefined) continue
      wantTitle({ id: entry.id, ask: entry.ask, botId: entry.botId, sessionId: entry.sessionId, schedule: entry.kind === 'schedule', context: entry.context })
      const turn = rt.live?.get(entry.sessionId)?.turn !== undefined
      items.push({
        id: entry.id, kind: entry.kind, ...(entry.title ? { title: entry.title } : {}), ask: entry.ask, origin: { botId: entry.botId, ...(entry.kind === 'schedule' ? { schedule: true } : {}) }, at: entry.at,
        members: [finish({ botId: entry.botId, lead: true, state: turn ? 'working' : 'background', since: entry.at }, context)],
      })
    }
    const covered = posted()
    for (const entry of groups.values()) {
      const room = rt.roomOf?.(entry.roomId)
      if (room === undefined || covered.has(entry.roomId) || !shows(entry, now)) continue
      const rows = roomRows(entry.roomId, context.rooms)
      for (const row of rows) entry.members.add(row.botId)
      if (rows.length === 0) continue
      const lead = room.admin ?? rows[0].botId
      wantTitle({ id: entry.id, ask: entry.ask !== '' ? entry.ask : room.name, botId: lead, sessionId: seatOf(entry.roomId, lead), context: entry.context })
      items.push({ id: entry.id, kind: 'group', ...(entry.title ? { title: entry.title } : {}), ask: entry.ask, origin: { roomId: entry.roomId }, at: entry.at, members: rows.map(row => finish(row, context)) })
    }
    const finished = finishedSince(now, LIVE_DONE_MS).slice(0, LIVE_DONE_KEPT).map(doneItem)
    return [...items.sort((a, b) => b.at - a.at), ...finished]
  }
  // Finished tasks, newest first: requests (flow.js) and the board's own.
  const finishedSince = (now, ms) => [...(state.qiaoDone ?? []), ...(state.qiaoBoardDone ?? [])]
    .filter(entry => now - entry.closedAt <= ms)
    .sort((a, b) => b.closedAt - a.closedAt)
  // The whole list of finished tasks (BOARD_DONE_MS), for the task board page when it opens:
  // the live view (sent to every page and phone on each change) keeps only the last day and a half.
  rt.qiaoBoardDoneView = (now = Date.now()) => finishedSince(now, BOARD_DONE_MS).slice(0, BOARD_DONE_KEPT).map(doneItem)

  // ---------------------------------------------------------------------------
  // Stopping one task.

  const tell = async (botId, text) => {
    const agent = await rt.resolveAgent(rt.chatOf(botId)).catch(() => undefined)
    agent?.inject(createUserMessage({ content: [{ type: 'text', text }], source: { kind: BOARD_STOPPED_KIND, form: 'snapshot', sections: [{ name: BOARD_STOPPED_KIND, text }] } }))
  }

  rt.qiaoStopTask = async (id, reason = '', { keepChat = false } = {}) => {
    await rt.load()
    const readOnly = rt.readOnly?.()
    if (readOnly !== undefined) throw Object.assign(new Error(`Nothing can be stopped now: ${readOnly}`), { code: 'bot/read-only' })
    const began = Date.now()
    const stopped = new Set()
    const stopSession = async (sessionId) => {
      if (sessionId === undefined || !(rt.qiaoBusy?.(sessionId) ?? rt.live?.get(sessionId)?.turn !== undefined)) return
      if (typeof rt.qiaoStopSession === 'function') await rt.qiaoStopSession(sessionId)
      else (await rt.resolveAgent(sessionId)).cancel({ kind: 'hook', reason: 'ds-bot/stopped' })
      const name = nameOf(rt.selfOf?.(sessionId))
      if (name !== undefined) stopped.add(name)
    }
    const stopRoom = async (roomId) => {
      const room = rt.roomOf?.(roomId)
      if (room === undefined) return
      for (const item of rt.roomWorkView?.()?.[roomId] ?? []) await stopSession(seatOf(roomId, item.botId))
      if (await rt.stopRoomWork?.(roomId)) stopped.add(`"${room.name}"`)
    }
    let lead
    let what = ''
    if (isRoot(id)) {
      const root = works()[id]
      lead = root.to
      what = root.title ?? root.ask
      for (const [childId, work] of Object.entries(works())) {
        if (work.parent !== id) continue
        const result = await rt.qiaoDropWorkTree?.(childId, { stop: true, reason })
        for (const name of result?.stopped ?? []) stopped.add(name)
        if (works()[childId] !== undefined) rt.dropWork(childId)
      }
      for (const group of root.groups ?? []) await stopRoom(group.roomId)
      // Its own turn for the request, when one runs (keepChat: a turn not known to be for it is for other work).
      const entry = rt.live?.get(root.session)
      if (entry?.turn !== undefined && (rt.workOf?.(entry.info) === id || (!keepChat && rt.workOf?.(entry.info) === undefined))) await stopSession(root.session)
      rt.qiaoCloseStoppedRoot?.(id)
      // Among the finished it reads as stopped, not as done, and keeps no outcome (its files are
      // not served from the board either).
      const closed = (state.qiaoDone ?? []).find(entry => entry.id === id)
      if (closed !== undefined) {
        closed.stopped = true
        delete closed.result
        delete closed.files
      }
    } else {
      const solo = [...solos.values()].find(entry => entry.id === id)
      const group = [...groups.values()].find(entry => entry.id === id)
      if (solo === undefined && group === undefined) throw Object.assign(new Error('That task is over already'), { code: 'bot/stale' })
      if (solo !== undefined) {
        what = solo.title ?? solo.ask
        solo.stopped = true
        await stopSession(solo.sessionId)
        settleSolo(solo.sessionId)
      } else {
        lead = rt.roomOf?.(group.roomId)?.admin
        what = group.title ?? group.ask
        group.stopped = true
        await stopRoom(group.roomId)
        settleGroup(group.roomId)
      }
    }
    // The Bot that would report on it hears it, so it neither waits nor reports.
    if (lead !== undefined && rt.botOf(lead) !== undefined) {
      const jobs = rt.qiaoStoppedJobsText?.(began) ?? ''
      await tell(lead, `[Qiao] The user stopped one task on the task board: "${headOf(flat(what), 80)}". ${stopped.size > 0 ? `Stopped: ${[...stopped].join(', ')}. ` : ''}What was handed out for it is withdrawn and no answer comes; do not wait for it, hand it out again, or report on it.${jobs !== '' ? ` ${jobs}` : ''}`)
    }
    save()
    liveSoon()
    return { stopped: [...stopped] }
  }
}

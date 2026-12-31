// The work the user asks a Bot for, and work that waits for other work (Bot spec §21.3
// part 2).
//
// Upstream tracks work one Bot hands another (handoffs.js): what the recipient hands on
// hangs below it, and its answer goes up once all of that is back. Work the user asks for
// was not in that tree: every reply that came back opened a turn of the Main Bot that the
// user read, so the prompt had to tell it "while others still work on the same request,
// write nothing", and in the bot lab (2026-11-02) a Main Bot still wrote six long
// messages in six minutes and once said a Bot was done a minute before its reply came.
//
// - A root work: the first time a turn the user opened in a Bot's own chat hands work on
//   (message_bot, create_bot's task), that turn's request becomes a work of its own, whose
//   asker is the user. What the turn hands on hangs below it, so each reply comes back as
//   work for it. While anything else is still out, the turn a reply opens is not shown to
//   the user (qiao/turn-guide.js marks it, and its note says so); the turn the last reply
//   opens is, and it reports. The root closes once nothing is out after such a turn, and
//   stays a while in the list of finished requests.
// - `after` on message_bot: the message waits until the named Bot's work for the same
//   request comes back, and then goes with that answer attached. Work that builds on
//   other work (slides after the document, a review after the draft) no longer starts on a
//   draft that still changes; on 2026-11-01 the deck was redone for each change of the
//   proposal and 60% of the team's tokens went to rework.
// - A note to a sibling: a Bot doing work for a Main Bot that tells another Bot working on
//   the same request what to change does not send it; the note goes up with its answer,
//   and the Main Bot decides who changes what (bot lab 2026-11-02: a reviewer and the Main
//   Bot both sent a member new rates, and the figures went back and forth for ten minutes).
//   A question for a fact goes with `ask: true`.
// - The list of requests and who is on what (rt.qiaoTasksView), for the card on the Bot
//   page.
import { randomUUID } from 'node:crypto'
import { headOf } from '../src/host/text.js'
import { SOURCE_KIND, USER_SENDER } from '../src/host/constants.js'
import { scheduleNotice } from '../src/host/schedules.js'

export const ROOT_PREFIX = 'qiao-root-'
// Finished requests the card above the composer still shows.
export const DONE_KEPT = 12
export const DONE_MS = 6 * 60 * 60 * 1000
// Finished tasks the task board keeps (Bot spec §34, 2026-11-25: 「今天做完的」 was really the
// last 6 hours; the board now lists the last days, folded by day). Only their outcome is kept
// that long: the steps go once a task leaves the live view (qiao/steps.js).
export const BOARD_DONE_KEPT = 60
export const BOARD_DONE_MS = 7 * 24 * 60 * 60 * 1000
// What the live view (every page and phone, on each change) carries of them; the board page
// asks for the rest when it opens (api/bot board-done).
export const LIVE_DONE_KEPT = 20
export const LIVE_DONE_MS = 36 * 60 * 60 * 1000
// A request whose work went to a group is done once that work is (qiao/group-work.js);
// without that module, once the group has been quiet this long.
export const GROUP_QUIET_MS = 2 * 60 * 1000
const ASK_SHOWN = 60
const ASKS_KEPT = 1000
// The user's words a request keeps (Bot spec §39.10: everything the user says on it).
export const ASKS_MAX = 40

const textOf = content => (Array.isArray(content) ? content : [])
  .filter(block => block?.type === 'text' && typeof block.text === 'string')
  .map(block => block.text)
  .join('\n')
  .trim()

export function install(rt) {
  const { ctx, state } = rt
  const works = () => (state.works ??= {})
  const held = () => (state.qiaoHeld ??= {})
  const save = () => void rt.save().catch(() => {})
  const nameOf = id => rt.botOf(id)?.name

  const isRoot = id => typeof id === 'string' && id.startsWith(ROOT_PREFIX) && works()[id]?.root === true
  // The topmost work above `id`.
  const topOf = (id) => {
    const seen = new Set()
    let top = id
    while (works()[top]?.parent !== undefined && works()[works()[top].parent] !== undefined && !seen.has(top)) {
      seen.add(top)
      top = works()[top].parent
    }
    return top
  }

  // What the user last wrote in each Bot chat, for the root's line on the card.
  const said = new Map()
  // All the user wrote into each Bot chat's running turn, in order: a turn that read two messages at once (they waited
  // while the Bot was busy) works on both, and its request is both, not the later one only (preview 12-16: the report
  // note named the weather question for work the other message had asked for).
  const saidInTurn = new Map()
  // The root each user turn opened, by `${sessionId}#${turn}`.
  const roots = new Map()
  // When the user last wrote in each Bot chat (their own words, not a schedule's).
  const userAt = new Map()

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || !rt.chatOwners?.has(id)) return
    if (event.type === 'user/message' && (event.data?.source?.kind === 'user' || event.data?.source?.kind === 'schedule')) {
      const text = textOf(event.data.content)
      // Not DSH's notice that a task was changed elsewhere: nobody asked for anything.
      if (text !== '' && !(event.data.source.kind === 'schedule' && scheduleNotice(text))) {
        said.set(id, text)
        if (saidInTurn.has(id)) saidInTurn.set(id, [...saidInTurn.get(id), text].slice(-ASKS_MAX))
      }
      if (event.data.source.kind === 'user') userAt.set(id, event.time ?? Date.now())
    } else if (event.type === 'turn/start') {
      saidInTurn.set(id, [])
    } else if (event.type === 'turn/end') {
      saidInTurn.delete(id)
      // The request this turn worked on, when it is known: the one it opened or picked, or
      // the one above the work it did (a reply that came back).
      const work = rt.workOf?.(rt.live?.get(id)?.info)
      const turnRoot = roots.get(`${id}#${event.data?.turn}`) ?? (work === undefined ? undefined : topOf(work))
      // A request whose turn handed nothing on that is still out is done with this turn.
      for (const [key, rootId] of roots) {
        if (!key.startsWith(`${id}#`)) continue
        roots.delete(key)
        if (works()[rootId]?.open.length === 0) sweep(rootId, Date.now(), event.data?.turn, id)
      }
      // A request waiting for the user's decision (wait_for_user): a later turn of this chat
      // that the user wrote into has had the answer. If it handed nothing on for the request
      // (qiaoPickTask clears the wait when it does), the request is settled and closes with
      // the report that asked, unless that turn asked again. Without this a 「够用了」 left the
      // request on the board as waiting for the user for good (lab log 2026-11-27).
      // Only the request the answer was for: the one this turn worked on, else the only one
      // of this chat that waits. With several waiting and no sign which one the user answered,
      // all stay (an answer to one must not close the others).
      const turn = event.data?.turn
      const waiting = Object.entries(works()).filter(([rootId, root]) => isRoot(rootId) && root.session === id && root.waitingForUser !== undefined)
      const answered = waiting.filter(([rootId]) => rootId === turnRoot)
      for (const [rootId, root] of answered.length > 0 ? answered : waiting.length === 1 ? waiting : []) {
        if (root.waitingTurn === turn || !((userAt.get(id) ?? 0) > (root.waitingAt ?? 0))) continue
        const report = root.waitingTurn
        clearWait(root)
        save()
        if (root.open.length === 0) sweep(rootId, Date.now(), report, report === undefined ? undefined : id)
      }
    }
  })
  const clearWait = (root) => {
    delete root.waitingForUser
    delete root.waitingAt
    delete root.waitingTurn
  }

  // The root of the request a user turn makes, when that turn hands work on. Only a turn
  // the user (or a schedule the user set) opened in the Bot's own chat has one; the turns
  // replies open already do the root's work.
  rt.qiaoRootWork = (exec) => {
    const sessionId = exec?.agent?.id
    const botId = rt.chatOwners?.get(sessionId)
    if (botId === undefined) return undefined
    const entry = rt.live.get(sessionId)
    // A turn the user opened, or one the user wrote into that does no work of its own (the
    // note on how a group's work ended, say). In the lab on 2026-11-07 the user's next
    // request came while the Main Bot read such a note; it went into that turn, was handed
    // on from there, and never had a request of its own on the card.
    const userTurn = entry?.info === undefined || (entry.steeredAt !== undefined && rt.workOf?.(entry.info) === undefined)
    if (entry?.turn === undefined || !userTurn) return undefined
    const key = `${sessionId}#${entry.turn}`
    const known = roots.get(key)
    if (known !== undefined && works()[known] !== undefined) return known
    const id = `${ROOT_PREFIX}${randomUUID()}`
    const inTurn = saidInTurn.get(sessionId) ?? []
    const texts = inTurn.length > 0 ? inTurn : [String(said.get(sessionId) ?? '')]
    const ask = headOf(texts.map(text => text.replace(/\s+/g, ' ').trim()).join(' / '), ASK_SHOWN)
    // The user's own words and where they wrote them from, for the rows of the task (Bot spec
    // §39.6, qiao/rows.js): told to each member that works on it, not only to this Bot.
    // One time for the words one turn read together: what tells them apart from later asks (qiao/rows.js userWords).
    const now = Date.now()
    const asks = texts.map(text => headOf(text.trim(), ASKS_KEPT)).filter(text => text !== '').map(text => ({ who: 'user', text, at: now, seen: true }))
    const origin = rt.qiaoOriginOf?.(sessionId)
    // Qiao (Bot spec §39.15): a request made while the team's task sheet is on runs by it to the
    // end (`sheet`), also if the switch is turned off meanwhile; one made before runs the old way.
    const sheet = rt.qiaoSheetOn?.() === true
    works()[id] = { to: botId, root: true, session: sessionId, ask, ...(asks.length > 0 ? { asks } : {}), ...(origin ? { origin } : {}), ...(sheet ? { sheet: true } : {}), open: [], results: [], at: Date.now() }
    roots.set(key, id)
    save()
    return id
  }
  // The request the calling turn hands work out for, picked before it opens one (Bot spec §39.5
  // `task`, qiao/dispatch.js): an open request of this Bot goes on (the turn's words join its
  // asks), a closed one is reopened under its existing ID and carries what it came to (§39.4), and
  // 'new' (or nothing) opens one as before. Returns the request's id, or undefined.
  rt.qiaoPickTask = (exec, pick) => {
    const sessionId = exec?.agent?.id
    const entry = rt.live?.get(sessionId)
    if (entry?.turn === undefined || !rt.chatOwners?.has(sessionId)) return undefined
    const key = `${sessionId}#${entry.turn}`
    const known = roots.get(key)
    if (known !== undefined && works()[known] !== undefined) return known
    if (pick?.open !== undefined && isRoot(pick.open) && works()[pick.open].to === rt.chatOwners.get(sessionId)) {
      const root = works()[pick.open]
      const words = headOf(String(said.get(sessionId) ?? '').trim(), ASKS_KEPT)
      if (words !== '' && !(root.asks ?? []).some(ask => ask.text === words)) root.asks = [...(root.asks ?? []), { who: 'user', text: words, at: Date.now(), seen: true }].slice(-ASKS_MAX)
      clearWait(root)
      roots.set(key, pick.open)
      save()
      rt.qiaoTurnOnTask?.(sessionId, pick.open)
      return pick.open
    }
    const id = rt.qiaoRootWork(exec)
    if (id === undefined || pick?.continues === undefined) return id
    const before = (state.qiaoDone ?? []).find(done => done.id === pick.continues && done.botId === rt.chatOwners.get(sessionId) && done.stopped !== true && !isRoot(done.id))
    if (before !== undefined) {
      const root = works()[id]
      root.continues = before.id
      root.previous = before
      root.ask = before.ask ?? root.ask
      if (before.title) root.title = before.title
      root.at = before.at ?? root.at
      root.done = before.children ?? []
      // What the earlier task came to (Bot spec §39.4): its user words, each row's one-line
      // result, and its report; the rows and the report in full stay where they were.
      root.prior = { ...(before.title ? { title: before.title } : {}), asks: (before.asks ?? (before.ask ? [{ who: 'user', text: before.ask }] : [])).slice(-ASKS_MAX), rows: before.rows ?? [], ...(before.result ? { report: before.result } : {}), ...(before.goal ? { goal: before.goal } : {}) }
      if (before.goal && root.goal === undefined) root.goal = before.goal
      delete works()[id]
      works()[before.id] = root
      roots.set(key, before.id)
      state.qiaoDone = state.qiaoDone.filter(done => done.id !== before.id)
      rt.qiaoInsightsNote?.('taskContinued')
      save()
      rt.qiaoTurnOnTask?.(sessionId, before.id)
      return before.id
    }
    return id
  }

  rt.qiaoWaitForUser = (exec, question) => {
    const id = rt.qiaoRootOf(exec)
    const root = id === undefined ? undefined : works()[id]
    if (root === undefined || root.session !== exec?.agent?.id || !rt.isMain?.(root.to)) return false
    root.waitingForUser = headOf(question, 300)
    // The turn that asks: an answer is a user message after this, read in a later turn.
    root.waitingAt = Date.now()
    root.waitingTurn = rt.live?.get(exec.agent.id)?.turn
    save()
    return true
  }
  rt.qiaoIsRoot = isRoot
  rt.qiaoTopOf = topOf
  // The request the calling turn works for, without opening one (qiao/one-run.js): the root a
  // user turn already opened, or the root above the work a turn does (a reply that came back).
  rt.qiaoRootOf = (exec) => {
    const sessionId = exec?.agent?.id
    const entry = rt.live?.get(sessionId)
    if (entry?.turn === undefined) return undefined
    const known = roots.get(`${sessionId}#${entry.turn}`)
    if (known !== undefined && isRoot(known)) return known
    const work = rt.workOf?.(entry.info)
    if (work === undefined) return undefined
    const top = topOf(work)
    return isRoot(top) ? top : undefined
  }
  // What the user last wrote in a Bot's own chat (qiao/naming.js keeps a name the user gave).
  // The last thing the user wrote, as written (a quote's lines link a task, qiao/dispatch.js linkedTask).
  rt.qiaoUserSaid = sessionId => said.get(sessionId) ?? ''
  // All the user wrote for the running turn, one line each (a request's goal defaults to it, qiao/dispatch.js),
  // else the last thing they wrote.
  rt.qiaoTurnSaid = (sessionId) => {
    const inTurn = saidInTurn.get(sessionId) ?? []
    return inTurn.length > 0 ? inTurn.map(text => text.replace(/\s+/g, ' ').trim()).join(' / ') : said.get(sessionId) ?? ''
  }

  // A member at work in a group the request posted to: its turn there, or work it left in
  // the background (qiao/background-jobs.js), unless all that runs started before the post
  // (a dev server left running is not this request's work). `since` there is when the
  // member's latest running job started. Only without qiao/group-work.js.
  const atWorkIn = (rooms, group) => (rooms[group.roomId] ?? []).some(item => item.background !== true || !(item.since < group.at))

  // The work the request's Bot posted into the group, while it is not over
  // (qiao/group-work.js, Bot spec §26): it knows when that work ended, a background job
  // and a wait for the user's approval included.
  const ledger = () => typeof rt.qiaoGroupWorkOf === 'function'
  const groupWork = (root, group) => rt.qiaoGroupWorkOf(group.roomId, root.to)

  // A request with nothing out closes, unless the work it posted to a group is not over.
  // A turn of the Bot still at work for the request: a reply it is reading, the report it
  // writes. The request stays open until that turn ends, so its end shows the report
  // (qiaoRootTurnEnded). In the lab on 2026-11-06 the card's sweep (each qiaoTasksView, so
  // each time the page asked) closed the request a second into the turn the reply opened,
  // and the report stayed hidden: the user never heard back.
  const turnRuns = id => [...(rt.live ?? new Map()).values()].some(entry => entry?.turn !== undefined && rt.workOf?.(entry.info) === id)

  // `turn`: the turn of the request's own chat that just ended, when one did; it is the report
  // (qiao/board.js). A sweep from elsewhere (group work ended, the card) has none.
  function sweep(id, now = Date.now(), turn, sessionId) {
    const root = works()[id]
    if (!isRoot(id) || rt.qiaoStoppingRoots?.has(id) || root.open.length > 0 || root.waitingForUser !== undefined || turnRuns(id)) return
    // A task run by the sheet (Bot spec §39.6): open while a row is, or its results have not
    // reached the turn that reads them (qiao/task-sheet.js).
    if (root.sheet === true && rt.qiaoSheetHolds?.(id) === true) return
    const groups = root.groups ?? []
    if (groups.length === 0) return closeRoot(id, turn, sessionId)
    if (ledger()) {
      if (!groups.some(group => groupWork(root, group) !== undefined)) closeRoot(id, turn, sessionId)
      return
    }
    const rooms = rt.roomWorkView?.() ?? {}
    let quiet = true
    for (const group of groups) {
      const busy = atWorkIn(rooms, group) || rt.roomBusy?.(group.roomId) === true
      if (busy) delete group.idleSince
      else group.idleSince ??= now
      if (busy || now - group.idleSince < GROUP_QUIET_MS) quiet = false
    }
    if (quiet) closeRoot(id, turn, sessionId)
  }
  rt.qiaoSweepRoots = (now = Date.now()) => {
    for (const id of Object.keys(works())) if (isRoot(id)) sweep(id, now)
  }

  function closeRoot(id, turn, sessionId, stopped = false) {
    const root = works()[id]
    if (!isRoot(id)) return
    const done = (state.qiaoDone ??= [])
    const entry = { id, botId: root.to, ask: root.ask, ...(root.title ? { title: root.title } : {}), ...(root.schedule === true ? { origin: { botId: root.to, schedule: true } } : {}), at: root.at, closedAt: Date.now(), children: [...new Set([...(root.done ?? []), ...(root.results ?? []).map(result => result.name)])], ...(root.groups?.length ? { groups: root.groups.map(group => group.roomId) } : {}) }
    // What it came to, for the task board (qiao/board.js): the report's first sentence, its files.
    if (stopped) entry.stopped = true
    rt.qiaoBoardClosing?.(entry, root, turn, sessionId)
    // A task run by the sheet keeps what a later one that continues it needs (Bot spec §39.4).
    if (root.sheet === true) rt.qiaoSheetClosing?.(entry, id, root)
    const previous = root.previous
    if (previous !== undefined) {
      const merge = (before, after, limit) => [...new Map([...before ?? [], ...after ?? []].map(value => [JSON.stringify(value), value])).values()].slice(-limit)
      entry.asks = merge(previous.asks, entry.asks, ASKS_MAX)
      entry.rows = merge(previous.rows, entry.rows, 40)
    }
    // A scheduled run whose request this was (qiao/schedule-repeat.js).
    rt.qiaoScheduleRootClosed?.(id, root, turn)
    // Its record for the usage insights (qiao/insights.js, Bot spec §39.15): counts only.
    rt.qiaoInsightsTask?.({ id, kind: root.schedule === true ? 'schedule' : 'request', origin: root.origin, at: root.at, closedAt: entry.closedAt, stopped, stuck: root.qiaoStuck !== undefined, lead: root.to, sheet: root.sheet === true, continued: root.continues !== undefined })
    done.unshift(entry)
    const now = Date.now()
    state.qiaoDone = done.filter(entry => now - entry.closedAt <= BOARD_DONE_MS).slice(0, BOARD_DONE_KEPT)
    for (const child of Object.values(works())) if (child.parent === id) delete child.parent
    // As a work that closes: the files that kept its long results go with it
    // (handoffs.js), found by the upstream test "a result inside a result survives a
    // restart too" once the root came in.
    rt.dropWork(id)
  }
  rt.qiaoCloseRoot = closeRoot
  rt.qiaoCloseStoppedRoot = id => closeRoot(id, undefined, undefined, true)

  // A turn that a reply for a root opened has ended (turns.js finish): with nothing out
  // any more, the request is done; otherwise the next reply brings the Bot back.
  // The turn shows only now, when it handed nothing more on: its text is the report.
  rt.qiaoRootTurnEnded = (id, sessionId, turn) => {
    if (rt.qiaoStoppingRoots?.has(id)) return
    // Closed already (an older state, a sweep that raced the turn): the turn is the report.
    if (!isRoot(id)) {
      if (typeof id === 'string' && id.startsWith(ROOT_PREFIX) && sessionId !== undefined && typeof turn === 'number') {
        reveal(sessionId, turn)
        // The task board heard the close with no turn: this is the report it waited for.
        rt.qiaoBoardReport?.(id, sessionId, turn)
      }
      return
    }
    if (works()[id].open.length === 0 && !(works()[id].sheet === true && rt.qiaoSheetHolds?.(id) === true) && sessionId !== undefined && typeof turn === 'number') {
      // A scheduled run held back after a failure the user already heard keeps its report
      // until it is read (qiao/schedule-repeat.js); it reveals the turn itself.
      if (rt.qiaoScheduleReport?.(id, sessionId, turn) !== true) reveal(sessionId, turn)
    }
    sweep(id, Date.now(), turn, sessionId)
  }
  rt.qiaoRevealTurn = reveal
  // Qiao: whether the hidden turn `turn` of `sessionId` is a report in the making: another Bot's answer for the user's
  // request opened it and nothing of that request is out any more. Its words stream to the page as they are written
  // (src/host/feed.js); the turn itself shows when it ends with nothing out, as before (preview 12-16: 小巧 wrote the
  // report for 55 s while the user saw only 「在想」).
  rt.qiaoReportStreams = (sessionId, turn) => {
    const entry = rt.live?.get(sessionId)
    if (entry === undefined || entry.turn !== turn) return false
    const info = entry.info
    // A Bot's answer to another Bot's request, in its own chat: streams too, as that answer (user 12-16); the page
    // shows it folded under 「写给 X 的答复」 (src/host/feed.js passes `to`).
    if (info?.kind === SOURCE_KIND && info.role === 'request' && info.audience !== 'user' && typeof info.senderName === 'string' && info.senderName !== '' && info.senderName !== USER_SENDER && rt.chatOwners?.has(sessionId)) return { to: info.senderName }
    if (info?.kind !== SOURCE_KIND || (info.role !== 'reply' && info.role !== 'report') || typeof info.work !== 'string') return false
    const id = topOf(info.work)
    return isRoot(id) && works()[id].open.length === 0 && (state.exchangeTurns?.[sessionId] ?? []).includes(turn)
  }
  function reveal(sessionId, turn) {
    const turns = state.exchangeTurns?.[sessionId] ?? []
    if (!turns.includes(turn)) return
    state.exchangeTurns[sessionId] = turns.filter(other => other !== turn)
    save()
    // The page heard nothing of the turn while it was hidden.
    void (async () => {
      const events = []
      for await (const event of rt.eventsBackwards(sessionId, AbortSignal.timeout(5000))) {
        events.unshift(event)
        if (event.type === 'turn/start' && event.data?.turn === turn) break
      }
      rt.qiaoPublishItems?.(sessionId, events)
    })().catch(error => rt.warn('ds-bot: the report of %s not sent to the page: %s', sessionId, error))
  }

  // What is still out for a work, by name: the Bots its open children went to.
  rt.qiaoOutOf = (id) => {
    const work = works()[id]
    if (work === undefined) return []
    const out = work.open.map(child => works()[child]).filter(Boolean).map(child => (child.room ? `group "${rt.roomOf(child.room)?.name ?? '?'}"` : child.remote?.label ?? nameOf(child.to)))
    // With the task sheet, a member's part in a group is out too, until its row ends.
    if (work.sheet === true) for (const step of rt.qiaoRowsOf?.(id) ?? []) if (step.kind === 'group' && step.endedAt === undefined) out.push(`${nameOf(step.botId) ?? 'a member'} (in "${rt.roomOf(step.roomId)?.name ?? '?'}")`)
    return [...new Set(out.filter(Boolean))]
  }
  rt.qiaoBackOf = id => [...new Set((works()[id]?.results ?? []).map(result => result.name))]

  // A group the root's turn posted work to, for the card. `called`: the members the post
  // called by name, so a later hand-off of the same request knows they work on it there
  // (qiao/one-run.js); kept per call, with when it was made.
  rt.qiaoNoteGroupPost = (exec, room, called = []) => {
    const root = rt.qiaoRootWork(exec) ?? rt.workOf?.(rt.live.get(exec?.agent?.id)?.info)
    if (!isRoot(root)) return
    const groups = (works()[root].groups ??= [])
    let group = groups.find(other => other.roomId === room.id)
    if (group === undefined) groups.push(group = { roomId: room.id, at: Date.now() })
    if (called.length > 0) {
      const now = Date.now()
      group.called = { ...(group.called ?? {}), ...Object.fromEntries(called.map(id => [id, now])) }
    }
    save()
  }

  // `after`: hold this message until `afterName`'s work for the same request is back.
  // Returns undefined to send it now, or { note } for the tool's answer; `send` delivers
  // the message later.
  rt.qiaoHoldAfter = ({ after, sender, target, work, exchangeId, message }) => {
    if (typeof after !== 'string' || after.trim() === '') return undefined
    const first = rt.findBot(after.trim().replace(/^@/, ''))
    if (first === undefined) return { now: true, note: `No Bot named ${after}, so after was left out and the message went now.` }
    if (first.id === target.id) return { now: true, note: `${target.name} cannot wait for itself, so after was left out and the message went now.` }
    const sameRequest = other => other.to === first.id && (work !== undefined ? other.parent === work : other.from === sender.id && other.parent === undefined)
    // Its work for this request still out, or a message to it still held for this one.
    const out = Object.entries(works()).find(([id, other]) => id !== exchangeId && sameRequest(other))
    if (out === undefined) return { now: true, note: `${first.name} has no work out for this request, so the message went now.` }
    held()[exchangeId] = { after: out[0], afterName: first.name, message, at: Date.now() }
    save()
    return { note: `Held for ${target.name}: it goes once ${first.name}'s answer is back, with that answer attached. Nothing more to do for it now.` }
  }

  async function release(predecessor, name, text) {
    for (const [id, entry] of Object.entries(held())) {
      if (entry.after !== predecessor) continue
      delete held()[id]
      if (works()[id] === undefined) continue
      const whole = `${entry.message.text}\n\n[${name}'s answer, which this builds on]\n${text}`
      const long = await rt.attachLong(whole, `Message from ${nameOf(entry.message.fromId) ?? 'a Bot'}.txt`)
      try {
        await rt.deliver({ ...entry.message, text: long?.text ?? whole, files: [...(long?.files ?? []), ...(entry.message.files ?? [])], ...(long?.length !== undefined ? { length: long.length } : {}) })
      } catch (error) {
        rt.warn('ds-bot: held message %s not sent: %s', id, error)
        rt.dropWork(id)
      }
    }
    save()
  }

  // A work that closes lets the messages held for it go; one that is withdrawn takes them
  // along, and a held message that is withdrawn is not sent.
  const closeWork = rt.closeWork
  rt.closeWork = (id, name, text) => {
    const parent = closeWork(id, name, text)
    if (Object.values(held()).some(entry => entry.after === id)) void release(id, name, text)
    return parent
  }
  const dropWork = rt.dropWork
  rt.dropWork = (id) => {
    const after = Object.entries(held()).filter(([, entry]) => entry.after === id).map(([other]) => other)
    if (held()[id] !== undefined) {
      delete held()[id]
      save()
    }
    dropWork(id)
    for (const other of after) rt.dropWork(other)
  }
  // A deleted Bot answers none of the user's requests either; they are not asked of a Bot.
  const forgetBotWork = rt.forgetBotWork
  if (typeof forgetBotWork === 'function') {
    rt.forgetBotWork = (botId) => {
      for (const [id, work] of Object.entries(works())) if (work.root === true && work.to === botId) closeRoot(id)
      return forgetBotWork(botId)
    }
  }
  // Roots have no Bot asking, so they are not "work for" anyone in list_bots.
  rt.qiaoHeldOf = id => held()[id]

  // The card: each open request of a Bot, who is on which part and how it stands, then
  // the finished ones.
  // What the card shows for a group the request posted to: working (a round or a turn
  // there), background (only jobs left running for it), waiting-user (a call there waits
  // for the user's approval), idle; `detail` says what runs or what waits.
  const groupState = (root, group, rooms) => {
    if (!ledger()) return { state: atWorkIn(rooms, group) ? 'working' : 'idle' }
    const work = groupWork(root, group)
    if (work === undefined) return { state: 'idle' }
    const labels = kind => [...new Set(work.pending.filter(handle => handle.kind === kind && handle.label).map(handle => handle.label))]
    const waits = [...labels('approval'), ...labels('question')]
    if (work.state === 'waiting-user') return { state: 'waiting-user', ...(waits.length ? { detail: waits.join('; ') } : {}) }
    if (work.state === 'background') return { state: 'background', ...(labels('job').length ? { detail: labels('job').join('; ') } : {}) }
    return { state: work.state === 'idle' ? 'idle' : 'working' }
  }

  rt.qiaoTasksView = () => {
    const now = Date.now()
    rt.qiaoSweepRoots(now)
    const busy = new Map()
    for (const [sessionId, entry] of rt.live ?? []) {
      if (entry.turn === undefined) continue
      const work = rt.workOf?.(entry.info)
      if (work !== undefined) busy.set(work, sessionId)
    }
    const rooms = rt.roomWorkView?.() ?? {}
    const child = (id, work) => {
      const hold = held()[id]
      const stateOf = hold !== undefined ? 'after' : busy.has(id) ? 'working' : work.open.length > 0 ? 'waiting' : 'queued'
      // Work handed to another computer (qiao/remote-work.js) is named by where it went.
      return { id, botId: work.to, name: work.remote?.label ?? nameOf(work.to), state: stateOf, since: work.at, ...(hold ? { after: hold.afterName } : {}), ...(work.room ? { roomId: work.room } : {}) }
    }
    const active = Object.entries(works()).filter(([id]) => isRoot(id)).map(([id, root]) => {
      const children = Object.entries(works()).filter(([, work]) => work.parent === id).map(([childId, work]) => child(childId, work))
      const back = rt.qiaoBackOf(id).map(name => ({ name, botId: rt.findBot(name)?.id, state: 'done' }))
      const groups = (root.groups ?? []).map(group => ({ roomId: group.roomId, name: rt.roomOf(group.roomId)?.name, ...groupState(root, group, rooms), since: group.at }))
      return { id, botId: root.to, ask: root.ask, at: root.at, waitingForUser: root.waitingForUser !== undefined, children: [...children, ...back, ...groups] }
    }).filter(task => task.children.length > 0 || task.waitingForUser)
    const done = (state.qiaoDone ?? []).filter(entry => now - entry.closedAt <= DONE_MS).slice(0, DONE_KEPT)
    return [...active, ...done.map(entry => ({ ...entry, done: true }))]
  }
}

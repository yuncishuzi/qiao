// Turns: what each Bot Session is doing now (for its mascot), which turns another Bot
// triggered, the waiters and inboxes of group rounds, and routing a finished turn's reply.
//
// Turn tracking: which turns were triggered by another Bot, and what they said.
import { randomUUID } from 'node:crypto'
import { redact } from '../../../dsh-qiao-guard/lib/redact.js'
import { MESSAGE_INLINE_MAX, REFERENCE_KIND, REPLY_KIND, SOURCE_KIND, isHandoffAck } from './constants.js'
import { absoluteLinks } from './links.js'
import { textOf } from './text.js'
import { reminderText, scheduleNotice } from './schedules.js'
import { scheduleIdOf } from '../../qiao/schedule-repeat.js'

// A failed turn's `LlmFailure`, kept to what can be shown and logged. Like DSH's own
// error row, an AUTH failure loses its message: providers may echo part of the key.
export function turnFailure(error) {
  const code = typeof error?.code === 'string' && error.code !== '' ? error.code : 'UNKNOWN'
  const message = code === 'AUTH' || typeof error?.message !== 'string' ? '' : error.message.trim().slice(0, 500)
  return {
    code,
    message,
    ...(typeof error?.status === 'number' ? { status: error.status } : {}),
    ...(typeof error?.requestId === 'string' ? { requestId: error.requestId } : {}),
  }
}

export const failureLine = failure => `${failure.code}${failure.status ? ` ${failure.status}` : ''}${failure.message ? `: ${failure.message.slice(0, 200)}` : ''}`

// The reply a sender waits for, sent the way a finished turn sends it: the work it was
// for closes, and the answer goes up to the Bot that asked. `id` is the Session the
// answer comes from; `source` is the trigger the turn answered.
export function answerSender(rt, id, source, text, long) {
  // Qiao: work that waited for the user goes back once, whatever path ends it (qiao/waits-user.js).
  if (rt.qiaoAnswerOnce?.(source?.exchangeId) === false) {
    rt.warn('ds-bot: a second answer for work %s was not sent', source.exchangeId)
    return
  }
  // Qiao: work from a Bot on the user's other computer answers there (qiao/remote-work.js).
  if (rt.qiaoRemoteAnswer?.(id, source, text) === true) return
  const back = rt.roomOf(source.senderRoomId)?.sessions?.[source.senderSessionId]
  const name = rt.botOf(rt.selfOf(id))?.name ?? 'The other Bot'
  const work = rt.closeWork?.(source.exchangeId, name, text)
  // Qiao: work that did not get done goes up with what it already has (qiao/partial.js, §41.1).
  // Its answer goes along whole: the note leaves out its last words.
  const partial = long === undefined ? rt.qiaoPartialNote?.(source.exchangeId, { said: String(text ?? '').trim() === '' }) : ''
  if (partial) text = `${text}\n\n[Qiao] ${partial}`
  // Qiao: and with what still fails the document check (qiao/partial.js, §41.3).
  const docs = long === undefined ? rt.qiaoDocNote?.(source.exchangeId) : ''
  if (docs && !text.includes(docs)) text = `${text}\n\n${docs}`
  const exchangeId = randomUUID()
  void rt.deliver({
    fromId: rt.selfOf(id),
    toId: source.senderSessionId,
    ...(back ? { sessionId: back } : {}),
    text: long?.text ?? text,
    ...(long?.length === undefined ? {} : { files: long.files, length: long.length }),
    role: 'reply',
    replyTo: source.exchangeId,
    exchangeId,
    // Qiao: the asked Bot's own answer (qiao/local-agents.js, §9.5).
    qiaoAnswer: true,
    ...(work ? { work } : {}),
  }).catch((error) => {
    rt.warn('ds-bot: reply delivery failed: %s', error)
    // The reply never reached the asker: its note goes — the notice below carries
    // what it answered — the result kept with the work is marked, and the failure
    // reaches the asker the way the reply would have, so the work goes on and its
    // answer names it.
    rt.forgetDelivery?.(exchangeId)
    rt.answerMissed?.(source.exchangeId)
    const said = `${name} could not send its reply to you (${failureLine(turnFailure(error))}); what it had answered:\n`
    void rt.deliver({
      fromId: rt.selfOf(id),
      toId: source.senderSessionId,
      ...(back ? { sessionId: back } : {}),
      text: `${said}${long?.text ?? text}`,
      ...(long?.length === undefined ? {} : { files: long.files, length: said.length + long.length }),
      role: 'reply',
      replyTo: source.exchangeId,
      qiaoAnswer: true,
      ...(work ? { work } : {}),
    }).catch(again => rt.warn('ds-bot: reply failure notice not delivered: %s', again))
  })
}

// A group's own Session never reaches a model, so the snapshot DSH prepared there
// rides with the user's queued message to the members who answer it.
export function attachReference(queued, source, text) {
  const post = queued?.findLast(item => item.botId === undefined && item.kickoff !== true)
  if (post === undefined || text === '') return
  const labels = (Array.isArray(source?.references) ? source.references : [])
    .map(reference => reference?.label).filter(label => typeof label === 'string' && label !== '')
  post.references = [...(post.references ?? []), { labels, text }]
}

// A tool call some models write into their text instead of making it (the XML-like
// form of their own chat template).
const WRITTEN_CALL = /<tool_call>\s*<function=|<function=[\w.-]+>\s*<parameter=/
export const writesToolCall = text => typeof text === 'string' && WRITTEN_CALL.test(text)
export const stripWrittenCalls = text => text
  .replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/g, '')
  .replace(/<function=[\w.-]+>[\s\S]*?(?:<\/function>|$)/g, '')
  .trim()

// Under DSH's PTC presentation the model calls only this tool; the program's sub-calls
// are the tools it really runs.
const PROGRAM_TOOL = 'run_code'

import { CUT_NOTE as QIAO_CUT_NOTE, CUT_TEXT as QIAO_CUT_TEXT, cutOutText as qiaoCutOutText } from '../../qiao/cutoff.js'
import { GLUED_NOTE as QIAO_GLUED_NOTE, GLUED_TEXT as QIAO_GLUED_TEXT, gluedCall as qiaoGluedCall } from '../../qiao/glued-call.js'
import { REPORT_NOTE as QIAO_REPORT_NOTE, REPORT_TEXT as QIAO_REPORT_TEXT, owesReport as qiaoOwesReport } from '../../qiao/owed-report.js'
const RETRY_TEXT = 'Your last reply wrote a tool call as plain text (<tool_call>…), so it did not run and nothing happened. Call the tool through the tool interface now, then reply as you meant to.'
export function install(rt) {
  const { ctx, state } = rt

  // The retry goes where the turn's trigger came from: a group round's waiter or a
  // Bot's request keeps its exchange; anything else is a nudge in the Bot's own chat.
  const retryTurn = (id, info, note, text) => {
    const keeps = info !== undefined && (info.role === 'room' || expectsReply(info))
    return rt.deliver({
      ...(keeps && info.senderSessionId ? { fromId: info.senderSessionId } : {}),
      // Qiao: a note of Qiao's own stays one (delivery.js `byHost`).
      ...(keeps && info.byHost === true ? { byHost: true } : {}),
      toId: rt.selfOf(id),
      sessionId: id,
      role: keeps ? info.role : 'retry',
      ...(keeps && info.roomId ? { roomId: info.roomId } : {}),
      ...(keeps && info.exchangeId ? { exchangeId: info.exchangeId } : {}),
      ...(info?.work ? { work: info.work } : {}),
      ...(keeps && info.audience ? { audience: info.audience } : {}),
      ...(keeps && info.askedBy ? { askedBy: info.askedBy } : {}),
      ...(keeps && info.qiaoOwner === true ? { qiaoOwner: true } : {}),
      ...(keeps && info.senderRoomId ? { fromRoomId: info.senderRoomId } : {}),
      note,
      retried: true,
      text,
    })
  }
  const retryWrittenCall = (id, info, cut = false) => retryTurn(id, info, cut ? QIAO_CUT_NOTE : 'your tool call did not run', cut ? QIAO_CUT_TEXT : RETRY_TEXT)

  /** @type {Map<string, {turn?:number, pending?:any, info?:any, texts:string[], opened?:boolean, joined?:{info:any, from:number}[]}>} */
  const live = new Map()
  /** @type {Map<string, {sessionId:string, resolve:(text:string|null)=>void, fail:(failure:any)=>void, touch:()=>void, approval:()=>void}>} member turn waiters keyed by exchange id */
  const roomWaiters = new Map()
  /** @type {Map<string, {roomId:string, replies:any[], members:string[], speaking:string|null}>} */
  const roomProgress = new Map()
  /** @type {Map<string, {text:string, botId?:string, name?:string, reportBack?:boolean, kickoff?:boolean, references?:{labels:string[], text:string}[]}[]>} messages a room's next relay posts */
  const roomInbox = new Map()
  const queueRoomMessage = (roomId, item) => roomInbox.set(roomId, [...(roomInbox.get(roomId) ?? []), item])
  // Member turns of a group round the user stopped: what they end with stays out of the group.
  const stoppedRoomTurns = new Set()
  // Running DSH subagents spawned by each Bot Session: parentSessionId → Map<childId, {childId, label?, since}>.
  /** @type {Map<string, Map<string, {childId:string, label?:string, since:number}>>} */
  const subagentsByParent = new Map()
  /** @type {Map<string, string>} childId → parentSessionId */
  const subagentParent = new Map()
  // Subagent child IDs and parent Sessions whose subagents were stopped by the user;
  // late settlement notices from these stopped children must not wake the parent (#701).
  const stoppedSubagents = new Set()
  const stoppedSubagentParents = new Set()
  // Exchanges whose promise-only opening the group already got before the retry: the
  // retried turn counts it as shown, so a [PASS] there still hands the result back.

  const STOPPED_KEPT = 200
  const rememberStopped = (set, value) => {
    set.add(value)
    if (set.size > STOPPED_KEPT) set.delete(set.values().next().value)
  }

  const subagentLabelFromCall = (entry) => {
    const call = [...(entry?.calls?.values() ?? [])].findLast(item => item.name === 'subagent')
    if (call === undefined) return undefined
    try {
      const args = JSON.parse(call.args || '{}')
      const raw = [args.description, args.label, args.prompt, args.task].find(value => typeof value === 'string' && value.trim() !== '')
      return raw?.replace(/\s+/g, ' ').trim().slice(0, 120)
    } catch {
      return undefined
    }
  }

  const noteSubagentStart = (parentId, childId, label, since = Date.now()) => {
    if (typeof parentId !== 'string' || parentId === '' || typeof childId !== 'string' || childId === '') return
    if (stoppedSubagents.has(childId) || (!rt.isBotSession(parentId) && !rt.roomOf(parentId))) return
    subagentParent.set(childId, parentId)
    let map = subagentsByParent.get(parentId)
    if (map === undefined) subagentsByParent.set(parentId, map = new Map())
    const existing = map.get(childId)
    map.set(childId, {
      childId,
      label: label || existing?.label || subagentLabelFromCall(live.get(parentId)),
      since: existing?.since ?? since,
    })
    if (rt.groupOwners.has(parentId)) rt.workRoomTurn?.(parentId, 'subagent')
  }

  const noteSubagentEnd = (childId) => {
    if (typeof childId !== 'string' || childId === '') return
    const parentId = subagentParent.get(childId)
    if (parentId === undefined) return
    const map = subagentsByParent.get(parentId)
    map?.delete(childId)
    if (map !== undefined && map.size === 0) subagentsByParent.delete(parentId)
  }

  // Qiao: a Session's running background jobs count as work going on too (qiao/background-jobs.js).
  // Qiao: DSH subagents alone; with the Session's background jobs, what it left at work
  // (rt.qiaoSeatBackground, qiao/background-jobs.js, the one definition of it).
  const subagentCount = id => subagentsByParent.get(id)?.size ?? 0
  const hasSubagents = (id) => {
    const left = rt.qiaoSeatBackground?.(id)
    if (left === undefined) return subagentCount(id) > 0 || rt.qiaoHasJobs?.(id) === true
    return left.subagents > 0 || left.jobs.length > 0
  }

  const subagentDoingOf = (id) => {
    const active = [...(subagentsByParent.get(id)?.values() ?? [])].at(-1)
    if (active === undefined) return undefined
    return { since: active.since, tool: 'subagent', ...(active.label ? { note: active.label.slice(0, 120) } : {}) }
  }

  async function stopSubagents(sessionId) {
    // Qiao: with the Session's background jobs (qiao/background-jobs.js).
    if (rt.qiaoHasJobs?.(sessionId) === true) for (const info of rt.qiaoKillJobs?.(sessionId) ?? []) tellSender(sessionId, info, `${rt.botOf(rt.selfOf(sessionId))?.name ?? 'The other Bot'} was stopped before it could answer your message.`)
    const map = subagentsByParent.get(sessionId)
    const childIds = [...(map?.keys() ?? [])]
    for (const agent of ctx.get?.('agents')?.list?.() ?? []) {
      if (agent?.session?.header?.parentSession === sessionId && typeof agent.id === 'string' && !childIds.includes(agent.id)) {
        childIds.push(agent.id)
      }
    }
    if (childIds.length === 0) return false
    subagentsByParent.delete(sessionId)
    stoppedSubagentParents.add(sessionId)
    for (const childId of childIds) {
      rememberStopped(stoppedSubagents, childId)
      await Promise.resolve(ctx.subagents?.interrupt?.(childId, { kind: 'user', parentSessionId: sessionId })).catch(() => {})
      const childAgent = ctx.get?.('agents')?.get?.(childId)
      if (childAgent !== undefined) {
        try { childAgent.cancel?.({ kind: 'user' }) } catch {}
      }
    }
    const parent = await rt.resolveAgent(sessionId).catch(() => undefined)
    for (const message of [...(parent?.inbox?.nextStep ?? []), ...(parent?.inbox?.nextTurn ?? [])]) {
      if (message?.source?.kind === 'subagent-settled' || stoppedSubagents.has(message?.source?.senderSessionId)) {
        parent.inbox.remove(message.id)
      }
    }
    return true
  }

  // A stopped round stops the member work it started: the turn that answers it, or the
  // delivery still waiting for the member's Session. An earlier turn there keeps going.
  // An exchange whose turn already ended stays in the set, so it is bounded.
  async function stopRoomTurn(sessionId, exchangeId) {
    rememberStopped(stoppedRoomTurns, exchangeId)
    await stopSubagents(sessionId)
    const agent = await rt.resolveAgent(sessionId).catch(() => undefined)
    if (agent === undefined) return
    const entry = live.get(sessionId)
    if (entry?.turn !== undefined && entry.info?.exchangeId === exchangeId) {
      agent.cancel({ kind: 'hook', reason: 'ds-bot/stopped' })
      return
    }
    for (const message of [...(agent.inbox?.nextStep ?? []), ...(agent.inbox?.nextTurn ?? [])]) {
      if (message.source?.exchangeId === exchangeId && agent.inbox.remove(message.id)) stoppedRoomTurns.delete(exchangeId)
    }
  }

  const liveOf = id => {
    let entry = live.get(id)
    if (entry === undefined) live.set(id, entry = { texts: [], shown: 0 })
    return entry
  }

  // What each running Bot is doing right now, for its mascot. Process-local: it is
  // rebuilt from live events and never saved.
  /** @type {Record<string, string>} */
  let activity = {}
  const activityOf = (tool) => {
    if (/^(message_bot|stop_bot|create_bot|update_bot|delete_bot|create_group|update_group|delete_group|post_to_group)$/.test(tool)) return 'sending'
    if (tool === 'group_relay') return 'orbit'
    if (/search|fetch|browse|browser|read|grep|glob|list/i.test(tool)) return 'searching'
    return 'working'
  }
  const setActivity = (id, value) => {
    if (activity[id] === value) return
    const next = { ...activity }
    if (value === undefined) delete next[id]
    else next[id] = value
    activity = next
  }
  // The newest call still running, a program's sub-calls included, is what the Session
  // is doing.
  const showCall = (id, entry) => {
    const name = [...(entry.calls?.values() ?? [])].at(-1)?.name
    entry.tool = name
    if (name !== undefined) setActivity(id, name === 'ask_user' || name === 'show_view' ? undefined : activityOf(name))
    else if (entry.turn !== undefined) setActivity(id, 'thinking')
  }
  const startCall = (id, entry, callId, name, args) => {
    if (typeof callId === 'string') (entry.calls ??= new Map()).set(callId, { name, args })
    showCall(id, entry)
  }
  const endCall = (id, entry, callId) => {
    entry.calls?.delete(callId)
    showCall(id, entry)
  }

  const markExchangeTurn = (sessionId, turn) => {
    const turns = state.exchangeTurns[sessionId] ??= []
    if (!turns.includes(turn)) {
      turns.push(turn)
      if (turns.length > 400) turns.splice(0, turns.length - 400)
      void rt.save().catch(() => {})
    }
  }
  const unmarkExchangeTurn = (sessionId, turn) => {
    const turns = state.exchangeTurns[sessionId] ?? []
    if (!turns.includes(turn)) return
    state.exchangeTurns[sessionId] = turns.filter(other => other !== turn)
    void rt.save().catch(() => {})
  }

  // A request whose audience is the user is answered in the recipient's own chat: that
  // turn stays visible there and its reply is not routed back to the sender.
  const answersUser = info => info.role === 'request' && info.audience === 'user'
  // Roles whose turn owes the sender a reply: a 'stopped' notice asks the Bot to
  // acknowledge, exactly like a request.
  const expectsReply = info => info.role === 'request' || info.role === 'stopped'
  // A group Session speaks only in its group, so what its turns write goes there, also
  // for turns that a finished background job or a fresh part starts; a Bot's private
  // message to it is answered privately.
  const speaksInGroup = (id, info) => rt.groupOwners.has(id) && !(info !== undefined && expectsReply(info))

  // The group hears what the member says while it works. A text with a tool call goes
  // on at once; one without may be the turn's last, so it waits for the next text or the
  // turn's end, which shows the rest as the turn's reply.
  const showSteps = (id, entry, upTo) => {
    const info = entry.info
    if (entry.suppressedSubagent || !speaksInGroup(id, info) || (info?.role === 'room' && stoppedRoomTurns.has(info.exchangeId))) return
    for (; entry.shown < upTo; entry.shown += 1) {
      const text = stripWrittenCalls(entry.texts[entry.shown])
      if (text !== '') void rt.roomStepText?.(id, info, text, entry.shown === 0)?.catch(error => rt.warn('ds-bot: step text from %s not posted: %s', id, error))
    }
  }

  // The reply a sender waits for, also when it wrote from a group, where it gets the
  // reply in its Session there while it is still a member. A sender that asked for it
  // while working on another Bot's request goes on with that work when it reads it.
  // `long`: the text as attachLong sends it, when it went as a file.
  const tellSender = (id, source, text, long) => answerSender(rt, id, source, text, long)
  rt.qiaoTellSender = tellSender

  // Runs before a deleted Bot leaves the team. Its Sessions stop with it, and the
  // turn/end that follows is no longer the team's, so their activity and turn records go
  // now. Every Bot still waiting for its reply hears that it was deleted: the turn's
  // trigger, requests that joined the turn, and requests it has not read yet.
  async function releaseBot(botId, sessionIds) {
    const text = `${rt.botOf(botId)?.name ?? 'The other Bot'} was deleted before it could answer your message.`
    const waiting = new Map()
    for (const id of sessionIds) {
      await stopSubagents(id)
      const entry = live.get(id)
      const held = [entry?.info, entry?.pending, ...(entry?.joined ?? []).map(joined => joined.info)]
      if (entry?.turn !== undefined) {
        const agent = await rt.resolveAgent(id).catch(() => undefined)
        held.push(...[...(agent?.inbox?.nextStep ?? []), ...(agent?.inbox?.nextTurn ?? [])].map(message => message.source))
      }
      for (const source of held) {
        if (source?.kind === SOURCE_KIND && expectsReply(source) && !answersUser(source)) waiting.set(source.exchangeId, [id, source])
      }
      live.delete(id)
      setActivity(id, undefined)
    }
    // Work it was asked for and still waits on, outside any running turn.
    for (const source of rt.forgetBotWork?.(botId) ?? []) {
      if (!waiting.has(source.exchangeId)) waiting.set(source.exchangeId, [rt.chatOf(botId), source])
    }
    for (const [id, source] of waiting.values()) tellSender(id, source, text)
  }

  // A group Session is hidden as a whole, so its turns need no marking. A handoff
  // package that only opens a part is acknowledged with a fixed line, also hidden.
  const claimTrigger = (sessionId, entry, info) => {
    entry.info = info
    // A turn that was stopped for a part switch brings its joined requests along.
    if (Array.isArray(info.joined) && info.joined.length > 0) {
      entry.joined = info.joined.filter(item => item?.info !== undefined && item.info !== null)
    }
    if (rt.groupOwners.has(sessionId)) return
    if ((expectsReply(info) && !answersUser(info)) || info.role === 'room' || (info.role === 'handoff' && info.resume !== true) || rt.qiaoHiddenTurn?.(sessionId, info) === true) {
      markExchangeTurn(sessionId, entry.turn)
    }
  }

  // Qiao: the turn a job's notice opens, from its first step (qiao/turn-guide.js): the
  // notice reaches the Session's log only after that step's note was written.
  rt.qiaoResumeHeld = (sessionId) => {
    const entry = live.get(sessionId)
    if (entry?.turn !== undefined && entry.info === undefined && entry.opened !== true && entry.userOpened !== true && entry.userPending !== true) resumeHeld(sessionId, entry)
  }
  // Qiao: the work held for a Session's background jobs, taken up by the turn a job's end opened.
  const resumeHeld = (sessionId, entry) => {
    const resumed = rt.qiaoTakeHeld?.(sessionId)
    if (resumed === undefined) return
    claimTrigger(sessionId, entry, resumed)
    entry.opened = true
    entry.jobsResumed = true
  }

  // Qiao: work that waited for the user on a card, taken up by the turn the card's answer (or
  // the first text the user typed while it was up) opened in the Bot's own chat
  // (qiao/waits-user.js). The turn shows in that chat, as the user's turns do; what it ends with
  // answers the work. Background jobs the work was held for still hold its answer
  // (qiao/background-jobs.js). An answer that comes into a turn something else opened is that
  // turn's too: the work goes back with its end (`cardWorks`); one that comes into the turn
  // already on that work only marks it taken.
  const takeUserWait = (sessionId, entry, answer) => {
    if (entry.turn === undefined || answer === undefined) return
    if (entry.info !== undefined) {
      const work = rt.qiaoWaitFor?.(sessionId, answer)
      if (work === undefined) return
      const info = rt.qiaoTakeUserWait?.(sessionId, answer, { turn: entry.turn })
      if (info !== undefined && work !== rt.workOf?.(entry.info)) entry.cardWorks = [...(entry.cardWorks ?? []), info]
      return
    }
    const info = rt.qiaoTakeUserWait?.(sessionId, answer, { turn: entry.turn })
    if (info === undefined) return
    entry.info = info
    entry.opened = true
    if (rt.qiaoHeldForWork?.(sessionId, info.exchangeId) === true) entry.cardJobs = true
  }

  // Activity is tracked per Session; a Bot's mascot shows its own chat's, else a group's.
  const activityView = () => {
    const merged = {}
    for (const [id, value] of Object.entries(activity)) {
      if (!rt.groupOwners.has(id)) merged[rt.chatOwners.get(id) ?? id] = value
    }
    for (const [id, value] of Object.entries(activity)) {
      const owner = rt.groupOwners.get(id)
      if (owner !== undefined) merged[owner.botId] ??= value
    }
    for (const [id, map] of subagentsByParent) {
      if (map.size === 0) continue
      const owner = rt.groupOwners.get(id)
      const botId = owner?.botId ?? rt.chatOwners.get(id)
      if (botId !== undefined) merged[botId] ??= 'working'
    }
    // A Bot writing its handoff note is thinking.
    for (const job of rt.switchJobs()) {
      if (job.roomId === undefined) merged[job.botId] = 'thinking'
      else merged[job.botId] ??= 'thinking'
    }
    for (const approval of rt.approvalsView?.() ?? []) merged[approval.botId] = 'alert'
    // Waiting for work it handed on shows only while no turn of the Bot runs.
    for (const botId of Object.keys(rt.waitingView?.() ?? {})) merged[botId] ??= 'waiting'
    return merged
  }

  // What the newest running call does, in its own words: what the Bot said in the step
  // that made it, the call's description, or the file, search or site it works on.
  const doingOf = (entry) => {
    const call = [...(entry.calls?.values() ?? [])].at(-1)
    if (call === undefined) return {}
    const said = entry.step?.replace(/\s+/g, ' ').trim().slice(0, 160)
    let args
    try { args = JSON.parse(call.args || '{}') } catch { args = {} }
    const first = keys => keys.map(key => args?.[key]).find(value => typeof value === 'string' && value.trim() !== '')?.replace(/\s+/g, ' ').trim()
    const note = first(['description', 'justification'])
    const path = first(['file_path', 'path'])
    const url = first(['url'])
    let site
    try { site = url && new URL(url).host } catch { site = undefined }
    const target = path?.split(/[\\/]/).filter(Boolean).at(-1) ?? first(['query', 'pattern']) ?? site
    return { tool: call.name, ...(said ? { said } : {}), ...(note ? { note: note.slice(0, 120) } : {}), ...(target ? { target: target.slice(0, 80) } : {}) }
  }

  // Per Bot, the turn it is running and what it is doing; its own chat wins over a
  // group. A Bot writing its handoff note shows that.
  const workView = () => {
    const bots = {}
    for (const [id, entry] of live) {
      if (entry.turn === undefined) continue
      const owner = rt.groupOwners.get(id)
      const botId = owner?.botId ?? rt.chatOwners.get(id)
      if (botId === undefined || (owner !== undefined && bots[botId] !== undefined)) continue
      bots[botId] = { since: entry.since, ...doingOf(entry), ...(owner ? { roomId: owner.roomId } : {}) }
    }
    for (const [id] of subagentsByParent) {
      const sub = subagentDoingOf(id)
      if (sub === undefined) continue
      const owner = rt.groupOwners.get(id)
      const botId = owner?.botId ?? rt.chatOwners.get(id)
      if (botId === undefined || bots[botId] !== undefined) continue
      bots[botId] = { ...sub, ...(owner ? { roomId: owner.roomId } : {}) }
    }
    for (const job of rt.switchJobs()) {
      // `folder` marks the switch the chat must name: the working folder changed.
      const work = { since: job.since, switching: true, ...(job.folder === true ? { folder: true } : {}), ...(job.roomId ? { roomId: job.roomId } : {}) }
      if (job.roomId === undefined) bots[job.botId] = work
      else bots[job.botId] ??= work
    }
    return bots
  }

  // Per Session, when its running turn began.
  const turnsView = () => Object.fromEntries([...live]
    .filter(([, entry]) => entry.turn !== undefined && entry.since !== undefined)
    .map(([id, entry]) => [id, entry.since]))

  // Per Session, when the user last steered its running turn: the input the
  // activity row's phrase and clock restart from.
  const steeredView = () => Object.fromEntries([...live]
    .filter(([, entry]) => entry.turn !== undefined && entry.steeredAt !== undefined)
    .map(([id, entry]) => [id, entry.steeredAt]))

  // Per group, the members whose turn there is running or who move on to a fresh part;
  // the members answering in a round are marked, since the round shows them.
  const roomWorkView = () => {
    const speaking = new Set([...roomProgress.values()].flatMap(round => round.slots
      .filter(slot => slot.status === 'speaking').map(slot => `${round.roomId}:${slot.id}`)))
    const rooms = {}
    const add = (roomId, botId, work) => {
      if (rooms[roomId]?.some(item => item.botId === botId)) return
      rooms[roomId] = [...(rooms[roomId] ?? []), { botId, ...work, ...(speaking.has(`${roomId}:${botId}`) ? { speaking: true } : {}) }]
    }
    for (const [id, entry] of live) {
      const owner = rt.groupOwners.get(id)
      if (entry.turn !== undefined && owner !== undefined) add(owner.roomId, owner.botId, { since: entry.since, ...doingOf(entry) })
    }
    for (const [id] of subagentsByParent) {
      const owner = rt.groupOwners.get(id)
      const sub = owner !== undefined ? subagentDoingOf(id) : undefined
      if (sub !== undefined) add(owner.roomId, owner.botId, sub)
    }
    for (const job of rt.switchJobs()) {
      if (job.roomId !== undefined) add(job.roomId, job.botId, { since: job.since, switching: true, ...(job.folder === true ? { folder: true } : {}) })
    }
    return rooms
  }

  // What a running tool call is about, for an approval card: its own description and
  // the command, path or address it acts on.
  // Qiao (fifth review A1): two copies. callDetail is the call as it is, for what decides (approval-rules.js
  // "always allow", group-files.js's folder check): a secret hidden there could make another command or path
  // look like an allowed one. callDetailShown is for people (the card, the phone, another computer): secrets
  // hidden before the cut (an address cut before its `@` would keep its userinfo).
  const detailOf = (sessionId, callId, shown) => {
    let args
    try { args = JSON.parse(live.get(sessionId)?.calls?.get(callId)?.args ?? '{}') } catch { args = {} }
    const first = keys => keys.map(key => args?.[key]).find(value => typeof value === 'string' && value.trim() !== '')
    const hide = text => (shown ? redact(text) : text)
    const text = first(['description', 'justification'])
    const code = first(['command', 'cmd', 'file_path', 'path', 'url', 'query'])
    const allArgv = Array.isArray(args?.args) && args.args.every(arg => typeof arg === 'string') ? args.args : undefined
    const argv = allArgv?.slice(0, 40).map(hide)
    const trimmed = typeof code === 'string' ? hide(code.trim()) : undefined
    // What was cut off is told by codeMore / argvMore: the card says so, and an always-allow rule
    // never matches a command whose tail nobody saw (qiao/approval-rules.js).
    return {
      ...(text ? { text: hide(text.trim()).slice(0, 300) } : {}),
      ...(trimmed ? { code: trimmed.slice(0, 400) } : {}),
      ...(trimmed && trimmed.length > 400 ? { codeMore: trimmed.length - 400 } : {}),
      ...(argv ? { argv } : {}),
      ...(allArgv && allArgv.length > 40 ? { argvMore: allArgv.length - 40 } : {}),
    }
  }
  const callDetail = (sessionId, callId) => detailOf(sessionId, callId, false)
  const callDetailShown = (sessionId, callId) => detailOf(sessionId, callId, true)

  // Where a Session speaks, for the diagnostics log.
  const placeOf = (id) => {
    const room = rt.roomOf(rt.groupOwners.get(id)?.roomId) ?? rt.roomOf(id)
    return room ? `group "${room.name}"` : 'own chat'
  }
  const noteTurnFailure = (id, failure) => {
    rt.noteFailure({
      source: 'turn',
      text: failure.message || 'the model call failed',
      code: failure.code,
      status: failure.status,
      requestId: failure.requestId,
      bot: rt.botOf(rt.selfOf(id))?.name ?? (rt.roomOf(id) ? undefined : 'unknown Bot'),
      where: placeOf(id),
      sessionId: id,
    })
  }

  ctx.on?.('subagent/start', (info) => {
    const childId = info?.id
    if (typeof childId !== 'string' || childId === '' || stoppedSubagents.has(childId)) return
    const parentId = subagentParent.get(childId)
      ?? ctx.get?.('agents')?.get?.(childId)?.session?.header?.parentSession
      ?? [...live.entries()].find(([, entry]) => [...(entry.calls?.values() ?? [])].some(call => call.name === 'subagent'))?.[0]
    if (parentId !== undefined) noteSubagentStart(parentId, childId, undefined)
  })
  ctx.on?.('subagent/end', (info) => {
    noteSubagentEnd(info?.id)
  })

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    if (!rt.isBotSession(id) && !rt.roomOf(id)) {
      // A deleted Bot's Session can still be ending its turn; nothing of it stays.
      if (live.delete(id)) setActivity(id, undefined)
      return
    }
    const entry = liveOf(id)
    if (rt.groupOwners.has(id)) rt.touchRoomTurn?.(id)
    switch (event.type) {
      case 'subagent/catalog': {
        const childId = event.data?.childId
        const label = typeof event.data?.label === 'string' ? event.data.label.trim() : undefined
        noteSubagentStart(id, childId, label, event.time ?? Date.now())
        break
      }
      case 'tool/call': {
        const name = String(event.data?.name ?? '')
        startCall(id, entry, event.data?.callId, name, String(event.data?.arguments ?? ''))
        // A program is as quick as the tools it runs, so its sub-calls decide.
        if (name !== PROGRAM_TOOL) {
          entry.toolCount = (entry.toolCount ?? 0) + 1
          if (rt.groupOwners.has(id)) rt.workRoomTurn?.(id, name)
        }
        break
      }
      case 'tool/ptc-dispatch-start': {
        const name = String(event.data?.name ?? '')
        startCall(id, entry, event.data?.subCallId, name, JSON.stringify(event.data?.arguments ?? {}))
        entry.toolCount = (entry.toolCount ?? 0) + 1
        if (rt.groupOwners.has(id)) rt.workRoomTurn?.(id, name)
        break
      }
      case 'tool/ptc-dispatch':
        endCall(id, entry, event.data?.subCallId)
        break
      case 'tool/result':
        endCall(id, entry, event.data?.callId)
        break
      case 'turn/start':
        // A new turn's result does not take the place of the last turn's line (groups.js revise).
        rt.roomTurnStarted?.(id)
        setActivity(id, 'thinking')
        entry.turn = event.data.turn
        entry.since = event.time ?? Date.now()
        entry.texts = []
        entry.shown = 0
        entry.step = undefined
        entry.info = undefined
        entry.toolCount = 0
        entry.suppressedSubagent = false
        entry.jobsResumed = false
        entry.cardJobs = false
        entry.cardWorks = []
        // A turn turned away before its first step may end without a turn/end.
        entry.switched = false
        entry.answers = false
        entry.opened = false
        entry.joined = []
        entry.later = []
        entry.steeredAt = undefined
        if (entry.pending !== undefined) {
          claimTrigger(id, entry, entry.pending)
          entry.pending = undefined
        } else if (entry.jobsPending === true && entry.userPending !== true) resumeHeld(id, entry)
        // Qiao: a card's answer logged before the turn started (qiao/waits-user.js).
        if (entry.cardAnswer !== undefined) takeUserWait(id, entry, entry.cardAnswer)
        entry.cardAnswer = undefined
        entry.userOpened = entry.userPending === true
        entry.jobsPending = false
        entry.userPending = false
        break
      case 'user/message': {
        // Qiao: DSH 0.2.2 tells a Session of a task changed outside it with a message of the
        // reminders' source; it is no reminder, so it opens nothing and reaches no group.
        const source = event.data?.source?.kind === 'schedule' && scheduleNotice(textOf(event.data.content)) ? { kind: 'schedule-notice' } : event.data?.source
        if (source?.kind === 'subagent-settled' || source?.kind === 'agent-message') {
          if (typeof source.senderSessionId === 'string') noteSubagentEnd(source.senderSessionId)
          if (stoppedSubagentParents.has(id) || (typeof source.senderSessionId === 'string' && stoppedSubagents.has(source.senderSessionId))) {
            entry.suppressedSubagent = true
            void rt.resolveAgent(id).then(agent => agent?.cancel({ kind: 'hook', reason: 'ds-bot/stopped' })).catch(() => {})
            break
          }
        } else if (source?.kind === 'user' || source?.kind === SOURCE_KIND) {
          stoppedSubagentParents.delete(id)
        } else if (source?.kind === 'tool-jobs') {
          // Qiao: the turn a background job's end opens goes on with the work held for it
          // (qiao/background-jobs.js); a notice that lands inside a running turn does not.
          if (entry.turn === undefined) entry.jobsPending = true
          else if (entry.info === undefined && entry.opened !== true && entry.userOpened !== true) resumeHeld(id, entry)
        }
        // Qiao: whether the user (a card, a schedule) opened the turn, also when the message
        // came before turn/start; a job's notice in such a turn leaves the turn to them.
        if (source?.kind === 'user' || source?.kind === REPLY_KIND || source?.kind === 'schedule') {
          if (entry.turn === undefined) entry.userPending = true
          else entry.userOpened = true
        }
        // A result that came back counts as taken once a turn reads it.
        if (source?.kind === SOURCE_KIND && source.work !== undefined && source.replyTo !== undefined) rt.takenWork?.(source.work, source.replyTo)
        // A message that shares a step with a bare handoff package is what the turn
        // answers, so the turn is not a hidden acknowledgement.
        const bare = info => info?.handoff === true && info.resume !== true
        // Whether the turn was already opened by an earlier message decides what a
        // Bot relay that lands inside it may claim: the first message of a turn
        // still claims it as today, a later one only joins it.
        const opened = entry.opened === true
        if (entry.turn !== undefined && !bare(source)
          && (source?.kind === 'user' || source?.kind === REPLY_KIND || source?.kind === 'schedule' || source?.kind === SOURCE_KIND)) {
          entry.opened = true
        }
        if (entry.turn !== undefined && (source?.kind === 'user' || source?.kind === REPLY_KIND || source?.kind === SOURCE_KIND)) {
          if (bare(source)) {
            if (entry.answers) break
          } else {
            entry.answers = true
            if (bare(entry.info)) {
              unmarkExchangeTurn(id, entry.turn)
              entry.info = undefined
            }
          }
        }
        if (source?.kind === SOURCE_KIND && source.role === 'post' && rt.roomOf(id)) {
          // A long post comes as a file (attachLong), which stays with its line.
          const files = (Array.isArray(event.data.content) ? event.data.content : []).filter(block => block?.type === 'file' && block.attachment !== undefined).map(block => block.attachment)
          queueRoomMessage(id, {
            text: textOf(event.data.content).replace(/^\[Group post from (?:[^\r\n]*\]\r?\n|[^\]\r\n]*\])/, ''),
            ...(files.length > 0 ? { files } : {}),
            botId: source.senderSessionId,
            name: source.senderName,
            reportBack: source.reportBack === true,
            ...(source.member ? { member: true } : {}),
            ...(source.sequence ? { sequence: true } : {}),
            ...(Array.isArray(source.steps) ? { steps: source.steps } : {}),
            ...(source.sub ? { sub: source.sub } : {}),
            ...(source.late ? { late: true } : {}),
            ...(source.progress ? { progress: true } : {}),
            ...(source.quiet ? { quiet: true } : {}),
            ...(source.release ? { release: source.release } : {}),
            // Qiao: a post made in the user's own work (groups.js rt.qiaoOwnerTurn).
            ...(source.qiaoOwner === true ? { qiaoOwner: true } : {}),
            ...(source.failed ? { failed: source.failed } : {}),
            ...(source.resumed ? { resumed: true } : {}),
            ...(source.again ? { again: true } : {}),
            ...(source.stopped ? { stopped: true } : {}),
            ...(source.done ? { done: true } : {}),
            ...(source.askedBy ? { askedBy: source.askedBy } : {}),
            // Qiao (Bot spec §39.5): a hand-off made with a tool, not a Bot's words; a release of
            // calls the task sheet queued (qiao/task-sheet.js).
            ...(source.dispatch ? { dispatch: true } : {}),
            ...(source.qiaoRelease ? { qiaoRelease: true } : {}),
            // A post written into a running round already carries its log seq, or true
            // when its event needed none; the relay must not write it again.
            ...(source.logged !== undefined ? { logged: source.logged } : {}),
            ...(source.called ? { called: true } : {}),
            // Qiao (qiao/mentions.js): which post_to_group call this is, for the people it names.
            ...(typeof source.mentionAsk === 'string' ? { mentionAsk: source.mentionAsk } : {}),
          })
        } else if (source?.kind === SOURCE_KIND && source.role === 'kickoff' && rt.roomOf(id)) {
          queueRoomMessage(id, { text: '', kickoff: true })
        } else if (source?.kind === SOURCE_KIND && !source.taskUpdate) {
          if (entry.turn === undefined) entry.pending = source
          else if (!opened) claimTrigger(id, entry, source)
          else if (source.work !== undefined && source.work !== rt.workOf?.(entry.info) && !expectsReply(source)) {
            // A result for other work than this turn's informs it, and comes back in a
            // turn of its own once this one ends, which goes on with that work.
            entry.later = [...(entry.later ?? []), { info: source, text: textOf(event.data.content).replace(/^\[(?:[^\r\n]*\]\r?\n|[^\]\r\n]*\])/, '') }]
          } else if ((expectsReply(source) || source.role === 'room') && !answersUser(source)
            && source.exchangeId !== entry.info?.exchangeId
            && !(entry.joined ?? []).some(joined => joined.info.exchangeId === source.exchangeId)) {
            // A request that lands inside a running turn steers that work but is
            // answered in a hidden turn of its own once the work is done, so the
            // sender never gets the turn's text. A failed-switch resume message
            // re-sends the trigger's own source; the same exchangeId must not join twice.
            const text = textOf(event.data.content).replace(/^\[(?:[^\r\n]*\]\r?\n|[^\]\r\n]*\])/, '')
            entry.joined = [...(entry.joined ?? []), { info: source, text }]
          }
          // A mid-turn relay that owes no reply only informs the turn: it neither
          // claims the running turn nor queues as the next one's trigger.
        } else if (source?.kind === 'schedule' && rt.roomOf(id)) {
          // A group's scheduled task reaches the group as the user's message.
          // Qiao: the task's id rides along (qiao/schedule-repeat.js reads the round it opens: a failure is told to the user).
          const scheduleId = scheduleIdOf(textOf(event.data.content))
          queueRoomMessage(id, { text: reminderText(textOf(event.data.content)), schedule: true, ...(scheduleId !== undefined ? { scheduleId } : {}) })
        } else if (source?.kind === REFERENCE_KIND && rt.roomOf(id)) {
          attachReference(roomInbox.get(id), source, textOf(event.data.content))
        } else if (source?.kind === 'user' || source?.kind === REPLY_KIND) {
          if (rt.roomOf(id) && source.kind === 'user') {
            const content = Array.isArray(event.data.content) ? event.data.content : []
            const images = content.filter(block => block?.type === 'image' && !block.offloaded).map(block => block.attachment)
            const files = content.filter(block => block?.type === 'file' && block.attachment !== undefined).map(block => block.attachment)
            // Qiao: a colleague's message in a shared group carries who wrote it (qiao/room-members.js).
            const by = rt.qiaoRoomAuthor?.(id, source.rpcId)
            // Qiao (Bot spec §39.16): a card's answer keeps its mark into the log (qiao/steps.js callOf).
            const card = rt.qiaoIsCardPost?.(source.rpcId) === true
            queueRoomMessage(id, { text: textOf(event.data.content), ...(images.length > 0 ? { images } : {}), ...(files.length > 0 ? { files } : {}), ...(by ? { by } : {}), ...(card ? { card } : {}), ...(typeof source.rpcId === 'string' ? { rpcId: source.rpcId } : {}) })
          }
          const own = rt.chatOwners.get(id)
          if (own !== undefined) rt.dropKickoff(own)
          // Qiao: a card's answer, or the first text typed while the card is up, takes up the work
          // that waited on it (qiao/waits-user.js); before the card goes, below.
          if (own !== undefined) {
            // Typed beside a browser hand-over: the card goes just below, so whether it was one rides along.
            const answer = source.kind === REPLY_KIND ? { callId: source.callId } : { typed: textOf(event.data.content), ...(state.questions[id]?.handoff !== undefined ? { browser: true } : {}) }
            if (entry.turn !== undefined) takeUserWait(id, entry, answer)
            else {
              const work = rt.qiaoWaitFor?.(id, answer)
              if (work !== undefined) entry.cardAnswer = { ...answer, work }
            }
          }
          // Any user message answers or supersedes the open question card and view card. Qiao: a
          // password card that work waits on stays up for what the user types (qiao/waits-user.js).
          let dropped = false
          if (state.questions[id] !== undefined && !(source.kind === 'user' && rt.qiaoKeepCard?.(id) === true)) {
            delete state.questions[id]
            dropped = true
          }
          if (state.views?.[id] !== undefined) {
            delete state.views[id]
            dropped = true
          }
          if (dropped) void rt.save().catch(() => {})
        }
        break
      }
      case 'agent/inbox/spliced':
        // A message the user sends to a group while its round runs joins that round.
        if (rt.roomOf(id)) rt.nudgeRoom?.(id)
        if (stoppedSubagentParents.has(id)) {
          for (const inserted of event.data?.inserted ?? []) {
            if (inserted?.source?.kind === 'subagent-settled' || stoppedSubagents.has(inserted?.source?.senderSessionId)) {
              void rt.resolveAgent(id).then(agent => agent?.inbox?.remove(inserted.id)).catch(() => {})
            }
          }
        }
        // A message the user steered into the running turn is fresh input, like
        // a send that never queued.
        if (event.data?.target === 'next-step' && entry.turn !== undefined
          && (event.data.inserted ?? []).some(message => message?.source?.kind === 'user')) {
          entry.steeredAt = event.time ?? Date.now()
        }
        break
      case 'assistant/message': {
        const content = event.data?.message?.content
        const text = textOf(content)
        const called = Array.isArray(content) && content.some(block => block?.type === 'tool-call')
        // Qiao: the same words again in this turn (a report, then the same report after the
        // tool call it came with, bot lab 2026-11-07) go on once.
        const again = text !== '' && entry.texts.includes(absoluteLinks(text, rt.sessionFolder?.(session)))
        if (text !== '' && !isHandoffAck(text) && !again) {
          // What a turn says goes on to the group or the sender, read from other folders.
          entry.texts.push(absoluteLinks(text, rt.sessionFolder?.(session)))
          if (entry.turn !== undefined) showSteps(id, entry, called ? entry.texts.length : entry.texts.length - 1)
        }
        entry.lastText = text
        entry.lastCalled = called
        entry.step = called && !isHandoffAck(text) ? stripWrittenCalls(text) || undefined : undefined
        break
      }
      case 'turn/end': {
        setActivity(id, undefined)
        const info = entry.info
        const joined = entry.joined ?? []
        // What the group already saw of the turn is not posted again.
        const texts = entry.texts.slice(entry.shown)
        const shown = entry.shown > 0
        const { lastText, lastCalled } = entry
        const toolCount = entry.toolCount ?? 0
        const suppressedSubagent = entry.suppressedSubagent === true
        // Qiao: what a hold for background jobs needs to know of the turn (qiao/background-jobs.js).
        const turnSince = entry.since
        const jobsResumed = entry.jobsResumed === true || entry.cardJobs === true
        // A turn stopped for a switch goes on in the next part, which answers instead.
        const switched = entry.switched === true
        // Qiao: work whose card's answer came into this turn, which something else opened (qiao/waits-user.js).
        const cardWorks = entry.cardWorks ?? []
        entry.cardWorks = []
        entry.turn = undefined
        entry.info = undefined
        entry.texts = []
        entry.shown = 0
        entry.step = undefined
        entry.toolCount = 0
        entry.suppressedSubagent = false
        entry.switched = false
        entry.joined = []
        entry.since = undefined
        entry.steeredAt = undefined
        entry.tool = undefined
        entry.calls = undefined
        entry.lastText = undefined
        entry.lastCalled = undefined
        const later = entry.later ?? []
        entry.later = []
        for (const result of later) {
          void rt.deliver({
            fromId: result.info.senderSessionId,
            toId: rt.selfOf(id),
            text: result.text,
            role: result.info.role,
            exchangeId: result.info.exchangeId,
            replyTo: result.info.replyTo,
            work: result.info.work,
            ...(result.info.roomId ? { roomId: result.info.roomId } : {}),
            // Qiao: the asked Bot's own answer stays one (qiao/local-agents.js, §9.5).
            ...(result.info.qiaoAnswer === true ? { qiaoAnswer: true } : {}),
            deferred: true,
          }).catch(error => rt.warn('ds-bot: handing back a result failed: %s', error))
        }
        const reason = event.data?.reason
        const failed = reason?.kind === 'error' && !switched ? turnFailure(reason.error) : undefined
        if (failed !== undefined) noteTurnFailure(id, failed)
        // Qiao: a tool call whose arguments were two JSON objects glued together ended the turn
        // (qiao/glued-call.js): once, the turn goes on in another on the same trigger, which is
        // then no failure; the second time it fails as before, and the user's chat says so.
        // Qiao: a Bot whose model is an agent on this computer (qiao/local-agents.js, local-agents spec §3.2): the agent runs
        // its own tools, so none of the retries below, which mend a model's tool calls, are for its turns.
        const local = rt.qiaoLocalAgent?.(id) === true
        const glued = !local && failed !== undefined && qiaoGluedCall(failed) !== undefined && !(info?.role === 'room' && stoppedRoomTurns.has(info.exchangeId)) && rt.qiaoGluedRetry?.(id, failed) === true
        let failure = glued ? undefined : failed
        if (failure !== undefined && qiaoGluedCall(failure) !== undefined) failure = rt.qiaoGluedGaveUp?.(id, failure) ?? failure
        // A route that is not a model endpoint refuses every generation; the failed
        // Session's own request names it, so it is refused everywhere from now on.
        if (failure?.code === 'HOSTED_ENGINE_ROUTE') {
          const config = session.requestHeader?.()?.config
          const ref = config?.provider && config?.model ? `${config.provider}/${config.model}` : undefined
          if (ref !== undefined) void rt.routeRefused(ref, rt.botOf(rt.selfOf(id))).catch(error => rt.warn('ds-bot: %s still failing: %s', ref, error))
        }
        const held = rt.groupOwners.has(id) ? rt.takeRoomSteps?.(id) ?? '' : ''
        if (switched) for (const card of cardWorks) rt.qiaoUntakeUserWait?.(card.exchangeId)
        if (switched) break
        // A model that writes its tool call as text ends the turn as if it were done,
        // though nothing ran. It gets one more turn on the same trigger, so a waiting
        // round or sender gets the real answer; a second time, the text goes on without
        // the call.
        const wroteCall = !local && failure === undefined && reason?.kind === 'completed' && lastCalled !== true && writesToolCall(lastText)
        const cut = !local && failure === undefined && reason?.kind === 'max-tokens' && !(info?.role === 'room' && stoppedRoomTurns.has(info.exchangeId)) && rt.qiaoCutRetry?.(id) === true
        const retry = glued || cut || (wroteCall && info?.retried !== true && !(info?.role === 'room' && stoppedRoomTurns.has(info.exchangeId)))
        if (retry) {
          // Qiao: the same work goes on in the retried turn (qiao/steps.js rows).
          rt.qiaoTurnRetried?.(id)
          if (glued) {
            void retryTurn(id, info, QIAO_GLUED_NOTE, QIAO_GLUED_TEXT).catch(error => rt.warn('ds-bot: asking %s to call its tools one at a time failed: %s', id, error))
          } else {
            void retryWrittenCall(id, info, cut).catch(error => rt.warn('ds-bot: asking %s to run its written tool call failed: %s', id, error))
          }
        }
        const replyText = (qiaoAnswer = false) => {
          const reply = (wroteCall ? texts.map(stripWrittenCalls) : texts).join('\n\n').trim()
          if (failure === undefined && reason?.kind === 'max-tokens' && !cut) return qiaoCutOutText(rt.botOf(rt.selfOf(id))?.name ?? 'The other Bot', reply)
          return wroteCall && reply === '' ? 'Tried to run a tool but wrote the call as text, so it did not run.' : reply
        }
        const groupReply = () => rt.withRoomSteps?.(held, replyText()) ?? replyText()
        // Qiao: work posted from this chat ended in the group and the turn wrote no report
        // (nothing, or only "[无待办]"): it gets one more turn to tell the user (qiao/owed-report.js).
        if (!retry && !local && failure === undefined && reason?.kind === 'completed' && !rt.groupOwners.has(id) && qiaoOwesReport(info, replyText())) {
          void retryTurn(id, info, QIAO_REPORT_NOTE, QIAO_REPORT_TEXT).catch(error => rt.warn('ds-bot: asking %s for its report failed: %s', id, error))
        }
        // Whoever the turn answers gets the same three-way rule: a failure notice,
        // the turn's text (or a stopped-before-answer line), or nothing.
        const name = rt.botOf(rt.selfOf(id))?.name ?? 'The other Bot'
        const answer = (source, reply) => {
          if (!expectsReply(source) || answersUser(source)) return
          if (failure !== undefined) {
            // The sender was told a reply comes later; without this it would wait forever.
            tellSender(id, source, `${name} could not answer your message: its model call failed (${failureLine(failure)}). Tell the user if it matters; do not retry right away.`)
          } else if (reply !== '' || reason?.kind === 'aborted') {
            // A turn stopped before it could answer still owes the sender a line,
            // or it would wait forever for a reply that never comes.
            tellSender(id, source, reply !== '' ? reply : `${name} was stopped before it could answer your message.`)
          }
        }
        // Work a Bot asked for, also when what came back for it opens the turn: while
        // anything handed on for it is still out, the answer waits; then it goes up with
        // what came back. A failed or stopped turn answers at once.
        const finish = (source, reply) => {
          const work = rt.workOf?.(source)
          if (rt.qiaoIsRoot?.(work)) return rt.qiaoRootTurnEnded(work, id, event.data?.turn)
          if (!rt.ownsWork?.(rt.selfOf(id), work)) return answer(source, reply)
          const asker = rt.workAsker(work)
          // Qiao: a turn on what the user typed beside a browser or password card that stays up
          // (qiao/waits-user.js): a failure leaves the work waiting on the card; the user's stop
          // gives it up and takes the card down.
          const disposed = reason?.kind === 'aborted' && reason.reason?.kind === 'disposed'
          // A stop the user meant for this turn's own work gives it up; work whose card's answer
          // only came into it (cardWorks) waits on its card again.
          const stopped = reason?.kind === 'aborted' && !disposed
          const own = source === info
          if (!rt.groupOwners.has(id) && rt.qiaoKeptTurnEnd?.(id, work, { failed: failure !== undefined || disposed || (stopped && !own), stopped: stopped && own, since: turnSince }) === true) return
          if (failure !== undefined || reason?.kind === 'aborted') return answer(asker, reply)
          // Qiao: a card of its own chat waits for the user, so the work does too (qiao/waits-user.js).
          if (!rt.groupOwners.has(id) && rt.qiaoHoldForUser?.(id, work, reply, { since: turnSince }) === true) return
          if (rt.waitsWork(work)) return rt.holdWork(work, reply)
          // With what came back, the answer may pass what one message carries.
          const text = rt.answerText(work, reply, name)
          if (text.length <= MESSAGE_INLINE_MAX) return tellSender(id, asker, text)
          void rt.attachLong(text, `Answer from ${name}.txt`)
            .then(long => tellSender(id, asker, text, long))
            .catch(error => rt.warn('ds-bot: answer from %s not sent: %s', name, error))
        }
        // Requests the trigger's sender steered into this work are answered with it (qiao/steer-fold.js).
        const qiaoFolded = rt.qiaoFolds?.({ info, joined, failed: failure !== undefined || reason?.kind === 'aborted', retry }) ?? new Set()
        // A retried turn answers the same waiter or sender, so this one passes nothing on.
        if (!retry && info?.role === 'room') {
          const waiter = roomWaiters.get(info.exchangeId)
          roomWaiters.delete(info.exchangeId)
          const stopped = stoppedRoomTurns.delete(info.exchangeId)
          if (waiter !== undefined) {
            if (failure !== undefined) waiter.fail(failure)
            else waiter.resolve(reason?.kind === 'aborted' ? null : groupReply())
          } else if (!stopped && reason?.kind !== 'aborted') {
            // The round moved on without this member; how its turn ends still reaches the group.
            if (failure !== undefined) void rt.lateRoomFailure?.(id, info, failure)
            else void rt.lateRoomReply?.(id, info, groupReply(), { shown })
          }
        } else if (!retry && speaksInGroup(id, info)) {
          // A turn that failed before it took any input (DSH can turn it down before its
          // first step) never names its call, so the call waiting on this Session fails.
          const inRound = failure !== undefined && info === undefined && rt.failRoomTurn?.(id, failure) === true
          if (failure !== undefined) { if (!inRound) void rt.lateRoomFailure?.(id, info ?? {}, failure) }
          else if (reason?.kind !== 'aborted') void rt.lateRoomReply?.(id, info ?? {}, groupReply(), { shown })
        } else if (!retry && info !== undefined) {
          // Qiao: while the turn's background jobs run, the answer waits for them (qiao/background-jobs.js).
          const holds = failure === undefined && reason?.kind !== 'aborted' && expectsReply(info) && !answersUser(info) && rt.qiaoHoldForJobs?.(id, info, { since: turnSince, resumed: jobsResumed }) === true
          // Qiao: a card of this turn waits for the user too; the turn a job's end opens then
          // holds the work for that card (qiao/waits-user.js).
          if (holds && !rt.groupOwners.has(id)) rt.qiaoHoldForUser?.(id, rt.workOf?.(info), replyText(true), { since: turnSince })
          if (!holds) finish(info, replyText(true))
        }
        for (const request of joined) {
          if (qiaoFolded.has(request)) continue
          if (request.info.role === 'room' && stoppedRoomTurns.delete(request.info.exchangeId)) continue
          // A failed or stopped turn closes the request like any other; a finished
          // one hands it back to the Bot to answer next.
          if (failure !== undefined || reason?.kind === 'aborted') {
            if (request.info.role === 'room') {
              if (failure !== undefined) void rt.lateRoomFailure?.(id, request.info, failure)
            } else answer(request.info, '')
            continue
          }
          void rt.deliver({
            fromId: request.info.senderSessionId,
            toId: rt.selfOf(id),
            sessionId: id,
            text: request.text,
            role: request.info.role,
            exchangeId: request.info.exchangeId,
            ...(request.info.role === 'room' ? { roomId: request.info.roomId, askedBy: request.info.askedBy, note: 'you read this call during your last task; answer it now' } : {}),
            // Qiao: the user's own call or request stays theirs (qiao/local-agents.js).
            ...(request.info.qiaoOwner === true ? { qiaoOwner: true } : {}),
            ...(request.info.senderRoomId ? { fromRoomId: request.info.senderRoomId } : {}),
            deferred: true,
          }).catch(error => rt.warn('ds-bot: deferred request delivery failed: %s', error))
        }
        // Qiao: work whose card's answer came into this turn goes back with it; a retried turn
        // leaves it waiting for the next (qiao/waits-user.js).
        for (const card of cardWorks) {
          if (retry) rt.qiaoUntakeUserWait?.(card.exchangeId)
          else finish(card, replyText(true))
        }
        rt.qiaoJobsTurnEnded?.(id)
        // Qiao: work whose card went without an answer ends (qiao/waits-user.js).
        if (rt.chatOwners.has(id)) rt.qiaoUserWaitSettle?.()
        break
      }
    }
  })

  // What opened a turn of a Bot's own chat, known at its first step. DSH claims the inbox into
  // the first step's agent/pre-step and appends the messages to the log (user/message, above)
  // only after it, so a turn a Bot's message opened had no trigger yet when the hooks of that
  // step read it: in the lab of 2026-11-25 no member's turn got its note (qiao/turn-guide.js,
  // the start of its row in qiao/rows.js), and no lead's turn a reply opened said the reply was
  // in. The trigger is claimed here, before every other hook of the step, by the rule of
  // user/message: the first message that opens the turn decides, the user's (a card's, a
  // schedule's) leaves it to them, a bare handoff package claims nothing. The user/message that
  // follows claims the same source again, which changes nothing.
  ctx.on('agent/pre-step', async (payload, next) => {
    const id = payload?.agent?.id
    const entry = id === undefined || payload.step !== 1 || !rt.chatOwners?.has(id) ? undefined : live.get(id)
    if (entry?.turn !== undefined && entry.info === undefined && entry.opened !== true && entry.userOpened !== true) {
      for (const message of Array.isArray(payload.messages) ? payload.messages : []) {
        const source = message?.source
        if (source?.kind === 'schedule' && scheduleNotice(textOf(message.content))) continue
        // Qiao: the answer to a card that work waits on takes the work up (qiao/waits-user.js).
        if (source?.kind === REPLY_KIND) takeUserWait(id, entry, { callId: source.callId })
        else if (source?.kind === 'user') takeUserWait(id, entry, { typed: textOf(message.content) })
        if (source?.kind === 'user' || source?.kind === REPLY_KIND || source?.kind === 'schedule') break
        if (source?.kind !== SOURCE_KIND || (source.handoff === true && source.resume !== true)) continue
        claimTrigger(id, entry, source)
        break
      }
    }
    return next()
  })

  Object.assign(rt, { live, liveOf, roomWaiters, roomProgress, roomInbox, activityView, workView, roomWorkView, turnsView, steeredView, callDetail, callDetailShown, doingOf, stopRoomTurn, releaseBot, hasSubagents, subagentCount, stopSubagents })
}

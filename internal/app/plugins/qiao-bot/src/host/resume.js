// Resume: Bot work that Qiao dropped when it closed or restarted. DSH closes
// a turn it never finished as interrupted when the Session next opens, and a clean
// shutdown also cancels the messages still waiting in a Session's inbox; nothing would
// ever run either again, and whoever waited for them was not told. Qiao notes each
// running Bot turn and each message it delivers until a turn takes it up, in
// inflight.json; what is still noted at the next start is picked up once.
//
// A turn that ends while Qiao is not watching it (the plugin reloaded, DSH went on)
// is settled from the Session's durable log: an answer that was produced goes to the Bot
// that waits for it, and an outcome that cannot be read is said to be unknown. The
// request itself is never sent again there.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HISTORY_TIMEOUT_MS, MESSAGE_INLINE_MAX, REPLY_KIND, SOURCE_KIND } from './constants.js'
import { answerSender, failureLine, turnFailure } from './turns.js'
import { sessionEvents } from './session-events.js'
import { textOf } from './text.js'

// Long enough for DSH to finish opening its workspaces after a start.
export const RESUME_DELAY_MS = 3000
// Work a group still owes a reply on is told cut off after a restart only when it is younger than
// this; older work goes without a word (settleGroupPosts).
export const GROUP_POST_TOLD_MS = 6 * 60 * 60 * 1000

export const resumeText = record => [
  'Qiao restarted while you were working on this, so your last turn stopped before it finished.',
  record.approval ? `You were waiting for the user's approval to run ${record.approval.tool || 'a tool'}${record.approval.reason ? ` (${record.approval.reason})` : ''}; that request is gone, so ask again if you still need it.` : '',
  'Check what is already done (files, commands, messages) before you repeat anything, then finish the task and give your reply.',
].filter(Boolean).join(' ')

export const stoppedText = (name, how = 'was cut off by a Qiao restart twice while working on your message, and did not pick it up again') => `${name} ${how}. It may have done part of the work. Check what is already done before you hand it out again, and tell the user if it matters.`
const ORPHAN_HOW = 'stopped working on your message when Qiao restarted, and nothing picked it up again'

// The turns of a Session's durable log, each with the exchanges it took up, what it
// said and how it ended.
export function turnsOf(events) {
  const turns = []
  let current
  for (const event of events) {
    if (event.type === 'turn/start') {
      current = { turn: event.data?.turn, took: [], cards: [], texts: [], reason: undefined }
      turns.push(current)
      continue
    }
    if (current === undefined) continue
    if (event.type === 'user/message') {
      const source = event.data?.source
      if (source?.exchangeId !== undefined) current.took.push(source)
      // Qiao: the card a user's answer names (qiao/waits-user.js).
      if (source?.kind === REPLY_KIND && typeof source.callId === 'string') current.cards.push(source.callId)
      continue
    }
    if (event.type === 'assistant/message') {
      const text = textOf(event.data?.message?.content)
      if (text !== '') current.texts.push(text)
      continue
    }
    if (event.type === 'turn/end') current.reason = event.data?.reason
  }
  return turns
}

// The last turn that took up an exchange: what it said and how it ended.
export function turnOf(events, exchangeId) {
  const turns = turnsOf(events)
  for (let at = turns.length - 1; at >= 0; at -= 1) {
    if (turns[at].took.some(source => source.exchangeId === exchangeId)) return turns[at]
  }
  return undefined
}

// Whether a Session already holds the answer to an exchange.
export function answeredIn(events, exchangeId) {
  return events.some(event => event.type === 'user/message' && event.data?.source?.replyTo === exchangeId)
}

// The trigger fields a resumed turn needs to answer the same sender.
const triggerOf = info => ({
  role: info.role,
  ...(info.exchangeId ? { exchangeId: info.exchangeId } : {}),
  ...(info.senderSessionId ? { senderSessionId: info.senderSessionId } : {}),
  ...(info.roomId ? { roomId: info.roomId } : {}),
  ...(info.work ? { work: info.work } : {}),
  ...(info.audience ? { audience: info.audience } : {}),
  ...(info.askedBy ? { askedBy: info.askedBy } : {}),
  ...(info.senderRoomId ? { senderRoomId: info.senderRoomId } : {}),
})

const readNotes = (file) => {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const object = value => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {})
    return { turns: object(parsed?.turns), queued: object(parsed?.queued) }
  } catch {
    return { turns: {}, queued: {} }
  }
}

export function install(rt) {
  const { ctx, home } = rt
  const file = join(home, 'inflight.json')
  // Work opened before this moment belongs to an earlier run (settleGroupPosts).
  const startedAt = Date.now()
  // Groups whose members' turns this start picked up again (settleGroupPosts).
  const resumedRooms = new Set()

  // What the last run left; read before this run notes anything.
  let interrupted = readNotes(file)

  /** @type {Record<string, {botId:string, roomId?:string, since:number, trigger?:any, approval?:{tool:string, reason:string}, resumed?:boolean}>} */
  let turns = {}
  // A new delivery can persist before recovery runs; it must keep the old queue.
  /** @type {Record<string, {at:number, args:any}[]>} deliveries no turn has taken up, by Session */
  let queued = interrupted.queued
  let writing = Promise.resolve()
  let stopped = false
  let latest
  let due = false
  const persist = () => {
    // Only the host that saves the team runs its work again.
    if (stopped || rt.readOnly() !== undefined) return
    latest = JSON.stringify({ turns, queued })
    // One write waits at a time and takes the latest notes, so a busy round does not
    // write the file once per change.
    if (due) return
    due = true
    // Written in place: a rename over the file fails on Windows while anything reads
    // it, and a torn write only loses what one restart would pick up.
    writing = writing.then(async () => {
      due = false
      const snapshot = latest
      await mkdir(home, { recursive: true })
      await writeFile(file, snapshot, 'utf8')
    }).catch(error => rt.warn('ds-bot: noting running turns failed: %s', error))
  }
  const update = (id, change) => {
    const next = change(turns[id])
    if (next === turns[id]) return
    turns = { ...turns }
    if (next === undefined) delete turns[id]
    else turns[id] = next
    persist()
  }
  const forgetQueued = (exchangeId) => {
    for (const [sessionId, list] of Object.entries(queued)) {
      const at = list.findIndex(item => item.args.exchangeId === exchangeId)
      if (at === -1) continue
      const rest = list.toSpliced(at, 1)
      queued = { ...queued }
      if (rest.length === 0) delete queued[sessionId]
      else queued[sessionId] = rest
      persist()
      return
    }
  }

  const deliver = rt.deliver
  rt.deliver = async (args) => {
    const noted = { ...args, exchangeId: args.exchangeId ?? randomUUID() }
    const sessionId = noted.sessionId ?? rt.chatOf(noted.toId)
    // Noted before it is sent: a turn may take it up before the send returns. Notes
    // are kept whole; nothing waits out a delivery silently.
    queued = { ...queued, [sessionId]: [...(queued[sessionId] ?? []), { at: Date.now(), args: noted }] }
    persist()
    try {
      return await deliver(noted)
    } catch (error) {
      // A delivery that never reached the inbox stays noted: the next start sends
      // it again. One whose Bot is gone is dropped, since it can never be sent.
      if (rt.botOf(noted.toId) === undefined) forgetQueued(noted.exchangeId)
      throw error
    }
  }

  // What a Session was sent and no turn has read yet.
  rt.unreadOf = sessionId => (queued[sessionId] ?? []).map(item => item.args)
  rt.forgetDelivery = forgetQueued

  // A message is done with once a turn takes it up, or once it leaves the inbox untaken
  // while Qiao runs: the user stopped the Bot, or Qiao moved or withdrew it.
  ctx.on('agent/inbox/discarded', ({ message } = {}) => {
    if (message?.source?.kind === SOURCE_KIND && message.source.exchangeId) forgetQueued(message.source.exchangeId)
  })
  // Exchanges a turn took up since this start, until the resends are done, so a resend
  // never repeats one.
  let taken = Object.keys(interrupted.queued).length > 0 ? new Set() : undefined
  // The first turn event of each Session since this start, until the noted turns are
  // picked up. A turn that ends, or still runs, before one starts here outlived the
  // last run: only Qiao restarted (the plugin reloaded) and DSH went on.
  let firstTurn = Object.keys(interrupted.turns).length > 0 ? new Map() : undefined
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    if ((event.type === 'turn/start' || event.type === 'turn/end') && firstTurn?.has(id) === false) {
      firstTurn.set(id, { type: event.type, turn: event.data?.turn, reason: event.data?.reason })
    }
    if (event.type === 'user/message' && event.data?.source?.kind === SOURCE_KIND && event.data.source.exchangeId) {
      taken?.add(event.data.source.exchangeId)
      forgetQueued(event.data.source.exchangeId)
    }
    if (!rt.isBotSession(id)) return
    switch (event.type) {
      case 'turn/start': {
        const owner = rt.groupOwners.get(id)
        const botId = owner?.botId ?? rt.chatOwners.get(id)
        // Qiao: a card's answer logged before the turn started took up work waiting for the user
        // already (turns.js, installed earlier): that work is the turn's trigger (qiao/waits-user.js).
        const info = rt.live.get(id)?.info
        update(id, () => ({ botId, ...(owner ? { roomId: owner.roomId } : {}), since: event.time ?? Date.now(), ...(info?.qiaoUserAnswered === true ? { trigger: triggerOf(info) } : {}) }))
        break
      }
      case 'user/message': {
        // turns.js, installed earlier, has already claimed the turn's trigger. Qiao: a card's
        // answer that took up work waiting for the user is that work's trigger (qiao/waits-user.js).
        const info = rt.live.get(id)?.info
        if (event.data?.source?.kind !== SOURCE_KIND && !((event.data?.source?.kind === REPLY_KIND || event.data?.source?.kind === 'user') && info?.qiaoUserAnswered === true)) break
        update(id, record => (record === undefined || record.trigger !== undefined || info === undefined ? record
          : { ...record, trigger: triggerOf(info), ...(info.resumed ? { resumed: true } : {}) }))
        break
      }
      case 'turn/end': {
        // DSH stops every turn as it shuts down; that one is picked up at the next start.
        const reason = event.data?.reason
        if (reason?.kind === 'aborted' && reason.reason?.kind === 'disposed') break
        update(id, () => undefined)
        break
      }
    }
  })

  // An approval the restart drops is named when the turn is picked up.
  rt.noteApproval = (sessionId, approval) => update(sessionId, record => (record === undefined ? record
    : approval === undefined ? (({ approval: _, ...rest }) => rest)(record) : { ...record, approval }))

  async function resumeTurn(sessionId, record) {
    const bot = rt.botOf(record.botId)
    if (bot === undefined) return
    // Qiao: a member Bot's work cut off more than a day ago is not picked up by itself (qiao/resume-stale.js).
    if (await rt.qiaoResumeStale?.(sessionId, record, bot) === true) return
    // Qiao: when the cut-off turn began, so the outward gate checks what that turn ran (qiao/outward.js, F7).
    rt.qiaoResumedFrom?.(bot.id, record.since)
    // Qiao: the user's last words nobody answered open the pick-up (qiao/resume-stale.js, light framework only).
    const words = record.resumed ? undefined : await rt.qiaoResumeUserWords?.(sessionId, record, bot)
    const text = typeof words === 'string' && words !== '' ? `${words}\n\n${resumeText(record)}` : resumeText(record)
    if (record.roomId !== undefined) {
      const room = rt.roomOf(record.roomId)
      if (room === undefined || !room.members.includes(bot.id)) return
      await rt.postToRoom(room, bot, '', { resumed: true, quiet: true, ...(record.resumed ? { again: true } : {}) })
      if (!record.resumed) resumedRooms.add(room.id)
      // A turn already picked up once and cut off again stays stopped: a restart loop
      // must not run it forever. Qiao: its row did not get done (qiao/steps.js).
      if (record.resumed) {
        rt.qiaoSeatCut?.(sessionId)
        return
      }
      await rt.deliver({ toId: bot.id, sessionId: room.sessions?.[bot.id] ?? sessionId, role: 'room', roomId: room.id, note: 'picking up after a restart', resumed: true, text, ...(record.trigger?.askedBy ? { askedBy: record.trigger.askedBy } : {}) })
      return
    }
    if (record.resumed) {
      settleStopped(sessionId, record, bot)
      return
    }
    // Qiao: work that waits on a card is not picked up while the card is up, and goes back once,
    // told so, when the card's answer did not survive the restart (qiao/waits-user.js).
    if (record.trigger !== undefined && await rt.qiaoResumeUserWait?.(sessionId, rt.workOf(record.trigger)) === true) return
    const trigger = record.trigger
    if ((trigger?.role === 'request' || trigger?.role === 'stopped') && trigger.senderSessionId && trigger.audience !== 'user' && rt.botOf(trigger.senderSessionId)) {
      // The sender still waits for this turn's answer, so it goes on under the same exchange.
      await rt.deliver({ fromId: trigger.senderSessionId, toId: bot.id, role: trigger.role, ...(trigger.exchangeId ? { exchangeId: trigger.exchangeId } : {}), ...(trigger.senderRoomId ? { fromRoomId: trigger.senderRoomId } : {}), resumed: true, text })
      return
    }
    // A turn that went on with work another Bot asked for still owes that Bot its answer.
    await rt.deliver({ toId: bot.id, role: 'resume', resumed: true, text, ...(trigger?.work ? { work: trigger.work } : {}) })
  }

  // A turn picked up once and cut off again stays stopped, so a restart loop cannot
  // run it forever. The work another Bot gave it is settled all the same: otherwise
  // that Bot, and the user's request above it, wait for an answer that never comes
  // (2026-11-09: two restarts a few seconds apart left 小巧 "waiting for others to
  // hand back work" and 若溪 "queued" all afternoon, though the work was redone).
  function settleStopped(sessionId, record, bot) {
    const workId = record.trigger === undefined ? undefined : rt.workOf(record.trigger)
    if (!rt.ownsWork(bot.id, workId)) return
    const asker = rt.workAsker(workId)
    if (asker?.senderSessionId === undefined || rt.botOf(asker.senderSessionId) === undefined) return
    // Qiao: its row did not get done; the answer only says it was cut off (qiao/steps.js).
    rt.qiaoRowFailing?.(workId, 'restart')
    answerSender(rt, sessionId, asker, stoppedText(bot.name))
    rt.qiaoInsightsNote?.('settledByCheck')
  }

  // Where a queued note goes now: its Session if it still is one, else the
  // current Session of its Bot, or of its group when the message went to one.
  const sessionFor = (sessionId, args) => (rt.isBotSession(sessionId) ? sessionId
    : args?.roomId === undefined ? rt.chatOf(args?.toId) : rt.roomOf(args.roomId)?.sessions?.[args.toId])

  // A hard stop keeps the inbox, which the Session runs once it wakes; only what DSH
  // cancelled is sent again. The notes stay queued until a turn takes the messages
  // up, so a send that fails here, or a Session that cannot be opened, leaves them
  // for the next start instead of losing them.
  async function resendQueued(sessionId, list) {
    const fresh = list.filter(item => rt.botOf(item.args?.toId) !== undefined
      && sessionFor(sessionId, item.args) !== undefined && taken?.has(item.args.exchangeId) !== true)
    if (fresh.length === 0) return
    const target = sessionFor(sessionId, fresh[0].args)
    const agent = await rt.resolveAgent(target)
    const waiting = new Set([...(agent.inbox?.nextStep ?? []), ...(agent.inbox?.nextTurn ?? [])].map(message => message.source?.exchangeId))
    for (const { args } of fresh) {
      if (waiting.has(args.exchangeId)) continue
      if (taken?.has(args.exchangeId) === true) {
        forgetQueued(args.exchangeId)
        continue
      }
      // A request that waited through a restart reaches its target late: the work
      // it is for is marked, so the answer that comes back says so.
      if (args.role === 'request' || args.role === 'stopped') rt.lateWork?.(args.exchangeId)
      await deliver({ ...args, sessionId: sessionFor(sessionId, args), steer: false, resent: true })
        .catch(error => rt.warn('ds-bot: sending again what %s was sent failed: %s', sessionId, error))
    }
  }

  // A Session's durable log, as DSH keeps it: what happened there, and what it said.
  // Undefined when this DSH cannot read it, or when the Session is gone.
  const logOf = sessionId => sessionEvents(ctx, sessionId, HISTORY_TIMEOUT_MS, rt.warn)

  // A turn that ended while Qiao was not watching it: its answer may exist and never
  // have gone to the Bot that waits for it. The Session's durable log says what it did;
  // the work it was for is settled once, the way a finished turn settles it.
  async function reconcileEnded(sessionId, record, ended) {
    const trigger = record.trigger
    if (trigger === undefined) return
    const workId = rt.workOf(trigger)
    if (!rt.ownsWork(record.botId, workId)) return
    const exchangeId = trigger.exchangeId
    const asker = rt.workAsker(workId)
    const sender = asker?.senderSessionId
    if (exchangeId === undefined || sender === undefined || rt.botOf(sender) === undefined) return
    const name = rt.botOf(rt.selfOf(sessionId))?.name ?? 'The other Bot'
    // DSH stopped that turn as it shut down: it is picked up at the next start.
    if (ended.reason?.kind === 'aborted' && ended.reason.reason?.kind === 'disposed') {
      update(sessionId, () => record)
      return
    }
    const events = await logOf(sessionId)
    if (events === undefined) {
      // The record of that work cannot be read: whether it answered cannot be
      // established. The sender is told that, and the work is not run again.
      const why = 'the record of that work could not be read'
      const text = `${name} could not answer your message: ${why}, so what it did is unknown (its session is ${sessionId}). It may have done part of the work. Tell the user if it matters; do not run the work again without asking.`
      const room = rt.roomOf(rt.groupOwners.get(sessionId)?.roomId)
      rt.noteFailure?.({
        level: 'warn',
        source: 'turn',
        text: `the result of the work ${name} was given is unknown`,
        bot: name,
        where: room === undefined ? 'own chat' : `group "${room.name}"`,
        sessionId,
      })
      answerSender(rt, sessionId, asker, text)
      return
    }
    // Qiao: the turn a card's answer opened took the work up, with no exchange of its own in the
    // log; the card's turn before it said only what it asked (qiao/waits-user.js).
    const claimed = rt.qiaoUserWaitTurn?.(workId)
    // A turn on what the user typed beside a card that stayed up only talked: the turn the card's
    // answer opened after it answers, if there is one; else the work waits on its card again.
    const kept = rt.qiaoUserWaitKept?.(workId)
    let answerTurn
    if (kept !== undefined) {
      answerTurn = turnsOf(events).find(entry => typeof entry.turn === 'number' && entry.turn > claimed && entry.cards.some(id => kept.includes(id)))
      if (answerTurn === undefined) {
        rt.qiaoUntakeUserWait?.(workId)
        return
      }
      rt.qiaoUserWaitAnswered?.(workId)
    }
    const turn = answerTurn ?? (claimed === undefined ? undefined : turnsOf(events).find(entry => entry.turn === claimed)) ?? turnOf(events, exchangeId)
    // The request was never taken up: it is still waiting, and the delivery that is
    // waiting for it keeps what it had.
    if (turn === undefined) return
    const said = turn.texts.join('\n\n')
    // The answer went up in another run: the work closes with what it said, and
    // nothing is sent twice.
    const back = rt.roomOf(asker.senderRoomId)?.sessions?.[sender]
    const sent = await logOf(back ?? rt.chatOf(sender))
    if (sent !== undefined && answeredIn(sent, workId)) {
      rt.closeWork?.(workId, name, rt.answerText(workId, said, name))
      return
    }
    const reason = turn.reason
    // A turn that went on to a fresh part goes on there; it is not settled here.
    if (reason?.kind === 'blocked') return
    // The turn was cut off before it finished: the work is picked up again, as after
    // a restart that cut it off.
    if (reason === undefined || reason.kind === 'interrupted') {
      await resumeTurn(sessionId, record)
      return
    }
    if (reason.kind === 'error') {
      const failure = turnFailure(reason.error)
      rt.qiaoRowFailing?.(workId, 'error')
      answerSender(rt, sessionId, asker, `${name} could not answer your message: its model call failed (${failureLine(failure)}). Tell the user if it matters; do not retry right away.`)
      return
    }
    if (reason.kind === 'aborted') {
      // The turn was stopped before it could answer: the sender is told, as it is told
      // when Qiao watches the turn end.
      rt.qiaoRowFailing?.(workId, 'stopped')
      answerSender(rt, sessionId, asker, `${name} was stopped before it could answer your message.`)
      return
    }
    // Qiao: a card of its chat put up in that turn waits for the user, so the work does too
    // (qiao/waits-user.js): the turn's words asked for it and are no answer.
    if (rt.qiaoHoldForUser?.(sessionId, workId, said, { since: record.since }) === true) return
    // The turn ended with what it said: the answer goes up the way a finished turn's
    // does, with the results that came back for it and the text it held. A work that
    // still waits for what it handed on keeps its part until that comes back.
    if (rt.waitsWork(workId)) {
      rt.holdWork(workId, said)
      return
    }
    const text = rt.answerText(workId, said, name)
    const long = text.length > MESSAGE_INLINE_MAX ? await rt.attachLong(text, `Answer from ${name}.txt`) : undefined
    answerSender(rt, sessionId, asker, text, long)
  }

  async function resumeAll() {
    await rt.load()
    if (rt.readOnly() !== undefined) return
    const { turns: noted, queued: dropped } = interrupted
    interrupted = { turns: {}, queued: {} }
    // What the last run still had on the way is noted again first, under the
    // Session it would go to now: nothing is cleared before it is handed over.
    // A Bot that is gone takes its notes with it; what a turn already read here
    // is done with.
    const pending = queued
    queued = {}
    for (const [oldId, list] of Object.entries(pending)) {
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (item?.args?.exchangeId === undefined || taken?.has(item.args.exchangeId) === true || rt.botOf(item.args.toId) === undefined) continue
        const key = sessionFor(oldId, item.args) ?? oldId
        queued = { ...queued, [key]: [...(queued[key] ?? []), item] }
      }
    }
    persist()
    // Agents and inboxes are read before anything wakes their Sessions.
    const cut = []
    for (const [sessionId, record] of Object.entries(noted)) {
      const first = firstTurn.get(sessionId)
      if (first?.type === 'turn/end') {
        // The turn ended while Qiao was not watching it: what it did is settled from
        // the Session's durable log.
        await reconcileEnded(sessionId, record, first).catch(error => rt.warn('ds-bot: settling the work of %s failed: %s', sessionId, error))
        continue
      }
      // Still running: noted again, as if it had started here.
      if (first === undefined && (await rt.resolveAgent(sessionId).catch(() => undefined))?.status === 'running') update(sessionId, () => record)
      else cut.push([sessionId, record])
    }
    firstTurn = undefined
    for (const [sessionId, list] of Object.entries(dropped)) {
      if (!Array.isArray(list)) continue
      await resendQueued(sessionId, list).catch(error => rt.warn('ds-bot: sending again what %s was sent failed: %s', sessionId, error))
    }
    taken = undefined
    for (const [sessionId, record] of cut) {
      await resumeTurn(sessionId, record).catch(error => rt.warn('ds-bot: picking up the turn of %s failed: %s', sessionId, error))
    }
  }

  // Work no turn will ever answer: given to a Bot whose turn on it was cut off, and
  // since then neither running, nor waiting in a queue, nor noted to be picked up.
  // The pick-up above covers what this host saw stop; this covers what it can no
  // longer see (2026-11-09: 若溪's work stayed open all afternoon after two quick
  // restarts, so 小巧 showed "waiting for others" and 若溪 "queued"). Checked once a
  // start, after the pick-up, from the Sessions' durable logs; the asker is told the
  // way a stopped turn tells it, and decides what to do.
  async function settleOrphans() {
    await rt.load()
    if (rt.readOnly() !== undefined) return
    await settleGroupPosts()
    const waiting = new Set(Object.values(queued).flatMap(list => (Array.isArray(list) ? list : []).map(item => item?.args?.exchangeId)))
    for (const [workId, work] of Object.entries(rt.state.works ?? {})) {
      if (work?.root === true || work.room !== undefined || work.remote !== undefined || (work.open?.length ?? 0) > 0) continue
      if (waiting.has(workId) || rt.state.qiaoHeld?.[workId] !== undefined) continue
      const bot = rt.botOf(work.to)
      if (bot === undefined || rt.botOf(work.from) === undefined) continue
      const sessionId = rt.chatOf(bot.id)
      if (sessionId === undefined || turns[sessionId] !== undefined || rt.live?.get(sessionId)?.turn !== undefined) continue
      const events = await logOf(sessionId)
      if (events === undefined) continue
      const reason = turnOf(events, workId)?.reason
      const cut = reason?.kind === 'interrupted' || (reason?.kind === 'aborted' && reason.reason?.kind === 'disposed')
      if (!cut) continue
      // Read again: the log was read while other work went on.
      if (rt.state.works?.[workId] === undefined || turns[sessionId] !== undefined || rt.live?.get(sessionId)?.turn !== undefined) continue
      const asker = rt.workAsker(workId)
      if (asker?.senderSessionId === undefined) continue
      rt.qiaoRowFailing?.(workId, 'restart')
      answerSender(rt, sessionId, asker, stoppedText(bot.name, ORPHAN_HOW))
      rt.qiaoInsightsNote?.('settledByCheck')
    }
  }

  // Replies a Bot waits for from a group (post_to_group with report_back while it works for
  // another Bot, tools.js): the work is the group's (`room`, no `to`) and only the round that
  // took the post in answers it (groups.js reportRound). Rounds live in memory, so one a stop
  // ended (an app quit or update, a workspace switch: each kills DSH) never reports, and the
  // poster, the Bot above it and the user's request waited for good: qiao/rows.js counts such
  // work as at work while it is open, and settleOrphans above passes over group work. Each one
  // from before this start is answered now with what is known: the round was cut off, and what
  // the members said is in the group.
  async function settleGroupPosts() {
    // A round keeps the work its opening posts wait on (`subs`), and that of posts it took in while
    // it ran (`reports`).
    const inRound = id => [...(rt.roomProgress?.values?.() ?? [])].some(round => (round.subs ?? []).includes(id) || (round.reports ?? []).some(report => report.post?.sub === id))
    // The post itself may still be on its way: in the group Session's inbox (a hard stop keeps
    // it), or taken in and waiting for the next round there.
    const onItsWay = async (id, roomId) => {
      if ((rt.roomInbox?.get?.(roomId) ?? []).some(item => item?.sub === id)) return true
      const agent = await rt.resolveAgent(roomId).catch(() => undefined)
      return [...(agent?.inbox?.nextTurn ?? []), ...(agent?.inbox?.nextStep ?? [])].some(message => message?.source?.sub === id)
    }
    for (const [id, work] of Object.entries(rt.state.works ?? {})) {
      if (work?.room === undefined || work.to !== undefined || work.root === true || !(work.at < startedAt) || inRound(id)) continue
      if (rt.roomOf(work.room) !== undefined && await onItsWay(id, work.room)) continue
      // Read again: the inbox was read while other work went on.
      if (rt.state.works?.[id] === undefined || inRound(id)) continue
      // Qiao: its step did not get done (qiao/steps.js).
      rt.qiaoRowFailing?.(id, 'restart')
      const poster = rt.botOf(work.from)
      // Long over (such work left by versions before this check): it goes without a word, so the
      // first start with the check does not wake Bots on work from days ago.
      if (poster === undefined || !(startedAt - (work.at ?? 0) < GROUP_POST_TOLD_MS)) {
        rt.dropWork?.(id)
        continue
      }
      const room = rt.roomOf(work.room)
      const where = room === undefined ? 'the group' : `"${room.name}"`
      const picked = resumedRooms.has(work.room)
        ? ' Members whose turns there the restart cut off picked them up again and post their results in the group when done: do not post the work again; read the group for what they post.'
        : ' Check what got done before you post the work again, and tell the user if it matters.'
      const text = `Qiao restarted while ${where} worked on your post, so the members' replies to it were not collected and do not come back to you. What they posted is in the group (read_group_chat shows it).${picked}`
      const parent = rt.closeWork(id, `Group ${where}`, text)
      // Nothing waits for the answer any more: nobody is told.
      if (parent === undefined) continue
      await rt.deliver({ toId: poster.id, role: 'report', ...(room !== undefined ? { roomId: room.id } : {}), text, work: parent, replyTo: id })
        .catch(error => rt.warn('ds-bot: telling %s its group post was cut off failed: %s', poster.name, error))
      rt.qiaoInsightsNote?.('settledByCheck')
    }
  }

  ctx.effect(() => {
    const pending = Object.keys(interrupted.turns).length > 0 || Object.keys(interrupted.queued).length > 0
    const pickUp = async () => {
      if (pending) await resumeAll().catch(error => rt.warn('ds-bot: picking up interrupted work failed: %s', error))
      if (!stopped) await settleOrphans().catch(error => rt.warn('ds-bot: settling work nobody runs failed: %s', error))
      // Qiao: rows cut off by the restart that nothing picked up end now (qiao/steps.js).
      if (!stopped) rt.qiaoResumeDone?.()
    }
    const timer = setTimeout(() => void (async () => {
      await rt.load()
      // Another host holds the team (store.js): the pick-up waits until this one takes it
      // over. A restart whose old dsh still held the lock otherwise left the interrupted
      // turns stopped for good (Qiao 2026-12-09).
      if (rt.heldElsewhere?.() === true && rt.whenWritable !== undefined) {
        rt.whenWritable(() => { if (!stopped) void pickUp() })
        return
      }
      await pickUp()
    })().catch(error => rt.warn('ds-bot: picking up interrupted work failed: %s', error)), RESUME_DELAY_MS)
    timer.unref?.()
    // What the turns stopped by this shutdown left stays as last noted.
    return () => {
      stopped = true
      clearTimeout(timer)
      return writing
    }
  }, 'ds-bot: resume interrupted turns')
}

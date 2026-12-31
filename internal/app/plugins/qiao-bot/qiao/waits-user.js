// Work for another Bot that stops on the user (feedback 2026-11-26, 备案查询).
//
// A Bot doing work another Bot asked for may need the user: a question card (ask_user), a
// browser hand-over for a captcha or a login (browser_tab_handoff), the password card. Each
// puts a card in the Bot's own chat and ends its turn; the user's answer arrives as their
// next message there. Until now the turn's end was taken for the answer: "小满 finished
// without a reply." went up to 小巧, the work closed and the task with it, and the turn the
// user's answer opened was the user's own, so what the Bot found after the captcha stayed in
// its chat and never reached 小巧, who never reported.
//
// Here (turns.js calls these):
// - A turn that does such work and ends on a card of its own chat put up in that turn (or
//   still waiting from the last time it held this work) holds the work for the user
//   (`work.user` in state.works, so a restart waits on). The work stays open: nothing goes
//   up, the row says 等用户 (qiao/steps.js), the task stays open. The lead of the user's
//   request (or the asker, when the work belongs to no request) hears it once, as a
//   progress note of the host, so it can tell the user where the card is. A turn whose
//   answer waits for its background jobs notes its card the same way, so the turn a job's end
//   opens does not answer while the card is up.
// - The turn the card's answer opens (or comes into) takes the work up again: what it ends
//   with goes to the asker as the work's answer, the same way a request's turn answers. The
//   work keeps its mark until then, so a restart in that turn picks it up again (resume.js).
//   The first text the user types there while a question card is up counts as its answer too
//   (an ask_user card takes typed answers): the same path, with the text in the turn's note.
//   Beside a browser hand-over the same: the card goes with what they type, the browser is the
//   Bot's again, and the turn is told so (`qiaoBrowserBack`). Beside a password card what they
//   type is a turn of the work too, but the card stays (it is the way to fill the field):
//   that turn (`kept`) only talks, and the work waits on the card after it, also when its model
//   call fails; the user stopping it gives the work up, and its card goes. An answer that lands in a turn something else
//   opened goes back with that turn's end too; a card that is gone with nothing to take its
//   work up sends the work back to the Bot after a while, so no work waits on a card that is
//   not there.
// - A card closed without an answer (the composer's ×), or one another card took the place of,
//   ends the work with a line saying so. A stop or a withdrawal drops the work and its card
//   (drop_queued, the board); a deleted Bot's work goes with it (handoffs.js forgetBot).
// - Each such work goes back once, whatever path ends it.
//
// Only a Bot's own chat, for work a Bot on this computer asked for: a card in a group is
// answered in the group (groups.js), and its work goes on with the group's round; work from
// the user's other computer answers there at once and shows its card there
// (qiao/remote-work.js).
import { SOURCE_KIND } from '../src/host/constants.js'

export const WAITS_USER_NOTE = 'waits-user'

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

export function install(rt) {
  const { state } = rt
  const works = () => state.works ?? {}
  const save = () => void rt.save().catch(error => rt.warn('ds-bot: work waiting for the user not saved: %s', error))
  const nameOf = id => rt.botOf(id)?.name

  // The card a Session waits on, when it is one of a Bot's own chat.
  const cardOf = sessionId => (rt.chatOwners?.has(sessionId) ? state.questions?.[sessionId] : undefined)
  const waiting = botId => Object.entries(works())
    .filter(([, work]) => work.user !== undefined && work.to === botId)
    .sort(([, a], [, b]) => (b.user.at ?? 0) - (a.user.at ?? 0))

  // The Bot that talks to the user about this work: the lead of the request it belongs to,
  // else the Bot that asked for it when it asked outside any work.
  function toldOf(workId) {
    const seen = new Set()
    let id = workId
    while (works()[id]?.parent !== undefined && works()[works()[id].parent] !== undefined && !seen.has(id)) {
      seen.add(id)
      id = works()[id].parent
    }
    const top = works()[id]
    if (id !== workId && top?.root === true && rt.botOf(top.to) !== undefined) return { toId: top.to, work: id }
    const work = works()[workId]
    if (id === workId && work?.from !== undefined && rt.botOf(work.from) !== undefined) {
      const back = rt.roomOf(work.fromRoom)?.sessions?.[work.from]
      return { toId: work.from, ...(back ? { sessionId: back } : {}) }
    }
    return undefined
  }

  function tell(sessionId, workId, card) {
    const to = toldOf(workId)
    if (to === undefined) return
    const name = nameOf(rt.selfOf(sessionId)) ?? 'The other Bot'
    const work = works()[workId]
    const asker = nameOf(work?.from)
    const what = card.handoff !== undefined
      ? `handed its browser to the user and waits for them to finish a step there (${card.handoff.reason ?? 'other'}${card.handoff.site ? `, ${card.handoff.site}` : ''})`
      : card.credential !== undefined ? 'waits for the user to fill in a sign-in card' : 'waits for the user to answer a card'
    const said = flat(work?.held ?? '')
    const text = [
      `${name} has not finished the work ${asker && to.toId !== work.from ? `${asker} handed it` : 'you handed it'}: it ${what}, in ${name}'s own chat. The card says: "${clip(flat(card.question), 200)}"${card.detail ? ` — ${clip(flat(card.detail), 300)}` : ''}`,
      said !== '' ? `What ${name} said with it: "${clip(said, 300)}"` : '',
      `Its answer comes to you here by itself once the user has answered that card and ${name} has gone on. Until then this work is not done.`,
    ].filter(Boolean).join('\n\n')
    void rt.deliver({ ...to, role: 'progress', note: WAITS_USER_NOTE, byHost: true, text })
      .catch(error => rt.warn('ds-bot: telling that %s waits for the user failed: %s', name, error))
  }

  // Cards of a Bot's own chat the user answered (channel.js claims a card before its answer
  // reaches the inbox), per Session, the last one: a card answered before the turn that put it
  // up has ended still holds that turn's work.
  // Kept on the work that waits on it too (`answered`), so a reload still knows.
  const answeredCards = new Map()
  rt.qiaoCardTaken = (sessionId, card) => {
    if (!rt.chatOwners?.has(sessionId) || typeof card?.id !== 'string' || card.roomId !== undefined) return
    answeredCards.set(sessionId, card)
    if (answeredCards.size > 200) answeredCards.delete(answeredCards.keys().next().value)
    for (const work of Object.values(works())) {
      if (work?.user?.card !== card.id) continue
      work.user.answered = { id: card.id, ...(card.callId ? { callId: card.callId } : {}), ...(typeof card.askedAt === 'number' ? { askedAt: card.askedAt } : {}) }
      save()
    }
  }
  const answeredOf = (sessionId, work) => answeredCards.get(sessionId) ?? (work?.user?.answered?.id === work?.user?.card ? work?.user?.answered : undefined)

  /**
   * turns.js, at the end of a turn that does work `workId` another Bot asked for, which would
   * now answer (or holds its answer for background jobs): whether the work waits for the user
   * instead, on a card of the Session's own chat that this turn put up (`since` its start) or
   * that it already waited on. `reply`: what the turn said, kept as the work's last words.
   */
  rt.qiaoHoldForUser = (sessionId, workId, reply, { since } = {}) => {
    const work = works()[workId]
    if (work === undefined) return false
    const open = cardOf(sessionId)
    // Answered already, while the turn that put it up was still ending: its answer opens the next turn.
    const early = open === undefined ? answeredOf(sessionId, work) : undefined
    const card = open ?? early
    if (card === undefined || card.roomId !== undefined || typeof card.id !== 'string') return false
    if (rt.ownsWork?.(rt.selfOf(sessionId), workId) !== true) return false
    // Work from the user's other computer answers there at once, and its card shows there
    // (qiao/remote-work.js): not held here.
    if (work.remote !== undefined || rt.botOf(work.from) === undefined) return false
    // The same card still up: it waits on, also after a turn on what the user typed while the
    // browser or the password card stayed in their hands (`kept`).
    // Or the card was answered while that turn ran: its answer opens the next turn, which takes
    // the work up.
    const again = work.user?.card === card.id && (work.user.taken !== true || work.user.kept === true)
    if (!again && since !== undefined && !(typeof card.askedAt === 'number' && card.askedAt >= since)) return false
    // The card of another work waiting on this chat is that work's.
    if (!again && Object.entries(works()).some(([id, other]) => id !== workId && other.user?.card === card.id)) return false
    if (early !== undefined) answeredCards.delete(sessionId)
    // The lead heard once that this work waits for the user; a second card says nothing new.
    const told = work.user?.told === true || early !== undefined
    // A turn on the user's typed line beside the password card only talked: its words are no answer.
    const keptTurn = work.user?.taken === true && work.user.kept === true
    const answered = early !== undefined ? { id: early.id, ...(early.callId ? { callId: early.callId } : {}) } : undefined
    work.user = { card: card.id, ...(card.callId ? { callId: card.callId } : {}), at: Date.now(), ...(told ? { told: true } : {}), ...(answered ? { answered } : {}) }
    tracked.add(workId)
    if (!keptTurn) rt.holdWork(workId, reply)
    save()
    if (!told) {
      work.user.told = true
      tell(sessionId, workId, card)
    }
    rt.qiaoLive?.()
    return true
  }

  // The untaken work of this Bot that waits on a card: the one `callId` answers (a card's
  // answer names its call, or the card itself when it had no call: parts.js questionReply), or,
  // for what the user typed, the one whose card is up in the chat right now.
  function waitingOn(sessionId, { callId, typed, work: known }) {
    const card = state.questions?.[sessionId]
    // A turn on what the user typed beside a kept card (`kept`) still gives way to the card's answer.
    return waiting(rt.selfOf(sessionId)).find(([id, work]) => (work.user.taken !== true || (work.user.kept === true && callId !== undefined)) && (known !== undefined ? id === known : typed !== undefined
      ? card !== undefined && work.user.card === card.id
      : typeof callId === 'string' && (work.user.card === callId || work.user.callId === callId)))
  }

  /**
   * turns.js, when what the user sends to a Bot's own chat is the answer to a card that work
   * waits on: the card's own answer (`callId`), or the first text they type while the card is
   * up (`typed`; the message takes the card's place). Whether such work waits; with `take`, the
   * work is taken up by this turn (`turn`) and comes back as the trigger it answers. The work
   * keeps its mark (`taken`) until its answer goes up, so a restart in that turn picks it up
   * again (resume.js notes the trigger, and reads that turn back).
   */
  rt.qiaoWaitFor = (sessionId, answer) => {
    if (!rt.chatOwners?.has(sessionId)) return undefined
    return waitingOn(sessionId, answer)?.[0]
  }
  rt.qiaoTakeUserWait = (sessionId, answer, { turn } = {}) => {
    if (!rt.chatOwners?.has(sessionId)) return undefined
    const found = waitingOn(sessionId, answer)
    if (found === undefined) return undefined
    const [id, work] = found
    // Typed while a password card is up: the card stays (it is the way to fill the field), and
    // the work waits on it after this turn too. Typed beside a browser hand-over: the card goes
    // with the message (turns.js), the browser is the Bot's again, and this turn goes on with the
    // work with what they wrote (feedback 2026-11-30: a phone number typed beside a login card
    // left the card up and the Bot unable to type it in).
    const open = state.questions?.[sessionId]
    const kept = answer.typed !== undefined && keeps(open, work)
    const browser = answer.typed !== undefined && !kept && (answer.browser === true || (open?.id === work.user.card && open?.handoff !== undefined))
    work.user.taken = true
    if (kept) work.user.kept = true
    else delete work.user.kept
    // The card's own answer took it up: what was noted of it is done with.
    if (answer.callId !== undefined) {
      delete work.user.answered
      if (answeredCards.get(sessionId)?.id === work.user.card) answeredCards.delete(sessionId)
    }
    if (typeof turn === 'number') work.user.turn = turn
    save()
    goneSince.delete(id)
    return {
      kind: SOURCE_KIND,
      form: 'relay',
      role: 'request',
      exchangeId: id,
      senderName: nameOf(work.from) ?? 'The other Bot',
      ...(work.from ? { senderSessionId: work.from } : {}),
      ...(work.fromRoom ? { senderRoomId: work.fromRoom } : {}),
      qiaoUserAnswered: true,
      ...(answer.typed !== undefined ? { qiaoUserTyped: clip(flat(answer.typed), 300) } : {}),
      ...(kept ? { qiaoCardKept: 'credential' } : {}),
      ...(browser ? { qiaoBrowserBack: true } : {}),
    }
  }
  // A card that what the user types does not take down: a password card that work waits on,
  // which only its own answer (the filled card) or a skip ends. A browser hand-over goes with
  // what the user types, as a question card does: they answered it in words.
  function keeps(card, work) {
    return card !== undefined && work?.user?.card === card.id && card.credential !== undefined
  }
  rt.qiaoKeepCard = (sessionId) => {
    const card = rt.chatOwners?.has(sessionId) ? state.questions?.[sessionId] : undefined
    return card !== undefined && Object.values(works()).some(work => keeps(card, work))
  }
  // Whether the browser is the user's: a browser hand-over or a password card that work waits on
  // is up (the tool guard below).
  const holdsBrowser = (sessionId) => {
    const card = rt.chatOwners?.has(sessionId) ? state.questions?.[sessionId] : undefined
    return card !== undefined && (card.handoff !== undefined || card.credential !== undefined)
      && Object.values(works()).some(work => work?.user?.card === card.id)
  }
  // A taken work whose turn did not answer it (a retry took the turn over): it waits again.
  rt.qiaoUntakeUserWait = (workId) => {
    const work = works()[workId]
    if (work?.user?.taken !== true) return
    delete work.user.taken
    delete work.user.kept
    delete work.user.dismissed
    delete work.user.turn
    save()
  }
  // The turn of the Session that took the work up (resume.js reads it back after a reload).
  rt.qiaoUserWaitTurn = workId => (works()[workId]?.user?.taken === true ? works()[workId].user.turn : undefined)

  // Whether work waits for the user's answer on a card (qiao/rows.js: such a row is alive).
  rt.qiaoWaitsUser = workId => works()[workId]?.user !== undefined && works()[workId].user.taken !== true

  // Each work that waited on a card is handed back once: whatever path ends it, a second
  // answer for it is not sent (turns.js answerSender asks).
  const tracked = new Set()
  const handedBack = new Set()
  rt.qiaoAnswerOnce = (workId) => {
    if (!tracked.has(workId)) return true
    if (handedBack.has(workId)) return false
    handedBack.add(workId)
    if (handedBack.size > 500) handedBack.delete(handedBack.values().next().value)
    return true
  }
  for (const [id, work] of Object.entries(works())) if (work?.user !== undefined) tracked.add(id)
  const track = () => {
    for (const [id, work] of Object.entries(works())) if (work?.user !== undefined) tracked.add(id)
  }

  // A turn running on this work now: it answers it by its own end.
  const turnOn = (sessionId, id) => {
    const entry = rt.live?.get(sessionId)
    return entry?.turn !== undefined && rt.workOf?.(entry.info) === id
  }

  // How a work that waited on a card ends without the card's answer: its asker hears why, and
  // what was held for its background jobs goes (they run on, but answer nothing of it).
  function endWait(id, work, how, { force = false } = {}) {
    const sessionId = rt.chatOf(work.to)
    delete work.user
    save()
    goneSince.delete(id)
    if (!force && sessionId !== undefined && turnOn(sessionId, id)) return
    const asker = rt.workAsker?.(id)
    if (asker === undefined || sessionId === undefined) return
    rt.qiaoUnholdJobs?.(sessionId, id)
    const name = nameOf(work.to) ?? 'The other Bot'
    const said = flat(work.held ?? '')
    rt.qiaoRowFailing?.(id, 'stopped')
    rt.qiaoTellSender?.(sessionId, asker, `${name} stopped on a card for the user, and ${how(name)}, so ${name} did not finish this work.${said !== '' ? ` What it had said: "${clip(said, 300)}"` : ''}`)
  }

  /**
   * turns.js, at the end of a turn on what the user typed beside a kept card (`kept`), before it
   * answers: whether that end is handled here. The card closed meanwhile (×): the work ends as a
   * closed card, not with what the turn said. The model call failed, or Qiao shut down: the
   * work waits on its card again (that turn only talked). The user stopped it with the card
   * still up: they gave the work up, so the card goes, and the caller answers it as stopped.
   */
  rt.qiaoKeptTurnEnd = (sessionId, workId, { failed = false, stopped = false, since } = {}) => {
    const work = works()[workId]
    if (work?.user?.taken !== true || work.user.kept !== true) return false
    if (work.user.dismissed === true) {
      endWait(workId, work, () => 'the user closed the card without answering it', { force: true })
      return true
    }
    const up = state.questions?.[sessionId]?.id === work.user.card
    if (failed) {
      if (up) return rt.qiaoHoldForUser(sessionId, workId, '', { since }) === true
      rt.qiaoUntakeUserWait(workId)
      return true
    }
    if (stopped && up) {
      // The user gave the work up: the card goes, and the asker hears it in the host's words,
      // not what the turn said beside the card.
      delete state.questions[sessionId]
      const asker = rt.workAsker?.(workId)
      const name = nameOf(work.to) ?? 'The other Bot'
      rt.qiaoRowFailing?.(workId, 'stopped')
      save()
      if (asker !== undefined) {
        rt.qiaoTellSender?.(sessionId, asker, `${name} was stopped: the user stopped the work while ${name}'s card for them was still up, so ${name} did not finish it. Tell the user if it matters; do not hand it out again unless they ask.`)
        return true
      }
    }
    return false
  }

  // A card's answer that could not be queued: the card is up again, and is not answered.
  rt.qiaoCardRestored = (sessionId, card) => {
    if (answeredCards.get(sessionId)?.id === card?.id) answeredCards.delete(sessionId)
    for (const work of Object.values(works())) {
      if (work?.user?.card === card?.id && work.user.answered !== undefined) {
        delete work.user.answered
        save()
      }
    }
  }

  /**
   * resume.js, before it picks up a turn on work `workId` a restart cut off: whether the work
   * waits on a card instead. The card still up: it waits on, nothing is sent (the browser may
   * still be in the user's hands). The card gone, with nothing that took its answer up (the
   * answer in the inbox did not survive the restart): the Bot gets the work back once, told the
   * user answered the card. A turn that already had the card's answer is picked up as usual.
   */
  rt.qiaoResumeUserWait = async (sessionId, workId) => {
    const work = works()[workId]
    const user = work?.user
    if (user === undefined || (user.taken === true && user.kept !== true)) return false
    const chat = rt.chatOf(work.to) ?? sessionId
    if (state.questions?.[chat]?.id === user.card) {
      if (user.taken === true) rt.qiaoUntakeUserWait(workId)
      return true
    }
    // Its answer survived in the inbox: the turn it opens takes the work up.
    if (await inInbox(chat, work)) {
      rt.qiaoUntakeUserWait(workId)
      return true
    }
    const answered = user.answered !== undefined
    delete user.taken
    delete user.kept
    delete user.turn
    delete user.answered
    delete user.dismissed
    answeredCards.delete(chat)
    user.taken = true
    save()
    goneSince.delete(workId)
    const asker = nameOf(work.from) ?? 'the other Bot'
    await rt.deliver({
      fromId: work.from,
      toId: work.to,
      role: 'request',
      exchangeId: workId,
      deferred: true,
      ...(work.fromRoom ? { fromRoomId: work.fromRoom } : {}),
      text: answered
        ? `[Qiao] The user answered your card for this work (for a browser card: they finished the step and handed the browser back) while Qiao restarted, and the answer did not reach you. Look at where things stand now (browser_tab_observe for the page) and go on with the work ${asker} asked you for; your answer goes to ${asker}.`
        : `[Qiao] Your card for this work went while Qiao restarted, and no answer to it reached you. Look at where things stand now (the page, what the user said in your chat) and go on with the work ${asker} asked you for; your answer goes to ${asker}.`,
    }).catch((error) => {
      rt.warn('ds-bot: work whose card went during a restart not handed back: %s', error)
      rt.qiaoUntakeUserWait(workId)
    })
    return true
  }
  // resume.js, settling a turn that ended while Qiao was not watching: the turn on what the user
  // typed beside a kept card is no answer. Its card's `answer`: the ids its answer names.
  rt.qiaoUserWaitKept = (workId) => {
    const user = works()[workId]?.user
    return user?.taken === true && user.kept === true ? [user.card, user.callId, user.answered?.callId].filter(Boolean) : undefined
  }
  // The card's answer was found (resume.js): the turn it opened answers the work.
  rt.qiaoUserWaitAnswered = (workId) => {
    const user = works()[workId]?.user
    if (user === undefined) return
    delete user.kept
    delete user.answered
    save()
  }

  // While a browser hand-over or password card that work waits on is up, the browser is the
  // user's: what the Bot says beside it is talk, and its browser tools wait for the hand-back.
  rt.ctx.tools.guard((exec) => {
    if (!String(exec.name ?? '').startsWith('browser_tab_')) return undefined
    const sessionId = exec.agent?.session?.id ?? exec.agent?.id
    if (!holdsBrowser(sessionId)) return undefined
    // A turn on other work: the card is another work's.
    const card = state.questions?.[sessionId]
    const current = rt.workOf?.(rt.live?.get(sessionId)?.info)
    if (current === undefined || works()[current]?.user?.card !== card?.id) return 'The browser is in the user\'s hands right now: the hand-over card of another piece of your work is still up and the browser has not been handed back. This work cannot use the browser now. Say so in a line, and do it once the browser is handed back.'
    return 'The browser is in the user\'s hands: your card for it is still up. Do not use the browser until they hand it back or press 已完成 (or fill the sign-in card); answer them in words only and end your turn.'
  })

  // Cards the user closed with the composer's × (channel.js), for what the asker hears. A turn
  // on what the user typed beside the card is told at its end (qiaoKeptTurnEnd).
  const dismissed = new Set()
  rt.qiaoCardDismissed = (card) => {
    if (typeof card?.id !== 'string') return
    for (const work of Object.values(works())) {
      if (work?.user?.card === card.id && work.user.taken === true && work.user.kept === true) {
        work.user.dismissed = true
        save()
      }
    }
    dismissed.add(card.id)
    rt.qiaoUserWaitSettle()
    dismissed.delete(card.id)
  }

  // Work whose card is gone with no turn of its chat having taken it up, since when its chat
  // has been idle (in memory). Its answer may be on its way (channel.js claims a card before
  // the answer reaches the inbox); past GONE_MS with nothing to take it up, it goes back to the
  // Bot as a message of its own, so no work waits on a card that is not there.
  const GONE_MS = rt.config?.waitsUserGoneMs ?? 60_000
  const goneSince = new Map()
  async function inInbox(sessionId, work) {
    const agent = await rt.resolveAgent?.(sessionId).catch(() => undefined)
    return [...(agent?.inbox?.nextStep ?? []), ...(agent?.inbox?.nextTurn ?? [])]
      .some(message => message?.source?.callId !== undefined && (message.source.callId === work.user.card || message.source.callId === work.user.callId))
  }
  async function resend(id, work, sessionId) {
    if (await inInbox(sessionId, work)) return
    if (works()[id]?.user !== work.user || work.user.taken === true || rt.live?.get(sessionId)?.turn !== undefined) return
    work.user.taken = true
    save()
    goneSince.delete(id)
    const name = nameOf(work.to) ?? 'you'
    await rt.deliver({
      fromId: work.from,
      toId: work.to,
      role: 'request',
      exchangeId: id,
      deferred: true,
      ...(work.fromRoom ? { fromRoomId: work.fromRoom } : {}),
      text: `[Qiao] Your card for this work is no longer up (the user answered it during another task, or it went otherwise). Look at where things stand (the page, what the user said in your chat) and go on with the work ${nameOf(work.from) ?? 'the other Bot'} asked ${name === 'you' ? 'you' : name} for; your answer goes to ${nameOf(work.from) ?? 'it'}.`,
    }).catch(error => {
      rt.warn('ds-bot: work whose card went not handed back: %s', error)
      rt.qiaoUntakeUserWait(id)
    })
  }

  /**
   * The card a work waits on went without an answer: the user closed it (the composer's ×), or
   * another card took its place in that chat while no turn runs there. The work ends, and its
   * asker hears so; a turn doing that work answers it instead. A card that is only gone waits
   * on for its answer, up to GONE_MS of its chat idle. After the composer's ×, after each turn
   * of a Bot's own chat, and every so often.
   */
  rt.qiaoUserWaitSettle = (now = Date.now()) => {
    track()
    for (const [id, work] of Object.entries(works())) {
      if (work.user === undefined || work.user.taken === true) continue
      const sessionId = rt.chatOf(work.to)
      if (sessionId === undefined) continue
      const card = state.questions?.[sessionId]
      const busy = rt.live?.get(sessionId)?.turn !== undefined
      if (dismissed.has(work.user.card)) endWait(id, work, () => 'the user closed the card without answering it')
      else if (card !== undefined && card.id !== work.user.card && !busy) endWait(id, work, () => 'another card took its place before the user answered it')
      else if (card === undefined) {
        if (busy) goneSince.delete(id)
        else if (!goneSince.has(id)) goneSince.set(id, now)
        else if (now - goneSince.get(id) >= GONE_MS) void resend(id, work, sessionId)
      } else goneSince.delete(id)
    }
  }
  const LOOK_MS = Math.max(1000, Math.min(15_000, Math.round(GONE_MS / 4)))
  rt.ctx.effect(() => {
    const timer = setInterval(() => {
      try { rt.qiaoUserWaitSettle() } catch (error) { rt.warn('ds-bot: work waiting for the user not looked at: %s', error) }
    }, LOOK_MS)
    timer.unref?.()
    return () => clearInterval(timer)
  }, 'qiao: work waiting for the user')

  // Work withdrawn (a stop, drop_queued, the task board, a deleted Bot): its card in the Bot's
  // chat goes too.
  const dropCard = (id) => {
    const work = works()[id]
    if (work?.user === undefined || (work.user.taken === true && work.user.kept !== true)) return
    const sessionId = rt.chatOf(work.to)
    if (sessionId !== undefined && state.questions?.[sessionId]?.id === work.user.card) {
      delete state.questions[sessionId]
      save()
    }
  }
  const dropWork = rt.dropWork
  rt.dropWork = (id) => {
    dropCard(id)
    return dropWork(id)
  }
  const forgetBotWork = rt.forgetBotWork
  rt.forgetBotWork = (botId) => {
    for (const [id, work] of Object.entries(works())) if (work.from === botId && work.to !== botId) dropCard(id)
    return forgetBotWork(botId)
  }
}

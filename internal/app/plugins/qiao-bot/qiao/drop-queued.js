// Withdrawing work already handed out, for the Main Bot. stop_bot ends what a Bot is
// doing now and clears DSH's inbox of that turn, but the work it was given lives on in
// DS-Bot: the open works (state.works) wait for what they handed on, a result that comes
// back for one starts the Bot on it again, requests it read mid-turn are handed back to
// it after the turn, and a group keeps the calls it parked when its Bots went back and
// forth without progress (room.paused) until the user writes there. stop_bot also refuses a Bot that is not
// running, so an idle Bot's waiting work could not be cleared at all.
//
// drop_queued withdraws that work:
//  - for a Bot: the team's messages waiting in its inbox (requests, replies, a group's
//    replies to its post; the user's own messages, profile updates and part handoffs
//    stay), the works it was given and what it handed on for them (a request still
//    waiting in another Bot's inbox goes too), and the requests it read mid-turn;
//  - for a group: the calls parked on idle chatter (groups.js callFrom);
//  - `stop`: also what runs now, with no turn woken to acknowledge.
// Each Bot other than the caller that waits for a withdrawn request is told once. What
// would otherwise come back for withdrawn work later (a late reply, a result handed back
// after a turn, a request handed back after a stopped turn) is dropped in rt.deliver,
// so withdrawn work cannot wake anyone up again.
import { REMOTE_ON } from './remote-on.js'
import { defineTool } from '../src/dsh/dsh-tools.js'
import { SOURCE_KIND } from '../src/host/constants.js'
import { output } from '../src/host/tools.js'
import { unquote } from '../src/host/text.js'

export const DROP_QUEUED_TOOL = 'drop_queued'
// Team messages in a Bot's inbox that are its work: what it is asked, what comes back
// for work it does, and what a group said back to its post.
export const DROPPED_ROLES = new Set(['request', 'reply', 'report'])
const WITHDRAWN_KEPT = 1000

// Whether a delivery belongs to withdrawn work: a reply to a withdrawn request, a
// result for a withdrawn work, or a withdrawn request handed back after a turn.
export const isWithdrawn = (withdrawn, args) => (args?.role === 'reply' && withdrawn.has(args.replyTo))
  || (args?.work !== undefined && withdrawn.has(args.work))
  || (args?.deferred === true && withdrawn.has(args.exchangeId))

export function install(rt) {
  const { ctx, state } = rt
  const refuse = (message) => { throw new Error(message) }
  const withdrawn = new Set()
  // Withdrawn requests whose senders were told, so a second call does not tell them again.
  const announced = new Set()
  const withdraw = (id) => {
    if (typeof id !== 'string' || id === '') return
    withdrawn.delete(id)
    withdrawn.add(id)
    if (withdrawn.size > WITHDRAWN_KEPT) withdrawn.delete(withdrawn.values().next().value)
  }

  // Outermost: modules installed before this one (resume.js) wrap the delivery itself.
  const deliver = rt.deliver
  rt.deliver = async args => (isWithdrawn(withdrawn, args) ? undefined : deliver(args))

  const works = () => state.works ?? {}
  const sessionsOf = botId => [...new Set([rt.chatOf(botId), ...rt.groupSessionsOf(botId)])]
  const running = sessionId => rt.live.get(sessionId)?.turn !== undefined

  // One withdrawal: what it touched, and who must hear of it.
  function job(self, targets, stop) {
    return { self, targets, stop, told: new Map(), messages: 0, works: 0, stopped: new Set(), busy: new Set(), keep: new Set(), done: new Set() }
  }

  // A sender waiting for a withdrawn request hears of it, unless it is the caller or is
  // being cleared itself. `parent`: the sender's own work it asked for it.
  function tell(run, sessionId, source) {
    if (source?.kind !== SOURCE_KIND || (source.role !== 'request' && source.role !== 'stopped')) return
    if (source.audience === 'user' || source.senderSessionId === undefined) return
    if (source.senderSessionId === run.self || run.targets.has(source.senderSessionId)) return
    if (announced.has(source.exchangeId)) return
    run.told.set(source.exchangeId, { sessionId, source, parent: works()[source.exchangeId]?.parent })
  }

  // A work and everything handed on for it: dropped, and kept from coming back.
  async function dropWork(run, id, sessionId) {
    const work = works()[id]
    if (work === undefined || run.keep.has(id) || run.done.has(id)) return
    run.done.add(id)
    withdraw(id)
    if (work.from !== undefined) tell(run, sessionId, rt.workAsker(id))
    for (const [childId, child] of Object.entries(works())) {
      if (child.parent !== id) continue
      await dropAsked(run, childId, child)
    }
    if (!rt.qiaoStoppingRoots?.has(id)) rt.dropWork(id)
    run.works += 1
  }

  // Work another Bot was asked for a withdrawn work: its request leaves that Bot's inbox,
  // and with `stop` a turn that does it stops; otherwise its answer just stops here.
  async function dropAsked(run, id, work) {
    if (run.done.has(id)) return
    run.done.add(id)
    withdraw(id)
    // Handed to a Bot on another computer: it is withdrawn there too (qiao/remote-work.js).
    if (work.remote !== undefined && work.from !== undefined) rt.qiaoWithdrawRemoteWork?.(id, run.stop)
    const bot = rt.botOf(work.to)
    if (bot !== undefined) {
      for (const sessionId of sessionsOf(bot.id)) {
        const agent = await rt.resolveAgent(sessionId).catch(() => undefined)
        for (const message of [...(agent?.inbox?.nextStep ?? []), ...(agent?.inbox?.nextTurn ?? [])]) {
          if (message.source?.exchangeId === id && agent.inbox.remove(message.id)) run.messages += 1
        }
        // Qiao: work held for the Session's background jobs goes with its jobs (qiao/background-jobs.js).
        if (run.stop && rt.qiaoDropHeld?.(sessionId, id) === true) run.stopped.add(bot.name)
        const entry = rt.live.get(sessionId)
        if (entry?.turn !== undefined && rt.workOf(entry.info) === id) {
          if (run.stop) {
            agent?.cancel({ kind: 'hook', reason: 'ds-bot/stopped' })
            run.stopped.add(bot.name)
          } else run.busy.add(bot.name)
        }
      }
    }
    for (const [childId, child] of Object.entries(works())) if (child.parent === id) await dropAsked(run, childId, child)
    rt.dropWork(id)
  }

  async function dropForBot(run, bot) {
    const sessions = sessionsOf(bot.id)
    // Without `stop` the work running now stays, with what came back for it.
    if (!run.stop) {
      for (const sessionId of sessions) {
        const info = rt.live.get(sessionId)?.turn === undefined ? undefined : rt.live.get(sessionId)?.info
        const work = rt.workOf(info)
        if (work !== undefined) run.keep.add(work)
      }
    }
    for (const sessionId of sessions) {
      const agent = await rt.resolveAgent(sessionId).catch(() => undefined)
      for (const message of [...(agent?.inbox?.nextStep ?? []), ...(agent?.inbox?.nextTurn ?? [])]) {
        const source = message.source
        if (source?.kind !== SOURCE_KIND || !DROPPED_ROLES.has(source.role)) continue
        // What came back for the task running now is that task's.
        if (run.keep.has(rt.workOf(source))) continue
        if (!agent.inbox.remove(message.id)) continue
        run.messages += 1
        if (source.role === 'request') withdraw(source.exchangeId)
        tell(run, sessionId, source)
        const work = rt.workOf(source)
        if (work !== undefined) await dropWork(run, work, sessionId)
      }
      // Qiao: its background jobs too; the work held for them is dropped with the rest below.
      if (run.stop && rt.qiaoHasJobs?.(sessionId) === true) {
        rt.qiaoKillJobs?.(sessionId)
        run.stopped.add(bot.name)
      }
      const entry = rt.live.get(sessionId)
      if (entry?.turn === undefined) continue
      // Requests it read during this turn, which the turn would hand back to it.
      for (const joined of entry.joined ?? []) {
        if (joined?.info?.role === 'room') continue
        withdraw(joined?.info?.exchangeId)
        tell(run, sessionId, joined?.info)
        run.messages += 1
      }
      // Results that came back for other work during this turn.
      for (const result of entry.later ?? []) {
        const work = result?.info?.work
        if (work !== undefined && !run.keep.has(work)) await dropWork(run, work, sessionId)
      }
      if (run.stop) {
        withdraw(entry.info?.exchangeId)
        tell(run, sessionId, entry.info)
        const work = rt.workOf(entry.info)
        if (work !== undefined) await dropWork(run, work, sessionId)
        agent?.cancel({ kind: 'hook', reason: 'ds-bot/stopped' })
        run.stopped.add(bot.name)
      }
    }
    // Qiao (Bot spec §39.5, 2026-11-25): what is on its way to it goes too. Its group calls the
    // rounds have not started and those in its seats' inboxes, and with stop a call in transit
    // through a part switch (groups.js withdrawMemberCalls); the input its own chat's switch
    // carries. On 2026-11-24 stop reached only 苏木's running turn in its own chat, and the
    // group's call, carried by its seat's switch, started three more minutes of work.
    for (const room of Object.values(state.rooms ?? {})) {
      if (!room.members.includes(bot.id)) continue
      const count = await rt.withdrawMemberCalls?.(room.id, bot.id, { keepRunning: !run.stop }) ?? 0
      if (count > 0) {
        run.messages += count
        if (run.stop) run.stopped.add(bot.name)
      }
    }
    const chatSwitch = rt.withdrawSwitchInput?.(rt.chatOf(bot.id), { keepRunning: !run.stop }) ?? -1
    if (chatSwitch > 0) run.messages += chatSwitch
    if (chatSwitch >= 0 && run.stop) run.stopped.add(bot.name)
    // The rest of the work it was given: waiting for what it handed on, or to be read.
    for (const [id, work] of Object.entries(works())) {
      if (work.to === bot.id) await dropWork(run, id, rt.chatOf(bot.id))
    }
  }

  // Qiao (§39.5): a group's work stopped or withdrawn for the caller's requests takes the same
  // members' work for those requests in their own chats with it, so the request stops in
  // every place, not only in the group (qiao/flow.js records whom each post called).
  async function dropForRequestsIn(run, room) {
    for (const [rootId, root] of Object.entries(works())) {
      if (root.root !== true || root.to !== run.self) continue
      const group = (root.groups ?? []).find(entry => entry.roomId === room.id)
      if (group === undefined) continue
      const called = Object.keys(group.called ?? {})
      for (const [id, work] of Object.entries(works())) {
        if (work.parent !== rootId || work.room !== undefined || !called.includes(work.to)) continue
        await dropAsked(run, id, work)
        run.works += 1
      }
    }
  }

  // The calls a group parked on idle chatter, and with `stop` its round and members' turns.
  async function dropForRoom(run, room, reason, inside) {
    const parked = (room.paused ?? []).length
    if (parked > 0) {
      room.paused = []
      await rt.save()
    }
    let stopped = false
    if (run.stop && !inside) stopped = await rt.stopRoomWork(room.id)
    const line = reason !== '' ? reason : parked > 0 ? (/chinese/i.test(rt.uiLanguage?.() ?? '') ? '排队等着发言的已撤下。' : 'The calls waiting here were withdrawn.') : ''
    if (line !== '' && (parked > 0 || stopped)) await rt.postToRoom(room, rt.botOf(run.self), line, { quiet: true })
    return { parked, stopped }
  }

  // For qiao/remote-work.js: work another computer asked for is withdrawn here, with
  // everything handed on for it; and work handed to another computer is marked
  // withdrawn here, so a late answer for it wakes no one.
  rt.qiaoDropWorkTree = async (id, { stop = false, reason = '' } = {}) => {
    const work = works()[id]
    if (work === undefined) return { found: false, stopped: [], messages: 0 }
    const run = job(undefined, new Set(), stop)
    await dropAsked(run, id, work)
    notify(run, reason)
    return { found: true, stopped: [...run.stopped], messages: run.messages }
  }
  rt.qiaoWithdraw = withdraw

  function notify(run, reason) {
    const caller = rt.botOf(run.self)?.name ?? 'The Main Bot'
    for (const { sessionId, source, parent } of run.told.values()) {
      if (announced.has(source.exchangeId)) continue
      announced.add(source.exchangeId)
      if (announced.size > WITHDRAWN_KEPT) announced.delete(announced.values().next().value)
      const back = rt.roomOf(source.senderRoomId)?.sessions?.[source.senderSessionId]
      const name = rt.botOf(rt.selfOf(sessionId))?.name ?? 'The other Bot'
      const text = `${caller} withdrew this request before ${name} answered it, so no answer comes; do not wait for it or send it again.${reason !== '' ? ` Reason: ${reason}` : ''}`
      void deliver({
        fromId: rt.selfOf(sessionId),
        toId: source.senderSessionId,
        ...(back ? { sessionId: back } : {}),
        text,
        role: 'reply',
        replyTo: source.exchangeId,
        ...(parent !== undefined && works()[parent] !== undefined && !withdrawn.has(parent) ? { work: parent } : {}),
      }).catch(error => rt.warn('ds-bot: telling a Bot its request was withdrawn failed: %s', error))
    }
  }

  const dropTool = defineTool({
    name: DROP_QUEUED_TOOL,
    description: 'Main Bot only. Withdraw work already handed out: what waits in a Bot\'s queue (requests and results not read yet), the work it was given and what it handed on for that work, so none of it starts again later; for a group, the calls parked at its relay limit. stop_bot only ends the running turn and leaves this queued work, which then runs. Name one bot, one group, or everyone. With stop it also ends what runs now, waking no one to acknowledge. Bots that wait for a withdrawn request are told; you are not.',
    parameters: {
      bot: { type: 'string', description: 'Exact Bot name from list_bots' },
      group: { type: 'string', description: 'Exact group chat name from list_bots' },
      everyone: { type: 'boolean', description: REMOTE_ON ? 'Every Bot (yourself excepted) and every group, and the work handed to the user\'s other computers' : 'Every Bot (yourself excepted) and every group' },
      ...(REMOTE_ON ? { computer: { type: 'string', description: 'Withdraw the work handed to another of the user\'s computers with message_remote_bot: its name from list_devices. With bot, only the work handed to that Bot there.' } } : {}),
      stop: { type: 'boolean', description: 'Also end what runs now. Without it the task running now goes on and only what waits is dropped' },
      reason: { type: 'string', description: 'Why, in the user\'s language: Bots told of a withdrawn request read it, and a group gets it as one line that calls no one' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (rt.botOf(self) === undefined || !rt.isMain(self)) refuse('Only a Main Bot can withdraw work handed out to the team.')
      const readOnly = rt.readOnly()
      if (readOnly !== undefined) refuse(`Nothing can be withdrawn now: ${readOnly}`)
      const reason = String(args.reason ?? '').trim()
      const stop = args.stop === true
      // Work handed to another computer (qiao/remote-work.js): bot then names a Bot there.
      if (typeof args.computer === 'string' && args.computer.trim() !== '') {
        if (args.group !== undefined || args.everyone === true) refuse('Name a computer alone, or with one bot on it.')
        if (typeof rt.qiaoWithdrawRemote !== 'function') refuse('This computer is not connected to the user\'s other computers.')
        return rt.qiaoWithdrawRemote({ computer: args.computer, bot: args.bot, stop, reason, self })
      }
      const named = [args.bot, args.group].filter(value => typeof value === 'string' && value.trim() !== '').length + (args.everyone === true ? 1 : 0)
      if (named !== 1) refuse(`Name exactly one: bot, group, ${REMOTE_ON ? 'computer, ' : ''}or everyone.`)
      const here = rt.groupOwners.get(exec.agent?.id)?.roomId ?? rt.roomOf(exec.agent?.id)?.id

      let bots = []
      let rooms = []
      if (args.everyone === true) {
        bots = Object.values(state.bots).filter(bot => bot.id !== self && bot.private !== true)
        rooms = Object.values(state.rooms)
      } else if (args.bot !== undefined) {
        const bot = rt.findBot(args.bot) ?? rt.findBot(unquote(args.bot))
        if (bot === undefined) refuse(`No Bot named ${args.bot}. Team: ${Object.values(state.bots).map(entry => entry.name).join(', ')}`)
        if (bot.id === self) refuse('That is you. To drop your own plans, just do not carry them out.')
        bots = [bot]
      } else {
        const matches = rt.findRooms(args.group)
        if (matches.length !== 1) refuse(matches.length > 1 ? `Several group chats are called "${unquote(args.group)}". Rename one first.` : `No group chat called "${unquote(args.group)}".`)
        rooms = matches
      }

      const run = job(self, new Set(bots.map(bot => bot.id)), stop)
      // What this call stops in the background, said as the host saw it (qiao/background-jobs.js).
      const began = Date.now()
      // Qiao (Bot spec §39.4): the rows this reaches end 没做成, withdrawn; without stop only
      // those not at work right now.
      const reaches = [...bots.map(bot => ({ botId: bot.id })), ...rooms.map(room => ({ roomId: room.id }))]
      for (const match of reaches) rt.qiaoRowsStopped?.(match, { reason: 'withdrawn', running: stop })
      for (const bot of bots) await dropForBot(run, bot)
      const groups = []
      for (const room of rooms) {
        if (args.group !== undefined) await dropForRequestsIn(run, room)
        const { parked, stopped } = await dropForRoom(run, room, reason, room.id === here)
        if (parked > 0 || stopped) groups.push(`"${room.name}"${parked > 0 ? ` (${parked} parked call${parked === 1 ? '' : 's'})` : ''}${stopped ? ' (stopped)' : ''}`)
      }
      notify(run, reason)
      for (const match of reaches) rt.qiaoRowsStopped?.(match, { reason: 'withdrawn', running: stop, after: true })

      const who = args.everyone === true ? 'the team' : bots[0]?.name ?? `"${rooms[0]?.name}"`
      const parts = [
        run.messages > 0 ? `${run.messages} queued message${run.messages === 1 ? '' : 's'}` : '',
        run.works > 0 ? `${run.works} piece${run.works === 1 ? '' : 's'} of work given out` : '',
        groups.length > 0 ? `in groups: ${groups.join(', ')}` : '',
      ].filter(Boolean)
      const lines = [parts.length > 0 ? `Dropped the queued work of ${who}: ${parts.join('; ')}.` : `Dropped the queued work of ${who}: nothing was waiting.`]
      if (run.stopped.size > 0) lines.push(`Stopped what ${[...run.stopped].join(', ')} ${run.stopped.size === 1 ? 'was' : 'were'} doing.`)
      const jobs = rt.qiaoStoppedJobsText?.(began) ?? ''
      if (jobs !== '') lines.push(`${jobs} Say what ran only from these facts.`)
      // everyone: the work handed to other computers goes too.
      if (args.everyone === true && typeof rt.qiaoWithdrawRemote === 'function') {
        const remote = await rt.qiaoWithdrawRemote({ all: true, stop, reason, self }).catch(error => `Work on other computers: ${error?.message ?? error}`)
        if (!/^Nothing handed to /.test(remote)) lines.push(remote)
      }
      if (!stop) {
        const now = bots.filter(bot => sessionsOf(bot.id).some(running)).map(bot => bot.name)
        if (now.length > 0) lines.push(`Still running its current task: ${now.join(', ')}. Use drop_queued with stop to end that too.`)
      }
      if (run.busy.size > 0) lines.push(`${[...run.busy].join(', ')} still work${run.busy.size === 1 ? 's' : ''} on a part that was handed on; its answer will not come back. Use drop_queued with stop on ${run.busy.size === 1 ? 'it' : 'them'} if that must stop now.`)
      if (run.told.size > 0) lines.push(`Told ${[...new Set([...run.told.values()].map(entry => rt.botOf(entry.source.senderSessionId)?.name).filter(Boolean))].join(', ')} not to wait for it.`)
      if (args.everyone === true && Object.values(state.bots).some(bot => bot.private === true && bot.id !== self)) lines.push('Private Bots were left alone.')
      lines.push('Tell the user in one line.')
      return lines.join(' ')
    },
  })
  ctx.tools.register(dropTool)
  // The same withdrawal for Qiao's stop tool and the Bot page's Stop everything (qiao/stop.js).
  rt.qiaoDropQueued = (args, exec) => dropTool.execute(args, exec)
}

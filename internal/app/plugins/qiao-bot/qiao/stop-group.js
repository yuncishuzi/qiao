// Stopping a team that works in a group chat, for the Main Bot. Upstream only has
// stop_bot, one Bot at a time: each call cancels that Bot's turns and then wakes it
// with a "you were stopped" message whose reply wakes the Main Bot again. Stopping a
// five-Bot group was ten tool calls and ten model turns, and the group's own round
// went on and could call the stopped members again. stop_group does what the
// group's "Stop all" button does (rt.stopRoomWork: the round first, so it calls no
// one, then each member's turn there), optionally also each member's work outside
// the group, and writes the reason into the group as one line that calls no one.
// Nobody is woken to acknowledge.
import { defineTool } from '../src/dsh/dsh-tools.js'
import { GROUP_REF, output } from '../src/host/tools.js'
import { unquote } from '../src/host/text.js'

export const STOP_GROUP_TOOL = 'stop_group'

export function install(rt) {
  const { ctx } = rt
  const refuse = (message) => { throw new Error(message) }
  const running = sessionId => sessionId !== undefined && (rt.qiaoBusy?.(sessionId) ?? rt.live.get(sessionId)?.turn !== undefined)

  ctx.tools.register(defineTool({
    name: STOP_GROUP_TOOL,
    description: 'Main Bot only. Stop all work in a group chat at once, like the group\'s "Stop all" button: the group\'s round, so nobody else is called, and every member\'s turn there; their queued messages there go with it. No Bot is woken to acknowledge, so it costs no turns. Use it when the user stops a team that works in a group; use stop_bot for a single Bot.',
    parameters: {
      group: GROUP_REF,
      reason: { type: 'string', description: 'Why, in the user\'s language; written into the group as one line that calls no one, so members read it the next time they work there' },
      everywhere: { type: 'boolean', description: 'Also stop what the members are doing outside this group, in their own chats and other groups. Use it when the user wants the whole team to stop' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      const sender = rt.botOf(self)
      if (sender === undefined || !rt.isMain(self)) refuse('Only a Main Bot can stop a group\'s work.')
      const matches = rt.findRooms(args.group)
      if (matches.length !== 1) refuse(matches.length > 1 ? `Several group chats are called "${unquote(args.group)}". Rename one first.` : `No group chat called "${unquote(args.group)}".`)
      const room = matches[0]
      // Stopping the group from inside it would cancel this very turn.
      if (exec.agent?.id === room.id || rt.groupOwners.get(exec.agent?.id)?.roomId === room.id) {
        refuse(`You are working in "${room.name}" right now. The user can press "Stop all" at the top of the group.`)
      }
      const members = room.members.map(rt.botOf).filter(bot => bot !== undefined && bot.id !== self)
      const here = members.filter(bot => running(rt.own(room.sessions, bot.id)))
      const round = rt.roomBusy(room.id)
      const began = Date.now()
      // Qiao (Bot spec §39.4): the rows this reaches end 没做成, withdrawn by a Bot, not done.
      const reaches = [{ roomId: room.id }, ...(args.everywhere === true ? members.map(bot => ({ botId: bot.id })) : [])]
      for (const match of reaches) rt.qiaoRowsStopped?.(match, { reason: 'withdrawn' })
      await rt.stopRoomWork(room.id)

      const elsewhere = []
      if (args.everywhere === true) {
        for (const bot of members) {
          const sessions = [...new Set([rt.chatOf(bot.id), ...rt.groupSessionsOf(bot.id)])]
            .filter(sessionId => running(sessionId) && rt.groupOwners.get(sessionId)?.roomId !== room.id)
          for (const sessionId of sessions) {
            if (typeof rt.qiaoStopSession === 'function') await rt.qiaoStopSession(sessionId)
            else (await rt.resolveAgent(sessionId)).cancel({ kind: 'hook', reason: 'ds-bot/stopped' })
          }
          // Qiao (Bot spec §39.5): and what is on its way to it there (groups.js withdrawMemberCalls).
          let transit = 0
          for (const other of Object.values(rt.state.rooms ?? {})) {
            if (other.id === room.id || !other.members.includes(bot.id)) continue
            transit += await rt.withdrawMemberCalls?.(other.id, bot.id) ?? 0
          }
          if (!sessions.includes(rt.chatOf(bot.id)) && (rt.withdrawSwitchInput?.(rt.chatOf(bot.id)) ?? -1) >= 0) transit += 1
          if (sessions.length > 0 || transit > 0) elsewhere.push(bot.name)
        }
      }

      for (const match of reaches) rt.qiaoRowsStopped?.(match, { reason: 'withdrawn', after: true })
      const reason = String(args.reason ?? '').trim()
      if (reason !== '') await rt.postToRoom(room, sender, reason, { quiet: true })

      const stopped = [...here.map(bot => bot.name), ...(round && here.length === 0 ? ['the round'] : [])]
      if (stopped.length === 0 && elsewhere.length === 0) {
        return `Stopped work in "${room.name}": nothing was running there${args.everywhere === true ? ' or elsewhere' : ''}.${reason !== '' ? ' The reason is written in the group.' : ''}`
      }
      const parts = [
        stopped.length > 0 ? `in the group: ${stopped.join(', ')}` : 'nothing was running in the group',
        ...(elsewhere.length > 0 ? [`outside it: ${elsewhere.join(', ')}`] : []),
      ]
      const jobs = rt.qiaoStoppedJobsText?.(began) ?? ''
      return `Stopped work in "${room.name}" (${parts.join('; ')}).${jobs ? ` ${jobs} Say what ran only from these facts.` : ''} No Bot was woken to answer; tell the user in one line.`
    },
  }))
}

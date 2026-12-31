// A group whose admin marked the work final (Bot spec §21.3 part 3). Upstream a group
// ends when its round runs out of calls; the prompt asked members to stop polishing once
// the admin said "final", and in the bot lab (2026-11-02) they went on correcting each
// other's wording until the group paused at its relay limit, twice.
//
// finalize_group (the group's admin, or a Main Bot from its own chat) marks the group
// final and writes one line into it that calls no one. While it is final, what members
// write still posts, but their "@Name" calls nobody: a point that still matters goes to
// the admin. The admin's own "@Name", the admin's post, or the user's message opens it
// again (groups.js edits in qiao/host-logic-edits.mjs).
import { defineTool } from '../src/dsh/dsh-tools.js'
import { output } from '../src/host/tools.js'
import { unquote } from '../src/host/text.js'

export const FINALIZE_TOOL = 'finalize_group'

export function install(rt) {
  const { ctx } = rt
  const refuse = (message) => { throw new Error(message) }

  // Who a member's "@Name" calls in a final group: no one, but the admin's calls open it.
  rt.qiaoCallees = (room, member, leads, callees) => {
    if (room?.qiaoFinal === undefined) return callees
    if (leads) {
      if (callees.length > 0) {
        delete room.qiaoFinal
        void rt.save().catch(() => {})
      }
      return callees
    }
    return []
  }

  // The user's message or the admin's post opens a final group again.
  rt.qiaoReopen = (room, posts = []) => {
    if (room?.qiaoFinal === undefined) return
    if (posts.some(post => !post.kickoff && !post.resume && !post.late && (!post.botId || rt.isAdminOf(room, post.botId)))) delete room.qiaoFinal
  }

  ctx.tools.register(defineTool({
    name: FINALIZE_TOOL,
    description: 'The group admin (or a Main Bot): mark a group\'s work final once the deliverable meets what was asked. One line is written into the group, calling no one, and Qiao starts no more rounds between members: what they still write posts, but their @Name calls nobody. Your next @Name call, your post, or the user\'s message there opens it again.',
    parameters: {
      group: { type: 'string', description: 'Exact group chat name from list_bots; leave it out when you speak in that group' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const sessionId = exec.agent?.id
      const self = rt.selfOf(sessionId)
      const bot = rt.botOf(self)
      if (bot === undefined) refuse('Only Bots on the team can mark a group final.')
      const seat = rt.groupOwners.get(sessionId)?.roomId
      let room
      if (typeof args.group === 'string' && args.group.trim() !== '') {
        const matches = rt.findRooms(args.group)
        if (matches.length !== 1) refuse(matches.length > 1 ? `Several group chats are called "${unquote(args.group)}". Rename one first.` : `No group chat called "${unquote(args.group)}".`)
        room = matches[0]
      } else {
        room = rt.roomOf(seat)
        if (room === undefined) refuse('Name the group.')
      }
      if (!rt.isAdminOf(room, self) && !rt.isMain(self)) refuse(`Only the admin of "${room.name}" marks its work final. Tell the admin in one line instead.`)
      if (room.qiaoFinal !== undefined) return `"${room.name}" is already marked final.`
      room.qiaoFinal = { at: Date.now(), by: self }
      rt.qiaoAppendRoom?.(room, { who: 'Qiao', kind: 'notice', reason: 'final', names: [bot.name] })
      await rt.save()
      return `Marked "${room.name}" final. Members start no more rounds; your next @Name call, your post, or the user's message there opens it again.`
    },
  }))
}

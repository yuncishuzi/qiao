// A group paused on idle chatter, for the Main Bot (Bot spec §21.10).
//
// Until 2026-11-04 a group paused once its Bots had called each other relayLimit times
// since the user last wrote there, whatever they were doing. A long task paused halfway,
// the Main Bot had to be told and given continue_group, and a Continue button sat in the
// group. Now (DS-Bot #746, dbf4c4b, src/host/groups.js callFrom) Bots call each other as
// long as the work needs; a group pauses only when its Bots go back and forth
// ROOM_IDLE_RELAY_LIMIT times without progress (no tool used, only thanks or repeats).
// The calls that would carry on that chatter wait for the user's next message there.
//
// What is left here:
// - A Main Bot's post_to_group in a turn the user is behind (its own chat, a turn the
//   user opened or wrote into) speaks for the user: `release: 'user'`, so the calls the
//   chatter left waiting go on, as they would after the user's own message there.
// - A group report says when its round paused that way (groups.js reportRound).
// Neither tells a Main Bot to release the group on its own: there is nothing to go on
// with. The end of the work reaches the Main Bot as usual (qiao/progress.js closeOut).
import { ROOM_IDLE_RELAY_LIMIT } from '../src/host/constants.js'

const calls = names => `@${names.join(' and @')}`

export function install(rt) {
  const { ctx } = rt

  // The user is behind this turn: the Main Bot's own chat, in a turn the user opened
  // (or a schedule the user set), or one the user wrote into while it ran; not one only
  // a Bot's message or a group report opened.
  const userTurns = new Map()
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user' || !rt.chatOwners?.has(session?.id)) return
    const turn = rt.live.get(session.id)?.turn
    if (turn !== undefined) userTurns.set(session.id, turn)
  })
  const byUser = (self, exec) => {
    const id = exec?.agent?.id
    if (id === undefined || id !== rt.chatOf(self)) return false
    const entry = rt.live.get(id)
    return entry?.info === undefined || (entry.turn !== undefined && userTurns.get(id) === entry.turn)
  }
  const idleWaiting = room => (room.paused ?? []).filter(entry => entry.idle === true).map(entry => rt.botOf(entry.id)?.name ?? entry.name)

  // post_to_group (tools.js): `release` goes with the post; `note` ends its answer.
  rt.qiaoGroupPost = async (room, self, exec) => {
    if (!rt.isMain(self) || !byUser(self, exec)) return {}
    const names = idleWaiting(room)
    return names.length === 0 ? { release: 'user' } : { release: 'user', note: ` "${room.name}" had paused because its Bots went back and forth without progress; your post comes from the user, so the calls that waited (${calls(names)}) go on too.` }
  }

  // The line a group report gets when its round paused on idle chatter.
  rt.qiaoPausedLine = (room, round, botId) => {
    const paused = (round.replies ?? []).filter(reply => reply.kind === 'paused')
    if (paused.length === 0) return ''
    const names = [...new Set(paused.flatMap(reply => reply.names ?? []))]
    const from = [...new Set(paused.map(reply => reply.name).filter(Boolean))]
    const head = `Paused: ${[...from, ...names].join(' and ')} went back and forth ${ROOM_IDLE_RELAY_LIMIT} times without progress (no tool used, only thanks or repeats), so the calls to ${calls(names)} wait for the user's next message in "${room.name}".`
    return head
  }
}

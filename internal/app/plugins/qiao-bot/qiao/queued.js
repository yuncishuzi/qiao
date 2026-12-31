// Messages the user sent that still wait in a Session's inbox, for the Bot page. The
// page's messages steer (mode 'steer'; Qiao's edit of channel.js, and attachments.js):
// a busy Bot reads one at its next step, which a long tool call can hold off for
// minutes; one the page queues (DSH's 「繁忙时的发送行为」, mode 'queue') or one from a
// bound IM chat in its default queue mode waits for the next turn. Meanwhile DSH keeps it in the Session's durable inbox, so it is in no chat
// page yet. The page drew it from its own memory, which a page switch or a reload
// drops: the message looked lost although it still waited, and one sent from a bound
// IM chat never showed at all. The first page of a Bot's chat and a group's live view
// list them (`queued`, oldest first, by inbox message id; `turn` when it waits for the
// next turn), and the page draws them as sent and waiting until they reach the log.
import { textOf } from '../src/host/text.js'

/** The user's messages with words waiting in an Agent's inbox: next-step, then next-turn. */
export const queuedIn = agent => ['nextStep', 'nextTurn'].flatMap(list => (agent?.inbox?.[list] ?? [])
  .filter(message => message?.source?.kind === 'user' && typeof message.id === 'string')
  .map(message => ({ id: message.id, text: textOf(message.content), ...(list === 'nextTurn' ? { turn: true } : {}) }))
  .filter(entry => entry.text !== ''))

export function install(rt) {
  const queued = async (sessionId) => {
    try {
      return queuedIn(await rt.resolveAgent(sessionId))
    } catch {
      return []
    }
  }
  const chatPage = rt.chatPage
  // options passes through (qiao/page-fill.js reads `fill`), whichever of the two wraps the other
  rt.chatPage = async (botId, cursor, options) => {
    const page = await chatPage(botId, cursor, options)
    if (cursor !== undefined || typeof page?.sessionId !== 'string') return page
    return { ...page, queued: await queued(page.sessionId) }
  }
  const roomLive = rt.roomLive
  rt.roomLive = async (roomId) => {
    const live = roomLive(roomId)
    return rt.roomOf(roomId) === undefined ? live : { ...live, queued: await queued(roomId) }
  }
}

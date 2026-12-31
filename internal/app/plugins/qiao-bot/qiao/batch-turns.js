// Queued messages a turn takes in at its start (Bot spec §22.2, 2026-11-04).
//
// dsh takes everything waiting for a turn's next step at once, but the messages queued
// for the next turn one per turn: three messages the user sent from an IM chat in queue
// mode while the Bot worked opened three turns, each reading the whole conversation
// again and answering one line. A turn's first step now also takes the queued messages
// right behind the one that opened it, when the turn would only read them anyway:
// - after a message of the user: the user's next ones (up to the first other message);
// - after news for some work (a reply or report for it, or a group's progress): more
//   news for the same work, and group news that asks for nothing.
// A request another Bot waits on, a stop, a card's answer, a schedule, a group call, a
// background job's notice (qiao/background-jobs.js) and a handoff are never taken: each
// is answered or handled in a turn of its own. Group Sessions are left to the round
// (groups.js). The lab runs of 2026-11-04 had no Bot news queued in a Bot's own chat, so
// news is not held back to wait for more; only what already waits is taken.
import { SOURCE_KIND } from '../src/host/constants.js'

export const MERGE_MAX = 8
const NEWS = new Set(['reply', 'report', 'progress'])

// The queued messages that may join a turn its `opener` opened, from the head of
// `queued`. Pure, for tests.
export function joinable(opener, queued, workOf = source => source?.work) {
  const source = opener?.source
  const taken = []
  for (const message of queued) {
    if (taken.length >= MERGE_MAX) break
    const next = message?.source
    if (source?.kind === 'user') {
      if (next?.kind !== 'user') break
    } else if (source?.kind === SOURCE_KIND && NEWS.has(source.role) && source.note !== 'side-after') {
      if (next?.kind !== SOURCE_KIND || !NEWS.has(next.role) || next.note === 'side-after') break
      const work = workOf(next)
      // Its own work's news, or a group's news that is no answer to anyone.
      if (work !== undefined ? work !== workOf(source) : next.replyTo !== undefined) break
    } else break
    taken.push(message)
  }
  return taken
}

export function install(rt) {
  const { ctx } = rt
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || payload.signal?.aborted || payload.step !== 1) return decision
    const sessionId = payload.agent?.id
    if (sessionId === undefined || !rt.chatOwners?.has(sessionId)) return decision
    const messages = decision.messages ?? []
    const opener = messages.find(message => message?.source?.kind === 'user' || message?.source?.kind === SOURCE_KIND)
    if (opener === undefined) return decision
    let agent
    try {
      agent = (await ctx.sessionController.resolveAgent(sessionId))?.agent ?? payload.agent
    } catch {
      agent = payload.agent
    }
    const queued = agent?.inbox?.nextTurn ?? []
    const taken = joinable(opener, queued, source => rt.workOf?.(source) ?? source?.work)
      .filter(message => agent.inbox.remove(message.id))
    if (taken.length === 0) return decision
    return { ...decision, messages: [...messages, ...taken] }
  })
}

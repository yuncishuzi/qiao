// A turn cut off at the model's output limit. Upstream treats a turn that ends on
// max-tokens as done: what the Bot wrote before the cut goes to whoever waits for it, as
// its answer. In the bot lab (2026-11-02) a Bot asked for a plan and notes wrote "I'll
// check the date and the folder, then write the two files", started the first file in
// one long write, and was cut off; the Main Bot got that line as the answer, told the
// user "she is writing, I'll tell you when the files are ready", and nothing ran again.
//
// Now such a turn gets another turn on the same trigger, as a tool call written as text
// already does (turns.js retryWrittenCall): a Bot's request keeps its exchange, a group
// round its waiter, so the real answer reaches them; nothing is passed on from the cut
// turn. The note says nothing of the cut reply ran and to write long content in parts.
// At most CUT_RETRIES in a row per Session; then the cut text goes on as before.

export const CUT_RETRIES = 2
export const CUT_NOTE = 'your last reply was cut off'
export const CUT_TEXT = 'Your last reply hit the output limit and was cut off: the text or tool call you were writing did not finish, and a call cut off like that did not run. Carry on from where you were. Write long content in parts: a file longer than about 1500 words goes in several calls (write the first part, then add the rest with edit), and a long answer goes into a file you present, with a short message.'

// What goes to the one waiting when the turn was cut off again with no retry left.
export const cutOutText = (name, reply) => `${name} could not finish: its replies were cut off at the output limit ${CUT_RETRIES + 1} times in a row, so the work is not done and nothing more is coming.${reply ? ` What it wrote last: "${reply.length > 300 ? `${reply.slice(0, 300)}…` : reply}"` : ''} Tell the user if it matters; ask it again with the work split into smaller parts.`

export function install(rt) {
  const { ctx } = rt
  /** @type {Map<string, number>} per Session, the cut turns in a row */
  const cuts = new Map()

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || event?.type !== 'turn/end') return
    if (event.data?.reason?.kind !== 'max-tokens') cuts.delete(id)
  })

  // Whether a cut turn of this Session is being written again (qiao/steps.js rows).
  rt.qiaoCutPending = id => (cuts.get(id) ?? 0) > 0

  // Whether this cut turn gets another; counts it.
  rt.qiaoCutRetry = (id) => {
    const count = cuts.get(id) ?? 0
    if (count >= CUT_RETRIES) {
      cuts.delete(id)
      rt.warn?.('ds-bot: %s was cut off at the output limit %d times in a row; its text goes on as it is', id, count + 1)
      return false
    }
    cuts.set(id, count + 1)
    return true
  }
}

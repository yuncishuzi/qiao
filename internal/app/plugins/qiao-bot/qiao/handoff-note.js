// A lead's words while it hands work on are narration, not a reply (user 12-16: interact like Claude — say it in
// people's words and give feedback at once, one reply per request; then: judge it by the tool calls, not the words).
//
// In the lab the Main Bot answered nearly every request in two bubbles: first "已安排业务员去做：他会读……", then the
// result. Telling the announcement apart from other words by their wording kept missing cases (「另外，12 月 5 日已经
// 过了」 was folded with it), so the host goes by what the turn did, never by what it says: the text a Bot writes
// in a turn that handed work on (message_bot, message_remote_bot, create_bot with a task) is marked `handoff`.
// The page (dsh-qiao-bot chatRows) shows it under the step's status line (who · which part · 在做 / 做完 · 用时)
// as smaller, quieter text: all of it, nothing hidden, but no bubble, no unread mark, no notification. The reply
// that brings the result comes in a later turn and is a bubble as before; anything the user must decide goes on
// a card, which this does not touch.
export const HANDOFF_TOOLS = new Set(['message_bot', 'message_remote_bot'])

const withTask = block => {
  if (block?.name !== 'create_bot') return false
  try {
    const args = typeof block.arguments === 'string' ? JSON.parse(block.arguments) : block.arguments
    return typeof args?.task === 'string' && args.task.trim() !== ''
  } catch { return /"task"\s*:\s*"[^"]/.test(String(block.arguments ?? '')) }
}

/** Hand-off tool calls in a message's content blocks. Pure. */
export const handsOff = content => (Array.isArray(content) ? content : []).some(block => block?.type === 'tool-call' && (HANDOFF_TOOLS.has(block.name) || withTask(block)))

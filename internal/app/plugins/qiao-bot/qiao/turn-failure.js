// A Bot's own chat when its turn ends on a failed model call. Upstream shows
// nothing there: the reply never comes and the chat goes quiet. Qiao's Bot page
// draws a `notice` like the one a group shows for a member that could not
// answer ("<name> could not answer: ..."), and keeps the failure's code so the
// page can tell an exhausted AI usage quota (QUOTA) apart and point the user to
// upgrading or topping up. A group's own failure notices carry the code too
// (qiao/room-chat.js).
//
// Not for a tool call whose arguments were two glued JSON objects (qiao/glued-call.js): the host
// runs that turn again, and when that ends the same way it writes its own line in plain words.
import { gluedCall } from './glued-call.js'

const TEXT_CHARS = 300

/**
 * The `notice` item a turn/end that failed makes, or undefined.
 * @param event - a Session event.
 * @param botId - the Bot whose chat this is, for the notice's name.
 */
export function failureItem(event, botId) {
  if (event?.type !== 'turn/end') return undefined
  const reason = event.data?.reason
  if (reason?.kind !== 'error') return undefined
  const error = reason.error ?? {}
  if (gluedCall(error) !== undefined) return undefined
  const code = typeof error.code === 'string' && error.code !== '' ? error.code : 'UNKNOWN'
  // An AUTH message can name the key; the code alone says what went wrong.
  const text = code === 'AUTH' || typeof error.message !== 'string' ? '' : error.message.trim().slice(0, TEXT_CHARS)
  return {
    kind: 'notice',
    reason: 'failed',
    code,
    // The HTTP status (429 rate limit …): the page words a busy server its own way.
    ...(typeof error.status === 'number' ? { status: error.status } : {}),
    ...(typeof botId === 'string' && botId !== '' ? { botId } : {}),
    ...(text !== '' ? { text } : {}),
    time: event.time,
  }
}

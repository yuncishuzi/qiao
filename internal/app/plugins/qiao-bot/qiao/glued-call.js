// A tool call whose arguments are two JSON objects glued together (kb rule-packs design §19.1-2,
// F4, 2026-12-11).
//
// The model writes `{"command":"a"}{"command":"b"}` as the arguments of one call; the gateway
// cannot read them and the turn ends on an error: turn/end `{kind:'error'}` with
// `Tool call "pwsh": Unexpected non-whitespace character after JSON at position N`
// (MALFORMED_RESPONSE, dsh-qiao-gateway/lib/stream.js). Nothing ran, nothing is said after it, and
// the turn is over: 远山 had it three times in a month, and each time the user heard nothing more
// unless they asked again (「我不问就啥都没了」).
//
// DSH is not touched. The host knows this one ending by its words (not every error: a stop is
// `aborted`, a restart is `interrupted` or a resumed turn, and any other model error keeps its own
// path) and gives the Bot another turn on the same trigger, as a cut-off reply gets one
// (qiao/cutoff.js, turns.js retryTurn): a Bot's request keeps its exchange, a group round its slot.
// The note says the call did not run and to call one tool at a time. If the retried turn ends the
// same way, there is no third: the failure goes on as any failure does, and the chat the user reads
// gets one line of the host's that this was not finished. It is a fix of the machinery (rules doc
// 2026-11-26 §1 rule 8): on with or without rule packs; it is a message the host delivers, never
// a part of the system prompt.

export const GLUED_RETRIES = 1
export const GLUED_NOTE = 'your last tool call did not run'
export const GLUED_TEXT = 'Your last tool call did not run: its arguments were two JSON objects glued together in one call, which cannot be read, so nothing happened. Call one tool at a time, each call with a single JSON object of arguments; for two commands make two calls. Carry on from where you were.'

// What the gateway says of such a call: JSON.parse of the arguments stopped after the first value.
const GLUED = /^Tool call "([^"\n]{1,120})": Unexpected non-whitespace character after JSON at position \d+/

/**
 * The tool whose arguments were two glued JSON objects, when this is how the turn failed; else
 * undefined. `failure`: turns.js turnFailure (or the raw LlmFailure). Pure.
 */
export function gluedCall(failure) {
  if (failure === null || typeof failure !== 'object') return undefined
  if (failure.code !== 'MALFORMED_RESPONSE' || typeof failure.message !== 'string') return undefined
  return GLUED.exec(failure.message.trim())?.[1]
}

/** The line the user reads when the retry ended the same way. Pure. */
export function gluedLine(english = false) {
  return english
    ? 'This was not finished: a tool call was written wrong twice in a row (two calls glued into one) and did not run. Nothing more is coming on it; ask again if you still need it.'
    : '这件事没做完：工具调用连着两次写坏了（两个调用粘成了一个），没有执行，后面不会再有结果。还需要的话请再说一次。'
}

export function install(rt) {
  const { ctx } = rt
  // per Session, the glued turns in a row
  const glued = new Map()

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || event?.type !== 'turn/end') return
    const reason = event.data?.reason
    if (!(reason?.kind === 'error' && gluedCall(reason.error) !== undefined)) glued.delete(id)
  })

  // Whether this glued turn of Session `id` gets another; counts it (turns.js).
  rt.qiaoGluedRetry = (id, failure) => {
    if (gluedCall(failure) === undefined) return false
    const count = glued.get(id) ?? 0
    if (count >= GLUED_RETRIES) {
      glued.delete(id)
      rt.warn?.('ds-bot: %s wrote a glued tool call %d times in a row; the turn ends as failed', id, count + 1)
      return false
    }
    glued.set(id, count + 1)
    if (glued.size > 500) glued.delete(glued.keys().next().value)
    return true
  }
  // Whether a glued turn of this Session is being run again (qiao/steps.js rows).
  rt.qiaoGluedPending = id => (glued.get(id) ?? 0) > 0

  // The retry ended the same way: one line in the chat the user reads (a Bot's own chat, or the
  // group a seat speaks in), as the outward card's note goes there (qiao/outward.js). In a group the
  // failure already reaches it as the member's failure notice (groups.js, a round's reply or a late
  // post), so the line goes there as that notice's words, not as a second post (§19.8 follow-up: the
  // user read the notice and 「没做完」 both). Returns the failure the turn goes on with.
  rt.qiaoGluedGaveUp = (id, failure) => {
    const english = (() => { try { return /^English/.test(String(rt.uiLanguage?.() ?? '')) } catch { return false } })()
    if (rt.chatOwners?.has?.(id)) {
      const botId = rt.chatOwners.get(id)
      void Promise.resolve(rt.qiaoHostLine?.(id, { reason: 'glued-call', botId, text: gluedLine(english) }))
        .catch(error => rt.warn?.('ds-bot: the glued-call line for %s was not shown: %s', id, error?.message ?? error))
      return failure
    }
    if (rt.groupOwners?.get?.(id) !== undefined && failure !== null && typeof failure === 'object') return { ...failure, message: gluedLine(english) }
    return failure
  }
}

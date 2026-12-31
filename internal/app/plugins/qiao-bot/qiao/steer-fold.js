// Messages a Bot steers into another Bot's running work, answered with that work
// (2026-11-01, after a Main Bot's corrections came back one stale reply at a time).
//
// Upstream answers each request that lands inside a running turn in a hidden turn of
// its own once the work is done: the request is delivered again ("you read it during
// your last task; answer it now"), and the Bot answers it by itself. When the request
// comes from the Bot whose work the turn is doing, that work already took it in, so the
// extra turn only checks the files again, and its reply reaches the sender after newer
// messages, which it then takes for answers to those.
//  - fold: when a turn that answers a Bot's request ends well, the requests the same
//    Bot steered into it are answered by the turn's reply. Their work is dropped (the
//    reply closes the trigger's, and the sender's own work stops waiting for them), and
//    they are not delivered again. Requests from anyone else keep upstream's way.
//  - answered: the header of a reply quotes the message it answers and the ones folded
//    into it, so the sender can tell which of its messages a reply is for.
// turns.js and delivery.js call these through the build's edits (qiao/steer-fold-edits.mjs).

const HEAD_CHARS = 40
const KEPT = 200
// How far in a lead-in may run ("苏木，小林请你用一句话直接回到我这边（不用写文件）："): past it, the message itself.
const LEAD_IN_CHARS = 60
const LEAD_IN_MIN = 10

// The opening words of a message, on one line, safe inside a bracketed header. A message that opens with a lead-in
// up to a colon (who it is for, how to answer) is quoted from what follows: a lead that asks everyone the same way
// sent two replies headed alike, and took one for the other (preview 12-16).
export function headOf(text) {
  let line = String(text ?? '').replace(/[[\]"“”]/g, ' ').replace(/\s+/g, ' ').trim()
  // A colon of a time (10:30, 10：30), a link or a port (https://, localhost:3000) or a path (C:\) is no lead-in's end.
  const chars0 = [...line]
  const colon = chars0.findIndex((char, i) => i >= LEAD_IN_MIN && (char === '：' || char === ':')
    && !(/\d/.test(chars0[i - 1] ?? '') && /\d/.test(chars0[i + 1] ?? ''))
    && !(char === ':' && /[/\\\d]/.test(chars0[i + 1] ?? '')))
  // A colon in the first few characters ends a short label (「P11：」), which is what tells two asks apart: kept.
  if (colon >= 0 && colon < LEAD_IN_CHARS) {
    const rest = [...line].slice(colon + 1).join('').trim()
    if ([...rest].length >= 8) line = rest
  }
  const chars = [...line]
  return chars.length > HEAD_CHARS ? `${chars.slice(0, HEAD_CHARS).join('')}…` : line
}

// The part of a reply header that names what it answers. `task`: the title of the user's request the message was
// sent for (the task board's), when it has one: the words of two asks may read alike, two requests' titles do not.
export function answeredLine(asked, folded = [], task) {
  const heads = folded.map(text => `"${headOf(text)}"`).filter(head => head !== '""')
  const first = asked === undefined ? '' : headOf(asked)
  if (first === '' && heads.length === 0) return ''
  // The title on one line and capped, not cut at a colon as a message's words are.
  const title = typeof task === 'string' ? [...task.replace(/[[\]"“”]/g, ' ').replace(/\s+/g, ' ').trim()] : []
  const named = title.length > 0 ? ` for the task "${title.length > HEAD_CHARS ? `${title.slice(0, HEAD_CHARS).join('')}…` : title.join('')}"` : ''
  const main = first === '' ? '' : ` · answers your message${named} "${first}"`
  if (heads.length === 0) return main
  const also = `${heads.length === 1 ? 'the message' : `the ${heads.length} messages`} you sent while it worked on it: ${heads.join('; ')}`
  return main === '' ? ` · answers ${also}` : `${main} and ${also}`
}

const asksBot = info => info?.role === 'request' && info.audience !== 'user'

export function install(rt) {
  /** @type {Map<string, string[]>} trigger exchange id → texts of the requests folded into its reply */
  const folded = new Map()

  // The requests of `joined` that the turn's reply answers; called at turn/end before
  // the turn answers its trigger.
  rt.qiaoFolds = ({ info, joined, failed, retry }) => {
    const out = new Set()
    if (failed || retry || !asksBot(info) || info.exchangeId === undefined) return out
    for (const request of joined) {
      const other = request?.info
      if (!asksBot(other) || other.senderSessionId !== info.senderSessionId || (other.senderRoomId ?? null) !== (info.senderRoomId ?? null)) continue
      out.add(request)
    }
    if (out.size === 0) return out
    for (const request of out) rt.dropWork?.(request.info.exchangeId)
    folded.set(info.exchangeId, [...out].map(request => request.text))
    while (folded.size > KEPT) folded.delete(folded.keys().next().value)
    return out
  }

  // ' · answers your message "…"' for a reply to `replyTo`, or '' when nothing is known.
  // `work`: the work the answer goes on with (handoffs.js closeWork closed `replyTo`'s before the reply is sent).
  rt.qiaoAnswered = (replyTo, work) => {
    if (replyTo === undefined) return ''
    const asked = (rt.state?.exchanges ?? []).find(entry => entry.id === replyTo)
    // The request the message was sent for (qiao/flow.js), and its title once the board has given it one.
    const works = rt.state?.works ?? {}
    const from = works[replyTo] !== undefined ? replyTo : work
    const top = from === undefined ? undefined : rt.qiaoTopOf?.(from)
    const task = top !== undefined && works[top]?.root === true ? works[top].title : undefined
    return answeredLine(asked?.text, folded.get(replyTo) ?? [], task)
  }
}

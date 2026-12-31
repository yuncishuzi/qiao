// One piece of work runs once (Bot spec §39.5, step 1 of §39.12, 2026-11-25).
//
// The Main Bot has two ways to hand a member work from its own chat: message_bot (the
// member works on it in its own chat) and post_to_group with "@Name" (it works on it in
// the group). Nothing stopped it from using both for the same thing: on 2026-11-23 小巧
// sent 苏木 a production query with message_bot and, 20 s later, posted the same query in
// the group with @苏木; 苏木 ran it twice, 682 s and 715 s, both against the production
// database. On 2026-11-24 it did the same in one turn after handing the work out in an
// earlier one. The one guard before (tools.js calledInPosts) only refused message_bot
// after post_to_group in the same turn.
//
// The rule here, for a Main Bot handing work out from its own chat. A member that already
// has open work from it for the same request in its own chat does not get a second run of
// it started in a group, and one at it in a group does not get one started in its own
// chat:
//
// - same request: the same turn of the Main Bot, or the same request of the user (the root
//   work above the turn, qiao/flow.js);
// - open work: a row of that request (qiao/rows.js, qiao/steps.js) not at an end yet: in its
//   own chat, work the Main Bot handed it; in a group, its part there, from the call that
//   named it until it is handed back (its turn, a background job, a part switch, a call of
//   the round still waiting for it all keep the row open);
// - a repeat (sent in the same turn, or with basically the same text) is not sent, and the
//   tool says where the work already runs;
// - anything else is a supplement: it goes to where the work runs (into its own chat with
//   message_bot, or as a post that calls it in that group), and the member reads it at its
//   next step, without a second run starting.
//
// Work for another request, or for a member with nothing open for this one, goes as before;
// so does a post into one group while the member works on the request in another group.
// Until step 2 of §39.12 "at work in the group" was read from the seat, as group-work.js read
// it; now it is the rows (a request from before rows has none, and goes as before).
import { isRowEnd } from './rows.js'

const REPEAT_DICE = 0.85
const TEXTS_KEPT = 6

// Text compared for "basically the same": calls and punctuation do not count.
export function normalized(text) {
  return String(text ?? '')
    .replace(/@[^\s@，,。.!！?？:：;；]+/g, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .toLowerCase()
}
const bigrams = (text) => {
  const grams = new Map()
  for (let index = 0; index < text.length - 1; index += 1) {
    const gram = text.slice(index, index + 2)
    grams.set(gram, (grams.get(gram) ?? 0) + 1)
  }
  return grams
}
export function sameText(a, b) {
  const left = normalized(a)
  const right = normalized(b)
  if (left === '' || right === '') return false
  if (left === right) return true
  const shorter = left.length < right.length ? left : right
  const longer = shorter === left ? right : left
  if (shorter.length >= 20 && longer.includes(shorter) && shorter.length >= longer.length * 0.8) return true
  const one = bigrams(left)
  const two = bigrams(right)
  let common = 0
  for (const [gram, count] of one) common += Math.min(count, two.get(gram) ?? 0)
  const total = Math.max(1, left.length - 1 + right.length - 1)
  return (2 * common) / total >= REPEAT_DICE
}

export function install(rt) {
  const { state } = rt
  const works = () => state.works ?? {}
  // Per Main Bot Session, what its current turn sent to whom: { turn, sent: Map<botId, place[]> }.
  const turns = new Map()
  // What was sent for a request to a member, for "basically the same": `${request}|${botId}`.
  const texts = new Map()

  const turnOf = sessionId => rt.live?.get(sessionId)?.turn
  const placeKey = place => (place.roomId === undefined ? 'chat' : `room:${place.roomId}`)
  const labelOf = place => (place.roomId === undefined ? 'its own chat' : `group "${rt.roomOf(place.roomId)?.name ?? '?'}"`)

  // Only a Main Bot handing work out from its own chat.
  const applies = (exec, lead) => lead !== undefined && rt.isMain?.(lead.id) === true && rt.chatOwners?.get(exec?.agent?.id) === lead.id

  // The request the calling turn works for (flow.js), if it has one yet.
  const requestOf = (exec) => {
    const root = rt.qiaoRootOf?.(exec)
    if (root !== undefined) return root
    const turn = rt.live?.get(exec?.agent?.id)
    const work = [rt.workOf?.(turn?.info), ...(turn?.joined ?? []).map(joined => rt.workOf?.(joined.info))].find(Boolean)
    const top = work === undefined ? undefined : rt.qiaoTopOf?.(work) ?? work
    return rt.qiaoIsRoot?.(top) ? top : undefined
  }

  // Where `target` has open work from `lead` for `request`, other than `place`: its rows there
  // not at an end.
  function openPlaces(lead, target, request, place) {
    const found = []
    if (request === undefined) return found
    const rows = (rt.qiaoRowsOf?.(request) ?? []).filter(step => step.botId === target.id && !isRowEnd(step.row))
    if (place.roomId !== undefined && rows.some(step => step.kind === 'work' && step.by === lead.id && step.where === 'chat')) found.push({ chat: true })
    // A post into one group is not checked against another group: a member at two groups'
    // work at once for one request is not in the evidence, and the posts there are what the
    // round and the ledger (qiao/group-work.js) keep apart.
    if (place.roomId === undefined) {
      for (const roomId of new Set(rows.filter(step => step.kind === 'group').map(step => step.roomId))) found.push({ roomId })
    }
    return found
  }

  /**
   * Where the work `text` would start for `target` already runs. Undefined when it may go
   * as asked; else { where, label, repeat, why }: a repeat is not sent, anything else is a
   * supplement for `where`.
   * @param place - where this call would start it: { chat: true } or { roomId }.
   */
  rt.qiaoRunsElsewhere = ({ exec, lead, target, text, place }) => {
    // A supplement this module sent on (`qiaoOneRunHop`) goes as asked, so two places never send it round.
    if (exec?.qiaoOneRunHop === true || !applies(exec, lead) || target === undefined) return undefined
    const sessionId = exec.agent.id
    const now = turns.get(sessionId)
    const here = placeKey(place)
    // In this turn, sent to it in another place: the same request, by definition.
    const earlier = now !== undefined && now.turn === turnOf(sessionId) ? (now.sent.get(target.id) ?? []).find(other => placeKey(other) !== here && (other.roomId === undefined) !== (place.roomId === undefined)) : undefined
    const request = requestOf(exec)
    // Counted for the usage insights (qiao/insights.js, §39.15): the callers refuse a repeat and
    // send anything else where the work runs.
    const counted = (found) => {
      rt.qiaoInsightsDispatch?.(found.repeat ? 'dupRefused' : 'supplement', request)
      return found
    }
    if (earlier !== undefined) return counted({ where: earlier, label: labelOf(earlier), repeat: true, why: 'turn' })
    const open = openPlaces(lead, target, request, place)
    // With the task sheet on (Bot spec §39.5), the same work again in the same place is refused
    // too, now that the rows say it is open there; anything else goes as asked (a supplement, or
    // a part of its own that queues behind).
    if (open.length === 0 && rt.qiaoSheetFor?.(request) === true) {
      const here = (rt.qiaoRowsOf?.(request) ?? []).some(step => step.botId === target.id && step.by === lead.id && !isRowEnd(step.row) && (place.roomId === undefined ? step.kind === 'work' && step.where === 'chat' : step.kind === 'group' && step.roomId === place.roomId))
      const said = texts.get(`${request}|${target.id}`) ?? []
      if (here && said.some(other => sameText(other, text))) return counted({ where: place, label: labelOf(place), repeat: true, why: 'text' })
    }
    if (open.length === 0) return undefined
    const where = open[0]
    const said = texts.get(`${request}|${target.id}`) ?? []
    const repeat = said.some(other => sameText(other, text))
    return counted({ where, label: labelOf(where), repeat, why: repeat ? 'text' : 'open' })
  }

  // A hand-off that went out: for the turn, and the text for its request.
  rt.qiaoNoteSent = ({ exec, lead, target, text, place }) => {
    if (!applies(exec, lead) || target === undefined) return
    const sessionId = exec.agent.id
    const turn = turnOf(sessionId)
    let now = turns.get(sessionId)
    if (now === undefined || now.turn !== turn) turns.set(sessionId, now = { turn, sent: new Map() })
    const places = now.sent.get(target.id) ?? []
    if (!places.some(other => placeKey(other) === placeKey(place))) now.sent.set(target.id, [...places, place])
    const request = requestOf(exec)
    if (request === undefined) return
    const key = `${request}|${target.id}`
    texts.set(key, [...(texts.get(key) ?? []), String(text ?? '')].slice(-TEXTS_KEPT))
    // Requests long closed leave nothing behind.
    if (texts.size > 200) {
      for (const other of texts.keys()) if (works()[other.split('|')[0]] === undefined) texts.delete(other)
    }
  }
}

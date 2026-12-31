// Read receipts of the people a group names (kb design 2026-12-11 「群里 @ 到真人」 §4, step 3).
//
// The group lives on the owner's computer (Bot spec §31). A colleague's page, once a line of a
// shared group has been in sight, says how far it read through dsh-qiao-remote (`room-read`, a
// member call that qiao/room-members.js checks and hands here): `{ roomId, seq }`, or
// `{ roomId, off: true }` when the colleague turned read receipts off for the group (§9.4; their
// lines then show 「已送达」 here, never read or unread).
//
// The host keeps it with the group: `room.seen.people[account] = { seq, at }` (or `{ seq?, at, off:
// true }`). `room.seen` keeps the Bots' read positions by Bot id; `people` is its own key there,
// which no Bot id is. Only the colleague's own account, known from the share and never from what
// the call says, moves its own entry; seq never goes back and never past the group's last line;
// only accounts the group is shared with are kept, so the record stays as small as the share.
//
// What the owner side reads from it, all only for lines that name colleagues (mentions.js):
//  - the page: `mentionReads` on the group in the state ({ [seq]: [{ name, state }] }, state
//    'read' | 'unread' | 'delivered'), which the member's cut-down state never carries;
//  - post_to_group: "沈启明 has not read your last post yet; wait for it, do not post it again."
//    when the line before this one that named them is still unread;
//  - read_group_chat: each such line says who read it;
//  - a post nearly the same as the last one naming a colleague who has not read it yet is sent
//    back once (远山 2026-12-11: one notice posted 8 times). The same pair is sent back only once.
//
// A read only changes what the Bots are told and (step 4) whether the user is asked to remind the
// colleague elsewhere: it grants nothing. Only with the light framework on (rules.js lightOn), as
// mentions.js: off, `room-read` is refused, nothing is kept or shown and every tool says what it
// always said.
import { lightOn } from './rules.js'
import { mentionTargets } from './mentions.js'

/** How many of the group's latest lines naming people the page gets marks for. */
export const READS_SHOWN = 50
/** Accounts kept per group at most (a share has at most 60 people, room-members.js roomPeopleOf). */
export const PEOPLE_MAX = 60
/** How close two posts must be (0–1, on their words without punctuation or spaces) to count as the same. */
export const SAME_POST = 0.8
/** Posts longer than this are compared on their first SAME_POST_CHARS characters (the comparison is quadratic). */
export const SAME_POST_CHARS = 600
/** Pairs already sent back, kept per host run. */
const BOUNCED_MAX = 500
/** A changed read is saved within this long, one save for a burst. */
export const READ_SAVE_MS = 1000

const ACCOUNT = /^[A-Za-z0-9_-]{1,64}$/

const peopleOf = room => {
  const people = room?.seen?.people
  return people !== null && typeof people === 'object' && !Array.isArray(people) ? people : {}
}

/**
 * Moves one account's read position (pure apart from `room.seen`). `report`: { seq } or { off: true }.
 * `accounts`: those the group is shared with now. → whether anything changed.
 */
export function noteRead(room, account, report, { at = Date.now(), accounts } = {}) {
  if (!ACCOUNT.test(String(account ?? '')) || (accounts !== undefined && !accounts.includes(account))) return false
  const top = typeof room?.seq === 'number' ? room.seq : 0
  const off = report?.off === true
  const seq = Number(report?.seq)
  if (!off && !(Number.isSafeInteger(seq) && seq >= 1 && seq <= top)) return false
  room.seen ??= {}
  const people = { ...peopleOf(room) }
  const before = people[account]
  const had = Number.isSafeInteger(before?.seq) ? before.seq : 0
  let next
  if (off) {
    if (before?.off === true) return false
    next = { ...(had > 0 ? { seq: had } : {}), at, off: true }
  } else {
    if (seq <= had && before?.off !== true) return false
    next = { seq: Math.max(had, seq), at }
  }
  people[account] = next
  // Someone the group is no longer shared with drops out; the record never outgrows the share.
  for (const key of Object.keys(people)) if (accounts !== undefined && !accounts.includes(key)) delete people[key]
  const keys = Object.keys(people)
  for (const key of keys.slice(0, Math.max(0, keys.length - PEOPLE_MAX))) delete people[key]
  room.seen.people = people
  return true
}

/** Where one account stands on a line that named them: 'read', 'unread' or 'delivered' (receipts off). */
export function readState(room, account, seq) {
  const entry = peopleOf(room)[account]
  if (entry?.off === true) return 'delivered'
  return Number.isSafeInteger(entry?.seq) && entry.seq >= seq ? 'read' : 'unread'
}

/** A post's words for comparing: no punctuation, spaces or case. */
export const postWords = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

/**
 * How alike two posts are, 0–1 (Levenshtein over their words). One holding the other counts as the
 * same only when the shorter is at least SAME_POST of the longer: "@沈启明 看下" inside "@沈启明 看下新合同
 * 第三条…" is a new post that starts the same way, not a repeat.
 */
export function postLikeness(a, b) {
  const x = postWords(a).slice(0, SAME_POST_CHARS)
  const y = postWords(b).slice(0, SAME_POST_CHARS)
  if (x === '' || y === '') return 0
  if (x === y) return 1
  if (Math.min(x.length, y.length) >= 4 && Math.min(x.length, y.length) >= SAME_POST * Math.max(x.length, y.length) && (x.includes(y) || y.includes(x))) return 1
  let prev = Array.from({ length: y.length + 1 }, (_, index) => index)
  for (let i = 1; i <= x.length; i += 1) {
    const row = [i]
    for (let j = 1; j <= y.length; j += 1) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1))
    prev = row
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length)
}

const head = (text, max = 40) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

const namedLines = (room, account) => (room?.log ?? []).filter(line => line.kind === undefined && typeof line.seq === 'number' && Array.isArray(line.mentions) && line.mentions.includes(account))

export function install(rt, { now = () => Date.now(), later = (fn, ms) => setTimeout(fn, ms) } = {}) {
  const on = () => lightOn(rt.state)
  const colleaguesOf = roomId => {
    try {
      return (rt.qiaoRoomPeople?.(roomId) ?? []).filter(person => typeof person?.account === 'string' && ACCOUNT.test(person.account))
    } catch {
      return []
    }
  }
  const nameOf = (roomId, account) => colleaguesOf(roomId).find(person => person.account === account)?.name

  let saving = null
  const saveSoon = () => {
    if (saving !== null) return
    saving = later(() => {
      saving = null
      void rt.save?.().catch(error => rt.warn?.('qiao: saving read receipts failed: %s', error?.message ?? error))
    }, READ_SAVE_MS)
    saving?.unref?.()
  }

  /**
   * A colleague's page says how far it read (qiao/room-members.js `room-read`; the account is the
   * grant's). → { ok: true } whether or not it moved anything; a report nothing comes of is no error.
   */
  rt.qiaoNoteRead = (roomId, account, report) => {
    if (!on()) return { ok: false }
    const room = rt.roomOf?.(roomId)
    if (room === undefined) return { ok: false }
    const accounts = colleaguesOf(roomId).map(person => person.account)
    if (noteRead(room, account, report, { at: now(), accounts })) saveSoon()
    return { ok: true }
  }

  /** read_group_chat: who has read a line that named colleagues ('' for any other line, or with the framework off). */
  rt.qiaoLineReads = (room, line) => {
    if (!on() || !Array.isArray(line?.mentions) || line.mentions.length === 0 || typeof line.seq !== 'number') return ''
    const parts = []
    for (const account of line.mentions) {
      const name = nameOf(room.id, account)
      if (name === undefined) continue
      const state = readState(room, account, line.seq)
      parts.push(state === 'read' ? `${name} has read it` : state === 'unread' ? `${name} has not read it yet` : `delivered to ${name}, who keeps read receipts off`)
    }
    return parts.length === 0 ? '' : ` [${parts.join('; ')}]`
  }

  // The page's marks: the state's group record gets `mentionReads` next to `mentionLog`.
  const mentionView = rt.qiaoMentionView
  if (typeof mentionView === 'function') {
    rt.qiaoMentionView = (shown, log) => {
      const view = mentionView(shown, log)
      if (view === undefined || !on()) return view
      // The state's room comes without its log and seen (channel.js): the reads are on the record itself.
      const room = rt.roomOf?.(shown.id) ?? shown
      const colleagues = colleaguesOf(room.id)
      const reads = {}
      const lines = (log ?? []).filter(line => line.kind === undefined && typeof line.seq === 'number' && Array.isArray(line.mentions) && line.mentions.length > 0).slice(-READS_SHOWN)
      for (const line of lines) {
        const marks = line.mentions.map(account => ({ account, name: colleagues.find(person => person.account === account)?.name })).filter(entry => entry.name !== undefined).map(entry => ({ name: entry.name, state: readState(room, entry.account, line.seq) }))
        if (marks.length > 0) reads[line.seq] = marks
      }
      return { ...view, mentionReads: reads }
    }
  }

  // The colleagues a Bot's text names, by account (as mentions.js reads a line going in).
  const namedBy = (room, text) => {
    const colleagues = colleaguesOf(room.id)
    if (colleagues.length === 0) return []
    try {
      const bots = (room.members ?? []).map(id => rt.botOf(id)).filter(Boolean)
      return mentionTargets(text, { bots, colleagues, owner: rt.qiaoRoomOwner?.(room.id) }).accounts
    } catch {
      return []
    }
  }

  // post_to_group's result: whom the line before this one, that named them too, has not reached yet.
  // The group's last seq when post_to_group asked to post (the budget below), per group.
  const asked = new Map()
  const postNote = rt.qiaoPostMentionNote
  if (typeof postNote === 'function') {
    // qiao/mentions.js's note is async (it waits a little for the knowledge base's answer, step 2).
    rt.qiaoPostMentionNote = async (room, text, ...rest) => {
      const said = await postNote(room, text, ...rest)
      if (!on()) return said
      try {
        const unread = []
        for (const account of namedBy(room, text)) {
          // The lines before this post: a post goes into the log at once while a round runs there,
          // else when the group takes it in, so the log as it was when the post was asked for decides.
          const before = namedLines(room, account).filter(line => line.seq <= (asked.get(room.id) ?? room.seq)).at(-1)
          if (before !== undefined && readState(room, account, before.seq) === 'unread') unread.push(nameOf(room.id, account))
        }
        const names = unread.filter(Boolean)
        if (names.length === 0) return said
        return `${said} ${names.join(', ')} ${names.length === 1 ? 'has' : 'have'} not read your last post yet; wait for it, do not post it again.`
      } catch {
        return said
      }
    }
  }

  // A post nearly the same as the last one naming a colleague who has not read that yet: sent back
  // once, before it goes out (post_to_group asks the budget first, qiao/group-post-budget.js).
  const bounced = new Set()
  const budget = rt.qiaoGroupPostBudget
  if (typeof budget === 'function') {
    rt.qiaoGroupPostBudget = (room, self, text, options) => {
      asked.set(room.id, typeof room.seq === 'number' ? room.seq : 0)
      if (asked.size > BOUNCED_MAX) asked.delete(asked.keys().next().value)
      // A repeat already sent back here once goes out: the Bot's own-repeat check (§20.2-13) does not send it back again.
      let sentBack = false
      if (on()) {
        try {
          for (const account of namedBy(room, text)) {
            const last = namedLines(room, account).at(-1)
            if (last === undefined || readState(room, account, last.seq) !== 'unread' || postLikeness(last.text, text) < SAME_POST) continue
            const key = `${room.id}:${last.seq}:${account}`
            if (bounced.has(key)) { sentBack = true; continue }
            bounced.add(key)
            if (bounced.size > BOUNCED_MAX) bounced.delete(bounced.values().next().value)
            const name = nameOf(room.id, account) ?? account
            rt.warn?.('ds-bot: post_to_group by %s in %s sent back: %s has not read the same post yet', rt.botOf(self)?.name ?? self, room.name, name)
            return { refused: 'unread-repeat', message: `${name} has not seen the earlier post in "${room.name}" yet ("${head(last.text)}"), and this one says nearly the same. If it is the same thing, wait until they see the earlier one; if it is something new, post it again and it goes out.` }
          }
        } catch (error) {
          rt.warn?.('qiao: comparing a post with the unread one failed: %s', error?.message ?? error)
        }
      }
      return budget(room, self, text, sentBack ? { ...options, sentBack: true } : options)
    }
  }
}

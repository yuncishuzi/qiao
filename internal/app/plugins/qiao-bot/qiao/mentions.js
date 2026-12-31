// "@" to the people of a shared group (kb design 2026-12-11 「群里 @ 到真人」, step 1).
//
// The group lives on the owner's computer (Bot spec §31) and colleagues read it through
// dsh-qiao-remote. When a line goes into a group's log, the host works out which of the people
// it names with "@" (rule packs §19 2a: the colleagues the group is shared with, by their
// current display names) and keeps their accounts on the line: `mentions: [account…]`. The
// text is not changed. The pages read it from `mentionLog` on the group (channel.js state, and
// so the member's cut-down state too): the colleague's Qiao shows the group's unread count and
// 「@我」 and puts up a notification; the owner's does the same when a colleague names them.
//
//  - Who: a colleague named by current name; "@所有人" / "@全体" is every colleague (people, not
//    Bots), at most ALL_PER_DAY lines a day per group past which a line is kept quiet
//    (`mentionQuiet`: unread and 「@我」 only). A colleague naming the owner reaches the owner. A
//    Bot named with "@" is a call as before, never a person; nobody is named by their own line.
//  - A name that fits nobody is not guessed at: post_to_group says "@小沈" reached no one and
//    who the colleagues are, so the Bot writes it again (§2).
//  - Only with the light framework on (rules.js lightOn), as §19: off, no line gets a field, the
//    state has no mentionLog and post_to_group says what it always said.
//
// Step 2 (§3.3, §6): a line that names people and is not kept quiet is also handed to the knowledge
// base through dsh-qiao-remote (`mentionNotify` on globalThis[Symbol.for('qiao.remote')]), which
// reminds them on their other Qiao and their phone without the words. Once per person and line (a
// revised line only for whom its new words add); what came back is kept on the line
// (`mentionDelivered: { account: outcome }`) and post_to_group says it. A failure is a warning: the
// line is in the group either way, and the colleague's Qiao still marks it from the log.
import { randomUUID } from 'node:crypto'
import { lightOn } from './rules.js'
import { ALL_WORDS, mentionSpans, strayMentions } from '../src/shared/mentions.js'

/** "@所有人" lines a group may send out to everyone in a day before the rest are only marked (§9.2). */
export const ALL_PER_DAY = 3
/** The words of "@all" that mean the people (the English ones stay calls to every Bot). */
export const PEOPLE_ALL = new Set(['所有人', '全体'])
/** How much of a line the notification shows (design §3; the member reads the rest in the group). */
export const MENTION_TEXT_MAX = 40

const head = text => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > MENTION_TEXT_MAX ? `${flat.slice(0, MENTION_TEXT_MAX)}…` : flat
}

/**
 * Whom a text names with "@" (pure). `bots`: the group's Bots, whose names stay calls (and win over
 * a person by the same longer name). `colleagues`: [{ account, name }] the group is shared with.
 * `owner`: { account, name } of the user, named only by a colleague. `author`: { account } of a
 * person who wrote it (a colleague, or the owner), nobody for a Bot.
 * → { accounts, names, all, stray }: accounts and names of who is reached, whether "@所有人" did it,
 * and the "@word"s that fit nobody.
 */
export function mentionTargets(text, { bots = [], colleagues = [], owner, author } = {}) {
  const self = author?.account
  const people = colleagues.filter(person => person.account !== self)
  const owned = owner !== undefined && self !== undefined && self !== owner.account ? [owner] : []
  const named = [...people, ...owned]
  const value = String(text ?? '')
  const everyone = [...bots, ...named.map(person => ({ name: person.name, person })), ...[...colleagues, ...(owner ? [owner] : [])].filter(person => !named.includes(person)).map(person => ({ name: person.name, person, self: true }))]
  const reached = []
  let all = false
  for (const span of mentionSpans(value, everyone)) {
    if (span.all) {
      if (!PEOPLE_ALL.has(value.slice(span.start + 1, span.end))) continue
      all = true
      for (const person of people) if (!reached.includes(person)) reached.push(person)
    } else if (span.bot?.person !== undefined && span.bot.self !== true) {
      // Two people by the same display name: "@name" reaches both (§19.8 follow-up), never a guess at one.
      for (const person of named) if (person.name === span.bot.person.name && !reached.includes(person)) reached.push(person)
    }
  }
  return {
    accounts: reached.map(person => person.account),
    names: reached.map(person => person.name),
    all,
    stray: strayMentions(value, everyone).filter(word => !ALL_WORDS.includes(word.toLowerCase())),
  }
}

/** What post_to_group adds about the people its text names (pure; '' when it names none). */
export function postMentionNote(roomName, { names, stray }, colleagues) {
  const parts = []
  if (names.length > 0) parts.push(` Mentioned ${names.join(', ')}: their Qiao marks it "@me" for them.`)
  if (stray.length > 0) {
    const words = stray.map(word => `"@${word}"`).join(', ')
    parts.push(` ${words} ${stray.length === 1 ? 'matches' : 'match'} no one in "${roomName}", so ${stray.length === 1 ? 'it reached' : 'they reached'} nobody; the colleagues here are ${colleagues.map(person => person.name).join(', ')}. If you meant one of them, post again with the exact name.`)
  }
  return parts.join('')
}

/** How long post_to_group waits for the knowledge base's answer before it says nothing of it. */
export const DELIVERY_WAIT_MS = 4000
const REMOTE = Symbol.for('qiao.remote')

/** The words in post_to_group's result for what the knowledge base did (pure; '' for nothing). */
export function deliveryNote(delivered, nameOf = account => account) {
  if (delivered === null || typeof delivered !== 'object') return ''
  const by = {}
  for (const [account, outcome] of Object.entries(delivered)) (by[outcome] ??= []).push(nameOf(account))
  const list = names => names.join(', ')
  const parts = []
  if (by.pushed) parts.push(`${list(by.pushed)} ${by.pushed.length === 1 ? 'was' : 'were'} notified on their Qiao or phone.`)
  if (by.merged) parts.push(`${list(by.merged)} had a notice from this group a moment ago; this one was added to it.`)
  if (by.offline) parts.push(`${list(by.offline)} ${by.offline.length === 1 ? 'is' : 'are'} offline with no phone to notify: kept as unread until they open Qiao.`)
  if (by.quiet) parts.push(`Quiet hours for ${list(by.quiet)}: kept as unread, no notification now.`)
  if (by.capped) parts.push(`Today's notification limit is reached for ${list(by.capped)}: kept as unread.`)
  if (by.muted) parts.push(`${list(by.muted)} turned notifications off for this group: kept as unread.`)
  return parts.length === 0 ? '' : ` ${parts.join(' ')}`
}

/** A local day, for the "@所有人" count. */
const dayOf = at => {
  const date = new Date(at)
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}

export function install(rt, { now = () => Date.now(), remote = () => globalThis[REMOTE], waitMs = DELIVERY_WAIT_MS } = {}) {
  const on = () => lightOn(rt.state)
  const colleaguesOf = roomId => {
    try {
      return (rt.qiaoRoomPeople?.(roomId) ?? []).filter(person => typeof person?.account === 'string' && person.account !== '')
    } catch {
      return []
    }
  }
  const ownerOf = (roomId) => {
    try {
      return rt.qiaoRoomOwner?.(roomId)
    } catch {
      return undefined
    }
  }
  const botsOf = room => (room.members ?? []).map(id => rt.botOf(id)).filter(Boolean)

  // "@所有人" lines sent out per group and day (kept in memory: step 2 counts them in the knowledge base).
  const allCount = new Map()
  /** Whether one more "@所有人" line of this group may be sent out today; counts it. */
  rt.qiaoMentionAllPush = (roomId, at = now()) => {
    const day = dayOf(at)
    const entry = allCount.get(roomId)
    const count = entry?.day === day ? entry.count : 0
    allCount.set(roomId, { day, count: count + 1 })
    return count < ALL_PER_DAY
  }

  const authorOf = (roomId, line) => {
    if (line.botId !== undefined) return undefined
    if (line.by !== undefined) return { account: String(line.by.account ?? '') }
    const owner = ownerOf(roomId)
    return owner === undefined ? { account: '' } : { account: owner.account }
  }

  // Step 2: the knowledge base reminds the people a line names (§3.3). `asked`: whom each line
  // (`room:seq`) was handed on for already. `posts`: per post_to_group call (its `mentionAsk` id, which
  // its line carries into the log), whom it asked for and the answer: post_to_group asks itself when
  // its line is not in yet (a post from a Bot's own chat goes in when the turn ends), and the line
  // takes that answer when it comes instead of asking again; a line in already left its answer here.
  const asked = new Map()
  const posts = new Map()
  const KEEP = 200
  const trim = map => { while (map.size > KEEP) map.delete(map.keys().next().value) }
  const senderOf = (roomId, line) => line.botId === undefined && line.by === undefined && line.who === 'User' ? ownerOf(roomId)?.name ?? '' : String(line.who ?? '')
  /** What came back goes onto the line in the log (kept with the group, read by step 3's pages). */
  const keepDelivered = (roomId, seq, delivered) => {
    const room = rt.state?.rooms?.[roomId]
    const line = Array.isArray(room?.log) ? room.log.find(entry => entry.seq === seq) : undefined
    if (line === undefined) return
    room.log = room.log.map(entry => (entry.seq === seq ? { ...entry, mentionDelivered: { ...entry.mentionDelivered, ...delivered } } : entry))
    void rt.save?.()?.catch?.(() => {})
    const capped = Object.keys(delivered).filter(account => delivered[account] === 'capped')
    if (capped.length > 0) void tellCapped(room, line, capped)
  }
  // §6: past a day's limit a person is only marked; the user hears it once a day per group and person,
  // in the main Bot's chat (a line of the host's own).
  const toldCapped = new Set()
  const english = () => { try { return /^English/.test(String(rt.uiLanguage?.() ?? '')) } catch { return false } }
  const tellCapped = async (room, line, accounts) => {
    const day = dayOf(now())
    const fresh = accounts.filter(account => !toldCapped.has(`${day}|${room.id}|${account}`))
    if (fresh.length === 0) return
    for (const account of fresh) toldCapped.add(`${day}|${room.id}|${account}`)
    if (toldCapped.size > KEEP) toldCapped.delete(toldCapped.values().next().value)
    const main = rt.state?.mainBotIds?.[0]
    if (main === undefined) return
    const people = new Map([...colleaguesOf(room.id), ...(ownerOf(room.id) ? [ownerOf(room.id)] : [])].map(person => [person.account, person.name]))
    const names = fresh.map(account => people.get(account) ?? account)
    const sender = senderOf(room.id, line)
    const text = english()
      ? `${sender} has reached today's notification limit for ${names.join(', ')} in "${room.name}": further @ there are only marked as unread, without a notification.`
      : `${sender} 今天在「${room.name}」里 @ ${names.join('、')} 已到提醒上限，之后的只记未读、不再推送。`
    try {
      await rt.qiaoHostLine?.(rt.chatOf?.(main), { reason: 'mention-capped', botId: main, text })
    } catch (error) {
      rt.warn?.('qiao: mention limit note not shown: %s', error?.message ?? error)
    }
  }
  const ask = (bridge, input, roomName) => Promise.resolve()
    .then(() => bridge.mentionNotify(input))
    .then(delivered => (delivered === null || delivered === undefined || Object.keys(delivered).length === 0 ? null : delivered), error => {
      rt.warn?.('qiao: notifying the people named in "%s" failed: %s', roomName, error?.message ?? error)
      return null
    })
  const handOn = (room, line, seq, found, at) => {
    const bridge = remote()
    if (typeof bridge?.mentionNotify !== 'function') return
    const key = `${room.id}:${seq}`
    const done = asked.get(key) ?? new Set(Object.keys(line.mentionDelivered ?? {}))
    // post_to_group asked already for this post: keep its answer on the line.
    const ask0 = typeof line.mentionAsk === 'string' ? posts.get(line.mentionAsk) : undefined
    if (ask0 !== undefined && ask0.seq === undefined) {
      ask0.seq = seq
      for (const account of ask0.accounts) done.add(account)
      asked.set(key, done)
      const roomId = room.id
      void ask0.promise.then(delivered => { if (delivered !== null) keepDelivered(roomId, seq, delivered) })
    }
    const fresh = found.accounts.filter(account => !done.has(account))
    const sender = senderOf(room.id, line)
    if (fresh.length === 0 || sender === '') return
    for (const account of fresh) done.add(account)
    asked.delete(key)
    asked.set(key, done)
    trim(asked)
    const roomId = room.id
    const roomName = room.name
    // After the line is in the log (appendRoom puts it there right after this returns).
    const promise = ask(bridge, { roomId, accounts: fresh, sender, kind: found.all ? 'all' : 'mention', at }, roomName).then(delivered => {
      if (delivered !== null) keepDelivered(roomId, seq, delivered)
      return delivered
    })
    if (typeof line.mentionAsk === 'string' && !posts.has(line.mentionAsk)) {
      posts.set(line.mentionAsk, { accounts: fresh, promise, seq })
      trim(posts)
    }

  }

  /**
   * The fields a line going into a group's log gets (groups.js appendRoom): `mentions` (accounts),
   * `mentionAt` (when), `mentionQuiet` (an "@所有人" past the day's count). Undefined for none.
   */
  // `before` (groups.js revise): the line these words take the place of. An "@所有人" it already had was
  // counted for the day then, and is not counted again (§19.8 follow-up).
  rt.qiaoLineMentions = (room, line, before) => {
    if (!on() || line?.kind !== undefined || typeof line.text !== 'string' || line.text === '') return undefined
    const colleagues = colleaguesOf(room.id)
    if (colleagues.length === 0) return undefined
    // Never in the way of the line going in: a failure here is no "@" at all.
    let found
    try {
      found = mentionTargets(line.text, { bots: botsOf(room), colleagues, owner: ownerOf(room.id), author: authorOf(room.id, line) })
    } catch (error) {
      rt.warn?.('qiao: reading the @ of a group line failed: %s', error?.message ?? error)
      return undefined
    }
    if (found.accounts.length === 0) return undefined
    const at = now()
    let countedBefore = false
    if (found.all && before?.mentionAt !== undefined && typeof before.text === 'string') {
      try { countedBefore = mentionTargets(before.text, { bots: botsOf(room), colleagues, owner: ownerOf(room.id), author: authorOf(room.id, before) }).all } catch {}
    }
    const quiet = found.all && (countedBefore ? before.mentionQuiet === true : !rt.qiaoMentionAllPush(room.id, at))
    // Past the day's "@所有人" count it is only marked; otherwise the knowledge base reminds them (step 2).
    if (!quiet) {
      try {
        handOn(room, line, line.seq ?? room.seq, found, at)
      } catch (error) {
        rt.warn?.('qiao: notifying the people named in a group line failed: %s', error?.message ?? error)
      }
    }
    return { mentions: found.accounts, mentionAt: at, ...(quiet ? { mentionQuiet: true } : {}) }
  }

  /** An id for a post_to_group call whose text names people (tools.js), carried by its line; undefined otherwise. */
  rt.qiaoMentionAsk = (room, text) => {
    if (!on() || colleaguesOf(room.id).length === 0) return undefined
    try {
      return mentionTargets(text, { bots: botsOf(room), colleagues: colleaguesOf(room.id), owner: ownerOf(room.id) }).accounts.length > 0 ? randomUUID() : undefined
    } catch {
      return undefined
    }
  }

  /** post_to_group's words about whom its text named (tools.js); '' with the framework off or nobody shared. */
  rt.qiaoPostMentionNote = async (room, text, sender, mentionAsk) => {
    if (!on()) return ''
    const colleagues = colleaguesOf(room.id)
    if (colleagues.length === 0) return ''
    let note
    let found
    try {
      found = mentionTargets(text, { bots: botsOf(room), colleagues, owner: ownerOf(room.id) })
      note = postMentionNote(room.name, found, colleagues)
    } catch {
      return ''
    }
    const bridge = remote()
    if (found.accounts.length === 0 || typeof bridge?.mentionNotify !== 'function') return note
    // Step 2: what the knowledge base did, if it answers in time (it never holds the post up for long).
    // The line is in the log already, or (a post from the Bot's own chat) goes in when its turn ends:
    // then ask now, and the line takes this answer (handOn). "@所有人" waits for the line, which counts
    // the day's lines first (past the count it is only marked).
    if (typeof mentionAsk !== 'string') return note
    let entry = posts.get(mentionAsk)
    if (entry === undefined && !found.all && typeof sender === 'string' && sender.trim() !== '') {
      entry = { accounts: found.accounts, promise: ask(bridge, { roomId: room.id, accounts: found.accounts, sender: sender.trim(), kind: 'mention', at: now() }, room.name) }
      posts.set(mentionAsk, entry)
      trim(posts)
    }
    if (entry === undefined) return note
    let timer
    const delivered = await Promise.race([entry.promise, new Promise(resolve => { timer = setTimeout(resolve, waitMs, null) })])
    clearTimeout(timer)
    const owner = ownerOf(room.id)
    const names = new Map([...colleagues, ...(owner ? [owner] : [])].map(person => [person.account, person.name]))
    return note + deliveryNote(delivered, account => names.get(account) ?? account)
  }

  // dsh-qiao-remote's grantOf marks each shared group `mentions` while this is on (the member's page
  // watches only those groups in the background; off, nothing is marked and nothing is watched).
  const mentionsOn = () => on()
  rt.ctx?.effect?.(() => {
    const mark = (globalThis[Symbol.for('qiao.bot.remote')] ??= {})
    mark.mentionsOn = mentionsOn
    return () => { if (mark.mentionsOn === mentionsOn) delete mark.mentionsOn }
  }, 'qiao: group mentions')

  /**
   * The group's lines as the pages count them (channel.js state; a member gets it with the group):
   * `mentionLog: [{ seq, by?, user?, to?, who?, text?, time?, quiet? }]`, one per message line:
   * `by` the colleague who wrote it, `user` the owner wrote it; on a line that names people, whom
   * (`to`), who said it, its first words and when. Undefined with the framework off or no colleague.
   */
  rt.qiaoMentionView = (room, log) => {
    if (!on() || colleaguesOf(room.id).length === 0) return undefined
    const owner = ownerOf(room.id)
    const lines = (log ?? []).filter(line => line.kind === undefined && typeof line.seq === 'number')
    return {
      mentionLog: lines.map(line => ({
        seq: line.seq,
        ...(line.by !== undefined ? { by: String(line.by.account ?? '') } : line.botId === undefined && line.who === 'User' ? { user: true } : {}),
        ...(Array.isArray(line.mentions) && line.mentions.length > 0
          ? { to: line.mentions, who: line.who === 'User' && line.botId === undefined && line.by === undefined ? owner?.name ?? '' : String(line.who ?? ''), text: head(line.text), time: line.mentionAt, ...(line.mentionQuiet ? { quiet: true } : {}) }
          : {}),
      })),
    }
  }
}

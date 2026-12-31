// How often Bots may post into a group with post_to_group (Bot spec §28).
//
// Ported from OpenMausBot server/room-post-budget.ts (Apache-2.0,
// github.com/milind-soni/OpenMausBot, 2026-11-07): the five rules, their windows and
// their wording. What differs for Qiao, where post_to_group is how work is handed into
// a group, not an aside:
// - A post is answered once the user wrote after it (in the group, or in the poster's own
//   chat) or another member spoke in the group after it. OpenMausBot counts only the
//   person, which would stop a Main Bot handing a group its third step within 5 minutes.
// - A Main Bot's post in a turn the user is behind speaks for the user (`release: 'user'`,
//   qiao/group-pause.js): only the duplicate and per-Bot rate rules apply to it, and it
//   counts as answered.
// - The user's own line in the group closes the breaker at once, as it releases a group
//   paused on idle chatter (groups.js releaseParked).
//
// Only posts that went out are counted; a refusal is never one, so a blocked Bot cannot
// deepen its own block. The breaker's trip is kept with the refusal that set it.

import { lightOn, ruleValue } from './rules.js'
import { mentionSpans } from '../src/shared/mentions.js'
import { SAME_POST } from './read-receipts.js'

export const SENDER_WINDOW_MS = 60_000
export const SENDER_MAX = 10
export const DUPLICATE_WINDOW_MS = 60_000
export const RING_WINDOW_MS = 120_000
export const BREAKER_COOLDOWN_MS = 5 * 60_000
export const ESCALATE_WINDOW_MS = 5 * 60_000
export const ESCALATE_MAX = 2
const RETENTION_MS = Math.max(SENDER_WINDOW_MS, DUPLICATE_WINDOW_MS, RING_WINDOW_MS, ESCALATE_WINDOW_MS)

export const emptyGroupPostBudget = () => ({ posts: [] })

const recentSenders = (posts, now) => posts.filter(post => now - post.at < RING_WINDOW_MS).map(post => post.botId)

// Three different Bots took one post each and the first comes back: A → B → C → A.
const closesRing = (senders, candidate) => {
  const tail = [...senders.slice(-3), candidate]
  if (tail.length < 4) return false
  const [first, second, third, last] = tail
  return first === last && new Set([first, second, third]).size === 3
}

// attempt: { botId, botName, text, now, group, user?, seq?, answered?(post), userSince?(at), lastHumanAt?, rules? }
// `answered` decides whether an earlier post was answered; without it a post is answered
// when it is no later than `lastHumanAt` (OpenMausBot's rule). `rules`: which checks hold and the
// two counts (qiao/rules.js; with the light framework on they are habits): { breaker, duplicate,
// ring, senderMax, escalateMax }, all on with today's counts when left out.
export const POST_RULES = Object.freeze({ breaker: true, duplicate: true, ring: true, senderMax: SENDER_MAX, escalateMax: ESCALATE_MAX })
export function decideGroupPost(budget, attempt) {
  const { botId, botName, text, now, group = 'this group', user = false } = attempt
  const { breaker, duplicate, ring, senderMax, escalateMax } = { ...POST_RULES, ...attempt.rules }
  const answered = attempt.answered ?? (post => attempt.lastHumanAt !== undefined && post.at <= attempt.lastHumanAt)
  const posts = (budget?.posts ?? []).filter(post => now - post.at < RETENTION_MS)
  const cooling = budget?.trippedAt !== undefined && now - budget.trippedAt < BREAKER_COOLDOWN_MS && attempt.userSince?.(budget.trippedAt) !== true
  const kept = cooling ? { posts, trippedAt: budget.trippedAt } : { posts }
  const refuse = (refusal, message, next = kept) => ({ allowed: false, refusal, message, budget: next })

  if (cooling && !user && breaker) {
    return refuse('breaker', `Posting into "${group}" is closed for now: its Bots were answering each other in a loop. Do not call post_to_group for this group again. Say what you wanted to post in your own reply, where the user reads it; the group opens again once the user writes there, or by itself after a few minutes.`)
  }
  if (duplicate && posts.some(post => post.botId === botId && post.text === text && now - post.at < DUPLICATE_WINDOW_MS)) {
    return refuse('duplicate', `You already posted that exact message in "${group}" a moment ago, and it is still there. Do not post it again; treat it as delivered and move on.`)
  }
  if (!user && ring && closesRing(recentSenders(posts, now), botId)) {
    return refuse('ring', `Posting into "${group}" is now closed: ${botName} would close a loop its Bots have been passing round between themselves. Do not retry, and do not post into another group instead: tell the user what is going round and let them decide.`, { posts, trippedAt: now })
  }
  if (posts.filter(post => post.botId === botId && now - post.at < SENDER_WINDOW_MS).length >= senderMax) {
    return refuse('sender-rate', `You have posted ${senderMax} times in "${group}" in the last minute, which is the limit. Do not retry this call: finish your turn and say anything further to the user directly.`)
  }
  const unanswered = posts.filter(post => now - post.at < ESCALATE_WINDOW_MS && !post.user && !answered(post)).length
  if (!user && unanswered >= escalateMax) {
    return refuse('escalate', `"${group}" already has ${unanswered} Bot posts from the last few minutes that nobody has answered yet, neither the user nor a member, which is as far as Bots go there on their own. Do not post again now. If members are still on it, end your turn: their replies come as usual. Otherwise ask the user what they want said there; anything the user writes in the group opens it again, and it opens by itself after a few minutes.`)
  }
  const record = { botId, text, at: now, ...(attempt.seq === undefined ? {} : { seq: attempt.seq }), ...(user ? { user: true } : {}) }
  return { allowed: true, budget: { posts: [...posts, record] } }
}

// A Bot's post repeating its own of the last few minutes (rule packs design §20.2-13, 2026-12-12): 乙's 小巧
// posted 14 times in 37 minutes after one 「督促整改」, 「还等您五件事」 six times. Only two kinds count (review
// 2026-12-12, no likeness threshold): the same @ targets and, within SELF_REPEAT_MS, the same words once
// spaces, punctuation and emoji are gone and full and half width are one; or one post holding the other
// whole (the earlier one again with a few words around it: at least SAME_POST of it). 「A站」/「B站」 go out as ever. Sent back once,
// whether or not anyone read the first. Light framework only.
export const SELF_REPEAT_MS = 10 * 60_000
const SELF_KEPT = 20
// The shortest words a post must have for holding another to count.
const HOLDS_MIN = 4
/** A post's words for the comparison: NFKC, lower case, no spaces, punctuation, symbols or emoji. Pure. */
export const postNorm = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}\p{Extended_Pictographic}\u200d\ufe0f]+/gu, '')
/** A post's @ targets (a key) and its words besides them. `everyone`: [{ id?, name, person? }]. Pure. */
export function postParts(text, everyone = []) {
  const value = String(text ?? '')
  const spans = mentionSpans(value, everyone)
  const targets = [...new Set(spans.map(span => (span.all ? '@all' : span.bot?.person?.account !== undefined ? `p:${span.bot.person.account}` : `b:${span.bot?.id ?? span.bot?.name}`)))].sort()
  let body = ''
  let at = 0
  for (const span of spans) { body += value.slice(at, span.start); at = span.end }
  body += value.slice(at)
  return { targets: targets.join('|'), body: postNorm(body), nums: numbersOf(body) }
}
/**
 * A post's numbers and codes as written (「18.6」「CQ-201」「12-5」「15%」), in order: postNorm drops the dots and
 * dashes that tell 18.6 from 1.86, so two posts repeat only when these are the same too (review 2026-12-12). Pure.
 */
export const numbersOf = text => (String(text ?? '').normalize('NFKC').match(/[0-9a-z]*\d[0-9a-z]*(?:[.\-/:][0-9a-z]+)*%?/gi) ?? []).map(item => item.toLowerCase()).join(' ')
/** Whether two posts' words (postNorm) repeat: the same, or one holds the other whole. Pure. */
export function repeats(a, b) {
  if (a === '' || b === '') return false
  if (a === b) return true
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  // A few words around it, not a new post that starts the same way: the same share as read-receipts.js SAME_POST.
  return [...short].length >= HOLDS_MIN && [...short].length >= SAME_POST * [...long].length && long.includes(short)
}
/** The earlier post of `earlier` ([{ at, targets, body }]) this one repeats, or undefined. Pure. */
export function selfRepeat(earlier, post, now, { windowMs = SELF_REPEAT_MS } = {}) {
  return [...earlier].reverse().find(entry => now - entry.at < windowMs && entry.targets === post.targets && (entry.nums ?? '') === (post.nums ?? '') && repeats(entry.body, post.body))
}

export function install(rt) {
  const { ctx } = rt
  const budgets = new Map()

  // When the user last wrote in each Bot's own chat.
  const chatUserAt = new Map()
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user' || !rt.chatOwners?.has(session?.id)) return
    chatUserAt.set(session.id, Date.now())
  })

  // A line from the user, or from a member other than the poster, after the post.
  const spokeAfter = (room, post) => (room.log ?? []).some(line => typeof line.seq === 'number' && line.seq > post.seq && line.who !== 'Qiao' && (line.botId === undefined ? line.who === 'User' : line.botId !== post.botId))
  const userAfter = (room, seq) => (room.log ?? []).some(line => typeof line.seq === 'number' && line.seq > seq && line.botId === undefined && line.who === 'User')

  // Per group and Bot, its posts that went out lately (§20.2-13), and the ones already sent back once.
  const ownPosts = new Map()
  const bouncedOwn = new Set()
  const everyoneIn = (room) => {
    const bots = (room.members ?? []).map(id => rt.botOf?.(id)).filter(Boolean)
    let people = []
    try { people = (rt.qiaoRoomPeople?.(room.id) ?? []).filter(person => typeof person?.name === 'string' && person.name !== '') } catch { people = [] }
    return [...bots, ...people.map(person => ({ name: person.name, person }))]
  }
  const lightNow = () => { try { return lightOn(rt.state) } catch { return false } }

  // post_to_group (tools.js) asks before it posts and charges once the post went out.
  rt.qiaoGroupPostBudget = (room, self, text, options = {}) => {
    const own = lightNow() ? (() => {
      try {
        const key = `${room.id}:${self}`
        const post = { ...postParts(text, everyoneIn(room)), at: Date.now() }
        const earlier = selfRepeat(ownPosts.get(key) ?? [], post, post.at)
        if (earlier !== undefined && options.sentBack !== true && !bouncedOwn.has(`${key}:${earlier.at}`)) {
          bouncedOwn.add(`${key}:${earlier.at}`)
          if (bouncedOwn.size > 500) bouncedOwn.delete(bouncedOwn.values().next().value)
          rt.warn?.('ds-bot: post_to_group by %s in %s sent back: nearly the same as its post of %d s before', rt.botOf(self)?.name ?? self, room.name, Math.round((post.at - earlier.at) / 1000))
          return { refused: 'self-repeat', message: `You posted nearly the same in "${room.name}" ${Math.max(1, Math.round((post.at - earlier.at) / 60_000))} min ago, to the same people ("${earlier.head}"), and that post is still there. If this is new progress, make the difference clear and post again; sent again, it goes out.` }
        }
        return { key, post }
      } catch (error) {
        rt.warn?.('qiao: comparing a post with the Bot\'s own earlier ones failed: %s', error?.message ?? error)
        return undefined
      }
    })() : undefined
    if (own?.refused !== undefined) return own
    const result = budgetOf(room, self, text, options)
    if (own === undefined || typeof result?.charge !== 'function') return result
    const charge = result.charge
    return {
      ...result,
      charge: () => {
        charge()
        const list = (ownPosts.get(own.key) ?? []).filter(entry => own.post.at - entry.at < SELF_REPEAT_MS)
        const head = String(text ?? '').replace(/\s+/g, ' ').trim()
        ownPosts.set(own.key, [...list, { ...own.post, head: head.length > 40 ? `${head.slice(0, 40)}…` : head }].slice(-SELF_KEPT))
        if (ownPosts.size > 500) ownPosts.delete(ownPosts.keys().next().value)
      },
    }
  }
  const budgetOf = (room, self, text, { user = false } = {}) => {
    const now = Date.now()
    const seq = typeof room.seq === 'number' ? room.seq : (room.log ?? []).length
    const budget = budgets.get(room.id) ?? emptyGroupPostBudget()
    const trippedSeq = budget.trippedSeq
    const decision = decideGroupPost(budget, {
      botId: self,
      botName: rt.botOf(self)?.name ?? 'This Bot',
      text,
      now,
      group: room.name,
      user,
      seq,
      answered: post => (chatUserAt.get(rt.chatOf?.(post.botId)) ?? -Infinity) > post.at || (post.seq !== undefined && spokeAfter(room, post)),
      userSince: () => trippedSeq !== undefined && userAfter(room, trippedSeq),
      rules: {
        // The loop breakers stay on with the light framework too (qiao/rules.js KEPT, §6.2).
        breaker: true,
        duplicate: false,
        ring: true,
        senderMax: ruleValue(rt.state, 'H-budget-sender-rate'),
        escalateMax: ruleValue(rt.state, 'H-budget-escalate'),
      },
    })
    if (!decision.allowed) {
      const next = decision.budget.trippedAt === undefined ? decision.budget : { ...decision.budget, trippedSeq: decision.budget.trippedAt === budget.trippedAt ? trippedSeq : seq }
      budgets.set(room.id, next)
      rt.warn?.('ds-bot: post_to_group by %s in %s refused: %s', rt.botOf(self)?.name ?? self, room.name, decision.refusal)
      return { refused: decision.refusal, message: decision.message }
    }
    return { charge: () => budgets.set(room.id, decision.budget) }
  }
}

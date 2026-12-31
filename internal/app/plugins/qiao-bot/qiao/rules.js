// The rule registry of the light framework (轻框架, an experiment; rules doc 2026-11-26 §6.1).
//
// Every rule the host holds a Bot to has an id here, the one the rule inventory gave it
// (2026-11-26-qiao-bot-rule-inventory.md, qiao main efd52898), a class, and one line on what it
// guards against. There is no switch (user 2026-12-10: 去掉开关，默认用轻框架，统一用云端的规则包，不要存两份):
//
// - the base rule pack is built in (qiao/base-pack.js) and always on, for every Bot;
// - what cannot be undone or costs the user's money (bottom), the checks of what was delivered,
//   handed over and reported (outcome), the permissions the user gave (permission), the user's
//   own stops (user), what the machinery needs to work at all (mechanism) and the learning from
//   the user's corrections (learning) stay on; a habit (how a Bot works, how much, how long) is
//   on only when a pack of the Bot adds it back (or the host-set `prefs.lightRules`).
//
// A habit that is a number does not turn into "no limit" (§6.2): off, it takes its safety value,
// SAFETY_TIMES the usual one unless the entry says otherwise, wide enough never to be met in
// normal work and only there to stop a loop that never ends.
//
// A few habits stay on with the light framework's rules as well (`kept`): what the user said waits for a
// later step (decision 6: the background learning and tidying keep running as they do until
// step 3 makes them start from corrections), and what could not be turned off safely yet; the
// reason is written on each.
//
// What a Bot reads must not change inside a running part of a Session: its prompt prefix is
// cached. rulesFor(state, sessionId) takes the switch as it is when the part first asks and
// keeps it for that Session id (a new part is a new Session); the identity section and the turn
// notes read the rules through it. A host check may read the switch live (ruleOn).
//
// Model calls that never enter a Bot's Session (naming a task, the 总结优化 review, an approval
// card in plain words, the memory panel's prompts) are not rules of how a Bot works and are not
// here (decision 7).

export const BOTTOM = 'bottom'
export const OUTCOME = 'outcome'
export const HABIT = 'habit'
export const PERMISSION = 'permission'
export const USER = 'user'
export const MECHANISM = 'mechanism'
// Decision 11 (2026-12-09): learning from the user's corrections and the check after a memory
// write are a class of their own that stays on; step 3 of the light framework owns them.
export const LEARNING = 'learning'
export const CLASSES = [BOTTOM, OUTCOME, HABIT, PERMISSION, USER, MECHANISM, LEARNING]

import { BASE_PACK } from './base-pack.js'
import { extrasOf } from './pack-extras.js'

/** How much wider a numeric habit's safety value is than its usual one (§6.2). */
export const SAFETY_TIMES = 4

// An unknown id is a typo in the host: a test fails on it, a running Qiao keeps the rule on
// (never switches something off by mistake).
const strict = () => process.env.NODE_TEST_CONTEXT !== undefined || process.env.QIAO_RULES_STRICT === '1'
function unknown(id) {
  if (strict()) throw new Error(`qiao/rules.js: no rule "${id}"`)
}

/** The light framework: always on here, with the built-in base pack (qiao/base-pack.js). */
export const lightOn = () => true

// The team's pack ids: its own, or the built-in one.
const teamIds = state => (Array.isArray(state?.prefs?.rulePacks) && state.prefs.rulePacks.length > 0 ? state.prefs.rulePacks : [BASE_PACK.id])

// --- Rule packs (the built-in base one: qiao/base-pack.js) ----------------------------------------------------------
// A pack as the host uses it: habits and numbers of habits only; anything else in it is dropped
// (a pack never touches a bottom line, an outcome check, a permission, the user's controls or the
// machinery). Kept per pack object.
const checkedPacks = new WeakMap()
/** A pack as the host uses it (habits and their numbers only). Exported for tests. */
export function checkedPack(pack) {
  if (pack === null || typeof pack !== 'object') return undefined
  let checked = checkedPacks.get(pack)
  if (checked !== undefined) return checked
  const habit = id => RULES[id]?.cls === HABIT && RULES[id].kept === undefined
  const habits = (Array.isArray(pack.habits) ? pack.habits : []).filter(id => typeof id === 'string' && habit(id))
  const numbers = {}
  for (const [id, values] of Object.entries(pack.numbers ?? {})) {
    if (!habit(id) || values === null || typeof values !== 'object') continue
    for (const [key, value] of Object.entries(values)) {
      const num = RULES[id].num
      if (num === undefined || !Object.hasOwn(num, key) || typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue
      // Never past the safety value: a pack sets how much, never "no limit" (review 2026-12-09).
      ;(numbers[id] ??= {})[key] = Math.min(value, num[key].safety)
    }
  }
  checked = Object.freeze({ id: String(pack.id ?? ''), habits: Object.freeze(habits), numbers: Object.freeze(numbers), ...extrasOf(pack) })
  checkedPacks.set(pack, checked)
  return checked
}

/**
 * The packs the host knows: the built-in base one, and any given in state.rulePackDefs. Each still
 * goes through checkedPack.
 */
export function packDefs(state) {
  const cloud = state?.rulePackDefs
  const out = { [BASE_PACK.id]: BASE_PACK }
  if (cloud === null || typeof cloud !== 'object' || Array.isArray(cloud)) return out
  for (const [id, pack] of Object.entries(cloud)) if (id !== '__proto__' && pack !== null && typeof pack === 'object' && pack.id === id) out[id] = pack
  return out
}

// --- Packs per Bot (kb rule-packs design §13, user 2026-12-10: a team can be mixed, its members are
// usually not; a wider number is given to the member that needs it) --------------------------------
// state.rulePackBots: { botId: [pack ids] } when set. The team's
// prefs.rulePacks is the union (the irreversible list and the team template use it). A Bot the match
// has not seen yet gets the base pack only; without rulePackBots (the lab's set-prefs, an older state)
// every Bot has the team's packs.
export function botPackIds(state, botId) {
  const bots = state?.rulePackBots
  if (botId === undefined || bots === null || typeof bots !== 'object' || Array.isArray(bots)) return undefined
  const team = teamIds(state)
  const own = Object.hasOwn(bots, botId) && Array.isArray(bots[botId]) ? bots[botId].filter(id => typeof id === 'string') : undefined
  return own ?? team.filter(id => id === 'base')
}

/** The team state as Bot `botId` sees it: its own packs in place of the team's. Pure. */
export function forBot(state, botId) {
  const ids = botPackIds(state, botId)
  if (ids === undefined) return state
  return forBotIds(state, ids)
}
function forBotIds(state, ids) {
  const { rulePackBots: _bots, ...rest } = state
  return { ...rest, prefs: { ...(state.prefs ?? {}), rulePacks: ids } }
}

/**
 * The packs a habit or number read with no Bot named uses (review 2026-12-10): with a per-Bot table only
 * those every Bot has (a read that applies to all must not widen any of them); without one, the team's.
 */
function shared(state) {
  const team = teamIds(state)
  const bots = state?.rulePackBots
  if (bots === null || typeof bots !== 'object' || Array.isArray(bots)) return team
  const lists = Object.values(bots).filter(Array.isArray)
  return team.filter(id => id === 'base' || (lists.length > 0 && lists.every(list => list.includes(id))))
}

/**
 * The team's packs whose work words (rowWords, §15) are in `text`: a row of that kind of work. Paths and the
 * team's Bot names are taken out first (review 2026-12-10: 「…/视频素材/…」, 「交给剪辑师」 are no work words),
 * and a word is two characters at least. Pure.
 */
/**
 * What was handed on, in the words of the one who handed it on: what Qiao adds under them (「[Qiao] 用户定过的……」,
 * qiao/dispatch.js memoryNote) is the user's standing rules, not this work's kind (user 12-16: a slogan counted as
 * video work because a remembered rule spoke of video summaries). Pure.
 */
export const ownAsk = ask => String(ask ?? '').split(/\n[ \t]*\[Qiao\]/)[0]

export function rowPacksHit(state, text) {
  // A path starts the text or follows a space or a quote, and holds no CJK (re-review: 「把/tmp/a.mp4剪辑成30秒」 keeps 剪辑).
  let words = String(text ?? '').replace(/(^|[\s'"`(（「])(?:~|[A-Za-z]:)?(?:[\\/][^\s\\/'"`，。；、\u3000-\u9fff\uff00-\uffef]+)+[\\/]?/g, '$1 ')
  for (const bot of Object.values(state?.bots ?? {})) if (typeof bot?.name === 'string' && bot.name.length > 0) words = words.split(bot.name).join(' ')
  words = words.toLowerCase()
  if (words.trim() === '') return []
  return teamPacksOf(state).filter(pack => (pack.rowWords ?? []).some(word => word.length >= 2 && words.includes(word.toLowerCase()))).map(pack => pack.id)
}

/**
 * The team state as one row of work sees it (§15, user 2026-12-10: 两者取宽): the packs of the Bot that runs
 * it and those whose work words its words name, together (numbers: the widest). Pure.
 */
export function forRow(state, step) {
  const own = botPackIds(state, step?.botId)
  if (own === undefined) return state
  const hit = rowPacksHit(state, `${ownAsk(step?.ask)}\n${step?.doneWhen ?? ''}`)
  return forBotIds(state, [...new Set([...own, ...hit])])
}

/**
 * A row's limit `n` of rule `id` (§15, review 2026-12-10): the wider of what its Bot's own packs give and
 * what they give together with the packs its work words name. Each is worked out on its own: a pack added
 * in can switch a habit back on and so narrow a number that was at its safety value. The Main Bot's own
 * rows keep its own packs. Pure.
 */
export function rowLimit(state, step, id, n, isMain = false) {
  const own = ruleLimit(forBot(state, step?.botId), id, n)
  return isMain ? own : Math.max(own, ruleLimit(forRow(state, step), id, n))
}
/** The same for a rule's value (`key`). Pure. */
export function rowValue(state, step, id, key, isMain = false) {
  const own = ruleValue(forBot(state, step?.botId), id, key)
  if (isMain) return own
  const row = ruleValue(forRow(state, step), id, key)
  return typeof own === 'number' && typeof row === 'number' ? Math.max(own, row) : own
}

// Which Bot a Session belongs to (set by the host: src/host/roster.js, rt.selfOf).
let sessionBot = () => undefined
export function setSessionBot(fn) {
  sessionBot = typeof fn === 'function' ? fn : () => undefined
}

// The packs `ids` as the host uses them.
function packsIn(state, ids) {
  const defs = packDefs(state)
  return ids.filter(id => typeof id === 'string' && Object.hasOwn(defs, id)).map(id => checkedPack(defs[id])).filter(Boolean)
}

/** The packs habits and numbers come from (§13): a Bot's own via forBot, else those every Bot has. */
export const packsOf = state => packsIn(state, shared(state))

/** The team's packs together (prefs.rulePacks): the irreversible list and the team template use them. */
export const teamPacksOf = state => packsIn(state, teamIds(state))

/**
 * What the team's packs count as outward on top of the guard's own list (§12): words in a script's
 * name, each with the label the card shows. Only with the light framework on; only ever more checks.
 */
export function packOutward(state) {
  if (!lightOn(state)) return []
  const out = []
  for (const pack of teamPacksOf(state)) for (const word of pack.outward?.scripts ?? []) if (!out.some(entry => entry.word === word)) out.push({ word, label: pack.outward.label })
  return out
}

/** The tools the team's packs list as hard to take back (§17): [{ tool, label }]. Light framework on only. */
export function packOutwardTools(state) {
  if (!lightOn(state)) return []
  const out = []
  for (const pack of teamPacksOf(state)) for (const spec of pack.outward?.tools ?? []) {
    const [tool, when] = spec.split(':')
    const had = out.find(entry => entry.tool === tool)
    // One pack gating every call wins over another gating only the confirm step (second review 3).
    if (had === undefined) out.push({ tool, ...(when ? { when } : {}), label: pack.outward.label })
    else if (!when) delete had.when
  }
  return out
}

/** What acceptance checks on top for the team's packs (§12): [{ when: [words], text }]. Light framework on only. */
export const packChecks = state => (lightOn(state) ? teamPacksOf(state).flatMap(pack => pack.checks ?? []) : [])

/** The team template of pack `id` when the team has it (§12), or undefined. Light framework on only. */
export const packTeam = (state, id) => (lightOn(state) ? teamPacksOf(state).find(pack => pack.id === id && pack.team !== undefined)?.team : undefined)

/** Each numeric habit's values the team's packs set: { ruleId: { key: value } }, the widest of several. */
export function packNumbers(state) {
  const out = {}
  for (const pack of packsOf(state)) {
    for (const [id, values] of Object.entries(pack.numbers)) {
      for (const [key, value] of Object.entries(values)) out[id] = { ...out[id], [key]: Math.max(out[id]?.[key] ?? 0, value) }
    }
  }
  return out
}

/** The pack ids set-prefs takes: packs known to the team in `state`, each once (an empty list clears). Pure, for tests. */
export function rulePacksValue(value, state) {
  if (value === null) return []
  if (!Array.isArray(value)) return undefined
  const defs = packDefs(state)
  const ids = []
  for (const id of value) {
    if (typeof id !== 'string' || !Object.hasOwn(defs, id)) return undefined
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

/** The habits on for the team: its own add-back list, the habits its packs add back and those they give a number. */
export const addedBack = (state) => {
  const own = Array.isArray(state?.prefs?.lightRules) ? state.prefs.lightRules.filter(id => typeof id === 'string') : []
  const fromPacks = packsOf(state).flatMap(pack => [...pack.habits, ...Object.keys(pack.numbers)])
  return [...new Set([...own, ...fromPacks])]
}

/** Whether rule `id` holds for the team in `state`. */
export function ruleOn(state, id) {
  const rule = RULES[id]
  if (rule === undefined) {
    unknown(id)
    return true
  }
  if (!lightOn(state) || rule.cls !== HABIT || rule.kept !== undefined) return true
  // A part of a habit that is switched as a whole (decision 9, 小巧的工作方式) goes with it.
  if (rule.of !== undefined) return ruleOn(state, rule.of)
  return addedBack(state).includes(id)
}

/**
 * The number rule `id` uses for `key` (the one key it has when left out): its usual value while
 * the rule is on, its safety value while it is off.
 */
export function ruleValue(state, id, key) {
  const rule = RULES[id]
  const num = rule?.num
  const name = key ?? (num !== undefined && Object.keys(num).length === 1 ? Object.keys(num)[0] : undefined)
  const value = num?.[name]
  if (value === undefined) {
    unknown(`${id}${key === undefined ? '' : `.${key}`}`)
    return undefined
  }
  if (!ruleOn(state, id)) return value.safety
  // A pack's number for this kind of work (only with the light framework on, where packs apply).
  return (lightOn(state) ? packNumbers(state)[id]?.[name] : undefined) ?? value.value
}

/**
 * A limit `n` that rule `id` sets case by case (a row's minutes or tool calls): n while on, SAFETY_TIMES
 * n while off. With a pack that sets the rule's `look` / `make` number, a row given the usual look or
 * make default gets the pack's instead; a limit the hand-off wrote itself stays.
 */
export function ruleLimit(state, id, n) {
  if (!ruleOn(state, id)) return n * SAFETY_TIMES
  const pack = lightOn(state) ? packNumbers(state)[id] : undefined
  const num = RULES[id]?.num
  if (pack?.look !== undefined && n === num?.look?.value) return pack.look
  if (pack?.make !== undefined && n === num?.make?.value) return pack.make
  return n
}

// Per team state, per Session id, the switch as that Session's part first read it.
const SNAPSHOTS_MAX = 2000
const snapshots = new WeakMap()

/**
 * The rules for what Session `sessionId` reads, fixed for that Session: { light, ruleOn(id),
 * ruleValue(id, key), on } where `on` lists the habits on. Without a Session id, the switch now.
 */
export function rulesFor(state, sessionId) {
  let known = snapshots.get(state)
  if (known === undefined && state !== null && typeof state === 'object') snapshots.set(state, known = new Map())
  const kept = sessionId === undefined ? undefined : known?.get(sessionId)
  if (kept !== undefined) return kept
  // The packs' contents are fixed with the ids: a pack the cloud changes mid-Session takes effect in the next one.
  // The Session's own Bot's packs (§13).
  let botId
  try { botId = sessionId === undefined ? undefined : sessionBot(sessionId) } catch { botId = undefined }
  const view = forBot(state, typeof botId === 'string' ? botId : undefined)
  const light = lightOn(view)
  const frozen = {
    prefs: light ? { lightRules: addedBack(view), rulePacks: [...teamIds(view)] } : {},
    ...(light ? { rulePackDefs: packDefs(view) } : {}),
  }
  const snapshot = Object.freeze({
    light: lightOn(frozen),
    ruleOn: id => ruleOn(frozen, id),
    ruleValue: (id, key) => ruleValue(frozen, id, key),
    ruleLimit: (id, n) => ruleLimit(frozen, id, n),
    on: Object.freeze(Object.keys(RULES).filter(id => RULES[id].cls === HABIT && ruleOn(frozen, id))),
  })
  if (sessionId !== undefined && known !== undefined) {
    known.set(sessionId, snapshot)
    if (known.size > SNAPSHOTS_MAX) known.delete(known.keys().next().value)
  }
  return snapshot
}

/** Drops the rules every Session was given (the team's first rule packs arrived): the next reads take them. */
export function forgetAllRules(state) {
  if (state !== null && typeof state === 'object') snapshots.delete(state)
}

/** Drops the rules Session `sessionId` was given, so its next read takes the switch as it is now. */
export function forgetRules(state, sessionId) {
  snapshots.get(state)?.delete(sessionId)
}

/** The team's add-back list as set-prefs takes it: known habit ids, each once. Pure, for tests. */
export function lightRulesValue(value) {
  if (value === null) return []
  if (!Array.isArray(value)) return undefined
  const ids = []
  for (const id of value) {
    if (typeof id !== 'string' || RULES[id] === undefined || RULES[id].cls !== HABIT) return undefined
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

// The numbers of the numeric habits the host reads with ruleValue, by key: [usual, safety]
// where the safety value is not SAFETY_TIMES the usual one.
const NUMBERS = {
  // A row's minutes and tool calls are set row by row (qiao/dispatch.js limitOf, callLimitOf); off,
  // each is SAFETY_TIMES what it would be (ruleLimit). These are the defaults, for the record.
  'H-row-time-limit': { look: 15, make: 30, max: 240 },
  'H-row-call-limit': { look: 30, make: 80, grace: 8 },
  'H-ask-call-limit': { calls: 30, grace: 8 },
  'H-call-depth': { depth: 2 },
  'H-limit-continues': { times: 2 },
  'H-accept-returns': { returns: 2 },
  'H-no-long-foreground': { ms: 120_000 },
  'H-no-sleep': { seconds: 15 },
  'H-group-work-expire': { ms: 24 * 60 * 60 * 1000 },
  // Posts in a group: a sender's posts a minute, Bot posts nobody answered.
  'H-budget-sender-rate': { posts: 10 },
  'H-budget-escalate': { posts: 2 },
}

// Habits that stay on with the light framework on too, and why. Most could not be turned off
// safely in this step; each group says why.
const KEPT_TOOL_TEXT = 'a tool\'s description or result: tool lists are in every Session\'s cached prefix, and lists per Session part are a later step'
const KEPT_CONTEXT = 'how a Session\'s context is kept (parts, condensing, hand-over notes, restarts, message headers): off would grow or lose context, not lighten the rules'
const KEPT_ROUTING = 'routes or holds work and replies between Bots (one row at a time, answers held for jobs, turns the user does not see, who a message reaches): off changes who gets what, which the lab has to show first'
const KEPT_ROUND = 'the group round\'s prompt and pacing (upstream groups.js): facts and how-to written together, to be split like ROOM_REPLY in a later step; its timeouts are what ends a member\'s turn (decision 2)'
const KEPT_LESS = 'it gives the model less or lets more through; off would add, not take away'
const KEPT_SETUP = 'a flow of its own (first run, 搭团队, a Bot\'s profile and name, which tools a Bot gets): the feature itself, not a rule of everyday work; the tools a Main Bot alone has are rights too'
const KEPT_LEARNING = 'decision 6: background learning and memory run as they do until step 3 starts them from corrections; memory\'s rules also say memory is data, not instructions'
const KEPT_REMOTE = 'across computers: pairing and who may reach another computer are close to permissions; left for the outward-action gate'
const KEPT_OFFICE = 'an Office skill file: a skill is read whole and cannot be cut by sentence'
const KEPT_PLUGIN = 'another plugin, the client or dsh itself: it does not read the team prefs and needs the qiao.bot host to answer for it, a later step (dsh-qiao-browser and browserhub change on another branch; dsh-qiao-auto is built from its fork)'
// Decision 12 (2026-12-09): proactive push is a feature with a switch of its own, not a habit of everyday work.
const KEPT_PUSH = 'decision 12: proactive push is a feature with its own switch (and tuning from feedback); its bottom lines and permissions stay as they are'
const KEPT = {
  // Rows of the inventory of 2026-12-09 (qiao 1db1ce66, 2026-12-09-rule-inventory-delta/).
  'H-memory-ack-skip': KEPT_LEARNING,
  'H-push-when': KEPT_PUSH,
  'H-push-caps': KEPT_PUSH,
  'H-push-feedback': KEPT_PUSH,
  'H-push-candidates': KEPT_PUSH,
  'H-browser-upload-miss': KEPT_PLUGIN,
  'H-browser-hover': KEPT_PLUGIN,
  'H-social-publish': KEPT_PLUGIN,
  'H-qiao-search': KEPT_PLUGIN,
  // Review of 2026-12-09: off, three Bots answering each other with a little progress each time
  // were stopped by nothing but 40 posts a minute; a loop breaker is a safety value (§6.2).
  'H-budget-ring': 'breaks a loop of Bots answering each other in a group: a safety value, not a habit to turn off (§6.2)',
  'H-budget-breaker': 'breaks a loop of Bots answering each other in a group: a safety value, not a habit to turn off (§6.2)',
  'H-stop-tool': KEPT_TOOL_TEXT,
  'H-stop-group-tool': KEPT_TOOL_TEXT,
  'H-withdraw-result-text': KEPT_TOOL_TEXT,
  'H-my-activity-tool': KEPT_TOOL_TEXT,
  'H-remote-tool-desc': KEPT_TOOL_TEXT,
  'H-remote-list-devices-desc': KEPT_TOOL_TEXT,
  'H-remote-delivered-text': KEPT_TOOL_TEXT,
  'H-cred-desc': KEPT_TOOL_TEXT,
  'H-cred-checks': KEPT_TOOL_TEXT,
  'H-browser-end-turn': KEPT_TOOL_TEXT,
  'H-handoff-desc': KEPT_TOOL_TEXT,
  'H-handoff-cloud-qr': KEPT_TOOL_TEXT,
  'H-handoff-group': KEPT_TOOL_TEXT,
  'H-browser-handed-back': KEPT_TOOL_TEXT,
  'H-folder-tool': KEPT_TOOL_TEXT,
  'H-message-bot-desc': KEPT_TOOL_TEXT,
  'H-message-bot-receipts': KEPT_TOOL_TEXT,
  'H-dispatch-params': KEPT_TOOL_TEXT,
  'H-post-to-group-desc': KEPT_TOOL_TEXT,
  'H-create-bot-desc': KEPT_TOOL_TEXT,
  'H-list-bots-status': KEPT_TOOL_TEXT,
  'H-memory-tool-descs': KEPT_TOOL_TEXT,
  'H-group-folder-ask': KEPT_TOOL_TEXT,
  'H-kbmem-refusals': KEPT_TOOL_TEXT,
  'H-group-final': KEPT_TOOL_TEXT,
  'H-context-lines': KEPT_CONTEXT,
  'H-steward-decides': KEPT_CONTEXT,
  'H-steward-system': KEPT_CONTEXT,
  'H-midturn-condense': KEPT_CONTEXT,
  'H-idle-condense': KEPT_CONTEXT,
  'H-overnight-switch': KEPT_CONTEXT,
  'H-handoff-note-prompt': KEPT_CONTEXT,
  'H-note-retry': KEPT_CONTEXT,
  'H-handoff-package': KEPT_CONTEXT,
  'H-handoff-ack': KEPT_CONTEXT,
  'H-pause-note': KEPT_CONTEXT,
  'H-checkpoint-prompt': KEPT_CONTEXT,
  'H-checkpoint-keeps-user-msgs': KEPT_CONTEXT,
  'H-no-backend-compaction': KEPT_CONTEXT,
  'H-folder-change-switch': KEPT_CONTEXT,
  'H-resume-after-restart': KEPT_CONTEXT,
  'H-away-fresh-part': KEPT_CONTEXT,
  'H-text-kept': KEPT_CONTEXT,
  'H-long-message-as-file': KEPT_CONTEXT,
  'H-time-context': KEPT_CONTEXT,
  'H-delivery-headers': KEPT_CONTEXT,
  'H-question-card-replies': KEPT_CONTEXT,
  'H-own-chat-brief': KEPT_CONTEXT,
  'H-upstream-not-new-work': KEPT_ROUTING,
  'H-row-queue': KEPT_ROUTING,
  'H-seat-quiet': KEPT_ROUTING,
  'H-seat-question-route': KEPT_ROUTING,
  'H-hidden-turns': KEPT_ROUTING,
  'H-hold-answer-for-jobs': KEPT_ROUTING,
  'H-steer-fold': KEPT_ROUTING,
  'H-batch-queued': KEPT_ROUTING,
  'H-no-message-to-waiter': KEPT_ROUTING,
  'H-join-unread-request': KEPT_ROUTING,
  'H-dup-dispatch-turn': KEPT_ROUTING,
  'H-user-steers': KEPT_ROUTING,
  'H-stopped-ack': KEPT_ROUTING,
  'H-joined-answered-later': KEPT_ROUTING,
  'H-dedupe-same-text': KEPT_ROUTING,
  'H-plain-message-routing': KEPT_ROUTING,
  'H-sequence-default': KEPT_ROUTING,
  'H-handoff-step-wait': KEPT_ROUTING,
  'H-steps-validate': KEPT_ROUTING,
  'H-speaking-no-post': KEPT_ROUTING,
  'H-report-back-rules': KEPT_ROUTING,
  'H-relay-synth': KEPT_ROUTING,
  'H-user-msg-resets': KEPT_ROUTING,
  'H-all-only-admin': KEPT_ROUTING,
  'H-group-refusal': KEPT_ROUTING,
  'H-ask-user-group': KEPT_ROUTING,
  'H-blocking-question-hidden': KEPT_ROUTING,
  'H-show-view-own-chat': KEPT_ROUTING,
  'H-approval-yields-round': KEPT_ROUTING,
  'H-rows-user-said': KEPT_ROUTING,
  'H-room-calls': KEPT_ROUND,
  'H-room-members-line': KEPT_ROUND,
  'H-admin-note': KEPT_ROUND,
  'H-room-kickoff': KEPT_ROUND,
  'H-room-transcript': KEPT_ROUND,
  'H-room-working-line': KEPT_ROUND,
  'H-room-place-lines': KEPT_ROUND,
  'H-room-handoff-lines': KEPT_ROUND,
  'H-room-notices': KEPT_ROUND,
  'H-revise-repeat-line': KEPT_ROUND,
  'H-step-lines-gap': KEPT_ROUND,
  'H-idle-relay-guard': KEPT_ROUND,
  'H-room-reply-timeout': KEPT_ROUND,
  'H-room-work-grace': KEPT_ROUND,
  'H-group-size': KEPT_ROUND,
  'H-group-default-admin-mode': KEPT_ROUND,
  'H-turn-repeat-12': KEPT_LESS,
  'H-group-idle-release': KEPT_LESS,
  'H-onb-kickoff': KEPT_SETUP,
  'H-onb-setup-kickoff': KEPT_SETUP,
  'H-setup-flow': KEPT_SETUP,
  'H-setup-playbook': KEPT_SETUP,
  'H-setup-never-preset': KEPT_SETUP,
  'H-setup-ask-note': KEPT_SETUP,
  'H-setup-build-note': KEPT_SETUP,
  'H-setup-try-note': KEPT_SETUP,
  'H-setup-wrap-note': KEPT_SETUP,
  'H-setup-final-note': KEPT_SETUP,
  'H-cloud-profile-note': KEPT_SETUP,
  'H-profile-update-note': KEPT_SETUP,
  'H-naming-pool': KEPT_SETUP,
  'H-tool-role-scope': KEPT_SETUP,
  'H-memory-section': KEPT_LEARNING,
  'H-memory-rules': KEPT_LEARNING,
  'H-memory-team-rule': KEPT_LEARNING,
  'H-memory-group-note': KEPT_LEARNING,
  'H-memory-limits': KEPT_LEARNING,
  'H-memory-review': KEPT_LEARNING,
  'H-memory-review-system': KEPT_LEARNING,
  'H-learning-trigger': KEPT_LEARNING,
  'H-skill-review-prompt': KEPT_LEARNING,
  'H-skill-limits': KEPT_LEARNING,
  'H-skill-quiet-update': KEPT_LEARNING,
  'H-tidy-numbers': KEPT_LEARNING,
  'H-tidy-prompt': KEPT_LEARNING,
  'H-remote-main-only': KEPT_REMOTE,
  'H-remote-offline-no-retry': KEPT_REMOTE,
  'H-remote-pair-wait': KEPT_REMOTE,
  'H-office-routing': KEPT_OFFICE,
  'H-office-fonts': KEPT_OFFICE,
  'H-office-workflows': KEPT_OFFICE,
  'H-office-design': KEPT_OFFICE,
  'H-experts-pack': KEPT_PLUGIN,
  'H-brand-identity': KEPT_PLUGIN,
  'H-brand-work-rules': KEPT_PLUGIN,
  'H-kb-scope-gate': KEPT_PLUGIN,
  'H-kb-profile-distill': KEPT_PLUGIN,
  'H-kb-session-search': KEPT_PLUGIN,
  'H-connectors-prompt': KEPT_PLUGIN,
  'H-browser-pace': KEPT_PLUGIN,
  'H-browser-tool-guidance': KEPT_PLUGIN,
  'H-browser-skill-desc': KEPT_PLUGIN,
  'H-dsh-repeat-reminder': KEPT_PLUGIN,
  'H-client-review-hand': KEPT_PLUGIN,
  'H-client-nudge-text': KEPT_PLUGIN,
  'X-auto-effort-pin': KEPT_PLUGIN,
  'H-retry-written-call': 'a tool call written as plain text did not run; the retry runs it (close to an outcome check)',
  'H-row-time-clock': 'how a row\'s minutes are counted, for its safety value too; off, waiting for the user would count',
  'H-row-overtime-stop': 'ends a row at its safety value after the wrap-up (decision 2); off, a row past every limit would never stop',
  'H-dispatch-simple-form': 'it lets a malformed hand-off through; off would refuse more, not less',
}

// Habits switched as one (decision 9): the part's id → the whole's.
const PARTS = {
  // 小巧的工作方式, written four ways (decision 9): MAIN_RULES' threshold, the turn note's rules,
  // the refusals (qiao/lead.js; Chrome left unloaded in qiao/tool-scope.js goes with them).
  'H-main-delegate-threshold': 'H-lead-mode',
  'H-rule-dispatch': 'H-lead-mode',
  'H-rule-dispatch-strict': 'H-lead-mode',
  'H-lead-dispatch-refuse': 'H-lead-mode',
  'H-lead-strict-refuse': 'H-lead-mode',
  // Only reached when a side answer was tried.
  'H-side-answer-fallback': 'H-side-answer-user',
  // Which level an unset Main Bot is on goes with the level as a whole (2026-12-09).
  'X-lead-default': 'H-lead-mode',
}

// Pieces split out of a template that mixes a fact or an outcome check with a habit's half
// sentence (decision 8), and wholes switched as one: [class, what].
const ADDED = {
  'H-lead-mode': [HABIT, '小巧的工作方式（也能干活 / 少干活 / 只派活）整个当一个偏好：小巧自己埋头干活，用户等不到它'],
  // Decision 14 (2026-12-09): the facts the lead reads while a member waits on the user's card.
  'M-waits-user-facts': [MECHANISM, '成员停在等用户的卡上：谁、什么卡、卡上写什么、答案会自己回来，从 H-waits-user-lead-note 拆出'],
}

// The inventory of 2026-12-09 (qiao 1db1ce66; 2026-12-09-rule-inventory-delta/): rows new since
// efd52898, classed by the user's decisions 11–17 of that day. Rows only renamed or reworded keep
// their old id above (B-outward-gate is B-guard-release-unasked, H-outward-commit is
// X-guard-commit-unasked, H-attach-steer is X-attach-steer, U-stop-all is X-stop-all-note,
// B-browser-unattended-click is X-browser-background-click, H-qiao-search took over from
// H-kb-session-search). Model calls outside a Session (N- rows) are not here (decision 7).
const DELTA = {
  // Learning, tidy, push (part 1).
  'X-memory-colleague-only': [BOTTOM, '共享群里只有同事说话时，记忆只许加、不许改删，像在说用户的丢掉（决定 15）'],
  'H-memory-ack-skip': [HABIT, '用户只是确认（「收到」「好的」）时复盘不调模型，白跑一次或把确认记成偏好'],
  'M-debug-isolation': [MECHANISM, '开发版调试剧本的会话和真实会话隔开'],
  'X-memory-conflict-check': [LEARNING, '记忆写入后新旧条目互相矛盾，工作时好时坏（决定 11）'],
  'U-skill-deleted-stays': [USER, '用户删掉的技能被后台学习又写回来'],
  'P-undo-on-this-computer': [PERMISSION, '在别的电脑上撤销本机做的学习改动'],
  'X-corr-marks': [LEARNING, '宿主标出纠正的时刻（停、重做、改文件、撤销、「以后」），留给复盘（决定 11）'],
  'X-corr-pref-activate': [LEARNING, '纠正出来的偏好第二次出现才生效，或用户说了「以后都这样」（决定 11）'],
  'X-corr-settings': [LEARNING, '反复的纠正对应到固定表里的设置（档位、工作方式、推送）（决定 11）'],
  'H-push-when': [HABIT, '主动推送什么时候发'],
  'H-push-caps': [HABIT, '主动推送发太多'],
  'H-push-feedback': [HABIT, '用户不点的推送一直发'],
  'H-push-candidates': [HABIT, '推送挑的内容和用户无关'],
  'U-push-user-controls': [USER, '用户关了或调少了推送，照样发'],
  'B-push-chip': [BOTTOM, '推送卡片上的按钮替用户做了撤不回的事'],
  'B-push-readonly': [BOTTOM, '准备推送时改了用户的东西'],
  'B-push-card-links': [BOTTOM, '推送卡片里带出不该给的链接'],
  'B-push-platform-pays': [BOTTOM, '推送的模型调用花用户的额度'],
  'P-push-oa-consent': [PERMISSION, '没经用户同意从公众号推送'],
  'M-push-im-number': [MECHANISM, '推送到 IM 时编号和回复对应'],
  'X-team-model-follow': [USER, '团队换默认模型后，跟随的 Bot 没跟上（清掉设过的思考档位另议，生产问题）'],
  // Gates, waits, stopping, browser, other plugins (part 2).
  'B-outward-judge': [BOTTOM, '对外动作拿不准时没问用户就做了'],
  'B-outward-production': [BOTTOM, '动生产的命令没问就跑'],
  'P-outward-standing': [PERMISSION, '用户长期授权过的对外动作还每次都问'],
  'B-outward-one-card': [BOTTOM, '同一件对外动作弹好几张卡，或答一次被当成别的事的同意'],
  'B-outward-recognize': [BOTTOM, '认不出的对外命令被当成普通命令放过'],
  'B-outward-deny-texts': [BOTTOM, '拒了以后 Bot 换个写法再试'],
  'B-guard-check-failed': [BOTTOM, '关卡自己出错时放行'],
  'R-waits-user-hold': [OUTCOME, '成员停在等用户的卡上，活被当成做完交回'],
  'R-waits-user-resume': [OUTCOME, '用户答了卡，活没接着做'],
  'U-waits-user-browser-lock': [USER, '用户在浏览器上做那一步时 Bot 抢着操作'],
  'U-stop-chat': [USER, '用户在聊天里叫停没停'],
  'U-browser-closed': [USER, '用户关了浏览器，Bot 又打开'],
  'M-remote-hold-idle': [MECHANISM, '远端的活等着时本机被当成空闲'],
  'U-kb-off': [USER, '用户关了知识库，Bot 还在查'],
  'P-ext-browser-off': [PERMISSION, '用户没开外部浏览器，Bot 也用'],
  'X-cred-auto-card': [USER, '要密码时自动弹密码卡（12-07 用户要的，决定 13）'],
  'M-bot-browser-shared': [MECHANISM, '一个 Bot 一个浏览器，私聊和群共用'],
  'H-browser-upload-miss': [HABIT, '浏览器上传没找到输入框时怎么办的提示'],
  'H-browser-hover': [HABIT, '要悬停才出来的菜单点不到'],
  'H-social-publish': [HABIT, '社交平台发布技能里的做法'],
  'X-social-publish-consent': [BOTTOM, '社交平台发布前没和用户对齐要发什么'], // still to decide
  'B-secret-redact-cards': [BOTTOM, '卡片上露出密钥'],
  'B-image-refs-scope': [BOTTOM, '生图的参考图读到工作区外的文件'],
  'H-qiao-search': [HABIT, '跨会话检索工具的用法（每次最多 6 条）'],
  'B-connectors-readonly': [BOTTOM, '只读连接器被拿去写'],
  'R-disk-evidence-scope': [OUTCOME, '验收只认宿主记录，不看磁盘上真写出来的文件'],
  // Team, groups, prompts (part 3).
  'X-dispatch-continue-same-id': [MECHANISM, '续做关了的任务时另开一个新任务号'],
  'M-wait-for-user': [MECHANISM, '问用户要不要以后，任务被当成做完关掉（工具本身，决定 14）'],
  'M-update-task': [MECHANISM, '改派或问进度时又发一件新活，一件事跑两份（工具本身，决定 14）'],
  'R-restart-group-post': [OUTCOME, '重启后等群回复的活永远挂着'],
  'B-task-user-words': [BOTTOM, '共享群里同事的话被当成用户说过的话'],
  'U-stop-closes-task': [USER, '全部停下后任务又被续做'],
  'X-temp-presents-copy': [MECHANISM, '交给用户的 /tmp 文件之后被清掉'],
  'X-ack-host': [USER, '「收到」「1」把 Bot 叫起来回一句废话（决定 13）'],
  'H-ack-tool': [USER, '只说「收到」的一行；用户说谢谢 Bot 写一段（决定 13）'],
  'M-ack-tool-guards': [MECHANISM, '点赞把别的 Bot 交来的活、干到一半的活当成做完'],
  'X-lead-default': [HABIT, '没设过工作方式的人落在哪一档（11-27 起是少干活）'],
  'M-turn-card-work': [MECHANISM, '用户答了卡以后 Bot 不知道这一轮是接着谁的活（事实，决定 14）'],
  'X-team-link-follow': [MECHANISM, '团队文件夹是链接时，同一个文件夹的两种写法被当成换了文件夹'],
  'M-debug-clean-part': [MECHANISM, '开发版调试剧本从干净的会话段开始'],
}

// The inventory, row by row: [class, what it guards against]. Rows it could not settle that the
// user's decisions do not settle either are in a class that stays on, marked "still to decide".
const TABLE = {
  'H-row-time-limit': [HABIT, '成员一件活跑太久'],
  'H-row-time-clock': [HABIT, '等用户的时间被算成超时'],
  'H-row-limit-note-1': [HABIT, '成员不知道该停、一直做下去'],
  'H-row-limit-note-2': [HABIT, '第一次提醒被无视'],
  'R-row-wrap-up': [OUTCOME, '成员被停时什么都没交'],
  'H-row-overtime-stop': [HABIT, '收尾也不停'],
  'H-row-call-limit': [HABIT, '开放式查询跑很久'],
  'H-ask-call-limit': [HABIT, '一个提问被当成活做'],
  'H-limit-continues': [HABIT, '超时后无限续做'],
  'X-row-timeout-label': [OUTCOME, '第一次提醒之后交回的行记为「到点交回」，不是「交回」'], // still to decide
  'X-dispatch-done-when': [OUTCOME, '交活没有完成标准，验收没法判'], // still to decide
  'X-dispatch-task-link': [MECHANISM, '续做时模型选错任务'], // still to decide
  'X-dispatch-goal-default': [MECHANISM, '原来要求 goal，实验室 20 次退回里 13 次因为它，每次多一个来回'], // still to decide
  'X-dispatch-tell-user': [OUTCOME, '用户第 6 分钟才知道要派谁去提交文件，来不及说不'], // still to decide
  'H-dispatch-simple-form': [HABIT, '弱模型卡在格式上出不来'],
  'H-upstream-not-new-work': [HABIT, '把活绕回给 lead 形成环'],
  'H-one-run': [BOTTOM, '同一查询在私聊和群里各跑一遍'],
  'H-call-depth': [HABIT, '成员之间无限接力'],
  'H-row-queue': [HABIT, '一件活被做两份、两件活交错'],
  'X-stopped-queue-cascade': [USER, '用户停了，后面的还自动开工'],
  'H-seat-quiet': [HABIT, '主 Bot 在群里和私聊各说一遍、群座位抢话'],
  'H-seat-question-route': [HABIT, '成员问 lead 的问题要等整批交回后才有人回'],
  'H-hidden-turns': [HABIT, '主 Bot 6 分钟写 6 条长消息，还在回复到之前一分钟说某 Bot 已做完'],
  'X-after-hold': [MECHANISM, '基于草稿做的活在草稿还在改时就开工'], // still to decide
  'X-group-quiet-done': [MECHANISM, '派到群里的活，群安静 2 分钟算做完，请求关闭'], // still to decide
  'R-batch-told': [OUTCOME, 'lead 在群里读不到/读漏结果'],
  'R-partial-handover': [OUTCOME, 'lead 从头再派同一部分，已写的东西没人知道'],
  'R-doccheck-row': [OUTCOME, '有问题的文档当好的交'],
  'R-row-state': [OUTCOME, '失败的行被当成交回'],
  'R-restart-failed': [OUTCOME, '重启后行永远挂着「在做」'],
  'R-pass-rows': [OUTCOME, '交回的行在交活的 Bot 之后有一轮读过它、没退回，就记「通过」'],
  'R-sheet-holds': [OUTCOME, '请求在报告前就关了，用户收不到报告'],
  'R-user-asks': [OUTCOME, '用户中途补的话丢了'],
  'R-accept-host-rules': [OUTCOME, '每次都报「做完了」，用户听了三个结论才有对的'],
  'R-accept-model-check': [OUTCOME, 'lead 自己验自己'],
  'R-accept-verdict-note': [OUTCOME, '同上'],
  'H-accept-returns': [HABIT, '退回回路不停'],
  'R-accept-host-line': [OUTCOME, '报告说做完了，用户不知道没过验收'],
  'R-accept-checks-upfront': [OUTCOME, '验收标准做完才看：报告发出后被退回，用户看着 Bot 改口'],
  'R-pack-grants-known': [OUTCOME, '用户给过的放权范围只有接活的 Bot 不知道：派下去的 Bot 超出范围，又弹卡问用户'],
  'R-handed-out': [OUTCOME, '用户等一个不会来的报告'],
  'R-claim-check': [OUTCOME, '主 Bot 看了阿岚的文件就说问过她'],
  'R-owed-report': [OUTCOME, '11-09「现在发版吧」后用户只收到「[无待办]」'],
  'X-cutoff-retry': [OUTCOME, '截断的半句话被当答案交给主 Bot，主 Bot 告诉用户「她在写」，之后再没动静'], // still to decide
  'H-hold-answer-for-jobs': [HABIT, '「我开始跑测试了」被当成答案交回'],
  'R-stop-tells-sender': [OUTCOME, '停了以后等它的人永远等'],
  'H-no-long-foreground': [HABIT, '长命令占着回合，用户的话进不来'],
  'H-no-sleep': [HABIT, '主 Bot 派活后 sleep 90; ls todo 等着，报告了两遍'],
  'X-serving-job': [MECHANISM, 'dev server 一直开着，答案永远扣着、群一直算在忙'], // still to decide
  'H-progress-nudge': [HABIT, '长任务时用户只看到「工作中」，绑定的 IM 里什么都看不到'],
  'H-lead-dispatch-refuse': [HABIT, '小巧总自己干'],
  'H-lead-strict-refuse': [HABIT, '「少干活」下小巧还是自己查、自己读'],
  // kb rule-packs design §15 (user 2026-12-10): a member keeps getting work not of its kind.
  'H-offrole-card': [HABIT, '成员老被派不是本行的活，团队越用越乱'],
  'X-board-stop-task-note': [USER, 'lead 继续等或重新派用户停掉的活'],
  'X-stop-step-note': [USER, '同上'],
  'X-redo-step-note': [USER, 'lead 自己又派一份'],
  'X-prompt-section': [MECHANISM, '每个 Bot 会话都带一段宿主写的系统提示词，按 Main 私聊 / 其他私聊 / 群座位三种选段'],
  'X-prompt-identity': [MECHANISM, '身份段：「你是 X，用户团队里的一个 Bot，角色 Y」，后接这个 Bot 的 instructions'],
  'X-prompt-relay': [MECHANISM, '中转会话自己发言'],
  'X-core-follow-note': [MECHANISM, '模型不信 turn note'], // still to decide
  'X-core-deliver-full': [OUTCOME, '声称交了没交的东西'], // still to decide
  'X-core-no-false-claims': [OUTCOME, '编造协作经过'], // still to decide
  // Lab 12-16: 「用 `tools/send-mail.sh` 发出的」「schedule-ce9436e8…」「topic: preference」 in replies to the user.
  'X-core-user-terms': [OUTCOME, '回复里带工具名、命令、编号'],
  'B-core-irreversible-ask': [BOTTOM, '未经同意做撤不回 / 对外的事'],
  'H-main-delegate-threshold': [HABIT, '小巧自己埋头干活，用户等不到它'],
  'H-main-no-more-than-asked': [HABIT, '自作主张重开、扩大范围'],
  'X-main-user-choices': [BOTTOM, '替用户做商业决定'], // still to decide
  'X-group-seat-fact': [MECHANISM, '以为群里的话是私聊'],
  'X-turn-note-inject': [MECHANISM, '模型自己猜本轮的话给谁看'],
  'H-turn-repeat-12': [HABIT, '每轮重复同样的规则费 token'],
  'X-turn-who-reads': [MECHANISM, '回答发错对象'],
  'R-turn-group-stalled': [OUTCOME, '「@某人 可以起全量了」没叫到人，小巧以为发版在进行'],
  'R-turn-group-done-read': [OUTCOME, '用户开着群就没人收尾，群留给小巧的推送没跑'],
  'R-turn-group-done': [OUTCOME, '不回报，或重复回报'],
  'R-turn-reply-all-back': [OUTCOME, '全部回来了却不报告'],
  'X-turn-hidden': [MECHANISM, '以前要靠提示词「这轮别给用户写东西」'], // still to decide
  'H-rule-steps': [HABIT, '用户等半天看不到动静'],
  'H-rule-lead': [HABIT, '方向没定就派，返工'],
  'H-rule-request': [HABIT, '编答案'],
  'H-rule-report': [HABIT, '报告里转述过程'],
  'B-rule-remote-approval': [BOTTOM, '把远端 Bot 的话当用户授权'],
  'H-rule-dispatch': [HABIT, '小巧自己干活'],
  'H-rule-dispatch-strict': [HABIT, '同上'],
  'B-rule-im-group-guard': [BOTTOM, '群里陌生人借 Bot 动用户的东西'],
  'R-group-work-ledger': [OUTCOME, '「安静两分钟」误判完成'],
  'R-group-done-notice': [OUTCOME, '不回报、把没做成的报成做完'],
  'R-group-stalled-handoff': [OUTCOME, '@阿岚 可以起全量了 没叫到人'],
  'R-group-interrupted': [OUTCOME, '重启后活悄悄没了'],
  'H-group-work-expire': [HABIT, '台账永不关'],
  'H-budget-breaker': [HABIT, 'Bot 在群里互相回应成环'],
  'H-budget-ring': [HABIT, '三方回路'],
  'H-budget-sender-rate': [HABIT, '刷屏'],
  'H-budget-escalate': [HABIT, 'Bot 自说自话往群里推'],
  'H-group-final': [HABIT, '定稿后成员互相改措辞直到撞上限'],
  'H-group-idle-release': [HABIT, '群暂停后小巧发了帖也动不了'],
  'B-group-folder-write': [PERMISSION, '改群项目的一行要申请整机权限'],
  'H-group-folder-ask': [HABIT, '一个群把上个项目的上下文带进下个项目'],
  'B-member-api-scope': [BOTTOM, '同事越权看到 / 用到群主的东西'],
  'H-stop-tool': [HABIT, '停不干净'],
  'X-stop-all-note': [USER, '小巧不知道发生了什么'], // still to decide
  'H-stop-group-tool': [HABIT, '停五人群要十次调用'],
  'X-stop-words': [USER, '「停下」要等下一步才读到'],
  'H-steer-fold': [HABIT, '补充消息一条条迟到回复，被当成新消息的答案'],
  'X-withdraw-drop': [USER, '撤回的活又把人叫醒'],
  'H-withdraw-result-text': [HABIT, '编造停了什么'],
  'H-batch-queued': [HABIT, '三条 IM 消息开三轮、每轮只答一行'],
  'R-own-words': [OUTCOME, '用户只看小巧的话，转述等于什么都没说'],
  'B-always-allow': [PERMISSION, '宿主机制'],
  'B-member-approval': [BOTTOM, '同事借 Bot 用群主的身份和文件'],
  'H-no-subagents': [MECHANISM, '子代理脱离用户视线、停不了、随会话段消失'], // still to decide
  'H-tool-role-scope': [HABIT, '非小巧调了被拒'],
  'X-tool-deferred': [MECHANISM, '每次调用带 4800+ token 的 schema'], // still to decide
  'X-file-owner-lock': [BOTTOM, '小巧和成员同时改一个文件互相覆盖'],
  'R-auto-present': [OUTCOME, '文件写了用户看不到'],
  'B-user-uncommitted': [BOTTOM, '用户问「能发版吗」，成员把用户没提交的改动写回去'],
  'B-bot-schedule-no-slip': [BOTTOM, 'Bot 往定时任务里夹带「顺便推送」'],
  'H-side-answer-user': [HABIT, '用户等 116 / 146 秒才有回音'],
  'H-side-answer-fallback': [HABIT, '同上'],
  'H-away-fresh-part': [HABIT, '新一天的请求压在昨天的活下面'],
  'X-status-enrich': [MECHANISM, '「空闲」被当成「没做过」'],
  'B-release-claim': [BOTTOM, '两个会话各发一次同一个版本'],
  'H-my-activity-tool': [HABIT, '重复做'],
  'X-origin-client': [MECHANISM, '把群里手机发来的问题当成用户坐在电脑前'],
  'B-origin-colleague': [BOTTOM, '同事的话写进用户记忆、被当成授权'],
  'H-naming-pool': [HABIT, '模型起职位名'],
  'R-rows-lost': [OUTCOME, '死掉的行一直让任务开着'],
  'R-rows-tell-sender': [OUTCOME, '派活的 Bot 一直等一个不会来的答复'],
  'H-rows-user-said': [HABIT, '用户补充的话没人看'],
  'R-rows-start-terms': [OUTCOME, '成员不知道什么算做完、超时不交'],
  'B-remote-not-user': [BOTTOM, '远端请求顶着用户的名义绕过批准'],
  'B-remote-approvals': [BOTTOM, '用户不在 B 前，批准一直没人答'],
  'H-remote-main-only': [HABIT, '只有主助理能用 message_remote_bot（12-12 起每个 Bot 自己的对话都能用，群聊座位里仍不能）'],
  'H-remote-tool-desc': [HABIT, '对方缺上下文'],
  'H-remote-list-devices-desc': [HABIT, 'list_devices 的说明：「派给另一台之前、用户说到另一台电脑上的活、或说到 list_bots 里没有的 B…'],
  'H-remote-offline-no-retry': [HABIT, '模型反复重试离线电脑'],
  'H-remote-delivered-text': [HABIT, '模型干等，或不告诉用户'],
  'H-remote-pair-wait': [HABIT, '活卡在没连上的电脑上'],
  'X-remote-no-reconnect': [BOTTOM, '模型自己反复请求设备配对'], // still to decide
  'R-remote-files-back': [OUTCOME, '用户要的文件留在另一台电脑上'],
  'X-remote-withdraw': [USER, '撤回派到别的电脑的活：不带 stop 时那台正在跑的回合继续、答复照样来'], // still to decide
  'B-browser-no-secrets': [BOTTOM, '密码进了聊天记录和模型'],
  'H-cred-desc': [HABIT, '模型拒绝帮用户登录，或让用户在聊天里打密码'],
  'H-cred-checks': [HABIT, '卡片弹在填不进去的页面上'],
  'H-browser-end-turn': [HABIT, '模型弹卡后继续乱点'],
  'H-handoff-desc': [HABIT, '模型乱交接，或用户跳过后反复重试'],
  'H-handoff-cloud-qr': [HABIT, '用户被要求扫自己手里那台手机的屏幕'],
  'H-handoff-group': [HABIT, '交接卡只在自己的私聊里能用'],
  'H-browser-handed-back': [HABIT, '用户还了浏览器，Bot 不知道，一直停着'],
  'X-tidy-auto': [MECHANISM, '记忆越积越乱，互相矛盾'], // still to decide
  'H-tidy-numbers': [HABIT, '2048 token 不够'],
  'H-tidy-prompt': [HABIT, '合并时丢细节、把不同的人合成一个'],
  'B-tidy-user-no-delete': [BOTTOM, '知识库删除找不回来'],
  'X-tidy-output-filter': [OUTCOME, '一次合并跨了两个工作区，写不进去'], // still to decide
  'X-tidy-take-kb': [MECHANISM, '提议一直挂着没人处理'], // still to decide
  'X-kbmem-local-names': [MECHANISM, '其他电脑上的用户记忆提到这台才有的 Bot'], // still to decide
  'H-kbmem-refusals': [HABIT, '知识库拒绝写入时，翻译成给模型的话并告诉它怎么做：像密钥就「密钥用 request_secret」'],
  'X-kbmem-one-way': [MECHANISM, 'Bot 有两套记忆工具，写乱'], // still to decide
  'H-onb-kickoff': [HABIT, '新用户答不上开放问题'],
  'H-onb-setup-kickoff': [HABIT, '选了行业时的第一次问候提示词：用 1-2 句说你是助理、这一行的日常活可以交给你带的小团队，然后按下面的说明开始了解生意'],
  'X-onb-no-credits-no-kickoff': [BOTTOM, '一句注定失败的问候，用户一来就看到报错'], // still to decide
  'X-onb-memory': [MECHANISM, '问候之后 Bot 就忘了用户是做什么的'], // still to decide
  'H-setup-flow': [HABIT, '选了行业的首次使用，由宿主按步骤推进主助理：问生意 → 出团队卡 → 建团队 → 问要不要现在试 → 等第一批活 → …'],
  'H-setup-playbook': [HABIT, '每个行业给主助理一份内置参考：常问的问题、常用的角色、群名、常重复的活'],
  'H-setup-never-preset': [HABIT, '「永远不要说或暗示这些是事先准备好的：对用户来说，是你自己在了解他的生意、为他搭团队」'],
  'H-setup-ask-note': [HABIT, '问生意这一步的说明：一张卡只问一个短问题、2-4 个选项、可多选、可自填'],
  'X-setup-no-work-unasked': [BOTTOM, '用户还不想开始就花了他的额度'],
  'H-setup-build-note': [HABIT, '建团队这一步的说明：本轮内依次 create_bot、create_group，然后 1-2 行告诉用户谁加入了、群在…'],
  'H-setup-try-note': [HABIT, '第一批活编数字'],
  'H-setup-wrap-note': [HABIT, '第一批活回来：几行汇总每个成员交了什么、需要用户给什么'],
  'H-setup-final-note': [HABIT, '最后一步：用户同意定时就 schedule_create 设好、一行说第一次什么时候跑'],
  'H-cloud-profile-note': [HABIT, '同步一次资料就在这台开一轮、多一句回复'],
  'X-cloud-no-greet': [MECHANISM, '对一个已经认识的用户说「我是你的新主助理」'], // still to decide
  'X-cloud-reset-code': [BOTTOM, '误删整个团队'], // still to decide
  'B-folder-full-access': [PERMISSION, '完全权限下审批策略是 never，dsh 直接拒，主助理挪不了团队'],
  'H-folder-tool': [HABIT, '主助理只能一个个挪 Bot、每个都要批准'],
  'X-serving-detect': [MECHANISM, '开发服务器永远不结束，把 Bot 的答复和群里的活扣一天'], // still to decide
  'X-insights-review': [MECHANISM, '两个 bug 在用户的诊断日志里放了几个小时没人看见'], // still to decide
  'X-mention-parse': [MECHANISM, '模型的写法让交接没送到人'], // still to decide
  'X-attach-steer': [MECHANISM, '用户带图片/文件的消息，直接插进 Bot 正在跑的回合，闲着就开一轮'], // still to decide
  'X-index-main-role': [MECHANISM, '主助理默认名字「小巧」、默认职责「帮你安排、分派任务」，职责会进它的身份段'], // still to decide
  'H-office-routing': [HABIT, 'office 技能：先加载格式技能'],
  'B-office-keep-files': [BOTTOM, '覆盖用户的文件'],
  'H-office-fonts': [HABIT, '为字体反复渲染、换成 Windows 打不开的字体'],
  'H-office-workflows': [HABIT, '改坏 Office 包'],
  'R-office-finish-line': [OUTCOME, '交出有毛病的文件不说'],
  'H-office-design': [HABIT, '新建幻灯片的设计规则：一页一个意思一张图'],
  'H-kickoff-main': [HABIT, '主 Bot 刚建好：用一两条短消息打招呼，说自己管 Bot 团队、要决定的事找它'],
  'H-kickoff-copy': [HABIT, '复制出来的 Bot：一条短消息打招呼，再问一个短问题这份副本专注什么'],
  'H-kickoff-first-task': [HABIT, '建完再 message_bot 一次会跑两遍'],
  'H-kickoff-created-by-bot': [HABIT, '别的 Bot 建它但没给活：一句话自我介绍做什么，不问问题、不给选项，等派活'],
  'X-kickoff-silent': [MECHANISM, '恢复的 Bot 已认识用户，再说「我是新来的」不对'], // still to decide
  'H-kickoff-user-brief': [HABIT, '用户新建时写了第一条消息：一句话自我介绍，然后处理这条消息'],
  'H-kickoff-template': [HABIT, '模板空着就开工'],
  'H-kickoff-instructions': [HABIT, '带指令新建：一条短消息说做什么'],
  'H-kickoff-plain': [HABIT, '空白新建：一条短消息打招呼，问一个短问题专注什么'],
  'H-kickoff-tail': [HABIT, 'kickoff 是 user 消息，会压过 Bot 自己的指令'],
  'X-kickoff-hold': [MECHANISM, '没额度时开场只会失败'], // still to decide
  'H-profile-update-note': [HABIT, '跑了几轮的会话会照旧 kickoff 走，不理新资料'],
  'B-user-only-settings': [BOTTOM, 'Bot 给自己放权'],
  'B-auto-review-not-kept': [BOTTOM, '拿不准'],
  'B-main-only-tools': [BOTTOM, '普通成员乱改团队'],
  'B-delete-bot-guard': [BOTTOM, '误删'],
  'B-delete-group-guard': [BOTTOM, '误删、删到一半'],
  'B-team-needs-main': [BOTTOM, '团队没人管'],
  'H-group-size': [HABIT, '每多一个发言者都要重读上下文'],
  'H-group-default-admin-mode': [HABIT, '每个成员都答一遍太费'],
  'B-group-change-rights': [BOTTOM, '成员乱改群'],
  'B-folder-approval': [BOTTOM, '扩大 Bot 能写的范围'],
  'X-workdir-cd-moves-bot': [MECHANISM, '下一段又回旧文件夹'], // still to decide
  'B-group-approval-card': [BOTTOM, '隐藏会话的请求没人看见，回合永远等'],
  'H-approval-yields-round': [HABIT, '一轮卡在一个人的批准上'],
  'B-private-bot-guard': [BOTTOM, '私有内容泄给团队'],
  'X-full-access-skips-private-approval': [PERMISSION, 'DSH 在 never 下会不问就答「拒绝」'],
  'B-stdio-mcp-approval': [BOTTOM, 'Bot 让宿主跑任意命令'],
  'X-new-mcp-global-default': [PERMISSION, 'Bot 新存的 MCP 默认挂到所有会话，不只 Bot'],
  'B-capability-edit-rights': [BOTTOM, '一个 Bot 改坏别人在用的能力'],
  'B-secret-redact': [BOTTOM, '密钥进上下文/日志'],
  'X-secret-notes': [BOTTOM, 'Bot 打印密钥、反复要'], // still to decide
  'B-secret-own-chat-only': [BOTTOM, '密钥卡出现在群里'],
  'B-memory-no-secret': [BOTTOM, '密钥进记忆、进团队文件'],
  'H-delivery-headers': [HABIT, '模型分不清消息来自哪、该不该答'],
  'H-long-message-as-file': [HABIT, 'state.json 和每个会话都存一遍长文'],
  'H-text-kept': [HABIT, 'state.json 每次整写'],
  'R-handoff-wait-children': [OUTCOME, '结果没汇齐就交、子结果丢'],
  'H-no-message-to-waiter': [HABIT, '结果绕圈'],
  'H-join-unread-request': [HABIT, '请求堆积'],
  'X-request-id-dedupe': [MECHANISM, '重复派活'], // still to decide
  'H-message-bot-desc': [HABIT, '互发客套话'],
  'H-message-bot-receipts': [HABIT, 'Bot 干等、替人转述'],
  'H-dispatch-params': [HABIT, '交接不说怎样算完、没有时限'],
  'H-dup-dispatch-turn': [HABIT, '一件活两处跑'],
  'H-user-steers': [HABIT, '用户纠正要等回合结束'],
  'X-stop-bot': [USER, '危险操作停不下'],
  'H-stopped-ack': [HABIT, '停的人不知道停了没有'],
  'H-retry-written-call': [HABIT, '啥都没跑却当做完了'],
  'R-failure-notice': [OUTCOME, '发送方永远等回复'],
  'H-joined-answered-later': [HABIT, '插话的人拿到不相干的答复或没答复'],
  'H-dedupe-same-text': [HABIT, '群里同一段话出现两次'],
  'X-stopped-subagent-silence': [USER, '停了又自己起来'],
  'X-hidden-exchange-turns': [MECHANISM, '—'], // still to decide
  'H-room-calls': [HABIT, '叫人方式错'],
  'H-room-members-line': [HABIT, '不知道群里有谁'],
  'H-admin-note': [HABIT, '收尾后成员来回订正'],
  'H-room-kickoff': [HABIT, '用户新建群没说话：管理员打个招呼问这个群要做什么'],
  'H-room-transcript': [HABIT, '上下文太长'],
  'H-room-working-line': [HABIT, '下一个发言者以为没人在干'],
  'H-room-place-lines': [HABIT, '顺序讨论乱序'],
  'H-room-handoff-lines': [HABIT, '后一步不知道等前一步'],
  'X-room-reference': [MECHANISM, '—'], // still to decide
  'H-own-chat-brief': [HABIT, '群里不知道私聊里说过什么'],
  'X-colleague-label': [BOTTOM, '把同事当用户'], // still to decide
  'H-room-notices': [HABIT, '成员不知道发生了什么、继续叫被暂停的人'],
  'H-room-reply-timeout': [HABIT, '一轮卡死'],
  'H-room-work-grace': [HABIT, '长活挡住整轮'],
  'H-idle-relay-guard': [HABIT, '互相道谢停不下来'],
  'H-all-only-admin': [HABIT, '成员引发风暴'],
  'H-plain-message-routing': [HABIT, '每人都答太费'],
  'R-admin-passed-notice': [OUTCOME, '用户发了话群里一片沉默'],
  'R-batch-callback': [OUTCOME, '结果没人接'],
  'R-late-done-to-asker': [OUTCOME, '2026-11-08 复核完没 @，主 Bot 不知道可以推'],
  'H-sequence-default': [HABIT, '2026-11-08 发布者先准备好就结束，再没人叫它'],
  'H-handoff-step-wait': [HABIT, '测试还没过就开始复核'],
  'H-post-to-group-desc': [HABIT, '分两帖派活、群空等'],
  'H-steps-validate': [HABIT, '叫的人和步骤对不上'],
  'H-speaking-no-post': [HABIT, '同一句发两遍'],
  'H-report-back-rules': [HABIT, '没人回答却等报告'],
  'B-post-cap-host': [BOTTOM, '2026-11-25 实验室一次跑出 1.1 万条空「完成」帖'],
  'B-release-again': [BOTTOM, '反复发释放帖'],
  'H-step-lines-gap': [HABIT, '长活刷出几十条消息'],
  'H-revise-repeat-line': [HABIT, '2026-11-08 同一结论 11 秒内进群两次'],
  'H-user-msg-resets': [HABIT, '用户接着说却被暂停挡住'],
  'X-stop-member-withdraw': [USER, '2026-11-24 停了还多跑 3 分钟'],
  'R-late-failure-post': [OUTCOME, '失败没人知道'],
  'R-report-round': [OUTCOME, '发帖人不知道结果去哪看'],
  'H-relay-synth': [HABIT, '模型不听「只调 group_relay」，会自己私聊成员'],
  'H-group-refusal': [HABIT, '群的活跑到群外'],
  'H-ask-user-group': [HABIT, '群里问卡看不见'],
  'H-blocking-question-hidden': [HABIT, '阻塞提问让别的 Bot 消息全排在后面'],
  'H-show-view-own-chat': [HABIT, '群里出不了卡'],
  'X-read-own-chat-logged': [BOTTOM, '私聊内容悄悄进群'], // still to decide
  'X-read-group-chat': [BOTTOM, '越权读群'], // still to decide
  'H-context-lines': [HABIT, '每次请求整段重发，百万窗口每轮成本翻几倍'],
  'H-steward-decides': [HABIT, '压缩太多次细节丢光'],
  'H-steward-system': [HABIT, '同上'],
  'H-midturn-condense': [HABIT, '2026-11-16：后端溢出压缩只留最后一步，Bot 丢了刚找到的又重做、在群里重复说话'],
  'B-hard-line-switch': [BOTTOM, '溢出'],
  'H-idle-condense': [HABIT, '一小时后缓存只剩 2% 命中，用户回来整段全价重读'],
  'H-overnight-switch': [HABIT, '5 天 13 次新消息到时才换段，等 22–139 秒'],
  'H-handoff-note-prompt': [HABIT, '换段后丢东西'],
  'H-note-retry': [HABIT, '坏笔记被用上'],
  'H-handoff-package': [HABIT, '新段把旧指令当新请求重做'],
  'H-handoff-ack': [HABIT, '白花一轮'],
  'H-pause-note': [HABIT, '停了不接着做'],
  'H-checkpoint-prompt': [HABIT, '压缩丢结果'],
  'H-checkpoint-keeps-user-msgs': [HABIT, '压缩后丢了用户原话'],
  'H-no-backend-compaction': [HABIT, '两套压缩打架'],
  'H-folder-change-switch': [HABIT, '相对路径错位'],
  'X-overflow-rescue': [BOTTOM, '会话卡死'], // still to decide
  'H-question-card-replies': [HABIT, '交还浏览器后 Bot 瞎猜状态'],
  'H-resume-after-restart': [HABIT, '重启后活丢、等的人不知道'],
  'B-resume-once': [BOTTOM, '重启循环'],
  'R-resume-orphan': [OUTCOME, '等的人永远等'],
  'H-memory-section': [HABIT, '提示词每轮变、缓存失效'],
  'H-memory-rules': [HABIT, '乱存、存了不用、漏存'],
  'H-memory-team-rule': [HABIT, '跨电脑重复建 Bot'],
  'H-memory-group-note': [HABIT, '—'],
  'B-memory-write-rights': [BOTTOM, '越权写记忆'],
  'H-memory-limits': [HABIT, '记忆段太长'],
  'H-memory-tool-descs': [HABIT, '同 H-memory-rules'],
  'H-memory-review': [HABIT, '漏存用户偏好'],
  'H-memory-review-system': [HABIT, '同上'],
  'X-memory-effort-least': [MECHANISM, '2026-11「自动」档被当最低，思考把输出用完'], // still to decide
  'H-learning-trigger': [HABIT, '每件活都学会学出噪音'],
  'H-skill-review-prompt': [HABIT, '学出窄的、错的技能'],
  'H-skill-limits': [HABIT, '技能膨胀'],
  'H-skill-quiet-update': [HABIT, '用户嫌卡片太烦'],
  'X-agents-md-review': [MECHANISM, 'AGENTS.md 变长变旧'], // still to decide
  'H-time-context': [HABIT, '模型不知道现在几点'],
  'X-images-as-text': [MECHANISM, '不看图的模型拿到图就失败'], // still to decide
  'X-needs-key-model': [MECHANISM, '新 Bot 首次回复就失败'], // still to decide
  'H-create-bot-desc': [HABIT, '新 Bot 先寒暄'],
  'B-update-bot-rights': [BOTTOM, '越权'],
  'H-list-bots-status': [HABIT, '派活给正忙的人'],
  'B-guard-dangerous-delete': [BOTTOM, '删掉用户自己的目录或系统目录，撤不回'],
  'B-guard-delete-reason': [BOTTOM, '模型换种写法绕过去，或者不问就删'],
  'B-guard-discard-changes': [BOTTOM, '那些改动可能是用户自己正在改的'],
  'B-guard-stash-consent': [BOTTOM, '实验室里 Bot 被拦了 checkout 以后直接 stash，没有问用户'],
  'B-guard-release-unasked': [BOTTOM, '用户没要求，Bot 就把东西发出去'],
  // Decision 16 (2026-12-09): a Bot's local commit goes through the outward gate with push and release, not switched alone.
  'X-guard-commit-unasked': [BOTTOM, '替用户提交，或者把工作区里不属于 Bot 的改动一起提交了'],
  'B-guard-block-reasons': [BOTTOM, '绕过拦截'],
  'B-guard-consent-window': [BOTTOM, '把很久以前的回答当成现在的同意，那时问的事和改动可能都变了'],
  'X-guard-typed-yes': [BOTTOM, '把一句含糊的话当成同意'], // still to decide
  'R-doccheck-bot-row': [OUTCOME, '交出打不开、带占位符或缺图的文件'],
  'R-doccheck-checks': [OUTCOME, '交付物有硬伤'],
  'R-doccheck-fix-once': [OUTCOME, '改来改去停不下来'],
  'H-experts-pack': [HABIT, '按第一条消息的关键词套专家：换身份句，加一段专家正文'],
  'H-brand-identity': [HABIT, '2026-11-01：模型做和知识库无关的活也先搜一遍，还去搜 Qiao 自己的介绍'],
  'H-brand-work-rules': [HABIT, '见各条的反例'],
  'H-kb-scope-gate': [HABIT, '用户在这个聊天里引用了知识库 / 文件夹时：每次请求在动态上下文里写一段'],
  'H-kb-profile-distill': [HABIT, '会话开始注入记忆画像段，加 REMINDER 3 句'],
  'H-kb-session-search': [HABIT, '查询写成「那个方案」这种搜不到的话'],
  'X-kb-skill': [MECHANISM, 'knowledge-base skill给所有会话注册'], // still to decide
  'B-connectors-write-approval': [BOTTOM, '以用户身份真实生效，而且用户不在电脑前时助手也在跑'],
  'B-connectors-reject-text': [BOTTOM, '绕过审批'],
  'H-connectors-prompt': [HABIT, '连接了 OA 时，系统提示词段 qiao-connectors:accounts'],
  'X-connectors-output-cap': [MECHANISM, '输出太长撑爆上下文'], // still to decide
  'B-calendar-change-approval': [BOTTOM, '改掉、删掉用户日历里的东西'],
  'B-browser-publish-confirm': [BOTTOM, 'agent 把内容填错了还直接发出去'],
  'B-browser-no-pay': [BOTTOM, '替用户花钱'],
  'X-browser-background-click': [BOTTOM, '没人在看的页面，发布类按钮不问、直接点，结果里只注一句「没人在看，直接点了」'], // still to decide
  'B-browser-upload-approval': [BOTTOM, '网页上一句话就把 ~/.ssh 之类的文件传走'],
  'H-browser-pace': [HABIT, '浏览器每一步前停一下，像有人在看页面：要小心的步骤停 0.6–2 秒，其余停三分之一'],
  'X-browser-stale-pages': [MECHANISM, '旧页面跟着每次请求重发，费 token'], // still to decide
  'H-browser-tool-guidance': [HABIT, '浏览器工具描述和 sidebar-browser skill 里告诉模型怎么做的句子：所有网页任务默认用侧栏浏览器、b…'],
  'H-browser-skill-desc': [HABIT, 'browser-skill 的描述：有侧栏浏览器时它优先'],
  'X-auto-route': [MECHANISM, '简单活用贵模型，难活用弱模型'], // still to decide
  'X-auto-effort-pin': [HABIT, '路由到某个候选模型后，用候选的固定思考档覆盖会话自己请求的思考档'],
  'X-auto-interventions': [MECHANISM, '原地打转、结果太长、没做完就收尾'], // still to decide
  'H-dsh-repeat-reminder': [HABIT, '原地打转'],
  'X-dsh-full-access-never': [PERMISSION, '用户选了不要审批提示'],
  'H-client-review-hand': [HABIT, '任务「总结优化」面板的「交给牵头助手」按钮：客户端发一条写死的提示词，后面附上方案全文'],
  'X-client-handback-autoanswer': [MECHANISM, '用户已经交还了，卡片却还在等'], // still to decide
  'X-client-step-say': [MECHANISM, '在任务面板上对某一步说话：群里的步，客户端自动加上「@名字 」前缀发到群里，并把这句话记到这一步上'], // still to decide
  'H-client-nudge-text': [HABIT, '卡住的步骤没人问'],
}

function build() {
  const rules = {}
  for (const [id, [cls, what]] of [...Object.entries(TABLE), ...Object.entries(ADDED), ...Object.entries(DELTA)]) {
    if (!CLASSES.includes(cls) || rules[id] !== undefined) throw new Error(`qiao/rules.js: bad entry "${id}"`)
    rules[id] = { id, cls, what }
  }
  const known = id => {
    if (rules[id] === undefined) throw new Error(`qiao/rules.js: no rule "${id}"`)
    return rules[id]
  }
  for (const [id, num] of Object.entries(NUMBERS)) {
    known(id).num = Object.fromEntries(Object.entries(num).map(([key, value]) => [key, Array.isArray(value) ? { value: value[0], safety: value[1] } : { value, safety: value * SAFETY_TIMES }]))
  }
  for (const [id, why] of Object.entries(KEPT)) known(id).kept = why
  for (const [id, whole] of Object.entries(PARTS)) {
    known(whole)
    known(id).of = whole
  }
  for (const rule of Object.values(rules)) Object.freeze(rule.num === undefined ? rule : Object.assign(rule, { num: Object.freeze(rule.num) }))
  return Object.freeze(rules)
}

/** Every rule by id: { id, cls, what, num?, kept?, of? }. */
export const RULES = build()

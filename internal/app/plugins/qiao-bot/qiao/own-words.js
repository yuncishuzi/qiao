// The lead tells the user what came back in its own words (Bot spec §41.2, 2026-11-25).
//
// A lead that only relays ("苏木已完成，详见他的回复", "根据阿岚的发现，已经处理好了") tells the user
// nothing: the user does not read what members handed back to the lead, only the lead's chat.
// So when a turn of a Bot's own chat is about to end on the words the user reads, and it is the
// turn that reports a request whose rows are all at an end and came back with something in them
// (a result of some length, or files a row not done left), the host looks at the turn's last
// words: only a relay, nothing of its own (no conclusion, number, file, or what is not done) →
// the turn goes on once with "tell the user their results in your own words". At most once a
// turn. Rules only: when the words are not clearly a bare relay they pass (no false bounce). Only
// the lead's last words to the user; what members say to each other in groups is not looked at.
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { isRowEnd } from './rows.js'

export const OWN_WORDS_KIND = 'qiao-own-words'
// A result this long has something in it to tell.
export const RESULT_SUBSTANCE = 60
// Relay words longer than this, with no marks of substance, still pass: they may say something.
const RELAY_TEXT_MAX = 200
const OWN_LEFT_MAX = 40

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim()

const RELAY = [
  /(已经|已|都)(完成|做完|搞定|处理好|弄好|查完|改完|写完)/,
  /(完成|做完|搞定|处理好|弄好|查完|改完|写完)了/,
  /(详见|请见|见上|如上|参见|请查看|可以查看|请看|可查看)/,
  /根据.{0,16}?(发现|结果|回复|反馈|分析|调查|结论|汇报)/,
  /(结果|详情|细节|内容)(在|见|已发|发在).{0,12}(群|回复|消息|上面|里|中)/,
  /\b(see|refer to|check)\b.{0,40}\b(reply|replies|message|results?|findings|report)\b/i,
  /\bbased on\b.{0,40}\b(findings|results|work|report)\b/i,
  /\b(has|have) (finished|completed|done)\b|\b(is|are|it's) (done|complete|finished)\b/i,
]
// What makes words more than a relay: a number, a file or a path, code, what is not done or why,
// a list.
const SUBSTANCE = [
  /\d/,
  /[\w\-.]+\.(md|docx?|pptx?|xlsx?|pdf|csv|js|mjs|cjs|ts|tsx|go|py|json|ya?ml|html?|png|jpe?g|svg|txt|sh|sql|log)\b/i,
  /`[^`]+`/,
  /(\/|\\)[\w\-.]+(\/|\\)/,
  /(没做完|没做成|未完成|没完成|还没|还差|没有做|失败|没过|不能|无法|不行|原因|因为|所以|结论|建议|问题在|问题是|需要你|要你)/,
  /\b(because|failed|cannot|can't|not done|missing|the cause|reason)\b/i,
]

/**
 * Whether `text` only relays what others did: relay words, nothing of its own (no number, file,
 * code, reason, what is not done, list) and little left once those words and the `names` are
 * taken out. When in doubt: false. Pure, for tests.
 */
export function relayOnly(text, names = []) {
  const said = flat(text)
  if (said === '' || [...said].length > RELAY_TEXT_MAX) return false
  if (!RELAY.some(re => re.test(said))) return false
  if (SUBSTANCE.some(re => re.test(said))) return false
  if (String(text).split('\n').filter(line => /^\s*([-*•]|\d+[.、)])\s+/.test(line)).length >= 2) return false
  let left = said
  for (const re of RELAY) left = left.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`), ' ')
  for (const name of names) if (typeof name === 'string' && name.length > 0) left = left.replace(new RegExp(escape(name), 'g'), ' ')
  left = left.replace(/[\p{P}\p{S}\s]/gu, '').replace(/(他|她|它|的|了|们|我|你|已经|已|这|那|边|里|回复|结果|消息|一下|吧|啊|呢|哦|the|and|their|his|her|its)/gi, '')
  return [...left].length <= OWN_LEFT_MAX
}

/** Whether `text` ends on a question to the user: it waits for their answer, and passes. Pure. */
export const asksUser = text => /[?？]\s*$/.test(flat(text).replace(/[)）\]】"'”’」』]+$/, ''))

/** The note the turn goes on with; `brief` under 极简 (Bot spec §35): a few plain sentences. */
export function ownWordsText(names, { brief = false } = {}) {
  const who = names.length > 0 ? names.join(', ') : 'the members'
  const how = brief ? 'Keep it short and plain, a few sentences, as one message.' : 'Write your answer to the user again, whole, as one message.'
  return `[Qiao] Tell the user ${who}'s results in your own words: the conclusion, which files were changed or made, and what is not done. The user does not read what ${names.length === 1 ? names[0] : 'they'} handed back to you, so "done" or "see the reply" tells them nothing. ${how}`
}

export function install(rt) {
  const { ctx, state } = rt
  const works = () => state.works ?? {}
  const nameOf = id => rt.botOf?.(id)?.name
  // sessionId → { turn, step, texts, bounced }
  const turns = new Map()
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || !rt.chatOwners?.has(id)) return
    if (event.type === 'turn/start') turns.set(id, { turn: event.data?.turn, step: 0, texts: [], bounced: false })
    else if (event.type === 'turn/end') turns.delete(id)
    else if (event.type === 'step/start') {
      const entry = turns.get(id)
      if (entry !== undefined) entry.step = event.data?.step ?? entry.step + 1
    }
    else if (event.type === 'user/message' && event.data?.source?.kind === OWN_WORDS_KIND) {
      const entry = turns.get(id)
      if (entry !== undefined) entry.bounced = true
    } else if (event.type === 'assistant/message') {
      // Every message, also one with no words (only tool calls): the last one is what the turn ends on.
      const text = textOf(event.data?.message?.content)
      const entry = turns.get(id)
      if (entry !== undefined) entry.texts.push(text)
    }
  })

  // The request this turn of a Bot's own chat reports: the one its turn works on (qiao/steps.js),
  // else the work its trigger names; only one this Bot runs.
  function requestOf(sessionId, self) {
    const ids = [rt.qiaoSeatStep?.(sessionId)?.taskId, rt.workOf?.(rt.live?.get(sessionId)?.info)]
    return ids.find(id => id !== undefined && rt.qiaoIsRoot?.(id) === true && works()[id]?.to === self)
  }
  const substance = step => [...flat(step.result)].length >= RESULT_SUBSTANCE || (step.row === 'failed' && (step.partial?.files?.length ?? 0) > 0)

  /** Whether the turn should go on once; returns the note's text, or undefined. Exposed for tests. */
  rt.qiaoOwnWordsCheck = (sessionId) => {
    const entry = turns.get(sessionId)
    if (entry === undefined || entry.bounced || entry.texts.length === 0) return undefined
    const last = entry.texts.at(-1)
    // A turn that ends on no words of its own, on a question to the user, or with a question card
    // waiting for the user's answer: not a report to send back.
    if (last === '' || asksUser(last) || state.questions?.[sessionId] !== undefined) return undefined
    // Only a turn on a request this Bot runs for the user (a report turn is hidden while it runs,
    // qiao/turn-guide.js, and shown when it ends; a turn that answers another Bot is on no request).
    const self = rt.selfOf?.(sessionId)
    const taskId = self === undefined ? undefined : requestOf(sessionId, self)
    if (taskId === undefined) return undefined
    const rows = rt.qiaoRowsOf?.(taskId) ?? []
    if (rows.length === 0 || rows.some(step => !isRowEnd(step.row))) return undefined
    const back = rows.filter(step => step.botId !== self && substance(step))
    if (back.length === 0) return undefined
    const names = [...new Set(back.map(step => nameOf(step.botId)).filter(Boolean))]
    const everyone = Object.values(state.bots ?? {}).map(bot => bot.name)
    if (!relayOnly(last, everyone)) return undefined
    entry.bounced = true
    return ownWordsText(names, { brief: state.prefs?.brief === true })
  }

  // Whether this check sent the turn back at this very stop (qiao/handed-out.js sends no second note):
  // the stop is the turn's number and the step it stops after.
  const steeredAt = new Map()
  const stopOf = (sessionId, turn) => `${turn ?? turns.get(sessionId)?.turn}:${turns.get(sessionId)?.step ?? 0}`
  rt.qiaoOwnWordsSteered = (sessionId, turn) => steeredAt.has(sessionId) && steeredAt.get(sessionId) === stopOf(sessionId, turn)

  ctx.on('agent/turn-stopping', async (payload) => {
    const agent = payload?.agent
    const sessionId = agent?.id
    // An agent on this computer answers for itself (qiao/local-agents.js, local-agents spec §3.2).
    if (sessionId === undefined || payload.signal?.aborted || !rt.chatOwners?.has(sessionId) || rt.qiaoLocalAgent?.(sessionId) === true) return
    const text = rt.qiaoOwnWordsCheck(sessionId)
    if (text === undefined || typeof agent.steer !== 'function') return
    try {
      steeredAt.set(sessionId, stopOf(sessionId, payload.turn))
      if (steeredAt.size > 500) steeredAt.delete(steeredAt.keys().next().value)
      agent.steer(createUserMessage({ content: [{ type: 'text', text }], source: { kind: OWN_WORDS_KIND, form: 'snapshot', sections: [{ name: OWN_WORDS_KIND, text }] } }))
    } catch (error) {
      rt.warn('ds-bot: the own-words note for %s not sent: %s', sessionId, error?.message ?? error)
    }
  })
}

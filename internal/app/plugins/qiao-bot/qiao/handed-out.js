// "I have someone on it" with nobody on it (Bot spec §39.16, 2026-11-26).
//
// In the lab the lead answered the user "我已经让团队助手去查……查到后我立刻回你" in a turn that
// handed nothing out: no message_bot, no create_bot, no post_to_group. Nobody worked, nothing
// came back, and the user waited for a report that could not come (2 of 6 runs of one question
// had a turn without a hand-off; the same turn showed on the code before, 2 of 3 on the released
// version). The words are the model's; whether anything went out is the host's to know.
//
// So when a turn the user opened in a Bot's own chat is about to end, the host looks at its last
// words and at what the turn did:
//
// - they say work was handed out (已让 / 已经安排 / 我让 X 去查 / I've asked …), or end on a promise
//   to come back with a result (查到后我立刻回你 / I'll get back to you), and
// - nothing is out that would bring a result back: no hand-off tool went out in this turn,
//   nothing this Bot handed out earlier is still open, no background job of its own runs, no
//   schedule was made in this turn, no card waits for the user;
//
// then the turn goes on once, told that it handed nothing out: hand it out now, or tell the user
// plainly what was and was not done. A second time in the same turn it passes, and is counted
// (insights `handedOutKept`), as the first is (`handedOutBounced`). Words that only offer ("要我去
// 查吗？", also mid-reply: "要我让人去改吗？改完……") or plan ("我可以让…") pass: the patterns want a done or doing form, and a reply that ends
// on a question to the user waits for their answer.
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { SOURCE_KIND } from '../src/host/constants.js'
import { isRowEnd } from './rows.js'
import { asksUser } from './own-words.js'

export const HANDED_OUT_KIND = 'qiao-handed-out'
const HAND_OFF_TOOLS = new Set(['message_bot', 'create_bot', 'post_to_group', 'message_remote_bot'])
// Tools that leave something running which brings the Bot back by itself.
const COMES_BACK_TOOLS = new Set(['schedule_create', 'schedule_update'])
// A turn that stopped work says so in words that look like a hand-off; it did act.
const STOP_TOOLS = new Set(['stop_bot', 'stop_group', 'stop_all'])

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim()

// Said as done or under way. Before the match, words that make it an offer or a condition
// (可以让 / 要不要让 / 如果让 / 需要让 / 再让) are checked apart (NOT_YET).
// 请 / 叫 / 通知 followed by 你 / 您 / 求 is talking to the user or a request to a system ("请你重启",
// "正在请求"), not a hand-off; 交给 / 派发给 / 转给 counts when a person or a Bot follows (the names of
// the team's Bots are checked in claimsHandOff), not "交给系统" or "派发给 worker 的任务".
const WHO = '(?:[^，。；！？?\\n]{0,6}?(?:同事|帮手|助手|助理|成员|团队|小组|专人|负责人|开发|测试|运维|Bot|bot|人)|__NAMES__)'
const HANDED = [
  // 派发给 / 派给 / 安排给 go by the next patterns, which want a person or a Bot after them.
  /(已经|已|刚刚|刚|这就|马上就?|现在就?|正在)(让|派(?!发|给|到)|安排(?!给|到)|吩咐)(?!你|您)/,
  /(已经|已|刚刚|刚|这就|马上就?|现在就?|正在)(请|叫|通知)(?!你|您|求|假|教|示|问一下你)/,
  new RegExp(`(已经|已|刚刚|刚|这就|马上就?|现在就?|正在)(交给|转给|派发给|派给)${WHO}`),
  /(我|这边|我这边)(又|也)?(让|派|安排|请|叫)了?(?!谁|哪|什么|你|您|求)[^，。；！？?\n]{1,14}?(去|来|在|帮|负责|跟进|接手)[^，。；！？?\n]{0,6}?(查|看|核|做|处理|排查|跟进|复核|确认|改|写|弄|办)/,
  new RegExp(`(派|交|转|安排)(给|到)了${WHO}`),
  new RegExp(`(派|交|转|安排|派发)给${WHO}[^，。；！？?\\n]{0,8}了`),
  /(派|交代|安排|布置)(出去|下去)了/,
  /\bI(?:'ve| have)? (?:just |already )?(asked|told|handed|assigned|sent|dispatched)\b/i,
  /\b(is|are) (now |already )?(on it|looking into (it|this)|working on (it|this))\b/i,
]
// Telling a Bot to stop is no hand-off (已经让小满停了).
const STOPS = /^[^，。；！？?\n]{0,16}?(停|别再|不要再|不用再|先别|暂停|收手)/
const NOT_YET = /(可以|能|要不要|要不|是否|如果|假如|需要|得|应该|建议|打算|准备|想|会|将|再|等|待|让我|要我|要)\s*$/
// The sentence a match sits in ends on a question mark, or (the reply ending there) on 吗 / 么.
function inQuestion(text, at) {
  const rest = text.slice(at)
  const end = rest.search(/[。！!？?\n]/)
  const sentence = end < 0 ? rest : rest.slice(0, end + 1)
  return /[？?]$/.test(sentence) || /(吗|么)\s*$/.test(sentence.replace(/[。！!？?\s]+$/, '')) && !/[。！!]$/.test(sentence)
}
// Ends on a promise to come back with what somebody finds.
const PROMISED = [
  /(查到|查清|查完|查明|有结果|结果出来|结果回来|出结果|回来|弄好|做完|核完|搞清楚?|有进展|有消息)(之?后|了|以后)?[^。！？?\n]{0,10}?(告诉你|回你|回复你|发你|发给你|汇报|同步|通知你|跟你说|给你|报给你)/,
  /(稍后|晚点|一会儿?|回头|等下|待会儿?)[^。！？?\n]{0,8}?(告诉你|回你|回复你|汇报|同步给你|跟你说|给你结果)/,
  /\bI(?:'ll| will) (let you know|get back to you|report back|tell you|update you)\b/i,
]

/**
 * What `text` says about work being out: 'handed' (it says someone was given the work),
 * 'promised' (it ends on a promise to come back with a result), or undefined. Pure, for tests.
 */
export function claimsHandOff(text, names = []) {
  const said = flat(text)
  if (said === '') return undefined
  const escape = name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const who = names.filter(name => typeof name === 'string' && name.length >= 2).map(escape).join('|') || '(?!)'
  for (const base of HANDED) {
    const re = base.source.includes('__NAMES__') ? new RegExp(base.source.replaceAll('__NAMES__', `(?:${who})`), base.flags) : base
    for (const match of said.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))) {
      if (NOT_YET.test(said.slice(Math.max(0, match.index - 4), match.index))) continue
      if (STOPS.test(said.slice(match.index + match[0].length))) continue
      // Inside a question to the user it is an offer, wherever the question sits in the reply
      // (user feedback 2026-11-26: "要我让人去后台改名吗？改名之后……" was sent back as a claimed
      // hand-off, and the bounce made the lead hand the work out before the user answered).
      if (inQuestion(said, match.index)) continue
      return 'handed'
    }
  }
  // A promise counts where the reply ends on it: its last two sentences.
  const tail = said.split(/(?<=[。！!.\n])/).filter(part => part.trim() !== '').slice(-2).join('')
  if (PROMISED.some(re => re.test(tail))) return 'promised'
  return undefined
}

export function handedOutText(kind, quote) {
  const said = quote ? ` ("${quote}")` : ''
  const what = kind === 'handed' ? `Your reply tells the user that work was handed out${said}` : `Your reply ends on a promise to come back with a result${said}`
  return `[Qiao] ${what}, but this turn handed nothing out: no message_bot, create_bot, post_to_group or message_remote_bot went out, nothing you handed out earlier is still open, and nothing is running that would bring you back. As it stands the user waits for a report that cannot come. Hand the work out now with the tool, then tell the user who has it; or, if nothing is to be handed out, write your answer again and say plainly what you did and what you did not do.`
}

export function install(rt) {
  const { ctx, state } = rt
  // sessionId → { texts, user, out, bounced, kept }
  const turns = new Map()
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || !rt.chatOwners?.has(id)) return
    if (event.type === 'turn/start') turns.set(id, { texts: [], user: false, out: false, bounced: false, kept: false })
    else if (event.type === 'turn/end') turns.delete(id)
    const entry = turns.get(id)
    if (entry === undefined) return
    if (event.type === 'user/message') {
      const kind = event.data?.source?.kind
      if (kind === 'user') entry.user = true
      else if (kind === HANDED_OUT_KIND) entry.bounced = true
    } else if (event.type === 'tool/call') {
      const name = String(event.data?.name ?? '')
      if (HAND_OFF_TOOLS.has(name) || COMES_BACK_TOOLS.has(name) || STOP_TOOLS.has(name)) entry.out = true
    } else if (event.type === 'assistant/message') {
      entry.texts.push(textOf(event.data?.message?.content))
    }
  })

  // Whether something this Bot set going is still out: work it handed on (a request, a question,
  // a row), a background job of this Session.
  function somethingOut(sessionId, self, agent) {
    if (Object.values(state.works ?? {}).some(work => work?.from === self)) return true
    // A Bot's answer already back but not read yet: it waits for this turn to end (delivery.js followup). The work is
    // closed, the result is not in hand yet (preview 12-16: 苏木's list sat queued while 小巧 worked on another request,
    // 小巧 was told nothing was out and dug the list out of 苏木's chat itself).
    const waiting = [...(agent?.inbox?.nextTurn ?? []), ...(agent?.inbox?.nextStep ?? [])]
    if (waiting.some(message => message?.source?.kind === SOURCE_KIND && ['reply', 'report'].includes(message.source.role) && message.source.byHost !== true)) return true
    if (Object.values(state.qiaoSteps ?? {}).some(list => (list ?? []).some(step => typeof step?.row === 'string' && !isRowEnd(step.row) && step.by === self && step.botId !== self))) return true
    return rt.qiaoHasJobs?.(sessionId) === true
  }

  /** Whether the turn should go on once; returns the note's text, or undefined. Exposed for tests. */
  rt.qiaoHandedOutCheck = (sessionId, agent) => {
    const entry = turns.get(sessionId)
    if (entry === undefined || !entry.user || entry.out || entry.kept || entry.texts.length === 0) return undefined
    const last = entry.texts.at(-1)
    if (last === '' || asksUser(last) || state.questions?.[sessionId] !== undefined) return undefined
    const self = rt.selfOf?.(sessionId)
    if (self === undefined || rt.chatOf?.(self) !== sessionId) return undefined
    const kind = claimsHandOff(last, Object.values(state.bots ?? {}).map(bot => bot.name))
    if (kind === undefined || somethingOut(sessionId, self, agent)) return undefined
    if (entry.bounced) {
      // Told once already and it says so again: it passes, and is counted.
      entry.kept = true
      rt.qiaoInsightsNote?.('handedOutKept')
      return undefined
    }
    entry.bounced = true
    rt.qiaoInsightsNote?.('handedOutBounced')
    return handedOutText(kind)
  }

  ctx.on('agent/turn-stopping', async (payload) => {
    const agent = payload?.agent
    const sessionId = agent?.id
    // An agent on this computer answers for itself (qiao/local-agents.js, local-agents spec §3.2).
    if (sessionId === undefined || payload.signal?.aborted || !rt.chatOwners?.has(sessionId) || rt.qiaoLocalAgent?.(sessionId) === true) return
    // One note a stop: when the own-words check (qiao/own-words.js, registered before this one) sent
    // the turn back just now, this one waits for the next stop.
    if (rt.qiaoOwnWordsSteered?.(sessionId, payload.turn) === true) return
    const text = rt.qiaoHandedOutCheck(sessionId, agent)
    if (text === undefined || typeof agent.steer !== 'function') return
    try {
      agent.steer(createUserMessage({ content: [{ type: 'text', text }], source: { kind: HANDED_OUT_KIND, form: 'snapshot', sections: [{ name: HANDED_OUT_KIND, text }] } }))
    } catch (error) {
      rt.warn('ds-bot: the handed-out note for %s not sent: %s', sessionId, error?.message ?? error)
    }
  })
}

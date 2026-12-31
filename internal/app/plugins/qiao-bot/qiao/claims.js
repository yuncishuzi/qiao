// "I asked 阿岚" without asking (Bot spec §21.3 part 4). In the bot lab (2026-11-02) the
// Main Bot read 阿岚's file and told the user it had asked her; the prompt then said "never
// say you asked a Bot unless you sent that message or its reply came back". Now the host
// checks a turn the user reads when it ends: where its text says it asked a Bot, or that a
// Bot said or confirmed something, but the turn sent that Bot nothing and no answer of
// that Bot reached this Bot lately, the Bot gets one more turn to set it right. That turn
// shows what it writes; it writes nothing when the claim was right after all. A hint, not
// a block: the words are only guessed at.
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { SOURCE_KIND } from '../src/host/constants.js'

export const CLAIM_KIND = 'qiao-claim-check'
export const RECENT_MS = 30 * 60 * 1000
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Words before a name that make it a plan, not a claim: 等阿岚回复, 让阿岚确认.
const PLANNED = /[等让请叫会要去待给问]\s*$/

// The Bots a text claims to have heard from or asked, among `names`. Pure, for tests.
export function claimedIn(text, names) {
  const found = []
  for (const name of names) {
    if (typeof name !== 'string' || name.length < 2) continue
    const n = escape(name)
    const asked = new RegExp(`(问过|问了|已问|已经问过?|确认过|核实过|核对过|跟[^。！？\\n]{0,2}确认了)[^。！？\\n]{0,6}${n}|(asked|checked with|confirmed with)\\s+${n}\\b`, 'i')
    const said = new RegExp(`${n}\\s*(刚才|刚刚|已经|已)?(说|回复|回答|答复|确认|反馈|表示|告诉我)(了|过)?\\s*[：:，,“"]|\\b${n}\\s+(said|replied|confirmed|told me)\\b`, 'gi')
    let claimed = asked.test(text)
    for (const match of text.matchAll(said)) {
      if (!PLANNED.test(text.slice(Math.max(0, match.index - 3), match.index))) claimed = true
    }
    if (claimed) found.push(name)
  }
  return found
}

const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text').map(block => block.text ?? '').join('\n')

export function install(rt) {
  const { ctx, state } = rt
  // sessionId → { turn, texts, asked: Set of Bot ids, checked }
  const turns = new Map()
  // Sessions whose next turn is the check itself.
  const nudged = new Set()
  const argsOf = (raw) => {
    if (raw !== null && typeof raw === 'object') return raw
    try { return JSON.parse(raw ?? '{}') } catch { return {} }
  }

  // A message between `self` and `botId` lately, either way: what it sent (a request
  // the team recorded) or what reached it from that Bot.
  const heardFrom = (self, botId, now) => (state.exchanges ?? []).some(entry => ((entry.from === botId && entry.to === self) || (entry.from === self && entry.to === botId)) && now - (entry.time ?? 0) <= RECENT_MS)

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    // Qiao: an agent on this computer answers for itself (qiao/local-agents.js, local-agents spec §3.2).
    if (id === undefined || !rt.chatOwners?.has(id) || rt.qiaoLocalAgent?.(id) === true) return
    if (event.type === 'turn/start') {
      turns.set(id, { turn: event.data?.turn, texts: [], asked: new Set(), checked: false })
    } else if (event.type === 'user/message') {
      const entry = turns.get(id)
      const source = event.data?.source
      if (entry === undefined) return
      if (source?.kind === CLAIM_KIND) entry.checked = true
      // What a group said reaches the Bot in its notices and reports: no check there.
      if (source?.kind === SOURCE_KIND && (source.roomId || source.role === 'report' || source.role === 'paused')) entry.checked = true
      if (source?.kind === SOURCE_KIND && source.senderSessionId) entry.asked.add(source.senderSessionId)
    } else if (event.type === 'tool/call') {
      const entry = turns.get(id)
      if (entry === undefined) return
      const name = String(event.data?.name ?? '')
      const args = argsOf(event.data?.arguments)
      if (name === 'message_bot' || name === 'create_bot') {
        const bot = rt.findBot(String(args.to ?? args.name ?? ''))
        if (bot !== undefined) entry.asked.add(bot.id)
      } else if (name === 'post_to_group' || name === 'read_group_chat') {
        for (const bot of Object.values(state.bots ?? {})) if (String(args.message ?? args.group ?? '').includes(bot.name) || name === 'read_group_chat') entry.asked.add(bot.id)
      }
    } else if (event.type === 'assistant/message') {
      const entry = turns.get(id)
      const text = textOf(event.data?.message?.content)
      if (entry !== undefined && text !== '') entry.texts.push(text)
    } else if (event.type === 'turn/end') {
      const entry = turns.get(id)
      turns.delete(id)
      if (nudged.delete(id) || entry === undefined || entry.checked || event.data?.reason?.kind !== 'completed') return
      if ((state.exchangeTurns?.[id] ?? []).includes(entry.turn)) return
      const self = rt.selfOf(id)
      const now = Date.now()
      const others = Object.values(state.bots ?? {}).filter(bot => bot.id !== self)
      const named = claimedIn(entry.texts.join('\n'), others.map(bot => bot.name))
      const unsupported = named.map(name => rt.findBot(name)).filter(bot => bot !== undefined && !entry.asked.has(bot.id) && !heardFrom(self, bot.id, now))
      if (unsupported.length === 0) return
      const names = unsupported.map(bot => bot.name).join(', ')
      const text = `[Qiao] What you just wrote says you asked or heard from ${names}, but this turn sent ${unsupported.length === 1 ? 'that Bot' : 'them'} nothing and no answer of ${unsupported.length === 1 ? 'it' : 'theirs'} reached you lately. If you took it from a file or a group's talk, say so to the user in one line; if the user wanted ${names}'s own word, ask now with message_bot. If what you wrote was right, write nothing.`
      nudged.add(id)
      setImmediate(async () => {
        try {
          const agent = await rt.resolveAgent(id)
          agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: CLAIM_KIND, form: 'snapshot', sections: [{ name: CLAIM_KIND, text }] } }))
        } catch (error) {
          nudged.delete(id)
          rt.warn('ds-bot: claim check for %s not sent: %s', id, error)
        }
      })
    }
  })
}

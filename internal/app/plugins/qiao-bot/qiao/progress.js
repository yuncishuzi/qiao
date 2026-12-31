// Progress the user hears while work runs long. Upstream a Bot says nothing until its
// turn ends unless the model happens to. A long task left the user looking at "working"
// in Qiao, and at nothing at all in an IM chat bound to the Bot, which gets only a
// turn's answer.
//
// A Bot's own chat, in a turn the user is behind (they opened it, a schedule they set
// did, or they wrote into it): when the Bot has said nothing for NUDGE_AFTER_MS since
// the user's message or its own last line, its next step is told to say in one line
// what it is doing, and again each NUDGE_AFTER_MS it stays quiet. The note is context
// (its own source kind), so neither the chat nor an IM chat shows it. qiao-im sends
// such a line on to the bound IM chat while the turn runs.
//
// Work a Main Bot posted into a group, its check-ins and how it ended: qiao/group-work.js.
//
// Looking without end (preview 12-16): asked 「让陆离帮我复核一下那份方案」 with no such plan in sight, 小巧 searched the
// disk for 4½ minutes saying nothing, then picked a file by guess and handed it on. In such a turn, once the Bot has
// looked LOOK_ASK_AT times in a row (reads, searches, chat history) without a line to the user and without doing or
// handing out anything, its next step is told once: if it is still looking for what the user meant, ask them.
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { ruleOn } from './rules.js'

export const NUDGE_KIND = 'qiao-progress'
export const NUDGE_AFTER_MS = 3 * 60 * 1000

const minutes = ms => Math.max(1, Math.round(ms / 60_000))
const textOf = content => (Array.isArray(content) ? content : [])
  .filter(block => block?.type === 'text' && typeof block.text === 'string')
  .map(block => block.text)
  .join('\n')
  .trim()

export const LOOK_ASK_AT = 8
export const LOOK_ASK_KIND = 'qiao-look-ask'
// Steps that only look for something; one step counts once, however many calls it makes in parallel (review 12-16).
// Acting in a browser or on the computer is work, not looking.
const SEARCH_TOOLS = /^(read|glob|grep|list_dir|read_image|bash|pwsh|terminal_open|terminal_send|document_read|read_document|sheet_read|web_fetch|web_search|recall|qiao_search|search_knowledge|read_own_chat|read_group_chat|job_output|job_list)$/
// The work going somewhere: written, handed out, asked, sent. Anything else (listing Bots, a skill...) neither counts nor ends it.
const DOING_TOOLS = /^(write|edit|multi_edit|apply_patch|delete_file|present|message_bot|message_remote_bot|post_to_group|create_bot|create_group|ask_user|ask_user_question|tell_user|send_file|schedule|create_schedule)$/
export const lookAskText = n => `You have looked around ${n} times in this turn without a word to the user and without doing or handing out anything. If you are still searching for what the user referred to (a file, a plan, an earlier thread, a person) and are not sure you found it, stop searching and ask the user now: name the one or two likeliest things you found and let them pick. Do not act on a guess. If you know what they meant and this looking is the work itself, go on.`

export const nudgeText = ms => `The user has not heard from you for ${minutes(ms)} minutes. Before your next step, tell them in one short line what you are doing now and what is left, then go on with the work. Do not stop to ask unless you need their decision.`

export function install(rt) {
  const { ctx } = rt

  // Per Session: when the user last saw something of the running turn — the user's own
  // message, a line the Bot wrote, or the last nudge. In memory: after a restart the
  // clock starts at the next step.
  const seen = new Map()
  const mark = (id, time) => {
    if (!(time <= (seen.get(id) ?? 0))) seen.set(id, time)
  }
  // Per Session: looks in a row since the Bot last said, did or handed out something; `done` once told or once it did.
  const looks = new Map()
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || !rt.chatOwners?.has(id)) return
    const time = typeof event?.time === 'number' ? event.time : Date.now()
    if (event?.type === 'turn/start') looks.set(id, { count: 0, done: false })
    else if (event?.type === 'turn/end') looks.delete(id)
    else if (event?.type === 'assistant/message') {
      const look = looks.get(id)
      const content = Array.isArray(event.data?.message?.content) ? event.data.message.content : []
      if (look !== undefined && !look.done) {
        const names = content.filter(block => block?.type === 'tool-call').map(block => String(block.name ?? ''))
        if (names.some(name => DOING_TOOLS.test(name))) look.done = true
        else if (textOf(content) !== '') look.count = 0
        else if (names.some(name => SEARCH_TOOLS.test(name))) look.count += 1
      }
    } else if (event?.type === 'user/message' && event.data?.source?.kind === 'user') {
      // The user wrote into the turn: likely what they meant; count again.
      const look = looks.get(id)
      if (look !== undefined) look.count = 0
    }
    if (event?.type === 'turn/start') seen.set(id, time)
    else if (event?.type === 'turn/end') seen.delete(id)
    // The note asking for a line counts as heard; the one about looking (its own section) does not (review 12-16).
    else if (event?.type === 'user/message' && (event.data?.source?.kind === 'user' || (event.data?.source?.kind === NUDGE_KIND && (event.data.source.sections ?? [{ name: NUDGE_KIND }]).some(section => section?.name === NUDGE_KIND)))) mark(id, time)
    else if (event?.type === 'assistant/message' && textOf(event.data?.message?.content) !== '') mark(id, time)
  })

  // The user is behind the turn: it opened with no Bot's message (theirs, or a schedule
  // they set), or they wrote into it while it ran.
  const userBehind = (entry) => entry?.turn !== undefined && (entry.info === undefined || entry.steeredAt !== undefined)

  rt.qiaoNudge = (id, now = Date.now()) => {
    if (!rt.chatOwners?.has(id)) return undefined
    // 极简模式 (Bot spec §35.6): the user asked for results only, and the chat hides what a
    // running turn writes, so no line is asked for.
    if (rt.state?.prefs?.brief === true) return undefined
    // A nudge, a habit of the light framework (qiao/rules.js): off, none.
    if (!ruleOn(rt.state, 'H-progress-nudge')) return undefined
    const entry = rt.live.get(id)
    if (!userBehind(entry)) return undefined
    const since = Math.max(seen.get(id) ?? 0, entry.since ?? 0, entry.steeredAt ?? 0)
    if (since === 0) {
      seen.set(id, now)
      return undefined
    }
    if (now - since < NUDGE_AFTER_MS) return undefined
    seen.set(id, now)
    return nudgeText(now - since)
  }

  rt.qiaoLookAsk = (id) => {
    if (!rt.chatOwners?.has(id)) return undefined
    const look = looks.get(id)
    if (look === undefined || look.done || look.count < LOOK_ASK_AT || !userBehind(rt.live.get(id))) return undefined
    look.done = true
    return lookAskText(look.count)
  }

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal?.aborted) return decision
    const parts = [[LOOK_ASK_KIND, rt.qiaoLookAsk(agent.id)], [NUDGE_KIND, rt.qiaoNudge(agent.id)]].filter(([, said]) => said !== undefined)
    if (parts.length === 0) return decision
    const text = parts.map(([, said]) => said).join('\n\n')
    return {
      ...decision,
      messages: [...decision.messages, createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: NUDGE_KIND, form: 'snapshot', sections: parts.map(([name, said]) => ({ name, text: said })) },
      })],
    }
  })
}

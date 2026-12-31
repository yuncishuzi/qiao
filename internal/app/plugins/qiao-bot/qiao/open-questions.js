// Questions a Bot asked the user that the user has not answered yet (kb rule-packs design §20.2-12, 2026-12-12).
//
// 乙's 小巧 was pressed 8 times for 「需要我确认的全部给我」, and the same few things came back across a dozen
// replies, one or two at a time. The host keeps, per Bot's own chat, what it asked the user: the question of an
// ask_user card, and the sentences of its replies that end with a question mark. With the light framework on:
//  - a new ask_user card's result says how many are still open from before and lists them, so the Bot asks
//    them all at once;
//  - when the user asks for them (「问题给我」「还要我确认什么」), the host lists them in the chat itself, and the
//    Bot's turn is told the list is out.
//
// The smallest useful half (what is left out, on purpose):
//  - a Bot's own chat only, not groups;
//  - in memory: a restart forgets the list;
//  - "answered" is a guess: a card is answered by the user's next message; a question in a reply by a later
//    user message that shares two words with it, or by OPEN_DAYS passing; the user's 「都不用了」-style answers
//    to everything are not read;
//  - a question asked in a reply (not a card) gets no note: the host only adds to a tool's result.
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { REPLY_KIND } from '../src/host/constants.js'
import { wordsOf } from '../src/host/memory.js'
import { lightOn } from './rules.js'

export const OPEN_MAX = 20
export const OPEN_SHOWN = 10
export const OPEN_MS = 3 * 24 * 60 * 60 * 1000
const QUESTION_MIN = 4
const QUESTION_MAX = 200
const NOTE_KIND = 'qiao-turn-note'
// The user asking for every open question at once, in so many words (review 2026-12-12: 问题给我 / 还要我确认什么 /
// 需要我确认 / 还有什么要我定 only).
const ASKS_ALL = /问题(?:都|全部|全)?(?:给|发)我|还(?:要|需要)我确认|需要我确认|还有什么(?:要|需要)?我(?:确认|定|拍板)|还有什么要我定/

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()

/** The sentences of a reply that ask the user something: those ending with a question mark. Pure. */
export function questionsIn(text) {
  const out = []
  const cleaned = String(text ?? '').replace(/```[\s\S]*?```/g, ' ')
  for (const raw of cleaned.split(/\n+|(?<=[。！!；;])/)) {
    const line = flat(raw.replace(/^\s*(?:[-*•·]|\d{1,2}[.)、．])\s*/, '').replace(/^#+\s*/, ''))
    for (const part of line.split(/(?<=[?？])/)) {
      const sentence = flat(part)
      if (!/[?？]$/.test(sentence)) continue
      const chars = [...sentence]
      if (chars.length < QUESTION_MIN || chars.length > QUESTION_MAX) continue
      if (!out.includes(sentence)) out.push(sentence)
    }
  }
  return out
}

/** Whether the user's message answers a question asked in a reply: two shared words. Pure. */
export function answers(userText, question) {
  const said = wordsOf(userText)
  let shared = 0
  for (const word of wordsOf(question)) if (said.has(word) && ++shared >= 2) return true
  return false
}

/** Whether the user asks for every open question. Pure. */
export const asksAll = text => ASKS_ALL.test(flat(text))

/** The list as the user reads it. Pure. */
export const listLine = list => (list.length === 0
  ? '目前没有还没回答的问题。'
  : `还没回答的问题（${list.length} 个）：\n${list.slice(0, OPEN_SHOWN).map((entry, at) => `${at + 1}. ${entry.text}`).join('\n')}${list.length > OPEN_SHOWN ? `\n…还有 ${list.length - OPEN_SHOWN} 个` : ''}`)

/** What a new card's result gets when others are still open. Pure. */
export const openNote = list => `[Qiao] Still unanswered from before (${list.length}): ${list.slice(0, OPEN_SHOWN).map((entry, at) => `${at + 1}) ${entry.text}`).join(' ')}${list.length > OPEN_SHOWN ? ` …and ${list.length - OPEN_SHOWN} more` : ''}. When you ask the user, ask every open one together in one list, not one at a time; drop one only once it is settled.`

export function install(rt) {
  const { ctx } = rt
  const on = () => { try { return lightOn(rt.state) } catch { return false } }
  const now = () => (rt.config?.now ?? Date.now)()
  // Per Bot chat Session: [{ text, at, card? }], oldest first.
  const open = new Map()
  const lastText = new Map()
  const listed = new Map()
  // Chats whose turn now was started (or written into) by the user.
  const userTurn = new Set()
  const fresh = list => list.filter(entry => now() - entry.at < OPEN_MS)
  const add = (sessionId, entries) => {
    const list = fresh(open.get(sessionId) ?? []).filter(entry => !entries.some(next => next.text === entry.text))
    open.set(sessionId, [...list, ...entries].slice(-OPEN_MAX))
    if (open.size > 500) open.delete(open.keys().next().value)
  }
  rt.qiaoOpenQuestions = sessionId => fresh(open.get(sessionId) ?? [])

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || !rt.chatOwners?.has(id)) return
    if (event?.type === 'turn/start') { lastText.delete(id); userTurn.delete(id); return }
    if (event?.type === 'assistant/message') {
      const text = (Array.isArray(event.data?.message?.content) ? event.data.message.content : []).filter(block => block?.type === 'text').map(block => block.text ?? '').join('\n')
      if (text.trim() !== '') lastText.set(id, text)
      return
    }
    if (event?.type === 'turn/end') {
      const text = lastText.get(id)
      lastText.delete(id)
      // Only a turn the user started asks the user: a member's questions to the Bot that handed it work are not kept.
      const mine = userTurn.has(id)
      userTurn.delete(id)
      if (!on() || !mine || text === undefined || event.data?.reason?.kind !== 'completed') return
      const asked = questionsIn(text)
      if (asked.length > 0) add(id, asked.map(question => ({ text: question, at: now() })))
      return
    }
    if (event?.type !== 'user/message' || !['user', REPLY_KIND].includes(event.data?.source?.kind) || !on()) return
    userTurn.add(id)
    const said = (Array.isArray(event.data?.content) ? event.data.content : []).filter(block => block?.type === 'text').map(block => block.text ?? '').join('\n')
    const list = fresh(open.get(id) ?? [])
    if (asksAll(said)) {
      // The user asks for them: the host lists them in the chat, and the Bot's turn hears so (below).
      listed.set(id, list)
      void Promise.resolve(rt.qiaoHostLine?.(id, { reason: 'open-questions', botId: rt.chatOwners.get(id), text: listLine(list) }))
        .catch(error => rt.warn?.('ds-bot: the list of open questions was not shown: %s', error?.message ?? error))
      return
    }
    // A card is answered by the user's next message; a question in a reply by one that takes it up.
    open.set(id, list.filter(entry => entry.card !== true && !answers(said, entry.text)))
  })

  // A new card: its question is kept, and its result lists the ones still open from before.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      const id = exec?.agent?.id
      if (exec?.name !== 'ask_user' || result?.isError === true || decision?.kind === 'block' || id === undefined || !rt.chatOwners?.has(id) || !on()) return decision
      let args = exec.arguments
      if (typeof args === 'string') { try { args = JSON.parse(args) } catch { args = {} } }
      const question = flat(args?.question)
      const before = fresh(open.get(id) ?? []).filter(entry => entry.text !== question)
      if (question !== '') add(id, [{ text: question, at: now(), card: true }])
      if (before.length === 0) return decision
      const text = openNote(before)
      const note = createUserMessage({ content: [{ type: 'text', text }], source: { kind: NOTE_KIND, form: 'notice', summary: text.slice(0, 60) } })
      return { ...decision, additionalContexts: [...(decision?.additionalContexts ?? []), note] }
    } catch (error) {
      rt.warn?.('ds-bot: noting an open question failed: %s', error?.message ?? error)
      return decision
    }
  })

  // The turn the user asked for the list in: told that the host showed it.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    const id = payload.agent?.id
    if (decision.kind === 'reject' || payload.signal?.aborted || payload.step !== 1 || !listed.has(id)) return decision
    const list = listed.get(id)
    listed.delete(id)
    const text = list.length === 0
      ? '[Qiao] The user asked for every question still open; Qiao told them there is none it knows of. Add only a question that is really still open, all of them in one list.'
      : `[Qiao] The user asked for every question still open; Qiao listed these ${list.length} for them in this chat: ${list.slice(0, OPEN_SHOWN).map((entry, at) => `${at + 1}) ${entry.text}`).join(' ')}. Do not list them again one by one: add only what is missing from it, all in one list, or say what you need first.`
    return { ...decision, messages: [...decision.messages, createUserMessage({ content: [{ type: 'text', text }], source: { kind: NOTE_KIND, form: 'snapshot', sections: [{ name: NOTE_KIND, text }] } })] }
  })
}

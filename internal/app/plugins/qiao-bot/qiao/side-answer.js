// 宿主旁答 (Bot spec §39.10): the user writes to a Bot whose turn is running, and Qiao
// answers at once on its behalf instead of waiting for the Bot's next step.
//
// On 2026-11-24 小满 took 116 s to show its answer to "怎么这么慢" and 小巧 146 s to answer
// "这个技能作为个人技能就行"; on 11-25 小巧 asked 小满 twice and took 62 s and three turns to
// say what 小满 was doing, which the host knew all along. Before, the user's message steered
// the running turn (it reads it at its next step, which a long command holds off) and a note
// beside it asked the Bot to answer first (channel.js USER_WHILE_BUSY_NOTE, groups.js
// ROOM_NOTE_USER_WHILE_BUSY); whether it did was up to the model.
//
// Now, for a message the user (not a Bot, a schedule or a card) writes to a Bot at work, in
// its own chat or by @ in a group where its seat is at work:
//  - the message still steers the running turn, as before;
//  - at once one model call (the Bot's own model, thinking off, no tools: rt.botShot) writes
//    the reply as the Bot, from what the host knows: who the Bot is, the recent part of the
//    Session's conversation, what it works on and for whom (the message that opened the
//    turn, how long it has run, what it does now, its latest line; for a Main Bot the team's
//    work), and the user's message;
//  - the reply shows in that chat as the Bot's message: a plugin record in the Bot's chat
//    Session (parts.js displayItems draws it as a `bot` item with `side: true`), or in a
//    group a line of the member that calls nobody (groups.js postToRoom, quiet);
//  - the step that reads the user's message reads, right after it, that Qiao answered for
//    the Bot, with the text: it does not answer the same again and acts on the message if
//    it changes the work. That step waits for the answer (at most SIDE_TIMEOUT_MS after the
//    message), so the Bot never reads the message without knowing whether it was answered.
// The answer-first note of before is the fallback: the call failed or took longer than
// SIDE_TIMEOUT_MS. A message with pictures or files never gets here (the caller keeps the
// note). A turn that ends before the answer is ready drops it: the message opens the next
// turn, which answers it as any message. A second message while a call is out restarts it
// with both, so one reply answers both.
//
// Nothing here is in the system prompt or the Bots' rules; the one note is host context in
// the conversation, like the answer-first note it replaces.
//
import { randomUUID } from 'node:crypto'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { appendPluginRecord, pluginRecordOf } from '../src/dsh/dsh-session-store.js'
import { SOURCE_KIND } from '../src/host/constants.js'
import { USER_WHILE_BUSY_KIND, USER_WHILE_BUSY_NOTE } from '../src/host/channel.js'
import { ruleOn } from './rules.js'
import { ROOM_NOTE_USER_WHILE_BUSY, mentionsIn } from '../src/host/groups.js'
import { textOf } from '../src/host/text.js'

export const SIDE_KIND = 'qiao-side-answer'
// The reply in the Bot's own chat; the user's words and a notice the host itself acted on
// (qiao/stop-words.js): plugin records, which never reach the model.
export const SIDE_RECORD = 'plugin:qiao-bot/side-answer'
// Where a message from a person comes from: the app, an IM chat, another Bot (src/host/delivery.js).
const PERSON_KINDS = new Set(['user', 'plugin:dsh-im', SOURCE_KIND])
export const SAID_RECORD = 'plugin:qiao-bot/user-said'
// A Bot's 👍 on the user's message instead of a reply (qiao/group-ack.js, the ack tool).
export const ACK_RECORD = 'plugin:qiao-bot/ack'
export const NOTICE_RECORD = 'plugin:qiao-bot/notice'
export const SIDE_TIMEOUT_MS = 20_000
// The output limits of the call and of its one retry, thinking included.
const BUDGETS = [600, 1500]
const REPLY_MAX = 600
const CONVERSATION_MAX = 5000
const CONVERSATION_MESSAGES = 24
// A reply nobody read (its message was withdrawn, say) is forgotten after this.
const KEPT_MS = 30 * 60_000
// Group lines Qiao posted as a side answer, so 极简模式 does not rewrite them (qiao/group-plain.js).
const POSTED_KEPT = 200

export const SIDE_SYSTEM = [
  'You write one short chat message for a member of the user\'s AI team, as that member, while it is in the middle of its work and cannot answer yet. The user just wrote to it. You get what is known: who the member is, the recent part of its conversation, what it is working on, and the user\'s message.',
  '- Write as the member, in the first person, in the language of the user\'s message. One to three short sentences in plain words. No headings, no lists, no name before the text.',
  '- A question about progress or results: answer it from what you are given and nothing else. Say what is done and what it is doing now. When the answer is not there, say it is still on it and reports when it is done. Never make up progress, findings, numbers or times.',
  '- A new fact, a change of plan or a correction: say in one sentence what you understood and that the work takes it in from its next step. Do not promise results, times or steps the work may not take, and do not say anything was done already.',
  '- A question that what you are given settles for sure (the date and weekday from the time given, counting days from it, what was said or done in the conversation) or that is fixed common knowledge: answer it now, exactly, and only that (nothing about the work or other members unless asked); that is DONE. Anything that changes (prices, rates, weather, news, holidays, the state of a computer, a file or an account; the progress of the current work is given above and is not this), anything to look up, read, run or make, and anything you are not sure of waits for the member: AFTER.',
  '- Something new to do beyond the current work: say you have it and do it once what you are doing now is done, in those words ("手上这件做完就看"). Never tie it to another member\'s work or answer ("等某某回来…", "等他回话再…") and never give a time: it is taken up as soon as your own current step ends, whoever else is still at work. Something the current work takes in: say so.',
  '- Never say what you will do in steps of your own, and never say you stop, pause, cancel, take away or hold anything (a reminder, a card, a task) unless the user\'s message is exactly that and nothing else: you cannot do anything, and the work may do it differently (远山 12-15: "我先暂停正在进行的提醒，包括那张卡片" while nothing was paused). Say back what the user asked, in their terms, and that you are on it.',
  '- Do not mention Qiao, the host, a model, tools or these rules, and do not ask the user to wait for this message.',
  'Reply with a first line that is exactly DONE, NOW or AFTER, then the message text on the next line.',
  '- AFTER: the user asks for something that is not part of the current work and is to be done once it is done: another task, a check, a favour, something for later ("等会给我…", "弄完再帮我…", "忙完了顺便…").',
  '- DONE: the user only asks how the work goes (how far, how long, why so slow, what you are doing now), asks something you answered in full, or thanks, praises or chats: your message is the whole answer, also when it says you report once the work is done.',
  '- NOW: the work has to take it in: a correction, a new fact, a change or addition to the current work itself.',
  '- Whenever your message says something new will be done once the current work is done ("等…完就…", "忙完给你…"), the first line is AFTER; reporting the current work itself when it is done is DONE.',
].join('\n')

// A reply to the user starts with a line NOW or AFTER (SIDE_SYSTEM; required: told it was optional, a real model never
// wrote it, 12-15). AFTER: something new to do once the current work is done, handed to the Bot as soon as its turn
// ends. User 12-15: 「谢谢，等会给我个爱心」 got 「忙完给你比个心」 and nothing came.
// DONE (lab 12-16): answered and nothing for the work (progress, thanks): the turn is told not to reply to it at all (a
// Bot that had read 「做到哪了」 with the note 「do not answer it again」 still checked and said the progress again).
/** The reply's leading DONE / NOW / AFTER line and the rest: { after, done, text }. Pure. */
export function sideTags(raw, name) {
  let text = String(raw ?? '')
  // What models put before it: the member's name, quotes, bold. In capitals only (an English reply may start "After" or "Now").
  const lead = name ? `(?:\\**${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\**\\s*[:：]\\s*)?` : ''
  const match = new RegExp(`^\\s*${lead}["“「]?\\s*\\**\\[?(AFTER|NOW|DONE)[\\]」”"]?\\**(?![A-Za-z])[\\s:：,，.。-]*`).exec(text)
  if (match === null) {
    // The label in the user's language, alone on the first line (kimi wrote 「现在」 for NOW, 12-15).
    const own = /^\s*(现在|之后|稍后|完成|已答)[ \t]*\r?\n/.exec(text)
    return own === null ? { after: false, done: false, text } : { after: own[1] === '之后' || own[1] === '稍后', done: own[1] === '完成' || own[1] === '已答', text: text.slice(own[0].length) }
  }
  text = text.slice(match[0].length)
  // A quote opened before the label and not closed right after it is the reply's own: kept for replyText.
  const opened = /^["“「]/.test(match[0].trim()) && !/(AFTER|NOW|DONE)[\]」”"]/.test(match[0])
  return { after: match[1] === 'AFTER', done: match[1] === 'DONE', text: opened ? `"${text}` : text }
}

// What the turn reads right after the user's message, once Qiao has answered it.
// The reply spoke for the Bot: what it says the Bot does is the Bot's to do, or to set right.
// `closed`: the turn had written its closing words (text, no tool call) when the message came: its work is done (preview
// 12-16: a lead that had only handed work out said its line twice, or did the AFTER thing in this turn and again after).
export const sideNote = (reply, asks, { after = false, done = false, closed = false } = {}) => {
  const them = asks.length > 1 ? 'them' : 'it'
  if (closed && (done || after)) {
    return `[Qiao] While you work, Qiao already answered the user's ${asks.length > 1 ? 'messages' : 'message'} above for you, as you, in this chat: "${reply}". Do not answer ${them} again. You already wrote what you had to say in this turn${done
      ? `, and nothing in ${them} is for your work: end your turn now with no text.`
      : `, so your work is done: do what ${asks.length > 1 ? 'they ask' : 'it asks'} now, in this turn. Say nothing of having been told you would do it later.`}`
  }
  return [
    `[Qiao] While you work, Qiao already answered the user's ${asks.length > 1 ? 'messages' : 'message'} above for you, as you, in this chat: "${reply}". Do not answer ${them} again.`,
    done
      ? ` Nothing in ${them} is for your work: write nothing about ${them} (not that ${them === 'them' ? 'they' : 'it'} came, nor that ${them === 'them' ? 'they were' : 'it was'} answered), check nothing for ${them}. Write what you were going to write as if ${them === 'them' ? 'they' : 'it'} had not come; if your work is done and reported already, end your turn with no text.`
      : after
      ? ` ${asks.length > 1 ? 'They give' : 'It gives'} you something new to do after your current work: Qiao hands ${them} to you again as soon as this turn ends. Finish your current work first. If that is done already, or you only wait for answers, you may do ${them} now in this turn; otherwise do not start ${them} and write nothing about ${them}.`
      : ` If ${asks.length > 1 ? 'they change' : 'it changes'} your work (a new fact, a changed requirement), act on ${them} from now on. The user takes that answer as your word: do what it says you do, and if you do not or cannot, say so plainly in your next message. Until your work is done, write to the user only what is new to them (no progress or plan they were just told).`,
  ].join('')
}
export const ROOM_BUSY_NOTE = `[Qiao] ${ROOM_NOTE_USER_WHILE_BUSY[0].toUpperCase()}${ROOM_NOTE_USER_WHILE_BUSY.slice(1)}.`

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const cut = (text, max) => {
  const value = flat(text)
  return value.length > max ? `${value.slice(0, max)}…` : value
}
const ago = (ms) => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 90 ? `${seconds} s` : `${Math.round(seconds / 60)} min`
}
// A group line that is a scheduled task, not the user writing (schedules.js reminderText).
const scheduled = text => /^\[Scheduled task\]/.test(String(text ?? '').trim())

// The words of the reply, without what models put around them.
/** A reply that puts the user's message off until another member's work or answer is back. Pure. */
export function tiesToOthers(text, names) {
  const said = String(text ?? '')
  return names.some(name => name && new RegExp(`等(?:到|着)?\\s*@?${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^。！？\\n]{0,24}?(?:回来|回话|回复|回我|交回|完|好了|结束)|(?:wait(?:ing)? for|once|when|after)\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z])`, 'i').test(said))
}
/** Words that put the message off for later: such a reply has not answered it. */
// 「再看 / 再查 / 再处理…」 after something: what follows is done later.
const THEN_DO = /再(看|查|处理|弄|做|算|回|答|给你)/
// Not "做完就告诉你": a progress answer that reports once the work is done is DONE.
const PUT_OFF = /(做完|忙完|弄完|完了|好了|结束)(就|再|后|以后|之后)(看|查|做|弄|处理|算)|(稍后|回头|等会|待会|晚点)(再)?(看|查|做|弄|处理|算)|\b(I'?ll|will) (check|look (into|it up))\b/i

/** What the host says instead: it has the message and takes it up once its own current step is done. */
export const waitLine = (asked) => (/[\u4e00-\u9fff]/.test(String(asked ?? '')) ? '收到，我手上这件做完就看。' : 'Got it, I\'ll take this up as soon as what I\'m doing now is done.')

export function replyText(raw, name) {
  let text = String(raw ?? '').trim()
  if (name) text = text.replace(new RegExp(`^\\s*\\**${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\**\\s*[:：]\\s*`), '')
  text = text.replace(/^["“「]+|["”」]+$/g, '').trim()
  if (text === '' || /^\[?\s*pass\s*\]?$/i.test(text)) return ''
  return text.length > REPLY_MAX ? `${text.slice(0, REPLY_MAX)}…` : text
}

// The recent part of a Session's conversation, oldest first, as lines the call reads.
export function conversationLines(messages, name) {
  const lines = []
  for (const message of (Array.isArray(messages) ? messages : []).slice(-CONVERSATION_MESSAGES)) {
    const content = Array.isArray(message?.content) ? message.content : []
    if (message?.role === 'user') {
      const source = message.source
      const text = textOf(content)
      if (text.trim() === '') continue
      if (source?.kind === 'user' || source === undefined) lines.push(`User: ${cut(text, 600)}`)
      else if (source?.kind === SOURCE_KIND) lines.push(`[Message from ${source.senderName ?? 'another member'}] ${cut(text.replace(/^\[[^\]\n]*\]\n?/, ''), 600)}`)
    } else if (message?.role === 'assistant') {
      for (const block of content) {
        if (block?.type === 'text' && flat(block.text) !== '') lines.push(`${name}: ${cut(block.text, 600)}`)
        else if (block?.type === 'tool-call') lines.push(`(${name} ran ${block.name}${block.arguments ? ` ${cut(block.arguments, 120)}` : ''})`)
      }
    } else if (message?.role === 'tool') {
      const text = textOf(content)
      if (text.trim() !== '') lines.push(`(result: ${cut(text, 200)})`)
    }
  }
  // The newest lines matter most: the oldest go first when it is too long.
  let total = 0
  const kept = []
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    total += lines[at].length + 1
    if (total > CONVERSATION_MAX) break
    kept.unshift(lines[at])
  }
  return kept
}

// The request the side call reads.
export function sideRequest({ bot, where, opening, running, doing, latest, team, conversation, asks, by, handed = [], known = [] }) {
  return [
    `Member: ${bot.name}${bot.role ? ` (${flat(bot.role)})` : ''}`,
    // What the member itself sees each step (the time, where it works, what it knows of the user): the reply knows
    // no less, so what the member could answer without doing anything, it answers (user 12-16).
    ...known,
    ...(flat(bot.instructions) !== '' ? [`Its instructions (the user's words; 「我」 there is the user): ${cut(bot.instructions, 400)}`] : []),
    `Where the user wrote: ${where}`,
    ...(opening ? [`What it is working on (handed to it ${opening.ago} ago by ${opening.from}): ${cut(opening.text, 700)}`] : []),
    ...(running ? [`Its work has run for ${running}.`] : []),
    ...(doing ? [`What it does right now: ${doing}`] : []),
    ...(latest ? [`The latest thing it wrote while working: ${cut(latest, 400)}`] : []),
    // What it handed on is others' work: it only waits for it (preview 12-16, 「等苏木回来再查日期」).
    ...(handed.length > 0 ? [`It handed parts of its work to ${handed.join(', ')} and only waits for their answers; that work is theirs, not what it does itself.`] : []),
    ...(team.length > 0 ? ['Its team at work now:', ...team.map(line => `- ${line}`)] : []),
    '',
    'Recent conversation, oldest first:',
    ...(conversation.length > 0 ? conversation : ['(nothing yet)']),
    '',
    `${by ? `${by} wrote` : 'The user wrote'} (answer ${asks.length > 1 ? 'these messages together, in one message' : 'this'}):`,
    ...asks.map(text => `"${text}"`),
  ].join('\n')
}

// The context every step of a Bot reads besides its conversation (src/host/time-context.js, qiao/grants.js; its role and
// instructions are given already, live, so qiao-profile-note, the notice that they changed, is left out):
// the latest of each, as the member last saw it.
const BASE_KINDS = new Map([['qiao-workspace', 'Where it works']])
const BASE_MAX = 800
/** The current time (with the weekday, in the Bot's time zone) and the latest workspace note in its messages, as lines. Pure. */
export function baseLines(messages, now = Date.now(), timeZone) {
  const when = new Intl.DateTimeFormat('en-CA', { ...(timeZone ? { timeZone } : {}), weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).format(now)
  const lines = [`Now: ${when}.`]
  const seen = new Set()
  for (const message of [...(Array.isArray(messages) ? messages : [])].reverse()) {
    const kind = message?.role === 'user' ? message.source?.kind : undefined
    if (!BASE_KINDS.has(kind) || seen.has(kind)) continue
    seen.add(kind)
    const text = flat(textOf(message.content))
    if (text !== '') lines.push(`${BASE_KINDS.get(kind)}: ${cut(text, BASE_MAX)}`)
  }
  return lines
}

// What a running call does, in words (turns.js doingOf).
const doingWords = (doing) => {
  if (doing === undefined || doing.tool === undefined) return undefined
  return [`running ${doing.tool}`, doing.note ? `(${doing.note})` : '', doing.target ? `on ${doing.target}` : ''].filter(Boolean).join(' ')
}

export function install(rt) {
  const { ctx } = rt
  /** Calls out and answers not yet read, by Session. */
  const entries = new Map()
  /** The same entries, by the key of each message they answer ("rpc:" + request id, "ex:" + exchange id). */
  const byKey = new Map()
  /** The message that opened each Session's running turn: { text, from, at }. */
  const openings = new Map()
  // Sessions whose turn runs and has no opening yet; the last such message outside a turn.
  const opening = new Set()
  const inTurn = new Set()
  // Whether the last thing each Session's turn wrote was its closing words (text with no tool call).
  const closing = new Map()
  // AFTER answers a closed turn was told to do itself: handed over when that turn does not complete.
  const closedAfter = new Map()
  const before = new Map()
  /** Group lines posted as side answers, `${roomId}\n${text}`. */
  const posted = new Set()
  /** Group lines that answer a card (channel.js answer-question), `${roomId}\n${text}`, not the user writing. */
  const cardLines = new Set()
  const remember = (set, key) => {
    set.add(key)
    if (set.size > POSTED_KEPT) set.delete(set.values().next().value)
  }

  /** Replies made but not read yet, behind a newer message's entry, by Session: dropped with the turn too. */
  const older = new Map()
  const forget = (entry) => {
    const rest = (older.get(entry.sessionId) ?? []).filter(item => item !== entry)
    if (rest.length > 0) older.set(entry.sessionId, rest)
    else older.delete(entry.sessionId)
    clearTimeout(entry.timer)
    clearTimeout(entry.expiry)
    if (entries.get(entry.sessionId) === entry) entries.delete(entry.sessionId)
    for (const ask of entry.asks) if (byKey.get(ask.key) === entry) byKey.delete(ask.key)
  }
  const settle = (entry, state, why) => {
    if (entry.state !== 'asking') return false
    entry.state = state
    clearTimeout(entry.timer)
    entry.controller?.abort()
    entry.resolve()
    // Usage insights (§39.15): how often, how fast, how often the note of before.
    const what = state === 'ready' ? 'made' : state === 'fallback' ? 'fellBack' : 'dropped'
    if (entry.counted !== false) rt.qiaoInsightsSide?.(what, Date.now() - entry.at)
    if (why) rt.warn?.('ds-bot: side answer for %s %s', rt.botOf(entry.botId)?.name ?? entry.botId, why)
    // Read or not, it is gone after a while (a withdrawn message is never read).
    entry.expiry = setTimeout(() => forget(entry), KEPT_MS)
    entry.expiry.unref?.()
    return true
  }
  // The call failed or took too long: the turn hears the answer-first note of before.
  const fallBack = (entry, why) => {
    if (!settle(entry, 'fallback', why)) return
    if (entry.roomId !== undefined) rt.roomAnswerFirst?.(entry.sessionId)
  }
  // The turn ended first: the message opens the next turn, which answers it itself.
  const drop = (entry) => {
    // Already on its way into the chat: it stays, and the next turn reads that it was answered.
    if (entry.showing === true) return
    if (entry.state === 'asking') settle(entry, 'dropped')
    else if (entry.state !== 'ready') entry.state = 'dropped'
    if (entry.state === 'dropped') forget(entry)
  }

  async function context(entry) {
    const bot = rt.botOf(entry.botId)
    // The Session the Bot works in: the one that reads the message, or the one at work elsewhere.
    const workId = entry.elsewhere ?? entry.sessionId
    const agent = await rt.resolveAgent(workId)
    let messages = []
    try { messages = agent?.session?.deriveMessages?.() ?? [] } catch { messages = [] }
    const live = rt.live?.get(workId)
    const now = Date.now()
    const open = openings.get(workId)
    const room = entry.roomId === undefined ? undefined : rt.roomOf(entry.roomId)
    const team = []
    if (rt.isMain?.(bot.id)) {
      const view = rt.workView?.() ?? {}
      for (const [botId, work] of Object.entries(view)) {
        const other = rt.botOf(botId)
        if (other === undefined || botId === bot.id) continue
        const place = work.roomId ? `in the group "${rt.roomOf(work.roomId)?.name ?? ''}"` : 'in its own chat'
        const parts = [`${other.name}: at work ${place}`, work.since ? `for ${ago(now - work.since)}` : '', doingWords(work) ? `now ${doingWords(work)}` : '', work.said ? `latest line: "${cut(work.said, 160)}"` : '']
        team.push(parts.filter(Boolean).join(', '))
      }
      for (const item of (rt.qiaoBoardView?.() ?? []).filter(task => task.done !== true).slice(0, 6)) {
        const rows = (item.members ?? []).filter(member => member.name).map(member => `${member.name} ${member.state ?? ''}${member.part ? ` (${cut(member.part, 60)})` : ''}`.trim())
        team.push(`Task "${cut(item.title ?? item.ask ?? '', 80)}": ${rows.join('; ')}`)
      }
    }
    return sideRequest({
      bot,
      where: room === undefined ? 'its own chat with the user' : `the group chat "${room.name}", where the user called it with @${entry.elsewhere !== undefined ? `; the work below runs ${rt.chatOwners?.get(entry.elsewhere) !== undefined ? 'in its own chat' : 'in another group'}, and the conversation is from there` : ''}`,
      opening: open === undefined ? undefined : { ...open, ago: ago(now - open.at) },
      running: live?.since === undefined ? undefined : ago(now - live.since),
      doing: doingWords(live === undefined ? undefined : rt.doingOf?.(live)),
      latest: live?.lastText || live?.texts?.at(-1),
      team: team.slice(0, 10),
      handed: [...new Set(Object.values(rt.state?.works ?? {}).filter(work => work?.from === bot.id && work.to !== bot.id).map(work => rt.botOf(work.to)?.name).filter(Boolean))],
      conversation: conversationLines(messages, bot.name),
      known: baseLines(messages, now, rt.config?.timeZone),
      asks: entry.asks.map(ask => ask.text),
      by: entry.by,
    })
  }

  // The reply where the user reads it.
  async function show(entry, text) {
    const bot = rt.botOf(entry.botId)
    if (entry.roomId !== undefined) {
      const room = rt.roomOf(entry.roomId)
      if (room === undefined || bot === undefined) return
      remember(posted, `${room.id}\n${text}`)
      // For the user (qiao/group-process.js): it shows as written under every 工作过程.
      await rt.postToRoom(room, bot, text, { progress: true, quiet: true, aud: 'user' })
      return
    }
    const agent = await rt.resolveAgent(entry.sessionId)
    rt.qiaoAppendRecord(agent.session, SIDE_RECORD, { text, asks: entry.asks.map(ask => ask.text), keys: entry.asks.map(ask => ask.key), botId: entry.botId })
  }

  async function ask(entry) {
    const generation = (entry.generation ?? 0) + 1
    entry.generation = generation
    entry.controller?.abort()
    const controller = new AbortController()
    entry.controller = controller
    clearTimeout(entry.timer)
    const timeout = rt.config?.sideTimeoutMs ?? SIDE_TIMEOUT_MS
    entry.timer = setTimeout(() => fallBack(entry, `took longer than ${timeout / 1000} s`), timeout)
    entry.timer.unref?.()
    try {
      const bot = rt.botOf(entry.botId)
      const request = await context(entry)
      if (entry.generation !== generation || entry.state !== 'asking') return
      const raw = await rt.botShot(bot, SIDE_SYSTEM, request, { sessionId: entry.sessionId, kind: 'side-answer' }, BUDGETS, { signal: controller.signal })
      if (entry.generation !== generation || entry.state !== 'asking') return
      // Own chat: AFTER hands the message over once the turn ends. A group's seat keeps the reply only.
      const tags = sideTags(raw, bot.name)
      let text = replyText(tags.text, bot.name)
      if (text === '') return fallBack(entry, 'was empty')
      // Backstop: something new put off until another member is back ("等苏木回来再…") is wrong whatever the question:
      // it is taken up once the Bot's own step ends. Said plainly by the host instead.
      // A DONE reply that still puts the message off ("做完就看/再查") is AFTER: the message is not answered, and the turn told
      // to write nothing about it would drop it (review 12-16). Not by a member's name: a progress answer says truly that it
      // waits for one (「在等小巧回复」); that stays DONE, as written. In a group a flipped one reads as NOW: the turn answers it.
      const others = Object.values(rt.state?.bots ?? {}).filter(other => other.id !== bot.id).map(other => other.name)
      // Tied to a member and then 「再看/再查…」 (「等苏木回来再看」) puts off too; 「在等小巧回复」 alone is progress.
      const saidAfter = tags.after
      const putOff = PUT_OFF.test(text) || (tiesToOthers(text, others) && THEN_DO.test(text))
      const flipped = tags.done === true && putOff
      if (flipped) {
        tags.done = false
        tags.after = true
      }
      // What is put off (the model's AFTER, or a DONE flipped above) says only the host's line in the user's own chat: the
      // model's own words tied it to other work (「手上苏木的回复还等着转给你，弄完就去查」, lab 12-16; user: 只能说这句).
      // In a group, or tied to a member there, the same backstop as before.
      if ((saidAfter || flipped) && (entry.roomId === undefined || tiesToOthers(text, others))) {
        text = waitLine(entry.asks.map(ask => ask.text).join(' '))
      }
      if (tags.after && entry.roomId === undefined) entry.after = true
      else if (tags.done === true) entry.done = true
      // Shown first, then the turn may read it; the clock no longer runs meanwhile.
      clearTimeout(entry.timer)
      entry.showing = true
      try {
        await show(entry, text)
      } finally {
        entry.showing = false
      }
      entry.reply = text
      settle(entry, 'ready')
    } catch (error) {
      if (entry.generation !== generation || controller.signal.aborted) return
      fallBack(entry, `failed: ${error?.message ?? error}`)
    }
  }

  /**
   * The user wrote to a Bot at work; returns true when Qiao answers it at once, false when
   * the caller adds the answer-first note as before. Called before the message is sent.
   * `rpcId` (own chat) or `exchangeId` (group) names the message the turn will read.
   */
  // Habits of the light framework (qiao/rules.js): off, the Bot's own turn answers, as with
  // config.sideAnswers false.
  rt.qiaoSideAsk = ({ sessionId, botId, text, rpcId, exchangeId, roomId, by, elsewhere } = {}) => {
    if (rt.config?.sideAnswers === false || rt.readOnly?.() !== undefined || !ruleOn(rt.state, 'H-side-answer-user')) return false
    const bot = rt.botOf(botId)
    const words = String(text ?? '').trim()
    if (bot === undefined || typeof sessionId !== 'string' || words === '' || typeof rt.botShot !== 'function') return false
    const key = typeof rpcId === 'string' ? `rpc:${rpcId}` : typeof exchangeId === 'string' ? `ex:${exchangeId}` : undefined
    if (key === undefined) return false
    let entry = entries.get(sessionId)
    if (entry !== undefined && entry.state === 'asking') {
      // A second message while the first is out: one call answers both.
      entry.asks.push({ key, text: words })
      byKey.set(key, entry)
      void ask(entry)
      return true
    }
    // A reply already made whose message no step has read yet stays for that step (its note, its hand-over):
    // only the newest entry is the Session's, the older one is still found by its message's key.
    if (entry !== undefined && entry.state === 'ready' && entry.noted !== true && !entry.asks.every(item => entry.read.has(item.key))) {
      entries.delete(sessionId)
      older.set(sessionId, [...(older.get(sessionId) ?? []), entry])
    } else if (entry !== undefined) forget(entry)
    let resolve
    const settled = new Promise((done) => { resolve = done })
    entry = { id: randomUUID(), at: Date.now(), sessionId, botId, ...(roomId ? { roomId } : {}), ...(by ? { by } : {}), ...(typeof elsewhere === 'string' ? { elsewhere } : {}), asks: [{ key, text: words }], state: 'asking', settled, resolve, read: new Set() }
    entries.set(sessionId, entry)
    byKey.set(key, entry)
    void ask(entry)
    return true
  }
  // The message never went out (its delivery failed): nothing to answer.
  rt.qiaoSideCancel = ({ rpcId, exchangeId } = {}) => {
    const key = typeof rpcId === 'string' ? `rpc:${rpcId}` : `ex:${exchangeId}`
    const entry = byKey.get(key)
    if (entry === undefined) return
    entry.asks = entry.asks.filter(item => item.key !== key)
    byKey.delete(key)
    if (entry.asks.length === 0) {
      if (entry.state === 'asking') settle(entry, 'dropped')
      forget(entry)
    } else if (entry.state === 'asking') void ask(entry)
  }

  /**
   * A group member the round reaches while its seat works: a side answer when the user's
   * last line calls it by name (not "@all", not a schedule, not a card's answer) and has no
   * files. `line` is that log line.
   */
  // `elsewhere`: the member's seat here is free but a turn of its runs in another of its Sessions
  // (its own chat, another group): the answer is written from that Session, and only for the user
  // themself (a colleague does not read what the member does in the user's own chat).
  rt.qiaoSideAskInRoom = ({ room, member, sessionId, exchangeId, line, files, elsewhere } = {}) => {
    if (room === undefined || member === undefined || line === undefined || line.botId !== undefined) return false
    if (elsewhere !== undefined && line.by !== undefined) return false
    if ((files?.length ?? 0) > 0 || (line.files?.length ?? 0) > 0) return false
    const text = String(line.text ?? '')
    if (scheduled(text) || cardLines.has(`${room.id}\n${text.trim()}`)) return false
    const { all, found } = mentionsIn(text, room.members.map(rt.botOf).filter(Boolean))
    if (all || !found.some(bot => bot.id === member.id)) return false
    return rt.qiaoSideAsk({ sessionId, botId: member.id, text, exchangeId, roomId: room.id, ...(line.by?.name ? { by: line.by.name } : {}), ...(elsewhere !== undefined ? { elsewhere } : {}) })
  }
  // channel.js: a card answered in a group goes there as the user's line; it is no question to answer.
  rt.qiaoSideCardLine = (roomId, text) => remember(cardLines, `${roomId}\n${String(text ?? '').trim()}`)
  // qiao/group-plain.js: a side answer is written plainly already.
  rt.qiaoSidePosted = (roomId, text) => posted.has(`${roomId}\n${text}`)

  // The message each turn opened with (it may land just before the turn/start), and the
  // end of the turn.
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    if (event.type === 'assistant/message') {
      const content = Array.isArray(event.data?.message?.content) ? event.data.message.content : []
      closing.set(id, content.some(block => block?.type === 'text' && String(block.text ?? '').trim() !== '') && !content.some(block => block?.type === 'tool-call'))
    }
    if (event.type === 'turn/start') {
      closing.set(id, false)
      inTurn.add(id)
      const first = before.get(id)
      before.delete(id)
      if (first !== undefined) openings.set(id, first)
      else {
        openings.delete(id)
        opening.add(id)
      }
    } else if (event.type === 'user/message') {
      const source = event.data?.source
      const text = textOf(event.data?.content)
      if (text.trim() === '' || !(source?.kind === 'user' || source?.kind === SOURCE_KIND || source?.kind === 'schedule')) return
      const first = { text, from: source?.kind === SOURCE_KIND ? (source.senderName ?? rt.botOf(source.senderSessionId)?.name ?? 'another member') : source?.kind === 'schedule' ? 'a scheduled task' : 'the user', at: event.time ?? Date.now() }
      if (!inTurn.has(id)) before.set(id, first)
      else if (opening.delete(id)) openings.set(id, first)
    } else if (event.type === 'turn/end') {
      closing.delete(id)
      const owed = closedAfter.get(id) ?? []
      closedAfter.delete(id)
      // Failed (an error, cut off): handed over. Stopped by the user: not (a stop means nothing more starts).
      if (['error', 'max-tokens'].includes(event.data?.reason?.kind)) for (const entry of owed) handOver(entry)
      inTurn.delete(id)
      opening.delete(id)
      openings.delete(id)
      const entry = entries.get(id)
      if (entry !== undefined) drop(entry)
      for (const kept of older.get(id) ?? []) drop(kept)
    }
  })

  // Keys of the messages a step reads that a side answer is for.
  const keyOf = (message) => {
    const source = message?.source
    if (source?.kind === 'user' && typeof source.rpcId === 'string') return `rpc:${source.rpcId}`
    if (source?.kind === SOURCE_KIND && (source.role === 'room' || source.role === 'request') && typeof source.exchangeId === 'string') return `ex:${source.exchangeId}`
    return undefined
  }
  // `step`: what else the step reads. `turn`: its turn. `alone`: only DONE answers in it, nothing else from a person.
  const noteFor = (entry, { turn, alone = false } = {}) => {
    if (entry.state === 'ready') {
      // The turn had said its closing words: AFTER is done in this turn; it is handed over only if the turn does not end
      // well (an error, a stop). DONE ends the turn silent, when nothing else in the step needs words.
      const closed = entry.roomId === undefined && closing.get(entry.sessionId) === true
      const after = entry.after === true
      const quiet = closed && entry.done === true && !after && alone && Number.isInteger(turn)
      const text = sideNote(entry.reply, entry.asks, { after, done: entry.done === true, closed: closed && (after || quiet) })
      if (after && !closed) handOver(entry)
      else if (after) closedAfter.set(entry.sessionId, [...(closedAfter.get(entry.sessionId) ?? []), entry])
      // Answered, in a turn that had said its words: the next words the turn writes (it often says the answer again,
      // told not to or not: preview 12-16) are not shown (src/host/parts.js). They stay in the history.
      return createUserMessage({ content: [{ type: 'text', text }], source: { kind: SIDE_KIND, form: 'snapshot', sections: [{ name: SIDE_KIND, text }], ...(quiet ? { quiet: turn } : {}) } })
    }
    if (entry.state !== 'fallback') return undefined
    const text = entry.roomId === undefined ? USER_WHILE_BUSY_NOTE : ROOM_BUSY_NOTE
    return createUserMessage({ content: [{ type: 'text', text }], source: { kind: USER_WHILE_BUSY_KIND, form: 'snapshot', sections: [{ name: USER_WHILE_BUSY_KIND, text }] } })
  }
  // What the user gave the Bot to do while it worked (AFTER): queued for the turn after this one, once the turn read it.
  const handOver = (entry) => {
    if (entry.handed === true) return
    entry.handed = true
    const asked = entry.asks.map(ask => `"${cut(ask.text, 600)}"`).join(' and ')
    const text = `While you were working, the user wrote ${asked}, and Qiao answered for you: "${entry.reply}". Your work then is done; do this now. If you did it already (look at what you wrote since), end your turn with no text: the user has it.`
    void Promise.resolve(rt.deliver?.({ toId: entry.botId, sessionId: entry.sessionId, role: 'progress', note: 'side-after', byHost: true, follow: true, text }))
      .catch(error => rt.warn?.('ds-bot: what the user asked while %s worked not handed over: %s', rt.botOf(entry.botId)?.name ?? entry.botId, error?.message ?? error))
  }
  const aborted = signal => new Promise((resolve) => {
    if (signal === undefined) return
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), { once: true })
  })

  // The step that reads the user's message waits for the answer, then reads it right after.
  ctx.on('agent/pre-step', async ({ signal, turn }, next) => {
    const decision = await next()
    if (byKey.size === 0 || decision.kind === 'reject' || signal?.aborted || !Array.isArray(decision.messages)) return decision
    const found = []
    decision.messages.forEach((message, index) => {
      const key = keyOf(message)
      const entry = key === undefined ? undefined : byKey.get(key)
      if (entry !== undefined) found.push({ index, key, entry })
    })
    if (found.length === 0) return decision
    const waiting = [...new Set(found.map(item => item.entry))].filter(entry => entry.state === 'asking')
    if (waiting.length > 0) await Promise.race([Promise.all(waiting.map(entry => entry.settled)), aborted(signal)])
    if (signal?.aborted) return decision
    const after = new Map()
    for (const { index, key, entry } of found) {
      entry.read.add(key)
      after.set(entry, Math.max(after.get(entry) ?? -1, index))
    }
    // Only DONE answers in this step, and no message from a person they do not cover (a picture, a fallback).
    const alone = [...after.keys()].every(entry => entry.state === 'ready' && entry.done === true && entry.after !== true)
      && decision.messages.every(message => !PERSON_KINDS.has(message?.source?.kind) || found.some(item => item.index === decision.messages.indexOf(message)))
    const notes = new Map()
    for (const [entry, index] of after) {
      if (entry.noted !== true) {
        const note = noteFor(entry, { turn, alone })
        if (note !== undefined) {
          entry.noted = true
          notes.set(index, [...(notes.get(index) ?? []), note])
        }
      }
      if (entry.state !== 'asking' && entry.asks.every(item => entry.read.has(item.key))) forget(entry)
    }
    if (notes.size === 0) return decision
    const messages = decision.messages.flatMap((message, index) => [message, ...(notes.get(index) ?? [])])
    return { ...decision, messages }
  })

  // The chat's items for the plugin records (parts.js displayItems, qiao/room-chat.js roomItems).
  rt.qiaoRecordItem = (event) => {
    const record = pluginRecordOf(event)
    if (record === undefined) return undefined
    const data = record.data ?? {}
    if (record.type === SIDE_RECORD && typeof data.text === 'string' && data.text !== '') {
      return { kind: 'bot', text: data.text, side: true, ...(Array.isArray(data.asks) ? { asks: data.asks.filter(text => typeof text === 'string') } : {}), time: record.time }
    }
    // Qiao: the Bot's 👍 on the user's message (seq `of`), folded onto it by the page (qiao/group-ack.js ack tool).
    if (record.type === ACK_RECORD && typeof data.botId === 'string') return { kind: 'ack', botId: data.botId, ...(Number.isInteger(data.of) ? { of: data.of } : {}), ...(Number.isFinite(data.at) ? { at: data.at } : {}), ...(typeof data.kind === 'string' && data.kind !== 'like' ? { reaction: data.kind } : {}), time: record.time }
    // Qiao: an acknowledgement the Bot gave a 👍 to instead of a turn (qiao/group-ack.js qiaoChatAck).
    if (record.type === SAID_RECORD && typeof data.text === 'string' && data.text !== '') return { kind: 'user', text: data.text, time: record.time, ...(typeof data.ack?.botId === 'string' ? { ack: { botId: data.ack.botId, ...(Number.isFinite(data.ack.at) ? { at: data.ack.at } : {}) } } : {}) }
    if (record.type === NOTICE_RECORD && typeof data.reason === 'string') {
      return { kind: 'notice', reason: data.reason, ...(typeof data.botId === 'string' ? { botId: data.botId } : {}), ...(typeof data.name === 'string' ? { name: data.name } : {}), ...(data.all === true ? { all: true } : {}), time: record.time }
    }
    return undefined
  }
  // A record into a Session, for qiao/stop-words.js.
  rt.qiaoAppendRecord = (session, type, data) => appendPluginRecord(session, type, data)

  ctx.effect?.(() => () => {
    for (const entry of [...entries.values()]) {
      entry.counted = false
      if (entry.state === 'asking') settle(entry, 'dropped')
      forget(entry)
    }
  }, 'qiao: side answers')
}

// A colleague named in a group has not seen the line: the user is asked whether to remind them by DingTalk
// (kb design 2026-12-11 「群里 @ 到真人」 §5, step 4).
//
// 远山 12-11: 小巧 named 沈启明 in 「自动化」, nothing reached him and the user kept asking 「你发了没有」. Steps 1–3
// mark the line, push it and keep who read it (qiao/mentions.js `mentions`, qiao/read-receipts.js
// `room.seen.people`). Here the owner's host watches the lines its own side wrote (a Bot of the team, or the user)
// that name a colleague:
//
//  - Unread after UNREAD_MS (rt.config.mentionUnreadMs) by read-receipts' reckoning — a colleague with read
//    receipts off is never "unread" and never asked about — and inside the work hours (WORK_HOURS, default
//    8:00–22:00; outside them it waits for the next start): a card in the main Bot's own chat, 「沈启明 30 分钟还没看到
//    『…』。要不要用钉钉私信提醒他？」 (a member Bot's line says which Bot wrote it), with 用钉钉提醒 / 再等等 / 不用了.
//  - Once per line and person; 再等等 asks once more after the same wait (then without 再等等).
//  - One card per chat: it waits while another card or an approval is out there, while the main Bot works in it,
//    or right after the user wrote there (QUIET_MS: there is no typing signal on this host); it never takes
//    another card's place.
//  - 用钉钉提醒: the answer goes to the main Bot as the card's answer (so the outward gate reads the pick as the
//    user's words in this request), and its turn gets a note: whom, which group, the line word for word, what to
//    send (「<原话>（详情在 Qiao『<群名>』群）」), that the user agreed to this outward action just now, and that a
//    name the contacts do not settle is the user's to pick (no guess). The Bot sends with dingtalk_cli.
//  - The Bot's send takes its usual way (the connector's own approval card without full access, the outward gate of
//    qiao/outward.js under it when a rule pack lists the tool): the host answers no card and lets nothing through.
// Only with the light framework on (rules.js lightOn): off, nothing is watched or shown.
import { createHash, randomUUID } from 'node:crypto'
import { REPLY_KIND } from '../src/host/constants.js'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { lightOn } from './rules.js'
import { readState } from './read-receipts.js'
import { GUIDE_KIND } from './turn-guide.js'

export const UNREAD_MS = 30 * 60_000
/** The work hours, [from, to) in local hours: outside them the question waits for the next start. */
export const WORK_HOURS = [8, 22]
/** A line older than this is not asked about any more (a restart after a long time away). */
export const ASK_MAX_AGE_MS = 24 * 3600_000
export const TICK_MS = 60_000
/** After the user wrote in the main chat, a card waits this long. */
export const QUIET_MS = 2 * 60_000
/** How many lines the card quotes. */
export const HEAD_CHARS = 30
export const RECORDS_KEPT = 300
export const CHOICES = ['dingtalk', 'later', 'drop']
const ACTIVE = new Set(['asked', 'later'])

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const headOf = (text, max = HEAD_CHARS) => { const one = flat(text); return one.length > max ? `${one.slice(0, max)}…` : one }
const hashOf = text => createHash('sha1').update(String(text ?? '')).digest('hex').slice(0, 16)

// --- Time ----------------------------------------------------------------------------------------
const hoursOf = given => (Array.isArray(given) && given.length === 2 && given.every(Number.isFinite) && given[0] < given[1] ? given : WORK_HOURS)
/** Whether `ms` is inside the work hours. Pure. */
export function inWorkHours(ms, hours = WORK_HOURS) {
  const [from, to] = hoursOf(hours)
  const at = new Date(ms)
  const hour = at.getHours() + at.getMinutes() / 60
  return hour >= from && hour < to
}
/** `ms` when inside the work hours, else the next start of them. Pure. */
export function nextWorkTime(ms, hours = WORK_HOURS) {
  if (inWorkHours(ms, hours)) return ms
  const [from] = hoursOf(hours)
  const start = new Date(ms)
  start.setHours(from, 0, 0, 0)
  if (start.getTime() <= ms) start.setDate(start.getDate() + 1)
  return start.getTime()
}
/** When the user is asked about a line named at `mentionAt`. Pure. */
export const dueAt = (mentionAt, unreadMs = UNREAD_MS, hours = WORK_HOURS) => nextWorkTime(mentionAt + unreadMs, hours)

const waitedText = (ms, english) => {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return english ? `${minutes} min` : `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  return english ? `${hours} h` : `${hours} 个多小时`
}

/** What the colleague gets by DingTalk: the line word for word and where to read the rest. Pure. */
export const remindMessage = (text, roomName) => `${flat(text)}（详情在 Qiao『${roomName}』群）`

/**
 * The card in the main Bot's chat. `sender`: the member Bot that wrote the line (undefined for the main Bot or
 * the user). `again`: asked once more after 再等等 (no 再等等 then). Pure.
 */
export function unreadCard({ name, roomName, text, waited, sender, again = false, english = false, key, now }) {
  const head = headOf(text)
  const question = english
    ? `${name} has not seen "${head}" for ${waitedText(waited, true)}. Remind them by a DingTalk message?`
    : `${name} ${waitedText(waited, false)}还没看到『${head}』。要不要用钉钉私信提醒他？`
  const detail = english
    ? `${sender ? `${sender} posted it` : 'Posted'} in "${roomName}".`
    : `${sender ? `${sender} ` : ''}在「${roomName}」群里发的。`
  const options = english
    ? [{ label: 'Remind by DingTalk' }, ...(again ? [] : [{ label: 'Wait a bit' }]), { label: 'No need' }]
    : [{ label: '用钉钉提醒' }, ...(again ? [] : [{ label: '再等等' }]), { label: '不用了' }]
  return { id: randomUUID(), question, detail, options, multiSelect: false, qiaoMentionUnread: { key }, askedAt: now }
}

/** What the user picked on the card: one of CHOICES, or undefined. Pure. */
export function choiceOf(card, answer) {
  const picked = Array.isArray(answer?.selected) ? answer.selected[0] : undefined
  if (typeof picked !== 'string') return undefined
  if (picked === '用钉钉提醒' || picked === 'Remind by DingTalk') return 'dingtalk'
  if (picked === '再等等' || picked === 'Wait a bit') return 'later'
  if (picked === '不用了' || picked === 'No need') return 'drop'
  return undefined
}

/** The main Bot's note for the turn the user's 用钉钉提醒 opens: whom, where, the line, the message, how far it goes. Pure. */
export function remindNote({ name, roomName, text, sender }) {
  return [
    `[Qiao] ${name} has not seen a line in the group 「${roomName}」${sender ? ` (${sender} posted it)` : ''}, and was notified only inside Qiao. The user picked 「用钉钉提醒」 on Qiao's card just now: this is an outward action the user agreed to, for this one message and nothing else.`,
    `The line, word for word: «${flat(text)}»`,
    `Send ${name} one DingTalk direct message (dingtalk_cli), exactly: «${remindMessage(text, roomName)}»`,
    `First find ${name} in the DingTalk contacts. If no one or more than one person there could be ${name} (a name that is a phone number, two people of that name), do not guess: ask the user with ask_user, listing the candidates (name, department, last digits of the phone), and send only to the one they pick.`,
    'Send nothing else and to nobody else; do not post in the group again. The send is approved like any other: if it is not let through, do not try another way. Then tell the user in one line that it was sent (or why not).',
  ].join('\n')
}

export function install(rt) {
  const { ctx } = rt
  const state = () => rt.state ?? {}
  const now = () => (rt.config?.now ?? Date.now)()
  const on = () => { try { return lightOn(rt.state) } catch { return false } }
  const unreadMs = () => rt.config?.mentionUnreadMs ?? UNREAD_MS
  const hours = () => rt.config?.mentionWorkHours ?? WORK_HOURS
  const warn = (...args) => { try { rt.warn?.(...args) } catch { /* a warning never decides */ } }
  const save = () => void Promise.resolve(rt.save?.()).catch(() => {})
  const english = () => { try { return /^English/.test(String(rt.uiLanguage?.() ?? '')) } catch { return false } }
  const records = () => {
    const kept = state().qiaoMentionUnread
    if (kept !== null && typeof kept === 'object' && !Array.isArray(kept)) return kept
    if (rt.state === undefined) return {}
    rt.state.qiaoMentionUnread = {}
    return rt.state.qiaoMentionUnread
  }
  const trim = () => {
    const all = records()
    const keys = Object.keys(all)
    for (const key of keys.slice(0, Math.max(0, keys.length - RECORDS_KEPT))) if (!ACTIVE.has(all[key]?.status)) delete all[key]
  }
  const mainId = () => state().mainBotIds?.[0]
  const mainChat = () => { const id = mainId(); return id === undefined ? undefined : rt.chatOf?.(id) }
  const colleaguesOf = (roomId) => {
    try { return (rt.qiaoRoomPeople?.(roomId) ?? []).filter(person => typeof person?.account === 'string' && person.account !== '') } catch { return [] }
  }
  const roomOf = roomId => rt.roomOf?.(roomId) ?? state().rooms?.[roomId]
  const lineOf = (room, seq) => (Array.isArray(room?.log) ? room.log.find(line => line.seq === seq) : undefined)
  // A line the owner's side wrote: one of the team's Bots, or the user (a colleague's own lines are theirs to chase).
  const ownLine = line => line?.kind === undefined && line.by === undefined && typeof line.text === 'string' && Array.isArray(line.mentions) && line.mentions.length > 0 && line.mentionQuiet !== true
  const senderOf = (line) => {
    if (line.botId === undefined || line.botId === mainId()) return undefined
    return rt.botOf?.(line.botId)?.name ?? (typeof line.who === 'string' ? line.who : undefined)
  }

  // Whether the reminder for a record still makes sense: the group, the colleague and the line as they were, unread.
  const still = (record) => {
    const room = roomOf(record.roomId)
    if (room === undefined) return 'room'
    const person = colleaguesOf(record.roomId).find(entry => entry.account === record.account)
    if (person === undefined) return 'share'
    const line = lineOf(room, record.seq)
    if (line === undefined || !Array.isArray(line.mentions) || !line.mentions.includes(record.account)) return 'line'
    if (hashOf(line.text) !== record.hash) return 'changed'
    if (readState(room, record.account, record.seq) !== 'unread') return 'read'
    return { room, person, line }
  }

  // The user wrote in the main chat lately (no typing signal on this host): a card waits.
  let lastUserAt = -Infinity
  const busy = (chat) => {
    if (state().questions?.[chat] !== undefined) return true
    try { if ((rt.approvalsView?.() ?? []).some(entry => entry.sessionId === chat)) return true } catch { /* none seen */ }
    if (rt.live?.get?.(chat)?.turn !== undefined) return true
    if (rt.qiaoUserTyping?.() === true) return true
    return now() - lastUserAt < QUIET_MS
  }
  const ourCard = (chat, record) => {
    const card = chat === undefined ? undefined : state().questions?.[chat]
    return card?.qiaoMentionUnread !== undefined && (record === undefined || card.id === record.card) ? card : undefined
  }
  const takeCard = (record) => {
    const chat = mainChat()
    if (record.card !== undefined && ourCard(chat, record) !== undefined) delete state().questions[chat]
    delete record.card
  }
  const close = (key, status) => {
    const record = records()[key]
    if (record === undefined) return
    takeCard(record)
    record.status = status
    delete record.nextAt
    save()
  }

  // Cards answered 用钉钉提醒: card id → key (the turn the answer opens gets the note).
  const picked = new Map()
  const noteOf = (record) => {
    const found = still(record)
    if (typeof found === 'string') return undefined
    return remindNote({ name: found.person.name, roomName: found.room.name, text: found.line.text, sender: senderOf(found.line) })
  }

  function showCard(key, record, found) {
    const chat = mainChat()
    if (chat === undefined) return false
    rt.state.questions ??= {}
    const card = unreadCard({ name: found.person.name, roomName: found.room.name, text: found.line.text, waited: now() - (found.line.mentionAt ?? record.at), sender: senderOf(found.line), again: (record.waited ?? 0) > 0, english: english(), key, now: now() })
    rt.state.questions[chat] = card
    record.card = card.id
    record.status = 'asked'
    record.askedAt = now()
    save()
    return true
  }

  async function tick() {
    if (!on()) return
    const at = now()
    const chat = mainChat()
    const all = records()
    // What is out or waiting: still so, and the card still up.
    for (const [key, record] of Object.entries(all)) {
      if (record === null || typeof record !== 'object') { delete all[key]; continue }
      if (!ACTIVE.has(record.status)) continue
      const found = still(record)
      if (typeof found === 'string') { close(key, found === 'read' ? 'read' : 'gone'); continue }
      if (record.status === 'asked' && ourCard(chat, record) === undefined) {
        // Another card took its place (a Bot's ask_user): asked again later. Gone otherwise (the user wrote, or put it away).
        if (state().questions?.[chat] !== undefined) { record.status = 'later'; record.nextAt = at; delete record.card } else record.status = 'done'
        save()
      }
    }
    if (chat === undefined) return
    // The next one to ask about, oldest first: a waiting 再等等 that is due, or a line not asked about yet.
    const due = []
    for (const [key, record] of Object.entries(all)) {
      if (record?.status === 'later' && Number(record.nextAt) <= at && inWorkHours(at, hours())) due.push({ key, record, when: Number(record.nextAt) })
    }
    for (const room of Object.values(state().rooms ?? {})) {
      if (room === null || typeof room !== 'object' || !Array.isArray(room.log)) continue
      const colleagues = colleaguesOf(room.id)
      if (colleagues.length === 0) continue
      for (const line of room.log) {
        if (!ownLine(line) || typeof line.seq !== 'number' || !Number.isFinite(line.mentionAt)) continue
        if (at - line.mentionAt > ASK_MAX_AGE_MS) continue
        const when = dueAt(line.mentionAt, unreadMs(), hours())
        if (at < when) continue
        for (const account of line.mentions) {
          const key = `${room.id}:${line.seq}:${account}`
          if (all[key] !== undefined || !colleagues.some(person => person.account === account)) continue
          if (readState(room, account, line.seq) !== 'unread') continue
          due.push({ key, record: { roomId: room.id, seq: line.seq, account, hash: hashOf(line.text), at: line.mentionAt, status: 'new' }, when })
        }
      }
    }
    if (due.length === 0) return
    due.sort((a, b) => a.when - b.when)
    for (const { key, record } of due) {
      const found = still(record)
      if (typeof found === 'string') continue
      if (busy(chat)) return
      all[key] = record
      trim()
      showCard(key, record, found)
      return
    }
  }
  rt.qiaoMentionUnreadTick = tick

  // --- The user's answer (src/host/channel.js answer-question) -----------------------------------
  // → true when the host took it (再等等, 不用了); false lets 用钉钉提醒 go on to the main Bot as the card's answer.
  // Words the user wrote with 再等等 / 不用了 (or with nothing picked): { question, answer } for the Bot, their words
  // only, and the card says what Qiao did with the pick, so the Bot does not do it again.
  rt.qiaoMentionUnreadAnswered = (sessionId, question, answer) => {
    const key = question?.qiaoMentionUnread?.key
    if (key === undefined) return false
    if (state().questions?.[sessionId]?.id === question.id) delete state().questions[sessionId]
    const custom = typeof answer?.custom === 'string' ? answer.custom.trim() : ''
    const onward = (did) => custom === '' ? true : {
      question: { ...question, options: [], detail: [question.detail, `(A card of Qiao's, not yours. ${did})`].filter(Boolean).join('\n') },
      answer: { selected: [], custom },
    }
    const record = records()[key]
    if (record === undefined || record.card !== question.id) return onward('It was settled already.')
    delete record.card
    const choice = choiceOf(question, answer)
    if (choice === 'dingtalk') {
      record.status = 'sending'
      record.sentAt = now()
      picked.set(question.id, key)
      if (picked.size > 50) picked.delete(picked.keys().next().value)
      save()
      return false
    }
    if (choice === 'later' && (record.waited ?? 0) === 0) {
      record.status = 'later'
      record.waited = 1
      record.nextAt = nextWorkTime(now() + unreadMs(), hours())
    } else record.status = 'done'
    save()
    return onward(record.status === 'later' ? 'Qiao asks the user again later by itself.' : 'Qiao asks no more about it.')
  }
  // Put away (dismiss-question): asked once, done.
  const dismissed = rt.qiaoCardDismissed
  rt.qiaoCardDismissed = (card) => {
    const key = card?.qiaoMentionUnread?.key
    if (key !== undefined && records()[key] !== undefined) { records()[key].status = 'done'; delete records()[key].card; save() }
    return dismissed?.(card)
  }

  ctx?.on?.('session/event', (session, event) => {
    try {
      if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user' || session?.id === undefined || session.id !== mainChat()) return
      lastUserAt = now()
    } catch { /* noting it never stops the message */ }
  })

  // The turn the answer opens gets the note (the answer itself reads as the user's words to the outward gate).
  ctx?.on?.('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      if (decision?.kind === 'reject' || payload?.step !== 1 || !on() || picked.size === 0) return decision
      const chat = payload.agent?.id
      if (chat === undefined || chat !== mainChat()) return decision
      const messages = [...(payload.messages ?? []), ...(decision?.messages ?? [])]
      const reply = messages.find(message => message?.source?.kind === REPLY_KIND && picked.has(message.source.callId))
      if (reply === undefined) return decision
      const key = picked.get(reply.source.callId)
      picked.delete(reply.source.callId)
      const record = records()[key]
      const text = record === undefined ? undefined : noteOf(record)
      if (text === undefined) return decision
      return { ...decision, messages: [...(decision?.messages ?? []), createUserMessage({ content: [{ type: 'text', text }], source: { kind: GUIDE_KIND, form: 'snapshot', sections: [{ name: GUIDE_KIND, text }] } })] }
    } catch (error) {
      warn('ds-bot: mention reminder note not added: %s', error?.message ?? error)
      return decision
    }
  })

  // --- The clock --------------------------------------------------------------------------------
  if (ctx?.effect === undefined) return
  ctx.effect(() => {
    let ticking = false
    const timer = setInterval(() => {
      if (ticking) return
      ticking = true
      tick().catch(error => warn('ds-bot: mention reminder tick failed: %s', error?.message ?? error)).finally(() => { ticking = false })
    }, rt.config?.mentionUnreadTickMs ?? TICK_MS)
    timer.unref?.()
    return () => clearInterval(timer)
  }, 'qiao: unread mentions')
}

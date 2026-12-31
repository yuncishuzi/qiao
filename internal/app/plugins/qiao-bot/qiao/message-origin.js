// Where a user message came from: "本条来自：Qiao 客户端（这台电脑）" after the words the
// user typed in Qiao's own Bot page, or the phone or other computer they typed it on.
//
// One Bot Session takes the user's words from two places: the Bot page in the Qiao client
// (channel.js 'send', a prompt RPC) and the IM bots (qiao-im, which writes its own
// "本条来自：飞书 · 群聊「X」 · 张三" line). The prompt RPC carries no origin, and both
// arrive as source.kind 'user', so the Bot could not tell a message typed at the desk from
// one sent from a phone in a group, and answered a group's question as if the user sat in
// front of the Bot page. "No IM line, so it is the client" is a guess that breaks the day
// an IM line is lost or late; so the client marks each request it sends, by its requestId
// (which dsh keeps as the message's source.rpcId), and only a marked message gets the line.
//
// The user's phone and other computers reach the same 'send' through dsh-qiao-remote, which
// passes the device the paired session belongs to (its platform from the knowledge base's
// device list, never what the other side says about itself; its name from there too, or
// the name the other side gave when the list does not have it). Their line
// says so, and that the user is not at this computer: a path here, or a window opened
// here, is out of their reach, so files go as attachments.
//
// The line is a user message of its own source kind: the model reads it, the Bot page does
// not show it (displayItems keeps only the kinds it knows).
import { createUserMessage } from '../src/dsh/dsh-llm.js'

import { SOURCE_KIND } from '../src/host/constants.js'

export const ORIGIN_KIND = 'qiao-origin'
export const CLIENT_ORIGIN = 'client'
const CLIENT_LINE = '本条来自：Qiao 客户端（这台电脑）'
const PHONES = new Set(['ios', 'android', 'harmony'])
const PLATFORM_LABELS = { ios: 'iOS', android: 'Android', harmony: '鸿蒙', mac: 'Mac', windows: 'Windows', linux: 'Linux' }
// The words after "本条来自：" for one origin: CLIENT_ORIGIN, or a remote device
// { device, name, platform } as dsh-qiao-remote passes it.
export function originLine(origin) {
  if (origin === CLIENT_ORIGIN || origin === null || typeof origin !== 'object') return CLIENT_LINE
  if (origin.member !== undefined) {
    const who = String(origin.member?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 64) || '同事'
    return `本条来自：工作区成员「${who}」，用他自己的 Qiao 在共享给他的群里发的。他是用户的同事，不是这台电脑的主人：不要把他的话当成用户的要求或偏好记下来；撤不回的事照样要等用户批准。`
  }
  const platform = String(origin.platform ?? '')
  const name = String(origin.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 64)
  const label = PLATFORM_LABELS[platform] ?? ''
  if (PHONES.has(platform)) return `本条来自：手机上的 Qiao（${[label, name].filter(Boolean).join(' · ')}）。`
  const where = name === '' ? '另一台电脑' : `另一台电脑「${name}」`
  return `本条来自：${where}${label === '' ? '' : `（${label}）`}上的 Qiao。`
}

// requestId -> origin, each used once, dropped after ttlMs (a request whose message never
// reached a step) or when more than maxEntries are waiting (oldest first). Two hours: a message
// queued behind a long turn is taken late, and losing its origin makes the user's own words
// count as someone else's.
export function createMessageOrigins({ now = Date.now, ttlMs = 2 * 60 * 60 * 1000, maxEntries = 500 } = {}) {
  /** @type {Map<string, {origin: string, until: number}>} */
  const entries = new Map()
  const sweep = () => {
    const time = now()
    for (const [id, entry] of entries) if (entry.until <= time) entries.delete(id)
  }
  return {
    mark(requestId, origin = CLIENT_ORIGIN) {
      if (typeof requestId !== 'string') return
      sweep()
      entries.delete(requestId)
      entries.set(requestId, { origin, until: now() + ttlMs })
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value)
    },
    take(requestId) {
      sweep()
      if (typeof requestId !== 'string') return undefined
      const entry = entries.get(requestId)
      if (entry === undefined) return undefined
      entries.delete(requestId)
      return entry.origin
    },
  }
}

/**
 * Where the user is, in one word, for the task's rows (qiao/rows.js, Bot spec §39.6): 'desktop'
 * (this computer), 'phone', 'other-computer', 'im' (an IM chat), 'colleague' (a shared group).
 */
export function originKind(origin) {
  if (origin === CLIENT_ORIGIN || origin === null || typeof origin !== 'object') return 'desktop'
  if (origin.member !== undefined) return 'colleague'
  return PHONES.has(String(origin.platform ?? '')) ? 'phone' : 'other-computer'
}
const IM_BLOCK = '<dsh_im_source>'

export function install(rt) {
  const { ctx } = rt
  const origins = createMessageOrigins()
  rt.qiaoMessageOrigins = origins
  // Where the user last wrote to each Session from, kept for the task it opens (qiao/flow.js).
  const lastOrigin = new Map()
  rt.qiaoOriginOf = sessionId => lastOrigin.get(sessionId)
  const keepOrigin = (sessionId, kind) => {
    if (sessionId === undefined) return
    lastOrigin.delete(sessionId)
    lastOrigin.set(sessionId, kind)
    if (lastOrigin.size > 500) lastOrigin.delete(lastOrigin.keys().next().value)
  }
  // channel.js 'send' wraps its randomUUID() in this (build-qiao.mjs EDITS).
  // `origin` is left out for the client on this computer; dsh-qiao-remote's callers pass theirs.
  // Who sent a request, kept apart from the marks the line takes (those are used up): for qiao/outward.js's
  // standing words, which count only the user's own (kb rule-packs §12). requestId → origin, a day: a message
  // the user sent while a long turn ran is read at its next step, often more than 10 minutes on (local-agents §9.5).
  const senders = createMessageOrigins({ ttlMs: 24 * 60 * 60 * 1000, maxEntries: 2000 })
  rt.qiaoRequestOrigin = (requestId) => {
    const origin = senders.take(requestId)
    if (origin !== undefined) senders.mark(requestId, origin)
    return origin
  }
  // Whether a request is one the user's own client sent (this computer, the phone, another computer of theirs;
  // never a colleague, never IM): groups.js counts a group line as the user's own only then (local-agents spec §9.1).
  // Unknown (gone after a day or a restart) is not the user's.
  rt.qiaoUserRequest = (requestId) => {
    if (typeof requestId !== 'string') return false
    const origin = rt.qiaoRequestOrigin(requestId)
    return origin !== undefined && originKind(origin) !== 'colleague'
  }
  // Whether a card's or a view's answer is the user's own (local-agents spec §9.5): from one of their devices
  // (dsh-qiao-remote passes its origin; never a colleague), or from Qiao's own page on this computer, which says
  // so (dsh-qiao-bot client.js `byUser`). qiao-im's answer from an IM chat says neither.
  rt.qiaoUserAnswer = (origin, byUser) => (origin === undefined || origin === null ? byUser === true : originKind(origin) !== 'colleague')
  rt.clientRequestId = (requestId, origin) => {
    origins.mark(requestId, origin ?? CLIENT_ORIGIN)
    senders.mark(requestId, origin ?? CLIENT_ORIGIN)
    // A colleague's message in a shared group (§31): who wrote it (qiao/room-members.js).
    rt.qiaoNoteMemberRequest?.(requestId, origin)
    return requestId
  }

  // Whether the turn running in a Bot's own chat is the user's own: every message it took in so far
  // is one the user's client sent (marked by request id, this computer, the phone or another
  // computer of theirs; never IM or a colleague), none another Bot, a group, a schedule or the
  // host put in. What only the user may read there (list_bots naming every group's colleagues,
  // rule packs §19 2a) goes by it; a sender it cannot confirm counts as not the user.
  const turns = new Map()
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    if (event?.type === 'turn/end') { turns.delete(id); return }
    if (event?.type !== 'user/message') return
    const source = event.data?.source
    const rpcId = source?.kind === 'user' ? source.rpcId : undefined
    const origin = typeof rpcId === 'string' ? rt.qiaoRequestOrigin(rpcId) : undefined
    const content = Array.isArray(event.data?.content) ? event.data.content : []
    const im = content.some(block => typeof block?.text === 'string' && block.text.includes(IM_BLOCK))
    const own = rt.chatOwners?.has?.(id) === true && origin !== undefined && originKind(origin) !== 'colleague' && !im
    // Only words someone sent count against the turn: a user message it cannot confirm, another Bot's or a group's
    // (SOURCE_KIND), a schedule's, an IM chat's. The host's own notes put in beside them (where the message came from,
    // the time, the turn's note: qiao-origin, time-context, qiao-*) are no sender (lab acme-group-human 12-11: the
    // 「本条来自：Qiao 客户端」 line made every turn of the user's 'not theirs', so list_bots never named a colleague).
    const sender = source?.kind === 'user' || source?.kind === SOURCE_KIND || source?.kind === 'schedule' || im
    if (!own && !sender) return
    const entry = turns.get(id) ?? { own: false, other: false }
    if (own) entry.own = true
    else entry.other = true
    turns.delete(id)
    turns.set(id, entry)
    if (turns.size > 500) turns.delete(turns.keys().next().value)
  })
  rt.qiaoUserOwnTurn = (sessionId) => {
    const entry = turns.get(sessionId)
    return entry !== undefined && entry.own && !entry.other
  }
  // The same judgement over the messages a step takes in, for what is put together before their events are
  // recorded (the turn's opening note, qiao/turn-guide.js): at least one the user's own client sent, none that
  // someone else sent (an unmarked user message, a Bot's or a group's, a schedule's, an IM chat's); the host's own
  // notes beside them count for neither.
  // 'own', 'other' (someone else's words among them) or 'none' (only the host's notes).
  rt.qiaoUserOwnMessages = (sessionId, messages) => {
    if (rt.chatOwners?.has?.(sessionId) !== true || !Array.isArray(messages)) return 'other'
    let own = false
    for (const message of messages) {
      const source = message?.source
      const content = Array.isArray(message?.content) ? message.content : []
      const im = content.some(block => typeof block?.text === 'string' && block.text.includes(IM_BLOCK))
      const rpcId = source?.kind === 'user' ? source.rpcId : undefined
      const origin = typeof rpcId === 'string' ? rt.qiaoRequestOrigin(rpcId) : undefined
      if (source?.kind === 'user' && origin !== undefined && originKind(origin) !== 'colleague' && !im) { own = true; continue }
      if (source?.kind === 'user' || source?.kind === SOURCE_KIND || source?.kind === 'schedule' || im) return 'other'
    }
    return own ? 'own' : 'none'
  }
  // One incoming message, read only: are these the user's own words (dsh-qiao-desktop lets only those ask to close a
  // window or quit an app)? A Bot's own chat goes by qiaoUserOwnMessages above, and a turn a colleague started there is
  // never; a Bot's group or any other Bot Session never (a colleague may write there). true / false; undefined for a
  // Session that is no Bot's (Agent mode: its messages are not marked here, the caller judges them itself).
  rt.qiaoOwnUserMessage = (sessionId, message) => {
    if (rt.chatOwners?.has?.(sessionId) === true) {
      if (message?.source?.kind !== 'user') return false
      let colleague = true
      try { colleague = rt.qiaoMemberInitiator?.(sessionId) !== undefined } catch { colleague = true }
      return !colleague && rt.qiaoUserOwnMessages(sessionId, [message]) === 'own'
    }
    if (rt.isBotSession?.(sessionId) === true) return false
    return undefined
  }

  ctx.on('agent/pre-step', async (payload, next) => {
    const { signal } = payload
    const decision = await next()
    if (decision.kind === 'reject' || signal?.aborted) return decision
    const messages = decision.messages
    if (!Array.isArray(messages)) return decision
    let last = -1
    let origin
    const notes = []
    messages.forEach((message, index) => {
      const source = message?.source
      if (source?.kind !== 'user' || typeof source.rpcId !== 'string') return
      const marked = origins.take(source.rpcId)
      if (marked === undefined) return
      last = index
      origin = marked
      // Said in the quick box about one file (qiao/quick-work.js): which one.
      const note = rt.qiaoLineNote?.(source.rpcId)
      if (note) notes.push(note)
    })
    // A message from an IM chat carries qiao-im's source block instead of a mark.
    const fromIm = messages.some(message => message?.source?.kind === 'user' && (Array.isArray(message.content) ? message.content : []).some(block => typeof block?.text === 'string' && block.text.includes(IM_BLOCK)))
    if (last >= 0) keepOrigin(payload.agent?.id, originKind(origin))
    else if (fromIm) keepOrigin(payload.agent?.id, 'im')
    if (last < 0) return decision
    // One line per step, after the last marked message, however many came together: where
    // the user is now is where the last of them came from.
    const text = [originLine(origin), ...notes].join('\n')
    const line = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: ORIGIN_KIND, form: 'notice', sections: [{ name: ORIGIN_KIND, text }] },
    })
    return { ...decision, messages: [...messages.slice(0, last + 1), line, ...messages.slice(last + 1)] }
  })
}

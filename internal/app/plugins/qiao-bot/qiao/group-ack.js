// A person's 「收到」 in a group calls no Bot (2026-12-08, user feedback with a screenshot:
// the Main Bot handed a colleague a job in a shared group, the colleague answered 「1」, and
// the Main Bot asked 「你发了个1，是想问什么？」; 「1」 is how Chinese work chats say 收到).
//
// A message from the user or a colleague that is only an acknowledgement (1, 收到, 好的, 嗯,
// ok, 👌, 谢谢, …) and names no one goes into the group's log like any other line, so every
// member reads it in its next turn, but opens no turn of its own. A person in the same chat
// would not answer it either.
//
// The latest Bot line before it decides when it is an answer, not an acknowledgement: a
// question (？ / ? near its end) or numbered choices (「回复1」, 「1. … 2. …」), or a Bot's
// question card open in the group. Then 「1」 picks a choice and 「好的」 says yes, and the
// Bots are called as before.
//
// Who judges (the user, 2026-12-08: the host, not the Bot): the word list below first; a
// short line it does not know (「好嘞收到」, 「行吧」) is read by one quick model call that only
// says whether it needs a reply, and anything it cannot judge is answered as before. An
// acknowledgement gets a 👍 on its bubble from the Bot that spoke last before it (the
// group's admin when none did), so the person sees it was read.

// What an acknowledgement is: the whole message, after spaces, punctuation and emoji
// marks are dropped from its ends.
const ACK = new RegExp('^(?:' + [
  '1+', '１+',
  '收到(?:了|啦|啊|哈|哦|喽)?(?:收到)?', '收',
  '好(?:的|滴|嘞|哒|啊|吧|哦|呀)?', '好好', '好的好的', '行', '行的', '行吧', '可以', '没问题', 'OK了?',
  // 「行吧，就这样」「先这样」：收尾，不用再回（2026-12-08 ack eval）。
  '就这样(?:吧|了)?', '先这样(?:吧|了)?', '那就这样(?:吧)?',
  '嗯+', '恩+', '哦+', '噢+',
  '明白(?:了|啦)?', '了解(?:了|啦)?', '知道(?:了|啦)?', '懂了', '晓得了?',
  '谢谢(?:你|啦)?', '感谢', '多谢', '辛苦(?:了|啦)?', '收到谢谢', '好的谢谢', '收到辛苦了',
  'ok(?:ay)?', 'okk+', 'got it', 'noted', 'thanks?', 'thank you', 'roger', 'will do', 'sure',
].join('|') + ')$', 'iu')
// Ends: spaces, punctuation, and emoji a reply like 「收到👍」 carries.
const EDGES = /^[\s\p{P}\p{S}\p{Extended_Pictographic}‍️]+|[\s\p{P}\p{S}\p{Extended_Pictographic}‍️]+$/gu
// Only emoji: 👍, 👌, 🙏, 🫡, …
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|[‍️\s]|\p{Emoji_Modifier})+$/u

/** Whether `text` is only an acknowledgement. Pure, for tests. */
export function isAck(text) {
  const raw = String(text ?? '').trim()
  if (raw === '' || raw.length > 24 || raw.includes('@') || raw.includes('\n')) return false
  if (EMOJI_ONLY.test(raw)) return true
  const core = raw.replace(EDGES, '').replace(/\s+/g, ' ')
  if (core === '') return false
  // 「收到，谢谢」, 「好的，辛苦了」: each part an acknowledgement.
  if (ACK.test(core)) return true
  const parts = core.split(/\p{P}+/u).map(part => part.trim()).filter(Boolean)
  return parts.length > 1 && parts.every(part => ACK.test(part))
}

// Lab 12-17 ack-private-offer: 「你看这样行不行，要改哪里尽管说；你说可以了，我再保存」 waits for the user with no
// question mark; its 「可以」 was taken for a 收到 and the draft was never saved. A wrongly swallowed go-ahead loses the
// work, a wrongly opened turn costs one short reply. Near the end: an A-not-A question (行不行 好不好, not 时不时)
// and the offers of before. Anywhere in the line, since a draft is often pasted after it: the next step put on the
// user's word (「你说可以了，我再…」「没问题的话我就…」「如果可以，我就…」「等你确认」「确认后」).
const OFFER = /([一-鿿])不\1(?=[\s，,。！!；;、…~～呢吧啊呀]|$)|(?:你|您)来?(?:定|决定|拿主意)|可不可以|需不需要|合不合适|满不满意|尽管说|随时说|需要的话|如需|如果需要|要不要|是否|我可以|可以帮你|告诉我|说一声|确认一下|你看(看)?(行|可以)|吗[。！!～~]?\s*$|let me know|shall i|should i|want me to|if you(?:'d| would) like|would you like/i
const WAIT = /(?:你|您)(?:说|觉得|确认|同意|定|看|回|点头|满意|没问题)[^。！!；;\n]{0,10}我(?:再|就|马上|立刻|这就)|(?:的话|如果[^。！!；;\n]{0,8})[^。！!；;\n]{0,12}我(?:再|就|马上|立刻|这就)|等(?:你|您)[^。！!；;\n]{0,6}(?:确认|回复|回话|定|点头|看|说|同意)|确认后|once you (?:confirm|approve|ok)|if (?:it|this|that) looks (?:good|fine|ok)|if you(?:'re| are) happy|(?:when|once) you(?:'re| are) happy|after you (?:confirm|approve)/i

/** Whether a Bot's line waits for an answer: a question near its end, or numbered choices. Pure, for tests. */
export function asksSomething(text) {
  const value = String(text ?? '').trim()
  if (value === '') return false
  if (/[?？]/.test(value.slice(-80))) return true
  if (/回复?\s*[1１一]|reply\s*1|选\s*[1１一]|[1１][\.、:：)）]\s*\S[\s\S]*[2２][\.、:：)）]\s*\S/i.test(value)) return true
  // An offer without a question mark (「如果需要，我可以把第三节也改了。」「确认后我就发出去。」): 「好的」 to it
  // means go ahead, and the Bot must hear it.
  if (OFFER.test(value.slice(-120))) return true
  if (WAIT.test(value)) return true
  return false
}

/**
 * Whether a person's line in a group is an acknowledgement that calls no one. `log` is
 * the group's log (the line itself may already be in it); `seq` is the line's own seq
 * when it is.
 */
export function ackOnly(text, log = [], seq) {
  if (!isAck(text)) return false
  const before = (log ?? []).filter(line => line != null && line.kind === undefined && (seq === undefined || line.seq < seq))
  const lastBot = before.findLast(line => line.botId !== undefined)
  // No Bot spoke yet: nothing to acknowledge, so it may be a greeting the Bots answer.
  if (lastBot === undefined) return false
  return !asksSomething(lastBot.text)
}

import { ACK_RECORD, SAID_RECORD } from './side-answer.js'
import { defineTool } from '../src/dsh/dsh-tools.js'
import { output } from '../src/host/tools.js'

// The Bot's own way to say 收到 (the user, 2026-12-08: in its own chat the model decides too,
// after the host's word list): a message that needs no reply gets the Bot's 👍 and the turn
// ends with no text. In a group (the user, 2026-12-08: Bots coordinating there) a member puts it
// on the line that called it instead of a 「收到」 line, and goes on with the work it was given.
export const ACK_TOOL = 'ack'
// What the Bot may put on a message (the user, 2026-12-08: let the Bot pick, one icon set;
// design kb design/qiao-group-ack/icons.html). The host's own word-list acks are always like.
// What each one shows, then when it fits (2026-12-08: told only the when, a model took thanks for 🙏
// and answered "there is no heart" when the user asked for one).
export const REACTIONS = {
  like: 'a thumbs-up; 收到, 好的, OK (the usual one)',
  thanks: 'a red heart; thanks, 辛苦了, or whenever a heart is asked for',
  celebrate: 'a party popper; good news, done, a deal closed',
  agree: 'a seal with a check mark; settled, agreed, when nothing is left for you to do',
  fire: 'a flame; great work, impressive',
  smile: 'a smiling face; a joke, something funny',
  bye: 'a waving hand; good night, talk later, that is all for now',
}
const reactionOf = value => (Object.hasOwn(REACTIONS, value) ? value : 'like')
export const ackToolDescription = () => [
  'React to a message instead of writing a line that only says 收到, 好的, OK or thanks.',
  'In your own chat with the user: it goes on the user\'s latest message and ends your turn; use it only when the message needs no answer (an acknowledgement, thanks), never when it asks, decides, corrects or tells you anything to act on, answers your question, or agrees to your offer; write nothing else.',
  'In a group: it goes on the message that called you (the user\'s or another Bot\'s); if that message gives you work, do the work after it and post the result as usual, without a separate 收到 line; if it gives you nothing to do, write nothing more.',
].join(' ')

// A short line the word list does not know goes to the model; longer ones are no ack.
export const ACK_JUDGE_MAX = 12
const JUDGE_MS = 4_000
// The 👍 comes a moment after the message, like a person who read it (user, 2026-12-08: a word
// list hit answered at once looks unnatural). Time spent judging counts toward it.
const ACK_DELAY_MS = [900, 1_500]
const ACKS_KEPT = 200

export const judgeSystem = () => [
  'You read one short message a person wrote in a group chat where AI Bots work for them, and the Bot line before it.',
  'Decide whether the message only acknowledges what was said, such as 收到, OK, got it, 好嘞, 行吧, thanks, and needs no reply, or whether it says, asks or decides something a Bot should answer.',
  'Reply with one JSON object and nothing else: {"ack": true} or {"ack": false}. When unsure, {"ack": false}.',
].join('\n')
export const judgeRequest = (lastBot, text) => `The Bot line before it (${lastBot?.who ?? 'a Bot'}): ${String(lastBot?.text ?? '').slice(-400)}\n\nThe message: ${text}`

export function install(rt) {
  const { ctx } = rt
  // A person's post that is a candidate at all: text only, no card, not a Bot's.
  const candidate = post => post?.botId === undefined && !post?.kickoff && !post?.card && !post?.event && !post?.schedule
    && !((post.images?.length ?? 0) > 0 || (post.files?.length ?? 0) > 0 || (post.references?.length ?? 0) > 0)
  // The Bot line before a person's post, and whether that context wants an answer.
  const contextOf = (room, text) => {
    const log = room?.log ?? []
    const own = log.findLast(line => line?.kind === undefined && line?.botId === undefined && line?.text === text)
    const before = log.filter(line => line != null && line.kind === undefined && (own === undefined || line.seq < own.seq))
    const lastBot = before.findLast(line => line.botId !== undefined)
    const cardOpen = Object.values(rt.state?.questions ?? {}).some(question => question?.roomId === room?.id)
    return { lastBot, own, open: lastBot === undefined || cardOpen || asksSomething(lastBot.text) }
  }

  // group_relay, before it picks the speakers: each person's post gets `qiaoAck` (true: it
  // only acknowledges). The word list first; a short unknown line is asked of the model.
  // The model calls run side by side, each bounded by JUDGE_MS and by `signal` (the relay's).
  rt.qiaoAckJudge = async (room, posts = [], signal) => {
    const asks = []
    for (const post of posts) {
      if (post.qiaoAck !== undefined || !candidate(post)) continue
      const text = String(post.text ?? '').trim()
      const { lastBot, open } = contextOf(room, post.text)
      if (open || text === '' || text.includes('@') || text.includes('\n')) {
        post.qiaoAck = false
        continue
      }
      if (isAck(text)) {
        post.qiaoAck = true
        continue
      }
      if ([...text].length > ACK_JUDGE_MAX || typeof rt.botShot !== 'function') {
        post.qiaoAck = false
        continue
      }
      const keeper = rt.botOf(lastBot.botId) ?? room.members?.map(id => rt.botOf(id)).find(Boolean)
      const bound = signal ? AbortSignal.any([signal, AbortSignal.timeout(JUDGE_MS)]) : AbortSignal.timeout(JUDGE_MS)
      const started = Date.now()
      asks.push((async () => {
        try {
          const reply = await rt.botShot(keeper, judgeSystem(), judgeRequest(lastBot, text), { sessionId: room.id, kind: 'ack' }, [256, 1024], { signal: bound })
          post.qiaoAck = /"ack"\s*:\s*true/.test(String(reply ?? ''))
          post.qiaoAckSpent = Date.now() - started
        } catch (error) {
          rt.warn?.('ds-bot: judging whether "%s" needs a reply failed: %s', text.slice(0, 40), error?.message ?? error)
          post.qiaoAck = false
        }
      })())
    }
    await Promise.all(asks)
  }

  // A 👍 on an acknowledgement's bubble: from the Bot that spoke last before it, else the
  // admin. Kept by the message's request id, which the chat items carry (room-chat.js).
  rt.qiaoAckNote = (room, post) => {
    const rpcId = post?.rpcId
    if (room === undefined || typeof rpcId !== 'string' || rpcId === '') return
    const { lastBot } = contextOf(room, post.text)
    const admin = room.members?.find(id => rt.isAdminOf?.(room, id))
    const botId = (lastBot !== undefined && rt.botOf(lastBot.botId) !== undefined ? lastBot.botId : undefined) ?? admin ?? room.members?.[0]
    if (botId === undefined) return
    const kept = Object.entries(room.qiaoAcks ?? {}).filter(([id]) => id !== rpcId).slice(-(ACKS_KEPT - 1))
    const [least, most] = rt.config?.qiaoAckDelayMs ?? ACK_DELAY_MS
    const wait = Math.max(0, least + Math.random() * (most - least) - (post.qiaoAckSpent ?? 0))
    const at = Date.now() + wait
    room.qiaoAcks = Object.fromEntries([...kept, [rpcId, { botId, at }]])
    // An open chat already has the message's item: the 👍 goes to it as a patch (by `rid`), a moment later.
    const timer = setTimeout(() => rt.qiaoPublishRoom?.(room.id, { ack: { rid: rpcId, botId, at } }), wait)
    timer.unref?.()
  }
  // A Bot's own chat (the user, 2026-12-08: every Bot chat, not only groups). channel.js 'send'
  // asks this before the message goes to the Bot: an acknowledgement right after the Bot's
  // answer, while it is not at work and asks nothing, is written into the chat as the user's
  // words with the Bot's 👍 (shown a moment later, like a person who read it) and starts no
  // turn. Only the word list here: a model call would hold up every short message the user
  // sends a Bot, and a real request (「查下天气」) is short too.
  const chatAcked = new Set()
  rt.qiaoChatAck = async ({ sessionId, text, requestId } = {}) => {
    if (rt.config?.chatAck === false || rt.readOnly?.() !== undefined || typeof sessionId !== 'string') return false
    // The same message sent again (the phone retries with its request id): written once, even
    // when the Bot started work or a card opened in between, or two retries run at once.
    if (typeof requestId === 'string' && chatAcked.has(requestId)) return true
    const botId = rt.chatOwners?.get(sessionId)
    if (botId === undefined || rt.botOf(botId) === undefined) return false
    if (rt.live?.get(sessionId)?.turn !== undefined || rt.hasSubagents?.(sessionId) === true) return false
    if (rt.state?.questions?.[sessionId] !== undefined || rt.state?.views?.[sessionId] !== undefined) return false
    if (!isAck(text) || typeof rt.partLines !== 'function') return false
    // The latest line of the chat: the Bot's answer, which must ask nothing, to a message of
    // the user's. A turn another Bot opened in this chat (work it handed over, hidden from
    // the user) also ends in an answer: then the user's 「好的」 may be for an earlier question.
    let last
    let asked
    try {
      for await (const line of rt.partLines(sessionId, AbortSignal.timeout(3_000), { pages: 1 })) {
        if (line.who === 'you') {
          last ??= line
          continue
        }
        asked = line
        break
      }
    } catch {
      return false
    }
    if (last === undefined || asked?.who !== 'user' || asksSomething(String(last.text).replace(/^You: /, ''))) return false
    const [least, most] = rt.config?.qiaoAckDelayMs ?? ACK_DELAY_MS
    const at = Date.now() + least + Math.random() * (most - least)
    if (typeof requestId === 'string') {
      chatAcked.add(requestId)
      if (chatAcked.size > ACKS_KEPT) chatAcked.delete(chatAcked.values().next().value)
    }
    try {
      const agent = await rt.resolveAgent(sessionId)
      rt.qiaoAppendRecord(agent.session, SAID_RECORD, { text: String(text).trim(), ack: { botId, at }, ...(typeof requestId === 'string' ? { rid: requestId } : {}) })
    } catch (error) {
      rt.warn?.('ds-bot: the acknowledgement for %s was not written: %s', sessionId, error?.message ?? error)
      if (typeof requestId === 'string') chatAcked.delete(requestId)
      return false
    }
    return true
  }

  rt.qiaoIsAck = isAck
  // memory.js: a user line that only acknowledges what the Bot said before it, which asked
  // nothing, holds nothing to keep. 「好的」 to an offer (「以后用英文回你，可以吗？」) is kept.
  rt.qiaoAckOnlyAfter = (text, before) => isAck(text) && !asksSomething(before)

  ctx.tools.register(defineTool({
    name: ACK_TOOL,
    description: ackToolDescription(),
    parameters: {
      reaction: { type: 'string', enum: Object.keys(REACTIONS), description: `Which icon to put on the message. They are Qiao's own icons, not emoji: pick by what each shows. ${Object.entries(REACTIONS).map(([key, what]) => `${key}: ${what}`).join('. ')}. Leave it out for like.` },
    },
    output,
    async execute(args, exec) {
      const sessionId = exec.agent?.id
      // A member's seat in a group: on the line that called it, and the turn goes on.
      const seat = rt.groupOwners?.get(sessionId)
      if (seat?.roomId !== undefined) return seatAck(seat, args)
      const botId = rt.chatOwners?.get(sessionId)
      if (botId === undefined) return 'This works only in your own chat with the user or in a group. Reply instead.'
      // A turn another Bot opened in this chat (work it handed over, hidden from the user)
      // waits for an answer: no 👍 there.
      const turn = rt.live?.get(sessionId)?.turn
      if (turn !== undefined && (rt.state?.exchangeTurns?.[sessionId] ?? []).includes(turn)) return 'This turn is not the user\'s: reply instead.'
      // This turn, read back to its start: the message that opened it must be the user's (not
      // a schedule, a report or a request), the 👍 goes on the user's latest message in it, and
      // work already done in it (a tool call other than this) means the turn is not over.
      let of
      let opener
      let worked = false
      try {
        for await (const event of rt.eventsBackwards(sessionId, AbortSignal.timeout(3_000), 4)) {
          if (event?.type === 'turn/start') break
          if (event?.type === 'tool/call' && event.data?.name !== ACK_TOOL) worked = true
          if (event?.type === 'user/message') {
            opener = event
            if (event.data?.source?.kind === 'user') of ??= event.seq
          }
        }
      } catch {}
      // A turn opened by what the user asked while the Bot worked (qiao/side-answer.js AFTER): on the user's latest message.
      const handed = opener?.data?.source?.note === 'side-after' && opener.data.source.byHost === true
      if (handed && of === undefined) {
        try {
          for await (const event of rt.eventsBackwards(sessionId, AbortSignal.timeout(3_000), 8)) {
            if (event?.type === 'user/message' && event.data?.source?.kind === 'user') { of = event.seq; break }
          }
        } catch {}
      }
      if (of === undefined || (opener?.data?.source?.kind !== 'user' && !handed)) return 'The user did not write this turn\'s message: reply instead.'
      try {
        const agent = exec.agent ?? await rt.resolveAgent(sessionId)
        rt.qiaoAppendRecord(agent.session, ACK_RECORD, { botId, of, at: Date.now(), kind: reactionOf(args?.reaction) })
      } catch (error) {
        return `It could not be put on: ${error?.message ?? error}. Reply in one short line instead.`
      }
      // Said while the Bot was at work on something (a 「好的」 it read mid-task): the 👍 shows,
      // and the work goes on.
      if (worked) return 'Done: your 👍 is on the user\'s message. Go on with the work you were doing.'
      exec.concludeTurn?.()
      return 'Done: your 👍 is on the user\'s message. Write nothing more this turn.'
    },
  }))

  // A member reacts in the round it was called in: the reaction is one of the round's replies
  // (kind ack, on the caller: the Bot whose post called it, else the user), which the page puts
  // on that line; the slot counts as acknowledged, not as silent.
  function seatAck(seat, args) {
    // The member's speaking slot, in whichever of the group's rounds it is.
    let round
    let slot
    for (const entry of rt.roomProgress?.values?.() ?? []) {
      if (entry.roomId !== seat.roomId) continue
      const found = entry.slots?.find(other => other.id === seat.botId && other.status === 'speaking')
      if (found !== undefined) {
        round = entry
        slot = found
        break
      }
    }
    const member = rt.botOf(seat.botId)
    if (round === undefined || slot === undefined || member === undefined) return 'Nothing called you in this group just now. Post as usual instead.'
    // Only on a line that called it: a Bot's post (by), or the user's own message (byUser). A
    // callback (work it asked for is done), a late result or a task row is no line to react to:
    // it is the member's cue to answer.
    if (slot.by === undefined && slot.byUser !== true) return 'Nothing to react to here: this is your cue to answer as usual.'
    const caller = slot.by !== undefined ? rt.botOf(slot.by) : undefined
    if (slot.by !== undefined && caller === undefined) return 'The member that called you is gone. Post as usual instead.'
    if (slot.acked) return 'You reacted already. Go on, or end your turn.'
    slot.acked = true
    const kind = reactionOf(args?.reaction)
    round.replies.push({ kind: 'ack', botId: member.id, name: member.name, color: member.color, on: caller ? { botId: caller.id } : { user: true }, ...(kind !== 'like' ? { reaction: kind } : {}), time: Date.now() })
    return `Done: your reaction is on ${caller ? `${caller.name}'s` : 'the user\'s'} message. If it gave you work, do it now and post the result, without a separate 收到 line; if not, end your turn without writing anything.`
  }

  rt.qiaoAckOf = (roomId, rpcId) => (typeof rpcId === 'string' ? rt.roomOf?.(roomId)?.qiaoAcks?.[rpcId] : undefined)

  // groups.js openingCall: a person's post (no botId) that only acknowledges calls no one.
  // `qiaoAck` when qiaoAckJudge read it; else the word list (a line mid-round).
  rt.qiaoAckOnly = (room, opener) => {
    if (opener?.qiaoAck !== undefined) return opener.qiaoAck === true
    if (opener?.botId !== undefined || opener?.kickoff || opener?.card) return false
    if ((opener.images?.length ?? 0) > 0 || (opener.files?.length ?? 0) > 0 || (opener.references?.length ?? 0) > 0) return false
    // A Bot's question card open in this group: 「1」 or 「好的」 typed in the composer answers it.
    if (Object.values(rt.state?.questions ?? {}).some(question => question?.roomId === room?.id)) return false
    const log = room?.log ?? []
    // The line is in the log already (appendRoom runs first): judge it against what came before.
    const own = log.findLast(line => line?.kind === undefined && line?.botId === undefined && line?.text === opener.text)
    return ackOnly(opener.text, log, own?.seq)
  }
}

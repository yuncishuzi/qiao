// Delivery: how one Bot, the user, or Qiao itself puts a message into a Bot Session.
import { randomUUID } from 'node:crypto'
import { createUserMessage } from '../dsh/dsh-llm.js'
import { HISTORY_TIMEOUT_MS, HOST_SENDER, LONG_HEAD, MESSAGE_INLINE_MAX, READ_LINE_MAX, SOURCE_KIND, TEXT_KEPT, TEXT_SHOW_MAX, USER_SENDER } from './constants.js'
import { headOf, textOf } from './text.js'

export function install(rt) {
  const { ctx, state } = rt

  const resolveAgent = async (sessionId) => {
    const resolved = await ctx.sessionController.resolveAgent(sessionId)
    if ('error' in resolved) throw Object.assign(new Error(resolved.error?.message ?? 'Session unavailable'), { code: resolved.error?.code })
    rt.hideBotUnusedTools(resolved.agent)
    return resolved.agent
  }

  const headerFor = (role, fromName, roomName, audience, note = 'new message', deferred = false, { resumed = false, retried = false, resent = false, asker, answered = '' } = {}) => {
    // What came back for work another Bot gave this one says where its answer goes.
    const goesOn = asker === undefined ? '' : ` · for the work ${asker} asked you for; your answer goes to ${asker} once everything you handed on is back`
    if (deferred && role === 'reply') return `[Reply from ${fromName}${answered} · you read it during your last task; go on with the work it is for now${goesOn}]`
    if (deferred && role === 'report') return `[Group chat "${roomName}" · replies to your post · you read them during your last task; go on with the work they are for now${goesOn}]`
    if (deferred && role !== 'room') return `[Message from ${fromName} · you read it during your last task; answer it now]`
    if (retried && note === 'your background work finished') return role === 'room' ? `[Group chat "${roomName}" · your background work finished]` : `[Your background work for ${fromName} finished]`
    if (retried && role !== 'room') return note === 'your last reply was cut off' ? '[Your last reply was cut off at the output limit]' : '[Your last reply wrote a tool call as text, so nothing ran]'
    if (resumed && role === 'resume') return '[Qiao restarted while you were working]'
    if (resumed && role !== 'room') return `[Message from ${fromName} · Qiao restarted while you were working on it]`
    if (resent && role === 'reply') return `[Reply from ${fromName}${answered} · Qiao restarted before it could reach you${goesOn}]`
    if (resent && role !== 'room') return `[Message from ${fromName} · Qiao restarted before it could reach you]`
    // Qiao: work handed to a computer that never connected (qiao/remote-work.js, §32.11.3).
    if (role === 'reply' && note === 'undelivered') return `[Not delivered to ${fromName}${goesOn}]`
    // Qiao: nothing is at work on a request any more (qiao/rows.js, Bot spec §39.4).
    if (role === 'reply' && note === 'idle-task') return '[Qiao · nothing is at work on this request any more]'
    // Qiao: the task sheet (qiao/task-sheet.js, Bot spec §39.5–§39.7).
    if (role === 'reply' && note === 'held-call') return '[Qiao · a hand-off between members waits for your decision]'
    if (role === 'reply' && note === 'rows-back') return '[Qiao · results of the work you handed out]'
    if (role === 'reply' && note === 'user-said') return '[Qiao · the user said more on this request]'
    if (role === 'reply') return `[Reply from ${fromName}${answered}${goesOn}]`
    if (role === 'stopped') return `[Stopped by ${fromName}]`
    if (role === 'room') return `[Group chat "${roomName}" · ${note}]`
    if (role === 'report') return `[Group chat "${roomName}" · replies to your post${goesOn}]`
    if (role === 'progress') {
      // Qiao: work handed out waits for the user's answer on a card (qiao/waits-user.js).
      if (note === 'waits-user') return '[Qiao · work you handed out waits for the user]'
      // Qiao: files that did not go with work handed to another computer (qiao/remote-work.js).
      if (note === 'remote-files') return '[Qiao · work you handed to another computer]'
      // Qiao: what the user gave the Bot to do while it worked, handed over once that work is done (qiao/side-answer.js).
      if (note === 'side-after') return '[Qiao · what the user asked while you were working]'
      if (note === 'done') return `[Group chat "${roomName}" · done with the work you posted]`
      // Qiao (qiao/group-work.js): the other ways posted work comes to a stop.
      if (note === 'done-read') return `[Group chat "${roomName}" · done with the work you posted; the user read it there]`
      if (note === 'waiting') return `[Group chat "${roomName}" · the work you posted waits for the user]`
      if (note === 'stalled') return `[Group chat "${roomName}" · the work you posted stopped on a hand-off nobody got]`
      if (note === 'interrupted') return `[Group chat "${roomName}" · the work you posted stopped when Qiao restarted]`
      return `[Group chat "${roomName}" · still at the work you posted]`
    }
    if (role === 'kickoff') return '[Bot team setup]'
    // The editor can be the user or a Bot (its own tool call, or a Main Bot's):
    // the header stays neutral about who changed the profile.
    if (role === 'update') return '[Your profile was updated — follow the latest version]'
    if (role === 'secret') return '[Secret card]'
    if (audience === 'user') return `[Message from ${fromName} · the user sees your reply here]`
    return `[Message from ${fromName}]`
  }

  // Roles recorded as team exchanges.
  const EXCHANGE_ROLES = new Set(['request', 'reply', 'stopped'])

  // `sessionId` defaults to the recipient's own chat; group turns name its group Session.
  // `deferred`: a request the Bot already read mid-turn, handed back to answer in a
  // turn of its own; its exchange was recorded when it first arrived. `resumed` and
  // `retried` carry on a turn that a restart cut off or that wrote its tool call as
  // text (resume.js, turns.js); their exchange is recorded already too. `resent` is
  // a message a shutdown cancelled; its first send may not have been recorded.
  // `askedBy` is the member whose @mention called a
  // group turn (groups.js). `fromRoomId`: the group whose Session the sender wrote
  // from; the reply goes back to that Session (turns.js). `files` go along as file
  // blocks, which DSH turns into a read-only path the recipient's tools can read.
  // `length`: the whole message's length when it went as a file (attachLong). `work`:
  // the work (handoffs.js) a result that came back goes on with. `merged`: a request
  // that takes in an earlier one its recipient had not read, under that one's exchange.
  // Qiao: `byHost`: a note of Qiao's own (no Bot sent it). The model reads it from "Qiao" as
  // before; the source says so, and the page does not show it as a message (parts.js displayItems).
  async function deliver({ fromId, toId, sessionId, text, role, replyTo, roomId, audience, note, exchangeId = randomUUID(), steer = false, deferred = false, resumed = false, retried = false, resent = false, merged = false, askedBy, fromRoomId, files = [], length, work, remoteLabel, byHost = false, taskUpdate = false, follow = false, greeting = false, qiaoOwner = false, qiaoAnswer = false, beforeSend }) {
    const from = rt.botOf(fromId)
    const to = rt.botOf(toId)
    if (to === undefined) throw new Error(`Unknown Bot ${toId}`)
    // Qiao: a Bot on the user's other computer (qiao/remote-work.js).
    const remoteFrom = from === undefined ? (byHost && remoteLabel === undefined ? HOST_SENDER : remoteLabel) ?? state.works?.[exchangeId]?.remote?.label : undefined
    const fromName = from?.name ?? remoteFrom ?? USER_SENDER
    const room = rt.roomOf(roomId)
    const asker = work === undefined ? undefined : rt.botOf(state.works?.[work]?.from)?.name
    // Session events reject `undefined` members, so optional fields are omitted instead.
    const source = {
      kind: SOURCE_KIND,
      form: 'relay',
      role,
      exchangeId,
      senderName: fromName,
      ...(work ? { work } : {}),
      ...(taskUpdate ? { taskUpdate: true } : {}),
      ...(fromId ? { senderSessionId: fromId } : {}),
      ...(byHost && from === undefined ? { byHost: true } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(roomId ? { roomId } : {}),
      ...(audience === 'user' ? { audience } : {}),
      ...(deferred ? { deferred: true } : {}),
      ...(resumed ? { resumed: true } : {}),
      ...(retried ? { retried: true } : {}),
      ...(askedBy ? { askedBy } : {}),
      // Qiao: a group call or a Bot's request the user set off (groups.js callIn `owner`, tools.js message_bot;
      // qiao/local-agents.js).
      ...((role === 'room' || role === 'request') && qiaoOwner === true ? { qiaoOwner: true } : {}),
      // Qiao: the asked Bot's own answer, not a note on the request someone else wrote (drop-queued.js's withdrawal).
      ...(role === 'reply' && qiaoAnswer === true ? { qiaoAnswer: true } : {}),
      ...(fromRoomId ? { senderRoomId: fromRoomId } : {}),
      // Qiao: which note on posted work this is (qiao/group-work.js, qiao/turn-guide.js).
      ...(role === 'progress' && note ? { note } : {}),
      // Qiao: it carries on something the user asked (qiao-im sends it where they asked it, not as Qiao's own news).
      ...(follow ? { follow: true } : {}),
      // Qiao: a kickoff that brings no work (roster.js; qiao/tool-scope.js holds its tools to greeting).
      ...(role === 'kickoff' && greeting ? { greeting: true } : {}),
    }
    const targetSessionId = sessionId ?? rt.chatOf(toId)
    await rt.ensureCapabilities(targetSessionId)
    const agent = await resolveAgent(targetSessionId)
    // A steered message cuts into a running turn at its next step; a follow-up
    // queues for the next turn (see turns.js for how each is routed).
    const message = createUserMessage({
      content: [
        { type: 'text', text: `${taskUpdate ? `[Task update from ${fromName} · continue the same task with this change]` : headerFor(role, fromName, room?.name, audience, note, deferred, { resumed, retried, resent, asker, answered: role === 'reply' ? rt.qiaoAnswered?.(replyTo, work) ?? '' : '' })}\n${text}` },
        ...files.map(attachment => ({ type: 'file', attachment })),
      ],
      source,
    })
    beforeSend?.()
    if (steer) agent.steer(message)
    else agent.followup(message)
    await ctx.sessions.flush(agent.session)
    // Qiao: what a Bot on another computer sent is recorded by qiao/remote-work.js.
    if (!taskUpdate && EXCHANGE_ROLES.has(role) && !deferred && !resumed && !retried && remoteFrom === undefined) {
      // Recorded once the message is in the Session: an earlier record would show
      // a failed delivery as delivered. The whole text is in its file, or in the
      // Session it goes to; exchangeText reads it back there. Resends keep any
      // existing record; only a merged request replaces it with its added text.
      const kept = headOf(text, TEXT_KEPT)
      const whole = length !== undefined ? { length, files } : kept.length < text.length ? { length: text.length, sessionId: targetSessionId } : {}
      const entry = { id: exchangeId, from: fromId, to: toId, text: kept, ...whole, role, time: Date.now(), ...(replyTo ? { replyTo } : {}), ...(audience === 'user' ? { audience } : {}) }
      const earlier = state.exchanges.findIndex(other => other.id === exchangeId)
      if (earlier === -1) state.exchanges.push(entry)
      else if (merged) state.exchanges[earlier] = entry
      void rt.save().catch(() => {})
    }
    return exchangeId
  }

  // A message between Bots, whole, from the Session it was delivered to: the message
  // there is its header line, then the text. `whole` is false when only the start could
  // be read (the Session is gone, or the message is past what the dialog shows).
  async function exchangeText(entry) {
    if (entry.length === undefined) return { text: entry.text, whole: true }
    if (entry.files?.length > 0) return await fileText(entry.files[0]) ?? { text: entry.text, whole: false }
    try {
      for await (const event of rt.eventsBackwards(entry.sessionId ?? rt.chatOf(entry.to), AbortSignal.timeout(HISTORY_TIMEOUT_MS))) {
        if (event.type !== 'user/message' || (event.data?.source?.exchangeId !== entry.id || event.data.source.taskUpdate)) continue
        const delivered = textOf(event.data.content)
        const text = delivered.slice(delivered.indexOf('\n') + 1)
        return { text: headOf(text, TEXT_SHOW_MAX), whole: text.length <= TEXT_SHOW_MAX }
      }
    } catch (error) {
      rt.warn('ds-bot: message %s not read back: %s', entry.id, error)
    }
    return { text: entry.text, whole: false }
  }

  // A message a Bot sends past MESSAGE_INLINE_MAX goes as a DSH file: it is stored once,
  // not in every Session it reaches, and the model reads it with its file tools when it
  // needs it. Undefined when this DSH cannot store files.
  async function attachLong(text, name) {
    if (text.length <= MESSAGE_INLINE_MAX) return { text, files: [] }
    try {
      const file = await ctx.get?.('attachments')?.saveFile({ data: new TextEncoder().encode(text), name })
      if (file === undefined) return undefined
      // The file stays verbatim, so a line past what the read tool shows needs another way.
      const wide = text.split('\n').some(line => line.length > READ_LINE_MAX)
      const note = `[A long message: ${text.length} characters. Its start is below; all of it is in the attached file. Read the file before you act on it.${wide ? ` Some lines are longer than the ${READ_LINE_MAX} characters the read tool shows of a line; read those with a shell command.` : ''}]`
      return { text: `${note}\n${headOf(text, LONG_HEAD)}…`, files: [file], length: text.length }
    } catch (error) {
      rt.warn('ds-bot: long message not stored as a file: %s', error)
      return undefined
    }
  }

  // The text of a stored file, up to what the dialogs show.
  async function fileText(file) {
    const attachments = ctx.get?.('attachments')
    if (attachments === undefined) return undefined
    const decoder = new TextDecoder()
    let text = ''
    try {
      for await (const chunk of attachments.readFileStream(file, AbortSignal.timeout(HISTORY_TIMEOUT_MS))) {
        text += decoder.decode(chunk, { stream: true })
        if (text.length > TEXT_SHOW_MAX) return { text: headOf(text, TEXT_SHOW_MAX), whole: false }
      }
    } catch (error) {
      rt.warn('ds-bot: file %s not read: %s', file?.name, error)
      return undefined
    }
    text += decoder.decode()
    return { text, whole: true }
  }

  Object.assign(rt, { resolveAgent, deliver, exchangeText, attachLong, fileText })
}

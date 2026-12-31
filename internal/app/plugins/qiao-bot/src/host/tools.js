// Team tools: the roster, bot-to-bot messages, group chat settings and posts, and the
// question and view cards. Group rounds and reading chats are in groups.js.
import { randomUUID } from 'node:crypto'
import { defineTool } from '../dsh/dsh-tools.js'
import { readAvatar } from './avatar.js'
import { COLORS, EXTRA_COLORS, MESSAGE_INLINE_MAX, ROOM_MODES, SOURCE_KIND } from './constants.js'
import { isGlobalCapability, validateCapabilityName } from './capabilities.js'
import { within } from './folders.js'
import { absoluteLinks } from './links.js'
import { NAME_MAX } from './requests.js'
import { unquote } from './text.js'
import { mentionSpans } from '../shared/mentions.js'
import { composeParts, limitOf } from '../../qiao/dispatch.js'
import { checkShownView, showViewDescription, showViewParameters } from '../../vendor/deep-view/core/index.js'
import { toolNames } from '../dsh/tool-names.js'

export const output = { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] }
export const GROUP_REF = { type: 'string', required: true, description: 'Exact group chat name from list_bots' }
const BLOCKING_QUESTION_TOOL = 'ask_user_question'
// Qiao (Bot spec §39.5, qiao/dispatch.js): what a hand-off carries for the task sheet. In the
// tool list always (it is part of the cached prompt prefix); the host says when one is missing.
const DONE_WHEN_PARAM = { type: 'string', description: 'For work (not a question): what it hands back that counts as done, e.g. "the cause, with the log lines that show it" or "the commit id, with the tests passing". Qiao says when it is missing.' }
const LIMIT_PARAM = { type: 'integer', description: 'Minutes this part may run before it hands back what it has: by default 15 for looking into something, 30 for making something' }
const GOAL_PARAM = { type: 'string', description: 'On the first hand-off of a request: in a sentence or two, what the user is to get in the end' }
const TASK_PARAM = { type: 'string', description: 'When the turn note lists your tasks: the id of the one this is for (to go on with it, or to continue a closed one), or "new"' }
const TELL_USER_PARAM = { type: 'string', description: 'Once results of the request are back: a sentence or two for the user, shown at once in the chat where they asked: what you know now, and whom you hand what next' }
export const QIAO_DISPATCH_PARAMS = { done_when: DONE_WHEN_PARAM, limit_min: LIMIT_PARAM, goal: GOAL_PARAM, task: TASK_PARAM, tell_user: TELL_USER_PARAM }
// Qiao carries no goal across conversation parts, so Bot Sessions do not run DSH goals.
const GOAL_TOOLS = ['create_goal', 'update_goal', 'get_goal']
const HIDDEN_TOOLS = [BLOCKING_QUESTION_TOOL, ...GOAL_TOOLS]
const GOAL_REFUSAL = 'Qiao does not run goals. Ask the Bot in a message instead.'
const MODE_PARAM = {
  type: 'string',
  enum: ROOM_MODES,
  description: '"everyone": every member answers a plain message in turn, admin first. "admin" (the default): a plain message goes to the admin, who calls others with @Name. @mentions always choose who answers.',
}
const WORK_DIR_PARAM = { type: 'string', description: 'Full path of the folder to work in, where commands and file tools start. Only when the user asks for it' }
const AVATAR_PARAM = {
  type: 'string',
  description: 'Profile picture: a local image path (a relative path starts in your working folder) or a data URL. PNG, JPEG, WebP, or GIF; square, 256x256 recommended, up to 120 KB. Images are not resized.',
}
const WORKING_DIRECTORY_TOOL = 'working_directory'

/**
 * Why message_bot's update_task was not sent, by what the host knows of the task (§20.3 H9: one sentence covered
 * three cases, and the model could not tell which). Pure.
 */
export function updateRefusal(work, { id, sender, target }) {
  if (work === undefined) return `Not sent: task ${id} is over — ${target.name} already handed it back (or no task has that ID). If more is needed, send it as a new message_bot without update_task.`
  if (work.from !== sender.id || work.to !== target.id) return `Not sent: task ${id} is not one you handed to ${target.name}; update_task changes only your own running task in that Bot's chat.`
  return `Not sent: task ${id} is not running in ${target.name}'s chat right now (it has not started yet), and an update reaches only a running task. Send it again once it runs, or as a new message_bot without update_task.`
}

export function install(rt) {
  const { ctx, state } = rt

  const callerBot = (exec) => rt.botOf(rt.selfOf(exec.agent?.id))
  const callerRoom = (exec) => {
    const roomId = rt.groupOwners.get(exec.agent?.id)?.roomId
    return roomId ? { fromRoomId: roomId } : {}
  }

  const colleaguesLine = (room) => {
    const people = rt.qiaoRoomPeople?.(room.id) ?? []
    if (people.length === 0) return []
    return [`also in it, the user's colleagues it is shared with (people, not Bots; "@Name" in the group names them there): ${people.map(person => `${person.name}${person.role === 'viewer' ? ' (reads only)' : ''}`).join(', ')}`]
  }
  // `colleaguesIn`: in a group's seat, or a turn a colleague started, only that group's colleagues
  // are named: a colleague of group X never reads who group Y is shared with. The user's own chat
  // names them all.
  const roomLine = (room, self, colleaguesIn) => {
    const members = room.members.map(rt.botOf).filter(Boolean)
      .map(bot => `${bot.name}${bot.id === room.admin ? ' (admin)' : ''}${bot.id === self ? ' (you)' : ''}`)
    const parts = [
      `members: ${members.join(', ')}`,
      room.mode === 'admin' && room.admin ? 'plain messages go to the admin first' : 'every member replies in turn',
      // Qiao (§31, rule packs §19 2a): the colleagues it is shared with are in it too.
      ...(colleaguesIn === undefined || colleaguesIn === room.id ? colleaguesLine(room) : []),
      room.notice ? `notice: ${room.notice.split('\n')[0].slice(0, 100)}` : '',
      room.workDir ? `members work in ${room.workDir} here` : '',
      room.permission ? `members work with the ${room.permission} permissions here` : '',
    ].filter(Boolean)
    return `- "${room.name}" — ${parts.join('; ')}`
  }
  // Whose colleagues list_bots may name: all of them (undefined) only in a turn of the user's own
  // in a Bot's chat (qiao/message-origin.js qiaoUserOwnTurn: every message in it sent by the user's
  // client); in any other turn (a group's seat, a seat's question passed into the chat, a schedule,
  // one the host opened) only those of the group it is about, and none without one (rule packs
  // §19 2a: a colleague of group X never reads who group Y is shared with).
  const colleagueScope = (exec) => {
    const sessionId = exec.agent?.session?.id ?? exec.agent?.id
    if (sessionId === undefined) return ''
    if (rt.qiaoUserOwnTurn?.(sessionId) === true) return undefined
    return rt.qiaoMemberInitiator?.(sessionId)?.roomId ?? rt.groupOwners?.get(sessionId)?.roomId ?? ''
  }
  // Main Bots see every group; other Bots see the groups they are in.
  const visibleRooms = self => Object.values(state.rooms).filter(room => rt.isMain(self) || room.members.includes(self))

  ctx.tools.register(defineTool({
    name: 'list_bots',
    description: 'List every Bot on the user\'s team with its role, what it does and what it is doing right now, and the group chats you can see.',
    parameters: {},
    output,
    async execute(_args, exec) {
      await rt.load()
      sawRoster(exec)
      const self = rt.selfOf(exec.agent?.id)
      const scope = colleagueScope(exec)
      const lines = Object.values(state.bots).map(bot => {
        // A private Bot is only named to the others: not what it does, where, or what now.
        if (bot.private === true && bot.id !== self) return `- ${bot.name} (${[bot.role, 'private Bot, closed to other Bots'].filter(Boolean).join(', ')})`
        const model = bot.appliedModel ?? bot.model
        const tags = [bot.role, model ? `model ${model}` : '', bot.workDir ? `works in ${bot.workDir}` : '', rt.isMain(bot.id) ? 'Main Bot' : '', bot.private === true ? 'private' : '', bot.id === self ? 'you' : ''].filter(Boolean).join(', ')
        const job = bot.instructions ? ` — ${bot.instructions.split('\n')[0].slice(0, 120)}` : ''
        const now = bot.id === self ? '' : `\n  now: ${rt.statusOf(bot.id)}`
        return `- ${bot.name}${tags ? ` (${tags})` : ''}${job}${now}`
      })
      if (lines.length === 0) return 'No Bots yet.'
      const rooms = visibleRooms(self)
      return [
        'Bots:',
        ...lines,
        '',
        rooms.length === 0 ? 'Group chats: none you can see.' : 'Group chats:',
        ...rooms.map(room => roomLine(room, self, scope)),
      ].join('\n')
    },
  }))

  // Sessions a Bot is running in right now: its own chat plus each group Session
  // with a live turn. An idle Bot reports just its own chat.
  const activeSessions = (botId) => {
    const running = [...new Set([rt.chatOf(botId), ...rt.groupSessionsOf(botId)])]
      // Qiao: a background job counts as running (qiao/background-jobs.js).
      .filter(sessionId => rt.qiaoBusy?.(sessionId) ?? rt.live.get(sessionId)?.turn !== undefined)
    return { running, idle: running.length === 0 }
  }
  const whereOf = (sessionId) => {
    const room = rt.roomOf(rt.groupOwners.get(sessionId)?.roomId)
    return room ? `group "${room.name}"` : 'its own chat'
  }
  // A Bot request still in the inbox: no step or turn has taken it out yet.
  const unreadRequest = (agent, senderId, toUser) => {
    for (const [message, steered] of [...(agent.inbox?.nextStep ?? []).map(message => [message, true]), ...(agent.inbox?.nextTurn ?? []).map(message => [message, false])]) {
      const source = message.source
      if (source?.kind === SOURCE_KIND && source.role === 'request' && !source.taskUpdate && source.senderSessionId === senderId
        && (source.audience === 'user') === toUser && !source.deferred && !source.resumed) return { message, steered }
    }
    return undefined
  }
  // A message's own words and files, without its header line.
  const bodyOf = (message) => {
    const content = Array.isArray(message.content) ? message.content : []
    const first = content.find(block => block?.type === 'text')?.text ?? ''
    return { text: first.slice(first.indexOf('\n') + 1), files: content.filter(block => block?.type === 'file' && block.attachment !== undefined).map(block => block.attachment) }
  }

  // A tool that throws shows as failed in the chat, instead of as sent or stopped.
  const refuse = (message) => { throw new Error(message) }

  // The works (handoffs.js) the calling turn does: what it answers, and the requests
  // that joined it.
  const worksOf = (exec) => {
    const turn = rt.live.get(exec.agent?.id)
    return [rt.workOf(turn?.info), ...(turn?.joined ?? []).map(joined => rt.workOf(joined.info))].filter(Boolean)
  }
  const tooLong = text => `Not sent: the message has ${text.length} characters, more than ${MESSAGE_INLINE_MAX}, and this Qiao cannot send it as a file. Write it to a file in your working folder and send its path instead.`

  // Work for a group stays in it: from a group Session, message_bot calls a member there
  // exactly as an "@Name" line would, and never reaches a Bot outside the group.
  const groupRefusal = (room, sender, target) => {
    if (room.members.includes(target.id)) return undefined
    const add = rt.isMain(sender.id) || rt.isAdminOf(room, sender.id) ? ', or add it yourself with update_group first' : ''
    return `Not sent: ${target.name} is not in "${room.name}", and work for this group stays in it. Ask the user to add ${target.name} to the group${add}.`
  }

  const callInGroup = async (exec, room, sender, target, message) => {
    const call = `@${target.name}`
    // Qiao (Bot spec §39.5): a Main Bot's words only mention with the task sheet on; this tool
    // still calls, as a post of its own.
    await rt.roomStepText(exec.agent.id, rt.live.get(exec.agent.id)?.info, message.startsWith(call) ? message : `${call} ${message}`, false)
    return `Called ${target.name} in "${room.name}" with your message, as writing "${call}" there does: it works on it in the group, and you answer its result there. Nothing went to its own chat.`
  }

  // Qiao: "@Name" written as "Name", so the post only mentions that member (qiao/one-run.js).
  const uncall = (text, botIds, bots) => {
    let out = text
    for (const span of mentionSpans(text, bots).filter(span => span.bot && botIds.includes(span.bot.id)).reverse()) {
      out = `${out.slice(0, span.start)}${out.slice(span.start, span.end).replace(/^`?@/, '').replace(/`$/, '')}${out.slice(span.end)}`
    }
    return out
  }
  // Tools that hand work on, as values: one sends a supplement through the other.
  let postTool
  const turnOf = exec => rt.live.get(exec.agent?.id)?.turn
  // Qiao: turns in which a Main Bot has seen the team (list_bots, or create_bot's own list below), newest last.
  const rosterSeen = new Set()
  const sawRoster = exec => {
    rosterSeen.add(`${exec.agent?.id}#${turnOf(exec)}`)
    if (rosterSeen.size > 200) rosterSeen.delete(rosterSeen.values().next().value)
  }

  // Qiao: message_bot as a value, so create_bot can hand a task to the team's helper (qiao/lead.js).
  const messageBotTool = defineTool({
    name: 'message_bot',
    description: 'Send a message to another Bot on the team, only when it must act or needs a fact you have; never thanks, acknowledgements or status echoes. To correct, reprioritize, or narrow an active task, pass its Task ID as update_task. To check progress, use list_bots; do not send a new task just to ask whether it is done. If that Bot is working, it reads your message at its next step and can change course, then answers once that work is done; if it is idle, it starts on it right away. Its reply arrives later as a new message to you; with reply_to "user" it answers the user in its own chat instead. In a group chat it reaches only members of that group, as writing "@Name" there does. With request_id you name the request yourself: a repeat of that name with the same message is not sent again, but gives the receipt of the first call back.',
    parameters: {
      to: { type: 'string', required: true, description: 'Exact Bot name from list_bots' },
      message: { type: 'string', required: true, description: 'Self-contained message; the other Bot cannot see this conversation' },
      reply_to: {
        type: 'string',
        enum: ['me', 'user'],
        description: '"me" (default): the reply comes back to you and the user does not see it. "user": the Bot answers the user in its own chat, where the user reads it, and nothing comes back to you. Use "user" whenever the user wants to hear from that Bot directly or asks Bots to say something in their own chats.',
      },
      update_task: { type: 'string', description: 'Task ID from an earlier message_bot receipt. Updates a task you assigned that this Bot is currently doing in its own chat. No new task or separate reply. Send just the changed instruction.' },
      when: {
        type: 'string',
        enum: ['now', 'queue'],
        description: '"now" (default): a working Bot reads your message at its next step, between its current actions, and answers once its current work is done; use it for questions, information it needs, corrections and warnings. "queue": it reads your message only after its current work is done, as a separate task; use it only for a new task unrelated to what it is doing now. With reply_to "user" the message always queues.',
      },
      kind: { type: 'string', description: 'Only for the team\'s helper (role 杂事): a short word for the kind of work, such as PPT or 周报; reuse a word the turn note lists when it is the same kind' },
      after: { type: 'string', description: 'Exact name of a Bot already working on part of this same request. Your message waits until that Bot\'s answer is back and then goes with that answer attached: for work that builds on it, such as slides after the document is final or a review after the draft.' },
      ask: { type: 'boolean', description: 'You only ask the other Bot for a fact you need. Without it, a Bot doing a Main Bot\'s work that tells another Bot on the same request what to change hands that note to the Main Bot instead, with its answer.' },
      request_id: {
        type: 'string',
        description: `Your own name for this request, up to ${NAME_MAX} characters, so that a repeat of it is not sent twice. Send the same request_id with the same message when you repeat a call: the receipt of the first call comes back and nothing is sent again. A request_id names one request: with other content it is refused.`,
      },
      ...QIAO_DISPATCH_PARAMS,
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const sender = callerBot(exec)
      if (sender === undefined) return 'Only Bots on the team can use message_bot.'
      const target = rt.findBot(args.to)
      if (target === undefined) return `No Bot named ${args.to}. Team: ${Object.values(state.bots).map(bot => bot.name).join(', ')}`
      if (target.id === sender.id) return 'You cannot message yourself.'
      if (String(args.message ?? '').trim() === '') return 'Write a message to send.'
      // Qiao: the kind of work the team's helper gets (Bot spec §36.6).
      const name = typeof args.request_id === 'string' ? args.request_id.trim() : ''
      if (name.length > NAME_MAX) return `The request_id is ${name.length} characters long; a request name is at most ${NAME_MAX}.`
      const text = absoluteLinks(String(args.message), rt.sessionFolder?.(exec.agent?.session ?? exec.agent))
      const room = rt.roomOf(rt.groupOwners.get(exec.agent?.id)?.roomId)
      const updateTask = String(args.update_task ?? '').trim()
      if (updateTask !== '' && (room !== undefined || args.reply_to === 'user' || args.when === 'queue' || args.ask === true || args.after)) {
        refuse('Not sent: update_task is for an active task in the Bot’s own chat. Send it without ask, after, reply_to "user", or when "queue".')
      }
      // The request the caller named: it is admitted once, and a repeat of it is not sent again.
      const request = name === '' ? undefined : rt.requestIdentity({
        caller: sender.id,
        context: room === undefined ? 'chat' : `room:${room.id}`,
        name,
        payload: {
          to: target.id,
          message: String(args.message ?? '').replace(/\r\n?/g, '\n').trim(),
          reply_to: args.reply_to === 'user' ? 'user' : 'me',
          when: args.when === 'queue' ? 'queue' : 'now',
          ...(updateTask !== '' ? { updateTask } : {}),
        },
      })
      // What the caller gets for a request that was admitted before.
      const answer = (outcome) => {
        if (outcome.status === 'replay') return outcome.receipt
        if (outcome.status === 'conflict') refuse(`Not sent: request_id "${name}" was already used for a different request. A request_id names one request; send this one under a new name.`)
        if (outcome.status === 'uncertain') refuse(`Not sent again: the outcome of request_id "${name}" is not known (the delivery failed, or Qiao restarted while it was in flight), so it was not sent again. Check whether ${target.name} got it before sending it under a new name.`)
        if (outcome.status === 'expired') return `Nothing was sent again: request_id "${name}" was admitted before, but its receipt is no longer kept, so only the fact that it was sent is left. Send the work under a new request_id if it must be done again.`
        if (outcome.status === 'readonly') refuse(`Not sent: this window cannot save the Bot team, so it cannot record the request_id "${name}". Send it from the window that owns the team, or leave the request_id out.`)
        return outcome.receipt
      }
      if (request !== undefined) {
        const seen = await rt.knownRequest(request)
        if (seen !== undefined) return answer(seen)
      }
      if (updateTask !== '') {
        const sessionId = rt.chatOf(target.id)
        const active = () => {
          const work = rt.own(state.works ?? {}, updateTask)
          const turn = rt.live.get(sessionId)
          return work?.from === sender.id && work.to === target.id && turn?.turn !== undefined &&
            [turn.info, ...(turn.joined ?? []).map(item => item.info)].some(info => rt.workOf(info) === updateTask)
        }
        const sendUpdate = async () => {
          if (!active()) refuse(updateRefusal(rt.own(state.works ?? {}, updateTask), { id: updateTask, sender, target }))
          const long = await rt.attachLong(text, `Task update from ${sender.name}.txt`)
          if (long === undefined) {
            if (request !== undefined) request.unsent = true
            return tooLong(text)
          }
          await rt.deliver({ ...long, fromId: sender.id, toId: target.id, sessionId, role: 'request', exchangeId: updateTask, steer: true, taskUpdate: true, ...(rt.qiaoOwnerTurn?.(exec.agent?.id) === true ? { qiaoOwner: true } : {}), beforeSend: () => {
            if (!active()) refuse('Not sent: the task stopped being active before the update reached it.')
          } })
          return `Updated task ${updateTask} for ${target.name}. It reads the change at its next step. No new task was created. Its existing reply will cover the update.`
        }
        return request === undefined ? await sendUpdate() : answer(await rt.admitRequest(request, sendUpdate))
      }
      if (room !== undefined) {
        const refusal = groupRefusal(room, sender, target)
        if (refusal !== undefined) refuse(refusal)
        // Qiao (Bot spec §39.5): a member's question to a lead whose seat here is quiet goes to
        // the chat where the lead runs the request (qiao/task-sheet.js qiaoSeatAsked).
        if (args.ask === true) rt.qiaoSeatAskMark?.(room, sender, target)
        // Qiao (Bot spec §39.5): work handed out from a seat says what a hand-off from a chat says
        // (qiao/dispatch.js), and its terms go onto the row the call opens. A call of a Main Bot
        // opens no row (qiao/steps.js), so it needs none of them.
        const qiaoSeatSheet = rt.isMain(target.id) ? {} : rt.qiaoDispatchCheck?.({ tool: 'message_bot', args, exec, sender, room }) ?? {}
        if (qiaoSeatSheet.refuse !== undefined) refuse(qiaoSeatSheet.refuse)
        const send = async () => {
          const since = Date.now()
          const out = await callInGroup(exec, room, sender, target, text.trim())
          // The row this call opened (one already open for the same task keeps its terms).
          const row = qiaoSeatSheet.spec === undefined ? undefined : (rt.qiaoRowsIn?.([room.id], since) ?? []).filter(entry => entry.step.botId === target.id).at(-1)
          if (row !== undefined) rt.qiaoRowSpec?.(row.step, { ...qiaoSeatSheet.spec, what: text.trim() })
          rt.qiaoDispatchSent?.(exec, qiaoSeatSheet, sender)
          return out
        }
        return request === undefined ? await send() : answer(await rt.admitRequest(request, send))
      }
      // Qiao (Bot spec §39.5): to the Bot that waits for this turn's work (the lead that handed it
      // out), a message is a reply or a question, not new work, so it is settled before any check
      // of what new work says (qiao/dispatch.js qiaoUpstreamCall): a result is kept as this work's
      // result; a question in a request the task sheet runs goes out as a question. In the lab of
      // 2026-11-25 a member's result to its lead was first refused for a missing done_when, and only
      // the resend got this answer.
      const qiaoUp = rt.qiaoUpstreamCall?.({ exec, sender, args, text })
      if (qiaoUp !== undefined && qiaoUp.question !== true) return qiaoUp.note
      const qiaoAsksUp = qiaoUp?.question === true
      // Qiao (Bot spec §39.5): with the task sheet on, a hand-off says how it counts as done, the
      // request's goal, which task it is for (qiao/dispatch.js); the request is picked now.
      const qiaoSheet = qiaoAsksUp ? {} : rt.qiaoDispatchCheck?.({ tool: 'message_bot', args, exec, sender }) ?? {}
      if (qiaoSheet.refuse !== undefined) refuse(qiaoSheet.refuse)
      if (!qiaoAsksUp) rt.qiaoDispatchPick?.(exec, qiaoSheet)
      // Called in a group in this turn: its row there, opened by this turn (qiao/steps.js).
      const postedRow = qiaoAsksUp ? undefined : (rt.qiaoRowsOfTurn?.(`${exec.agent?.id}#${turnOf(exec)}`) ?? []).find(step => step.botId === target.id)
      const postedIn = postedRow === undefined ? undefined : rt.roomOf(postedRow.roomId)?.name ?? 'a group'
      if (postedIn !== undefined) rt.qiaoInsightsDispatch?.('dupRefused', rt.qiaoRootOf?.(exec))
      if (postedIn !== undefined) refuse(`Not sent: you called ${target.name} in "${postedIn}" in this turn, and it works on that there. Send each task one way only; to add to it, post in that group.`)
      // Qiao: one piece of work runs once (qiao/one-run.js). Already at this request in a group:
      // a repeat is not sent, anything else goes to it there, where it reads it at its next step.
      const elsewhere = qiaoAsksUp ? undefined : rt.qiaoRunsElsewhere?.({ exec, lead: sender, target, text, place: { chat: true } })
      // With the task sheet on, the same work again in its own chat, where it already runs.
      if (elsewhere?.repeat && elsewhere.where.roomId === undefined) refuse(`Not sent: ${target.name} already works on this in its own chat, and the same work again would run twice. It answers when it is done; to add to it, send what is new.`)
      if (elsewhere?.where.roomId !== undefined) {
        if (elsewhere.repeat) refuse(`Not sent: ${target.name} already works on this in ${elsewhere.label}${elsewhere.why === 'turn' ? ', where you called it in this turn' : ''}, and a second copy in its own chat would run the same work twice. It answers there; to add to it, post in that group.`)
        const there = rt.roomOf(elsewhere.where.roomId)
        const posted = await postTool.execute({ group: there.name, message: `@${target.name} ${text.trim()}` }, { ...exec, qiaoOneRunHop: true })
        return `Not sent to ${target.name}'s own chat: it already works on this request in ${elsewhere.label}, so your message went there, as a post that calls it; it reads it at its next step and goes on with the same work. ${posted}`
      }
      // Whoever waits for this work gets the answer by itself; a message there only
      // sends the work round in a circle. Not a failed call: the turn goes on with
      // the work, and the result says where its answer goes instead of showing a
      // bare error the Bot cannot act on.
      const works = worksOf(exec)
      if (!qiaoAsksUp && rt.upstreamOf(works).has(target.id)) {
        return `Not sent: ${target.name} is waiting for the result of the work you are doing, and your answer reaches it by itself once everything you handed on is back. Finish the work and end your turn; to ask ${target.name} something, end your turn with the question.`
      }
      const send = async () => {
        const toUser = args.reply_to === 'user'
        const work = toUser ? undefined : works[0] ?? rt.qiaoRootWork?.(exec)
        const chat = rt.chatOf(target.id)
        const agent = await rt.resolveAgent(chat)
        const status = rt.statusOf(target.id)
        // A request it has not read yet, sent for the same work, takes this one in, so
        // messages to a Bot that cannot read them do not pile up.
        const earlier = unreadRequest(agent, sender.id, toUser)
        const joinable = earlier !== undefined && (toUser || rt.sameWork(earlier.message.source.exchangeId, work))
        const before = joinable ? bodyOf(earlier.message) : undefined
        // Qiao (rule packs §20.2-11): what the user set that this work names goes along (qiao/dispatch.js).
        const handed = args.ask === true || qiaoAsksUp ? text : `${text}${rt.qiaoDispatchMemory?.({ exec, sender, target, text }) ?? ''}`
        let long = await rt.attachLong(before ? `${before.text}\n\n${handed}` : handed, `Message from ${sender.name}.txt`)
        // Nothing went out, so a named request must not take this as a delivered
        // receipt: admitRequest drops the pending record instead, and a retry can send.
        if (long === undefined) { if (request !== undefined) request.unsent = true; return tooLong(text) }
        const joins = before !== undefined && agent.inbox?.remove?.(earlier.message.id) === true
        if (before !== undefined && !joins) long = await rt.attachLong(handed, `Message from ${sender.name}.txt`) ?? long
        const working = rt.live.get(chat)?.turn !== undefined
        const steer = (args.when !== 'queue' && !toUser) || (joins && earlier.steered)
        const exchangeId = joins ? earlier.message.source.exchangeId : randomUUID()
        if (joins) rt.forgetDelivery?.(exchangeId)
        else if (!toUser) rt.openWork(exchangeId, { from: sender.id, to: target.id, parent: work, via: exec.agent?.id, ...(args.ask === true ? { ask: true } : {}), ...(qiaoSheet.spec !== undefined ? { spec: qiaoSheet.spec } : {}) })
        // Qiao: sent in the user's own work, it is theirs (qiao/local-agents.js); merged with one that was not, not.
        const qiaoOwner = rt.qiaoOwnerTurn?.(exec.agent?.id) === true && (!joins || earlier.message.source?.qiaoOwner === true)
        const qiaoMessage = { fromId: sender.id, toId: target.id, text: long.text, files: [...long.files, ...(joins ? before.files : [])], length: long.length, role: 'request', steer, exchangeId, ...(joins ? { merged: true } : {}), ...(toUser ? { audience: 'user' } : {}), ...(qiaoOwner ? { qiaoOwner: true } : {}) }
        const qiaoHeld = toUser || joins ? undefined : rt.qiaoHoldAfter?.({ after: args.after, sender, target, work, exchangeId, message: { ...qiaoMessage, steer: false } })
        const qiaoSent = () => { if (!toUser) rt.qiaoNoteSent?.({ exec, lead: sender, target, text, place: { chat: true } }) }
        if (qiaoHeld !== undefined && qiaoHeld.now !== true) {
          qiaoSent()
          rt.qiaoDispatchSent?.(exec, qiaoSheet, sender)
          return `${qiaoHeld.note} Task ID: ${exchangeId}.`
        }
        // Qiao (Bot spec §39.5): one row at a time in a Session. Work of another task than the one
        // its chat is at waits until that row ends; a question and the same task's words do not.
        const qiaoQueued = toUser || joins || args.ask === true ? undefined : rt.qiaoQueueChat?.({ exchangeId, target, message: { ...qiaoMessage, steer: false } })
        if (qiaoQueued !== undefined) {
          qiaoSent()
          rt.qiaoDispatchSent?.(exec, qiaoSheet, sender)
          return `${qiaoQueued} Task ID: ${exchangeId}.`
        }
        try {
          await rt.deliver(qiaoMessage)
          qiaoSent()
          if (!toUser) rt.qiaoDispatchSent?.(exec, qiaoSheet, sender)
        } catch (error) {
          // The delivery stays noted for the next start while its Bot exists
          // (resume.js), and the resent request still answers up the tree, so the
          // work it opened stays too. Only a target that is gone drops the work.
          if (!joins && rt.botOf(target.id) === undefined) rt.dropWork(exchangeId)
          throw error
        }
        const sent = toUser
          ? `Delivered to ${target.name}. It will answer the user in its own chat; nothing comes back to you, so point the user to ${target.name}'s chat instead of relaying.`
          : working && steer
            ? `Delivered to ${target.name} while it is working: it reads your message at its next step and answers once that work is done. Its reply will arrive later as a new message; do not wait for it.`
            : working
              ? `Queued for ${target.name}: it reads your message after its current work. Its reply will arrive later as a new message; do not wait for it.`
              : `Delivered to ${target.name}. Its reply will arrive later as a new message; do not wait for it.`
        const asker = rt.ownsWork(sender.id, work) ? rt.botOf(state.works[work].from)?.name : undefined
        const notes = [
          qiaoHeld?.note ?? '',
          joins ? `${target.name} had not read your earlier message yet, so this one was added to it, and it answers both at once.` : '',
          status === 'idle' ? '' : `${target.name} now: ${status}.`,
          asker ? `When you have handed on everything, end your turn: each reply brings you back to this work, and your answer goes to ${asker} once all of it is back.` : '',
        ].filter(Boolean)
        const out = [sent, ...notes, ...toUser ? [] : [`Task ID: ${exchangeId}.`]].join(' ')
        // Messages reach a Bot's own chat only; work in a group goes on without them.
        const groups = activeSessions(target.id).running.filter(sessionId => sessionId !== chat)
        if (groups.length === 0) return out
        const stop = rt.isMain(sender.id) ? ' If it must not go on there, use stop_bot.' : ''
        return `${out} Your message does not reach its work in ${groups.map(whereOf).join(' and ')}.${stop}`
      }
      return request === undefined ? await send() : answer(await rt.admitRequest(request, send))
    },
  })
  ctx.tools.register(messageBotTool)

  ctx.tools.register(defineTool({
    name: 'wait_for_user',
    description: 'Main Bot only. Keep the current user task open when progress needs a user decision. Call before ending the turn if you ask in chat instead of using an interactive question card. Then ask the user in your visible reply. When the user answers, continue the same task ID.',
    parameters: {
      question: { type: 'string', required: true, description: 'The decision you need from the user, in their language' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const question = String(args.question ?? '').trim()
      if (!question) refuse('Give the question the user must decide.')
      if (!rt.qiaoWaitForUser?.(exec, question)) {
        // §20.3 H9: a Main Bot asking after its request closed (a member's reply turn, the request already done)
        // got an error; there is nothing to hold, and asking in the reply is all it needs.
        if (!rt.isMain?.(rt.selfOf?.(exec.agent?.id))) refuse('wait_for_user is for the Main Bot\'s user requests. Ask in your reply instead.')
        return 'No user request is open in this turn (the last one has closed), so there is nothing to hold. Ask the question in your reply; the user\'s answer comes as a new message and you go on from there.'
      }
      return 'This task stays open while the user decides. Ask the question in your reply. Continue this task after the user answers.'
    },
  }))

  ctx.tools.register(defineTool({
    name: 'stop_bot',
    description: 'Main Bot only. Stop another Bot\'s running turn immediately — when it must not finish a dangerous action and a message_bot warning is not enough. Its queued messages are dropped with the turn. It is then told why in a new turn, whose reply comes back to you.',
    parameters: {
      bot: { type: 'string', required: true, description: 'Exact Bot name from list_bots' },
      reason: { type: 'string', description: 'Why it was stopped; it reads this afterwards' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const sender = callerBot(exec)
      if (sender === undefined || !rt.isMain(sender.id)) refuse('Only a Main Bot can stop other Bots.')
      const target = rt.findBot(args.bot)
      if (target === undefined) refuse(`No Bot named ${args.bot}. Team: ${Object.values(state.bots).map(bot => bot.name).join(', ')}`)
      if (target.id === sender.id) refuse('You cannot stop yourself.')
      // Qiao (Bot spec §39.4): its rows end 没做成, withdrawn by a Bot.
      rt.qiaoRowsStopped?.({ botId: target.id }, { reason: 'withdrawn' })
      const { running } = activeSessions(target.id)
      // Qiao (Bot spec §39.5): work on its way to it stops too: a group's call it has not taken
      // up yet, and input a part switch carries (groups.js withdrawMemberCalls).
      let transit = 0
      for (const room of Object.values(state.rooms)) {
        if (room.members.includes(target.id)) transit += await rt.withdrawMemberCalls?.(room.id, target.id) ?? 0
      }
      if (!running.includes(rt.chatOf(target.id)) && (rt.withdrawSwitchInput?.(rt.chatOf(target.id)) ?? -1) >= 0) transit += 1
      if (running.length === 0 && transit === 0) refuse(`${target.name} is not running right now, so there is nothing to stop. Use message_bot to reach it.`)
      for (const sessionId of running) {
        if (typeof rt.qiaoStopSession === 'function') await rt.qiaoStopSession(sessionId)
        else (await rt.resolveAgent(sessionId)).cancel({ kind: 'hook', reason: 'ds-bot/stopped' })
      }
      rt.qiaoRowsStopped?.({ botId: target.id }, { reason: 'withdrawn', after: true })
      const why = String(args.reason ?? '').trim() || 'Stop what you are doing; the previous turn was ended on purpose. Acknowledge briefly.'
      await rt.deliver({ fromId: sender.id, toId: target.id, text: why, role: 'stopped', ...callerRoom(exec) })
      return `Stopped ${target.name}${running.length > 0 ? ` in ${running.map(whereOf).join(' and ')}` : ''}${transit > 0 ? `${running.length > 0 ? ', and' : ','} work on its way to it was withdrawn` : ''}. It is told why in a new turn, whose reply comes back to you.`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'create_bot',
    description: 'Main Bot only. Create a new Bot on the user\'s team. It appears in the sidebar. With task it starts on that work at once and its reply comes back to you, as with message_bot; without task it waits quietly until you hand it work. When the work needs a group, create the Bots without task and start it in the group.',
    parameters: {
      name: { type: 'string', description: 'Usually leave it out: Qiao picks a personal name in the user\'s language, unlike every Bot on the team. Give one only when the user names it' },
      role: { type: 'string', required: true, description: 'Two-to-four character role label for its job, shown as a tag after the name' },
      instructions: { type: 'string', description: 'What this Bot is responsible for and how it works. Usually leave it out and give duty, when, steps, deliver and rules: Qiao writes them as labeled parts in the user\'s language' },
      duty: { type: 'string', description: 'What it is for' },
      when: { type: 'string', description: 'When it works: on request, or a time it repeats' },
      steps: { type: 'array', items: { type: 'string' }, description: 'Its steps, in order' },
      deliver: { type: 'string', description: 'What it hands over, and in what form' },
      rules: { type: 'string', description: 'Its limits: what it never does without the user, what to do when unsure or when a fact cannot be found' },
      brief: { type: 'string', description: 'Why the user wants it, passed to the new Bot as its first context' },
      kind: { type: 'string', description: 'With role 杂事, which goes to the team\'s helper: a short word for the kind of work, such as PPT or 周报; reuse a word the turn note lists when it is the same kind' },
      task: { type: 'string', description: 'When you create this Bot for work at hand: that work, self-contained as for message_bot (the new Bot cannot see this conversation). It is the Bot\'s first turn instead of a greeting, and its reply comes back to you. Do not send the same work again with message_bot.' },
      // Qiao (Bot spec §39.5): its first task is a hand-off like message_bot's; `task` is taken,
      // so which of your tasks it is for is `for_task`.
      done_when: DONE_WHEN_PARAM,
      limit_min: LIMIT_PARAM,
      goal: GOAL_PARAM,
      for_task: TASK_PARAM,
      tell_user: TELL_USER_PARAM,
      model: { type: 'string', description: 'Model the Bot runs on, as provider/model or a model id. Only when the user names one; otherwise the model you run on.' },
      effort: { type: 'string', description: 'Thinking level for the model, as list_bot_models shows it. Only when the user names one.' },
      work_dir: WORK_DIR_PARAM,
      avatar: AVATAR_PARAM,
    },
    output,
    async execute(args, exec) {
      await rt.load()
      if (!rt.isMain(rt.selfOf(exec.agent?.id))) return 'Only the Main Bot can create Bots. Ask the Main Bot instead.'
      // Qiao: what a hand-off says (goal, done_when…) with no task is work meant to go and not given (lab bk-l15 12-16:
      // the Bot was made, nothing reached it, and the lead told the user it was writing the drafts). Nothing is made.
      const handOff = ['goal', 'done_when', 'limit_min', 'tell_user', 'for_task'].filter(key => args[key] !== undefined && String(args[key]).trim() !== '')
      if (String(args.task ?? '').trim() === '' && handOff.length > 0) return `Not created: ${handOff.join(' and ')} go with work handed over, and task is empty, so the new Bot would get nothing to do. For the work at hand, call create_bot again with the work itself in task (self-contained, as for message_bot); to create the Bot without work, leave ${handOff.join(' and ')} out.`
      // Qiao: a lead that has not looked at its team this turn first sees who is on it (lab bk-l15 12-16: it made a new
      // Bot for e-mail drafts while 业务员, set up by the user for exactly that, sat idle). Once a turn; list_bots counts.
      // Only with work at hand (task): a Bot made for itself (the user's 再建一个, team or group setup) is not held (review).
      if (String(args.task ?? '').trim() !== '' && !rosterSeen.has(`${exec.agent?.id}#${turnOf(exec)}`)) {
        sawRoster(exec)
        const self = rt.selfOf(exec.agent?.id)
        const others = Object.values(state.bots).filter(bot => bot.id !== self)
        if (others.length > 0) {
          // As list_bots names them: a private Bot takes no work from other Bots.
          const named = others.map(bot => `${bot.name}${bot.role || bot.private === true ? ` (${[bot.role, bot.private === true ? 'private Bot, closed to other Bots' : ''].filter(Boolean).join(', ')})` : ''}`).join(', ')
          return `Not created yet: the team already has ${named}. When the work fits one of them, hand it with message_bot instead: the user set them up for that work. When none fits, call create_bot again as it was.`
        }
      }
      return createBotNow(args, exec)
    },
  }))

  // What a hand-off says for the task sheet (qiao/dispatch.js), as message_bot takes it: create_bot
  // names its task `for_task`, since its `task` is the work.
  function qiaoSheetArgs(args) {
    const out = {}
    for (const key of ['done_when', 'limit_min', 'goal', 'tell_user']) if (args[key] !== undefined) out[key] = args[key]
    if (args.for_task !== undefined) out.task = args.for_task
    return out
  }

  // Qiao: create_bot's own work, after the helper routing above.
  async function createBotNow(args, exec) {
      args = rt.qiaoCreateArgs?.(args, exec) ?? args
      // Qiao (Bot spec §39.5): with the task sheet on, its first task is checked as a hand-off
      // before anything is made, and its row carries what it says.
      const firstWork = String(args.task ?? '').trim()
      const qiaoCreator = callerBot(exec)
      const qiaoSheet = firstWork === '' || qiaoCreator === undefined ? {} : rt.qiaoDispatchCheck?.({ tool: 'create_bot', args: { ...qiaoSheetArgs(args), message: firstWork }, exec, sender: qiaoCreator }) ?? {}
      if (qiaoSheet.refuse !== undefined) refuse(qiaoSheet.refuse)
      if (firstWork !== '') rt.qiaoDispatchPick?.(exec, qiaoSheet)
      try {
        const avatar = args.avatar ? await readAvatar(String(args.avatar), { baseDir: rt.sessionFolder?.(exec.agent?.session ?? exec.agent), isData: rt.inData }) : undefined
        const workDir = args.work_dir ? await rt.cleanWorkDir(args.work_dir) : undefined
        const name = String(args.name ?? '').trim()
        await rt.approveFolder(exec, { path: workDir, who: { en: `the new Bot ${name}`, zh: `新 Bot ${name} ` } })
        // Without a named model the new Bot takes its creator's: the DSH default may be
        // a provider that has no key, and then the new Bot fails on its first reply.
        const creator = callerBot(exec)
        const served = creator?.model && (await rt.catalog()).some(entry => entry.ref === creator.model)
        const model = args.model || (served ? creator.model : undefined)
        // The first task: the work opens once the Bot exists, before this call returns,
        // and goes out when the Bot's model is set (roster.js calls send).
        const asked = String(args.task ?? '').trim()
        // Qiao (rule packs §20.2-11): what the user set that the task names goes along (qiao/dispatch.js).
        const task = asked === '' || creator === undefined ? asked : `${asked}${rt.qiaoDispatchMemory?.({ exec, sender: creator, text: asked }) ?? ''}`
        let firstTask
        let opened
        if (task !== '' && creator !== undefined) {
          const long = await rt.attachLong(absoluteLinks(task, rt.sessionFolder?.(exec.agent?.session ?? exec.agent)), `Message from ${creator.name}.txt`)
          if (long === undefined) return tooLong(task)
          const parent = worksOf(exec)[0] ?? rt.qiaoRootWork?.(exec)
          let ready
          opened = new Promise((resolve) => { ready = resolve })
          firstTask = {
            text: task,
            open: (botId) => {
              const exchangeId = randomUUID()
              rt.openWork(exchangeId, { from: creator.id, to: botId, parent, via: exec.agent?.id, ...(qiaoSheet.spec !== undefined ? { spec: qiaoSheet.spec } : {}) })
              ready(exchangeId)
            },
            cancel: () => ready(undefined),
            send: async (bot) => {
              const exchangeId = await opened
              if (exchangeId === undefined) return
              try {
                await rt.deliver({ fromId: creator.id, toId: bot.id, text: long.text, files: long.files, length: long.length, role: 'request', steer: false, exchangeId })
              } catch (error) {
                rt.dropWork(exchangeId)
                rt.warn('ds-bot: the first task for %s was not sent: %s', bot.name, error?.message ?? error)
              }
            },
          }
        }
        const bot = await rt.createBot({ ...args, avatar: avatar === undefined ? undefined : { image: avatar }, model, workDir, effort: args.effort, createdBy: creator?.id, firstTask })
        const where = `Created ${bot.name}${workDir ? `, working in ${workDir}` : ''}.`
        if (firstTask !== undefined) rt.qiaoDispatchSent?.(exec, qiaoSheet, creator)
        if (firstTask === undefined) return `${where} It stays quiet until you hand it work, with message_bot or in a group.`
        if (bot.kickoff !== undefined) return `${where} Its first turn waits until the user picks its model; the task goes with it, and the user reads the answer in ${bot.name}'s chat.`
        firstTask.open(bot.id)
        return `${where} It starts on the task now, without greeting the user. Its reply will arrive later as a new message to you; do not wait for it, and do not send the task again.`
      } catch (error) {
        return `Could not create the Bot: ${error.message}`
      }
  }

  ctx.tools.register(defineTool({
    name: 'update_bot',
    description: 'Change a Bot\'s name, role, color, profile picture, model, thinking level, working folder, or instructions. Every Bot may change itself; only a Main Bot may change another Bot.',
    parameters: {
      bot: { type: 'string', description: 'Current name of the Bot to change; leave out to change yourself' },
      name: { type: 'string', description: 'New name' },
      role: { type: 'string', description: 'New role label' },
      instructions: { type: 'string', description: 'Replacement instructions' },
      color: { type: 'string', description: `One of ${[...COLORS, ...EXTRA_COLORS].join(', ')}` },
      avatar: { ...AVATAR_PARAM, description: `${AVATAR_PARAM.description} An empty string removes the photo and shows the Bot's character again.` },
      model: { type: 'string', description: 'Move the Bot to another model, as provider/model or a model id' },
      effort: { type: 'string', description: 'Thinking level for the Bot\'s model, as list_bot_models shows; an empty string returns to the model\'s default' },
      work_dir: { ...WORK_DIR_PARAM, description: `${WORK_DIR_PARAM.description}; an empty string returns it to the team workspace` },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      const caller = rt.botOf(self)
      if (caller === undefined) return 'Only Bots on the team can use update_bot.'
      const bot = args.bot ? rt.findBot(args.bot) : caller
      if (bot === undefined) return `No Bot named ${args.bot}.`
      if (bot.id !== caller.id && !rt.isMain(self)) return 'Only a Main Bot can change another Bot. Leave out bot to change yourself, or ask a Main Bot with message_bot.'
      try {
        const { name: newName, role, instructions, color, model, effort } = args
        let image
        if (args.avatar !== undefined) {
          const input = typeof args.avatar === 'string' ? args.avatar.trim() : args.avatar
          image = input === null || input === '' ? null : await readAvatar(String(input), { baseDir: rt.sessionFolder?.(exec.agent?.session ?? exec.agent), isData: rt.inData })
        }
        const moving = typeof args.work_dir === 'string'
        const workDir = moving ? await rt.cleanWorkDir(args.work_dir) : undefined
        if (moving && workDir !== bot.workDir) await rt.approveFolder(exec, { path: workDir, sessions: rt.sessionsOfBot(bot.id), who: { en: bot.name, zh: ` ${bot.name} ` } })
        // The photo rides on the Bot's other avatar fields, as the settings page's upload
        // does: setting one keeps a custom character, and clearing removes only the image.
        // They are read here, after the waits above, so a change made meanwhile stays.
        const avatar = image === undefined ? undefined : { ...rt.botOf(bot.id)?.avatar, image }
        const next = await rt.updateBot(bot.id, { name: newName, role, instructions, color, ...(avatar !== undefined ? { avatar } : {}), ...(model ? { model } : {}), ...(effort === undefined ? {} : { effort }), ...(moving ? { workDir: workDir ?? '' } : {}) }, self, exec.agent?.id)
        if (!moving) return `Updated ${next.name}.`
        const folder = workDir ?? 'the team workspace'
        return bot.id === caller.id ? `Updated ${next.name}. From your next step on, you work in ${folder}.` : `Updated ${next.name}. It now works in ${folder}.`
      } catch (error) {
        return `Could not update the Bot: ${error.message}`
      }
    },
  }))

  // DSH's working_directory changes a Session's folder in place, and the next part starts in
  // the Bot's working folder again. A Bot that changes to a folder outside its working folder
  // sets its working folder instead, with update_bot's checks, and goes on in a fresh part
  // there; a folder inside it only moves this Session there.
  ctx.on('tools/execute', async (exec, next) => {
    // Resolved as DSH gets it, untrimmed, so that both mean the same folder.
    const cd = exec.name === WORKING_DIRECTORY_TOOL && typeof exec.arguments?.cd === 'string' ? exec.arguments.cd : ''
    const session = exec.agent?.session
    if (cd === '' || session === undefined) return next()
    await rt.load()
    const bot = callerBot(exec)
    if (bot === undefined) return next()
    const room = rt.roomOf(rt.groupOwners.get(exec.agent.id)?.roomId)
    const home = rt.workDirOf({ botId: bot.id, roomId: room?.id }) ?? rt.teamFolder()
    const target = await rt.folderAt(rt.sessionFolder(session), cd)
    if (target === undefined || !(await rt.isFolder(target)) || home === undefined || within(target, await rt.real(home))) return next()
    if (room?.workDir) throw new Error(`Every member of "${room.name}" works in ${room.workDir} here, so you stay inside it. The user or a Main Bot can change the group's folder.`)
    const readOnly = rt.readOnly()
    if (readOnly !== undefined) throw new Error(`Your working folder cannot change now: ${readOnly}`)
    // Saved folders are trimmed like typed ones, so such a name would save another folder.
    if (unquote(target) !== target) throw new Error(`${JSON.stringify(target)} cannot be a working folder: its name starts or ends with a space or a quote mark.`)
    const workDir = await rt.workFolder(target)
    await rt.approveFolder(exec, { path: workDir, sessions: rt.sessionsOfBot(bot.id), who: { en: bot.name, zh: ` ${bot.name} ` } })
    const result = await next()
    if (result?.isError !== true) await rt.updateBot(bot.id, { workDir: workDir ?? '' }, rt.selfOf(exec.agent?.id))
    return result
  })

  ctx.tools.register(defineTool({
    name: 'list_bot_models',
    description: 'List the models a Bot can run on, as provider/model refs for create_bot and update_bot. A model in use also lists the thinking levels it serves.',
    parameters: {},
    output,
    async execute() {
      const models = await rt.catalog({ fresh: true })
      if (models.length === 0) return 'No models are configured. Ask the user to add one in Settings → Models.'
      const fallback = rt.defaultRef()
      // Only catalog entries that already carry `reasoning` (models a Bot runs on)
      // show levels; asking every model for its levels would take a call each.
      return models.map((entry) => {
        const levels = entry.reasoning?.efforts?.map(effort => effort.id) ?? []
        const thinking = levels.length > 0 ? `, thinking: ${levels.join(', ')}${entry.reasoning.defaultEffort === undefined ? '' : ` (default: ${entry.reasoning.defaultEffort})`}` : ''
        return `- ${entry.ref}${entry.name !== entry.id ? ` (${entry.name})` : ''}${entry.input?.includes('image') ? ', reads images' : ''}${entry.ref === fallback ? ', default' : ''}${entry.needsKey ? ', needs a key (do not use)' : ''}${thinking}`
      }).join('\n')
    },
  }))

  // Group tools take Bot names as an array, or as one comma-separated string from
  // models that flatten it.
  const nameList = value => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，、]/) : [])
    .map(item => String(item ?? '').trim()).filter(Boolean)
  const resolveBots = (refs) => {
    const bots = []
    const unknown = []
    for (const ref of nameList(refs)) {
      const bot = rt.findBot(ref)
      if (bot === undefined) unknown.push(ref)
      else if (!bots.includes(bot)) bots.push(bot)
    }
    return { bots, unknown }
  }
  const teamNames = () => Object.values(state.bots).map(bot => bot.name).join(', ')
  const groupNames = self => visibleRooms(self).map(room => `"${room.name}"`).join(', ') || 'none'
  const pickRoom = (ref, self) => {
    const matches = rt.findRooms(ref).filter(room => visibleRooms(self).includes(room))
    if (matches.length === 1) return { room: matches[0] }
    if (matches.length > 1) return { error: `Several group chats are called "${unquote(ref)}". Rename one first.` }
    return { error: `No group chat called "${unquote(ref)}" that you can see. Groups: ${groupNames(self)}.` }
  }

  ctx.tools.register(defineTool({
    name: 'create_group',
    description: 'Main Bot only. Create a group chat with the user and some Bots. You join it as its admin unless you name another member.',
    parameters: {
      members: { type: 'array', required: true, items: { type: 'string' }, description: 'Exact names of the other Bots to add; you are added automatically' },
      name: { type: 'string', description: 'Group name; defaults to the member names' },
      notice: { type: 'string', description: 'Shared instructions every member reads before speaking in this group' },
      admin: { type: 'string', description: 'Member who leads the group; defaults to you' },
      mode: MODE_PARAM,
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (!rt.isMain(self)) return 'Only a Main Bot can create group chats. Ask a Main Bot instead.'
      const { bots, unknown } = resolveBots(args.members)
      if (unknown.length > 0) return `No Bot named ${unknown.join(', ')}. Team: ${teamNames()}`
      const admin = args.admin ? rt.findBot(args.admin) : rt.botOf(self)
      if (admin === undefined) return `No Bot named ${args.admin}. Team: ${teamNames()}`
      const members = [...new Set([self, ...bots.map(bot => bot.id), admin.id])]
      try {
        const room = await rt.createRoom({ members, name: args.name, notice: args.notice, mode: args.mode, admin: admin.id, createdBy: self })
        return `Created group "${room.name}" with ${room.members.map(id => rt.botOf(id).name).join(', ')}. ${admin.id === self ? 'You are' : `${admin.name} is`} its admin. It is in the user's sidebar; use post_to_group to start a discussion there.`
      } catch (error) {
        return `Could not create the group: ${error.message}`
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'update_group',
    description: 'Change a group chat: rename it, set its notice, add or remove members, change its admin or reply mode. Main Bots may change any group; a group\'s admin may change its own group.',
    parameters: {
      group: GROUP_REF,
      name: { type: 'string', description: 'New group name; an empty string names it after its members again' },
      notice: { type: 'string', description: 'Replacement notice, the shared instructions every member reads; an empty string clears it' },
      add_members: { type: 'array', items: { type: 'string' }, description: 'Exact names of Bots to add' },
      remove_members: { type: 'array', items: { type: 'string' }, description: 'Exact names of Bots to remove' },
      admin: { type: 'string', description: 'Member to make the admin; "none" leaves the group without one (Main Bots only)' },
      mode: MODE_PARAM,
      work_dir: { ...WORK_DIR_PARAM, description: `${WORK_DIR_PARAM.description}. Every member works there in this group; an empty string lets each member work in its own folder again (Main Bots only)` },
      same_project: {"type":"boolean","description":"With work_dir, on a group that already has a conversation: true only when the user said this is the same work moved to another folder, not a new project"},
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (rt.botOf(self) === undefined) return 'Only Bots on the team can use update_group.'
      const { room, error } = pickRoom(args.group, self)
      if (error) return error
      const moving = typeof args.work_dir === 'string'
      if (moving && !rt.isMain(self)) return `Only a Main Bot can set the folder of "${room.name}".`
      // A group with a conversation keeps its project: the user says whether this is a new one (qiao/group-folder.js).
      const qiaoHeld = moving ? await rt.qiaoFolderSwitch?.(room, args) : undefined
      if (qiaoHeld !== undefined) return qiaoHeld
      const add = resolveBots(args.add_members)
      const remove = resolveBots(args.remove_members)
      const unknown = [...add.unknown, ...remove.unknown]
      if (unknown.length > 0) return `No Bot named ${unknown.join(', ')}. Team: ${teamNames()}`
      let admin
      if (args.admin !== undefined && args.admin !== '') {
        if (/^(none|nobody|null|无|没有)$/i.test(String(args.admin).trim())) admin = null
        else {
          admin = rt.findBot(args.admin)?.id
          if (admin === undefined) return `No Bot named ${args.admin}. Team: ${teamNames()}`
        }
      }
      try {
        const workDir = moving ? await rt.cleanWorkDir(args.work_dir) : undefined
        // A Bot that joins a group with a folder works there from its first turn.
        const joining = add.bots.filter(bot => !room.members.includes(bot.id))
        if (moving && workDir !== room.workDir) {
          const members = [...room.members, ...joining.map(bot => bot.id)]
          await rt.approveFolder(exec, { path: workDir, sessions: members.map(id => room.sessions?.[id]).filter(Boolean), who: { en: `every member of "${room.name}"`, zh: `群聊「${room.name}」的成员` } })
        } else if (joining.length > 0) {
          const names = joining.map(bot => bot.name)
          await rt.approveFolder(exec, { path: room.workDir, sessions: joining.map(bot => room.sessions?.[bot.id]).filter(Boolean), who: { en: names.join(', '), zh: ` ${names.join('、')} ` } })
        }
        const { room: next, changes } = await rt.updateRoom(room.id, {
          name: args.name,
          notice: args.notice,
          mode: args.mode,
          admin,
          add: add.bots.map(bot => bot.id),
          remove: remove.bots.map(bot => bot.id),
          ...(moving ? { workDir: workDir ?? '' } : {}),
        }, self)
        return changes.length === 0 ? `Nothing changed in "${next.name}".` : `Updated "${next.name}": ${changes.join('; ')}.`
      } catch (failure) {
        return `Could not update "${room.name}": ${failure.message}`
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'delete_group',
    description: 'Main Bot only. Delete a group chat; its history is archived. Only when the user asks.',
    parameters: { group: GROUP_REF },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (!rt.isMain(self)) return 'Only a Main Bot can delete group chats.'
      const { room, error } = pickRoom(args.group, self)
      if (error) return error
      if (rt.roomBusy(room.id)) return `"${room.name}" is in the middle of a round. Delete it after the round ends.`
      await rt.deleteRoom(room.id)
      return `Deleted "${room.name}". Its history is archived.`
    },
  }))

  // The same deletion as the sidebar's (roster.js deleteBot): its chat and memory are
  // archived, it leaves its groups, and whoever waits on it is told it was deleted.
  ctx.tools.register(defineTool({
    name: 'delete_bot',
    description: 'Main Bot only. Delete a Bot from the team; its chat and memory are archived and it leaves its groups. Only when the user asks for that Bot to be deleted.',
    parameters: {
      bot: { type: 'string', required: true, description: 'Exact Bot name from list_bots' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (!rt.isMain(self)) return 'Only a Main Bot can delete Bots.'
      const target = rt.findBot(args.bot)
      if (target === undefined) return `No Bot named ${args.bot}. Team: ${teamNames()}`
      if (target.id === self) return 'You cannot delete yourself.'
      if (rt.isMain(target.id)) return `${target.name} is a Main Bot. The user can delete it in its settings after removing its Main Bot role.`
      if (target.private === true) return `${target.name} is a private Bot. Only the user can delete it, in its settings.`
      try {
        await rt.deleteBot(target.id)
      } catch (failure) {
        return `Could not delete ${target.name}: ${failure.message}`
      }
      return `Deleted ${target.name}. Its chat and memory are archived.`
    },
  }))

  // post_to_group's `steps`: lists of member names, checked against the group and the
  // message's @ calls, as Bot ids. Undefined when absent, or when it names fewer than two.
  const stepsOf = (raw, room, self, named, spans) => {
    if (raw === undefined || raw === null) return {}
    if (!Array.isArray(raw)) return { error: 'steps is a list of steps, each a list of member names, e.g. [["小满", "苏木"], ["陆离"]].' }
    if (spans.some(span => span.all)) return { error: 'steps names who works in which step, so call those members by name, not with @all.' }
    const bots = room.members.map(rt.botOf).filter(Boolean)
    const find = name => bots.find(bot => bot.name.toLowerCase() === String(name ?? '').trim().replace(/^@/, '').toLowerCase())
    const steps = []
    const seen = new Set()
    const unknown = []
    const twice = []
    // A member may be in several steps (develop, review, then the developer pushes),
    // not twice in one.
    for (const entry of raw) {
      const step = []
      for (const name of Array.isArray(entry) ? entry : [entry]) {
        const bot = find(name)
        if (bot === undefined || bot.id === self) unknown.push(String(name))
        else if (step.includes(bot.id)) twice.push(bot.name)
        else {
          seen.add(bot.id)
          step.push(bot.id)
        }
      }
      if (step.length > 0) steps.push(step)
    }
    if (unknown.length > 0) return { error: `${unknown.join(', ')} ${unknown.length === 1 ? 'is not a member' : 'are not members'} of "${room.name}" you can call. steps takes the exact names of the group's other members.` }
    if (twice.length > 0) return { error: `${[...new Set(twice)].join(', ')} ${twice.length === 1 ? 'is' : 'are'} in one step twice; a member is named once in a step (it may be in another step too).` }
    const inSteps = [...seen]
    const uncalled = inSteps.filter(id => !named.includes(id)).map(id => rt.botOf(id).name)
    if (uncalled.length > 0) return { error: `steps names ${uncalled.join(', ')}, but your message does not call ${uncalled.length === 1 ? 'it' : 'them'}. Write ${uncalled.map(name => `"@${name}"`).join(', ')} in the message too, so the group sees who is called.` }
    const outside = named.filter(id => !seen.has(id)).map(id => rt.botOf(id)?.name).filter(Boolean)
    if (outside.length > 0) return { error: `your message calls ${outside.map(name => `@${name}`).join(', ')}, but steps does not name ${outside.length === 1 ? 'it' : 'them'}. Put ${outside.length === 1 ? 'it' : 'them'} in a step, or write the name without "@" to only mention ${outside.length === 1 ? 'it' : 'them'}.` }
    return inSteps.length > 1 ? { steps } : {}
  }

  postTool = defineTool({
    name: 'post_to_group',
    description: 'Post a message into a group chat as yourself. A Main Bot may post into any group, any other Bot into a group it is in. A Main Bot\'s or the group admin\'s post starts a round: members reply in the group, where the user reads them. Another member\'s post calls only the members it names with "@Name"; without one it is only written into the group. Members you call in one post work one after another by default, in the order you name them: each starts once the one before has finished its part, background work included, and reads what came before it in the group. Hand out one request in one post: when some members can work at the same time and someone must wait for them (two parts side by side, then a review of both, then the push), write it as steps, not as "together" now and a second post once they are back; the second post costs you a turn and leaves the group waiting on you in between.',
    parameters: {
      group: GROUP_REF,
      message: { type: 'string', description: 'What to say; write "@Name" to choose who answers, and a name without "@" to only mention a member. With parts, only what you add for everyone' },
      parts: {
        type: 'array',
        description: 'The work, one entry per member: to (exact member name), what (its part, self-contained), done_when (what it hands back that counts as done), after (names of members whose parts must be back first), limit_min (minutes). Qiao writes the post from them, "@Name" for each; members without after start together.',
        items: { type: 'object', additionalProperties: true, properties: { to: { type: 'string' }, what: { type: 'string' }, done_when: { type: 'string' }, after: { type: 'array', items: { type: 'string' } }, limit_min: { type: 'integer' } } },
      },
      goal: GOAL_PARAM,
      task: TASK_PARAM,
      tell_user: TELL_USER_PARAM,
      report_back: { type: 'boolean', description: 'Also send the members\' replies back to you as a new message when the round ends' },
      order: {
        type: 'string',
        enum: ['sequence', 'together'],
        description: 'Only when you call several members. "sequence" (default): one after another, in the order you name them, for work where each builds on the one before (develop, then review, then release). "together": all start at once and do not see each other\'s replies until they post, only when nobody in the request waits for them. When anyone must wait for their parts (a review, a push, a release), use steps instead.',
      },
      steps: {
        type: 'array',
        description: 'Who works in which step, as lists of exact member names. Use it whenever a request has parts that run at the same time and parts that wait for them, e.g. "小满 changes the code while 苏木 researches, then 陆离 reviews both, then 小满 pushes": [["小满", "苏木"], ["陆离"], ["小满"]]. Members of one step start at the same time; each step starts once every member of the step before has finished, background work included, and members outside the steps do not hold it up. A member may be in more than one step, as the developer who pushes at the end above. Name every member in steps with "@Name" in the message too. Overrides order.',
        items: { type: 'array', items: { type: 'string' } },
      },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      const sender = rt.botOf(self)
      if (sender === undefined) return 'Only Bots on the team can use post_to_group.'
      const { room, error } = pickRoom(args.group, self)
      if (error) return error
      // An ordinary member's post calls only the members it names (openingSpeakers).
      const member = !rt.isMain(self) && !rt.isAdminOf(room, self)
      const info = rt.live.get(exec.agent?.id)?.info
      // Qiao (Bot spec §39.5): with the task sheet on, a Main Bot's words in a group only mention,
      // so it hands work out there with this tool, also while it speaks there.
      if (info?.role === 'room' && info.roomId === room.id) return `You are speaking in "${room.name}" right now. Write your message as your reply instead.`
      let text = absoluteLinks(String(args.message ?? '').trim(), rt.sessionFolder?.(exec.agent?.session ?? exec.agent))
      const roomBots = room.members.map(rt.botOf).filter(Boolean)
      let stepsArg = args.steps
      // Qiao (Bot spec §39.5, qiao/dispatch.js): the work goes out as parts, which the host writes
      // into the post; with the task sheet on, the parts are checked first.
      const qiaoSheet = rt.qiaoDispatchCheck?.({ tool: 'post_to_group', args, exec, sender, room, calls: mentionSpans(text, roomBots).filter(span => span.bot && span.bot.id !== self) }) ?? {}
      if (qiaoSheet.refuse !== undefined) refuse(qiaoSheet.refuse)
      const qiaoParts = qiaoSheet.parts
      if (qiaoParts !== undefined) {
        const composed = composeParts(text, qiaoParts)
        text = composed.text
        stepsArg = composed.steps
      }
      if (text === '') return 'Write a message to post.'
      let spans = mentionSpans(text, roomBots)
      let named = [...new Set(spans.flatMap(span => (span.bot && span.bot.id !== self ? [span.bot.id] : [])))]
      // Qiao: one piece of work runs once (qiao/one-run.js). A member that already works on this
      // request elsewhere is not called here: a repeat is dropped, anything else goes to it there.
      const elsewhere = named.map(id => ({ bot: rt.botOf(id), ...rt.qiaoRunsElsewhere?.({ exec, lead: sender, target: rt.botOf(id), text, place: { roomId: room.id } }) })).filter(entry => entry.where !== undefined)
      const notes = []
      if (elsewhere.length > 0) {
        const out = elsewhere.map(entry => entry.bot.id)
        const original = text
        text = uncall(text, out, roomBots)
        if (Array.isArray(stepsArg)) {
          const gone = name => out.some(id => rt.botOf(id)?.name.toLowerCase() === String(name ?? '').trim().replace(/^@/, '').toLowerCase())
          stepsArg = stepsArg.map(entry => (Array.isArray(entry) ? entry : [entry]).filter(name => !gone(name))).filter(entry => entry.length > 0)
        }
        spans = mentionSpans(text, roomBots)
        named = named.filter(id => !out.includes(id))
        for (const entry of elsewhere) {
          if (entry.repeat) {
            notes.push(`${entry.bot.name} was not called: it already works on this in ${entry.label}${entry.why === 'turn' ? ', where you sent it in this turn' : ''}, and a second copy here would run the same work twice. It answers there.`)
            continue
          }
          // The supplement, without the calls meant for this group.
          const others = named.concat(out).filter(id => id !== entry.bot.id)
          const words = uncall(original, others, roomBots)
          const sent = entry.where.roomId === undefined
            ? await messageBotTool.execute({ to: entry.bot.name, message: uncall(words, [entry.bot.id], roomBots) }, { ...exec, qiaoOneRunHop: true })
            : await postTool.execute({ group: rt.roomOf(entry.where.roomId)?.name, message: words }, { ...exec, qiaoOneRunHop: true })
          notes.push(`${entry.bot.name} already works on this request in ${entry.label}, so your words went there instead of calling it here: ${sent}`)
        }
        if (named.length === 0) {
          const only = `Not posted in "${room.name}". ${notes.join(' ')}`
          // Only repeats: nothing was sent anywhere, as a refused call shows.
          if (elsewhere.every(entry => entry.repeat)) refuse(only)
          return only
        }
      }
      const { steps, error: stepsError } = stepsOf(stepsArg, room, self, named, spans)
      if (stepsError) return `Not posted: ${stepsError}`
      // Several members called in one post hand the work on, one after another, unless
      // the poster asks for them together or in steps (groups.js openingCall). Before
      // 2026-11-08 they all started at once: the releaser got ready, ended its turn to wait
      // for the review, and was never called again.
      const sequence = steps === undefined && named.length > 1 && args.order !== 'together' && !spans.some(span => span.all)
      // Qiao: a member runs the work from its conversation in the group (qiao/group-self-edits.mjs).
      const inGroup = room.members.includes(self) && worksOf(exec).find(id => rt.ownsWork(self, id)) === undefined
      const reportBack = args.report_back === true && !inGroup
      if (member && reportBack && named.length === 0) {
        return 'Nobody would answer: your post only calls the members you name. Write "@Name" for each member who should answer, or post without report_back.'
      }
      const qiaoPause = await rt.qiaoGroupPost?.(room, self, exec) ?? {}
      // Qiao: repeats, loops and posts nobody answers stop here (qiao/group-post-budget.js).
      const budget = rt.qiaoGroupPostBudget?.(room, self, text, { user: qiaoPause.release === 'user' }) ?? {}
      if (budget.refused) return `Not posted. ${budget.message}`
      const long = await rt.attachLong(text, `Post from ${sender.name}.txt`)
      if (long === undefined) return tooLong(text)
      // Replies the poster waits for, while it works on what a Bot asked it for, are
      // work handed on for that request (handoffs.js).
      const work = reportBack ? worksOf(exec).find(id => rt.ownsWork(self, id)) : undefined
      const sub = work === undefined ? undefined : randomUUID()
      if (sub !== undefined) rt.openWork(sub, { from: self, room: room.id, parent: work })
      // Qiao (Bot spec §39.5): a Main Bot that hands the user's request on from its own chat
      // makes the request the task of what it hands out from the start (qiao/flow.js), so the
      // rows the post opens belong to it, also when a running round takes the post in at once.
      if (rt.isMain(self) && named.length > 0 && rt.chatOwners?.get(exec.agent?.id) === self) {
        rt.qiaoDispatchPick?.(exec, qiaoSheet)
        rt.qiaoRootWork?.(exec)
      }
      // Qiao (Bot spec §39.5): each part is a row of its own, behind the member's open one.
      // A part whose `after` names an earlier row of the task still open waits for that row.
      if (qiaoParts !== undefined) rt.qiaoPartsPosting?.(room.id, self, named.filter(id => qiaoParts.some(part => part.to === rt.botOf(id)?.name)), Object.fromEntries(qiaoParts.filter(part => part.waitRows?.length > 0).map(part => [rt.findBot(part.to)?.id, part.waitRows]).filter(([id]) => id !== undefined)))
      // Qiao (group @ to people, qiao/mentions.js): the post's own id, which its line carries into the log.
      const mentionAsk = rt.qiaoMentionAsk?.(room, text)
      try {
        // Qiao: posted in the user's own work, into this group or any other: its calls are the user's.
        await rt.postToRoom(room, sender, long.text, { dispatch: true, ...(rt.qiaoOwnerTurn?.(exec.agent?.id) === true ? { qiaoOwner: true } : {}), ...(mentionAsk ? { mentionAsk } : {}), ...(named.length > 0 || qiaoParts !== undefined ? { handsOut: true } : {}), ...(qiaoParts !== undefined ? { parts: true } : {}), ...(qiaoPause.release ? { release: qiaoPause.release } : {}), ...(reportBack ? { reportBack: true } : {}), ...(member ? { member: true } : {}), ...(sequence ? { sequence: true } : {}), ...(steps ? { steps } : {}), ...(sub ? { sub } : {}), ...(long.length ? { length: long.length } : {}) }, long.files)
      } catch (failure) {
        if (sub !== undefined) rt.dropWork(sub)
        return `Could not post in "${room.name}": ${failure.message}`
      }
      budget.charge?.()
      if (rt.isMain(self)) rt.qiaoNoteGroupPost?.(exec, room, named)
      // Each member it calls has its row from now on (qiao/steps.js), with the turn that called it,
      // and what its part says (parts).
      const partOf = id => qiaoParts?.find(part => part.to === rt.botOf(id)?.name)
      for (const id of named) {
        const part = partOf(id)
        rt.qiaoGroupCalled?.(room, id, { by: self, via: exec.agent?.id, ...(part !== undefined ? { spec: { what: part.what, ...(part.doneWhen ? { doneWhen: part.doneWhen } : {}), limitMin: limitOf(part.limitMin, part.what, part.doneWhen), parts: true } } : {}) })
      }
      if (named.length > 0) rt.qiaoDispatchSent?.(exec, qiaoSheet, sender)
      for (const id of named) rt.qiaoNoteSent?.({ exec, lead: sender, target: rt.botOf(id), text, place: { roomId: room.id } })
      // Qiao (rule packs §19 2a): colleagues it names are people of this group, not nobody.
      const people = rt.qiaoRoomPeople?.(room.id) ?? []
      const colleagues = people.length === 0 ? [] : [...new Set(mentionSpans(text, [...roomBots, ...people.map(person => ({ name: person.name, person }))]).flatMap(span => (span.bot?.person ? [span.bot.person.name] : [])))]
      const toPeople = colleagues.length === 0 ? '' : ` ${colleagues.join(', ')} ${colleagues.length === 1 ? 'is a colleague' : 'are colleagues'} of the user in "${room.name}" (people, not Bots): they read it there, and no Bot answers for them.`
      // Qiao (group @ to people, qiao/mentions.js): whom the "@"s reached, and an "@" that fits nobody.
      const mentioned = await rt.qiaoPostMentionNote?.(room, text, sender.name, mentionAsk) ?? ''
      if (member && named.length === 0) return `Posted in "${room.name}", where the user and its members read it.${toPeople || ' Nobody answers it: your post only calls the members you name with @Name.'}${mentioned}`
      if (named.length === 0 && toPeople !== '') return `Posted in "${room.name}".${toPeople}${mentioned}${qiaoPause.note ?? ''}${notes.length > 0 ? ` ${notes.join(' ')}` : ''}`
      const asker = sub === undefined ? undefined : rt.botOf(state.works[work]?.from)?.name
      const waits = asker ? ` End your turn when you have handed on everything: the replies bring you back to this work, and your answer goes to ${asker} once all of it is back.` : ''
      const turns = steps ? ` ${steps.map(ids => ids.map(id => rt.botOf(id)?.name).join(' + ')).join(' → ')} take it in steps: the members of a step at the same time, each step once the one before is done.` : sequence ? ` ${named.map(id => rt.botOf(id)?.name).filter(Boolean).join(' → ')} take it one after another, in that order.` : ''
      return `Posted in "${room.name}".${turns} Members reply there, where the user reads them${reportBack ? '; their replies also come back to you as a new message when the round ends' : inGroup && !member ? '. You are in this group: you take part from your own conversation there, which the round calls on, so the replies do not come back here. Do not review or answer the members from here; for a post from your own chat you hear here how the work ended once the group is done' : ', and nothing comes back to you'}.${mentioned}${waits}${qiaoPause.note ?? ''}${notes.length > 0 ? ` ${notes.join(' ')}` : ''}`
    },
  })
  ctx.tools.register(postTool)

  ctx.tools.register(defineTool({
    name: 'ask_user',
    description: 'Show the user a short multiple-choice question card where you are, your own chat or a group chat (the user can also type their own answer). Calling it ends your turn; the chosen answer arrives later as the user\'s next message.',
    parameters: {
      question: { type: 'string', required: true, description: 'One short question' },
      options: {
        type: 'array',
        required: true,
        description: 'Two to four answers',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            label: { type: 'string', required: true, description: 'Short answer shown on the option' },
            description: { type: 'string', description: 'Optional one-line explanation under the label' },
            // Qiao: an option already ticked when the card shows (the team card of qiao/team-setup.js).
            selected: { type: 'boolean', description: 'Shown already chosen; the user can untick it' },
          },
        },
      },
      detail: { type: 'string', description: 'Optional one-line context shown under the question' },
      multiSelect: { type: 'boolean', description: 'Allow choosing several options' },
      // Qiao: every card has the field now (远山 12-15); kept so older calls still validate.
      allowCustom: { type: 'boolean', description: 'Not needed: every card has a field for an answer in the user\'s own words' },
      teamPlan: { type: 'boolean', description: 'True only for a card that proposes a team to build: one option per Bot, each selected' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const id = exec.agent?.id
      // Qiao: in a group the card shows in the group, where the user answers it as a group
      // message to this Bot; the work posted there waits for it (qiao/group-work.js).
      const seat = rt.groupOwners.get(id)
      if (seat === undefined && !rt.chatOwners.has(id)) return `Only Bots on the team can use ask_user. Use ${BLOCKING_QUESTION_TOOL} if it is available in this session, or ask the user in your reply.`
      const options = (Array.isArray(args.options) ? args.options : [])
        .map(option => (typeof option === 'string' ? { label: option } : option ?? {}))
        .map(option => ({
          label: String(option.label ?? '').trim(),
          ...(option.description ? { description: String(option.description).trim() } : {}),
          ...(option.selected === true ? { selected: true } : {}),
        }))
        .filter(option => option.label !== '')
        .slice(0, 6)
      if (options.length === 0) return 'Give at least one option.'
      // A hidden Bot-to-Bot turn shows none of its calls, so its card goes to the
      // composer dock, which takes questions without a call.
      const turn = rt.live.get(id)?.turn
      const hidden = seat !== undefined || (turn !== undefined && (state.exchangeTurns[id] ?? []).includes(turn))
      // Qiao: in a shared group, work a colleague started asks that colleague too (qiao/room-members.js).
      const startedBy = seat ? rt.qiaoMemberInitiator?.(id)?.member : undefined
      state.questions[id] = {
        id: randomUUID(),
        ...(seat ? { roomId: seat.roomId, botId: seat.botId } : {}),
        ...(startedBy ? { member: { account: startedBy.account, name: startedBy.name } } : {}),
        ...(exec.callId && !hidden ? { callId: exec.callId } : {}),
        question: String(args.question ?? '').trim(),
        ...(args.detail ? { detail: String(args.detail).trim() } : {}),
        options,
        multiSelect: args.multiSelect === true,
        ...(args.allowCustom === true ? { allowCustom: true } : {}),
        ...(args.teamPlan === true && seat === undefined ? { teamPlan: true } : {}),
        askedAt: Date.now(),
      }
      await rt.save()
      exec.concludeTurn?.()
      if (seat) return 'The card is in the group; the user\'s answer arrives as their message there to you. Nothing in the group goes on without it, so do not ask again meanwhile.'
      return 'The card is on screen; the user\'s answer arrives as their next message.'
    },
  }))

  // Scoped per Bot session, not global: another plugin's global show_view serves
  // the sessions ds-bot does not own, while this one shadows it inside them.
  const showViewTool = defineTool({
    name: 'show_view',
    description: showViewDescription({ where: 'your own chat' }),
    parameters: showViewParameters,
    output,
    async execute(args, exec) {
      await rt.load()
      const id = exec.agent?.id
      if (rt.groupOwners.has(id)) return 'View cards only work in your own chat. In a group, ask in your message instead.'
      if (!rt.chatOwners.has(id)) return `Only Bots on the team can use show_view. Use ${BLOCKING_QUESTION_TOOL} if it is available in this session, or ask the user in your reply.`
      const checked = checkShownView(args.title, args.view)
      if (checked.error !== undefined) return checked.error
      const title = checked.title
      const view = checked.view
      if (!checked.interactive && args.await_reply === true) return 'This view has nothing to submit; call show_view with await_reply: false.'
      if (checked.interactive && args.await_reply === false) return 'This view has controls to submit, so it waits for the user\'s answer; call show_view without await_reply: false.'
      const awaitReply = args.await_reply ?? checked.interactive
      if (!awaitReply) return 'The view is on screen.'
      // A hidden Bot-to-Bot turn shows none of its calls, so its card goes to the
      // composer dock, which takes a card without a call.
      const turn = rt.live.get(id)?.turn
      const hidden = turn !== undefined && (state.exchangeTurns[id] ?? []).includes(turn)
      state.views[id] = {
        id: randomUUID(),
        ...(exec.callId && !hidden ? { callId: exec.callId } : {}),
        title,
        view,
        askedAt: Date.now(),
      }
      await rt.save()
      exec.concludeTurn?.()
      return 'The view is on screen; the user\'s answer arrives as their next message.'
    },
  })

  // ds-bot registers show_view in the agent's own scope so it answers even in a
  // group — where it only refuses — instead of a global registration falling to
  // another plugin. The agent ctx carries the session.
  // A seat in a group does not get it (tool-scope.js). restrict() cannot reach a scoped
  // tool, and dsh 0.3.0 dropped register's step-time `when` (still passed for 0.2.2), so
  // the registration itself comes and goes: checked when the Agent is made and on each
  // delivery (resolveAgent), the same calls that hide the unused tools.
  const scopedTools = new WeakMap()
  const shareBotTools = (agent) => {
    if (agent === undefined || !rt.isBotSession(agent.session?.id)) return
    if (typeof agent.ctx?.tools?.register !== 'function') return
    const seat = (id) => rt.groupOwners?.has(id) === true
    const want = !seat(agent.session?.id)
    const registered = scopedTools.get(agent)
    try {
      if (want && registered === undefined) {
        const off = agent.ctx.tools.register(showViewTool, { when: ({ agent: step } = {}) => !seat(step?.session?.id ?? step?.id ?? agent.session?.id) })
        scopedTools.set(agent, typeof off === 'function' ? off : () => {})
      } else if (!want && registered !== undefined) {
        scopedTools.delete(agent)
        registered()
      }
    } catch (error) {
      rt.warn('ds-bot: scoping show_view for %s failed: %s', agent.session?.id, error)
    }
  }

  // dsh's own question tool holds the turn open until the user answers, and every
  // message from another Bot or a group round queues behind it. Bot Sessions ask
  // through ask_user instead, so the tool is taken out of their tool list, as are the
  // goal tools.
  const hiddenTools = new WeakSet()
  const hideBotUnusedTools = (agent) => {
    shareBotTools(agent)
    if (agent === undefined || hiddenTools.has(agent) || !rt.isBotSession(agent.session?.id)) return
    if (typeof agent.ctx?.tools?.restrict !== 'function') return
    try {
      // restrict() throws on a name this profile does not serve.
      const served = new Set(toolNames(ctx.tools, agent))
      const deny = HIDDEN_TOOLS.filter(name => served.has(name))
      if (deny.length === 0) return
      agent.ctx.tools.restrict({ deny })
      hiddenTools.add(agent)
    } catch (error) {
      rt.warn('ds-bot: %s stay in the tool list of %s: %s', HIDDEN_TOOLS.join(', '), agent.session?.id, error)
    }
  }
  // A new Bot, part, or group Session gets its Agent before ds-bot records it, so the
  // recording path resolves it again once the session is known as a Bot's; meanwhile
  // the guard refuses the question tool in any Bot Session, and a goal made there is
  // blocked.
  ctx.tools.guard(exec => (exec.name === BLOCKING_QUESTION_TOOL && rt.isBotSession(exec.agent?.id)
    ? `Bots cannot use ${BLOCKING_QUESTION_TOOL}. Ask with ask_user in your own chat, or ask in your reply.`
    : undefined))
  // Creation waits for this listener, so the Agent's first step already lacks the tool.
  ctx.on('agent/created', async ({ agent }) => {
    try {
      await rt.load()
      hideBotUnusedTools(agent)
    } catch (error) {
      rt.warn('ds-bot: hiding %s on agent/created failed: %s', HIDDEN_TOOLS.join(', '), error)
    }
  })

  // The /goal command stays open in every Session, so a goal started in a Bot chat or a
  // group is blocked at once; DSH's round driver then starts no round for it.
  let goals = null
  const attachGoals = (sub) => {
    const own = sub.goals
    goals = own
    sub.effect(() => () => { if (goals === own) goals = null }, 'ds-bot: goal service')
  }
  if (typeof ctx.inject === 'function') ctx.inject(['goals'], attachGoals)
  else if (ctx.get?.('goals') !== undefined) attachGoals({ goals: ctx.get('goals'), effect: (execute, label) => ctx.effect(execute, label) })
  const blockGoal = async (sessionId) => {
    const service = goals
    if (service === null) return
    try {
      const agent = await rt.resolveAgent(sessionId)
      const goal = service.get(agent)
      if (goal?.phase !== 'active') return
      service.block(agent, { id: goal.id, revision: goal.revision }, { code: 'not-supported', message: GOAL_REFUSAL })
    } catch (error) {
      rt.warn('ds-bot: blocking the goal in %s failed: %s', sessionId, error)
    }
  }
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'goal/change' || event.data?.goal?.phase !== 'active') return
    const id = session?.id
    if (!rt.isBotSession(id) && rt.roomOf(id) === undefined) return
    // block() appends to the same log, so it waits until every listener has seen this change.
    setTimeout(() => void blockGoal(id), 0)
  })

  ctx.tools.register(defineTool({
    name: 'list_capabilities',
    description: 'List shared MCP servers, skills, and packs, plus which ones reach you.',
    parameters: {},
    output,
    async execute(_args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      const bot = rt.botOf(self)
      const items = Object.values(state.capabilities?.items ?? {})
      if (items.length === 0) return 'No shared capabilities are saved yet.'
      const statuses = bot ? rt.capabilityStatusesView()[bot.id] ?? {} : {}
      const global = rt.capabilityGlobalStatusesView()
      const lines = items.map(item => {
        const everyone = isGlobalCapability(item)
        const extra = item.kind === 'pack' ? `; includes ${(item.items ?? []).join(', ') || 'nothing'}`
          : item.kind === 'mcp' && item.off === true ? '; turned off by the user in Extensions: not running, do not use it'
          : item.kind === 'mcp' && item.transport === 'stdio' ? `; ${item.approved ? 'allowed' : 'needs user approval'}` : ''
        const itemStatus = everyone ? global[item.name] : statuses[item.name]
        const state = itemStatus ? ` (${itemStatus.state}${itemStatus.error ? `: ${itemStatus.error}` : ''})` : ''
        const status = everyone ? `; available in every Session${state}`
          : bot?.capabilities?.includes(item.name) ? `; attached to you${state}`
          : item.kind === 'mcp' ? '; only for the Bots it is attached to' : ''
        return `- ${item.name} (${item.kind})${item.description ? ` — ${item.description}` : ''}${extra}${status}`
      })
      return ['Shared capabilities:', ...lines].join('\n')
    },
  }))
  ctx.tools.register(defineTool({
    name: 'save_capability',
    description: 'Create or update a shared MCP server, skill, or pack. A new MCP server is available in every Session (plain chats and all Bots) unless scope is "bots". Changes apply from the next message.',
    parameters: {
      name: { type: 'string', required: true, description: 'Lowercase letters, digits, and single hyphens, up to 32 characters; "github" is reserved' },
      kind: { type: 'string', required: true, enum: ['mcp', 'skill', 'pack'] },
      scope: { type: 'string', enum: ['all', 'bots'], description: 'MCP only: "all" (default for a new server) mounts it for every Session; "bots" only for the Bots it is attached to' },
      description: { type: 'string', description: 'What this capability provides' },
      transport: { type: 'string', enum: ['stdio', 'streamable-http'], description: 'How to reach an MCP server: a local command or an HTTP URL' },
      command: { type: 'string', description: 'Program that starts a local MCP server' },
      args: { type: 'array', items: { type: 'string' }, description: 'Arguments for command' },
      env: { type: 'object', additionalProperties: true, description: 'Environment variables for command; write $DSH_SECRET_<NAME> to insert a saved secret instead of the value' },
      url: { type: 'string', description: 'MCP server URL; write $DSH_SECRET_<NAME> in the path or query to insert a saved secret, URL-encoded. Prefer headers for keys' },
      headers: { type: 'object', additionalProperties: true, description: 'HTTP headers; write $DSH_SECRET_<NAME> to insert a saved secret instead of the value' },
      content: { type: 'string', description: 'Skill instructions' },
      items: { type: 'array', items: { type: 'string' }, description: 'MCP server and skill names in the pack' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      const botId = rt.botOf(self) ? self : undefined
      try {
        const item = await rt.capabilitySave(args, { botId })
        const approval = item.kind === 'mcp' && item.transport === 'stdio' && !item.approved
          ? ' The user must allow this MCP server on the Qiao Extensions page before it can work.'
          : ''
        const reach = isGlobalCapability(item)
          ? 'Every Session can use it from its next message.'
          : 'Bots with it attached use the change from their next message.'
        return `Saved ${item.name}. ${reach}${approval}`
      } catch (error) { return error.message }
    },
  }))
  // Agent mode's one way into the capability library (Bots keep save_capability; tool-scope.js hides this
  // one from them): a new local-command MCP server for every Session, nothing else. It cannot overwrite,
  // add an HTTP server (those take effect without an approval), touch skills or packs, or pass env.
  // The user confirms on a card in the chat (dsh-qiao-confirm's qiao.confirm); "add" saves it allowed, as
  // the Extensions page does. Without the card service, or when nobody answers, it is saved waiting for
  // approval on the Extensions page.
  ctx.tools.register(defineTool({
    name: 'add_mcp_server',
    description: 'Add a local-command (stdio) MCP server for every Session. The user confirms it on a card in this chat; its tools are usable from the next message. Only adds a new server: it cannot change or remove one, add an HTTP server, or set environment variables. Do not look for other ways into Qiao\'s settings.',
    parameters: {
      name: { type: 'string', required: true, description: 'Lowercase letters, digits, and single hyphens, up to 32 characters, e.g. context7' },
      command: { type: 'string', required: true, description: 'Program that starts the MCP server (absolute path or a command on PATH such as npx)' },
      args: { type: 'array', items: { type: 'string' }, description: 'Arguments for command' },
      description: { type: 'string', description: 'One line on what it provides' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      let name
      try {
        name = validateCapabilityName(args.name)
      } catch (error) { return error.message }
      const command = String(args.command ?? '').trim()
      if (command === '') return 'Give the program that starts the MCP server.'
      const list = Array.isArray(args.args) ? args.args.map(arg => String(arg)) : []
      if (state.capabilities?.items?.[name] !== undefined) return `A capability named ${name} exists already. Pick another name, or ask the user to delete the old one under Extensions.`
      const confirm = globalThis[Symbol.for('qiao.confirm')]
      let choice = 'unavailable'
      if (typeof confirm?.ask === 'function') {
        try {
          choice = await confirm.ask({ agent: exec.agent, topic: 'mcp-add', fields: { name, command, args: list.join(' ') }, signal: exec.signal })
        } catch { choice = 'unavailable' }
      }
      if (choice === 'cancel') return 'The turn was stopped before the user answered; nothing was added.'
      if (choice === 'deny') return `The user chose not to add ${name}. Nothing was saved; do not look for another way to add it.`
      const allowed = choice === 'allow'
      try {
        // ui: true is the Extensions page's own save (allowed at once); otherwise an agent save, waiting for approval.
        await rt.capabilitySave({ name, kind: 'mcp', transport: 'stdio', scope: 'all', command, args: list, description: args.description }, allowed ? { ui: true, createOnly: true } : { createOnly: true })
      } catch (error) { return error.message }
      if (allowed) return `Added ${name}. Every Session can use its tools from the next message; tell the user to start a new message (or a new Session) to use them.`
      const why = choice === 'timeout' ? 'Nobody answered the card in time, so' : 'This Qiao cannot show a confirmation card, so'
      return `${why} ${name} was saved waiting for approval: tell the user to open Extensions → MCP servers and click Allow on ${name}.`
    },
  }))
  ctx.tools.register(defineTool({
    name: 'delete_capability',
    description: 'Remove a shared capability and detach it from every Bot and pack.',
    parameters: { name: { type: 'string', required: true } },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      try {
        await rt.capabilityDelete(args.name, { botId: rt.botOf(self) ? self : undefined })
        return `Deleted ${args.name}; it was removed from every Bot and pack. The change applies from their next message.`
      } catch (error) { return error.message }
    },
  }))
  for (const [name, endpoint, verb] of [['attach_capability', 'attach', 'Attached'], ['detach_capability', 'detach', 'Detached']]) {
    ctx.tools.register(defineTool({
      name,
      description: `${verb} a shared capability to yourself, or to another Bot if you are a Main Bot.`,
      parameters: {
        name: { type: 'string', required: true, description: 'Capability name from list_capabilities' },
        bot: { type: 'string', description: 'Optional Bot name; only a Main Bot may change another Bot' },
      },
      output,
      async execute(args, exec) {
        await rt.load()
        const self = rt.selfOf(exec.agent?.id)
        if (!rt.botOf(self)) return `Only Bots on the team can use ${name}.`
        try {
          const result = await rt.changeCapabilityAttachment(endpoint, args, self)
          const attached = rt.own(state.capabilities.items, args.name)
          const members = attached?.kind === 'pack'
            ? (attached.items ?? []).map(child => rt.own(state.capabilities.items, child)).filter(Boolean)
            : attached ? [attached] : []
          const approvals = members
            .filter(item => item.kind === 'mcp' && item.transport === 'stdio' && item.approved !== true)
            .map(item => ` The user must allow ${item.name} in Qiao settings before it can work.`)
            .join('')
          return `${verb} ${args.name} ${args.bot ? `to ${result.bot}` : 'to yourself'}. Changes apply from ${result.bot}'s next message.${endpoint === 'attach' ? approvals : ''}`
        } catch (error) { return error.message }
      },
    }))
  }

  Object.assign(rt, { pickRoom, hideBotUnusedTools })
}

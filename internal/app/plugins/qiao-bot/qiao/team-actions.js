// What a Bot did with the team, for its chat: messaging another Bot, creating one,
// making or changing a group chat, posting in one, stopping a Bot or a group's work, withdrawing queued work, continuing a paused group, changing a Bot's
// settings, deleting a Bot. Qiao's Bot page hides tool calls, so the Bot that acted showed nothing,
// while the one it reached shows "… sent a message". Each such call that succeeded
// becomes an `action` chat item the page draws as a one-line record, like those.
// A tool that refuses answers with a sentence, not an error, so success is read from
// the start of its answer. The feed hands the chat one event at a time, so a call
// is kept here until its result comes.
const TOOLS = new Set(['message_bot', 'create_bot', 'create_group', 'update_group', 'post_to_group', 'stop_bot', 'stop_group', 'drop_queued', 'stop', 'update_bot', 'delete_bot', 'delete_group', 'message_remote_bot'])
const SUCCESS = {
  message_bot: /^(Delivered to|Queued for) /,
  create_bot: /^Created (?!group )/,
  create_group: /^Created group "/,
  update_group: /^Updated "/,
  post_to_group: /^Posted in "/,
  stop_bot: /^Stopped (?!work in ")/,
  stop_group: /^Stopped work in "/,
  drop_queued: /^Dropped the queued work of /,
  stop: /^Dropped the queued work of /,
  update_bot: /^Updated (?!")/,
  delete_bot: /^Deleted (?!")/,
  delete_group: /^Deleted "/,
  message_remote_bot: /^(Delivered to .+ on |Waiting for .+ to allow the connection)/,
}
const CALLS_KEPT = 500
const EXCERPT_MAX = 60
const BOT_FIELDS = ['name', 'role', 'instructions', 'color', 'model', 'effort']

const parse = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
const quoted = text => /"([^"]*)"/.exec(text)?.[1] ?? null
const excerpt = text => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > EXCERPT_MAX ? `${flat.slice(0, EXCERPT_MAX)}…` : flat
}
const list = value => (Array.isArray(value) ? value.map(String) : typeof value === 'string' && value !== '' ? [value] : [])

/**
 * The `action` item for one team tool call that succeeded, or undefined.
 * @param lookup - `{ bot(ref) → { id, name } | undefined, room(ref) → { id, name } | undefined }`,
 *   so names and ids come from the team as it is when the chat is read.
 */
export function actionOf(tool, args, resultText, lookup) {
  if (!SUCCESS[tool]?.test(resultText)) return undefined
  const bot = ref => {
    const found = ref ? lookup.bot(ref) : undefined
    return found ? { botId: found.id, name: found.name } : ref ? { botId: null, name: String(ref) } : undefined
  }
  const names = refs => refs.map(ref => lookup.bot(ref)?.name ?? ref)
  const room = (ref) => {
    const found = ref ? lookup.room(ref) : undefined
    return found ? { roomId: found.id, room: found.name } : { roomId: null, room: ref ?? null }
  }
  switch (tool) {
    case 'message_bot': return { action: 'message', ...bot(args.to), text: excerpt(args.message) }
    // Work handed to a Bot on another computer (qiao/remote-work.js): its name is the one there.
    case 'message_remote_bot': {
      const delivered = /^Delivered to (.+) on (.+?)\. /.exec(resultText)
      // Waiting for that computer to connect first (§32.11.3): the page draws the card from live `handoffs`.
      const waiting = /^Waiting for (.+?) to allow the connection/.exec(resultText)
      const handoff = waiting ? /Hand-off id: ([\w-]+)\.\s*$/.exec(resultText)?.[1] : undefined
      return { action: 'remoteMessage', botId: null, name: delivered?.[1] ?? String(args.to ?? ''), computer: delivered?.[2] ?? waiting?.[1] ?? String(args.computer ?? ''), text: excerpt(args.message), ...(handoff ? { handoff } : {}) }
    }
    // Qiao picks the name when the call gives none (qiao/naming.js): read it from the answer.
    case 'create_bot': return { action: 'createBot', ...bot(args.name ?? /^Created (.+?)(?:, working in [^]*?)?\.(?:\s|$)/.exec(resultText)?.[1]) }
    case 'create_group': return { action: 'createGroup', ...room(quoted(resultText)), names: names(list(args.members)) }
    case 'update_group': {
      const where = room(quoted(resultText) ?? args.group)
      const added = names(list(args.add_members))
      const removed = names(list(args.remove_members))
      if (added.length > 0) return { action: 'addMembers', ...where, names: added, ...(removed.length > 0 ? { removed } : {}) }
      if (removed.length > 0) return { action: 'removeMembers', ...where, names: removed }
      return { action: 'updateGroup', ...where }
    }
    case 'post_to_group': return { action: 'post', ...room(quoted(resultText)), text: excerpt(args.message) }
    case 'stop_bot': return { action: 'stop', ...bot(args.bot) }
    case 'stop_group': return { action: 'stopGroup', ...room(quoted(resultText) ?? args.group) }
    // Qiao's stop (qiao/stop.js) is drop_queued that also ends what runs, unless keep_running.
    case 'stop': return { action: 'dropQueued', ...(args.everyone === true ? { botId: null, name: null, everyone: true } : args.group ? room(args.group) : bot(args.bot)), ...(args.keep_running === true ? {} : { stop: true }) }
    case 'drop_queued': return { action: 'dropQueued', ...(args.everyone === true ? { botId: null, name: null, everyone: true } : args.group ? room(args.group) : bot(args.bot)), ...(args.stop === true ? { stop: true } : {}) }
    case 'update_bot': return { action: 'updateBot', ...(args.bot ? bot(args.bot) : { botId: null, name: null, self: true }), changes: BOT_FIELDS.filter(field => args[field] !== undefined) }
    // The Bot is gone by the time the chat is read, so its name comes from the answer.
    case 'delete_bot': return { action: 'deleteBot', botId: null, name: /^Deleted (.+?)\. /.exec(resultText)?.[1] ?? String(args.bot ?? '') }
    case 'delete_group': return { action: 'deleteGroup', roomId: null, room: quoted(resultText) }
    default: return undefined
  }
}

export function install(rt) {
  const calls = new Map()
  const lookup = {
    bot: (ref) => {
      const bot = rt.findBot(String(ref))
      return bot ? { id: bot.id, name: bot.name } : undefined
    },
    room: (ref) => {
      const [room] = rt.findRooms(String(ref)) ?? []
      return room ? { id: room.id, name: room.name } : undefined
    },
  }
  const textOf = content => (Array.isArray(content) ? content : []).filter(part => part?.type === 'text').map(part => part.text).join('\n')

  rt.teamActionItem = (event) => {
    if (event?.type === 'tool/call') {
      const name = String(event.data?.name ?? '')
      if (TOOLS.has(name)) {
        const args = typeof event.data?.arguments === 'string' ? parse(event.data.arguments) : event.data?.arguments
        calls.set(String(event.data?.callId), { name, args: args ?? {} })
        if (calls.size > CALLS_KEPT) calls.delete(calls.keys().next().value)
      }
      return undefined
    }
    if (event?.type !== 'tool/result' || (event.surfaceOp !== undefined && event.surfaceOp !== 'append')) return undefined
    const message = event.data?.message
    const call = calls.get(String(message?.source?.callId ?? message?.toolCallId ?? ''))
    if (call === undefined || message?.isError === true) return undefined
    const action = actionOf(call.name, call.args, textOf(message?.content).trim(), lookup)
    return action === undefined ? undefined : { kind: 'action', ...action, time: event.time, ...(Number.isInteger(event.data?.turn) ? { turn: event.data.turn } : {}) }
  }
}

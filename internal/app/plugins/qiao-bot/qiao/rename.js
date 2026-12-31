// A Bot renamed (2026-11-08). Its id never changes, so being the Main Bot, its groups and
// its work stay; what goes stale is its old name written down elsewhere: a teammate's
// instructions ("报给小巧"), a group notice, a schedule's prompt, and "@小巧" in what a
// Bot writes next. "@" on that name used to call nobody, silently.
//
// - The old name is kept on the Bot (`formerNames`): findBot (store.js) and "@"
//   (shared/mentions.js callNames, and the client's callNamesOf) still reach it by
//   that name unless another Bot goes by it now.
// - Where the old name is still written is listed for the user in the Bot's settings
//   (`renamePending` → api `name-mentions`), who can have it replaced there (api
//   `replace-name`) or leave it. Memory and past chats are never rewritten.

const FORMER_MAX = 5
const excerpt = (text, name) => {
  const at = text.indexOf(name)
  if (at < 0) return ''
  const start = Math.max(0, at - 24)
  return `${start > 0 ? '…' : ''}${text.slice(start, at + name.length + 24).replace(/\s+/g, ' ')}${at + name.length + 24 < text.length ? '…' : ''}`
}

export function install(rt) {
  const { state } = rt

  // Taking a name another Bot had before makes it this Bot's alone.
  rt.qiaoNameTaken = (bot) => {
    const lower = bot.name.toLowerCase()
    for (const other of Object.values(state.bots)) {
      if (other.id === bot.id || !Array.isArray(other.formerNames)) continue
      other.formerNames = other.formerNames.filter(name => name.toLowerCase() !== lower)
      if (other.formerNames.length === 0) delete other.formerNames
    }
  }

  rt.qiaoRenamed = (bot, before) => {
    if (before === bot.name) return
    const lower = bot.name.toLowerCase()
    const kept = (bot.formerNames ?? []).filter(name => name.toLowerCase() !== lower && name.toLowerCase() !== before.toLowerCase())
    bot.formerNames = [...kept, before].slice(-FORMER_MAX)
    if (bot.formerNames.length === 0) delete bot.formerNames
    rt.qiaoNameTaken(bot)
    // Renamed back before the user looked: nothing to list.
    const from = bot.renamePending?.from ?? before
    if (from.toLowerCase() === lower) delete bot.renamePending
    else bot.renamePending = { from, at: Date.now() }
  }

  // Where the name the Bot had is still written.
  rt.qiaoNameMentions = async (id) => {
    const bot = rt.botOf(id)
    if (bot === undefined) throw new Error('Unknown Bot')
    const from = bot.renamePending?.from
    if (from === undefined) return { from: null, to: bot.name, places: [] }
    const places = []
    for (const other of Object.values(state.bots)) {
      if ((other.instructions ?? '').includes(from)) places.push({ key: `bot:${other.id}`, kind: 'bot', id: other.id, label: other.name, excerpt: excerpt(other.instructions, from) })
    }
    for (const room of Object.values(state.rooms)) {
      if ((room.notice ?? '').includes(from)) places.push({ key: `notice:${room.id}`, kind: 'notice', id: room.id, label: room.name, excerpt: excerpt(room.notice, from) })
      if (room.named && room.name.includes(from)) places.push({ key: `room:${room.id}`, kind: 'room', id: room.id, label: room.name, excerpt: room.name })
    }
    for (const task of await rt.scheduleMentions?.(from) ?? []) {
      places.push({ key: `schedule:${task.sessionId}:${task.id}`, kind: 'schedule', id: task.id, sessionId: task.sessionId, label: task.title, excerpt: excerpt(`${task.title}\n${task.prompt ?? ''}`, from) })
    }
    return { from, to: bot.name, places }
  }

  // Replace the old name with the new one in the places the user picked (`keys`, from
  // qiaoNameMentions); no keys only closes the list. Each change goes through the same
  // path as an edit in settings, so a teammate whose instructions change is told.
  rt.qiaoReplaceName = async (id, keys, actorId) => {
    const bot = rt.botOf(id)
    if (bot === undefined) throw new Error('Unknown Bot')
    const from = bot.renamePending?.from
    const picked = new Set(Array.isArray(keys) ? keys : [])
    const done = []
    const failed = []
    if (from !== undefined && picked.size > 0) {
      const to = bot.name
      const swap = text => String(text ?? '').split(from).join(to)
      for (const place of (await rt.qiaoNameMentions(id)).places) {
        if (!picked.has(place.key)) continue
        try {
          if (place.kind === 'bot') await rt.updateBot(place.id, { instructions: swap(rt.botOf(place.id).instructions) }, actorId)
          else if (place.kind === 'notice') await rt.updateRoom(place.id, { notice: swap(rt.roomOf(place.id).notice) }, actorId)
          else if (place.kind === 'room') await rt.updateRoom(place.id, { name: swap(rt.roomOf(place.id).name) }, actorId)
          else if (place.kind === 'schedule' && !(await rt.rewriteSchedule(place.sessionId, place.id, swap))) throw new Error('the task is already due or gone')
          done.push(place.key)
        } catch (error) {
          failed.push({ key: place.key, error: error?.message ?? String(error) })
        }
      }
    }
    if (failed.length === 0) delete bot.renamePending
    await rt.save()
    return { done, failed }
  }
}

// What Qiao's global search (dsh-qiao-search, knowledge-base spec 2026-11-30-qiao-global-search-design.md)
// reads from the Bot team, put on globalThis[Symbol.for('qiao.bot')] by kb-memory.js:
//  - searchContext(): the team as the search needs it, read once per query: whose a Session is
//    (a Bot's own chat or a group, earlier parts included; a Session of a deleted Bot is
//    'hidden'), the Bots' and groups' names, and which workspaces are the team's own;
//  - memorySearch(q, limit): entries of each Bot's own memory and each group's memory that
//    hold q (memory.js); the user memory ("team") lives in the knowledge base and is searched there;
//  - mcpServers(): the MCP servers in the team's library, name and description only;
//  - avatar(botId): the picture the palette shows for a Bot, as the Bot page shows it (its photo,
//    else its Qiao look drawn as the still frontal face, qiao/pfp/pfp.js), { type, body } or null.
//    searchContext gives each Bot a short `face` key that changes with the picture, so the page
//    asks for each one once (GET api/qiao-search/face) and rows carry no image data.
// A user who never opened Bot mode has no team: nothing is loaded for them (rt.load() would
// take the team's lock and make its folder), and every Session is the user's own.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { PRESETS_FILE } from './avatar-presets.js'

const PFP_FILE = join(dirname(fileURLToPath(import.meta.url)), 'pfp', 'pfp.js')
const PHOTO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
// Drawn faces kept (one per look, ~18 KB each).
const FACES_KEPT = 64

// The Qiao avatar engine, loaded once in a context of its own (it is a browser script that
// also runs in Node), and presets.json's redrawn looks (`former` → current), as
// dsh-qiao-bot's QIAO_FORMER_LOOKS maps them. A load that failed is tried again after
// ENGINE_RETRY_MS (a file mid-update during an app upgrade should not cost the faces for good).
export const ENGINE_RETRY_MS = 60_000
export function engineLoader(file, { now = Date.now } = {}) {
  let engine = null
  let failedAt = -Infinity
  return function load() {
    if (engine !== null) return engine
    if (now() - failedAt < ENGINE_RETRY_MS) return null
    try {
      const sandbox = { URLSearchParams, encodeURIComponent }
      vm.runInNewContext(readFileSync(file, 'utf8'), sandbox)
      const former = {}
      try {
        for (const preset of JSON.parse(readFileSync(PRESETS_FILE, 'utf8'))) {
          for (const old of preset?.former ?? []) if (typeof old === 'string' && typeof preset.pfp === 'string') former[old] = preset.pfp
        }
      } catch {
        // no presets: looks stay as stored
      }
      if (sandbox.QiaoPFP?.render) engine = { pfp: sandbox.QiaoPFP, former }
    } catch {
      engine = null
    }
    if (engine === null) failedAt = now()
    return engine
  }
}
const pfpEngine = engineLoader(PFP_FILE)

const faces = new Map()
// The still frontal face for a look (the Bot page's chat avatars), as SVG text; null when the
// engine cannot draw it.
export function faceSvg(pfp) {
  if (faces.has(pfp)) return faces.get(pfp)
  const made = pfpEngine()
  // No engine (yet): nothing drawn, and nothing kept, so the next ask can draw it.
  if (made === null) return null
  let svg = null
  try {
    const params = made.pfp.fromQuery(made.former[pfp] ?? pfp)
    svg = made.pfp.render(params, made.pfp.frontal(params), { size: '100%' })
  } catch {
    svg = null
  }
  if (faces.size >= FACES_KEPT) faces.delete(faces.keys().next().value)
  faces.set(pfp, svg)
  return svg
}

// An uploaded photo (a data URL, qiao-bot src/host/avatar.js) as bytes; null for anything else.
function photoOf(image) {
  const match = /^data:([^;,]+)((?:;[^;,]*)*),/.exec(image)
  if (!match || !PHOTO_TYPES.has(match[1].toLowerCase()) || !match[2].split(';').includes('base64')) return null
  const body = Buffer.from(image.slice(match[0].length), 'base64')
  return body.length > 0 ? { type: match[1].toLowerCase(), body } : null
}

const keys = new Map()
// A short key for what a Bot shows: it changes with the picture (the page caches by it).
function faceKey(shown) {
  const value = shown?.image ?? shown?.pfp
  if (typeof value !== 'string' || value === '') return null
  let key = keys.get(value)
  if (key === undefined) {
    key = createHash('sha256').update(value).digest('hex').slice(0, 12)
    if (keys.size >= FACES_KEPT * 4) keys.clear()
    keys.set(value, key)
  }
  return key
}

export function searchApi(rt) {
  const hasTeam = () => typeof rt.statePath === 'string' && existsSync(rt.statePath)
  // What the Bot page shows for each Bot (qiao/avatar-presets.js shownAvatars): { image } or { pfp }.
  const shownOf = () => {
    try {
      return rt.shownAvatars?.() ?? new Map()
    } catch {
      return new Map()
    }
  }
  async function searchContext(callerId) {
    if (hasTeam()) {
      try {
        await rt.load()
      } catch (error) {
        if (callerId !== undefined) throw error
        // An unreadable team: its Sessions still stay out of the user's own (ownsSession).
      }
    }
    const privacy = callerId === undefined ? undefined : rt.qiaoSearchPrivacy?.(callerId)
    const state = rt.state ?? {}
    const shown = shownOf()
    const bots = {}
    for (const bot of Object.values(state.bots ?? {})) if (!privacy?.hidesBot(bot.id)) bots[bot.id] = { id: bot.id, name: String(bot.name ?? ''), color: bot.color ?? null, main: (state.mainBotIds ?? []).includes(bot.id), face: faceKey(shown.get(bot.id)) }
    const rooms = {}
    for (const room of Object.values(state.rooms ?? {})) rooms[room.id] = { id: room.id, name: String(room.name ?? ''), members: Array.isArray(room.members) ? room.members.filter(id => bots[id] !== undefined) : [] }
    const owner = (id) => {
      if (privacy?.hidesSession(id)) return { kind: 'hidden' }
      const group = rt.groupOwners?.get(id) ?? rt.pastOwners?.get(id)
      // A member's seat in a group says whose it is: search lands on that member's post in the group.
      if (group?.roomId !== undefined) return rooms[group.roomId] !== undefined ? { kind: 'room', roomId: group.roomId, ...(typeof group.botId === 'string' ? { botId: group.botId } : {}) } : { kind: 'hidden' }
      const botId = rt.chatOwners?.get(id) ?? group?.botId
      if (botId !== undefined) return bots[botId] !== undefined ? { kind: 'bot', botId } : { kind: 'hidden' }
      // A room's own Session (its title holder), or one the team made and let go.
      if (rooms[id] !== undefined) return { kind: 'room', roomId: id }
      if (rt.ownsSession?.(id)) return { kind: 'hidden' }
      return { kind: 'agent' }
    }
    return {
      owner,
      hidesBot: privacy?.hidesBot,
      hidesPath: privacy?.hidesPath,
      bots,
      rooms,
      botWorkspace: workspace => rt.botWorkspace?.(workspace) === true,
    }
  }
  return {
    searchContext,
    avatar: async (botId) => {
      if (!hasTeam()) return null
      try {
        await rt.load()
      } catch {
        return null
      }
      if (rt.state?.bots?.[botId] === undefined) return null
      const shown = shownOf().get(botId)
      if (typeof shown?.image === 'string') return photoOf(shown.image)
      if (typeof shown?.pfp !== 'string') return null
      const svg = faceSvg(shown.pfp)
      return svg === null ? null : { type: 'image/svg+xml', body: svg }
    },
    memorySearch: async (q, limit, hidesBot) => (typeof rt.memorySearch === 'function' && hasTeam() ? rt.memorySearch(q, limit, hidesBot) : []),
    mcpServers: async () => {
      if (!hasTeam()) return []
      try {
        await rt.load()
      } catch {
        return []
      }
      const items = rt.capabilityLibraryView?.() ?? []
      return items.filter(item => item?.kind === 'mcp' && typeof item.name === 'string' && item.name !== '')
        .map(item => ({ name: item.name, description: typeof item.description === 'string' ? item.description : '' }))
    },
  }
}

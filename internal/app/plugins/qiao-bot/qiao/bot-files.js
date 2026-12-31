// The 文件 tab of a Bot's side panel (knowledge-base design/qiao-bot-files): every file a Bot
// handed the user in its own chat with DSH's `present` (a deliverables/presented event), earlier
// parts included; not what it made in groups. `bot-files { botId }` answers
// { files: [{ path, name, time, sessionId, seq, turn, description, ask, missing }] }, newest first,
// one row per path (the latest hand-over). `ask` is what the user (or a schedule) asked in that turn,
// so a file is found by what it was for. A file no longer on disk is `missing`.
//
// The 文件 tab of a group's side panel: `room-files { roomId }` answers the same for the files the
// members handed over in that group, each from its seat there (room.sessions[botId] and its
// earlier segments), with `botId` on each row. A seat hears the user through relays, so `ask` is the
// user's latest message in the group's own Session at that time.
//
// A member removed from the group, or a Bot deleted, loses its seats: DS Bot's dropGroupSession
// deletes room.sessions[botId] and room.segments[botId], and retireGroupSession sets a lost seat
// aside without keeping it as a segment. What they handed over still belongs to the group, so
// both are wrapped here: the seats go into qiao-past-seats.json beside the team ({ roomId:
// [{ botId, sessionId, name }] }, the name for a Bot that is gone) and are still listed, with
// `botName`. Files a seat handed over before that record existed come from the items room-chat
// noted for the group (qiao-presented.json, its last PRESENTED_KEEP), whose paths it already noted.
//
// Listing a file notes it for its Session (rt.notePresented), the way reading the chat does, so the
// panel opens and previews it through /api/bot/presented: only paths those Sessions presented,
// nothing else on the computer.
//
// A part that is not the current one does not change; it is read once. The current part is read
// again from where the last read stopped.
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import { replaceFile } from '../src/host/files.js'
import { inspectLog } from '../src/dsh/session-log.js'
import { deliveredPath, userWritten } from '../../dsh-qiao-search/core.js'
import { shownUserText } from './im-text.js'

const PAGE = 500
export const PAST_SEATS_FILE = 'qiao-past-seats.json'
const READ_TIMEOUT_MS = 30_000
const STAT_CONCURRENCY = 16
const CONTEXT_CHARS = 200

const clip = text => [...String(text ?? '').replace(/\s+/g, ' ').trim()].slice(0, CONTEXT_CHARS).join('')

// Walks one part's events (oldest first) from `carry` (where the last walk stopped: the ask in
// force) and returns the files it presented, and the carry for the next walk.
export function partFiles(sessionId, events, { cwd = null, hiddenTurns = [], carry = {} } = {}) {
  const hidden = new Set(hiddenTurns)
  let ask = carry.ask ?? ''
  const files = []
  for (const event of events) {
    if (event?.type === 'user/message' && userWritten(event)) {
      const text = clip(shownUserText(event.data.content))
      if (text !== '') ask = text
      continue
    }
    if (event?.type !== 'deliverables/presented') continue
    const turn = Number.isInteger(event.data?.turn) ? event.data.turn : null
    if (turn !== null && hidden.has(turn)) continue
    for (const file of Array.isArray(event.data?.files) ? event.data.files : []) {
      if (typeof file?.path !== 'string' || file.path === '') continue
      const path = deliveredPath(file.path, cwd)
      files.push({
        path,
        name: basename(path),
        time: typeof event.time === 'number' ? event.time : Date.parse(event.time ?? '') || 0,
        sessionId,
        seq: Number.isInteger(event.seq) ? event.seq : null,
        turn,
        description: typeof file.description === 'string' ? clip(file.description) : '',
        ask,
      })
    }
  }
  return { files, carry: { ask } }
}

// The user's messages in a group's own Session, oldest first: [{ time, text }].
export function groupAsks(events) {
  const asks = []
  for (const event of events) {
    if (event?.type !== 'user/message' || !userWritten(event)) continue
    const text = clip(shownUserText(event.data.content))
    const time = typeof event.time === 'number' ? event.time : Date.parse(event.time ?? '') || 0
    if (text !== '') asks.push({ time, text })
  }
  return asks
}

// What the user had last said in the group when a file was handed over (asks oldest first).
export function askAt(asks, time) {
  let ask = ''
  for (const entry of asks) {
    if (entry.time > time) break
    ask = entry.text
  }
  return ask
}

// One row per path, the latest hand-over; newest first.
export function latestByPath(files) {
  const byPath = new Map()
  for (const file of files) {
    const known = byPath.get(file.path)
    if (known === undefined || file.time >= known.time) byPath.set(file.path, file)
  }
  return [...byPath.values()].sort((a, b) => b.time - a.time)
}

export function install(rt) {
  const { ctx } = rt
  // sessionId → { through, files, carry, done }
  const cache = new Map()

  // A part's events after `after` (oldest first), read backwards in pages.
  async function eventsAfter(sessionId, after, signal) {
    const pages = []
    let beforeSeq
    for (;;) {
      const page = await ctx.sessionController.page({
        address: { kind: 'session', sessionId },
        ...(beforeSeq === undefined ? {} : { beforeSeq }),
        maxMessages: PAGE,
      }, signal)
      const events = page.records.map(record => record.event)
      const fresh = events.filter(event => !(Number.isInteger(event.seq) && event.seq <= after))
      pages.unshift(fresh)
      if (!page.hasMore || events.length === 0 || fresh.length < events.length) break
      beforeSeq = events[0].seq
    }
    return pages.flat()
  }

  async function filesOfPart(part, current, signal) {
    const known = cache.get(part.sessionId)
    if (known?.done) return known.files
    const after = known?.through ?? -1
    const events = await eventsAfter(part.sessionId, after, signal)
    let cwd = ctx.sessions?.get?.(part.sessionId)?.header?.cwd ?? known?.cwd
    if (cwd === undefined && events.some(event => event.type === 'deliverables/presented'
      && Array.isArray(event.data?.files) && event.data.files.some(file => typeof file?.path === 'string' && !isAbsolute(file.path)))) {
      const query = ctx.get?.('sessionQuery')
      cwd = await inspectLog(query, part.sessionId, session => session.header.cwd, signal).catch(() => undefined)
    }
    const read = partFiles(part.sessionId, events, { cwd, hiddenTurns: rt.state?.exchangeTurns?.[part.sessionId] ?? [], carry: known?.carry })
    const through = events.reduce((max, event) => (Number.isInteger(event.seq) && event.seq > max ? event.seq : max), after)
    const files = [...(known?.files ?? []), ...read.files]
    cache.set(part.sessionId, { through, cwd, files, carry: read.carry, done: !current })
    return files
  }

  // The files of these parts ([{ sessionId, current, botId? }]), checked on disk and noted for their Sessions.
  async function filesOf(parts, { fill, extra = [] } = {}) {
    const signal = AbortSignal.timeout(rt.qiaoBotFilesTimeoutMs ?? READ_TIMEOUT_MS)
    const all = []
    let partial = false
    for (const part of parts) {
      if (signal.aborted) { partial = true; break }
      try {
        const files = await filesOfPart(part, part.current, signal)
        all.push(...(part.botId === undefined ? files : files.map(file => ({ ...file, botId: part.botId }))))
      } catch (error) {
        if (signal.aborted) partial = true
        rt.warn?.('ds-bot: the files of %s were not read: %s', part.sessionId, error?.message ?? error)
      }
    }
    let files = latestByPath([...all, ...extra].filter(file => !rt.state?.exchangeTurns?.[file.sessionId]?.includes(file.turn)))
    if (fill !== undefined && !signal.aborted) files = await fill(files, signal).catch(() => files)
    // Open and preview through /api/bot/presented, which serves only what a Session presented.
    for (const file of files) if (isAbsolute(file.path)) rt.notePresented?.(file.sessionId, [file])
    // stat at most STAT_CONCURRENCY at a time: a long history can list thousands of files.
    const checked = new Array(files.length)
    let next = 0
    await Promise.all(Array.from({ length: Math.min(STAT_CONCURRENCY, files.length) }, async () => {
      while (next < files.length) {
        const i = next++
        const file = files[i]
        const info = isAbsolute(file.path) ? await stat(file.path).catch(() => undefined) : undefined
        checked[i] = { ...file, missing: info === undefined || !info.isFile() }
      }
    }))
    return { files: checked, ...(partial ? { partial: true } : {}) }
  }

  async function botFiles(botId) {
    await rt.load()
    const bot = rt.botOf(botId)
    if (bot === undefined) throw Object.assign(new Error('Unknown Bot'), { code: 'bot/not-found' })
    // Its own chat only (no room): the earlier parts and the current one.
    const parts = rt.partsOf(botId)
    return filesOf(parts.map((part, index) => ({ sessionId: part.sessionId, current: index === parts.length - 1 })))
  }

  // roomId → { through, asks }: the user's messages in the group's own Session, read on from `through`.
  const askCache = new Map()
  async function asksOf(roomId, signal) {
    const known = askCache.get(roomId)
    const after = known?.through ?? -1
    const events = await eventsAfter(roomId, after, signal)
    const through = events.reduce((max, event) => (Number.isInteger(event.seq) && event.seq > max ? event.seq : max), after)
    const asks = [...(known?.asks ?? []), ...groupAsks(events)]
    askCache.set(roomId, { through, asks })
    return asks
  }

  // Seats groups no longer have, kept so their files stay listed (see the top).
  const pastPath = typeof rt.home === 'string' ? join(rt.home, PAST_SEATS_FILE) : undefined
  let past
  let saving = Promise.resolve()
  async function readPast() {
    if (past === undefined) {
      try {
        const value = pastPath === undefined ? {} : JSON.parse(await readFile(pastPath, 'utf8'))
        past = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
      } catch {
        past = {}
      }
    }
    return past
  }
  function keepSeats(room, botId) {
    const ids = [...(room?.segments?.[botId] ?? []).map(segment => segment?.sessionId), room?.sessions?.[botId]].filter(id => typeof id === 'string' && id !== '')
    if (typeof room?.id !== 'string' || ids.length === 0) return
    const name = rt.botOf?.(botId)?.name ?? leaving.get(botId)
    saving = saving.then(async () => {
      const all = await readPast()
      const seats = Array.isArray(all[room.id]) ? all[room.id] : []
      for (const sessionId of ids) if (!seats.some(seat => seat.sessionId === sessionId)) seats.push({ botId, sessionId, ...(typeof name === 'string' ? { name } : {}) })
      all[room.id] = seats
      // A deleted group takes its record with it.
      for (const id of Object.keys(all)) if (rt.roomOf?.(id) === undefined && id !== room.id) delete all[id]
      if (pastPath === undefined) return
      await mkdir(rt.home, { recursive: true })
      const temp = `${pastPath}.${process.pid}.tmp`
      await writeFile(temp, JSON.stringify(all))
      await replaceFile(temp, pastPath)
    }).catch(error => rt.warn?.('ds-bot: the past seats of %s were not kept: %s', room.id, error?.message ?? error))
  }
  // A Bot being deleted may be gone from the team before its seats are dropped: its name, meanwhile.
  const leaving = new Map()
  if (typeof rt.deleteBot === 'function') {
    const deleteBot = rt.deleteBot
    rt.deleteBot = async (id, ...rest) => {
      const name = rt.botOf?.(id)?.name
      if (typeof name === 'string') leaving.set(id, name)
      try {
        return await deleteBot(id, ...rest)
      } finally {
        leaving.delete(id)
      }
    }
  }
  // Wrapped once, before DS Bot forgets the seat; dropGroupSession and retireGroupSession are always called through rt.
  for (const name of ['dropGroupSession', 'retireGroupSession']) {
    const original = rt[name]
    if (typeof original !== 'function') continue
    rt[name] = (room, botId, ...rest) => {
      keepSeats(room, botId)
      return original(room, botId, ...rest)
    }
  }

  async function roomFiles(roomId) {
    await rt.load()
    const room = rt.roomOf(roomId)
    if (room === undefined) throw Object.assign(new Error('Unknown group'), { code: 'bot/not-found' })
    // The seats the group has now (its members' current and earlier ones)…
    const members = [...new Set([...(room.members ?? []), ...Object.keys(room.sessions ?? {}), ...Object.keys(room.segments ?? {})])]
    const parts = members.flatMap(botId => {
      const seats = rt.partsOf(botId, roomId)
      return seats.map((part, index) => ({ sessionId: part.sessionId, botId, current: index === seats.length - 1 && room.sessions?.[botId] === part.sessionId }))
    })
    // …and the ones it lost: removed members, deleted Bots, seats set aside.
    await saving
    const seen = new Set(parts.map(part => part.sessionId))
    for (const seat of (await readPast())[roomId] ?? []) {
      if (typeof seat?.sessionId !== 'string' || seen.has(seat.sessionId)) continue
      seen.add(seat.sessionId)
      parts.push({ sessionId: seat.sessionId, botId: seat.botId, current: false, ...(typeof seat.name === 'string' ? { botName: seat.name } : {}) })
    }
    const names = new Map(parts.filter(part => part.botName).map(part => [part.botId, part.botName]))
    // Files of seats no longer known at all, as room-chat noted them (relative paths stay as given: missing).
    const extra = []
    for (const item of await rt.qiaoRoomNoted?.(roomId) ?? []) {
      for (const file of Array.isArray(item?.files) ? item.files : []) {
        if (typeof file?.path !== 'string' || typeof file.sessionId !== 'string' || seen.has(file.sessionId)) continue
        extra.push({
          path: file.path, name: basename(file.path), time: typeof item.time === 'number' ? item.time : 0, sessionId: file.sessionId,
          seq: Number.isInteger(item.seq) ? item.seq : null, turn: null, description: clip(file.description), ask: '', botId: item.botId,
          ...(typeof item.name === 'string' ? { botName: item.name } : {}),
        })
      }
    }
    return filesOf(parts, {
      extra,
      fill: async (files, signal) => {
        const named = files.map(file => (file.botName === undefined && names.has(file.botId) ? { ...file, botName: names.get(file.botId) } : file))
        if (named.every(file => file.ask !== '')) return named
        const asks = await asksOf(roomId, signal)
        return named.map(file => (file.ask !== '' ? file : { ...file, ask: askAt(asks, file.time) }))
      },
    })
  }

  Object.assign(rt, { qiaoBotFiles: botFiles, qiaoRoomFiles: roomFiles })
}

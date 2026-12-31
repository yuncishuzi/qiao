// Reading a group chat for Qiao's Bot pages: `room-chat` (pages of the group's
// transcript), `room-live` (the round still running) and the feed's `room` event.
// Upstream draws a group by re-skinning DSH's own view of the group's Session;
// Qiao draws its own chat, so this turns that Session into chat items.
//
// A group's Session holds:
//  - user/message from the user (source user): one user item;
//  - user/message posts from members (source bot, role post): a member item, unless
//    a running round already logged it (`logged`) or it is an event of the round
//    (failed, resumed, stopped, done), which the round's replies carry;
//  - user/message resume (the Continue button groups had until 2026-11-04): a notice;
//  - tool/result of each relay (group_relay), whose JSON `replies` are the round:
//    member replies and notices (missed, paused, admin-passed, failed, ...).
//    Replies of kind `user` repeat the user's own message and are skipped.
// While a round runs its replies exist only in memory (rt.roomProgress); the
// result lands when the round ends.
//
// A member speaks in a group from a group Session of its own, so a file it hands
// over there (DSH's present: a deliverables/presented event) is not in the
// group's Session. Such files are noted as they happen, whether or not a page is
// open, in qiao-presented.json beside the team (the last PRESENTED_KEEP per
// group), sent to open pages as a `room` item, and merged into room-chat pages
// by time. Their paths are the only ones /api/bot/presented serves for them.
import { SOURCE_KIND } from '../src/host/constants.js'
import { textOf } from '../src/host/text.js'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { attachmentsOf, presentedFiles } from './attachments.js'
import { shownUserText } from './im-text.js'
import { replaceFile } from '../src/host/files.js'

const PAGE = 60
const PRESENTED_KEEP = 100
export const PRESENTED_FILE = 'qiao-presented.json'

// The files item a member's deliverables/presented event in a group shows as.
export function memberFilesItem(event, owner, bot) {
  const files = presentedFiles(event, owner.sessionId)
  if (files.length === 0) return undefined
  return { kind: 'files', botId: owner.botId, name: bot?.name ?? null, files, ...(typeof event.time === 'number' ? { time: event.time } : {}), ...(Number.isInteger(event.seq) ? { seq: event.seq } : {}) }
}

// Noted items whose time falls on this page: from its first item on (all of
// them when no earlier page is left) up to its last item (all later ones on
// the newest page).
export function mergeNoted(items, noted, { more, newest }) {
  const timeOf = item => (typeof item.time === 'number' ? item.time : NaN)
  const from = more && items.length > 0 ? timeOf(items[0]) : -Infinity
  const to = newest || items.length === 0 ? Infinity : timeOf(items.at(-1))
  const shown = noted.filter(item => item.time >= from && item.time <= to)
  if (shown.length === 0) return items
  return [...items, ...shown].sort((a, b) => timeOf(a) - timeOf(b))
}
const POST_HEAD = /^\[Group post from [^\]\n]*\]\n?/
const EVENT_POST = ['failed', 'resumed', 'stopped', 'done']

const stamp = (event, item) => ({ ...item, ...(Number.isInteger(event.seq) ? { seq: event.seq } : {}), time: item.time ?? event.time })

// What groups.js keeps with a member's line for 工作过程 (Bot spec §35, qiao/group-process.js):
// whom it is for (`aud`: 'user' or 'bots') and its row, and `step` for a line written while the
// member works. Lines from before have none, and show as they always did.
export function lineTagsOf(source) {
  return {
    ...(source?.aud === 'user' || source?.aud === 'bots' ? { aud: source.aud } : {}),
    ...(typeof source?.row === 'string' && source.row !== '' ? { row: source.row } : {}),
    ...(source?.stepLine === true ? { step: true } : {}),
  }
}

// A Bot reading its own chat (read_own_chat) is context for the other Bots, not
// something the user needs to see; shown, it was a bare "小满：lookup" pill.
const HIDDEN_REPLIES = new Set(['lookup'])

// One reply of a round → an item, or undefined for what the chat does not show.
// `ackOf(rid)`: the 👍 a Bot gave a 「收到」 the user wrote mid-round (qiao/group-ack.js).
export function replyItem(reply, callId, ackOf) {
  if (reply === null || typeof reply !== 'object' || HIDDEN_REPLIES.has(reply.kind)) return undefined
  const base = { ...(callId ? { callId } : {}), ...(typeof reply.time === 'number' ? { time: reply.time } : {}) }
  // What the user wrote while the round ran (groups.js drainRoomInbox): taken out of the
  // inbox into the round at once, so it is no user/message of the group and no queued
  // message either; only the round has it. Hidden, the page kept it "sending" and lost
  // it on a page switch although the members had it (2026-11-09).
  // A colleague's message in a shared group keeps who wrote it (qiao/room-members.js).
  // A member's reaction to the line that called it (qiao/group-ack.js): the page puts it on that line.
  if (reply.kind === 'ack') return typeof reply.botId === 'string' ? { ...base, kind: 'ack', botId: reply.botId, on: reply.on?.botId ? { botId: String(reply.on.botId) } : { user: true }, ...(typeof reply.reaction === 'string' ? { reaction: reply.reaction } : {}) } : undefined
  if (reply.kind === 'user') {
    if (typeof reply.text !== 'string' || reply.text.trim() === '') return undefined
    const rid = typeof reply.rid === 'string' ? reply.rid : undefined
    const ack = rid === undefined ? undefined : ackOf?.(rid)
    return { ...base, kind: 'user', text: reply.text, ...(reply.by?.account ? { by: { account: String(reply.by.account), name: String(reply.by.name ?? '') } } : {}), ...(rid ? { rid } : {}), ...(ack?.botId ? { ack: { botId: ack.botId, ...(Number.isFinite(ack.at) ? { at: ack.at } : {}) } } : {}) }
  }
  if (reply.kind === undefined) {
    if (typeof reply.text !== 'string' || reply.text.trim() === '') return undefined
    return { ...base, kind: 'bot', botId: reply.botId ?? null, name: reply.name ?? null, text: reply.text, ...lineTagsOf(reply) }
  }
  return {
    ...base,
    kind: 'notice',
    reason: String(reply.kind),
    ...(reply.botId ? { botId: reply.botId } : {}),
    ...(reply.name ? { name: reply.name } : {}),
    ...(Array.isArray(reply.names) ? { names: reply.names } : {}),
    ...(typeof reply.count === 'number' ? { count: reply.count } : {}),
    // A failure's code (QUOTA for exhausted AI usage), for the page to tell it apart (qiao/turn-failure.js).
    ...(typeof reply.code === 'string' && reply.code !== '' ? { code: reply.code } : {}),
    ...(typeof reply.text === 'string' && reply.text !== '' ? { text: reply.text } : {}),
  }
}

// A relay's result text → its replies; a result compaction cut is skipped.
function relayReplies(event) {
  const content = event.data?.message?.content ?? event.data?.content
  try {
    const parsed = JSON.parse(textOf(content))
    return Array.isArray(parsed?.replies) ? parsed.replies : []
  } catch {
    return []
  }
}

// Events of a group's Session, oldest first → chat items, oldest first. `roomId`
// is that Session, where the pictures of the user's messages are read from.
// `authorOf(roomId, rpcId)` names the colleague who wrote a user message of a shared group (qiao/room-members.js).
export function roomItems(events, roomId, authorOf, recordItem, ackOf) {
  const items = []
  for (const event of events) {
    // Qiao: what the host wrote into the group itself (qiao/side-answer.js records: the user's
    // words it acted on without a model, qiao/stop-words.js).
    const record = recordItem?.(event)
    if (record !== undefined) {
      items.push(stamp(event, record))
      continue
    }
    if (event?.type === 'user/message') {
      const source = event.data?.source
      const content = Array.isArray(event.data?.content) ? event.data.content : []
      if (source?.kind === 'user') {
        const images = content.filter(block => block?.type === 'image').length
        const attachments = roomId ? attachmentsOf(content, roomId) : []
        const by = authorOf?.(roomId, source.rpcId)
        // Qiao: a 「收到」 a Bot gave a 👍 to (qiao/group-ack.js).
        const ack = ackOf?.(roomId, source.rpcId)
        items.push(stamp(event, { kind: 'user', text: shownUserText(content), ...(images > 0 ? { images } : {}), ...(attachments.length > 0 ? { attachments } : {}), ...(by ? { by } : {}), ...(ack?.botId ? { ack: { botId: ack.botId, ...(Number.isFinite(ack.at) ? { at: ack.at } : {}) } } : {}), ...(typeof source.rpcId === 'string' ? { rid: source.rpcId } : {}) }))
      } else if (source?.kind === SOURCE_KIND && source.role === 'post') {
        if (source.logged !== undefined || EVENT_POST.some(key => source[key] !== undefined && source[key] !== false)) continue
        const text = textOf(content).replace(POST_HEAD, '').trim()
        if (text !== '') items.push(stamp(event, { kind: 'bot', botId: source.senderSessionId ?? null, name: source.senderName ?? null, text, ...lineTagsOf(source) }))
      } else if (source?.kind === SOURCE_KIND && source.role === 'resume') {
        items.push(stamp(event, { kind: 'notice', reason: 'continued' }))
      }
    } else if (event?.type === 'tool/result') {
      const callId = event.data?.callId
      for (const reply of relayReplies(event)) {
        const item = replyItem(reply, callId, rid => ackOf?.(roomId, rid))
        if (item !== undefined) items.push(stamp(event, item))
      }
    }
  }
  return items
}

export function install(rt) {
  const { ctx } = rt
  const presentedPath = typeof rt.home === 'string' ? join(rt.home, PRESENTED_FILE) : undefined
  let noted
  let writing = Promise.resolve()

  async function readNoted() {
    if (noted === undefined) {
      if (presentedPath === undefined) return (noted = {})
      try {
        const value = JSON.parse(await readFile(presentedPath, 'utf8'))
        noted = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
      } catch {
        noted = {}
      }
      for (const items of Object.values(noted)) for (const item of Array.isArray(items) ? items : []) rt.notePresented?.(item.files?.[0]?.sessionId, item.files ?? [])
    }
    return noted
  }

  // A member's group Session handed over files: note them, and return the item.
  async function noteMemberFiles(sessionId, event) {
    const owner = rt.groupOwners?.get(sessionId)
    if (owner === undefined || event?.type !== 'deliverables/presented') return undefined
    const item = memberFilesItem(event, { ...owner, sessionId }, rt.botOf?.(owner.botId))
    if (item === undefined) return undefined
    rt.notePresented?.(sessionId, item.files)
    const run = writing.then(async () => {
      const all = await readNoted()
      all[owner.roomId] = [...(all[owner.roomId] ?? []), item].slice(-PRESENTED_KEEP)
      if (presentedPath === undefined) return
      await mkdir(rt.home, { recursive: true })
      const temp = `${presentedPath}.${process.pid}.tmp`
      await writeFile(temp, JSON.stringify(all))
      await replaceFile(temp, presentedPath)
    })
    writing = run.catch(error => rt.warn?.('ds-bot: presented files of %s not noted: %s', owner.roomId, error))
    await writing
    return { roomId: owner.roomId, item }
  }
  ctx.on?.('session/event', (session, event) => {
    if (event?.type === 'deliverables/presented') void noteMemberFiles(session.id, event)
  })

  // The group's transcript, newest page first: { items, cursor } where cursor
  // ({ beforeSeq }) reads the page before, or is null at the start.
  async function roomChatPage(roomId, cursor) {
    await rt.load()
    if (rt.roomOf(roomId) === undefined) throw Object.assign(new Error('Unknown group chat'), { code: 'bot/not-found' })
    const agent = await rt.resolveAgent(roomId).catch(() => undefined)
    const page = await ctx.sessionController.page({
      address: { kind: 'session', sessionId: roomId },
      ...(agent ? { throughSeq: Number(agent.session.seq) - 1 } : {}),
      ...(Number.isInteger(cursor?.beforeSeq) ? { beforeSeq: cursor.beforeSeq } : {}),
      maxMessages: PAGE,
    }, AbortSignal.timeout(30_000))
    const events = page.records.map(record => record.event)
    const more = page.hasMore && events.length > 0
    const items = mergeNoted(roomItems(events, roomId, rt.qiaoRoomAuthor, rt.qiaoRecordItem, rt.qiaoAckOf), (await readNoted())[roomId] ?? [], { more, newest: !Number.isInteger(cursor?.beforeSeq) })
    return { roomId, items, cursor: more ? { beforeSeq: events[0].seq } : null }
  }

  // The round running in the group, if any: who speaks now and what was said so far.
  function roomLive(roomId) {
    return {
      roomId,
      running: [...rt.roomProgress.entries()]
        .filter(([, round]) => round.roomId === roomId)
        .map(([callId, round]) => ({
          callId,
          speaking: round.speaking ?? null,
          items: (round.replies ?? []).map(reply => replyItem(reply, callId, rid => rt.qiaoAckOf?.(round.roomId ?? roomId, rid))).filter(Boolean),
        })),
    }
  }

  Object.assign(rt, { roomChatPage, roomLive,
    // The files items noted for a group, for its panel's 文件 tab (qiao/bot-files.js): their paths are noted already.
    qiaoRoomNoted: async roomId => [...((await readNoted())[roomId] ?? [])], roomItems: (events, roomId) => roomItems(events, roomId, rt.qiaoRoomAuthor, rt.qiaoRecordItem, rt.qiaoAckOf), noteMemberFiles, memberFilesItemOf: (sessionId, event) => {
    const owner = rt.groupOwners?.get(sessionId)
    return owner && event?.type === 'deliverables/presented' ? memberFilesItem(event, { ...owner, sessionId }, rt.botOf?.(owner.botId)) : undefined
  } })
}

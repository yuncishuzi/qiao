// Group chats: the room log, members' group Sessions, rounds and @mentions, round
// reports, and the group tools (group_relay, read_own_chat, read_group_chat).
//
// Group chat rounds. "@Name" calls a member, and the members one message calls start
// at the same time: a call takes effect as soon as the message that makes it is
// posted, whether the user wrote it, a member said it while working, or a Bot posted
// it while the round runs. Each turn shows everything that arrived since that member
// last looked, and who else is answering. A plain message goes to the admin alone in
// admin mode; otherwise every member answers it in turn, admin first, each after the
// one before has posted or passed, so a discussion or a count-off stays in order. A
// member answers one call at a time. The user's own messages are always answered.
// Bots may call each other for as long as the work needs; the user stops a group from
// its details.
//
// Work does not hold a round up: a member that is still busy with tools a little after
// it started, or that is called while still at earlier work, lets the round go on. Its
// turn keeps running in its group Session, and what it ends with is posted to the group,
// where the member that asked for it answers.
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createUserMessage } from '../dsh/dsh-llm.js'
import { defineTool } from '../dsh/dsh-tools.js'
import { GROUP_LINE_READ, ROOM_IDLE_RELAY_LIMIT, ROOM_REPLY_TIMEOUT_MS, ROOM_STEP_GAP_MS, ROOM_STEP_REPEAT_MS, ROOM_WORK_GRACE_MS, HANDOFF_POLL_MS, REPLY_KIND, SOURCE_KIND, TEAM_TOOLS, TEXT_KEPT } from './constants.js'
import { escapeRegExp, headOf, splitRef, textOf } from './text.js'
import { mentionSpans, speakerOf } from '../shared/mentions.js'
import { GROUP_REF, output } from './tools.js'
import { failureLine } from './turns.js'
import { scheduleNotice } from './schedules.js'

const ROOM_LOG_MAX = 60
const ROOM_FIRST_LOOK = 12
const ROOM_DELTA_MAX = 24
const ROOM_EARLIER_MAX = 8

// Short ack/thanks/closing phrases with no new content, used by the 0-tool idle loop guard.
const IDLE_ACK_BODY = /^(?:(?:收到|好的|好|明白|明白了|了解|了解了|没问题|谢谢|多谢|感谢|辛苦了|辛苦|不客气|不用谢|完毕|完成|好嘞|行|ok|okay|got\s+it|understood|noted|thanks|thank\s+you|you\s+are\s+welcome|you're\s+welcome|welcome|np|no\s+problem|roger|ack|done|all\s+good|sounds\s+good)(?:[\s，,、。.!！~～：:]+|$))+$/i
const normalizeRelayBody = (text, everyone) => {
  let out = String(text ?? '')
  for (const bot of everyone) {
    out = out.replace(new RegExp(`@${escapeRegExp(bot.name)}\\b`, 'gi'), '')
    out = out.replaceAll(`@${bot.name}`, '')
  }
  return out.replace(/@(?:all|everyone|所有人|全体)/gi, '').replace(/[\s，,、。.!！?？;；:：'"“”‘’()（）[\]【】~～-]+/g, ' ').trim().toLowerCase()
}
const isIdleRelayText = (text, everyone, priorBodies) => {
  const norm = normalizeRelayBody(text, everyone)
  if (norm === '' || (norm.length <= 45 && IDLE_ACK_BODY.test(norm))) return true
  return priorBodies.some(prev => prev !== '' && (prev === norm || (prev.length >= 8 && norm.length >= 8 && (prev.includes(norm) || norm.includes(prev)))))
}

// Logs written before rooms were versioned get sequence numbers in place.
const ensureRoomLog = (room) => {
  if (typeof room.seq !== 'number') {
    room.log = (room.log ?? []).map((line, index) => ({ ...line, seq: index + 1 }))
    room.seq = room.log.length
  }
  room.seen ??= {}
}

// A member's own lines are already in its Session, so only the others' are news.
const unseenLines = (room, memberId) => {
  const since = room.seen[memberId]
  if (since === undefined) return room.log.slice(-ROOM_FIRST_LOOK)
  return room.log.filter(line => line.seq > since && line.botId !== memberId).slice(-ROOM_DELTA_MAX)
}

// A notice keeps its fields, not a finished sentence: the line members read is written
// when it is read, so old entries still say what happened when the wording or the
// constants move on.
const noticeText = (line) => {
  if (line.reason === 'missed') return `${(line.names ?? []).join(' and ')} did not answer within ${line.minutes} minutes, so this round moved on without it. If it is still working, it posts its result later as a late reply; if it is urgent, the user can write here or the admin can follow up.`
  if (line.reason === 'paused' && line.idle) return `Paused: ${[line.from, ...(line.names ?? [])].filter(Boolean).join(' and ')} went back and forth ${line.limit} times without progress (no tool used, only thanks or repeats). The calls to @${(line.names ?? []).join(' and @')} wait until the user writes here; do not call them again.`
  if (line.reason === 'paused') return `Paused: Bots have called each other ${line.limit} times since the user last wrote here. The calls to @${(line.names ?? []).join(' and @')} wait until the user continues or writes here; do not call them again.`
  if (line.reason === 'final') return `${(line.names ?? []).join(' and ') || 'The admin'} marked the work final. No more rounds between members: a point that still matters goes to the admin in one line, calling no one.`
  if (line.reason === 'admin-passed') return `${(line.names ?? []).join(' and ') || 'The admin'} did not answer or call anyone; call a member with @Name.`
  return line.text ?? ''
}
// `text` is what to show of a message line, by default what the log keeps of it.
export const lineText = (line, text = line.text) => {
  if (line.kind === 'lookup') return `[${speakerOf(line)} looked up its own chat${line.text ? ` for "${line.text}"` : ''}]`
  if (line.kind === 'resumed') return `[${speakerOf(line)}'s work here was cut off when Qiao restarted; it is picking it back up and posts when done]`
  if (line.kind === 'cut') return `[${speakerOf(line)}'s work here was cut off by a restart again, so it stopped; ask it to go on if it still matters]`
  if (line.kind === 'stopped') return `[The user stopped ${speakerOf(line)}'s work here]`
  if (line.kind === 'done') return `[${speakerOf(line)} finished the work it was asked for]`
  if (line.kind === 'notice') return `[${noticeText(line)}]`
  // Qiao: a colleague the user shared the group with (qiao/room-members.js) is not the user.
  if (line.by !== undefined && line.botId === undefined) return `${speakerOf(line)} (the user's colleague, not the user): ${text}`
  return `${speakerOf(line)}: ${text}`
}
const transcript = (lines, textOfLine = line => line.text) => lines.map(line => lineText(line, textOfLine(line))).join('\n')

// Models often echo the transcript format ("Name: …") despite the instruction.
export const stripOwnName = (name, text) => text.replace(new RegExp(`^\\s*\\**${escapeRegExp(name)}\\**\\s*[:：]\\s*`), '').trim()
export const isPass = text => text === '' || /^\s*[[【(（]\s*pass\s*[\]】)）]|^\s*pass\s*[.。!！]?\s*$/i.test(text)

// Who "@" calls, in order, by the same rule the bubbles draw. `references` are the
// round's referenced conversations: each one's "@label" is a reference, not a call.
// Pass every member, the speaker too, so "@新 Bot 2" said by 新 Bot 2 is never read as
// a call to 新 Bot; the caller drops the speaker.
export const mentionsIn = (text, members, references = []) => {
  const found = []
  let all = false
  for (const span of mentionSpans(text, members, { references: references.flatMap(reference => reference.labels) })) {
    if (span.all) all = true
    else if (!found.includes(span.bot)) found.push(span.bot)
  }
  return { all, found }
}

// Qiao (§31, rule packs §19 2a): the colleagues a group is shared with ({ name }) that a text names
// with "@", by the same rule as Bots; the group's Bots go along so a Bot's longer name wins.
export const peopleIn = (text, people = [], bots = [], references = []) => {
  if (people.length === 0) return []
  const named = mentionsIn(text, [...bots, ...people.map(person => ({ name: person.name, person }))], references).found
  return named.filter(entry => entry.person !== undefined).map(entry => entry.person)
}

// Qiao (§19.8 follow-up): the Bots a text names by name without "@", the colleagues' "@Name" set aside first
// (a colleague 「小巧同学」 is not the Bot 小巧). A name of one character is too easily a word.
export const botsNamedIn = (text, bots = [], people = []) => {
  let rest = String(text ?? '')
  const names = people.map(person => String(person?.name ?? '').trim()).filter(Boolean).sort((a, b) => b.length - a.length)
  for (const name of names) rest = rest.split(`@${name}`).join(' ')
  return bots.filter((bot) => {
    const name = typeof bot?.name === 'string' ? bot.name.trim() : ''
    if (name.length < 2) return false
    // A Latin name is a whole word, any case; a Chinese one not the start of a longer name (小巧同学, 小巧们).
    const before = /^[A-Za-z0-9]/.test(name) ? '(?<![A-Za-z0-9_])' : ''
    const after = /[A-Za-z0-9]$/.test(name) ? '(?![A-Za-z0-9_])' : '(?!同学|老师|们|姐|哥|总(?!结|共|之|是|算)|工(?!作|具))'
    return new RegExp(`${before}${escapeRegExp(name)}${after}`, 'i').test(rest)
  })
}

// What the user referenced in this round, for a member that has not been shown it yet.
export const referenceNote = references => (references?.length
  ? `Conversations the user referenced in this round:\n\n${references.map(reference => reference.text).join('\n\n')}`
  : '')

// Qiao: the closing line of a member's turn in the group.
const ROOM_REPLY = 'Reply with your message for the group, no name prefix. When you are asked to do something, call your first tool in the same step as your opening note — if you stop without a tool call, your turn ends and no work runs. The group does not wait for you and sees what you write while you work. Reply [PASS] to stay silent when you have nothing new to add or the message is for someone else.'
const ROOM_CALLS = 'Writing "@Name" calls that member at once, to answer or to do what you ask, as soon as your message is posted: call members before you start on your own part. Members called in one message start together and do not see each other\'s replies until they post, so when one needs another\'s result, call the first and ask it to call the next. When a member finishes work you gave it, you answer its result. To only mention a member, write its name without "@".'

const slotLabel = (slot, self) => {
  if (slot.status === 'speaking') return slot === self ? `${slot.name} (you, now)` : `${slot.name} (answering now)`
  if (slot.status === 'posted') return `${slot.name} (posted)`
  if (slot.status === 'passed') return `${slot.name} (passed)`
  // Qiao: reacted to the line that called it and wrote nothing (qiao/group-ack.js).
  if (slot.status === 'acked') return `${slot.name} (reacted)`
  if (slot.status === 'missed') return `${slot.name} (no answer)`
  if (slot.status === 'working') return `${slot.name} (working on it; posts when done)`
  if (slot.status === 'waiting-approval') return `${slot.name} (waiting for the user's approval; posts when done)`
  if (slot.status === 'failed') return `${slot.name} (could not answer: error)`
  if (slot.status === 'left') return `${slot.name} (left the group)`
  return slot.name
}

const adminNote = room => [
  'You are this group\'s admin.',
  room.mode === 'admin' ? 'Plain messages come to you first: answer them, or call the members who should answer with @Name.' : '',
  '"@all" calls every member. When the user asks, change the group with update_group. When the deliverable meets what was asked, call finalize_group in the same step as the message that wraps it up: Qiao then starts no more rounds between members, and a wrap-up written without it lets them go on correcting each other.',
].filter(Boolean).join(' ')

// The opening turn of a group the user just made without a first message.
const roomKickoff = language => `The user just created this group and has not written yet. Greet the user in one short message and ask what they want this group to work on. Do not call members with @ yet, and do not reply [PASS]. No name prefix. Write in ${language ?? 'the user\'s language if known; otherwise Chinese'}.`

const ROOM_READ_MAX = 30
// Qiao: a release of parked rows is not posted again within this while one is out.
const RELEASE_AGAIN_MS = 10_000
// Qiao: the most posts Qiao makes into one group's Session in POST_CAP_MS: those with no words
// (a done, resumed, stopped or release event) and all. Past it a post is dropped, so no chain
// of host-made posts can run on (2026-11-25 lab: 11k empty done posts in one run).
const POST_CAP_MS = 10_000
const POST_CAP_EMPTY = 8
const POST_CAP_ALL = 30

// DSH cannot open the Session at all: it is gone, or its stored log is corrupt. DSH
// reports a corrupt log only in the message of a generic failure.
const lostSession = error => error?.code === 'session/not-found' || /\bis corrupt\b|\bcorrupt session log\b/i.test(String(error?.message ?? ''))
const fileLine = file => `[File "${file.name}" (${file.bytes} bytes) attached]`

// Qiao: the note on a message the user posts while the member works (it reads it at its
// next step); the member's next line is posted at once (roomStepText).
export const ROOM_NOTE_USER_WHILE_BUSY = 'the user wrote while you work: answer the user here in a sentence or two first, then go on with your work'

export function install(rt) {
  const { ctx } = rt

  // A long line keeps its start in state.json, which is written whole on every save,
  // and what a member reads of it (GROUP_LINE_READ) in a file of its own: written once,
  // before the state that names it, and removed with the line. All of it stays in the
  // group's Session, where the group chat shows it.
  const linesDir = join(rt.home, 'group-lines')
  const lineFile = (roomId, seq) => join(linesDir, roomId, `${seq}.txt`)
  const wholeLines = new Map()
  const lineKey = (roomId, seq) => `${roomId}/${seq}`
  const writes = () => rt.readOnly?.() === undefined

  function keepGroupLine(roomId, line, text) {
    const kept = headOf(text, TEXT_KEPT)
    if (kept.length === text.length) return line
    const read = headOf(text, GROUP_LINE_READ)
    wholeLines.set(lineKey(roomId, line.seq), read)
    if (writes()) {
      try {
        mkdirSync(join(linesDir, roomId), { recursive: true })
        writeFileSync(lineFile(roomId, line.seq), read, 'utf8')
      } catch (error) {
        rt.warn('ds-bot: group line %s/%s not kept whole: %s', roomId, line.seq, error)
      }
    }
    return { ...line, text: kept, length: text.length }
  }

  function dropGroupLine(roomId, line) {
    if (line.length === undefined) return
    wholeLines.delete(lineKey(roomId, line.seq))
    if (writes()) void rm(lineFile(roomId, line.seq), { force: true }).catch(() => {})
  }

  function dropGroupLines(roomId) {
    for (const key of wholeLines.keys()) if (key.startsWith(`${roomId}/`)) wholeLines.delete(key)
    if (writes()) void rm(join(linesDir, roomId), { recursive: true, force: true }).catch(() => {})
  }

  // After a restart the whole lines are read back before a member reads them.
  const loadGroupLines = room => Promise.all(room.log
    .filter(line => line.length !== undefined && !wholeLines.has(lineKey(room.id, line.seq)))
    .map(line => readFile(lineFile(room.id, line.seq), 'utf8').then(text => { wholeLines.set(lineKey(room.id, line.seq), text) }, () => {})))

  // What a member reads of a line: all of it, up to GROUP_LINE_READ.
  const memberText = room => (line) => {
    const read = line.length === undefined ? line.text : wholeLines.get(lineKey(room.id, line.seq))
    if (read === undefined) return `${line.text}… (cut; ${line.length} characters in all, the rest was not kept)`
    const length = line.length ?? read.length
    const shown = headOf(read, GROUP_LINE_READ)
    return length > shown.length ? `${shown}… (cut; ${length} characters in all)` : shown
  }

  const appendRoom = (room, line) => {
    room.seq += 1
    // Qiao (group @ to people, qiao/mentions.js): the colleagues the line names, by account.
    const mentions = rt.qiaoLineMentions?.(room, line)
    const log = [...room.log, keepGroupLine(room.id, { ...line, ...mentions, seq: room.seq }, line.text ?? '')]
    for (const gone of log.slice(0, -ROOM_LOG_MAX)) dropGroupLine(room.id, gone)
    room.log = log.slice(-ROOM_LOG_MAX)
  }
  Object.assign(rt, { keepGroupLine, dropGroupLines, qiaoAppendRoom: appendRoom })

  // A member's group Session, created on its first turn there. A new one starts with
  // a fresh look at the log and a brief of the member's own chat; the brief is the
  // first message, so it stays fixed and the prefix stays cacheable.
  async function groupSessionFor(room, member) {
    room.sessions ??= {}
    const known = room.sessions[member.id]
    if (known !== undefined) {
      await rt.ensureCapabilities(known)
      return { id: known, brief: undefined }
    }
    const id = await rt.createSession(`${member.name} · ${room.name}`, { dir: rt.workDirOf({ botId: member.id, roomId: room.id }) })
    // While the Session was made the member may have left or been deleted, the group been
    // deleted, or another turn made the member's Session first: the new one is not kept.
    // Undefined means the member is gone from the group.
    const gone = rt.roomOf(room.id) !== room || !room.members.includes(member.id) || rt.botOf(member.id) === undefined
    if (gone || room.sessions?.[member.id] !== undefined) {
      void ctx.workspaceRegistry.archiveSession(id, { stopActivity: true })
        .catch(error => rt.warn('ds-bot: unused group Session of %s in %s not archived: %s', member.name, room.name, error))
      return gone ? undefined : groupSessionFor(room, member)
    }
    room.sessions[member.id] = id
    rt.groupOwners.set(id, { botId: member.id, roomId: room.id })
    delete room.seen[member.id]
    const ref = await rt.desiredModel(member)
    if (ref !== undefined) {
      // Qiao: a seat takes the member's model and the seat's thinking level (qiao/effort.js).
      const seat = await rt.seatEffort(member, ref)
      await rt.selectSessionModel(id, { ...splitRef(ref), ...(seat === undefined ? {} : { reasoningEffort: seat }) })
        .catch(error => rt.warn('ds-bot: model for %s in %s not applied: %s', member.name, room.name, error))
    }
    await rt.applyPermission(member, id, room)
      .catch(error => rt.warn('ds-bot: permission for %s in %s not applied: %s', member.name, room.name, error))
    await rt.save()
    // The Session was resolved before the group owned it, so its scoped tools land now.
    await rt.resolveAgent(id)
      .catch(error => rt.warn('ds-bot: scoped tools for %s in %s not applied: %s', member.name, room.name, error))
    await rt.ensureCapabilities(id)
    return { id, brief: await rt.ownChatBrief(member) }
  }

  // Lines from before the round's opening message are kept apart from this round, so
  // an earlier round (an old count-off, say) never reads as part of the current one.
  // `files` are the files of the lines shown, which go to the member with the prompt.
  function roomPrompt(room, member, round, slot) {
    const peers = room.members.filter(id => id !== member.id).map(rt.botOf).filter(Boolean)
      .map(bot => `${bot.name}${rt.isAdminOf(room, bot.id) ? ' (admin)' : ''}`)
    const leads = rt.isAdminOf(room, member.id)
    const lines = unseenLines(room, member.id)
    const earlier = lines.filter(line => line.seq < round.startSeq).slice(-ROOM_EARLIER_MAX)
    const current = lines.filter(line => line.seq >= round.startSeq)
    const spokeThisRound = (room.seen[member.id] ?? 0) >= round.startSeq
    const members = `Members: the user${peers.length ? `, ${peers.join(', ')}` : ''} and you${leads ? ' (admin)' : ''}. ${ROOM_CALLS}`
    const notice = room.notice ? `Group notice (shared instructions for every member):\n${room.notice}` : ''
    // Qiao (Bot spec §39.6): the task's rows: the user's words and the others' parts at the start
    // of a member's row, where each row stands for the Bot that handed them out (qiao/rows.js).
    const qiaoRows = round.kickoff ? undefined : rt.qiaoRowsNote?.(room.sessions?.[member.id], { roomId: room.id, botId: member.id })
    if (round.kickoff) return { text: [members, notice, leads ? adminNote(room) : '', roomKickoff(rt.uiLanguage?.())].filter(Boolean).join('\n\n'), files: [] }
    // Members answering in this round are named with the round below.
    const answering = new Set(round.slots.filter(other => other.status === 'speaking').map(other => other.id))
    const working = workingIn(room).filter(item => item.bot.id !== member.id && !answering.has(item.bot.id))
      .map(item => ({ ...item, unread: unreadCount(room, item.bot.id) }))
    const text = [
      members,
      notice,
      leads ? adminNote(room) : '',
      qiaoRows ?? '',
      earlier.length ? `Earlier in the group, before this round (context only):\n${transcript(earlier, memberText(room))}` : '',
      current.length
        ? `This round so far${spokeThisRound ? ', since your last message' : ', starting with the new message'} (oldest first):\n${transcript(current, memberText(room))}`
        : 'Nothing new in this round since your last message.',
      round.shown?.includes(member.id) ? '' : referenceNote(round.references),
      working.length > 0 ? `Still at work on what they were asked; each posts here when done: ${working.map(item => `${item.bot.name} (${minutesSince(item.since)} min${item.unread > 0 ? `, with ${item.unread} group message(s) it has not read yet` : ''})`).join(', ')}.` : '',
      ...placeLines(round, slot),
      ROOM_REPLY,
    ].filter(Boolean).join('\n\n')
    return { text, files: [...earlier, ...current].flatMap(line => line.files ?? []) }
  }

  // Where a turn stands in its round: its place in the order when members take turns,
  // or who was called with it and answers at the same time; then the others' latest
  // calls in this round.
  function placeLines(round, slot) {
    const lines = []
    if (slot.handoff !== undefined) {
      // Steps hold Bot ids, so a member renamed while the work goes on keeps its place.
      const nameOf = id => rt.botOf(id)?.name ?? id
      const { step } = slot.handoff
      const steps = slot.handoff.steps.map(ids => ids.map(nameOf))
      // A member in several steps: the others named once each, and itself as "you".
      const others = ids => [...new Set(ids)].filter(id => id !== slot.id).map(nameOf)
      const earlierIds = slot.handoff.steps.slice(0, step).flat()
      const laterIds = slot.handoff.steps.slice(step + 1).flat()
      const before = others(earlierIds)
      const again = earlierIds.includes(slot.id)
      const after = [...others(laterIds), ...(laterIds.includes(slot.id) ? ['you again'] : [])]
      const peers = others(slot.handoff.steps[step])
      const waits = `once your part is done, background work included, and any member you call for it has finished; you need not call ${after.length === 1 ? 'it' : 'them'}. If your part fails, say so plainly.`
      const went = earlierIds.length === 0
        ? (peers.length === 0 ? 'You go first.' : 'Your step goes first.')
        : `${before.length > 0 ? `${before.join(', ')} went before you and finished` : 'The steps before yours are done'}${again ? '; this is your next part of it, after your earlier one' : ''}; what they did is in this round above, so build on it.`
      const nextIds = slot.handoff.steps[step + 1] ?? []
      const next = nextIds.map(id => (id === slot.id ? 'you again' : nameOf(id)))
      if (steps.every(names => names.length === 1)) {
        lines.push(`The work is handed on one after another: ${steps.flat().join(' → ')}. You are number ${step + 1} of ${steps.length}. ${went}`,
          after.length === 0 ? 'You are the last.' : `${after.join(', ')} start${after.length === 1 && after[0] !== 'you again' ? 's' : ''} after you, ${waits}`)
      } else {
        lines.push(`The work is handed on in steps: ${steps.map(names => names.join(' + ')).join(' → ')}. Members of one step work at the same time; a step starts once the step before is done. You are in step ${step + 1} of ${steps.length}${peers.length > 0 ? `, together with ${peers.join(', ')}, who do not see your reply until you post it` : ''}. ${went}`,
          next.length === 0 ? 'Yours is the last step.' : `${next.join(', ')} start${next.length === 1 && next[0] !== 'you again' ? 's' : ''} after your step, ${waits}`)
      }
    } else if (slot.ordered) {
      const order = round.slots.filter(other => other.ordered)
      const index = order.indexOf(slot)
      const after = order.length - index - 1
      lines.push(`Members answer this message one at a time: ${order.map(other => slotLabel(other, slot)).join(' → ')}.`,
        `You are number ${index + 1} of ${order.length}. ${index === 0 ? 'Nobody spoke before you' : `${index} went before you`}${after === 0 ? ', and you are the last.' : `; ${after} after you will see your message.`}`)
    } else {
      const together = round.slots.filter(other => other !== slot && other.batch === slot.batch && other.id !== slot.id)
      if (together.length > 0) lines.push(`Called together with you: ${together.map(other => other.name).join(', ')}. You answer at the same time and do not see each other's replies until they post.`)
    }
    const latest = new Map()
    for (const other of round.slots) if (other.id !== slot.id && !(slot.ordered && other.ordered)) latest.set(other.id, other)
    if (latest.size > 0) lines.push(`Also in this round: ${[...latest.values()].map(other => slotLabel(other, slot)).join(', ')}.`)
    return lines
  }

  // Members whose turn or DSH subagent in this group is running, and since when.
  const workingIn = room => room.members.flatMap((id) => {
    const sessionId = room.sessions?.[id]
    const entry = rt.live.get(sessionId)
    const bot = rt.botOf(id)
    if (bot === undefined) return []
    if (entry?.turn !== undefined) return [{ bot, since: entry.since ?? Date.now() }]
    if (sessionId !== undefined && rt.hasSubagents?.(sessionId)) {
      const subSince = rt.roomWorkView?.()?.[room.id]?.find(item => item.botId === id)?.since
      return [{ bot, since: subSince ?? Date.now() }]
    }
    return []
  })
  // How many group lines a member has not been shown yet, counted the same way a
  // round counts the lines it carries over (unseenLines), so the number a speaker
  // reads is the number the member would get. A turn the reply timeout cut short
  // may leave them unread, and the member is never called again: the next speaker
  // is told, so it knows the hand-off it waits on sits behind unread lines.
  const unreadCount = (room, botId) => unseenLines(room, botId).length
  const minutesSince = at => Math.max(1, Math.round((Date.now() - at) / 60000))

  // Active Bot-to-Bot call batches in groups: when Bot `by` calls one or more members
  // together (`@B @C`), the batch tracks which callees are still working so:
  // 1) a callee that finishes tool work within the round (< 15s) without writing `@by`
  //    still hands the result back to `by` (#619), and
  // 2) when multiple callees work in parallel, `by` is woken once when the last callee
  //    in the batch finishes rather than woken piecemeal on every early reply.
  const roomBatches = new Map()
  const memberBatch = new Map()
  const batchKeyOf = (roomId, botId) => `${roomId}:${botId}`

  const activeInRoom = (room, botId) => {
    const sessionId = room.sessions?.[botId]
    if (sessionId !== undefined && (rt.live.get(sessionId)?.turn !== undefined || rt.hasSubagents?.(sessionId) === true)) return true
    return [...rt.roomProgress.values()].some(round => round.roomId === room.id
      && round.slots.some(slot => slot.id === botId && (slot.status === 'waiting' || slot.status === 'speaking')))
  }

  const registerBatch = (roomId, by, callees) => {
    if (by === undefined || callees.length === 0) return undefined
    const batch = {
      key: randomUUID(),
      roomId,
      by,
      pending: new Set(callees.map(peer => peer.id)),
      done: [],
      worked: false,
      answered: false,
    }
    roomBatches.set(batch.key, batch)
    for (const peer of callees) {
      const mKey = batchKeyOf(roomId, peer.id)
      const prev = memberBatch.get(mKey)
      if (prev !== undefined) {
        prev.pending.delete(peer.id)
        if (prev.pending.size === 0) roomBatches.delete(prev.key)
      }
      memberBatch.set(mKey, batch)
    }
    return batch.key
  }
  // Qiao: whether the calls of a batch were all the user's; the call back with its results is only then
  // (callIn `owner`).
  const ownBatch = (key, owner) => {
    const batch = key === undefined ? undefined : roomBatches.get(key)
    if (batch !== undefined) batch.qiaoOwner = owner === true
  }
  // Qiao: what a Session posts while (or once) a turn of the user's own runs there marks the calls it makes
  // (postToRoom `qiaoOwner`; rt.qiaoOwnerTurn below).
  const ownerMark = sessionId => (rt.qiaoOwnerTurn(sessionId) ? { qiaoOwner: true } : {})
  // Whether the turn a Session runs, or last ran, is the user's own (local-agents spec §9.1). A group seat's: it
  // took the group's calls marked as the user's only, at least one; anything else in it makes it not: a group call
  // unmarked, a Bot's request or hand-off, a schedule, the end of a background job or a subagent, a retry.
  // Answers and notes on its own work do not count. Known after the turn ends, until the next starts, for its late
  // lines. A Bot's own chat: the user's own client sent what it took (qiao/message-origin.js qiaoUserOwnTurn: never
  // IM, a colleague, a Bot, a schedule), and no job's or subagent's end came into it.
  const ownTurns = new Map()
  const OWN_NEUTRAL = new Set(['reply', 'progress', 'report', 'stopped'])
  const OWN_OTHER_KINDS = new Set(['schedule', 'tool-jobs', 'subagent-settled', 'agent-message'])
  const ownState = (id) => {
    if (!ownTurns.has(id)) ownTurns.set(id, { inTurn: false, own: false, other: false, next: { own: false, other: false } })
    return ownTurns.get(id)
  }
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    if (event.type === 'turn/start') {
      const state = ownState(id)
      Object.assign(state, { inTurn: true, own: state.next.own, other: state.next.other, next: { own: false, other: false } })
    } else if (event.type === 'turn/end') {
      if (ownTurns.has(id)) ownTurns.get(id).inTurn = false
    } else if (event.type === 'user/message') {
      const source = event.data?.source
      const state = ownState(id)
      const mark = state.inTurn ? state : state.next
      if (source?.kind === 'user') {
        // A Bot's own chat: qiao/message-origin.js decides; a seat takes no typed message as the user's.
        if (!rt.chatOwners?.has(id)) mark.other = true
      } else if (source?.kind === REPLY_KIND) {
        // A card's answer: the user's own is neither; one from an IM chat is not theirs (channel.js `qiaoOwner`).
        if (source.qiaoOwner !== true) mark.other = true
      } else if (source?.kind === SOURCE_KIND) {
        if (source.role === 'room' && source.qiaoOwner === true) mark.own = true
        // A reply counts as an answer only when the asked Bot gave it (`qiaoAnswer`), not a note someone else wrote.
        else if (source.byHost !== true && !(OWN_NEUTRAL.has(source.role) && (source.role !== 'reply' || source.qiaoAnswer === true))) mark.other = true
      } else if (OWN_OTHER_KINDS.has(source?.kind)) mark.other = true
    }
  })
  rt.qiaoOwnerTurn = (sessionId) => {
    const state = ownTurns.get(sessionId)
    if (rt.chatOwners?.has(sessionId)) return rt.qiaoUserOwnTurn?.(sessionId) === true && state?.inTurn === true && !state.other
    if (state === undefined || !state.own || state.other) return false
    // The same rule as a Qiao-model seat's cards: a colleague wrote in the round that runs (qiao/member-approvals.js).
    return !(rt.groupOwners?.has(sessionId) && rt.qiaoMemberInitiator?.(sessionId) !== undefined)
  }
  // qiao/local-agents.js: a turn the team model answers is not the user's own work.
  rt.qiaoTurnNotOwn = (sessionId) => {
    const state = ownState(sessionId)
    ;(state.inTurn ? state : state.next).other = true
  }


  const markBatchWorked = (roomId, botId) => {
    const batch = memberBatch.get(batchKeyOf(roomId, botId))
    if (batch !== undefined) batch.worked = true
  }

  const pruneBatchPending = (room, batch) => {
    for (const otherId of batch.pending) {
      if (!room.members.includes(otherId) || !activeInRoom(room, otherId)) {
        batch.pending.delete(otherId)
        if (memberBatch.get(batchKeyOf(room.id, otherId)) === batch) memberBatch.delete(batchKeyOf(room.id, otherId))
      }
    }
  }

  const dropMemberFromBatch = (room, botId) => {
    const mKey = batchKeyOf(room.id, botId)
    const batch = memberBatch.get(mKey)
    if (batch === undefined) return undefined
    memberBatch.delete(mKey)
    batch.pending.delete(botId)
    pruneBatchPending(room, batch)
    if (batch.pending.size === 0) roomBatches.delete(batch.key)
    return batch
  }

  // A member's message in the round: in the log, for the members after it, and in the
  // round's replies, for the user. `extra.stepLine`: a line it wrote while it works.
  const postInRound = (room, round, member, text, duration, extra = {}) => {
    appendRoom(room, { who: member.name, botId: member.id, text })
    const reply = { botId: member.id, name: member.name, color: member.color, text, time: Date.now(), ...(duration === undefined ? {} : { duration }), ...lineTags(room, member, text, extra) }
    round.replies.push(reply)
    void rt.save().catch(() => {})
    return reply
  }
  // Qiao (工作过程, Bot spec §35, 2026-11-25): what the page needs of a member's line, kept with
  // it in the round's replies and the post's source, so the group's history keeps it: whom it is
  // for (`aud`, 'user' or 'bots', and the row it belongs to: qiao/group-process.js) and whether
  // it was written while the member works (`stepLine`, folded under 简洁). The host's rewrite
  // into plain words (qiao/group-plain.js, §35.5) is no longer asked for: 极简 shows the lines
  // between Bots as their rows' status instead.
  const lineTags = (room, member, text, extra = {}) => ({
    ...(rt.qiaoGroupAudience?.(room, member, text, extra) ?? {}),
    ...(extra.stepLine === true ? { stepLine: true } : {}),
  })

  // A line a member said during a turn that the turn's result takes the place of, per
  // group Session. On 2026-11-08 小满 wrote its finding, showed two screenshots with
  // `present` and wrote the finding again: both went into the group, 11 s apart, nearly
  // word for word. Text likeness cannot tell that from two real messages (0.66 there,
  // up to 0.71 between a member's start and end of a release), so it goes by what
  // happened in between: only tools that show the user something (SHOW_TOOLS), nobody
  // else said anything, the round is the same. A line that called members stays as it
  // is, so nobody is called twice; any other tool, a new turn or another line ends it.
  const revisable = new Map()
  const SHOW_TOOLS = new Set(['present', 'read_image'])
  const markRevisable = (sessionId, room, round, reply, text, member) => {
    if (callsIn(room, member, text)) revisable.delete(sessionId)
    else revisable.set(sessionId, { roomId: room.id, seq: room.seq, round, reply })
  }
  // Puts `text` in the place of the line the member said last in this turn, if it may.
  function revise(sessionId, room, text) {
    const last = revisable.get(sessionId)
    revisable.delete(sessionId)
    if (last === undefined || last.roomId !== room.id || room.seq !== last.seq) return false
    if (last.round.nudge === undefined || ![...rt.roomProgress.values()].includes(last.round) || !last.round.replies.includes(last.reply)) return false
    const line = room.log.at(-1)
    if (line?.seq !== last.seq) return false
    dropGroupLine(room.id, line)
    const { length: _, mentions: _mentions, mentionAt: _mentionAt, mentionQuiet: _mentionQuiet, ...base } = line
    // Qiao (qiao/mentions.js): whom the new words name; what the old ones named no longer counts.
    const mentions = rt.qiaoLineMentions?.(room, { ...base, text }, line)
    room.log = [...room.log.slice(0, -1), keepGroupLine(room.id, { ...base, ...mentions, text }, text)]
    last.reply.text = text
    // A line it wrote while it worked becomes its result: no longer one to fold.
    delete last.reply.stepLine
    void rt.save().catch(() => {})
    return true
  }
  rt.roomTurnStarted = (sessionId) => { revisable.delete(sessionId) }

  // A Session of the Bot other than `seat` with a turn running: its own chat, or its seat in
  // another group.
  const busyElsewhere = (botId, seat) => {
    const ids = [rt.chatOf?.(botId), ...Object.values(rt.state.rooms ?? {}).map(other => other.sessions?.[botId])]
    return ids.find(id => typeof id === 'string' && id !== seat && rt.live.get(id)?.turn !== undefined)
  }

  // One member turn inside the room; resolves to its final text, `{ failure }` when its
  // model call failed, `{ missed }` when it went quiet for too long, `{ approval }` when
  // it waits for the user's approval, `{ working }` when it goes on working without the
  // round, or null when the round was stopped. The wait restarts on each event of the
  // member's Session, so a member at work is never cut off. `by` is the member that
  // called it, which answers what the turn posts after the round moved on. What the
  // member writes before its last step is posted at once and collected in `said`, and
  // `heard` takes each such line once it is posted.
  async function roomTurn(room, member, sessionId, { text, files }, note, signal, round, by, said = [], heard = () => {}, onWork = () => {}, owner = false) {
    if (signal.aborted) return null
    const qiaoNote = note
    const startedAt = Date.now()
    const exchangeId = randomUUID()
    const turn = { botId: member.id, sessionId, exchangeId }
    const { started } = round
    started.push(turn)
    // The read position is the one of this turn's start, and moves only when the
    // delivery lands: a delivery that failed leaves the member where it was.
    const seenAt = room.seq
    // Checked before the delivery, which may start the turn at once.
    const busy = rt.live.get(sessionId)?.turn !== undefined || rt.hasSubagents?.(sessionId) === true
    const done = new Promise((resolve) => {
      let timer
      let grace
      const finish = (value) => {
        clearTimeout(timer)
        clearTimeout(grace)
        rt.roomWaiters.delete(exchangeId)
        resolve(value)
      }
      const touch = () => {
        clearTimeout(timer)
        timer = setTimeout(() => finish({ missed: true }), ROOM_REPLY_TIMEOUT_MS)
      }
      const work = () => {
        onWork()
        grace ??= setTimeout(() => finish({ working: true }), ROOM_WORK_GRACE_MS)
      }
      // `answer`: its answer to what the user wrote while it worked, which is no mid-work line.
      const say = (raw, { answer = false } = {}) => {
        const step = stripOwnName(member.name, raw)
        if (isPass(step)) return
        said.push(step)
        markRevisable(sessionId, room, round, postInRound(room, round, member, step, Date.now() - startedAt, { stepLine: !answer }), step, member)
        heard(step)
      }
      touch()
      rt.roomWaiters.set(exchangeId, { sessionId, botId: member.id, roomId: room.id, resolve: finish, fail: failure => finish({ failure }), touch, work, say, approval: () => finish({ approval: true }) })
      signal.addEventListener('abort', () => finish(null), { once: true })
    })
    try {
      // Qiao (2026-11-23): the user writing to a member at work heard nothing until its turn
      // ended. Qiao answers a line that calls it by name at once on its behalf
      // (qiao/side-answer.js); otherwise the member is told to answer first, and that answer
      // is posted at once.
      // Its seat free while a turn of it runs elsewhere (its own chat, another group): the same
      // answer at once, from there (2026-11-25 lab s6: with each work run once, 小满 worked in its
      // own chat; the user's "@小满 做到哪了？" opened its idle seat, whose first lines were steps,
      // and the user saw an answer after 21–37 s instead of 6–9 s).
      const userLine = (room.log ?? []).filter(line => line.kind === undefined).at(-1)
      const elsewhere = !busy && by === undefined && userLine?.botId === undefined ? busyElsewhere(member.id, sessionId) : undefined
      const fromUser = busy && by === undefined && userLine?.botId === undefined
      if (fromUser || elsewhere !== undefined) rt.qiaoSideAskInRoom?.({ room, member, sessionId, exchangeId, line: userLine, files, ...(elsewhere !== undefined ? { elsewhere } : {}) })
      await rt.deliver({ fromId: undefined, toId: member.id, sessionId, role: 'room', roomId: room.id, exchangeId, note: qiaoNote, text, files, steer: busy, ...(by ? { askedBy: by } : {}), ...(owner ? { qiaoOwner: true } : {}) })
      // The prompt reached the member: its read position moves on.
      room.seen[member.id] = seenAt
      // Still held by an earlier request: this turn cannot start until the user answers.
      if (rt.waitsForApproval?.(sessionId)) rt.roomWaiters.get(exchangeId)?.approval()
      // Still at earlier work: the call steers it at its next step; the round goes on.
      else if (busy) rt.roomWaiters.get(exchangeId)?.resolve({ working: true })
    } catch (error) {
      rt.warn('ds-bot: group delivery to %s failed: %s', member.name, error)
      rt.qiaoSideCancel?.({ exchangeId })
      // A delivery that failed is not a pass: the round shows it. Nothing here can
      // repair a lost Session, so the member's next turn in the group starts a new one.
      const lost = lostSession(error)
      if (lost && room.sessions?.[member.id] === sessionId) {
        rt.retireGroupSession(room, member.id)
        void rt.save().catch(() => {})
      }
      rt.roomWaiters.get(exchangeId)?.fail({ code: lost ? 'SESSION_RESET' : 'SESSION', message: String(error?.message ?? error).slice(0, 300) })
    }
    const reply = await done
    // A turn that ended leaves nothing for a stop to cancel.
    if ((typeof reply === 'string' || reply?.failure !== undefined) && !rt.hasSubagents?.(sessionId)) started.splice(started.indexOf(turn), 1)
    if (reply === null || typeof reply === 'object') return reply
    return stripOwnName(member.name, String(reply ?? '').trim())
  }

  // A member that reaches its context limit mid-turn goes on in a fresh Session, so a
  // waiter is also found by the member and group that Session now speaks for.
  const waitersOf = (sessionId) => {
    const owner = rt.groupOwners.get(sessionId)
    return [...rt.roomWaiters.values()].filter(waiter => waiter.sessionId === sessionId
      || (owner !== undefined && waiter.botId === owner.botId && waiter.roomId === owner.roomId))
  }
  rt.touchRoomTurn = (sessionId) => { for (const waiter of waitersOf(sessionId)) waiter.touch() }
  rt.failRoomTurn = (sessionId, failure) => {
    const waiters = waitersOf(sessionId)
    for (const waiter of waiters) waiter.fail(failure)
    return waiters.length > 0
  }
  rt.yieldRoomTurn = (sessionId) => { for (const waiter of waitersOf(sessionId)) waiter.approval() }
  // The team's own tools are quick; any other tool is the start of work.
  const QUICK_TOOLS = new Set(TEAM_TOOLS)
  rt.workRoomTurn = (sessionId, tool) => {
    if (!SHOW_TOOLS.has(tool)) revisable.delete(sessionId)
    if (QUICK_TOOLS.has(tool)) return
    const owner = rt.groupOwners.get(sessionId)
    if (owner !== undefined) markBatchWorked(owner.roomId, owner.botId)
    for (const waiter of waitersOf(sessionId)) waiter.work()
  }
  // The group Session's inbox changed: a running round looks for the user's messages
  // once DSH has finished the change.
  rt.nudgeRoom = (roomId) => {
    for (const round of rt.roomProgress.values()) {
      if (round.roomId === roomId) setImmediate(() => round.nudge?.())
    }
  }

  // Calls members into a round; the members one call names share a batch. Ordered calls
  // (a plain message everyone answers in turn) go ahead of the ordered calls still
  // waiting, in their own order; the others start as soon as their member is free. A
  // member still waiting is called once, with the newest note: an ordered call moves
  // it up the order, any other call lets it start at once. `by` is the calling member,
  // if a member called. `handoff` ({ chain, steps }: Bot ids, step by step) makes the
  // calls a hand-off: each member waits for the steps before its own (startable), and a
  // member in several steps gets a call for each. Any other call of a member waiting in a
  // hand-off calls it at once, as a call does; a call it has in a later step of a hand-off
  // it already took part in stays, so a rework call does not take the place of the push.
  // A member called by one in an earlier step of the hand-off it waits in keeps its place
  // there: it still starts once those steps are done, background work included.
  // Qiao: `owner`: the user set the call off, with their own words or through work of theirs; the mark stays
  // with the call wherever it waits, and calls that merge keep it only when each had it (qiao/local-agents.js:
  // a Bot on an agent of this computer works only on the user's own calls, spec §9.1).
  function callIn(round, callees, note, by, { ordered = false, handoff, user = false, dispatch = false, callback = false, card = false, owner = false } = {}) {
    if (callees.length === 0) return
    // Qiao (Bot spec §39.6): with the task sheet, the results of a request the user asked in a
    // Main Bot's own chat go back to that chat; its seat here speaks only when the user calls it.
    // A member's question to it mid-work goes to that chat at once (§39.5, qiao/task-sheet.js).
    if ((by !== undefined || callback) && !user) {
      callees = callees.filter((peer) => {
        if (rt.qiaoSeatQuiet?.(rt.roomOf(round.roomId), peer.id) !== true) return true
        if (by !== undefined && !callback) rt.qiaoSeatAsked?.(rt.roomOf(round.roomId), peer.id, by)
        return false
      })
    }
    if (callees.length === 0) return
    if (handoff !== undefined) return chainIn(round, callees, note, by, handoff, owner)
    callees = callees.filter(peer => !keepsHandoff(round, peer.id, by))
    if (callees.length === 0) return
    // Qiao (Bot spec §39.5): a call that hands a member work, by a Bot or by the user's @,
    // opens its row (qiao/steps.js); a member asked to answer a plain message or called back
    // for a result is not handed work. With the task sheet on, a call made in a member's words
    // a third time in a row from member to member is not placed: the task's lead decides
    // (qiao/task-sheet.js).
    if (by !== undefined || user) {
      const held = []
      let heldTask
      callees = callees.filter((peer) => {
        const row = rt.qiaoGroupCalled?.(rt.roomOf(round.roomId), peer.id, { by, user, dispatch, ...(card ? { card } : {}) })
        // Queued behind the row its member is at (Bot spec §39.5): parked until that one ends.
        if (row !== undefined && rt.qiaoRowWaits?.(row) === true) {
          parkRow(rt.roomOf(round.roomId), peer, row, note, by, owner)
          return false
        }
        if (row?.held !== true) return true
        held.push(peer)
        heldTask ??= row.taskId
        return false
      })
      if (held.length > 0) rt.qiaoCallsHeld?.(rt.roomOf(round.roomId), round, by, held, heldTask)
      if (callees.length === 0) return
    }
    round.batches = (round.batches ?? 0) + 1
    const batchKey = registerBatch(round.roomId, by, callees)
    ownBatch(batchKey, owner)
    let last
    for (const peer of callees) {
      const waiting = round.slots.findIndex(slot => slot.id === peer.id && slot.status === 'waiting' && !laterTurn(round, slot))
      const moves = waiting === -1 || (ordered && round.slots[waiting].ordered === true)
      const slot = waiting === -1 ? { id: peer.id, name: peer.name, status: 'waiting' } : round.slots[waiting]
      if (moves && waiting !== -1) round.slots.splice(waiting, 1)
      slot.note = note
      slot.batch = round.batches
      if (batchKey !== undefined) slot.batchKey = batchKey
      if (by === undefined) delete slot.by
      else slot.by = by
      if (owner && (waiting === -1 || slot.qiaoOwner === true)) slot.qiaoOwner = true
      else delete slot.qiaoOwner
      // Qiao: called by the user's own line (a message mid-round), for the ack tool (qiao/group-ack.js).
      if (user && by === undefined && !callback) slot.byUser = true
      else delete slot.byUser
      delete slot.handoff
      if (!moves) slot.ordered = false
      else if (!ordered) round.slots.push(slot)
      else {
        slot.ordered = true
        const queue = round.slots.findIndex(other => other.ordered && other.status === 'waiting')
        round.slots.splice(last ? round.slots.indexOf(last) + 1 : queue === -1 ? round.slots.length : queue, 0, slot)
        last = slot
      }
    }
    round.nudge?.()
  }
  // Qiao (Bot spec §39.5): a call into a running round from outside (qiao/task-sheet.js).
  rt.callInRound = (round, callees, note) => callIn(round, callees, note, undefined)
  // Qiao (Bot spec §39.5): a call whose row is queued behind the row its member is at waits with
  // the parked calls (room.paused, `qiaoRow`) until that row ends; releaseParked lets it go then.
  function parkRow(room, peer, row, note, by, owner = false) {
    if (room === undefined) return
    const parked = room.paused ?? []
    const there = parked.find(entry => entry.qiaoRow === row.id)
    if (there === undefined) parked.push({ id: peer.id, name: peer.name, note: note ?? 'you were called', ...(by !== undefined ? { by } : {}), qiaoRow: row.id, ...(owner ? { qiaoOwner: true } : {}) })
    else if (!owner) delete there.qiaoOwner
    room.paused = parked
    void rt.save().catch(() => {})
  }
  rt.qiaoParkRow = parkRow
  // The calls parked for rows that no longer wait go now: into the round that runs there, or a
  // round of their own (a quiet post that logs nothing). Whether any went.
  // At most one release post is out per room until the relay takes it in, and a parked call
  // whose row ended meanwhile is dropped here rather than released.
  const releasing = new Map()
  rt.qiaoReleaseRows = async (roomId) => {
    const room = rt.roomOf(roomId)
    if (room === undefined) return false
    const ended = entry => entry.qiaoRow !== undefined && rt.qiaoRowById?.(entry.qiaoRow)?.step?.endedAt !== undefined
    if ((room.paused ?? []).some(ended)) {
      const left = room.paused.filter(entry => !ended(entry))
      if (left.length > 0) room.paused = left
      else delete room.paused
      await rt.save()
    }
    const due = (room.paused ?? []).filter(entry => entry.qiaoRow !== undefined && !rowWaitsOf(entry))
    if (due.length === 0) return false
    const round = [...rt.roomProgress.values()].find(item => item.roomId === roomId && item.nudge !== undefined)
    if (round !== undefined) {
      releaseParked(room, round)
      round.nudge?.()
      await rt.save()
      return true
    }
    const sender = rt.botOf(due.find(entry => rt.botOf(entry.by) !== undefined)?.by) ?? room.members.map(rt.botOf).find(Boolean)
    if (sender === undefined) return false
    if (Date.now() - (releasing.get(room.id) ?? 0) < RELEASE_AGAIN_MS) return false
    releasing.set(room.id, Date.now())
    await postToRoom(room, sender, '', { quiet: true, qiaoRelease: true })
    return true
  }
  // The relay that takes a release in lets the next one go.
  rt.qiaoReleaseTaken = roomId => releasing.delete(roomId)
  const rowWaitsOf = (entry) => {
    const found = rt.qiaoRowById?.(entry.qiaoRow)
    return found !== undefined && rt.qiaoRowWaits?.(found.step) === true
  }
  // Whether a call of `id` by `by` leaves its waiting hand-off call as it is: `by` works in
  // a step before it. On 2026-11-08 小满, first of 小满 → 陆离 → 阿岚, ended with "`@陆离`
  // 复核这条时留意…" while its full test run still went on in the background; the call
  // started 陆离 at once, on a change whose tests were not through (they hung). The
  // member reads the call in the round when its step comes.
  function keepsHandoff(round, id, by) {
    if (by === undefined) return false
    const slot = round.slots.find(other => other.id === id && other.status === 'waiting' && !laterTurn(round, other))
    return slot?.handoff !== undefined && slot.handoff.steps.slice(0, slot.handoff.step).flat().includes(by)
  }
  // A hand-off's calls, one for each step a member is in. A member's first step takes
  // the place of a call it is still waiting on, as any call does.
  function chainIn(round, callees, note, by, handoff, owner = false) {
    round.batches = (round.batches ?? 0) + 1
    // Qiao (§39.5): each member of the hand-off gets its row now; a later step's waits, queued.
    if (by !== undefined) {
      callees = callees.filter((peer) => {
        const row = rt.qiaoGroupCalled?.(rt.roomOf(round.roomId), peer.id, { by, dispatch: true })
        if (row === undefined || rt.qiaoRowWaits?.(row) !== true) return true
        parkRow(rt.roomOf(round.roomId), peer, row, note, by, owner)
        return false
      })
      if (callees.length === 0) return
    }
    const batchKey = registerBatch(round.roomId, by, callees)
    ownBatch(batchKey, owner)
    for (const { id, step } of turnsIn(handoff.steps)) {
      const peer = callees.find(callee => callee.id === id)
      if (peer === undefined) continue
      const first = handoff.steps.findIndex(ids => ids.includes(id)) === step
      const waiting = first ? round.slots.findIndex(slot => slot.id === id && slot.status === 'waiting' && !laterTurn(round, slot)) : -1
      // The waiting call it takes the place of: taken out, and its mark kept.
      const slot = waiting === -1 ? { id, name: peer.name, status: 'waiting' } : round.slots.splice(waiting, 1)[0]
      Object.assign(slot, { id, name: peer.name, status: 'waiting', note, batch: round.batches, handoff: { ...handoff, step } })
      if (batchKey !== undefined) slot.batchKey = batchKey
      if (by === undefined) delete slot.by
      else slot.by = by
      if (owner && (waiting === -1 || slot.qiaoOwner === true)) slot.qiaoOwner = true
      else delete slot.qiaoOwner
      delete slot.ordered
      round.slots.push(slot)
    }
    round.nudge?.()
  }
  // Each (member, step) of a hand-off, step by step.
  const turnsIn = steps => steps.flatMap((ids, step) => ids.map(id => ({ id, step })))
  // A call of a member in a later step of a hand-off it already has a call in.
  const laterTurn = (round, slot) => slot.handoff !== undefined
    && round.slots.some(other => other !== slot && other.id === slot.id && other.handoff?.chain === slot.handoff.chain && other.handoff.step < slot.handoff.step)

  // Whether a waiting call can start now: its member answers nothing else in this
  // round, and an ordered call waits for the ordered calls before it. A hand-off's later
  // step waits for the steps before it: their members, and anyone they called, done
  // with their turns and with any work left going in the background after them (a job,
  // a subagent, an approval), so a review starts on the finished change and the release
  // on the review, rework the reviewer sent back included. Members outside the hand-off
  // (another post's, called together) do not hold it.
  const startable = (round, slot) => {
    if (slot.status !== 'waiting' || round.slots.some(other => other.id === slot.id && other.status === 'speaking')) return false
    if (slot.handoff !== undefined) return slot.handoff.step === 0 || stepsBeforeDone(round, slot)
    if (!slot.ordered) return true
    const at = round.slots.indexOf(slot)
    return round.slots.every((other, index) => !other.ordered || other === slot || (other.status !== 'speaking' && !(other.status === 'waiting' && index < at)))
  }
  const stepsBeforeDone = (round, slot) => {
    const room = rt.roomOf(round.roomId)
    const earlier = new Set(slot.handoff.steps.slice(0, slot.handoff.step).flat())
    // A member's own call in this or a later step of the same hand-off is no part of the
    // steps before (the developer's push after the review).
    const ahead = other => other.handoff?.chain === slot.handoff.chain && other.handoff.step >= slot.handoff.step
    const involved = other => other !== slot && !ahead(other) && (earlier.has(other.id) || (other.by !== undefined && earlier.has(other.by)))
    return round.slots.every(other => !involved(other) || settled(room, other)) && (room === undefined || [...earlier].every(id => !atWork(room, id)))
  }
  // A call is settled once its turn is over and its member is not at work there: a turn
  // the reply timeout moved on from (`missed`) may well still run.
  const settled = (room, slot) => {
    if (slot.status === 'waiting' || slot.status === 'speaking') return false
    return room === undefined || !atWork(room, slot.id)
  }
  // A member's turn in the group or what it left running there.
  const atWork = (room, botId) => {
    const sessionId = room.sessions?.[botId]
    return sessionId !== undefined && (rt.live.get(sessionId)?.turn !== undefined || rt.hasSubagents?.(sessionId) === true)
  }

  // Calls the idle ping-pong guard parked (`idle`) run once the user writes: in the
  // round the user's message opens, or in the running round that takes it in.
  // LEGACY: groups used to park Bot calls past a relay limit until the user went on;
  // calls still parked from then run in the group's next round. Either way they join
  // the round's speakers, and one already waiting in the round is not called twice.
  const releaseParked = (room, round) => {
    const parked = room.paused ?? []
    // Qiao: a call whose row still waits behind another stays parked; one whose row ended meanwhile
    // (stopped, withdrawn) goes without a turn.
    const gone = parked.filter(entry => entry.qiaoRow !== undefined && rt.qiaoRowById?.(entry.qiaoRow)?.step?.endedAt !== undefined)
    const due = parked.filter(entry => !gone.includes(entry) && (entry.qiaoRow !== undefined ? !rowWaitsOf(entry) : entry.idle !== true || round.userMessage === true))
    if (due.length === 0 && gone.length === 0) return
    // A gone call leaves even when nothing is due: kept, it read as due to qiaoReleaseRows, which
    // posted a release for it again and again.
    const left = parked.filter(entry => !due.includes(entry) && !gone.includes(entry))
    if (left.length > 0) room.paused = left
    else delete room.paused
    for (const entry of due) {
      const waiting = round.slots.find(slot => slot.id === entry.id && slot.status === 'waiting')
      if (waiting !== undefined && entry.qiaoOwner !== true) delete waiting.qiaoOwner
      if (waiting !== undefined) continue
      const peer = rt.botOf(entry.id)
      const batchKey = peer && entry.by !== undefined ? registerBatch(room.id, entry.by, [peer]) : undefined
      ownBatch(batchKey, entry.qiaoOwner === true)
      if (entry.by !== undefined && entry.qiaoRow === undefined) rt.qiaoGroupCalled?.(room, entry.id, { by: entry.by })
      round.batches = (round.batches ?? 0) + 1
      round.slots.push({
        id: entry.id, name: entry.name, status: 'waiting', batch: round.batches,
        ...(batchKey !== undefined ? { batchKey } : {}),
        ...(entry.note !== undefined ? { note: entry.note } : {}),
        ...(entry.by !== undefined ? { by: entry.by } : {}),
        ...(entry.qiaoOwner === true ? { qiaoOwner: true } : {}),
      })
    }
  }

  // The user's messages waiting in the group Session's inbox while a round runs, from
  // the composer whether it queued or steered them. Images and chat references are
  // only read when the Session takes the message itself, so a message with either
  // stays for the next round, and so does everything after it in that list.
  const waitingLines = agent => ['nextStep', 'nextTurn'].flatMap((list) => {
    const lines = []
    for (const message of agent?.inbox?.[list] ?? []) {
      if (message.source?.kind !== 'user') continue
      const content = Array.isArray(message.content) ? message.content : []
      const text = textOf(content)
      if (text === '' || content.some(block => block?.type !== 'text') || text.includes('dsh-session:')) break
      // Qiao: a colleague's message in a shared group (qiao/room-members.js).
      const by = rt.qiaoRoomAuthor?.(agent?.id, message.source?.rpcId)
      // Qiao (Bot spec §39.16): a card's answer keeps its mark into the log (qiao/steps.js callOf).
      const card = rt.qiaoIsCardPost?.(message.source?.rpcId) === true
      lines.push({ id: message.id, text, ...(by ? { by } : {}), ...(card ? { card } : {}), ...(typeof message.source?.rpcId === 'string' ? { rpcId: message.source.rpcId } : {}) })
    }
    return lines
  })

  // Messages the user sent while this round is running post into the log at once, so
  // every turn that starts from now on sees them. The members the message's own round
  // would open with answer it inside this round, as soon as they are free. Each message
  // leaves the Session's inbox, so it does not open another round when this one ends.
  function drainRoomInbox(room, round, agent) {
    // The greeting's prompt tells the admin the user has not written yet.
    if (round.kickoff) return
    const lines = waitingLines(agent).filter(line => agent.inbox.remove(line.id))
    if (lines.length === 0) return
    round.idleRelays = 0
    round.userMessage = true
    const members = room.members.map(rt.botOf).filter(Boolean)
    for (const line of lines) {
      appendRoom(room, { ...(line.by ? { who: line.by.name, by: line.by } : { who: 'User' }), text: line.text, ...(line.card ? { card: true } : {}) })
      round.replies.push({ kind: 'user', text: line.text, time: Date.now(), ...(line.by ? { by: line.by } : {}), ...(line.rpcId ? { rid: line.rpcId } : {}) })
      const { all, found } = mentionsIn(line.text, members)
      const note = all || found.length > 0 ? 'the user mentioned you' : 'new message from the user'
      const opener = { text: line.text, ...(line.card ? { card: true } : {}), ...(line.rpcId ? { rpcId: line.rpcId } : {}) }
      const { speakers, ordered } = openingCall(room, opener)
      // Qiao: a 「收到」 mid-round gets its 👍 too (qiao/group-ack.js; the word list only, no model call
      // here), and opens no final group again; anything else does.
      if (rt.qiaoAckOnly?.(room, opener) === true) rt.qiaoAckNote?.(room, opener)
      else delete room.qiaoFinal
      callIn(round, speakers, note, undefined, { ordered, user: all || found.length > 0, ...(line.card ? { card: true } : {}), ...(line.by === undefined && rt.qiaoUserRequest?.(line.rpcId) === true ? { owner: true } : {}) })
    }
    releaseParked(room, round)
    void rt.save().catch(() => {})
  }

  // The members a member's message calls: those it names with @, or everyone when the
  // admin writes "@all" (only the admin, so a member cannot set off a storm). A turn
  // calls each member once, however many of its lines name it.
  // When Bots bounce 0-tool repetitive or ack-only messages back and forth for
  // ROOM_IDLE_RELAY_LIMIT consecutive turns, the next call is parked in `room.paused`
  // with a notice until the user writes.
  function callFrom(room, round, member, text, called, { worked = false, byBot = false, owner = false } = {}) {
    const everyone = room.members.map(rt.botOf).filter(Boolean)
    const others = everyone.filter(other => other.id !== member.id)
    const { all, found: named } = mentionsIn(text, everyone)
    const found = named.filter(other => other.id !== member.id)
    const leads = rt.isAdminOf(room, member.id)
    const calls = leads && all ? [...found, ...others.filter(other => !found.includes(other))] : found
    // Qiao: after finalize_group a member's @ calls nobody (qiao/group-final.js). With the task
    // sheet on, a Main Bot's "@Name" in its words only mentions: it hands work out with its tools
    // (Bot spec §39.5, qiao/task-sheet.js).
    const callees = (rt.qiaoCallees?.(room, member, leads, calls) ?? calls).filter(peer => !called.has(peer.id))
    for (const peer of callees) called.add(peer.id)
    if (callees.length === 0) return
    if (worked) {
      round.idleRelays = 0
    } else if (byBot) {
      const history = round.botBodies?.get(member.id) ?? []
      if (isIdleRelayText(text, everyone, history)) round.idleRelays = (round.idleRelays ?? 0) + 1
      else round.idleRelays = 0
      const norm = normalizeRelayBody(text, everyone)
      if (norm !== '') (round.botBodies ??= new Map()).set(member.id, [...history, norm])
      if ((round.idleRelays ?? 0) >= ROOM_IDLE_RELAY_LIMIT) {
        const parked = room.paused ?? []
        for (const peer of callees) {
          const there = parked.find(entry => entry.id === peer.id)
          if (there === undefined) parked.push({ id: peer.id, name: peer.name, note: `${member.name} mentioned you`, by: member.id, idle: true, ...(owner ? { qiaoOwner: true } : {}) })
          else if (!owner) delete there.qiaoOwner
        }
        room.paused = parked
        const names = callees.map(peer => peer.name)
        appendRoom(room, { who: 'Qiao', kind: 'notice', reason: 'paused', idle: true, from: member.name, limit: ROOM_IDLE_RELAY_LIMIT, names })
        round.replies.push({ kind: 'paused', idle: true, botId: member.id, name: member.name, color: member.color, count: ROOM_IDLE_RELAY_LIMIT, limit: ROOM_IDLE_RELAY_LIMIT, names, time: Date.now() })
        void rt.save().catch(() => {})
        return
      }
    } else {
      const norm = normalizeRelayBody(text, everyone)
      if (norm !== '') (round.botBodies ??= new Map()).set(member.id, [...(round.botBodies?.get(member.id) ?? []), norm])
    }
    callIn(round, callees, `${member.name} mentioned you`, member.id, { owner })
  }

  // A round runs every call that can start, and wakes when a turn ends, a call comes
  // in, the user writes or the round is stopped. It ends when no turn runs and no call
  // or message waits. The inbox check keeps a message sent during the last turn inside
  // this round.
  async function runRound(room, round, signal, agent) {
    const turns = new Set()
    let due = true
    let wake = () => {}
    round.nudge = () => { due = true; wake() }
    signal.addEventListener('abort', round.nudge, { once: true })
    // A hand-off waits for work that ends without a group event (a job, a subagent), so
    // the round looks again now and then while one waits.
    const poll = setInterval(() => { if (round.slots.some(slot => slot.handoff !== undefined && slot.status === 'waiting')) round.nudge() }, HANDOFF_POLL_MS)
    poll.unref?.()
    while (!signal.aborted) {
      if (!due) await new Promise((resolve) => { wake = resolve })
      due = false
      if (signal.aborted) break
      drainRoomInbox(room, round, agent)
      for (const slot of round.slots) {
        if (!startable(round, slot)) continue
        const turn = memberTurn(room, round, slot, signal)
          .catch(error => rt.warn('ds-bot: group turn of %s in %s failed: %s', slot.name, room.name, error))
          .finally(() => { turns.delete(turn); round.nudge() })
        turns.add(turn)
      }
      // The greeting round leaves the user's messages for a round of their own.
      if (turns.size === 0 && !round.slots.some(slot => slot.status === 'waiting') && (round.kickoff || waitingLines(agent).length === 0)) break
    }
    clearInterval(poll)
    await Promise.allSettled([...turns])
    delete round.nudge
    // The admin was alone with the user's message and passed: the round ends with
    // nothing said. The group says so once, so the user knows to call a member.
    const alone = round.soleAdmin !== undefined && round.slots.find(slot => slot.id === round.soleAdmin.id)?.status === 'passed'
    // An answer that came, or is still coming, means the round is not left silent.
    const answered = round.slots.some(slot => ['posted', 'working', 'waiting-approval'].includes(slot.status))
    if (alone && !answered) {
      appendRoom(room, { who: 'Qiao', kind: 'notice', reason: 'admin-passed', names: [round.soleAdmin.name] })
      // The round the user watched shows the same notice as one line of its replies.
      round.replies.push({ kind: 'admin-passed', botId: round.soleAdmin.id, name: round.soleAdmin.name, color: round.soleAdmin.color, time: Date.now() })
      await rt.save()
      await rt.qiaoGroupPaused?.(room, round)?.catch(error => rt.warn('ds-bot: the pause of %s was not told: %s', room.name, error))
    }
  }

  // One call's turn in the round. Its status says how it ended; what it says calls
  // members as soon as each line is posted.
  async function memberTurn(room, round, slot, signal) {
    const member = rt.botOf(slot.id)
    // Settings may change mid-round, for example when the admin removes someone.
    if (member === undefined || !room.members.includes(slot.id)) {
      slot.status = 'left'
      dropMemberFromBatch(room, slot.id)
      rt.qiaoGroupCallFailed?.(room.id, slot.id, 'withdrawn')
      return
    }
    slot.status = 'speaking'
    let session
    try {
      session = await groupSessionFor(room, member)
    } catch (error) {
      rt.warn('ds-bot: group Session for %s in %s failed: %s', member.name, room.name, error)
      slot.status = 'failed'
      dropMemberFromBatch(room, member.id)
      rt.qiaoGroupCallFailed?.(room.id, member.id, 'error')
      round.failed.push(member.name)
      round.replies.push({ kind: 'failed', botId: member.id, name: member.name, color: member.color, code: 'SESSION', text: String(error?.message ?? error).slice(0, 300), time: Date.now() })
      return
    }
    if (session === undefined) {
      slot.status = 'left'
      dropMemberFromBatch(room, member.id)
      rt.qiaoGroupCallFailed?.(room.id, member.id, 'withdrawn')
      return
    }
    await loadGroupLines(room)
    const prompt = roomPrompt(room, member, round, slot)
    round.shown?.push(member.id)
    const text = session.brief === undefined ? prompt.text : `${session.brief}\n\n${prompt.text}`
    const said = []
    const called = new Set()
    const startedAt = Date.now()
    let worked = false
    const onWork = () => {
      worked = true
      slot.worked = true
      round.idleRelays = 0
      markBatchWorked(room.id, member.id)
    }
    const reply = await roomTurn(
      room, member, session.id, { text, files: prompt.files }, slot.note ?? 'your turn', signal, round, slot.by, said,
      line => callFrom(room, round, member, line, called, { worked, byBot: slot.by !== undefined, owner: slot.qiaoOwner === true }),
      onWork,
      slot.qiaoOwner === true,
    )
    const final = typeof reply === 'string' && !isPass(reply) ? reply : undefined
    const subRunning = rt.hasSubagents?.(session.id) === true
    if (reply?.failure !== undefined) {
      // Not a pass: the user sees why the member is silent, and the round goes on.
      slot.status = 'failed'
      round.failed.push(member.name)
      const { code, status, message } = reply.failure
      round.replies.push({ kind: 'failed', botId: member.id, name: member.name, color: member.color, code, ...(status ? { status } : {}), text: message, time: Date.now() })
    } else if (reply?.approval) {
      // The member's turn goes on in the background and posts when it ends.
      slot.status = 'waiting-approval'
      round.replies.push({ kind: 'approval', botId: member.id, name: member.name, color: member.color, time: Date.now() })
    } else if (reply?.working) {
      slot.status = 'working'
      markBatchWorked(room.id, member.id)
      round.replies.push({ kind: 'working', botId: member.id, name: member.name, color: member.color, time: Date.now() })
    } else if (subRunning) {
      if (final !== undefined) {
        if (!revise(session.id, room, final)) postInRound(room, round, member, final, Date.now() - startedAt)
        callFrom(room, round, member, final, called, { worked: true, byBot: slot.by !== undefined, owner: slot.qiaoOwner === true })
      }
      slot.status = 'working'
      markBatchWorked(room.id, member.id)
      round.replies.push({ kind: 'working', botId: member.id, name: member.name, color: member.color, time: Date.now() })
    } else if (final !== undefined || (typeof reply === 'string' && said.length > 0)) {
      slot.status = 'posted'
      if (final !== undefined) {
        if (!revise(session.id, room, final)) postInRound(room, round, member, final, Date.now() - startedAt)
        callFrom(room, round, member, final, called, { worked, byBot: slot.by !== undefined, owner: slot.qiaoOwner === true })
      }
    } else if (slot.acked && typeof reply === 'string') {
      // Qiao: a reaction instead of a line (qiao/group-ack.js): acknowledged, not silent.
      slot.status = 'acked'
    } else {
      slot.status = typeof reply === 'string' ? 'passed' : 'missed'
      round.passed.push(member.name)
      if (reply?.missed) {
        round.replies.push({ kind: 'missed', botId: member.id, name: member.name, color: member.color, time: Date.now() })
        // The round moved on without this member: the log shows the call and then
        // silence, which reads as a lost message. The group is told the baton was
        // dropped, and what brings the member back.
        appendRoom(room, { who: 'Qiao', kind: 'notice', reason: 'missed', names: [member.name], minutes: Math.round(ROOM_REPLY_TIMEOUT_MS / 60000) })
      }
    }
    // Settle the member's place in its call batch when its work did not continue in the background.
    if (slot.status !== 'working') {
      const batch = (slot.batchKey ? roomBatches.get(slot.batchKey) : undefined) ?? memberBatch.get(batchKeyOf(room.id, member.id))
      if (batch !== undefined) {
        if (slot.qiaoOwner !== true) batch.qiaoOwner = false
        if (slot.status === 'posted') {
          batch.done.push(member.name)
          if (called.size > 0) batch.answered = true
          if (worked) batch.worked = true
        }
        dropMemberFromBatch(room, member.id)
        if (batch.pending.size === 0 && batch.done.length > 0 && batch.worked && !batch.answered && !signal.aborted) {
          const caller = rt.botOf(batch.by)
          // A caller still waiting in this round reads the results when it starts. One
          // still in its own turn cannot see them, so it answers in a turn after that one.
          const waitingCaller = caller === undefined ? undefined : round.slots.find(other => other.id === caller.id && other.status === 'waiting')
          if (caller !== undefined && room.members.includes(caller.id) && waitingCaller === undefined) {
            callIn(round, [caller], `${batch.done.join(' and ')} finished the work you asked for`, undefined, { callback: true, owner: batch.qiaoOwner === true })
          }
          if (waitingCaller !== undefined && batch.qiaoOwner !== true) delete waitingCaller.qiaoOwner
          // Qiao: the caller reads the results in the turn it waits for: that turn owes them a
          // wrap-up, so it is no cue to only react (qiao/group-ack.js).
          if (waitingCaller !== undefined) delete waitingCaller.byUser
        }
      }
    }
  }

  ctx.tools.register(defineTool({
    name: 'group_relay',
    description: 'Group chat relay only. Deliver the latest user message to the Bots it calls in this group chat, and collect their replies.',
    parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    async execute(_args, exec) {
      await rt.load()
      const room = rt.roomOf(exec.agent?.id)
      if (room === undefined) return JSON.stringify({ error: 'Not a group chat' })
      ensureRoomLog(room)
      // Everything queued since the last relay is posted in order, so messages that the
      // Session folds into one turn are not lost; the newest one picks the speakers.
      const queued = rt.roomInbox.get(room.id) ?? []
      rt.roomInbox.delete(room.id)
      const posts = queued.length > 0 ? queued : [{ text: '' }]
      if (posts.some(post => post.qiaoRelease)) rt.qiaoReleaseTaken?.(room.id)
      // A post a running round already logged stays inside the round this relay opens.
      const startSeq = Math.min(room.seq + 1, ...posts.map(post => post.logged).filter(seq => typeof seq === 'number'))
      // The opening greeting is a cue for the admin, not a line of the group; a member's
      // late failure, its work picked up after a restart, its work the user stopped, or
      // the end of work whose result it already posted is an event of the round.
      const event = item => item.failed || item.resumed || item.stopped || item.done || item.qiaoRelease
      // A user post has no botId and is no round event or kickoff (from upstream 777037b).
      // Qiao: a Main Bot's post made behind the user's message counts as the user's own
      // (`release: 'user'`, qiao/group-pause.js).
      const userPost = post => (post.botId === undefined || post.release === 'user') && post.kickoff !== true && !event(post)
      for (const post of posts.filter(item => !item.kickoff && !event(item) && item.logged === undefined)) {
        // Image readings go into the log only; `@` names are picked from what the user typed.
        // A file stays with its line and reaches each member the line is shown to.
        const readings = post.images === undefined ? [] : await rt.imagesForGroup(post.images, room.id)
        const text = [post.text, ...readings, ...(post.files ?? []).map(fileLine)].filter(Boolean).join('\n')
        appendRoom(room, {
          ...(post.botId ? { who: rt.botOf(post.botId)?.name ?? post.name ?? 'Bot', botId: post.botId } : post.by ? { who: post.by.name, by: post.by } : { who: 'User' }),
          text,
          ...(post.files === undefined ? {} : { files: post.files }),
          ...(post.card ? { card: true } : {}),
          ...(typeof post.mentionAsk === 'string' ? { mentionAsk: post.mentionAsk } : {}),
        })
      }
      // Qiao: a person's 「收到」 that calls no one (qiao/group-ack.js) neither picks the speakers
      // over a request queued with it nor opens a final group again.
      await rt.qiaoAckJudge?.(room, posts.filter(post => post.logged === undefined), exec.signal)
      const quietAck = post => post.botId === undefined && rt.qiaoAckOnly?.(room, post) === true
      for (const post of posts) if (quietAck(post)) rt.qiaoAckNote?.(room, post)
      // Qiao: the user's message or the admin's post opens a final group again (qiao/group-final.js).
      rt.qiaoReopen?.(room, posts.filter(post => !quietAck(post)))
      await rt.save()
      // An event post, and a member post that calls nobody, never pick the speakers
      // over a message queued with them. A post whose members an earlier round already
      // called (`called`) picks none.
      const callsNobody = post => post.member === true && openingSpeakers(room, post).length === 0
      const open = posts.filter(post => post.called !== true)
      const opener = open.findLast(post => !event(post) && !callsNobody(post) && !quietAck(post)) ?? open.findLast(post => !event(post)) ?? open.at(-1) ?? { text: '', quiet: true }
      const references = posts.flatMap(post => post.references ?? [])
      // A member a Bot's post calls by name works for that Bot.
      const named = opener.botId === undefined ? [] : mentionsIn(opener.text ?? '', room.members.map(rt.botOf).filter(Boolean)).found
      const opening = openingCall(room, opener)
      const { ordered, handoff } = opening
      // Qiao (Bot spec §39.6): a Bot's post does not open the seat of a Main Bot whose request's
      // results go back to its own chat (callIn has the same rule).
      // A member's question to it mid-work goes to that chat at once (§39.5, qiao/task-sheet.js).
      const speakers = opener.botId !== undefined && opener.release !== 'user' ? opening.speakers.filter((member) => {
        if (rt.qiaoSeatQuiet?.(room, member.id) !== true) return true
        if (named.includes(member)) rt.qiaoSeatAsked?.(room, member.id, opener.botId, opener.text)
        return false
      }) : opening.speakers
      const chain = handoff === undefined ? undefined : { chain: randomUUID(), steps: handoff }
      // Qiao: the calls this relay makes are the user's own only when every message it opens with is: the
      // user's own line, or a Bot's post marked so (callIn `owner`). A colleague's line, a schedule, the
      // group's greeting, a post unmarked are not; events that call nobody do not count.
      const neutral = post => post.failed || post.resumed || post.stopped || post.qiaoRelease
      // A line is the user's only when their own client sent it (qiao/message-origin.js): no author found is
      // not enough (one lost in a restart would read as theirs).
      const ownPost = post => (post.botId === undefined ? post.by === undefined && post.schedule !== true && post.kickoff !== true && rt.qiaoUserRequest?.(post.rpcId) === true : post.qiaoOwner === true)
      const counted = open.filter(post => !neutral(post))
      const owner = queued.length > 0 && counted.length > 0 && counted.every(ownPost)
      const calledByOpener = speakers.filter(member => named.includes(member))
      const openingBatchKey = opener.botId !== undefined && calledByOpener.length > 0 ? registerBatch(room.id, opener.botId, calledByOpener) : undefined
      ownBatch(openingBatchKey, owner)
      // The admin alone with the user's message: when it passes, the round ends with
      // nothing said, and the group says so once.
      const admin = room.members.map(rt.botOf).filter(Boolean).find(bot => rt.isAdminOf(room, bot.id))
      const soleAdmin = opener.botId === undefined && !opener.kickoff && room.mode === 'admin' && admin !== undefined
        && speakers.length === 1 && speakers[0].id === admin.id
      const round = {
        roomId: room.id,
        members: room.members,
        startSeq,
        ...(posts.some(userPost) ? { userMessage: true } : {}),
        ...(opener.kickoff ? { kickoff: true } : {}),
        ...(references.length > 0 ? { references, shown: [] } : {}),
        slots: (chain ? turnsIn(chain.steps).map(({ id, step }) => ({ member: speakers.find(bot => bot.id === id), step })) : speakers.map(member => ({ member }))).filter(({ member }) => member !== undefined).map(({ member, step }) => ({
          id: member.id, name: member.name, status: 'waiting', batch: 1,
          ...(ordered ? { ordered: true } : {}),
          ...(chain ? { handoff: { ...chain, step } } : {}),
          ...(opener.kickoff ? { note: 'the group was just created' } : {}),
          ...(named.includes(member) ? { by: opener.botId, ...(openingBatchKey ? { batchKey: openingBatchKey } : {}) } : {}),
          ...(owner ? { qiaoOwner: true } : {}),
          // Qiao: opened by the user's own line, for the ack tool (qiao/group-ack.js).
          ...(userPost(opener) && opener.botId === undefined && !opener.done && !opener.late && !opener.progress && !opener.schedule ? { byUser: true } : {}),
          ...(opener.done ? { note: `${opener.name ?? 'a member'} finished the work you asked for` } : {}),
        })),
        batches: 1,
        ...(soleAdmin ? { soleAdmin: { id: admin.id, name: admin.name, color: admin.color } } : {}),
        replies: [],
        passed: [],
        failed: [],
        started: [],
        reportTo: posts.filter(post => post.reportBack).map(post => post.botId),
        // The work the opening posts wait to hear back on (resume.js settleGroupPosts).
        subs: open.filter(post => post.reportBack && post.sub !== undefined).map(post => post.sub),
      }
      // Qiao (Bot spec §39.5): the calls the opening message makes that hand members work open
      // their rows (qiao/steps.js): a Bot's post naming them, the user's @.
      if (!opener.kickoff && !opener.quiet && !opener.done) {
        const userCall = opener.botId === undefined ? mentionsIn(opener.text ?? '', room.members.map(rt.botOf).filter(Boolean), opener.references) : undefined
        const held = []
        let heldTask
        for (const member of speakers) {
          let row
          if (named.includes(member)) row = rt.qiaoGroupCalled?.(room, member.id, { by: opener.botId, dispatch: opener.dispatch === true || chain !== undefined })
          // Qiao (Bot spec §39.16): a card's answer opens the row with no ask of the user's.
          else if (userCall !== undefined && (userCall.all || userCall.found.includes(member))) row = rt.qiaoGroupCalled?.(room, member.id, { user: true, ...(opener.card ? { card: true } : {}) })
          if (row?.held === true) {
            held.push(member)
            heldTask ??= row.taskId
          } else if (row !== undefined && rt.qiaoRowWaits?.(row) === true) {
            // Queued behind the row its member is at (Bot spec §39.5).
            round.slots = round.slots.filter(slot => slot.id !== member.id)
            parkRow(room, member, row, `${opener.name ?? 'a member'} mentioned you`, opener.botId, owner)
          }
        }
        // A call the task sheet holds for the lead (qiao/task-sheet.js) is not placed.
        if (held.length > 0) {
          round.slots = round.slots.filter(slot => !held.some(member => member.id === slot.id))
          rt.qiaoCallsHeld?.(room, round, opener.botId, held, heldTask)
        }
      }
      for (const post of posts.filter(item => item.failed && item.logged === undefined)) {
        const bot = rt.botOf(post.botId)
        const { code, status, message } = post.failed
        round.failed.push(bot?.name ?? post.name)
        round.replies.push({ kind: 'failed', botId: post.botId, name: bot?.name ?? post.name, color: bot?.color, code, ...(status ? { status } : {}), text: message, time: Date.now() })
      }
      // The log line tells the admin and the other members on their next turn.
      for (const post of posts.filter(item => (item.resumed || item.stopped || item.done) && item.logged === undefined)) {
        const bot = rt.botOf(post.botId)
        const name = bot?.name ?? post.name
        const kind = post.done ? 'done' : post.stopped ? 'stopped' : post.again ? 'cut' : 'resumed'
        appendRoom(room, { who: name, botId: post.botId, kind, text: '' })
        round.replies.push({ kind, botId: post.botId, name, color: bot?.color, time: Date.now() })
      }
      if (posts.some(post => post.resumed || post.stopped || post.done)) await rt.save()
      releaseParked(room, round)
      rt.roomProgress.set(exec.callId, round)
      try {
        await runRound(room, round, exec.signal, exec.agent)
      } catch (error) {
        rt.warn('ds-bot: group round in %s stopped: %s', room.name, error)
      } finally {
        rt.roomProgress.delete(exec.callId)
      }
      // Qiao: a round a scheduled task opened (qiao/schedule-repeat.js): what the members said is that run's report.
      const scheduled = open.find(post => post.schedule === true && typeof post.scheduleId === 'string')
      if (scheduled !== undefined && !exec.signal?.aborted) {
        try { rt.qiaoGroupScheduleRound?.(room, scheduled.scheduleId, round.replies) } catch (error) { rt.warn('ds-bot: scheduled round in %s not read: %s', room.name, error?.message ?? error) }
      }
      if (exec.signal?.aborted) {
        for (const turn of round.started) void rt.stopRoomTurn?.(room.sessions?.[turn.botId] ?? turn.sessionId, turn.exchangeId)
      }
      await rt.save()
      for (const post of open) {
        if (post.reportBack && rt.botOf(post.botId)) void reportRound(room, post, round)
      }
      // A post this round took in while it ran gets the replies of the members it called.
      for (const { post, ids, from } of round.reports ?? []) {
        if (!rt.botOf(post.botId)) continue
        const names = ids.map(id => rt.botOf(id)?.name).filter(Boolean)
        void reportRound(room, post, {
          replies: round.replies.slice(from).filter(reply => ids.includes(reply.botId)),
          passed: round.passed.filter(name => names.includes(name)),
          failed: round.failed.filter(name => names.includes(name)),
        })
      }
      // Qiao: a member's late result that calls others by name passes over the member that asked
      // for the work (openingCall). When the round ends and that member had no part in it,
      // it hears the work it asked for is done, as a result with no names would have told
      // it. On 2026-11-08 the developer posted its fix with "`@陆离` 复核"; the reviewer
      // passed it and wrote "可以推了" without an @, and the Main Bot that was to push never
      // heard of it.
      // Never for the "done" notice itself: that one opens the asker's seat, and when the task
      // sheet keeps that seat quiet (§39.6, the results go to the lead's own chat) the notice
      // made another notice, the next one another: 2026-11-25 lab runs posted an empty
      // "[Group post from 陆离]" ~15 times a second, 11k+ times a run, and the group never
      // counted as done. A quiet seat hears nothing here; its results reach its chat.
      const asker = opener.late && opener.done !== true && opener.askedBy !== undefined && opener.askedBy !== opener.botId ? rt.botOf(opener.askedBy) : undefined
      const sender = opener.botId === undefined ? undefined : rt.botOf(opener.botId)
      if (asker !== undefined && sender !== undefined && !exec.signal?.aborted && !round.userMessage
        && rt.qiaoSeatQuiet?.(room, asker.id) !== true
        && room.members.includes(asker.id) && room.members.includes(sender.id)
        && !round.slots.some(slot => slot.id === asker.id)
        && !round.replies.some(reply => reply.botId === asker.id)) {
        void postToRoom(room, sender, '', { late: true, done: true, askedBy: asker.id })
          .catch(error => rt.warn('ds-bot: %s not told the work it asked for is done: %s', asker.name, error))
      }
      exec.concludeTurn?.()
      return JSON.stringify({ replies: round.replies, passed: round.passed, ...(round.failed.length > 0 ? { failed: round.failed } : {}) })
    },
  }))

  // Private context enters a group only through this tool, and the group sees each use.
  ctx.tools.register(defineTool({
    name: 'read_own_chat',
    description: 'Read or search your own chat with the user, across all its parts, including earlier parts that left your working context. Each line starts with its anchor, such as [part 2 #1234 · 10-08 14:22]; long messages are cut. Pass the anchor as around to read that message in full, with what was said just before and after it. A Main Bot may read another Bot\'s chat with the user too (bot), for example when the user says a Bot wrote something there. In a group chat the group sees that you looked, so share only what the group needs.',
    parameters: {
      // Qiao (user 12-12: 「分发那边有消息，你先看看」 sent 小巧 digging through state.json and session caches with bash).
      bot: { type: 'string', description: 'Main Bot only: the exact name of another Bot whose chat with the user to read instead of your own' },
      query: { type: 'string', description: 'Words to look for in every part, separated by spaces. A message must have all of them; when none has, those with the most are shown. Omit for the latest messages' },
      around: { type: 'string', description: 'An anchor from an earlier result, such as "part 2 #1234": shows that message in full and the messages just before and after it' },
      part: { type: 'integer', description: 'Number of an earlier part: shows the handoff note you wrote when it ended' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const id = exec.agent?.id
      const owner = rt.groupOwners.get(id)
      const self = owner?.botId ?? rt.chatOwners.get(id)
      if (self === undefined) return 'Only Bots on the team can use read_own_chat.'
      const wanted = String(args.bot ?? '').trim()
      const other = wanted === '' ? undefined : rt.findBot(wanted)
      if (wanted !== '' && other === undefined) return `No Bot named ${wanted}. The team: ${Object.values(rt.state.bots ?? {}).map(bot => bot.name).join(', ')}.`
      if (other !== undefined && other.id !== self && !rt.isMain(self)) return `Only a Main Bot reads another Bot's chat. Ask ${other.name} with message_bot.`
      const botId = other?.id ?? self
      const whose = botId === self ? 'Your own chat' : `${other.name}'s chat with the user`
      const member = rt.botOf(self)
      const room = rt.roomOf(owner?.roomId)
      const query = String(args.query ?? '').trim().slice(0, 80)
      const around = String(args.around ?? '').trim().slice(0, 40)
      const parts = rt.partsOf(botId)
      const number = Number.isInteger(args.part) ? args.part : undefined
      if (room !== undefined && member !== undefined) {
        ensureRoomLog(room)
        const text = `${botId === self ? '' : `${rt.botOf(botId)?.name}: `}${query !== '' ? query : around !== '' ? `around ${around}` : number !== undefined ? `part ${number}` : ''}`
        appendRoom(room, { who: member.name, botId: member.id, kind: 'lookup', text })
        for (const round of rt.roomProgress.values()) {
          if (round.roomId === room.id) round.replies.push({ kind: 'lookup', botId: member.id, name: member.name, color: member.color, text, time: Date.now() })
        }
        void rt.save().catch(() => {})
      }
      const partsNote = parts.length > 1 ? `\n\n${whose} has ${parts.length} parts: ${rt.partIndex(parts)}. Call read_own_chat${botId === self ? '' : ` with bot "${rt.botOf(botId)?.name}" and`} with part N for the note that closed an earlier part, or with words to search all parts.` : ''
      if (query === '' && around !== '') {
        const found = await rt.aroundOwnChat(botId, around)
        if (found.error) return `${found.error}${partsNote}`
        if (found.lines.length === 0) return `Nothing was said around ${around}.${partsNote}`
        const heading = found.exact ? `around ${around}` : `with no message at ${around}; the nearest ones`
        return `${whose} ${heading} (oldest first):\n${found.lines.join('\n')}${partsNote}`
      }
      if (query === '' && number !== undefined) {
        const part = parts[number - 1]
        if (part === undefined) return `${whose} has no part ${number}.${partsNote}`
        if (part.endedAt === undefined) return (botId === self ? `Part ${number} is the current one; it is in your context.${partsNote}` : `Part ${number} is the current one; call read_own_chat without part to read its latest messages.${partsNote}`)
        return `Part ${number} of ${botId === self ? 'your own chat' : `${rt.botOf(botId)?.name}'s chat`} (${rt.clock(part.startedAt)} – ${rt.clock(part.endedAt)}). The handoff note that closed it:\n${rt.noteText(part) ?? '(none: the part ended on a context overflow)'}${partsNote}`
      }
      if (query === '') {
        const lines = await rt.latestOwnChat(botId, { askingId: id })
        return lines.length === 0 ? `${whose} is empty.${partsNote}` : `${whose} (oldest first):\n${lines.join('\n')}${partsNote}`
      }
      const { lines, every } = await rt.searchOwnChat(botId, query, { askingId: id })
      if (lines.length === 0) return `Nothing in ${botId === self ? 'your own chat' : `${rt.botOf(botId)?.name}'s chat`} mentions "${query}".${partsNote}`
      const heading = every ? `messages mentioning "${query}"` : `no message has all of "${query}"; messages with the most of these words`
      return `${whose}, ${heading} (oldest first):\n${lines.join('\n')}${partsNote}`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'read_group_chat',
    description: 'Read the latest messages of a group chat, including what you said there. You speak in groups from separate conversations, so your own chat does not show them. Main Bots may read any group; others the groups they are in.',
    parameters: {
      group: GROUP_REF,
      seq: { type: 'integer', description: 'Read one message whole: the seq that a cut message names' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (rt.botOf(self) === undefined) return 'Only Bots on the team can read group chats.'
      const { room, error } = rt.pickRoom(args.group, self)
      if (error) return error
      ensureRoomLog(room)
      await loadGroupLines(room)
      if (args.seq !== undefined) {
        const line = room.log.find(entry => entry.seq === Number(args.seq))
        // Qiao (qiao/read-receipts.js): who of the colleagues it names has read it.
        if (line !== undefined) return `${lineText(line, memberText(room)(line))}${rt.qiaoLineReads?.(room, line) ?? ''}`
        // Qiao (Bot spec §39.6): a member's result its lead was pointed to, from its row.
        const kept = rt.qiaoRowResultAt?.(room.id, Number(args.seq))
        if (kept !== undefined) return `${kept.name}: ${kept.text}`
        return `"${room.name}" no longer keeps message ${args.seq}; it keeps its latest ${ROOM_LOG_MAX}.`
      }
      // Thirty whole lines could fill the context, so a long one shows its start.
      const short = (line) => {
        if (line.text === undefined) return ''
        const length = line.length ?? line.text.length
        return length <= TEXT_KEPT ? line.text : `${headOf(line.text, TEXT_KEPT)}… (cut; ${length} characters in all; read_group_chat with seq ${line.seq} reads it whole)`
      }
      const lines = room.log.slice(-ROOM_READ_MAX)
      return lines.length === 0 ? `"${room.name}" has no messages yet.` : `Latest in "${room.name}" (oldest first):\n${transcript(lines, line => `${short(line)}${rt.qiaoLineReads?.(room, line) ?? ''}`)}`
    },
  }))

  // A Bot that posts never answers its own post. @mentions choose the speakers; else
  // the admin answers alone in admin mode, or first of everyone. What a member posts
  // after its round moved on is answered by the member that asked for it; work the
  // user asked for is left for the user to read.
  // `ordered`: a plain message everyone answers in turn, admin first; any other call
  // starts its members at once. A Bot's post_to_group that calls several members in
  // `steps` (Bot ids, step by step; `sequence` is one member a step, in the order named)
  // hands the work on (`handoff`): a step's members start together, each step once the
  // step before is done with it (startable).
  function openingCall(room, opener) {
    const everyone = room.members.map(rt.botOf).filter(Boolean)
    const members = everyone.filter(bot => bot.id !== opener.botId)
    const admin = members.find(bot => rt.isAdminOf(room, bot.id))
    const at = speakers => ({ speakers, ordered: false })
    if (opener.kickoff) return at(admin ? [admin] : [])
    if (opener.quiet) return at([])
    // Qiao: a person's 「收到」, 「1」 or 「好的」 that answers no question calls no one (qiao/group-ack.js).
    if (opener.botId === undefined && rt.qiaoAckOnly?.(room, opener) === true) return at([])
    if (opener.done) return at(members.filter(bot => bot.id === opener.askedBy))
    const { all, found: named } = mentionsIn(opener.text, everyone, opener.references)
    const found = named.filter(bot => bot.id !== opener.botId)
    if (opener.progress) return at(found)
    if (opener.late) return at(found.length > 0 ? found : members.filter(bot => bot.id === opener.askedBy))
    if (!all && (opener.steps !== undefined || (opener.sequence && found.length > 1))) {
      const steps = (opener.steps ?? found.map(bot => [bot.id]))
        .map(ids => ids.filter(id => members.some(bot => bot.id === id)))
        .filter(ids => ids.length > 0)
      const speakers = [...new Set(steps.flat())].map(id => members.find(bot => bot.id === id))
      if (speakers.length > 1) return { speakers, ordered: false, handoff: steps }
    }
    if (opener.member) return at(found)
    if (found.length > 0 && !all) return at(found)
    // Qiao (rule packs §19 2a): a line that names only colleagues of the group (people it is
    // shared with) is for them, not a plain line every member answers.
    // A person's line that @s a colleague and names a Bot in words (「@小方 你和小巧对一下表」) is for that Bot
    // too (§19.8 follow-up): the Bot named takes it, the colleague reads it.
    if (!all && peopleIn(opener.text, rt.qiaoRoomPeople?.(room.id) ?? [], everyone, opener.references).length > 0) {
      return at(opener.botId === undefined ? botsNamedIn(opener.text, members, rt.qiaoRoomPeople?.(room.id) ?? []) : [])
    }
    if (!all && room.mode === 'admin' && admin) return at([admin])
    const speakers = admin ? [admin, ...members.filter(bot => bot !== admin)] : members
    return { speakers, ordered: !all && speakers.length > 1 }
  }
  const openingSpeakers = (room, opener) => openingCall(room, opener).speakers

  // A Bot's post that lands while a round runs calls its members in that round at
  // once, as the relay it opens would. Returns whether it called anyone. A post that
  // wants the replies (`reportBack`) gets those of the members it called when the
  // round ends.
  function callPost(room, round, sender, text, extra) {
    if (extra.failed !== undefined && !extra.askedBy) return false
    if (extra.resumed || extra.stopped) return false
    const post = { ...extra, botId: sender.id, name: sender.name, text }
    const { speakers, ordered, handoff } = openingCall(room, post)
    if (speakers.length === 0) return false
    const named = mentionsIn(text, room.members.map(rt.botOf).filter(Boolean)).found
    const by = speakers.filter(peer => named.includes(peer))
    const rest = speakers.filter(peer => !named.includes(peer))
    const note = extra.done ? `${sender.name} finished the work you asked for` : undefined
    const owner = extra.qiaoOwner === true
    callIn(round, by, note ?? `${sender.name} mentioned you`, sender.id, { ordered, dispatch: extra.dispatch === true, owner, ...(handoff ? { handoff: { chain: randomUUID(), steps: handoff } } : {}) })
    callIn(round, rest, note, undefined, { ordered, callback: true, owner })
    if (extra.reportBack) {
      (round.reports ??= []).push({ post: { botId: sender.id, name: sender.name, reportBack: true, ...(extra.sub ? { sub: extra.sub } : {}) }, ids: speakers.map(peer => peer.id), from: round.replies.length })
    }
    return true
  }

  // The cap on posts into a group's Session (POST_CAP_*): counts in a sliding window per room.
  const postTimes = new Map()
  const postAllowed = (room, text) => {
    const now = Date.now()
    const times = (postTimes.get(room.id) ?? []).filter(item => now - item.at < POST_CAP_MS)
    const empty = text === ''
    const over = times.length >= POST_CAP_ALL || (empty && times.filter(item => item.empty).length >= POST_CAP_EMPTY)
    if (over) {
      if (times.at(-1)?.dropped !== true) rt.warn('ds-bot: too many posts into group %s in %ss; one dropped', room.name, POST_CAP_MS / 1000)
      if (times.length > 0) times.at(-1).dropped = true
      postTimes.set(room.id, times)
      return false
    }
    times.push({ at: now, empty })
    postTimes.set(room.id, times)
    return true
  }

  // A Bot's message into the group's own Session, which relays it as a new round.
  // While a round runs, the post goes into the group's log and that round's replies at
  // once, and the members it calls start in that round, so it is not held back until
  // the round ends and never sits in the group Session's QueueDock (#663).
  async function postToRoom(room, sender, text, extra = {}, files = []) {
    const running = [...rt.roomProgress.values()].find(round => round.roomId === room.id && round.nudge !== undefined)
    if (running !== undefined) {
      ensureRoomLog(room)
      if (extra.failed !== undefined) {
        // A failed model call is an event of the round only: no log line, as the relay does it.
        const { code, status, message } = extra.failed
        running.failed.push(sender.name)
        running.replies.push({ kind: 'failed', botId: sender.id, name: sender.name, color: sender.color, code, ...(status ? { status } : {}), text: message, time: Date.now() })
      } else if (extra.resumed === true || extra.stopped === true || extra.done === true) {
        const kind = extra.done === true ? 'done' : extra.stopped === true ? 'stopped' : extra.again === true ? 'cut' : 'resumed'
        appendRoom(room, { who: sender.name, botId: sender.id, kind, text: '' })
        running.replies.push({ kind, botId: sender.id, name: sender.name, color: sender.color, time: Date.now() })
      } else if (extra.revised !== true) {
        // A revised reply took the place of the member's line already (revise).
        const line = [text, ...files.map(fileLine)].filter(Boolean).join('\n')
        appendRoom(room, { who: sender.name, botId: sender.id, text: line, ...(files.length > 0 ? { files } : {}), ...(typeof extra.mentionAsk === 'string' ? { mentionAsk: extra.mentionAsk } : {}) })
        running.replies.push({ botId: sender.id, name: sender.name, color: sender.color, text: line, time: Date.now(), ...lineTags(room, sender, text, extra) })
      }
      // Qiao: a Main Bot's post behind the user's message counts as the user's own, so
      // the calls the idle guard parked go on; the admin's post opens a final group again.
      if (extra.release === 'user') {
        running.userMessage = true
        running.idleRelays = 0
        releaseParked(room, running)
        running.nudge?.()
      }
      rt.qiaoReopen?.(room, [{ ...extra, botId: sender.id }])
      callPost(room, running, sender, text, extra)
      await rt.save()
      return true
    }
    // Qiao: false when the cap dropped it, so a caller does not tell anyone it was posted (§19.8 follow-up).
    if (!postAllowed(room, text)) return false
    const agent = await rt.resolveAgent(room.id)
    const tags = extra.failed === undefined && extra.resumed !== true && extra.stopped !== true && extra.done !== true && text !== '' ? lineTags(room, sender, text, extra) : {}
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: `[Group post from ${sender.name}]\n${text}` }, ...files.map(attachment => ({ type: 'file', attachment }))],
      source: { kind: SOURCE_KIND, form: 'relay', role: 'post', exchangeId: randomUUID(), senderName: sender.name, senderSessionId: sender.id, roomId: room.id, ...extra, ...tags },
    }))
    await ctx.sessions.flush(agent.session)
    return true
  }
  rt.postToRoom = postToRoom

  // A member the round moved on from (it went on working, went quiet or waited for an
  // approval) posts what its turn ended with. The member that asked for it and anyone
  // it names answer. When multiple members were called in one batch, each result posts
  // as soon as it is ready, and the caller is woken once when the last member in the
  // batch finishes.
  async function lateRoomReply(sessionId, info, reply, { shown = false } = {}) {
    const owner = rt.groupOwners.get(sessionId)
    const room = rt.roomOf(owner?.roomId ?? info.roomId)
    const member = rt.botOf(owner?.botId)
    if (room === undefined || member === undefined || !room.members.includes(member.id)) return
    const text = stripOwnName(member.name, reply)
    // While a DSH subagent of this member is still running, the member's work is not
    // finished yet: post any non-empty text as a progress line and keep its batch open.
    if (rt.hasSubagents?.(sessionId) === true) {
      if (!isPass(text)) {
        const calls = callsIn(room, member, text)
        await postToRoom(room, member, text, { progress: true, stepLine: true, ...(!calls ? { quiet: true } : {}), ...ownerMark(sessionId) })
          .catch(error => rt.warn('ds-bot: subagent progress from %s failed: %s', member.name, error))
      }
      return
    }
    const currentBatch = memberBatch.get(batchKeyOf(room.id, member.id))
    const batch = currentBatch !== undefined && (info.role !== 'room' || info.askedBy === currentBatch.by) ? currentBatch : undefined
    const askedBy = info.role === 'room' ? info.askedBy : (info.askedBy ?? batch?.by)
    const named = mentionsIn(text, room.members.map(rt.botOf).filter(Boolean)).found.filter(bot => bot.id !== member.id)
    let waitingPeers = false
    let batchDoneBefore = false
    if (batch !== undefined) {
      if (named.length > 0) batch.answered = true
      if (rt.qiaoOwnerTurn(sessionId) !== true) batch.qiaoOwner = false
      if (!isPass(text) || shown) batch.done.push(member.name)
      dropMemberFromBatch(room, member.id)
      waitingPeers = batch.pending.size > 0
      batchDoneBefore = !waitingPeers && batch.done.length > 0 && !batch.answered
    }
    if (waitingPeers && named.length === 0) {
      if (!isPass(text)) {
        await postToRoom(room, member, text, { late: true, quiet: true, ...(revise(sessionId, room, text) ? { revised: true } : {}), ...ownerMark(sessionId) })
          .catch(error => rt.warn('ds-bot: late group reply from %s failed: %s', member.name, error))
      }
      return
    }
    const done = isPass(text) && (shown || batchDoneBefore) && askedBy !== undefined
    if (isPass(text) && !done) return
    const revised = !done && revise(sessionId, room, text)
    await postToRoom(room, member, done ? '' : text, { late: true, ...(done ? { done: true } : {}), ...(askedBy ? { askedBy } : {}), ...(revised ? { revised: true } : {}), ...ownerMark(sessionId) })
      .catch(error => rt.warn('ds-bot: late group reply from %s failed: %s', member.name, error))
  }
  rt.lateRoomReply = lateRoomReply

  const memberIn = (sessionId, info) => {
    const owner = rt.groupOwners.get(sessionId)
    const room = rt.roomOf(owner?.roomId ?? info?.roomId)
    const member = rt.botOf(owner?.botId)
    return room !== undefined && member !== undefined && room.members.includes(member.id) ? { room, member } : undefined
  }
  const callsIn = (room, member, text) => mentionsIn(text, room.members.map(rt.botOf).filter(Boolean)).found.some(bot => bot.id !== member.id)
  rt.callsRoomMember = (sessionId, info, raw) => {
    const { room, member } = memberIn(sessionId, info) ?? {}
    return room !== undefined && member !== undefined && callsIn(room, member, stripOwnName(member.name, raw ?? ''))
  }

  // What a member says while it works, into the group. While the member holds its place
  // in a round, it joins that round. Later, it joins whatever round runs in the group, or
  // posts on its own. Only the members it calls with @ answer it; the member that asked
  // for the work answers the result.
  async function postStep(sessionId, info, text, { answer = false } = {}) {
    const waiter = info?.role === 'room' ? rt.roomWaiters.get(info.exchangeId) : undefined
    if (waiter !== undefined) return waiter.say(text, { answer })
    const { room, member } = memberIn(sessionId, info) ?? {}
    if (room === undefined) return
    ensureRoomLog(room)
    const calls = callsIn(room, member, text)
    const running = [...rt.roomProgress.values()].find(round => round.roomId === room.id)
    if (!calls && running !== undefined) {
      markRevisable(sessionId, room, running, postInRound(room, running, member, text, undefined, { stepLine: !answer }), text, member)
      return
    }
    revisable.delete(sessionId)
    const quiet = !calls
    await rt.save()
    await postToRoom(room, member, text, { progress: true, ...(answer ? {} : { stepLine: true }), ...(quiet ? { quiet: true } : {}), ...ownerMark(sessionId) })
  }

  // What a member says while it works reaches the group sparingly: its first line on
  // work it was asked for and a line that calls a member go at once; after that at most
  // one line every ROOM_STEP_GAP_MS, the latest one, since it supersedes the lines before
  // it (they stay in the member's own chat). A line it already posted recently is not
  // posted again. The line still held when the turn ends opens its result. Per group
  // Session.
  // Qiao (2026-11-16): every line used to go, merged only within 30 s; users found a
  // long job far too chatty.
  const held = new Map()
  // Qiao: members the user wrote to while they worked; their next line goes out at once.
  const answerFirst = new Set()
  rt.roomAnswerFirst = sessionId => answerFirst.add(sessionId)
  ctx.effect(() => () => { for (const entry of held.values()) clearTimeout(entry.timer) }, 'ds-bot: group step lines')
  const sameLine = text => text.replace(/\s+/g, '')
  const repeated = (entry, text) => {
    const now = Date.now()
    entry.said = entry.said.filter(line => now - line.at < ROOM_STEP_REPEAT_MS)
    const key = sameLine(text)
    return entry.said.some(line => line.text === key) || entry.lines.some(line => sameLine(line) === key)
  }
  const latestLine = (entry) => {
    const text = entry.lines.at(-1)
    entry.lines.length = 0
    if (text !== undefined) entry.said.push({ text: sameLine(text), at: Date.now() })
    return text
  }
  const flushSteps = (sessionId, answer = false) => {
    const entry = held.get(sessionId)
    clearTimeout(entry.timer)
    entry.timer = undefined
    if (entry.lines.length === 0) return undefined
    entry.last = Date.now()
    return postStep(sessionId, entry.info, latestLine(entry), { answer })
  }
  rt.roomStepText = async (sessionId, info, raw, first) => {
    const { room, member } = memberIn(sessionId, info) ?? {}
    if (room === undefined) return
    const text = stripOwnName(member.name, raw)
    if (isPass(text)) return
    const entry = held.get(sessionId) ?? { last: 0, lines: [], said: [] }
    held.set(sessionId, entry)
    entry.info = info
    const calls = callsIn(room, member, text)
    // Its answer to the user, who wrote while it worked: not held back, not merged away.
    const answers = answerFirst.delete(sessionId)
    if (!calls && !answers && repeated(entry, text)) return
    entry.lines.push(text)
    if ((first && info?.role === 'room') || calls || answers || Date.now() - entry.last >= ROOM_STEP_GAP_MS) return flushSteps(sessionId, answers)
    entry.timer ??= setTimeout(() => void flushSteps(sessionId)?.catch(error => rt.warn('ds-bot: step lines from %s not posted: %s', member.name, error)), entry.last + ROOM_STEP_GAP_MS - Date.now())
  }
  rt.takeRoomSteps = (sessionId) => {
    answerFirst.delete(sessionId)
    const entry = held.get(sessionId)
    if (entry === undefined) return []
    clearTimeout(entry.timer)
    entry.timer = undefined
    entry.last = Date.now()
    return entry.lines.splice(0)
  }
  // A turn that ends with a reply opens it with the latest line still held. One that ends
  // without a word of its own (its last step handed something over, say) has no other
  // result, so every line still held goes, as before.
  rt.withRoomSteps = (steps, reply) => {
    const lines = Array.isArray(steps) ? steps : steps === '' ? [] : [steps]
    if (lines.length === 0) return reply
    return isPass(reply) ? lines.join('\n\n') : `${lines.at(-1)}\n\n${reply}`
  }

  // Qiao (Bot spec §39.5, 2026-11-25): what still waits for a member in a group, taken
  // back when its work there is stopped: its calls the round has not started, a call the
  // round handed it that no turn has taken up (its part was moving on to a fresh one, so
  // the call went with the switch, parts.js withdrawSwitchInput), and the round's calls
  // still in its seat's inbox. Before, a stop reached only a running turn, and on
  // 2026-11-24 苏木's call in the group, in transit through a part switch when 小巧 stopped
  // it, ran three more minutes. Returns how many it took back.
  async function withdrawMemberCalls(roomId, botId, { keepRunning = false } = {}) {
    const room = rt.roomOf(roomId)
    if (room === undefined) return 0
    let count = 0
    const sessionId = rt.own(room.sessions, botId)
    const turnRunning = sessionId !== undefined && rt.live.get(sessionId)?.turn !== undefined
    for (const round of rt.roomProgress.values()) {
      if (round.roomId !== roomId) continue
      for (let at = round.slots.length - 1; at >= 0; at -= 1) {
        if (round.slots[at].id !== botId || round.slots[at].status !== 'waiting') continue
        round.slots.splice(at, 1)
        count += 1
      }
    }
    if (sessionId !== undefined && !turnRunning) {
      const switched = rt.withdrawSwitchInput?.(sessionId, { keepRunning }) ?? -1
      if (switched > 0) count += switched
      for (const waiter of switched < 0 && keepRunning ? [] : [...rt.roomWaiters.values()]) {
        if (waiter.roomId === roomId && waiter.botId === botId) {
          waiter.resolve(null)
          if (switched < 0) count += 1
        }
      }
    }
    if (sessionId !== undefined) {
      const agent = await rt.resolveAgent(sessionId).catch(() => undefined)
      for (const message of [...(agent?.inbox?.nextStep ?? []), ...(agent?.inbox?.nextTurn ?? [])]) {
        const source = message.source
        if (source?.kind === SOURCE_KIND && source.role === 'room' && (source.roomId ?? roomId) === roomId && agent.inbox.remove(message.id)) count += 1
      }
    }
    // Qiao (Bot spec §39.5): its calls queued behind another row of its, parked.
    const queued = (room.paused ?? []).filter(entry => entry.id === botId && entry.qiaoRow !== undefined)
    if (queued.length > 0) {
      room.paused = room.paused.filter(entry => !queued.includes(entry))
      if (room.paused.length === 0) delete room.paused
      count += queued.length
      void rt.save().catch(() => {})
    }
    if (count > 0) dropMemberFromBatch(room, botId)
    return count
  }
  rt.withdrawMemberCalls = withdrawMemberCalls

  // The user stops a member's work in this group from the group's details, including
  // any running DSH subagents it spawned (#701). Messages still waiting for that
  // member here go with it.
  async function stopMemberWork(roomId, botId) {
    await rt.load()
    const room = rt.roomOf(roomId)
    const member = rt.botOf(botId)
    const sessionId = rt.own(room?.sessions, botId)
    const turnRunning = sessionId !== undefined && rt.live.get(sessionId)?.turn !== undefined
    const subRunning = sessionId !== undefined && rt.hasSubagents?.(sessionId) === true
    if (room === undefined || member === undefined || sessionId === undefined) return false
    // Qiao: a call still on its way to the member is stopped too, not only a running turn.
    const withdrawn = await withdrawMemberCalls(roomId, botId)
    if (!turnRunning && !subRunning && withdrawn === 0) return false
    dropMemberFromBatch(room, botId)
    await rt.stopSubagents?.(sessionId)
    if (turnRunning) {
      const agent = await rt.resolveAgent(sessionId)
      agent.cancel({ kind: 'user' })
    }
    await postToRoom(room, member, '', { quiet: true, stopped: true })
    return true
  }
  rt.stopMemberWork = stopMemberWork

  // The user stops everything at work in this group at once: the round the group's own
  // Session runs, which takes the member turns it started with it, then each member's
  // turn here. The round goes first, so it calls no one else meanwhile. Work the same
  // Bots do in their own chats or other groups goes on.
  async function stopRoomWork(roomId) {
    await rt.load()
    const room = rt.roomOf(roomId)
    if (room === undefined) return false
    const round = rt.roomBusy(room.id)
    if (round) (await rt.resolveAgent(room.id)).cancel({ kind: 'user' })
    let stopped = false
    for (const botId of room.members) stopped = (await stopMemberWork(room.id, botId)) || stopped
    return round || stopped
  }
  rt.stopRoomWork = stopRoomWork

  // The round said such a member posts when done; a failed model call is how it ended.
  // Nobody answers it unless other members of its batch already finished and waited on
  // the barrier for this member.
  async function lateRoomFailure(sessionId, info, failure) {
    const owner = rt.groupOwners.get(sessionId)
    const room = rt.roomOf(owner?.roomId ?? info.roomId)
    const member = rt.botOf(owner?.botId)
    if (room === undefined || member === undefined || !room.members.includes(member.id)) return
    const batch = dropMemberFromBatch(room, member.id)
    const wakeCaller = batch !== undefined && batch.pending.size === 0 && batch.done.length > 0 && !batch.answered ? batch.by : undefined
    const { code, status, message } = failure
    await postToRoom(room, member, `Could not finish: its model call failed (${failureLine(failure)}).`, {
      late: true,
      ...(wakeCaller ? { askedBy: wakeCaller } : { quiet: true }),
      failed: { code, ...(status ? { status } : {}), message },
    }).catch(error => rt.warn('ds-bot: late group failure from %s failed: %s', member.name, error))
  }
  rt.lateRoomFailure = lateRoomFailure

  // A group the user just made opens with its admin asking what the group is for.
  async function greetRoom(roomId) {
    const room = rt.roomOf(roomId)
    if (!room?.admin) return
    const agent = await rt.resolveAgent(room.id)
    agent.followup(createUserMessage({
      content: [{ type: 'text', text: '[Group chat created]' }],
      source: { kind: SOURCE_KIND, form: 'relay', role: 'kickoff', exchangeId: randomUUID(), senderName: 'You', roomId: room.id },
    }))
    await ctx.sessions.flush(agent.session)
  }
  rt.greetRoom = greetRoom

  async function reportRound(room, post, round) {
    const lines = round.replies.filter(reply => reply.kind === undefined).map(reply => `${reply.name}: ${reply.text}`)
    const waiting = round.replies.filter(reply => reply.kind === 'approval').map(reply => reply.name)
    const working = round.replies.filter(reply => reply.kind === 'working').map(reply => reply.name)
    const text = [
      lines.length > 0 ? `Replies to your post (oldest first):\n${lines.join('\n')}` : 'Nobody replied to your post.',
      working.length > 0 ? `Still working on it: ${working.join(', ')}. Each posts its result in the group when done, not to you; read_group_chat shows it.` : '',
      waiting.length > 0 ? `Waiting for the user's approval: ${waiting.join(', ')}. What they say afterwards is posted in the group, not sent to you; read_group_chat shows it.` : '',
      rt.qiaoPausedLine?.(room, round, post.botId) ?? '',
      round.passed.length > 0 ? `Stayed silent: ${round.passed.join(', ')}.` : '',
      // Qiao: reacted to a line instead of writing one (qiao/group-ack.js).
      round.replies.some(reply => reply.kind === 'ack') ? `Reacted without writing: ${[...new Set(round.replies.filter(reply => reply.kind === 'ack').map(reply => reply.name))].join(', ')}.` : '',
      round.failed.length > 0 ? `Could not answer because their model call failed: ${round.replies.filter(reply => reply.kind === 'failed').map(reply => `${reply.name} (${failureLine({ code: reply.code, status: reply.status, message: reply.text })})`).join(', ')}.` : '',
    ].filter(Boolean).join('\n\n')
    // Replies the poster waited for go on with the work it posted for.
    const work = post.sub === undefined ? undefined : rt.closeWork(post.sub, `Group "${room.name}"`, text)
    await rt.deliver({ toId: post.botId, role: 'report', roomId: room.id, text, ...(work ? { work, replyTo: post.sub } : {}) })
      .catch(error => rt.warn('ds-bot: group report to %s failed: %s', post.name, error))
  }

  // A group chat's own Session never consults the model: models drift from "only call
  // group_relay" (they message one member directly when the user names it), so the
  // relay step is synthesized here. Auxiliary calls such as titles, and Qiao's own
  // calls for the room such as image readings, still reach the model.
  ctx.on('llm/stream', (options, next) => {
    if (options.sessionId === undefined || options.purpose !== undefined || rt.ownRequest(options)) return next()
    return (async function* relayOrPass() {
      await rt.load()
      const room = rt.roomOf(options.sessionId)
      if (room === undefined) {
        yield* next()
        return
      }
      // Plugins append context as user-role messages (time, attachments), so only a
      // message from the user, a scheduled task, or a Bot's post after the last model or
      // tool step starts a relay.
      // Qiao: not DSH's notice that a task was changed elsewhere, which has the reminders' source.
      const notice = message => message.source?.kind === 'schedule' && scheduleNotice((Array.isArray(message.content) ? message.content : []).map(block => block?.text ?? '').join(''))
      const opens = message => message.role === 'user' && !notice(message)
        && (message.source?.kind === 'user' || message.source?.kind === 'schedule' || (message.source?.kind === SOURCE_KIND && (message.source.role === 'post' || message.source.role === 'kickoff')))
      const latest = [...options.messages].reverse()
        .find(message => message.role === 'assistant' || message.role === 'tool' || opens(message))
      if (latest?.role !== 'user') {
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      const declared = new Set((options.tools ?? []).map(tool => tool.name))
      // Neither relay path is declared, so a synthesized call could only fail
      // unseen. The assemble scope keeps this unreachable; if it is reached the
      // step ends with a line the user can read instead.
      if (!declared.has('group_relay') && !declared.has('run_code')) {
        rt.warn('ds-bot: group %s cannot relay: group_relay is not available in its Session', room.name)
        const text = 'This group could not pass the message on: its relay tool is not available. Restart Qiao; if it keeps happening, report it.'
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text }
        yield { type: 'block-end', index: 0, block: { type: 'text', text } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      const id = `toolu_relay_${randomUUID().replace(/-/g, '')}`
      // Only for a group made under the PTC preset, which can call nothing but run_code;
      // new group Sessions get the standard preset.
      const [name, args] = declared.has('run_code') && !declared.has('group_relay')
        ? ['run_code', JSON.stringify({ description: 'Relay the group chat to its Bots', code: 'return await tools.group_relay({})', timeoutMs: 600_000 })]
        : ['group_relay', '{}']
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    })()
  })
}

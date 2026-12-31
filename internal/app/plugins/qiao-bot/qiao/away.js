// Qiao: a Bot's conversation after the user was away overnight. Upstream asks the
// context steward only when a part nears its context lines; Qiao also asks at the
// first step of a turn that comes after an overnight break, so a new day's request
// can start in a fresh part instead of under yesterday's work. The steward still
// decides: work left half-done goes on where it was. Used by src/host/parts.js.
//
// 2026-11-25 (Bot spec §39.12 step 1): asked at that first step, the check held the new
// message up while the steward decided and the handoff note was written: 13 times in five
// days, 22 to 139 s (median 30 s) before the Bot even read it. The check now runs while the
// part is idle, once the night has passed (awayIdleNote); the first step asks only when the
// host had no chance to (it was not running, or the part was not loaded, during the night).
import { REPLY_KIND, SOURCE_KIND, isHandoffAck } from '../src/host/constants.js'

// The break counts when the last turn ended on an earlier local day and at least
// this long ago (23:50 to 00:10 is not a night away).
export const AWAY_MIN_MS = 4 * 60 * 60 * 1000

const msOf = (time) => (typeof time === 'number' ? time : typeof time === 'string' ? Date.parse(time) : NaN)

/**
 * @param lastTime - when the part's last turn ended (ms or an ISO string).
 * @param now - ms, for tests.
 * @returns whole hours away when the user is back after a night, else undefined.
 */
export function awaySince(lastTime, now = Date.now()) {
  const last = msOf(lastTime)
  if (!Number.isFinite(last) || now - last < AWAY_MIN_MS) return undefined
  if (new Date(last).toDateString() === new Date(now).toDateString()) return undefined
  return Math.floor((now - last) / (60 * 60 * 1000))
}

const textOf = (message) => (Array.isArray(message?.content) ? message.content : [])
  .filter(part => part?.type === 'text' && typeof part.text === 'string')
  .map(part => part.text)
  .join('\n')
  .trim()

const NEW_MESSAGE_MAX = 1500

/**
 * What the steward is told on top of its usual request.
 * @param hours - from awaySince.
 * @param messages - the input that opens the new turn (not yet in the history above).
 */
export function awayNote(hours, messages) {
  const text = (Array.isArray(messages) ? messages : []).map(textOf).filter(Boolean).join('\n\n')
  const shown = text.length > NEW_MESSAGE_MAX ? `${text.slice(0, NEW_MESSAGE_MAX)} …` : text
  return [
    '',
    '',
    `Why you are asked now: the conversation is not full yet. The user is back after about ${hours} hours away, on a new day, and has just sent this message:`,
    shown === '' ? '(no text)' : shown,
    '',
    'Here "compact" means the conversation simply goes on as it is, nothing condensed. Choose "switch" only when the work before the break is done and this message starts something new; when it continues or refers to the earlier work, or something is still half-done or awaited, choose "compact".',
  ].join('\n')
}

/**
 * What the steward is told when it is asked while the part is idle after a night away:
 * no new message yet, so the work before the break decides.
 * @param hours - from awaySince.
 */
export function awayIdleNote(hours) {
  return [
    '',
    '',
    `Why you are asked now: the conversation is not full yet. Nothing has happened in it for about ${hours} hours, since an earlier day; the user is away and has not written since.`,
    '',
    'Here "compact" means the conversation simply stays as it is, nothing condensed. Choose "switch" only when the work before the break is done and nothing is left half-done, promised or awaited, so the next request starts in a fresh conversation; otherwise choose "compact".',
  ].join('\n')
}

// --- Parts nothing happened in (kb rule-packs design §19.5 item 3, 2026-12-11) -------------------------------------
// 远山 export of 12-11: Bots nobody talked to opened a fresh part every night at 00:01 "because the previous part
// grew long" — 十一's own chat parts 2–7, 知夏's 5–8, 云舒's 2–3, 小巧's group seat 2–5, about 6.5 KB each. Every
// one of them held only the host's handoff and the fixed "Noted" reply. The overnight check's gate (grown by an
// eighth of the check line since the part began) is kept in memory only, so after a restart the system prompt
// alone passed it, the steward saw nothing half-done and said switch, and the note was written again from the
// last one, old work and all. A part that had nothing since its handoff does not move on overnight: there is
// nothing to hand on, and the next request starts in it just as it would in a fresh one.

const CONVERSATION_KINDS = new Set(['user', SOURCE_KIND, REPLY_KIND])
const isHandoff = message => message?.source?.kind === SOURCE_KIND && message.source.handoff === true && message.source.resume !== true

/**
 * True when a part's messages since it opened are only the host's handoff and the fixed acknowledgement:
 * no message from the user or a Bot, no reply of the Bot's own, no tool call. Context the runtime injects
 * (working folder, skills, time) does not count. A part without a handoff is never "only a handoff". Pure.
 * @param messages - session.deriveMessages()
 */
export function onlyHandoff(messages) {
  if (!Array.isArray(messages)) return false
  let handoff = false
  for (const message of messages) {
    if (message?.role === 'system') continue
    if (message?.role === 'tool') return false
    if (message?.role === 'assistant') {
      const blocks = Array.isArray(message.content) ? message.content : []
      if (blocks.some(block => block?.type !== 'text' && block?.type !== 'reasoning' && block?.type !== 'thinking')) return false
      if (!isHandoffAck(textOf(message)) && textOf(message) !== '') return false
      continue
    }
    if (isHandoff(message)) {
      handoff = true
      continue
    }
    if (CONVERSATION_KINDS.has(message?.source?.kind)) return false
  }
  return handoff
}

// --- Old work in the previous note (§19.5 item 3, second half) ------------------------------------------------------
// 十一's part 7 (12-02) still opened with the 11-13 points deduction, "已闭环", under Goals and Progress: each night's
// note was written from the one before. With the light framework on, the model writing a new note is told when the
// previous one is more than a day old (src/host/parts.js qiaoOldNoteRule). A note carried unchanged is never cut:
// the host cannot tell ended work from work still under way.

export const OLD_NOTE_MS = 24 * 60 * 60 * 1000

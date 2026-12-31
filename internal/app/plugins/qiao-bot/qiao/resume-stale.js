// Old cut-off work of a member Bot is not picked up by itself (kb rule-packs design §19.3-6, F7 b).
//
// 远山: 十一's points-deduction work was cut off, and four days later the restart's pick-up (src/host/resume.js
// resumeTurn) ran it again; it nearly deducted twice. Work that old may be done another way by now, or no longer
// wanted, and what it does outward may already have happened. So, with the light framework on, a member Bot's
// turn cut off more than STALE_MS before is not picked up: whoever handed it out (the Main Bot, another Bot)
// is answered that it was not picked up and decides with the user; work the user gave it in its own chat gets
// a host line there; a member's turn in a group says so in the group. A Main Bot's work is picked up as before
// (it is the one that decides), and so is everything with the light framework off.
import { lightOn } from './rules.js'
import { answerSender } from '../src/host/turns.js'
import { HISTORY_TIMEOUT_MS } from '../src/host/constants.js'
import { mentionsIn } from '../src/host/groups.js'
import { sessionEvents } from '../src/host/session-events.js'
import { textOf } from '../src/host/text.js'

export const STALE_MS = 24 * 60 * 60 * 1000

/** How long ago, in words: { zh, en }. Pure. */
export function agoText(ms) {
  const hours = Math.max(1, Math.round(ms / 3_600_000))
  if (hours < 48) return { zh: `${hours} 小时前`, en: `${hours} hours ago` }
  const days = Math.round(hours / 24)
  return { zh: `${days} 天前`, en: `${days} days ago` }
}

/** What the asker hears (a Bot: English, as the host's notes to Bots are). Pure. */
export const staleText = (name, ms) => `${name} was cut off ${agoText(ms).en} while working on this, and it was not picked up again by itself: work that old may be done already, done another way, or no longer wanted, and anything it submitted or sent may already have gone out. Check what got done before you hand it out again, and decide with the user whether it is still wanted.`
/** What the user reads in the member's own chat or its group. Pure. */
export const staleLine = (name, ms) => `${name}${agoText(ms).zh}做的活被打断了，时间太久，没有自动接着做（可能已经做完、换了做法，提交过的可能已经提交）。还要做的话，请再交代一次。`

// The user's last message a cut-off turn never answered (§20.1-5, 2026-12-12): 甲's 听澜 and 景行 were
// picked up after a restart, told only "check what is done and finish", and the user's question went
// unanswered four times. With the light framework on, the pick-up opens with those words.
const WORDS_MAX = 600
const clip = text => { const chars = [...String(text ?? '').trim()]; return chars.length > WORDS_MAX ? `${chars.slice(0, WORDS_MAX - 1).join('')}…` : chars.join('') }

// A line the user meant for this Bot: it calls this Bot, or it calls no other one (review 2026-12-12).
const forBot = (text, bot, others = []) => {
  const named = mentionsIn(text, [bot, ...others.filter(other => other?.id !== bot?.id)]).found
  return named.some(found => found.id === bot?.id) || named.length === 0
}

/** In a Bot's own chat log: the user's last message when no completed turn answered it after and it calls no other Bot, else undefined. Pure. */
export function unansweredInChat(events = [], bot, others = []) {
  let words
  let said = false
  for (const event of events) {
    if (event?.type === 'user/message' && event.data?.source?.kind === 'user') {
      const text = textOf(event.data?.content)
      if (text.trim() !== '') { words = text; said = false }
    } else if (words !== undefined && event?.type === 'assistant/message' && textOf(event.data?.message?.content).trim() !== '') said = true
    else if (words !== undefined && said && event?.type === 'turn/end' && event.data?.reason?.kind === 'completed') words = undefined
  }
  return words === undefined || (bot !== undefined && !forBot(words, bot, others)) ? undefined : clip(words)
}

/** In a group's log: the user's last line, when it calls this Bot (or it is the Main Bot) and this Bot wrote nothing after. Pure. */
export function unansweredInRoom(log = [], bot, isMain = false, others = []) {
  for (let at = log.length - 1; at >= 0; at -= 1) {
    const line = log[at]
    if (line?.botId === bot?.id && line.kind === undefined && String(line.text ?? '').trim() !== '') return undefined
    if (line?.who === 'User' && line.by === undefined && line.card !== true && String(line.text ?? '').trim() !== '') {
      const named = mentionsIn(line.text, [bot, ...others.filter(other => other?.id !== bot?.id)]).found
      // It calls this Bot; or, for the Main Bot, it calls nobody. A line to another member is not owed here.
      return named.some(found => found.id === bot?.id) || (isMain && named.length === 0) ? clip(line.text) : undefined
    }
  }
  return undefined
}

/** What a picked-up turn opens with: the user's words it still owes an answer. Pure. */
export const resumeWordsText = words => `The user's last message, which nobody has answered yet: "${words}". Answer it in this turn.`

export function install(rt) {
  const now = () => (rt.config?.now ?? Date.now)()

  const logOf = sessionId => (typeof rt.qiaoLogOf === 'function' ? rt.qiaoLogOf(sessionId) : sessionEvents(rt.ctx, sessionId, HISTORY_TIMEOUT_MS, rt.warn))
  /** src/host/resume.js, as a cut-off turn is picked up: the line its opening starts with, or undefined. Light framework only. */
  rt.qiaoResumeUserWords = async (sessionId, record, bot) => {
    try {
      if (!lightOn(rt.state) || bot === undefined) return undefined
      const main = rt.isMain?.(bot.id) === true
      let words
      const team = Object.values(rt.state?.bots ?? {}).filter(other => typeof other?.name === 'string')
      if (record?.roomId !== undefined) {
        const room = rt.roomOf?.(record.roomId)
        words = unansweredInRoom(room?.log ?? [], bot, main, (room?.members ?? []).map(id => rt.botOf?.(id)).filter(Boolean))
      }
      else {
        // Its own chat only: work another Bot handed it is answered to that Bot.
        if (rt.chatOwners?.get(sessionId) !== bot.id && rt.chatOf?.(bot.id) !== sessionId) return undefined
        words = unansweredInChat(await logOf(sessionId) ?? [], bot, team)
      }
      return words === undefined ? undefined : resumeWordsText(words)
    } catch (error) {
      rt.warn?.('ds-bot: reading the user\'s last words for a pick-up failed: %s', error?.message ?? error)
      return undefined
    }
  }

  /** src/host/resume.js, before a cut-off turn is picked up: true when it is left alone (and whoever waits is told). */
  rt.qiaoResumeStale = async (sessionId, record, bot) => {
    let on = false
    try { on = lightOn(rt.state) && bot !== undefined && rt.isMain?.(bot.id) !== true } catch { on = false }
    if (!on) return false
    try {
      const since = Number(record?.since)
      if (!Number.isFinite(since)) return false
      const age = now() - since
      if (age <= STALE_MS) return false
      rt.warn?.('ds-bot: the cut-off work of %s from %s is not picked up (older than a day)', bot.name, new Date(since).toISOString())
      if (record.roomId !== undefined) {
        const room = rt.roomOf?.(record.roomId)
        rt.qiaoSeatCut?.(sessionId)
        if (room !== undefined) await rt.postToRoom?.(room, bot, staleLine(bot.name, age), { quiet: true, aud: 'user' })
        return true
      }
      const workId = record.trigger === undefined ? undefined : rt.workOf?.(record.trigger)
      const asker = workId === undefined ? undefined : rt.workAsker?.(workId)
      if (asker?.senderSessionId !== undefined && rt.botOf?.(asker.senderSessionId) !== undefined && rt.ownsWork?.(bot.id, workId)) {
        rt.qiaoRowFailing?.(workId, 'restart')
        answerSender(rt, sessionId, asker, staleText(bot.name, age))
        return true
      }
      await rt.qiaoHostLine?.(sessionId, { reason: 'resume-stale', botId: bot.id, text: staleLine(bot.name, age) })
      return true
    } catch (error) {
      // Not picked up is the safe side: a doubt never runs old work again.
      rt.warn?.('ds-bot: checking old cut-off work failed, not picked up: %s', error?.message ?? error)
      return true
    }
  }
}

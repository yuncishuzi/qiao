// 工作过程 in a group (Bot spec §35, 2026-11-25): whom each Bot line in a group is for, so that
// under 极简 the page shows the lines between Bots as one status line per row instead of their
// text (the host's rewrite of §35.5, qiao/group-plain.js, is no longer asked for: user,
// 2026-11-25, the 「正在整理…」 wait read badly).
//
// groups.js asks `rt.qiaoGroupAudience` for every member line it puts into a group (a line in
// a round, a post, a late reply) and keeps the answer with it, in the round's replies and in the
// post's source, so the group's history keeps it (qiao/room-chat.js lineTagsOf): `aud` 'user' or
// 'bots', and `row`, the row of qiao/steps.js the line belongs to. The rule, from what the host
// knows when the line is written (the speaker's group Session and its step, qiao/steps.js
// qiaoSeatStep; the rows; who called the seat last):
//
//  1. Said so by the one that posts it: a side answer to the user's @ (qiao/side-answer.js) and a
//     lead's `tell_user` (qiao/acceptance.js) are for the user; a side answer between Bots is not.
//  2. A line that calls a member Bot (a hand-off: post_to_group naming a member or with parts,
//     message_bot from the seat, an @ that calls) is between Bots: the rows it opens show instead.
//     A post that only names colleagues (people the group is shared with) or nobody is for people.
//  3. The speaker's turn works on a row of a task in this group: a row someone handed out from a
//     Bot (a dispatch, a member's @ of a member) is between Bots, all of it (its progress, its
//     result handed back to the Bot that handed it out, its acknowledgements); a row the user
//     handed out (the user's @ of a member) is for the user: that is the member's answer to them.
//  4. No row (a Main Bot's seat, plain talk of a group with no task): between Bots only while the
//     speaker has rows it handed out here still at work and its turn was called by a Bot (an
//     acknowledgement of a result while others still work); else for the user: the lead's answer
//     to the user's message, and the report of a task the group itself ran, which comes when its
//     rows are all at an end.
//
// What the user writes, cards, files and notices are no Bot lines and show as they are. Lines from
// before have no `aud` and show as written (with the rewrite kept from before, if any).
//
// A row's status line is the board's step while the task is on the board (the page reads it
// live); and once a row of a group reaches an end, the host writes its last state into the
// group's Session as a plugin record (ROW_RECORD, never read by a model), so the group's history
// keeps the line after the board lets the task go.
import { SOURCE_KIND } from '../src/host/constants.js'
import { mentionsIn } from '../src/host/groups.js'
import { pluginRecordOf } from '../src/dsh/dsh-session-store.js'
import { isRowEnd } from './rows.js'
import { lightOn } from './rules.js'

export const ROW_RECORD = 'plugin:qiao-bot/row-line'
const PART_MAX = 60
const LINE_MAX = 200

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const clip = (text, max) => {
  const chars = [...flat(text)]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('')
}

/**
 * Whom a member line is for (the rule above), pure. `row`: the group row the speaker's turn
 * works on, if any ({ id, by }); `calls`: whether the line calls a member; `leadsOpen`: whether the
 * speaker has rows it handed out in this group still at work; `calledByBot`: whether a Bot called
 * the speaker's seat last; `said`: what the poster says (`extra.aud`).
 */
export function audienceOf({ said, row, calls = false, leadsOpen = false, calledByBot = false } = {}) {
  const at = row?.id ? { row: row.id } : {}
  if (said === 'user' || said === 'bots') return { aud: said, ...at }
  if (calls) return { aud: 'bots', ...at }
  if (row !== undefined) return { aud: row.by === 'user' ? 'user' : 'bots', ...at }
  return { aud: leadsOpen && calledByBot ? 'bots' : 'user' }
}

/**
 * A post for people that ends by calling a member Bot (rule packs design §20.1-4, 2026-12-12): 乙's
 * 小巧 posted the user's figures and, on its last line, an @ of 景行; §19.1-1 read the @ as a hand-off
 * and 极简 hid the figures ("数据给我啊"). Such a line stays for the user when every member Bot it
 * calls is on its last line, and what comes before opens by speaking to a person: "@name" or "name：" /
 * "name，" of one of the group's people (`people`). Nothing else counts (review 2026-12-12: words shared with
 * the user's question let 「报价表多少钱我让景行算」 through).
 * In doubt it is a hand-off. Pure. The @ still calls the member; only whom this line shows to changes.
 */
export function tailCall(text, members, senderId, { people = [] } = {}) {
  const lines = String(text ?? '').split('\n').map(line => line.trim()).filter(line => line !== '')
  if (lines.length < 2) return false
  const last = lines.at(-1)
  const head = lines.slice(0, -1).join('\n')
  const others = list => list.filter(bot => bot.id !== senderId)
  const before = mentionsIn(head, members)
  if (before.all || others(before.found).length > 0) return false
  const atEnd = mentionsIn(last, members)
  if (others(atEnd.found).length === 0) return false
  const first = lines[0]
  const addressed = people.some((raw) => {
    const name = typeof raw === 'string' ? raw.trim() : ''
    if ([...name].length < 2) return false
    return first.startsWith(`@${name}`) || new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[:：,，]`).test(first)
  })
  return addressed
}

/** A row's status for its line: 'working', 'done' or 'failed'. */
export const rowLineState = row => (row === 'failed' ? 'failed' : isRowEnd(row) ? 'done' : 'working')

export function install(rt) {
  const { ctx } = rt
  // Who called each group seat last (groups.js delivers a call with `askedBy` when a Bot made it).
  const calledBy = new Map()
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'user/message' || session?.id === undefined || !rt.groupOwners?.has(session.id)) return
    const source = event.data?.source
    if (source?.kind !== SOURCE_KIND || source.role !== 'room') return
    calledBy.set(session.id, typeof source.askedBy === 'string' ? source.askedBy : null)
    if (calledBy.size > 500) calledBy.delete(calledBy.keys().next().value)
  })

  rt.qiaoGroupAudience = (room, sender, text, extra = {}) => {
    if (room === undefined || sender === undefined) return {}
    const sessionId = room.sessions?.[sender.id]
    const at = rt.qiaoSeatStep?.(sessionId)
    const found = at !== undefined && at.step?.kind === 'group' && rt.qiaoIsRow?.(at.step) ? at.step : rt.qiaoOpenRowOf?.(room.id, sender.id)?.step
    const row = found === undefined ? undefined : { id: found.id, by: found.by }
    const members = (room.members ?? []).map(id => rt.botOf(id)).filter(Boolean)
    // A line calls when it names a member Bot, or the post says it hands out work (`handsOut`:
    // post_to_group with parts or a named member, whose text may be cut to its head as a file).
    // A tool post's `dispatch` alone is no call: on 2026-12-09 小巧's post_to_group of 「@沈启明
    // …并网」 (a colleague, no Bot) was 'bots', and 极简 hid it from the user (Bot spec rule
    // packs §19.1-1).
    const named = mentionsIn(String(text ?? ''), members)
    let calls = extra.handsOut === true || (named.all && members.some(bot => bot.id !== sender.id)) || named.found.some(bot => bot.id !== sender.id)
    const leadsOpen = (rt.qiaoRowsIn?.([room.id]) ?? []).some(({ step }) => step.by === sender.id && !isRowEnd(step.row))
    // Who called the seat last says nothing of a post from elsewhere (a tool post from a chat).
    const caller = extra.askedBy ?? (extra.dispatch === true ? undefined : calledBy.get(sessionId))
    // §20.1-4 (light framework only): people's content that ends with an @ of a member stays for the
    // user. Never parts, never a post cut to a file, never a line of a row a Bot handed out.
    if (calls && extra.parts !== true && !(extra.length > 0) && extra.aud === undefined && (row === undefined || row.by === 'user') && lightOn(rt.state)) {
      const people = (() => { try { return (rt.qiaoRoomPeople?.(room.id) ?? []).map(person => person?.name) } catch { return [] } })()
      if (tailCall(text, members, sender.id, { people })) return { aud: 'user', ...(row ? { row: row.id } : {}) }
    }
    return audienceOf({ said: extra.aud, row, calls, leadsOpen, calledByBot: typeof caller === 'string' && rt.botOf(caller) !== undefined })
  }

  // A group row at an end (and again once acceptance passed it): its last state into the group.
  const written = new Map()
  rt.qiaoRowLine = (step) => {
    if (step?.kind !== 'group' || typeof step.roomId !== 'string' || step.by === 'user' || !isRowEnd(step.row)) return
    const room = rt.roomOf?.(step.roomId)
    if (room === undefined || rt.readOnly?.() !== undefined) return
    const found = rt.qiaoRowById?.(step.id)
    const data = {
      row: step.id, ...(found?.taskId ? { task: found.taskId } : {}), ...(step.botId ? { botId: step.botId } : {}),
      state: rowLineState(step.row), ...(step.reason ? { reason: step.reason } : {}),
      ...(step.duty ? { duty: step.duty } : {}), ...(step.ask ? { part: clip(step.ask, PART_MAX) } : {}),
      at: step.at, ...(step.startedAt !== undefined ? { startedAt: step.startedAt } : {}), ...(step.endedAt !== undefined ? { endedAt: step.endedAt } : {}),
      ...(typeof step.accept?.line === 'string' && step.accept.line !== '' ? { line: clip(step.accept.line, LINE_MAX) } : {}),
    }
    const key = JSON.stringify([data.state, data.reason, data.duty, data.line])
    if (written.get(step.id) === key) return
    written.set(step.id, key)
    if (written.size > 1000) written.delete(written.keys().next().value)
    queueMicrotask(async () => {
      try {
        const agent = await rt.resolveAgent(room.id)
        rt.qiaoAppendRecord?.(agent.session, ROW_RECORD, data)
      } catch (error) {
        rt.warn?.('ds-bot: the line of a row in %s was not kept: %s', room.name, error?.message ?? error)
      }
    })
  }

  // The group chat's item for the record: kind 'rowline', which pages from before leave out.
  const itemOf = rt.qiaoRecordItem
  rt.qiaoRecordItem = (event) => {
    const item = itemOf?.(event)
    if (item !== undefined) return item
    const record = pluginRecordOf(event)
    const data = record?.data ?? {}
    if (record?.type !== ROW_RECORD || typeof data.row !== 'string') return undefined
    const text = key => (typeof data[key] === 'string' && data[key] !== '' ? { [key]: data[key] } : {})
    const time = key => (Number.isFinite(data[key]) ? { [key]: data[key] } : {})
    return {
      kind: 'rowline', row: data.row, state: ['working', 'done', 'failed'].includes(data.state) ? data.state : 'done',
      ...text('task'), ...text('botId'), ...text('reason'), ...text('duty'), ...text('part'), ...text('line'),
      ...time('at'), ...time('startedAt'), ...time('endedAt'), time: record.time,
    }
  }
}

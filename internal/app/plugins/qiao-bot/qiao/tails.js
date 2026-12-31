// Qiao: the sidebar's last line and incoming-message times of every chat and group in one read (2026-11-18).
//
// The Bot page (createTails) used to read every Bot's and group's first page one after the other to work these
// out. From a phone each of those is a whole page over the relay, and opening a group meant waiting behind them.
// `tails` reads the same pages here and sends back only what the sidebar looks at: for each item its kind, time,
// turn and role, and for the latest thing the Bot or the user said its text (shortened), name and attachments.

const TEXT_MAX = 300
const AT_ONCE = 3
// step: words a Bot wrote with a tool call, which 极简模式 does not count as new (§35.2).
const KEPT = ['kind', 'role', 'turn', 'time', 'step']
/** Kinds note() / askedTurn() / countsAsNew() look at; any other item matters only when it carries a turn. */
const LOOKED_AT = new Set(['bot', 'user', 'view', 'event', 'answer', 'divider'])

const msOf = time => (typeof time === 'number' ? time : typeof time === 'string' ? Date.parse(time) : NaN)

/** Cut to TEXT_MAX code units without leaving half a surrogate pair. */
function cut(text) {
  if (text.length <= TEXT_MAX) return text
  const end = /[\uD800-\uDBFF]/.test(text[TEXT_MAX - 1]) ? TEXT_MAX - 1 : TEXT_MAX
  return text.slice(0, end)
}

/** What createTails reads of one item, without its text; items it skips (no time, nothing it looks at) are dropped. */
export function tailItem(item) {
  if (item === null || typeof item !== 'object' || !Number.isFinite(msOf(item.time))) return undefined
  if (!LOOKED_AT.has(item.kind) && item.turn === undefined) return undefined
  const out = {}
  for (const key of KEPT) if (item[key] !== undefined) out[key] = item[key]
  return out
}

/**
 * The page's items as tailItem()s; the latest thing the Bot or the user said (what note() shows as the last line)
 * keeps its text, name and attachment count.
 */
export function tailItems(items, { brief = false } = {}) {
  if (!Array.isArray(items)) return []
  let last = -1
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if ((item?.kind !== 'bot' && item?.kind !== 'user') || typeof item.text !== 'string') continue
    // 极简模式: words said while working are not the last line (§35.2), nor a group line between
    // Bots (qiao/group-process.js), which the group shows as its row's status.
    if (brief && (item.step === true || item.aud === 'bots')) continue
    const time = msOf(item.time)
    if (Number.isFinite(time) && (last === -1 || time >= msOf(items[last].time))) last = i
  }
  const out = []
  for (let i = 0; i < items.length; i += 1) {
    const tail = tailItem(items[i])
    if (tail === undefined) continue
    if (i === last) {
      const item = items[i]
      // 极简模式: a group message shows its plain rewrite (qiao/group-plain.js).
      tail.text = cut(brief && typeof item.plain === 'string' ? item.plain : item.text)
      if (typeof item.pk === 'string') tail.pk = item.pk
      if (item.name !== undefined) tail.name = item.name
      if (item.by && typeof item.by === 'object') tail.by = { name: item.by.name ?? null }
      if (Array.isArray(item.attachments) && item.attachments.length > 0) tail.attachments = item.attachments.map(() => ({}))
    }
    out.push(tail)
  }
  return out
}

export function install(rt) {
  /**
   * `{ bots: [id…], rooms: [id…] }` → `{ [id]: items }`. An id that cannot be read (gone, failed) is left out; the
   * page reads that one on its own.
   */
  async function tails(body = {}) {
    await rt.load()
    const ids = (list) => (Array.isArray(list) ? [...new Set(list.filter(id => typeof id === 'string' && id !== ''))].slice(0, 500) : [])
    const jobs = [
      ...ids(body.bots).map(id => [id, () => rt.chatPage(id, undefined, { fill: false })]),
      ...ids(body.rooms).map(id => [id, () => rt.roomChatPage(id)]),
    ]
    const out = {}
    let next = 0
    const worker = async () => {
      while (next < jobs.length) {
        const [id, read] = jobs[next++]
        try {
          out[id] = tailItems((await read()).items, { brief: rt.state?.prefs?.brief === true })
        } catch {
          // Left out: the page reads it on its own.
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, jobs.length) }, worker))
    return out
  }
  rt.qiaoTails = tails
}

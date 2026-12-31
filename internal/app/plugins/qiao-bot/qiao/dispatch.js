// What a hand-off carries when the team works by its task sheet (Bot spec §39.5 "填什么",
// step 3 of §39.12, 2026-11-25), behind the team switch `prefs.taskSheet`.
//
// Until now a hand-off was a message: who does what, by when and how it counts as done lived
// in its words, and the host guessed from them (who an "@" calls, when a group is quiet). With
// the switch on, the host checks what a hand-off says when the tool is called, the way
// SemaClaw's dispatch server checks its sheet:
//
// - post_to_group hands work out with `parts: [{ to, what, done_when, after?, limit_min? }]`,
//   and the host writes the post from them ("@Name what", how it counts as done, whom it
//   waits for), so the words and the structure never disagree; `message` is only talk. A part
//   whose member is not in the group, an `after` that names nobody in this post or in an
//   earlier row of the task, or a ring of `after`s is refused. An `after` that names a member
//   whose row from an earlier hand-off of the task is still open makes the part's row queue
//   until that row ends (§39.5; the queue of qiao/task-sheet.js, `waitsFor` in qiao/steps.js);
// - message_bot that hands work (not `ask: true`) says `done_when`, and may say `limit_min`, and
//   so do the other entries that hand one Bot work (§39.5 "入口都走同一个 openRow"): create_bot
//   with its first task (also when it goes to the team's helper), message_remote_bot, and
//   message_bot from a seat in a group; one
//   to a member that already has an open row of the request is a supplement to that row and
//   needs none of these fields (only new work does);
// - the first hand-off of a request says its `goal`; one that leaves it out is not refused (the lab
//   of 2026-11-25 had 13 of 20 refusals for it, each costing a model round trip before a good
//   resend): the goal is the user's own words for the task, the first of the request's `asks`,
//   and the request records that it was defaulted (`goalDefaulted`);
// - a Main Bot with two or more open tasks, or one closed lately (the board keeps 7 days),
//   names the `task` a turn of its own chat hands work out for: an open one to go on with, a
//   closed one to continue, or "new" (the turn note lists them, qiao/turn-guide.js);
// - once a batch of results is back, a further hand-off of the request says `tell_user`
//   (Bot spec §39.9, qiao/task-sheet.js shows it). Only work does, and only in the chat the user
//   asked in, where the line shows: a question (`ask: true`), a hand-off with reply_to "user",
//   or one from another Session of the lead needs none;
// - a message to a Bot that waits for the caller's work (the lead that handed it out, or one
//   above) is a reply or a question, not new work, so none of the fields above are asked for it
//   (src/host/tools.js routes it, qiaoUpstreamCall).
//
// A call that lacks something is refused once with what is missing. A second one in a row in
// the same turn that still lacks it is taken in its simplest form (who and what, the rest
// left to the defaults), so a weaker model never gets stuck on the format. Both are counted
// for the usage insights (`dispatch.invalid`, `dispatch.simpleForm`).
//
// The tool list is part of every Bot's cached prompt prefix, so the new parameters are there
// whether the switch is on or not, all optional in the schema; only the host's check here
// depends on the switch. With it off, nothing is required, and `parts` (which a Bot only uses
// once it reads the parameter) still writes the post and its steps.

import { isRowEnd } from './rows.js'
import { normalized } from './one-run.js'
import { lightOn, ruleValue } from './rules.js'

export const LOOK_MIN = 15
export const MAKE_MIN = 30
export const LIMIT_MAX_MIN = 240
// How often a member goes on with a task after its time limit before the user is asked (§39.7).
export const LIMIT_CONTINUES = 2
const WHAT_MAX = 2000
const DONE_MAX = 600
const GOAL_MAX = 600
const TELL_MAX = 600
const HANDED_MAX = 20_000

// The first action word of a part says what it is: looking into something (15 minutes) or
// making something (30). No word of either kind: looking into it.
const LOOK = /查|看看|看下|看一下|瞧|调研|研究|分析|核对|复核|审查|检查|排查|确认|评估|对比|比较|找出|找找|问问|了解|\b(?:check|look|investigate|research|review|find|why|analy[sz]e|compare|verify|audit|inspect|diagnose)/i
const MAKE = /写|改|做|修|实现|开发|生成|制作|画|搭|新建|创建|提交|发版|发布|部署|上线|合并|重构|迁移|翻译|整理成|出一[份版个张]|\b(?:build|write|fix|implement|create|make|draft|deploy|release|commit|refactor|migrate|translate|design|add|update|ship|push)/i
/** Whether a text has a word for making or changing something (qiao/user-changes.js). */
export const hasMakeWord = text => MAKE.test(String(text ?? ''))
export function defaultLimit(...texts) {
  const text = texts.filter(Boolean).join('\n')
  const look = LOOK.exec(text)
  const make = MAKE.exec(text)
  if (make === null) return LOOK_MIN
  if (look === null) return MAKE_MIN
  return make.index < look.index ? MAKE_MIN : LOOK_MIN
}
// A part's limit in tool calls (Bot spec §39.16 思考档位, 2026-11-25): the lab's long runs were
// open-ended look-ups that never came near their minutes (59 to 128 model requests in one row,
// where the same question took 11 to 22 without the sheet), and what they cost grows with every
// call, since each re-reads the whole conversation. So a row also has a number of tool calls,
// by the same first action word: looking into something, or making something.
export const LOOK_CALLS = 30
export const MAKE_CALLS = 80
// The first action word alone misreads a hand-off that opens with what happened ("用户创建了团队，
// 然后导入…为什么看不到？" starts with two making words): a hand-off that asks a question is a look-up.
// So is one that describes a symptom to get to the bottom of (看不到、打不开、怀疑…、查清、排查).
const ASKS = /[?？]|为什么|为何|怎么回事|怎么会|是不是|有没有|是否|什么原因|查清|查明|排查|怀疑|看不到|找不到|不显示|打不开|加载不出|报错|\b(?:why|whether|how come|what caused|find out|get to the bottom)\b/i
export const callLimitOf = (...texts) => (defaultLimit(...texts) === LOOK_MIN || ASKS.test(texts.filter(Boolean).join('\n')) ? LOOK_CALLS : MAKE_CALLS)
// Batch work (rule-packs design §20.1-3, 2026-12-12): a hand-off naming ten or more files, items or
// rows ran out of calls halfway (making charts, quote sheets, uploads), whatever pack its Bot had.
// Such a row gets the ledger pack's numbers; a pack that gives more still wins (light framework only,
// qiao/steps.js rowCalls).
export const BATCH_MIN = 10
export const BATCH_LOOK_CALLS = 60
export const BATCH_MAKE_CALLS = 150
// 「N 个文件 / 项目」「N 行 / 份 / 张 / 条 / 项」, N >= BATCH_MIN; never 「第N行」 or an id (「编号 10086」, review 2026-12-12).
const BATCH_COUNT = /(?<!第\s*|编号\s*|[#№\d.]|No\.?\s*)(\d{2,5})\s*(?:个\s*(?:文件|项目|附件|站点|节点|设备)|份|行|张|条|项|files?\b|items?\b|rows?\b|projects?\b)(?![号\d])/gi
const BATCH_FILE = /[^\s/\\:*?"<>|，。；、（）()]+\.(?:xlsx?|xlsm|csv|docx?|pdf|pptx?|png|jpe?g|gif|webp|dwg|dxf|txt|md|json|zip|wps|et|dps)\b/gi
const BATCH_LINE = /^\s*(?:[-*•·]|\d{1,3}[.)、．]|[（(]\d{1,3}[)）])\s*\S/
/** How many files, items or rows a hand-off's text names: the largest of a stated count, distinct file names, list lines. Pure. */
export function batchSize(...texts) {
  const text = texts.filter(value => typeof value === 'string' && value !== '').join('\n')
  if (text === '') return 0
  let stated = 0
  for (const hit of text.matchAll(BATCH_COUNT)) stated = Math.max(stated, Number(hit[1]))
  const files = new Set([...text.matchAll(BATCH_FILE)].map(hit => hit[0].toLowerCase())).size
  const lines = text.split('\n').filter(line => BATCH_LINE.test(line)).length
  return Math.max(stated, files, lines)
}
/** A row's batch number of tool calls (60 for a look-up, 150 for making), or undefined when it is no batch. Pure. */
export function batchCalls(limitCalls, ...texts) {
  if (!Number.isFinite(limitCalls) || batchSize(...texts) < BATCH_MIN) return undefined
  return limitCalls === LOOK_CALLS ? BATCH_LOOK_CALLS : limitCalls === MAKE_CALLS ? BATCH_MAKE_CALLS : undefined
}
/** A part's limit in whole minutes: the one asked for (1 to LIMIT_MAX_MIN), else the default. */
export function limitOf(asked, ...texts) {
  const minutes = Number(asked)
  if (Number.isFinite(minutes) && minutes >= 1) return Math.min(LIMIT_MAX_MIN, Math.round(minutes))
  return defaultLimit(...texts)
}

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
const nameKey = name => String(name ?? '').trim().replace(/^[@＠]/, '').toLowerCase()
const cjk = text => /[㐀-鿿]/.test(text)

/**
 * The post a group's parts make, and its steps: each part a paragraph "@Name what", how it
 * counts as done, whom it waits for; members whose parts wait for nobody start together, each
 * later step once the parts it waits for are back. Pure, for tests. `parts` are checked.
 */
export function composeParts(message, parts) {
  const zh = cjk([message, ...parts.map(part => `${part.what} ${part.doneWhen ?? ''}`)].join(' '))
  const lines = parts.map((part) => {
    const after = part.after.length === 0 ? '' : zh ? `（等 ${part.after.join('、')} 交回以后）` : ` (once ${part.after.join(', ')} ${part.after.length === 1 ? 'has' : 'have'} handed back)`
    const done = part.doneWhen ? `\n${zh ? '完成标准：' : 'Done when: '}${part.doneWhen}` : ''
    return `@${part.to} ${part.what}${after}${done}`
  })
  const text = [flat(message) === '' ? '' : String(message).trim(), ...lines].filter(Boolean).join('\n\n')
  // Steps: a part comes one step after the latest of the parts it waits for.
  const level = new Map()
  const levelOf = (part) => {
    if (level.has(part.to)) return level.get(part.to)
    const before = part.after.map(name => parts.find(other => nameKey(other.to) === nameKey(name))).filter(Boolean)
    const at = before.length === 0 ? 0 : 1 + Math.max(...before.map(levelOf))
    level.set(part.to, at)
    return at
  }
  const steps = []
  for (const part of parts) (steps[levelOf(part)] ??= []).push(part.to)
  return { text, steps: parts.length > 1 ? steps.filter(Boolean) : undefined }
}

/**
 * Checks `parts` against the group and the task. Pure, for tests. `members`: the names of
 * the group's members other than the poster; `earlier`: names with a row in the task already,
 * and whether that row is open. Returns { parts } (cleaned) or { error }. `lenient`: the light
 * framework's H-dispatch-parts-format is off (qiao/rules.js), so a part that does not fit is left
 * out instead of refused; what it hands back (done_when, an outcome check) and a ring of waits
 * (which would never start) are still refused.
 */
export function checkParts(raw, { members, earlier = new Map(), simple = false, lenient = false }) {
  if (!Array.isArray(raw) || raw.length === 0) return { error: 'parts is empty: give each member its part as { to, what, done_when }.' }
  const memberOf = name => members.find(other => nameKey(other) === nameKey(name))
  const parts = []
  const problems = []
  // What only the form asks for: left out when lenient.
  const form = []
  const formProblem = text => (lenient ? form : problems).push(text)
  for (const [index, entry] of raw.entries()) {
    const at = `parts[${index}]`
    if (entry === null || typeof entry !== 'object') { formProblem(`${at} is not an object`); continue }
    const to = memberOf(entry.to)
    if (to === undefined) { formProblem(`${at}: "${flat(entry.to)}" is not a member of this group (members: ${members.join(', ')})`); continue }
    const what = cut(String(entry.what ?? '').trim(), WHAT_MAX)
    if (what === '') { formProblem(`${at} (${to}): what is empty`); continue }
    if (parts.some(part => part.to === to)) { formProblem(`${to} has two parts: give one member one part per post`); continue }
    const doneWhen = cut(flat(entry.done_when), DONE_MAX)
    if (doneWhen === '' && !simple) problems.push(`${at} (${to}): done_when is missing — say what it hands back that counts as done`)
    const after = simple ? [] : (Array.isArray(entry.after) ? entry.after : entry.after === undefined || entry.after === null ? [] : [entry.after]).map(name => String(name ?? '').trim().replace(/^[@＠]/, '')).filter(Boolean)
    const limit = entry.limit_min === undefined || entry.limit_min === null ? undefined : Number(entry.limit_min)
    if (limit !== undefined && !(Number.isFinite(limit) && limit >= 1) && !simple) formProblem(`${at} (${to}): limit_min must be a number of minutes`)
    parts.push({ to, what, doneWhen, after, ...(limit !== undefined && Number.isFinite(limit) && limit >= 1 ? { limitMin: Math.min(LIMIT_MAX_MIN, Math.round(limit)) } : {}) })
  }
  if (!simple) {
    for (const part of parts) {
      part.after = part.after.map((name) => {
        const inPost = parts.find(other => nameKey(other.to) === nameKey(name))
        if (inPost !== undefined) {
          if (inPost === part) formProblem(`${part.to} cannot wait for itself`)
          return inPost.to
        }
        const known = [...earlier.keys()].find(other => nameKey(other) === nameKey(name))
        if (known === undefined) formProblem(`${part.to} waits for "${name}", who has no part in this post or earlier in this task`)
        // Its earlier part is not back yet: this part queues until it is.
        // (Its own earlier part: a new part of a member queues behind its open one anyway.)
        else if (earlier.get(known) === true && known !== part.to) {
          part.waitsFor = [...(part.waitsFor ?? []), known]
          return known
        }
        return undefined
      }).filter(Boolean)
    }
    // A ring of waits never starts.
    const seen = new Map()
    const ring = (part, path) => {
      if (seen.get(part.to) === 'done') return false
      if (seen.get(part.to) === 'open') return true
      seen.set(part.to, 'open')
      for (const name of part.after) {
        const next = parts.find(other => other.to === name)
        if (next !== undefined && ring(next, [...path, name])) return true
      }
      seen.set(part.to, 'done')
      return false
    }
    if (parts.some(part => ring(part, [part.to]))) problems.push('the parts wait for each other in a ring, so none would start')
  }
  if (parts.length === 0) return { error: [...problems, ...form].join('; ') || 'no part names a member of this group' }
  if (problems.length > 0 && !simple) return { error: problems.join('; '), parts }
  return { parts }
}

// What the user set, handed on with the work (rule packs design §20.2-11, 2026-12-12): 甲's 小巧 had learnt 15
// upload rules and handed none of them on; 予安 uploaded 8 files under random names ("你们可以先沟通吗"). A
// hand-off from a Bot's own chat (message_bot that hands work, create_bot's task) gets the entries of the user
// memory and of the handing Bot's own memory that its text names (the same names as the own-work check's:
// an entry's `about`, the words it quotes, the codes and long numbers it names), at most MEMORY_HANDED,
// marked 「用户定过的」. Never from a group seat (a group may be shared with colleagues), never another
// person's memory. Light framework only.
export const MEMORY_HANDED = 8
const MEMORY_ENTRY_MAX = 300
const COMMON_CODES = new Set(['PDF', 'CAD', 'XLS', 'XLSX', 'CSV', 'DOC', 'DOCX', 'PPT', 'PPTX', 'WPS', 'NAS', 'API', 'URL', 'HTTP', 'HTTPS', 'JSON', 'PNG', 'JPG', 'AI', 'IP', 'OK', 'QQ', 'APP'])
/** What names a memory entry: its `about` names, the words it quotes, the codes and long numbers it names. Pure. */
export function memoryTerms(entry) {
  const text = String(entry?.text ?? '')
  const terms = [...(Array.isArray(entry?.about) ? entry.about : [])]
  for (const match of text.matchAll(/[「『“"]([^「」『』“”"\n]{2,24})[」』”"]/g)) terms.push(match[1])
  for (const match of text.matchAll(/(?<![A-Za-z0-9])[A-Z][A-Z0-9_-]{2,}(?![A-Za-z0-9])/g)) if (!COMMON_CODES.has(match[0])) terms.push(match[0])
  for (const match of text.matchAll(/(?<!\d)\d{4,}(?!\d)/g)) terms.push(match[0])
  return [...new Set(terms.map(term => String(term).trim()).filter(term => [...term].length >= 2))]
}
/** The entries a hand-off's text names, at most MEMORY_HANDED, the user memory's first; none already in the text. Pure. */
export function memoryForTask(entries, text) {
  const haystack = String(text ?? '').toLowerCase()
  if (haystack.trim() === '') return []
  const ordered = [...(entries ?? []).filter(entry => entry?.from === 'user'), ...(entries ?? []).filter(entry => entry?.from !== 'user')]
  const out = []
  for (const entry of ordered) {
    const body = flat(entry?.text)
    if (body === '' || out.includes(body) || haystack.includes(body.toLowerCase())) continue
    if (memoryTerms(entry).some(term => haystack.includes(term.toLowerCase()))) out.push(body)
    if (out.length >= MEMORY_HANDED) break
  }
  return out
}
/** The lines a hand-off gets. Pure. */
export const memoryNote = lines => (lines.length === 0 ? '' : `\n\n[Qiao] 用户定过的（和这件事有关，照着做）：\n${lines.map(line => `- ${[...line].length > MEMORY_ENTRY_MAX ? `${[...line].slice(0, MEMORY_ENTRY_MAX - 1).join('')}…` : line}`).join('\n')}`)

export function install(rt) {
  const { state } = rt
  // §20.2-11: what to add to a hand-off's text ('' for none). `sender`: the Bot that hands it out.
  rt.qiaoDispatchMemory = ({ exec, sender, target, text }) => {
    try {
      if (!lightOn(state) || sender === undefined) return ''
      // An agent on this computer gets the work, never the user's memory (qiao/local-agents.js, spec §6).
      if (target !== undefined && rt.qiaoBotOnLocalAgent?.(target.id) === true) return ''
      // Only from the Bot's own chat: a group (maybe shared with colleagues) gets none.
      if (rt.chatOwners?.get(exec?.agent?.id) !== sender.id) return ''
      return memoryNote(memoryForTask(rt.qiaoMemoryEntries?.(sender.id) ?? [], text))
    } catch (error) {
      rt.warn?.('ds-bot: the memory for a hand-off was not read: %s', error?.message ?? error)
      return ''
    }
  }
  const works = () => state.works ?? {}
  const sheetOn = () => state.prefs?.taskSheet === true
  rt.qiaoSheetOn = sheetOn

  // Calls in a row that did not pass, per turn of a Session (`${sessionId}#${turn}`).
  const misses = new Map()
  const turnKey = exec => `${exec?.agent?.id}#${rt.live?.get(exec?.agent?.id)?.turn ?? ''}`

  // The tasks a Bot hands work out for (Bot spec §39.5): its open requests, and those closed in
  // the last days that the board still keeps.
  const short = id => String(id).replace(/^qiao-root-/, '').slice(0, 6)
  rt.qiaoTaskShort = short
  const TASKS_LISTED = 6
  rt.qiaoTasksOf = (botId, now = Date.now()) => {
    const open = Object.entries(works()).filter(([id, work]) => work?.root === true && work.to === botId && work.schedule !== true && rt.qiaoIsRoot?.(id))
      .map(([id, work]) => ({ id, short: short(id), title: work.title ?? work.ask ?? '', at: work.at, waitingForUser: work.waitingForUser, ...(work.goal ? { goal: work.goal } : {}) }))
      .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
    const closed = (state.qiaoDone ?? []).filter(entry => entry.botId === botId && entry.origin?.schedule !== true && entry.stopped !== true && now - (entry.closedAt ?? 0) <= 7 * 24 * 60 * 60 * 1000)
      .map(entry => ({ id: entry.id, short: short(entry.id), title: entry.title ?? entry.ask ?? '', closedAt: entry.closedAt, ...(entry.result ? { result: entry.result } : {}) }))
    return { open: open.slice(0, TASKS_LISTED), closed: closed.slice(0, Math.max(0, TASKS_LISTED - Math.min(open.length, TASKS_LISTED))) }
  }
  // Whether a turn of `botId`'s own chat must name the task it hands work out for.
  const mustName = ({ open, closed }) => open.length >= 2 || closed.length >= 1 || open.some(task => task.waitingForUser)
  // The turn of a Main Bot's own chat that the user opened, and has no request yet.
  const userTurnOf = (exec, sender) => rt.isMain?.(sender.id) && rt.chatOwners?.get(exec?.agent?.id) === sender.id && rt.qiaoRootOf?.(exec) === undefined
    && (() => { const entry = rt.live?.get(exec?.agent?.id); return entry?.turn !== undefined && (entry.info === undefined || (entry.steeredAt !== undefined && rt.workOf?.(entry.info) === undefined)) })()
  // `task` as a Bot wrote it: an id from the list, or "new".
  const pickOf = (value, tasks) => {
    const said = String(value ?? '').trim().replace(/^#/, '').toLowerCase()
    if (said === '') return undefined
    if (said === 'new' || said === '新' || said === '新的') return { new: true }
    const open = tasks.open.find(task => task.short === said || task.id.toLowerCase() === said || task.id.toLowerCase().includes(said))
    if (open !== undefined) return { open: open.id }
    const closed = tasks.closed.find(task => task.short === said || task.id.toLowerCase() === said || task.id.toLowerCase().includes(said))
    if (closed !== undefined) return { continues: closed.id }
    return { unknown: said }
  }
  // Continuing an earlier task without the model choosing (Bot spec §39.4): the user's message
  // quotes that task's report (the page writes a quote as "> " lines first), or was written from
  // that task's page (`send` with `task`, kept a while for the turn it opens).
  const PAGE_MS = 10 * 60 * 1000
  const fromPage = new Map()
  rt.qiaoTaskFromPage = (sessionId, taskId) => {
    if (typeof taskId !== 'string' || taskId === '') return
    fromPage.set(sessionId, { taskId, at: Date.now() })
    if (fromPage.size > 100) fromPage.delete(fromPage.keys().next().value)
  }
  const QUOTE = /^(?: {0,3}>[^\n]*(?:\n|$))+/
  const quoteOf = text => (QUOTE.exec(String(text ?? ''))?.[0] ?? '').replace(/^ {0,3}>[ \t]?/gm, '').trim()
  const linkedTask = (sessionId, tasks) => {
    const page = fromPage.get(sessionId)
    if (page !== undefined) {
      fromPage.delete(sessionId)
      if (Date.now() - page.at <= PAGE_MS) {
        if (tasks.open.some(task => task.id === page.taskId)) return { open: page.taskId, linked: 'page' }
        if (tasks.closed.some(task => task.id === page.taskId)) return { continues: page.taskId, linked: 'page' }
      }
    }
    const quote = normalized(quoteOf(rt.qiaoUserSaid?.(sessionId)))
    if (quote.length < 6) return undefined
    const waiting = tasks.open.filter(task => {
      const question = normalized(task.waitingForUser ?? '')
      return question.length >= 6 && (quote.includes(question) || (quote.length >= 12 && question.includes(quote)))
    })
    if (waiting.length === 1) return { open: waiting[0].id, linked: 'quote' }
    for (const task of tasks.closed) {
      const report = normalized(task.result ?? '')
      if (report.length >= 6 && (quote.includes(report) || report.includes(quote.slice(0, 40)))) return { continues: task.id, linked: 'quote' }
    }
    return undefined
  }
  // The request a turn's hand-off goes to before it opens one: the one it named; else the one
  // open request; else a new one.
  const requestOf = (exec) => {
    const root = rt.qiaoRootOf?.(exec)
    if (root !== undefined) return root
    const turn = rt.live?.get(exec?.agent?.id)
    const work = [rt.workOf?.(turn?.info), ...(turn?.joined ?? []).map(joined => rt.workOf?.(joined.info))].find(Boolean)
    const top = work === undefined ? undefined : rt.qiaoTopOf?.(work) ?? work
    return rt.qiaoIsRoot?.(top) ? top : undefined
  }

  // The works the calling turn does: what it answers, and the requests that joined it.
  const worksOfTurn = (exec) => {
    const turn = rt.live?.get(exec?.agent?.id)
    return [rt.workOf?.(turn?.info), ...(turn?.joined ?? []).map(joined => rt.workOf?.(joined.info))].filter(Boolean)
  }
  // The Bot named `to`, when it waits for the result of the caller's work (handoffs.js upstreamOf).
  const upstreamTarget = (exec, to) => {
    const target = rt.findBot?.(to)
    if (target === undefined || typeof rt.upstreamOf !== 'function') return undefined
    return rt.upstreamOf(worksOfTurn(exec)).has(target.id) ? target : undefined
  }
  // The request above a work, if it is one the task sheet runs.
  const sheetRequestOf = (workIds) => {
    for (const work of workIds) {
      const top = rt.qiaoTopOf?.(work) ?? work
      if (rt.qiaoIsRoot?.(top) && works()[top]?.sheet === true) return top
    }
    return undefined
  }

  /**
   * A Bot's message_bot to a Bot that waits for the work it does (Bot spec §39.5, §39.10): the
   * lead that handed it the work, or one above. That is no new work. Returns undefined when the
   * target waits for nothing of the caller's; else
   * - in a request the task sheet runs, `ask: true` gives { question: true }: it goes out as any
   *   question between Bots does (the reply comes back to the asker; a lead at work is answered
   *   for at once, qiao/side-answer.js), the way a member's question from a group seat goes to the
   *   lead's chat (qiao/task-sheet.js qiaoSeatAsked);
   * - in such a request, anything else gives { result: true, note }: what it wrote is its result.
   *   It is not sent as a message (that would send the work round in a circle); it is kept with
   *   the work it does and goes up with its answer (answerText below), so it becomes the row's
   *   result, and `note` tells it so;
   * - otherwise the old rule (handoffs.js): { note } says the answer goes up by itself and a
   *   question ends the turn.
   */
  rt.qiaoUpstreamCall = ({ exec, sender, args, text }) => {
    const target = upstreamTarget(exec, args?.to)
    if (target === undefined) return undefined
    const doing = worksOfTurn(exec)
    const sheet = sheetRequestOf(doing) !== undefined
    const old = { result: false, target, note: `Not sent: ${target.name} is waiting for the result of the work you are doing, and your answer reaches it by itself once everything you handed on is back. Finish the work and end your turn; to ask ${target.name} something, end your turn with the question.` }
    if (!sheet) return old
    if (args.ask === true) return { question: true, target }
    const mine = doing.find(id => rt.ownsWork?.(sender.id, id))
    const work = mine === undefined ? undefined : works()[mine]
    const said = String(text ?? '').trim()
    if (work === undefined || said === '') return old
    work.handedBack = [work.handedBack, said].filter(Boolean).join('\n\n').slice(0, HANDED_MAX)
    void rt.save().catch(() => {})
    return { result: true, target, note: `Not sent as a message: ${target.name} is waiting for the result of the work you are doing, so Qiao kept what you wrote as your result. It goes to ${target.name} by itself when your turn ends, with anything you add in your last reply. Do not send or repeat it again: end your turn now.` }
  }
  // A result a Bot handed back with message_bot mid-turn goes up with its answer, ahead of its
  // last reply (unless that reply already carries it).
  const answerText = rt.answerText
  if (typeof answerText === 'function') {
    rt.answerText = (workId, reply, botName) => {
      const handed = works()[workId]?.handedBack
      if (typeof handed !== 'string' || handed === '') return answerText(workId, reply, botName)
      const last = String(reply ?? '').trim()
      const has = last !== '' && normalized(last).includes(normalized(handed).slice(0, 200))
      return answerText(workId, has ? last : [handed, last].filter(Boolean).join('\n\n'), botName)
    }
  }

  /**
   * The check of one hand-off (Bot spec §39.5). `tool`: 'message_bot', 'post_to_group', or one
   * that hands one Bot work as message_bot does: 'create_bot' (its first task as `message`, which
   * task it is for as `task`), 'message_remote_bot'.
   * Returns { refuse } with what is missing, or { pick, goal, tellUser, spec, parts, simple }:
   * `pick` the task the turn hands work out for (rt.qiaoPickTask), `spec` what the row of a
   * message_bot hand-off carries, `parts` the checked parts of a post.
   */
  rt.qiaoDispatchCheck = ({ tool, args, exec, sender, room, calls = [] }) => {
    // A supplement qiao/one-run.js sends on to where the work already runs is no hand-off of its own.
    if (exec?.qiaoOneRunHop === true) return {}
    // To a Bot waiting for the caller's work: an answer or a question, not new work.
    if (tool === 'message_bot' && upstreamTarget(exec, args.to) !== undefined) return {}
    if (!sheetOn()) {
      const tasks = userTurnOf(exec, sender) ? rt.qiaoTasksOf(sender.id) : undefined
      const named = tasks === undefined ? undefined : linkedTask(exec.agent.id, tasks) ?? pickOf(args.task, tasks)
      const pick = named?.open || named?.continues ? { pick: named } : {}
      if (tool !== 'post_to_group' || args.parts === undefined) return pick
      // Off: parts, when a Bot uses them, still write the post; nothing is required.
      const { parts } = checkParts(args.parts, { members: room.members.filter(id => id !== sender.id).map(id => rt.botOf(id)?.name).filter(Boolean), simple: true })
      return parts === undefined ? pick : { ...pick, parts, off: true }
    }
    const key = turnKey(exec)
    const simple = (misses.get(key) ?? 0) >= 1
    const problems = []
    const out = {}
    // Which task: a Main Bot's own chat, in a turn the user opened that has no request yet.
    const userTurn = userTurnOf(exec, sender)
    if (userTurn) {
      const tasks = rt.qiaoTasksOf(sender.id)
      // The user's message already says which (a quote of its report, its page): the host links it.
      const linked = linkedTask(exec.agent.id, tasks)
      const pick = linked ?? pickOf(args.task, tasks)
      // Not named (or not known): the one open task when there is only that, else a new one.
      out.pick = pick?.unknown !== undefined || pick === undefined ? (tasks.open.length === 1 && !mustName(tasks) ? { open: tasks.open[0].id } : { new: true }) : pick
    }
    // The request: the one picked or the turn's own; a new one has no goal yet.
    const request = out.pick?.open ?? (userTurn ? undefined : requestOf(exec))
    const root = request === undefined ? undefined : works()[request]
    const lead = rt.isMain?.(sender.id) && (userTurn || root?.to === sender.id)
    // A supplement (Bot spec §39.5): message_bot to a member that already has an open row of this
    // request is more words for that row (qiao/one-run.js sends it on to where the row runs), not
    // new work, so none of the fields new work needs are asked for. Before, this check ran ahead
    // of that and refused supplements for a missing done_when.
    const supplement = tool === 'message_bot' && args.ask !== true && args.reply_to !== 'user' && request !== undefined
      && (() => { const target = rt.findBot?.(args.to); return target !== undefined && (rt.qiaoRowsOf?.(request) ?? []).some(step => step.botId === target.id && !isRowEnd(step.row)) })()
    if (supplement) out.supplement = true
    const goal = cut(flat(args.goal), GOAL_MAX)
    // A task that goes on with a closed one has that one's goal, if it had one.
    const priorGoal = out.pick?.continues === undefined ? undefined : (state.qiaoDone ?? []).find(entry => entry.id === out.pick.continues)?.goal
    // Not given on the first hand-off: the user's own words for the task stand for it (the first
    // of the request's asks; for a request this hand-off opens, what the user just wrote). Never
    // refused: the lab of 2026-11-25 lost a round trip to it on most tasks.
    if (goal !== '') out.goal = goal
    // A task that continues a closed one without a goal keeps none (it was not run by the sheet).
    else if (lead && !supplement && out.pick?.continues === undefined && (root === undefined || root.goal === undefined)) {
      const words = cut(flat(root?.asks?.[0]?.text ?? root?.ask ?? (root === undefined ? rt.qiaoTurnSaid?.(exec?.agent?.id) : '') ?? ''), GOAL_MAX)
      if (words !== '') {
        out.goal = words
        out.goalDefaulted = true
      }
    }
    // tell_user (Bot spec §39.9): once results came back, the user hears what is next first.
    // Only for work (not a question, not a hand-off whose answer goes to the user), and only from
    // the chat the user asked in, where the line shows.
    const tell = cut(flat(args.tell_user), TELL_MAX)
    const handsWork = !(tool === 'message_bot' && (args.ask === true || args.reply_to === 'user'))
    const inAskingChat = root?.session === undefined || root.session === exec?.agent?.id
    if (lead && !supplement && handsWork && inAskingChat && root?.sheet === true && (rt.qiaoRowsOf?.(request) ?? []).some(step => step.by === sender.id && isRowEnd(step.row)) && tell === '') {
      problems.push('tell_user is missing: results of this request are back, so tell the user first, in a sentence or two, what you know now and whom you hand what next')
    }
    if (tell !== '') out.tellUser = tell
    if (tool === 'message_bot' || tool === 'create_bot' || tool === 'message_remote_bot') {
      const work = tool !== 'message_bot' || (args.ask !== true && args.reply_to !== 'user')
      const doneWhen = cut(flat(args.done_when), DONE_MAX)
      if (work && !supplement && doneWhen === '') problems.push(`done_when is missing: say what it hands back that counts as done${tool === 'message_bot' ? ' (for a question, set ask: true instead)' : ''}`)
      const limit = args.limit_min === undefined || args.limit_min === null ? undefined : Number(args.limit_min)
      if (work) out.spec = { ...(doneWhen ? { doneWhen } : {}), limitMin: limitOf(limit, args.message, doneWhen), limitCalls: callLimitOf(args.message, doneWhen) }
    } else if (tool === 'post_to_group') {
      const members = room.members.filter(id => id !== sender.id).map(id => rt.botOf(id)).filter(Boolean)
      if (args.parts !== undefined) {
        const earlier = new Map()
        for (const step of request === undefined ? [] : rt.qiaoRowsOf?.(request) ?? []) {
          const name = rt.botOf(step.botId)?.name
          if (name !== undefined) earlier.set(name, (earlier.get(name) ?? false) || !isRowEnd(step.row))
        }
        // What does not fit is left out of the post, not refused (checkParts `lenient`).
        const checked = checkParts(args.parts, { members: members.map(bot => bot.name), earlier, simple, lenient: true })
        if (checked.error !== undefined) problems.push(checked.error)
        out.parts = checked.parts
        // The open rows a part waits for: the newest open row of each member it names.
        for (const part of out.parts ?? []) {
          if (!Array.isArray(part.waitsFor)) continue
          part.waitRows = part.waitsFor.map(name => (rt.qiaoRowsOf?.(request) ?? []).filter(step => rt.botOf(step.botId)?.name === name && !isRowEnd(step.row)).at(-1)?.id).filter(Boolean)
        }
      }
    }
    // After a time limit (Bot spec §39.7): a member that ran past it on this task goes on at most
    // twice more; then the user decides. Not a matter of format, so no simplest form gets past it.
    const targets = tool === 'message_bot' ? (args.ask === true || args.reply_to === 'user' || supplement ? [] : [rt.findBot?.(args.to)].filter(Boolean)) : (out.parts ?? []).map(part => rt.findBot?.(part.to)).filter(Boolean)
    for (const bot of targets) {
      const mine = (request === undefined ? [] : rt.qiaoRowsOf?.(request) ?? []).filter(step => step.botId === bot.id)
      const over = mine.find(step => step.row === 'timeout' || (step.row === 'failed' && step.reason === 'overtime'))
      if (over === undefined) continue
      const again = mine.filter(step => step !== over && (step.at ?? 0) >= (over.endedAt ?? over.at ?? 0)).length
      if (again >= ruleValue(state, 'H-limit-continues')) return { refuse: `Not sent: ${bot.name} already went on ${again} times after running past its time limit on this request. Ask the user (ask_user) whether it should go on, or tell them what is done and what is not.` }
    }
    out.targets = targets.map(bot => bot.id)
    if (problems.length === 0) {
      misses.delete(key)
      return out
    }
    rt.qiaoInsightsDispatch?.('invalid', request)
    if (!simple) {
      misses.set(key, (misses.get(key) ?? 0) + 1)
      if (misses.size > 200) misses.delete(misses.keys().next().value)
      return { refuse: `Not sent: ${problems.join('; ')}.` }
    }
    // A second miss in a row: who and what are enough; the rest takes its defaults.
    misses.delete(key)
    rt.qiaoInsightsDispatch?.('simpleForm', request)
    if ((tool === 'create_bot' || tool === 'message_remote_bot' || (tool === 'message_bot' && args.ask !== true && args.reply_to !== 'user')) && out.spec === undefined) out.spec = { limitMin: limitOf(undefined, args.message), limitCalls: callLimitOf(args.message) }
    if (tool === 'post_to_group' && args.parts !== undefined && out.parts === undefined) {
      out.parts = checkParts(args.parts, { members: room.members.filter(id => id !== sender.id).map(id => rt.botOf(id)?.name).filter(Boolean), simple: true }).parts
    }
    return { ...out, simple: true }
  }

  // Before a checked hand-off goes out: the request it is for is picked (or opened) now, so its
  // rows carry its goal from the start. Returns the request's id, if any.
  rt.qiaoDispatchPick = (exec, sheet) => {
    if (sheet?.pick === undefined) return undefined
    const id = rt.qiaoPickTask?.(exec, sheet.pick)
    const root = id === undefined ? undefined : works()[id]
    if (root !== undefined && sheet.goal !== undefined && root.goal === undefined) {
      root.goal = sheet.goal
      if (sheet.goalDefaulted === true) root.goalDefaulted = true
      void rt.save().catch(() => {})
    }
    return id
  }
  // After it went out: the goal of a request that had none (one picked in a reply's turn).
  rt.qiaoDispatchSent = (exec, sheet, sender) => {
    if (sheet === undefined || sheet.off === true) return
    const request = requestOf(exec)
    const root = request === undefined ? undefined : works()[request]
    if (root !== undefined && sheet.goal !== undefined && root.goal === undefined) {
      root.goal = sheet.goal
      if (sheet.goalDefaulted === true) root.goalDefaulted = true
      void rt.save().catch(() => {})
    }
    if (sheet.tellUser !== undefined && request !== undefined) rt.qiaoTellUser?.(request, sender, sheet.tellUser)
    // A group's own task (Bot spec §39.9, §31): the line goes into the group, to whoever started it.
    else if (sheet.tellUser !== undefined && rt.groupOwners?.has(exec?.agent?.id)) void rt.qiaoTellRoom?.(exec.agent.id, sender, sheet.tellUser)
    // What the round did with a part handed back at its limit (Bot spec §39.15): the same member
    // goes on with it (extended), or others are handed work (newRows); one left so is `closed`
    // when the task closes (qiao/insights.js).
    if (request !== undefined && Array.isArray(sheet.targets)) {
      let changed = false
      for (const step of rt.qiaoRowsOf?.(request) ?? []) {
        if (step.limitDecision !== undefined || !(step.row === 'timeout' || (step.row === 'failed' && step.reason === 'overtime'))) continue
        step.limitDecision = sheet.targets.includes(step.botId) ? 'extended' : sheet.targets.length > 0 ? 'newRows' : undefined
        if (step.limitDecision === undefined) delete step.limitDecision
        else changed = true
      }
      if (changed) void rt.save().catch(() => {})
    }
  }
}

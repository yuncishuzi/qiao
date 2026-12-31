// Acceptance of the work a Bot did itself in its own chat (kb rule-packs design §19.2-3, F5, 2026-12-11; any Bot's
// own chat since §20, 2026-12-12: the evidence for §20.1-1 and §20.2-18 is from members' own chats with the user).
//
// qiao/acceptance.js checks only rows a lead handed out; work nobody handed out gets no check. At
// 远山 the Main Bot has done every piece of work itself since 11-30, so the checks of their rule
// pack (制造与工程: 改表按名称找行、只改点名的格、改完回读那一行) never once ran.
//
// Now, with the light framework on (rule packs from the cloud), when a turn of a Bot's own chat (a Main Bot's; a
// member's when the user opened it or spoke in it; never a group's) is about to end (agent/turn-stopping, before the turn closes), the host checks it once
// when all of this holds:
// - the turn did something the packs' checks are about: it wrote a table or a document (a write
//   tool on one, or a file of that kind named in the words or the calls that changed on disk while
//   the turn ran, qiao/disk-evidence.js), or called a tool the packs list as outward (§12, §17);
// - at least one of the team's pack checks has a word in the user's words of this request or in
//   the Bot's reply (packChecksFor). None: no check and no model call (the merge bar of §19);
// - the turn is not one the sheet's own acceptance covers (rows other Bots run for this request),
//   nor one another Bot's message opened.
// The check is one model call of its own, made as acceptance's is (rt.qiaoAcceptShot: a model of
// the team other than the Bot's), with the same kind of material (the user's words, the Bot's reply
// inside <result>, the shell calls and files the host saw), and it judges only the pack checks that
// came up, not the rest of the work nor how it was done. Not met: the turn goes on with what is
// missing, to fix it or say so; at most as many returns as acceptance makes (H-accept-returns),
// then one last note to tell the user plainly what is not done or not verified. It checks again
// only after the Bot called tools since the last check: a turn that only explains is let through.
// A check that cannot be done says nothing (the Bot's report stands; a warning is logged).
// The user's own rules (§20.1-1, 2026-12-12): rules in the user memory (and the Bot's own) were broken all the same
// (甲 云舒 ~13 times, 小巧 filed the 异动图 wrongly 5 times though the rule was in memory and in every prompt). So
// the same check also holds the turn to the memory entries that come up, picked cheaply and without a model
// (memoryChecksFor): an entry's `about` names (not a Bot's or group's name, not a common word), the words it quotes
// (「点表」) or a code it names (LSPQZAX, a number of five digits or more; Latin and numbers as whole words) appear in the user's words of this request, the names of the files the turn
// changed, or the arguments of the calls that did something (a move, a write, a send; not reads, not memory
// tools). A Bot's own entries count only when they are rules (feedback, preference, constraint, MEMORY.md itself, a
// correction, a project entry in a rule's words); facts and references are not checked. Only then is the model called; none comes up, nothing (the merge bar of §19).
// Several things in one message (§20.2-18, 2026-12-12): 听澜 did two of 「logo 放大字体缩小；再做 5 版；logo 在上字体在下」.
// When the user's latest message lists two or more things plainly (qiao/said-not-done.js asksOf), they go to the same
// model call as one more point (「用户这一轮并列要了：① … ② …，逐件看有没有做到」); not listed, no point and no call.
// The rows a turn's write lost in a table (qiao/table-diff.js) go back through this same note, first and without a
// model, for any Bot Session's own work (a member's too).
// With the light framework off nothing here runs.
import { readdir, stat } from 'node:fs/promises'
import { extname, join, relative } from 'node:path'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { ACCEPT_EVIDENCE, ACCEPT_TIMEOUT_MS, acceptRequest, claimedCommands, matchCommand, packChecksFor, parseVerdict, recordOf } from './acceptance.js'
import { DISK_TIMEOUT_MS, diskOf } from './disk-evidence.js'
import { lightOn, packChecks, packOutward, packOutwardTools, ruleValue } from './rules.js'
import { asksOf, READ_ONLY } from './said-not-done.js'
import { WRITE_TOOLS } from './turn-files.js'
// Names only (qiao/sheet.js registers the tools on Windows).
const SHEET_WRITE_TOOLS = new Set(['sheet_write', 'sheet_add_row'])

export const SELF_ACCEPT_KIND = 'qiao-self-acceptance'
const SCAN_DEPTH = 2
const SCAN_MAX = 600

/**
 * Tables and documents changed under `folders` since `since`, two levels deep, at most SCAN_MAX entries looked at:
 * a script's write the Bot did not name in its words (lab acme-future-not-done 12-11: the reply named only a backup,
 * so the tracker it changed was never seen and the check never ran). [{ rel, real, fresh: true }].
 */
export async function freshTables(folders, since, signal) {
  const out = []
  let seen = 0
  const walk = async (root, dir, depth) => {
    if (depth > SCAN_DEPTH || seen >= SCAN_MAX || signal?.aborted) return
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (++seen > SCAN_MAX || signal?.aborted) return
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(root, path, depth + 1)
      else if (entry.isFile() && TABLE_DOC.has(extname(entry.name).toLowerCase()) && !entry.name.startsWith('~$')) {
        try { if ((await stat(path)).mtimeMs >= since) out.push({ rel: relative(root, path), real: path, fresh: true }) } catch { /* gone */ }
      }
    }
  }
  for (const folder of folders) await walk(folder, folder, 0)
  return out
}
// What counts as a table or a document written.
export const TABLE_DOC = new Set(['.xlsx', '.xlsm', '.xls', '.et', '.csv', '.docx', '.doc', '.pptx', '.md'])
const SHELL = /^(bash|shell|sh|zsh|pwsh|powershell|terminal)$/i
const EVENTS_KEPT = 400

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim()
const argsOf = (raw) => {
  if (raw !== null && typeof raw === 'object') return raw
  try { return JSON.parse(raw ?? '{}') } catch { return {} }
}
const pathArg = args => [args?.file_path, args?.path, args?.target_file].find(value => typeof value === 'string' && value.trim() !== '')

// ---------------------------------------------------------------------------
// Pure parts, for tests.

/**
 * What a turn's tool calls did that the checks are about. `calls`: [{ name, args }]; `outward`:
 * { tools: [names], words: [words in a script's name] } from the packs. Returns { wrote: [paths a
 * write tool wrote that are tables or documents], outward: [tool names or script words], shell }.
 */
export function selfWork(calls, { tools = [], words = [] } = {}) {
  const wrote = []
  const outward = []
  let shell = false
  const listed = name => tools.find(tool => name === tool || name.endsWith(`__${tool}`))
  for (const call of Array.isArray(calls) ? calls : []) {
    const name = String(call?.name ?? '')
    const args = call?.args ?? {}
    // qiao/sheet.js: a row changed or added in a sheet on this computer is a table written.
    if (WRITE_TOOLS.has(name) || SHEET_WRITE_TOOLS.has(name)) {
      const path = pathArg(args)
      if (path !== undefined && TABLE_DOC.has(extname(path).toLowerCase())) wrote.push(path)
    }
    const tool = listed(name)
    if (tool !== undefined) outward.push(tool)
    if (SHELL.test(name) && typeof args.command === 'string') {
      shell = true
      const command = args.command.toLowerCase()
      for (const word of words) if (command.includes(String(word).toLowerCase())) outward.push(word)
    }
  }
  return { wrote: [...new Set(wrote)], outward: [...new Set(outward)], shell }
}

// Memory tools: saving a rule is not work the rule is about.
const MEMORY_TOOLS = /^(remember|forget|recall)$|memory/i
// Codes that say nothing of one piece of work.
const COMMON_CODES = new Set(['PDF', 'CAD', 'XLS', 'XLSX', 'CSV', 'DOC', 'DOCX', 'PPT', 'PPTX', 'WPS', 'NAS', 'API', 'URL', 'HTTP', 'HTTPS', 'JSON', 'PNG', 'JPG', 'AI', 'IP', 'OK', 'QQ', 'APP'])
const ENTRIES_CHECKED = 5
const ARGS_GIVEN = 4000

/** The calls of a turn that did something (not reads, not memory tools). Pure. */
export function doingCalls(calls) {
  return (Array.isArray(calls) ? calls : []).filter((call) => {
    const name = String(call?.name ?? '')
    return name !== '' && !READ_ONLY.test(name) && !MEMORY_TOOLS.test(name)
  })
}

// Words in `about` that name no one piece of work.
const COMMON_ABOUT = new Set(['用户', '我', '你', '我们', '老板', '同事', '客户', '公司', '团队', '项目', '文件', '表格', 'user', 'me', 'team'])
const ASCII = /^[\x00-\x7f]+$/
const YEAR = /^(?:19|20)\d{2}$/

/**
 * What names an entry: its `about` names (not a Bot's or a group's name in `ignore`, not a common word), the words
 * it quotes, the codes it names (all capitals, three or more), numbers of five digits or more. Pure.
 */
export function entryTerms(entry, ignore = []) {
  const text = String(entry?.text ?? '')
  const skip = new Set([...ignore].filter(name => typeof name === 'string').map(name => name.trim().toLowerCase()))
  const terms = (Array.isArray(entry?.about) ? entry.about : []).filter(name => !COMMON_ABOUT.has(String(name).trim().toLowerCase()) && !skip.has(String(name).trim().toLowerCase()))
  for (const match of text.matchAll(/[「『“"]([^「」『』“”"\n]{2,24})[」』”"]/g)) if (!skip.has(match[1].trim().toLowerCase())) terms.push(match[1])
  for (const match of text.matchAll(/(?<![A-Za-z0-9])[A-Z][A-Z0-9_-]{2,}(?![A-Za-z0-9])/g)) if (!COMMON_CODES.has(match[0])) terms.push(match[0])
  for (const match of text.matchAll(/(?<![A-Za-z0-9])\d{5,}(?![A-Za-z0-9])/g)) terms.push(match[0])
  return [...new Set(terms.map(term => String(term).trim()).filter(term => [...term].length >= 2 && !YEAR.test(term)))]
}

const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Whether `term` is in `haystack` (lower case): Latin words and numbers as whole words, Chinese as written. Pure. */
export function termIn(haystack, term) {
  const wanted = term.toLowerCase()
  if (!ASCII.test(wanted)) return haystack.includes(wanted)
  return new RegExp(`(?<![a-z0-9])${escaped(wanted)}(?![a-z0-9])`).test(haystack)
}

const RULE_TONE = /不要|不能|不许|不准|别|必须|一定|务必|只|禁止|总是|每次/
/**
 * Whether a memory entry is a rule (what the check may hold work to). The user memory: every entry. A Bot's own:
 * feedback, preference or constraint; an entry of MEMORY.md itself (no topic); one a correction made; a project
 * entry that says what to do or not (不要 / 必须 / 只 …). Facts and references are not. Pure.
 */
export function ruleEntry(entry) {
  if (entry?.from !== 'own') return true
  const kinds = ['feedback', 'preference', 'constraint']
  const topic = String(entry.topic ?? '').toLowerCase()
  if (kinds.includes(topic) || kinds.includes(String(entry.type ?? '').toLowerCase()) || entry.source === 'correction') return true
  if (topic === '') return true
  return topic === 'project' && RULE_TONE.test(String(entry.text ?? ''))
}

/**
 * The memory entries that come up in a turn: a rule (ruleEntry) whose names (entryTerms) appear in `material` (the
 * user's words, the files changed, the arguments of the calls that did something). At most ENTRIES_CHECKED, as the
 * check's lines ("用户定过的：…"). `ignore`: the Bots' and groups' names. Pure.
 */
export function memoryChecksFor(entries, material, ignore = []) {
  const haystack = String(material ?? '').toLowerCase()
  if (haystack.trim() === '') return []
  const out = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    const text = flat(entry?.text)
    if (text === '' || !ruleEntry(entry) || out.includes(`用户定过的：${text}`)) continue
    if (entryTerms(entry, ignore).some(term => termIn(haystack, term))) out.push(`用户定过的：${text}`)
    if (out.length >= ENTRIES_CHECKED) break
  }
  return out
}

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩'
/** The point for several things listed in one message (§20.2-18). Pure. */
export function asksCheck(asks) {
  return `用户这一轮并列要了：${asks.slice(0, CIRCLED.length).map((ask, index) => `${CIRCLED[index]} ${flat(ask.text)}`).join(' ')}，逐件看有没有做到`
}

/** The system prompt of the check: only the pack's points. */
export function selfAcceptSystem() {
  return [
    'You check, on your own, work an AI assistant did itself for the user, against a few standing checks for this kind of work. You did not do the work and you are not the assistant who reports to the user.',
    'You get the user\'s own words (the latest counts when they changed their mind) and one part: the assistant, what it was asked, the checks for this kind of work, what Qiao saw it do, and what it says it did.',
    ACCEPT_EVIDENCE,
    'Judge ONLY the lines "Also checked for this kind of work": does the work meet each of them? A check that does not fit this work counts as met. Do not judge anything else: not whether the rest of the work is complete, not style or length, not how it was done.',
    'Take the checks one by one. verdict: "missing" = ANY check that fits is plainly not met by what the work shows (say which and what is missing) — even when another check cannot be told; "met" = every check that fits is met; "unclear" = none is plainly not met but one cannot be told from the evidence (say what would show it).',
    'Answer with JSON only: {"rows":[{"id":"<part id>","verdict":"met|missing|unclear","missing":"<one sentence: what is missing or would show it; empty when met>","line":"<one plain sentence for the user on what this part came to>"}]}.',
    'Write missing and line in the language the user wrote in, in plain everyday words, without file paths, commands or code.',
  ].join('\n')
}

/** The note the turn goes on with when a check is not met. Pure. */
export function selfNote({ missing, returns, most, last = false }) {
  const head = '[Qiao · acceptance] Qiao checked the work you did in this turn against the standing checks for this kind of work, on its own, without your conversation.'
  if (last) return `${head} After ${returns} return${returns === 1 ? '' : 's'} it is still not met:\n- ${missing}\nDo not go on trying. Tell the user plainly which of these points are not done or not verified.`
  return `${head} Not met yet (return ${returns} of at most ${most}):\n- ${missing}\nFix it now; if it cannot be done, tell the user plainly what is not done and why. Then report.`
}

// ---------------------------------------------------------------------------

export function install(rt) {
  const { ctx, state } = rt
  // sessionId → { turn, start, calls, events, said, reply, checkedAt, returns, done, steered }
  const turns = new Map()
  const sessionOf = (id) => {
    try {
      return ctx.sessions?.get?.(id)
    } catch {
      return undefined
    }
  }

  // sessionId → who sent the message that opens the next turn: 'user' or 'other' (another Bot's)
  const opener = new Map()
  const fromOther = source => typeof source?.senderSessionId === 'string' && source.senderSessionId !== ''
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || !rt.chatOwners?.has(id)) return
    if (event.type === 'turn/start') {
      const { by, text } = opener.get(id) ?? {}
      opener.delete(id)
      turns.set(id, { turn: event.data?.turn, start: Number.isFinite(event.time) ? event.time : Date.now(), calls: [], events: [], said: by === 'user' && text ? [text] : [], reply: '', checkedAt: 0, returns: 0, done: false, other: false, openedByOther: by === 'other', byUser: by === 'user' })
      if (turns.size > 200) turns.delete(turns.keys().next().value)
      return
    }
    const entry = turns.get(id)
    if (entry === undefined) {
      // A message before its turn starts: who opens it.
      if (event.type === 'user/message') {
        const source = event.data?.source
        if (source?.kind === 'user') opener.set(id, { by: 'user', text: textOf(event.data?.content) })
        else if (fromOther(source)) opener.set(id, { by: 'other' })
        if (opener.size > 200) opener.delete(opener.keys().next().value)
      }
      return
    }
    if (event.type === 'turn/end') turns.delete(id)
    else if (event.type === 'user/message') {
      const source = event.data?.source
      if (source?.kind === 'user') {
        entry.byUser = true
        const text = textOf(event.data?.content)
        if (text !== '') entry.said.push(text)
      } else if (fromOther(source)) entry.other = true
    } else if (event.type === 'assistant/message') {
      const text = textOf(event.data?.message?.content)
      if (text !== '') entry.reply = text
    } else if (event.type === 'tool/call' || event.type === 'tool/result') {
      if (event.type === 'tool/call') entry.calls.push({ name: String(event.data?.name ?? ''), args: argsOf(event.data?.arguments) })
      entry.events.push(event)
      if (entry.events.length > EVENTS_KEPT) entry.events.splice(0, entry.events.length - EVENTS_KEPT)
    }
  })

  // The user's words of this request (qiao/user-changes.js), else what they typed in this turn.
  const wordsOf = (id, entry) => {
    // Clicks on the host's bottom-line cards are no task wording (review 12-12).
    const said = (rt.qiaoTaskSaid?.(id) ?? []).filter(item => item?.host !== true).map(item => item.text ?? (item.question ? `${item.question} → ${(item.picks ?? []).join(', ')}` : '')).filter(text => flat(text) !== '')
    return said.length > 0 ? said : entry.said
  }
  // Rows other Bots run for this request: the sheet's acceptance checks those.
  const handedOut = (id, self) => {
    const tasks = [rt.qiaoSeatStep?.(id)?.taskId, rt.workOf?.(rt.live?.get(id)?.info)].filter(task => task !== undefined)
    return tasks.some(task => (rt.qiaoRowsOf?.(task) ?? []).some(step => step.botId !== self && typeof step.row === 'string'))
  }

  rt.qiaoSelfAcceptDisk ??= diskOf
  async function diskOfTurn(id, entry, said, wrote, signal, shell = false) {
    const timeout = AbortSignal.timeout(DISK_TIMEOUT_MS)
    try {
      const folders = [rt.sessionFolder?.(sessionOf(id) ?? { id }), rt.teamFolder?.()].filter(folder => typeof folder === 'string' && folder !== '')
      const named = await rt.qiaoSelfAcceptDisk({ folders, texts: { handed: said.join('\n'), result: entry.reply }, wrote, since: entry.start, signal: AbortSignal.any([signal, timeout]) })
      const files = Array.isArray(named) ? named : []
      // A shell ran and nothing named changed: what changed in the Bot's folders all the same.
      if (shell && !files.some(file => file.fresh === true && TABLE_DOC.has(extname(file.rel ?? file.real ?? '').toLowerCase()))) {
        const known = new Set(files.map(file => file.real))
        for (const file of await (rt.qiaoSelfAcceptScan ?? freshTables)(folders, entry.start, AbortSignal.any([signal, timeout]))) if (!known.has(file.real)) files.push(file)
      }
      return files
    } catch (error) {
      if (!signal.aborted) rt.warn('ds-bot: the files of the own turn of %s were not looked at: %s', id, error?.message ?? error)
      return []
    }
  }

  /** The note the turn goes on with, or undefined. Exposed for tests. */
  rt.qiaoSelfAcceptCheck = async (id, signal = new AbortController().signal) => {
    if (!lightOn(state)) return undefined
    const entry = turns.get(id)
    const self = rt.chatOwners?.get(id)
    if (entry === undefined || entry.done || entry.other || self === undefined) return undefined
    // Any Bot's own chat (§20 review: 云舒, 听澜 are members): a member's turn only when the user opened it or spoke in
    // it, never one another Bot's message opened (work handed to it is acceptance.js's). A Main Bot's as before: a
    // turn a member's answer opened often has it change the tracker itself, which acceptance.js does not check.
    if (rt.isMain?.(self) !== true && (entry.openedByOther === true || entry.byUser !== true)) return undefined
    // Nothing new since the last check: a turn that only explains goes through.
    if (entry.calls.length === 0 || entry.calls.length === entry.checkedAt) return undefined
    if ((state.exchangeTurns?.[id] ?? []).includes(entry.turn) || rt.qiaoDebugSession?.(id) === true) return undefined
    // The checks that came up; none, nothing more is done (no model call).
    const said = wordsOf(id, entry)
    // No pack check and no memory entry at all: nothing to do (no disk, no model).
    const standing = packChecks(state)
    const doing = doingCalls(entry.calls)
    const remembered = doing.length > 0 ? (rt.qiaoMemoryEntries?.(self) ?? []) : []
    // Several things the user listed in their latest message (§20.2-18): one point, judged thing by thing by the model.
    // Only what the user said in this very turn: a turn a member's answer, a reminder or a resume opened has none,
    // and an earlier list held against this turn's work would read the parts done before as missing.
    const asks = entry.byUser !== true || /[？?]\s*$/.test(entry.reply.trim()) ? [] : asksOf(entry.said.at(-1) ?? '')
    const listed = asks.length >= 2 ? [asksCheck(asks)] : []
    if (standing.length === 0 && remembered.length === 0 && listed.length === 0) return undefined
    if (handedOut(id, self)) return undefined
    const work = selfWork(entry.calls, { tools: packOutwardTools(state).map(item => item.tool), words: packOutward(state).map(item => item.word) })
    // Writes over the network a script made in this turn (qiao/outward.js, §20.2-7): changed things too.
    const nets = rt.qiaoNetWrites?.(id, entry.start) ?? []
    if (nets.length > 0) work.outward.push('network write')
    const wroteAt = entry.calls.length
    // A file a script changed has no write call of its own: what is on disk says it.
    const disk = work.shell || work.wrote.length > 0 || work.outward.length > 0 ? await diskOfTurn(id, entry, said, work.wrote, signal, work.shell) : []
    const changed = disk.filter(file => file.fresh === true && file.later !== true && file.folder !== true && TABLE_DOC.has(extname(file.rel ?? file.real ?? '').toLowerCase()))
    const packWork = work.wrote.length > 0 || work.outward.length > 0 || changed.length > 0
    if (!packWork && remembered.length === 0 && listed.length === 0) return undefined
    if (signal.aborted) return undefined
    // The checks that came up: in the user's words, the reply, or the names of the files the turn changed (lab
    // acme-future-not-done 12-11: 「福强方案明天提交」 and 「福强那行改完了」 name no 跟踪表, the file it changed does).
    const baseNames = paths => paths.map(path => String(path).split(/[\\/]/).at(-1)).join('\n')
    const names = baseNames([...work.wrote, ...changed.map(file => file.rel ?? file.real ?? '')])
    const checks = packWork && standing.length > 0 ? packChecksFor({ ask: `${said.join('\n')}\n${names}`, doneWhen: entry.reply }, standing) : []
    // The user's own rules that come up (§20.1-1): in the user's words, the files changed, what the calls that did
    // something were given (a move's paths, a send's text); not in the Bot's reply, which may only repeat the rule.
    const args = doing.map(call => JSON.stringify(call.args ?? {}).slice(0, ARGS_GIVEN)).join('\n')
    const rules = remembered.length > 0 ? memoryChecksFor(remembered, `${said.join('\n')}\n${baseNames([...work.wrote, ...disk.filter(file => file.fresh === true).map(file => file.rel ?? file.real ?? '')])}\n${args}`, [...Object.values(state.bots ?? {}).map(bot => bot?.name), ...Object.values(state.rooms ?? {}).map(room => room?.name)]) : []
    if (checks.length === 0 && rules.length === 0 && listed.length === 0) return undefined
    entry.checkedAt = wroteAt
    const record = recordOf(entry.events)
    if (nets.length > 0) record.sheets = [...(record.sheets ?? []), ...nets]
    const unmatched = claimedCommands(entry.reply).filter(command => matchCommand(command, record.calls) === undefined)
    const who = rt.botOf?.(self)?.name ?? 'the assistant'
    const part = { id: 'P1', who, what: said.at(-1) ?? '', row: 'returned', result: entry.reply, record, unmatched, disk, checks: [...checks, ...rules, ...listed] }
    let verdicts
    const late = AbortSignal.timeout(ACCEPT_TIMEOUT_MS)
    try {
      const answer = await rt.qiaoAcceptShot({
        system: selfAcceptSystem(), text: acceptRequest({ asks: said.map(text => ({ who: 'user', text })), rows: [part] }),
        lead: self, workers: new Set(), sessionId: id, signal: AbortSignal.any([signal, late]),
      })
      verdicts = parseVerdict(answer?.reply, ['P1'])
    } catch (error) {
      // The time limit aborts the call too, and the gateway then says "aborted by caller": said as what it is
      // (2026-12-15: 21 such lines read as the check being stopped, when it ran out of time and was skipped).
      if (signal.aborted) return undefined
      if (late.aborted) rt.warn('ds-bot: the check of the own work of %s took longer than %ds and was skipped', id, ACCEPT_TIMEOUT_MS / 1000)
      else rt.warn('ds-bot: the check of the own work of %s failed: %s', id, error?.message ?? error)
      return undefined
    }
    if (signal.aborted) return undefined
    if (verdicts === undefined) {
      rt.warn('ds-bot: the check of the own work of %s gave no answer that could be read', id)
      return undefined
    }
    const [verdict] = verdicts
    if (verdict.verdict !== 'missing') return undefined
    const most = ruleValue(state, 'H-accept-returns')
    if (entry.returns >= most) {
      entry.done = true
      return selfNote({ missing: verdict.missing, returns: entry.returns, most, last: true })
    }
    entry.returns += 1
    return selfNote({ missing: verdict.missing, returns: entry.returns, most })
  }

  // Whether this check sent the turn back at this stop (qiao/said-not-done.js sends no second note).
  const steeredAt = new Map()
  rt.qiaoSelfAcceptSteered = (id, turn) => steeredAt.get(id) === `${turn}:${turns.get(id)?.calls.length ?? 0}`

  ctx.on('agent/turn-stopping', async (payload) => {
    const agent = payload?.agent
    const id = agent?.id
    // An agent on this computer answers for itself (qiao/local-agents.js, local-agents spec §3.2).
    if (id === undefined || payload.signal?.aborted || rt.qiaoLocalAgent?.(id) === true) return
    const own = rt.chatOwners?.has(id) === true
    // A member's group seat too, for the tables it changed (qiao/table-diff.js); the check by the model only in own chats.
    if (!own && rt.isBotSession?.(id) !== true) return
    // One note a stop: the own-words check (registered before this one) sent it back just now.
    if (rt.qiaoOwnWordsSteered?.(id, payload.turn) === true) return
    const signal = payload.signal ?? new AbortController().signal
    // Original rows a table lost: what the host read itself, said as a fact before any model's check.
    let text
    try {
      text = await rt.qiaoTableDiffCheck?.(id, signal)
    } catch (error) {
      // A comparison that fails found nothing.
      rt.warn?.('ds-bot: the tables of %s were not compared: %s', id, error?.message ?? error)
    }
    if (text === undefined && own) text = await rt.qiaoSelfAcceptCheck(id, signal)
    if (text === undefined || typeof agent.steer !== 'function' || payload.signal?.aborted) return
    try {
      steeredAt.set(id, `${payload.turn}:${turns.get(id)?.calls.length ?? 0}`)
      if (steeredAt.size > 500) steeredAt.delete(steeredAt.keys().next().value)
      agent.steer(createUserMessage({ content: [{ type: 'text', text }], source: { kind: SELF_ACCEPT_KIND, form: 'snapshot', sections: [{ name: SELF_ACCEPT_KIND, text }] } }))
    } catch (error) {
      rt.warn('ds-bot: the check note for %s was not sent: %s', id, error?.message ?? error)
    }
  })
}

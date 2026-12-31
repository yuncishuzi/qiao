// Learning preferences from the user's corrections (corrections spec 2026-11-27 §1, light
// framework 2026-11-26 §3). The host marks the moments it can see; when the team is idle, one
// model call per Bot reads a few messages around each and says what, if anything, it teaches.
// The host writes the result, never the model.
//
//  - Marks (§1.1), per Bot in <home>/corrections/<bot>/corrections.jsonl: when, what kind, which
//    conversation. No words of the conversation: the review reads the messages around the time.
//      stop  the user stopped the Bot's turn in its own chat (dsh's Stop, a Stop button or a stop
//            word: qiaoInsightsStop, §39.15 `stops`; a task row stopped ends that turn too)
//      redo  the user had a part of a task done again (task board, qiaoRedoStep)
//      edit  a file the Bot wrote in its own chat changed outside any Bot's turn, within a day
//      undo  the user undid a skill update (§40, learning.js) or something this file did
//      said  the user's message has words like 以后, 下次, 别再, 每次都 (only a coarse sieve)
//    Turns a schedule opened, subagents, groups and IM group members are not marked.
//  - The review (§1.2, §1.3): when a Bot has unread marks and the team has been idle as long as
//    learning.js waits, sharing one lock with it (rt.qiaoReviewLock). The user's next message
//    stops it; nothing is written and the marks stay for the next one. The Bot's own model.
//  - What it answers, per moment: none, a new preference (pending until it comes up again, or
//    at once when the user said "from now on"), the same as a listed one (a pending one becomes
//    active), or a setting of the fixed table (§1.5). Kept in <bot>/prefs-learned.json.
//  - An active preference goes into memory: about the user into the user memory (knowledge
//    base, type preference), about the work into the Bot's own memory. Every write and every
//    setting changed leaves a status line in the Bot's own chat with an undo (corrections-undo);
//    an undone idea is never written again, an undone setting change never made again.
//  - Permissions, approvals and full access are not in the table and never change here.
//  - Usage insights (§1.6): counts only (rt.qiaoInsightsCorrection).
//
// The team's prefs.corrections turns marking and reviewing off when false. What the host saw of
// files Bots wrote is kept in memory only: after a restart no `edit` is marked for older writes.
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { replaceFile } from '../src/host/files.js'
import { parseJson } from '../src/host/learning.js'
import { BACKGROUND_BUDGETS, BACKGROUND_RETRIES, looksLikeKey, looksSecret, writtenIn } from '../src/host/memory.js'
import { WORK_EFFORT } from './effort.js'
import { leadOf } from './lead-level.js'
import { WRITE_TOOLS } from './turn-files.js'
import { imGroupOf } from './turn-guide.js'
import { writePaths } from './user-changes.js'

export const CORRECTIONS = {
  idleMs: 10 * 60_000,
  tickMs: 60_000,
  readMs: 15_000,
  // The messages around a moment, each cut, and the whole request's share of them.
  before: 4,
  after: 2,
  lineMax: 500,
  momentMax: 2_400,
  textMax: 16_000,
  // Moments one review reads; the rest wait for the next.
  marksMax: 12,
  marksKept: 300,
  // A pending preference not seen again in this long goes (§1.4).
  pendingMs: 30 * 24 * 60 * 60_000,
  // The same setting twice within this long changes it (§1.5).
  settingMs: 60 * 24 * 60 * 60_000,
  // A brief suggestion is not shown again within this long.
  briefMs: 30 * 24 * 60 * 60_000,
  // An edit counts within this long of the Bot's write (§1.1).
  editMs: 24 * 60 * 60_000,
  editFiles: 300,
  editBytes: 2 * 1024 * 1024,
  // The same kind of mark in one conversation within this long is one moment.
  sameMs: 60_000,
  // A Stop pressed this long before a turn ends stopped it.
  stopMs: 20_000,
  // A review that failed waits this long before that Bot's next.
  retryMs: 60 * 60_000,
  textLimit: 200,
  whyLimit: 100,
  rejectedMax: 50,
  linesMax: 30,
  shownMs: 30 * 24 * 60 * 60_000,
}

export const KINDS = ['stop', 'redo', 'edit', 'undo', 'said']
export const ANSWERS = ['none', 'pref', 'same', 'setting']
export const SETTINGS = ['effort_down', 'effort_up', 'brief', 'lead_more_dispatch', 'lead_more_self']
// The order of thinking levels a step moves along (src/host/memory.js keeps the same); levels
// chosen per turn have no neighbour.
export const EFFORT_ORDER = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
export const LEAD_ORDER = ['auto', 'dispatch', 'strict']

// The coarse sieve for `said` (§1.1): whether it is a correction is the review's call.
const SAID = /以后|下次|往后|今后|从现在起|不要再|别再|再也别|每次都|总是|一直都?要|永远(不要|别)|别推|不要推|不用推|少推|推送|\bfrom now on\b|\bnext time\b|\bin (?:the )?future\b|\b(?:don'?t|do not|never|stop)\b[^.!?\n]{0,40}\bagain\b|\balways\b|\bevery time\b/i
export const saysForLater = text => SAID.test(String(text ?? ''))

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)
const squash = text => String(text ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
const safeId = id => (/^[\w-]{1,128}$/.test(id) ? id : createHash('sha256').update(String(id)).digest('hex').slice(0, 32))

// ---------------------------------------------------------------------------
// The model's side. Pure, for tests.

export function correctionsSystem() {
  return [
    'You read moments where the user may have corrected an AI Bot in Qiao, an app where a team of AI Bots works for the user, and decide what the Bot should learn from each, if anything.',
    'Each moment says what the host saw (the user stopped the Bot, had a part done again, changed a file the Bot wrote, undid something the Bot learned, or wrote words such as "from now on") and gives a few messages around it; ">>>" marks where it happened. Most moments teach nothing: answer "none" unless the user\'s words or actions show how they want things done from now on. A user who stops work to add a detail, or goes on writing a file the Bot started, corrects nothing.',
    '',
    'For each moment, one of:',
    '{"i": <moment>, "answer": "none"}: not a correction, or of a kind never kept (below).',
    '{"i": <moment>, "answer": "pref", "text": "<one rule>", "why": "<half a sentence>", "scope": "user" | "bot", "explicit": true | false}: a new preference. text: one rule that holds for later, different work, in the imperative, never the story of this task. why: the reason the user gave or showed. scope "user": about the user themself (how to address them, how much to report, formats they like), which every Bot reads; "bot": about how this Bot should do this kind of work. explicit: true only when the user said it is to hold from now on ("以后都这样", "from now on", "每次都").',
    '{"i": <moment>, "answer": "same", "ref": <number>}: the same as listed preference <number>: the same rule, not only the same topic.',
    '{"i": <moment>, "answer": "setting", "setting": "<one of the list>"}: the correction is about one of these settings, and nothing else:',
    '  effort_down: "别想那么久", "直接做", "don\'t overthink" — think less before acting;',
    '  effort_up: "想清楚再做", "太草率", "think it through" — think more before acting;',
    '  brief: "不用每步都告诉我", "don\'t report every step" — fewer progress messages;',
    '  lead_more_dispatch: "别自己做，派给他们" — hand work to the other Bots instead of doing it (only for a Bot that leads the team);',
    '  lead_more_self: "你自己做就行" — do the work itself instead of handing it out (only for a Bot that leads the team).',
    '',
    'Never keep:',
    '- failures the environment caused (no network, no credits, a service down);',
    '- a verdict on a tool or feature ("X does not work"): it hardens into refusing to use it;',
    '- what happened in a one-off task: its files, paths, names, numbers, dates or versions;',
    '- a failure that was not solved;',
    '- traits of the user that you infer and they did not show or say;',
    '- anything about permissions, approvals or access.',
    'Never propose an idea the user turned down (listed), in any wording.',
    '',
    'Answer with one JSON object only: {"items": [<one item per moment>]}.',
  ].join('\n')
}

const MARK_TEXT = {
  stop: 'the user stopped the Bot\'s work',
  redo: 'the user had the Bot do its part of a task again',
  edit: 'the user changed a file the Bot had written',
  undo: 'the user undid something the Bot had learned',
  said: 'the user wrote words such as "from now on" or "next time"',
}

/**
 * The review's request. `prefs`: [{ n, state: 'pending'|'active', text }]; `rejected`: texts;
 * `moments`: [{ kind, lines: [{ text, after }], detail }].
 */
export function correctionsRequest({ bot, lead = false, prefs = [], rejected = [], moments = [], language }) {
  const parts = [`The Bot: ${bot.name}${bot.role ? `, ${bot.role}` : ''}. ${lead ? 'It leads the team and hands work to the other Bots.' : 'It does the work it is given.'}`]
  parts.push(prefs.length === 0 ? 'Listed preferences: none yet.'
    : `Listed preferences (pending: seen once, not in use yet; kept: in use):\n${prefs.map(pref => `${pref.n}. [${pref.state === 'active' ? 'kept' : 'pending'}] ${pref.text}`).join('\n')}`)
  if (rejected.length > 0) parts.push(`Ideas the user turned down; never again:\n${rejected.map(text => `- ${text}`).join('\n')}`)
  if (language) parts.push(`Write text and why in ${language}.`)
  for (const [index, moment] of moments.entries()) {
    const what = MARK_TEXT[moment.kind] ?? moment.kind
    const detail = moment.detail ? ` (${moment.detail})` : ''
    const lines = []
    let marked = false
    for (const line of moment.lines) {
      if (line.after && !marked) { lines.push(`>>> here ${what}`); marked = true }
      lines.push(line.text)
    }
    if (!marked) lines.push(`>>> here ${what}`)
    parts.push(`## Moment ${index + 1}: ${what}${detail}\n${lines.join('\n')}`)
  }
  return parts.join('\n\n')
}

const PATH_LIKE = /(?:^|[\s"'`(（「])(?:~|\.{1,2})?[/\\][\w.-]+|[A-Za-z]:\\|\b[\w-]+\/[\w.-]+\/|\b[\w-]+\.(?:js|ts|py|md|json|txt|docx?|xlsx?|pptx?|pdf|csv|html?|go|java|rs|sh|ya?ml)\b/i
const VERSION_LIKE = /\bv?\d+\.\d+(?:\.\d+)?\b|版本\s*\d/i
const DATE_LIKE = /\b\d{4}[-/.]\d{1,2}(?:[-/.]\d{1,2})?\b|\d{4}\s*年\s*\d{1,2}\s*月|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b/i

/** Why a preference is not kept, or undefined: secrets, paths, versions, dates (§1.3). Pure. */
export function prefProblem(text, why = '') {
  const said = `${text}\n${why}`
  if (text.trim() === '') return 'empty'
  if (text.length > CORRECTIONS.textLimit) return 'too long'
  if (looksLikeKey(said) || looksSecret(said)) return 'secret'
  if (PATH_LIKE.test(said)) return 'path'
  if (VERSION_LIKE.test(said)) return 'version'
  if (DATE_LIKE.test(said)) return 'date'
  return undefined
}

/**
 * The model's answer, item by item and kept to the table: [{ i, answer, ... }] for the moments
 * 1..count, the first item of each. A pref that does not pass prefProblem, or says a turned-down
 * idea, is none, with `dropped`. A setting of a lead only for a Bot that leads. Pure.
 */
export function parseCorrections(reply, { count, prefs = [], rejected = [], lead = false }) {
  const value = parseJson(reply)
  const items = Array.isArray(value?.items) ? value.items : Array.isArray(value) ? value : []
  const refs = new Set(prefs.map(pref => pref.n))
  const turnedDown = rejected.map(squash).filter(Boolean)
  const out = []
  const seen = new Set()
  for (const item of items) {
    const i = Number(item?.i)
    if (!Number.isInteger(i) || i < 1 || i > count || seen.has(i)) continue
    seen.add(i)
    const answer = ANSWERS.includes(item.answer) ? item.answer : 'none'
    if (answer === 'pref') {
      const text = typeof item.text === 'string' ? item.text.trim() : ''
      const why = typeof item.why === 'string' ? clip(item.why.trim(), CORRECTIONS.whyLimit) : ''
      const problem = prefProblem(text, why) ?? (turnedDown.some(old => squash(text).includes(old) || old.includes(squash(text))) ? 'turned down' : undefined)
      if (problem !== undefined) { out.push({ i, answer: 'none', model: 'pref', dropped: problem }); continue }
      out.push({ i, answer, text, why, scope: item.scope === 'user' ? 'user' : 'bot', explicit: item.explicit === true })
    } else if (answer === 'same') {
      const ref = Number(item.ref)
      if (!refs.has(ref)) { out.push({ i, answer: 'none', model: 'same', dropped: 'unknown ref' }); continue }
      out.push({ i, answer, ref })
    } else if (answer === 'setting') {
      const setting = SETTINGS.includes(item.setting) ? item.setting : undefined
      if (setting === undefined || ((setting.startsWith('lead_') || setting.startsWith('push_')) && !lead)) { out.push({ i, answer: 'none', model: 'setting', dropped: 'not in the table' }); continue }
      out.push({ i, answer, setting })
    } else out.push({ i, answer: 'none' })
  }
  return out
}

/** The thinking level one step from `current` among `efforts` ([{id}]), or undefined at the end. Pure. */
export function effortStep(efforts, current, up) {
  const ids = (efforts ?? []).map(effort => effort?.id).filter(id => EFFORT_ORDER.includes(id)).sort((a, b) => EFFORT_ORDER.indexOf(a) - EFFORT_ORDER.indexOf(b))
  const at = ids.indexOf(current)
  if (at === -1) return undefined
  return ids[at + (up ? 1 : -1)]
}

/** The way of working one step from `current` ('' or 'auto', 'dispatch', 'strict'), or undefined at the end. Pure. */
export function leadStep(current, moreDispatch) {
  const at = LEAD_ORDER.indexOf(current === '' || current === undefined ? 'auto' : current)
  if (at === -1) return undefined
  return LEAD_ORDER[at + (moreDispatch ? 1 : -1)]
}

/** What one Bot keeps, with its defaults. */
export const emptyLearned = () => ({ next: 1, through: 0, pending: [], active: [], rejected: [], settings: { seen: {}, blocked: {} }, lines: [] })

// ---------------------------------------------------------------------------

export function install(rt) {
  const { ctx, state, home } = rt
  const settings = { ...CORRECTIONS, ...(rt.config?.correctionsTimes ?? {}) }
  const now = rt.config?.now ?? Date.now
  const root = join(home, 'corrections')
  const dirOf = botId => join(root, safeId(botId))
  const on = () => state.prefs?.corrections !== false && rt.readOnly?.() === undefined
  const insight = (what, key) => rt.qiaoInsightsCorrection?.(what, key)
  // One background review on this host at a time: learning.js's pass and this one.
  const lock = (rt.qiaoReviewLock ??= { holder: undefined })

  // --- What each Bot keeps ------------------------------------------------------------
  const kept = new Map()
  const learnedOf = (botId) => {
    let value = kept.get(botId)
    if (value !== undefined) return value
    try {
      value = { ...emptyLearned(), ...JSON.parse(readFileSync(join(dirOf(botId), 'prefs-learned.json'), 'utf8')) }
      value.settings = { seen: {}, blocked: {}, ...(value.settings ?? {}) }
    } catch (error) {
      if (error?.code !== 'ENOENT') rt.warn?.('ds-bot: unreadable learned preferences of %s: %s', botId, error?.message ?? error)
      value = emptyLearned()
    }
    // The marks not reviewed yet, read once and kept here after.
    value.marks = readMarks(botId).filter(mark => mark.n > value.through)
    kept.set(botId, value)
    return value
  }
  const readMarks = (botId) => {
    try {
      return readFileSync(join(dirOf(botId), 'corrections.jsonl'), 'utf8').split('\n').filter(Boolean).flatMap((line) => {
        try { return [JSON.parse(line)] } catch { return [] }
      }).filter(mark => Number.isInteger(mark?.n) && KINDS.includes(mark.kind))
    } catch {
      return []
    }
  }
  let writing = Promise.resolve()
  let stopped = false
  // Reviews and undos under way: their writes (memory, a setting) may land after the host is
  // disposed, so what they save is still queued, and the cleanup waits for them and the queue.
  // Anything else asked to save after disposal is not (a new host may have taken over).
  const working = new Set()
  const tracked = (job) => {
    const run = Promise.resolve().then(job)
    working.add(run)
    void run.catch(() => {}).finally(() => working.delete(run))
    return run
  }
  const settle = async () => {
    while (working.size > 0) await Promise.allSettled([...working])
    await writing
  }
  const queue = (job) => {
    if (stopped && working.size === 0) return writing
    const run = writing.then(job)
    writing = run.catch(error => rt.warn?.('ds-bot: saving learned preferences failed: %s', error?.message ?? error))
    return run
  }
  const persist = botId => queue(async () => {
    const value = learnedOf(botId)
    const { marks: _marks, ...rest } = value
    const path = join(dirOf(botId), 'prefs-learned.json')
    await mkdir(dirname(path), { recursive: true })
    const temp = `${path}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify(rest, null, 1), 'utf8')
    await replaceFile(temp, path)
  })
  // The marks file holds what is not reviewed yet and the last ones before it; rewritten
  // when it grows past marksKept.
  const appendMark = (botId, mark) => queue(async () => {
    const path = join(dirOf(botId), 'corrections.jsonl')
    await mkdir(dirname(path), { recursive: true })
    await appendFile(path, `${JSON.stringify(mark)}\n`, 'utf8')
    const all = readMarks(botId)
    if (all.length > settings.marksKept) {
      const temp = `${path}.${process.pid}.tmp`
      await writeFile(temp, all.slice(-settings.marksKept).map(entry => `${JSON.stringify(entry)}\n`).join(''), 'utf8')
      await replaceFile(temp, path)
    }
  })

  // --- Marking (§1.1) -----------------------------------------------------------------
  /** A moment of `kind` for `botId` in `sessionId` (its own chat when not given); false when not marked. */
  const mark = (botId, kind, { sessionId, detail } = {}) => {
    if (!KINDS.includes(kind) || !on()) return false
    const bot = rt.botOf?.(botId)
    if (bot === undefined) return false
    const sid = sessionId ?? rt.chatOf?.(botId)
    if (typeof sid !== 'string') return false
    // A moment on the dev-only debug script is no correction (qiao/debug-model.js).
    if (rt.qiaoDebugSession?.(sid) === true || rt.qiaoBotOnDebug?.(botId) === true) return false
    // Nor for an agent on this computer: Qiao's rules are not what it follows (qiao/local-agents.js, spec §3.2).
    if (rt.qiaoBotOnLocalAgent?.(botId) === true) return false
    const value = learnedOf(botId)
    const at = now()
    if (value.marks.some(item => item.kind === kind && item.sessionId === sid && at - item.at < settings.sameMs)) return false
    const entry = { n: value.next, at, kind, sessionId: sid, ...(detail ? { detail: String(detail).slice(0, 120) } : {}) }
    value.next += 1
    value.marks.push(entry)
    insight('marked', kind)
    void appendMark(botId, entry)
    void persist(botId)
    return true
  }
  rt.qiaoCorrectionMark = mark

  // Per Bot chat Session, what opened its running turn: a schedule's turn is not marked.
  const opener = new Map()
  const opening = new Set()
  const scheduled = sessionId => opener.get(sessionId) === 'schedule'
  const ownChat = sessionId => (typeof sessionId === 'string' ? rt.chatOwners?.get?.(sessionId) : undefined)
  let lastUserStop = -Infinity
  let lastActivity = now()
  // The user's last message to any Bot: a review running then gives way.
  let userAt = -Infinity
  let reviewing

  // Stop buttons and stop words count here first (§39.15 `stops`); the turn they stop ends after.
  const stopNote = rt.qiaoInsightsStop
  rt.qiaoInsightsStop = (what, ...rest) => {
    lastUserStop = now()
    return stopNote?.(what, ...rest)
  }
  const redo = rt.qiaoRedoStep
  if (typeof redo === 'function') {
    rt.qiaoRedoStep = async (taskId, stepId, ...rest) => {
      const step = (state.qiaoSteps?.[taskId] ?? []).find(item => item?.id === stepId)
      const result = await redo(taskId, stepId, ...rest)
      if (step?.botId !== undefined) mark(step.botId, 'redo', { detail: 'from the task board' })
      return result
    }
  }

  const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text').map(block => block.text ?? '').join('\n')
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    const type = event?.type
    if (type === 'turn/start') {
      opener.delete(id)
      opening.add(id)
      return
    }
    const botId = ownChat(id)
    if (type === 'user/message') {
      const kind = event.data?.source?.kind
      if (opening.has(id)) {
        opening.delete(id)
        opener.set(id, kind)
        if (opener.size > 500) opener.delete(opener.keys().next().value)
      }
      if (kind !== 'user') return
      if (rt.isBotSession?.(id)) {
        userAt = now()
        reviewing?.abort()
      }
      if (botId === undefined || imGroupOf([event.data]) !== undefined) return
      checkEdits(botId)
      if (saysForLater(textOf(event.data?.content))) mark(botId, 'said', { sessionId: id })
      return
    }
    if (type === 'turn/end') {
      opening.delete(id)
      const reason = event.data?.reason
      const byUser = reason?.kind === 'aborted' && reason.reason?.kind !== 'disposed'
        && (reason.reason?.kind === 'user' || now() - lastUserStop <= settings.stopMs)
      if (botId !== undefined && byUser && !scheduled(id)) mark(botId, 'stop', { sessionId: id })
      opener.delete(id)
    }
  })

  // --- Files a Bot wrote, for `edit` ---------------------------------------------------
  const wrote = new Map()
  const hashOf = (path) => {
    try {
      const info = statSync(path)
      if (!info.isFile() || info.size > settings.editBytes) return undefined
      return createHash('sha1').update(readFileSync(path)).digest('hex')
    } catch {
      return undefined
    }
  }
  const argsOf = (raw) => {
    if (raw !== null && typeof raw === 'object') return raw
    try { return JSON.parse(raw ?? '{}') } catch { return {} }
  }
  ctx.on('tools/result', (exec, result) => {
    if (!WRITE_TOOLS.has(exec?.name) || result?.isError === true) return
    const session = exec.agent?.session
    // A subagent's write is not the Bot's chat.
    if (session?.header?.parentSession !== undefined) return
    const sessionId = session?.id ?? exec.agent?.id
    const botId = ownChat(sessionId)
    const anyBot = rt.isBotSession?.(sessionId)
    if (!anyBot) return
    const base = rt.sessionFolder?.(session ?? exec.agent)
    const paths = writePaths(exec.name, argsOf(exec.arguments)).map(path => (isAbsolute(path) ? resolve(path) : base ? resolve(base, path) : undefined)).filter(Boolean)
    for (const path of paths) {
      const hash = hashOf(path)
      // Another Bot's write, a group seat's, or a scheduled turn's makes the file no Bot's to be corrected on.
      if (hash === undefined || botId === undefined || scheduled(sessionId)) { wrote.delete(path); continue }
      wrote.delete(path)
      wrote.set(path, { botId, sessionId, at: now(), hash })
      if (wrote.size > settings.editFiles) wrote.delete(wrote.keys().next().value)
    }
  })
  // Whatever a Bot's turn did to these files is the Bots' doing (a command can rewrite one).
  const rebase = () => {
    for (const [path, entry] of wrote) {
      const hash = hashOf(path)
      if (hash === undefined) wrote.delete(path)
      else entry.hash = hash
    }
  }
  // Changed outside any Bot's turn: once per write. `only`: just the files of that Bot.
  function checkEdits(only) {
    const busy = Object.keys(rt.workView?.() ?? {}).filter(id => id !== only)
    if (busy.length > 0) return
    for (const [path, entry] of [...wrote]) {
      if (only !== undefined && entry.botId !== only) continue
      if (now() - entry.at > settings.editMs) { wrote.delete(path); continue }
      const hash = hashOf(path)
      if (hash === entry.hash) continue
      wrote.delete(path)
      if (hash === undefined) continue
      mark(entry.botId, 'edit', { sessionId: entry.sessionId, detail: `file ${basename(path)}` })
    }
  }
  ctx.on('agent/status', ({ agent, status } = {}) => {
    const id = agent?.id
    if (id === undefined || !rt.isBotSession?.(id)) return
    lastActivity = now()
    if (status === 'idle') rebase()
  })

  // --- The review (§1.2, §1.3) -----------------------------------------------------------
  const failedAt = new Map()
  const prefsListed = value => [
    ...value.pending.map(pref => ({ pref, state: 'pending' })),
    ...value.active.map(pref => ({ pref, state: 'active' })),
  ].map((entry, index) => ({ ...entry, n: index + 1, text: entry.pref.text }))

  async function momentsOf(marks, signal) {
    const bySession = new Map()
    for (const item of marks) bySession.set(item.sessionId, [...(bySession.get(item.sessionId) ?? []), item])
    const moments = new Map()
    for (const [sessionId, list] of bySession) {
      const earliest = Math.min(...list.map(item => item.at))
      const lines = []
      let older = 0
      try {
        for await (const line of rt.partLines(sessionId, signal ?? AbortSignal.timeout(settings.readMs), { pages: Infinity })) {
          const text = line.who === 'user' || String(line.text).startsWith('User: ') ? line.text : `Bot: ${line.text}`
          lines.push({ text: clip(text, settings.lineMax), time: line.time ?? 0 })
          if ((line.time ?? 0) <= earliest && (older += 1) >= settings.before) break
        }
      } catch (error) {
        if (signal?.aborted) throw error
        rt.warn?.('ds-bot: reading %s for the corrections review stopped early: %s', sessionId, error?.message ?? error)
      }
      lines.reverse()
      for (const item of list) {
        const before = lines.filter(line => line.time <= item.at).slice(-settings.before)
        const after = lines.filter(line => line.time > item.at).slice(0, settings.after).map(line => ({ ...line, after: true }))
        let size = 0
        const picked = [...before, ...after].filter((line) => {
          size += line.text.length
          return size <= settings.momentMax
        })
        moments.set(item.n, { kind: item.kind, detail: item.detail, lines: picked })
      }
    }
    return marks.map(item => moments.get(item.n))
  }

  async function review(bot, signal) {
    const value = learnedOf(bot.id)
    expire(value)
    const marks = value.marks.slice(0, settings.marksMax)
    if (marks.length === 0) return 0
    const moments = await momentsOf(marks, signal)
    let size = 0
    const fitting = []
    for (const moment of moments) {
      const cost = moment.lines.reduce((sum, line) => sum + line.text.length, 0)
      if (fitting.length > 0 && size + cost > settings.textMax) break
      fitting.push(moment)
      size += cost
    }
    const reviewed = marks.slice(0, fitting.length)
    const listed = prefsListed(value)
    const lead = rt.isMain?.(bot.id) === true
    const userLines = fitting.flatMap(moment => moment.lines.filter(line => line.text.startsWith('User: ')).map(line => line.text.slice(6)))
    const request = correctionsRequest({ bot, lead, prefs: listed, rejected: value.rejected.map(entry => entry.text), moments: fitting, language: writtenIn(userLines, rt.uiLanguage?.()) })
    const started = now()
    const reply = await rt.botShot(bot, correctionsSystem(), request, { sessionId: rt.chatOf(bot.id), kind: 'memory' }, BACKGROUND_BUDGETS.corrections, { signal, retries: BACKGROUND_RETRIES })
    // Qiao: a review that answered clears the panel's line of failed ones (qiao/background-health.js).
    rt.qiaoBackgroundOk?.(bot.id, 'corrections')
    // The user wrote in the meantime: nothing is written, the moments wait.
    if (signal?.aborted || userAt > started || stopped) return 0
    insight('reviews')
    const items = parseCorrections(reply, { count: fitting.length, prefs: listed, rejected: value.rejected.map(entry => entry.text), lead })
    let done = 0
    for (const item of items) {
      const kind = reviewed[item.i - 1]?.kind
      // What the model said; a pref or setting the host turned down is not written.
      insight('verdicts', item.model ?? item.answer)
      if (item.answer === 'none') {
        if (item.model === undefined) insight('noneBy', kind)
        continue
      }
      try {
        if (item.answer === 'pref') done += await newPref(bot, value, item)
        else if (item.answer === 'same') done += await samePref(bot, value, listed[item.ref - 1])
        else if (item.answer === 'setting') done += await seenSetting(bot, value, item.setting)
      } catch (error) {
        rt.warn?.('ds-bot: a learned preference of %s was not written: %s', bot.name, error?.message ?? error)
      }
    }
    value.through = Math.max(value.through, ...reviewed.map(item => item.n))
    value.marks = value.marks.filter(item => item.n > value.through)
    await persist(bot.id)
    return done
  }

  // A pending preference not seen again in 30 days goes; setting moments older than 60 days do.
  const expire = (value) => {
    const at = now()
    value.pending = value.pending.filter(pref => at - (pref.lastAt ?? pref.at ?? 0) < settings.pendingMs)
    for (const [setting, times] of Object.entries(value.settings.seen)) {
      const left = (times ?? []).filter(time => at - time < settings.settingMs)
      if (left.length === 0) delete value.settings.seen[setting]
      else value.settings.seen[setting] = left
    }
  }

  async function newPref(bot, value, item) {
    const same = [...value.pending, ...value.active].find(pref => squash(pref.text) === squash(item.text))
    if (same !== undefined) return samePref(bot, value, { pref: same, state: value.active.includes(same) ? 'active' : 'pending' })
    const pref = { id: randomUUID(), text: item.text, why: item.why, scope: item.scope, at: now(), lastAt: now() }
    if (item.explicit) return activate(bot, value, pref)
    value.pending.push(pref)
    return 0
  }

  async function samePref(bot, value, listed) {
    if (listed === undefined) return 0
    if (listed.state === 'active') {
      insight('repeatAfterActive')
      return 0
    }
    const pref = listed.pref
    value.pending = value.pending.filter(entry => entry !== pref)
    pref.lastAt = now()
    return activate(bot, value, pref)
  }

  // The words written into memory: the rule, then why.
  const entryOf = (pref) => {
    const why = pref.why ? (/\p{Script=Han}/u.test(pref.text) ? `（${pref.why}）` : ` (${pref.why})`) : ''
    return clip(`${pref.text}${why}`, 290)
  }
  const USER = { id: 'user', name: 'user' }

  // An active preference goes into memory and leaves a status line (§1.4).
  async function activate(bot, value, pref) {
    const kit = rt.memoryTidyKit
    const entry = entryOf(pref)
    let where = pref.scope === 'user' ? 'user' : 'bot'
    let written = false
    if (kit !== undefined) {
      const actor = { id: bot.id, name: bot.name, auto: true }
      const meta = { source: 'correction', added: kit.today() }
      const own = kit.ownScope(bot.id)
      let result
      if (where === 'user') {
        try {
          result = await kit.addEntry({ scope: kit.TEAM, topic: 'preference', text: entry, meta, actor, label: kit.labelOf(kit.TEAM, bot.id) })
          if (result?.keptHere) where = 'bot'
        } catch (error) {
          // No knowledge base now: the Bot's own memory keeps it.
          rt.warn?.('ds-bot: a learned preference of %s went to its own memory: %s', bot.name, error?.message ?? error)
          where = 'bot'
        }
      }
      if (where === 'bot' && result === undefined) result = await kit.addEntry({ scope: own, text: entry, meta, actor, label: kit.labelOf(own, bot.id) })
      written = result?.changed === true
      // Qiao (2026-12-11, kb rule-packs spec §19.4 item 12): what the user corrected replaces an older
      // entry that says otherwise (the memory tidy's check after a write, one model call that settles
      // it with the newer one holding), rather than sitting beside it.
      if (written && typeof rt.memoryConflictCheck === 'function') {
        try {
          await rt.memoryConflictCheck({ keeper: bot, written: [{ scope: where === 'user' && result?.keptHere !== true ? kit.TEAM : own, text: entry }] })
        } catch (error) {
          rt.warn?.('ds-bot: the memory check after a learned preference of %s failed: %s', bot.name, error?.message ?? error)
        }
      }
    }
    value.active.push({ ...pref, where, entry, activeAt: now() })
    if (!written) return 0
    insight('written')
    addLine(value, { kind: 'correction-pref', botId: bot.id, prefId: pref.id, where, entry })
    return 1
  }

  const addLine = (value, line) => {
    value.lines = [...value.lines, { id: randomUUID(), at: now(), ...line }].slice(-settings.linesMax)
  }

  // --- Settings (§1.5) -----------------------------------------------------------------
  async function seenSetting(bot, value, setting) {
    if (value.settings.blocked[setting]) return 0
    const times = [...(value.settings.seen[setting] ?? []), now()]
    if (times.length < 2) {
      value.settings.seen[setting] = times
      return 0
    }
    delete value.settings.seen[setting]
    return changeSetting(bot, value, setting)
  }

  // The user changed a field by hand after this file did: theirs stands, no more automatic steps.
  const userOverrode = (value, field, current) => value.lines.some(line => line.kind === 'correction-setting' && line.field === field && !line.undone && line.after !== current)

  async function changeSetting(bot, value, setting) {
    if (setting === 'brief') {
      if (state.prefs?.brief === true || now() - (value.settings.briefAt ?? -Infinity) < settings.briefMs) return 0
      // Not shown (the user said no to the card lately, or one is up): nothing to count.
      if (rt.qiaoSuggestBrief?.(bot.id) !== true) return 0
      value.settings.briefAt = now()
      insight('settings', setting)
      return 1
    }
    if (setting === 'effort_down' || setting === 'effort_up') {
      const ref = bot.model ?? bot.appliedModel
      const reasoning = ref === undefined ? undefined : await rt.reasoningOf?.(ref)
      const efforts = reasoning?.efforts ?? []
      const serves = id => efforts.some(effort => effort.id === id)
      const main = rt.isMain?.(bot.id) === true
      const current = bot.effort ?? (main ? reasoning?.defaultEffort ?? efforts.map(effort => effort.id).find(id => EFFORT_ORDER.includes(id)) : serves(WORK_EFFORT) ? WORK_EFFORT : undefined)
      if (userOverrode(value, 'effort', bot.effort)) {
        value.settings.blocked.effort_down = value.settings.blocked.effort_up = true
        return 0
      }
      const next = effortStep(efforts, current, setting === 'effort_up')
      if (next === undefined) return 0
      const nameOf = id => efforts.find(effort => effort.id === id)?.name ?? id
      const before = bot.effort
      await rt.updateBot(bot.id, { effort: next })
      insight('written')
      insight('settings', setting)
      addLine(value, { kind: 'correction-setting', botId: bot.id, setting, field: 'effort', before: before ?? null, after: next, beforeName: before === undefined ? null : nameOf(before), afterName: nameOf(next) })
      return 1
    }
    if (setting === 'lead_more_dispatch' || setting === 'lead_more_self') {
      if (rt.isMain?.(bot.id) !== true) return 0
      const current = leadOf(state, bot.id) || 'auto'
      if (userOverrode(value, 'lead', current)) {
        value.settings.blocked.lead_more_dispatch = value.settings.blocked.lead_more_self = true
        return 0
      }
      const next = leadStep(current, setting === 'lead_more_dispatch')
      if (next === undefined) return 0
      const before = bot.lead
      await rt.updateBot(bot.id, { lead: next })
      insight('written')
      insight('settings', setting)
      addLine(value, { kind: 'correction-setting', botId: bot.id, setting, field: 'lead', before: before ?? null, beforeLevel: current, after: next })
      return 1
    }
    return 0
  }

  // --- Undo -----------------------------------------------------------------------------
  const lineById = (id) => {
    for (const botId of Object.keys(state.bots ?? {})) {
      const value = learnedOf(botId)
      const line = value.lines.find(entry => entry.id === id)
      if (line !== undefined) return { botId, value, line }
    }
    return undefined
  }
  const changedSince = () => Object.assign(new Error('changed since this change'), { code: 'bot/stale' })

  async function undo(id, origin) {
    if (origin !== undefined) throw Object.assign(new Error('This can only be done on the computer itself.'), { code: 'bot/remote-not-allowed' })
    const found = lineById(String(id ?? ''))
    if (found === undefined) throw Object.assign(new Error('This change is no longer open'), { code: 'bot/stale' })
    const { botId, value, line } = found
    if (line.undone) throw Object.assign(new Error('This change is already undone'), { code: 'bot/stale' })
    const bot = rt.botOf?.(botId)
    if (bot === undefined) throw Object.assign(new Error('That Bot has been deleted'), { code: 'bot/stale' })
    if (line.kind === 'correction-pref') {
      const kit = rt.memoryTidyKit
      if (kit === undefined) throw new Error('Memory is turned off on this host')
      const scope = line.where === 'user' ? kit.TEAM : kit.ownScope(botId)
      try {
        await kit.removeEntry({ scope, match: line.entry, actor: USER, label: kit.labelOf(scope, botId) })
      } catch (error) {
        // Gone already (the user forgot it in the memory panel): nothing left to take out.
        if (error?.code !== 'memory/no-match') throw error
      }
      const pref = value.active.find(entry => entry.id === line.prefId)
      value.active = value.active.filter(entry => entry.id !== line.prefId)
      value.rejected = [...value.rejected, { text: pref?.text ?? line.entry, at: now() }].slice(-settings.rejectedMax)
    } else if (line.kind === 'correction-setting') {
      if (line.field === 'effort') {
        if ((bot.effort ?? null) !== line.after) throw changedSince()
        await rt.updateBot(botId, { effort: line.before })
      } else if (line.field === 'lead') {
        if ((leadOf(state, botId) || 'auto') !== line.after) throw changedSince()
        if (line.before === null) {
          delete bot.lead
          await rt.save()
        } else await rt.updateBot(botId, { lead: line.before })
      }
      value.settings.blocked[line.setting] = true
    }
    line.undone = true
    insight('undone')
    await persist(botId)
    mark(botId, 'undo', { detail: line.kind === 'correction-pref' ? 'a preference it noted' : 'a setting it changed' })
    return { undone: true }
  }
  rt.qiaoCorrectionsUndo = (id, origin) => tracked(() => undo(id, origin))

  // Per Bot, its status lines of the last 30 days, for its own chat.
  rt.qiaoCorrectionsView = () => {
    const byBot = {}
    const from = now() - settings.shownMs
    for (const botId of Object.keys(state.bots ?? {})) {
      const value = learnedOf(botId)
      const lines = value.lines.filter(line => line.at >= from)
      if (lines.length > 0) byBot[botId] = lines
    }
    return byBot
  }

  // What this Bot learned about its work from the user after `since` (active lessons, oldest first),
  // for a scheduled task's instructions that may be older (qiao/schedule-stale.js).
  rt.qiaoLearnedSince = (botId, since) => learnedOf(botId).active
    .filter(pref => pref?.scope === 'bot' && typeof pref.text === 'string' && (pref.activeAt ?? pref.at ?? 0) > since)
    .map(pref => ({ text: pref.text, at: pref.activeAt ?? pref.at }))
    .sort((a, b) => a.at - b.at)

  // --- When ------------------------------------------------------------------------------
  const due = () => {
    if (stopped || !on() || lock.holder !== undefined) return undefined
    if (Object.keys(rt.workView?.() ?? {}).length > 0 || now() - lastActivity < settings.idleMs || now() - userAt < settings.idleMs) return undefined
    for (const botId of Object.keys(state.bots ?? {})) {
      if (now() - (failedAt.get(botId) ?? -Infinity) < settings.retryMs) continue
      if (learnedOf(botId).marks.length > 0) return botId
    }
    return undefined
  }
  async function run(botId) {
    const bot = rt.botOf?.(botId)
    if (bot === undefined || lock.holder !== undefined) return 0
    lock.holder = 'corrections'
    const controller = new AbortController()
    reviewing = controller
    try {
      return await tracked(() => review(bot, controller.signal))
    } catch (error) {
      if (!controller.signal.aborted) {
        failedAt.set(botId, now())
        rt.warn?.('ds-bot: the corrections review of %s failed: %s', bot.name, error?.message ?? error)
        rt.qiaoBackgroundFailed?.(botId, 'corrections', error)
      }
      return 0
    } finally {
      if (reviewing === controller) reviewing = undefined
      lock.holder = undefined
    }
  }
  rt.qiaoCorrectionsRun = async (botId) => {
    const id = botId ?? due()
    return id === undefined ? 0 : run(id)
  }
  ctx.effect(() => {
    const timer = setInterval(() => {
      try {
        if (!on()) return
        checkEdits()
        const botId = due()
        if (botId !== undefined) void run(botId)
      } catch (error) {
        rt.warn?.('ds-bot: the corrections check failed: %s', error?.message ?? error)
      }
    }, settings.tickMs)
    timer.unref?.()
    return () => {
      stopped = true
      clearInterval(timer)
      reviewing?.abort()
      return settle()
    }
  }, 'qiao: corrections')
}

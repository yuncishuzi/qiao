// The user's own go-ahead and one folder a Bot may write, for other plugins (workbench design 2026-12-10 §16: a Bot
// makes a workbench of the user's own; user 12-12). Three host functions, on rt and through the facade other
// plugins see (qiao/kb-memory.js):
//
// - rt.ownRequestOf(sessionId) → { light, colleague, own }: `own` is the user's own words in this request, as
//   qiao/user-changes.js keeps them (`own`: typed from their own client, quoted lines out; never IM, a colleague's,
//   a Bot's, a card's question). Only with the light framework on (it marks them); off, `own` is always empty and
//   the caller asks on a card. `colleague`: work a colleague started in a shared group (qiao/member-approvals.js);
//
// - rt.askHostCard({ sessionId, toolName, callId, zh, en, signal, ms }) → 'allowed' | 'refused' | 'expired' |
//   'cancelled' | 'unavailable': the host's own card (src/host/approvals.js through rt.askUserApproval, as
//   qiao/outward.js's card: never DSH's approval.request, so it shows under full access too), in the Bot's chat or
//   the seat's group, with only 执行 / 先不;
//
// - rt.allowWriteFolder({ sessionId, dir, ms }) → off: `dir` joins this Session's writable roots (dsh sandbox-policy
//   registerWritableRoot, as qiao/grants.js's folder grants) for this request only: while the Session is on the same
//   request (rt.qiaoAskKey), for at most `ms`, never while a colleague's work runs, and only while `dir` is still a
//   plain folder at its real path (checked before each call: a link put in its place, or a folder moved, drops it).
//   On Windows dsh's extra roots reach its file tools only; the shell still asks (no ACE here, unlike folder-acl.js).
//   dsh resolves a call's sandbox when it starts and a process keeps it: a background job (bash run_in_background, a
//   command moved to the background) started while the folder was writable could go on writing after the window
//   closes. So when a window closes (a new request, expiry, a colleague's work; seen before the Session's next tool
//   call and on a minute's tick), the Session's background jobs started inside it are stopped (dsh's `jobs` service).
//   A process such a job left behind on its own (a daemon that detached) is out of reach;
// - rt.judgeOwnWords(sessionId, { action, object }) → 'asked' | 'declined' | 'unsure': the light model reads the
//   user's own words in this request against the action (qiao/outward.js qiaoJudgeOwnWords, as strict as the bottom
//   lines). Light off, a colleague's work, no words, a failure: 'unsure'.
//   The plugin names the folder and checks it is the one it may give (dsh-qiao-workbench: user/<id> only).
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, normalize } from 'node:path'
import { normalPath, within } from './grants.js'
import { lightOn } from './rules.js'
import { grantWritableRoot } from '../src/dsh/writable-root.js'

export const CARD_MS = 10 * 60_000
export const FOLDER_MS = 3 * 60 * 60_000
export const TICK_MS = 60_000
const OUTCOMES = { 'allowed-once': 'allowed', 'allowed-request': 'allowed', rejected: 'refused', cancelled: 'cancelled' }

/** The user's own words among rt.qiaoTaskSaid's items: `own` only (never a card's pick or a plain `text`). Pure. */
export const ownWordsOf = said => (Array.isArray(said) ? said : []).flatMap(item => (typeof item?.own === 'string' && item.own.trim() !== '' ? [item.own] : []))

/** Whether `dir` is a plain folder at its own real path now (no link in its place or above it). */
export function plainFolder(dir) {
  try {
    if (typeof dir !== 'string' || !isAbsolute(dir) || normalize(dir) !== dir.replace(/[\\/]+$/, '')) return false
    const stat = lstatSync(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false
    return realpathSync.native(dir) === dir.replace(/[\\/]+$/, '')
  } catch {
    return false
  }
}

export function install(rt) {
  const { ctx } = rt
  const now = () => (rt.config?.now ?? Date.now)()
  const on = () => { try { return lightOn(rt.state) } catch { return false } }
  const colleagueOf = (sid) => { try { return rt.qiaoMemberInitiator?.(sid) !== undefined } catch { return true } }
  const askKey = (sid) => { try { return String(rt.qiaoAskKey?.(sid) ?? '') } catch { return '' } }
  // Qiao's own data (dsh's home, the team's): never a writable root from here, nor a folder holding it.
  const guarded = () => [rt.dshHome, rt.home].filter(value => typeof value === 'string' && value !== '').map(path => normalPath(path)).filter(Boolean)

  rt.ownRequestOf = async (sessionId) => {
    const sid = String(sessionId ?? '')
    const light = on()
    const colleague = colleagueOf(sid)
    let own = []
    if (light && !colleague) {
      try { own = ownWordsOf(await rt.qiaoTaskSaid?.(sid)) } catch { own = [] }
    }
    return { light, colleague, own, request: askKey(sid) }
  }

  rt.judgeOwnWords = async (sessionId, request = {}) => {
    const sid = String(sessionId ?? '')
    if (!on() || colleagueOf(sid) || typeof rt.qiaoJudgeOwnWords !== 'function') return 'unsure'
    try {
      const verdict = await rt.qiaoJudgeOwnWords(sid, request)
      return verdict === 'asked' || verdict === 'declined' ? verdict : 'unsure'
    } catch {
      return 'unsure'
    }
  }

  rt.askHostCard = async ({ sessionId, toolName = 'host', callId, zh, en, signal, ms = CARD_MS } = {}) => {
    const sid = String(sessionId ?? '')
    if (typeof rt.askUserApproval !== 'function' || sid === '' || rt.botIdOf?.(sid) == null) return 'unavailable'
    const timer = new AbortController()
    const timeout = setTimeout(() => timer.abort(), ms)
    timeout.unref?.()
    const both = signal ? AbortSignal.any([signal, timer.signal]) : timer.signal
    try {
      const outcome = await rt.askUserApproval({
        agent: { id: sid, session: { id: sid } },
        toolName: String(toolName),
        callId,
        // The outward card: 执行 / 先不, no 「始终允许」.
        qiaoOutward: { kind: 'plugin' },
        reason: String(en ?? zh ?? ''),
        displayReason: { zh: String(zh ?? en ?? ''), en: String(en ?? zh ?? '') },
        signal: both,
      })
      if (timer.signal.aborted && !signal?.aborted) return 'expired'
      return OUTCOMES[outcome] ?? 'unavailable'
    } finally {
      clearTimeout(timeout)
    }
  }

  // Session → Map(dir → { request, until }).
  const allowed = new Map()
  rt.allowWriteFolder = ({ sessionId, dir, ms = FOLDER_MS } = {}) => {
    const sid = String(sessionId ?? '')
    if (sid === '' || rt.botIdOf?.(sid) == null) throw new Error('only a Bot Session gets a folder to write')
    if (!plainFolder(dir)) throw new Error(`${dir} is not a plain folder at its real path`)
    const at = normalPath(dir)
    if (at === undefined || guarded().some(data => within(at, data) || within(data, at))) throw new Error(`${dir} is Qiao's own data`)
    if (colleagueOf(sid)) throw new Error('not for work a colleague started')
    const mine = allowed.get(sid) ?? new Map()
    // A second allow in the same request (make, then edit) keeps the earliest start: jobs started in between are still stopped when it closes.
    const before = mine.get(dir)
    const request = askKey(sid)
    const same = before !== undefined && before.request === request && before.until >= now()
    // The old window of an earlier request closes here: its jobs are stopped as on any close.
    if (before !== undefined && !same) stopJobs(sid, before.from)
    const entry = { request, until: now() + ms, from: same ? Math.min(before.from, now()) : now() }
    mine.set(dir, entry)
    allowed.set(sid, mine)
    // Closing it (the plugin's 保存 / 放弃): the jobs started inside it stop too.
    return () => { if (mine.get(dir) === entry) { mine.delete(dir); stopJobs(sid, entry.from) } }
  }
  /** The folders this Session may write now (for tests and the hook below). */
  rt.writeFoldersOf = (sessionId) => {
    const sid = String(sessionId ?? '')
    const mine = allowed.get(sid)
    if (mine === undefined) return []
    const request = askKey(sid)
    const colleague = colleagueOf(sid)
    for (const [dir, entry] of [...mine]) {
      if (entry.request === request && entry.until >= now() && !colleague) continue
      mine.delete(dir)
      stopJobs(sid, entry.from)
    }
    if (mine.size === 0) allowed.delete(sid)
    return [...mine.keys()].filter(plainFolder)
  }

  // The Session's background jobs started since `from` (a closed window's): stopped, they may hold its folder writable.
  const stopJobs = (sid, from) => {
    try {
      const jobs = ctx.get?.('jobs')
      for (const job of jobs?.list?.(sid) ?? []) {
        if (job?.owner !== sid || !(Number(job.startedAt) >= from) || (job.status !== undefined && job.status !== 'running')) continue
        try { jobs.kill?.(job.id, sid, 'the folder it could write is no longer open') } catch (error) { rt.warn?.('ds-bot: background job %s not stopped: %s', job.id, error?.message ?? error) }
      }
    } catch (error) {
      rt.warn?.('ds-bot: background jobs not checked: %s', error?.message ?? error)
    }
  }
  // Windows that close with no tool call after them (the turn ended, the user went on elsewhere).
  ctx.effect?.(() => {
    const timer = setInterval(() => { for (const sid of [...allowed.keys()]) rt.writeFoldersOf(sid) }, rt.config?.writeFolderTickMs ?? TICK_MS)
    timer.unref?.()
    return () => clearInterval(timer)
  }, 'ds-bot: write folders')

  const roots = new WeakMap()
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const session = exec?.agent?.session
      const sid = session?.id ?? exec?.agent?.id
      const policy = ctx.get?.('sandboxPolicy')
      const have = session === undefined ? undefined : roots.get(session)
      if (session !== undefined && typeof policy?.registerWritableRoot === 'function' && (have !== undefined || allowed.has(sid))) {
        const want = rt.writeFoldersOf(sid)
        const held = have ?? new Map()
        for (const [dir, dispose] of [...held]) if (!want.includes(dir)) { try { dispose() } catch { /* gone already */ } held.delete(dir) }
        for (const dir of want) if (!held.has(dir)) { try { held.set(dir, grantWritableRoot(policy, session, dir)) } catch (error) { rt.warn?.('ds-bot: write folder %s not added: %s', dir, error?.message ?? error) } }
        if (held.size > 0) roots.set(session, held)
        else roots.delete(session)
      }
    } catch (error) {
      rt.warn?.('ds-bot: write folders not applied: %s', error?.message ?? error)
    }
    return next()
  // First: qiao/outward.js reads the writable roots as the workspace (user 12-15).
  }, { prepend: true })
}

// A row that is stopped hands over what it has (Bot spec §41.1, 2026-11-25).
//
// A member stopped halfway (its time limit and two reminders passed, the host or the user
// stopped it, a restart cut it off) used to leave only "XX did not get it done": what it had
// written stayed in its folder and in a log nobody read, and the lead handed the same part out
// again from the start. Now the host keeps, for each row, the files its turns wrote or changed
// (the write record of qiao/turn-files.js, only those in the working folder, by their path in it)
// and what it handed on with message_bot / post_to_group / tell_user; when the row ends 没做成 it
// adds what its Bot said last, once (`step.partial`). That goes with the row's result to the Bot
// that handed it out ("XX did not finish. It already has: … Its hand-over: …"), and onto the task
// board, where the row lists those files like a finished task's.
//
// A row stopped at its time limit gets one wrap-up step first (qiao/steps.js): asked to write its
// hand-over, with only reading tools left, for WRAP_UP_MS and WRAP_UP_TOOLS calls at most, then
// the host stops it as before. A row the user stopped gets none (the user wants it to stop now),
// and nothing new is sent for it: what it has is kept on the row only.
//
// The documents a row writes go through dsh-qiao-doccheck like Agent mode's (Bot spec §41.3): what
// still fails after one fix is written into the row's result.
import { statSync } from 'node:fs'
import { basename, isAbsolute, relative, sep } from 'node:path'

export const WRAP_UP_MS = 90_000
export const WRAP_UP_TOOLS = 3
export const WRAP_UP_TEXT = '[Qiao] Your time on this part is up, and Qiao stops it now. Use this last step to write your hand-over as your reply, for whoever handed you the work: how far you got, what you already have (files with their paths, findings), and what is not done. Do not start anything new: only reading tools work now, and Qiao ends this turn in 90 seconds or after 3 more tool calls.'
/** The tools a wrap-up may still call: reading only. */
export const READ_TOOLS = new Set(['read', 'view', 'read_file', 'grep', 'glob', 'find', 'ls', 'list', 'list_dir'])
/** The codes of dsh-qiao-doccheck's checks of form (lib/check.js); a .pptx title left empty is a placeholder, and stays. */
export const DOC_FORM_CHECKS = Object.freeze(['headings:.docx', 'heading-levels', 'fonts'])
const WROTE_KEPT = 40
const FILES_TOLD = 12
const SAID_KEPT = 1500
const SAID_TOLD = 400
const SENT_KEPT = 3
const SENT_TEXT = 300
const SENT_TOOLS = new Set(['message_bot', 'post_to_group', 'tell_user'])
const ENDS = new Set(['returned', 'timeout', 'failed', 'passed'])
const DOC_FILES = 6
const DOC_ISSUES = 8

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
const cut = (text, max) => ([...text].length > max ? `${[...text].slice(0, max - 1).join('')}…` : text)
const argsOf = (raw) => {
  if (raw !== null && typeof raw === 'object') return raw
  try { return JSON.parse(raw ?? '{}') } catch { return {} }
}

/** `path`'s path inside the first of `folders` that holds it; undefined outside them all. Pure. */
export function relativeIn(path, folders) {
  if (typeof path !== 'string' || !isAbsolute(path)) return undefined
  for (const folder of folders) {
    if (typeof folder !== 'string' || folder === '') continue
    const rel = relative(folder, path)
    if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) return rel.split(sep).join('/')
  }
  return undefined
}

/**
 * What the Bot that handed a row out reads of a row that did not get done, after its state:
 * the files it has, its hand-over (what it said last), what it handed on. '' when there is none.
 * Pure, for tests.
 */
export function partialLine(partial, name = 'It') {
  if (partial === undefined || partial === null) return ''
  const files = (partial.files ?? []).map(file => file.rel ?? basename(file.path ?? ''))
  const shown = files.slice(0, FILES_TOLD)
  const parts = [
    `${name} did not finish this part.`,
    files.length > 0 ? `It already has (in its working folder): ${shown.join(', ')}${files.length > shown.length ? ` and ${files.length - shown.length} more` : ''}.` : '',
    partial.said ? `Its hand-over: "${cut(flat(partial.said), SAID_TOLD)}"` : '',
    (partial.sent ?? []).length > 0 ? `What it handed on before it stopped: ${partial.sent.map(entry => `${entry.tool === 'tell_user' ? 'to the user' : entry.to ? `to ${entry.to}` : 'in a group'}: "${cut(flat(entry.text), 120)}"`).join('; ')}.` : '',
  ].filter(Boolean)
  return parts.length > 1 ? parts.join(' ') : ''
}

/** What the Bot that handed a row out reads of its documents that still fail Qiao's check. Pure. */
export function docLine(docCheck) {
  const files = docCheck?.files ?? []
  if (files.length === 0) return ''
  return `[Qiao] Qiao's document check still fails after one fix: ${files.map(file => `${file.file}: ${file.issues.join('; ')}`).join(' | ')}. These are not fixed; the user has to hear about them.`
}

export function install(rt) {
  const { ctx, state } = rt
  const save = () => void rt.save?.().catch(() => {})
  const nameOf = id => rt.botOf?.(id)?.name
  const isRow = step => typeof step?.row === 'string'
  const open = step => isRow(step) && !['returned', 'timeout', 'failed', 'passed'].includes(step.row)
  const rowAt = (sessionId) => {
    const found = sessionId === undefined ? undefined : rt.qiaoSeatStep?.(sessionId)
    return open(found?.step) ? found.step : undefined
  }
  const sessionOf = step => (step.roomId !== undefined ? rt.roomOf?.(step.roomId)?.sessions?.[step.botId] : step.botId !== undefined ? rt.chatOf?.(step.botId) : undefined)
  const foldersOf = (session, sessionId) => {
    const seat = rt.groupOwners?.get(sessionId)
    return [rt.sessionFolder?.(session), seat !== undefined ? rt.roomOf?.(seat.roomId)?.workDir : undefined].filter(Boolean)
  }

  // What a row's turns wrote or changed, in its working folder (qiao/turn-files.js calls this).
  rt.qiaoRowWrote = (sessionId, path, session) => {
    const step = rowAt(sessionId)
    if (step === undefined) return
    const rel = relativeIn(path, foldersOf(session, sessionId))
    if (rel === undefined) return
    const wrote = (step.wrote ??= [])
    if (wrote.some(file => file.path === path)) return
    wrote.push({ path, rel })
    if (wrote.length > WROTE_KEPT) wrote.splice(0, wrote.length - WROTE_KEPT)
    save()
  }
  // What a row's turns handed on to others.
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'tool/call' || !SENT_TOOLS.has(String(event.data?.name ?? ''))) return
    const step = rowAt(session?.id)
    if (step === undefined) return
    const args = argsOf(event.data?.arguments)
    const text = flat(args.message ?? args.text ?? '')
    if (text === '') return
    const to = typeof args.to === 'string' ? args.to : typeof args.group === 'string' ? args.group : undefined
    step.sent = [...(step.sent ?? []), { tool: event.data.name, ...(to ? { to } : {}), text: cut(text, SENT_TEXT) }].slice(-SENT_KEPT)
    save()
  })

  // Once a row ends 没做成: its files that are still there, what it said last, what it handed on.
  function collect(step) {
    if (step.partial !== undefined) return
    const files = (step.wrote ?? []).filter((file) => {
      try {
        return statSync(file.path).isFile()
      } catch {
        return false
      }
    })
    const said = flat(rt.qiaoRowSaid?.(step) ?? '')
    const sent = step.sent ?? []
    if (files.length === 0 && said === '' && sent.length === 0) return
    step.partial = { files, ...(said !== '' ? { said: cut(said, SAID_KEPT) } : {}), ...(sent.length > 0 ? { sent } : {}), ...(step.wrapUp !== undefined ? { wrapped: true } : {}), at: Date.now() }
    save()
  }
  const changed = rt.qiaoRowChanged
  rt.qiaoRowChanged = (step, before) => {
    if (step?.row === 'failed' && before !== 'failed') collect(step)
    if (ENDS.has(step?.row)) docIntoResult(step)
    changed?.(step, before)
  }
  /** The line on a row that did not get done for the Bot that handed it out; '' when there is none. */
  // `said: false` where its last words go along whole anyway (its answer, its result): not twice.
  rt.qiaoPartialNote = (stepId, { said = true } = {}) => {
    const step = stepId === undefined ? undefined : rt.qiaoRowById?.(stepId)?.step
    if (step?.row !== 'failed' || step.partial === undefined) return ''
    return partialLine(said ? step.partial : { ...step.partial, said: undefined }, nameOf(step.botId) ?? 'The member')
  }
  rt.qiaoPartialOf = step => (step?.row === 'failed' ? step.partial : undefined)

  // ---------------------------------------------------------------------------
  // The document check on a row (dsh-qiao-doccheck, Bot spec §41.3): a member's turn on a row has
  // the .docx / .pptx it wrote checked as Agent mode's are, fixed once, checked again; what still
  // fails then goes into the row's result, which the lead and the acceptance check read.
  // Not in a wrap-up: it cannot write any more, and its last words are its hand-over.
  rt.qiaoDocCheckRow = (sessionId) => {
    const step = rowAt(sessionId)
    return step !== undefined && step.wrapUp === undefined
  }
  // The three checks of form (a heading on a long text, heading levels, at most 3 fonts) are left out for a row.
  rt.qiaoDocCheckSkip = () => DOC_FORM_CHECKS
  rt.qiaoDocUnresolved = (sessionId, results) => {
    const step = rowAt(sessionId)
    if (step === undefined || !Array.isArray(results) || results.length === 0) return
    step.docCheck = { files: results.slice(0, DOC_FILES).map(entry => ({ file: String(entry.file ?? basename(entry.path ?? '')), issues: (entry.issues ?? []).slice(0, DOC_ISSUES).map(text => cut(flat(text), 160)) })), at: Date.now() }
    save()
  }
  rt.qiaoDocNote = (stepId) => {
    const step = stepId === undefined ? undefined : rt.qiaoRowById?.(stepId)?.step
    return step?.docCheck === undefined ? '' : docLine(step.docCheck)
  }
  function docIntoResult(step) {
    if (step.docCheck === undefined || step.docCheck.told === true) return
    step.docCheck.told = true
    step.result = [String(step.result ?? '').trim(), docLine(step.docCheck)].filter(Boolean).join('\n\n')
    save()
  }

  // ---------------------------------------------------------------------------
  // The wrap-up step at the time limit: its time, its tool calls, reading tools only.
  const timers = new Map()
  rt.qiaoWrapUpStarted = (sessionId, step) => {
    clearTimeout(timers.get(sessionId))
    const timer = setTimeout(() => {
      timers.delete(sessionId)
      void rt.qiaoStopOvertime?.(sessionId, step)?.catch?.(() => {})
    }, WRAP_UP_MS)
    timer.unref?.()
    timers.set(sessionId, timer)
  }
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end' || !timers.has(session?.id)) return
    clearTimeout(timers.get(session.id))
    timers.delete(session.id)
  })
  ctx.effect(() => () => {
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
  }, 'qiao: wrap-ups at the time limit')
  ctx.on('tools/pre-execute', async (exec, next) => {
    const sessionId = exec?.agent?.session?.id ?? exec?.agent?.id
    const step = rowAt(sessionId)
    if (step?.wrapUp === undefined) return next()
    step.wrapUp.tools = (step.wrapUp.tools ?? 0) + 1
    save()
    if (step.wrapUp.tools > WRAP_UP_TOOLS) {
      void rt.qiaoStopOvertime?.(sessionId, step)?.catch?.(() => {})
      return { kind: 'deny', reason: 'Not run: the wrap-up is over and Qiao is ending this turn.' }
    }
    if (!READ_TOOLS.has(String(exec.name ?? ''))) return { kind: 'deny', reason: 'Not run: your time on this part is up. Only reading tools work now; write your hand-over as your reply.' }
    return next()
  })

  // ---------------------------------------------------------------------------
  // The task board: a row that did not get done lists the files it has, servable like a finished
  // task's (qiao/attachments.js mayServe). Pages that know no `partial` leave it out.
  const filesOf = (step) => {
    const sessionId = sessionOf(step)
    return (step.partial?.files ?? []).map(file => ({ path: file.path, name: file.rel ?? basename(file.path), ...(sessionId ? { sessionId } : {}) }))
  }
  const boardView = rt.qiaoBoardView
  if (typeof boardView === 'function') {
    rt.qiaoBoardView = (now) => boardView(now).map((item) => {
      if (!Array.isArray(item.steps)) return item
      const kept = new Map((state.qiaoSteps?.[item.id] ?? []).map(step => [step.id, step]))
      let touched = false
      const steps = item.steps.map((view) => {
        const step = kept.get(view.id)
        if (step?.row !== 'failed' || (step.partial?.files ?? []).length === 0) return view
        touched = true
        return { ...view, partial: { files: filesOf(step) } }
      })
      return touched ? { ...item, steps } : item
    })
  }
  const boardFile = rt.qiaoBoardFile
  rt.qiaoBoardFile = (sessionId, path) => boardFile?.(sessionId, path) === true
    || Object.values(state.qiaoSteps ?? {}).some(steps => (Array.isArray(steps) ? steps : []).some(step => step.row === 'failed' && (step.partial?.files ?? []).some(file => file.path === path) && sessionOf(step) === sessionId))
}

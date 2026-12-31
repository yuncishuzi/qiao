// The steps of a task (Bot spec §38): who was handed which part, in what order, and how
// each part goes.
//
// With many Bots and groups at work the user could not follow a task from the messages
// (feedback, 2026-11-23): who waits for whom, how far it is, which part is stuck. The
// task board (qiao/board.js) lists a row per Bot; here each task also gets its steps, and
// the page draws them as a flow: a node per step, a line from the steps it came after.
//
// Nothing asks a Bot to plan or to report. A step is recorded where the host already
// acts:
//
// - `lead`: the turn in which a Bot took the user's request and handed work on (a root of
//   qiao/flow.js opens), and `round`: each of its later turns for the request, which reads
//   what came back (`reads`) and hands more on or reports. A round that handed work on is
//   drawn as a node of its own (「看了 N 个结果，接着派」, the user and a Fable review,
//   2026-11-25); the rounds after the last of those are the `report` node. Tasks kept
//   from before rounds have one stored `report` step for all the later turns.
// - `work`: each piece of work a Bot hands another for the request (handoffs.js openWork),
//   until its answer goes up (closeWork) or it is withdrawn (dropWork).
// - `group`: a member's turn in a group the task runs in. A turn that follows the same
//   member's last one there, with nobody else at work in between, goes on with that step.
// - `solo`: the one Bot of a task nobody else works on.
//
// `after` names the step a step came out of, so each line on the page is a thing that
// happened: work handed on by the lead comes after the lead's turn that handed it (its
// first step or a round); work a Bot hands on while doing a part comes after that part; a
// member called by another in a group comes after the caller's step. A round comes after
// the results it read; the report after whatever nothing else came after. Until 11-25 work
// came after "what had come back when it was handed out", a guess from timing that the
// page drew as a web of lines nobody could read; that guess is kept only for work handed
// on when no turn of the lead is known (old tasks). Work held with message_bot's `after`
// waits for that work (`waits`) but is not drawn as coming out of it.
//
// Each step keeps when its Session worked on it (`spans`), so the page can ask for one
// step's detail (`task-step`): what it was handed, what the Bot said and which tools it
// called, with the long pauses marked, what it handed back, and where the time went. The
// detail is read from the Session's log when asked for; the board only carries the steps.
//
// Work handed out is a row (Bot spec §39.4, qiao/rows.js): a `work` or `group` step with a
// `row` state the host sets from what it sees. Every way work is handed out opens its row
// through `openRow` (rt.qiaoOpenRow): message_bot, create_bot's task and the helper route,
// message_remote_bot and a member's own message_bot through openWork (handoffs.js), and
// every call in a group that hands a member work (post_to_group, a member's @, the user's
// @) through rt.qiaoGroupCalled, which groups.js calls where it places the call. A question
// (message_bot's ask) is a step, not a row. A member's turn in a group that no call opened a
// row for (plain talk) stays a step as before.
//
// One step can be acted on without touching the rest of the task: `stop-step` withdraws
// it (the Bot that waits for it is told and decides how to go on), `redo-step` hands the
// same part to the same Bot again (the user, 2026-11-23: each Bot's duty is fixed, so
// there is no "give it to someone else").
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { headOf } from '../src/host/text.js'
import { replaceFile } from '../src/host/files.js'
import { foldCalls } from '../src/host/usage.js'
import { TITLE_MAX, titleFrom } from './board.js'
import { DONE_MS } from './flow.js'
import { presentedFiles, publishRoutes } from './attachments.js'
import { zipSync } from './zip.js'
import { endOf, isRowEnd } from './rows.js'
import { batchCalls, callLimitOf, limitOf } from './dispatch.js'
import { WRAP_UP_MS, WRAP_UP_TEXT } from './partial.js'
import { lightOn, rowLimit, rowValue, ruleOn, ruleValue } from './rules.js'

// A pause this long between two things a Bot did is marked in a step's detail.
export const GAP_MS = 2 * 60 * 1000
export const STEP_STOPPED_KIND = 'qiao-step-stopped'
const PART_SHOWN = 80
const ASK_KEPT = 8000
// A row's result: whole enough for the lead to read it from the row (qiao/task-sheet.js gives up to
// 4000 characters of it whole); a longer one is marked clipped.
const RESULT_KEPT = 8000
const keepResult = (step, text) => {
  const whole = String(text ?? '')
  step.result = clip(whole, RESULT_KEPT)
  if (whole.length > RESULT_KEPT) step.resultClipped = true
  else delete step.resultClipped
}
const SAID_SHOWN = 500
const TARGET_SHOWN = 80
const ROWS_MAX = 300
const STEPS_MAX = 80
// Without a page reading the board, steps are capped as they are added: at most this often.
const PRUNE_EVERY_MS = 60_000
const TASKS_MAX = 200
// Steps of finished tasks the task board still lists (7 days) once the live view no longer
// carries them: one file per task here, not in state.json, which every save writes whole
// (user 2026-11-28: 历史任务也能看流程，和任务板一起保留 7 天).
export const SHELF_DIR = 'task-steps'
const SHELF_SWEEP_MS = 60 * 60 * 1000
const DETAIL_TIMEOUT_MS = 15_000
export const TASK_EXPORT_ROUTE = '/api/bot/task-export'
const REVIEWS_KEPT = 30
const TALK_KEPT = 12
const THREAD_KEPT = 25
// Thought through (2026-11-23), so the budget holds the thinking as well as the answer.
const REVIEW_BUDGETS = [16_384, 32_768]
const REVIEW_THINK = 'high'
const PROFILE_TEXT = 1500
const REVIEW_ASK = 600
const REVIEW_RESULT = 400
// 总结优化 (2026-11-23): a finished task read as a whole, for what to change next time.
export const REVIEW_SYSTEM = `You review one finished task done by a team of AI assistants (Bots) in the Qiao app, to find what to change so the next such task goes better. You get the team as it is now (each Bot's role, model and instructions, and the notice of the groups the task ran in), so you can see what they already say and never propose a sentence that is already there; then the task, then each step in order: which Bot (and its duty), what it was asked, how long it took, its tool calls, retries, errors and long pauses, whether the user stepped in, stopped or redid it, and the start of what it handed back.
Answer in Markdown, in the language of the task, with exactly these sections:
## 总结 — two or three sentences: what was asked, how it went, how long it took overall, and the one thing that cost the most time.
## 优化点 — a numbered list. Each point names the step and the Bot, what went wrong or was slow, and the evidence from the record (times, counts, errors). Only points the record shows; no generic advice. If it went well, say so and list nothing.
## 优化方案 — a numbered list. Every change must be one of these, and nothing else (the lead Bot applies them with its team tools; the user applies the last kind):
- 助手说明: a sentence to add to (or remove from) one Bot's instructions — quote it and name the Bot;
- 小巧的派活方式: a sentence for the lead Bot's own instructions about how it splits, orders or hands out work (what to run in parallel, what to hand to whom, what to attach);
- 职责 / 模型 / 思考档: a Bot's role label, its model, or its thinking level, with the value;
- 群公告: a sentence for a group's notice, the rule every member of that group follows;
- 技能: a shared skill or MCP server the team should have, and what it does;
- 增减助手: a Bot to add (its name, role and instructions in a line) or remove;
- 需要你来做: what only the user can do in Qiao — an "always allow" for a kind of approval card, an account or connector to sign in.
Write each as "**类别 · 对象**：改法（对应优化点 N）", for example "**助手说明 · 文文**：加一句「写报告只用交给你的材料，缺数据就问交活的人」（对应优化点 1）". Leave out anything outside these kinds, such as settings of outside services, timeouts or the network; if a 优化点 has no such fix, say so in one line at the end.
Keep it short; no preamble, no closing remarks.`
// 卡在哪 (Bot spec §38, 2026-11-23): a call that runs this long, a pause this long, the
// same call this many times, the same call failing this many times.
export const SLOW_TOOL_MS = 2 * 60 * 1000
export const QUIET_MS = 5 * 60 * 1000
export const REPEAT_CALLS = 4
export const REPEAT_ERRORS = 2
const ERROR_SHOWN = 200
const DUTY_ASK = 600
const DUTY_BUDGETS = [256, 2048]
// A step's short name on its node: what this Bot is responsible for in the task (the
// user, 2026-11-23: the node should say the Bot's part, not the head of the message).
export const DUTY_SYSTEM = `You name the part of a task that one member of a team was handed, for its node in a flow chart. You get the member's name and the message it was handed; a message may hand work to several members, so name only what this member is to do. Answer with at most ${TITLE_MAX} characters, in the language of the request: a short verb and object phrase ("查三家公开定价", "整理功能差异", "写报告初稿"). Name only this member's part, not the whole task; leave out people's names, "@" mentions, "帮我", "请", "please". One line, no quotes, no punctuation at the end, nothing else.`
// The message that opens a turn is logged just before the turn starts: a span reaches
// back this far for it.
const OPENER_MS = 5_000

const flat = text => String(text ?? '').replace(/\s+/g, ' ').trim()
// Cut for the page: a text that was cut ends in "…", so it never reads as whole
// (2026-11-23: long text was cut off without a mark). headOf alone cuts silently.
export const clip = (text, max) => {
  const value = String(text ?? '')
  return value.length <= max ? value : `${headOf(value, max - 1)}…`
}
const textOf = content => (Array.isArray(content) ? content : [])
  .filter(block => block?.type === 'text' && typeof block.text === 'string')
  .map(block => block.text)
  .join('\n')
  .trim()

/** What a tool call acts on, from its arguments: a file, a command, a query, a site. */
export function targetOf(args) {
  let parsed = args
  if (typeof args === 'string') {
    try { parsed = JSON.parse(args || '{}') } catch { parsed = {} }
  }
  const first = keys => keys.map(key => parsed?.[key]).find(value => typeof value === 'string' && value.trim() !== '')?.replace(/\s+/g, ' ').trim()
  const path = first(['file_path', 'path'])
  const url = first(['url'])
  let site
  try { site = url && new URL(url).host } catch { site = undefined }
  const target = path?.split(/[\\/]/).filter(Boolean).at(-1) ?? first(['query', 'pattern', 'command', 'cmd', 'to', 'group', 'description']) ?? site
  return target === undefined ? '' : clip(target, TARGET_SHOWN)
}

/**
 * One member's part of a message that calls several (2026-11-23: 小巧 posted "@若溪 查价格；
 * @阿澈 跑命令" once, and both steps showed the whole post): from "@name" up to the next
 * "@" of another member. A message that does not call it by name is its part whole.
 */
export function partFor(text, name, others = []) {
  const at = name === undefined ? -1 : text.indexOf(`@${name}`)
  if (at === -1) return text
  const next = others.map(other => text.indexOf(`@${other}`, at + name.length + 1)).filter(index => index > at)
  const end = next.length > 0 ? Math.min(...next) : text.length
  return text.slice(at, end).replace(/[\s，,；;、。]+$/, '').trim()
}

/**
 * The newest of `ids`: those none of the others came after. `afterOf` gives the steps a
 * step came after.
 */
export function newestOf(ids, afterOf) {
  const behind = new Set()
  const walk = (id, seen) => {
    for (const before of afterOf(id) ?? []) {
      if (seen.has(before)) continue
      seen.add(before)
      behind.add(before)
      walk(before, seen)
    }
  }
  for (const id of ids) walk(id, new Set([id]))
  return ids.filter(id => !behind.has(id))
}

/**
 * A step's detail from the events of its spans, oldest first: the rows the page lists and
 * where the time went. `running`: the step is at work now, so its last pause or call is
 * still open at `now`.
 */
export function traceOf(events, { running = false, now = Date.now() } = {}) {
  const rows = []
  const calls = new Map()
  let last
  let toolMs = 0
  let quietMs = 0
  let tools = 0
  let retries = 0
  let said = ''
  const pause = (until, open = false) => {
    if (last === undefined || calls.size > 0 || until - last < GAP_MS) return
    quietMs += until - last
    rows.push({ k: 'gap', t: last, ms: until - last, ...(open ? { open: true } : {}) })
  }
  const start = (id, name, args, time) => {
    const row = { k: 'tool', t: time, tool: name, ...(targetOf(args) ? { target: targetOf(args) } : {}) }
    rows.push(row)
    tools += 1
    if (typeof id === 'string') calls.set(id, row)
  }
  const end = (id, time, failed, message) => {
    const row = calls.get(id)
    if (row === undefined) return
    calls.delete(id)
    row.ms = Math.max(0, time - row.t)
    toolMs += row.ms
    if (failed) {
      row.err = true
      // What went wrong, as the tool said it.
      const content = message?.content
      const text = flat(typeof content === 'string' ? content : textOf(content))
      if (text !== '') row.error = clip(text, ERROR_SHOWN)
    }
  }
  for (const event of events) {
    const time = Number.isFinite(event?.time) ? event.time : undefined
    const data = event?.data ?? {}
    if (time === undefined) continue
    switch (event.type) {
      case 'turn/start':
        // The time between two turns is not the Bot's.
        last = time
        continue
      case 'user/message':
        if (data.source?.kind === 'user') {
          const text = flat(textOf(data.content))
          if (text !== '') rows.push({ k: 'user', t: time, text: clip(text, SAID_SHOWN) })
        }
        continue
      case 'assistant/message': {
        pause(time)
        const text = flat(textOf(data.message?.content))
        if (text !== '') {
          rows.push({ k: 'say', t: time, text: clip(text, SAID_SHOWN) })
          said = text
        }
        break
      }
      case 'tool/call':
        pause(time)
        start(data.callId, String(data.name ?? ''), data.arguments, time)
        break
      case 'tool/ptc-dispatch-start':
        start(data.subCallId, String(data.name ?? ''), data.arguments, time)
        break
      case 'tool/ptc-dispatch':
        end(data.subCallId, time, false)
        break
      case 'tool/result':
        end(data.callId, time, data.message?.isError === true, data.message)
        break
      case 'llm/retry-started':
        retries += 1
        continue
      case 'turn/end':
        for (const id of [...calls.keys()]) end(id, time, false)
        last = undefined
        continue
      default:
        continue
    }
    last = time
  }
  if (running) {
    for (const row of calls.values()) {
      row.ms = Math.max(0, now - row.t)
      row.running = true
      toolMs += row.ms
    }
    pause(now, true)
  }
  const usage = foldCalls(events)
  const tokens = usage.rows.reduce((sum, row) => sum + row.input + row.cacheRead + row.cacheWrite + row.output, 0)
  return {
    rows: rows.length > ROWS_MAX ? [{ k: 'cut', n: rows.length - ROWS_MAX }, ...rows.slice(-ROWS_MAX)] : rows,
    said,
    tools,
    retries,
    toolMs,
    quietMs,
    tokens,
    ...(usage.state.model ? { model: usage.state.model } : {}),
  }
}

export function install(rt) {
  const { ctx, state } = rt
  const works = () => (state.works ??= {})
  const store = () => (state.qiaoSteps ??= {})
  const save = () => void rt.save().catch(() => {})
  const nameOf = id => rt.botOf(id)?.name
  const liveSoon = () => rt.qiaoLive?.()
  const isRoot = id => typeof rt.qiaoIsRoot === 'function' && rt.qiaoIsRoot(id)

  const stepsOf = taskId => (store()[taskId] ??= [])
  const find = (taskId, stepId) => (store()[taskId] ?? []).find(step => step.id === stepId)

  // The shelf: steps of finished tasks moved out of state.json (SHELF_DIR). Read only to show
  // them; nothing writes to a shelved step.
  const shelfDir = () => join(rt.home, SHELF_DIR)
  const shelfPath = id => join(shelfDir(), `${encodeURIComponent(id)}.json`)
  // Shelved steps not on disk yet (or whose write failed: kept for this run).
  const shelving = new Map()
  let shelfWrites = Promise.resolve()
  const shelved = (id) => {
    if (shelving.has(id)) return shelving.get(id)
    try {
      const steps = JSON.parse(readFileSync(shelfPath(id), 'utf8'))?.steps
      return Array.isArray(steps) ? steps : undefined
    } catch {
      return undefined
    }
  }
  const shelve = (id, steps) => {
    shelving.set(id, steps)
    shelfWrites = shelfWrites.then(async () => {
      await mkdir(shelfDir(), { recursive: true })
      const temp = `${shelfPath(id)}.${process.pid}.tmp`
      await writeFile(temp, JSON.stringify({ id, steps }))
      await replaceFile(temp, shelfPath(id))
      if (shelving.get(id) === steps) shelving.delete(id)
    }).catch(error => rt.warn('ds-bot: the steps of task %s were not kept: %s', id, error?.message ?? error))
  }
  // Finished tasks the board keeps (BOARD_DONE_MS); board.js installs before this module.
  const doneView = rt.qiaoBoardDoneView
  const doneKept = (now) => new Set((typeof doneView === 'function' ? doneView(now) : []).map(item => item.id))
  // Shelved tasks the board no longer keeps go, at most once an hour.
  let sweptAt = 0
  const sweepShelf = (now = Date.now()) => {
    if (now - sweptAt < SHELF_SWEEP_MS || rt.readOnly?.()) return
    sweptAt = now
    const kept = doneKept(now)
    shelfWrites = shelfWrites.then(async () => {
      const names = await readdir(shelfDir()).catch(() => [])
      for (const name of names) {
        if (!name.endsWith('.json')) continue
        let id
        try {
          id = decodeURIComponent(name.slice(0, -'.json'.length))
        } catch {
          continue
        }
        if (kept.has(id) || shelving.has(id)) continue
        await rm(join(shelfDir(), name), { force: true })
      }
    }).catch(error => rt.warn('ds-bot: old task steps not cleared: %s', error?.message ?? error))
  }
  // A task's steps wherever they are: in state.json while live, else on the shelf.
  const keptOf = taskId => store()[taskId] ?? shelved(taskId) ?? []
  const findKept = (taskId, stepId) => keptOf(taskId).find(step => step.id === stepId)
  // The task a work belongs to: the request at the top of it.
  const topOf = (id) => {
    const seen = new Set()
    let top = id
    while (works()[top]?.parent !== undefined && works()[works()[top].parent] !== undefined && !seen.has(top)) {
      seen.add(top)
      top = works()[top].parent
    }
    return top
  }
  // Where a work step is kept, by its id; works are gone once closed, steps stay.
  const taskOfWork = new Map()
  const workStep = (id) => {
    const taskId = taskOfWork.get(id) ?? Object.keys(store()).find(key => store()[key].some(step => step.id === id && step.kind === 'work'))
    return taskId === undefined ? undefined : { taskId, step: find(taskId, id) }
  }
  // The step each Session works on now, and the span it opened for it.
  /** @type {Map<string, {taskId: string, step: object, span: object}>} */
  const current = new Map()
  // A span still open at load belongs to a run before a restart; no turn is current now, so it
  // ends at the step's last event (else it would count as running forever).
  // Rows at work when Qiao stopped (a turn open, or work left in the background, which the stop
  // ended): once the restart's pick-up is done (resume.js), the ones no turn took up again end
  // 没做成 ('restart') and whoever handed them out hears it (rt.qiaoResumeDone below).
  const cutByRestart = new Set()
  {
    let closed = false
    for (const steps of Object.values(store())) {
      for (const step of Array.isArray(steps) ? steps : []) {
        let open = false
        for (const span of step.spans ?? []) {
          if (span.b !== undefined) continue
          span.b = Math.max(span.a, Number.isFinite(step.lastAt) ? step.lastAt : span.a)
          closed = true
          open = true
        }
        if (typeof step.row === 'string' && !isRowEnd(step.row) && (open || step.row === 'background')) cutByRestart.add(step.id)
      }
    }
    if (closed) save()
  }
  // What a Bot last said for a step; not kept.
  const said = new WeakMap()

  // Steps of tasks the board no longer lists are let go. `listed` is the set of task ids the
  // board lists (undefined: not known, then only the count is capped); `keep` is a task being
  // written to; `grace` spares tasks something happened in lately.
  function dropUnlisted(listed, keep, grace = 0, now = Date.now()) {
    let dropped = false
    let kept
    // A finished task the board still keeps has its steps shelved, not dropped.
    const release = (id) => {
      const steps = store()[id]
      delete store()[id]
      kept ??= doneKept(now)
      if (kept.has(id) && Array.isArray(steps) && steps.length > 0 && !rt.readOnly?.()) shelve(id, steps)
    }
    const lastOf = id => Math.max(0, ...(store()[id] ?? []).map(step => Math.max(step.at ?? 0, step.lastAt ?? 0, step.endedAt ?? 0)))
    // A task with a row the last stop cut off waits for the restart's pick-up (rt.qiaoResumeDone):
    // a group's own task is in memory only, so after a stop (an app restart, a workspace switch)
    // the board no longer lists it, and its rows went before they could end 没做成 and say so in
    // the group (2026-11-30).
    const cut = id => cutByRestart.size > 0 && (store()[id] ?? []).some(step => cutByRestart.has(step.id))
    const spared = id => id === keep || isRoot(id) || rt.qiaoBoardHolds?.(id) === true || (grace > 0 && now - lastOf(id) < grace) || cut(id)
    if (listed !== undefined) {
      for (const id of Object.keys(store())) {
        if (listed.has(id) || spared(id)) continue
        release(id)
        dropped = true
      }
      return dropped
    }
    const ids = Object.keys(store()).sort((a, b) => lastOf(a) - lastOf(b))
    let over = ids.length - TASKS_MAX
    for (const id of ids) {
      if (over <= 0) break
      if (spared(id)) continue
      release(id)
      dropped = true
      over -= 1
    }
    return dropped
  }
  let prunedAt = 0
  // While adding a step only the count is capped (oldest first). The board view's own prune drops
  // what it no longer lists; here the board's notion of time is not ours (tests and replays pass
  // their own clocks), so nothing is dropped by listing.
  const prune = (keep) => {
    const now = Date.now()
    if (now - prunedAt < PRUNE_EVERY_MS && Object.keys(store()).length <= TASKS_MAX) return false
    prunedAt = now
    return dropUnlisted(undefined, keep)
  }

  const add = (taskId, step) => {
    const steps = stepsOf(taskId)
    steps.push(step)
    if (steps.length > STEPS_MAX) steps.splice(1, steps.length - STEPS_MAX)
    prune(taskId)
    save()
    liveSoon()
    return step
  }
  // Each step is named once, when what it was asked is known; a failed call is not made again.
  const named = new WeakSet()
  function nameStep(step) {
    if (step === undefined || step.duty !== undefined || named.has(step) || !step.ask || !['work', 'group', 'solo'].includes(step.kind)) return
    if (typeof rt.botShot !== 'function' || rt.config?.boardTitles === false) return
    const bot = rt.botOf(step.botId)
    if (bot === undefined) return
    named.add(step)
    void rt.botShot(bot, DUTY_SYSTEM, `Member: ${bot.name}\nMessage it was handed:\n${clip(flat(step.ask), DUTY_ASK)}`, { sessionId: sessionOfStep(step) ?? rt.chatOf(bot.id), kind: 'title' }, DUTY_BUDGETS)
      .then((reply) => {
        // Models keep "@名字" in now and then, which the prompt says to leave out.
        const duty = titleFrom(String(reply ?? '').replace(/[@＠]\S+/g, ' ').replace(/[ \t]+/g, ' '))
        if (duty === '' || step.duty !== undefined) return
        step.duty = duty
        save()
        liveSoon()
      })
      .catch(error => rt.warn('ds-bot: no name for step %s: %s', step.id, error?.message ?? error))
  }
  const sessionOfStep = step => (step.roomId !== undefined ? rt.roomOf?.(step.roomId)?.sessions?.[step.botId] : step.botId !== undefined ? rt.chatOf(step.botId) : undefined)

  const end = (step, how, now = Date.now(), reason) => {
    if (step === undefined || step.endedAt !== undefined) return
    // A row ends as a row: handed back, or not done (and why).
    if (isRow(step)) return setRow(step, how === 'done' ? 'returned' : 'failed', { now, ...(how === 'done' ? {} : { reason: reason ?? 'withdrawn' }) })
    step.endedAt = now
    step.end = how
    for (const span of step.spans ?? []) span.b ??= now
    save()
    liveSoon()
  }

  // ---------------------------------------------------------------------------
  // Rows (Bot spec §39.4): the work handed out, each with the state the host sees.

  const isRow = step => typeof step?.row === 'string'
  const rowOpen = step => isRow(step) && !isRowEnd(step.row)
  // A row moves on. An end ends the step as well, the way a page that knows no rows reads
  // it (`end` 'done', or 'stopped' for a row that did not get done); a row that is open
  // again has no end.
  function setRow(step, row, { reason, result, now = Date.now() } = {}) {
    if (!isRow(step)) return
    // Handed back once its time limit was told (Bot spec §39.7): 到点交回.
    if (row === 'returned' && step.limitTold !== undefined) row = 'timeout'
    const before = step.row
    if (before === row && (row !== 'failed' || reason === undefined || step.reason === reason) && result === undefined) return
    step.row = row
    if (row === 'failed') step.reason = reason ?? step.reason ?? 'lost'
    else delete step.reason
    if (result !== undefined) keepResult(step, result)
    if (isRowEnd(row)) {
      // 通过 keeps when it was handed back.
      if (!(row === 'passed' && step.endedAt !== undefined)) step.endedAt = now
      step.end = endOf(row)
      for (const span of step.spans ?? []) span.b ??= now
    } else {
      delete step.endedAt
      delete step.end
    }
    step.rowAt = now
    save()
    liveSoon()
    if (before !== row) rowChanged(step, before)
  }
  // Who hears a row move on: the group's ledger (qiao/group-work.js), the board's group tasks
  // (qiao/board.js), and qiao/rows.js.
  const rowChanged = (step, before) => {
    rt.qiaoGroupRowChanged?.(step, before)
    rt.qiaoRowLine?.(step, before)
    rt.qiaoBoardRowChanged?.(step, before)
    rt.qiaoRowChanged?.(step, before)
  }

  /**
   * Opens a row: the one place work handed out is recorded (§39.5). `by`: the Bot that
   * handed it out, or 'user'; `byRow`: the step it was handed out from, when known;
   * `turnKey`: that Bot's turn (`${sessionId}#${turn}`), so a later call of the same turn
   * knows what it handed out already. `question`: an ask, kept as a step, not a row.
   */
  function openRow({ taskId, kind, id, botId, roomId, by, byRow, from, parent, after = [], ask, question = false, turnKey, spec, now = Date.now() }) {
    const step = {
      id: id ?? `${kind === 'group' ? 'g' : 'w'}-${randomUUID()}`, kind, ...(botId ? { botId } : {}), ...(from ? { from } : {}), ...(roomId ? { roomId } : {}),
      ...(parent !== undefined ? { parent } : {}), after, at: now, spans: [], tools: 0, ...(ask ? { ask } : {}),
    }
    if (!question) {
      Object.assign(step, {
        row: 'queued', by: by ?? 'user', ...(byRow ? { byRow } : {}),
        where: roomId !== undefined ? 'group' : botId === undefined ? 'remote' : 'chat',
        ...(turnKey ? { turnKey } : {}), rowAt: now,
      })
      // A row of a task run by the sheet (Bot spec §39.5): how it counts as done, its limit, the
      // task's goal (qiao/dispatch.js checked what the hand-off said).
      if (sheetFor(taskId)) specRow(step, taskId, spec)
      // Without the sheet (做事方式「快速」) a row has no terms and no minutes, but work a Bot handed
      // out still has its tool calls (qiao/dispatch.js callLimitOf): the lab's long runs were
      // there too (a look-up of 85 model requests where others took 20). What the user hands a
      // Bot directly has none.
      else if (by !== undefined && by !== 'user') step.limitCalls = Number.isFinite(spec?.limitCalls) ? spec.limitCalls : callLimitOf(ask)
    }
    if (kind === 'work') {
      taskOfWork.set(step.id, taskId)
      if (taskOfWork.size > 2000) taskOfWork.delete(taskOfWork.keys().next().value)
    }
    add(taskId, step)
    if (isRow(step)) rowChanged(step, undefined)
    return step
  }
  rt.qiaoOpenRow = openRow
  // Whether a task runs by the sheet: a request made while the switch was on, or (a group's own
  // task, which has no request) the switch now.
  const sheetFor = taskId => (isRoot(taskId) ? works()[taskId]?.sheet === true : rt.qiaoSheetOn?.() === true)
  rt.qiaoSheetFor = sheetFor
  function specRow(step, taskId, spec = {}) {
    step.sheet = true
    if (typeof spec.doneWhen === 'string' && spec.doneWhen !== '') step.doneWhen = spec.doneWhen
    const goal = isRoot(taskId) ? works()[taskId]?.goal : undefined
    if (goal !== undefined) step.goal = goal
    step.limitMin = Number.isFinite(spec.limitMin) ? spec.limitMin : limitOf(undefined, step.ask, step.doneWhen)
    // What the user hands a Bot directly has no number of tool calls, with the sheet or without (§39.16).
    if (step.by !== 'user') step.limitCalls = Number.isFinite(spec.limitCalls) ? spec.limitCalls : callLimitOf(step.ask, step.doneWhen)
    if (spec.parts === true) step.part = true
  }
  // What a group's hand-off said of a member's part, onto its row (post_to_group's parts).
  rt.qiaoRowSpec = (step, spec) => {
    if (!isRow(step) || step.sheet !== true || spec === undefined) return
    if (typeof spec.doneWhen === 'string' && spec.doneWhen !== '') step.doneWhen = spec.doneWhen
    if (Number.isFinite(spec.limitMin)) step.limitMin = spec.limitMin
    else if (step.limitMin === undefined) step.limitMin = limitOf(undefined, step.ask, step.doneWhen)
    if (typeof spec.what === 'string' && spec.what !== '' && !step.ask) step.ask = spec.what
    if (step.by !== 'user') step.limitCalls = callLimitOf(spec.what ?? step.ask, step.doneWhen)
    save()
  }
  // What a row's Bot wrote last in it (in memory), for its lead's turn note (qiao/rows.js).
  rt.qiaoRowSaid = step => said.get(step)
  rt.qiaoSetRow = setRow
  rt.qiaoIsRow = isRow

  // The rows of a task; the open row of a member in a group (the newest, of any task); the
  // rows opened in some groups since a time (qiao/group-work.js); a row by its id.
  const rowsOf = taskId => (store()[taskId] ?? []).filter(isRow)
  rt.qiaoRowsOf = rowsOf
  // A row queued behind another (Bot spec §39.5: one row at a time in a Session) waits while
  // that one is open.
  // A part posted with an `after` that names an earlier row still open waits for that row too
  // (`waitsFor`, qiao/dispatch.js).
  const rowWaits = step => rowOpen(step) && step.row === 'queued' && ((typeof step.queuedBehind === 'string' && rowOpen(rt.qiaoRowById(step.queuedBehind)?.step))
    || (Array.isArray(step.waitsFor) && step.waitsFor.some(id => rowOpen(rt.qiaoRowById(id)?.step))))
  rt.qiaoRowWaits = rowWaits
  // The open row of a member in a group its turn works on: the newest that does not wait.
  // `taskId`: the newest open one of that task, waiting or not.
  function openRowOf(roomId, botId, taskId) {
    let found
    for (const [id, steps] of Object.entries(store())) {
      if (taskId !== undefined && id !== taskId) continue
      for (const step of Array.isArray(steps) ? steps : []) {
        if (step.kind !== 'group' || step.roomId !== roomId || step.botId !== botId || !rowOpen(step)) continue
        if (taskId === undefined && rowWaits(step)) continue
        if (found === undefined || step.at > found.step.at) found = { taskId: id, step }
      }
    }
    return found
  }
  rt.qiaoOpenRowOf = openRowOf
  // The row a Session is at for another task than `taskId` (not one that waits itself): what a
  // row of `taskId` queues behind there. In a group: (roomId, botId); in a Bot's own chat: botId.
  rt.qiaoBlockerOf = ({ roomId, botId, taskId }) => {
    let found
    for (const [id, steps] of Object.entries(store())) {
      if (id === taskId) continue
      for (const step of Array.isArray(steps) ? steps : []) {
        if (!rowOpen(step) || rowWaits(step) || step.botId !== botId) continue
        if (roomId !== undefined ? step.kind !== 'group' || step.roomId !== roomId : step.kind !== 'work' || step.where !== 'chat') continue
        if (found === undefined || step.at < found.step.at) found = { taskId: id, step }
      }
    }
    return found
  }
  rt.qiaoRowsIn = (roomIds, since = 0) => Object.entries(store()).flatMap(([taskId, steps]) => (Array.isArray(steps) ? steps : [])
    .filter(step => isRow(step) && step.kind === 'group' && roomIds.includes(step.roomId) && step.at >= since)
    .map(step => ({ taskId, step })))
  // The open rows a turn of a Bot handed out in groups (`${sessionId}#${turn}`), so the same
  // turn does not send the same members the same work in their own chats too (tools.js).
  rt.qiaoRowsOfTurn = turnKey => Object.values(store()).flat().filter(step => step.kind === 'group' && step.turnKey === turnKey && rowOpen(step))
  rt.qiaoRowById = (stepId) => {
    for (const [taskId, steps] of Object.entries(store())) {
      const step = (Array.isArray(steps) ? steps : []).find(other => other.id === stepId && isRow(other))
      if (step !== undefined) return { taskId, step }
    }
    return undefined
  }
  // The steps of the task that are over and that no other step came after yet.
  const backFor = (taskId, except) => {
    const steps = stepsOf(taskId).filter(step => step.kind !== 'lead' && step.kind !== 'report' && step.id !== except)
    const over = steps.filter(step => step.endedAt !== undefined && step.end === 'done').map(step => step.id)
    return newestOf(over, id => find(taskId, id)?.after)
  }

  // What came back to the lead and no earlier round has read: the parts it handed on itself
  // (work a Bot handed on inside its own part comes back to that Bot), done, oldest first.
  const unread = (taskId) => {
    const steps = stepsOf(taskId)
    const read = new Set(steps.filter(step => step.kind === 'round').flatMap(step => step.reads ?? []))
    return steps.filter(step => step.kind === 'work' && step.parent === undefined && step.end === 'done' && !read.has(step.id)).sort((a, b) => a.endedAt - b.endedAt).map(step => step.id)
  }

  // ---------------------------------------------------------------------------
  // Work handed on for a request.

  const openWork = rt.openWork
  rt.openWork = (id, options) => {
    openWork(id, options)
    const parent = works()[id]?.parent
    // The task: the request above it; else the task of the work it was handed out from (a
    // member's own message_bot), or of the turn that handed it out (`via`, the sender's
    // Session: a seat in a group whose work is a task of its own).
    let taskId = topOf(id)
    const via = options?.via === undefined ? undefined : current.get(options.via)
    if (taskId === id || !isRoot(taskId)) taskId = (parent !== undefined ? workStep(parent)?.taskId : undefined) ?? via?.taskId
    if (taskId === undefined) return
    // Handed on by a Bot doing a part itself: it comes after that part; by the lead, after
    // the lead's turn that hands it on.
    const lead = [...current.values()].find(at => at.taskId === taskId && (at.step.kind === 'lead' || at.step.kind === 'round'))
    const above = parent !== undefined && parent !== taskId && workStep(parent)?.step !== undefined ? parent : undefined
    const after = above !== undefined ? [above] : via !== undefined && via.taskId === taskId && !['lead', 'round', 'report'].includes(via.step.kind) ? [via.step.id] : lead !== undefined ? [lead.step.id] : backFor(taskId, id)
    const turn = options?.via === undefined ? undefined : rt.live?.get(options.via)?.turn
    // Work handed to a group as a whole (a member's post with report_back) is its members' rows.
    const question = options?.ask === true || (options?.room !== undefined && options?.to === undefined)
    openRow({
      taskId, kind: 'work', id, botId: options?.to, from: options?.from, roomId: options?.room, ...(parent !== undefined && parent !== taskId ? { parent } : {}), after, question,
      by: options?.from, byRow: via !== undefined && via.taskId === taskId ? via.step.id : lead?.step.id, ...(turn !== undefined ? { turnKey: `${options.via}#${turn}` } : {}),
      ...(options?.spec !== undefined ? { spec: options.spec } : {}),
    })
  }

  // What it was handed, as it was sent.
  const deliver = rt.deliver
  if (typeof deliver === 'function') {
    rt.deliver = async (message) => {
      const found = message?.role === 'request' && typeof message.exchangeId === 'string' ? workStep(message.exchangeId) : undefined
      if (found?.step !== undefined && (found.step.ask === undefined || message.merged === true)) {
        const first = found.step.ask === undefined
        found.step.ask = clip(String(message.text ?? ''), ASK_KEPT)
        // Without the sheet the row's tool calls go by what it was handed, known only now; a line
        // added to it later (merged) does not change them.
        if (first && found.step.sheet !== true && found.step.limitCalls !== undefined) found.step.limitCalls = callLimitOf(found.step.ask)
        if (Array.isArray(message.files) && message.files.length > 0) found.step.files = message.files
        // Work not of this Bot's kind (§15): counted, and offered to a Bot of that kind after a few times (qiao/lead.js).
        if (first) rt.qiaoOffRoleWork?.({ ...found.step, taskId: found.taskId })
        if (message.merged === true) delete found.step.duty
        save()
        nameStep(found.step)
      }
      return deliver(message)
    }
  }

  // What a post handed to a group as a whole said (post_to_group with report_back): no Bot's
  // message carries it (deliver above), so the post does.
  const postToRoom = rt.postToRoom
  if (typeof postToRoom === 'function') {
    rt.postToRoom = (room, sender, text, options, ...rest) => {
      const found = typeof options?.sub === 'string' ? workStep(options.sub) : undefined
      if (found?.step !== undefined && found.step.ask === undefined && typeof text === 'string' && text !== '') {
        found.step.ask = clip(text, ASK_KEPT)
        save()
      }
      return postToRoom(room, sender, text, options, ...rest)
    }
  }

  // An answer goes up: the row is handed back, unless what ended it was a stop, a withdrawal or
  // a restart the host already knows of (the answer then only says it was stopped).
  const closeWork = rt.closeWork
  rt.closeWork = (id, name, text) => {
    const found = workStep(id)
    const parent = closeWork(id, name, text)
    if (found?.step !== undefined && found.step.endedAt === undefined) {
      keepResult(found.step, text)
      const failed = takePending(found.step.id)
      if (failed !== undefined) end(found.step, 'stopped', Date.now(), failed)
      else end(found.step, 'done')
    }
    return parent
  }
  const dropWork = rt.dropWork
  rt.dropWork = (id) => {
    const found = works()[id] === undefined ? undefined : workStep(id)
    dropWork(id)
    if (found?.step !== undefined) end(found.step, 'stopped', Date.now(), takePending(found.step.id) ?? 'withdrawn')
  }

  // The request opens: the turn that hands work on is the lead's step.
  const rootWork = rt.qiaoRootWork
  if (typeof rootWork === 'function') {
    rt.qiaoRootWork = (exec) => {
      const id = rootWork(exec)
      if (id === undefined || find(id, 'lead') !== undefined) return id
      const root = works()[id]
      const sessionId = exec?.agent?.id ?? root?.session
      const now = Date.now()
      // The turn was a task of its own until now (a Bot working alone): its span goes on here.
      const before = current.get(sessionId)
      const since = before?.span?.a ?? rt.live?.get(sessionId)?.since ?? now
      const span = { s: sessionId, a: since }
      const step = add(id, { id: 'lead', kind: 'lead', botId: root?.to, after: [], at: root?.at ?? now, startedAt: since, spans: [span], tools: before?.step?.kind === 'solo' ? before.step.tools ?? 0 : 0, lastAt: now })
      if (before?.step?.kind === 'solo') delete store()[before.taskId]
      current.set(sessionId, { taskId: id, step, span })
      return id
    }
  }

  // ---------------------------------------------------------------------------
  // Which step a Session's turn works on.

  // The task a group's work belongs to: a request that posted there, or the group's own.
  const roomTask = (roomId) => {
    for (const [id, work] of Object.entries(works())) {
      if (work.root === true && (work.groups ?? []).some(group => group.roomId === roomId)) return id
    }
    return rt.qiaoBoardGroupOf?.(roomId)
  }

  // Each seat's last turn, a while after it ended (callerAt).
  const LAST_TURN_MS = 60_000
  const lastTurn = new Map()
  // Where a Bot that calls a member in a group is at work now: the Session named, its seat
  // there, its own chat, or a seat in another group, with a turn running and a step of a task.
  // A turn's last words call members once the turn is over (groups.js posts the reply then):
  // its seat's step of the turn that just ended stands in.
  const callerAt = (botId, roomId, via) => {
    const seat = rt.roomOf?.(roomId)?.sessions?.[botId]
    const sessions = [via, seat, rt.chatOf?.(botId), ...(rt.groupSessionsOf?.(botId) ?? [])].filter(Boolean)
    for (const sessionId of new Set(sessions)) {
      const at = current.get(sessionId)
      const turn = rt.live?.get(sessionId)?.turn
      if (at !== undefined && turn !== undefined) return { ...at, sessionId, turnKey: `${sessionId}#${turn}` }
    }
    // The seat's turn is ending (turns.js has let go of it, this module not yet).
    if (seat !== undefined && current.has(seat)) return { ...current.get(seat), sessionId: seat }
    const last = seat === undefined ? undefined : lastTurn.get(seat)
    if (last !== undefined && Date.now() - last.endedAt <= LAST_TURN_MS) return last
    return undefined
  }
  // The step a seat's turn in a group works on now, or the one of its turn that just ended (its
  // reply goes into the group then): for whom a line it writes there is (qiao/group-process.js).
  // What the user said in the task a Session works on now (Bot spec §39.16, dsh-qiao-guard asks
  // before a Bot releases or pushes): the request's words, every later message of the user's in
  // it, and the call itself when the user made it in a group.
  rt.qiaoTaskAsks = (sessionId) => {
    const at = current.get(sessionId)
    const info = rt.live?.get(sessionId)?.info
    const ids = [at?.taskId, info?.work === undefined ? undefined : topOf(info.work), info?.work]
    const texts = []
    for (const id of ids) {
      const root = id === undefined ? undefined : works()[isRoot(id) ? id : topOf(id)] ?? works()[id]
      if (root === undefined) continue
      // Only the user's own (review M2): a colleague's line in a shared group is kept with their name.
      for (const ask of root.asks ?? []) if (ask?.who === 'user') texts.push(ask.text)
      texts.push(root.ask)
      for (const ask of root.prior?.asks ?? []) if (ask?.who === 'user') texts.push(ask.text)
    }
    // The call the user made in a group (`from` is the Bot that called, when one did).
    if (at?.step?.by === 'user' && at.step.kind === 'group' && (at.step.from === undefined || at.step.from === 'user')) texts.push(at.step.ask)
    return [...new Set(texts.filter(text => typeof text === 'string' && text.trim() !== ''))]
  }
  // When each of those words was said, where the task kept it (qiao/outward.js reads them in order): text → time.
  rt.qiaoTaskAskTimes = (sessionId) => {
    const at = current.get(sessionId)
    const info = rt.live?.get(sessionId)?.info
    const times = new Map()
    for (const id of [at?.taskId, info?.work === undefined ? undefined : topOf(info.work), info?.work]) {
      const root = id === undefined ? undefined : works()[isRoot(id) ? id : topOf(id)] ?? works()[id]
      for (const ask of [...(root?.asks ?? []), ...(root?.prior?.asks ?? [])]) if (ask?.who === 'user' && typeof ask.text === 'string' && Number.isFinite(ask.at) && !times.has(ask.text)) times.set(ask.text, ask.at)
    }
    return times
  }
  // The task a Session works on now, as a key (qiao/user-changes.js: a yes holds for that task).
  rt.qiaoTaskKey = (sessionId) => {
    const at = current.get(sessionId)
    const work = rt.live?.get(sessionId)?.info?.work
    return at?.taskId ?? (work === undefined ? undefined : topOf(work))
  }
  rt.qiaoSeatStep = (sessionId) => {
    if (sessionId === undefined) return undefined
    const at = current.get(sessionId)
    if (at !== undefined) return { taskId: at.taskId, step: at.step }
    const last = lastTurn.get(sessionId)
    return last !== undefined && Date.now() - last.endedAt <= LAST_TURN_MS ? { taskId: last.taskId, step: last.step } : undefined
  }

  /**
   * A call in a group that hands a member work (§39.5): a post that names it, a member's
   * @, the user's @. groups.js calls this where it places the call; post_to_group calls it
   * too once the post is out, so a later hand-off of the same turn finds the row. `by`: the
   * Bot that called, or `user`. `via`: the caller's Session, when known. A call back to the
   * Bot that handed the caller its work, or to a Main Bot, hands nothing out: that Bot
   * reads a result or runs the task. A member that already has a row open there for the
   * task keeps it: the call reaches the turn it works in. Returns the row, if any.
   */
  // `card`: the call is a card's answer the user's post carries (src/host/channel.js): the row opens,
  // with no ask of the user's.
  rt.qiaoGroupCalled = (room, botId, { by, user = false, via, spec, dispatch = false, card = false } = {}) => {
    const row = groupCalled(room, botId, { by, user, via, dispatch: dispatch || spec !== undefined, card })
    if (spec !== undefined && row !== undefined) rt.qiaoRowSpec(row, spec)
    return row
  }
  // The parts a post hands out (post_to_group, before it posts): the call that places each opens
  // its row, a new one behind the member's open row of the same task (a different part of it),
  // and the post's own call of the same member after that finds the same row. Kept a minute.
  const PART_MS = 60_000
  const parts = new Map()
  rt.qiaoPartsPosting = (roomId, by, botIds, waits = {}) => {
    const until = Date.now() + PART_MS
    for (const botId of botIds) parts.set(`${roomId}|${botId}`, { by, until, ...(Array.isArray(waits[botId]) && waits[botId].length > 0 ? { waits: waits[botId] } : {}) })
    for (const [key, entry] of parts) if (entry.until < Date.now()) parts.delete(key)
  }
  // Calls in a member's words from member to member, one after another (Bot spec §39.7): the
  // third in a row goes to the task's lead instead of starting. A hand-off a Bot made with its
  // tools (post_to_group, its steps and parts) is declared, and adds none. Two in a row go
  // (H-call-depth in qiao/rules.js).
  function groupCalled(room, botId, { by, user = false, via, dispatch = false, card = false } = {}) {
    const askOf = () => (card ? undefined : callOf(room, botId, by))
    if (room === undefined || rt.botOf(botId) === undefined || by === botId || (by === undefined && !user)) return undefined
    if (rt.isMain?.(botId)) return undefined
    const caller = by === undefined ? undefined : callerAt(by, room.id, via)
    if (isRow(caller?.step) && caller.step.by === botId) return undefined
    const taskId = caller?.taskId ?? roomTask(room.id) ?? rt.qiaoBoardGroupTask?.(room.id)
    if (taskId === undefined) return undefined
    const adHoc = !user && !dispatch && by !== undefined && !rt.isMain?.(by)
    const depth = (adHoc && isRow(caller?.step) && caller.taskId === taskId ? caller.step.depth ?? 0 : 0) + (adHoc ? 1 : 0)
    const sheet = sheetFor(taskId)
    // A part of a post (above): the row its first call opened.
    const partKey = `${room.id}|${botId}`
    const part = dispatch && sheet ? parts.get(partKey) : undefined
    if (part !== undefined && (part.until < Date.now() || part.by !== by)) parts.delete(partKey)
    const posted = part !== undefined && part.by === by && part.until >= Date.now() ? part : undefined
    if (posted?.row !== undefined && rowOpen(posted.row)) return posted.row
    const open = openRowOf(room.id, botId, taskId)
    // The user's "@" into a row at work starts its limit's clock again (Bot spec §39.7).
    if (user && open !== undefined && open.step.row !== 'queued') restartClock(open.step)
    // One row at a time in a Session (Bot spec §39.5): a different part of the same task queues
    // behind the member's open one; a row of another task behind the one it is at there. Only
    // work handed out with a tool queues: the same task's words, a question, a member's or the
    // user's "@" reach the turn that runs.
    const behind = !sheet || !dispatch ? undefined : posted !== undefined && open !== undefined ? open.step : open === undefined ? rt.qiaoBlockerOf({ roomId: room.id, botId, taskId })?.step : undefined
    if (open !== undefined && behind === undefined) {
      if (open.step.turnKey === undefined && caller?.turnKey !== undefined) open.step.turnKey = caller.turnKey
      if (!open.step.ask) {
        const ask = askOf()
        if (ask) open.step.ask = ask
      }
      return open.step
    }
    // Not started: the lead decides (qiao/task-sheet.js tells it). One already at work on the task
    // there reads the call in its turn, above.
    if (depth > ruleValue(state, 'H-call-depth') && sheetFor(taskId)) return { held: true, taskId, depth, ...(by !== undefined ? { by } : {}) }
    const byRow = caller?.taskId === taskId ? caller.step.id : undefined
    const fromPart = byRow !== undefined && !['lead', 'round', 'report'].includes(caller.step.kind)
    const row = openRow({
      taskId, kind: 'group', botId, roomId: room.id, by: by ?? 'user', ...(byRow ? { byRow } : {}), from: by,
      after: fromPart ? [byRow] : [], ask: askOf(), ...(caller?.turnKey ? { turnKey: caller.turnKey } : {}),
    })
    if (depth > 0) row.depth = depth
    if (behind !== undefined) row.queuedBehind = behind.id
    // Its `after` names an earlier row of the task still open: it queues until that one ends.
    const waits = (posted?.waits ?? []).filter(id => rowOpen(rt.qiaoRowById(id)?.step))
    if (waits.length > 0) row.waitsFor = waits
    if (posted !== undefined) posted.row = row
    // Where the group's log stood: what the user says there later is news (qiao/rows.js).
    row.seq = room.seq ?? 0
    return row
  }

  function groupStep(taskId, seat, info, sessionId, now) {
    const mine = current.get(sessionId)
    if (mine?.taskId === taskId && mine.step.kind === 'group') return mine.step
    const steps = stepsOf(taskId)
    const inRoom = steps.filter(step => step.kind === 'group' && step.roomId === seat.roomId)
    const lastHere = inRoom.at(-1)
    // Its own last step there, with nobody else at work since: the same step goes on. A row
    // that ended is not taken up again by a turn no call opened (plain talk after it).
    if (lastHere !== undefined && lastHere.botId === seat.botId && lastHere.end !== 'stopped' && !isRow(lastHere)) {
      delete lastHere.endedAt
      delete lastHere.end
      return lastHere
    }
    const by = info?.askedBy !== undefined && info.askedBy !== seat.botId ? info.askedBy : undefined
    const caller = by !== undefined ? steps.filter(step => step.botId === by && (step.roomId === seat.roomId || step.kind === 'lead')).at(-1) : undefined
    const ask = callOf(rt.roomOf?.(seat.roomId), seat.botId, by)
    // Named once its task is on the board (the view below), not for every turn in a group:
    // most never show, and each name is a model call (dsh-compat caught it, 2026-11-23).
    return add(taskId, { id: `g-${randomUUID()}`, kind: 'group', botId: seat.botId, roomId: seat.roomId, after: caller !== undefined && caller.kind !== 'lead' ? [caller.id] : [], at: now, spans: [], tools: 0, ...(by ? { from: by } : {}), ...(ask ? { ask } : {}) })
  }

  // What a member in a group was asked: the line in the group that called it, by whoever
  // called it (the user when no Bot did). Not what its Session was handed: that is the
  // host's whole brief of the group (members, notice, the round so far), which the user
  // read as the Bot's task on 2026-11-23.
  rt.qiaoCallText = (room, botId, by) => callOf(room, botId, by)
  function callOf(room, botId, by) {
    const name = nameOf(botId)
    const lines = (room?.log ?? []).filter(line => line.kind === undefined && line.botId !== botId && flat(line.text) !== '')
    const fromCaller = lines.filter(line => (by !== undefined ? line.botId === by : line.botId === undefined))
    const calls = line => name !== undefined && String(line.text).includes(`@${name}`)
    const line = fromCaller.findLast(calls) ?? lines.findLast(calls) ?? fromCaller.at(-1)
    // A card's answer (`card`, src/host/channel.js) is a yes or a no, never the ask of a row; the call
    // it makes has none, and no older line stands in for it (§39.16).
    if (line === undefined || line.card === true) return undefined
    const others = (room?.members ?? []).filter(id => id !== botId).map(nameOf).filter(Boolean)
    return clip(partFor(String(line.text).trim(), name, others), ASK_KEPT)
  }

  function stepFor(sessionId, now) {
    const entry = rt.live?.get(sessionId)
    const workId = rt.workOf?.(entry?.info)
    if (workId !== undefined) {
      const found = workStep(workId)
      if (found?.step !== undefined) return found
      if (isRoot(workId)) {
        // The same turn goes on with its step (a message steered in, the first turn after
        // the request opened in it).
        const mine = current.get(sessionId)
        if (mine?.taskId === workId && ['lead', 'round', 'report'].includes(mine.step.kind)) return mine
        // A task kept from before rounds goes on with its one report step.
        const old = stepsOf(workId).find(other => other.kind === 'report')
        if (old !== undefined) return { taskId: workId, step: old }
        return { taskId: workId, step: add(workId, { id: `r-${randomUUID()}`, kind: 'round', botId: works()[workId].to, after: [], reads: unread(workId), at: now, spans: [], tools: 0 }) }
      }
    }
    if (rt.chatOwners?.has(sessionId)) {
      const solo = rt.qiaoBoardSoloOf?.(sessionId)
      if (solo === undefined) return undefined
      if (solo.root !== undefined) {
        const lead = find(solo.root, 'lead')
        return lead === undefined ? undefined : { taskId: solo.root, step: lead }
      }
      // Named once it shows on the board, like a group's steps: a chat answered at once never is.
      const step = find(solo.id, 'solo') ?? add(solo.id, { id: 'solo', kind: 'solo', botId: solo.botId, after: [], at: solo.at, spans: [], tools: 0, ...(solo.ask ? { ask: solo.ask } : {}) })
      return { taskId: solo.id, step }
    }
    const seat = rt.groupOwners?.get(sessionId)
    // A turn in a group is opened by a call; until that is read, what it works on is not known.
    if (seat === undefined || entry?.info === undefined) return undefined
    // The row a call opened for it there: its turn works on that.
    const open = openRowOf(seat.roomId, seat.botId)
    if (open !== undefined) {
      // A row opened with the post, before the group logged it: what it was asked is there now.
      if (!open.step.ask) {
        const ask = callOf(rt.roomOf?.(seat.roomId), seat.botId, open.step.from)
        if (ask) open.step.ask = ask
      }
      return open
    }
    const taskId = roomTask(seat.roomId)
    return taskId === undefined ? undefined : { taskId, step: groupStep(taskId, seat, entry?.info, sessionId, now) }
  }

  // A turn of a Bot's own chat that the task sheet put on an open request (qiao/flow.js
  // qiaoPickTask, Bot spec §39.5 `task`): a round of that request from now on, so what it hands
  // out are that request's rows.
  rt.qiaoTurnOnTask = (sessionId, taskId, now = Date.now()) => {
    if (!isRoot(taskId) || current.get(sessionId)?.taskId === taskId) return
    const step = add(taskId, { id: `r-${randomUUID()}`, kind: 'round', botId: works()[taskId].to, after: [], reads: unread(taskId), at: now, spans: [], tools: 0 })
    turnTo(sessionId, { taskId, step }, now)
  }
  const folderOf = (sessionId) => {
    try {
      const folder = rt.sessionFolder?.(ctx.sessions?.get?.(sessionId) ?? { id: sessionId })
      return typeof folder === 'string' && folder !== '' ? folder : undefined
    } catch {
      return undefined
    }
  }
  // The Session works on `found` from now on: the span of what it did before closes.
  function turnTo(sessionId, found, now) {
    const before = current.get(sessionId)
    if (before !== undefined && before.step === found?.step) return before
    if (before !== undefined) before.span.b ??= now
    if (found === undefined) {
      current.delete(sessionId)
      return undefined
    }
    // A Bot's own step that goes on with another turn is not over.
    if (!isRow(found.step) && found.step.kind !== 'work' && found.step.endedAt !== undefined && found.step.end !== 'stopped') {
      delete found.step.endedAt
      delete found.step.end
    }
    // `c`: the folder the Session works in now, which the acceptance check looks in afterwards
    // (qiao/acceptance.js qiaoAcceptFolders): the Session may have moved on by then.
    const cwd = folderOf(sessionId)
    const span = { s: sessionId, a: now, ...(cwd !== undefined ? { c: cwd } : {}) }
    found.step.spans = [...(found.step.spans ?? []), span]
    found.step.startedAt ??= now
    found.step.lastAt = now
    // A row its Bot takes up is at work: queued until now, or back from the background or
    // from the user's answer, or picked up again after a restart.
    cutByRestart.delete(found.step.id)
    if (rowOpen(found.step) && found.step.row !== 'working') setRow(found.step, 'working', { now })
    const next = { ...found, span }
    current.set(sessionId, next)
    save()
    liveSoon()
    return next
  }

  // Why rows that are being stopped end 没做成 (§39.4): the user's stop ('stopped'), a Bot's
  // stop_bot, stop_group or drop_queued ('withdrawn'), a restart the work could not go on
  // after ('restart'), a hand-off that failed ('error'). Marked before the stop lands; the
  // row ends with it when its turn ends or its answer goes up. The first mark holds: a Bot's
  // stop_bot goes through the same stop of a Session as the user's.
  const PENDING_MS = 2 * 60 * 1000
  const pending = new Map()
  const markPending = (step, reason) => {
    const known = pending.get(step.id)
    // The host's own 'overtime' of a row in its wrap-up (§41.1) gives way to a stop that comes
    // meanwhile: the user's stop is the user's (§39.10, nobody is woken), a Bot's a withdrawal.
    if (known !== undefined && known.until > Date.now() && !(known.reason === 'overtime' && reason !== 'overtime' && step.wrapUp !== undefined)) return
    pending.set(step.id, { reason, until: Date.now() + PENDING_MS })
    if (pending.size > 500) pending.delete(pending.keys().next().value)
  }
  const takePending = (stepId) => {
    const known = pending.get(stepId)
    pending.delete(stepId)
    return known !== undefined && known.until > Date.now() ? known.reason : undefined
  }
  // Also a work step that is no row (an ask, work handed to a group as a whole): its answer then
  // ends it stopped, not done.
  rt.qiaoRowFailing = (stepId, reason) => {
    const found = rt.qiaoRowById(stepId) ?? workStep(stepId)
    if (found?.step !== undefined) markPending(found.step, reason)
  }
  // The open rows a stop reaches: a member's (anywhere, or in one group), a group's, a task's,
  // or every one; with `running` false (drop_queued) only those not at work right now.
  const live = step => {
    const sessionId = sessionOfStep(step)
    return sessionId !== undefined && (rt.live?.get(sessionId)?.turn !== undefined || rt.qiaoHasJobs?.(sessionId) === true)
  }
  const reached = ({ botId, roomId, taskId, all = false }) => Object.entries(store()).flatMap(([id, steps]) => (Array.isArray(steps) ? steps : [])
    .filter(step => rowOpen(step) && (all || ((botId === undefined || step.botId === botId) && (roomId === undefined || step.roomId === roomId) && (taskId === undefined || id === taskId))))
    .map(step => ({ taskId: id, step })))
  /**
   * Before a stop: the rows it reaches end 没做成 with `reason` once their turn ends. After it
   * (`after: true`): those with no turn left (a call withdrawn before it started, work left in
   * the background) end now; work in a Bot's own chat ends when its answer goes up, and one
   * still waiting in its inbox goes on.
   */
  function rowsStopped(match, { reason = 'stopped', running = true, after = false } = {}) {
    for (const { step } of reached(match)) {
      if (!running && live(step)) continue
      if (!after) {
        markPending(step, reason)
        continue
      }
      if (rt.live?.get(sessionOfStep(step))?.turn !== undefined) continue
      if (step.kind === 'work' && works()[step.id] !== undefined) continue
      setRow(step, 'failed', { reason: takePending(step.id) ?? reason })
    }
  }
  rt.qiaoRowsStopped = rowsStopped

  // Restart (Bot spec §39.7): resume.js has picked up what it could. A row cut off by the restart
  // that no turn took up again, and that nothing waits to give it (a resumed message in its
  // inbox), ends 没做成 (重启打断); its work in a Bot's own chat answers whoever waits for it, and
  // a member's part in a group moves its group's work on (qiao/group-work.js tells the lead).
  rt.qiaoResumeDone = () => {
    for (const stepId of [...cutByRestart]) {
      cutByRestart.delete(stepId)
      const found = rt.qiaoRowById(stepId)
      if (found === undefined || !rowOpen(found.step)) continue
      const { step } = found
      const sessionId = sessionOfStep(step)
      if (sessionId !== undefined && (rt.live?.get(sessionId)?.turn !== undefined || (rt.unreadOf?.(sessionId) ?? []).length > 0 || rt.qiaoSwitching?.(sessionId) === true || rt.qiaoHasJobs?.(sessionId) === true)) continue
      if (step.row === 'waiting-user' && state.questions?.[sessionId] !== undefined) continue
      setRow(step, 'failed', { reason: 'restart' })
      rt.qiaoSettleFailedWork?.(step, 'was cut off when Qiao restarted and could not pick it up again')
    }
  }
  // A member's turn in a group cut off by a restart a second time stays stopped (resume.js).
  rt.qiaoSeatCut = (sessionId) => {
    for (const step of Object.values(store()).flat()) {
      if (rowOpen(step) && step.kind === 'group' && sessionOfStep(step) === sessionId) {
        cutByRestart.delete(step.id)
        setRow(step, 'failed', { reason: 'restart' })
      }
    }
  }
  // A call in a group that could not start its turn (groups.js): its row did not get done.
  rt.qiaoGroupCallFailed = (roomId, botId, reason) => {
    rowsStopped({ roomId, botId }, { reason })
    rowsStopped({ roomId, botId }, { reason, after: true })
  }

  // The user's stops (Bot spec §34.5 and the group's details), around the host's own.
  const userStop = (name, matchOf) => {
    const original = rt[name]
    if (typeof original !== 'function') return
    rt[name] = async (...args) => {
      const match = matchOf(...args)
      rowsStopped(match)
      try {
        return await original(...args)
      } finally {
        rowsStopped(match, { after: true })
      }
    }
  }
  userStop('stopMemberWork', (roomId, botId) => ({ roomId, botId }))
  userStop('stopRoomWork', roomId => ({ roomId }))
  userStop('qiaoStopTask', taskId => ({ taskId }))
  userStop('qiaoStopAll', () => ({ all: true }))
  // A Session stopped as a whole: the rows it works on.
  const stopSession = rt.qiaoStopSession
  if (typeof stopSession === 'function') {
    rt.qiaoStopSession = async (sessionId, ...rest) => {
      for (const step of Object.values(store()).flat()) if (rowOpen(step) && sessionOfStep(step) === sessionId) markPending(step, 'stopped')
      return stopSession(sessionId, ...rest)
    }
  }

  // An approval card holds a row's turn: the row waits for the user until it is answered.
  const noteApproval = rt.noteApproval
  rt.noteApproval = (sessionId, approval) => {
    noteApproval?.(sessionId, approval)
    const at = current.get(sessionId)
    if (!rowOpen(at?.step)) return
    // The limit's clock (Bot spec §39.7) does not count the wait for the user.
    if (approval !== undefined) {
      at.step.waitFrom ??= Date.now()
      setRow(at.step, 'waiting-user')
    } else if (at.step.row === 'waiting-user') {
      if (at.step.waitFrom !== undefined) at.step.waitMs = (at.step.waitMs ?? 0) + Math.max(0, Date.now() - at.step.waitFrom)
      delete at.step.waitFrom
      setRow(at.step, 'working')
    }
  }

  // ---------------------------------------------------------------------------
  // A row's time limit (Bot spec §39.7), for rows of a task run by the sheet. The clock counts
  // only the row's own turn time: its spans (a turn of its Session working on it), less the
  // waits for the user's OK inside them; not the time it was queued, waited for the user's
  // answer (a question card ends the turn), had only background work left, or Qiao was not
  // running. The user writing into the row starts it again. At the limit the host tells the
  // row's turn, before its next step, to hand back what it has; a second time GRACE later; and
  // GRACE after that, still at it, the host stops the turn between two steps (never inside a
  // command, never while an approval card waits, and background jobs go on): the row ends
  // 没做成 ('overtime') with what it said. A row handed back after the first note is 到点交回.
  // Before that stop it gets one wrap-up (Bot spec §41.1, 收尾回合): a line asking it to write
  // down where it got, what it has and what is not done, with only reading tools left
  // (qiao/partial.js), for WRAP_UP_MS and WRAP_UP_TOOLS calls at most; then the host stops it.
  // The row still ends 没做成 ('overtime'), with that hand-over on it (`partial`).
  const LIMIT_KIND = 'qiao-row-limit'
  const graceOf = limitMs => Math.max(3 * 60_000, Math.round(limitMs * 0.2))
  function rowUsed(step, now = Date.now()) {
    const from = step.clockAt ?? 0
    let used = 0
    for (const span of step.spans ?? []) {
      const a = Math.max(span.a ?? 0, from)
      const b = span.b ?? now
      if (b > a) used += b - a
    }
    const waiting = step.waitFrom !== undefined ? Math.max(0, now - Math.max(step.waitFrom, from)) : 0
    return Math.max(0, used - (step.waitMs ?? 0) - waiting)
  }
  rt.qiaoRowUsed = rowUsed
  const restartClock = (step, now = Date.now()) => {
    if (!rowOpen(step) || (step.sheet !== true && step.limitCalls === undefined)) return
    step.clockAt = now
    step.callsAt = step.tools ?? 0
    delete step.waitMs
    delete step.limitTold
    delete step.limitTold2
    save()
  }
  rt.qiaoRowClockRestart = restartClock
  // The same ladder for a row's tool calls (limitCalls, qiao/dispatch.js): at the limit the first
  // note, 8 calls later the second, 8 after that the wrap-up (H-row-call-limit in qiao/rules.js).
  //
  // With the light framework on (qiao/rules.js) the minutes and the calls are habits: off, a row
  // runs to SAFETY_TIMES its limit. The two notes are habits too; off, the ladder skips them, and
  // the wrap-up (an outcome check, decision 2) comes at the limit itself, so a row stopped at its
  // safety value still hands over what it has.
  // Each row's numbers: those of the Bot that runs it and of the packs its work words name, the widest
  // (kb rule-packs design §13, §15).
  const mainRow = step => rt.isMain?.(step?.botId) === true
  const callsGrace = step => rowValue(state, step, 'H-row-call-limit', 'grace', mainRow(step))
  const rowMinutes = step => rowLimit(state, step, 'H-row-time-limit', step.limitMin, mainRow(step))
  // A batch (ten or more files, items or rows in its hand-off, §20.1-3) gets 60 / 150 whatever its packs;
  // a pack that gives more still wins. Light framework only.
  const rowCalls = step => {
    const n = rowLimit(state, step, 'H-row-call-limit', step.limitCalls, mainRow(step))
    const batch = lightOn(state) ? batchCalls(step.limitCalls, step.ask, step.doneWhen) : undefined
    return batch === undefined ? n : Math.max(n, batch)
  }
  rt.qiaoBatchCalls = step => (lightOn(state) ? batchCalls(step?.limitCalls, step?.ask, step?.doneWhen) : undefined)
  const callsUsed = step => Math.max(0, (step.tools ?? 0) - (step.callsAt ?? 0))
  const callsText = (step, second) => second
    ? `[Qiao] Second reminder: this part is past its limit of ${rowCalls(step)} tool calls. Hand back now what you have and what is missing, and end your turn. If you go on, Qiao stops this part after ${callsGrace(step)} more calls and hands back what you said last.`
    : `[Qiao] This part has used ${rowCalls(step)} tool calls, its limit. Hand back now: what you have found or made so far, how sure each point is, and what is still missing. End your turn with that; whoever handed it to you decides whether you go on. Leave background work running if it should finish.`
  const limitText = (step, second) => second
    ? `[Qiao] Second reminder: this part is past its time limit. Hand back now what you have and what is missing, and end your turn. If you go on, Qiao stops this part in ${Math.round(graceOf(rowMinutes(step) * 60_000) / 60_000)} minutes and hands back what you said last.`
    : `[Qiao] This part has had ${rowMinutes(step)} minutes of your working time, its limit. Hand back now: what you have found or made so far, and what is still missing. End your turn with that; whoever handed it to you decides whether you go on. Leave background work running if it should finish.`
  // The host's stop of a row past its limit: 没做成 ('overtime') once its turn ends.
  async function stopOvertime(sessionId, step) {
    if (!rowOpen(step)) return
    markPending(step, 'overtime')
    const agent = await rt.resolveAgent(sessionId).catch(() => undefined)
    agent?.cancel?.({ kind: 'hook', reason: 'ds-bot/overtime' })
  }
  rt.qiaoStopOvertime = (sessionId, step) => (current.get(sessionId)?.step === step ? stopOvertime(sessionId, step) : Promise.resolve())
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || payload.signal?.aborted || !Array.isArray(decision.messages)) return decision
    const sessionId = payload.agent?.id
    const step = current.get(sessionId)?.step
    // A question one Bot asked another (message_bot's ask, a step and not a row) that turns into
    // work: the lab had one answered with 65 tool calls. It gets the look-up's calls and the two
    // notes; there is no row to stop, so no wrap-up.
    if (step !== undefined && !isRow(step) && step.kind === 'work' && step.from !== undefined && step.endedAt === undefined) {
      const calls = step.tools ?? 0
      const second = step.askTold !== undefined
      const askCalls = rowValue(state, step, 'H-ask-call-limit', 'calls', mainRow(step))
      if (step.askTold2 !== undefined || calls < askCalls + (second ? rowValue(state, step, 'H-ask-call-limit', 'grace', mainRow(step)) : 0)) return decision
      if (second) step.askTold2 = Date.now()
      else step.askTold = Date.now()
      save()
      const text = second
        ? `[Qiao] Second reminder: this question has taken ${calls} tool calls. Answer now with what you have, and end your turn.`
        : `[Qiao] This question has taken ${askCalls} tool calls, the limit for looking into something. Answer now: what you have found so far, how sure each point is, and what you could not settle. End your turn with that; whoever asked decides whether you go on.`
      return { ...decision, messages: [...decision.messages, createUserMessage({ content: [{ type: 'text', text }], source: { kind: LIMIT_KIND, form: 'snapshot', sections: [{ name: LIMIT_KIND, text }] } })] }
    }
    if (!rowOpen(step) || !(step.sheet === true ? Number.isFinite(step.limitMin) : Number.isFinite(step.limitCalls))) return decision
    const now = Date.now()
    const used = rowUsed(step, now)
    // Minutes only for a row of the sheet; its tool calls either way.
    const limit = step.sheet === true ? rowMinutes(step) * 60_000 : Infinity
    const grace = step.sheet === true ? graceOf(limit) : 0
    const callsExtra = callsGrace(step)
    // Whichever comes first, its minutes or its tool calls; the notes name the one that did.
    const calls = Number.isFinite(step.limitCalls) ? callsUsed(step) : -1
    const overCalls = extra => Number.isFinite(step.limitCalls) && calls >= rowCalls(step) + extra
    // The notes the ladder has (both, unless the light framework turned them off).
    const first = ruleOn(state, 'H-row-limit-note-1')
    const second = ruleOn(state, 'H-row-limit-note-2')
    const before = (first ? 1 : 0) + (second ? 1 : 0)
    let text
    if (step.limitTold === undefined && first) {
      if (used < limit && !overCalls(0)) return decision
      step.limitTold = now
      step.limitHit = true
      if (used < limit) step.limitBy = 'calls'
      text = used < limit ? callsText(step, false) : limitText(step, false)
    } else if (step.limitTold2 === undefined && second) {
      const at = first ? 1 : 0
      if (used < limit + at * grace && !overCalls(at * callsExtra)) return decision
      step.limitTold2 = now
      if (!first) {
        step.limitHit = true
        if (used < limit) step.limitBy = 'calls'
      }
      text = used < limit + at * grace ? callsText(step, true) : limitText(step, true)
    } else if (step.wrapUp === undefined) {
      if ((used < limit + before * grace && !overCalls(before * callsExtra)) || rt.waitsForApproval?.(sessionId) === true) return decision
      if (before === 0) {
        step.limitHit = true
        if (used < limit) step.limitBy = 'calls'
      }
      // Between two steps: what ran is done, and nothing of the next step has started yet. The
      // row is 没做成 from here, whatever the wrap-up step writes.
      markPending(step, 'overtime')
      step.wrapUp = { at: now, tools: 0 }
      rt.qiaoInsightsNote?.('rowOvertime')
      rt.qiaoWrapUpStarted?.(sessionId, step)
      text = step.limitBy === 'calls' ? WRAP_UP_TEXT.replace('Your time on this part is up', 'This part is past its limit of tool calls') : WRAP_UP_TEXT
    } else {
      // The wrap-up ran past its time: the host stops it now.
      if (now - step.wrapUp.at >= WRAP_UP_MS) await stopOvertime(sessionId, step)
      return decision
    }
    save()
    return { ...decision, messages: [...decision.messages, createUserMessage({ content: [{ type: 'text', text }], source: { kind: LIMIT_KIND, form: 'snapshot', sections: [{ name: LIMIT_KIND, text }] } })] }
  })

  // How a turn ended, for its row: it goes on (a part switch, a retry the host made, an
  // output cut it writes again), ended on its own, or did not get the work done.
  const retrying = new Set()
  rt.qiaoTurnRetried = sessionId => retrying.add(sessionId)
  function turnOutcome(sessionId, event) {
    const reason = event.data?.reason
    if (retrying.delete(sessionId) || rt.qiaoSwitching?.(sessionId) === true) return 'goes-on'
    if (reason?.kind === 'error') return rt.qiaoGluedPending?.(sessionId) === true ? 'goes-on' : 'error'
    if (reason?.kind === 'aborted') return reason.reason?.kind === 'disposed' ? 'shutdown' : 'stopped'
    if (reason?.kind === 'interrupted') return 'shutdown'
    if (reason?.kind === 'max-tokens') return rt.qiaoCutPending?.(sessionId) === true ? 'goes-on' : 'cut'
    return 'completed'
  }

  // A row's turn ended: what the host sees says where the row is now. Work handed on in a
  // Bot's own chat is handed back when its answer goes up (closeWork); a member's part in a
  // group with its turn. Either waits while something it started runs on (a background
  // job, 后台在跑) or while its question card waits for the user (等用户).
  function rowTurnEnded(sessionId, step, outcome, since, now) {
    if (current.get(sessionId)?.step === step || outcome === 'goes-on' || outcome === 'shutdown') return
    if (step.kind === 'group' && said.has(step)) keepResult(step, said.get(step))
    // An error, a cut-off reply, a stop: 没做成, never handed back, also when the answer that
    // says so went up just now (turns.js closes the work before this hears the turn end).
    if (outcome !== 'completed') {
      const reason = outcome === 'stopped' ? takePending(step.id) ?? 'stopped' : outcome
      if (rowOpen(step) || (step.row === 'returned' && (step.rowAt ?? 0) >= since)) setRow(step, 'failed', { reason, now })
      return
    }
    const pendingReason = takePending(step.id)
    if (!rowOpen(step)) return
    // A wrap-up the host gave it at its limit (§41.1): 没做成, with what it wrote as its hand-over.
    if (step.wrapUp !== undefined) return setRow(step, 'failed', { reason: pendingReason ?? 'overtime', now })
    if (rt.qiaoHasJobs?.(sessionId) === true) return setRow(step, 'background', { now })
    if (state.questions?.[sessionId] !== undefined) return setRow(step, 'waiting-user', { now })
    if (step.kind === 'group') return setRow(step, 'returned', { now })
  }

  // A member's part in a group left running in the background is handed back once nothing
  // runs for it any more and no turn took it up again (the job's notice opens one a moment
  // after the job ends, and that turn goes on with the row).
  const BACKGROUND_SETTLE_MS = rt.config?.rowSettleMs ?? 3000
  const settleTimers = new Map()
  function settleBackground(sessionId) {
    clearTimeout(settleTimers.get(sessionId))
    const timer = setTimeout(() => {
      settleTimers.delete(sessionId)
      if (rt.live?.get(sessionId)?.turn !== undefined || rt.qiaoHasJobs?.(sessionId) === true) return
      for (const steps of Object.values(store())) {
        for (const step of Array.isArray(steps) ? steps : []) {
          if (step.row !== 'background' || step.kind !== 'group' || sessionOfStep(step) !== sessionId) continue
          setRow(step, 'returned')
        }
      }
    }, BACKGROUND_SETTLE_MS)
    timer.unref?.()
    settleTimers.set(sessionId, timer)
  }
  const jobChanged = rt.qiaoGroupJobChanged
  rt.qiaoGroupJobChanged = (sessionId) => {
    jobChanged?.(sessionId)
    if (rt.qiaoHasJobs?.(sessionId) !== true) settleBackground(sessionId)
  }
  ctx.effect(() => () => {
    for (const timer of settleTimers.values()) clearTimeout(timer)
    settleTimers.clear()
  }, 'qiao: rows left in the background')

  // What each task's turns cost (in memory, since Qiao started), for the usage insights
  // (qiao/insights.js, Bot spec §39.15).
  const tokens = new Map()
  const tokenCount = value => (Number.isFinite(value) && value > 0 ? Math.round(value) : 0)
  function countTokens(taskId, usage) {
    if (taskId === undefined || usage === null || typeof usage !== 'object') return
    const entry = tokens.get(taskId) ?? { in: 0, cached: 0, out: 0 }
    entry.in += tokenCount(usage.inputTokens)
    entry.cached += tokenCount(usage.cacheReadTokens)
    entry.out += tokenCount(usage.outputTokens)
    tokens.delete(taskId)
    tokens.set(taskId, entry)
    if (tokens.size > 300) tokens.delete(tokens.keys().next().value)
  }
  rt.qiaoTaskTokens = taskId => tokens.get(taskId)

  // 通过 (§39.4): the Bot that handed rows out had a turn on them after they came back, and
  // nothing sent them back (step 3 adds sending back): a turn on the task, or the turn the
  // note that a group's work is over opens in its own chat (qiao/group-work.js).
  const noted = new Map()
  function passRows(sessionId, taskId, now) {
    const self = rt.selfOf?.(sessionId)
    const room = noted.get(sessionId)
    noted.delete(sessionId)
    if (self === undefined) return
    const rows = [...(taskId !== undefined ? rowsOf(taskId) : []), ...(room !== undefined ? rt.qiaoRowsIn([room]).map(entry => entry.step) : [])]
    queueMicrotask(() => {
      // Rows the acceptance check judges (qiao/acceptance.js, Bot spec §39.8) become 通过 only by it.
      for (const step of new Set(rows)) if (step.row === 'returned' && step.by === self && (step.endedAt ?? Infinity) <= now && rt.qiaoAcceptOwns?.(step) !== true) setRow(step, 'passed', { now })
    })
  }

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || (!rt.chatOwners?.has(id) && !rt.groupOwners?.has(id))) return
    const now = Number.isFinite(event.time) ? event.time : Date.now()
    if (event.type === 'user/message' && event.data?.source?.role === 'progress' && typeof event.data.source.roomId === 'string') noted.set(id, event.data.source.roomId)
    // The user wrote into a row at work: its limit's clock starts again (Bot spec §39.7).
    if (event.type === 'user/message' && event.data?.source?.kind === 'user' && current.get(id) !== undefined && rt.live?.get(id)?.turn !== undefined) restartClock(current.get(id).step, Number.isFinite(event.time) ? event.time : Date.now())
    if (event.type === 'turn/end') {
      const at = current.get(id)
      if (at === undefined) {
        if (turnOutcome(id, event) === 'completed') passRows(id, undefined, now)
        else noted.delete(id)
        return
      }
      at.span.b = now
      current.delete(id)
      if (rt.groupOwners?.has(id)) {
        lastTurn.set(id, { taskId: at.taskId, step: at.step, sessionId: id, turnKey: `${id}#${event.data?.turn ?? rt.live?.get(id)?.turn ?? ''}`, endedAt: now })
        if (lastTurn.size > 500) lastTurn.delete(lastTurn.keys().next().value)
      }
      // A member's turn in a group is its step; work handed on ends when its answer goes up.
      if (at.step.kind === 'round') end(at.step, 'done', now)
      const outcome = turnOutcome(id, event)
      if (isRow(at.step)) {
        // The Session's turn is still listed while its end is heard.
        const step = at.step
        const since = at.span.a
        queueMicrotask(() => rowTurnEnded(id, step, outcome, since, now))
      } else if (at.step.kind === 'group' || at.step.kind === 'solo') {
        // The Session's turn is still listed while its end is heard.
        queueMicrotask(() => {
          if (current.get(id)?.step === at.step) return
          if (rt.qiaoHasJobs?.(id) === true) return
          if (said.has(at.step)) keepResult(at.step, said.get(at.step))
          end(at.step, 'done', now)
        })
      }
      if (outcome === 'completed') passRows(id, at.taskId, now)
      else noted.delete(id)
      save()
      return
    }
    if (!['turn/start', 'user/message', 'assistant/message', 'tool/call', 'tool/result', 'tool/ptc-dispatch-start', 'tool/ptc-dispatch'].includes(event.type)) return
    // What the turn works on is known once its opening message is read, which may come
    // just after its start.
    let at = current.get(id)
    if (at === undefined || event.type === 'turn/start' || event.type === 'user/message') {
      if (rt.live?.get(id)?.turn === undefined && event.type !== 'turn/start') return
      at = turnTo(id, stepFor(id, now) ?? (event.type === 'turn/start' ? undefined : at), now)
    }
    if (at === undefined) return
    at.step.lastAt = now
    // A call that starts or ends changes what its node says it does (and whether a long one
    // still runs, which is not "quiet"): the page hears it now, not at the next push.
    if (event.type.startsWith('tool/')) liveSoon()
    if (event.type === 'tool/call' || event.type === 'tool/ptc-dispatch-start') at.step.tools = (at.step.tools ?? 0) + 1
    else if (event.type === 'assistant/message') {
      const text = textOf(event.data?.message?.content)
      if (text !== '') said.set(at.step, text)
      countTokens(at.taskId, event.data?.usage)
    }
  })

  // ---------------------------------------------------------------------------
  // The view: each task of the board with its steps.

  const sessionOf = step => (step.roomId !== undefined ? rt.roomOf?.(step.roomId)?.sessions?.[step.botId] : step.botId !== undefined ? rt.chatOf(step.botId) : undefined)
  const partOf = step => (step.ask ? clip(flat(step.ask), PART_SHOWN) : undefined)

  function stateOf(taskId, step, approvals) {
    if (step.endedAt !== undefined) return { state: step.end === 'stopped' ? 'stopped' : 'done' }
    const sessionId = [...current].find(([, at]) => at.step === step)?.[0]
    if (sessionId !== undefined) {
      const approval = approvals.find(entry => entry.sessionId === sessionId)
      const question = state.questions?.[sessionId]
      if (approval !== undefined || question !== undefined) return { state: 'waiting-user', detail: clip(flat(approval?.display?.zh ?? approval?.reason ?? approval?.tool ?? question?.question ?? ''), 80) }
      return { state: 'working' }
    }
    // A row not at work in a turn now says where it is; the page's words are the ones it knows.
    if (rowOpen(step)) {
      if (step.row === 'background') return { state: 'background' }
      if (step.row === 'waiting-user') {
        const question = state.questions?.[sessionOf(step)]
        return { state: 'waiting-user', ...(question ? { detail: clip(flat(question.question ?? ''), 80) } : {}) }
      }
      if (step.kind === 'group') return { state: step.row === 'queued' ? 'queued' : 'working' }
    }
    // A group's answer is on its way once the post is out: its members' rows are where it is.
    if (toGroup(step)) return { state: 'waiting' }
    if (step.kind === 'work') {
      const hold = rt.qiaoHeldOf?.(step.id)
      if (hold !== undefined) return { state: 'after', waits: [hold.after], detail: hold.afterName }
      if ((works()[step.id]?.open.length ?? 0) > 0) return { state: 'waiting' }
      const session = sessionOf(step)
      if (step.startedAt !== undefined && session !== undefined && rt.qiaoHasJobs?.(session) === true) return { state: 'background' }
      return { state: step.startedAt === undefined ? 'queued' : 'waiting' }
    }
    if (step.kind === 'lead' || step.kind === 'round') return { state: 'done' }
    if (step.kind === 'report') return { state: 'waiting' }
    const session = sessionOf(step)
    return { state: session !== undefined && rt.qiaoHasJobs?.(session) === true ? 'background' : 'working' }
  }

  // What the Bot does now for a step at work: the tool it runs and on what, or the words
  // it is writing (turns.js doingOf), for the line on its node.
  const doingNow = (step) => {
    const sessionId = [...current].find(([, at]) => at.step === step)?.[0]
    const entry = sessionId === undefined ? undefined : rt.live?.get(sessionId)
    if (entry?.turn === undefined) return undefined
    const what = rt.doingOf?.(entry) ?? {}
    if (what.tool) return { tool: what.tool, ...(what.target ? { target: what.target } : {}) }
    const words = flat(entry.step ?? entry.texts?.at(-1) ?? '')
    return words !== '' ? { said: clip(words, 60) } : { thinking: true }
  }

  // Work handed to a group as a whole (a member's post with report_back, openWork above) has
  // no Bot of its own: the group is who it went to (11-30: its node had no name and no part).
  const toGroup = step => step.kind === 'work' && step.botId === undefined && step.roomId !== undefined
  function shown(taskId, step, approvals, extra = {}) {
    const now = stateOf(taskId, step, approvals)
    const part = partOf(step)
    const doing = now.state === 'working' ? doingNow(step) : undefined
    return {
      id: step.id, kind: step.kind, ...(step.botId ? { botId: step.botId } : {}), name: nameOf(step.botId) ?? step.name ?? works()[step.id]?.remote?.label ?? (toGroup(step) ? rt.roomOf?.(step.roomId)?.name : undefined) ?? '',
      ...(step.roomId ? { roomId: step.roomId } : {}), ...(part ? { part } : {}), ...(step.duty ? { duty: step.duty } : {}),
      state: now.state, ...(now.detail ? { detail: now.detail } : {}), ...(doing ? { doing } : {}),
      after: step.after ?? [], ...(now.waits ? { waits: now.waits } : {}), at: step.at,
      ...(step.startedAt !== undefined ? { startedAt: step.startedAt } : {}), ...(step.endedAt !== undefined ? { endedAt: step.endedAt } : {}),
      ...(step.lastAt !== undefined && step.endedAt === undefined ? { lastAt: step.lastAt } : {}),
      ...(step.tools > 0 ? { tools: step.tools } : {}), ...(step.redoOf ? { redoOf: step.redoOf } : {}), ...(step.redone === true ? { redone: true } : {}),
      // A row's own state, for pages that know rows (qiao/rows.js); `state` keeps the words every page knows.
      ...(isRow(step) ? { row: step.row, by: step.by, ...(step.reason ? { reason: step.reason } : {}), ...(step.where ? { where: step.where } : {}) } : {}),
      ...extra,
    }
  }

  function taskSteps(item, approvals) {
    const closed = item.done === true
    // Whatever was still open when the task closed ended with it.
    // The lead's first step was over when it had handed the work on.
    const kept = keptOf(item.id).map(step => (closed && step.endedAt === undefined ? { ...step, endedAt: item.closedAt, end: item.stopped === true && step.kind !== 'lead' ? 'stopped' : 'done' } : step))
    if (kept.length === 0) return []
    if (item.kind !== 'request') return kept.map(step => shown(item.id, step, approvals))
    const lead = kept.find(step => step.kind === 'lead')
    const report = kept.find(step => step.kind === 'report')
    const parts = kept.filter(step => !['lead', 'report', 'round'].includes(step.kind))
    const handed = new Set(parts.flatMap(step => step.after ?? []))
    // The lead's rounds that handed work on are nodes; one that only read what came back
    // passes what it read to the next node of the lead's.
    const relays = []
    let reads = []
    for (const round of kept.filter(step => step.kind === 'round')) {
      reads.push(...(round.reads ?? []))
      if (!handed.has(round.id)) continue
      relays.push({ round, reads: [...new Set(reads)] })
      reads = []
    }
    const ids = new Set([...parts.map(step => step.id), ...relays.map(entry => entry.round.id), ...(lead !== undefined ? ['lead'] : [])])
    const out = []
    // The lead's step is its first turn: it ends with that turn, not when the task closes
    // (11-25: a finished task showed 「看懂要求 58 分钟」).
    const leadEnd = lead?.spans?.[0]?.b ?? (parts.length > 0 ? parts[0].at : undefined)
    if (lead !== undefined) out.push(shown(item.id, lead, approvals, { lead: true, ...(leadEnd !== undefined && (lead.endedAt === undefined || closed) ? { endedAt: Math.min(leadEnd, lead.endedAt ?? Infinity) } : {}) }))
    const middle = [
      ...parts.map((step) => {
        const view = shown(item.id, step, approvals)
        const after = view.after.filter(id => ids.has(id))
        return { ...view, after: after.length > 0 ? after : lead !== undefined ? ['lead'] : [] }
      }),
      ...relays.map(({ round, reads: read }) => {
        const back = read.filter(id => ids.has(id))
        const before = out.length > 0 ? ['lead'] : []
        return { ...shown(item.id, round, approvals, { lead: true, kind: 'relay', reads: back.length }), after: back.length > 0 ? back : before }
      }),
    ].sort((a, b) => a.at - b.at)
    // In time order, but never before a step it came after (two can share a millisecond).
    const placed = new Set(['lead'])
    const local = new Set(middle.map(step => step.id))
    while (middle.length > 0) {
      const index = Math.max(0, middle.findIndex(step => step.after.every(id => placed.has(id) || !local.has(id))))
      const [next] = middle.splice(index, 1)
      placed.add(next.id)
      out.push(next)
    }
    // The report comes after everything nothing else came after; a step done again is not waited for.
    const open = newestOf(out.filter(step => step.kind !== 'lead' && step.redone !== true).map(step => step.id), id => out.find(step => step.id === id)?.after)
    const base = report ?? reportOf(item.id) ?? { id: 'report', kind: 'report', botId: lead?.botId ?? item.origin?.botId, after: [], at: item.at, spans: [], tools: 0 }
    const ended = closed && base.endedAt === undefined ? { endedAt: item.closedAt, end: item.stopped === true ? 'stopped' : 'done' } : {}
    // The rounds after the last hand-on: the one at work now says what the report does.
    const live = base.rounds?.find(round => [...current.values()].some(at => at.step === round))
    const view = live !== undefined && !closed ? shown(item.id, live, approvals, { lead: true }) : shown(item.id, { ...base, ...ended, ...(base.rounds !== undefined && !closed ? { endedAt: undefined, end: undefined } : {}) }, approvals, { lead: true })
    out.push({ ...view, id: 'report', kind: 'report', after: open.length > 0 ? open : lead !== undefined ? ['lead'] : [] })
    return out
  }

  // The lead's rounds after the last one that handed work on, as one step: the report.
  // Undefined while there are none (it is not there yet), or for a task with a stored report.
  function reportOf(taskId) {
    const steps = keptOf(taskId)
    if (steps.some(step => step.kind === 'report')) return undefined
    const handed = new Set(steps.flatMap(step => (step.kind === 'round' ? [] : step.after ?? [])))
    const rounds = steps.filter(step => step.kind === 'round')
    const last = rounds.findLastIndex(round => handed.has(round.id))
    const tail = rounds.slice(last + 1)
    if (tail.length === 0) return undefined
    const end = tail.at(-1)
    return {
      id: 'report', kind: 'report', botId: end.botId, after: [], at: tail[0].at, rounds: tail,
      spans: tail.flatMap(round => round.spans ?? []), tools: tail.reduce((sum, round) => sum + (round.tools ?? 0), 0),
      ...(tail[0].startedAt !== undefined ? { startedAt: tail[0].startedAt } : {}),
      ...(end.endedAt !== undefined ? { endedAt: end.endedAt, end: end.end } : {}),
      ...(end.result !== undefined ? { result: end.result } : {}),
    }
  }
  // A step by its id; `report` is made up of rounds in tasks kept since rounds.
  const stepById = (taskId, stepId) => findKept(taskId, stepId) ?? (stepId === 'report' ? reportOf(taskId) : undefined)

  // What the first step was asked, for a finished task with no name of its own (qiao/board.js
  // keeps it once the steps are let go).
  rt.qiaoFirstStepAsk = (id) => {
    const first = (store()[id] ?? []).find(step => step.ask && step.kind !== 'lead' && step.kind !== 'report')
    return first === undefined ? '' : clip(flat(first.ask), 200)
  }
  const boardView = rt.qiaoBoardView
  if (typeof boardView === 'function') {
    rt.qiaoBoardView = (now) => {
      const board = boardView(now)
      const approvals = rt.approvalsView?.() ?? []
      // Steps of tasks the board no longer lists are let go, and of finished ones once they are
      // older than the card above the composer shows (DONE_MS): the live view carries finished
      // tasks for a day and a half (qiao/board.js), with their outcome but no steps.
      const at = now ?? Date.now()
      const withSteps = item => item.done !== true || at - (item.closedAt ?? 0) <= DONE_MS
      const listed = new Set(board.filter(withSteps).map(item => item.id))
      if (dropUnlisted(listed, undefined, 0, at)) save()
      sweepShelf(at)
      // Steps are named here, once their task is on the board: a turn that never shows (a
      // question answered at once) costs no call. After a restart this names the kept ones too.
      for (const item of board) if (item.done !== true) for (const step of store()[item.id] ?? []) nameStep(step)
      return board.map((item) => {
        if (!withSteps(item)) return item
        const steps = taskSteps(item, approvals)
        const out = steps.length > 0 ? { ...item, steps } : { ...item }
        // No words of the user's to name it by (2026-11-23: some tasks showed no name): what
        // the first step was asked stands in, and names it.
        if (!item.title && flat(item.ask) === '') {
          const first = (store()[item.id] ?? []).find(step => step.ask && step.kind !== 'lead' && step.kind !== 'report')
          if (first !== undefined) {
            out.ask = clip(flat(first.ask), 200)
            if (item.done !== true) rt.qiaoBoardWantTitle?.({ id: item.id, ask: out.ask, botId: item.origin?.botId ?? first.botId, sessionId: rt.chatOf(item.origin?.botId ?? first.botId) })
          }
        }
        if (state.qiaoReviews?.[item.id] !== undefined) out.reviewed = true
        return out
      })
    }
  }

  // Every finished task the board keeps (api/bot board-done), with its steps where they are
  // kept: 「看流程」 on a task done days ago.
  if (typeof doneView === 'function') {
    rt.qiaoBoardDoneView = (now) => doneView(now).map((item) => {
      const steps = taskSteps(item, [])
      return steps.length > 0 ? { ...item, steps } : item
    })
  }

  // ---------------------------------------------------------------------------
  // One step's detail, read from its Session's log.

  async function eventsOf(step) {
    const spans = (step.spans ?? []).filter(span => typeof span.s === 'string' && Number.isFinite(span.a))
    const out = []
    for (const sessionId of [...new Set(spans.map(span => span.s))]) {
      const mine = spans.filter(span => span.s === sessionId)
      const from = Math.min(...mine.map(span => span.a)) - OPENER_MS
      const inSpan = (time, type) => mine.some(span => time >= span.a - (type === 'user/message' ? OPENER_MS : 0) && time <= (span.b ?? Infinity))
      const events = []
      try {
        for await (const event of rt.eventsBackwards(sessionId, AbortSignal.timeout(DETAIL_TIMEOUT_MS), Infinity)) {
          const time = Number.isFinite(event?.time) ? event.time : undefined
          if (time !== undefined && time < from) break
          // What names the model comes before the first call and counts whenever it was written.
          if (time === undefined || inSpan(time, event.type) || event.type === 'request/header' || event.type === 'request/context') events.unshift(event.type === 'deliverables/presented' ? { ...event, sessionId } : event)
        }
      } catch (error) {
        rt.warn('ds-bot: the log of step %s not read: %s', step.id, error?.message ?? error)
      }
      out.push(...events)
    }
    return out.sort((a, b) => (a.time ?? 0) - (b.time ?? 0))
  }

  // What the user said to a step from the task board. Said in a group, it reaches the
  // member as the group's message, not as the user's own; said in a Bot's chat while it
  // works, it is logged only at its next step. Either way the step's own record would not
  // show it, or not yet (2026-11-23: "我对 bot 发一句后，过程里没有我的消息").
  const NOTES_KEPT = 20
  rt.qiaoStepNote = async (taskId, stepId, text) => {
    await rt.load()
    const step = find(taskId, stepId)
    const said = flat(text)
    if (step === undefined || said === '') throw stale()
    step.notes = [...(step.notes ?? []), { t: Date.now(), text: clip(said, SAID_SHOWN) }].slice(-NOTES_KEPT)
    step.lastAt = Date.now()
    save()
    liveSoon()
    return true
  }

  rt.qiaoStepDetail = async (taskId, stepId) => {
    await rt.load()
    const step = stepById(taskId, stepId)
    if (step === undefined) throw Object.assign(new Error('That step is not kept any more'), { code: 'bot/stale' })
    const running = [...current.values()].some(at => at.step === step || step.rounds?.includes(at.step))
    const events = await eventsOf(step)
    const traced = traceOf(events, { running })
    // What the user said from the board, in its place; once the log has the same words, once.
    const notes = (step.notes ?? []).map(note => ({ k: 'user', t: note.t, text: note.text }))
    const logged = new Set(traced.rows.filter(row => row.k === 'user').map(row => row.text))
    const rows = [...traced.rows, ...notes.filter(note => !logged.has(note.text))]
    const cut = rows.filter(row => row.k === 'cut')
    const trace = { ...traced, rows: [...cut, ...rows.filter(row => row.k !== 'cut').sort((a, b) => a.t - b.t)] }
    const now = Date.now()
    const ms = (step.spans ?? []).reduce((sum, span) => sum + Math.max(0, (span.b ?? (running ? now : span.a)) - span.a), 0)
    // The whole answer: state.json keeps the start of it, the Session's log has all of it.
    const kept = step.result ?? (step.endedAt !== undefined && step.kind !== 'work' ? clip(trace.said, RESULT_KEPT) : undefined)
    const result = kept !== undefined && step.endedAt !== undefined && kept.endsWith('…') && trace.said.length > kept.length ? trace.said : kept
    // The files it handed over (present), servable to the page like those in its chat.
    const made = events.filter(event => event.type === 'deliverables/presented').flatMap(event => presentedFiles(event, event.sessionId).map(file => ({ ...file, at: event.time })))
    for (const sessionId of new Set(made.map(file => file.sessionId))) rt.notePresented?.(sessionId, made.filter(file => file.sessionId === sessionId))
    const outFiles = [...new Map(made.map(file => [file.path, file])).values()]
    return {
      id: step.id,
      ...(step.ask ? { ask: step.ask, ...(step.from ? { from: nameOf(step.from) ?? '' } : {}) } : {}),
      rows: trace.rows,
      ...(result ? { result } : {}),
      ...(result === undefined && (said.get(step) ?? trace.said) ? { last: clip(flat(said.get(step) ?? trace.said), SAID_SHOWN) } : {}),
      files: (step.files ?? []).map(file => file?.name ?? file?.filename).filter(name => typeof name === 'string'),
      ...(outFiles.length > 0 ? { outFiles } : {}),
      stats: { ms, tools: Math.max(trace.tools, step.tools ?? 0), toolMs: Math.min(ms, trace.toolMs), quietMs: Math.min(ms, trace.quietMs), tokens: trace.tokens, retries: trace.retries, ...(trace.model ? { model: trace.model } : {}) },
      stuck: stuckOf(step, trace.rows, now),
    }
  }

  // 卡在哪: what holds an open step up, most pressing first, worked out from the host's
  // state and the step's record, so the user need not read the record to find it. Each
  // entry is data; the page writes the sentence and offers the fitting action.
  function stuckOf(step, rows, now) {
    if (step.endedAt !== undefined) return []
    const out = []
    const sessionId = [...current].find(([, at]) => at.step === step)?.[0]
    if (sessionId !== undefined) {
      const approval = (rt.approvalsView?.() ?? []).find(entry => entry.sessionId === sessionId)
      if (approval !== undefined) out.push({ kind: 'approval', id: approval.id, answerable: approval.answerable !== false, what: clip(flat(approval.display?.zh ?? approval.reason ?? approval.tool ?? ''), 120), since: approval.at })
      const question = state.questions?.[sessionId]
      if (question !== undefined) out.push({ kind: 'question', what: clip(flat(question.question ?? ''), 120) })
    }
    const tools = rows.filter(row => row.k === 'tool')
    const last = tools.at(-1)
    if (last?.running === true && last.ms >= SLOW_TOOL_MS) out.push({ kind: 'slow', tool: last.tool, ...(last.target ? { target: last.target } : {}), ms: last.ms })
    const key = row => `${row.tool}\n${row.target ?? ''}`
    const failed = tools.slice(-10).filter(row => row.err === true)
    const worst = [...Map.groupBy(failed, key).values()].sort((a, b) => b.length - a.length)[0]
    if (worst !== undefined && worst.length >= REPEAT_ERRORS) out.push({ kind: 'errors', tool: worst[0].tool, ...(worst[0].target ? { target: worst[0].target } : {}), n: worst.length, ...(worst.at(-1).error ? { error: worst.at(-1).error } : {}) })
    const same = [...Map.groupBy(tools.filter(row => row.target), key).values()].sort((a, b) => b.length - a.length)[0]
    if (same !== undefined && same.length >= REPEAT_CALLS) out.push({ kind: 'repeat', tool: same[0].tool, target: same[0].target, n: same.length })
    const gap = rows.at(-1)
    if (gap?.k === 'gap' && gap.open === true && gap.ms >= QUIET_MS) out.push({ kind: 'quiet', ms: gap.ms })
    if (step.kind === 'work' && step.startedAt === undefined) {
      const hold = rt.qiaoHeldOf?.(step.id)
      out.push(hold !== undefined ? { kind: 'after', name: hold.afterName } : { kind: 'queued', since: step.at, waitedMs: now - step.at })
    }
    return out
  }

  // ---------------------------------------------------------------------------
  // A task as a whole: its review and its export.

  // A live task, else a finished one the board keeps with its steps (the live view drops them
  // after DONE_MS).
  const taskOf = (taskId) => {
    const live = (rt.qiaoBoardView?.() ?? []).find(item => item.id === taskId)
    if ((live?.steps?.length ?? 0) > 0) return live
    return (rt.qiaoBoardDoneView?.() ?? []).find(item => item.id === taskId) ?? live
  }
  const ordered = (item) => {
    const steps = item?.steps ?? []
    return steps.length > 0 ? steps : []
  }

  // Each step's view and detail, in the order the board lists them.
  async function taskDigest(taskId) {
    const item = taskOf(taskId)
    if (item === undefined) throw Object.assign(new Error('That task is not kept any more'), { code: 'bot/stale' })
    const steps = []
    for (const view of ordered(item)) {
      const kept = stepById(taskId, view.id)
      const detail = kept === undefined ? undefined : await rt.qiaoStepDetail(taskId, view.id).catch(() => undefined)
      steps.push({ view, detail, kept })
    }
    return { item, steps }
  }

  const minutesOf = ms => (ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : `${Math.max(1, Math.round(ms / 1000))} s`)
  // The team as it stands, for the Bots and groups the task touched: what their
  // instructions and notices already say (2026-11-23: so the plan does not propose what is there).
  function teamNow({ item, steps }) {
    const ids = [...new Set([...steps.map(entry => entry.view.botId), item.origin?.botId].filter(Boolean))]
    const rooms = [...new Set([...steps.map(entry => entry.view.roomId), item.origin?.roomId].filter(Boolean))]
    const lines = ['[The team now]']
    for (const id of ids) {
      const bot = rt.botOf(id)
      if (bot === undefined) continue
      const instructions = flat(bot.instructions ?? '')
      lines.push(`#### ${bot.name}${rt.isMain?.(bot.id) ? ' (lead)' : ''}`, `- role: ${bot.role || '(none)'}; model: ${bot.model ?? '(team default)'}${bot.effort ? `; thinking: ${bot.effort}` : ''}`, `- instructions: ${instructions === '' ? '(none)' : clip(String(bot.instructions).trim(), PROFILE_TEXT)}`)
    }
    for (const id of rooms) {
      const room = rt.roomOf?.(id)
      if (room !== undefined) lines.push(`#### group "${room.name}"`, `- notice: ${flat(room.notice ?? '') === '' ? '(none)' : clip(String(room.notice).trim(), PROFILE_TEXT)}`)
    }
    return lines.join('\n')
  }

  function reviewRequest({ item, steps }) {
    const span = (item.closedAt ?? Date.now()) - item.at
    const lines = [
      teamNow({ item, steps }),
      '',
      '[The task]',
      `Task: ${item.title ?? ''}${item.title ? ' — ' : ''}${clip(flat(item.ask ?? ''), REVIEW_ASK)}`,
      `Started ${new Date(item.at).toISOString()}, ${item.done ? `${item.stopped ? 'stopped' : 'finished'} after ${minutesOf(span)}` : `still open after ${minutesOf(span)}`}.`,
      '',
    ]
    steps.forEach(({ view, detail }, index) => {
      const bot = rt.botOf(view.botId)
      const stats = detail?.stats
      const errors = (detail?.rows ?? []).filter(row => row.k === 'tool' && row.err === true)
      const gaps = (detail?.rows ?? []).filter(row => row.k === 'gap')
      const said = (detail?.rows ?? []).filter(row => row.k === 'user')
      lines.push(`### Step ${index + 1}: ${view.name}${bot?.role ? ` (${bot.role})` : ''}${view.lead ? ', lead' : ''}${view.roomId ? `, in group "${rt.roomOf?.(view.roomId)?.name ?? ''}"` : ''}`)
      lines.push(`- part: ${view.duty ?? view.part ?? view.kind}; state: ${view.state}${view.redone ? ' (done again by the user)' : ''}${view.redoOf ? ' (a redo)' : ''}${view.kind === 'work' && view.state === 'stopped' ? ' (stopped)' : ''}`)
      if (view.after?.length) lines.push(`- came after: ${view.after.map(id => steps.find(other => other.view.id === id)?.view.name ?? id).join(', ')}`)
      if (detail?.ask) lines.push(`- asked: ${clip(flat(detail.ask), REVIEW_ASK)}`)
      if (stats) lines.push(`- time ${minutesOf(stats.ms)}, waiting on the model ${minutesOf(Math.max(0, stats.ms - stats.toolMs - stats.quietMs))}, in tools ${minutesOf(stats.toolMs)}, quiet ${minutesOf(stats.quietMs)}; ${stats.tools} tool calls, ${stats.retries ?? 0} model retries${stats.model ? `; model ${stats.model}` : ''}`)
      if (errors.length > 0) lines.push(`- failed calls: ${errors.slice(-6).map(row => `${row.tool}${row.target ? ` ${row.target}` : ''}${row.error ? ` (${clip(row.error, 80)})` : ''}`).join('; ')}`)
      const repeats = [...Map.groupBy((detail?.rows ?? []).filter(row => row.k === 'tool' && row.target), row => `${row.tool} ${row.target}`)].filter(([, list]) => list.length >= 3)
      if (repeats.length > 0) lines.push(`- repeated calls: ${repeats.map(([key, list]) => `${key} ×${list.length}`).join('; ')}`)
      if (gaps.length > 0) lines.push(`- long pauses: ${gaps.map(row => minutesOf(row.ms)).join(', ')}`)
      if (said.length > 0) lines.push(`- the user wrote to it: ${said.map(row => clip(row.text, 120)).join(' / ')}`)
      if (detail?.result) lines.push(`- handed back: ${clip(flat(detail.result), REVIEW_RESULT)}`)
      lines.push('')
    })
    return lines.join('\n')
  }

  // `say`: the user talks the plan over (2026-11-23: "总结出来后，用户可以对话来修改方案"):
  // the model rewrites the whole review with what the user said so far, and the talk is kept.
  // A review being written, by task: the text so far, for the page to show as it streams.
  const drafts = new Map()
  rt.qiaoTaskReview = async (taskId, { again = false, say = '' } = {}) => {
    await rt.load()
    const reviews = (state.qiaoReviews ??= {})
    const asked = flat(say)
    if (!again && asked === '' && reviews[taskId] !== undefined) return reviews[taskId]
    const digest = await taskDigest(taskId)
    const lead = rt.botOf(digest.steps.find(entry => entry.view.lead)?.view.botId ?? digest.item.origin?.botId) ?? rt.botOf(state.mainBotIds?.[0])
    if (lead === undefined || typeof rt.botShot !== 'function') throw Object.assign(new Error('No model to review with'), { code: 'bot/unavailable' })
    const before = reviews[taskId]
    // The talk about the plan, as the page shows it (2026-11-23: like a chat): each review
    // and each thing the user said, oldest first. Older states have only the latest text.
    const earlier = before?.thread ?? (before === undefined ? [] : [{ who: 'bot', at: before.at, text: before.text }, ...(before.talk ?? []).map(entry => ({ who: 'user', ...entry }))])
    const talk = asked === '' ? [] : [...earlier.filter(entry => entry.who === 'user'), { at: Date.now(), text: clip(asked, 2000) }].slice(-TALK_KEPT)
    const request = asked === '' || before === undefined ? reviewRequest(digest) : [
      reviewRequest(digest),
      '[The review as it stands]',
      before.text,
      '',
      '[What the user said about it, oldest first; rewrite the whole review so it follows all of this, keeping the same three sections]',
      ...talk.map(entry => `- ${entry.text}`),
    ].join('\n')
    if (drafts.has(taskId)) throw Object.assign(new Error('This task is being reviewed already'), { code: 'bot/busy' })
    drafts.set(taskId, { text: '', ...(asked !== '' ? { say: asked } : {}), at: Date.now() })
    let text
    try {
      text = String(await rt.botShot(lead, REVIEW_SYSTEM, request, { sessionId: rt.chatOf(lead.id), kind: 'review' }, REVIEW_BUDGETS, { think: REVIEW_THINK, onText: (partial) => { const draft = drafts.get(taskId); if (draft !== undefined) draft.text = partial } }) ?? '').trim()
    } finally {
      drafts.delete(taskId)
    }
    if (text === '') throw Object.assign(new Error('The model wrote nothing'), { code: 'bot/empty' })
    const now = Date.now()
    const thread = asked === '' || before === undefined ? [{ who: 'bot', at: now, text }] : [...earlier, { who: 'user', at: talk.at(-1).at, text: talk.at(-1).text }, { who: 'bot', at: now, text }].slice(-THREAD_KEPT)
    reviews[taskId] = { at: now, text, by: lead.id, thread, ...(talk.length > 0 ? { talk } : {}) }
    const keys = Object.keys(reviews).sort((a, b) => reviews[b].at - reviews[a].at)
    for (const key of keys.slice(REVIEWS_KEPT)) delete reviews[key]
    save()
    return reviews[taskId]
  }
  // The review kept, and while one is being written, what it says so far (`drafting`).
  rt.qiaoTaskReviewOf = (taskId) => {
    const kept = state.qiaoReviews?.[taskId]
    const draft = drafts.get(taskId)
    if (draft === undefined) return kept
    return { ...(kept ?? {}), drafting: { text: draft.text, ...(draft.say ? { say: draft.say } : {}) } }
  }

  // The whole task for looking into it elsewhere: one ZIP with the task, each step's
  // record (what it was asked, every line and tool call it made, the raw events of its
  // turns, what it handed back) and the review when there is one. Secrets are masked.
  async function taskZip(taskId) {
    const digest = await taskDigest(taskId)
    const mask = text => rt.redactSecrets?.(text) ?? text
    const json = value => mask(JSON.stringify(value, null, 2))
    const name = clip(flat(digest.item.title ?? digest.item.ask ?? 'task'), 30).replace(/[\\/:*?"<>|]/g, '_') || 'task'
    const files = [['task.json', json({ exportedAt: new Date().toISOString(), task: { ...digest.item, steps: undefined }, steps: digest.steps.map(entry => entry.view) })]]
    for (const [index, { view, detail, kept }] of digest.steps.entries()) {
      const events = kept === undefined ? [] : await eventsOf(kept).catch(() => [])
      const base = `steps/${String(index + 1).padStart(2, '0')}-${String(view.name ?? '').replace(/[\\/:*?"<>|]/g, '_')}`
      files.push([`${base}.json`, json({ step: view, detail: detail ?? null })])
      if (events.length > 0) files.push([`${base}.events.jsonl`, mask(events.map(event => JSON.stringify(event)).join('\n'))])
    }
    const review = state.qiaoReviews?.[taskId]
    if (review !== undefined) files.push(['review.md', mask(review.text)])
    files.push(['README.md', ['# 任务日志', '', '- task.json：这件事（名称、原话、从哪提的、起止时间）和每一步的概要（谁、负责什么、先后、状态、用时）。', '- steps/NN-名字.json：这一步交给它的话、过程（说的话、每次工具调用、用时、出错、停顿）、交回的话、交出的文件、用时统计。', '- steps/NN-名字.events.jsonl：这一步在会话里的原始事件，一行一个。', review !== undefined ? '- review.md：总结优化的结果。' : '', '', '密钥已遮掉。'].filter(line => line !== null).join('\n')])
    return { name, zip: zipSync(files.map(([path, data]) => [`${name}/${path}`, data])) }
  }
  async function serveTaskExport(request) {
    const url = new URL(request.url)
    try {
      const { name, zip } = await taskZip(url.searchParams.get('taskId') ?? '')
      const file = `${name}.zip`
      const ascii = file.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
      return new Response(zip, { status: 200, headers: { 'content-type': 'application/zip', 'content-length': String(zip.length), 'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file)}`, 'cache-control': 'no-store' } })
    } catch (error) {
      rt.warn('ds-bot: task export failed: %s', error?.message ?? error)
      return new Response(error?.message ?? 'Export failed', { status: error?.code === 'bot/stale' ? 404 : 500, headers: { 'cache-control': 'no-store' } })
    }
  }
  if (ctx.connection?.fetch?.register) {
    ctx.effect(() => ctx.connection.fetch.register({ path: TASK_EXPORT_ROUTE, methods: ['GET'], requestBody: 'buffered', fetch: serveTaskExport }), 'qiao: export one task of the task board')
    ctx.effect(() => publishRoutes({ [TASK_EXPORT_ROUTE]: serveTaskExport }), 'qiao: remote task export route')
  }
  rt.qiaoTaskZip = taskZip

  // ---------------------------------------------------------------------------
  // Acting on one step.

  const guard = () => {
    const readOnly = rt.readOnly?.()
    if (readOnly !== undefined) throw Object.assign(new Error(`Nothing can be changed now: ${readOnly}`), { code: 'bot/read-only' })
  }
  const stale = () => Object.assign(new Error('That step is over already'), { code: 'bot/stale' })
  const titleOf = taskId => clip(flat(works()[taskId]?.title ?? works()[taskId]?.ask ?? ''), 80)

  // The Bot that waits for a withdrawn step hears of it as it hears an answer, so it
  // goes on with the request: with what is there, or by telling the user what is missing.
  // Not as a reply to the withdrawn request itself: an answer to that wakes no one
  // (qiao/drop-queued.js).
  async function tellAbove(step, parent, text) {
    const above = works()[parent]
    if (above?.to === undefined || rt.botOf(above.to) === undefined) return
    await rt.deliver({ fromId: step.botId, toId: above.to, ...(above.root === true && above.session ? { sessionId: above.session } : {}), text, role: 'reply', work: parent })
      .catch(error => rt.warn('ds-bot: the stopped step %s not told to %s: %s', step.id, nameOf(above.to), error?.message ?? error))
  }

  rt.qiaoStopStep = async (taskId, stepId, reason = '') => {
    await rt.load()
    guard()
    const step = find(taskId, stepId)
    if (step === undefined || step.endedAt !== undefined) throw stale()
    const name = nameOf(step.botId) ?? ''
    if (step.kind === 'group') {
      const stopped = await rt.stopMemberWork?.(step.roomId, step.botId)
      end(step, 'stopped', Date.now(), 'stopped')
      return { stopped: stopped ? [name] : [] }
    }
    if (step.kind !== 'work' || works()[step.id] === undefined) throw stale()
    const parent = works()[step.id].parent
    markPending(step, 'stopped')
    const result = await rt.qiaoDropWorkTree?.(step.id, { stop: true, reason })
    if (works()[step.id] !== undefined) rt.dropWork(step.id)
    end(step, 'stopped', Date.now(), 'stopped')
    if (parent !== undefined) {
      const part = partOf(step)
      await tellAbove(step, parent, `[Qiao] The user stopped ${name}'s part of this request on the task board${part ? ` ("${part}")` : ''}, so no answer comes from ${name}. Do not hand that part out again unless the user asks. Go on with what is there, or tell the user what is missing now.${reason !== '' ? ` The user's reason: ${reason}` : ''}`)
    }
    liveSoon()
    return { stopped: result?.stopped ?? [] }
  }

  rt.qiaoRedoStep = async (taskId, stepId, text = '') => {
    await rt.load()
    guard()
    const step = find(taskId, stepId)
    const root = works()[taskId]
    if (step === undefined || step.kind !== 'work' || root?.root !== true) throw stale()
    const bot = rt.botOf(step.botId)
    const ask = String(text ?? '').trim() !== '' ? String(text).trim() : step.ask ?? ''
    if (bot === undefined || ask === '') throw stale()
    const from = rt.botOf(step.from) !== undefined ? step.from : root.to
    const parent = step.parent !== undefined && works()[step.parent] !== undefined ? step.parent : taskId
    const ran = step.endedAt === undefined
    if (works()[step.id] !== undefined) {
      markPending(step, 'stopped')
      await rt.qiaoDropWorkTree?.(step.id, { stop: true, reason: 'The user has this part done again.' })
      if (works()[step.id] !== undefined) rt.dropWork(step.id)
    }
    end(step, 'stopped', Date.now(), 'stopped')
    step.redone = true
    const id = randomUUID()
    rt.openWork(id, { from, to: bot.id, parent })
    const next = find(taskId, id)
    if (next !== undefined) Object.assign(next, { after: step.after ?? [], redoOf: step.id })
    try {
      await rt.deliver({ fromId: from, toId: bot.id, text: ask, files: ask === step.ask ? step.files ?? [] : [], role: 'request', steer: false, exchangeId: id })
    } catch (error) {
      rt.dropWork(id)
      throw error
    }
    // The Bot that waits for it knows a new answer is on its way, without a turn of its own.
    const lead = rt.botOf(works()[parent]?.to)
    if (lead !== undefined) {
      const note = `[Qiao] On the task board the user had ${bot.name} do its part of "${titleOf(taskId)}" again${ran ? ', and what it was doing was stopped' : ''}. Its new answer comes to you like any other reply and takes the place of what it handed back before; do not hand that part out yourself.`
      const agent = await rt.resolveAgent(works()[parent]?.session ?? rt.chatOf(lead.id)).catch(() => undefined)
      agent?.inject(createUserMessage({ content: [{ type: 'text', text: note }], source: { kind: STEP_STOPPED_KIND, form: 'snapshot', sections: [{ name: STEP_STOPPED_KIND, text: note }] } }))
    }
    save()
    liveSoon()
    return { id }
  }
}

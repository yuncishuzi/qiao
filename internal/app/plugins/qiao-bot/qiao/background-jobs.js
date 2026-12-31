// Background jobs of Bots (Bot spec §22.1, 2026-11-04): a Bot keeps talking while a long
// command runs.
//
// dsh already lets a command run in the background: bash's run_in_background, or a
// foreground command that runs past its timeout (120 s by default) moves there. The
// turn can end while it runs, the user can talk to the Bot meanwhile, and when the job
// settles dsh tells its Session ("background job … finished"): injected into a running
// turn's next step, or opening a turn on an idle Bot. Upstream ds-bot does not know of
// any of this: a Bot that started a job while working for another Bot ended its turn
// and "I started the tests" went back as its answer; the turn the job's end opened was
// taken for the user writing in its own chat; the page showed the Bot idle; and
// stopping the Bot left the job running.
//
// Here:
// - A turn that answers another Bot and ends while jobs of its Session still run holds
//   its answer (`state.qiaoHeldJobs`, so a restart does not lose it). The turn the
//   job's end opens takes that work up again (turns.js), and answers when nothing runs.
//   When the notice landed inside another turn instead, the work is handed back once
//   that turn ends and nothing runs.
// - Group members: rt.hasSubagents counts their jobs, so the round and the call batch
//   take a member at work in the background as still working (groups.js).
// - The page shows the job as what the Bot is doing; stopping a Bot kills its jobs and
//   tells whoever waited on held work.
// - Each turn of a Bot's own chat lists its jobs still running (qiao/turn-guide.js).
// - A Bot may not block on a job: job_output with wait, or a foreground command allowed
//   past FOREGROUND_MAX_MS, is refused with what to do instead. In the lab on 2026-11-04 a
//   Bot started `sleep 100` in the background and then waited on it with job_output for
//   98 s, although its Main Bot had told it not to; the user's question meanwhile only
//   reached it when the wait was over (a steer waits for the running tool call).
// - A job that serves (2026-11-06, Bot spec §26): a dev or preview server, a watcher. The
//   host tells it from what it sees (qiao/serving.js): a port the job's command or output
//   names answers on this computer, or it says it watches for changes. Such a job stops
//   counting as work: no answer is held for it (work held for it goes back at once), a
//   group's round, call batch and posted work do not wait on it, and the page does not
//   show the Bot at work on it. It is still the Bot's: stopping the Bot stops it, and
//   other Bots read that it is left running. leave_running declares one the host cannot
//   tell (a server on a socket file, a queue worker).
import { defineTool } from '../src/dsh/dsh-tools.js'
import { output } from '../src/host/tools.js'
import { RESUME_DELAY_MS } from '../src/host/resume.js'
import { OUTPUT_READ_MAX, servingReason } from './serving.js'
import { ruleValue } from './rules.js'
import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

export const JOBS_NOTE = 'your background work finished'
export const JOBS_KIND = 'tool-jobs'
export const FOREGROUND_MAX_MS = 120_000
// A Bot refused twice in one turn for waiting on its job (rule packs design §20.2-15, 甲 31 times): with the
// light framework on, the host ends that turn at its next step (the pre-step's reject, as a part switch
// does) and says so in its chat; the job's end wakes it as ever, and the answer it owes is held till then.
/** The line in the Bot's chat when the host ended its turn for it. Pure. */
const noLongForeground = ms => `Bots run a command that may take longer than ${ms / 60_000} minutes with run_in_background, so they can still be talked to while it runs. Run it again that way, then end your turn; you are told when it finishes.`
export const NO_LONG_FOREGROUND = noLongForeground(FOREGROUND_MAX_MS)
// A Bot sleeps in the foreground at most this long: enough for a server to come up, not to
// wait on other Bots. In the lab on 2026-11-06 a Main Bot posted work to a group and then
// ran `sleep 90; ls todo` in its own chat to wait for it, holding its turn open; it reported
// from there, and again when the work's end was told.
export const FOREGROUND_SLEEP_MAX_S = 15
const noSleepWait = seconds => `Bots do not sleep to wait: Qiao tells you in this conversation when work you handed on comes back, when the group's work ends or waits for the user, and when a background job of yours finishes. End your turn now. To give something you started a moment (a server coming up), sleep at most ${seconds} seconds.`
export const NO_SLEEP_WAIT = noSleepWait(FOREGROUND_SLEEP_MAX_S)
// The longest `sleep` a shell command runs, in seconds (`sleep 90`, `sleep 1.5m`, `sleep 2m`).
export function longestSleep(command) {
  let longest = 0
  for (const match of String(command ?? '').matchAll(/(?:^|[;&|(\s])sleep\s+(\d+(?:\.\d+)?)([smh]?)\b/g)) {
    const seconds = Number(match[1]) * ({ m: 60, h: 3600 }[match[2]] ?? 1)
    if (seconds > longest) longest = seconds
  }
  return longest
}
export const LEAVE_RUNNING_TOOL = 'leave_running'
// How often and how long a running job is looked at for serving: CLASSIFY_FIRST_MS after it
// first prints (a server says where it listens at once), then at most once per
// CLASSIFY_GAP_MS, for its first CLASSIFY_FOR_MS.
export const CLASSIFY_FIRST_MS = 200
export const CLASSIFY_GAP_MS = 1500
export const CLASSIFY_FOR_MS = 10 * 60 * 1000
const RUNNING = new Set(['running', 'stopping'])
// A job that has printed nothing this long is marked on the page and in what the Main Bot
// hears of the group's work: it may be stuck (2026-11-08, a test run hung after its last
// line). The page's job list shows the last JOB_TAIL_LINES lines of its output.
export const JOB_QUIET_MS = 10 * 60 * 1000
export const JOB_TAIL_LINES = 12
// The Bot that started a job hears when it has been quiet this long, and again at each later
// mark while it stays quiet (2026-11-08): the page only marked a stuck job, nothing ended it,
// and whoever waited on it waited for good. The Bot looks and decides itself whether to stop it.
const JOB_TAIL_BYTES = 8 * 1024

// The file a shell command sends its output to (2026-11-08): 小满 ran
// `bash scripts/dsh-compat.sh > /tmp/compat.log 2>&1` in the background, so the job printed
// nothing, the page said "no output yet" all along and would have called it stuck after 10
// minutes. The page reads that file instead: its last lines, and its change time as when the
// job last printed. stdout's file before stderr's; /dev/* and `>&2` are no files. A relative
// path is taken from the last `cd <absolute dir>` before it, else not followed. Absolute
// path, or undefined.
export function redirectTarget(command) {
  const text = String(command ?? '')
  const found = []
  for (const match of text.matchAll(/(?:^|[^<>&\d\w])(\d|&)?>>?(?!&)\s*("[^"]+"|'[^']+'|[^\s;&|<>()]+)/g)) {
    const fd = match[1] ?? '1'
    let path = match[2].replace(/^(["'])(.*)\1$/, '$2')
    if (path === '' || path.startsWith('/dev/')) continue
    if (path === '~' || path.startsWith('~/')) path = join(homedir(), path.slice(1))
    else if (path.startsWith('$HOME/')) path = join(homedir(), path.slice(6))
    if (path.includes('$') || path.includes('`')) continue
    if (!isAbsolute(path)) {
      const cds = [...text.slice(0, match.index).matchAll(/(?:^|[;&|(]\s*|\s)cd\s+("[^"]+"|'[^']+'|[^\s;&|<>()]+)/g)]
      const dir = cds.length > 0 ? cds[cds.length - 1][1].replace(/^(["'])(.*)\1$/, '$2') : undefined
      if (dir === undefined || !isAbsolute(dir)) continue
      path = join(dir, path)
    }
    found.push({ fd, path })
  }
  return (found.find(item => item.fd !== '2') ?? found[0])?.path
}

/** 助理开始一直盯着的确认卡等多久：比 desktop 工具一次调用的上限（10 分钟）短，没人点就当「不用了」。 */
export const WATCH_CONFIRM_MS = 5 * 60_000
/** 点了「开始」以后多久内要起好监听：确认到起 job 只隔一次找窗口，一分钟足够。 */
const WATCH_PASS_MS = 60_000

export function install(rt) {
  const { ctx, state } = rt
  const registry = () => ctx.get?.('jobs')

  // The jobs a Session owns that have not settled.
  const runningJobs = (sessionId) => {
    if (typeof sessionId !== 'string') return []
    try {
      return (registry()?.list?.(sessionId) ?? []).filter(job => job?.owner === sessionId && RUNNING.has(job.status))
    } catch {
      return []
    }
  }
  rt.qiaoRunningJobs = runningJobs

  // Jobs declared left running (leave_running): job id → { sessionId, at }. Entries of jobs
  // no longer running go at the next declaration and at start-up.
  // Read without writing; a declaration or a finding writes it (serve()).
  const services = () => state.qiaoServices ?? {}
  const serve = (jobId, entry) => { (state.qiaoServices ??= {})[jobId] = entry }
  // Process-local only. A restarted registry can issue the same job id.
  // Never classify a desktop job by its label, application name or model input.
  const watches = new Map()
  const watchOf = job => {
    const watch = watches.get(job.id)
    return watch && job.kind === 'desktop' && job.owner === watch.sessionId && job.startedAt === watch.startedAt ? watch : undefined
  }
  const isService = job => watchOf(job) !== undefined || services()[job.id]?.sessionId === job.owner
  // 助理开始一直盯着之前的确认（用户 12-19：不靠猜用户的话，出确认卡，点一下开始）。
  // - 只在助理当前的私聊里出卡（宿主自己的卡，src/host/approvals.js，同对外动作卡，kind 'watch'），写明盯哪个应用、
  //   哪个窗口、多久，按钮「不用了」「开始」；
  // - 只有本机用户点的才算：群里的同事只能答自己发起的那类卡（qiao/room-members.js memberApprovals），
  //   助理自己没有答卡的工具，"always allow" 也不给这类卡（qiao/approval-rules.js alwaysOf 跳过 outward）；
  // - WATCH_CONFIRM_MS 内没人点算「不用了」，用户停下这一轮卡跟着收回；
  // - 点了「开始」给这张卡发一个 token（记一次通行），desktop 起好 job 后带着它用 bindWatchJob 用掉：一张卡只起一个监听，
  //   同一个私聊里同时出的另一张卡也用不了它，停了以后助理不能自己重开。
  // 回 { answer: 'started' | 'declined' | 'unavailable', token? }。
  const watchChat = (sessionId) => {
    const botId = typeof sessionId === 'string' ? rt.chatOwners.get(sessionId) : undefined
    return typeof botId === 'string' && rt.chatOf(botId) === sessionId && rt.botOf(botId) && !rt.groupOwners.has(sessionId) ? botId : undefined
  }
  const watchPasses = new Map()
  rt.confirmWatch = async ({ sessionId, text, signal } = {}) => {
    const botId = watchChat(sessionId)
    if (botId === undefined || typeof rt.askUserApproval !== 'function' || typeof text?.zh !== 'string' || text.zh.trim() === '') return { answer: 'unavailable' }
    const timer = AbortSignal.timeout(WATCH_CONFIRM_MS)
    let outcome
    try {
      outcome = await rt.askUserApproval({
        agent: { id: sessionId, session: { id: sessionId } },
        toolName: 'desktop',
        qiaoOutward: { kind: 'watch' },
        reason: String(text.en ?? text.zh).slice(0, 500),
        displayReason: { zh: text.zh.slice(0, 500), en: String(text.en ?? text.zh).slice(0, 500) },
        signal: signal ? AbortSignal.any([signal, timer]) : timer,
      })
    } catch {
      return { answer: 'declined' }
    }
    if (outcome === 'unavailable') return { answer: 'unavailable' }
    if (outcome !== 'allowed-once' || signal?.aborted || watchChat(sessionId) !== botId) return { answer: 'declined' }
    const token = randomUUID()
    for (const [key, pass] of watchPasses) if (pass.until < Date.now()) watchPasses.delete(key)
    watchPasses.set(token, { sessionId, botId, until: Date.now() + WATCH_PASS_MS })
    return { answer: 'started', token }
  }
  rt.bindWatchJob = ({ sessionId, jobId, token } = {}) => {
    const botId = watchChat(sessionId)
    const pass = typeof token === 'string' ? watchPasses.get(token) : undefined
    if (botId === undefined || pass === undefined || pass.sessionId !== sessionId || pass.botId !== botId || pass.until < Date.now()) return false
    const job = runningJobs(sessionId).find(item => item.id === jobId)
    if (!job || job.status !== 'running' || job.kind !== 'desktop' || watches.has(job.id)) return false
    // 所有检查都过了才用掉这次确认。
    watchPasses.delete(token)
    watches.set(job.id, { sessionId, botId, startedAt: job.startedAt })
    rt.qiaoLive?.()
    return true
  }
  // The jobs that count as the Session's work: running, and not left running.
  const workJobs = sessionId => runningJobs(sessionId).filter(job => !isService(job))
  rt.qiaoWorkJobs = workJobs

  // When each job last printed (its start until it does), from dsh's output events: job id
  // → ms. dsh keeps the output but not when it came. Ids start over with a restart, which
  // ends every job too.
  const printedAt = new Map()
  // The file a bash job writes its output to (redirectTarget), when it changed since the job
  // started: { path, at } with `at` its change time in ms.
  const outputFile = (job) => {
    if (job?.kind !== 'bash') return undefined
    const path = redirectTarget(job.label)
    if (path === undefined) return undefined
    try {
      const at = statSync(path).mtimeMs
      // Written by an earlier run, not yet by this one (a second's slack for coarse clocks).
      return at + 1000 >= (job.startedAt ?? 0) ? { path, at } : { path }
    } catch {
      // No such file: not a redirect after all (`a->b` in a quoted string), or not made yet.
      return undefined
    }
  }
  const lastPrinted = job => Math.max(printedAt.get(job.id) ?? 0, outputFile(job)?.at ?? 0, job.startedAt ?? 0) || Date.now()
  // How long a job that counts as work has printed nothing, when that is JOB_QUIET_MS or more.
  const quietFor = (job) => {
    if (isService(job)) return undefined
    const quiet = Date.now() - lastPrinted(job)
    return quiet >= JOB_QUIET_MS ? quiet : undefined
  }
  rt.qiaoJobQuietMs = (jobId, sessionId) => {
    const job = runningJobs(sessionId).find(item => item.id === jobId)
    return job === undefined ? undefined : quietFor(job)
  }

  // A long command or sleep in the foreground goes up to its safety value (qiao/rules.js).
  ctx.tools.guard((exec) => {
    const sessionId = exec.agent?.session?.id ?? exec.agent?.id
    if (!rt.isBotSession?.(sessionId)) return undefined
    const longest = ruleValue(state, 'H-no-long-foreground')
    if (exec.name === 'bash' && exec.arguments?.run_in_background !== true && Number(exec.arguments?.timeoutMs) > longest) return noLongForeground(longest)
    const sleep = ruleValue(state, 'H-no-sleep')
    if (exec.name === 'bash' && exec.arguments?.run_in_background !== true && longestSleep(exec.arguments?.command) > sleep) return noSleepWait(sleep)
    return undefined
  })
  rt.qiaoHasJobs = sessionId => workJobs(sessionId).length > 0

  // What a Session left at work in the background when its turn ended, in one place for
  // everything that asks (Bot spec §26.4): the round and the call batch (groups.js, through
  // rt.hasSubagents) and work posted into a group (qiao/group-work.js, which passes
  // `since`, the post, so a job from before it is not that work). Jobs left running do not
  // count; DSH subagents do, while they run.
  rt.qiaoSeatBackground = (sessionId, since) => ({
    jobs: workJobs(sessionId).filter(job => since === undefined || !(job.startedAt < since)),
    subagents: rt.subagentCount?.(sessionId) ?? 0,
  })

  ctx.tools.register(defineTool({
    name: LEAVE_RUNNING_TOOL,
    description: 'Declare a background job of yours as meant to stay up, not work you wait on, when Qiao cannot tell by itself (it does for a server listening on a local port and a watcher that says so). Then your answer is not held for it, your group does not wait on it, and you are not shown at work on it. It keeps running until you kill it with job_kill or you are stopped.',
    parameters: {
      job_id: { type: 'string', required: true, description: 'The id of the background job, as run_in_background returned it' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const sessionId = exec.agent?.session?.id ?? exec.agent?.id
      if (!rt.isBotSession?.(sessionId)) return 'Only Bots on the team can use leave_running.'
      const id = String(args.job_id ?? '').trim()
      const job = runningJobs(sessionId).find(item => item.id === id)
      if (job === undefined) {
        const ids = runningJobs(sessionId).map(item => item.id)
        return ids.length > 0 ? `No running job ${id} of yours. Yours: ${ids.join(', ')}.` : 'You have no background job running.'
      }
      for (const [jobId, entry] of Object.entries(services())) {
        if (!runningJobs(entry.sessionId).some(item => item.id === jobId)) delete services()[jobId]
      }
      serve(id, { sessionId, at: Date.now() })
      await rt.save()
      rt.qiaoLive?.()
      rt.qiaoGroupJobChanged?.(sessionId)
      // Work held for jobs that now all count as left running is handed back at the turn's end.
      return `${job.label ?? id} is left running; nothing waits on it any more. Kill it with job_kill when it is no longer needed.`
    },
  }))

  // sessionId → [trigger info] whose answer waits for the Session's jobs.
  const held = () => (state.qiaoHeldJobs ??= {})
  const save = () => void rt.save().catch(error => rt.warn('ds-bot: held background work not saved: %s', error))

  // turns.js, at the end of a turn that answers `info`: hold the answer while jobs run that
  // this work started — in this turn (`since` its start), or before, when the turn goes on
  // with work held for them (`resumed`). Another request answered while a job runs, such
  // as "what are you doing?", is answered at once.
  rt.qiaoHoldForJobs = (sessionId, info, { since, resumed = false } = {}) => {
    if (info === undefined) return false
    const jobs = workJobs(sessionId)
    if (!jobs.some(job => resumed || since === undefined || (job.startedAt ?? 0) >= since)) return false
    const list = held()[sessionId] ?? []
    if (!list.some(entry => entry.exchangeId === info.exchangeId)) held()[sessionId] = [...list, info]
    save()
    rt.qiaoLive?.()
    return true
  }

  // Whether the answer of work `work` waits for the Session's jobs (qiao/waits-user.js: the turn
  // a card's answer opens on it holds the answer for them too).
  rt.qiaoHeldForWork = (sessionId, work) => (held()[sessionId] ?? []).some(info => rt.workOf?.(info) === work)

  // Work that ended otherwise (qiao/waits-user.js): nothing waits for the jobs on its behalf any
  // more; they run on.
  rt.qiaoUnholdJobs = (sessionId, work) => {
    const list = held()[sessionId] ?? []
    const left = list.filter(info => rt.workOf?.(info) !== work)
    if (left.length === list.length) return
    if (left.length > 0) held()[sessionId] = left
    else delete held()[sessionId]
    save()
  }

  // turns.js, when a job's notice opens a turn: the work that turn goes on with.
  rt.qiaoTakeHeld = (sessionId) => {
    const list = held()[sessionId] ?? []
    if (list.length === 0) return undefined
    const [first, ...rest] = list
    if (rest.length > 0) held()[sessionId] = rest
    else delete held()[sessionId]
    save()
    return first
  }

  const handBack = (sessionId, info, text) => rt.deliver({
    ...(info.senderSessionId ? { fromId: info.senderSessionId } : {}),
    // A note of Qiao's own stays one (src/host/delivery.js `byHost`).
    ...(info.byHost === true ? { byHost: true } : {}),
    toId: rt.selfOf(sessionId),
    sessionId,
    role: info.role,
    ...(info.roomId ? { roomId: info.roomId } : {}),
    ...(info.exchangeId ? { exchangeId: info.exchangeId } : {}),
    ...(info.work ? { work: info.work } : {}),
    ...(info.audience ? { audience: info.audience } : {}),
    ...(info.askedBy ? { askedBy: info.askedBy } : {}),
    ...(info.senderRoomId ? { fromRoomId: info.senderRoomId } : {}),
    note: JOBS_NOTE,
    retried: true,
    text,
  })

  // turns.js, after any turn of the Session ends: work still held while nothing runs had
  // its notice read by another turn, so it is handed back to be finished now.
  rt.qiaoJobsTurnEnded = (sessionId) => {
    if (workJobs(sessionId).length > 0 || (held()[sessionId] ?? []).length === 0) return
    const list = held()[sessionId]
    delete held()[sessionId]
    save()
    for (const info of list) {
      void handBack(sessionId, info, 'Your background work for this has finished (its notice came during another task). Read its output with job_output, finish this work, and give your answer.')
        .catch(error => rt.warn('ds-bot: handing back work after its background job failed: %s', error))
    }
  }

  // Work held for jobs that no longer count (one turned out to serve) goes back now, when
  // the Session is not in a turn; otherwise the turn's end hands it back (above).
  const releaseServed = (sessionId, job, reason) => {
    if (rt.live.get(sessionId)?.turn !== undefined || workJobs(sessionId).length > 0) return
    const list = held()[sessionId] ?? []
    if (list.length === 0) return
    delete held()[sessionId]
    save()
    for (const info of list) {
      void handBack(sessionId, info, `Your background job ${job.label ?? job.id} serves (${reason}), so it is left running and nothing waits on it. Finish this work and give your answer; say that it keeps running.`)
        .catch(error => rt.warn('ds-bot: handing back work held for a server failed: %s', error))
    }
  }

  // Looks at a running job for serving (qiao/serving.js) after it prints; the answer is
  // kept in qiaoServices with `auto`, so it holds over the turn notes and the page.
  const looks = new Map()
  const looked = new Set()
  const classify = async (job) => {
    if (!RUNNING.has(job.status) || isService(job) || typeof job.owner !== 'string') return
    let output = ''
    try {
      const read = registry()?.readAt?.(job.id, 0, job.owner)
      output = (read?.chunks ?? []).map(chunk => chunk.text ?? '').join('').slice(0, OUTPUT_READ_MAX)
    } catch {
      return
    }
    const reason = await servingReason({ output, command: job.label ?? '' }).catch(() => undefined)
    if (reason === undefined || !runningJobs(job.owner).some(item => item.id === job.id) || isService(job)) return
    serve(job.id, { sessionId: job.owner, at: Date.now(), auto: true, reason })
    void rt.save().catch(error => rt.warn('ds-bot: a server job not saved: %s', error))
    rt.qiaoLive?.()
    rt.qiaoGroupJobChanged?.(job.owner)
    releaseServed(job.owner, job, reason)
  }
  // `printed`: an output event; the first one is looked at at once, the rest are spaced.
  const lookSoon = (job, printed = false) => {
    if (job === undefined || typeof job.owner !== 'string' || !rt.isBotSession?.(job.owner) || isService(job)) return
    if (Date.now() - (job.startedAt ?? Date.now()) > CLASSIFY_FOR_MS) return
    const first = printed && !looked.has(job.id)
    if (printed) looked.add(job.id)
    if (looks.has(job.id)) {
      if (!first) return
      clearTimeout(looks.get(job.id))
      looks.delete(job.id)
    }
    const timer = setTimeout(() => {
      looks.delete(job.id)
      const current = runningJobs(job.owner).find(item => item.id === job.id)
      if (current !== undefined) void classify(current).catch(error => rt.warn('ds-bot: job %s not looked at: %s', job.id, error))
    }, first ? CLASSIFY_FIRST_MS : CLASSIFY_GAP_MS)
    timer.unref?.()
    looks.set(job.id, timer)
  }
  rt.qiaoLookAtJob = lookSoon
  ctx.effect(() => () => {
    for (const timer of looks.values()) clearTimeout(timer)
    looks.clear()
  }, 'ds-bot: serving jobs')

  // Stopping. A Session is busy while its turn or one of its jobs runs.
  rt.qiaoBusy = sessionId => rt.live.get(sessionId)?.turn !== undefined || runningJobs(sessionId).length > 0
  // What a stop ended, as the host saw it: whose job, how long it had run, how much it had
  // printed. The stop tools hand these facts to the Bot that stopped (qiao/drop-queued.js,
  // qiao/stop-group.js). In the lab on 2026-11-06 a Main Bot told the user the tests "never
  // got going" when the loop had run half a minute.
  const stoppedLog = []
  const outputLines = (job) => {
    try {
      const read = registry()?.readAt?.(job.id, 0, job.owner)
      const text = (read?.chunks ?? []).map(chunk => chunk.text ?? '').join('')
      return text === '' ? 0 : text.split('\n').filter(line => line.trim() !== '').length
    } catch {
      return undefined
    }
  }
  const killJob = (sessionId, job) => {
    const lines = outputLines(job)
    try { registry()?.kill?.(job.id, sessionId, 'stopped by the user') } catch (error) { rt.warn('ds-bot: background job %s not stopped: %s', job.id, error) }
    stoppedLog.push({ at: Date.now(), sessionId, botId: rt.selfOf?.(sessionId), label: String(job.label ?? job.kind ?? job.id), ranMs: Date.now() - (job.startedAt ?? Date.now()), ...(lines !== undefined ? { lines } : {}) })
    while (stoppedLog.length > 50) stoppedLog.shift()
  }
  rt.qiaoCheckWatchOwners = (all = false) => {
    for (const [id, { sessionId, botId }] of watches) {
      if (!all && rt.chatOwners.get(sessionId) === botId && rt.botOf(botId) && rt.chatOf(botId) === sessionId && !rt.groupOwners.has(sessionId)) continue
      const job = runningJobs(sessionId).find(item => item.id === id && watchOf(item))
      if (job) killJob(sessionId, job)
      watches.delete(id)
    }
  }
  const kill = (sessionId) => {
    for (const job of runningJobs(sessionId)) killJob(sessionId, job)
  }

  // The page's list of a Bot's background jobs (Bot spec §30, 2026-11-08). 小满's full test
  // run hung in its group for 14 minutes after its last line; the page only said "running
  // in the background", the user asked why it took so long, and the Main Bot found out with
  // `ps` and the log file. Each job shows how long it has run, how long since it last
  // printed and its last lines, and can be stopped on its own.
  // Its Sessions: the Bot's own chat and its seats in groups.
  const sessionsOfBot = botId => [...new Set([rt.chatOf?.(botId), ...(rt.groupSessionsOf?.(botId) ?? [])])].filter(id => typeof id === 'string')
  const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g
  const tidy = text => text.replace(ANSI, '').replace(/\r(?!\n)/g, '\n').split('\n').map(line => line.trimEnd()).filter(line => line !== '').slice(-JOB_TAIL_LINES).map(line => (line.length > 300 ? `${line.slice(0, 300)}…` : line))
  const fileTail = (path) => {
    let fd
    try {
      fd = openSync(path, 'r')
      const size = statSync(path).size
      const length = Math.min(size, JOB_TAIL_BYTES)
      const buffer = Buffer.alloc(length)
      readSync(fd, buffer, 0, length, size - length)
      const text = buffer.toString('utf8')
      // Read from the middle of the file: its first line is cut.
      return tidy(size > length ? text.slice(text.indexOf('\n') + 1) : text)
    } catch {
      return []
    } finally {
      if (fd !== undefined) try { closeSync(fd) } catch { /* gone */ }
    }
  }
  const tailOf = (job) => {
    const file = outputFile(job)
    if (file?.at !== undefined) {
      const lines = fileTail(file.path)
      if (lines.length > 0) return lines
    }
    try {
      const total = Number(job.output?.total) || 0
      const read = registry()?.readAt?.(job.id, Math.max(0, total - JOB_TAIL_BYTES), job.owner)
      const text = (read?.chunks ?? []).map(chunk => chunk.text ?? '').join('')
      return tidy(text)
    } catch {
      return []
    }
  }
  rt.qiaoBotJobs = (botId) => {
    const now = Date.now()
    return sessionsOfBot(botId).flatMap((sessionId) => {
      const owner = rt.groupOwners.get(sessionId)
      return runningJobs(sessionId).map((job) => {
        const service = watchOf(job) ?? (isService(job) ? services()[job.id] : undefined)
        const file = outputFile(job)
        return {
          id: job.id,
          label: String(job.label ?? job.kind ?? job.id),
          kind: job.kind,
          startedAt: job.startedAt ?? now,
          quietMs: Math.max(0, now - lastPrinted(job)),
          tail: tailOf(job),
          // Whether it has printed at all: before that quietMs counts from its start, which
          // the page must not read as "just printed".
          printed: printedAt.has(job.id) || file?.at !== undefined,
          // Its output goes to this file, which the page reads instead.
          ...(file ? { file: file.path } : {}),
          ...(service ? { service: service.reason ?? true } : {}),
          ...(owner ? { roomId: owner.roomId, roomName: rt.roomOf(owner.roomId)?.name ?? '' } : {}),
        }
      })
    }).sort((a, b) => a.startedAt - b.startedAt)
  }
  // One job of the Bot's, stopped by the user. Its end reaches the Bot as any job's end does,
  // so work held for it goes on and the Bot hears it was stopped.
  rt.qiaoStopJob = (botId, jobId) => {
    for (const sessionId of sessionsOfBot(botId)) {
      const job = runningJobs(sessionId).find(item => item.id === jobId)
      if (job === undefined) continue
      killJob(sessionId, job)
      rt.qiaoLive?.()
      return true
    }
    return false
  }
  // The jobs stopped since `since`, in a line for the stopping Bot, or ''.
  rt.qiaoStoppedJobsText = (since) => {
    const entries = stoppedLog.filter(entry => entry.at >= since)
    if (entries.length === 0) return ''
    const span = ms => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`)
    const one = entry => `${rt.botOf(entry.botId)?.name ?? 'a Bot'}: ${entry.label.length > 80 ? `${entry.label.slice(0, 80)}…` : entry.label} (had run ${span(entry.ranMs)}${entry.lines !== undefined ? `, printed ${entry.lines} line${entry.lines === 1 ? '' : 's'}` : ''})`
    return `Background jobs stopped: ${entries.map(one).join('; ')}.`
  }
  // Its jobs and the work held for them, which the caller answers for; returns that work.
  rt.qiaoKillJobs = (sessionId) => {
    kill(sessionId)
    const list = held()[sessionId] ?? []
    if (list.length > 0) {
      delete held()[sessionId]
      save()
    }
    return list
  }
  // One piece of work withdrawn (qiao/drop-queued.js): what was held for it goes, and the
  // jobs with it once nothing else waits on them. Whether anything was held for it.
  rt.qiaoDropHeld = (sessionId, work) => {
    const list = held()[sessionId] ?? []
    const left = list.filter(info => rt.workOf?.(info) !== work)
    if (left.length === list.length) return false
    if (left.length > 0) held()[sessionId] = left
    else {
      delete held()[sessionId]
      kill(sessionId)
    }
    save()
    return true
  }
  // The whole Session: its turn, its jobs, and whoever waited on held work hears.
  rt.qiaoStopSession = async (sessionId) => {
    const list = rt.qiaoKillJobs(sessionId)
    if (rt.live.get(sessionId)?.turn !== undefined) {
      const agent = await rt.resolveAgent(sessionId).catch(() => undefined)
      agent?.cancel({ kind: 'hook', reason: 'ds-bot/stopped' })
    }
    const name = rt.botOf(rt.selfOf(sessionId))?.name ?? 'The other Bot'
    for (const info of list) rt.qiaoTellSender?.(sessionId, info, `${name} was stopped before it could answer your message.`)
  }

  // What the page shows: a Bot whose only work is a background job is at work on it, and
  // whether one of those jobs has printed nothing for JOB_QUIET_MS (`quietMin`).
  const quietMin = (sessionId) => {
    const longest = Math.max(0, ...workJobs(sessionId).map(job => quietFor(job) ?? 0))
    return longest > 0 ? { quietMin: Math.floor(longest / 60_000) } : {}
  }
  const view = rt.workView
  rt.workView = () => {
    const bots = view()
    for (const sessionId of [...rt.chatOwners.keys(), ...rt.groupOwners.keys()]) {
      const job = workJobs(sessionId).at(-1)
      if (job === undefined) continue
      const owner = rt.groupOwners.get(sessionId)
      const botId = owner?.botId ?? rt.chatOwners.get(sessionId)
      if (botId === undefined || bots[botId] !== undefined) continue
      bots[botId] = { since: job.startedAt ?? Date.now(), tool: 'bash', background: true, ...(job.label ? { note: String(job.label).slice(0, 120) } : {}), ...(owner ? { roomId: owner.roomId } : {}), ...quietMin(sessionId) }
    }
    return bots
  }
  // Who is at work in each group: a member whose turn there ended while its job runs is
  // still at it (the group's status, and a request that went to the group stays open,
  // qiao/flow.js). Before 2026-11-06 only the turn counted here, and the task card closed
  // the request two minutes after the member handed the work to a background job.
  const roomView = rt.roomWorkView
  if (typeof roomView === 'function') {
    rt.roomWorkView = () => {
      const rooms = roomView()
      for (const sessionId of rt.groupOwners.keys()) {
        const job = workJobs(sessionId).at(-1)
        const owner = rt.groupOwners.get(sessionId)
        if (job === undefined || owner === undefined || rooms[owner.roomId]?.some(item => item.botId === owner.botId)) continue
        // The latest start: whether any of it began after a given post (qiao/flow.js).
        const since = Math.max(...workJobs(sessionId).map(item => item.startedAt ?? Date.now()))
        rooms[owner.roomId] = [...(rooms[owner.roomId] ?? []), { botId: owner.botId, since, tool: 'bash', background: true, ...(job.label ? { note: String(job.label).slice(0, 120) } : {}), ...quietMin(sessionId) }]
      }
      return rooms
    }
  }
  const activity = rt.activityView
  rt.activityView = () => {
    const merged = activity()
    for (const sessionId of [...rt.chatOwners.keys(), ...rt.groupOwners.keys()]) {
      if (workJobs(sessionId).length === 0) continue
      const botId = rt.groupOwners.get(sessionId)?.botId ?? rt.chatOwners.get(sessionId)
      if (botId !== undefined) merged[botId] ??= 'working'
    }
    return merged
  }

  // What other Bots read of it (list_bots, message_bot): a Bot whose turn ended while its
  // job runs is not idle. In the lab a Main Bot told the user a Bot was idle and done
  // while its 100-second build ran.
  const status = rt.statusOf
  if (typeof status === 'function') {
    rt.statusOf = (botId, ...rest) => {
      const base = status(botId, ...rest)
      const sessions = [...new Set([rt.chatOf(botId), ...(rt.groupSessionsOf?.(botId) ?? [])])]
      const jobs = sessions.flatMap(sessionId => runningJobs(sessionId))
      if (jobs.length === 0) return base
      const minutes = job => Math.max(1, Math.round((Date.now() - (job.startedAt ?? Date.now())) / 60_000))
      const quiet = job => (quietFor(job) === undefined ? '' : `, no output for ${Math.floor(quietFor(job) / 60_000)} min`)
      const line = `running in the background: ${jobs.map(job => `${job.label ?? job.kind} (${isService(job) ? `left running${services()[job.id]?.reason ? `, ${services()[job.id].reason}` : ''}` : `${minutes(job)} min so far${quiet(job)}`})`).join('; ')}; it can be talked to meanwhile`
      return base === 'idle' || base === undefined || base === '' ? line : `${base}; ${line}`
    }
  }

  // The page hears when a job starts or ends. The jobs service may come up after this
  // plugin, so the subscription is made on first use and again until it holds.
  let unsubscribe
  const subscribe = () => {
    if (unsubscribe !== undefined) return
    const jobs = registry()
    if (typeof jobs?.events?.subscribe !== 'function') return
    const subscription = jobs.events.subscribe({ owners: 'scope' }, (event) => {
      const owner = event?.job?.owner
      // An output event names the job by id and owner only.
      if (event?.type === 'started') lookSoon(event.job)
      else if (event?.type === 'output' && typeof event.owner === 'string') {
        // A job that was quiet long enough to be marked prints again: the page drops the mark.
        const job = runningJobs(event.owner).find(item => item.id === event.id)
        const was = job === undefined ? undefined : lastPrinted(job)
        printedAt.set(event.id, Date.now())
        lookSoon(job, true)
        if (was !== undefined && Date.now() - was >= JOB_QUIET_MS) rt.qiaoLive?.()
      } else if (event?.type === 'settled' && event.job?.id !== undefined) {
        printedAt.delete(event.job.id)
        if (watchOf(event.job)) watches.delete(event.job.id)
      }
      if (owner !== undefined && (rt.chatOwners.has(owner) || rt.groupOwners.has(owner))) rt.qiaoLive?.()
      if (owner !== undefined && rt.groupOwners.has(owner)) rt.qiaoGroupJobChanged?.(owner)
    })
    unsubscribe = typeof subscription === 'function' ? subscription : () => subscription?.unsubscribe?.()
  }
  ctx.on('session/event', () => subscribe())
  ctx.effect(() => {
    subscribe()
    return () => {
      rt.qiaoCheckWatchOwners(true)
      try { unsubscribe?.() } catch { /* already gone */ }
      unsubscribe = undefined
    }
  }, 'ds-bot: background jobs feed')

  // A restart ends every job, so work held for one is handed back once Qiao is up.
  ctx.effect(() => {
    const timer = setTimeout(() => {
      void rt.load().then(() => {
        let changed = false
        // Jobs left running ended with the restart too, and job ids start over.
        for (const [jobId, entry] of Object.entries(services())) {
          if (runningJobs(entry.sessionId).some(job => job.id === jobId)) continue
          delete services()[jobId]
          changed = true
        }
        for (const [sessionId, list] of Object.entries(held())) {
          if (workJobs(sessionId).length > 0) continue
          delete held()[sessionId]
          changed = true
          for (const info of list ?? []) {
            void handBack(sessionId, info, 'Qiao restarted while your background work for this was running, so it stopped. Check what it got done, run what is still needed, and give your answer.')
              .catch(error => rt.warn('ds-bot: handing back work after a restart failed: %s', error))
          }
        }
        if (changed) save()
      }).catch(error => rt.warn('ds-bot: held background work not picked up: %s', error))
    }, RESUME_DELAY_MS)
    return () => clearTimeout(timer)
  }, 'ds-bot: held background work after a restart')
}

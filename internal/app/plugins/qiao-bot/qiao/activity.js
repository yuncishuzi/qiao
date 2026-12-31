// One recent memory for a Bot across its conversations, and no release done twice.
// A Bot speaks from its own chat and from one Session per group, and none of them sees
// the others. On 2026-11-02 the Main Bot's group Session ran the 0.1.14 release after
// the user said "直接发布" there, while its own chat, told to have the release Bot do
// it, handed out the same release again; the release Bot, seeing everyone idle a
// minute later, guessed the user had run it by hand.
//
// - The activity log (ACTIVITY_FILE beside the team, one line per entry, for the whole
//   team): what the user said and where (`said`, the first SAID_MAX characters), the
//   calls that cannot be taken back or reach outside (`action`: releases, pushes,
//   deletes, connector sends, team actions, remember/forget) and how they ended
//   (`end`, also for a background job when its result is read), and each turn's end
//   (`turn`). Only what the host sees: the commands that ran, the user's own words,
//   never a summary a model wrote. Kept KEEP_MS, at most KEEP_ENTRIES.
// - What a Session hears (qiao/elsewhere.js puts it in each step): the entries of its
//   Bot's other conversations since it last heard (SEEN_FILE keeps where each Session
//   is, so a restart loses nothing), at most NOTE_LINES. my_activity searches them.
// - Claims: a release or publish of a version anyone on the team started within
//   REPEAT_MS (still running, done, or not known), or a push to a branch of a repository
//   that is running now, does not run before the user says so on a card that tells who
//   did it, where and when. On "no" the call does not run and the Bot reads why.
//   Through DS Bot's own approval queue, so it asks even where the approval policy is
//   "never" and an "always allow" rule does not answer it.
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { appendFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { defineTool } from '../src/dsh/dsh-tools.js'
import { replaceFile } from '../src/host/files.js'
import { output } from '../src/host/tools.js'
import { shownUserText } from './im-text.js'
import { CONNECTOR_TOOLS } from '../../dsh-qiao-connectors/lib/tools.js'

export const ACTIVITY_FILE = 'qiao-activity.jsonl'
export const SEEN_FILE = 'qiao-activity-seen.json'
export const MY_ACTIVITY_TOOL = 'my_activity'
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000
export const KEEP_ENTRIES = 2000
export const REPEAT_MS = 24 * 60 * 60 * 1000
export const RUNNING_MAX_MS = 3 * 60 * 60 * 1000
export const NOTE_LINES = 15
export const FIRST_LOOK_MS = 6 * 60 * 60 * 1000
const SAID_MAX = 200
const TEXT_MAX = 160
const SHELL = /^(bash|shell|sh|zsh|pwsh|terminal)$/i
const SHELLS = new Set(['bash', 'sh', 'zsh'])
const CONNECTORS = new Set(Object.keys(CONNECTOR_TOOLS))
const CONNECTOR_WRITE = /send|reply|approve|reject|revoke|delete|remove|create|update|post|transfer|pay/i
const TEAM_ACTIONS = new Set(['post_to_group', 'message_bot', 'create_bot', 'update_bot', 'delete_bot', 'create_group', 'update_group', 'delete_group', 'stop_bot', 'stop_group', 'drop_queued', 'set_team_folder', 'remember', 'forget'])
const RELEASE_SCRIPT = /(?:^|\/)scripts\/(release|publish|publish-runtime)\.sh$/
const VERSION = /^v?\d+\.\d+\.\d+[\w.+-]*$/
// What a claim covers: a release or publish once per version, a push only while it runs.
const CLAIMED = new Set(['release', 'publish', 'publish-runtime', 'push'])

const oneLine = (text, max) => {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}
const textOf = content => (Array.isArray(content) ? content : [])
  .filter(block => block?.type === 'text' && typeof block.text === 'string')
  .map(block => block.text)
  .join('\n')

// --- Reading a shell command -------------------------------------------------------

// The simple commands of a command line, as words, in order. Quotes group words and are
// removed; && || ; | & and line breaks separate commands outside quotes.
export function commandsOf(line) {
  const commands = []
  let words = []
  let word = ''
  let started = false
  let quote = null
  const endWord = () => {
    if (started) words.push(word)
    word = ''
    started = false
  }
  const endCommand = () => {
    endWord()
    if (words.length > 0) commands.push(words)
    words = []
  }
  const text = String(line ?? '')
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]
    if (quote !== null) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < text.length) word += text[++i]
      else word += c
      continue
    }
    if (c === "'" || c === '"') {
      quote = c
      started = true
    } else if (c === '\\' && i + 1 < text.length) {
      word += text[++i]
      started = true
    } else if (c === '\n' || c === ';' || c === '&' || c === '|') {
      endCommand()
    } else if (c === ' ' || c === '\t') {
      endWord()
    } else if (c === '(' || c === ')') {
      endCommand()
    } else {
      word += c
      started = true
    }
  }
  endCommand()
  return commands
}

const PREFIXES = new Set(['time', 'exec', 'env', 'nohup', 'command', 'sudo'])
const stripPrefix = (words) => {
  let at = 0
  while (at < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[at]) || PREFIXES.has(words[at]))) at += 1
  return words.slice(at)
}
const resolveIn = (cwd, path) => {
  if (path.startsWith('/')) return posix.normalize(path)
  return cwd === undefined ? undefined : posix.resolve(cwd, path)
}
const appVersionIn = (root) => {
  if (root === undefined) return undefined
  try {
    return readFileSync(join(root, 'app.version'), 'utf8').trim() || undefined
  } catch {
    return undefined
  }
}

/**
 * What a shell command does that cannot be taken back: releases (with the repository
 * and version), pushes, and deletes, each { what, key?, root?, label, text }; `text` is
 * the whole command line.
 * `cwd` is where the command starts; `cd` and `git -C` move it.
 */
export function actionsOfCommand(line, cwd, depth = 0, whole = line) {
  const found = []
  const text = oneLine(whole, TEXT_MAX)
  let here = cwd
  for (const raw of commandsOf(line)) {
    const words = stripPrefix(raw)
    if (words.length === 0) continue
    const [program, ...rest] = words
    if (program === 'cd') {
      here = rest[0] === undefined || rest[0] === '-' ? undefined : resolveIn(here, rest[0])
      continue
    }
    let script
    let args = []
    if (SHELLS.has(program)) {
      const inline = rest.indexOf('-c')
      if (inline !== -1 && rest[inline + 1] !== undefined && depth < 2) {
        found.push(...actionsOfCommand(rest[inline + 1], here, depth + 1, whole))
        continue
      }
      const at = rest.findIndex(word => !word.startsWith('-'))
      if (at !== -1) {
        script = rest[at]
        args = rest.slice(at + 1)
      }
    } else if (program.endsWith('.sh')) {
      script = program
      args = rest
    }
    const release = script?.match(RELEASE_SCRIPT)
    if (release) {
      const path = resolveIn(here, script)
      const root = path === undefined ? undefined : path.slice(0, path.lastIndexOf('/scripts/'))
      const what = release[1]
      const given = args.find(word => VERSION.test(word))?.replace(/^v/, '')
      const version = given ?? (what === 'publish-runtime' ? undefined : appVersionIn(root)) ?? (what === 'publish-runtime' ? 'runtime' : 'app.version')
      found.push({ what, key: `${what}:${version}`, root, label: `${what} ${version}`, text })
      continue
    }
    if (program === 'git') {
      let gitCwd = here
      let at = 0
      while (at < rest.length && rest[at].startsWith('-')) {
        if (rest[at] === '-C' && rest[at + 1] !== undefined) {
          gitCwd = resolveIn(gitCwd, rest[at + 1])
          at += 2
        } else if (rest[at] === '-c') at += 2
        else at += 1
      }
      const sub = rest[at]
      const tail = rest.slice(at + 1)
      const positional = tail.filter(word => !word.startsWith('-'))
      if (sub === 'push' && !tail.includes('--dry-run') && !tail.includes('-n')) {
        const target = positional.slice(0, 2).join(' ') || 'default'
        found.push({ what: 'push', key: `push:${target}`, root: gitCwd, label: `git push ${target === 'default' ? '' : target}`.trim(), text })
      } else if ((sub === 'reset' && tail.includes('--hard'))
        || (sub === 'branch' && (tail.includes('-D') || (tail.includes('--delete') && tail.includes('--force'))))
        || (sub === 'worktree' && positional[0] === 'remove')
        || (sub === 'clean' && tail.some(word => /^-[a-z]*f/.test(word)))) {
        found.push({ what: 'destroy', root: gitCwd, label: `git ${sub} ${tail.join(' ')}`.trim(), text })
      }
      continue
    }
    if (program === 'rm') {
      const flags = rest.filter(word => /^-[a-zA-Z]+$/.test(word)).join('')
      if (/[rR]/.test(flags) && /f/.test(flags)) found.push({ what: 'destroy', root: here, label: oneLine(raw.join(' '), 80), text })
    }
  }
  return found
}

/**
 * A failure the command's output tells of although the command line as a whole ended
 * well: `bash scripts/release.sh 0.1.15 > log 2>&1; echo "exit=$?"; tail -40 log` ends
 * with tail's 0 (0.1.15, 2026-11-02). An `exit=N` or `exit code: N` line, or a tool's
 * "exit status N", with N not 0; undefined when there is none.
 */
export function failureIn(text) {
  const marks = [
    ...String(text ?? '').matchAll(/^\s*exit(?: code)?\s*[=:]\s*(-?\d+)\s*$/gim),
    ...String(text ?? '').matchAll(/\bexit status (-?\d+)\b/gi),
    ...String(text ?? '').matchAll(/\[exit code: (-?\d+)\]/gi),
  ]
  const failed = marks.find(mark => mark[1] !== '0')
  return failed === undefined ? undefined : failed[0].trim()
}

// --- The log -----------------------------------------------------------------------

const sameRoot = (a, b) => a === undefined || b === undefined || a === b

export function install(rt) {
  const { ctx } = rt
  const boot = randomUUID()
  const logPath = () => join(rt.home, ACTIVITY_FILE)
  const seenPath = () => join(rt.home, SEEN_FILE)
  const clock = new Intl.DateTimeFormat('en-GB', {
    ...(rt.config?.timeZone ? { timeZone: rt.config.timeZone } : {}),
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  const parts = (time) => {
    const part = Object.fromEntries(clock.formatToParts(time).map(item => [item.type, item.value]))
    return { day: `${part.year}-${part.month}-${part.day}`, date: `${part.month}-${part.day}`, time: `${part.hour}:${part.minute}` }
  }
  // "11-02 15:40": month first, never the day/month order that reads as February.
  const at = (time) => {
    const { date, time: clockTime } = parts(time)
    return `${date} ${clockTime}`
  }
  const hhmm = time => parts(time).time
  // For the user's card: "今天 15:40", else "11-01 15:40".
  const whenZh = (time, now = Date.now()) => (parts(time).day === parts(now).day ? `今天 ${hhmm(time)}` : at(time))

  /** @type {any[]} entries, oldest first; `end` entries folded into their action */
  let entries = []
  let seq = 0
  /** @type {Record<string, number>} per Session, the last entry it heard */
  let seen = {}
  let loaded
  let writing = Promise.resolve()

  const fold = (list) => {
    const bySeq = new Map()
    const kept = []
    for (const entry of list) {
      if (entry?.kind === 'end') {
        const action = bySeq.get(entry.ref)
        if (action !== undefined) Object.assign(action, { ok: entry.ok, endedAt: entry.at, ...(typeof entry.seq === 'number' ? { endSeq: entry.seq } : {}), ...(entry.result ? { result: entry.result } : {}) })
        continue
      }
      if (typeof entry?.seq !== 'number') continue
      bySeq.set(entry.seq, entry)
      kept.push(entry)
    }
    return kept
  }

  const load = () => loaded ??= (async () => {
    try {
      const text = await readFile(logPath(), 'utf8')
      const list = text.split('\n').filter(Boolean).map((line) => {
        try { return JSON.parse(line) } catch { return undefined }
      }).filter(Boolean)
      seq = list.reduce((max, entry) => Math.max(max, entry.seq ?? 0), 0)
      const now = Date.now()
      entries = fold(list).filter(entry => now - entry.at <= KEEP_MS).slice(-KEEP_ENTRIES)
      // Long enough: rewrite without what aged out (and with `end` folded in).
      if (list.length > KEEP_ENTRIES * 1.2 || entries.length < fold(list).length) await rewrite()
    } catch (error) {
      if (error?.code !== 'ENOENT') rt.warn?.('ds-bot: activity log unreadable: %s', error)
    }
    try {
      seen = JSON.parse(await readFile(seenPath(), 'utf8')) ?? {}
    } catch {
      seen = {}
    }
  })()

  const rewrite = () => {
    const text = entries.map(entry => JSON.stringify(entry)).join('\n')
    writing = writing.then(async () => {
      await mkdir(rt.home, { recursive: true })
      // Written beside the log, then moved over it: replaceFile renames a file, so
      // handing it the text made the rename fail (or name a file after the text).
      const temp = `${logPath()}.${process.pid}.tmp`
      try {
        await writeFile(temp, text === '' ? '' : `${text}\n`)
        await replaceFile(temp, logPath())
      } catch (error) {
        await unlink(temp).catch(() => {})
        throw error
      }
    }).catch(error => rt.warn?.('ds-bot: activity log not rewritten: %s', error))
    return writing
  }
  const append = (record) => {
    writing = writing.then(async () => {
      await mkdir(rt.home, { recursive: true })
      await appendFile(logPath(), `${JSON.stringify(record)}\n`)
    }).catch(error => rt.warn?.('ds-bot: activity not logged: %s', error))
    return writing
  }
  let seenTimer
  const saveSeen = () => {
    if (seenTimer !== undefined) return
    seenTimer = setTimeout(() => {
      seenTimer = undefined
      const text = JSON.stringify(seen)
      writing = writing.then(async () => {
        await mkdir(rt.home, { recursive: true })
        await writeFile(seenPath(), text)
      }).catch(error => rt.warn?.('ds-bot: activity cursors not saved: %s', error))
    }, 1000)
    seenTimer.unref?.()
  }

  const placeOf = (sessionId) => {
    const owner = rt.groupOwners.get(sessionId)
    if (owner !== undefined) return { room: owner.roomId }
    if (rt.roomOf(sessionId) !== undefined) return { room: sessionId }
    return { chat: true }
  }
  const placeKey = (entry, botId) => (entry.place?.room ? `room:${entry.place.room}` : `chat:${entry.bot ?? botId}`)
  const placeText = (place, own) => {
    if (place?.room) return `group "${rt.roomOf(place.room)?.name ?? 'a group'}"`
    return own ? 'your own chat' : 'its own chat'
  }

  const add = async (entry) => {
    await load()
    const record = { seq: ++seq, at: Date.now(), ...entry }
    entries.push(record)
    if (entries.length > KEEP_ENTRIES * 1.2) {
      entries = entries.slice(-KEEP_ENTRIES)
      await rewrite()
    } else {
      await append(record)
    }
    return record
  }
  const finish = async (record, ok, result) => {
    if (record.endedAt !== undefined) return
    record.ok = ok
    record.endedAt = Date.now()
    record.endSeq = ++seq
    if (result) record.result = result
    await append({ kind: 'end', seq: record.endSeq, ref: record.seq, at: record.endedAt, ok, ...(result ? { result } : {}) })
  }

  // How an action stands: running (this process, not ended, not too old), done, failed,
  // or not known (ended with the process that ran it).
  const stateOf = (entry, now = Date.now()) => {
    if (entry.endedAt !== undefined) return entry.ok === false ? 'failed' : 'done'
    if (entry.boot === boot && now - entry.at < RUNNING_MAX_MS) return 'running'
    return 'unknown'
  }
  const stateText = (entry, now) => {
    const state = stateOf(entry, now)
    if (state === 'running') return 'still running'
    if (state === 'unknown') return 'how it ended is not known'
    return `${state === 'failed' ? 'failed' : 'succeeded'} at ${hhmm(entry.endedAt)}${entry.result ? `, ${entry.result}` : ''}`
  }

  // --- What happens, from the Sessions' events ------------------------------------

  /** @type {Map<string, {since:number, said?:string, opener?:string}>} */
  const turns = new Map()
  const openerOf = (sessionId) => {
    if (!rt.chatOwners?.has(sessionId)) return undefined
    const info = rt.live.get(sessionId)?.info
    if (info === undefined) return 'the user'
    const name = info.senderSessionId === undefined ? undefined : rt.botOf(rt.selfOf(info.senderSessionId))?.name
    return name ?? 'the team'
  }
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    const time = typeof event?.time === 'number' ? event.time : Date.now()
    if (event?.type === 'user/message' && event.data?.source?.kind === 'user') {
      // The user's own words: in a Bot's own chat, or in a group chat itself.
      const botId = rt.chatOwners?.get(id)
      const room = botId === undefined ? rt.roomOf(id) : undefined
      if (botId === undefined && room === undefined) return
      const text = oneLine(shownUserText(event.data?.content), SAID_MAX)
      if (text === '') return
      return add({ kind: 'said', ...(botId ? { bot: botId, place: { chat: true } } : { place: { room: id } }), text })
      return
    }
    if (!rt.isBotSession?.(id)) return
    if (event?.type === 'turn/start') {
      turns.set(id, { since: time })
      return
    }
    const turn = turns.get(id)
    if (turn === undefined) return
    if (event?.type === 'assistant/message' || event?.type === 'tool/call') turn.opener ??= openerOf(id)
    if (event?.type === 'assistant/message') {
      const text = textOf(event.data?.message?.content).trim()
      if (text !== '' && text !== '[PASS]') turn.said = oneLine(text, SAID_MAX)
    } else if (event?.type === 'turn/end') {
      turns.delete(id)
      const botId = rt.selfOf(id)
      if (botId === undefined) return
      return add({ kind: 'turn', bot: botId, session: id, place: placeOf(id), since: turn.since, ...(turn.opener ? { opener: turn.opener } : {}), ...(turn.said ? { said: turn.said } : {}) })
    }
  })

  // The actions of one tool call, before it runs.
  const actionsOfCall = (exec) => {
    const name = String(exec.name ?? '')
    const args = exec.arguments ?? {}
    if (SHELL.test(name) && typeof args.command === 'string') {
      return actionsOfCommand(args.command, rt.sessionFolder?.(exec.agent?.session))
    }
    if (CONNECTORS.has(name)) {
      const argv = Array.isArray(args.args) ? args.args.filter(arg => typeof arg === 'string') : []
      const words = argv.filter(arg => !arg.startsWith('-')).slice(0, 4)
      if (!words.some(word => CONNECTOR_WRITE.test(word))) return []
      return [{ what: 'send', label: `${name} ${words.join(' ')}`, text: oneLine(argv.join(' '), TEXT_MAX) }]
    }
    if (TEAM_ACTIONS.has(name)) {
      const target = args.group ?? args.to ?? args.bot ?? args.name ?? ''
      const body = args.message ?? args.text ?? args.task ?? args.entry ?? ''
      return [{ what: 'team', label: `${name}${target ? ` ${target}` : ''}`, text: oneLine(body, TEXT_MAX) }]
    }
    return []
  }

  const nameOf = botId => rt.botOf(botId)?.name ?? 'a Bot that is gone'
  const privateTo = (botId, self) => botId !== self && rt.botOf(botId)?.private === true
  const describeFor = (entry, self, now) => {
    const who = entry.bot === self ? 'you' : privateTo(entry.bot, self) ? 'a private Bot' : nameOf(entry.bot)
    const where = privateTo(entry.bot, self) ? '' : ` in ${placeText(entry.place, false).replace('its own chat', `${who === 'you' ? 'your' : `${who}'s`} own chat`)}`
    return `${who} started ${entry.label} at ${at(entry.at)}${where} (${stateText(entry, now)})`
  }

  // The earlier action a new one would repeat, team-wide.
  const conflictOf = (action, now = Date.now()) => [...entries].reverse().find((entry) => {
    if (entry.kind !== 'action' || entry.what !== action.what || entry.key !== action.key || !sameRoot(entry.root, action.root)) return false
    const state = stateOf(entry, now)
    if (action.what === 'push') return state === 'running'
    return now - entry.at <= REPEAT_MS && state !== 'failed'
  })

  /** @type {Map<string, any[]>} the log entries of a call that runs, by call id */
  const runningCalls = new Map()
  /** @type {Map<string, any[]>} the log entries of a background job, by job id */
  const jobs = new Map()

  ctx.on('tools/pre-execute', async (exec, next) => {
    const sessionId = exec.agent?.session?.id ?? exec.agent?.id
    if (sessionId === undefined || !rt.isBotSession?.(sessionId)) return next()
    const actions = actionsOfCall(exec)
    if (actions.length === 0) return next()
    const decision = await next()
    if (decision?.kind === 'deny' || decision?.kind === 'cancel') return decision
    await load()
    const self = rt.selfOf(sessionId)
    const now = Date.now()
    const conflicts = actions.filter(action => CLAIMED.has(action.what))
      .map(action => ({ action, earlier: conflictOf(action, now) }))
      .filter(item => item.earlier !== undefined)
    if (conflicts.length > 0) {
      const lines = conflicts.map(({ action, earlier }) => `${action.label}: ${describeFor(earlier, self, now)}`)
      const zh = conflicts.map(({ action, earlier }) => {
        // The card is the user's: Bots by name, and the same Bot as "阿岚自己".
        const name = privateTo(earlier.bot, self) ? '一个私人助手' : nameOf(earlier.bot)
        const who = earlier.bot === self ? `${name}自己` : name
        const where = earlier.place?.room ? `在群「${rt.roomOf(earlier.place.room)?.name ?? '?'}」` : `在${name}的私聊里`
        const state = stateOf(earlier, now)
        const how = state === 'running' ? '还在跑' : state === 'unknown' ? '结果不明' : `${hhmm(earlier.endedAt)} ${state === 'failed' ? '失败' : '成功'}`
        return `${who} ${whenZh(earlier.at, now)} ${where}已经跑过 ${earlier.label}（${how}）`
      }).join('；')
      const me = rt.botOf(self)?.name ?? 'Bot'
      const outcome = await rt.askUserApproval?.({
        agent: exec.agent,
        toolName: exec.name,
        callId: exec.callId,
        qiaoClaim: true,
        reason: `Already done: ${lines.join('; ')}. Run it again?`,
        displayReason: {
          zh: `${zh}。${me} 现在要再跑一次：${conflicts.map(item => item.action.text).join('；')}。允许吗？`,
          en: `Already done: ${lines.join('; ')}. ${me} wants to run it again: ${conflicts.map(item => item.action.text).join('; ')}. Allow?`,
        },
        signal: exec.signal,
      }) ?? 'unavailable'
      if (outcome !== 'allowed-once') {
        return {
          kind: 'deny',
          reason: `not run, because it was done already: ${lines.join('; ')}. The user was asked whether to run it again and did not allow it (${outcome}). Do not run it another way. Tell the user who did it, where and when, as written here.`,
        }
      }
    }
    const records = []
    for (const action of actions) {
      records.push(await add({ kind: 'action', bot: self, session: sessionId, place: placeOf(sessionId), boot, what: action.what, ...(action.key ? { key: action.key } : {}), ...(action.root ? { root: action.root } : {}), label: action.label, text: action.text }))
    }
    if (exec.callId !== undefined) runningCalls.set(exec.callId, records)
    return decision
  })

  const STATUS = /\[status: (\w+)(?:, exit code: (-?\d+))?/
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    const text = textOf(decision?.content ?? result?.content)
    const records = exec.callId === undefined ? undefined : runningCalls.get(exec.callId)
    if (records !== undefined) {
      runningCalls.delete(exec.callId)
      const job = text.match(/started background job (\S+)/)?.[1]
      if (job !== undefined && exec.arguments?.run_in_background === true) {
        jobs.set(job, records)
        for (const record of records) record.job = job
      } else {
        const code = text.match(/\[exit code: (-?\d+)\]/)?.[1]
        const inner = failureIn(text)
        const ok = !(result?.isError || decision?.kind === 'block') && inner === undefined
        for (const record of records) await finish(record, ok, inner ?? (code !== undefined ? `exit code ${code}` : undefined))
      }
    }
    // A background job's result read later.
    const jobId = exec.arguments?.job_id ?? exec.arguments?.id
    if (typeof jobId === 'string' && jobs.has(jobId)) {
      const status = text.match(STATUS)
      if (status && status[1] !== 'running') {
        const inner = failureIn(text.replace(STATUS, ''))
        const ok = status[1] === 'completed' && (status[2] === undefined || status[2] === '0') && inner === undefined
        for (const record of jobs.get(jobId)) await finish(record, ok, inner ?? (status[2] !== undefined ? `exit code ${status[2]}` : status[1]))
        jobs.delete(jobId)
      }
    }
    return decision
  })

  // --- What a Session hears ------------------------------------------------------

  const visibleTo = (entry, self, place) => {
    const key = placeKey(entry, self)
    if (key === place) return false
    if (entry.kind === 'said') {
      if (entry.place?.room) return rt.roomOf(entry.place.room)?.members?.includes(self) === true
      return entry.bot === self
    }
    return entry.bot === self
  }
  const lineOf = (entry, now) => {
    const where = placeText(entry.place, true)
    if (entry.kind === 'said') return `- ${at(entry.at)} ${where}, the user said: "${entry.text}"`
    if (entry.kind === 'action') {
      const text = entry.text && entry.text !== entry.label ? ` (${entry.text})` : ''
      return `- ${at(entry.at)} ${where}, you ran ${entry.label}${text}: ${stateText(entry, now)}`
    }
    if (entry.kind === 'turn') return `- ${at(entry.at)} ${where}, a turn${entry.opener ? ` for ${entry.opener}` : ''} ended (${hhmm(entry.since)}–${hhmm(entry.at)})${entry.said ? `; your last words there: "${entry.said}"` : ''}`
    return undefined
  }
  /** Lines for this step of `sessionId` about its Bot's other conversations, and moves its cursor. */
  rt.qiaoActivityLines = async (sessionId, now = Date.now()) => {
    await load()
    const self = rt.selfOf(sessionId)
    if (self === undefined) return []
    const place = placeKey({ place: placeOf(sessionId), bot: self }, self)
    const cursor = seen[sessionId]
    const fresh = entries.filter((entry) => {
      if (!visibleTo(entry, self, place)) return false
      if (cursor === undefined) return now - entry.at <= FIRST_LOOK_MS
      // New, or heard while it ran and ended since.
      return entry.seq > cursor || (entry.endSeq ?? 0) > cursor
    })
    seen[sessionId] = seq
    saveSeen()
    if (fresh.length === 0) return []
    const lines = fresh.map(entry => lineOf(entry, now)).filter(Boolean)
    if (lines.length <= NOTE_LINES) return lines
    return [`- (${lines.length - NOTE_LINES} earlier ones not shown: call ${MY_ACTIVITY_TOOL} to see them)`, ...lines.slice(-NOTE_LINES)]
  }

  // What others hear of a Bot (list_bots, message_bot): its recent actions and finished work.
  rt.qiaoRecentOf = (botId, now = Date.now(), within = 60 * 60 * 1000) => entries
    .filter(entry => entry.bot === botId && (entry.kind === 'action' || entry.kind === 'turn') && now - entry.at <= within)
    .filter(entry => entry.kind === 'turn' || CLAIMED.has(entry.what) || entry.what === 'destroy')
    .slice(-2)
    .reverse()
    .map(entry => entry.kind === 'turn'
      ? `finished work in ${placeText(entry.place, false)} ${hhmm(entry.since)}–${hhmm(entry.at)}`
      : `${hhmm(entry.at)} ran ${entry.label} in ${placeText(entry.place, false)} (${stateText(entry, now)})`)

  ctx.tools.register(defineTool({
    name: MY_ACTIVITY_TOOL,
    description: 'Search what you did and what the user said in all your conversations (your own chat and every group you are in) over the past days: the releases, pushes, deletes, sends and team actions you ran and how they ended, the user\'s messages, and where each turn ended. Use it to check whether you already did something before doing it again, or to answer who did what and when.',
    parameters: {
      query: { type: 'string', description: 'Words to look for; leave out to list the latest' },
      hours: { type: 'number', description: 'How far back, in hours (default 24, at most 168)' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      await load()
      const self = rt.selfOf(exec.agent?.id)
      if (self === undefined) return 'Only Bots on the team keep an activity log.'
      const now = Date.now()
      const hours = Math.min(168, Math.max(1, Number(args?.hours) || 24))
      const words = String(args?.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
      const lines = entries
        .filter(entry => now - entry.at <= hours * 3600_000 && visibleTo(entry, self, ''))
        .map(entry => lineOf(entry, now))
        .filter(line => line !== undefined && words.every(word => line.toLowerCase().includes(word)))
      if (lines.length === 0) return `Nothing${words.length ? ` with "${words.join(' ')}"` : ''} in the past ${hours} hours.`
      return [`Your activity, oldest first (times are local):`, ...lines.slice(-40)].join('\n')
    },
  }))

  // For tests and the export.
  Object.assign(rt, { qiaoActivity: () => entries, qiaoActivityLoad: load, qiaoActivityFlush: () => writing })
}

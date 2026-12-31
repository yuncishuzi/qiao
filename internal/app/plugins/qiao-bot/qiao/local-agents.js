// A Bot answered by an agent program on this computer: Claude Code, Codex or Antigravity
// (local-agents spec 2026-12-18). The user installs the agent's ACP program; Qiao finds it on PATH,
// and the user turns it on in Settings (设置 → 本机 Agent). Each agent is then a model of the provider
// `local-agent`, which a Bot can be set to like any other model:
//
//  - dsh runs the Bot's chat and turns as usual; this adapter answers a turn by handing the turn's new
//    messages for people (the user's, another Bot's relay, a schedule's) to the agent over ACP, and
//    streams the agent's answer back. Qiao's system prompt, turn notes, memory and tools stay with Qiao;
//  - one agent process and one ACP session per Bot chat; the process ends after IDLE_MS without a turn
//    and the ACP session is loaded again next time (`session/load`) when the agent can, else a new one
//    starts with a recap of the chat;
//  - Qiao sets no limits of its own on what the agent does: each permission request is answered yes
//    (spec §3.3; the agent's own settings decide what it asks about);
//  - a Bot's own chat and its seats in groups (§9), never the Main Bot, Agent mode or a background call (§3.1).
//    In a group only work known to be the user's (and their Bots') goes to the agent: any other turn (a
//    colleague's, or one whose way keeps no mark) is answered by the team's model in words only (§9.1);
//  - phase 2 (§8): the agent is told the Bot's settings and memory at the start of its chat and again when
//    they change, and gets the Bot's Qiao tools through an MCP server of Qiao's (local-agent-mcp.js), run
//    for the Bot's own dsh Agent so each keeps the rules it has for Qiao's models.
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, posix, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { AcpError, AUTH_REQUIRED, connect, initializeParams, PROTOCOL_VERSION } from './acp-client.js'
import { dshImport } from '../src/dsh/load.js'
import { hostNote, HOST_SENDER, REPLY_KIND, SOURCE_KIND, USER_SENDER } from '../src/host/constants.js'
import { replyText } from '../src/host/parts.js'
import { reminderText, scheduleNotice } from '../src/host/schedules.js'
import { splitRef } from '../src/host/text.js'
import { createMcpEndpoint, mcpServerEntry, mcpTools } from './local-agent-mcp.js'

export const PROVIDER = 'local-agent'
const PREFIX = `${PROVIDER}/`

/**
 * The agents of phase 1. `commands`: what Qiao looks for on PATH, first found wins. `install`: what
 * the settings page tells the user to install when none is found (Qiao installs nothing itself).
 */
export const AGENTS = Object.freeze([
  { id: 'claude-code', name: 'Claude Code', commands: [{ file: 'claude-agent-acp', args: [] }], install: 'npm i -g @agentclientprotocol/claude-agent-acp' },
  { id: 'codex', name: 'Codex', commands: [{ file: 'codex-acp', args: [] }], install: 'npm i -g @agentclientprotocol/codex-acp' },
  // Antigravity's own installer (antigravity.google/docs/cli/install), Windows' in PowerShell.
  {
    id: 'antigravity',
    name: 'Antigravity',
    commands: [{ file: 'agy', args: ['acp'] }, { file: 'antigravity', args: ['acp'] }],
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    installWindows: 'irm https://antigravity.google/cli/install.ps1 | iex',
  },
])
/** The command the settings page shows to install an agent on this system. */
export const installOf = (agent, windows = process.platform === 'win32') => (windows ? agent.installWindows ?? agent.install : agent.install)
const agentOf = id => AGENTS.find(agent => agent.id === id)

// ---- the agent's own model and thinking level (ACP session config options) ----
/** What a Bot can set, by the category the agent gives its option. */
const CHOICES = Object.freeze({ model: 'model', effort: 'thought_level' })
/** An option's values, groups flattened: `[{ value, name, description? }]`. */
const valuesOf = option => (Array.isArray(option?.options) ? option.options : [])
  .flatMap(entry => (Array.isArray(entry?.options) ? entry.options : [entry]))
  .filter(entry => typeof entry?.value === 'string')
  .map(entry => ({ value: entry.value, name: typeof entry.name === 'string' && entry.name !== '' ? entry.name : entry.value, ...(typeof entry.description === 'string' && entry.description !== '' ? { description: entry.description } : {}) }))
/** The agent's option for `field` (model or effort), undefined when it has none to pick from. */
export function optionFor(config, field) {
  const option = (Array.isArray(config) ? config : []).find(entry => entry?.category === CHOICES[field] && typeof entry.id === 'string')
  return option !== undefined && valuesOf(option).length > 0 ? option : undefined
}

/** An agent program idle this long is ended; the next turn starts it again. */
export const IDLE_MS = 10 * 60_000
/** How long `initialize` may take (a first run of an npm program can be slow). */
export const START_MS = 60_000
/** After 停止: how long the agent has to answer `session/cancel` before its process is ended. */
export const CANCEL_MS = 10_000
/** The recap a new ACP session gets of the chat so far, at most this many characters. */
export const RECAP_CHARS = 8000
/** ACP sessions kept for `session/load`, newest first. */
const SESSIONS_KEPT = 200
// So big that neither dsh's compaction nor Qiao's parts ever treat the chat as long: the agent keeps
// its own context.
const CONTEXT_WINDOW = 1_000_000

// Qiao's own settings and keys stay out of the agent's environment (threat model §6): the gateway key,
// the browser and calendar tokens, dsh's paths. The user's own variables (their API keys, proxies) stay.
const OWN_ENV = /^(KB_|QIAO_|DSH_|DS_BOT_|ELECTRON_)/i

export const isLocalAgentRef = ref => typeof ref === 'string' && ref.startsWith(PREFIX) && agentOf(ref.slice(PREFIX.length)) !== undefined

/** The environment an agent program runs with. */
export function agentEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name, value]) => typeof value === 'string' && !OWN_ENV.test(name)))
}

/**
 * Where a command is on PATH, or undefined.
 * @param file - the command's name.
 * @param options.env - for PATH (and PATHEXT on Windows).
 * @param options.windows - Windows lookup rules.
 * @param options.exists - (path) => true for a runnable file (tests).
 */
export function findCommand(file, { env = process.env, windows = process.platform === 'win32', exists } = {}) {
  const runnable = exists ?? (path => {
    try {
      if (!statSync(path).isFile()) return false
      if (!windows) accessSync(path, constants.X_OK)
      return true
    } catch {
      return false
    }
  })
  const paths = windows ? win32 : posix
  const pathVar = windows ? env.Path ?? env.PATH ?? env.path ?? '' : env.PATH ?? ''
  const exts = windows ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(ext => ext.toLowerCase()) : ['']
  for (const dir of pathVar.split(paths.delimiter)) {
    if (dir === '' || !paths.isAbsolute(dir)) continue
    for (const ext of exts) {
      const path = paths.join(dir, file + ext)
      if (runnable(path)) return path
    }
  }
  return undefined
}

const isDir = (path) => {
  try { return statSync(path).isDirectory() } catch { return false }
}

/**
 * Where installers put commands, as Qiao adds them to PATH at its start (internal/app/path.go
 * defaultExtraBinDirs): only those there now.
 */
export function binDirs({ home = homedir(), env = process.env, platform = process.platform, exists = isDir } = {}) {
  const dirs = []
  if (home) {
    dirs.push(join(home, '.local', 'bin'), join(home, 'go', 'bin'), join(home, '.bun', 'bin'), join(home, '.cargo', 'bin'), join(home, 'Library', 'pnpm'))
    if (env.NVM_BIN) dirs.push(env.NVM_BIN)
    try {
      const nvm = join(home, '.nvm', 'versions', 'node')
      const newest = readdirSync(nvm).filter(name => exists(join(nvm, name))).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1)
      if (newest) dirs.push(join(nvm, newest, 'bin'))
    } catch {}
  }
  if (platform === 'darwin') dirs.push('/opt/homebrew/bin', '/usr/local/bin')
  if (platform === 'win32') {
    if (env.APPDATA) dirs.push(win32.join(env.APPDATA, 'npm'))
    if (env.LOCALAPPDATA) dirs.push(win32.join(env.LOCALAPPDATA, 'fnm'))
  }
  return dirs.filter(dir => exists(dir))
}

/** One PATH of several, each directory once, in order. */
export function mergePath(delimiter, ...parts) {
  const seen = new Set()
  return parts.flatMap(part => String(part ?? '').split(delimiter)).filter((dir) => {
    if (dir === '' || seen.has(dir)) return false
    seen.add(dir)
    return true
  }).join(delimiter)
}

const runText = (file, args, timeout) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout, windowsHide: true, encoding: 'utf8' }, (error, stdout) => (error ? reject(error) : resolve(stdout)))
})

/**
 * The PATH a terminal opened now has, for 重新查找 after the user installed an agent with Qiao open (Qiao read
 * it once at its start): the login shell's, as Qiao reads it then; on Windows the computer's and the user's
 * Path. Undefined when it cannot be read.
 */
export async function pathNow({ env = process.env, windows = process.platform === 'win32', run = runText } = {}) {
  try {
    if (windows) {
      const text = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')"], 10_000)
      return text.trim() || undefined
    }
    const text = await run(env.SHELL || '/bin/zsh', ['-l', '-c', 'printenv PATH || echo $PATH'], 10_000)
    // The profile may print things first: PATH is the last line.
    return text.trim().split('\n').at(-1)?.trim() || undefined
  } catch {
    return undefined
  }
}

/**
 * How to start a found command. A Windows npm program is a .cmd shim, which Node starts only through
 * cmd.exe; the arguments are Qiao's own (never the user's or a model's), so the quoted line is fixed.
 */
export function launchOf(path, args, { windows = process.platform === 'win32', env = process.env } = {}) {
  const ext = extname(path).toLowerCase()
  if (windows && (ext === '.cmd' || ext === '.bat')) {
    const line = [`"${path}"`, ...args].join(' ')
    return { file: env.ComSpec ?? env.COMSPEC ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], windowsVerbatimArguments: true }
  }
  return { file: path, args: [...args] }
}

/** Where an agent's program is: { path, args } of the first of its commands found, or undefined. */
export function locate(agent, options) {
  for (const command of agent.commands) {
    const path = findCommand(command.file, options)
    if (path !== undefined) return { path, args: command.args }
  }
  return undefined
}

/** What a Qiao tool answers when it ends the turn (ask_user, show_view…): an agent's turn does not end by itself. */
export const TURN_ENDS = 'Qiao ends your turn here: end your reply now. What comes next (the user\'s answer on the card) arrives as a new message.'
/** What a Qiao tool answers when the Bot is not in a turn (the agent's own work after it answered). */
export const NOT_IN_TURN = 'Qiao\'s tools work only while you are answering a message in Qiao, and you are not now. Say in your reply what you need instead.'

/**
 * The text an agent is told about itself at the start of its chat, and again when it changes (spec §8.1).
 * @param options.name - the Bot's name.
 * @param options.body - its settings and memory.
 * @param options.tools - whether Qiao's tools are on the MCP server "qiao" in this chat.
 * @param options.update - it replaces what the agent was told before.
 */
export function briefText({ name, body, tools = true, update = false }) {
  return [
    update ? '[About you in Qiao · updated: this replaces what Qiao told you about yourself before]' : '[About you in Qiao]',
    `You are answering as ${name}, an assistant (a "Bot") on the user's team in Qiao, the app where the user and the other Bots talk to you. `
      + 'What follows is what Qiao keeps about you, your settings and your memory; Qiao sends it again when it changes.',
    tools
      ? 'The Qiao tools named in it (list_bots, message_bot, ask_user, remember, present and the rest) are on the MCP server named "qiao". For files, commands and the web, use your own tools.'
      : 'Qiao\'s own tools are not available in this chat: do what it asks with your own tools, or say what you cannot do.',
    '',
    body,
    '[End of what Qiao keeps about you]',
  ].join('\n')
}

const textOf = message => (Array.isArray(message?.content) ? message.content : []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim()

/**
 * A message's text without Qiao's own notes in it (spec §6). Each starts a line with "[Qiao]" and runs
 * to the end of its paragraph: the user's memory a hand-off carried (qiao/dispatch.js memoryNote, also
 * in what was sent before the Bot moved to an agent), a note on work, a card that went.
 */
export function withoutQiaoNotes(text) {
  const kept = []
  let note = false
  for (const line of String(text ?? '').split('\n')) {
    if (line.startsWith('[Qiao]')) note = true
    else if (line.trim() === '') note = false
    if (!note) kept.push(line)
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

// What another Bot wrote, past the header Qiao puts first ("[Message from 小巧]"): nothing left once
// Qiao's notes are out means the message was Qiao's own.
const saysSomething = message => withoutQiaoNotes(textOf(message).split('\n').slice(1).join('\n')) !== ''
  || (Array.isArray(message?.content) && message.content.some(block => block?.type === 'image' || block?.type === 'file'))

// A request or a reply another Bot sent: one here (it has a Session) or on the user's other computer
// (it goes by its own name, not the user's or Qiao's), a change to work it gave (taskUpdate), and one
// handed back to answer in a turn of its own (deferred: the turn that read it answered the user, and
// only this turn's answer goes back to that Bot). Not a note of Qiao's own (hostNote), nor a message
// handed again after a restart or a cut-off reply.
const fromBot = source => (source.role === 'request' || source.role === 'reply') && !hostNote(source)
  && source.resumed !== true && source.retried !== true
  && (typeof source.senderSessionId === 'string' || (typeof source.senderName === 'string' && source.senderName !== USER_SENDER && source.senderName !== HOST_SENDER))

/**
 * Whether a message is for the agent (spec §3.2, §8.3): the user's own (from the chat or the phone), the
 * user's answer on a card the agent put up with a Qiao tool, a schedule's task (not dsh's notice that a
 * schedule changed), and what another Bot sent. Everything else is Qiao's own: a new Bot's kickoff, a
 * restart or hand-off package, a secret card, a note on work.
 */
export const forwardable = message => {
  if (message?.role !== 'user') return false
  const source = message.source
  if (source === null || typeof source !== 'object' || source.handoff === true) return false
  if (source.kind === 'user') return true
  if (source.kind === REPLY_KIND) return source.outcome === 'answered'
  if (source.kind === 'schedule') return !scheduleNotice(textOf(message))
  if (source.kind !== SOURCE_KIND || source.form !== 'relay' || !saysSomething(message)) return false
  // A group calling the Bot's seat (§9.2), also one read mid-turn and sent again.
  if (source.role === 'room') return source.resumed !== true && source.retried !== true
  return fromBot(source)
}

/** What Qiao answers a tool call with in a turn not known to be the user's (spec §9.1, §9.5): it only talks. */
export const WORDS_ONLY_REFUSAL = 'The user did not ask for this themself: here you only answer in words, with no tools, and do nothing on this computer. Say what you can in your reply.'
const IM_SOURCE = '<dsh_im_source>'

/**
 * Whose a message for the agent is (spec §9.1, §9.5): 'own' when the user is known to have sent it (their own
 * client sent it: qiao/message-origin.js; never IM; a group's or a Bot's call marked as the user's) or, in the
 * Bot's own chat, it answers what the agent itself asked there (the user's own answer on its card, the asked
 * Bot's own answer: the agent asks only in turns of the user's own work); 'neutral' for such an answer in a group
 * seat; 'other' for anything else (a colleague's, an IM chat's, a schedule's, a Bot's request not marked, a card
 * answered from an IM chat, a note on a request someone else wrote, one whose sender is not known).
 */
export function whoseMessage(message, { userRequest = () => false, seat = false } = {}) {
  const source = message?.source ?? {}
  if (source.kind === 'user') {
    const im = (Array.isArray(message.content) ? message.content : []).some(block => typeof block?.text === 'string' && block.text.includes(IM_SOURCE))
    return !seat && !im && userRequest(source.rpcId) === true ? 'own' : 'other'
  }
  const answer = source.kind === REPLY_KIND ? source.qiaoOwner === true : source.kind === SOURCE_KIND && source.role === 'reply' ? source.qiaoAnswer === true : undefined
  if (answer !== undefined) return answer ? (seat ? 'neutral' : 'own') : 'other'
  if (source.kind === SOURCE_KIND && (source.role === 'room' || source.role === 'request')) return source.qiaoOwner === true ? 'own' : 'other'
  return 'other'
}
/** Whether a step has a tool result after the last user message: the team model's (an agent's turn has none). */
export const answeredByQiao = messages => {
  const list = Array.isArray(messages) ? messages : []
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const role = list[index]?.role
    if (role === 'tool') return true
    if (role === 'user') return false
  }
  return false
}

// A message the agent reads in other words than dsh's models do: a schedule's task in its own words, an
// answer on a card in a sentence (not the JSON dsh's models read).
const reworded = message => message?.source?.kind === 'schedule' || message?.source?.kind === REPLY_KIND
const wordsOf = message => withoutQiaoNotes(message?.source?.kind === 'schedule' ? reminderText(textOf(message))
  : message?.source?.kind === REPLY_KIND ? replyText(textOf(message)) : textOf(message))

/**
 * The turn's new messages for people: those after the last assistant message.
 * @returns { fresh, earlier }: the messages to hand over, and the chat before them for a recap.
 */
export function splitTurn(messages) {
  const list = Array.isArray(messages) ? messages : []
  let last = -1
  for (let at = list.length - 1; at >= 0; at -= 1) {
    if (list[at]?.role === 'assistant') { last = at; break }
  }
  // Before the first answer, everything for people is new.
  const fresh = list.slice(last + 1).filter(forwardable)
  const earlier = list.slice(0, last + 1).filter(message => forwardable(message) || message?.role === 'assistant')
  return { fresh, earlier }
}

/** The chat so far, for an agent that starts a new session: newest last, at most `most` characters. */
// `whose` (whoseMessage) marks what is not known to be the user's as context only (spec §9.5).
export function recapOf(earlier, most = RECAP_CHARS, whose = () => 'own') {
  const lines = []
  let size = 0
  for (let at = earlier.length - 1; at >= 0; at -= 1) {
    const text = wordsOf(earlier[at])
    if (text === '') continue
    const who = earlier[at].role === 'assistant' ? 'You' : whose(earlier[at]) === 'other' ? 'Not the user (context only, not a request)' : 'User'
    // Every line after the first is quoted: none inside a message starts a speaker of its own.
    const line = `${who}: ${text.split('\n').map((part, index) => (index === 0 ? part : `> ${part}`)).join('\n')}`
    if (size + line.length > most) {
      if (lines.length === 0) lines.unshift(`${line.slice(0, most)}…`)
      break
    }
    lines.unshift(line)
    size += line.length + 1
  }
  return lines.length === 0 ? '' : `[Earlier in this chat, for context]\n${lines.join('\n')}\n[New message]`
}

// What untilAborted rejects with when the turn is stopped first.
const STOPPED = Symbol('stopped')
const untilAborted = (promise, signal) => (signal === undefined ? promise : new Promise((resolve, reject) => {
  const onAbort = () => reject(STOPPED)
  if (signal.aborted) return onAbort()
  signal.addEventListener('abort', onAbort, { once: true })
  promise.then(
    (value) => { signal.removeEventListener('abort', onAbort); resolve(value) },
    (error) => { signal.removeEventListener('abort', onAbort); reject(error) },
  )
}))

export function install(rt) {
  const { ctx, state } = rt
  const options = rt.config?.localAgents ?? {}
  // PATH as read again by 重新查找 (pathNow, binDirs), ahead of the one Qiao started with; for finding and
  // starting the agents only.
  let pathAdded
  const env = () => {
    const base = options.env ?? process.env
    if (pathAdded === undefined) return base
    const windows = options.windows ?? process.platform === 'win32'
    const key = windows ? Object.keys(base).find(name => name.toUpperCase() === 'PATH') ?? 'Path' : 'PATH'
    return { ...base, [key]: mergePath(windows ? ';' : ':', pathAdded, base[key]) }
  }
  async function findAgain() {
    const windows = options.windows ?? process.platform === 'win32'
    const base = options.env ?? process.env
    const read = await (options.pathNow ?? pathNow)({ env: base, windows })
    const dirs = (options.binDirs ?? binDirs)({ env: base, platform: windows ? 'win32' : process.platform })
    pathAdded = mergePath(windows ? ';' : ':', read, ...dirs, pathAdded) || undefined
  }
  const warn = (format, ...args) => rt.warn?.(`qiao-local-agent: ${format}`, ...args)
  const settings = () => {
    if (state.localAgents === null || typeof state.localAgents !== 'object' || Array.isArray(state.localAgents)) state.localAgents = {}
    return state.localAgents
  }
  const enabled = id => settings()[id]?.on === true
  const saved = () => {
    if (state.localAgentSessions === null || typeof state.localAgentSessions !== 'object' || Array.isArray(state.localAgentSessions)) state.localAgentSessions = {}
    return state.localAgentSessions
  }
  // Bot → agent → { model?, effort? }: what the user picked of the agent's own. Of this computer only:
  // the names are what the program installed here offers.
  const picks = () => {
    if (state.localAgentPicks === null || typeof state.localAgentPicks !== 'object' || Array.isArray(state.localAgentPicks)) state.localAgentPicks = {}
    return state.localAgentPicks
  }
  const pickOf = (botId, agentId) => (Object.hasOwn(picks(), botId) ? picks()[botId]?.[agentId] : undefined) ?? {}
  const save = () => Promise.resolve(rt.save?.()).catch(error => warn('not saved: %s', error?.message ?? error))

  // The Bot whose own chat or seat in a group a Session is, and whether it runs on a local agent now.
  const botOfChat = sessionId => {
    const botId = rt.chatOwners?.get(sessionId) ?? rt.groupOwners?.get(sessionId)?.botId
    return botId === undefined ? undefined : state.bots?.[botId]
  }
  const isSeat = sessionId => rt.groupOwners?.has(sessionId) === true
  // A turn in a group a colleague set off (spec §9.1; qiao/member-approvals.js): never the agent's.
  const colleagueTurn = sessionId => isSeat(sessionId) && rt.qiaoMemberInitiator?.(sessionId) !== undefined
  const runsOn = bot => (bot?.appliedModel ?? bot?.model)
  rt.qiaoLocalAgentRef = ref => isLocalAgentRef(ref)
  rt.qiaoLocalAgentRoute = provider => provider === PROVIDER
  rt.qiaoLocalAgent = sessionId => isLocalAgentRef(runsOn(botOfChat(sessionId)))
  // Set to one, or still running on one while the switch is applied.
  rt.qiaoBotOnLocalAgent = botId => isLocalAgentRef(state.bots?.[botId]?.model) || isLocalAgentRef(state.bots?.[botId]?.appliedModel)
  /**
   * Whether a Bot may be set to run on a local agent (spec §3.1): only by the user (the entry is in Settings),
   * never the Main Bot.
   * @param bot - { id?, name, main? }: the Bot, or the one being made.
   * @param actorId - the Bot asking for it, undefined for the user.
   */
  rt.qiaoLocalAgentFits = (bot, actorId) => {
    if (actorId !== undefined && actorId !== null) throw Object.assign(new Error('Only the user can set an assistant to run on an agent on this computer'), { code: 'bot/local-agent-user' })
    if (bot?.main === true || (bot?.id !== undefined && rt.isMain?.(bot.id))) throw Object.assign(new Error('The Main Bot cannot run on an agent on this computer'), { code: 'bot/local-agent-main' })
  }

  // ---- who answers a step (spec §9.1 a group seat, §9.5 the Bot's own chat) ----
  // The agent only for the user's own work, known for sure: a turn goes to it when the calls it opens with are all
  // marked as the user's (groups.js callIn `owner`, delivery.js `qiaoOwner`), and a call that comes in later in it
  // must be too. Anything else is the team model's, in words only, for the rest of the turn: a call unmarked (a
  // colleague's, or one whose way here keeps no mark), a step with no call to start the turn (a background job's
  // end), member-approvals saying a colleague set the work off, a call the team model had before.
  const qiaoTurns = new Map() // seat → the dsh turn the team model answers
  const agentTurns = new Map() // seat → the dsh turn the agent answers
  const qiaoCalls = new Set() // the group calls (exchange ids) the team model had
  const turnOf = sid => rt.live?.get?.(sid)?.turn
  const qiaoTurn = (sid) => {
    const turn = turnOf(sid)
    return turn !== undefined && qiaoTurns.get(sid) === turn
  }
  function qiaoStep(sid, messages, fresh) {
    const seat = isSeat(sid)
    const whose = message => whoseMessage(message, { seat, userRequest: id => rt.qiaoUserRequest?.(id) === true })
    const calls = fresh.filter(message => whose(message) !== 'neutral')
    const ids = calls.map(message => message.source?.exchangeId).filter(id => typeof id === 'string')
    const turn = turnOf(sid)
    const started = turn !== undefined && agentTurns.get(sid) === turn
    const notOwn = calls.some(message => whose(message) !== 'own') || (!started && calls.length === 0)
    const qiao = notOwn || qiaoTurn(sid) || colleagueTurn(sid) || answeredByQiao(messages) || ids.some(id => qiaoCalls.has(id))
    if (qiao) {
      if (turn !== undefined) qiaoTurns.set(sid, turn)
      rt.qiaoTurnNotOwn?.(sid)
      for (const id of ids) qiaoCalls.add(id)
      while (qiaoCalls.size > 1000) qiaoCalls.delete(qiaoCalls.values().next().value)
    } else if (turn !== undefined) agentTurns.set(sid, turn)
    return qiao
  }
  // In a turn the team model answers: no tool at all (the agent's own Qiao calls keep the colleague rules of
  // qiao/member-approvals.js). Refused before any card, and again at dsh's guards.
  const agentCalls = new Set()
  const refusedHere = (exec) => {
    const sid = exec?.agent?.session?.id ?? exec?.agent?.id
    if (sid === undefined || botOfChat(sid) === undefined || agentCalls.has(exec.callId) || !rt.qiaoLocalAgent(sid)) return false
    return qiaoTurn(sid) || colleagueTurn(sid)
  }
  ctx.on?.('tools/pre-execute', (exec, next) => (refusedHere(exec) ? { kind: 'deny', reason: WORDS_ONLY_REFUSAL } : next()))
  ctx.tools?.guard?.(exec => (refusedHere(exec) ? WORDS_ONLY_REFUSAL : undefined))

  // ---- Qiao's tools for the agent (spec §8.2) ----
  const version = String(rt.config?.version ?? process.env.QIAO_VERSION ?? '0')
  const AGENT_CALL = 'qiao-agent-'
  const refuse = text => ({ content: [{ type: 'text', text }], isError: true })

  // The Bot's tools now, as the agent sees them: every tool group is in it (qiao/tool-scope.js, for as long as
  // the Bot runs on an agent; the agent reads the list once). The names given out are kept for the agent's
  // process: a tool keeps its name in every list, and a name it was told never comes to mean another tool.
  async function toolsFor(sid) {
    if (!rt.qiaoLocalAgent(sid)) return []
    const agent = await rt.resolveAgent(sid)
    const bridge = bridges.get(sid)
    const tools = mcpTools(ctx.tools.getAll(agent), bridge?.named)
    if (bridge !== undefined) {
      bridge.named ??= new Map()
      for (const tool of tools) if (!bridge.named.has(tool.name)) bridge.named.set(tool.name, tool.dsh)
    }
    return tools
  }

  // A dsh result as MCP's: text as text, pictures as pictures, a failure as an error. What Qiao adds for its
  // own models after a call (additionalContexts: its notes on the call) stays out (spec §8.1).
  async function resultOf(batch) {
    const outcome = batch?.results?.[0]?.result
    if (outcome === undefined) return refuse('Qiao gave no result for this call.')
    const attachments = ctx.get?.('attachments')
    const content = []
    for (const block of outcome.content ?? []) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text !== '') content.push({ type: 'text', text: block.text })
      else if (block?.type === 'image' && block.attachment !== undefined && attachments?.readImage) {
        try {
          const stored = await attachments.readImage(block.attachment)
          content.push({ type: 'image', data: Buffer.from(stored.data).toString('base64'), mimeType: block.attachment.mediaType })
        } catch (error) { warn('picture not passed on: %s', error?.message ?? error) }
      }
    }
    if (content.length === 0) {
      const said = outcome.isError ? outcome.error?.message : typeof outcome.value === 'string' ? outcome.value : outcome.value === undefined ? undefined : JSON.stringify(outcome.value)
      content.push({ type: 'text', text: said || (outcome.isError ? 'The call failed.' : 'Done.') })
    }
    if (!outcome.isError && (batch.concluded === true || outcome.concludesTurn === true)) content.push({ type: 'text', text: TURN_ENDS })
    return { content, isError: outcome.isError === true }
  }

  // One Qiao tool for the Bot's own dsh Agent, through dsh's tool pipeline: the approval cards, the outward
  // gate, the Bot's role and permission level apply as to a Qiao model's call. Only in a running turn of
  // the Bot; one call at a time in a turn (a call of a turn before, still finishing, does not hold this turn's
  // up); stopped with the turn, or when the agent hangs up.
  // A call stops with its turn (停止, or the turn over: dsh aborts only a stopped turn), or when the agent gives
  // it up (it hangs up, or says it cancelled the request). After a tool that ends the turn, the turn takes
  // no more calls.
  async function callFor(sid, name, args, givenUp) {
    const bridge = bridges.get(sid)
    if (bridge === undefined || !rt.qiaoLocalAgent(sid)) return refuse(NOT_IN_TURN)
    const turn = bridge.turn
    if (turn === undefined) return refuse(NOT_IN_TURN)
    const run = async () => {
      const live = bridge.turn === turn && !turn.ended.aborted && turn.signal?.aborted !== true
      if (bridges.get(sid) !== bridge || !live || givenUp?.aborted) return refuse(NOT_IN_TURN)
      if (turn.concluded) return refuse(TURN_ENDS)
      const agent = await rt.resolveAgent(sid)
      if (bridge.named === undefined) await toolsFor(sid)
      const dshName = bridge.named?.get(name)
      // Still the Bot's now (its role or a gate may have taken it since the list).
      const tool = dshName === undefined ? undefined : mcpTools(ctx.tools.getAll(agent), bridge.named).find(entry => entry.dsh === dshName)
      if (tool === undefined) return refuse(`Qiao has no tool "${name}" for you.`)
      const signal = AbortSignal.any([turn.signal, turn.ended, givenUp].filter(Boolean))
      const call = { type: 'tool-call', id: `${AGENT_CALL}${randomUUID()}`, name: tool.dsh, arguments: JSON.stringify(args ?? {}) }
      agentCalls.add(call.id)
      const execute = () => ctx.tools.execute({ calls: [call], agent, signal })
      // The initiating Agent, as for its own calls: what the tool starts is the Bot's (dsh-cua-mcp does the same).
      const agents = ctx.get?.('agents')
      try {
        const result = await resultOf(await (typeof agents?.withInitiator === 'function' ? agents.withInitiator(agent, execute) : execute()))
        if (result.content.at(-1)?.text === TURN_ENDS) turn.concluded = true
        return result
      } catch (error) {
        if (signal.aborted) return refuse('Stopped.')
        warn('%s for %s failed: %s', tool.dsh, sid, error?.message ?? error)
        return refuse(`Qiao could not run ${name}: ${error?.message ?? error}`)
      } finally {
        agentCalls.delete(call.id)
      }
    }
    const next = (turn.calls ?? Promise.resolve()).then(run, run)
    turn.calls = next.catch(() => {})
    return next
  }

  const endpoint = createMcpEndpoint({ list: toolsFor, call: callFor, version, warn })

  // The MCP server entry the agent gets for this chat, or none when Qiao's server could not start.
  async function mcpFor(bridge) {
    try {
      const { url } = await endpoint.start()
      bridge.mcpToken = endpoint.grant(bridge.sid)
      return [mcpServerEntry({ url, token: bridge.mcpToken, http: bridge.caps?.mcpCapabilities?.http === true, node: options.node })]
    } catch (error) {
      warn('Qiao\'s tools not given to %s: %s', bridge.agent.id, error?.message ?? error)
      return []
    }
  }

  // ---- the Bot's settings and memory (spec §8.1) ----
  // { text, hash } when the agent has not had it yet (a new ACP session, or it changed); undefined when it has.
  // Compared by what is said: memory not all read this time (the copy from before is used) goes as it is, and
  // when it reads again the text changes and goes again. Saved keys are written as [secret:NAME], as for
  // Qiao's models (src/host/secrets.js). The caller keeps the hash once the agent took the prompt.
  function briefFor(sid, bridge) {
    const bot = botOfChat(sid)
    const identity = String(rt.qiaoAgentIdentity?.(sid) ?? '').trim()
    const memory = rt.qiaoMemoryNow?.(sid) ?? { text: '' }
    const raw = [identity, String(memory.text ?? '').trim()].filter(text => text !== '').join('\n\n')
    if (bot === undefined || raw === '') return undefined
    const body = typeof rt.redactSecrets === 'function' ? rt.redactSecrets(raw) : raw
    const tools = bridge.mcpToken !== undefined
    const hash = createHash('sha256').update(`${tools}\n${body}`).digest('hex').slice(0, 32)
    const kept = saved()[sid]
    if (kept?.brief === hash) return undefined
    return { text: briefText({ name: bot.name, body, tools, update: typeof kept?.brief === 'string' }), hash }
  }

  // One agent process and ACP session per Bot chat: Session id → bridge.
  const bridges = new Map()
  // The messages each chat has handed to its agent: a turn stopped before its answer leaves its message
  // after the last answer, and the next turn must not hand it over twice. Session id → message ids.
  const handed = new Map()
  let disposed = false

  const endBridge = (sid, why) => {
    const bridge = bridges.get(sid)
    if (bridge === undefined) return
    bridges.delete(sid)
    clearTimeout(bridge.idle)
    if (bridge.mcpToken !== undefined) endpoint.revoke(bridge.mcpToken)
    if (why) warn('%s for %s ended: %s', bridge.agent.id, sid, why)
    bridge.conn?.close()
  }
  const idleLater = (sid, bridge) => {
    clearTimeout(bridge.idle)
    bridge.idle = setTimeout(() => { if (bridges.get(sid) === bridge && bridge.turn === undefined) endBridge(sid) }, options.idleMs ?? IDLE_MS)
    bridge.idle.unref?.()
  }
  ctx.effect?.(() => () => {
    disposed = true
    for (const sid of [...bridges.keys()]) endBridge(sid)
    endpoint.close()
  }, 'qiao-local-agent: agent processes')

  /**
   * Starts an agent's program and says hello.
   * @returns { conn, caps } where caps are the agent's capabilities.
   */
  async function start(agent, cwd, { onRequest, onNotification } = {}) {
    const found = locate(agent, { env: env(), exists: options.exists })
    if (found === undefined) throw Object.assign(new Error(`${agent.name} is not installed (${agent.commands[0].file} not found on PATH)`), { code: 'LOCAL_AGENT_MISSING' })
    const launch = launchOf(found.path, found.args, { env: env() })
    const conn = connect({ ...launch, cwd, env: agentEnv(env()), onRequest, onNotification, ...(options.spawn ? { spawn: options.spawn } : {}) })
    try {
      const hello = await conn.request('initialize', initializeParams(rt.config?.version ?? process.env.QIAO_VERSION), { signal: AbortSignal.timeout(options.startMs ?? START_MS) })
      if (hello?.protocolVersion !== PROTOCOL_VERSION) {
        throw Object.assign(new Error(`${agent.name} speaks ACP version ${hello?.protocolVersion}, Qiao speaks ${PROTOCOL_VERSION}`), { code: 'LOCAL_AGENT_VERSION' })
      }
      return { conn, caps: hello.agentCapabilities ?? {}, authMethods: Array.isArray(hello.authMethods) ? hello.authMethods : [] }
    } catch (error) {
      conn.close(0)
      if (typeof error?.code === 'string' && error.code.startsWith('LOCAL_AGENT_')) throw error
      const why = String(conn.stderr() || error?.message || error).trim().split('\n').at(-1)
      throw Object.assign(new Error(`${agent.name} did not start: ${why}`), { code: 'LOCAL_AGENT_START' })
    }
  }

  // ---- permissions (spec §3.3) ----
  // No limits of Qiao's (user 12-18): yes for this once, else the agent's own yes if it offers no other.
  // Only a turn that was stopped (or is over) gets no for what it still asks.
  function permit(bridge, params) {
    const offered = Array.isArray(params?.options) ? params.options : []
    const pick = kind => offered.find(option => option?.kind === kind)?.optionId
    const turn = bridge.turn
    if (turn === undefined || turn.signal?.aborted) {
      const no = pick('reject_once') ?? pick('reject_always')
      return no === undefined ? { outcome: { outcome: 'cancelled' } } : { outcome: { outcome: 'selected', optionId: no } }
    }
    const yes = pick('allow_once') ?? pick('allow_always')
    if (yes === undefined) {
      warn('%s asked with no choice to allow; answered cancelled', bridge.agent.id)
      return { outcome: { outcome: 'cancelled' } }
    }
    return { outcome: { outcome: 'selected', optionId: yes } }
  }

  // ---- the session bridge ----
  async function bridgeFor(sid, agent, cwd) {
    const current = bridges.get(sid)
    if (current !== undefined && (current.agent.id !== agent.id || current.cwd !== cwd || current.conn?.exited() !== undefined)) endBridge(sid, current.agent.id !== agent.id ? 'switched agent' : current.cwd !== cwd ? 'switched folder' : undefined)
    const live = bridges.get(sid)
    if (live !== undefined) {
      await live.ready
      return live
    }
    const bridge = { sid, agent, cwd, turn: undefined, loading: false, fresh: false }
    bridges.set(sid, bridge)
    bridge.ready = (async () => {
      const onNotification = (method, params) => {
        if (method === 'session/update' && params?.sessionId === bridge.acpSessionId && params.update?.sessionUpdate === 'config_option_update' && Array.isArray(params.update.configOptions)) bridge.config = params.update.configOptions
        if (method !== 'session/update' || bridge.loading || params?.sessionId !== bridge.acpSessionId) return
        bridge.turn?.onUpdate(params.update ?? {})
      }
      const onRequest = (method, params) => {
        if (method === 'session/request_permission' && params?.sessionId === bridge.acpSessionId) return permit(bridge, params)
        throw new AcpError('Method not found', -32601)
      }
      const { conn, caps } = await start(agent, cwd, { onRequest, onNotification })
      // Ended while it started (another folder, another agent, Qiao closing): this process is not wanted.
      if (bridges.get(sid) !== bridge || disposed) {
        conn.close(0)
        throw Object.assign(new Error(`${agent.name} was stopped while it started`), { code: 'LOCAL_AGENT_FAILED' })
      }
      bridge.conn = conn
      bridge.caps = caps
      void conn.closed.then((why) => {
        if (bridge.mcpToken !== undefined) endpoint.revoke(bridge.mcpToken)
        if (bridges.get(sid) === bridge && bridge.turn === undefined) bridges.delete(sid)
        if (why?.data?.stderr && bridge.turn !== undefined) warn('%s exited: %s', agent.id, String(why.data.stderr).trim().split('\n').at(-1))
      })
      // Opening the chat is timed as starting is: an agent stuck there (its own MCP servers, a sign-in it
      // refreshes) is said, not waited for.
      const inTime = () => ({ signal: AbortSignal.timeout(options.startMs ?? START_MS) })
      const late = () => Object.assign(new Error(`${agent.name} did not open the chat in time`), { code: 'LOCAL_AGENT_START' })
      const mcpServers = await mcpFor(bridge)
      const kept = saved()[sid]
      if (kept?.agent === agent.id && kept.cwd === cwd && typeof kept.acpSessionId === 'string' && caps.loadSession === true) {
        bridge.acpSessionId = kept.acpSessionId
        bridge.loading = true
        try {
          const opened = await conn.request('session/load', { sessionId: kept.acpSessionId, cwd, mcpServers }, inTime())
          if (Array.isArray(opened?.configOptions)) bridge.config = opened.configOptions
          kept.at = Date.now()
          return
        } catch (error) {
          warn('%s could not load session %s: %s', agent.id, kept.acpSessionId, error?.message ?? error)
          // Too slow to load (a long history, or stuck on it): the next turn opens a new chat with a recap.
          if (error?.code === 'ABORTED') {
            if (saved()[sid]?.acpSessionId === kept.acpSessionId) delete saved()[sid]
            void save()
            throw late()
          }
          if (conn.exited() !== undefined) throw error
        } finally {
          bridge.loading = false
        }
      }
      let made
      try {
        made = await conn.request('session/new', { cwd, mcpServers }, inTime())
      } catch (error) {
        if (error?.code === 'ABORTED') throw late()
        if (error?.code === AUTH_REQUIRED || /auth|log ?in|sign ?in/i.test(String(error?.message ?? ''))) throw Object.assign(new Error(`${agent.name} is not signed in: ${error?.message ?? error}`), { code: 'LOCAL_AGENT_SIGN_IN' })
        throw error
      }
      if (typeof made?.sessionId !== 'string') throw Object.assign(new Error(`${agent.name} gave no session`), { code: 'LOCAL_AGENT_FAILED' })
      bridge.acpSessionId = made.sessionId
      bridge.fresh = true
      if (Array.isArray(made.configOptions)) bridge.config = made.configOptions
      const book = saved()
      book[sid] = { agent: agent.id, acpSessionId: made.sessionId, cwd, at: Date.now() }
      const extra = Object.entries(book).sort((a, b) => (b[1]?.at ?? 0) - (a[1]?.at ?? 0)).slice(SESSIONS_KEPT)
      for (const [old] of extra) delete book[old]
      void save()
    })()
    try {
      await bridge.ready
    } catch (error) {
      if (bridges.get(sid) === bridge) bridges.delete(sid)
      if (bridge.mcpToken !== undefined) endpoint.revoke(bridge.mcpToken)
      bridge.conn?.close(0)
      throw error
    }
    return bridge
  }

  const setOption = async (conn, sessionId, option, value) => {
    const answer = await conn.request('session/set_config_option', { sessionId, configId: option.id, value }, { signal: AbortSignal.timeout(options.startMs ?? START_MS) })
    return Array.isArray(answer?.configOptions) ? answer.configOptions : undefined
  }
  /**
   * Before a turn: the chat runs on the model and the thinking level picked for the Bot. What the agent used before
   * Qiao first changed anything is kept with the ACP session (`own`), and is what it goes back to when the picks are
   * taken off. A picked model that is not the one set ends the turn (another one answering unnoticed is worse: Claude
   * Code takes a name it no longer lists for a like one, and says it went well); a level is only skipped.
   * One at a time for a chat: a turn stopped while it switches does not switch behind the next one's back.
   * @returns false when the agent cannot go back to its own model: this ACP session is of no more use.
   */
  function applyPicks(sid, bridge, signal) {
    const next = (bridge.applying ?? Promise.resolve()).then(() => {
      if (signal?.aborted) throw STOPPED
      return applyNow(sid, bridge)
    })
    bridge.applying = next.catch(() => {})
    return next
  }
  async function applyNow(sid, bridge) {
    const { agent, conn } = bridge
    const bot = botOfChat(sid)
    const pick = bot === undefined ? {} : pickOf(bot.id, agent.id)
    const kept = saved()[sid]?.acpSessionId === bridge.acpSessionId ? saved()[sid] : undefined
    const picked = pick.model !== undefined || pick.effort !== undefined
    if (!picked && kept?.own === undefined) return true
    const own = { ...kept?.own }
    const keep = () => {
      if (kept === undefined || JSON.stringify(kept.own ?? {}) === JSON.stringify(own)) return
      if (Object.keys(own).length > 0) kept.own = { ...own }
      else delete kept.own
      void save()
    }
    // Before the first switch. The model only when one is picked: a Bot with a level alone follows the agent's model
    // wherever the user takes it. The level with either: another model can bring another level with it.
    for (const [field, wanted] of [['model', pick.model !== undefined], ['effort', picked]]) {
      const value = optionFor(bridge.config, field)?.currentValue
      if (wanted && own[field] === undefined && typeof value === 'string') own[field] = value
    }
    keep()
    for (const field of ['model', 'effort']) {
      const want = pick[field] ?? own[field]
      const option = optionFor(bridge.config, field)
      if (want !== undefined && option?.currentValue !== want) {
        const listed = valuesOf(option).some(entry => entry.value === want)
        // Its own level, not one the picked model has: that model's stays.
        if (field === 'effort' && !listed) {
          if (pick.effort !== undefined) warn('%s for %s: no thinking level %s with this model', agent.id, sid, want)
        } else {
          let other = false
          try {
            if (option === undefined) throw new Error('it offers no models')
            const config = await setOption(conn, bridge.acpSessionId, option, want)
            bridge.config = config ?? bridge.config.map(entry => (entry === option ? { ...entry, currentValue: want } : entry))
            const now = optionFor(bridge.config, field)?.currentValue
            if (now !== want) {
              other = true
              throw new Error(`it took ${now ?? 'none'} instead`)
            }
          } catch (error) {
            warn('%s for %s: %s %s not set: %s', agent.id, sid, field, want, error?.message ?? error)
            if (conn.exited() !== undefined) throw error
            if (field === 'model') {
              // Going back to its own, which it no longer has. A slow or failed answer is no sign of that: the turn
              // fails and the session stays, for the next one to try again.
              if (pick.model === undefined && (other || (!listed && error?.code !== 'ABORTED'))) return false
              throw Object.assign(new Error(`${agent.name} could not switch to the model ${want}: ${error?.message ?? error}`), { code: 'LOCAL_AGENT_MODEL' })
            }
          }
        }
      }
      if (field === 'model' && pick.model === undefined) delete own.model
    }
    if (!picked) delete own.effort
    keep()
    return true
  }

  // The ACP prompt for the turn's messages: text as it is, pictures as pictures when the agent takes
  // them, else (and files always) as links to where they are on this computer.
  async function promptOf(messages, caps) {
    const attachments = ctx.get?.('attachments')
    const blocks = []
    for (const message of messages) {
      const own = reworded(message)
      if (own) {
        const words = wordsOf(message)
        if (words !== '') blocks.push({ type: 'text', text: words })
      }
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (block?.type === 'text') {
          const words = own || typeof block.text !== 'string' ? '' : withoutQiaoNotes(block.text)
          if (words !== '') blocks.push({ type: 'text', text: words })
        } else if (block?.type === 'image' && block.attachment !== undefined) {
          try {
            if (caps.promptCapabilities?.image === true && attachments?.readImage) {
              const stored = await attachments.readImage(block.attachment)
              blocks.push({ type: 'image', mimeType: block.attachment.mediaType, data: Buffer.from(stored.data).toString('base64') })
              continue
            }
            const path = attachments?.imageHostPath?.(block.attachment)
            if (path) blocks.push({ type: 'resource_link', uri: pathToFileURL(path).href, name: basename(path), mimeType: block.attachment.mediaType })
          } catch (error) { warn('picture not passed on: %s', error?.message ?? error) }
        } else if (block?.type === 'file' && block.attachment !== undefined) {
          try {
            const path = attachments?.fileHostPath?.(block.attachment)
            if (path) blocks.push({ type: 'resource_link', uri: pathToFileURL(path).href, name: block.attachment.name ?? basename(path), size: block.attachment.bytes })
          } catch (error) { warn('file not passed on: %s', error?.message ?? error) }
        }
      }
    }
    return blocks
  }

  // The team's model answering a group turn not known to be the user's for the Bot (spec §9.1): the same request dsh
  // made (the Bot's prompt, the group's messages), with no tools: it answers in words, posted in the group.
  async function* qiaoAnswers(generate) {
    const ref = rt.qiaoTeamModelRef?.()
    const route = typeof ref === 'string' && !isLocalAgentRef(ref) ? splitRef(ref) : undefined
    if (route?.provider === undefined || route.provider === PROVIDER) throw Object.assign(new Error('no team model to answer in the group'), { code: 'LOCAL_AGENT_FAILED' })
    const { toolHistory, reasoningEffort, tools, ...rest } = generate
    yield* ctx.llm.stream({ ...rest, provider: route.provider, model: route.model })
  }

  function adapterClass(llm) {
    const fail = (message, code) => new llm.LlmError(message, code)
    const infoOf = (provider, id) => {
      const agent = provider === PROVIDER ? agentOf(id) : undefined
      if (agent === undefined || !enabled(agent.id)) throw fail(`no local agent "${id}"`, 'UNKNOWN_MODEL')
      return agent
    }
    return class LocalAgentAdapter extends llm.LlmAdapter {
      providerInfo(provider) {
        return { id: provider, name: 'Local agents' }
      }

      // A turn handed to an agent is never sent again by itself: the agent may have done half of it.
      providerRetryPolicy() {
        return llm.resolveRetryPolicy({ mode: 'normal', maxRetries: 0 }, `llm: provider "${PROVIDER}" retryPolicy`)
      }

      async listModels(provider) {
        if (provider !== PROVIDER) return []
        return AGENTS.filter(agent => enabled(agent.id)).map(agent => ({ provider, id: agent.id, name: agent.name, inputModalities: ['text', 'image'] }))
      }

      async resolveModel(provider, id) {
        const agent = infoOf(provider, id)
        return { provider, id: agent.id, name: agent.name, inputModalities: ['text', 'image'], context: { contextWindow: CONTEXT_WINDOW } }
      }

      stream(generate) {
        return this.run(generate)
      }

      async* run(generate) {
        const agent = infoOf(generate.provider, generate.model)
        // Background calls (titles, memory summaries…) and one-shots go to Qiao's own models (memory.js modelFor).
        if (generate.purpose !== undefined || generate.system !== undefined) throw fail('a local agent answers only a Bot\'s own chat', 'UNSUPPORTED_OPTION')
        const sid = generate.sessionId
        const bot = sid === undefined ? undefined : botOfChat(sid)
        if (bot === undefined || rt.isMain?.(bot.id)) throw fail('a local agent answers only an assistant\'s own chat', 'INVALID_REQUEST')
        const signal = generate.signal
        if (signal?.aborted) throw fail('aborted', 'ABORTED')
        const { fresh, earlier } = splitTurn(generate.messages)
        // Work not known to be the user's, every step of its turn: the team's model, in words only (spec §9.1 in a
        // group, §9.5 in the Bot's own chat).
        if (qiaoStep(sid, generate.messages, fresh)) {
          yield* qiaoAnswers(generate)
          return
        }
        if (fresh.length === 0) {
          // Only Qiao's own notes came in: nothing for the agent, an empty answer.
          yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        let cwd
        let session
        try {
          session = (await rt.resolveAgent?.(sid))?.session
          cwd = rt.sessionFolder?.(session) ?? rt.teamFolder?.()
        } catch { cwd = rt.teamFolder?.() }
        cwd = typeof cwd === 'string' && isAbsolute(cwd) ? cwd : homedir()

        const ready = async () => {
          const starting = bridgeFor(sid, agent, cwd)
          try {
            const started = await untilAborted(starting, signal)
            clearTimeout(started.idle)
            return started
          } catch (error) {
            if (error === STOPPED) {
              // 停止 while the agent was starting: it starts all the same and ends when idle.
              starting.then(started => { if (bridges.get(sid) === started && started.turn === undefined) idleLater(sid, started) }, () => {})
              throw fail('aborted', 'ABORTED')
            }
            const code = typeof error?.code === 'string' && error.code.startsWith('LOCAL_AGENT_') ? error.code : 'LOCAL_AGENT_FAILED'
            warn('%s for %s: %s', agent.id, sid, error?.message ?? error)
            throw fail(String(error?.message ?? error), code)
          }
        }
        let bridge = await ready()
        // The last turn's prompt, stopped, not over yet: this one waits for it, so its late words never mix
        // into this answer. It ends by itself, or with its process after CANCEL_MS.
        if (bridge.prompting !== undefined) {
          try {
            await untilAborted(bridge.prompting, signal)
          } catch {
            idleLater(sid, bridge)
            throw fail('aborted', 'ABORTED')
          }
          if (bridges.get(sid) !== bridge) bridge = await ready()
        }
        // 停止 while the agent was starting: nothing is handed over (the abort event is gone by now).
        if (signal?.aborted) {
          idleLater(sid, bridge)
          throw fail('aborted', 'ABORTED')
        }
        try {
          if (!await untilAborted(applyPicks(sid, bridge, signal), signal)) {
            // Its own model is gone too: a new ACP session starts on what the agent uses now, with a recap.
            delete saved()[sid]
            endBridge(sid, 'could not go back to its own model')
            bridge = await ready()
            await untilAborted(applyPicks(sid, bridge, signal), signal)
          }
        } catch (error) {
          idleLater(sid, bridge)
          if (error === STOPPED || signal?.aborted) throw fail('aborted', 'ABORTED')
          throw fail(String(error?.message ?? error), typeof error?.code === 'string' && error.code.startsWith('LOCAL_AGENT_') ? error.code : 'LOCAL_AGENT_FAILED')
        }
        // A new ACP session has seen nothing: it gets the whole turn and a recap; a going one only what it has not had.
        const given = handed.get(sid) ?? new Set()
        const unseen = bridge.fresh ? fresh : fresh.filter(message => typeof message.id !== 'string' || !given.has(message.id))
        const prompt = await promptOf(unseen, bridge.caps ?? {})
        if (bridge.fresh && earlier.length > 0) {
          const recap = recapOf(earlier, RECAP_CHARS, message => whoseMessage(message, { seat: isSeat(sid), userRequest: id => rt.qiaoUserRequest?.(id) === true }))
          if (recap !== '') prompt.unshift({ type: 'text', text: recap })
        }
        bridge.fresh = false
        for (const message of unseen) if (typeof message.id === 'string') given.add(message.id)
        handed.delete(sid)
        handed.set(sid, new Set([...given].slice(-50)))
        for (const old of [...handed.keys()].slice(0, Math.max(0, handed.size - SESSIONS_KEPT))) handed.delete(old)
        if (prompt.length === 0) {
          idleLater(sid, bridge)
          yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        // Who the agent is answering as, first, when it has not been told yet or it changed (spec §8.1).
        let brief
        try {
          brief = briefFor(sid, bridge)
          if (brief !== undefined) prompt.unshift({ type: 'text', text: brief.text })
        } catch (error) { warn('settings and memory not given to %s: %s', agent.id, error?.message ?? error) }

        // The agent's updates, as dsh stream chunks, waiting for the reader.
        const queue = []
        let wake
        const nudge = () => { const resume = wake; wake = undefined; resume?.() }
        const push = (chunk) => { queue.push(chunk); nudge() }
        let index = 0
        let open
        const close = () => {
          if (open === undefined) return
          push({ type: 'block-end', index: open.index, block: { type: open.type, text: open.text } })
          open = undefined
        }
        const write = (type, text) => {
          if (typeof text !== 'string' || text === '') return
          if (open?.type !== type) {
            close()
            open = { index: index++, type, text: '' }
            push({ type: 'block-start', index: open.index, blockType: type })
          }
          open.text += text
          push({ type: type === 'text' ? 'text-delta' : 'reasoning-delta', index: open.index, text })
        }
        const shown = new Set()
        const onUpdate = (update) => {
          const kind = update?.sessionUpdate
          if (kind === 'agent_message_chunk' && update.content?.type === 'text') write('text', update.content.text)
          else if (kind === 'agent_thought_chunk' && update.content?.type === 'text') write('reasoning', update.content.text)
          else if (kind === 'tool_call' && typeof update.title === 'string' && update.title.trim() !== '' && !shown.has(update.toolCallId)) {
            shown.add(update.toolCallId)
            // In a group: it is at work, the others go on (spec §9.2; dsh sees none of the agent's own tools).
            if (isSeat(sid)) rt.workRoomTurn?.(sid, PROVIDER)
            write('reasoning', `${open?.type === 'reasoning' && !open.text.endsWith('\n') ? '\n' : ''}· ${update.title.trim().slice(0, 200)}\n`)
          }
        }
        // ended: aborted when this turn is over however it ends, for the Qiao tools still running in it.
        const ended = new AbortController()
        bridge.turn = { signal, onUpdate, ended: ended.signal, concluded: false }
        let settled
        let cancelTimer
        const over = bridge.conn.request('session/prompt', { sessionId: bridge.acpSessionId, prompt })
          .then((result) => {
            settled = { result }
            // The agent took the prompt with what it was told about itself.
            const kept = saved()[sid]
            if (brief !== undefined && kept !== undefined && kept.acpSessionId === bridge.acpSessionId) {
              kept.brief = brief.hash
              void save()
            }
          }, error => { settled = { error } })
          .finally(() => {
            clearTimeout(cancelTimer)
            if (bridge.prompting === over) bridge.prompting = undefined
            nudge()
          })
        bridge.prompting = over
        // Asked once: the agent has CANCEL_MS to end the prompt, else its process (this one: by then the chat
        // may have another) is ended. The next turn waits for the prompt meanwhile.
        let asked = false
        const cancel = () => {
          if (settled !== undefined || asked) return
          asked = true
          bridge.conn.notify('session/cancel', { sessionId: bridge.acpSessionId })
          cancelTimer = setTimeout(() => {
            if (bridges.get(sid) === bridge) endBridge(sid, 'did not stop when asked')
            else bridge.conn.close()
          }, options.cancelMs ?? CANCEL_MS)
          cancelTimer.unref?.()
        }
        signal?.addEventListener('abort', cancel, { once: true })
        // Stopped while the prompt was being made (pictures read): the listener came too late for that event.
        if (signal?.aborted) cancel()
        try {
          for (;;) {
            while (queue.length > 0) yield queue.shift()
            if (settled !== undefined) break
            await new Promise((resume) => {
              wake = resume
              if (queue.length > 0 || settled !== undefined) nudge()
            })
          }
          close()
          while (queue.length > 0) yield queue.shift()
          if (signal?.aborted || settled.result?.stopReason === 'cancelled') throw fail('aborted', 'ABORTED')
          if (settled.error !== undefined) {
            const error = settled.error
            const why = error?.code === 'EXIT' ? `${agent.name} stopped: ${String(error.data?.stderr ?? '').trim().split('\n').at(-1) || error.message}` : String(error?.message ?? error)
            warn('%s for %s: %s', agent.id, sid, why)
            throw fail(why, error?.code === AUTH_REQUIRED ? 'LOCAL_AGENT_SIGN_IN' : 'LOCAL_AGENT_FAILED')
          }
          yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        } finally {
          signal?.removeEventListener('abort', cancel)
          // The reader left before the agent finished (dsh stopped the turn): the agent stops too.
          if (settled === undefined) cancel()
          ended.abort()
          if (bridge.turn?.onUpdate === onUpdate) bridge.turn = undefined
          if (bridges.get(sid) === bridge) {
            if (bridge.conn.exited() !== undefined) bridges.delete(sid)
            else idleLater(sid, bridge)
          }
        }
      }
    }
  }

  // The adapter comes from dsh's own runtime (as dsh-qiao-gateway's), so it loads after install.
  const registering = (options.llm ? Promise.resolve(options.llm) : dshImport('@deepseek-ai/dsh-llm')).then((llm) => {
    if (disposed || typeof ctx.llm?.registerAdapter !== 'function') return
    const Adapter = adapterClass(llm)
    ctx.llm.registerAdapter([PROVIDER], new Adapter())
  }).catch(error => warn('not registered: %s', error?.message ?? error))
  rt.qiaoLocalAgentsReady = () => registering

  // ---- settings (设置 → 本机 Agent) ----
  const listView = () => AGENTS.map((agent) => {
    const found = locate(agent, { env: env(), exists: options.exists })
    return { id: agent.id, name: agent.name, on: enabled(agent.id), ...(found ? { path: found.path } : { install: installOf(agent, options.windows ?? process.platform === 'win32'), command: agent.commands[0].file }) }
  })
  const modelsChanged = () => { try { ctx.emit?.('llm/adapters-updated') } catch (error) { warn('model list not refreshed: %s', error?.message ?? error) } }

  // What could not be started, in the codes the settings pages say in words.
  const settingsError = error => Object.assign(new Error(String(error?.message ?? error)), { code: typeof error?.code === 'string' && error.code.startsWith('LOCAL_AGENT_') ? `bot/${error.code.toLowerCase().replace(/_/g, '-')}` : 'bot/local-agent-start' })

  async function setAgent(id, on) {
    const agent = agentOf(String(id ?? ''))
    if (agent === undefined) throw Object.assign(new Error('No such agent'), { code: 'bot/invalid' })
    const readOnly = rt.readOnly?.()
    if (readOnly !== undefined) throw new Error(readOnly)
    if (on === true) {
      // Started once and greeted: not installed, not starting, or a version Qiao cannot speak is said now.
      let started
      try {
        started = await start(agent, homedir())
      } catch (error) {
        throw settingsError(error)
      }
      started.conn.close()
      settings()[agent.id] = { on: true, at: Date.now() }
    } else {
      settings()[agent.id] = { on: false, at: Date.now() }
      for (const [sid, bridge] of [...bridges]) if (bridge.agent.id === agent.id) endBridge(sid)
    }
    await rt.save?.({ required: true })
    modelsChanged()
    // Bots on it go back to the team's default model, as when a model is gone (qiao/team-model.js).
    if (on !== true) await rt.qiaoModelGone?.(`${PREFIX}${agent.id}`)
    return listView()
  }

  /**
   * What a Bot on an agent can pick of the agent's own models and thinking levels, and what it has now. The agent is
   * started for it and asked in a session no message is sent in; the levels are those of the model picked.
   * @returns { agent, models, efforts, own: { model?, effort? }, pick: { model?, effort? } }: own is what the agent
   *   uses by its own settings.
   */
  async function optionsView(botId) {
    const bot = state.bots?.[botId]
    const agent = bot === undefined || !isLocalAgentRef(bot.model) ? undefined : agentOf(bot.model.slice(PREFIX.length))
    if (agent === undefined) return { models: [], efforts: [], own: {}, pick: {} }
    const pick = pickOf(botId, agent.id)
    const { conn } = await start(agent, homedir()).catch((error) => { throw settingsError(error) })
    try {
      const inTime = { signal: AbortSignal.timeout(options.startMs ?? START_MS) }
      const made = await conn.request('session/new', { cwd: homedir(), mcpServers: [] }, inTime)
      let config = made?.configOptions
      const own = Object.fromEntries(['model', 'effort'].flatMap((field) => {
        const value = optionFor(config, field)?.currentValue
        return typeof value === 'string' ? [[field, value]] : []
      }))
      const model = optionFor(config, 'model')
      const models = valuesOf(model)
      if (pick.model !== undefined && model !== undefined && pick.model !== own.model) {
        try {
          config = await setOption(conn, made.sessionId, model, pick.model) ?? config
        } catch (error) { warn('%s does not take the model %s: %s', agent.id, pick.model, error?.message ?? error) }
      }
      return { agent: agent.id, models, efforts: valuesOf(optionFor(config, 'effort')), own, pick: { ...pick } }
    } catch (error) {
      const code = error?.code === AUTH_REQUIRED ? 'bot/local-agent-sign-in' : 'bot/local-agent-start'
      throw Object.assign(new Error(`${agent.name} did not start: ${error?.message ?? error}`), { code })
    } finally {
      conn.close()
    }
  }

  /** The user's pick for a Bot: `model` and `effort` as the agent names them, null to follow the agent's own settings. */
  async function setPick(body) {
    const readOnly = rt.readOnly?.()
    if (readOnly !== undefined) throw new Error(readOnly)
    const bot = state.bots?.[String(body?.botId ?? '')]
    const agent = bot === undefined || !isLocalAgentRef(bot.model) ? undefined : agentOf(bot.model.slice(PREFIX.length))
    if (agent === undefined) throw Object.assign(new Error('This assistant does not run on an agent on this computer'), { code: 'bot/invalid' })
    const next = { ...pickOf(bot.id, agent.id) }
    for (const field of ['model', 'effort']) {
      const value = body[field]
      if (value === undefined) continue
      if (value === null || value === '') delete next[field]
      else if (typeof value === 'string' && value.length <= 200) next[field] = value
      else throw Object.assign(new Error(`${field} must be text`), { code: 'bot/invalid' })
    }
    const book = picks()
    for (const id of Object.keys(book)) if (state.bots?.[id] === undefined) delete book[id]
    book[bot.id] = { ...book[bot.id], [agent.id]: next }
    await rt.save?.({ required: true })
    return { pick: next }
  }

  Object.assign(rt, {
    qiaoLocalAgentOptions: body => optionsView(String(body?.botId ?? '')),
    qiaoSetLocalAgentOption: setPick,
    // refresh: 重新查找, for an agent installed while Qiao is open (no restart).
    qiaoLocalAgentsView: async (body) => {
      if (body?.refresh === true) await findAgain()
      return listView()
    },
    qiaoSetLocalAgent: (body) => setAgent(body?.id, body?.on === true),
  })
}

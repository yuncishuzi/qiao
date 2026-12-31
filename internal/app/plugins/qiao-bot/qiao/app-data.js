// Qiao's own data is not the user's files (user 12-16). In the preview a Main Bot asked to put a piece "in the 方案
// folder", which was not there, searched for it for two minutes and went into Qiao's own data: it listed the
// workspace data folder (.credentials.yaml, secrets.json, state.json …) and read state.json. Nothing there is the
// user's: it is Qiao's settings, chat records and keys. So the host refuses a Bot's file tools, searches and
// commands that reach that data, and says where the user's things are instead. What the user keeps under it stays
// open: the Bots' workspace (bot/workspace), downloads, attachments, skills, workbenches, memory. Agent chats (not
// a Bot) are left alone.
//
// Closed: under the Bot home (<data>/bot): Qiao's state files and folders listed in BOT_CLOSED, and the home
// itself (a listing of it); under the workspace data folder (<data>): the folders in DATA_CLOSED, its dot files and
// its settings files (.json, .yaml, .sqlite …), and the folder itself.
import { homedir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export const BOT_CLOSED = new Set(['state.json', 'state.lock', 'secrets.json', 'inflight.json', 'background-health.json', 'work-patterns.jsonl', 'schedule-adopted.json', 'ocr.json', 'task-steps', 'group-lines', 'push', 'learning', 'corrections', 'logs', 'side', 'btw'])
export const DATA_CLOSED = new Set(['sessions', 'storages', 'cache', 'integrations', 'remote', 'bot-sessions'])
const SETTINGS_FILE = /^(\.|qiao-.*\.jsonl?$)|\.(json|jsonl|ya?ml|sqlite(-wal|-shm)?|db|lock)$/i
const FILE_TOOLS = { read: 'file_path', write: 'file_path', edit: 'file_path', read_image: 'file_path', str_replace_editor: 'path', str_replace_based_edit_tool: 'path', document_render: 'path', sheet_read: 'path' }
const SEARCH_TOOLS = ['glob', 'grep']
const SHELL_TOOLS = ['bash', 'pwsh', 'terminal_open', 'terminal_send']

// Windows and macOS file systems ignore case.
const fold = text => (process.platform === 'linux' ? text : text.toLowerCase())
const flat = path => fold(String(path).replace(/\\/g, '/').replace(/\/+$/, ''))
const strings = value => (typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [])

/** The path below `root`, as its pieces, or undefined when `path` is not in it (or is it: []). Pure. */
function below(path, root) {
  const rel = relative(root, path)
  if (rel === '') return []
  if (rel.startsWith('..') || isAbsolute(rel)) return undefined
  return rel.split(sep).filter(Boolean)
}

/**
 * Whether `path` (absolute) is Qiao's own data: `home` is the Bot home (<data>/bot), `data` the workspace data
 * folder. Pure.
 */
export function appData(path, { home, data }) {
  const key = fold(resolve(path))
  const inHome = below(key, fold(resolve(home)))
  if (inHome !== undefined) {
    if (inHome.length === 0) return true
    const first = fold(inHome[0])
    return BOT_CLOSED.has(first) || /^(chat-index|usage)\.sqlite/.test(first) || (inHome.length === 1 && SETTINGS_FILE.test(first))
  }
  const inData = below(key, fold(resolve(data)))
  if (inData === undefined) return false
  if (inData.length === 0) return true
  const first = fold(inData[0])
  return DATA_CLOSED.has(first) || (inData.length === 1 && SETTINGS_FILE.test(first))
}

/**
 * The paths into the workspace data folder a command's text names: each place it writes `data` (also with `~`,
 * `$HOME` or an escaped space), with the rest of the path up to a quote, a space or a shell sign. Pure.
 */
export function pathsInText(text, data, home = homedir()) {
  let body = String(text ?? '').replace(/\\ /g, ' ').replace(/\\/g, '/')
  body = body.replace(/\$\{HOME\}|\$HOME|(^|[\s"'=(])~(?=\/)/g, (hit, lead = '') => `${hit.startsWith('$') ? '' : lead}${home.replace(/\\/g, '/')}`)
  const needle = flat(data)
  const hay = fold(body)
  const out = []
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length)) {
    const rest = /^[^\s"'`;|&)<>]*/.exec(body.slice(at + needle.length))[0]
    if (rest === '' || rest.startsWith('/')) out.push(`${data}${rest}`)
  }
  return out
}

/**
 * The paths a command's text names with `..` (`cat ../secrets.json`, `ls -la ..`, `grep -r x ../..`), resolved
 * from `cwd` (the Bot's workspace): a Bot that does not find a folder goes up from there into Qiao's data (review
 * 12-16). A `cd` in the command moves where the later ones start (`cd 方案 && ls ..` stays in the workspace); the
 * `cd` target is a path it names too. Pure.
 */
export function upPathsInText(text, cwd, home = homedir()) {
  const out = []
  const TOKEN = /^[^\s"'`;|&)<>]*/
  let at = cwd
  // A cd carries over to the next line, as in the shell; a ( before it (a subshell) still reads as a cd.
  for (const segment of String(text ?? '').split(/&&|\|\||[;|\n]/)) {
    const cd = /^\s*\(?\s*(?:cd|Set-Location|sl|pushd)\s+(?:-\S+\s+)*["']?([^"'\s;|&)]+)/i.exec(segment)
    if (cd) {
      at = resolve(at, cd[1].replace(/^~(?=[\\/]|$)/, home).replace(/\\/g, '/'))
      out.push(at)
      continue
    }
    // `..` as a path: followed by a slash, or a word of its own (`ls ..`). A quoted bare '..' is a string in code
    // (path.join(__dirname, '..')), not where the shell goes.
    for (const hit of segment.matchAll(/(?:^|[\s"'=(:])(\.\.(?=[\\/]|$|[\s;|&)<>]))/g)) {
      const rest = TOKEN.exec(segment.slice(hit.index + hit[0].length - 2))[0]
      out.push(resolve(at, rest.replace(/\\/g, '/')))
    }
  }
  return out
}

export const REFUSAL = (shown, workspace) => `Not done: ${shown} is Qiao's own data (its settings, chat records and keys), not the user's files, so Bots do not read, search or change it — nothing of the user's is there. What the user calls a folder or a file is in your workspace${workspace ? ` (${workspace})` : ''} or a folder they linked; when it is not there, make it in the workspace, or ask the user where it is.`

export function install(rt) {
  const { ctx } = rt
  const roots = () => ({ home: rt.home, data: rt.dshHome })
  const isBot = exec => {
    const parent = exec.agent?.session?.header?.parentSession
    return (rt.selfOf?.(exec.agent?.id) ?? rt.selfOf?.(exec.agent?.session?.id) ?? (parent === undefined ? undefined : rt.selfOf?.(parent))) !== undefined
  }
  const closedIn = (exec) => {
    if (typeof rt.home !== 'string' || typeof rt.dshHome !== 'string') return undefined
    const args = exec.arguments ?? {}
    let base
    try { base = rt.sessionFolder?.(exec.agent?.session ?? exec.agent) } catch { base = undefined }
    const at = path => (typeof path === 'string' && path.trim() !== '' ? resolve(base ?? rt.home, path.replace(/^~(?=[\\/])/, homedir())) : undefined)
    const hit = path => (path !== undefined && appData(path, roots()) ? path : undefined)
    if (exec.name in FILE_TOOLS) return hit(at(args[FILE_TOOLS[exec.name]]))
    if (SEARCH_TOOLS.includes(exec.name)) {
      const where = at(typeof args.path === 'string' && args.path !== '' ? args.path : undefined)
      // A pattern going up (../*.json) goes up from the search's own folder.
      const up = typeof args.pattern === 'string' && /^\.\.(?=$|[\\/])/.test(args.pattern) ? args.pattern.replace(/[*?[{].*$/, '') : undefined
      const pattern = up !== undefined ? (where !== undefined ? resolve(where, up) : at(up)) : typeof args.pattern === 'string' && /^([a-z]:|[\\/]|~)/i.test(args.pattern) ? at(args.pattern.replace(/[*?[{].*$/, '')) : undefined
      return hit(where) ?? hit(pattern)
    }
    if (exec.name === 'working_directory') return hit(at(args.cd))
    if (SHELL_TOOLS.includes(exec.name)) {
      const text = strings(args).join('\n')
      // `..` goes up from where the command runs: the workdir it passes (relative to the session folder, as dsh
      // resolves it), else the session folder. Only the command itself is read for it, not its description.
      const workdir = typeof args.workdir === 'string' && args.workdir !== '' ? args.workdir : undefined
      const from = workdir === undefined ? base : isAbsolute(workdir) ? workdir : base === undefined ? undefined : resolve(base, workdir)
      const command = strings(args.command ?? args.input ?? args.text).join('\n')
      return pathsInText(text, rt.dshHome).find(path => appData(path, roots())) ?? (from === undefined ? undefined : upPathsInText(command, from).find(path => appData(path, roots())))
    }
    return undefined
  }
  const refusal = (exec) => {
    if (!isBot(exec)) return undefined
    const path = closedIn(exec)
    if (path === undefined) return undefined
    let workspace
    try { workspace = rt.sessionFolder?.(exec.agent?.session ?? exec.agent) } catch { workspace = undefined }
    return REFUSAL(path, workspace)
  }
  // Before an approval card (a delete there would ask first, then be refused); the execute hook is the backstop.
  ctx.on('tools/pre-execute', async (exec, next) => {
    const reason = refusal(exec)
    return reason === undefined ? next() : { kind: 'deny', reason }
  }, { prepend: true })
  ctx.on('tools/execute', async (exec, next) => {
    const reason = refusal(exec)
    if (reason !== undefined) throw new Error(reason)
    return next()
  })
  rt.qiaoAppDataRefusal = refusal
}

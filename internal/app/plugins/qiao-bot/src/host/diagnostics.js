// Diagnostics: what went wrong on this host. DSH mounts no exporter for ctx.logger once
// it has started, so warnings would otherwise reach only stderr. Entries are kept in
// memory and in <home>/logs/diagnostics.jsonl. Every text is cleaned of saved keys,
// credential-like strings and the home folder before it is kept.
import { appendFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { format } from 'node:util'

export const KEEP = 200
const LOG_MAX_BYTES = 1 << 20
const STACK_LINES = 8
const TEXT_MAX = 2000

const quote = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Shapes of credentials that are not saved keys: provider keys, bearer tokens, and
// token or key parameters in addresses (the Web login address carries one).
const CREDENTIALS = [
  [/\bsk-[A-Za-z0-9_*.-]{6,}/g, 'sk-[hidden]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g, '[hidden]'],
  [/\bgithub_pat_[A-Za-z0-9_]{16,}/g, '[hidden]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[hidden]'],
  [/\bxox[baprs]-[A-Za-z0-9-]{8,}/g, '[hidden]'],
  [/\bAIza[A-Za-z0-9_-]{20,}/g, '[hidden]'],
  // JSON web tokens: three base64url parts, the first always starting eyJ.
  [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, '[hidden]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=*-]{8,}/gi, '$1 [hidden]'],
  [/([?&#](?:token|access_token|api_key|apikey|key|secret|password)=)[^&\s"']+/gi, '$1[hidden]'],
  [/(["']?(?:api[_-]?key|authorization|x-api-key|password|secret)["']?\s*[:=]\s*["']?)[^\s"',}]{6,}/gi, '$1[hidden]'],
]

export function cleanText(text, { redact = value => value, home = homedir() } = {}) {
  let out = redact(String(text ?? ''))
  for (const [pattern, replacement] of CREDENTIALS) out = out.replace(pattern, replacement)
  if (home && home.length > 1) {
    out = out.replace(new RegExp(quote(home), 'g'), '~')
    // JSON and Windows paths spell the same folder with doubled or forward slashes.
    const slashes = home.replace(/\\/g, '/')
    if (slashes !== home) out = out.replace(new RegExp(quote(slashes), 'g'), '~')
    const doubled = home.replace(/\\/g, '\\\\')
    if (doubled !== home) out = out.replace(new RegExp(quote(doubled), 'g'), '~')
  }
  return out.length > TEXT_MAX ? `${out.slice(0, TEXT_MAX)}…` : out
}

const errorText = error => `${error.name && error.name !== 'Error' ? `${error.name}: ` : ''}${error.message}`

export function install(rt) {
  const { ctx, home, config } = rt
  const logPath = join(home, 'logs', 'diagnostics.jsonl')
  const toFile = config.diagnosticsFile !== false
  let fresh = []
  let writing = Promise.resolve()
  let fileFailed = false
  let stopped = false

  // The log is written in the background. A stop waits for what is queued and writes
  // nothing after it, so nothing changes in `home` once the plugin has stopped.
  ctx.effect(() => () => {
    stopped = true
    return writing
  }, 'ds-bot: diagnostics log')

  const clean = text => cleanText(text, { redact: rt.redactSecrets })

  // Entries from earlier runs, read once; new ones are kept apart until then.
  const earlier = toFile
    ? readFile(logPath, 'utf8').then(text => text.split('\n').filter(Boolean).slice(-KEEP).flatMap((line) => {
        try {
          const entry = JSON.parse(line)
          return typeof entry?.time === 'number' && typeof entry.text === 'string' ? [entry] : []
        } catch {
          return []
        }
      }), () => [])
    : Promise.resolve([])
  let cleared = 0

  const append = (entry) => {
    if (!toFile || stopped) return
    writing = writing.then(async () => {
      await mkdir(dirname(logPath), { recursive: true })
      const size = await stat(logPath).then(info => info.size, () => 0)
      if (size > LOG_MAX_BYTES) await rename(logPath, `${logPath}.1`)
      await appendFile(logPath, `${JSON.stringify(entry)}\n`, 'utf8')
    }).catch((error) => {
      if (fileFailed) return
      fileFailed = true
      console.error('[ds-bot] diagnostics log not written:', error?.code ?? clean(error?.message ?? String(error)))
    })
  }

  // `fields`: source ('host', 'turn', 'api'), level, code, status, bot, where, sessionId, stack.
  const note = ({ level = 'error', source = 'host', text, stack, ...fields }) => {
    const entry = { time: Date.now(), level, source, text: clean(text) }
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && value !== null && value !== '') entry[key] = typeof value === 'string' ? clean(value) : value
    }
    // Frames only: the first line repeats the message, which is already the text.
    const frames = typeof stack === 'string' ? stack.split('\n').filter(line => /^\s+at /.test(line)).slice(0, STACK_LINES).map(line => line.trim()) : []
    if (frames.length > 0) entry.stack = clean(frames.join('\n'))
    fresh.push(entry)
    if (fresh.length > KEEP) fresh = fresh.slice(-KEEP)
    append(entry)
    return entry
  }

  const warn = (template, ...args) => {
    const error = args.find(arg => arg instanceof Error)
    const line = clean(format(template, ...args.map(arg => (arg instanceof Error ? errorText(arg) : arg))))
    const frames = typeof error?.stack === 'string' ? error.stack.split('\n').filter(item => /^\s+at /.test(item)).slice(0, STACK_LINES).map(item => item.trim()) : []
    ctx.logger.warn('%s', line)
    console.error(`[ds-bot] ${line}${frames.length > 0 ? `\n${clean(frames.join('\n'))}` : ''}`)
    note({
      level: 'warn',
      source: 'host',
      text: line.replace(/^ds-bot: /, ''),
      code: typeof error?.code === 'string' ? error.code : undefined,
      stack: error?.stack,
    })
  }

  const entries = async () => {
    const old = (await earlier).filter(entry => entry.time > cleared)
    return [...old, ...fresh].slice(-KEEP).map(entry => ({
      ...entry,
      text: clean(entry.text),
      ...(entry.stack ? { stack: clean(entry.stack) } : {}),
    }))
  }

  async function clear() {
    cleared = Date.now()
    fresh = []
    if (!toFile || stopped) return
    writing = writing.then(() => writeFile(logPath, '', 'utf8')).catch(() => {})
    await writing
  }

  Object.assign(rt, { warn, noteFailure: note, diagnostics: { clear, entries } })
}

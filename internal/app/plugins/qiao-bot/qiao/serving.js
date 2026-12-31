// Telling a background job that serves (a dev or preview server, a watcher) from one that
// works towards an end (a build, tests), from what the host sees of it: its command and
// what it printed, and whether a port it names answers on this computer (Bot spec §26).
// A job that serves never ends, so while it counted as work it held a Bot's answer and a
// group's posted work for a day; Bots were told to declare such jobs, which they did when
// someone reminded them. Pure but for the probe.
import { connect } from 'node:net'

// What is read of a job's output: servers say where they listen early on.
export const OUTPUT_READ_MAX = 64 * 1024
export const PROBE_TIMEOUT_MS = 400

const LOCAL_HOST = String.raw`(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|::1?)`
const PORT = String.raw`(\d{2,5})`
const PATTERNS = [
  // http://localhost:5173/, 0.0.0.0:8765, [::]:3000
  new RegExp(String.raw`(?:https?://)?${LOCAL_HOST}:${PORT}\b`, 'gi'),
  // Serving HTTP on 0.0.0.0 port 8765, listening on port 3000, port: 8080
  new RegExp(String.raw`\b(?:listen(?:ing)?|serving|server|running|started)\b[^\n]{0,60}?\bport\b[\s:=]*${PORT}\b`, 'gi'),
  // listening on :3000, Listening on 3000
  new RegExp(String.raw`\blisten(?:ing)?\s+(?:on\s+)?(?:\S*:)?${PORT}\b`, 'gi'),
]
// What the command itself says: --port 8765, -p 3000, http.server 8765, PORT=3000.
const COMMAND_PATTERNS = [
  new RegExp(String.raw`--port[=\s]+${PORT}\b`, 'gi'),
  new RegExp(String.raw`(?:^|\s)-p\s+${PORT}\b`, 'gi'),
  new RegExp(String.raw`\bhttp\.server\s+${PORT}\b`, 'gi'),
  new RegExp(String.raw`\bPORT=${PORT}\b`, 'g'),
]
// Watchers say so and then wait.
const WATCHING = /\b(?:watching for (?:file )?changes|watching (?:files|for)|waiting for (?:file )?changes|\[watch\]|watch mode)\b/i

// The ports a job's command and output name, most likely first.
export function portsIn(output = '', command = '') {
  const found = []
  const take = (text, patterns) => {
    for (const pattern of patterns) {
      pattern.lastIndex = 0
      for (const match of String(text).matchAll(pattern)) {
        const port = Number(match[1])
        if (port >= 1 && port <= 65535 && !found.includes(port)) found.push(port)
      }
    }
  }
  take(output, PATTERNS)
  take(command, COMMAND_PATTERNS)
  return found
}

export const watching = (output = '') => WATCHING.test(String(output))

// Whether something listens on this computer's `port`.
export function probe(port, timeoutMs = PROBE_TIMEOUT_MS) {
  const one = host => new Promise((resolve) => {
    const socket = connect({ host, port })
    const done = (ok) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
  return one('127.0.0.1').then(ok => ok || one('::1'))
}

// Why a job serves, or undefined: a port it names answers, or it watches for changes.
export async function servingReason({ output = '', command = '' }, check = probe) {
  for (const port of portsIn(output, command).slice(0, 4)) {
    if (await check(port)) return `listening on port ${port}`
  }
  if (watching(output)) return 'watching for changes'
  return undefined
}

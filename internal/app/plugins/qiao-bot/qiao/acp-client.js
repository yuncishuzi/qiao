// The client half of ACP (Agent Client Protocol, protocol version 1): JSON-RPC 2.0, one JSON object a line,
// over the stdin and stdout of an agent program Qiao starts (local-agents spec 2026-12-18 §3). Qiao is the client:
// it calls `initialize`, `session/new`, `session/load`, `session/prompt` and sends `session/cancel`; the agent
// streams `session/update` and asks `session/request_permission` back.
//
// Node's standard library only; nothing of the ACP SDK (it is a dsh runtime dependency, not Qiao's).
import { execFileSync, spawn as nodeSpawn } from 'node:child_process'

export const PROTOCOL_VERSION = 1

// JSON-RPC's own codes, and ACP's for a sign-in the agent still needs.
export const METHOD_NOT_FOUND = -32601
export const AUTH_REQUIRED = -32000

/** A failure of the connection or an error answer of the agent: `code` is a string of Qiao's or the JSON-RPC number. */
export class AcpError extends Error {
  constructor(message, code, data) {
    super(message)
    this.name = 'AcpError'
    this.code = code
    if (data !== undefined) this.data = data
  }
}

// What the agent printed on stderr, its last part only: the reason a start failed is near the end.
const STDERR_KEPT = 4000

/**
 * A program's process and every process under it (POSIX, from `ps`): an agent runs the real CLI and
 * its commands as children, which outlive a signal sent to the agent alone. The agent stays in dsh's
 * process group (Qiao's force-quit ends that group whole), so the tree is found by parent ids.
 * Only the program itself when `ps` cannot be read.
 */
export function processTree(pid, { ps } = {}) {
  let out
  try {
    out = ps ? ps() : execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] })
  } catch {
    return [pid]
  }
  const children = new Map()
  for (const line of String(out).split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number)
    if (!Number.isInteger(child) || !Number.isInteger(parent) || child === parent) continue
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push(child)
  }
  const tree = [pid]
  for (let at = 0; at < tree.length && tree.length < 1000; at += 1) tree.push(...(children.get(tree[at]) ?? []).filter(child => !tree.includes(child)))
  return tree
}

/**
 * Starts an agent program and talks ACP with it.
 * @param options.file - the program (an absolute path).
 * @param options.args - its arguments.
 * @param options.cwd - where it runs.
 * @param options.env - its environment.
 * @param options.windowsVerbatimArguments - for a `cmd.exe /c` wrapper on Windows.
 * @param options.onRequest - (method, params) => result, or throws an AcpError: what the agent asks the client.
 * @param options.onNotification - (method, params) => void.
 * @param options.spawn - child_process.spawn (tests).
 * @param options.windows - Windows rules for ending the program.
 * @returns { request, notify, close, closed, stderr, pid, exited }
 */
export function connect({ file, args = [], cwd, env, windowsVerbatimArguments = false, onRequest = () => { throw new AcpError('Method not found', METHOD_NOT_FOUND) }, onNotification = () => {}, spawn = nodeSpawn, windows = process.platform === 'win32' }) {
  const pending = new Map()
  let nextId = 1
  let errText = ''
  let exited
  let child
  let resolveClosed
  const closed = new Promise((resolve) => { resolveClosed = resolve })

  const fail = (error) => {
    if (exited !== undefined) return
    exited = error
    for (const { reject } of pending.values()) reject(error)
    pending.clear()
    resolveClosed(error)
  }

  try {
    child = spawn(file, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...(windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}) })
  } catch (error) {
    const failure = new AcpError(`could not start ${file}: ${error?.message ?? error}`, error?.code === 'ENOENT' ? 'NOT_FOUND' : 'START', { cause: error?.code })
    fail(failure)
    return { request: () => Promise.reject(failure), notify: () => {}, close: () => {}, closed, stderr: () => '', pid: undefined, exited: () => exited }
  }

  const write = (message) => {
    if (exited !== undefined || !child.stdin?.writable) return false
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`)
      return true
    } catch {
      return false
    }
  }

  const answer = async (message) => {
    try {
      const result = await onRequest(message.method, message.params ?? {})
      write({ jsonrpc: '2.0', id: message.id, result: result ?? null })
    } catch (error) {
      const code = Number.isInteger(error?.code) ? error.code : -32603
      write({ jsonrpc: '2.0', id: message.id, error: { code, message: String(error?.message ?? error) } })
    }
  }

  const receive = (line) => {
    let message
    try { message = JSON.parse(line) } catch { return }
    if (message === null || typeof message !== 'object') return
    const isResponse = message.id !== undefined && message.id !== null && ('result' in message || 'error' in message) && typeof message.method !== 'string'
    if (isResponse) {
      const waiter = pending.get(message.id)
      if (waiter === undefined) return
      pending.delete(message.id)
      if (message.error !== undefined && message.error !== null) {
        waiter.reject(new AcpError(String(message.error.message ?? 'agent error'), message.error.code, message.error.data))
      } else {
        waiter.resolve(message.result)
      }
      return
    }
    if (typeof message.method !== 'string') return
    if (message.id !== undefined && message.id !== null) {
      void answer(message)
      return
    }
    try { onNotification(message.method, message.params ?? {}) } catch { /* a listener's failure is not the agent's */ }
  }

  let buffered = ''
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk) => {
    buffered += chunk
    let at = buffered.indexOf('\n')
    while (at !== -1) {
      const line = buffered.slice(0, at).trim()
      buffered = buffered.slice(at + 1)
      if (line !== '') receive(line)
      at = buffered.indexOf('\n')
    }
  })
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk) => {
    errText = (errText + chunk).slice(-STDERR_KEPT)
  })
  child.stdin?.on('error', () => { /* the exit says why */ })
  child.on('error', (error) => {
    fail(new AcpError(`could not start ${file}: ${error?.message ?? error}`, error?.code === 'ENOENT' ? 'NOT_FOUND' : 'START', { cause: error?.code }))
  })
  child.on('exit', (code, signal) => {
    fail(new AcpError(`the agent exited (${signal ?? code})`, 'EXIT', { exitCode: code, signal, stderr: errText }))
  })

  /**
   * One call to the agent.
   * @param signal - gives up waiting (the call itself is not withdrawn: ACP has no such message).
   */
  const request = (method, params, { signal } = {}) => {
    if (exited !== undefined) return Promise.reject(exited)
    const id = nextId++
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        pending.delete(id)
        reject(new AcpError(`${method} given up`, 'ABORTED'))
      }
      if (signal?.aborted) return onAbort()
      signal?.addEventListener('abort', onAbort, { once: true })
      pending.set(id, {
        resolve: (value) => { signal?.removeEventListener('abort', onAbort); resolve(value) },
        reject: (error) => { signal?.removeEventListener('abort', onAbort); reject(error) },
      })
      if (!write({ jsonrpc: '2.0', id, method, params: params ?? {} })) {
        pending.delete(id)
        reject(exited ?? new AcpError(`${method} not sent: the agent's input is closed`, 'EXIT'))
      }
    })
  }

  const notify = (method, params) => write({ jsonrpc: '2.0', method, params: params ?? {} })

  /**
   * Ends the program and what it started: its input closes, then TERM, then KILL after `graceMs` for those
   * still there. On Windows `taskkill /T /F` ends the tree at once (an npm program runs under cmd.exe, and
   * Node's own kill ends only that).
   */
  const close = (graceMs = 2000) => {
    if (exited !== undefined) return
    try { child.stdin?.end() } catch { /* gone */ }
    if (windows && Number.isInteger(child.pid)) {
      try {
        const taskkill = nodeSpawn(env?.SystemRoot ? `${env.SystemRoot}\\System32\\taskkill.exe` : 'taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
        taskkill.on('error', () => { try { child.kill() } catch { /* gone */ } })
        taskkill.unref?.()
      } catch {
        try { child.kill() } catch { /* gone */ }
      }
      return
    }
    const tree = Number.isInteger(child.pid) ? processTree(child.pid) : []
    const signal = (name) => {
      for (const pid of tree) {
        try { process.kill(pid, name) } catch { /* gone */ }
      }
    }
    if (tree.length > 0) signal('SIGTERM')
    else try { child.kill('SIGTERM') } catch { /* gone */ }
    const timer = setTimeout(() => {
      if (tree.length > 0) signal('SIGKILL')
      else if (exited === undefined) try { child.kill('SIGKILL') } catch { /* gone */ }
    }, graceMs)
    timer.unref?.()
  }

  return { request, notify, close, closed, stderr: () => errText, pid: child.pid, exited: () => exited }
}

/** The `initialize` request Qiao sends: no file system or terminal of its own (spec §6: the agent uses its own tools). */
export function initializeParams(version = '0') {
  return {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: 'qiao', title: 'Qiao', version: String(version) },
  }
}

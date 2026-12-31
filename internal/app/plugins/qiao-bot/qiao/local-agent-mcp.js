// Qiao's tools for an agent on this computer (local-agents spec §8.2): a small MCP server on 127.0.0.1
// that each Bot chat's agent reaches with its own token. Streamable HTTP with JSON answers only (the
// protocol lets a server answer a POST with one JSON body; nothing here pushes to the agent): initialize,
// ping, tools/list, tools/call. An agent that takes no HTTP gets the same server through the stdio relay
// next to this file (local-agent-mcp-relay.mjs).
//
// Who may call: a request with no token of a running chat, with a browser's Origin, or with a Host other
// than this loopback address is refused (§8.4: other programs and web pages on the computer).
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'

export const SERVER_NAME = 'qiao'
/** The relay an agent without HTTP MCP runs (with Qiao's own node): stdio in, this server out. */
export const RELAY = fileURLToPath(new URL('./local-agent-mcp-relay.mjs', import.meta.url))
/** The variables the relay reads, set by the agent from the MCP server entry Qiao gives it. */
export const RELAY_URL_VAR = 'QIAO_AGENT_MCP_URL'
export const RELAY_TOKEN_VAR = 'QIAO_AGENT_MCP_TOKEN'
/** MCP versions this server answers in; another one asked for gets the first. */
export const PROTOCOL_VERSIONS = Object.freeze(['2025-06-18', '2025-03-26', '2024-11-05', '2025-11-25'])
const PATH = '/mcp'
const MAX_BODY = 8 * 1024 * 1024
/** The longest tool name given out: the agent puts its own prefix before it (mcp__qiao__…, 64 at most). */
export const NAME_MAX = 48

/**
 * Tools not given to the agent (spec §8.2): what it has its own of (commands, files, file search, pictures,
 * the web, background jobs, a to-do list), the loaders (every group is loaded for it at the start), and the
 * saved keys (their values reach only Qiao's own commands, never the agent's).
 */
export const OWN_TOOLS = Object.freeze(new Set([
  // Commands on every system: bash, Windows' pwsh, the terminal tools (their environment holds the Bot's saved keys).
  'bash', 'pwsh', 'terminal_open', 'terminal_send', 'run_code',
  'read', 'write', 'edit', 'apply_patch', 'str_replace_editor', 'str_replace_based_edit_tool', 'glob', 'grep', 'list_dir', 'read_image', 'todo_write',
  'job_output', 'job_list', 'job_kill', 'web_search', 'web_fetch', 'load_tools',
  'plugin_manager', 'cordis_inspect', 'ask_user_question', 'create_goal', 'update_goal', 'get_goal',
  'request_secret', 'list_secrets',
]))
export const isOwnTool = name => OWN_TOOLS.has(name) || /(^|__)load_tools$/.test(name) || /^terminal_/.test(name)

const clean = name => name.replace(/[^A-Za-z0-9_-]/g, '_')

/**
 * The name the agent sees for each tool (spec §8.2): a Qiao tool as it is; a tool of an MCP server Qiao is
 * connected to without `mcp__` (Qiao's own knowledge-base server `qiao` without its name either); only
 * letters, digits, _ and -, NAME_MAX at most; a clash keeps the longer form, then a number. Names given out
 * before keep their tool, and are not given to another. Pure.
 * @param names - dsh tool names, in the order they are listed.
 * @param pinned - Map of name given out before → its dsh name.
 * @returns Map of dsh name → name given out.
 */
export function mcpNames(names, pinned = new Map()) {
  const given = new Map()
  const taken = new Set(pinned.keys())
  for (const [out, name] of pinned) if (names.includes(name)) given.set(name, out)
  names = names.filter(name => !given.has(name))
  const fit = (name) => {
    const short = clean(name).slice(0, NAME_MAX)
    if (!taken.has(short)) return short
    for (let n = 2; ; n += 1) {
      const numbered = `${short.slice(0, NAME_MAX - String(n).length - 1)}_${n}`
      if (!taken.has(numbered)) return numbered
    }
  }
  // Qiao's own tools first, so a connected server's tool never takes one of their names.
  const own = names.filter(name => !name.startsWith('mcp__'))
  const connected = names.filter(name => name.startsWith('mcp__'))
  for (const name of own) {
    const out = fit(name)
    given.set(name, out)
    taken.add(out)
  }
  for (const name of connected) {
    const match = /^mcp__(.+?)__(.+)$/.exec(name)
    const wanted = match === null ? name : match[1] === SERVER_NAME ? match[2] : `${match[1]}__${match[2]}`
    const short = clean(wanted).slice(0, NAME_MAX)
    const out = taken.has(short) ? fit(match === null ? name : `${match[1]}__${match[2]}`) : short
    given.set(name, out)
    taken.add(out)
  }
  return given
}

/**
 * The tools given to the agent: the Bot's own list without what the agent has itself, as MCP tools. Pure.
 * @param defs - dsh tool definitions ({ name, description, parameters }).
 * @returns [{ name, dsh, description, inputSchema }]
 */
export function mcpTools(defs, pinned) {
  const served = (Array.isArray(defs) ? defs : []).filter(def => typeof def?.name === 'string' && !isOwnTool(def.name))
  const names = mcpNames(served.map(def => def.name), pinned)
  return served.map((def) => {
    const schema = def.parameters !== null && typeof def.parameters === 'object' ? def.parameters : {}
    return {
      name: names.get(def.name),
      dsh: def.name,
      description: typeof def.description === 'string' ? def.description : '',
      inputSchema: { ...schema, type: 'object' },
    }
  })
}

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result })

/**
 * The server. One for all chats, started when the first agent needs it.
 * @param options.list - async (sessionId) => MCP tools ({ name, description, inputSchema }[]).
 * @param options.call - async (sessionId, name, args, signal) => MCP CallToolResult.
 * @param options.version - Qiao's version, for serverInfo.
 * @param options.warn - (format, ...args).
 */
export function createMcpEndpoint({ list, call, version = '0', warn = () => {} }) {
  const grants = new Map()
  // Calls running, by token and request id: the agent's notifications/cancelled stops one.
  const running = new Map()
  const runKey = (token, id) => `${token}\u0000${JSON.stringify(id)}`
  let server
  let starting
  let port

  function grant(sessionId) {
    const token = randomBytes(32).toString('base64url')
    grants.set(token, sessionId)
    return token
  }
  function revoke(token) {
    grants.delete(token)
    for (const [key, stop] of running) if (key.startsWith(`${token}\u0000`)) stop.abort()
  }

  function start() {
    starting ??= new Promise((resolve, reject) => {
      const made = createServer((req, res) => { void serve(req, res) })
      made.on('error', (error) => { if (port === undefined) reject(error); else warn('MCP server: %s', error?.message ?? error) })
      made.listen(0, '127.0.0.1', () => {
        port = made.address().port
        server = made
        resolve()
      })
      made.unref?.()
    }).catch((error) => {
      starting = undefined
      throw error
    })
    return starting.then(() => ({ url: `http://127.0.0.1:${port}${PATH}` }))
  }

  function close() {
    grants.clear()
    for (const stop of running.values()) stop.abort()
    running.clear()
    if (server !== undefined) {
      server.close()
      server.closeAllConnections?.()
    }
    server = undefined
    starting = undefined
    port = undefined
  }

  const send = (res, status, body, headers = {}) => {
    if (res.writableEnded || res.destroyed) return
    if (body === undefined) {
      res.writeHead(status, headers)
      res.end()
      return
    }
    const text = JSON.stringify(body)
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), ...headers })
    res.end(text)
  }

  async function serve(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      // A web page's request carries its Origin; an agent's MCP client sends none.
      if (req.headers.origin !== undefined) return send(res, 403, rpcError(null, -32001, 'Forbidden'))
      const host = String(req.headers.host ?? '')
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return send(res, 403, rpcError(null, -32001, 'Forbidden'))
      if (url.pathname !== PATH) return send(res, 404, rpcError(null, -32001, 'Not found'))
      const auth = /^Bearer (\S+)$/.exec(String(req.headers.authorization ?? ''))
      const sessionId = auth === null ? undefined : grants.get(auth[1])
      if (sessionId === undefined) return send(res, 401, rpcError(null, -32001, 'Unauthorized'))
      if (req.method !== 'POST') return send(res, 405, undefined, { allow: 'POST' })

      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > MAX_BODY) return send(res, 413, rpcError(null, -32600, 'Request too large'))
        chunks.push(chunk)
      }
      let body
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        return send(res, 400, rpcError(null, -32700, 'Parse error'))
      }
      // The agent hung up (its own timeout, or it stopped): what this request runs stops with it.
      const gone = new AbortController()
      res.on('close', () => { if (!res.writableEnded) gone.abort() })
      const batch = Array.isArray(body)
      const answers = []
      for (const message of batch ? body : [body]) {
        const answer = await handle(sessionId, auth[1], message, gone.signal)
        if (answer !== undefined) answers.push(answer)
      }
      // Notifications and responses only: accepted, nothing to say.
      if (answers.length === 0) return send(res, 202)
      return send(res, 200, batch ? answers : answers[0])
    } catch (error) {
      warn('MCP request failed: %s', error?.message ?? error)
      return send(res, 500, rpcError(null, -32603, 'Internal error'))
    }
  }

  async function handle(sessionId, token, message, signal) {
    if (message === null || typeof message !== 'object' || message.jsonrpc !== '2.0') return rpcError(message?.id, -32600, 'Invalid request')
    const { id, method, params } = message
    // The agent gave a call up (its own timeout, or it stopped): the call stops, its card goes.
    if (method === 'notifications/cancelled' && (id === undefined || id === null)) {
      running.get(runKey(token, params?.requestId))?.abort()
      return undefined
    }
    // Another notification (initialized…) or the agent's answer to a request of ours (we make none).
    if (id === undefined || id === null || typeof method !== 'string') return undefined
    try {
      if (method === 'initialize') {
        const asked = params?.protocolVersion
        return rpcResult(id, {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, title: 'Qiao', version: String(version) },
        })
      }
      if (method === 'ping') return rpcResult(id, {})
      if (method === 'tools/list') {
        const tools = await list(sessionId)
        return rpcResult(id, { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) })
      }
      if (method === 'tools/call') {
        if (typeof params?.name !== 'string') return rpcError(id, -32602, 'Tool name missing')
        const args = params.arguments !== null && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {}
        const key = runKey(token, id)
        const stop = new AbortController()
        running.set(key, stop)
        try {
          return rpcResult(id, await call(sessionId, params.name, args, AbortSignal.any([signal, stop.signal])))
        } finally {
          if (running.get(key) === stop) running.delete(key)
        }
      }
      return rpcError(id, -32601, 'Method not found')
    } catch (error) {
      warn('MCP %s failed: %s', method, error?.message ?? error)
      return rpcError(id, -32603, String(error?.message ?? error))
    }
  }

  return {
    start,
    grant,
    revoke,
    close,
    /** For tests: the port, once started. */
    port: () => port,
  }
}

/**
 * The MCP server entry for ACP's `session/new` and `session/load`: HTTP when the agent takes it, else the
 * stdio relay run with this Node.
 */
export function mcpServerEntry({ url, token, http, node = process.execPath }) {
  if (http) return { type: 'http', name: SERVER_NAME, url, headers: [{ name: 'Authorization', value: `Bearer ${token}` }] }
  return {
    name: SERVER_NAME,
    command: node,
    args: [RELAY],
    env: [{ name: RELAY_URL_VAR, value: url }, { name: RELAY_TOKEN_VAR, value: token }],
  }
}

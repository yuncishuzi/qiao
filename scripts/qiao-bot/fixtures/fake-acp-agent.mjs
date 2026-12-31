// A stand-in ACP agent for scripts/qiao-bot/local-agents.test.mjs: JSON-RPC over stdio, one object a line.
// What it does in a turn is picked by the prompt's last text block:
//   hello          a thought, a tool call, then "Hi there"
//   echo           the prompt it got, as JSON text
//   whoami         its session id, process id and whether the session was loaded
//   env            whether KB_API_KEY reached it
//   perm <cmd>     asks permission to run <cmd>, then says what it was answered
//   permdel <path> asks permission to delete <path>
//   permjson <json> asks permission for the tool call <json> (its `options`: the choices offered)
//   slow           waits for session/cancel, then answers cancelled
//   late           on session/cancel says "LATE-A", 200 ms later "LATE-B", then answers cancelled
//   hang           never answers, not even a cancel
//   pause          says "after pause" 500 ms on
//   kid            starts a program of its own and says its process id
//   mcpservers     the MCP servers it was given for this session, as JSON
//   mcplist        the names of the tools on the MCP server "qiao"
//   mcp <tool> <json>  calls a tool on the MCP server "qiao" and says "MCP <result as JSON>"
// FAKE_ACP_AUTH=1: session/new answers that a sign-in is needed. FAKE_ACP_VERSION: the protocol version it speaks.
// FAKE_ACP_SLOW_START=<ms>: initialize answers that late. FAKE_ACP_HANG_NEW=1: session/new never answers.
// FAKE_ACP_HANG_LOAD=1: session/load never answers. FAKE_ACP_NO_HTTP=1: it takes no HTTP MCP servers (stdio only).
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline'

// FAKE_ACP_MODELS=1: sessions have a model (small, big) and a thinking level (big has one more); 'config' says them.
const configs = new Map()
const configOf = (sessionId) => {
  if (process.env.FAKE_ACP_MODELS !== '1') return undefined
  const now = configs.get(sessionId) ?? { model: 'small', effort: process.env.FAKE_ACP_EFFORT ?? 'low' }
  configs.set(sessionId, now)
  const select = (id, category, currentValue, values) => ({ id, name: id, category, type: 'select', currentValue, options: values.map(value => ({ value, name: value.toUpperCase() })) })
  return [select('m', 'model', now.model, ['small', 'big']), select('think', 'thought_level', now.effort, now.model === 'big' ? ['low', 'high', 'max'] : ['low', 'high'])]
}
let nextId = 1000
const waiting = new Map()
const sessions = new Set()
let loaded = false
const cancels = new Map()
// Session id → the MCP servers it was given; and the connected clients, by session.
const mcpServers = new Map()
const mcpClients = new Map()
const kids = new Set()
process.on('exit', () => { for (const kid of kids) kid.kill() })

// A small MCP client for the server named "qiao": HTTP, or stdio through the command given.
async function mcpClient(sessionId) {
  if (mcpClients.has(sessionId)) return mcpClients.get(sessionId)
  const entry = (mcpServers.get(sessionId) ?? []).find(server => server.name === 'qiao')
  if (entry === undefined) throw new Error('no MCP server "qiao"')
  let n = 0
  let exchange
  if (entry.type === 'http') {
    const headers = Object.fromEntries((entry.headers ?? []).map(header => [header.name, header.value]))
    exchange = async (body) => {
      const response = await fetch(entry.url, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) })
      const text = await response.text()
      return text === '' ? undefined : JSON.parse(text)
    }
  } else {
    const child = spawn(entry.command, entry.args ?? [], { env: { ...process.env, ...Object.fromEntries((entry.env ?? []).map(item => [item.name, item.value])) }, stdio: ['pipe', 'pipe', 'inherit'] })
    kids.add(child)
    const pending = new Map()
    createInterface({ input: child.stdout }).on('line', (line) => {
      const message = JSON.parse(line)
      pending.get(message.id)?.(message)
      pending.delete(message.id)
    })
    exchange = body => new Promise((resolve) => {
      if (body.id !== undefined) pending.set(body.id, resolve)
      child.stdin.write(`${JSON.stringify(body)}\n`)
      if (body.id === undefined) resolve(undefined)
    })
  }
  const request = async (method, params) => {
    const answer = await exchange({ jsonrpc: '2.0', id: ++n, method, params })
    if (answer?.error) throw Object.assign(new Error(answer.error.message), { code: answer.error.code })
    return answer?.result
  }
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-agent', version: '0' } })
  await exchange({ jsonrpc: '2.0', method: 'notifications/initialized' })
  const client = { request }
  mcpClients.set(sessionId, client)
  return client
}

const send = message => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
const update = (sessionId, body) => send({ method: 'session/update', params: { sessionId, update: body } })
const ask = (method, params) => new Promise((resolve) => {
  const id = nextId++
  waiting.set(id, resolve)
  send({ id, method, params })
})

async function prompt(id, { sessionId, prompt }) {
  const texts = prompt.filter(block => block.type === 'text').map(block => block.text)
  // The command is the last text, or in a group's message (its header, members and lines first, how to reply
  // last) the last "#cmd <command>" in it.
  const tagged = (texts.at(-1) ?? '').split('\n').map(line => /#cmd (.+)$/.exec(line)?.[1]).filter(Boolean).at(-1)
  const last = tagged ?? texts.at(-1) ?? ''
  const say = text => update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
  if (last === 'hello') {
    update(sessionId, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking' } })
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run ls', kind: 'execute', status: 'pending' })
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' })
    say('Hi ')
    say('there')
  } else if (last === 'echo') {
    say(JSON.stringify(prompt))
  } else if (last === 'whoami') {
    say(JSON.stringify({ sessionId, pid: process.pid, loaded }))
  } else if (last === 'config') {
    say(JSON.stringify(configs.get(sessionId) ?? null))
  } else if (last === 'env') {
    say(process.env.KB_API_KEY === undefined ? 'no key' : 'key')
  } else if (last.startsWith('permjson ')) {
    const { options, ...toolCall } = JSON.parse(last.slice(9))
    const answer = await ask('session/request_permission', {
      sessionId,
      toolCall: { toolCallId: 'pj', ...toolCall },
      options: options ?? [{ optionId: 'ok', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    })
    say(`answer:${JSON.stringify(answer.outcome)}`)
  } else if (last === 'late') {
    await new Promise(resolve => cancels.set(sessionId, resolve))
    say('LATE-A')
    await new Promise(resolve => setTimeout(resolve, 200))
    say('LATE-B')
    send({ id, result: { stopReason: 'cancelled' } })
    return
  } else if (last === 'pause') {
    await new Promise(resolve => setTimeout(resolve, 500))
    say('after pause')
  } else if (last === 'mcpservers') {
    say(JSON.stringify(mcpServers.get(sessionId) ?? []))
  } else if (last === 'mcplist') {
    try {
      const listed = await (await mcpClient(sessionId)).request('tools/list', {})
      say(`MCPLIST ${JSON.stringify(listed.tools.map(tool => tool.name))}`)
    } catch (error) { say(`MCPERR ${error.message}`) }
  } else if (last.startsWith('mcp ')) {
    const rest = last.slice(4)
    const at = rest.indexOf(' ')
    const name = at === -1 ? rest : rest.slice(0, at)
    try {
      const result = await (await mcpClient(sessionId)).request('tools/call', { name, arguments: at === -1 ? {} : JSON.parse(rest.slice(at + 1)) })
      say(`MCP ${JSON.stringify(result)}`)
    } catch (error) { say(`MCPERR ${error.message}`) }
  } else if (last === 'kid') {
    const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    say(String(kid.pid))
  } else if (last.startsWith('perm ') || last.startsWith('permdel ')) {
    const del = last.startsWith('permdel ')
    const what = last.slice(del ? 8 : 5)
    const answer = await ask('session/request_permission', {
      sessionId,
      toolCall: del
        ? { toolCallId: 'p1', title: `Delete ${what}`, kind: 'delete', locations: [{ path: what }] }
        : { toolCallId: 'p1', title: `Run ${what}`, kind: 'execute', rawInput: { command: what } },
      options: [
        { optionId: 'always', name: 'Always', kind: 'allow_always' },
        { optionId: 'ok', name: 'Allow', kind: 'allow_once' },
        { optionId: 'no', name: 'Reject', kind: 'reject_once' },
      ],
    })
    say(`answer:${JSON.stringify(answer.outcome)}`)
  } else if (last === 'slow') {
    await new Promise(resolve => cancels.set(sessionId, resolve))
    send({ id, result: { stopReason: 'cancelled' } })
    return
  } else if (last === 'hang') {
    return
  } else {
    say(`got:${last}`)
  }
  send({ id, result: { stopReason: 'end_turn' } })
}

createInterface({ input: process.stdin }).on('line', (line) => {
  if (line.trim() === '') return
  const message = JSON.parse(line)
  if (message.method === undefined) {
    waiting.get(message.id)?.(message.result ?? {})
    waiting.delete(message.id)
    return
  }
  const { id, method, params } = message
  if (method === 'initialize') {
    const hello = () => send({ id, result: { protocolVersion: Number(process.env.FAKE_ACP_VERSION ?? 1), agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, mcpCapabilities: { http: process.env.FAKE_ACP_NO_HTTP !== '1' } }, authMethods: [] } })
    if (process.env.FAKE_ACP_SLOW_START) setTimeout(hello, Number(process.env.FAKE_ACP_SLOW_START))
    else hello()
  } else if (method === 'session/new') {
    if (process.env.FAKE_ACP_AUTH === '1') { send({ id, error: { code: -32000, message: 'Authentication required' } }); return }
    if (process.env.FAKE_ACP_HANG_NEW === '1') return
    const sessionId = `s-${process.pid}-${sessions.size + 1}`
    sessions.add(sessionId)
    mcpServers.set(sessionId, params.mcpServers ?? [])
    send({ id, result: { sessionId, configOptions: configOf(sessionId) } })
  } else if (method === 'session/load') {
    if (process.env.FAKE_ACP_HANG_LOAD === '1') return
    sessions.add(params.sessionId)
    mcpServers.set(params.sessionId, params.mcpServers ?? [])
    mcpClients.delete(params.sessionId)
    loaded = true
    // A loaded session replays its history first: the client must not take it for the new answer.
    update(params.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old question' } })
    update(params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old answer' } })
    // As real agents do: the session comes back as it was left (here: told by FAKE_ACP_LOADED_MODEL).
    if (process.env.FAKE_ACP_LOADED_MODEL) configs.set(params.sessionId, { model: process.env.FAKE_ACP_LOADED_MODEL, effort: 'low' })
    send({ id, result: { configOptions: configOf(params.sessionId) } })
  } else if (method === 'session/set_config_option') {
    const field = params.configId === 'm' ? 'model' : 'effort'
    // FAKE_ACP_FAIL_FILE: no switch works while that file is there.
    if (process.env.FAKE_ACP_FAIL_FILE && existsSync(process.env.FAKE_ACP_FAIL_FILE)) { send({ id, error: { code: -32603, message: 'API did not answer' } }); return }
    // As Claude Code's program does with a name it no longer lists: a like one, and all went well.
    if (field === 'model' && params.value === 'big-old') params.value = 'big'
    if (!configOf(params.sessionId)?.find(option => option.id === params.configId)?.options.some(option => option.value === params.value)) { send({ id, error: { code: -32602, message: 'Invalid params' } }); return }
    configs.get(params.sessionId)[field] = params.value
    // Another model comes with its own default level.
    if (field === 'model') configs.get(params.sessionId).effort = 'low'
    send({ id, result: { configOptions: configOf(params.sessionId) } })
  } else if (method === 'session/prompt') {
    void prompt(id, params)
  } else if (method === 'session/cancel') {
    cancels.get(params.sessionId)?.()
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: 'Method not found' } })
  }
})

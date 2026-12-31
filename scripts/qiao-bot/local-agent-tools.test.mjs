// Phase 2 of a Bot on an agent on this computer (local-agents spec §8): the Bot's settings and memory told
// to the agent, and its Qiao tools through Qiao's MCP server (qiao/local-agent-mcp.js, the stdio relay),
// run for the Bot's own dsh Agent. Against the stand-in ACP agent (fixtures/fake-acp-agent.mjs), which
// calls MCP tools over HTTP or, with FAKE_ACP_NO_HTTP=1, through the relay.
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { briefText, install, NOT_IN_TURN, PROVIDER, splitTurn, TURN_ENDS } from '../../internal/app/plugins/qiao-bot/qiao/local-agents.js'
import { createMcpEndpoint, mcpNames, mcpServerEntry, mcpTools, NAME_MAX, RELAY } from '../../internal/app/plugins/qiao-bot/qiao/local-agent-mcp.js'
import { AGENT_LEFT_OUT, agentPromptText, CORE_RULES } from '../../internal/app/plugins/qiao-bot/qiao/prompt.js'
import { REPLY_KIND } from '../../internal/app/plugins/qiao-bot/src/host/constants.js'
import { questionReply } from '../../internal/app/plugins/qiao-bot/src/host/parts.js'

const here = dirname(fileURLToPath(import.meta.url))
const FAKE = join(here, 'fixtures', 'fake-acp-agent.mjs')
const posix = process.platform !== 'win32'

class LlmError extends Error {
  constructor(message, code) {
    super(message)
    this.code = code
  }
}
const llm = { LlmAdapter: class {}, LlmError, resolveRetryPolicy: config => ({ ...config }) }

const user = (id, text, source = { kind: 'user' }) => ({ id, role: 'user', content: [{ type: 'text', text }], source })
const answer = (id, text) => ({ id, role: 'assistant', content: [{ type: 'text', text }], source: { provider: PROVIDER, model: 'claude-code' } })
const system = { id: 'sys', role: 'system', content: [{ type: 'text', text: 'Qiao system prompt' }], source: { kind: 'system-prompt' } }

// The Bot's tools as dsh lists them: Qiao's, what the agent has itself, a connected MCP server's.
const def = (name, description = `${name} tool`) => ({ name, description, parameters: { type: 'object', properties: { text: { type: 'string' } } } })
const BOT_TOOLS = [def('list_bots'), def('message_bot'), def('ask_user'), def('remember'), def('present'), def('bash'), def('pwsh'), def('terminal_send'), def('read'), def('web_fetch'), def('load_tools'),
  def('request_secret'), def('mcp__qiao__search_knowledge'), def('mcp__dingtalk__send_message'), def('mcp__qiao-manage__load_tools')]

function setup({ extraEnv = '', options = {}, tools = BOT_TOOLS, execute, identity = () => '', memory = () => ({ text: '', failed: false }), redact } = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'qiao-local-agent-')))
  const shim = join(dir, 'claude-agent-acp')
  writeFileSync(shim, `#!/bin/sh\n${extraEnv}exec "${process.execPath}" "${FAKE}" "$@"\n`)
  chmodSync(shim, 0o755)
  const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'qiao-local-work-')))
  const effects = []
  const registered = []
  const runs = []
  const initiated = []
  const agentOf = new Map()
  const agent = sid => (agentOf.has(sid) ? agentOf.get(sid) : agentOf.set(sid, { id: sid, session: { id: sid } }).get(sid))
  const state = {
    bots: {
      a: { id: 'a', name: '小巧', model: 'qiao/v4', appliedModel: 'qiao/v4' },
      b: { id: 'b', name: 'Coder', model: `${PROVIDER}/claude-code`, appliedModel: `${PROVIDER}/claude-code` },
    },
    rooms: {},
    localAgents: { 'claude-code': { on: true } },
  }
  const rt = {
    ctx: {
      effect: (fn) => { effects.push(fn()) },
      get: name => (name === 'agents' ? { withInitiator: (who, operation) => { initiated.push(who); return operation() } } : undefined),
      llm: { registerAdapter: (providers, adapter) => registered.push({ providers, adapter }) },
      emit: () => {},
      tools: {
        getAll: scope => (scope === agentOf.get('b') ? (typeof tools === 'function' ? tools() : tools) : []),
        execute: async (input) => {
          runs.push(input)
          const call = input.calls[0]
          const result = execute === undefined
            ? { isError: false, value: `ran ${call.name}`, content: [{ type: 'text', text: `ran ${call.name} with ${call.arguments}` }] }
            : await execute(call, input)
          return { results: [{ call, result }], additionalContexts: [], concluded: result.concludesTurn === true }
        },
      },
    },
    state,
    config: { localAgents: { env: { PATH: dir, HOME: homedir() }, llm, idleMs: 60_000, cancelMs: 2000, ...options } },
    chatOwners: new Map([['a', 'a'], ['b', 'b']]),
    // The user's own client sent each message (qiao/message-origin.js).
    qiaoUserRequest: () => true,
    isMain: id => id === 'a',
    readOnly: () => undefined,
    save: async () => {},
    warn: () => {},
    resolveAgent: async sid => agent(sid),
    sessionFolder: () => work,
    qiaoAgentIdentity: sid => identity(sid),
    qiaoMemoryNow: sid => memory(sid),
    ...(redact ? { redactSecrets: redact } : {}),
  }
  install(rt)
  const done = () => {
    for (const cleanup of effects) cleanup?.()
    rmSync(dir, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
  }
  return { rt, state, runs, initiated, agent, done, adapter: async () => { await rt.qiaoLocalAgentsReady(); return registered[0].adapter } }
}

async function collect(adapter, messages, { sessionId = 'b', signal } = {}) {
  const chunks = []
  for await (const chunk of adapter.stream({ provider: PROVIDER, model: 'claude-code', messages, sessionId, signal })) chunks.push(chunk)
  return chunks
}
const textOf = chunks => chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join('')
// What the agent said after a marker ("MCP {…}") as JSON.
const said = (chunks, marker) => {
  const text = textOf(chunks)
  assert.ok(text.startsWith(`${marker} `), text)
  return JSON.parse(text.slice(marker.length + 1))
}

// ---- pure parts ----

test('the tools given: the Bot\'s own list without what the agent has itself; names short and unique (spec §8.2)', () => {
  const served = mcpTools(BOT_TOOLS)
  assert.deepEqual(served.map(tool => [tool.name, tool.dsh]), [
    ['list_bots', 'list_bots'], ['message_bot', 'message_bot'], ['ask_user', 'ask_user'], ['remember', 'remember'], ['present', 'present'],
    ['search_knowledge', 'mcp__qiao__search_knowledge'], ['dingtalk__send_message', 'mcp__dingtalk__send_message'],
  ])
  assert.deepEqual(served[0].inputSchema, { type: 'object', properties: { text: { type: 'string' } } })
  // A connected server's tool named like one of Qiao's keeps its server; too long, it is cut, and stays unique.
  const names = mcpNames(['remember', 'mcp__qiao__remember', 'mcp__a.b__x', `mcp__s__${'y'.repeat(60)}`, `mcp__t__${'y'.repeat(60)}`, `mcp__s__${'y'.repeat(61)}`])
  assert.equal(names.get('mcp__qiao__remember'), 'qiao__remember')
  assert.equal(names.get('mcp__a.b__x'), 'a_b__x')
  const long = [...names.values()].slice(3)
  assert.ok(long.every(name => name.length <= NAME_MAX), long.join(', '))
  assert.equal(new Set(names.values()).size, names.size)
})

test('the settings an agent gets: who it is and the team rules, without the two about Qiao models\' chats (spec §8.1)', () => {
  const text = agentPromptText({ bot: { name: 'Coder', role: '写代码', instructions: '回答先给结论' } })
  assert.match(text, /You are Coder, a Bot on the user's team in Qiao\. Your role: 写代码\./)
  assert.match(text, /回答先给结论/)
  assert.match(text, /## How your Bot team works/)
  assert.ok(CORE_RULES.includes('[Qiao]'), 'the rule about the turn note is in the rules Qiao models get')
  assert.ok(!text.includes('[Qiao]'))
  assert.deepEqual(AGENT_LEFT_OUT, ['X-core-follow-note'])
  // In a group seat the group's rules too (spec §9.2); not in its own chat.
  assert.ok(!text.includes('## You are speaking in a group chat'))
  const seat = agentPromptText({ bot: { name: 'Coder' }, group: true })
  assert.match(seat, /## How your Bot team works[\s\S]*## You are speaking in a group chat/)
  assert.ok(!seat.includes('[Qiao]'))
  assert.match(seat, /Lines marked "the user's colleague, not the user" are for context/)
  assert.ok(!text.includes('the user\'s colleague, not the user'))
  assert.match(briefText({ name: 'Coder', body: 'BODY' }), /^\[About you in Qiao\]\nYou are answering as Coder[^\n]*\n[^\n]*MCP server named "qiao"[^\n]*\n\nBODY\n\[End of what Qiao keeps about you\]$/)
  assert.match(briefText({ name: 'Coder', body: 'BODY', tools: false, update: true }), /^\[About you in Qiao · updated[^\n]*\n[^\n]*\nQiao's own tools are not available/)
})

test('the user\'s answer on a card goes to the agent, in words (spec §8.3)', () => {
  const question = { id: 'q1', callId: 'qiao-agent-1', question: '选哪个方案', options: [{ label: '方案A' }, { label: '方案B' }] }
  const reply = questionReply(question, { selected: ['方案A'] })
  const card = user('c1', reply.text, reply.source)
  const cancelled = user('c2', reply.text, { ...reply.source, outcome: 'cancelled' })
  const { fresh } = splitTurn([system, user('u1', 'go'), answer('x1', 'asked'), card, cancelled])
  assert.deepEqual(fresh.map(message => message.id), ['c1'])
  assert.equal(card.source.kind, REPLY_KIND)
})

// ---- Qiao's MCP server ----

test('the local MCP server: only a running chat\'s token, no web page, no other host; MCP over JSON (spec §8.4)', async () => {
  const calls = []
  let hungUp
  const endpoint = createMcpEndpoint({
    list: async sid => [{ name: 'list_bots', description: `for ${sid}`, inputSchema: { type: 'object' } }],
    call: async (sid, name, args, signal) => {
      calls.push({ sid, name, args })
      if (name === 'wait') {
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
        hungUp = signal.aborted
      }
      return { content: [{ type: 'text', text: `${sid}:${name}` }] }
    },
    version: '9.9',
  })
  try {
    const { url } = await endpoint.start()
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    const token = endpoint.grant('b')
    const other = endpoint.grant('c')
    const post = (body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body) })
    const rpc = async (method, params, headers) => (await (await post({ jsonrpc: '2.0', id: 1, method, params }, headers)).json())
    assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: '' })).status, 401)
    assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: 'Bearer nope' })).status, 401)
    assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://example.com' })).status, 403)
    // fetch keeps its own Host: a page that reached the port through another name (DNS rebinding) sends one like this.
    const rebound = await new Promise((resolve, reject) => {
      const req = request(url, { method: 'POST', headers: { host: `qiao.example:${endpoint.port()}`, authorization: `Bearer ${token}`, 'content-type': 'application/json' } }, (res) => { res.resume(); resolve(res.statusCode) })
      req.on('error', reject)
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }))
    })
    assert.equal(rebound, 403)
    assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status, 200)
    assert.equal((await fetch(url, { headers: { authorization: `Bearer ${token}` } })).status, 405)
    assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202)
    const hello = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    assert.deepEqual(hello.result, { protocolVersion: '2025-03-26', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'qiao', title: 'Qiao', version: '9.9' } })
    assert.equal((await rpc('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-06-18')
    assert.deepEqual((await rpc('tools/list')).result.tools, [{ name: 'list_bots', description: 'for b', inputSchema: { type: 'object' } }])
    // Each token is its own chat.
    assert.deepEqual((await rpc('tools/call', { name: 'list_bots', arguments: { x: 1 } })).result, { content: [{ type: 'text', text: 'b:list_bots' }] })
    assert.deepEqual((await rpc('tools/call', { name: 'list_bots' }, { authorization: `Bearer ${other}` })).result, { content: [{ type: 'text', text: 'c:list_bots' }] })
    assert.deepEqual(calls.map(call => [call.sid, call.args]), [['b', { x: 1 }], ['c', {}]])
    assert.equal((await rpc('resources/list')).error.code, -32601)
    // The agent hangs up: the call stops.
    const stop = new AbortController()
    const waiting = fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'wait' } }), signal: stop.signal })
    await new Promise(resolve => setTimeout(resolve, 200))
    stop.abort()
    await assert.rejects(waiting)
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.equal(hungUp, true)
    // A token taken back is refused.
    endpoint.revoke(other)
    assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: `Bearer ${other}` })).status, 401)
  } finally { endpoint.close() }
  assert.deepEqual(mcpServerEntry({ url: 'http://127.0.0.1:1/mcp', token: 't', http: true }), { type: 'http', name: 'qiao', url: 'http://127.0.0.1:1/mcp', headers: [{ name: 'Authorization', value: 'Bearer t' }] })
  assert.deepEqual(mcpServerEntry({ url: 'u', token: 't', http: false, node: '/n' }), { name: 'qiao', command: '/n', args: [RELAY], env: [{ name: 'QIAO_AGENT_MCP_URL', value: 'u' }, { name: 'QIAO_AGENT_MCP_TOKEN', value: 't' }] })
})

// ---- the agent and Qiao's tools ----

for (const [how, extraEnv] of [['HTTP', ''], ['stdio through the relay', 'FAKE_ACP_NO_HTTP=1 ']]) {
  test(`the agent calls the Bot's Qiao tools in its turn (${how}): run for the Bot's own dsh Agent, stopped with the turn`, { skip: !posix, timeout: 30_000 }, async () => {
    const run = setup({ extraEnv })
    try {
      const adapter = await run.adapter()
      const servers = JSON.parse(textOf(await collect(adapter, [system, user('u1', 'mcpservers')])))
      assert.equal(servers.length, 1)
      assert.equal(servers[0].name, 'qiao')
      assert.equal(servers[0].type === 'http', extraEnv === '')
      const listed = said(await collect(adapter, [system, user('u1', 'mcpservers'), answer('x1', 'a'), user('u2', 'mcplist')]), 'MCPLIST')
      assert.deepEqual(listed, ['list_bots', 'message_bot', 'ask_user', 'remember', 'present', 'search_knowledge', 'dingtalk__send_message'])
      const stop = new AbortController()
      const result = said(await collect(adapter, [system, user('u1', 'x'), answer('x1', 'a'), user('u3', 'mcp search_knowledge {"text":"合同"}')], { signal: stop.signal }), 'MCP')
      assert.deepEqual(result, { content: [{ type: 'text', text: 'ran mcp__qiao__search_knowledge with {"text":"合同"}' }], isError: false })
      const input = run.runs.at(-1)
      assert.equal(input.agent, run.agent('b'))
      assert.deepEqual(run.initiated, [run.agent('b')])
      assert.equal(input.calls[0].name, 'mcp__qiao__search_knowledge')
      // The turn is over: what still ran in it is stopped.
      assert.equal(input.signal.aborted, true)
      // What the agent has itself (commands on any system, saved keys) is not Qiao's to run.
      for (const name of ['bash', 'pwsh', 'terminal_send', 'request_secret']) {
        const own = said(await collect(adapter, [system, user('u1', 'x'), answer('x1', 'a'), user(`u-${name}`, `mcp ${name} {"command":"ls"}`)]), 'MCP')
        assert.equal(own.isError, true)
      }
      assert.equal(run.runs.length, 1)
    } finally { run.done() }
  })
}

test('outside a turn, or once the chat\'s agent ended, Qiao\'s tools are refused (spec §8.2, §8.4)', { skip: !posix, timeout: 30_000 }, async () => {
  const run = setup()
  try {
    const adapter = await run.adapter()
    const [server] = JSON.parse(textOf(await collect(adapter, [system, user('u1', 'mcpservers')])))
    const call = async () => {
      const response = await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: server.headers[0].value }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_bots', arguments: {} } }) })
      return { status: response.status, body: response.status === 200 ? await response.json() : undefined }
    }
    // The turn is over: the agent's own work after it answered gets no Qiao tool.
    const after = await call()
    assert.deepEqual(after.body.result, { content: [{ type: 'text', text: NOT_IN_TURN }], isError: true })
    assert.equal(run.runs.length, 0)
    // The agent turned off: its process ends and its token with it.
    await run.rt.qiaoSetLocalAgent({ id: 'claude-code', on: false })
    assert.equal((await call()).status, 401)
  } finally { run.done() }
})

test('a Qiao tool that ends the turn says so; a failure is an error; calls run one at a time', { skip: !posix, timeout: 30_000 }, async () => {
  let running = 0
  let most = 0
  const run = setup({
    execute: async (call) => {
      running += 1
      most = Math.max(most, running)
      await new Promise(resolve => setTimeout(resolve, 50))
      running -= 1
      if (call.name === 'ask_user') return { isError: false, value: 'card', content: [{ type: 'text', text: 'The card is on screen.' }], concludesTurn: true }
      return { isError: true, error: { message: 'Only the Main Bot can do that' }, content: [] }
    },
  })
  try {
    const adapter = await run.adapter()
    const asked = said(await collect(adapter, [system, user('u1', 'mcp ask_user {"question":"哪个"}')]), 'MCP')
    assert.deepEqual(asked, { content: [{ type: 'text', text: 'The card is on screen.' }, { type: 'text', text: TURN_ENDS }], isError: false })
    const failed = said(await collect(adapter, [system, user('u1', 'x'), answer('x1', 'a'), user('u2', 'mcp message_bot {}')]), 'MCP')
    assert.deepEqual(failed, { content: [{ type: 'text', text: 'Only the Main Bot can do that' }], isError: true })
    assert.equal(most, 1)
  } finally { run.done() }
})

// ---- settings and memory ----

test('the agent is told the Bot\'s settings and memory first, again only when they change (spec §8.1)', { skip: !posix, timeout: 30_000 }, async () => {
  let memory = { text: '# Your memory\n- 用户喜欢简短', failed: false }
  const run = setup({ identity: () => '# Your identity\nYou are Coder.', memory: () => memory, options: { idleMs: 100 } })
  try {
    const adapter = await run.adapter()
    const chat = [system, user('u1', 'echo')]
    const first = JSON.parse(textOf(await collect(adapter, chat)))
    assert.equal(first.length, 2)
    assert.match(first[0].text, /^\[About you in Qiao\]\n/)
    assert.match(first[0].text, /# Your identity\nYou are Coder\.\n\n# Your memory\n- 用户喜欢简短\n\[End of what Qiao keeps about you\]$/)
    assert.deepEqual(first[1], { type: 'text', text: 'echo' })
    // Unchanged: not again.
    chat.push(answer('x1', '[]'), user('u2', 'echo'))
    assert.deepEqual(JSON.parse(textOf(await collect(adapter, chat))), [{ type: 'text', text: 'echo' }])
    // A new memory: the whole of it again, as an update.
    memory = { text: '# Your memory\n- 用户喜欢简短\n- 报价含税', failed: false }
    chat.push(answer('x2', '[]'), user('u3', 'echo'))
    const changed = JSON.parse(textOf(await collect(adapter, chat)))
    assert.match(changed[0].text, /^\[About you in Qiao · updated/)
    assert.match(changed[0].text, /报价含税/)
    // Memory not all read (the copy from before is used): what was said is what counts, not again while it is the same.
    memory = { text: '# Your memory\n- 部分', failed: true }
    chat.push(answer('x3', '[]'), user('u4', 'echo'))
    assert.equal(JSON.parse(textOf(await collect(adapter, chat))).length, 2)
    chat.push(answer('x4', '[]'), user('u5', 'echo'))
    assert.equal(JSON.parse(textOf(await collect(adapter, chat))).length, 1)
    // The process ended and the session is loaded again: it has seen this one.
    memory = { text: '# Your memory\n- 报价含税', failed: false }
    chat.push(answer('x5', '[]'), user('u6', 'echo'))
    assert.equal(JSON.parse(textOf(await collect(adapter, chat))).length, 2)
    await new Promise(resolve => setTimeout(resolve, 400))
    chat.push(answer('x6', '[]'), user('u7', 'echo'))
    assert.deepEqual(JSON.parse(textOf(await collect(adapter, chat))), [{ type: 'text', text: 'echo' }])
  } finally { run.done() }
})

test('a call stops when its turn is over or the agent cancels it; the next turn is not held up behind it (spec §8.2)', { skip: !posix, timeout: 30_000 }, async () => {
  const stopped = []
  const run = setup({
    execute: async (call, input) => {
      if (call.name === 'remember') {
        await new Promise(resolve => input.signal.addEventListener('abort', resolve, { once: true }))
        stopped.push(call.name)
        return { isError: true, error: { message: 'Stopped.' }, content: [] }
      }
      return { isError: false, value: 'ok', content: [{ type: 'text', text: `ran ${call.name}` }] }
    },
  })
  try {
    const adapter = await run.adapter()
    const [server] = JSON.parse(textOf(await collect(adapter, [system, user('u1', 'mcpservers')])))
    const rpc = (body, signal) => fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: server.headers[0].value }, body: JSON.stringify(body), signal })
    await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    // A turn whose prompt calls remember from outside (the agent's own request) and ends without waiting for it.
    let pending
    const chunks = collect(adapter, [system, user('u1', 'x'), answer('x1', 'a'), user('u2', 'pause')])
    await new Promise(resolve => setTimeout(resolve, 100))
    pending = rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'remember', arguments: {} } })
    await chunks
    const ended = await (await pending).json()
    assert.equal(ended.result.isError, true)
    assert.deepEqual(stopped, ['remember'])
    // The agent cancels a call it gave up on: it stops, and the turn goes on to the next call.
    const turn = collect(adapter, [system, user('u1', 'x'), answer('x1', 'a'), user('u2', 'pause'), answer('x2', 'b'), user('u3', 'pause')])
    await new Promise(resolve => setTimeout(resolve, 100))
    const waiting = rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'remember', arguments: {} } })
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal((await rpc({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3 } })).status, 202)
    assert.equal((await (await waiting).json()).result.isError, true)
    assert.deepEqual(stopped, ['remember', 'remember'])
    const quick = await (await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_bots', arguments: {} } })).json()
    assert.deepEqual(quick.result, { content: [{ type: 'text', text: 'ran list_bots' }], isError: false })
    await turn
  } finally { run.done() }
})

test('after a tool that ends the turn, the turn takes no more Qiao calls', { skip: !posix, timeout: 30_000 }, async () => {
  const run = setup({ execute: async call => ({ isError: false, value: 'card', content: [{ type: 'text', text: `card ${call.name}` }], concludesTurn: true }) })
  try {
    const adapter = await run.adapter()
    const [server] = JSON.parse(textOf(await collect(adapter, [system, user('u1', 'mcpservers')])))
    const rpc = async body => (await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: server.headers[0].value }, body: JSON.stringify(body) })).json()
    await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const turn = collect(adapter, [system, user('u1', 'x'), answer('x1', 'a'), user('u2', 'pause')])
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal((await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ask_user', arguments: {} } })).result.content.at(-1).text, TURN_ENDS)
    const again = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ask_user', arguments: {} } })
    assert.deepEqual(again.result, { content: [{ type: 'text', text: TURN_ENDS }], isError: true })
    assert.equal(run.runs.length, 1)
    await turn
  } finally { run.done() }
})

test('a tool name the agent was given keeps its tool, though another takes the name later', { skip: !posix, timeout: 30_000 }, async () => {
  const tools = [def('mcp__qiao__search_knowledge')]
  const run = setup({ tools: () => tools })
  try {
    const adapter = await run.adapter()
    assert.deepEqual(said(await collect(adapter, [system, user('u1', 'mcplist')]), 'MCPLIST'), ['search_knowledge'])
    tools.push(def('search_knowledge'))
    // Listed again: the first keeps its name, the new one gets another.
    assert.deepEqual(said(await collect(adapter, [system, user('u1', 'x'), answer('x1', 'a'), user('u2', 'mcplist')]), 'MCPLIST'), ['search_knowledge', 'search_knowledge_2'])
    said(await collect(adapter, [system, user('u1', 'x'), answer('x1', 'a'), user('u2', 'x'), answer('x2', 'b'), user('u3', 'mcp search_knowledge {}')]), 'MCP')
    assert.equal(run.runs.at(-1).calls[0].name, 'mcp__qiao__search_knowledge')
    said(await collect(adapter, [system, user('u1', 'x'), answer('x1', 'a'), user('u2', 'x'), answer('x2', 'b'), user('u3', 'x'), answer('x3', 'c'), user('u4', 'mcp search_knowledge_2 {}')]), 'MCP')
    assert.equal(run.runs.at(-1).calls[0].name, 'search_knowledge')
  } finally { run.done() }
})

test('saved keys in the settings or memory are written as [secret:NAME], as for Qiao models', { skip: !posix, timeout: 30_000 }, async () => {
  const run = setup({ identity: () => '# Your identity\nUse token ghp_SECRET1', memory: () => ({ text: '# Your memory' }), redact: text => text.replaceAll('ghp_SECRET1', '[secret:GH_TOKEN]') })
  try {
    const got = JSON.parse(textOf(await collect(await run.adapter(), [system, user('u1', 'echo')])))
    assert.match(got[0].text, /Use token \[secret:GH_TOKEN\]/)
    assert.ok(!JSON.stringify(got).includes('ghp_SECRET1'))
  } finally { run.done() }
})

test('the relay gives a refused request\'s error the request\'s id', { timeout: 30_000 }, async () => {
  const endpoint = createMcpEndpoint({ list: async () => [], call: async () => ({ content: [] }) })
  try {
    const { url } = await endpoint.start()
    const { spawn } = await import('node:child_process')
    const relay = spawn(process.execPath, [RELAY], { env: { ...process.env, QIAO_AGENT_MCP_URL: url, QIAO_AGENT_MCP_TOKEN: 'wrong' }, stdio: ['pipe', 'pipe', 'inherit'] })
    const line = await new Promise((resolve) => {
      relay.stdout.once('data', chunk => resolve(String(chunk).trim()))
      relay.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' })}\n`)
    })
    relay.kill()
    assert.deepEqual(JSON.parse(line), { jsonrpc: '2.0', id: 7, error: { code: -32001, message: 'Unauthorized' } })
  } finally { endpoint.close() }
})

test('a call of the turn before that is still finishing does not hold up this turn\'s calls', { skip: !posix, timeout: 30_000 }, async () => {
  let release
  const run = setup({
    execute: async (call) => {
      // Does not listen to the stop: it finishes when it finishes.
      if (call.name === 'remember') await new Promise((resolve) => { release = resolve })
      return { isError: false, value: 'ok', content: [{ type: 'text', text: `ran ${call.name}` }] }
    },
  })
  try {
    const adapter = await run.adapter()
    const [server] = JSON.parse(textOf(await collect(adapter, [system, user('u1', 'mcpservers')])))
    const rpc = async body => (await fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: server.headers[0].value }, body: JSON.stringify(body) })).json()
    await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const first = collect(adapter, [system, user('u1', 'x'), answer('x1', 'a'), user('u2', 'pause')])
    await new Promise(resolve => setTimeout(resolve, 100))
    const slow = rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'remember', arguments: {} } })
    await first
    const second = collect(adapter, [system, user('u1', 'x'), answer('x1', 'a'), user('u2', 'pause'), answer('x2', 'b'), user('u3', 'pause')])
    await new Promise(resolve => setTimeout(resolve, 100))
    const quick = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_bots', arguments: {} } })
    assert.deepEqual(quick.result, { content: [{ type: 'text', text: 'ran list_bots' }], isError: false })
    release()
    await slow
    await second
  } finally { run.done() }
})

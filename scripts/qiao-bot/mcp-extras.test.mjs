// 扩展 → 连接 / MCP 服务器 (dsh 0.3.0 port, step 1): OAuth fields, the preset remote servers, import from other
// tools (src/host/mcp-import.js), and testing a server through Qiao's own McpClientHost (src/dsh/mcp-host.js).
//   cd /Volumes/Work/qiao-dsh030 && QIAO_RT=$PWD/vendor/dsh-0.3.0-rc.1 $QIAO_RT/node --test scripts/qiao-bot/mcp-extras.test.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../../internal/app/plugins/qiao-bot/index.js'
import { qiaoName, scanImports } from '../../internal/app/plugins/qiao-bot/src/host/mcp-import.js'
import { createMcpHost, needsAuthorization, oauthCredentialKey } from '../../internal/app/plugins/qiao-bot/src/dsh/mcp-host.js'
import { dshImport } from '../../internal/app/plugins/qiao-bot/src/dsh/load.js'
import { fakeContext } from './fake-ctx.js'

const team = () => ({
  version: 1,
  mainBotIds: ['chief'],
  bots: { chief: { id: 'chief', sessionId: 'chief', name: '小巧', capabilities: [], createdAt: 1 } },
  rooms: {}, agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, revision: 1,
})

function runtime(t) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-mcp-extras-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(team()))
  const mcpPlugin = { name: 'mcp-client', apply() {} }
  const loader = { import: async () => ({ default: mcpPlugin }), unwrapExports: exports => exports.default }
  const rt = createRuntime(fakeContext({ services: { loader } }), { home, github: false, diagnosticsFile: false })
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return rt
}

test('qiaoName: names other tools use become Qiao names', () => {
  assert.equal(qiaoName('context7'), 'context7')
  assert.equal(qiaoName('Playwright_MCP'), 'playwright-mcp')
  assert.equal(qiaoName('@upstash/context7'), 'upstash-context7')
  assert.equal(qiaoName('7zip'), 'mcp-7zip')
  assert.equal(qiaoName('github'), 'github-mcp')
  assert.equal(qiaoName('---'), undefined)
  assert.equal(qiaoName('a'.repeat(40)).length, 32)
})

test('scanImports: Claude desktop, Claude Code (with projects) and Codex; blocked and same-name entries marked', async () => {
  const files = {
    '/h/Library/Application Support/Claude/claude_desktop_config.json': JSON.stringify({ mcpServers: { Filesystem: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'], env: { SECRET: 'x' } } } }),
    '/h/.claude.json': JSON.stringify({
      mcpServers: { remote: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer x' } }, odd: { type: 'sse', url: 'https://x' } },
      projects: { '/work/app': { mcpServers: { db: { command: 'db-mcp' } }, disabledMcpServers: ['db'] } },
    }),
    '/h/.codex/config.toml': '[mcp_servers.docs]\ncommand = "docs-mcp"\nargs = ["--port", "0"]\n\n[mcp_servers.cloudy]\nurl = "https://c.example/mcp"\nenvironment_id = "env-1"\n',
  }
  const readText = async (path) => {
    if (path in files) return files[path]
    throw Object.assign(new Error('nope'), { code: 'ENOENT' })
  }
  const original = process.platform
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  let scan
  try {
    scan = await scanImports(name => name === 'remote', { env: {}, home: '/h', readText })
  } finally {
    Object.defineProperty(process, 'platform', { value: original })
  }
  const by = Object.fromEntries(scan.sources.map(source => [source.id, source]))
  assert.equal(by['claude-desktop'].state, 'ok')
  assert.deepEqual(by['claude-desktop'].servers, [{ name: 'Filesystem', transport: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'], source: 'claude-desktop', as: 'filesystem' }], 'no env carried over')
  const code = by['claude-code'].servers
  assert.deepEqual(code.find(s => s.name === 'remote'), { name: 'remote', transport: 'streamable-http', url: 'https://example.com/mcp', source: 'claude-code', as: 'remote', sameName: true }, 'no headers carried over')
  assert.equal(code.find(s => s.name === 'odd').blocked, 'transport')
  assert.deepEqual(code.find(s => s.name === 'db'), { name: 'db', project: '/work/app', disabled: true, transport: 'stdio', command: 'db-mcp', args: [], cwd: '/work/app', source: 'claude-code', as: 'db' })
  const codex = by.codex.servers
  assert.deepEqual(codex.find(s => s.name === 'docs'), { name: 'docs', transport: 'stdio', command: 'docs-mcp', args: ['--port', '0'], source: 'codex', as: 'docs' })
  assert.equal(codex.find(s => s.name === 'cloudy').blocked, 'environment')
  assert.equal(by.cursor, undefined)
})

test('a remote server with OAuth: saved with its sign-in settings; never beside an Authorization header', async (t) => {
  const rt = runtime(t)
  await rt.load()
  const saved = await rt.capabilityEndpoint('capability-save', { name: 'docs', kind: 'mcp', transport: 'streamable-http', url: 'https://docs.example/mcp', oauth: { clientId: ' abc ', scope: '' } })
  assert.deepEqual(saved.oauth, { clientId: 'abc' })
  const plain = await rt.capabilityEndpoint('capability-save', { name: 'plain', kind: 'mcp', transport: 'streamable-http', url: 'https://p.example/mcp', oauth: true })
  assert.deepEqual(plain.oauth, {})
  await assert.rejects(rt.capabilityEndpoint('capability-save', { name: 'both', kind: 'mcp', transport: 'streamable-http', url: 'https://b.example/mcp', headers: { authorization: 'Bearer x' }, oauth: true }), /either OAuth sign-in or an Authorization header/)
  await assert.rejects(rt.capabilityEndpoint('capability-authorize', { name: 'missing' }), /signs in with OAuth/)
  assert.equal(oauthCredentialKey('docs'), 'mcp-client/qiao-docs')
})

test('presets: Tencent Docs, Notion and Linear; one saved from a preset shows as added', async (t) => {
  const rt = runtime(t)
  await rt.load()
  const { presets } = await rt.capabilityEndpoint('mcp-presets', {})
  assert.deepEqual(presets.map(p => [p.id, p.added]), [['tencent-docs', false], ['notion', false], ['linear', false]])
  const notion = presets.find(p => p.id === 'notion')
  await rt.capabilityEndpoint('capability-save', { name: 'notion', kind: 'mcp', transport: 'streamable-http', url: notion.url, oauth: true, preset: 'notion' })
  const after = await rt.capabilityEndpoint('mcp-presets', {})
  assert.equal(after.presets.find(p => p.id === 'notion').added, true)
})

test('import: a picked server is saved for every Session and allowed; a same-name or blocked one is skipped', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-import-home-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, 'claude'))
  writeFileSync(join(home, 'claude', '.claude.json'), JSON.stringify({ mcpServers: { Context7: { command: 'npx', args: ['-y', '@upstash/context7-mcp'] }, old: { command: 'x' }, odd: { type: 'sse', url: 'https://x' } } }))
  const saved = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME, APPDATA: process.env.APPDATA }
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'none'), APPDATA: join(home, 'none') })
  t.after(() => { for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : (process.env[key] = value) })
  const rt = runtime(t)
  await rt.load()
  await rt.capabilityEndpoint('capability-save', { name: 'old', kind: 'mcp', transport: 'stdio', command: 'y' })
  const scan = await rt.capabilityEndpoint('mcp-import-scan', {})
  const code = scan.sources.find(s => s.id === 'claude-code')
  assert.equal(code.state, 'ok')
  assert.equal(code.servers.find(s => s.name === 'old').sameName, true)
  const { outcomes } = await rt.capabilityEndpoint('mcp-import', { items: [{ source: 'claude-code', name: 'Context7' }, { source: 'claude-code', name: 'old' }, { source: 'claude-code', name: 'odd' }] })
  assert.deepEqual(outcomes.map(o => [o.name, o.outcome, o.as]), [['Context7', 'imported', 'context7'], ['old', 'skipped', undefined], ['odd', 'skipped', undefined]])
  const item = rt.capabilityLibraryView().find(one => one.name === 'context7')
  assert.equal(item.command, 'npx')
  assert.deepEqual(item.args, ['-y', '@upstash/context7-mcp'])
  assert.equal(item.scope, 'all')
  assert.equal(item.approved, true)
  assert.equal(item.description, 'Imported from Claude Code')
})

// A tiny stdio MCP server: initialize, then tools/list with two tools.
const SERVER = `
let buf = ''
process.stdin.on('data', (d) => {
  buf += d
  let i
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    if (msg.id === undefined) continue
    let result = {}
    if (msg.method === 'initialize') result = { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'tiny', version: '1.0.0' } }
    if (msg.method === 'tools/list') result = { tools: [{ name: 'ping', inputSchema: { type: 'object' } }, { name: 'pong', inputSchema: { type: 'object' } }] }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n')
  }
})
`

test('testing a server through Qiao\'s own McpClientHost: tools listed, a dead command reported, beside the manager\'s host', async (t) => {
  const { Context } = await dshImport('@deepseek-ai/cordis')
  const ctx = new Context()
  // The MCP manager's host already holds the plain name; Qiao's is isolated.
  ctx.provide('mcpClientHost', { manager: true })
  const host = createMcpHost(ctx)
  t.after(() => host.dispose())
  const dir = mkdtempSync(join(tmpdir(), 'qiao-tiny-mcp-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'server.mjs'), SERVER)
  const ok = await host.probe({ transport: 'stdio', serverName: 'tiny', command: process.execPath, args: [join(dir, 'server.mjs')] })
  assert.deepEqual(ok, { ok: true, toolNames: ['ping', 'pong'], truncated: false })
  const dead = await host.probe({ transport: 'stdio', serverName: 'dead', command: process.execPath, args: ['-e', 'process.exit(3)'] }, { timeoutMs: 5000 })
  assert.equal(dead.ok, false)
  assert.equal(dead.stage, 'connect')
  assert.equal(needsAuthorization(Object.assign(new Error('MCP OAuth requires authorization: rejected'), { code: 'MCP_AUTHORIZATION_REQUIRED' })), true)
  assert.equal(needsAuthorization(new Error('ECONNREFUSED')), false)
})

// Qiao's integration of the team with the rest of the app, through the built
// bundle (dist/qiao): Agent mode sessions without the team tools
// (qiao/team-tools.js), and the export of a Bot's or a group's whole record
// (qiao/export.js) through dsh's own session log functions on fake services.
//
//   vendor/dsh/node --test scripts/qiao-bot/integration.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { inflateRawSync } from 'node:zlib'
import { createServer } from 'node:http'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '秘书', model: 'qiao/v4', instructions: '安排任务', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2-2', name: '阿岚', role: '市场', instructions: '', createdAt: 2, segments: [{ sessionId: 'b2', endedAt: 5 }] },
  },
  rooms: {
    r1: { id: 'r1', name: '周报群', named: true, members: ['m1', 'b2'], admin: 'm1', mode: 'everyone', notice: '周五交', sessions: { b2: 'g2' }, seq: 0, log: [] },
  },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

// One Session log as dsh stores it: a turn with the system prompt, the user, a tool call and a reply.
const events = (id, said) => [
  { type: 'session/title', seq: 1, time: 1_793_000_000_000, data: { title: id } },
  { type: 'turn/start', seq: 2, time: 1_793_000_000_000, data: { turn: 1 } },
  { type: 'system/message', seq: 3, time: 1_793_000_000_000, data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: 'You are a Bot.' }] } } },
  { type: 'user/message', seq: 4, time: 1_793_000_000_000, data: { content: [{ type: 'text', text: said }], source: { kind: 'user' }, role: 'user' } },
  { type: 'tool/call', seq: 5, time: 1_793_000_000_000, data: { turn: 1, step: 1, callId: 'c1', name: 'list_bots', arguments: '{}' } },
  { type: 'tool/result', seq: 6, time: 1_793_000_000_000, data: { turn: 1, step: 1, message: { role: 'tool', content: [{ type: 'text', text: '- 阿岚 (市场)' }] } } },
  { type: 'assistant/message', seq: 7, time: 1_793_000_000_000, data: { turn: 1, step: 2, message: { role: 'assistant', content: [{ type: 'text', text: '有两个助手。' }] } } },
  { type: 'turn/end', seq: 8, time: 1_793_000_000_000, data: { turn: 1, reason: { kind: 'completed' } } },
]

function fakeServices(stored) {
  return {
    sessionPersistence: {
      async open(id) {
        if (!(id in stored)) throw Object.assign(new Error('not found'), { name: 'SessionPersistenceNotFoundError' })
        return { header: { id, version: 4, createdAt: 1_793_000_000_000, isSeeded: false }, read: async () => ({ events: stored[id] }), close: async () => {} }
      },
    },
    sessionQuery: { traceSession: async () => ({ descendants: [] }) },
    attachments: {},
  }
}

function start({ stored = {}, secret, config = {} } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-integration-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  mkdirSync(join(home, 'memory', 'bots', 'b2'), { recursive: true })
  writeFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), '# Memory\n\n- 报告用表格\n')
  writeFileSync(join(home, 'memory', 'journal.jsonl'), [
    { id: 'j1', op: 'add', scope: 'bot:b2', actor: 'b2', after: '- 报告用表格' },
    { id: 'j2', op: 'add', scope: 'bot:m1', actor: 'm1', after: '- 别的' },
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  const ctx = fakeContext({ services: fakeServices(stored) })
  const routes = new Map()
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    routes.set(options.path, options)
    return register(options)
  }
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, ...config })
  if (secret) rt.redactSecrets = text => text.replaceAll(secret, '[secret]')
  const get = async path => routes.get('/api/bot/export').fetch(new Request(`http://localhost${path}`))
  return { ctx, rt, get, stop: async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true }) } }
}

// The entries of a ZIP the way unzip reads them: path → text.
function unzip(bytes) {
  const buf = Buffer.from(bytes)
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const count = buf.readUInt16LE(end + 10)
  let at = buf.readUInt32LE(end + 16)
  const out = new Map()
  for (let i = 0; i < count; i += 1) {
    const method = buf.readUInt16LE(at + 10)
    const size = buf.readUInt32LE(at + 20)
    const nameLength = buf.readUInt16LE(at + 28)
    const extra = buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.subarray(at + 46, at + 46 + nameLength).toString('utf8')
    const body = buf.subarray(local + 30 + buf.readUInt16LE(local + 26), local + 30 + buf.readUInt16LE(local + 26) + size)
    out.set(name.split('/').slice(1).join('/'), (method === 8 ? inflateRawSync(body) : body).toString('utf8'))
    at += 46 + nameLength + extra
  }
  return out
}

test('an Agent mode session loses the team tools; a Bot, its earlier part and a group chat keep them', async (t) => {
  const { ctx, rt, stop } = start()
  t.after(stop)
  await rt.load()
  // dsh 0.2.2 gives system-prompt/assemble no tools: they are restricted in each Agent's own scope.
  ctx.tools.schemas = () => ['bash', 'remember', 'message_bot', 'create_bot', 'group_relay', 'skill'].map(name => ({ name }))
  const denied = async (id) => {
    const deny = []
    const agent = { id, session: { id }, ctx: { on: () => () => {}, tools: { restrict: filter => { deny.push(...filter.deny); return () => {} }, register: () => () => {} } } }
    rt.qiaoScopeTools(agent)
    return deny.filter(name => ['remember', 'message_bot', 'create_bot', 'group_relay'].includes(name))
  }
  assert.deepEqual((await denied('agent-mode-session')).sort(), ['create_bot', 'group_relay', 'message_bot', 'remember'])
  // A Bot and its seat keep the team tools (the role may hide others); its earlier part and a group chat keep all.
  for (const id of ['m1', 'b2-2', 'g2']) assert.ok(!(await denied(id)).some(name => ['remember', 'message_bot'].includes(name)), id)
  for (const id of ['b2', 'r1']) assert.deepEqual(await denied(id), [], id)
  assert.equal(ctx.listeners.get('system-prompt/assemble')?.some(item => String(item).includes('TEAM.has')) ?? false, false)
})

test('a Bot\'s export holds every part and group Session, readable transcripts, settings, memory and its change log', async (t) => {
  const stored = { b2: events('b2', '第一段 sk-live-1234'), 'b2-2': events('b2-2', '第二段'), g2: events('g2', '群里') }
  const { get, stop } = start({ stored, secret: 'sk-live-1234' })
  t.after(stop)
  const response = await get('/api/bot/export?botId=b2')
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/zip')
  assert.match(response.headers.get('content-disposition'), /filename\*=UTF-8''%E9%98%BF%E5%B2%9A-/)
  const files = unzip(new Uint8Array(await response.arrayBuffer()))
  assert.deepEqual([...files.keys()], [
    'manifest.json', 'bot.json', 'memory/own/MEMORY.md', 'memory/journal.jsonl',
    'sessions/own/part-1/session.v4.jsonl', 'sessions/own/part-1/transcript.md',
    'sessions/own/part-2/session.v4.jsonl', 'sessions/own/part-2/transcript.md',
    'sessions/groups/周报群-r1/part-1/session.v4.jsonl', 'sessions/groups/周报群-r1/part-1/transcript.md',
  ])
  const manifest = JSON.parse(files.get('manifest.json'))
  assert.deepEqual(manifest.sessions.map(item => [item.kind, item.sessionId, item.part]), [['own', 'b2', 1], ['own', 'b2-2', 2], ['group', 'g2', 1]])
  assert.deepEqual(JSON.parse(files.get('bot.json')).name, '阿岚')
  assert.equal(files.get('memory/journal.jsonl').trim().split('\n').length, 1)
  assert.match(files.get('sessions/own/part-1/session.v4.jsonl'), /第一段 \[secret\]/)
  assert.doesNotMatch([...files.values()].join('\n'), /sk-live-1234/)
  const transcript = files.get('sessions/own/part-2/transcript.md')
  assert.match(transcript, /^# b2-2\n/)
  assert.match(transcript, /<summary>系统提示词，14 字<\/summary>/)
  assert.match(transcript, /\*\*用户\*\*：\n\n第二段\n/)
  assert.match(transcript, /→ 调用 `list_bots`/)
  assert.match(transcript, /← 结果\n\n```\n- 阿岚 \(市场\)\n```/)
  assert.match(transcript, /\*\*助手\*\*：\n\n有两个助手。/)
})

test('a group\'s export holds the group chat and each member\'s Session there; a Session with no log is listed as missing', async (t) => {
  const stored = { r1: events('r1', '开会'), g2: events('g2', '群里') }
  const { get, stop } = start({ stored })
  t.after(stop)
  const files = unzip(new Uint8Array(await (await get('/api/bot/export?roomId=r1')).arrayBuffer()))
  assert.ok(files.has('room.json'))
  assert.ok(files.has('sessions/group-chat/transcript.md'))
  assert.ok(files.has('sessions/members/阿岚/part-1/session.v4.jsonl'))
  assert.equal(JSON.parse(files.get('room.json')).notice, '周五交')
  assert.equal((await get('/api/bot/export?botId=nobody')).status, 404)
  // g2 cannot be read now: the export still answers, and says which Session it left out and why.
  delete stored.g2
  const again = unzip(new Uint8Array(await (await get('/api/bot/export?roomId=r1')).arrayBuffer()))
  assert.deepEqual(JSON.parse(again.get('manifest.json')).missing, [{ sessionId: 'g2', path: 'sessions/members/阿岚/part-1', error: 'not found' }])
  assert.ok(again.has('sessions/group-chat/session.v4.jsonl'))
})

test('the whole team\'s export holds each Bot and group once, and the team\'s own files', async (t) => {
  const stored = { m1: events('m1', '派活 sk-live-1234'), b2: events('b2', '第一段'), 'b2-2': events('b2-2', '第二段'), g2: events('g2', '群里'), r1: events('r1', '开会') }
  const { rt, get, stop } = start({ stored, secret: 'sk-live-1234' })
  t.after(stop)
  mkdirSync(join(rt.home, 'logs'), { recursive: true })
  writeFileSync(join(rt.home, 'logs', 'diagnostics.jsonl'), '{"time":1,"level":"warn","source":"host","text":"chat page failed"}\n')
  writeFileSync(join(rt.home, 'qiao-approval-rules.json'), '{"b2":[{"key":"git status"}]}')
  const response = await get('/api/bot/export?team=1')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-disposition'), /filename\*=UTF-8''%E5%9B%A2%E9%98%9F-/)
  const files = unzip(new Uint8Array(await response.arrayBuffer()))
  const paths = [...files.keys()]
  // Each Bot under bots/, each group under groups/ without its members' Sessions.
  for (const path of ['bots/小巧-m1/bot.json', 'bots/小巧-m1/sessions/own/part-1/transcript.md', 'bots/阿岚-b2/sessions/own/part-2/session.v4.jsonl', 'bots/阿岚-b2/sessions/groups/周报群-r1/part-1/session.v4.jsonl', 'bots/阿岚-b2/memory/own/MEMORY.md', 'groups/周报群-r1/room.json', 'groups/周报群-r1/sessions/group-chat/session.v4.jsonl']) assert.ok(files.has(path), path)
  assert.equal(paths.filter(path => path.includes('/members/')).length, 0)
  // The team's own files, secrets masked.
  assert.equal(JSON.parse(files.get('team/state.json')).rooms.r1.notice, '周五交')
  assert.match(files.get('team/diagnostics.jsonl'), /chat page failed/)
  assert.equal(JSON.parse(files.get('team/approval-rules.json')).b2[0].key, 'git status')
  assert.ok(files.has('team/schedules.json') || JSON.parse(files.get('manifest.json')).missing.some(item => item.path === 'team/schedules.json'))
  assert.equal(files.get('team/memory/journal.jsonl').trim().split('\n').length, 2)
  assert.doesNotMatch([...files.values()].join('\n'), /sk-live-1234/)
  const manifest = JSON.parse(files.get('manifest.json'))
  assert.equal(manifest.kind, 'team')
  assert.deepEqual(manifest.bots.map(bot => [bot.name, bot.main, bot.path]), [['小巧', true, 'bots/小巧-m1'], ['阿岚', false, 'bots/阿岚-b2']])
  assert.deepEqual(manifest.rooms.map(room => room.path), ['groups/周报群-r1'])
  // A Session that cannot be read is listed under its member's folder; the rest go out.
  delete stored['b2-2']
  const again = JSON.parse(unzip(new Uint8Array(await (await get('/api/bot/export?team=1')).arrayBuffer())).get('manifest.json'))
  assert.deepEqual(again.missing.filter(item => item.sessionId !== undefined), [{ sessionId: 'b2-2', path: 'bots/阿岚-b2/sessions/own/part-2', error: 'not found' }])
})

test('a log from a time keeps the header, the latest settings and whole turns; tool lists are kept once', async () => {
  const { sliceLog, dedupeTools } = await import(pathToFileURL(join(DIST, 'qiao', 'export.js')).href)
  const tools = n => Array.from({ length: n }, (_, i) => ({ name: `t${i}` }))
  const log = [
    { type: 'session', version: 4, id: 's' },
    { type: 'session/title', seq: 1, time: 10, data: { title: 'old' } },
    { type: 'turn/start', seq: 2, time: 10, data: { turn: 1 } },
    { type: 'system/message', seq: 3, time: 10, data: { message: { content: [{ type: 'text', text: 'prompt 1' }] } } },
    { type: 'request/header', seq: 4, time: 10, data: { header: { tools: tools(2) } } },
    { type: 'turn/end', seq: 5, time: 11, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'session/title', seq: 6, time: 15, data: { title: 'new' } },
    { type: 'turn/start', seq: 7, time: 18, data: { turn: 2 } },
    { type: 'request/header', seq: 8, time: 19, data: { header: { tools: tools(2) } } },
    { type: 'request/header', seq: 9, time: 21, data: { header: { tools: tools(2) } } },
    { type: 'request/header', seq: 10, time: 22, data: { header: { tools: tools(3) } } },
    { type: 'turn/end', seq: 11, time: 25, data: { turn: 2, reason: { kind: 'completed' } } },
  ].map(event => JSON.stringify(event)).join('\n')
  const seqs = text => text.trim().split('\n').map(line => JSON.parse(line).seq ?? 'head')
  // 20 falls in turn 2, which started at 18: the turn is kept whole.
  assert.deepEqual(seqs(sliceLog(log, 20)), ['head', 3, 6, 7, 8, 9, 10, 11])
  // 12 falls between turns: the cut is there, with the title and prompt from before.
  assert.deepEqual(seqs(sliceLog(log, 12)), ['head', 1, 3, 6, 7, 8, 9, 10, 11])
  assert.deepEqual(seqs(sliceLog(log, 0)), ['head', 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
  assert.equal(sliceLog(log, 26), undefined)
  const headers = dedupeTools(sliceLog(log, 20)).trim().split('\n').map(line => JSON.parse(line)).filter(event => event.type === 'request/header').map(event => event.data.header.tools)
  assert.deepEqual(headers, [tools(2), { sameAsSeq: 8 }, tools(3)])
})

test('an export since the last one holds only what happened since; Sessions with nothing new are listed', async (t) => {
  const stored = { m1: events('m1', '派活'), b2: events('b2', '第一段'), 'b2-2': events('b2-2', '第二段'), g2: events('g2', '群里'), r1: events('r1', '开会') }
  const { rt, get, stop } = start({ stored })
  t.after(stop)
  // Never exported: since=last is everything.
  const first = unzip(new Uint8Array(await (await get('/api/bot/export?team=1&since=last')).arrayBuffer()))
  assert.ok(first.has('bots/阿岚-b2/sessions/own/part-2/session.v4.jsonl'))
  assert.equal(JSON.parse(first.get('manifest.json')).since, undefined)
  const later = Date.now() + 60_000
  stored['b2-2'] = [...stored['b2-2'],
    { type: 'turn/start', seq: 9, time: later, data: { turn: 2 } },
    { type: 'user/message', seq: 10, time: later, data: { content: [{ type: 'text', text: '新的一轮' }], source: { kind: 'user' }, role: 'user' } },
    { type: 'turn/end', seq: 11, time: later, data: { turn: 2, reason: { kind: 'completed' } } },
  ]
  const files = unzip(new Uint8Array(await (await get('/api/bot/export?team=1&since=last')).arrayBuffer()))
  const sessions = [...files.keys()].filter(path => path.endsWith('session.v4.jsonl'))
  assert.deepEqual(sessions, ['bots/阿岚-b2/sessions/own/part-2/session.v4.jsonl'])
  const log = files.get(sessions[0]).trim().split('\n').map(line => JSON.parse(line))
  // The latest settings from before, then the new turn.
  assert.deepEqual(log.slice(1).map(event => event.seq), [1, 3, 9, 10, 11])
  assert.match(files.get('bots/阿岚-b2/sessions/own/part-2/transcript.md'), /新的一轮/)
  assert.doesNotMatch(files.get('bots/阿岚-b2/sessions/own/part-2/transcript.md'), /第二段/)
  assert.ok(files.has('team/state.json'), 'the team files go out whole')
  assert.ok(JSON.parse(files.get('manifest.json')).since)
  assert.ok(JSON.parse(files.get('bots/小巧-m1/manifest.json')).unchanged.includes('sessions/own/part-1'))
  // A number is a time; nothing else limits it.
  const all = unzip(new Uint8Array(await (await get('/api/bot/export?team=1&since=all')).arrayBuffer()))
  assert.ok(all.has('bots/小巧-m1/sessions/own/part-1/session.v4.jsonl'))
  assert.ok(typeof rt.state.qiaoExports.team === 'number')
})

test('a knowledge base search or read in a turn becomes a cite item with its documents; other tools make none', async (t) => {
  const { rt, stop } = start()
  t.after(stop)
  const hits = { hits: [{ library_id: 'lib', document_id: 'd1', file_name: '员工手册.pdf', library_name: '制度', file_type: 'pdf', citation: { ordinal: 3 }, location: { page: 12 } }, { document_id: 'no-library' }] }
  const evts = [
    { type: 'turn/start', seq: 1, data: { turn: 4 } },
    { type: 'tool/call', seq: 2, data: { turn: 4, callId: 'k1', name: 'mcp__qiao__search_knowledge', arguments: '{"query":"年假"}' } },
    { type: 'tool/result', seq: 3, surfaceOp: 'append', time: 5, data: { turn: 4, message: { role: 'tool', source: { kind: 'tool', callId: 'k1' }, content: [{ type: 'text', text: JSON.stringify(hits) }] } } },
    { type: 'tool/call', seq: 4, data: { turn: 4, callId: 'k2', name: 'mcp__qiao__read_document', arguments: '{"library_id":"lib","document_id":"d9"}' } },
    { type: 'tool/result', seq: 5, surfaceOp: 'append', time: 6, data: { turn: 4, message: { role: 'tool', source: { kind: 'tool', callId: 'k2' }, content: [{ type: 'text', text: '{"document":{"file_name":"考勤.docx","file_type":"docx"}}' }] } } },
    { type: 'tool/call', seq: 6, data: { turn: 4, callId: 'k3', name: 'bash', arguments: '{}' } },
    { type: 'tool/result', seq: 7, surfaceOp: 'append', time: 7, data: { turn: 4, message: { role: 'tool', source: { kind: 'tool', callId: 'k3' }, content: [{ type: 'text', text: 'ok' }] } } },
    { type: 'tool/result', seq: 8, surfaceOp: 'append', time: 8, data: { turn: 4, message: { role: 'tool', isError: true, source: { kind: 'tool', callId: 'k1' }, content: [{ type: 'text', text: JSON.stringify(hits) }] } } },
  ]
  // The feed hands events over one by one: a call seen in one batch still pairs with its result in the next.
  const items = evts.flatMap(event => rt.displayItems('m1', [event]))
  assert.deepEqual(items, [
    { kind: 'cite', refs: [{ libraryId: 'lib', documentId: 'd1', name: '员工手册.pdf', libraryName: '制度', fileType: 'pdf', ordinal: 3, location: { page: 12 } }], time: 5, seq: 3, turn: 4 },
    { kind: 'cite', refs: [{ libraryId: 'lib', documentId: 'd9', name: '考勤.docx', libraryName: null, fileType: 'docx', ordinal: null, location: null }], time: 6, seq: 5, turn: 4 },
  ])
})

test('words a Bot writes with a tool call are marked as a step (极简模式, Bot spec §35)', async (t) => {
  const { rt, stop } = start()
  t.after(stop)
  const evts = [
    { type: 'turn/start', seq: 1, data: { turn: 3 } },
    { type: 'assistant/message', seq: 2, time: 2, data: { turn: 3, message: { role: 'assistant', content: [{ type: 'text', text: '我先查一下' }, { type: 'tool-call', id: 'c1', name: 'web_search', arguments: '{}' }] } } },
    { type: 'assistant/message', seq: 3, time: 3, data: { turn: 3, message: { role: 'assistant', content: [{ type: 'text', text: '查到了' }] } } },
  ]
  const items = evts.flatMap(event => rt.displayItems('m1', [event]))
  assert.deepEqual(items.map(item => [item.text, item.step]), [['我先查一下', true], ['查到了', undefined]])
})

test('the team tools a Bot called with success become action items; refused calls make none', async (t) => {
  const { rt, stop } = start()
  t.after(stop)
  await rt.load()
  let seq = 0
  const call = (name, args, result) => [
    { type: 'tool/call', seq: ++seq, data: { turn: 2, callId: `c${seq}`, name, arguments: JSON.stringify(args) } },
    { type: 'tool/result', seq: ++seq, surfaceOp: 'append', time: seq, data: { turn: 2, message: { role: 'tool', source: { kind: 'tool', callId: `c${seq - 1}` }, content: [{ type: 'text', text: result }] } } },
  ]
  const evts = [
    ...call('message_bot', { to: '阿岚', message: '帮我把\n市场数据补上，周五前' }, 'Delivered to 阿岚. Its reply will arrive later as a new message; do not wait for it.'),
    ...call('message_bot', { to: '谁', message: 'x' }, 'No Bot named 谁. Team: 小巧, 阿岚'),
    ...call('update_group', { group: '周报群', add_members: ['小巧'] }, 'Updated "周报群": added 小巧.'),
    ...call('post_to_group', { group: '周报群', message: '@阿岚 看一下' }, 'Posted in "周报群". Members reply there, where the user reads them.'),
    ...call('create_bot', { name: '小研', role: '研究', instructions: 'x' }, 'Created 小研. It runs on qiao/v4.'),
    ...call('update_bot', { model: 'qiao/v5' }, 'Updated 小巧.'),
    ...call('delete_bot', { bot: '小研' }, 'Deleted 小研. Its chat and memory are archived.'),
    ...call('delete_bot', { bot: '小巧' }, 'You cannot delete yourself.'),
    ...call('delete_group', { group: '旧群' }, 'Deleted "旧群". Its history is archived.'),
    ...call('bash', { command: 'ls' }, 'Delivered to nobody'),
  ]
  const items = evts.flatMap(event => rt.displayItems('m1', [event])).map(({ seq: _seq, time: _time, turn: _turn, ...item }) => item)
  assert.deepEqual(items, [
    { kind: 'action', action: 'message', botId: 'b2', name: '阿岚', text: '帮我把 市场数据补上，周五前' },
    { kind: 'action', action: 'addMembers', roomId: 'r1', room: '周报群', names: ['小巧'] },
    { kind: 'action', action: 'post', roomId: 'r1', room: '周报群', text: '@阿岚 看一下' },
    { kind: 'action', action: 'createBot', botId: null, name: '小研' },
    { kind: 'action', action: 'updateBot', botId: null, name: null, self: true, changes: ['model'] },
    { kind: 'action', action: 'deleteBot', botId: null, name: '小研' },
    { kind: 'action', action: 'deleteGroup', roomId: null, room: '旧群' },
  ])
})

test('stop_group stops the group\'s members in one call, outside it with everywhere, wakes no one and writes the reason quietly', async (t) => {
  const { ctx, rt, stop } = start()
  t.after(stop)
  const tool = ctx.registeredTools.get('stop_group')
  assert.ok(tool, 'stop_group is registered')
  await rt.load()
  const cancelled = []
  const posted = []
  rt.resolveAgent = async id => ({
    id,
    cancel: reason => cancelled.push([id, reason.kind]),
    followup: message => posted.push([id, message.source, message.content[0].text]),
    session: { id },
  })
  ctx.sessions ??= {}
  ctx.sessions.flush = async () => {}
  const delivered = []
  rt.deliver = async message => delivered.push(message)
  // 阿岚 works in the group (g2) and in its own chat (b2-2).
  rt.live.set('g2', { turn: {} })
  rt.live.set('b2-2', { turn: {} })

  const answer = await tool.execute({ group: '周报群', reason: '今天先不做了', everywhere: true }, { agent: { id: 'm1' } })
  assert.match(answer, /^Stopped work in "周报群" \(in the group: 阿岚; outside it: 阿岚\)/)
  assert.deepEqual(cancelled.map(([id]) => id).sort(), ['b2-2', 'g2'])
  assert.deepEqual(delivered, [], 'nobody is woken to acknowledge')
  const reason = posted.find(([, , text]) => text.includes('今天先不做了'))
  assert.equal(reason[0], 'r1')
  assert.equal(reason[1].quiet, true, 'the reason calls no one')

  // Without everywhere the Bot's own chat goes on.
  cancelled.length = 0
  rt.live.set('g2', { turn: {} })
  await tool.execute({ group: '周报群' }, { agent: { id: 'm1' } })
  assert.deepEqual(cancelled.map(([id]) => id), ['g2'])

  // Only a Main Bot, and never from inside the group it stops.
  await assert.rejects(tool.execute({ group: '周报群' }, { agent: { id: 'b2-2' } }), /Only a Main Bot/)
  rt.groupOwners.set('gm1', { roomId: 'r1', botId: 'm1' })
  const selfOf = rt.selfOf
  rt.selfOf = id => (id === 'gm1' ? 'm1' : selfOf(id))
  await assert.rejects(tool.execute({ group: '周报群' }, { agent: { id: 'gm1' } }), /You are working in "周报群"/)
})

test('a stop_group that succeeded is a stopGroup action; stop_bot still reads as stop', async () => {
  const { actionOf } = await import('../../internal/app/plugins/qiao-bot/qiao/team-actions.js')
  const lookup = { bot: ref => (ref === '阿岚' ? { id: 'b2', name: '阿岚' } : undefined), room: ref => (ref === '周报群' ? { id: 'r1', name: '周报群' } : undefined) }
  assert.deepEqual(actionOf('stop_group', { group: '周报群' }, 'Stopped work in "周报群" (in the group: 阿岚). No Bot was woken to answer; tell the user in one line.', lookup), { action: 'stopGroup', roomId: 'r1', room: '周报群' })
  assert.equal(actionOf('stop_group', { group: '周报群' }, 'Only a Main Bot can stop a group\'s work.', lookup), undefined)
  assert.deepEqual(actionOf('stop_bot', { bot: '阿岚' }, 'Stopped 阿岚 in its own chat.', lookup), { action: 'stop', botId: 'b2', name: '阿岚' })
})

test('message_remote_bot to a computer not connected yet is a remoteMessage that carries its hand-off id (§32.11.3)', async () => {
  const { actionOf } = await import('../../internal/app/plugins/qiao-bot/qiao/team-actions.js')
  const lookup = { bot: () => undefined, room: () => undefined }
  const waiting = 'Waiting for 家里的 iMac to allow the connection (code 482 913): it has never been connected to this computer. The work goes over by itself once it is allowed. Hand-off id: 3f2c-11aa.'
  assert.deepEqual(actionOf('message_remote_bot', { computer: '家里的 imac', to: '陆离', message: '整理照片' }, waiting, lookup), { action: 'remoteMessage', botId: null, name: '陆离', computer: '家里的 iMac', text: '整理照片', handoff: '3f2c-11aa' })
  assert.deepEqual(actionOf('message_remote_bot', { computer: '家里的 imac', to: '陆离', message: '整理照片' }, 'Delivered to 陆离 on 家里的 iMac. Its reply will arrive later.', lookup), { action: 'remoteMessage', botId: null, name: '陆离', computer: '家里的 iMac', text: '整理照片' })
  assert.equal(actionOf('message_remote_bot', { computer: 'x', to: 'y', message: 'z' }, 'Not sent: x declined the connection.', lookup), undefined)
})

test('set_team_folder moves the team workspace for a Main Bot, names the dsh workspace after the folder and lists Bots with their own folder', async (t) => {
  const { ctx, rt, stop } = start()
  t.after(stop)
  const project = mkdtempSync(join(tmpdir(), 'qiao-project-'))
  const kept = mkdtempSync(join(tmpdir(), 'qiao-kept-'))
  t.after(() => { rmSync(project, { recursive: true, force: true }); rmSync(kept, { recursive: true, force: true }) })
  const workspaces = new Map()
  ctx.workspaceRegistry = {
    get: id => workspaces.get(id),
    list: () => [...workspaces.values()],
    resolveByPath: async path => [...workspaces.values()].find(workspace => workspace.path === path),
    create: async (path, title) => {
      const workspace = { id: `w${workspaces.size + 1}`, path, title }
      workspaces.set(workspace.id, workspace)
      return workspace
    },
  }
  const tool = ctx.registeredTools.get('set_team_folder')
  assert.ok(tool, 'set_team_folder is registered')
  await rt.load()
  rt.state.bots.b2.workDir = kept

  await assert.rejects(tool.execute({ folder: project }, { agent: { id: 'b2-2' } }), /Only a Main Bot/)
  await assert.rejects(tool.execute({ folder: '' }, { agent: { id: 'm1' } }), /full path/)

  const answer = await tool.execute({ folder: project }, { agent: { id: 'm1' } })
  const real = rt.teamFolder()
  assert.ok(real.endsWith(project.split('/').pop()), real)
  assert.match(answer, /^The team workspace is now /)
  assert.match(answer, /阿岚 \(/, 'a Bot with its own folder is named')
  assert.equal([...workspaces.values()][0].title, project.split('/').pop(), 'the dsh workspace is named after the folder')
  assert.match(await tool.execute({ folder: project }, { agent: { id: 'm1' } }), /already works in/)
})

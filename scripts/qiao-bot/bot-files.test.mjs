// The Bot panel's 文件 tab (qiao/bot-files.js): the files a Bot handed over in its own chat (every
// part, not its group seats), one per path, missing marked, and openable through /api/bot/presented
// (only those paths). The group panel's 文件 tab (room-files): the files the members handed over in a
// group, from their seats there. Run with the runtime's Node: vendor/dsh/node --test scripts/qiao-bot/bot-files.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { askAt, groupAsks, install, latestByPath, partFiles } from '../../internal/app/plugins/qiao-bot/qiao/bot-files.js'
import { install as installAttachments, presentedThumb } from '../../internal/app/plugins/qiao-bot/qiao/attachments.js'
import { pathToFileURL } from 'node:url'
import { PLUGIN } from './source.mjs'
import { fakeContext } from './fake-ctx.js'

const said = (seq, time, text, kind = 'user') => ({ seq, time, type: 'user/message', data: { source: { kind }, content: [{ type: 'text', text }] } })
const presented = (seq, time, turn, files) => ({ seq, time, type: 'deliverables/presented', data: { turn, files } })

function fakeRt(logs, { parts, rooms = {}, hidden = {}, groups = {}, noted = {} }) {
  const reads = []
  const rt = {
    state: { exchangeTurns: hidden },
    load: async () => {},
    botOf: id => (parts[id] ? { id } : undefined),
    roomOf: id => groups[id],
    qiaoRoomNoted: async id => noted[id] ?? [],
    // Like parts.js: the Bot's own chat, or with a room its seat there.
    partsOf: (botId, roomId) => (roomId === undefined ? parts[botId] ?? [] : rooms[`${roomId}:${botId}`] ?? []).map(sessionId => ({ sessionId })),
    ctx: {
      sessions: { get: () => undefined },
      sessionController: {
        // Pages of `maxMessages` events before `beforeSeq`, newest page first, as DSH's page reads.
        async page({ address, beforeSeq, maxMessages }) {
          reads.push([address.sessionId, beforeSeq ?? null])
          const all = (logs[address.sessionId] ?? []).filter(event => beforeSeq === undefined || event.seq < beforeSeq)
          const records = all.slice(-maxMessages).map(event => ({ event }))
          return { records, hasMore: all.length > records.length }
        },
      },
    },
  }
  installAttachments(rt)
  install(rt)
  return { rt, reads }
}

test('a part: what the user asked in that turn rides with each file; hidden turns stay out; relative paths resolve', () => {
  const { files, carry } = partFiles('p1', [
    said(1, 10, '画一个你的自画像'),
    { seq: 2, time: 11, type: 'user/message', data: { source: { kind: 'qiao' }, content: [{ type: 'text', text: '[Qiao] runtime note' }] } },
    presented(3, 12, 1, [{ path: '交付/自画像.png', description: '你要的自画像' }]),
    said(4, 20, '周五提醒我交周报', 'schedule'),
    presented(5, 21, 2, [{ path: '/a/周报.md' }]),
    presented(6, 22, 3, [{ path: '/a/草稿.md' }]),
  ], { cwd: '/w', hiddenTurns: [3] })
  assert.deepEqual(files.map(file => [file.path, file.ask, file.description, file.seq, file.turn]), [
    ['/w/交付/自画像.png', '画一个你的自画像', '你要的自画像', 3, 1],
    ['/a/周报.md', '周五提醒我交周报', '', 5, 2],
  ])
  assert.equal(carry.ask, '周五提醒我交周报')
  // The next walk starts with the ask still in force.
  assert.equal(partFiles('p1', [presented(9, 30, 4, [{ path: '/a/x.png' }])], { carry }).files[0].ask, '周五提醒我交周报')
  assert.deepEqual(latestByPath([{ path: 'a', time: 1 }, { path: 'b', time: 2 }, { path: 'a', time: 3 }]), [{ path: 'a', time: 3 }, { path: 'b', time: 2 }])
})

test('bot-files: every part of the Bot\'s own chat, not its group seat; one row per path; missing marked; served only for those', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-files-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const picture = join(dir, '自画像.png')
  const report = join(dir, '周报.md')
  const elsewhere = join(dir, '别的文件.txt')
  for (const path of [picture, report, elsewhere]) writeFileSync(path, 'x')
  const old = [said(1, 100, '画一个你的自画像'), presented(2, 101, 1, [{ path: picture, description: '自画像' }]), presented(3, 102, 1, [{ path: report }]), presented(4, 103, 1, [{ path: join(dir, '删掉了.png') }])]
  // Long current part: several pages.
  const current = [said(0, 1000, '再改一版周报')]
  for (let seq = 1; seq < 1300; seq += 1) current.push(said(seq, 1000 + seq, `第 ${seq} 句`))
  current.push(presented(1300, 2300, 9, [{ path: report, description: '第二版' }]))
  const seat = [presented(1, 500, 1, [{ path: join(dir, '群里的.png') }])]
  const { rt, reads } = fakeRt({ old, now: current, seat }, { parts: { b1: ['old', 'now'] }, rooms: { 'r1:b1': ['seat'] } })
  const { files } = await rt.qiaoBotFiles('b1')
  assert.deepEqual(files.map(file => [file.name, file.sessionId, file.missing, file.ask, file.description]), [
    ['周报.md', 'now', false, '第 1299 句', '第二版'],
    ['删掉了.png', 'old', true, '画一个你的自画像', ''],
    ['自画像.png', 'old', false, '画一个你的自画像', '自画像'],
  ])
  assert.ok(!reads.some(([id]) => id === 'seat'), 'a group seat is not read')
  // Listed files open through /api/bot/presented; another path of the computer does not, nor a listed path asked under another Session.
  const ask = (sessionId, path) => rt.servePresented(new Request(`http://x/api/bot/presented?${new URLSearchParams({ sessionId, path })}`))
  assert.equal((await ask('old', picture)).status, 200)
  assert.equal((await ask('now', report)).status, 200)
  assert.equal((await ask('old', elsewhere)).status, 404)
  assert.equal((await ask('now', picture)).status, 404)
  await assert.rejects(rt.qiaoBotFiles('nobody'), /Unknown Bot/)
  // Again: the earlier part is not read again; the current one only from where it stopped.
  reads.length = 0
  current.push(presented(1301, 2400, 10, [{ path: picture, description: '新的自画像' }]))
  const again = await rt.qiaoBotFiles('b1')
  assert.deepEqual(again.files.map(file => [file.name, file.sessionId, file.description]), [['自画像.png', 'now', '新的自画像'], ['周报.md', 'now', '第二版'], ['删掉了.png', 'old', '']])
  assert.deepEqual(reads, [['now', null]])
})

test('thumbnails: only for listed pictures; resized and cached without sending the original', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-files-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const picture = join(dir, 'a.png')
  const notes = join(dir, 'a.md')
  writeFileSync(picture, 'png')
  writeFileSync(notes, 'md')
  const { rt } = fakeRt({ s: [presented(1, 1, 1, [{ path: picture }, { path: notes }])] }, { parts: { b: ['s'] } })
  rt.presentedThumb = (path, info) => presentedThumb(path, info, { platform: 'win32', dir, resize: async (_input, out) => writeFileSync(out, 'small') })
  const thumb = (path, sessionId = 's') => rt.servePresentedThumb(new Request(`http://x/api/bot/presented/thumb?${new URLSearchParams({ sessionId, path })}`))
  assert.equal((await thumb(picture)).status, 404, 'not listed yet')
  await rt.qiaoBotFiles('b')
  const ok = await thumb(picture)
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('content-type'), 'image/png')
  assert.equal(await ok.text(), 'small')
  assert.equal((await thumb(notes)).status, 404, 'not a picture')
  // macOS: sips makes the small copy, kept for the next ask.
  const runs = []
  const made = await presentedThumb(picture, { mtimeMs: 1, size: 3 }, { platform: 'darwin', dir, run: (cmd, args, _o, done) => { runs.push([cmd, args]); writeFileSync(args.at(-1), 'small'); done(null) } })
  assert.equal(made.type, 'image/png')
  assert.equal(runs[0][0], 'sips')
  assert.ok(runs[0][1].includes('320'))
  await presentedThumb(picture, { mtimeMs: 1, size: 3 }, { platform: 'darwin', dir, run: () => assert.fail('kept') })
  assert.equal(await presentedThumb(picture, { size: 3 }, { platform: 'win32', dir, resize: async () => { throw new Error('cannot resize') } }), null)
})

test('relative deliveries from cold parts use the original session folder', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bot-files-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'relative.md')
  writeFileSync(path, 'content')
  const { rt } = fakeRt({
    old: [presented(1, 2, 1, [{ path: 'relative.md' }])],
    now: [presented(1, 3, 1, [{ path: 'unresolved.md' }])],
  }, { parts: { b: ['old', 'now'] } })
  rt.ctx.get = () => ({
    inspectSession: async (id, read) => read({ header: id === 'old' ? { cwd: dir } : {} }),
  })
  assert.deepEqual((await rt.qiaoBotFiles('b')).files.map(file => [file.path, file.missing]), [
    ['unresolved.md', true], [path, false],
  ])
  const serve = (sessionId, path) => rt.servePresented(new Request(`http://x/api/bot/presented?${new URLSearchParams({ sessionId, path })}`))
  assert.equal(await (await serve('old', path)).text(), 'content')
  assert.equal((await serve('now', 'unresolved.md')).status, 404)
})

test('room-files: every member seat of the group (earlier segments too), not their own chats; who handed each; the ask from the group; noted items of seats no longer known', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'room-files-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const chart = join(dir, '门店人流.png')
  const report = join(dir, '周报.md')
  const own = join(dir, '私聊里的.md')
  const other = join(dir, '别的群的.md')
  for (const path of [chart, report, own, other]) writeFileSync(path, 'x')
  const logs = {
    // The group's own Session: what the user said there.
    r1: [said(1, 100, '大家做一下本周周报'), said(2, 300, '再画个门店人流图')],
    'seat-b1-old': [said(1, 110, '[Group 周会] You: 大家做一下本周周报', 'bot'), presented(2, 120, 1, [{ path: report, description: '周报初稿' }])],
    'seat-b1': [presented(1, 310, 1, [{ path: chart }])],
    'seat-b3': [presented(1, 200, 1, [{ path: join(dir, '删掉了.pdf') }])],
    'own-b1': [presented(1, 50, 1, [{ path: own }])],
    'seat-b1-r2': [presented(1, 60, 1, [{ path: other }])],
  }
  const groups = { r1: { id: 'r1', members: ['b1', 'b2', 'b3'], sessions: { b1: 'seat-b1', b3: 'seat-b3' }, segments: { b1: [{ sessionId: 'seat-b1-old' }] } } }
  // A seat the group lost before past seats were kept: only room-chat's noted item remembers it.
  const gone = join(dir, '早就退群的.md')
  writeFileSync(gone, 'x')
  const noted = { r1: [{ kind: 'files', botId: 'b9', name: '阿九', time: 90, seq: 3, files: [{ path: gone, name: '早就退群的.md', sessionId: 'seat-b9', description: '旧方案' }] }, { kind: 'files', botId: 'b1', files: [{ path: chart, sessionId: 'seat-b1' }], time: 310 }] }
  const { rt, reads } = fakeRt(logs, {
    parts: { b1: ['own-b1'], b2: ['own-b2'], b3: ['own-b3'] },
    rooms: { 'r1:b1': ['seat-b1-old', 'seat-b1'], 'r1:b3': ['seat-b3'], 'r2:b1': ['seat-b1-r2'] },
    groups,
    noted,
  })
  const { files } = await rt.qiaoRoomFiles('r1')
  assert.deepEqual(files.map(file => [file.name, file.botId, file.sessionId, file.missing, file.ask]), [
    ['门店人流.png', 'b1', 'seat-b1', false, '再画个门店人流图'],
    ['删掉了.pdf', 'b3', 'seat-b3', true, '大家做一下本周周报'],
    ['周报.md', 'b1', 'seat-b1-old', false, '大家做一下本周周报'],
    ['早就退群的.md', 'b9', 'seat-b9', false, ''],
  ])
  assert.equal(files.at(-1).botName, '阿九')
  assert.equal(files.at(-1).description, '旧方案')
  assert.ok(!reads.some(([id]) => id.startsWith('own-') || id === 'seat-b1-r2'), 'own chats and other groups are not read')
  // The guard: a listed seat path opens under its seat Session; not under another Session, and nothing unlisted.
  const ask = (sessionId, path) => rt.servePresented(new Request(`http://x/api/bot/presented?${new URLSearchParams({ sessionId, path })}`))
  assert.equal((await ask('seat-b1', chart)).status, 200)
  assert.equal((await ask('seat-b1-old', report)).status, 200)
  assert.equal((await ask('seat-b1', report)).status, 404, 'a path is served only for the Session that presented it')
  assert.equal((await ask('r1', chart)).status, 404, 'not for the group Session either')
  assert.equal((await ask('seat-b1', own)).status, 404)
  assert.equal((await ask('seat-b1-r2', other)).status, 404, 'another group\'s files are not listed, so not served')
  await assert.rejects(rt.qiaoRoomFiles('nope'), /Unknown group/)
  // Again: the earlier segment and the group's messages already read are not read again.
  reads.length = 0
  logs['seat-b1'].push(presented(2, 400, 2, [{ path: report, description: '周报定稿' }]))
  const again = await rt.qiaoRoomFiles('r1')
  assert.deepEqual(again.files.map(file => [file.name, file.sessionId, file.description]), [['周报.md', 'seat-b1', '周报定稿'], ['门店人流.png', 'seat-b1', ''], ['删掉了.pdf', 'seat-b3', ''], ['早就退群的.md', 'seat-b9', '旧方案']])
  assert.ok(!reads.some(([id]) => id === 'seat-b1-old'))
  assert.equal(askAt(groupAsks(logs.r1), 250), '大家做一下本周周报')
  assert.equal(askAt(groupAsks(logs.r1), 50), '')
})

// The real removal path: DS Bot's update-room / delete-bot drop a member's seats (dropGroupSession
// deletes room.sessions[botId] and room.segments[botId]); their files stay in the group's 文件 tab,
// and stay previewable, across a restart too.
test('room-files: a removed member\'s and a deleted Bot\'s seats stay listed and served, after a restart too', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'room-files-home-'))
  const dir = mkdtempSync(join(tmpdir(), 'room-files-'))
  t.after(() => { rmSync(home, { recursive: true, force: true, maxRetries: 5 }); rmSync(dir, { recursive: true, force: true }) })
  const draft = join(dir, '初稿.md')
  const final = join(dir, '定稿.md')
  const chart = join(dir, '图.png')
  const other = join(dir, '别处.md')
  for (const path of [draft, final, chart, other]) writeFileSync(path, 'x')
  const logs = {
    'seat-a-old': [presented(1, 100, 1, [{ path: draft }])],
    'seat-a': [presented(1, 200, 1, [{ path: final }])],
    'seat-c': [presented(1, 300, 1, [{ path: chart }])],
  }
  const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)
  const boot = () => {
    const ctx = fakeContext()
    let sessions = 0
    Object.assign(ctx, {
      llm: { listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }], listModels: async () => [{ id: 'deepseek-v4-flash' }], resolveModelInfo: async () => ({}) },
      workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
      sessionController: {
        create: async () => ({ sessionId: `s${++sessions}` }),
        resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: () => {}, steer: () => {} } }),
        selectModel: async () => {},
        prompt: async () => ({ accepted: true }),
        async page({ address, beforeSeq, maxMessages }) {
          const all = (logs[address.sessionId] ?? []).filter(event => beforeSeq === undefined || event.seq < beforeSeq)
          const records = all.slice(-maxMessages).map(event => ({ event }))
          return { records, hasMore: all.length > records.length, events: [] }
        },
      },
      sessionTitle: { rename: async () => {} },
      sessions: { flush: async () => {} },
    })
    let route
    const register = ctx.connection.fetch.register
    ctx.connection.fetch.register = (options) => { route = options; return register(options) }
    const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false })
    const call = async (endpoint, payload) => (await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))).json()
    t.after(() => ctx.dispose())
    return { rt, call }
  }
  const { rt, call } = boot()
  const a = (await call('create-bot', { name: '阿杰' })).value
  const b = (await call('create-bot', { name: '小郑' })).value
  const c = (await call('create-bot', { name: '林知' })).value
  const room = (await call('create-room', { name: '外呼小组', members: [a.id, b.id, c.id] })).value
  // The seats the members spoke from (made on their first turn there).
  const held = rt.roomOf(room.id)
  held.sessions = { ...held.sessions, [a.id]: 'seat-a', [c.id]: 'seat-c' }
  held.segments = { ...held.segments, [a.id]: [{ sessionId: 'seat-a-old' }] }
  const listed = async (api) => {
    const reply = await api(room.id)
    assert.equal(reply.ok, true, JSON.stringify(reply.error))
    return reply.value.files.map(file => [file.name, file.botId, file.sessionId])
  }
  const roomFiles = (roomId) => call('room-files', { roomId })
  assert.deepEqual(await listed(roomFiles), [['图.png', c.id, 'seat-c'], ['定稿.md', a.id, 'seat-a'], ['初稿.md', a.id, 'seat-a-old']])
  // 阿杰 leaves the group, 林知 is deleted: DS Bot forgets their seats.
  assert.equal((await call('update-room', { id: room.id, members: [b.id, c.id] })).ok, true)
  assert.equal((await call('delete-bot', { id: c.id })).ok, true)
  assert.equal(rt.roomOf(room.id).sessions?.[a.id], undefined)
  assert.equal(rt.roomOf(room.id).segments?.[a.id], undefined)
  assert.equal(rt.roomOf(room.id).sessions?.[c.id], undefined)
  const after = (await roomFiles(room.id)).value.files
  assert.deepEqual(after.map(file => [file.name, file.botId, file.sessionId]), [['图.png', c.id, 'seat-c'], ['定稿.md', a.id, 'seat-a'], ['初稿.md', a.id, 'seat-a-old']])
  assert.equal(after[0].botName, '林知', 'a deleted Bot keeps its name')
  const serve = (r, sessionId, path) => r.servePresented(new Request(`http://x/api/bot/presented?${new URLSearchParams({ sessionId, path })}`))
  assert.equal((await serve(rt, 'seat-a-old', draft)).status, 200)
  assert.equal((await serve(rt, 'seat-c', chart)).status, 200)
  assert.equal((await serve(rt, 'seat-c', draft)).status, 404)
  assert.equal((await serve(rt, 'seat-a', other)).status, 404)
  // A restart: the record is on disk.
  const again = boot()
  const restarted = (await again.call('room-files', { roomId: room.id })).value.files
  assert.deepEqual(restarted.map(file => [file.name, file.sessionId]), [['图.png', 'seat-c'], ['定稿.md', 'seat-a'], ['初稿.md', 'seat-a-old']])
  assert.equal((await serve(again.rt, 'seat-a', final)).status, 200)
})

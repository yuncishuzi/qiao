// The memory tidy (qiao/memory-tidy.js): a Bot's own memory is tidied in place; what
// Qiao remembers about the user (a fake knowledge base here) only through a card.
//
//   vendor/dsh/node --test scripts/qiao-bot/memory-tidy.test.mjs
import { PLUGIN } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { TIDY, dayBefore, parseTidy, relatedEntries, savedBy, tidyRequest, tidySystem, windowOf } from '../../internal/app/plugins/qiao-bot/qiao/memory-tidy.js'

const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '秘书', model: 'deepseek/v4', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: 'Writer', role: '写作', model: 'deepseek/v4', instructions: '', createdAt: 2 },
  },
  rooms: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

test('parseTidy keeps well-formed changes, each entry once; the user memory gets no removals', () => {
  const answer = JSON.stringify({ changes: [
    { op: 'merge', entries: [1, 3], text: '- The user likes plain slides', why: 'same thing twice' },
    { op: 'remove', entry: 3, why: 'taken already' },
    { op: 'remove', entry: 2, why: 'the date passed' },
    { op: 'merge', entries: [4], text: 'one entry is no merge' },
    { op: 'edit', entry: 9, text: 'no such entry' },
    { op: 'edit', entry: 5, text: '' },
    { op: 'rename', entry: 4 },
  ] })
  assert.deepEqual(parseTidy(answer, 5), [
    { op: 'merge', entries: [1, 3], text: 'The user likes plain slides', why: 'same thing twice' },
    { op: 'remove', entries: [2], why: 'the date passed' },
  ])
  assert.deepEqual(parseTidy(answer, 5, { user: true }).map(change => change.op), ['merge'])
  assert.equal(parseTidy('not json', 5), undefined)
  // The listing's form copied into the text is dropped.
  assert.deepEqual(parseTidy(JSON.stringify({ changes: [{ op: 'edit', entry: 1, text: '- [[feedback]] 用户不喜欢表情符号 (added 2026-10-26)' }, { op: 'edit', entry: 2, text: '2. 用户在上海办公' }] }), 5).map(change => change.text), ['用户不喜欢表情符号', '用户在上海办公'])
  assert.doesNotMatch(tidySystem({ user: true }), /"op": "remove"/)
  assert.match(tidySystem(), /"op": "remove"/)
})

test('windowOf reads a memory too big for one call a window at a time, wrapping round', () => {
  const entries = ['aaaa', 'bbbb', 'cccc', 'dddd'].map(text => ({ text }))
  assert.deepEqual(windowOf(entries, 0, 100), { shown: entries, next: 0 })
  const first = windowOf(entries, 0, 8)
  assert.deepEqual(first.shown.map(entry => entry.text), ['aaaa', 'bbbb'])
  const second = windowOf(entries, first.next, 8)
  assert.deepEqual(second.shown.map(entry => entry.text), ['cccc', 'dddd'])
  assert.deepEqual(windowOf(entries, 3, 8).shown.map(entry => entry.text), ['dddd', 'aaaa'])
})

const memory = (id, content, type = 'preference', updated = '2026-10-20T08:00:00.000Z') => ({ id, content, type, layer: 'personal', agent: 'qiao', pinned: false, source: 'explicit', updated_at: updated })

async function fakeKb(seed, { tidy } = {}) {
  const memories = [...seed]
  const writes = []
  const answers = []
  let next = 100
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const url = new URL(req.url, 'http://kb')
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    if (req.method === 'GET' && url.pathname === '/v1/memory') return send(200, { memories })
    if (req.method === 'GET' && url.pathname === '/v1/memory/profile') return send(200, { memories: [], markdown: '', recent_auto: [], truncated: false })
    // The knowledge base's own tidy (kb tidy spec §8.1); without `tidy` this is an older server: 404.
    if (tidy?.fail && url.pathname.startsWith('/v1/memory/tidy')) return send(500, { error: { code: 'internal' } })
    if (tidy !== undefined && req.method === 'GET' && url.pathname === '/v1/memory/tidy') return send(200, { last_run: null, accepted_7d: {}, proposals: tidy.proposals })
    const decided = /^\/v1\/memory\/tidy\/([^/]+)\/(accept|decline)$/.exec(url.pathname)
    if (tidy !== undefined && req.method === 'POST' && decided !== null) {
      answers.push([decided[1], decided[2], body === '' ? undefined : JSON.parse(body)])
      if (tidy.stale?.includes(decided[1])) return send(409, { error: { code: 'tidy_stale' } })
      tidy.proposals = tidy.proposals.filter(proposal => proposal.id !== decided[1])
      return decided[2] === 'accept' ? send(200, { proposal: {}, result: {} }) : send(204, null)
    }
    if (req.method === 'POST' && url.pathname === '/v1/memory') {
      const json = JSON.parse(body)
      writes.push(json)
      for (const id of json.replaces ?? []) memories.splice(memories.findIndex(item => item.id === id), 1)
      const added = memory(`mem_${next += 1}`, json.content, json.type, '2026-11-06T08:00:00.000Z')
      memories.push(added)
      return send(200, { memory: added, superseded: json.replaces ?? [], similar: [] })
    }
    send(404, { error: { code: 'not_found' } })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, memories, writes, answers, close: () => new Promise(resolve => server.close(resolve)) }
}

async function start({ kb, replies = [], before, efforts = [{ id: 'off' }], config = {} } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-memory-tidy-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  before?.(home)
  const ctx = fakeContext()
  const requests = []
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'v4' }],
      resolveModelInfo: async () => ({ reasoning: { efforts } }),
      async* stream(request) {
        requests.push(request)
        yield { type: 'text-delta', index: 0, text: replies.shift() ?? '' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
    sessionController: {
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId, seq: 1 } } }),
      selectModel: async () => {},
      page: async () => ({ records: [], hasMore: false }),
    },
    sessions: { messageProjections: [] },
    workspaceRegistry: { archiveSession: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    route = options
    return register(options)
  }
  const rt = plugin.createRuntime(ctx, {
    home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false,
    ...(kb === undefined ? {} : { kbBaseUrl: `${kb.url}/`, kbApiKey: 'kb_live_test' }),
    ...config,
  })
  const call = async (endpoint, payload) => (await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))).json()
  const stop = async () => {
    await ctx.dispose()
    await kb?.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  await call('state', {})
  return { rt, home, call, requests, stop }
}

const OWN = [
  '# Memory',
  '',
  '- The user likes plain slides [source: part 1 #10; added: 2026-10-01]',
  '- The user wants slides plain, black and white [source: part 1 #40; added: 2026-10-12]',
  '- The user writes the weekly report on Fridays [added: 2026-10-02]',
  '- The user moved the weekly report to Mondays [added: 2026-10-20]',
  '- The user presents the Q3 plan on 2026-10-15 [added: 2026-10-03]',
  '- The user uses Keynote [added: 2026-10-04]',
  '',
].join('\n')

test('a Bot\'s own memory is tidied in place: repeats merged, the newer of two conflicting entries kept, the outdated removed', async (t) => {
  const reply = JSON.stringify({ changes: [
    { op: 'merge', entries: [1, 2], text: 'The user wants slides plain, black and white', why: '两条说的是一回事' },
    { op: 'merge', entries: [3, 4], text: 'The user writes the weekly report on Mondays', why: '较新的一条说改到了周一' },
    { op: 'remove', entry: 5, why: '日期已过' },
  ] })
  const { rt, home, requests, stop } = await start({
    replies: [reply],
    before: (dir) => {
      mkdirSync(join(dir, 'memory', 'bots', 'b2'), { recursive: true })
      writeFileSync(join(dir, 'memory', 'bots', 'b2', 'MEMORY.md'), OWN)
    },
  })
  t.after(stop)
  assert.equal(await rt.memoryTidyRun('bot:b2'), 3)
  const text = requests[0].messages.map(message => JSON.stringify(message.content)).join('\n')
  assert.match(text, /1\. The user likes plain slides \(added 2026-10-01\)/)
  assert.match(text, /Today is \d{4}-\d{2}-\d{2}/)
  const after = readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8')
  assert.equal(after, [
    '# Memory',
    '',
    '- The user wants slides plain, black and white [source: part 1 #10; added: 2026-10-12]',
    '- The user writes the weekly report on Mondays [added: 2026-10-20]',
    '- The user uses Keynote [added: 2026-10-04]',
    '',
  ].join('\n'))
  // The change log keeps what each change replaced.
  const journal = readFileSync(join(home, 'memory', 'journal.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(journal.map(row => [row.op, row.actorName, row.auto]), [
    ['remove', 'Writer', true], ['replace', 'Writer', true], ['remove', 'Writer', true], ['replace', 'Writer', true], ['remove', 'Writer', true],
  ])
  assert.match(journal[1].before, /The user likes plain slides/)
  // Nothing changed since, so the next pass leaves it: the memory is too small now anyway.
  assert.equal(await rt.memoryTidyRun(), 0)
  assert.equal(requests.length, 1)
})

test('what a tidy changed shows: one line in the chat, the changes in the panel, and each can be taken back', async (t) => {
  const reply = JSON.stringify({ changes: [
    { op: 'merge', entries: [1, 2], text: 'The user wants slides plain, black and white', why: '两条说的是一回事' },
    { op: 'merge', entries: [3, 4], text: 'The user writes the weekly report on Mondays', why: '较新的一条说改到了周一' },
    { op: 'remove', entry: 5, why: '日期已过' },
  ] })
  const { rt, home, call, stop } = await start({
    replies: [reply],
    before: (dir) => {
      mkdirSync(join(dir, 'memory', 'bots', 'b2'), { recursive: true })
      writeFileSync(join(dir, 'memory', 'bots', 'b2', 'MEMORY.md'), OWN.replace('[source: part 1 #40; added: 2026-10-12]', '[source: part 1 #40; added: 2026-10-12; about: 幻灯片, 汇报]').replace('[source: part 1 #10; added: 2026-10-01]', '[source: part 1 #10; added: 2026-10-01; about: 幻灯片]'))
    },
  })
  t.after(stop)
  assert.equal(await rt.memoryTidyRun('bot:b2'), 3)

  // The chat's memory line: one for the whole tidy.
  const news = (await call('state', {})).value.memoryNews.b2
  assert.equal(news.op, 'tidy')
  assert.deepEqual(news.counts, { merge: 2, remove: 1, edit: 0 })

  // The panel: each change with what it replaced; a merge keeps the about names of both.
  const view = (await call('memory-view', { botId: 'b2' })).value
  assert.equal(view.tidy.scope, 'bot:b2')
  assert.deepEqual(view.tidy.changes.map(change => [change.op, change.before.map(entry => entry.text), change.after?.text ?? null]), [
    ['merge', ['The user likes plain slides', 'The user wants slides plain, black and white'], 'The user wants slides plain, black and white'],
    ['merge', ['The user writes the weekly report on Fridays', 'The user moved the weekly report to Mondays'], 'The user writes the weekly report on Mondays'],
    ['remove', ['The user presents the Q3 plan on 2026-10-15'], null],
  ])
  assert.deepEqual(view.entries.find(entry => entry.text.startsWith('The user wants slides plain')).about, ['幻灯片', '汇报'])

  // Taken back: the merged entries come back as they were, the removed one too.
  const [merge, , removal] = view.tidy.changes
  const undone = (await call('memory-tidy-undo', { botId: 'b2', scope: 'bot:b2', change: merge.id })).value
  assert.equal(undone.tidy.changes[0].undone, true)
  await call('memory-tidy-undo', { botId: 'b2', scope: 'bot:b2', change: removal.id })
  const after = readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8')
  assert.match(after, /- The user likes plain slides \[source: part 1 #10; added: 2026-10-01; about: 幻灯片\]/)
  assert.match(after, /- The user wants slides plain, black and white \[source: part 1 #40; added: 2026-10-12; about: 幻灯片, 汇报\]/)
  assert.match(after, /- The user presents the Q3 plan on 2026-10-15/)
  assert.doesNotMatch(after, /black and white \[source: part 1 #10/)
  // The next tidy is told not to make those again.
  const saved = JSON.parse(readFileSync(join(home, 'memory', 'tidy.json'), 'utf8'))
  assert.equal(saved.scopes['bot:b2'].declined.length, 2)
  // Not a change of this panel's memory: refused.
  assert.equal((await call('memory-tidy-undo', { botId: 'm1', scope: 'bot:b2', change: merge.id })).ok, false)
})

test('the user memory is tidied at once, with no card: merged in the knowledge base, the old entries superseded', async (t) => {
  // The user, 2026-11-25: 「记忆整理直接采用，不要人工介入」 (Bot mode spec §40).
  const kb = await fakeKb([
    memory('mem_1', 'The user wants replies in Chinese'),
    memory('mem_2', 'The user prefers answers in Chinese'),
    memory('mem_3', 'The user codes in Rust', 'fact'),
    memory('mem_4', 'The user works at Acme', 'fact'),
    memory('mem_5', 'The user moved from Acme to Globex', 'fact', '2026-11-01T08:00:00.000Z'),
    memory('mem_6', 'The user lives in Hangzhou', 'fact'),
  ])
  const reply = entries => JSON.stringify({ changes: [
    { op: 'merge', entries: [entries.indexOf('The user wants replies in Chinese') + 1, entries.indexOf('The user prefers answers in Chinese') + 1], text: 'The user wants replies in Chinese', why: 'repeats' },
    { op: 'merge', entries: [entries.indexOf('The user works at Acme') + 1, entries.indexOf('The user moved from Acme to Globex') + 1], text: 'The user works at Globex', why: 'the newer entry says they moved' },
    { op: 'remove', entry: 1, why: 'never for the user memory' },
  ] })
  const replies = []
  const { rt, call, requests, stop } = await start({ kb, replies })
  t.after(stop)
  await rt.kbMemory.ready()
  const listed = rt.memoryTidyKit.entries(rt.kbMemory.files()).map(entry => entry.text)
  replies.push(reply(listed))
  assert.equal(await rt.memoryTidyRun('team'), 2)
  assert.match(JSON.stringify(requests[0]), /You tidy what Qiao, an app where a team of AI Bots works for the user, remembers about the user/)
  assert.deepEqual(kb.writes.map(write => [write.content, write.replaces, write.origin]), [
    ['The user wants replies in Chinese', ['mem_1', 'mem_2'], 'auto'],
    ['The user works at Globex', ['mem_4', 'mem_5'], 'auto'],
  ])
  assert.deepEqual(kb.memories.map(item => item.content).sort(), ['The user codes in Rust', 'The user lives in Hangzhou', 'The user wants replies in Chinese', 'The user works at Globex'])
  assert.equal((await call('state', {})).value.learning.m1, undefined, 'no card')
  // Tidied as it is now: not read again until it changes.
  assert.equal(await rt.memoryTidyRun(), 0)
})

test('a merge across the user\'s own memory and the team\'s is left out: one entry lands in one of them', async (t) => {
  const kb = await fakeKb([
    memory('mem_1', 'The user wants replies in Chinese'),
    { ...memory('mem_2', 'The user prefers answers in Chinese'), layer: 'workspace' },
    memory('mem_3', 'The user codes in Rust', 'fact'),
    memory('mem_4', 'The user writes Rust every day', 'fact'),
    memory('mem_5', 'The user lives in Hangzhou', 'fact'),
    memory('mem_6', 'The user works at Globex', 'fact'),
  ])
  const replies = []
  const { rt, stop } = await start({ kb, replies })
  t.after(stop)
  await rt.kbMemory.ready()
  const listed = rt.memoryTidyKit.entries(rt.kbMemory.files()).map(entry => entry.text)
  const at = text => listed.indexOf(text) + 1
  replies.push(JSON.stringify({ changes: [
    { op: 'merge', entries: [at('The user wants replies in Chinese'), at('The user prefers answers in Chinese')], text: 'The user wants replies in Chinese', why: 'repeats' },
    { op: 'merge', entries: [at('The user codes in Rust'), at('The user writes Rust every day')], text: 'The user codes in Rust every day', why: 'repeats' },
  ] }))
  assert.equal(await rt.memoryTidyRun('team'), 1)
  assert.deepEqual(kb.writes.map(write => write.replaces), [['mem_3', 'mem_4']])
})

test('the tidy thinks at the least level, never at the Auto plugin\'s per-turn one listed first', async (t) => {
  const kb = await fakeKb(['a', 'b', 'c', 'd', 'e', 'f'].map((letter, at) => memory(`mem_${at + 1}`, `The user likes ${letter}`)))
  const efforts = [{ id: 'reflex', name: '自动' }, { id: 'high' }, { id: 'low' }, { id: 'max' }]
  const { rt, requests, stop } = await start({ kb, replies: [JSON.stringify({ changes: [] })], efforts })
  t.after(stop)
  await rt.kbMemory.ready()
  await rt.memoryTidyRun('team')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].reasoningEffort, 'low')
})

test('a user-memory change declined on an earlier card is not made, and cards left from before are taken on the next pass', async (t) => {
  const kb = await fakeKb(['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((letter, at) => memory(`mem_${at + 1}`, `The user likes ${letter}`)))
  const answer = JSON.stringify({ changes: [{ op: 'merge', entries: [1, 2], text: 'The user likes a and b', why: 'x' }] })
  const left = { id: 'memory-old', kind: 'memory', botId: 'm1', at: 1, changes: [{ op: 'merge', items: [{ id: 'mem_5', text: 'The user likes e', type: 'preference', layer: 'personal' }, { id: 'mem_6', text: 'The user likes f', type: 'preference', layer: 'personal' }], text: 'The user likes e and f', why: 'y' }] }
  const before = (home) => {
    mkdirSync(join(home, 'memory'), { recursive: true })
    writeFileSync(join(home, 'memory', 'tidy.json'), JSON.stringify({ scopes: {}, proposals: { [left.id]: left }, declined: ['merge: The user likes a | The user likes b → The user likes a and b'] }))
  }
  const { rt, call, requests, home, stop } = await start({ kb, replies: [answer], before })
  t.after(stop)
  await rt.kbMemory.ready()
  assert.equal((await call('state', {})).value.learning.m1, undefined, 'the card left from before is not shown')
  assert.equal(await rt.memoryTidyRun('team'), 0)
  assert.match(JSON.stringify(requests[0].messages), /turned these changes down before/)
  assert.deepEqual(kb.writes.map(write => [write.content, write.replaces, write.origin]), [['The user likes e and f', ['mem_5', 'mem_6'], 'auto']])
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'memory', 'tidy.json'), 'utf8')).proposals, {})
})

test('a knowledge base that tidies itself: its proposals left there are taken as they are read, and the user memory is not read here', async (t) => {
  const seed = ['a', 'b', 'c', 'd', 'e', 'f'].map((letter, at) => memory(`mem_${at + 1}`, `The user likes ${letter}`))
  const proposals = [
    { id: 'tpr_1', kind: 'merge', layer: 'personal', subjects: [{ id: 'mem_1', content: 'The user likes a', type: 'preference' }, { id: 'mem_2', content: 'The user likes b', type: 'preference' }], content: 'The user likes a and b', type: 'preference', reason: 'repeats', created_at: '2026-11-24T08:00:00.000Z' },
    { id: 'tpr_2', kind: 'outdated', layer: 'personal', subjects: [{ id: 'mem_3', content: 'The user likes c', type: 'preference' }], content: null, type: null, reason: 'the date passed', created_at: '2026-11-24T08:00:00.000Z' },
    { id: 'tpr_3', kind: 'outdated', layer: 'personal', subjects: [{ id: 'mem_4', content: 'The user likes d', type: 'preference' }], content: null, type: null, reason: 'old', created_at: '2026-11-24T08:00:00.000Z' },
  ]
  const kb = await fakeKb(seed, { tidy: { proposals, stale: ['tpr_3'] } })
  const { rt, call, requests, stop } = await start({ kb, replies: [JSON.stringify({ changes: [] })] })
  t.after(stop)
  await rt.kbMemory.ready()
  await rt.memoryTidySyncKb(true)

  // Each is taken in the knowledge base (the one whose entries changed since answers 409 and is skipped); no card.
  assert.deepEqual(kb.answers, [['tpr_1', 'accept', { agent: 'qiao-bot' }], ['tpr_2', 'accept', { agent: 'qiao-bot' }], ['tpr_3', 'accept', { agent: 'qiao-bot' }]])
  assert.equal(kb.writes.length, 0, 'the knowledge base makes the change, not this file')
  assert.equal((await call('state', {})).value.learning.m1, undefined)

  // The user memory is not tidied here: no model call for it.
  assert.equal(await rt.memoryTidyRun('team'), 0)
  assert.equal(requests.length, 0)
})

test('a knowledge base whose tidy could not be read this time is not tidied here as if it had none', async (t) => {
  // 2026-11-25 review: one failed GET /v1/memory/tidy (offline at start, a 500) left `available` false, so the
  // old local tidy of the user memory ran and its card stayed next to the knowledge base's own.
  const seed = ['a', 'b', 'c', 'd', 'e', 'f'].map((letter, at) => memory(`mem_${at + 1}`, `The user likes ${letter}`))
  const kb = await fakeKb(seed, { tidy: { fail: true, proposals: [] } })
  const { rt, call, requests, stop } = await start({ kb, replies: [JSON.stringify({ changes: [{ op: 'merge', entries: [1, 2], text: 'The user likes a and b', why: 'repeats' }] })] })
  t.after(stop)
  await rt.kbMemory.ready()
  await rt.memoryTidySyncKb(true)
  assert.equal(await rt.memoryTidyRun('team'), 0)
  assert.equal(requests.length, 0, 'no model call for the user memory')
  assert.equal((await call('state', {})).value.learning.m1, undefined)
})

test('a knowledge base that cannot be reached gets one log line for the outage, and is read less often', async (t) => {
  // 巡检 2026-12-15: this read logged every failure, five minutes apart (503 lines in a week), where the team sync
  // and the user memory read beside it log one per outage.
  const seed = ['a', 'b'].map((letter, at) => memory(`mem_${at + 1}`, `The user likes ${letter}`))
  const tidy = { fail: true, proposals: [] }
  const kb = await fakeKb(seed, { tidy })
  const { rt, stop } = await start({ kb })
  t.after(stop)
  await rt.kbMemory.ready()
  const lines = []
  const warn = rt.warn
  rt.warn = (template, ...args) => { if (/memory tidy failed/.test(template)) lines.push(args); return warn(template, ...args) }
  await rt.memoryTidySyncKb(true)
  await rt.memoryTidySyncKb(true)
  await rt.memoryTidySyncKb(true)
  assert.equal(lines.length, 1, 'one line for the outage')
  await rt.memoryTidySyncKb()
  assert.equal(lines.length, 1, 'an unforced read waits')
  tidy.fail = false
  await rt.memoryTidySyncKb(true)
  tidy.fail = true
  await rt.memoryTidySyncKb(true)
  assert.equal(lines.length, 2, 'a new outage after a read that worked is logged again')
})

// 2026-12-08, a user's feedback: entries that said opposite things stayed for days.

const entry = (text, meta = {}) => ({ text, meta, file: {} })

test('relatedEntries picks the older entries that share telling words with what was just written', () => {
  const fresh = [entry('用户把周报改到每周一交')]
  const others = [
    entry('用户每周五写周报'),
    entry('用户喜欢简洁的幻灯片'),
    entry('用户的周报发给王经理', { about: '王经理' }),
    entry('用户用 Keynote 做幻灯片'),
    entry('用户在杭州办公'),
    entry('用户不喜欢表情符号'),
  ]
  // "用户" is in every entry and counts for nothing; "周报" picks the two.
  assert.deepEqual(relatedEntries(fresh, others).map(item => item.text), ['用户每周五写周报', '用户的周报发给王经理'])
  // An about name both carry counts on its own.
  assert.deepEqual(relatedEntries([entry('王经理下周出差', { about: '王经理' })], others).map(item => item.text), ['用户的周报发给王经理'])
  // Nothing in common: none.
  assert.deepEqual(relatedEntries([entry('用户养了一只猫')], others), [])
  // English: "the user" is how every entry starts.
  assert.deepEqual(relatedEntries([entry('The user likes a plain style')], [entry('The user approved plainer drafts')]), [])
  // At most `max`, and the text they fit in.
  assert.equal(relatedEntries(fresh, others, { max: 1 }).length, 1)
  assert.deepEqual(relatedEntries(fresh, others, { chars: 20 }).map(item => item.text), ['用户每周五写周报'])
})

test('tidyRequest says which entries were just saved', () => {
  const text = tidyRequest({ who: 'The Bot: Writer.', today: '2026-12-08', numbered: [{ text: 'a' }, { text: 'b' }], fresh: [2] })
  assert.match(text, /Entry 2 was saved just now; the others are older entries that share words with it\./)
  assert.doesNotMatch(tidyRequest({ who: 'x', today: '2026-12-08', numbered: [{ text: 'a' }] }), /saved just now/)
})

const WEEKLY = [
  '# Memory',
  '',
  '- 用户每周五写周报 [added: 2026-10-02]',
  '- 用户喜欢简洁的幻灯片 [added: 2026-10-03]',
  '- 用户用 Keynote 做幻灯片 [added: 2026-10-04]',
  '- 用户在杭州办公 [added: 2026-10-05]',
  '- 用户不喜欢表情符号 [added: 2026-10-06]',
  '- 用户把周报改到每周一交 [added: 2026-12-08]',
  '',
].join('\n')

test('right after a write, the new entry is read with the older ones that share its words, and a conflict is settled at once', async (t) => {
  const reply = JSON.stringify({ changes: [
    { op: 'merge', entries: [1, 2], text: '用户每周一交周报', why: '新的一条说改到了周一' },
  ] })
  const { rt, home, call, requests, stop } = await start({
    replies: [reply],
    before: (dir) => {
      mkdirSync(join(dir, 'memory', 'bots', 'b2'), { recursive: true })
      writeFileSync(join(dir, 'memory', 'bots', 'b2', 'MEMORY.md'), WEEKLY)
    },
  })
  t.after(stop)
  const scope = rt.memoryTidyKit.ownScope('b2')
  assert.equal(await rt.memoryConflictCheck({ keeper: rt.botOf('b2'), written: [{ scope, text: '用户把周报改到每周一交' }] }), 1)
  const asked = requests[0].messages.map(message => JSON.stringify(message.content)).join('\n')
  // Only the entry that shares its words, then the new one.
  assert.match(asked, /1\. 用户每周五写周报 \(added 2026-10-02\)\\n2\. 用户把周报改到每周一交 \(added 2026-12-08\)/)
  assert.doesNotMatch(asked, /幻灯片|杭州/)
  assert.match(asked, /Entry 2 was saved just now/)
  const after = readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8')
  assert.match(after, /- 用户每周一交周报 \[added: 2026-12-08\]/)
  assert.doesNotMatch(after, /每周五|改到每周一/)
  // It shows in the panel like a tidy, and can be taken back.
  const view = (await call('memory-view', { botId: 'b2' })).value
  assert.deepEqual(view.tidy.changes.map(change => [change.op, change.why]), [['merge', '新的一条说改到了周一']])
  assert.equal((await call('state', {})).value.memoryNews.b2.op, 'tidy')

  // A write that shares nothing telling with the rest: no model call.
  assert.equal(await rt.memoryConflictCheck({ keeper: rt.botOf('b2'), written: [{ scope, text: '用户在杭州办公' }] }), 0)
  assert.equal(requests.length, 1)
})

test('the checks of one day add to the panel\'s latest tidy rather than replace it', async (t) => {
  const { rt, call, stop } = await start({
    replies: [
      JSON.stringify({ changes: [{ op: 'merge', entries: [1, 2], text: '用户每周一交周报', why: 'a' }] }),
      JSON.stringify({ changes: [{ op: 'merge', entries: [1, 2], text: '用户喜欢简洁的幻灯片，用 Keynote 做', why: 'b' }] }),
    ],
    before: (dir) => {
      mkdirSync(join(dir, 'memory', 'bots', 'b2'), { recursive: true })
      writeFileSync(join(dir, 'memory', 'bots', 'b2', 'MEMORY.md'), WEEKLY)
    },
  })
  t.after(stop)
  const scope = rt.memoryTidyKit.ownScope('b2')
  await rt.memoryConflictCheck({ keeper: rt.botOf('b2'), written: [{ scope, text: '用户把周报改到每周一交' }] })
  await rt.memoryConflictCheck({ keeper: rt.botOf('b2'), written: [{ scope, text: '用户用 Keynote 做幻灯片' }] })
  const view = (await call('memory-view', { botId: 'b2' })).value
  assert.deepEqual(view.tidy.changes.map(change => change.why), ['a', 'b'])
})

test('a write to the user memory is checked too, even when the knowledge base tidies it itself', async (t) => {
  const kb = await fakeKb([
    memory('mem_1', '用户每周五写周报', 'project', '2026-10-02T08:00:00.000Z'),
    memory('mem_2', '用户喜欢简洁的幻灯片'),
    memory('mem_3', '用户在杭州办公', 'fact'),
    memory('mem_4', '用户把周报改到每周一交', 'project', '2026-12-08T08:00:00.000Z'),
  ], { tidy: { proposals: [] } })
  const replies = [JSON.stringify({ changes: [{ op: 'merge', entries: [1, 2], text: '用户每周一交周报', why: '新的一条说改到了周一' }] })]
  const { rt, requests, stop } = await start({ kb, replies })
  t.after(stop)
  await rt.kbMemory.ready()
  assert.equal(await rt.memoryConflictCheck({ keeper: rt.botOf('m1'), written: [{ scope: rt.memoryTidyKit.TEAM, text: '用户把周报改到每周一交' }] }), 1)
  assert.match(JSON.stringify(requests[0]), /remembers about the user/)
  assert.deepEqual(kb.writes.map(write => [write.content, write.replaces]), [['用户每周一交周报', ['mem_1', 'mem_4']]])
})

test('a constraint is never merged with an entry of another kind, while two constraints merge as one', async (t) => {
  const merge = text => JSON.stringify({ changes: [{ op: 'merge', entries: [1, 2], text, why: '同一件事' }] })
  const check = async (seed, written, reply) => {
    // Two unrelated entries, so a shared word tells (relatedEntries weighs words by how few entries hold them).
    const kb = await fakeKb([...seed, memory('mem_8', '用户在杭州办公', 'fact'), memory('mem_9', '用户每周五写周报', 'project')], { tidy: { proposals: [] } })
    const { rt, requests, stop } = await start({ kb, replies: [reply] })
    t.after(stop)
    await rt.kbMemory.ready()
    const made = await rt.memoryConflictCheck({ keeper: rt.botOf('m1'), written: [{ scope: rt.memoryTidyKit.TEAM, text: written }] })
    assert.equal(requests.length, 1, 'the check asked the model')
    return Object.assign(kb, { made })
  }
  const mixed = await check([
    memory('mem_1', '用户喜欢花生酱口味的零食'),
    memory('mem_2', '用户对花生过敏', 'constraint', '2026-12-08T08:00:00.000Z'),
  ], '用户对花生过敏', merge('用户对花生过敏'))
  assert.deepEqual(mixed.writes, [], 'a preference and a constraint are not merged')
  assert.equal(mixed.made, 0)

  const both = await check([
    memory('mem_1', '用户不能吃花生', 'constraint', '2026-10-02T08:00:00.000Z'),
    memory('mem_2', '用户对花生过敏', 'constraint', '2026-12-08T08:00:00.000Z'),
  ], '用户对花生过敏', merge('用户对花生过敏，含花生的都不能吃'))
  assert.deepEqual(both.writes.map(write => [write.content, write.type, [...write.replaces].sort()]), [['用户对花生过敏，含花生的都不能吃', 'constraint', ['mem_1', 'mem_2']]])
})

test('the periodic tidy waits for the Bot whose memory it is, not for the whole team', async (t) => {
  const own = WEEKLY.replace('- 用户把周报改到每周一交 [added: 2026-12-08]\n', '- 用户每周三开组会 [added: 2026-10-07]\n')
  const { rt, requests, stop } = await start({
    replies: [JSON.stringify({ changes: [] })],
    config: { memoryTidy: { idleMs: 0 } },
    before: (dir) => {
      for (const id of ['m1', 'b2']) {
        mkdirSync(join(dir, 'memory', 'bots', id), { recursive: true })
        writeFileSync(join(dir, 'memory', 'bots', id, 'MEMORY.md'), own)
      }
    },
  })
  t.after(stop)
  // Writer is at work; 小巧 is not.
  rt.workView = () => ({ b2: { since: Date.now(), tool: 'bash' } })
  await rt.memoryTidyRun()
  assert.equal(requests.length, 1)
  assert.match(JSON.stringify(requests[0]), /The Bot: 小巧/)
  // 小巧's was just tidied, Writer still works: nothing more.
  assert.equal(await rt.memoryTidyRun(), 0)
  assert.equal(requests.length, 1)
})

test('a change whose entries were edited while the model read them is left out, never made on another entry', async (t) => {
  const { rt, home, stop } = await start({
    before: (dir) => {
      mkdirSync(join(dir, 'memory', 'bots', 'b2'), { recursive: true })
      writeFileSync(join(dir, 'memory', 'bots', 'b2', 'MEMORY.md'), WEEKLY)
    },
  })
  t.after(stop)
  const kit = rt.memoryTidyKit
  const scope = kit.ownScope('b2')
  // While the model reads, the Bot's own remember rewrites the older entry.
  rt.botShot = async () => {
    await kit.replaceEntry({ scope, match: '用户每周五写周报', text: '用户每周五写周报，抄送王经理', meta: { added: '2026-12-08' }, actor: { id: 'b2', name: 'Writer' }, label: 'Writer' })
    return JSON.stringify({ changes: [{ op: 'merge', entries: [1, 2], text: '用户每周一交周报', why: 'x' }] })
  }
  assert.equal(await rt.memoryConflictCheck({ keeper: rt.botOf('b2'), written: [{ scope, text: '用户把周报改到每周一交' }] }), 0)
  const after = readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8')
  assert.match(after, /用户每周五写周报，抄送王经理/)
  assert.match(after, /用户把周报改到每周一交/)
})

test('a change a later one took in leaves the panel list, and taking back the later one restores what it replaced', async (t) => {
  const { rt, home, call, stop } = await start({
    replies: [
      JSON.stringify({ changes: [{ op: 'merge', entries: [1, 2], text: '用户每周一交周报', why: 'first' }] }),
      JSON.stringify({ changes: [{ op: 'merge', entries: [1, 2], text: '用户每周一交周报，交给王经理', why: 'second' }] }),
    ],
    before: (dir) => {
      mkdirSync(join(dir, 'memory', 'bots', 'b2'), { recursive: true })
      writeFileSync(join(dir, 'memory', 'bots', 'b2', 'MEMORY.md'), WEEKLY)
    },
  })
  t.after(stop)
  const kit = rt.memoryTidyKit
  const scope = kit.ownScope('b2')
  const keeper = rt.botOf('b2')
  await rt.memoryConflictCheck({ keeper, written: [{ scope, text: '用户把周报改到每周一交' }] })
  await kit.addEntry({ scope, text: '用户的周报交给王经理', meta: { added: '2026-12-08' }, actor: { id: 'b2', name: 'Writer' }, label: 'Writer' })
  assert.equal(await rt.memoryConflictCheck({ keeper, written: [{ scope, text: '用户的周报交给王经理' }] }), 1)
  const view = (await call('memory-view', { botId: 'b2' })).value
  assert.deepEqual(view.tidy.changes.map(change => change.why), ['second'])
  await call('memory-tidy-undo', { botId: 'b2', scope: 'bot:b2', change: view.tidy.changes[0].id })
  const after = readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8')
  assert.match(after, /- 用户每周一交周报 \[/)
  assert.match(after, /- 用户的周报交给王经理 \[/)
  assert.doesNotMatch(after, /用户每周一交周报，交给王经理/)
})

// kb rule-packs spec §19.4 item 12 (F12, 2026-12-11): at one customer the user memory held a month of
// 「XX 项目（跟踪表第 N 行）12-5 …」 logs beside rules that said otherwise. A project's progress is a
// project fact that holds 14 days; the tidy's model judges which entries are such logs, the host
// says the day and lets an expiry through only on an entry saved by then.
test('project progress: the rule and the day go to the model; an expiry parses, and in the user memory it keeps what holds', () => {
  assert.equal(TIDY.progressDays, 14)
  assert.equal(dayBefore('2026-12-11', 14), '2026-11-27')
  assert.equal(dayBefore('2026-03-01', 1), '2026-02-28')
  assert.equal(savedBy({ meta: { added: '2026-11-27' } }, '2026-11-27'), true)
  assert.equal(savedBy({ meta: { added: '2026-11-28' } }, '2026-11-27'), false)
  assert.equal(savedBy({ meta: {} }, '2026-11-27'), false)
  assert.match(tidyRequest({ who: 'x', today: '2026-12-11', numbered: [] }), /Project progress saved on or before 2026-11-27 has expired\./)
  for (const options of [{}, { user: true }, { group: true }, { user: true, expiryOnly: true }]) {
    const system = tidySystem(options)
    assert.match(system, /Project progress: .*holds 14 days/)
    assert.match(system, /"op": "expire"/)
    assert.match(system, /Never expire a preference, a correction, a rule for how to do the work/)
  }
  assert.doesNotMatch(tidySystem({ user: true }), /"op": "remove"/)
  assert.match(tidySystem({ user: true, expiryOnly: true }), /Another tidy settles repeats and conflicts/)
  const answer = JSON.stringify({ changes: [
    { op: 'expire', entry: 1, why: '进度过期' },
    { op: 'expire', entry: 2, text: '东湖明辉供热在跟踪表第 17 行，负责人方志远', why: '进度过期' },
    { op: 'merge', entries: [3, 4], text: 'x', why: 'y' },
  ] })
  assert.deepEqual(parseTidy(answer, 4), [
    { op: 'expire', entries: [1], why: '进度过期' },
    { op: 'expire', entries: [2], text: '东湖明辉供热在跟踪表第 17 行，负责人方志远', why: '进度过期' },
    { op: 'merge', entries: [3, 4], text: 'x', why: 'y' },
  ])
  // The user memory never only loses an entry here: an expiry with no text is left out.
  assert.deepEqual(parseTidy(answer, 4, { user: true }).map(change => [change.op, change.entries]), [['expire', [2]], ['merge', [3, 4]]])
  // A pass for expiry alone takes nothing else.
  assert.deepEqual(parseTidy(answer, 4, { user: true, expiryOnly: true }).map(change => change.op), ['expire'])
})

test('a Bot\'s own memory: expired progress goes, an entry saved since stays even when the model says otherwise', async (t) => {
  const today = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(Date.now())
  const old = dayBefore(today, 20)
  const own = [
    '# Memory',
    '',
    `- 永春元龙（跟踪表第 37 行，负责人向波）11-27 已提交安全防护方案；12-3 已发货 [added: ${old}]`,
    `- 鲤城恒劲科技（跟踪表第 27 行，负责人方志远）11-25 IP 已出；11-27 已发货 [added: ${old}]`,
    `- 东安东华纺织（跟踪表第 9 行）已并网，送电栏「已送电」 [added: ${today}]`,
    `- 用户要求跟踪表新增项目没交代的状态写「未」 [added: ${old}]`,
    `- 用户在泉州办公 [added: ${old}]`,
    `- 用户用 WPS [added: ${old}]`,
    '',
  ].join('\n')
  const answer = JSON.stringify({ changes: [
    { op: 'expire', entry: 1, why: '进度已过 14 天' },
    { op: 'expire', entry: 2, text: '鲤城恒劲科技在跟踪表第 27 行，负责人方志远', why: '进度已过 14 天' },
    { op: 'expire', entry: 3, why: '想让它过期，但它是今天存的' },
  ] })
  const { rt, home, requests, stop } = await start({
    replies: [answer],
    before: (dir) => {
      mkdirSync(join(dir, 'memory', 'bots', 'b2'), { recursive: true })
      writeFileSync(join(dir, 'memory', 'bots', 'b2', 'MEMORY.md'), own)
    },
  })
  t.after(stop)
  assert.equal(await rt.memoryTidyRun('bot:b2'), 2)
  const asked = requests[0].messages.map(message => JSON.stringify(message.content)).join('\n')
  assert.match(asked, new RegExp(`Project progress saved on or before ${dayBefore(today, 14)} has expired`))
  const after = readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8')
  assert.doesNotMatch(after, /永春元龙/)
  assert.match(after, /- 鲤城恒劲科技在跟踪表第 27 行，负责人方志远 \[/)
  assert.doesNotMatch(after, /11-25 IP 已出/)
  assert.match(after, /东安东华纺织/, 'saved since the cutoff: left as it is')
  assert.match(after, /新增项目没交代的状态写「未」/)
  // The change log keeps what went.
  assert.match(readFileSync(join(home, 'memory', 'journal.jsonl'), 'utf8'), /永春元龙/)
})

test('a knowledge base that tidies the user memory itself: entries saved before the cutoff are read here for expiry alone, and replaced, never deleted', async (t) => {
  const now = new Date().toISOString()
  const kb = await fakeKb([
    memory('mem_1', '永春元龙（跟踪表第 37 行，负责人向波）11-27 已提交安全防护方案；12-3 已发货', 'project', '2026-10-20T08:00:00.000Z'),
    memory('mem_2', '用户要求跟踪表新增项目没交代的状态写「未」', 'preference', '2026-10-20T08:00:00.000Z'),
    memory('mem_3', '东安东华纺织（跟踪表第 9 行）已并网', 'project', now),
  ], { tidy: { proposals: [] } })
  const replies = [JSON.stringify({ changes: [
    // Listed by kind: the preference (mem_2) is 1, the project (mem_1) is 2.
    { op: 'expire', entry: 2, text: '永春元龙在跟踪表第 37 行，负责人向波；进度看跟踪表', why: '进度已过 14 天' },
    { op: 'merge', entries: [1, 2], text: 'never', why: 'not in this pass' },
  ] })]
  const { rt, requests, stop } = await start({ kb, replies })
  t.after(stop)
  await rt.kbMemory.ready()
  await rt.memoryTidySyncKb(true)
  // The whole-memory tidy is the knowledge base's; this pass is its own key.
  assert.equal(await rt.memoryTidyRun('team'), 0)
  assert.equal(await rt.memoryTidyRun('team:expiry'), 1)
  const asked = JSON.stringify(requests[0])
  assert.match(asked, /you only take out project progress that has expired/)
  assert.match(asked, /永春元龙/)
  assert.doesNotMatch(asked, /东安东华纺织/, 'an entry saved since is not even read')
  assert.deepEqual(kb.writes.map(write => [write.content, write.replaces]), [['永春元龙在跟踪表第 37 行，负责人向波；进度看跟踪表', ['mem_1']]])
  // Nothing more saved before the cutoff changed: not read again.
  assert.equal(await rt.memoryTidyRun(), 0)
  assert.equal(requests.length, 1)
})

test('remember: a new entry is checked against the older ones at once, so the newer one replaces what it contradicts', async (t) => {
  const reply = JSON.stringify({ changes: [{ op: 'merge', entries: [1, 2], text: '用户每周一交周报', why: '新的一条说改到了周一' }] })
  const own = WEEKLY.replace('- 用户把周报改到每周一交 [added: 2026-12-08]\n', '')
  const { rt, home, requests, stop } = await start({
    replies: [reply],
    before: (dir) => {
      mkdirSync(join(dir, 'memory', 'bots', 'b2'), { recursive: true })
      writeFileSync(join(dir, 'memory', 'bots', 'b2', 'MEMORY.md'), own)
    },
  })
  t.after(stop)
  const remember = rt.ctx.registeredTools.get('remember')
  await remember.execute({ text: '用户把周报改到每周一交', scope: 'own' }, { agent: { id: 'b2' } })
  for (let wait = 0; wait < 50 && requests.length === 0; wait += 1) await new Promise(resolve => setTimeout(resolve, 10))
  for (let wait = 0; wait < 50 && /每周五/.test(readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8')); wait += 1) await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(requests.length, 1)
  assert.match(JSON.stringify(requests[0]), /was saved just now/)
  const after = readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8')
  assert.match(after, /- 用户每周一交周报 \[/)
  assert.doesNotMatch(after, /每周五|改到每周一/)
  // A replace names what it replaces itself: no check.
  await remember.execute({ text: '用户在苏州办公', replace: '用户在杭州办公', scope: 'own' }, { agent: { id: 'b2' } })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(requests.length, 1)
})

const CORRECTED = [
  '# Memory',
  '',
  '- The user likes plain slides [added: 2026-10-01]',
  '- 联系人从防护方案里提取（用户纠正过） [source: correction; added: 2026-10-12]',
  '- 路由器节点不要放到纵加下面 [source: correction; added: 2026-10-02]',
  '- The user uses Keynote [added: 2026-10-04]',
  '- 调试申请单挂在调试节点下 [source: correction; added: 2026-10-03]',
  '- The user writes the weekly report on Fridays [added: 2026-10-02]',
  '',
].join('\n')
const correctionReply = JSON.stringify({ changes: [
  { op: 'merge', entries: [1, 2], text: '联系人从防护方案里提取（用户纠正过）；the user likes plain slides', why: '合并' },
  { op: 'edit', entry: 3, text: '路由器节点放在别处', why: '换个说法' },
  { op: 'remove', entry: 5, why: '过时' },
] })

  test(`§20.2-16 the tidy never removes, merges or edits the user's correction `, async (t) => {
    const { rt, home, stop } = await start({
      replies: [correctionReply],
      before: (dir) => {
        mkdirSync(join(dir, 'memory', 'bots', 'b2'), { recursive: true })
        writeFileSync(join(dir, 'memory', 'bots', 'b2', 'MEMORY.md'), CORRECTED)
      },
    })
    t.after(stop)
    const made = await rt.memoryTidyRun('bot:b2')
    const after = readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8')
      assert.equal(made, 0, 'no change touches a correction, not even a merge that keeps its words')
      assert.match(after, /- 联系人从防护方案里提取（用户纠正过） \[source: correction; added: 2026-10-12\]/)
      assert.match(after, /路由器节点不要放到纵加下面/)
      assert.match(after, /调试申请单挂在调试节点下/)
  })

const TWO_CORRECTIONS = [
  '# Memory',
  '',
  '- 调试申请单放现场验收节点 [source: correction; added: 2026-11-26; about: 调试申请单]',
  '- The user likes plain slides [added: 2026-10-01]',
  '- 调试申请单放运营商是否沟通节点 [source: correction; added: 2026-12-11; about: 调试申请单]',
  '- 报价单不要加税 [source: correction; added: 2026-11-20; about: 报价单]',
  '- 报价单不要加水印 [source: correction; added: 2026-12-01; about: 报价单]',
  '- 联系人从防护方案里提取 [source: correction; added: 2026-10-12; about: 用户]',
  '- 防护方案按模板写 [source: correction; added: 2026-12-02; about: 用户]',
  '',
].join('\n')

test('§20.2-16 an older correction a newer one of its subject follows is marked once, never removed; the newer is read first', async (t) => {
  const { rt, home, stop } = await start({
    replies: [JSON.stringify({ changes: [{ op: 'remove', entry: 1, why: '用户 12-11 改了说法' }, { op: 'merge', entries: [4, 5], text: '报价单不要加水印', why: 'x' }] })],
    before: (dir) => {
      mkdirSync(join(dir, 'memory', 'bots', 'b2'), { recursive: true })
      writeFileSync(join(dir, 'memory', 'bots', 'b2', 'MEMORY.md'), TWO_CORRECTIONS)
    },
  })
  t.after(stop)
  rt.state.rulePackDefs = { lab: { id: 'lab', version: 1, habits: [], numbers: {} } }
  rt.state.prefs.rulePacks = ['lab']
  await rt.memoryTidyRun('bot:b2')
  const after = readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8')
  assert.match(after, /- 调试申请单放现场验收节点（之后有较新的说法，以较新的为准） \[source: correction; added: 2026-11-26; about: 调试申请单\]/)
  assert.match(after, /- 调试申请单放运营商是否沟通节点 \[source: correction/)
  assert.match(after, /- 报价单不要加税（之后有较新的说法，以较新的为准）/, '不要加税 / 不要加水印: only marked')
  assert.match(after, /- 报价单不要加水印 \[source: correction/)
  assert.doesNotMatch(after, /联系人从防护方案里提取（之后/, 'a common word is no subject')
  assert.doesNotMatch(after, /较新的为准）（之后/, 'once')
  // A second pass marks nothing again.
  await rt.memoryTidyRun('bot:b2')
  assert.equal(readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8').split('以较新的为准').length, 3)
})

test('§20.2-16 orderByAbout: one subject\'s entries newest first, where the first of them stood; others stay', async () => {
  const { orderByAbout, olderCorrections } = await import(pathToFileURL(join(PLUGIN, 'qiao', 'memory-tidy.js')).href)
  const e = (text, added, about, source) => ({ text, meta: { added, ...(about ? { about } : {}), ...(source ? { source } : {}) } })
  const list = [e('a', '2026-10-01'), e('old', '2026-11-26', '调试申请单'), e('b', '2026-10-02'), e('new', '2026-12-11', '调试申请单')]
  assert.deepEqual(orderByAbout(list).map(entry => entry.text), ['a', 'new', 'old', 'b'])
  assert.deepEqual(olderCorrections([e('x', '2026-11-01', '小巧', 'correction'), e('y', '2026-12-01', '小巧', 'correction')], ['小巧']), [], 'a Bot name is no subject')
})

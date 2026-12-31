// What Qiao remembers about the user, through the plugin (internal/app/plugins/qiao-bot: the
// memory scope "user" (upstream's "team") reads and writes Qiao's knowledge base
// (qiao/kb-memory.js, qiao/user-memory-edits.mjs), here a fake one on localhost.
//
//   vendor/dsh/node --test scripts/qiao-bot/kb-memory.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { filesOf, localNamesIn } from '../../internal/app/plugins/qiao-bot/qiao/kb-memory.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '秘书', model: 'deepseek/v4', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: 'Writer', role: '写作', model: 'deepseek/v4', instructions: '', createdAt: 2 },
    b5: { id: 'b5', sessionId: 'b5', name: 'Diary', role: '日记', instructions: '', createdAt: 5, private: true },
  },
  rooms: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

const memory = (id, content, type = 'preference', extra = {}) => ({ id, content, type, layer: 'personal', agent: 'qiao', pinned: false, source: 'explicit', updated_at: '2026-10-20T08:00:00.000Z', ...extra })

// The knowledge base's /v1/memory, as far as Bot mode uses it.
async function fakeKb(seed = []) {
  const memories = [...seed]
  const requests = []
  let next = 100
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const url = new URL(req.url, 'http://kb')
    const json = body === '' ? undefined : JSON.parse(body)
    requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body: json, auth: req.headers.authorization })
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(value === undefined ? '' : JSON.stringify(value))
    }
    if (req.headers.authorization !== 'Bearer kb_live_test') return send(401, { error: { code: 'unauthorized', message: 'no' } })
    if (req.method === 'GET' && url.pathname === '/v1/memory') return send(200, { memories })
    if (req.method === 'GET' && url.pathname === '/v1/memory/profile') {
      const shown = memories.filter(item => item.type === 'preference')
      return send(200, { markdown: shown.map(item => `- [${item.id}] ${item.content}`).join('\n'), memories: shown, recent_auto: [], truncated: false })
    }
    if (req.method === 'POST' && url.pathname === '/v1/memory') {
      if (/hunter2/.test(json.content)) return send(400, { error: { code: 'invalid_filter', message: 'x', details: { reason: 'sensitive_content' } } })
      if (/both layers/.test(json.content)) return send(400, { error: { code: 'invalid_filter', message: 'x', details: { field: 'replaces', reason: 'mixed_layers' } } })
      const same = memories.find(item => item.content === json.content)
      if (same !== undefined) return send(200, { memory: same, superseded: [], similar: [], deduplicated: true })
      for (const id of json.replaces ?? []) memories.splice(memories.findIndex(item => item.id === id), 1)
      const added = memory(`mem_${next += 1}`, json.content, json.type, { agent: json.agent, source: 'explicit', updated_at: '2026-10-30T08:00:00.000Z' })
      memories.push(added)
      return send(200, { memory: added, superseded: json.replaces ?? [], similar: [] })
    }
    const del = /^\/v1\/memory\/([^/]+)$/.exec(url.pathname)
    if (req.method === 'DELETE' && del) {
      memories.splice(memories.findIndex(item => item.id === del[1]), 1)
      res.writeHead(204)
      return res.end()
    }
    send(404, { error: { code: 'not_found', message: 'no route' } })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, memories, requests, close: () => new Promise(resolve => server.close(resolve)) }
}

const ownChat = [
  { event: { seq: 10, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Please remember this' }] } } },
  { event: { seq: 11, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Saved.' }] } } } },
]

// The runtime of the built bundle on a fake dsh, as test/memory.test.js starts the
// upstream source; `kb` is the fake knowledge base, or none.
async function start({ kb, replies = [], history = {}, before, team = TEAM } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-kb-memory-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(team))
  before?.(home)
  const ctx = fakeContext()
  const requests = []
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'v4' }],
      resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'off' }] } }),
      async* stream(request) {
        requests.push(request)
        yield { type: 'text-delta', index: 0, text: (await replies.shift()) ?? '' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
    sessionController: {
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId, seq: (history[sessionId] ?? ownChat).at(-1).event.seq + 1 } } }),
      selectModel: async () => {},
      page: async ({ address, beforeSeq, maxMessages }) => {
        const all = (history[address.sessionId] ?? ownChat).filter(record => beforeSeq === undefined || record.event.seq < beforeSeq)
        const records = maxMessages === undefined ? all : all.slice(-maxMessages)
        return { records, hasMore: records.length < all.length }
      },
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
  plugin.createRuntime(ctx, {
    home, github: false, diagnosticsFile: false, updateCheck: false, memoryReviewDelayMs: 0,
    ...(kb === undefined ? {} : { kbBaseUrl: `${kb.url}/`, kbApiKey: 'kb_live_test' }),
    // The rule packs' own requests (qiao/rule-pack-sync.js) are not what these tests look at.
    rulePackSync: false,
  })
  const call = async (endpoint, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  const tool = (name, args, sessionId) => ctx.registeredTools.get(name).execute(args, { agent: { id: sessionId } })
  const section = sessionId => ctx.sections.get('bot-memory').text({ agent: { id: sessionId } })
  const assemble = async (sessionId, assembly) => {
    const listener = ctx.listeners.get('system-prompt/assemble').find(item => String(item).includes('shadowSkill'))
    return listener(assembly, { agent: { id: sessionId, session: { id: sessionId }, ctx: { plugin: () => ({}) } } }, async () => structuredClone(assembly))
  }
  const stop = async () => {
    await ctx.dispose()
    await kb?.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  await call('state', {})
  return { ctx, home, call, tool, section, assemble, requests, stop }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20))
async function until(check, what) {
  for (let tries = 0; tries < 200; tries += 1) {
    if (await check()) return
    await settle()
  }
  assert.fail(`${what} did not happen within 4 s`)
}
const writes = kb => kb.requests.filter(request => request.method !== 'GET')

test('a Bot reads what Qiao remembers about the user in its section, once it has loaded', async (t) => {
  const kb = await fakeKb([memory('mem_1', 'The user wants replies in Chinese'), memory('mem_2', 'Ships the private build by Oct 31', 'project')])
  const { section, tool, stop } = await start({ kb })
  t.after(stop)
  await until(() => !/still loading/.test(section('b2')), 'the first read')
  const text = section('b2')
  assert.match(text, /## About the user \(scope "user"\), shared by every Bot and by Qiao's Agent mode\n- The user wants replies in Chinese \[added: 2026-10-20\]\nTopics: \[\[project\]\]/)
  assert.match(text, /In your own chat remember saves there unless you pass scope "own"/)
  // A request about the work at hand is not saved as a lasting preference.
  assert.match(text, /- A request about the work in front of you \(what this deck's cover shows, how long this report is, which colors this chart uses\) is for that work, not a lasting preference\. Save it as a preference only when the user says it holds beyond it/)
  assert.doesNotMatch(text, /Team memory/)
  assert.match(await tool('recall', { query: 'private build' }, 'b2'), /\[user · \[\[project\]\]\] Ships the private build by Oct 31/)
  assert.ok(kb.requests.every(request => request.auth === 'Bearer kb_live_test'))
  assert.equal(kb.requests.find(request => request.path === '/v1/memory/profile').query.agent, 'qiao-bot')
})

test('remember, replace and forget with scope "user" change the knowledge base; a private Bot only reads', async (t) => {
  const kb = await fakeKb([memory('mem_1', 'The user wants replies in Chinese')])
  const { tool, stop } = await start({ kb })
  t.after(stop)
  // In a public Bot's own chat, remember saves about the user by default.
  assert.match(await tool('remember', { text: 'The user codes in Rust', topic: 'fact' }, 'b2'), /^Saved to the user memory, as fact\. Every Bot and Qiao's Agent mode see it from their next conversation; recall finds it now\.$/)
  assert.match(await tool('remember', { text: 'The user codes in Rust', scope: '用户' }, 'b2'), /^Already in the user memory/)
  assert.match(await tool('remember', { text: 'The user wants replies in English', replace: 'in Chinese', scope: 'user' }, 'b2'), /"The user wants replies in Chinese" is now "The user wants replies in English"/)
  await assert.rejects(tool('remember', { text: 'The root password is hunter2 for staging', scope: 'user' }, 'b2'), /looks like a key/)
  // Any other refusal says which field was wrong, and why, for the diagnostics.
  await assert.rejects(tool('remember', { text: 'The user writes in both layers', replace: 'in English', scope: 'user' }, 'b2'), /The user memory answered 400 \(invalid_filter: replaces, mixed_layers\)\./)
  await assert.rejects(tool('remember', { text: 'Writes at night', scope: 'user' }, 'b5'), /A private Bot keeps what it learns in its own memory/)
  assert.match(await tool('remember', { text: 'Writes at night' }, 'b5'), /^Saved to your memory, in MEMORY\.md/)
  assert.match(await tool('forget', { entry: 'Rust', scope: 'user' }, 'b2'), /^Removed from the user memory: "The user codes in Rust"\. It is gone for good/)
  assert.deepEqual(writes(kb).map(({ method, path, query, body }) => [method, path, query.origin ?? body.origin, body?.type, body?.replaces, body?.agent]), [
    ['POST', '/v1/memory', 'auto', 'fact', undefined, 'qiao-bot'],
    ['POST', '/v1/memory', 'auto', 'fact', undefined, 'qiao-bot'],
    ['POST', '/v1/memory', 'auto', 'preference', ['mem_1'], 'qiao-bot'],
    ['POST', '/v1/memory', 'auto', 'preference', ['mem_102'], 'qiao-bot'],
    ['DELETE', '/v1/memory/mem_101', 'auto', undefined, undefined, undefined],
  ])
  assert.deepEqual(kb.memories.map(item => item.content), ['The user wants replies in English'])
  // What only a Bot's job needs takes scope "own", and stays in its files; forget looks there by default.
  assert.match(await tool('remember', { text: 'Drafts go in ~/drafts', scope: 'own' }, 'b2'), /^Saved to your memory, in MEMORY\.md/)
  assert.match(await tool('forget', { entry: 'drafts' }, 'b2'), /^Removed from your memory/)
  assert.equal(writes(kb).length, 5)
})

test('the review keeps what is about the user in the knowledge base, never deletes there, and the rest in the Bot', async (t) => {
  const kb = await fakeKb([memory('mem_1', 'The user likes busy designs')])
  const history = {
    b2: [
      { event: { seq: 20, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Too busy. I like it plain. Drafts go in ~/drafts.' }] } } },
      { event: { seq: 21, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'Here is a plainer one.' }] } } } },
    ],
  }
  const replies = [JSON.stringify({
    changes: [
      { op: 'edit', entry: 1, text: 'The user likes a plain style' },
      { op: 'add', text: 'The user approved plainer drafts', topic: 'feedback' },
      { op: 'add', text: 'Drafts go in ~/drafts', own: true },
      { op: 'remove', entry: 1 },
    ],
  })]
  const { ctx, call, requests, home, stop } = await start({ kb, replies, history })
  t.after(stop)
  ctx.emit('agent/status', { agent: { id: 'b2' }, status: 'idle' })
  await until(async () => requests.length === 1 && (await call('state', {})).value.memoryReviews === 0, 'the review')
  assert.match(requests[0].system, /"topic": "preference"\}  what is about the user, which every Bot and Qiao's Agent mode read/)
  assert.match(requests[0].system, /"own": true\}  only what this Bot's own job needs/)
  assert.match(requests[0].system, /A request about the work in front of you is not one by itself: keep it as a preference only when the user says it holds beyond that work/)
  assert.match(requests[0].system, /details of this draft, design, or answer, such as what this deck's cover shows or how long this report is,/)
  assert.match(requests[0].system, /Entries tagged user are what Qiao remembers about the user\. Never remove one/)
  const asked = requests[0].messages[0].content[0].text
  assert.match(asked, /^MEMORY\.md has 0 of 4000 characters \(own\)\.$/m)
  assert.match(asked, /Its memory now \(own: this Bot's; user: what Qiao remembers about the user\):\n\[1\] \(user\) The user likes busy designs/)
  // Each entry with the day it was saved, and today, so the newer of two is plain (2026-12-08).
  assert.match(asked, /^\[1\] \(user\) The user likes busy designs \(added \d{4}-\d{2}-\d{2}\)$/m)
  assert.match(asked, /^Today is \d{4}-\d{2}-\d{2}\.$/m)
  assert.match(requests[0].system, /Each entry shows the day it was last saved\. When two entries disagree, the later one is what holds/)
  assert.deepEqual(writes(kb).map(({ method, body }) => [method, body.content, body.type, body.replaces, body.origin]), [
    ['POST', 'The user likes a plain style', 'preference', ['mem_1'], 'auto'],
    ['POST', 'The user approved plainer drafts', 'feedback', undefined, 'auto'],
  ])
  assert.match(readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8'), /- Drafts go in ~\/drafts \[/)
})

test('what the review just wrote is checked against the older entries that share its words, and a conflict settled at once', async (t) => {
  // 2026-12-08, a user's feedback: entries that said opposite things stayed for days.
  const kb = await fakeKb([
    memory('mem_1', '用户每周五写周报', 'project'),
    memory('mem_2', '用户喜欢简洁的幻灯片'),
    memory('mem_3', '用户在杭州办公', 'fact'),
  ])
  const history = {
    b2: [
      { event: { seq: 20, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '以后周报改到每周一交' }] } } },
      { event: { seq: 21, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '好的。' }] } } } },
    ],
  }
  const replies = [
    JSON.stringify({ changes: [{ op: 'add', text: '用户把周报改到每周一交', topic: 'project' }] }),
    JSON.stringify({ changes: [{ op: 'merge', entries: [1, 2], text: '用户每周一交周报', why: '新的一条说改到了周一' }] }),
  ]
  const { ctx, call, requests, stop } = await start({ kb, replies, history })
  t.after(stop)
  ctx.emit('agent/status', { agent: { id: 'b2' }, status: 'idle' })
  await until(async () => requests.length === 2 && (await call('state', {})).value.memoryReviews === 0, 'the review and its check')
  const checked = requests[1].messages[0].content[0].text
  assert.match(checked, /1\. \[\[project\]\] 用户每周五写周报/)
  assert.match(checked, /2\. \[\[project\]\] 用户把周报改到每周一交/)
  assert.doesNotMatch(checked, /杭州/)
  await until(() => writes(kb).length === 2, 'the merge')
  const [added, merged] = writes(kb).map(({ body }) => body)
  assert.deepEqual([added.content, added.replaces], ['用户把周报改到每周一交', undefined])
  assert.equal(merged.content, '用户每周一交周报')
  assert.equal(merged.replaces.length, 2)
  assert.equal(merged.replaces[0], 'mem_1')
  assert.notEqual(merged.replaces[1], 'mem_3')
})

test('the memory panel lists the user memory by kind, and the user removes from it for good', async (t) => {
  // MEMORY.md holds what the profile holds; the rest is one topic per kind.
  const kb = await fakeKb([memory('mem_1', 'Likes tea'), memory('mem_2', 'Works in\nHangzhou', 'fact'), memory('mem_3', '  ', 'fact'), memory('mem_4', 'Ships on Fridays', 'project')])
  const { call, stop } = await start({ kb })
  t.after(stop)
  const view = (await call('memory-view', { botId: 'b2' })).value
  assert.deepEqual(view.entries.map(entry => [entry.scope, entry.topic, entry.text]), [['team', null, 'Likes tea'], ['team', 'project', 'Ships on Fridays'], ['team', 'fact', 'Works in Hangzhou']])
  const after = (await call('memory-forget', { botId: 'b2', scope: 'team', topic: 'fact', text: 'Works in Hangzhou' })).value
  assert.deepEqual(after.entries.map(entry => entry.text), ['Likes tea', 'Ships on Fridays'])
  assert.deepEqual(writes(kb).map(({ method, path, query }) => [method, path, query.origin]), [['DELETE', '/v1/memory/mem_2', 'manual']])
})

test('what the user adds in the memory panel goes to the user memory, unless it is only the Bot\'s', async (t) => {
  const kb = await fakeKb()
  const replies = [JSON.stringify({ reply: 'Done.', changes: [{ op: 'add', text: 'The user likes tea', topic: 'preference' }, { op: 'add', text: 'Drafts go in ~/drafts', own: true }] })]
  const { call, home, stop } = await start({ kb, replies })
  t.after(stop)
  const answer = (await call('memory-ask', { botId: 'b2', text: 'I like tea; keep drafts in ~/drafts' })).value
  assert.deepEqual(answer.changes.map(change => [change.scope, change.text, change.ok]), [['team', 'The user likes tea', true], ['own', 'Drafts go in ~/drafts', true]])
  assert.deepEqual(writes(kb).map(({ body }) => [body.content, body.type, body.origin]), [['The user likes tea', 'preference', 'manual']])
  assert.match(readFileSync(join(home, 'memory', 'bots', 'b2', 'MEMORY.md'), 'utf8'), /- Drafts go in ~\/drafts \[/)
})

test('in a Bot Session the knowledge base\'s own memory tools and profile are left out; elsewhere they stay', async (t) => {
  const kb = await fakeKb()
  const { assemble, stop } = await start({ kb })
  t.after(stop)
  const assembly = {
    sections: [{ name: 'bot-memory', text: 'x' }, { name: 'kb:memory-profile', text: '# 个人记忆' }],
    contexts: [],
    tools: [{ name: 'remember' }, { name: 'mcp__qiao__memory_remember' }, { name: 'mcp__qiao__search_knowledge' }],
    variables: {},
  }
  const bot = await assemble('b2', assembly)
  assert.deepEqual(bot.tools.map(tool => tool.name), ['remember', 'mcp__qiao__search_knowledge'])
  assert.deepEqual(bot.sections.map(entry => entry.name), ['bot-memory'])
  assert.deepEqual(await assemble('agent-mode-session', assembly), assembly)
  assert.equal(globalThis[Symbol.for('qiao.bot')].isBotSession('b2'), true)
  assert.equal(globalThis[Symbol.for('qiao.bot')].isBotSession('agent-mode-session'), false)
})

test('the team memory of before moves into the knowledge base once, then to the archive', async (t) => {
  const kb = await fakeKb()
  const { home, stop } = await start({
    kb,
    before: (dir) => {
      mkdirSync(join(dir, 'memory', 'team'), { recursive: true })
      writeFileSync(join(dir, 'memory', 'team', 'MEMORY.md'), '# Memory\n\n- Ship on Friday [by: Chief; added: 2026-10-01]\n- The root password is hunter2 for staging\n\n## Index\n- [[travel]]\n')
      writeFileSync(join(dir, 'memory', 'team', 'travel.md'), '# travel\n\n- Flies from Hangzhou\n')
    },
  })
  t.after(stop)
  await until(() => !existsSync(join(home, 'memory', 'team')), 'the move')
  assert.deepEqual(kb.memories.map(item => [item.content, item.type]), [['Ship on Friday', 'fact'], ['Flies from Hangzhou', 'fact']])
  const [archived] = readdirSync(join(home, 'memory', 'archive'))
  assert.match(archived, /^team-/)
  assert.match(readFileSync(join(home, 'memory', 'archive', archived, 'MEMORY.md'), 'utf8'), /hunter2/)
})

test('without the knowledge base the user memory reads empty and cannot change', async (t) => {
  const { section, tool, stop } = await start()
  t.after(stop)
  assert.match(section('b2'), /## About the user \(scope "user"\)[^\n]*\n\(nothing saved yet\)/)
  assert.match(section('b2'), /You read it; it cannot change now\./)
  await assert.rejects(tool('remember', { text: 'Likes tea', scope: 'user' }, 'b2'), /not connected now/)
})

// A team with a Chinese-named Bot and a group chat, for what names one of them.
const LOCAL_TEAM = {
  ...TEAM,
  bots: { ...TEAM.bots, b3: { id: 'b3', sessionId: 'b3', name: '小林', role: '周报', model: 'deepseek/v4', instructions: '', createdAt: 3 } },
  rooms: { r1: { id: 'r1', name: '周报群', members: ['m1', 'b3'], mode: 'admin', admin: 'm1', named: true, sessions: {}, log: [], seq: 0, seen: {} } },
}

test('names of Bots and group chats match as written: whole words in Latin, anywhere in Chinese', () => {
  assert.deepEqual(localNamesIn('让小林每周五写周报', ['小林', 'Writer']), ['小林'])
  assert.deepEqual(localNamesIn('Ask writer for drafts; ＷＲＩＴＥＲ too', ['Writer']), ['Writer'])
  assert.deepEqual(localNamesIn('Files the annual report', ['Ann']), [])
  assert.deepEqual(localNamesIn('Ann已经在做Ann的事', ['Ann']), ['Ann'])
  assert.deepEqual(localNamesIn('小巧帮我安排', ['X', '']), [])
})

// kb rule-packs spec §19.4 (2026-12-11): at 远山 a group named 「自动化」 turned down entries that only
// held the word (the review's "left out a change", diagnostics.jsonl). A group's name counts only where
// the text points at the group; the two entries that really speak of the group stay out.
test('a group named with a plain word counts only where the entry points at the group', () => {
  const groups = ['自动化']
  const plainWord = [
    '用户要求每天下午 17:00 自动把 D:\\PLC\\...\\项目进度\\2026 下最新一期流程跟踪表上传到知识库「自动化流程」，并生成第二天的待办事项表（放桌面）。已建定时任务「同步最新项目进度表并生成次日待办清单」。远山平台只读，不许改节点值。',
    '用户 12 月 8 日和 12 月 22 日要去医院，各请一天事假（08:00–17:30，事由「去医院」，部门技术部-自动化部），已让 Bot 提两张请假单。',
    '贵州毕节四可（跟踪表第 41 行）11-27：图审「已过」、运营商「无线」，安全防护方案、异动、现场佐证、安全评估加固一律写「无该流程」，运营商申请写「未申请」，备注「11.27 等待发货，等胡运高对接自动化人员收集调试资料」。',
    '三明将乐善能绿镛（跟踪表第 34 行）是 11-20 新下单的项目，配置自动化通信柜 2200*600*800、通讯规约「均有」；12-3 已发货（备注「12.3 已发货」），平台那边先不管。',
    '售后事件改为单独建一张「自动化项目售后单」来记（放桌面 待办事项\\年\\月\\ 下），负责人没定就写「待定」并注明报的日期；不再挂在待办清单里，之前待办清单上的售后事件也要一并挪进售后单（12-7 定）。',
  ]
  for (const text of plainWord) assert.deepEqual(localNamesIn(text, [], groups), [], text)
  const theGroup = [
    '东湖明辉供热（跟踪表第 17 行，负责人方志远）12-8 定下 12.9（周三）去调试，已在「自动化」群艾特方志远请他配合、把结果发群里',
    '东安东华纺织（跟踪表第 9 行，负责人沈启明）：12-9 改报预计 12.11（周五）并网，已在小Qiao「自动化」群提醒小沈提前确认现场和主站',
    '有事先 @自动化 说一声',
    '进度发到群聊「自动化」',
    '「自动化」',
  ]
  for (const text of theGroup) assert.deepEqual(localNamesIn(text, [], groups), ['自动化'], text)
  // A name that says group itself counts anywhere; a Bot's name as before.
  assert.deepEqual(localNamesIn('Weekly reports are discussed in 周报群', [], ['周报群']), ['周报群'])
  assert.deepEqual(localNamesIn('让小林每周五写周报', ['小林'], ['自动化']), ['小林'])
})

test('what names a Bot or a group chat of this computer stays in the Bot\'s own memory, never the user memory', async (t) => {
  const kb = await fakeKb([memory('mem_1', 'The user wants replies in Chinese')])
  const { tool, section, home, stop } = await start({ kb, team: LOCAL_TEAM })
  t.after(stop)
  await until(() => !/still loading/.test(section('m1')), 'the first read')
  assert.match(section('m1'), /- Never save to what Qiao remembers about the user what names a Bot or a group chat, such as who is on the team/)
  for (const id of ['m1', 'b5']) assert.doesNotMatch(section(id), /other computers|list_devices/)
  // remember without scope, in the Main Bot's own chat: a Bot's name, then a group's.
  const saved = await tool('remember', { text: '小林负责每周五的周报', topic: 'project' }, 'm1')
  assert.match(saved, /^Saved to your memory, in MEMORY\.md .*It names "小林", which is on this computer only, so it went to your own memory instead of the user memory.* It shows in your memory from your next conversation; recall finds it now\.$/)
  assert.match(await tool('remember', { text: 'Weekly reports are discussed in 周报群', scope: 'user' }, 'm1'), /It names "周报群"/)
  // The team's first Main Bot is on each of the user's computers, so naming it is fine.
  assert.match(await tool('remember', { text: '用户习惯先让小巧列计划', topic: 'preference' }, 'b2'), /^Saved to the user memory, as preference\./)
  await assert.rejects(tool('remember', { text: 'The user wants Writer to reply in English', replace: 'in Chinese' }, 'b2'), /The new text names "Writer", which is on this computer only\..*Save it with scope "own"/)
  assert.deepEqual(writes(kb).map(({ body }) => body.content), ['用户习惯先让小巧列计划'])
  const own = readFileSync(join(home, 'memory', 'bots', 'm1', 'MEMORY.md'), 'utf8')
  assert.match(own, /- 小林负责每周五的周报 \[/)
  assert.match(own, /- Weekly reports are discussed in 周报群 \[/)
  assert.doesNotMatch(own, /by: /)
})

test('the review and the memory panel keep what names a Bot in the memory they keep the rest in', async (t) => {
  const kb = await fakeKb()
  const replies = [
    JSON.stringify({ changes: [{ op: 'add', text: 'The user likes short replies', topic: 'preference' }, { op: 'add', text: '小林 writes the Friday report', topic: 'project' }] }),
    JSON.stringify({ reply: 'Done.', changes: [{ op: 'add', text: 'Writer drafts the newsletter', topic: 'project' }] }),
  ]
  const { ctx, call, requests, home, stop } = await start({ kb, replies, team: LOCAL_TEAM })
  t.after(stop)
  ctx.emit('agent/status', { agent: { id: 'm1' }, status: 'idle' })
  await until(async () => requests.length === 1 && (await call('state', {})).value.memoryReviews === 0, 'the review')
  assert.match(requests[0].system, /and whatever names a Bot or a group chat, such as who is on the team or who does which job; add "topic"/)
  assert.deepEqual(writes(kb).map(({ body }) => body.content), ['The user likes short replies'])
  assert.match(readFileSync(join(home, 'memory', 'bots', 'm1', 'project.md'), 'utf8'), /- 小林 writes the Friday report \[/)
  const answer = (await call('memory-ask', { botId: 'm1', text: 'Writer does the newsletter' })).value
  assert.match(requests[1].system, /a new entry only this Bot's own job needs, or one that names a Bot or a group chat, which live on this computer only/)
  assert.deepEqual(answer.changes.map(change => [change.scope, change.text, change.ok]), [['own', 'Writer drafts the newsletter', true]])
  assert.equal(writes(kb).length, 1)
})

test('the team memory of before keeps what names a Bot in the first Main Bot\'s own memory', async (t) => {
  const kb = await fakeKb()
  const { home, stop } = await start({
    kb,
    team: LOCAL_TEAM,
    before: (dir) => {
      mkdirSync(join(dir, 'memory', 'team'), { recursive: true })
      writeFileSync(join(dir, 'memory', 'team', 'MEMORY.md'), '# Memory\n\n- Ship on Friday\n- 小林负责周报 [by: 小巧; added: 2026-10-01]\n')
    },
  })
  t.after(stop)
  await until(() => !existsSync(join(home, 'memory', 'team')), 'the move')
  assert.deepEqual(kb.memories.map(item => item.content), ['Ship on Friday'])
  assert.match(readFileSync(join(home, 'memory', 'bots', 'm1', 'MEMORY.md'), 'utf8'), /- 小林负责周报 \[source: team memory; added: /)
})

test('a constraint from the profile is marked in MEMORY.md, and one left out of it gets its own topic', () => {
  const allergy = memory('mem_c1', '用户对花生过敏', 'constraint', { updated_at: '2023-01-01T08:00:00.000Z' })
  const halal = memory('mem_c2', '用户不吃猪肉', 'constraint')
  const pref = memory('mem_p1', '回答用中文')
  const [main, ...topics] = filesOf([allergy, halal, pref], [allergy, pref])
  assert.match(main.content, /- 用户对花生过敏 \[added: 2023-01-01; type: constraint\]/)
  assert.match(main.content, /- 回答用中文 \[added: 2026-10-20\]/)
  assert.equal(main.entries[0].memory.id, 'mem_c1')
  assert.deepEqual(topics.map(file => file.topic), ['constraint'])
  assert.match(topics[0].content, /用户不吃猪肉 \[added: 2026-10-20; type: constraint\]/)
})

test('the review and the remember tool name constraint as a kind of what Qiao remembers about the user', () => {
  const source = pluginSource()
  assert.match(source, /a constraint about the user that always holds, said even in passing: an allergy/)
  assert.match(source, /topic is its kind: constraint \(an allergy/)
  assert.match(source, /its kind: constraint, preference, feedback, project, or fact/)
})

test('§19.8 follow-up: 「在『自动化』里」「发到自动化」 point at the group; 「在自动化方面」「发到自动化部」 do not', () => {
  const at = text => localNamesIn(text, [], ['自动化'])
  assert.deepEqual(at('日报要在『自动化』里发'), ['自动化'])
  assert.deepEqual(at('日报在自动化中同步一份'), ['自动化'])
  assert.deepEqual(at('每天的进度发到自动化'), ['自动化'])
  assert.deepEqual(at('每天的进度发到「自动化」，再抄送王总'), ['自动化'])
  assert.deepEqual(at('用户在自动化方面经验多'), [])
  assert.deepEqual(at('报价单发到自动化部的邮箱'), [])
  assert.deepEqual(at('自动化通信柜的图纸在 D 盘'), [])
})

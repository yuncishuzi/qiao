// A Bot's skills, seen and changed by the user (qiao/skills-view.js, spec 2026-11-27-qiao-bot-skills-view-design.md):
// learnedSkills in the live view, the general skills, and skill-create / skill-attach / skill-delete.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/skills-view.test.mjs
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../../internal/app/plugins/qiao-bot/index.js'
import { skillProblem, versionOf } from '../../internal/app/plugins/qiao-bot/src/host/learning.js'
import { SKILL_CATALOG } from '../../internal/app/plugins/qiao-bot/qiao/skills-view.js'
import { fakeContext } from './fake-ctx.js'

const skill = (name, extra = {}) => ({ name, kind: 'skill', description: `Use for ${name}.`, content: `Do ${name}.`, createdBy: null, createdAt: 1, updatedAt: 1, ...extra })

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '帮你安排', model: 'deepseek/v4', instructions: '', capabilities: [], createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: '小周', role: '周报', model: 'deepseek/v4', instructions: '', capabilities: ['weekly-report', 'brand-style', 'office-pack'], createdAt: 2 },
    b3: { id: 'b3', sessionId: 'b3', name: '小林', role: '报销', model: 'deepseek/v4', instructions: '', capabilities: ['weekly-report', 'invoice-check'], createdAt: 3 },
  },
  rooms: {},
  capabilities: {
    items: {
      'weekly-report': skill('weekly-report', { createdBy: 'b2' }),
      'invoice-check': skill('invoice-check', { createdBy: 'b3' }),
      'brand-style': skill('brand-style'),
      'contract-review': skill('contract-review'),
      'ppt-outline': skill('ppt-outline'),
      'office-pack': { name: 'office-pack', kind: 'pack', description: 'Office', items: ['ppt-outline', 'fs'], createdBy: null, createdAt: 1, updatedAt: 1 },
      fs: { name: 'fs', kind: 'mcp', description: 'Files', transport: 'streamable-http', url: 'https://example.com/mcp', headers: {}, approved: true, scope: 'bots', createdBy: null, createdAt: 1, updatedAt: 1 },
    },
  },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

const LEARNED = {
  learned: { b2: ['weekly-report'], b3: ['invoice-check'] },
  written: { b2: { 'weekly-report': versionOf(skill('weekly-report')) } },
}

const ownChat = [
  { event: { seq: 10, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Please write the weekly report' }] } } },
  { event: { seq: 11, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'The report is sent.' }] } } } },
]

function start({ replies = [], seed = TEAM, learningSeed = LEARNED } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-skills-view-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(seed))
  mkdirSync(join(home, 'learning'), { recursive: true })
  writeFileSync(join(home, 'learning', 'state.json'), JSON.stringify(learningSeed))
  const ctx = fakeContext()
  const requests = []
  const history = { b2: [...ownChat], b3: [...ownChat] }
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
      resolveAgent: async sessionId => ({
        agent: { id: sessionId, session: { id: sessionId, seq: 12, requestHeader: () => ({ config: { provider: 'deepseek', model: 'v4' } }) } },
      }),
      selectModel: async () => {},
      page: async ({ address }) => ({ records: history[address.sessionId] ?? ownChat, hasMore: false }),
    },
    sessions: { messageProjections: [] },
    workspaceRegistry: { archiveSession: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = options => {
    route = options
    return register(options)
  }
  const rt = createRuntime(ctx, { home, memoryReviewDelayMs: 60_000, learningTimes: { minTurnMs: 0, idleMs: 0, intervalMs: 0, tickMs: 100_000 } })
  const call = async (endpoint, payload = {}) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  const learningPath = join(home, 'learning', 'state.json')
  const learningState = () => existsSync(learningPath) ? JSON.parse(readFileSync(learningPath, 'utf8')) : {}
  const teamState = () => JSON.parse(readFileSync(join(home, 'state.json'), 'utf8'))
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { ctx, call, rt, requests, learningState, teamState, stop }
}

async function started(t, options) {
  const runtime = start(options)
  t.after(() => runtime.stop())
  await runtime.call('state')
  return runtime
}

test('the live view lists each Bot\'s learned skills, only those still in the library and attached', async t => {
  const seed = structuredClone(TEAM)
  seed.bots.b3.capabilities = []
  const runtime = await started(t, { seed, learningSeed: { learned: { b2: ['weekly-report', 'gone-skill'], b3: ['invoice-check'] } } })
  const state = (await runtime.call('state')).value
  assert.deepEqual(state.learnedSkills, { b2: ['weekly-report'] })
  assert.equal(state.capabilities.find(item => item.name === 'weekly-report').content, 'Do weekly-report.')
})

test('skill-attach gives a skill to the one Bot named and takes away only what was given to it', async t => {
  const runtime = await started(t)
  const added = await runtime.call('skill-attach', { botId: 'b3', name: 'contract-review', attached: true })
  assert.equal(added.ok, true, added.error?.message)
  assert.deepEqual(runtime.teamState().bots.b3.capabilities, ['weekly-report', 'invoice-check', 'contract-review'])
  assert.deepEqual(runtime.teamState().bots.b2.capabilities, ['weekly-report', 'brand-style', 'office-pack'])

  const removed = await runtime.call('skill-attach', { botId: 'b2', name: 'brand-style', attached: false })
  assert.equal(removed.ok, true, removed.error?.message)
  assert.deepEqual(runtime.teamState().bots.b2.capabilities, ['weekly-report', 'office-pack'])
  assert.ok(runtime.teamState().capabilities.items['brand-style'], 'the skill stays in the library')

  // b3 was given b2's learned skill: for b3 it can be taken away; for b2, which learned it, it cannot.
  assert.equal((await runtime.call('skill-attach', { botId: 'b3', name: 'weekly-report', attached: false })).ok, true)
  assert.deepEqual(runtime.teamState().bots.b3.capabilities, ['invoice-check', 'contract-review'])
  const learned = await runtime.call('skill-attach', { botId: 'b2', name: 'weekly-report', attached: false })
  assert.equal(learned.ok, false)
  assert.match(learned.error.message, /learned weekly-report; delete/)
  // A skill from a pack stays with the pack; an MCP server is no skill.
  const packed = await runtime.call('skill-attach', { botId: 'b2', name: 'ppt-outline', attached: false })
  assert.match(packed.error.message, /through a pack/)
  assert.match((await runtime.call('skill-attach', { botId: 'b2', name: 'fs', attached: true })).error.message, /No skill named fs/)
  assert.match((await runtime.call('skill-attach', { botId: 'nobody', name: 'brand-style', attached: true })).error.message, /Unknown Bot/)
  assert.deepEqual(runtime.teamState().bots.b2.capabilities, ['weekly-report', 'office-pack'])
})

test('skill-create writes a new skill the user owns and refuses a name in use', async t => {
  const runtime = await started(t)
  const made = await runtime.call('skill-create', { name: 'trip-approval', description: '  出差审批  ', content: '在钉钉里提交出差审批' })
  assert.equal(made.ok, true, made.error?.message)
  const item = runtime.teamState().capabilities.items['trip-approval']
  assert.equal(item.kind, 'skill')
  assert.equal(item.createdBy, null)
  assert.equal(item.description, '出差审批')
  for (const bot of Object.values(runtime.teamState().bots)) assert.equal(bot.capabilities.includes('trip-approval'), false)

  const taken = await runtime.call('skill-create', { name: 'brand-style', description: 'x', content: 'y' })
  assert.equal(taken.ok, false)
  assert.match(taken.error.message, /exists already/)
  assert.equal(runtime.teamState().capabilities.items['brand-style'].content, 'Do brand-style.')
  assert.match((await runtime.call('skill-create', { name: 'fs', description: 'x', content: 'y' })).error.message, /exists already/)
  assert.match((await runtime.call('skill-create', { name: 'Bad Name', description: 'x', content: 'y' })).error.message, /lowercase/)
  assert.match((await runtime.call('skill-create', { name: 'empty', description: 'x', content: '  ' })).error.message, /content/)
  assert.match((await runtime.call('skill-create', { name: 'empty', description: '', content: 'y' })).error.message, /description/)
})

test('deleting a learned skill removes it everywhere, declines it for the Bot that learned it, and learning does not write it back', async t => {
  const create = JSON.stringify({ action: 'create', name: 'weekly-report', description: 'Use for weekly reports.', content: 'Write it.', why: 'It came up again.' })
  const runtime = await started(t, {
    replies: [create],
    learningSeed: {
      ...LEARNED,
      proposals: { p1: { id: 'p1', kind: 'skill', action: 'update', botId: 'b2', at: 1, name: 'weekly-report', description: 'd', content: 'c', why: '' }, p2: { id: 'p2', kind: 'skill', action: 'create', botId: 'b3', at: 1, name: 'bid-checklist', description: 'd', content: 'c', why: '' } },
    },
  })
  const deleted = await runtime.call('skill-delete', { name: 'weekly-report' })
  assert.equal(deleted.ok, true, deleted.error?.message)
  assert.deepEqual(deleted.value.declined, ['b2'])
  const team = runtime.teamState()
  assert.equal(team.capabilities.items['weekly-report'], undefined)
  assert.deepEqual(team.bots.b2.capabilities, ['brand-style', 'office-pack'])
  assert.deepEqual(team.bots.b3.capabilities, ['invoice-check'])
  assert.ok(team.capabilities.items['invoice-check'] && team.capabilities.items['brand-style'], 'other skills stay')

  const store = runtime.learningState()
  assert.deepEqual(store.learned.b2, [])
  assert.deepEqual(store.learned.b3, ['invoice-check'])
  assert.deepEqual(store.removed, { b2: ['weekly-report'] })
  const declined = store.declined.at(-1)
  assert.equal(declined.name, 'weekly-report')
  assert.equal(declined.botId, 'b2')
  assert.equal(declined.deleted, true)
  // The card for it is gone (approving it would write it back); another Bot's card stays.
  assert.deepEqual(Object.keys(store.proposals), ['p2'])

  // The next pass of b2 proposes the same skill again: refused, nothing is written or shown.
  const { agent } = await runtime.ctx.sessionController.resolveAgent('b2')
  runtime.ctx.emit('agent/status', { agent, status: 'running' })
  runtime.ctx.emit('agent/status', { agent, status: 'idle' })
  await runtime.rt.learningRun()
  assert.equal(runtime.requests.length, 1)
  assert.match(runtime.requests[0].messages[0].content[0].text, /Proposals the user declined[\s\S]*- weekly-report: Use for weekly-report\./)
  assert.equal(runtime.teamState().capabilities.items['weekly-report'], undefined)
  assert.deepEqual(Object.keys(runtime.learningState().proposals), ['p2'])
})

test('deleting a skill nobody learned declines nothing', async t => {
  const runtime = await started(t)
  const deleted = await runtime.call('skill-delete', { name: 'brand-style' })
  assert.equal(deleted.ok, true)
  assert.deepEqual(deleted.value.declined, [])
  assert.deepEqual(runtime.learningState().removed ?? {}, {})
  assert.equal((await runtime.call('skill-delete', { name: 'fs' })).ok, false, 'an MCP server is not deleted here')
  assert.ok(runtime.teamState().capabilities.items.fs)
})

test('concurrent skill-create requests do not overwrite each other', async t => {
  const runtime = await started(t)
  const create = content => runtime.call('skill-create', { name: 'new-skill', description: 'A new skill', content })
  const [first, second] = await Promise.all([create('First version'), create('Second version')])
  assert.equal(first.ok, true)
  assert.equal(second.ok, false)
  assert.equal(runtime.teamState().capabilities.items['new-skill'].content, 'First version')
})

test('remote devices cannot undo a skill update', async t => {
  const current = TEAM.capabilities.items['weekly-report']
  const before = { description: current.description, content: 'Old weekly report instructions' }
  const after = { description: current.description, content: current.content }
  const update = { id: 'update-1', kind: 'skill-update', botId: 'b2', name: current.name, before, after, at: 2 }
  const runtime = await started(t, { learningSeed: { ...LEARNED, updates: { b2: { [current.name]: update } } } })
  const remote = globalThis[Symbol.for('qiao.bot.remote')].api
  const payload = { id: update.id, approve: false }
  const result = await remote('learning-answer', payload, undefined, { device: 'phone' })
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, 'bot/remote-not-allowed')
  assert.equal(runtime.teamState().capabilities.items[current.name].content, after.content)
  assert.equal((await runtime.call('learning-answer', payload)).ok, true)
  assert.equal(runtime.teamState().capabilities.items[current.name].content, before.content)
})

test('skillProblem refuses a new skill under a name the user deleted from this Bot', () => {
  const proposal = { action: 'create', name: 'weekly-report', description: 'd', content: 'c', why: 'w' }
  assert.equal(skillProblem(proposal, { skills: {}, learned: [], removed: ['weekly-report'] }), 'the user deleted weekly-report')
  assert.equal(skillProblem(proposal, { skills: {}, learned: [], removed: ['other'] }), undefined)
  assert.equal(skillProblem(proposal, { skills: {}, learned: [] }), undefined)
})

test('a host that only reads the team refuses the changes but still lists the general skills', async t => {
  const runtime = await started(t)
  globalThis[SKILL_CATALOG] = { general: async () => ({ personal: [{ name: 'skill-creator', description: 'x' }], team: [], builtin: [] }) }
  t.after(() => { delete globalThis[SKILL_CATALOG] })
  runtime.rt.readOnly = () => 'Another dsh holds this team'
  for (const [endpoint, payload] of [
    ['skill-create', { name: 'new-one', description: 'x', content: 'y' }],
    ['skill-attach', { botId: 'b3', name: 'brand-style', attached: true }],
    ['skill-delete', { name: 'weekly-report' }],
  ]) {
    const answer = await runtime.call(endpoint, payload)
    assert.equal(answer.ok, false, endpoint)
    assert.equal(answer.error.code, 'bot/read-only', endpoint)
    await assert.rejects(runtime.rt.qiaoSkillsEndpoint(endpoint, payload), /Another dsh/, endpoint)
  }
  const general = await runtime.call('skills-general')
  assert.equal(general.ok, true)
  assert.deepEqual(general.value.personal.map(entry => entry.name), ['skill-creator'])
  assert.ok(runtime.teamState().capabilities.items['weekly-report'])
  assert.equal(runtime.teamState().bots.b3.capabilities.includes('brand-style'), false)
})

test('skills-general preserves general skills with names also in the library, and nothing when the catalog is missing', async t => {
  const runtime = await started(t)
  delete globalThis[SKILL_CATALOG]
  assert.deepEqual((await runtime.call('skills-general')).value, { personal: [], team: [], builtin: [], available: false })
  globalThis[SKILL_CATALOG] = {
    general: async () => ({
      personal: [{ name: 'systematic-debugging', description: '先找原因' }, { name: 'weekly-report', description: 'personal copy' }],
      team: [{ name: 'expense-policy', description: '报销标准' }],
      builtin: [{ name: 'office', description: 'Word' }, { name: 7 }],
    }),
  }
  t.after(() => { delete globalThis[SKILL_CATALOG] })
  const value = (await runtime.call('skills-general')).value
  assert.deepEqual(value.personal, [{ name: 'systematic-debugging', description: '先找原因' }, { name: 'weekly-report', description: 'personal copy' }])
  assert.deepEqual(value.team, [{ name: 'expense-policy', description: '报销标准' }])
  assert.deepEqual(value.builtin, [{ name: 'office', description: 'Word' }])
  assert.equal(value.available, true)
  globalThis[SKILL_CATALOG] = { general: async () => { throw new Error('no preset') } }
  assert.equal((await runtime.call('skills-general')).value.available, false)
})

// ── §20.3 H6：主 Bot 的技能成员加载得到；Bot 自己建的技能目录对它可写 ──────────────

const { install: installSkillsView, sharedFromMain, skillDirsOf, SKILL_AUTHORS_FILE } = await import('../../internal/app/plugins/qiao-bot/qiao/skills-view.js')

/** skills-view alone on a fake runtime: the hooks it adds, and what they did. */
function skillsHost({ bots, library, readOnly } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-skill-host-'))
  const dshHome = join(home, 'dsh')
  mkdirSync(join(dshHome, 'skills'), { recursive: true })
  const registered = []
  const policy = { registerWritableRoot: (session, dir) => { registered.push({ session: session.id, dir }); return () => {} } }
  const ctx = fakeContext({ services: { sandboxPolicy: policy } })
  const attached = []
  const ensured = []
  const state = { bots, capabilities: { items: library } }
  const rt = {
    ctx,
    state,
    home,
    dshHome,
    own: (map, key) => (Object.hasOwn(map ?? {}, key) ? map[key] : undefined),
    readOnly: () => readOnly,
    warn: () => {},
    isBotSession: sid => Object.hasOwn(bots, sid),
    selfOf: sid => sid,
    botOf: id => bots[id],
    isMain: id => id === 'm1',
    capabilityEndpoint: async (endpoint, body) => {
      assert.equal(endpoint, 'bot-capability')
      attached.push(body)
      bots[body.botId].capabilities = [...(bots[body.botId].capabilities ?? []), body.name]
      return bots[body.botId].capabilities
    },
    ensureCapabilities: async sid => { ensured.push(sid) },
  }
  rt.load = async () => {}
  rt.learnedBotsOf = () => []
  installSkillsView(rt)
  const [share, folders] = ctx.listeners.get('tools/pre-execute')
  const [after] = ctx.listeners.get('tools/post-execute')
  const next = () => ({ kind: 'allow' })
  const call = async (sid, name, args, callId = 'c1', make, result = {}) => {
    const exec = { name, arguments: args, callId, agent: { id: sid, session: { id: sid } } }
    await share(exec, next)
    await folders(exec, next)
    make?.()
    await after(exec, result, () => ({ kind: 'accept' }))
  }
  const authors = () => JSON.parse(readFileSync(join(home, SKILL_AUTHORS_FILE), 'utf8'))
  return { home, dshHome, registered, attached, ensured, call, authors, rt, stop: () => rmSync(home, { recursive: true, force: true }) }
}

test('H6: skillDirsOf takes the skill folder a written path falls in, only under the skills folder', () => {
  const root = '/h/skills'
  assert.deepEqual(skillDirsOf(['/h/skills/a/SKILL.md', '/h/skills/a/ref/x.md', '/h/skills/b/SKILL.md'], root), ['/h/skills/a', '/h/skills/b'])
  assert.deepEqual(skillDirsOf(['/h/skills', '/h/other/SKILL.md', '/h/skills/../x/SKILL.md'], root), [])
  assert.deepEqual(skillDirsOf(['C:\\Users\\u\\dsh\\skills\\Quote\\SKILL.md'], 'c:/users/u/dsh/skills'), ['c:/users/u/dsh/skills/quote'])
})

test('H6: sharedFromMain only for a library skill a Main Bot has and the Bot lacks', () => {
  const library = { a: skill('a'), m: { name: 'm', kind: 'mcp' }, p: { name: 'p', kind: 'pack', items: ['b'] }, b: skill('b') }
  const bots = [{ id: 'm1', capabilities: ['a', 'm', 'p'] }, { id: 'b2', capabilities: [] }, { id: 'b3', capabilities: ['c'] }]
  const isMain = id => id === 'm1'
  assert.equal(sharedFromMain({ name: 'a', bot: bots[1], bots, library, isMain }), true)
  assert.equal(sharedFromMain({ name: 'b', bot: bots[1], bots, library, isMain }), true, 'through the Main Bot\'s pack')
  assert.equal(sharedFromMain({ name: 'm', bot: bots[1], bots, library, isMain }), false, 'an MCP server is never shared')
  assert.equal(sharedFromMain({ name: 'c', bot: bots[1], bots, library: { ...library, c: skill('c') }, isMain }), false, 'only a Main Bot\'s')
  assert.equal(sharedFromMain({ name: 'a', bot: { id: 'b4', capabilities: ['a'] }, bots, library, isMain }), false, 'has it already')
  assert.equal(sharedFromMain({ name: 'zz', bot: bots[1], bots, library, isMain }), false)
})

test('H6: a member\'s skill call for the Main Bot\'s skill attaches and mounts it before it runs; not on a read-only host', async t => {
  const bots = () => ({ m1: { id: 'm1', name: '小巧', capabilities: ['board-submit'] }, b2: { id: 'b2', name: '青禾', capabilities: ['cell-edit'] } })
  const library = { 'board-submit': skill('board-submit'), 'cell-edit': skill('cell-edit') }
  const host = skillsHost({ bots: bots(), library })
  t.after(host.stop)
  await host.call('b2', 'skill', { name: 'board-submit' })
  assert.deepEqual(host.attached, [{ botId: 'b2', name: 'board-submit', attached: true }])
  assert.deepEqual(host.ensured, ['b2'])
  await host.call('b2', 'skill', { name: 'board-submit' }, 'c2')
  assert.equal(host.attached.length, 1, 'once')
  await host.call('b2', 'skill', { name: 'nope' }, 'c3')
  await host.call('m1', 'skill', { name: 'cell-edit' }, 'c4')
  assert.equal(host.attached.length, 1, 'unknown names and a member\'s skills are left alone')

  const reader = skillsHost({ bots: bots(), library, readOnly: 'read only' })
  t.after(reader.stop)
  await reader.call('b2', 'skill', { name: 'board-submit' })
  assert.deepEqual(reader.attached, [])
})

test('H6: the skill folder a Bot made is writable for it on its later file-tool calls, not for another Bot', async t => {
  const bots = { m1: { id: 'm1', name: '小巧', capabilities: [] }, b2: { id: 'b2', name: '杨工', capabilities: [] }, b3: { id: 'b3', name: '砚秋', capabilities: [] } }
  const host = skillsHost({ bots, library: {} })
  t.after(host.stop)
  const dir = join(host.dshHome, 'skills', 'storage-quote')
  const file = join(dir, 'SKILL.md')
  // Making it: nothing opened (the sandbox asks as before); the folder appears during the call.
  await host.call('b2', 'write', { file_path: file, content: '---' }, 'w1', () => { mkdirSync(dir, { recursive: true }); writeFileSync(file, '---') })
  assert.deepEqual(host.registered, [])
  assert.equal(host.authors()[dir].botId, 'b2')
  // Editing it later: that folder is a writable root of the Session.
  await host.call('b2', 'edit', { file_path: file, old_string: 'a', new_string: 'b' }, 'e1')
  assert.deepEqual(host.registered, [{ session: 'b2', dir }])
  // Another Bot, a path outside the skills folder, the shell: nothing.
  await host.call('b3', 'edit', { file_path: file, old_string: 'a', new_string: 'b' }, 'e2')
  await host.call('b2', 'edit', { file_path: join(host.home, 'x.md'), old_string: 'a', new_string: 'b' }, 'e3')
  await host.call('b2', 'pwsh', { command: `Set-Content ${file} x` }, 'e4')
  assert.equal(host.registered.length, 1)
  // A folder that was there before the call is nobody's.
  const other = join(host.dshHome, 'skills', 'user-own')
  mkdirSync(other)
  await host.call('b3', 'write', { file_path: join(other, 'SKILL.md'), content: 'x' }, 'w2')
  assert.equal(host.authors()[other], undefined)
  // A call that failed notes nothing.
  const failed = join(host.dshHome, 'skills', 'failed')
  await host.call('b3', 'write', { file_path: join(failed, 'SKILL.md'), content: 'x' }, 'w3', () => mkdirSync(failed), { isError: true })
  assert.equal(host.authors()[failed], undefined)
  // The Bot's own edit keeps the record; someone else's change (a sync) drops it, and the folder asks again.
  await host.call('b2', 'edit', { file_path: file, old_string: '-', new_string: '+' }, 'e5', () => writeFileSync(file, '+++'))
  assert.equal(host.authors()[dir].botId, 'b2')
  writeFileSync(file, 'synced from the other computer')
  const before = host.registered.length
  await host.call('b2', 'edit', { file_path: file, old_string: 'a', new_string: 'b' }, 'e6')
  assert.equal(host.authors()[dir], undefined)
  assert.equal(host.registered.length, before)
})

test('H6: a skill folder deleted drops its maker; made again, it is the new maker\'s', async t => {
  const bots = { b2: { id: 'b2', name: '杨工', capabilities: [] }, b3: { id: 'b3', name: '砚秋', capabilities: [] } }
  const host = skillsHost({ bots, library: {} })
  t.after(host.stop)
  const dir = join(host.dshHome, 'skills', 'quote')
  const file = join(dir, 'SKILL.md')
  await host.call('b2', 'write', { file_path: file, content: 'a' }, 'w1', () => { mkdirSync(dir); writeFileSync(file, 'a') })
  rmSync(dir, { recursive: true })
  await host.call('b3', 'write', { file_path: file, content: 'b' }, 'w2', () => { mkdirSync(dir); writeFileSync(file, 'b') })
  assert.equal(host.authors()[dir].botId, 'b3')
})

test('H6: a skill the user took away from a member is not attached again by the sharing', async t => {
  const bots = { m1: { id: 'm1', name: '小巧', capabilities: ['board-submit'] }, b2: { id: 'b2', name: '青禾', capabilities: ['board-submit'] } }
  const library = { 'board-submit': skill('board-submit') }
  const host = skillsHost({ bots, library })
  t.after(host.stop)
  host.rt.readOnly = () => undefined
  await host.rt.qiaoSkillsEndpoint('skill-attach', { botId: 'b2', name: 'board-submit', attached: false })
  bots.b2.capabilities = []
  host.attached.length = 0
  await host.call('b2', 'skill', { name: 'board-submit' })
  assert.deepEqual(host.attached, [], 'declined by the user')
  // Given back by the user: shared again later.
  await host.rt.qiaoSkillsEndpoint('skill-attach', { botId: 'b2', name: 'board-submit', attached: true })
  bots.b2.capabilities = []
  host.attached.length = 0
  await host.call('b2', 'skill', { name: 'board-submit' }, 'c2')
  assert.equal(host.attached.length, 1)
})

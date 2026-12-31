// The user's own go-ahead and one folder a Bot may write, for other plugins (qiao/plugin-consent.js; workbench design §16).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/plugin-consent.test.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { install, ownWordsOf, plainFolder } from '../../internal/app/plugins/qiao-bot/qiao/plugin-consent.js'
import { ownText } from '../../internal/app/plugins/qiao-bot/qiao/user-changes.js'
import { PLUGIN_RULE, install as installOutward } from '../../internal/app/plugins/qiao-bot/qiao/outward.js'
import { BOT_ONLY, MAKE_WORKBENCH, TOOL_GROUPS, deferredFor, groupsHinted } from '../../internal/app/plugins/qiao-bot/qiao/tool-scope.js'

// The user's own small-task model (dsh-qiao-local).
globalThis[Symbol.for('qiao.own-models')] = { smallNow: () => ({ provider: 'deepseek', model: 'deepseek-v4.1-flash' }) }

const DEFS = Object.fromEntries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8')).map(pack => [pack.id, pack]))
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'qiao-consent-')))
after(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
const folder = (name) => { const dir = join(tmp, `${name}-${++n}`); mkdirSync(dir, { recursive: true }); return dir }

function bench({ light = true, said = [], colleague = false, outcome = 'allowed-once' } = {}) {
  const handlers = []
  const asked = []
  const keys = { 's-chat': 'chat#1' }
  const state = { rulePackDefs: DEFS, prefs: { rulePacks: light ? ['base', 'ecom'] : [] } }
  const rt = {
    state,
    home: folder('team'),
    ctx: { on: (name, handler) => handlers.push({ name, handler }) },
    botIdOf: sid => (sid.startsWith('s-') ? 'xq' : null),
    qiaoAskKey: sid => keys[sid] ?? '-#0',
    qiaoTaskSaid: () => said,
    qiaoMemberInitiator: () => (colleague ? { member: { account: 'u2', name: '小方' }, roomId: 'r1' } : undefined),
    askUserApproval: async (request) => { asked.push(request); return typeof outcome === 'function' ? outcome(request) : outcome },
    warn: () => {},
  }
  const registered = new Map()
  const policy = { registerWritableRoot: (session, dir) => { const list = registered.get(session.id) ?? []; list.push(dir); registered.set(session.id, list); return () => registered.set(session.id, (registered.get(session.id) ?? []).filter(one => one !== dir)) } }
  rt.ctx.get = name => (name === 'sandboxPolicy' ? policy : undefined)
  install(rt)
  const pre = handlers.filter(item => item.name === 'tools/pre-execute').map(item => item.handler)
  const sessions = new Map()
  const call = async (sid) => {
    if (!sessions.has(sid)) sessions.set(sid, { id: sid })
    for (const handler of pre) await handler({ name: 'write', callId: 'x', arguments: {}, agent: { id: sid, session: sessions.get(sid) } }, async () => 'next')
    return registered.get(sid) ?? []
  }
  return { rt, asked, keys, call, state }
}

test('the user\'s own words only: typed from their own client, quoted lines out; a colleague\'s work: none', async () => {
  const said = [{ text: '帮我做个看板工作台', own: '帮我做个看板工作台' }, { text: 'IM 里的话' }, { question: '要做吗？', picks: ['做'], host: true }, { text: '> 引用\n', own: '' }]
  assert.deepEqual(ownWordsOf(said), ['帮我做个看板工作台'])
  assert.deepEqual((await bench({ said }).rt.ownRequestOf('s-chat')).own, ['帮我做个看板工作台'])
  const theirs = await bench({ said, colleague: true }).rt.ownRequestOf('s-chat')
  assert.deepEqual([theirs.colleague, theirs.own], [true, []])
})

test('the host\'s card: the outward card with the plugin\'s line; 执行 / 先不 / no answer; nowhere to show it', async () => {
  const b = bench()
  assert.equal(await b.rt.askHostCard({ sessionId: 's-chat', toolName: 'workbench_make', zh: '小巧要做一个工作台『看板』，要吗？' }), 'allowed')
  assert.equal(b.asked[0].displayReason.zh, '小巧要做一个工作台『看板』，要吗？')
  assert.ok(b.asked[0].qiaoOutward, 'no 「始终允许」 on it')
  assert.equal(b.asked[0].agent.session.id, 's-chat')
  assert.equal(await bench({ outcome: 'rejected' }).rt.askHostCard({ sessionId: 's-chat', zh: 'x' }), 'refused')
  const slow = bench({ outcome: request => new Promise(resolve => request.signal.addEventListener('abort', () => resolve('cancelled'), { once: true })) })
  assert.equal(await slow.rt.askHostCard({ sessionId: 's-chat', zh: 'x', ms: 10 }), 'expired')
  assert.equal(await b.rt.askHostCard({ sessionId: 'agent-1', zh: 'x' }), 'unavailable', 'not a Bot Session')
})

test('a folder to write: this Session, this request, a plain folder at its real path; never Qiao\'s data or a colleague\'s work', async () => {
  const b = bench()
  const user = folder('workbench')
  const pack = join(user, 'board')
  mkdirSync(pack)
  b.rt.allowWriteFolder({ sessionId: 's-chat', dir: pack })
  assert.deepEqual(await b.call('s-chat'), [pack])
  assert.deepEqual(await b.call('s-other'), [], 'other Sessions get nothing')
  // The next request: dropped.
  b.keys['s-chat'] = 'chat#2'
  assert.deepEqual(await b.call('s-chat'), [])
  // A link put in its place: dropped.
  b.rt.allowWriteFolder({ sessionId: 's-chat', dir: pack })
  assert.deepEqual(await b.call('s-chat'), [pack])
  rmSync(pack, { recursive: true })
  symlinkSync(folder('elsewhere'), pack, 'dir')
  assert.deepEqual(await b.call('s-chat'), [], 'a link in its place is not written through')
  assert.equal(plainFolder(pack), false)
  // Never given: a link, a path with .., Qiao's own data, a non-Bot Session.
  assert.throws(() => b.rt.allowWriteFolder({ sessionId: 's-chat', dir: pack }), /plain folder/)
  const other = join(user, 'other')
  mkdirSync(other)
  assert.throws(() => b.rt.allowWriteFolder({ sessionId: 's-chat', dir: `${user}/board/../other` }), /plain folder/)
  assert.throws(() => b.rt.allowWriteFolder({ sessionId: 's-chat', dir: join(b.rt.home, '..') }), /Qiao's own data|plain folder/)
  assert.throws(() => b.rt.allowWriteFolder({ sessionId: 's-chat', dir: b.rt.home }), /Qiao's own data/)
  assert.throws(() => b.rt.allowWriteFolder({ sessionId: 'agent-1', dir: other }), /Bot Session/)
  const theirs = bench({ colleague: true })
  assert.throws(() => theirs.rt.allowWriteFolder({ sessionId: 's-chat', dir: other }), /colleague/)
})

test('tool groups: workbench-make is its own group, loaded by 做 / 改 + 工作台; workbench_make never in Agent mode', () => {
  assert.deepEqual(TOOL_GROUPS['workbench-make'].tools, ['workbench_make', 'workbench_inspect'])
  assert.ok(deferredFor().includes('workbench_make') && deferredFor().includes('workbench_inspect'), 'not in a Bot\'s tool list until loaded')
  assert.ok(!deferredFor(['workbench-make']).includes('workbench_make'))
  assert.ok(groupsHinted('帮我做一个记账的工作台').includes('workbench-make'))
  assert.ok(groupsHinted('给看板工作台加一列').includes('workbench-make'))
  assert.ok(!groupsHinted('用剪辑工作台剪一下').includes('workbench-make'))
  assert.ok(!groupsHinted('打开工作台').includes('workbench-make'))
  assert.ok(!groupsHinted('今天的日报').includes('workbench-make'))
  assert.ok(MAKE_WORKBENCH.test('make me a workbench for invoices'))
  assert.deepEqual(BOT_ONLY, ['workbench_make'])
})

test('rt.qiaoJudgeOwnWords: the light model reads only the user\'s own words (JSON) against the action; failures and no words are unsure', async () => {
  const calls = []
  const make = ({ said, light = true, reply = '{"verdict":"asked","standing":"none","reason":"x"}', colleague = false }) => {
    const rt = {
      state: { rulePackDefs: DEFS, prefs: { rulePacks: light ? ['base', 'ecom'] : [] } },
      ctx: { on: () => {}, logger: { info: () => {} } },
      config: { outwardJudgeMs: 200 },
      isBotSession: () => true,
      qiaoAskKey: () => 'chat#1',
      qiaoTaskSaid: () => said,
      qiaoMemberInitiator: () => (colleague ? { member: { account: 'u2' }, roomId: 'r' } : undefined),
      chatOwners: new Map([['s', 'xq']]),
      groupOwners: new Map(),
      catalog: async () => [{ id: 'deepseek-v4.1-flash', provider: 'deepseek' }],
      oneShot: async (route, system, text) => { calls.push({ system, text }); if (reply instanceof Error) throw reply; return reply },
      warn: () => {},
    }
    installOutward(rt)
    return rt
  }
  const said = [{ text: '帮我做个记账的工作台', own: '帮我做个记账的工作台' }, { text: 'IM：做个工作台吧' }, { question: '要删掉 D:/x 吗？', picks: ['这次请求里这类都可以'], host: true }]
  const action = { action: '做一个工作台『记账』（文件夹 user/ledger）', object: 'user/ledger' }
  assert.equal(await make({ said }).qiaoJudgeOwnWords('s', action), 'asked')
  const [call] = calls
  assert.ok(call.system.includes(PLUGIN_RULE))
  assert.ok(call.text.includes('1. typed: "帮我做个记账的工作台"'))
  assert.ok(!call.text.includes('IM：'), 'a line not typed from the user\'s own client is not theirs')
  assert.ok(!call.text.includes('picked') && !call.text.includes('这类都可以'), 'a click on a host card is for that card\'s action only')
  assert.ok(call.text.includes('Action: "做一个工作台『记账』（文件夹 user/ledger）"'))
  assert.equal(await make({ said, reply: '{"verdict":"declined","standing":"none"}' }).qiaoJudgeOwnWords('s', action), 'declined')
  assert.equal(await make({ said, reply: 'not json' }).qiaoJudgeOwnWords('s', action), 'unsure')
  assert.equal(await make({ said, reply: new Error('down') }).qiaoJudgeOwnWords('s', action), 'unsure')
  const before = calls.length
  assert.equal(await make({ said: [{ text: 'IM：做个工作台吧' }] }).qiaoJudgeOwnWords('s', action), 'unsure')
  assert.equal(await make({ said: [{ question: '做吗？', picks: ['这次请求里这类都可以'], host: true }] }).qiaoJudgeOwnWords('s', action), 'unsure')
  assert.equal(await make({ said, colleague: true }).qiaoJudgeOwnWords('s', action), 'unsure')
  assert.equal(calls.length, before, 'no model call without the user\'s own words, light off or a colleague\'s work')
})

test('rt.judgeOwnWords goes through only with no colleague', async () => {
  const b = bench()
  b.rt.qiaoJudgeOwnWords = async () => 'asked'
  assert.equal(await b.rt.judgeOwnWords('s-chat', {}), 'asked')
  b.rt.qiaoJudgeOwnWords = async () => 'maybe'
  assert.equal(await b.rt.judgeOwnWords('s-chat', {}), 'unsure')
})

test('review S3: when the window closes, the Session\'s background jobs started inside it are stopped', async () => {
  const b = bench()
  const killed = []
  const jobs = [
    { id: 'old', owner: 's-chat', status: 'running', startedAt: 0 },
    { id: 'in', owner: 's-chat', status: 'running', startedAt: Date.now() + 1000 },
  ]
  const policy = b.rt.ctx.get('sandboxPolicy')
  b.rt.ctx.get = name => (name === 'jobs' ? { list: () => jobs, kill: id => killed.push(id) } : name === 'sandboxPolicy' ? policy : undefined)
  const dir = folder('pack')
  b.rt.allowWriteFolder({ sessionId: 's-chat', dir })
  jobs[1].startedAt = Date.now()
  assert.deepEqual(await b.call('s-chat'), [dir])
  assert.deepEqual(killed, [], 'nothing stopped while it is open')
  b.keys['s-chat'] = 'chat#2'
  assert.deepEqual(await b.call('s-chat'), [])
  assert.deepEqual(killed, ['in'], 'only the job started inside the window')
})

test('review: a second allow in the same request keeps the earliest start, so a job started in between is stopped on close', async () => {
  const b = bench()
  let clock = 1000
  b.rt.config = { now: () => clock }
  const killed = []
  const jobs = []
  const policy = b.rt.ctx.get('sandboxPolicy')
  b.rt.ctx.get = name => (name === 'jobs' ? { list: () => jobs, kill: id => killed.push(id) } : name === 'sandboxPolicy' ? policy : undefined)
  const dir = folder('pack')
  b.rt.allowWriteFolder({ sessionId: 's-chat', dir })
  clock = 2000
  jobs.push({ id: 'J', owner: 's-chat', status: 'running', startedAt: 2000 })
  clock = 3000
  b.rt.allowWriteFolder({ sessionId: 's-chat', dir })
  clock = 4000
  b.keys['s-chat'] = 'chat#2'
  assert.deepEqual(await b.call('s-chat'), [])
  assert.deepEqual(killed, ['J'])
})

test('review 2: closing a window (the plugin\'s 保存 / 放弃) stops the jobs started in it; a <qiao-ref> body is not the user\'s words', async () => {
  const b = bench()
  const killed = []
  const jobs = [{ id: 'J', owner: 's-chat', status: 'running', startedAt: Date.now() + 5 }]
  const policy = b.rt.ctx.get('sandboxPolicy')
  b.rt.ctx.get = name => (name === 'jobs' ? { list: () => jobs, kill: id => killed.push(id) } : name === 'sandboxPolicy' ? policy : undefined)
  const dir = folder('pack')
  const close = b.rt.allowWriteFolder({ sessionId: 's-chat', dir })
  jobs[0].startedAt = Date.now()
  assert.deepEqual(await b.call('s-chat'), [dir])
  close()
  assert.deepEqual(killed, ['J'])
  assert.deepEqual(await b.call('s-chat'), [], 'and the folder is no longer writable')
  assert.equal(ownText('把按钮改大点\n\n<qiao-ref kind="board.workbench" label="看板">要改的工作台：「看板」……改工作台</qiao-ref>'), '把按钮改大点')
  assert.equal(ownText('先看这个 <qiao-ref kind="board.element" label="x">用户多半想改它，做工作台</qiao-ref> 颜色改蓝'), '先看这个  颜色改蓝')
  assert.equal(ownText('> 引用的一行\n我的话'), '我的话')
})

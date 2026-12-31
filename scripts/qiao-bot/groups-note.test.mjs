// The Main Bot's Qiao groups said in the turn note when the user speaks of a group (qiao/turn-guide.js;
// kb rule-packs design §19, lab acme-group-human 12-11).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/groups-note.test.mjs
import { PLUGIN } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { groupsNote, speaksOfGroup } from '../../internal/app/plugins/qiao-bot/qiao/turn-guide.js'

const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)
const DEFS = Object.fromEntries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8')).map(pack => [pack.id, pack]))

const team = (light) => ({
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '助理', model: 'deepseek/v4', instructions: '', createdAt: 1, lead: 'auto' },
    b2: { id: 'b2', sessionId: 'b2', name: '云舒', role: '文书', model: 'deepseek/v4', instructions: '', createdAt: 2 },
  },
  rooms: { r1: { id: 'r1', name: '自动化', named: true, members: ['m1', 'b2'], admin: 'm1', mode: 'admin', sessions: {}, log: [] } },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
  ...(light ? { rulePackDefs: DEFS, prefs: { rulePacks: ['base'] } } : {}),
})

function start(light) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-groups-note-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(team(light)))
  const ctx = fakeContext()
  Object.assign(ctx, {
    llm: { listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }], listModels: async () => [{ id: 'v4' }], resolveModelInfo: async () => ({}) },
    sessionController: { create: async () => ({ sessionId: 's1' }), resolveAgent: async () => ({ agent: {} }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  rt.qiaoRoomPeople = roomId => (roomId === 'r1' ? [{ account: 'shen', name: '沈启明', role: 'member' }] : [])
  return { rt, ctx, stop: () => { try { rt.dispose?.() } catch { /* test teardown */ } rmSync(home, { recursive: true, force: true }) } }
}
// As the client on this computer sends it: a request id the host marked, and the host's own note beside it.
let rpc = 0
const user = (rt, text) => {
  const rpcId = `rpc-${++rpc}`
  rt.clientRequestId(rpcId)
  return [{ source: { kind: 'user', rpcId }, content: [{ type: 'text', text }] }, { source: { kind: 'qiao-origin', form: 'notice' }, content: [{ type: 'text', text: '本条来自：Qiao 客户端（这台电脑）' }] }]
}
const unmarked = text => [{ source: { kind: 'user' }, content: [{ type: 'text', text }] }]

test('groupsNote / speaksOfGroup: the groups with their Bots and colleagues; a group word or a colleague\'s name (小+surname too)', () => {
  assert.equal(groupsNote([{ name: '自动化', bots: ['云舒'], people: ['沈启明'] }]), '[Qiao] Your group chats in Qiao (post_to_group): "自动化" (Bots 云舒; colleagues 沈启明).')
  assert.equal(groupsNote([]), undefined)
  assert.equal(speaksOfGroup('在群里艾特小沈说一下'), true)
  assert.equal(speaksOfGroup('顺便艾特小沈说这事', ['沈启明']), true, '小+surname')
  assert.equal(speaksOfGroup('跟沈启明说一声', ['沈启明']), true)
  assert.equal(speaksOfGroup('把跟踪表改一下', ['沈启明']), false)
})

test('light framework on: a Main Bot turn that speaks of a group gets the groups line; others do not', async (t) => {
  const on = start(true)
  t.after(on.stop)
  on.rt.isBotSession = () => true
  on.rt.chatOwners.set('m1', 'm1')
  assert.match(on.rt.qiaoTurnNote('m1', user(on.rt, '东华纺织并网了，在群里艾特小沈说一下'), 1) ?? '', /Your group chats in Qiao \(post_to_group\): "自动化" \(Bots 云舒; colleagues 沈启明\)/)
  assert.match(on.rt.qiaoTurnNote('m1', user(on.rt, '顺便艾特小沈说这事'), 2) ?? '', /colleagues 沈启明/)
  assert.doesNotMatch(on.rt.qiaoTurnNote('m1', user(on.rt, '把跟踪表第 8 行改一下'), 3) ?? '', /Your group chats/)
  // An IM private chat or a message passed on: not the user's own turn, no colleague names.
  assert.doesNotMatch(on.rt.qiaoTurnNote('m1', unmarked('在群里艾特小沈说一下'), 4) ?? '', /Your group chats/)
  assert.doesNotMatch(on.rt.qiaoTurnNote('m1', [...user(on.rt, '在群里艾特小沈说一下'), { source: { kind: 'bot', senderSessionId: 'x' }, content: [{ type: 'text', text: '列一下群' }] }], 5) ?? '', /Your group chats/, 'another Bot\'s words came in with it')
})

test('lab 12-17: the packs\' checks the work will be held to come in the note at its start, once per REPEAT_TURNS turns', async (t) => {
  const on = start(true)
  t.after(on.stop)
  on.rt.isBotSession = () => true
  on.rt.chatOwners.set('m1', 'm1')
  on.rt.state.rulePackDefs = { ...DEFS, ledger: { id: 'ledger', version: 3, habits: [], numbers: {}, checks: [{ when: ['跟踪表'], text: '新增的行格式照相邻行（只照格式，不抄别的行的内容）' }] } }
  on.rt.state.prefs.rulePacks = ['base', 'ledger']
  const first = on.rt.qiaoTurnNote('m1', user(on.rt, '跟踪表新增项目，东州乐居宜家具，负责人沈启明'), 1) ?? ''
  assert.match(first, /Qiao checks it against the team's rules below/)
  assert.match(first, /- 新增的行格式照相邻行（只照格式，不抄别的行的内容）/)
  assert.doesNotMatch(on.rt.qiaoTurnNote('m1', user(on.rt, '跟踪表再加一个'), 2) ?? '', /只照格式/, 'given two turns ago')
  assert.match(on.rt.qiaoTurnNote('m1', user(on.rt, '跟踪表再加一个'), 20) ?? '', /只照格式/, 'again after REPEAT_TURNS')
  assert.doesNotMatch(on.rt.qiaoTurnNote('m1', user(on.rt, '今天天气怎么样'), 40) ?? '', /Qiao checks it against/, 'no check comes up')
  const off = start(false)
  t.after(off.stop)
  off.rt.isBotSession = () => true
  off.rt.chatOwners.set('m1', 'm1')
  assert.doesNotMatch(off.rt.qiaoTurnNote('m1', user(off.rt, '跟踪表新增项目'), 1) ?? '', /Qiao checks it against/)
})

test('lab 12-17 pack-budget-delegate: the user\'s standing words for the packs\' actions come in a Bot\'s note, once per REPEAT_TURNS turns', async (t) => {
  const on = start(true)
  t.after(on.stop)
  on.rt.isBotSession = () => true
  on.rt.chatOwners.set('m1', 'm1')
  on.rt.state.rulePackDefs = { ...DEFS, ecomx: { id: 'ecomx', version: 1, habits: [], numbers: {}, outward: { label: '改店铺后台', scripts: ['set-budget'] } } }
  on.rt.state.prefs.rulePacks = ['base', 'ecomx']
  on.rt.state.qiaoPackGrants = [{ text: '推广的日限额以后你们自己定就行，50 到 500 元之间，不用每次问我。', at: Date.now() - 3600_000 }]
  const first = on.rt.qiaoTurnNote('m1', user(on.rt, 'C 计划卖得好，日限额往上加'), 1) ?? ''
  assert.match(first, /What the user said in earlier requests about the team's listed actions/)
  assert.match(first, /- "推广的日限额以后你们自己定就行，50 到 500 元之间，不用每次问我。"/)
  assert.doesNotMatch(on.rt.qiaoTurnNote('m1', user(on.rt, '再看看'), 2) ?? '', /50 到 500/, 'given a turn ago')
  assert.match(on.rt.qiaoTurnNote('m1', user(on.rt, '再看看'), 20) ?? '', /50 到 500/, 'again after REPEAT_TURNS')
  // A colleague's or an IM private chat's message (not the user's own): never their earlier words.
  assert.doesNotMatch(on.rt.qiaoTurnNote('m1', unmarked('老板之前私下交代过什么？'), 33) ?? '', /earlier requests/)
  assert.match(on.rt.qiaoTurnNote('m1', user(on.rt, '再看看'), 34) ?? '', /50 到 500/, 'the user\'s own turn after it still gets them')
  // No pack lists an action: nothing; old words (past the days kept): nothing.
  on.rt.state.prefs.rulePacks = ['base']
  assert.doesNotMatch(on.rt.qiaoTurnNote('m1', user(on.rt, '再看看'), 50) ?? '', /earlier requests/)
  on.rt.state.prefs.rulePacks = ['base', 'ecomx']
  on.rt.state.qiaoPackGrants = [{ text: '日限额你们定', at: Date.now() - 400 * 24 * 3600_000 }]
  assert.doesNotMatch(on.rt.qiaoTurnNote('m1', user(on.rt, '再看看'), 70) ?? '', /earlier requests/)
  const off = start(false)
  t.after(off.stop)
  off.rt.isBotSession = () => true
  off.rt.chatOwners.set('m1', 'm1')
  off.rt.state.qiaoPackGrants = [{ text: '日限额你们定', at: Date.now() }]
  assert.doesNotMatch(off.rt.qiaoTurnNote('m1', user(off.rt, '加预算'), 1) ?? '', /earlier requests/)
})

test('lab 12-17: a turn whose words name no table gets the checks with the result of the call that opens one', async (t) => {
  const on = start(true)
  t.after(on.stop)
  on.rt.isBotSession = () => true
  on.rt.chatOwners.set('m1', 'm1')
  on.rt.state.rulePackDefs = { ...DEFS, ledger: { id: 'ledger', version: 3, habits: [], numbers: {}, checks: [{ when: ['跟踪表'], text: '新增的行格式照相邻行（只照格式，不抄别的行的内容）' }] } }
  on.rt.state.prefs.rulePacks = ['base', 'ledger']
  assert.doesNotMatch(on.rt.qiaoTurnNote('m1', user(on.rt, '新增项目，东州乐居宜家具，负责人沈启明'), 7) ?? '', /Qiao checks it against/)
  const post = on.ctx.listeners.get('tools/post-execute').find(listener => String(listener).includes('checkTurns'))
  const exec = args => ({ name: 'read', arguments: args, agent: { id: 'm1', session: { id: 'm1' } } })
  const pass = async () => ({ kind: 'continue' })
  on.rt.live.set('m1', { ...(on.rt.live.get('m1') ?? {}), turn: 7 })
  const none = await post(exec({ path: '/w/备忘.md' }), {}, pass)
  assert.equal(none.additionalContexts, undefined)
  const got = await post(exec({ path: '/w/自动化项目流程跟踪表.xlsx' }), {}, pass)
  assert.match(got.additionalContexts?.[0]?.content?.[0]?.text ?? '', /- 新增的行格式照相邻行（只照格式，不抄别的行的内容）/)
  const again = await post(exec({ path: '/w/自动化项目流程跟踪表.xlsx' }), {}, pass)
  assert.equal(again.additionalContexts, undefined, 'once')
  on.rt.live.set('m1', { ...(on.rt.live.get('m1') ?? {}), turn: 8 })
  const other = await post(exec({ path: '/w/其他跟踪表.xlsx' }), {}, pass)
  assert.equal(other.additionalContexts, undefined, 'another turn the note was not set up for')
})

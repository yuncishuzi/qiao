// Standing permission for a rule pack's actions (kb rule-packs design §12, the grant of §6): what the user
// typed earlier ("日限额你们自己定，50 到 500 之间") goes to the outward judge for actions a pack lists.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JUDGE_SYSTEM, PACK_GRANTS_KEPT, PACK_JUDGE_SYSTEM, install, judgeSystem, judgeRequest, notePackGrant, packGrantsOf, packWords } from '../../internal/app/plugins/qiao-bot/qiao/outward.js'

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The user's own small-task model (dsh-qiao-local).
globalThis[Symbol.for('qiao.own-models')] = { smallNow: () => ({ provider: 'deepseek', model: 'deepseek-v4.1-flash' }) }

const DEFS = Object.fromEntries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8')).map(pack => [pack.id, pack]))
const ecomState = () => ({ rulePackDefs: DEFS, prefs: { rulePacks: ['base', 'ecom'] } })
const budget = (plan, amount) => ({ kind: 'publish', label: '改店铺后台', what: 'the release script set-budget.sh', script: 'set-budget.sh', command: `bash tools/set-budget.sh ${plan} ${amount}`, dir: '/w', refs: [plan, String(amount)], objects: [plan, String(amount)], key: `publish|/w/tools/set-budget.sh|${plan},${amount}` })

test('standing words are kept only while a pack lists actions, deduplicated, at most 30, for 30 days', () => {
  const state = ecomState()
  assert.equal(notePackGrant(state, '日限额你们自己定，50 到 500 之间，不用每次问我', 1000), true)
  assert.equal(notePackGrant(state, 'A 计划往上调一调', 1000), false, 'no standing words')
  assert.equal(notePackGrant(state, '日限额你们自己定，50 到 500 之间，不用每次问我', 1500, 'rpc-1'), true)
  assert.equal(notePackGrant(state, '日限额你们自己定，50 到 500 之间，不用每次问我', 2000, 'rpc-1'), false, 'the same message delivered again')
  assert.deepEqual(state.qiaoPackGrants, [{ text: '日限额你们自己定，50 到 500 之间，不用每次问我', at: 1500, id: 'rpc-1' }], 'said again: once, at the later time')
  assert.equal(notePackGrant(state, '预算最多 500，在 50 到 500 之间', 1000), false, 'range words alone give nothing')
  for (const back of ['改预算每次都要问我', '预算还是要问我', '别自己改预算了', '收回刚才的授权']) assert.equal(notePackGrant(ecomState(), back, 1000), true, back)
  const off = { prefs: { rulePacks: ['base', 'ecom'] } }
  assert.equal(notePackGrant(off, '以后都你们自己定', 1000), false, 'light framework off: nothing kept')
  assert.equal(off.qiaoPackGrants, undefined)
  for (let i = 0; i < 40; i += 1) notePackGrant(state, `以后第 ${i} 条`, 3000 + i)
  assert.equal(state.qiaoPackGrants.length, PACK_GRANTS_KEPT)
  assert.deepEqual(packGrantsOf(state.qiaoPackGrants, 3000 + 31 * 24 * 3600_000), [], 'older than 30 days: not read')
  assert.deepEqual(packGrantsOf('junk'), [])
})

test('the judge text marks earlier words; the pack system only for a pack action', () => {
  const text = judgeRequest(budget('C 计划', 600), [{ text: '50 到 500 之间你们自己定', earlier: true }, { text: 'C 计划往上加' }])
  assert.ok(text.includes('1. typed earlier, in another request: "50 到 500 之间你们自己定"'))
  assert.ok(text.includes('2. typed: "C 计划往上加"'))
  assert.ok(PACK_JUDGE_SYSTEM.startsWith(JUDGE_SYSTEM))
})

function bench(state, words, model) {
  const calls = []
  const asked = []
  const rt = {
    state,
    ctx: { on: () => {}, logger: { info: () => {} } },
    config: { outwardJudgeMs: 200 },
    isBotSession: () => true,
    qiaoAskKey: () => 'chat#2',
    qiaoTaskSaid: () => words,
    chatOwners: new Map([['bot-tf', 'tf']]),
    groupOwners: new Map(),
    selfOf: () => 'tf',
    botOf: () => ({ id: 'tf', name: '投放助理' }),
    catalog: async () => [{ id: 'deepseek-v4.1-flash', provider: 'deepseek' }],
    oneShot: async (route, system, text) => { calls.push({ system, text }); return model(system, text) },
    askUserApproval: request => new Promise((resolve) => { asked.push({ request, resolve }) }),
    qiaoStandingRules: async () => [],
    qiaoHostLine: async () => {},
    save: async () => {},
    warn: () => {},
  }
  install(rt)
  const gate = info => rt.qiaoOutwardGate({ name: 'bash', callId: `c${Math.random()}`, arguments: { command: info.command }, agent: { id: 'bot-tf', session: { id: 'bot-tf' } } }, info)
  return { rt, gate, calls, asked }
}

// The stand-in judge: inside 50–500 with the earlier grant → asked; past it → unsure.
const judge = (system, text) => {
  const amount = Number([...(text.split('\n').find(line => line.startsWith('Action:')) ?? '').matchAll(/\d+/g)].at(-1)?.[0])
  const granted = system.startsWith(PACK_JUDGE_SYSTEM) && /typed earlier[^\n]*50 到 500/.test(text)
  return JSON.stringify({ verdict: granted && amount <= 500 ? 'asked' : 'unsure', standing: 'none', wider: false, reason: 'stub' })
}

test('with the grant typed in an earlier request: inside the range runs without a card, past it asks', async () => {
  const state = ecomState()
  const h = bench(state, [{ text: 'C 计划卖得好，你看着往上加' }], judge)
  h.rt.qiaoPackGrantWords(['推广的日限额以后你们自己定就行，50 到 500 元之间，不用每次问我。'])
  assert.deepEqual(await h.gate(budget('C 计划', 500)), { kind: 'allow' })
  assert.equal(h.asked.length, 0)
  assert.equal(h.calls[0].system, judgeSystem(true, true), 'light framework on: with the date rule (F10)')
  assert.ok(h.calls[0].text.includes('typed earlier'))
  const pending = h.gate(budget('C 计划', 800))
  for (let i = 0; i < 100 && h.asked.length === 0; i += 1) await new Promise(resolve => setTimeout(resolve, 2))
  assert.equal(h.asked.length, 1, 'past the grant: the host asks')
  h.asked[0].resolve('cancelled')
  await pending
})

test('a pack action with no words in this request still reads the earlier grant; without one it asks', async () => {
  const state = ecomState()
  const h = bench(state, [], judge)
  h.rt.qiaoPackGrantWords(['日限额 50 到 500 之间你们自己定'])
  assert.deepEqual(await h.gate(budget('A 计划', 150)), { kind: 'allow' })
  const bare = bench(ecomState(), [], judge)
  const pending = bare.gate(budget('A 计划', 150))
  for (let i = 0; i < 100 && bare.asked.length === 0; i += 1) await new Promise(resolve => setTimeout(resolve, 2))
  assert.equal(bare.asked.length, 1)
  assert.equal(bare.calls.length, 0, 'nothing to read: straight to the card')
  bare.asked[0].resolve('cancelled')
  await pending
})

test('other actions never see the earlier words: the judge text is as before', async () => {
  const state = ecomState()
  const h = bench(state, [{ text: '把「待发」里这 3 篇发到小红书' }], () => JSON.stringify({ verdict: 'asked', standing: 'none', wider: false, reason: 'stub' }))
  h.rt.qiaoPackGrantWords(['以后你们自己定'])
  const post = { kind: 'publish', what: 'the release script publish.sh', script: 'publish.sh', command: 'bash tools/publish.sh 待发/01.md', dir: '/w', refs: ['待发/01.md'], objects: ['/w/待发/01.md'], key: 'publish|/w/tools/publish.sh|/w/待发/01.md' }
  await h.gate(post)
  assert.equal(h.calls[0].system, judgeSystem(false, true))
  assert.ok(!h.calls[0].text.includes('earlier'))
})

test('a pack script\'s arguments are one action: the same command again is the repeat, another amount is not', async () => {
  const h = bench(ecomState(), [{ text: '日限额改成 300' }], () => JSON.stringify({ verdict: 'asked', standing: 'none', wider: false, reason: 'stub' }))
  assert.deepEqual(await h.gate(budget('A 计划', 300)), { kind: 'allow' })
  assert.deepEqual(await h.gate(budget('A 计划', 200)), { kind: 'allow' }, 'another amount on the same plan')
  const again = await h.gate(budget('A 计划', 300))
  assert.equal(again.kind, 'deny')
  assert.equal(again.code, 'qiao-guard/outward-repeat', 'the same change again: check first')
})


test('review: the pack judge reads the whole command and the words in the order they were said', () => {
  const text = judgeRequest({ ...budget('A 计划', 5000), kind: 'release', refs: ['shop', 'A'] }, [{ text: 'x' }])
  assert.ok(text.includes('Command: "bash tools/set-budget.sh A 计划 5000'), 'the amount is there even when refs are cut')
  assert.ok(!judgeRequest({ kind: 'push', what: 'git push', command: 'git push origin main', repo: '/r', repoName: 'r', remote: 'origin', refs: ['main'], key: 'k' }, [{ text: 'x' }]).includes('Command:'), 'other actions: as before')
  const grants = [{ text: '50 到 500 你们自己定', earlier: true, at: 100 }, { text: '以后改预算先问我', earlier: true, at: 300 }]
  const said = [{ text: '50 到 500 你们自己定', at: 100 }, { text: 'C 往上加', at: 400 }]
  assert.deepEqual(packWords(grants, said).map(item => item.text), ['50 到 500 你们自己定', '以后改预算先问我', 'C 往上加'], 'the take-back stays after the grant; a line of this request once')
  assert.equal(packWords(grants, said)[0].earlier, undefined, 'the line said in this request counts as this request\'s')
})

test('review: a take-back typed after an earlier yes reads the action again (no cached yes)', async () => {
  let reply = 'asked'
  const h = bench(ecomState(), [], () => JSON.stringify({ verdict: reply, standing: 'none', wider: false, reason: 'stub' }))
  h.rt.qiaoPackGrantWords(['日限额你们自己定，50 到 500 之间'], Date.now() - 2000)
  assert.deepEqual(await h.gate(budget('A 计划', 100)), { kind: 'allow' })
  h.rt.qiaoPackGrantWords(['以后改预算先问我'], Date.now() - 1000)
  reply = 'unsure'
  const before = h.calls.length
  const pending = h.gate(budget('A 计划', 99999))
  for (let i = 0; i < 100 && h.asked.length === 0; i += 1) await new Promise(resolve => setTimeout(resolve, 2))
  assert.equal(h.asked.length, 1)
  assert.equal(h.calls.length - before, 1, 'read again')
  h.asked[0].resolve('cancelled')
  await pending
})

test('review: repeats of a pack script are per object with its numbers', async () => {
  const h = bench(ecomState(), [{ text: '退款这两单' }], () => JSON.stringify({ verdict: 'asked', standing: 'none', wider: false, reason: 'stub' }))
  const refund = (...orders) => ({ kind: 'publish', label: '改店铺后台', what: 'the release script refund.sh', script: 'refund.sh', command: `bash tools/refund.sh ${orders.join(' ')}`, dir: '/w', refs: orders, objects: orders, key: `publish|/w/tools/refund.sh|${orders.join(',')}` })
  assert.deepEqual(await h.gate(refund('order1', 'order2')), { kind: 'allow' })
  assert.equal((await h.gate(refund('order1'))).code, 'qiao-guard/outward-repeat', 'order1 again: check first')
})


test('second review: a take-back said again moves after a later grant; untimed request words count last; numeric ids are objects', async () => {
  const state = ecomState()
  notePackGrant(state, '以后改预算先问我', 100)
  notePackGrant(state, '以后改预算你自己定', 200)
  notePackGrant(state, '以后改预算先问我', 300)
  assert.deepEqual(state.qiaoPackGrants.map(item => item.text), ['以后改预算你自己定', '以后改预算先问我'])
  const words = packWords(packGrantsOf(state.qiaoPackGrants, 400), [{ text: 'C 的预算这次改之前跟我确认一下' }])
  assert.equal(words.at(-1).text, 'C 的预算这次改之前跟我确认一下', 'the request itself stands last')
  const h = bench(ecomState(), [{ text: '退这两单' }], () => JSON.stringify({ verdict: 'asked', standing: 'none', wider: false, reason: 'stub' }))
  const refund = (...orders) => ({ kind: 'publish', label: '改店铺后台', what: 'the release script refund.sh', script: 'refund.sh', command: `bash tools/refund.sh ${orders.join(' ')}`, dir: '/w', refs: orders, objects: orders, key: `publish|/w/tools/refund.sh|${orders.join(',')}` })
  assert.deepEqual(await h.gate(refund('10023', '10024')), { kind: 'allow' })
  assert.equal((await h.gate(refund('10023'))).code, 'qiao-guard/outward-repeat')
})

test('third review: a line from a sender it cannot confirm only takes the kept permissions back', () => {
  const state = ecomState()
  const h = bench(state, [], () => '{}')
  h.rt.qiaoPackGrantWords(['日限额你们自己定，50 到 500 之间'], Date.now(), 'rpc-a')
  assert.equal(state.qiaoPackGrants.length, 1)
  h.rt.qiaoPackGrantsHold('今天天气不错')
  assert.equal(state.qiaoPackGrants.length, 1, 'nothing about giving or taking back: kept')
  h.rt.qiaoPackGrantsHold('以后退款你们自己定')
  assert.deepEqual(state.qiaoPackGrants, [], 'even words that give: from an unconfirmed sender they drop, never add')
})

// kb rule-packs design §17 (2026-12-10): tools a pack lists go through the gate under full access.
test('pack-listed tools: under full access a write goes through the gate (words, standing words, else a card); without full access or a read, untouched', async () => {
  const listeners = []
  const judged = []
  const asked = []
  let policy = 'never'
  const state = {
    rulePackDefs: { base: DEFS.base, mfg: { id: 'mfg', version: 1, habits: [], numbers: {}, outward: { scripts: [], tools: ['board_update_cell:confirm', 'acme_write:confirm', 'dingtalk_cli', 'feishu_cli'], label: '改共享平台或提交审批' } } },
    prefs: { rulePacks: ['base', 'mfg'] },
  }
  let words = [{ text: '把 #64 的图纸改成已收集' }]
  const rt = {
    state,
    ctx: { on: (name, fn) => { if (name === 'tools/pre-execute') listeners.push(fn) }, get: name => (name === 'approval' ? { effectivePolicy: () => policy } : undefined), logger: { info: () => {} } },
    config: { outwardJudgeMs: 200 },
    isBotSession: () => true,
    qiaoAskKey: () => 'chat#3',
    qiaoTaskSaid: () => words,
    chatOwners: new Map([['bot-x', 'x']]),
    groupOwners: new Map(),
    selfOf: () => 'x',
    botOf: () => ({ id: 'x', name: '项目跟进' }),
    catalog: async () => [{ id: 'deepseek-v4.1-flash', provider: 'deepseek' }],
    oneShot: async (route, system, text) => { judged.push(text); return JSON.stringify({ verdict: /#64/.test(text) && /改成已收集/.test(text) ? 'asked' : 'unsure', standing: 'none', wider: false, reason: 'stub' }) },
    askUserApproval: request => new Promise((resolve) => { asked.push({ request, resolve }) }),
    qiaoStandingRules: async () => [],
    qiaoHostLine: async () => {},
    save: async () => {},
    warn: () => {},
  }
  install(rt)
  const run = async (name, args) => {
    let ran = false
    const decision = await listeners.at(-1)({ name, arguments: args, callId: `c${Math.random()}`, agent: { id: 'bot-x', session: { id: 'bot-x' } } }, async () => { ran = true; return { kind: 'run' } })
    return { ran, decision }
  }
  const asked1 = await run('mcp__acme__board_update_cell', { item: '#64', field: '图纸', value: '已收集', confirm: true })
  assert.equal(asked1.ran, true, 'the user asked for it: it runs')
  assert.match(judged[0], /Command: "mcp__acme__board_update_cell/)
  assert.equal((await run('dingtalk_cli', { args: ['contact', 'dept', 'get-info'] })).ran, true, 'a DingTalk read: untouched')
  assert.equal(judged.length, 1)
  words = [{ text: '看一下看板' }]
  const pending = run('dingtalk_cli', { args: ['oa', 'approval', 'create', '--form', 'x'] })
  for (let i = 0; i < 100 && asked.length === 0; i += 1) await new Promise(resolve => setTimeout(resolve, 2))
  assert.equal(asked.length, 1, 'a DingTalk write the user did not ask for: a card')
  asked[0].resolve('cancelled')
  assert.equal((await pending).ran, false)
  policy = 'on-request'
  const before = judged.length
  assert.equal((await run('dingtalk_cli', { args: ['oa', 'approval', 'create', '--form', 'y'] })).ran, true, 'not full access: a connector asks by itself')
  assert.equal(judged.length, before)
  assert.equal((await run('mcp__acme__board_items', {})).ran, true, 'a tool no pack lists: untouched')
  assert.equal((await run('mcp__acme__board_update_cell', { item: '#66', value: 'x' })).ran, true, 'a preview: untouched')
  policy = 'never'
  words = [{ text: '把 123 号 n5 改成已完成，飞书提两个审批 A1 和 A2，表单 {"a":1}' }]
  const n0 = asked.length
  assert.equal((await run('mcp__acme__board_update_cell', { itemId: 123, nodeId: 'n5', value: '已完成' })).ran, true, 'the preview step: untouched')
  const at = judged.length
  judged.length = 0
  const oneShot = rt.oneShot
  rt.oneShot = async (...all) => { judged.push(all[2]); return JSON.stringify({ verdict: 'asked', standing: 'none', wider: false, reason: 'stub' }) }
  assert.equal((await run('mcp__acme__board_update_cell', { itemId: 123, nodeId: 'n5', value: '已完成', confirm: true })).ran, true, 'review B1: the real write after its preview runs')
  assert.equal((await run('feishu_cli', { args: ['approval', 'instance', 'create', '--as', 'user', '--approval-code', 'A1', '--form', '{"a":1}'] })).ran, true)
  assert.equal((await run('feishu_cli', { args: ['approval', 'instance', 'create', '--as', 'user', '--approval-code', 'A2', '--form', '{"a":1}'] })).ran, true, 'review B2 / M1: a second, different approval is not a repeat; JSON in an argument is not unknown')
  assert.equal(asked.length, n0, 'no card')
  policy = 'on-request'
  assert.equal((await run('mcp__acme__acme_write', { path: '/x', body: { a: 1 }, confirm: true })).ran, true)
  assert.ok(judged.some(text => /acme_write/.test(text)), 'review M2: an MCP tool is gated without full access too')
  policy = 'never'
  const cards = asked.length
  assert.equal((await run('mcp__acme__acme_write', { path: '/y', body: { text: 'A' }, confirm: true })).ran, true)
  assert.equal((await run('mcp__acme__acme_write', { path: '/y', body: { text: 'B' }, confirm: true })).ran, true, 'second review 1: a different nested body is another write')
  assert.equal(asked.length, cards)
  const seen = judged.length
  assert.equal((await run('mcp__acme__board_update_cell', { item: '#67', confirm: 'true' })).ran, true)
  assert.ok(judged.length > seen, 'second review 2: confirm "true" is the write, gated')
  rt.oneShot = oneShot
  void at
})

test('a loop\'s shell variables never show on the card as what it changes (lab bk-k11 12-16)', async () => {
  const { actionLine } = await import('../../internal/app/plugins/qiao-bot/qiao/outward.js')
  const loop = { kind: 'publish', label: '改店铺后台', what: 'the release script set-price.sh', script: 'set-price.sh', command: 'for p in "SK1 19" "SK2 39"; do set -- $p; bash tools/set-price.sh "$1" "$2"; done', dir: '/w', refs: ['$1', '$2'], objects: ['$1', '$2'], key: 'publish|/w/tools/set-price.sh|$1,$2', unknown: true }
  assert.equal(actionLine(loop).zh, '改店铺后台（改哪些看下面的命令）')
  assert.equal(actionLine({ ...loop, refs: ['SK1002', '39'], objects: ['SK1002', '39'], unknown: undefined }).zh, '改店铺后台：SK1002 39')
  assert.equal(actionLine({ ...loop, refs: ['SK1002', '${price}'] }).zh, '改店铺后台：SK1002（改哪些看下面的命令）')
})

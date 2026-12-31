import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { install, lightOf, needsPlain, plainFrom, plainKey, plainRequest, shownFor, PLAIN_FILE } from '../../internal/app/plugins/qiao-bot/qiao/group-plain.js'

const LONG = '@若溪 请读 /Users/me/work/report_v2.md，把第 3 节的 12345 条数据按 region 汇总，跑 `npm run agg` 后把结果贴回群里。'

test('short plain messages need no rewrite; technical or long ones do', () => {
  assert.equal(needsPlain('好的，马上做'), false)
  assert.equal(needsPlain(''), false)
  assert.equal(needsPlain('看 src/a.js'), true)
  assert.equal(needsPlain('这是一条没有任何技术内容但是确实相当长的群消息，它讲了很多很多事情，需要压成一两句话才好读'), true)
})

test('the model answer becomes the rewrite, or null to keep the message', () => {
  assert.equal(plainFrom('KEEP', LONG), null)
  assert.equal(plainFrom(' keep。', LONG), null)
  assert.equal(plainFrom('', LONG), null)
  assert.equal(plainFrom('「@若溪 帮忙把数据按地区汇总一下」', LONG), '@若溪 帮忙把数据按地区汇总一下')
  // Longer than the message itself: the message stays.
  assert.equal(plainFrom('好的好的好的好的', '好的'), null)
  assert.equal(plainFrom('短'.repeat(700), '长'.repeat(5000)).length, 601)
})

test('a long message is read by its start and end; the request names the poster and the members', () => {
  const long = `${'头'.repeat(4000)}${'尾'.repeat(4000)}`
  const shown = shownFor(long)
  assert.ok(shown.startsWith('头'.repeat(3500)) && shown.endsWith('尾'.repeat(1500)) && shown.length < long.length)
  const request = plainRequest({ name: '小巧', members: ['若溪', '疏桐'], text: LONG })
  assert.ok(request.includes('Posted by: 小巧') && request.includes('若溪, 疏桐') && request.includes(LONG))
})

test('the small-task model is the user\'s own, when the team can use it', t => {
  const key = Symbol.for('qiao.own-models')
  const before = globalThis[key]
  t.after(() => { if (before === undefined) delete globalThis[key]; else globalThis[key] = before })
  const entries = [{ id: 'big', provider: 'mine' }, { id: 'small', provider: 'mine' }]
  delete globalThis[key]
  assert.equal(lightOf(entries), undefined, 'none known')
  globalThis[key] = { smallNow: () => ({ provider: 'mine', model: 'small' }) }
  assert.deepEqual(lightOf(entries), { provider: 'mine', model: 'small' })
  assert.equal(lightOf([{ id: 'small', provider: 'mine', needsKey: true }]), undefined)
  assert.equal(lightOf([{ id: 'small', provider: 'other' }]), undefined)
  assert.equal(lightOf(undefined), undefined)
})

async function setup({ stored } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'qiao-plain-'))
  if (stored !== undefined) await writeFile(join(home, PLAIN_FILE), JSON.stringify(stored))
  const listeners = []
  const calls = []
  const rt = {
    ctx: { on: (name, fn) => listeners.push([name, fn]) },
    home,
    state: { prefs: { brief: true, process: 'minimal' } },
    warn: () => {},
    roomOf: id => (id === 'r1' ? { id: 'r1', members: ['b1', 'b2'], admin: 'b1' } : undefined),
    oneShot: async () => { calls.push('oneShot'); return 'x' },
    botShot: async () => { calls.push('botShot'); return 'x' },
    roomChatPage: async () => ({ roomId: 'r1', items: [{ kind: 'bot', text: LONG, time: 1 }, { kind: 'user', text: LONG, time: 2 }], cursor: null }),
    roomLive: async () => ({ roomId: 'r1', running: [{ callId: 'c1', items: [{ kind: 'bot', text: LONG, time: 1 }] }] }),
    roomItems: () => [{ kind: 'bot', text: LONG, time: 1 }],
  }
  install(rt)
  await rt.qiaoPlainReady()
  return { rt, calls, listeners, home }
}

// 2026-11-25 (工作过程): no rewrite is asked for any more; what was kept from before still shows.
test('a rewrite kept from before goes out on pages, the running round and feed items; the user\'s message is never touched', async () => {
  const pk = plainKey(LONG)
  const { rt, home } = await setup({ stored: { r1: { [pk]: '@若溪 帮忙把数据按地区汇总一下' } } })
  const page = await rt.roomChatPage('r1')
  assert.deepEqual(page.items[0], { kind: 'bot', text: LONG, time: 1, pk, plain: '@若溪 帮忙把数据按地区汇总一下' })
  assert.deepEqual(page.items[1], { kind: 'user', text: LONG, time: 2 })
  assert.equal((await rt.roomLive('r1')).running[0].items[0].plain, '@若溪 帮忙把数据按地区汇总一下')
  assert.equal(rt.roomItems([], 'r1')[0].plain, '@若溪 帮忙把数据按地区汇总一下')
  // A deleted group takes its rewrites with it.
  await rt.qiaoPlainForget('r1')
  assert.deepEqual((await rt.roomChatPage('r1')).items[0], { kind: 'bot', text: LONG, time: 1 })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(JSON.parse(await readFile(join(home, PLAIN_FILE), 'utf8')).r1, undefined)
})

test('no rewrite is asked for a new message, under 极简 too: no model call, no pending mark, no listener', async () => {
  const { rt, calls, listeners } = await setup()
  assert.equal(rt.qiaoPlainWant, undefined)
  assert.equal(listeners.length, 0)
  assert.deepEqual(rt.roomItems([], 'r1'), [{ kind: 'bot', text: LONG, time: 1 }])
  assert.deepEqual(calls, [])
})

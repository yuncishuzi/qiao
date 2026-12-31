import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install, tailItem, tailItems } from '../../internal/app/plugins/qiao-bot/qiao/tails.js'

test('tail items keep only what the sidebar reads; only the latest thing said keeps its text, cut short', () => {
  const long = '长'.repeat(1000)
  const items = [
    { kind: 'user', text: '早', time: 1, by: { name: '阿岚', id: 'm2', avatar: 'x' } },
    { kind: 'event', role: 'request', turn: 4, time: 2, text: 'not kept', detail: 'x' },
    { kind: 'tool', time: 3, name: 'bash' },
    { kind: 'tool', time: 3, turn: 4 },
    { kind: 'bot', text: long, time: 5, turn: 4, name: '小巧', botId: 'b1', parts: [{ big: 'x'.repeat(5000) }], attachments: [{ name: 'a.png', data: 'x' }] },
    { kind: 'view', time: 6 },
    { kind: 'bot', text: 'no time' },
  ]
  assert.deepEqual(tailItems(items), [
    { kind: 'user', time: 1 },
    { kind: 'event', role: 'request', turn: 4, time: 2 },
    { kind: 'tool', turn: 4, time: 3 },
    { kind: 'bot', turn: 4, time: 5, text: '长'.repeat(300), name: '小巧', attachments: [{}] },
    { kind: 'view', time: 6 },
  ])
  // A user line that is the latest keeps who wrote it; a string time counts like the page's.
  assert.deepEqual(tailItems([{ kind: 'bot', text: 'a', time: 1 }, { kind: 'user', text: '好', time: '2026-11-18T00:00:00Z', by: { name: '阿岚' } }]), [{ kind: 'bot', time: 1 }, { kind: 'user', time: '2026-11-18T00:00:00Z', text: '好', by: { name: '阿岚' } }])
  // Cutting never leaves half an emoji.
  const emoji = tailItems([{ kind: 'bot', text: '😀'.repeat(400), time: 1 }])[0].text
  assert.equal(emoji, '😀'.repeat(150))
  assert.equal(tailItem(null), undefined)
  assert.deepEqual(tailItems(undefined), [])
})

test('极简模式: the last line of a group is the plain rewrite of the message', () => {
  const items = [{ kind: 'bot', text: '读 src/a.js 第 3 行', plain: '我看了一下代码', time: 1, name: '若溪' }]
  assert.equal(tailItems(items, { brief: true })[0].text, '我看了一下代码')
  assert.equal(tailItems(items)[0].text, '读 src/a.js 第 3 行')
  // No placeholder any more (2026-11-25): an older host's pending mark shows the message as written.
  const waiting = tailItems([{ kind: 'bot', text: '跑 npm test', pk: 'k2', plainPending: true, time: 2 }], { brief: true })[0]
  assert.deepEqual(waiting, { kind: 'bot', time: 2, text: '跑 npm test', pk: 'k2' })
})

test('工作过程极简: a group line between Bots is not the last line; the one for the user is', () => {
  const items = [
    { kind: 'bot', text: '我让若溪去查', aud: 'user', time: 1, name: '小巧' },
    { kind: 'bot', text: '@小巧 查完了，结果如下', aud: 'bots', row: 'g-1', time: 2, name: '若溪' },
  ]
  const last = list => list.find(tail => tail.text !== undefined)
  assert.equal(last(tailItems(items, { brief: true })).text, '我让若溪去查')
  assert.equal(last(tailItems(items)).text, '@小巧 查完了，结果如下')
})

test('tails reads every asked chat and group, a few at a time, and leaves out the ones that fail', async () => {
  let running = 0
  let most = 0
  const read = (items) => async () => {
    running += 1
    most = Math.max(most, running)
    await new Promise(resolve => setTimeout(resolve, 5))
    running -= 1
    return { items }
  }
  const pages = {
    b1: read([{ kind: 'bot', text: '早上好', time: 2 }, { kind: 'tool', time: 3 }]),
    b2: read([]),
    b3: read([]),
    b4: read([]),
    r1: read([{ kind: 'user', text: '大家好', time: 1, seq: 9 }]),
  }
  const rt = {
    load: async () => {},
    chatPage: async (id) => { if (!pages[id]) throw new Error('Unknown Bot'); return pages[id]() },
    roomChatPage: async (id) => { if (!pages[id]) throw new Error('Unknown group chat'); return pages[id]() },
  }
  install(rt)
  const out = await rt.qiaoTails({ bots: ['b1', 'b2', 'b3', 'b4', 'gone', 'b1', 7], rooms: ['r1'] })
  assert.deepEqual(Object.keys(out).sort(), ['b1', 'b2', 'b3', 'b4', 'r1'])
  assert.deepEqual(out.b1, [{ kind: 'bot', time: 2, text: '早上好' }])
  assert.deepEqual(out.r1, [{ kind: 'user', time: 1, text: '大家好' }])
  assert.ok(most <= 3, `at most three at once (${most})`)
  assert.deepEqual(await rt.qiaoTails({}), {})
})

test('极简模式: the last line skips words said while working, and step goes along', () => {
  const items = [
    { kind: 'bot', text: '周报好了', time: 1000, turn: 1 },
    { kind: 'bot', text: '我先看看数据', time: 2000, turn: 2, step: true },
  ]
  const brief = tailItems(items, { brief: true })
  assert.equal(brief[0].text, '周报好了')
  assert.equal(brief[1].text, undefined)
  assert.equal(brief[1].step, true)
  assert.equal(tailItems(items)[1].text, '我先看看数据')
})

test('an answer to another Bot is not the last line', () => {
  const items = [
    { kind: 'bot', text: '好的，我来看', time: 1, name: '苏木' },
    { kind: 'answerTo', text: '最该先改：任务卡', to: '小巧', time: 2 },
  ]
  const tails = tailItems(items)
  assert.equal(tails.find(tail => tail.text !== undefined).text, '好的，我来看')
  assert.equal(tails.length, 1)
})

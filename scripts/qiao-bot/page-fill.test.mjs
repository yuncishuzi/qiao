import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FILL_ITEMS, FILL_MS, FILL_READS, install } from '../../internal/app/plugins/qiao-bot/qiao/page-fill.js'

// Parts as parts.js chatPage pages them: cursor { part } reads that whole part, the newest first.
function bot(parts) {
  const calls = []
  const rt = {
    chatPage: async (botId, cursor) => {
      calls.push(cursor ?? null)
      const index = cursor?.part ?? parts.length - 1
      if (parts[index] === 'fail') throw new Error('read failed')
      const items = parts[index].map((text, n) => ({ kind: 'bot', text, time: index * 100 + n }))
      if (index > 0) items.unshift({ kind: 'divider', time: index * 100 - 1 })
      return { sessionId: `s${parts.length - 1}`, items, cursor: index > 0 ? { part: index - 1 } : null, ...(cursor === undefined ? { queued: [] } : {}) }
    },
  }
  install(rt)
  return { rt, calls }
}
const short = n => Array.from({ length: n }, (_, i) => `话${i}`)

// 2026-12-04 用户手机录屏：小巧每段一问一答，第一页不满一屏，往前一页一页读、每页插在上面，看着的行一截截往下推。
test('a short newest part carries on into the parts before it in one request', async () => {
  const { rt, calls } = bot([short(25), short(2), short(2), short(2)])
  const page = await rt.chatPage('b1', undefined, { fill: true })
  assert.equal(page.sessionId, 's3', 'the page still opens at the newest part')
  assert.deepEqual(page.queued, [], 'what the first page carried stays')
  assert.ok(page.items.length >= FILL_ITEMS)
  assert.deepEqual(page.items.map(item => item.time), [...page.items.map(item => item.time)].sort((a, b) => a - b), 'oldest first')
  assert.deepEqual(page.cursor, null, 'read down to the first part')
  assert.deepEqual(calls, [null, { part: 2 }, { part: 1 }, { part: 0 }])
})

test('a page already full, a whole short chat, and the list previews read one part', async () => {
  const full = bot([short(5), short(FILL_ITEMS)])
  assert.deepEqual((await full.rt.chatPage('b1', undefined, { fill: true })).cursor, { part: 0, fill: 1 }, 'tagged: not the key an older host saved under')
  assert.equal(full.calls.length, 1)
  const whole = bot([short(3)])
  const page = await whole.rt.chatPage('b1', undefined, { fill: true })
  assert.equal(page.items.length, 3)
  assert.equal(page.cursor, null)
  const tails = bot([short(2), short(2)])
  assert.deepEqual((await tails.rt.chatPage('b1', undefined, { fill: false })).cursor, { part: 0 })
  assert.equal(tails.calls.length, 1)
})

// 老手机自带的 Bot 页面（打包时复制的 dsh-qiao-bot/client.js）接不了补满的页：换段时按页里第一条分隔行接，前几段会出两遍。
test('a page that does not ask for filling stays one part', async () => {
  const { rt, calls } = bot([short(2), short(2), short(2)])
  const page = await rt.chatPage('b1')
  assert.deepEqual(page.cursor, { part: 1 }, 'the untagged cursor an older page expects')
  assert.equal(page.items.length, 3)
  assert.deepEqual(calls, [null])
})

test('reads stop at FILL_READS and at a failed part; the cursor goes on from there', async () => {
  const many = bot(Array.from({ length: 20 }, () => []))
  const page = await many.rt.chatPage('b1', undefined, { fill: true })
  assert.equal(many.calls.length, FILL_READS)
  assert.deepEqual(page.cursor, { part: 19 - FILL_READS, fill: 1 })
  const broken = bot([short(2), 'fail', short(2)])
  const after = await broken.rt.chatPage('b1', undefined, { fill: true })
  assert.deepEqual(after.cursor, { part: 1, fill: 1 }, 'the page reads the failed one itself and shows the retry')
  assert.equal(after.items.length, 3)
})

test('filling stops after FILL_MS and hands back where it got to', async () => {
  const { rt, calls } = bot(Array.from({ length: 6 }, () => []))
  const read = rt.chatPage
  const realNow = Date.now
  let clock = 0
  Date.now = () => clock
  try {
    const slow = { chatPage: async (id, cursor) => { clock += FILL_MS / 2 + 1; return read(id, cursor, { fill: false }) } }
    install(slow)
    const page = await slow.chatPage('b1', undefined, { fill: true })
    assert.deepEqual(page.cursor, { part: 2, fill: 1 }, 'the first page, then reads while the budget lasts')
    assert.equal(calls.length, 3)
  } finally {
    Date.now = realNow
  }
})

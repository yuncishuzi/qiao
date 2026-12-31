// 定位到聊天里的某条（全局搜索点了会话里命中的一条、侧栏「文件」的「回到对话」）：dsh-qiao-bot 的 locateItem、locateRowKey、
// locateAgentTurn。装载方式同 bot-panel.test.mjs：new Function 跑 client.js，假 React。
// Run with the runtime's Node: vendor/dsh/node --test scripts/qiao-bot/chat-locate.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const CLIENT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'internal', 'app', 'plugins', 'dsh-qiao-bot', 'client.js')
const stubReact = { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }), Component: class {}, Fragment: 'Fragment', useRef: () => ({ current: null }), useState: (init) => [init, () => {}], useEffect: () => {}, useLayoutEffect: () => {}, useMemo: (make) => make(), useCallback: (fn) => fn, useSyncExternalStore: (_, read) => read() }
let exported
new Function('window', readFileSync(CLIENT, 'utf8'))({ __ModuleLoader__: { load: ({ factory }) => { exported = factory((name) => (name === 'react' ? stubReact : {})) } } })
const { locateItem, locateRowKey, locateAgentTurn, chatRows } = exported.__test

const user = (seq, time, text) => ({ kind: 'user', seq, time, text })
const bot = (seq, time, text, extra = {}) => ({ kind: 'bot', seq, time, text, ...extra })

test('a Bot chat: the message is found by seq and time (each part counts seq from 0 again)', () => {
  // Two parts with the same seq 3: time tells them apart.
  const items = [user(3, 100, '旧的一段'), bot(4, 101, '好'), { kind: 'divider', time: 150 }, user(3, 200, '新的一段'), bot(4, 201, '好')]
  assert.equal(locateItem(items, { sessionId: 'p1', seq: 3, time: 100 }).item, items[0])
  assert.equal(locateItem(items, { sessionId: 'p2', seq: 3, time: 200 }).item, items[3])
})

test('not loaded yet: read earlier pages while there are any; past its time, the next message stands in', () => {
  const page = [user(300, 5000, '最近'), bot(301, 5001, '好')]
  assert.deepEqual(locateItem(page, { seq: 24, time: 1000 }, { more: true }), { item: null, done: false })
  // Nothing earlier to read: the first message after it (or nothing).
  assert.deepEqual(locateItem(page, { seq: 24, time: 1000 }, { more: false }), { item: page[0], done: true })
  // Loaded past its time but the message is not shown (hidden turn): the next one, no more pages.
  const loaded = [user(20, 900, '更早'), bot(30, 1100, '之后'), ...page]
  assert.deepEqual(locateItem(loaded, { seq: 24, time: 1000 }, { more: true }), { item: loaded[1], done: true })
})

test('a group: the group Session itself by seq; a member seat by that member and the nearest time', () => {
  const items = [user(10, 1000, '大家看下周报'), bot(11, 1060, '我先整理数据', { botId: 'b2' }), bot(11, 1065, '我来写结论', { botId: 'b3' }), bot(12, 9000, '整理好了', { botId: 'b2' })]
  assert.equal(locateItem(items, { sessionId: 'room', seq: 10, time: 1000 }, { roomId: 'room' }).item, items[0])
  // The seat's assistant message at 1050 is b2's post at 1060, not b3's nearer one.
  assert.equal(locateItem(items, { sessionId: 'seat-b2', seq: 5, time: 1050, botId: 'b2' }, { roomId: 'room' }).item, items[1])
  assert.equal(locateItem(items, { sessionId: 'seat-b2', seq: 9, time: 8990, botId: 'b2' }, { roomId: 'room' }).item, items[3])
  // Not reached the time yet with earlier pages left: read on.
  assert.equal(locateItem(items.slice(3), { sessionId: 'seat-b2', seq: 5, time: 1050, botId: 'b2' }, { roomId: 'room', more: true }).done, false)
  // A file the member handed over in the group (the group panel's 文件 → 回到对话): its files item.
  const files = { kind: 'files', botId: 'b2', time: 5000, files: [{ path: '/w/a.png' }] }
  assert.equal(locateItem([...items, files], { sessionId: 'seat-b2', seq: 3, time: 5000, botId: 'b2' }, { roomId: 'room' }).item, files)
})

test('the row that draws it; a folded or hidden one lands on the next drawn row', () => {
  const items = [user(1, 1000, '画一个你的自画像'), bot(2, 1001, '好', {}), { kind: 'files', seq: 3, time: 1002, files: [{ path: '/a/自画像.png', name: '自画像.png' }] }, bot(4, 1003, '画好了')]
  const rows = chatRows(items)
  const key = locateRowKey(rows, items, items[0])
  assert.equal(rows.find((row) => row.key === key)?.item, items[0])
  assert.equal(rows.find((row) => row.key === locateRowKey(rows, items, items[2]))?.item, items[2])
  // A row list that does not draw item 1: the next one.
  const fewer = rows.filter((row) => row.item !== items[1])
  assert.equal(fewer.find((row) => row.key === locateRowKey(fewer, items, items[1]))?.item, items[2])
  assert.equal(locateRowKey(rows, items, { kind: 'user' }), null)
})

test('an Agent session: dsh reads through the seq, then the turn is scrolled to and lit', async () => {
  const read = []
  const node = { attrs: new Set(), scrolled: null, setAttribute(name) { this.attrs.add(name) }, removeAttribute(name) { this.attrs.delete(name) }, scrollIntoView(options) { this.scrolled = options } }
  let calls = 0
  const sessions = { binding: (id) => (++calls < 3 ? undefined : { session: { loadThrough: async (seq) => read.push([id, seq]) } }) }
  const doc = { querySelector: (selector) => (selector === '[data-chat-flow] [data-chat-turn="9"]' ? node : null) }
  assert.equal(await locateAgentTurn(sessions, 's1', { seq: 40, turn: 9 }, { gap: 1, doc }), true)
  assert.deepEqual(read, [['s1', 40]])
  assert.ok(node.attrs.has('data-qiao-hit'))
  assert.deepEqual(node.scrolled, { block: 'start' })
  // No turn known (an old index row) or the turn never shows: it stays where it opened.
  assert.equal(await locateAgentTurn(sessions, 's1', { seq: 40 }, { gap: 1, doc }), false)
  assert.equal(await locateAgentTurn(sessions, 's1', { seq: 40, turn: 2 }, { gap: 1, tries: 2, doc }), false)
})

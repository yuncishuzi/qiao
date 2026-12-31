// Unit tests for qiao/room-chat.js: a group's Session events → chat items, and
// the room-chat / room-live reads, against a fake rt. No dsh needed.
//
//   node --test qiao/room-chat.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install, replyItem, roomItems } from '../../internal/app/plugins/qiao-bot/qiao/room-chat.js'

const text = value => [{ type: 'text', text: value }]
const user = (seq, value, time = seq) => ({ seq, time, type: 'user/message', data: { source: { kind: 'user' }, content: text(value) } })
const post = (seq, source, value) => ({ seq, time: seq, type: 'user/message', data: { source: { kind: 'bot', role: 'post', senderName: '阿岚', senderSessionId: 'b2', ...source }, content: text(value) } })
const relay = (seq, callId, replies) => ({ seq, time: seq, type: 'tool/result', data: { callId, message: { content: text(JSON.stringify({ replies, passed: [] })) } } })

test('a group transcript reads as user messages, member replies and notices, in order', () => {
  const items = roomItems([
    { seq: 1, time: 1, type: 'user/message', data: { source: { kind: 'bot', role: 'kickoff' }, content: text('[Group chat created]') } },
    user(2, '本周数据怎么样？'),
    { seq: 3, type: 'tool/call', data: { name: 'group_relay', callId: 'c1' } },
    relay(4, 'c1', [
      { kind: 'user', text: '顺便看下回访', time: 30 },
      { botId: 'b2', name: '阿岚', text: '@小满 你看一下回访', time: 40 },
      { kind: 'missed', botId: 'b3', name: '小满', time: 41 },
      { kind: 'paused', names: ['小满'], count: 6, time: 42 },
      { botId: 'b4', name: '陆离', text: '   ' },
    ]),
    post(5, {}, '[Group post from 阿岚]\n数据看板更新好了'),
    post(6, { logged: 7 }, '[Group post from 阿岚]\n已经在一轮里记过'),
    post(7, { done: true }, '[Group post from 阿岚]\n做完了'),
    { seq: 8, time: 8, type: 'user/message', data: { source: { kind: 'bot', role: 'resume' }, content: text('[Continue]') } },
    { seq: 9, time: 9, type: 'assistant/message', data: { message: { content: text('relay') } } },
  ])
  assert.deepEqual(items, [
    { kind: 'user', text: '本周数据怎么样？', seq: 2, time: 2 },
    { callId: 'c1', time: 30, kind: 'user', text: '顺便看下回访', seq: 4 },
    { callId: 'c1', time: 40, kind: 'bot', botId: 'b2', name: '阿岚', text: '@小满 你看一下回访', seq: 4 },
    { callId: 'c1', time: 41, kind: 'notice', reason: 'missed', botId: 'b3', name: '小满', seq: 4 },
    { callId: 'c1', time: 42, kind: 'notice', reason: 'paused', names: ['小满'], count: 6, seq: 4 },
    { kind: 'bot', botId: 'b2', name: '阿岚', text: '数据看板更新好了', seq: 5, time: 5 },
    { kind: 'notice', reason: 'continued', seq: 8, time: 8 },
  ])
})

test('a user message keeps its image count; a cut relay result is skipped', () => {
  const items = roomItems([
    { seq: 1, time: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [...text('看图'), { type: 'image' }, { type: 'image' }] } },
    { seq: 2, time: 2, type: 'tool/result', data: { callId: 'c', message: { content: text('{"replies":[{"botId":"b2"[... tool result middle pruned ...]') } } },
  ])
  assert.deepEqual(items, [{ kind: 'user', text: '看图', images: 2, seq: 1, time: 1 }])
})

test('a reply of kind user, or without text, is not an item', () => {
  // What the user wrote while a round ran lives only in the round: it shows.
  assert.deepEqual(replyItem({ kind: 'user', text: '插一句', time: 7 }, 'c9'), { callId: 'c9', time: 7, kind: 'user', text: '插一句' })
  assert.equal(replyItem({ kind: 'user', text: '  ' }), undefined)
  assert.equal(replyItem({ kind: 'lookup', botId: 'b2', name: '阿岚', text: 'x' }), undefined)
  assert.equal(replyItem({ botId: 'b2', name: '阿岚' }), undefined)
  assert.equal(replyItem(null), undefined)
  assert.deepEqual(replyItem({ kind: 'failed', botId: 'b2', name: '阿岚', code: 'HTTP', text: 'rate limited', time: 5 }, 'c9'), { callId: 'c9', time: 5, kind: 'notice', reason: 'failed', botId: 'b2', name: '阿岚', text: 'rate limited', code: 'HTTP' })
})

function fakeRt({ rooms = { r1: {} }, events = [], hasMore = false, progress = [] } = {}) {
  const pages = []
  const rt = {
    ctx: {
      sessionController: {
        async page(request) {
          pages.push(request)
          return { records: events.map(event => ({ event })), hasMore }
        },
      },
    },
    load: async () => {},
    roomOf: id => rooms[id],
    resolveAgent: async id => ({ session: { id, seq: 101 } }),
    roomProgress: new Map(progress),
  }
  install(rt)
  return { rt, pages }
}

test('room-chat pages the group Session newest first and hands back a cursor', async () => {
  const { rt, pages } = fakeRt({ events: [user(50, '早'), user(51, '在吗')], hasMore: true })
  const page = await rt.roomChatPage('r1')
  assert.deepEqual(page.items.map(item => item.text), ['早', '在吗'])
  assert.deepEqual(page.cursor, { beforeSeq: 50 })
  assert.equal(pages[0].address.sessionId, 'r1')
  assert.equal(pages[0].throughSeq, 100)
  assert.equal(pages[0].beforeSeq, undefined)
  await rt.roomChatPage('r1', page.cursor)
  assert.equal(pages[1].beforeSeq, 50)
  await assert.rejects(rt.roomChatPage('nope'), error => error.code === 'bot/not-found')
})

test('room-chat ends at the start of the transcript', async () => {
  const { rt } = fakeRt({ events: [user(1, '第一句')], hasMore: false })
  assert.equal((await rt.roomChatPage('r1')).cursor, null)
})

test('room-live gives the running round of that group only', () => {
  const { rt } = fakeRt({
    progress: [
      ['c1', { roomId: 'r1', speaking: 'b3', replies: [{ botId: 'b2', name: '阿岚', text: '我先说', time: 9 }, { kind: 'user', text: '插一句' }] }],
      ['c2', { roomId: 'r2', speaking: null, replies: [] }],
    ],
  })
  assert.deepEqual(rt.roomLive('r1'), {
    roomId: 'r1',
    running: [{ callId: 'c1', speaking: 'b3', items: [{ callId: 'c1', time: 9, kind: 'bot', botId: 'b2', name: '阿岚', text: '我先说' }, { callId: 'c1', kind: 'user', text: '插一句' }] }],
  })
  assert.deepEqual(rt.roomLive('r3'), { roomId: 'r3', running: [] })
})

test('a member\'s presented files show in its group, noted for later pages', async () => {
  const { memberFilesItem, mergeNoted, PRESENTED_FILE } = await import('../../internal/app/plugins/qiao-bot/qiao/room-chat.js')
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const event = { seq: 12, time: 500, type: 'deliverables/presented', data: { files: [{ path: '/w/周报.md', description: '草稿' }] } }
  assert.deepEqual(memberFilesItem(event, { botId: 'b2', roomId: 'r1', sessionId: 'g2' }, { name: '阿岚' }), {
    kind: 'files', botId: 'b2', name: '阿岚', files: [{ path: '/w/周报.md', name: '周报.md', sessionId: 'g2', description: '草稿' }], time: 500, seq: 12,
  })
  assert.equal(memberFilesItem({ type: 'deliverables/presented', data: {} }, { botId: 'b2' }), undefined)

  const items = [{ kind: 'user', text: 'a', time: 100 }, { kind: 'bot', text: 'b', time: 900 }]
  const noted = [{ kind: 'files', time: 50 }, { kind: 'files', time: 500 }, { kind: 'files', time: 2000 }]
  assert.deepEqual(mergeNoted(items, noted, { more: false, newest: true }).map(item => item.time), [50, 100, 500, 900, 2000], 'the only page takes them all')
  assert.deepEqual(mergeNoted(items, noted, { more: true, newest: true }).map(item => item.time), [100, 500, 900, 2000], 'earlier ones wait for their page')
  assert.deepEqual(mergeNoted(items, noted, { more: false, newest: false }).map(item => item.time), [50, 100, 500, 900], 'later ones are on a newer page')

  const home = mkdtempSync(join(tmpdir(), 'room-presented-'))
  try {
    const listeners = []
    const notes = []
    const rt = {
      home,
      ctx: { on: (name, fn) => listeners.push([name, fn]), sessionController: { page: async () => ({ records: [{ event: { seq: 1, time: 100, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '交周报' }] } } }], hasMore: false }) } },
      load: async () => {},
      roomOf: id => (id === 'r1' ? {} : undefined),
      resolveAgent: async () => undefined,
      roomProgress: new Map(),
      groupOwners: new Map([['g2', { botId: 'b2', roomId: 'r1' }]]),
      botOf: id => (id === 'b2' ? { name: '阿岚' } : undefined),
      notePresented: (sessionId, files) => notes.push([sessionId, files.length]),
    }
    install(rt)
    assert.equal(rt.memberFilesItemOf('chat-of-b2', event), undefined, 'a Bot\'s own chat is not a group')
    const noted = await rt.noteMemberFiles('g2', event)
    assert.equal(noted.roomId, 'r1')
    assert.deepEqual(notes, [['g2', 1]], 'its path may now be served')
    assert.equal(JSON.parse(readFileSync(join(home, PRESENTED_FILE), 'utf8')).r1.length, 1)
    const page = await rt.roomChatPage('r1')
    assert.deepEqual(page.items.map(item => item.kind), ['user', 'files'])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

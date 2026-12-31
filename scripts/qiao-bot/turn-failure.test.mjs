import assert from 'node:assert/strict'
import { test } from 'node:test'
import { failureItem } from '../../internal/app/plugins/qiao-bot/qiao/turn-failure.js'
import { replyItem } from '../../internal/app/plugins/qiao-bot/qiao/room-chat.js'

const end = (reason, extra = {}) => ({ type: 'turn/end', seq: 9, time: 1000, data: { turn: 3, reason }, ...extra })

test('a turn that ended on a failed model call becomes a failed notice with its code', () => {
  assert.deepEqual(failureItem(end({ kind: 'error', error: { code: 'QUOTA', message: ' Quota exceeded. ' } }), 'bot_a'), {
    kind: 'notice', reason: 'failed', code: 'QUOTA', botId: 'bot_a', text: 'Quota exceeded.', time: 1000,
  })
})

test('no code reads as UNKNOWN; an AUTH message is left out', () => {
  assert.deepEqual(failureItem(end({ kind: 'error', error: { message: 'boom' } })), { kind: 'notice', reason: 'failed', code: 'UNKNOWN', text: 'boom', time: 1000 })
  assert.deepEqual(failureItem(end({ kind: 'error', error: { code: 'AUTH', message: 'bad key sk-123' } }), 'b'), { kind: 'notice', reason: 'failed', code: 'AUTH', botId: 'b', time: 1000 })
})

test('other turn ends and other events make nothing', () => {
  for (const reason of [{ kind: 'completed' }, { kind: 'aborted' }, { kind: 'max-tokens' }, undefined]) assert.equal(failureItem(end(reason)), undefined)
  assert.equal(failureItem({ type: 'assistant/message', data: {} }), undefined)
  assert.equal(failureItem(undefined), undefined)
})

test("a group's failed notice keeps the member's failure code", () => {
  const item = replyItem({ kind: 'failed', botId: 'b1', name: 'Ann', code: 'QUOTA', text: 'Quota exceeded.', time: 5 })
  assert.equal(item.code, 'QUOTA')
  assert.equal(replyItem({ kind: 'missed', botId: 'b1', name: 'Ann', time: 5 }).code, undefined)
})

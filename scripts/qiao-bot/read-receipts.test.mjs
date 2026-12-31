// Read receipts of the people a group names (qiao/read-receipts.js; kb design 2026-12-11 「群里 @ 到真人」 step 3):
// a colleague's own report moves their read position (never back, never past the log, never someone
// else's), the page marks the lines that named them, post_to_group and read_group_chat say who has
// not read, a nearly-same post to someone who has not read the last one is sent back once, and with
// the light framework off nothing changes.
//
//   vendor/dsh/node --test scripts/qiao-bot/read-receipts.test.mjs
import './source.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { noteRead, PEOPLE_MAX, postLikeness, readState, SAME_POST } from '../../internal/app/plugins/qiao-bot/qiao/read-receipts.js'
import { memberView } from '../../internal/app/plugins/qiao-bot/qiao/room-members.js'
import { start as sheetStart, team as sheetTeam } from './sheet-harness.js'

const DEFS = Object.fromEntries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8')).map(pack => [pack.id, pack]))
const REMOTE = Symbol.for('qiao.remote')
const MARK = Symbol.for('qiao.bot.remote')
const SHEN = { account: 'a1', name: '沈启明' }
const ZHI = { account: 'a3', name: '知足' }
const OWNER = { account: 'o', name: '王总' }

test('noteRead: only forward, never past the last line, only accounts of the share; off keeps 「已送达」', () => {
  const room = { seq: 10, seen: { bot1: 7 } }
  const accounts = ['a1', 'a3']
  assert.equal(noteRead(room, 'a1', { seq: 4 }, { at: 1, accounts }), true)
  assert.deepEqual(room.seen, { bot1: 7, people: { a1: { seq: 4, at: 1 } } }, 'the Bots\' positions stay as they were')
  assert.equal(noteRead(room, 'a1', { seq: 3 }, { at: 2, accounts }), false, 'never back')
  assert.equal(noteRead(room, 'a1', { seq: 4 }, { at: 2, accounts }), false)
  assert.equal(noteRead(room, 'a1', { seq: 11 }, { at: 2, accounts }), false, 'never past the log')
  assert.equal(noteRead(room, 'a1', { seq: 'x' }, { at: 2, accounts }), false)
  assert.equal(noteRead(room, 'a1', { seq: 0 }, { at: 2, accounts }), false)
  assert.equal(noteRead(room, 'zz', { seq: 5 }, { at: 2, accounts }), false, 'not shared with them')
  assert.equal(noteRead(room, '../x', { seq: 5 }, { at: 2 }), false)
  assert.equal(readState(room, 'a1', 4), 'read')
  assert.equal(readState(room, 'a1', 5), 'unread')
  assert.equal(readState(room, 'a3', 1), 'unread', 'never reported is unread')
  assert.equal(noteRead(room, 'a1', { off: true }, { at: 3, accounts }), true)
  assert.equal(noteRead(room, 'a1', { off: true }, { at: 4, accounts }), false)
  assert.equal(readState(room, 'a1', 1), 'delivered', 'receipts off: delivered, even for what was read')
  assert.equal(noteRead(room, 'a1', { seq: 2 }, { at: 5, accounts }), true, 'turned back on: on again, still not back')
  assert.deepEqual(room.seen.people.a1, { seq: 4, at: 5 })
  // Someone no longer in the share drops out; the record stays bounded.
  noteRead(room, 'a3', { seq: 1 }, { at: 6, accounts: ['a3'] })
  assert.deepEqual(Object.keys(room.seen.people), ['a3'])
  const many = { seq: 1, seen: {} }
  for (let i = 0; i < PEOPLE_MAX + 5; i += 1) noteRead(many, `p${i}`, { seq: 1 })
  assert.equal(Object.keys(many.seen.people).length, PEOPLE_MAX)
})

test('postLikeness: punctuation and spaces do not count; one holding the other is the same', () => {
  assert.equal(postLikeness('@沈启明 东华纺织周一调试，请准备。', '@沈启明 东华纺织 周一调试 请准备'), 1)
  assert.equal(postLikeness('@沈启明 东华纺织周一调试', '@沈启明 东华纺织周一调试，谢谢'), 1, 'a true repeat with a word added')
  // Starts the same, says much more: a new post, not a repeat (review 12-11).
  assert.ok(postLikeness('@沈启明 看下', '@沈启明 看下新合同第三条，价格和交期都改了') < SAME_POST)
  assert.ok(postLikeness('东华纺织周一调试', '@沈启明 东华纺织周一调试，别忘了带上测试报告和接线图') < SAME_POST)
  assert.ok(postLikeness('@沈启明 东华纺织周一调试', '@沈启明 提醒：东华纺织周一调试，别忘了') < SAME_POST, 'words added in the middle: not held')
  assert.ok(postLikeness('@沈启明 东华纺织周一上午调试', '@沈启明 东华纺织周一下午调试') >= SAME_POST)
  assert.ok(postLikeness('@沈启明 东华纺织周一调试', '@沈启明 合同发你邮箱了，看下价格') < SAME_POST)
  assert.equal(postLikeness('', 'x'), 0)
})

// A team with the group "Ship" shared with 沈启明 and 知足, the light framework on or off.
async function shared(t, { light = true } = {}) {
  const h = sheetStart()
  t.after(() => h.stop())
  const crew = await sheetTeam(h)
  h.rt.state.rulePackDefs = DEFS
  h.rt.state.prefs = { ...h.rt.state.prefs, rulePacks: light ? ['base'] : [] }
  const before = globalThis[REMOTE]
  globalThis[REMOTE] = { ...(before ?? {}), roomPeople: () => [{ ...OWNER, role: 'owner' }, { ...SHEN, role: 'member' }, { ...ZHI, role: 'viewer' }] }
  t.after(() => { if (before === undefined) delete globalThis[REMOTE]; else globalThis[REMOTE] = before })
  const room = () => h.rt.state.rooms[crew.room.id]
  const viewRoom = async () => (await h.call('state', {})).value.rooms.find(entry => entry.id === crew.room.id)
  const grant = (account, name, extra = {}) => ({ account, name, device: 'd1', rooms: { [crew.room.id]: { role: 'member', approver: false, people: [], ...extra } } })
  const report = (account, name, payload) => globalThis[MARK].memberApi('room-read', { roomId: crew.room.id, ...payload }, undefined, grant(account, name))
  const read = (group = 'Ship', extra = {}) => crew.inTurn(exec => crew.tool('read_group_chat', { group, ...extra }, exec))
  return { h, crew, room, viewRoom, report, read, grant }
}

test('a colleague reports for themself only, through the member call; the owner\'s page marks the lines that named people', async (t) => {
  const { crew, room, viewRoom, report, h } = await shared(t)
  await crew.post({ message: '@沈启明 东华纺织周一调试' })
  await crew.post({ message: '大家好' })
  await crew.post({ message: '@知足 @沈启明 合同发你们邮箱了' })
  const [first, plain, both] = ['东华纺织', '大家好', '合同'].map(word => room().log.findLast(line => line.text?.includes(word)))
  let view = await viewRoom()
  assert.deepEqual(view.mentionReads[first.seq], [{ name: '沈启明', state: 'unread' }])
  assert.equal(view.mentionReads[plain.seq], undefined, 'a line naming nobody gets no mark')
  assert.deepEqual(view.mentionReads[both.seq], [{ name: '知足', state: 'unread' }, { name: '沈启明', state: 'unread' }])
  // 沈启明 read the first one.
  assert.deepEqual(await report('a1', '沈启明', { seq: first.seq }), { ok: true, value: true })
  // A report that claims another account is still about the caller: the grant decides who it is.
  await report('a1', '沈启明', { seq: both.seq, account: 'a3' })
  view = await viewRoom()
  assert.deepEqual(view.mentionReads[first.seq], [{ name: '沈启明', state: 'read' }])
  assert.deepEqual(view.mentionReads[both.seq], [{ name: '知足', state: 'unread' }, { name: '沈启明', state: 'read' }])
  assert.equal(room().seen.people.a3, undefined)
  // 知足 keeps read receipts off: 「已送达」.
  await report('a3', '知足', { off: true })
  assert.deepEqual((await viewRoom()).mentionReads[both.seq][0], { name: '知足', state: 'delivered' })
  // Past the log, or someone the group is not shared with: nothing, and no error.
  assert.deepEqual(await report('a1', '沈启明', { seq: 10_000 }), { ok: true, value: true })
  assert.equal(room().seen.people.a1.seq, both.seq)
  await report('zz', '外人', { seq: 1 })
  assert.equal(room().seen.people.zz, undefined)
  // A group not shared with the caller is refused by the member check.
  await assert.rejects(globalThis[MARK].memberApi('room-read', { roomId: 'other', seq: 1 }, undefined, { account: 'a1', name: '沈启明', rooms: {} }), /not shared/)
  // The member's own cut-down state never carries the marks.
  const full = (await h.call('state', {})).value
  const mine = memberView(full, { account: 'a1', name: '沈启明', rooms: { [crew.room.id]: { role: 'member', approver: false, people: [] } } })
  assert.equal(mine.rooms[0].mentionReads, undefined)
  assert.ok(Array.isArray(mine.rooms[0].mentionLog))
})

test('post_to_group says who has not read the last post naming them; read_group_chat marks each such line', async (t) => {
  const { crew, room, report, read } = await shared(t)
  const one = await crew.post({ message: '@沈启明 东华纺织周一调试' })
  assert.doesNotMatch(one.result, /has not read/, 'nothing before it')
  const two = await crew.post({ message: '@沈启明 合同发你邮箱了' })
  assert.match(two.result, / 沈启明 has not read your last post yet; wait for it, do not post it again\./)
  const last = room().log.findLast(line => line.text?.includes('合同'))
  await report('a1', '沈启明', { seq: last.seq })
  const three = await crew.post({ message: '@沈启明 价格表也发了' })
  assert.doesNotMatch(three.result, /has not read/, 'the one before was read')
  const chat = await read()
  assert.match(chat, /@沈启明 东华纺织周一调试 \[沈启明 has read it\]/)
  assert.match(chat, /@沈启明 价格表也发了 \[沈启明 has not read it yet\]/)
  const whole = await read('Ship', { seq: last.seq })
  assert.match(whole, /\[沈启明 has read it\]$/)
  await report('a1', '沈启明', { off: true })
  assert.match(await read(), /价格表也发了 \[delivered to 沈启明, who keeps read receipts off\]/)
})

test('a post nearly the same as the unread one is sent back once; once read, or a different post, it goes out', async (t) => {
  const { crew, room, report } = await shared(t)
  await crew.post({ message: '@沈启明 东华纺织周一调试，请准备' })
  const count = () => room().log.filter(line => line.text?.includes('东华纺织')).length
  const again = await crew.inTurn(exec => crew.tool('post_to_group', { group: 'Ship', message: '@沈启明 东华纺织 周一调试 请准备！' }, exec))
  assert.match(again, /^Not posted\. 沈启明 has not seen the earlier post in "Ship" yet \("@沈启明 东华纺织周一调试，请准备"\), and this one says nearly the same\./)
  assert.match(again, /If it is the same thing, wait until they see the earlier one; if it is something new, post it again and it goes out\./)
  assert.doesNotMatch(again, /do not post it again/)
  assert.equal(count(), 1)
  // The same pair a second time goes out: sent back only once.
  await crew.post({ message: '@沈启明 东华纺织周一调试 请准备' })
  assert.equal(count(), 2)
  // A new post that only starts the same way is never held.
  const longer = await crew.post({ message: '@沈启明 东华纺织周一调试 请准备，另外报价单第三条的价格和交期都改了，看下' })
  assert.match(longer.result, /^Posted/)
  // A different post is never held.
  const other = await crew.post({ message: '@沈启明 合同发你邮箱了' })
  assert.match(other.result, /^Posted/)
  // Read: the unread rule lets the same words go again; the Bot's own repeat within 10 minutes is
  // sent back once all the same (rule packs §20.2-13, read or not), and the next try goes out.
  await report('a1', '沈启明', { seq: room().seq })
  const before = room().log.filter(line => line.text?.includes('合同')).length
  assert.match((await crew.post({ message: '@沈启明 合同发你邮箱了' })).result, /^Not posted\. You posted nearly the same in "Ship"/)
  await crew.post({ message: '@沈启明 合同发你邮箱了' })
  assert.ok(room().log.filter(line => line.text?.includes('合同')).length > before, 'the second try went out')
  // Receipts off: nothing is known, the unread rule holds nothing (only the own-repeat rule, once).
  await crew.post({ message: '@沈启明 再说一遍周会时间' })
  await report('a1', '沈启明', { off: true })
  assert.doesNotMatch((await crew.post({ message: '@沈启明 再说一遍周会时间' })).result, /has not seen the earlier post/)
  const off = await crew.post({ message: '@沈启明 再说一遍周会时间' })
  assert.match(off.result, /^Posted/)
})


// "@" to the people of a shared group (qiao/mentions.js; kb design 2026-12-11 「群里 @ 到真人」 step 1):
// whom a line names, what post_to_group says about it, what the log and the state keep, and that
// with the light framework off nothing changes.
//
//   vendor/dsh/node --test scripts/qiao-bot/mentions.test.mjs
import './source.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { ALL_PER_DAY, deliveryNote, mentionTargets, postMentionNote } from '../../internal/app/plugins/qiao-bot/qiao/mentions.js'
import { memberView } from '../../internal/app/plugins/qiao-bot/qiao/room-members.js'
import { strayMentions } from '../../internal/app/plugins/qiao-bot/src/shared/mentions.js'
import { start as sheetStart, team as sheetTeam } from './sheet-harness.js'

const DEFS = Object.fromEntries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8')).map(pack => [pack.id, pack]))
const REMOTE = Symbol.for('qiao.remote')

const BOTS = [{ id: 'm1', name: '小巧' }, { id: 'b2', name: '云舒' }]
const SHEN = { account: 'a1', name: '沈启明' }
const ZHI = { account: 'a3', name: '知足' }
const OWNER = { account: 'o', name: '王总' }

test('mentionTargets: a colleague by current name; "@所有人" is every colleague; a Bot stays a call; nobody names themself', () => {
  const people = { bots: BOTS, colleagues: [SHEN, ZHI], owner: OWNER }
  assert.deepEqual(mentionTargets('@沈启明 东华纺织周一调试', people), { accounts: ['a1'], names: ['沈启明'], all: false, stray: [] })
  assert.deepEqual(mentionTargets('@云舒 整理一下，@沈启明 看看', people).accounts, ['a1'], 'the member Bot is a call, not a person')
  assert.deepEqual(mentionTargets('@所有人 周一调试', people), { accounts: ['a1', 'a3'], names: ['沈启明', '知足'], all: true, stray: [] })
  assert.deepEqual(mentionTargets('@all go', people), { accounts: [], names: [], all: false, stray: [] }, '"@all" calls the Bots, not the people')
  assert.deepEqual(mentionTargets('@所有人 看一下', { ...people, author: SHEN }).accounts, ['a3'], 'the one who wrote it is not reached')
  // The owner: a colleague naming them reaches them; a Bot or the owner themself does not.
  assert.deepEqual(mentionTargets('@王总 好了', { ...people, author: SHEN }).accounts, ['o'])
  assert.deepEqual(mentionTargets('@王总 好了', people), { accounts: [], names: [], all: false, stray: [] }, 'a Bot naming the user: no person reached, and no stray either')
  assert.deepEqual(mentionTargets('@王总 @沈启明', { ...people, author: OWNER }).accounts, ['a1'])
  assert.deepEqual(mentionTargets('@沈启明 我自己', { ...people, author: SHEN }).accounts, [], 'naming oneself')
  // A Bot whose name is longer than a person's wins, as for calls.
  assert.deepEqual(mentionTargets('@沈启明助手 来', { bots: [{ id: 'x', name: '沈启明助手' }], colleagues: [SHEN] }).accounts, [])
})

test('mentionTargets: what fits nobody is a stray, not guessed; a rename moves the name', () => {
  const people = { bots: BOTS, colleagues: [SHEN], owner: OWNER }
  assert.deepEqual(mentionTargets('@小沈 东华纺织并网了', people), { accounts: [], names: [], all: false, stray: ['小沈'] })
  assert.deepEqual(mentionTargets('@158 看一下，@小沈 也看', people).stray, ['158', '小沈'])
  // After 沈启明 renamed to 沈总, the old name fits nobody and the new one fits.
  const renamed = { ...people, colleagues: [{ account: 'a1', name: '沈总' }] }
  assert.deepEqual(mentionTargets('@沈启明 看', renamed), { accounts: [], names: [], all: false, stray: ['沈启明'] })
  assert.deepEqual(mentionTargets('@沈总 看', renamed).accounts, ['a1'])
  // Not calls at all: an address, a file reference, code.
  assert.deepEqual(strayMentions('mail a@b.com, see @docs/guide.md and `@x`', []), [])
  assert.deepEqual(strayMentions('> @小沈 说的\n好', []), [], 'a quoted line')
})

test('postMentionNote: who was reached, and a stray with the colleagues to pick from', () => {
  assert.equal(postMentionNote('自动化', { names: ['沈启明'], stray: [] }, [SHEN]), ' Mentioned 沈启明: their Qiao marks it "@me" for them.')
  assert.equal(postMentionNote('自动化', { names: [], stray: ['小沈'] }, [SHEN]), ' "@小沈" matches no one in "自动化", so it reached nobody; the colleagues here are 沈启明. If you meant one of them, post again with the exact name.')
  assert.equal(postMentionNote('自动化', { names: [], stray: [] }, [SHEN]), '')
})

// A team with the group "Ship" shared with 沈启明 (and 知足), the light framework on or off.
async function shared(t, { light = true, people = () => [OWNER, { ...SHEN, role: 'member' }, { ...ZHI, role: 'viewer' }].map(person => ({ role: 'owner', ...person })) } = {}) {
  const h = sheetStart()
  t.after(() => h.stop())
  const crew = await sheetTeam(h)
  h.rt.state.rulePackDefs = DEFS
  h.rt.state.prefs = { ...h.rt.state.prefs, rulePacks: light ? ['base'] : [] }
  const before = globalThis[REMOTE]
  globalThis[REMOTE] = { ...(before ?? {}), roomPeople: people }
  t.after(() => { if (before === undefined) delete globalThis[REMOTE]; else globalThis[REMOTE] = before })
  const room = () => h.rt.state.rooms[crew.room.id]
  const viewRoom = async () => (await h.call('state', {})).value.rooms.find(entry => entry.id === crew.room.id)
  return { h, crew, room, viewRoom }
}

test('post_to_group (light on): the line keeps whom it names, the result says so; a stray is told back with the colleagues', async (t) => {
  const { crew, room, viewRoom } = await shared(t)
  const { result } = await crew.post({ message: '@沈启明 东安东华纺织已经并网' })
  assert.match(result, /Mentioned 沈启明: their Qiao marks it "@me" for them\./)
  const line = room().log.findLast(entry => entry.text?.includes('东华纺织'))
  assert.deepEqual(line.mentions, ['a1'])
  assert.equal(typeof line.mentionAt, 'number')
  assert.equal(line.text, '@沈启明 东安东华纺织已经并网', 'the words are not changed')
  const view = await viewRoom()
  const entry = view.mentionLog.find(item => item.seq === line.seq)
  assert.deepEqual({ to: entry.to, who: entry.who, text: entry.text }, { to: ['a1'], who: '小巧', text: '@沈启明 东安东华纺织已经并网' })
  const stray = await crew.post({ message: '@小沈 周一调试' })
  assert.match(stray.result, /"@小沈" matches no one in "Ship", so it reached nobody; the colleagues here are 沈启明, 知足\./)
  assert.equal(room().log.findLast(entry => entry.text?.includes('周一调试')).mentions, undefined)
})

test('lines from the owner and colleagues: a colleague naming the owner reaches the owner; "@所有人" past the day\'s count is kept quiet', async (t) => {
  const { h, room, viewRoom } = await shared(t)
  Object.assign(room(), { log: [], seq: 0, seen: {} })
  h.rt.qiaoAppendRoom(room(), { who: '沈启明', by: { account: 'a1', name: '沈启明' }, text: '@王总 数据好了' })
  assert.deepEqual(room().log.at(-1).mentions, ['o'])
  h.rt.qiaoAppendRoom(room(), { who: 'User', text: '@知足 你也看下' })
  assert.deepEqual(room().log.at(-1).mentions, ['a3'])
  for (let i = 0; i < ALL_PER_DAY + 1; i += 1) h.rt.qiaoAppendRoom(room(), { who: 'User', text: `@所有人 第${i + 1}次` })
  const alls = room().log.filter(entry => entry.text?.startsWith('@所有人'))
  assert.deepEqual(alls.map(entry => entry.mentionQuiet === true), [false, false, false, true])
  assert.deepEqual(alls.at(-1).mentions, ['a1', 'a3'], 'still marked for them')
  // A notice is no line anyone wrote.
  h.rt.qiaoAppendRoom(room(), { who: 'Qiao', kind: 'notice', reason: 'final', names: ['@沈启明'] })
  assert.equal(room().log.at(-1).mentions, undefined)
  const view = await viewRoom()
  const byOwner = view.mentionLog.find(item => item.to?.includes('a3') && !item.text.startsWith('@所有人'))
  assert.equal(byOwner.who, '王总')
  assert.equal(byOwner.user, true)
  assert.equal(view.mentionLog.find(item => item.to?.includes('o')).by, 'a1')
  assert.equal(view.mentionLog.at(-1).quiet, true)
})

test('a group nobody shares: nothing marked, nothing said, light on or not', async (t) => {
  const { crew, room, viewRoom } = await shared(t, { people: () => [] })
  const { result } = await crew.post({ message: '@小沈 周一调试' })
  assert.doesNotMatch(result, /matches no one|Mentioned/)
  assert.ok(room().log.every(entry => entry.mentions === undefined))
  assert.equal((await viewRoom()).mentionLog, undefined)
})

test('the member view marks the group only when the grant says so', async (t) => {
  const { h } = await shared(t)
  const mark = globalThis[Symbol.for('qiao.bot.remote')]
  assert.equal(mark.mentionsOn(), true)
  const full = { revision: 1, rooms: [{ id: 'r1', members: [] }], bots: [], work: {} }
  const grant = (extra = {}) => ({ account: 'a1', name: '沈启明', rooms: { r1: { role: 'member', approver: false, people: [], ...extra } } })
  assert.deepEqual(memberView(full, grant()).rooms[0].share, { role: 'member', approver: false })
  assert.deepEqual(memberView(full, grant({ mentions: true })).rooms[0].share, { role: 'member', approver: false, mentions: true })
})

test('a failure reading the @ never stops the line going in; a revised line is read again from its new words', async (t) => {
  const { h, room } = await shared(t)
  Object.assign(room(), { log: [], seq: 0, seen: {} })
  const before = h.rt.qiaoRoomPeople
  h.rt.qiaoRoomPeople = () => [{ account: 'a1', get name() { throw new Error('boom') } }]
  h.rt.qiaoAppendRoom(room(), { who: 'User', text: '@沈启明 看' })
  assert.equal(room().log.at(-1).text, '@沈启明 看')
  assert.equal(room().log.at(-1).mentions, undefined)
  h.rt.qiaoRoomPeople = before
})

// Step 2 (§3.3): the knowledge base reminds the people a line names, through dsh-qiao-remote's mentionNotify.
const notifier = (answer = async input => Object.fromEntries(input.accounts.map(account => [account, 'pushed']))) => {
  const calls = []
  return { calls, mentionNotify: async input => { calls.push(input); return answer(input) } }
}

test('deliveryNote: what the knowledge base did, in a few words per outcome', () => {
  const names = { a1: '沈启明', a3: '知足', o: '王总' }
  const nameOf = account => names[account]
  assert.equal(deliveryNote({ a1: 'pushed' }, nameOf), ' 沈启明 was notified on their Qiao or phone.')
  assert.equal(deliveryNote({ a1: 'offline', a3: 'quiet' }, nameOf), ' 沈启明 is offline with no phone to notify: kept as unread until they open Qiao. Quiet hours for 知足: kept as unread, no notification now.')
  assert.match(deliveryNote({ a1: 'merged', a3: 'capped', o: 'muted' }, nameOf), /沈启明 had a notice from this group a moment ago.*limit is reached for 知足.*王总 turned notifications off/)
  assert.equal(deliveryNote(null, nameOf), '')
  assert.equal(deliveryNote({}, nameOf), '')
})

test('post_to_group (light on): the knowledge base is asked once, without the words; the answer is kept on the line and told back', async (t) => {
  const { crew, room } = await shared(t)
  const kb = notifier()
  globalThis[REMOTE].mentionNotify = kb.mentionNotify
  const { result } = await crew.post({ message: '@沈启明 东安东华纺织已经并网' })
  assert.match(result, /Mentioned 沈启明: their Qiao marks it "@me" for them\. 沈启明 was notified on their Qiao or phone\./)
  assert.equal(kb.calls.length, 1)
  const call = kb.calls[0]
  assert.deepEqual({ ...call, at: typeof call.at }, { roomId: crew.room.id, accounts: ['a1'], sender: '小巧', kind: 'mention', at: 'number' })
  assert.ok(!JSON.stringify(call).includes('东华纺织'), 'no words of the post go to the knowledge base')
  await new Promise(resolve => setTimeout(resolve, 0))
  const line = room().log.findLast(entry => entry.text?.includes('东华纺织'))
  assert.deepEqual(line.mentionDelivered, { a1: 'pushed' }, 'the line took the answer the post got, and was not asked for again')
  assert.equal(kb.calls.length, 1)
  // "@所有人" goes as kind all, when its line is in (the day's count first); a line naming nobody asks nothing.
  await crew.post({ message: '@所有人 周一调试' })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual({ accounts: kb.calls[1].accounts, kind: kb.calls[1].kind }, { accounts: ['a1', 'a3'], kind: 'all' })
  await crew.post({ message: '@小沈 看一下' })
  assert.equal(kb.calls.length, 2)
})

test('a failing or slow knowledge base never stops the post; the line goes in and the result says only what is known', async (t) => {
  const { crew, room, h } = await shared(t)
  const warnings = []
  const warn = h.rt.warn
  h.rt.warn = (...args) => { warnings.push(args.join(' ')); return warn?.(...args) }
  t.after(() => { h.rt.warn = warn })
  globalThis[REMOTE].mentionNotify = async () => { throw new Error('kb down') }
  const { result } = await crew.post({ message: '@沈启明 并网了' })
  assert.match(result, /Mentioned 沈启明: their Qiao marks it "@me" for them\./)
  assert.doesNotMatch(result, /notified on|offline with|Quiet hours|limit is reached|turned notifications off/)
  assert.ok(room().log.some(entry => entry.text === '@沈启明 并网了'))
  assert.equal(room().log.findLast(entry => entry.text === '@沈启明 并网了').mentionDelivered, undefined)
  assert.ok(warnings.some(text => text.includes('kb down')))
  // No bridge (dsh-qiao-remote not running): nothing asked, nothing said.
  delete globalThis[REMOTE].mentionNotify
  const quiet = await crew.post({ message: '@沈启明 再看下' })
  assert.match(quiet.result, /Mentioned 沈启明: their Qiao marks it "@me" for them\./)
  assert.doesNotMatch(quiet.result, /notified on|offline with|Quiet hours/)
})

test('one ask per person and line: a revised line asks only for whom its new words add; a quiet "@所有人" asks nothing', async (t) => {
  const { h, room } = await shared(t)
  const kb = notifier()
  globalThis[REMOTE].mentionNotify = kb.mentionNotify
  Object.assign(room(), { log: [], seq: 0, seen: {} })
  h.rt.qiaoAppendRoom(room(), { who: '沈启明', by: { account: 'a1', name: '沈启明' }, text: '@王总 数据好了' })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(kb.calls.map(call => [call.accounts, call.sender]), [[['o'], '沈启明']], 'a colleague naming the owner reaches the owner\'s phone')
  assert.deepEqual(room().log.at(-1).mentionDelivered, { o: 'pushed' })
  // The same line read again (revise) with one more person: only the new one is asked for.
  const line = room().log.at(-1)
  const again = h.rt.qiaoLineMentions(room(), { ...line, text: '@王总 @知足 数据好了' })
  assert.deepEqual(again.mentions, ['o', 'a3'])
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.deepEqual(kb.calls.at(-1).accounts, ['a3'])
  h.rt.qiaoLineMentions(room(), { ...line, text: '@王总 @知足 数据好了！' })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(kb.calls.length, 2, 'nobody new: not asked again')
  for (let i = 0; i < ALL_PER_DAY + 1; i += 1) h.rt.qiaoAppendRoom(room(), { who: 'User', text: `@所有人 第${i + 1}次` })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(kb.calls.length, 2 + ALL_PER_DAY, 'the quiet one is only marked')
  assert.equal(kb.calls.at(-1).sender, '王总')
})

test('past the day\'s limit (capped): the user hears it once in the main Bot\'s chat, as a line of the host', async (t) => {
  const { h, room } = await shared(t)
  globalThis[REMOTE].mentionNotify = async input => Object.fromEntries(input.accounts.map(account => [account, 'capped']))
  const lines = []
  const hostLine = h.rt.qiaoHostLine
  h.rt.qiaoHostLine = async (sessionId, data) => { lines.push({ sessionId, data }) }
  t.after(() => { h.rt.qiaoHostLine = hostLine })
  Object.assign(room(), { log: [], seq: 0, seen: {} })
  h.rt.qiaoAppendRoom(room(), { who: 'User', text: '@沈启明 一' })
  h.rt.qiaoAppendRoom(room(), { who: 'User', text: '@沈启明 二' })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(lines.length, 1)
  assert.equal(lines[0].sessionId, h.rt.chatOf(h.rt.state.mainBotIds[0]))
  assert.equal(lines[0].data.reason, 'mention-capped')
  assert.match(lines[0].data.text, /王总 今天在「Ship」里 @ 沈启明 已到提醒上限/)
  assert.deepEqual(room().log.at(-1).mentionDelivered, { a1: 'capped' })
})

test('a post and its line are paired by the post\'s own id, not by words: two posts starting alike each keep their own answer, asked once each', async (t) => {
  const { crew, room } = await shared(t)
  const outcomes = ['pushed', 'quiet']
  const kb = notifier(async input => Object.fromEntries(input.accounts.map(account => [account, outcomes.shift()])))
  globalThis[REMOTE].mentionNotify = kb.mentionNotify
  // Alike in their first words only (step 3 sends back a post nearly the same as an unread one).
  const same = '@沈启明 东安东华纺织周一调试的事情'
  const first = await crew.post({ message: `${same}：逆变器参数表已经更新到共享盘第三版，请核对（一）` })
  const second = await crew.post({ message: `${same}：周一早上八点到现场，带上绝缘手套和万用表（二）` })
  assert.match(first.result, /沈启明 was notified/)
  assert.match(second.result, /Quiet hours for 沈启明/)
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(kb.calls.length, 2, 'each post asked once; its line did not ask again')
  assert.deepEqual(room().log.find(entry => entry.text?.endsWith('（一）')).mentionDelivered, { a1: 'pushed' })
  assert.deepEqual(room().log.find(entry => entry.text?.endsWith('（二）')).mentionDelivered, { a1: 'quiet' })
  assert.equal(typeof room().log.find(entry => entry.text?.endsWith('（一）')).mentionAsk, 'string')
})

test('§19.8 follow-up: two colleagues by the same name are both reached; a revised "@所有人" line is not counted again', async (t) => {
  const twins = mentionTargets('@张伟 看下报价', { bots: BOTS, colleagues: [{ account: 'z1', name: '张伟' }, { account: 'z2', name: '张伟' }, ZHI] })
  assert.deepEqual(twins.accounts, ['z1', 'z2'])
  // A colleague by the same name as the one writing still reaches the other.
  assert.deepEqual(mentionTargets('@张伟 看下', { bots: BOTS, colleagues: [{ account: 'z1', name: '张伟' }, { account: 'z2', name: '张伟' }], author: { account: 'z1' } }).accounts, ['z2'])

  const { h, room } = await shared(t)
  Object.assign(room(), { log: [], seq: 0, seen: {} })
  for (let i = 0; i < ALL_PER_DAY - 1; i += 1) h.rt.qiaoAppendRoom(room(), { who: 'User', text: `@所有人 第${i + 1}次` })
  const line = room().log.at(-1)
  // Revised twice with "@所有人" still in it: the day's count does not move.
  for (const text of ['@所有人 第二次（改）', '@所有人 第二次（再改）']) {
    const fields = h.rt.qiaoLineMentions(room(), { ...line, text }, line)
    assert.equal(fields.mentionQuiet, undefined)
  }
  h.rt.qiaoAppendRoom(room(), { who: 'User', text: '@所有人 第三次' })
  assert.equal(room().log.at(-1).mentionQuiet, undefined, 'the third line of the day is still sent out')
  h.rt.qiaoAppendRoom(room(), { who: 'User', text: '@所有人 第四次' })
  assert.equal(room().log.at(-1).mentionQuiet, true)
})

// 工作过程：详细 / 简洁 / 极简 (Bot spec §35, 2026-11-25; qiao/process-level.js, qiao/group-process.js):
// the team pref that took the place of the 极简模式 switch, its move from `prefs.brief`, pages and
// hosts from before, and whom each group line is for under 极简 (the lines between Bots show as
// their rows' status, with no rewrite call).
//
//   vendor/dsh/node --test scripts/qiao-bot/process.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { normalizeProcess, processOf, processValue, setProcess } from '../../internal/app/plugins/qiao-bot/qiao/process-level.js'
import { ROW_RECORD, audienceOf, rowLineState } from '../../internal/app/plugins/qiao-bot/qiao/group-process.js'
import { lineTagsOf, replyItem, roomItems } from '../../internal/app/plugins/qiao-bot/qiao/room-chat.js'
import { SOURCE_KIND } from '../../internal/app/plugins/qiao-bot/src/host/constants.js'
import { roomTurns, settle, start, team, turnFor, waitFor } from './sheet-harness.js'

// ---------------------------------------------------------------------------
// The level and its move.

test('the level from the prefs: brief on is 极简; process tells 简洁 from 详细 when it is off', () => {
  assert.equal(processOf(undefined), 'detail')
  assert.equal(processOf({}), 'detail')
  assert.equal(processOf({ brief: true }), 'minimal')
  assert.equal(processOf({ process: 'concise' }), 'concise')
  assert.equal(processOf({ process: 'minimal' }), 'detail', 'an older host turned brief off: 详细')
  assert.equal(processOf({ process: 'concise', brief: true }), 'minimal', 'an older host turned brief on: 极简')
  assert.deepEqual(['detail', 'concise', 'minimal', null, 'loud'].map(processValue), ['detail', 'concise', 'minimal', 'detail', undefined])
  const prefs = {}
  setProcess(prefs, 'minimal')
  assert.deepEqual(prefs, { process: 'minimal', brief: true })
  setProcess(prefs, 'concise')
  assert.deepEqual(prefs, { process: 'concise' })
  setProcess(prefs, 'detail')
  assert.deepEqual(prefs, {})
})

test('the move both ways: brief on becomes 极简, off stays 详细; an older host\'s switch wins; nothing else changes', () => {
  const on = { prefs: { brief: true, theme: 'x' } }
  assert.equal(normalizeProcess(on), true)
  assert.deepEqual(on.prefs, { brief: true, theme: 'x', process: 'minimal' })
  assert.equal(normalizeProcess(on), false, 'once')
  const off = { prefs: { theme: 'x' } }
  assert.equal(normalizeProcess(off), false)
  assert.deepEqual(off.prefs, { theme: 'x' })
  const concise = { prefs: { process: 'concise' } }
  assert.equal(normalizeProcess(concise), false)
  assert.deepEqual(concise.prefs, { process: 'concise' })
  // An older host opened the team and turned 极简模式 off, or on.
  const turnedOff = { prefs: { process: 'minimal' } }
  assert.equal(normalizeProcess(turnedOff), true)
  assert.deepEqual(turnedOff.prefs, {})
  const turnedOn = { prefs: { process: 'concise', brief: true } }
  assert.equal(normalizeProcess(turnedOn), true)
  assert.deepEqual(turnedOn.prefs, { process: 'minimal', brief: true })
})

test('a team saved with 极简模式 on loads as 极简 and is saved so; one saved off loads as 详细', async (t) => {
  for (const [prefs, level] of [[{ brief: true }, 'minimal'], [{}, 'detail'], [{ process: 'minimal' }, 'detail'], [{ process: 'concise' }, 'concise']]) {
    const home = mkdtempSync(join(tmpdir(), 'qiao-process-'))
    writeFileSync(join(home, 'state.json'), JSON.stringify({ ...TEAM, prefs }))
    const h = start({ home })
    t.after(() => h.stop())
    const view = (await h.call('state', {})).value
    assert.equal(processOf(view.prefs), level, JSON.stringify(prefs))
    assert.equal(view.prefs.process, level === 'detail' ? undefined : level)
    assert.equal(view.prefs.brief === true, level === 'minimal')
    await h.rt.save()
    const saved = JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).prefs
    assert.equal(saved.process, level === 'detail' ? undefined : level)
    assert.equal(saved.brief, level === 'minimal' ? true : undefined)
  }
})
const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: { m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '助理', model: 'deepseek/deepseek-v4-flash', instructions: '', createdAt: 1 } },
  rooms: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

test('set-prefs: process sets the level and keeps brief for older readers; brief from an older page maps; the host says it knows process', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const known = (await h.call('state', {})).value.prefsKnown
  assert.ok(known.includes('process') && known.includes('brief'), 'a phone from before still finds its switch')
  assert.deepEqual(pick((await h.call('set-prefs', { process: 'concise' })).value), { process: 'concise' })
  assert.deepEqual(h.rt.state.prefs.brief, undefined)
  assert.deepEqual(pick((await h.call('set-prefs', { process: 'minimal' })).value), { process: 'minimal', brief: true })
  // A page or phone from before: the switch.
  assert.deepEqual(pick((await h.call('set-prefs', { brief: false })).value), { process: 'detail' })
  assert.deepEqual(pick((await h.call('set-prefs', { brief: true })).value), { process: 'minimal', brief: true })
  assert.deepEqual(pick((await h.call('set-prefs', { process: null })).value), { process: 'detail' })
  assert.equal((await h.call('set-prefs', { process: 'loud' })).value, undefined)
  assert.equal(processOf(h.rt.state.prefs), 'detail', 'a refused level changes nothing')
})
const pick = prefs => ({ process: prefs.process ?? 'detail', ...(prefs.brief === true ? { brief: true } : {}) })

// ---------------------------------------------------------------------------
// Whom a group line is for.

test('whom a group line is for: the cases that matter', () => {
  // The user's @ of a member: its row was handed out by the user; its answer is for them.
  assert.deepEqual(audienceOf({ row: { id: 'g-1', by: 'user' } }), { aud: 'user', row: 'g-1' })
  // The lead's dispatch (a line that calls members), wherever it comes from.
  assert.deepEqual(audienceOf({ calls: true }), { aud: 'bots' })
  assert.deepEqual(audienceOf({ calls: true, row: { id: 'g-1', by: 'user' } }), { aud: 'bots', row: 'g-1' })
  // A member's result, progress or acknowledgement on a row a Bot handed out.
  assert.deepEqual(audienceOf({ row: { id: 'g-2', by: 'lead' } }), { aud: 'bots', row: 'g-2' })
  // The lead acknowledging a result while the others still work (a Bot called its seat).
  assert.deepEqual(audienceOf({ leadsOpen: true, calledByBot: true }), { aud: 'bots' })
  // The lead answering the user's @ while rows are out; the report of a task the group ran
  // itself, once its rows are all at an end; plain talk of a group with no task.
  assert.deepEqual(audienceOf({ leadsOpen: true, calledByBot: false }), { aud: 'user' })
  assert.deepEqual(audienceOf({ leadsOpen: false, calledByBot: true }), { aud: 'user' })
  assert.deepEqual(audienceOf({}), { aud: 'user' })
  // Said so by the one that posts it: a side answer, a tell_user line.
  assert.deepEqual(audienceOf({ said: 'user', calls: true, row: { id: 'g-2', by: 'lead' } }), { aud: 'user', row: 'g-2' })
  assert.deepEqual(audienceOf({ said: 'bots' }), { aud: 'bots' })
  assert.deepEqual(['queued', 'working', 'background', 'waiting-user', 'returned', 'timeout', 'passed', 'failed'].map(rowLineState), ['working', 'working', 'working', 'working', 'done', 'done', 'done', 'failed'])
})

test('the group\'s items keep whom a line is for, its row and whether it was written mid-work; lines from before have none', () => {
  assert.deepEqual(lineTagsOf({ aud: 'bots', row: 'g-1', stepLine: true }), { aud: 'bots', row: 'g-1', step: true })
  assert.deepEqual(lineTagsOf({ aud: 'nobody', row: '' }), {})
  assert.deepEqual(replyItem({ botId: 'b1', name: 'Dev', text: '查完了', aud: 'bots', row: 'g-1', time: 3 }, 'c1'), { callId: 'c1', time: 3, kind: 'bot', botId: 'b1', name: 'Dev', text: '查完了', aud: 'bots', row: 'g-1' })
  assert.deepEqual(replyItem({ botId: 'b1', name: 'Dev', text: '还在查', stepLine: true, time: 3 }, 'c1').step, true)
  const post = { type: 'user/message', seq: 4, time: 5, data: { source: { kind: SOURCE_KIND, role: 'post', senderName: '小巧', senderSessionId: 'm1', aud: 'bots' }, content: [{ type: 'text', text: '[Group post from 小巧]\n@Dev 查一下' }] } }
  const old = { type: 'user/message', seq: 5, time: 6, data: { source: { kind: SOURCE_KIND, role: 'post', senderName: '小巧', senderSessionId: 'm1' }, content: [{ type: 'text', text: '[Group post from 小巧]\n好的' }] } }
  assert.deepEqual(roomItems([post, old], 'r1'), [
    { kind: 'bot', botId: 'm1', name: '小巧', text: '@Dev 查一下', aud: 'bots', seq: 4, time: 5 },
    { kind: 'bot', botId: 'm1', name: '小巧', text: '好的', seq: 5, time: 6 },
  ])
})

// Through real rounds (fast: the task sheet off; and strict): the lead's dispatch, the member's
// result to the lead, the user's @ of a member, and no rewrite asked for under 极简.
for (const [strict, level] of [[false, 'minimal'], [true, 'concise'], [true, 'minimal']]) {
  test(`through a real round (${strict ? '严格' : '快速'}, ${level}): the dispatch and the result are between Bots, the answer to the user's @ is for the user; each row ends with its line in the group; mid-work lines are marked (posted under 简洁 only); no rewrite`, async (t) => {
    const h = start()
    t.after(() => h.stop())
    const crew = await team(h)
    if (strict) await h.call('set-prefs', { taskSheet: true })
    await h.call('set-prefs', { process: level })
    let plain = 0
    h.rt.qiaoPlainWant = () => { plain += 1 }
    const records = []
    h.rt.qiaoAppendRecord = (session, type, data) => { records.push({ sessionId: session.id, event: { type, data, time: Date.now(), ignorable: true } }) }

    const { running } = await crew.post(strict
      ? { goal: '告诉用户插件页为什么一直加载', parts: [{ to: 'Dev', what: '查插件页一直加载', done_when: '原因' }] }
      : { message: '@Dev 查一下插件页为什么一直加载' })
    // The lead's post that hands Dev the work: between Bots.
    const posted = h.sent.findLast(entry => entry.sessionId === crew.room.id && entry.message.source.role === 'post')
    assert.equal(posted.message.source.aud, 'bots')
    await crew.endTurn()
    h.rt.live.delete(crew.chat)
    const dev = await turnFor(h.sent)
    assert.equal(crew.who(dev), 'Dev')
    // A line Dev writes with a tool call while it works.
    await h.answer(dev.sessionId, dev.message.source.exchangeId, '是缓存，清掉就好', 1, { kind: 'completed' }, async () => {
      await h.emit(dev.sessionId, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '我先看日志' }, { type: 'tool-call', id: 'c-log', name: 'bash', arguments: '{}' }] } } })
      // The command runs (so its line is not the one the turn's result takes the place of).
      h.rt.workRoomTurn(dev.sessionId, 'bash')
    })
    for (let n = 2; n < 6; n += 1) {
      const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
      if (next === undefined) break
      await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
    }
    const replies = JSON.parse(await running).replies
    const result = replies.find(reply => reply.botId === crew.ids.Dev && reply.text === '是缓存，清掉就好')
    const devRow = Object.values(h.rt.state.qiaoSteps).flat().find(step => step.kind === 'group' && step.botId === crew.ids.Dev)
    assert.ok(devRow, 'Dev has a row')
    assert.deepEqual([result.aud, result.row, result.stepLine], ['bots', devRow.id, undefined], 'its result to the lead is between Bots, on its row')
    const mid = replies.find(reply => reply.botId === crew.ids.Dev && reply.text === '我先看日志')
    assert.deepEqual([mid?.aud, mid?.row, mid?.stepLine], ['bots', devRow.id, true], 'a mid-work line, for the page to fold')
    // Its row's line, in the group's own Session, once it is at an end.
    const line = await waitFor(() => records.find(entry => entry.event.type === ROW_RECORD && entry.event.data.row === devRow.id))
    assert.ok(line, 'the row\'s line is kept in the group')
    assert.equal(line.sessionId, crew.room.id)
    assert.deepEqual([line.event.data.botId, line.event.data.state], [crew.ids.Dev, 'done'])
    const item = h.rt.qiaoRecordItem(line.event)
    assert.deepEqual([item.kind, item.row, item.state, item.botId], ['rowline', devRow.id, 'done', crew.ids.Dev])

    // The user's @ of Dev: its answer is for the user.
    await h.compose(crew.room.id, '@Dev 缓存在哪')
    await h.emit(crew.room.id, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '@Dev 缓存在哪' }] } })
    const again = h.relay(crew.room.id)
    const asked = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 500)
    assert.equal(crew.who(asked), 'Dev')
    await h.answer(asked.sessionId, asked.message.source.exchangeId, '在 ~/Library/Caches 里', 10)
    for (let n = 11; n < 15; n += 1) {
      const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
      if (next === undefined) break
      await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
    }
    const answer = JSON.parse(await again).replies.find(reply => reply.text === '在 ~/Library/Caches 里')
    assert.equal(answer.aud, 'user')
    // No row line for a row the user handed out: its answer shows as written.
    await settle(60)
    const userRow = Object.values(h.rt.state.qiaoSteps).flat().find(step => step.kind === 'group' && step.by === 'user')
    if (userRow !== undefined) assert.ok(!records.some(entry => entry.event.data.row === userRow.id))
    assert.equal(plain, 0, 'no rewrite is asked for')
  })
}

test('a group\'s own task: the lead\'s report once the rows are at an end is for the user; its word while one still works, called by a member, is not', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const room = h.rt.roomOf(crew.room.id)
  const lead = h.rt.botOf(crew.chief)
  const seat = 'seat-of-lead'
  room.sessions = { ...(room.sessions ?? {}), [crew.chief]: seat }
  h.rt.groupOwners.set(seat, { roomId: room.id, botId: crew.chief })
  const open = { id: 'g-9', kind: 'group', roomId: room.id, botId: crew.ids.Dev, by: crew.chief, row: 'working' }
  h.rt.qiaoRowsIn = () => [{ taskId: 't1', step: open }]
  // A member called the lead's seat (its result came back).
  await h.emit(seat, { type: 'user/message', data: { source: { kind: SOURCE_KIND, role: 'room', exchangeId: 'x1', askedBy: crew.ids.Review }, content: [{ type: 'text', text: 'Review finished' }] } })
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '收到，等 Dev'), { aud: 'bots' })
  open.row = 'returned'
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '都查完了：是缓存的问题，清掉就好'), { aud: 'user' })
  // The user's @ of the lead while Dev still works: its answer is for the user.
  open.row = 'working'
  await h.emit(seat, { type: 'user/message', data: { source: { kind: SOURCE_KIND, role: 'room', exchangeId: 'x2' }, content: [{ type: 'text', text: 'the user mentioned you' }] } })
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, 'Dev 还在查缓存'), { aud: 'user' })
  // A line that hands out work is between Bots, whoever opened the turn.
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '@Review 你也看看'), { aud: 'bots' })
})

test('a Main Bot\'s post_to_group: for people unless it calls a member Bot or hands out parts (rule packs §19.1-1)', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const room = h.rt.roomOf(crew.room.id)
  const lead = h.rt.botOf(crew.chief)
  const seat = 'seat-of-lead-2'
  room.sessions = { ...(room.sessions ?? {}), [crew.chief]: seat }
  h.rt.groupOwners.set(seat, { roomId: room.id, botId: crew.chief })
  // Rows it handed out still work and a member called its seat last: a seat line would be 'bots'.
  h.rt.qiaoRowsIn = () => [{ taskId: 't1', step: { id: 'g-7', kind: 'group', roomId: room.id, botId: crew.ids.Dev, by: crew.chief, row: 'working' } }]
  await h.emit(seat, { type: 'user/message', data: { source: { kind: SOURCE_KIND, role: 'room', exchangeId: 'y1', askedBy: crew.ids.Review }, content: [{ type: 'text', text: 'Review finished' }] } })
  const post = { dispatch: true, release: 'user' }
  // The real one: a colleague (no Bot of that name) named from the private chat.
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '@沈启明 东安东华纺织已经并网，麻烦看一下', post), { aud: 'user' })
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '今天的数据都更新好了', post), { aud: 'user' })
  // Real hand-outs stay between Bots: a member Bot named, @所有人, parts or a named member cut to a file.
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '@Review 看一下这个改动', post), { aud: 'bots' })
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '@沈启明 知道一下；@Dev 把并网数据导出来', post), { aud: 'bots' })
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '@所有人 下午三点前交', post), { aud: 'bots' })
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '[A long message: 9000 characters…]', { ...post, handsOut: true }), { aud: 'bots' })
  // Said so stays as said (task-sheet hand-outs, side answers).
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '@沈启明 好的', { ...post, aud: 'bots' }), { aud: 'bots' })
})

test('§20.1-4 a post for people that ends with an @ of a member Bot stays for the user (light framework on); hand-outs stay between Bots', async (t) => {
  const { tailCall } = await import('../../internal/app/plugins/qiao-bot/qiao/group-process.js')
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const room = h.rt.roomOf(crew.room.id)
  const lead = h.rt.botOf(crew.chief)
  const seat = 'seat-of-lead-3'
  room.sessions = { ...(room.sessions ?? {}), [crew.chief]: seat }
  h.rt.groupOwners.set(seat, { roomId: room.id, botId: crew.chief })
  h.rt.qiaoRoomPeople = () => [{ account: 'a1', name: '王总', role: 'owner' }]
  const answer = '王总，储能柜报价汇总如下：\n- 215 kWh：18.6 万\n- 261 kWh：21.9 万\n@Dev 把这两行同步进报价表'
  const post = { dispatch: true }
  h.rt.state.rulePackDefs = { lab: { id: 'lab', version: 1, habits: [], numbers: {} } }
  h.rt.state.prefs = { ...h.rt.state.prefs, rulePacks: ['lab'] }
  // On: the user's name before, the @ on the last line: for the user.
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, answer, post), { aud: 'user' })
  // Only speaking to a person at the start counts; an answer without that is a hand-off (review 2026-12-12).
  room.log = [...(room.log ?? []), { seq: 99, who: 'User', text: '215 kWh 的报价数据给我' }]
  for (const text of ['215 kWh 报价数据如下：18.6 万\n@Dev 同步进表', '报价表多少钱我让景行算\n@Dev 算一下', '合同整理交给景行\n@Dev 整理合同', '并网资料\n@Dev 收一下并网资料']) {
    assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, text, { ...post, release: 'user' }), { aud: 'bots' }, text)
  }
  // Still hand-outs: parts, a post cut to a file, an @ not on the last line, the @ alone, nothing for people.
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, answer, { ...post, handsOut: true, parts: true }), { aud: 'bots' })
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, answer, { ...post, handsOut: true, length: 9000 }), { aud: 'bots' })
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '@Dev 王总要报价\n@Review 也看看', { ...post, release: 'user' }), { aud: 'bots' })
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '@Dev 把报价同步进表', { ...post, release: 'user' }), { aud: 'bots' })
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, '报价表要更新\n@Dev 把这两行同步进去', post), { aud: 'bots' })
  // A member's line on a row a Bot handed out stays between Bots.
  h.rt.qiaoSeatStep = () => ({ step: { id: 'g-5', kind: 'group', by: crew.chief } })
  h.rt.qiaoIsRow = () => true
  assert.deepEqual(h.rt.qiaoGroupAudience(room, lead, answer, post), { aud: 'bots', row: 'g-5' })
  // The pure check.
  const bots = [{ id: 'b1', name: 'Dev' }, { id: 'b2', name: '小巧' }]
  assert.equal(tailCall('王总，好了\n@Dev 跟进', bots, 'b2', { people: ['王总'] }), true)
  assert.equal(tailCall('@王总 好了\n@Dev 跟进', bots, 'b2', { people: ['王总'] }), true)
  assert.equal(tailCall('王总，好了\n@所有人 跟进', bots, 'b2', { people: ['王总'] }), false)
  assert.equal(tailCall('好了，王总说的那份\n@Dev 跟进', bots, 'b2', { people: ['王总'] }), false, 'a name inside is not speaking to them')
})

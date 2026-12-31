// The task sheet's scheduling (Bot spec §39.5–§39.10, step 3 of §39.12), behind the team switch
// `prefs.taskSheet`: what a hand-off says (qiao/dispatch.js), and with the switch off, nothing
// changes. The cases follow the team log of 2026-11-21 to 11-25 (§39.1).
//
//   vendor/dsh/node --test scripts/qiao-bot/task-sheet.test.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { callLimitOf, checkParts, composeParts, defaultLimit, limitOf } from '../../internal/app/plugins/qiao-bot/qiao/dispatch.js'
import { roomTurns, settle, start, team, turnFor, waitFor } from './sheet-harness.js'

// The user's own small-task model (dsh-qiao-local).
globalThis[Symbol.for('qiao.own-models')] = { smallNow: () => ({ provider: 'deepseek', model: 'deepseek-v4-flash' }) }

const rows = rt => Object.values(rt.state.qiaoSteps ?? {}).flat().filter(step => typeof step.row === 'string')
const rowOf = (rt, botId) => rows(rt).filter(step => step.botId === botId).at(-1)
const sheetOn = h => h.call('set-prefs', { taskSheet: true })
// The usual time limits, in place of their safety values (qiao/rules.js).
const usualLimits = h => h.call('set-prefs', { lightRules: ['H-row-time-limit', 'H-limit-continues'] })
const live = (h, exec, turn = 7) => h.rt.live.get(exec.agent.id) ?? h.rt.live.set(exec.agent.id, { turn, texts: [], shown: 0, since: Date.now() })

test('the limit a part gets by default: the first action word says looking into or making', () => {
  // 11-24: 苏木 looked into "插件页一直加载" for 28 minutes; 11-25: "看看客户端可以发版了吗" was a question.
  assert.equal(defaultLimit('查插件页一直加载'), 15)
  assert.equal(defaultLimit('看看客户端可以发版了吗'), 15)
  assert.equal(defaultLimit('查一下为什么写入失败'), 15, 'the first word decides')
  assert.equal(defaultLimit('把这两处改了再提交'), 30)
  assert.equal(defaultLimit('Write the release notes'), 30)
  assert.equal(defaultLimit('什么都没说'), 15)
  assert.equal(limitOf(45, '查'), 45)
  assert.equal(limitOf(9999, '查'), 240)
  assert.equal(limitOf('x', '改'), 30)
})

test('parts are checked: members of the group, known waits, no ring', () => {
  const members = ['苏木', '陆离', '小满']
  assert.match(checkParts([{ to: '阿岚', what: '查', done_when: '原因' }], { members }).error, /not a member/)
  assert.match(checkParts([{ to: '苏木', what: '查' }], { members }).error, /done_when is missing/)
  assert.match(checkParts([{ to: '苏木', what: '查', done_when: 'x', after: ['阿岚'] }], { members }).error, /no part in this post or earlier/)
  assert.match(checkParts([{ to: '苏木', what: 'a', done_when: 'x', after: ['陆离'] }, { to: '陆离', what: 'b', done_when: 'y', after: ['苏木'] }], { members }).error, /ring/)
  // Waiting for an earlier part of the task that is not back yet (§39.5): it queues until it is.
  const later = checkParts([{ to: '苏木', what: 'a', done_when: 'x', after: ['小满'] }], { members, earlier: new Map([['小满', true]]) })
  assert.equal(later.error, undefined)
  assert.deepEqual([later.parts[0].after, later.parts[0].waitsFor], [['小满'], ['小满']])
  assert.deepEqual(checkParts([{ to: '苏木', what: 'a', done_when: 'x', after: ['小满'] }], { members, earlier: new Map([['小满', false]]) }).parts[0].after, [], 'one that is back waits for nothing')
  const ok = checkParts([{ to: '@苏木', what: '改两处', done_when: '提交号' }, { to: '陆离', what: '复核', done_when: '通过或要改的地方', after: ['苏木'], limit_min: 10 }], { members })
  assert.equal(ok.error, undefined)
  assert.deepEqual(ok.parts.map(part => [part.to, part.after, part.limitMin]), [['苏木', [], undefined], ['陆离', ['苏木'], 10]])
  // The simplest form: who and what; the rest goes.
  const simple = checkParts([{ to: '苏木', what: '改两处', after: ['阿岚'] }, { to: '阿岚', what: 'x' }], { members, simple: true })
  assert.deepEqual(simple.parts.map(part => [part.to, part.after]), [['苏木', []]])
})

test('the post the parts make: one paragraph each, steps from the waits', () => {
  const { text, steps } = composeParts('这次发版', [
    { to: '小满', what: '改两处', doneWhen: '提交号', after: [] },
    { to: '苏木', what: '查日志', doneWhen: '原因', after: [] },
    { to: '陆离', what: '复核两处改动', doneWhen: '通过或要改的地方', after: ['小满', '苏木'] },
  ])
  assert.equal(text, '这次发版\n\n@小满 改两处\n完成标准：提交号\n\n@苏木 查日志\n完成标准：原因\n\n@陆离 复核两处改动（等 小满、苏木 交回以后）\n完成标准：通过或要改的地方')
  assert.deepEqual(steps, [['小满', '苏木'], ['陆离']])
  assert.equal(composeParts('', [{ to: 'Dev', what: 'fix it', doneWhen: 'the commit', after: [] }]).steps, undefined)
})

test('switch off: a hand-off without the new fields goes as before, and nothing is counted', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { inTurn, tool, ids, chief } = await team(h)
  for (const name of ['message_bot', 'post_to_group']) {
    const params = Object.keys(h.ctx.registeredTools.get(name).parameters?.properties ?? h.ctx.registeredTools.get(name).parameters ?? {})
    for (const key of ['done_when', 'goal', 'task', 'tell_user']) if (name === 'message_bot' || key !== 'done_when') assert.ok(params.includes(key) || JSON.stringify(h.ctx.registeredTools.get(name).parameters).includes(key), `${name} lists ${key} with the switch off too: the prefix stays the same`)
  }
  await inTurn(async (exec) => {
    live(h, exec)
    assert.match(await tool('message_bot', { to: 'Dev', message: '把登录页的报错查一下' }, exec), /^Delivered to Dev/)
  })
  const row = rowOf(h.rt, ids.Dev)
  assert.equal(row.sheet, undefined)
  assert.equal(row.limitMin, undefined)
  const root = Object.values(h.rt.state.works).find(work => work.root === true && work.to === chief)
  assert.equal(root.sheet, undefined)
  const day = Object.values(h.rt.state.qiaoInsights?.days ?? {})[0]
  assert.equal(day?.dispatch?.invalid, undefined)
})

test('a request stopped from the page closes', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { inTurn, tool, ids, chief } = await team(h)
  await inTurn(async (exec) => {
    live(h, exec)
    assert.match(await tool('message_bot', { to: 'Dev', message: '把登录页的报错查一下' }, exec), /^Delivered to Dev/)
  })
  const root = Object.entries(h.rt.state.works).find(([, work]) => work.root === true && work.to === chief)[0]
  // What 「全部停下」 does (qiao/stop.js): the work handed out is dropped, the request closes stopped.
  h.rt.dropWork(rowOf(h.rt, ids.Dev).id)
  h.rt.qiaoCloseStoppedRoot(root)
  assert.equal(h.rt.qiaoIsRoot(root), false)
  assert.equal(rowOf(h.rt, ids.Dev).row === 'failed' ? rowOf(h.rt, ids.Dev).reason : 'gone', rowOf(h.rt, ids.Dev).row === 'failed' ? 'withdrawn' : 'gone')
})

test('switch on: message_bot without done_when is refused once, then taken in its simplest form', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { inTurn, tool, ids, chief } = await team(h)
  await sheetOn(h)
  await inTurn(async (exec) => {
    live(h, exec)
    // The goal is never what refuses it (lab 2026-11-25): only the missing done_when does.
    await assert.rejects(tool('message_bot', { to: 'Dev', message: '把登录页的报错查一下' }, exec), (error) => /done_when is missing/.test(error.message) && !/goal/.test(error.message))
    // The second miss in a row in the same turn: who and what are enough.
    assert.match(await tool('message_bot', { to: 'Dev', message: '把登录页的报错查一下' }, exec), /^Delivered to Dev/)
  })
  const row = rowOf(h.rt, ids.Dev)
  assert.deepEqual([row.sheet, row.limitMin, row.doneWhen], [true, 15, undefined])
  const root = Object.values(h.rt.state.works).find(work => work.root === true && work.to === chief)
  assert.equal(root.sheet, true)
})

test('switch on: a full hand-off carries how it counts as done, its limit and the goal onto its row; a question needs none', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { inTurn, tool, ids, chief } = await team(h)
  await sheetOn(h)
  await inTurn(async (exec) => {
    live(h, exec)
    assert.match(await tool('message_bot', { to: 'Review', message: '上次发版是哪天？', ask: true, goal: '告诉用户客户端能不能发版' }, exec), /^Delivered to Review/)
    assert.match(await tool('message_bot', { to: 'Dev', message: '把这两处改了', done_when: '提交号，测试通过', limit_min: 20 }, exec), /^Delivered to Dev/)
  }, '看看客户端可以发版了吗')
  const root = Object.values(h.rt.state.works).find(work => work.root === true && work.to === chief)
  assert.equal(root.goal, '告诉用户客户端能不能发版')
  const row = rowOf(h.rt, ids.Dev)
  assert.deepEqual([row.doneWhen, row.limitMin, row.goal], ['提交号，测试通过', 20, '告诉用户客户端能不能发版'])
  // What the member is told when it starts on it: the goal and its part's terms.
  h.rt.live.set(h.rt.chatOf(ids.Dev), { turn: 1, texts: [], shown: 0, since: Date.now(), info: { kind: 'bot', role: 'request', exchangeId: row.id } })
  const note = h.rt.qiaoRowsNote(h.rt.chatOf(ids.Dev))
  assert.match(note, /Your part counts as done when: 提交号，测试通过\./)
})

test('switch on: post_to_group writes the post from parts, in steps; rows carry each part\'s terms', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { result, running } = await crew.post({
    message: '这次发版',
    goal: '发出 0.1.72',
    parts: [{ to: 'Dev', what: '改两处', done_when: '提交号' }, { to: 'Review', what: '复核', done_when: '通过或要改的地方', after: ['Dev'] }],
  })
  assert.match(result, /^Posted in "Ship"\. Dev → Review take it in steps/)
  const post = h.sent.findLast(entry => entry.message?.source?.role === 'post')
  assert.match(post.message.content[0].text, /@Dev 改两处\n完成标准：提交号/)
  assert.match(post.message.content[0].text, /@Review 复核（等 Dev 交回以后）/)
  const dev = rowOf(h.rt, crew.ids.Dev)
  const review = rowOf(h.rt, crew.ids.Review)
  assert.deepEqual([dev.doneWhen, dev.limitMin, dev.goal], ['提交号', 30, '发出 0.1.72'])
  assert.deepEqual([review.doneWhen, review.limitMin], ['通过或要改的地方', 15])
  const first = await turnFor(h.sent)
  assert.equal(crew.who(first), 'Dev', 'Review waits for Dev')
  await h.answer(first.sessionId, first.message.source.exchangeId, '改完了 abc123', 1)
  const second = await turnFor(h.sent, first)
  assert.equal(crew.who(second), 'Review')
  await h.answer(second.sessionId, second.message.source.exchangeId, '通过', 2)
  for (let n = 3; ; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 200)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  await running
})

test('switch on: naming an open task goes on with it; the turn\'s words join its asks', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { inTurn, tool, chief, endTurn, ids } = await team(h)
  await sheetOn(h)
  await inTurn(async (exec) => {
    live(h, exec)
    await tool('message_bot', { to: 'Dev', message: '查插件页一直加载', done_when: '原因', goal: '插件页能打开' }, exec)
  }, '插件页一直加载')
  await endTurn()
  await inTurn(async (exec) => {
    live(h, exec, 8)
    // One open task and nothing closed: an unnamed hand-off would go to it (§39.5); this is new.
    await tool('message_bot', { to: 'Review', message: '看看发版说明', done_when: '要改的地方', goal: '发版说明没问题', task: 'new' }, exec)
  }, '再看看发版说明')
  await endTurn()
  const [first, second] = Object.entries(h.rt.state.works).filter(([, work]) => work.root === true && work.to === chief)
  assert.ok(first !== undefined && second !== undefined)
  await inTurn(async (exec) => {
    live(h, exec, 9)
    assert.match(await tool('message_bot', { to: 'Dev', message: '换台电脑能打开，往这个方向查', done_when: '原因', task: h.rt.qiaoTaskShort(first[0]) }, exec), /Delivered to Dev|already/)
  }, '换台电脑能打开')
  assert.deepEqual(first[1].asks.map(ask => ask.text), ['插件页一直加载', '换台电脑能打开'])
  assert.equal(h.rt.qiaoRowById(rowOf(h.rt, ids.Dev).id).taskId, first[0], 'its row is on that task')
  assert.equal(Object.values(h.rt.state.works).filter(work => work.root === true && work.to === chief).length, 2, 'no third request')
  await settle()
})

// ---------------------------------------------------------------------------
// Item 2: who an "@" calls (§39.5).

// The user writes `text` in the group; each turn that comes is answered by `play`.
async function inGroup(h, crew, text, play) {
  await h.compose(crew.room.id, text)
  await h.emit(crew.room.id, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
  const running = h.relay(crew.room.id)
  const seen = []
  for (let n = 1; n < 20; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
    if (next === undefined) break
    seen.push(crew.who(next))
    await play(next, crew.who(next), n)
  }
  await running
  return seen
}
const chiefName = async (h) => {
  const { value } = await h.call('state', {})
  return value.bots.find(bot => bot.id === value.mainBotId).name
}

test('switch on: the lead\'s message_bot from its seat in the group still calls', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const lead = await chiefName(h)
  const seen = await inGroup(h, crew, `@${lead} 安排一下登录页`, async (next, name, n) => {
    if (name === 'chief' && n === 1) {
      await h.emit(next.sessionId, { type: 'turn/start', data: { turn: n } })
      h.rt.live.set(next.sessionId, { ...(h.rt.live.get(next.sessionId) ?? {}), turn: n, texts: [], shown: 0, since: Date.now(), info: next.message.source })
      // (A hand-off from a seat says what one from a chat says: done_when.)
      const out = await crew.tool('message_bot', { to: 'Dev', message: '修一下登录页', done_when: '提交号' }, { agent: { id: next.sessionId }, callId: 'c1' })
      assert.match(out, /^Called Dev in "Ship"/)
      await h.emit(next.sessionId, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '交给 Dev 了' }] } } })
      await h.emit(next.sessionId, { type: 'turn/end', data: { turn: n, reason: { kind: 'completed' } } })
      h.answered.add(next.message.source.exchangeId)
      return
    }
    return h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  })
  assert.ok(seen.includes('Dev'), `Dev is called: ${seen}`)
})

// ---------------------------------------------------------------------------
// Item 3: one row at a time in a Session; questions never queue (§39.5).

// The lead's turn `turn` posts `args` from its own chat, as crew.post does, at a turn number of its own.
async function postIn(h, crew, args, text, turn) {
  h.rt.live.set(crew.chat, { ...(h.rt.live.get(crew.chat) ?? {}), turn, texts: [], shown: 0, since: Date.now(), info: undefined })
  await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
  await h.emit(crew.chat, { type: 'turn/start', data: { turn } })
  const result = await crew.tool('post_to_group', { group: 'Ship', ...args }, { agent: { id: crew.chat }, callId: `p${turn}` })
  await h.emit(crew.chat, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
  return result
}

for (const on of [false, true]) {
  test(`a member at work on one task's part in a group: another task's part ${on ? 'queues behind it' : 'reaches its running turn (switch off)'}`, async (t) => {
    const h = start()
    t.after(() => h.stop())
    const crew = await team(h)
    if (on) await sheetOn(h)
    const partA = on ? { parts: [{ to: 'Dev', what: '查插件页一直加载', done_when: '原因' }], goal: '插件页能打开' } : { message: '@Dev 查插件页一直加载' }
    const { running } = await crew.post(partA)
    const devA = await turnFor(h.sent)
    await h.emit(devA.sessionId, { type: 'turn/start', data: { turn: 1 } })
    await h.emit(devA.sessionId, { type: 'user/message', data: { source: { kind: 'bot', role: 'room', exchangeId: devA.message.source.exchangeId }, content: [{ type: 'text', text: 'your turn' }] } })
    const rowA = rowOf(h.rt, crew.ids.Dev)
    assert.equal(rowA.row, 'working')
    const partB = on ? { parts: [{ to: 'Dev', what: '把发版说明改一下', done_when: '改好的说明' }], goal: '发版说明对', task: 'new' } : { message: '@Dev 把发版说明改一下' }
    await postIn(h, crew, partB, '发版说明也改一下', 9)
    const rowB = rowOf(h.rt, crew.ids.Dev)
    assert.notEqual(rowB, rowA, 'a row of its own')
    const room = h.rt.state.rooms[crew.room.id]
    if (!on) {
      assert.equal(rowB.queuedBehind, undefined)
      assert.ok(!(room.paused ?? []).some(entry => entry.qiaoRow !== undefined))
      await h.emit(devA.sessionId, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
      h.answered.add(devA.message.source.exchangeId)
      for (let n = 2; n < 10; n += 1) {
        const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
        if (next === undefined) break
        await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
      }
      await running
      return
    }
    assert.deepEqual([rowB.row, rowB.queuedBehind], ['queued', rowA.id])
    assert.ok(room.paused.some(entry => entry.qiaoRow === rowB.id), 'its call is parked')
    assert.equal(roomTurns(h.sent).filter(entry => entry.sessionId === devA.sessionId).length, 1, 'no second call reaches its running turn')
    // Its first part ends: the second goes now.
    await h.emit(devA.sessionId, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '缓存满了' }] } } })
    await h.emit(devA.sessionId, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    h.answered.add(devA.message.source.exchangeId)
    await waitFor(() => rowA.row === 'returned')
    // The round is over by now: the call goes with a quiet post of its own, which opens one.
    const release = await waitFor(() => h.sent.find(entry => entry.sessionId === crew.room.id && entry.message?.source?.qiaoRelease === true))
    assert.ok(release !== undefined, 'a quiet post releases it')
    await h.emit(crew.room.id, { type: 'user/message', data: { source: release.message.source, content: release.message.content } })
    const again = h.relay(crew.room.id)
    const devB = await waitFor(() => roomTurns(h.sent).find(entry => entry.sessionId === devA.sessionId && entry !== devA))
    assert.ok(devB !== undefined, 'the queued part starts once the first is back')
    await h.answer(devB.sessionId, devB.message.source.exchangeId, '改好了', 2)
    for (let n = 3; n < 10; n += 1) {
      const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
      if (next === undefined) break
      await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
    }
    await running
    await again
    await waitFor(() => rowB.row === 'returned')
    assert.equal(rowB.row, 'returned')
    assert.ok(!h.rt.state.rooms[crew.room.id].log.some(line => line.text === '' && line.kind === undefined), 'the release logs no line')
  })
}

test('switch on: in a member\'s own chat another task\'s work waits; a question goes at once; the same work again is refused', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { inTurn, tool, ids, endTurn } = await team(h)
  await sheetOn(h)
  let workA
  await inTurn(async (exec) => {
    live(h, exec)
    assert.match(await tool('message_bot', { to: 'Dev', message: '查插件页一直加载', done_when: '原因', goal: '插件页能打开' }, exec), /^Delivered to Dev/)
    await assert.rejects(tool('message_bot', { to: 'Dev', message: '查插件页一直加载', done_when: '原因' }, exec), /already works on this in its own chat/)
  }, '插件页一直加载')
  await endTurn()
  const rowA = rowOf(h.rt, ids.Dev)
  workA = rowA.id
  // Dev takes it up in its own chat.
  const devChat = h.rt.chatOf(ids.Dev)
  h.rt.live.set(devChat, { turn: 1, texts: [], shown: 0, since: Date.now(), info: { kind: 'bot', role: 'request', exchangeId: workA, senderSessionId: Object.values(h.rt.state.works).find(work => work.root)?.to } })
  await h.emit(devChat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(devChat, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: workA }, content: [{ type: 'text', text: 'x' }] } })
  assert.equal(rowA.row, 'working')
  const before = h.sent.filter(entry => entry.sessionId === devChat).length
  await inTurn(async (exec) => {
    live(h, exec, 8)
    assert.match(await tool('message_bot', { to: 'Dev', message: '把发版说明改一下', done_when: '改好的说明', goal: '说明对', task: 'new' }, exec), /^Queued for Dev: it is at work on another task in its own chat \("查插件页一直加载"\)/)
    assert.match(await tool('message_bot', { to: 'Dev', message: '上次发版是哪天？', ask: true }, exec), /^Delivered to Dev/)
  }, '发版说明也改一下')
  const rowB = rows(h.rt).find(step => step.botId === ids.Dev && step !== rowA)
  assert.deepEqual([rowB.row, rowB.queuedBehind], ['queued', rowA.id])
  const sentNow = h.sent.filter(entry => entry.sessionId === devChat).slice(before)
  assert.equal(sentNow.length, 1, 'only the question went')
  assert.match(sentNow[0].message.content[0].text, /上次发版是哪天/)
  // A's answer goes up: B goes.
  h.rt.closeWork(workA, 'Dev', '缓存满了')
  await waitFor(() => h.sent.some(entry => entry.sessionId === devChat && /把发版说明改一下/.test(entry.message?.content?.[0]?.text ?? '')))
  assert.ok(h.sent.some(entry => entry.sessionId === devChat && /把发版说明改一下/.test(entry.message?.content?.[0]?.text ?? '')))
  assert.equal(h.rt.state.qiaoRowQueue[rowB.id], undefined)
})

test('switch on: what queued behind a part the user stopped does not start', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { inTurn, tool, ids, endTurn } = await team(h)
  await sheetOn(h)
  await inTurn(async (exec) => {
    live(h, exec)
    await tool('message_bot', { to: 'Dev', message: '查插件页一直加载', done_when: '原因', goal: '插件页能打开' }, exec)
  }, '插件页一直加载')
  await endTurn()
  const rowA = rowOf(h.rt, ids.Dev)
  const devChat = h.rt.chatOf(ids.Dev)
  h.rt.live.set(devChat, { turn: 1, texts: [], shown: 0, since: Date.now(), info: { kind: 'bot', role: 'request', exchangeId: rowA.id } })
  await h.emit(devChat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(devChat, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: rowA.id }, content: [{ type: 'text', text: 'x' }] } })
  await inTurn(async (exec) => {
    live(h, exec, 8)
    assert.match(await tool('message_bot', { to: 'Dev', message: '把发版说明改一下', done_when: '改好的说明', goal: '说明对', task: 'new' }, exec), /^Queued for Dev/)
  }, '发版说明也改一下')
  const rowB = rows(h.rt).find(step => step.botId === ids.Dev && step !== rowA)
  h.rt.qiaoSetRow(rowA, 'failed', { reason: 'stopped' })
  await waitFor(() => rowB.row === 'failed')
  assert.deepEqual([rowB.row, rowB.reason], ['failed', 'stopped'])
  await settle(30)
  assert.ok(!h.sent.some(entry => entry.sessionId === devChat && /把发版说明改一下/.test(entry.message?.content?.[0]?.text ?? '')))
})

// ---------------------------------------------------------------------------
// Item 4: the lead's rounds run in the chat where the user asked (§39.6).

for (const on of [false, true]) {
  test(`work posted from the lead's own chat ${on ? 'comes back there as one message per batch, its seat in the group stays quiet' : 'calls its seat back and ends with the group\'s note (switch off)'}`, async (t) => {
    const h = start()
    t.after(() => h.stop())
    const crew = await team(h)
    if (on) await sheetOn(h)
    const args = on
      ? { goal: '发出 0.1.72', parts: [{ to: 'Dev', what: '改两处', done_when: '提交号' }, { to: 'Review', what: '复核', done_when: '通过或要改的地方', after: ['Dev'] }] }
      : { message: '@Dev 改两处 @Review 复核' }
    const { running } = await crew.post(args)
    await crew.endTurn()
    h.rt.live.delete(crew.chat)
    const seen = []
    for (let n = 1; n < 12; n += 1) {
      const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 400)
      if (next === undefined) break
      seen.push(crew.who(next))
      const said = { Dev: '改完了，提交 abc123 @小巧', Review: '通过' }[crew.who(next)] ?? '[PASS]'
      // After Dev, nothing is told yet: Review's part of the same batch is still out.
      if (on && crew.who(next) === 'Review') assert.ok(!h.sent.some(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply'), 'not before the batch is back')
      await h.answer(next.sessionId, next.message.source.exchangeId, said, n)
    }
    await running
    if (!on) {
      assert.ok(seen.includes('chief'), `the lead's seat is called back: ${seen}`)
      await settle(100)
      await h.rt.qiaoGroupCheck(Date.now() + 60_000)
      const note = await waitFor(() => h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'progress'), 1000)
      assert.equal(note?.message.source.note, 'done')
      return
    }
    assert.deepEqual(seen, ['Dev', 'Review'], 'the lead\'s seat never speaks for it')
    const back = await waitFor(() => h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply'))
    const text = back.message.content[0].text
    assert.match(text, /^\[Qiao · results of the work you handed out\]\nBack for the user's request/)
    assert.match(text, /- Dev \("改两处"\) — handed back after 1 min, its whole result:\n改完了，提交 abc123 @小巧/)
    assert.match(text, /- Review \("复核"\) — handed back/)
    assert.match(text, /Nothing else is out\./)
    const taskId = back.message.source.work
    assert.ok(h.rt.qiaoIsRoot(taskId))
    assert.equal(h.sent.filter(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply').length, 1, 'one message for the batch')
    // The group's end tells nothing more there.
    await settle(100)
    await h.rt.qiaoGroupCheck(Date.now() + 60_000)
    assert.ok(!h.sent.some(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'progress'), 'no "the group is done" note')
    // The request stays open until the lead's turn reads it; that turn ends it.
    assert.ok(h.rt.qiaoIsRoot(taskId))
    await h.emit(crew.chat, { type: 'turn/start', data: { turn: 30 } })
    await h.emit(crew.chat, { type: 'user/message', data: { source: back.message.source, content: back.message.content } })
    assert.ok(h.rt.qiaoIsRoot(taskId), 'open while its turn runs')
    await h.emit(crew.chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '发好了。' }] } } })
    await h.emit(crew.chat, { type: 'turn/end', data: { turn: 30, reason: { kind: 'completed' } } })
    await waitFor(() => !h.rt.qiaoIsRoot(taskId))
    assert.ok(!h.rt.qiaoIsRoot(taskId), 'closed once its report turn ended')
  })
}

test('switch on: the user\'s "@" of the lead in the group still opens its seat', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { running } = await crew.post({ goal: 'g', parts: [{ to: 'Dev', what: '改两处', done_when: '提交号' }] })
  const dev = await turnFor(h.sent)
  await h.answer(dev.sessionId, dev.message.source.exchangeId, '改好了', 1)
  for (let n = 2; n < 6; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  await running
  const lead = await chiefName(h)
  const seen = await inGroup(h, crew, `@${lead} 现在怎么样了`, async (next, name, n) => h.answer(next.sessionId, next.message.source.exchangeId, '好了', n + 10))
  assert.deepEqual(seen, ['chief'])
})

// ---------------------------------------------------------------------------
// Item 5: tell_user (§39.9).

// The lead posts parts to Dev from its chat, Dev hands back; returns the results message.
async function firstBatch(h, crew) {
  const { running } = await crew.post({ goal: '告诉用户客户端能不能发版', parts: [{ to: 'Dev', what: '看看客户端可以发版了吗', done_when: '能不能发、要先处理什么' }] })
  await crew.endTurn()
  const dev = await turnFor(h.sent)
  await h.answer(dev.sessionId, dev.message.source.exchangeId, '能发，先处理两处：3 个未提交的文件', 1)
  for (let n = 2; n < 6; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  await running
  return waitFor(() => h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply'))
}

test('11-25: once the first results are back, a further hand-off tells the user first; the line shows at once in their chat', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const records = []
  // (A group row's line, qiao/group-process.js, is a record too; this test reads the chat's.)
  h.rt.qiaoAppendRecord = (session, type, data) => { if (type !== 'plugin:qiao-bot/row-line') records.push({ sessionId: session.id, event: { type, data, time: Date.now(), ignorable: true } }) }
  const back = await firstBatch(h, crew)
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 40 } })
  await h.emit(crew.chat, { type: 'user/message', data: { source: back.message.source, content: back.message.content } })
  const exec = { agent: { id: crew.chat }, callId: 'r1' }
  await assert.rejects(crew.tool('message_bot', { to: 'Review', message: '提交那 3 个文件前先看看是什么', done_when: '是什么文件、能不能提交' }, exec), /tell_user is missing/)
  assert.match(await crew.tool('message_bot', { to: 'Review', message: '提交那 3 个文件前先看看是什么', done_when: '是什么文件、能不能提交', tell_user: '能发，但有两处要先处理；我让 Review 先看那 3 个文件是什么' }, exec), /^Delivered to Review/)
  await waitFor(() => records.length > 0)
  assert.equal(records.length, 1)
  assert.equal(records[0].sessionId, crew.chat, 'in the chat where the user asked')
  const item = h.rt.qiaoRecordItem(records[0].event)
  assert.deepEqual([item.kind, item.side, item.tellUser, item.text], ['bot', true, true, '能发，但有两处要先处理；我让 Review 先看那 3 个文件是什么'])
  await h.emit(crew.chat, { type: 'turn/end', data: { turn: 40, reason: { kind: 'completed' } } })
})

test('switch off: no tell_user is asked for after results came back', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await crew.inTurn(async (exec) => {
    live(h, exec)
    await crew.tool('message_bot', { to: 'Dev', message: '看看客户端可以发版了吗' }, exec)
  })
  await crew.endTurn()
  const work = rowOf(h.rt, crew.ids.Dev).id
  h.rt.closeWork(work, 'Dev', '能发')
  await crew.inTurn(async (exec) => {
    live(h, exec, 8)
    assert.match(await crew.tool('message_bot', { to: 'Review', message: '提交那 3 个文件' }, exec), /^Delivered to Review/)
  }, '那就提交')
})

// ---------------------------------------------------------------------------
// Item 6: limits (§39.7).

const limitHook = h => (h.ctx.listeners.get('agent/pre-step') ?? []).find(listener => String(listener).includes('limitTold'))
const preStep = async (h, sessionId) => {
  const messages = []
  const decision = await limitHook(h)({ agent: { id: sessionId }, messages, turn: 1, step: 2, signal: AbortSignal.timeout(5000) }, async () => ({ kind: 'enter', messages }))
  return decision.messages.filter(message => message.source?.kind === 'qiao-row-limit').map(message => message.content[0].text)
}
// The lead hands Dev `message` in its chat; Dev's turn takes it up.
async function chatRow(h, crew, message, extra = {}, turn = 7) {
  await crew.inTurn(async (exec) => {
    live(h, exec, turn)
    await crew.tool('message_bot', { to: 'Dev', message, done_when: '原因', goal: '插件页能打开', ...extra }, exec)
  }, message)
  await crew.endTurn()
  const row = rowOf(h.rt, crew.ids.Dev)
  const devChat = h.rt.chatOf(crew.ids.Dev)
  await h.emit(devChat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(devChat, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: row.id, senderSessionId: crew.chief }, content: [{ type: 'text', text: message }] } })
  return { row, devChat }
}
const age = (row, ms) => { for (const span of row.spans) span.a -= ms }

test('the clock counts the row\'s own turn time, less the waits for the user, from when the user last wrote into it', () => {
  const now = 1_000_000
  const h = { spans: [{ a: now - 600_000, b: now - 300_000 }, { a: now - 120_000 }], waitMs: 60_000 }
  const used = (step, at) => {
    const from = step.clockAt ?? 0
    let sum = 0
    for (const span of step.spans) { const a = Math.max(span.a, from); const b = span.b ?? at; if (b > a) sum += b - a }
    return sum - (step.waitMs ?? 0)
  }
  assert.equal(used(h, now), 300_000 + 120_000 - 60_000)
})

const wrapUpHook = h => (h.ctx.listeners.get('tools/pre-execute') ?? []).find(listener => String(listener).includes('wrapUp'))
const preExec = (h, sessionId, name) => wrapUpHook(h)({ name, arguments: {}, agent: { id: sessionId, session: { id: sessionId } } }, async () => ({ kind: 'run' }))

test('§39.16: a hand-off that asks a question is a look-up for its tool calls, whatever its first action word', () => {
  assert.equal(callLimitOf('查插件页一直加载'), 30)
  assert.equal(callLimitOf('给 billing 写一个 formatCredits 函数，补测试'), 80)
  assert.equal(callLimitOf('情况：用户创建了团队，然后把个人工作区导入到团队。请查清楚这个库有没有导进来'), 30)
  assert.equal(callLimitOf('用户创建了团队后导入，为什么团队知识库看不到？'), 30)
  assert.equal(callLimitOf('用户今天创建了团队，然后把个人工作区导入到团队。现在他在团队知识库里看不到这个库，怀疑没导入成功。请排查并给出结论'), 30)
  assert.equal(callLimitOf('改一下发版脚本', '提交号'), 80)
})

test('§39.16: a look-up also has 30 tool calls, something to make 80: at the limit the same ladder runs, named by its calls', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { row, devChat } = await chatRow(h, crew, '查插件页一直加载')
  assert.deepEqual([row.limitMin, row.limitCalls], [15, 30])
  row.tools = 29
  assert.deepEqual(await preStep(h, devChat), [], 'not before its limit')
  row.tools = 30
  const [first] = await preStep(h, devChat)
  assert.match(first, /This part has used 30 tool calls, its limit\. Hand back now/)
  assert.deepEqual([row.limitHit, row.limitBy], [true, 'calls'])
  assert.deepEqual(await preStep(h, devChat), [], 'told once')
  row.tools = 38
  assert.match((await preStep(h, devChat))[0], /Second reminder: this part is past its limit of 30 tool calls/)
  row.tools = 46
  const [wrap] = await preStep(h, devChat)
  assert.match(wrap, /Qiao stops it now/)
  assert.match(wrap, /This part is past its limit of tool calls/, 'the wrap-up names what ran out')
  assert.doesNotMatch(wrap, /Your time on this part is up/)
  assert.ok(row.wrapUp !== undefined)
})

test('§39.16: the calls count from when the user last wrote into the row; a part that makes something gets 80', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { row, devChat } = await chatRow(h, crew, '给 billing 写一个 formatCredits 函数')
  assert.deepEqual([row.limitMin, row.limitCalls], [30, 80])
  row.tools = 79
  assert.deepEqual(await preStep(h, devChat), [])
  h.rt.qiaoRowClockRestart(row)
  row.tools = 150
  assert.deepEqual(await preStep(h, devChat), [], '71 calls since the user wrote')
  row.tools = 159
  assert.match((await preStep(h, devChat))[0], /has used 80 tool calls/)
})

test('§39.16: without the sheet, work a Bot handed out still has its tool calls (no minutes); the ladder is the same', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const { row, devChat } = await chatRow(h, crew, '查插件页一直加载')
  assert.deepEqual([row.sheet, row.limitMin, row.limitCalls], [undefined, undefined, 30])
  age(row, 60 * 60_000)
  row.tools = 29
  assert.deepEqual(await preStep(h, devChat), [], 'no minutes without the sheet')
  row.tools = 30
  assert.match((await preStep(h, devChat))[0], /This part has used 30 tool calls, its limit\. Hand back now/)
  row.tools = 38
  assert.match((await preStep(h, devChat))[0], /Second reminder/)
  row.tools = 46
  assert.match((await preStep(h, devChat))[0], /Qiao stops it now/)
})

test('§39.16: a question a Bot asked (ask: true) that takes 30 tool calls is told to answer with what it has; no row, no stop', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await crew.inTurn(async (exec) => {
    live(h, exec, 7)
    await crew.tool('message_bot', { to: 'Dev', message: '团队知识库为什么看不到？', ask: true }, exec)
  }, '团队知识库为什么看不到？')
  await crew.endTurn()
  const devChat = h.rt.chatOf(crew.ids.Dev)
  const step = Object.values(h.rt.state.qiaoSteps).flat().find(entry => entry.kind === 'work' && entry.botId === crew.ids.Dev)
  assert.equal(step.row, undefined, 'a question is a step, not a row')
  await h.emit(devChat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(devChat, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: step.id, senderSessionId: crew.chief }, content: [{ type: 'text', text: '团队知识库为什么看不到？' }] } })
  step.tools = 29
  assert.deepEqual(await preStep(h, devChat), [])
  step.tools = 30
  assert.match((await preStep(h, devChat))[0], /This question has taken 30 tool calls.*Answer now/)
  assert.deepEqual(await preStep(h, devChat), [], 'told once')
  step.tools = 38
  assert.match((await preStep(h, devChat))[0], /Second reminder: this question has taken 38 tool calls/)
  step.tools = 60
  assert.deepEqual(await preStep(h, devChat), [], 'nothing after the second')
})

test('11-24: a part that runs past its limit is told to hand back, then reminded, then stopped between steps and recorded 没做成 with what it had', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  await usualLimits(h)
  const { row, devChat } = await chatRow(h, crew, '查插件页一直加载')
  assert.deepEqual([row.row, row.limitMin], ['working', 15])
  assert.deepEqual(await preStep(h, devChat), [], 'not before its limit')
  // The clock: its turn time, not the wait in the queue before it.
  age(row, 15 * 60_000 + 1000)
  const [first] = await preStep(h, devChat)
  assert.match(first, /This part has had 15 minutes of your working time, its limit\. Hand back now/)
  assert.ok(row.limitHit)
  assert.deepEqual(await preStep(h, devChat), [], 'told once')
  age(row, 3 * 60_000)
  const [second] = await preStep(h, devChat)
  assert.match(second, /Second reminder/)
  age(row, 3 * 60_000)
  // Bot spec §41.1: one wrap-up step before the stop, with only reading tools.
  const [wrap] = await preStep(h, devChat)
  assert.match(wrap, /Your time on this part is up, and Qiao stops it now/)
  assert.ok(row.wrapUp !== undefined)
  assert.ok(!h.sent.some(entry => entry.sessionId === devChat && entry.cancel === true), 'not stopped yet')
  assert.match((await preExec(h, devChat, 'bash')).reason, /Only reading tools work now/)
  assert.equal((await preExec(h, devChat, 'read')).kind, 'run')
  assert.equal((await preExec(h, devChat, 'grep')).kind, 'run')
  assert.match((await preExec(h, devChat, 'read')).reason, /wrap-up is over/, 'the fourth call ends it')
  await waitFor(() => h.sent.some(entry => entry.sessionId === devChat && entry.cancel === true))
  await h.emit(devChat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '查到一半：是缓存' }] } } })
  await h.emit(devChat, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'hook' } } } })
  await waitFor(() => row.row === 'failed')
  assert.deepEqual([row.row, row.reason], ['failed', 'overtime'])
  assert.equal(row.partial.said, '查到一半：是缓存')
  assert.ok(row.partial.wrapped)
  // The lead hears it with what it already has.
  await waitFor(() => h.sent.some(entry => entry.sessionId === crew.chat && /Its hand-over: "查到一半：是缓存"/.test(entry.message?.content?.[0]?.text ?? '')))
})

test('§41.1: a stop that comes during the wrap-up is that stop, not overtime; the wrap-up gets no document check', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  await usualLimits(h)
  const { row, devChat } = await chatRow(h, crew, '查插件页一直加载')
  assert.equal(globalThis[Symbol.for('qiao.bot')].docCheckRow(devChat), true)
  age(row, 15 * 60_000 + 1000)
  await preStep(h, devChat)
  age(row, 3 * 60_000)
  await preStep(h, devChat)
  age(row, 3 * 60_000)
  const [wrap] = await preStep(h, devChat)
  assert.match(wrap, /Your time on this part is up/)
  assert.equal(globalThis[Symbol.for('qiao.bot')].docCheckRow(devChat), false, 'no fix round it could not write')
  // The user stops it meanwhile.
  h.rt.qiaoRowFailing(row.id, 'stopped')
  await h.emit(devChat, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'hook' } } } })
  await waitFor(() => row.row === 'failed')
  assert.equal(row.reason, 'stopped')
})

test('a part handed back after the limit note is 到点交回 (timeout); the user writing into it starts the clock again', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  await usualLimits(h)
  const { row, devChat } = await chatRow(h, crew, '查插件页一直加载')
  age(row, 16 * 60_000)
  // The user writes into it: the clock starts over.
  await h.emit(devChat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '换台电脑能打开' }] } })
  assert.ok(row.clockAt !== undefined)
  assert.deepEqual(await preStep(h, devChat), [])
  age(row, 0)
  row.clockAt -= 16 * 60_000
  assert.equal((await preStep(h, devChat)).length, 1)
  h.rt.closeWork(row.id, 'Dev', '是缓存，还差线上验证')
  await waitFor(() => row.row === 'timeout')
  assert.equal(row.row, 'timeout')
})

test('switch off: a long part is not told anything', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await crew.inTurn(async (exec) => {
    live(h, exec)
    await crew.tool('message_bot', { to: 'Dev', message: '查插件页一直加载' }, exec)
  })
  await crew.endTurn()
  const row = rowOf(h.rt, crew.ids.Dev)
  const devChat = h.rt.chatOf(crew.ids.Dev)
  await h.emit(devChat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(devChat, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: row.id }, content: [{ type: 'text', text: 'x' }] } })
  age(row, 60 * 60_000)
  assert.deepEqual(await preStep(h, devChat), [])
  assert.equal(row.limitMin, undefined)
})

test('after a part ran past its limit, the same member goes on at most twice; then the user is asked', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  await usualLimits(h)
  const { row } = await chatRow(h, crew, '查插件页一直加载')
  row.limitTold = Date.now()
  h.rt.closeWork(row.id, 'Dev', '是缓存，还差线上验证')
  await waitFor(() => row.row === 'timeout')
  const taskId = h.rt.qiaoRowById(row.id).taskId
  for (const n of [1, 2, 3]) {
    // A round of the request (a reply came back), where it decides to go on.
    h.rt.live.set(crew.chat, { turn: 50 + n, texts: [], shown: 0, since: Date.now(), info: { kind: 'bot', role: 'reply', work: taskId } })
    const exec = { agent: { id: crew.chat }, callId: `x${n}` }
    const send = crew.tool('message_bot', { to: 'Dev', message: `接着查线上 ${n}`, done_when: '线上能不能打开', tell_user: '还差线上验证，让 Dev 接着查' }, exec)
    if (n < 3) {
      assert.match(await send, /^Delivered to Dev|already/)
      const last = rowOf(h.rt, crew.ids.Dev)
      h.rt.closeWork(last.id, 'Dev', '还没好')
    } else await assert.rejects(send, /already went on 2 times after running past its time limit.*ask_user/s)
  }
  assert.equal(row.limitDecision, 'extended')
})

// ---------------------------------------------------------------------------
// Item 7: the user's words on the task (§39.10).

test('switch on: what the user says in the task\'s group and to a member at work goes into its asks; the lead reads the new ones at its next turn', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { row, devChat } = await chatRow(h, crew, '查插件页一直加载')
  const taskId = h.rt.qiaoRowById(row.id).taskId
  const root = h.rt.state.works[taskId]
  // 11-24: "换台电脑能打开" changed the whole direction; it went to the member only.
  await h.emit(devChat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '换台电脑能打开' }] } })
  assert.deepEqual(root.asks.map(ask => [ask.text, ask.to, ask.seen]), [['查插件页一直加载', undefined, true], ['换台电脑能打开', 'Dev', undefined]], 'the request itself its lead has read')
  // A group the task has rows in.
  const { running } = await crew.post({ parts: [{ to: 'Review', what: '看看插件页的日志', done_when: '报错' }], task: h.rt.qiaoTaskShort(taskId) })
  await h.emit(crew.room.id, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '是 Windows 上的问题' }] } })
  assert.deepEqual(root.asks.at(-1), { who: 'user', where: 'Ship', text: '是 Windows 上的问题', at: root.asks.at(-1).at })
  h.rt.live.set(crew.chat, { turn: 70, texts: [], shown: 0, since: Date.now(), info: { kind: 'bot', role: 'reply', work: taskId } })
  const note = h.rt.qiaoRowsNote(crew.chat)
  assert.match(note, /The user said since your last turn to Dev: "换台电脑能打开"; in "Ship": "是 Windows 上的问题"/)
  assert.ok(root.asks.every(ask => ask.seen === true))
  h.rt.live.delete(crew.chat)
  for (let n = 1; n < 6; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  await running
})

test('switch on: a task does not close while the user said something its lead has not read; the lead gets a turn for it', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { row } = await chatRow(h, crew, '查插件页一直加载')
  const taskId = h.rt.qiaoRowById(row.id).taskId
  const root = h.rt.state.works[taskId]
  root.asks.push({ who: 'user', where: 'Ship', text: '先别动生产库', at: Date.now() })
  h.rt.closeWork(row.id, 'Dev', '是缓存')
  // The answer's turn of the lead, with nothing else out.
  const reply = await waitFor(() => h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply'), 300)
  const source = reply?.message.source ?? { kind: 'bot', role: 'reply', work: taskId, exchangeId: 'r9' }
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 80 } })
  await h.emit(crew.chat, { type: 'user/message', data: { source, content: [{ type: 'text', text: 'x' }] } })
  await h.emit(crew.chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '是缓存，清掉就好' }] } } })
  await h.emit(crew.chat, { type: 'turn/end', data: { turn: 80, reason: { kind: 'completed' } } })
  await settle(30)
  assert.ok(h.rt.qiaoIsRoot(taskId), 'still open: its lead has not read "先别动生产库"')
  const before = h.sent.length
  await h.rt.qiaoRowsCheck()
  const told = h.sent.slice(before).find(entry => entry.sessionId === crew.chat && /the user said more on this request/.test(entry.message?.content?.[0]?.text ?? ''))
  assert.ok(told !== undefined)
  assert.match(told.message.content[0].text, /- in "Ship": "先别动生产库"/)
})

// ---------------------------------------------------------------------------
// Item 8: going on with an earlier task (§39.4).

test('switch on: a reply that quotes an earlier task\'s report goes on with it, with no task named', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { inTurn, tool, chief } = await team(h)
  await sheetOn(h)
  h.rt.state.qiaoDone = [
    { id: 'qiao-root-11111111-a', botId: chief, ask: '插件页一直加载', at: Date.now() - 7_200_000, closedAt: Date.now() - 7_000_000, result: '是缓存满了，清掉就好' },
    { id: 'qiao-root-22222222-b', botId: chief, ask: '看看客户端可以发版了吗', title: '客户端发版检查', at: Date.now() - 3_600_000, closedAt: Date.now() - 1_800_000, result: '能发，先处理两处', sheet: true, asks: [{ who: 'user', text: '看看客户端可以发版了吗' }], rows: [{ who: 'Dev', what: '看看能不能发版', row: 'passed', result: '能发，先处理两处：3 个未提交的文件' }] },
  ]
  await inTurn(async (exec) => {
    live(h, exec)
    assert.match(await tool('message_bot', { to: 'Dev', message: '提交那 3 个文件', done_when: '提交号', goal: '把客户端发出去' }, exec), /^Delivered to Dev/)
  }, '> 能发，先处理两处\n\n那就提交吧')
  const root = Object.values(h.rt.state.works).find(work => work.root === true && work.to === chief)
  assert.equal(root.continues, 'qiao-root-22222222-b')
  // Review 12-16: a quote of part of the report, then the user's own words, links it too (the quote's lines stay lines).
  const h2 = start()
  t.after(() => h2.stop())
  const crew2 = await team(h2)
  await sheetOn(h2)
  h2.rt.state.qiaoDone = [{ id: 'qiao-root-33333333-c', botId: crew2.chief, ask: '看看客户端可以发版了吗', at: Date.now() - 3_600_000, closedAt: Date.now() - 1_800_000, result: '能发，先处理两处：3 个未提交的文件，还有一个版本号要改。', sheet: true }]
  await crew2.inTurn(async (exec) => {
    live(h2, exec)
    assert.match(await crew2.tool('message_bot', { to: 'Dev', message: '提交那 3 个文件', done_when: '提交号', goal: '把客户端发出去' }, exec), /^Delivered to Dev/)
  }, '> 3 个未提交的文件\n\n那就提交吧')
  assert.equal(Object.values(h2.rt.state.works).find(work => work.root === true && work.to === crew2.chief).continues, 'qiao-root-33333333-c')
  assert.deepEqual(root.prior.rows, [{ who: 'Dev', what: '看看能不能发版', row: 'passed', result: '能发，先处理两处：3 个未提交的文件' }])
  assert.equal(root.prior.report, '能发，先处理两处')
  // The member that takes the new part hears what the earlier one came to.
  const row = rowOf(h.rt, Object.values(h.rt.state.bots).find(bot => bot.name === 'Dev').id)
  h.rt.live.set(h.rt.chatOf(row.botId), { turn: 1, texts: [], shown: 0, since: Date.now(), info: { kind: 'bot', role: 'request', exchangeId: row.id } })
})

test('switch on: a message written from a task\'s page goes on with that task; a closed one keeps what it came to', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { row } = await chatRow(h, crew, '查插件页一直加载')
  const taskId = h.rt.qiaoRowById(row.id).taskId
  h.rt.closeWork(row.id, 'Dev', '是缓存满了')
  h.rt.qiaoCloseRoot(taskId)
  const done = h.rt.state.qiaoDone.find(entry => entry.id === taskId)
  assert.equal(done.sheet, true)
  assert.deepEqual(done.rows.map(entry => [entry.who, entry.result]), [['Dev', '是缓存满了']])
  assert.equal(done.goal, '插件页能打开')
  h.rt.qiaoTaskFromPage(crew.chat, taskId)
  await crew.inTurn(async (exec) => {
    live(h, exec, 9)
    assert.match(await crew.tool('message_bot', { to: 'Review', message: '再看看线上', done_when: '线上能不能打开' }, exec), /^Delivered to Review/)
  }, '线上还是打不开')
  const root = Object.values(h.rt.state.works).find(work => work.root === true && work.continues === taskId)
  assert.ok(root !== undefined, 'a new request that goes on with it')
  assert.equal(root.goal, '插件页能打开', 'with its goal')
})

// ---------------------------------------------------------------------------
// Item 9: stuck tells the user in the chat (§39.4).

test('switch on: a supplement sent on to where the work already runs is not checked as a hand-off of its own', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { running } = await crew.post({ goal: '插件页能打开', parts: [{ to: 'Dev', what: '查插件页一直加载', done_when: '原因' }] })
  await crew.endTurn()
  const out = await crew.inTurn(async (exec) => {
    live(h, exec, 8)
    return crew.tool('message_bot', { to: 'Dev', message: '换台电脑能打开，往这个方向查', done_when: '原因' }, exec)
  }, '换台电脑能打开')
  assert.match(out, /^Not sent to Dev's own chat: it already works on this request in group "Ship"/)
  for (let n = 1; n < 6; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  await running
})

// ---------------------------------------------------------------------------
// Questions never queue (§39.5): a member's question to the lead whose seat in the group is quiet.

// The lead posts one part to Dev from its own chat; `mid` runs inside Dev's turn, which then hands back.
async function devAtWork(h, crew, mid) {
  const { running } = await crew.post({ goal: '告诉用户插件页为什么一直加载', parts: [{ to: 'Dev', what: '查插件页一直加载', done_when: '原因' }] })
  await crew.endTurn()
  h.rt.live.delete(crew.chat)
  const dev = await turnFor(h.sent)
  await h.answer(dev.sessionId, dev.message.source.exchangeId, '是缓存，清掉就好', 1, { kind: 'completed' }, () => mid(dev))
  for (let n = 2; n < 6; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  await running
}
const say = (h, sessionId, text) => h.emit(sessionId, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }, { type: 'tool-call', id: `c${Math.random()}`, name: 'bash', arguments: '{}' }] } } })
const asksToLead = (h, crew) => h.sent.filter(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'request')

test('switch on: a member asking the lead a question mid-work is answered without waiting for a round', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const lead = await chiefName(h)
  await devAtWork(h, crew, async (dev) => {
    await say(h, dev.sessionId, `@${lead} 要查生产库还是测试库？`)
    // At once, while Dev still works: a question from Dev in the chat where the request runs.
    const ask = await waitFor(() => asksToLead(h, crew)[0])
    assert.ok(ask, 'the question reached the lead\'s own chat')
    assert.equal(ask.message.source.senderSessionId, crew.ids.Dev)
    assert.match(ask.message.content[0].text, /要查生产库还是测试库？/)
    assert.match(ask.message.content[0].text, /Dev asks you this in group "Ship" while it works on its part/)
    // The lead answers there; Qiao posts the answer in the group, calling Dev only.
    await h.emit(crew.chat, { type: 'turn/start', data: { turn: 50 } })
    await h.emit(crew.chat, { type: 'user/message', data: { source: ask.message.source, content: ask.message.content } })
    await h.emit(crew.chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '只查测试库，别碰生产库，@Review 不用管' }] } } })
    await h.emit(crew.chat, { type: 'turn/end', data: { turn: 50, reason: { kind: 'completed' } } })
    const line = await waitFor(() => (h.rt.state.rooms[crew.room.id].log ?? []).find(entry => entry.botId === crew.chief && /只查测试库/.test(entry.text ?? '')))
    assert.ok(line, 'the answer is in the group')
    assert.match(line.text, /^@Dev 只查测试库，别碰生产库，Review 不用管/)
  })
  // It calls Dev as any call in the group does: into its running turn once the round has moved on
  // from it, else its next turn there.
  const seat = crew.seatOf('Dev')
  assert.ok(h.sent.some(entry => entry.sessionId === seat && entry.message?.source?.role === 'room' && /只查测试库/.test(entry.message.content?.[0]?.text ?? '')), 'Dev is called with the answer')
  assert.equal(asksToLead(h, crew).length, 1, 'asked once')
  assert.ok(!roomTurns(h.sent).some(entry => crew.who(entry) === 'chief'), 'the lead\'s seat in the group never spoke for it')
})

test('switch on: a member\'s acknowledgement to the lead mid-work and its result wake nobody', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const lead = await chiefName(h)
  await devAtWork(h, crew, async (dev) => {
    await say(h, dev.sessionId, `@${lead} 收到，开始查日志`)
    await settle(80)
  })
  assert.equal(asksToLead(h, crew).length, 0, 'no question went to the lead')
  assert.ok(!roomTurns(h.sent).some(entry => crew.who(entry) === 'chief'), 'nor was its seat called')
})

test('switch on: a member\'s message_bot with ask: true to the lead from its seat goes to the lead\'s chat too', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const lead = await chiefName(h)
  await devAtWork(h, crew, async (dev) => {
    assert.match(await crew.tool('message_bot', { to: lead, message: '我先把服务停了再查', ask: true }, { agent: { id: dev.sessionId }, callId: 'm1' }), /^Called/)
    const ask = await waitFor(() => asksToLead(h, crew)[0])
    assert.match(ask?.message.content[0].text ?? '', /我先把服务停了再查/)
  })
  assert.equal(asksToLead(h, crew).length, 1)
})

test('a line reads as a question: a question mark, a word at its end, an asking form', () => {
  const h = start()
  try {
    for (const text of ['@小巧 用哪个库？', '要不要先停掉服务', '生产库能动吗', 'Which branch should I push to?']) assert.ok(h.rt.qiaoReadsAsQuestion(text), text)
    for (const text of ['@小巧 收到，开始查', '改完了，提交 abc123', '结论我接受了']) assert.ok(!h.rt.qiaoReadsAsQuestion(text), text)
  } finally {
    void h.stop()
  }
})

test('switch on: a supplement to a member at work on the request needs no done_when, in a group or in its own chat', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  // In a group: it goes there, as before, without the fields new work needs.
  const { running } = await crew.post({ goal: '插件页能打开', parts: [{ to: 'Dev', what: '查插件页一直加载', done_when: '原因' }] })
  await crew.endTurn()
  const toGroup = await crew.inTurn(async (exec) => {
    live(h, exec, 8)
    return crew.tool('message_bot', { to: 'Dev', message: '换台电脑能打开，往这个方向查' }, exec)
  }, '换台电脑能打开')
  await crew.endTurn()
  assert.match(toGroup, /^Not sent to Dev's own chat: it already works on this request in group "Ship"/)
  for (let n = 1; n < 6; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  await running
  // In its own chat, in a new turn that names the task it is for.
  await crew.inTurn(async (exec) => {
    live(h, exec, 9)
    assert.match(await crew.tool('message_bot', { to: 'Review', message: '复核发版说明', done_when: '通过或要改的地方', task: 'new', goal: '发出 0.1.72' }, exec), /^Delivered to Review/)
  }, '复核一下发版说明')
  await crew.endTurn()
  const review = rowOf(h.rt, crew.ids.Review)
  const reviewTask = h.rt.qiaoRowById(review.id).taskId
  const out = await crew.inTurn(async (exec) => {
    live(h, exec, 10)
    return crew.tool('message_bot', { to: 'Review', message: '顺便看看版本号对不对', task: h.rt.qiaoTaskShort(reviewTask) }, exec)
  }, '顺便看看版本号')
  await crew.endTurn()
  assert.match(out, /^Delivered to Review/)
  const supplement = rowOf(h.rt, crew.ids.Review)
  assert.equal(h.rt.qiaoRowById(supplement.id).taskId, reviewTask, 'on the task Review is at work on')
  // New work for a member with nothing open still needs its fields.
  await crew.inTurn(async (exec) => {
    live(h, exec, 11)
    await assert.rejects(crew.tool('message_bot', { to: 'Release', message: '准备发版', task: 'new' }, exec), /done_when is missing/)
  }, '准备发版')
  await crew.endTurn()
})

test('switch on: a part whose after names an earlier part still out queues until that part is back', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { running } = await crew.post({ goal: '发出 0.1.72', parts: [{ to: 'Dev', what: '改两处', done_when: '提交号' }] })
  await crew.endTurn()
  const dev = await turnFor(h.sent)
  assert.equal(crew.who(dev), 'Dev')
  // While Dev works, the lead posts the review of Dev's change in a later turn of the same task.
  let reviewRow
  await h.answer(dev.sessionId, dev.message.source.exchangeId, '改完了，提交 abc123', 1, { kind: 'completed' }, async () => {
    const out = await crew.inTurn(async (exec) => {
      live(h, exec, 12)
      return crew.tool('post_to_group', { group: 'Ship', parts: [{ to: 'Review', what: '复核 Dev 的改动', done_when: '通过或要改的地方', after: ['Dev'] }], task: h.rt.qiaoTaskShort(h.rt.qiaoRowById(rowOf(h.rt, crew.ids.Dev).id).taskId) }, exec)
    }, '改完让 Review 复核')
    assert.match(out, /^Posted in "Ship"/)
    assert.match((h.rt.state.rooms[crew.room.id].log ?? []).map(line => line.text).join('\n'), /@Review 复核 Dev 的改动（等 Dev 交回以后）/)
    reviewRow = rowOf(h.rt, crew.ids.Review)
    assert.deepEqual([reviewRow.row, reviewRow.waitsFor], ['queued', [rowOf(h.rt, crew.ids.Dev).id]])
    await settle(60)
    assert.ok(!roomTurns(h.sent).some(entry => crew.who(entry) === 'Review'), 'Review does not start while Dev\'s part is out')
  })
  await crew.endTurn()
  await running
  // Dev's part is back and the round is over: Review's call goes with a quiet post, which opens one.
  const release = await waitFor(() => h.sent.find(entry => entry.sessionId === crew.room.id && entry.message?.source?.qiaoRelease === true))
  assert.ok(release !== undefined, 'a quiet post releases it')
  await h.emit(crew.room.id, { type: 'user/message', data: { source: release.message.source, content: release.message.content } })
  const again = h.relay(crew.room.id)
  const review = await waitFor(() => roomTurns(h.sent).find(entry => crew.who(entry) === 'Review'))
  assert.ok(review, 'Review starts once Dev is back')
  await h.answer(review.sessionId, review.message.source.exchangeId, '通过', 2)
  for (let n = 3; n < 8; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  await again
  assert.equal(reviewRow.row, 'returned')
})

// ---------------------------------------------------------------------------
// The other entries that hand one Bot work (§39.5 "入口都走同一个 openRow").

test('switch on: create_bot with a task is checked as a hand-off; its row carries what it says', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  let name
  await crew.inTurn(async (exec) => {
    live(h, exec)
    const before = Object.keys(h.rt.state.bots).length
    await crew.tool('list_bots', {}, exec)
    await assert.rejects(crew.tool('create_bot', { role: '研究', task: '查一下三家竞品的价格' }, exec), (error) => /done_when is missing/.test(error.message) && !/goal/.test(error.message))
    assert.equal(Object.keys(h.rt.state.bots).length, before, 'nothing is made before the check passes')
    name = /^Created ([^.,]+)/.exec(await crew.tool('create_bot', { role: '研究', task: '查一下三家竞品的价格', done_when: '三家的价格表和出处', limit_min: 20, goal: '告诉用户三家竞品的价格' }, exec))?.[1]
  }, '看看竞品都卖多少钱')
  await crew.endTurn()
  const scout = h.rt.findBot(name)
  assert.ok(scout, `created: ${name}`)
  const row = rowOf(h.rt, scout.id)
  assert.deepEqual([row.sheet, row.doneWhen, row.limitMin, row.goal], [true, '三家的价格表和出处', 20, '告诉用户三家竞品的价格'])
})

test('switch on: message_bot from a seat in a group is checked too; its row there carries done_when', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  await devAtWork(h, crew, async (dev) => {
    const exec = { agent: { id: dev.sessionId }, callId: 'm1' }
    await assert.rejects(crew.tool('message_bot', { to: 'Review', message: '帮我复核缓存这段改动' }, exec), /done_when is missing/)
    assert.match(await crew.tool('message_bot', { to: 'Review', message: '帮我复核缓存这段改动', done_when: '通过或要改的地方' }, exec), /^Called Review in "Ship"/)
    const row = rowOf(h.rt, crew.ids.Review)
    assert.deepEqual([row.kind, row.doneWhen, row.sheet], ['group', '通过或要改的地方', true])
    // A question needs none of it.
    assert.match(await crew.tool('message_bot', { to: 'Release', message: '上次发版是哪天？', ask: true }, exec), /^Called Release/)
  })
})

// ---------------------------------------------------------------------------
// 2026-11-25 lab (sheet-on s8, R4–R6): a member's late result asked for by the lead, whose seat the
// task sheet keeps quiet. The relay's "the work you asked for is done" notice found the lead's seat
// not called, posted another notice, whose relay posted another: 11k empty posts a run.

// Posts Qiao made into the group's Session since `from`, delivered to it one by one as DSH would,
// each relay run to its end; the posts made by those relays come next. Returns how many went in.
async function drainPosts(h, crew, from, play = async () => {}) {
  let n = 0
  for (let at = from; n < 40; n += 1) {
    await settle(30)
    const next = h.sent.slice(at).findIndex(entry => entry.sessionId === crew.room.id && entry.message?.source?.role === 'post')
    if (next === -1) break
    const entry = h.sent[at + next]
    at += next + 1
    await h.emit(crew.room.id, { type: 'user/message', data: { source: entry.message.source, content: entry.message.content } })
    const running = h.relay(crew.room.id)
    for (let k = 1; k < 6; k += 1) {
      const turn = await waitFor(() => roomTurns(h.sent).find(item => !h.answered.has(item.message.source.exchangeId)), 200)
      if (turn === undefined) break
      await play(turn, crew.who(turn), k)
    }
    await running
  }
  return n
}

for (const on of [false, true]) {
  test(`a member's late result for the lead tells the lead's seat at most once, never a notice for a notice (${on ? 'switch on: none, the seat is quiet' : 'switch off'})`, async (t) => {
    const h = start()
    t.after(() => h.stop())
    const crew = await team(h)
    if (on) await sheetOn(h)
    const args = on ? { goal: 'g', parts: [{ to: 'Review', what: '复核覆盖', done_when: '清单' }] } : { message: '@Review 复核覆盖' }
    const { running } = await crew.post(args)
    await crew.endTurn()
    // Review answers and the round ends; its result comes later, as a late reply does once the
    // round moved on from a member.
    for (let k = 1; k < 6; k += 1) {
      const turn = await waitFor(() => roomTurns(h.sent).find(item => !h.answered.has(item.message.source.exchangeId)), 300)
      if (turn === undefined) break
      await h.answer(turn.sessionId, turn.message.source.exchangeId, crew.who(turn) === 'Review' ? '收到，开始查' : '[PASS]', k)
    }
    await running
    const from = h.sent.length
    // Its late result, asked for by the lead.
    await h.rt.postToRoom(h.rt.roomOf(crew.room.id), h.rt.botOf(crew.ids.Review), '复核完了：两处没测到', { late: true, askedBy: crew.chief })
    await drainPosts(h, crew, from, (turn, name, k) => h.answer(turn.sessionId, turn.message.source.exchangeId, '[PASS]', 40 + k))
    const done = h.sent.slice(from).filter(entry => entry.sessionId === crew.room.id && entry.message?.source?.done === true)
    assert.ok(done.length <= (on ? 0 : 1), `done notices: ${done.length}`)
  })
}

test('a done notice for a lead whose seat is quiet makes no further notice; Qiao caps its own posts into a group', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { running } = await crew.post({ goal: 'g', parts: [{ to: 'Review', what: '复核覆盖', done_when: '清单' }] })
  await crew.endTurn()
  const review = await turnFor(h.sent)
  await h.answer(review.sessionId, review.message.source.exchangeId, '收到，开始查', 1)
  await running
  const from = h.sent.length
  await h.rt.postToRoom(h.rt.roomOf(crew.room.id), h.rt.botOf(crew.ids.Review), '', { late: true, done: true, askedBy: crew.chief })
  const n = await drainPosts(h, crew, from, (turn, name, k) => h.answer(turn.sessionId, turn.message.source.exchangeId, '[PASS]', 60 + k))
  assert.equal(n, 1, 'the notice goes in once and makes nothing more')
  // However they come, no more than a few empty posts a group gets in ten seconds.
  const before = h.sent.length
  for (let k = 0; k < 20; k += 1) await h.rt.postToRoom(h.rt.roomOf(crew.room.id), h.rt.botOf(crew.ids.Review), '', { quiet: true, resumed: true })
  const posted = h.sent.slice(before).filter(entry => entry.sessionId === crew.room.id && entry.message?.source?.role === 'post').length
  assert.ok(posted <= 8, `empty posts let through: ${posted}`)
})

test('a parked call whose row ended is dropped, not released again and again; one release is out at a time', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { running } = await crew.post({ goal: 'g', parts: [{ to: 'Review', what: '复核覆盖', done_when: '清单' }] })
  await crew.endTurn()
  const review = await turnFor(h.sent)
  await h.answer(review.sessionId, review.message.source.exchangeId, '好了', 1)
  await running
  const row = rowOf(h.rt, crew.ids.Review)
  const room = h.rt.roomOf(crew.room.id)
  const posts = () => h.sent.filter(entry => entry.sessionId === crew.room.id && entry.message?.source?.qiaoRelease === true).length
  if (row.endedAt === undefined) h.rt.qiaoSetRow(row, 'returned')
  room.paused = [{ id: crew.ids.Dev, name: 'Dev', note: 'x', qiaoRow: row.id }]
  assert.equal(await h.rt.qiaoReleaseRows(room.id), false)
  assert.equal(room.paused, undefined, 'the gone call left')
  assert.equal(posts(), 0)
  // A call whose row is open and waits for nothing: one release, not one per check.
  room.paused = [{ id: crew.ids.Dev, name: 'Dev', note: 'x', qiaoRow: 'not-a-row' }]
  assert.equal(await h.rt.qiaoReleaseRows(room.id), true)
  assert.equal(await h.rt.qiaoReleaseRows(room.id), false)
  assert.equal(posts(), 1)
})

// §41.1: a row not done goes back with what it has, and its hand-over whole like any result,
// not cut to a line.
test('switch on: a row not done comes back with its hand-over whole, not cut to a line', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { running } = await crew.post({ goal: 'g', parts: [{ to: 'Dev', what: '列清单', done_when: '清单' }, { to: 'Review', what: '复核覆盖', done_when: '清单' }] })
  await crew.endTurn()
  const handOver = `做到一半：${'第 4 行分支没测到，balance.js 已看完，format.js 还没看；'.repeat(20)}结尾`
  for (let n = 1; n < 8; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
    if (next === undefined) break
    const dev = crew.who(next) === 'Dev'
    await h.answer(next.sessionId, next.message.source.exchangeId, dev ? handOver : '复核完了，覆盖够', n, dev ? { kind: 'error', error: { code: 'X' } } : undefined)
  }
  await running
  const row = rowOf(h.rt, crew.ids.Dev)
  assert.deepEqual([row.row, row.reason], ['failed', 'error'])
  assert.ok(handOver.length > 400 && handOver.length < 4000)
  const back = await waitFor(() => h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply' && /not done: its model call failed/.test(entry.message.content[0].text)))
  assert.ok(back, 'the lead hears it is not done')
  const text = back.message.content[0].text
  assert.ok(text.includes(`its whole result:\n${handOver}`), text.slice(0, 600))
  assert.ok(!text.includes('Its hand-over:'), 'not twice')
})

// 2026-11-25 lab (s8, sheet on): results came cut at 600 characters; in all three runs the lead
// asked the member twice to send its "truncated" result again, and once the member redid its review.
test('switch on: results come back whole when reasonably short; a long one says how to read it whole, and that works after the log moved on', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { running } = await crew.post({ goal: 'g', parts: [{ to: 'Dev', what: '列清单', done_when: '清单' }, { to: 'Review', what: '复核覆盖', done_when: '清单' }] })
  await crew.endTurn()
  const medium = `**src/billing/balance.js**\n${'- 第 4 行分支没测到\n'.repeat(150)}`.trim()
  const long = `覆盖结论：${'没测到的分支 '.repeat(900)}结尾`
  for (let n = 1; n < 8; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, { Dev: medium, Review: long }[crew.who(next)] ?? '[PASS]', n)
  }
  await running
  const back = await waitFor(() => h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply'))
  const text = back.message.content[0].text
  assert.ok(medium.length > 600 && medium.length < 4000)
  assert.ok(text.includes(`its whole result:\n${medium}`), 'the shorter one whole, its lines kept')
  const ref = text.match(/read it whole with read_group_chat group "Ship" seq (\d+)/)
  assert.ok(ref, text.slice(-400))
  const read = seq => h.ctx.registeredTools.get('read_group_chat').execute({ group: 'Ship', seq }, { agent: { id: crew.chat } })
  assert.ok((await read(Number(ref[1]))).includes('结尾'), 'the seq reads it whole')
  for (let k = 0; k < 70; k += 1) h.rt.qiaoAppendRoom(h.rt.roomOf(crew.room.id), { who: 'User', text: `line ${k}` })
  const later = await read(Number(ref[1]))
  assert.ok(later.startsWith('Review: 覆盖结论') && later.includes('结尾'), later.slice(0, 120))
})

// ---------------------------------------------------------------------------
// The lab of 2026-11-25 (3 runs × 8 scenarios, sheet on): 20 hand-offs refused, 13 for a missing
// goal, 4 for tell_user (one of them a question), 1 for parts, 2 of a member's result to its lead.

test('switch on: a first hand-off without goal goes out; the goal is the user\'s own words, marked as defaulted', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  await crew.inTurn(async (exec) => {
    live(h, exec)
    assert.match(await crew.tool('message_bot', { to: 'Dev', message: '查清 500 元能用多少 token', done_when: '单价表和结论' }, exec), /^Delivered to Dev/)
  }, '  给 toyqiao 充值 500 元余额，\n大概能用多少 token？ ')
  const root = Object.values(h.rt.state.works).find(work => work.root === true && work.to === crew.chief)
  assert.deepEqual([root.goal, root.goalDefaulted], ['给 toyqiao 充值 500 元余额， 大概能用多少 token？', true])
  assert.equal(rowOf(h.rt, crew.ids.Dev).goal, root.goal)
  assert.equal(Object.values(h.rt.state.qiaoInsights?.days ?? {})[0]?.dispatch?.invalid, undefined, 'nothing refused, nothing counted')
  // One the lead writes is kept as it is, not marked.
  const h2 = start()
  t.after(() => h2.stop())
  const crew2 = await team(h2)
  await sheetOn(h2)
  await crew2.inTurn(async (exec) => {
    live(h2, exec)
    await crew2.tool('message_bot', { to: 'Dev', message: '查', done_when: '结论', goal: '告诉用户能用多少' }, exec)
  }, '能用多少？')
  const root2 = Object.values(h2.rt.state.works).find(work => work.root === true && work.to === crew2.chief)
  assert.deepEqual([root2.goal, root2.goalDefaulted], ['告诉用户能用多少', undefined])
})

// Review 12-16: a turn that read two of the user's messages at once works on both; the goal it defaults to and the words
// the members are told are both, not the later one only.
test('switch on: a turn that read two messages at once: the defaulted goal and the user\'s words the member gets are both', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 40 } })
  await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '让 Dev 查一下 500 元能用多少 token' }] } })
  await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '顺便看看哪个模型最便宜' }] } })
  const exec = { agent: { id: crew.chat }, callId: randomUUID() }
  live(h, exec)
  assert.match(await crew.tool('message_bot', { to: 'Dev', message: '查 500 元能用多少 token，哪个模型最便宜', done_when: '单价表和结论' }, exec), /^Delivered to Dev/)
  const root = Object.values(h.rt.state.works).find(work => work.root === true && work.to === crew.chief)
  assert.deepEqual([root.goal, root.goalDefaulted], ['让 Dev 查一下 500 元能用多少 token / 顺便看看哪个模型最便宜', true])
  assert.equal(root.asks.length, 2)
  assert.equal(new Set(root.asks.map(ask => ask.at)).size, 1, 'read together: one time')
})

test('switch on: after the first results, a question (ask: true) or a hand-off to answer the user needs no tell_user; work still does', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const back = await firstBatch(h, crew)
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 40 } })
  await h.emit(crew.chat, { type: 'user/message', data: { source: back.message.source, content: back.message.content } })
  const exec = { agent: { id: crew.chat }, callId: 'r1' }
  assert.match(await crew.tool('message_bot', { to: 'Review', message: '上次发版是哪天？', ask: true }, exec), /^Delivered to Review/)
  assert.match(await crew.tool('message_bot', { to: 'Release', message: '跟用户说一下发版时间', reply_to: 'user' }, exec), /^Delivered to Release/)
  // Work after the results came back, in the chat the user asked in: §39.9 still asks for it.
  await assert.rejects(crew.tool('message_bot', { to: 'Review', message: '提交那 3 个文件前先看看是什么', done_when: '是什么文件' }, exec), /tell_user is missing/)
  await h.emit(crew.chat, { type: 'turn/end', data: { turn: 40, reason: { kind: 'completed' } } })
})

// The lead hands Dev work in Dev's own chat; returns Dev's chat and the work's id, with Dev's turn on it open.
async function devOnWork(h, crew) {
  await crew.inTurn(async (exec) => {
    live(h, exec)
    assert.match(await crew.tool('message_bot', { to: 'Dev', message: '查导入以后默认谁能看到', done_when: '结论和代码位置', goal: '告诉用户导入后谁能看到' }, exec), /^Delivered to Dev/)
  }, '知识库导入团队以后默认谁能看到？')
  await crew.endTurn()
  const work = rowOf(h.rt, crew.ids.Dev).id
  const chat = h.rt.chatOf(crew.ids.Dev)
  await h.emit(chat, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: work, senderSessionId: crew.chief }, content: [{ type: 'text', text: '[Message from 小巧]\n查导入以后默认谁能看到' }] } })
  await h.emit(chat, { type: 'turn/start', data: { turn: 2 } })
  return { chat, work, exec: { agent: { id: chat }, callId: randomUUID() } }
}

test('switch on: a member\'s result sent to its lead with message_bot is not refused for done_when; it is kept as its result and goes up with the answer', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const lead = await chiefName(h)
  const { chat, work, exec } = await devOnWork(h, crew)
  const result = '结论：导入后默认只有导入者本人看得到（import.js:4）'
  const said = await crew.tool('message_bot', { to: lead, message: result, reply_to: 'me' }, exec)
  assert.match(said, new RegExp(`^Not sent as a message: ${lead} is waiting for the result of the work you are doing, so Qiao kept what you wrote as your result`))
  assert.equal(h.sent.filter(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'request').length, 0, 'nothing went to the lead as a message')
  // Its last reply only says it is done: the answer still carries the result.
  await h.emit(chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已交回。' }] } } })
  await h.emit(chat, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  const back = await waitFor(() => h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply'))
  assert.ok(back, 'the answer went up')
  assert.ok(back.message.content[0].text.includes(result), back.message.content[0].text)
  const row = rows(h.rt).find(step => step.id === work)
  assert.ok(String(row.result).startsWith(result), String(row.result))
  assert.equal(Object.values(h.rt.state.qiaoInsights?.days ?? {})[0]?.dispatch?.invalid, undefined, 'a reply is no invalid hand-off')
})

test('switch on: a member\'s question to its lead (ask: true) goes to the lead, and the answer comes back to the member', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const lead = await chiefName(h)
  const { chat, work, exec } = await devOnWork(h, crew)
  assert.match(await crew.tool('message_bot', { to: lead, message: '要查生产库还是测试库？', ask: true }, exec), new RegExp(`^Delivered to ${lead}`))
  const ask = await waitFor(() => h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'request'))
  assert.ok(ask, 'the question reached the lead\'s chat')
  assert.match(ask.message.content.map(block => block.text ?? '').join('\n'), /要查生产库还是测试库？/)
  // The lead answers in its chat; the answer reaches Dev, whose work waits for it.
  const exchangeId = ask.message.source.exchangeId
  await h.emit(crew.chat, { type: 'user/message', data: { source: ask.message.source, content: ask.message.content } })
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 30 } })
  await h.emit(crew.chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '查生产库，只读。' }] } } })
  await h.emit(crew.chat, { type: 'turn/end', data: { turn: 30, reason: { kind: 'completed' } } })
  const answer = await waitFor(() => h.sent.find(entry => entry.sessionId === chat && entry.message?.source?.role === 'reply' && entry.message.source.replyTo === exchangeId))
  assert.ok(answer, 'the answer came back to Dev')
  assert.match(answer.message.content[0].text, /查生产库，只读。/)
  assert.equal(rowOf(h.rt, crew.ids.Dev).id, work, 'a question opens no row')
})

test('switch off: a member\'s message to the lead that waits for it keeps the old answer', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const lead = await chiefName(h)
  await crew.inTurn(async (exec) => {
    live(h, exec)
    await crew.tool('message_bot', { to: 'Dev', message: '查导入以后默认谁能看到' }, exec)
  })
  await crew.endTurn()
  const work = rowOf(h.rt, crew.ids.Dev).id
  const chat = h.rt.chatOf(crew.ids.Dev)
  await h.emit(chat, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: work, senderSessionId: crew.chief }, content: [{ type: 'text', text: 'x' }] } })
  await h.emit(chat, { type: 'turn/start', data: { turn: 2 } })
  const exec = { agent: { id: chat }, callId: 'm1' }
  assert.match(await crew.tool('message_bot', { to: lead, message: '结论' }, exec), new RegExp(`^Not sent: ${lead} is waiting for the result`))
  assert.match(await crew.tool('message_bot', { to: lead, message: '要查哪个库？', ask: true }, exec), new RegExp(`^Not sent: ${lead} is waiting for the result`))
})

test('§39.16: what the user said in the task a Session works on, for the release guard', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const { devChat } = await chatRow(h, crew, '查插件页一直加载')
  const words = h.rt.qiaoTaskAsks(devChat)
  assert.ok(words.length >= 1, 'the request\'s words')
  assert.ok(words.every(text => typeof text === 'string' && text !== ''))
  assert.deepEqual(h.rt.qiaoTaskAsks('no-such-session'), [])
})

test('review 2026-11-26: what the user hands a member directly has no number of tool calls, with the sheet or without', async (t) => {
  for (const sheet of [true, false]) {
    const h = start()
    t.after(() => h.stop())
    const crew = await team(h)
    if (sheet) await sheetOn(h)
    const row = h.rt.qiaoOpenRow({ taskId: 'user-task', kind: 'work', id: `w-user-${sheet}`, botId: crew.ids.Dev, by: 'user', ask: '查插件页一直加载', spec: { limitMin: 15, limitCalls: 30 } })
    assert.equal(row.limitCalls, undefined, sheet ? 'with the sheet' : 'without')
    const handed = h.rt.qiaoOpenRow({ taskId: 'bot-task', kind: 'work', id: `w-bot-${sheet}`, botId: crew.ids.Dev, by: crew.chief, ask: '查插件页一直加载', spec: { limitMin: 15, limitCalls: 30 } })
    assert.equal(handed.limitCalls, 30)
  }
})

test('review 2026-11-26: without the sheet, a line added to a row later does not change its number of tool calls', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const { row } = await chatRow(h, crew, '给 billing 写一个 formatCredits 函数，补测试')
  assert.equal(row.limitCalls, 80)
  await h.rt.deliver({ toId: crew.ids.Dev, role: 'request', exchangeId: row.id, merged: true, text: '顺便看一下为什么测试慢？' }).catch(() => {})
  assert.equal(row.limitCalls, 80, 'still what it was handed as')
})

test('§39.16 low review 3 (1): a card\'s answer posted into the task\'s group is no word of the task (asks, the request\'s words, a row\'s ask); a typed message there is', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { row, devChat } = await chatRow(h, crew, '查插件页一直加载')
  const taskId = h.rt.qiaoRowById(row.id).taskId
  const root = h.rt.state.works[taskId]
  const { running } = await crew.post({ parts: [{ to: 'Review', what: '看看插件页的日志', done_when: '报错' }], task: h.rt.qiaoTaskShort(taskId) })
  const turn = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
  const seat = turn.sessionId
  assert.equal(h.rt.groupOwners.get(seat)?.botId, crew.ids.Review)
  // Review asks with a card in the group; the user picks "推送" (answer-question, src/host/channel.js).
  h.rt.state.questions[seat] = { id: 'q-1', roomId: crew.room.id, botId: crew.ids.Review, question: '日志看完了，要推送吗？', options: [{ label: '推送' }, { label: '先不推' }], multiSelect: false, askedAt: Date.now() }
  assert.equal((await h.call('answer-question', { sessionId: seat, questionId: 'q-1', answer: { selected: ['推送'] } })).ok, true)
  const posted = h.inboxOf(crew.room.id).nextStep.at(-1)
  assert.equal(posted.content[0].text, '@Review 推送')
  await h.emit(crew.room.id, { type: 'user/message', data: { source: posted.source, content: posted.content } })
  assert.equal(root.asks.some(ask => ask.text.includes('推送')), false, 'not in the task\'s asks')
  assert.equal(h.rt.qiaoTaskAsks(devChat).some(text => text.includes('推送')), false, 'nor in what the guard reads for another member on the task')
  // Into the log with its mark: no row's ask is made of it.
  await h.rt.qiaoAppendRoom(h.rt.roomOf(crew.room.id), { who: 'User', text: '@Review 推送', card: true })
  assert.notEqual(h.rt.qiaoCallText(h.rt.roomOf(crew.room.id), crew.ids.Review, undefined), '推送')
  // A message the user types into the group is a word of the task, as before.
  await h.compose(crew.room.id, '@Review 顺便推送', 'steer')
  const typed = h.inboxOf(crew.room.id).nextStep.at(-1)
  await h.emit(crew.room.id, { type: 'user/message', data: { source: typed.source, content: typed.content } })
  assert.ok(root.asks.some(ask => ask.text === '@Review 顺便推送'))
  await h.rt.qiaoAppendRoom(h.rt.roomOf(crew.room.id), { who: 'User', text: '@Review 顺便推送' })
  assert.match(h.rt.qiaoCallText(h.rt.roomOf(crew.room.id), crew.ids.Review, undefined) ?? '', /推送/)
  for (let n = 1; n < 6; n += 1) {
    const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
    if (next === undefined) break
    await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
  }
  await running
  // The round took both into the log; the card's answer kept its mark there (src/host/groups.js, turns.js),
  // and no row of Review's asks for it.
  const log = h.rt.roomOf(crew.room.id).log
  assert.ok(log.filter(entry => entry.text === '@Review 推送').length >= 2)
  assert.ok(log.filter(entry => entry.text === '@Review 推送').every(entry => entry.card === true))
  assert.ok(log.filter(entry => entry.text === '@Review 顺便推送').every(entry => entry.card === undefined))
  const asks = Object.values(h.rt.state.qiaoSteps ?? {}).flat().filter(step => step.botId === crew.ids.Review).map(step => step.ask)
  assert.equal(asks.includes('@Review 推送') || asks.includes('推送'), false, JSON.stringify(asks))
  assert.ok(asks.includes('@Review 顺便推送'), 'the typed @ asks')
})

test('§39.16 low review 4: a card\'s answer that opens a row for a member with none open gives it no ask: no older line stands in, and a push waits for the host\'s card', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { row } = await chatRow(h, crew, '查插件页一直加载')
  const taskId = h.rt.qiaoRowById(row.id).taskId
  const room = h.rt.roomOf(crew.room.id)
  // 小巧 hands Review a part (its turn says nothing of a push); Review's row returns.
  const roundOf = async (fn) => {
    const running = fn()
    for (let n = 1; n < 6; n += 1) {
      const next = await waitFor(() => roomTurns(h.sent).find(entry => !h.answered.has(entry.message.source.exchangeId)), 300)
      if (next === undefined) break
      await h.answer(next.sessionId, next.message.source.exchangeId, '[PASS]', n)
    }
    await running
  }
  await crew.inTurn(exec => crew.tool('post_to_group', { group: 'Ship', parts: [{ to: 'Review', what: '看看插件页的日志', done_when: '报错' }], task: h.rt.qiaoTaskShort(taskId) }, exec), '看看日志')
  await crew.endTurn()
  const delivered = h.sent.findLast(entry => entry.sessionId === room.id && entry.message.source.role === 'post')
  await h.emit(room.id, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
  await roundOf(() => h.relay(room.id))
  const reviewRows = () => rows(h.rt).filter(step => step.botId === crew.ids.Review)
  assert.ok(reviewRows().length > 0 && reviewRows().every(step => !['queued', 'running'].includes(step.row)), JSON.stringify(reviewRows().map(step => step.row)))
  const seat = room.sessions[crew.ids.Review]
  // Earlier in the group a Bot told Review to push and release.
  await h.rt.qiaoAppendRoom(room, { who: 'Dev', botId: crew.ids.Dev, text: '@Review 推送并发版' })
  // Review asks with a card; the user picks "好"; the answer goes into the group and opens a round.
  h.rt.state.questions[seat] = { id: 'q-r4', roomId: room.id, botId: crew.ids.Review, question: '日志看完了，要我接着做吗？', options: [{ label: '好' }, { label: '先不用' }], multiSelect: false, askedAt: Date.now() }
  assert.equal((await h.call('answer-question', { sessionId: seat, questionId: 'q-r4', answer: { selected: ['好'] } })).ok, true)
  const posted = h.inboxOf(room.id).nextStep.at(-1)
  assert.equal(posted.content[0].text, '@Review 好')
  await h.emit(room.id, { type: 'user/message', data: { source: posted.source, content: posted.content } })
  await roundOf(() => h.relay(room.id))
  // The call opened a row of the user's with no ask, and nothing of the push came with it.
  const made = reviewRows().at(-1)
  assert.equal(made.by, 'user')
  assert.equal(String(made.ask ?? '').includes('推送'), false, JSON.stringify(reviewRows().map(step => [step.row, step.by, step.ask])))
  assert.equal(h.rt.qiaoCallText(room, crew.ids.Review, undefined), undefined, 'the last line calling Review is the card\'s: no ask')
  assert.equal(h.rt.qiaoTaskAsks(seat).some(text => /推送|发版/.test(text)), false, JSON.stringify(h.rt.qiaoTaskAsks(seat)))
  // dsh-qiao-guard on the seat: Dev's "@Review 推送并发版" is a Bot's line, and the card's "好" answered
  // another question: the push is not let through, the host asks (outward spec 2026-11-27).
  const said = h.rt.qiaoTaskSaid(seat)
  assert.equal(said.some(item => /推送|发版/.test(item.text ?? '')), false, JSON.stringify(said))
  const judged = []
  const own = h.rt.oneShot
  h.rt.oneShot = async (route, system, text, tag, ...rest) => {
    if (tag?.kind !== 'outward-judge') return own(route, system, text, tag, ...rest)
    judged.push(text)
    return JSON.stringify({ verdict: /typed: "@Review 都推"/.test(text.split('Written by the Bot and the host')[0]) ? 'asked' : 'unsure', standing: 'none', reason: 'stub' })
  }
  const { apply } = await import(new URL('../../internal/app/plugins/dsh-qiao-guard/index.js', import.meta.url).href)
  const listeners = {}
  apply({ inject: () => {}, effect: () => {}, on: (name, fn) => { listeners[name] = fn }, logger: { warn: () => {} } })
  const pushOnSeat = () => listeners['tools/pre-execute']({ name: 'bash', callId: `c-${Math.random()}`, arguments: { command: 'git push origin main' }, agent: { id: seat, session: { id: seat, header: { cwd: '/tmp/proj' } } } }, async () => ({ kind: 'run' }))
  const pending = pushOnSeat()
  const card = await waitFor(() => h.rt.approvalsView().find(entry => entry.outward !== undefined), 1000)
  assert.ok(card, 'the host\'s card, in the group')
  assert.equal(card.roomId, room.id)
  await h.call('approval-answer', { id: card.id, choice: 'reject' })
  assert.equal((await pending).kind, 'deny')
  // 2026-11-27: the user types "@Review 都推" into the group: the user's own word of the task; the push goes.
  await h.compose(room.id, '@Review 都推', 'steer')
  const typed = h.inboxOf(room.id).nextStep.at(-1)
  await h.emit(room.id, { type: 'user/message', data: { source: typed.source, content: typed.content } })
  // Review's turn on the task (as a running turn's live info names its work): there it pushes.
  h.rt.live.set(seat, { ...(h.rt.live.get(seat) ?? {}), turn: 9, info: { ...(h.rt.live.get(seat)?.info ?? {}), work: taskId } })
  assert.ok(h.rt.qiaoTaskSaid(seat).some(item => item.text === '@Review 都推'), JSON.stringify(h.rt.qiaoTaskSaid(seat)))
  assert.equal(h.rt.qiaoTaskSaid(seat).some(item => /推送并发版/.test(item.text ?? '')), false, 'Dev\'s line is still not the user\'s')
  assert.equal((await pushOnSeat()).kind, 'run')
  assert.match(judged.at(-1), /typed: "@Review 都推"/)
})

test('a user decision keeps a root on the board and a linked reply resumes the same ID', async t => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { row } = await chatRow(h, crew, '准备 iOS 0.1.74 发版')
  const id = h.rt.qiaoRowById(row.id).taskId
  h.rt.closeWork(row.id, 'Dev', '构建已上传')
  h.rt.live.set(crew.chat, { turn: 8, texts: [], shown: 0, since: Date.now(), info: { kind: 'bot', role: 'reply', work: id } })
  await crew.tool('wait_for_user', { question: '请选择交易 App 或非交易 App' }, { agent: { id: crew.chat } })
  await h.emit(crew.chat, { type: 'turn/end', data: { turn: 8, reason: { kind: 'completed' } } })
  h.rt.qiaoSweepRoots()
  assert.equal(h.rt.qiaoBoardView().find(entry => entry.id === id).members[0].state, 'waiting-user')
  assert.ok(!(h.rt.state.qiaoDone ?? []).some(entry => entry.id === id))
  h.rt.qiaoTaskFromPage(crew.chat, id)
  await crew.inTurn(exec => crew.tool('message_bot', { to: 'Review', message: '按非交易 App 提交审核', done_when: '审核状态', tell_user: '构建已上传，接下来按非交易 App 提交审核。' }, exec), '选非交易 App，继续提交')
  assert.equal(h.rt.qiaoRowById(rowOf(h.rt, crew.ids.Review).id).taskId, id)
  assert.equal(h.rt.state.works[id].waitingForUser, undefined)
})

test('an answer the lead settles itself closes a waiting root; a turn that asks again keeps it waiting', async t => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const { row } = await chatRow(h, crew, '把猫图背景抠掉')
  const id = h.rt.qiaoRowById(row.id).taskId
  h.rt.closeWork(row.id, 'Dev', '抠好了')
  // Everything handed out is back (the row's answer reached the lead's report turn).
  h.rt.state.works[id].open.length = 0
  h.rt.live.set(crew.chat, { turn: 8, texts: [], shown: 0, since: Date.now(), info: { kind: 'bot', role: 'reply', work: id } })
  await crew.tool('wait_for_user', { question: '要不要再磨一轮？' }, { agent: { id: crew.chat } })
  await h.emit(crew.chat, { type: 'turn/end', data: { turn: 8, reason: { kind: 'completed' } } })
  h.rt.live.delete(crew.chat)
  const userTurn = async (turn, text, during) => {
    await h.emit(crew.chat, { type: 'user/message', time: Date.now() + 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
    h.rt.live.set(crew.chat, { turn, texts: [], shown: 0, since: Date.now() })
    await h.emit(crew.chat, { type: 'turn/start', data: { turn } })
    await during?.()
    await h.emit(crew.chat, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
    h.rt.live.delete(crew.chat)
  }
  // The user's reply, and the lead asks something else in that turn: still waiting.
  await userTurn(9, '你觉得呢', async () => {
    h.rt.live.set(crew.chat, { turn: 9, texts: [], shown: 0, since: Date.now(), info: { kind: 'bot', role: 'reply', work: id } })
    await crew.tool('wait_for_user', { question: '用在网页还是印刷？' }, { agent: { id: crew.chat } })
  })
  assert.equal(h.rt.state.works[id]?.waitingForUser, '用在网页还是印刷？')
  // Another request of this chat waits too: a reply that is not tied to either closes neither.
  const other = 'qiao-root-other-wait'
  h.rt.state.works[other] = { to: crew.chief, root: true, session: crew.chat, ask: '别的事', open: [], results: [], at: Date.now(), waitingForUser: '选哪个？', waitingAt: Date.now() - 10, waitingTurn: 3 }
  await userTurn(10, '网页用，够用了')
  assert.equal(h.rt.state.works[id]?.waitingForUser, '用在网页还是印刷？', 'not closed while it is unclear which was answered')
  assert.equal(h.rt.state.works[other]?.waitingForUser, '选哪个？')
  delete h.rt.state.works[other]
  // 「够用了」: the lead hands nothing on, the request is settled.
  await userTurn(11, '网页用，够用了')
  h.rt.qiaoSweepRoots()
  assert.equal(h.rt.state.works[id], undefined)
  const done = (h.rt.state.qiaoDone ?? []).find(entry => entry.id === id)
  assert.ok(done, 'closed')
  assert.equal(done.report?.turn, 9, 'with the report that asked')
})

test('continuing a finished root reopens the same board card and keeps its earlier steps', async t => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await sheetOn(h)
  const id = 'qiao-root-previous-ios'
  h.rt.state.qiaoDone = [{ id, botId: crew.chief, ask: '发布 iOS 0.1.74', title: '发布 iOS 0.1.74', at: Date.now() - 100_000, closedAt: Date.now() - 3000, sheet: true, rows: [{ who: 'Dev', what: '上传构建', row: 'passed', result: '构建已上传' }] }]
  h.rt.qiaoTaskFromPage(crew.chat, id)
  await crew.inTurn(exec => crew.tool('message_bot', { to: 'Review', message: '提交审核', done_when: '审核状态' }, exec), '继续提交')
  const row = rowOf(h.rt, crew.ids.Review)
  assert.equal(h.rt.qiaoRowById(row.id).taskId, id)
  assert.equal(h.rt.qiaoBoardView().filter(entry => entry.id === id).length, 1)
  assert.ok(!h.rt.qiaoBoardDoneView().some(entry => entry.id === id))
  h.rt.closeWork(row.id, 'Review', '已提交审核')
  h.rt.qiaoCloseRoot(id)
  const reopened = h.rt.state.qiaoDone.filter(entry => entry.id === id)
  assert.equal(reopened.length, 1)
  assert.deepEqual(reopened[0].rows.map(item => item.result), ['构建已上传', '已提交审核'])
})

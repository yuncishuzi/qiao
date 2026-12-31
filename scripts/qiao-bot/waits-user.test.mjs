// Work for another Bot that stops on the user (qiao/waits-user.js, feedback 2026-11-26 备案查询):
// a member hands its browser to the user (browser_tab_handoff) or asks with ask_user while doing
// work its Main Bot handed it. Its turn ends on the card; the work must not go up as "finished
// without a reply". The turn the user's answer opens goes on with the work, and its answer goes
// to the Main Bot, who reports.
//
//   vendor/dsh/node --test scripts/qiao-bot/waits-user.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { REPLY_KIND } from '../../internal/app/plugins/qiao-bot/src/host/constants.js'
import { settle, start, team, waitFor } from './sheet-harness.js'

// browser_tab_handoff registers only where the shell serves Qiao's browser.
Object.assign(process.env, { QIAO_BROWSER_API: 'http://127.0.0.1:1/browser', QIAO_BROWSER_TOKEN: 'tok' })
delete process.env.QIAO_CLOUD_COMPUTER

const rows = rt => Object.values(rt.state.qiaoSteps ?? {}).flat().filter(step => typeof step.row === 'string')
const rowOf = (rt, botId) => rows(rt).filter(step => step.botId === botId).at(-1)
const live = (h, exec, turn = 7) => h.rt.live.get(exec.agent.id) ?? h.rt.live.set(exec.agent.id, { turn, texts: [], shown: 0, since: Date.now() })
const sheetOn = h => h.call('set-prefs', { taskSheet: true })
const text = entry => entry?.message?.content?.[0]?.text ?? ''
const repliesTo = (h, chat, workId) => h.sent.filter(entry => entry.sessionId === chat && entry.message?.source?.role === 'reply' && entry.message.source.replyTo === workId)

// 小巧 hands 小满 the 备案 lookup in a turn the user opened; 小满's turn on it ends on a card.
async function handedOut(h, { sheet = false, card = 'handoff' } = {}) {
  const crew = await team(h, ['小满'])
  if (sheet) await sheetOn(h)
  await crew.inTurn(async (exec) => {
    live(h, exec)
    const args = { to: '小满', message: '打开工信部备案查询页，填好条件，交给他过验证码，然后读出结果', ...(sheet ? { done_when: '四项结果读出来', limit_min: 20 } : {}) }
    assert.match(await crew.tool('message_bot', args, exec), /^Delivered to 小满/)
  }, '我来过验证码')
  await crew.endTurn()
  const root = Object.entries(h.rt.state.works).find(([, work]) => work.root === true)[0]
  const row = rowOf(h.rt, crew.ids.小满)
  const member = h.rt.chatOf(crew.ids.小满)
  await h.emit(member, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: row.id, senderSessionId: crew.chief }, content: [{ type: 'text', text: '查备案' }] } })
  await h.emit(member, { type: 'tool/call', data: { name: 'browser_tab_open', callId: 'o1', arguments: '{"url":"https://beian.miit.gov.cn"}' } })
  await h.emit(member, { type: 'tool/result', data: { callId: 'o1' } })
  const exec = { agent: { id: member }, callId: 'c1', concludeTurn: () => {} }
  if (card === 'handoff' || card === 'credential') {
    assert.match(await crew.tool('browser_tab_handoff', { reason: 'captcha', site: 'beian.miit.gov.cn', note: '查询条件已填好，过完验证码点「已完成」' }, exec), /end your turn now/)
  } else {
    assert.match(await crew.tool('ask_user', { question: '按主办单位查还是按 App 名称查？', options: [{ label: '主办单位' }, { label: 'App 名称' }] }, exec), /card is on screen/)
  }
  // A password card stands in for the hand-over (the same work, a card that typing keeps up).
  if (card === 'credential') {
    const { handoff: _handoff, ...rest } = h.rt.state.questions[member]
    h.rt.state.questions[member] = { ...rest, credential: { kind: 'code' } }
  }
  await h.emit(member, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await settle()
  return { crew, root, row, member, card: h.rt.state.questions[member] }
}

// The note a turn's first step gets, through every pre-step listener, as DSH runs them.
async function preStep(h, sessionId, messages, turn) {
  const { agent } = await h.ctx.sessionController.resolveAgent(sessionId)
  let decision = { kind: 'enter', messages }
  for (const listener of h.ctx.listeners.get('agent/pre-step') ?? []) {
    decision = await listener({ agent, messages, turn, step: 1, signal: AbortSignal.timeout(5000) }, async () => decision)
  }
  return decision.messages.filter(message => message.source?.kind === 'qiao-turn-note').map(message => message.content[0].text).join('\n')
}

// The user answers the card; 小满's next turn, which that answer opens, says `said`. DSH
// claims the answer at the first step and logs it after.
async function answered(h, member, said, turn = 2) {
  const delivered = h.sent.findLast(entry => entry.sessionId === member && entry.message?.source?.kind === REPLY_KIND)
  await h.emit(member, { type: 'turn/start', data: { turn } })
  h.lastNote = await preStep(h, member, [delivered.message], turn)
  await h.emit(member, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: said }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
  await settle()
  return delivered
}

// 小巧's turn on what reached its chat: its report closes the request.
async function leadReads(h, crew, entry, said, turn = 20) {
  await h.emit(crew.chat, { type: 'turn/start', data: { turn } })
  h.leadNote = await preStep(h, crew.chat, [entry.message], turn)
  await h.emit(crew.chat, { type: 'user/message', data: { source: entry.message.source, content: entry.message.content } })
  await h.emit(crew.chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: said }] } } })
  await h.emit(crew.chat, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
  await settle()
}

test('a browser hand-over in work for 小巧 waits for the user; the turn after "done" answers 小巧, who reports', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, root, row, member, card } = await handedOut(h)
  assert.ok(card?.handoff, 'the card is up in 小满\'s chat')
  // Nothing went up: the work and the task stay open, the row waits for the user.
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [], 'no "finished without a reply"')
  assert.ok(h.rt.state.works[row.id], 'the work is open')
  assert.equal(h.rt.state.works[row.id].user.card, card.id)
  assert.ok(h.rt.state.works[root].open.includes(row.id))
  assert.equal(await waitFor(() => row.row === 'waiting-user' && row.row), 'waiting-user')
  // 小巧 hears where the card is, once, as Qiao's note on the request.
  const note = h.sent.filter(entry => entry.sessionId === crew.chat && entry.message?.source?.note === 'waits-user')
  assert.equal(note.length, 1)
  assert.equal(note[0].message.source.role, 'progress')
  assert.equal(note[0].message.source.work, root)
  assert.match(text(note[0]), /^\[Qiao · work you handed out waits for the user\]/)
  assert.match(text(note[0]), /小满 has not finished the work you handed it: it handed its browser to the user .*captcha, beian\.miit\.gov\.cn/)
  assert.match(text(note[0]), /The card says: "需要你在浏览器里完成验证：beian\.miit\.gov\.cn" — 查询条件已填好/)
  // The turn that note opens is a turn the user reads, and does not close the request.
  await leadReads(h, crew, note[0], '验证码在小满的聊天里，点开交接卡过一下就行，结果我来报你。', 10)
  assert.match(h.leadNote, /^\[Qiao\] Work you handed out waits for the user on a card in that Bot's chat\. What you write in this turn shows to the user\./)
  assert.equal(h.rt.state.exchangeTurns[crew.chat]?.includes(10) ?? false, false, 'the user sees 小巧\'s line')
  assert.ok(h.rt.state.works[root], 'the request is still open')
  assert.equal(row.row, 'waiting-user')

  // The user passes the captcha and presses 已完成.
  assert.equal((await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })).ok, true)
  assert.equal(h.rt.state.questions[member], undefined)
  await answered(h, member, '状态：已通过，2026-06-01；名称：Qiao 巧；备案号 闽ICP备2020021857号-15A。')
  assert.match(h.lastNote, /^\[Qiao\] The user answered your card\. This turn goes on with the work 小巧 asked you for: carry it on from where you stopped\. The last thing you write in this turn goes back to 小巧 as your answer; the user sees this turn too\./)
  assert.equal(h.rt.state.exchangeTurns[member]?.includes(2) ?? false, false, 'the user sees the turn they opened')
  const [reply] = repliesTo(h, crew.chat, row.id)
  assert.ok(reply, '小满\'s answer goes to 小巧')
  assert.equal(reply.message.source.work, root)
  assert.match(text(reply), /状态：已通过/)
  assert.doesNotMatch(text(reply), /finished without a reply/)
  assert.equal(h.rt.state.works[row.id], undefined, 'the work closed')
  assert.equal(await waitFor(() => row.row === 'returned' && row.row), 'returned')
  // 小巧's turn on it reports, and the request closes.
  await leadReads(h, crew, reply, '查到了：备案已通过。', 21)
  assert.equal(h.rt.state.works[root], undefined)
  assert.ok(h.rt.state.qiaoDone.some(entry => entry.id === root))
})

test('ask_user in work for 小巧: the same; what the turn after the answer says goes up', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h, { card: 'ask' })
  assert.equal(card.handoff, undefined)
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [])
  const note = h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.note === 'waits-user')
  assert.match(text(note), /waits for the user to answer a card, in 小满's own chat\. The card says: "按主办单位查还是按 App 名称查？"/)
  assert.equal((await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['App 名称'] } })).ok, true)
  await answered(h, member, '按 App 名称查到 1 条：已通过。')
  const [reply] = repliesTo(h, crew.chat, row.id)
  assert.match(text(reply), /按 App 名称查到 1 条/)
})

test('the user closes the card without answering: 小巧 hears the work did not get done', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, root, row, member, card } = await handedOut(h)
  assert.equal((await h.call('dismiss-question', { sessionId: member })).ok, true)
  await settle()
  const [reply] = repliesTo(h, crew.chat, row.id)
  assert.ok(reply)
  assert.match(text(reply), /the user closed the card without answering it, so 小满 did not finish this work/)
  assert.equal(h.rt.state.works[row.id], undefined)
  assert.equal(await waitFor(() => row.row === 'failed' && row.reason), 'stopped')
  // 小巧's turn on it closes the request.
  await leadReads(h, crew, reply, '验证码那张卡被关掉了，没查成。', 21)
  assert.equal(h.rt.state.works[root], undefined)
  assert.equal(card.handoff.reason, 'captcha')
})

test('a stop of the step on the board withdraws the waiting work and its card; a late answer is refused', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, root, row, member, card } = await handedOut(h)
  await h.rt.qiaoStopStep(root, row.id)
  assert.equal(h.rt.state.works[row.id], undefined)
  assert.equal(row.row, 'failed')
  assert.equal(h.rt.state.questions[member], undefined)
  // A page that still shows the card: its answer is stale, nothing goes to 小巧.
  assert.equal((await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })).ok, false)
  assert.deepEqual(repliesTo(h, crew.chat, row.id).filter(entry => /查到了/.test(text(entry))), [])
})

test('the first text the user types while a question card is up is its answer: the work goes on in that turn and goes to 小巧, unrelated or not', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member } = await handedOut(h, { card: 'ask' })
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  const prompt = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我写首诗' }] }
  const note = await preStep(h, member, [prompt], 2)
  assert.doesNotMatch(note, /answered your card/)
  assert.match(note, /^\[Qiao\] The user did not press your card; they wrote this instead: "帮我写首诗"\. Take it as their answer to the card: this turn goes on with the work 小巧 asked you for/)
  await h.emit(member, { type: 'user/message', data: { source: prompt.source, content: prompt.content } })
  assert.equal(h.rt.state.questions[member], undefined, 'the text takes the card\'s place')
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '床前明月光' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await settle()
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /床前明月光/)
  assert.equal(h.rt.state.works[row.id], undefined)
  // Only the first text counts: the next one is the user's own turn.
  await h.emit(member, { type: 'turn/start', data: { turn: 3 } })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '再来一首' }] } })
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '春眠不觉晓' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  await settle()
  assert.equal(h.sent.filter(entry => entry.sessionId === crew.chat && /春眠不觉晓/.test(text(entry))).length, 0)
})

test('typed before the turn starts (logged ahead of turn/start): the same', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member } = await handedOut(h, { card: 'ask' })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '登好了' }] } })
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(h.rt.live.get(member).info.qiaoUserTyped, '登好了')
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '读到了：已通过。' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await settle()
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /读到了：已通过/)
})

// Feedback 2026-11-30: a phone number typed beside a login card left the card up, and the Bot,
// barred from the browser, could only ask the user to type it in themselves.
test('typed beside a browser hand-over: the card goes, the browser is the Bot\'s again, and that turn answers 小巧', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h)
  assert.ok(card.handoff)
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  const prompt = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '手机号 13800000000，验证码登录' }] }
  const note = await preStep(h, member, [prompt], 2)
  assert.match(note, /^\[Qiao\] The user did not press your card; they wrote this instead: "手机号 13800000000，验证码登录"\./)
  await h.emit(member, { type: 'user/message', data: { source: prompt.source, content: prompt.content } })
  assert.equal(h.rt.state.questions[member], undefined, 'the card goes with the message')
  const refused = h.ctx.guards.map(check => check({ name: 'browser_tab_type', agent: { id: member, session: { id: member } } })).find(Boolean)
  assert.equal(refused, undefined, 'the browser tools are the Bot\'s again')
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已填手机号并登录；状态：已通过。' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await settle()
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /状态：已通过/)
  assert.equal(h.rt.state.works[row.id], undefined)
})

test('typed beside a browser hand-over before the turn starts: the turn is still told the browser is back', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member } = await handedOut(h)
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '用短信登录' }] } })
  assert.equal(h.rt.state.questions[member], undefined)
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(h.rt.live.get(member).info.qiaoBrowserBack, true)
  const note = await preStep(h, member, [], 2)
  assert.match(note, /the browser is yours again/)
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已登录，状态：已通过。' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await settle()
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /状态：已通过/)
})

test('typed beside a browser hand-over, and the Bot hands over again in that turn: the work waits on the new card, 小巧 is not told twice', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member } = await handedOut(h)
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  const prompt = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '扫码不方便' }] }
  await preStep(h, member, [prompt], 2)
  await h.emit(member, { type: 'user/message', data: { source: prompt.source, content: prompt.content } })
  live(h, { agent: { id: member } }, 2)
  assert.match(await crew.tool('browser_tab_handoff', { reason: 'login', site: 'xiaohongshu.com', note: '已切到短信登录，填好验证码点「已完成」' }, { agent: { id: member }, callId: 'c2', concludeTurn: () => {} }), /end your turn now/)
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await settle()
  const second = h.rt.state.questions[member]
  assert.ok(second?.handoff)
  assert.equal(h.rt.state.works[row.id].user.card, second.id)
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [])
  assert.equal(h.sent.filter(entry => entry.sessionId === crew.chat && entry.message?.source?.note === 'waits-user').length, 1)
})

test('a relay from 小巧 ahead of the card\'s answer in the same first step: both works go back with that turn', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h)
  await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  const delivered = h.sent.findLast(entry => entry.sessionId === member && entry.message?.source?.kind === REPLY_KIND)
  const relay = { role: 'user', source: { kind: 'bot', role: 'request', exchangeId: 'w2', senderSessionId: crew.chief }, content: [{ type: 'text', text: '顺便问下进度' }] }
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  await preStep(h, member, [relay, delivered.message], 2)
  await h.emit(member, { type: 'user/message', data: { source: relay.source, content: relay.content } })
  await h.emit(member, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '状态：已通过' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await settle()
  assert.equal(h.rt.state.works[row.id], undefined, 'work W closed')
  assert.equal(repliesTo(h, crew.chat, row.id).length, 1)
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /状态：已通过/)
  assert.equal(repliesTo(h, crew.chat, 'w2').length, 1)
})

test('a card that is gone with nothing to take its work up sends the work back to 小满 after a while', async (t) => {
  const h = start({ config: { waitsUserGoneMs: 40 } })
  t.after(() => h.stop())
  const { row, member } = await handedOut(h)
  // Gone without an answer that reaches 小满 (a view's answer took it down, say).
  delete h.rt.state.questions[member]
  h.rt.qiaoUserWaitSettle()
  await settle(60)
  h.rt.qiaoUserWaitSettle()
  const back = await waitFor(() => h.sent.find(entry => entry.sessionId === member && entry.message?.source?.role === 'request' && entry.message.source.exchangeId === row.id && entry.message.source.deferred === true))
  assert.ok(back, 'handed back to 小满 under the work\'s exchange')
  assert.match(text(back), /Your card for this work is no longer up/)
  assert.equal(h.rt.qiaoWaitsUser(row.id), false)
})

test('answered before the turn that put the card up has ended: that turn holds the work, the answer\'s turn answers', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h, ['小满'])
  await crew.inTurn(async (exec) => {
    live(h, exec)
    await crew.tool('message_bot', { to: '小满', message: '查备案' }, exec)
  }, '查')
  await crew.endTurn()
  const row = rowOf(h.rt, crew.ids.小满)
  const member = h.rt.chatOf(crew.ids.小满)
  await h.emit(member, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: row.id, senderSessionId: crew.chief }, content: [{ type: 'text', text: '查备案' }] } })
  await crew.tool('ask_user', { question: 'A 还是 B？', options: [{ label: 'A' }, { label: 'B' }] }, { agent: { id: member }, callId: 'c1', concludeTurn: () => {} })
  const card = h.rt.state.questions[member]
  await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['A'] } })
  await h.emit(member, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await settle()
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [])
  await answered(h, member, '按 A 查到了。', 2)
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /按 A 查到了/)
})

test('a scheduled task that opens a turn of 小满\'s chat does not take the work; the card waits on', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h)
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'schedule' }, content: [{ type: 'text', text: '[SCHEDULE] 每日提醒：喝水' }] } })
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '记得喝水' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await settle()
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [])
  assert.ok(h.rt.state.works[row.id].user)
  assert.equal(h.rt.state.questions[member]?.id, card.id)
  await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  await answered(h, member, '状态：已通过。', 3)
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /状态：已通过/)
})

test('answered while another turn of 小满\'s chat runs, which ends first: the work waits for the answer\'s turn', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h)
  await h.emit(member, { type: 'turn/start', data: { turn: 3 } })
  assert.equal((await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })).ok, true)
  await h.emit(member, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  await settle()
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [], 'not taken for "no answer"')
  assert.ok(h.rt.state.works[row.id])
  await answered(h, member, '状态：已通过。', 4)
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /状态：已通过/)
  assert.equal(await waitFor(() => row.row === 'returned' && row.row), 'returned')
})

test('answered, and 小巧\'s own turn ends before 小满\'s answer turn starts: the work still waits for it', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h)
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 30 } })
  assert.equal((await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })).ok, true)
  await h.emit(crew.chat, { type: 'turn/end', data: { turn: 30, reason: { kind: 'completed' } } })
  await settle()
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [])
  await answered(h, member, '状态：已通过。', 4)
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /状态：已通过/)
})

test('a second card in the turn the answer opened holds the work again, without a second note to 小巧', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h)
  await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  const delivered = h.sent.findLast(entry => entry.sessionId === member && entry.message?.source?.kind === REPLY_KIND)
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  await preStep(h, member, [delivered.message], 2)
  await h.emit(member, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
  await crew.tool('ask_user', { question: '验证码又弹了，再过一次？', options: [{ label: '好' }] }, { agent: { id: member }, callId: 'c2', concludeTurn: () => {} })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await settle()
  const second = h.rt.state.questions[member]
  assert.equal(h.rt.state.works[row.id].user.card, second.id)
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [])
  assert.equal(h.sent.filter(entry => entry.sessionId === crew.chat && entry.message?.source?.note === 'waits-user').length, 1)
  await h.call('answer-question', { sessionId: member, questionId: second.id, answer: { selected: ['好'] } })
  await answered(h, member, '状态：已通过。', 3)
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /状态：已通过/)
})

test('restart inside the turn the answer opened: the turn is picked up again and its answer reaches 小巧', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-waits-user-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const first = start({ home })
  const { crew, row, member, card } = await handedOut(first)
  await first.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  const delivered = first.sent.findLast(entry => entry.sessionId === member && entry.message?.source?.kind === REPLY_KIND)
  await first.emit(member, { type: 'turn/start', data: { turn: 2 } })
  await preStep(first, member, [delivered.message], 2)
  await first.emit(member, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
  await settle(100)
  await first.stop({ keep: true })
  const h = start({ home })
  t.after(() => h.stop({ keep: true }))
  await h.rt.load()
  assert.ok(h.rt.state.works[row.id]?.user?.taken, 'the work is still marked')
  // resume.js picks the turn up a moment after the start, under the work's own exchange.
  const resumed = await waitFor(() => h.sent.find(entry => entry.sessionId === member && entry.message?.source?.resumed === true), 6000)
  assert.equal(resumed.message.source.role, 'request')
  assert.equal(resumed.message.source.exchangeId, row.id)
  await h.emit(member, { type: 'turn/start', data: { turn: 3 } })
  await h.emit(member, { type: 'user/message', data: { source: resumed.message.source, content: resumed.message.content } })
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '状态：已通过。' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  await settle()
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /状态：已通过/)
  assert.equal(h.rt.state.works[row.id], undefined)
})

for (const [label, how] of [
  ['stop everything', h => h.rt.qiaoStopAll('')],
  ['stop (drop_queued) for 小满', (h, crew) => h.rt.qiaoDropQueued({ bot: '小满', stop: true }, { agent: { id: crew.chat } })],
  ['stopping the task on the board', (h, crew, root) => h.rt.qiaoStopTask(root)],
]) {
  test(`${label} while 小满 waits for the user: the work and its card go`, async (t) => {
    const h = start()
    t.after(() => h.stop())
    const { crew, root, row, member } = await handedOut(h)
    await how(h, crew, root)
    await settle(50)
    assert.equal(h.rt.state.works[row.id], undefined)
    assert.equal(h.rt.state.questions[member], undefined, 'the card is withdrawn with the work')
    assert.equal(row.row, 'failed')
    assert.equal(repliesTo(h, crew.chat, row.id).filter(entry => /finished without a reply/.test(text(entry))).length, 0)
  })
}

// Background jobs at the Session level stand in for qiao/background-jobs.js (its own tests run real jobs).
function fakeJobs(h) {
  const jobs = { running: true, held: [], started: false }
  // As the real hold: the turn that started the job, or a turn that goes on with work held for it.
  h.rt.qiaoHoldForJobs = (sessionId, info, { resumed = false } = {}) => {
    if (!jobs.running || (jobs.started && !resumed)) return false
    jobs.started = true
    if (!jobs.held.some(other => other.exchangeId === info.exchangeId)) jobs.held.push(info)
    return true
  }
  h.rt.qiaoTakeHeld = () => jobs.held.shift()
  h.rt.qiaoHeldForWork = (sessionId, work) => jobs.held.some(info => info.exchangeId === work)
  h.rt.qiaoUnholdJobs = (sessionId, work) => { jobs.held = jobs.held.filter(info => info.exchangeId !== work) }
  h.rt.qiaoJobsTurnEnded = () => {}
  return jobs
}
// The turn a job's end opens.
async function jobEnded(h, member, said, turn) {
  await h.emit(member, { type: 'turn/start', data: { turn } })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'tool-jobs' }, content: [{ type: 'text', text: 'background job finished' }] } })
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: said }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
  await settle()
}

test('a card and a background job: the job ends first; its turn does not answer while the card is up', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const jobs = fakeJobs(h)
  const { crew, row, member, card } = await handedOut(h)
  assert.ok(h.rt.state.works[row.id].user, 'the card is noted with the job\'s hold')
  assert.equal(h.sent.filter(entry => entry.sessionId === crew.chat && entry.message?.source?.note === 'waits-user').length, 1)
  jobs.running = false
  await jobEnded(h, member, '下载完了，等你过验证码。', 2)
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [])
  await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  await answered(h, member, '状态：已通过。', 3)
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /状态：已通过/)
})

test('a card and a background job: the user answers first; the answer waits for the job', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const jobs = fakeJobs(h)
  const { crew, row, member, card } = await handedOut(h)
  await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  await answered(h, member, '读到了，等下载完再核对。', 2)
  assert.match(h.lastNote, /The user answered your card\. This turn goes on with the work 小巧 asked you for/)
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [], 'held for the job')
  jobs.running = false
  await jobEnded(h, member, '状态：已通过，下载的截图也对上了。', 3)
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /下载的截图也对上了/)
})

test('a card and a background job: the user closes the card; the job\'s turn later does not answer a second time', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const jobs = fakeJobs(h)
  const { crew, row, member } = await handedOut(h)
  await h.call('dismiss-question', { sessionId: member })
  await settle()
  assert.equal(repliesTo(h, crew.chat, row.id).length, 1)
  assert.equal(jobs.held.length, 0, 'nothing held for the jobs any more')
  jobs.running = false
  await jobEnded(h, member, '下载完了，结果是 X。', 2)
  assert.equal(repliesTo(h, crew.chat, row.id).length, 1, 'one hand-back only')
  // And whatever path would try again, a second answer for this work is not sent.
  h.rt.qiaoTellSender(member, h.rt.workAsker?.(row.id) ?? { kind: 'bot', role: 'request', exchangeId: row.id, senderSessionId: crew.chief }, 'again')
  await settle()
  assert.equal(repliesTo(h, crew.chat, row.id).length, 1)
})

test('a question card and a background job: the user types while the job\'s turn runs; that turn answers once', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const jobs = fakeJobs(h)
  const { crew, row, member } = await handedOut(h, { card: 'ask' })
  jobs.running = false
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'tool-jobs' }, content: [{ type: 'text', text: 'background job finished' }] } })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '登好了' }] } })
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '结果是 X' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await settle()
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /结果是 X/)
})

test('restart in the answer\'s turn when the answer was logged before turn/start: picked up again under the work', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-waits-user-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const first = start({ home })
  const { crew, row, member, card } = await handedOut(first)
  await first.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  const delivered = first.sent.findLast(entry => entry.sessionId === member && entry.message?.source?.kind === REPLY_KIND)
  await first.emit(member, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
  await first.emit(member, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(first.rt.live.get(member).info.exchangeId, row.id)
  await settle(100)
  await first.stop({ keep: true })
  const h = start({ home })
  t.after(() => h.stop({ keep: true }))
  await h.rt.load()
  const resumed = await waitFor(() => h.sent.find(entry => entry.sessionId === member && entry.message?.source?.resumed === true), 6000)
  assert.equal(resumed.message.source.role, 'request')
  assert.equal(resumed.message.source.exchangeId, row.id)
  void crew
})

test('Qiao reloaded while the answer\'s turn ran, and that turn ended meanwhile: its words, not the card turn\'s, go to 小巧', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-waits-user-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const first = start({ home })
  const { crew, row, member, card } = await handedOut(first)
  await first.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  const delivered = first.sent.findLast(entry => entry.sessionId === member && entry.message?.source?.kind === REPLY_KIND)
  await first.emit(member, { type: 'turn/start', data: { turn: 2 } })
  await preStep(first, member, [delivered.message], 2)
  await first.emit(member, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
  assert.equal(first.rt.state.works[row.id].user.turn, 2)
  await settle(100)
  await first.stop({ keep: true })
  const h = start({ home })
  t.after(() => h.stop({ keep: true }))
  // DSH went on: the log has the card turn, then the answer's turn, which ended.
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: row.id, senderSessionId: crew.chief } } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '请过验证码' }] } } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', data: { turn: 2 } },
    { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '状态：已通过。' }] } } },
    { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
  ]
  h.ctx.sessionController.inspect = async sessionId => ({ events: sessionId === member ? events : [] })
  await h.rt.load()
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  const reply = await waitFor(() => repliesTo(h, crew.chat, row.id)[0], 6000)
  assert.match(text(reply), /状态：已通过/)
  assert.doesNotMatch(text(reply), /请过验证码/)
})

test('Qiao reloaded while the card turn ended unseen: the turn that put the card up is no answer; the work waits', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-waits-user-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const first = start({ home })
  const crew = await team(first, ['小满'])
  await crew.inTurn(async (exec) => {
    live(first, exec)
    await crew.tool('message_bot', { to: '小满', message: '查备案' }, exec)
  }, '我来')
  await crew.endTurn()
  const row = rowOf(first.rt, crew.ids.小满)
  const member = first.rt.chatOf(crew.ids.小满)
  await first.emit(member, { type: 'turn/start', data: { turn: 1 } })
  await first.emit(member, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: row.id, senderSessionId: crew.chief }, content: [{ type: 'text', text: '查备案' }] } })
  await crew.tool('browser_tab_handoff', { reason: 'captcha', site: 'beian.miit.gov.cn', note: '过完验证码点「已完成」' }, { agent: { id: member }, callId: 'c1', concludeTurn: () => {} })
  const card = first.rt.state.questions[member]
  await settle(100)
  await first.stop({ keep: true })
  const h = start({ home })
  t.after(() => h.stop({ keep: true }))
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: row.id, senderSessionId: crew.chief } } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '请过验证码' }] } } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  h.ctx.sessionController.inspect = async sessionId => ({ events: sessionId === member ? events : [] })
  await h.rt.load()
  await h.emit(member, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  const note = await waitFor(() => h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.note === 'waits-user'), 6000)
  assert.ok(note, '小巧 hears the work waits for the user')
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [], '"请过验证码" is no answer')
  assert.equal(h.rt.state.works[row.id].user.card, card.id)
  assert.equal(h.rt.state.questions[member].id, card.id)
  await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  await answered(h, member, '状态：已通过。', 2)
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /状态：已通过/)
})

// What the user types in 小满's chat while the browser card is up: a turn of the work, the card stays.
async function typedBeside(h, member, said, turn, { between = async () => {} } = {}) {
  await h.emit(member, { type: 'turn/start', data: { turn } })
  const prompt = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: said }] }
  h.lastNote = await preStep(h, member, [prompt], turn)
  await h.emit(member, { type: 'user/message', data: { source: prompt.source, content: prompt.content } })
  await between()
  return async (reply) => {
    await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: reply }] } } })
    await h.emit(member, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
    await settle()
  }
}

test('typed while the sign-in card is up: the card stays, the work goes on waiting; filling it then hands back the result', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h, { card: 'credential' })
  const end = await typedBeside(h, member, '验证码看不清', 2)
  assert.match(h.lastNote, /^\[Qiao\] The user wrote this in your chat while your sign-in card is still up for them to fill: "验证码看不清"\./)
  assert.match(h.lastNote, /The card stays: this work goes on once they fill the card/)
  assert.equal(h.rt.state.questions[member]?.id, card.id, 'the card stays')
  await end('点一下图片可以换一张。')
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [], 'not handed back')
  assert.equal(h.rt.qiaoWaitsUser(row.id), true)
  assert.equal(h.rt.state.questions[member]?.id, card.id)
  assert.equal(h.sent.filter(entry => entry.sessionId === crew.chat && entry.message?.source?.note === 'waits-user').length, 1, 'no second note')
  assert.equal(await waitFor(() => row.row === 'waiting-user' && row.row), 'waiting-user')
  // A second line: the same.
  await (await typedBeside(h, member, '等下', 3))('好的。')
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [])
  // The toolbar's hand-back answers the card as 已完成.
  await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  await answered(h, member, '状态：已通过。', 4)
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /状态：已通过/)
})

test('the browser handed back while the turn on the typed line runs: that turn\'s end hands back once', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h, { card: 'credential' })
  const end = await typedBeside(h, member, '登好了', 2, {
    between: async () => {
      await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
      const delivered = h.sent.findLast(entry => entry.sessionId === member && entry.message?.source?.kind === REPLY_KIND)
      await h.emit(member, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
    },
  })
  await end('状态：已通过。')
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /状态：已通过/)
})

test('the browser handed back while the turn on the typed line runs, its answer opening the next turn: that turn hands back', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h, { card: 'credential' })
  const end = await typedBeside(h, member, '登好了', 2)
  await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  await end('好，我看一下。')
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [], 'the typed line\'s turn is no answer')
  await answered(h, member, '状态：已通过。', 3)
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /状态：已通过/)
})

test('the user stops the turn on what they typed beside the browser card: the work goes back as stopped, and the card goes', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h, { card: 'credential' })
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '等下' }] } })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  await settle()
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /小满 was stopped: the user stopped the work while 小满's card for them was still up/)
  assert.equal(h.rt.state.works[row.id], undefined)
  assert.equal(h.rt.state.questions[member], undefined, 'no card left behind')
  assert.equal((await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })).ok, false)
})

test('the model call fails in the turn on what the user typed: the work waits on the card again; 已完成 then hands back', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h, { card: 'credential' })
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '等下' }] } })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'error', error: { code: 'RATE', message: 'x' } } } })
  await settle()
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [])
  assert.equal(h.rt.state.questions[member]?.id, card.id)
  assert.equal(h.rt.qiaoWaitsUser(row.id), true)
  await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  await answered(h, member, '状态：已通过。', 3)
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /状态：已通过/)
})

test('the card closed (×) while the turn on what the user typed runs: the work ends as a closed card, not with that turn\'s words', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member } = await handedOut(h, { card: 'credential' })
  const end = await typedBeside(h, member, '等下', 2, { between: async () => { await h.call('dismiss-question', { sessionId: member }) } })
  await end('好的，你处理完点「已完成」。')
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /the user closed the card without answering it/)
  assert.doesNotMatch(text(all[0]), /你处理完点/)
  assert.equal(h.rt.state.works[row.id], undefined)
})

for (const [label, how] of [
  ['the board stops the step', (h, crew, root, row) => h.rt.qiaoStopStep(root, row.id)],
  ['drop_queued withdraws 小满\'s work', (h, crew) => h.rt.qiaoDropQueued({ bot: '小满', stop: true }, { agent: { id: crew.chat } })],
  ['stop everything', h => h.rt.qiaoStopAll('')],
]) {
  test(`${label} while the turn on what the user typed runs: the card goes with the work`, async (t) => {
    const h = start()
    t.after(() => h.stop())
    const { crew, root, row, member } = await handedOut(h, { card: 'credential' })
    const end = await typedBeside(h, member, '等下', 2, { between: async () => { await how(h, crew, root, row) } })
    assert.equal(h.rt.state.works[row.id], undefined)
    assert.equal(h.rt.state.questions[member], undefined, 'the card is withdrawn too')
    await end('好的。')
    assert.equal(h.rt.state.questions[member], undefined)
    assert.equal(repliesTo(h, crew.chat, row.id).filter(entry => /好的。/.test(text(entry))).length, 0)
  })
}

// The log DSH kept while Qiao reloaded: the card turn, the turn on what the user typed, and
// (`answer`) the turn the card's answer opened.
const reloadLog = (crew, row, answer) => [
  { type: 'turn/start', data: { turn: 1 } },
  { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: row.id, senderSessionId: crew.chief } } },
  { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '请过验证码' }] } } },
  { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  { type: 'turn/start', data: { turn: 2 } },
  { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '等下' }] } },
  { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '好的，等你。' }] } } },
  { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
  ...(answer === undefined ? [] : [
    { type: 'turn/start', data: { turn: 3 } },
    { type: 'user/message', data: { source: answer.message.source, content: answer.message.content } },
    { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '状态：已通过。' }] } } },
    { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
  ]),
]

test('Qiao reloaded while the turn on what the user typed ran, 已完成 pressed, both turns ended unseen: the answer\'s turn answers', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-waits-user-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const first = start({ home })
  const { crew, row, member, card } = await handedOut(first, { card: 'credential' })
  await typedBeside(first, member, '等下', 2)
  await first.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  const delivered = first.sent.findLast(entry => entry.sessionId === member && entry.message?.source?.kind === REPLY_KIND)
  assert.equal(first.rt.state.works[row.id].user.answered.id, card.id, 'the answer is noted on the work')
  await settle(100)
  await first.stop({ keep: true })
  const h = start({ home })
  t.after(() => h.stop({ keep: true }))
  h.ctx.sessionController.inspect = async sessionId => ({ events: sessionId === member ? reloadLog(crew, row, delivered) : [] })
  await h.rt.load()
  await h.emit(member, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  const reply = await waitFor(() => repliesTo(h, crew.chat, row.id)[0], 6000)
  assert.match(text(reply), /状态：已通过/)
  assert.doesNotMatch(text(reply), /好的，等你/)
  assert.equal(repliesTo(h, crew.chat, row.id).length, 1)
})

test('Qiao reloaded while the turn on what the user typed ran, which ended unseen with the card still up: the work waits on', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-waits-user-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const first = start({ home })
  const { crew, row, member, card } = await handedOut(first, { card: 'credential' })
  await typedBeside(first, member, '等下', 2)
  await settle(100)
  await first.stop({ keep: true })
  const h = start({ home })
  t.after(() => h.stop({ keep: true }))
  h.ctx.sessionController.inspect = async sessionId => ({ events: sessionId === member ? reloadLog(crew, row) : [] })
  await h.rt.load()
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  await waitFor(() => h.rt.state.works[row.id]?.user?.taken !== true, 8000)
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [])
  assert.equal(h.rt.qiaoWaitsUser(row.id), true)
  await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  await answered(h, member, '状态：已通过。', 3)
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /状态：已通过/)
})

test('the user stops a turn on other work into which they typed beside the card: the card\'s work waits on', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h, { card: 'credential' })
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: 'other-x', senderSessionId: crew.chief }, content: [{ type: 'text', text: '另一件事' }] } })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '验证码看不清' }] } })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  await settle()
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [])
  assert.equal(h.rt.state.questions[member]?.id, card.id)
  assert.equal(h.rt.qiaoWaitsUser(row.id), true)
})

test('the turn on what the user typed says something, then the user stops it: 小巧 gets the host\'s line, not that talk', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member } = await handedOut(h, { card: 'credential' })
  await typedBeside(h, member, '验证码看不清', 2)
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '点一下图片可以换一张。' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  await settle()
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /小满 was stopped: the user stopped the work while 小满's card for them was still up/)
  assert.doesNotMatch(text(all[0]), /换一张/)
  assert.equal(h.rt.state.questions[member], undefined)
})

test('while the browser card is up, 小满\'s browser tools are refused in the turn on what the user typed', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { member, card } = await handedOut(h, { card: 'credential' })
  const guard = name => h.ctx.guards.map(check => check({ name, agent: { id: member, session: { id: member } } })).find(Boolean)
  assert.match(guard('browser_tab_click'), /The browser is in the user's hands/, 'while the work waits on the card')
  await typedBeside(h, member, '等下', 2)
  assert.match(guard('browser_tab_click'), /The browser is in the user's hands/)
  assert.match(guard('browser_tab_observe'), /The browser is in the user's hands/)
  assert.equal(guard('web_search'), undefined)
  await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  assert.equal(guard('browser_tab_click'), undefined, 'handed back: the browser is the Bot\'s again')
})

for (const seenEnd of [true, false]) {
  test(`Qiao shut down inside the turn on what the user typed, card still up (end ${seenEnd ? 'seen' : 'unseen'}): nothing is picked up, the work waits on`, async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'qiao-waits-user-'))
    t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
    const first = start({ home })
    const { crew, row, member, card } = await handedOut(first, { card: 'credential' })
    await typedBeside(first, member, '等下', 2)
    if (seenEnd) await first.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'disposed' } } } })
    await settle(100)
    await first.stop({ keep: true })
    const h = start({ home })
    t.after(() => h.stop({ keep: true }))
    await h.rt.load()
    await settle(3500)
    // (The greeting a new Bot gets is sent again after any restart; it is no work.)
    assert.equal(h.sent.filter(entry => entry.sessionId === member && entry.message?.source?.role !== 'kickoff').length, 0, 'no turn is started while the browser is the user\'s')
    assert.equal(h.rt.state.questions[member]?.id, card.id)
    assert.equal(h.rt.qiaoWaitsUser(row.id), true)
    await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
    await answered(h, member, '状态：已通过。', 3)
    const all = repliesTo(h, crew.chat, row.id)
    assert.equal(all.length, 1)
    assert.match(text(all[0]), /状态：已通过/)
  })
}

test('已完成 pressed, then Qiao shut down inside the turn on what the user typed, the answer lost: the work goes back once, told so', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-waits-user-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const first = start({ home })
  const { crew, row, member, card } = await handedOut(first, { card: 'credential' })
  await typedBeside(first, member, '等下', 2)
  await first.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  await first.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'disposed' } } } })
  await settle(100)
  await first.stop({ keep: true })
  const h = start({ home })
  t.after(() => h.stop({ keep: true }))
  await h.rt.load()
  const back = await waitFor(() => h.sent.find(entry => entry.sessionId === member && entry.message?.source?.exchangeId === row.id), 6000)
  assert.equal(back.message.source.role, 'request')
  assert.match(text(back), /The user answered your card for this work .* while Qiao restarted, and the answer did not reach you/)
  assert.equal(h.sent.filter(entry => entry.sessionId === member && entry.message?.source?.role !== 'kickoff').length, 1, 'once, not also as a plain pick-up')
  await h.emit(member, { type: 'turn/start', data: { turn: 3 } })
  await h.emit(member, { type: 'user/message', data: { source: back.message.source, content: back.message.content } })
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '状态：已通过。' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  await settle(100)
  h.rt.qiaoUserWaitSettle()
  h.rt.qiaoUserWaitSettle(Date.now() + 61_000)
  await settle(100)
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /状态：已通过/)
  assert.equal(h.rt.state.works[row.id], undefined)
  assert.equal(h.sent.filter(entry => entry.sessionId === member && /no longer up/.test(text(entry))).length, 0, 'no fallback after it')
})

test('beside a password card the turn on what the user typed keeps nothing of what it said', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { row, member, card } = await handedOut(h)
  const { handoff: _handoff, ...rest } = card
  h.rt.state.questions[member] = { ...rest, credential: { kind: 'password' } }
  await (await typedBeside(h, member, '密码是 abc123', 2))('好，密码 abc123 我记下了，等你填好卡片。')
  assert.equal(h.rt.qiaoWaitsUser(row.id), true)
  assert.doesNotMatch(JSON.stringify(h.rt.state.works[row.id]), /abc123/)
})

test('restart after 已完成 with the answer still in 小满\'s inbox: nothing is sent, the answer\'s turn takes the work up', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-waits-user-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const first = start({ home })
  const { crew, row, member, card } = await handedOut(first, { card: 'credential' })
  await typedBeside(first, member, '等下', 2)
  await first.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })
  const delivered = first.sent.findLast(entry => entry.sessionId === member && entry.message?.source?.kind === REPLY_KIND)
  await first.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'disposed' } } } })
  await settle(100)
  await first.stop({ keep: true })
  const h = start({ home })
  t.after(() => h.stop({ keep: true }))
  h.inboxOf(member).nextTurn.push({ id: 'm1', role: 'user', source: delivered.message.source, content: delivered.message.content })
  await h.rt.load()
  await settle(3500)
  assert.equal(h.sent.filter(entry => entry.sessionId === member && entry.message?.source?.role !== 'kickoff').length, 0, 'no request is sent')
  assert.equal(h.rt.qiaoWaitsUser(row.id), true)
  await h.emit(member, { type: 'turn/start', data: { turn: 3 } })
  await preStep(h, member, [delivered.message], 3)
  await h.emit(member, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '状态：已通过。' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  await settle()
  const all = repliesTo(h, crew.chat, row.id)
  assert.equal(all.length, 1)
  assert.match(text(all[0]), /状态：已通过/)
})

test('a turn on other work while the browser card is up: its browser tools are refused with that said', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, member } = await handedOut(h)
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: 'other-x', senderSessionId: crew.chief }, content: [{ type: 'text', text: '另一件事' }] } })
  const refused = h.ctx.guards.map(check => check({ name: 'browser_tab_open', agent: { id: member, session: { id: member } } })).find(Boolean)
  assert.match(refused, /the hand-over card of another piece of your work is still up/)
  assert.doesNotMatch(refused, /your card for it is still up/)
})

test('the user stops 小满 in the turn their answer opened: 小巧 hears it was stopped', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, row, member, card } = await handedOut(h)
  assert.equal((await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })).ok, true)
  const delivered = h.sent.findLast(entry => entry.sessionId === member && entry.message?.source?.kind === REPLY_KIND)
  await h.emit(member, { type: 'turn/start', data: { turn: 2 } })
  await h.emit(member, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
  await h.emit(member, { type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  await settle()
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /小满 was stopped before it could answer your message/)
  assert.equal(h.rt.state.works[row.id], undefined)
})

test('task sheet on: the row waits for the user, is not passed, and the task stays open until 小满 answers', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const { crew, root, row, member, card } = await handedOut(h, { sheet: true })
  assert.equal(row.sheet, true)
  assert.equal(await waitFor(() => row.row === 'waiting-user' && row.row), 'waiting-user')
  assert.deepEqual(repliesTo(h, crew.chat, row.id), [])
  const note = h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.note === 'waits-user')
  await leadReads(h, crew, note, '验证码在小满那里。', 10)
  assert.equal(row.row, 'waiting-user', 'not passed by the lead\'s turn')
  assert.ok(h.rt.state.works[root])
  assert.equal((await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })).ok, true)
  await answered(h, member, '状态：已通过。')
  assert.equal(await waitFor(() => row.row === 'returned' && row.row), 'returned')
  assert.ok(repliesTo(h, crew.chat, row.id).some(entry => /状态：已通过/.test(text(entry))))
})

test('restart: the waiting work and its card are kept; the answer after the restart still reaches 小巧', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-waits-user-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const first = start({ home })
  const { crew, row, member, card } = await handedOut(first)
  await settle(50)
  await first.stop({ keep: true })
  const h = start({ home })
  t.after(() => h.stop({ keep: true }))
  await h.rt.load()
  assert.equal(h.rt.state.works[row.id].user.card, card.id)
  assert.equal(h.rt.state.questions[member].id, card.id)
  // What the start looks at once it is up leaves the waiting row and its work alone.
  h.rt.qiaoResumeDone()
  assert.equal(rowOf(h.rt, crew.ids.小满).row, 'waiting-user')
  assert.ok(h.rt.state.works[row.id])
  assert.equal((await h.call('answer-question', { sessionId: member, questionId: card.id, answer: { selected: ['已完成'] } })).ok, true)
  await answered(h, member, '状态：已通过。')
  const reply = h.sent.find(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply' && entry.message.source.replyTo === row.id)
  assert.match(text(reply), /状态：已通过/)
})

test('a turn that ends without a card still answers at once', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h, ['小满'])
  await crew.inTurn(async (exec) => {
    live(h, exec)
    await crew.tool('message_bot', { to: '小满', message: '查一下' }, exec)
  }, '查备案')
  await crew.endTurn()
  const row = rowOf(h.rt, crew.ids.小满)
  const member = h.rt.chatOf(crew.ids.小满)
  // An old card of its chat, from before this work, does not hold it.
  h.rt.state.questions[member] = { id: 'old', question: '旧问题', options: [{ label: '好' }], askedAt: Date.now() - 60_000 }
  await h.emit(member, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(member, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: row.id, senderSessionId: crew.chief }, content: [{ type: 'text', text: '查一下' }] } })
  await h.emit(member, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '已通过' }] } } })
  await h.emit(member, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await settle()
  assert.match(text(repliesTo(h, crew.chat, row.id)[0]), /已通过/)
})

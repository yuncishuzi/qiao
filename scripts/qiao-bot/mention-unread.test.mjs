// A colleague named in a group has not seen the line: the user is asked whether to remind them by DingTalk
// (qiao/mention-unread.js; kb design 2026-12-11 「群里 @ 到真人」 §5, step 4).
//
//   vendor/dsh/node --test scripts/qiao-bot/mention-unread.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REPLY_KIND } from '../../internal/app/plugins/qiao-bot/src/host/constants.js'
import { questionReply } from '../../internal/app/plugins/qiao-bot/src/host/parts.js'
import { choiceOf, dueAt, inWorkHours, install, nextWorkTime, remindMessage, remindNote, unreadCard } from '../../internal/app/plugins/qiao-bot/qiao/mention-unread.js'
import { install as installOutward } from '../../internal/app/plugins/qiao-bot/qiao/outward.js'

// The user's own small-task model (dsh-qiao-local).
globalThis[Symbol.for('qiao.own-models')] = { smallNow: () => ({ provider: 'deepseek', model: 'deepseek-v4.1-flash' }) }

const LIGHT = { rulePackDefs: { lab: { id: 'lab', version: 1, habits: [], numbers: {} } }, prefs: { rulePacks: ['lab'] } }
// Local clock times. 2026-12-11 is a Friday.
const at = (day, hours, minutes = 0) => new Date(2026, 11, day, hours, minutes).getTime()
const MIN = 60_000
const SHEN = { account: 'a1', name: '沈启明' }
const ZHI = { account: 'a3', name: '知足' }
const TEXT = '@沈启明 东华纺织周一调试，接线图和测试报告都放在群文件里了，到现场前看一下'
const CHAT = 'chat-main'

// The judging model's stand-in: the pick on the host's card is a yes to the reminder; anything else is unsure.
const judge = text => JSON.stringify({ verdict: /picked "用钉钉提醒"/.test(text) ? 'asked' : 'unsure', standing: 'none', wider: false, reason: 'stub' })

function bench({ light = true, line = {}, when = at(11, 10) } = {}) {
  const listeners = {}
  const clock = { t: when }
  const turns = []
  const asked = []
  const judged = []
  const said = { value: [] }
  let people = [SHEN, ZHI]
  const state = {
    ...(light ? LIGHT : {}),
    mainBotIds: ['main'],
    bots: { main: { id: 'main', name: '小巧' }, xm: { id: 'xm', name: '小满' } },
    rooms: {
      r1: { id: 'r1', name: '自动化', seq: 1, seen: {}, log: [{ seq: 1, botId: 'main', who: '小巧', text: TEXT, time: when, mentions: ['a1'], mentionAt: when, ...line }] },
    },
    questions: {},
  }
  const rt = {
    state,
    ctx: { on: (name, fn, options) => { (listeners[name] ??= []).push({ fn, prepend: options?.prepend === true }) }, logger: { info() {} } },
    config: { now: () => clock.t, outwardJudgeMs: 500 },
    warn() {},
    save: async () => {},
    roomOf: id => state.rooms[id],
    qiaoRoomPeople: () => people,
    chatOf: id => `chat-${id}`,
    botOf: id => state.bots[id],
    selfOf: id => (id === CHAT ? 'main' : undefined),
    chatOwners: new Map([[CHAT, 'main']]),
    groupOwners: new Map(),
    live: new Map(),
    resolveAgent: async sid => ({ session: { id: sid }, followup: message => turns.push({ sid, message, how: 'followup' }), steer: message => turns.push({ sid, message, how: 'steer' }) }),
    // The outward gate's side.
    isBotSession: id => id === CHAT,
    qiaoAskKey: () => 'chat#1',
    qiaoTaskSaid: () => said.value,
    catalog: async () => [{ id: 'deepseek-v4.1-flash', provider: 'deepseek' }],
    oneShot: async (_route, _system, text) => { judged.push(text); return judge(text) },
    askUserApproval: request => new Promise((resolve) => {
      const entry = { request, answer: outcome => { asked.splice(asked.indexOf(entry), 1); resolve(outcome) } }
      asked.push(entry)
      request.signal?.addEventListener('abort', () => { if (asked.includes(entry)) entry.answer('cancelled') }, { once: true })
    }),
    qiaoStandingRules: async () => [],
    qiaoHostLine: async () => {},
  }
  install(rt)
  installOutward(rt)
  const chain = (name) => {
    const all = listeners[name] ?? []
    return [...all.filter(one => one.prepend).reverse(), ...all.filter(one => !one.prepend)].map(one => one.fn)
  }
  const room = () => state.rooms.r1
  const card = () => state.questions[CHAT]
  const tick = async (t) => { if (t !== undefined) clock.t = t; await rt.qiaoMentionUnreadTick() }
  const answer = (label) => {
    const question = card()
    const took = rt.qiaoMentionUnreadAnswered(CHAT, question, { selected: [label] })
    if (state.questions[CHAT]?.id === question.id) delete state.questions[CHAT]
    return { took, question }
  }
  // The main Bot's first step after the answer (src/host/channel.js sends questionReply as its message).
  const preStep = async (messages, turn) => {
    const [handler] = chain('agent/pre-step')
    return handler({ step: 1, agent: { id: CHAT }, messages, ...(turn !== undefined ? { turn } : {}) }, async () => ({ messages: [] }))
  }
  // A tool call through the pre-execute chain: 'ran' when every hook let it go on.
  let calls = 0
  const run = async (name, args, callId = `call-${(calls += 1)}`) => {
    const handlers = chain('tools/pre-execute')
    const exec = { name, callId, arguments: args, agent: { id: CHAT, session: { id: CHAT } } }
    const step = index => (index >= handlers.length ? 'ran' : handlers[index](exec, () => step(index + 1)))
    return { out: await step(0), callId, exec }
  }
  const approval = (request) => {
    const handlers = chain('approval/request')
    const step = index => (index >= handlers.length ? 'card' : handlers[index](request, () => step(index + 1)))
    return step(0)
  }
  const waitCard = async () => { for (let i = 0; i < 200 && asked.length === 0; i += 1) await new Promise(resolve => setTimeout(resolve, 2)) }
  const event = (id, payload) => { for (const fn of chain('session/event')) fn({ id }, payload) }
  return { rt, state, clock, room, card, tick, answer, preStep, run, approval, event, turns, asked, judged, said, waitCard, setPeople: (list) => { people = list } }
}
const send = (text = remindMessage(TEXT, '自动化'), to = 'u-shen') => ({ args: ['chat', 'message', 'send', '--user', to, '--text', text] })

test('pure: work hours, when it is due, the card and the message', () => {
  assert.equal(inWorkHours(at(11, 7, 59)), false)
  assert.equal(inWorkHours(at(11, 8)), true)
  assert.equal(inWorkHours(at(11, 21, 59)), true)
  assert.equal(inWorkHours(at(11, 22)), false)
  assert.equal(nextWorkTime(at(11, 23)), at(12, 8), 'late at night: the next morning')
  assert.equal(nextWorkTime(at(12, 2)), at(12, 8), 'after midnight: the same morning')
  assert.equal(dueAt(at(11, 10), 30 * MIN), at(11, 10, 30))
  assert.equal(dueAt(at(11, 21, 50), 30 * MIN), at(12, 8), 'past 22:00: waits for 8:00')
  assert.equal(dueAt(at(11, 10), 30 * MIN, [9, 18]), at(11, 10, 30))
  const card = unreadCard({ name: '沈启明', roomName: '自动化', text: TEXT, waited: 30 * MIN, key: 'k', now: 1 })
  assert.equal(card.question, `沈启明 30 分钟还没看到『${TEXT.replace(/\s+/g, ' ').slice(0, 30)}…』。要不要用钉钉私信提醒他？`)
  assert.deepEqual(card.options.map(option => option.label), ['用钉钉提醒', '再等等', '不用了'])
  assert.equal(card.detail, '在「自动化」群里发的。')
  assert.equal(unreadCard({ name: '沈启明', roomName: '自动化', text: TEXT, waited: 31 * MIN, sender: '小满', key: 'k', now: 1 }).detail, '小满 在「自动化」群里发的。', 'a member Bot\'s line says which Bot')
  assert.deepEqual(unreadCard({ name: '沈启明', roomName: '自动化', text: TEXT, waited: 30 * MIN, again: true, key: 'k', now: 1 }).options.map(option => option.label), ['用钉钉提醒', '不用了'], '再等等 once only')
  assert.match(unreadCard({ name: '沈启明', roomName: '自动化', text: 'x', waited: 10 * 60 * MIN, key: 'k', now: 1 }).question, /^沈启明 10 个多小时还没看到/)
  assert.equal(choiceOf(card, { selected: ['用钉钉提醒'] }), 'dingtalk')
  assert.equal(choiceOf(card, { selected: ['再等等'] }), 'later')
  assert.equal(choiceOf(card, { selected: ['不用了'] }), 'drop')
  assert.equal(choiceOf(card, { custom: '算了' }), undefined)
  assert.equal(remindMessage('  @沈启明 周一\n调试 ', '自动化'), '@沈启明 周一 调试（详情在 Qiao『自动化』群）')
})

test('30 minutes unread inside the work hours: the card in the main Bot\'s chat, once', async () => {
  const h = bench()
  await h.tick(at(11, 10, 29))
  assert.equal(h.card(), undefined, 'not before the 30 minutes')
  await h.tick(at(11, 10, 30))
  assert.match(h.card().question, /^沈启明 30 分钟还没看到『@沈启明 东华纺织周一调试/)
  assert.equal(h.card().detail, '在「自动化」群里发的。', 'the main Bot\'s own line names no Bot')
  assert.deepEqual(Object.keys(h.state.questions), [CHAT])
  // The config moves the wait.
  const quick = bench()
  quick.rt.config.mentionUnreadMs = 5 * MIN
  await quick.tick(at(11, 10, 5))
  assert.ok(quick.card())
})

test('a member Bot\'s line goes to the main Bot\'s chat too, naming the Bot; a colleague\'s own line and a quiet one are not asked about', async () => {
  const h = bench({ line: { botId: 'xm', who: '小满' } })
  await h.tick(at(11, 10, 31))
  assert.ok(h.card())
  assert.equal(h.card().detail, '小满 在「自动化」群里发的。')
  const theirs = bench({ line: { by: { account: 'a3' }, who: '知足', botId: undefined } })
  await theirs.tick(at(11, 11))
  assert.equal(theirs.card(), undefined)
  const quiet = bench({ line: { mentionQuiet: true } })
  await quiet.tick(at(11, 11))
  assert.equal(quiet.card(), undefined)
})

test('read, or read receipts off: no card', async () => {
  const read = bench()
  read.room().seen.people = { a1: { seq: 1, at: at(11, 10, 5) } }
  await read.tick(at(11, 11))
  assert.equal(read.card(), undefined)
  const off = bench()
  off.room().seen.people = { a1: { at: at(11, 10, 5), off: true } }
  await off.tick(at(11, 11))
  assert.equal(off.card(), undefined, 'receipts off is never unread')
})

test('outside the work hours it waits for the next start', async () => {
  const h = bench({ when: at(11, 21, 50) })
  await h.tick(at(11, 22, 20))
  assert.equal(h.card(), undefined)
  await h.tick(at(12, 7, 59))
  assert.equal(h.card(), undefined)
  await h.tick(at(12, 8))
  assert.match(h.card().question, /^沈启明 10 个多小时还没看到/)
})

test('不用了: never asked again; the card put away is the same', async () => {
  const h = bench()
  await h.tick(at(11, 10, 30))
  const { took } = h.answer('不用了')
  assert.equal(took, true, 'the host takes it: no Bot turn')
  await h.tick(at(11, 12))
  await h.tick(at(11, 15))
  assert.equal(h.card(), undefined)
  assert.equal(h.turns.length, 0)
  const away = bench()
  await away.tick(at(11, 10, 30))
  const card = away.card()
  delete away.state.questions[CHAT]
  away.rt.qiaoCardDismissed(card)
  await away.tick(at(11, 13))
  assert.equal(away.card(), undefined)
})

test('再等等: asked once more after another 30 minutes, without 再等等; then never again', async () => {
  const h = bench()
  await h.tick(at(11, 10, 30))
  assert.equal(h.answer('再等等').took, true)
  await h.tick(at(11, 10, 59))
  assert.equal(h.card(), undefined)
  await h.tick(at(11, 11))
  assert.deepEqual(h.card().options.map(option => option.label), ['用钉钉提醒', '不用了'])
  assert.match(h.card().question, /^沈启明 1 个多小时还没看到/)
  // 再等等 cannot come back (an old page sending it anyway is taken as 不用了).
  assert.equal(h.rt.qiaoMentionUnreadAnswered(CHAT, h.card(), { selected: ['再等等'] }), true)
  await h.tick(at(11, 12))
  await h.tick(at(11, 14))
  assert.equal(h.card(), undefined)
})

test('queued, never in another card\'s place: another card, an approval, the main Bot at work, the user just wrote', async () => {
  const h = bench()
  h.state.questions[CHAT] = { id: 'bot-card', question: '要哪个版本？', options: [{ label: 'A' }] }
  await h.tick(at(11, 10, 30))
  assert.equal(h.card().id, 'bot-card', 'the Bot\'s card stays')
  delete h.state.questions[CHAT]
  h.rt.live.set(CHAT, { turn: 3 })
  await h.tick(at(11, 10, 31))
  assert.equal(h.card(), undefined, 'not while the main Bot works in that chat')
  h.rt.live.delete(CHAT)
  h.rt.approvalsView = () => [{ sessionId: CHAT }]
  await h.tick(at(11, 10, 32))
  assert.equal(h.card(), undefined, 'not while an approval card is out there')
  h.rt.approvalsView = () => []
  // The user wrote in the main chat just now: a little later.
  h.clock.t = at(11, 10, 32)
  h.event(CHAT, { type: 'user/message', data: { source: { kind: 'user' } } })
  await h.tick(at(11, 10, 33))
  assert.equal(h.card(), undefined, 'right after the user wrote')
  await h.tick(at(11, 10, 35))
  assert.ok(h.card(), 'then it goes up')
})

test('用钉钉提醒: the answer goes to the main Bot, whose turn says whom, where, the line and what to send', async () => {
  const h = bench({ line: { botId: 'xm', who: '小满' } })
  await h.tick(at(11, 10, 30))
  const { took, question } = h.answer('用钉钉提醒')
  assert.equal(took, false, 'not the host\'s: src/host/channel.js sends it on to the main Bot')
  const reply = questionReply(question, { selected: ['用钉钉提醒'] })
  assert.equal(reply.source.kind, REPLY_KIND)
  const decision = await h.preStep([{ role: 'user', content: [{ type: 'text', text: reply.text }], source: reply.source }])
  const note = decision.messages.at(-1).content[0].text
  assert.match(note, /沈启明/)
  assert.match(note, /「自动化」/)
  assert.match(note, /小满 posted it/)
  assert.ok(note.includes(`«${TEXT}»`), 'the line word for word')
  assert.ok(note.includes(`«${TEXT}（详情在 Qiao『自动化』群）»`), 'what to send')
  assert.match(note, /outward action the user agreed to/)
  assert.match(note, /do not guess: ask the user with ask_user, listing the candidates/)
  assert.equal(note, remindNote({ name: '沈启明', roomName: '自动化', text: TEXT, sender: '小满' }))
  // Only that turn: the next one gets nothing.
  const again = await h.preStep([{ role: 'user', content: [{ type: 'text', text: reply.text }], source: reply.source }])
  assert.deepEqual(again.messages, [])
  // Asked once: nothing more for this line.
  await h.tick(at(11, 12))
  assert.equal(h.card(), undefined)
})

test('the send takes its usual way: the host gates nothing and answers no card', async () => {
  const h = bench()
  await h.tick(at(11, 10, 30))
  const { question } = h.answer('用钉钉提醒')
  const reply = questionReply(question, { selected: ['用钉钉提醒'] })
  await h.preStep([{ role: 'user', content: [{ type: 'text', text: reply.text }], source: reply.source }])
  h.said.value = [{ question: question.question, picks: ['用钉钉提醒'] }]
  const sent = await h.run('dingtalk_cli', send())
  assert.equal(sent.out, 'ran', 'the connector asks by itself (or the pack gate under full access), as before')
  assert.equal(h.judged.length, 0)
  assert.equal(h.asked.length, 0)
  assert.equal(await h.approval({ toolName: 'dingtalk_cli', callId: sent.callId }), 'card', 'the connector\'s own card is not answered by the host')
  assert.equal(h.state.qiaoMentionRecipients, undefined, 'nothing kept of whom it went to')
})

test('read meanwhile, the line rewritten, the group gone, the share taken back: the card is taken away, not asked again', async () => {
  const cases = {
    read: h => { h.room().seen.people = { a1: { seq: 1, at: at(11, 10, 40) } } },
    changed: h => { h.room().log[0] = { ...h.room().log[0], text: '@沈启明 改了：周二调试' } },
    gone: h => { delete h.state.rooms.r1 },
    share: h => { h.setPeople([ZHI]) },
  }
  for (const [name, change] of Object.entries(cases)) {
    const h = bench()
    await h.tick(at(11, 10, 30))
    assert.ok(h.card(), name)
    change(h)
    await h.tick(at(11, 10, 45))
    assert.equal(h.card(), undefined, name)
    await h.tick(at(11, 11, 30))
    assert.equal(h.card(), undefined, `${name}: not again`)
  }
  // 再等等 waiting, then read: nothing more.
  const h = bench()
  await h.tick(at(11, 10, 30))
  h.answer('再等等')
  h.room().seen.people = { a1: { seq: 1, at: at(11, 10, 40) } }
  await h.tick(at(11, 11, 5))
  assert.equal(h.card(), undefined)
})


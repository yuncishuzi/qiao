// Questions a Bot asked the user that are still open (qiao/open-questions.js, kb rule-packs design §20.2-12).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answers, asksAll, install, listLine, questionsIn } from '../../internal/app/plugins/qiao-bot/qiao/open-questions.js'

const LIGHT = { rulePackDefs: { lab: { id: 'lab', version: 1, habits: [], numbers: {} } }, prefs: { rulePacks: ['lab'] } }

function bench(state = LIGHT) {
  const listeners = new Map()
  const lines = []
  const rt = {
    state,
    ctx: { on: (name, fn) => listeners.set(name, [...(listeners.get(name) ?? []), fn]) },
    chatOwners: new Map([['c1', 'b1']]),
    qiaoHostLine: async (sessionId, data) => { lines.push({ sessionId, ...data }) },
    warn: () => {},
  }
  install(rt)
  const emit = (type, data, id = 'c1') => { for (const fn of listeners.get('session/event') ?? []) fn({ id }, { type, data }) }
  const user = (text, kind = 'user') => emit('user/message', { source: { kind }, content: [{ type: 'text', text }] })
  const reply = (text, byUser = true) => {
    emit('turn/start', { turn: 1 })
    if (byUser) emit('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '报价怎么样了' }] })
    emit('assistant/message', { message: { content: [{ type: 'text', text }] } })
    emit('turn/end', { reason: { kind: 'completed' } })
  }
  const card = async (question, id = 'c1') => {
    const [hook] = listeners.get('tools/post-execute')
    return hook({ name: 'ask_user', arguments: { question, options: [{ label: '是' }] }, agent: { id } }, { value: 'ok' }, async () => ({ kind: 'continue' }))
  }
  const preStep = async (id = 'c1') => {
    const [hook] = listeners.get('agent/pre-step')
    const decision = await hook({ agent: { id }, messages: [], step: 1, signal: AbortSignal.timeout(1000) }, async () => ({ kind: 'enter', messages: [] }))
    return decision.messages.map(message => message.content[0].text)
  }
  return { rt, lines, user, reply, card, preStep }
}

test('§20.2-12 pure: questions in a reply, answers, the user asking for all of them', () => {
  assert.deepEqual(questionsIn('报价表做好了。\n1. 运费按厦门到晋江算吗？\n2. 直流线缆要 60 米还是 80 米？\n其他都按清单来。'), ['运费按厦门到晋江算吗？', '直流线缆要 60 米还是 80 米？'])
  assert.deepEqual(questionsIn('```\nwhy?\n```\n好的。'), [])
  assert.equal(answers('运费按厦门到晋江算', '运费按厦门到晋江算吗？'), true)
  assert.equal(answers('好的', '运费按厦门到晋江算吗？'), false)
  for (const text of ['需要我确认的全部给我', '问题给我', '问题都发我', '还要我确认什么', '还有什么需要我确认的', '还有什么要我定的']) assert.equal(asksAll(text), true, text)
  for (const text of ['这个问题不大', '运费按厦门算', '你确认一下有没有问题', '有问题吗', '还有什么问题']) assert.equal(asksAll(text), false, text)
  assert.equal(listLine([]), '目前没有还没回答的问题。')
})

test('§20.2-12 a new card lists the ones still open; the user asking gets the list from the host, and the Bot hears it', async () => {
  const h = bench()
  // A member's question to the Bot that handed it work (a turn no user message started) is not kept.
  h.reply('线缆规格按哪版清单？', false)
  assert.equal(h.rt.qiaoOpenQuestions('c1').length, 0)
  h.reply('报价表做好了。运费按厦门到晋江算吗？直流线缆要 60 米还是 80 米？')
  assert.equal(h.rt.qiaoOpenQuestions('c1').length, 2)
  // The user takes one of them up.
  h.user('运费按厦门到晋江算')
  assert.deepEqual(h.rt.qiaoOpenQuestions('c1').map(entry => entry.text), ['直流线缆要 60 米还是 80 米？'])
  // A new card: its result lists the one still open.
  const decision = await h.card('图册用新版还是旧版？')
  assert.match(decision.additionalContexts[0].content[0].text, /^\[Qiao\] Still unanswered from before \(1\): 1\) 直流线缆要 60 米还是 80 米？\. When you ask the user, ask every open one together/)
  assert.equal(h.rt.qiaoOpenQuestions('c1').length, 2)
  // The user asks for all of them.
  h.user('需要我确认的全部给我')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.lines.length, 1)
  assert.equal(h.lines[0].text, '还没回答的问题（2 个）：\n1. 直流线缆要 60 米还是 80 米？\n2. 图册用新版还是旧版？')
  const [note] = await h.preStep()
  assert.match(note, /Qiao listed these 2 for them in this chat: 1\) 直流线缆要 60 米还是 80 米？ 2\) 图册用新版还是旧版？\. Do not list them again one by one/)
  assert.deepEqual(await h.preStep(), [], 'once')
  // The card's answer (the user's next message) settles the card.
  h.user('新版', 'user-question-reply')
  assert.deepEqual(h.rt.qiaoOpenQuestions('c1').map(entry => entry.text), ['直流线缆要 60 米还是 80 米？'])
})

test('§20.2-12 not a Bot\'s own chat: nothing kept, nothing added', async () => {
  const on = bench()
  assert.equal((await on.card('图册用新版还是旧版？', 'group-seat')).additionalContexts, undefined)
})

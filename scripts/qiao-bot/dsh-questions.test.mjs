// dsh's own permission questions in a Bot Session go to the host's approval card (qiao/dsh-questions.js, user 12-15).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/dsh-questions.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answerOf, cardable, cardText, install } from '../../internal/app/plugins/qiao-bot/qiao/dsh-questions.js'

// As dsh-cua asks for an app (its zh display names no app; subject does).
const appQuestion = () => ({
  id: 'cua-app-access',
  question: 'Allow computer use to launch if needed, read, capture, and control Calculator?',
  detail: 'Once allowed, the agent can view and operate this application in this session.',
  options: [{ label: 'Allow for this session' }, { label: 'Deny' }],
  intent: {
    kind: 'approval',
    approve: 'Allow for this session',
    reject: 'Deny',
    subject: { name: 'Calculator' },
    display: { question: { en: 'Allow the agent to control this application with Computer Use?', zh: '允许智能体通过电脑操作控制这个应用吗？' }, detail: { en: 'In this session only.', zh: '仅在当前会话内有效。' } },
  },
})

function bench(outcome) {
  const handlers = {}
  const asked = []
  const rt = {
    ctx: { on: (name, handler, opts) => { handlers[name] = { handler, opts } } },
    botIdOf: sid => (sid.startsWith('bot-') ? 'xq' : null),
    askUserApproval: async (request) => { asked.push(request); return typeof outcome === 'function' ? outcome(request) : outcome },
  }
  install(rt)
  const ask = (sid, request) => handlers['user-questions/request'].handler({ agent: { id: sid, session: { id: sid } }, questions: [appQuestion()], ...request }, async () => 'dsh')
  return { handlers, asked, ask }
}

test('the card names the app and keeps dsh’s own wording', () => {
  const text = cardText(appQuestion())
  assert.equal(text.zh, '允许智能体通过电脑操作控制这个应用吗？（Calculator）仅在当前会话内有效。')
  assert.equal(text.en, 'Allow the agent to control this application with Computer Use? (Calculator) In this session only.')
  // No display: the plain question and detail, the name not repeated.
  const { display: _d, ...bare } = appQuestion().intent
  assert.equal(cardText({ ...appQuestion(), intent: bare }).en, 'Allow computer use to launch if needed, read, capture, and control Calculator? Once allowed, the agent can view and operate this application in this session.')
})

test('only a single approval question is taken', () => {
  assert.equal(cardable({ questions: [appQuestion()] }), true)
  assert.equal(cardable({ questions: [appQuestion(), appQuestion()] }), false)
  assert.equal(cardable({ questions: [{ ...appQuestion(), intent: undefined }] }), false)
  assert.equal(cardable({ questions: [{ ...appQuestion(), intent: { kind: 'plan-review', approve: 'Approve' } }] }), false)
})

test('允许 and 不允许 come back as the options dsh named', () => {
  const q = appQuestion()
  assert.deepEqual(answerOf(q, 'allowed-once'), { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })
  assert.deepEqual(answerOf(q, 'rejected'), { answers: [{ id: 'cua-app-access', selected: ['Deny'] }] })
  assert.equal(answerOf(q, 'cancelled'), undefined)
})

test('a Bot Session’s question goes to the host card and is answered from it', async () => {
  const { handlers, asked, ask } = bench('allowed-once')
  assert.equal(handlers['user-questions/request'].opts?.prepend, true)
  assert.deepEqual(await ask('bot-chat'), { answers: [{ id: 'cua-app-access', selected: ['Allow for this session'] }] })
  assert.equal(asked.length, 1)
  assert.deepEqual(asked[0].qiaoOutward, { kind: 'permission' }, 'the one-sentence 允许 / 不允许 card, no 「始终允许」')
  assert.match(asked[0].displayReason.zh, /Calculator/)
  assert.deepEqual(await bench('rejected').ask('bot-chat'), { answers: [{ id: 'cua-app-access', selected: ['Deny'] }] })
})

test('Agent Sessions, other questions and no card go on to dsh', async () => {
  const { asked, ask } = bench('allowed-once')
  assert.equal(await ask('agent-1'), 'dsh')
  assert.equal(await ask('bot-chat', { questions: [{ ...appQuestion(), intent: undefined }] }), 'dsh')
  assert.equal(asked.length, 0)
  assert.equal(await bench('unavailable').ask('bot-chat'), 'dsh')
})

test('stopped work ends the question unanswered', async () => {
  await assert.rejects(bench('cancelled').ask('bot-chat'), /not answered \(cancelled\)/)
})

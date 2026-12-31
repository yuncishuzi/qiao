// The lead tells the user what came back in its own words (Bot spec §41.2, qiao/own-words.js).
//
//   vendor/dsh/node --test scripts/qiao-bot/own-words.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OWN_WORDS_KIND, asksUser, relayOnly } from '../../internal/app/plugins/qiao-bot/qiao/own-words.js'
import { start, team, waitFor } from './sheet-harness.js'

test('a bare relay is caught; anything with substance, or in doubt, passes', () => {
  const names = ['苏木', '小满', '阿岚']
  for (const text of ['苏木已完成，详见他的回复。', '根据苏木的发现，已经处理好了。', '小满做完了，结果在群里。', 'Done — see 苏木\'s reply for details.', '阿岚已经查完了，请查看她的回复']) {
    assert.equal(relayOnly(text, names), true, text)
  }
  for (const text of [
    '苏木查完了：500 元约折合 3,300 万 token，按每百万 0.15 元算。',
    '小满改完了 src/billing/format.js，测试 12 项全过。',
    '苏木已完成，但手机端没有这个页面，所以看不到。',
    '小满做完了一半，还差插件页没改。',
    '根据苏木的发现，问题在导入时没有把可见范围改成团队。',
    '好的，我让苏木去查。',
    '',
    `苏木已完成。${'他把导入流程的每一步都过了一遍，团队知识库的可见范围默认只给创建者，其他成员要单独加进去，导入的时候不会自动改，这是设计上的取舍，不是导入失败。'.repeat(2)}`,
  ]) {
    assert.equal(relayOnly(text, names), false, text)
  }
})

// 小巧 hands Dev work in its own chat; Dev answers with `result`; the answer opens 小巧's report turn.
async function reportTurn(h, crew, result) {
  await crew.inTurn(async (exec) => {
    h.rt.live.get(exec.agent.id) ?? h.rt.live.set(exec.agent.id, { turn: 7, texts: [], shown: 0, since: Date.now() })
    await crew.tool('message_bot', { to: 'Dev', message: '查登录页报错' }, exec)
  })
  await crew.endTurn()
  const root = Object.keys(h.rt.state.works).find(id => h.rt.qiaoIsRoot(id))
  const row = Object.values(h.rt.state.qiaoSteps).flat().find(step => step.botId === crew.ids.Dev && typeof step.row === 'string')
  h.rt.qiaoTellSender(h.rt.chatOf(crew.ids.Dev), { exchangeId: row.id, senderSessionId: crew.chief }, result)
  await waitFor(() => row.row === 'returned')
  const reply = await waitFor(() => h.sent.findLast(entry => entry.sessionId === crew.chat && entry.message?.source?.role === 'reply'))
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 20 } })
  await h.emit(crew.chat, { type: 'user/message', data: { source: reply.message.source, content: reply.message.content } })
  return { root, row }
}
const say = (h, crew, text) => h.emit(crew.chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
const stopping = async (h, crew) => {
  const steered = []
  for (const listener of h.ctx.listeners.get('agent/turn-stopping') ?? []) await listener({ agent: { id: crew.chat, steer: message => steered.push(message) }, turn: 20, signal: new AbortController().signal })
  return steered.filter(message => message.source?.kind === OWN_WORDS_KIND)
}

test('the report that only relays a member\'s result goes back once; the second one passes', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await reportTurn(h, crew, '登录页报错是因为 token 过期后没有刷新：src/auth/session.js 第 42 行只在启动时读一次。改法：过期前 5 分钟刷新。')
  await say(h, crew, 'Dev 已完成，详见他的回复。')
  const [note] = await stopping(h, crew)
  assert.ok(note, 'sent back')
  assert.match(note.content[0].text, /Tell the user Dev's results in your own words: the conclusion, which files were changed or made, and what is not done/)
  await say(h, crew, 'Dev 已完成，详见他的回复。')
  assert.deepEqual(await stopping(h, crew), [], 'once a turn')
})

test('a report with its own substance, or a member result with nothing in it, passes', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await reportTurn(h, crew, '登录页报错是因为 token 过期后没有刷新：src/auth/session.js 第 42 行只在启动时读一次。改法：过期前 5 分钟刷新。')
  await say(h, crew, '查清楚了：token 过期后没刷新（src/auth/session.js 第 42 行），过期前 5 分钟刷新就好。')
  assert.deepEqual(await stopping(h, crew), [])
  const other = start()
  t.after(() => other.stop())
  const crew2 = await team(other)
  await reportTurn(other, crew2, '好了')
  await say(other, crew2, 'Dev 已完成，详见他的回复。')
  assert.deepEqual(await stopping(other, crew2), [], 'nothing of substance came back')
})

test('a turn that ends on a question to the user, with a question card, or on no words passes; under 极简 the note asks for a short answer', async (t) => {
  assert.equal(asksUser('Dev 已完成，详见他的回复。要我接着部署吗？'), true)
  assert.equal(asksUser('Dev is done, see the reply. Shall I deploy it?)'), true)
  assert.equal(asksUser('Dev 已完成，详见他的回复。'), false)
  const result = '登录页报错是因为 token 过期后没有刷新：src/auth/session.js 第 42 行只在启动时读一次。改法：过期前 5 分钟刷新。'
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await reportTurn(h, crew, result)
  await say(h, crew, 'Dev 已完成，详见他的回复。要我接着部署吗？')
  assert.deepEqual(await stopping(h, crew), [], 'a question to the user')
  await say(h, crew, 'Dev 已完成，详见他的回复。')
  h.rt.state.questions = { ...(h.rt.state.questions ?? {}), [crew.chat]: { id: 'q1' } }
  assert.deepEqual(await stopping(h, crew), [], 'a question card waits')
  delete h.rt.state.questions[crew.chat]
  await h.emit(crew.chat, { type: 'assistant/message', data: { message: { content: [{ type: 'tool_call', name: 'read' }] } } })
  assert.deepEqual(await stopping(h, crew), [], 'its last message has no words: the relay before it is not what it ends on')
  h.rt.state.prefs = { ...(h.rt.state.prefs ?? {}), brief: true }
  await say(h, crew, 'Dev 已完成，详见他的回复。')
  const [note] = await stopping(h, crew)
  assert.match(note.content[0].text, /Keep it short and plain/)
  assert.doesNotMatch(note.content[0].text, /again, whole/)
})

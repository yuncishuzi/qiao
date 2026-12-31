// "I have someone on it" with nobody on it (Bot spec §39.16, qiao/handed-out.js).
//
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/handed-out.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HANDED_OUT_KIND, claimsHandOff } from '../../internal/app/plugins/qiao-bot/qiao/handed-out.js'
import { start, team } from './sheet-harness.js'

test('what counts as saying work is out: a done or doing form, or a reply that ends on a promise to come back', () => {
  for (const text of [
    '这件事需要到后台查看真实数据才能判断。我已经让团队助手去查。需要你自己确认两件事。查到后我立刻回你。',
    '已让苏木去查这个库的归属，结果回来我就告诉你。',
    '我让小满再去核一遍导入记录了。',
    '已经安排阿岚跟进发版。',
    '这事派给苏木了。',
    '已经交给团队里的同事处理。',
    '已转给小满跟进。',
    'I\'ve asked Dev to look into it.',
    'Dev is on it.',
    // A question elsewhere in the reply does not hide a hand-off said as done.
    '我已经让小满去查导入记录了。你那边还要别的吗？',
  ]) assert.equal(claimsHandOff(text, ['苏木', '小满', '阿岚', 'Dev']), 'handed', text)
  for (const text of [
    '我先看了一下，搜不到这个库。查清楚后我马上告诉你。',
    '这个要到后台看数据。有结果了第一时间回你。',
    'I could not find it yet. I\'ll get back to you.',
  ]) assert.equal(claimsHandOff(text), 'promised', text)
  for (const text of [
    '下一步我可以让一个 Bot 去查这次导入的记录。',
    '要不要让苏木去查一下？',
    '如果让小满去改，大概要半小时。',
    '导入是成功的，553 篇文档都在，只是这个库还是私有。你在电脑上把它改成团队可见就行。',
    '建议让阿岚先核一遍再发。',
    // Review 2026-11-26: talking to the user, or to a system, is no hand-off.
    '正在请求接口，稍等。',
    '已经请你确认过了，这里不再重复。',
    '请你重启一下客户端再试。',
    '已通知你的邮箱里有一封说明。',
    '这是派发给 worker 的任务队列，不是人工处理的。',
    // Review 2 (2026-11-26): 已经 + 派发给 a system goes by the patterns that want a person after it.
    '已经派发给 worker 的任务会重试。',
    '已经安排到明天的队列里。',
    '导出的文件已交给系统归档。',
    '我已经让小满停止排查插件页的问题了，小满那边没有留下待办。',
    '你说哪样，我让谁去查：我去调一个 Bot 翻导入日志，或者你截图发我。',
    '如果你希望我查，请告诉我可以用哪个账号登录查看，我再安排人去核对。',
    // User feedback 2026-11-26: an offer put as a question, followed by more words.
    '备案登记的名字就是「Qiao」这四个字，只能填 Qiao。要我让人去后台改名吗？改名之后中国大陆的供应再加回去，然后照常提审。',
    '要我让小满去查一下导入记录吗？查完再决定怎么改。',
    '我让苏木去看一下这块，可以吗？',
    '',
  ]) assert.equal(claimsHandOff(text), undefined, text)
})

const say = (h, crew, text) => h.emit(crew.chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
const userTurn = async (h, crew, text = '团队知识库为什么看不到？') => {
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 30 } })
  await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
}
const stopping = async (h, crew, inbox) => {
  const steered = []
  for (const listener of h.ctx.listeners.get('agent/turn-stopping') ?? []) await listener({ agent: { id: crew.chat, steer: message => steered.push(message), ...(inbox ? { inbox } : {}) }, turn: 30, signal: new AbortController().signal })
  return steered.filter(message => message.source?.kind === HANDED_OUT_KIND)
}
const counted = (h, key) => Object.values(h.rt.state.qiaoInsights?.days ?? {}).reduce((sum, day) => sum + (day.work?.[key] ?? 0), 0)

test('2026-11-26: "我已经让团队助手去查" in a turn that handed nothing out goes back once; said again, it passes', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await userTurn(h, crew)
  await say(h, crew, '我已经让团队助手去查。查到后我立刻回你。')
  const [note] = await stopping(h, crew)
  assert.ok(note, 'sent back')
  assert.match(note.content[0].text, /tells the user that work was handed out, but this turn handed nothing out: no message_bot, create_bot, post_to_group or message_remote_bot/)
  await h.emit(crew.chat, { type: 'user/message', data: { source: note.source, content: note.content } })
  await say(h, crew, '我已经让团队助手去查。')
  assert.deepEqual(await stopping(h, crew), [], 'the second time passes')
})

test('a promise to come back with nothing running goes back too; a turn that did hand work out, or that ends on a question, passes', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await userTurn(h, crew)
  await say(h, crew, '搜不到这个库。查清楚后我马上告诉你。')
  const [note] = await stopping(h, crew)
  assert.match(note.content[0].text, /ends on a promise to come back with a result/)
  // An offer that ends on a question waits for the user.
  await userTurn(h, crew)
  await say(h, crew, '下一步我可以让一个 Bot 去查导入记录。要我去查吗？')
  assert.deepEqual(await stopping(h, crew), [])
  // The hand-off tool went out in this turn.
  await userTurn(h, crew)
  await h.emit(crew.chat, { type: 'tool/call', data: { name: 'message_bot', arguments: '{"to":"Dev","message":"查导入记录"}' } })
  await say(h, crew, '已让 Dev 去查，结果回来我告诉你。')
  assert.deepEqual(await stopping(h, crew), [])
})

test('work handed out in an earlier turn is still out: "已让 Dev 在查" is true and passes; a turn a Bot\'s reply opened is not looked at', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await crew.inTurn(async (exec) => {
    h.rt.live.get(exec.agent.id) ?? h.rt.live.set(exec.agent.id, { turn: 7, texts: [], shown: 0, since: Date.now() })
    await crew.tool('message_bot', { to: 'Dev', message: '查登录页报错' }, exec)
  })
  await crew.endTurn()
  await userTurn(h, crew, 'Dev 查得怎么样了？')
  await say(h, crew, '已让 Dev 去查了，查到后我告诉你。')
  assert.deepEqual(await stopping(h, crew), [])
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 31 } })
  await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'bot', role: 'reply' }, content: [{ type: 'text', text: '查完了' }] } })
  await say(h, crew, '已经让苏木去核了。')
  assert.deepEqual(await stopping(h, crew), [])
})

test('review 2026-11-26: one note a stop: when the own-words check sent the turn back just now, this one waits', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await userTurn(h, crew)
  await say(h, crew, '我已经让团队助手去查。查到后我立刻回你。')
  const steered = h.rt.qiaoOwnWordsSteered
  h.rt.qiaoOwnWordsSteered = () => true
  assert.deepEqual(await stopping(h, crew), [])
  h.rt.qiaoOwnWordsSteered = steered
  assert.equal((await stopping(h, crew)).length, 1, 'at the next stop it is said')
})

test('review 2 (2026-11-26): one note a stop, told apart by the turn and step the stop comes after, not by a time window', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await userTurn(h, crew)
  await h.emit(crew.chat, { type: 'step/start', data: { turn: 30, step: 1 } })
  await say(h, crew, '我已经让团队助手去查。查到后我立刻回你。')
  const check = h.rt.qiaoOwnWordsCheck
  h.rt.qiaoOwnWordsCheck = () => '[Qiao] own words'
  assert.deepEqual(await stopping(h, crew), [], 'the own-words note went at this stop')
  assert.equal(h.rt.qiaoOwnWordsSteered(crew.chat, 30), true)
  h.rt.qiaoOwnWordsCheck = check
  await new Promise(resolve => setTimeout(resolve, 1100))
  assert.deepEqual(await stopping(h, crew), [], 'the same stop, however long after')
  // The turn went on (a step), and stops again: this check's turn.
  await h.emit(crew.chat, { type: 'step/start', data: { turn: 30, step: 2 } })
  assert.equal(h.rt.qiaoOwnWordsSteered(crew.chat, 30), false)
  assert.equal((await stopping(h, crew)).length, 1)
})

test('a correction steers the explicitly named active task without creating another one', async t => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  const initial = await crew.inTurn(exec => crew.tool('message_bot', { to: 'Dev', message: 'Finish the Vision cutout' }, exec))
  const task = /Task ID: ([\w-]+)\./.exec(initial)?.[1]
  assert.ok(task)
  const chat = h.rt.chatOf(crew.ids.Dev)
  const original = h.sent.find(entry => entry.sessionId === chat && entry.message.source.exchangeId === task).message
  await h.emit(chat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(chat, { type: 'user/message', data: { source: original.source, content: original.content } })
  const before = Object.keys(h.rt.state.works)
  const updated = await crew.inTurn(exec => crew.tool('message_bot', { to: 'Dev', update_task: task, message: 'Switch to the blue version' }, exec), '优先做蓝底')
  assert.match(updated, /No new task was created/)
  const update = h.sent.findLast(entry => entry.sessionId === chat).message
  assert.equal(update.source.exchangeId, task)
  assert.equal(update.source.taskUpdate, true)
  assert.match(update.content[0].text, /Switch to the blue version/)
  await h.emit(chat, { type: 'user/message', data: { source: update.source, content: update.content } })
  assert.deepEqual(Object.keys(h.rt.state.works), before)
  assert.equal(h.rt.live.get(chat).joined?.length ?? 0, 0)
  await assert.rejects(crew.inTurn(exec => crew.tool('message_bot', { to: 'Review', update_task: task, message: 'Wrong recipient' }, exec)), /not one you handed to Review/)
  assert.deepEqual(Object.keys(h.rt.state.works), before)
})

test('preview 12-16: a Bot\'s answer already back but not read yet (queued for the next turn) is still out: the promise passes', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await userTurn(h, crew, '帮我准备下周的周会')
  await say(h, crew, '议程草案在上面。苏木的 3 条回来后我再转给你。')
  const waiting = { nextTurn: [{ id: 'm1', source: { kind: 'bot', role: 'reply', senderName: '苏木' } }], nextStep: [] }
  assert.deepEqual(await stopping(h, crew, waiting), [])
  // Only a Bot's reply counts: the user's next message waiting is no result.
  await userTurn(h, crew, '帮我准备下周的周会')
  await say(h, crew, '议程草案在上面。苏木的 3 条回来后我再转给你。')
  assert.equal((await stopping(h, crew, { nextTurn: [{ id: 'u1', source: { kind: 'user' } }], nextStep: [] })).length, 1)
})

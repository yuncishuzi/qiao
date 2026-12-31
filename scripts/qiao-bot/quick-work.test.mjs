// What the quick box hands the Main Bot, and how it goes (qiao/quick-work.js).
// vendor/dsh/node --test scripts/qiao-bot/quick-work.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REPLY_KIND as REPLY } from '../../internal/app/plugins/qiao-bot/src/host/constants.js'
import { GONE_LOOKS, install } from '../../internal/app/plugins/qiao-bot/qiao/quick-work.js'

function setup() {
  let hear, solo, n = 0
  const sent = [], stopped = [], board = [], inbox = { nextTurn: [], nextStep: [], remove: id => { inbox.nextTurn = inbox.nextTurn.filter(m => m.id !== id); return true } }
  const rt = {
    state: { mainBotIds: ['b'], questions: {} }, load: async () => {}, botOf: id => (id === 'b' ? { id } : undefined), chatOf: () => 'chat',
    clientRequestId: id => id, ensureCapabilities: async () => {}, resolveAgent: async () => ({ inbox }),
    qiaoBoardSoloOf: () => solo, qiaoBoardView: () => board, qiaoBoardDoneView: () => [], qiaoStopTask: async (id) => { stopped.push(id) },
    ctx: { on: (_e, f) => { hear = f }, sessionController: { prompt: async request => { sent.push(request) } } },
  }
  install(rt)
  const ids = [], rpcs = [], send = rt.qiaoQuickWork.send
  rt.qiaoQuickWork.send = async (m) => { const got = await send(m); if (m.into === undefined) { ids.push(got.id); rpcs.push(sent.at(-1).requestId) } return got }
  const ev = (type, data = {}, id = 'chat') => hear({ id }, { type, data })
  // The request its words went with last (the job's own id is another).
  const rpc = id => { const i = ids.indexOf(id); return i < 0 ? id : rpcs[i] }
  const start = (rid) => { ev('turn/start', { turn: ++n }); ev('user/message', { source: { kind: 'user', rpcId: rpc(rid) } }) }
  const end = (kind = 'completed') => ev('turn/end', { turn: n, reason: { kind } })
  const say = text => ev('assistant/message', { message: { content: [{ type: 'text', text }] } })
  return { rt, rpc, work: rt.qiaoQuickWork, sent, stopped, board, inbox, ev, start, end, say, turn: () => n, solo: v => { solo = v } }
}

test('the words go as they are, queued; the file is a note; done with what she said', async () => {
  const t = setup()
  const { id, sessionId } = await t.work.send({ text: '标题太长了', note: '说的是 /a/b.pptx' })
  assert.equal(sessionId, 'chat')
  assert.deepEqual([t.sent[0].mode, t.sent[0].content], ['queue', [{ type: 'text', text: '标题太长了' }]])
  assert.equal(t.rt.qiaoLineNote(t.rpc(id)), '说的是 /a/b.pptx')
  assert.equal(t.rt.qiaoLineNote(t.rpc(id)), undefined, 'once')
  // The turn running before it is not its own.
  t.ev('turn/start', { turn: 99 }); t.say('别的事'); t.ev('turn/end', { turn: 99, reason: { kind: 'completed' } })
  assert.equal((await t.work.status(id)).state, 'queued')
  t.start(id)
  assert.equal((await t.work.status(id)).state, 'working')
  t.say('改短了'); t.end()
  const s = await t.work.status(id)
  assert.deepEqual([s.state, s.said], ['done', '改短了'])
})

test('a question: waiting; the answer opens its next turn; that one ends it', async () => {
  const t = setup()
  const { id } = await t.work.send({ text: 'x' })
  t.start(id); t.rt.state.questions.chat = { id: 'q', question: '几页？', options: [{ label: '6' }] }; t.end()
  const s = await t.work.status(id)
  assert.deepEqual([s.state, s.question.question], ['waiting', '几页？'])
  delete t.rt.state.questions.chat
  t.ev('turn/start', { turn: 50 }); t.ev('user/message', { source: { kind: REPLY } }); t.say('好了'); t.ev('turn/end', { turn: 50, reason: { kind: 'completed' } })
  assert.deepEqual([(await t.work.status(id)).state, (await t.work.status(id)).said], ['done', '好了'])
})

test('handed on to others: over when the board says so, members shown; a restart goes by the task', async () => {
  const t = setup()
  const { id } = await t.work.send({ text: '写方案' })
  t.solo({ id: 'solo', root: 'root' })
  t.board.push({ id: 'root', title: '方案', members: [{ botId: 'b', lead: true, state: 'waiting' }, { botId: 'c', name: '甲', state: 'working', part: '文案' }] })
  t.start(id); t.end()
  let s = await t.work.status(id)
  assert.deepEqual([s.state, s.task, s.title, s.members.map(m => m.state)], ['working', 'root', '方案', ['waiting', 'working']])
  t.board[0] = { ...t.board[0], done: true, result: '写好了', files: [{ path: '/a/方案.docx', name: '方案.docx' }] }
  s = await t.work.status(id)
  assert.deepEqual([s.state, s.said, s.files.length], ['done', '写好了', 1])
  assert.deepEqual([(await t.work.status('old', { task: 'root' })).state, (await t.work.status('old', { task: 'none' })).state], ['done', 'lost'])
})

test('stop: out of the queue before it began; the task on the board after; a stopped turn', async () => {
  const t = setup()
  const a = (await t.work.send({ text: 'a' })).id
  t.inbox.nextTurn.push({ id: 'm', source: { rpcId: t.rpc(a) } })
  assert.equal(await t.work.stop(a), true)
  assert.deepEqual([t.inbox.nextTurn.length, t.stopped, (await t.work.status(a)).state], [0, [], 'stopped'])
  const b = (await t.work.send({ text: 'b' })).id
  t.solo({ id: 'solo' }); t.start(b)
  await t.work.stop(b); t.end('aborted')
  assert.deepEqual([t.stopped, (await t.work.status(b)).state], [['solo'], 'stopped'])
  const c = (await t.work.send({ text: 'c' })).id
  t.start(c); t.end('aborted')
  assert.equal((await t.work.status(c)).state, 'stopped')
})

test('no team: refused; a prompt that failed leaves nothing behind', async () => {
  const t = setup()
  t.rt.ctx.sessionController.prompt = async () => { throw new Error('no') }
  await assert.rejects(t.work.send({ text: 'x', note: 'n' }))
  t.rt.state.mainBotIds = []
  await assert.rejects(t.work.send({ text: 'x' }), { code: 'bot/not-found' })
})

test('her card superseded: by other box work it ends unanswered, never taking the next turn as its own; by the user it goes on', async () => {
  const t = setup()
  const a = (await t.work.send({ text: 'a' })).id, b = (await t.work.send({ text: 'b' })).id
  t.start(a); t.rt.state.questions.chat = { id: 'q', question: '?', options: [] }; t.end()
  t.start(b); delete t.rt.state.questions.chat
  t.say('今天多云'); t.end()
  assert.deepEqual([(await t.work.status(a)).state, (await t.work.status(b)).said], ['unanswered', '今天多云'])
  const c = (await t.work.send({ text: 'c' })).id
  t.start(c); t.rt.state.questions.chat = { id: 'q2', question: '?', options: [] }; t.end()
  t.start('typed in Qiao'); delete t.rt.state.questions.chat; t.say('按这个做好了'); t.end()
  assert.deepEqual([(await t.work.status(c)).state, (await t.work.status(c)).said], ['done', '按这个做好了'])
  const d = (await t.work.send({ text: 'd' })).id
  t.start(d); t.rt.state.questions.chat = { id: 'q3', question: '?', options: [] }; t.end(); delete t.rt.state.questions.chat
  for (let i = 0; i < GONE_LOOKS; i++) await t.work.status(d)
  assert.equal((await t.work.status(d)).state, 'unanswered', 'dismissed')
})

test('emptied out of the queue in Qiao, it ends; not while a turn runs', async () => {
  const t = setup()
  const c = (await t.work.send({ text: 'c' })).id
  t.ev('turn/start', { turn: 5 })
  for (let i = 0; i < GONE_LOOKS + 2; i++) await t.work.status(c)
  assert.equal((await t.work.status(c)).state, 'queued', 'on its way into the turn')
  t.ev('turn/end', { turn: 5, reason: { kind: 'completed' } })
  for (let i = 0; i < GONE_LOOKS; i++) await t.work.status(c)
  assert.equal((await t.work.status(c)).state, 'stopped')
})

test('stopped after it left the queue and before it is in the turn: that turn is stopped as it gets there', async () => {
  const t = setup(); let cancelled = 0
  t.rt.qiaoStopSession = async () => { cancelled++ }
  const a = (await t.work.send({ text: 'a' })).id
  t.ev('turn/start', { turn: 1 })
  assert.equal(await t.work.stop(a), true)
  assert.equal(cancelled, 0)
  t.ev('user/message', { source: { kind: 'user', rpcId: t.rpc(a) } })
  await Promise.resolve()
  assert.deepEqual([cancelled, (await t.work.status(a)).state], [1, 'stopped'])
})

test('her chat goes on in a fresh part: before it began, in the middle, with a card open', async () => {
  const t = setup(); let chat = 'chat', switching = ''
  t.rt.chatOf = () => chat; t.rt.qiaoSwitching = id => id === switching
  let began = 0
  const { id } = await t.work.send({ text: '改标题', began: () => { began++ } })
  t.ev('turn/start', { turn: 1 }); switching = 'chat'; t.ev('turn/end', { turn: 1, reason: { kind: 'aborted' } })
  for (let i = 0; i < GONE_LOOKS + 2; i++) await t.work.status(id)
  chat = 'chat2'; switching = ''
  t.ev('turn/start', { turn: 1 }, 'chat2'); t.ev('user/message', { source: { kind: 'user', rpcId: t.rpc(id) } }, 'chat2')
  assert.deepEqual([(await t.work.status(id)).state, (await t.work.status(id)).sessionId, began], ['working', 'chat2', 1])
  switching = 'chat2'; t.ev('turn/end', { turn: 1, reason: { kind: 'aborted' } }, 'chat2')
  assert.equal((await t.work.status(id)).state, 'working')
  // As the host does it: the fresh part is at work before the old one is put away.
  chat = 'chat3'
  t.ev('turn/start', { turn: 1 }, 'chat3'); switching = ''
  t.rt.state.questions.chat3 = { id: 'q', question: '几页？', options: [] }
  t.ev('turn/end', { turn: 1, reason: { kind: 'completed' } }, 'chat3')
  assert.equal((await t.work.status(id)).question.question, '几页？')
  chat = 'chat4'; t.rt.state.questions = { chat4: { id: 'q', question: '几页？', options: [] } }
  assert.equal((await t.work.status(id)).question.question, '几页？')
})

test('more words while its own still wait: put to them, taken back out of them; read ones are not', async () => {
  const t = setup()
  t.rt.ctx.sessionController.prompt = async (r) => { t.sent.push(r); t.inbox.nextTurn.push({ id: r.requestId, source: { rpcId: r.requestId } }) }
  const { id } = await t.work.send({ text: '改标题', note: 'n' })
  const { add } = await t.work.send({ text: '字大一点', into: id })
  assert.deepEqual([t.inbox.nextTurn.length, t.sent[1].content[0].text, t.rt.qiaoLineNote(t.sent[1].requestId)], [1, '改标题\n字大一点', 'n'])
  assert.equal(await t.work.unsay(id, add), true)
  assert.deepEqual([t.inbox.nextTurn.length, t.sent[2].content[0].text], [1, '改标题'])
  t.inbox.nextTurn = []; t.ev('turn/start', { turn: 1 }); t.ev('user/message', { source: { kind: 'user', rpcId: t.sent[2].requestId } })
  const more = await t.work.send({ text: '再加一页', into: id })
  assert.equal(await t.work.unsay(id, more.add), true)
  const read = await t.work.send({ text: '再加两页', into: id })
  t.inbox.nextTurn = []; t.ev('user/message', { source: { kind: 'user', rpcId: read.add } })
  assert.equal(await t.work.unsay(id, read.add), false)
  t.end = () => t.ev('turn/end', { turn: 1, reason: { kind: 'completed' } }); t.end()
  assert.equal((await t.work.status(id)).state, 'done')
  assert.equal(await t.work.send({ text: 'x', into: id }), undefined, 'over')
})

test('handed on and asked in one turn: the answer does not end it, the board does', async () => {
  const t = setup()
  const { id } = await t.work.send({ text: '写方案' })
  t.start(id); t.solo({ id: 'solo', root: 'root' }); t.board.push({ id: 'root', members: [] })
  t.rt.state.questions.chat = { id: 'q', question: '几页？', options: [] }; t.end()
  t.solo({ id: 'solo2' })
  t.ev('turn/start', { turn: 40 }); t.ev('user/message', { source: { kind: REPLY } }); delete t.rt.state.questions.chat
  t.say('好，按六页'); t.ev('turn/end', { turn: 40, reason: { kind: 'completed' } })
  assert.deepEqual([(await t.work.status(id)).state, (await t.work.status(id)).task], ['working', 'root'])
})

test('the board does not have it: its own turn is stopped', async () => {
  const t = setup(); let cancelled = 0
  t.rt.live = new Map([['chat', { turn: 1 }]]); t.rt.qiaoStopSession = async () => { cancelled++; t.end('aborted') }
  const a = (await t.work.send({ text: 'a' })).id
  t.start(a)
  assert.equal(await t.work.stop(a), true)
  assert.equal(cancelled, 1)
})

test('more words for it: the same job, handed on or not; done only once they are read', async () => {
  const t = setup()
  const { id } = await t.work.send({ text: '写方案' })
  t.start(id)
  assert.equal((await t.work.send({ text: '十万以内', into: id })).id, id)
  assert.equal(t.sent[1].mode, 'steer')
  t.end()
  assert.equal((await t.work.status(id)).state, 'working')
  t.ev('turn/start', { turn: 80 }); t.ev('user/message', { source: { kind: 'user', rpcId: t.sent[1].requestId } })
  t.solo({ id: 'solo', root: 'root' }); t.board.push({ id: 'root', title: '方案', members: [] })
  t.ev('turn/end', { turn: 80, reason: { kind: 'completed' } })
  await t.work.send({ text: '再加媒体', into: id })
  t.ev('turn/start', { turn: 81 }); t.ev('user/message', { source: { kind: 'user', rpcId: t.sent[2].requestId } }); t.say('我转告他们'); t.ev('turn/end', { turn: 81, reason: { kind: 'completed' } })
  assert.deepEqual([(await t.work.status(id)).state, (await t.work.status(id)).task], ['working', 'root'])
})

test('stopped while her chat moves on in the middle of it: the fresh part is stopped; new work waits for that', async () => {
  const t = setup(); let chat = 'chat', switching = '', land; const stops = []
  t.rt.chatOf = () => chat; t.rt.qiaoSwitching = id => id === switching
  t.rt.qiaoStopTask = async () => { throw Object.assign(new Error('over'), { code: 'bot/stale' }) }
  t.rt.qiaoStopSession = async (id) => { stops.push(id); await new Promise((r) => { land = r }) }
  const { id } = await t.work.send({ text: '改标题' })
  t.start(id); switching = 'chat'; t.end('aborted')
  assert.equal(await t.work.stop(id), true)
  const next = t.work.send({ text: '别的' })
  await new Promise(r => setTimeout(r, 120))
  assert.equal(t.sent.length, 1)
  chat = 'chat2'; t.ev('turn/start', { turn: 1 }, 'chat2'); switching = ''
  await new Promise(r => setTimeout(r, 80))
  assert.deepEqual([stops, t.sent.length], [['chat2'], 1])
  land(); t.ev('turn/end', { turn: 1, reason: { kind: 'aborted' } }, 'chat2')
  await next
  assert.deepEqual([t.sent.length, t.sent[1].sessionId, (await t.work.status(id)).state], [2, 'chat2', 'stopped'])
})

test('more words from the box while handed-on work asks: it goes on', async () => {
  const t = setup()
  const { id } = await t.work.send({ text: '写方案' })
  t.start(id); t.solo({ id: 'solo', root: 'root' }); t.board.push({ id: 'root', members: [] })
  t.rt.state.questions.chat = { id: 'q', question: '几页？', options: [] }; t.end()
  const { add } = await t.work.send({ text: '预算十万', into: id })
  t.ev('turn/start', { turn: 30 }); delete t.rt.state.questions.chat
  t.ev('user/message', { source: { kind: 'user', rpcId: add } }); t.ev('turn/end', { turn: 30, reason: { kind: 'completed' } })
  for (let i = 0; i < GONE_LOOKS + 1; i++) await t.work.status(id)
  assert.equal((await t.work.status(id)).state, 'working')
})

test('a turn held up on a background job: the next one goes on with it; none and nothing running, it is over', async () => {
  const t = setup(); let running = true
  t.rt.qiaoHasJobs = () => running
  const { id } = await t.work.send({ text: '导出' })
  t.start(id); t.end('blocked')
  for (let i = 0; i < GONE_LOOKS + 1; i++) await t.work.status(id)
  assert.equal((await t.work.status(id)).state, 'working')
  // The user writes something else in her chat first.
  t.ev('turn/start', { turn: 89 }); t.ev('user/message', { source: { kind: 'user', rpcId: 'theirs' } }); t.say('今天多云'); t.ev('turn/end', { turn: 89, reason: { kind: 'completed' } })
  assert.equal((await t.work.status(id)).state, 'working')
  t.ev('turn/start', { turn: 90 }); t.say('导出好了'); t.ev('turn/end', { turn: 90, reason: { kind: 'completed' } })
  assert.deepEqual([(await t.work.status(id)).state, (await t.work.status(id)).said], ['done', '导出好了'])
  const b = (await t.work.send({ text: '再导' })).id
  t.start(b); t.end('blocked'); running = false
  for (let i = 0; i < GONE_LOOKS; i++) await t.work.status(b)
  assert.equal((await t.work.status(b)).state, 'done')
})

test('stopping what is handed on leaves her chat to the other work', async () => {
  const t = setup(); const asked = []
  t.rt.qiaoStopTask = async (...a) => { asked.push(a[2]) }
  const a = (await t.work.send({ text: 'a' })).id
  t.start(a); t.solo({ id: 'solo', root: 'root' }); t.board.push({ id: 'root', members: [] }); t.end()
  const b = (await t.work.send({ text: 'b' })).id
  t.solo({ id: 'solo2' }); t.start(b)
  await t.work.stop(a)
  assert.deepEqual([asked, (await t.work.status(b)).state], [[{ keepChat: true }], 'working'])
})

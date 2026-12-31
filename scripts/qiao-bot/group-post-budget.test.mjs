// How often Bots may post into a group (qiao/group-post-budget.js, Bot spec §28): the
// rules ported from OpenMausBot's room-post-budget.test.ts, then the Qiao changes through
// post_to_group itself.
//
//   vendor/dsh/node --test scripts/qiao-bot/group-post-budget.test.mjs
import { PLUGIN } from './source.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'

const { decideGroupPost, emptyGroupPostBudget, BREAKER_COOLDOWN_MS } = await import(pathToFileURL(join(PLUGIN, 'qiao', 'group-post-budget.js')).href)
const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)

const T0 = 1_760_000_000_000
const post = (budget, botId, text, now, lastHumanAt) => decideGroupPost(budget, { botId, botName: botId, text, now, ...(lastHumanAt === undefined ? {} : { lastHumanAt }) })
const seed = (entries) => {
  let budget = emptyGroupPostBudget()
  for (const entry of entries) {
    const decision = post(budget, entry.botId, entry.text, entry.now, entry.lastHumanAt)
    if (!decision.allowed) throw new Error(`seed post was refused: ${decision.refusal}`)
    budget = decision.budget
  }
  return budget
}
// Three Bots, one post each, with the user speaking once in the middle so the ceiling lets the third through.
const RING_SPOKE_AT = T0 + 1_500
const ringSetUp = () => seed([
  { botId: 'a', text: 'one', now: T0 },
  { botId: 'b', text: 'two', now: T0 + 1_000 },
  { botId: 'c', text: 'three', now: T0 + 2_000, lastHumanAt: RING_SPOKE_AT },
])
// Ten posts inside a minute, each answered, so only the sender window is left to stop the eleventh.
const floodedByOneBot = () => seed(Array.from({ length: 10 }, (_, i) => ({ botId: 'a', text: `flood ${i}`, now: T0 + i * 100, lastHumanAt: T0 + i * 100 - 50 })))
const refusal = decision => (decision.allowed ? undefined : decision.refusal)

test('the first post into a quiet group goes out and is recorded', () => {
  const decision = post(emptyGroupPostBudget(), 'a', 'hello', T0)
  assert.equal(decision.allowed, true)
  assert.deepEqual(decision.budget.posts, [{ botId: 'a', text: 'hello', at: T0 }])
})

test('an identical repost inside the minute is refused, and goes out after it; another Bot may say the same words', () => {
  const budget = seed([{ botId: 'a', text: 'same', now: T0 }])
  const soon = post(budget, 'a', 'same', T0 + 59_999)
  assert.equal(refusal(soon), 'duplicate')
  assert.equal(soon.budget.posts.length, 1)
  assert.equal(post(budget, 'a', 'same', T0 + 60_001).allowed, true)
  assert.equal(post(budget, 'b', 'same', T0 + 10).allowed, true)
})

test('a third Bot closing the ring back onto the first trips the breaker, which cools after five minutes', () => {
  const closing = post(ringSetUp(), 'a', 'four', T0 + 3_000, RING_SPOKE_AT)
  assert.equal(refusal(closing), 'ring')
  assert.equal(closing.budget.trippedAt, T0 + 3_000)
  assert.equal(refusal(post(closing.budget, 'd', 'unrelated', T0 + 4_000, T0 + 3_900)), 'breaker')
  assert.equal(post(closing.budget, 'd', 'unrelated', T0 + 3_000 + BREAKER_COOLDOWN_MS + 1).allowed, true)
})

test('two Bots going back and forth is no ring; their third unanswered post goes to the user', () => {
  const budget = seed([{ botId: 'a', text: 'one', now: T0 }, { botId: 'b', text: 'two', now: T0 + 1_000 }])
  const third = post(budget, 'a', 'three', T0 + 2_000)
  assert.equal(refusal(third), 'escalate')
  assert.match(third.message, /ask the user/)
  assert.match(third.message, /anything the user writes in the group opens it again/)
  assert.equal(post(budget, 'a', 'three', T0 + 2_000, T0 + 1_500).allowed, true, 'answered')
  assert.equal(post(budget, 'c', 'three', T0 + 5 * 60_000 + 1_001).allowed, true, 'the window passed')
})

test('the user writing re-arms the ceiling', () => {
  const budget = seed([{ botId: 'a', text: 'one', now: T0 }, { botId: 'b', text: 'two', now: T0 + 1_000 }])
  const answered = post(budget, 'c', 'three', T0 + 2_000, T0 + 1_500)
  assert.equal(answered.allowed, true)
  const fourth = post(answered.budget, 'd', 'four', T0 + 2_500, T0 + 1_500)
  assert.equal(fourth.allowed, true)
  assert.equal(refusal(post(fourth.budget, 'e', 'five', T0 + 3_000, T0 + 1_500)), 'escalate')
})

test('one Bot gets ten posts a minute', () => {
  const flooded = floodedByOneBot()
  assert.equal(flooded.posts.length, 10)
  assert.equal(refusal(post(flooded, 'a', 'one too many', T0 + 1_100, T0 + 1_050)), 'sender-rate')
  assert.equal(post(flooded, 'a', 'one too many', T0 + 60_100, T0 + 60_050).allowed, true)
})

test('every refusal tells the model to stop rather than retry, and posts older than every window are forgotten', () => {
  const decisions = [
    post(seed([{ botId: 'a', text: 'same', now: T0 }]), 'a', 'same', T0 + 1),
    post(seed([{ botId: 'a', text: 'one', now: T0 }, { botId: 'b', text: 'two', now: T0 + 1 }]), 'c', 'three', T0 + 2),
    post(ringSetUp(), 'a', 'four', T0 + 3_000, RING_SPOKE_AT),
    post(floodedByOneBot(), 'a', 'one too many', T0 + 1_100, T0 + 1_050),
  ]
  const ring = decisions[2]
  decisions.push(post(ring.budget, 'd', 'unrelated', T0 + 4_000, RING_SPOKE_AT))
  assert.deepEqual(decisions.map(refusal).sort(), ['breaker', 'duplicate', 'escalate', 'ring', 'sender-rate'])
  for (const decision of decisions) assert.match(decision.message, /do not (retry|post|call)/i, decision.refusal)
  const old = post(seed([{ botId: 'a', text: 'ancient', now: T0 }]), 'a', 'fresh', T0 + 5 * 60_000 + 1)
  assert.deepEqual(old.budget.posts.map(entry => entry.text), ['fresh'])
})

test('Qiao: a post a member answered counts as answered, and a post behind the user only meets the duplicate and rate rules', () => {
  const answered = post => post.botId === 'a'
  let budget = emptyGroupPostBudget()
  for (const [botId, text, now] of [['a', 'one', T0], ['a', 'two', T0 + 1], ['b', 'three', T0 + 2]]) {
    const decision = decideGroupPost(budget, { botId, botName: botId, text, now, answered })
    assert.equal(decision.allowed, true, text)
    budget = decision.budget
  }
  assert.equal(refusal(decideGroupPost(budget, { botId: 'c', botName: 'c', text: 'four', now: T0 + 3, answered: () => false })), 'escalate')
  const user = decideGroupPost(budget, { botId: 'c', botName: 'c', text: 'four', now: T0 + 3, answered: () => false, user: true })
  assert.equal(user.allowed, true)
  assert.equal(user.budget.posts.at(-1).user, true)
  assert.equal(refusal(decideGroupPost(user.budget, { botId: 'c', botName: 'c', text: 'four', now: T0 + 4, user: true })), 'duplicate')
  // The user's line after the trip closes the breaker at once.
  const tripped = post(ringSetUp(), 'a', 'four', T0 + 3_000, RING_SPOKE_AT).budget
  assert.equal(refusal(decideGroupPost(tripped, { botId: 'd', botName: 'd', text: 'x', now: T0 + 4_000, lastHumanAt: T0 + 3_900, userSince: () => false })), 'breaker')
  assert.equal(decideGroupPost(tripped, { botId: 'd', botName: 'd', text: 'x', now: T0 + 4_000, lastHumanAt: T0 + 3_900, userSince: () => true }).allowed, true)
})

// post_to_group on the plugin, with no model: a group of three members the Main Bot is not in.
async function team() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-group-budget-'))
  const ctx = fakeContext()
  const workspaces = new Map()
  let sessions = 0
  Object.assign(ctx, {
    llm: { listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }], listModels: async () => [{ id: 'deepseek-v4-flash' }], resolveModelInfo: async () => ({}) },
    workspaceRegistry: {
      get: id => workspaces.get(id),
      resolveByPath: async () => undefined,
      create: async (path) => { const workspace = { id: `w${workspaces.size + 1}`, path }; workspaces.set(workspace.id, workspace); return workspace },
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: `s${++sessions}` }),
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: () => {}, steer: () => {} } }),
      selectModel: async () => {},
      prompt: async () => ({ accepted: true }),
      page: async () => ({ events: [] }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => { route = options; return register(options) }
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false })
  const call = async (endpoint, payload) => (await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))).json()
  const emit = async (sessionId, event) => { for (const listener of ctx.listeners.get('session/event') ?? []) await listener({ id: sessionId }, event) }
  const chief = (await call('state', {})).value.mainBotId
  const [writer, editor, checker] = [(await call('create-bot', { name: 'Writer' })).value, (await call('create-bot', { name: 'Editor' })).value, (await call('create-bot', { name: 'Checker' })).value]
  const made = (await call('create-room', { name: 'R1', members: [writer.id, editor.id, checker.id] })).value
  const room = rt.state.rooms[made.id]
  // A turn of a Bot's own chat; `byUser` when the user opened it.
  const turn = (botId, byUser = false) => {
    const id = rt.chatOf(botId)
    rt.live.set(id, { turn: 7, texts: [], shown: 0, ...(byUser ? {} : { info: { kind: 'bot', role: 'report', exchangeId: randomUUID() } }) })
    return { agent: { id, session: { id } }, callId: randomUUID() }
  }
  const tool = ctx.registeredTools.get('post_to_group')
  const postAs = (botId, message, byUser) => tool.execute({ group: 'R1', message }, turn(botId, byUser))
  const say = (who, botId, text) => { room.log ??= []; room.seq = (room.seq ?? room.log.length) + 1; room.log.push({ seq: room.seq, who, ...(botId ? { botId } : {}), text }) }
  const stop = async () => { await ctx.dispose(); rmSync(home, { recursive: true, force: true, maxRetries: 5 }) }
  return { rt, emit, chief, writer, editor, checker, room, postAs, say, stop }
}

test('post_to_group: a repeat is not posted, and two posts nobody answers stop the third until someone does', async (t) => {
  const h = await team()
  t.after(h.stop)
  assert.match(await h.postAs(h.writer.id, '大纲放在群文件里了'), /^Posted in "R1"/)
  assert.match(await h.postAs(h.writer.id, '大纲放在群文件里了'), /^Not posted\. You posted nearly the same in "R1"/)
  assert.match(await h.postAs(h.editor.id, '我看完了'), /^Posted in "R1"/)
  const third = await h.postAs(h.checker.id, '我也看完了')
  assert.match(third, /^Not posted\. "R1" already has 2 Bot posts from the last few minutes that nobody has answered yet/)
  // A member speaking in the group answers the posts before it.
  h.say('Checker', h.checker.id, '有两处要改')
  assert.match(await h.postAs(h.checker.id, '我也看完了'), /^Posted in "R1"/)
})

test('post_to_group: the Main Bot\'s post behind the user goes out where a Bot\'s own would stop, and the user writing in its chat answers', async (t) => {
  const h = await team()
  t.after(h.stop)
  assert.match(await h.postAs(h.chief, '@Writer 先写大纲'), /^Posted in "R1"/)
  assert.match(await h.postAs(h.chief, '@Editor 等大纲好了再改'), /^Posted in "R1"/)
  assert.match(await h.postAs(h.chief, '@Checker 最后核对'), /^Not posted\. "R1" already has 2 Bot posts/)
  assert.match(await h.postAs(h.chief, '@Checker 最后核对', true), /^Posted in "R1"/, 'the user is behind this one')
  // The user wrote in the Main Bot's chat after the earlier posts: those count as answered.
  await new Promise(resolve => setTimeout(resolve, 5))
  await h.emit(h.rt.chatOf(h.chief), { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '好' }] } })
  assert.match(await h.postAs(h.chief, '@Writer 大纲加一节'), /^Posted in "R1"/)
})

test('post_to_group: three Bots passing posts round close the group until the user writes there', async (t) => {
  const h = await team()
  t.after(h.stop)
  const { writer, editor, checker } = h
  assert.match(await h.postAs(writer.id, '一'), /^Posted/)
  h.say('Editor', editor.id, '收到')
  assert.match(await h.postAs(editor.id, '二'), /^Posted/)
  h.say('Checker', checker.id, '收到')
  assert.match(await h.postAs(checker.id, '三'), /^Posted/)
  h.say('Writer', writer.id, '收到')
  assert.match(await h.postAs(writer.id, '四'), /^Not posted\. Posting into "R1" is now closed: Writer would close a loop/)
  assert.match(await h.postAs(editor.id, '五'), /^Not posted\. Posting into "R1" is closed for now/)
  h.say('User', undefined, '先停一下，我来定')
  assert.match(await h.postAs(editor.id, '五'), /^Posted/)
})

test('post_to_group: a post naming a member Bot says it hands out work, one naming only a colleague does not, so 极简 shows it (rule packs §19.1-1)', async (t) => {
  const h = await team()
  t.after(h.stop)
  const posts = []
  const real = h.rt.postToRoom
  h.rt.postToRoom = (room, sender, text, extra = {}, files) => { posts.push({ text, extra, aud: h.rt.qiaoGroupAudience(room, sender, text, extra).aud }); return real(room, sender, text, extra, files) }
  assert.match(await h.postAs(h.chief, '@沈启明 东安东华纺织已经并网', true), /^Posted in "R1"/)
  assert.match(await h.postAs(h.chief, '@Writer 先写大纲', true), /^Posted in "R1"/)
  assert.deepEqual(posts.map(post => [post.extra.dispatch, post.extra.handsOut, post.aud]), [[true, undefined, 'user'], [true, true, 'bots']])
})

test('§20.2-13 a Bot\'s post repeating its own of the last 10 minutes (the same words, or held whole), to the same people, goes back once', async (t) => {
  const { postParts, selfRepeat } = await import(pathToFileURL(join(PLUGIN, 'qiao', 'group-post-budget.js')).href)
  const h = await team()
  t.after(h.stop)
  const first = '@Writer 还等您五件事：报价表、图册、成本台账、合同、发票，今天下班前给我'
  const again = '@Writer  还等您五件事 —— 报价表/图册/成本台账/合同/发票, 今天下班前给我!! 🙏'
  assert.match(await h.postAs(h.chief, first, true), /^Posted in "R1"/)
  assert.match(await h.postAs(h.chief, again, true), /^Not posted\. You posted nearly the same in "R1" 1 min ago, to the same people .*If this is new progress, make the difference clear and post again/)
  assert.match(await h.postAs(h.chief, again, true), /^Posted in "R1"/, 'sent back once only')
  // Other people, or other words: goes out.
  assert.match(await h.postAs(h.chief, '@Editor 还等您五件事：报价表、图册、成本台账、合同、发票，今天下班前给我', true), /^Posted in "R1"/)
  assert.match(await h.postAs(h.chief, '@Writer 报价表收到了，图册明天再说', true), /^Posted in "R1"/)
  // Pure.
  const everyone = [{ id: 'w', name: 'Writer' }, { name: '沈启明', person: { account: 'a1', name: '沈启明' } }]
  assert.deepEqual(postParts('@沈启明 @Writer 看下！', everyone), { targets: 'b:w|p:a1', body: '看下', nums: '' })
  const t0 = 1_000_000
  const one = text => [{ at: t0, ...postParts(text, everyone) }]
  const later = text => selfRepeat(one('@Writer 第3号柜体已装好，请验收'), postParts(text, everyone), t0 + 60_000)
  assert.ok(later('@Writer 第３号柜体已装好 请验收'), 'full width and punctuation are one')
  assert.ok(later('@Writer 第3号柜体已装好，请验收！！谢谢'), 'the earlier one held whole, a few words added')
  assert.equal(later('@Writer 第3号柜体已装好，请验收，另外4号柜的线缆明天到'), undefined, 'a new post that starts the same way')
  assert.equal(later('@Writer 第4号柜体已装好，请验收'), undefined)
  assert.equal(later('@Writer 第3号柜体已装好了，请验收'), undefined, 'any other change goes out')
  assert.equal(selfRepeat(one('@Writer A站并网资料齐了'), postParts('@Writer B站并网资料齐了', everyone), t0 + 60_000), undefined)
  assert.equal(selfRepeat(one('@Writer 甲电站报价 18.6 万'), postParts('@Writer 乙电站报价 18.6 万', everyone), t0 + 60_000), undefined)
  // Numbers told apart even where postNorm drops the dots and dashes (review 2026-12-12).
  for (const [a, b] of [['报价18.6万', '报价1.86万'], ['进度 1.5%', '进度 15%'], ['CQ-201 已发货', 'CQ2-01 已发货'], ['12-5 发货', '1-25 发货'], ['3号站已完成调试', '13号站已完成调试']]) {
    assert.equal(selfRepeat(one(`@Writer ${a}`), postParts(`@Writer ${b}`, everyone), t0 + 60_000), undefined, `${a} / ${b}`)
  }
  assert.ok(selfRepeat(one('@Writer 还等您五件事：1. 盖章'), postParts('@Writer 还等您五件事 1.盖章！', everyone), t0 + 60_000), 'the same numbers, only punctuation apart')
  const at = 1_000_000
  assert.ok(selfRepeat([{ at, ...postParts(first, everyone) }], postParts(again, everyone), at + 9 * 60_000))
  assert.equal(selfRepeat([{ at, ...postParts(first, everyone) }], postParts(again, everyone), at + 11 * 60_000), undefined, 'past 10 minutes')
})

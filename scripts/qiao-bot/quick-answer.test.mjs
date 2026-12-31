// A quick answer stays quick (qiao-bot qiao/quick-answer.js, preview 12-16).
//
//   node --test scripts/qiao-bot/quick-answer.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install, quickWords, QUICK_TOOLS, QUICK_REFUSAL } from '../../internal/app/plugins/qiao-bot/qiao/quick-answer.js'

test('quickWords: a short answer or a view, unless the words ask to look something up or change something', () => {
  for (const text of [
    '让苏木用三五句话说说：群里的定时任务老是失败时，怎么提醒用户最合适。直接回我，不用写文件。',
    '让苏木列 3 条 Qiao 新手引导可以改进的地方，列好后让陆离挑出最该先做的一条并说明理由。都直接回我，不用写文件。',
    '你觉得这个标题怎么样？',
    'What is your take on the new pricing, briefly?',
    '不用查资料，直接说说你的看法',
  ]) assert.equal(quickWords(text), true, text)
  for (const text of [
    '让小满查一下登录页为什么报错，直接回我',
    '帮我准备下周 Qiao 迭代小组的周会',
    '按我的意见改一下方案，改完直接告诉我',
    '统计一下上周的反馈，简单说说',
    '写一份周报',
    // Review 12-16: these ask to look, and a 不要 / 别 does not let off a lookup later in the sentence.
    '直接回我：上周的报表数据对不对',
    '帮我分析下这份 Excel 的销售数据，简单说说结论',
    '你觉得网站首页加载慢是什么原因',
    '别忘了查一下日志，直接回我',
    '不要瞎猜，先查清楚再直接告诉我',
    '帮我看看这份合同有什么问题，直接告诉我',
    '',
  ]) assert.equal(quickWords(text), false, text)
})

test('install: in a piece of a quick request, tool calls past the budget are refused; other turns run as usual', async () => {
  let hook
  const live = new Map([['m1', { turn: 3, info: { role: 'request', exchangeId: 'w1' } }], ['m2', { turn: 1, info: { role: 'request', exchangeId: 'w2' } }]])
  const rt = {
    ctx: { on: (name, fn) => { if (name === 'tools/pre-execute') hook = fn } },
    live,
    qiaoTopOf: id => ({ w1: 'root:a', w2: 'root:b' })[id],
    state: { works: {
      'root:a': { root: true, ask: 'x', asks: [{ who: 'user', text: '让苏木列 3 条新手引导可以改进的地方，直接回我，不用写文件。' }] },
      'root:b': { root: true, ask: '让苏木查一下新手引导的代码，列 3 条问题' },
      w1: { parent: 'root:a' }, w2: { parent: 'root:b' },
    } },
  }
  install(rt)
  assert.match(rt.qiaoQuickWords('m1'), /直接回我/)
  assert.equal(rt.qiaoQuickWords('m2'), undefined)
  const call = (id, name = 'grep') => hook({ name, arguments: {}, agent: { id } }, async () => 'ran')
  // Answering back or handing on is not looking: not counted.
  for (let i = 0; i < 10; i++) assert.equal(await call('m1', 'message_bot'), 'ran')
  // The desktop tool's inner cua calls are one desktop call, not more looking.
  for (let i = 0; i < 10; i++) assert.equal(await hook({ name: 'cua', callId: `desktop-${i}`, arguments: {}, agent: { id: 'm1' } }, async () => 'ran'), 'ran')
  for (let i = 0; i < QUICK_TOOLS - 1; i++) assert.equal(await call('m1'), 'ran')
  assert.equal(await call('m1', 'cua'), 'ran', 'a one-step cua the model calls itself counts')
  assert.deepEqual(await call('m1'), { kind: 'deny', reason: QUICK_REFUSAL })
  // A new turn starts the count again.
  live.get('m1').turn = 4
  assert.equal(await call('m1'), 'ran')
  for (let i = 0; i < QUICK_TOOLS + 3; i++) assert.equal(await call('m2'), 'ran')
  assert.equal(await call('lead'), 'ran')
})

test('install: the user\'s latest words decide: a request that went on with "那就按这个改代码" is no quick answer; no turn known, no throw', async () => {
  let hook
  const live = new Map([['m1', { info: { role: 'request', exchangeId: 'w1' } }]])
  const rt = {
    ctx: { on: (name, fn) => { if (name === 'tools/pre-execute') hook = fn } },
    live,
    qiaoTopOf: () => 'root:a',
    state: { works: { 'root:a': { root: true, asks: [{ who: 'user', text: '你觉得这个方案怎么样，直接回我' }] }, w1: { parent: 'root:a' } } },
  }
  install(rt)
  // No turn number: counted afresh each call, never throws.
  for (let i = 0; i < 8; i++) assert.equal(await hook({ name: 'read', arguments: {}, agent: { id: 'm1' } }, async () => 'ran'), 'ran')
  assert.match(rt.qiaoQuickWords('m1'), /你觉得/)
  rt.state.works['root:a'].asks.push({ who: 'user', text: '好，那就按这个改代码，改完跑一下测试' })
  assert.equal(rt.qiaoQuickWords('m1'), undefined)
})

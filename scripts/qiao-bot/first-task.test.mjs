// A Bot the Main Bot creates, through the plugin (internal/app/plugins/qiao-bot: with a task it
// starts on it and answers the Main Bot, without one it introduces itself and asks
// nothing (qiao/first-task-edits.mjs). A Bot the user creates still greets.
//
//   vendor/dsh/node --test scripts/qiao-bot/first-task.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: { m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '助理', model: 'deepseek/v4', instructions: '', createdAt: 1 } },
  rooms: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

// Enough of dsh for the roster to make Sessions; what each Session is sent is kept.
function start({ models = ['v4'] } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-first-task-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const ctx = fakeContext()
  const workspaces = new Map()
  const sent = []
  let sessions = 0
  Object.assign(ctx, {
    llm: {
      listProviders: () => (models.length > 0 ? [{ id: 'deepseek', name: 'DeepSeek' }] : []),
      listModels: async () => models.map(id => ({ id })),
      resolveModelInfo: async () => ({}),
    },
    workspaceRegistry: {
      get: id => workspaces.get(id),
      resolveByPath: async path => [...workspaces.values()].find(workspace => workspace.path === path),
      create: async (path) => {
        const workspace = { id: `w${workspaces.size + 1}`, path }
        workspaces.set(workspace.id, workspace)
        return workspace
      },
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: `s${++sessions}` }),
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: message => sent.push({ sessionId, message }) } }),
      selectModel: async () => {},
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    route = options
    return register(options)
  }
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  const call = async (endpoint, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  // The user names the Bot here, so Qiao keeps the name (qiao/naming.js picks one otherwise).
  const createBot = (args) => {
    rt.qiaoUserSaid = () => `建一个助手叫${args.name ?? ''}`
    return ctx.registeredTools.get('create_bot').execute({ role: '研究', instructions: 'Research.', ...args }, { agent: { id: 'm1' } })
  }
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { rt, ctx, call, createBot, sent, stop }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 20))
async function until(check, what) {
  for (let tries = 0; tries < 100; tries += 1) {
    if (check()) return
    await settle()
  }
  assert.fail(`${what} did not happen within 2 s`)
}
const botNamed = (rt, name) => Object.values(rt.state.bots).find(bot => bot.name === name)
const sentTo = (sent, id) => sent.filter(entry => entry.sessionId === id).map(entry => entry.message)
const textOf = message => message.content.map(part => part.text ?? '').join('')

test('a Bot the Main Bot creates with a task starts on it, answers the Main Bot, and does not greet', async (t) => {
  const { rt, call, createBot, sent, stop } = start()
  t.after(stop)
  await call('state', {})
  const result = await createBot({ name: '阿岚', task: '把 10 月的销售数据整理成一张表，周五前交给我。' })
  assert.equal(result, 'Created 阿岚. It starts on the task now, without greeting the user. Its reply will arrive later as a new message to you; do not wait for it, and do not send the task again.')
  const bot = botNamed(rt, '阿岚')
  // The work is open before create_bot returns, so the Main Bot waits for the answer.
  const open = Object.values(rt.state.works ?? {}).filter(work => work.to === bot.id)
  assert.equal(open.length, 1)
  assert.equal(open[0].from, 'm1')
  await until(() => sentTo(sent, bot.id).length > 0, 'the first task')
  await settle()
  const messages = sentTo(sent, bot.id)
  assert.equal(messages.length, 1)
  assert.equal(messages[0].source.role, 'request')
  assert.equal(messages[0].source.exchangeId, Object.keys(rt.state.works).find(id => rt.state.works[id].to === bot.id))
  assert.match(textOf(messages[0]), /把 10 月的销售数据整理成一张表，周五前交给我。/)
  assert.ok(messages.every(message => message.source.role !== 'kickoff'))
})

test('a Bot the Main Bot creates without a task stays quiet until it is handed work', async (t) => {
  const { rt, call, createBot, sent, stop } = start()
  t.after(stop)
  await call('state', {})
  const result = await createBot({ name: '小研', brief: '用户想长期跟踪竞品' })
  assert.equal(result, 'Created 小研. It stays quiet until you hand it work, with message_bot or in a group.')
  const bot = botNamed(rt, '小研')
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.deepEqual(sentTo(sent, bot.id), [], 'no introduction, so no unread count on the new Bot')
  assert.equal(bot.kickoff, undefined)
  assert.equal(Object.values(rt.state.works ?? {}).filter(work => work.to === bot.id).length, 0)
})

test('lab bk-l15 12-16: what a hand-off says with no task makes no Bot and says where the work goes', async (t) => {
  const { rt, call, createBot, sent, stop } = start()
  t.after(stop)
  await call('state', {})
  const result = await createBot({ name: '照野', goal: '把 PO-2611721 交期回复的草稿放进「草稿」文件夹', done_when: '两份草稿' })
  assert.match(result, /^Not created: goal and done_when go with work handed over, and task is empty/)
  assert.match(result, /with the work itself in task/)
  assert.equal(botNamed(rt, '照野'), undefined)
  const made = await createBot({ name: '照野', goal: '交期回复草稿', task: '读「收件箱/来信-交期.md」和「订单/交期选项.md」，写两份回复草稿放进「草稿」。' })
  assert.match(made, /^Created 照野\. It starts on the task now/)
})

test('a Bot the user creates still greets and asks what to focus on', async (t) => {
  const { call, sent, stop } = start()
  t.after(stop)
  await call('state', {})
  const bot = (await call('create-bot', { name: 'Writer', model: 'deepseek/v4' })).value
  await until(() => sentTo(sent, bot.id).length > 0, 'the kickoff')
  assert.match(textOf(sentTo(sent, bot.id)[0]), /ask in one short question what you should focus on/)
})

test('the Main Bot hands work over with task; the old rules are said where they apply or done by the host', () => {
  const bundle = pluginSource()
  assert.match(bundle, /With task it starts on that work at once and its reply comes back to you/)
  assert.match(bundle, /When the work needs a group, create the Bots without task and start it in the group\./)
  // Bot spec §21: these rules left the system prompt (qiao/prompt.test.mjs checks the new one).
  assert.doesNotMatch(bundle, /deserves its own ongoing specialist/)
  assert.doesNotMatch(bundle, /- Report to the user once per piece of work, when it is done/)
  assert.doesNotMatch(bundle, /When the team works in a group chat, call stop_group on that group/)
  assert.doesNotMatch(bundle, /- Once a Bot works on a file, do not edit that file yourself/)
  assert.doesNotMatch(bundle, /write nothing for the user, and send what matters to the one the work is for/)
})

test('with no model to run on, the task waits in the held first turn and no work is opened', async (t) => {
  const { rt, call, createBot, sent, stop } = start({ models: [] })
  t.after(stop)
  await call('state', {})
  const result = await createBot({ name: '阿岚', task: '整理销售数据' })
  assert.equal(result, 'Created 阿岚. Its first turn waits until the user picks its model; the task goes with it, and the user reads the answer in 阿岚\'s chat.')
  const bot = botNamed(rt, '阿岚')
  assert.match(bot.kickoff.text, /小巧 just created you for the user and gave you this first task:\n\n整理销售数据\n\nStart on it now, without greeting the user or asking where to start\./)
  // The held turn is the task, not a greeting (qiao/tool-scope.js would hold its tools).
  assert.equal(bot.kickoff.greeting, undefined)
  assert.equal(Object.values(rt.state.works ?? {}).filter(work => work.to === bot.id).length, 0)
  await settle()
  assert.equal(sentTo(sent, bot.id).length, 0)
})

// Templates (qiao/template-edits.mjs): a Bot the user makes from a template asks for
// its blanks in one go and sets up its schedule; with the blanks filled it says what
// it will do.
test('a Bot the user makes from a template asks for its blanks, then sets up its time', async (t) => {
  const { call, sent, stop } = start()
  t.after(stop)
  await call('state', {})
  const instructions = '职责：替我盯着【行业 / 竞品】的动态。\n什么时候做：每个工作日早上 9 点。\n交付：最多 8 条的简报。'
  const bot = (await call('create-bot', { name: '小盯', role: '资讯', instructions, model: 'deepseek/v4' })).value
  await until(() => sentTo(sent, bot.id).length > 0, 'the kickoff')
  const text = textOf(sentTo(sent, bot.id)[0])
  assert.match(text, /from a template\. Your instructions still have blanks marked 【…】/)
  assert.match(text, /ask for everything the blanks need in one go/)
  assert.match(text, /call update_bot to write the answers into your instructions/)
  assert.match(text, /set that up with schedule_create after that/)
  assert.doesNotMatch(text, /what you should focus on/)
})

test('a Bot the user makes with filled-in instructions says what it will do instead of asking', async (t) => {
  const { call, sent, stop } = start()
  t.after(stop)
  await call('state', {})
  const bot = (await call('create-bot', { name: '小周', role: '周报', instructions: '职责：每周五下午 4 点把我的笔记整理成周报。', model: 'deepseek/v4' })).value
  await until(() => sentTo(sent, bot.id).length > 0, 'the kickoff')
  const text = textOf(sentTo(sent, bot.id)[0])
  assert.match(text, /created you with the instructions above\. Greet the user in one short message that says what you will do/)
  assert.match(text, /set that up with schedule_create and tell the user in one line when it first runs; otherwise ask/)
})

// Grok Bot's one rule (qiao/reversible-edits.mjs).
test('every Bot is told what waits for the user; a new Bot\'s instructions come in parts', () => {
  const bundle = pluginSource()
  assert.match(bundle, /What can be undone you finish on your own\. What others will see, what moves money and what cannot be taken back waits for the user's OK/)
  assert.match(bundle, /Qiao's DingTalk and Feishu tools ask by themselves; elsewhere ask with ask_user first\./)
  assert.match(bundle, /When the user says no, stop; never do it another way\./)
  assert.match(bundle, /Usually leave it out and give duty, when, steps, deliver and rules: Qiao writes them as labeled parts/)
})

test('an approval keeps the text written for people and the call\'s argv', async (t) => {
  const { rt, ctx, call, stop } = start()
  t.after(stop)
  await call('state', {})
  const bot = (await call('create-bot', { name: '小飞', role: '飞书', model: 'deepseek/v4' })).value
  const chat = rt.chatOf(bot.id)
  rt.live.set(chat, { calls: new Map([['c1', { args: JSON.stringify({ args: ['im', '+messages-send', '--text', '周报'] }) }]]) })
  const request = {
    agent: { session: { id: chat } },
    toolName: 'feishu_cli',
    callId: 'c1',
    reason: 'run as the user on Feishu: lark-cli im +messages-send --text 周报',
    displayReason: { zh: '以你的身份在飞书执行（会真实生效）：lark-cli im +messages-send --text 周报', en: 'Run as you on Feishu (takes real effect): lark-cli im +messages-send --text 周报' },
  }
  for (const listener of ctx.listeners.get('approval/request')) void listener(request, () => 'next')
  await settle()
  const [entry] = rt.approvalsView()
  assert.equal(entry.display.zh, request.displayReason.zh)
  assert.equal(entry.display.en, request.displayReason.en)
  assert.deepEqual(entry.detail.argv, ['im', '+messages-send', '--text', '周报'])
  assert.deepEqual(entry.always, { tool: 'feishu_cli', command: 'lark-cli im +messages-send' })
})

// 小巧的工作方式 (Bot spec §36, qiao/lead.js): 只派活 refuses the Main Bot's own work tools
// when called, and gives work no Bot fits to the team's fixed helper (杂事), at most two.
//
//   vendor/dsh/node --test scripts/qiao-bot/lead.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { LEAD_LOOK, LEAD_REFUSAL, STRICT_ALLOWED, STRICT_REFUSAL, leadOf, moveTeamLead } from '../../internal/app/plugins/qiao-bot/qiao/lead.js'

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
// 也能干活 set on purpose (bot.lead 'auto'): no level at all is 少干活 since 2026-11-27.
const AUTO_TEAM = { ...TEAM, bots: { m1: { ...TEAM.bots.m1, lead: 'auto' } } }

// Enough of dsh for the roster to make Sessions; what each Session is sent is kept.
function start({ models = ['v4'], team = TEAM } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-lead-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(team))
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
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: message => sent.push({ sessionId, message }), steer: message => sent.push({ sessionId, message }) } }),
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

test('也能干活, set on purpose, creates the Bot as asked', async (t) => {
  const { rt, call, createBot, stop } = start({ team: AUTO_TEAM })
  t.after(stop)
  await call('state', {})
})

test('no level set anywhere is 少干活 (2026-11-27): the refusal, the turn note, and the view say so', async (t) => {
  const { rt, ctx, call, createBot, stop } = start()
  t.after(stop)
  const view = (await call('state', {})).value
  rt.isBotSession = () => true
  assert.equal(rt.state.bots.m1.lead, undefined, 'nothing is written')
  assert.equal(rt.state.prefs?.lead, undefined)
  assert.equal(rt.qiaoLeadOf('m1'), 'dispatch')
  // What the settings page and the phone read: the level it holds, not 也能干活.
  assert.equal(view.bots.find(bot => bot.id === 'm1').lead, 'dispatch')
  assert.equal(view.prefs.lead, 'dispatch', 'the row a phone from before shows')
  const guard = guardOf(ctx, rt)
  assert.equal(guard({ name: 'bash', agent: { id: 'm1' } }), LEAD_REFUSAL + LEAD_LOOK)
  assert.equal(guard({ name: 'read', agent: { id: 'm1' } }), undefined)
  assert.match(rt.qiaoTurnNote('m1', [{ source: { kind: 'user' }, content: [{ type: 'text', text: '做个表' }] }], 1) ?? '', /dispatch only/)
  // The user picks 也能干活: theirs from then on, saved as such.
  assert.equal((await call('update-bot', { id: 'm1', lead: 'auto' })).ok, true)
  assert.equal(rt.state.bots.m1.lead, 'auto')
  assert.equal(rt.qiaoLeadOf('m1'), '')
  assert.equal((await call('state', {})).value.bots.find(bot => bot.id === 'm1').lead, 'auto')
  assert.equal(guard({ name: 'bash', agent: { id: 'm1' } }), undefined)
})

test('只派活 refuses the Main Bot\'s own work tools when called, not other Bots\' and not reading', async (t) => {
  const { rt, ctx, call, stop } = start({ team: AUTO_TEAM })
  t.after(stop)
  await call('state', {})
  const refused = exec => ctx.guards.map(guard => guard(exec)).find(Boolean)
  rt.isBotSession = () => true
  assert.equal(refused({ name: 'bash', agent: { id: 'm1' } }), undefined, 'off under 也能干活')
  await call('set-prefs', { lead: 'dispatch' })
  assert.equal(refused({ name: 'bash', agent: { id: 'm1' } }), LEAD_REFUSAL + LEAD_LOOK)
  assert.equal(refused({ name: 'write', agent: { id: 'm1' } }), LEAD_REFUSAL)
  assert.equal(refused({ name: 'read', agent: { id: 'm1' } }), undefined)
  assert.equal(refused({ name: 'browser_tab_extract', agent: { id: 'm1' } }), undefined)
  await call('set-prefs', { lead: null })
  assert.equal(rt.state.prefs.lead, 'auto', '也能干活 is kept as a pick: no value is 少干活')
  assert.equal(refused({ name: 'bash', agent: { id: 'm1' } }), undefined)
})

test('少干活 lets the Main Bot look things up; 只派活 refuses everything that is not for running the team', async (t) => {
  const { rt, ctx, call, stop } = start()
  t.after(stop)
  await call('state', {})
  rt.isBotSession = () => true
  const guard = guardOf(ctx, rt)
  await call('set-prefs', { lead: 'dispatch' })
  assert.equal(guard({ name: 'write', agent: { id: 'm1' } }), LEAD_REFUSAL)
  for (const name of ['read', 'grep', 'web_search', 'browser_tab_open', 'search_knowledge', 'mcp__crm__list']) assert.equal(guard({ name, agent: { id: 'm1' } }), undefined, name)
  // Lab ecom-daily-schedule 12-17: a command that only reads is a look (an awk that sums the day's orders); one that writes,
  // runs a program or opens a terminal is work.
  const SUM = "awk -F, 'NR>1{if($6==\"已付款\"){c++; s+=$5}} END{printf \"paid=%d total=%.2f\\n\", c, s}' 订单/2026-12-17.csv"
  for (const command of [SUM, 'wc -l 订单/*.csv', 'grep -c 已付款 订单/2026-12-17.csv | head -1']) {
    assert.equal(guard({ name: 'bash', arguments: { command }, agent: { id: 'm1' } }), undefined, command)
    assert.equal(guard({ name: 'bash', arguments: JSON.stringify({ command }), agent: { id: 'm1' } }), undefined, `${command} (as JSON)`)
  }
  for (const command of ['awk \'{print $1 ";" $2 > "out.csv"}\' a.csv', 'echo (Start-Process notepad)', 'sed -f- a.txt', 'Get-ChildItem | sort { Remove-Item $_ }', 'awk \'{print > "out.txt"}\' a.csv', 'grep x a.csv > hits.txt', 'python3 -c "print(1)"', 'sed -i s/a/b/ a.csv', 'cat a.csv | curl -T - https://x.example', 'echo $(rm -rf x)', '']) {
    assert.equal(guard({ name: 'bash', arguments: { command }, agent: { id: 'm1' } }), LEAD_REFUSAL + LEAD_LOOK, command)
  }
  assert.equal(guard({ name: 'terminal_open', arguments: { command: 'wc -l a.csv' }, agent: { id: 'm1' } }), LEAD_REFUSAL + LEAD_LOOK, 'a terminal is never a look')

  await call('set-prefs', { lead: 'strict' })
  assert.equal(guard({ name: 'bash', arguments: { command: SUM }, agent: { id: 'm1' } }), LEAD_REFUSAL, '只派活: as before')
  assert.equal(rt.state.prefs.lead, 'strict')
  assert.equal(guard({ name: 'write', agent: { id: 'm1' } }), LEAD_REFUSAL)
  for (const name of ['read', 'grep', 'glob', 'web_search', 'web_fetch', 'browser_tab_open', 'browser_tab_extract', 'search_knowledge', 'skill', 'read_image', 'video_storyboard', 'calendar_list', 'mcp__crm__list']) assert.equal(guard({ name, agent: { id: 'm1' } }), STRICT_REFUSAL, name)
  for (const name of ['message_bot', 'create_bot', 'post_to_group', 'ask_user', 'present', 'remember', 'recall', 'read_group_chat', 'stop', 'schedule_create', 'todo_write', 'load_tools', 'list_bots']) assert.equal(guard({ name, agent: { id: 'm1' } }), undefined, name)
  assert.equal(STRICT_ALLOWED.has('read_browser'), false)
  // Other Bots work as ever.
  const writer = (await call('create-bot', { name: 'Writer', role: '写作' })).value
  assert.equal(guard({ name: 'read', agent: { id: rt.chatOf(writer.id) } }), undefined)
  // The turn note says it, every turn the user reads.
  assert.match(rt.qiaoTurnNote('m1', [{ source: { kind: 'user' }, content: [{ type: 'text', text: '查一下竞品' }] }], 1), /hand out all work/)
  assert.equal((await call('set-prefs', { lead: 'never' })).value, undefined)
  assert.equal(rt.state.prefs.lead, 'strict')
  await call('set-prefs', { lead: 'auto' })
  assert.equal(rt.state.prefs.lead, 'auto')
  assert.equal(guard({ name: 'read', agent: { id: 'm1' } }), undefined)
})

// A user message in 小巧's own chat, as dsh logs it.
const userSays = (ctx, sessionId, text) => {
  for (const listener of ctx.listeners.get('session/event') ?? []) {
    if (listener.length >= 2) listener({ id: sessionId }, { type: 'user/message', time: Date.now(), data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
  }
}
const guardOf = (ctx, rt) => exec => rt.qiaoLeadCheck(exec)

test('an IM group member saying it is not the user', async (t) => {
  const { rt, ctx, call, stop } = start()
  t.after(stop)
  await call('state', {})
  rt.isBotSession = () => true
  userSays(ctx, 'm1', '做个表')
  rt.qiaoLeadCheck({ name: 'bash', agent: { id: 'm1' } })
  userSays(ctx, 'm1', '<dsh_im_source>{"channel":"feishu","conversationType":"group","senderName":"张三"}</dsh_im_source>派给别人做')
  assert.equal(rt.qiaoLeadCards().length, 0)
})

// ── Each Main Bot's own way of working (2026-11-25): bot.lead, moved from the team's prefs.lead ──

const TWO_LEADS = {
  ...TEAM,
  mainBotIds: ['m1', 'm2'],
  bots: {
    m1: TEAM.bots.m1,
    m2: { id: 'm2', sessionId: 'm2', name: '阿巧', role: '助理', model: 'deepseek/v4', instructions: '', createdAt: 2 },
    b3: { id: 'b3', sessionId: 'b3', name: 'Writer', role: '写作', model: 'deepseek/v4', instructions: '', createdAt: 3 },
  },
}
const viewBot = (view, id) => view.bots.find(bot => bot.id === id)

test('leadOf: a Main Bot\'s own level, else the team\'s old one; never for other Bots', () => {
  const state = { mainBotIds: ['a', 'b', 'c'], prefs: { lead: 'dispatch' }, bots: { a: { lead: 'strict' }, b: { lead: 'auto' }, c: {}, d: { lead: 'strict' } } }
  assert.equal(leadOf(state, 'a'), 'strict')
  assert.equal(leadOf(state, 'b'), '', '也能干活 set on purpose wins over the team')
  assert.equal(leadOf(state, 'c'), 'dispatch', 'none of its own: the team\'s')
  assert.equal(leadOf(state, 'd'), '', 'not a Main Bot')
  assert.equal(leadOf(state, undefined), '')
  assert.equal(leadOf({ ...state, prefs: {} }, 'c'), 'dispatch', 'no level anywhere: 少干活 (2026-11-27)')
  assert.equal(leadOf({ ...state, prefs: { lead: 'auto' } }, 'c'), '', 'the team\'s 也能干活, picked on a phone from before')
  assert.equal(leadOf({ ...state, prefs: { lead: 'strict' } }, 'c'), 'strict', 'the team\'s old level still followed')
  assert.equal(leadOf({ ...state, prefs: { lead: 'never' } }, 'c'), 'dispatch', 'a value not known is none')
  assert.equal(leadOf({ ...state, prefs: {} }, 'd'), '', 'still not for other Bots')
})

test('the move: the team\'s level goes to every Main Bot without one of its own, once; prefs.lead stays', () => {
  const state = { mainBotIds: ['a', 'b'], prefs: { lead: 'strict' }, bots: { a: {}, b: { lead: 'auto' }, c: {} } }
  assert.equal(moveTeamLead(state), true)
  assert.equal(state.bots.a.lead, 'strict')
  assert.equal(state.bots.b.lead, 'auto', 'its own value is kept')
  assert.equal(state.bots.c.lead, undefined, 'not a Main Bot')
  assert.equal(state.prefs.lead, 'strict')
  assert.equal(state.leadPerBot, true)
  state.bots.a.lead = 'dispatch'
  assert.equal(moveTeamLead(state), false, 'once')
  assert.equal(state.bots.a.lead, 'dispatch')
  const none = { mainBotIds: ['a'], prefs: {}, bots: { a: {} } }
  assert.equal(moveTeamLead(none), false, 'no team value: nothing to move, the file is not rewritten')
  assert.equal(none.bots.a.lead, undefined)
  assert.equal(none.leadPerBot, undefined)
})

test('a team saved with prefs.lead: each Main Bot gets it on load, its own kept; the view says each one\'s and the host is new', async (t) => {
  const team = { ...TWO_LEADS, prefs: { lead: 'strict' }, bots: { ...TWO_LEADS.bots, m2: { ...TWO_LEADS.bots.m2, lead: 'auto' } } }
  const { rt, call, stop } = start({ team })
  t.after(stop)
  const view = (await call('state', {})).value
  assert.equal(rt.state.bots.m1.lead, 'strict')
  assert.equal(rt.state.bots.m2.lead, 'auto')
  assert.equal(rt.state.bots.b3.lead, undefined)
  assert.equal(rt.state.leadPerBot, true)
  assert.equal(viewBot(view, 'm1').lead, 'strict')
  assert.equal(viewBot(view, 'm2').lead, 'auto')
  assert.equal('lead' in viewBot(view, 'b3'), false, 'no level on a Bot that is not a Main Bot')
  assert.ok(view.prefsKnown.includes('leadPerBot'))
  assert.ok(view.prefsKnown.includes('lead'), 'a phone from before still shows its row')
  // A phone from before reads the team's level: the first Main Bot's.
  assert.equal(view.prefs.lead, 'strict')
  // Saved: the next load does not copy again.
  const saved = JSON.parse(readFileSync(rt.statePath, 'utf8'))
  assert.equal(saved.bots.m1.lead, 'strict')
  assert.equal(saved.leadPerBot, true)
})

test('two Main Bots with different levels: each is refused and told by its own', async (t) => {
  const { rt, ctx, call, createBot, stop } = start({ team: TWO_LEADS })
  t.after(stop)
  await call('state', {})
  rt.isBotSession = () => true
  assert.equal((await call('update-bot', { id: 'm1', lead: 'strict' })).ok, true)
  assert.equal((await call('update-bot', { id: 'm2', lead: 'auto' })).ok, true)
  assert.equal(rt.state.bots.m1.lead, 'strict')
  assert.equal(rt.qiaoLeadCheck({ name: 'read', agent: { id: 'm1' } }), STRICT_REFUSAL)
  assert.equal(rt.qiaoLeadCheck({ name: 'read', agent: { id: 'm2' } }), undefined)
  assert.equal(rt.qiaoLeadCheck({ name: 'bash', agent: { id: 'm2' } }), undefined)
  const said = [{ source: { kind: 'user' }, content: [{ type: 'text', text: '查一下竞品' }] }]
  assert.match(rt.qiaoTurnNote('m1', said, 1) ?? '', /hand out all work/)
  assert.doesNotMatch(rt.qiaoTurnNote('m2', said, 1) ?? '', /hand out all work|dispatch only/)
  // 少干活 for the second: its work tools are refused, reading is not.
  await call('update-bot', { id: 'm2', lead: 'dispatch' })
  assert.equal(rt.qiaoLeadCheck({ name: 'bash', agent: { id: 'm2' } }), LEAD_REFUSAL + LEAD_LOOK)
  assert.equal(rt.qiaoLeadCheck({ name: 'read', agent: { id: 'm2' } }), undefined)
  await ctx.registeredTools.get('list_bots').execute({}, { agent: { id: 'm1' } })
})

test('lab bk-l15 12-16: a Main Bot that has not looked at its team this turn is shown it before a new Bot is made', async (t) => {
  const { rt, ctx, call, createBot, stop } = start({ team: TWO_LEADS })
  t.after(stop)
  await call('state', {})
  const before = Object.keys(rt.state.bots).length
  const first = await createBot({ name: '照野', task: '写两份交期回复草稿放进「草稿」' })
  assert.match(first, /^Not created yet: the team already has .*When the work fits one of them, hand it with message_bot instead/)
  for (const bot of Object.values(rt.state.bots).filter(bot => bot.id !== 'm1')) assert.ok(first.includes(bot.name), bot.name)
  assert.equal(Object.keys(rt.state.bots).length, before, 'nothing made')
  assert.match(await createBot({ name: '照野', task: '写两份交期回复草稿放进「草稿」' }), /^Created 照野/, 'once a turn: the second call makes it')
  // A Bot made for itself (no task: the user's 再建一个, team or group setup) is never held.
  const { rt: rt3, call: call3, createBot: createBot3, stop: stop3 } = start({ team: TWO_LEADS })
  t.after(stop3)
  await call3('state', {})
  assert.match(await createBot3({ name: '小华', duty: '专门跟华东客户' }), /^Created 小华/)
  // list_bots in the turn counts as looking.
  const { rt: rt2, ctx: ctx2, call: call2, createBot: createBot2, stop: stop2 } = start({ team: TWO_LEADS })
  t.after(stop2)
  await call2('state', {})
  await ctx2.registeredTools.get('list_bots').execute({}, { agent: { id: 'm1' } })
  assert.match(await createBot2({ name: '阿木', task: '整理会议纪要' }), /^Created 阿木/)
  assert.ok(rt2.findBot('阿木'))
})

test('update-bot lead: only on a Main Bot, only from the user, only a known level', async (t) => {
  const { rt, call, stop } = start({ team: TWO_LEADS })
  t.after(stop)
  await call('state', {})
  assert.equal((await call('update-bot', { id: 'b3', lead: 'strict' })).ok, false)
  assert.equal(rt.state.bots.b3.lead, undefined)
  assert.equal((await call('update-bot', { id: 'm1', lead: 'never' })).ok, false)
  assert.equal(rt.state.bots.m1.lead, undefined)
  await assert.rejects(rt.updateBot('m1', { lead: 'strict' }, 'm2'), /Only the user/)
  assert.equal((await call('update-bot', { id: 'm1', lead: null })).ok, true)
  assert.equal(rt.state.bots.m1.lead, 'auto')
  assert.equal(rt.state.prefs.lead, undefined, 'the team value is not touched')
})

test('demoted, a Bot keeps its level for when it is made 助理 again; one made 助理 for the first time follows the team\'s', async (t) => {
  const { rt, call, stop } = start({ team: { ...TWO_LEADS, prefs: { lead: 'dispatch' } } })
  t.after(stop)
  await call('state', {})
  rt.isBotSession = () => true
  await call('update-bot', { id: 'm2', lead: 'strict' })
  let view = (await call('set-main', { id: 'm2', main: false })).value
  assert.equal('lead' in viewBot(view, 'm2'), false)
  assert.equal(rt.qiaoLeadOf('m2'), '')
  assert.equal(rt.qiaoLeadCheck({ name: 'read', agent: { id: 'm2' } }), undefined, 'not a Main Bot: nothing refused')
  view = (await call('set-main', { id: 'm2', main: true })).value
  assert.equal(viewBot(view, 'm2').lead, 'strict', 'its own level again')
  assert.equal(rt.qiaoLeadCheck({ name: 'read', agent: { id: 'm2' } }), STRICT_REFUSAL)
  // b3 has no level of its own: made 助理, it follows the team's saved one until the user picks.
  view = (await call('set-main', { id: 'b3', main: true })).value
  assert.equal(rt.state.bots.b3.lead, undefined)
  assert.equal(viewBot(view, 'b3').lead, 'dispatch')
  assert.equal(rt.qiaoLeadCheck({ name: 'bash', agent: { id: 'b3' } }), LEAD_REFUSAL + LEAD_LOOK)
  await call('update-bot', { id: 'b3', lead: 'auto' })
  assert.equal(rt.qiaoLeadCheck({ name: 'bash', agent: { id: 'b3' } }), undefined)
})

test('a phone from before: set-prefs lead sets every Main Bot, and the team value a new 助理 follows', async (t) => {
  const { rt, call, stop } = start({ team: TWO_LEADS })
  t.after(stop)
  await call('state', {})
  await call('update-bot', { id: 'm2', lead: 'strict' })
  const prefs = (await call('set-prefs', { lead: 'dispatch' })).value
  assert.equal(prefs.lead, 'dispatch')
  assert.equal(rt.state.bots.m1.lead, 'dispatch')
  assert.equal(rt.state.bots.m2.lead, 'dispatch')
  assert.equal(rt.state.bots.b3.lead, undefined)
  assert.equal(rt.state.prefs.lead, 'dispatch')
  await call('set-prefs', { lead: 'auto' })
  assert.equal(rt.state.bots.m1.lead, 'auto')
  assert.equal(rt.state.bots.m2.lead, 'auto')
  assert.equal(rt.state.prefs.lead, 'auto', 'kept as a pick: no value is 少干活')
  const view = (await call('state', {})).value
  assert.equal(view.prefs.lead, undefined, 'the row an old phone shows reads 也能干活')
  // A Bot made 助理 later follows the team's 也能干活, not the 少干活 of no value.
  await call('set-main', { id: 'b3', main: true })
  assert.equal(rt.qiaoLeadOf('b3'), '')
  // The first Main Bot's own level is what an old phone shows as the team's.
  await call('update-bot', { id: 'm1', lead: 'strict' })
  assert.equal((await call('state', {})).value.prefs.lead, 'strict')
  assert.equal(rt.state.prefs.lead, 'auto', 'only shown, not saved as the team\'s')
})

// kb rule-packs design §15 (user 2026-12-10): work not of a member's kind, a few times → one card.
test('a member handed work of a kind it has no pack for, three times in a week: one card to hand it to the member who has it, or to make one', async (t) => {
  const PACKS = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8'))
  const team = {
    ...TEAM,
    bots: {
      ...TEAM.bots,
      d1: { id: 'd1', sessionId: 'd1', name: '阿哲', role: '开发', model: 'deepseek/v4', instructions: '写代码', createdAt: 2 },
    },
    prefs: { rulePacks: ['base', 'dev', 'content'] },
    rulePackDefs: Object.fromEntries(PACKS.map(pack => [pack.id, pack])),
    rulePackBots: { m1: ['base'], d1: ['base', 'dev'] },
  }
  const { rt, call, sent, stop } = start({ team })
  t.after(stop)
  await call('state', {})
  const handOut = n => rt.qiaoOffRoleWork({ botId: 'd1', from: 'm1', taskId: `t${n}`, ask: `把第 ${n} 段采访剪辑成 30 秒的片子` })
  handOut(1)
  handOut(1)
  handOut(2)
  assert.equal(rt.qiaoLeadCards().filter(card => card.kind === 'offrole').length, 0, 'twice (one request counted once): not yet')
  handOut(3)
  const card = rt.qiaoLeadCards().find(item => item.kind === 'offrole')
  assert.equal(card?.member, 'd1')
  assert.equal(card?.pack, 'content')
  assert.equal(card?.word, '剪辑')
  assert.equal(card?.to, undefined, 'nobody has the content pack: make one')
  handOut(4)
  assert.equal(rt.qiaoLeadCards().filter(item => item.kind === 'offrole').length, 1, 'offered once')
  // The coder's own work does not count.
  rt.qiaoOffRoleWork({ botId: 'd1', from: 'm1', taskId: 't9', ask: '修一下脚本报错' })
  // Nor do the user's standing rules Qiao adds under the hand-off (user 12-16: a slogan counted as video work).
  for (const n of [1, 2, 3]) rt.qiaoOffRoleWork({ botId: 'd1', from: 'm1', taskId: `w${n}`, ask: '写一句厦门旅行的宣传语\n\n[Qiao] 用户定过的（和这件事有关，照着做）：\n- 视频总结里不要标时间戳，剪辑时按内容分段' })
  assert.equal(Object.keys(rt.state.qiaoOffRole).length, 1)
  await rt.qiaoLeadAnswer({ id: card.id, choice: 'no' })
  assert.equal(rt.state.qiaoOffRole['d1|content'].declined, true)

  // With an editor on the team: hand it to the editor.
  rt.state.bots.e1 = { id: 'e1', sessionId: 'e1', name: '剪辑师', role: '剪辑', model: 'deepseek/v4', instructions: '剪辑', createdAt: 3 }
  rt.state.rulePackBots = { ...rt.state.rulePackBots, e1: ['base', 'content'], d2: ['base', 'dev'] }
  rt.state.bots.d2 = { id: 'd2', sessionId: 'd2', name: '阿明', role: '开发', model: 'deepseek/v4', instructions: '写代码', createdAt: 4 }
  for (const n of [1, 2, 3]) rt.qiaoOffRoleWork({ botId: 'd2', from: 'm1', taskId: `u${n}`, ask: '做一张封面图' })
  const route = rt.qiaoLeadCards().find(item => item.kind === 'offrole' && item.member === 'd2')
  assert.equal(route?.to, 'e1')
  await rt.qiaoLeadAnswer({ id: route.id, choice: 'route' })
  await until(() => sent.some(entry => /hand 封面 work to 剪辑师 rather than 阿明/.test(textOf(entry.message))), 'the Main Bot told')
})

test('§20.2-14 只派活 with the light framework on: the Main Bot reads what a member\'s latest hand-back names, read-only and only those paths', async (t) => {
  const { backPaths, namedPath } = await import('../../internal/app/plugins/qiao-bot/qiao/lead.js')
  const { SOURCE_KIND } = await import('../../internal/app/plugins/qiao-bot/src/host/constants.js')
  const { rt, ctx, call, stop } = start()
  t.after(stop)
  await call('state', {})
  rt.isBotSession = () => true
  const guard = guardOf(ctx, rt)
  await call('set-prefs', { lead: 'strict' })
  const handsBack = (text, extra = {}) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener({ id: 'm1' }, { type: 'user/message', time: Date.now(), data: { source: { kind: SOURCE_KIND, role: 'reply', senderSessionId: 'y1', ...extra }, content: [{ type: 'text', text }] } })
    }
  }
  const sheet = 'D:\\报价\\江北新区储能报价.xlsx'
  handsBack(`报价单出好了：${sheet}，配图 /work/图/柜体.png`)
  const as = (name, args) => guard({ name, arguments: args, agent: { id: 'm1' } })
  // Light framework on, 只派活 added back by a pack.
  rt.state.rulePackDefs = { lab: { id: 'lab', version: 1, habits: ['H-lead-mode'], numbers: {} } }
  rt.state.prefs.rulePacks = ['lab']
  assert.equal(as('read_image', { file_path: '/work/图/别的.png' }), STRICT_REFUSAL, 'still 只派活')
  assert.equal(as('read', { file_path: sheet }), undefined)
  assert.equal(as('sheet_read', { path: 'D:/报价/江北新区储能报价.xlsx' }), undefined)
  assert.equal(as('document_render', { input: sheet }), undefined)
  assert.equal(as('read_image', { file_path: '/work/图/柜体.png' }), undefined)
  // Other paths, other tools, writes: refused as ever.
  assert.equal(as('read', { file_path: 'D:\\报价\\成本台账.xlsx' }), STRICT_REFUSAL)
  assert.equal(as('read', {}), STRICT_REFUSAL)
  assert.equal(as('grep', { path: sheet }), STRICT_REFUSAL)
  assert.equal(as('write', { file_path: sheet }), LEAD_REFUSAL)
  // A later hand-back of the same member takes the place of the earlier one.
  handsBack('改好了，见 D:\\报价\\江北新区储能报价v2.xlsx')
  assert.equal(as('read', { file_path: 'D:/报价/江北新区储能报价v2.xlsx' }), undefined)
  // What the user writes opens nothing.
  userSays(ctx, 'm1', '看看 D:\\报价\\成本台账.xlsx')
  assert.equal(as('read', { file_path: 'D:\\报价\\成本台账.xlsx' }), STRICT_REFUSAL)
  // Pure.
  assert.deepEqual(backPaths('见 https://a.com/x.html 和 C:\\a\\b.xlsx、说明.md'), ['c:/a/b.xlsx', '说明.md'])
  assert.equal(namedPath('/any/where/说明.md', ['说明.md']), false, 'a bare name outside the team\'s folders')
  assert.equal(namedPath('/team/w1/sub/说明.md', ['说明.md'], ['/team/w1']), true)
  assert.equal(namedPath('说明.md', ['说明.md']), true, 'relative: the Session\'s folder')
  assert.equal(namedPath('/team/w1/../../etc/说明.md', ['说明.md'], ['/team/w1']), false, '.. out of the folder')
  assert.equal(namedPath('/team/w1/sub/../说明.md', ['说明.md'], ['/team/w1']), true)
  assert.equal(namedPath('D:\\报价\\x\\..\\晋江.xlsx', ['d:/报价/晋江.xlsx']), true, 'a full path, resolved')
  assert.equal(namedPath('/work/a/../b/图.png', ['/work/a/图.png']), false)
  assert.equal(namedPath('/any/where/b.xlsx', ['c:/a/b.xlsx']), false)
})

// 12-12: Mac Mini's 小巧 handed work to the Air's 小巧, which handed it on to 阿岚. When 阿岚's
// answer came, the Air's 小巧 was told "What you write in this turn shows to the user": work
// from another computer has no Bot here (`from`), only `remote`. It reported to the user and
// asked Mac Mini anew, and Mac Mini's 小巧 waited for its answer until it was stopped.
test('an answer for work another computer asked for goes back there, and the turn says so', async (t) => {
  const { rt, stop } = start()
  t.after(stop)
  await rt.load()
  rt.state.works.w1 = { to: 'm1', open: [], ask: '发博客', remote: { device: 'd1', deviceName: 'Mac Mini', id: 'x1', label: 'Mac Mini · 小巧' } }
  rt.live.set('m1', { turn: 3, info: { kind: 'bot', role: 'reply', work: 'w1', senderName: '阿岚', exchangeId: 'e1' } })
  const note = rt.qiaoTurnNote('m1', [], 3) ?? ''
  assert.match(note, /This answer is for the work Mac Mini · 小巧 asked you for/)
  assert.doesNotMatch(note, /shows to the user/)
  assert.equal(rt.qiaoHiddenTurn('m1', rt.live.get('m1').info), true, 'the user does not see this turn')
  rt.live.delete('m1')
})

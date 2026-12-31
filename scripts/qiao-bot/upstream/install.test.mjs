import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { apply } from '../../../internal/app/plugins/qiao-bot/index.js'
import { fakeContext } from '../fake-ctx.js'

function start(state, { config = {}, services } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-install-'))
  if (state) writeFileSync(join(home, 'state.json'), JSON.stringify(state))
  const ctx = fakeContext({ services })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    route = options
    return register(options)
  }
  const applyResult = apply(ctx, { home, ...config })
  const call = async (endpoint, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { ctx, call, stop, applyResult }
}

// Listeners run, and tools are listed, in the order they are registered.
test('apply registers listeners, tools, and effects in a fixed order', (t) => {
  // As on the desktop, where the shell serves the built-in browser: browser_tab_handoff and
  // browser_tab_credential register only then (qiao/browser-handoff.js hasBrowser).
  const saved = [process.env.QIAO_BROWSER_API, process.env.QIAO_BROWSER_TOKEN]
  Object.assign(process.env, { QIAO_BROWSER_API: 'http://127.0.0.1:1/browser', QIAO_BROWSER_TOKEN: 'tok' })
  t.after(() => {
    for (const [key, value] of [['QIAO_BROWSER_API', saved[0]], ['QIAO_BROWSER_TOKEN', saved[1]]]) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  const { ctx, stop, applyResult } = start()
  t.after(stop)
  assert.equal(applyResult, undefined)
  // Qiao: the order of qiao-bot as it stands (Qiao modules after DS-Bot's; Bot spec §21).
  assert.deepEqual(ctx.calls, [
    "effect ds-bot: diagnostics log",
    "effect ds-bot: state lock",
    // Qiao: the debug-model marks (qiao/debug-model.js), before every listener that reads them.
    "on session/event",
    // Qiao: agents on this computer (qiao/local-agents.js): a colleague's turn in a group uses no tool, refused
    // before any card and at the guards (spec §9.1); their processes end with the plugin.
    "on tools/pre-execute",
    "tools guard",
    "effect qiao-local-agent: agent processes",
    "on llm/adapters-updated",
    "on credentials/reference-updated",
    "on settings/document-updated",
    "on subagent/start",
    "on subagent/end",
    "on session/event",
    "on agent/pre-step",
    "on tools/execute",
    // Qiao: Bots don't read, search or change Qiao's own data (qiao/app-data.js, 2026-12-15).
    "on tools/pre-execute (prepend)",
    "on tools/execute",
    "effect ds-bot: identity section",
    "prompt bot-identity 640",
    "on agent/pre-step (prepend)",
    "tool list_bots",
    "tool message_bot",
    "tool wait_for_user",
    "tool stop_bot",
    "tool create_bot",
    "tool update_bot",
    "on tools/execute",
    "tool list_bot_models",
    "tool create_group",
    "tool update_group",
    "tool delete_group",
    "tool delete_bot",
    "tool post_to_group",
    "tool ask_user",
    "tools guard",
    "on agent/created",
    "on session/event",
    "tool list_capabilities",
    "tool save_capability",
    "tool add_mcp_server",
    "tool delete_capability",
    "tool attach_capability",
    "tool detach_capability",
    "effect ds-bot: chat index",
    // Qiao: whether a turn is the user's own, for the calls its posts make (groups.js rt.qiaoOwnerTurn).
    "on session/event",
    "tool group_relay",
    "tool read_own_chat",
    "tool read_group_chat",
    "effect ds-bot: group step lines",
    "on llm/stream",
    "on approval/request (prepend)",
    "on agent/inbox/discarded",
    "on session/event",
    "effect ds-bot: resume interrupted turns",
    "effect ds-bot: memory recovery",
    "effect ds-bot: memory section",
    "prompt bot-memory 645",
    "tool remember",
    "tool forget",
    "tool recall",
    "on agent/status",
    "effect ds-bot: memory review",
    // Qiao: idle condensing gives way to a person's message (src/host/parts.js, preview 12-16).
    "on session/event",
    "effect ds-bot: Bot compaction",
    "on agent/created",
    "on agent/pre-step (prepend)",
    "on system-prompt/assemble (prepend)",
    "on agent/request-error (prepend)",
    "on agent/request-error (prepend)",
    "effect ds-bot: hand on input kept in earlier parts",
    "on agent/status",
    "effect ds-bot: idle condense timers",
    "on agent/created",
    "effect ds-bot: overnight checks while idle",
    "on llm/stream",
    "on llm/stream",
    "on agent/status",
    "tool request_secret",
    "tool list_secrets",
    "on tools/execute",
    "on llm/stream",
    "effect ds-bot: load secrets",
    "on agent/created",
    "effect ds-bot: capabilities",
    "on agent/status",
    "effect ds-bot: learning",
    // Qiao: a Bot's schedule_create / schedule_edit with target new runs in its own Session (schedules.js, §20.3 H4).
    "on tools/execute",
    "effect ds-bot: usage ledger",
    "on llm/stream",
    "on session/event",
    "effect qiao: attachment file download",
    "route GET /api/bot/file",
    "effect qiao: presented file",
    "route GET /api/bot/presented",
    "effect qiao: open presented file",
    "route POST /api/bot/presented/open",
    "effect qiao: presented file as PDF",
    "route GET /api/bot/presented/pdf",
    "effect qiao: presented picture thumbnail",
    "route GET /api/bot/presented/thumb",
    "effect qiao: remote file routes",
    "on agent/created",
    "on system-prompt/assemble",
    "effect ds-bot: user memory",
    "effect ds-bot: plugin API for other plugins",
    "effect qiao: export a Bot, a group chat, or the whole team",
    "route GET /api/bot/export",
    "effect qiao: remote export route",
    "tool stop_group",
    "tool set_team_folder",
    "on session/event",
    "on session/event",
    "tool ack",
    "on approval/request (prepend)",
    "effect qiao: archive the deleted team's Sessions",
    "on session/created",
    "effect qiao: the Bots' Sessions",
    "tool drop_queued",
    "on session/event",
    "on agent/pre-step",
    "on session/event",
    "on tools/pre-execute",
    "on tools/post-execute",
    "tool my_activity",
    "on session/event",
    "on session/event",
    "on approval/request (prepend)",
    "tool browser_tab_handoff",
    "on tools/post-execute",
    "tool browser_tab_credential",
    "on session/event",
    "on agent/pre-step",
    "effect qiao: shared-group members",
    "effect qiao: group mentions",
    "on tools/pre-execute",
    "on approval/request (prepend)",
    "on tools/post-execute",
    "on session/event",
    "effect qiao: remote work",
    "on session/event",
    "on tools/post-execute",
    "on agent/pre-step",
    "on session/event",
    "on agent/pre-step",
    "on tools/pre-execute",
    "tool finalize_group",
    "tool stop",
    "tools guard",
    "tools guard",
    "tools guard",
    "effect ds-bot: skill masks",
    "on agent/created",
    "on agent/pre-step",
    "on agent/inbox/claimed",
    "on agent/disposed",
    // qiao/tool-scope.js: calls to an MCP server turned off for Qiao are refused (user 12-12).
    "tools guard",
    "on tools/pre-execute (prepend)",
    "tools guard",
    "on session/event",
    "on agent/pre-step",
    "on session/event",
    "tools guard",
    "tool leave_running",
    "effect ds-bot: serving jobs",
    "on session/event",
    "effect ds-bot: background jobs feed",
    "effect ds-bot: held background work after a restart",
    "tools guard",
    "effect qiao: work waiting for the user",
    "on session/event",
    "effect ds-bot: group work",
    "on session/event",
    // Qiao: a scheduled task's run after a failure the user heard (qiao/schedule-repeat.js, rule packs spec §10).
    "on agent/pre-step",
    "on session/event",
    "on tools/post-execute",
    // Qiao: a row's time limit (qiao/steps.js, Bot spec §39.7).
    "effect ds-bot: until_done tool variants",
    "on agent/pre-step",
    "on session/event",
    "effect ds-bot: until_done clock",
    "on tools/post-execute",
    "on agent/pre-step",
    "on agent/pre-step",
    "effect qiao: rows left in the background",
    "on session/event",
    "effect qiao: export one task of the task board",
    "route GET /api/bot/task-export",
    "effect qiao: remote task export route",
    "on session/event",
    "effect qiao: rows of open tasks",
    "on agent/pre-step",
    "on agent/status",
    "effect qiao: memory tidy",
    // Qiao: what a stopped row already has, and its wrap-up at the time limit (qiao/partial.js, Bot spec §41.1).
    "on session/event",
    "on session/event",
    "effect qiao: wrap-ups at the time limit",
    "on tools/pre-execute",
    "on agent/pre-step",
    // (qiao/group-plain.js no longer listens: no rewrite is asked for since 2026-11-25.)
    "on session/event",
    // Qiao: a Bot's question cards in plain words, no re-ask after 先不 (qiao/ask-guard.js, 2026-12-16).
    "on approval/request (prepend)",
    "on tools/pre-execute",
    // Qiao: a quick answer stays quick (qiao/quick-answer.js, 2026-12-16).
    "on tools/pre-execute",
    // Qiao: side answers (qiao/side-answer.js).
    "on session/event",
    "on agent/pre-step",
    "effect qiao: side answers",
    // Qiao: rows queued behind others (qiao/task-sheet.js, Bot spec §39.5).
    "effect qiao: rows queued behind others",
    // Qiao: the user's words on a task (qiao/task-sheet.js, Bot spec §39.10).
    "on session/event",
    // Qiao: acceptance before the report, and the first answer's time (qiao/acceptance.js, Bot spec §39.8).
    "on agent/pre-step",
    "on session/event",
    // Qiao: the lead tells the user the results in its own words (qiao/own-words.js, Bot spec §41.2).
    "on session/event",
    "on agent/turn-stopping",
    // Qiao: "I have someone on it" with nobody on it (qiao/handed-out.js, Bot spec §39.16).
    "on session/event",
    "on agent/turn-stopping",
    // Qiao: how a table was before a Bot's first write to it in a turn (qiao/table-diff.js, lab 12-11).
    "on session/event",
    "on tools/pre-execute",
    // Qiao: the user's uncommitted files in a task that only asked a question (qiao/user-changes.js, Bot spec §39.16);
    // a write's result makes its file a Bot's, a schedule made in a user's turn is the user's.
    "on session/event",
    "on agent/turn-stopping",
    "on session/event",
    // Qiao: a picture to change on the original, redrawn (qiao/said-not-done.js, kb rule-packs design §20.2-17).
    "on tools/post-execute",
    "on agent/turn-stopping",
    "on session/event",
    "on tools/result",
    "on tools/pre-execute",
    // Qiao: a colleague named in a group who has not seen it (qiao/mention-unread.js, 群里 @ 到真人 step 4).
    "on session/event",
    "on agent/pre-step",
    "effect qiao: unread mentions",
    // Qiao: a Bot's own ask_user about an outward action the host's card already asks (qiao/outward.js, 2026-11-27).
    "on tools/post-execute",
    "on tools/pre-execute",
    "on approval/request (prepend)",
    "on tools/pre-execute",
    "on tools/pre-execute",
    // Qiao: a plugin's login read by a Bot, a script writing to a platform a plugin serves (qiao/plugin-tools.js, §20.3a-2/3).
    "on tools/pre-execute",
    "on tools/post-execute",
    "on approval/request (prepend)",
    "on agent/pre-step",
    "on tools/pre-execute (prepend)",
    // Qiao: a plugin's one-folder write window for a Bot (qiao/plugin-consent.js, 工作台设计稿 §16).
    "effect ds-bot: write folders",
    "on tools/pre-execute (prepend)",
    // Qiao: dsh's own questions (cua app access and the like) in a Bot's chat answered on its card (qiao/dsh-questions.js).
    "on user-questions/request (prepend)",
    // Qiao: who called each group seat last (qiao/group-process.js, 工作过程 2026-11-25).
    "on session/event",
    // Qiao: the image edits' turns (qiao/image-edit.js).
    // Qiao: a Main Bot's skill loaded by a member, a skill folder writable by the Bot that made it (qiao/skills-view.js, §20.3 H6).
    "on tools/pre-execute",
    "on tools/pre-execute (prepend)",
    "on tools/post-execute",
    // Qiao: learning from the user's corrections (qiao/corrections.js, 2026-11-27): the moments it marks, and when the Bot is idle.
    "on session/event",
    "on tools/result",
    "on agent/status",
    "effect qiao: corrections",
    // Qiao: the idle tidy and preparation (qiao/idle-prep.js, 2026-11-27): when the team is idle, and what Bots read.
    "on session/event",
    // Qiao: 主动推送 (qiao/push.js, 2026-11-29): the user's word to 小巧, the patrol, a numbered IM reply, cards for phones (§4.6), 小巧's IM chat.
    // Qiao: present's files out of temporary folders are copied first (qiao/temp-presents.js).
    "on tools/execute",
    // Qiao: the questions the user has not answered yet (qiao/open-questions.js, rule packs §20.2-12).
    "on session/event",
    "on tools/post-execute",
    "on agent/pre-step",
    // Qiao: what a Bot keeps doing for the user, judged once a day for a workbench (qiao/work-patterns.js, workbench spec §17).
    "on session/event",
    "on agent/status",
    "effect ds-bot: workbench suggestions",
    "on agent/status",
    "on session/event",
    "on agent/assistant-stream",
    "effect ds-bot: live feed route",
    "route GET /api/bot/feed",
    "effect qiao: remote feed",
    "effect ds-bot: live feed",
    "effect ds-bot: api route",
    "route POST /api/bot",
    "effect qiao: remote api",
    "effect ds-bot: load state",
    "on agent/pre-step",
  ])
})

test('the client channel answers from the saved state', async (t) => {
  const { call, stop } = start({
    version: 1,
    mainBotId: 'm1',
    revision: 4,
    bots: {
      m1: { id: 'm1', name: '小巧', role: '帮你安排、分派任务', lab: 'deepseek', appliedModel: 'ollama/deepseek-v4.1-flash', instructions: '', createdAt: 1 },
      b2: { id: 'b2', name: 'Writer', role: '写作', lab: 'kimi', instructions: 'Kimi-style long reads', createdAt: 2 },
    },
    rooms: {},
    exchanges: [{ id: 'x', from: 'm1', to: 'b2', text: 'hi', role: 'request', time: 3 }],
    exchangeTurns: {},
    questions: {},
  })
  t.after(stop)
  // A team saved before the whale was stored gets it on its first Main Bot when loaded.
  // A team saved with labs keeps the model each Bot last ran on and loses the lab.
  const loaded = (await call('state')).value
  const [chief, writer] = ['m1', 'b2'].map(id => loaded.bots.find(bot => bot.id === id))
  assert.deepEqual(loaded.mainBotIds, ['m1'])
  assert.deepEqual([chief.model, chief.color], ['ollama/deepseek-v4.1-flash', 'deepseek'])
  assert.deepEqual([writer.role, writer.model, writer.color, writer.instructions], ['写作', undefined, undefined, 'Kimi-style long reads'])
  // Qiao: both are shown preset looks (小巧's for the whale), different ones.
  assert.match(chief.avatar.pfp, /^head=/)
  assert.match(writer.avatar.pfp, /^head=/)
  assert.notEqual(chief.avatar.pfp, writer.avatar.pfp)
  const saved = (await call('state')).value.bots
  assert.equal(saved.some(bot => 'lab' in bot), false)
  assert.equal('labs' in (await call('state')).value, false)
  assert.deepEqual((await call('exchange', { a: 'b2', b: 'm1' })).value.map(entry => entry.id), ['x'])
  assert.deepEqual(await call('room-progress', { roomId: 'r' }), { ok: true, value: [] })
  assert.deepEqual(await call('send', { text: ' ' }), { ok: false, error: { code: 'bot/invalid', message: 'Nothing to send', details: {} } })
  assert.deepEqual(await call('nope'), { ok: false, error: { code: 'bot/not-found', message: 'Unknown endpoint nope', details: {} } })
  assert.deepEqual(await call('set-prefs', { accent: 'red' }), { ok: false, error: { code: 'bot/invalid', message: 'Accent must be a #rrggbb color', details: {} } })
  // The motion level is kept unless it is the default, and only the three levels pass.
  assert.equal((await call('set-prefs', { motion: 'lively' })).value.motion, 'lively')
  assert.equal('motion' in (await call('set-prefs', { motion: 'normal' })).value, false)
  assert.deepEqual((await call('set-prefs', { motion: 'wild' })).error, { code: 'bot/invalid', message: 'Motion must be quiet, normal or lively', details: {} })
  // So are the message layout and width, each with only its own values.
  assert.equal((await call('set-prefs', { layout: 'flat' })).value.layout, 'flat')
  assert.equal('layout' in (await call('set-prefs', { layout: 'bubble' })).value, false)
  assert.deepEqual((await call('set-prefs', { layout: 'grid' })).error, { code: 'bot/invalid', message: 'Layout must be bubble or flat', details: {} })
  assert.equal((await call('set-prefs', { width: 95 })).value.width, 95)
  assert.equal('width' in (await call('set-prefs', { width: 80 })).value, false)
  for (const width of [120, 49, 72.5, '90']) {
    assert.deepEqual((await call('set-prefs', { width })).error, { code: 'bot/invalid', message: 'Width must be a whole percent from 50 to 100', details: {} }, String(width))
  }
  assert.equal((await call('set-prefs', { flatWidth: 70 })).value.flatWidth, 70)
  assert.equal('flatWidth' in (await call('set-prefs', { flatWidth: 100 })).value, false)
  assert.deepEqual((await call('set-prefs', { flatWidth: 40 })).error, { code: 'bot/invalid', message: 'Flat text width must be a whole percent from 50 to 100', details: {} })
  // The thinking switch stores only true; false, null and unknown values leave nothing.
  assert.equal('thinking' in (await call('set-prefs', { thinking: 'yes' })).value, false)
  assert.equal('thinking' in (await call('set-prefs', { thinking: 1 })).value, false)
  assert.equal((await call('set-prefs', { thinking: true })).value.thinking, true)
  assert.equal((await call('set-prefs', { thinking: 'yes' })).value.thinking, true)
  assert.equal('thinking' in (await call('set-prefs', { thinking: false })).value, false)
  await call('set-prefs', { thinking: true })
  assert.equal('thinking' in (await call('set-prefs', { thinking: null })).value, false)
  // A refusal from the team code keeps its message for the user.
  assert.deepEqual((await call('delete-bot', { id: 'nobody' })).error, { code: 'bot/refused', message: 'Unknown Bot', details: {} })
  // Qiao: DS-Bot's own Bot browser and its endpoints are gone.
  assert.equal((await call('browser-wait', { clientId: 'w' })).error.code, 'bot/not-found')
})

const TEAM = {
  version: 1,
  mainBotId: 'm1',
  revision: 1,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '帮你安排、分派任务', lab: 'deepseek', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: 'Writer', role: '写作', instructions: '', createdAt: 2 },
  },
  rooms: {},
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

// Qiao: DS-Bot's own Bot browser (read_browser, takeover, give-back) is not in qiao-bot;
// Qiao has its own built-in browser.

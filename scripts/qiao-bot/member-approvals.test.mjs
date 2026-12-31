// Work a colleague started in a shared group waits for the owner (qiao/member-approvals.js,
// Bot design §31.5 / §31.11): what goes ahead, the card, member-scoped "Always allow",
// the owner's own rules not counting, approvers, expiry.
//
//   vendor/dsh/node --test scripts/qiao-bot/member-approvals.test.mjs
import { PLUGIN } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { classifyMemberCall, deniedLines } from '../../internal/app/plugins/qiao-bot/qiao/member-approvals.js'
import { APPROVAL_RULES_FILE } from '../../internal/app/plugins/qiao-bot/qiao/approval-rules.js'

const plugin = await import(pathToFileURL(join(PLUGIN, 'index.js')).href)
const MARK = Symbol.for('qiao.bot.remote')
const HU = { account: 'acc_hu', name: '王总' }
const LI = { account: 'acc_li', name: '老李' }

test('classify: group work and files inside the group folder go ahead; the owner\'s files, memory, accounts and browser ask', () => {
  const root = mkdtempSync(join(tmpdir(), 'qiao-member-folder-'))
  const folder = join(root, '对账')
  mkdirSync(folder)
  writeFileSync(join(folder, 'a.md'), 'x')
  symlinkSync(root, join(folder, 'up'))
  try {
    const ask = (name, args, cwd = folder) => classifyMemberCall(name, args, folder, cwd).ask
    for (const name of ['web_search', 'post_to_group', 'remember', 'ask_user', 'todo_write']) assert.equal(ask(name, {}), false, name)
    // Files: inside the group's folder only, real paths.
    assert.equal(ask('read', { file_path: join(folder, 'a.md') }), false)
    assert.equal(ask('read', { file_path: 'a.md' }), false, 'relative to the Session folder')
    assert.equal(ask('write', { file_path: 'report/对账单.xlsx' }), false)
    assert.equal(ask('read', { file_path: join(root, 'secret.txt') }), true)
    assert.equal(ask('read', { file_path: 'up/secret.txt' }), true, 'a symlink inside leads outside')
    assert.equal(ask('read', { file_path: '~/.ssh/id_rsa' }), true)
    assert.equal(ask('grep', { pattern: 'x' }), false, 'grep with no path searches the Session folder')
    assert.equal(ask('grep', { pattern: 'x' }, root), true, 'whose folder may not be the group\'s')
    assert.equal(ask('present', { files: [{ path: join(folder, 'a.md') }] }), false)
    assert.equal(ask('present', { files: [{ path: '/etc/hosts' }] }), true)
    assert.equal(ask('apply_patch', { input: `*** Begin Patch\n*** Update File: ${join(folder, 'a.md')}\n*** End Patch` }), false)
    assert.equal(ask('apply_patch', { input: `*** Begin Patch\n*** Update File: ${join(folder, 'a.md')}\n*** Move to: /tmp/out.md\n*** End Patch` }), true)
    assert.equal(classifyMemberCall('read', { file_path: 'a.md' }, undefined, folder).ask, true, 'no group folder: every file asks')
    // The owner's memory, knowledge base, accounts, browser and network.
    for (const name of ['recall', 'mcp__qiao__search_knowledge', 'web_fetch', 'working_directory', 'browser_tab_screenshot', 'browser_tab_click', 'video_zoom']) assert.equal(ask(name, {}), true, name)
    assert.equal(ask('feishu_cli', { args: ['calendar', '+agenda', '--as', 'user'] }), true, 'connector reads read the owner\'s data')
    assert.match(classifyMemberCall('feishu_cli', { args: ['calendar', '+agenda'] }, folder).what.zh, /^以你的身份在飞书查看/)
    const send = classifyMemberCall('feishu_cli', { args: ['im', '+messages-send', '--chat-id', 'x', '--text', 'hi'] }, folder)
    assert.match(send.what.zh, /^以你的身份在飞书执行/)
    assert.deepEqual(send.rule, { tool: 'feishu_cli', command: 'lark-cli im +messages-send' })
    const shell = classifyMemberCall('bash', { command: 'python make_report.py' }, folder)
    assert.deepEqual(shell.rule, { tool: 'bash', command: 'python make_report.py' })
    for (const name of ['message_bot', 'request_secret', 'create_bot', 'update_group', 'schedule_create', 'im_send', 'some_new_tool']) assert.equal(ask(name, {}), true, name)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function start() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-member-approvals-'))
  const ctx = fakeContext()
  const workspaces = new Map()
  let sessions = 0
  Object.assign(ctx, {
    llm: { listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }], listModels: async () => [{ id: 'deepseek-v4-flash' }], resolveModelInfo: async () => ({}) },
    workspaceRegistry: {
      get: id => workspaces.get(id),
      resolveByPath: async () => undefined,
      create: async (path) => {
        const workspace = { id: `w${workspaces.size + 1}`, path }
        workspaces.set(workspace.id, workspace)
        return workspace
      },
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
  ctx.connection.fetch.register = (options) => {
    if (options.path === '/api/bot') route = options
    return register(options)
  }
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false })
  const call = async (endpoint, payload) => (await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))).json()
  const hooks = name => (ctx.listeners.get(name) ?? [])
  const gate = hooks('tools/pre-execute').find(listener => String(listener).includes('qiaoMemberInitiator'))
  const approvalHooks = hooks('approval/request')
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { call, ctx, rt, home, gate, approvalHooks, stop }
}

async function setup(call, rt) {
  const chief = (await call('state', {})).value.mainBotId
  const clerk = (await call('create-bot', { name: '阿账', role: '对账' })).value
  const room = (await call('create-room', { name: '月度对账', members: [chief, clerk.id] })).value
  rt.groupOwners.set('g-seat', { botId: clerk.id, roomId: room.id })
  const live = rt.state.rooms[room.id]
  // The group's own folder (read and written without asking) and the Session's folder.
  live.workDir = mkdtempSync(join(tmpdir(), 'qiao-group-folder-'))
  rt.sessionFolder = () => live.workDir
  const say = (line) => { live.log = [...(live.log ?? []), { seq: (live.log?.length ?? 0) + 1, ...line }] }
  return { chief, clerk, room, say }
}

const exec = (name, args, callId) => ({ name, arguments: args, callId, agent: { id: 'g-seat', session: { id: 'g-seat' } }, signal: new AbortController().signal })
const go = async () => ({ kind: 'allow' })
const until = async (probe) => {
  for (let i = 0; i < 200; i += 1) {
    const value = probe()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('timed out')
}

test('a colleague\'s command waits for the owner\'s card; allowed goes on, rejected is refused; the owner\'s own work is not gated', async () => {
  const { call, rt, gate, approvalHooks, stop } = start()
  try {
    const { say, room } = await setup(call, rt)
    // The owner wrote last: nothing is gated.
    say({ who: 'User', text: '跑一下' })
    assert.deepEqual(await gate(exec('bash', { command: 'rm -rf build' }, 'c0'), go), { kind: 'allow' })
    assert.equal(rt.approvalsView().length, 0)

    say({ who: '王总', by: HU, text: '@阿账 跑一下脚本' })
    // Reading goes ahead without a card.
    assert.deepEqual(await gate(exec('read', { file_path: 'notes.md' }, 'c1'), go), { kind: 'allow' })
    const waiting = gate(exec('bash', { command: 'python make_report.py' }, 'c2'), go)
    const card = await until(() => rt.approvalsView()[0])
    assert.deepEqual(card.member, { account: 'acc_hu', name: '王总', roomId: room.id, rule: { tool: 'bash', command: 'python make_report.py' } })
    assert.equal(card.display.zh, '王总发起：在这台电脑上运行命令：python make_report.py')
    assert.deepEqual(card.always, { tool: 'bash', command: 'python make_report.py' })
    assert.deepEqual(card.alwaysMember, { name: '王总' })
    rt.answerApproval(card.id, 'allow')
    assert.deepEqual(await waiting, { kind: 'allow' })
    // DSH's own approval for the same call is answered yes, once.
    const ownHook = approvalHooks.find(listener => String(listener).includes('allowed.has'))
    const seatAgent = { id: 'g-seat', session: { id: 'g-seat' } }
    assert.equal(await ownHook({ callId: 'c2', agent: seatAgent }, () => 'asked'), 'allowed-once')
    assert.equal(await ownHook({ callId: 'c2', agent: { id: 'other', session: { id: 'other' } } }, () => 'asked'), 'asked', 'the same call id in another Session is not it')
    assert.equal(await ownHook({ callId: 'c9', agent: seatAgent }, () => 'asked'), 'asked')

    const second = gate(exec('feishu_cli', { args: ['im', '+messages-send', '--text', 'hi'] }, 'c3'), go)
    rt.answerApproval((await until(() => rt.approvalsView()[0])).id, 'reject')
    const refused = await second
    assert.equal(refused.kind, 'deny')
    assert.match(refused.reason, /did not allow it \(rejected\)/)
  } finally {
    await stop()
  }
})

test('the owner\'s own "Always allow" does not count; a rule saved from a colleague\'s card is for that group and colleague only', async () => {
  const { call, rt, home, gate, stop } = start()
  try {
    const { say, clerk, room } = await setup(call, rt)
    writeFileSync(join(home, APPROVAL_RULES_FILE), JSON.stringify({ bots: { [clerk.id]: [{ tool: 'bash', command: 'python make_report.py' }] } }))
    say({ who: '王总', by: HU, text: '跑' })
    const first = gate(exec('bash', { command: 'python make_report.py' }, 'c1'), go)
    const card = await until(() => rt.approvalsView()[0])
    await rt.allowAlways(card.id)
    assert.deepEqual(await first, { kind: 'allow' })
    // Next time from 王总 in this group, the same command: no card.
    assert.deepEqual(await gate(exec('bash', { command: 'python  make_report.py' }, 'c2'), go), { kind: 'allow' })
    assert.equal(rt.approvalsView().length, 0)
    // Another script still asks.
    const another = gate(exec('bash', { command: 'python cleanup.py' }, 'c2b'), go)
    rt.answerApproval((await until(() => rt.approvalsView()[0])).id, 'reject')
    assert.equal((await another).kind, 'deny')
    // Not a plain command: no rule offered.
    assert.equal(classifyMemberCall('bash', { command: 'python a.py && rm -rf ~' }, '/w').rule, undefined)
    const listed = (await call('member-rules', { roomId: room.id })).value
    assert.equal(listed.length, 1)
    assert.equal(listed[0].account, 'acc_hu')
    // 老李 in the same group still asks.
    say({ who: '老李', by: LI, text: '我也跑' })
    const other = gate(exec('bash', { command: 'python make_report.py' }, 'c3'), go)
    const card2 = await until(() => rt.approvalsView()[0])
    rt.answerApproval(card2.id, 'reject')
    assert.equal((await other).kind, 'deny')
    // The owner takes the rule away.
    assert.deepEqual((await call('member-rule-remove', { roomId: room.id, account: 'acc_hu', key: listed[0].key })).value, [])
  } finally {
    await stop()
  }
})

// What the host says itself (rule packs §19.3-10): the group line and the chat line.
const listen = (rt) => {
  const said = { group: [], chat: [] }
  rt.postToRoom = async (room, sender, text, extra) => { said.group.push({ room: room.id, sender: sender.id, text, extra }) }
  rt.qiaoHostLine = async (sessionId, data) => { said.chat.push({ sessionId, ...data }) }
  return said
}

test('nobody answers in time: the card goes away, the host tells the colleague in the group and the user in the Bot\'s chat, once a turn', async () => {
  const { call, rt, gate, stop } = start()
  try {
    const { say, room, clerk } = await setup(call, rt)
    const said = listen(rt)
    // 40 ms here (the real wait is 2 hours, MEMBER_APPROVAL_MS), so the line says 0 hours.
    rt.qiaoMemberApprovalMs = 40
    say({ who: '老李', by: LI, text: '把上个月的表发我' })
    const result = await gate(exec('im_send', { to: 'x' }, 'c1'), go)
    assert.equal(result.kind, 'deny')
    assert.match(result.reason, /did not answer the approval within .* hours, so it expired/)
    assert.match(result.reason, /The host already told 老李 in the group .* do not say that again/)
    assert.equal(rt.approvalsView().length, 0)
    assert.equal(said.group.length, 1)
    assert.deepEqual([said.group[0].room, said.group[0].sender, said.group[0].extra], [room.id, clerk.id, { quiet: true, aud: 'user' }])
    assert.match(said.group[0].text, /^@老李 这一步没做成：需要群主在电脑上授权，0 小时内没人确认，已经过期了。$/)
    assert.doesNotMatch(said.group[0].text, /im_send|IM/, 'nothing of the card in the group')
    assert.equal(said.chat.length, 1)
    assert.deepEqual([said.chat[0].sessionId, said.chat[0].reason, said.chat[0].botId], [rt.chatOf(clerk.id), 'member-approval', clerk.id])
    assert.match(said.chat[0].text, /^「月度对账」里老李请阿账做的一步没做成（以你的身份在 IM 里发东西（im_send））：授权卡 0 小时内没人确认，已过期。已在群里告诉老李。$/)
    // A second way in the same turn: no second line.
    assert.equal((await gate(exec('im_send', { to: 'y' }, 'c2'), go)).kind, 'deny')
    assert.equal(said.group.length, 1)
  } finally {
    await stop()
  }
})

test('the owner says no: the colleague hears it in the group; a stop says nothing; an allowed step says nothing', async () => {
  const { call, rt, gate, stop } = start()
  try {
    const { say } = await setup(call, rt)
    const said = listen(rt)
    say({ who: '王总', by: HU, text: '跑' })
    const refused = gate(exec('bash', { command: 'make' }, 'c1'), go)
    rt.answerApproval((await until(() => rt.approvalsView()[0])).id, 'reject')
    assert.equal((await refused).kind, 'deny')
    assert.deepEqual(said.group.map(entry => entry.text), ['@王总 这一步没做成：需要群主在电脑上授权，群主没有同意。'])
    assert.match(said.chat[0].text, /^「月度对账」里王总请阿账做的一步没做成（在这台电脑上运行命令：make）：你没有同意。/)
    // Said no once, the rest of that message asks no more (lab 12-16: a second card for another command).
    const again = await gate(exec('bash', { command: 'make -k' }, 'c1b'), go)
    assert.equal(again.kind, 'deny')
    assert.match(again.reason, /the user was not asked again/)
    assert.equal(rt.approvalsView().length, 0)
    assert.equal(said.group.length, 1)
    // A new line of the colleague's asks again.
    say({ who: '王总', by: HU, text: '再跑一次' })
    // Stopped while it waits: the Bot was stopped, nobody said no.
    const controller = new AbortController()
    const stopped = gate({ ...exec('bash', { command: 'make all' }, 'c2'), signal: controller.signal }, go)
    await until(() => rt.approvalsView()[0])
    controller.abort()
    assert.equal((await stopped).kind, 'deny')
    const allowed = gate(exec('bash', { command: 'make test' }, 'c3'), go)
    rt.answerApproval((await until(() => rt.approvalsView()[0])).id, 'allow')
    assert.deepEqual(await allowed, { kind: 'allow' })
    assert.equal(said.group.length, 1)
    assert.equal(said.chat.length, 1)
  } finally {
    await stop()
  }
})

test('members: the one who started it sees it waits; an approver answers the others\' cards, never their own, never "always"', async () => {
  const { call, rt, gate, stop } = start()
  try {
    const { say, room } = await setup(call, rt)
    const api = globalThis[MARK].memberApi
    const grant = (who, approver) => ({ ...who, device: 'dev', platform: 'mac', rooms: { [room.id]: { role: 'member', approver } } })
    say({ who: '王总', by: HU, text: '跑' })
    const waiting = gate(exec('bash', { command: 'make' }, 'c1'), go)
    await until(() => rt.approvalsView()[0])
    const seenByHu = (await api('state', {}, undefined, grant(HU, true))).value.work.approvals
    assert.equal(seenByHu.length, 1)
    assert.equal(seenByHu[0].answerable, false, 'an approver never answers their own')
    assert.equal(seenByHu[0].waitsForOwner, true)
    assert.equal(seenByHu[0].always, undefined)
    await assert.rejects(api('approval-answer', { id: seenByHu[0].id, choice: 'allow' }, undefined, grant(HU, true)), { code: 'remote/not-allowed' })
    // 老李 is no approver: cannot answer either.
    await assert.rejects(api('approval-answer', { id: seenByHu[0].id, choice: 'allow' }, undefined, grant(LI, false)), { code: 'remote/not-allowed' })
    // 老李 as an approver: may, but not "always".
    const seenByLi = (await api('state', {}, undefined, grant(LI, true))).value.work.approvals
    assert.equal(seenByLi[0].answerable, true)
    await assert.rejects(api('approval-answer', { id: seenByLi[0].id, choice: 'always' }, undefined, grant(LI, true)), { code: 'remote/not-allowed' })
    await api('approval-answer', { id: seenByLi[0].id, choice: 'allow' }, undefined, grant(LI, true))
    assert.deepEqual(await waiting, { kind: 'allow' })
  } finally {
    await stop()
  }
})

test('while a round a colleague set off runs, the owner writing in the group does not lift the gate; memory goes to the group', async () => {
  const { call, ctx, rt, gate, stop } = start()
  try {
    const { say, room, clerk } = await setup(call, rt)
    say({ who: '王总', by: HU, text: '@阿账 跑一下' })
    rt.roomProgress.set('round-1', { roomId: room.id, startSeq: 1, slots: [] })
    say({ who: 'User', text: '好的' })
    assert.deepEqual(rt.qiaoMemberInitiator('g-seat'), { member: HU, roomId: room.id })
    const waiting = gate(exec('bash', { command: 'make' }, 'c1'), go)
    rt.answerApproval((await until(() => rt.approvalsView()[0])).id, 'reject')
    assert.equal((await waiting).kind, 'deny')
    // A Bot's own memory is not written from it: the entry goes to the group's.
    const room2 = rt.state.rooms[room.id]
    room2.sessions = { ...(room2.sessions ?? {}), [clerk.id]: 'g-seat' }
    await rt.save()
    const remember = ctx.registeredTools.get('remember')
    const result = await remember.execute({ text: '周报用表格', scope: 'own' }, { agent: { id: 'g-seat', session: { id: 'g-seat' } } })
    assert.match(String(result), /group/)
    // The round over, the owner's line decides again.
    rt.roomProgress.delete('round-1')
    assert.equal(rt.qiaoMemberInitiator('g-seat'), undefined)
  } finally {
    await stop()
  }
})

test('deniedLines: the real 2 hours, in English too; the group line carries nothing of the card', () => {
  const what = { zh: '在这台电脑上运行命令：python secret.py', en: 'Run a command on this computer: python secret.py' }
  const zh = deniedLines({ member: { name: '张莉' }, room: '自动化', bot: '小巧', what, expired: true, hours: 2 })
  assert.equal(zh.group, '@张莉 这一步没做成：需要群主在电脑上授权，2 小时内没人确认，已经过期了。')
  assert.match(zh.chat, /secret\.py/)
  const en = deniedLines({ member: { name: 'Li' }, room: 'Ops', bot: 'Q', what, expired: false, hours: 2, english: true })
  assert.equal(en.group, '@Li This step was not done: it needs the group owner\'s approval on their computer, and the owner did not allow it.')
  assert.doesNotMatch(en.group + zh.group, /secret/)
})

test('§19.8 follow-up: a group line the post cap dropped is not told to the Bot as told', async () => {
  const { call, rt, gate, stop } = start()
  try {
    const { say } = await setup(call, rt)
    const said = listen(rt)
    rt.postToRoom = async (room, sender, text) => { said.group.push({ text }); return false }
    say({ who: '王总', by: HU, text: '跑' })
    const refused = gate(exec('bash', { command: 'make' }, 'c1'), go)
    rt.answerApproval((await until(() => rt.approvalsView()[0])).id, 'reject')
    const result = await refused
    assert.equal(result.kind, 'deny')
    assert.equal(said.group.length, 1)
    assert.doesNotMatch(result.reason, /already told/)
    assert.match(result.reason, /Say in the group what was not done/)
  } finally {
    await stop()
  }
})

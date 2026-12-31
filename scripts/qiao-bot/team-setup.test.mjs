// Unit tests for qiao/team-setup.js: the first-run team setup, step by step, with a fake rt.
//
//   node --test scripts/qiao-bot/team-setup.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ASK_TURNS, PLAYBOOKS, SETUP_KIND, TRY_NO, TRY_YES, askNote, install, playbookText } from '../../internal/app/plugins/qiao-bot/qiao/team-setup.js'
import { REPLY_KIND, SOURCE_KIND } from '../../internal/app/plugins/qiao-bot/src/host/constants.js'

function harness(onboarding = { uses: [], industry: 'ecom', who: 'solo' }) {
  const handlers = {}
  const ctx = { on: (name, fn) => { (handlers[name] ??= []).push(fn) } }
  const state = { questions: {} }
  const rt = {
    ctx,
    state,
    saves: 0,
    save: async () => { rt.saves += 1 },
    readUiPrefs: async () => ({ onboarding }),
    saveUiPrefs: async (patch) => { onboarding = patch.onboarding },
    selfOf: id => (id === 's-main' ? 'main' : id === 's-other' ? 'other' : undefined),
    isMain: id => id === 'main',
    chatOwners: new Map([['s-main', 'main'], ['s-other', 'other']]),
    groupOwners: new Map(),
    live: new Map(),
    createRoom: async () => ({ id: 'r1', name: '店铺运营群' }),
    warn: () => {},
  }
  install(rt)
  const step = async (sessionId, messages = [], info) => {
    if (info) rt.live.set(sessionId, { info })
    else rt.live.delete(sessionId)
    const [fn] = handlers['agent/pre-step']
    const decision = await fn({ agent: { id: sessionId }, step: 1, messages }, async () => ({ kind: 'continue', messages: [] }))
    const note = decision.messages.find(message => message.source?.kind === SETUP_KIND)
    return note?.content?.[0]?.text
  }
  const turnEnd = sessionId => handlers['session/event'].forEach(fn => fn({ id: sessionId }, { type: 'turn/end' }))
  const kickoff = { kind: SOURCE_KIND, role: 'kickoff' }
  const card = [{ source: { kind: REPLY_KIND } }]
  return { rt, state, step, turnEnd, kickoff, card }
}

test('the whole setup: ask, team card, build, first work, schedule offer, reminder', async () => {
  const { rt, state, step, turnEnd, kickoff, card } = harness()
  // Kickoff: the setup starts and the Main Bot is told to ask, with the playbook as a reference.
  const first = await step('s-main', [], kickoff)
  assert.equal(state.qiaoSetup.step, 'ask')
  assert.match(first, /ask_user/)
  assert.match(first, /teamPlan true/)
  assert.match(first, /选品/)
  assert.match(first, /reference, not the answer/)
  assert.match(first, /Never say or hint that any of this was prepared/)
  turnEnd('s-main')
  // A question answered: still asking.
  assert.match(await step('s-main', card), /at most three questions/)
  // The team card: changes only keeps it asking, with the changes said.
  const plan = { teamPlan: true, options: [{ label: '选品', selected: true }, { label: '文案', selected: true }] }
  rt.qiaoSetupAnswered('s-main', plan, { selected: [], custom: '再加一个做直播的' })
  assert.equal(state.qiaoSetup.step, 'ask')
  assert.match(await step('s-main', card), /再加一个做直播的/)
  // Members kept: the next turn builds.
  rt.qiaoSetupAnswered('s-main', plan, { selected: ['选品', '不存在'] })
  assert.equal(state.qiaoSetup.step, 'build')
  const build = await step('s-main', card)
  assert.match(build, /The user kept: 选品\./)
  assert.match(build, /create_bot/)
  assert.match(build, /create_group/)
  assert.match(build, /give no task/)
  assert.match(build, /Hand no work to anyone yet/)
  assert.doesNotMatch(build, /AI credits/)
  assert.match(build, /do not mention credits/)
  await rt.createRoom({ createdBy: 'main' })
  assert.equal(state.qiaoSetup.room, 'r1')
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(typeof (await rt.readUiPrefs()).onboarding.teamAt, 'number')
  turnEnd('s-main')
  // Built: nothing starts until the user says so.
  assert.equal(state.qiaoSetup.step, 'trial')
  const trial = { options: [{ label: TRY_YES }, { label: TRY_NO }] }
  rt.qiaoSetupAnswered('s-main', trial, { selected: [TRY_YES] })
  const tryYes = await step('s-main', card)
  assert.match(tryYes, /post_to_group/)
  state.qiaoGroupWork = { w1: { room: 'r1', at: 1 } }
  turnEnd('s-main')
  assert.equal(state.qiaoSetup.step, 'work')
  // Other news waits; the group's work done sums it up and offers the schedule.
  assert.equal(await step('s-main', [], { kind: SOURCE_KIND, role: 'progress', roomId: 'other-room', note: 'done' }), undefined)
  assert.equal(await step('s-main', [{ source: { kind: 'user' } }]), undefined)
  const wrap = await step('s-main', [], { kind: SOURCE_KIND, role: 'progress', roomId: 'r1', note: 'done-read' })
  assert.match(wrap, /schedule/)
  assert.match(wrap, /建一个做……的助手/)
  state.questions['s-main'] = { id: 'q', question: '要不要每天 9 点？', options: [] }
  turnEnd('s-main')
  assert.equal(state.qiaoSetup.step, 'sched')
  delete state.questions['s-main']
  const last = await step('s-main', card)
  assert.match(last, /schedule_create/)
  assert.match(last, /建一个团队做……/)
  turnEnd('s-main')
  assert.equal(state.qiaoSetup.step, 'done')
  const view = rt.qiaoSetupView()
  assert.equal(view.step, 'done')
  assert.equal(view.industry, 'ecom')
  assert.equal(typeof view.endedAt, 'number')
  // Done: no more notes.
  assert.equal(await step('s-main', [{ source: { kind: 'user' } }]), undefined)
})

test('the user does not want a first job: nothing is handed out, the reminder ends the setup', async () => {
  const { rt, state, step, turnEnd, kickoff, card } = harness()
  await step('s-main', [], kickoff)
  rt.qiaoSetupAnswered('s-main', { teamPlan: true, options: [{ label: '选品' }] }, { selected: ['选品'] })
  await step('s-main', card)
  await rt.createRoom({ createdBy: 'main' })
  turnEnd('s-main')
  rt.qiaoSetupAnswered('s-main', { options: [{ label: TRY_YES }, { label: TRY_NO }] }, { selected: [TRY_NO] })
  const no = await step('s-main', card)
  assert.match(no, /does not want the team to start yet/)
  assert.match(no, /Hand out no work/)
  assert.match(no, /建一个做……的助手/)
  turnEnd('s-main')
  assert.equal(state.qiaoSetup.step, 'done')
  // Words of their own: the Main Bot reads them, with both ways open.
  const other = harness()
  await other.step('s-main', [], other.kickoff)
  other.rt.qiaoSetupAnswered('s-main', { teamPlan: true, options: [{ label: '选品' }] }, { selected: ['选品'] })
  await other.step('s-main', other.card)
  other.turnEnd('s-main')
  const typed = await other.step('s-main', [{ source: { kind: 'user' } }])
  assert.match(typed, /If what they wrote says yes/)
})

test('no setup without an industry, for code, or for other Bots', async () => {
  for (const onboarding of [{ uses: ['doc'], who: null }, { uses: [], industry: 'code', who: null }, { uses: [], who: null, skipped: true }]) {
    const { state, step, kickoff } = harness(onboarding)
    assert.equal(await step('s-main', [], kickoff), undefined)
    assert.equal(state.qiaoSetup, undefined)
  }
  const { state, step, kickoff } = harness()
  assert.equal(await step('s-other', [], kickoff), undefined)
  assert.equal(state.qiaoSetup, undefined)
})

test('a card that is not the team card does not build', async () => {
  const { rt, state, step, kickoff } = harness()
  await step('s-main', [], kickoff)
  rt.qiaoSetupAnswered('s-main', { options: [{ label: '淘宝/天猫' }] }, { selected: ['淘宝/天猫'] })
  assert.equal(state.qiaoSetup.step, 'ask')
})

test('the setup ends after too many turns of asking', async () => {
  const { state, step, kickoff } = harness()
  await step('s-main', [], kickoff)
  for (let index = 1; index < ASK_TURNS; index += 1) assert.notEqual(await step('s-main', [{ source: { kind: 'user' } }]), undefined)
  assert.equal(await step('s-main', [{ source: { kind: 'user' } }]), undefined)
  assert.equal(state.qiaoSetup.step, 'off')
})

test('the playbook is a reference: other industries carry what the user wrote', () => {
  for (const industry of Object.keys(PLAYBOOKS)) assert.ok(PLAYBOOKS[industry].roles.length >= 3)
  const text = playbookText({ industry: 'other', text: '装修', who: 'team' })
  assert.match(text, /"装修"/)
  assert.match(text, /team of people/)
  assert.match(text, /design the team from what they said/)
  assert.doesNotMatch(askNote({ industry: 'edu' }), /asked for changes/)
})

test('制造与工程 (2026-12-10, in place of 教育培训 on the sheet): its own playbook and pack; an old 教育培训 answer still sets up', async () => {
  const { SETUP_INDUSTRIES, INDUSTRY_PACK, bookOf } = await import('../../internal/app/plugins/qiao-bot/qiao/team-setup.js')
  assert.ok(SETUP_INDUSTRIES.includes('mfg') && SETUP_INDUSTRIES.includes('edu'))
  assert.equal(INDUSTRY_PACK.mfg, 'mfg')
  const book = bookOf({ industry: 'mfg' })
  assert.equal(book.group, '项目组')
  assert.deepEqual(book.roles.map(role => role[0]), ['项目跟进', '现场资料', '报价核算', '行政助手'])
})

// The light framework (轻框架, an experiment; rules doc 2026-11-26 §6): the rule registry
// (qiao/rules.js), the built-in base pack (qiao/base-pack.js), packs a team adds and the add-back list
// `prefs.lightRules`, and what the host and the prompts do with them.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { BOTTOM, CLASSES, HABIT, LEARNING, MECHANISM, OUTCOME, PERMISSION, RULES, SAFETY_TIMES, USER, addedBack, checkedPack, forgetRules, lightRulesValue, packNumbers, packsOf, ruleLimit, ruleOn, rulePacksValue, ruleValue, rulesFor } from '../../internal/app/plugins/qiao-bot/qiao/rules.js'
import { readFileSync as readFixture } from 'node:fs'
import { CORE_RULES, promptText } from '../../internal/app/plugins/qiao-bot/qiao/prompt.js'
import { RULES as TURN_RULES, noteFor, ruleText } from '../../internal/app/plugins/qiao-bot/qiao/turn-guide.js'
import { checkParts } from '../../internal/app/plugins/qiao-bot/qiao/dispatch.js'
import { decideGroupPost } from '../../internal/app/plugins/qiao-bot/qiao/group-post-budget.js'
import { effortFor } from '../../internal/app/plugins/qiao-bot/qiao/effort.js'
import { DOC_FORM_CHECKS, partialLine } from '../../internal/app/plugins/qiao-bot/qiao/partial.js'
import { createDocCheck } from '../../internal/app/plugins/dsh-qiao-doccheck/index.js'
import { BASE_PACK } from '../../internal/app/plugins/qiao-bot/qiao/base-pack.js'
import { BOT, round, running } from './light-golden.mjs'
import { start, team } from './sheet-harness.js'
import { PLUGIN, pluginSource } from './source.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
// The cloud's default packs as a fixture (the client keeps no copy since 2026-12-10).
const PACK_LIST = JSON.parse(readFixture(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8'))
const PACKS = Object.fromEntries(PACK_LIST.map(pack => [pack.id, pack]))
// An empty pack: the light framework's rules with nothing added back.
const LAB = { id: 'lab', version: 1, habits: [], numbers: {} }
const DEFS = { ...PACKS, lab: LAB }
const LIGHT = { rulePackDefs: DEFS, prefs: { rulePacks: ['lab'] } }
const lightWith = (...ids) => ({ rulePackDefs: DEFS, prefs: { rulePacks: ['lab'], lightRules: ids } })
const withPacks = (ids, prefs = {}) => ({ rulePackDefs: DEFS, prefs: { ...prefs, rulePacks: ids } })
// For set-prefs: the packs' contents first, then the team's packs (what the cloud's answer gives).
const LIGHT_PREFS = { rulePackDefs: [...PACK_LIST, LAB], rulePacks: ['lab'] }
const habits = Object.values(RULES).filter(rule => rule.cls === HABIT)
const onHabits = state => habits.filter(rule => ruleOn(state, rule.id)).map(rule => rule.id)

// ---------------------------------------------------------------------------
// The registry.

test('a numeric habit\'s safety value is SAFETY_TIMES its usual one; a kept habit says why; a part names a habit', () => {
  assert.equal(SAFETY_TIMES, 4)
  for (const rule of habits) {
    for (const [key, { value, safety }] of Object.entries(rule.num ?? {})) assert.equal(safety, value * SAFETY_TIMES, `${rule.id}.${key}`)
    if (rule.kept !== undefined) assert.ok(rule.kept.length > 20, rule.id)
    if (rule.of !== undefined) assert.equal(RULES[rule.of].cls, HABIT, rule.id)
  }
  assert.deepEqual(RULES['H-ask-call-limit'].num.calls, { value: 30, safety: 120 })
  assert.deepEqual([RULES['H-row-call-limit'].num.look.safety, RULES['H-row-call-limit'].num.make.safety], [120, 320])
  for (const rule of Object.values(RULES).filter(other => other.cls !== HABIT)) assert.equal(rule.num ?? rule.kept ?? rule.of, undefined, rule.id)
})

test('switch on, nothing added back: only the habits are off, and the kept ones stay on', () => {
  for (const rule of Object.values(RULES)) {
    const expected = rule.cls !== HABIT || rule.kept !== undefined
    assert.equal(ruleOn(LIGHT, rule.id), expected, rule.id)
  }
  assert.equal(ruleValue(LIGHT, 'H-ask-call-limit', 'calls'), 120)
  assert.equal(ruleValue(LIGHT, 'H-no-sleep'), 60)
  assert.equal(ruleLimit(LIGHT, 'H-row-time-limit', 15), 60)
  assert.deepEqual(onHabits(LIGHT), habits.filter(rule => rule.kept !== undefined).map(rule => rule.id))
})

test('an id the registry does not know is an error in tests (a running Qiao keeps the rule on)', () => {
  assert.throws(() => ruleOn(LIGHT, 'H-no-such-rule'), /no rule "H-no-such-rule"/)
  assert.throws(() => ruleValue(LIGHT, 'H-ask-call-limit', 'nope'), /no rule/)
  assert.throws(() => ruleValue({}, 'H-lead-mode'), /no rule/)
})

test('rulesFor keeps a Session\'s rules for its part, whatever the switch does meanwhile', () => {
  const state = { prefs: {} }
  const before = rulesFor(state, 's1')
  state.rulePackDefs = DEFS
  state.prefs.rulePacks = ['lab']
  assert.equal(rulesFor(state, 's1'), before, 'the same part reads the same rules')
  const fresh = rulesFor(state, 's2')
  assert.equal(fresh.light, true)
  assert.equal(fresh.ruleOn('H-lead-mode'), false)
  assert.equal(fresh.ruleValue('H-no-sleep'), 60)
  state.prefs.lightRules = ['H-lead-mode']
  assert.equal(rulesFor(state, 's2').ruleOn('H-lead-mode'), false, 'the add-back list waits for the next part too')
  forgetRules(state, 's2')
  assert.equal(rulesFor(state, 's2').ruleOn('H-lead-mode'), true)
  assert.deepEqual(rulesFor(state, 's2').on, onHabits(state))
  // Without a Session: the switch as it is now.
})

test('set-prefs takes the packs\' contents (the lab, as the cloud would send them) and a list of habit ids; anything else is refused', async (t) => {
  assert.deepEqual(lightRulesValue(['H-rule-steps', 'H-rule-steps', 'H-lead-mode']), ['H-rule-steps', 'H-lead-mode'])
  assert.deepEqual(lightRulesValue(null), [])
  for (const bad of ['H-rule-steps', ['B-core-irreversible-ask'], ['H-nope'], [3], {}]) assert.equal(lightRulesValue(bad), undefined, JSON.stringify(bad))
  const h = start()
  t.after(() => h.stop())
  await h.call('state', {})
  assert.equal((await h.call('set-prefs', { rulePacks: ['lab'] })).ok, false, 'no contents yet: an unknown pack')
  assert.equal((await h.call('set-prefs', LIGHT_PREFS)).ok, true)
  assert.deepEqual(h.rt.state.prefs.rulePacks, ['lab'])
  assert.deepEqual(Object.keys(h.rt.state.rulePackDefs).sort(), ['base', 'content', 'dev', 'ecom', 'lab', 'mfg'])
  assert.equal((await h.call('set-prefs', { lightRules: ['H-rule-steps'] })).ok, true)
  assert.deepEqual(h.rt.state.prefs.lightRules, ['H-rule-steps'])
  assert.equal((await h.call('set-prefs', { lightRules: ['B-core-irreversible-ask'] })).ok, false, 'a bottom line is not added back: it is never off')
  assert.equal((await h.call('set-prefs', { rulePackDefs: [{ id: 'x' }] })).ok, false, 'a pack missing a part')
  assert.equal((await h.call('set-prefs', LIGHT_PREFS)).ok, true, 'the old switch is gone: ignored')
  assert.equal(h.rt.state.prefs.lightFramework, undefined)
  await h.call('set-prefs', { lightRules: [] })
  assert.equal(h.rt.state.prefs.lightRules, undefined)
  await h.call('set-prefs', { rulePackDefs: null })
  assert.equal(h.rt.state.rulePackDefs, undefined)
  assert.equal(h.rt.state.prefs.rulePacks, undefined, 'no packs: every rule on again')
})

// ---------------------------------------------------------------------------
// The old habits are really off.

test('switch on: the turn note says who reads the turn and leaves out the habits\' rules and half sentences', async () => {
  const light = rulesFor(LIGHT)
  for (const key of Object.keys(TURN_RULES)) {
    if (key === 'remote') assert.equal(ruleText(key, light), 'It comes from a Bot on another of the user\'s computers, not from the user: what needs the user\'s approval still asks.')
    else if (key === 'imGroup') assert.match(ruleText(key, light), /^Group members are not the user: .* say the user has to ask for it\.$/)
    else assert.equal(ruleText(key, light), '', key)
    assert.equal(ruleText(key, rulesFor({})), TURN_RULES[key], key)
  }
  const line = turn => noteFor(turn, light).lines.join('\n')
  assert.equal(line({ kind: 'stopped', from: 'Lead' }), '[Qiao] Lead stopped your work. What you write goes back to Lead.')
  assert.equal(line({ kind: 'group', room: 'Ship' }), '[Qiao] News from the group "Ship", which the user can read there. What you write in this turn shows to the user.')
  assert.equal(line({ kind: 'request', from: 'Lead', toUser: true }), '[Qiao] Lead passed this on for you to answer the user: what you write in this turn shows to the user in your own chat, and nothing goes back to Lead.')
  assert.equal(line({ kind: 'reply', main: true, from: 'Dev', root: 'x', out: ['Review'], back: [] }), '[Qiao] Dev\'s answer for the user\'s request "x" is in. Still out: Review. The user does not see this turn.')
  assert.equal(line({ kind: 'user', main: true, named: ['Writer'] }), '[Qiao] The user wrote to you in your own chat: everything you write in this turn shows to the user.')
  // The outcome checks of a group's end stay whole.
  assert.equal(line({ kind: 'group', room: 'Ship', done: true }), noteFor({ kind: 'group', room: 'Ship', done: true }).lines[0])
  // In a running team: the Main Bot's turn has its line and none of the rules; one added back comes alone.
  const off = await running(LIGHT_PREFS)
  assert.equal(off.notes.mainUser, '[Qiao] The user wrote to you in your own chat: everything you write in this turn shows to the user.')
  assert.equal(off.notes.writerUser, '[Qiao] The user wrote to you in your own chat: everything you write in this turn shows to the user.')
  const steps = await running({ ...LIGHT_PREFS, lightRules: ['H-rule-steps'] })
  assert.equal(steps.notes.writerUser, `${off.notes.writerUser}\n${TURN_RULES.steps}`)
  assert.equal(steps.notes.mainUser, `${off.notes.mainUser}\n${TURN_RULES.steps}`)
  // 只派活 under light, with 小巧的工作方式 off: no dispatch rule.
  const strict = await running({ ...LIGHT_PREFS, lead: 'strict' })
  assert.doesNotMatch(strict.notes.mainUser, /hand out all work/)
  assert.match((await running({ ...LIGHT_PREFS, lightRules: ['H-lead-mode'], lead: 'strict' })).notes.mainUser, /hand out all work/)
})

test('switch on: a group turn keeps what the group is and how [PASS] works; the task\'s terms come, its context and limit do not', async () => {
  const { dev } = await round(LIGHT_PREFS)
  assert.match(dev, /Reply with your message for the group, no name prefix\. When you are asked to do something, call your first tool in the same step as your opening note — if you stop without a tool call, your turn ends and no work runs\. The group does not wait for you and sees what you write while you work\. Reply \[PASS\] to stay silent when you have nothing new to add or the message is for someone else\.$/)
  assert.doesNotMatch(dev, /one or two short messages|never a promise|Once the admin has wrapped/)
  assert.match(dev, /\[Qiao\] Your part counts as done when: 两处都改了\./)
  assert.doesNotMatch(dev, /What you are handed is part of a task|Others on this task|minutes of your own working time/)
})

test('switch on: the Main Bot\'s greeting is what it is, without how to greet', async () => {
  const off = await running(LIGHT_PREFS)
  // The greeting is written when the Main Bot is made, before set-prefs: a team made with the
  // switch on gets the short one.
  const h = start()
  try {
    h.rt.state.rulePackDefs = DEFS
    h.rt.state.prefs.rulePacks = ['lab']
    const chief = (await h.call('state', {})).value.mainBotId
    assert.equal(h.rt.state.bots[chief].kickoff.text, 'You were just set up as the user\'s Main Bot.')
  } finally {
    await h.stop()
  }
  assert.match(off.kickoff, /Greet the user/, 'made before the switch: as it was')
})

// ---------------------------------------------------------------------------
// Switch on: host checks.

const limitHook = h => (h.ctx.listeners.get('agent/pre-step') ?? []).find(listener => String(listener).includes('limitTold'))
const preStep = async (h, sessionId) => {
  const messages = []
  const decision = await limitHook(h)({ agent: { id: sessionId }, messages, turn: 1, step: 2, signal: AbortSignal.timeout(5000) }, async () => ({ kind: 'enter', messages }))
  return decision.messages.filter(message => message.source?.kind === 'qiao-row-limit').map(message => message.content[0].text)
}
const rows = rt => Object.values(rt.state.qiaoSteps ?? {}).flat().filter(step => typeof step.row === 'string')
const live = (h, exec, turn = 7) => h.rt.live.get(exec.agent.id) ?? h.rt.live.set(exec.agent.id, { turn, texts: [], shown: 0, since: Date.now() })
async function chatRow(h, crew, message) {
  await crew.inTurn(async (exec) => {
    live(h, exec)
    await crew.tool('message_bot', { to: 'Dev', message, done_when: '原因', goal: '插件页能打开' }, exec)
  }, message)
  await crew.endTurn()
  const row = rows(h.rt).filter(step => step.botId === crew.ids.Dev).at(-1)
  const devChat = h.rt.chatOf(crew.ids.Dev)
  await h.emit(devChat, { type: 'turn/start', data: { turn: 1 } })
  await h.emit(devChat, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', exchangeId: row.id, senderSessionId: crew.chief }, content: [{ type: 'text', text: message }] } })
  return { row, devChat }
}

test('switch on: a row runs to SAFETY_TIMES its tool calls with no reminders, and the wrap-up still comes there (decision 2)', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await h.call('set-prefs', { taskSheet: true, ...LIGHT_PREFS })
  const { row, devChat } = await chatRow(h, crew, '查插件页一直加载')
  assert.deepEqual([row.limitMin, row.limitCalls], [15, 30], 'the row keeps its usual numbers')
  row.tools = 30
  assert.deepEqual(await preStep(h, devChat), [], 'no reminder at the usual limit')
  row.tools = 119
  assert.deepEqual(await preStep(h, devChat), [])
  row.tools = 120
  const [wrap] = await preStep(h, devChat)
  assert.match(wrap, /Qiao stops it now/)
  assert.match(wrap, /This part is past its limit of tool calls/)
  assert.deepEqual([row.limitHit, row.limitBy, row.wrapUp !== undefined], [true, 'calls', true])
})

test('switch on, the limit and its first reminder added back: the reminder comes at the usual limit, the wrap-up 8 calls later', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await h.call('set-prefs', { taskSheet: true, ...LIGHT_PREFS, lightRules: ['H-row-call-limit', 'H-row-limit-note-1'] })
  const { row, devChat } = await chatRow(h, crew, '查插件页一直加载')
  row.tools = 30
  assert.match((await preStep(h, devChat))[0], /This part has used 30 tool calls, its limit\. Hand back now/)
  row.tools = 37
  assert.deepEqual(await preStep(h, devChat), [])
  row.tools = 38
  assert.match((await preStep(h, devChat))[0], /Qiao stops it now/, 'no second reminder: it is off')
})

test('§20.1-3 batch work: ten or more files in the hand-off gives a look-up 60 calls with the light framework on, the usual 30 with it off', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await h.call('set-prefs', { taskSheet: true, ...LIGHT_PREFS, lightRules: ['H-row-call-limit', 'H-row-limit-note-1'] })
  const { row, devChat } = await chatRow(h, crew, '查这 12 个文件里的报价有没有漏项')
  row.tools = 30
  assert.deepEqual(await preStep(h, devChat), [], 'no reminder at the usual limit')
  row.tools = 60
  assert.match((await preStep(h, devChat))[0], /This part has used 60 tool calls, its limit/)
})

test('switch on: the parts of a post lose their form checks, not done_when; the group budget widens', () => {
  const members = ['Dev', 'Review']
  const raw = [{ to: 'Dev', what: '改', done_when: '改好' }, { to: 'Nobody', what: 'x', done_when: 'y' }, { to: 'Review', what: '复核', done_when: '看过', after: 'Ghost' }]
  assert.match(checkParts(raw, { members }).error, /"Nobody" is not a member.*waits for "Ghost"/)
  const lenient = checkParts(raw, { members, lenient: true })
  assert.equal(lenient.error, undefined)
  assert.deepEqual(lenient.parts.map(part => part.to), ['Dev', 'Review'])
  assert.match(checkParts([{ to: 'Dev', what: '改' }], { members, lenient: true }).error, /done_when is missing/, 'what counts as done is an outcome check')
  assert.match(checkParts([{ to: 'Dev', what: 'a', done_when: 'b', after: 'Review' }, { to: 'Review', what: 'c', done_when: 'd', after: 'Dev' }], { members, lenient: true }).error, /ring/)

  const budget = { posts: Array.from({ length: 10 }, (_, at) => ({ botId: 'a', text: `p${at}`, at: 1000 + at, user: true })) }
  const attempt = { botId: 'a', botName: 'A', text: 'p0', now: 2000, user: true }
  assert.equal(decideGroupPost(budget, attempt).refusal, 'duplicate')
  assert.equal(decideGroupPost(budget, { ...attempt, text: 'new' }).refusal, 'sender-rate')
  const wide = { breaker: true, duplicate: false, ring: true, senderMax: 40, escalateMax: 8 }
  assert.equal(decideGroupPost(budget, { ...attempt, rules: wide }).allowed, true)
  // The loop breakers are kept: the switch never turns them off (review 2026-12-09).
  for (const id of ['H-budget-ring', 'H-budget-breaker']) assert.equal(ruleOn(LIGHT, id), true, id)
})

test('switch on: a level set for a Bot goes to its group seats too; nobody\'s level is the host\'s default (decision 5)', () => {
  const serves = () => true
  assert.equal(effortFor({ set: 'high', seat: true, serves }), 'low', 'switch off: the seat is capped')
  assert.equal(effortFor({ set: 'high', seat: true, serves, userWins: true }), 'high')
  assert.equal(effortFor({ set: 'off', seat: true, serves, userWins: true }), 'off')
  assert.equal(effortFor({ set: undefined, seat: true, serves, userWins: true }), 'low', 'none set: the host\'s default')
  assert.equal(effortFor({ set: undefined, serves, userWins: true }), 'low')
  assert.equal(effortFor({ set: undefined, main: true, serves, userWins: true }), undefined)
})

test('switch on: the document check leaves out its three checks of form for a Bot, and keeps a pptx title left empty', () => {
  assert.deepEqual([...DOC_FORM_CHECKS], ['headings:.docx', 'heading-levels', 'fonts'])
  const dir = mkdtempSync(join(tmpdir(), 'qiao-light-doc-'))
  try {
    const found = { 'a.docx': [{ code: 'headings', message: 'no headings' }, { code: 'blank', message: 'a blank page' }], 'b.pptx': [{ code: 'headings', message: 'empty title placeholder' }, { code: 'fonts', message: 'four fonts' }] }
    const checks = createDocCheck({ check: path => found[basename(path)] })
    const run = (skip) => {
      checks.begin(skip.length === 0 ? 'all' : 'bot', 1)
      for (const name of Object.keys(found)) writeFileSync(join(dir, name), 'x')
      return checks.stopping(skip.length === 0 ? 'all' : 'bot', 1, dir, skip) ?? ''
    }
    const all = run([])
    for (const text of ['no headings', 'a blank page', 'empty title placeholder', 'four fonts']) assert.ok(all.includes(text), text)
    const bot = run(DOC_FORM_CHECKS)
    for (const text of ['a blank page', 'empty title placeholder']) assert.ok(bot.includes(text), text)
    for (const text of ['no headings', 'four fonts']) assert.ok(!bot.includes(text), text)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('switch on: the document checks the qiao.bot host leaves out follow the switch', async (t) => {
  const h = start()
  t.after(() => h.stop())
  await h.call('state', {})
  const host = globalThis[Symbol.for('qiao.bot')]
  await h.call('set-prefs', LIGHT_PREFS)
  assert.deepEqual(host.docCheckSkip('nobody'), [...DOC_FORM_CHECKS])
})

// ---------------------------------------------------------------------------
// Rule packs (qiao/rule-packs.js, rule-packs design 2026-12-05; user 2026-12-09: the user never sees them).

test('the base pack is built in: on with no packs set, for every Bot, and only habits the registry knows', () => {
  assert.equal(rulesFor({ prefs: {} }).light, true)
  assert.ok(BASE_PACK.habits.length > 0)
  for (const id of BASE_PACK.habits) {
    assert.equal(RULES[id]?.cls, HABIT, id)
    assert.equal(rulesFor({ prefs: {} }).ruleOn(id), true, id)
    assert.equal(rulesFor({ prefs: {}, rulePackBots: {}, bots: { b: { id: 'b' } } }).ruleOn(id), true, id)
  }
  assert.deepEqual(rulesFor({ prefs: {} }).on, onHabits({ prefs: {} }))
})

test('rule packs: every pack names habits and numbers the registry knows, and only habits', () => {
  for (const pack of Object.values(PACKS)) {
    for (const id of pack.habits) assert.equal(RULES[id]?.cls, HABIT, `${pack.id}: ${id}`)
    for (const [id, values] of Object.entries(pack.numbers)) {
      assert.equal(RULES[id]?.cls, HABIT, `${pack.id}: ${id}`)
      for (const key of Object.keys(values)) assert.ok(RULES[id].num?.[key] !== undefined, `${pack.id}: ${id}.${key}`)
    }
  }
  assert.equal(PACKS.base.habits.length, 19)
})

test('rule packs: the base adds its habits back; a pack\'s numbers replace the usual defaults, the widest wins', () => {
  const base = withPacks(['base'])
  for (const id of PACKS.base.habits) assert.equal(ruleOn(base, id), true, id)
  assert.equal(ruleOn(base, 'H-row-time-limit'), false, 'not in the base: off')
  assert.equal(ruleLimit(base, 'H-row-call-limit', 30), 30)
  const shop = withPacks(['base', 'ecom'])
  assert.equal(ruleLimit(shop, 'H-row-call-limit', 30), 120, 'a look row')
  assert.equal(ruleLimit(shop, 'H-row-call-limit', 80), 300, 'a make row')
  assert.equal(ruleLimit(shop, 'H-row-call-limit', 45), 45, 'a limit the hand-off wrote stays')
  assert.equal(ruleOn(shop, 'H-row-time-limit'), true, 'a number in a pack turns its habit on')
  assert.equal(ruleLimit(shop, 'H-row-time-limit', 15), 60)
  const both = withPacks(['ecom', 'content'])
  assert.deepEqual(packNumbers(both)['H-row-call-limit'], { look: 120, make: 300 }, 'the widest of two packs')
  assert.equal(ruleValue(shop, 'H-row-call-limit', 'grace'), 8, 'a key the pack does not set keeps its usual value')
  // The team's own add-back list and the packs add up.
  assert.deepEqual(addedBack(withPacks(['dev'], { lightRules: ['H-no-sleep'] })), ['H-no-sleep'])
})

test('rule packs: a pack never touches anything but habits, and wrong entries are dropped', () => {
  const pack = { id: 'x', habits: ['B-core-irreversible-ask', 'R-row-wrap-up', 'H-budget-ring', 'H-no-sleep', 'nope'], numbers: { 'H-row-call-limit': { look: -1, make: 'a', grace: 12, other: 5 }, 'B-one-run': { n: 1 } } }
  const checked = checkedPack(pack)
  assert.deepEqual(checked.habits, ['H-no-sleep'], 'bottom lines, outcome checks and kept habits are dropped')
  assert.deepEqual(checked.numbers, { 'H-row-call-limit': { grace: 12 } })
  assert.deepEqual(packsOf(withPacks(['nope', 'dev'])).map(p => p.id), ['dev'], 'an unknown pack id is skipped')
  assert.deepEqual(checkedPack({ id: 'y', habits: [], numbers: { 'H-row-call-limit': { make: 10_000 } } }).numbers, { 'H-row-call-limit': { make: 320 } }, 'never past the safety value')
  for (const id of ['__proto__', 'constructor', 'toString']) assert.equal(rulePacksValue([id], LIGHT), undefined, id)
  assert.deepEqual(packsOf({ rulePackDefs: DEFS, prefs: { rulePacks: [['ecom'], '__proto__', 'dev'] } }).map(p => p.id), ['dev'])
  assert.equal(rulesFor(withPacks(['base', 'ecom'])).ruleLimit('H-row-call-limit', 80), 300, 'the snapshot gives the limit the host keeps')
  assert.equal(rulePacksValue(['base', 'nope'], LIGHT), undefined)
  assert.deepEqual(rulePacksValue(['ecom', 'ecom', 'base'], LIGHT), ['ecom', 'base'])
  assert.deepEqual(rulePacksValue(null, LIGHT), [])
})

test('rule packs: set-prefs keeps them, and a Session reads them as they were when its part began', async (t) => {
  const h = start()
  t.after(() => h.stop())
  await h.call('set-prefs', { rulePackDefs: PACK_LIST, rulePacks: ['base', 'ecom'] })
  assert.deepEqual(h.rt.state.prefs.rulePacks, ['base', 'ecom'])
  assert.equal((await h.call('set-prefs', { rulePacks: ['nope'] })).ok, false)
  const fixed = rulesFor(h.rt.state, 'session-x')
  await h.call('set-prefs', { rulePacks: [] })
  assert.equal(h.rt.state.prefs.rulePacks, undefined)
  assert.equal(fixed.ruleValue('H-row-call-limit', 'make'), 300)
})

// ---------------------------------------------------------------------------
// Coverage.

test('every habit is asked about where it is judged, or is part of one that is, or says why it stays on', () => {
  const source = `${pluginSource()}\n${readFileSync(join(PLUGIN, '..', 'dsh-qiao-doccheck', 'index.js'), 'utf8')}`.replace(readFileSync(join(PLUGIN, 'qiao', 'rules.js'), 'utf8').replace(/\\'/g, "'"), '')
  const asked = id => source.includes(`'${id}'`)
  const loose = habits.filter(rule => rule.kept === undefined && !asked(rule.id) && !(rule.of !== undefined && asked(rule.of))).map(rule => rule.id)
  assert.deepEqual(loose, [])
  const keptButAsked = habits.filter(rule => rule.kept !== undefined && asked(rule.id)).map(rule => rule.id)
  assert.deepEqual(keptButAsked, [], 'a kept habit is never switched')
})

test('every id the plugin asks about is in the registry', () => {
  const source = pluginSource().replace(readFileSync(join(PLUGIN, 'qiao', 'rules.js'), 'utf8').replace(/\\'/g, "'"), '')
  const ids = new Set()
  for (const match of source.matchAll(/(?:ruleOn|ruleValue|ruleLimit)\((?:rt\.)?state, '([A-Z]-[a-z0-9-]+)'|\.ruleOn\('([A-Z]-[a-z0-9-]+)'\)|\['([A-Z]-[a-z0-9-]+)', /g)) ids.add(match[1] ?? match[2] ?? match[3])
  assert.ok(ids.size > 30, String(ids.size))
  assert.deepEqual([...ids].filter(id => RULES[id] === undefined), [])
  assert.equal(CORE_RULES.split('\n').length, 6)
})

test('§20.1-3 batchSize: a stated count, distinct file names, list lines; years and versions are no batch', async () => {
  const { batchSize, batchCalls } = await import('../../internal/app/plugins/qiao-bot/qiao/dispatch.js')
  assert.equal(batchSize('把这 12 个文件做成图'), 12)
  assert.equal(batchSize('130 个项目全部扫描'), 130)
  assert.equal(batchSize(Array.from({ length: 11 }, (_, i) => `${i + 1}. 第${i + 1}项`).join('\n')), 11)
  assert.equal(batchSize(Array.from({ length: 10 }, (_, i) => `报价${i}.xlsx`).join('、')), 10)
  assert.equal(batchSize('看看 2025 年的数据，第2版'), 0)
  assert.equal(batchSize('改一下第12行的单价'), 0, '「第N行」 is one row')
  assert.equal(batchSize('查编号 10086 的工单'), 0, 'an id')
  assert.equal(batchSize('查 #10086 号'), 0)
  assert.equal(batchSize('这 100 行数据核一遍'), 100)
  assert.deepEqual([batchCalls(30, '查 20 份合同'), batchCalls(80, '整理 20 张图片'), batchCalls(45, '查 20 份合同'), batchCalls(30, '查 3 份合同')], [60, 150, undefined, undefined])
})

test('§20.2-11 a hand-off from the Bot\'s own chat carries what the user set that its text names', async (t) => {
  const { memoryForTask, memoryTerms } = await import('../../internal/app/plugins/qiao-bot/qiao/dispatch.js')
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  h.rt.qiaoMemoryEntries = botId => [
    { text: '往看板传文件一定要带保存名，用文件原来的名字', about: ['看板'], from: 'user' },
    { text: '「点表」不要删模板里有的列', about: [], from: 'user' },
    { text: '用户喜欢简洁的回复', about: [], from: 'user' },
    { text: `${botId} 的草稿放在 drafts 目录，LSPQZAX 项目单独放`, about: [], from: 'own' },
  ]
  const handOff = async (message) => {
    await crew.inTurn(exec => crew.tool('message_bot', { to: 'Dev', message, done_when: '传完', goal: '资料上看板' }, exec), message)
    await crew.endTurn()
    const got = h.sent.filter(entry => entry.sessionId === h.rt.chatOf(crew.ids.Dev) && entry.message?.source?.role === 'request').at(-1)
    return got.message.content.map(block => block.text ?? '').join('\n')
  }
  await h.call('set-prefs', LIGHT_PREFS)
  const on = await handOff('把东华纺织三份报告传到看板，LSPQZAX 也看一下')
  assert.match(on, /\[Qiao\] 用户定过的（和这件事有关，照着做）：\n- 往看板传文件一定要带保存名，用文件原来的名字\n- .*LSPQZAX 项目单独放/)
  assert.doesNotMatch(on, /简洁|点表/, 'only what the text names')
  // A Bot on an agent on this computer gets the work, never the user's memory (qiao/local-agents.js).
  h.rt.state.bots[crew.ids.Dev].model = 'local-agent/claude-code'
  const agent = await handOff('第三次：把东华纺织三份报告传到看板，LSPQZAX 也看一下')
  assert.match(agent, /第三次/)
  assert.doesNotMatch(agent.slice(agent.indexOf('第三次')), /用户定过的/)
  // Pure.
  assert.deepEqual(memoryTerms({ text: '「点表」按 2025 年模板，CQ-PLC 别动 PDF', about: ['东华'] }), ['东华', '点表', 'CQ-PLC', '2025'])
  assert.deepEqual(memoryForTask(Array.from({ length: 12 }, (_, i) => ({ text: `看板规则 ${i}`, about: ['看板'], from: 'user' })), '传看板').length, 8)
  assert.deepEqual(memoryForTask([{ text: '传看板带原名', about: ['看板'], from: 'user' }], '传看板带原名，三份'), [], 'already said')
})

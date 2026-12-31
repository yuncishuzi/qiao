// Rule packs on top of the built-in base one: what is taken, and what each Bot reads.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answerOf, extrasOf } from '../../internal/app/plugins/qiao-bot/qiao/pack-extras.js'
import { RULES, SAFETY_TIMES, botPackIds, forBot, packChecks, packOutward, packOutwardTools, packTeam, packsOf, ruleLimit, setSessionBot, packNumbers, ruleOn, rulePacksValue, rulesFor, ruleValue } from '../../internal/app/plugins/qiao-bot/qiao/rules.js'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
// The cloud's default packs as a fixture (the client keeps no copy since 2026-12-10).
const PACKS = Object.fromEntries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8')).map(pack => [pack.id, pack]))

const bots = {
  b2: { id: 'b2', name: '比价助理', role: '比价', instructions: '抓京东和拼多多的价', createdAt: 1, model: 'm', capabilities: [] },
  b1: { id: 'b1', name: '小巧', role: '帮你安排', instructions: '', createdAt: 2 },
}
const cloud = {
  team: ['base', 'ecom'],
  bots: { b2: ['base', 'ecom'], b1: ['base'] },
  packs: [
    { id: 'base', version: 2, habits: ['H-lead-mode'], numbers: {} },
    { id: 'ecom', version: 1, habits: [], numbers: { 'H-row-call-limit': { look: 120, make: 300 } } },
  ],
}

test('answer: every id of the team and of each Bot comes with its pack, or nothing is taken', () => {
  assert.deepEqual(answerOf(cloud).ids, ['base', 'ecom'])
  assert.deepEqual(answerOf(cloud).bots, { b2: ['base', 'ecom'], b1: ['base'] })
  assert.equal(answerOf({ ...cloud, packs: [cloud.packs[0]] }), undefined)
  assert.equal(answerOf({ ...cloud, bots: { b2: ['shop9'] } }), undefined, 'a Bot\'s pack without contents')
  assert.equal(answerOf({ ...cloud, bots: ['base'] }), undefined)
  assert.equal(answerOf({ ...cloud, team: ['base'], bots: { b2: ['base', 'ecom'] } }), undefined, 'a Bot\'s pack the team does not have')
  assert.equal(answerOf({ team: 'base', bots: {}, packs: [] }), undefined)
  assert.equal(answerOf({ team: [], bots: {}, packs: [{ id: '__proto__' }] }), undefined)
  assert.equal(answerOf(null), undefined)
  assert.deepEqual(answerOf({ team: [], bots: {}, packs: [] }), { ids: [], bots: {}, defs: {} })
  // A pack missing a part refuses the whole answer, never an empty pack in place of a good one.
  assert.equal(answerOf({ team: ['base'], bots: {}, packs: [{ id: 'base' }] }), undefined)
  assert.equal(answerOf({ team: ['base'], bots: {}, packs: [{ id: 'base', version: 1, habits: null, numbers: {} }] }), undefined)
  assert.equal(answerOf({ team: ['base'], bots: {}, packs: [{ id: 'base', version: 1, habits: [1], numbers: {} }] }), undefined)
  assert.equal(answerOf({ team: ['base'], bots: {}, packs: [{ id: 'base', version: 1, habits: [], numbers: [] }] }), undefined)
})


test('cloud packs: the only ones the host knows, still only habits within the safety value', () => {
  const state = {
    prefs: { rulePacks: ['base', 'ecom', 'shop2'] },
    rulePackDefs: {
      base: { id: 'base', version: 9, habits: ['H-lead-mode', 'B-never-exist', 'H-budget-ring'], numbers: {} },
      shop2: { id: 'shop2', version: 1, habits: [], numbers: { 'H-row-call-limit': { look: 1e9 } } },
    },
  }
  const ids = packsOf(state).map(pack => pack.id)
  assert.deepEqual(ids, ['base', 'shop2'], 'ecom: no contents from the cloud, so unknown (no copy in the client)')
  assert.deepEqual(packsOf(state)[0].habits, ['H-lead-mode'], 'not a habit, or a kept one: dropped')
  assert.equal(ruleOn(state, 'H-lead-mode'), true)
  assert.equal(ruleOn(state, 'H-kickoff-plain'), false, 'what the cloud base lists, nothing else')
  const safety = RULES['H-row-call-limit'].num.look.safety
  assert.equal(packNumbers(state)['H-row-call-limit'].look, safety, 'a cloud number never past the safety value')
  assert.equal(ruleValue(state, 'H-row-call-limit', 'look'), safety)
  assert.deepEqual(rulePacksValue(['shop2'], state), ['shop2'])
  assert.equal(rulePacksValue(['shop2']), undefined, 'without the cloud copy shop2 is unknown')
  assert.equal(ruleOn({ prefs: { rulePacks: ['base'] } }, 'H-kickoff-plain'), true, 'no contents at all: every rule on (the fallback)')
})

test('a Session keeps the pack contents it started with', () => {
  const state = { prefs: { rulePacks: ['base'] }, rulePackDefs: { base: { id: 'base', version: 1, habits: ['H-lead-mode'], numbers: {} } } }
  const before = rulesFor(state, 's1')
  assert.equal(before.ruleOn('H-lead-mode'), true)
  state.rulePackDefs = { base: { id: 'base', version: 2, habits: ['H-kickoff-plain'], numbers: {} } }
  assert.equal(rulesFor(state, 's1').ruleOn('H-lead-mode'), true, 'same Session: old contents')
  assert.equal(rulesFor(state, 's1').ruleOn('H-kickoff-plain'), false)
  assert.equal(rulesFor(state, 's2').ruleOn('H-kickoff-plain'), true, 'next Session: new contents')
})

const team = { ask: ['卖哪些商品'], roles: [['数据采集', '抓价', '每天', '抓一遍']], group: '店铺运营群', repeat: '每天 9 点' }
const v2 = { id: 'ecom', version: 2, habits: [], numbers: {}, outward: { scripts: ['set-budget', '改价'], label: '改店铺后台' }, checks: [{ when: ['抓'], text: '格数对上' }], team }

test('second-version parts: each kept only in shape, a bad one dropped alone', () => {
  assert.deepEqual(extrasOf(v2), { outward: v2.outward, checks: v2.checks, team })
  const bad = extrasOf({ ...v2, outward: { scripts: ['rm -rf'], label: 'x' }, checks: [{ when: [], text: 'x' }], team: { ...team, roles: [['a', 'b']] } })
  assert.deepEqual(bad, {})
  const answer = answerOf({ team: ['ecom'], bots: {}, packs: [{ ...v2, outward: { scripts: 'set-budget', label: 'x' } }] })
  assert.equal(answer.defs.ecom.outward, undefined, 'a bad part does not refuse the answer')
  assert.deepEqual(answer.defs.ecom.checks, v2.checks)
})

test('pack outward, checks and team: from the team\'s packs', () => {
  const state = { prefs: { rulePacks: ['base', 'ecom'] }, rulePackDefs: { base: PACKS.base, ecom: v2 } }
  assert.deepEqual(packOutward(state), [{ word: 'set-budget', label: '改店铺后台' }, { word: '改价', label: '改店铺后台' }])
  assert.deepEqual(packChecks(state), [...PACKS.base.checks, ...v2.checks])
  assert.deepEqual(packTeam(state, 'ecom'), team)
  assert.equal(packTeam(state, 'content'), undefined)
})

test('pack checks reach acceptance only for parts whose words name that kind of work', async () => {
  const { packChecksFor, acceptRequest } = await import('../../internal/app/plugins/qiao-bot/qiao/acceptance.js')
  const checks = [{ when: ['抓'], text: '格数对上' }, { when: ['文案'], text: '没有极限词' }]
  assert.deepEqual(packChecksFor({ ask: '抓一遍今天的价格', doneWhen: '表里三款都有价' }, checks), ['格数对上'])
  assert.deepEqual(packChecksFor({ ask: '写周报' }, checks), [])
  const row = { id: 'P1', who: '采集', what: '抓价', doneWhen: '有表', row: 'returned', result: 'ok' }
  const plain = acceptRequest({ asks: [{ who: 'user', text: '抓价' }], rows: [row] })
  assert.ok(!plain.includes('Also checked'), 'no pack checks: the request is as before')
  assert.ok(acceptRequest({ asks: [{ who: 'user', text: '抓价' }], rows: [{ ...row, checks: ['格数对上'] }] }).includes('Also checked for this kind of work (skip it when it does not fit this part): "格数对上"'))
})

test('team template: the pack\'s replaces the built-in playbook; none, as before', async () => {
  const { bookOf, playbookText, PLAYBOOKS } = await import('../../internal/app/plugins/qiao-bot/qiao/team-setup.js')
  const setup = { industry: 'ecom', who: 'solo' }
  assert.equal(bookOf(setup, undefined), PLAYBOOKS.ecom)
  const text = playbookText(setup, team)
  assert.ok(text.includes('数据采集') && text.includes('店铺运营群') && text.includes('卖哪些商品'))
  assert.equal(playbookText(setup), playbookText(setup, undefined))
})

test('a pack-listed script: the card says it with the pack\'s words', async () => {
  const { cardText } = await import('../../internal/app/plugins/qiao-bot/qiao/outward.js')
  const card = cardText({ kind: 'publish', label: '改店铺后台', script: 'set-budget.sh', refs: ['C', '500'], objects: ['C', '500'] }, '投放助理')
  assert.equal(card.zh, '投放助理要改店铺后台：C 500。发出去以后收不回。')
  const plain = cardText({ kind: 'publish', script: 'publish.sh', refs: ['01.md'], objects: ['/w/01.md'] }, '发布助理')
  assert.ok(!plain.zh.includes('改店铺后台'))
})

test('the default packs\' second-version parts all pass the check (none dropped silently)', () => {
  for (const pack of Object.values(PACKS)) {
    const kept = extrasOf(pack)
    for (const part of ['outward', 'checks', 'team']) if (pack[part] !== undefined) assert.ok(kept[part] !== undefined, `${pack.id}.${part}`)
  }
})

test('review: a pack-listed script never takes the fast "asked" path', async () => {
  const { fastVerdict } = await import('../../internal/app/plugins/qiao-bot/qiao/outward.js')
  const said = [{ text: '发版吧，都发出去' }]
  assert.equal(fastVerdict(said, { kind: 'release', label: '改店铺后台', what: 'the release script set-price.sh', refs: [] }), undefined)
})

test('per Bot (§13): each Bot reads its own packs; a Bot the match has not seen gets the base pack; no per-Bot table, the team\'s', () => {
  const state = {
    prefs: { rulePacks: ['base', 'dev', 'content'] },
    rulePackDefs: { base: PACKS.base, dev: PACKS.dev, content: PACKS.content },
    rulePackBots: { coder: ['base', 'dev'], editor: ['base', 'content'] },
  }
  assert.deepEqual(botPackIds(state, 'coder'), ['base', 'dev'])
  assert.deepEqual(botPackIds(state, 'newbie'), ['base'])
  assert.equal(botPackIds(state, undefined), undefined)
  assert.equal(botPackIds({ prefs: state.prefs }, 'coder'), undefined, 'the lab\'s team packs: every Bot has them')
  const look = RULES['H-row-call-limit'].num.look.value
  const make = RULES['H-row-call-limit'].num.make.value
  assert.equal(ruleLimit(forBot(state, 'coder'), 'H-row-call-limit', make), make, 'the coder is not widened by the content pack')
  assert.equal(ruleLimit(forBot(state, 'editor'), 'H-row-call-limit', make), 200, 'the editor gets the content pack\'s make')
  assert.equal(ruleLimit(forBot(state, 'editor'), 'H-row-call-limit', look), 40)
  assert.equal(ruleLimit(state, 'H-row-call-limit', make), make, 'a read with no Bot named: only what every Bot has (review 2026-12-10)')
  assert.equal(ruleLimit({ rulePackDefs: state.rulePackDefs, prefs: state.prefs }, 'H-row-call-limit', make), 200, 'no per-Bot table (the lab): the team\'s, widest')
  assert.deepEqual(packOutward({ ...state, rulePackDefs: { content: { id: 'content', version: 1, habits: [], numbers: {}, outward: { scripts: ['delete-post'], label: '删作品' } } } }).map(entry => entry.word), ['delete-post'], 'the irreversible list: the team\'s together')
  // A Session's rules are its Bot's.
  setSessionBot(sessionId => ({ 'chat-coder': 'coder', 'chat-editor': 'editor' })[sessionId])
  try {
    assert.equal(rulesFor(state, 'chat-coder').ruleLimit('H-row-call-limit', make), make)
    assert.equal(rulesFor(state, 'chat-editor').ruleLimit('H-row-call-limit', make), 200)
  } finally {
    setSessionBot(undefined)
  }
})

test('§15 (两者取宽): a row\'s numbers are the widest of its Bot\'s packs and of the packs its work words name', async () => {
  const { forRow, rowPacksHit } = await import('../../internal/app/plugins/qiao-bot/qiao/rules.js')
  const state = {
    prefs: { rulePacks: ['base', 'dev', 'content'] },
    rulePackDefs: { base: PACKS.base, dev: PACKS.dev, content: PACKS.content },
    rulePackBots: { coder: ['base', 'dev'], editor: ['base', 'content'] },
  }
  const make = RULES['H-row-call-limit'].num.make.value
  assert.deepEqual(rowPacksHit(state, '把采访剪辑成 30 秒'), ['content'])
  assert.equal(ruleLimit(forRow(state, { botId: 'coder', ask: '修一下脚本报错' }), 'H-row-call-limit', make), make, 'the coder\'s own work: its own numbers')
  assert.equal(ruleLimit(forRow(state, { botId: 'coder', ask: '把采访剪辑成 30 秒' }), 'H-row-call-limit', make), 200, 'the coder cutting a video: the content pack\'s')
  assert.equal(ruleLimit(forRow(state, { botId: 'editor', ask: '整理一下文件名' }), 'H-row-call-limit', make), 200, 'the editor keeps its own, whatever the work')
  assert.equal(forRow({ prefs: state.prefs, rulePackDefs: state.rulePackDefs }, { botId: 'coder', ask: 'x' }).prefs.rulePacks.length, 3, 'no per-Bot table: the team\'s')
})

test('§15 review: each number is worked out on its own and the wider kept; paths and names are no work words', async () => {
  const { rowLimit, rowPacksHit } = await import('../../internal/app/plugins/qiao-bot/qiao/rules.js')
  const state = {
    bots: { coder: { id: 'coder', name: '阿哲' }, editor: { id: 'editor', name: '剪辑师' } },
    prefs: { rulePacks: ['base', 'dev', 'ecom', 'content'] },
    rulePackDefs: { base: PACKS.base, dev: PACKS.dev, ecom: PACKS.ecom, content: PACKS.content },
    rulePackBots: { coder: ['base', 'dev'], editor: ['base', 'content'] },
  }
  const step = minutes => ({ botId: 'coder', ask: '比价一下三家店', limitMin: minutes })
  // The coder's own time limit is off (safety: n × 4); ecom's number would turn it on and narrow it.
  for (const n of [15, 30, 45]) assert.equal(rowLimit(state, step(n), 'H-row-time-limit', n), n * SAFETY_TIMES, `${n} minutes: never narrower than its own`)
  assert.deepEqual(rowPacksHit(state, '素材在 /Users/a/videos/ 里，做完交给剪辑师，修一下脚本'), ['dev'], 'the path and the name are taken out')
  assert.deepEqual(rowPacksHit(state, '把/tmp/a.mp4剪辑成30秒'), ['content'], 'a work word right after a path stays')
  assert.deepEqual(rowPacksHit({ ...state, rulePackDefs: { ...state.rulePackDefs, content: { ...PACKS.content, rowWords: ['图'] } } }, '看图'), [], 'a one-character word does not count')
  assert.equal(rowLimit(state, { botId: 'coder', ask: '把采访剪辑成 30 秒' }, 'H-row-call-limit', 80, true), 80, 'a Main Bot\'s row keeps its own')
})

test('pack outward tools: one pack gating every call wins over another gating the confirm step only (second review 3)', () => {
  const a = { id: 'pa', version: 1, habits: [], numbers: {}, outward: { scripts: [], tools: ['xy:confirm'], label: 'A' } }
  const b = { id: 'pb', version: 1, habits: [], numbers: {}, outward: { scripts: [], tools: ['xy'], label: 'B' } }
  assert.deepEqual(packOutwardTools({ prefs: { rulePacks: ['base', 'pa', 'pb'] }, rulePackDefs: { base: PACKS.base, pa: a, pb: b } }), [{ tool: 'xy', label: 'A' }])
})

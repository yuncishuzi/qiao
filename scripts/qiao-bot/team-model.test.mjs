// Unit tests for qiao/team-model.js: the team's default model (团队默认模型), Bots that follow it,
// a picked model that stops following, and a deleted custom service.
//
//   node --test scripts/qiao-bot/team-model.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TEAM_MODEL, install, teamRefOf } from '../../internal/app/plugins/qiao-bot/qiao/team-model.js'

const BASE = 'my-first/base'
const OWN = 'my-relay/m-1'
const PRO = 'qiao/deepseek-v4-pro'

function fakeRuntime({ served = [BASE, PRO, OWN], bots } = {}) {
  const calls = []
  let next = 0
  const rt = {
    state: {
      prefs: {},
      bots: bots ?? {
        main: { id: 'main', name: '小巧', model: BASE, followsTeam: true },
        writer: { id: 'writer', name: '小满', model: PRO },
      },
    },
    saves: 0,
    async save() { rt.saves += 1 },
    async load() {},
    async bootstrap() {},
    async catalog() { return served.map(ref => ({ ref })) },
    cachedCatalog: () => served.map(ref => ({ ref })),
    cachedDefault: () => served[0],
    async defaultModel() { return served[0] },
    async resolveModel(ref) {
      if (!served.includes(ref)) throw new Error(`Unknown model ${ref}`)
      return ref
    },
    botOf: id => rt.state.bots[id],
    async createBot(options) {
      calls.push(['create', options])
      const id = `b${next += 1}`
      rt.state.bots[id] = { id, name: options.name, ...(options.model ? { model: options.model } : {}) }
      return { ...rt.state.bots[id] }
    },
    async updateBot(id, patch) {
      calls.push(['update', id, patch])
      if (patch.model !== undefined) rt.state.bots[id].model = patch.model
      return { ...rt.state.bots[id] }
    },
    warn() {},
  }
  install(rt)
  return { rt, calls }
}

test('teamRefOf: the chosen model when served, else the default', () => {
  assert.equal(teamRefOf(OWN, new Set([OWN, BASE]), BASE), OWN)
  assert.equal(teamRefOf(OWN, new Set([BASE]), BASE), BASE)
  assert.equal(teamRefOf(undefined, new Set([PRO]), PRO), PRO)
})

test('changing the team model moves the following Bots (thinking level cleared), not the others', async () => {
  const { rt, calls } = fakeRuntime()
  await rt.bootstrap()
  await rt.qiaoSetTeamModel(OWN)
  assert.equal(rt.state.prefs.teamModel, OWN)
  assert.equal(rt.state.bots.main.model, OWN)
  assert.equal(rt.state.bots.main.followsTeam, true, 'moved by the team, still following')
  assert.equal(rt.state.bots.writer.model, PRO)
  assert.deepEqual(calls.filter(c => c[0] === 'update').map(c => [c[1], c[2].model, c[2].effort]), [['main', OWN, null]])
  assert.equal(rt.qiaoTeamModelRef(), OWN)
  await rt.qiaoSetTeamModel(null)
  assert.equal(rt.state.prefs.teamModel, undefined, 'the default is stored as none')
  assert.equal(rt.state.bots.main.model, BASE)
  await assert.rejects(rt.qiaoSetTeamModel('gone/model'), /Unknown model/)
})

test('new Bots: the page\'s "team", no model named, or made by a following Bot with its model → follow; a named model does not', async () => {
  const { rt } = fakeRuntime()
  await rt.bootstrap()
  await rt.qiaoSetTeamModel(OWN)
  const a = await rt.createBot({ name: 'A', model: TEAM_MODEL })
  const b = await rt.createBot({ name: 'B' })
  const c = await rt.createBot({ name: 'C', createdBy: 'main', model: OWN })
  const d = await rt.createBot({ name: 'D', model: PRO })
  assert.deepEqual([a, b, c, d].map(bot => [bot.model, bot.followsTeam === true]), [[OWN, true], [OWN, true], [OWN, true], [PRO, false]])
})

test('picking a model by name stops following; picking "team" follows again; other changes keep it', async () => {
  const { rt } = fakeRuntime()
  await rt.bootstrap()
  await rt.updateBot('main', { effort: 'high' })
  assert.equal(rt.state.bots.main.followsTeam, true)
  await rt.updateBot('main', { model: PRO })
  assert.equal(rt.state.bots.main.followsTeam, undefined)
  await rt.updateBot('main', { model: TEAM_MODEL })
  assert.equal(rt.state.bots.main.followsTeam, true)
  assert.equal(rt.state.bots.main.model, BASE)
})

test('a deleted custom service: the team model on it goes back to the default, and Bots on it follow the team', async () => {
  const { rt } = fakeRuntime({ bots: { main: { id: 'main', name: '小巧', model: OWN, followsTeam: true }, pinned: { id: 'pinned', name: '阿岚', model: OWN }, other: { id: 'other', name: '陆离', model: PRO } } })
  rt.state.prefs.teamModel = OWN
  await rt.qiaoProviderGone('my-relay')
  assert.equal(rt.state.prefs.teamModel, undefined)
  assert.deepEqual(Object.values(rt.state.bots).map(bot => [bot.id, bot.model, bot.followsTeam === true]), [['main', BASE, true], ['pinned', BASE, true], ['other', PRO, false]])
})

test('review follow-ups: same model or a quiet host change keeps following; 「跟随团队默认」 takes the model own level; changes run one at a time', async () => {
  const { rt, calls } = fakeRuntime()
  await rt.bootstrap()
  await rt.updateBot('main', { model: BASE })
  assert.equal(rt.state.bots.main.followsTeam, true, 'the same model again')
  await rt.updateBot('main', { model: PRO, qiaoQuiet: true })
  assert.equal(rt.state.bots.main.followsTeam, true, 'a cloud copy applied quietly')
  await rt.createBot({ name: 'E', model: TEAM_MODEL, effort: 'max' })
  assert.equal(calls.filter(c => c[0] === 'create').at(-1)[1].effort, null)
  await Promise.all([rt.qiaoSetTeamModel(OWN), rt.qiaoSetTeamModel(PRO)])
  assert.equal(rt.state.prefs.teamModel, PRO)
  assert.ok(Object.values(rt.state.bots).filter(bot => bot.followsTeam).every(bot => bot.model === PRO))
})

test('a service added: Bots with no model yet follow the team and get the default (waiting for it to be served); the others stay', async () => {
  const served = []
  const { rt } = fakeRuntime({ served, bots: { main: { id: 'main', name: '小巧' }, writer: { id: 'writer', name: '小满', model: PRO } } })
  const adding = rt.qiaoProviderAdded('my-relay', { waitMs: 5 })
  setTimeout(() => served.push(OWN), 12)
  await adding
  assert.deepEqual([rt.state.bots.main.model, rt.state.bots.main.followsTeam], [OWN, true])
  assert.deepEqual([rt.state.bots.writer.model, rt.state.bots.writer.followsTeam], [PRO, undefined])
})

test('a service added but never served: nothing changes', async () => {
  const { rt } = fakeRuntime({ served: [], bots: { main: { id: 'main', name: '小巧' } } })
  await rt.qiaoProviderAdded('my-relay', { tries: 2, waitMs: 1 })
  assert.deepEqual(rt.state.bots.main, { id: 'main', name: '小巧' })
})

test('a service deleted while the catalogue and the default still name it: following Bots never land on its model', async () => {
  const { rt } = fakeRuntime({ served: [OWN, BASE], bots: { main: { id: 'main', name: '小巧', model: BASE, followsTeam: true }, writer: { id: 'writer', name: '小满', model: OWN } } })
  await rt.qiaoProviderGone('my-relay')
  assert.deepEqual([rt.state.bots.main.model, rt.state.bots.writer.model], [BASE, BASE])
})

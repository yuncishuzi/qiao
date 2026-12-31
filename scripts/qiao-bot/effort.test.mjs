// The thinking level a Bot's Sessions run on (qiao/effort.js, Bot spec §39.16 思考档位).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/effort.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WORK_EFFORT, effortFor } from '../../internal/app/plugins/qiao-bot/qiao/effort.js'
import { install } from '../../internal/app/plugins/qiao-bot/src/host/models.js'

const LEVELS = { reasoning: { efforts: [{ id: 'off', name: 'Off' }, { id: 'low', name: 'Low' }, { id: 'high', name: 'High' }, { id: 'max', name: 'Max' }] } }

test('effortFor: a set level wins in the own chat; a working Bot without one gets the working level; a seat gets the working level and never more; a Main Bot without one gets none', () => {
  const serves = id => ['off', 'low', 'high', 'max'].includes(id)
  assert.equal(effortFor({ set: 'high', serves }), 'high')
  assert.equal(effortFor({ set: 'high', main: true, serves }), 'high')
  assert.equal(effortFor({ set: 'xhigh', serves }), undefined)
  assert.equal(effortFor({ serves }), WORK_EFFORT)
  assert.equal(effortFor({ main: true, serves }), undefined)
  // Seats: low whatever the Bot's own level; off stays off; a Main Bot's seat gets none.
  assert.equal(effortFor({ set: 'max', seat: true, serves }), 'low')
  assert.equal(effortFor({ seat: true, serves }), 'low')
  assert.equal(effortFor({ set: 'off', seat: true, serves }), undefined)
  assert.equal(effortFor({ set: 'high', main: true, seat: true, serves }), undefined)
  // A model without the working level (Auto declares none): nothing is sent.
  assert.equal(effortFor({ serves: () => false }), undefined)
  assert.equal(effortFor({ set: 'max', seat: true, serves: () => false }), undefined)
})

function bench({ main = [] } = {}) {
  const selected = []
  const ctx = {
    on: () => () => {},
    get: () => undefined,
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }, { id: 'plain', name: 'Plain' }],
      listModels: async id => (id === 'deepseek' ? [{ id: 'flash', name: 'flash', inputModalities: ['text'] }] : [{ id: 'auto', name: 'Auto', inputModalities: ['text'] }]),
      resolveModelInfo: async provider => (provider === 'deepseek' ? LEVELS : {}),
    },
    sessionController: { selectModel: async ({ sessionId, provider, model, reasoningEffort }) => { selected.push(`${sessionId}:${provider}/${model}${reasoningEffort === undefined ? '' : `:${reasoningEffort}`}`) } },
  }
  const seats = {}
  const rt = { ctx, state: { bots: {} }, chatOf: id => id, groupSessionsOf: id => seats[id] ?? [], isMain: id => main.includes(id), save: async () => {}, warn: () => {} }
  install(rt)
  return { rt, selected, seats }
}

test('a member works on its level in its own chat; its seats run on the level the user set', async () => {
  const { rt, selected, seats } = bench()
  seats.m1 = ['seat-1']
  const bot = { id: 'm1', model: 'deepseek/flash' }
  assert.equal(await rt.desiredEffort(bot, 'deepseek/flash'), 'low')
  await rt.applyModel(bot)
  assert.deepEqual(selected, ['m1:deepseek/flash:low', 'seat-1:deepseek/flash:low'])
  assert.equal(bot.appliedEffort, 'low')
  // A higher level the user sets goes to the own chat; the seat stays on the working level.
  bot.effort = 'max'
  await rt.applyModel(bot)
  assert.deepEqual(selected.slice(2), ['m1:deepseek/flash:max', 'seat-1:deepseek/flash:max'])
  assert.equal(await rt.seatEffort(bot, 'deepseek/flash'), 'max')
  assert.equal(bot.appliedSeatEffort, 'max')
  // Review 2026-11-26: a Bot from before this rule has its own chat right and its seats not yet:
  // the seats are brought up once, without selecting the own chat again.
  const old = { id: 'old', model: 'deepseek/flash', effort: 'high', appliedModel: 'deepseek/flash', appliedEffort: 'high' }
  seats.old = ['seat-old']
  selected.length = 0
  await rt.applyModel(old)
  assert.deepEqual(selected, ['seat-old:deepseek/flash:high'])
  assert.equal(old.appliedSeatEffort, 'high')
  await rt.applyModel(old)
  assert.equal(selected.length, 1, 'nothing more to do')
  assert.equal(await rt.seatEffort({ id: 'm2', effort: 'off' }, 'deepseek/flash'), 'off')
})

test('a member keeps the level it was given; a Main Bot without one sends none; a model without levels gets none', async () => {
  const { rt } = bench({ main: ['lead'] })
  assert.equal(await rt.desiredEffort({ id: 'm1', effort: 'max' }, 'deepseek/flash'), 'max')
  assert.equal(await rt.desiredEffort({ id: 'lead' }, 'deepseek/flash'), undefined)
  assert.equal(await rt.desiredEffort({ id: 'lead', effort: 'high' }, 'deepseek/flash'), 'high')
  assert.equal(await rt.desiredEffort({ id: 'm2' }, 'plain/x'), undefined)
})

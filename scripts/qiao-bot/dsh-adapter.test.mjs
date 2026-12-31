// The dsh adapter (internal/app/plugins/qiao-bot/src/dsh): the modules that take the new
// form when the runtime has it and the old one otherwise. Run against the runtime in QIAO_RT
// (or the one the current node belongs to).
//
//   vendor/dsh/node --test scripts/qiao-bot/dsh-adapter.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { forkAgent } from '../../internal/app/plugins/qiao-bot/src/dsh/fork.js'
import { imageBytes } from '../../internal/app/plugins/qiao-bot/src/dsh/image-target.js'
import { INCREMENTAL_PROMPT, orderAfter, placeSection, retireSection } from '../../internal/app/plugins/qiao-bot/src/dsh/system-prompt.js'
import { appendPluginRecord, pluginRecordOf } from '../../internal/app/plugins/qiao-bot/src/dsh/dsh-session-store.js'
import { dshImport } from '../../internal/app/plugins/qiao-bot/src/dsh/load.js'

test('the plugin-record API loads from whichever package this runtime has', () => {
  assert.equal(typeof appendPluginRecord, 'function')
  assert.equal(typeof pluginRecordOf, 'function')
})

test('INCREMENTAL_PROMPT follows the runtime: SystemPrompt.systemUpdates is 0.3.0 on', async () => {
  const { SystemPrompt } = await dshImport('@deepseek-ai/dsh-system-prompt')
  assert.equal(INCREMENTAL_PROMPT, typeof SystemPrompt.prototype.systemUpdates === 'function')
})

test('placeSection: just after its anchor, with an order between it and the next', () => {
  const rules = { name: 'rules', order: 3, text: 'r' }
  const sections = [{ name: 'persona', order: 1, text: 'p' }, rules, { name: 'tail', order: 4, text: 't' }]
  placeSection(sections, { name: 'mine', text: 'm', interpolate: false }, rules)
  assert.deepEqual(sections.map(s => s.name), ['persona', 'rules', 'mine', 'tail'])
  assert.equal(sections[2].order, 3.5)
  assert.equal(sections[2].interpolate, false)
  placeSection(sections, { name: 'mine', text: 'm2' }, rules)
  assert.equal(sections.filter(s => s.name === 'mine').length, 1, 'replaces the one of the same name')
  assert.equal(sections[2].text, 'm2')
  const bare = [{ name: 'a', text: 'a' }]
  placeSection(bare, { name: 'mine', text: 'm' }, undefined)
  assert.equal(bare[1].order, orderAfter(undefined), 'an order even without an anchor (0.3.0 refuses undefined)')
  assert.ok(Number.isFinite(bare[1].order))
})

test('retireSection: a retirement only on a runtime that logs the prompt by section, never beside a live one', () => {
  const sections = [{ name: 'rules', order: 3, text: 'r' }]
  retireSection(sections, { name: 'mine', text: 'no longer applies' }, sections[0])
  if (INCREMENTAL_PROMPT) {
    assert.deepEqual(sections[1], { name: 'mine', order: 3.5, text: 'no longer applies', retire: true, interpolate: false })
  } else {
    assert.equal(sections.length, 1, '0.2.2 would send a retirement as text')
  }
  const live = [{ name: 'mine', order: 1, text: 'live' }]
  retireSection(live, { name: 'mine', text: 'x' })
  assert.equal(live.length, 1)
})

test('imageBytes gives the cap under both names', () => {
  assert.deepEqual(imageBytes(1024), { maxBytes: 1024, maxImageBytes: 1024, imageTargetBytes: 1024 })
})

test('forkAgent forks in the data layer when the runtime can', async () => {
  const calls = []
  const observed = { events: [], data: { fork: async (id, options) => { calls.push(['fork', id, options]); return { id } } } }
  const scope = {
    agents: {
      createFromData: async (data, options) => { calls.push(['createFromData', data, options]); return { agent: 'a' } },
      create: () => assert.fail('the seed path is for runtimes without data.fork'),
    },
  }
  const handle = await forkAgent(scope, observed, { childId: 'c', at: 4, meta: { cwd: '/p' }, agentOptions: { model: 'm' }, setup: 's' })
  assert.deepEqual(handle, { agent: 'a' })
  assert.deepEqual(calls, [
    ['fork', 'c', { at: 4, meta: { cwd: '/p' } }],
    ['createFromData', { id: 'c' }, { mode: 'create', agentOptions: { model: 'm' }, setup: 's' }],
  ])
})

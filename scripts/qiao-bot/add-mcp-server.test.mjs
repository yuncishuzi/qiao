// add_mcp_server: Agent mode's narrow way into the capability library. It only adds a new
// local-command MCP server for every Session; the user confirms it on a card (dsh-qiao-confirm's
// qiao.confirm), and without the card it waits for Allow on the Extensions page.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/add-mcp-server.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { start } from './sheet-harness.js'
import { hiddenFor } from '../../internal/app/plugins/qiao-bot/qiao/tool-scope.js'

const CONFIRM = Symbol.for('qiao.confirm')
const EXE = '/Applications/CQAIOT Access.app/Contents/MacOS/cqaiot-access'

// A card service that answers `choice` and records what it was asked.
function withConfirm(choice) {
  const asked = []
  globalThis[CONFIRM] = { ask: async (request) => (asked.push(request), choice) }
  return asked
}

async function harness(t) {
  const h = start()
  t.after(async () => {
    delete globalThis[CONFIRM]
    await h.stop()
  })
  const add = args => h.ctx.registeredTools.get('add_mcp_server').execute(args, { agent: { id: 'plain-1', session: { id: 'plain-1', header: {} } } })
  const library = async () => (await h.call('state', {})).value.capabilities.filter(item => item.kind === 'mcp')
  return { h, add, library }
}

test('the user adds it on the card: saved for every Session and allowed, as from the Extensions page', async (t) => {
  const { add, library } = await harness(t)
  const asked = withConfirm('allow')
  const reply = await add({ name: 'cqaiot-access', command: EXE, args: ['mcp'], description: '现场设备' })
  assert.match(reply, /^Added cqaiot-access\./)
  assert.equal(asked.length, 1)
  assert.equal(asked[0].topic, 'mcp-add')
  assert.deepEqual(asked[0].fields, { name: 'cqaiot-access', command: EXE, args: 'mcp' })
  assert.equal(asked[0].agent.id, 'plain-1')
  const [item] = await library()
  assert.equal(item.name, 'cqaiot-access')
  assert.equal(item.transport, 'stdio')
  assert.equal(item.scope, 'all')
  assert.equal(item.command, EXE)
  assert.deepEqual(item.args, ['mcp'])
  assert.deepEqual(item.env, {})
  assert.equal(item.approved, true)
})

test('the user says no: nothing is saved and the agent is told not to find another way', async (t) => {
  const { add, library } = await harness(t)
  withConfirm('deny')
  const reply = await add({ name: 'context7', command: 'npx', args: ['-y', '@upstash/context7-mcp'] })
  assert.match(reply, /chose not to add context7/)
  assert.match(reply, /do not look for another way/)
  assert.deepEqual(await library(), [])
})

test('without the card service, or with no answer, it waits for Allow on the Extensions page', async (t) => {
  const { add, library } = await harness(t)
  const reply = await add({ name: 'one', command: 'one-mcp' })
  assert.match(reply, /cannot show a confirmation card/)
  assert.match(reply, /Extensions → MCP servers and click Allow on one/)
  withConfirm('timeout')
  assert.match(await add({ name: 'two', command: 'two-mcp' }), /Nobody answered the card in time/)
  const items = await library()
  assert.deepEqual(items.map(item => [item.name, item.approved, item.scope]), [['one', false, 'all'], ['two', false, 'all']])
})

test('it only adds: a taken name is refused before any card, bad input is refused', async (t) => {
  const { add, library } = await harness(t)
  const asked = withConfirm('allow')
  await add({ name: 'fs', command: 'fs-mcp' })
  asked.length = 0
  assert.match(await add({ name: 'fs', command: 'other' }), /exists already/)
  assert.equal(asked.length, 0, 'no card for a name that is taken')
  assert.equal((await library())[0].command, 'fs-mcp', 'the saved one is unchanged')
  assert.match(await add({ name: 'Bad Name', command: 'x' }), /lowercase letters/)
  assert.match(await add({ name: 'github', command: 'x' }), /reserved/)
  assert.match(await add({ name: 'ok', command: '  ' }), /Give the program/)
  assert.equal(asked.length, 0)
})

test('the tool is for Agent mode only: every Bot has it hidden', () => {
  assert.ok(hiddenFor({}).includes('add_mcp_server'))
  assert.ok(hiddenFor({ main: true, admin: true }).includes('add_mcp_server'))
})

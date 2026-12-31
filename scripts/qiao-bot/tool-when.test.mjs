// registerToolWhen: a global tool only some Agents see, now that dsh 0.3.0 dropped
// tools.register's `when` (src/dsh/tool-when.js).
//
//   vendor/dsh/node --test scripts/qiao-bot/tool-when.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { registerToolWhen } from '../../internal/app/plugins/qiao-bot/src/dsh/tool-when.js'

function fakeScope() {
  const listeners = new Map()
  const registered = []
  return {
    registered,
    emit: (name, payload) => { for (const fn of listeners.get(name) ?? []) fn(payload) },
    tools: {
      register(tool, options) {
        registered.push({ tool, options })
        return () => registered.splice(registered.findIndex(entry => entry.tool === tool), 1)
      },
    },
    on(name, fn) {
      listeners.set(name, [...listeners.get(name) ?? [], fn])
      return () => listeners.set(name, listeners.get(name).filter(other => other !== fn))
    },
  }
}

function fakeAgent(id) {
  const denied = []
  return {
    id,
    denied,
    ctx: { tools: { restrict({ deny }) { denied.push(...deny); return () => deny.forEach(name => denied.splice(denied.indexOf(name), 1)) } } },
  }
}

test('an Agent the condition rules out loses the tool, and gets it back when it turns', () => {
  const scope = fakeScope()
  const open = new Set(['a'])
  const off = registerToolWhen(scope, { name: 'search_sessions' }, ({ agent }) => open.has(agent.id))
  assert.equal(scope.registered.length, 1)
  assert.equal(typeof scope.registered[0].options.when, 'function', 'still passed for a dsh that reads it')
  const a = fakeAgent('a')
  const b = fakeAgent('b')
  scope.emit('agent/created', { agent: a })
  scope.emit('agent/created', { agent: b })
  assert.deepEqual(a.denied, [])
  assert.deepEqual(b.denied, ['search_sessions'])
  scope.emit('agent/inbox/claimed', { agent: b })
  assert.deepEqual(b.denied, ['search_sessions'], 'denied once, not again on every message')
  open.add('b')
  scope.emit('agent/inbox/claimed', { agent: b })
  assert.deepEqual(b.denied, [], 'lifted from the next message on')
  open.delete('a')
  scope.emit('agent/inbox/claimed', { agent: a })
  assert.deepEqual(a.denied, ['search_sessions'])
  off()
  assert.deepEqual(a.denied, [], 'unregistering lifts what it denied')
  assert.equal(scope.registered.length, 0)
  scope.emit('agent/inbox/claimed', { agent: b })
  assert.deepEqual(b.denied, [], 'and stops listening')
})

test('a condition that throws counts as no; a failing restrict is only reported', () => {
  const scope = fakeScope()
  const said = []
  registerToolWhen(scope, { name: 'move_to_new_project' }, () => { throw new Error('no state yet') }, message => said.push(message))
  const a = fakeAgent('a')
  scope.emit('agent/created', { agent: a })
  assert.deepEqual(a.denied, ['move_to_new_project'])
  const broken = { id: 'x', ctx: { tools: { restrict() { throw new Error('nope') } } } }
  scope.emit('agent/created', { agent: broken })
  assert.match(said[0], /move_to_new_project: nope/)
  scope.emit('agent/created', {})
})

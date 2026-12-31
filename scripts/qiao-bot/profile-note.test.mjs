// A Bot whose profile changed hears it once in each of its Sessions (qiao/profile-note.js).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install } from '../../internal/app/plugins/qiao-bot/qiao/profile-note.js'

function bench(note) {
  const hooks = []
  install({
    ctx: { on: (name, fn) => { assert.equal(name, 'agent/pre-step'); hooks.push(fn) } },
    chatOwners: new Map([['chat', 'b']]),
    groupOwners: new Map([['seat', { botId: 'b' }]]),
    botOf: id => (id === 'b' ? { id, qiaoProfileNote: note } : undefined),
  })
  const enter = { kind: 'enter', messages: [] }
  return async (id, step = 1, decision = enter) => {
    const got = await hooks[0]({ agent: { id }, step }, async () => decision)
    return (got.messages ?? []).map(message => message.content[0].text)
  }
}

test('said once per Session, at the first step, with who changed it; other Sessions hear nothing', async () => {
  const step = bench({ at: Date.now(), by: 'user', text: 'Role: 写作' })
  assert.deepEqual(await step('chat', 2), [], 'not in the middle of a turn')
  assert.deepEqual(await step('chat', 1, { kind: 'reject' }), [], 'not for a turn that does not start')
  const [text] = await step('chat')
  assert.match(text, /^\[Your profile was updated by the user — follow the latest version; no reply about it is needed\]\nRole: 写作$/)
  assert.deepEqual(await step('chat'), [])
  assert.equal((await step('seat')).length, 1, 'its seat in a group too')
  assert.deepEqual(await step('someone-else'), [])
})

test('an old change, or none, is not said', async () => {
  assert.deepEqual(await bench({ at: Date.now() - 13 * 3_600_000, by: 'user', text: 'x' })('chat'), [])
  assert.deepEqual(await bench(undefined)('chat'), [])
})

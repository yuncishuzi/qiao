// A Main Bot with full access moves a group, a Bot or the team to another folder
// without the approval its 'never' policy cannot give (qiao/team-folder.js).
//
//   node --import ./test/harness-resolve.mjs --test qiao/team-folder.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { callerHasFullAccess, install } from '../../internal/app/plugins/qiao-bot/qiao/team-folder.js'

function fakeRt(modes) {
  const asked = []
  const ctx = {
    tools: { register: () => {} },
    get: name => (name === 'sandboxPolicy' ? { resolve: ({ session } = {}) => ({ mode: modes[session?.id] ?? 'workspace-write' }) } : undefined),
  }
  const rt = { ctx, approveFolder: async (exec, request) => { asked.push([exec.agent.session.id, request.path]) } }
  install(rt)
  return { rt, asked }
}
const execOf = id => ({ agent: { session: { id } } })

test('a Bot with full access is not asked to approve a folder; others still are', async () => {
  const { rt, asked } = fakeRt({ main: 'danger-full-access', helper: 'workspace-write' })
  await rt.approveFolder(execOf('main'), { path: '/p', sessions: ['g1'] })
  assert.deepEqual(asked, [], 'full access already writes there')
  await rt.approveFolder(execOf('helper'), { path: '/p', sessions: ['g1'] })
  assert.deepEqual(asked, [['helper', '/p']])
})

test('full access is read from the calling Session only, and anything unclear asks', () => {
  const ctx = { get: () => ({ resolve: ({ session }) => ({ mode: session.id === 'a' ? 'danger-full-access' : 'read-only' }) }) }
  assert.equal(callerHasFullAccess(ctx, execOf('a')), true)
  assert.equal(callerHasFullAccess(ctx, execOf('b')), false)
  assert.equal(callerHasFullAccess(ctx, {}), false, 'no Session')
  assert.equal(callerHasFullAccess({ get: () => undefined }, execOf('a')), false, 'no sandbox policy')
  assert.equal(callerHasFullAccess({ get: () => ({ resolve: () => { throw new Error('x') } }) }, execOf('a')), false)
})

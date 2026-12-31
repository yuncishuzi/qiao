// Reading a Session's log, capabilities this computer does not have, and calls that back
// off while the server cannot be reached (daily report of 2026-11-18).
//
//   vendor/dsh/node --test scripts/qiao-bot/session-events.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expandCapabilityNames } from '../../internal/app/plugins/qiao-bot/src/host/capabilities.js'
import { failureText, outage } from '../../internal/app/plugins/qiao-bot/src/host/outage.js'
import { inspectLog } from '../../internal/app/plugins/qiao-bot/src/dsh/session-log.js'
import { sessionEvents } from '../../internal/app/plugins/qiao-bot/src/host/session-events.js'

const LOG = [{ type: 'turn/start', seq: 1 }, { type: 'turn/end', seq: 2 }]

test('dsh 0.3.0: the log comes from an observation of the Session, released after the read', async () => {
  const asked = []
  let open = 0
  const query = {
    async observeSession(sessionId, options) {
      if (this !== query) throw new TypeError('detached')
      asked.push([sessionId, options.signal instanceof AbortSignal, options.projectionMode])
      if (sessionId === 'gone') throw new Error('session "gone" not found')
      open++
      return { header: { cwd: '/w' }, events: LOG, [Symbol.dispose]: () => open-- }
    },
    inspectSession() {
      throw new Error('the 0.2 way is not taken when observeSession is there')
    },
  }
  const ctx = { get: name => (name === 'sessionQuery' ? query : undefined) }
  const events = await sessionEvents(ctx, 's1', 1000)
  assert.deepEqual(events, LOG)
  assert.notEqual(events, LOG, 'a list of its own, not the cached one')
  assert.deepEqual(asked, [['s1', true, 'none']])
  assert.equal(open, 0, 'the lease is disposed')
  assert.equal(await sessionEvents(ctx, 'gone', 1000), undefined)
  assert.equal(await inspectLog(query, 's1', session => session.header.cwd), '/w')
  assert.deepEqual(await inspectLog(query, 's1', session => session.snapshotEvents(1)), [LOG[1]], 'from a seq on')
  await assert.rejects(inspectLog(query, 's1', () => { throw new Error('boom') }), /boom/)
  assert.equal(open, 0, 'disposed when the read throws too')
})

test('dsh 0.2.2: the log comes from the session query service', async () => {
  const asked = []
  const query = {
    inspectSession(sessionId, read, signal) {
      if (this !== query) throw new TypeError('detached')
      asked.push([sessionId, signal instanceof AbortSignal])
      if (sessionId === 'gone') return Promise.reject(new Error('session "gone" not found'))
      return Promise.resolve(read({ snapshotEvents: () => LOG }))
    },
  }
  // The controller of 0.2.2 has no inspect.
  const ctx = { get: name => (name === 'sessionQuery' ? query : undefined), sessionController: { resolveAgent: async () => ({}) } }
  const events = await sessionEvents(ctx, 's1', 1000)
  assert.deepEqual(events, LOG)
  assert.notEqual(events, LOG, 'a list of its own')
  assert.deepEqual(asked, [['s1', true]])
  assert.equal(await sessionEvents(ctx, 'gone', 1000), undefined, 'a Session that is gone reads as nothing, not as a failure')
})

test('an older dsh: the controller is asked, on the controller', async () => {
  const controller = {
    inspect(sessionId) {
      if (this !== controller) throw new TypeError('detached')
      return Promise.resolve({ events: sessionId === 's1' ? LOG : 'no' })
    },
  }
  assert.deepEqual(await sessionEvents({ get: () => undefined, sessionController: controller }, 's1', 1000), LOG)
  assert.equal(await sessionEvents({ sessionController: controller }, 's2', 1000), undefined)
})

test('a host that cannot read a log says so once', async () => {
  const said = []
  const warn = (...args) => said.push(args)
  assert.equal(await sessionEvents({ get: () => undefined, sessionController: {} }, 's1', 1000, warn), undefined)
  assert.equal(await sessionEvents({ get: () => undefined, sessionController: {} }, 's2', 1000, warn), undefined)
  assert.equal(said.length, 1)
  assert.match(said[0][0], /no way to read a Session log/)
})

test('a capability this computer does not have is left out, the rest stays', () => {
  const items = {
    server: { name: 'server', kind: 'mcp' },
    guide: { name: 'guide', kind: 'skill' },
    team: { name: 'team', kind: 'pack', items: ['guide', 'elsewhere'] },
  }
  const missing = []
  assert.deepEqual(expandCapabilityNames(['douyin-ops-plan', 'server', 'team'], items, { missing }), new Set(['server', 'guide']))
  assert.deepEqual(missing, ['douyin-ops-plan', 'elsewhere'])
  assert.throws(() => expandCapabilityNames(['douyin-ops-plan'], items), /No capability named/, 'attaching one by name still refuses')
})

test('an outage is logged once and tried less and less often', () => {
  const down = outage({ baseMs: 100, maxMs: 350 })
  assert.equal(down.waiting(0), false)
  assert.equal(down.failed(1000), true, 'the first failure is the one to log')
  assert.deepEqual([down.waiting(1099), down.waiting(1100)], [true, false])
  assert.equal(down.failed(1100), false)
  assert.deepEqual([down.waiting(1299), down.waiting(1300)], [true, false])
  down.failed(1300)
  down.failed(2000)
  assert.deepEqual([down.waiting(2349), down.waiting(2350)], [true, false], 'never longer than the most')
  down.ok()
  assert.equal(down.waiting(2001), false)
  assert.equal(down.failed(3000), true, 'a new outage is logged again')
})

test('a failed call says why: the code of its cause, not the address in it', () => {
  const reset = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
  assert.equal(failureText(new TypeError('fetch failed', { cause: reset })), 'fetch failed (ECONNRESET)')
  const dns = Object.assign(new Error('getaddrinfo ENOTFOUND qiao.iyunci.cn'), { code: 'ENOTFOUND' })
  assert.equal(failureText(new TypeError('fetch failed', { cause: dns })), 'fetch failed (ENOTFOUND)')
  class ConnectTimeoutError extends Error { name = 'ConnectTimeoutError' }
  assert.equal(failureText(new TypeError('fetch failed', { cause: new ConnectTimeoutError('Connect Timeout Error (attempted address: 1.2.3.4:443)') })), 'fetch failed (ConnectTimeoutError)')
  assert.equal(failureText(new TypeError('fetch failed', { cause: new Error('other side closed') })), 'fetch failed (other side closed)')
  assert.equal(failureText(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), 'The operation was aborted due to timeout')
  assert.equal(failureText(Object.assign(new Error('read ECONNRESET'), { cause: { code: 'ECONNRESET' } })), 'read ECONNRESET', 'said once')
  assert.equal(failureText('plain'), 'plain')
})

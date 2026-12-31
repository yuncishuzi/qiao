// Input prediction for the phone (qiao/suggest-remote.js): api/bot suggest hands the transcript to
// dsh-qiao-suggest in the same dsh, honours its switch and passes on only the lines it needs.
//
//   vendor/dsh/node --test scripts/qiao-bot/suggest-remote.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install } from '../../internal/app/plugins/qiao-bot/qiao/suggest-remote.js'

function rt(host) {
  const r = {}
  install(r, { host: () => host })
  return r
}

test('the phone gets a prediction worked out on this computer', async () => {
  const seen = []
  const host = { handle: async (body) => { seen.push(body); return body.op === 'settings' ? { enabled: true } : { text: '好的，发吧' } } }
  const out = await rt(host).suggestRemote({ key: 'b1', transcript: [{ role: 'user', text: '帮我写周报' }, { role: 'assistant', text: '写好了', name: '小巧', extra: 1 }, { role: 'system', text: 'x' }] })
  assert.deepEqual(out, { text: '好的，发吧' })
  assert.deepEqual(seen.at(-1), { op: 'predict', key: 'remote:b1', transcript: [{ role: 'user', text: '帮我写周报' }, { role: 'assistant', name: '小巧', text: '写好了' }] })
})

test('switched off, not installed, or nothing to go on: no prediction', async () => {
  const off = { handle: async (body) => (body.op === 'settings' ? { enabled: false } : assert.fail('predicted while off')) }
  assert.deepEqual(await rt(off).suggestRemote({ key: 'b1', transcript: [{ role: 'assistant', text: 'hi' }] }), { text: '' })
  assert.deepEqual(await rt(undefined).suggestRemote({ key: 'b1', transcript: [{ role: 'assistant', text: 'hi' }] }), { text: '' })
  const on = { handle: async (body) => (body.op === 'settings' ? { enabled: true } : assert.fail('predicted from nothing')) }
  assert.deepEqual(await rt(on).suggestRemote({ key: 'b1', transcript: [] }), { text: '' })
})

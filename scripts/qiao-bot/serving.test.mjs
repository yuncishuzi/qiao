// Telling a job that serves from one that works towards an end (qiao/serving.js).
//
//   vendor/dsh/node --test scripts/qiao-bot/serving.test.mjs
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { test } from 'node:test'
import { portsIn, probe, servingReason, watching } from '../../internal/app/plugins/qiao-bot/qiao/serving.js'

test('the ports a server names, in what it prints and in its command', () => {
  assert.deepEqual(portsIn('Serving HTTP on 0.0.0.0 port 8765 (http://0.0.0.0:8765/) ...'), [8765])
  assert.deepEqual(portsIn('  VITE v5.0.0  ready in 300 ms\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host to expose'), [5173])
  assert.deepEqual(portsIn('Server listening on port 3000'), [3000])
  assert.deepEqual(portsIn('Listening on :4000'), [4000])
  assert.deepEqual(portsIn('ready - started server on [::]:3001, url: http://localhost:3001'), [3001])
  assert.deepEqual(portsIn('', 'python3 -m http.server 8766 --bind 127.0.0.1'), [8766])
  assert.deepEqual(portsIn('', 'npx serve -p 4173'), [4173])
  assert.deepEqual(portsIn('', 'PORT=5000 node app.js'), [5000])
  assert.deepEqual(portsIn('Compiled successfully.', 'npm run build'), [], 'no port named')
  assert.deepEqual(portsIn('GET https://registry.npmjs.org:443/react'), [], 'not a local address')
})

test('a watcher says it waits for changes', () => {
  assert.equal(watching('Found 0 errors. Watching for file changes.'), true)
  assert.equal(watching('[nodemon] waiting for changes before restart'), true)
  assert.equal(watching('vite v5 building for production...\nwatching for file changes...'), true)
  assert.equal(watching('Tests: 12 passed'), false)
})

test('a server serves when a port it names answers here; one that only names a port does not', async (t) => {
  const server = createServer(() => {})
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const { port } = server.address()
  assert.equal(await probe(port), true)
  assert.equal(await servingReason({ output: `Local: http://localhost:${port}/` }), `listening on port ${port}`)
  assert.equal(await servingReason({ output: 'Local: http://localhost:1/' }), undefined)
  assert.equal(await servingReason({ output: 'Watching for file changes.' }, async () => false), 'watching for changes')
  assert.equal(await servingReason({ output: 'Done in 3.2s' }, async () => true), undefined)
})

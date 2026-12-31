import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, existsSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DELIVERED_DIR, dayName, isTempPath, keepTempFiles, install } from '../../internal/app/plugins/qiao-bot/qiao/temp-presents.js'

// One scratch dir: <base>/tmp plays the temporary folder, <base>/bot the Bot's folder.
function scratch() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'temp-presents-')))
  const temp = join(base, 'tmp')
  const folder = join(base, 'bot')
  mkdirSync(temp)
  mkdirSync(folder)
  return { base, temp, folder, tempList: [temp] }
}

const NOW = new Date(2026, 11, 3, 15, 0).getTime()

test('dayName is the local day', () => {
  assert.equal(dayName(NOW), '2026-12-03')
})

test('isTempPath: inside a root, not a sibling with the same prefix', async () => {
  assert.equal(await isTempPath('/tmp/a.png', ['/tmp']), true)
  assert.equal(await isTempPath('/tmp', ['/tmp']), true)
  assert.equal(await isTempPath('/tmpx/a.png', ['/tmp']), false)
  assert.equal(await isTempPath('a.png', ['/tmp']), false)
})

test('a temporary file is copied into 交付文件/<day>/ and the path rewritten', async () => {
  const { temp, folder, tempList } = scratch()
  writeFileSync(join(temp, 'cut.png'), 'png-bytes')
  const kept = join(folder, 'keep.md')
  writeFileSync(kept, 'doc')
  const files = await keepTempFiles([{ path: join(temp, 'cut.png'), description: '抠图' }, { path: kept }], { folder, now: NOW, tempList })
  const copy = join(folder, DELIVERED_DIR, '2026-12-03', 'cut.png')
  assert.deepEqual(files, [{ path: copy, description: '抠图' }, { path: kept }])
  assert.equal(readFileSync(copy, 'utf8'), 'png-bytes')
})

test('nothing temporary → undefined (arguments untouched)', async () => {
  const { folder, tempList } = scratch()
  writeFileSync(join(folder, 'a.txt'), 'x')
  assert.equal(await keepTempFiles([{ path: join(folder, 'a.txt') }], { folder, tempList }), undefined)
  assert.equal(await keepTempFiles([{ path: '/no/such/file.png' }], { folder, tempList: ['/no'] }), undefined)
})

test('a relative path resolves against cwd', async () => {
  const { temp, folder, tempList } = scratch()
  writeFileSync(join(temp, 'r.png'), 'r')
  const files = await keepTempFiles([{ path: 'r.png' }], { folder, cwd: temp, now: NOW, tempList })
  assert.equal(files[0].path, join(folder, DELIVERED_DIR, '2026-12-03', 'r.png'))
})

test('the same source again reuses its copy; a changed one gets a new name', async () => {
  const { temp, folder, tempList } = scratch()
  const src = join(temp, 'shot.png')
  writeFileSync(src, 'v1')
  const copies = new Map()
  const first = await keepTempFiles([{ path: src }], { folder, now: NOW, tempList, copies })
  const again = await keepTempFiles([{ path: src }], { folder, now: NOW, tempList, copies })
  assert.equal(again[0].path, first[0].path)
  writeFileSync(src, 'v2-longer')
  utimesSync(src, new Date(NOW + 5000), new Date(NOW + 5000))
  const changed = await keepTempFiles([{ path: src }], { folder, now: NOW, tempList, copies })
  assert.equal(changed[0].path, join(folder, DELIVERED_DIR, '2026-12-03', 'shot (2).png'))
  assert.equal(readFileSync(first[0].path, 'utf8'), 'v1')
})

test('a Bot folder that is itself temporary is left alone', async () => {
  const { temp, tempList } = scratch()
  writeFileSync(join(temp, 'a.png'), 'a')
  assert.equal(await keepTempFiles([{ path: join(temp, 'a.png') }], { folder: temp, tempList }), undefined)
})

test('install: rewrites present in a Bot session only', async () => {
  const { temp, folder } = scratch()
  // The real temp roots apply here; the scratch base is under os.tmpdir(), so put the source there.
  const src = join(temp, 'p.png')
  writeFileSync(src, 'p')
  const outside = realpathSync(mkdtempSync(join(process.cwd(), '.tp-')))
  let listener
  const rt = {
    ctx: { on: (name, fn) => { if (name === 'tools/execute') listener = fn } },
    isBotSession: id => id === 'bot-s',
    sessionFolder: () => outside,
  }
  install(rt)
  const run = async (exec) => { await listener(exec, async () => exec.arguments); return exec.arguments }
  const agentExec = { name: 'present', agent: { id: 'agent-s', session: { id: 'agent-s' } }, arguments: { files: [{ path: src }] } }
  assert.equal((await run(agentExec)).files[0].path, src)
  const other = { name: 'read', agent: { id: 'bot-s', session: { id: 'bot-s' } }, arguments: { path: src } }
  assert.equal((await run(other)).path, src)
  const botExec = { name: 'present', agent: { id: 'bot-s', session: { id: 'bot-s' } }, arguments: { files: [{ path: src }] } }
  const path = (await run(botExec)).files[0].path
  assert.ok(path.startsWith(join(outside, DELIVERED_DIR)), path)
  assert.ok(existsSync(path))
  const { rmSync } = await import('node:fs')
  rmSync(outside, { recursive: true, force: true })
})

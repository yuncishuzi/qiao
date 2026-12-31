// The phone browses the computer's folders through 'folder-list' even though the desktop
// app's folder picker is the native dialog (qiao/folder-browse.js).
//
//   node --test scripts/qiao-bot/folder-browse.test.mjs
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { install, listFolders } from '../../internal/app/plugins/qiao-bot/qiao/folder-browse.js'

async function tree() {
  const root = await mkdtemp(join(tmpdir(), 'folder-browse-'))
  await mkdir(join(root, 'b-project'))
  await mkdir(join(root, 'a-notes'))
  await mkdir(join(root, '.git'))
  await writeFile(join(root, 'readme.md'), 'x')
  await symlink(join(root, 'a-notes'), join(root, 'link-to-notes'))
  await symlink(join(root, 'readme.md'), join(root, 'link-to-file'))
  return root
}

test('one level of folders: sorted, links to folders count, files do not, hidden flagged', async (t) => {
  const root = await tree()
  t.after(() => rm(root, { recursive: true, force: true }))
  const listing = await listFolders(root)
  assert.equal(listing.path, root)
  assert.deepEqual(listing.entries.map(entry => [entry.name, entry.hidden]), [['.git', true], ['a-notes', false], ['b-project', false], ['link-to-notes', false]])
  assert.equal(listing.entries[1].path, join(root, 'a-notes'))
  assert.equal(listing.truncated, false)
  assert.equal(listing.crumbs.at(-1).path, root)
  assert.equal(listing.crumbs[0].path, '/')
  assert.equal(typeof listing.home, 'string')
})

test('with files, the files come after the folders with their size; links to files count', async (t) => {
  const root = await tree()
  t.after(() => rm(root, { recursive: true, force: true }))
  const listing = await listFolders(root, undefined, { files: true })
  assert.deepEqual(listing.entries.map(entry => [entry.name, entry.file === true]), [['.git', false], ['a-notes', false], ['b-project', false], ['link-to-notes', false], ['link-to-file', true], ['readme.md', true]])
  assert.equal(listing.entries.at(-1).size, 1)
  const { rt } = fakeRt('browse')
  const viaEndpoint = await rt.folderEndpoint('folder-list', { path: root, files: true })
  assert.equal(viaEndpoint.entries.filter(entry => entry.file).length, 2, "listed here even with DSH's browse picker, which has no files")
})

test('empty path lists the home folder; relative or missing paths fail', async () => {
  const home = await listFolders('')
  assert.equal(home.path, home.home)
  await assert.rejects(listFolders('relative/path'), /full path/)
  await assert.rejects(listFolders('/no/such/folder-here'), /Cannot list/)
})

test('a long level is cut and says so', async (t) => {
  const root = await tree()
  t.after(() => rm(root, { recursive: true, force: true }))
  const listing = await listFolders(root, undefined, { max: 2 })
  assert.deepEqual(listing.entries.map(entry => entry.name), ['.git', 'a-notes'])
  assert.equal(listing.truncated, true)
})

function fakeRt(kind) {
  const calls = []
  const rt = {
    ctx: { get: name => (name === 'directoryPicker' && kind ? { capability: () => ({ kind }) } : undefined) },
    folderEndpoint: async (endpoint, body) => {
      calls.push(endpoint)
      return endpoint === 'folders' ? { team: '/t', picker: kind ?? null, folders: [] } : { upstream: body.path }
    },
  }
  install(rt)
  return { rt, calls }
}

test('with the native dialog, folder-list is answered here and folders says the phone may browse', async (t) => {
  const root = await tree()
  t.after(() => rm(root, { recursive: true, force: true }))
  const { rt, calls } = fakeRt('native')
  const listing = await rt.folderEndpoint('folder-list', { path: root })
  assert.equal(listing.path, root)
  assert.deepEqual(calls, [])
  assert.deepEqual(await rt.folderEndpoint('folders', {}), { team: '/t', picker: 'native', folders: [], browse: true })
})

test("with DSH's browse picker, folder-list stays upstream's", async () => {
  const { rt, calls } = fakeRt('browse')
  assert.deepEqual(await rt.folderEndpoint('folder-list', { path: '/x' }), { upstream: '/x' })
  assert.deepEqual(calls, ['folder-list'])
})

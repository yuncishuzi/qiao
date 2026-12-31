// A folder grant on Windows reaches the Bot's pwsh too: a revocable ACE for the Session cwd's write SID
// (qiao/folder-acl.js; kb rule-packs design §19.3-10, §19.7 F9, §19.8). The ACL calls are a fake here; the real
// ones run on Windows with scripts/qiao-bot/manual/folder-acl-windows.mjs.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/folder-acl.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { install as installGrants } from '../../internal/app/plugins/qiao-bot/qiao/grants.js'
import { ACL_FILE, aceVerdict, install, sharersOf } from '../../internal/app/plugins/qiao-bot/qiao/folder-acl.js'
import { install as installRules } from '../../internal/app/plugins/qiao-bot/qiao/approval-rules.js'

const DEFS = Object.fromEntries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8')).map(pack => [pack.id, pack]))
const T0 = Date.parse('2026-12-11T10:00:00+08:00')
const TEAM = 'D:\\Qiao\\团队'
const PLC = { kind: 'folder', dir: 'd:/plc', until: T0 + 24 * 3600_000 }
const grant = (bots, extra = {}) => ({ ...PLC, bots, id: `g-${JSON.stringify(bots)}`, ...extra })

function bench({ platform = 'win32', light = true, bots = [{ id: 'm', name: '小巧' }, { id: 'tb', name: '表格', workDir: 'D:\\Qiao\\表格' }, { id: 'sy', name: '十一' }], rooms = {}, home = mkdtempSync(join(tmpdir(), 'qiao-acl-')), fail, initiator = () => undefined, people = () => [] } = {}) {
  const handlers = []
  const effects = []
  const lines = []
  const calls = []
  let clock = T0
  const folderAcl = {
    sidOf: root => `S-1-4-${root}`,
    create: (sid) => {
      if (fail === 'create') throw new Error('ConvertStringSidToSidW failed')
      const paths = []
      calls.push(['create', sid])
      return {
        add(path) { paths.push(path); calls.push(['add', sid, path]); if (fail === 'add') throw new Error('SetNamedSecurityInfoW: Access is denied. (5)') },
        dispose() { for (const path of paths) calls.push(['revoke', sid, path]) },
      }
    },
  }
  const rt = {
    home,
    state: { workspaceId: 'w', rulePackDefs: DEFS, prefs: { rulePacks: light ? ['base', 'ecom'] : [] }, bots: Object.fromEntries(bots.map(bot => [bot.id, bot])), rooms },
    config: { now: () => clock, platform, folderAcl, folderAclStartMs: 1e9, folderAclTickMs: 1e9 },
    ctx: { on: (name, handler) => handlers.push({ name, handler }), logger: { info() {} }, effect: (fn) => { effects.push(fn()) }, workspaceRegistry: { get: () => ({ path: TEAM }) } },
    groupOwners: new Map(),
    chatOwners: new Map([['m-chat', 'm'], ['tb-chat', 'tb'], ['sy-chat', 'sy']]),
    chatOf: id => `${id}-chat`,
    live: new Map(),
    qiaoHostLine: async (sid, data) => { lines.push({ sid, text: data.text }) },
    qiaoMemberInitiator: sid => initiator(sid),
    qiaoRoomPeople: roomId => people(roomId),
    roomOf: id => rooms[id],
    qiaoTeamChanged: () => {},
    warn: () => {},
  }
  const policy = {
    registerWritableRoot: () => () => {},
    resolve: ({ session }) => ({ mode: 'workspace-write', workspaceRoot: session.header.cwd }),
  }
  rt.ctx.get = name => (name === 'sandboxPolicy' ? policy : undefined)
  installRules(rt)
  installGrants(rt)
  install(rt)
  const pre = handlers.filter(item => item.name === 'tools/pre-execute').map(item => item.handler)
  const call = async (sid, cwd) => {
    let ran = false
    for (const handler of pre) await handler({ name: 'pwsh', callId: 'x', arguments: {}, agent: { id: sid, session: { id: sid, header: { cwd } } } }, async () => { ran = true; calls.push(['next', sid]) })
    assert.equal(ran, true, 'the call always goes on')
  }
  const listed = () => { try { return JSON.parse(readFileSync(join(home, ACL_FILE), 'utf8')).entries } catch { return [] } }
  const acl = () => calls.filter(one => one[0] !== 'next')
  return { rt, calls, acl, lines, call, listed, home, tick: (ms) => { clock += ms }, done: () => rmSync(home, { recursive: true, force: true }) }
}

test('who shares a write SID: the Bots working in the folder, a group\'s members, a colleague there', () => {
  const bots = [{ id: 'a' }, { id: 'b', workDir: 'D:\\B' }, { id: 'c' }]
  assert.deepEqual(sharersOf('d:\\team', { bots, team: 'D:\\Team' }), { bots: ['a', 'c'], colleague: false }, 'case and slashes as Windows takes them')
  assert.deepEqual(sharersOf('D:\\B', { bots, team: 'D:\\Team' }).bots, ['b'])
  const rooms = [{ workDir: 'D:\\G', members: ['a', 'b'], log: [] }, { members: ['c'], log: [{ by: 'hu' }] }]
  assert.deepEqual(sharersOf('D:\\G', { bots, rooms, team: 'D:\\Team' }), { bots: ['a', 'b'], colleague: false })
  assert.equal(sharersOf('D:\\Team', { bots, rooms, team: 'D:\\Team' }).colleague, true, 'a colleague in a group whose members work in the team folder')
  assert.equal(sharersOf('$HOME', { bots }), undefined)
  const grants = [grant('*')]
  assert.deepEqual(aceVerdict({ root: 'D:\\Team', dir: 'D:\\plc', bots: ['a'] }, { grants, sharers: { bots: ['a', 'c'], colleague: false }, now: T0 }), { ok: true })
  assert.deepEqual(aceVerdict({ root: 'D:\\Team', dir: 'D:\\plc', bots: ['a'] }, { grants: [grant(['a'])], sharers: { bots: ['a', 'c'], colleague: false }, now: T0 }), { ok: false, why: 'shared', missing: ['c'] })
  assert.equal(aceVerdict({ root: 'D:\\plc', dir: 'D:\\plc\\x', bots: ['a'] }, { grants, sharers: { bots: [], colleague: false }, now: T0 }).why, 'inside', 'inside the cwd: writable already')
  assert.equal(aceVerdict({ root: 'D:\\plc\\work', dir: 'D:\\plc', bots: ['a'] }, { grants, sharers: { bots: ['a'], colleague: false }, now: T0 }).why, 'inside', 'holding the cwd: refused too')
  assert.equal(aceVerdict({ root: 'D:\\Team', dir: 'D:\\plc', bots: ['a'] }, { grants, sharers: { bots: [], colleague: true }, now: T0 }).why, 'colleague')
  assert.equal(aceVerdict({ root: 'D:\\Team', dir: 'D:\\plc', bots: ['a'] }, { grants, sharers: { bots: [], colleague: false }, on: false, now: T0 }).why, 'off')
  assert.equal(aceVerdict({ root: 'D:\\Team', dir: 'D:\\plc', bots: ['a'] }, { grants, sharers: { bots: [], colleague: false }, now: T0 + 2 * 24 * 3600_000 }).why, 'shared', 'run out')
})

test('added on a covered Bot\'s call for its Session cwd, listed first, once; taken off when the grant is taken back', async () => {
  const h = bench()
  try {
    await h.rt.qiaoSaveGrant(grant(['tb']))
    await h.call('tb-chat', 'D:\\Qiao\\表格')
    assert.deepEqual(h.acl(), [['create', 'S-1-4-D:\\Qiao\\表格'], ['add', 'S-1-4-D:\\Qiao\\表格', 'D:\\plc']], 'the SID of the Session cwd, on the granted folder')
    assert.deepEqual(h.listed().map(entry => [entry.sid, entry.root, entry.dir, entry.bots]), [['S-1-4-D:\\Qiao\\表格', 'D:\\Qiao\\表格', 'D:\\plc', ['tb']]])
    await h.call('tb-chat', 'D:\\Qiao\\表格')
    assert.equal(h.acl().length, 2, 'held: not again')
    await h.call('sy-chat', TEAM)
    assert.equal(h.acl().length, 2, 'not for a Bot without the grant')
    await h.rt.qiaoDropGrants(() => true)
    await h.rt.qiaoFolderAcl.check()
    assert.deepEqual(h.acl().at(-1), ['revoke', 'S-1-4-D:\\Qiao\\表格', 'D:\\plc'])
    assert.deepEqual(h.listed(), [])
    assert.deepEqual(h.lines, [], 'nothing said when it works')
  } finally { h.done() }
})

test('taken off when the grant runs out', async () => {
  const h = bench()
  try {
    await h.rt.qiaoSaveGrant(grant(['tb']))
    await h.call('tb-chat', 'D:\\Qiao\\表格')
    h.tick(2 * 24 * 3600_000)
    await h.rt.qiaoFolderAcl.check()
    assert.deepEqual(h.acl().at(-1), ['revoke', 'S-1-4-D:\\Qiao\\表格', 'D:\\plc'], 'run out')
    h.tick(-2 * 24 * 3600_000)
    await h.call('tb-chat', 'D:\\Qiao\\表格')
    assert.deepEqual(h.acl().at(-1), ['add', 'S-1-4-D:\\Qiao\\表格', 'D:\\plc'])
  } finally { h.done() }
})

test('at start: the list checked against the grants — kept ones put back, the rest taken off', async () => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-acl-'))
  const kept = { sid: 'S-1-4-D:\\Qiao\\表格', root: 'D:\\Qiao\\表格', dir: 'D:\\plc', bots: ['tb'], at: T0 }
  const stale = { sid: 'S-1-4-D:\\Qiao\\表格', root: 'D:\\Qiao\\表格', dir: home, bots: ['tb'], at: T0 }
  const h = bench({ home })
  try {
    await h.rt.qiaoSaveGrant(grant(['tb']))
    writeFileSync(join(home, ACL_FILE), JSON.stringify({ entries: [kept, stale] }))
    await h.rt.qiaoFolderAcl.check()
    assert.deepEqual(h.acl().filter(one => one[2] === 'D:\\plc'), [['add', kept.sid, 'D:\\plc']], 'kept: put back (one missing comes back)')
    assert.deepEqual(h.acl().filter(one => one[2] === home), [['add', stale.sid, home], ['revoke', stale.sid, home]], 'one from before the restart: taken off')
    assert.deepEqual(h.listed().map(entry => entry.dir), ['D:\\plc'])
    await h.call('tb-chat', 'D:\\Qiao\\表格')
    assert.equal(h.acl().filter(one => one[0] === 'add').length, 2, 'held after the check: not again')
  } finally { h.done() }
})

test('a shared cwd (one SID): only when every Bot working there holds the grant; else one line in the chat', async () => {
  const h = bench()
  try {
    // 小巧 and 十一 both work in the team folder: a grant to 十一 alone would let 小巧's pwsh in too.
    await h.rt.qiaoSaveGrant(grant(['sy']))
    await h.call('sy-chat', TEAM)
    await h.call('sy-chat', TEAM)
    assert.deepEqual(h.acl(), [])
    assert.equal(h.lines.length, 1, 'said once')
    assert.equal(h.lines[0].sid, 'sy-chat')
    assert.match(h.lines[0].text, /D:\\plc 的授权在命令行里还不生效：小巧也在 D:\\Qiao\\团队 里工作.*仍会弹「升级权限」/)
    await h.rt.qiaoSaveGrant(grant(['sy', 'm']))
    await h.call('sy-chat', TEAM)
    assert.deepEqual(h.acl().at(-1), ['add', `S-1-4-${TEAM}`, 'D:\\plc'], 'all of them hold it now')
    // 小巧's grant taken back: the ACE goes, 十一's alone no longer covers the folder.
    await h.rt.qiaoDropGrants(item => item.id === grant(['sy', 'm']).id)
    await h.rt.qiaoFolderAcl.check()
    assert.deepEqual(h.acl().at(-1), ['revoke', `S-1-4-${TEAM}`, 'D:\\plc'])
  } finally { h.done() }
})

test('a colleague: their work takes the cwd\'s ACEs off before it runs; a group shared with one (its share list, kept) gets none', async () => {
  const rooms = { r: { id: 'r', workDir: 'D:\\群', members: ['tb'], log: [] } }
  let started
  let sharedWith = []
  const h = bench({ rooms, initiator: () => started, people: id => (id === 'r' ? sharedWith : []) })
  try {
    await h.rt.qiaoSaveGrant(grant('*'))
    h.rt.groupOwners.set('g-tb', { botId: 'tb', roomId: 'r' })
    await h.call('g-tb', 'D:\\群')
    assert.deepEqual(h.acl().at(-1), ['add', 'S-1-4-D:\\群', 'D:\\plc'], 'the owner\'s own group, nobody else in it')
    // A colleague's message starts work there: off first, then the call.
    started = { member: 'hu', roomId: 'r' }
    await h.call('g-tb', 'D:\\群')
    assert.deepEqual(h.calls.slice(-2), [['revoke', 'S-1-4-D:\\群', 'D:\\plc'], ['next', 'g-tb']])
    // The owner again, the log long past the colleague's line: the group is kept as shared, no ACE.
    started = undefined
    await h.call('g-tb', 'D:\\群')
    assert.deepEqual(h.acl().at(-1), ['revoke', 'S-1-4-D:\\群', 'D:\\plc'])
    assert.deepEqual(JSON.parse(readFileSync(join(h.home, ACL_FILE), 'utf8')).colleagueRooms, ['r'], 'kept in the list file')
    const again = bench({ rooms, home: h.home })
    await again.rt.qiaoFolderAcl.check()
    await again.rt.qiaoSaveGrant(grant('*'))
    again.rt.groupOwners.set('g-tb', { botId: 'tb', roomId: 'r' })
    await again.call('g-tb', 'D:\\群')
    assert.deepEqual(again.acl(), [], 'after a restart too')
  } finally { h.done() }
  // Shared by the share list alone (the colleague never wrote).
  const s = bench({ rooms: { r: { id: 'r', workDir: 'D:\\群', members: ['tb'], log: [] } }, people: () => [{ account: 'hu', name: '王总', role: 'member' }] })
  try {
    await s.rt.qiaoSaveGrant(grant('*'))
    s.rt.groupOwners.set('g-tb', { botId: 'tb', roomId: 'r' })
    await s.call('g-tb', 'D:\\群')
    assert.deepEqual(s.acl(), [])
    // Another Bot working in the shared group's folder from its own chat: no ACE there either (one SID).
    s.rt.state.bots.tb.workDir = 'D:\\群'
    await s.call('tb-chat', 'D:\\群')
    assert.deepEqual(s.acl(), [])
    assert.match(s.lines.at(-1).text, /同事也在用 D:\\群 里的群/)
  } finally { s.done() }
})

test('a damaged list: kept aside as .bad (not written over), no ACE added, one line in the chat', async () => {
  const home = mkdtempSync(join(tmpdir(), 'qiao-acl-'))
  writeFileSync(join(home, ACL_FILE), '{"entries": [ {"sid": "S-1-4-1-2", "ro')
  const h = bench({ home })
  try {
    await h.rt.qiaoFolderAcl.check()
    assert.equal(readFileSync(join(home, `${ACL_FILE}.bad`), 'utf8'), '{"entries": [ {"sid": "S-1-4-1-2", "ro', 'kept as it was')
    await h.rt.qiaoSaveGrant(grant(['tb']))
    await h.call('tb-chat', 'D:\\Qiao\\表格')
    assert.deepEqual(h.acl(), [])
    assert.match(h.lines.at(-1).text, /清单坏了（已另存为 .*\.bad），先不放开.*照常弹「升级权限」/)
    await h.call('tb-chat', 'D:\\Qiao\\表格')
    assert.equal(h.lines.length, 1, 'said once')
  } finally { h.done() }
})

test('a damaged list: every ACE this run holds is taken off at once, none added after; a missing list still sees the held ones', async () => {
  const h = bench()
  try {
    await h.rt.qiaoSaveGrant(grant(['tb']))
    await h.call('tb-chat', 'D:\\Qiao\\表格')
    writeFileSync(join(h.home, ACL_FILE), 'garbage')
    await h.rt.qiaoFolderAcl.check()
    assert.deepEqual(h.acl().at(-1), ['revoke', 'S-1-4-D:\\Qiao\\表格', 'D:\\plc'], 'taken off as soon as the list reads damaged, grant still standing')
    assert.equal(readFileSync(join(h.home, `${ACL_FILE}.bad`), 'utf8'), 'garbage')
    assert.deepEqual(h.listed(), [])
    const count = h.acl().length
    await h.call('tb-chat', 'D:\\Qiao\\表格')
    assert.equal(h.acl().length, count, 'none added while the .bad file is there')
  } finally { h.done() }
  // The list file gone (removed by hand, or never written): the ACEs held are still checked against the grants.
  const g = bench()
  try {
    await g.rt.qiaoSaveGrant(grant(['tb']))
    await g.call('tb-chat', 'D:\\Qiao\\表格')
    rmSync(join(g.home, ACL_FILE), { force: true })
    await g.rt.qiaoDropGrants(() => true)
    await g.rt.qiaoFolderAcl.check()
    assert.deepEqual(g.acl().at(-1), ['revoke', 'S-1-4-D:\\Qiao\\表格', 'D:\\plc'])
  } finally { g.done() }
})

test('a failure throws nowhere: the card shows as before, one line in the chat, not tried again at once', async () => {
  for (const fail of ['add', 'create']) {
    const h = bench({ fail })
    try {
      await h.rt.qiaoSaveGrant(grant(['tb']))
      await h.call('tb-chat', 'D:\\Qiao\\表格')
      assert.equal(h.lines.length, 1, fail)
      assert.match(h.lines[0].text, /没能让 pwsh 也能写 D:\\plc（改不了这个文件夹的权限：.*），命令行写这里会照常弹「升级权限」/)
      assert.deepEqual(h.listed(), [], `${fail}: taken off the list (the half-made grant disposed)`)
      const before = h.acl().length
      await h.call('tb-chat', 'D:\\Qiao\\表格')
      assert.equal(h.acl().length, before, 'not tried again within the hour')
      assert.equal(h.lines.length, 1)
    } finally { h.done() }
  }
})

test('not on Windows: nothing installed, no ACL call', async () => {
  const h = bench({ platform: 'darwin' })
  try {
    assert.equal(h.rt.qiaoFolderAcl, undefined)
    await h.rt.qiaoSaveGrant(grant('*'))
    await h.call('tb-chat', '/Volumes/Work/表格')
    assert.deepEqual(h.acl(), [])
    assert.deepEqual(h.listed(), [])
  } finally { h.done() }
})

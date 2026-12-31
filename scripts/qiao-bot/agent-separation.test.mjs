// Agent mode lists only the user's own Sessions: the host answers no to dsh's
// remoteAccess.allows for the Bots' Sessions inside a Remote call, and drops their
// api-session events at the gateway (qiao/agent-separation.js), through the built bundle
// (dist/qiao) on fake services shaped like dsh's.
//
//   vendor/dsh/node --test scripts/qiao-bot/agent-separation.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { OWNED_FILE, sessionOfEvent, teamSessionIds, usersWorkspace, workspaceHidden } from '../../internal/app/plugins/qiao-bot/qiao/agent-separation.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '助理', model: 'deepseek/v4', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2-2', name: '阿岚', role: '市场', instructions: '', createdAt: 2, segments: [{ sessionId: 'b2', endedAt: 5 }] },
  },
  rooms: {
    r1: { id: 'r1', name: '周报群', named: true, members: ['m1', 'b2'], admin: 'm1', mode: 'everyone', sessions: { b2: 'g2' }, segments: { m1: [{ sessionId: 'g1-old', endedAt: 3 }] }, seq: 0, log: [] },
  },
  privateArchives: [{ id: 'p1', name: '老周', sessionIds: ['p1', 'p1-g'] }],
  agents: { a1: { id: 'a1', sessions: ['agent-s1'] } },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

// dsh hands out services behind cordis proxies; the object behind one is under this symbol.
const ORIGINAL = Symbol.for('cordis.original')
const proxied = target => new Proxy(target, { get: (object, key) => (key === ORIGINAL ? object : Reflect.get(object, key)) })

// What a Remote call looks like to remoteAccess (the gateway's invocation on the caller's
// context), and a call from inside the host.
const REMOTE = { ctx: { invocation: { request: { namespace: 'session', method: 'list' } } } }
const LOCAL = { ctx: {} }

function start({ team = TEAM, files = {} } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-agent-separation-'))
  if (team !== null) writeFileSync(join(home, 'state.json'), JSON.stringify(team))
  for (const [name, value] of Object.entries(files)) writeFileSync(join(home, name), JSON.stringify(value))
  return boot(home)
}

function boot(home) {
  const ctx = fakeContext()
  const access = { allows: () => true }
  const gateway = { sent: [], broadcastRemoteEvent(frame) { this.sent.push(`${frame.event} ${sessionOfEvent(frame)}`) } }
  // dsh's @ menu: every Session but the asking one, as candidates.
  const resolver = { listed: [], async remoteExportCandidates(agent) { return this.listed.filter(id => id !== agent.id).map(sessionId => ({ sessionId, mention: `@${sessionId}` })) } }
  const originals = { allows: access.allows, broadcast: gateway.broadcastRemoteEvent, candidates: resolver.remoteExportCandidates }
  const workspaces = new Map()
  const live = new Map()
  let made = 0
  Object.assign(ctx, {
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    workspaceRegistry: {
      get: id => workspaces.get(id),
      list: () => [...workspaces.values()],
      resolveByPath: async path => [...workspaces.values()].find(workspace => workspace.path === path),
      create: async (path, title) => {
        const workspace = { id: `w${workspaces.size + 1}`, path, title, sessionIds: [] }
        workspaces.set(workspace.id, workspace)
        return workspace
      },
      archiveSession: async () => {},
      archivedSessionIds: [],
    },
    // As dsh does: the new Session is announced while it is made, and the page hears of it
    // a moment later, from the gateway.
    sessionController: {
      create: async () => {
        made += 1
        const session = { id: `new-${made}`, header: {} }
        live.set(session.id, session)
        ctx.emit('session/created', session)
        await Promise.resolve()
        gateway.broadcastRemoteEvent({ event: 'api-session/added', args: [{ sessionId: session.id }] })
        return { sessionId: session.id }
      },
      resolveAgent: async sessionId => ({ agent: { session: { id: sessionId }, followup: () => {} } }),
      selectModel: async () => {},
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {}, get: id => live.get(id) },
    // Only the services this module waits for are there; other modules wait in vain.
    inject(names, callback) {
      const key = String(Array.isArray(names) ? names : Object.keys(names ?? {}))
      const effect = (execute, label) => ctx.effect(execute, label)
      if (key === 'sessionReferenceResolver') return callback({ sessionReferenceResolver: proxied(resolver), effect })
      if (key !== 'remoteAccess,typertGateway') return
      callback({ remoteAccess: proxied(access), typertGateway: proxied(gateway), effect })
    },
  })
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  const allows = (id, self = REMOTE, kind = 'session') => access.allows.call(self, { kind, id })
  const stop = async ({ keep = false } = {}) => {
    await ctx.dispose()
    if (!keep) rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { ctx, rt, home, access, gateway, resolver, originals, workspaces, live, allows, stop }
}

test('the Sessions a team file names: chats and their earlier parts, groups, members in groups, deleted private Bots; not the DSH Agent', () => {
  assert.deepEqual([...teamSessionIds(TEAM)].sort(), ['b2', 'b2-2', 'g1-old', 'g2', 'm1', 'p1', 'p1-g', 'r1'])
  assert.deepEqual([...teamSessionIds(undefined)], [])
  assert.deepEqual([...teamSessionIds({ bots: { x: { id: 'x', segments: 'bad' } }, rooms: null, privateArchives: {} })], ['x'])
})

test('a workspace is left out of Agent mode while no Session in it is the user\'s', () => {
  const owned = id => id.startsWith('bot')
  const ownFolder = '/home/qiao/bot/workspace'
  assert.equal(workspaceHidden({ path: '/p', sessionIds: ['bot1', 'bot2'] }, { owned, ownFolder }), true, 'the project the team works in')
  assert.equal(workspaceHidden({ path: '/p', sessionIds: ['bot1', 'me'] }, { owned, ownFolder }), false, 'the user works there too')
  assert.equal(workspaceHidden({ path: ownFolder, sessionIds: [] }, { owned, ownFolder }), true, 'the team\'s own folder, empty')
  assert.equal(workspaceHidden({ path: '/new', sessionIds: [] }, { owned, ownFolder }), false, 'a folder the user just added')
  assert.equal(sessionOfEvent({ args: [{ sessionId: 's1' }] }), 's1')
  assert.equal(sessionOfEvent({ args: ['s2', true] }), 's2')
})

test('inside a Remote call the Bots\' Sessions are not allowed; inside the host every Session is', async (t) => {
  const team = start({ files: { 'qiao-ui.json': { hide: { sessionIds: ['seen-before'] } }, 'qiao-retired.json': { sessionIds: ['old-team'] } } })
  t.after(() => team.stop())
  for (const id of ['m1', 'b2', 'b2-2', 'r1', 'g2', 'g1-old', 'p1-g', 'seen-before', 'old-team']) assert.equal(team.allows(id), false, id)
  for (const id of ['mine', 'agent-s1']) assert.equal(team.allows(id), true, id)
  assert.equal(team.allows('b2', LOCAL), true, 'DS-Bot\'s own reads still see the team')
  assert.equal(team.allows('w-none', REMOTE, 'workspace'), true, 'an unknown workspace is dsh\'s to judge')
  assert.equal(team.allows('x', REMOTE, 'credential'), true)
})

test('the @ menu of a user\'s Session offers no Bot\'s Session; a Bot\'s own still sees them; put back on stop', async (t) => {
  const team = start()
  t.after(() => team.stop())
  team.resolver.listed = ['mine', 'm1', 'b2', 'other', 'r1']
  const ids = async (agentId) => (await team.resolver.remoteExportCandidates({ id: agentId })).map(candidate => candidate.sessionId)
  assert.deepEqual(await ids('mine'), ['other'])
  assert.deepEqual(await ids('m1'), ['mine', 'b2', 'other', 'r1'])
  await team.ctx.dispose()
  assert.equal(team.resolver.remoteExportCandidates, team.originals.candidates)
})

test('a Session DS-Bot makes is the team\'s before the page hears of it; one the user makes meanwhile is not', async (t) => {
  const team = start()
  t.after(() => team.stop())
  await team.rt.load()
  const id = await team.rt.createSession('新助手')
  assert.equal(id, 'new-1')
  assert.deepEqual(team.gateway.sent, [], 'the api-session/added of the Bot\'s Session never reaches the page')
  assert.equal(team.allows(id), false)

  const { sessionId } = await team.ctx.sessionController.create({})
  assert.deepEqual(team.gateway.sent, [`api-session/added ${sessionId}`], 'the user\'s own Session is announced')
  assert.equal(team.allows(sessionId), true)

  // A subagent a Bot's Session starts is the team's too, whether dsh has it live or announces it.
  team.live.set('sub-1', { id: 'sub-1', header: { parentSession: 'b2-2', origin: 'subagent' } })
  assert.equal(team.allows('sub-1'), false)
  team.ctx.emit('session/created', { id: 'sub-2', header: { parentSession: id, origin: 'subagent' } })
  assert.equal(team.allows('sub-2'), false)
  team.ctx.emit('session/created', { id: 'sub-3', header: { parentSession: sessionId, origin: 'subagent' } })
  assert.equal(team.allows('sub-3'), true)
  // A fork keeps its source in parentSession as well; it is an ordinary Session.
  team.live.set('fork-1', { id: 'fork-1', header: { parentSession: 'b2-2', isSeeded: true } })
  assert.equal(team.allows('fork-1'), true)
  team.ctx.emit('session/created', { id: 'fork-2', header: { parentSession: id } })
  assert.equal(team.allows('fork-2'), true)

  for (const event of ['api-session/status', 'api-session/activity', 'api-session/error']) team.gateway.broadcastRemoteEvent({ event, args: ['b2-2', true] })
  team.gateway.broadcastRemoteEvent({ event: 'api-session/removed', args: ['b2-2'] })
  team.gateway.broadcastRemoteEvent({ event: 'commands/change', args: [] })
  assert.deepEqual(team.gateway.sent.slice(1), ['api-session/removed b2-2', 'commands/change undefined'], 'a removal and other events still go out')
})

test('while DS-Bot makes a Session only one new Session is taken, and only the one session.create names', async (t) => {
  const team = start()
  t.after(() => team.stop())
  await team.rt.load()
  // Other Sessions announced inside the same create: the first is taken, then let go
  // because session.create names its own; the second is never taken.
  const create = team.ctx.sessionController.create
  team.ctx.sessionController.create = async (request) => {
    team.ctx.emit('session/created', { id: 'users-resumed', header: { cwd: '/work/kb' } })
    team.ctx.emit('session/created', { id: 'users-other', header: { cwd: '/work/kb' } })
    return create(request)
  }
  const id = await team.rt.createSession('新助手')
  assert.equal(team.allows(id), false, 'the Bot\'s Session')
  assert.equal(team.allows('users-resumed'), true)
  assert.equal(team.allows('users-other'), true)
})

test('an older list that took a user\'s Session for a Bot\'s lets it go, quietly, once dsh\'s workspaces are there', async () => {
  const team = start({ files: { [OWNED_FILE]: { sessionIds: ['mine-lost', 'mine-alone', 'b2', 'gone-bot', 'old-in-team', 'archived-bot', 'sub-x'] } } })
  const own = team.rt.defaultTeamFolder()
  team.workspaces.set('w-team', { id: 'w-team', path: own, title: 'Qiao', sessionIds: ['old-in-team'] })
  team.workspaces.set('w-kb', { id: 'w-kb', path: '/work/kb', title: 'kb', sessionIds: ['mine', 'mine-lost', 'b2', 'archived-bot', 'sub-x'] })
  team.workspaces.set('w-alone', { id: 'w-alone', path: '/work/alone', title: 'alone', sessionIds: ['mine-alone'] })
  team.workspaces.set('w-made', { id: 'w-made', path: '/work/old-team', title: 'Qiao', sessionIds: ['gone-bot'] })
  team.ctx.workspaceRegistry.archivedSessionIds.push('archived-bot')
  team.live.set('sub-x', { id: 'sub-x', header: { origin: 'subagent', parentSession: 'gone' } })
  for (const id of ['mine-lost', 'mine-alone', 'mine']) assert.equal(team.allows(id), true, id)
  for (const id of ['b2', 'gone-bot', 'old-in-team', 'archived-bot', 'sub-x']) assert.equal(team.allows(id), false, id)
  assert.equal(team.allows('w-alone', REMOTE, 'workspace'), true)
  await team.stop({ keep: true })
  const saved = JSON.parse(readFileSync(join(team.home, OWNED_FILE), 'utf8')).sessionIds
  assert.ok(!saved.includes('mine-lost') && !saved.includes('mine-alone'), 'the file lets them go too')
  for (const id of ['b2', 'gone-bot', 'old-in-team', 'archived-bot', 'sub-x']) assert.ok(saved.includes(id), id)
  rmSync(team.home, { recursive: true, force: true })
})

test('nothing is let go while the team file or dsh\'s archive list cannot be read', async (t) => {
  const noTeam = start({ team: null, files: { [OWNED_FILE]: { sessionIds: ['kept'] } } })
  t.after(() => noTeam.stop())
  noTeam.workspaces.set('w-kb', { id: 'w-kb', path: '/work/kb', title: 'kb', sessionIds: ['kept'] })
  assert.equal(noTeam.allows('kept'), false)
  const noArchive = start({ files: { [OWNED_FILE]: { sessionIds: ['kept'] } } })
  t.after(() => noArchive.stop())
  delete noArchive.ctx.workspaceRegistry.archivedSessionIds
  noArchive.workspaces.set('w-kb', { id: 'w-kb', path: '/work/kb', title: 'kb', sessionIds: ['kept'] })
  assert.equal(noArchive.allows('kept'), false)
  assert.equal(usersWorkspace({ id: 'w', path: '/a', title: 'a' }, { teamWorkspaceId: 'w' }), false)
  assert.equal(usersWorkspace({ id: 'x', path: '/a', title: 'a' }, { teamWorkspaceId: 'w', ownFolder: '/a' }), false)
  assert.equal(usersWorkspace({ id: 'x', path: '/a', title: 'Qiao' }, { teamWorkspaceId: 'w', ownFolder: '/b' }), false)
  assert.equal(usersWorkspace({ id: 'x', path: '/a', title: 'a' }, { teamWorkspaceId: 'w', ownFolder: '/b' }), true)
})

test('workspaces: the team\'s folder and a project with only Bots\' Sessions are left out until the user has a Session there', async (t) => {
  const team = start()
  t.after(() => team.stop())
  const own = team.rt.defaultTeamFolder()
  team.workspaces.set('w-team', { id: 'w-team', path: own, sessionIds: [] })
  team.workspaces.set('w-project', { id: 'w-project', path: '/work/qiao', sessionIds: ['m1', 'g2'] })
  team.workspaces.set('w-mixed', { id: 'w-mixed', path: '/work/kb', sessionIds: ['b2-2', 'mine'] })
  team.workspaces.set('w-added', { id: 'w-added', path: '/work/new', sessionIds: [] })
  const shown = () => [...team.workspaces.keys()].filter(id => team.allows(id, REMOTE, 'workspace'))
  assert.deepEqual(shown(), ['w-mixed', 'w-added'])
  team.workspaces.get('w-project').sessionIds.push('mine-2')
  assert.deepEqual(shown(), ['w-project', 'w-mixed', 'w-added'])
})

test('the list is kept beside the team, so a deleted Bot\'s chats stay out after a restart', async (t) => {
  const first = start({ files: { 'qiao-ui.json': { hide: { sessionIds: ['seen-before'] } } } })
  await first.rt.load()
  const made = await first.rt.createSession('新助手')
  await first.stop({ keep: true })
  assert.equal(first.access.allows, first.originals.allows, 'allows is put back when the plugin stops')
  assert.equal(first.gateway.broadcastRemoteEvent, first.originals.broadcast)
  const saved = JSON.parse(readFileSync(join(first.home, OWNED_FILE), 'utf8')).sessionIds
  for (const id of ['m1', 'b2-2', 'g2', 'seen-before', made]) assert.ok(saved.includes(id), id)

  // The team forgets b2 (deleted) and the new Bot; the file still names them.
  writeFileSync(join(first.home, 'state.json'), JSON.stringify({ ...TEAM, bots: { m1: TEAM.bots.m1 }, rooms: {} }))
  const second = boot(first.home)
  t.after(() => second.stop())
  for (const id of ['b2', 'b2-2', 'g2', made]) assert.equal(second.allows(id), false, id)
  assert.equal(second.allows('mine'), true)
})

test('a user with no team gets no team folder from this', async (t) => {
  const team = start({ team: null })
  t.after(() => team.stop())
  assert.equal(team.allows('anything'), true)
  await team.stop({ keep: true })
  assert.throws(() => readFileSync(join(team.home, OWNED_FILE)), /ENOENT/)
})

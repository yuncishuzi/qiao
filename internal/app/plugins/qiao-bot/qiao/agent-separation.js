// Agent mode lists only the user's own Sessions. Every Bot and group is a dsh Session, and
// so is each later part of a chat and each member's Session in a group. dsh gives the page
// all of them: session.list, session.search, the workspace feed, the live control stream,
// the @ menu's session candidates and the api-session/* events. Qiao's page used to hide the
// ones it had heard of, which missed new parts until the team was read again, and a
// workspace the page did show still listed its Bots' Sessions. This module keeps them away from the page on the host, where
// DS-Bot knows which Sessions are the team's:
//  - a Session DS-Bot makes (rt.makeBotSession around session.create) is recorded when dsh
//    creates it, before dsh tells the page; so is a Session that a Bot's Session starts
//    (a subagent);
//  - the Sessions the team file names, the ones Qiao's page recorded before this module
//    (qiao-ui.json `hide`) and a deleted team's (qiao-retired.json) are adopted at start;
//  - the list is kept in qiao-bot-sessions.json beside the team, so a deleted Bot's chats
//    stay out of Agent mode as well.
// Only a subagent (header.origin 'subagent') follows its parent: a fork keeps its source in
// parentSession too, and a user's Session must never be taken for a Bot's. While DS-Bot
// makes a Session, only the first new top-level Session announced is taken, and dropped
// again if session.create names another one. A list written before these rules may still
// hold a user's Session; once dsh's workspaces are there, an entry the team does not name
// now, that is not archived and that sits in one of the user's own workspaces (not the
// team's, not the team's folder, not one DS-Bot made, titled 'Qiao') is taken off it. That
// happens quietly: the Session simply shows again, nothing on the page says why.
// Inside a Remote call dsh asks remoteAccess.allows({ kind, id }) about each item of those
// lists; for the owner the answer is always yes. Here it is no for a Bot's Session, and for
// a workspace holding only Bots' Sessions (or the team's own folder while nothing is in
// it). The api-session events of a Bot's Session are dropped at the gateway. A call inside
// the host (DS-Bot's own usage scan) is no Remote call and still sees every Session.
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { replaceFile } from '../src/host/files.js'

export const OWNED_FILE = 'qiao-bot-sessions.json'
// Read by cordis's service proxies: the object a proxy stands for.
const ORIGINAL = Symbol.for('cordis.original')
// Events about one Session that would put it in the page's list or update it there.
// api-session/removed still goes out: it only ever takes a row away.
const SESSION_EVENTS = new Set(['api-session/added', 'api-session/status', 'api-session/activity', 'api-session/error'])
const SAVE_DELAY_MS = 500

const isId = value => typeof value === 'string' && value !== ''
const values = value => (value !== null && typeof value === 'object' ? Object.values(value) : [])
const list = value => (Array.isArray(value) ? value : [])

// The Sessions a saved team names: each Bot's chat and its earlier parts, each group's own
// Session, each member's Session in a group and its earlier parts, and a deleted private
// Bot's. The team's DSH Agent (state.agents) is plain dsh Sessions the user may open, so
// it is not counted.
export function teamSessionIds(state) {
  const ids = new Set()
  const add = (id) => {
    if (isId(id)) ids.add(id)
  }
  for (const bot of values(state?.bots)) {
    add(bot?.id)
    add(bot?.sessionId)
    for (const segment of list(bot?.segments)) add(segment?.sessionId)
  }
  for (const room of values(state?.rooms)) {
    add(room?.id)
    for (const id of values(room?.sessions)) add(id)
    for (const segments of values(room?.segments)) for (const segment of list(segments)) add(segment?.sessionId)
  }
  for (const archive of list(state?.privateArchives)) for (const id of list(archive?.sessionIds)) add(id)
  return ids
}

// Whether Agent mode leaves out a workspace: one with no Session of the user's, which
// either holds Bots' Sessions (the project the team works in, or worked in before) or is
// the team's own folder. An empty workspace elsewhere is one the user just added.
export function workspaceHidden(workspace, { owned, ownFolder }) {
  const ids = list(workspace?.sessionIds)
  if (ids.some(id => !owned(id))) return false
  return ids.length > 0 || (ownFolder !== undefined && typeof workspace?.path === 'string' && resolve(workspace.path) === ownFolder)
}

// The Session an api-session event is about: its first argument, or that summary's id.
// Whether `workspace` is one of the user's own: neither the team's workspace, nor at the
// team's folder, nor one DS-Bot made (they are titled 'Qiao'). Bots' Sessions are made in
// the team's workspace or by cwd alone, which joins none, so a top-level Session in a
// workspace of the user's is the user's.
export const TEAM_WORKSPACE_TITLE = 'Qiao'
export function usersWorkspace(workspace, { teamWorkspaceId, ownFolder }) {
  if (workspace === null || typeof workspace !== 'object' || typeof workspace.path !== 'string') return false
  if (workspace.id === teamWorkspaceId || workspace.title === TEAM_WORKSPACE_TITLE) return false
  return ownFolder === undefined || resolve(workspace.path) !== ownFolder
}

export function sessionOfEvent(frame) {
  const first = list(frame?.args)[0]
  return typeof first === 'string' ? first : first?.sessionId
}

const originalOf = (service) => {
  const original = service?.[ORIGINAL]
  return original !== null && typeof original === 'object' ? original : service
}

// Puts wrap(method) in the place of target[name] and returns what takes it off; undefined
// when target has no such method. Other plugins wrap the same methods (dsh-qiao-desktop hides
// the quick-input Sessions through remoteAccess.allows too): taking ours off puts the old
// method back only while ours is still the top layer; under someone else's it only turns
// ours into a pass-through, so their layer stays and keeps working.
export function replaceMethod(target, name, wrap) {
  const method = target?.[name]
  if (typeof method !== 'function') return undefined
  const own = Object.getOwnPropertyDescriptor(target, name)
  let on = true
  const inner = wrap(method)
  const wrapped = function (...args) {
    return (on ? inner : method).apply(this, args)
  }
  Object.defineProperty(target, name, { value: wrapped, configurable: true, writable: true })
  return () => {
    on = false
    if (target[name] !== wrapped) return
    if (own === undefined) delete target[name]
    else Object.defineProperty(target, name, own)
  }
}

// Whether a remoteAccess method runs for a Remote call: dsh's gateway gives the context
// of such a call an `invocation`, and remoteAccess reads it from `this.ctx` the same way.
const inRemoteCall = (self) => {
  try {
    return self?.ctx?.invocation !== undefined
  } catch {
    return false
  }
}

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return undefined
  }
}

export function install(rt) {
  const { ctx } = rt
  const path = join(rt.home, OWNED_FILE)
  const making = new AsyncLocalStorage()

  // Adopted before the page can ask: the team as saved, what Qiao's page hid before, a
  // deleted team's Sessions and this file. Read here rather than through rt.load(), which
  // would make the team's folder for a user who only uses Agent mode. What the team adds
  // later is made through makeBotSession, or found by owned() below.
  const known = new Set(list(readJson(path)?.sessionIds).filter(isId))

  // Taken off the list by mistake-correction; also left out of what is on disk.
  const dropped = new Set()
  let timer
  let writing = Promise.resolve()
  // Adds to what is on disk, so a second dsh on the same team loses nothing.
  function save() {
    const run = writing.then(async () => {
      let stored = []
      try {
        stored = list(JSON.parse(await readFile(path, 'utf8'))?.sessionIds)
      } catch {}
      const ids = [...new Set([...stored.filter(isId), ...known])].filter(id => !dropped.has(id)).sort()
      await mkdir(rt.home, { recursive: true })
      const temp = `${path}.${process.pid}.tmp`
      await writeFile(temp, `${JSON.stringify({ sessionIds: ids })}\n`)
      await replaceFile(temp, path)
    })
    writing = run.catch(error => rt.warn('qiao: the list of Bot Sessions was not saved: %s', error?.message ?? error))
    return writing
  }
  function soon() {
    if (timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      void save()
    }, SAVE_DELAY_MS)
    timer.unref?.()
  }
  function remember(ids) {
    let added = false
    for (const id of ids) {
      if (!isId(id) || known.has(id)) continue
      known.add(id)
      dropped.delete(id)
      added = true
    }
    if (added) soon()
  }
  function forget(ids) {
    let removed = false
    for (const id of ids) {
      if (!known.delete(id)) continue
      dropped.add(id)
      removed = true
    }
    if (removed) soon()
  }

  // What the team, the page and a deleted team name: these are Bots' for sure. Written to
  // the file too, so they stay out after the team lets them go.
  const named = new Set([
    ...teamSessionIds(readJson(rt.statePath)),
    ...list(readJson(join(rt.home, 'qiao-ui.json'))?.hide?.sessionIds),
    ...list(readJson(join(rt.home, 'qiao-retired.json'))?.sessionIds),
  ])
  remember(named)

  const headerOf = (id) => {
    try {
      return ctx.sessions?.get?.(id)?.header
    } catch {
      return undefined
    }
  }
  // The Session a subagent was started from; a fork's source does not count.
  const subagentParent = header => (header?.origin === 'subagent' ? header.parentSession : undefined)
  // Whether a Session is the team's: recorded, named by the team now, or started by one that is.
  function owned(id, depth = 0) {
    if (!isId(id)) return false
    if (known.has(id)) return true
    if (rt.selfOf(id) !== undefined || rt.roomOf(id) !== undefined || rt.botOf(id) !== undefined) {
      remember([id])
      return true
    }
    const parent = subagentParent(headerOf(id))
    if (depth < 8 && parent !== id && owned(parent, depth + 1)) {
      remember([id])
      return true
    }
    return false
  }

  const ownFolder = () => {
    try {
      return resolve(rt.defaultTeamFolder())
    } catch {
      return undefined
    }
  }
  const teamNames = id => named.has(id) || rt.selfOf(id) !== undefined || rt.roomOf(id) !== undefined || rt.botOf(id) !== undefined

  // Takes off the list what an earlier version recorded by mistake (see the top). Runs
  // once, the first time the page asks, when dsh's workspaces are known; skipped while the
  // team file cannot be read, so nothing of a team's shows by accident.
  let corrected = false
  function correct() {
    if (corrected) return
    const registry = ctx.workspaceRegistry
    let workspaces
    let archived
    try {
      workspaces = registry?.list?.()
      archived = registry?.archivedSessionIds
    } catch {
      return
    }
    if (!Array.isArray(workspaces) || !Array.isArray(archived)) return
    corrected = true
    const state = readJson(rt.statePath)
    if (state === undefined || state === null || typeof state !== 'object') return
    const place = { teamWorkspaceId: state.workspaceId, ownFolder: ownFolder() }
    const users = new Set()
    for (const workspace of workspaces) {
      if (!usersWorkspace(workspace, place)) continue
      for (const id of list(workspace.sessionIds)) users.add(id)
    }
    const shut = new Set(archived)
    const wrong = [...known].filter((id) => {
      if (!users.has(id) || shut.has(id) || teamNames(id)) return false
      return headerOf(id)?.origin !== 'subagent'
    })
    if (wrong.length === 0) return
    forget(wrong)
    rt.warn('qiao: %d Sessions of the user were on the Bot list by mistake; Agent mode lists them again', wrong.length)
  }

  function hidden(resource) {
    correct()
    if (resource?.kind === 'session') return owned(resource.id)
    if (resource?.kind !== 'workspace') return false
    const workspace = ctx.workspaceRegistry?.get?.(resource.id)
    return workspace !== undefined && workspaceHidden(workspace, { owned, ownFolder: ownFolder() })
  }

  // DS-Bot makes every Bot and group Session through this (an edit in roster.js's
  // createSession): dsh announces a Session while making it, so it is recorded then.
  async function makeBotSession(make) {
    const slot = { taken: undefined }
    const made = await making.run(slot, make)
    if (slot.taken !== undefined && slot.taken !== made?.sessionId) forget([slot.taken])
    remember([made?.sessionId])
    return made
  }

  ctx.on('session/created', (session) => {
    const header = session?.header
    if (owned(subagentParent(header))) return remember([session?.id])
    // Only one top-level Session is new in a create: the first one announced meanwhile.
    const slot = making.getStore()
    if (slot === undefined || slot.taken !== undefined || header?.origin === 'subagent' || known.has(session?.id)) return
    slot.taken = session?.id
    remember([session?.id])
  })

  // What is still to be written goes to disk when the host stops.
  ctx.effect(() => {
    return () => {
      if (timer === undefined) return writing
      clearTimeout(timer)
      timer = undefined
      return save()
    }
  }, 'qiao: the Bots\' Sessions')

  ctx.inject?.(['remoteAccess', 'typertGateway'], (scope) => {
    scope.effect(() => {
      const restoreAllows = replaceMethod(originalOf(scope.remoteAccess), 'allows', allows => function (resource) {
        if (inRemoteCall(this) && hidden(resource)) return false
        return allows.call(this, resource)
      })
      const restoreEvents = replaceMethod(originalOf(scope.typertGateway), 'broadcastRemoteEvent', broadcast => function (frame) {
        if (SESSION_EVENTS.has(frame?.event) && owned(sessionOfEvent(frame))) return undefined
        return broadcast.call(this, frame)
      })
      if (restoreAllows === undefined) rt.warn('qiao: this dsh has no remoteAccess.allows, so Agent mode lists Bot Sessions')
      if (restoreEvents === undefined) rt.warn('qiao: this dsh has no typertGateway.broadcastRemoteEvent, so Agent mode hears of Bot Sessions')
      return () => {
        restoreEvents?.()
        restoreAllows?.()
      }
    }, 'qiao: keep the Bots\' Sessions out of Agent mode')
  })

  // The @ menu of Agent mode lists Sessions through sessionReferenceResolver's Remote
  // 'candidates', which reads dsh's session store directly and never asks remoteAccess.
  // There a Bot's Session is taken out of what a user's Session is offered; a Bot's own
  // Session (none asks today) still sees every Session.
  ctx.inject?.(['sessionReferenceResolver'], (scope) => {
    scope.effect(() => {
      const restore = replaceMethod(originalOf(scope.sessionReferenceResolver), 'remoteExportCandidates', candidates => async function (agent, ...rest) {
        const found = await candidates.call(this, agent, ...rest)
        if (owned(agent?.id) || !Array.isArray(found)) return found
        return found.filter(candidate => !owned(candidate?.sessionId))
      })
      if (restore === undefined) rt.warn('qiao: this dsh has no sessionReferenceResolver.remoteExportCandidates, so the @ menu of Agent mode lists Bot Sessions')
      return () => restore?.()
    }, 'qiao: keep the Bots\' Sessions out of the @ menu')
  })

  // Qiao 全局搜索（dsh-qiao-search）：项目文件不收 Bot 专用的工作区（团队的、只有 Bot 会话的）。
  const botWorkspace = (workspace) => {
    try {
      return workspaceHidden(workspace, { owned, ownFolder: ownFolder() })
    } catch {
      return false
    }
  }
  Object.assign(rt, { makeBotSession, ownsSession: id => owned(id), botWorkspace })
}

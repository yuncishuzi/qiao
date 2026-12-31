// A new Agent Session that starts as a copy of another one up to an event boundary.
//
// dsh 0.2.2 built it from a seed: buildForkSeed(events, at) and SessionLogOffset from
// dsh-session, then agents.create({ sessionId, seed, inheritedEventCount, meta: { isSeeded } }).
// dsh 0.3.0 forks in the data layer instead (the child records its parent and the cut):
// observed.data.fork(childId, { at, meta }), then agents.createFromData(child, { mode: 'create' }).
// `meta` overrides the source's own (cwd is how a copy lands in another folder).
//
// Used by dsh-qiao-move (move a conversation into a new project).
import { dshImport } from './load.js'

/**
 * @param scope a context with `agents` (the session controller's Agent owner scope).
 * @param observed a sessionQuery.observeSession lease on the source (still open).
 * @param {{ childId: string, at: number, meta: object, agentOptions: object, setup?: unknown }} fork
 *   `at` is the seq of the last event the copy keeps.
 *   `rewriteEvent` (optional) maps every copied event (a moved chat's file paths): dsh's own fork copies the
 *   source's events as they are, so the copy is then built here the way buildForkCreation (dsh-session-data) does.
 * @returns the new Agent's handle, as agents.create / createFromData return it.
 */
export async function forkAgent(scope, observed, { childId, at, meta, agentOptions, setup, rewriteEvent }) {
  if (typeof observed?.data?.fork === 'function' && typeof scope.agents.createFromData === 'function') {
    const child = rewriteEvent === undefined ? await observed.data.fork(childId, { at, meta }) : await forkRewritten(scope, observed, { childId, at, meta, rewriteEvent })
    return scope.agents.createFromData(child, { mode: 'create', agentOptions, setup })
  }
  const { buildForkSeed, SessionLogOffset } = await dshImport('@deepseek-ai/dsh-session')
  return scope.agents.create({
    sessionId: childId,
    seed: buildForkSeed(rewriteEvent === undefined ? observed.events : observed.events.map(rewriteEvent), at),
    inheritedEventCount: SessionLogOffset(at + 1),
    meta: { ...meta, isSeeded: true },
    agentOptions,
    setup,
  })
}

async function forkRewritten(scope, observed, { childId, at, meta, rewriteEvent }) {
  const { buildForkSeed, buildSessionHeader, SessionLogOffset } = await dshImport('@deepseek-ai/dsh-session')
  const { data } = observed
  const events = data.snapshotEvents().map(rewriteEvent)
  const { cwd } = data.header
  return scope.sessionData.create(buildSessionHeader(childId, { ...(cwd === undefined ? {} : { cwd }), ...meta, isSeeded: true }), {
    seed: buildForkSeed(events, at),
    inheritedEventCount: SessionLogOffset(at + 1),
    parentSource: { sessionId: data.header.id, endSeq: SessionLogOffset(Math.min(at + 1, data.persistedEventCount ?? at + 1)) },
  })
}

// Reading one Session's log through dsh's session query service.
//
// dsh 0.2.2 read it with sessionQuery.inspectSession(id, read, signal), which called `read`
// on the live Session (or the stored one). dsh 0.3.0 replaced that with
// observeSession(id, { signal, projectionMode }), a lease on the live Session or a cached
// copy of the stored one: `header`, `events` (index = seq) and Symbol.dispose. inspectLog
// gives `read` the same view either way.
//
// Used by src/host/session-events.js (Bot work records) and dsh-qiao-search (the session
// index and a hit's context).

/** Whether this session query service can read a Session log at all. */
export function canInspectLog(query) {
  return typeof query?.observeSession === 'function' || typeof query?.inspectSession === 'function'
}

/**
 * Reads one Session's log through dsh's session query service.
 * @param query ctx.sessionQuery.
 * @param {string} sessionId
 * @param {(session: { header: any, snapshotEvents: (from?: number) => unknown[] }) => any} read
 *   called with the header and the events from seq `from` on (oldest first; the list is the
 *   caller's to keep).
 * @param {AbortSignal} [signal]
 * @returns what `read` returned; rejects when the Session is gone or the query service has
 *   neither way to read it.
 */
export async function inspectLog(query, sessionId, read, signal) {
  if (typeof query?.observeSession === 'function') {
    const lease = await query.observeSession(sessionId, { signal, projectionMode: 'none' })
    try {
      return read({ header: lease.header, snapshotEvents: (from = 0) => lease.events.slice(from) })
    } finally {
      lease[Symbol.dispose]?.()
    }
  }
  if (typeof query?.inspectSession === 'function') return query.inspectSession(sessionId, read, signal)
  throw new Error('this dsh offers no way to read a Session log')
}

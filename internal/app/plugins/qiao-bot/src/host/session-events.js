// A Session's durable log as dsh keeps it: the events of everything that happened there.
//
// dsh 0.2.2 took `inspect` off the session controller and the log has been read through
// the session query service since (`inspectSession`). Qiao went on calling the controller,
// found no such function and read nothing, without a word in the log: from client 0.1.51
// on the daily review reported 0 tasks every day, the start's check of work nobody runs
// skipped every piece of work, and a turn that ended unwatched was reported as "the record
// could not be read" (found in the daily report of 2026-11-18). Both ways are tried, the
// query service first, and a host that offers neither says so once in the log.
// dsh 0.3.0 replaced inspectSession with observeSession: ../dsh/session-log.js reads
// through either.
import { canInspectLog, inspectLog } from '../dsh/session-log.js'

let told = false

/**
 * @param ctx the host context.
 * @param {string} sessionId
 * @param {number} timeoutMs
 * @param {(text: string, ...args: unknown[]) => void} [warn]
 * @returns {Promise<unknown[] | undefined>} the events, oldest first; undefined when the
 *   Session is gone or this host cannot read its log.
 */
export async function sessionEvents(ctx, sessionId, timeoutMs, warn) {
  const signal = AbortSignal.timeout(timeoutMs)
  const query = typeof ctx.get === 'function' ? ctx.get('sessionQuery') : undefined
  if (canInspectLog(query)) {
    // The events are read, never changed, by whoever asks: the list is copied, they are not.
    const events = await Promise.resolve().then(() => inspectLog(query, sessionId, session => [...session.snapshotEvents()], signal)).catch(() => undefined)
    return Array.isArray(events) ? events : undefined
  }
  const controller = ctx.sessionController
  if (typeof controller?.inspect === 'function') {
    // Called on the controller: dsh's inspect reads this.ctx, and a detached call threw
    // before it could be caught (2026-11-09: the start's check of open work failed).
    const seen = await Promise.resolve().then(() => controller.inspect(sessionId, signal)).catch(() => undefined)
    return Array.isArray(seen?.events) ? seen.events : undefined
  }
  if (!told) {
    told = true
    warn?.('ds-bot: this dsh offers no way to read a Session log: the daily review and the checks of interrupted work read nothing')
  }
  return undefined
}

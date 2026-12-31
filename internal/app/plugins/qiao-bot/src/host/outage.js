// A call to the server that is made again and again (the team's sync every minute, the
// read of the user memory before a turn) while the server cannot be reached: it waits
// longer after each failure, and the log gets one line for the outage, not one for every
// try. A computer that was offline for two hours wrote 120 lines for the sync and as many
// for the memory, which is what the daily report of 2026-11-18 counted as failures.

/**
 * @param {{ baseMs: number, maxMs: number }} wait the wait after the first failure, doubled
 *   with each one after it up to maxMs.
 */
export function outage({ baseMs, maxMs }) {
  let fails = 0
  let until = 0
  return {
    /** Whether a try that nobody asked for should be left out for now. */
    waiting: (now = Date.now()) => now < until,
    /** Notes a failure; true when it is the first since the last success, the one to log. */
    failed(now = Date.now()) {
      fails += 1
      until = now + Math.min(maxMs, baseMs * 2 ** Math.min(fails - 1, 20))
      return fails === 1
    },
    ok() {
      fails = 0
      until = 0
    },
  }
}

// What a failed call to the server says in the log. Node's fetch says only "fetch failed" and
// keeps the reason in error.cause (ECONNRESET, ENOTFOUND, UND_ERR_CONNECT_TIMEOUT …): without it
// a daily report cannot tell a computer that was asleep from a server that dropped the line
// (2026-12-15: eight reports in a row on one family of "fetch failed"). The code, not the cause's
// message, so one kind of failure stays one line in the report whatever address it names.
/** @param {unknown} error */
export function failureText(error) {
  const message = error instanceof Error ? error.message : String(error)
  const cause = error instanceof Error ? error.cause : undefined
  if (cause === undefined || cause === null) return message
  const why = typeof cause.code === 'string' && cause.code !== ''
    ? cause.code
    : typeof cause.name === 'string' && cause.name !== '' && cause.name !== 'Error'
      ? cause.name
      : String(cause.message ?? cause).slice(0, 80)
  return why === '' || message.includes(why) ? message : `${message} (${why})`
}

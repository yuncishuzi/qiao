// The check Qiao's own web routes run first: dsh's Host/Origin fence and the browser's
// login credential, as a status code to refuse with, or undefined to go on.
//
// dsh 0.2 offered it as connection.requestRejection(req). dsh 0.3.0 dropped that: the web
// server fences every route itself (auth "required" by default, through the connection's
// webserver/authorize hook), and connection.admit(request) does the same check on a request
// it is handed. Checking again here keeps the route's own guard, whatever the web server was
// told, with the same answers as before (403 untrusted source, 401 / 503 no or failed
// credential). No principal is required beyond being signed in, as before.
//
// Used by every Qiao plugin that registers a webServer route (reject: …).

/**
 * @param connection ctx.connection.
 * @param req the node:http request.
 * @returns {number | undefined}
 */
export function requestRejection(connection, req) {
  if (typeof connection?.requestRejection === 'function') return connection.requestRejection(req)
  if (typeof connection?.isTrustedRequest !== 'function') return 503
  try {
    const url = new URL(req?.url ?? '/', 'http://x')
    const facts = { headers: req?.headers ?? {}, method: req?.method, url: url.href, transport: 'http', socket: req?.socket }
    // connection.admit(facts) in two steps: its own field holding the authentication
    // service is re-resolved against the caller's context, which does not inject
    // "connection.authentication" ("cannot get property … without inject").
    if (!connection.isTrustedRequest(facts)) return 403
    const authentication = connection.ctx?.get?.('connection.authentication')
    if (typeof authentication?.authenticate !== 'function') return 503
    const admission = authentication.authenticate(facts)
    return admission !== null && typeof admission === 'object' && 'rejection' in admission ? admission.rejection : undefined
  } catch (error) {
    // Refuse rather than throw: a throw here reaches dsh's web server as a bare 400.
    console.warn('qiao: checking a request failed:', error instanceof Error ? error.stack : error)
    return 503
  }
}

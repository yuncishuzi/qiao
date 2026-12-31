// A Bot's browser worked from the user's phone or other computer (Bot spec §27).
// The browser is a native view on this computer (Qiao's shell, browser_agent.go),
// which a paired device cannot draw; it asks here instead, over the same relayed
// `api/bot` call as everything else (dsh-qiao-remote), and this passes the
// request on to the shell's loopback endpoint (QIAO_BROWSER_API) as a remote-*
// op: frames of the page out, taps, scrolls and text in. The shell runs these as
// the device's hand (no agent guard, no glow) on the one tab bound to the Session.
//
// Only a Bot's own Sessions (its chat, its seat in a group) and only these ops:
// no script, no DOM, no new tabs.
//
// 一个 Bot 只有一个浏览器页面：私聊的每一段、它在各个群里的座位都用同一个，壳那边按
// 页面键 browserKey(botId) = "bot:<botId>" 认（dsh-qiao-browser 的 tools.js 经
// globalThis[Symbol.for('qiao.bot')].browserKeyOf 拿同一个键）。这里发给壳的也是它。
//
// `size` lays the page out at the device's picture size (its bubble's, in CSS
// pixels) while it holds the tab; the shell puts the page's own size back when
// the hold ends or the device goes quiet. A computer older than `size` turns it
// down as an unknown op, and the device's page lets that go (it only scales).

// size / unsize: the device's picture size, while it is open at all (watching or holding; user 12-11
// 「只要手机连上，就以手机为主」); unsize when it closes without holding (release ends it otherwise).
// zoom: the page's zoom at the device's size (pinch out to see more of a page wider than the phone; user 12-11).
export const REMOTE_OPS = new Set(['hold', 'frame', 'state', 'tap', 'drag', 'pointer', 'scroll', 'text', 'key', 'nav', 'files', 'size', 'unsize', 'zoom', 'release'])

/** The page zoom `zoom` takes (the shell's remoteZoomMin / 1). */
export const REMOTE_ZOOM_MIN = 0.4

/** How many files one pick may give the page's chooser (the shell's remoteFilesMax). */
export const REMOTE_FILES_MAX = 50

/** The page sizes `size` takes, CSS pixels (the shell's remoteSizeMin* / remoteSizeMax). */
export const REMOTE_SIZE_MIN = { w: 240, h: 135 }
export const REMOTE_SIZE_MAX = 4000

/** Bot 的浏览器页面键：不会和会话 id 撞上（会话 id 里没有冒号）。 */
export const browserKey = botId => `bot:${botId}`

const invalid = message => Object.assign(new Error(message), { code: 'bot/invalid' })
const unavailable = message => Object.assign(new Error(message), { code: 'bot/unavailable' })

const num = value => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
const point = value => (value && typeof value === 'object' && num(value.x) !== undefined && num(value.y) !== undefined ? { x: value.x, y: value.y } : undefined)

/** The fields each op takes, and nothing else, as the shell reads them (remoteArgs). */
export function remoteArgs(op, body, origin) {
  switch (op) {
    case 'hold': {
      const name = String(origin?.name || body.device || '').trim().slice(0, 60)
      return { device: name || (origin ? 'Remote device' : 'This computer') }
    }
    case 'frame':
      return {
        ...(num(body.maxWidth) ? { maxWidth: Math.round(body.maxWidth) } : {}),
        ...(num(body.quality) ? { quality: body.quality } : {}),
        ...(typeof body.after === 'string' ? { after: body.after.slice(0, 64) } : {}),
      }
    case 'tap':
      if (num(body.x) === undefined || num(body.y) === undefined) throw invalid('tap needs x and y')
      return { x: body.x, y: body.y }
    case 'drag': {
      const from = point(body.from)
      const to = point(body.to)
      if (!from || !to) throw invalid('drag needs from and to')
      return { from, to, ...(num(body.durationMs) ? { durationMs: Math.round(body.durationMs) } : {}) }
    }
    case 'pointer':
      if (!['down', 'move', 'up'].includes(body.phase) || num(body.x) === undefined || num(body.y) === undefined) throw invalid('pointer needs phase, x and y')
      return { phase: body.phase, x: body.x, y: body.y }
    case 'scroll':
      // dx：左右（比手机宽的网页，用户 12-11）
      if (num(body.dy) === undefined && num(body.dx) === undefined) throw invalid('scroll needs dy or dx')
      return { ...(num(body.dy) !== undefined ? { dy: body.dy } : {}), ...(num(body.dx) ? { dx: body.dx } : {}) }
    case 'text':
      if (typeof body.text !== 'string' || body.text === '') throw invalid('text is empty')
      return { text: body.text }
    case 'key':
      return { key: String(body.key ?? '') }
    case 'nav':
      return { action: String(body.action ?? '') }
    case 'size': {
      const w = num(body.w)
      const h = num(body.h)
      if (w === undefined || h === undefined || w < REMOTE_SIZE_MIN.w || h < REMOTE_SIZE_MIN.h || w > REMOTE_SIZE_MAX || h > REMOTE_SIZE_MAX) {
        throw invalid(`size needs w ${REMOTE_SIZE_MIN.w}–${REMOTE_SIZE_MAX} and h ${REMOTE_SIZE_MIN.h}–${REMOTE_SIZE_MAX}`)
      }
      // 谁的尺寸：电脑侧栏写「某某正在看这个网页」（网页挪去按它的尺寸排了）
      const name = String(origin?.name || body.device || '').trim().slice(0, 60)
      return { w: Math.round(w), h: Math.round(h), device: name || (origin ? 'Remote device' : 'This computer') }
    }
    case 'zoom': {
      const zoom = num(body.zoom)
      if (zoom === undefined || zoom < REMOTE_ZOOM_MIN || zoom > 1) throw invalid(`zoom needs ${REMOTE_ZOOM_MIN}–1`)
      return { zoom: Math.round(zoom * 100) / 100 }
    }
    case 'files': {
      // The page's file chooser waits while a device holds the tab: these are the files on
      // this computer the device picked for it (none cancels). The shell checks they are there.
      const paths = Array.isArray(body.paths) ? body.paths : []
      if (paths.length > REMOTE_FILES_MAX || paths.some(path => typeof path !== 'string' || path === '')) throw invalid(`files takes up to ${REMOTE_FILES_MAX} paths`)
      return { paths }
    }
    default:
      return {}
  }
}

export function install(rt, options = {}) {
  const env = options.env ?? process.env
  const fetchImpl = options.fetch ?? globalThis.fetch

  /** 会话用的浏览器页面键：Bot 现在说话的会话（私聊、群里座位）是这个 Bot 的键，别的（Agent 会话、子代理）undefined，按会话本身。 */
  rt.browserKeyOf = sessionId => {
    const id = String(sessionId ?? '')
    if (!rt.isBotSession?.(id)) return undefined
    const botId = rt.chatOwners.get(id) ?? rt.groupOwners.get(id)?.botId
    return botId === undefined ? undefined : browserKey(botId)
  }
  /** 会话在哪儿，给排队超时的那句话用：「私聊」或「群「名字」」。 */
  rt.browserPlaceOf = sessionId => {
    const id = String(sessionId ?? '')
    const roomId = rt.groupOwners?.get(id)?.roomId
    if (roomId !== undefined) {
      const name = String(rt.state?.rooms?.[roomId]?.name ?? '').trim()
      return name ? `群「${name.slice(0, 40)}」` : '群聊'
    }
    return rt.chatOwners?.has(id) ? '私聊' : undefined
  }

  /** Whose Session it is: the Bot's own chat or its seat in a group. */
  const ownedBy = (botId, sessionId) => rt.chatOwners.get(sessionId) === botId || rt.groupOwners.get(sessionId)?.botId === botId

  /**
   * One remote op on the browser tab of a Bot's Session. `origin` is the paired
   * device the call came from (dsh-qiao-remote), whose name the computer shows
   * while it holds the tab; undefined when this computer's own page asks.
   */
  /** 发给壳的一次远程操作；key 不给就按会话本身的页面（Agent 会话）。 */
  const sendRemote = async (sessionId, key, op, body, origin, signal) => {
    const api = env.QIAO_BROWSER_API
    if (!api) throw unavailable('This computer has no built-in browser')
    const remote = remoteArgs(op, body, origin)
    const timeout = AbortSignal.timeout(op === 'hold' || op === 'frame' || op === 'state' || op === 'size' ? 15_000 : 30_000)
    return fetchImpl(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.QIAO_BROWSER_TOKEN ?? ''}` },
      body: JSON.stringify({ session: sessionId, ...(key ? { key } : {}), op: `remote-${op}`, remote }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
  }
  const remoteValue = async (response) => {
    const out = await response.json().catch(() => null)
    if (out?.ok !== true) {
      const message = String(out?.error ?? `browser ${response.status}`)
      const code = /^remote\/[a-z-]+/.exec(message)?.[0]
      throw Object.assign(new Error(message), { code: code ? `bot/browser-${code.slice(7)}` : 'bot/refused' })
    }
    return out.value
  }

  /**
   * 手机看 Agent 会话的浏览器（用户 12-11「agent 模式下手机上看不了浏览器」）：同 Bot 的 §27，只是页面按会话本身
   * （Agent 会话没有 Bot 的页面键）。Bot 的会话不走这里（走 browserRemote，按 Bot 认）。交还时没有 Bot 要叫醒。
   */
  rt.agentBrowserRemote = async (body, origin, signal) => {
    const sessionId = String(body?.sessionId ?? '')
    const op = String(body?.op ?? '')
    if (!REMOTE_OPS.has(op)) throw invalid(`Unknown browser op ${op}`)
    if (sessionId === '' || sessionId.includes(':')) throw invalid('Unknown session')
    await rt.load()
    if (rt.isBotSession?.(sessionId)) throw invalid('That is a Bot\'s chat')
    return remoteValue(await sendRemote(sessionId, undefined, op, body, origin, signal))
  }

  rt.browserRemote = async (body, origin, signal) => {
    await rt.load()
    const botId = String(body?.botId ?? '')
    const sessionId = String(body?.sessionId ?? '')
    const op = String(body?.op ?? '')
    if (!REMOTE_OPS.has(op)) throw invalid(`Unknown browser op ${op}`)
    if (rt.botOf(botId) === undefined) throw Object.assign(new Error('Unknown Bot'), { code: 'bot/not-found' })
    if (!ownedBy(botId, sessionId)) throw invalid('That chat is not this Bot\'s')
    const response = await sendRemote(sessionId, browserKey(botId), op, body, origin, signal)
    const out = await response.json().catch(() => null)
    if (out?.ok !== true) {
      const message = String(out?.error ?? `browser ${response.status}`)
      // The shell's refusals start with a code (remote/not-held, remote/taken-back); the
      // page tells those apart, the rest it shows as they are.
      const code = /^remote\/[a-z-]+/.exec(message)?.[0]
      throw Object.assign(new Error(message), { code: code ? `bot/browser-${code.slice(7)}` : 'bot/refused' })
    }
    // Handed back from afar while the Bot had stopped for it, or by the device's 交还 button
    // (notify: the user says they are done, whether or not the Bot stopped): tell the Bot
    // here, as the computer's Bot page does for a hand-back at the computer
    // (browser-handoff.js). Closing the sheet releases without notify and wakes nobody
    // unless the Bot waited. A handoff card still open is answered by the card instead
    // (browserHandedBack skips it).
    // 页面是这个 Bot 共用的：等着的可能是它在别处的会话（壳回 session），就告诉那个。
    const waited = out.value?.waited === true
    if (op === 'release' && (waited || body?.notify === true)) await rt.browserHandedBack?.(waited && typeof out.value.session === 'string' && out.value.session !== '' ? out.value.session : sessionId).catch(() => {})
    return out.value
  }
}

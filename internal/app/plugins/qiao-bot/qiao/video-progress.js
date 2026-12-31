// What a Bot watching a video shows on the Bot page: "正在看视频 · <title> 42%" in the
// doing line (sidebar, header, chat), "准备视频组件 42%" while the video tools download
// on first use. The progress is dsh-qiao-video's, keyed by tool call id; that plugin
// publishes it on globalThis[Symbol.for('qiao.video.progress')] = { read(callId) }.
//
// The doing line comes from rt.workView (turns.js doingOf: a call's description or the
// file it works on, neither of which a video call has), and the page reads it again on
// each 'live' event. So while a video call runs and the page asks, this asks for the
// next 'live' one second later (rt.qiaoLive, feed.js, coalesces): the line moves about
// once a second and nothing ticks when no video call runs or no page listens.

export const VIDEO_TOOLS = new Set(['video_storyboard', 'video_zoom'])
export const REGISTRY = Symbol.for('qiao.video.progress')
export const REFRESH_MS = 1000

// The doing line for one progress record (null: the plugin has nothing for the call yet).
export function noteOf(progress) {
  if (!progress) return '正在看视频'
  if (progress.kind === 'prepare') return `准备视频组件 ${progress.percent}%`
  const title = typeof progress.title === 'string' && progress.title ? ` · ${progress.title}` : ''
  return `正在看视频${title} ${progress.percent}%`.slice(0, 120)
}

export function install(rt) {
  const view = rt.workView
  let timer
  rt.workView = () => {
    const bots = view()
    const registry = globalThis[REGISTRY]
    let running = false
    for (const [sessionId, entry] of rt.live ?? []) {
      if (entry.turn === undefined || !(entry.calls?.size > 0)) continue
      const [callId, call] = [...entry.calls.entries()].at(-1)
      if (!VIDEO_TOOLS.has(call?.name)) continue
      const owner = rt.groupOwners.get(sessionId)
      const botId = owner?.botId ?? rt.chatOwners.get(sessionId)
      // Only where the line is this call's: another Session of the Bot may be the one shown.
      if (botId === undefined || bots[botId]?.tool !== call.name || bots[botId]?.background) continue
      running = true
      bots[botId] = { ...bots[botId], note: noteOf(registry?.read?.(callId) ?? null) }
    }
    if (running && timer === undefined) {
      timer = setTimeout(() => {
        timer = undefined
        rt.qiaoLive?.()
      }, REFRESH_MS)
      timer.unref?.()
    }
    return bots
  }
}

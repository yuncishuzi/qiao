// The live feed: a Server-Sent Events stream of what changes, for a window that draws
// the team itself (the desktop app) instead of polling.
//   revision  the team was saved: ask for `state` again
//   live      work changed without a new revision: ask for `state` again
//   message   a new entry of a Bot's own chat, as the `chat` endpoint returns it
//   stream    the reply a Bot is writing: a start, its text as it comes, an end
import { ROUTE } from './constants.js'

export const FEED_ROUTE = `${ROUTE}/feed`
// A comment line now and then keeps an idle connection open.
const KEEPALIVE_MS = 20_000
// Status changes come in bursts (a turn starts several Sessions); one notice covers them.
const LIVE_DELAY_MS = 150
// A window that stops reading is dropped once this many events wait for it; it
// reconnects and catches up from `hello`.
const MAX_QUEUED = 512

export function install(rt) {
  const { ctx, state } = rt
  const encoder = new TextEncoder()
  /** @type {Set<ReadableStreamDefaultController<Uint8Array>>} */
  const clients = new Set()
  const send = (controller, chunk) => {
    if ((controller.desiredSize ?? 0) < -MAX_QUEUED) {
      leave(controller)
      return
    }
    try { controller.enqueue(chunk) } catch { clients.delete(controller) }
  }
  const publish = (event, data) => {
    const chunk = encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    for (const controller of clients) send(controller, chunk)
  }

  rt.stateSaved = () => {
    if (clients.size > 0) publish('revision', { revision: state.revision })
  }

  let liveTimer
  const live = () => {
    if (clients.size === 0 || liveTimer !== undefined) return
    liveTimer = setTimeout(() => {
      liveTimer = undefined
      publish('live', {})
    }, LIVE_DELAY_MS)
  }
  rt.qiaoLive = live
  // 有监听开始了（dsh-qiao-desktop 告诉的）：窗口里「在做什么」的标记再查一次，不用等它下一次定时查。
  rt.qiaoWatchChanged = () => {
    if (clients.size > 0) publish('watch', {})
  }
  ctx.on('agent/status', ({ agent }) => {
    if (rt.selfOf(agent.id) !== undefined) live()
  })

  ctx.on('session/event', (session, event) => {
    if (clients.size === 0) return
    if (rt.roomOf(session.id) !== undefined) {
      for (const item of rt.roomItems([event], session.id)) publish('room', { roomId: session.id, item })
      return
    }
    const filesItem = rt.memberFilesItemOf?.(session.id, event)
    if (filesItem !== undefined) {
      publish('room', { roomId: rt.groupOwners.get(session.id).roomId, item: filesItem })
      return
    }
    const botId = rt.chatOwners.get(session.id)
    if (botId === undefined) return
    for (const item of rt.displayItems(session.id, [event])) publish('message', { botId, sessionId: session.id, item })
    if (event.type === 'tool/call') live()
  })

  // Attempts being streamed, by id. A turn that answers another Bot is hidden from the
  // chat (turns.js marks it before the model is called), so its text is not streamed.
  const writing = new Map()
  const textStarted = new Set()
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (frame.type === 'start') {
      const botId = rt.chatOwners.get(agent.id)
      // Qiao: a report in the making, or a Bot's answer to another Bot in its own chat, streams although its turn is
      // still hidden (qiao/flow.js qiaoReportStreams); an answer goes with whom it is `to`.
      if (clients.size === 0 || botId === undefined) return
      const hidden = (state.exchangeTurns[agent.id] ?? []).includes(frame.turn)
      const streams = hidden ? rt.qiaoReportStreams?.(agent.id, frame.turn) : true
      if (!streams) return
      const to = typeof streams === 'object' && streams.to ? streams.to : undefined
      writing.set(frame.attemptId, { botId, sessionId: agent.id })
      publish('stream', { botId, sessionId: agent.id, attemptId: frame.attemptId, phase: 'start', ...(to ? { to } : {}) })
      return
    }
    const target = writing.get(frame.attemptId)
    if (target === undefined) return
    if (frame.type === 'chunk' && frame.chunk?.type === 'text-delta') {
      // Qiao: the first text chunk carries its time, when the reply began showing. The chat
      // groups the reply by it while streaming, as it does once the reply lands (parts.js
      // startedAt), and in the host's clock like the entries it sits among.
      const first = !textStarted.has(frame.attemptId) && Number.isSafeInteger(frame.time)
      if (first) textStarted.add(frame.attemptId)
      publish('stream', { ...target, attemptId: frame.attemptId, text: frame.chunk.text, ...(first ? { at: frame.time } : {}) })
    } else if (frame.type === 'end') {
      textStarted.delete(frame.attemptId)
      writing.delete(frame.attemptId)
      publish('stream', { ...target, attemptId: frame.attemptId, phase: 'end' })
    }
  })

  // Qiao: news of a group that is no chat item, e.g. a message's plain rewrite (qiao/group-plain.js).
  rt.qiaoPublishRoom = (roomId, data) => {
    if (clients.size > 0) publish('room', { roomId, ...data })
  }
  rt.qiaoPublishItems = (sessionId, events) => {
    const botId = rt.chatOwners.get(sessionId)
    if (clients.size === 0 || botId === undefined) return
    for (const item of rt.displayItems(sessionId, events)) publish('message', { botId, sessionId, item })
  }
  // Each open window's Request, kept while it reads: its signal follows the server's only
  // as long as the Request is reachable, so a collected Request never told of the window
  // closing and the window stayed in \`clients\` (seen 2026-11-04 as feed.test.mjs hanging
  // after abort, about one run in three).
  const requests = new Map()
  const leave = (controller) => {
    requests.delete(controller)
    clients.delete(controller)
    if (clients.size === 0) {
      writing.clear()
      textStarted.clear()
    }
    try { controller.close() } catch { /* already closed or errored */ }
  }

  // Qiao: the same handler, published for dsh-qiao-remote below (qiao/remote-edits.mjs).
  const qiaoFeed = {}
  ctx.effect(() => ctx.connection.fetch.register({
    path: FEED_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: qiaoFeed.fetch = async (request) => {
      let controller
      const body = new ReadableStream({
        start(own) {
          controller = own
          clients.add(own)
          send(own, encoder.encode(`event: hello\ndata: ${JSON.stringify({ revision: state.revision })}\n\n`))
        },
        cancel() { leave(controller) },
      })
      requests.set(controller, request)
      request.signal.addEventListener('abort', () => leave(controller), { once: true })
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' } })
    },
  }), 'ds-bot: live feed route')

  ctx.effect(() => {
    const mark = (globalThis[Symbol.for('qiao.bot.remote')] ??= {})
    const feed = request => qiaoFeed.fetch(request)
    mark.feed = feed
    return () => { if (mark.feed === feed) delete mark.feed }
  }, 'qiao: remote feed')

  ctx.effect(() => {
    const keepalive = setInterval(() => {
      if (clients.size > 0) for (const controller of clients) send(controller, encoder.encode(': keepalive\n\n'))
    }, KEEPALIVE_MS)
    keepalive.unref?.()
    return () => {
      clearInterval(keepalive)
      clearTimeout(liveTimer)
      for (const controller of clients) leave(controller)
    }
  }, 'ds-bot: live feed')
}

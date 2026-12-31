// Qiao (2026-12-03): the dev-only 「调试剧本」 model kept apart from a Bot's real work. The provider
// `qiao-debug` (dsh-qiao-devchat) is registered only in development builds (QIAO_DEV_TOOLS=1); a
// release build never has it, so nothing here ever matches there and every hook below is inert.
//
// A Bot's conversations are long-lived, so the turns a Bot ran on the debug script would stay in
// its Session and be read by the real model it moves to afterwards, and by everything that learns
// from or reports on Bot turns. The host keeps them apart:
//
//  - A part (a Bot's own chat or one group seat, one Session) is marked from the moment it was put
//    on the debug model and then ran a turn (state.qiaoDebugParts[sessionId].from, the seq of that
//    model selection, else of the turn's start). Everything from there to the end of the part is
//    the debug stretch: rt.partLines and the read_own_chat index leave it out, its handoff note is
//    not shown, and the learning, corrections, insights, idle-prep, acceptance and tidy passes skip it.
//  - When the Bot leaves the debug model (rt.applyModel, whatever asked for it), each marked part
//    that is still current moves on to a clean fresh part (src/host/parts.js `clean`): no note, no
//    latest messages, no earlier note. A part found still marked at a turn's first step (a restart
//    between the change and the move, a move that failed) moves on then.
//  - remember in a debug turn never writes the user memory (shared with every Bot and Agent mode),
//    and every entry it wrote is listed (state.qiaoDebugMemory) and forgotten when the Bot leaves.
// Group logs are shared and stay as they are: what a debug member said there is not rewritten.
export const DEBUG_PROVIDER = 'qiao-debug'

/** A `provider/model` ref, or a `{ provider }` selection, on the debug script. */
export function isDebugRef(ref) {
  if (typeof ref === 'string') return ref.startsWith(`${DEBUG_PROVIDER}/`)
  return ref?.provider === DEBUG_PROVIDER
}

/** A Bot whose model, or the model its Sessions were last given, is the debug script. */
export const botOnDebug = bot => bot !== undefined && bot !== null && (isDebugRef(bot.model) || isDebugRef(bot.appliedModel))

export function install(rt) {
  const { ctx, state } = rt

  const parts = () => (state.qiaoDebugParts ??= {})
  const memories = () => (state.qiaoDebugMemory ??= [])
  const fromOf = sessionId => (typeof sessionId === 'string' ? parts()[sessionId]?.from : undefined)
  const ownerOf = (sessionId) => {
    const own = rt.chatOwners?.get(sessionId)
    if (own !== undefined) return { botId: own }
    const seat = rt.groupOwners?.get(sessionId)
    return seat === undefined ? undefined : { botId: seat.botId, roomId: seat.roomId }
  }
  const onDebug = botId => botOnDebug(rt.botOf?.(botId))

  // The model each Bot Session was last put on, from its model/selection events: the debug one
  // with the seq where it was selected. Not kept across a restart; the Bot's own model stands in.
  const routes = new Map()
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined) return
    const data = event?.data ?? {}
    // A fresh part is given its model before it is the Bot's, so every debug selection counts.
    if (event?.type === 'model/selection' && data.provider) {
      if (isDebugRef(data)) routes.set(id, { debug: true, seq: event.seq })
      else if (routes.has(id) || rt.isBotSession?.(id)) routes.set(id, { debug: false })
      return
    }
    if (event?.type !== 'turn/start' || fromOf(id) !== undefined || !rt.isBotSession?.(id)) return
    const route = routes.get(id)
    const owner = ownerOf(id)
    const debug = route !== undefined ? route.debug : owner !== undefined && onDebug(owner.botId)
    if (!debug || owner === undefined) return
    const from = Number.isInteger(route?.seq) ? route.seq : Number.isInteger(event.seq) ? event.seq : 0
    parts()[id] = { ...owner, from, at: Date.now() }
    void rt.save?.().catch(error => rt.warn('ds-bot: the debug-model mark of %s was not saved: %s', id, error))
  })

  // A Bot that left the debug model: each marked part of it still current moves on clean, and
  // the memory its debug turns wrote goes.
  async function leaveDebug(bot) {
    if (bot === undefined) return
    for (const sessionId of [rt.chatOf?.(bot.id), ...(rt.groupSessionsOf?.(bot.id) ?? [])]) {
      if (fromOf(sessionId) === undefined) continue
      try {
        const agent = await rt.resolveAgent(sessionId)
        rt.qiaoCleanPart?.(agent)
      } catch (error) {
        rt.warn('ds-bot: %s left the debug model, but its part %s did not move on: %s', bot.name, sessionId, error)
      }
    }
    await forgetDebugMemory(bot.id)
  }

  async function forgetDebugMemory(botId) {
    const mine = memories().filter(entry => entry.botId === botId)
    if (mine.length === 0) return 0
    let gone = 0
    for (const entry of mine) {
      try {
        await rt.qiaoForgetMemory?.(entry.scope, entry.text)
        gone += 1
      } catch (error) {
        // Already gone (the user deleted it, a tidy merged it): nothing left to forget.
        if (error?.code !== 'memory/no-match' && error?.code !== 'memory/bot-gone') {
          rt.warn('ds-bot: a debug-model memory entry was not forgotten: %s', error?.message ?? error)
        }
      }
    }
    state.qiaoDebugMemory = memories().filter(entry => !mine.includes(entry))
    await rt.save?.().catch(() => {})
    return gone
  }

  Object.assign(rt, {
    isDebugRef,
    /** The Bot runs on the debug script now. */
    qiaoBotOnDebug: onDebug,
    /** The part was marked: from `from` to its end it is a debug stretch. */
    qiaoDebugSession: sessionId => fromOf(sessionId) !== undefined,
    qiaoDebugFrom: fromOf,
    /** An event of `sessionId` at `seq` is in its debug stretch. */
    qiaoDebugEvent: (sessionId, seq) => {
      const from = fromOf(sessionId)
      return from !== undefined && Number.isFinite(seq) && seq >= from
    },
    /** A marked part that is current while its Bot no longer runs on the debug model. */
    qiaoDebugStale: (sessionId) => {
      if (fromOf(sessionId) === undefined) return false
      const owner = ownerOf(sessionId)
      return owner !== undefined && !onDebug(owner.botId)
    },
    /** Called by applyModel with the ref the Bot ran on and the one it runs on now. */
    qiaoModelApplied: (bot, before, after) => {
      if (!isDebugRef(before) || isDebugRef(after)) return
      void leaveDebug(bot).catch(error => rt.warn('ds-bot: %s left the debug model: %s', bot?.name, error))
    },
    /** A memory entry a debug turn wrote, by scope key ("bot:…", "group:…"). */
    qiaoDebugMemoryWritten: (botId, scope, text) => {
      memories().push({ botId, scope, text, at: Date.now() })
      void rt.save?.().catch(() => {})
    },
    qiaoLeaveDebug: leaveDebug,
    qiaoForgetDebugMemory: forgetDebugMemory,
  })
}

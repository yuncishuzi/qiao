// Stopping work (Bot spec §21.3 part 4). The Main Bot had three tools for it — stop_bot
// (the running turn; what waits runs afterwards), stop_group (a group's round and its
// members there) and drop_queued (what waits, and with stop what runs) — and a 400-word
// rule on which to call when the user says stop. Now:
//
// - stop: one tool, by default everything the named Bot, group or everyone does and has
//   waiting, as drop_queued with stop does; keep_running drops only what waits. The three
//   old tools are kept for compatibility but taken out of the Main Bot's list
//   (qiao/tool-scope.js).
// - The Bot page's "stop everything" (api/bot `stop-all`): the host stops every Bot,
//   the Main Bots too, and every group, and withdraws what waits, without asking a model
//   or waking anyone. The Main Bot hears it as a note at its next step.
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { defineTool } from '../src/dsh/dsh-tools.js'
import { output } from '../src/host/tools.js'
import { REMOTE_ON } from './remote-on.js'

export const STOP_TOOL = 'stop'
export const STOPPED_KIND = 'qiao-stopped'

export function install(rt) {
  const { ctx, state } = rt
  const refuse = (message) => { throw new Error(message) }

  ctx.tools.register(defineTool({
    name: STOP_TOOL,
    description: `Main Bot only. Stop work at once: what a Bot, a group, or everyone${REMOTE_ON ? " (or a Bot on another of the user's computers)" : ''} is doing now, and what waits in its queue, so none of it starts again later. Use it whenever the user says stop (停下, 别做了, 先这样) or calls work off; never tell Bots to stop with message_bot or post_to_group. Nobody is woken to acknowledge. Then tell the user in one line what you stopped.`,
    parameters: {
      bot: { type: 'string', description: 'Exact Bot name from list_bots' },
      group: { type: 'string', description: 'Exact group chat name from list_bots' },
      everyone: { type: 'boolean', description: REMOTE_ON ? 'Every Bot (yourself excepted) and every group, and the work handed to the user\'s other computers' : 'Every Bot (yourself excepted) and every group' },
      ...(REMOTE_ON ? { computer: { type: 'string', description: 'Work handed to another of the user\'s computers: its name from list_devices; with bot, only that Bot there' } } : {}),
      keep_running: { type: 'boolean', description: 'Drop only what waits; what runs now goes on' },
      reason: { type: 'string', description: 'Why, in the user\'s language: Bots told of withdrawn work read it, and a group gets it as one line that calls no one' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const self = rt.selfOf(exec.agent?.id)
      if (rt.botOf(self) === undefined || !rt.isMain(self)) refuse('Only a Main Bot can stop work. Tell the Main Bot instead.')
      if (typeof rt.qiaoDropQueued !== 'function') refuse('Stopping is not available here.')
      const { keep_running: keep, ...rest } = args
      return rt.qiaoDropQueued({ ...rest, stop: keep !== true }, exec)
    },
  }))

  // The page's "stop everything": every Bot and group, the Main Bots too.
  let stopping
  rt.qiaoStopAll = (reason = '') => {
    stopping ??= stopAll(reason).finally(() => { stopping = undefined })
    return stopping
  }
  async function stopAll(reason) {
    await rt.load()
    const main = (state.mainBotIds ?? []).find(id => rt.botOf(id) !== undefined) ?? Object.keys(state.bots ?? {})[0]
    if (main === undefined) return { stopped: [], text: 'No Bots.' }
    const roots = new Set(Object.keys(state.works ?? {}).filter(id => rt.qiaoIsRoot?.(id)))
    // Cancellation can finish a turn before withdrawal returns. Keep its root for the stopped record.
    rt.qiaoStoppingRoots = roots
    try {
      const began = Date.now()
      const text = await rt.qiaoDropQueued?.({ everyone: true, stop: true, reason }, { agent: { id: rt.chatOf(main) } }) ?? ''
      // The withdrawal leaves its caller and private Bots alone; the user's button does not.
      const stopped = []
      for (const id of Object.keys(state.bots ?? {})) {
        let wasBusy = false
        const sessions = new Set([rt.chatOf(id), ...(rt.groupSessionsOf?.(id) ?? [])])
        for (const sessionId of sessions) {
          if (sessionId === undefined) continue
          const agent = await rt.resolveAgent(sessionId).catch(() => undefined)
          // A result or idle reminder may have reached the caller before the stop.
          const inbox = agent?.inbox
          for (const message of [...(inbox?.nextStep ?? []), ...(inbox?.nextTurn ?? [])]) {
            if (roots.has(rt.workOf?.(message.source ?? undefined))) inbox.remove(message.id)
          }
          if (!(rt.qiaoBusy?.(sessionId) ?? rt.live.get(sessionId)?.turn !== undefined)) continue
          wasBusy = true
          if (typeof rt.qiaoStopSession === 'function') await rt.qiaoStopSession(sessionId)
          else (await rt.resolveAgent(sessionId)).cancel({ kind: 'hook', reason: 'ds-bot/stopped' })
        }
        if (wasBusy) stopped.push(rt.botOf(id)?.name)
      }
      for (const id of roots) rt.qiaoCloseStoppedRoot?.(id)
      await rt.save()
      rt.qiaoLive?.()
      for (const id of state.mainBotIds ?? []) {
        const agent = await rt.resolveAgent(rt.chatOf(id)).catch(() => undefined)
        // Jobs the loop above stopped after the withdrawal are said too, as the host saw them.
        const jobs = rt.qiaoStoppedJobsText?.(began) ?? ''
        const note = `[Qiao] The user pressed "stop everything" on the Bot page: every Bot and group stopped and what waited was withdrawn. ${text}${jobs && !text.includes(jobs) ? ` ${jobs}` : ''}`.trim()
        agent?.inject(createUserMessage({ content: [{ type: 'text', text: note }], source: { kind: STOPPED_KIND, form: 'snapshot', sections: [{ name: STOPPED_KIND, text: note }] } }))
      }
      return { text, alsoStopped: stopped.filter(Boolean) }
    } finally {
      rt.qiaoStoppingRoots = undefined
    }
  }
}

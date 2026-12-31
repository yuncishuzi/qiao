// A global tool that only some Agents should see.
//
// dsh 0.2.2 took a step-time condition, tools.register(tool, { when }). dsh 0.3.0 dropped
// the option (and ignores it: the tool shows for every Agent), so the condition is applied
// per Agent instead: when it is false the tool is taken out of that Agent's list with
// agent.ctx.tools.restrict({ deny }), and put back when it turns true. It is checked when
// the Agent is made and each time it takes a message (agent/created, agent/inbox/claimed),
// the way dsh-qiao-kb's off switch works, so a change shows from the next message on.
// `when` is still passed to register for a dsh that reads it.
//
// Used by dsh-qiao-search (search_sessions) and dsh-qiao-move (move_to_new_project);
// qiao-bot's own show_view is scoped per Agent instead (src/host/tools.js).

/**
 * @param {object} scope a context with `tools` and `on` (the plugin's, or an inject scope).
 * @param {object} tool the tool definition (`name` is what gets denied).
 * @param {(step: { agent: object }) => boolean} when whether this Agent sees the tool.
 * @param {(message: string) => void} [warn]
 * @returns {() => void} unregisters the tool and lifts every restriction it made.
 */
export function registerToolWhen(scope, tool, when, warn = () => {}) {
  const unregister = scope.tools.register(tool, { when })
  const denied = new Map()
  const sync = ({ agent } = {}) => {
    if (typeof agent?.ctx?.tools?.restrict !== 'function') return
    let want
    try {
      want = when({ agent }) === true
    } catch {
      want = false
    }
    const lift = denied.get(agent)
    try {
      if (!want && lift === undefined) denied.set(agent, agent.ctx.tools.restrict({ deny: [tool.name] }))
      else if (want && lift !== undefined) {
        denied.delete(agent)
        lift()
      }
    } catch (error) {
      warn(`${tool.name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const offCreated = scope.on('agent/created', sync)
  const offClaimed = scope.on('agent/inbox/claimed', sync)
  const offDisposed = scope.on('agent/disposed', ({ agent } = {}) => denied.delete(agent))
  return () => {
    offCreated?.()
    offClaimed?.()
    offDisposed?.()
    for (const lift of denied.values()) {
      try {
        lift()
      } catch {}
    }
    denied.clear()
    unregister?.()
  }
}

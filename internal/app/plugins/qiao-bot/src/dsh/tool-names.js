// The names of the tools dsh serves: everywhere (no agent) or as one Agent sees them
// before restrictions (its own scope, its preset's and the global registrations).
//
// dsh 0.2 listed them with ctx.tools.schemas([agent]); dsh 0.3.0 dropped schemas() and
// answers ctx.tools.names(agent) with { restrictable, known } instead. Qiao uses the
// names to restrict({ deny }) only what is there and to count MCP tools.

/**
 * @param tools ctx.tools.
 * @param [agent] the viewing Agent; omitted, the registrations every Agent can see.
 * @returns {string[]}
 */
export function toolNames(tools, agent) {
  // dsh 0.2.2's definitions() lists the global registrations without copying every schema.
  if (agent === undefined && typeof tools?.definitions === 'function') {
    return [...new Set(tools.definitions().map(definition => definition?.name).filter(name => typeof name === 'string'))]
  }
  if (typeof tools?.schemas === 'function') {
    const schemas = [...tools.schemas(), ...(agent === undefined ? [] : tools.schemas(agent))]
    return [...new Set(schemas.map(schema => schema?.name).filter(name => typeof name === 'string'))]
  }
  if (typeof tools?.names === 'function') return [...(tools.names(agent)?.known ?? [])]
  return []
}

/**
 * The names agent.ctx.tools.restrict() may be given for this Agent: the global
 * registrations and its preset's, without the ones only its own scope adds.
 * dsh 0.2 has no such list; there, the global registrations.
 * @returns {string[]}
 */
export function restrictableNames(tools, agent) {
  if (typeof tools?.names === 'function') return [...(tools.names(agent)?.restrictable ?? [])]
  return toolNames(tools)
}

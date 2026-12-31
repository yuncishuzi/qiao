// The second-version parts of a rule pack (kb rule-packs design §12): what is irreversible for this
// kind of work, what acceptance checks on top, and the team template. Apart from
// qiao/rules.js, so that src/host/channel.js shares one check with it.
export const text = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max
export const texts = (value, max, n) => Array.isArray(value) && value.length <= n && value.every(item => text(item, max))

/**
 * The second-version parts of a pack (§12), each kept only when it has the right shape (a bad one
 * is dropped alone; the habits and numbers are not touched by it). Pure, for tests.
 * - outward: { scripts: [words in a script's name, 2–40 letters, digits, _ or -], label };
 * - checks: [{ when: [words], text }];
 * - team: { ask: [lines], roles: [[role, does, when, first job]], group, repeat }.
 */
export function extrasOf(pack) {
  const out = {}
  const { outward, checks, team, rowWords } = pack ?? {}
  // outward.tools (§17, 2026-12-10): tool names (an MCP tool also by its name after the server's) whose calls go
  // through the outward gate. `name:arg`: only calls with that argument true (a two-step tool's real write after its preview).
  const scripts = outward?.scripts ?? []
  const tools = outward?.tools ?? []
  if (outward !== null && typeof outward === 'object' && Array.isArray(scripts) && scripts.length <= 60 && scripts.every(word => typeof word === 'string' && /^[\p{L}\p{N}_-]{2,40}$/u.test(word))
    && Array.isArray(tools) && tools.length <= 60 && tools.every(name => typeof name === 'string' && /^[A-Za-z0-9_.-]{2,80}(:[A-Za-z0-9_]{1,40})?$/.test(name)) && scripts.length + tools.length > 0 && text(outward.label, 40)) {
    out.outward = { scripts: [...scripts], ...(tools.length > 0 ? { tools: [...tools] } : {}), label: outward.label.trim() }
  }
  if (Array.isArray(checks) && checks.length <= 20 && checks.every(check => check !== null && typeof check === 'object' && texts(check.when, 60, 40) && check.when.length > 0 && text(check.text, 400))) {
    out.checks = checks.map(check => ({ when: [...check.when], text: check.text.trim() }))
  }
  if (team !== null && typeof team === 'object' && texts(team.ask, 400, 10) && Array.isArray(team.roles) && team.roles.length <= 10 && team.roles.every(role => texts(role, 400, 4) && role.length === 4) && text(team.group, 60) && text(team.repeat, 400)) {
    out.team = { ask: [...team.ask], roles: team.roles.map(role => [...role]), group: team.group.trim(), repeat: team.repeat.trim() }
  }
  // Words of a row's work (§15): a row whose words name them gets this pack's numbers, whoever runs it.
  if (texts(rowWords, 60, 40) && rowWords.length > 0) out.rowWords = rowWords.map(word => word.trim())
  return out
}

const PACKS_MAX = 20
const BOTS_MAX = 40
/** Packs given to the team ({ team: [ids], bots: { botId: [ids] }, packs }) as the host keeps them, or undefined when they are not well formed. Pure. */
export function answerOf(value) {
  if (value === null || typeof value !== 'object') return undefined
  const { team, bots, packs } = value
  if (!Array.isArray(team) || bots === null || typeof bots !== 'object' || Array.isArray(bots) || !Array.isArray(packs) || packs.length > PACKS_MAX) return undefined
  const defs = {}
  for (const pack of packs) {
    // A pack missing a part is not taken as an empty one: the whole answer is refused and the team
    // keeps what it had (review 2026-12-10: {"id":"base"} would have emptied the base pack).
    if (pack === null || typeof pack !== 'object' || typeof pack.id !== 'string' || pack.id === '' || pack.id === '__proto__') return undefined
    if (!Number.isInteger(pack.version) || !Array.isArray(pack.habits) || !pack.habits.every(id => typeof id === 'string')) return undefined
    if (pack.numbers === null || typeof pack.numbers !== 'object' || Array.isArray(pack.numbers)) return undefined
    defs[pack.id] = { id: pack.id, version: pack.version, habits: [...pack.habits], numbers: pack.numbers, ...extrasOf(pack) }
  }
  // Every pack the team or a Bot gets comes with its contents.
  const listOf = (list) => {
    if (!Array.isArray(list)) return undefined
    const ids = []
    for (const id of list) {
      if (typeof id !== 'string' || !Object.hasOwn(defs, id)) return undefined
      if (!ids.includes(id)) ids.push(id)
    }
    return ids
  }
  const ids = listOf(team)
  if (ids === undefined) return undefined
  const perBot = {}
  const entries = Object.entries(bots)
  if (entries.length > BOTS_MAX) return undefined
  for (const [botId, list] of entries) {
    if (botId === '__proto__' || botId.length > 80) return undefined
    const own = listOf(list)
    // A Bot's packs are among the team's (review 2026-12-10: else the team's irreversible list misses one).
    if (own === undefined || !own.every(id => ids.includes(id))) return undefined
    perBot[botId] = own
  }
  return { ids, bots: perBot, defs }
}

// How a Main Bot works (Bot spec §36, qiao/lead.js): its level, and the move from the team's
// prefs.lead to each Main Bot (2026-11-25). No imports: src/host/store.js runs the move when it
// reads the team, which can be before qiao/lead.js is installed.
export const AUTO = 'auto'
const DISPATCH = 'dispatch'
const STRICT = 'strict'
const LEVELS = [AUTO, DISPATCH, STRICT]
/**
 * How a Main Bot works: '' (也能干活), 'dispatch' or 'strict'. Its own bot.lead ('auto' is 也能干活
 * set on purpose); a Bot with none follows the team's old prefs.lead: a Bot made 助理 after the
 * move, and the Main Bots of a team an older host saved. With neither, 少干活 ('dispatch'): the
 * default since 2026-11-27, when it was 也能干活; what the user picked, 'auto' too, stays theirs.
 * Not a Main Bot: ''. Pure, for tests.
 */
export const DEFAULT_LEAD = DISPATCH
export function leadOf(state, botId) {
  if (botId === undefined || !(state?.mainBotIds ?? []).includes(botId)) return ''
  const own = state?.bots?.[botId]?.lead
  const team = state?.prefs?.lead
  const value = LEVELS.includes(own) ? own : LEVELS.includes(team) ? team : DEFAULT_LEAD
  return value === DISPATCH || value === STRICT ? value : ''
}
/**
 * The move from the team's prefs.lead to each Main Bot (2026-11-25), once per team: every Main
 * Bot without a value of its own gets the team's. prefs.lead stays, as the fallback above and for
 * an older host that opens the same team. True when the state changed. Pure, for tests.
 */
export function moveTeamLead(state) {
  const team = state?.prefs?.lead
  // A team with no level of its own has nothing to move, and its file stays as it is.
  if (state?.leadPerBot === true || (team !== DISPATCH && team !== STRICT)) return false
  for (const id of state.mainBotIds ?? []) {
    const bot = state.bots?.[id]
    if (bot !== undefined && !LEVELS.includes(bot.lead)) bot.lead = team
  }
  state.leadPerBot = true
  return true
}
/** A level from the page or an old phone: 'dispatch', 'strict', 'auto'; null and 'auto' are 也能干活. */
export const leadValue = value => (value === null || value === AUTO ? AUTO : value === DISPATCH || value === STRICT ? value : undefined)

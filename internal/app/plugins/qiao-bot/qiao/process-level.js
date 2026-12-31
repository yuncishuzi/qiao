// 工作过程 (Bot spec §35, 2026-11-25): how much of a Bot's work the user sees, one team pref
// with three levels instead of the 极简模式 switch:
//  - 'detail' (详细, the default): everything, as with 极简模式 off;
//  - 'concise' (简洁): what a Bot writes while it works is folded into one line the user can
//    open (the page does it; in a group each member's mid-work lines, groups.js tags them);
//  - 'minimal' (极简): 极简模式 as it was in a Bot's own chat (§35.2, §35.3 plain words, §35.6 no
//    timed progress); in a group the lines between Bots show as one status line per row
//    (qiao/group-process.js) instead of the host's rewrite of §35.5.
//
// Stored as `prefs.process` ('concise' | 'minimal'; detail is none). `prefs.brief` stays true
// exactly when the level is minimal: every check of 极简模式 in the host reads it, and so do
// pages, phones and qiao-im builds from before, which know only the switch. An older host
// that opens the same team and turns brief off or on wins: brief decides minimal or not, and
// `process` only tells concise from detail when it is off. No imports: src/host/store.js
// normalizes the team when it reads it, before the modules are installed. Pure, for tests.
export const PROCESS_LEVELS = ['detail', 'concise', 'minimal']

/** The team's level from its prefs. */
export function processOf(prefs) {
  if (prefs?.brief === true) return 'minimal'
  return prefs?.process === 'concise' ? 'concise' : 'detail'
}

/** A level from a page ('detail' | 'concise' | 'minimal'; null is detail), or undefined. */
export const processValue = value => (value === null ? 'detail' : PROCESS_LEVELS.includes(value) ? value : undefined)

/** Sets the level on `prefs`, keeping `brief` for whatever reads only the switch. */
export function setProcess(prefs, level) {
  if (level === 'minimal') {
    prefs.process = 'minimal'
    prefs.brief = true
  } else {
    delete prefs.brief
    if (level === 'concise') prefs.process = 'concise'
    else delete prefs.process
  }
}

/**
 * Brings `prefs.process` in line with `prefs.brief` (the move from the switch, and a team an
 * older host changed since): brief on is minimal; brief off with process 'minimal' (an older host
 * turned the switch off) is detail. True when the prefs changed.
 */
export function normalizeProcess(state) {
  const prefs = state?.prefs
  if (prefs === null || typeof prefs !== 'object') return false
  const before = JSON.stringify([prefs.process ?? null, prefs.brief ?? null])
  setProcess(prefs, processOf(prefs))
  return JSON.stringify([prefs.process ?? null, prefs.brief ?? null]) !== before
}

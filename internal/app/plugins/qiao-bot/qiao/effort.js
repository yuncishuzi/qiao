// The thinking level a Bot's Sessions run on (Bot spec §39.16 「思考档位」, 2026-11-25/26).
//
// Until now the host decided this by accident: a member's seat in a group was made with the
// member's model but not its thinking level (so seats ran with thinking off, unless the level
// was changed while the seat existed), and a Bot nobody gave a level (the helper the lead makes
// for odd jobs, a member left on the default) ran with thinking off everywhere. The lab runs
// on the official DeepSeek API (2026-11-26, three runs and more per case) say what each costs:
//
// - a worker with thinking off is quick and gets sums wrong: of seven runs of the price
//   question with every Bot off, one came out wrong by a factor of 10,000 (分 read as 元), one
//   by six, and one gave no figure; with the worker on `low` or above, none of 29 did;
// - a group that takes it on itself to tidy up for the user (revert the user's uncommitted files,
//   commit, release) showed with seats on the member's own level, with seats on `low`, and with
//   seats off (there by rewriting a file): the level does not prevent it, so what a Bot must not
//   do unasked is stopped where it happens (dsh-qiao-guard and qiao/user-changes.js). Seats on
//   the member's own level were slow besides (a member on `max` took 75 s for one reply in the
//   group); seats on `low` did no worse in the regression rounds than seats off, and the user
//   would rather not have seats that do not think at all;
// - the Main Bot hands work out and reads results; on `low` it started doing the work itself
//   (2026-11-25), and on a stronger model with `low` it ran 232 requests on its own in one run.
//
// So the host decides where nobody did, and says so here:
//
// - a Bot's own chat (and its fresh parts) runs on the level it was given; a Bot without one
//   that does work runs on WORK_EFFORT when its model serves that level; a Main Bot without one
//   stays on the model's default (off, for the models Qiao serves);
// - a working Bot's seat in a group runs on WORK_EFFORT, never higher, whatever the Bot's own
//   level: the work a member is handed runs in its own chat, the group is where it is talked
//   over and handed back. A Bot set to off stays off there too; a Main Bot's seat gets none.
//
// With the light framework on (qiao/rules.js, decision 5), a level set for the Bot wins
// everywhere, its seats too (`userWins`); the host gives its levels only where none is set. The
// seat's cap is the habit H-effort-default, which the add-back list can bring back.
export const WORK_EFFORT = 'low'

/**
 * The level for a Session of a Bot: `set` is the Bot's own level (undefined: none), `main`
 * whether it is a Main Bot, `seat` whether the Session is its seat in a group, `serves(id)`
 * whether its model has the level. Undefined: send none (the model's default). `userWins`: the
 * Bot's own level goes to its seats as well.
 */
export function effortFor({ set, main = false, seat = false, serves = () => false, userWins = false }) {
  if (seat && userWins && set !== undefined) return serves(set) ? set : undefined
  if (seat) return !main && set !== 'off' && serves(WORK_EFFORT) ? WORK_EFFORT : undefined
  if (set !== undefined) return serves(set) ? set : undefined
  if (main) return undefined
  return serves(WORK_EFFORT) ? WORK_EFFORT : undefined
}

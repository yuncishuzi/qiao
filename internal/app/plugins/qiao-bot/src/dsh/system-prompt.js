// Sections Qiao adds to (or takes out of) the system prompt in the
// systemPrompt/assemble hook.
//
// dsh 0.3.0 sorts the assembled sections by a numeric `order` after the hook and writes
// every section, order included, into the Session log: a section without one is refused
// ("system/message carries non-JSON-serializable data") and the turn ends at once. The
// log keeps the prompt section by section, so one that is no longer assembled stays in
// effect until a section of the same name with `retire: true` takes it out (dsh drops
// the retirement when the Session never had that section). dsh 0.2.2 kept the array's
// order, ignored `order`, and rebuilt the whole prompt every turn: there a section that
// is not assembled is simply gone, and a retirement must not be sent as text.
//
// Used by dsh-qiao-experts.
import { dshImport } from './load.js'

// 0.3.0's SystemPrompt answers systemUpdates() (the changes since the logged prompt); 0.2.2's
// does not. Read once from the runtime's own class; a runtime that cannot be loaded (a test
// without one) counts as the current kind.
const prompt = await dshImport('@deepseek-ai/dsh-system-prompt').catch(() => undefined)

/** Whether this dsh logs the prompt section by section (0.3.0 on) and so needs retirements. */
export const INCREMENTAL_PROMPT = prompt === undefined || typeof prompt.SystemPrompt?.prototype?.systemUpdates === 'function'

/** The order that sorts a new section just after `anchor` (and before the next stock section). */
export function orderAfter(anchor) {
  return (Number.isFinite(anchor?.order) ? anchor.order : 0) + 0.5
}

/**
 * Puts `section` in after `anchor` (or replaces the one of the same name): spliced in place
 * for a dsh that keeps the array's order, with an order for one that sorts.
 * @param {object[]} sections assembly.sections (changed in place).
 * @param {{ name: string, text: string }} section
 * @param {object} [anchor] one of `sections`; missing, at `fallbackIndex`.
 */
export function placeSection(sections, section, anchor, fallbackIndex = 2) {
  const placed = { ...section, order: orderAfter(anchor) }
  const existing = sections.findIndex(entry => entry.name === section.name)
  if (existing >= 0) {
    sections[existing] = placed
    return
  }
  const after = anchor === undefined ? -1 : sections.indexOf(anchor)
  sections.splice(after >= 0 ? after + 1 : Math.min(sections.length, fallbackIndex), 0, placed)
}

/**
 * Takes a section Qiao added on an earlier turn out of the prompt: on 0.3.0 a retirement
 * (`text` is what the model is told in its place), on 0.2.2 nothing to do.
 * @param {object[]} sections assembly.sections (changed in place).
 */
export function retireSection(sections, { name, text }, anchor) {
  if (!INCREMENTAL_PROMPT || sections.some(entry => entry.name === name)) return
  sections.push({ name, order: orderAfter(anchor), text, retire: true, interpolate: false })
}

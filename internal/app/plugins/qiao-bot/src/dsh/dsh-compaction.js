// @deepseek-ai/dsh-compaction, from the dsh runtime Qiao launched (./load.js).
// Qiao (2026-11-16): only the tool-pairing check that a condense in the middle of a turn
// needs to keep its latest steps. A runtime without it is not fatal: that condense then
// goes through the backend's overflow path as before (parts.js).
import { dshImport } from './load.js'

const m = await dshImport("@deepseek-ai/dsh-compaction").catch(() => ({}))
export const toolPairingBalancedBefore = typeof m.toolPairingBalancedBefore === 'function' ? m.toolPairingBalancedBefore : undefined

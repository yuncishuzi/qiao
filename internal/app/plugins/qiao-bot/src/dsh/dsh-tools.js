// @deepseek-ai/dsh-tools, from the dsh runtime Qiao launched (./load.js).
import { dshImport } from './load.js'

const m = await dshImport("@deepseek-ai/dsh-tools")
// A name the runtime no longer exports would load as undefined and fail only when a Bot first uses it.
for (const name of ["defineTool"]) if (!(name in m)) throw new Error(`qiao-bot: @deepseek-ai/dsh-tools has no export ${name} in this dsh runtime`)
export const { defineTool } = m

// @deepseek-ai/dsh-session-log-export, from the dsh runtime Qiao launched (./load.js).
import { dshImport } from './load.js'

const m = await dshImport("@deepseek-ai/dsh-session-log-export")
// A name the runtime no longer exports would load as undefined and fail only when a Bot first uses it.
for (const name of ["flushLiveSessionLog","readSessionLogText","sessionLogExportDeps","sessionLogZipEntries"]) if (!(name in m)) throw new Error(`qiao-bot: @deepseek-ai/dsh-session-log-export has no export ${name} in this dsh runtime`)
export const { flushLiveSessionLog, readSessionLogText, sessionLogExportDeps, sessionLogZipEntries } = m

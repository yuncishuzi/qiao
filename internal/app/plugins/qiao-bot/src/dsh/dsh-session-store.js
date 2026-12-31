// Plugin records on a Session (appendPluginRecord / pluginRecordOf), from the dsh runtime
// Qiao launched (./load.js). dsh 0.3.0 moved them from @deepseek-ai/dsh-session to
// @deepseek-ai/dsh-session-store; whichever this runtime has.
import { dshImport, dshResolve } from './load.js'

const NAMES = ['appendPluginRecord', 'pluginRecordOf']

async function load() {
  const tried = []
  for (const specifier of ['@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-session']) {
    try {
      dshResolve(specifier)
    } catch {
      tried.push(`${specifier} (not installed)`)
      continue
    }
    const m = await dshImport(specifier)
    if (NAMES.every(name => typeof m[name] === 'function')) return m
    tried.push(`${specifier} (no ${NAMES.filter(name => typeof m[name] !== 'function').join(', ')})`)
  }
  // Fail at load, not when a Bot first uses a record.
  throw new Error(`qiao-bot: this dsh runtime has no plugin-record API: ${tried.join('; ')}`)
}

export const { appendPluginRecord, pluginRecordOf } = await load()

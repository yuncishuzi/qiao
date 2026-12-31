// The dsh Sessions of a team that scripts/reset-bot-team.sh (in Qiao) deleted. The
// script removes the team's folder while Qiao is closed, but the Bots' and groups'
// Sessions live in dsh, which only the running host may change: left alone, they
// showed up in Agent mode, under 「未分组」. The script lists them in
// qiao-retired.json beside the new team ({ sessionIds: [...] }); on its next start the
// host archives each one through dsh, the way deleting a Bot does, and keeps only the
// ones that failed, for the next start. A Session that fails RETRIES_MAX starts in a
// row is dropped from the list with a warning. A Session the current team uses is
// never archived.
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { replaceFile } from '../src/host/files.js'

export const RETIRED_FILE = 'qiao-retired.json'
export const RETRIES_MAX = 3

// The listed Sessions with how often archiving each failed, from the file's text.
export function retiredOf(text) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    return []
  }
  const ids = Array.isArray(value?.sessionIds) ? value.sessionIds : []
  const failures = value?.failures !== null && typeof value?.failures === 'object' ? value.failures : {}
  return [...new Set(ids.filter(id => typeof id === 'string' && id !== ''))].map(id => ({ id, failures: Number.isInteger(failures[id]) ? failures[id] : 0 }))
}

export function install(rt) {
  const { ctx } = rt
  const path = join(rt.home, RETIRED_FILE)

  async function archiveRetired() {
    let text
    try {
      text = await readFile(path, 'utf8')
    } catch {
      return
    }
    await rt.load()
    // Another host holds the team: it archives them when it starts again.
    if (rt.readOnly() !== undefined) return
    const inUse = id => rt.selfOf(id) !== undefined || rt.roomOf(id) !== undefined || rt.botOf(id) !== undefined
    const left = []
    let archived = 0
    for (const { id, failures } of retiredOf(text)) {
      if (inUse(id)) continue
      try {
        await ctx.workspaceRegistry.archiveSession(id, { stopActivity: true })
        archived += 1
      } catch (error) {
        if (failures + 1 >= RETRIES_MAX) rt.warn('ds-bot: a Session of the deleted team was not archived after %d tries, left as it is: %s (%s)', RETRIES_MAX, id, error?.message ?? error)
        else left.push({ id, failures: failures + 1 })
      }
    }
    if (left.length === 0) await rm(path, { force: true })
    else {
      const temp = `${path}.tmp`
      await writeFile(temp, `${JSON.stringify({ sessionIds: left.map(item => item.id), failures: Object.fromEntries(left.map(item => [item.id, item.failures])) }, null, 2)}\n`)
      await replaceFile(temp, path)
    }
    if (archived > 0) rt.warn('ds-bot: archived %d Sessions of the deleted team', archived)
  }

  ctx.effect(() => {
    void archiveRetired().catch(error => rt.warn('ds-bot: Sessions of the deleted team were not archived: %s', error?.message ?? error))
  }, 'qiao: archive the deleted team\'s Sessions')
  rt.archiveRetired = archiveRetired
}

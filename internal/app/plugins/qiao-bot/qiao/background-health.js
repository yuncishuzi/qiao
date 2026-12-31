// Background work the user cannot see failing (2026-12-11, kb rule-packs spec §19.4 item 11).
// At one customer a month of learning reviews, memory tidies and daily reviews failed
// (the gateway's stream ended, the output budget ran out) and nothing said so: the team
// memory was not tidied once in three weeks while the user kept saying 「你老是记不住」.
//
// Each kind of background work reports here per Bot (the Bot whose model does it): a
// failure adds one to its count, one that works clears it. Once a kind fails
// HEALTH.shownAfter times in a row, the Bot's panel shows one line (live
// `backgroundTrouble`, dsh-qiao-bot BotPanel) until it works again. Counts are kept in
// <home>/background-health.json, so restarts in between still add up.
import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { replaceFile } from '../src/host/files.js'

export const HEALTH = { shownAfter: 3 }

// The kinds, in the order the panel names them.
export const BACKGROUND_KINDS = ['memory-review', 'memory-tidy', 'corrections', 'learning', 'daily-review']

// The AI usage quota ran out (QUOTA_EXCEEDED, the gateway's QUOTA): the user's plan, not the job. Pure.
const QUOTA_WORDS = /QUOTA_EXCEEDED|quota (?:exceeded|exhausted)|insufficient[_ ](?:quota|credit|balance)|额度(?:已)?(?:用完|用尽|不足)|余额不足/i
export const quotaFailure = error => /quota/i.test(String(error?.code ?? '')) || QUOTA_WORDS.test(String(error?.message ?? error ?? ''))

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text)

/**
 * The counts, pure (for tests): `failed` and `ok` change `store` ({ [botId]: { [kind]: { count, at, message } } })
 * and say whether it changed; `view` gives, per Bot, the kinds failed at least `shownAfter` times in a row.
 */
export function healthBook(store = {}, { shownAfter = HEALTH.shownAfter, now = Date.now } = {}) {
  return {
    store,
    failed(botId, kind, error) {
      if (typeof botId !== 'string' || !BACKGROUND_KINDS.includes(kind)) return false
      // An exhausted quota is not the job failing (§19.8 follow-up): it neither adds to the count nor clears it.
      if (quotaFailure(error)) return false
      const byKind = store[botId] ??= {}
      const prior = byKind[kind]
      const at = now()
      byKind[kind] = { count: (prior?.count ?? 0) + 1, since: prior?.since ?? at, at, message: clip(String(error?.message ?? error ?? ''), 300) }
      return true
    },
    ok(botId, kind) {
      if (store[botId]?.[kind] === undefined) return false
      delete store[botId][kind]
      if (Object.keys(store[botId]).length === 0) delete store[botId]
      return true
    },
    view(known = () => true) {
      const byBot = {}
      for (const [botId, byKind] of Object.entries(store)) {
        if (!known(botId)) continue
        const shown = BACKGROUND_KINDS.filter(kind => (byKind[kind]?.count ?? 0) >= shownAfter)
          .map(kind => ({ kind, count: byKind[kind].count, since: byKind[kind].since, at: byKind[kind].at }))
        if (shown.length > 0) byBot[botId] = shown
      }
      return byBot
    },
  }
}

export function install(rt) {
  const path = join(rt.home, 'background-health.json')
  let book
  const data = () => {
    if (book === undefined) {
      let value = {}
      try {
        const read = JSON.parse(readFileSync(path, 'utf8'))
        if (read !== null && typeof read === 'object' && !Array.isArray(read)) value = read
      } catch {}
      book = healthBook(value, { shownAfter: rt.config?.backgroundShownAfter ?? HEALTH.shownAfter })
    }
    return book
  }
  let writing = Promise.resolve()
  const persist = () => {
    writing = writing.then(async () => {
      if (rt.readOnly?.() !== undefined) return
      await mkdir(dirname(path), { recursive: true })
      const temp = `${path}.${process.pid}.tmp`
      await writeFile(temp, JSON.stringify(data().store, null, 2), 'utf8')
      await replaceFile(temp, path)
    }).catch(error => rt.warn('ds-bot: saving the background health failed: %s', error?.message ?? error))
    return writing
  }
  rt.qiaoBackgroundFailed = (botId, kind, error) => {
    if (data().failed(botId, kind, error)) void persist()
  }
  rt.qiaoBackgroundOk = (botId, kind) => {
    if (data().ok(botId, kind)) void persist()
  }
  // Per Bot still on the team: [{ kind, count, since, at }] for the kinds failed HEALTH.shownAfter times in a row.
  rt.qiaoBackgroundView = () => data().view(botId => rt.botOf?.(botId) !== undefined)
  rt.qiaoBackgroundSettle = () => writing
}

// What Qiao's Bot pages remember between launches: the Agent/Bot mode, how far
// each chat was read, what Agent mode hides, and how the team sidebar is laid
// out (`sidebar`: which sections are folded; `tasks`: whether the status card
// above the composer is open). Qiao starts dsh on a new port
// each launch (--port 0), so the page's localStorage starts empty every time;
// these live in a small file beside the team instead (qiao-ui.json).
//  - `ui-prefs` reads them;
//  - `set-ui-prefs` ({ patch }) replaces the listed keys.
// Neither touches the team, so a user who only uses Agent mode gets no team from
// them, and both answer while another dsh holds the team (read-only).
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { replaceFile } from '../src/host/files.js'
import { cleanOnboarding } from './onboarding.js'

export const UI_PREFS_FILE = 'qiao-ui.json'
// device: which of the user's computers the Bot page shows (dsh-qiao-remote), null for this one.
// onboarding: what the first-run question got (qiao/onboarding.js checks it).
// mentions: group @ to people (dsh-qiao-bot createMentionWatch): `seen`, how far each group's 「@我」 was read
// (seq), and `muted`, the groups whose notifications the user turned off.
// botPanel: the Bot panel on the computer, { open, hinted }: whether a Bot's chat opens with it (one
// choice for all Bots), whether the 「点这里可以重新打开」 bubble was shown once already, and the width
// the user dragged it to (pixels; none is the default); `room`: a group's page opens with its panel (the
// user opened it there; groups start without it).
const KEYS = ['mode', 'seen', 'hide', 'sidebar', 'device', 'tasks', 'onboarding', 'botPanel', 'mentions']
const MAX_BYTES = 256 * 1024

const invalid = message => Object.assign(new Error(message), { code: 'bot/invalid' })

// The keys of a patch that may be saved, checked.
export function cleanPatch(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw invalid('Nothing to save')
  const out = {}
  for (const key of KEYS) {
    if (!(key in patch)) continue
    const value = patch[key]
    if (key === 'mode') {
      if (value !== 'agent' && value !== 'bot') throw invalid('mode is agent or bot')
    } else if (key === 'device') {
      if (value !== null && (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value))) throw invalid('device is a device id or null')
    } else if (key === 'botPanel') {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalid('botPanel is an object')
      const bad = Object.entries(value).find(([name, flag]) => (name === 'width' ? !(Number.isInteger(flag) && flag >= 280 && flag <= 1200) : !['open', 'hinted', 'room'].includes(name) || typeof flag !== 'boolean'))
      if (bad !== undefined) throw invalid('botPanel holds open, hinted and room (true or false) and width (a whole number of pixels, 280 to 1200)')
    } else if (value !== null && (typeof value !== 'object' || Array.isArray(value))) {
      throw invalid(`${key} is an object`)
    }
    out[key] = key === 'onboarding' && value !== null ? cleanOnboarding(value, invalid) : value
  }
  return out
}

export function install(rt) {
  const path = join(rt.home, UI_PREFS_FILE)
  // One write at a time, each on top of the last.
  let writing = Promise.resolve()

  async function readUiPrefs() {
    try {
      const value = JSON.parse(await readFile(path, 'utf8'))
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
    } catch {
      return {}
    }
  }

  function saveUiPrefs(patch) {
    const clean = cleanPatch(patch)
    const run = writing.then(async () => {
      const next = { ...(await readUiPrefs()), ...clean }
      const text = JSON.stringify(next)
      if (Buffer.byteLength(text) > MAX_BYTES) throw invalid('Too much to save')
      await mkdir(rt.home, { recursive: true })
      const temp = `${path}.${process.pid}.tmp`
      await writeFile(temp, text)
      await replaceFile(temp, path)
      return next
    })
    writing = run.catch(() => {})
    return run
  }

  Object.assign(rt, { readUiPrefs, saveUiPrefs })
}

// Every Bot wears a Qiao avatar ("巧仔头像", drawn live by qiao/pfp/pfp.js in the
// page) or a photo the user uploaded.
//  - avatar.pfp: the look, as a query string. A preset's is spelled out in full
//    ("head=round&skin=cream&hair=bob&…", qiao/pfp/presets.json); a generated one
//    is "seed=N", which pfp.js turns into the same look on every computer.
//  - avatar.image: an uploaded photo, shown as it is, ahead of any look. Earlier
//    versions also saved botpfp.com pictures here, which were never licensed: those
//    (pfp/retired.json, by SHA-256) are not shown, and the Bot gets a look instead.
// `avatar-presets` answers with the named looks for the picker. A Bot without a
// look or picture of its own is shown one worked out here (shownAvatars), without
// storing it: a preset nobody else in the team shows, and once every preset is
// taken, a generated look.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AVATAR_PFP } from '../src/host/constants.js'

export const PRESETS_FILE = join(dirname(fileURLToPath(import.meta.url)), 'pfp', 'presets.json')
export const RETIRED_FILE = join(dirname(fileURLToPath(import.meta.url)), 'pfp', 'retired.json')
// The Main Bot of a new team starts as this one.
export const MAIN_PRESET = 'xiaoqiao'
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/

export function readPresets(file = PRESETS_FILE) {
  let index
  try {
    index = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
  if (!Array.isArray(index)) return []
  const out = []
  const seen = new Set()
  for (const entry of index) {
    const id = entry?.id
    const pfp = entry?.pfp
    if (typeof id !== 'string' || !ID.test(id) || seen.has(id)) continue
    if (typeof pfp !== 'string' || !AVATAR_PFP.test(pfp)) continue
    seen.add(id)
    out.push(typeof entry.label === 'string' && entry.label ? { id, label: entry.label.slice(0, 40), pfp } : { id, pfp })
  }
  return out
}

export const loadPresets = async (file = PRESETS_FILE) => readPresets(file)

let shipped
const presets = () => (shipped ??= readPresets())

let retired
const retiredSet = () => (retired ??= (() => {
  try {
    return new Set(JSON.parse(readFileSync(RETIRED_FILE, 'utf8')).sha256)
  } catch {
    return new Set()
  }
})())
const checked = new Map()
// Whether avatar.image is one of the retired botpfp pictures (remembered per image).
export function isRetired(image, set = retiredSet()) {
  if (typeof image !== 'string' || !image.startsWith('data:image/webp;')) return false
  let hit = checked.get(image)
  if (hit === undefined) {
    hit = set.has(createHash('sha256').update(image).digest('hex'))
    if (checked.size > 500) checked.clear()
    checked.set(image, hit)
  }
  return hit
}
// The photo a Bot shows: avatar.image unless it is a retired botpfp picture.
const photoOf = bot => typeof bot?.avatar?.image === 'string' && !isRetired(bot.avatar.image) ? bot.avatar.image : undefined

// FNV-1a, so the same seed picks the same look on every computer.
function hash(text) {
  let value = 0x811c9dc5
  for (const char of String(text)) value = Math.imul(value ^ char.codePointAt(0), 0x01000193) >>> 0
  return value
}

// A generated look for `seed` that is not in `used` and is not `avoid`.
export function generatedFor(seed, { used = new Set(), avoid } = {}) {
  const base = hash(seed)
  for (let salt = 0; ; salt++) {
    const pfp = `seed=${(base + Math.imul(salt, 0x9e3779b1)) >>> 0}`
    if (!used.has(pfp) && pfp !== avoid) return pfp
  }
}

// A look for `seed`: a preset no other Bot shows while any is left (never
// `avoid`), then a generated one. `id` asks for that preset when it is free.
export function presetFor(seed, { used = new Set(), avoid, id, list = presets() } = {}) {
  const free = preset => !used.has(preset.pfp) && preset.pfp !== avoid
  const wanted = id === undefined ? undefined : list.find(preset => preset.id === id)
  if (wanted && free(wanted)) return wanted.pfp
  if (list.length > 0) {
    const start = hash(seed) % list.length
    for (let index = 0; index < list.length; index++) {
      const preset = list[(start + index) % list.length]
      if (free(preset)) return preset.pfp
    }
  }
  return generatedFor(seed, { used, avoid })
}

// What the page shows for each Bot: its photo, else its own look, else a look
// worked out from the team, the same every time and on every computer. The Bot
// the store marked with the whale (小巧, the team's first Main Bot, once) shows
// MAIN_PRESET, which no other Bot is given; the rest, oldest first, each a preset
// no Bot before it shows, and generated looks once the presets run out. Nothing is
// written, so older teams need no migration, and a Bot keeps a look only once the
// user picks one.
export function shownAvatars(state, list = presets()) {
  const out = new Map()
  const bots = Object.values(state?.bots ?? {}).filter(Boolean)
  const used = new Set(bots.filter(bot => typeof bot.avatar?.pfp === 'string' && photoOf(bot) === undefined).map(bot => bot.avatar.pfp))
  const main = list.find(preset => preset.id === MAIN_PRESET)?.pfp
  if (main) used.add(main)
  const order = [...bots].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || String(a.id).localeCompare(String(b.id)))
  for (const bot of order) {
    const photo = photoOf(bot)
    if (photo !== undefined) {
      out.set(bot.id, { image: photo })
      continue
    }
    if (typeof bot.avatar?.pfp === 'string') {
      out.set(bot.id, { pfp: bot.avatar.pfp })
      continue
    }
    const whale = bot.avatar?.shape === 'whale'
    const pfp = whale && main ? main : presetFor(bot.id, { used, list })
    out.set(bot.id, { pfp })
    used.add(pfp)
  }
  return out
}

export function install(rt) {
  Object.assign(rt, {
    avatarPresets: async () => presets(),
    shownAvatars: () => shownAvatars(rt.state),
  })
}

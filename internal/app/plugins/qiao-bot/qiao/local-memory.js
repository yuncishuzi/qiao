// What Qiao remembers about the user, kept on this computer: the same few requests qiao/kb-memory.js makes to the
// knowledge base's /v1/memory, answered from one file (<home>/memory/user.json), for a Qiao with no cloud.
// Nothing here leaves the computer.
//  - Reads and writes run one after another; a write goes to a new file that then replaces the old one.
//  - A file that cannot be read is never written over: every request fails until the user has looked at it.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const ORDER = ['constraint', 'preference', 'feedback', 'project', 'fact']
const PROFILE_CHARS = 2400 // what every conversation starts with; the rest is one recall away
const MAX_ENTRIES = 2000
const SIMILAR = 0.6

const plain = text => String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '')
const pairs = (text) => {
  const letters = [...plain(text)]
  return new Set(letters.length < 2 ? letters : letters.slice(1).map((letter, index) => letters[index] + letter))
}
/** How much two entries share, 0 to 1. */
export function alike(a, b) {
  const [left, right] = [pairs(a), pairs(b)]
  if (left.size === 0 || right.size === 0) return 0
  let both = 0
  for (const pair of left) if (right.has(pair)) both += 1
  return 2 * both / (left.size + right.size)
}

/** The entries every conversation starts with: what must never be done first and whole, then the newest of each type. */
export function profileOf(memories) {
  const newest = [...memories].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
  const out = newest.filter(item => item.type === 'constraint')
  let left = PROFILE_CHARS
  for (const type of ORDER.slice(1)) {
    for (const item of newest) {
      if ((ORDER.includes(item.type) ? item.type : 'fact') !== type || item.content.length > left) continue
      left -= item.content.length
      out.push(item)
    }
  }
  return out
}

const fail = (message, status) => Object.assign(new Error(message), status === undefined ? {} : { status })

/** @returns `(method, path, body)` as kb-memory.js's call: the answer, or an error with the HTTP status it would have had. */
export function localMemory(file, { now = () => new Date() } = {}) {
  let memories
  let line = Promise.resolve()

  async function load() {
    if (memories !== undefined) return
    let text
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if (error?.code !== 'ENOENT') throw fail(`The user memory on this computer could not be read (${error?.code ?? 'error'}).`)
      memories = []
      return
    }
    let saved
    try { saved = JSON.parse(text) } catch { /* below */ }
    if (!Array.isArray(saved?.memories) || !saved.memories.every(item => typeof item?.id === 'string' && typeof item.content === 'string')) throw fail('The user memory file on this computer is damaged, so nothing is written over it.')
    memories = saved.memories
  }
  async function save(next) {
    const temp = `${file}.${process.pid}.tmp`
    await mkdir(dirname(file), { recursive: true })
    try {
      await writeFile(temp, `${JSON.stringify({ version: 1, memories: next }, null, 2)}\n`, { mode: 0o600 })
      await rename(temp, file)
    } catch (error) {
      await rm(temp, { force: true }).catch(() => {})
      throw error
    }
    memories = next
  }

  async function answer(method, path, body) {
    const { pathname } = new URL(path, 'http://local')
    await load()
    if (method === 'GET' && pathname === '/v1/memory') return { memories: structuredClone(memories) }
    if (method === 'GET' && pathname === '/v1/memory/profile') return { memories: structuredClone(profileOf(memories)) }
    if (method === 'POST' && pathname === '/v1/memory') {
      const content = String(body?.content ?? '').trim()
      if (content === '') throw fail('Write the entry to save.', 400)
      const replaces = new Set(body.replaces ?? [])
      if (![...replaces].every(id => memories.some(item => item.id === id))) throw fail('The entry to replace is gone.', 409)
      const kept = memories.filter(item => !replaces.has(item.id))
      const same = kept.find(item => plain(item.content) === plain(content))
      if (same !== undefined && replaces.size === 0) return { memory: same, superseded: [], similar: [], deduplicated: true }
      const added = {
        id: `mem_${randomUUID()}`, content, type: ORDER.includes(body.type) ? body.type : 'fact', origin: body.origin ?? 'auto', updated_at: now().toISOString(),
        ...(Array.isArray(body.about) && body.about.length > 0 ? { about: body.about } : {}),
      }
      const next = [...kept.filter(item => item !== same), added]
      if (next.length > MAX_ENTRIES) throw fail('The user memory is full. Forget entries that no longer matter first.', 400)
      await save(next)
      const similar = kept.filter(item => item !== same).map(item => [alike(item.content, content), item]).filter(([score]) => score >= SIMILAR).sort((a, b) => b[0] - a[0]).map(([, item]) => item)
      return { memory: added, superseded: [...replaces], similar }
    }
    const one = /^\/v1\/memory\/([^/]+)$/.exec(pathname)
    if (method === 'DELETE' && one !== null) {
      const id = decodeURIComponent(one[1])
      if (!memories.some(item => item.id === id)) throw fail('That entry is gone.', 404)
      await save(memories.filter(item => item.id !== id))
      return undefined
    }
    // The weekly tidy runs in qiao/memory-tidy.js when there is no server that does it.
    throw fail(`The user memory on this computer does not answer ${method} ${pathname}.`, 404)
  }
  return (method, path, body) => {
    const run = line.then(() => answer(method, path, body))
    line = run.catch(() => {})
    return run
  }
}

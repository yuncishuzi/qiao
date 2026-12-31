// Browsing the computer's folders from the phone (spec §24). Upstream's 'folder-list'
// lists folders only when DSH runs its browse picker (a DSH served to a remote browser);
// the desktop app uses the native dialog instead, which a phone cannot open, so the phone
// could only pick folders the team had already used. Here 'folder-list' falls back to a
// listing of its own when there is no browse picker, in the browse picker's shape: the
// child folders of one level (hidden ones flagged, not left out), the crumbs from the root
// down, and the user's home. Choosing a folder still goes through update-bot / update-room /
// team-workspace, which refuse Qiao's own data as before.
import { opendir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, posix, resolve, win32 } from 'node:path'

/** Child folders one listing carries at most (as DSH's browse picker). */
export const MAX_ENTRIES = 1000

const fullyQualified = path => (process.platform === 'win32' ? win32.isAbsolute(path) && /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/.test(path) : posix.isAbsolute(path))

function crumbsOf(target) {
  const crumbs = []
  for (let current = target; ; current = dirname(current)) {
    const parent = dirname(current)
    crumbs.unshift({ name: parent === current ? current : basename(current), path: current, hidden: false })
    if (parent === current) return crumbs
  }
}

/**
 * One level of folders on this computer; with `files`, its files too (after the folders,
 * marked `file` with their size), for a web page's file chooser worked from the phone (§27).
 * @param path - a full path; empty or missing lists the home folder.
 * @returns { path, home, crumbs, entries: [{ name, path, hidden, file?, size? }], truncated }
 */
export async function listFolders(path, signal, { max = MAX_ENTRIES, files = false } = {}) {
  const home = homedir()
  if (path !== undefined && path !== '' && !fullyQualified(path)) throw new Error(`Cannot list "${path}": give the full path of the folder`)
  const target = resolve(path || home)
  const names = []
  const fileNames = []
  let dir
  try {
    dir = await opendir(target)
  } catch (error) {
    throw new Error(`Cannot list ${target}: ${error?.code ?? error?.message ?? error}`)
  }
  try {
    for await (const entry of dir) {
      signal?.throwIfAborted()
      if (entry.isDirectory()) names.push(entry.name)
      else if (entry.isSymbolicLink()) {
        // A link counts as what it leads to.
        const info = await stat(join(target, entry.name)).catch(() => undefined)
        if (info?.isDirectory()) names.push(entry.name)
        else if (files && info?.isFile()) fileNames.push(entry.name)
      } else if (files && entry.isFile()) fileNames.push(entry.name)
    }
  } finally {
    // for await closes the folder when it ends; this covers an abort mid-way.
    await dir.close().catch(() => {})
  }
  names.sort((a, b) => a.localeCompare(b))
  fileNames.sort((a, b) => a.localeCompare(b))
  const folders = names.slice(0, max).map(name => ({ name, path: join(target, name), hidden: name.startsWith('.') }))
  const room = Math.max(0, max - folders.length)
  const fileEntries = await Promise.all(fileNames.slice(0, room).map(async (name) => {
    const size = await stat(join(target, name)).then(info => info.size, () => 0)
    return { name, path: join(target, name), hidden: name.startsWith('.'), file: true, size }
  }))
  return {
    path: target,
    home,
    crumbs: crumbsOf(target),
    entries: [...folders, ...fileEntries],
    truncated: names.length + fileNames.length > max,
  }
}

export function install(rt) {
  const folderEndpoint = rt.folderEndpoint
  if (typeof folderEndpoint !== 'function') return
  const browsePicker = () => {
    try {
      return rt.ctx.get?.('directoryPicker')?.capability()?.kind === 'browse'
    } catch {
      return false
    }
  }
  rt.folderEndpoint = async (endpoint, body, signal) => {
    // Files are listed here whatever the picker: DSH's browse picker lists folders only.
    if (endpoint === 'folder-list' && (body?.files === true || !browsePicker())) return listFolders(typeof body?.path === 'string' ? body.path : '', signal, { files: body?.files === true })
    const result = await folderEndpoint(endpoint, body, signal)
    // Pages read `browse` to offer the folder browser; the native dialog stays the computer's own.
    return endpoint === 'folders' ? { ...result, browse: true } : result
  }
}

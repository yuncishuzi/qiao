// A file a Bot hands over (DSH's `present`) from the system's temporary folders (/tmp, /private/tmp,
// macOS's per-user /var/folders/…/T, the OS tmpdir) is copied into the Bot's folder first, under
// 交付文件/<day>/, and `present` hands over the copy. macOS and Windows empty those folders on their
// own, and a picture the user was given would turn into a grey "missing" tile in the chat and the
// 文件 tab a few days later (knowledge-base design/qiao-bot-files).
//
// Done in the host on `tools/execute` (after the approval and privacy checks of `tools/pre-execute`,
// before the tool body runs), not asked of the model: the tool's own result then says the new path,
// and the deliverables/presented event names the copy. Only a Bot's sessions; an Agent session's
// folder is the user's project, where Qiao does not drop files on its own.
//
// The same source (path, size, mtime) presented again in this run reuses its copy. A copy that fails
// (no folder, disk full, over COPY_LIMIT) leaves the original path: handing over still works.
import { copyFile, mkdir, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path'

export const DELIVERED_DIR = '交付文件'
const COPY_LIMIT = 1024 * 1024 * 1024

const TEMP_ROOTS = ['/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/var/folders', '/private/var/folders']

let tempRoots
async function roots() {
  tempRoots ??= Promise.all([...TEMP_ROOTS, tmpdir()].map(root => realpath(root).catch(() => root)))
    .then(list => [...new Set([...TEMP_ROOTS, tmpdir(), ...list])].filter(root => typeof root === 'string' && root !== '' && root !== sep))
  return tempRoots
}

const inside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)

/** Whether `path` (absolute, real) is in a temporary folder. `list` is for tests. */
export async function isTempPath(path, list) {
  if (typeof path !== 'string' || !isAbsolute(path)) return false
  return (list ?? await roots()).some(root => inside(path, root))
}

/** Local day, YYYY-MM-DD, the way 生成的图片/<day> is named. */
export function dayName(time = Date.now()) {
  const date = new Date(time)
  const pad = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** A name in `dir` that is not taken: name.png, name (2).png, … */
async function freeName(dir, name) {
  const ext = extname(name)
  const stem = ext === '' ? name : name.slice(0, -ext.length)
  for (let n = 1; ; n++) {
    const candidate = join(dir, n === 1 ? name : `${stem} (${n})${ext}`)
    if (await stat(candidate).then(() => false, () => true)) return candidate
  }
}

/**
 * Copies the temporary files among `files` (present's `files` argument) into `folder`/交付文件/<day>/.
 * @returns the files with the copies' paths, or undefined when none changed.
 */
export async function keepTempFiles(files, { folder, cwd = folder, now = Date.now(), copies = new Map(), tempList } = {}) {
  if (!Array.isArray(files) || typeof folder !== 'string' || !isAbsolute(folder)) return undefined
  let changed = false
  const out = []
  for (const file of files) {
    const path = typeof file === 'string' ? file : file?.path
    if (typeof path !== 'string' || path.trim() === '') { out.push(file); continue }
    try {
      const real = await realpath(isAbsolute(path) || typeof cwd !== 'string' ? path : resolve(cwd, path))
      if (!await isTempPath(real, tempList) || await isTempPath(await realpath(folder), tempList)) { out.push(file); continue }
      const info = await stat(real)
      if (!info.isFile() || info.size > COPY_LIMIT) { out.push(file); continue }
      const key = `${real}\u0000${info.size}\u0000${info.mtimeMs}`
      let copy = copies.get(key)
      if (copy === undefined || await stat(copy).then(() => false, () => true)) {
        const dir = join(folder, DELIVERED_DIR, dayName(now))
        await mkdir(dir, { recursive: true })
        copy = await freeName(dir, basename(real))
        await copyFile(real, copy)
        copies.set(key, copy)
      }
      out.push(typeof file === 'string' ? copy : { ...file, path: copy })
      changed = true
    } catch {
      out.push(file)
    }
  }
  return changed ? out : undefined
}

export function install(rt) {
  const { ctx } = rt
  const copies = new Map()
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name !== 'present') return next()
    const session = exec.agent?.session
    const sessionId = session?.id ?? exec.agent?.id
    if (sessionId === undefined || !rt.isBotSession?.(sessionId)) return next()
    const args = exec.arguments
    if (args === null || typeof args !== 'object' || !Array.isArray(args.files)) return next()
    const folder = rt.sessionFolder?.(session ?? exec.agent)
    const files = await keepTempFiles(args.files, { folder, copies }).catch(() => undefined)
    if (files !== undefined) exec.arguments = { ...args, files }
    return next()
  })
}

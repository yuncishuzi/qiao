// Qiao loads qiao-bot from its own plugins directory, outside any node_modules tree,
// so the host's imports of dsh packages cannot resolve by walking up from here. The
// modules in this folder load them from the dsh runtime Qiao launched instead, so the
// plugin shares dsh's own instances: QIAO_DSH_PACKAGE is that runtime's
// @deepseek-ai/dsh/package.json (Qiao's launcher sets it); without it, the runtime the
// current node belongs to (vendor/dsh/node, as in the tests), and last the entry
// script. Same as scripts/browser-skill/qiao-dsh.mjs, plus dshResolve for the paths
// diagnostics.js reads.
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const beside = join(dirname(process.execPath), 'node_modules', '@deepseek-ai', 'dsh', 'package.json')
const anchor = process.env.QIAO_DSH_PACKAGE || (existsSync(beside) ? beside : process.argv[1])
const dshRequire = createRequire(anchor)

function pick(target) {
  if (typeof target === 'string') return target
  if (target && typeof target === 'object') return pick(target.import ?? target.default)
  return undefined
}

// The ESM entry of the package as dsh would import it: the `import` or `default`
// condition, never `require`, so the plugin shares dsh's instance. A subpath
// (`@deepseek-ai/dsh-plugin-manager/catalog`) goes through the package's
// `exports` entry for it.
export function dshResolve(specifier) {
  const parts = specifier.split('/')
  const nameLength = specifier.startsWith('@') ? 2 : 1
  const name = parts.slice(0, nameLength).join('/')
  const subpath = parts.length > nameLength ? `./${parts.slice(nameLength).join('/')}` : '.'
  for (const dir of dshRequire.resolve.paths(name) ?? []) {
    const root = join(dir, ...name.split('/'))
    const manifest = join(root, 'package.json')
    if (!existsSync(manifest)) continue
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
    const map = pkg.exports && typeof pkg.exports === 'object' && Object.keys(pkg.exports).some(key => key.startsWith('.')) ? pkg.exports : undefined
    if (subpath !== '.') {
      const entry = pick(map?.[subpath])
      if (entry === undefined) break
      return pathToFileURL(join(root, entry)).href
    }
    const exported = map !== undefined ? map['.'] : pkg.exports
    const entry = pick(exported) ?? pkg.module ?? pkg.main ?? 'index.js'
    return pathToFileURL(join(root, entry)).href
  }
  throw new Error(`qiao-bot: ${specifier} not found in the dsh runtime (resolved from ${anchor})`)
}

export function dshImport(specifier) {
  return import(dshResolve(specifier))
}

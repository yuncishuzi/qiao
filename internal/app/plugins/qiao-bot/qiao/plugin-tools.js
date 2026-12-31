// A platform the user connected with a dsh plugin is reached through the plugin's tools, not around them (kb rule-packs
// design §20.3a-2/3, 2026-12-12; the second 远山 export). Light framework on only.
//
// 远山's 小巧 and its members lost the acmemcp plugin's tools (mcp__acme__*) and went on by reading the plugin's login
// (~/.config/acmemcp/credentials.json: the refresh token), caching it in the workspace (tok.txt, token.json) and writing
// their own lib.js against the board's API: writes no gate could read well (§20.2-7). The user wants the Bots able to
// call the whole API: the plugin's own general tools (acme_api / acme_write / acme_write_batch) are the way, a script is not
// shut off (user 12-12). So:
//
// - 2, a plugin's login read by a Bot: `read` / `grep` / … on such a file, or a shell command (or a script it runs)
//   naming one, waits on the host's card every time (full access too), and 执行 lets this one call through, nothing
//   kept. The card and the tool's result say whose login it is and which of its tools to use instead. A plugin's login
//   is `~/.config/<the plugin's name, its short name or its MCP server's name>/credentials*`, a path the plugin lists in
//   its package.json (`dsh.qiao.secrets`: ["~/.config/x/auth.json", …], optional), and a token cache a Bot wrote into
//   the workspace (tok.txt, token.txt, token.json, *_token.json, *-token.json; not under node_modules). Nothing at all is judged when no
//   third-party plugin is installed. This guards against a Bot going around the tools, not against the user.
// - 3, a network write to a platform a plugin serves (the addresses in its patch, `dsh.qiao.hosts`, the baseUrl in its
//   credentials file): qiao/outward.js's card adds that the plugin's tools do it and can be set to not ask again (the
//   tool's own grant), and the Bot's result says to use them.
//
// The plugins are read from the web profile's manifest (<DSH_HOME>/profiles/web/package.json: selected third-party
// bundles) and each package's files; read again when the manifest changes.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createUserMessage } from '../src/dsh/dsh-llm.js'
import { pathOf, scriptTexts, commandDir, urlsIn } from './bottom-lines.js'
import { normalPath, within } from './grants.js'
import { lightOn } from './rules.js'
import { toolNames } from '../src/dsh/tool-names.js'

const OFFICIAL = '@deepseek-ai/'
const NOTE_KIND = 'qiao-plugin-tools'
// A token a Bot cached in the workspace: narrow names only (review 12-12: tokens.json, special_tokens_map.json and
// anything under node_modules are a model's or a package's files).
const CACHE_NAME = /^(?:tok\.txt|token\.txt|token\.json|[\w.-]+[_-]token\.json)$/i
// The general tools a plugin's MCP server most likely has for the whole API.
const API_TOOL = /(?:^|_)(?:api|write|request|http|call|batch)(?:_|$)/i
const FILE_TOOLS = new Set(['read', 'read_file', 'grep', 'glob', 'write', 'edit', 'multi_edit', 'read_image', 'document_render', 'sheet_read'])
const SHELLS = new Set(['bash', 'pwsh', 'powershell', 'shell'])

const readJson = (read, path) => { try { return JSON.parse(read(path)) } catch { return undefined } }
const shortNames = name => {
  const bare = String(name).replace(/^@[^/]+\//, '')
  return [...new Set([bare, bare.replace(/^dsh-/, '').replace(/[-_](?:qiao|dsh|plugin|mcp)$/i, '')].map(one => one.toLowerCase()).filter(one => one.length >= 2))]
}

/**
 * The third-party plugins of a dsh home: [{ name, title, server, bases, configDirs (normalPath keys), secrets
 * (normalPath keys, `*` allowed in the last part), hosts, apiTools }]. `read` and `list` are fs readers (for tests). Pure
 * apart from them.
 */
export function pluginsOf(dshHome, { home = homedir(), read = path => readFileSync(path, 'utf8'), list = path => readdirSync(path) } = {}) {
  const profile = join(dshHome, 'profiles', 'web')
  const manifest = readJson(read, join(profile, 'package.json'))
  if (manifest === undefined) return []
  const deps = manifest.dependencies && typeof manifest.dependencies === 'object' ? manifest.dependencies : {}
  const bundles = Array.isArray(manifest.dsh?.profile?.bundles) ? manifest.dsh.profile.bundles : []
  const out = []
  for (const name of bundles) {
    if (typeof name !== 'string' || name === '' || name.startsWith(OFFICIAL) || !Object.hasOwn(deps, name)) continue
    const dir = join(profile, 'node_modules', ...name.split('/'))
    const pkg = readJson(read, join(dir, 'package.json')) ?? {}
    const patches = ['cordis.patch.yml', typeof pkg.dsh?.bundle?.patch === 'string' ? pkg.dsh.bundle.patch : undefined].filter(Boolean)
    const patch = [...new Set(patches)].map(file => { try { return read(join(dir, file)) } catch { return '' } }).join('\n')
    const server = /\bserverName\s*:\s*['"]?([\w-]+)/.exec(patch)?.[1]
    const locale = ['zh-CN', 'zh', 'en'].map(lang => readJson(read, join(dir, 'locale', `${lang}.json`))?.meta?.title).find(title => typeof title === 'string' && title.trim() !== '')
    const qiao = pkg.dsh?.qiao && typeof pkg.dsh.qiao === 'object' ? pkg.dsh.qiao : {}
    const bases = [...new Set([...shortNames(name), ...(server ? [server.toLowerCase()] : [])])]
    const configDirs = bases.map(base => normalPath(join(home, '.config', base), home)).filter(Boolean)
    const hosts = new Set(urlsIn(patch).map(url => url.host).filter(host => host !== '?'))
    for (const host of Array.isArray(qiao.hosts) ? qiao.hosts : []) if (typeof host === 'string' && host.trim() !== '') hosts.add(host.trim().toLowerCase())
    // The platform its login is for: the baseUrl in the credentials file (only the host is kept).
    for (const base of bases) {
      const folder = join(home, '.config', base)
      let names = []
      try { names = list(folder) } catch { names = [] }
      for (const file of names.filter(one => /^credentials.*\.json$/i.test(one))) {
        const url = readJson(read, join(folder, file))?.baseUrl
        if (typeof url === 'string') for (const one of urlsIn(url)) if (one.host !== '?') hosts.add(one.host)
      }
    }
    const secrets = (Array.isArray(qiao.secrets) ? qiao.secrets : []).filter(one => typeof one === 'string' && one.trim() !== '').map(one => normalPath(one.trim().replace(/^~(?=$|[\\/])/, home.replace(/\\/g, '/')), home)).filter(Boolean)
    const apiTools = (Array.isArray(qiao.apiTools) ? qiao.apiTools : []).filter(one => typeof one === 'string' && /^[\w-]+$/.test(one))
    out.push({ name, title: (locale ?? name).trim(), server, bases, configDirs, secrets, hosts: [...hosts], apiTools })
  }
  return out
}

const globMatch = (key, pattern) => {
  if (!pattern.includes('*')) return key === pattern
  const re = new RegExp(`^${pattern.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`)
  return re.test(key)
}
const baseOf = key => key.split('/').at(-1)

/**
 * Whose login a path (normalPath's key) is: { plugin (or undefined for a token cache it cannot pin on one), kind:
 * 'credentials' | 'declared' | 'cache' }, or undefined. `roots`: the workspace's folders (normalPath keys). Pure.
 */
export function secretOf(key, plugins, { roots = [], dirs = false } = {}) {
  if (typeof key !== 'string' || key === '' || plugins.length === 0) return undefined
  const name = baseOf(key)
  for (const plugin of plugins) {
    if (plugin.secrets.some(pattern => globMatch(key, pattern))) return { plugin, kind: 'declared' }
    // credentials*, a wildcard over the plugin's folder (~/.config/x/*), and with `dirs` (grep / glob) the folder itself.
    if ((/^credentials/i.test(name) || name.includes('*')) && plugin.configDirs.some(dir => within(key, dir) && key !== dir)) return { plugin, kind: 'credentials' }
    if (dirs && plugin.configDirs.includes(key)) return { plugin, kind: 'credentials' }
  }
  if (CACHE_NAME.test(name) && !key.split('/').includes('node_modules') && roots.some(root => within(key, root))) {
    const served = plugins.filter(plugin => plugin.server !== undefined)
    return { plugin: served.length === 1 ? served[0] : plugins.length === 1 ? plugins[0] : undefined, kind: 'cache' }
  }
  return undefined
}

// Words of a command that may be paths: quoted strings whole, and plain words.
const wordsOf = text => {
  const out = []
  for (const match of String(text ?? '').matchAll(/(['"])((?:(?!\1)[^\n]){1,400})\1|[^\s'"`;|&()<>,]+/g)) {
    const word = match[2] ?? match[0]
    out.push(word, ...word.split(/[=,]/).filter(part => part !== word))
  }
  return out
}

/** The plugin logins a command's text names: [{ plugin, kind, path }]. Pure. */
export function secretsIn(text, plugins, { cwd, home = homedir(), roots = [] } = {}) {
  if (plugins.length === 0) return []
  const found = new Map()
  // One per plugin and kind: the same file spelled two ways is one.
  const add = (hit, path) => { const key = `${hit?.plugin?.name ?? ''}|${hit?.kind}`; if (hit !== undefined && !found.has(key)) found.set(key, { ...hit, path }) }
  for (const word of wordsOf(text)) {
    const at = pathOf(word.replace(/^(?:file:\/\/)/i, ''), cwd, home)
    if (at !== undefined) add(secretOf(at.key, plugins, { roots }), at.key)
  }
  // `join(homedir(), '.config/x/credentials.json')`, `$HOME/.config/x/…` and other ways of building it.
  for (const plugin of plugins) {
    for (const base of plugin.bases) {
      // As one path, or in pieces: join(home, '.config', 'x', 'credentials.json'); a wildcard over the folder too.
      const sep = '(?:[\\\\/]+|[\'"`]\\s*[,+]\\s*[\'"`])'
      const re = new RegExp(`\\.config${sep}${base.replace(/[.+?^${}()|[\]\\]/g, '\\$&')}${sep}(credentials[\\w.-]*|\\*[\\w.*-]*)`, 'i')
      const match = re.exec(String(text ?? ''))
      if (match) add({ plugin, kind: 'credentials' }, `~/.config/${base}/${match[1]}`)
    }
  }
  return [...found.values()]
}

/** The plugin serving any of these hosts (a subdomain too), or undefined. Pure. */
export function pluginForHosts(hosts, plugins) {
  const wanted = (hosts ?? []).map(host => String(host).toLowerCase()).filter(host => host !== '?')
  return plugins.find(plugin => plugin.hosts.some(own => wanted.some(host => host === own || host.endsWith(`.${own}`))))
}

/** The tools to name: the plugin's own list, else the session's general ones under mcp__<server>__. Pure. */
export function toolsOf(plugin, toolNames = []) {
  if (plugin?.server === undefined) return { prefix: undefined, names: [], loaded: false }
  const prefix = `mcp__${plugin.server}__`
  const loaded = [...new Set(toolNames.filter(name => typeof name === 'string' && name.startsWith(prefix)).map(name => name.slice(prefix.length)))]
  const declared = plugin.apiTools.filter(name => loaded.length === 0 || loaded.includes(name))
  const names = (declared.length > 0 ? declared : loaded.filter(name => API_TOOL.test(name))).slice(0, 3)
  return { prefix, names, loaded: loaded.length > 0 }
}

const toolWords = (plugin, tools, zh) => {
  if (tools.prefix === undefined) return zh ? `${plugin.title} 插件的工具` : `the tools of the ${plugin.title} plugin`
  const some = tools.names.length > 0 ? (zh ? `（如 ${tools.names.join(' / ')}）` : ` (such as ${tools.names.join(' / ')})`) : ''
  return zh ? `${tools.prefix} 的通用接口工具${some}` : `the general API tools ${tools.prefix}*${some}`
}

/** The card's lines for a plugin login read: { zh, en }. Pure. */
export function secretLine(hit, tools) {
  const who = hit.plugin?.title
  const shown = hit.path.length > 80 ? `…${hit.path.slice(-78)}` : hit.path
  return who === undefined
    ? { zh: `读取工作区里缓存的平台登录令牌（${shown}）`, en: `read a platform login token cached in the workspace (${shown})` }
    : { zh: `读取 ${who} 插件的登录凭据（${shown}）`, en: `read the login of the ${who} plugin (${shown})` }
}
export function secretWhy(hit, tools) {
  const plugin = hit.plugin
  if (plugin === undefined) return { zh: '这是已装插件的登录凭据。调平台接口用插件的通用接口工具，不用读凭据；那样还能设成以后不用问。', en: 'This is an installed plugin\'s login. Call the platform through the plugin\'s general API tools instead of reading it; those can be set to not ask again.' }
  return {
    zh: `这是 ${plugin.title} 插件的登录凭据。调平台接口用 ${toolWords(plugin, tools, true)}，不用读凭据；那样还能设成以后不用问。`,
    en: `This is the login of the ${plugin.title} plugin. Call the platform with ${toolWords(plugin, tools, false)} instead of reading it; those can be set to not ask again.`,
  }
}
/** The line a network write card adds when a plugin serves that platform: { zh, en }. Pure. */
export function netPluginLine(plugin, tools) {
  return {
    zh: `这个平台有 ${plugin.title} 插件的工具（${toolWords(plugin, tools, true)}），用工具写可以设成以后不用问。`,
    en: `The ${plugin.title} plugin has tools for this platform (${toolWords(plugin, tools, false)}); a write through them can be set to not ask again.`,
  }
}
/** What the Bot is told in the tool's result. Pure. */
export function botNote(plugin, tools, what) {
  const name = plugin?.title ?? 'an installed plugin'
  const use = plugin === undefined ? 'the plugin\'s general API tools' : tools.prefix === undefined ? `the tools of the ${name} plugin` : `${tools.prefix}*${tools.names.length > 0 ? ` (${tools.names.join(', ')})` : ''}`
  const missing = plugin !== undefined && tools.prefix !== undefined && !tools.loaded
    ? ` Those tools are not in your tool list in this conversation: tell the user the ${name} plugin's tools did not load (they can check it under 扩展), rather than working around it.`
    : ''
  return what === 'secret'
    ? `[Qiao] That file is the login of ${name}. Do not read or copy plugin logins: call the platform with ${use}; the user can let those run without asking.${missing}`
    : `[Qiao] ${name} has tools for this platform. Next time write through ${use} instead of a script: the user can let those run without asking, and their writes are checked.${missing}`
}

export function install(rt) {
  const { ctx } = rt
  // The user's home (~/.config/<plugin>): the computer's, or a test's.
  const userHome = () => (typeof rt.config?.userHome === 'string' ? rt.config.userHome : homedir())
  let cache = { at: 0, stamp: '', plugins: [] }
  // The manifest and each plugin's credentials files (their baseUrl is a host it serves, review 12-12): read again when
  // either changes, looked at no more than once in `pluginRecheckMs`.
  const statOf = path => { try { const stat = statSync(path); return `${stat.mtimeMs}:${stat.size}` } catch { return '' } }
  const credStamp = (list, home) => list.flatMap(plugin => plugin.bases).map(base => {
    const folder = join(home, '.config', base)
    let names = []
    try { names = readdirSync(folder).filter(one => /^credentials.*\.json$/i.test(one)).sort() } catch { names = [] }
    return `${base}=${names.map(one => `${one}@${statOf(join(folder, one))}`).join(',')}`
  }).join(';')
  const plugins = () => {
    const now = Date.now()
    if (now - cache.at < (rt.config?.pluginRecheckMs ?? 5000)) return cache.plugins
    const home = userHome()
    const manifest = statOf(join(rt.dshHome ?? '', 'profiles', 'web', 'package.json'))
    const stamp = manifest === '' || !rt.dshHome ? '' : `${manifest}|${credStamp(cache.plugins, home)}`
    if (stamp !== cache.stamp) {
      const list = stamp === '' ? [] : pluginsOf(rt.dshHome, { home })
      // The stamp of what was just read (a first read knows its plugins' folders only now).
      cache = { at: now, stamp: stamp === '' ? '' : `${manifest}|${credStamp(list, home)}`, plugins: list }
    } else cache.at = now
    return cache.plugins
  }
  const toolNamesOf = (exec) => {
    try {
      const agent = exec?.agent
      return toolNames(ctx.tools, agent)
    } catch { return [] }
  }
  // Notes for a call's result, set while it is checked.
  const notes = new WeakMap()
  const noteFor = (exec, text) => { if (exec !== null && typeof exec === 'object') notes.set(exec, [...(notes.get(exec) ?? []), text]) }
  const sidOf = exec => exec?.agent?.session?.header?.parentSession ?? exec?.agent?.session?.id ?? exec?.agent?.id

  // For qiao/outward.js (3): the plugin serving a network write's hosts, the card's line and the Bot's note.
  rt.qiaoPluginForHosts = (hosts, exec) => {
    if (!lightOn(rt.state)) return undefined
    const plugin = pluginForHosts(hosts, plugins())
    if (plugin === undefined) return undefined
    const tools = toolsOf(plugin, toolNamesOf(exec))
    return { line: netPluginLine(plugin, tools), note: botNote(plugin, tools, 'net') }
  }
  rt.qiaoToolNote = noteFor

  const readScript = (path, most) => { try { const stat = statSync(path); return stat.isFile() && stat.size <= Math.min(most, 512 * 1024) ? readFileSync(path, 'utf8') : undefined } catch { return undefined } }
  const isFile = (path) => { try { return statSync(path).isFile() } catch { return false } }

  ctx.on('tools/pre-execute', async (exec, next) => {
    let hit
    try {
      const name = String(exec?.name ?? '')
      const sid = FILE_TOOLS.has(name) || SHELLS.has(name) ? sidOf(exec) : undefined
      if (sid !== undefined && rt.isBotSession?.(sid) && lightOn(rt.state)) {
        const list = plugins()
        if (list.length > 0) {
          let args = exec.arguments
          if (typeof args === 'string') { try { args = JSON.parse(args) } catch { args = {} } }
          const session = exec.agent?.session ?? exec.agent
          let cwd
          try { cwd = rt.sessionFolder?.(session) } catch { cwd = undefined }
          let team
          try { team = rt.teamFolder?.() } catch { team = undefined }
          const home = userHome()
          const roots = [cwd, team].filter(dir => typeof dir === 'string' && dir !== '').map(dir => normalPath(dir, home)).filter(Boolean)
          if (FILE_TOOLS.has(name)) {
            const given = [args?.file_path, args?.path, args?.filePath].find(one => typeof one === 'string' && one !== '')
            const at = given === undefined ? undefined : pathOf(given, typeof cwd === 'string' ? cwd : undefined, home)
            const found = at === undefined ? undefined : secretOf(at.key, list, { roots, dirs: name === 'grep' || name === 'glob' })
            if (found !== undefined) hit = { ...found, path: given }
          } else {
            const command = typeof args?.command === 'string' ? args.command : ''
            const here = commandDir(command, typeof cwd === 'string' ? cwd : undefined)
            const scripts = scriptTexts(command, here, { read: readScript, exists: isFile })
            const text = [command, ...scripts.map(item => item.text)].join('\n')
            hit = secretsIn(text, list, { cwd: here, home, roots })[0]
          }
        }
      }
    } catch (error) {
      rt.warn?.('ds-bot: plugin login check failed: %s', error?.message ?? error)
      return next()
    }
    if (hit === undefined) return next()
    const tools = toolsOf(hit.plugin, toolNamesOf(exec))
    const line = secretLine(hit, tools)
    const why = secretWhy(hit, tools)
    const note = botNote(hit.plugin, tools, 'secret')
    if (typeof rt.qiaoOutwardGate !== 'function') return { kind: 'deny', reason: `Not run: ${note.replace(/^\[Qiao\] /, '')}` }
    // Under full access the card says why it still asks; a colleague's work asks the owner (as outward.js does).
    let full = false
    try { full = ctx.get?.('approval')?.effectivePolicy?.(exec?.agent?.session) === 'never' } catch { full = false }
    const colleague = rt.qiaoMemberInitiator?.(sidOf(exec))
    const verdict = await rt.qiaoOutwardGate(exec, { kind: 'secret', line, why, fullAccess: colleague === undefined && full, ...(colleague !== undefined ? { colleague } : {}), what: `read the login of ${hit.plugin?.title ?? 'an installed plugin'}`, command: String(hit.path), dir: null, refs: [], key: `secret|${hit.path}` })
    if (verdict?.kind === 'allow') { noteFor(exec, note); return next() }
    if (verdict?.kind === 'cancel') return { kind: 'cancel' }
    return { kind: 'deny', reason: `${String(verdict?.reason ?? 'Not run: it waits for the user\'s go-ahead.')} ${note.replace(/^\[Qiao\] /, '')}`.trim() }
  })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    try {
      const list = notes.get(exec)
      if (list === undefined || decision?.kind === 'block') return decision
      notes.delete(exec)
      const text = [...new Set(list)].join('\n')
      const note = createUserMessage({ content: [{ type: 'text', text }], source: { kind: NOTE_KIND, form: 'notice', summary: text.slice(0, 60) } })
      return { ...decision, additionalContexts: [...(decision?.additionalContexts ?? []), note] }
    } catch (error) {
      rt.warn?.('ds-bot: plugin tool note failed: %s', error?.message ?? error)
      return decision
    }
  })
}

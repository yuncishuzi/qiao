import { createHash } from 'node:crypto'
import { encodeUrlComponent } from './secrets.js'
import { own } from './store.js'
import { redact } from '../../../dsh-qiao-guard/lib/redact.js'
import { toolNames } from '../dsh/tool-names.js'
import { createMcpHost, needsAuthorization, oauthCredentialKey } from '../dsh/mcp-host.js'
import { scanImports } from './mcp-import.js'
import { MCP_PRESETS, presetOf } from './mcp-presets.js'

const MCP_CLIENT = '@deepseek-ai/dsh-mcp-client'
const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const SECRET_REFERENCE = /\$DSH_SECRET_([A-Z][A-Z0-9_]*)/g
const ENSURE_TIMEOUT_MS = 15_000
const GLOBAL = ''

export function validateCapabilityName(value) {
  const name = String(value ?? '').trim()
  if (name.length > 32 || !NAME.test(name) || name === 'github') {
    throw new Error('Use a capability name with lowercase letters, digits, and single hyphens; "github" is reserved.')
  }
  return name
}

// An MCP server with scope 'all' is mounted once for the whole host, so every Session
// (plain agent Sessions and every Bot) gets its tools; 'bots' (and items saved before
// scopes existed) mounts it only in the Sessions of the Bots it is attached to.
export const isGlobalCapability = item => item?.kind === 'mcp' && item.scope === 'all'

// With `missing` (a list to fill), a name that is not in the library is put there and left
// out instead of failing it all: what a Bot is given comes from the team's cloud copy too,
// which carries the names and not the library, so on another computer of the user a name
// can be unknown. One such name used to fail the whole mount, and the Bot lost the
// capabilities it does have here as well (daily report of 2026-11-18: 6 computers, a warn
// at every reconcile).
export function expandCapabilityNames(capabilities, library, { missing } = {}) {
  const expanded = new Set()
  for (const name of capabilities ?? []) {
    const item = own(library, name)
    if (!item) {
      if (missing === undefined) throw new Error(`No capability named ${name}.`)
      missing.push(name)
      continue
    }
    if (item.kind === 'pack') {
      for (const childName of item.items ?? []) {
        const child = own(library, childName)
        if (!child || !['mcp', 'skill'].includes(child.kind)) {
          if (missing === undefined) throw new Error(`Pack ${name} refers to an unavailable capability ${childName}.`)
          missing.push(childName)
          continue
        }
        expanded.add(childName)
      }
    } else if (item.kind === 'mcp' || item.kind === 'skill') {
      expanded.add(name)
    } else {
      throw new Error(`Capability ${name} has an unknown kind.`)
    }
  }
  return expanded
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
// A remote server's OAuth sign-in: `true` or { clientId?, scope? }; anything else is none.
const oauthInput = (value) => {
  if (value === undefined || value === null || value === false) return undefined
  if (value === true) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('OAuth settings must be an object.')
  const out = {}
  for (const key of ['clientId', 'scope']) {
    const text = typeof value[key] === 'string' ? value[key].trim() : ''
    if (text) out[key] = text.slice(0, 500)
  }
  return out
}
// dsh-mcp-client's oauth field: the grant's key in dsh's credential store, plus the optional client id and scope.
const oauthConfig = item => ({ credentialKey: oauthCredentialKey(item.name), ...(item.oauth.clientId ? { clientId: item.oauth.clientId } : {}), ...(item.oauth.scope ? { scope: item.oauth.scope } : {}) })
const strings = value => {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error('Arguments must be a list of text values.')
  return [...value]
}
const stringMap = (value, label) => {
  if (value === undefined) return {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || Object.values(value).some(item => typeof item !== 'string')) throw new Error(`${label} must contain text values.`)
  return Object.fromEntries(Object.entries(value))
}

export function install(rt) {
  const { ctx, state } = rt
  const agents = new Map()
  // Mounted fibers live in each Agent's own context, so they outlive this plugin unless
  // its cleanup disposes them; a strong map keeps them reachable for that.
  const mounts = new Map()
  // One reconcile chain per Agent: a slow MCP server holds up only its own Agent.
  const chains = new WeakMap()
  const queued = new WeakSet()
  const sessionStatuses = new Map()
  const saidMissing = new Set()
  // Host-wide mounts of scope 'all' MCP servers: name -> { key, fiber }, and their status.
  const globalMounts = new Map()
  const globalStatuses = new Map()
  let globalChain = Promise.resolve()
  let pluginPromise
  let scheduled = null
  let loadingSecrets = 0
  let stopped = false
  // Testing a server and OAuth sign-in / sign-out (src/dsh/mcp-host.js).
  const mcpHost = createMcpHost(ctx)

  const library = () => state.capabilities.items
  const ensureLibrary = () => {
    state.capabilities ??= { items: {} }
    state.capabilities.items ??= {}
    return library()
  }
  const writeCheck = () => {
    const readOnly = rt.readOnly()
    if (readOnly !== undefined) throw new Error(readOnly)
  }
  const allowedToEdit = (item, botId) => (botId === undefined ? !item.createdBy : rt.isMain(botId) || item.createdBy === botId)
  const usedByOthers = (name, botId) => Object.values(state.bots).some(bot => bot.id !== botId
    && (bot.capabilities ?? []).some((attached) => {
      const item = own(library(), attached)
      return attached === name || (item?.kind === 'pack' && (item.items ?? []).includes(name))
    }))
  // A creator that is not a Main Bot could otherwise rewrite what a Main Bot runs.
  const editCheck = (item, botId, verb) => {
    if (!allowedToEdit(item, botId)) throw new Error(`Only ${item.createdBy ? 'its creator or a Main Bot' : 'a Main Bot'} can ${verb} ${item.name}.`)
    if (botId !== undefined && !rt.isMain(botId) && usedByOthers(item.name, botId)) throw new Error(`Another Bot uses ${item.name}, so only a Main Bot can ${verb} it.`)
  }
  // `sync` (qiao/cloud-snapshot.js, Bot spec §32.9.14): a skill or pack that came from the
  // team's cloud copy, written as it is there. It keeps the cloud's edit time and is marked
  // `qiaoSynced`, so it does not count as a change made here; its creator is the Bot here that
  // learned it (`sync.createdBy`); a pack may name what this computer does not have (skipped
  // when mounted, as any missing name); a skill may become a pack and back, never an MCP server.
  const itemInput = (body, { botId, ui, createOnly, sync }) => {
    const name = validateCapabilityName(body.name)
    const kind = body.kind
    if (!['mcp', 'skill', 'pack'].includes(kind)) throw new Error('Choose an MCP server, skill, or pack.')
    if (sync && kind === 'mcp') throw new Error('MCP servers do not come from the team\'s cloud copy.')
    const items = ensureLibrary()
    const previous = own(items, name)
    if (previous && createOnly) throw Object.assign(new Error(`A capability named ${name} exists already.`), { code: 'bot/invalid' })
    if (previous && !ui && !sync) editCheck(previous, botId, 'change')
    if (previous && previous.kind !== kind && !(sync && previous.kind !== 'mcp')) throw new Error('A capability cannot change its kind. Delete it and save a new one.')
    const now = Date.now()
    const agentCall = !ui && botId === undefined
    const item = {
      name,
      kind,
      description: String(body.description ?? '').trim().slice(0, 2000),
      createdBy: sync && sync.createdBy !== undefined ? sync.createdBy : previous?.createdBy ?? (ui || agentCall || sync ? null : botId),
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      // When it was last changed on this computer (or, synced, where it was): of two copies
      // of one name the later wins. An item saved before this has none and counts as 1970.
      qiaoEditedAt: sync ? (Number.isFinite(sync.editedAt) ? sync.editedAt : 0) : now,
      ...(sync ? { qiaoSynced: true } : {}),
    }
    if (kind === 'mcp') {
      // New servers default to every Session; one saved before scopes keeps its Bot-only reach.
      item.scope = body.scope === 'all' || body.scope === 'bots' ? body.scope : previous ? previous.scope ?? 'bots' : 'all'
      // Turned off in 扩展 stays off when the server is saved again (an edit, a Bot's save_capability).
      if (previous?.kind === 'mcp' && previous.off === true) item.off = true
      const transport = body.transport === 'streamable-http' ? 'streamable-http' : 'stdio'
      if (transport === 'stdio') {
        const command = String(body.command ?? '').trim()
        if (command === '') throw new Error('Enter a command for the MCP server.')
        const args = strings(body.args)
        const env = stringMap(body.env, 'Environment variables')
        const cwd = String(body.cwd ?? '').trim()
        const changed = !previous || previous.kind !== 'mcp' || previous.transport !== 'stdio'
          || previous.command !== command || !same(previous.args ?? [], args) || !same(previous.env ?? {}, env) || (previous.cwd ?? '') !== cwd
        Object.assign(item, { transport, command, args, env, ...(cwd ? { cwd } : {}), approved: ui ? true : changed ? false : previous.approved === true })
      } else {
        const url = String(body.url ?? '').trim()
        try {
          const parsed = new URL(url)
          if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error()
        } catch { throw new Error('Enter a valid HTTP or HTTPS URL.') }
        const headers = stringMap(body.headers, 'Headers')
        // OAuth sign-in (扩展 → 连接 / MCP 服务器): the grant lives in dsh's credential store (src/dsh/mcp-host.js).
        const oauth = oauthInput(body.oauth)
        if (oauth && Object.keys(headers).some(key => key.toLowerCase() === 'authorization')) throw new Error('Use either OAuth sign-in or an Authorization header, not both.')
        Object.assign(item, { transport, url, headers, ...(oauth ? { oauth } : {}), ...(typeof body.preset === 'string' && presetOf(body.preset) ? { preset: body.preset } : previous?.preset ? { preset: previous.preset } : {}), approved: true })
      }
      // How many tools it served last time (noteToolCount): kept across edits of the same server; another
      // command or address is another server, counted afresh at its next mount.
      const sameServer = previous?.kind === 'mcp' && previous.transport === item.transport
        && (item.transport === 'stdio' ? previous.command === item.command && same(previous.args ?? [], item.args) : previous.url === item.url)
      if (sameServer && Number.isInteger(previous.toolCount)) item.toolCount = previous.toolCount
    } else if (kind === 'skill') {
      item.content = String(body.content ?? '').trim()
    } else if (sync) {
      item.items = [...new Set(strings(body.items))].filter(child => NAME.test(child))
    } else {
      const names = [...new Set(strings(body.items))]
      for (const childName of names) {
        const child = own(items, childName)
        if (!child || !['mcp', 'skill'].includes(child.kind)) throw new Error(`Packs can include only saved MCP servers and skills. ${childName} is not one.`)
      }
      item.items = names
    }
    items[name] = item
    // Saved again under this name: no longer a delete waiting to go to the cloud.
    if (state.capabilities.qiaoDeleted) delete state.capabilities.qiaoDeleted[name]
    return item
  }
  const capabilitySave = async (body, options = {}) => {
    await rt.load()
    writeCheck()
    const item = itemInput(body ?? {}, options)
    await rt.save()
    return item
  }
  // `sync`: deleted on another computer of the user (qiao/cloud-snapshot.js); never an MCP server.
  const capabilityDelete = async (name, { botId, ui, sync } = {}) => {
    await rt.load()
    writeCheck()
    const items = ensureLibrary()
    const item = own(items, String(name ?? ''))
    if (!item) throw new Error(`No capability named ${name}.`)
    if (sync && item.kind === 'mcp') throw new Error('MCP servers are not deleted from the team\'s cloud copy.')
    if (!ui && !sync) editCheck(item, botId, 'delete')
    // Removing an OAuth server removes its saved sign-in too (as dsh's connectors page does).
    if (item.kind === 'mcp' && item.oauth) await mcpHost.signOut(item.name).catch(error => rt.warn('ds-bot: sign-out of %s failed: %s', item.name, error))
    delete items[item.name]
    // When it was deleted here, for the team's cloud copy (qiao/cloud-snapshot.js): the delete
    // goes up with this time, so an edit made after it on another computer stays.
    if (sync) {
      if (state.capabilities.qiaoDeleted) delete state.capabilities.qiaoDeleted[item.name]
    } else if (item.kind !== 'mcp') {
      (state.capabilities.qiaoDeleted ??= {})[item.name] = Date.now()
    }
    for (const pack of Object.values(items)) if (pack.kind === 'pack') pack.items = (pack.items ?? []).filter(child => child !== item.name)
    for (const bot of Object.values(state.bots)) bot.capabilities = (bot.capabilities ?? []).filter(attached => attached !== item.name)
    await rt.save()
    return true
  }
  const changeAttachment = async (endpoint, { name, bot: targetRef }, callerId) => {
    await rt.load()
    writeCheck()
    const caller = rt.botOf(callerId)
    if (!caller) throw new Error('Only Bots on the team can change capabilities.')
    const target = targetRef ? rt.findBot(targetRef) : caller
    if (!target) throw new Error(`No Bot named ${targetRef}.`)
    if (target.id !== caller.id && !rt.isMain(callerId)) throw new Error('Only a Main Bot can change another Bot’s capabilities.')
    const item = own(ensureLibrary(), String(name ?? ''))
    if (!item) throw new Error(`No capability named ${name}.`)
    await setAttached(target, item.name, endpoint === 'attach')
    return { bot: target.name, attached: endpoint === 'attach' }
  }
  // Changes one name against the saved list, so two quick changes both land.
  const setAttached = async (bot, name, attached) => {
    bot.capabilities ??= []
    const wasEmpty = bot.capabilities.length === 0
    if (attached && !bot.capabilities.includes(name)) bot.capabilities.push(name)
    if (!attached) bot.capabilities = bot.capabilities.filter(entry => entry !== name)
    await rt.save()
    if (wasEmpty && bot.capabilities.length > 0) {
      await trackBotAgents(bot)
      void scheduleReconcile()
    }
    return bot.capabilities
  }

  const statusSet = (botId, itemName, sessionId, status) => {
    let byItem = sessionStatuses.get(botId)
    if (!byItem) sessionStatuses.set(botId, byItem = new Map())
    let bySession = byItem.get(itemName)
    if (!bySession) byItem.set(itemName, bySession = new Map())
    bySession.set(sessionId, status)
  }
  const clearStatus = (botId, itemName, sessionId) => {
    const byItem = sessionStatuses.get(botId)
    const bySession = byItem?.get(itemName)
    bySession?.delete(sessionId)
    if (bySession?.size === 0) byItem.delete(itemName)
    if (byItem?.size === 0) sessionStatuses.delete(botId)
  }
  const clearSession = sessionId => {
    for (const [botId, byItem] of sessionStatuses) {
      for (const [name, bySession] of byItem) {
        bySession.delete(sessionId)
        if (bySession.size === 0) byItem.delete(name)
      }
      if (byItem.size === 0) sessionStatuses.delete(botId)
    }
  }
  const statusFor = (botId, name) => {
    if (isGlobalCapability(own(library(), name))) return globalStatuses.get(name)
    if (own(library(), name)?.off === true) return { state: 'off' }
    const values = [...(sessionStatuses.get(botId)?.get(name)?.values() ?? [])]
    if (values.some(status => status.state === 'error')) return values.find(status => status.state === 'error')
    if (values.some(status => status.state === 'needs-approval')) return { state: 'needs-approval' }
    if (values.some(status => status.state === 'connecting')) return { state: 'connecting' }
    return values.length > 0 ? { state: 'ready' } : undefined
  }
  const capabilityStatusesView = () => {
    const result = {}
    for (const bot of Object.values(state.bots)) {
      const statuses = {}
      for (const name of bot.capabilities ?? []) {
        const item = own(library(), name)
        if (!item) continue
        if (item.kind !== 'pack') {
          const status = statusFor(bot.id, name)
          if (status) statuses[name] = status
          continue
        }
        const children = (item.items ?? []).map(child => statusFor(bot.id, child)).filter(Boolean)
        const status = children.find(status => status.state === 'error')
          ?? children.find(status => status.state === 'needs-approval')
          ?? children.find(status => status.state === 'connecting')
          ?? children[0]
        if (status) statuses[name] = status
      }
      result[bot.id] = statuses
    }
    return result
  }
  const capabilityGlobalStatusesView = () => Object.fromEntries(globalStatuses)
  // Qiao (user 12-12): every MCP server this Qiao runs shows in 扩展, not only the ones added
  // there. A MacBook Air had REA (263 tools, serverName rea) inserted by an Agent straight into
  // the workspace's cordis.patch.yml: every Bot request carried it, and 扩展 showed nothing.
  // Besides this library there are the dsh-mcp-client entries of the profile and its patches
  // (a bundle's own, or one inserted by hand), and the servers of dsh's MCP manager. Read only:
  // what they run, never their env or headers (keys). Qiao's own knowledge base is left out.
  // qiao-kb-mcp-manage: the knowledge base's management tools, loaded on demand (12-14).
  const BUILT_IN_MCP = new Set(['qiao-kb-mcp', 'qiao-kb-mcp-manage'])
  // What a server runs, as the page shows it: an address keeps only its host (userinfo, path and
  // query can carry a key, as in mcp-remote https://host/<key>/mcp), and the rest goes through the
  // guard's redaction (--api-key sk-…, --token=…).
  const shownCommand = text => redact(String(text).replace(/\b(https?:\/\/)([^\s/?#]+)[^\s]*/gi, (_whole, scheme, host) => `${scheme}${host.split('@').pop()}`))
  function otherMcpView() {
    const found = new Map()
    try {
      for (const entry of ctx.get?.('loader')?.entries?.() ?? []) {
        const options = entry?.options ?? {}
        const server = options.config?.serverName
        if (options.name !== MCP_CLIENT || typeof server !== 'string' || server === '' || BUILT_IN_MCP.has(options.id)) continue
        // The plugin it came with: the nearest entry above it that is not a config group.
        let above = entry.parent?.ctx?.fiber?.entry
        while (above?.options?.group) above = above.parent?.ctx?.fiber?.entry
        const owner = above?.options?.name
        const http = options.config.transport === 'streamable-http'
        const command = [options.config.command, ...(Array.isArray(options.config.args) ? options.config.args : [])].filter(part => typeof part === 'string' && part !== '')
        const url = typeof options.config.url === 'string' ? options.config.url : ''
        found.set(server, {
          name: server,
          id: typeof options.id === 'string' ? options.id : '',
          source: typeof owner === 'string' && owner !== '' ? 'plugin' : 'config',
          ...(typeof owner === 'string' && owner !== '' ? { plugin: owner } : {}),
          transport: http ? 'http' : 'stdio',
          command: shownCommand(http ? url : command.join(' ')),
          disabled: entry.disabled === true,
        })
      }
    } catch (error) {
      rt.warn('ds-bot: MCP servers of the profile not read: %s', error)
    }
    try {
      for (const one of ctx.get?.('mcpManager')?.list?.() ?? []) {
        if (typeof one?.name !== 'string' || found.has(one.name)) continue
        // A plugin's own server (mcpManager.register) is not one the user configured.
        found.set(one.name, { name: one.name, id: '', source: one.configured === false ? 'registered' : 'manager', transport: '', command: '', disabled: one.status?.state === 'disabled' })
      }
    } catch (error) {
      rt.warn('ds-bot: MCP manager not read: %s', error)
    }
    for (const name of Object.keys(library())) found.delete(name)
    // Tools per server, counted once, by name (src/dsh/tool-names.js).
    const counts = new Map()
    try {
      for (const name of toolNames(ctx.tools)) {
        const server = /^mcp__([A-Za-z0-9_-]+?)__/.exec(String(name))?.[1]
        if (server !== undefined) counts.set(server, (counts.get(server) ?? 0) + 1)
      }
    } catch {}
    // Turned off in 扩展: Qiao hides its tools (qiao/tool-scope.js qiaoOff); it may still run.
    const off = new Set(rt.qiaoOffView?.().mcp ?? [])
    return [...found.values()].map(row => ({ ...row, tools: counts.get(row.name) ?? 0, off: off.has(row.name) }))
  }
  const libraryView = () => Object.values(library()).map(item => ({
    ...item,
    ...(item.env ? { env: { ...item.env } } : {}),
    ...(item.headers ? { headers: { ...item.headers } } : {}),
    ...(item.items ? { items: [...item.items] } : {}),
  }))

  async function loadMcpPlugin() {
    if (!pluginPromise) {
      pluginPromise = (async () => {
        const loader = ctx.get?.('loader')
        if (typeof loader?.import !== 'function') throw new Error('This DSH cannot load MCP servers.')
        const exports = await loader.import(MCP_CLIENT)
        return loader.unwrapExports?.(exports) ?? exports?.default ?? exports
      })()
    }
    return pluginPromise
  }
  // GLOBAL stands for a host-wide mount: canUseSecret then passes only secrets whose
  // scope is 'all', since every Session sees what that mount was given.
  function secretFor(name, botId) {
    const value = rt.canUseSecret(name, botId) ? rt.secretValue(name) : undefined
    if (value === undefined) {
      throw new Error(botId === GLOBAL
        ? `Secret ${name} is missing or not shared with every Bot, so an MCP server for all Sessions cannot use it.`
        : `Secret ${name} is missing or unavailable for this Bot.`)
    }
    return value
  }
  function resolveValues(values, botId) {
    const resolved = {}
    for (const [key, raw] of Object.entries(values ?? {})) {
      resolved[key] = String(raw).replace(SECRET_REFERENCE, (_match, name) => secretFor(name, botId))
    }
    return resolved
  }
  const resolveUrl = (url, botId) => String(url).replace(SECRET_REFERENCE, (_match, name) => encodeUrlComponent(secretFor(name, botId)))
  const resolveList = (list, botId) => (list ?? []).map(raw => String(raw).replace(SECRET_REFERENCE, (_match, name) => secretFor(name, botId)))
  // Qiao (user 12-14): every tool definition goes to the model on every turn, so a server with many
  // tools loads on demand — dsh 0.3's toolLoading 'on-demand': the system prompt lists its tools in a
  // line each and the model calls mcp__<server>__load_tools for the ones it needs. A small server
  // stays eager: the catalog plus a load step would cost more than its few definitions. Decided by
  // the count this server served at its last eager mount (noteToolCount); unknown (never mounted)
  // starts eager. No switch for the user: Qiao decides.
  const ON_DEMAND_ABOVE = 5
  const loadingFor = item => (Number.isInteger(item.toolCount) && item.toolCount > ON_DEMAND_ABOVE ? { toolLoading: 'on-demand' } : {})
  const configFor = (item, botId) => {
    if (item.kind === 'skill') return { name: item.name, description: item.description, content: item.content }
    if (item.transport === 'stdio') return { transport: 'stdio', serverName: item.name, command: item.command, args: resolveList(item.args, botId), env: resolveValues(item.env, botId), ...(item.cwd ? { cwd: item.cwd } : {}), failOnStartupError: true, ...loadingFor(item) }
    return { transport: 'streamable-http', serverName: item.name, url: resolveUrl(item.url, botId), headers: resolveValues(item.headers, botId), ...(item.oauth ? { oauth: oauthConfig(item) } : {}), failOnStartupError: true, ...loadingFor(item) }
  }
  // What makes a mount stale: its config without toolLoading. A count noted after a first eager mount
  // switches the server to on demand for the mounts made after it; the ones up already (an Agent
  // starting its first turn, the global one) are not torn down and remounted for it (review 12-14).
  const mountKey = config => {
    const { toolLoading: _loading, ...rest } = config
    return createHash('sha256').update(JSON.stringify(rest)).digest('hex')
  }
  // After an eager mount: how many tools the server registered (mcp__<server>__*, dsh-mcp-client's
  // publicToolName), saved on the item when it changed. On demand the server registers only its
  // loader, so nothing is counted then; the count from the last eager mount stays.
  const mcpPrefix = name => `mcp__${String(name).replace(/[^A-Za-z0-9_-]/g, '_')}__`
  const noteToolCount = async (name, config, tools, agent) => {
    if (config.toolLoading === 'on-demand') return
    const item = own(library(), name)
    if (item?.kind !== 'mcp') return
    let count
    try {
      const prefix = mcpPrefix(name)
      count = toolNames(tools, agent).filter(tool => tool.startsWith(prefix)).length
    } catch {
      return
    }
    if (count === 0 || item.toolCount === count) return
    item.toolCount = count
    await rt.save().catch(error => rt.warn('ds-bot: saving the tool count of %s failed: %s', name, error))
  }
  const disposeMount = async mount => {
    if (mount?.fiber) await Promise.resolve().then(() => mount.fiber.dispose()).catch(() => {})
  }
  const mountOne = async (agent, bot, agentMounts, name) => {
    const sessionId = agent.session.id
    const item = own(library(), name)
    const drop = async () => {
      await disposeMount(agentMounts.get(name))
      agentMounts.delete(name)
    }
    // Turned off in 扩展 (user 12-12): its process ends, nothing runs for it.
    if (item.kind === 'mcp' && item.off === true) {
      await drop()
      statusSet(bot.id, name, sessionId, { state: 'off' })
      return
    }
    if (item.kind === 'mcp' && item.transport === 'stdio' && item.approved !== true) {
      await drop()
      statusSet(bot.id, name, sessionId, { state: 'needs-approval' })
      return
    }
    let config
    try {
      config = configFor(item, bot.id)
    } catch (error) {
      await drop()
      statusSet(bot.id, name, sessionId, { state: 'error', error: rt.redactSecrets(error.message).slice(0, 300) })
      return
    }
    const key = `${name}:${mountKey(config)}`
    if (agentMounts.get(name)?.key === key) return
    await drop()
    statusSet(bot.id, name, sessionId, { state: 'connecting' })
    try {
      const plugin = item.kind === 'skill'
        ? {
          name: `ds-bot-capability-skill-${name}`,
          inject: ['skills'],
          apply(c) {
            c.effect(() => c.skills.register({ name: config.name, description: config.description, source: 'runtime', content: config.content }))
          },
        }
        : await loadMcpPlugin()
      if (stopped) return
      const fiber = item.kind === 'skill' ? agent.ctx.plugin(plugin) : agent.ctx.plugin(plugin, config)
      agentMounts.set(name, { key, fiber })
      await fiber.await()
      if (stopped || agents.get(sessionId)?.deref() !== agent) return
      statusSet(bot.id, name, sessionId, { state: 'ready' })
      if (item.kind === 'mcp') await noteToolCount(name, config, agent.ctx.tools ?? ctx.tools, agent)
    } catch (error) {
      await drop()
      const message = rt.redactSecrets([error, error?.cause].filter(Boolean).map(part => String(part?.message ?? part)).join(': ') || 'Connection failed').slice(0, 300)
      statusSet(bot.id, name, sessionId, needsAuthorization(error) ? { state: 'needs-auth' } : { state: 'error', error: message })
    }
  }
  const mountGlobal = async item => {
    const name = item.name
    const drop = async () => {
      await disposeMount(globalMounts.get(name))
      globalMounts.delete(name)
    }
    if (item.off === true) {
      await drop()
      globalStatuses.set(name, { state: 'off' })
      return
    }
    if (item.transport === 'stdio' && item.approved !== true) {
      await drop()
      globalStatuses.set(name, { state: 'needs-approval' })
      return
    }
    let config
    try {
      config = configFor(item, GLOBAL)
    } catch (error) {
      await drop()
      globalStatuses.set(name, { state: 'error', error: rt.redactSecrets(error.message).slice(0, 300) })
      return
    }
    const key = mountKey(config)
    if (globalMounts.get(name)?.key === key) return
    await drop()
    globalStatuses.set(name, { state: 'connecting' })
    try {
      const plugin = await loadMcpPlugin()
      if (stopped) return
      const fiber = ctx.plugin(plugin, config)
      globalMounts.set(name, { key, fiber })
      await fiber.await()
      if (stopped || globalMounts.get(name)?.fiber !== fiber) return
      globalStatuses.set(name, { state: 'ready' })
      await noteToolCount(name, config, ctx.tools)
    } catch (error) {
      await drop()
      const message = rt.redactSecrets([error, error?.cause].filter(Boolean).map(part => String(part?.message ?? part)).join(': ') || 'Connection failed').slice(0, 300)
      globalStatuses.set(name, needsAuthorization(error) ? { state: 'needs-auth' } : { state: 'error', error: message })
    }
  }
  // One chain, so two quick saves never mount the same server twice.
  const reconcileGlobal = () => {
    globalChain = globalChain.then(async () => {
      if (stopped) return
      const wanted = Object.values(library()).filter(isGlobalCapability)
      const names = new Set(wanted.map(item => item.name))
      for (const [name, mount] of globalMounts) {
        if (names.has(name)) continue
        await disposeMount(mount)
        globalMounts.delete(name)
      }
      for (const name of [...globalStatuses.keys()]) if (!names.has(name)) globalStatuses.delete(name)
      await Promise.all(wanted.map(mountGlobal))
    }).catch(error => rt.warn('ds-bot: host-wide capability reconcile failed: %s', error))
    return globalChain
  }
  const reconcileAgent = async (agent, bot) => {
    const sessionId = agent.session.id
    const missing = []
    const desired = bot ? expandCapabilityNames(bot.capabilities, library(), { missing }) : new Set()
    // Said once for a Bot and a name, not at every reconcile.
    for (const name of missing) {
      const key = `${bot.id}\n${name}`
      if (saidMissing.has(key)) continue
      saidMissing.add(key)
      rt.warn('ds-bot: %s is given a capability this computer does not have (%s); its other capabilities are mounted', bot.name, name)
    }
    // Host-wide servers already reach this Session; a second mount here would clash.
    for (const name of [...desired]) if (isGlobalCapability(own(library(), name))) desired.delete(name)
    const agentMounts = mounts.get(agent) ?? new Map()
    if (desired.size > 0) mounts.set(agent, agentMounts)
    if (bot) {
      for (const name of sessionStatuses.get(bot.id)?.keys() ?? []) {
        if (!desired.has(name)) clearStatus(bot.id, name, sessionId)
      }
    } else {
      clearSession(sessionId)
    }
    for (const [name, mount] of agentMounts) {
      if (desired.has(name)) continue
      await disposeMount(mount)
      agentMounts.delete(name)
    }
    await Promise.all([...desired].map(name => mountOne(agent, bot, agentMounts, name)))
    if (agentMounts.size === 0 && mounts.get(agent) === agentMounts) mounts.delete(agent)
  }
  const botOfSession = sessionId => (rt.isBotSession(sessionId) ? rt.botOf(rt.selfOf(sessionId)) : undefined)
  // At most one run waits behind the running one; it reads the latest state when it starts.
  const reconcileOne = agent => {
    if (queued.has(agent)) return chains.get(agent)
    queued.add(agent)
    const run = (chains.get(agent) ?? Promise.resolve()).then(async () => {
      queued.delete(agent)
      const sessionId = agent.session.id
      if (stopped || agents.get(sessionId)?.deref() !== agent) return
      await reconcileAgent(agent, botOfSession(sessionId))
    }).catch(error => rt.warn('ds-bot: capability reconcile for %s failed: %s', agent.session?.id, error))
    chains.set(agent, run)
    return run
  }
  const loadInputs = async () => {
    await rt.load()
    loadingSecrets += 1
    try {
      await rt.loadSecrets()
    } finally {
      loadingSecrets -= 1
    }
  }
  async function reconcile() {
    if (stopped) return
    await loadInputs()
    const runs = [reconcileGlobal()]
    for (const [sessionId, reference] of agents) {
      const agent = reference.deref()
      if (agent) {
        runs.push(reconcileOne(agent))
        continue
      }
      agents.delete(sessionId)
      clearSession(sessionId)
    }
    await Promise.all(runs)
  }
  const scheduleReconcile = () => {
    if (!scheduled) {
      scheduled = new Promise(resolve => queueMicrotask(() => {
        scheduled = null
        resolve(reconcile().catch(error => rt.warn('ds-bot: capability reconcile failed: %s', error)))
      }))
    }
    return scheduled
  }
  // A run that outlasts the limit goes on in the background, and later requests for the
  // same Agent do not wait for it again.
  const stalled = new WeakSet()
  const prepare = async (agent, sessionId) => {
    const run = loadInputs().then(() => reconcileOne(agent)).then(() => true, error => {
      rt.warn('ds-bot: capability mount for %s failed: %s', sessionId, error)
      return true
    })
    if (stalled.has(agent)) return
    const timeoutMs = rt.capabilityEnsureTimeoutMs ?? ENSURE_TIMEOUT_MS
    let timer
    const completed = await Promise.race([run, new Promise(resolve => { timer = setTimeout(resolve, timeoutMs, false) })])
    clearTimeout(timer)
    if (completed) return
    stalled.add(agent)
    void run.then(() => stalled.delete(agent))
    rt.warn('ds-bot: capability mount for %s did not finish within %dms; continuing', sessionId, timeoutMs)
  }
  async function ensureCapabilities(sessionId) {
    await rt.load()
    const bot = botOfSession(sessionId)
    if (!bot) return
    if ((bot.capabilities ?? []).length === 0 && !mounts.get(agents.get(sessionId)?.deref())?.size) return
    let agent
    try {
      agent = await rt.resolveAgent(sessionId)
    } catch (error) {
      rt.warn('ds-bot: capability Agent for %s could not be resolved: %s', sessionId, rt.redactSecrets(String(error)))
      return
    }
    trackAgent(agent)
    await prepare(agent, sessionId)
  }
  const trackAgent = agent => {
    const sessionId = agent?.session?.id
    if (typeof sessionId !== 'string' || !agent.ctx) return
    if (agents.get(sessionId)?.deref() === agent) return
    agents.set(sessionId, new WeakRef(agent))
    agent.ctx.effect(() => () => {
      if (agents.get(sessionId)?.deref() === agent) agents.delete(sessionId)
      clearSession(sessionId)
      for (const mount of mounts.get(agent)?.values() ?? []) void disposeMount(mount)
      mounts.delete(agent)
    }, `ds-bot: capabilities ${sessionId}`)
  }
  const trackBotAgents = async bot => {
    const sessionIds = new Set()
    try {
      const sessionId = rt.chatOf(bot.id)
      if (typeof sessionId === 'string') sessionIds.add(sessionId)
    } catch (error) {
      rt.warn('ds-bot: capability chat session for %s could not be read: %s', bot.id, error)
    }
    try {
      for (const sessionId of rt.groupSessionsOf(bot.id) ?? []) {
        if (typeof sessionId === 'string') sessionIds.add(sessionId)
      }
    } catch (error) {
      rt.warn('ds-bot: capability group sessions for %s could not be read: %s', bot.id, error)
    }
    for (const sessionId of sessionIds) {
      try {
        trackAgent(await rt.resolveAgent(sessionId))
      } catch (error) {
        rt.warn('ds-bot: capability Agent for %s could not be resolved: %s', sessionId, error)
      }
    }
  }

  // Testing a server, OAuth sign-in and sign-out (src/dsh/mcp-host.js), import from other tools (mcp-import.js)
  // and the preset remote servers (mcp-presets.js), for 扩展 → 连接 / MCP 服务器.
  const redacted = text => rt.redactSecrets(String(text ?? '')).slice(0, 300)
  /** A server the form has not saved yet, as the client config it would get (secrets for every Session). */
  const draftConfig = (draft) => {
    const name = validateCapabilityName(draft?.name || 'probe')
    if (draft?.transport === 'streamable-http') {
      const url = String(draft.url ?? '').trim()
      try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error()
      } catch { throw new Error('Enter a valid HTTP or HTTPS URL.') }
      const oauth = oauthInput(draft.oauth)
      return configFor({ kind: 'mcp', name, transport: 'streamable-http', url, headers: stringMap(draft.headers, 'Headers'), ...(oauth ? { oauth } : {}) }, GLOBAL)
    }
    const command = String(draft?.command ?? '').trim()
    if (command === '') throw new Error('Enter a command for the MCP server.')
    return configFor({ kind: 'mcp', name, transport: 'stdio', command, args: strings(draft.args), env: stringMap(draft.env, 'Environment variables'), cwd: String(draft.cwd ?? '').trim() }, GLOBAL)
  }
  const oauthItem = (name) => {
    const item = own(library(), String(name ?? ''))
    if (!item || item.kind !== 'mcp' || item.transport !== 'streamable-http' || !item.oauth) throw new Error(`No MCP server named ${name} signs in with OAuth.`)
    return item
  }
  const ACTIVE_SIGN_IN = new Set(['starting', 'waiting-browser', 'exchanging', 'committing'])
  async function mcpEndpoint(endpoint, body) {
    if (endpoint === 'capability-probe') {
      let config
      try {
        if (body.draft) config = draftConfig(body.draft)
        else {
          const item = own(library(), String(body.name ?? ''))
          if (!item || item.kind !== 'mcp') throw new Error(`No MCP server named ${body.name}.`)
          // A test lists every tool, whatever the server loads with in Sessions.
          const { toolLoading: _loading, ...eager } = configFor(item, GLOBAL)
          config = eager
        }
      } catch (error) {
        return { ok: false, stage: 'config', message: redacted(error.message) }
      }
      const result = await mcpHost.probe(config, { timeoutMs: 20_000 })
      if (result.ok) {
        // The count decides how it loads (loadingFor): a saved server learns it from its test too.
        const item = body.draft ? undefined : own(library(), String(body.name ?? ''))
        // Cut short (truncated), it served at least that many: far past the line either way.
        if (item?.kind === 'mcp' && result.toolNames.length > 0 && item.toolCount !== result.toolNames.length) {
          item.toolCount = result.toolNames.length
          await rt.save().catch(error => rt.warn('ds-bot: saving the tool count of %s failed: %s', item.name, error))
        }
        return { ok: true, tools: result.toolNames.length, toolNames: result.toolNames.slice(0, 100), truncated: result.truncated }
      }
      return { ok: false, stage: result.stage, message: redacted(result.message), needsAuth: needsAuthorization({ message: result.message }) }
    }
    if (endpoint === 'capability-authorize') {
      const item = oauthItem(body.name)
      const view = await mcpHost.authorize(item.name, configFor(item, GLOBAL), () => {
        // Done (signed in, failed or cancelled): mount it again, now with the grant.
        if (!ACTIVE_SIGN_IN.has(mcpHost.authorization(item.name)?.phase)) void scheduleReconcile()
      })
      return view
    }
    if (endpoint === 'capability-authorize-status') return { attempt: mcpHost.authorization(oauthItem(body.name).name) ?? null }
    if (endpoint === 'capability-authorize-cancel') {
      await mcpHost.cancel(oauthItem(body.name).name)
      return { ok: true }
    }
    if (endpoint === 'capability-signout') {
      await mcpHost.signOut(oauthItem(body.name).name)
      void scheduleReconcile()
      return { ok: true }
    }
    if (endpoint === 'mcp-presets') {
      return { presets: MCP_PRESETS.map(preset => ({ ...preset, added: own(library(), preset.id)?.preset === preset.id })) }
    }
    if (endpoint === 'mcp-import-scan') return scanImports(name => own(library(), name) !== undefined)
    if (endpoint === 'mcp-import') {
      await rt.load()
      writeCheck()
      const wanted = Array.isArray(body.items) ? body.items : []
      const { sources } = await scanImports(name => own(library(), name) !== undefined)
      const outcomes = []
      for (const want of wanted) {
        const source = sources.find(one => one.id === want?.source)
        const server = source?.servers.find(one => one.name === want?.name && (one.project ?? null) === (want?.project ?? null))
        if (!server || server.blocked || server.sameName || server.as === undefined) {
          outcomes.push({ source: want?.source, name: want?.name, outcome: 'skipped' })
          continue
        }
        try {
          itemInput({
            name: server.as,
            kind: 'mcp',
            description: `Imported from ${source.label}`,
            scope: 'all',
            transport: server.transport,
            ...(server.transport === 'stdio' ? { command: server.command, args: server.args, ...(server.cwd ? { cwd: server.cwd } : {}) } : { url: server.url }),
          }, { ui: true, createOnly: true })
          outcomes.push({ source: source.id, name: server.name, as: server.as, outcome: 'imported' })
        } catch (error) {
          outcomes.push({ source: source.id, name: server.name, outcome: 'failed', message: redacted(error.message) })
        }
      }
      if (outcomes.some(one => one.outcome === 'imported')) {
        await rt.save()
        void scheduleReconcile()
      }
      return { outcomes }
    }
    return undefined
  }

  async function capabilityEndpoint(endpoint, body = {}) {
    const mcp = await mcpEndpoint(endpoint, body ?? {})
    if (mcp !== undefined) return mcp
    if (endpoint === 'capability-save') return capabilitySave(body, { ui: true })
    if (endpoint === 'capability-delete') return capabilityDelete(body.name, { ui: true })
    if (endpoint === 'capability-approve') {
      await rt.load()
      writeCheck()
      const item = own(library(), String(body.name ?? ''))
      if (!item || item.kind !== 'mcp' || item.transport !== 'stdio') throw new Error(`No unapproved stdio MCP named ${body.name}.`)
      item.approved = true
      item.updatedAt = Date.now()
      await rt.save()
      return item
    }
    // Qiao (user 12-12): an MCP server added in 扩展, turned off there, stops: its process ends
    // and no Session gets its tools until it is turned on again. Its settings stay.
    if (endpoint === 'capability-off') {
      await rt.load()
      writeCheck()
      const item = own(library(), String(body.name ?? ''))
      if (!item || item.kind !== 'mcp') throw new Error(`No MCP server named ${body.name}.`)
      if (body.off === true) item.off = true
      else delete item.off
      item.updatedAt = Date.now()
      await rt.save()
      void scheduleReconcile()
      return item
    }
    if (endpoint === 'capability-scope') {
      await rt.load()
      writeCheck()
      const item = own(library(), String(body.name ?? ''))
      if (!item || item.kind !== 'mcp') throw new Error(`No MCP server named ${body.name}.`)
      if (body.scope !== 'all' && body.scope !== 'bots') throw new Error('Choose all Sessions or chosen Bots.')
      item.scope = body.scope
      item.updatedAt = Date.now()
      const started = []
      if (Array.isArray(body.bots)) {
        const chosen = new Set(body.bots.map(String))
        for (const bot of Object.values(state.bots)) {
          bot.capabilities ??= []
          const had = bot.capabilities.includes(item.name)
          if (chosen.has(bot.id) && !had) {
            if (bot.capabilities.length === 0) started.push(bot)
            bot.capabilities.push(item.name)
          }
          if (!chosen.has(bot.id) && had) bot.capabilities = bot.capabilities.filter(entry => entry !== item.name)
        }
      }
      await rt.save()
      for (const bot of started) await trackBotAgents(bot)
      void scheduleReconcile()
      return item
    }
    if (endpoint === 'bot-capability') {
      await rt.load()
      writeCheck()
      const bot = rt.botOf(String(body.botId ?? ''))
      if (!bot) throw new Error('Unknown Bot')
      const name = String(body.name ?? '')
      if (!own(library(), name)) throw new Error(`No capability named ${name}.`)
      return setAttached(bot, name, body.attached === true)
    }
    throw new Error('Unknown capability operation.')
  }
  const secretsChanged = rt.secretsChanged
  rt.secretsChanged = () => {
    secretsChanged?.()
    if (loadingSecrets === 0) void scheduleReconcile()
  }
  rt.capabilitiesStateSaved = () => { void scheduleReconcile() }
  // Creation waits for these listeners, so a new Agent's first request already has its
  // tools and skill catalog. agent/pre-step is too late: a step assembles its tools first.
  ctx.on('agent/created', async function prepareCapabilities({ agent }) {
    trackAgent(agent)
    try {
      await rt.load()
      const bot = botOfSession(agent.session.id)
      if ((bot?.capabilities ?? []).length > 0) await prepare(agent, agent.session.id)
    } catch (error) {
      rt.warn('ds-bot: capability load failed: %s', error)
    }
  })
  ctx.effect(() => {
    void rt.load().then(async () => {
      for (const bot of Object.values(state.bots)) {
        if ((bot.capabilities ?? []).length > 0) await trackBotAgents(bot)
      }
      await scheduleReconcile()
    }).catch(error => rt.warn('ds-bot: capability startup failed: %s', error))
    return async () => {
      stopped = true
      await mcpHost.dispose().catch(() => {})
      const live = [...mounts.values()]
      const hostWide = [...globalMounts.values()]
      globalMounts.clear()
      globalStatuses.clear()
      mounts.clear()
      agents.clear()
      sessionStatuses.clear()
      await Promise.all([...live.flatMap(agentMounts => [...agentMounts.values()].map(disposeMount)), ...hostWide.map(disposeMount)])
    }
  }, 'ds-bot: capabilities')
  Object.assign(rt, {
    capabilitySave,
    capabilityDelete,
    capabilityEndpoint,
    capabilityLibraryView: libraryView,
    capabilityStatusesView,
    capabilityGlobalStatusesView,
    otherMcpView,
    reconcileCapabilities: reconcile,
    scheduleCapabilitiesReconcile: scheduleReconcile,
    ensureCapabilities,
    expandCapabilities: names => expandCapabilityNames(names, library()),
    changeCapabilityAttachment: changeAttachment,
  })
}

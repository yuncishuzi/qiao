// 「导入 MCP 服务器」：读别的工具的配置文件，列出能搬进 Qiao 的 MCP 服务器（扩展 → MCP 服务器）。
//
// 同 dsh 0.3.0 的连接器页（dsh-client-ui-connectors 的 import 适配器）：只搬名称和启动命令 / URL，
// 请求头、环境变量和认证不搬（里面常有密钥，导入后在 Qiao 里补）。来源：
//   - Claude 桌面版 claude_desktop_config.json 的 mcpServers（Qiao 的用户多用这个，官方页面没有）；
//   - Claude Code 的 ~/.claude.json（CLAUDE_CONFIG_DIR）：用户级 mcpServers，加各项目的 projects[路径].mcpServers；
//   - Codex 的 ~/.codex/config.toml（CODEX_HOME）的 mcp_servers（smol-toml，dsh 0.3.0 的运行时带着）。
// 名字按 Qiao 的规则改写（小写、连字符、32 个字符以内）；在别的环境（Codex environment_id）、不认识的连接方式、
// 缺命令或 URL 的列出来但标成不能导入。
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { dshImport } from '../dsh/load.js'

const isTable = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined)
const list = value => (Array.isArray(value) && value.every(item => typeof item === 'string') ? value : undefined)

/** A name Qiao accepts (validateCapabilityName): lowercase words joined by single hyphens, at most 32 characters. */
export function qiaoName(raw) {
  let name = String(raw ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  if (!/^[a-z]/.test(name)) name = `mcp-${name}`.replace(/-+$/g, '')
  name = name.slice(0, 32).replace(/-+$/g, '')
  if (name === 'github') name = 'github-mcp'
  return name === '' || name === 'mcp' ? undefined : name
}

/** One entry of an mcpServers object (Claude desktop, Claude Code). */
function jsonServer(name, entry, extra = {}) {
  const base = { name, ...extra }
  if (!isTable(entry)) return { ...base, blocked: 'entry' }
  const type = text(entry.type) ?? (text(entry.url) ? 'http' : 'stdio')
  if (type === 'stdio') {
    const command = text(entry.command)
    const args = entry.args === undefined ? [] : list(entry.args)
    if (command === undefined || args === undefined) return { ...base, blocked: 'entry' }
    return { ...base, transport: 'stdio', command, args, ...(extra.project ? { cwd: extra.project } : {}) }
  }
  if (type !== 'http' && type !== 'streamable-http') return { ...base, blocked: 'transport', detail: type }
  const url = text(entry.url)
  if (url === undefined) return { ...base, blocked: 'entry' }
  return { ...base, transport: 'streamable-http', url }
}

const ADAPTERS = {
  'claude-desktop': {
    label: 'Claude',
    path: (env, home) => (process.platform === 'win32'
      ? join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
      : join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')),
    read: textIn => {
      const doc = JSON.parse(textIn)
      const servers = isTable(doc?.mcpServers) ? doc.mcpServers : {}
      return Object.entries(servers).map(([name, entry]) => jsonServer(name, entry))
    },
  },
  'claude-code': {
    label: 'Claude Code',
    path: (env, home) => join(env.CLAUDE_CONFIG_DIR || home, '.claude.json'),
    read: textIn => {
      const doc = JSON.parse(textIn)
      const out = Object.entries(isTable(doc?.mcpServers) ? doc.mcpServers : {}).map(([name, entry]) => jsonServer(name, entry))
      for (const [project, settings] of Object.entries(isTable(doc?.projects) ? doc.projects : {})) {
        if (!isTable(settings) || !isTable(settings.mcpServers)) continue
        const off = new Set(list(settings.disabledMcpServers) ?? [])
        for (const [name, entry] of Object.entries(settings.mcpServers)) out.push(jsonServer(name, entry, { project, ...(off.has(name) ? { disabled: true } : {}) }))
      }
      return out
    },
  },
  codex: {
    label: 'Codex',
    path: (env, home) => join(env.CODEX_HOME || join(home, '.codex'), 'config.toml'),
    read: async textIn => {
      const { parse } = await dshImport('smol-toml')
      const servers = parse(textIn).mcp_servers ?? {}
      if (!isTable(servers)) throw new TypeError('mcp_servers is not a table')
      return Object.entries(servers).map(([name, entry]) => {
        if (!isTable(entry)) return { name, blocked: 'entry' }
        const environment = text(entry.environment_id)
        if (environment !== undefined && environment !== 'local') return { name, blocked: 'environment', detail: environment }
        const disabled = entry.enabled === false ? { disabled: true } : {}
        const command = text(entry.command)
        if (command !== undefined) {
          const args = entry.args === undefined ? [] : list(entry.args)
          if (args === undefined) return { name, blocked: 'entry' }
          return { name, transport: 'stdio', command, args, ...(text(entry.cwd) ? { cwd: entry.cwd } : {}), ...disabled }
        }
        const url = text(entry.url)
        if (url !== undefined) return { name, transport: 'streamable-http', url, ...disabled }
        return { name, blocked: 'entry' }
      })
    },
  },
}

/**
 * Every source's servers, each with the name Qiao would give it.
 * @param {(name: string) => boolean} taken whether Qiao already has a server of that name.
 * @returns {Promise<{ sources: { id, label, path, state: 'ok'|'missing'|'unreadable'|'invalid', servers: object[] }[] }>}
 */
export async function scanImports(taken, { env = process.env, home = homedir(), readText = path => readFile(path, 'utf8') } = {}) {
  const sources = []
  for (const [id, adapter] of Object.entries(ADAPTERS)) {
    const path = adapter.path(env, home)
    let textIn
    try {
      textIn = await readText(path)
    } catch (error) {
      sources.push({ id, label: adapter.label, path, state: error?.code === 'ENOENT' ? 'missing' : 'unreadable', servers: [] })
      continue
    }
    let found
    try {
      found = await adapter.read(textIn)
    } catch {
      sources.push({ id, label: adapter.label, path, state: 'invalid', servers: [] })
      continue
    }
    const servers = found.map((server) => {
      const as = qiaoName(server.name)
      return {
        ...server,
        source: id,
        as,
        ...(as === undefined && !server.blocked ? { blocked: 'name' } : {}),
        ...(as !== undefined && taken(as) ? { sameName: true } : {}),
      }
    })
    sources.push({ id, label: adapter.label, path, state: 'ok', servers })
  }
  return { sources }
}

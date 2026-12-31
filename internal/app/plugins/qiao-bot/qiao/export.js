// Exporting a Bot's or a group chat's whole record, for looking into how it worked
// and making it better: GET /api/bot/export?botId=… or ?roomId=… answers one ZIP.
//  - sessions/…: every dsh Session the Bot or the group spoke in, each as dsh's own
//    session log export writes it (dsh-session-log-export): the system prompt, the
//    tools of each request, every message, tool call and result, subagents, and the
//    pictures they reference. For a Bot: its own chat, part by part, and its Session
//    in each group; for a group: the group chat and each member's Session there.
//  - bot.json / room.json: the settings (no secret values), memory/: the memory files,
//    what Qiao remembers about the user (as the Bot sees it), and the memory change
//    log rows that concern it, manifest.json: what is where.
//  - next to each session log, transcript.md: the same Session as one readable page,
//    turn by turn, with tool calls and results (long text cut; the log has it whole).
// Files the user attached are listed in the manifest, not copied: they can be large.
// A log only grows, so an export can start at a time (?since=<ms>, or since=last for
// where the last export of the same Bot, group or team ended; 2026-11-09 a week of the
// team was 39 MB zipped): each Session log keeps what happened from then on, starting
// at the turn that ran at that time, with the latest settings and system prompt from
// before it; a Session with nothing new is listed, not copied. The tool list a request
// sends is kept once per Session; a request that repeats it names the one it repeats.
// Known secret values are masked in every text file.
// The whole team (?team=1, 2026-11-01), for looking into how the Bots worked together:
//  - bots/<name>-<id>/ and groups/<name>-<id>/: each one as its own export has it (a
//    group without its members' Sessions, which are under each member's folder);
//  - team/: state.json (the roster, exchanges between Bots, open work, hidden turns),
//    diagnostics.jsonl (the host's warnings and errors), schedules.json (the team's
//    scheduled tasks), approval-rules.json ("always allow"), activity.jsonl (the activity log, qiao/activity.js), usage.json (credits by
//    Bot), memory/journal.jsonl (every memory change) and memory/user.md.
import { publishRoutes } from './attachments.js'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { flushLiveSessionLog, readSessionLogText, sessionLogExportDeps, sessionLogZipEntries } from '../src/dsh/dsh-session-log-export.js'
import { zipSync } from './zip.js'
import { USER_SENDER, hostNote } from '../src/host/constants.js'

export const EXPORT_ROUTE = '/api/bot/export'
const MEMORY_FILE_MAX = 1024 * 1024

const TRANSCRIPT_TEXT_MAX = 4000

const textOf = content => (Array.isArray(content) ? content : []).map(block => (block?.type === 'text' ? block.text : block?.type === 'image' ? '[图片]' : block?.type === 'file' ? `[文件 ${block.name ?? ''}]` : '')).filter(Boolean).join('\n')
const cut = (text, max = TRANSCRIPT_TEXT_MAX) => (text.length > max ? `${text.slice(0, max)}\n…（还有 ${text.length - max} 字，见 session 日志）` : text)
const fence = text => {
  const ticks = '`'.repeat(Math.max(3, ...[...String(text).matchAll(/`+/g)].map(match => match[0].length + 1)))
  return `${ticks}\n${text}\n${ticks}`
}
const when = time => (typeof time === 'number' ? new Date(time).toLocaleString('zh-CN', { hour12: false }) : '')
// Who a user/message is from: the user, another Bot or a group relay, or text dsh adds.
function speaker(source) {
  if (source?.kind === 'user') return '用户'
  if (source?.kind === 'bot' && hostNote(source)) return `Qiao 的提醒（${source.role ?? source.form ?? 'bot'}）`
  if (source?.kind === 'bot') return source.senderName && source.senderName !== USER_SENDER ? `来自 ${source.senderName}（${source.form ?? source.role ?? 'bot'}）` : `团队消息（${source.role ?? source.form ?? 'bot'}）`
  return `注入（${source?.kind ?? '未知'}）`
}

// One Session log (canonical JSONL) as a Markdown page.
export function transcriptOf(jsonl) {
  const lines = jsonl.split('\n').filter(Boolean)
  let header = {}
  try { header = JSON.parse(lines[0]) } catch { /* no header */ }
  const out = []
  let title = header.id ?? ''
  let systemShown
  for (const line of lines.slice(1)) {
    let event
    try { event = JSON.parse(line) } catch { continue }
    const data = event.data ?? {}
    if (event.type === 'session/title') title = data.title ?? title
    else if (event.type === 'turn/start') out.push(`\n## 第 ${data.turn ?? '?'} 轮 · ${when(event.time)}\n`)
    else if (event.type === 'request/context') out.push(`_模型 ${data.provider ?? ''}/${data.model ?? ''}_\n`)
    else if (event.type === 'system/message') {
      const text = textOf(data.message?.content)
      if (text === systemShown) continue
      out.push(`<details><summary>${systemShown === undefined ? '系统提示词' : '系统提示词（变了）'}，${text.length} 字</summary>\n\n${fence(text)}\n\n</details>\n`)
      systemShown = text
    } else if (event.type === 'user/message') {
      const who = speaker(data.source)
      const text = cut(textOf(data.content))
      out.push(data.source?.kind === 'user' || data.source?.kind === 'bot' ? `**${who}**：\n\n${text}\n` : `<details><summary>${who}</summary>\n\n${fence(text)}\n\n</details>\n`)
    } else if (event.type === 'assistant/message') {
      const text = textOf(data.message?.content)
      if (text !== '') out.push(`**助手**：\n\n${cut(text)}\n`)
    } else if (event.type === 'tool/call') out.push(`→ 调用 \`${data.name}\`\n\n${fence(cut(String(data.arguments ?? ''), 2000))}\n`)
    else if (event.type === 'tool/result') out.push(`← 结果${data.message?.isError ? '（出错）' : ''}\n\n${fence(cut(textOf(data.message?.content), 2000))}\n`)
    else if (event.type === 'turn/end' && data.reason?.kind && data.reason.kind !== 'completed') out.push(`_这一轮结束：${data.reason.kind}${data.reason.message ? `，${data.reason.message}` : ''}_\n`)
  }
  return [`# ${title}`, '', `会话 \`${header.id ?? ''}\` · 开始于 ${when(header.createdAt)}${header.cwd ? ` · 工作目录 \`${header.cwd}\`` : ''}`, '', ...out].join('\n')
}

// Settings a Session carries from before the cut: the latest of each stays with it.
const CARRIED = new Set(['system/message', 'model/selection', 'permission/preset', 'sandbox/mode', 'approval/policy', 'session/title'])

/**
 * A Session log (session.v4.jsonl) from `since` on: the header line, the latest of each
 * setting from before, then every event from the turn that ran at `since` (a turn is
 * never cut in two). Undefined when nothing happened since.
 */
export function sliceLog(content, since) {
  const lines = String(content).split('\n').filter(line => line.trim() !== '')
  const events = lines.map((line) => {
    try { return JSON.parse(line) } catch { return undefined }
  })
  let cut = -1
  let open = -1
  for (let at = 0; at < events.length; at += 1) {
    const event = events[at]
    if (typeof event?.time === 'number' && event.time >= since) {
      cut = open === -1 ? at : open
      break
    }
    if (event?.type === 'turn/start') open = at
    else if (event?.type === 'turn/end') open = -1
  }
  if (cut === -1) return undefined
  const head = []
  const latest = new Map()
  for (let at = 0; at < cut; at += 1) {
    const event = events[at]
    if (event === undefined) continue
    if (typeof event.time !== 'number' && event.type === 'session') head.push(lines[at])
    else if (CARRIED.has(event.type)) latest.set(event.type, at)
  }
  const carried = [...latest.values()].sort((a, b) => a - b).map(at => lines[at])
  return `${[...head, ...carried, ...lines.slice(cut)].join('\n')}\n`
}

/**
 * The tool list of each request, kept once: a request/header whose tools are the same
 * as an earlier one's in this log has `tools: { sameAsSeq }` naming that one.
 */
export function dedupeTools(content) {
  const seen = new Map()
  const out = String(content).split('\n').map((line) => {
    if (!line.includes('"request/header"')) return line
    let event
    try { event = JSON.parse(line) } catch { return line }
    const tools = event?.type === 'request/header' ? event.data?.header?.tools : undefined
    if (tools === undefined) return line
    const key = JSON.stringify(tools)
    const first = seen.get(key)
    if (first === undefined) {
      seen.set(key, event.seq)
      return line
    }
    event.data.header.tools = { sameAsSeq: first }
    return JSON.stringify(event)
  })
  return out.join('\n')
}

// A team member's folder: its name and the end of its id, so two with one name differ.
const folderOf = (name, id) => `${safe(name)}-${String(id).slice(-6)}`
const safe = text => String(text ?? '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 60) || 'unnamed'
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

export function install(rt) {
  const { ctx } = rt
  const mask = text => rt.redactSecrets?.(text) ?? text

  async function sessionEntries(deps, sessionId, prefix, manifest, since) {
    await flushLiveSessionLog(deps, sessionId)
    const whole = await readSessionLogText(deps.sessionPersistence, sessionId)
    if (whole === undefined) {
      manifest.missing.push({ sessionId, path: prefix })
      return []
    }
    const sliced = since === undefined ? whole : sliceLog(whole, since)
    if (sliced === undefined) {
      manifest.unchanged.push(prefix)
      return []
    }
    const content = dedupeTools(sliced)
    const out = []
    for await (const entry of sessionLogZipEntries(deps, content, sessionId, true)) {
      const path = `${prefix}/${entry.path}`
      if (entry.content !== undefined) {
        const text = mask(entry.content)
        out.push([path, text])
        if (path.endsWith('.jsonl')) out.push([path.replace(/[^/]+$/, 'transcript.md'), transcriptOf(text)])
      }
      else if (entry.data !== undefined) out.push([path, entry.data])
      else {
        manifest.notCopied.push(path)
        await entry.chunks?.return?.()
      }
    }
    return out
  }

  // The Bot's Sessions: its own chat part by part, then each group it is in.
  function botSessions(bot) {
    const own = rt.partsOf(bot.id).map(part => ({ sessionId: part.sessionId, path: `sessions/own/part-${part.number}`, kind: 'own', part: part.number, startedAt: part.startedAt ?? null, endedAt: part.endedAt ?? null }))
    const groups = Object.values(rt.state.rooms).filter(room => room.sessions?.[bot.id] !== undefined || room.segments?.[bot.id] !== undefined)
      .flatMap(room => rt.partsOf(bot.id, room.id).map(part => ({ sessionId: part.sessionId, path: `sessions/groups/${safe(room.name)}-${room.id.slice(-6)}/part-${part.number}`, kind: 'group', roomId: room.id, roomName: room.name, part: part.number })))
    return [...own, ...groups]
  }
  function roomSessions(room) {
    const members = [...new Set([...room.members, ...Object.keys(room.sessions ?? {}), ...Object.keys(room.segments ?? {})])]
    return [
      { sessionId: room.id, path: 'sessions/group-chat', kind: 'room' },
      ...members.flatMap(botId => rt.partsOf(botId, room.id).map(part => ({ sessionId: part.sessionId, path: `sessions/members/${safe(rt.botOf(botId)?.name ?? botId)}/part-${part.number}`, kind: 'member', botId, botName: rt.botOf(botId)?.name ?? null, part: part.number }))),
    ]
  }

  async function memoryEntries(dir, prefix) {
    let names = []
    try {
      names = (await readdir(dir)).filter(name => name.endsWith('.md'))
    } catch { /* none yet */ }
    const out = []
    for (const name of names) {
      const path = join(dir, name)
      if ((await stat(path)).size > MEMORY_FILE_MAX) continue
      out.push([`${prefix}/${name}`, mask(await readFile(path, 'utf8'))])
    }
    return out
  }
  async function journalRows(keep) {
    let text = ''
    try {
      text = await readFile(join(rt.home, 'memory', 'journal.jsonl'), 'utf8')
    } catch { /* none yet */ }
    const rows = text.split('\n').filter(line => {
      try {
        return keep(JSON.parse(line))
      } catch {
        return false
      }
    })
    return rows.length > 0 ? `${rows.join('\n')}\n` : ''
  }
  const memoryDir = (...parts) => join(rt.home, 'memory', ...parts)
  const safeId = id => (/^[\w-]{1,128}$/.test(id) ? id : undefined)

  // Settings without anything secret: a capability keeps its name and kind.
  const botSettings = bot => ({
    id: bot.id, name: bot.name, role: bot.role ?? null, main: rt.isMain(bot.id), private: bot.private === true,
    model: bot.model ?? null, effort: bot.effort ?? null, instructions: bot.instructions ?? '', workDir: bot.workDir ?? null,
    permission: bot.permission ?? null, createdAt: bot.createdAt ?? null,
    capabilities: (Array.isArray(bot.capabilities) ? bot.capabilities : []).map(item => (typeof item === 'string' ? item : item?.name ?? null)).filter(Boolean),
  })

  const exportDeps = () => {
    const deps = sessionLogExportDeps(ctx)
    if (deps.sessionQuery === undefined || deps.sessionPersistence === undefined || deps.attachments === undefined) throw Object.assign(new Error('Session logs cannot be read on this host'), { status: 500 })
    return deps
  }

  // One Bot's or group's files, paths relative to its folder. In a team export a group
  // leaves its members' Sessions to their own folders, and no Bot repeats the user memory.
  async function collect(deps, { bot, room }, { inTeam = false, since } = {}) {
    const sessions = bot ? botSessions(bot) : roomSessions(room).filter(item => !inTeam || item.kind !== 'member')
    const manifest = {
      exportedAt: new Date().toISOString(),
      kind: bot ? 'bot' : 'room',
      ...(bot ? { bot: { id: bot.id, name: bot.name } } : { room: { id: room.id, name: room.name } }),
      ...(since === undefined ? {} : { since: new Date(since).toISOString() }),
      sessions,
      missing: [],
      notCopied: [],
      unchanged: [],
      about: 'transcript.md next to each log is the same Session as a readable page. Each session.v4.jsonl is one dsh Session log: a header line, then one JSON event per line (system/message is the system prompt, request/header the model and tools of a request, user/message, assistant/message, tool/call and tool/result the conversation). With "since", each log starts at the turn that ran then, after the header and the latest settings from before; "unchanged" lists Sessions with nothing new. A request/header whose tools are {"sameAsSeq": n} sends the same tools as the request/header with seq n. memory/journal.jsonl is the memory change log: auto=true rows come from the memory review after a turn. notCopied lists attached files left out.',
    }
    const files = []
    if (bot) {
      files.push(['bot.json', JSON.stringify(botSettings(bot), null, 2)])
      const id = safeId(bot.id)
      if (id) files.push(...await memoryEntries(memoryDir('bots', id), 'memory/own'))
      for (const item of sessions.filter(entry => entry.kind === 'group')) {
        const rid = safeId(item.roomId)
        if (rid && !files.some(([path]) => path.startsWith(`memory/groups/${safe(item.roomName)}`))) files.push(...await memoryEntries(memoryDir('groups', rid), `memory/groups/${safe(item.roomName)}-${item.roomId.slice(-6)}`))
      }
      if (!inTeam) files.push(...userMemory())
      const rooms = new Set(sessions.filter(entry => entry.kind === 'group').map(entry => entry.roomId))
      files.push(['memory/journal.jsonl', mask(await journalRows(row => row.actor === bot.id || row.scope === `bot:${bot.id}` || [...rooms].some(rid => row.scope === `group:${rid}`)))])
    } else {
      files.push(['room.json', JSON.stringify({
        id: room.id, name: room.name, notice: room.notice ?? '', mode: room.mode ?? null, admin: room.admin ?? null,
        members: room.members.map(id => ({ id, name: rt.botOf(id)?.name ?? null })),
      }, null, 2)])
      const rid = safeId(room.id)
      if (rid) files.push(...await memoryEntries(memoryDir('groups', rid), 'memory/group'))
      files.push(['memory/journal.jsonl', mask(await journalRows(row => row.scope === `group:${room.id}`))])
    }
    // One Session that cannot be read is listed, and the rest still go out.
    for (const item of sessions) {
      try {
        files.push(...await sessionEntries(deps, item.sessionId, item.path, manifest, since))
      } catch (error) {
        manifest.missing.push({ sessionId: item.sessionId, path: item.path, error: error?.message ?? String(error) })
      }
    }
    files.unshift(['manifest.json', JSON.stringify(manifest, null, 2)])
    return { manifest, files }
  }

  const userMemory = () => {
    const user = rt.kbMemory?.files?.() ?? []
    return user.some(file => file.entries.length > 0) ? [['memory/user.md', mask(user.map(file => file.content).join('\n'))]] : []
  }
  const readText = async (path) => {
    try {
      return await readFile(path, 'utf8')
    } catch {
      return ''
    }
  }
  const json = value => `${JSON.stringify(value, null, 2)}\n`
  // A part of the team that cannot be read is noted in the manifest; the rest still go out.
  async function attempt(manifest, what, read) {
    try {
      return await read()
    } catch (error) {
      manifest.missing.push({ path: what, error: error?.message ?? String(error) })
      return []
    }
  }

  async function teamFiles(deps, since) {
    const manifest = {
      exportedAt: new Date().toISOString(),
      kind: 'team',
      ...(since === undefined ? {} : { since: new Date(since).toISOString() }),
      bots: [],
      rooms: [],
      missing: [],
      about: 'bots/<name>-<id>/ and groups/<name>-<id>/ are each laid out as a single Bot or group export (see its manifest.json); a group folder leaves out its members\' Sessions, which are under each member\'s folder. team/state.json is the team as the Bot host keeps it: bots, rooms, exchanges between Bots, open work (works), turns that answered another Bot (exchangeTurns). team/diagnostics.jsonl is the host\'s warnings and errors. team/memory/journal.jsonl is every memory change; auto=true rows come from the memory review.',
    }
    const files = []
    for (const bot of Object.values(rt.state.bots)) {
      const folder = `bots/${folderOf(bot.name, bot.id)}`
      manifest.bots.push({ id: bot.id, name: bot.name, main: rt.isMain(bot.id), private: bot.private === true, path: folder })
      const part = await attempt(manifest, folder, () => collect(deps, { bot }, { inTeam: true, since }))
      files.push(...(part.files ?? []).map(([path, data]) => [`${folder}/${path}`, data]))
      for (const gone of part.manifest?.missing ?? []) manifest.missing.push({ ...gone, path: `${folder}/${gone.path}` })
    }
    for (const room of Object.values(rt.state.rooms)) {
      const folder = `groups/${folderOf(room.name, room.id)}`
      manifest.rooms.push({ id: room.id, name: room.name, path: folder })
      const part = await attempt(manifest, folder, () => collect(deps, { room }, { inTeam: true, since }))
      files.push(...(part.files ?? []).map(([path, data]) => [`${folder}/${path}`, data]))
      for (const gone of part.manifest?.missing ?? []) manifest.missing.push({ ...gone, path: `${folder}/${gone.path}` })
    }
    files.push(['team/state.json', mask(json(rt.state))])
    for (const name of ['diagnostics.jsonl.1', 'diagnostics.jsonl']) {
      const text = await readText(join(rt.home, 'logs', name))
      if (text !== '') files.push([`team/${name}`, mask(text)])
    }
    files.push(...await attempt(manifest, 'team/schedules.json', async () => [['team/schedules.json', mask(json(await rt.scheduleEndpoint('schedules')))]]))
    const rules = await readText(join(rt.home, 'qiao-approval-rules.json'))
    if (rules !== '') files.push(['team/approval-rules.json', mask(rules)])
    const activity = await readText(join(rt.home, 'qiao-activity.jsonl'))
    if (activity !== '') files.push(['team/activity.jsonl', mask(activity)])
    if (typeof rt.usageView === 'function') files.push(...await attempt(manifest, 'team/usage.json', async () => [['team/usage.json', json(await rt.usageView({}))]]))
    files.push(['team/memory/journal.jsonl', mask(await readText(join(rt.home, 'memory', 'journal.jsonl')))])
    files.push(...userMemory().map(([path, data]) => [`team/${path}`, data]))
    files.unshift(['manifest.json', json(manifest)])
    return files
  }

  // Where the last export of a Bot, group or team ended, for since=last.
  const exportsDone = () => (rt.state.qiaoExports ??= {})
  // `since`: a time (ms), 'last', or undefined for everything.
  async function exportZip({ botId, roomId, team = false, since }) {
    await rt.load()
    const deps = exportDeps()
    const startedAt = Date.now()
    let name
    let files
    let key
    if (team) {
      key = 'team'
    } else {
      const room = roomId ? rt.roomOf(roomId) : undefined
      const bot = botId ? rt.botOf(botId) : undefined
      if (bot === undefined && room === undefined) throw Object.assign(new Error('Unknown Bot or group chat'), { status: 404 })
      key = bot ? `bot:${bot.id}` : `room:${room.id}`
    }
    const from = since === 'last' ? exportsDone()[key] : since
    if (team) {
      name = `团队-${stamp()}`
      files = await teamFiles(deps, from)
    } else {
      const room = roomId ? rt.roomOf(roomId) : undefined
      const bot = botId ? rt.botOf(botId) : undefined
      name = `${bot ? safe(bot.name) : safe(room.name)}-${stamp()}`
      const part = await collect(deps, { bot, room }, { since: from })
      files = part.files
    }
    const zip = zipSync(files.filter(([, data]) => data !== '').map(([path, data]) => [`${name}/${path}`, data]))
    // Read-only hosts still export; only the host that saves the team remembers it.
    if (rt.readOnly?.() === undefined) {
      exportsDone()[key] = startedAt
      void rt.save().catch(() => {})
    }
    return { name, zip }
  }
  // ?since=<ms> or since=last; anything else exports everything.
  const sinceOf = (value) => {
    if (value === 'last') return 'last'
    const ms = Number(value)
    return value && Number.isFinite(ms) && ms > 0 ? ms : undefined
  }

  async function serveExport(request) {
    const url = new URL(request.url)
    try {
      const { name, zip } = await exportZip({ botId: url.searchParams.get('botId') || undefined, roomId: url.searchParams.get('roomId') || undefined, team: url.searchParams.get('team') === '1', since: sinceOf(url.searchParams.get('since')) })
      const file = `${name}.zip`
      const ascii = file.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
      return new Response(zip, { status: 200, headers: { 'content-type': 'application/zip', 'content-length': String(zip.length), 'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file)}`, 'cache-control': 'no-store' } })
    } catch (error) {
      rt.warn('ds-bot: export failed: %s', error?.message ?? error)
      return new Response(error?.message ?? 'Export failed', { status: error?.status ?? 500, headers: { 'cache-control': 'no-store' } })
    }
  }

  if (ctx.connection?.fetch?.register) {
    ctx.effect(() => ctx.connection.fetch.register({ path: EXPORT_ROUTE, methods: ['GET'], requestBody: 'buffered', fetch: serveExport }), 'qiao: export a Bot, a group chat, or the whole team')
    ctx.effect(() => publishRoutes({ [EXPORT_ROUTE]: serveExport }), 'qiao: remote export route')
  }
  rt.exportZip = exportZip
}

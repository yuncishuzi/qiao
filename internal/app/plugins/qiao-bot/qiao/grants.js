// Spoken grants for tools and folders, confirmed on the host's card (kb rule-packs design §6, §12 长期授权,
// §19.3-10, §19.7 F9).
//
// 远山: the boss said 「所有成员都可以使用 board_items」 and 「不用再跟我确认权限」; it only went into memory, the
// spreadsheet member still got the 「升级权限」 card every time it wrote to D:, and the user gave up on members.
// The grant register (qiao/outward.js, rule-pack actions) is widened by two kinds:
//  - a tool grant: one tool's approval card no longer shows for the Bots named (or all of them);
//  - a folder grant: the folder joins the writable roots of the named Bots' Sessions (dsh sandbox-policy
//    registerWritableRoot), so writes there need no 「升级权限」 while every call stays in its sandbox mode. A folder
//    grant answers no approval card: an escalation runs the whole command unfenced (review 2026-12-11).
// How a grant comes to be (the merge bar: never without the card):
//  - only a line the user typed in a Bot's own chat, sent by their own client with its origin mark
//    (qiao/user-changes.js, as for the pack grants); a line from a sender it cannot confirm (IM, a lapsed mark)
//    that reads like a grant gives nothing and drops every kept grant (only ever stricter);
//  - the host reads the scope from the words (a tool's name, a folder's path, Bots' names, how long), or from the
//    permission card the Bots showed last when the words name none ("不用再跟我确认权限" right after one), and asks
//    on its own card (执行 / 先不, no "always"): what, for which Bots, until when. Only 执行 keeps it;
//  - words that take it back ("写 D:\PLC 先问我", "收回 board_items 的授权") drop the matching grants at once.
// What a grant never does: answer the host's own cards (outward actions: sending, spending, deleting — those
// are qiao/outward.js's and never reach DSH's approval request), a colleague's work in a shared group
// (qiao/member-approvals.js asks the owner there), a connector or the shell as a tool, or any sandbox escalation. Grants show in each Bot's 「始终允许的操作」 and are taken away
// there (qiao/approval-rules.js). Light framework on only, both the card and the answering.
import { createHash } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { lightOn } from './rules.js'
import { visible } from './outward.js'
import { grantWritableRoot } from '../src/dsh/writable-root.js'

export const GRANT_DAYS = 30
export const GRANT_CARD_MS = 2 * 60 * 60 * 1000
const RECENT_MS = 30 * 60 * 1000
const DAY = 24 * 3600_000
const ESCALATION = /^escalate sandbox to ([\w-]+):/
const FILE_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'str_replace_based_edit_tool', 'apply_patch'])
// Tools a grant never covers: the shell and code runners (they do anything), connectors and messages (they act as
// the user outward), keys, the browser with the user's sign-ins, the team's set-up, and names that delete or pay.
const NEVER = /^(?:bash|pwsh|terminal|run_code|dingtalk_cli|feishu_cli|wecom_cli|tmeet_cli|im_send|dsh_im_|message_bot|message_remote_bot|browser_|request_secret|list_secrets|web_fetch|working_directory|schedule_|set_team_folder|create_bot|update_bot|delete_|ask_user|qiao_grant)|(?:^|[_-])(?:send|post|publish|order|orders|buy|purchase|pay|payment|recharge|topup|charge|refund|transfer|withdraw|delete|remove|drop|purge|destroy)(?:[_-]|$)/i
// Words that give, and words that take back (taking back is wide: one missed is a grant kept).
// The same words in camelCase (sendMessage, createOrder): names that send, spend or delete (review 2026-12-11).
const NEVER_CAMEL = /(?:^|__)(?:send|post|publish|order|buy|purchase|pay|recharge|topup|charge|refund|transfer|withdraw|delete|remove|drop|purge|destroy)[A-Z]|(?:^|[a-z0-9])(?:Send|Post|Publish|Order|Buy|Purchase|Pay|Recharge|Topup|TopUp|Charge|Refund|Transfer|Withdraw|Delete|Remove|Drop|Purge|Destroy)(?:[A-Z_]|s?$)/
/** Whether a tool can never be granted. Pure. */
export const neverGranted = tool => NEVER.test(String(tool)) || NEVER_CAMEL.test(String(tool))
const GIVE = /(?:都|也)?可以(?:直接)?(?:使用|用|调用|写|改|存|保存|访问)|随便(?:用|写|改)|不用(?:再)?(?:跟我|向我|找我|问我)?(?:确认|问|批|审批|申请|弹)|不必(?:再)?(?:跟我)?(?:确认|问)|别(?:再)?(?:问|弹)|直接(?:写|用|存|改)|授权给|放开|开放给/
const TAKE = /先问我|要问我|问一下我|还是(?:要)?(?:确认|问)|收回|撤(?:销|回)|取消(?:掉)?.{0,12}(?:权限|授权)|不(?:许|准|能|要)(?:再)?(?:用|写|改|调)|别(?:再)?(?:用|写|改|调)/
const ALL = /所有(?:的)?(?:成员|助手|人|bot)|成员都|助手都|大家都|全部(?:成员|助手)|每个(?:成员|助手)|all (?:bots|members)/i
const PATH_CHARS = '[^\\s，。、；;：:"\'“”‘’「」()（）<>|*?`]'
const WIN_PATH = new RegExp(`(?<![A-Za-z])([A-Za-z]):[\\\\/]${PATH_CHARS}*|(?<![A-Za-z])([A-Za-z]):(?=$|[\\s，。、])`, 'g')
const DRIVE_WORD = /(?<![A-Za-z])([A-Za-z])\s*盘/g
const POSIX_PATH = new RegExp(`(?<![\\w.~:/])(?:~|/(?:Users|Volumes|home|mnt|data|srv|tmp|private/tmp))(?:/${PATH_CHARS}*)?`, 'g')
const TAIL = /(?:下面|下|里面|里|中|的|目录|文件夹|这个|上|都|也)+$/
const TOOL_WORD = /(?<![\w./\\])[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+(?![\w])/g
// Folders a grant is never kept for: the system's, a home or a volume as a whole, any drive as a whole (D: too:
// on Windows a folder grant also opens it to the Bot's pwsh, qiao/folder-acl.js).
const POSIX_NEVER_IN = ['/System', '/Library', '/usr', '/bin', '/sbin', '/etc', '/var', '/private/etc', '/private/var', '/opt', '/Applications', '/dev', '/proc']
const POSIX_NEVER_AT = ['/', '/Users', '/Volumes', '/home', '/root', '/private', '/mnt', '/tmp']
const WIN_NEVER_IN = ['c:/windows', 'c:/program files', 'c:/program files (x86)', 'c:/programdata']
const WIN_NEVER_AT = ['c:', 'c:/users']

/** How long a 「升级权限」 allowed once for a folder holds for that Bot and folder (writes only). */
export const FOLDER_PASS_MS = 2 * 60 * 60 * 1000
const clip = (text, max) => { const one = String(text ?? '').replace(/\s+/g, ' ').trim(); return one.length > max ? `${one.slice(0, max)}…` : one }
const isWin = path => /^[A-Za-z]:(?:[\\/]|$)/.test(path)

/** A path as compared: Windows lower-cased with "/", no trailing "/"; posix normalised. Undefined when it is one it cannot tell. Pure. */
export function normalPath(given, home = homedir()) {
  let path = String(given ?? '').trim().replace(/^["']|["']$/g, '')
  if (path === '' || /[$%`]/.test(path)) return undefined
  if (path === '~' || path.startsWith('~/')) path = join(home, path.slice(1))
  if (isWin(path)) {
    const parts = path.replace(/\\/g, '/').split('/').filter((part, index) => index === 0 || part !== '' && part !== '.')
    if (parts.includes('..')) return undefined
    return parts.join('/').toLowerCase().replace(/\/+$/, '')
  }
  if (!path.startsWith('/') || path.split('/').includes('..')) return undefined
  const normal = posix.normalize(path).replace(/\/+$/, '')
  return normal === '' ? '/' : normal
}
/** Whether `path` is `dir` or inside it (both from normalPath). Pure. */
export const within = (path, dir) => path !== undefined && dir !== undefined && (path === dir || path.startsWith(dir.endsWith('/') ? dir : `${dir}/`))

/**
 * Whether a folder may be granted: never the system's, a whole home or volume, a whole drive, nor Qiao's own data
 * (`guarded`: dsh's home and the team's, from normalPath, real paths — the approval rules live there) or a folder
 * holding it. Pure.
 */
export function grantableDir(dir, home = homedir(), guarded = []) {
  if (dir === undefined) return false
  if (guarded.some(data => data !== undefined && (within(dir, data) || within(data, dir)))) return false
  // A share's server or the share itself (\\\\host, \\\\host\\share): never; a folder inside it may be (review 12-12).
  if (dir.startsWith('//')) return dir.split('/').filter(Boolean).length >= 3
  if (/^[a-z]:/.test(dir)) return !/^[a-z]:$/.test(dir) && !WIN_NEVER_AT.includes(dir) && !WIN_NEVER_IN.some(bad => within(dir, bad)) && !/^[a-z]:\/users\/[^/]+$/.test(dir)
  // A mounted volume as a whole (/Volumes/X, /mnt/X, /media/X, /media/user/X): never (review 12-12).
  if (/^\/(?:Volumes|mnt|media)(?:\/[^/]+)?$/.test(dir) || /^\/media\/[^/]+\/[^/]+$/.test(dir)) return false
  return !POSIX_NEVER_AT.includes(dir) && dir !== normalPath(home) && !POSIX_NEVER_IN.some(bad => within(dir, bad)) && !/^\/(?:Users|home)\/[^/]+$/.test(dir)
}

/** The folders a line names. Pure. */
export function foldersIn(text, home = homedir()) {
  const out = []
  const add = (raw) => {
    const dir = normalPath(String(raw).replace(TAIL, ''), home)
    if (dir !== undefined && !out.includes(dir)) out.push(dir)
  }
  for (const match of String(text).matchAll(WIN_PATH)) add(match[0])
  for (const match of String(text).matchAll(DRIVE_WORD)) add(`${match[1]}:/`)
  for (const match of String(text).matchAll(POSIX_PATH)) add(match[0])
  // A deeper one named along with its parent: the deeper one (D:\PLC with D 盘 said loosely).
  return out.filter(dir => !out.some(other => other !== dir && within(other, dir)))
}

/**
 * The absolute paths a shell command names (quoted or bare tokens starting with / or X:\\), in normalPath's form.
 * Only to point a card's folder out, or to see that an escalation is not needed: never to allow anything. Pure.
 */
export function commandPaths(command, home = homedir()) {
  const out = []
  const abs = text => /^(?:\/|[A-Za-z]:[\\/])/.test(text)
  const add = (raw) => {
    const path = normalPath(raw, home)
    if (path !== undefined && !out.includes(path)) out.push(path)
  }
  for (const match of String(command ?? '').matchAll(/"([^"]*)"|'([^']*)'|([^\s"';|&<>()]+)/g)) {
    let token = (match[1] ?? match[2] ?? match[3] ?? '').trim()
    // VAR=/path, --out=D:\\x: the part after the first '='.
    const eq = /^[A-Za-z_][\w-]*=|^--?[\w-]+=/.exec(token)
    if (eq !== null) token = token.slice(eq[0].length).replace(/^["']|["']$/g, '')
    if (abs(token)) add(token)
  }
  // `cd <absolute>` then relative paths with a slash in them (DST='D盘/项目/x.db'): taken against that folder.
  const cd = /(?:^|[;&|]\s*|\s)cd\s+(?:--\s+)?(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/.exec(String(command ?? ''))
  const dir = cd === null ? undefined : (cd[1] ?? cd[2] ?? cd[3])
  if (dir !== undefined && abs(dir)) {
    const base = dir.replace(/[\\/]+$/, '')
    for (const match of String(command ?? '').matchAll(/"([^"]*)"|'([^']*)'|([^\s"';|&<>()]+)/g)) {
      let token = (match[1] ?? match[2] ?? match[3] ?? '').trim()
      const eq = /^[A-Za-z_][\w-]*=|^--?[\w-]+=/.exec(token)
      if (eq !== null) token = token.slice(eq[0].length).replace(/^["']|["']$/g, '')
      if (!abs(token) && token.includes('/') && !token.startsWith('-') && !/^[a-z]+:\/\//i.test(token) && !token.startsWith('..')) add(`${base}/${token}`)
    }
  }
  return out
}

/** The folder name said right after a drive word (「D 盘自动化工程项目这个文件夹」 → 自动化工程项目), or undefined. Pure. */
export function folderHint(text) {
  const match = /(?<![A-Za-z])[A-Za-z]\s*盘[\s\\/]*([\p{L}\p{N}_.-]{2,40}?)(?=这个|那个|文件夹|目录|里面|里|下面|下|的|不用|不必|$|\s|[，。、])/u.exec(String(text ?? ''))
  return match === null || /^(?:这|那|此|该)/.test(match[1]) ? undefined : match[1]
}

/** How long a grant holds, from the words: [until, { zh, en }]. Pure. */
export function untilOf(text, now) {
  const end = new Date(now)
  const days = /今天|今日|today/i.test(text) ? 0 : /这周|本周|这个星期|this week/i.test(text) ? 7 : /这个月|本月|this month/i.test(text) ? 30
    : /(\d{1,3})\s*(?:天|days?)/i.test(text) ? Math.min(365, Number(/(\d{1,3})\s*(?:天|days?)/i.exec(text)[1])) : /一直|永久|长期|以后都|今后都|always|forever/i.test(text) ? 365 : GRANT_DAYS
  if (days === 0) end.setHours(23, 59, 59, 999)
  else end.setTime(now + days * DAY)
  return end.getTime()
}

// A tool called by its everyday name (§19.8 follow-up: 「看板写入不用再问」): the parts of a tool's name the words
// stand for. Such words point at the permission card shown last only when that card's tool has those parts; else
// nothing is kept (never a guess at another tool).
const TOOL_WORDS_ZH = [
  [/看板|任务板|任务面板|board/i, /board/i],
  [/表格|进度表|跟踪表|台账|sheet|excel/i, /sheet|excel|xls|table/i],
  [/日历|日程/, /calendar|event/i],
  [/记忆/, /memory|remember/i],
  [/知识库/, /kb|knowledge/i],
  [/图片|图像|画图|生图/, /image|picture/i],
  [/文档/, /doc/i],
]
const ACT_WORDS_ZH = [
  [/写入|写|修改|改|更新|编辑/, /write|edit|update|set|items|patch/i],
  [/添加|新增|加/, /add|create|insert|items/i],
  [/读取|查看|读|看/, /read|get|list|view|show|search/i],
]
/** The tool the everyday words name, as the card's tool when it fits: tool, null (named, but not that card's), or undefined (none named). Pure. */
export function toolByWords(line, recentTool) {
  const things = TOOL_WORDS_ZH.filter(([words]) => words.test(line))
  if (things.length === 0) return undefined
  const tool = String(recentTool ?? '')
  if (tool === '' || !things.every(([, parts]) => parts.test(tool))) return null
  // An act said beside it (写入, 读) must fit the tool too: 「看板写入」 is not board_read.
  const rest = things.reduce((text, [words]) => text.replace(new RegExp(words.source, 'gi'), ' '), line).replace(GIVE, ' ')
  const acts = ACT_WORDS_ZH.filter(([words]) => words.test(rest))
  return acts.length === 0 || acts.some(([, parts]) => parts.test(tool)) ? tool : null
}

/**
 * What a line the user typed asks: { give: true, kind, tool | dir, bots, until } to keep, { give: false, ... } to take
 * back, or undefined. `bots`: [{ id, name }] of the team; `recent`: the permission card shown last ({ tool, dir? },
 * for words that name no tool or folder). Pure.
 */
export function grantProposal(text, { bots = [], recent, now = Date.now(), home = homedir(), guarded = [] } = {}) {
  const line = String(text ?? '').trim()
  if (line === '') return undefined
  const take = TAKE.test(line)
  if (!take && !GIVE.test(line)) return undefined
  const named = bots.filter(bot => typeof bot?.name === 'string' && bot.name.length >= 2 && line.includes(bot.name)).map(bot => bot.id)
  const all = ALL.test(line)
  const dirs = foldersIn(line, home)
  const tools = [...new Set([...line.matchAll(TOOL_WORD)].map(match => match[0]))]
  let scope
  let fromCard = false
  // The words without the Bots' names (a Bot called 「表格」 is no sheet), and the tool of a card that named no folder.
  const unnamed = bots.filter(bot => typeof bot?.name === 'string' && bot.name.length >= 2).reduce((text, bot) => text.split(bot.name).join(' '), line)
  const cardTool = recent?.dir === undefined ? recent?.tool : undefined
  // Only a drive said (「D 盘自动化工程项目这个文件夹」, 「D 盘这个文件夹」): never the drive whole. The folder is the one
  // the last card named, cut at the name said after the drive when there is one; none found → the drive (refused).
  const drives = dirs.filter(dir => /^[a-z]:\/?$/.test(dir))
  if (dirs.length > 0 && drives.length === dirs.length && !take && recent?.dir !== undefined) {
    const hint = folderHint(line)
    const parts = String(recent.dir).split('/')
    const at = hint === undefined ? -1 : parts.findLastIndex((part, index) => index > 0 && part.toLowerCase() === hint.toLowerCase())
    const sameDrive = !/^[a-z]:/.test(recent.dir) || drives.some(drive => recent.dir.startsWith(drive.replace(/\/$/, '')))
    const dir = !sameDrive ? undefined : at > 0 ? parts.slice(0, at + 1).join('/') : hint === undefined ? recent.dir : undefined
    if (dir !== undefined) { scope = { kind: 'folder', dir }; fromCard = true }
  }
  if (scope !== undefined) { /* found from the card above */ }
  else if (dirs.length > 0) scope = { kind: 'folder', dir: dirs[0] }
  else if (tools.length > 0) scope = { kind: 'tool', tool: tools[0] }
  else if (toolByWords(unnamed, cardTool) !== undefined) {
    // A tool by its everyday name: the card's tool when it fits, else nothing kept.
    const tool = toolByWords(unnamed, cardTool)
    if (tool === null) return undefined
    // Taken from the card: for that card's Bot, all of them only when the words say so.
    scope = { kind: 'tool', tool }
    fromCard = true
  }
  else if (!take && recent !== undefined && /权限|确认|批|审批|弹|这个|这类|这种/.test(line)) {
    scope = recent.dir !== undefined ? { kind: 'folder', dir: recent.dir } : { kind: 'tool', tool: recent.tool }
    fromCard = true
  }
  if (scope === undefined) return undefined
  // Bots named → those; else everyone when the words say so or name the scope; a scope taken from a card → that card's Bot.
  const who = named.length > 0 && !all ? named : fromCard && !all && typeof recent.bot === 'string' ? [recent.bot] : '*'
  const proposal = { give: !take, ...scope, bots: who, until: untilOf(line, now) }
  if (!take && scope.kind === 'tool' && neverGranted(scope.tool)) return { ...proposal, refused: 'tool' }
  // The same for a folder named in the words and one taken from the card shown last.
  if (!take && scope.kind === 'folder' && !grantableDir(scope.dir, home, guarded)) return { ...proposal, refused: 'folder' }
  return proposal
}

const dateText = (at) => { const when = new Date(at); return { zh: `${when.getMonth() + 1}月${when.getDate()}日`, en: when.toISOString().slice(0, 10) } }
/** The grant in words, for the card, the chat line and the settings list: { zh, en }. Pure. */
export function grantLabel(grant, names = {}) {
  const who = grant.bots === '*' ? { zh: '所有助手', en: 'every Bot' } : { zh: grant.bots.map(id => names[id] ?? id).join('、'), en: grant.bots.map(id => names[id] ?? id).join(', ') }
  // A linked folder (user 12-15): kept until taken off, in the folder menu under the chat box.
  if (grant.linked === true) { const dir = typeof grant.shown === 'string' ? grant.shown : execPath(grant.dir); return { zh: visible(`把 ${dir} 关联给${who.zh}`), en: visible(`${dir} linked to ${who.en}`) } }
  const until = dateText(grant.until)
  const what = grant.kind === 'tool' ? { zh: `使用工具 ${grant.tool}`, en: `using the tool ${grant.tool}` }
    : grant.kind === 'sheet-folder' ? { zh: `用表格工具改 ${grant.dir} 里的表`, en: `changing sheets in ${grant.dir} with the sheet tools` }
      : { zh: `往 ${grant.dir} 里写文件`, en: `writing files in ${grant.dir}` }
  return { zh: visible(`${who.zh}${what.zh}不用再确认（到 ${until.zh}）`), en: visible(`${what.en} needs no approval for ${who.en} (until ${until.en})`) }
}
/** The host's card: what, for whom, until when, and what it never covers (`windows`: who else a folder grant reaches there). Pure. */
export function grantCardText(grant, names = {}, { windows = false } = {}) {
  const label = grantLabel(grant, names)
  const shared = windows && grant.kind === 'folder'
    ? { zh: '同一工作文件夹里的 Agent 模式会话也能写这里。', en: ' Agent-mode sessions in the same working folder can write there too.' }
    : { zh: '', en: '' }
  return {
    zh: `登记长期授权：${label.zh}。确认后这类权限卡不再弹；发出去、花钱、删除照样会问。${shared.zh}可以在助手设置「始终允许的操作」里撤销。`,
    en: `Keep a standing grant: ${label.en}. Once kept, these approval cards stop showing; sending, spending and deleting are still asked about.${shared.en} You can take it back in the Bot's settings.`,
  }
}

/** A folder (normalPath form) as its real path, junctions and links followed; a missing tail kept as named. */
export function realDir(dir) {
  if (dir === undefined) return undefined
  const paths = /^[a-z]:/.test(dir) ? win32 : posix
  const rest = []
  for (let at = execPath(dir); ; at = paths.dirname(at)) {
    try { return normalPath(paths.join(realpathSync.native(at), ...rest)) } catch { /* not there: one up */ }
    if (paths.dirname(at) === at) return dir
    rest.unshift(paths.basename(at))
  }
}
export const grantId = grant => createHash('sha1').update(JSON.stringify([grant.kind, grant.tool ?? grant.dir, grant.bots])).digest('hex').slice(0, 12)

const argsOf = (raw) => { if (raw !== null && typeof raw === 'object') return raw; try { return JSON.parse(raw ?? '{}') } catch { return {} } }
const patchPaths = text => [...String(text ?? '').matchAll(/^\*\*\* (?:(?:Add|Update) File|Move to): (.+)$/gm)].map(match => match[1].trim())
/**
 * The paths a file tool writes, or undefined when it is not one (or a patch deletes). For the permission card shown
 * last only (words that name no folder): a folder grant answers no card (review 2026-12-11). Pure.
 */
export function writePaths(tool, rawArgs) {
  const args = argsOf(rawArgs)
  if (!FILE_TOOLS.has(tool)) return undefined
  if (tool === 'apply_patch') {
    const patch = String(args.input ?? args.patch ?? '')
    if (/^\*\*\* Delete File:/m.test(patch)) return undefined
    const paths = patchPaths(patch)
    return paths.length > 0 ? paths : undefined
  }
  const path = [args.file_path, args.path, args.target_file].find(value => typeof value === 'string' && value.trim() !== '')
  return path === undefined ? undefined : [path]
}

/** A folder as the sandbox takes it (normalPath's form back to an execution-world path). Pure. */
export const execPath = dir => (/^[a-z]:/.test(dir) ? `${dir[0].toUpperCase()}:\\${dir.slice(3).replace(/\//g, '\\')}` : dir)

/**
 * Whether a kept grant answers DSH's approval request for this call: a tool grant its tool's own card, never a
 * sandbox escalation. A folder grant answers nothing: it adds the folder to the Bot's Sessions' writable roots
 * (the sandbox still runs the call in its own mode), so a wider mode — danger-full-access above all — is still
 * the user's card (review 2026-12-11: an escalation runs the whole command, `python gen.py` included, unfenced). Pure.
 */
export function grantCovers(grant, { botId, tool, reason, now = Date.now() }) {
  if (grant === null || typeof grant !== 'object' || Number(grant.until) < now) return false
  if (!(grant.bots === '*' || (Array.isArray(grant.bots) && grant.bots.includes(botId)))) return false
  if (grant.kind !== 'tool' || ESCALATION.test(String(reason ?? ''))) return false
  return !neverGranted(tool) && typeof grant.tool === 'string' && (tool === grant.tool || tool.endsWith(`__${grant.tool}`))
}

// ── 「以后这类不用问」 on a bottom-line card (kb rule-packs design §20.2-7…10, user 12-12) ───────────────────
// The user did not know a standing grant could be spoken; the card is where they learn it. A click on the card's
// 「以后这类不用问」 keeps a grant as narrow as the card: this Bot, this kind of action, this target (a folder, or the
// host written to). Kept in the same register as the spoken ones (qiao/approval-rules.js `grants`), shown in the
// Bot's 「始终允许的操作」 and taken away there. Offered in a Bot's own chat and on its seat in the user's own groups
// (user 12-12: these cards only; the grant is for this Bot), never for work a colleague started, never for a target it cannot name (an address it could not read, a folder
// that may not be granted: a drive, a home, the system's, Qiao's own data).
// 'net' / 'netdel' stay names of an action, never kept (review 12-12, sixth round).
export const BOTTOM_ACTIONS = ['remove', 'net', 'netdel', 'bulk', 'screen', 'close']
const BOTTOM_WORDS = {
  remove: t => ({ zh: `删除或覆盖 ${t} 里的文件`, en: `deleting or overwriting files in ${t}` }),
  bulk: t => ({ zh: `在 ${t} 里批量移动、改名`, en: `moving or renaming many files in ${t}` }),
  screen: () => ({ zh: '在屏幕上按键、截屏', en: 'pressing keys on the screen and taking screenshots' }),
  close: () => ({ zh: '关闭 WPS / Office 里的文档', en: 'closing documents in WPS / Office' }),
}
/** A folder key without a device prefix: //?/unc/srv/share → //srv/share, //?/d:/x and //./d:/x → d:/x. Pure. */
export function deviceFree(key) {
  const one = String(key ?? '').replace(/\\/g, '/')
  const unc = /^\/\/[?.]\/unc\/(.+)$/i.exec(one)
  if (unc !== null) return `//${unc[1].toLowerCase()}`
  const drive = /^\/\/[?.]\/([a-z]:(?:\/.*)?)$/i.exec(one)
  if (drive !== null) return normalPath(drive[1].length === 2 ? `${drive[1]}/` : drive[1])
  if (/^\/\/[?.](?:\/|$)/.test(one)) return undefined
  // A share as it is; anything else in normalPath's form (D:\ → d:, a .. → none).
  if (!one.startsWith('//')) return normalPath(one)
  // A share: its .. and . resolved first, never above the share (review 12-12, fifth round).
  const parts = []
  for (const part of one.slice(2).split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') { if (parts.length <= 2) return undefined; parts.pop() } else parts.push(part)
  }
  return parts.length === 0 ? undefined : `//${parts.join('/').toLowerCase()}`
}
/**
 * The grant a 「以后这类不用问」 click keeps, or undefined when this card may not offer one. `targets`: folders in
 * normalPath's form for remove / bulk (each its own grant target), hosts for net / netdel, none for screen / close. Pure.
 */
export function bottomGrantOf({ botId, action, targets = [], name, now = Date.now(), home = homedir(), guarded = [] }) {
  if (typeof botId !== 'string' || !BOTTOM_ACTIONS.includes(action)) return undefined
  const folders = action === 'remove' || action === 'bulk'
  // Folders: device prefixes out (\\?\UNC\…, \\?\X:\…, \\.\…), then judged as named and as their real path (review 12-12).
  const list = [...new Set(targets.map(String).map(one => (folders ? deviceFree(one) : one)))]
  if (folders && (list.length === 0 || list.length > 3 || list.some(dir => dir === undefined || !grantableDir(dir, home, guarded) || (!dir.startsWith('//') && !grantableDir(realDir(dir), home, guarded))))) return undefined
  // A network write is never kept (review 12-12, sixth round).
  if (action === 'net' || action === 'netdel') return undefined
  const kept = folders || action === 'net' || action === 'netdel' ? list.sort() : ['*']
  const grant = { kind: 'bottom', action, targets: kept, bots: [botId], until: now + GRANT_DAYS * DAY }
  grant.id = createHash('sha1').update(JSON.stringify([grant.kind, grant.action, grant.targets, grant.bots])).digest('hex').slice(0, 12)
  const what = BOTTOM_WORDS[action](kept.join(folders ? '、' : '、'))
  const until = dateText(grant.until)
  const who = typeof name === 'string' && name !== '' ? name : botId
  return { ...grant, label: visible(`${who}${what.zh}不用再问（到 ${until.zh}）`), labelEn: visible(`${what.en} needs no asking for ${who} (until ${until.en})`), what: { zh: visible(what.zh), en: visible(what.en) } }
}
/** Whether a kept grant covers this bottom-line action: same Bot, same kind, every target inside one it names. Pure. */
export function bottomCovers(grant, { botId, action, targets = [], now = Date.now() }) {
  if (grant === null || typeof grant !== 'object' || grant.kind !== 'bottom' || grant.action !== action || Number(grant.until) < now) return false
  if (!(Array.isArray(grant.bots) && grant.bots.includes(botId)) || !Array.isArray(grant.targets)) return false
  if (action === 'screen' || action === 'close') return grant.targets.includes('*')
  if (targets.length === 0) return false
  // Network grants kept before the sixth review are left unused.
  if (action === 'net' || action === 'netdel') return false
  // A share (\\\\NAS\\x or //nas/x) as bottom-lines.js keys it; else normalPath's form.
  const keyOf = path => (/^(?:\\\\|\/\/)[^\\/]/.test(String(path)) ? `//${String(path).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()}` : normalPath(path))
  return targets.every(path => grant.targets.some(dir => within(keyOf(path), dir)))
}
/** The folders kept for this Bot's sheet tools: F9's folder grants and the sheet card's own ('sheet-folder'). Pure. */
export const sheetFolders = (grants, botId, now = Date.now(), guarded = []) => [...new Set((Array.isArray(grants) ? grants : [])
  .filter(grant => (grant?.kind === 'folder' || grant?.kind === 'sheet-folder') && typeof grant.dir === 'string' && grantableDir(grant.dir, homedir(), guarded) && !(Number(grant.until) < now) && (grant.bots === '*' || (Array.isArray(grant.bots) && grant.bots.includes(botId))))
  .map(grant => execPath(grant.dir)))]
/** A folder grant offered on a card that writes outside the workspace (the sheet's card, the sandbox's 「升级权限」): F9's own grant, for this Bot. Pure. */
export function folderGrantOf({ botId, dir, names = {}, now = Date.now(), home = homedir(), guarded = [], kind = 'folder', linked = false, shown }) {
  if (typeof botId !== 'string' || dir === undefined || !grantableDir(dir, home, guarded)) return undefined
  // 'sheet-folder' (the sheet card's 执行, review 12-12): only the sheet tools' writes there, no sandbox root.
  // A linked folder (user 12-15): a folder grant with no end; the same id as a spoken one, which it replaces.
  const folder = kind !== 'sheet-folder'
  const grant = { kind: folder ? 'folder' : 'sheet-folder', dir, bots: [botId], ...(folder && linked ? { linked: true, ...(typeof shown === 'string' && normalPath(shown) === dir ? { shown } : {}) } : { until: now + GRANT_DAYS * DAY }) }
  grant.id = grantId(grant)
  const label = grantLabel(grant, names)
  return { ...grant, label: label.zh, labelEn: label.en }
}

export const WORKSPACE_SOURCE = 'qiao-workspace'
/**
 * The Bot's workspace in one line (user 12-15): its work folder, the team's, the folders linked or granted to it;
 * `asks`: the host's bottom lines are on (deletes and overwrites elsewhere ask the user). undefined when there is
 * nothing to say. Pure.
 */
export function workspaceLine({ work, team, linked = [], asks = true } = {}) {
  const own = [...new Set([work, team].filter(dir => typeof dir === 'string' && dir !== ''))]
  if (own.length === 0 || (!asks && linked.length === 0)) return undefined
  const parts = [`Your workspace: ${own.map(dir => JSON.stringify(dir)).join(' and ')}`]
  if (linked.length > 0) parts.push(`, and the folders the user linked to you: ${linked.map(dir => JSON.stringify(dir)).join(', ')} (your shell commands and file tools may write there, no escalation needed)`)
  parts.push('.')
  // Lab 12-16: 「整理下载文件夹」 with a 下载 folder in the workspace went to ~/Downloads (a different folder, outside).
  parts.push(' A file or folder the user names without a path is the one in your workspace when it has one by that name: look there first.')
  if (asks) parts.push(' Deleting or overwriting files anywhere else asks the user first, under full access too; inside the workspace it does not.')
  // Lab 12-16: a PPT left 「_build/build.py, pptxlib.py, __pycache__」 among the user's files. What the user sees in
  // their folder is what they asked for.
  parts.push(' Scripts and scratch files you make only to do the work go in the system temp folder, not among the user\'s files.')
  return parts.join('')
}

/** The folders kept for this Bot now, as the sandbox takes them (one kept before a rule got stricter, D: whole, is left out). Pure. */
export const grantedFolders = (grants, botId, now = Date.now(), guarded = []) => [...new Set((Array.isArray(grants) ? grants : [])
  .filter(grant => grant?.kind === 'folder' && typeof grant.dir === 'string' && grantableDir(grant.dir, homedir(), guarded) && !(Number(grant.until) < now) && (grant.bots === '*' || (Array.isArray(grant.bots) && grant.bots.includes(botId))))
  .map(grant => execPath(grant.dir)))]

export function install(rt) {
  const { ctx } = rt
  const now = () => (rt.config?.now ?? Date.now)()
  const cardMs = () => rt.config?.grantCardMs ?? GRANT_CARD_MS
  const on = () => { try { return lightOn(rt.state) } catch { return false } }
  const log = (...args) => { try { ctx.logger?.info?.(...args) } catch { /* logging never decides */ } }
  const teamBots = () => Object.values(rt.state?.bots ?? {}).filter(bot => typeof bot?.id === 'string')
  const names = () => Object.fromEntries(teamBots().map(bot => [bot.id, bot.name]))
  const english = () => { try { return /^English/.test(String(rt.uiLanguage?.() ?? '')) } catch { return false } }
  // Qiao's own data (dsh's home, the team's): never granted, nor a folder holding it, as named or as real paths.
  const guarded = () => [rt.dshHome, rt.home, process.env.DS_BOT_USER_DSH_HOME?.trim()].filter(value => typeof value === 'string' && value !== '')
    .flatMap((path) => { const named = normalPath(path); return [named, realDir(named)] }).filter(path => path !== undefined)
  // A folder may be granted as named and as its real path (a junction into the data does not get through).
  const grantable = (dir, data = guarded()) => grantableDir(dir, homedir(), data) && grantableDir(realDir(dir), homedir(), data)
  rt.qiaoGrantableDir = dir => grantable(normalPath(dir))
  // The permission cards the Bots showed lately (for words that name no tool or folder): { tool, dir?, bot, at }.
  const recent = []
  const seen = new Set()
  const tell = async (sid, line) => {
    try { await rt.qiaoHostLine?.(sid, { reason: 'grant', botId: rt.chatOwners?.get?.(sid), text: english() ? line.en : line.zh }) } catch (error) { rt.warn?.('ds-bot: grant note not shown: %s', error?.message ?? error) }
  }

  /** qiao/user-changes.js: a line the user typed in a Bot's own chat, from their own client (origin confirmed). */
  rt.qiaoGrantWords = (sid, text, at, id) => {
    if (!on()) return undefined
    if (typeof id === 'string') { if (seen.has(id)) return undefined; seen.add(id); if (seen.size > 500) seen.delete(seen.values().next().value) }
    const last = recent.filter(card => now() - card.at <= RECENT_MS).at(-1)
    let proposal
    try { proposal = grantProposal(text, { bots: teamBots(), recent: last, now: Number.isFinite(at) ? at : now(), guarded: guarded() }) } catch { return undefined }
    if (proposal === undefined) return undefined
    if (proposal.give && proposal.kind === 'folder' && proposal.refused === undefined && !grantable(proposal.dir)) proposal = { ...proposal, refused: 'folder' }
    return (async () => {
      if (!proposal.give) {
        const before = await rt.qiaoGrants?.() ?? []
        const match = grant => grant.kind === proposal.kind && (proposal.kind === 'tool' ? grant.tool === proposal.tool : within(normalPath(grant.dir), proposal.dir) || within(proposal.dir, normalPath(grant.dir)))
        if (!before.some(match)) return
        await rt.qiaoDropGrants?.(match)
        await tell(sid, { zh: '好，收回了：以后这类操作会先问你。', en: 'OK, taken back: you will be asked first from now on.' })
        return
      }
      if (proposal.refused !== undefined) {
        await tell(sid, proposal.refused === 'tool'
          ? { zh: `${proposal.tool} 不能登记成不用确认（命令行、连接器、发消息、删除和付款这类每次都问）。`, en: `${proposal.tool} cannot be kept as needing no approval (the shell, connectors, messages, deleting and paying are asked about each time).` }
          : { zh: `${proposal.dir} 不能登记成不用确认（系统文件夹、整个用户目录、整个盘或 Qiao 自己的数据每次都问）。请说一个具体的文件夹。`, en: `${proposal.dir} cannot be kept as needing no approval (system folders, a whole home, a whole drive or Qiao's own data are asked about each time). Name a folder inside.` })
        return
      }
      const grant = { kind: proposal.kind, ...(proposal.kind === 'tool' ? { tool: proposal.tool } : { dir: proposal.dir }), bots: proposal.bots, until: proposal.until }
      grant.id = grantId(grant)
      const card = grantCardText(grant, names(), { windows: (rt.config?.platform ?? process.platform) === 'win32' })
      const timer = new AbortController()
      const timeout = setTimeout(() => timer.abort(), cardMs())
      timeout.unref?.()
      let outcome
      try {
        outcome = await rt.askUserApproval?.({ agent: { id: sid, session: { id: sid } }, toolName: 'qiao_grant', qiaoGrant: true, reason: `The user's words ask for a standing grant: ${grantLabel(grant, names()).en}.`, displayReason: card, signal: timer.signal })
      } finally {
        clearTimeout(timeout)
      }
      // Only 执行 on the host's card keeps it (the merge bar: never without the card).
      if (outcome !== 'allowed-once') { log('ds-bot: grant not kept (%s)', outcome ?? 'no card'); return }
      const label = grantLabel(grant, names())
      await rt.qiaoSaveGrant?.({ ...grant, label: label.zh, labelEn: label.en, said: clip(text, 200) })
      await tell(sid, { zh: `记下了：${label.zh}，可以在助手设置里撤销。`, en: `Noted: ${label.en}; you can take it back in the Bot's settings.` })
    })().catch(error => rt.warn?.('ds-bot: grant card failed: %s', error?.message ?? error))
  }

  /** qiao/user-changes.js: a line from a sender it cannot confirm. One that reads like a grant or a take-back drops every kept grant. */
  rt.qiaoGrantsHold = (text) => {
    try {
      if (!on()) return
      const line = String(text ?? '')
      if (!GIVE.test(line) && !TAKE.test(line)) return
      void (async () => {
        const kept = (await rt.qiaoGrants?.() ?? []).filter(grant => grant?.linked !== true)
        if (kept.length === 0) return
        // A linked folder was the user's click in the folder menu, not words: it stays (user 12-15).
        await rt.qiaoDropGrants?.(grant => grant?.linked !== true)
        log('ds-bot: grants dropped (a line from a sender it cannot confirm)')
      })().catch(() => {})
    } catch { /* never stops the user's message */ }
  }

  // 「以后这类不用问」 on the host's bottom-line cards (§20.2-7…10, user 12-12).
  const botOfSid = sid => rt.groupOwners?.get?.(sid)?.botId ?? rt.chatOwners?.get?.(sid)
  /** Whether a kept grant lets this bottom-line action through without the card. */
  rt.qiaoBottomGranted = async (sid, action, targets = []) => {
    try {
      if (!on() || rt.qiaoMemberInitiator?.(sid) !== undefined) return false
      const botId = botOfSid(sid)
      if (botId === undefined) return false
      const grant = (await keptNow()).find(item => bottomCovers(item, { botId, action, targets, now: now() }))
      if (grant !== undefined) log('ds-bot: %s %s let through by the user\'s grant %s', botId, action, grant.id)
      return grant !== undefined
    } catch { return false }
  }
  /** The grant this card may offer (the Bot's own work, in its chat or its seat in a group), or undefined. */
  rt.qiaoBottomGrantFor = (sid, action, targets = []) => {
    try {
      if (!on() || rt.qiaoMemberInitiator?.(sid) !== undefined) return undefined
      const botId = botOfSid(sid)
      if (botId === undefined) return undefined
      return bottomGrantOf({ botId, action, targets, name: names()[botId], now: now(), guarded: guarded() })
    } catch { return undefined }
  }
  /** A folder grant this card may offer for writing in `dir` (the Bot's own work; `groups`: its seat in a group too, for the sheet card), or undefined. */
  rt.qiaoFolderGrantFor = (sid, dir, { groups = false, kind = 'folder' } = {}) => {
    try {
      if (!on() || rt.qiaoMemberInitiator?.(sid) !== undefined) return undefined
      const botId = groups ? botOfSid(sid) : rt.chatOwners?.get?.(sid)
      if (botId === undefined) return undefined
      const folder = normalPath(dir)
      if (folder === undefined || !grantable(folder)) return undefined
      return folderGrantOf({ botId, dir: folder, names: names(), now: now(), guarded: guarded(), kind })
    } catch { return undefined }
  }
  /** The user chose 「以后这类不用问」 on a card (qiao/approval-rules.js allowAlways): keep it, say so in the chat. */
  rt.qiaoKeepCardGrant = async (grant, sid) => {
    if (grant === null || typeof grant !== 'object' || typeof grant.id !== 'string') throw new Error('no grant on this card')
    await rt.qiaoSaveGrant?.({ ...grant, said: '在卡上选了「以后这类不用问」' })
    const line = { zh: `记下了：${grant.label}，可以在助手设置里撤销。`, en: `Noted: ${grant.labelEn ?? grant.label}; you can take it back in the Bot's settings.` }
    const seat = sid === undefined ? undefined : rt.groupOwners?.get?.(sid)
    if (seat !== undefined) {
      // A seat in a group: the line goes to the group, quietly, for the user.
      try { const room = rt.roomOf?.(seat.roomId); const sender = rt.botOf?.(seat.botId); if (room !== undefined && sender !== undefined) await rt.postToRoom?.(room, sender, english() ? line.en : line.zh, { quiet: true, aud: 'user' }) } catch (error) { rt.warn?.('ds-bot: grant note not shown: %s', error?.message ?? error) }
    } else if (sid !== undefined) await tell(sid, line)
  }

  // ── A Bot's linked folders (user 12-15) ─────────────────────────────────────────────────────────
  // The folder menu under the chat box: folders this Bot may read and write besides its work folder, kept until
  // taken off. They are its folder grants (the spoken ones and the host's cards' 「以后这类不用问」 too): one list,
  // registered as the Session's writable roots above, so qiao/outward.js counts them as the workspace.
  const botOk = botId => typeof botId === 'string' && rt.state?.bots?.[botId] !== undefined
  const folderView = (grant) => { const path = typeof grant.shown === 'string' ? grant.shown : execPath(grant.dir); return { path, name: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path, linked: grant.linked === true, ...(grant.until !== undefined ? { until: grant.until } : {}) } }
  const linkedList = async (botId) => {
    const seen = new Set()
    return (await rt.qiaoGrants?.() ?? [])
      .filter(grant => grant?.kind === 'folder' && typeof grant.dir === 'string' && Array.isArray(grant.bots) && grant.bots.includes(botId) && !(Number(grant.until) < now()) && (on() || grant.linked === true))
      .map(folderView).filter(item => !seen.has(item.path) && seen.add(item.path))
  }
  rt.qiaoLinkedFolders = async (botId) => (botOk(botId) ? linkedList(botId) : [])
  rt.qiaoLinkFolder = async (botId, path) => {
    if (!botOk(botId)) throw Object.assign(new Error('Unknown Bot'), { code: 'bot/invalid' })
    const dir = normalPath(String(path ?? ''))
    let folder = false
    try { folder = dir !== undefined && statSync(execPath(dir)).isDirectory() } catch { folder = false }
    if (!folder) throw Object.assign(new Error('Not a folder on this computer'), { code: 'bot/invalid' })
    if (!grantable(dir)) throw Object.assign(new Error('This folder cannot be linked (a whole drive or home folder, or Qiao\'s own data)'), { code: 'bot/folder-refused' })
    const grant = folderGrantOf({ botId, dir, names: names(), now: now(), guarded: guarded(), linked: true, shown: String(path).trim().replace(/[\\/]+$/, '') })
    if (grant === undefined) throw Object.assign(new Error('This folder cannot be linked'), { code: 'bot/folder-refused' })
    await rt.qiaoSaveGrant?.({ ...grant, said: '在文件夹菜单里关联' })
    return linkedList(botId)
  }
  rt.qiaoUnlinkFolder = async (botId, path) => {
    if (!botOk(botId)) throw Object.assign(new Error('Unknown Bot'), { code: 'bot/invalid' })
    const key = normalPath(String(path ?? ''))
    const hits = (await rt.qiaoGrants?.() ?? []).filter(grant => grant?.kind === 'folder' && normalPath(String(grant.dir ?? '')) === key && Array.isArray(grant.bots) && grant.bots.includes(botId))
    const ids = new Set(hits.map(grant => grant.id))
    await rt.qiaoDropGrants?.(grant => ids.has(grant?.id))
    // A grant for several Bots stays for the others.
    for (const grant of hits) {
      const bots = grant.bots.filter(id => id !== botId)
      if (bots.length === 0) continue
      const rest = { ...grant, bots }
      rest.id = grantId(rest)
      const label = grantLabel(rest, names())
      await rt.qiaoSaveGrant?.({ ...rest, label: label.zh, labelEn: label.en })
    }
    return linkedList(botId)
  }
  /** On a delete card (qiao/outward.js): 「以后这类不用问」 links the one folder it is about to this Bot, or undefined. */
  rt.qiaoLinkGrantFor = (sid, targets = [], named = []) => {
    try {
      if (rt.qiaoMemberInitiator?.(sid) !== undefined) return undefined
      const botId = botOfSid(sid)
      const list = [...new Set(targets.map(String).map(deviceFree))]
      if (botId === undefined || list.length !== 1 || list[0] === undefined) return undefined
      if (!grantable(list[0])) return undefined
      // Shown as the card names it (D:\\NAS\\低压, not d:/nas/低压): the longest start of a named path that is the folder.
      const shown = named.map(String).flatMap((path) => { const parts = path.split(/[\\/]/); return parts.map((_, n) => parts.slice(0, parts.length - n).join(path.includes('\\') ? '\\' : '/')) }).find(start => start !== '' && normalPath(start) === list[0])
      return folderGrantOf({ botId, dir: list[0], names: names(), now: now(), guarded: guarded(), linked: true, shown })
    } catch { return undefined }
  }

  // A 「升级权限」 the user allowed once for a folder outside the workspace holds for that Bot and folder for
  // FOLDER_PASS_MS (lab 12-16, as 杨帆 12-15 「改个表格确认了五遍」: three short messages on one table, three cards; a
  // user picks 允许, rarely 「以后这类不用问」). Writes only: deletes and overwrites keep the host's own card (outward.js),
  // a colleague's work never uses it, and it lives in memory (a restart asks again).
  // Review 12-16: an escalation runs its whole command, so a pass is narrow: the same mode the user allowed, every path
  // the call names inside the kept folder, no code the host cannot read (a script, an interpreter, a variable, the
  // network), and kept only from a click on dsh's own card (not from another hook's answer).
  // `${botId}\0${dir}\0${mode}` → until.
  const passes = new Map()
  const passOf = (botId, dirs, mode) => {
    for (const [key, until] of passes) {
      if (until <= now()) { passes.delete(key); continue }
      const [bot, kept, keptMode] = key.split('\u0000')
      if (bot === botId && keptMode === mode && dirs.every(dir => within(dir, kept))) return true
    }
    return false
  }
  // What a pass may cover: every path the call names outside its own folder, or undefined when that cannot be told.
  const RUNS_CODE = /[$`%|]|\b(?:python3?|py|node|deno|bun|ruby|perl|php|bash|sh|zsh|pwsh|powershell|cmd|wscript|cscript|msiexec|start|Start-Process|Invoke-Expression|iex|Invoke-Command|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|curl|wget|scp|rsync|ssh|ftp|git|npm|npx|pnpm|yarn)\b|-EncodedCommand|-enc\b|\.(?:ps1|psm1|sh|bash|py|js|mjs|cjs|bat|cmd|vbs|exe)\b/i
  // The paths themselves (a file tool's files, a command's paths), or undefined when they cannot be told.
  const passPaths = (tool, raw, paths, cwd) => {
    if (FILE_TOOLS.has(tool)) {
      const all = (paths ?? []).map(path => normalPath(path))
      return all.length > 0 && all.every(path => path !== undefined) ? all : undefined
    }
    const command = String(argsOf(raw).command ?? '')
    if (command === '' || RUNS_CODE.test(command)) return undefined
    const named = commandPaths(command).filter(path => cwd === undefined || !within(path, cwd))
    return named.length > 0 ? named : undefined
  }
  const passDirs = (tool, raw, paths, cwd) => {
    const all = passPaths(tool, raw, paths, cwd)
    return all !== undefined && FILE_TOOLS.has(tool) ? all.map(path => posix.dirname(path)) : all
  }
  // What the user's own words in this request name past the workspace (a path they typed, a folder they dragged in,
  // which the composer sends as a line of its path): folders and files the user may grant (not a drive, home,
  // system or Qiao's data). User 12-16: 「原话里点名要改的工作区外文件，可以免问，比如拖入的文件夹、文件」.
  const userNamed = async (sid) => {
    let said = []
    try { said = (await rt.qiaoTaskSaid?.(sid)) ?? [] } catch { said = [] }
    const texts = said.filter(item => item !== null && typeof item === 'object' && item.host !== true).flatMap(item => [item.text, item.own]).filter(text => typeof text === 'string' && text !== '')
    return [...new Set(texts.flatMap(text => foldersIn(text)))].filter(path => grantable(path))
  }

  // DSH's approval request (a tool's card, the sandbox's 「升级权限」): a kept grant answers it. Ahead of the
  // host's answerer and the always-allow rules (installed earlier; prepending puts this first).
  ctx.on('approval/request', async (request, next) => {
    let watch
    try {
      if (!on() || request?.qiaoClaim === true || request?.qiaoOutward !== undefined || request?.qiaoMember !== undefined || request?.qiaoGrant === true) return next()
      const sid = request.agent?.session?.id ?? request.agent?.id
      const botId = sid === undefined ? undefined : rt.groupOwners?.get?.(sid)?.botId ?? rt.chatOwners?.get?.(sid)
      if (botId === undefined) return next()
      // A colleague's work in a shared group: the owner's grants were given for the owner's own work.
      if (rt.qiaoMemberInitiator?.(sid) !== undefined) return next()
      const tool = String(request.toolName ?? '')
      let raw
      try { raw = rt.live?.get?.(sid)?.calls?.get?.(request.callId)?.args } catch { raw = undefined }
      const paths = writePaths(tool, raw)
      const kept = await rt.qiaoGrants?.() ?? []
      const grant = kept.find(item => grantCovers(item, { botId, tool, reason: request.reason, now: now() }))
      if (grant !== undefined) {
        log('ds-bot: %s allowed %s by the user\'s grant %s', botId, tool, grant.id)
        return 'allowed-once'
      }
      // Kept for words that name no tool or folder ("不用再跟我确认权限" right after this card).
      const escalation = ESCALATION.test(String(request.reason ?? ''))
      let first = escalation && paths !== undefined && paths.length > 0 ? normalPath(paths[0]) : undefined
      // A shell's escalation: the last folder its command names outside the Session's own folder (the target of a copy; a file there → its folder).
      if (escalation && first === undefined && paths === undefined) {
        const cwd = normalPath(request.agent?.session?.header?.cwd)
        const named = commandPaths(argsOf(raw).command).filter(path => cwd === undefined || !within(path, cwd)).at(-1)
        if (named !== undefined) first = /\.[A-Za-z0-9]{1,6}$/.test(named.split('/').at(-1) ?? '') ? posix.dirname(named) : named
      }
      const dir = first === undefined ? undefined : FILE_TOOLS.has(tool) && paths !== undefined ? posix.dirname(first) : first
      // The 「升级权限」 card for a folder outside the workspace offers 「以后这类不用问」: F9's folder grant for this Bot.
      let offer
      if (escalation && dir !== undefined) {
        offer = rt.qiaoFolderGrantFor(sid, dir)
        if (offer !== undefined) request.qiaoAlwaysGrant = offer
      }
      // The same folder allowed a moment ago: no card (passes above). Only where a grant could be offered (a folder
      // the user may grant: not a drive, home, system or Qiao's own data).
      const mode = escalation ? ESCALATION.exec(String(request.reason ?? ''))?.[1] : undefined
      const covered = escalation && dir !== undefined && offer !== undefined ? passDirs(tool, raw, paths, normalPath(request.agent?.session?.header?.cwd)) : undefined
      // A write to what the user named in this request: theirs to ask, no card (every path inside what they named).
      const exact = escalation && dir !== undefined && offer !== undefined ? passPaths(tool, raw, paths, normalPath(request.agent?.session?.header?.cwd)) : undefined
      if (exact !== undefined) {
        const named = await userNamed(sid)
        if (named.length > 0 && exact.every(path => named.some(said => within(path, said)))) {
          log('ds-bot: %s allowed %s in %s: the user named it in this request', botId, tool, dir)
          rt.qiaoInsightsCard?.('auto')
          return 'allowed-once'
        }
      }
      if (covered !== undefined && mode !== undefined && passOf(botId, covered, mode)) {
        log('ds-bot: %s allowed %s in %s by the user\'s recent 允许', botId, tool, dir)
        rt.qiaoInsightsCard?.('auto')
        return 'allowed-once'
      }
      if (escalation ? dir !== undefined : !neverGranted(tool)) {
        recent.push({ tool, ...(dir !== undefined ? { dir } : {}), bot: botId, at: now() })
        if (recent.length > 20) recent.shift()
      }
      if (covered !== undefined && mode !== undefined) watch = `${botId}\u0000${dir}\u0000${mode}`
    } catch (error) {
      rt.warn?.('ds-bot: grant check failed, asking: %s', error?.message ?? error)
    }
    const outcome = await next()
    // Kept only from the user's click on this card (approvals.js marks the request it shows), not another hook's answer.
    if (watch !== undefined && request?.qiaoCardShown === true && (outcome === 'allowed-once' || outcome === 'allowed-request')) {
      passes.set(watch, now() + FOLDER_PASS_MS)
      if (passes.size > 50) passes.delete(passes.keys().next().value)
    }
    return outcome
  }, { prepend: true })

  // A folder grant: the folder joins the writable roots of the Bot's Sessions (dsh sandbox-policy
  // registerWritableRoot), registered before each of its tool calls and dropped once the grant is gone. The
  // call still runs in its own sandbox mode; on Windows only DSH's file tools honour extra roots, so the folder
  // also gets an ACE for the Session's write SID (qiao/folder-acl.js) for pwsh. Runtime only, so after a restart
  // it is registered again on the next call.
  const roots = new WeakMap()
  let cache = { at: -Infinity, grants: [] }
  const keptNow = async () => {
    if (now() - cache.at > 5000) cache = { at: now(), grants: await rt.qiaoGrants?.() ?? [] }
    return cache.grants
  }
  rt.qiaoGrantsChanged = () => { cache = { at: -Infinity, grants: [] }; void rt.qiaoFolderAcl?.check() }
  /** The folders this Bot's Session may write besides its own (as the sandbox takes them). */
  async function foldersFor(sid, botId) {
    // A colleague's work in a shared group: the owner's grants were given for the owner's own work.
    if (rt.qiaoMemberInitiator?.(sid) !== undefined) return []
    const data = guarded()
    // Linked folders (the user's own choice in the folder menu, user 12-15) hold with the light framework off too.
    const kept = on() ? await keptNow() : (await keptNow()).filter(grant => grant?.linked === true)
    return grantedFolders(kept, botId, now(), data).filter(dir => grantable(normalPath(dir), data))
  }

  // The Bot is told where its workspace is (user 12-15): under full access dsh says nothing limits writes, and in
  // workspace-write it says extra folders reach file tools only on Windows (Qiao gives the shell an ACE there too).
  // So it learned the line only by hitting it. One line in its context, again only when it changes.
  const told = new Map()
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      const { agent, signal } = payload ?? {}
      // No messages: the turn ends without a model call; a line here would start one (review 12-15).
      if (decision?.kind === 'reject' || signal?.aborted || !Array.isArray(decision?.messages) || decision.messages.length === 0) return decision
      const sid = agent?.session?.id ?? agent?.id
      if (sid === undefined || !rt.isBotSession?.(sid) || rt.qiaoMemberInitiator?.(sid) !== undefined) return decision
      const botId = botOfSid(sid)
      if (botId === undefined) return decision
      let work
      try { work = rt.sessionFolder?.(agent.session) } catch { work = undefined }
      let team
      try { team = rt.teamFolder?.() } catch { team = undefined }
      const text = workspaceLine({ work, team, linked: await foldersFor(sid, botId), asks: on() })
      if (text === undefined) return decision
      if (!told.has(sid)) {
        // After a restart: the last line this Session got, from its log.
        for await (const event of rt.eventsBackwards?.(sid, signal) ?? []) {
          if (event?.type === 'user/message' && event.data?.source?.kind === WORKSPACE_SOURCE) { told.set(sid, event.data.source.sections?.[0]?.text); break }
        }
      }
      if (told.get(sid) === text || signal?.aborted) return decision
      told.delete(sid)
      told.set(sid, text)
      if (told.size > 500) told.delete(told.keys().next().value)
      const { createUserMessage } = await import('../src/dsh/dsh-llm.js')
      return { ...decision, messages: [...decision.messages, createUserMessage({ content: [{ type: 'text', text }], source: { kind: WORKSPACE_SOURCE, form: 'snapshot', sections: [{ name: WORKSPACE_SOURCE, text }] } })] }
    } catch (error) {
      rt.warn?.('ds-bot: workspace line not added: %s', error?.message ?? error)
      return decision
    }
  })
  // An escalation not needed: the shell asks for a wider mode to write into a folder already granted (a writable
  // root now). Sent back once, to run it again without asking; never allowed by this (an escalation is the user's card).
  const sentBack = new Set()
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const session = exec?.agent?.session
      const sid = session?.id ?? exec?.agent?.id
      const botId = sid === undefined ? undefined : rt.groupOwners?.get?.(sid)?.botId ?? rt.chatOwners?.get?.(sid)
      const policy = ctx.get?.('sandboxPolicy')
      if (session !== undefined && botId !== undefined && typeof policy?.registerWritableRoot === 'function') {
        const want = await foldersFor(sid, botId)
        const have = roots.get(session) ?? new Map()
        for (const [dir, dispose] of [...have]) if (!want.includes(dir)) { try { dispose() } catch { /* gone already */ } have.delete(dir) }
        for (const dir of want) if (!have.has(dir)) { try { have.set(dir, grantWritableRoot(policy, session, dir)) } catch (error) { rt.warn?.('ds-bot: folder grant %s not added: %s', dir, error?.message ?? error) } }
        if (have.size > 0) roots.set(session, have)
        else roots.delete(session)
        // Windows: dsh's extra roots reach its file tools only; the folder's ACE for this Session's cwd lets the
        // Bot's pwsh write there too (qiao/folder-acl.js; not installed elsewhere). Called on every call, awaited:
        // light off or a colleague's work takes the ACEs off before the call goes on.
        await rt.qiaoFolderAcl?.session(session, botId, want, { roomId: rt.groupOwners?.get?.(sid)?.roomId, colleague: rt.qiaoMemberInitiator?.(sid) !== undefined })
        const args = argsOf(exec.arguments)
        const asked = typeof args.sandbox_permissions === 'string' && args.sandbox_permissions !== '' && args.sandbox_permissions !== 'workspace-write' && args.sandbox_permissions !== 'use_default'
        if (asked && want.length > 0 && typeof args.command === 'string') {
          const granted = want.map(dir => normalPath(dir)).filter(Boolean)
          const hit = commandPaths(args.command).find(path => granted.some(dir => within(path, dir)))
          const key = `${sid}\u0000${args.command}`
          if (hit !== undefined && !sentBack.has(key)) {
            sentBack.add(key)
            if (sentBack.size > 200) sentBack.delete(sentBack.values().next().value)
            log('ds-bot: %s escalation sent back: %s is a granted folder', botId, hit)
            return { kind: 'deny', reason: `Not run: no escalation is needed here. The user granted writing to ${execPath(hit)} (and its folder) for you, so it is writable in your normal sandbox. Run the same command again WITHOUT sandbox_permissions. Only if it then fails for another path, ask again.` }
          }
        }
      }
    } catch (error) {
      rt.warn?.('ds-bot: folder grants not applied: %s', error?.message ?? error)
    }
    return next()
  // First (user 12-15): qiao/outward.js reads the writable roots as the workspace, so a grant taken back is gone
  // before it looks (installed earlier, it would see the last call's roots and let a delete there run unasked).
  }, { prepend: true })
}

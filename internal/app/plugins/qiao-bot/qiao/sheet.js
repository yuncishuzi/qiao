// The local sheet tools (kb rule-packs design §19.8, §20): Bots read and change the user's Excel / WPS files on
// this computer through the host, which drives WPS 表格 or Excel over COM as the user.
//
// 远山's tracking sheets are .xls files under D:\PLC that the user keeps open in WPS and wants changed in place
// ("就地改，不要关"). Bots wrote pwsh scripts calling GetActiveObject("Ket.Application"), but a Bot's commands run
// in dsh's sandbox (Low integrity, write-restricted token): on the Windows machine on 12-11, `New-Object -ComObject
// Ket.Application` there fails with E_ACCESSDENIED, and D: folders take no write ACE (qiao/folder-acl.js). And when
// it did work (an unsandboxed session), the scripts changed the wrong row, shifted columns, touched other rows,
// closed the user's unsaved sheet, said a file was open when it was not, and hung WPS. 远山's own rules for changing
// a sheet are guarantees here, not words the model has to remember:
//  - columns by their header's text, rows by a value in a column, never fixed numbers; only the cells named are
//    written, and the row is read back after the write;
//  - a value that matches more than one row (or none) writes nothing: the candidates come back;
//  - clearing a row's fill clears and checks it cell by cell (no fill = ColorIndex -4142); a fill is RRGGBB;
//  - a new row takes the format of the row above it;
//  - text is written as text (a leading "'"), exactly, and read back exactly; numbers are passed as JSON numbers;
//  - a file open in the user's WPS / Excel is changed and saved there, never closed; otherwise a hidden instance of
//    the host's own opens, saves and closes it, and only that instance is ever ended;
//  - no macro of a workbook runs: before opening one, the app's AutomationSecurity is set to force-disable (and the
//    events of an instance of its own are off), put back afterwards; an app that will not take it opens nothing.
//    sheet_show opens a file the same way, then shows it and leaves it to the user (never ended by the host);
//  - a call that hangs (WPS stuck) ends after SHEET_TIMEOUT_MS: only the PowerShell the host started and the
//    instance it started are ended, never the user's WPS.
//
// The tools (sheet_read, sheet_write, sheet_add_row, sheet_show) are offered only on Windows, to Bot Sessions, with
// the light framework on. The work is done by qiao/sheet.ps1 under powershell.exe, started by the host (the user's
// own token, not the sandbox); its input is one JSON object on stdin, so nothing the model wrote ever reaches a
// command line or a script.
//
// Who may change what (the merge bar: a Bot never writes outside where it may without the user's card):
//  - reading: any file the Bot could read, except Qiao's own data (dsh's home and the team's);
//  - writing: a file inside the Bot's working folder, the team folder or one of its groups' folders, or inside a
//    folder the user granted it (qiao/grants.js, F9) goes ahead; anything else waits on the host's card, which shows
//    the file, the row and each cell's before → after (执行 / 先不). Saying "D:\PLC 以后直接改" in the Bot's chat
//    keeps a folder grant (F9's own card), and then the card stops for that folder;
//  - work a colleague started in a shared group: every write is a card for the owner, grants or not
//    (qiao/member-approvals.js leaves these tools to this card);
//  - nothing deletes a row or a sheet, or saves the file somewhere else.
// What the host saw (the row read back after the write, the file opened) is the first line of each result, so the
// own-work check (qiao/self-accept.js, F5) and the said-not-done check (qiao/said-not-done.js, F6) can find it.
import { spawn as nodeSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineTool } from '../src/dsh/dsh-tools.js'
import { output } from '../src/host/tools.js'
import { callerHasFullAccess } from './team-folder.js'
import { execPath as execPathOf, normalPath, sheetFolders, within } from './grants.js'
import { MEMBER_APPROVAL_MS } from './member-approvals.js'
import { lightOn } from './rules.js'

export const SHEET_READ = 'sheet_read'
export const SHEET_WRITE = 'sheet_write'
export const SHEET_ADD_ROW = 'sheet_add_row'
export const SHEET_SHOW = 'sheet_show'
export const SHEET_TOOLS = [SHEET_READ, SHEET_WRITE, SHEET_ADD_ROW, SHEET_SHOW]
export const SHEET_WRITE_TOOLS = new Set([SHEET_WRITE, SHEET_ADD_ROW])
export const SHEET_TIMEOUT_MS = 60_000
export const SHEET_SCRIPT = fileURLToPath(new URL('./sheet.ps1', import.meta.url))
const SHEET_FILE = /\.(xls|xlsx|xlsm|et)$/i
// A cell value is shown in full on the card, so a longer one is not written at all.
const VALUE_MAX = 500
const CELLS_MAX = 30
// Where the user is when it is not this computer: nothing is opened on its screen.
const AWAY = new Set(['phone', 'other-computer', 'im', 'colleague'])
// A Bot's own COM script for a sheet app (the sandbox cannot start it anyway: E_ACCESSDENIED).
const COM_SCRIPT = /\b(?:ket|excel|et)\.application\b|getactiveobject|-comobject\s+['"]?(?:ket|excel|et)\b/i

const samePath = (a, b) => String(a).replace(/[\\/]+/g, '/').toLowerCase() === String(b).replace(/[\\/]+/g, '/').toLowerCase()
const clip = (text, max) => { const one = String(text ?? '').replace(/\s+/g, ' ').trim(); return one.length > max ? `${one.slice(0, max)}…` : one }
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const scalar = value => value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))

/**
 * A value as written to a cell: text (a JSON string) gets a leading "'", so the sheet keeps it as that text (no
 * formula, no 007 → 7, no long number rounded, no 1-2 → a date); numbers, true / false and null as they are. Pure.
 */
export const cellValue = value => (typeof value === 'string' && value !== '' ? `'${value}` : value)

/** Whether the sheet tools are offered: Windows, the light framework on, a Bot's Session. Pure. */
export const sheetToolsOn = ({ platform, light, bot }) => platform === 'win32' && light === true && bot === true

function findOf(given, name, required) {
  if (given === undefined || given === null) return required ? { error: `${name} is required: { column: "<header text>", value: "<what that column holds in the row>" }.` } : {}
  if (!isObject(given)) return { error: `${name} must be { column, value }.` }
  const column = typeof given.column === 'string' ? given.column.trim() : ''
  const value = typeof given.value === 'number' && Number.isFinite(given.value) ? given.value : typeof given.value === 'string' ? given.value.trim() : ''
  if (column === '' || value === '') return { error: `${name} needs both column (a header's text) and value (what that column holds in the row).` }
  if (column.length > 200 || String(value).length > 500) return { error: `${name} is too long.` }
  return { value: { column, value } }
}
function cellsOf(given, name) {
  if (!isObject(given) || Object.keys(given).length === 0) return { error: `${name} must name at least one column: { "<header text>": <value>, … }.` }
  const entries = Object.entries(given)
  if (entries.length > CELLS_MAX) return { error: `${name} names more than ${CELLS_MAX} columns.` }
  for (const [column, value] of entries) {
    if (column.trim() === '' || column.length > 200) return { error: `${name} has a column name that is empty or too long.` }
    if (!scalar(value)) return { error: `${name}.${column} must be text, a number, true/false or null (null or "" empties the cell).` }
    if (typeof value === 'string' && value.length > VALUE_MAX) return { error: `${name}.${column} is longer than ${VALUE_MAX} characters, so it is not written (the user sees every value in full before it is).` }
  }
  return { value: Object.fromEntries(entries.map(([column, value]) => [column.trim(), cellValue(value)])) }
}

/** A tool's arguments checked and tidied: { args } or { error } (what to fix, for the model). Pure. */
export function checkArgs(tool, raw) {
  const given = isObject(raw) ? raw : {}
  const path = typeof given.path === 'string' ? given.path.trim().replace(/^["']|["']$/g, '') : ''
  if (path === '') return { error: 'path is required: the full path of the .xls / .xlsx file.' }
  if (!SHEET_FILE.test(path)) return { error: 'path must be an Excel / WPS sheet file (.xls, .xlsx, .xlsm or .et).' }
  const args = { path }
  if (given.sheet !== undefined && given.sheet !== null && given.sheet !== '') {
    if (typeof given.sheet !== 'string' || given.sheet.length > 100) return { error: 'sheet must be the name of a sheet (tab) in the file.' }
    args.sheet = given.sheet.trim()
  }
  if (given.header_row !== undefined && given.header_row !== null) {
    if (!Number.isInteger(given.header_row) || given.header_row < 1 || given.header_row > 1000) return { error: 'header_row must be a row number from 1 (leave it out to let Qiao find the header row).' }
    args.header_row = given.header_row
  }
  const find = findOf(given.find, 'find', tool === SHEET_WRITE)
  if (find.error) return find
  if (find.value) args.find = find.value
  if (tool === SHEET_READ && given.rows !== undefined && given.rows !== null) {
    if (!Number.isInteger(given.rows) || given.rows < 1 || given.rows > 200) return { error: 'rows must be a number from 1 to 200.' }
    args.rows = given.rows
  }
  if (tool === SHEET_WRITE || tool === SHEET_ADD_ROW) {
    if (given.fill !== undefined && given.fill !== null && given.fill !== '') {
      const fill = String(given.fill).trim().replace(/^#/, '')
      if (fill.toLowerCase() === 'none') args.fill = 'none'
      else if (/^[0-9a-f]{6}$/i.test(fill)) args.fill = fill.toUpperCase()
      else return { error: 'fill must be "none" (no fill) or a colour as RRGGBB, e.g. "C6E0B4".' }
    }
  }
  if (tool === SHEET_WRITE) {
    const set = given.set === undefined && args.fill !== undefined ? { value: {} } : cellsOf(given.set, 'set')
    if (set.error) return set
    args.set = set.value
  }
  if (tool === SHEET_ADD_ROW) {
    const values = cellsOf(given.values, 'values')
    if (values.error) return values
    args.values = values.value
    const after = findOf(given.after, 'after', false)
    if (after.error) return after
    if (after.value) args.after = after.value
  }
  return { args }
}

/** How a write goes: 'direct' or 'card'. A colleague's work is always a card. Pure. */
/** The folder holding a file, Windows paths read as Windows paths. Pure. */
export const dirnameOf = path => (/^[A-Za-z]:[\\/]|^\\\\/.test(String(path)) ? win32.dirname(String(path)) : dirname(String(path)))
export const writeRoute = ({ colleague, inside, granted }) => (colleague ? 'card' : inside || granted ? 'direct' : 'card')

// On the card a value is shown whole, as written: quoted with escapes when it holds control characters or spaces
// at either end, which would not show otherwise.
const shown = (value) => {
  if (value === null || value === undefined || value === '') return '（空）'
  const text = String(value)
  return /[\u0000-\u001f\u007f]|^\s|\s$/.test(text) ? JSON.stringify(text) : text
}
const shownEn = value => (value === null || value === undefined || value === '' ? '(empty)' : clip(value, 60))
const fillZh = fill => (fill === 'none' ? '无底色' : fill === 'mixed' ? '多种底色' : fill)
const fillEn = fill => (fill === 'none' ? 'no fill' : fill === 'mixed' ? 'mixed fill' : fill)

/**
 * The card for a write the host asks about, from the dry run's plan: { display: { zh, en }, command } (command: the
 * file's real path, the row and each cell's before → after, every value whole: what is written is what was shown).
 * Pure.
 */
export function cardOf(tool, plan, { who, member } = {}) {
  const file = basename(String(plan.path ?? ''))
  const lines = [`文件：${plan.path}（工作表 ${plan.sheet}）`]
  let zh
  let en
  if (tool === SHEET_ADD_ROW) {
    const anchor = plan.anchor?.values ?? {}
    const key = Object.entries(anchor).find(([, value]) => value !== '')
    lines.push(`在第 ${plan.after_row} 行${key ? `（${key[0]} = ${shown(key[1])}）` : ''}后面加一行，格式照这一行：`)
    for (const change of plan.changes ?? []) lines.push(`  ${change.column}：${shown(change.after)}`)
    if (plan.fill_to) lines.push(`  底色：${fillZh(plan.fill_to)}`)
    zh = `在表格 ${file} 里加一行`
    en = `Add a row to the sheet ${file}`
  } else {
    lines.push(`第 ${plan.row} 行（${plan.key?.column} = ${shown(plan.key?.value)}）：`)
    for (const change of plan.changes ?? []) lines.push(`  ${change.column}：${shown(change.before)} → ${shown(change.after)}`)
    if (plan.fill_to) lines.push(`  底色：${fillZh(plan.before?.fill ?? '')} → ${fillZh(plan.fill_to)}`)
    zh = `改表格 ${file} 第 ${plan.row} 行（${clip(plan.key?.value, 30)}）`
    en = `Change row ${plan.row} (${clip(plan.key?.value, 30)}) of the sheet ${file}`
  }
  if (plan.where === 'open') lines.push('这个文件正开着：直接在打开的窗口里改并保存，不关窗口。')
  const by = member?.name ? { zh: `${member.name}发起：`, en: `${member.name} started this: ` } : who ? { zh: `${who} 要`, en: `${who} wants to ` } : { zh: '', en: '' }
  return { display: { zh: `${by.zh}${zh}`, en: `${by.en}${en.charAt(0).toLowerCase()}${en.slice(1)}` }, command: lines.join('\n') }
}

const rowLine = row => `row ${row.row}${row.fill && row.fill !== 'none' ? ` [fill ${row.fill}]` : ''}: ${Object.entries(row.values ?? {}).filter(([, value]) => value !== '').map(([column, value]) => `${column}=${clip(value, 80)}`).join('; ') || '(empty)'}`
const placeOf = out => (out.where === 'open' ? 'in the window the user has it open in (saved there, left open)' : out.where === 'user-app' ? 'in the user\'s running sheet app (opened, saved and closed again; the app left running)' : 'in the background (opened, saved and closed again)')

/** The model-facing text of a failure the script reported, or of a refusal. Pure. */
export function failureText(out) {
  const code = out?.error
  const message = String(out?.message ?? '')
  if (code === 'many') {
    return [`Not written: ${message} Qiao never picks one of several rows. Tell the user the candidates below and ask which one (or use a value that matches only one row, e.g. the full name or another column such as a number).`,
      ...(out.candidates ?? []).map(rowLine)].join('\n')
  }
  if (code === 'no_match') return `Not done: ${message} The values in that column include: ${(out.values ?? []).map(value => clip(value, 40)).join(' | ') || '(none)'}. Ask the user which row they mean unless one of these is clearly the same item.`
  if (code === 'no_column') return `Not done: ${message} The header row (row ${out.header_row ?? '?'}${out.sheet ? `, sheet "${out.sheet}"` : ''}) has: ${(out.headers ?? []).join(' | ') || '(nothing)'}${out.candidates?.length ? `. Close: ${out.candidates.join(' | ')}` : ''}. Use one of these column names exactly, or pass header_row if the header is on another row.`
  if (code === 'no_sheet') return `Not done: ${message} The file's sheets: ${(out.sheets ?? []).join(' | ')}.`
  if (code === 'readback') return `Not saved: ${message}\n${(out.mismatches ?? []).map(item => `- ${item.column}: wanted "${clip(item.wanted, 60)}", read back "${clip(item.got, 60)}"`).join('\n')}\nTell the user it did not go through, and why.`
  if (code === 'changed') return `Not written: ${message} Read the row again with sheet_read and ask again with what it holds now.`
  if (code === 'locked') return `Not written: ${message} Ask the user to close it in the other program, or to open it in WPS / Excel, then try again.`
  if (code === 'readonly') return `Not written: ${message}`
  if (code === 'busy') return `Not done: ${message} Ask the user to finish typing in the cell (Enter or Esc) or close the dialog in WPS / Excel, then try again.`
  if (code === 'not_found') return `Not done: ${message}`
  if (code === 'moved') return `Not done: ${message} A folder on the way (a junction or link) now leads somewhere else. Tell the user; do not try another path to the same file.`
  if (code === 'macros') return `Not done: ${message} Qiao never opens a sheet without turning its macros off. Tell the user, and do not open or run it another way.`
  if (code === 'no_app') return `Not done: ${message} Neither WPS nor Microsoft Excel seems to be installed for this user.`
  if (code === 'timeout') {
    return `Not done: WPS / Excel did not answer within ${Math.round((out.timeoutMs ?? SHEET_TIMEOUT_MS) / 1000)} s. Qiao ended only the helper it started${out.ended?.length ? ` and the background sheet app it started (process ${out.ended.join(', ')})` : ''}; the user's own WPS / Excel windows were not touched${out.left_running?.length ? ` (process ${out.left_running.join(', ')} it started is still there)` : ''}. Whether anything was saved is not known: read the row with sheet_read before trying again, and if the file is open, ask the user whether WPS shows a dialog or is stuck.`
  }
  return `Not done: the sheet app reported an error: ${clip(message, 300)}`
}

/** The model-facing text of a script's answer that went through. Its first line is what Qiao saw. Pure. */
export function resultText(tool, out) {
  const head = `${out.path} · sheet "${out.sheet}"${out.sheets?.length > 1 ? ` (sheets: ${out.sheets.join(', ')})` : ''} · header row ${out.header_row}`
  if (tool === SHEET_READ) {
    const what = out.total === undefined ? '' : out.match === undefined ? `${out.total} data rows (last row ${out.last_row})` : `${out.total} row${out.total === 1 ? '' : 's'} match${out.total === 1 ? 'es' : ''}${out.match === 'partial' ? ' (no exact match; these contain the value)' : ''}`
    return [`Qiao read ${head}.`, `Columns: ${(out.headers ?? []).join(' | ')}`, `${what}${out.rows?.length < out.total ? `, first ${out.rows.length} shown` : ''}:`, ...(out.rows ?? []).map(rowLine)].join('\n')
  }
  if (tool === SHEET_SHOW) {
    return `Qiao saw sheet_show: ${out.path} opened on the user's screen${out.row ? `, row ${out.row} ${out.selected ? 'selected' : 'not selected'}` : ''}${out.foreground ? ', window brought to the front' : ''} (${out.where === 'open' ? 'it was already open' : 'opened for the user with its macros off, left open'}).`
  }
  const changes = (out.changes ?? []).map(change => (tool === SHEET_ADD_ROW ? `${change.column} "${clip(change.after, 60)}"` : `${change.column} "${clip(change.before, 60)}" → "${clip(change.after, 60)}"`))
  if (out.fill_to) changes.push(`fill ${tool === SHEET_WRITE ? `${fillEn(out.before?.fill)} → ` : ''}${fillEn(out.fill_to)}`)
  const where = tool === SHEET_ADD_ROW ? `new row ${out.row} after row ${out.after_row}${out.match === 'partial' ? ' (found by a partial match)' : ''}` : `row ${out.row} (${out.key?.column} = ${clip(out.key?.value, 60)}${out.match === 'partial' ? ', found by a partial match' : ''})`
  const lines = [
    `Qiao saw ${tool}: ${out.path}, sheet "${out.sheet}", ${where}: ${changes.join('; ')}; ${out.saved ? 'saved' : 'NOT saved'}; read back matches; ${placeOf(out)}.`,
    ...(tool === SHEET_WRITE && out.before ? [`Before: ${rowLine(out.before)}`] : []),
    ...(out.after ? [`After (read back): ${rowLine(out.after)}`] : []),
    ...(tool === SHEET_ADD_ROW && out.formula_columns?.length ? [`The row above has formulas in ${out.formula_columns.join(', ')}; the new row's cells there are empty (formulas are not copied).`] : []),
    ...(out.had_unsaved ? ['The workbook had unsaved changes of the user\'s own; they were saved with this change.'] : []),
    ...(out.where !== 'open' ? ['It is not open on the user\'s screen; call sheet_show only when the user wants to see it.'] : []),
  ]
  return lines.join('\n')
}

/**
 * What the script wrote of its processes: { before: [pids] | undefined, own: [pids] | undefined, shown } (shown:
 * sheet_show put its window on the screen, which is the user's from then on). Pure.
 */
export function pidsOf(text) {
  const list = key => { const line = new RegExp(`^${key}:(.*)$`, 'm').exec(String(text ?? '')); return line === null ? undefined : line[1].split(',').map(Number).filter(pid => Number.isInteger(pid) && pid > 0) }
  return { before: list('before'), own: list('own'), shown: /^shown\s*$/m.test(String(text ?? '')) }
}

// A sheet app New-Object started: "/Automation -Embedding" on its command line. A WPS / Excel the user started never
// has it.
const COM_STARTED = /(?:^|\s)\/automation\s+-embedding(?:\s|$)/i
/**
 * Of the sheet-app processes running now (`rows`: { pid, command, window }), those the host may end: started over
 * COM and showing no window (an instance of ours the user opened a file in shows one: it is theirs now). Pure.
 */
export const endable = rows => rows.filter(row => COM_STARTED.test(String(row.command ?? '')) && row.window !== true).map(row => row.pid)
/**
 * The ones not running `before`: an instance New-Object was still starting when the script was ended. Pure.
 */
export const startedOver = (before, rows) => endable(rows.filter(row => !before.includes(row.pid)))
/**
 * The sheet-app processes running now, from a PowerShell started without waiting on it (the host's event loop keeps
 * running): [] when it fails or takes longer than `timeoutMs` (it is ended then). Injected for tests: spawn.
 */
export function sheetProcesses({ spawn = nodeSpawn, timeoutMs = 20_000 } = {}) {
  const script = "$w = @{}; Get-Process wps,et,excel -ErrorAction SilentlyContinue | ForEach-Object { $w[$_.Id] = $_.MainWindowHandle -ne 0 }; Get-CimInstance Win32_Process -Filter \"Name='wps.exe' or Name='et.exe' or Name='EXCEL.EXE'\" | ForEach-Object { [string]$_.ProcessId + [char]9 + [string][int][bool]$w[[int]$_.ProcessId] + [char]9 + [string]$_.CommandLine }"
  return new Promise((done) => {
    let child
    try { child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }) } catch { done([]); return }
    let out = ''
    let settled = false
    const finish = (rows) => { if (!settled) { settled = true; clearTimeout(timer); done(rows) } }
    const timer = setTimeout(() => { try { child.kill() } catch { /* gone already */ } finish([]) }, timeoutMs)
    timer.unref?.()
    child.stdout?.setEncoding?.('utf8')
    child.stdout?.on('data', (chunk) => { out += chunk })
    child.on('error', () => finish([]))
    child.on('close', code => finish(code === 0 ? processRows(out) : []))
  })
}
/** The rows of the process listing: "pid<TAB>window 0|1<TAB>command line". Pure. */
export const processRows = text => String(text ?? '').split(/\r?\n/).map((line) => { const [pid, window, ...rest] = line.split('\t'); return { pid: Number(pid), window: window === '1', command: rest.join('\t') } }).filter(row => Number.isInteger(row.pid) && row.pid > 0)

/**
 * Runs qiao/sheet.ps1 once: `input` on stdin as JSON, its answer parsed from stdout. After `timeoutMs` it ends the
 * PowerShell it started and the instance the script started (the ids it wrote; when it was ended while New-Object
 * still ran, the sheet-app processes started over COM since), nothing else, and looks whether they are gone.
 * Injected for tests: spawn, kill (pid), alive (pid), processes (), tmp, wait.
 */
export async function runSheet(input, { spawn = nodeSpawn, script = SHEET_SCRIPT, timeoutMs = SHEET_TIMEOUT_MS, kill = pid => process.kill(pid), alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }, processes = sheetProcesses, tmp = tmpdir(), wait = ms => new Promise(done => setTimeout(done, ms)) } = {}) {
  const pidFile = join(tmp, `qiao-sheet-${randomUUID()}.pids`)
  const written = () => { try { return pidsOf(readFileSync(pidFile, 'utf8')) } catch { return {} } }
  let child
  try {
    child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  } catch (error) {
    return { ok: false, error: 'com', message: `PowerShell could not be started: ${error?.message ?? error}` }
  }
  try {
    return await new Promise((done) => {
      let out = ''
      let err = ''
      let settled = false
      const finish = (value) => { if (!settled) { settled = true; clearTimeout(timer); done(value) } }
      const timer = setTimeout(async () => {
        if (settled) return
        settled = true
        try { child.kill() } catch { /* gone already */ }
        let ours = []
        let pids = []
        try {
          const { before, own, shown } = written()
          // sheet_show already showed it: the user's window now, nothing of it ended. Not shown yet: ours, as below.
          if (shown) throw new Error('shown')
          // own: New-Object came back with these (started over COM; none when it handed back the user's running app:
          // nothing is ended then). Each is looked at again now: still started over COM (not an id reused since) and
          // no window (the user did not open a file in it meanwhile), else it is left running.
          if (own !== undefined) { ours = own; if (own.length > 0) { const now = endable(await processes()); pids = own.filter(pid => now.includes(pid)) } }
          else if (before !== undefined) { await wait(300); pids = startedOver(before, await processes()); ours = pids }
        } catch { /* nothing more is ended */ }
        for (const pid of pids) { try { kill(pid) } catch { /* gone already */ } }
        if (ours.length > 0) await wait(500)
        const left = ours.filter(pid => alive(pid))
        done({ ok: false, error: 'timeout', timeoutMs, ended: pids.filter(pid => !left.includes(pid)), left_running: left })
      }, timeoutMs)
      timer.unref?.()
      child.stdout?.on('data', (chunk) => { out += chunk })
      child.stderr?.on('data', (chunk) => { err += chunk })
      child.on('error', error => finish({ ok: false, error: 'com', message: `PowerShell failed: ${error?.message ?? error}` }))
      child.on('close', (code) => {
        const line = /QIAO-SHEET:([A-Za-z0-9+/=]+)/.exec(out)?.[1]
        if (line === undefined) { finish({ ok: false, error: 'com', message: `no answer from the sheet script (exit ${code}) ${clip(err, 300)}` }); return }
        try { finish(JSON.parse(Buffer.from(line, 'base64').toString('utf8'))) } catch (error) { finish({ ok: false, error: 'com', message: `the sheet script's answer could not be read: ${error?.message ?? error}` }) }
      })
      child.stdin?.on('error', () => { /* the script may end before it reads */ })
      child.stdin?.end(JSON.stringify({ ...input, pidFile }))
    })
  } finally {
    rmSync(pidFile, { force: true })
  }
}

export function install(rt) {
  const { ctx } = rt
  const platform = () => rt.config?.platform ?? process.platform
  if (platform() !== 'win32') return
  const now = () => (rt.config?.now ?? Date.now)()
  const on = () => { try { return lightOn(rt.state) } catch { return false } }
  const refuse = (message) => { throw new Error(message) }
  const sessionOf = exec => exec.agent?.session?.id ?? exec.agent?.id
  const botOf = sid => (sid === undefined ? undefined : rt.groupOwners?.get?.(sid)?.botId ?? rt.chatOwners?.get?.(sid))
  // One run at a time: two Bots driving the same WPS at once is how it gets stuck.
  let queue = Promise.resolve()
  const run = (input) => {
    const exec = rt.config?.sheetRun ?? (value => runSheet(value, { timeoutMs: rt.config?.sheetTimeoutMs ?? SHEET_TIMEOUT_MS }))
    const next = queue.then(() => exec(input))
    queue = next.catch(() => {})
    return next
  }
  const when = ({ agent } = {}) => {
    const sid = agent?.session?.id ?? agent?.id
    return sheetToolsOn({ platform: platform(), light: on(), bot: rt.isBotSession?.(sid) === true })
  }

  // The file: absolute (a relative path from the Session's folder) and its real path (junctions and links resolved),
  // never Qiao's own data. Only the real path goes to the script; where a write may go is decided on it too.
  async function fileOf(exec, given) {
    const session = exec.agent?.session ?? exec.agent
    let path = given
    if (path === '~' || /^~[\\/]/.test(path)) path = join(homedir(), path.slice(1))
    if (!isAbsolute(path)) {
      const base = rt.sessionFolder?.(session)
      if (typeof base !== 'string' || base === '') refuse('Give the full path of the file.')
      path = resolve(base, path)
    }
    const real = (await rt.realBeyond?.(path)) ?? path
    if (await rt.inData?.(real)) refuse('That file is in Qiao\'s own data, which Bots do not read or change with this tool.')
    return { path, real }
  }

  // Where this Bot may write without a card: its folder, the team's, its groups' (real paths), and folders the
  // user granted it (F9). Never for a colleague's work.
  async function writeRouteOf(exec, sid, botId, real) {
    const started = rt.qiaoMemberInitiator?.(sid)
    if (started !== undefined) return { route: 'card', member: started }
    const session = exec.agent?.session ?? exec.agent
    const folders = [rt.sessionFolder?.(session), rt.workDirOf?.({ botId }), rt.teamFolder?.(),
      ...Object.values(rt.state?.rooms ?? {}).filter(room => room?.workDir && room.members?.includes(botId)).map(room => room.workDir)]
      .filter(folder => typeof folder === 'string' && folder !== '')
    const target = normalPath(real)
    let inside = false
    for (const folder of folders) {
      const dir = normalPath((await rt.real?.(folder)) ?? folder)
      if (within(target, dir)) { inside = true; break }
    }
    let granted = false
    if (!inside) {
      const dirs = sheetFolders(await rt.qiaoGrants?.() ?? [], botId, now()).filter(dir => rt.qiaoGrantableDir?.(dir) !== false)
      for (const dir of dirs) {
        if (within(target, normalPath(dir)) || within(target, normalPath((await rt.real?.(dir)) ?? dir))) { granted = true; break }
      }
    }
    // The card shows what the AI would change, so the first one shows under full access too (user 12-12).
    return { route: writeRoute({ colleague: false, inside, granted }) }
  }

  async function ask(exec, sid, tool, plan, member) {
    const botName = rt.botOf?.(botOf(sid))?.name
    const card = cardOf(tool, plan, { who: botName, member: member?.member })
    // 执行 also means 「以后也这样改」 (user 12-12): it keeps a sheet-folder grant for this Bot on the file's folder (qiao/grants.js:
    // the sheet tools only, no sandbox write root;
    // never a drive, a home, the system's or Qiao's data — then 执行 is this once). Never for a
    // colleague's work (every one of those asks the owner); on its seat in the user's own groups too (user 12-12). The card says so in one line.
    let offer
    try { offer = member === undefined ? rt.qiaoFolderGrantFor?.(sid, dirnameOf(plan.path), { groups: true, kind: 'sheet-folder' }) : undefined } catch { offer = undefined }
    if (offer !== undefined) {
      const folder = execPathOf(offer.dir)
      card.display = { zh: `${card.display.zh}\n点「执行」后，以后改 ${folder} 里的表不再问你，可在助手设置里撤销。`, en: `${card.display.en}\nWith 执行 (Run), changes to sheets in ${folder} are not asked about again; you can undo it in the assistant's settings.` }
    }
    const timer = new AbortController()
    const timeout = setTimeout(() => timer.abort(), rt.config?.sheetCardMs ?? rt.qiaoMemberApprovalMs ?? MEMBER_APPROVAL_MS)
    timeout.unref?.()
    const signal = exec.signal ? AbortSignal.any([exec.signal, timer.signal]) : timer.signal
    let outcome
    try {
      outcome = await rt.askUserApproval?.({
        agent: { id: sid, session: { id: sid } },
        toolName: tool,
        callId: exec.callId,
        qiaoOutward: { kind: 'sheet', command: card.command },
        ...(member !== undefined ? { qiaoMember: { ...member.member, roomId: member.roomId } } : {}),
        reason: `${member !== undefined ? `${member.member?.name ?? 'A colleague'} (a colleague the group is shared with) started this work. ` : ''}A change to a sheet outside the Bot's folders: ${card.command}`,
        displayReason: card.display,
        signal,
      })
    } finally {
      clearTimeout(timeout)
    }
    if (outcome === 'allowed-once') {
      if (offer !== undefined) { try { await rt.qiaoKeepCardGrant?.(offer, sid) } catch (error) { rt.warn?.('ds-bot: sheet folder grant not kept: %s', error?.message ?? error) } }
      return
    }
    if (timer.signal.aborted && !exec.signal?.aborted) refuse(`Not written: nobody answered the approval card in time${member !== undefined ? ' (the group owner has to approve a colleague\'s change)' : ''}. Say so${member !== undefined ? ' in the group' : ''}, with what was to change.`)
    if (outcome === 'rejected') refuse(`Not written: ${member !== undefined ? 'the group owner' : 'the user'} did not allow this change on the card. Do not change it another way.${member !== undefined ? ' Say in the group that this step was not done.' : ''}`)
    if (exec.signal?.aborted || outcome === 'cancelled') refuse('Not written: stopped.')
    refuse('Not written: the approval card could not be shown here.')
  }

  const failed = out => refuse(failureText(out))
  // The script gets the real path only, and opens and saves nothing else (it checks the path still leads there).
  const common = (args, file) => ({ path: file.real, ...(args.sheet ? { sheet: args.sheet } : {}), ...(args.header_row ? { header_row: args.header_row } : {}) })

  async function begin(tool, rawArgs, exec) {
    await rt.load?.()
    const sid = sessionOf(exec)
    const botId = botOf(sid)
    if (!sheetToolsOn({ platform: platform(), light: on(), bot: rt.isBotSession?.(sid) === true }) || botId === undefined) refuse('The sheet tools are for Bots on Windows only.')
    const checked = checkArgs(tool, rawArgs)
    if (checked.error) refuse(checked.error)
    const file = await fileOf(exec, checked.args.path)
    return { sid, botId, args: checked.args, file }
  }

  async function write(tool, rawArgs, exec) {
    const { sid, botId, args, file } = await begin(tool, rawArgs, exec)
    const { route, member } = await writeRouteOf(exec, sid, botId, file.real)
    const input = tool === SHEET_WRITE
      ? { op: 'write', ...common(args, file), find: args.find, set: args.set, ...(args.fill ? { fill: args.fill } : {}) }
      : { op: 'add_row', ...common(args, file), values: args.values, ...(args.after ? { after: args.after } : {}), ...(args.fill ? { fill: args.fill } : {}) }
    let expect
    if (route === 'card') {
      // What would change, shown on the card; written only as it was shown.
      const plan = await run({ ...input, dry: true })
      if (plan?.ok !== true) failed(plan)
      await ask(exec, sid, tool, { ...plan, path: file.real }, member)
      // A junction on the way may have been pointed elsewhere while the card was up.
      const again = await fileOf(exec, args.path)
      if (!samePath(again.real, file.real)) refuse(`Not written: ${args.path} leads to ${again.real} now, not to ${file.real} as on the card. Tell the user.`)
      expect = tool === SHEET_WRITE
        ? { row: plan.row, before: Object.fromEntries((plan.changes ?? []).map(change => [change.column, change.before])) }
        : { after_row: plan.after_row, last_row: plan.last_row }
    }
    const out = await run({ ...input, ...(expect ? { expect } : {}) })
    if (out?.ok !== true) failed(out)
    return resultText(tool, out)
  }

  ctx.tools.register(defineTool({
    name: SHEET_READ,
    description: 'Read an Excel / WPS sheet file (.xls, .xlsx) on this computer: its header row and the rows you ask for, with each row\'s number, cell values and fill colour. Use it for every look into a sheet; never write a script for it (COM, openpyxl, pandas). With find, every row whose column holds the value (exact first, else containing it) comes back: when several do, tell the user the candidates. Works on a file the user has open too, without disturbing it.',
    parameters: {
      path: { type: 'string', required: true, description: 'Full path of the file, e.g. D:\\PLC\\项目跟踪表.xls' },
      sheet: { type: 'string', description: 'Sheet (tab) name; default the active one' },
      header_row: { type: 'integer', description: 'Row number of the header; default: found by Qiao (shown in the result)' },
      find: { type: 'object', description: 'Rows to find: column = a header\'s text, value = what that column holds', additionalProperties: false, properties: { column: { type: 'string' }, value: { type: 'string' } } },
      rows: { type: 'integer', description: 'At most this many rows (default 20, up to 200)' },
    },
    output,
    async execute(rawArgs, exec) {
      const { args, file } = await begin(SHEET_READ, rawArgs, exec)
      const out = await run({ op: 'read', ...common(args, file), ...(args.find ? { find: args.find } : {}), ...(args.rows ? { rows: args.rows } : {}) })
      if (out?.ok !== true) failed(out)
      return resultText(SHEET_READ, out)
    },
  }), { when })

  ctx.tools.register(defineTool({
    name: SHEET_WRITE,
    description: 'Change cells in one row of an Excel / WPS sheet file on this computer, and/or its fill colour. Always use this to change a sheet; never write a COM / pwsh / Python script for it. The row is the one whose find.column holds find.value; columns are named by their header text. Only the cells in set are written; the row is read back and the result shows before / after. If the value matches several rows or none, or a column name is not in the header, nothing is written and you get the candidates or the headers: ask the user, never guess. A file the user has open is changed and saved in that window, never closed. Outside your folders the user approves the change on a card first.',
    parameters: {
      path: { type: 'string', required: true, description: 'Full path of the file' },
      sheet: { type: 'string', description: 'Sheet (tab) name; default the active one' },
      header_row: { type: 'integer', description: 'Row number of the header; default: found by Qiao' },
      find: { type: 'object', required: true, description: 'The row: column = a header\'s text, value = what that column holds in the row (e.g. the project name)', additionalProperties: false, properties: { column: { type: 'string' }, value: { type: 'string' } } },
      set: { type: 'object', additionalProperties: true, description: 'Cells to write: { "<header text>": value }. A string is written as exactly that text (e.g. "007" stays 007); give a number as a JSON number to write a number. null or "" empties a cell. Leave out to change only the fill.' },
      fill: { type: 'string', description: 'The whole row\'s fill: "none" clears it cell by cell; or a colour as RRGGBB, e.g. "C6E0B4"' },
    },
    output,
    execute: (rawArgs, exec) => write(SHEET_WRITE, rawArgs, exec),
  }), { when })

  ctx.tools.register(defineTool({
    name: SHEET_ADD_ROW,
    description: 'Add a row to an Excel / WPS sheet file on this computer, formatted like the row above it, and read it back. By default after the last row; with after, right below the row whose column holds that value (it must match exactly one row). Never write a script for it. Outside your folders the user approves on a card first. Rows and sheets are never deleted with these tools.',
    parameters: {
      path: { type: 'string', required: true, description: 'Full path of the file' },
      sheet: { type: 'string', description: 'Sheet (tab) name; default the active one' },
      header_row: { type: 'integer', description: 'Row number of the header; default: found by Qiao' },
      values: { type: 'object', required: true, additionalProperties: true, description: 'The new row\'s cells: { "<header text>": value }. A string is written as exactly that text; a number as a JSON number.' },
      after: { type: 'object', description: 'Insert below the row whose column holds value', additionalProperties: false, properties: { column: { type: 'string' }, value: { type: 'string' } } },
      fill: { type: 'string', description: 'The new row\'s fill instead of the copied one: "none" or RRGGBB' },
    },
    output,
    execute: (rawArgs, exec) => write(SHEET_ADD_ROW, rawArgs, exec),
  }), { when })

  ctx.tools.register(defineTool({
    name: SHEET_SHOW,
    description: 'Open an Excel / WPS sheet file on the user\'s screen, in front, with a row selected. Use it when the user asks to see the file or the changed row (「打开给我看」「停在那一行」); not when they are away from this computer (the result says so). Never open files with a shell command for the user.',
    parameters: {
      path: { type: 'string', required: true, description: 'Full path of the file' },
      sheet: { type: 'string', description: 'Sheet (tab) name; default the active one' },
      header_row: { type: 'integer', description: 'Row number of the header; default: found by Qiao' },
      find: { type: 'object', description: 'The row to select: column = a header\'s text, value = what it holds', additionalProperties: false, properties: { column: { type: 'string' }, value: { type: 'string' } } },
    },
    output,
    async execute(rawArgs, exec) {
      const { sid, args, file } = await begin(SHEET_SHOW, rawArgs, exec)
      const roomId = rt.groupOwners?.get?.(sid)?.roomId
      const where = rt.qiaoMemberInitiator?.(sid) !== undefined ? 'colleague' : rt.qiaoOriginOf?.(sid) ?? (roomId !== undefined ? rt.qiaoOriginOf?.(roomId) : undefined)
      if (AWAY.has(where)) {
        const away = { colleague: 'a colleague asked, and this is the owner\'s computer', phone: 'the user is not at this computer (they wrote on the phone)', im: 'the user is not at this computer (they wrote in an IM chat)', 'other-computer': 'the user is not at this computer (they wrote on another computer)' }[where]
        // An error, so a later 「已打开」 finds no call that opened it (qiao/said-not-done.js).
        refuse(`Not opened: ${away}, so nothing was opened on its screen. Tell the user plainly that it was not opened, and what changed.`)
      }
      const out = await run({ op: 'show', ...common(args, file), ...(args.find ? { find: args.find } : {}) })
      if (out?.ok !== true) failed(out)
      return resultText(SHEET_SHOW, out)
    },
  }), { when })

  // A Bot's own COM script for WPS / Excel: in the sandbox it cannot start the app at all (E_ACCESSDENIED, 12-11);
  // the sheet tools do it as the user. A Session with full access is not sandboxed and keeps its scripts (what the
  // tools do not do, such as a new workbook).
  ctx.tools.guard((exec) => {
    if (!/^(?:bash|pwsh|powershell|terminal)/i.test(String(exec.name ?? ''))) return undefined
    const sid = sessionOf(exec)
    if (!rt.isBotSession?.(sid) || !on()) return undefined
    const command = String(exec.arguments?.command ?? exec.arguments?.code ?? '')
    if (!COM_SCRIPT.test(command) || callerHasFullAccess(ctx, exec)) return undefined
    return 'Not run: WPS / Excel cannot be started over COM from your sandbox. Use sheet_read, sheet_write, sheet_add_row and sheet_show: Qiao drives WPS / Excel for you, finds rows by name, reads back what it wrote, and leaves the user\'s open windows open.'
  })
}

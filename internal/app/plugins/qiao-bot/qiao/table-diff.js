// The rows a turn's write lost in a table (kb rule-packs design §19, lab 12-11).
//
// In the lab on 12-11 the user asked a Bot to add a project to the tracker. It wrote the file with node's xlsx from
// bash, got the row number wrong and wrote the new row onto row 31, the last project 「西山新城光伏」; then it
// replied 「原有的 30 行都没有改动」. The own-work check (qiao/self-accept.js) caught the status it made up, not the row
// it overwrote: the model judging it sees the words and the calls, not the table before and after.
//
// So, with the light framework on, the host keeps how a table was before a Bot's first write to it in a turn and,
// when the turn is about to end, reads it back and compares the rows that were there. What it finds it says to the
// Bot as a fact through the own-work check's note (no model judges it):
// - Before: when a Bot Session (a Main Bot's or a member's own chat, or its group seat) calls a write tool or a
//   sheet tool (qiao/sheet.js) on a .xlsx / .xlsm / .csv, or a shell command naming one, the file is read first;
//   at the turn's first shell command, also the tables in its working folders (two levels, a few dozen files, none
//   over FILE_MAX), as a script often names the file in a way no pattern sees. An .xls / .et, a file too big or one
//   that cannot be read is left out: nothing is said of it.
// - At the stop: a table whose size or change time moved is read again and compared sheet by sheet. Rows are found
//   by the header row and a name column (one whose header says 名称 / 项目 / … or else the leftmost column of
//   distinct, mostly non-number values; a sheet with none is not compared), never by their number:
//   only the lab's case is said: a turn asked to add a row, and the last one or two original rows were written
//   over by names new in this turn, every other original row still there in its order (tableDiff has the exact
//   bar). A name changed elsewhere (a typo fixed, a full name), rows deleted, cells, order, columns and sheets say
//   nothing: a formula's cached value a library drops on save, a text date saved back as a number, a sort or a
//   filter would read as changes. Nothing either when the turn's words ask to delete, rename or correct
//   (REMOVE_WORDS). Rather nothing than a wrong word.
// Reading is given up at SNAP_TIMEOUT_MS (3 s) before a write and at the stop alike: a table not read says nothing.
// Each table is said at most once a turn, and a turn gets at most as many of these notes as acceptance returns
// (H-accept-returns). With the light framework off nothing here runs.
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, posix, resolve } from 'node:path'
import { zipEntries, zipText } from './disk-evidence.js'
import { lightOn, ruleValue } from './rules.js'
import { WRITE_TOOLS } from './turn-files.js'

export const TABLE_KINDS = new Set(['.xlsx', '.xlsm', '.csv'])
const SHEET_WRITE_TOOLS = new Set(['sheet_write', 'sheet_add_row'])
const SHELL = /^(bash|shell|sh|zsh|pwsh|powershell|terminal)$/i
export const FILE_MAX = 10 * 1024 * 1024
const PART_MAX = 16 * 1024 * 1024
const SHEETS_MAX = 12
const ROWS_MAX = 5000
const COLS_MAX = 200
const SCAN_DEPTH = 2
const SCAN_SEEN_MAX = 600
const FILES_MAX = 24
const CACHE_MAX = 40
const SNAP_TIMEOUT_MS = 3000

// ---------------------------------------------------------------------------
// Reading a table: { sheets: [{ name, rows: [{ r, cells: [text] }] }] }, or undefined when it is not read.

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: '\'' }
const decode = text => text.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (whole, name) => {
  if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole
  const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
  try { return String.fromCodePoint(code) } catch { return whole }
})
const attr = (tag, name) => {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag)
  return match === null ? undefined : decode(match[1] ?? match[2])
}
const colNumber = (ref) => {
  const letters = /^[A-Z]+/i.exec(ref ?? '')?.[0]
  return letters === undefined ? undefined : [...letters.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
}
const texts = xml => [...xml.matchAll(/<(?:\w+:)?t\b[^>]*>([^<]*)<\/(?:\w+:)?t>/g)].map(match => decode(match[1])).join('')

/** The shared strings of a workbook. Pure. */
export function sharedStrings(xml) {
  const out = []
  for (const open of xml.matchAll(/<(\w+:)?si\b[^>]*?(\/?)>/g)) {
    if (open[2] === '/') { out.push(''); continue }
    const from = open.index + open[0].length
    const close = xml.indexOf(`</${open[1] ?? ''}si>`, from)
    if (close === -1) break
    // Phonetic runs (rPh) are not part of the text.
    out.push(texts(xml.slice(from, close).replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '')))
  }
  return out
}

/** The rows of one worksheet part: [{ r, cells }] (cells by column, 0-based), or undefined past the limits. Pure. */
export function sheetRows(xml, shared = []) {
  const rows = []
  let row
  let col = 0
  for (const tag of xml.matchAll(/<(\w+:)?(row|c)\b([^>]*)>/g)) {
    const [whole, prefix = '', kind, rest] = tag
    const empty = rest.endsWith('/')
    if (kind === 'row') {
      const r = Number(attr(rest, 'r'))
      row = { r: Number.isInteger(r) && r > 0 ? r : (rows.at(-1)?.r ?? 0) + 1, cells: [] }
      rows.push(row)
      if (rows.length > ROWS_MAX) return undefined
      col = 0
      continue
    }
    if (row === undefined) continue
    const at = colNumber(attr(rest, 'r'))
    col = at ?? col + 1
    if (col > COLS_MAX) return undefined
    if (empty) continue
    const from = tag.index + whole.length
    const close = xml.indexOf(`</${prefix}c>`, from)
    if (close === -1) break
    const body = xml.slice(from, close)
    const type = attr(rest, 't')
    let value
    if (type === 'inlineStr') value = texts(body)
    else {
      const v = /<(?:\w+:)?v\b[^>]*>([^<]*)<\/(?:\w+:)?v>/.exec(body)
      value = v === null ? '' : decode(v[1])
      if (type === 's' && value !== '') value = shared[Number(value)] ?? ''
      else if (type === 'b') value = value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : value
    }
    row.cells[col - 1] = value
  }
  return rows.filter(item => item.cells.some(cell => clean(cell) !== ''))
}

/** A CSV file's rows. Pure. */
export function csvRows(text) {
  const rows = []
  let cells = []
  let cell = ''
  let quoted = false
  const source = String(text).replace(/^﻿/, '')
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at]
    if (quoted) {
      if (char === '"' && source[at + 1] === '"') { cell += '"'; at += 1 } else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"' && cell === '') quoted = true
    else if (char === ',') { cells.push(cell); cell = '' } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[at + 1] === '\n') at += 1
      cells.push(cell)
      rows.push({ r: rows.length + 1, cells })
      if (rows.length > ROWS_MAX || cells.length > COLS_MAX) return undefined
      cells = []
      cell = ''
    } else cell += char
  }
  if (cell !== '' || cells.length > 0) { cells.push(cell); rows.push({ r: rows.length + 1, cells }) }
  if (rows.length > ROWS_MAX || rows.some(row => row.cells.length > COLS_MAX)) return undefined
  return rows.filter(row => row.cells.some(value => clean(value) !== ''))
}

/**
 * A table on disk as the host reads it, or undefined (another kind, too big, not a workbook it can read, or
 * `signal` aborted before it was read: it is checked between every read and parse, so a deadline holds).
 */
export async function readTable(path, signal) {
  const kind = extname(path).toLowerCase()
  if (!TABLE_KINDS.has(kind)) return undefined
  const late = () => {
    if (signal?.aborted) throw new Error('late')
  }
  try {
    late()
    const info = await stat(path)
    if (!info.isFile() || info.size > FILE_MAX) return undefined
    if (kind === '.csv') {
      const text = await readFile(path, { encoding: 'utf8', signal })
      late()
      const rows = csvRows(text)
      return rows === undefined ? undefined : { sheets: [{ name: '', rows }] }
    }
    const zip = await zipEntries(path)
    late()
    if (zip.entries === undefined) return undefined
    const part = name => zip.entries.find(entry => entry.name === name)
    const book = await zipText(path, part('xl/workbook.xml'), undefined, PART_MAX)
    const rels = await zipText(path, part('xl/_rels/workbook.xml.rels'), undefined, PART_MAX)
    late()
    if (book === undefined || rels === undefined) return undefined
    const targets = new Map([...rels.matchAll(/<(?:\w+:)?Relationship\b([^>]*)>/g)].map(match => [attr(match[1], 'Id'), attr(match[1], 'Target')]))
    const sharedPart = part('xl/sharedStrings.xml')
    const sharedXml = sharedPart === undefined ? '' : await zipText(path, sharedPart, undefined, PART_MAX)
    late()
    if (sharedXml === undefined) return undefined
    const shared = sharedStrings(sharedXml)
    const sheets = []
    for (const match of book.matchAll(/<(?:\w+:)?sheet\b([^>]*)>/g)) {
      if (sheets.length >= SHEETS_MAX) break
      const name = attr(match[1], 'name') ?? ''
      const target = targets.get(attr(match[1], '\\w+:id'))
      if (typeof target !== 'string') continue
      const where = target.startsWith('/') ? target.slice(1) : posix.normalize(`xl/${target}`)
      const xml = await zipText(path, part(where), undefined, PART_MAX)
      late()
      if (xml === undefined) continue
      const rows = sheetRows(xml, shared)
      // A sheet past the limits is not compared (rows: null), and nothing is said of it.
      sheets.push({ name, rows: rows ?? null })
    }
    late()
    return sheets.length > 0 ? { sheets } : undefined
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------------------
// Comparing. Pure.

const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim()
const NAME_HEADER = /名称|项目|客户|姓名|名字|公司|单位|产品|标题|主题|事项|name|title|project|customer|client|item/i
const NUMBER = /^[-+]?[\d,.]+%?$/
const filled = row => row.cells.filter(cell => clean(cell) !== '').length

/** A sheet's header row, name column and rows by name: { header: [text], key, rows: [{ r, key, cells }] }, or undefined. */
export function shapeOf(rows, keyHeader) {
  if (!Array.isArray(rows) || rows.length === 0) return undefined
  const wide = Math.max(...rows.slice(0, 30).map(filled))
  const at = rows.slice(0, 10).findIndex(row => filled(row) >= Math.max(2, Math.ceil(wide / 2)))
  if (at === -1) return undefined
  const header = rows[at].cells.map(clean)
  const data = rows.slice(at + 1)
  let key
  if (keyHeader !== undefined) key = header.indexOf(keyHeader)
  else {
    const fits = header.map((title, column) => {
      if (title === '') return false
      const values = data.map(row => clean(row.cells[column])).filter(value => value !== '')
      if (values.length === 0 || values.length < data.length * 0.6) return false
      if (new Set(values).size < values.length * 0.9) return false
      return values.filter(value => NUMBER.test(value)).length < values.length / 2
    })
    key = header.findIndex((title, column) => fits[column] && NAME_HEADER.test(title))
    if (key === -1) key = fits.indexOf(true)
  }
  if (key === undefined || key < 0) return undefined
  const counts = new Map()
  const out = []
  for (const row of data) {
    const name = clean(row.cells[key])
    if (name === '') continue
    const n = (counts.get(name) ?? 0) + 1
    counts.set(name, n)
    out.push({ r: row.r, key: name, label: `${name}\u0000${n}`, cells: row.cells })
  }
  return { header, key, rows: out }
}

// Words that ask to take rows away or rename them: with any of them in the user's words, the table is not compared.
// Words that ask to take rows away, rename or correct them: with any of them in the turn's words, nothing is said.
export const REMOVE_WORDS = /删|去掉|去除|清理|清除|清空|清掉|移除|剔除|合并|整理|只保留|保留|筛选|过滤|改名|更名|重命名|改成|改为|换成|替换|更新这张表|修正|更正|纠正|修改|改一下|应该是|统一|全称|规范|delete|remove|clean|clear|drop|merge|filter|keep only|rename|replace|correct|fix/i
// Words that ask to add a row: without one in the turn's words, nothing is said.
export const ADD_WORDS = /加|新增|添加|增加|录入|登记|补一行|插入|\badd\b|\bappend\b|\binsert\b/i
export const GONE_MOST = 2
const quoteOf = value => `「${clean(value).slice(0, 40) || '空'}」`
const squeeze = text => String(text ?? '').replace(/\s+/g, '').toLowerCase()

/**
 * The last original rows of `before` written over by new rows in `after`, as plain lines for the Bot ([] when
 * nothing). Only the case of the lab (a row added onto the last one), and only when all of this holds:
 * - the user's words of the turn (every message, interjections too) ask to add a row (ADD_WORDS) and none asks
 *   to delete, rename or correct anything (REMOVE_WORDS);
 * - in a sheet, the names (in the name column) gone are the last one or two original rows' (at most a third of
 *   them), and on each of those rows there is now a name new in this turn that neither holds the old name nor is
 *   held by it (a rename or a mark);
 * - every other original name is still there, in the same order;
 * - at most one original row reads back with an empty name (a formula's cached value dropped on save), and some
 *   original name reads back at all (a sheet rewritten whole, another encoding).
 * Anything else (a name changed elsewhere, rows deleted, cells, order, columns, sheets) says nothing. Pure.
 */
export function tableDiff(before, after, { user = '' } = {}) {
  if (!ADD_WORDS.test(user) || REMOVE_WORDS.test(user)) return []
  const lines = []
  const several = before.sheets.filter(sheet => Array.isArray(sheet.rows)).length > 1
  for (const was of before.sheets) {
    if (!Array.isArray(was.rows)) continue
    const now = after.sheets.find(sheet => sheet.name === was.name)
    if (now === undefined || !Array.isArray(now.rows)) continue
    const old = shapeOf(was.rows)
    if (old === undefined || old.rows.length === 0) continue
    const fresh = shapeOf(now.rows, old.header[old.key])
    if (fresh === undefined) continue
    const oldNames = new Set(old.rows.map(row => row.key))
    const newNames = new Set(fresh.rows.map(row => row.key))
    if (![...oldNames].some(name => newNames.has(name))) continue
    const rowAt = new Map(now.rows.map(row => [row.r, row]))
    const blank = old.rows.filter(row => rowAt.has(row.r) && clean(rowAt.get(row.r).cells[fresh.key]) === '').length
    if (blank > 1) continue
    const gone = old.rows.filter(row => !newNames.has(row.key))
    if (gone.length === 0 || gone.length > GONE_MOST || gone.length > old.rows.length / 3) continue
    // Only the last rows: a name changed anywhere else is a rename or a fix, not a row added onto it.
    const last = old.rows.slice(-gone.length)
    if (gone.some((row, index) => row !== last[index])) continue
    const over = gone.map((row) => {
      const there = fresh.rows.find(item => item.r === row.r)
      if (there === undefined || oldNames.has(there.key)) return undefined
      const was = squeeze(row.key)
      const is = squeeze(there.key)
      return is.includes(was) || was.includes(is) ? undefined : { row, there }
    })
    if (over.some(item => item === undefined)) continue
    const first = list => [...new Set(list)]
    const keptBefore = first(old.rows.map(row => row.key).filter(name => newNames.has(name)))
    const keptAfter = first(fresh.rows.map(row => row.key).filter(name => oldNames.has(name)))
    if (keptBefore.length !== keptAfter.length || keptBefore.some((name, index) => keptAfter[index] !== name)) continue
    const where = several ? `「${was.name}」表里` : ''
    for (const { row, there } of over) lines.push(`${where}原有的${quoteOf(row.key)}那一行不见了：第 ${row.r} 行现在是${quoteOf(there.key)}。`)
  }
  return lines
}

/**
 * How many rows and cells differ between two reads of a table, by row number and column (kb rule-packs design
 * §20.1-2): a row inserted or deleted moves every row below it and counts them all, a formula's dropped cached
 * value counts as a change, so the counts are never less than what changed. { rows, cells }, or undefined when a
 * sheet was past the limits (not read). Pure.
 */
export function rowChanges(before, after) {
  let rows = 0
  let cells = 0
  const names = new Set([...before.sheets, ...after.sheets].map(sheet => sheet.name))
  for (const name of names) {
    const was = before.sheets.find(sheet => sheet.name === name)
    const now = after.sheets.find(sheet => sheet.name === name)
    if ((was !== undefined && !Array.isArray(was.rows)) || (now !== undefined && !Array.isArray(now.rows))) return undefined
    const a = new Map((was?.rows ?? []).map(row => [row.r, row.cells]))
    const b = new Map((now?.rows ?? []).map(row => [row.r, row.cells]))
    for (const r of new Set([...a.keys(), ...b.keys()])) {
      const x = a.get(r) ?? []
      const y = b.get(r) ?? []
      let differ = 0
      for (let column = 0; column < Math.max(x.length, y.length); column += 1) if (clean(x[column]) !== clean(y[column])) differ += 1
      if (differ > 0) {
        rows += 1
        cells += differ
      }
    }
  }
  return { rows, cells }
}

/** The note the turn goes on with. Pure. */
export function tableNote(files) {
  const body = files.map(({ name, lines }) => `『${name}』：\n${lines.map(line => `- ${line}`).join('\n')}`).join('\n')
  return `[Qiao · 表格对比] Qiao 把这一轮改过的表格读回来，和你第一次改它之前的样子逐行对比过（这是 Qiao 自己读到的，不是猜测）：\n${body}\n把原有的行改回原样再收工（新加的内容照常保留），改完读回核对；回复里照实说，不要说原有的行没改。`
}

// ---------------------------------------------------------------------------

const argsOf = (raw) => {
  if (raw !== null && typeof raw === 'object') return raw
  try { return JSON.parse(raw ?? '{}') } catch { return {} }
}
const textOf = content => (Array.isArray(content) ? content : []).filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n').trim()
const pathArg = args => [args?.file_path, args?.path, args?.target_file].find(value => typeof value === 'string' && value.trim() !== '')
const QUOTED = /(["'`])([^"'`\n]{1,400}?\.(?:xlsx|xlsm|csv))\1/gi
const BARE = /(?:^|[\s=(,])((?:[A-Za-z]:)?[^\s'"`;|&()<>,]{1,400}\.(?:xlsx|xlsm|csv))(?=$|[\s;|&)>,])/gi
/** The tables a shell command names, as written. Pure. */
export function commandTables(command) {
  const text = String(command ?? '')
  return [...new Set([...[...text.matchAll(QUOTED)].map(match => match[2]), ...[...text.matchAll(BARE)].map(match => match[1])])]
}

// Every kind of sheet file, for what a turn changed that was never read (rt.qiaoTableChanges).
const SHEET_KINDS = new Set([...TABLE_KINDS, '.xls', '.et', '.ods', '.numbers'])
const BACKUP = /bak|backup|备份|副本|copy|原始|原表/i
// Words that pick up work begun before (§20.1-2 review): the turn's count is only part of it.
export const CONTINUE_WORDS = /继续|接着|续做|剩下的|剩余的|没做完|没改完|没弄完|\bgo on\b|\bcontinue\b|\bresume\b/i
/** Whether a turn picks up work begun before: its words (「继续」…) or a restart's pick-up. Pure. */
export const continuedBy = (words, resumed = false) => resumed === true || CONTINUE_WORDS.test((Array.isArray(words) ? words : [words]).join('\n'))
const SHEET_NAMED = /(["'`])([^"'`\n]{1,400}?\.(?:xlsx|xlsm|xls|et|csv|ods))\1|(?:^|[\s=(,])((?:[A-Za-z]:)?[^\s'"`;|&()<>,]{1,400}\.(?:xlsx|xlsm|xls|et|csv|ods))(?=$|[\s;|&)>,])/gi
const folderSheets = (folders, signal) => folderTables(folders, signal, SHEET_KINDS, SCAN_SEEN_MAX)

/** The tables under `folders`, two levels down, at most FILES_MAX (or `most`). */
async function folderTables(folders, signal, kinds = TABLE_KINDS, most = FILES_MAX) {
  const out = []
  let seen = 0
  const walk = async (dir, depth) => {
    if (depth > SCAN_DEPTH || seen >= SCAN_SEEN_MAX || out.length >= most || signal.aborted) return
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      if (++seen > SCAN_SEEN_MAX || out.length >= most || signal.aborted) return
      if (entry.name.startsWith('.') || entry.name.startsWith('~$') || entry.name === 'node_modules') continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path, depth + 1)
      else if (entry.isFile() && kinds.has(extname(entry.name).toLowerCase())) out.push(path)
    }
  }
  for (const folder of folders) await walk(folder, 0)
  return out
}

export function install(rt) {
  const { ctx, state } = rt
  // sessionId → { turn, files: Map(path → { table, mtimeMs, size } | null), scanned, sent, returns }
  const turns = new Map()
  // sessionId → { list, acted }: the messages of the user (or of the Bot that handed the work) since the last turn
  // that acted on them (`acted`: how many of `list` a turn had seen when it last called a tool or answered).
  const heard = new Map()
  const heardOf = (id) => {
    let said = heard.get(id)
    if (said === undefined) {
      said = { list: [], acted: 0 }
      heard.set(id, said)
      if (heard.size > 200) heard.delete(heard.keys().next().value)
    }
    return said
  }
  // path → { mtimeMs, size, table }: a table read before and not changed since is not read again
  const cache = new Map()
  const entryOf = (id, turn) => {
    let entry = turns.get(id)
    if (entry === undefined) {
      entry = { turn, start: Date.now(), files: new Map(), scanned: false, sent: new Set(), returns: 0 }
      turns.set(id, entry)
      if (turns.size > 200) turns.delete(turns.keys().next().value)
    }
    return entry
  }
  const sessionOf = (id) => {
    try { return ctx.sessions?.get?.(id) } catch { return undefined }
  }

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || !lightOn(state) || !rt.isBotSession?.(id)) return
    if (event.type === 'turn/start') {
      // This turn's words: those no turn has acted on yet, and what comes while it runs (interjections too).
      const said = heardOf(id)
      said.list = said.list.slice(said.acted)
      said.acted = 0
      const resumed = said.resumed === true
      said.resumed = false
      turns.delete(id)
      const entry = entryOf(id, event.data?.turn)
      if (resumed) entry.resumed = true
      return
    }
    if (event.type === 'user/message') {
      const source = event.data?.source
      // A restart's pick-up (src/host/delivery.js `resumed`): the turn it opens goes on with earlier work.
      // Kept for this turn only: on the turn that is running, else on the next one to start; gone at its end.
      if (source?.resumed === true) {
        const entry = turns.get(id)
        if (entry !== undefined) entry.resumed = true
        else heardOf(id).resumed = true
      }
      // The user's words, or the work another Bot handed it; not Qiao's own notes.
      if (source?.kind !== 'user' && source?.kind !== 'bot' && !(typeof source?.senderSessionId === 'string' && source.senderSessionId !== '')) return
      const text = textOf(event.data?.content)
      if (text === '') return
      const said = heardOf(id)
      said.list.push(text)
      if (said.list.length > 50) {
        said.list.shift()
        said.acted = Math.max(0, said.acted - 1)
      }
      return
    }
    if (event.type === 'assistant/message' || event.type === 'tool/call') heardOf(id).acted = heardOf(id).list.length
    else if (event.type === 'turn/end') {
      // The resumed mark, the words and the tables go with the turn.
      turns.delete(id)
      heard.delete(id)
    }
  })

  const full = (path, session) => {
    const given = path.trim().replace(/^["']|["']$/g, '')
    if (given.startsWith('~/') && typeof process.env.HOME === 'string') return resolve(process.env.HOME, given.slice(2))
    if (isAbsolute(given)) return resolve(given)
    const folder = rt.sessionFolder?.(session)
    return typeof folder === 'string' && folder !== '' ? resolve(folder, given) : undefined
  }
  const workFolders = (id, session) => {
    const self = rt.selfOf?.(id)
    return [...new Set([rt.sessionFolder?.(session), rt.teamFolder?.(), ...Object.values(state.rooms ?? {}).filter(room => room.workDir && room.members?.includes(self)).map(room => room.workDir)])].filter(folder => typeof folder === 'string' && folder !== '')
  }

  // How a table is now, as it was read: from the cache while its size and change time stay.
  const snapshot = async (path, signal) => {
    let info
    try { info = await stat(path) } catch { return undefined }
    if (!info.isFile() || info.size > FILE_MAX) return undefined
    const known = cache.get(path)
    if (known !== undefined && known.mtimeMs === info.mtimeMs && known.size === info.size) return known
    const table = await readTable(path, signal)
    // Given up at the deadline or not readable: left out for this turn (a later read would be after the write).
    if (table === undefined) return null
    const snap = { table, mtimeMs: info.mtimeMs, size: info.size }
    cache.delete(path)
    cache.set(path, snap)
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
    return snap
  }
  const keep = async (entry, paths, signal) => {
    for (const path of paths) {
      if (signal.aborted || entry.files.size >= FILES_MAX * 2) return
      if (path === undefined || entry.files.has(path) || !TABLE_KINDS.has(extname(path).toLowerCase())) continue
      const snap = await snapshot(path, signal)
      // Not there yet (a table the turn makes): nothing to compare, and looked at again on a later call.
      if (snap !== undefined) entry.files.set(path, snap)
    }
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!lightOn(state)) return next()
    const session = exec.agent?.session
    const id = session?.id ?? exec.agent?.id
    const name = String(exec.name ?? '')
    const write = WRITE_TOOLS.has(name) || SHEET_WRITE_TOOLS.has(name)
    const shell = SHELL.test(name)
    if (id === undefined || (!write && !shell) || !rt.isBotSession?.(id)) return next()
    const where = session ?? sessionOf(id) ?? { id }
    const args = argsOf(exec.arguments)
    const signal = AbortSignal.timeout(SNAP_TIMEOUT_MS)
    try {
      const entry = entryOf(id, rt.live?.get(id)?.turn)
      // Every sheet file it names, kept or not (rt.qiaoTableChanges does not count past one it could not keep).
      const named = write ? [pathArg(args)].filter(path => typeof path === 'string' && SHEET_KINDS.has(extname(path).toLowerCase())) : typeof args.command === 'string' ? [...args.command.matchAll(SHEET_NAMED)].map(match => match[2] ?? match[3]) : []
      for (const path of named) {
        const absolute = full(path, where)
        if (absolute !== undefined && (entry.named ??= new Set()).size < FILES_MAX * 4) entry.named.add(absolute)
      }
      if (write) await keep(entry, [pathArg(args)].filter(Boolean).map(path => full(path, where)), signal)
      else if (typeof args.command === 'string') {
        await keep(entry, commandTables(args.command).map(path => full(path, where)), signal)
        if (!entry.scanned) {
          entry.scanned = true
          await keep(entry, await folderTables(workFolders(id, where), signal), signal)
        }
      }
    } catch (error) {
      rt.warn?.('ds-bot: the tables of %s were not kept before a write: %s', id, error?.message ?? error)
    }
    return next()
  })

  /** Whether this turn of a Bot Session picks up work begun before (continuedBy); undefined when no turn is known. */
  rt.qiaoTurnContinued = (id) => {
    const entry = turns.get(id)
    return entry === undefined ? undefined : continuedBy(heard.get(id)?.list ?? [], entry.resumed)
  }

  /**
   * What this turn changed in the tables it wrote (kb rule-packs design §20.1-2, qiao/said-not-done.js): { tables,
   * rows, cells } summed over the tables kept before a write that changed since, or undefined when the count cannot
   * be trusted: nothing was kept, a table changed that was not read before (too big, unreadable, an .xls), one does
   * not read back, or a table in the working folders changed in this turn that was never kept (a new one, another
   * kind; a backup copy by its name excepted). Never less than what changed (rowChanges).
   */
  rt.qiaoTableChanges = async (id, signal = new AbortController().signal) => {
    if (!lightOn(state)) return undefined
    const entry = turns.get(id)
    if (entry === undefined || entry.files.size === 0) return undefined
    // Work picked up again (「继续」, a restart's pick-up): what an earlier turn did is not in this turn's count.
    if (rt.qiaoTurnContinued(id)) return undefined
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(SNAP_TIMEOUT_MS)])
    // A sheet file the turn named that was never kept (outside the folders, another kind, not there before) and is
    // there now changed in this turn or new: not counted.
    for (const path of entry.named ?? []) {
      if (entry.files.has(path) || BACKUP.test(basename(path))) continue
      try { if ((await stat(path)).mtimeMs >= (entry.start ?? 0)) return undefined } catch { /* not there: nothing written */ }
    }
    let tables = 0
    let rows = 0
    let cells = 0
    for (const [path, snap] of entry.files) {
      if (timeout.aborted) return undefined
      let info
      try { info = await stat(path) } catch { return undefined }
      if (snap !== null && info.mtimeMs === snap.mtimeMs && info.size === snap.size) continue
      if (snap === null) return undefined
      const now = await readTable(path, timeout)
      if (now === undefined) return undefined
      const counted = rowChanges(snap.table, now)
      if (counted === undefined) return undefined
      tables += 1
      rows += counted.rows
      cells += counted.cells
    }
    // A table or sheet file changed in this turn that the host never read before: what it holds is not counted.
    if (Number.isFinite(entry.start)) {
      const session = sessionOf(id) ?? { id }
      const kept = new Set(entry.files.keys())
      for (const path of await folderSheets(workFolders(id, session), timeout)) {
        if (timeout.aborted) return undefined
        // A backup the turn made first is a copy, not a change.
        if (kept.has(path) || BACKUP.test(basename(path))) continue
        try { if ((await stat(path)).mtimeMs >= entry.start) return undefined } catch { /* gone */ }
      }
    }
    return timeout.aborted ? undefined : { tables, rows, cells }
  }

  /** The note on the tables this turn changed, or undefined. Exposed for tests (and qiao/self-accept.js). */
  rt.qiaoTableDiffCheck = async (id, signal = new AbortController().signal) => {
    if (!lightOn(state)) return undefined
    const entry = turns.get(id)
    if (entry === undefined || entry.files.size === 0 || rt.qiaoDebugSession?.(id) === true) return undefined
    if (entry.returns >= ruleValue(state, 'H-accept-returns')) return undefined
    // The user's words of this turn (or the work another Bot handed it), interjections too.
    const user = (heard.get(id)?.list ?? []).join('\n')
    if (REMOVE_WORDS.test(user)) return undefined
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(SNAP_TIMEOUT_MS)])
    const files = []
    for (const [path, snap] of entry.files) {
      if (timeout.aborted) break
      if (snap === null || entry.sent.has(path)) continue
      let info
      try { info = await stat(path) } catch { continue }
      if (info.mtimeMs === snap.mtimeMs && info.size === snap.size) continue
      const now = await readTable(path, timeout)
      if (now === undefined) continue
      let lines
      try { lines = tableDiff(snap.table, now, { user }) } catch (error) {
        rt.warn?.('ds-bot: %s was not compared: %s', path, error?.message ?? error)
        continue
      }
      if (lines.length === 0) continue
      entry.sent.add(path)
      files.push({ name: basename(path), lines })
    }
    if (files.length === 0 || signal.aborted) return undefined
    entry.returns += 1
    return tableNote(files)
  }
}

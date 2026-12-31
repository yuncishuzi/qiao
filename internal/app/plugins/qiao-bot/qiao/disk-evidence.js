// What the acceptance check sees on disk (Bot spec §39.8; qiao/acceptance.js), 2026-11-26.
//
// In the lab of 2026-11-26 (a:sales-proposal-pptx, light framework, run 2) a member wrote the
// .pptx into the 「方案」 folder with a Python script and wrote only its path in its reply, with no
// present. The check's only file evidence was the files a member handed over (present), so it
// answered "not enough evidence: this computer has no record of the file being created in the
// 「方案」 folder"; the lead sent the member back to check, about 30 more calls and two minutes,
// for a file that had been there all along (27 KB, 8 slides). Scripts and shell commands that
// write files leave no record the host sees.
//
// So before the check, the host looks at the disk itself, in the row's working folders only, and
// says what it saw. What it says goes to the check as Qiao's own record, so nothing here guesses:
// rather no evidence than wrong evidence the check trusts. What was missing was evidence that a
// file is there; Qiao never says a file is not there (two reviews found every way of saying so
// wrong for some correct work: the file one folder further down, past a search limit, deeper).
// - Files named in the row's words (what it was handed, its done_when, what it handed back), at
//   the path as written, from the working folder: only names with clear edges, in 「」, quotes or
//   `code`, a path with a folder or an absolute one, or a plain ASCII name between spaces or
//   punctuation. A name run into Chinese words ("已生成收入汇总.xlsx") is not taken apart: cutting
//   it was wrong both ways (收入汇总 → 汇总.xlsx, 进度表 → 度表.xlsx).
// - Deliverables (documents, decks, sheets, pictures) changed while the row ran in folders its
//   ask or done_when names, and the files the host saw its own tool calls write (`step.wrote`,
//   qiao/partial.js); never a scan of the whole working folder, which other members may share.
//   Who changed a file Qiao cannot tell, and the line says so.
// For each: its path in the working folder, its size, when it last changed against when the row
// ran; slides of a .pptx and sheets of a .xlsx, read from the zip with Node's own zlib (the
// plugin has no packages of its own). What Qiao did not read (too big, ZIP64, a read error) says
// nothing of its content; a file that is no zip, or an old or encrypted Office file, says that.
//
// Nothing outside the working folders is touched: a path is checked as written before any call
// to the file system (UNC paths and drive letters in the words are refused outright: on Windows
// a `\\host` path makes an SMB connection, on macOS `/net/host` mounts one), and links are
// followed one by one, only while they stay inside. Nothing under the home folder's Desktop,
// Documents, Downloads and the like is touched (macOS asks the user first), however it is
// spelled (APFS ignores case: the path and the home folder are compared folded) and whatever the
// working folder is, unless it is itself in one. The home folder is taken as written (HOME, the
// account's, and both under /System/Volumes/Data); one that is a link is not followed.
// Folders the words name are scanned only when they are folders by name ("工作目录" is none) and
// not in a clause that says to leave them alone; links in them are not followed.
import * as fsp from 'node:fs/promises'
import { homedir, userInfo } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { DELIVERABLE, forUser } from './turn-files.js'

export const DISK_SHOWN = 6
export const NAMED_SHOWN = 6
export const DISK_TIMEOUT_MS = 4000
const NAMED_MAX = 16
const FOLDERS_MAX = 8
const LISTED_MAX = 300
const READDIR_MAX = 2000
const LINK_HOPS = 16
const NAME_SHOWN = 120
// mtime is coarse on some file systems.
const SLACK_MS = 2000
const ZIP_MAX = 200 * 1024 * 1024
const CENTRAL_MAX = 8 * 1024 * 1024
const PART_MAX = 16 * 1024 * 1024
// The XML parts it counts in: a bigger one is not counted (nothing is said of it).
const XML_MAX = 4 * 1024 * 1024
// Folders of the home folder macOS guards with a prompt.
// Compared folded (NFKC, lower case): APFS ignores case and folds Unicode (`documents`,
// `Documentſ` are Documents there).
const GUARDED = new Set(['desktop', 'documents', 'downloads', 'library', 'pictures', 'movies', 'music', 'public'])
const fold = text => text.normalize('NFKC').toLowerCase()

export const realIo = { realpath: fsp.realpath, stat: fsp.stat, lstat: fsp.lstat, readlink: fsp.readlink, readdir: fsp.readdir, open: fsp.open }

// Characters a path in a sentence does not hold: spaces, quotes, brackets, CJK punctuation.
const STOP = '\\s"\'`「」『』《》“”‘’（）()<>\\[\\]{}，。；：:、！？,;|*'
// Bounded, so a long run without a stop costs no more than linear time.
// It starts at the start or after a stop: a longer run is not cut into a piece from its middle.
const PATH = new RegExp(`(?<![^${STOP}])(?:~\\/)?[^${STOP}]{1,240}\\.[A-Za-z][A-Za-z0-9]{0,7}(?![A-Za-z0-9])`, 'g')
const ENDS_IN_KIND = /\.[A-Za-z][A-Za-z0-9]{0,7}$/
const ASCII_NAME = /^[\x21-\x7e]+$/
const QUOTED = /[「『`“"]([^「」『』`“”"\n]{1,200})[」』`”"]/g
const FOLDER_ZH = /(?:「([^」\n]{1,60})」|`([^`\n]{1,60})`|([^\s「」`，。；：、！？,;:()（）]{1,40}?))\s*(?:文件夹|目录(?!页))/g
const FOLDER_EN = /\b(?:folder|directory)\s+[「`"']([^」`"'\n]{1,60})[」`"']|[「`"']([^」`"'\n]{1,60})[」`"']\s+(?:folder|directory)\b/gi
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g

const within = (inner, outer) => inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep)
const expandHome = text => (text === '~' ? homedir() : text.startsWith('~/') ? join(homedir(), text.slice(2)) : text)
const UNC = /^(?:\\\\|\/\/|\\\/|\/\\)/
/** A path in the words never looked at: a UNC path or a drive letter. Pure. */
// macOS opens a folder by its inode under these (/.vol/<dev>/<inode>, /.nofollow, /.resolve),
// whatever the path in between says.
const BY_INODE = new Set(['.vol', '.nofollow', '.resolve'])
// Its first part once resolved: `/./.vol/1` and `/../.vol/1` are /.vol too.
const byInode = text => isAbsolute(text) && BY_INODE.has(fold(resolve(text).split(/[\\/]+/).find(part => part !== '') ?? ''))
// The whole disk: / and, on macOS, /System/Volumes/Data, which holds the same.
const WHOLE_DISK = new Set([fold(resolve('/')), fold(resolve('/System/Volumes/Data'))])
export const textRefused = text => UNC.test(text) || /^[A-Za-z]:/.test(text) || text.includes('\0') || byInode(text)
/** A working folder the host gives never looked in: a UNC path (a drive letter is a normal folder on Windows). Pure. */
export const folderRefused = text => typeof text !== 'string' || text === '' || UNC.test(text) || text.includes('\0') || WHOLE_DISK.has(fold(resolve(text))) || byInode(text)
const cut = (text, max) => ([...text].length > max ? `${[...text].slice(0, max - 1).join('')}…` : text)

/** A file name as the check reads it: in quotes, without control characters, cut. Pure. */
export function nameText(name) {
  return JSON.stringify(cut(String(name ?? '').replace(CONTROL, ' '), NAME_SHOWN))
}

// A path as written, cleaned: backslashes of a relative path as folders; undefined when refused.
function cleanPath(raw) {
  const text = String(raw ?? '').normalize('NFC').trim().replace(/[.。]+$/, '')
  if (text === '' || textRefused(text) || /^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return undefined
  return isAbsolute(text) || text.startsWith('~/') ? text : text.replace(/\\/g, '/')
}

// The working folder itself is no folder name ("放到工作目录下" names none).
const WORK_FOLDER = /工作目录|工作文件夹|工作区|working (?:folder|directory)/gi
// A clause that says to leave a folder alone ("不要动 old 文件夹"): its folder is not scanned.
const CLAUSE_END = /[，。；！？,;!?\n]/
const NEGATION = /不要|(?<![分区特性类派告离识辨鉴级个差判甄])别(?![的人样]|处(?!理))|不用|勿|无需|不必|不能|不得|\bdon'?t\b|\bdo not\b|\bnever\b|\bnot\b/i
const negated = (source, index) => {
  let from = index
  while (from > 0 && !CLAUSE_END.test(source[from - 1])) from -= 1
  return NEGATION.test(source.slice(from, index))
}

/**
 * The file paths and folders some text names, only those with clear edges: `paths`, as
 * written; `folders`, names (none from a clause that says to leave it alone). Pure, for tests.
 */
export function namedIn(text) {
  const source = String(text ?? '').normalize('NFC')
  const paths = new Set()
  const add = (raw, quoted) => {
    const path = cleanPath(raw)
    if (path === undefined || !ENDS_IN_KIND.test(path)) return
    // Outside quotes: a path with its folder, or a plain ASCII name ("e.g" is none: a kind of
    // two letters at least). A name run into Chinese words is not taken apart.
    if (!quoted && !path.includes('/') && (!ASCII_NAME.test(path) || extname(path).length < 3)) return
    paths.add(path)
  }
  for (const match of source.matchAll(QUOTED)) {
    const inner = match[1]
    if (inner.trim() === inner && ENDS_IN_KIND.test(inner)) add(inner, true)
  }
  const plain = source.replace(/https?:\/\/\S+/g, ' ').replace(QUOTED, ' ')
  // Not the rest of a drive letter's path (`D:/x.pptx` reads as `/x.pptx` after the colon).
  for (const match of plain.matchAll(PATH)) if (!/[A-Za-z]:$/.test(plain.slice(Math.max(0, match.index - 2), match.index))) add(match[0], false)
  const folders = new Set()
  const folder = (raw) => {
    const name = cleanPath(raw)
    if (name !== undefined && name !== '.') folders.add(name)
  }
  const spoken = source.replace(WORK_FOLDER, match => ' '.repeat(match.length))
  for (const match of spoken.matchAll(FOLDER_ZH)) if (!negated(spoken, match.index)) folder(match[1] ?? match[2] ?? match[3])
  for (const match of spoken.matchAll(FOLDER_EN)) if (!negated(spoken, match.index)) folder(match[1] ?? match[2])
  for (const path of paths) {
    const at = path.lastIndexOf('/')
    if (at > 0 && !negated(source, source.indexOf(path))) folder(path.slice(0, at))
  }
  return { paths: [...paths].slice(0, NAMED_MAX), folders: [...folders].slice(0, FOLDERS_MAX) }
}

/** A size as people say it: 812 bytes, 27 KB, 3.4 MB. Pure. */
export function sizeText(bytes) {
  if (!Number.isFinite(bytes)) return ''
  if (bytes < 1024) return bytes === 1 ? '1 byte' : `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

// ---------------------------------------------------------------------------
// The smallest zip reader that counts slides and sheets: the end record, the central directory,
// one part inflated. What it does not read (too big, ZIP64, a read error) it says nothing about.

const EOCD = 0x06054b50
const ZIP64_LOCATOR = 0x07064b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50
const CFB = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])

async function readAt(handle, position, length) {
  const buffer = Buffer.alloc(length)
  const { bytesRead } = await handle.read(buffer, 0, length, position)
  return buffer.subarray(0, bytesRead)
}

/**
 * A zip file's entries: { entries: [{ name, method, size, packed, offset }] }; { notZip } when it
 * does not start as one; { legacy } for an OLE compound file (an old or encrypted Office file);
 * { unread } when Qiao did not read it (too big, ZIP64, no end record it trusts, an error).
 */
export async function zipEntries(path, io = realIo) {
  let handle
  try {
    handle = await io.open(path, 'r')
    const { size } = await handle.stat()
    if (size > ZIP_MAX) return { unread: true }
    const head = await readAt(handle, 0, 8)
    if (head.length === 8 && head.equals(CFB)) return { legacy: true }
    if (head.length < 4 || head[0] !== 0x50 || head[1] !== 0x4b) return { notZip: true }
    if (size < 22) return { unread: true }
    const tailLength = Math.min(size, 22 + 0xffff)
    const tailAt = size - tailLength
    const tail = await readAt(handle, tailAt, tailLength)
    let end = -1
    // The end record whose comment runs exactly to the end of the file: a signature inside a
    // comment or the data does not count.
    for (let at = tail.length - 22; at >= 0; at -= 1) {
      if (tail.readUInt32LE(at) === EOCD && tail.readUInt16LE(at + 20) === tail.length - at - 22) { end = at; break }
    }
    if (end === -1) return { unread: true }
    if (end >= 20 && tail.readUInt32LE(end - 20) === ZIP64_LOCATOR) return { unread: true }
    const count = tail.readUInt16LE(end + 10)
    const length = tail.readUInt32LE(end + 12)
    const offset = tail.readUInt32LE(end + 16)
    if (count === 0xffff || length === 0xffffffff || offset === 0xffffffff || length > CENTRAL_MAX || offset + length > tailAt + end) return { unread: true }
    const central = await readAt(handle, offset, length)
    const entries = []
    for (let at = 0; entries.length < count && at + 46 <= central.length;) {
      if (central.readUInt32LE(at) !== CENTRAL) return { unread: true }
      const nameLength = central.readUInt16LE(at + 28)
      const extra = central.readUInt16LE(at + 30)
      const comment = central.readUInt16LE(at + 32)
      entries.push({
        name: central.toString('utf8', at + 46, at + 46 + nameLength),
        method: central.readUInt16LE(at + 10),
        packed: central.readUInt32LE(at + 20),
        size: central.readUInt32LE(at + 24),
        offset: central.readUInt32LE(at + 42),
      })
      at += 46 + nameLength + extra + comment
    }
    return entries.length === count ? { entries } : { unread: true }
  } catch {
    return { unread: true }
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** One part of a zip as text; undefined when it cannot be read. */
export async function zipText(path, entry, io = realIo, max = PART_MAX) {
  if (entry === undefined || entry.size > max || entry.packed > max) return undefined
  let handle
  try {
    handle = await io.open(path, 'r')
    const head = await readAt(handle, entry.offset, 30)
    if (head.length < 30 || head.readUInt32LE(0) !== LOCAL) return undefined
    const start = entry.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28)
    const data = await readAt(handle, start, entry.packed)
    if (entry.method === 0) return data.toString('utf8')
    // The size the directory gives may lie: the output itself is held to `max` (past it, an error).
    if (entry.method === 8) return inflateRawSync(data, { maxOutputLength: max }).toString('utf8')
    return undefined
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => {})
  }
}

const OFFICE = {
  '.pptx': { main: 'ppt/presentation.xml', list: 'sldIdLst', item: 'sldId', type: /ContentType="application\/vnd\.openxmlformats-officedocument\.presentationml\.slide\+xml"/g, part: /^ppt\/slides\/slide\d+\.xml$/, unit: ['slide', 'slides'], app: 'PowerPoint' },
  '.xlsx': { main: 'xl/workbook.xml', list: 'sheets', item: 'sheet', type: /ContentType="application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.worksheet\+xml"/g, part: /^xl\/worksheets\/sheet\d+\.xml$/, unit: ['sheet', 'sheets'], app: 'Excel' },
  '.docx': { app: 'Word' },
}

// XML read in linear time: no regular expression with a lazy body runs over a part (a few MB of
// `<!--` made one run for seconds, past the timeout, with nothing able to stop it).

/** `xml` without its comments and CDATA sections; an unclosed one drops the rest. Pure. */
export function withoutComments(xml) {
  const marks = [['<!--', '-->'], ['<![CDATA[', ']]>']]
  const next = marks.map(([open]) => xml.indexOf(open))
  let out = ''
  let at = 0
  for (;;) {
    for (const [index, [open]] of marks.entries()) if (next[index] !== -1 && next[index] < at) next[index] = xml.indexOf(open, at)
    const live = next.map((position, index) => [position, index]).filter(([position]) => position !== -1).sort((a, b) => a[0] - b[0])[0]
    if (live === undefined) return out + xml.slice(at)
    const [start, index] = live
    out += xml.slice(at, start)
    const end = xml.indexOf(marks[index][1], start + marks[index][0].length)
    if (end === -1) return out
    at = end + marks[index][1].length
  }
}

// Where a tag `name` (with any prefix) starts at `at` in `xml`: the prefix, or undefined.
function tagAt(xml, at, name) {
  // Only the few characters before it are looked at: a search back to the start would make a
  // part with no '<' quadratic.
  const from = Math.max(0, at - 34)
  const lt = from + xml.slice(from, at).lastIndexOf('<')
  if (lt < from) return undefined
  const head = xml.slice(lt + 1, at)
  if (!/^(?:\w{1,32}:)?$/.test(head)) return undefined
  const after = xml[at + name.length] ?? ''
  return after === '>' || after === '/' || /\s/.test(after) ? head : undefined
}

/** The body of the first `<name>` element (any prefix): '' when empty or unclosed, undefined when none. Pure. */
export function firstElement(xml, name) {
  for (let at = xml.indexOf(name); at !== -1; at = xml.indexOf(name, at + name.length)) {
    const head = tagAt(xml, at, name)
    if (head === undefined) continue
    const gt = xml.indexOf('>', at)
    if (gt === -1 || xml[gt - 1] === '/') return ''
    const close = xml.indexOf(`</${head}${name}>`, gt)
    return close === -1 ? '' : xml.slice(gt + 1, close)
  }
  return undefined
}

/** How many `<name …>` elements (any prefix) `xml` holds. Pure. */
export function countElements(xml, name) {
  let count = 0
  for (let at = xml.indexOf(name); at !== -1; at = xml.indexOf(name, at + name.length)) if (tagAt(xml, at, name) !== undefined) count += 1
  return count
}

/**
 * What an Office file holds, as far as its zip tells: { count, unit } of slides or sheets;
 * { notZip: app } or { legacy: app } for a file that is no Office Open XML package; {} when
 * there is nothing to say (a .docx, parts it cannot count, a file it did not read);
 * undefined for other kinds.
 */
export async function officeOf(path, io = realIo) {
  const kind = OFFICE[extname(path).toLowerCase()]
  if (kind === undefined) return undefined
  const zip = await zipEntries(path, io)
  if (zip.legacy) return { legacy: kind.app }
  if (zip.notZip) return { notZip: kind.app }
  if (zip.entries === undefined || kind.item === undefined) return {}
  const { entries } = zip
  const said = count => (count > 0 ? { count, unit: kind.unit[count === 1 ? 0 : 1] } : {})
  // The main part: only its first list counts (a deck's sections, in p14:sectionLst, list the
  // same slides again), and what it says stands. One that is there but cannot be read (over
  // XML_MAX, whatever size the directory gives) leaves nothing to say: no other count stands in.
  const mainEntry = entries.find(entry => entry.name === kind.main)
  if (mainEntry !== undefined) {
    const main = await zipText(path, mainEntry, io, XML_MAX)
    return main === undefined ? {} : said(countElements(firstElement(withoutComments(main), kind.list) ?? '', kind.item))
  }
  const types = await zipText(path, entries.find(entry => entry.name === '[Content_Types].xml'), io, XML_MAX)
  return said((types === undefined ? 0 : [...types.matchAll(kind.type)].length) || entries.filter(entry => kind.part.test(entry.name)).length)
}

// ---------------------------------------------------------------------------

// The home folders: the one the environment gives and the account's own (with no HOME, or HOME
// set to /, only the account's), each also under /System/Volumes/Data (macOS's firmlink). Only
// as written: a home folder that is itself a link is not followed to its real path.
function homesOf() {
  const account = (() => {
    try {
      return userInfo().homedir
    } catch {
      return undefined
    }
  })()
  const given = homedir()
  const homes = [given, account].filter(home => typeof home === 'string' && home !== '' && resolve(home) !== resolve('/')).map(home => resolve(home))
  const DATA = '/System/Volumes/Data'
  return [...new Set(homes.flatMap(home => (within(home, DATA) && home !== DATA ? [home, home.slice(DATA.length)] : [home, join(DATA, home)])))]
}

const stopIf = (signal) => {
  if (signal?.aborted) throw signal.reason ?? new Error('aborted')
}

/**
 * The files of a row on disk, inside `folders` (its working folders) only.
 * `texts`: { handed, doneWhen, result }. `wrote`: absolute paths the host saw its tool calls write.
 * `since` / `until`: when the row ran (ms; with `since` undefined no time is said and no folder
 * scanned). `signal`: once it aborts, what was seen so far comes back. `io`: the file system
 * calls (tests count them). Returns [{ rel, root?, how, size?, folder?, mtimeMs, fresh?, later?, office? }],
 * `root` the working folder it is in when that is not the first.
 */
export async function diskOf({ folders = [], texts = {}, wrote = [], since, until, signal, io = realIo } = {}) {
  // In a home folder, under one of the folders macOS guards: path and home both folded (APFS
  // ignores case: /users/ALICE/documents is /Users/alice/Documents), whatever the working folder
  // is (the home folder, or one above it such as /Users).
  const homeKeys = homesOf().map(fold)
  const isGuarded = (path) => {
    const key = fold(path)
    return homeKeys.some(homeKey => within(key, homeKey) && key !== homeKey && GUARDED.has(relative(homeKey, key).split(sep)[0]))
  }
  const found = new Map()
  const timed = Number.isFinite(since)
  const shown = () => [
    ...[...found.values()].filter(file => file.how === 'named').sort((a, b) => Number(b.fresh === true) - Number(a.fresh === true)).slice(0, NAMED_SHOWN),
    ...[...found.values()].filter(file => file.how !== 'named').sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, DISK_SHOWN),
  ]
  const out = files => files.map(({ real, ...file }) => file)
  let pairs = []
  try {
    for (const folder of [...new Set(folders.filter(folder => !folderRefused(folder) && isAbsolute(folder)).map(folder => resolve(folder)))]) {
      stopIf(signal)
      const real = await io.realpath(folder).catch(() => undefined)
      if (real !== undefined) pairs.push({ given: folder, real, guarded: isGuarded(folder) || isGuarded(real) })
    }
    if (pairs.length === 0) return []
    const roots = [...new Set(pairs.map(pair => pair.real))]
    // The working folder that holds it most closely (one may lie inside another).
    const inside = real => roots.filter(root => within(real, root)).sort((a, b) => b.length - a.length)[0]
    // The working folder a path as written lies in, decided before anything is looked at; not
    // the home folder's guarded folders, unless the working folder itself is in one.
    const pairOf = (path) => {
      let pair
      let best = -1
      for (const entry of pairs) {
        for (const base of [entry.real, entry.given]) {
          if (within(path, base) && base.length > best) {
            pair = entry
            best = base.length
          }
        }
      }
      if (pair === undefined) return undefined
      // The same path in the working folder's other spelling (a Mac's /var/… is /private/var/…; a home
      // reached through a link): guarded in either is guarded. Nothing outside is looked at for it.
      const other = within(path, pair.real) ? join(pair.given, relative(pair.real, path)) : join(pair.real, relative(pair.given, path))
      return !pair.guarded && (isGuarded(path) || isGuarded(other)) ? undefined : pair
    }
    const baseOf = (pair, path) => (within(path, pair.real) ? pair.real : pair.given)
    // Its path in the working folder it was found from (else the closest that holds it); which
    // working folder, when it is not the first.
    const relOf = (real, from) => {
      const root = from !== undefined && within(real, from) ? from : inside(real)
      if (root === undefined) return {}
      return { rel: relative(root, real).split(sep).join('/') || basename(real), ...(root !== roots[0] ? { root } : {}) }
    }
    const fresh = mtimeMs => mtimeMs >= since - SLACK_MS
    const after = mtimeMs => Number.isFinite(until) && mtimeMs > until + SLACK_MS

    // A path inside a working folder, links followed one at a time while they stay inside.
    async function realIn(path) {
      if (byInode(path)) return undefined
      let pair = pairOf(path)
      if (pair === undefined) return undefined
      let at = pair.real
      const queue = relative(baseOf(pair, path), path).split(sep)
      for (let hops = 0; queue.length > 0;) {
        stopIf(signal)
        const part = queue.shift()
        if (part === '' || part === '.') continue
        if (part === '..') {
          at = dirname(at)
          if (pairOf(at) === undefined) return undefined
          continue
        }
        const next = join(at, part)
        if (pairOf(next) === undefined) return undefined
        const info = await io.lstat(next).catch(() => undefined)
        if (info === undefined) return undefined
        if (!info.isSymbolicLink()) {
          at = next
          continue
        }
        if ((hops += 1) > LINK_HOPS) return undefined
        const link = await io.readlink(next).catch(() => undefined)
        if (link === undefined || textRefused(link)) return undefined
        const target = resolve(at, link)
        if (byInode(target)) return undefined
        pair = pairOf(target)
        if (pair === undefined) return undefined
        at = pair.real
        queue.unshift(...relative(baseOf(pair, target), target).split(sep))
      }
      return inside(at) === undefined ? undefined : at
    }
    // A path as written, from each working folder: { real, from } (the working folder a relative
    // path was found from), or undefined.
    async function find(path) {
      if (textRefused(path)) return undefined
      const expanded = expandHome(path)
      const candidates = isAbsolute(expanded) ? [{ path: resolve(expanded) }] : roots.map(root => ({ path: resolve(root, expanded), from: root }))
      for (const candidate of candidates.filter(entry => pairOf(entry.path) !== undefined)) {
        const real = await realIn(candidate.path)
        if (real !== undefined) return { real, from: candidate.from }
      }
      return undefined
    }
    async function look(real, how, from) {
      if (real === undefined || found.has(real)) return
      const info = await io.stat(real).catch(() => undefined)
      if (info === undefined || (!info.isFile() && !info.isDirectory())) return
      found.set(real, {
        real, ...relOf(real, from), how, mtimeMs: info.mtimeMs, ...(info.isDirectory() ? { folder: true } : { size: info.size }),
        ...(timed ? { fresh: fresh(info.mtimeMs), ...(after(info.mtimeMs) ? { later: true } : {}) } : {}),
      })
    }

    // The words, read once: the ask and done_when (their folders are scanned), the result.
    const asked = namedIn([texts.handed ?? '', texts.doneWhen ?? ''].join('\n'))
    const said = namedIn(texts.result ?? '')
    // 1. Named files, at the path as written.
    for (const path of new Set([...asked.paths, ...said.paths])) {
      stopIf(signal)
      const at = await find(path)
      if (at !== undefined) await look(at.real, 'named', at.from)
    }
    // 2. What the host saw its tool calls write.
    for (const path of wrote) {
      stopIf(signal)
      if (typeof path !== 'string' || !isAbsolute(path) || folderRefused(path) || !DELIVERABLE.has(extname(path).toLowerCase()) || !forUser(path)) continue
      await look(await realIn(resolve(path)), 'wrote')
    }
    // 3. Deliverables changed while it ran in the folders its ask or done_when names (never the
    // whole working folder: other members may share it), newest first.
    if (timed) {
      const told = []
      for (const name of asked.folders) {
        stopIf(signal)
        const real = (await find(name))?.real
        if (real === undefined || told.includes(real) || roots.includes(real)) continue
        if ((await io.stat(real).catch(() => undefined))?.isDirectory()) told.push(real)
      }
      for (const dir of told) {
        stopIf(signal)
        const entries = (await io.readdir(dir, { withFileTypes: true }).catch(() => [])).slice(0, READDIR_MAX)
        const changed = []
        for (const entry of entries) {
          stopIf(signal)
          if (entry.name.startsWith('.') || !DELIVERABLE.has(extname(entry.name).toLowerCase()) || !entry.isFile()) continue
          const real = await realIn(join(dir, entry.name))
          if (real === undefined || found.has(real)) continue
          const info = await io.stat(real).catch(() => undefined)
          if (info?.isFile() && fresh(info.mtimeMs) && !after(info.mtimeMs)) changed.push({ real, mtimeMs: info.mtimeMs })
        }
        changed.sort((a, b) => b.mtimeMs - a.mtimeMs)
        for (const { real } of changed.slice(0, LISTED_MAX)) await look(real, 'scanned')
      }
    }
    const files = shown()
    for (const file of files) {
      stopIf(signal)
      if (file.folder !== true) {
        const office = await officeOf(file.real, io)
        if (office !== undefined) file.office = office
      }
    }
    return out(files)
  } catch (error) {
    // Stopped or out of time: what it saw so far.
    if (signal?.aborted) return out(shown())
    throw error
  }
}

/** The check's line for one file `diskOf` found. Pure. */
export function diskLine(file) {
  const office = file.office ?? {}
  const app = name => `${/^[AEIOU]/.test(name) ? 'an' : 'a'} ${name}`
  const holds = office.notZip ? `, which does not read as ${app(office.notZip)} file (Qiao found no zip package in it)` : office.legacy ? ', which is not an Office Open XML package (encrypted, or an older format)' : office.count !== undefined ? `, ${office.count} ${office.unit}` : ''
  const what = file.folder ? ', a folder' : `, ${sizeText(file.size)}`
  const when = file.fresh === undefined ? '' : !file.fresh ? ', last changed before this part started (Qiao cannot tell it was changed in this part)' : file.later ? ', last changed after this part ended (Qiao cannot tell whether this part changed it)' : ', changed while this part ran (Qiao cannot tell who changed it)'
  const where = [
    file.root !== undefined ? ` (in the working folder ${nameText(file.root)})` : '',
    file.how === 'scanned' ? ' (in a folder its words name; the file itself is not named)' : file.how === 'wrote' ? ' (a path in this part\'s own write or shell calls)' : '',
  ].join('')
  return `Qiao saw on disk: ${nameText(file.rel)}${where}${what}${holds}${when}.`
}

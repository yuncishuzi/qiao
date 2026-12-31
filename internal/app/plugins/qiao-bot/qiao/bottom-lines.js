// What a Bot's shell command does past the user's workspace that the host must ask about first (kb rule-packs
// design §20.2-7…10, 2026-12-12; the second 远山 export). Pure readers; qiao/outward.js asks on its card at the
// place of F8 (closing the user's documents), light framework on only.
//
// - 7, writes over the network from a script: 甲's 云舒 ran node scripts in pwsh against the 远山 board's API,
//   wrote 1 over four text cells and deleted dozens of logs with delLog; no gate saw it. A command, or a script
//   file it runs (and the local modules it pulls in), with an address that is not this computer (127.x, localhost,
//   ::1 as written: never a DNS answer) nor Qiao's own (the knowledge base, qiao.bot) together with a write
//   method (fetch / axios / https.request with POST / PUT / PATCH / DELETE, Invoke-RestMethod -Method Post,
//   curl -X POST / -d / -F, requests.post …) is an outward action. A read (GET, curl with no write option) is not.
//   A DELETE, or an address whose path deletes (/delLog, /remove), is a delete. Every network write asks each time
//   and is never kept (review 12-12, sixth round: which endpoint a script writes to cannot be read reliably).
// - 8, deletes past the workspace: 甲's NAS tidy lost three things for good (no recycle bin on a share). Deleting
//   a file or folder outside the Session's folder and the team's (a share \\NAS\x too), emptying one, and a
//   Move-Item -Force / mv onto a file that is there: a card every time, a folder granted for writing (F9) too.
// - 9, a wider reach than asked: 甲's 小巧 moved 681 files across a 35 000-file share after one sorting rule.
//   Over 50 files moved or renamed outside the workspace in one turn, or a recursive listing of a folder the user
//   did not name piped into Move-Item (the count cannot be read), when the user's words have no 全部 / 所有 /
//   整个: a card with the range. A shape it cannot read is let through.
// - 10, keys and screenshots on the user's screen: 乙's 杨工 ran SendKeys and CopyFromScreen over the user's
//   open quote sheet for a screenshot with a title bar. SendKeys, keybd_event, SetForegroundWindow,
//   CopyFromScreen, screencapture: a card that says so.
// Read from the command's plain words, one wrapper deep (cmd /c, pwsh -c, bash -c, sudo, xargs); commands that only
// read (grep, cat, Get-Content …) are not judged. What it still cannot read is listed in the tests (bottom-line-acme2).
import { homedir, tmpdir } from 'node:os'
import { posix, win32 } from 'node:path'
import { normalPath, within } from './grants.js'

// ── 7: network writes ──────────────────────────────────────────────────────────────────────────────
// Each address is judged on its own (review 12-12): one of this computer's or Qiao's in a script lets nothing else
// through, and an address in a comment exempts nothing. The host is the one a URL parser reads (`evil.com#.qiao.bot`
// and `127.0.0.1:1@evil.com` are evil.com).
const URL_RE = /\bhttps?:\/\/[^\s'"`<>()\\,;|{}]+/gi
/** Hosts Qiao itself serves (the knowledge base's own upload address is on its base host, added by the caller). */
export const OWN_HOSTS = ['qiao.bot', 'qiao.iyunci.cn', 'kb.iyunci.cn']
/** This computer, by how the address is written (never by what a name resolves to). Pure. */
export const isLocalHost = (host) => {
  const name = String(host ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  return name === 'localhost' || name === '::1' || name === '0.0.0.0' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name) || /^::ffff:127\./.test(name)
}
const ownHost = (host, own) => own.some(item => { const one = String(item).toLowerCase(); return host === one || host.endsWith(`.${one}`) })
/** The host a URL parser reads from an address as written, '?' when it cannot (a placeholder in it). Pure. */
export function hostOf(address) {
  if (/\$\{|\{\{|%\w+%|\$[A-Za-z_]/.test(String(address).split('/').slice(0, 3).join('/'))) return '?'
  try { return new URL(String(address)).hostname.toLowerCase().replace(/\.$/, '') || '?' } catch { return '?' }
}
/** The addresses a text names: [{ host, path, at }]. Pure. */
export function urlsIn(text) {
  const out = []
  for (const match of String(text ?? '').matchAll(URL_RE)) {
    const host = hostOf(match[0])
    let path = ''
    try { path = host === '?' ? '' : new URL(match[0]).pathname } catch { path = '' }
    out.push({ host, path, at: match.index })
  }
  return out
}
// Where a write is asked for: each rule gives a place in the text and a method.
const WRITE_RULES = [
  { re: /\bmethod\s*[:=]\s*['"`]?(post|put|patch|delete)\b/gi },
  { re: /-Method\s*[:\s]\s*['"]?(post|put|patch|delete)\b/gi },
  // irm / iwr take -Me, -Meth … for -Method.
  { re: /\b(?:Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\b[^\n]*?\s-Me\w*\s*[:\s]\s*['"]?(post|put|patch|delete)\b/gi },
  { re: /\bHttpMethod\]?::(post|put|patch|delete)\b/gi },
  { re: /\b(?:requests|httpx|aiohttp|session|sess|client|axios|got|ky|superagent|needle|http|https)\.(post|put|patch|delete)\s*\(/gi },
  // Any object's .post( / .put( / .patch( / .delete( with an address-like first argument (a string, or a name then , or +).
  { re: /\.(post|put|patch|delete)\s*\(\s*(?:['"`]|[A-Za-z_$][\w$.]*\s*[,+])/g },
  { re: /\.request\s*\(\s*['"](post|put|patch|delete)['"]/gi },
  // requests.request(m, u) / httpx.request(m, u) with the method in a name.
  { re: /\b(?:requests|httpx|session|sess|client|http|https)\.request\s*\(\s*(?!['"`]|\{)[A-Za-z_$]/g, method: '?' },
  // PowerShell: -CustomMethod X, -Method $m.
  { re: /-CustomMethod\s*[:\s]\s*['"]?(?!get\b|head\b|options\b)([A-Za-z$][\w$]*)/gi, method: '?' },
  { re: /\b(?:Invoke-RestMethod|Invoke-WebRequest|irm|iwr)\b[^\n]*?\s-Me\w*\s*[:\s]\s*\$/gi, method: '?' },
  { re: /\.open\s*\(\s*['"](post|put|patch|delete)['"]/gi },
  { re: /\.(post|put|patch|delete)Async\s*\(/gi },
  { re: /\bWebClient\b[\s\S]{0,400}?\.Upload(?:String|Data|File|Values)(?:Async)?\s*\(/gi, method: 'POST' },
  { re: /\burlopen\s*\([^)\n]*?(?:\bdata\s*=|,\s*[^)\s])/g, method: 'POST' },
  { re: /\burllib\.request\.Request\s*\([^)\n]*?\bdata\s*=/g, method: 'POST' },
  { re: /\bwget\b[^\n;|&]*?(?:--post-data|--post-file|--method[=\s]+(post|put|patch|delete))/gi, method: 'POST' },
]
const CURL_CALL = /\bcurl(?:\.exe)?\b[^\n;|&]*/gi
const CURL_WRITE = /\s-[a-zA-Z]*X\s*['"]?(post|put|patch|delete)\b|\s--request[=\s]+['"]?(post|put|patch|delete)\b|\s(-[a-zA-Z]*d|--data(?:-[a-z]+)?|-F|--form(?:-string)?|-T|--upload-file|--json)(?=[\s=@'"]|$)|\s(-[a-zA-Z]*X\s*['"]?\$|--request[=\s]+['"]?\$|-[dFT][^\s-])/i
const GH_API = /\bgh\s+api\b[^\n;|&]*/g
const GH_WRITE = /\s(?:-X|--method)[\s=]*['"]?(post|put|patch|delete)\b|\s(-f|-F|--field|--raw-field|--input)(?=[\s=])/i
// Deleting, by the words of the address, the call or its body (review 12-12): del / delete / remove / destroy /
// purge / batchDelete, GraphQL's delete… fields, action: 'delete'.
// The words that make a network write a delete (kind B), as whole words of a path or key split at camelCase,
// separators and digits: bulkDelete, del_log, /logs:batchRemove, {op:'delete'} — not delivery or model. A delete
// under a name this misses still asks (every network write asks each time, review 12-12 sixth round).
const DELETE_TOKENS = new Set(['del', 'dels', 'delete', 'deletes', 'deleted', 'remove', 'removes', 'rm', 'clear', 'wipe', 'drop', 'purge', 'destroy', 'erase', 'trash', 'unlink', 'truncate'])
const DELETE_WORD = { test: text => String(text ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).some(word => DELETE_TOKENS.has(word)) }
// The words a write's surroundings carry: quoted strings and keys (a body's keys and values).
const quotedWords = text => [...String(text ?? '').matchAll(/(['"`])((?:(?!\1)[^\n]){0,200})\1|([A-Za-z_][\w-]*)\s*:/g)].map(match => match[2] ?? match[3] ?? '')
// Comments out: an address in one exempts nothing (review 12-12).
const uncommented = text => String(text).split('\n').filter(line => !/^\s*(?:\/\/|#|<#|\/\*|\*|REM\b|::)/i.test(line)).map(line => line.replace(/\s(?:\/\/|#)\s.*$/, '')).join('\n')
const lineWindow = (text, at, before = 6, after = 3) => {
  const lines = text.split('\n')
  let line = 0
  for (let seen = 0; line < lines.length && seen + lines[line].length < at; line += 1) seen += lines[line].length + 1
  return lines.slice(Math.max(0, line - before), line + after + 1).join('\n')
}

/**
 * A write over the network in `text` (a command and the scripts it runs): { hosts, methods, del, fields, paths } with
 * the hosts that are neither this computer nor Qiao's own ('?' for a write whose address it cannot read), or
 * undefined. Each write is judged by the addresses near it (or a name holding one); a write whose address it cannot
 * read counts only when the text names some absolute address: a text with relative addresses only is let through on
 * purpose (a test's client, a server's routes). Pure.
 */
export function netWrite(text, { own = [] } = {}) {
  // Continued lines as one (a shell's \ or PowerShell's ` at the end).
  const body = String(text ?? '').replace(/[\\`]\r?\n/g, ' ')
  if (body === '') return undefined
  const owned = [...OWN_HOSTS, ...own].map(item => String(item).toLowerCase()).filter(Boolean)
  const away = host => host === '?' || (!isLocalHost(host) && !ownHost(host, owned))
  // Names that hold an address: BASE = 'https://…', base_url: "http://…".
  const named = new Map()
  for (const match of uncommented(body).matchAll(/\b([A-Za-z_$][\w$]*)\s*[:=]\s*[rfbu]?['"`](https?:\/\/[^'"`\s]+)/g)) named.set(match[1], hostOf(match[2]))
  const sites = []
  const site = (at, method, near, path, literal = true) => {
    const window = typeof near === 'string' ? near : lineWindow(body, at)
    const found = Array.isArray(near) ? { hosts: near, source: true } : hostsNear(window)
    sites.push({ at, method: String(method).toUpperCase(), hosts: found.hosts, source: found.source, path: path ?? pathNear(window), window, literal: literal && (typeof near === 'string' || near === undefined) })
  }
  // The hosts a write goes to, read near it: addresses, names holding one, a hostname / host option. A place the
  // address comes from that it cannot read (an environment variable, ${…}, a name built up) is '?' (review 12-12).
  const hostsNear = (given) => {
    const window = uncommented(given)
    const hosts = urlsIn(window).map(url => url.host)
    for (const [name, host] of named) if (new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(window)) hosts.push(host)
    for (const match of window.matchAll(/\b(?:hostname|host)\s*[:=]\s*['"`]([A-Za-z0-9.[\]:-]+)['"`]/g)) hosts.push(match[1].toLowerCase().replace(/:\d+$/, ''))
    for (const match of window.matchAll(/\bHTTPS?Connection\s*\(\s*['"]([A-Za-z0-9.[\]:-]+)['"]/g)) hosts.push(match[1].toLowerCase().replace(/:\d+$/, ''))
    const unread = /\$env:\w+|process\.env\b|os\.environ|os\.getenv|\bgetenv\s*\(|\$\{[^}]+\}|%\w+%|\b(?:hostname|host|url|uri|base_?url|endpoint)\s*[:=]\s*(?!['"`])[A-Za-z_$]/i.test(window)
    return { hosts: hosts.length > 0 ? [...new Set(hosts)] : ['?'], source: hosts.length > 0 || unread }
  }
  // The path a write goes to, read near it: an address's, a path option's, a string that looks like one.
  const pathNear = (given) => {
    const window = uncommented(given)
    const url = urlsIn(window).find(one => one.host !== '?' && one.path !== '' && one.path !== '/')
    if (url !== undefined) return url.path
    return (/\bpath\s*[:=]\s*['"`](\/[^'"`\s]*)/.exec(window) ?? /['"`](\/[A-Za-z][\w\-/.{}]*)/.exec(window) ?? [])[1]
  }
  // A method in a name (method: m): the methods the text spells out (review 12-12).
  const spelled = [...new Set([...body.matchAll(/['"`](POST|PUT|PATCH|DELETE)['"`]/g)].map(match => match[1]))]
  // requests.Session() / httpx.Client() / aiohttp.ClientSession() objects: any .post / .put / .patch / .delete call on them.
  const clients = new Set()
  for (const match of body.matchAll(/\b([A-Za-z_]\w*)\s*=\s*(?:requests\.Session|requests\.session|httpx\.(?:Async)?Client|aiohttp\.ClientSession|urllib3\.PoolManager)\s*\(|(?:requests\.Session|httpx\.(?:Async)?Client|aiohttp\.ClientSession)\s*\([^)]*\)\s+as\s+([A-Za-z_]\w*)/g)) clients.add(match[1] ?? match[2])
  for (const name of clients) for (const match of body.matchAll(new RegExp(`(?<![\\w.])${name}\\.(post|put|patch|delete|request)\\s*\\(`, 'g'))) site(match.index, match[1] === 'request' ? '?' : match[1])
  // A method in a name (method: m, axios({ url, method }), got(u, { method })): spelled ones, else a write whose method it cannot read ('?').
  for (const match of body.matchAll(/\bmethod\s*[:=]\s*(?!['"`])([A-Za-z_$][\w$.]*)|[{,]\s*method\s*(?=[,}])/g)) {
    if (spelled.length > 0) for (const method of spelled) site(match.index, method)
    else site(match.index, '?')
  }
  for (const rule of WRITE_RULES) for (const match of body.matchAll(rule.re)) site(match.index, match[1] ?? rule.method ?? 'POST')
  for (const call of body.matchAll(CURL_CALL)) {
    const found = CURL_WRITE.exec(call[0])
    if (found !== null) site(call.index, found[1] ?? found[2] ?? (found[4] !== undefined ? (/X|request/.test(found[4]) ? '?' : found[4].startsWith('-T') ? 'PUT' : 'POST') : /^-T$|--upload-file/.test(found[3]) ? 'PUT' : 'POST'), call[0])
  }
  for (const call of body.matchAll(GH_API)) {
    const found = GH_WRITE.exec(call[0])
    if (found !== null) site(call.index, found[1] ?? 'POST', ['api.github.com'], ((path) => (path === undefined ? undefined : `/${path.replace(/^\/+/, '')}`))((/\s([\w-]+\/[\w./{}:-]+)/.exec(call[0].replace(/^\bgh\s+api/, '')) ?? [])[1]))
  }
  if (sites.length === 0) return undefined
  // No host anywhere and nothing it comes from (relative paths only): let through (on purpose; tests say so).
  if (urlsIn(body).length === 0 && !sites.some(one => one.source)) return undefined
  const out = sites.filter(one => one.hosts.some(away))
  if (out.length === 0) return undefined
  const hosts = [...new Set(out.flatMap(one => one.hosts.filter(away)))]
  const known = hosts.filter(host => host !== '?')
  const methods = [...new Set(out.map(one => one.method))]
  const paths = [...new Set(out.map(one => one.path).filter(path => typeof path === 'string' && path !== '' && path !== '/').map(path => path.split('?')[0]))]
  // Deleting (review 12-12): the method, or a delete word anywhere in a path, a key or a value near the write.
  const del = methods.includes('DELETE') || paths.some(path => DELETE_WORD.test(path)) || out.some(one => quotedWords(one.window).some(word => DELETE_WORD.test(word)))
  // What a 「执行」 may keep (review 12-12): host + method + path, one per write; none when any write's host or path
  // cannot be read.
  return { hosts: known.length > 0 && !hosts.includes('?') ? known : known.length > 0 ? [...known, '?'] : ['?'], methods, del, fields: netFields(body), paths: paths.slice(0, 4) }
}

// The values a write sends, as far as its words show them (user 12-12: the card lists what would be written).
const FIELD_SKIP = /^(?:method|headers?|content-?type|hostname|host|port|path|url|uri|base|baseurl|timeout|accept|authorization|signal|mode|cache|credentials|redirect|agent|encoding|status|ok|data|body|json|params)$/i
/** Field = value pairs a write sends (object literals, Python dicts, form bodies), at most 8. Pure. */
export function netFields(text) {
  const out = new Map()
  const add = (key, value) => { const name = String(key).trim(); if (name === '' || FIELD_SKIP.test(name) || out.has(name) || out.size >= 8) return; out.set(name, String(value).trim().replace(/^(["'`])([\s\S]*)\1$/, '$2').slice(0, 60)) }
  for (const match of String(text ?? '').matchAll(/(?<=[{,(\s])["']?([A-Za-z_\u4e00-\u9fff][\w\u4e00-\u9fff-]{0,30})["']?\s*[:=]\s*("[^"\n]{0,80}"|'[^'\n]{0,80}'|`[^`\n$]{0,80}`|-?\d+(?:\.\d+)?\b|true\b|false\b|null\b)/g)) add(match[1], match[2])
  for (const match of String(text ?? '').matchAll(/(?:\s-d|--data(?:-raw|-urlencode)?|\s-F|--form)\s+["']?([^"'\s]+)/g)) for (const pair of match[1].split('&')) { const at = pair.indexOf('='); if (at > 0 && !pair.startsWith('{')) add(pair.slice(0, at), pair.slice(at + 1)) }
  return [...out].map(([key, value]) => `${key}=${value}`)
}

// ── 10: keys and screenshots ───────────────────────────────────────────────────────────────────────
const KEYS = /\bSendKeys\b|\bSendWait\s*\(|\bkeybd_event\b|\bSendInput\b|\bSetForegroundWindow\b|\bpyautogui\.(?:press|hotkey|typewrite|write|keyDown|click)\b|System Events"?\s+to\s+(?:keystroke|key code)|\bkeystroke\s+"/i
const SHOT = /\bCopyFromScreen\b|(?:^|[\s;&|(])screencapture(?![\w-])|\bImageGrab\.grab\b|\bpyautogui\.screenshot\b/i
/** Keys pressed or the screen taken on the user's computer: { keys, shot } or undefined. Pure. */
export function screenInput(text) {
  const body = String(text ?? '')
  const keys = KEYS.test(body)
  const shot = SHOT.test(body)
  return keys || shot ? { keys, shot } : undefined
}

// ── Shell words ────────────────────────────────────────────────────────────────────────────────────
/** A command as pipelines of segments of words, quotes kept out of the words: [[[word]]]. Pure. */
// Command substitutions ($(…), `…`, <(…), >(…)), also inside double quotes: what they run is a command of its own
// (review 12-12: `echo $(rm -rf x)` read as an echo). Pure.
export function substitutions(command) {
  const text = String(command ?? '')
  const out = []
  for (let at = 0; at < text.length; at += 1) {
    // Single quotes: nothing runs inside (bash; PowerShell's literal strings too).
    if (text[at] === '\'') { const close = text.indexOf('\'', at + 1); if (close < 0) break; at = close; continue }
    if (text[at] === '`') {
      const close = text.indexOf('`', at + 1)
      if (close < 0) { out.push(text.slice(at + 1)); break }
      out.push(text.slice(at + 1, close))
      at = close
    } else if ((text[at] === '$' || text[at] === '<' || text[at] === '>') && text[at + 1] === '(') {
      let depth = 0
      let end = text.length
      for (let i = at + 1; i < text.length; i += 1) {
        if (text[i] === '(') depth += 1
        else if (text[i] === ')') { depth -= 1; if (depth === 0) { end = i; break } }
      }
      out.push(text.slice(at + 2, end))
    }
  }
  return out.flatMap(one => [one, ...substitutions(one)]).filter(one => one.trim() !== '')
}

/** Whether a quote is left open once comments are set aside: the command cannot be read for sure (review 12-12). Pure. */
export function unbalanced(command, { bash = true } = {}) {
  const text = String(command ?? '')
  let quote = ''
  let start = true
  for (let at = 0; at < text.length; at += 1) {
    const ch = text[at]
    if (quote !== '') { if (bash && quote === '"' && ch === '\\') at += 1; else if (ch === quote) quote = ''; continue }
    if (ch === '#' && start) { const end = text.indexOf('\n', at); if (end < 0) return false; at = end; continue }
    if (bash && ch === '\\' && (text[at + 1] === '"' || text[at + 1] === '\'')) { at += 1; start = false; continue }
    if (ch === '"' || ch === '\'') quote = ch
    start = /\s|[;&|(]/.test(ch)
  }
  return quote !== ''
}

/** Whether a command has a single & outside quotes (runs what comes before in the background). Pure. */
export function backgrounds(command) {
  const text = String(command ?? '')
  let quote = ''
  for (let at = 0; at < text.length; at += 1) {
    const ch = text[at]
    if (quote !== '') { if (ch === quote) quote = ''; continue }
    if (ch === '"' || ch === '\'') quote = ch
    else if (ch === '&' && text[at - 1] !== '&' && text[at + 1] !== '&' && text[at - 1] !== '>' && text[at + 1] !== '>' && text[at - 1] !== '|') return true
  }
  return false
}

// Two readings of quotes (review 12-12): `bash` — \" and \\ inside double quotes are escapes; else PowerShell's
// (a \ is a path's). `single`: ' quotes (not in cmd). The gate reads a command both ways (readOnly, pastWorkspace).
export function pipelines(command, { comments = true, bash = false, single = true } = {}) {
  // Substitutions are walked as lines of their own after the command.
  const text = [String(command ?? ''), ...substitutions(command)].join('\n').replace(/[\\`]\r?\n/g, ' ')
  const lines = []
  let line = [[]]
  let word = ''
  let quoted = false
  const endWord = () => { if (word !== '' || quoted) line.at(-1).push(word); word = ''; quoted = false }
  const endSegment = () => { endWord(); line.push([]) }
  const endLine = () => { endWord(); const kept = line.filter(segment => segment.length > 0); if (kept.length > 0) lines.push(kept); line = [[]] }
  for (let at = 0; at < text.length; at += 1) {
    const ch = text[at]
    // A comment (# at a word's start) runs to the end of its line (review 12-12: "# it's fine" opened a quote).
    if (comments && ch === '#' && word === '' && !quoted) { const end = text.indexOf('\n', at); at = (end < 0 ? text.length : end) - 1; continue }
    // \' and \" outside quotes are the character itself (bash).
    if (bash && ch === '\\' && (text[at + 1] === '"' || text[at + 1] === '\'')) { word += text[at + 1]; at += 1; continue }
    if (ch === '\'' && !single) { word += ch; continue }
    if (ch === '"' && bash) {
      let end = at + 1
      let inside = ''
      while (end < text.length && text[end] !== '"') { if (text[end] === '\\' && (text[end + 1] === '"' || text[end + 1] === '\\')) { inside += text[end + 1]; end += 2 } else { inside += text[end]; end += 1 } }
      if (end >= text.length) { word += ch; continue }
      word += inside
      quoted = true
      at = end
      continue
    }
    if (ch === '"' || ch === '\'') {
      const close = text.indexOf(ch, at + 1)
      // A quote never closed (an apostrophe in a heredoc's text): the character itself, the rest read on.
      if (close < 0) { word += ch; continue }
      word += text.slice(at + 1, close)
      quoted = true
      at = close
    } else if (ch === '\n' || ch === ';') endLine()
    else if (ch === '&' && text[at + 1] === '&') { endLine(); at += 1 }
    // A single & runs what comes before in the background and goes on (review 12-12): a new line. Not in >&, &>, 2>&1.
    else if (ch === '&' && text[at - 1] !== '>' && text[at + 1] !== '>') endLine()
    else if (ch === '|' && text[at + 1] === '|') { endLine(); at += 1 }
    else if (ch === '|') endSegment()
    else if (ch === '>') {
      // A redirection is a word of its own, glued or not (cat a>/etc/x, &>x, 1>>x): "2>", ">>", "&>" (review 12-12).
      const prefix = /^(?:\d|&|\*)$/.test(word) && !quoted ? word : ''
      if (prefix === '') endWord()
      else word = ''
      const twice = text[at + 1] === '>'
      line.at(-1).push(`${prefix}>${twice ? '>' : ''}`)
      if (twice) at += 1
    }
    else if (/\s/.test(ch)) endWord()
    else word += ch
  }
  endLine()
  return lines
}
const verbOf = word => String(word ?? '').toLowerCase().replace(/^.*[\\/]/, '').replace(/\.exe$/, '')
const CD = new Set(['cd', 'set-location', 'sl', 'pushd', 'chdir', 'push-location'])
// Options of a prefix that take the next word as their value.
const PREFIX_VALUES = { exec: /^-a$/, timeout: /^(?:-[sk]|--(?:signal|kill-after))$/, sudo: /^(?:-[ugUtCDhpRrT]|--(?:user|group|other-user|type|role|chdir|host|prompt|close-from))$/, doas: /^-[uC]$/, nice: /^(?:-n|--adjustment)$/, env: /^(?:-[uCS]|--(?:unset|chdir|split-string))$/, time: /^-[fo]$/ }
const LOSE_VERBS = new Set(['popd', 'pop-location', 'eval', 'source', '.', 'invoke-expression', 'iex'])
const CMD_FLAG = /^\/[a-z?]{1,4}(?::\S*)?$/i
const DELETE_VERBS = new Set(['rm', 'rmdir', 'rd', 'del', 'erase', 'remove-item', 'ri', 'unlink', 'shred', 'trash-put'])
const MOVE_VERBS = new Set(['mv', 'move', 'move-item', 'mi'])
const RENAME_VERBS = new Set(['rename-item', 'rni', 'ren', 'rename'])
const LIST_VERBS = new Set(['get-childitem', 'gci', 'ls', 'dir', 'find'])
// Commands that only read (review 12-12): delete or write words in their arguments are a search, not an act.
const READ_ONLY = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'findstr', 'select-string', 'sls', 'cat', 'type', 'get-content', 'gc', 'less', 'more', 'head', 'tail', 'wc', 'echo', 'write-host', 'write-output', 'printf', 'sort', 'uniq', 'jq', 'diff', 'git', 'ls', 'dir', 'get-childitem', 'gci', 'tree', 'stat', 'file', 'which', 'where', 'get-command', 'test-path', 'measure-object', 'format-table', 'ft', 'out-null', 'out-host', 'select-object', 'select', 'where-object', 'out-string', 'cut', 'awk', 'sed'])
// Wrappers whose rest is the command: sudo rm …, nohup …, env A=1 …
const PREFIXES = new Set(['sudo', 'doas', 'nohup', 'time', 'env', 'nice', 'command', 'exec', 'builtin', 'timeout'])
// Delete calls in code (one-liners and scripts): Python, Node, .NET, PowerShell blocks.
const DELETE_CALL = /\bunlink\b|\bosascript\b[^\n]*\bdelete\b|\.Delete\s*\(|\bRemove-Item\b|\[(?:System\.)?IO\.(?:File|Directory)\]::Delete\s*\(|\bos\.(?:remove|unlink|rmdir|removedirs)\s*\(|\bshutil\.rmtree\s*\(|\.unlink\s*\(|\.rmdir\s*\(|\bfs(?:\.promises)?\.(?:rmSync|unlinkSync|rmdirSync|rm|unlink|rmdir)\s*\(|\b(?:rmSync|unlinkSync|rmdirSync)\s*\(|\brimraf\b|\bsend2trash\b/g
const CODE_DELETE = new RegExp(DELETE_CALL.source.replace('\\bRemove-Item\\b|', ''), 'g')
const MOVE_CALL = /\bMove-Item\b|\bRename-Item\b|\.MoveTo\s*\(|\bshutil\.move\s*\(|\bos\.(?:rename|replace)\s*\(|\bfs\.(?:renameSync|rename)\s*\(/i
const LINK = /\bln\s+-\w*s|\bmklink\b|-ItemType\s+['"]?(?:SymbolicLink|Junction)/i
const ALL_WORDS = /全部|所有|整个|\ball\b|everything|whole/i

/** A word as a path: { key (normalPath's form; a share as //server/share/…), path (to look at on disk) }, or undefined. */
export function pathOf(word, cwd, home = homedir()) {
  let raw = String(word ?? '').trim()
  if (raw === '' || /^[a-z][\w+.-]*:\/\//i.test(raw)) return undefined
  // -Path:X, -LiteralPath:X
  raw = raw.replace(/^-(?:path|literalpath|destination):/i, '')
  if (raw.startsWith('-')) return undefined
  raw = raw.replace(/^Microsoft\.PowerShell\.Core\\FileSystem::/i, '')
  // Device prefixes (review 12-12): \\?\UNC\srv\share → \\srv\share; \\?\D:\x, \\.\D:\x → D:\x.
  raw = raw.replace(/^(?:\\\\|\/\/)[?.][\\/]UNC[\\/]/i, '\\\\').replace(/^(?:\\\\|\/\/)[?.][\\/](?=[A-Za-z]:)/, '')
  raw = raw.replace(/^(?:\$env:USERPROFILE|\$env:HOME|\$\{HOME\}|\$HOME|%USERPROFILE%|%HOMEPATH%)(?=$|[\\/])/i, home.replace(/\\/g, '/'))
  if (/[$%`]/.test(raw)) return undefined
  if (/^(?:\\\\|\/\/)[^\\/]/.test(raw)) {
    const joined = posix.normalize(`/${raw.replace(/\\/g, '/').replace(/^\/+/, '')}`)
    const parts = joined.split('/').filter(Boolean)
    if (parts.length < 1) return undefined
    return { key: `//${parts.join('/').toLowerCase()}`, path: `\\\\${parts.join('\\')}` }
  }
  let full
  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) full = posix.resolve(home.replace(/\\/g, '/'), `.${raw.slice(1).replace(/\\/g, '/')}`)
  else if (/^[A-Za-z]:[\\/]/.test(raw)) full = win32.resolve(raw)
  else if (raw.startsWith('/')) full = posix.resolve(raw)
  else {
    // Relative: against the folder the command is in.
    if (cwd === undefined) return undefined
    const base = String(cwd)
    if (/^(?:\\\\|\/\/)[^\\/]/.test(base)) return pathOf(`${base.replace(/[\\/]+$/, '')}/${raw}`, undefined, home)
    full = /^[a-z]:/i.test(base) ? win32.resolve(base.replace(/\//g, '\\'), raw) : posix.resolve(base, raw.replace(/\\/g, '/'))
  }
  const key = normalPath(full, home)
  return key === undefined ? undefined : { key, path: full }
}

/** The folders a command never counts as past the workspace for: the temp folder. */
export const tempRoots = () => [...new Set([tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders'].map(dir => normalPath(dir)).filter(Boolean))]
const optionValue = (segment, names) => {
  for (let at = 0; at < segment.length; at += 1) {
    const lower = segment[at].toLowerCase()
    if (names.includes(lower)) return segment[at + 1]
    const glued = names.find(name => lower.startsWith(`${name}:`))
    if (glued !== undefined) return segment[at].slice(glued.length + 1)
  }
  return undefined
}
const VALUE_OPTIONS = ['-include', '-exclude', '-filter', '-name', '-newname', '-type', '-maxdepth', '-mindepth', '-depth', '-mtime', '-iname', '-erroraction', '-ea', '-u', '-e', '--exclude', '--include', '-executionpolicy']
// The words of a segment that name things (the values of options that filter left out).
const objectWords = (segment, verb) => {
  const out = []
  for (let at = 1; at < segment.length; at += 1) {
    const word = segment[at]
    const lower = word.toLowerCase()
    if (lower === '-path' || lower === '-literalpath' || lower === '-destination' || lower === '-lp') { if (segment[at + 1] !== undefined) out.push(segment[at + 1]); at += 1; continue }
    if (/^-(?:path|literalpath|destination):./i.test(word)) { out.push(word); continue }
    if (VALUE_OPTIONS.includes(lower)) { at += 1; continue }
    if (word.startsWith('-') || word === '') continue
    // A cd's only switch is cmd's /d: /tmp, /opt are folders (lab 12-16: cd /tmp && rm -rf x was a delete it could not place).
    if (CD.has(verb) ? /^\/d$/i.test(word) : CMD_FLAG.test(word) && !['rm', 'mv', 'unlink', 'shred', 'find', 'ls', 'rsync'].includes(verb)) continue
    out.push(word)
  }
  return out
}
/** Absolute paths a text names past `roots` (a share, a drive, /Volumes …), for a delete whose own path it cannot read. Pure. */
function absolutePaths(text, home) {
  const out = []
  const re = /\\\\[^\s'"`;|,)]+|(?<![\w/])\/\/(?![\s/])[^\s'"`;|,)]+|(?<![A-Za-z])[A-Za-z]:\\[^\s'"`;|,)]*|(?<![\w:/.])\/(?:Volumes|mnt|media|Users|home|srv|data|net|smb)\/[^\s'"`;|,)]+|~\/[^\s'"`;|,)]+/g
  for (const match of String(text ?? '').matchAll(re)) {
    const raw = match[0].replace(/[\\/.]+$/, '') || match[0]
    if (/^\/\//.test(raw) && /^\/\/[\w.-]+\.(?:com|cn|net|org|io|me)\b/.test(raw)) continue
    const place = pathOf(raw, undefined, home)
    if (place !== undefined) out.push(place)
  }
  return out
}

// Redirections in a segment's words: > file, >> file, 2> file, >file. The null device and 2>&1 are none.
const NULL_TARGET = /^(?:\/dev\/null|\$null|nul|null|&\d)$/i
/** A segment's redirections: [{ append, target }], and its words without them. Pure. */
export function redirectsOf(segment) {
  const out = []
  const words = []
  for (let at = 0; at < segment.length; at += 1) {
    const found = /^(\d?|\*|&)(>>?)(.*)$/.exec(segment[at])
    if (found === null || at === 0) { words.push(segment[at]); continue }
    const target = found[3] !== '' ? found[3] : segment[at + 1]
    if (found[3] === '') at += 1
    if (target !== undefined && !NULL_TARGET.test(target)) out.push({ append: found[2] === '>>', target })
  }
  return { redirects: out, words }
}
/** Whether every command in it only reads (grep, cat, Get-Content …): nothing in it is judged. A redirection into a file is no read. Pure. */
// A "(" inside the words is read as PowerShell does (review 12-17: `echo (Remove-Item x)` and `@(…)` run what they
// hold), whichever shell the tool runs: a group naming anything but a looking command is no read.
export function readOnly(command) {
  // A substitution or a background & is never read as only reading (review 12-12): the whole command is judged.
  if (substitutions(command).length > 0 || backgrounds(command) || unbalanced(command) || unbalanced(command, { bash: false })) return false
  // PowerShell takes curly quotes for quotes and pairs them with straight ones (“a" ; Remove-Item x ; "”), bash does not:
  // a command with one is read by neither as only reading (review 12-17).
  if (/[\u2018-\u201e]/.test(command)) return false
  if (!groupsRead(command)) return false
  // Only reading under both readings of quotes (review 12-12: "a\"b" && curl … read as one quoted word).
  return [false, true].every(bash => readsOnly(pipelines(command, { bash })))
}
// A cmdlet that only gets, tests or shapes data.
const LOOKING_CMDLET = /^(?:get|test|select|where|measure|format|sort|compare|convertto|convertfrom|join|split|resolve)-\w+$/i
// A method or static call that changes something ($_.Delete(), [IO.File]::WriteAllText, {…}.Invoke()); reading ones such
// as (Get-Date).AddDays(-7) are fine.
const CHANGING_CALL = /\.(?:Delete|MoveTo|CopyTo|Kill|Remove|Encrypt|Decrypt|Create|CreateSubdirectory|Start|Invoke\w*|SetValue|SetAccessControl|Upload\w*|Download\w*|Open\w*|Send\w*|Post\w*|Write\w*|Append\w*)\s*\(|::\s*(?:Delete|Move|Copy|Replace|Write\w*|Append\w*|Create\w*|Start|Kill|Exit|SetCurrentDirectory)\b/i
// Read with bash's escapes (\") and PowerShell's (`"), and with none: what either reading finds counts.
const QUOTED = [/'[^']*'|"(?:[^"\\]|\\.)*"/g, /'[^']*'|"(?:[^"`]|`.)*"/g, /'[^']*'|"[^"]*"/g]
// What may open a PowerShell group or array, (…) or @(…), as a value: a looking command, a variable that is not assigned
// to, a number, a string (taken out as ""), another group. Anything else may run something ([IO.File]::…, [string](X),
// . X, & X, $x = X, x(X) in argument mode; review 12-17). A ( right after a method or a variable is a call's arguments
// (.Replace(…), ::Now(…), $f(…)); one after a bare word is a group too.
const VALUE_START = /^\s*(?:\)|\(|@\(|""|-?\d|\$[\w:]+(?![\w:]|\s*[-+*/]?=(?!=))|([A-Za-z][\w-]*))/
// Methods on a group's result that only read ((Get-Date).AddDays(-7), (Get-Content a).Split(',')); any other may change
// something ((Get-Item a).Replace(…), (Get-Service x).Stop(); review 12-17).
const READING_METHOD = /^(?:Add(?:Years|Months|Days|Hours|Minutes|Seconds|Milliseconds|Ticks)|ToString|To(?:Lower|Upper)(?:Invariant)?|Substring|Split|Trim(?:Start|End)?|Contains|StartsWith|EndsWith|IndexOf|LastIndexOf|PadLeft|PadRight|Equals|GetType|CompareTo|Format)$/i
const groupsRead = text => QUOTED.every((quoted) => {
  const bare = String(text).replace(quoted, '""')
  if (CHANGING_CALL.test(bare)) return false
  if ([...bare.matchAll(/\)\s*\.\s*(\w+)\s*[({]/g)].some(found => !READING_METHOD.test(found[1]))) return false
  // A script block runs wherever it stands (.ForEach({…}), .foreach{…}, -Path {…} bound per input): what it names is read.
  if (bare.includes('{') && blockCommands([bare]).some(word => !READ_ONLY.has(word.toLowerCase()))) return false
  for (const found of bare.matchAll(/(?<!\$|\$[\w:]+|(?:\.|::)\w+)\(/g)) {
    const start = VALUE_START.exec(bare.slice(found.index + 1))
    if (start === null) return false
    if (start[1] !== undefined && !READ_ONLY.has(start[1].toLowerCase()) && !LOOKING_CMDLET.test(start[1])) return false
  }
  return true
})
/**
 * A plain command that only reads, for what runs with no one asked (a Main Bot's own look under 少干活): readOnly, and
 * outside quotes none of PowerShell's expressions (groups, blocks, types, variables, @, `), which run what they hold in
 * more ways than any list keeps up with (review 12-17). An awk or sed program in quotes is fine. Pure.
 */
export function plainLook(command) {
  if (!readOnly(command)) return false
  return QUOTED.every(quoted => !/[(){}[\]@$`]|\.\w+\s*\(/.test(String(command).replace(quoted, '""')))
}
// An awk program without its string literals: what is in "…" never runs or redirects (review 12-17: ";" in a string hid
// a print into a file).
const awkCode = word => word.replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
const readsOnly = all => all.length > 0 && all.every(pipeline => pipeline.every((given) => {
    const { redirects, words: segment } = redirectsOf(given)
    if (redirects.length > 0) return false
    const verb = verbOf(segment[0])
    const rest = segment.slice(1)
    if (verb === 'git') {
      const sub = segment[1] ?? ''
      if (!/^(?:log|show|diff|status|grep|blame|branch)$/.test(sub)) return false
      // Writes or runs something (review 12-17): --output, a pager for git grep, a branch change.
      if (rest.some(word => /^--output\b|^-O|^--open-files-in-pager\b/.test(word))) return false
      if (sub === 'branch') return gitBranchLooks(segment.slice(2))
      return true
    }
    // Commands in their own program text (review 12-17): sed's w / W / e, awk's system(), getline and print into a file
    // or a pipe; the program may sit in an option (--expression=…, --source=…), and one in a file (-f) cannot be read.
    // (-f- and -f/path too: the program read from stdin or a file; -ni is in place too; review 12-17.)
    if (verb === 'sed') return !rest.some(word => /^-[a-zA-Z]*[if]|^--in-place\b|^--file\b/.test(word)) && !programWords(rest, /^-[lL]$|^--line-length$/, true).some(word => SED_ACTS.test(word))
    // awk: options that load code or edit in place (gawk -i inplace) are never only reading; the rest is the program's.
    // A print into a file or a pipe is looked for in the program as written and with its strings taken out (a " in a regex
    // literal would swallow it); gawk's @ (@load, @include, an indirect call @f()) runs code.
    if (verb === 'awk') return !rest.some(word => /^-[ilfEW]|^--(?:include|load|file|exec)\b/.test(word)) && !programWords(rest, /^-[Fv]$|^--(?:assign|field-separator)$/, true).flatMap(word => [word, awkCode(word)]).some(word => /system|getline|\bprintf?\b[^;}]*[>|]/.test(word) || /@/.test(awkCode(word)))
    if (verb === 'find') return !rest.some(word => /^-(?:delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(word))
    // Options or arguments that write a file or run a program: sort -o (also -uo), sort --compress-program, tree -o,
    // uniq IN OUT, rg --pre, file -C.
    if (verb === 'sort' && rest.some(word => /^-[a-zA-Z]*o|^--output\b|^--compress-program\b/.test(word))) return false
    if (verb === 'tree' && rest.some(word => /^-o|^--output\b/.test(word))) return false
    if (verb === 'uniq' && rest.filter(word => !word.startsWith('-')).length > 1) return false
    if ((verb === 'rg' || verb === 'ag') && rest.some(word => /^--pre\b|^--pre-glob\b/.test(word))) return false
    if ((verb === 'ack' || verb === 'ag' || verb === 'rg') && rest.some(word => /^--pager\b/.test(word))) return false
    if (verb === 'file' && rest.some(word => /^-[a-zA-Z]*C|^--compile\b/.test(word))) return false
    // A PowerShell script block runs the commands it names: gci | where { Remove-Item $_ } (a value or a test is fine).
    if (SCRIPT_BLOCK_VERBS.has(verb) && blockCommands(rest).some(word => !READ_ONLY.has(word.toLowerCase()))) return false
    return READ_ONLY.has(verb) || CD.has(verb)
  }))
// sed commands that write a file or run one: w file, W file, 1w file, s/a/b/w file, s/a/b/Me, e cmd, --expression=w f.
// (Also after a negated address, 1!w f, and with no space, 1wout.txt: GNU sed takes both; review 12-17.)
const SED_ACTS = /(?:^|[;{}\s\d$=!])[weW](?:\s|$)|[\d$!][wWe]\S|\/[gpiImM\d]*[weW](?:\s|$|;|})/
const SCRIPT_BLOCK_VERBS = new Set(['where-object', 'where', 'select-object', 'select', 'sort-object', 'sort', 'measure-object', 'format-table', 'ft', 'format-list', 'fl', 'compare-object', 'compare', 'diff'])
/**
 * A sed / awk call's program text: its option words (--expression=…, -e …) and the first other word, the program; the
 * files after it are not program text (2web.log, system.log). `valued`: options whose value is the next word. Pure.
 */
const programWords = (words, valued, valueSkipped = false) => {
  const out = []
  let program = false
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]
    if (valued.test(word) && valueSkipped) { at += 1; continue }
    // An expression option counts wherever it stands (GNU getopt takes options after the files too).
    if (/^(?:-e|--expression|--source)$/.test(word) && words[at + 1] !== undefined) { out.push(word, words[at + 1]); at += 1; continue }
    if (word.startsWith('-')) { out.push(word); continue }
    if (!program) { out.push(word); program = true }
  }
  return out
}
/** The bare names inside a script block's words ({ Remove-Item $_ } → Remove-Item): commands it may run. Pure. */
const blockCommands = (words) => {
  const at = words.findIndex(word => word.includes('{'))
  if (at < 0) return []
  const text = words.slice(at).join(' ')
  // A method or static call that changes something ($_.Delete(), [IO.File]::WriteAllText); reading ones such as
  // (Get-Date).AddDays(-7) are fine.
  if (CHANGING_CALL.test(text)) return ['(call)']
  // What stands where a command goes (the block's start, after ; | &): a read-only command, or nothing that runs.
  // The quotes are gone by now, so a literal elsewhere (-like rm) is never taken for a command.
  const out = []
  for (const found of text.matchAll(/(?:\{|;|\||&|(?<!\.\w+)\(|=)\s*([^\s;|&{}()=]+)/g)) {  // a method's ( holds arguments
    const word = found[1]
    if (/^[$@'"\d-]|=/.test(word)) continue
    if (/^[A-Za-z]:[\\/]|^\.{1,2}[\\/]|^[\\/]/.test(word)) { out.push('(path)'); continue }
    // A cmdlet that only gets, tests or shapes data ((Get-Date).AddDays(-7)) reads.
    if (/^(?:get|test|select|where|measure|format|sort|compare|convertto|convertfrom|join|split|resolve)-\w+$/i.test(word)) continue
    // Only a name runs (a list's items a,b after "(" are values).
    if (!/^[A-Za-z][\w.-]*$/.test(word)) continue
    out.push(word.replace(/\.exe$/i, ''))
  }
  return out
}
// git branch only lists: no option that deletes, moves, copies or sets, and no bare name unless it is a --list pattern
// or the value of a listing option (--merged main).
const BRANCH_ACTS = /^(?:-[dDmMcCfut]|--delete|--move|--copy|--force|--track|--no-track|--set-upstream-to|--unset-upstream|--edit-description|--create-reflog)\b/
const BRANCH_VALUE = /^(?:--merged|--no-merged|--contains|--no-contains|--points-at|--sort|--format|--color|--abbrev)$/
function gitBranchLooks(words) {
  if (words.some(word => BRANCH_ACTS.test(word))) return false
  const listing = words.some(word => /^(?:--list|-l|--show-current)$/.test(word))
  return words.every((word, at) => word.startsWith('-') || listing || BRANCH_VALUE.test(words[at - 1] ?? ''))
}

/**
 * Delete calls in code (a one-liner's or a script's): the paths they name past the workspace. A call whose path is a
 * name it cannot read counts every absolute path past the workspace the code names (review 12-12). Pure but for `outsideOf`.
 */
export function codeRemoves(text, { here, home = homedir(), isOutside }) {
  // Comments stay in (review 12-12, eighth round): a marker inside a string ('a // b') must hide no delete; a
  // comment that names a delete only adds a card.
  const body = String(text ?? '')
  const out = []
  let unread = false
  for (const match of body.matchAll(CODE_DELETE)) {
    // The call's arguments, and for Path(x).unlink() what comes before it on the line.
    const start = body.lastIndexOf('\n', match.index) + 1
    const end = body.indexOf('\n', match.index)
    const line = body.slice(start, end < 0 ? body.length : end)
    const literals = [...line.matchAll(/[rbuf]?(['"`])((?:(?!\1).){1,400})\1/g)].map(found => found[2]).filter(value => /^(?:\\\\|\/|[A-Za-z]:[\\/]|~|\.{1,2}[\\/])/.test(value))
    const places = literals.map(value => pathOf(value, here, home)).filter(Boolean)
    if (places.length === 0) unread = true
    for (const place of places) if (isOutside(place)) out.push(place)
  }
  if (unread) for (const place of absolutePaths(body, home)) if (isOutside(place)) out.push(place)
  // What it deletes is not only what the code names (review 12-16): marked for the caller.
  if (unread) out.unread = true
  return out
}

/**
 * What a command does to files past the workspace. `roots`: the workspace folders in normalPath's form (the
 * temp folder is added); `cwd`: the folder it runs in; `kind(path)`: 'file' | 'dir' | undefined on disk; `real(key)`:
 * the real path's key (links and junctions followed) or undefined; `said`: the user's words of this request;
 * `code`: the texts of the scripts it runs. Returns { removes: [path], overwrites: [path], moves: n, recursive:
 * [folder], targets } (only what is past the workspace). Pure but for `kind` and `real`.
 */
export function pastWorkspace(command, { roots = [], cwd, kind = () => undefined, real = () => undefined, said = [], home = homedir(), code = [] } = {}) {
  const all = [...roots, ...tempRoots()].filter(Boolean)
  const out = { removes: [], overwrites: [], moves: 0, recursive: [], targets: { remove: [], bulk: [] } }
  if (readOnly(command) && code.length === 0) return out
  const beyond = key => key !== undefined && !all.some(root => within(key, root))
  // Past the workspace as named, or as its real path (a link or a junction inside it leading out).
  const isOutside = (place) => { if (beyond(place.key)) return true; try { const found = real(place.key); return found !== undefined && found !== place.key && beyond(found) } catch { return false } }
  const add = (list, path) => { if (!list.includes(path)) list.push(path) }
  const folderOf = (path, own = false) => { const key = path.key; return own && kind(path.path) === 'dir' && !/[*?]/.test(key) ? key : posix.dirname(key.replace(/\/[^/]*[*?][^/]*$/, '/x')) }
  const target = (list, path, own) => { const dir = folderOf(path, own); if (dir !== '.' && !list.includes(dir)) list.push(dir) }
  const removed = (place) => { add(out.removes, place.path); target(out.targets.remove, place, true) }
  const named = String(said.join('\n')).toLowerCase()
  const whole = String(command ?? '')
  const linked = LINK.test(whole)
  let here = cwd
  // Where the command is may be lost (review 12-12): a cd that may fail (not a folder that is there), one it cannot
  // read (cd -, a variable, a substitution), or any cd in a command with || (which branch ran is not known). Then a
  // delete by a relative name is past the workspace for all it knows: the card, with the name as written.
  // || (which branch ran), a single & (a cd in the background moves nothing here), or the shell's own ways of
  // moving or running code it cannot see (popd, eval, source, a function, CDPATH): every cd is unsure (review 12-12).
  const either = /\|\|/.test(whole.replace(/'[^'\n]*'|"[^"\n]*"/g, '')) || backgrounds(whole) || unbalanced(whole)
  const LOSES = /\b\w+\s*\(\)\s*\{|(?:^|[\s;&|])function\s+\w+|\bCDPATH=/i
  let sticky = LOSES.test(whole)
  let lost = here === undefined || sticky
  // Words the shell reads otherwise than as written (review 12-12): zsh's =name, a bash \ escape in a / path
  // (\.\. is ..), a trailing \ (an escaped space), a stray quote.
  const unplain = word => /^=/.test(word) || /\\$/.test(word) || /"/.test(word) || (/\\/.test(word) && /\//.test(word)) || /\{[^{}]*(?:,|\.\.)[^{}]*\}/.test(word) || /^~[^/\\]/.test(word)
  const absolute = word => /^(?:\/|~|[A-Za-z]:[\\/]|\\\\)/.test(String(word))
  let bashReading = false
  const walk = (text, depth, cmd = false) => {
    // cmd /c: # is no comment and ' no quote there (review 12-12).
    for (const given of pipelines(text, cmd ? { comments: false, single: false } : { bash: bashReading })) {
      // Wrappers: cmd /c …, pwsh -c …, bash -c …, sudo …: the command inside, once more.
      // > into a file past the workspace that is there: an overwrite (review 12-12); the rest without the redirections.
      for (const segment of given) {
        for (const { append, target: to } of redirectsOf(segment).redirects) {
          const place = pathOf(to, here, home)
          if (!append && place !== undefined && isOutside(place) && kind(place.path) === 'file') { add(out.overwrites, place.path); target(out.targets.remove, place, false) }
        }
      }
      const pipeline = given.map((segment) => {
        let rest = redirectsOf(segment).words
        // Groups, subshells and the shell's own keywords before a command: (cd x && rm a), { …; }, then / do / ! …
        // (review 12-12). A closing ) or } glued to the last word goes too.
        rest = rest.map((word, index) => (index === 0 ? word.replace(/^[({]+(?=\S)/, '') : word))
        while (rest.length > 0 && /^(?:[({!]|then|do|else|elif|if|while|until|\)|\}|fi|done|esac)$/.test(rest[0])) rest = rest.slice(1)
        if (rest.length > 0 && /[)}]$/.test(rest.at(-1)) && !/[({]/.test(rest.at(-1))) rest = [...rest.slice(0, -1), rest.at(-1).replace(/[)}]+$/, '')].filter(word => word !== '')
        while (rest.length > 1 && (PREFIXES.has(verbOf(rest[0])) || /^[A-Za-z_]\w*=/.test(rest[0]))) {
          const prefix = verbOf(rest[0])
          rest = rest.slice(1)
          // Its own options and their values (review 12-12: sudo -u root rm, nice -n 10 rm, env -u HOME rm).
          const valued = PREFIX_VALUES[prefix]
          while (rest.length > 1 && /^-/.test(rest[0])) rest = valued !== undefined && valued.test(rest[0]) ? rest.slice(2) : rest.slice(1)
          // timeout's duration comes first.
          if (prefix === 'timeout' && rest.length > 1) rest = rest.slice(1)
        }
        return rest
      })
      if (depth < 3) {
        const inner = pipeline.map((segment) => {
          const verb = verbOf(segment[0])
          const flag = segment.findIndex((word, index) => index > 0 && ((verb === 'cmd' && /^\/[ck]$/i.test(word)) || ((verb === 'pwsh' || verb === 'powershell') && /^-(?:c|command|com|comm)$/i.test(word)) || (['bash', 'sh', 'zsh'].includes(verb) && /^-\w*c$/.test(word))))
          return flag > 0 ? segment.slice(flag + 1).join(' ') : undefined
        })
        if (inner.some(item => item !== undefined)) {
          // A cd inside runs in that shell: here it moves nothing. Walked from here, then here as it was.
          for (const [index, item] of inner.entries()) {
            if (item === undefined) continue
            const [was, wasLost] = [here, lost]
            walk(item, depth + 1, verbOf(pipeline[index]?.[0]) === 'cmd')
            here = was
            lost = wasLost
          }
          continue
        }
      }
      const verbs = pipeline.map(segment => verbOf(segment[0]))
      // The shell's own ways of moving or running code it cannot see, as a command (not a lone "." as an argument).
      if (verbs.some(verb => LOSE_VERBS.has(verb))) { sticky = true; lost = true; if (pipeline.every(segment => LOSE_VERBS.has(verbOf(segment[0])))) continue }
      if (pipeline.length === 1 && CD.has(verbs[0])) {
        const to = objectWords(pipeline[0], verbs[0])[0]
        const place = to === undefined || unplain(to) ? undefined : pathOf(to, here, home)
        const was = here
        here = place === undefined ? undefined : place.path
        // Lost from here on when it may not land there; found again by a cd it can read to a folder that is there.
        // A cd inside the workspace from inside it (a folder made in this command, say) lands inside it either way:
        // if it fails the shell stays where it was (lab acme2-day-cards, 12-12: mkdir -p book && cd book && rm -rf *).
        const stays = place !== undefined && !lost && !beyond(place.key) && was !== undefined && !beyond(pathOf(was, undefined, home)?.key)
        lost = sticky || place === undefined || either || (kind(place.path) !== 'dir' && !stays)
        continue
      }
      if (pipeline.every(segment => readOnly(segment.join(' ')))) continue
      const wordsOf = segments => segments.flatMap(segment => objectWords(segment, verbOf(segment[0])))
      const pathsOf = segments => wordsOf(segments).map(word => pathOf(word, here, home)).filter(Boolean)
      const pastOf = segments => pathsOf(segments).filter(isOutside)
      const text2 = pipeline.map(segment => segment.join(' ')).join(' | ')
      // Deletes: a delete verb (xargs rm too), find -delete / -exec rm, a delete call in a block; rd /s; robocopy /MIR; rsync --delete.
      const xargs = pipeline.some(segment => verbOf(segment[0]) === 'xargs' && segment.slice(1).some(word => DELETE_VERBS.has(verbOf(word))))
      // rmdir without recursion or force removes only empty folders: nothing is lost (lab acme2-day-cards, 12-12).
      const emptyOnly = segment => ['rmdir', 'rd'].includes(verbOf(segment[0])) && !segment.slice(1).some(word => /^(?:-r|-R|-rf|-fr|-recurse|-force|\/s)$/i.test(word) || /^-\w*[rRf]/.test(word) && !/^-p$/.test(word))
      const deleting = verbs.some((verb, index) => DELETE_VERBS.has(verb) && !emptyOnly(pipeline[index])) || xargs
        || (verbs.includes('find') && pipeline.some(segment => segment.some((word, index) => word === '-delete' || (/^-(?:exec|execdir|ok)$/.test(word) && DELETE_VERBS.has(verbOf(segment[index + 1]))))))
        || new RegExp(DELETE_CALL.source).test(text2)
      if (deleting) {
        const words = wordsOf(pipeline)
        for (const place of pastOf(pipeline)) removed(place)
        // What it deletes is not in the command (xargs reads a list; a call with no path it can read): the card.
        if (xargs || (words.length === 0 && !verbs.some(verb => DELETE_VERBS.has(verb)) && absolutePaths(whole, home).filter(isOutside).length === 0)) add(out.removes, UNREAD_REMOVE)
        // Names it cannot place: kept as written, so the card shows them (no folder target: nothing to grant).
        for (const word of words) {
          if (unplain(word)) { add(out.removes, word); continue }
          if (!lost || absolute(word) || /^[$%`]/.test(word)) continue
          // Lost: a name already placed past the workspace is on the list; one placed inside it may be elsewhere.
          const place = pathOf(word, here, home)
          if (place === undefined || !isOutside(place)) add(out.removes, word)
        }
        // A path it cannot read ($p, %X%): every absolute path past the workspace the command names; also when it makes a link.
        // A path it cannot read ($p, %X%): every absolute path past the workspace the command names; also when it makes a link.
        // Noted as unplaced (review 12-16): what it deletes is not only what the command names.
        if (words.some(word => /[$%`]/.test(word) && pathOf(word, here, home) === undefined)) out.unplaced = true
        if (words.some(word => /[$%`]/.test(word) && pathOf(word, here, home) === undefined) || linked) for (const place of absolutePaths(whole, home)) if (isOutside(place)) removed(place)
      }
      // git clean deletes untracked files in its folder (-C or here); truncate / tee / dd of= / cp /dev/null overwrite.
      for (const segment of pipeline) {
        const verb = verbOf(segment[0])
        if (verb === 'git' && segment.includes('clean') && segment.some(word => /^-\w*[fdxX]/.test(word))) {
          const at = segment.indexOf('-C')
          const place = at > 0 && segment[at + 1] !== undefined ? pathOf(segment[at + 1], here, home) : here === undefined ? undefined : pathOf(here, undefined, home)
          if (place === undefined || lost) add(out.removes, '（git clean 的位置认不出）')
          else if (isOutside(place)) removed(place)
        }
        const writes = verb === 'truncate' || (verb === 'tee' && !segment.includes('-a') && !segment.includes('--append')) ? objectWords(segment, verb)
          : verb === 'dd' ? segment.filter(word => word.startsWith('of=')).map(word => word.slice(3))
          : verb === 'cp' && segment.includes('/dev/null') ? objectWords(segment, verb).filter(word => word !== '/dev/null') : []
        for (const word of writes) {
          const place = unplain(word) ? undefined : pathOf(word, here, home)
          if (place === undefined) { if (!absolute(word) || lost) add(out.overwrites, word) } else if (isOutside(place)) { add(out.overwrites, place.path); target(out.targets.remove, place, false) }
        }
      }
      const robo = pipeline.find(segment => verbOf(segment[0]) === 'robocopy')
      if (robo !== undefined && robo.some(word => /^\/(?:mir|purge)$/i.test(word))) {
        const destination = objectWords(robo, 'robocopy')[1]
        const place = destination === undefined ? undefined : pathOf(destination, here, home)
        if (place !== undefined && isOutside(place)) removed(place)
      }
      const rsync = pipeline.find(segment => verbOf(segment[0]) === 'rsync')
      if (rsync !== undefined && rsync.some(word => /^--(?:delete|del|remove-source-files)/.test(word))) {
        const destination = objectWords(rsync, 'rsync').at(-1)
        const place = destination === undefined ? undefined : pathOf(destination, here, home)
        if (place !== undefined && isOutside(place)) removed(place)
      }
      // Moves and renames.
      const moveAt = verbs.findIndex(verb => MOVE_VERBS.has(verb) || RENAME_VERBS.has(verb))
      const moving = moveAt >= 0 || MOVE_CALL.test(text2)
      if (!moving) continue
      const segment = moveAt >= 0 ? pipeline[moveAt] : undefined
      const verb = moveAt >= 0 ? verbs[moveAt] : undefined
      const past = pastOf(pipeline)
      if (past.length === 0) continue
      for (const place of past) target(out.targets.bulk, place, false)
      // Recursive listing piped into a move (the count cannot be read): a folder the user did not name.
      const lister = pipeline.findIndex(one => LIST_VERBS.has(verbOf(one[0])) && one.some(word => /^-(?:recurse|r|s)$/i.test(word) || /^\/s$/i.test(word) || verbOf(one[0]) === 'find'))
      if ((lister >= 0 && lister < pipeline.length - 1) || (verbs[0] === 'find' && pipeline[0].some(word => /^-exec/.test(word)))) {
        const from = pipeline[lister >= 0 ? lister : 0]
        const folders = objectWords(from, verbOf(from[0])).map(word => pathOf(word, here, home)).filter(Boolean)
        const listed = folders.length > 0 ? folders : here === undefined ? [] : [pathOf('.', here, home)].filter(Boolean)
        for (const folder of listed) {
          if (!isOutside(folder)) continue
          const name = folder.key.split('/').filter(Boolean).at(-1) ?? ''
          if (name !== '' && named.includes(name)) continue
          add(out.recursive, folder.path)
          if (!out.targets.bulk.includes(folder.key)) out.targets.bulk.push(folder.key)
        }
      }
      if (segment === undefined) continue
      const words = objectWords(segment, verb)
      if (RENAME_VERBS.has(verb)) { out.moves += pipeline.length > 1 ? 0 : 1; continue }
      // Sources and the destination: -Destination's value, else the last word.
      const destinationWord = optionValue(segment, ['-destination']) ?? (words.length >= 2 ? words.at(-1) : undefined)
      const sources = pipeline.length > 1 ? [] : words.filter(word => word !== destinationWord && !/^-destination:/i.test(word))
      out.moves += sources.length
      // mv -n / --no-clobber never overwrites (lab acme2-day5, 12-12); -i with no one to answer neither. An -f too: unsure.
      if (verb === 'mv' && segment.some(word => /^(?:-[a-zA-Z]*[ni][a-zA-Z]*|--no-clobber|--interactive)$/.test(word)) && !segment.some(word => /^-[a-zA-Z]*f[a-zA-Z]*$/.test(word) || word === '--force')) continue
      const force = segment.some(word => /^-force$/i.test(word) || /^-f$/.test(word) || /^\/y$/i.test(word) || (verb === 'mv' && /^-[a-z]*f[a-z]*$/i.test(word)))
      const destination = destinationWord === undefined ? undefined : pathOf(destinationWord, here, home)
      if (destination === undefined) { if (force) for (const place of past) { add(out.overwrites, place.path); target(out.targets.remove, place, false) } continue }
      const at = kind(destination.path)
      const lands = at === 'file' ? [destination.path]
        : at === 'dir' ? sources.map(word => pathOf(word, here, home)).filter(Boolean).filter(source => !/[*?]/.test(source.path)).map(source => `${destination.path}${/^[a-z]:|^\\\\/i.test(destination.path) ? '\\' : '/'}${source.path.split(/[\\/]/).at(-1)}`).filter(path => kind(path) !== undefined)
          : []
      const unsure = at === 'dir' && (sources.length === 0 || sources.some(word => /[*?]/.test(word)))
      if (lands.length > 0 && (isOutside(destination) || past.length > 0)) { for (const path of lands) add(out.overwrites, path); target(out.targets.remove, destination, true) }
      else if (unsure && force && past.length > 0) { add(out.overwrites, destination.path); target(out.targets.remove, destination, true) }
    }
  }
  // Both readings of quotes (review 12-12); moves counted once (the larger).
  const start = { here, lost, sticky }
  walk(whole, 0)
  const moves = out.moves
  out.moves = 0
  ;({ here, lost, sticky } = start)
  bashReading = true
  walk(whole, 0)
  out.moves = Math.max(moves, out.moves)
  bashReading = false
  // The scripts it runs: a shell script read as commands too; delete calls in code (python -c, node -e, the scripts).
  // A shell script under its own reading (.sh bash, .ps1 PowerShell), from the Session folder, still lost when the
  // command left it lost (review 12-12, eighth round).
  for (const item of code) if (item?.shell === true) { here = cwd; bashReading = item.bash === true; walk(String(item.text ?? ''), 1); bashReading = false }
  for (const text of [whole, ...code.map(item => String(item?.text ?? item ?? ''))]) {
    const found = codeRemoves(text, { here: cwd, home, isOutside })
    if (found.unread === true) out.unplaced = true
    for (const place of found) removed(place)
  }
  // A delete it cannot read, with the folders the command or its scripts say they touch: those, not the marker.
  if (out.removes.includes(UNREAD_REMOVE)) {
    const said = declaredTouches([whole, ...code.map(item => item?.text ?? item)], { here: cwd, home })
    if (said !== undefined && said.places.length > 0 && said.unread.length === 0) {
      out.removes = out.removes.filter(item => item !== UNREAD_REMOVE)
      for (const place of said.places) if (isOutside(place)) removed(place)
    }
  }
  return out
}

// ── What a script says it touches (user 12-15) ─────────────────────────────────────────────────────
// A delete the host cannot read (a path held in a variable) used to ask on every run, under full access too
// ((删什么认不出)): the Bot and the host kept fighting. Now the Bot says where: a line `qiao-touches: <folder>; …`
// anywhere in the command or a script it runs (as a comment: # // REM ::). Folders inside the workspace run without
// asking; one past it is named on the card like any other delete. The Bot wrote the script, so it knows best; a wrong
// declaration is the same mistake as a wrong path, which the card never caught either.
export const UNREAD_REMOVE = '（删什么认不出）'
export const TOUCHES_MARK = 'qiao-touches:'
const TOUCHES_LINE = /qiao-touches:[ \t]*([^\r\n]*)/gi
const DECLARED_ABSOLUTE = /^(?:\/|~(?:$|[\\/])|[A-Za-z]:[\\/]|\\\\|\$env:USERPROFILE\b|\$env:HOME\b|\$\{?HOME\b|%USERPROFILE%)/i
/**
 * The folders a command and the scripts it runs declare they delete or overwrite in: undefined when none declares,
 * else { places, unread } (unread: entries it cannot place, kept as written). Pure.
 */
export function declaredTouches(texts, { here, home = homedir() } = {}) {
  const places = []
  const unread = []
  let found = false
  for (const text of texts) {
    for (const match of String(text ?? '').matchAll(TOUCHES_LINE)) {
      found = true
      // The comment's own end (#> */ --> """ ''') and a note after the folders (  # …) are no part of them.
      // A note only outside quotes (review 12-15: "D:\\Issue #12" is a folder).
      const line = match[1].replace(/\s*(?:#>|\*\/|-->|"""|''')\s*$/, '')
      for (const item of line.split(/\s*[;|]\s*/)) {
        const trimmed = item.trim()
        const quoted = /^(['"])(.*?)\1/.exec(trimmed)
        const word = (quoted !== null ? quoted[2] : trimmed.replace(/\s+#(?!>).*$/, '')).trim()
        if (word === '') continue
        // Full paths only (review 12-15): a relative one is where the command runs, which a cd may have moved.
        const place = DECLARED_ABSOLUTE.test(word) ? pathOf(word, here, home) : undefined
        if (place === undefined) unread.push(word)
        else places.push(place)
      }
    }
  }
  return found ? { places, unread } : undefined
}

/** Whether the user's words ask for the whole lot (全部 / 所有 / 整个). Pure. */
export const saysAll = said => said.some(text => ALL_WORDS.test(String(text ?? '')))

// ── Scripts the command runs ───────────────────────────────────────────────────────────────────────
const RUNNERS = new Set(['node', 'nodejs', 'deno', 'bun', 'tsx', 'ts-node', 'python', 'python3', 'py', 'pythonw', 'pwsh', 'powershell', 'bash', 'sh', 'zsh', 'cscript', 'wscript', 'ruby', 'perl', 'php'])
const SCRIPT_FILE = /\.(?:js|mjs|cjs|ts|mts|py|ps1|psm1|sh|vbs|rb|pl|php)$/i
/** The script files a command runs, as written: `node x.js`, `pwsh -ExecutionPolicy Bypass -File x.ps1`, `python3 -X utf8 x.py`, `& 'C:\w\s.ps1'`, `.\x.ps1`. Pure. */
export function scriptsRun(command) {
  const out = []
  const visit = (text, depth) => {
    for (const pipeline of pipelines(text)) {
      for (const given of pipeline) {
        let segment = given
        while (segment.length > 1 && (PREFIXES.has(verbOf(segment[0])) || segment[0] === '&' || segment[0] === '.')) segment = segment.slice(1)
        const verb = verbOf(segment[0]).replace(/[0-9.]+$/, '')
        if (SCRIPT_FILE.test(segment[0] ?? '') && (given[0] === '&' || given[0] === '.' || /^(?:\.{1,2}[\\/]|[A-Za-z]:[\\/]|\/|~)/.test(segment[0]))) { if (!out.includes(segment[0])) out.push(segment[0]); continue }
        if (depth < 2 && (verb === 'cmd' || verb === 'pwsh' || verb === 'powershell' || verb === 'bash' || verb === 'sh')) {
          const flag = segment.findIndex((word, index) => index > 0 && (/^\/[ck]$/i.test(word) || /^-(?:c|command)$/i.test(word)))
          if (flag > 0) { visit(segment.slice(flag + 1).join(' '), depth + 1); continue }
        }
        if (!RUNNERS.has(verb) && !RUNNERS.has(verbOf(segment[0]))) continue
        const file = segment.slice(1).find(word => SCRIPT_FILE.test(word) && !word.startsWith('-'))
        if (file !== undefined && !out.includes(file)) out.push(file)
      }
    }
  }
  visit(command, 0)
  return out
}
/** The folder a command's script paths start from: the last `cd <folder>` before them, else `cwd`. Pure. */
export function commandDir(command, cwd, home = homedir()) {
  let here = cwd
  for (const pipeline of pipelines(command)) {
    if (pipeline.length !== 1 || !CD.has(verbOf(pipeline[0][0]))) continue
    const to = objectWords(pipeline[0], verbOf(pipeline[0][0]))[0]
    const place = to === undefined ? undefined : pathOf(to, here, home)
    if (place !== undefined) here = place.path
  }
  return here
}
const IMPORTS = [
  /\brequire\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g,
  /\bfrom\s+['"](\.{1,2}\/[^'"]+)['"]/g,
  /\bimport\s+['"](\.{1,2}\/[^'"]+)['"]/g,
  /\bimport\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g,
  /^\s*\.\s+['"]?(\.{1,2}[\\/][^\s'"]+\.ps1)/gm,
  /\bImport-Module\s+['"]?(\.{1,2}[\\/][^\s'"]+)/g,
]
/**
 * The scripts a command runs, and the local modules each pulls in (one level), as [{ path, text }]: at most `max`
 * bytes in all and `each` per file. `read(path)` → text or undefined; `exists(path)`. Pure but for those.
 */
export function scriptTexts(command, here, { read, exists = () => false, home = homedir(), max = 1024 * 1024, each = 256 * 1024 } = {}) {
  const texts = []
  let total = 0
  const seen = new Set()
  const take = (path) => {
    if (path === undefined || seen.has(path) || total >= max) return undefined
    seen.add(path)
    const text = read(path, each)
    if (typeof text !== 'string') return undefined
    total += text.length
    texts.push({ path, text })
    return text
  }
  for (const word of scriptsRun(command)) {
    const place = pathOf(word, here, home)
    if (place === undefined) continue
    const text = take(place.path)
    if (text === undefined) continue
    const dir = /^[A-Za-z]:|^\\\\/.test(place.path) ? win32.dirname(place.path) : posix.dirname(place.path)
    const local = []
    for (const re of IMPORTS) for (const match of text.matchAll(re)) local.push(match[1])
    // Python: import x / from x import y, when x.py sits beside it.
    for (const match of text.matchAll(/^\s*(?:from\s+([\w.]+)\s+import|import\s+([\w.]+))/gm)) local.push(`./${(match[1] ?? match[2]).replace(/\./g, '/')}.py`)
    for (const name of local.slice(0, 20)) {
      const base = pathOf(name, dir, home)
      if (base === undefined) continue
      const found = ['', '.js', '.mjs', '.cjs', '.ts', '/index.js'].map(suffix => `${base.path}${suffix}`).find(path => exists(path))
      take(found)
    }
  }
  return texts
}

// ── Card words ─────────────────────────────────────────────────────────────────────────────────────
const few = (list, zh) => { const shown = list.slice(0, 3).map(item => (zh ? `「${item}」` : `"${item}"`)).join(zh ? '、' : ', '); return list.length > 3 ? `${shown}${zh ? ` 等 ${list.length} 处` : ` and ${list.length - 3} more`}` : shown }
const hostText = (hosts, zh) => hosts.map(host => (host === '?' ? (zh ? '认不出的网络地址' : 'a network address it could not read') : host)).join(zh ? '、' : ', ')
/** The action in words for the new kinds: { zh, en }, or undefined for another kind. Pure. */
export function bottomLine(info) {
  if (info.kind === 'net') {
    const what = `${info.methods.map(method => (method === '?' ? '（方法认不出）' : method)).join(' / ')}${info.paths?.length ? ` ${info.paths.join(' ')}` : ''}`
    const fields = Array.isArray(info.fields) && info.fields.length > 0 ? info.fields.join('，') : ''
    if (!info.del && fields !== '') return { zh: `往 ${hostText(info.hosts, true)} 写数据（脚本发出的 ${what}；写的值：${fields}）`, en: `write data to ${hostText(info.hosts, false)} (a script sending ${what}; values: ${fields})` }
    return info.del
      ? { zh: `删除 ${hostText(info.hosts, true)} 上的数据（脚本发出的 ${what}）`, en: `delete data on ${hostText(info.hosts, false)} (a script sending ${what})` }
      : { zh: `往 ${hostText(info.hosts, true)} 写数据（脚本发出的 ${what}）`, en: `write data to ${hostText(info.hosts, false)} (a script sending ${what})` }
  }
  if (info.kind === 'remove') {
    const removes = info.removes ?? []
    const overwrites = info.overwrites ?? []
    const zh = [removes.length > 0 ? `删除工作区以外的${few(removes, true)}` : '', overwrites.length > 0 ? `移动文件并覆盖已有的${few(overwrites, true)}` : ''].filter(Boolean).join('，并')
    const en = [removes.length > 0 ? `delete ${few(removes, false)} outside the workspace` : '', overwrites.length > 0 ? `move files over ${few(overwrites, false)}, which are there already` : ''].filter(Boolean).join(', and ')
    return { zh, en }
  }
  if (info.kind === 'bulk') {
    const where = info.folders?.length ? few(info.folders, true) : '工作区以外'
    const whereEn = info.folders?.length ? few(info.folders, false) : 'outside the workspace'
    return info.count > 0
      ? { zh: `在${where}移动或改名 ${info.count} 个文件`, en: `move or rename ${info.count} files in ${whereEn}` }
      : { zh: `把${where}整个递归地移动或改名（数量认不出）`, en: `move or rename everything under ${whereEn}, recursively (it could not tell how many)` }
  }
  if (info.kind === 'screen') {
    const zh = info.keys && info.shot ? '在你的屏幕上按键、截屏' : info.keys ? '在你的屏幕上按键（切换前台窗口、模拟键盘）' : '截你的屏幕'
    const en = info.keys && info.shot ? 'press keys on your screen and take a screenshot of it' : info.keys ? 'press keys on your screen (bring a window to the front, type keys)' : 'take a screenshot of your screen'
    return { zh, en }
  }
  return undefined
}
/** What follows from it, for the card: { zh, en }, or undefined for another kind. Pure. */
export function bottomConsequence(info) {
  if (info.kind === 'net') return info.del
    ? { zh: '这是删除，删了在那边可能找不回。', en: 'This deletes; it may not be recoverable there.' }
    : { zh: '会改动那个平台上的数据，改错了要手动改回去。', en: 'It changes data on that platform; a wrong change has to be put back by hand.' }
  if (info.kind === 'remove') return { zh: '这些在你的工作区以外，删掉或被覆盖的文件可能找不回（网络共享上的删除不进回收站）。', en: 'These are outside your workspace; what is deleted or overwritten may be gone for good (a network share has no recycle bin).' }
  if (info.kind === 'bulk') return { zh: '你这次没说要全部整理，先确认范围对不对。', en: 'You did not ask for all of it this time; check the range first.' }
  if (info.kind === 'screen') return { zh: '会动到你正开着的窗口，你正在输入的内容可能被打乱；截屏会看到屏幕上的一切。', en: 'It acts on the windows you have open and may disturb what you are typing; a screenshot sees everything on the screen.' }
  return undefined
}
/** Kinds asked about with a card every time, never read from the user's words. */
export const ALWAYS_CARD = new Set(['close', 'remove', 'bulk', 'screen'])
export const BULK_MOST = 50

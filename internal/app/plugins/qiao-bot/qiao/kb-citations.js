// What a Bot's answer drew on from Qiao's knowledge base, for the chat: each
// search_knowledge hit and read_document a turn made becomes a `cite` chat item
// with its references, in the shape dsh-qiao-kb's own citationsOf gives (its
// client.js, "回答底部的引用"), so the citations slot that plugin fills
// (qiao.kb.citations) draws them as it does under an Agent mode answer.
// The feed hands the chat one event at a time, so a call is kept here until its
// result comes; a search result whose call was not seen (it lies on an earlier
// page) still reads on its own.
// Web pages go along too (2026-11-01): Bot mode hides tool calls, so where a Bot
// found something online is shown with the knowledge base sources. A web_search
// result gives each source it found (`read: false`); a web_fetch that got a page
// (HTTP 2xx) gives that page (`read: true`). Both are told apart by the result's
// `meta`, so they need no call. dsh-qiao-kb's slot draws them as link tags.
const PREFIX = 'mcp__qiao__'
const CITED = new Set(['search_knowledge', 'read_document'])
const CALLS_KEPT = 500

const str = value => (typeof value === 'string' && value !== '' ? value : null)
const parse = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** The documents one search or read cites; `name` is the tool name without its prefix. */
export function citationsOf(name, argsRaw, outputText) {
  const output = parse(outputText)
  if (output === null || typeof output !== 'object') return []
  if (name === 'search_knowledge') {
    return (Array.isArray(output.hits) ? output.hits : []).filter(hit => str(hit?.library_id) !== null && str(hit?.document_id) !== null).map(hit => ({
      libraryId: hit.library_id,
      documentId: hit.document_id,
      name: str(hit.file_name),
      libraryName: str(hit.library_name),
      fileType: str(hit.file_type),
      ordinal: typeof hit.citation?.ordinal === 'number' ? hit.citation.ordinal : null,
      location: hit.location ?? null,
    }))
  }
  if (name === 'read_document') {
    const args = (typeof argsRaw === 'string' ? parse(argsRaw) : argsRaw) ?? {}
    if (str(args.library_id) === null || str(args.document_id) === null) return []
    const doc = output.document ?? output
    return [{ libraryId: args.library_id, documentId: args.document_id, name: str(doc.file_name), libraryName: null, fileType: str(doc.file_type), ordinal: null, location: null }]
  }
  return []
}

const calls = new Map()
// Titles of pages a search found, for the same page when a Bot then reads it.
const titles = new Map()
const TITLE_CHARS = 120
const WEB_NOTE = /^External web content follows\..*$/m

const siteOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}
const oneLine = (text, max = TITLE_CHARS) => {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim()
  return line === '' ? null : [...line].slice(0, max).join('')
}
// The first line of a fetched page that reads like its title.
function pageTitle(text) {
  const at = String(text ?? '').search(WEB_NOTE)
  const body = at === -1 ? '' : String(text).slice(at).replace(WEB_NOTE, '')
  for (const raw of body.split('\n')) {
    const line = raw.replace(/^#+\s*/, '').trim()
    if (line.length >= 4 && !/^[[!|\-*>]/.test(line) && !/^https?:/.test(line)) return oneLine(line)
  }
  return null
}

/** The pages one web_search or web_fetch result cites, from its `meta`. */
export function webCitationsOf(meta, outputText) {
  if (meta === null || typeof meta !== 'object') return []
  if (Array.isArray(meta.sources)) {
    return meta.sources.filter(source => str(source?.url) !== null && /^https?:/i.test(source.url)).map((source) => {
      const title = oneLine(source.title)
      if (title !== null && !titles.has(source.url)) {
        titles.set(source.url, title)
        if (titles.size > CALLS_KEPT) titles.delete(titles.keys().next().value)
      }
      return { kind: 'web', url: source.url, title, site: siteOf(source.url), read: false }
    })
  }
  if (str(meta.url) !== null && /^https?:/i.test(meta.url) && Number.isInteger(meta.statusCode) && meta.statusCode >= 200 && meta.statusCode < 300) {
    return [{ kind: 'web', url: meta.url, title: titles.get(meta.url) ?? pageTitle(outputText), site: siteOf(meta.url), read: true }]
  }
  return []
}
const textOf = content => (Array.isArray(content) ? content : []).filter(part => part?.type === 'text').map(part => part.text).join('\n')

/**
 * The `cite` item a Session event makes, or undefined. A knowledge base call is
 * remembered (and makes no item); its result makes one when it cites anything.
 */
export function citationItem(event) {
  if (event?.type === 'tool/call') {
    const name = String(event.data?.name ?? '')
    if (name.startsWith(PREFIX) && CITED.has(name.slice(PREFIX.length))) {
      calls.set(String(event.data?.callId), { name: name.slice(PREFIX.length), argsRaw: event.data?.arguments ?? '' })
      if (calls.size > CALLS_KEPT) calls.delete(calls.keys().next().value)
    }
    return undefined
  }
  if (event?.type !== 'tool/result' || (event.surfaceOp !== undefined && event.surfaceOp !== 'append')) return undefined
  const message = event.data?.message
  if (message?.isError === true) return undefined
  if (event.data?.error !== undefined) return undefined
  const web = webCitationsOf(event.data?.meta, textOf(message?.content))
  if (web.length > 0) return { kind: 'cite', refs: web, time: event.time, ...(Number.isInteger(event.data?.turn) ? { turn: event.data.turn } : {}) }
  const callId = String(message?.source?.callId ?? message?.toolCallId ?? '')
  const call = calls.get(callId) ?? { name: 'search_knowledge', argsRaw: '' }
  const refs = citationsOf(call.name, call.argsRaw, textOf(message?.content))
  return refs.length === 0 ? undefined : { kind: 'cite', refs, time: event.time, ...(Number.isInteger(event.data?.turn) ? { turn: event.data.turn } : {}) }
}

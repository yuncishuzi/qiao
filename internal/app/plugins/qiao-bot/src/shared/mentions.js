// "@Name" is read by one rule everywhere: the group host picks who answers with it,
// and the client draws the same mentions in the bubbles, so what the user sees called
// is what gets called. Pure, so both sides import it.

export const ALL_WORDS = ['all', 'everyone', '所有人', '全体']
// The speaker names a group log and a Bot's own chat give the user ("User: …",
// "You: …"). A Bot with one of them would read as the user.
export const USER_NAMES = ['user', 'you']
// The name a group log line goes by. A Bot named before such names were refused still
// never reads as the user.
export const speakerOf = line => (line.botId !== undefined && USER_NAMES.includes(String(line.who ?? '').trim().toLowerCase()) ? `Bot "${line.who}"` : line.who)
// A letter, digit, "_" or "-" after a name means a longer word ("@Mi" in "@MiniMax"),
// and "/", "\" or a "." that goes on into a word mean a path: DSH writes a file
// reference as "@docs/guide.md", which must not call a Bot named Docs. A letter,
// digit, "_", "." or "/" before "@" means an address ("a@b", "medium.com/@Writer").
const NAME_GOES_ON = /^(?:[a-z0-9_\-/\\]|\.[a-z0-9_-])/i
const ADDRESS_BEFORE = /[a-z0-9_./]/i
// Code and Markdown links, with or without a title, are literal text.
const LITERAL = /```[\s\S]*?(?:```|$)|`[^`\n]*`|\[[^\]\n]*\]\([^)\s]*(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)/g
// Qiao: a message may open with a quote, the "> " lines the Bot page writes when the
// user quotes part of an earlier message (dsh-qiao-bot's withQuote). Those lines are
// what someone already said, so an "@Name" in them calls nobody.
const LEADING_QUOTE = /^(?: {0,3}>[^\n]*(?:\n|$))+/

const fitsAt = (text, at, word) => text.slice(at, at + word.length).toLowerCase() === word.toLowerCase()
  && !NAME_GOES_ON.test(text.slice(at + word.length))
const overlaps = (spans, start, end) => spans.some(span => start < span.end && span.start < end)

// What a Bot may be named: something "@" can call without a second reading.
export function nameProblem(name) {
  const text = String(name ?? '').trim()
  if (text === '') return 'A Bot needs a name'
  if (/[@`\r\n]/.test(text)) return 'A Bot name cannot contain @, ` or a line break'
  if (ALL_WORDS.includes(text.toLowerCase())) return `"${text}" calls everyone in a group, so it cannot be a Bot name`
  if (USER_NAMES.includes(text.toLowerCase())) return `"${text}" stands for the user in a chat, so it cannot be a Bot name`
  return undefined
}

// DSH writes each referenced conversation into the message once as "@label"; that one
// occurrence per listed label is a reference, not a call. Longest labels go first so
// "@K notes" is never read as the label "K".
export function referenceSpans(text, labels = []) {
  const spans = []
  for (const label of [...labels].sort((a, b) => b.length - a.length)) {
    const mention = `@${label}`
    for (let at = text.indexOf(mention); at !== -1; at = text.indexOf(mention, at + 1)) {
      const end = at + mention.length
      if ((at > 0 && ADDRESS_BEFORE.test(text[at - 1])) || NAME_GOES_ON.test(text.slice(end)) || overlaps(spans, at, end)) continue
      spans.push({ start: at, end, label })
      break
    }
  }
  return spans.sort((a, b) => a.start - b.start)
}

// Inline code that holds one call and nothing else, "`@Name`" or "`@all`", is that call:
// models wrap names in code out of habit, and on 2026-11-08 a hand-off written as
// "`@阿岚` 可以起全量了" called nobody, so the release never started.
const onlyCall = (literal, names) => {
  const inner = /^`([^`\n]*)`$/.exec(literal)?.[1]?.trim()
  if (inner === undefined || !inner.startsWith('@')) return false
  const name = inner.slice(1).toLowerCase()
  return names.some(entry => entry.name.toLowerCase() === name) || ALL_WORDS.includes(name)
}

// The names "@" can call: each Bot's own, then the names it had before a rename
// (`formerNames`) that no Bot goes by now, so "@小巧" written before 小巧 was renamed
// still calls it. A span says which name was written (`as`) when it was a former one.
export function callNames(bots) {
  const current = new Set(bots.filter(bot => bot?.name).map(bot => bot.name.toLowerCase()))
  return bots.filter(bot => bot?.name).flatMap(bot => [
    { bot, name: bot.name },
    ...(Array.isArray(bot.formerNames) ? bot.formerNames : []).filter(name => typeof name === 'string' && name !== '' && !current.has(name.toLowerCase())).map(name => ({ bot, name, former: true })),
  ])
}

// Every "@Name" and "@all" outside code, links and references, in order. Longest names
// match first, so "@新 Bot 2" is never "@新 Bot"; a name may hold spaces.
export function mentionSpans(text, bots, { references = [] } = {}) {
  const value = String(text ?? '')
  const byLength = callNames(bots).sort((a, b) => b.name.length - a.name.length)
  const quoted = LEADING_QUOTE.exec(value)?.[0].length ?? 0
  const skip = [
    ...(quoted > 0 ? [{ start: 0, end: quoted }] : []),
    ...[...value.matchAll(LITERAL)].filter(match => !onlyCall(match[0], byLength)).map(match => ({ start: match.index, end: match.index + match[0].length })),
    ...referenceSpans(value, references),
  ]
  const spans = []
  for (let at = value.indexOf('@'); at !== -1; at = value.indexOf('@', at + 1)) {
    if ((at > 0 && ADDRESS_BEFORE.test(value[at - 1])) || overlaps(skip, at, at + 1)) continue
    const hit = byLength.find(candidate => fitsAt(value, at + 1, candidate.name))
    const all = hit ? undefined : ALL_WORDS.find(word => fitsAt(value, at + 1, word))
    if (!hit && !all) continue
    const end = at + 1 + (hit ? hit.name.length : all.length)
    spans.push(hit ? { start: at, end, bot: hit.bot, ...(hit.former ? { as: hit.name } : {}) } : { start: at, end, all: true })
    at = end - 1
  }
  return spans
}

// Qiao (group @ to people, kb design 2026-12-11 §2): the "@word"s of a text that call nobody, read
// by the same rule as mentionSpans (code, links, references and an opening quote are literal; "a@b"
// and "@docs/guide.md" are no calls). `bots` are every name a call may take; what is left is a
// name nobody here goes by ("@小沈", "@158"). Each word once, in order.
const STRAY_WORD = /^[^\s@,，。.!！?？:：;；、()（）[\]【】{}"'“”‘’<>《》/\\`*~]{1,24}/
export function strayMentions(text, bots, { references = [] } = {}) {
  const value = String(text ?? '')
  const byLength = callNames(bots).sort((a, b) => b.name.length - a.name.length)
  const quoted = LEADING_QUOTE.exec(value)?.[0].length ?? 0
  const skip = [
    ...(quoted > 0 ? [{ start: 0, end: quoted }] : []),
    ...[...value.matchAll(LITERAL)].filter(match => !onlyCall(match[0], byLength)).map(match => ({ start: match.index, end: match.index + match[0].length })),
    ...referenceSpans(value, references),
    ...mentionSpans(value, bots, { references }),
  ]
  const words = []
  for (let at = value.indexOf('@'); at !== -1; at = value.indexOf('@', at + 1)) {
    if ((at > 0 && ADDRESS_BEFORE.test(value[at - 1])) || overlaps(skip, at, at + 1)) continue
    const word = STRAY_WORD.exec(value.slice(at + 1))?.[0]
    if (word === undefined || NAME_GOES_ON.test(value.slice(at + 1 + word.length))) continue
    if (!words.includes(word)) words.push(word)
  }
  return words
}

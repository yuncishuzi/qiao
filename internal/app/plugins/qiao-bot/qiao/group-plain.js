// 极简模式 in groups (Bot spec §35.5, 2026-11-20): what the user reads of a Bot's group
// message is a plain rewrite; the Bots go on reading the message itself.
//
// A group message has two readers. The other members build on it, so it carries paths,
// figures and commands; the user reads the same line and, with 极简模式 on, wants none of
// that. Telling the members to write plainly would cost the team its hand-offs, and a
// member writing two versions depends on the model remembering to. So the host keeps a
// second text beside the message:
//
// - the group's log, read_group_chat and every prompt keep the message as written;
// - once a Bot's message is in the group, the host asks a light model for a rewrite (one
//   call, thinking off): a hand-off or an answer to a member becomes one sentence, a
//   result for the user a few. A message that is itself what the user asked for (a text,
//   a list, a translation) and one already short and plain stay as they are (KEEP);
// - the rewrite is kept by the message's text (qiao-group-plain.json beside the team, the
//   last KEPT per group), and goes out on the chat items the pages read: `plain` once it
//   is there, `plainPending` while the call runs, `pk` to match a later `room` feed
//   event `{ roomId, plain: { pk, text } }`. The pages show it only with 极简模式 on;
// - while the call runs the page shows a placeholder, never the message itself: seeing the
//   message and then its rewrite in its place reads as a jump (user, 2026-11-20). Only a
//   call that fails, answers KEEP, or takes longer than PLAIN_WAIT_MS shows the message as
//   written (text: null); a rewrite that comes after that is kept for later reads of the
//   group but does not replace what the open pages already show.
//
// Rewrites are made only while 极简模式 is on. Messages from before stay as written.
//
// Since 2026-11-25 no rewrite is asked for any more (user: the wait for the tidying, 「正在整理…」,
// read badly): under 工作过程 极简 the lines between Bots show as their rows' status instead
// (qiao/group-process.js), and the lines for the user are written plainly already (§35.3). What
// is left here reads the rewrites kept from before, so older messages still show them under 极简.
// The prompt and helpers below stay for those tests and for reading what is kept.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { replaceFile } from '../src/host/files.js'

export const PLAIN_FILE = 'qiao-group-plain.json'
export const PLAIN_WAIT_MS = 30_000
export const KEPT = 400
const SHORT = 40
const HEAD_READ = 3500
const TAIL_READ = 1500
const PLAIN_MAX = 600
// Marks of a message written for a Bot: code, paths, addresses, identifiers, long numbers.
const TECHNICAL = /[`\\/_{}<>=#$|]|https?:|\d{5,}/

export const PLAIN_SYSTEM = [
  'You rewrite one message a Bot posted in a team group chat, for the user, who is not technical and wants only the gist. The other Bots read the message itself, so nothing is lost by leaving things out: be brief.',
  'Write as the Bot that posted it, in the first person, in the language of the message, the way one would say it aloud to a colleague:',
  '- a message that hands work to a member ("@Name …"): one short sentence — who is asked, and for what, as a few words. Leave out how to do it, the format, where to save it and the conditions. Keep every @Name exactly as written;',
  '- a message that answers or reports to another member: one short sentence — that it is done, and at most the one finding that matters. No run of figures;',
  '- a result for the user: at most four short sentences — what is done or found, and what the user must decide or do, with only the figures, names and dates they need for that. A question to the user stays a question.',
  'Leave out how it was done: steps, file paths and file names, commands, code, error text, tool and model names, identifiers. Say units and jargon in everyday words ("每人每月 39 元", not "¥39/seat/月"). Add nothing the message does not say. No headings, no lists, no Markdown.',
  'When the message is itself what the user asked for — a piece of writing, a list, a translation, an answer whose content is the point — or is already short and plain, answer with the single word KEEP.',
  'Answer with the rewritten message only, or KEEP.',
].join('\n')

export const plainKey = text => createHash('sha1').update(String(text ?? '').trim()).digest('hex').slice(0, 16)

// A message short enough and free of technical marks is plain already: no call.
export const needsPlain = (text) => {
  const said = String(text ?? '').trim()
  return said !== '' && (said.length >= SHORT || TECHNICAL.test(said))
}

// What the model reads of a long message: its start and its end, where results stand.
export function shownFor(text) {
  const said = String(text ?? '').trim()
  if (said.length <= HEAD_READ + TAIL_READ) return said
  return `${said.slice(0, HEAD_READ)}\n…\n${said.slice(-TAIL_READ)}`
}

export const plainRequest = ({ name, members, text }) => [
  `Posted by: ${name ?? 'a Bot'}`,
  members.length > 0 ? `Other members of the group (Bots): ${members.join(', ')}` : '',
  `Message:\n${shownFor(text)}`,
].filter(Boolean).join('\n\n')

// The model's answer → the rewrite, or null to keep the message as written.
export function plainFrom(reply, text) {
  const said = String(reply ?? '').trim().replace(/^["“「]+|["”」]+$/g, '').trim()
  if (said === '' || /^KEEP[.。]?$/i.test(said)) return null
  // A rewrite longer than the message helps nobody.
  if (said.length >= String(text ?? '').trim().length) return null
  return said.length > PLAIN_MAX ? `${said.slice(0, PLAIN_MAX)}…` : said
}

// The user's own model for small jobs (dsh-qiao-local lib/roles.js: the one picked in Settings, else a
// light one of the default model's service, else the default model), when the team can use it.
export function lightOf(entries) {
  const route = globalThis[Symbol.for('qiao.own-models')]?.smallNow?.()
  if (!route) return undefined
  const usable = (Array.isArray(entries) ? entries : []).some(entry => entry?.needsKey !== true && entry?.provider === route.provider && entry?.id === route.model)
  return usable ? { provider: route.provider, model: route.model } : undefined
}

export function install(rt) {
  const path = typeof rt.home === 'string' ? join(rt.home, PLAIN_FILE) : undefined

  // { [roomId]: { [pk]: rewrite, or '' to keep the message as written } }
  let store
  let reading
  let writing = Promise.resolve()
  // One read for every caller: a second one while the file is read waits for it.
  function read() {
    reading ??= (async () => {
      let value = {}
      try {
        if (path !== undefined) {
          const parsed = JSON.parse(await readFile(path, 'utf8'))
          if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) value = parsed
        }
      } catch { /* none yet */ }
      store = value
      return store
    })()
    return reading
  }
  const save = () => {
    if (path === undefined || rt.readOnly?.() !== undefined) return writing
    writing = writing.then(async () => {
      await mkdir(rt.home, { recursive: true })
      const temp = `${path}.${process.pid}.tmp`
      await writeFile(temp, JSON.stringify(store))
      await replaceFile(temp, path)
    }).catch(error => rt.warn?.('ds-bot: group rewrites not saved: %s', error?.message ?? error))
    return writing
  }

  // The chat item with its stored rewrite, if it had one.
  function attach(roomId, item) {
    if (item?.kind !== 'bot' || typeof item.text !== 'string') return item
    const pk = plainKey(item.text)
    const known = store?.[roomId]?.[pk]
    return typeof known === 'string' && known !== '' ? { ...item, pk, plain: known } : item
  }

  // What the pages read: pages of the group, the running round, and feed items.
  const page = rt.roomChatPage
  if (typeof page === 'function') {
    rt.roomChatPage = async (roomId, cursor) => {
      const [value] = await Promise.all([page(roomId, cursor), read()])
      return { ...value, items: value.items.map(item => attach(roomId, item)) }
    }
  }
  const live = rt.roomLive
  if (typeof live === 'function') {
    rt.roomLive = async (roomId) => {
      const [value] = await Promise.all([live(roomId), read()])
      return { ...value, running: (value.running ?? []).map(round => ({ ...round, items: (round.items ?? []).map(item => attach(roomId, item)) })) }
    }
  }
  const items = rt.roomItems
  if (typeof items === 'function') rt.roomItems = (events, roomId) => items(events, roomId).map(item => attach(roomId, item))

  // A deleted group takes its rewrites with it.
  const forget = async (roomId) => {
    const all = await read()
    if (all[roomId] === undefined) return
    delete all[roomId]
    await save()
  }

  // Read early, so the first feed item after a start finds the rewrites.
  if (path !== undefined) void read()

  Object.assign(rt, { qiaoPlainAttach: attach, qiaoPlainForget: forget, qiaoPlainReady: read })
}

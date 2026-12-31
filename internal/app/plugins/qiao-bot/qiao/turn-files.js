// The files Bots write, turn by turn (Bot spec §21.3 parts 3 and 4).
//
// - Who is changing a file: a Bot that writes or edits a file owns it while the turn that
//   wrote it runs, and while the work that turn did is still open. Another Bot's write or
//   edit of that file is refused, with who has it and what to do instead. In the bot lab
//   (2026-11-02) the Main Bot and a member changed the same file at once and overwrote
//   each other; the prompt said "once a Bot works on a file, do not edit it yourself".
//   Files written by shell commands are not seen here.
// - Files the user should get: a turn the user reads that wrote deliverables (documents,
//   decks, sheets, pictures) and presented none hands them over itself when it ends, as
//   the present tool does; so does the turn that reports a request whose parts other Bots
//   made, with the files they wrote for it. Qiao does not show tool calls, so a file a
//   Bot only wrote was never seen; the prompt said "call present on it". Not scratch files
//   in the system's temp folders, not a file the Session already handed over unchanged; of a
//   kind the reply names files of, only the named ones, and past the limit the latest
//   (2026-11-27: a report put six debug renders from /tmp under the reply instead of the result).
// - Pictures a reply shows as Markdown (`![1024x1024](/…/a.png)`, `<img src>`): the chat does
//   not load files from the computer, so only the alt text showed (2026-11-09: 小巧's first
//   reply with a picture showed its size and nothing else). Such a picture, wherever it is,
//   is handed over when the turn ends unless the turn presented it.
// - Pictures the knowledge base's generate_image made (mcp__qiao__generate_image): dsh-qiao-kb saves
//   them into the Session's folder and its result lists their paths (`{"images":[{"path":…}]}`,
//   relative to that folder). They count as written by the turn and as shown in it, so the turn
//   the user reads hands them over even when it presented something else, and a member's go up
//   with the work it did; the user sees the pictures under the reply without the model writing
//   Markdown (image-generation spec §5.2, 2026-11-27).
// - Files that came back from another computer with the answer to work handed there
//   (qiao/remote-work.js, Bot spec §20.17) go the same way: they count as written for that
//   work, and the turn that reports it hands them over, whatever their folder or kind.
import { realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { isSearchFile } from '../../dsh-qiao-search/tool.js'

export const WRITE_TOOLS = new Set(['write', 'edit', 'str_replace_editor', 'str_replace_based_edit_tool', 'apply_patch'])
export const DELIVERABLE = new Set(['.docx', '.pptx', '.xlsx', '.pdf', '.csv', '.html', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.md'])
// What shell commands write that counts: Office files, PDFs and pictures, by their path in the
// command (a picture is often made by a script: `python gen.py -o /…/poster.png`). A quoted
// path may have spaces (`"/Users/x/Library/Application Support/…/cat.png"`: on 2026-11-27 none
// of a member's outputs in the Bot folder were seen, only its scratch files in /tmp); an
// unquoted one may escape them (`/a/My\ Pics/b.png`).
const SHELL_EXT = '(?:docx|pptx|xlsx|pdf|png|jpe?g|webp|gif|svg)'
const SHELL_QUOTED = [new RegExp(`"((?:/|~/)[^"\\n]*?\\.${SHELL_EXT})"`, 'gi'), new RegExp(`'((?:/|~/)[^'\\n]*?\\.${SHELL_EXT})'`, 'gi')]
const SHELL_BARE = new RegExp(`(?:^|[\\s=(])((?:/|~/)(?:[^\\s'"\\\\;|&()<>]|\\\\.)+\\.${SHELL_EXT})(?=$|[\\s;|&)>])`, 'gi')
/** The absolute (or `~/`) paths of Office files, PDFs and pictures a shell command names. */
export function shellPaths(command) {
  const text = String(command ?? '')
  const out = []
  for (const re of SHELL_QUOTED) for (const match of text.matchAll(re)) out.push(match[1])
  for (const match of text.matchAll(SHELL_BARE)) out.push(match[1].replace(/\\(.)/g, '$1'))
  return [...new Set(out)]
}
const PICTURE = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'])
// A picture in reply text: Markdown `![alt](src "title")` or `<img src="…">`.
// Models write paths with spaces unescaped (`![图](/Users/x/My Pics/a.png)`), so a source runs to the `)`.
const MD_IMAGE = /!\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^)\n]+?))(?:\s+"[^"\n]*")?\s*\)/g
const HTML_IMAGE = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi
/** The local files a reply's text shows as pictures, as written (http, data: and blob: sources left out). */
export function shownPictures(text) {
  const out = []
  for (const re of [MD_IMAGE, HTML_IMAGE]) {
    for (const match of String(text ?? '').matchAll(re)) {
      let src = (match[1] ?? match[2]).trim()
      if (/^file:\/\//i.test(src)) src = src.replace(/^file:\/\/(?:localhost)?/i, '')
      else if (/^(?:[a-z][a-z0-9+.-]+:|\/\/)/i.test(src)) continue
      try { src = decodeURI(src) } catch {}
      if (PICTURE.has(extname(src).toLowerCase())) out.push(src)
    }
  }
  return out
}
const textOf = content => (Array.isArray(content) ? content : [])
  .filter(block => block?.type === 'text' && typeof block.text === 'string')
  .map(block => block.text)
  .join('\n')
export const PRESENT_MAX = 6
const PRESENT_CALL = 'qiao-auto-present'

// Paths that are not for the user: dot folders and dependency folders.
export const forUser = path => !path.split(sep).some(part => part.startsWith('.') || part === 'node_modules' || part === '__pycache__')
// The system's scratch folders. A Bot's working files there (a member's debug renders in
// /tmp/cutout, 2026-11-27) are not for the user unless the Bot works in that folder.
const SCRATCH = [...new Set([tmpdir(), '/tmp', '/private/tmp', '/var/tmp', '/private/var/tmp', '/var/folders', '/private/var/folders'].flatMap((path) => {
  try { return [path, realpathSync(path)] } catch { return [path] }
}))]
const insideAny = (path, folders) => folders.some(folder => inside(folder, path))
export const scratch = path => insideAny(path, SCRATCH)
// Whether a reply names a file: its name, not as part of a longer one (`a.png` is not in `data.png`).
export function namesFile(text, path) {
  const name = basename(path)
  if (name === '') return false
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    const before = text[at - 1] ?? ''
    const after = text[at + name.length] ?? ''
    if (!/[\p{L}\p{N}_.-]/u.test(before) && !/[\p{L}\p{N}_-]/u.test(after)) return true
  }
  return false
}
// Files a Session already handed the user, with the change time they had then: a later turn
// does not hand an unchanged one again (2026-11-27: a report re-sent the file the turn before
// had presented). Kept for the latest files of each Session.
const GIVEN_KEPT = 200
export const deliverable = path => DELIVERABLE.has(extname(path).toLowerCase()) && forUser(path)

const argsOf = (raw) => {
  if (raw !== null && typeof raw === 'object') return raw
  try { return JSON.parse(raw ?? '{}') } catch { return {} }
}
export const GENERATE_IMAGE = 'mcp__qiao__generate_image'
// Whether a path a generate_image result lists can be trusted: only `生成的图片/…` relative to
// the Session's folder, `/`-separated, no empty, `.` or `..` parts, no backslash, not starting
// with `/`, `~` or a drive, a picture extension. The same check is in dsh-qiao-kb (lib/image-save.js
// isGeneratedImagePath, and client.js for the answer's pictures): plugins do not import each other,
// so change all three together (scripts/kb/image-save.test.mjs compares them).
export function isGeneratedImagePath(path) {
  if (typeof path !== 'string' || path === '' || path.length > 512 || /[\\\u0000-\u001f]/.test(path)) return false
  const parts = path.split('/')
  if (parts.length < 2 || parts[0] !== '生成的图片') return false
  if (parts.some(part => part === '' || part === '.' || part === '..')) return false
  return /\.(?:png|jpe?g|webp)$/i.test(parts[parts.length - 1])
}
const inside = (parent, child) => {
  const rel = relative(parent, child)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
/** The saved pictures a generate_image result lists (paths as written, relative to the Session's folder; untrusted ones left out). */
export function generatedImages(content) {
  const text = typeof content === 'string' ? content : textOf(content)
  try {
    const value = JSON.parse(text)
    return (Array.isArray(value?.images) ? value.images : [])
      .map(image => image?.path)
      .filter(isGeneratedImagePath)
  } catch {
    return []
  }
}
const pathArg = args => [args?.file_path, args?.path, args?.target_file].find(value => typeof value === 'string' && value.trim() !== '')

export function install(rt) {
  const { ctx, state } = rt
  const works = () => state.works ?? {}
  // path → { botId, sessionId, turn, work }
  const owners = new Map()
  // sessionId → { turn, start, files: Set, presented, work, hidden }
  const turns = new Map()
  // work id → Set of files written for it, carried up to the work above when it closes
  const workFiles = new Map()
  // Files another computer sent back with an answer: handed over though not in a Bot folder.
  const received = new Set()
  // generate_image calls still waiting for their result: callId → sessionId
  const imageCalls = new Map()
  // sessionId → Map(path → mtimeMs) of what it handed over (present or here)
  const given = new Map()
  const mtimeOf = (path) => {
    try {
      const info = statSync(path)
      return info.isFile() ? info.mtimeMs : undefined
    } catch {
      return undefined
    }
  }
  const noteGiven = (sessionId, paths) => {
    const files = given.get(sessionId) ?? new Map()
    for (const path of paths) {
      const at = mtimeOf(path)
      if (at === undefined) continue
      files.delete(path)
      files.set(path, at)
    }
    while (files.size > GIVEN_KEPT) files.delete(files.keys().next().value)
    given.set(sessionId, files)
  }
  const givenBefore = (sessionId, path) => {
    const at = given.get(sessionId)?.get(path)
    return at !== undefined && at === mtimeOf(path)
  }
  // Where a Session's Bot works: its folder, the team's, and its groups'.
  const workFolders = (session) => {
    const self = rt.selfOf(session?.id)
    return [folderOf(session), rt.teamFolder?.(), ...Object.values(state.rooms ?? {}).filter(room => room.workDir && room.members?.includes(self)).map(room => room.workDir)].filter(folder => typeof folder === 'string' && folder !== '')
  }

  const folderOf = session => rt.sessionFolder?.(session)
  const full = (path, session) => {
    if (path.startsWith('~/') && typeof process.env.HOME === 'string') return resolve(process.env.HOME, path.slice(2))
    if (isAbsolute(path)) return resolve(path)
    const folder = folderOf(session)
    return folder ? resolve(folder, path) : undefined
  }
  const active = owner => rt.live.get(owner.sessionId)?.turn === owner.turn
    || (owner.work !== undefined && works()[owner.work]?.to === owner.botId)

  const record = (session, path) => {
    const id = session?.id
    const self = rt.selfOf(id)
    if (self === undefined || rt.botOf(self) === undefined) return
    const entry = turns.get(id)
    const turn = rt.live.get(id)?.turn
    const work = rt.workOf?.(rt.live.get(id)?.info)
    owners.set(path, { botId: self, sessionId: id, turn, work })
    // The row this turn works on keeps what it wrote (qiao/partial.js, Bot spec §41.1).
    rt.qiaoRowWrote?.(id, path, session)
    // What the Bot keeps writing for the user (qiao/work-patterns.js, workbench spec §17).
    rt.qiaoWorkWrote?.(id, path)
    if (entry !== undefined && entry.turn === turn) entry.files.add(path)
    // Scratch files go nowhere with the work, unless the Bot works in that folder.
    if (work !== undefined && (!scratch(path) || insideAny(path, workFolders(session)))) {
      const files = workFiles.get(work) ?? new Set()
      files.add(path)
      workFiles.set(work, files)
    }
  }

  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (id === undefined || !rt.isBotSession?.(id)) return
    if (event.type === 'turn/start') {
      turns.set(id, { turn: event.data?.turn, start: event.time ?? Date.now(), files: new Set(), presented: false, given: new Set(), shown: new Set(), text: '' })
    } else if (event.type === 'assistant/message') {
      const entry = turns.get(id)
      if (entry === undefined) return
      const said = textOf(event.data?.message?.content)
      // The reply is the turn's last words; what it said on the way is not (「先看下 draft_v1.png」).
      if (said.trim() !== '') entry.text = said
      for (const src of shownPictures(said)) {
        const absolute = full(src, session)
        if (absolute !== undefined) entry.shown.add(absolute)
      }
    } else if (event.type === 'tool/call') {
      const name = String(event.data?.name ?? '')
      const args = argsOf(event.data?.arguments)
      if (name === GENERATE_IMAGE) {
        if (typeof event.data?.callId === 'string') imageCalls.set(event.data.callId, id)
      } else if (WRITE_TOOLS.has(name)) {
        const path = pathArg(args)
        const absolute = path === undefined ? undefined : full(path, session)
        if (absolute !== undefined) record(session, absolute)
      } else if (name === 'bash' && typeof args.command === 'string') {
        for (const path of shellPaths(args.command)) {
          const absolute = full(path, session)
          if (absolute !== undefined) record(session, absolute)
        }
      }
    } else if (event.type === 'tool/result') {
      const message = event.data?.message
      const callId = event.data?.callId ?? message?.source?.callId
      if (typeof callId !== 'string' || imageCalls.get(callId) !== id) return
      imageCalls.delete(callId)
      if (message?.isError === true) return
      const entry = turns.get(id)
      const folder = folderOf(session)
      for (const path of generatedImages(message?.content)) {
        if (!folder) break
        const absolute = resolve(folder, path)
        // Where it really is, links resolved: inside the Session's folder or not taken at all.
        try {
          if (!inside(realpathSync(folder), realpathSync(absolute))) continue
        } catch {
          continue
        }
        record(session, absolute)
        entry?.shown.add(absolute)
      }
    } else if (event.type === 'deliverables/presented') {
      const entry = turns.get(id)
      const paths = (Array.isArray(event.data?.files) ? event.data.files : []).map(file => (typeof file === 'string' ? file : file?.path)).filter(path => typeof path === 'string' && path !== '')
      noteGiven(id, paths.map(path => full(path, session) ?? path))
      if (entry !== undefined && event.data?.callId !== PRESENT_CALL) {
        const searched = paths.filter(path => isSearchFile(session, path))
        if (searched.length > 0) entry.searched = [...(entry.searched ?? []), ...searched]
        entry.presented = true
        for (const file of Array.isArray(event.data?.files) ? event.data.files : []) {
          const path = typeof file === 'string' ? file : file?.path
          if (typeof path === 'string' && path !== '') entry.given.add(full(path, session) ?? path)
        }
      }
    } else if (event.type === 'turn/end') {
      const entry = turns.get(id)
      turns.delete(id)
      for (const [callId, sessionId] of imageCalls) if (sessionId === id) imageCalls.delete(callId)
      if (entry === undefined || event.data?.reason?.kind !== 'completed') return
      // Publish only after present succeeded and its turn is visible. This
      // includes files found in a different workspace or old Agent session.
      if ((state.exchangeTurns?.[id] ?? []).includes(entry.turn)) return
      if (entry.searched?.length) rt.notePresented?.(id, entry.searched.map(path => ({ path })))
      if (!rt.chatOwners?.has(id)) return
      const handOver = (paths) => {
        if (paths.length === 0) return
        noteGiven(id, paths)
        setImmediate(() => {
          try {
            session.append('deliverables/presented', { turn: entry.turn, callId: PRESENT_CALL, files: paths.map(path => ({ path })) })
          } catch (error) {
            rt.warn('ds-bot: files of %s not handed over: %s', id, error)
          }
        })
      }
      // Pictures its reply showed and did not present: the user is reading that reply now.
      const shown = [...entry.shown].filter(path => !entry.given.has(path) && forUser(path) && (() => {
        try {
          return statSync(path).isFile()
        } catch {
          return false
        }
      })())
      if (entry.presented) return handOver(shown.slice(0, PRESENT_MAX))
      // A turn that handed work on and still waits for it hands over its own files with the
      // report, together with what the others made.
      // A post to a group counts too: what it wrote is the group's working material.
      const opened = Object.entries(works()).find(([, work]) => work.root === true && work.session === id && (work.open.length > 0 || (work.groups?.length ?? 0) > 0) && work.at >= entry.start)
      if (opened !== undefined) {
        const files = workFiles.get(opened[0]) ?? new Set()
        const folders = workFolders(session)
        for (const path of entry.files) if (!shown.includes(path) && (!scratch(path) || insideAny(path, folders))) files.add(path)
        workFiles.set(opened[0], files)
        return handOver(shown.slice(0, PRESENT_MAX))
      }
      // Its own files only from the folder it works in (or its groups'), not scratch elsewhere;
      // what other Bots wrote for the request it reports goes as it is (scratch was left out
      // when they wrote it).
      const folders = [folderOf(session), ...Object.values(state.rooms ?? {}).filter(room => room.workDir && room.members?.includes(rt.selfOf(id))).map(room => room.workDir)].filter(Boolean)
      const inFolder = path => (folders.length === 0 ? !scratch(path) : folders.some(folder => path === folder || path.startsWith(`${folder}${sep}`)))
      const files = new Set([...entry.files].filter(inFolder))
      for (const path of entry.reported ?? []) files.add(path)
      const candidates = [...files].flatMap((path) => {
        if (shown.includes(path) || !(received.has(path) || deliverable(path))) return []
        const at = mtimeOf(path)
        if (at === undefined || at < (entry.reported?.has(path) ? 0 : entry.start - 1000)) return []
        // Handed over before and not changed since (a member's late answer after the report).
        if (givenBefore(id, path)) return []
        return [{ path, at }]
      })
      // The reply names some of them: of the kinds it named, only the named ones go (2026-11-27:
      // it named cat-transparent.png, not the _vision backup beside it); other kinds still go
      // (「PPT 做好了：竞品.pptx，配图也在文件夹里」 hands over the pictures too).
      const named = candidates.filter(file => namesFile(entry.text, file.path))
      const namedKinds = new Set(named.map(file => extname(file.path).toLowerCase()))
      let fresh = candidates.filter(file => named.includes(file) || !namedKinds.has(extname(file.path).toLowerCase()))
      // Too many: the latest, which the final result usually is, in the order they came.
      const room = Math.max(0, PRESENT_MAX - shown.length)
      if (fresh.length > room) {
        const latest = new Set([...fresh].sort((a, b) => b.at - a.at).slice(0, room))
        fresh = fresh.filter(file => latest.has(file))
      }
      handOver([...shown, ...fresh.map(file => file.path)].slice(0, PRESENT_MAX))
    }
  })

  // At the turn's first step: whether the user reads it, and for the turn that reports a
  // request, the files written for it.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (payload.step !== 1) return decision
    const id = payload.agent?.id
    const entry = turns.get(id)
    if (entry === undefined) return decision
    const info = rt.live.get(id)?.info
    const turn = rt.live.get(id)?.turn
    const work = rt.workOf?.(info)
    if (work !== undefined && rt.qiaoIsRoot?.(work)) {
      entry.root = work
      entry.reported = new Set(workFiles.get(work) ?? [])
    }
    return decision
  })

  // A work that closes hands its files to the work above it.
  const closeWork = rt.closeWork
  rt.closeWork = (id, name, text) => {
    const parent = closeWork(id, name, text)
    const files = workFiles.get(id)
    workFiles.delete(id)
    if (files !== undefined && parent !== undefined) {
      const above = workFiles.get(parent) ?? new Set()
      for (const path of files) above.add(path)
      workFiles.set(parent, above)
    }
    return parent
  }

  // Writing a file another Bot is changing.
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!WRITE_TOOLS.has(exec.name)) return next()
    const session = exec.agent?.session
    const sessionId = session?.id ?? exec.agent?.id
    if (sessionId === undefined || !rt.isBotSession?.(sessionId)) return next()
    const path = pathArg(argsOf(exec.arguments))
    const absolute = path === undefined ? undefined : full(path, session ?? exec.agent)
    const owner = absolute === undefined ? undefined : owners.get(absolute)
    const self = rt.selfOf(sessionId)
    if (owner === undefined || owner.botId === self || !active(owner)) return next()
    const name = rt.botOf(owner.botId)?.name ?? 'Another Bot'
    const room = rt.roomOf(rt.groupOwners?.get(owner.sessionId)?.roomId)
    const how = room ? `@${name} in "${room.name}"` : `message_bot to ${name}`
    const takeOver = rt.isMain(self) ? ` To take the work over, stop ${name} first.` : ''
    return { kind: 'deny', reason: `Not written: ${name} is changing ${absolute} for the work it is doing now. Send the change to ${name} (${how}) instead; two writers on one file overwrite each other.${takeOver}` }
  })

  rt.qiaoFileOwner = path => owners.get(resolve(path))
  // The deliverables written for work `id` so far (qiao/remote-work.js sends them back with
  // the answer to work from another computer).
  rt.qiaoWorkFiles = id => [...(workFiles.get(id) ?? [])].filter(deliverable)
  // Files that came back with the answer to work `id`, saved on this computer.
  rt.qiaoReceivedFiles = (id, paths) => {
    const files = workFiles.get(id) ?? new Set()
    for (const path of paths) {
      received.add(path)
      files.add(path)
    }
    workFiles.set(id, files)
  }
}

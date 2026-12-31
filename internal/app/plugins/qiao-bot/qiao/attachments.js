// Pictures and files in Qiao's own Bot chats. Upstream sends from DSH's own
// composer, which uploads them itself, so its `send` takes text only; Qiao draws
// its own composer, so here:
//  - `send` also takes `images` ({ data, mediaType, name }, base64) and `files`
//    ({ data, name }, base64; 100 MB each, a video 200 MB), and `paths`: files on this
//    computer the user picked from the phone (§24), read here from disk, so they never
//    travel through the phone or the relay. Same limits; nothing from Qiao's own data. Such a message does not go through DSH's prompt
//    admission, which turns pictures away when the Bot's model declares no image
//    input: DS Bot reads pictures out for those models itself (src/host/images.js),
//    just before the request. So this stores both in DSH's attachment store and
//    hands the user message to the Bot's Agent the way the admission does;
//  - each user item in `chat` and `room-chat` lists its `attachments`
//    ({ kind: 'image' | 'file', id, sessionId, name?, size?, mediaType? });
//  - `attachment` ({ sessionId, attachmentId }) reads one picture back, through
//    DSH's own check that the picture is in that Session's log;
//  - GET /api/bot/file?sessionId&id&name&bytes streams one file back for a
//    download (DSH checks the size and sha256 as it reads).
// And the files a Bot hands the user with DSH's `present` tool (a
// deliverables/presented event in its chat): a `files` chat item each, and
// GET /api/bot/presented?sessionId&path serves one of them. Only a path that
// Session presented is served (or a finished task lists, or the idle tidy wrote for the Bot whose
// own chat it is), never any other file on the computer.
// POST /api/bot/presented/open { sessionId, path, reveal? } opens one of those on
// this computer with its default app (Office files and the like the chat cannot
// preview), or shows it in Finder / Explorer. Not offered to the other computers.
// GET /api/bot/presented/thumb?sessionId&path: a picture among those, small (the longest side
// THUMB_PX), for the grid of the Bot panel's 文件 tab (qiao/bot-files.js).
// GET /api/bot/presented/pdf?sessionId&path turns one of those Word / PowerPoint
// files into a PDF with dsh's office-kit (officeKit; officeToPdf before 0.2.2), for the chat's preview (which draws it
// with dsh's own PDF renderer). The page cannot ask dsh for that itself: a Bot's
// Session is closed to Remote calls (qiao/agent-separation.js). The other
// computers ask through dsh-qiao-remote too (route `presented/pdf`).
//    The id is the file's sha256, so whoever asks already knows the content; the
//    Session must still be one of DS Bot's (a Bot's chat, an earlier part, a group).
// The rest of DS Bot already handles both: a group passes them on to its
// members, and a model without image input gets a picture read out for it.

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open as openFile, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { Readable } from 'node:stream'
import { dshImport } from '../src/dsh/load.js'
import { thumbnail } from '../../dsh-qiao-search/index.js'
import { createUserMessage } from '../src/dsh/dsh-llm.js'

const MAX_IMAGES = 9
const MAX_FILES = 9
// Sizes before base64. The api/bot request carries them inline, and DSH buffers
// at most 300 MB of one request (dsh-client-connection), so one message stays
// under 200 MB in all. A picture over DSH's 20 MB image limit goes as a file.
const MAX_FILE_BYTES = 100 * 1024 * 1024
// A video may be bigger (dsh-qiao-video reads it from the saved path): up to the
// whole message's 200 MB. Recognised by its name, the only hint a file carries here.
const MAX_VIDEO_BYTES = 200 * 1024 * 1024
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.flv', '.wmv', '.mpg', '.mpeg', '.ts', '.mts', '.3gp'])
export const isVideoName = name => typeof name === 'string' && VIDEO_EXTENSIONS.has(extname(name).toLowerCase())
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_MESSAGE_BYTES = 200 * 1024 * 1024
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
// A picked file whose name says it is one of these goes as a picture, as the composer does.
const IMAGE_EXTENSIONS = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' }

const invalid = message => Object.assign(new Error(message), { code: 'bot/invalid' })
const base64Bytes = data => Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
const cleanName = name => (typeof name === 'string' && name.trim() !== '' ? name.trim().slice(0, 200) : undefined)

// What the user sent besides text, checked: { images, files }.
export function readUploads(body) {
  const list = (value, max, what) => {
    if (value === undefined || value === null) return []
    if (!Array.isArray(value)) throw invalid(`${what} must be a list`)
    if (value.length > max) throw invalid(`At most ${max} ${what} in one message`)
    return value
  }
  const images = list(body?.images, MAX_IMAGES, 'pictures').map(image => {
    if (typeof image?.data !== 'string' || image.data === '') throw invalid('A picture has no data')
    if (!IMAGE_TYPES.includes(image.mediaType)) throw invalid('Pictures must be PNG, JPEG, WebP or GIF')
    if (base64Bytes(image.data) > MAX_IMAGE_BYTES) throw invalid(`Pictures must be ${MAX_IMAGE_BYTES / 1024 / 1024} MB or smaller; send a bigger one as a file`)
    const name = cleanName(image.name)
    return { type: 'image', data: image.data, mediaType: image.mediaType, ...(name ? { name } : {}) }
  })
  const files = list(body?.files, MAX_FILES, 'files').map(file => {
    if (typeof file?.data !== 'string') throw invalid('A file has no data')
    const name = cleanName(file.name)
    const max = isVideoName(name) ? MAX_VIDEO_BYTES : MAX_FILE_BYTES
    if (base64Bytes(file.data) > max) {
      throw invalid(isVideoName(name)
        ? `Videos must be ${MAX_VIDEO_BYTES / 1024 / 1024} MB or smaller; give the file's path or a link instead`
        : `Files must be ${MAX_FILE_BYTES / 1024 / 1024} MB or smaller`)
    }
    return { data: file.data, ...(name ? { name } : {}) }
  })
  const total = [...images, ...files].reduce((sum, item) => sum + base64Bytes(item.data), 0)
  if (total > MAX_MESSAGE_BYTES) throw invalid(`One message takes at most ${MAX_MESSAGE_BYTES / 1024 / 1024} MB of pictures and files`)
  // Files on this computer by path: checked and read when sent (sendWithUploads). They go
  // in `files` (no data, a path) so a message of only these still counts as having files.
  const paths = list(body?.paths, MAX_FILES, 'files').map((path) => {
    if (typeof path !== 'string' || !isAbsolute(path)) throw invalid('A file on the computer needs its full path')
    return { path }
  })
  if (files.length + paths.length > MAX_FILES) throw invalid(`At most ${MAX_FILES} files in one message`)
  return { images, files: [...files, ...paths] }
}

// The attachments of one user message, for a chat item.
export function attachmentsOf(content, sessionId) {
  const out = []
  for (const block of Array.isArray(content) ? content : []) {
    const ref = block?.attachment
    if ((block?.type !== 'image' && block?.type !== 'file') || ref === undefined || block.offloaded) continue
    const id = ref.attachmentId
    if (typeof id !== 'string') continue
    out.push({
      kind: block.type,
      id,
      sessionId,
      ...(typeof ref.name === 'string' ? { name: ref.name } : {}),
      ...(typeof ref.bytes === 'number' ? { size: ref.bytes } : {}),
      ...(typeof ref.mediaType === 'string' ? { mediaType: ref.mediaType } : {}),
      ...(block.type === 'image' && Number.isFinite(ref.width) && Number.isFinite(ref.height) ? { width: ref.width, height: ref.height } : {}),
    })
  }
  return out
}

// GET routes another computer may download through dsh-qiao-remote, on
// globalThis[Symbol.for('qiao.bot.remote')].routes; returns the disposer.
export function publishRoutes(routes) {
  const mark = (globalThis[Symbol.for('qiao.bot.remote')] ??= {})
  mark.routes = { ...mark.routes, ...routes }
  return () => {
    for (const [path, fetch] of Object.entries(routes)) if (mark.routes?.[path] === fetch) delete mark.routes[path]
  }
}

export const FILE_ROUTE = '/api/bot/file'
export const PRESENTED_ROUTE = '/api/bot/presented'
export const PRESENTED_OPEN_ROUTE = '/api/bot/presented/open'
export const PRESENTED_PDF_ROUTE = '/api/bot/presented/pdf'
export const PRESENTED_THUMB_ROUTE = '/api/bot/presented/thumb'
export const THUMB_PX = 320
const THUMB_MAX_BYTES = 8 * 1024 * 1024
const THUMB_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }

export function presentedThumb(path, info, options = {}) {
  return thumbnail(path, info, {
    dir: join(tmpdir(), 'qiao-bot-thumbs'),
    edge: THUMB_PX,
    originalFallback: false,
    async resize(input, output, edge) {
      const { default: sharp } = await dshImport('sharp')
      await sharp(input).rotate().resize(edge, edge, { fit: 'inside', withoutEnlargement: true }).png().toFile(output)
    },
    ...options,
  })
}
// What dsh's office-kit converts.
export const OFFICE_EXTENSIONS = new Set(['.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx'])

// The command that opens a file with its default app, or shows it in the file manager.
export function openCommand(path, reveal = false, platform = process.platform) {
  if (platform === 'darwin') return reveal ? ['open', ['-R', path]] : ['open', [path]]
  if (platform === 'win32') return ['explorer.exe', reveal ? [`/select,${path}`] : [path]]
  return ['xdg-open', [reveal ? dirname(path) : path]]
}

// Runs it detached. macOS `open` says by its exit code whether an app took the file;
// explorer.exe exits 1 even when it worked, so there only a failed start counts.
function launch(path, reveal) {
  const [command, args] = openCommand(path, reveal)
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
    child.once('error', reject)
    if (process.platform !== 'darwin') {
      child.once('spawn', () => { child.unref(); resolve() })
      return
    }
    const timer = setTimeout(() => { child.unref(); resolve() }, 5000)
    child.once('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(Object.assign(new Error(`No app on this computer opens ${basename(path)}`), { code: 'bot/no-app' }))
    })
  })
}
// Audio and video the chat plays in place (<audio> / <video>, 2026-11-19): served with their
// own type, inline, and by byte range — WebKit asks for `Range: bytes=0-1` first and will not
// play or seek a video whose server answers ranges with the whole file.
const AV_TYPES = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm' }
const isAvName = name => Object.hasOwn(AV_TYPES, extname(String(name)).toLowerCase())
// One `Range: bytes=…` header against a file of `size` bytes: { start, end } (end inclusive),
// null when there is none or it is not one plain range (answer the whole file), 'invalid' when
// it starts past the end (416).
export function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? '').trim())
  if (match === null || (match[1] === '' && match[2] === '')) return null
  let start
  let end
  if (match[1] === '') {
    const tail = Number(match[2])
    if (tail === 0) return 'invalid'
    start = Math.max(0, size - tail)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return 'invalid'
  return { start, end }
}
// A file on disk as a response, by range when asked: 206 with Content-Range, or 416.
function fileResponse(request, path, size, headers) {
  const range = byteRange(request.headers.get('range'), size)
  if (range === 'invalid') return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}`, 'cache-control': 'no-store' } })
  const { start, end } = range ?? { start: 0, end: size - 1 }
  const body = size === 0 ? null : Readable.toWeb(createReadStream(path, { start, end, signal: request.signal }))
  return new Response(body, { status: range ? 206 : 200, headers: { ...headers, 'accept-ranges': 'bytes', 'content-length': String(size === 0 ? 0 : end - start + 1), ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}), 'cache-control': 'no-store' } })
}
const MEDIA_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8', ...AV_TYPES }

// A deliverables/presented event → the files of a chat item, or [] when it holds none.
export function presentedFiles(event, sessionId) {
  const files = Array.isArray(event?.data?.files) ? event.data.files : []
  return files.filter(file => typeof file?.path === 'string' && file.path !== '').map(file => ({
    path: file.path,
    name: basename(file.path),
    sessionId,
    ...(typeof file.description === 'string' && file.description.trim() !== '' ? { description: file.description.trim() } : {}),
  }))
}
const FILE_ID = /^sha256:[0-9a-f]{64}$/

// `attachment; filename*=` for any name, with a plain ASCII fallback.
export function dispositionOf(name) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

export function install(rt) {
  const { ctx } = rt

  // Paths each Session presented, noted as its chat is read: the only files PRESENTED_ROUTE serves.
  const presented = new Map()
  function notePresented(sessionId, files) {
    const paths = presented.get(sessionId) ?? new Set()
    for (const file of files) paths.add(file.path)
    presented.set(sessionId, paths)
  }

  // A path the Session presented, or one a finished task on the board lists (qiao/board.js):
  // the board shows those files before (or without) the chat being read; or, for a Bot's own
  // chat.
  const mayServe = async (sessionId, path) => presented.get(sessionId)?.has(path) === true || rt.qiaoBoardFile?.(sessionId, path) === true

  async function servePresented(request) {
    const url = new URL(request.url)
    const sessionId = url.searchParams.get('sessionId') ?? ''
    const path = url.searchParams.get('path') ?? ''
    const missing = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
    if (!(await mayServe(sessionId, path))) return missing()
    const info = await stat(path).catch(() => undefined)
    if (info === undefined || !info.isFile()) return missing()
    return fileResponse(request, path, info.size, { 'content-type': MEDIA_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream', 'content-disposition': dispositionOf(basename(path)).replace(/^attachment/, 'inline') })
  }

  // Opens a presented file here; rt.launch stands in for the real one in tests.
  async function openPresented(request) {
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
    const body = await request.json().catch(() => null)
    const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
    const path = typeof body?.path === 'string' ? body.path : ''
    if (!(await mayServe(sessionId, path))) return json(404, { error: { code: 'bot/not-found', message: 'Not found' } })
    const info = await stat(path).catch(() => undefined)
    if (info === undefined || !info.isFile()) return json(404, { error: { code: 'bot/not-found', message: `${basename(path)} is not on the computer any more` } })
    try {
      await (rt.launch ?? launch)(path, body?.reveal === true)
      return json(200, { ok: true })
    } catch (error) {
      return json(500, { error: { code: error?.code ?? 'bot/open-failed', message: String(error?.message ?? error) } })
    }
  }

  async function servePresentedThumb(request) {
    const url = new URL(request.url)
    const sessionId = url.searchParams.get('sessionId') ?? ''
    const path = url.searchParams.get('path') ?? ''
    const missing = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
    if (!isAbsolute(path) || !Object.hasOwn(THUMB_TYPES, extname(path).toLowerCase()) || !(await mayServe(sessionId, path))) return missing()
    const info = await stat(path).catch(() => undefined)
    if (info === undefined || !info.isFile()) return missing()
    const thumb = await (rt.presentedThumb ?? presentedThumb)(path, info)
    if (thumb === null) return missing()
    let handle
    try {
      handle = await openFile(thumb.path, 'r')
      const sent = await handle.stat()
      if (!sent.isFile() || sent.size > THUMB_MAX_BYTES) {
        await handle.close()
        return missing()
      }
      const body = Readable.toWeb(handle.createReadStream({ autoClose: true, signal: request.signal }))
      return new Response(body, { status: 200, headers: { 'content-type': thumb.type, 'content-length': String(sent.size), 'cache-control': 'private, max-age=300' } })
    } catch {
      await handle?.close().catch(() => {})
      return missing()
    }
  }

  // A presented Office file as a PDF, converted here (dsh's office-kit, LibreOffice).
  async function servePresentedPdf(request) {
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
    const url = new URL(request.url)
    const sessionId = url.searchParams.get('sessionId') ?? ''
    const path = url.searchParams.get('path') ?? ''
    if (!(await mayServe(sessionId, path))) return json(404, { error: { code: 'bot/not-found', message: 'Not found' } })
    if (!OFFICE_EXTENSIONS.has(extname(path).toLowerCase())) return json(400, { error: { code: 'bot/invalid', message: `${basename(path)} is not a Word, Excel or PowerPoint file` } })
    const info = await stat(path).catch(() => undefined)
    if (info === undefined || !info.isFile()) return json(404, { error: { code: 'bot/not-found', message: `${basename(path)} is not on the computer any more` } })
    const office = ctx.get?.('officeKit') ?? ctx.get?.('officeToPdf')
    if (typeof office?.render !== 'function') return json(503, { error: { code: 'bot/unavailable', message: 'Office preview is not available on this computer' } })
    const header = ctx.get?.('sessions')?.get?.(sessionId)?.header
    try {
      const result = await office.render({ sessionId, workspaceRoot: header?.cwd ?? dirname(path) }, path, 'foreground', request.signal ?? new AbortController().signal)
      const data = result?.data
      if (!(data instanceof Uint8Array)) throw new Error('No PDF came back')
      return new Response(data, { status: 200, headers: { 'content-type': 'application/pdf', 'content-length': String(data.byteLength), 'content-disposition': dispositionOf(`${basename(path, extname(path))}.pdf`).replace(/^attachment/, 'inline'), 'cache-control': 'no-store' } })
    } catch (error) {
      const reason = error?.details?.reason
      return json(500, { error: { code: error?.code ?? 'bot/convert-failed', message: String(error?.message ?? error), ...(typeof reason === 'string' ? { reason } : {}) } })
    }
  }

  const ownSession = id => rt.chatOwners?.has(id) || rt.pastOwners?.has(id) || rt.roomOf?.(id) !== undefined

  async function serveFile(request) {
    const url = new URL(request.url)
    const sessionId = url.searchParams.get('sessionId') ?? ''
    const attachmentId = url.searchParams.get('id') ?? ''
    const name = url.searchParams.get('name') ?? ''
    const bytes = Number(url.searchParams.get('bytes'))
    const missing = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } })
    const attachments = ctx.get?.('attachments')
    if (attachments === undefined || !FILE_ID.test(attachmentId) || name === '' || !Number.isSafeInteger(bytes) || bytes < 0) return missing()
    await rt.load()
    if (!ownSession(sessionId)) return missing()
    // Audio and video play in the chat: read the stored object straight from disk, by range
    // (dsh's verified stream only reads whole files). It is named by its sha256, so the bytes
    // asked for are the ones the user sent.
    if (isAvName(name)) {
      let path
      try { path = attachments.fileHostPath?.({ attachmentId, name, bytes }) } catch { path = undefined }
      const info = typeof path === 'string' ? await stat(path).catch(() => undefined) : undefined
      if (info?.isFile() && info.size === bytes) return fileResponse(request, path, bytes, { 'content-type': AV_TYPES[extname(name).toLowerCase()], 'content-disposition': dispositionOf(name).replace(/^attachment/, 'inline') })
    }
    const chunks = attachments.readFileStream({ attachmentId, name, bytes }, request.signal)
    let first
    try {
      // Read the first piece before answering, so a missing file is a 404, not a cut download.
      first = await chunks.next()
    } catch {
      return missing()
    }
    const body = new ReadableStream({
      start(controller) {
        if (first.done) controller.close()
        else controller.enqueue(first.value)
      },
      async pull(controller) {
        try {
          const next = await chunks.next()
          if (next.done) controller.close()
          else controller.enqueue(next.value)
        } catch (error) {
          controller.error(error)
        }
      },
      cancel() {
        void chunks.return?.()
      },
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes), 'content-disposition': dispositionOf(name), 'cache-control': 'no-store' } })
  }

  if (ctx.connection?.fetch?.register) {
    ctx.effect(() => ctx.connection.fetch.register({ path: FILE_ROUTE, methods: ['GET'], requestBody: 'buffered', fetch: serveFile }), 'qiao: attachment file download')
    ctx.effect(() => ctx.connection.fetch.register({ path: PRESENTED_ROUTE, methods: ['GET'], requestBody: 'buffered', fetch: servePresented }), 'qiao: presented file')
    ctx.effect(() => ctx.connection.fetch.register({ path: PRESENTED_OPEN_ROUTE, methods: ['POST'], requestBody: 'buffered', fetch: openPresented }), 'qiao: open presented file')
    ctx.effect(() => ctx.connection.fetch.register({ path: PRESENTED_PDF_ROUTE, methods: ['GET'], requestBody: 'buffered', fetch: servePresentedPdf }), 'qiao: presented file as PDF')
    ctx.effect(() => ctx.connection.fetch.register({ path: PRESENTED_THUMB_ROUTE, methods: ['GET'], requestBody: 'buffered', fetch: servePresentedThumb }), 'qiao: presented picture thumbnail')
    // The user's other computers download these too, through dsh-qiao-remote (qiao/remote-work.js).
    ctx.effect(() => publishRoutes({ [FILE_ROUTE]: serveFile, [PRESENTED_ROUTE]: servePresented, [PRESENTED_PDF_ROUTE]: servePresentedPdf, [PRESENTED_THUMB_ROUTE]: servePresentedThumb }), 'qiao: remote file routes')
  }

  // A message with pictures or files: stored, then sent to the Agent like a prompt, which
  // steers it: a busy Bot reads it at its next step, an idle one starts a turn. Queued
  // (mode 'queue', the page's 「繁忙时的发送行为」), a busy Bot reads it after this turn.
  // `requestId`: the phone's own (dsh-qiao-remote sends each message once by it); a new one otherwise.
  async function sendWithUploads(sessionId, text, uploads, origin, mode = 'steer', requestId = undefined) {
    const attachments = ctx.get?.('attachments')
    if (attachments === undefined) throw invalid('This DSH cannot take pictures or files')
    // Files on this computer by path: read them now, pictures as pictures.
    const picked = await Promise.all(uploads.files.filter(file => file.path !== undefined).map(file => readPicked(file.path)))
    const pictures = [
      ...uploads.images.map(image => ({ data: new Uint8Array(Buffer.from(image.data, 'base64')), mediaType: image.mediaType, ...(image.name ? { name: image.name } : {}) })),
      ...picked.filter(item => item.mediaType !== undefined),
    ]
    if (pictures.length > MAX_IMAGES) throw invalid(`At most ${MAX_IMAGES} pictures in one message`)
    const images = pictures.length === 0 ? [] : await attachments.saveImages(pictures)
    const files = []
    for (const file of uploads.files) if (file.path === undefined) files.push(await attachments.admitEncodedFile(file))
    for (const file of picked) if (file.mediaType === undefined) files.push(await attachments.saveFile(file))
    const content = [
      ...(text === '' ? [] : [{ type: 'text', text }]),
      ...images.map(attachment => ({ type: 'image', attachment })),
      ...files.map(attachment => ({ type: 'file', attachment })),
    ]
    const agent = await rt.resolveAgent(sessionId)
    // Typed in the client too: marked like 'send' so the Bot hears where it came from (qiao/message-origin.js).
    const message = createUserMessage({ content, source: { kind: 'user', rpcId: rt.clientRequestId?.(requestId ?? randomUUID(), origin) ?? requestId ?? randomUUID() } })
    if (mode === 'queue') agent.followup(message)
    else agent.steer(message)
  }

  // One file on this computer the user picked from the phone: there, a file, within the
  // limits, and not in DSH's or the team's data (keys, settings, other Bots' memory).
  async function readPicked(path) {
    const name = basename(path)
    const info = await stat(path).catch(() => null)
    if (info === null || !info.isFile()) throw invalid(`${name} is not on the computer any more`)
    if (await rt.inData?.(await rt.real?.(path) ?? path)) throw invalid(`${name} is in Qiao's own data and cannot be sent`)
    const mediaType = IMAGE_EXTENSIONS[extname(name).toLowerCase()]
    if (mediaType !== undefined && info.size <= MAX_IMAGE_BYTES) return { data: new Uint8Array(await readFile(path)), mediaType, name }
    const max = isVideoName(name) ? MAX_VIDEO_BYTES : MAX_FILE_BYTES
    if (info.size > max) throw invalid(`${name} is over ${max / 1024 / 1024} MB`)
    return { data: new Uint8Array(await readFile(path)), name }
  }

  async function readAttachment(body) {
    const sessionId = String(body?.sessionId ?? '')
    const attachmentId = String(body?.attachmentId ?? '')
    if (sessionId === '' || attachmentId === '') throw invalid('Nothing to read')
    const image = body?.attachment
    const attachment = image?.attachmentId === attachmentId && IMAGE_TYPES.includes(image.mediaType) &&
      [image.bytes, image.width, image.height].every(value => Number.isSafeInteger(value) && value > 0)
      ? { attachmentId, mediaType: image.mediaType, bytes: image.bytes, width: image.width, height: image.height, ...(typeof image.name === 'string' ? { name: image.name } : {}) }
      : undefined
    const result = await ctx.sessionController.attachment({ sessionId, attachmentId, ...(attachment ? { attachment } : {}) })
    if (result?.ok === false) throw Object.assign(new Error(result.error?.message ?? 'Picture not found'), { code: 'bot/not-found' })
    const value = result?.ok === true ? result.value : result
    return { data: value.data, mediaType: value.attachment?.mediaType ?? null, name: value.attachment?.name ?? null }
  }

  Object.assign(rt, { readUploads, sendWithUploads, readAttachment, attachmentsOf, serveFile, notePresented, servePresented, openPresented, servePresentedPdf, servePresentedThumb })
}

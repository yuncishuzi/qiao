// Unit tests for qiao/attachments.js: what `send` accepts besides text, how it
// stores and queues them, the attachments a chat item lists, and reading a picture back.
//
//   DSH_HARNESS=<dsh runtime> node --import ./test/harness-resolve.mjs --test qiao/attachments.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { attachmentsOf, byteRange, dispositionOf, install, openCommand, readUploads } from '../../internal/app/plugins/qiao-bot/qiao/attachments.js'
import { roomItems } from '../../internal/app/plugins/qiao-bot/qiao/room-chat.js'

const PNG = 'iVBORw0KGgo='

test('send takes pictures of the four web types and files under the size limit', () => {
  assert.deepEqual(readUploads({}), { images: [], files: [] })
  assert.deepEqual(readUploads({ images: [{ data: PNG, mediaType: 'image/png', name: ' 截图.png ' }], files: [{ data: 'aGk=', name: '报价.xlsx' }] }), {
    images: [{ type: 'image', data: PNG, mediaType: 'image/png', name: '截图.png' }],
    files: [{ data: 'aGk=', name: '报价.xlsx' }],
  })
  const refused = (body, pattern) => assert.throws(() => readUploads(body), error => error.code === 'bot/invalid' && pattern.test(error.message))
  refused({ images: [{ data: PNG, mediaType: 'image/bmp' }] }, /PNG, JPEG, WebP or GIF/)
  refused({ images: [{ mediaType: 'image/png' }] }, /no data/)
  refused({ images: 'x' }, /must be a list/)
  refused({ images: Array.from({ length: 10 }, () => ({ data: PNG, mediaType: 'image/png' })) }, /At most 9/)
  const mb = n => 'A'.repeat(Math.ceil(n * 1024 * 1024 * 4 / 3))
  refused({ files: [{ data: mb(101) }] }, /100 MB or smaller/)
  assert.equal(readUploads({ files: [{ data: mb(99) }] }).files.length, 1, 'a 99 MB file goes')
  refused({ images: [{ data: mb(21), mediaType: 'image/png' }] }, /20 MB or smaller; send a bigger one as a file/)
  refused({ files: [{ data: mb(90) }, { data: mb(90) }, { data: mb(30) }] }, /at most 200 MB/)
  // A video may use the whole message (dsh-qiao-video reads it from its saved path); other files stay at 100 MB.
  assert.equal(readUploads({ files: [{ data: mb(150), name: '发布会.MP4' }] }).files.length, 1, 'a 150 MB video goes')
  refused({ files: [{ data: mb(150), name: '数据.zip' }] }, /100 MB or smaller/)
  refused({ files: [{ data: mb(201), name: 'a.mov' }] }, /Videos must be 200 MB or smaller; give the file's path or a link/)
  refused({ files: [{ data: mb(150), name: 'a.mp4' }, { data: mb(60), name: 'b.mp4' }] }, /at most 200 MB/)
})

test('a user message lists its pictures and files, with the Session to read them from', () => {
  const content = [
    { type: 'text', text: '看看这个' },
    { type: 'image', attachment: { attachmentId: 'sha256:a', mediaType: 'image/png', bytes: 10, width: 2, height: 3, name: '图.png' } },
    { type: 'image', offloaded: true, attachment: { attachmentId: 'sha256:old' } },
    { type: 'file', attachment: { attachmentId: 'sha256:b', name: '报价.xlsx', bytes: 2048 } },
    { type: 'file', receiptId: 'r1' },
  ]
  assert.deepEqual(attachmentsOf(content, 's1'), [
    { kind: 'image', id: 'sha256:a', sessionId: 's1', name: '图.png', size: 10, mediaType: 'image/png', width: 2, height: 3 },
    { kind: 'file', id: 'sha256:b', sessionId: 's1', name: '报价.xlsx', size: 2048 },
  ])
  assert.deepEqual(attachmentsOf(undefined, 's1'), [])
})

test('group items carry the attachments of the user message, read from the group Session', () => {
  const items = roomItems([{ seq: 1, time: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '图' }, { type: 'image', attachment: { attachmentId: 'sha256:a' } }] } }], 'r1')
  assert.deepEqual(items, [{ kind: 'user', text: '图', images: 1, attachments: [{ kind: 'image', id: 'sha256:a', sessionId: 'r1' }], seq: 1, time: 1 }])
})

function fakeRt({ attachments, inData, requireImageReference = false } = {}) {
  const reads = []
  const followups = []
  const rt = {
    ctx: {
      get: name => (name === 'attachments' ? attachments : undefined),
      sessionController: {
        async attachment(request) {
          reads.push(request)
          if (requireImageReference) assert.ok(request.attachment?.width && request.attachment?.height, 'DSH requires an image reference')
          if (request.attachmentId === 'missing') throw new Error('Image is not referenced by this session.')
          return { attachment: { attachmentId: request.attachmentId, mediaType: 'image/png' }, data: PNG }
        },
      },
    },
    resolveAgent: async id => ({ id, steer: message => followups.push([id, message]), followup: message => followups.push([id, message, 'queue']) }),
    ...(inData ? { inData } : {}),
  }
  install(rt)
  return { rt, reads, followups }
}

test('pictures and files are stored, then the message steers the Bot like a prompt', async () => {
  const saved = []
  const attachments = {
    saveImages: async inputs => inputs.map((input, index) => { saved.push(['image', input.mediaType, input.data.byteLength, input.name]); return { attachmentId: `sha256:i${index}`, mediaType: input.mediaType } }),
    admitEncodedFile: async file => { saved.push(['file', file.name]); return { attachmentId: `sha256:${file.name}`, name: file.name, bytes: 3 } },
  }
  const { rt, followups } = fakeRt({ attachments })
  await rt.sendWithUploads('s1', '看看', readUploads({ images: [{ data: PNG, mediaType: 'image/png', name: '图.png' }], files: [{ data: 'aGk=', name: 'a.txt' }] }))
  assert.deepEqual(saved, [['image', 'image/png', 8, '图.png'], ['file', 'a.txt']])
  const [[sessionId, message]] = followups
  assert.equal(sessionId, 's1')
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, 'user')
  assert.deepEqual(message.content, [
    { type: 'text', text: '看看' },
    { type: 'image', attachment: { attachmentId: 'sha256:i0', mediaType: 'image/png' } },
    { type: 'file', attachment: { attachmentId: 'sha256:a.txt', name: 'a.txt', bytes: 3 } },
  ])
  await rt.sendWithUploads('s1', '', readUploads({ images: [{ data: PNG, mediaType: 'image/png' }] }))
  assert.deepEqual(followups[1][1].content.map(block => block.type), ['image'], 'a picture alone needs no text')
  const { rt: bare } = fakeRt()
  await assert.rejects(bare.sendWithUploads('s1', 'x', readUploads({ files: [{ data: 'aGk=' }] })), error => error.code === 'bot/invalid')
})

test('queued (「繁忙时的发送行为」 = 排队): pictures and files wait for the next turn (followup), not the next step', async () => {
  const attachments = {
    saveImages: async inputs => inputs.map((input, index) => ({ attachmentId: `sha256:i${index}`, mediaType: input.mediaType })),
    admitEncodedFile: async file => ({ attachmentId: `sha256:${file.name}`, name: file.name, bytes: 3 }),
  }
  const { rt, followups } = fakeRt({ attachments })
  await rt.sendWithUploads('s1', '看看', readUploads({ images: [{ data: PNG, mediaType: 'image/png' }] }), undefined, 'queue')
  await rt.sendWithUploads('s1', '再看看', readUploads({ images: [{ data: PNG, mediaType: 'image/png' }] }), undefined, 'steer')
  assert.deepEqual(followups.map(([, message, how]) => [message.content[0].text, how ?? 'steer']), [['看看', 'queue'], ['再看看', 'steer']])
})

test('the phone\'s own request id (dsh-qiao-remote sends each once by it) becomes the message\'s rpcId; without one a new id', async () => {
  const attachments = {
    saveImages: async inputs => inputs.map((input, index) => ({ attachmentId: `sha256:i${index}`, mediaType: input.mediaType })),
    admitEncodedFile: async file => ({ attachmentId: `sha256:${file.name}`, name: file.name, bytes: 3 }),
  }
  const { rt, followups } = fakeRt({ attachments })
  await rt.sendWithUploads('s1', '看看', readUploads({ images: [{ data: PNG, mediaType: 'image/png' }] }), undefined, 'queue', 'req-phone-01')
  await rt.sendWithUploads('s1', '再看看', readUploads({ images: [{ data: PNG, mediaType: 'image/png' }] }), undefined, 'queue')
  assert.equal(followups[0][1].source.rpcId, 'req-phone-01')
  assert.match(followups[1][1].source.rpcId, /^[0-9a-f-]{36}$/)
})

test('a picture is read back through the Session that holds it', async () => {
  const { rt, reads } = fakeRt()
  assert.deepEqual(await rt.readAttachment({ sessionId: 's1', attachmentId: 'sha256:a' }), { data: PNG, mediaType: 'image/png', name: null })
  assert.deepEqual(reads, [{ sessionId: 's1', attachmentId: 'sha256:a' }])
  await assert.rejects(rt.readAttachment({ sessionId: '', attachmentId: 'x' }), error => error.code === 'bot/invalid')
  await assert.rejects(rt.readAttachment({ sessionId: 's1', attachmentId: 'missing' }), /not referenced/)
})

test('a restored chat picture can be read using its full DSH image reference', async () => {
  const { rt, reads } = fakeRt({ requireImageReference: true })
  const attachment = { attachmentId: 'sha256:a', mediaType: 'image/png', bytes: 8, width: 2, height: 3, name: '图.png' }
  const [item] = attachmentsOf([{ type: 'image', attachment }], 's1')
  const { id, sessionId, mediaType, size, width, height, name } = item
  const result = await rt.readAttachment({ sessionId, attachmentId: id, attachment: { attachmentId: id, mediaType, bytes: size, width, height, name } })
  assert.equal(result.data, PNG)
  assert.deepEqual(reads, [{ sessionId, attachmentId: id, attachment }])
})

test('a file comes back as a download, only from a DS Bot Session and only when it exists', async () => {
  const id = `sha256:${'a'.repeat(64)}`
  const stored = { [`${id}:报价.csv`]: [new TextEncoder().encode('a,b\n'), new TextEncoder().encode('1,2\n')] }
  const attachments = {
    async* readFileStream(ref) {
      const parts = stored[`${ref.attachmentId}:${ref.name}`]
      if (parts === undefined) throw new Error('File attachment object is missing.')
      if (ref.bytes !== 8) throw new Error('Stored file attachment failed integrity verification.')
      yield* parts
    },
  }
  const rt = { ctx: { get: name => (name === 'attachments' ? attachments : undefined) }, load: async () => {}, chatOwners: new Map([['s1', 'b1']]), pastOwners: new Map(), roomOf: () => undefined }
  install(rt)
  const ask = (query) => rt.serveFile(new Request(`http://dsh.internal/api/bot/file?${new URLSearchParams(query)}`))
  const ok = await ask({ sessionId: 's1', id, name: '报价.csv', bytes: 8 })
  assert.equal(ok.status, 200)
  assert.equal(await ok.text(), 'a,b\n1,2\n')
  assert.equal(ok.headers.get('content-disposition'), dispositionOf('报价.csv'))
  assert.equal((await ask({ sessionId: 'other', id, name: '报价.csv', bytes: 8 })).status, 404, 'not a DS Bot Session')
  assert.equal((await ask({ sessionId: 's1', id, name: '别的.csv', bytes: 8 })).status, 404, 'no such file')
  assert.equal((await ask({ sessionId: 's1', id: 'sha256:xyz', name: '报价.csv', bytes: 8 })).status, 404, 'not a file id')
  assert.equal((await ask({ sessionId: 's1', id, name: '报价.csv' })).status, 404, 'no size')
  assert.equal(dispositionOf('季度 "数据".csv'), `attachment; filename="__ ____.csv"; filename*=UTF-8''${encodeURIComponent('季度 "数据".csv')}`)
})

test('byte ranges: one plain range, a tail, or the whole file; past the end is invalid', () => {
  assert.deepEqual(byteRange('bytes=0-1', 10), { start: 0, end: 1 })
  assert.deepEqual(byteRange('bytes=4-', 10), { start: 4, end: 9 })
  assert.deepEqual(byteRange('bytes=-3', 10), { start: 7, end: 9 })
  assert.deepEqual(byteRange('bytes=8-99', 10), { start: 8, end: 9 })
  assert.equal(byteRange(null, 10), null)
  assert.equal(byteRange('bytes=0-1,4-5', 10), null, 'several ranges: the whole file')
  assert.equal(byteRange('bytes=10-', 10), 'invalid')
  assert.equal(byteRange('bytes=5-2', 10), 'invalid')
})

test('audio and video are served by range, so the chat can play and seek them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'av-'))
  try {
    const clip = join(dir, '录音.m4a')
    writeFileSync(clip, '0123456789')
    const rt = { ctx: { get: () => undefined }, load: async () => {}, chatOwners: new Map(), pastOwners: new Map(), roomOf: () => undefined }
    install(rt)
    rt.notePresented('s1', [{ path: clip }])
    const ask = (headers = {}) => rt.servePresented(new Request(`http://dsh.internal/api/bot/presented?${new URLSearchParams({ sessionId: 's1', path: clip })}`, { headers }))
    const whole = await ask()
    assert.equal(whole.status, 200)
    assert.equal(whole.headers.get('content-type'), 'audio/mp4')
    assert.equal(whole.headers.get('accept-ranges'), 'bytes')
    assert.equal(await whole.text(), '0123456789')
    const part = await ask({ range: 'bytes=2-4' })
    assert.equal(part.status, 206)
    assert.equal(part.headers.get('content-range'), 'bytes 2-4/10')
    assert.equal(part.headers.get('content-length'), '3')
    assert.equal(await part.text(), '234')
    assert.equal((await ask({ range: 'bytes=20-' })).status, 416)

    // A video the user sent: read from the stored object on disk, by range.
    const id = `sha256:${'b'.repeat(64)}`
    const stored = join(dir, 'object')
    writeFileSync(stored, 'abcdefgh')
    const attachments = {
      fileHostPath: ref => (ref.attachmentId === id ? stored : undefined),
      async* readFileStream() { throw new Error('whole-file read not expected') },
    }
    const rt2 = { ctx: { get: name => (name === 'attachments' ? attachments : undefined) }, load: async () => {}, chatOwners: new Map([['s1', 'b1']]), pastOwners: new Map(), roomOf: () => undefined }
    install(rt2)
    const file = (headers = {}, bytes = 8) => rt2.serveFile(new Request(`http://dsh.internal/api/bot/file?${new URLSearchParams({ sessionId: 's1', id, name: '演示.mp4', bytes: String(bytes) })}`, { headers }))
    const video = await file({ range: 'bytes=0-1' })
    assert.equal(video.status, 206)
    assert.equal(video.headers.get('content-type'), 'video/mp4')
    assert.match(video.headers.get('content-disposition'), /^inline/)
    assert.equal(await video.text(), 'ab')
    assert.equal(await (await file()).text(), 'abcdefgh')
    assert.equal((await file({}, 9)).status, 404, 'a size that does not match falls back to the verified stream, which turns it away')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('files a Bot presented become a chat item, and only those paths are served', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { presentedFiles } = await import('../../internal/app/plugins/qiao-bot/qiao/attachments.js')
  const dir = mkdtempSync(join(tmpdir(), 'presented-'))
  try {
    const report = join(dir, '周报.md')
    const secret = join(dir, 'secret.txt')
    writeFileSync(report, '# 周报\n')
    writeFileSync(secret, 'not presented')
    const event = { type: 'deliverables/presented', data: { turn: 3, files: [{ path: report, description: ' 本周周报 ' }, { path: '' }] } }
    const files = presentedFiles(event, 's1')
    assert.deepEqual(files, [{ path: report, name: '周报.md', sessionId: 's1', description: '本周周报' }])
    assert.deepEqual(presentedFiles({ type: 'deliverables/presented', data: {} }, 's1'), [])

    const rt = { ctx: { get: () => undefined }, load: async () => {}, chatOwners: new Map(), pastOwners: new Map(), roomOf: () => undefined }
    install(rt)
    const ask = (query) => rt.servePresented(new Request(`http://dsh.internal/api/bot/presented?${new URLSearchParams(query)}`))
    assert.equal((await ask({ sessionId: 's1', path: report })).status, 404, 'nothing presented yet')
    rt.notePresented('s1', files)
    const ok = await ask({ sessionId: 's1', path: report })
    assert.equal(ok.status, 200)
    assert.equal(ok.headers.get('content-type'), 'text/markdown; charset=utf-8')
    assert.equal(await ok.text(), '# 周报\n')
    assert.equal((await ask({ sessionId: 's1', path: secret })).status, 404, 'a file the Session never presented')
    assert.equal((await ask({ sessionId: 's2', path: report })).status, 404, 'another Session')

    // Opening one with its default app: only presented paths, and the launcher's failure comes back.
    const launched = []
    rt.launch = async (path, reveal) => { launched.push([path, reveal]); }
    const open = (body) => rt.openPresented(new Request('http://dsh.internal/api/bot/presented/open', { method: 'POST', body: JSON.stringify(body) }))
    assert.equal((await open({ sessionId: 's1', path: report })).status, 200)
    assert.equal((await open({ sessionId: 's1', path: report, reveal: true })).status, 200)
    assert.equal((await open({ sessionId: 's1', path: secret })).status, 404, 'never a file the Session did not present')
    assert.equal((await open({ sessionId: 's2', path: report })).status, 404)
    assert.deepEqual(launched, [[report, false], [report, true]])
    rt.launch = async () => { throw Object.assign(new Error('No app on this computer opens 周报.md'), { code: 'bot/no-app' }) }
    const failed = await open({ sessionId: 's1', path: report })
    assert.equal(failed.status, 500)
    assert.deepEqual((await failed.json()).error, { code: 'bot/no-app', message: 'No app on this computer opens 周报.md' })

    rmSync(report)
    assert.equal((await ask({ sessionId: 's1', path: report })).status, 404, 'a presented file that is gone')
    assert.equal((await open({ sessionId: 's1', path: report })).status, 404, 'nothing to open once it is gone')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a presented Word / PowerPoint file comes back as a PDF converted here, only for presented paths', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'presented-pdf-'))
  try {
    const doc = join(dir, '周报.docx')
    const notes = join(dir, '说明.md')
    writeFileSync(doc, 'docx bytes')
    writeFileSync(notes, '# 说明')
    const calls = []
    let office = {
      async render(scope, path, priority, signal) {
        calls.push([scope, path, priority, signal instanceof AbortSignal])
        return { absolutePath: path, version: 'v1', data: new Uint8Array([37, 80, 68, 70]), missingFonts: [] }
      },
    }
    const sessions = { get: id => (id === 's1' ? { header: { cwd: '/w' } } : undefined) }
    const rt = { ctx: { get: name => (name === 'officeKit' ? office : name === 'sessions' ? sessions : undefined) }, load: async () => {}, chatOwners: new Map(), pastOwners: new Map(), roomOf: () => undefined }
    install(rt)
    const ask = query => rt.servePresentedPdf(new Request(`http://dsh.internal/api/bot/presented/pdf?${new URLSearchParams(query)}`))
    assert.equal((await ask({ sessionId: 's1', path: doc })).status, 404, 'nothing presented yet')
    rt.notePresented('s1', [{ path: doc }, { path: notes }])
    const ok = await ask({ sessionId: 's1', path: doc })
    assert.equal(ok.status, 200)
    assert.equal(ok.headers.get('content-type'), 'application/pdf')
    assert.match(ok.headers.get('content-disposition'), /^inline; filename="__\.pdf"; filename\*=UTF-8''%E5%91%A8%E6%8A%A5\.pdf$/)
    assert.deepEqual([...new Uint8Array(await ok.arrayBuffer())], [37, 80, 68, 70])
    assert.deepEqual(calls, [[{ sessionId: 's1', workspaceRoot: '/w' }, doc, 'foreground', true]])
    assert.equal((await ask({ sessionId: 's1', path: notes })).status, 400, 'not an Office file')
    assert.equal((await ask({ sessionId: 's2', path: doc })).status, 404, 'another Session')

    const failure = Object.assign(new Error('Office conversion failed.'), { code: 'document-render/failed', details: { reason: 'input-too-large' } })
    office = { render: async () => { throw failure } }
    const failed = await ask({ sessionId: 's1', path: doc })
    assert.equal(failed.status, 500)
    assert.deepEqual((await failed.json()).error, { code: 'document-render/failed', message: 'Office conversion failed.', reason: 'input-too-large' })
    office = undefined
    assert.equal((await ask({ sessionId: 's1', path: doc })).status, 503, 'no office-kit')
    rmSync(doc)
    assert.equal((await ask({ sessionId: 's1', path: doc })).status, 404, 'gone')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('opening a presented file uses the system opener of each platform', () => {
  assert.deepEqual(openCommand('/a/周报.docx', false, 'darwin'), ['open', ['/a/周报.docx']])
  assert.deepEqual(openCommand('/a/周报.docx', true, 'darwin'), ['open', ['-R', '/a/周报.docx']])
  assert.deepEqual(openCommand('C:\\a\\周报.docx', true, 'win32'), ['explorer.exe', ['/select,C:\\a\\周报.docx']])
  assert.deepEqual(openCommand('/a/周报.docx', true, 'linux'), ['xdg-open', ['/a']])
})

test('files on the computer picked from the phone go by path and are read here, pictures as pictures', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'picked-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, '报价.xlsx'), 'abc')
  writeFileSync(join(dir, '图.PNG'), Buffer.from(PNG, 'base64'))
  writeFileSync(join(dir, 'secret.json'), '{}')
  const saved = []
  const attachments = {
    saveImages: async inputs => inputs.map((input, index) => { saved.push(['image', input.mediaType, input.name]); return { attachmentId: `sha256:i${index}`, mediaType: input.mediaType } }),
    admitEncodedFile: async () => { throw new Error('picked files are not base64') },
    saveFile: async file => { saved.push(['file', file.name, file.data.byteLength]); return { attachmentId: `sha256:${file.name}`, name: file.name, bytes: file.data.byteLength } },
  }
  const { rt, followups } = fakeRt({ attachments, inData: async path => path.endsWith('secret.json') })
  const uploads = readUploads({ paths: [join(dir, '报价.xlsx'), join(dir, '图.PNG')] })
  assert.equal(uploads.files.length, 2, 'counted as files, so a message of only these goes')
  await rt.sendWithUploads('s1', '', uploads)
  assert.deepEqual(saved, [['image', 'image/png', '图.PNG'], ['file', '报价.xlsx', 3]])
  assert.deepEqual(followups[0][1].content.map(block => block.type), ['image', 'file'])
  const refused = async (paths, pattern) => assert.rejects(rt.sendWithUploads('s1', '', readUploads({ paths })), error => error.code === 'bot/invalid' && pattern.test(error.message))
  await refused([join(dir, 'gone.txt')], /not on the computer/)
  await refused([dir], /not on the computer/)
  await refused([join(dir, 'secret.json')], /Qiao's own data/)
  assert.throws(() => readUploads({ paths: ['relative.txt'] }), /full path/)
  assert.throws(() => readUploads({ paths: Array(10).fill('/a') }), /At most 9/)
  assert.throws(() => readUploads({ files: Array(5).fill({ data: 'aGk=' }), paths: Array(5).fill('/a') }), /At most 9/)
})

// Colleagues in a group (Bot design §31): the group stays on the computer it was made
// on, and its owner opens it to someone else in the same workspace. dsh-qiao-remote
// checks who is calling (an active share in the knowledge base, the device's key on
// it) and passes the grant here; this module decides what that person sees and may do.
//
//  - `memberFile(route, query, grant)` says whether a member may download one file: one
//    posted in a shared group or one its Bots handed over there.
//  - `memberApi(endpoint, payload, signal, grant)` is the whole of api/bot a member
//    reaches: the shared groups and nothing else. `state` is cut down to those groups
//    and the public face of their Bots (no own chats, keys, connectors, folders,
//    approvals or cards). `send` posts into a shared group only, and only for the
//    roles that may speak.
//  - A member's message is the owner's user message on the group Session (dsh knows
//    one user), so who wrote it is kept by its request id: in memory for the round
//    (turns.js, groups.js) and in qiao-room-authors.json beside the team for the chat
//    pages, so the owner and the member see "王总" on it after a restart too.
//  - The Bots read it as "王总 (the user's colleague, not the user)", and what Qiao
//    remembers about the user is not written from it: memory.js turns a write to the
//    user's memory in a group whose latest human line is a member's into one to the
//    group's memory, and the group review reads member lines as someone else's.
//
// grant: { account, name, device, platform, rooms: { [roomId]: { role, approver, people, mentions? } } }
// mentions: true while this computer's light framework is on (qiao/mentions.js): the member's page watches the group then.
// people: the humans in the group, owner first ({ account, name, role: 'owner' | role }).
// role: viewer (read), member (also speak), manager (also stop the group's work).
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { replaceFile } from '../src/host/files.js'

export const AUTHORS_FILE = 'qiao-room-authors.json'
// Request ids kept per group, newest last: older messages lose their author line.
export const AUTHORS_KEEP = 2000
export const SPEAKING_ROLES = new Set(['member', 'manager'])
// What a member may call, all of them about one shared group.
export const MEMBER_ENDPOINTS = new Set(['state', 'room-chat', 'room-live', 'room-progress', 'send', 'approval-answer', 'answer-question', 'dismiss-question', 'room-read'])
// The fields of a Bot a member sees: who it is, not how it is set up.
const BOT_FIELDS = ['id', 'name', 'role', 'color', 'avatar', 'emoji', 'formerNames']
// The approval cards of work a colleague started in a shared group (qiao/member-approvals.js),
// as one member sees them: the one who started it sees that it waits; an approver may
// answer the others' (allow or reject, never "always"). No other card reaches a member.
export function memberApprovals(approvals, grant) {
  return (approvals ?? [])
    .filter(entry => entry.member !== undefined && roleIn(grant, entry.roomId) !== undefined)
    // The plain words (qiao/approval-plain.js) are written to the owner ("your computer"): a colleague sees the card's own text.
    .map(({ always: _always, alwaysMember: _alwaysMember, detail: _detail, plain: _plain, plainPending: _plainPending, plainFallback: _plainFallback, ...entry }) => {
      const mayAnswer = grant.rooms[entry.roomId]?.approver === true && entry.member.account !== grant.account && entry.answerable !== false
      return { ...entry, answerable: mayAnswer, waitsForOwner: !mayAnswer }
    })
}

// The question cards a member sees: those a Bot in a shared group asked about work this
// member started (the card's `member`), keyed by the asking seat as for the owner. The
// owner sees and may answer the same card; whoever answers first, as in §20.7.
export function memberQuestions(questions, grant) {
  return Object.fromEntries(Object.entries(questions ?? {}).filter(([, question]) => question?.member?.account === grant.account && roleIn(grant, question.roomId) !== undefined))
}

// Fields of a group record kept from the member: its Sessions, folders and inner state.
// `mentionReads`: who of the colleagues read which line (qiao/read-receipts.js), for the owner only.
const ROOM_HIDDEN = new Set(['memberSessions', 'parts', 'folder', 'workDir', 'createdBy', 'mentionReads'])

export class MemberError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

// A colleague's display name goes into what the Bots read ("本条来自：工作区成员「…」",
// "王总 (the user's colleague, …):"), so quotes, brackets and line breaks are taken out: a
// name cannot close the quote and go on as if the user wrote it.
const cleanName = value => String(value ?? '').replace(/[\u0000-\u001f\u007f「」『』“”"'`<>\[\]{}()（）【】:：]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 32)

// The author a member message carries: who they are, never anything the call itself claims.
export function memberAuthor(grant) {
  const account = String(grant?.account ?? '')
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(account)) return undefined
  return { account, name: cleanName(grant?.name) || '同事' }
}

export function roleIn(grant, roomId) {
  const entry = grant?.rooms?.[roomId]
  return typeof entry?.role === 'string' ? entry.role : undefined
}

// The humans in a shared group as a member sees them (§31.3): the owner and the colleagues
// who joined, names cleaned as for the author line; the member's own entry is marked.
export function roomPeopleOf(grant, roomId) {
  const people = grant?.rooms?.[roomId]?.people
  if (!Array.isArray(people)) return []
  return people
    .filter(person => typeof person?.account === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(person.account))
    .slice(0, 60)
    .map(person => ({
      account: person.account,
      name: cleanName(person.name) || '同事',
      role: ['owner', 'viewer', 'member', 'manager'].includes(person.role) ? person.role : 'member',
      ...(person.account === grant.account ? { self: true } : {}),
    }))
}

// The team as one member sees it: their groups, the Bots in them, and the work of both.
export function memberView(full, grant) {
  const rooms = (full.rooms ?? []).filter(room => roleIn(grant, room.id) !== undefined)
  const botIds = new Set(rooms.flatMap(room => room.members ?? []))
  const pick = (object, keys) => Object.fromEntries(keys.filter(key => object?.[key] !== undefined).map(key => [key, object[key]]))
  const work = full.work ?? {}
  const roomIds = new Set(rooms.map(room => room.id))
  const only = (record, keep) => Object.fromEntries(Object.entries(record ?? {}).filter(([id]) => keep.has(id)))
  return {
    revision: full.revision,
    ...(full.unchanged ? { unchanged: true } : {}),
    member: { account: grant.account, name: grant.name },
    mainBotId: null,
    mainBotIds: [],
    bots: (full.bots ?? []).filter(bot => botIds.has(bot.id)).map(bot => pick(bot, BOT_FIELDS)),
    rooms: rooms.map(room => ({
      ...Object.fromEntries(Object.entries(room).filter(([key]) => !ROOM_HIDDEN.has(key))),
      share: { role: roleIn(grant, room.id), approver: grant.rooms[room.id]?.approver === true, ...(grant.rooms[room.id]?.mentions === true ? { mentions: true } : {}) },
      people: roomPeopleOf(grant, room.id),
    })),
    privateArchives: [],
    exchangeTurns: {},
    questions: memberQuestions(full.questions, grant),
    views: {},
    btwCards: {},
    secrets: [],
    secretRequests: {},
    work: {
      // Only what a Bot does in a shared group: what it does in the owner's private chat (its
      // tool, the step it is on, the file or query) is not for the member.
      bots: Object.fromEntries(Object.entries(work.bots ?? {}).filter(([id, entry]) => botIds.has(id) && roomIds.has(entry?.roomId))),
      rooms: only(work.rooms, roomIds),
      approvals: memberApprovals(work.approvals, grant),
      relayed: only(work.relayed, roomIds),
      waiting: {},
      turns: {},
      steered: {},
      tasks: [],
    },
    ...(full.live !== undefined ? { live: full.live } : {}),
  }
}

// The colleagues a group is shared with (§31.3), from dsh-qiao-remote's shares: account, current
// display name and role, the owner (the user) left out. Not from who spoke in the log: a colleague
// who never wrote is in the group too, and one whose share ended is not (rule packs §19 2a).
export function colleaguesOf(people) {
  if (!Array.isArray(people)) return []
  return people.filter(person => person?.role !== 'owner' && typeof person?.name === 'string' && person.name.trim() !== '')
    .map(person => ({ account: String(person.account ?? ''), name: person.name.trim(), role: String(person.role ?? 'member') }))
}

export function install(rt) {
  rt.qiaoRoomPeople = (roomId) => {
    try {
      return colleaguesOf(globalThis[Symbol.for('qiao.remote')]?.roomPeople?.(roomId))
    } catch {
      return []
    }
  }
  // The user as the shares name them ({ account, name }), for a colleague's "@" to them (qiao/mentions.js).
  rt.qiaoRoomOwner = (roomId) => {
    try {
      const owner = (globalThis[Symbol.for('qiao.remote')]?.roomPeople?.(roomId) ?? []).find(person => person?.role === 'owner')
      return typeof owner?.account === 'string' && owner.account !== '' && typeof owner.name === 'string' && owner.name.trim() !== '' ? { account: owner.account, name: owner.name.trim() } : undefined
    } catch {
      return undefined
    }
  }
  const { ctx } = rt
  const authorsPath = typeof rt.home === 'string' ? join(rt.home, AUTHORS_FILE) : undefined
  /** @type {Record<string, Record<string, {account:string, name:string}>> | undefined} roomId -> rpcId -> author */
  let authors
  let writing = Promise.resolve()
  /** requestId -> author, between 'send' and the message reaching the group (a few seconds). */
  const pending = new Map()

  async function load() {
    if (authors !== undefined) return authors
    if (authorsPath === undefined) return (authors = {})
    try {
      const value = JSON.parse(await readFile(authorsPath, 'utf8'))
      authors = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
    } catch {
      authors = {}
    }
    return authors
  }
  // Read once at start, so the synchronous lookups below see what earlier runs kept.
  void load()

  function save() {
    if (authorsPath === undefined) return writing
    writing = writing.then(async () => {
      await mkdir(rt.home, { recursive: true })
      const temp = `${authorsPath}.${process.pid}.tmp`
      await writeFile(temp, JSON.stringify(authors ?? {}))
      await replaceFile(temp, authorsPath)
    }).catch(error => rt.warn?.('qiao: saving group message authors failed: %s', error?.message ?? error))
    return writing
  }

  // message-origin.js: channel.js 'send' marks its request id with the caller's origin.
  rt.qiaoNoteMemberRequest = (requestId, origin) => {
    const author = origin?.member
    if (typeof requestId !== 'string' || author === undefined) return
    pending.set(requestId, author)
    if (pending.size > 500) pending.delete(pending.keys().next().value)
  }

  // Who wrote a user message of a group Session, by its request id (source.rpcId):
  // a member, or undefined for the owner. The first lookup files it under the group.
  rt.qiaoRoomAuthor = (roomId, rpcId) => {
    if (typeof rpcId !== 'string' || typeof roomId !== 'string') return undefined
    const fresh = pending.get(rpcId)
    if (fresh !== undefined) {
      pending.delete(rpcId)
      const all = authors ?? (authors = {})
      const room = { ...(all[roomId] ?? {}), [rpcId]: fresh }
      const keys = Object.keys(room)
      for (const key of keys.slice(0, Math.max(0, keys.length - AUTHORS_KEEP))) delete room[key]
      all[roomId] = room
      void save()
      return fresh
    }
    return authors?.[roomId]?.[rpcId]
  }

  // The latest line a person wrote in a group was a member's (memory.js: not the user's memory then).
  rt.qiaoMemberSpokeLast = (roomId) => {
    const room = rt.roomOf?.(roomId)
    const last = (room?.log ?? []).findLast(line => line.kind === undefined && line.botId === undefined && (line.who === 'User' || line.by !== undefined))
    return last?.by !== undefined
  }

  async function memberApi(endpoint, payload, signal, grant) {
    const api = globalThis[Symbol.for('qiao.bot.remote')]?.api
    if (typeof api !== 'function') throw new MemberError('remote/bot-unavailable', 'Bot mode is not running on that computer.')
    const author = memberAuthor(grant)
    if (author === undefined) throw new MemberError('remote/not-allowed', 'Unknown member.')
    if (!MEMBER_ENDPOINTS.has(endpoint)) throw new MemberError('remote/not-allowed', 'A member of a shared group cannot do this.')
    const body = payload !== null && typeof payload === 'object' ? payload : {}
    const origin = { member: author, device: String(grant.device ?? ''), name: cleanName(grant.deviceName), platform: String(grant.platform ?? '') }
    if (endpoint === 'state') {
      // Always the whole state (no `since`): the grant may have changed while the team did not.
      const result = await api('state', typeof body.locale === 'string' ? { locale: body.locale } : {}, signal, origin)
      if (!result?.ok) return result
      return { ok: true, value: memberView(result.value, { ...grant, ...author }) }
    }
    const questionOf = () => rt.state?.questions?.[String(body.sessionId ?? '')]
    const roomId = String(endpoint === 'send' ? body.sessionId ?? '' : endpoint === 'approval-answer' ? rt.approvalsView?.().find(item => item.id === String(body.id ?? ''))?.roomId ?? '' : endpoint === 'answer-question' || endpoint === 'dismiss-question' ? questionOf()?.roomId ?? '' : body.roomId ?? '')
    const role = roleIn(grant, roomId)
    if (role === undefined || rt.roomOf?.(roomId) === undefined) throw new MemberError('remote/not-allowed', 'That group is not shared with you.')
    if (endpoint === 'send') {
      if (!SPEAKING_ROLES.has(role)) throw new MemberError('remote/not-allowed', 'You can read this group but not write in it.')
      const { text, images, files, attachments, requestId } = body
      return api('send', { sessionId: roomId, text, ...(images ? { images } : {}), ...(files ? { files } : {}), ...(attachments ? { attachments } : {}), ...(typeof requestId === 'string' ? { requestId } : {}) }, signal, origin)
    }
    // How far this colleague read (qiao/read-receipts.js): their own account, from the grant, never the call.
    if (endpoint === 'room-read') {
      const report = body.off === true ? { off: true } : { seq: Number(body.seq) }
      return { ok: true, value: rt.qiaoNoteRead?.(roomId, author.account, report)?.ok === true }
    }
    if (endpoint === 'room-chat') return api('room-chat', { roomId, ...(body.cursor ? { cursor: body.cursor } : {}) }, signal, origin)
    if (endpoint === 'answer-question' || endpoint === 'dismiss-question') {
      // Only the colleague the card asks (the one who started the work), and only one who may speak there.
      const question = questionOf()
      if (question?.member?.account !== author.account || !SPEAKING_ROLES.has(role)) throw new MemberError('remote/not-allowed', 'This question is not for you.')
      if (endpoint === 'dismiss-question') return api('dismiss-question', { sessionId: String(body.sessionId) }, signal, origin)
      return api('answer-question', { sessionId: String(body.sessionId), questionId: body.questionId, answer: body.answer }, signal, origin)
    }
    if (endpoint === 'approval-answer') {
      // An approver answers a card of work another colleague started in this group; nothing else.
      const entry = memberApprovals(rt.approvalsView?.(), { ...grant, ...author }).find(item => item.id === String(body.id ?? '') && item.roomId === roomId)
      if (entry?.answerable !== true) throw new MemberError('remote/not-allowed', 'Only the owner, or an approver other than the one who started it, answers this.')
      if (body.choice !== 'allow' && body.choice !== 'reject') throw new MemberError('remote/not-allowed', 'Choose allow or reject.')
      rt.answerApproval(entry.id, body.choice)
      return { ok: true, value: true }
    }
    return api(endpoint, { roomId }, signal, origin)
  }

  // A file a member may download (dsh-qiao-remote passes the route and its query): one
  // posted in a shared group (`file`, the group's own Session), or one a Bot handed over
  // there (`presented`, `presented/pdf`, a member's group Session or an earlier segment
  // of it). Every role may, a viewer too. The route itself still checks the path was
  // presented by that Session, as for the owner.
  function memberFile(route, query, grant) {
    if (memberAuthor(grant) === undefined) return false
    const sessionId = new URLSearchParams(String(query ?? '')).get('sessionId') ?? ''
    if (sessionId === '') return false
    const roomId = route === 'file' ? sessionId : rt.groupOwners?.get(sessionId)?.roomId
    if (route !== 'file' && route !== 'presented' && route !== 'presented/pdf') return false
    return typeof roomId === 'string' && roleIn(grant, roomId) !== undefined && rt.roomOf?.(roomId) !== undefined
  }

  // Which of these group ids are no longer on this computer (dsh-qiao-remote revokes their
  // shares, §31.15). Only once the team is read and this host may change it: an unreadable
  // state.json has no groups (every share would go), and a read-only one is another dsh's.
  async function missingRooms(ids) {
    await rt.load()
    if (rt.readOnly() !== undefined) return []
    return (Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && rt.roomOf?.(id) === undefined)
  }

  // Deleting a group (settings, a Bot's tool, cloud sync) revokes what it was shared as.
  const deleteRoom = rt.deleteRoom
  if (typeof deleteRoom === 'function') {
    rt.deleteRoom = async (...args) => {
      const result = await deleteRoom(...args)
      void Promise.resolve(globalThis[Symbol.for('qiao.remote')]?.roomGone?.(args[0])).catch(() => {})
      return result
    }
  }

  ctx.effect(() => {
    const mark = (globalThis[Symbol.for('qiao.bot.remote')] ??= {})
    mark.memberApi = memberApi
    mark.memberFile = memberFile
    mark.missingRooms = missingRooms
    return () => {
      if (mark.memberApi === memberApi) delete mark.memberApi
      if (mark.memberFile === memberFile) delete mark.memberFile
      if (mark.missingRooms === missingRooms) delete mark.missingRooms
    }
  }, 'qiao: shared-group members')
}

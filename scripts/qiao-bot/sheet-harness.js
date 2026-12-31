// The harness of rows.test.mjs, shared with task-sheet.test.mjs (Bot spec §39, step 3): a team
// with a fake DSH, real group rounds, and a lead's turns.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRuntime } from '../../internal/app/plugins/qiao-bot/index.js'
import { fakeContext } from './fake-ctx.js'

export function start({ home = mkdtempSync(join(tmpdir(), 'qiao-sheet-')), config = {} } = {}) {
  const ctx = fakeContext()
  const workspaces = new Map()
  const sent = []
  const inboxes = new Map()
  const inboxOf = (sessionId) => {
    if (!inboxes.has(sessionId)) {
      const inbox = { nextTurn: [], nextStep: [] }
      inbox.remove = (id) => {
        for (const list of ['nextTurn', 'nextStep']) {
          const at = inbox[list].findIndex(message => message.id === id)
          if (at !== -1) {
            inbox[list] = inbox[list].toSpliced(at, 1)
            return true
          }
        }
        return false
      }
      inboxes.set(sessionId, inbox)
    }
    return inboxes.get(sessionId)
  }
  let sessions = 0
  const keep = sessionId => message => sent.push({ sessionId, message })
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'deepseek-v4-flash' }],
      resolveModelInfo: async () => ({}),
    },
    workspaceRegistry: {
      get: id => workspaces.get(id),
      resolveByPath: async () => undefined,
      create: async (path) => {
        const workspace = { id: `w${workspaces.size + 1}`, path }
        workspaces.set(workspace.id, workspace)
        return workspace
      },
      archiveSession: async () => {},
    },
    sessionController: {
      create: async () => ({ sessionId: `s${++sessions}` }),
      resolveAgent: async sessionId => ({ agent: { id: sessionId, session: { id: sessionId }, inbox: inboxOf(sessionId), followup: keep(sessionId), steer: keep(sessionId), inject: keep(sessionId), cancel: () => sent.push({ sessionId, cancel: true }) } }),
      selectModel: async () => {},
      prompt: async (request) => {
        const inbox = inboxOf(request.sessionId)
        inbox[request.mode === 'steer' ? 'nextStep' : 'nextTurn'].push({ id: randomUUID(), role: 'user', source: { kind: 'user', rpcId: request.requestId }, content: request.content })
        return { accepted: true }
      },
      page: async () => ({ events: [] }),
    },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  let route
  const register = ctx.connection.fetch.register
  ctx.connection.fetch.register = (options) => {
    route = options
    return register(options)
  }
  const rt = createRuntime(ctx, { home, rowSettleMs: 20, ...config })
  rt.botShot = async () => 'x'
  const call = async (endpoint, payload) => {
    const response = await route.fetch(new Request('http://localhost/api/bot', { method: 'POST', body: JSON.stringify({ endpoint, payload }) }))
    return response.json()
  }
  // Session events arrive one at a time in DSH; awaiting each listener keeps that order.
  const emit = async (sessionId, event) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) await listener({ id: sessionId }, { time: Date.now(), ...event })
  }
  const compose = (sessionId, content, mode = 'queue') => ctx.sessionController.prompt({ requestId: randomUUID(), sessionId, mode, content: [{ type: 'text', text: content }] })
  // Rounds still running when a test ends are stopped, so a failed test does not hang.
  const rounds = []
  const relay = (roomId, callId = randomUUID()) => {
    const controller = new AbortController()
    rounds.push(controller)
    return ctx.registeredTools.get('group_relay').execute({}, { agent: { id: roomId, inbox: inboxOf(roomId) }, callId, signal: controller.signal })
  }
  const answered = new Set()
  // A group turn: it takes the call, says `text`, and ends with `reason`.
  const answer = async (sessionId, exchangeId, text, turn, reason = { kind: 'completed' }, between = async () => {}) => {
    answered.add(exchangeId)
    await emit(sessionId, { type: 'turn/start', data: { turn } })
    await emit(sessionId, { type: 'user/message', data: { source: { kind: 'bot', role: 'room', exchangeId }, content: [{ type: 'text', text: 'your turn' }] } })
    await between()
    await emit(sessionId, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
    await emit(sessionId, { type: 'turn/end', data: { turn, reason } })
  }
  const stop = async ({ keep: kept = false } = {}) => {
    for (const controller of rounds) controller.abort()
    await ctx.dispose()
    if (!kept) rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { call, emit, compose, relay, inboxOf, answer, answered, stop, sent, ctx, home, rt }
}

export const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))
export const waitFor = async (check, ms = 2000) => {
  for (let at = 0; at < ms; at += 10) {
    const value = check()
    if (value !== undefined && value !== false) return value
    await settle(10)
  }
  return undefined
}
export const roomTurns = sent => sent.filter(entry => entry.message?.source?.role === 'room')
export const turnFor = (sent, ...earlier) => waitFor(() => roomTurns(sent).find(entry => !earlier.includes(entry)))

// 小巧 (the Main Bot) and three members in one group 小巧 leads.
export async function team(h, names = ['Dev', 'Review', 'Release']) {
  const { call, sent, rt } = h
  const chief = (await call('state', {})).value.mainBotId
  const ids = {}
  for (const name of names) ids[name] = (await call('create-bot', { name })).value.id
  const room = (await call('create-room', { name: 'Ship', members: [chief, ...names.map(name => ids[name])] })).value
  await call('update-room', { id: room.id, mode: 'admin' })
  sent.length = 0
  const chat = rt.chatOf(chief)
  let turn = 6
  // A turn of 小巧's own chat the user opened; `fn` runs inside it.
  const inTurn = async (fn, text = '把这两处改了再发版') => {
    turn += 1
    // DSH's order: the turn starts, then it reads the message.
    await h.emit(chat, { type: 'turn/start', data: { turn } })
    await h.emit(chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
    const out = await fn({ agent: { id: chat }, callId: randomUUID() })
    return out
  }
  const endTurn = () => h.emit(chat, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
  const tool = (name, args, exec) => h.ctx.registeredTools.get(name).execute(args, exec)
  // 小巧 posts from its own chat, and the group's relay opens the round.
  const post = async (args) => {
    const result = await inTurn(exec => tool('post_to_group', { group: 'Ship', ...args }, exec))
    const delivered = sent.findLast(entry => entry.sessionId === room.id && entry.message.source.role === 'post')
    await h.emit(room.id, { type: 'user/message', data: { source: delivered.message.source, content: delivered.message.content } })
    return { result, running: h.relay(room.id) }
  }
  const seatOf = name => rt.state.rooms[room.id].sessions[ids[name]]
  const nameOf = entry => Object.entries(rt.state.rooms[room.id].sessions).find(([, id]) => id === entry.sessionId)?.[0]
  const who = entry => Object.keys(ids).find(name => ids[name] === nameOf(entry)) ?? (nameOf(entry) === chief ? 'chief' : undefined)
  return { chief, chat, ids, room, post, inTurn, endTurn, tool, seatOf, who }
}

// Stop acts on the work wherever it is (Bot spec §39.5, 2026-11-25): a call on its way to a
// member stops with it, not only a running turn. 2026-11-24 22:33:48 小巧 stopped 苏木; its
// group seat was moving on to a fresh part with the group's call in hand, and from 22:35:06
// it worked on that call for three more minutes ("还没停下？").
//
//   vendor/dsh/node --test scripts/qiao-bot/stop-in-transit.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../../internal/app/plugins/qiao-bot/index.js'
import { SOURCE_KIND } from '../../internal/app/plugins/qiao-bot/src/host/constants.js'
import { fakeContext } from './fake-ctx.js'

const seed = () => ({
  version: 1,
  mainBotIds: ['a'],
  bots: {
    a: { id: 'a', name: '小巧', role: '团队负责人', sessionId: 'a', model: 'deepseek/v4', createdAt: 1 },
    b: { id: 'b', name: '苏木', role: '架构', sessionId: 'b', model: 'deepseek/v4', createdAt: 2 },
    c: { id: 'c', name: '陆离', role: '复核', sessionId: 'c', model: 'deepseek/v4', createdAt: 3 },
  },
  rooms: { r1: { id: 'r1', name: 'Qiao 迭代小组', members: ['a', 'b', 'c'], mode: 'admin', admin: 'a', named: true, sessions: { a: 'ga', b: 'gb', c: 'gc' }, log: [], seq: 0, seen: {} } },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
  prefs: {},
  revision: 0,
})

async function start(t) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-stop-transit-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(seed()))
  const bench = { tokens: 1_000 }
  const ctx = fakeContext({ services: { tokenMeter: { measure: () => ({ totalTokens: bench.tokens }) } } })
  const agents = new Map()
  const agentOf = (sessionId) => {
    if (!agents.has(sessionId)) {
      const calls = []
      const cancelled = []
      const nextStep = []
      const nextTurn = []
      const inbox = {
        nextStep,
        nextTurn,
        remove(id) {
          for (const list of [nextStep, nextTurn]) {
            const at = list.findIndex(message => message.id === id)
            if (at !== -1) { list.splice(at, 1); return true }
          }
          return false
        },
      }
      const keep = list => message => { calls.push(message); list.push(message) }
      const session = { id: sessionId, seq: 2, requestHeader: () => ({ config: { provider: 'deepseek', model: 'v4' } }), deriveMessages: () => [], toolHistory: () => [], eventAt: () => undefined }
      // A part switch waits for the Session to be idle; here it never is, so the switch
      // stays in flight with what it carries.
      agents.set(sessionId, { id: sessionId, session, calls, cancelled, inbox, status: 'running', followup: keep(nextTurn), steer: keep(nextStep), inject: keep(nextStep), cancel(reason) { cancelled.push(reason) }, whenIdle: () => new Promise(() => {}) })
    }
    return agents.get(sessionId)
  }
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'v4' }],
      resolveModelInfo: async () => ({ context: { contextWindow: 100_000 }, defaultMaxTokens: 8_000 }),
    },
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { create: async () => ({ sessionId: 's1' }), resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {} },
  })
  const rt = createRuntime(ctx, { home })
  t.after(async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
  })
  let seq = 0
  const emit = (id, type, data) => {
    for (const listener of ctx.listeners.get('session/event') ?? []) {
      if (listener.length >= 2) listener({ id }, { type, seq: ++seq, time: Date.now(), data })
    }
  }
  const tool = (name, args, sessionId = 'a') => ctx.registeredTools.get(name).execute(args, { agent: { id: sessionId } })
  await tool('list_bots', {})
  const preStep = ctx.listeners.get('agent/pre-step').find(listener => /adoptCompaction/.test(String(listener)))
  // The round's call to 苏木 reaches its seat at a step that is turned away: the part is past
  // its hard line, so it moves on to a fresh one and carries the call along.
  const callInTransit = async () => {
    const call = { id: 'm-call', role: 'user', content: [{ type: 'text', text: '[Group chat "Qiao 迭代小组" · your turn]\n@苏木 刚才私聊发你的那条，以这里为准。' }], source: { kind: SOURCE_KIND, form: 'relay', role: 'room', roomId: 'r1', exchangeId: 'x-room' } }
    const own = { id: 'm-user', role: 'user', content: [{ type: 'text', text: '先别查了' }], source: { kind: 'user' } }
    emit('gb', 'turn/start', { turn: 3 })
    bench.tokens = 95_000
    const decision = await preStep({ agent: agentOf('gb'), messages: [call, own], step: 1, signal: new AbortController().signal }, () => ({ kind: 'continue' }))
    assert.equal(decision.kind, 'reject')
    emit('gb', 'turn/end', { turn: 3, reason: { kind: 'blocked' } })
    const job = [...rt.switchJobs()].find(entry => entry.botId === 'b' && entry.roomId === 'r1')
    assert.ok(job, 'the seat is moving on to a fresh part')
    assert.equal(job.carry.length, 2)
    return job
  }
  return { rt, ctx, agentOf, emit, tool, callInTransit }
}

test('2026-11-24: stop on a member drops the group call its part switch carries, and the fresh part does not pick the turn up', async (t) => {
  const h = await start(t)
  // 苏木 runs the request in its own chat too.
  h.emit('b', 'turn/start', { turn: 12 })
  const job = await h.callInTransit()
  const said = await h.tool('stop', { bot: '苏木', reason: '先不做了' })
  assert.match(said, /Stopped what 苏木 was doing/)
  assert.deepEqual(job.carry.map(message => message.id), ['m-user'], 'the user\'s own words stay, the team\'s call goes')
  assert.equal(job.stopped, true)
  assert.equal(job.resume, false)
  assert.ok(h.agentOf('b').cancelled.length > 0, 'its own chat stopped as before')
})

test('drop_queued without stop leaves a part switch that carries a running turn alone, and takes a turned-away call back', async (t) => {
  const h = await start(t)
  const job = await h.callInTransit()
  // A step-1 switch carries a call no turn has taken up yet: what waits.
  await h.tool('drop_queued', { bot: '苏木' })
  assert.deepEqual(job.carry.map(message => message.id), ['m-user'])
  // A switch in the middle of a turn carries running work: it stays without stop.
  assert.equal(h.rt.withdrawSwitchInput('gb', { keepRunning: true }), job.resume ? -1 : 0)
})

test('the group\'s "Stop all" (stop_group, the task board) also stops a seat that is moving on with a call', async (t) => {
  const h = await start(t)
  const job = await h.callInTransit()
  assert.equal(await h.rt.stopRoomWork('r1'), true)
  assert.deepEqual(job.carry.map(message => message.id), ['m-user'])
  // The group sees that 苏木's work was stopped.
  const post = h.agentOf('r1').calls.at(-1)
  assert.equal(post.source.stopped, true)
  assert.equal(post.source.senderSessionId, 'b')
})

test('calls a round has not started for the member, and the round\'s calls in its seat\'s inbox, are withdrawn with it', async (t) => {
  const h = await start(t)
  const round = { roomId: 'r1', slots: [{ id: 'c', name: '陆离', status: 'waiting' }, { id: 'b', name: '苏木', status: 'waiting' }, { id: 'b', name: '苏木', status: 'posted' }], replies: [], started: [], failed: [], passed: [] }
  h.rt.roomProgress.set('round-1', round)
  h.agentOf('gb').inbox.nextTurn.push({ id: 'queued-call', content: [{ type: 'text', text: '@苏木 你接着复核' }], source: { kind: SOURCE_KIND, role: 'room', roomId: 'r1', exchangeId: 'x2' } })
  h.agentOf('gb').inbox.nextTurn.push({ id: 'user-note', content: [{ type: 'text', text: '用户的话' }], source: { kind: 'user' } })
  const said = await h.tool('stop', { bot: '苏木' })
  assert.match(said, /2 queued messages/)
  assert.deepEqual(round.slots.map(slot => `${slot.id}:${slot.status}`), ['c:waiting', 'b:posted'])
  assert.deepEqual(h.agentOf('gb').inbox.nextTurn.map(message => message.id), ['user-note'])
})

test('stopping a group\'s work for a request also stops what the same members do for it in their own chats', async (t) => {
  const h = await start(t)
  h.emit('a', 'turn/start', { turn: 1 })
  h.emit('a', 'user/message', { content: [{ type: 'text', text: '插件页一直加载' }], source: { kind: 'user' } })
  assert.match(await h.tool('post_to_group', { group: 'Qiao 迭代小组', message: '@苏木 只查不改：插件页一直加载。' }), /^Posted/)
  const root = Object.keys(h.rt.state.works).find(id => h.rt.qiaoIsRoot(id))
  // From before one-run.js: the same request also went to 苏木's own chat, where it runs.
  h.rt.openWork('w-own', { from: 'a', to: 'b', parent: root })
  h.emit('b', 'turn/start', { turn: 4 })
  h.emit('b', 'user/message', { content: [{ type: 'text', text: '[Message from 小巧]\n只查不改：插件页一直加载。' }], source: { kind: SOURCE_KIND, form: 'relay', role: 'request', exchangeId: 'w-own', senderSessionId: 'a', senderName: '小巧' } })
  // Another request of 小巧's that 苏木 works on is left alone.
  h.rt.openWork('w-other', { from: 'a', to: 'b' })
  const said = await h.tool('stop', { group: 'Qiao 迭代小组' })
  assert.match(said, /^Dropped the queued work of "Qiao 迭代小组"/)
  assert.ok(h.agentOf('b').cancelled.length > 0, 'its own-chat turn for the request stopped')
  assert.equal(h.rt.state.works['w-own'], undefined)
  assert.ok(h.rt.state.works['w-other'] !== undefined)
})

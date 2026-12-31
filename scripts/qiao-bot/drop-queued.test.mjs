// The Main Bot withdraws work already handed out with drop_queued: what waits in a Bot's
// inbox, the works it was given and what it handed on for them, a group's parked calls;
// and what would come back for withdrawn work later is dropped (qiao/drop-queued.js),
// through the plugin (internal/app/plugins/qiao-bot on fake dsh agents.
//
//   vendor/dsh/node --test scripts/qiao-bot/drop-queued.test.mjs
import { PLUGIN, pluginSource } from './source.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { fakeContext } from './fake-ctx.js'
import { isWithdrawn } from '../../internal/app/plugins/qiao-bot/qiao/drop-queued.js'
import { actionOf } from '../../internal/app/plugins/qiao-bot/qiao/team-actions.js'

const DIST = PLUGIN
const plugin = await import(pathToFileURL(join(DIST, 'index.js')).href)

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  whaleStored: true,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '助理', model: 'deepseek/v4', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: '阿岚', role: '市场', instructions: '', createdAt: 2 },
    b3: { id: 'b3', sessionId: 'b3', name: '陆离', role: '研发', instructions: '', createdAt: 3 },
    p4: { id: 'p4', sessionId: 'p4', name: '老周', role: '私人', instructions: '', createdAt: 4, private: true },
  },
  rooms: {
    r1: { id: 'r1', name: '周报群', named: true, members: ['m1', 'b2', 'b3'], admin: 'm1', mode: 'everyone', sessions: { b2: 'g2', b3: 'g3' }, seq: 0, log: [] },
  },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

// A team message as DS-Bot puts it in an inbox.
const relay = (id, role, from, extra = {}) => ({ id: `msg-${id}`, source: { kind: 'bot', form: 'relay', role, exchangeId: id, senderSessionId: from, senderName: from, ...extra } })

function start() {
  const home = mkdtempSync(join(tmpdir(), 'qiao-drop-queued-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(TEAM))
  const ctx = fakeContext()
  const agents = new Map()
  // Each Session's dsh Agent: its inbox, what was delivered to it, and whether it was cancelled.
  const agentOf = (id) => {
    if (!agents.has(id)) {
      const agent = {
        id,
        session: { id },
        cancelled: [],
        delivered: [],
        inbox: {
          nextTurn: [],
          nextStep: [],
          remove(messageId) {
            for (const list of [this.nextTurn, this.nextStep]) {
              const at = list.findIndex(message => message.id === messageId)
              if (at !== -1) {
                list.splice(at, 1)
                return true
              }
            }
            return false
          },
        },
        followup(message) { this.delivered.push(message) },
        steer(message) { this.delivered.push(message) },
        cancel(cause) { this.cancelled.push(cause) },
      }
      agents.set(id, agent)
    }
    return agents.get(id)
  }
  Object.assign(ctx, {
    llm: { listProviders: () => [], listModels: async () => [], resolveModelInfo: async () => ({}) },
    workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {} },
    sessionController: { resolveAgent: async sessionId => ({ agent: agentOf(sessionId) }), selectModel: async () => {} },
    sessionTitle: { rename: async () => {} },
    sessions: { flush: async () => {}, get: () => undefined },
  })
  const rt = plugin.createRuntime(ctx, { home, github: false, diagnosticsFile: false, updateCheck: false, memoryReview: false })
  const tool = ctx.registeredTools.get('drop_queued')
  const call = (args, caller = 'm1') => tool.execute(args, { agent: { id: caller } })
  // What a Bot was told, as text.
  const toldTo = id => agentOf(id).delivered.map(message => message.content?.[0]?.text ?? '')
  const stop = async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
  return { ctx, rt, home, agentOf, call, toldTo, stop }
}

test('a delivery for withdrawn work is recognised by its reply, its work or its handed-back request', () => {
  const withdrawn = new Set(['x1', 'w1'])
  assert.equal(isWithdrawn(withdrawn, { role: 'reply', replyTo: 'x1' }), true)
  assert.equal(isWithdrawn(withdrawn, { role: 'reply', replyTo: 'x2', work: 'w1' }), true)
  assert.equal(isWithdrawn(withdrawn, { role: 'request', exchangeId: 'x1', deferred: true }), true)
  assert.equal(isWithdrawn(withdrawn, { role: 'request', exchangeId: 'x1' }), false, 'a new request with that id is not a hand-back')
  assert.equal(isWithdrawn(withdrawn, { role: 'reply', replyTo: 'x3' }), false)
})

test('only a Main Bot drops queued work, of exactly one Bot, group or everyone, never its own', async (t) => {
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  await assert.rejects(team.call({ bot: '阿岚' }, 'b3'), /Only a Main Bot/)
  await assert.rejects(team.call({}), /exactly one/)
  await assert.rejects(team.call({ bot: '阿岚', group: '周报群' }), /exactly one/)
  await assert.rejects(team.call({ bot: '小巧' }), /That is you/)
  await assert.rejects(team.call({ bot: '无名' }), /No Bot named/)
  await assert.rejects(team.call({ group: '无名群' }), /No group chat/)
})

test('an idle Bot\'s queue: the team\'s requests and results go, the user\'s messages and profile updates stay, and other askers hear of it', async (t) => {
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  const inbox = team.agentOf('b2').inbox
  inbox.nextTurn.push(
    relay('x-main', 'request', 'm1'),
    relay('x-b3', 'request', 'b3'),
    { id: 'msg-user', source: { kind: 'user' } },
    relay('x-update', 'update', 'm1'),
  )
  team.rt.openWork('x-main', { from: 'm1', to: 'b2' })
  team.rt.openWork('x-b3', { from: 'b3', to: 'b2' })

  const answer = await team.call({ bot: '阿岚', reason: '需求变了' })
  assert.match(answer, /^Dropped the queued work of 阿岚: 2 queued messages; 2 pieces of work given out\./)
  assert.match(answer, /Told 陆离 not to wait for it/)
  assert.deepEqual(inbox.nextTurn.map(message => message.id), ['msg-user', 'msg-x-update'])
  assert.deepEqual(Object.keys(team.rt.state.works ?? {}), [], 'the works it was given are gone')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(team.toldTo('b3').length, 1)
  assert.match(team.toldTo('b3')[0], /小巧 withdrew this request before 阿岚 answered it.*Reason: 需求变了/s)
  assert.deepEqual(team.toldTo('m1'), [], 'the Main Bot that withdrew it is not woken')
})

test('withdrawn work does not come back: the part handed on is withdrawn too, and its late reply is dropped', async (t) => {
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  // 小巧 gave 阿岚 w1; 阿岚 handed part of it (w2) to 陆离, whose request still waits; and part (w3) to 老周's group work.
  team.rt.openWork('w1', { from: 'm1', to: 'b2' })
  team.rt.openWork('w2', { from: 'b2', to: 'b3', parent: 'w1' })
  team.agentOf('b3').inbox.nextTurn.push(relay('w2', 'request', 'b2'))

  const answer = await team.call({ bot: '阿岚' })
  assert.match(answer, /1 queued message; 1 piece of work given out/)
  assert.deepEqual(team.agentOf('b3').inbox.nextTurn, [], '陆离 never starts the part it was handed')
  assert.deepEqual(team.rt.state.works, {})

  // A reply that was already on its way, and a result handed back for the old work.
  await team.rt.deliver({ fromId: 'b3', toId: 'b2', text: '做完了', role: 'reply', replyTo: 'w2', work: 'w1' })
  await team.rt.deliver({ fromId: 'b3', toId: 'b2', text: '结果', role: 'reply', replyTo: 'other', work: 'w1', deferred: true })
  assert.deepEqual(team.toldTo('b2'), [], '阿岚 is not woken by withdrawn work')
  // Ordinary work still reaches it.
  await team.rt.deliver({ fromId: 'm1', toId: 'b2', text: '新任务', role: 'request' })
  assert.match(team.toldTo('b2').at(-1), /新任务/)
})

test('a running Bot keeps its current task without stop; with stop that ends too and its asker hears once', async (t) => {
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  team.rt.openWork('now', { from: 'b3', to: 'b2' })
  team.rt.openWork('older', { from: 'm1', to: 'b2' })
  const result = relay('r-now', 'reply', 'b3', { work: 'now' })
  team.agentOf('b2').inbox.nextTurn.push(result, relay('queued', 'request', 'm1'))
  team.rt.live.set('b2', { turn: 3, info: relay('now', 'request', 'b3').source, texts: [], shown: 0, joined: [{ info: relay('read-mid', 'request', 'b3').source, text: '顺便看下' }], later: [] })

  const keep = await team.call({ bot: '阿岚' })
  assert.match(keep, /Still running its current task: 阿岚/)
  assert.deepEqual(team.agentOf('b2').inbox.nextTurn.map(message => message.id), ['msg-r-now'], 'what came back for the running task stays')
  assert.deepEqual(Object.keys(team.rt.state.works), ['now'])
  assert.deepEqual(team.agentOf('b2').cancelled, [])
  // The request it read mid-turn is not handed back after the turn.
  await team.rt.deliver({ fromId: 'b3', toId: 'b2', sessionId: 'b2', text: '顺便看下', role: 'request', exchangeId: 'read-mid', deferred: true })
  assert.deepEqual(team.toldTo('b2'), [])

  const stopped = await team.call({ bot: '阿岚', stop: true })
  assert.match(stopped, /Stopped what 阿岚 was doing/)
  assert.equal(team.agentOf('b2').cancelled.length, 1)
  assert.deepEqual(team.rt.state.works, {})
  await new Promise(resolve => setImmediate(resolve))
  const told = team.toldTo('b3')
  assert.equal(told.filter(text => /withdrew this request/.test(text)).length, 2, '陆离 hears once for the mid-turn request and once for the running one')
  // The stopped turn's own "was stopped before it could answer" goes nowhere.
  await team.rt.deliver({ fromId: 'b2', toId: 'b3', text: '阿岚 was stopped before it could answer your message.', role: 'reply', replyTo: 'now' })
  assert.equal(team.toldTo('b3').length, told.length)
})

test('a group\'s parked calls are dropped and a line says so; everyone leaves private Bots and the caller alone', async (t) => {
  const team = start()
  t.after(team.stop)
  await team.rt.load()
  const posted = []
  team.rt.postToRoom = async (room, bot, text, options) => { posted.push([room.id, bot.name, text, options]) }
  const stopped = []
  team.rt.stopRoomWork = async (roomId) => { stopped.push(roomId); return true }
  team.rt.roomOf('r1').paused = [{ id: 'b2', name: '阿岚' }, { id: 'b3', name: '陆离' }]

  const answer = await team.call({ group: '周报群' })
  assert.match(answer, /^Dropped the queued work of "周报群": in groups: "周报群" \(2 parked calls\)\./)
  assert.deepEqual(team.rt.roomOf('r1').paused, [])
  assert.equal(posted.length, 1)
  assert.deepEqual(posted[0][3], { quiet: true })
  assert.deepEqual(stopped, [], 'without stop the group is not stopped')
  assert.equal(JSON.parse(readFileSync(join(team.home, 'state.json'), 'utf8')).rooms.r1.paused.length, 0, 'saved')

  team.agentOf('p4').inbox.nextTurn.push(relay('x-p4', 'request', 'm1'))
  team.agentOf('m1').inbox.nextTurn.push(relay('x-m1', 'reply', 'b2'))
  const all = await team.call({ everyone: true, stop: true })
  assert.match(all, /Private Bots were left alone/)
  assert.equal(team.agentOf('p4').inbox.nextTurn.length, 1)
  assert.equal(team.agentOf('m1').inbox.nextTurn.length, 1, 'the caller\'s own inbox is not touched')
  assert.deepEqual(stopped, ['r1'])
})

test('the tool is a team tool, its call is drawn as an action, and the build closes it on private Bots', () => {
  const built = pluginSource()
  assert.match(built, /case ['"]stop_bot['"]:\s*case ['"]drop_queued['"]:\s*case ['"]stop['"]: \{/)
  // The Main Bot stops with stop (qiao/stop.js), which withdraws as drop_queued with stop does.
  assert.match(built, /Use it whenever the user says stop \(停下, 别做了, 先这样\) or calls work off/)
  const lookup = { bot: ref => (ref === '阿岚' ? { id: 'b2', name: '阿岚' } : undefined), room: ref => (ref === '周报群' ? { id: 'r1', name: '周报群' } : undefined) }
  assert.deepEqual(actionOf('drop_queued', { bot: '阿岚', stop: true }, 'Dropped the queued work of 阿岚: nothing was waiting.', lookup), { action: 'dropQueued', botId: 'b2', name: '阿岚', stop: true })
  assert.deepEqual(actionOf('drop_queued', { group: '周报群' }, 'Dropped the queued work of "周报群": …', lookup), { action: 'dropQueued', roomId: 'r1', room: '周报群' })
  assert.deepEqual(actionOf('drop_queued', { everyone: true }, 'Dropped the queued work of the team: …', lookup), { action: 'dropQueued', botId: null, name: null, everyone: true })
  assert.equal(actionOf('drop_queued', { bot: '阿岚' }, 'Error: Only a Main Bot…', lookup), undefined)
})

test('a Bot created without a name shows the name Qiao picked, read from the answer', () => {
  const team = { 小满: { id: 'b9', name: '小满' } }
  const lookup = { bot: ref => team[ref], room: () => undefined }
  assert.deepEqual(actionOf('create_bot', { role: '选品' }, 'Created 小满. It stays quiet until you hand it work, with message_bot or in a group.', lookup), { action: 'createBot', botId: 'b9', name: '小满' })
  assert.deepEqual(actionOf('create_bot', { role: '选品' }, 'Created 小满, working in /tmp/a.b. It stays quiet…', lookup), { action: 'createBot', botId: 'b9', name: '小满' })
  assert.deepEqual(actionOf('create_bot', { name: '阿岚' }, 'Created 阿岚. It stays quiet…', lookup), { action: 'createBot', botId: null, name: '阿岚' })
})

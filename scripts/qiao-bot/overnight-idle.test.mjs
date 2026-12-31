// The overnight check runs while the part is idle (src/host/parts.js overnightIdle, qiao/away.js),
// not when the next message arrives. Team log 2026-11-21 to 11-25: 13 turns were turned away
// right as a message came ("blocked", 0 tools), each the first after a night, each below the
// check line; the steward and the handoff note then took 22 to 139 s before the Bot read it.
// Case: 苏木's part in the group ended its turn 11-23 23:06:21 at about 70,800 tokens, and the
// next call came 11-24 22:32:47.
//
//   vendor/dsh/node --test scripts/qiao-bot/overnight-idle.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createRuntime } from '../../internal/app/plugins/qiao-bot/index.js'
import { fakeContext } from './fake-ctx.js'

const at = text => new Date(text).getTime()
const ENDED = at('2026-11-23T23:06:21')

const TEAM = {
  version: 1,
  mainBotIds: ['m1'],
  revision: 1,
  bots: {
    m1: { id: 'm1', sessionId: 'm1', name: '小巧', role: '团队负责人', model: 'deepseek/v4', instructions: '', createdAt: 1 },
    b2: { id: 'b2', sessionId: 'b2', name: '苏木', role: '架构', model: 'deepseek/v4', instructions: '', createdAt: 2 },
  },
  rooms: { r1: { id: 'r1', name: 'Qiao 迭代小组', named: true, members: ['m1', 'b2'], admin: 'm1', mode: 'admin', notice: '', sessions: { b2: 'g2' }, seq: 0, log: [] } },
  exchanges: [],
  exchangeTurns: {},
  questions: {},
}

function start(t, seed = TEAM) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-overnight-'))
  writeFileSync(join(home, 'state.json'), JSON.stringify(seed))
  const bench = { tokens: 70_804, answer: '{"action":"switch"}', requests: [] }
  const ctx = fakeContext({ services: { tokenMeter: { measure: () => ({ totalTokens: bench.tokens }), estimateMessage: message => Math.ceil(JSON.stringify(message.content ?? '').length / 4) } } })
  Object.assign(ctx, {
    llm: {
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'v4' }],
      // qiao-auto's window: the check line is the 100,000 cap, the hard line far above.
      resolveModelInfo: async () => ({ context: { contextWindow: 1_000_000 }, defaultMaxTokens: 8_000, reasoning: { efforts: [{ id: 'off' }] } }),
      stream(options) {
        const chain = ctx.listeners.get('llm/stream') ?? []
        const route = async function* () {
          bench.requests.push(options)
          yield { type: 'text-delta', index: 0, text: bench.answer }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
        const run = index => (index < chain.length ? chain[index](options, () => run(index + 1)) : route())
        return run(0)
      },
    },
    sessionController: {
      resolveAgent: async sessionId => ({ agent: { id: sessionId, session: { id: sessionId, seq: 2 } } }),
      selectModel: async () => {},
      page: async () => ({
        records: [
          { event: { seq: 0, time: ENDED - 600_000, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '查一下充值 500 元能用多少 token' }] } } },
          { event: { seq: 1, time: ENDED, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '四条都查完了，结论如下。' }] } } } },
        ],
        hasMore: false,
      }),
    },
    sessions: { messageProjections: [], flush: async () => {} },
    workspaceRegistry: { archiveSession: async () => {} },
  })
  const rt = createRuntime(ctx, { home })
  t.after(async () => {
    await ctx.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  // 苏木's seat in the group: its last turn ended at `ended`. A switch waits for the Session to be
  // idle and never gets there here, so it stays in flight to be seen.
  const seat = (ended = ENDED, messages = []) => {
    const events = [
      { seq: 0, type: 'user/message', time: ended - 600_000, data: {} },
      { seq: 1, type: 'turn/end', time: ended, data: { turn: 2, reason: { kind: 'completed' } } },
    ]
    const session = { id: 'g2', seq: events.length, eventAt: seq => events[seq], requestHeader: () => ({ config: { provider: 'deepseek', model: 'v4' } }), deriveMessages: () => messages, toolHistory: () => [] }
    return { id: 'g2', session, events, inbox: { nextStep: [], nextTurn: [] }, whenIdle: () => new Promise(() => {}) }
  }
  const preStep = ctx.listeners.get('agent/pre-step').find(listener => /adoptCompaction/.test(String(listener)))
  const created = agent => ctx.emit('agent/created', { agent })
  return { rt, ctx, bench, seat, preStep, created, home }
}

const morning = { role: 'user', source: { kind: 'bot', role: 'room', roomId: 'r1' }, content: [{ type: 'text', text: '@苏木 只查不改：Windows 插件页一直加载' }] }

test('11-24: once the night has passed, an idle part whose work is done moves on to a fresh part before any message', async (t) => {
  const h = start(t)
  const agent = h.seat()
  // Loaded by this process at 03:20 (the export shows session/end-seed then), idle since.
  h.created(agent)
  // The same day: not a night away yet.
  await h.rt.qiaoOvernightSweep(at('2026-11-23T23:59:00'))
  assert.equal(h.bench.requests.length, 0)
  await h.rt.qiaoOvernightSweep(at('2026-11-24T03:21:00'))
  assert.equal(h.bench.requests.length, 1, 'the steward is asked once, while nobody waits')
  const asked = h.bench.requests[0].messages[0].content[0].text
  assert.match(asked, /Nothing has happened in it for about 4 hours, since an earlier day/)
  assert.doesNotMatch(asked, /has just sent this message/)
  assert.ok([...h.rt.switchJobs()].some(job => job.botId === 'b2' && job.roomId === 'r1'), 'the part moves on now')
  // The next sweep does not ask again for the same break.
  await h.rt.qiaoOvernightSweep(at('2026-11-24T03:22:00'))
  assert.equal(h.bench.requests.length, 1)
})

test('a part whose work is under way stays as it is, and the next morning\'s message is not held up by a second check', async (t) => {
  const h = start(t)
  h.bench.answer = '{"action":"compact"}'
  const agent = h.seat()
  h.created(agent)
  await h.rt.qiaoOvernightSweep(at('2026-11-24T08:00:00'))
  assert.equal(h.bench.requests.length, 1)
  assert.equal([...h.rt.switchJobs()].length, 0)
  const next = { kind: 'continue' }
  const decision = await h.preStep({ agent, messages: [morning], step: 1, signal: new AbortController().signal }, () => next)
  assert.equal(decision, next, 'the turn goes on at once')
  assert.equal(h.bench.requests.length, 1, 'no steward call at the first step')
})

test('a part the host never had idle across the night is still checked at the first step, with the message', async (t) => {
  const h = start(t)
  const agent = h.seat(Date.now() - 30 * 60 * 60 * 1000)
  // Loaded only for the message that just came (陆离 in the group, 11-21 22:21:09).
  const decision = await h.preStep({ agent, messages: [morning], step: 1, signal: new AbortController().signal }, () => ({ kind: 'continue' }))
  assert.equal(h.bench.requests.length, 1)
  assert.match(h.bench.requests[0].messages[0].content[0].text, /has just sent this message:\n@苏木 只查不改：Windows 插件页一直加载/)
  assert.equal(decision.kind, 'reject', 'the steward said switch: the message goes on in the fresh part')
})

test('a small part, or a turn that started meanwhile, is left alone', async (t) => {
  const h = start(t)
  h.bench.tokens = 9_000
  const agent = h.seat()
  h.created(agent)
  await h.rt.qiaoOvernightSweep(at('2026-11-24T08:00:00'))
  assert.equal(h.bench.requests.length, 0, 'below an eighth of the check line nobody is asked')

  const busy = start(t)
  const other = busy.seat()
  busy.created(other)
  busy.rt.live.set('g2', { turn: 3 })
  await busy.rt.qiaoOvernightSweep(at('2026-11-24T08:00:00'))
  assert.equal(busy.bench.requests.length, 0, 'a part at work is not checked')
})

test('the decision is kept in the team file: after a restart the same night the first step does not ask again', async (t) => {
  const h = start(t)
  h.bench.answer = '{"action":"compact"}'
  h.created(h.seat())
  await h.rt.qiaoOvernightSweep(at('2026-11-24T08:00:00'))
  assert.equal(h.bench.requests.length, 1)
  await h.rt.save()
  const saved = JSON.parse(readFileSync(join(h.home, 'state.json'), 'utf8'))
  assert.equal(saved.qiaoOvernight?.g2, ENDED)
  // Qiao restarts before the morning's message; the part is loaded for that message.
  const again = start(t, saved)
  const next = { kind: 'continue' }
  const decision = await again.preStep({ agent: again.seat(), messages: [morning], step: 1, signal: new AbortController().signal }, () => next)
  assert.equal(decision, next, 'the turn goes on at once')
  assert.equal(again.bench.requests.length, 0, 'no second steward call for the same night')
})

// §19.5 item 3 (远山 export 12-11): 十一's own chat parts 2–7, 知夏's 5–8, 云舒's 2–3 and 小巧's group seat 2–5 each
// opened at 00:01 "because the previous part grew long", while the part before held only the handoff and "Noted".
const HANDOFF = { role: 'user', source: { kind: 'bot', form: 'relay', role: 'handoff', senderName: 'Qiao', handoff: true }, content: [{ type: 'text', text: '[Handoff · part 6]\n…' }] }
const CONTEXT = { role: 'user', source: { kind: 'runtime-context', form: 'snapshot' }, content: [{ type: 'text', text: '<system-reminder>…' }] }
const NOTED = { role: 'assistant', content: [{ type: 'text', text: 'Noted. I have my handoff note and carry on from here.' }] }

test('a part with nothing since its handoff does not move on overnight, idle or at the next message', async (t) => {
  const h = start(t)
  const agent = h.seat(ENDED, [HANDOFF, CONTEXT, NOTED])
  h.created(agent)
  await h.rt.qiaoOvernightSweep(at('2026-11-24T00:01:00'))
  assert.equal(h.bench.requests.length, 0, 'the steward is not asked')
  assert.equal([...h.rt.switchJobs()].length, 0, 'no fresh part')

  const late = start(t)
  const next = { kind: 'continue' }
  const decision = await late.preStep({ agent: late.seat(Date.now() - 30 * 60 * 60 * 1000, [HANDOFF, CONTEXT, NOTED]), messages: [morning], step: 1, signal: new AbortController().signal }, () => next)
  assert.equal(decision, next, 'the message starts in this part')
  assert.equal(late.bench.requests.length, 0)
})

test('a part with a message since its handoff still moves on overnight', async (t) => {
  const h = start(t)
  const asked = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '出一下本周待审核清单' }] }
  // Long enough that the fresh part makes room (canMakeRoom).
  const answered = { role: 'assistant', content: [{ type: 'text', text: `清单在这里。\n${'| 记录 | 提报人 | 分值 |\n'.repeat(3000)}` }] }
  const agent = h.seat(ENDED, [HANDOFF, CONTEXT, NOTED, asked, answered])
  h.created(agent)
  await h.rt.qiaoOvernightSweep(at('2026-11-24T03:21:00'))
  assert.equal(h.bench.requests.length, 1)
  assert.ok([...h.rt.switchJobs()].some(job => job.botId === 'b2'), 'the part moves on')
})

// 12-12: a MacBook Air had an MCP server with 263 tools, so a fresh part opened at about
// 128,000 tokens, past the 100,000 check line. At the end of each handoff's turn the check
// asked the steward, which said "switch" ("Nothing needs an answer now"): 小巧 and 阿岚 moved
// on every 30 seconds for 40 minutes (42 and 56 parts).
test('a part with nothing since its handoff does not move on at the end of a turn, however big its fixed prefix', async (t) => {
  const h = start(t)
  h.bench.tokens = 128_000
  // What the runtime puts in each part (skill catalog, profile note, time): 9 KB on the Air.
  const CATALOG = { role: 'user', source: { kind: 'skill-catalog', form: 'catalog' }, content: [{ type: 'text', text: `<system-reminder>${'- `office-docx`: Create, read, edit and validate Word documents.\n'.repeat(400)}` }] }
  const agent = h.seat(Date.now(), [HANDOFF, CONTEXT, CATALOG, NOTED])
  h.ctx.emit('agent/status', { agent, status: 'idle' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(h.bench.requests.length, 0, 'the steward is not asked')
  assert.equal([...h.rt.switchJobs()].length, 0, 'no fresh part')

  // Its size is where it starts from: the next turn only counts what grew past it.
  h.bench.tokens = 135_000
  const asked = { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '发一下周报' }] }
  const answered = { role: 'assistant', content: [{ type: 'text', text: '发好了。' }] }
  const busy = h.seat(Date.now(), [HANDOFF, CONTEXT, CATALOG, NOTED, asked, answered])
  h.ctx.emit('agent/status', { agent: busy, status: 'idle' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(h.bench.requests.length, 0, 'a turn that grew it a little is not checked')
})

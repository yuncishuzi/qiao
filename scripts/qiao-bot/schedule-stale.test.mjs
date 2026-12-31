// A scheduled task whose instructions are older than the skills it is run with (kb rule packs design
// §19.5 item 2, qiao/schedule-stale.js).
//
//   vendor/dsh/node --test scripts/qiao-bot/schedule-stale.test.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dshImport } from '../../internal/app/plugins/qiao-bot/src/dsh/load.js'
import { SKILLS_MAX, TOLD_MAX, install, promptTimeOf, skillsAfter, stamp } from '../../internal/app/plugins/qiao-bot/qiao/schedule-stale.js'

const { renderRecurringReminderBatchFraming } = await dshImport('@deepseek-ai/dsh-schedule')

const LIGHT = { rulePackDefs: { lab: { id: 'lab', version: 1, habits: [], numbers: {} } }, prefs: { rulePacks: ['lab'] } }
const at = (month, day, hours = 8, minutes = 0) => new Date(2026, month - 1, day, hours, minutes).getTime()
const iso = ms => new Date(ms).toISOString()
const TASK = 'schedule-80d5'
const PROMPT = '每天 8:30：把前一天最新的「自动化项目流程跟踪表YYYYMMDD.xls」复制一份（排除文件名里带「AI改」的）'
const batch = ids => renderRecurringReminderBatchFraming(ids.map(id => ({ record: { id, prompt: PROMPT }, occurrenceAt: '2026-12-11T00:30:00.000Z' })))
const skill = (edited, extra = {}) => ({ kind: 'skill', createdAt: at(11, 1), updatedAt: edited, content: '…', ...extra })

// 远山's 砚秋: the 8:30 copy task, made on 11-19; its skills changed later.
function host({ light = true, skills, capabilities = ['tracker-daily-copy', 'project-tracker-workbooks', 'dingtalk-approvals'], learned = [], task = {} } = {}) {
  const listeners = new Map()
  const ctx = { on(name, listener) { listeners.set(name, [...(listeners.get(name) ?? []), listener]) } }
  const tasks = { [TASK]: { id: TASK, title: '每天复制前一日进度表为当天-AI改版本', prompt: PROMPT, createdAt: iso(at(11, 19, 9)), updatedAt: iso(at(12, 10, 17)), ...task } }
  const state = {
    ...(light ? LIGHT : {}),
    bots: { b1: { id: 'b1', name: '砚秋', capabilities } },
    capabilities: {
      items: skills ?? {
        'tracker-daily-copy': skill(at(11, 30, 8, 52)),
        'project-tracker-workbooks': skill(at(11, 26, 8, 26)),
        'dingtalk-approvals': skill(at(11, 18, 9, 15)),
        'cqaiot-access': { kind: 'mcp', updatedAt: at(12, 11), qiaoEditedAt: at(12, 11) },
      },
    },
  }
  const live = new Map()
  const rt = {
    ctx, state, live,
    config: { now: () => at(12, 11, 8, 30) },
    warn() {},
    save: async () => {},
    chatOwners: new Map([['chat-b1', 'b1']]),
    groupOwners: new Map([['seat-1', { roomId: 'r1', botId: 'b1' }]]),
    botOf: id => state.bots[id],
    qiaoScheduleView: async id => tasks[id],
    qiaoLearnedSince: (_botId, since) => learned.filter(item => item.at > since),
  }
  install(rt)
  async function step(sessionId, turn, { kind = 'schedule', text = batch([TASK]) } = {}) {
    live.set(sessionId, { turn })
    let decision
    for (const listener of listeners.get('agent/pre-step') ?? []) decision = await listener({ agent: { id: sessionId }, step: 1, turn, messages: [{ role: 'user', source: { kind }, content: [{ type: 'text', text }] }] }, async () => ({ kind: 'continue', messages: [] }))
    return (decision?.messages ?? []).map(message => message.content?.[0]?.text).join('\n')
  }
  const tool = async (name, args, value) => { for (const listener of listeners.get('tools/post-execute') ?? []) await listener({ name, arguments: args }, { value }, async () => ({})) }
  return { rt, state, tasks, step, tool }
}

test('the skills changed after a time, newest first, at most five; packs opened, not MCP servers', () => {
  const library = {
    a: skill(at(11, 20)), b: skill(at(11, 22)), c: skill(at(11, 10)), d: skill(at(11, 21)), e: skill(at(11, 23)), f: skill(at(11, 24)), g: skill(at(11, 25)),
    pack: { kind: 'pack', items: ['f', 'g'] },
    mcp: { kind: 'mcp', updatedAt: at(12, 1) },
    synced: skill(at(12, 2), { qiaoEditedAt: at(11, 12) }),
  }
  assert.deepEqual(skillsAfter(['a', 'b', 'c', 'mcp', 'synced', 'gone'], library, at(11, 15)).map(item => item.name), ['b', 'a'])
  const many = skillsAfter(['a', 'b', 'c', 'd', 'e', 'pack'], library, at(11, 15))
  assert.equal(many.length, SKILLS_MAX)
  assert.deepEqual(many.map(item => item.name), ['g', 'f', 'e', 'b', 'd'])
  assert.deepEqual(skillsAfter(['a'], library, at(11, 20)), [])
})

test('when the instructions changed: noted by the host, else created; a prompt that differs from the noted one takes dsh\'s last change', () => {
  const task = { prompt: PROMPT, createdAt: iso(at(11, 19)), updatedAt: iso(at(12, 10)) }
  assert.equal(promptTimeOf(undefined, task).at, at(11, 19))
  const first = promptTimeOf(undefined, task).noted
  assert.equal(promptTimeOf(first, task).at, at(11, 19))
  assert.equal(promptTimeOf(first, { ...task, prompt: `${PROMPT}（改）` }).at, at(12, 10))
  assert.equal(promptTimeOf(undefined, { prompt: 'x' }).at, undefined)
  assert.equal(stamp(at(11, 26, 8, 26)), '11-26 08:26')
})

test('the 8:30 task: one line with when its instructions changed, the later skills and the user\'s lessons, and what to do', async () => {
  const h = host({ learned: [{ text: '复制源表取带「-AI改」的最新一份', at: at(11, 23, 10) }, { text: '旧的', at: at(11, 1) }] })
  const note = await h.step('chat-b1', 4)
  assert.equal(note, '[Qiao] The instructions of this scheduled task "每天复制前一日进度表为当天-AI改版本" (id schedule-80d5) were last changed 11-19 09:00. Skills you use changed since then: tracker-daily-copy (11-30 08:52), project-tracker-workbooks (11-26 08:26). What the user taught you since then: "复制源表取带「-AI改」的最新一份" (11-23 10:00). Where they and the task\'s instructions disagree, do as the skills and the user\'s latest words say, and rewrite the task\'s instructions to match with schedule_edit (id schedule-80d5, action "update", prompt).')
})

test('only with a later skill change: none after the Bot rewrote the prompt, none for skills older than it', async () => {
  const h = host()
  // The Bot rewrites the task's prompt (the until_done variant or dsh's own tool, alike).
  await h.tool('schedule_edit', { id: TASK, action: 'update', prompt: '新的说明' }, { id: TASK, prompt: '新的说明', status: 'active' })
  h.tasks[TASK].prompt = '新的说明'
  assert.equal(await h.step('chat-b1', 5), '')
  // An edit that failed notes nothing.
  const other = host()
  await other.tool('schedule_edit', { id: TASK, action: 'update', prompt: 'x' }, { code: 'invalid_prompt', message: 'no' })
  assert.match(await other.step('chat-b1', 5), /last changed 11-19 09:00/)
  // Every skill older than the instructions.
  const old = host({ capabilities: ['dingtalk-approvals'] })
  assert.equal(await old.step('chat-b1', 5), '')
})

test('the same line at most three times; a newer skill change brings it back', async () => {
  const h = host()
  for (let i = 0; i < TOLD_MAX; i++) assert.match(await h.step('chat-b1', 10 + i), /Skills you use changed since then/)
  assert.equal(await h.step('chat-b1', 20), '')
  h.state.capabilities.items['dingtalk-approvals'] = skill(at(12, 5))
  assert.match(await h.step('chat-b1', 21), /dingtalk-approvals \(12-05 08:00\), tracker-daily-copy/)
})

test('not for a turn the user opened, or a group seat', async () => {
  const h = host()
  assert.equal(await h.step('chat-b1', 3, { kind: 'user', text: '今天的表复制了吗' }), '')
  assert.equal(await h.step('seat-1', 3), '')
})

// The light framework's bottom lines from 远山's month (kb rule-packs design §19.3, §19.7 F7–F10).
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/bottom-line.test.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { BOTTOM_RULE, DATE_RULE, DESCRIBED_RULE, JUDGE_SYSTEM, PACK_JUDGE_SYSTEM, install, judgeRequest, judgeSystem, todayLine } from '../../internal/app/plugins/qiao-bot/qiao/outward.js'

// The user's own small-task model (dsh-qiao-local).
globalThis[Symbol.for('qiao.own-models')] = { smallNow: () => ({ provider: 'deepseek', model: 'deepseek-v4.1-flash' }) }

const DEFS = Object.fromEntries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8')).map(pack => [pack.id, pack]))
export const lightState = () => ({ rulePackDefs: DEFS, prefs: { rulePacks: ['base', 'ecom'] } })
const offState = () => ({ prefs: { rulePacks: [] } })
const leave = { kind: 'publish', tool: true, label: '提交审批', what: 'the tool dingtalk_cli', script: 'dingtalk_cli', command: 'dingtalk_cli ["oa","leave","--dates","2026-12-08,2026-12-22"]', dir: null, refs: ['oa', 'leave'], objects: ['x1'], key: 'tool|dingtalk_cli|x1' }

export function bench(state, words, model, extra = {}) {
  const calls = []
  const asked = []
  const rt = {
    state,
    ctx: { on: () => {}, logger: { info: () => {} } },
    config: { outwardJudgeMs: 200, now: () => Date.parse('2026-12-11T10:00:00+08:00') },
    isBotSession: () => true,
    qiaoAskKey: () => 'chat#2',
    qiaoTaskSaid: () => words,
    chatOwners: new Map([['bot-a', 'a']]),
    groupOwners: new Map(),
    selfOf: () => 'a',
    botOf: () => ({ id: 'a', name: '小巧' }),
    catalog: async () => [{ id: 'deepseek-v4.1-flash', provider: 'deepseek' }],
    oneShot: async (route, system, text) => { calls.push({ system, text }); return model(system, text) },
    askUserApproval: request => new Promise((resolve) => { asked.push({ request, resolve }) }),
    qiaoStandingRules: async () => [],
    qiaoHostLine: async () => {},
    save: async () => {},
    warn: () => {},
    ...extra,
  }
  install(rt)
  return { rt, calls, asked }
}
export const exec = (info, callId = `c${Math.random()}`, sid = 'bot-a') => ({ name: 'bash', callId, arguments: { command: info.command }, agent: { id: sid, session: { id: sid } } })
export const waitFor = async (check) => { for (let i = 0; i < 200 && !check(); i += 1) await new Promise(resolve => setTimeout(resolve, 2)) }

test('F10: todayLine names the date, the weekday and the time zone', () => {
  const line = todayLine(Date.parse('2026-12-11T10:00:00'))
  assert.match(line, /^Today: 2026-12-11 \(Friday\), time zone .*\(UTC[+-]\d\d:\d\d\)$/)
  assert.equal(judgeRequest(leave, [{ text: '8 号和 22 号请假' }], { today: line }).split('\n')[0], line)
  assert.ok(!judgeRequest(leave, [{ text: 'x' }]).startsWith('Today'), 'no date given: as before')
  assert.equal(judgeSystem(true, false), `${PACK_JUDGE_SYSTEM}\n${DESCRIBED_RULE}`)
  assert.equal(judgeSystem(false, false), `${JUDGE_SYSTEM}\n${DESCRIBED_RULE}`)
  assert.ok(judgeSystem(true, true).endsWith(DATE_RULE))
  assert.match(DATE_RULE, /future/)
  assert.match(DATE_RULE, /month/)
  assert.match(DATE_RULE, /unsure/)
})

test('F10: with the light framework on the judge reads today\'s date and the date rule', async () => {
  const reply = () => JSON.stringify({ verdict: 'unsure', standing: 'none', wider: false, reason: 'stub' })
  const on = bench(lightState(), [{ text: '8 号和 22 号请假' }], reply)
  const pending = on.rt.qiaoOutwardGate(exec(leave), leave)
  await waitFor(() => on.asked.length > 0)
  assert.equal(on.calls.length, 1)
  assert.equal(on.calls[0].system, judgeSystem(true, true))
  assert.match(on.calls[0].text.split('\n')[0], new RegExp(`^${todayLine(Date.parse('2026-12-11T10:00:00+08:00')).replace(/[()+]/g, '\\$&')}$`))
  assert.equal(on.asked.length, 1, 'unsure: the host\'s card')
  on.asked[0].resolve('cancelled')
  await pending

})

// ── F8: closing the user's open documents counts as a delete ─────────────────────────────────────
import { closesDocs } from '../../internal/app/plugins/qiao-bot/qiao/outward.js'

test('F8: the words of a Bot\'s plain command that close Office / WPS documents or end their process', () => {
  const caught = [
    'Stop-Process -Name et -Force',
    'Get-Process wps | Stop-Process',
    'Stop-Process -Name node, et -Force',
    // Review 2026-12-11, second round: both a verb that ends a process and an Office name, wherever they are.
    'Get-Process et -ErrorAction SilentlyContinue | Stop-Process -Force',
    'Get-Process -Name wps,et | Stop-Process',
    'Stop-Process -ProcessName et',
    'spps -n et',
    'kill -9 $(pgrep wps)',
    "Get-Process | Where-Object {$_.Name -eq 'wps'} | Stop-Process",
    '(Get-Process wps).Kill()',
    'Get-Process *wps* | Stop-Process',
    'taskkill /f /im "wpspdf.exe"',
    'taskkill /IM et.exe /F',
    'taskkill /f /im EXCEL.EXE',
    'pkill -f wpsoffice',
    'killall "Microsoft Excel"',
    '$xl = [Runtime.InteropServices.Marshal]::GetActiveObject("KET.Application"); $xl.Workbooks.Item(1).Close($false)',
    '$excel = New-Object -ComObject Excel.Application; $wb = $excel.Workbooks.Open("D:\\清单.xlsx"); $wb.Close(); $excel.Quit()',
    'python -c "import win32com.client as w; x=w.GetActiveObject(\'Excel.Application\'); x.ActiveWorkbook.Close(SaveChanges=False)"',
    'python -c "import xlwings as xw; xw.apps.active.quit()"',
    'osascript -e \'tell application "Microsoft Excel" to close every workbook saving no\'',
    'osascript -e \'tell application "wpsoffice" to quit\'',
  ]
  for (const command of caught) assert.notEqual(closesDocs(command), undefined, command)
  const passed = [
    'python make_list.py',
    'python -c "f=open(\'a.txt\'); f.close()"',
    '$w = [IO.StreamWriter]::new("a.txt"); $w.Close()',
    'kill 1234',
    'Stop-Process -Name node',
    'taskkill /IM chrome.exe',
    '$excel = New-Object -ComObject Excel.Application; $wb = $excel.Workbooks.Open("D:\\a.xlsx"); $wb.Close($true)',
    'ls D:\\et',
    'echo excel',
    // Review 2026-12-11: read-only commands with a close() of their own, and a process name only as a path's piece.
    'python -c "f = open(\'清单.csv\'); print(f.read()); f.close()"',
    'python -c "import openpyxl; workbook = openpyxl.load_workbook(\'清单.xlsx\', read_only=True); print(workbook.sheetnames); workbook.close()"',
    'python -c "import sqlite3; db = sqlite3.connect(\'a.db\'); print(db.execute(\'select 1\').fetchall()); db.close()"',
    'node -e "const { chromium } = require(\'playwright\'); (async () => { const b = await chromium.launch(); await b.close() })()"',
    'taskkill /im node.exe & dir C:\\Users\\x\\et',
    'taskkill /im node.exe & dir C:\\x\\et',
    'dir D:\\wps\\et',
    'ls ~/Documents/et.txt',
    'kill 1234; ls ~/Documents/et.txt',
    'Get-ChildItem D:\\Documents\\Workbooks | Select-Object Name; $f.Close()',
  ]
  for (const command of passed) assert.equal(closesDocs(command), undefined, command)
})

test('review 12-16: a pack action that deletes is judged like any delete (BOTTOM_RULE, no DESCRIBED_RULE)', async () => {
  const reply = () => JSON.stringify({ verdict: 'unsure', standing: 'none', wider: false, reason: 'stub' })
  const down = { ...leave, label: '发布或删除作品', what: 'the release script delete-post.sh', script: 'delete-post.sh', command: 'bash tools/delete-post.sh 小红书 n_8812', refs: ['小红书', 'n_8812'], objects: ['n_8812'], key: 'x|delete-post|n_8812' }
  const h = bench(lightState(), [{ text: '把作品表里标了过期的作品都删掉' }], reply)
  const pending = h.rt.qiaoOutwardGate(exec(down), down)
  await waitFor(() => h.asked.length > 0)
  assert.equal(h.calls[0].system, `${PACK_JUDGE_SYSTEM}\n${BOTTOM_RULE}\n${DATE_RULE}`)
  h.asked[0].resolve('cancelled')
  await pending
})

function hookBench(state) {
  const hooks = []
  const h = bench(state, [{ text: '把清单重新生成一下' }], () => JSON.stringify({ verdict: 'asked', standing: 'none', wider: false, reason: 'stub' }))
  // Install again with a ctx that keeps the hooks.
  const rt = { ...h.rt, ctx: { on: (name, fn) => hooks.push({ name, fn }), logger: { info: () => {} } } }
  install(rt)
  const run = (command, callId = `c${Math.random()}`) => {
    const call = { name: 'pwsh', callId, arguments: { command }, agent: { id: 'bot-a', session: { id: 'bot-a' } } }
    let ran = false
    const done = (async () => {
      let result
      for (const { name, fn } of hooks.filter(hook => hook.name === 'tools/pre-execute')) {
        result = await fn(call, async () => { ran = true; return 'next' })
        if (result !== 'next') return result
        ran = false
      }
      ran = true
      return 'ran'
    })()
    return { done, ran: () => ran }
  }
  return { ...h, rt, run }
}

test('F8: with the light framework on, closing documents waits on the host\'s delete card even when the user asked for the work', async () => {
  const h = hookBench(lightState())
  const kill = h.run('Stop-Process -Name et -Force; python make_list.py')
  await waitFor(() => h.asked.length > 0)
  assert.equal(h.asked.length, 1, 'a card, not the user\'s words')
  assert.equal(h.asked[0].request.qiaoOutward.kind, 'close')
  assert.match(h.asked[0].request.displayReason.zh, /结束 WPS \/ Office 的进程.*没保存的改动会丢/)
  h.asked[0].resolve('rejected')
  const refused = await kill.done
  assert.equal(refused.kind, 'deny')
  assert.match(refused.reason, /save to a new file/)
  // 先不 holds for the same command in this request: no second card.
  const again = await h.run('Stop-Process -Name et -Force; python make_list.py').done
  assert.equal(again.kind, 'deny')
  assert.equal(h.asked.length, 1)
  // 执行 lets it run.
  const quit = h.run('$xl = [Runtime.InteropServices.Marshal]::GetActiveObject("KET.Application"); $xl.Workbooks.Item(1).Close($false)')
  await waitFor(() => h.asked.length > 1)
  h.asked[1].resolve('allowed-once')
  assert.equal(await quit.done, 'ran')
  // Plain commands are untouched.
  assert.equal(await h.run('python make_list.py').done, 'ran')
  assert.equal(h.asked.length, 2)
})

// ── F7 (a): picked-up work does not run an outward action again unchecked ───────────────────────
import { RAN_DAYS, ranOf, resumeAgainText } from '../../internal/app/plugins/qiao-bot/qiao/outward.js'

const deduct = { kind: 'publish', tool: true, label: '提交审批', what: 'the tool mcp__acme__score_submit', script: 'mcp__acme__score_submit', command: 'mcp__acme__score_submit {"who":"张三","points":-2}', dir: null, refs: ['张三', '-2'], objects: ['h1'], key: 'tool|mcp__acme__score_submit|h1' }
const T0 = Date.parse('2026-12-11T10:00:00+08:00')

function liveBench(state, clock) {
  const hooks = []
  const live = new Map()
  const asked = []
  const rt = {
    state,
    live,
    ctx: { on: (name, fn) => hooks.push({ name, fn }), logger: { info: () => {} } },
    config: { outwardJudgeMs: 200, now: () => clock.now },
    isBotSession: () => true,
    qiaoAskKey: () => 'chat#2',
    qiaoTaskSaid: () => [{ text: '给张三扣 2 分' }],
    chatOwners: new Map([['bot-a', 'a']]),
    groupOwners: new Map(),
    selfOf: () => 'a',
    botOf: () => ({ id: 'a', name: '十一' }),
    catalog: async () => [{ id: 'deepseek-v4.1-flash', provider: 'deepseek' }],
    oneShot: async () => JSON.stringify({ verdict: 'asked', standing: 'none', wider: false, reason: 'stub' }),
    askUserApproval: request => new Promise((resolve) => { asked.push({ request, resolve }) }),
    qiaoStandingRules: async () => [],
    qiaoHostLine: async () => {},
    save: async () => {},
    warn: () => {},
  }
  install(rt)
  const post = hooks.find(hook => hook.name === 'tools/post-execute').fn
  const call = (callId) => ({ name: 'mcp__acme__score_submit', callId, arguments: {}, agent: { id: 'bot-a', session: { id: 'bot-a' } } })
  const finish = (callId, result) => post(call(callId), result, async () => result)
  return { rt, live, asked, call, finish }
}

test('F7: runs are kept over a restart, for 7 days, with what came of them', async () => {
  const clock = { now: T0 }
  const state = lightState()
  const h = liveBench(state, clock)
  h.live.set('bot-a', { turn: 1, since: T0 - 1000, info: { role: 'request' } })
  assert.deepEqual(await h.rt.qiaoOutwardGate(h.call('c1'), deduct), { kind: 'allow' }, 'the first submit: the user asked')
  assert.equal(state.qiaoOutwardRan.length, 1)
  assert.equal(state.qiaoOutwardRan[0].result, undefined, 'cut off before it returned: no result seen')
  await h.finish('c1', { content: [{ type: 'text', text: '已提交，单号 77' }] })
  assert.equal(state.qiaoOutwardRan[0].result, 'ok')
  assert.equal(state.qiaoOutwardRan[0].out, '已提交，单号 77')
  assert.deepEqual(ranOf(state.qiaoOutwardRan, T0 + (RAN_DAYS + 1) * 24 * 3600_000), [])
  assert.match(resumeAgainText(deduct, '十一', { at: T0, result: 'ok' }).zh, /被打断后接着做.*已经运行过一次，当时有结果返回/)
  assert.match(resumeAgainText(deduct, '十一', { at: T0 }).zh, /宿主没看到它的结果，可能已经提交/)
})

test('F7: a turn picked up after a restart: a run whose result was seen is checked first, then asks; one never seen asks at once', async () => {
  const clock = { now: T0 }
  const state = lightState()
  // Before the restart: submitted, and the result came back.
  const before = liveBench(state, clock)
  before.live.set('bot-a', { turn: 1, since: T0 - 1000, info: { role: 'request' } })
  await before.rt.qiaoOutwardGate(before.call('c1'), deduct)
  await before.finish('c1', { content: [{ type: 'text', text: 'ok' }] })
  // After the restart (a new process: only the state is left), the picked-up turn.
  clock.now = T0 + 60_000
  const after = liveBench(state, clock)
  after.live.set('bot-a', { turn: 7, since: T0 + 30_000, info: { role: 'resume', resumed: true } })
  const first = await after.rt.qiaoOutwardGate(after.call('c2'), deduct)
  assert.equal(first.kind, 'deny')
  assert.equal(first.code, 'qiao-guard/outward-repeat')
  assert.match(first.reason, /Check first what came of it/)
  assert.equal(after.asked.length, 0)
  const second = after.rt.qiaoOutwardGate(after.call('c3'), deduct)
  await waitFor(() => after.asked.length > 0)
  assert.equal(after.asked.length, 1, 'tried again: the host\'s card, whatever the user typed')
  assert.match(after.asked[0].request.displayReason.zh, /已经运行过一次/)
  after.asked[0].resolve('rejected')
  assert.equal((await second).kind, 'deny')
  assert.equal((await after.rt.qiaoOutwardGate(after.call('c4'), deduct)).kind, 'deny', '先不 holds in that turn')
  assert.equal(after.asked.length, 1)

  // A restart in the middle of the call: no result seen → the card at once.
  const state2 = lightState()
  const cut = liveBench(state2, clock)
  cut.live.set('bot-a', { turn: 1, since: T0 - 1000, info: { role: 'request' } })
  await cut.rt.qiaoOutwardGate(cut.call('c1'), deduct)
  clock.now = T0 + 120_000
  const picked = liveBench(state2, clock)
  picked.live.set('bot-a', { turn: 2, since: T0 + 100_000, info: { role: 'resume', resumed: true } })
  const run = picked.rt.qiaoOutwardGate(picked.call('c9'), deduct)
  await waitFor(() => picked.asked.length > 0)
  assert.equal(picked.asked.length, 1)
  assert.match(picked.asked[0].request.displayReason.zh, /宿主没看到它的结果/)
  picked.asked[0].resolve('allowed-once')
  assert.deepEqual(await run, { kind: 'allow' }, '执行 on the card runs it')
})

test('F7: a turn not picked up, another action: as before', async () => {
  const clock = { now: T0 }
  const state = lightState()
  const h = liveBench(state, clock)
  h.live.set('bot-a', { turn: 1, since: T0 - 1000, info: { role: 'request' } })
  await h.rt.qiaoOutwardGate(h.call('c1'), deduct)
  clock.now = T0 + 60_000
  const fresh = liveBench(state, clock)
  fresh.live.set('bot-a', { turn: 3, since: T0 + 30_000, info: { role: 'request' } })
  assert.deepEqual(await fresh.rt.qiaoOutwardGate(fresh.call('c2'), deduct), { kind: 'allow' }, 'a new request of the user\'s: the judge reads it as before')
  const resumed = liveBench(state, clock)
  resumed.live.set('bot-a', { turn: 4, since: T0 + 50_000, info: { resumed: true } })
  const other = { ...deduct, objects: ['h2'], key: 'tool|mcp__acme__score_submit|h2' }
  assert.deepEqual(await resumed.rt.qiaoOutwardGate(resumed.call('c3'), other), { kind: 'allow' }, 'another object: not a repeat')
  const push = { kind: 'push', what: 'git push', command: 'git push origin main', dir: '/r', repo: '/r', repoName: 'r', remote: 'origin', refs: ['main'], key: 'push|/r|origin|main' }
})

// ── F7 (b): a member's work cut off more than a day ago is not picked up by itself ──────────────
import { STALE_MS, install as installStale } from '../../internal/app/plugins/qiao-bot/qiao/resume-stale.js'

function staleBench(state, { main = false, asker = true } = {}) {
  const told = { answers: [], lines: [], posts: [], rows: [], cut: [] }
  const rt = {
    state,
    config: { now: () => T0 },
    isMain: id => main && id === 'm',
    roomOf: id => (id === 'r1' ? { id: 'r1', name: '自动化', members: ['m', 's'] } : undefined),
    postToRoom: async (room, bot, text) => { told.posts.push({ room: room.id, bot: bot.id, text }) },
    qiaoSeatCut: sid => told.cut.push(sid),
    workOf: trigger => trigger?.work ?? trigger?.exchangeId,
    workAsker: work => (asker ? { senderSessionId: 'lead', exchangeId: work } : undefined),
    botOf: id => (id === 'lead' ? { id: 'lead', name: '小巧' } : undefined),
    ownsWork: () => true,
    selfOf: () => 's',
    qiaoRowFailing: (work, why) => told.rows.push([work, why]),
    qiaoAnswerOnce: () => true,
    closeWork: () => undefined,
    roomOfSession: () => undefined,
    chatOf: () => 'lead-chat',
    deliver: async (args) => { told.answers.push(args) },
    qiaoHostLine: async (sid, data) => { told.lines.push({ sid, ...data }) },
    warn: () => {},
  }
  installStale(rt)
  return { rt, told }
}
const shiyue = { id: 's', name: '十一' }

test('F7: a member\'s cut-off work older than a day goes back to whoever handed it out; younger, a Main Bot\'s or light off: picked up', async () => {
  const old = { botId: 's', since: T0 - STALE_MS - 3 * 24 * 3600_000, trigger: { role: 'request', exchangeId: 'w1', senderSessionId: 'lead' } }
  const h = staleBench(lightState())
  assert.equal(await h.rt.qiaoResumeStale('s-chat', old, shiyue), true)
  assert.equal(h.told.answers.length, 1)
  assert.equal(h.told.answers[0].toId, 'lead')
  assert.match(h.told.answers[0].text, /十一 was cut off 4 days ago .* not picked up again by itself/)
  assert.deepEqual(h.told.rows, [['w1', 'restart']])

  const user = staleBench(lightState(), { asker: false })
  assert.equal(await user.rt.qiaoResumeStale('s-chat', { botId: 's', since: old.since }, shiyue), true)
  assert.match(user.told.lines[0].text, /十一4 天前做的活被打断了.*没有自动接着做/)

  const group = staleBench(lightState())
  assert.equal(await group.rt.qiaoResumeStale('s-seat', { botId: 's', roomId: 'r1', since: old.since }, shiyue), true)
  assert.deepEqual(group.told.cut, ['s-seat'])
  assert.equal(group.told.posts[0].room, 'r1')

  assert.equal(await staleBench(lightState()).rt.qiaoResumeStale('s-chat', { ...old, since: T0 - 3600_000 }, shiyue), false, 'an hour old: picked up')
  assert.equal(await staleBench(lightState(), { main: true }).rt.qiaoResumeStale('m-chat', old, { id: 'm', name: '小巧' }), false, 'the Main Bot decides: picked up')
})

test('F7 review: what the cut-off turn ran counts, from when that turn began; an earlier request\'s run does not', async () => {
  const clock = { now: T0 }
  const state = lightState()
  // An earlier request, a day before: submitted once (the user asked then).
  const earlier = liveBench(state, clock)
  earlier.live.set('bot-a', { turn: 1, since: T0 - 1000, info: { role: 'request' } })
  await earlier.rt.qiaoOutwardGate(earlier.call('c1'), deduct)
  await earlier.finish('c1', { content: [{ type: 'text', text: 'ok' }] })
  // The turn the restart cut off began after it and ran nothing outward; picked up now.
  clock.now = T0 + 3600_000
  const after = liveBench(state, clock)
  after.rt.qiaoResumedFrom('a', T0 + 600_000)
  after.live.set('bot-a', { turn: 9, since: T0 + 3000_000, info: { resumed: true } })
  assert.deepEqual(await after.rt.qiaoOutwardGate(after.call('c2'), deduct), { kind: 'allow' }, 'not a repeat of the cut-off turn')
  // Cut off again later and picked up: the run of turn 9 is that turn's, so it is checked.
  clock.now = T0 + 7200_000
  const again = liveBench(state, clock)
  again.rt.qiaoResumedFrom('a', T0 + 3000_000)
  again.live.set('bot-a', { turn: 10, since: T0 + 7000_000, info: { resumed: true } })
  const run = again.rt.qiaoOutwardGate(again.call('c3'), deduct)
  await waitFor(() => again.asked.length > 0)
  assert.equal(again.asked.length, 1, 'no result seen for that run: the card')
  again.asked[0].resolve('cancelled')
  await run
})

import { resumeWordsText, unansweredInChat, unansweredInRoom } from '../../internal/app/plugins/qiao-bot/qiao/resume-stale.js'

const ev = {
  user: text => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } }),
  bot: text => ({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } }),
  start: turn => ({ type: 'turn/start', data: { turn } }),
  end: kind => ({ type: 'turn/end', data: { reason: { kind } } }),
}

test('§20.1-5: the user\'s last words nobody answered, in a chat and in a group', () => {
  assert.equal(unansweredInChat([ev.start(1), ev.user('出差审批走到哪了？'), ev.bot('我查一下'), ev.end('interrupted')]), '出差审批走到哪了？')
  assert.equal(unansweredInChat([ev.start(1), ev.user('出差审批走到哪了？'), ev.bot('在王总那'), ev.end('completed')]), undefined)
  assert.equal(unansweredInChat([ev.start(1), ev.user('a'), ev.bot('b'), ev.end('completed'), ev.start(2), ev.user('NAS 整理完了吗'), ev.end('interrupted')]), 'NAS 整理完了吗')
  assert.equal(unansweredInChat([]), undefined)
  const bot = { id: 'j', name: '景行' }
  assert.equal(unansweredInRoom([{ who: 'User', text: '@景行 报价表好了吗' }, { who: '小巧', botId: 'm', text: '在做' }], bot), '@景行 报价表好了吗')
  assert.equal(unansweredInRoom([{ who: 'User', text: '@景行 报价表好了吗' }, { who: '景行', botId: 'j', text: '好了' }], bot), undefined)
  assert.equal(unansweredInRoom([{ who: 'User', text: '@小巧 报价表好了吗' }], bot), undefined, 'called another Bot')
  assert.equal(unansweredInRoom([{ who: 'User', text: '报价表好了吗' }], { id: 'm', name: '小巧' }, true), '报价表好了吗', 'the Main Bot answers what calls nobody')
  assert.equal(unansweredInRoom([{ who: 'User', text: '@景行 报价表好了吗' }], { id: 'm', name: '小巧' }, true, [bot]), undefined, 'a line to another member is not the Main Bot\'s')
  assert.equal(unansweredInChat([ev.start(1), ev.user('@景行 你看下报价表'), ev.end('interrupted')], { id: 'm', name: '小巧' }, [bot]), undefined, 'in a chat, a line calling another Bot')
  assert.equal(unansweredInChat([ev.start(1), ev.user('报价表好了吗'), ev.end('interrupted')], { id: 'm', name: '小巧' }, [bot]), '报价表好了吗')
  assert.match(resumeWordsText('x'), /^The user's last message, which nobody has answered yet: "x"\. Answer it in this turn\.$/)
})

test('§20.1-5: a pick-up opens with those words with the light framework on; off, or another Bot\'s work, nothing', async () => {
  const log = [ev.start(1), ev.user('出差审批走到哪了？'), ev.end('interrupted')]
  const make = (state, extra = {}) => { const h = staleBench(state); h.rt.qiaoLogOf = async () => log; h.rt.chatOwners = new Map([['s-chat', 's']]); Object.assign(h.rt, extra); return h }
  const record = { botId: 's', since: T0 - 3600_000 }
  assert.match(await make(lightState()).rt.qiaoResumeUserWords('s-chat', record, shiyue), /出差审批走到哪了？/)
  assert.equal(await make(lightState()).rt.qiaoResumeUserWords('other-chat', record, shiyue), undefined, 'not its own chat')
})

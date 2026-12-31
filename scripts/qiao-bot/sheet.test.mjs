// The local sheet tools (qiao/sheet.js; kb rule-packs design §20): argument checks, who may write where, the card,
// a colleague's work, the timeout, and when the tools are offered. A fake runner stands in for PowerShell.
//   cd /Volumes/Work/qiao && vendor/dsh/node --test scripts/qiao-bot/sheet.test.mjs
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir as osTmpdir } from 'node:os'
// macOS keeps temp dirs under /var, a system folder grants never cover: test folders go under /tmp there.
const tmpdir = () => (process.platform === 'darwin' ? '/tmp' : osTmpdir())
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { SHEET_SCRIPT, SHEET_TOOLS, cardOf, cellValue, checkArgs, endable, failureText, install, pidsOf, processRows, resultText, runSheet, sheetProcesses, sheetToolsOn, startedOver, writeRoute } from '../../internal/app/plugins/qiao-bot/qiao/sheet.js'
import { classifyMemberCall } from '../../internal/app/plugins/qiao-bot/qiao/member-approvals.js'

const DEFS = Object.fromEntries(JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'rule-packs.json'), 'utf8')).map(pack => [pack.id, pack]))
const T0 = Date.parse('2026-12-11T10:00:00+08:00')

// What the script answers for a row of 泵站A (row 3), as a dry run or a write.
const plan = input => ({
  ok: true, op: input.op, path: input.path, sheet: '跟踪', sheets: ['跟踪'], where: 'background', header_row: 2, headers: ['序号', '项目名称', '状态'],
  row: 3, match: 'exact', key: { column: '项目名称', value: '泵站A' },
  before: { row: 3, values: { 序号: '1', 项目名称: '泵站A', 状态: '进行中' }, fill: 'C6E0B4' },
  changes: Object.entries(input.set ?? input.values ?? {}).map(([column, after]) => ({ column, before: input.op === 'write' ? '进行中' : '', after: String(after).replace(/^'/, '') })),
  ...(input.fill ? { fill_to: input.fill } : {}),
  ...(input.dry ? { dry: true } : { saved: true, after: { row: 3, values: { 序号: '1', 项目名称: '泵站A', 状态: '完成' }, fill: input.fill ?? 'C6E0B4' }, readback: { 状态: '完成' } }),
  ...(input.op === 'add_row' ? { after_row: 3, row: 4, anchor: { row: 3, values: { 项目名称: '泵站A' }, fill: 'C6E0B4' } } : {}),
  own_instance: true, left_running: [],
})

function bench({ platform = 'win32', light = true, team, workDir, grants = [], initiator = () => undefined, origin = () => undefined, answer = 'allowed-once', reply = plan } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'qiao-sheet-'))
  const teamDir = team ?? join(home, 'team')
  const data = join(home, 'data')
  const outside = join(home, 'plc')
  for (const dir of [teamDir, data, outside]) mkdirSync(dir, { recursive: true })
  const tools = new Map()
  const guards = []
  const runs = []
  const cards = []
  const rt = {
    home: data,
    state: { workspaceId: 'w', rulePackDefs: DEFS, prefs: { rulePacks: light ? ['base', 'mfg'] : [] }, bots: { m: { id: 'm', name: '小巧' }, tb: { id: 'tb', name: '表格', ...(workDir ? { workDir } : {}) } }, rooms: {} },
    config: { now: () => T0, platform, sheetRun: async (input) => { runs.push(input); return typeof reply === 'function' ? reply(input) : reply }, sheetCardMs: 1e9 },
    ctx: {
      tools: { register: (tool, options) => { tools.set(tool.name, { tool, options }); return () => {} }, guard: (guard) => { guards.push(guard) } },
      get: () => undefined,
    },
    load: async () => {},
    isBotSession: sid => sid === 'tb-chat' || sid === 'g-tb',
    chatOwners: new Map([['tb-chat', 'tb']]),
    groupOwners: new Map([['g-tb', { botId: 'tb', roomId: 'r1' }]]),
    botOf: id => rt.state.bots[id],
    sessionFolder: () => workDir ?? teamDir,
    workDirOf: ({ botId }) => rt.state.bots[botId]?.workDir,
    teamFolder: () => teamDir,
    real: async path => path,
    realBeyond: async path => path,
    inData: async path => path === data || path.startsWith(`${data}/`),
    qiaoGrants: async () => grants,
    qiaoGrantableDir: () => true,
    qiaoMemberInitiator: sid => initiator(sid),
    qiaoOriginOf: sid => origin(sid),
    askUserApproval: async (request) => { cards.push(request); return typeof answer === 'function' ? answer(request) : answer },
    warn: () => {},
  }
  install(rt)
  const call = (name, args, sid = 'tb-chat') => tools.get(name).tool.execute(args, { name, callId: 'c1', arguments: args, agent: { id: sid, session: { id: sid } } })
  return { rt, tools, guards, runs, cards, call, teamDir, data, outside, done: () => rmSync(home, { recursive: true, force: true }) }
}

test('arguments: path, find, set, fill, values are checked before anything runs', () => {
  assert.match(checkArgs('sheet_read', {}).error, /path is required/)
  assert.match(checkArgs('sheet_read', { path: 'D:\\PLC\\a.docx' }).error, /\.xls/)
  assert.deepEqual(checkArgs('sheet_read', { path: ' "D:\\PLC\\跟踪表.xls" ' }).args, { path: 'D:\\PLC\\跟踪表.xls' })
  assert.match(checkArgs('sheet_write', { path: 'a.xls', set: { 状态: '完成' } }).error, /find is required/)
  assert.match(checkArgs('sheet_write', { path: 'a.xls', find: { column: '项目名称' }, set: { 状态: 1 } }).error, /both column/)
  assert.match(checkArgs('sheet_write', { path: 'a.xls', find: { column: '项目名称', value: '泵站A' } }).error, /set must name/)
  assert.match(checkArgs('sheet_write', { path: 'a.xls', find: { column: '项目名称', value: '泵站A' }, set: { 状态: { x: 1 } } }).error, /must be text/)
  assert.match(checkArgs('sheet_write', { path: 'a.xls', find: { column: 'a', value: 'b' }, set: { 状态: 'x' }, fill: 'green' }).error, /RRGGBB/)
  assert.deepEqual(checkArgs('sheet_write', { path: 'a.xls', find: { column: ' 项目名称 ', value: 7 }, fill: '#c6e0b4' }).args, { path: 'a.xls', find: { column: '项目名称', value: 7 }, fill: 'C6E0B4', set: {} }, 'only the fill')
  assert.equal(checkArgs('sheet_write', { path: 'a.xls', find: { column: 'a', value: 'b' }, fill: 'None' }).args.fill, 'none')
  assert.match(checkArgs('sheet_add_row', { path: 'a.xls' }).error, /values must name/)
  assert.deepEqual(checkArgs('sheet_add_row', { path: 'a.xls', values: { 项目名称: '泵站D', 序号: 5, 备注: null } }).args.values, { 项目名称: "'泵站D", 序号: 5, 备注: null }, 'text marked as text')
  assert.match(checkArgs('sheet_read', { path: 'a.xls', rows: 500 }).error, /rows/)
  assert.match(checkArgs('sheet_read', { path: 'a.xls', header_row: 0 }).error, /header_row/)
  assert.match(checkArgs('sheet_write', { path: 'a.xls', find: { column: 'a', value: 'b' }, set: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`c${i}`, i])) }).error, /more than 30/)
})

test('offered on Windows only, to Bot Sessions', async () => {
  assert.equal(sheetToolsOn({ platform: 'win32', light: true, bot: true }), true)
  assert.equal(sheetToolsOn({ platform: 'darwin', light: true, bot: true }), false)
  assert.equal(sheetToolsOn({ platform: 'win32', light: false, bot: true }), false)
  assert.equal(sheetToolsOn({ platform: 'win32', light: true, bot: false }), false)
  const mac = bench({ platform: 'darwin' })
  assert.equal(mac.tools.size, 0, 'not registered at all off Windows')
  assert.equal(mac.guards.length, 0)
  mac.done()
  const win = bench()
  assert.deepEqual([...win.tools.keys()], SHEET_TOOLS)
  const when = win.tools.get('sheet_write').options.when
  assert.equal(when({ agent: { id: 'tb-chat', session: { id: 'tb-chat' } } }), true)
  assert.equal(when({ agent: { id: 'agent-mode', session: { id: 'agent-mode' } } }), false, 'not in Agent mode')
  win.done()
})

test('reading: any file but Qiao\'s own data; the script gets the path as JSON only', async () => {
  const h = bench({ reply: input => ({ ...plan(input), rows: [{ row: 3, values: { 项目名称: '泵站A', 状态: '进行中' }, fill: 'C6E0B4' }], total: 1, match: 'exact', last_row: 6 }) })
  const text = await h.call('sheet_read', { path: join(h.outside, '跟踪.xls'), find: { column: '项目名称', value: '泵站A' } })
  assert.equal(h.runs[0].op, 'read')
  assert.equal(h.runs[0].path, join(h.outside, '跟踪.xls'))
  assert.deepEqual(h.runs[0].find, { column: '项目名称', value: '泵站A' })
  assert.match(text, /row 3 \[fill C6E0B4\]: 项目名称=泵站A; 状态=进行中/)
  await assert.rejects(h.call('sheet_read', { path: join(h.data, 'x.xlsx') }), /Qiao's own data/)
  assert.equal(h.runs.length, 1)
  await h.call('sheet_read', { path: 'sub/表.xls' })
  assert.equal(h.runs[1].path, join(h.teamDir, 'sub', '表.xls'), 'a relative path from the Session\'s folder')
  h.done()
})

test('writing in the Bot\'s folders or a granted folder goes ahead; elsewhere a card first, written as shown', async () => {
  const h = bench()
  const inside = join(h.teamDir, '跟踪.xls')
  const text = await h.call('sheet_write', { path: inside, find: { column: '项目名称', value: '泵站A' }, set: { 状态: '完成' } })
  assert.equal(h.cards.length, 0, 'the team folder: no card')
  assert.equal(h.runs.length, 1)
  assert.equal(h.runs[0].dry, undefined)
  assert.match(text.split('\n')[0], /^Qiao saw sheet_write: .*row 3 \(项目名称 = 泵站A\): 状态 "进行中" → "完成"; saved; read back matches/)

  const outside = join(h.outside, '跟踪.xls')
  await h.call('sheet_write', { path: outside, find: { column: '项目名称', value: '泵站A' }, set: { 状态: '完成' }, fill: 'none' })
  assert.equal(h.cards.length, 1)
  const card = h.cards[0]
  assert.equal(card.qiaoOutward.kind, 'sheet')
  assert.match(card.qiaoOutward.command, /第 3 行（项目名称 = 泵站A）/)
  assert.match(card.qiaoOutward.command, /状态：进行中 → 完成/)
  assert.match(card.qiaoOutward.command, /底色：C6E0B4 → 无底色/)
  assert.match(card.displayReason.zh, /^表格 要改表格 跟踪\.xls 第 3 行/)
  assert.equal(card.qiaoMember, undefined)
  assert.equal(h.runs[1].dry, true, 'the dry run, for the card')
  assert.deepEqual(h.runs[2].expect, { row: 3, before: { 状态: '进行中' } }, 'written only as the card showed it')
  h.done()

  const granted = bench({ grants: [{ kind: 'folder', dir: 'PLACEHOLDER', bots: ['tb'], until: T0 + 1000 }] })
  granted.rt.qiaoGrants = async () => [{ kind: 'folder', dir: granted.outside, bots: ['tb'], until: T0 + 1000 }]
  await granted.call('sheet_write', { path: join(granted.outside, '跟踪.xls'), find: { column: '项目名称', value: '泵站A' }, set: { 状态: '完成' } })
  assert.equal(granted.cards.length, 0, 'F9: a folder granted to this Bot')
  granted.rt.qiaoGrants = async () => [{ kind: 'folder', dir: granted.outside, bots: ['sy'], until: T0 + 1000 }]
  await granted.call('sheet_write', { path: join(granted.outside, '跟踪.xls'), find: { column: '项目名称', value: '泵站A' }, set: { 状态: '完成' } })
  assert.equal(granted.cards.length, 1, 'granted to another Bot only')
  granted.rt.qiaoGrants = async () => [{ kind: 'folder', dir: granted.outside, bots: ['tb'], until: T0 - 1 }]
  await granted.call('sheet_write', { path: join(granted.outside, '跟踪.xls'), find: { column: '项目名称', value: '泵站A' }, set: { 状态: '完成' } })
  assert.equal(granted.cards.length, 2, 'an expired grant')
  granted.done()
})

test('the card said no, or nobody answered: nothing written', async () => {
  for (const [answer, words] of [['rejected', /did not allow/], ['cancelled', /stopped/], ['unavailable', /could not be shown/]]) {
    const h = bench({ answer })
    await assert.rejects(h.call('sheet_write', { path: join(h.outside, 'a.xls'), find: { column: '项目名称', value: '泵站A' }, set: { 状态: '完成' } }), words)
    assert.deepEqual(h.runs.map(run => run.dry === true), [true], `${answer}: only the dry run`)
    h.done()
  }
  const h = bench({ answer: request => new Promise(done => request.signal.addEventListener('abort', () => done('cancelled'))) })
  h.rt.config.sheetCardMs = 20
  await assert.rejects(h.call('sheet_write', { path: join(h.outside, 'a.xls'), find: { column: '项目名称', value: '泵站A' }, set: { 状态: '完成' } }), /nobody answered/)
  assert.equal(h.runs.length, 1)
  h.done()
})

test('several rows, none, or a column not in the header: nothing written, the candidates or the headers back', async () => {
  const many = { ok: false, error: 'many', message: "3 rows match '泵站' in column '项目名称'.", column: '项目名称', candidates: [{ row: 3, values: { 项目名称: '泵站A' }, fill: 'none' }, { row: 4, values: { 项目名称: '泵站A改造' }, fill: 'none' }, { row: 6, values: { 项目名称: '泵站C' }, fill: 'none' }] }
  const h = bench({ reply: many })
  await assert.rejects(h.call('sheet_write', { path: join(h.teamDir, 'a.xls'), find: { column: '项目名称', value: '泵站' }, set: { 状态: '完成' } }), (error) => {
    assert.match(error.message, /^Not written: 3 rows match/)
    assert.match(error.message, /never picks one of several rows/)
    assert.match(error.message, /row 4: 项目名称=泵站A改造/)
    return true
  })
  h.done()
  // Outside the folders the dry run finds it: no card is shown for a write that cannot happen.
  const card = bench({ reply: many })
  await assert.rejects(card.call('sheet_write', { path: join(card.outside, 'a.xls'), find: { column: '项目名称', value: '泵站' }, set: { 状态: '完成' } }), /Not written: 3 rows/)
  assert.equal(card.cards.length, 0)
  card.done()
  assert.match(failureText({ error: 'no_column', message: "No column headed '进度'.", headers: ['序号', '项目名称', '状态'], header_row: 2, sheet: '跟踪' }), /header row \(row 2, sheet "跟踪"\) has: 序号 \| 项目名称 \| 状态/)
  assert.match(failureText({ error: 'no_match', message: "No row has '泵站Z'.", values: ['泵站A', '泵站C'] }), /include: 泵站A \| 泵站C. Ask the user/)
  assert.match(failureText({ error: 'readback', message: 'x', mismatches: [{ column: '日期', wanted: '12-11', got: '12月11日' }] }), /日期: wanted "12-11", read back "12月11日"/)
  assert.match(failureText({ error: 'busy', message: 'busy' }), /Enter or Esc/)
})

test('a colleague\'s work in a shared group: every write is a card for the owner, grants or folders aside', async () => {
  const member = { member: { account: 'u2', name: '沈启明' }, roomId: 'r1' }
  const h = bench({ initiator: sid => (sid === 'g-tb' ? member : undefined) })
  h.rt.qiaoGrants = async () => [{ kind: 'folder', dir: h.teamDir, bots: '*', until: T0 + 1000 }]
  await h.call('sheet_write', { path: join(h.teamDir, '跟踪.xls'), find: { column: '项目名称', value: '泵站A' }, set: { 状态: '完成' } }, 'g-tb')
  assert.equal(h.cards.length, 1, 'inside the team folder, still a card')
  assert.deepEqual(h.cards[0].qiaoMember, { account: 'u2', name: '沈启明', roomId: 'r1' })
  assert.match(h.cards[0].displayReason.zh, /^沈启明发起：改表格/)
  assert.equal(h.cards[0].agent.id, 'g-tb', 'shown in the group, to the owner')
  await h.call('sheet_add_row', { path: join(h.teamDir, '跟踪.xls'), values: { 项目名称: '泵站D' } }, 'g-tb')
  assert.equal(h.cards.length, 2)
  assert.match(h.cards[1].qiaoOutward.command, /在第 3 行（项目名称 = 泵站A）后面加一行/)
  // The same colleague in the group: no opening on the owner's screen.
  await assert.rejects(h.call('sheet_show', { path: join(h.teamDir, '跟踪.xls') }, 'g-tb'), /^Error: Not opened: a colleague asked/)
  h.done()
  // qiao/member-approvals.js leaves the writes to this card (one card, not two); a read outside the group's folder asks.
  assert.equal(classifyMemberCall('sheet_write', { path: 'D:\\PLC\\a.xls' }, undefined).ask, false)
  assert.equal(classifyMemberCall('sheet_add_row', { path: 'D:\\PLC\\a.xls' }, undefined).ask, false)
  assert.equal(classifyMemberCall('sheet_read', { path: 'D:\\PLC\\a.xls' }, undefined).ask, true)
  const group = mkdtempSync(join(tmpdir(), 'qiao-sheet-group-'))
  assert.equal(classifyMemberCall('sheet_read', { path: join(group, 'a.xls') }, group).ask, false)
  rmSync(group, { recursive: true, force: true })
})

test('showing: on this computer only; the user on the phone gets nothing opened', async () => {
  const h = bench({ origin: sid => (sid === 'tb-chat' ? 'phone' : undefined), reply: input => ({ ok: true, op: 'show', path: input.path, where: 'open', row: 3, selected: true, foreground: true }) })
  await assert.rejects(h.call('sheet_show', { path: join(h.outside, 'a.xls'), find: { column: '项目名称', value: '泵站A' } }), /Not opened: the user is not at this computer \(they wrote on the phone\)/, 'an error: no 「已打开」 rests on it')
  assert.equal(h.runs.length, 0)
  h.rt.qiaoOriginOf = () => 'desktop'
  const shown = await h.call('sheet_show', { path: join(h.outside, 'a.xls'), find: { column: '项目名称', value: '泵站A' } })
  assert.match(shown, /^Qiao saw sheet_show: .*row 3 selected, window brought to the front/)
  assert.equal(h.cards.length, 0, 'opening is no write')
  h.done()
})

test('results: what Qiao saw comes first; add_row and partial matches say so', () => {
  const add = resultText('sheet_add_row', { ...plan({ op: 'add_row', path: 'D:\\PLC\\a.xls', values: { 项目名称: '泵站D' } }), formula_columns: ['合计'], where: 'open' })
  assert.match(add.split('\n')[0], /^Qiao saw sheet_add_row: D:\\PLC\\a\.xls, sheet "跟踪", new row 4 after row 3: 项目名称 "泵站D"; saved; read back matches; in the window the user has it open in/)
  assert.match(add, /formulas in 合计/)
  assert.doesNotMatch(add, /call sheet_show/, 'already on the screen')
  const card = cardOf('sheet_write', { ...plan({ op: 'write', path: 'D:\\PLC\\a.xls', set: { 备注: '' } }), dry: true, where: 'open' }, { who: '表格' })
  assert.match(card.command, /备注：进行中 → （空）/)
  assert.match(card.command, /直接在打开的窗口里改并保存，不关窗口/)
  assert.equal(writeRoute({ colleague: true, inside: true, granted: true }), 'card')
  assert.equal(writeRoute({ colleague: false, inside: false, granted: true }), 'direct')
  assert.equal(writeRoute({ colleague: false, inside: false, granted: false }), 'card')
})

test('a COM script for WPS / Excel from a Bot\'s sandbox is turned to the sheet tools', () => {
  const h = bench()
  const [guard] = h.guards
  const exec = command => ({ name: 'pwsh', arguments: { command }, agent: { id: 'tb-chat', session: { id: 'tb-chat' } } })
  assert.match(guard(exec('$x=[Runtime.InteropServices.Marshal]::GetActiveObject("Ket.Application")')), /sheet_write/)
  assert.match(guard(exec('$e = New-Object -ComObject Excel.Application')), /sheet_read/)
  assert.equal(guard(exec('Get-ChildItem D:\\PLC')), undefined)
  assert.equal(guard({ ...exec('New-Object -ComObject Ket.Application'), agent: { id: 'agent-mode' } }), undefined, 'not a Bot')
  h.rt.ctx.get = name => (name === 'sandboxPolicy' ? { resolve: () => ({ mode: 'danger-full-access' }) } : undefined)
  assert.equal(guard(exec('New-Object -ComObject Ket.Application')), undefined, 'full access is not sandboxed')
  h.done()
})

// A child process stand-in for powershell.exe.
function fakeChild({ answer, hang = false, onInput }) {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.killed = false
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)) }
  let input = ''
  child.stdin = Object.assign(new EventEmitter(), {
    end(text) {
      input = text
      onInput?.(JSON.parse(input))
      if (!hang) setImmediate(() => { child.stdout.emit('data', `noise\nQIAO-SHEET:${Buffer.from(JSON.stringify(answer)).toString('base64')}\n`); child.emit('close', 0) })
    },
  })
  return child
}

test('the runner: arguments only on stdin, the answer from stdout', async () => {
  let seen
  let args
  const out = await runSheet({ op: 'read', path: 'D:\\PLC\\a.xls', find: { column: '项目名称', value: "x'; Remove-Item C:\\ -Recurse; '" } }, {
    spawn: (command, list) => { args = [command, ...list]; return fakeChild({ answer: { ok: true, rows: [] }, onInput: (input) => { seen = input } }) },
  })
  assert.deepEqual(out, { ok: true, rows: [] })
  assert.deepEqual(args.slice(0, 6), ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'])
  assert.match(args[6], /sheet\.ps1$/)
  assert.equal(args.length, 7, 'nothing of the input on the command line')
  assert.equal(seen.find.value, "x'; Remove-Item C:\\ -Recurse; '")
  const none = await runSheet({ op: 'read', path: 'a.xls' }, { spawn: () => { const child = fakeChild({ answer: {} }); child.stdin.end = () => setImmediate(() => child.emit('close', 1)); return child } })
  assert.equal(none.error, 'com')
})

test('a timeout ends its own PowerShell and its own instance only', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'qiao-sheet-pid-'))
  try {
    // New-Object came back with a new instance (own: 501, 502): those are ended, nothing else.
    let child
    const killed = []
    const auto = pid => ({ pid, window: false, command: `"C:\\WPS\\wps.exe" /prometheus /et /Automation -Embedding` })
    const out = await runSheet({ op: 'write', path: 'a.xls' }, {
      tmp, timeoutMs: 30, wait: async () => {},
      spawn: () => (child = fakeChild({ hang: true, onInput: input => writeFileSync(input.pidFile, 'before:100,200\nown:501,502\n') })),
      kill: pid => killed.push(pid), alive: pid => pid === 502, processes: () => [{ pid: 100, window: true, command: 'wps.exe' }, auto(501), auto(502)],
    })
    assert.equal(child.killed, true, 'its PowerShell')
    assert.deepEqual(killed, [501, 502])
    assert.deepEqual(out, { ok: false, error: 'timeout', timeoutMs: 30, ended: [501], left_running: [502] })

    // Its instance now shows a window (the user opened a file in it), or the id is another process now: left alone.
    const spared = []
    const kept = await runSheet({ op: 'write', path: 'a.xls' }, {
      tmp, timeoutMs: 30, wait: async () => {},
      spawn: () => fakeChild({ hang: true, onInput: input => writeFileSync(input.pidFile, 'before:100\nown:501,502,503\n') }),
      kill: pid => spared.push(pid), alive: pid => pid !== 503,
      processes: () => [{ ...auto(501), window: true }, { pid: 502, window: false, command: '"C:\\WPS\\wps.exe" D:\\PLC\\a.xls' }, auto(503)],
    })
    assert.deepEqual(spared, [503])
    assert.deepEqual(kept, { ok: false, error: 'timeout', timeoutMs: 30, ended: [503], left_running: [501, 502] })
    // The process listing failed: nothing is ended.
    const blind = []
    await runSheet({ op: 'write', path: 'a.xls' }, { tmp, timeoutMs: 30, wait: async () => {}, spawn: () => fakeChild({ hang: true, onInput: input => writeFileSync(input.pidFile, 'before:100\nown:501\n') }), kill: pid => blind.push(pid), alive: () => true, processes: () => { throw new Error('no CIM') } })
    assert.deepEqual(blind, [])
    assert.match(failureText(out), /ended only the helper it started and the background sheet app it started \(process 501\); the user's own WPS \/ Excel windows were not touched \(process 502 it started is still there\)/)

    // New-Object handed back the user's running app (own: none): nothing is ended but the PowerShell.
    const none = []
    await runSheet({ op: 'write', path: 'a.xls' }, { tmp, timeoutMs: 30, wait: async () => {}, spawn: () => fakeChild({ hang: true, onInput: input => writeFileSync(input.pidFile, 'before:100\nown:\n') }), kill: pid => none.push(pid), alive: () => false })
    assert.deepEqual(none, [])

    // Ended while New-Object still ran: only processes started over COM since (never the user's own WPS).
    const fallback = []
    const late = await runSheet({ op: 'read', path: 'a.xls' }, {
      tmp, timeoutMs: 30, wait: async () => {},
      spawn: () => fakeChild({ hang: true, onInput: input => writeFileSync(input.pidFile, 'before:100\n') }),
      processes: () => [{ pid: 100, command: 'wps.exe /prometheus' }, { pid: 300, command: 'wps.exe /prometheus /et /Automation -Embedding' }, { pid: 301, command: 'et.exe /et /from_prome /Automation -Embedding' }, { pid: 302, command: '"wps.exe" D:\\PLC\\用户自己开的.xls' }, { pid: 303, command: 'wps.exe -Embedding' }, { pid: 304, window: true, command: 'EXCEL.EXE /automation -Embedding' }],
      kill: pid => fallback.push(pid), alive: () => false,
    })
    assert.deepEqual(fallback, [300, 301])
    assert.deepEqual(late.ended, [300, 301])

    // The file open in the user's WPS (no instance started): its PowerShell only.
    const open = []
    await runSheet({ op: 'write', path: 'a.xls' }, { tmp, timeoutMs: 30, wait: async () => {}, spawn: () => fakeChild({ hang: true }), kill: pid => open.push(pid), alive: () => false, processes: () => assert.fail('not looked up') })
    assert.deepEqual(open, [])
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  assert.deepEqual(pidsOf('before:1,2\nown:\n'), { before: [1, 2], own: [], shown: false })
  assert.deepEqual(startedOver([1], [{ pid: 1, command: 'x /Automation -Embedding' }, { pid: 2, command: 'EXCEL.EXE /automation -Embedding' }, { pid: 3, command: 'EXCEL.EXE' }, { pid: 4, command: 'EXCEL.EXE -Embedding' }]), [2])
  assert.deepEqual(endable([{ pid: 7, command: 'et.exe /Automation -Embedding', window: false }, { pid: 8, command: 'et.exe /Automation -Embedding', window: true }]), [7])
  assert.deepEqual(processRows('12\t0\t"wps.exe" /Automation -Embedding\r\n13\t1\twps.exe\r\n\r\n'), [{ pid: 12, window: false, command: '"wps.exe" /Automation -Embedding' }, { pid: 13, window: true, command: 'wps.exe' }])
  // The script: only processes started over COM are its own; it ends them only after Quit with no other workbook.
  const script = readFileSync(SHEET_SCRIPT, 'utf8')
  assert.match(script, /\$newPids = @\(ComStarted @\(AppPids \| Where-Object \{ \$before -notcontains \$_ \}\)\)/)
  assert.match(script, /if \(\$others -eq 0\) \{ try \{ \$null = \$app\.Quit\(\) \} catch \{ \}; \$quit = \$true \}/)
  const stop = script.indexOf('Stop-Process')
  assert.ok(stop > script.indexOf('if ($quit) {') && script.indexOf('Stop-Process', stop + 1) === -1, 'the one Stop-Process, only after Quit')
  assert.match(script.slice(script.lastIndexOf('foreach', stop), stop), /ComStarted/, 'on ids still started over COM')
})

test('one run at a time: two calls never drive the app together', async () => {
  let running = 0
  let most = 0
  const h = bench({ reply: async (input) => { running += 1; most = Math.max(most, running); await new Promise(done => setTimeout(done, 10)); running -= 1; return { ...plan(input), rows: [], total: 0 } } })
  await Promise.all([h.call('sheet_read', { path: join(h.teamDir, 'a.xls') }), h.call('sheet_read', { path: join(h.teamDir, 'b.xls') })])
  assert.equal(most, 1)
  h.done()
})

test('macros never run: AutomationSecurity force-disable before any Open (show too), nothing opened without it, put back after the close', () => {
  const script = readFileSync(SHEET_SCRIPT, 'utf8')
  const open = script.indexOf('$app.Workbooks.Open(')
  assert.ok(open > 0)
  assert.equal(script.indexOf('Workbooks.Open(', open + 10), -1, 'the only Open, for every op')
  assert.ok(script.lastIndexOf("$secure = Hold $app 'AutomationSecurity' 3", open) > 0, 'force disable (3) before it')
  assert.ok(script.lastIndexOf("if (-not $secure) { Fail 'macros'", open) > script.lastIndexOf("Hold $app 'AutomationSecurity' 3", open), 'not taken: nothing opened')
  assert.doesNotMatch(script, /HasMacros|OleMacros/, 'no guessing from the bytes')
  assert.ok(script.lastIndexOf("if ($own) { $null = Hold $app 'EnableEvents' $false }", open) > 0, 'events off in its own instance only, never in the user\'s')
  assert.equal(script.match(/'EnableEvents'/g).length, 1)
  assert.doesNotMatch(script, /BindToMoniker|Start-Process|Invoke-Item/, 'nothing opened another way (no binding, no registered app)')
  assert.match(script, /\$keep = \$false\n\s+if \(-not \$wb\) \{/, 'show of a file not open goes the same way')
  assert.match(script, /if \(\$own -and \$app -and -not \$keep\)/, 'nor quit')
  const close = script.indexOf('$wb.Close($false)', script.indexOf('\nfinally {'))
  const back = script.indexOf('$script:appUndo.Count - 1')
  assert.ok(close > 0 && back > close, 'settings back only after its workbook is closed')
  assert.ok(back < script.indexOf('$app.Quit()'), 'and before the app is left')
  assert.match(failureText({ error: 'macros', message: 'Ket.Application would not turn macros off.' }), /^Not done: Ket\.Application would not turn macros off\. Qiao never opens a sheet without turning its macros off/)
})

test('text is written as text, exactly: no formula, no 007 → 7, no long number rounded, no 1-2 → a date; numbers as numbers', async () => {
  for (const text of ['=HYPERLINK("http://x","y")', '+cmd|\' /C calc\'!A0', '-2+3', '@SUM(A1)', '\t=1', '\r=1', '007', '110105199001011234', '1-2', '-5', '完成', ' =1']) assert.equal(cellValue(text), `'${text}`, text)
  for (const value of [-5, 3.2, null, true, '']) assert.equal(cellValue(value), value)
  assert.deepEqual(checkArgs('sheet_write', { path: 'a.xls', find: { column: '项目名称', value: '=x' }, set: { 状态: '=1+1', 序号: -3, 备注: '007' } }).args, { path: 'a.xls', find: { column: '项目名称', value: '=x' }, set: { 状态: "'=1+1", 序号: -3, 备注: "'007" } }, 'find is not written: left as is')
  assert.equal(checkArgs('sheet_add_row', { path: 'a.xls', values: { 编号: '110105199001011234' } }).args.values['编号'], "'110105199001011234")
  const h = bench()
  await h.call('sheet_write', { path: join(h.teamDir, 'a.xls'), find: { column: '项目名称', value: '泵站A' }, set: { 状态: '1-2' } })
  assert.equal(h.runs[0].set['状态'], "'1-2", 'the script gets it marked')
  h.done()
  // The script: unmarked text marked too; the card and the read-back without the mark; text read back exactly.
  const script = readFileSync(SHEET_SCRIPT, 'utf8')
  assert.ok(script.includes(`if ($v -is [string] -and $v -ne '' -and -not $v.StartsWith("'")) { return "'" + $v }`))
  assert.match(script, /\$value = Mark \$value/)
  assert.match(script, /after = \(Shown \$_\.value\)/)
  const same = script.slice(script.indexOf('function Same('), script.indexOf('function SetCell('))
  assert.match(same, /if \(\$want -is \[string\]\) \{ \$w = Unmark \$want; return \(\$v2 -is \[string\] -and \(\$v2 -ceq \$w -or \(Unmark \$v2\) -ceq \$w\)\) \}/, 'text: the same text, case and spaces too')
  assert.doesNotMatch(same, /TryParse|FromOADate|\.Text/, 'nothing like it: no number, date or shown-text matching')
})

test('the card shows what is written, whole, and the file\'s real path', async () => {
  const long = '甲'.repeat(500)
  assert.equal(checkArgs('sheet_write', { path: 'a.xls', find: { column: 'a', value: 'b' }, set: { 备注: long } }).args.set['备注'], `'${long}`)
  assert.match(checkArgs('sheet_write', { path: 'a.xls', find: { column: 'a', value: 'b' }, set: { 备注: `${long}乙` } }).error, /longer than 500 characters, so it is not written/)
  assert.match(checkArgs('sheet_add_row', { path: 'a.xls', values: { 备注: 'x'.repeat(501) } }).error, /longer than 500/)
  const h = bench({ reply: input => ({ ...plan(input), changes: [{ column: '备注', before: '进行中', after: input.set['备注'].replace(/^'/, '') }, { column: '状态', before: '', after: '第一行\n第二行' }, { column: '负责人', before: ' 张工', after: '李工' }], key: { column: '项目名称', value: `泵站A${'乙'.repeat(60)}` } }) })
  h.rt.realBeyond = async path => path.replace(`${h.outside}`, `${h.outside}-real`)
  await h.call('sheet_write', { path: join(h.outside, '跟踪.xls'), find: { column: '项目名称', value: '泵站A' }, set: { 备注: long } })
  const card = h.cards[0].qiaoOutward.command
  assert.ok(card.includes(`备注：进行中 → ${long}`), 'not cut')
  assert.ok(card.includes(`项目名称 = 泵站A${'乙'.repeat(60)}`))
  assert.ok(card.includes('状态：（空） → "第一行\\n第二行"'), 'a line break shown, not swallowed')
  assert.ok(card.includes('负责人：" 张工" → 李工'), 'a space at the start shown')
  assert.ok(card.startsWith(`文件：${join(`${h.outside}-real`, '跟踪.xls')}`), 'the real path')
  h.done()
})

test('a junction pointed elsewhere: the script gets the real path only, and nothing is written when it changed under the card', async () => {
  const h = bench()
  let target = `${h.outside}-a`
  h.rt.realBeyond = async path => path.replace(h.outside, target)
  await h.call('sheet_read', { path: join(h.outside, '跟踪.xls') })
  assert.equal(h.runs[0].path, join(`${h.outside}-a`, '跟踪.xls'), 'the real path')
  assert.equal(h.runs[0].paths, undefined, 'and no other')
  // Pointed elsewhere while the card was up: no write.
  h.rt.askUserApproval = async (request) => { h.cards.push(request); target = `${h.outside}-b`; return 'allowed-once' }
  await assert.rejects(h.call('sheet_write', { path: join(h.outside, '跟踪.xls'), find: { column: '项目名称', value: '泵站A' }, set: { 状态: '完成' } }), /^Error: Not written: .* leads to .*-b.* now, not to .*-a.* as on the card/)
  assert.deepEqual(h.runs.slice(1).map(run => [run.dry === true, run.path]), [[true, join(`${h.outside}-a`, '跟踪.xls')]], 'only the dry run, on the old real path')
  h.done()
  assert.match(failureText({ error: 'moved', message: 'Not saved: D:\\PLC\\a.xls is not where the host found it.' }), /junction or link/)
  const script = readFileSync(SHEET_SCRIPT, 'utf8')
  assert.match(script, /\$keys = @\(PathKey \$path\)/, 'an open workbook only under this very path')
  const open = script.indexOf('$app.Workbooks.Open(')
  assert.ok(script.lastIndexOf('$moved = Moved', open) > script.lastIndexOf('Hold $app', open), 'looked at right before the Open')
  const save = script.indexOf('Com { $wb.Save() }')
  assert.ok(script.lastIndexOf('$moved = Moved', save) > script.lastIndexOf('SetCell', save), 'and right before the Save, the row put back if it moved')
})

test('the process listing runs without blocking the host, and gives up after its time', async () => {
  let ticks = 0
  const tick = setInterval(() => { ticks += 1 }, 1)
  let child
  const rows = await sheetProcesses({ timeoutMs: 40, spawn: (command, args) => { assert.equal(command, 'powershell.exe'); assert.ok(args.includes('-Command')); child = fakeChild({ hang: true }); return child } })
  clearInterval(tick)
  assert.deepEqual(rows, [])
  assert.equal(child.killed, true, 'the hung PowerShell is ended')
  assert.ok(ticks > 3, 'the event loop ran meanwhile')
  const listed = await sheetProcesses({ spawn: () => { const c = fakeChild({ hang: true }); setImmediate(() => { c.stdout.emit('data', '501\t0\t"et.exe" /Automation -Embedding\r\n'); c.emit('close', 0) }); return c } })
  assert.deepEqual(listed, [{ pid: 501, window: false, command: '"et.exe" /Automation -Embedding' }])
  assert.deepEqual(await sheetProcesses({ spawn: () => { throw new Error('ENOENT') } }), [])
  assert.doesNotMatch(readFileSync(fileURLToPath(new URL('../../internal/app/plugins/qiao-bot/qiao/sheet.js', import.meta.url)), 'utf8'), /spawnSync|execSync|execFileSync/, 'nothing synchronous')
})

test('smaller ones: a new row is written only where the card put it; a script name is matched as a word; the user\'s open books stay open', async () => {
  const h = bench({ reply: input => ({ ...plan(input), ...(input.op === 'add_row' ? { last_row: 6 } : {}) }) })
  await h.call('sheet_add_row', { path: join(h.outside, '跟踪.xls'), values: { 项目名称: '泵站D' } })
  assert.equal(h.cards.length, 1)
  assert.deepEqual(h.runs.map(run => [run.dry === true, run.expect]), [[true, undefined], [false, { after_row: 3, last_row: 6 }]])
  const [guard] = h.guards
  const exec = command => ({ name: 'pwsh', arguments: { command }, agent: { id: 'tb-chat', session: { id: 'tb-chat' } } })
  assert.equal(guard(exec('Get-Content budget.application.log')), undefined, 'not a sheet app')
  assert.equal(guard(exec('node set.applicationName.js')), undefined)
  assert.match(guard(exec('$e = [Runtime.InteropServices.Marshal]::GetActiveObject("ET.Application")')), /sheet_read/)
  assert.match(guard(exec('$k = New-Object -ComObject KET.Application')), /sheet_read/)
  h.done()
  const script = readFileSync(SHEET_SCRIPT, 'utf8')
  assert.match(script, /if \(\$already -contains \(PathKey \(Com \{ \$wb\.FullName \}\)\)\) \{ \$where = 'open' \}\s+elseif \(\$op -eq 'show'\) \{ \$opened = \$true; \$where = 'launched' \}\s+else \{ \$opened = \$true/, 'a book the user had open is not closed')
  assert.match(script, /\[int\]\$in\.expect\.last_row -ne \$lastData/)
})

test('sheet_show: the instance it opened is the user\'s only once shown; a failure or a timeout before that ends it like any of ours', async () => {
  assert.deepEqual(pidsOf('before:1\nown:5\nshown\n'), { before: [1], own: [5], shown: true })
  assert.equal(pidsOf('before:1\nown:5\n').shown, false)
  const tmp = mkdtempSync(join(tmpdir(), 'qiao-sheet-show-'))
  try {
    const auto = pid => ({ pid, window: false, command: 'wps.exe /prometheus /et /Automation -Embedding' })
    const killed = []
    const early = await runSheet({ op: 'show', path: 'a.xls' }, { tmp, timeoutMs: 30, wait: async () => {}, spawn: () => fakeChild({ hang: true, onInput: input => writeFileSync(input.pidFile, 'before:100\nown:501\n') }), kill: pid => killed.push(pid), alive: () => false, processes: () => [auto(501)] })
    assert.deepEqual(killed, [501], 'not shown yet: its own instance, ended')
    assert.deepEqual(early.ended, [501])
    const spared = []
    const late = await runSheet({ op: 'show', path: 'a.xls' }, { tmp, timeoutMs: 30, wait: async () => {}, spawn: () => fakeChild({ hang: true, onInput: input => writeFileSync(input.pidFile, 'before:100\nown:501\nshown\n') }), kill: pid => spared.push(pid), alive: () => true, processes: () => [auto(501)] })
    assert.deepEqual(spared, [], 'shown: the user\'s window, left')
    assert.deepEqual(late.ended, [])
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
  const script = readFileSync(SHEET_SCRIPT, 'utf8')
  assert.match(script, /\$keep = \$false\n/, 'not kept to begin with')
  assert.match(script, /elseif \(\$op -eq 'show'\) \{ \$opened = \$true; \$where = 'launched' \}/, 'its book closed should it fail before it is shown')
  const visible = script.indexOf('try { $app.Visible = $true } catch { }\n      # Shown')
  const kept = script.indexOf('$keep = $true; $opened = $false')
  assert.ok(visible > 0 && kept > visible, 'kept only after it is visible')
  assert.ok(script.indexOf('"shown`n"') > kept, 'and the host told so')
  assert.doesNotMatch(script, /pidFile -and -not \$keep/, 'its processes listed for the host like any other')
})

// User 12-12: the sheet card shows what the AI would change, so the first one shows under full access too; 执行 on it
// keeps F9's folder grant for this Bot on the file's folder (not for a folder that may not be granted: then only this
// once); a spoken grant is no card; a colleague's work asks the owner every time and keeps nothing.
import { install as installGrants, grantedFolders } from '../../internal/app/plugins/qiao-bot/qiao/grants.js'
function grantBench(options) {
  const h = bench(options)
  const kept = []
  h.rt.ctx.on = () => {}
  h.rt.ctx.get = name => (name === 'approval' ? { effectivePolicy: () => 'never' } : undefined)
  h.rt.qiaoSaveGrant = async (grant) => { kept.push(grant) }
  h.rt.qiaoHostLine = async () => {}
  installGrants(h.rt)
  h.rt.qiaoGrants = async () => kept
  return { ...h, kept }
}
test('the sheet card: first time under full access too; 执行 keeps the folder, so the next write there goes ahead', async () => {
  const args = (h, dir = h.outside) => ({ path: join(dir, '跟踪.xls'), find: { column: '项目名称', value: '泵站A' }, set: { 状态: '完成' } })
  const h = grantBench()
  await h.call('sheet_write', args(h))
  assert.equal(h.cards.length, 1, 'full access: the first write is a card')
  assert.match(h.cards[0].displayReason.zh, /点「执行」后，以后改 .* 里的表不再问你，可在助手设置里撤销。/)
  assert.equal(h.cards[0].qiaoAlwaysGrant, undefined, 'no separate button: 执行 remembers')
  assert.equal(h.kept.length, 1)
  assert.equal(h.kept[0].kind, 'sheet-folder', 'the sheet tools only (review 12-12)')
  assert.deepEqual(grantedFolders(h.kept, 'tb', T0), [], 'no sandbox write root from it')
  assert.match(h.kept[0].label, /用表格工具改 .* 里的表/)
  assert.deepEqual(h.kept[0].bots, ['tb'])
  assert.equal(h.kept[0].dir, h.outside.replace(/\\/g, '/'))
  await h.call('sheet_write', args(h))
  assert.equal(h.cards.length, 1, 'kept: no card the second time')
  // 先不 keeps nothing.
  const no = grantBench({ answer: 'rejected' })
  await assert.rejects(no.call('sheet_write', args(no)))
  assert.equal(no.kept.length, 0)
  h.done(); no.done()
})
test('the sheet card: a folder that may not be granted is this once only; a spoken grant is no card; a colleague keeps nothing', async () => {
  const args = path => ({ path, find: { column: '项目名称', value: '泵站A' }, set: { 状态: '完成' } })
  const root = grantBench()
  // A file right in /tmp (a whole volume-like folder, as D:\\ on Windows): its folder is never granted.
  await root.call('sheet_write', args('/tmp/跟踪.xls'))
  assert.equal(root.cards.length, 1)
  assert.doesNotMatch(root.cards[0].displayReason.zh, /不再问你/)
  assert.equal(root.kept.length, 0, 'only this once')
  await root.call('sheet_write', args('/tmp/跟踪.xls'))
  assert.equal(root.cards.length, 2, 'asked again')
  root.done()
  const spoken = grantBench()
  spoken.kept.push({ kind: 'folder', dir: spoken.outside, bots: ['tb'], until: T0 + 1e9 })
  await spoken.call('sheet_write', args(join(spoken.outside, '跟踪.xls')))
  assert.equal(spoken.cards.length, 0, 'F9 spoken grant: no card')
  spoken.done()
  const colleague = grantBench({ initiator: sid => (sid === 'g-tb' ? { account: 'u2', name: '老王' } : undefined) })
  await colleague.call('sheet_write', args(join(colleague.outside, '跟踪.xls')), 'g-tb')
  await colleague.call('sheet_write', args(join(colleague.outside, '跟踪.xls')), 'g-tb')
  assert.equal(colleague.cards.length, 2, 'every time, for the owner')
  assert.equal(colleague.kept.length, 0)
  colleague.done()
})
test('D — the sheet card on the Bot\'s seat in the user\'s own group: 执行 keeps the folder for this Bot too', async () => {
  const h = grantBench()
  const args = { path: join(h.outside, '跟踪.xls'), find: { column: '项目名称', value: '泵站A' }, set: { 状态: '完成' } }
  await h.call('sheet_write', args, 'g-tb')
  assert.equal(h.cards.length, 1)
  assert.match(h.cards[0].displayReason.zh, /点「执行」后/)
  assert.deepEqual(h.kept.map(grant => grant.bots), [['tb']])
  await h.call('sheet_write', args, 'g-tb')
  assert.equal(h.cards.length, 1, 'kept')
  h.done()
})

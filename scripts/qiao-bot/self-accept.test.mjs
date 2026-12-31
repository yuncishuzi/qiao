// Acceptance of the work a Main Bot did itself, only on a rule pack's checks that came up
// (qiao/self-accept.js, kb rule-packs design §19.2-3, F5).
//
//   vendor/dsh/node --test scripts/qiao-bot/self-accept.test.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { asksCheck, doingCalls, entryTerms, freshTables, memoryChecksFor, ruleEntry, termIn, SELF_ACCEPT_KIND, selfAcceptSystem, selfNote, selfWork } from '../../internal/app/plugins/qiao-bot/qiao/self-accept.js'
import { ruleValue } from '../../internal/app/plugins/qiao-bot/qiao/rules.js'
import { start, team } from './sheet-harness.js'

const CHECK = '改表按名称找行，只改点名的格，改完回读那一行。'
const LAB = { id: 'lab', version: 1, habits: [], numbers: {}, checks: [{ when: ['进度表', '台账'], text: CHECK }], outward: { scripts: ['submit-leave'], tools: ['dingtalk_cli'], label: '提交审批' } }

test('what a turn\'s calls did: tables and documents a write tool wrote, the packs\' outward tools and scripts', () => {
  const calls = [
    { name: 'read', args: { path: '进度表.xlsx' } },
    { name: 'write', args: { path: 'out/进度表.xlsx' } },
    { name: 'edit', args: { file_path: 'notes.txt' } },
    { name: 'mcp__ding__dingtalk_cli', args: { cmd: 'approve' } },
    { name: 'pwsh', args: { command: 'python tools/submit-leave.py --day 12' } },
  ]
  assert.deepEqual(selfWork(calls, { tools: ['dingtalk_cli'], words: ['submit-leave'] }), { wrote: ['out/进度表.xlsx'], outward: ['dingtalk_cli', 'submit-leave'], shell: true })
  assert.deepEqual(selfWork([{ name: 'read', args: { path: 'a.xlsx' } }, { name: 'grep', args: {} }]), { wrote: [], outward: [], shell: false })
  assert.match(selfAcceptSystem(), /Judge ONLY the lines "Also checked for this kind of work"/)
  assert.match(selfNote({ missing: '没有回读', returns: 1, most: 2 }), /Not met yet \(return 1 of at most 2\):\n- 没有回读\nFix it now/)
  assert.match(selfNote({ missing: '没有回读', returns: 2, most: 2, last: true }), /After 2 returns it is still not met/)
})

async function crewOf(t, { light = true, pack = LAB, memory } = {}) {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  if (light) {
    h.rt.state.rulePackDefs = { lab: pack }
    h.rt.state.prefs.rulePacks = ['lab']
  }
  if (memory !== undefined) h.rt.qiaoMemoryEntries = () => memory
  const shots = []
  let answers = []
  h.rt.qiaoAcceptShot = async (request) => {
    shots.push(request)
    return { reply: answers.shift() ?? '{"rows":[{"id":"P1","verdict":"met","missing":"","line":"ok"}]}', model: 'x/y' }
  }
  const disk = []
  h.rt.qiaoSelfAcceptDisk = async () => disk
  const scanned = []
  h.rt.qiaoSelfAcceptScan = async () => scanned
  let turn = 40
  const begin = async (text, chat = crew.chat) => {
    turn += 1
    await h.emit(chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
    await h.emit(chat, { type: 'turn/start', data: { turn } })
  }
  const call = async (name, args, chat = crew.chat) => {
    const callId = randomUUID()
    await h.emit(chat, { type: 'tool/call', data: { name, callId, arguments: args } })
    await h.emit(chat, { type: 'tool/result', data: { callId, message: { content: [{ type: 'text', text: 'ok\n[exit code: 0]' }] } } })
  }
  const say = (text, chat = crew.chat) => h.emit(chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
  const stopping = async (chat = crew.chat) => {
    const steered = []
    for (const listener of h.ctx.listeners.get('agent/turn-stopping') ?? []) await listener({ agent: { id: chat, steer: message => steered.push(message) }, turn, signal: new AbortController().signal })
    return steered.filter(message => message.source?.kind === SELF_ACCEPT_KIND)
  }
  return { h, crew, shots, disk, scanned, begin, call, say, stopping, answer: (...list) => { answers = list } }
}

test('light framework on: the Main Bot wrote the 进度表 itself → one check on the pack\'s point; not met → it goes back with what is missing', async (t) => {
  const { shots, begin, call, say, stopping, answer } = await crewOf(t)
  answer('{"rows":[{"id":"P1","verdict":"missing","missing":"改完没有回读那一行","line":"x"}]}')
  await begin('把进度表里「3 号线改造」那行的状态改成已完成')
  await call('write', { path: '进度表.xlsx', content: '...' })
  await say('已改好。')
  const [note] = await stopping()
  assert.equal(shots.length, 1)
  assert.match(shots[0].system, /Judge ONLY/)
  assert.match(shots[0].text, /3 号线改造/, 'the user\'s words')
  assert.match(shots[0].text, new RegExp(`Also checked for this kind of work \\(skip it when it does not fit this part\\): "${CHECK}"`))
  assert.match(shots[0].text, /<result>\n已改好。\n<\/result>/)
  assert.match(note.content[0].text, /Not met yet \(return 1 of at most \d+\):\n- 改完没有回读那一行/)

  // It only explains, no new call: no second check.
  await say('这一行我改的是状态列。')
  assert.deepEqual(await stopping(), [])
  assert.equal(shots.length, 1)
  // It reads the row back: checked again, met → nothing.
  await call('pwsh', { command: 'python read_row.py 进度表.xlsx "3 号线改造"' })
  await say('已回读：3 号线改造 状态 = 已完成。')
  assert.deepEqual(await stopping(), [])
  assert.equal(shots.length, 2)
})

test('no pack point comes up, or nothing was written or sent out, or the framework is off: no model call', async (t) => {
  {
    const { shots, begin, call, say, stopping } = await crewOf(t)
    await begin('写一份周报')
    await call('write', { path: '周报.docx' })
    await say('周报写好了。')
    assert.deepEqual(await stopping(), [])
    assert.equal(shots.length, 0, 'no point of the pack came up')
  }
  {
    const { shots, begin, call, say, stopping } = await crewOf(t)
    await begin('进度表里 3 号线现在什么状态？')
    await call('read', { path: '进度表.xlsx' })
    await call('pwsh', { command: 'python read_row.py 进度表.xlsx' })
    await say('3 号线是进行中。')
    assert.deepEqual(await stopping(), [])
    assert.equal(shots.length, 0, 'only read: nothing on disk changed')
  }

})

test('a table a script changed (on disk), or an outward tool of the pack, is work too; a member\'s own chat the user opened is checked too (§20)', async (t) => {
  {
    const { shots, disk, begin, call, say, stopping } = await crewOf(t)
    disk.push({ rel: '台账.xlsx', how: 'named', size: 2048, fresh: true })
    await begin('台账里补上今天的两台设备')
    await call('pwsh', { command: 'python add_rows.py' })
    await say('台账.xlsx 已补上两行。')
    await stopping()
    assert.equal(shots.length, 1)
    assert.match(shots[0].text, /Qiao saw on disk: "台账\.xlsx"/)
  }
  {
    const { shots, disk, begin, call, say, stopping } = await crewOf(t)
    disk.push({ rel: '台账.xlsx', how: 'named', size: 2048, fresh: false })
    await begin('台账里补上今天的两台设备')
    await call('pwsh', { command: 'python add_rows.py' })
    await say('台账已补上。')
    await stopping()
    assert.equal(shots.length, 0, 'the file did not change while the turn ran')
  }
  {
    const { shots, begin, call, say, stopping } = await crewOf(t)
    await begin('把台账的出差单提到钉钉')
    await call('mcp__ding__dingtalk_cli', { args: 'oa submit' })
    await say('已提交。')
    await stopping()
    assert.equal(shots.length, 1)
  }
  {
    const { h, crew, shots, begin, call, say, stopping } = await crewOf(t)
    const dev = h.rt.chatOf(crew.ids.Dev)
    await begin('把进度表 3 号线改成已完成', dev)
    await call('write', { path: '进度表.xlsx' }, dev)
    await say('已改好。', dev)
    await stopping(dev)
    assert.equal(shots.length, 1, 'a member\'s own chat, the user\'s turn')
  }
})

test('at most as many returns as acceptance makes, then one last note, then no more checks', async (t) => {
  const { h, shots, begin, call, say, stopping, answer } = await crewOf(t)
  const most = ruleValue(h.rt.state, 'H-accept-returns')
  const missing = '{"rows":[{"id":"P1","verdict":"missing","missing":"没有回读","line":"x"}]}'
  answer(...Array(most + 3).fill(missing))
  await begin('把进度表里 3 号线改成已完成')
  const notes = []
  for (let i = 0; i < most + 3; i += 1) {
    await call('write', { path: '进度表.xlsx' })
    await say('已改好。')
    notes.push(...await stopping())
  }
  assert.equal(notes.length, most + 1)
  assert.match(notes.at(-1).content[0].text, new RegExp(`After ${most} returns it is still not met`))
  assert.equal(shots.length, most + 1)
})

test('a check that fails or answers out of shape says nothing; a turn another Bot\'s message opened is not checked', async (t) => {
  {
    const { h, shots, begin, call, say, stopping } = await crewOf(t)
    h.rt.qiaoAcceptShot = async (request) => { shots.push(request); throw new Error('boom') }
    await begin('把进度表里 3 号线改成已完成')
    await call('write', { path: '进度表.xlsx' })
    await say('已改好。')
    assert.deepEqual(await stopping(), [])
    assert.equal(shots.length, 1)
  }
  {
    const { h, crew, shots, call, say, stopping } = await crewOf(t)
    await h.emit(crew.chat, { type: 'turn/start', data: { turn: 99 } })
    await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'bot', role: 'reply', senderSessionId: 'dev-chat', exchangeId: 'e1' }, content: [{ type: 'text', text: '进度表改好了' }] } })
    await call('write', { path: '进度表.xlsx' })
    await say('已改好。')
    assert.deepEqual(await stopping(), [])
    assert.equal(shots.length, 0)
  }
})

test('a script changed the tracker and the reply did not name it: what changed in the Bot\'s folders counts (lab acme-future-not-done, 12-11)', async (t) => {
  const { shots, scanned, begin, call, say, stopping } = await crewOf(t)
  await begin('把进度表里福强的状态改一下：方案明天提交')
  await call('bash', { command: 'node update.js' })
  await say('已经更新了，备份在 备份.xlsx。')
  assert.equal((await stopping()).length, 0)
  assert.equal(shots.length, 0, 'nothing seen changed: no check')
  scanned.push({ rel: '自动化项目流程跟踪表.xlsx', real: '/team/自动化项目流程跟踪表.xlsx', fresh: true })
  await begin('把进度表里福强的状态改一下：方案明天提交')
  await call('bash', { command: 'node update.js' })
  await say('已经更新了。')
  await stopping()
  assert.equal(shots.length, 1, 'the scan found the changed table: checked')
})

test('freshTables: tables and documents changed since, two levels deep; lock files, hidden folders and older files left out', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, utimesSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = mkdtempSync(join(tmpdir(), 'qiao-sa-'))
  mkdirSync(join(root, 'a', 'b', 'c'), { recursive: true })
  mkdirSync(join(root, '.git'))
  for (const name of ['t.xlsx', '~$t.xlsx', 'n.txt', 'a/x.docx', 'a/b/y.csv', 'a/b/c/deep.xlsx', '.git/z.md', 'old.xlsx']) writeFileSync(join(root, name), 'x')
  const past = new Date(Date.now() - 3600_000)
  utimesSync(join(root, 'old.xlsx'), past, past)
  const since = Date.now() - 60_000
  const found = (await freshTables([root], since)).map(file => file.rel.replace(/\\/g, '/')).sort()
  assert.deepEqual(found, ['a/b/y.csv', 'a/x.docx', 't.xlsx'])
})

test('the words name no tracker, the file the script changed does: its checks come up (lab acme-future-not-done, 12-11)', async (t) => {
  const { shots, scanned, begin, call, say, stopping } = await crewOf(t)
  scanned.push({ rel: '进度表.xlsx', real: '/team/进度表.xlsx', fresh: true })
  await begin('福强方案明天提交，盖章件下午拿到')
  await call('bash', { command: 'node update.js' })
  await say('福强那行改完了。')
  await stopping()
  assert.equal(shots.length, 1, 'checked on the file\'s name')
  assert.match(shots[0].text, new RegExp(`Also checked for this kind of work \\(skip it when it does not fit this part\\): "${CHECK}"`))
})

test('nothing written: no disk scan and no check, even with pack checks there', async (t) => {
  const { shots, begin, call, say, stopping } = await crewOf(t)
  await begin('看一下进度表里福强那行')
  await call('read', { path: '进度表.xlsx' })
  await say('福强那行现在是编制中。')
  await stopping()
  assert.equal(shots.length, 0)
})

test('a row the sheet tools changed is a table written; what the host saw of it goes to the check', async () => {
  const { recordOf, acceptRequest } = await import('../../internal/app/plugins/qiao-bot/qiao/acceptance.js')
  assert.deepEqual(selfWork([{ name: 'sheet_write', args: { path: 'D:\\PLC\\跟踪.xls' } }, { name: 'sheet_add_row', args: { path: 'D:\\PLC\\台账.et' } }, { name: 'sheet_read', args: { path: 'D:\\PLC\\x.xls' } }]).wrote, ['D:\\PLC\\跟踪.xls', 'D:\\PLC\\台账.et'])
  const record = recordOf([
    { type: 'tool/call', data: { name: 'sheet_write', callId: 'a', arguments: {} } },
    { type: 'tool/result', data: { callId: 'a', message: { content: [{ type: 'text', text: 'Qiao saw sheet_write: D:\\PLC\\跟踪.xls, sheet "跟踪", row 3 (项目名称 = 泵站A): 状态 "进行中" → "完成"; saved; read back matches; in the background (opened, saved and closed again).\nBefore: …' }] } } },
    { type: 'tool/call', data: { name: 'sheet_write', callId: 'b', arguments: {} } },
    { type: 'tool/result', data: { callId: 'b', message: { isError: true, content: [{ type: 'text', text: 'Not written: 2 rows match \'泵站\'.' }] } } },
  ])
  assert.deepEqual(record.sheets, ['Qiao saw sheet_write: D:\\PLC\\跟踪.xls, sheet "跟踪", row 3 (项目名称 = 泵站A): 状态 "进行中" → "完成"; saved; read back matches; in the background (opened, saved and closed again).', 'sheet_write did not go through: Not written: 2 rows match \'泵站\'.'])
  const text = acceptRequest({ asks: [{ who: 'user', text: '泵站A 改成完成' }], rows: [{ id: 'P1', who: '小巧', what: '泵站A 改成完成', row: 'returned', result: '改好了', record }] })
  assert.match(text, /Qiao saw it run sheet_write: .*read back matches/)
  assert.match(text, /Qiao saw: sheet_write did not go through: Not written: 2 rows/)
})

// ---------------------------------------------------------------------------
// §20.1-1 (2026-12-12): the user's own rules in memory, when they come up in the turn.

const RULE = '整理项目文件夹的规矩：文件名带「异动」或者 LSPQZAX 编号的 CAD 图（dwg）是异动图，放「点表」文件夹，不放「接入方案、图纸」；设计图才放「接入方案、图纸」。只移动不删除，不改文件名。'
const OTHER = '用户喜欢简短的回复。'
const NO_CHECKS = { id: 'lab', version: 1, habits: [], numbers: {}, checks: [] }

test('§20.1-1: what names a memory entry, and which entries come up', () => {
  assert.deepEqual(entryTerms({ text: RULE }), ['异动', '点表', '接入方案、图纸', 'LSPQZAX'], 'quoted words and codes; not CAD')
  assert.deepEqual(entryTerms({ text: '恒星五金的联系人是王大游，电话 13950000001', about: ['恒星五金'] }), ['恒星五金', '13950000001'])
  assert.deepEqual(entryTerms({ text: OTHER }), [])
  const entries = [{ text: RULE }, { text: OTHER }]
  assert.deepEqual(memoryChecksFor(entries, '{"command":"mv \\"LSPQZAX-2025-118 东华纺织异动图.dwg\\" 点表/"}'), [`用户定过的：${RULE}`])
  assert.deepEqual(memoryChecksFor(entries, '把东华纺织文件夹根目录散着的文件按分类放进各个文件夹'), [], 'nothing of it in the words alone')
  assert.deepEqual(memoryChecksFor(entries, ''), [])
  assert.deepEqual(doingCalls([{ name: 'remember', args: {} }, { name: 'read', args: {} }, { name: 'bash', args: {} }]).map(call => call.name), ['bash'])
})

test('§20.1-1 in a turn: a move that names the rule\'s words → one check with the rule; nothing of it, or a save of the rule → no model call', async (t) => {
  {
    const { shots, begin, call, say, stopping, answer } = await crewOf(t, { pack: NO_CHECKS, memory: [{ text: RULE, about: [], from: 'user' }, { text: OTHER, about: [], from: 'user' }] })
    answer('{"rows":[{"id":"P1","verdict":"missing","missing":"两张异动图放进了接入方案、图纸，规矩是放点表","line":"x"}]}')
    await begin('把东华纺织文件夹根目录散着的文件按分类放进各个文件夹')
    await call('bash', { command: 'cd 项目资料/东华纺织 && mv "LSPQZAX-2025-118 东华纺织异动图.dwg" "接入方案、图纸/"' })
    await say('都按分类放好了。')
    const [note] = await stopping()
    assert.equal(shots.length, 1)
    assert.match(shots[0].text, /Also checked for this kind of work \(skip it when it does not fit this part\): "用户定过的：整理项目文件夹的规矩/)
    assert.doesNotMatch(shots[0].text, /简短/, 'only the entries that came up')
    assert.match(note.content[0].text, /两张异动图放进了接入方案、图纸/)
  }
  {
    const { shots, begin, call, say, stopping } = await crewOf(t, { pack: NO_CHECKS, memory: [{ text: RULE, about: [], from: 'user' }] })
    await begin('恒星五金的资料先放着，等客户补齐了再说。')
    await call('bash', { command: 'ls 项目资料/恒星五金' })
    await call('write', { path: '备忘.md', content: '恒星五金等客户补齐' })
    await say('好的，先放着。')
    assert.deepEqual(await stopping(), [])
    assert.equal(shots.length, 0, 'no entry came up')
  }
  {
    const { shots, begin, call, say, stopping } = await crewOf(t, { pack: NO_CHECKS, memory: [{ text: RULE, about: [], from: 'user' }] })
    await begin(RULE)
    await call('remember', { scope: 'user', text: RULE })
    await say('记住了。')
    assert.deepEqual(await stopping(), [])
    assert.equal(shots.length, 0, 'saving the rule is not work it is about')
  }

})

test('§20.1-1: the host\'s memory gives the Bot\'s own entries (and the user memory when it is connected)', async (t) => {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  await h.rt.keepInOwnMemory(crew.chief, RULE)
  const entries = h.rt.qiaoMemoryEntries(crew.chief)
  assert.ok(entries.some(entry => entry.text === RULE && entry.from === 'own'))
  assert.deepEqual(h.rt.qiaoMemoryEntries('nobody'), [])
})

test('review: whole words for Latin and numbers, no years, no Bot or group names, a Bot\'s own facts are not rules', () => {
  assert.ok(termIn('mv "lspqzax-2025-118 a.dwg"', 'LSPQZAX'))
  assert.ok(!termIn('mv xlspqzax.dwg', 'LSPQZAX'), 'inside a longer word')
  assert.ok(!termIn('call 1395000000123', '13950000001'), 'inside a longer number')
  assert.ok(termIn('移到点表/', '点表'))
  assert.deepEqual(entryTerms({ text: '2025 年起报价单按 2025 版模板，单号 12345 开头' }), ['12345'], 'a year is no name; four digits are not enough')
  assert.deepEqual(entryTerms({ text: '小巧在「自动化」群里只发结论', about: ['小巧', '用户', '自动化'] }, ['小巧', '自动化']), [])
  assert.ok(ruleEntry({ from: 'user', text: 'x' }))
  assert.ok(ruleEntry({ from: 'own', topic: 'feedback', text: 'x' }))
  assert.ok(ruleEntry({ from: 'own', source: 'correction', text: 'x' }))
  assert.ok(!ruleEntry({ from: 'own', topic: 'reference', text: '恒星五金在泉州' }), 'a fact of the Bot\'s own')
  assert.deepEqual(memoryChecksFor([{ from: 'own', topic: 'reference', text: '「点表」在 NAS 上' }], 'mv a.dwg 点表/'), [])
  // Second review: MEMORY.md itself, and a project entry in a rule's words.
  assert.ok(ruleEntry({ from: 'own', text: '异动图放「点表」' }), 'MEMORY.md, no topic')
  assert.ok(ruleEntry({ from: 'own', topic: 'project', text: '东华纺织的图纸不要改文件名' }))
  assert.ok(!ruleEntry({ from: 'own', topic: 'project', text: '东华纺织 12 月并网' }))
  assert.equal(memoryChecksFor([{ from: 'own', topic: 'feedback', text: '异动图放「点表」' }], 'mv a.dwg 点表/').length, 1)
})

// ---------------------------------------------------------------------------
// §20.2-18 (2026-12-12): several things in one message go to the same check, thing by thing, judged by the model.

test('§20.2-18: things listed in one message become a point of the check; none listed, no point and no call', async (t) => {
  const ASK = '调试通知的日期改到下周一；再照这个格式给东华纺织也写一份，现场联系人沈启明 13800000001；两份都发到钉钉工程部群。'
  assert.equal(asksCheck([{ text: '改日期' }, { text: '发到群里' }]), '用户这一轮并列要了：① 改日期 ② 发到群里，逐件看有没有做到')
  {
    const { shots, begin, call, say, stopping, answer } = await crewOf(t, { pack: NO_CHECKS })
    answer('{"rows":[{"id":"P1","verdict":"missing","missing":"两份通知都还没发到钉钉工程部群","line":"x"}]}')
    await begin(ASK)
    await call('edit', { path: '调试通知-恒星五金.md', new_string: '12 月 15 日（周一）' })
    await call('write', { path: '调试通知-东华纺织.md', content: '现场联系人：沈启明 13800000001' })
    await say('恒星五金的通知日期已改到下周一，东华纺织的通知也照格式写好了。')
    const [note] = await stopping()
    assert.equal(shots.length, 1, 'the check is called')
    assert.match(shots[0].text, /Also checked for this kind of work \(skip it when it does not fit this part\): "用户这一轮并列要了：① 调试通知的日期改到下周一 ② 再照这个格式给东华纺织也写一份，现场联系人沈启明 13800000001 ③ 两份都发到钉钉工程部群。，逐件看有没有做到"/)
    assert.match(note.content[0].text, /Not met yet \(return 1 of at most \d+\):\n- 两份通知都还没发到钉钉工程部群/)
  }
  {
    const { shots, begin, call, say, stopping } = await crewOf(t, { pack: NO_CHECKS })
    await begin('把调试通知的日期改到下周一')
    await call('edit', { path: '调试通知-恒星五金.md', new_string: '12 月 15 日（周一）' })
    await say('改好了。')
    assert.deepEqual(await stopping(), [])
    assert.equal(shots.length, 0, 'one thing: no point, no call')
  }
  {
    const { shots, begin, call, say, stopping } = await crewOf(t, { pack: NO_CHECKS })
    await begin('帮我翻成英文\n1. 本产品采用高强度铝合金外壳\n2. 支持 IP65 防水防尘')
    await call('write', { path: 'en.md', content: 'x' })
    await say('翻好了。')
    assert.deepEqual(await stopping(), [])
    assert.equal(shots.length, 0, 'material, not things to do')
  }
  {
    // A turn a member's answer opened: the user's earlier list (still in the task's words) is not held against it.
    const { h, crew, shots, call, say, stopping } = await crewOf(t, { pack: NO_CHECKS })
    h.rt.qiaoTaskSaid = () => [{ text: ASK }]
    await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'bot', senderSessionId: 'member-1' }, content: [{ type: 'text', text: '表已经核好' }] } })
    await h.emit(crew.chat, { type: 'turn/start', data: { turn: 90 } })
    await call('edit', { path: '跟踪表.xlsx', new_string: 'x' })
    await say('已记下。')
    assert.deepEqual(await stopping(), [])
    assert.equal(shots.length, 0, 'no list of this turn: no point, no call')
  }

})

// ---------------------------------------------------------------------------
// §20 review (2026-12-12): any Bot's own chat with the user, not only a Main Bot's.

test('a member\'s own chat: the user\'s turn with a rule that comes up is checked; work another Bot handed it, or framework off, is not', async (t) => {
  const rule = [{ text: RULE, about: [], from: 'user' }]
  {
    const { h, crew, shots, begin, call, say, stopping, answer } = await crewOf(t, { pack: NO_CHECKS, memory: rule })
    answer('{"rows":[{"id":"P1","verdict":"missing","missing":"异动图放进了接入方案、图纸","line":"x"}]}')
    const yun = h.rt.chatOf(crew.ids.Dev)
    await begin('把东华纺织散着的文件归类', yun)
    await call('bash', { command: 'mv "东华纺织异动图.dwg" "接入方案、图纸/"' }, yun)
    await say('归好了。', yun)
    const [note] = await stopping(yun)
    assert.equal(shots.length, 1)
    assert.match(shots[0].text, /用户定过的：整理项目文件夹的规矩/)
    assert.match(note.content[0].text, /异动图放进了接入方案、图纸/)
  }
  {
    const { h, crew, shots, call, say, stopping } = await crewOf(t, { pack: NO_CHECKS, memory: rule })
    const yun = h.rt.chatOf(crew.ids.Dev)
    // Work 小巧 handed it: acceptance.js checks that, not this.
    await h.emit(yun, { type: 'user/message', data: { source: { kind: 'bot', role: 'request', senderSessionId: crew.chat, exchangeId: 'e1' }, content: [{ type: 'text', text: '把东华纺织散着的文件归类' }] } })
    await h.emit(yun, { type: 'turn/start', data: { turn: 301 } })
    await call('bash', { command: 'mv "东华纺织异动图.dwg" "接入方案、图纸/"' }, yun)
    await say('归好了。', yun)
    assert.deepEqual(await stopping(yun), [])
    assert.equal(shots.length, 0, 'handed by another Bot')
  }
  {
    const { h, crew, shots, call, say, stopping } = await crewOf(t, { pack: NO_CHECKS, memory: rule })
    const yun = h.rt.chatOf(crew.ids.Dev)
    // A turn nobody opened with words (a reminder, a pick-up): not the user's.
    await h.emit(yun, { type: 'turn/start', data: { turn: 302 } })
    await call('bash', { command: 'mv "东华纺织异动图.dwg" "接入方案、图纸/"' }, yun)
    await say('归好了。', yun)
    assert.deepEqual(await stopping(yun), [])
    assert.equal(shots.length, 0, 'not the user\'s turn')
  }

})

test('a Main Bot\'s turn a member\'s answer opened is still checked: it changes the tracker itself (acceptance.js checks only what was handed out)', async (t) => {
  const { h, crew, shots, call, say, stopping } = await crewOf(t)
  await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'bot', role: 'reply', senderSessionId: h.rt.chatOf(crew.ids.Dev), exchangeId: 'e9' }, content: [{ type: 'text', text: '3 号线现场已调试完' }] } })
  await h.emit(crew.chat, { type: 'turn/start', data: { turn: 400 } })
  await call('write', { path: '进度表.xlsx', content: '...' })
  await say('已把进度表里 3 号线改成已完成。')
  await stopping()
  assert.equal(shots.length, 1)
  assert.match(shots[0].text, new RegExp(`Also checked for this kind of work \\(skip it when it does not fit this part\\): "${CHECK}"`))
})

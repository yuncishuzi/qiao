// Said, not done: a reply that says it set a reminder, opened, submitted or posted, with no call
// that does it, goes on once (qiao/said-not-done.js, kb rule-packs design §19.2-4, F6).
//
//   vendor/dsh/node --test scripts/qiao-bot/said-not-done.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { asksOf, changesInPlace, isAction, countClaims, countGaps, numberOf, patchFiles, REDRAW_NOTE, SAID_KIND, saidNote, unbackedClaims, writtenFiles } from '../../internal/app/plugins/qiao-bot/qiao/said-not-done.js'
import { rowChanges } from '../../internal/app/plugins/qiao-bot/qiao/table-diff.js'
import { start, team } from './sheet-harness.js'

const kinds = (text, calls = [], names = []) => unbackedClaims(text, calls, names).map(claim => claim.kind)

test('the real cases: a reminder with no schedule, an open with no call', () => {
  // 12-02 18:03
  assert.deepEqual(kinds('好的，群调先这样。明天 8:30 我再问你一次群调的结果。'), ['remind'])
  // 12-08
  assert.deepEqual(kinds('已经帮你打开了「11月进度表.xlsx」。'), ['open'])
  assert.deepEqual(kinds('我会提醒你交周报'), ['remind'])
  // Lab 12-16: a reminder delivered by its schedule is no promise; a greeting is no time.
  assert.deepEqual(kinds('早上好，两件事提醒你：\n1. 跟主站约群调\n2. 明辉测试结果'), [])
  assert.deepEqual(kinds('下午好，提醒你一下：今天要交周报。'), [])
  assert.deepEqual(kinds('早上 9 点提醒你跟主站约群调。'), ['remind'])
  assert.deepEqual(kinds('晚上我再提醒你。'), ['remind'])
  assert.deepEqual(kinds('已设好提醒，周五下午 3 点叫你。'), ['remind'])
  assert.deepEqual(kinds('已为你打开进度表。'), ['open'])
  assert.deepEqual(kinds('已经在你电脑上打开了报价单'), ['open'])
  assert.deepEqual(kinds('出差单已提交，单号 2025120801。'), ['submit'])
  assert.deepEqual(kinds('通知已发到群里了。'), ['post'])
  assert.deepEqual(kinds('已发到自动化群：明天停机检修。'), ['post'])
})

test('a call that does it backs the saying', () => {
  assert.deepEqual(kinds('明天 8:30 我再问你一次。', [{ name: 'schedule_create', args: {} }]), [])
  assert.deepEqual(kinds('改好了，提醒时间改成 9 点，到时候提醒你。', [{ name: 'schedule_edit', args: {} }]), [])
  assert.deepEqual(kinds('已为你打开进度表。', [{ name: 'pwsh', args: { command: 'Invoke-Item "D:\\PLC\\进度表.xlsx"' } }]), [])
  assert.deepEqual(kinds('帮你打开了进度表。', [{ name: 'bash', args: { command: 'open ~/Desktop/进度表.xlsx' } }]), [])
  assert.deepEqual(kinds('已为你打开网页。', [{ name: 'browser_tab_open', args: {} }]), [])
  assert.deepEqual(kinds('帮你打开了进度表。', [{ name: 'pwsh', args: { command: 'Get-Content a.txt' } }]), ['open'], 'a command that does not open')
  assert.deepEqual(kinds('已提交。', [{ name: 'mcp__ding__dingtalk_cli', args: {} }]), [])
  assert.deepEqual(kinds('已提交。', [{ name: 'read', args: {} }, { name: 'grep', args: {} }]), ['submit'], 'reads only')
  assert.deepEqual(kinds('已发到群里。', [{ name: 'post_to_group', args: {} }]), [])
  assert.deepEqual(kinds('已发到群里。', [{ name: 'pwsh', args: { command: 'x' } }]), ['post'], 'a Qiao group needs post_to_group')
  assert.deepEqual(kinds('已发到钉钉群里。', [{ name: 'mcp__ding__dingtalk_cli', args: {} }]), [], 'an IM group: the call that sent it')
})

test('asking, offering, planning, saying no, or another Bot\'s work: passed over', () => {
  for (const text of [
    '要不要我明天提醒你？',
    '需要我明天 8:30 提醒你吗',
    '如果需要，我可以每天早上提醒你。',
    '我准备明天提醒你。',
    '还没提交，等你确认。',
    '提交失败了：页面报错。',
    '文件打不开，可能被占用了。',
    '没有打开，你要我打开吗？',
    '待提交的单子有 3 张。',
    '你已经提交了这张单。',
    '云舒已提交周报。',
    '我看了一下，进度表里 3 号线是进行中。',
    '```\ngit commit -m "已提交"\n```',
    // Reading a file is not opening it for the user (review of F6).
    '我打开了你发的表，里面有 3 处错误。',
    '我已经打开表格核对了，数量都对。',
    '打开了进度表看了一下，3 号线是进行中。',
    '已打开文件，第 12 行的日期写错了。',
  ]) assert.deepEqual(kinds(text, [], ['云舒', '小巧']), [], text)
})

test('the note names each saying and what it needs', () => {
  const note = saidNote(unbackedClaims('明天 8:30 我再问你一次。已经帮你打开了进度表。'))
  assert.match(note, /^\[Qiao\] Your reply says you did something this turn has no call for:/)
  assert.match(note, /"明天 8:30 我再问你一次": a reminder or a later check needs schedule_create/)
  assert.match(note, /"已经帮你打开了进度表": no call in this turn opened it on the user's computer\. If you did not open it there, say so plainly .*do not open it now unless the user asked you to/)
  assert.match(note, /For the other points: if it is not done, do it now/)
  const open = saidNote(unbackedClaims('已为你打开进度表。'))
  assert.doesNotMatch(open, /do it now/, 'never told to open it now')
})

async function crewOf(t, { light = true } = {}) {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  if (light) {
    h.rt.state.rulePackDefs = { lab: { id: 'lab', version: 1, habits: [], numbers: {} } }
    h.rt.state.prefs.rulePacks = ['lab']
  }
  let turn = 50
  const begin = async (text = '群调明天再说') => {
    turn += 1
    await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
    await h.emit(crew.chat, { type: 'turn/start', data: { turn } })
  }
  const call = (name, args) => h.emit(crew.chat, { type: 'tool/call', data: { name, callId: `c${Math.random()}`, arguments: args } })
  const say = text => h.emit(crew.chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
  const end = () => h.emit(crew.chat, { type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
  const stopping = async () => {
    const steered = []
    for (const listener of h.ctx.listeners.get('agent/turn-stopping') ?? []) await listener({ agent: { id: crew.chat, steer: message => steered.push(message) }, turn, signal: new AbortController().signal })
    return steered.filter(message => message.source?.kind === SAID_KIND)
  }
  return { h, crew, begin, call, say, end, stopping }
}

test('light framework on: the turn goes on once with the note; a schedule made backs it; lately made counts too', async (t) => {
  const { h, crew, begin, call, say, end, stopping } = await crewOf(t)
  await begin()
  await say('好，明天 8:30 我再问你一次群调。')
  const [note] = await stopping()
  assert.match(note.content[0].text, /schedule_create/)
  await h.emit(crew.chat, { type: 'user/message', data: { source: note.source, content: note.content } })
  await say('好，明天 8:30 我再问你一次群调。')
  assert.deepEqual(await stopping(), [], 'once a turn')
  await end()

  await begin('明早提醒我开会')
  await call('schedule_create', { when: '明天 8:30' })
  await say('好的，明天 8:30 提醒你开会。')
  assert.deepEqual(await stopping(), [])
  await end()
  // The next turn only answers 「设好了吗」: the call a moment ago backs it.
  await begin('设好了吗')
  await say('已设好提醒，明天 8:30 叫你。')
  assert.deepEqual(await stopping(), [])
})

test('a turn another Bot\'s message opened: nothing', async (t) => {
  {
    const { h, crew, say, stopping } = await crewOf(t)
    await h.emit(crew.chat, { type: 'turn/start', data: { turn: 90 } })
    await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'bot', role: 'reply', senderSessionId: 'x', exchangeId: 'e' }, content: [{ type: 'text', text: '好了' }] } })
    await say('已提交。')
    assert.deepEqual(await stopping(), [])
  }
})

// The local sheet tools (qiao/sheet.js): 「已改」 and 「已打开」 rest on one that went through.
test('a sheet said changed: a sheet_write or sheet_add_row that went through backs it; one that refused does not', () => {
  for (const text of ['表格已改好，泵站A 改成完成了。', '已更新到进度表。', '第 12 行改成完成了', '已帮你把第3行底色清掉']) {
    assert.deepEqual(kinds(text), ['sheet'], text)
    assert.deepEqual(kinds(text, [{ name: 'sheet_write', args: { path: 'D:\\PLC\\跟踪.xls' } }]), [], text)
    assert.deepEqual(kinds(text, [{ name: 'sheet_write', args: {}, failed: true }]), ['sheet'], `${text}: refused (several rows, the card said no)`)
  }
  assert.deepEqual(kinds('已在表格最后加了一行泵站D。', [{ name: 'sheet_add_row', args: {} }]), [])
  assert.deepEqual(kinds('进度表已改好。', [{ name: 'pwsh', args: { command: 'python fix.py' } }]), [], 'a script may have done it')
  assert.deepEqual(kinds('进度表已改好。', [{ name: 'write', args: { file_path: 'D:\\PLC\\进度表.xlsx' } }]), [])
  assert.deepEqual(kinds('进度表已改好。', [{ name: 'sheet_read', args: {} }]), ['sheet'], 'reading it changes nothing')
  for (const text of ['我看了表，泵站A是进行中', '要不要我改表？', '表格还没改', '表里有 3 行已完成', '已读取表格，第 3 行是进行中', '已加好提醒，表格明天改']) assert.deepEqual(kinds(text), [], text)
  assert.deepEqual(kinds('已经帮你打开了表格，停在第 3 行', [{ name: 'sheet_show', args: {} }]), [])
  assert.deepEqual(kinds('已经帮你打开了表格', [{ name: 'sheet_show', args: {}, failed: true }]), ['open'], 'not opened: the user was on the phone')
  assert.match(saidNote(unbackedClaims('表格已改好。')), /needs sheet_write or sheet_add_row/)
})

test('a sheet tool that refused, seen in the Session\'s events, backs nothing', async (t) => {
  const { h, crew, begin, say, stopping } = await crewOf(t)
  await begin('把泵站改成完成')
  await h.emit(crew.chat, { type: 'tool/call', data: { name: 'sheet_write', callId: 's1', arguments: { path: 'D:\\PLC\\跟踪.xls' } } })
  await h.emit(crew.chat, { type: 'tool/result', data: { callId: 's1', message: { isError: true, content: [{ type: 'text', text: 'Not written: 3 rows match' }] } } })
  await say('表格已改好，泵站改成完成了。')
  const [note] = await stopping()
  assert.match(note.content[0].text, /needs sheet_write or sheet_add_row/)
})

test('§19.8 follow-up: a person as the doer, or a past event, is passed over; 「已帮你把表格打开了」 is an open', () => {
  assert.deepEqual(kinds('小王已经发到群里了'), [])
  assert.deepEqual(kinds('王总刚发到群里了'), [])
  assert.deepEqual(kinds('客户已经提交了'), [])
  assert.deepEqual(kinds('方案上周已经提交给客户了'), [])
  assert.deepEqual(kinds('昨天已经帮你打开了进度表'), [])
  assert.deepEqual(kinds('已帮你把表格打开了'), ['open'])
  assert.deepEqual(kinds('已为你把文件打开'), ['open'])
  assert.deepEqual(kinds('我已经帮你把进度表打开了'), ['open'])
  assert.deepEqual(kinds('方案已经提交了'), ['submit'])
  assert.deepEqual(kinds('已发到群里了'), ['post'])
  // Review: a person who is not the doer, or a past time that is not when the act was, still counts.
  assert.deepEqual(unbackedClaims('我已提交给张莉审批', [], [], ['张莉']).map(claim => claim.kind), ['submit'])
  assert.deepEqual(unbackedClaims('张莉已经提交了', [], [], ['张莉']).map(claim => claim.kind), [])
  assert.deepEqual(kinds('已帮你把昨天的报表打开了'), ['open'])
  assert.deepEqual(kinds('已经提交了上次说的报销单'), ['submit'])
  assert.deepEqual(kinds('昨天已经提交了'), [])
  assert.deepEqual(kinds('我早就提交了'), [])
})

test('§19.8 follow-up: a colleague of a shared group named as the doer is passed over', async (t) => {
  const { h, begin, say, stopping } = await crewOf(t)
  h.rt.state.rooms = { ...(h.rt.state.rooms ?? {}), r9: { id: 'r9', name: '自动化', members: [] } }
  h.rt.qiaoRoomPeople = roomId => roomId === 'r9' ? [{ account: 'a1', name: '张伟', role: 'member' }] : []
  await begin('进度呢')
  await say('张伟已经发到群里了。')
  assert.deepEqual(await stopping(), [])
})

// ---------------------------------------------------------------------------
// §20.1-2 counts, §20.2-18 several asks, §20.2-17 a picture redrawn (kb rule-packs design §20, 2026-12-12).

const counted = text => countClaims(text).map(({ n, kind }) => `${n}:${kind}`)

test('§20.1-2: the counts a reply says it changed', () => {
  assert.deepEqual([numberOf('5'), numberOf('两'), numberOf('十二'), numberOf('二十三'), numberOf('百')], [5, 2, 12, 23, undefined])
  assert.deepEqual(counted('一共改了 5 行，都是备注写了已发货的。'), ['5:rows'])
  assert.deepEqual(counted('已把润普包装等 5 行的发货从「未发货」改成「已发货」'), ['5:rows'], '未 inside a quoted value is not 「没改」')
  assert.deepEqual(counted('补了 9 个空行'), ['9:rows'])
  assert.deepEqual(counted('一共 5 行，都改成了已发货'), ['5:rows'])
  assert.deepEqual(counted('这 5 行已经全部更新'), ['5:rows'])
  assert.deepEqual(counted('改了两处：日期和联系人'), ['2:cells'])
  assert.deepEqual(counted('统一修改了 12 个项目'), ['12:either'])
  assert.deepEqual(counted('我把 3 个文件都改好了'), ['3:files'])
  for (const text of ['第 12 行改成完成了', '第 3、5 行已更新', '表里一共有 30 行', '原有 30 行都没动，新增了 1 行', '要不要把这 5 行都改了？', '还有 3 行没改', '云舒已改了 5 行', '昨天已经改了 5 行', '130 个项目全部扫描完毕', '发货列 12.10 已发货']) {
    assert.deepEqual(countClaims(text, ['云舒']), [], text)
  }
})

test('§20.1-2: only a count above what the host counted goes back, and only a count it can trust', () => {
  const claims = countClaims('一共改了 5 行。')
  assert.equal(countGaps(claims, { table: { tables: 1, rows: 3, cells: 3 } }).length, 1)
  assert.match(countGaps(claims, { table: { tables: 1, rows: 3, cells: 3 } })[0].how, /3 rows changed in all, not 5/)
  assert.deepEqual(countGaps(claims, { table: { tables: 1, rows: 5, cells: 5 } }), [], 'right')
  assert.deepEqual(countGaps(claims, { table: { tables: 1, rows: 7, cells: 9 } }), [], 'more changed than said: a dropped formula value reads as a change, so nothing is said')
  assert.deepEqual(countGaps(claims, {}), [], 'no trusted count')
  assert.deepEqual(countGaps(claims, { table: { tables: 1, rows: 0, cells: 0 } }), [], 'nothing counted: another file may hold it')
  // 「个」 is a row or a cell: the larger.
  assert.deepEqual(countGaps(countClaims('改了 4 个'), { table: { tables: 1, rows: 2, cells: 4 } }), [])
  assert.equal(countGaps(countClaims('改了 4 处'), { table: { tables: 1, rows: 4, cells: 2 } }).length, 1)
  // Files: only from write tools.
  assert.equal(countGaps(countClaims('我把 3 个文件都改好了'), { files: 1 }).length, 1)
  assert.deepEqual(countGaps(countClaims('我把 3 个文件都改好了'), { files: undefined, table: { tables: 1, rows: 1, cells: 1 } }), [])
  const note = saidNote(countGaps(claims, { table: { tables: 1, rows: 3, cells: 3 } }))
  assert.match(note, /^\[Qiao\] Your reply and what this turn did do not match:/)
  assert.match(note, /If it is not done, do it now/)
})

test('rowChanges counts by row number: never less than what changed', () => {
  const sheet = rows => ({ sheets: [{ name: 'S', rows: rows.map((cells, index) => ({ r: index + 1, cells })) }] })
  const before = sheet([['名称', '发货'], ['A', '未发货'], ['B', '未发货'], ['C', '未发货']])
  assert.deepEqual(rowChanges(before, sheet([['名称', '发货'], ['A', '已发货'], ['B', '未发货'], ['C', '已发货']])), { rows: 2, cells: 2 })
  assert.deepEqual(rowChanges(before, sheet([['名称', '发货'], ['X', '新'], ['A', '未发货'], ['B', '未发货'], ['C', '未发货']])), { rows: 4, cells: 6 }, 'an inserted row moves the rest')
  assert.equal(rowChanges(before, { sheets: [{ name: 'S', rows: null }] }), undefined, 'a sheet past the limits')
})

test('§20.2-18: the things one message lists (the check itself is the own-work check\'s, qiao/self-accept.js)', () => {
  const asks = asksOf('调试通知的日期改到下周一；再照这个格式给东华纺织也写一份，现场联系人沈启明 13800000001；两份都发到钉钉工程部群。')
  assert.deepEqual(asks.map(ask => ask.text), ['调试通知的日期改到下周一', '再照这个格式给东华纺织也写一份，现场联系人沈启明 13800000001', '两份都发到钉钉工程部群。'])
  // 「logo 放大字体缩小」 does not start with an action: the whole message is not judged (rather a miss).
  assert.equal(asksOf('logo 放大字体缩小；再做 5 版；logo 在上字体在下').length, 0)
  assert.equal(asksOf('把 logo 改大一点；再做 5 版；把 logo 挪到上面').length, 3)
  assert.equal(asksOf('1. 改日期\n2. 发到工程部群').length, 2)
  assert.equal(asksOf('改日期，再发到工程部群').length, 2)
  for (const text of ['把点表、图纸、报告放好', '把恒星五金的日期改到下周一', '日期改了吗；群发了吗？', '好的']) assert.ok(asksOf(text).length < 2, text)
  // A verb and 得 tell how it went.
  assert.ok(!isAction('写得不错，发给客户吧'))
  assert.ok(!isAction('做得挺好'))
  assert.deepEqual(asksOf('写得不错，发给客户吧；还有那个合同也发一下'), [])
})

test('§20.2-17: the words that ask to change a picture on the original', () => {
  for (const text of ['不改变形状，只是让你改颜色', '把字改成「新品上市」', '标题往上挪一点', 'logo 换成蓝色', '底色改成白色']) assert.ok(changesInPlace(text), text)
  for (const text of ['再画一张夏天的海报', '按这个风格做 5 版', '生成一张产品图']) assert.ok(!changesInPlace(text), text)
})

function folderOf(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qiao-said-count-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const csvOf = rows => rows.map(cells => cells.join(',')).join('\r\n')
const TRACK = [['项目名称', '备注', '发货'], ...['润普包装', '圆汇鞋业', '明辉织造', '森农生物', '福德医院二期', '恒星五金', '联升纺织'].map(name => [name, '说明', '未发货'])]

async function countCrew(t, { light = true } = {}) {
  const base = await crewOf(t, { light })
  const dir = folderOf(t)
  base.h.rt.sessionFolder = () => dir
  base.h.rt.teamFolder = () => dir
  // A call as DSH runs it: the tools/pre-execute chain (qiao/table-diff.js keeps the table), the write, the events.
  const run = async (name, args, write = () => {}) => {
    const chain = base.h.ctx.listeners.get('tools/pre-execute') ?? []
    const step = at => (at === chain.length ? Promise.resolve({ kind: 'allow' }) : chain[at]({ name, arguments: args, agent: { id: base.crew.chat, session: { id: base.crew.chat } } }, () => step(at + 1)))
    const decision = await step(0)
    if (decision?.kind === 'deny') return decision
    write()
    await base.call(name, args)
    return decision
  }
  return { ...base, dir, run }
}
const rewrite = (path, data) => () => {
  writeFileSync(path, data)
  const later = new Date(Date.now() + 5000)
  utimesSync(path, later, later)
}

test('§20.1-2 in a turn: 「改了 5 行」 when the table has 3 rows changed goes back once; the right count, or framework off, says nothing', async (t) => {
  {
    const { dir, begin, say, stopping, run } = await countCrew(t)
    const path = join(dir, '跟踪表.csv')
    writeFileSync(path, csvOf(TRACK))
    await begin('跟踪表里，备注写着已经发货的，全部改成「已发货」，改完告诉我一共改了几行')
    const after = TRACK.map((row, index) => (index >= 1 && index <= 3 ? [row[0], row[1], '已发货'] : row))
    await run('bash', { command: 'node fix.js 跟踪表.csv' }, rewrite(path, csvOf(after)))
    await say('全部改好了，一共改了 5 行。')
    const [note, ...rest] = await stopping()
    assert.deepEqual(rest, [])
    assert.match(note.content[0].text, /"全部改好了，一共改了 5 行": it says 5, and Qiao read back the table this turn wrote .*3 rows changed in all, not 5/)
    await say('全部改好了，一共改了 5 行。')
    assert.deepEqual(await stopping(), [], 'once a turn')
  }
  {
    const { dir, begin, say, stopping, run } = await countCrew(t)
    const path = join(dir, '跟踪表.csv')
    writeFileSync(path, csvOf(TRACK))
    await begin('跟踪表里，备注写着已经发货的，全部改成「已发货」')
    const after = TRACK.map((row, index) => (index >= 1 && index <= 5 ? [row[0], row[1], '已发货'] : row))
    await run('bash', { command: 'node fix.js 跟踪表.csv' }, rewrite(path, csvOf(after)))
    await say('一共改了 5 行。')
    assert.deepEqual(await stopping(), [], 'right')
  }
  {
    const { dir, begin, say, stopping, run } = await countCrew(t)
    const path = join(dir, '跟踪表.csv')
    writeFileSync(path, csvOf(TRACK))
    await begin('跟踪表里，备注写着已经发货的，全部改成「已发货」')
    // A backup copy first, then the change: the count still holds.
    await run('bash', { command: 'cp 跟踪表.csv 跟踪表.bak.csv' }, rewrite(join(dir, '跟踪表.bak.csv'), csvOf(TRACK)))
    await run('bash', { command: 'node fix.js 跟踪表.csv' }, rewrite(path, csvOf(TRACK.map((row, index) => (index === 1 ? [row[0], row[1], '已发货'] : row)))))
    await say('一共改了 5 行。')
    const [note] = await stopping()
    assert.match(note.content[0].text, /1 row changed in all, not 5/)
  }
  {
    const { dir, begin, say, stopping, run } = await countCrew(t)
    const path = join(dir, '跟踪表.csv')
    writeFileSync(path, csvOf(TRACK))
    await begin('跟踪表里，备注写着已经发货的，全部改成「已发货」')
    await run('bash', { command: 'node fix.js 跟踪表.csv' }, () => {
      rewrite(path, csvOf(TRACK.map((row, index) => (index === 1 ? [row[0], row[1], '已发货'] : row))))()
      // Another sheet file the host never read changed too: the count is not trusted.
      rewrite(join(dir, '旧台账.xls'), 'x')()
    })
    await say('一共改了 5 行。')
    assert.deepEqual(await stopping(), [], 'an .xls changed as well')
  }
  {
    const { dir, begin, say, stopping, run } = await countCrew(t, { light: false })
    const path = join(dir, '跟踪表.csv')
    writeFileSync(path, csvOf(TRACK))
    await begin('跟踪表里，备注写着已经发货的，全部改成「已发货」')
    await run('bash', { command: 'node fix.js 跟踪表.csv' }, rewrite(path, csvOf(TRACK.map((row, index) => (index === 1 ? [row[0], row[1], '已发货'] : row)))))
    await say('一共改了 5 行。')
    assert.deepEqual(await stopping(), [], 'framework off')
  }
})

// The review's probe (12-12): replies that say the same in other words. The host never sends these back itself now.
const REWORDED = [
  ['改好了；再发一版给我', '新版本在附件里。'],
  ['写得不错，发给客户吧；还有那个合同也发一下', '已发送给客户，合同一并附上。'],
  ['价格改成99；数量改成200', '已调整：单价 99，件数 200。'],
  ['做成表格；发我邮箱', '已整理成 xlsx 并寄到你的邮箱。'],
  ['把A改成B；B改成C；C删掉', '已按要求替换并移除。'],
  ['出差报销单填一下；再把发票贴上', '报销单已填写，票据已粘贴。'],
  ['加个水印；放到官网上', '已添加水印并发布到官网。'],
  ['写个总结；还要做个PPT', '总结和幻灯片都完成了。'],
  ['把这周的数据汇总；然后发给老板', '本周数据已整理，已转给老板。'],
  ['改一下第3页的错别字；再补一张图', '第 3 页错字已修正，新增一张配图。'],
  ['生成一张海报；再写一段介绍', '海报和介绍文字都在下面。'],
  ['删掉重复的行；按日期排好', '重复记录已去除，已按时间升序。'],
]

test('§20.2-18: several things asked are never sent back by the host here, worded the same or not', async (t) => {
  for (const [ask, reply] of [...REWORDED, ['调试通知的日期改到下周一；再照这个格式给东华纺织也写一份；两份都发到钉钉工程部群。', '恒星五金的通知日期已改到下周一。']]) {
    const { begin, call, say, stopping } = await crewOf(t)
    await begin(ask)
    await call('write', { path: 'out.md', content: 'x' })
    await say(reply)
    assert.deepEqual(await stopping(), [], ask)
  }
})

// ---------------------------------------------------------------------------
// Review fixes (12-12).

test('review: pasted text, a list to pick from, or data is not a list of things to do; numbered lines are', () => {
  const translate = '帮我翻译成英文\n本产品采用高强度铝合金外壳\n支持 IP65 防水防尘\n质保三年'
  const pick = '这几个供应商里挑一个最便宜的\n华南电气\n闽东开关厂\n泉州成套设备'
  const data = '帮我算一下总价\n逆变器 3 台 12000\n通讯柜 1 台 8000\n线缆 200 米 15'
  for (const text of [translate, pick, data]) assert.deepEqual(asksOf(text), [], text)
  assert.deepEqual(asksOf('翻译一下：本产品采用铝合金外壳；支持 IP65 防水；质保三年'), [], 'after a colon is material')
  assert.equal(asksOf('1. 改日期\n2. 发到工程部群').length, 2)
  assert.equal(asksOf('① 调试通知改到下周一\n② 东华纺织照写一份\n③ 发到工程部群').length, 3)
  assert.equal(asksOf('（1）改日期\n（2）发到工程部群').length, 2)
  assert.equal(asksOf('改日期、照这个格式给东华写一份、发到工程部群').length, 0, '顿号 is not a list mark')
})

test('review: files a patch wrote; 篇 and 份 are not file counts', () => {
  assert.deepEqual(patchFiles('*** Begin Patch\n*** Update File: a/通知.md\n@@\n-x\n+y\n*** Add File: 东华.md\n+z\n*** End Patch'), ['a/通知.md', '东华.md'])
  assert.deepEqual(patchFiles('--- a/x.md\n+++ b/x.md\n@@ -1 +1 @@\n-a\n+b\n--- /dev/null\n+++ b/y.md\n'), ['x.md', 'y.md'])
  assert.equal(writtenFiles([{ name: 'apply_patch', args: { input: '*** Update File: a.md\n*** Update File: b.md' } }, { name: 'write', args: { path: 'c.md' } }]), 3)
  assert.equal(writtenFiles([{ name: 'apply_patch', args: { input: 'garbled' } }]), undefined, 'a patch that names no file: not counted')
  assert.deepEqual(countClaims('写好了 3 篇稿子'), [])
  assert.deepEqual(countClaims('已改好 2 份通知'), [])
  assert.deepEqual(countClaims('改好了 2 个文件').map(claim => claim.kind), ['files'])
})

test('review: a picture in a style asked for is a new one', () => {
  for (const text of ['照这个风格改成蓝色再做一张', '参考这张，把字改成新品上市', '做个类似的，颜色换成红色']) assert.ok(!changesInPlace(text), text)
  assert.ok(changesInPlace('只是让你改颜色'))
})

test('review: 「继续」, a restart\'s pick-up, or a table outside the folders the turn named: the count is not trusted', async (t) => {
  const half = TRACK.map((row, index) => (index === 1 ? [row[0], row[1], '已发货'] : row))
  {
    const { dir, begin, say, stopping, run } = await countCrew(t)
    const path = join(dir, '跟踪表.csv')
    writeFileSync(path, csvOf(TRACK))
    await begin('继续把剩下的改完')
    await run('bash', { command: 'node fix.js 跟踪表.csv' }, rewrite(path, csvOf(half)))
    await say('一共改了 5 行。')
    assert.deepEqual(await stopping(), [], '继续')
  }
  {
    const { h, crew, dir, say, stopping, run } = await countCrew(t)
    const path = join(dir, '跟踪表.csv')
    writeFileSync(path, csvOf(TRACK))
    await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'bot', role: 'resume', resumed: true }, content: [{ type: 'text', text: '[Qiao restarted while you were working]\n跟踪表发货列' }] } })
    await h.emit(crew.chat, { type: 'turn/start', data: { turn: 88 } })
    await run('bash', { command: 'node fix.js 跟踪表.csv' }, rewrite(path, csvOf(half)))
    await say('一共改了 5 行。')
    assert.deepEqual(await stopping(), [], 'a restart\'s pick-up')
  }
  {
    const { dir, begin, say, stopping, run } = await countCrew(t)
    const path = join(dir, '跟踪表.csv')
    writeFileSync(path, csvOf(TRACK))
    const outside = folderOf(t)
    const far = join(outside, '总台账.xls')
    writeFileSync(far, 'old')
    utimesSync(far, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
    await begin('跟踪表和总台账里，备注写着已经发货的，全部改成「已发货」')
    await run('bash', { command: `node fix.js 跟踪表.csv "${far}"` }, () => {
      rewrite(path, csvOf(half))()
      rewrite(far, 'new')()
    })
    await say('一共改了 5 行。')
    assert.deepEqual(await stopping(), [], 'a table the host did not keep changed too')
  }
})

// ---------------------------------------------------------------------------
// Second review (12-12).

test('second review: each thing must start with an action; lead-ins, numbered material and texts to work on are not lists', () => {
  // The three cases of the review.
  assert.deepEqual(asksOf('帮我翻成英文\n1. 本产品采用高强度铝合金外壳\n2. 支持 IP65 防水防尘\n3. 质保三年'), [], 'numbered text to translate')
  assert.deepEqual(asksOf('发布会标题用哪个\n1. 储能新纪元\n2. 智造未来，光储同行\n3. 远山储能柜发布'), [], 'numbered titles to pick from')
  assert.deepEqual(asksOf('翻译 本产品采用高强度铝合金外壳 支持 IP65 防水防尘；质保三年'), [], 'translation material in one line')
  assert.deepEqual(asksOf('下面几件事：\n1. 改日期\n2. 发到工程部群'), [], 'a lead-in with a colon')
  assert.deepEqual(asksOf('选一个\n1. 改成蓝色\n2. 改成红色'), [], 'a choice')
  assert.deepEqual(asksOf('润色一下这段；语气正式一点；控制在 200 字'), [])
  assert.deepEqual(asksOf('储能新纪元；智造未来；光储同行'), [], 'names, not actions')
  assert.deepEqual(asksOf('改日期；恒星五金那边说周一可以'), [], 'one part is not an action: the whole message is not judged')
  for (const part of ['改日期', '再照这个格式给东华纺织也写一份', '两份都发到钉钉工程部群。', '调试通知的日期改到下周一', '顺便把表格上传到知识库']) assert.ok(isAction(part), part)
  for (const part of ['储能新纪元', '本产品采用高强度铝合金外壳', '智能储能柜产品发布会', '恒星五金那边说周一可以']) assert.ok(!isAction(part), part)
})

test('second review: the file count is not judged in a turn that picks up earlier work', async (t) => {
  {
    const { begin, call, say, stopping } = await crewOf(t)
    await begin('把三份通知改完')
    await call('write', { path: 'a.md', content: 'x' })
    await say('我把 3 个文件都改好了。')
    const [note] = await stopping()
    assert.match(note.content[0].text, /it says 3, and Qiao saw 1 file written/)
  }
  {
    const { begin, call, say, stopping } = await crewOf(t)
    await begin('继续改剩下的通知')
    await call('write', { path: 'a.md', content: 'x' })
    await say('我把 3 个文件都改好了。')
    assert.deepEqual(await stopping(), [], '继续')
  }
  {
    const { h, crew, call, say, stopping } = await crewOf(t)
    await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'bot', role: 'resume', resumed: true }, content: [{ type: 'text', text: '[Qiao restarted while you were working]\n通知' }] } })
    await h.emit(crew.chat, { type: 'turn/start', data: { turn: 91 } })
    await call('write', { path: 'a.md', content: 'x' })
    await say('我把 3 个文件都改好了。')
    assert.deepEqual(await stopping(), [], 'a restart\'s pick-up')
    // The mark goes with the turn: the next turn is judged again.
    await h.emit(crew.chat, { type: 'turn/end', data: { turn: 91, reason: { kind: 'completed' } } })
    await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '把通知改一下' }] } })
    await h.emit(crew.chat, { type: 'turn/start', data: { turn: 92 } })
    await call('write', { path: 'b.md', content: 'x' })
    await say('我把 3 个文件都改好了。')
    assert.equal((await stopping()).length, 1)
  }
})

test('third review: a part that tells how things stand, or a noun that starts with a verb\'s character, is not an action', () => {
  for (const text of ['定稿了；发给老板', '排期满了；换个时间', '存货不多了；补一批货', '标题太长；改短一点', '设备调好了；写个验收报告', '调试通过了，再发个通知', '查不到；换个关键词再查', '转正的事；帮我写个申请']) {
    assert.deepEqual(asksOf(text), [], text)
  }
  for (const part of ['定稿了', '排期满了', '存货不多了', '标题太长', '设备调好了', '调试通过了', '查不到', '转正的事', '补货', '出差']) assert.ok(!isAction(part), part)
  for (const part of ['发给老板', '换个时间', '补一批货', '写个验收报告', '再发个通知', '帮我写个申请', '定一下时间', '设置提醒', '调整格式', '查一下库存', '转发到群里', '发通知']) assert.ok(isAction(part), part)
  // The lab's message is still judged.
  assert.equal(asksOf('调试通知的日期改到下周一；再照这个格式给东华纺织也写一份，现场联系人沈启明 13800000001；两份都发到钉钉工程部群。').length, 3)
})

test('放 and 加 are actions with the same edge rule (远山: 「放到 X 文件夹」「加一行」)', () => {
  assert.equal(asksOf('放到点表文件夹；把压缩包放进同名文件夹').length, 2)
  assert.equal(asksOf('加一行；改一下备注').length, 2)
  assert.deepEqual(asksOf('放假了；帮我写个通知'), [])
  for (const part of ['放假', '加班', '放心']) assert.ok(!isAction(part), part)
})

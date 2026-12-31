// The rows a turn's write lost in a table (qiao/table-diff.js, lab 12-11): the host keeps a table before a Bot's
// first write to it in a turn and compares the original rows when the turn is about to end.
//
//   vendor/dsh/node --test scripts/qiao-bot/table-diff.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { SELF_ACCEPT_KIND } from '../../internal/app/plugins/qiao-bot/qiao/self-accept.js'
import { commandTables, csvRows, readTable, sheetRows, tableDiff } from '../../internal/app/plugins/qiao-bot/qiao/table-diff.js'
import { writeZip } from './office/src/zip.js'
import { start, team } from './sheet-harness.js'

const HEADER = ['序号', '项目名称', '负责人', '状态']
const PROJECTS = Array.from({ length: 30 }, (_, index) => [index + 1, index === 29 ? '西山新城光伏' : `项目${String.fromCharCode(0x4e00 + index * 7)}${index}号`, `人${index}`, '进行中'])

const ref = (row, col) => `${String.fromCharCode(64 + col)}${row}`
const esc = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;')
/** An .xlsx as Excel writes it: a title row, the header, the rows; text in shared strings (inline for `inline`). */
function xlsx(rows, { title = '自动化项目流程跟踪表', inline = false, sheets, header = HEADER } = {}) {
  const shared = []
  const sheetXml = (body) => {
    const all = title === undefined ? body : [[title], ...body]
    const xmlRows = all.map((cells, index) => `<row r="${index + 1}">${cells.map((value, col) => {
      const at = ref(index + 1, col + 1)
      if (typeof value === 'number') return `<c r="${at}"><v>${value}</v></c>`
      // A formula, with its cached value or (as openpyxl saves it) without.
      if (typeof value === 'object') return `<c r="${at}"><f>${value.f}</f>${value.v === undefined ? '' : `<v>${value.v}</v>`}</c>`
      if (inline) return `<c r="${at}" t="inlineStr"><is><t>${esc(value)}</t></is></c>`
      let n = shared.indexOf(value)
      if (n === -1) n = shared.push(value) - 1
      return `<c r="${at}" t="s"><v>${n}</v></c>`
    }).join('')}</row>`).join('')
    return `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="4"/></cols><sheetData>${xmlRows}</sheetData></worksheet>`
  }
  const list = sheets ?? [{ name: 'Sheet1', rows }]
  const parts = list.map((sheet, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data: Buffer.from(sheetXml([header, ...sheet.rows])) }))
  return writeZip([
    { name: '[Content_Types].xml', data: Buffer.from('<Types/>') },
    { name: 'xl/workbook.xml', data: Buffer.from(`<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${list.map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')}</sheets></workbook>`) },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(`<Relationships>${list.map((_, index) => `<Relationship Id="rId${index + 1}" Type="x/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')}</Relationships>`) },
    ...parts,
    { name: 'xl/sharedStrings.xml', data: Buffer.from(`<sst>${shared.map(text => `<si><t>${esc(text)}</t></si>`).join('')}</sst>`) },
  ])
}
const csv = rows => [HEADER, ...rows].map(cells => cells.map(value => (/[",\n]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : value)).join(',')).join('\r\n')

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'qiao-table-diff-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
async function both(t, before, after, words = {}, kind = 'xlsx') {
  const dir = folder(t)
  const a = join(dir, `a.${kind}`)
  const b = join(dir, `b.${kind}`)
  writeFileSync(a, kind === 'csv' ? csv(before) : xlsx(before))
  writeFileSync(b, kind === 'csv' ? csv(after) : xlsx(after))
  return tableDiff(await readTable(a), await readTable(b), words)
}
const ADD = [31, '东州乐居宜家具', '张三', '待启动']

test('reading: shared strings, inline strings, numbers, a title row; a CSV with quotes', async (t) => {
  const dir = folder(t)
  writeFileSync(join(dir, 'a.xlsx'), xlsx(PROJECTS.slice(0, 2)))
  writeFileSync(join(dir, 'b.xlsx'), xlsx(PROJECTS.slice(0, 2), { inline: true }))
  for (const name of ['a.xlsx', 'b.xlsx']) {
    const { sheets: [sheet] } = await readTable(join(dir, name))
    assert.equal(sheet.name, 'Sheet1')
    assert.deepEqual(sheet.rows.map(row => [row.r, ...row.cells]), [[1, '自动化项目流程跟踪表'], [2, ...HEADER], [3, '1', PROJECTS[0][1], '人0', '进行中'], [4, '2', PROJECTS[1][1], '人1', '进行中']])
  }
  const [row] = sheetRows('<sheetData><row r="2"><c r="B2" t="s"><v>0</v></c><c r="D2" t="b"><v>1</v></c></row></sheetData>', ['a&amp;b'].map(text => text.replace('&amp;', '&')))
  assert.deepEqual([row.r, row.cells[1], row.cells[3], row.cells.length], [2, 'a&b', 'TRUE', 4])
  assert.deepEqual(csvRows('\uFEFFa,"b,""c"""\r\n1,2\n').map(row => row.cells), [['a', 'b,"c"'], ['1', '2']])
  assert.deepEqual(commandTables('cd /w && node -e "XLSX.readFile(\'自动化项目流程跟踪表.xlsx\')" && python x.py /tmp/out.csv D:\\PLC\\进度.xlsm'), ['自动化项目流程跟踪表.xlsx', '/tmp/out.csv', 'D:\\PLC\\进度.xlsm'])
  // Past the deadline: not read.
  assert.equal(await readTable(join(dir, 'a.xlsx'), AbortSignal.abort()), undefined)
})

test('a new row written over the last one: said, with what the row holds now (lab 12-11)', async (t) => {
  const after = [...PROJECTS.slice(0, 29), ADD]
  const lines = await both(t, PROJECTS, after, { user: '在跟踪表里新增一个项目：东州乐居宜家具，负责人张三', all: '' })
  // Row 32 on the sheet: a title row and the header come first.
  assert.deepEqual(lines, ['原有的「西山新城光伏」那一行不见了：第 32 行现在是「东州乐居宜家具」。'])
})

test('a row added at the end or put in between, cells changed, rows in another order: nothing said', async (t) => {
  assert.deepEqual(await both(t, PROJECTS, [...PROJECTS, [31, ...ADD.slice(1)]], { user: '新增东州乐居宜家具' }), [])
  assert.deepEqual(await both(t, PROJECTS, [...PROJECTS.slice(0, 10), ADD, ...PROJECTS.slice(10)], { user: '在第 10 个后面加东州乐居宜家具' }), [])
  assert.deepEqual(await both(t, PROJECTS, [...PROJECTS, ADD], {}, 'csv'), [])
  // Cells, even many, are not compared.
  const all = PROJECTS.map(row => [...row.slice(0, 2), '某人', '已完成'])
  assert.deepEqual(await both(t, PROJECTS, all, { user: '更新一下' }), [])
  // Another order (a sort) is not said.
  const swapped = [...PROJECTS]
  ;[swapped[3], swapped[8]] = [swapped[8], swapped[3]]
  assert.deepEqual(await both(t, PROJECTS, swapped, { user: '更新一下' }), [])
})

test('a formula column saved without its cached values, text dates saved as serial numbers: nothing said', async (t) => {
  const dir = folder(t)
  const header = [...HEADER, '截止日期', '合计']
  const rows = (date, cached) => PROJECTS.map((row, index) => [...row, date(index), { f: `A${index + 3}*2`, v: cached ? (index + 1) * 2 : undefined }])
  writeFileSync(join(dir, 'a.xlsx'), xlsx(rows(index => `2026-12-${String(index + 1).padStart(2, '0')}`, true), { header }))
  writeFileSync(join(dir, 'b.xlsx'), xlsx([...rows(index => 46356 + index, false), [...ADD, 46400, { f: 'A33*2' }]], { header }))
  const after = await readTable(join(dir, 'b.xlsx'))
  assert.equal(after.sheets[0].rows[2].cells[5], '', 'the formula reads back empty')
  assert.deepEqual(tableDiff(await readTable(join(dir, 'a.xlsx')), after, { user: '新增东州乐居宜家具' }), [])
})

const ADD2 = [32, '宁德会展中心', '李四', '待启动']

test('two rows written over in place: said; three, or deleted, or a rename or mark: nothing', async (t) => {
  const two = PROJECTS.map((row, index) => (index === 28 ? ADD2 : index === 29 ? ADD : row))
  assert.deepEqual(await both(t, PROJECTS, two, { user: '新增两个项目' }), [`原有的「${PROJECTS[28][1]}」那一行不见了：第 31 行现在是「宁德会展中心」。`, '原有的「西山新城光伏」那一行不见了：第 32 行现在是「东州乐居宜家具」。'])
  const three = PROJECTS.map((row, index) => (index === 27 ? [28, '新项目甲', '', ''] : index === 28 ? ADD2 : index === 29 ? ADD : row))
  assert.deepEqual(await both(t, PROJECTS, three, { user: '新增三个项目' }), [], 'three gone')
  // Rows deleted: fewer rows with no new name in their place.
  const without = PROJECTS.filter((_, index) => index !== 4)
  assert.deepEqual(await both(t, PROJECTS, without, { user: '更新一下状态' }), [])
  assert.deepEqual(await both(t, PROJECTS, PROJECTS.filter((_, index) => index < 3 || index > 5), { user: '更新一下状态' }), [], 'three deleted')
  assert.deepEqual(await both(t, PROJECTS, without, {}, 'csv'), [])
  // A new name written over one, in another order besides: nothing.
  const moved = [...PROJECTS.slice(0, 29), ADD]
  ;[moved[3], moved[8]] = [moved[8], moved[3]]
  assert.deepEqual(await both(t, PROJECTS, moved, { user: '新增一个项目' }), [])
  // A mark on the name, a longer name: a rename, not said.
  const marked = PROJECTS.map(row => (row[1] === '西山新城光伏' ? [row[0], '西山新城光伏（已完成）', ...row.slice(2)] : row))
  assert.deepEqual(await both(t, PROJECTS, marked, { user: '看一下' }), [])
  const short = PROJECTS.map(row => (row[1] === '西山新城光伏' ? [row[0], '龙岩新罗', ...row.slice(2)] : row))
  assert.deepEqual(await both(t, PROJECTS, short, { user: '看一下' }), [])
})

test('words to delete, keep only, filter, clean up or rename in the user\'s message: nothing for the table', async (t) => {
  const over = [...PROJECTS.slice(0, 29), ADD]
  assert.equal((await both(t, PROJECTS, over, { user: '新增东州乐居宜家具' })).length, 1)
  for (const user of ['把已取消的删掉', '清理一下表里的重复项', '只保留进行中的项目', '筛选出福建的项目', '更新这张表', '把西山新城光伏替换成东州乐居宜家具', '把 A 改名为 B', 'rename it', '新增东州乐居宜家具，去掉备注']) {
    assert.deepEqual(await both(t, PROJECTS, over, { user }), [], user)
  }
})

test('a name fixed or made whole, a rename with an add, no word to add: nothing; only the last rows count', async (t) => {
  const at = (index, name) => PROJECTS.map((row, i) => (i === index ? [row[0], name, ...row.slice(2)] : row))
  // A typo fixed, a full name: in the middle, whatever the words.
  assert.deepEqual(await both(t, PROJECTS, at(10, '福州地铁三号线'), { user: '新增一个项目' }), [])
  assert.deepEqual(await both(t, PROJECTS, at(10, '福建省福州市地铁三号线工程'), { user: '新增一个项目' }), [])
  // On the last row: the words say fix or unify.
  for (const user of ['把最后一行的错别字改一下', '项目名称统一用全称', '更正一下龙岩那行的名称', '龙岩那行应该是龙岩新罗风电']) {
    assert.deepEqual(await both(t, PROJECTS, at(29, '龙岩新罗风电'), { user }), [], user)
  }
  // An add and a rename in the same words.
  assert.deepEqual(await both(t, PROJECTS, at(29, '龙岩光伏电站'), { user: '新增东州乐居宜家具，并把西山新城光伏改成龙岩光伏电站' }), [])
  // No word to add.
  assert.deepEqual(await both(t, PROJECTS, [...PROJECTS.slice(0, 29), ADD], { user: '看一下跟踪表' }), [])
  // The second last written over, the last kept: not the lab's case.
  assert.deepEqual(await both(t, PROJECTS, PROJECTS.map((row, i) => (i === 28 ? ADD : row)), { user: '新增一个项目' }), [])
})

test('names read back empty, a formula name column, a sheet rewritten whole, another encoding: nothing', async (t) => {
  const over = [...PROJECTS.slice(0, 29), ADD]
  // Names read back empty on two rows (beside the row written over).
  const blank = over.map((row, index) => (index === 3 || index === 5 ? [row[0], '', ...row.slice(2)] : row))
  assert.deepEqual(await both(t, PROJECTS, blank, { user: '新增一个项目' }), [])
  // A summary sheet whose name column is a formula: openpyxl saves it without the cached values.
  const dir = folder(t)
  const sum = cached => PROJECTS.map((row, index) => [row[0], { f: `跟踪表!B${index + 3}`, v: cached ? `"${row[1]}"` : undefined }, row[2], row[3]])
  writeFileSync(join(dir, 'a.xlsx'), xlsx(sum(true).map(row => [row[0], row[1].v.slice(1, -1), row[2], row[3]])))
  writeFileSync(join(dir, 'b.xlsx'), xlsx([...sum(false).slice(0, 29), ADD]))
  assert.deepEqual(tableDiff(await readTable(join(dir, 'a.xlsx')), await readTable(join(dir, 'b.xlsx')), { user: '新增一个项目' }), [])
  // Rewritten whole: no original name reads back.
  const rewritten = PROJECTS.map((row, index) => [row[0], `新名单${index}号项目`, ...row.slice(2)])
  assert.deepEqual(await both(t, PROJECTS, rewritten, { user: '新增一个项目' }), [])
  // Another encoding: the CSV saved as UTF-16 reads back as something else.
  writeFileSync(join(dir, 'a.csv'), csv(PROJECTS))
  writeFileSync(join(dir, 'b.csv'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(csv(over), 'utf16le')]))
  assert.deepEqual(tableDiff(await readTable(join(dir, 'a.csv')), await readTable(join(dir, 'b.csv')) ?? { sheets: [] }, { user: '新增一个项目' }), [])
})

test('a sheet with no name column, a file that cannot be read: nothing', async (t) => {
  const dir = folder(t)
  writeFileSync(join(dir, 'bad.xlsx'), 'not a zip')
  writeFileSync(join(dir, 'old.xls'), xlsx(PROJECTS))
  assert.equal(await readTable(join(dir, 'bad.xlsx')), undefined)
  assert.equal(await readTable(join(dir, 'old.xls')), undefined)
  const numbers = { sheets: [{ name: '', rows: [{ r: 1, cells: ['a', 'b'] }, { r: 2, cells: ['1', '2'] }] }] }
  assert.deepEqual(tableDiff(numbers, { sheets: [{ name: '', rows: [{ r: 1, cells: ['a', 'b'] }] }] }), [])
})

// ---------------------------------------------------------------------------
// In the host: kept before the first write, said once through the own-work check's note.

const LAB = { id: 'lab', version: 1, habits: [], numbers: {}, checks: [{ when: ['进度表'], text: '改表按名称找行' }] }

async function crewOf(t, { light = true } = {}) {
  const h = start()
  t.after(() => h.stop())
  const crew = await team(h)
  if (light) {
    h.rt.state.rulePackDefs = { lab: LAB }
    h.rt.state.prefs.rulePacks = ['lab']
  }
  const dir = folder(t)
  h.rt.sessionFolder = () => dir
  const shots = []
  h.rt.qiaoAcceptShot = async (request) => {
    shots.push(request)
    return { reply: '{"rows":[{"id":"P1","verdict":"met","missing":"","line":"ok"}]}', model: 'x/y' }
  }
  h.rt.qiaoSelfAcceptDisk = async () => []
  h.rt.qiaoSelfAcceptScan = async () => []
  let turn = 40
  const begin = async (text, chat = crew.chat) => {
    turn += 1
    await h.emit(chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
    await h.emit(chat, { type: 'turn/start', data: { turn } })
  }
  // A call as DSH runs it: the tools/pre-execute chain, then the write, then the call's events.
  const call = async (name, args, write = () => {}, chat = crew.chat) => {
    const chain = h.ctx.listeners.get('tools/pre-execute') ?? []
    const run = at => (at === chain.length ? Promise.resolve({ kind: 'allow' }) : chain[at]({ name, arguments: args, agent: { id: chat, session: { id: chat } } }, () => run(at + 1)))
    const decision = await run(0)
    if (decision?.kind === 'deny') return decision
    write()
    await h.emit(chat, { type: 'tool/call', data: { name, callId: `c${Math.random()}`, arguments: args } })
    return decision
  }
  const say = (text, chat = crew.chat) => h.emit(chat, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
  const stopping = async (chat = crew.chat) => {
    const steered = []
    for (const listener of h.ctx.listeners.get('agent/turn-stopping') ?? []) await listener({ agent: { id: chat, steer: message => steered.push(message) }, turn, signal: new AbortController().signal })
    return steered.filter(message => message.source?.kind === SELF_ACCEPT_KIND).map(message => message.content[0].text)
  }
  return { h, crew, dir, shots, begin, call, say, stopping }
}
// A write the file system sees as later (mtime is coarse on some).
const rewrite = (path, data) => () => {
  writeFileSync(path, data)
  const later = new Date(Date.now() + 5000)
  utimesSync(path, later, later)
}

test('a script overwrote the last row: the host says so once, as a fact, before any model check (lab 12-11)', async (t) => {
  const { dir, shots, begin, call, say, stopping } = await crewOf(t)
  const path = join(dir, '自动化项目流程跟踪表.xlsx')
  writeFileSync(path, xlsx(PROJECTS))
  await begin('在跟踪表里新增一个项目：东州乐居宜家具')
  // The script names the file relative to the folder; the folder's tables were kept at the first command anyway.
  await call('bash', { command: 'node -e "const X=require(\'xlsx\');const wb=X.readFile(process.argv[1])" data.bin' }, rewrite(path, xlsx([...PROJECTS.slice(0, 29), ADD])))
  await say('已新增东州乐居宜家具，原有的 30 行都没有改动。')
  const [note, ...rest] = await stopping()
  assert.deepEqual(rest, [])
  assert.match(note, /^\[Qiao · 表格对比\]/)
  assert.match(note, /『自动化项目流程跟踪表\.xlsx』：\n- 原有的「西山新城光伏」那一行不见了：第 32 行现在是「东州乐居宜家具」。/)
  assert.match(note, /不要说原有的行没改。/)
  assert.equal(shots.length, 0, 'no model call for it')
  // Fixed or not, the same table is not said again in this turn.
  await call('bash', { command: 'node fix.js' })
  await say('已改回。')
  assert.deepEqual(await stopping(), [])
})

test('the sheet tools, a write tool on a CSV, a member\'s own chat; an added row and an unreadable file say nothing', async (t) => {
  const { crew, h, dir, begin, call, say, stopping } = await crewOf(t)
  const path = join(dir, '进度.xlsx')
  writeFileSync(path, xlsx(PROJECTS))
  await begin('加一行东州乐居宜家具')
  await call('sheet_add_row', { path, values: { 项目名称: '东州乐居宜家具' } }, rewrite(path, xlsx([...PROJECTS, ADD])))
  await say('加好了。')
  assert.deepEqual(await stopping(), [])
  await begin('再加一行东州乐居宜家具')
  await call('sheet_add_row', { path, values: { 项目名称: '宁德会展中心' } }, rewrite(path, xlsx([...PROJECTS, ADD2])))
  await say('加好了。')
  assert.match((await stopping())[0], /『进度\.xlsx』：\n- 原有的「东州乐居宜家具」那一行不见了：第 33 行现在是「宁德会展中心」。/)

  const member = h.rt.chatOf(crew.ids.Dev)
  const list = join(dir, '清单.csv')
  writeFileSync(list, csv(PROJECTS))
  await begin('在清单里新增东州乐居宜家具', member)
  await call('write', { path: '清单.csv', content: '…' }, rewrite(list, csv([...PROJECTS.slice(0, 29), ADD])), member)
  await say('整理好了。', member)
  const [note] = await stopping(member)
  assert.match(note, /『清单\.csv』：\n- 原有的「西山新城光伏」那一行不见了：第 31 行现在是「东州乐居宜家具」。/)

  const bad = join(dir, '坏.xlsx')
  writeFileSync(bad, 'not a zip')
  await begin('改一下坏表')
  await call('write', { path: bad }, rewrite(bad, 'still not a zip'))
  await say('改好了。')
  assert.deepEqual(await stopping(), [])
})

test('「把 A 改成 B」, then a word in between: the turn\'s words count together, nothing said', async (t) => {
  const { h, crew, dir, begin, call, say, stopping } = await crewOf(t)
  const path = join(dir, '自动化项目流程跟踪表.xlsx')
  writeFileSync(path, xlsx(PROJECTS))
  await begin('把西山新城光伏改成东州乐居宜家具')
  await call('bash', { command: `node fix.js "${path}"` }, rewrite(path, xlsx([...PROJECTS.slice(0, 29), ADD])))
  // An interjection that would add, on its own.
  await h.emit(crew.chat, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '另外再加一个提醒' }] } })
  await say('改好了。')
  assert.deepEqual(await stopping(), [])
})

test('light framework off: nothing kept, nothing said', async (t) => {
  const { h, dir, begin, call, say, stopping } = await crewOf(t, { light: false })
  const path = join(dir, '自动化项目流程跟踪表.xlsx')
  writeFileSync(path, xlsx(PROJECTS))
  await begin('新增一个项目')
  await call('bash', { command: `node add.js "${path}"` }, rewrite(path, xlsx([...PROJECTS.slice(0, 29), ADD])))
  await say('原有的 30 行都没有改动。')
  assert.deepEqual(await stopping(), [])
  assert.equal(await h.rt.qiaoTableDiffCheck(h.rt.chatOf(h.rt.state.mainBotId)), undefined)
})

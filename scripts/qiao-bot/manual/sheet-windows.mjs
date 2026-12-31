// Windows real-machine check for qiao/sheet.js + qiao/sheet.ps1 (the local sheet tools, kb rule-packs design §20):
// the host drives WPS 表格 (or Excel) over COM as the user.
//
// Run it in the user's DESKTOP session, not over SSH (an SSH session holds an elevated, High-integrity token and is not
// what the host gets): from a normal PowerShell window, or as a scheduled task with -LogonType Interactive. Use the
// node of the dsh runtime Qiao ships, from a qiao checkout:
//   & "$env:LOCALAPPDATA\Programs\Qiao\dsh-runtime\node.exe" scripts\qiao-bot\manual\sheet-windows.mjs [--dir D:\qiao-sheet-test] [--keep]
// It makes the folder and a .xls tracking sheet in it (two close project names, 泵站A and 泵站A改造), then checks:
//   (a) sheet_show opens it in WPS (an instance with macros off, shown and left to the user); then changed and
//       saved in that window, which stays open, read back;
//   (b) not open: a hidden instance of its own opens, saves and closes it, and no et.exe / wps.exe of it is left;
//   (c) a value that matches several rows writes nothing and lists them;
//   (d) a row added below 泵站A takes that row's format (its fill);
//   (e) a row's fill cleared cell by cell;
//   (f) a run that times out ends only its own PowerShell and its own instance;
//   (g) an .xlsm whose Workbook_Open writes a marker file: opened by sheet_read (WPS, and Excel when installed) the
//       macro does not run (the marker is not there), while a plain Workbooks.Open of it does run it (the control);
//   (h) text is written as text, read back exactly: =1+1, +1+1, @SUM(A1), -2+3, 007, an 18-digit number, 1-2;
//       a JSON number is a number;
//   (g) also: sheet_show of the .xlsm does not run it either; WPS's own control (a plain Open in WPS) says whether
//       WPS runs the macro at all;
//   (i) a path through a junction is not opened (the host gives the real path; the script checks it).
// (g) makes the .xlsm with Excel: it turns on "trust access to the VBA project" for a moment and puts it back.
// The user's own WPS / Excel processes and windows are listed first and must all still be there at the end. The
// folder (unless --keep) is removed afterwards. Exit code 0 when every step passes.
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { cellValue, runSheet } from '../../../internal/app/plugins/qiao-bot/qiao/sheet.js'

if (process.platform !== 'win32') { console.error('Windows only.'); process.exit(2) }
const argv = process.argv.slice(2)
const option = name => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : undefined }
const dir = option('--dir') ?? 'D:\\qiao-sheet-test'
const file = join(dir, '远山项目跟踪表.xls')
const sleep = ms => new Promise(done => setTimeout(done, ms))

// A fixed PowerShell snippet (test set-up only; no model text): -EncodedCommand, UTF-16LE.
function ps(script, timeout = 120_000) {
  const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`, 'utf16le').toString('base64')], { encoding: 'utf8', timeout, windowsHide: true })
  return `${run.stdout ?? ''}${run.stderr ?? ''}`.trim()
}
const quote = text => `'${String(text).replace(/'/g, "''")}'`
// WPS's page renderers (CEF, under its own browser host) come and go as its windows show pages: not counted.
const renderer = row => /CefRenderEntryPoint|--type=renderer/i.test(row.command)
const appProcesses = () => appProcessesAll().filter(row => !renderer(row))
const appProcessesAll = () => ps("Get-CimInstance Win32_Process -Filter \"Name='wps.exe' or Name='et.exe' or Name='EXCEL.EXE'\" | ForEach-Object { [string]$_.ProcessId + [char]9 + $_.Name + [char]9 + [string]$_.CommandLine }")
  .split(/\r?\n/).map((line) => { const [pid, name, ...rest] = line.split('\t'); return { pid: Number(pid), name, command: rest.join('\t') } }).filter(row => row.pid > 0)
const windows = () => ps("Get-Process wps,et,excel -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { [string]$_.Id + [char]9 + $_.ProcessName }").split(/\r?\n/).filter(Boolean)

const results = []
const step = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `\n      ${String(detail).replace(/\n/g, '\n      ')}` : ''}`) }
const show = out => JSON.stringify(out, null, 0).slice(0, 1500)
// The windows sheet_show left to the user that this check made (instances started over COM since `before`): closed.
const closeShown = (before) => {
  const ours = appProcesses().filter(row => !before.includes(row.pid) && !userProcs.some(user => user.pid === row.pid) && /\/automation\s+-embedding/i.test(row.command))
  for (const row of ours) ps(`Stop-Process -Id ${row.pid} -Force -ErrorAction SilentlyContinue`)
  return ours.map(row => row.pid)
}
const sheet = (input, options) => runSheet({ path: file, ...input }, options)
// The saved file as a background instance reads it: a copy, so an open window does not answer instead.
async function fromDisk(find) {
  const copy = join(dir, `disk-${Date.now()}.xls`)
  copyFileSync(file, copy)
  try { return await runSheet({ op: 'read', path: copy, find }) } finally { rmSync(copy, { force: true }) }
}

console.log(`whoami  ${execFileSync('whoami.exe', ['/groups'], { encoding: 'utf8' }).split(/\r?\n/).find(line => /Mandatory/.test(line))?.trim()}`)
const userProcs = appProcesses()
const userWindows = windows()
console.log(`the user's WPS / Excel processes (left alone): ${userProcs.map(row => `${row.pid} ${row.name}`).join(', ') || 'none'}`)
console.log(`their windows: ${userWindows.join(' | ') || 'none'}\n`)

// The tracking sheet: a title row, the header on row 2, 泵站A filled green, 水厂B yellow.
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })
const made = ps(`$ErrorActionPreference='Stop'; $before=@(Get-Process wps,et,excel -ea 0 | % Id)
$app = New-Object -ComObject Ket.Application; $app.Visible=$false; $app.DisplayAlerts=$false
try {
  $wb = $app.Workbooks.Add(); $ws = $wb.Worksheets.Item(1); $ws.Name = '跟踪'
  $ws.Cells.Item(1,1).Value2 = '远山项目跟踪表'
  $rows = @(@('序号','项目名称','负责人','状态','备注'), @(1,'泵站A','张工','进行中',''), @(2,'泵站A改造','李工','未开始',''), @(3,'水厂B','王工','进行中',''), @(4,'泵站C','赵工','完成',''))
  for ($r=0; $r -lt $rows.Count; $r++) { for ($c=0; $c -lt 5; $c++) { $v = $rows[$r][$c]; if ($v -is [int]) { $ws.Cells.Item($r+2,$c+1).Value2 = [double]$v } elseif ($v -ne '') { $ws.Cells.Item($r+2,$c+1).Value2 = $v } } }
  $ws.Range('A2:E2').Font.Bold = $true
  $ws.Range('A3:E3').Interior.Color = 0xB4E0C6
  $ws.Range('A5:E5').Interior.Color = 0x00FFFF
  $wb.SaveAs(${quote(file)}, 56); $wb.Close($false)
} finally { $app.Quit(); [Runtime.InteropServices.Marshal]::ReleaseComObject($app) | Out-Null; $app=$null; [GC]::Collect(); [GC]::WaitForPendingFinalizers() }
Start-Sleep 3; $left=@(Get-Process wps,et,excel -ea 0 | % Id | ? { $before -notcontains $_ }); foreach ($p in $left) { Stop-Process -Id $p -Force -ea 0 }
'made'`)
step('set-up: the .xls tracking sheet', existsSync(file) && /made/.test(made), made.slice(0, 300))

// (b) Not open: a background instance of its own, nothing of it left.
{
  const before = statSync(file).mtimeMs
  const out = await sheet({ op: 'write', find: { column: '项目名称', value: '泵站C' }, set: { 备注: '后台改' } })
  const left = appProcesses().filter(row => !userProcs.some(user => user.pid === row.pid))
  const disk = await fromDisk({ column: '项目名称', value: '泵站C' })
  step('(b) not open: written in the background, saved, closed', out.ok === true && out.where === 'background' && out.own_instance === true && out.saved === true && out.after?.values?.['备注'] === '后台改' && statSync(file).mtimeMs > before && disk.rows?.[0]?.values?.['备注'] === '后台改', show(out))
  step('(b) no et.exe / wps.exe of its own left', (out.left_running ?? []).length === 0 && left.length === 0, `left_running ${JSON.stringify(out.left_running)}; new processes now: ${left.map(row => `${row.pid} ${row.name}`).join(', ') || 'none'}`)
}

// (c) Several rows match: nothing written, the candidates listed.
{
  const before = statSync(file).mtimeMs
  const out = await sheet({ op: 'write', find: { column: '项目名称', value: '泵站' }, set: { 状态: '错' } })
  step('(c) "泵站" matches 3 rows: not written, candidates listed', out.ok === false && out.error === 'many' && out.candidates?.length === 3 && statSync(file).mtimeMs === before, show(out))
  const exact = await sheet({ op: 'read', find: { column: '项目名称', value: '泵站A' } })
  step('(c) "泵站A" is the exact one, not 泵站A改造', exact.ok === true && exact.match === 'exact' && exact.rows?.length === 1 && exact.rows[0].row === 3, show(exact))
  const column = await sheet({ op: 'write', find: { column: '项目名称', value: '泵站A' }, set: { 进度: '50%' } })
  step('(c) a column not in the header: not written, headers listed', column.ok === false && column.error === 'no_column' && column.headers?.includes('状态'), show(column))
}

// (d) A row added below 泵站A takes its format.
{
  const out = await sheet({ op: 'add_row', after: { column: '项目名称', value: '泵站A' }, values: { 序号: 5, 项目名称: '泵站D', 负责人: '钱工', 状态: '未开始' } })
  const disk = await fromDisk({ column: '项目名称', value: '泵站D' })
  const moved = await fromDisk({ column: '项目名称', value: '泵站A改造' })
  step('(d) added as row 4 with row 3\'s fill, read back', out.ok === true && out.row === 4 && out.after?.fill === 'C6E0B4' && disk.rows?.[0]?.row === 4 && disk.rows[0].values['负责人'] === '钱工' && disk.rows[0].fill === 'C6E0B4' && moved.rows?.[0]?.row === 5, `${show(out)}\n${show(disk)}`)
}

// (e) Clearing a row's fill, cell by cell.
{
  const out = await sheet({ op: 'write', find: { column: '项目名称', value: '水厂B' }, fill: 'none', set: { 状态: '完成' } })
  const disk = await fromDisk({ column: '项目名称', value: '水厂B' })
  step('(e) 水厂B: fill cleared and checked, 状态 written', out.ok === true && out.before?.fill === 'FFFF00' && out.after?.fill === 'none' && disk.rows?.[0]?.fill === 'none' && disk.rows[0].values['状态'] === '完成', `${show(out)}\n${show(disk)}`)
  const green = await sheet({ op: 'write', find: { column: '项目名称', value: '泵站C' }, fill: 'C6E0B4' })
  step('(e) 泵站C filled C6E0B4', green.ok === true && green.after?.fill === 'C6E0B4', show(green))
}

// (a) Open in WPS: sheet_show opens it with the app .xls is registered to (as a double-click would), then a write
// goes into that window, is saved there, and the window stays.
{
  const launchedBefore = appProcesses().map(row => row.pid)
  const shown = await sheet({ op: 'show', find: { column: '项目名称', value: '泵站A' } })
  step('(a) shown: opened with macros off and left open, row 3 selected, not one of the host\'s to end', shown.ok === true && shown.where === 'launched' && shown.row === 3 && shown.selected === true && shown.own_instance === false && (shown.ended ?? []).length === 0, show(shown))
  const isOpen = async () => (await sheet({ op: 'read' })).where === 'open'
  step('(a) set-up: the file is open in WPS and Qiao finds it', await isOpen())
  const before = statSync(file).mtimeMs
  const out = await sheet({ op: 'write', find: { column: '项目名称', value: '泵站A' }, set: { 状态: '已完成', 备注: '就地改' } })
  const still = await isOpen()
  const disk = await fromDisk({ column: '项目名称', value: '泵站A' })
  step('(a) changed in the open window, saved, read back', out.ok === true && out.where === 'open' && out.after?.values?.['备注'] === '就地改' && out.own_instance === false && out.readback?.['状态'] === '已完成' && statSync(file).mtimeMs > before && disk.rows?.[0]?.values?.['备注'] === '就地改', `${show(out)}\n${show(disk)}`)
  step('(a) the window was not closed, no instance of its own started', still && (out.left_running ?? []).length === 0 && (out.ended ?? []).length === 0, `still open: ${still}`)
  const read = await sheet({ op: 'read', find: { column: '项目名称', value: '泵站A' } })
  step('(a) read from the open window', read.ok === true && read.where === 'open' && read.rows?.[0]?.values?.['状态'] === '已完成', show(read))
  const again = await sheet({ op: 'show', find: { column: '项目名称', value: '水厂B' } })
  step('(a) shown again: the open window, row 6 selected', again.ok === true && again.where === 'open' && again.row === 6 && again.selected === true, show(again))
  // Ours to close: the window sheet_show opened for this check, nothing else.
  console.log(`      closed the shown test window: ${closeShown(launchedBefore).join(', ') || 'none'}`)
  await sleep(3000)
  const started = appProcesses().filter(row => !launchedBefore.includes(row.pid) && !userProcs.some(user => user.pid === row.pid))
  console.log(`      after closing the test workbook, processes it started: ${started.map(row => `${row.pid} ${row.name}`).join(', ') || 'none'}`)
}

// (f) A run that hangs past its time: its own PowerShell and its own instance ended, nothing else.
{
  for (const ms of [1500, 3000, 4000]) {
    const out = await sheet({ op: 'read' }, { timeoutMs: ms })
    await sleep(3000)
    if (out.ok === true) { console.log(`SKIP  (f) at ${ms} ms: the run finished in time`); continue }
    const left = appProcesses().filter(row => !userProcs.some(user => user.pid === row.pid))
    step(`(f) timed out at ${ms} ms: only its own PowerShell / instance ended, none of it left`, out.ok === false && out.error === 'timeout' && (out.left_running ?? []).length === 0 && left.length === 0, `${show(out)}\nnew processes now: ${left.map(row => `${row.pid} ${row.name} ${row.command.slice(0, 80)}`).join(' | ') || 'none'}`)
  }
}

// (g) Workbook_Open never runs: sheet_read opens the .xlsm with AutomationSecurity force-disabled and events off.
{
  const xlsm = join(dir, 'macro-test.xlsm')
  const marker = join(dir, 'macro-ran.txt')
  const excel = /EXCEL\.EXE/i.test(ps("(Get-ItemProperty 'Registry::HKEY_CLASSES_ROOT\\CLSID\\{00024500-0000-0000-C000-000000000046}\\LocalServer32' -ea 0).'(default)'"))
  if (!excel) console.log('SKIP  (g) Microsoft Excel is not installed: the .xlsm with a macro cannot be made here')
  else {
    const vba = `Private Sub Workbook_Open()\r\n  Open "${marker}" For Output As #1\r\n  Print #1, "ran"\r\n  Close #1\r\nEnd Sub\r\n`
    const made = ps(`$ErrorActionPreference='Stop'; $key='HKCU:\\Software\\Microsoft\\Office\\16.0\\Excel\\Security'
if (-not (Test-Path $key)) { New-Item $key -Force | Out-Null }
$old=(Get-ItemProperty $key -ea 0).AccessVBOM; $before=@(Get-Process excel -ea 0 | % Id)
Set-ItemProperty $key AccessVBOM 1 -Type DWord
try {
  $x = New-Object -ComObject Excel.Application; $x.Visible=$false; $x.DisplayAlerts=$false; $x.EnableEvents=$false
  try {
    $wb = $x.Workbooks.Add(); $ws = $wb.Worksheets.Item(1)
    $ws.Cells.Item(1,1).Value2 = '项目名称'; $ws.Cells.Item(1,2).Value2 = '状态'; $ws.Cells.Item(2,1).Value2 = '泵站A'; $ws.Cells.Item(2,2).Value2 = '进行中'
    $null = $wb.VBProject.VBComponents.Item($wb.CodeName).CodeModule.AddFromString(${quote(vba)})
    $wb.SaveAs(${quote(xlsm)}, 52); $wb.Close($false)
  } finally { $x.Quit(); [Runtime.InteropServices.Marshal]::ReleaseComObject($x) | Out-Null; $x=$null; [GC]::Collect(); [GC]::WaitForPendingFinalizers() }
} finally { if ($null -eq $old) { Remove-ItemProperty $key AccessVBOM -ea 0 } else { Set-ItemProperty $key AccessVBOM $old -Type DWord } }
Start-Sleep 3; foreach ($p in @(Get-Process excel -ea 0 | % Id | ? { $before -notcontains $_ })) { Stop-Process -Id $p -Force -ea 0 }
'made'`)
    step('(g) set-up: an .xlsm whose Workbook_Open writes a marker', existsSync(xlsm) && /made/.test(made), made.slice(0, 300))
    // The control: a plain Workbooks.Open over COM (AutomationSecurity left as it is) runs it.
    rmSync(marker, { force: true })
    ps(`$before=@(Get-Process excel -ea 0 | % Id); $x = New-Object -ComObject Excel.Application; $x.Visible=$false; $x.DisplayAlerts=$false
try { $wb = $x.Workbooks.Open(${quote(xlsm)}); Start-Sleep 2; $wb.Close($false) } finally { $x.Quit(); [Runtime.InteropServices.Marshal]::ReleaseComObject($x) | Out-Null; $x=$null; [GC]::Collect(); [GC]::WaitForPendingFinalizers() }
Start-Sleep 3; foreach ($p in @(Get-Process excel -ea 0 | % Id | ? { $before -notcontains $_ })) { Stop-Process -Id $p -Force -ea 0 }`)
    const control = existsSync(marker)
    step('(g) control: a plain Workbooks.Open of it runs the macro (so the check below means something)', control)
    rmSync(marker, { force: true })
    for (const prefer of ['Excel.Application', undefined]) {
      const out = await runSheet({ op: 'read', path: xlsm, ...(prefer ? { prefer } : {}) })
      await sleep(1500)
      const ran = existsSync(marker)
      const left = appProcesses().filter(row => !userProcs.some(user => user.pid === row.pid))
      step(`(g) sheet_read of the .xlsm with ${prefer ?? 'WPS first'}: Workbook_Open did not run${out.ok ? ', the rows read' : ` (${out.error})`}`, !ran && (out.ok === true ? out.rows?.[0]?.values?.['项目名称'] === '泵站A' : out.error === 'macros') && left.length === 0, `${show(out)}\nmarker: ${ran}; new processes now: ${left.map(row => `${row.pid} ${row.name}`).join(', ') || 'none'}`)
      rmSync(marker, { force: true })
    }
    // sheet_show: opened for the user with macros off, the window left (closed here by the check).
    const before = appProcesses().map(row => row.pid)
    const shown = await runSheet({ op: 'show', path: xlsm, find: { column: '项目名称', value: '泵站A' } })
    await sleep(2500)
    const ran = existsSync(marker)
    step('(g) sheet_show of the .xlsm: shown, Workbook_Open did not run', shown.ok === true && shown.selected === true && !ran, `${show(shown)}\nmarker: ${ran}`)
    console.log(`      closed the shown test window: ${closeShown(before).join(', ') || 'none'}`)
    rmSync(marker, { force: true })
    // WPS's own control: a plain Open in WPS (its AutomationSecurity left as it is). No marker: WPS does not run this
    // VBA macro at all here, so its macro behaviour is not shown by (g).
    const wpsBefore = appProcesses().map(row => row.pid)
    ps(`$x = New-Object -ComObject Ket.Application; $x.Visible=$false; $x.DisplayAlerts=$false
try { $wb = $x.Workbooks.Open(${quote(xlsm)}); Start-Sleep 3; $wb.Close($false) } finally { $x.Quit(); [Runtime.InteropServices.Marshal]::ReleaseComObject($x) | Out-Null; $x=$null; [GC]::Collect(); [GC]::WaitForPendingFinalizers() }`)
    await sleep(3000)
    closeShown(wpsBefore)
    console.log(`INFO  (g) WPS control, plain Open of the .xlsm in WPS: macro ${existsSync(marker) ? 'RAN (WPS runs VBA: the WPS step above shows AutomationSecurity=3 holds)' : 'did not run (WPS does not run this VBA here: WPS macro behaviour not verified)'}`)
    rmSync(marker, { force: true })
  }
}

// (h) Text that starts like a formula is text: as the host sends it (marked), and unmarked (the script's own rule).
{
  for (const [label, value] of [['marked by the host', cellValue('=1+1')], ['unmarked', '+1+1'], ['@', cellValue('@SUM(A1)')], ['-', cellValue('-2+3')], ['leading zeros', cellValue('007')], ['18 digits', cellValue('110105199001011234')], ['unmarked 18 digits', '110105199001011234'], ['not a date', cellValue('1-2')]]) {
    const out = await sheet({ op: 'write', find: { column: '项目名称', value: '泵站C' }, set: { 备注: value } })
    const want = value.replace(/^'/, '')
    const disk = await fromDisk({ column: '项目名称', value: '泵站C' })
    step(`(h) ${label}: "${want}" written as text, read back as written`, out.ok === true && out.changes?.[0]?.after === want && disk.rows?.[0]?.values?.['备注'] === want, `${show(out)}\n${show(disk)}`)
  }
  const number = await sheet({ op: 'write', find: { column: '项目名称', value: '泵站C' }, set: { 备注: -5 } })
  step('(h) -5 as a JSON number is a number', number.ok === true && number.after?.values?.['备注'] === '-5', show(number))
}

// (i) A junction on the way: not opened (the script only takes the real path it was given).
{
  const real = join(dir, 'real')
  const link = join(dir, 'link')
  mkdirSync(real, { recursive: true })
  copyFileSync(file, join(real, 't.xls'))
  ps(`New-Item -ItemType Junction -Path ${quote(link)} -Target ${quote(real)} | Out-Null`)
  const through = await runSheet({ op: 'write', path: join(link, 't.xls'), find: { column: '项目名称', value: '泵站C' }, set: { 备注: '经junction' } })
  const direct = await runSheet({ op: 'read', path: join(real, 't.xls'), find: { column: '项目名称', value: '泵站C' } })
  step('(i) through a junction: not opened (moved); the real path reads', existsSync(link) && through.ok === false && through.error === 'moved' && direct.ok === true && direct.rows?.[0]?.values?.['备注'] !== '经junction', `${show(through)}\n${show(direct)}`)
  ps(`[IO.Directory]::Delete(${quote(link)})`)
}

// The user's own processes and windows are all still there.
{
  const now = appProcesses()
  const gone = userProcs.filter(row => !now.some(item => item.pid === row.pid))
  const windowsNow = windows()
  const closed = userWindows.filter(line => !windowsNow.includes(line))
  step('the user\'s WPS / Excel processes and windows are untouched', gone.length === 0 && closed.length === 0, `gone: ${gone.map(row => `${row.pid} ${row.name}`).join(', ') || 'none'}; windows gone: ${closed.join(' | ') || 'none'}`)
}

if (!argv.includes('--keep')) rmSync(dir, { recursive: true, force: true })
const failed = results.filter(item => !item.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? `; failed: ${failed.map(item => item.name).join('; ')}` : ''}`)
process.exit(failed.length === 0 ? 0 : 1)

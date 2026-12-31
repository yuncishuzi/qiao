// Windows real-machine check for qiao/folder-acl.js (kb rule-packs design §19.3-10, §19.7 F9): a revocable
// AclWriteGrant ACE for a Session cwd's write SID lets a pwsh child of dsh's windows-acl runner write the granted
// folder, and nothing once it is revoked. Also tries WPS 表格 (Ket.Application) over COM from inside the sandbox.
//
// Run with the node of the dsh runtime Qiao uses (its node_modules hold @deepseek-ai/dsh-sandbox-windows-acl), from
// the qiao checkout, in a normal (not elevated) PowerShell:
//   & "<dsh runtime>\node.exe" scripts\qiao-bot\manual\folder-acl-windows.mjs [--dir D:\PLC-acl-test] [--keep]
// or point QIAO_DSH_PACKAGE at <dsh runtime>\node_modules\@deepseek-ai\dsh\package.json and use any node >= 22.
//   --dir   the folder to grant (made if missing; default a fresh one under %TEMP%). Use a folder on D: to match 远山.
//   --keep  leave the folders in place afterwards (to look at them with icacls).
// Exit code 0 when the pwsh steps behave (denied before, written with the ACE, denied after revoking); the WPS step
// is reported, never fails the run (WPS may refuse to start from a Low-integrity, write-restricted token: that is
// what this step is here to find out).
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshResolve } from '../../../internal/app/plugins/qiao-bot/src/dsh/load.js'

if (process.platform !== 'win32') { console.error('Windows only.'); process.exit(2) }
const argv = process.argv.slice(2)
const option = name => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : undefined }
const keep = argv.includes('--keep')

const entry = dshResolve('@deepseek-ai/dsh-sandbox-windows-acl')
const { AclWriteGrant, workspaceWriteSid } = await import(entry)
const runner = join(dirname(fileURLToPath(entry)), 'runner.js')
const where = name => { try { return execFileSync('where.exe', [name], { encoding: 'utf8' }).split(/\r?\n/)[0].trim() } catch { return undefined } }
const shell = where('pwsh.exe') ?? where('powershell.exe')
if (shell === undefined) { console.error('Neither pwsh nor powershell found.'); process.exit(2) }

// A fake Session cwd (its SID is what dsh's runner carries) and the folder a grant names, both outside each other.
const cwd = mkdtempSync(join(tmpdir(), 'qiao-acl-cwd-'))
const dir = option('--dir') ?? mkdtempSync(join(tmpdir(), 'qiao-acl-dir-'))
mkdirSync(dir, { recursive: true })
const sid = workspaceWriteSid(cwd)
console.log(`runner  ${runner}\nshell   ${shell}\ncwd     ${cwd}\nSID     ${sid}\nfolder  ${dir}\n`)

const quote = text => `'${String(text).replace(/'/g, "''")}'`
// One command in dsh's sandbox as the seam starts it for a Session in `cwd` (agentless flow: the runner grants the
// cwd itself and makes its own private temp folder under %TEMP%).
function sandboxed(script) {
  const result = spawnSync(process.execPath, [runner, '--workspace', cwd, '--temp', tmpdir(), '--mode', 'workspace-write', '--', shell, '-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', timeout: 120_000 })
  return { code: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}`.trim() }
}
const acl = () => { try { return execFileSync('icacls.exe', [dir], { encoding: 'utf8' }).trim() } catch (error) { return String(error.message) } }
const results = []
const step = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `\n      ${detail.replace(/\n/g, '\n      ')}` : ''}`) }
const write = (file) => { const run = sandboxed(`Set-Content -LiteralPath ${quote(join(dir, file))} -Value hi`); return { ...run, wrote: existsSync(join(dir, file)) } }

// 1. Before any grant: the sandboxed pwsh cannot write the folder (the 「升级权限」 card case).
const before = write('before.txt')
step('1 before the grant: pwsh write denied', !before.wrote, `exit ${before.code} ${before.out.slice(0, 300)}`)

// 2. The grant qiao/folder-acl.js makes: AclWriteGrant for the cwd's SID, the folder added revocable (not standing).
const grant = AclWriteGrant.create(sid)
try { grant.add(dir) } catch (error) { step('2 AclWriteGrant.add', false, String(error?.message ?? error)); process.exit(1) }
console.log(`\nACL with the grant:\n${acl()}\n`)
const granted = write('x.txt')
step('3 with the ACE: pwsh Set-Content writes x.txt', granted.wrote && granted.code === 0, `exit ${granted.code} ${granted.out.slice(0, 300)}`)

// 4. WPS 表格 over COM from inside the sandbox, saving a new workbook into the folder (skipped without WPS).
let hasWps = false
try { execFileSync('reg.exe', ['query', 'HKCR\\Ket.Application'], { stdio: 'ignore' }); hasWps = true } catch { /* not installed */ }
if (!hasWps) console.log('SKIP  4 WPS: Ket.Application not registered')
else {
  const book = join(dir, 'wps.xlsx')
  const run = sandboxed(`$ErrorActionPreference='Stop'; $app = New-Object -ComObject Ket.Application; try { $app.Visible = $false; $app.DisplayAlerts = $false; $wb = $app.Workbooks.Add(); $wb.Worksheets.Item(1).Cells.Item(1,1).Value2 = 'hi'; $wb.SaveAs(${quote(book)}, 51); $wb.Close($false) } finally { $app.Quit() }`)
  const ok = existsSync(book)
  console.log(`${ok ? 'PASS' : 'FAIL'}  4 WPS (reported, not counted): Ket.Application SaveAs into the folder\n      exit ${run.code} ${run.out.slice(0, 400)}`)
}

// 5. Revoked (the grant taken back / run out / light framework off): denied again.
grant.dispose()
console.log(`\nACL after revoking:\n${acl()}\n`)
const after = write('after.txt')
step('5 after revoking: pwsh write denied again', !after.wrote, `exit ${after.code} ${after.out.slice(0, 300)}`)

if (!keep) { for (const path of [cwd, ...(option('--dir') === undefined ? [dir] : [])]) rmSync(path, { recursive: true, force: true }) }
const failed = results.filter(one => !one.ok)
console.log(failed.length === 0 ? '\nAll pwsh steps passed.' : `\n${failed.length} step(s) failed.`)
process.exit(failed.length === 0 ? 0 : 1)

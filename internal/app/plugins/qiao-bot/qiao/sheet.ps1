# Qiao's local sheet tool (qiao/sheet.js): reads and writes one Excel / WPS sheet over COM, as the user (the host
# runs it, never the Bot's sandbox). ASCII only: Windows PowerShell 5.1 reads a script without a BOM as the ANSI
# code page. Input: one JSON object on stdin (UTF-8). Output: one line "QIAO-SHEET:<base64 of UTF-8 JSON>".
# Nothing the model wrote is ever part of a command line or of this script: names and values only come in the JSON.
#
# Where it works:
#  - the file already open in a running WPS (Ket.Application) or Excel: that workbook, saved in place, never closed;
#  - else an instance of its own (New-Object, WPS first): hidden, opened, saved, closed, quit. Only processes that
#    appeared with it AND were started over COM ("/Automation -Embedding" on their command line; their ids written
#    to input.pidFile at once, so the host can end them on a timeout) are ever ended, and only when the instance
#    holds no workbook but its own (the user may have opened one in it meanwhile: then only its own is closed).
#    When New-Object hands back an app the user already runs (no new process), the workbook it opened is closed
#    and the app is left alone.
# Macros never run: before it opens a workbook, the app's AutomationSecurity is set to 3 (force disable; it only
# governs files a program opens) and, in its own instance, EnableEvents to false (put back afterwards, only what it
# changed, after its workbook is closed). An app that will not take AutomationSecurity opens nothing: an error.
# sheet_show opens the file the same way (never with the user's own macro settings) and leaves the window to the user.
# Rows are found by the text of a header cell and the value in that column; a write needs exactly one row.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Out-Result($obj) {
  $json = ConvertTo-Json -InputObject $obj -Depth 8 -Compress
  $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
  $bytes = [Text.Encoding]::ASCII.GetBytes("QIAO-SHEET:$b64`n")
  $out = [Console]::OpenStandardOutput()
  $out.Write($bytes, 0, $bytes.Length)
  $out.Flush()
}
function Fail($code, $message, $extra) {
  $r = [ordered]@{ ok = $false; error = $code; message = $message }
  if ($extra) { foreach ($k in $extra.Keys) { $r[$k] = $extra[$k] } }
  throw (New-Object System.Exception ("QIAOFAIL:" + (ConvertTo-Json -InputObject $r -Depth 8 -Compress)))
}

# COM calls into a busy app (a cell being typed in, a dialog up) are rejected for a while: retry, then say so.
# Its own variables have names no caller uses: the block runs in this function's scope and would see them.
function Com([scriptblock]$__block) {
  for ($__try = 0; $__try -lt 40; $__try++) {
    try { return (& $__block) } catch {
      $__h = $_.Exception.HResult
      $__in = $_.Exception.InnerException
      $__h2 = 0; if ($__in) { $__h2 = $__in.HResult }
      if ((@(-2147418111, -2147417846) -contains $__h) -or (@(-2147418111, -2147417846) -contains $__h2)) { Start-Sleep -Milliseconds 250; continue }
      throw
    }
  }
  Fail 'busy' 'The sheet app is busy (a cell is being edited or a dialog is open).' $null
}
function Norm([string]$s) {
  if ($null -eq $s) { return '' }
  return (($s -replace '[\s\u3000]+', '') -replace '[:\uFF1A]+$', '').ToLowerInvariant()
}
function Flat($v) {
  if ($null -eq $v -or $v -is [DBNull]) { return '' }
  if ($v -is [double]) {
    if ([Math]::Floor($v) -eq $v -and [Math]::Abs($v) -lt 1e15) { return ([long]$v).ToString([Globalization.CultureInfo]::InvariantCulture) }
    return $v.ToString('R', [Globalization.CultureInfo]::InvariantCulture)
  }
  if ($v -is [bool]) { if ($v) { return 'TRUE' } else { return 'FALSE' } }
  return ([string]$v).Trim()
}
# Text (a JSON string) is written as text, never turned into a number, a date or a formula: a leading "'". The host
# marks it already (qiao/sheet.js cellValue); one that comes unmarked is marked here. JSON numbers stay numbers.
function Mark($v) {
  if ($v -is [string] -and $v -ne '' -and -not $v.StartsWith("'")) { return "'" + $v }
  return $v
}
function Unmark($v) { if ($v -is [string] -and $v.StartsWith("'")) { return $v.Substring(1) }; return $v }
function PathKey([string]$p) {
  try { return [IO.Path]::GetFullPath($p).TrimEnd('\').ToLowerInvariant() } catch { return $p.ToLowerInvariant() }
}
function Hex($color) {
  $c = [long]$color
  $r = $c % 256; $g = [Math]::Floor($c / 256) % 256; $b = [Math]::Floor($c / 65536) % 256
  return ('{0:X2}{1:X2}{2:X2}' -f [int]$r, [int]$g, [int]$b)
}
function ColorOf([string]$hex) {
  $r = [Convert]::ToInt32($hex.Substring(0, 2), 16); $g = [Convert]::ToInt32($hex.Substring(2, 2), 16); $b = [Convert]::ToInt32($hex.Substring(4, 2), 16)
  return [double]($r + 256 * $g + 65536 * $b)
}
function AppPids { @(Get-Process -Name wps, et, excel -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }) }
# Of `ids`, the processes running now that were started over COM (New-Object): "/Automation -Embedding". A WPS or
# Excel the user started never has it, and a process id reused since is not one.
function ComStarted($ids) {
  $ids = @($ids | Where-Object { $_ })
  if ($ids.Count -eq 0) { return @() }
  $filter = ($ids | ForEach-Object { "ProcessId=$([int]$_)" }) -join ' or '
  return @(Get-CimInstance Win32_Process -Filter $filter -ErrorAction SilentlyContinue | Where-Object { [string]$_.CommandLine -match '(?i)(^|\s)/automation\s+-embedding(\s|$)' } | ForEach-Object { [int]$_.ProcessId })
}

# The workbook windows on this desktop (class EXCEL7), as Window objects.
$script:native = $false
try {
  Add-Type -Namespace QiaoSheet -Name Native -MemberDefinition @'
public delegate bool EnumProc(System.IntPtr h, System.IntPtr l);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, System.IntPtr l);
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool EnumChildWindows(System.IntPtr p, EnumProc f, System.IntPtr l);
[System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] public static extern int GetClassName(System.IntPtr h, System.Text.StringBuilder s, int n);
[System.Runtime.InteropServices.DllImport("oleacc.dll")] public static extern int AccessibleObjectFromWindow(System.IntPtr h, uint id, ref System.Guid iid, [System.Runtime.InteropServices.MarshalAs(System.Runtime.InteropServices.UnmanagedType.IDispatch)] out object o);
public static System.Collections.Generic.List<System.IntPtr> BookWindows() {
  var found = new System.Collections.Generic.List<System.IntPtr>();
  EnumWindows((top, x) => { EnumChildWindows(top, (kid, y) => { var name = new System.Text.StringBuilder(64); GetClassName(kid, name, 64); if (name.ToString() == "EXCEL7") found.Add(kid); return true; }, System.IntPtr.Zero); return true; }, System.IntPtr.Zero);
  return found;
}
public static object WindowObject(System.IntPtr h) { var iid = new System.Guid("00020400-0000-0000-C000-000000000046"); object o; return AccessibleObjectFromWindow(h, 0xFFFFFFF0, ref iid, out o) == 0 ? o : null; }
[System.Runtime.InteropServices.DllImport("ole32.dll")] public static extern int GetRunningObjectTable(int r, out System.Runtime.InteropServices.ComTypes.IRunningObjectTable rot);
[System.Runtime.InteropServices.DllImport("ole32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)] public static extern int CreateFileMoniker(string path, out System.Runtime.InteropServices.ComTypes.IMoniker mk);
// The object a running app registered for the file, or null: nothing is loaded or started (no binding to the file).
public static object RunningFile(string path) {
  System.Runtime.InteropServices.ComTypes.IRunningObjectTable rot; System.Runtime.InteropServices.ComTypes.IMoniker mk; object o;
  if (GetRunningObjectTable(0, out rot) != 0 || rot == null) return null;
  if (CreateFileMoniker(path, out mk) != 0 || mk == null) return null;
  if (rot.IsRunning(mk) != 0) return null;
  return rot.GetObject(mk, out o) == 0 ? o : null;
}
[System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)] public static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFile(string name, uint access, uint share, System.IntPtr sa, uint disposition, uint flags, System.IntPtr template);
[System.Runtime.InteropServices.DllImport("kernel32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, SetLastError = true)] public static extern uint GetFinalPathNameByHandle(Microsoft.Win32.SafeHandles.SafeFileHandle h, System.Text.StringBuilder path, uint n, uint flags);
// Where a path leads now, every junction, symbolic link and mapped part resolved (as GetFinalPathNameByHandle sees
// it), or null. The file is opened for nothing (no read, no write), sharing everything.
public static string RealPath(string path) {
  using (var h = CreateFile(path, 0, 7, System.IntPtr.Zero, 3, 0x02000000, System.IntPtr.Zero)) {
    if (h.IsInvalid) return null;
    var s = new System.Text.StringBuilder(1024);
    uint n = GetFinalPathNameByHandle(h, s, 1024, 0);
    if (n == 0 || n >= 1024) return null;
    var r = s.ToString();
    if (r.StartsWith(@"\\?\UNC\")) return @"\\" + r.Substring(8);
    if (r.StartsWith(@"\\?\")) return r.Substring(4);
    return r;
  }
}
'@
  $script:native = $true
} catch { }

# The workbook at one of `keys` in a running app: { app; wb; prog } or $null. Opens nothing.
function Find-Open($keys) {
  $apps = @()
  foreach ($p in @('Ket.Application', 'Excel.Application')) { try { $apps += [pscustomobject]@{ app = [Runtime.InteropServices.Marshal]::GetActiveObject($p); prog = $p } } catch { } }
  if ($script:native) {
    foreach ($h in [QiaoSheet.Native]::BookWindows()) { try { $w = [QiaoSheet.Native]::WindowObject($h); if ($w) { $apps += [pscustomobject]@{ app = $w.Application; prog = 'window' } } } catch { } }
  }
  foreach ($a in $apps) {
    try {
      $n = Com { $a.app.Workbooks.Count }
      for ($k = 1; $k -le $n; $k++) {
        $b = Com { $a.app.Workbooks.Item($k) }
        if ($keys -contains (PathKey (Com { $b.FullName }))) { return [pscustomobject]@{ app = $a.app; wb = $b; prog = $a.prog } }
      }
    } catch { }
  }
  return $null
}
# Sets an app property for this run, keeping what it was to put back (only what was changed); true when it holds.
$script:appUndo = @()
function Hold($app, [string]$name, $value) {
  $old = $null
  try { $old = $app.$name } catch { return $false }
  if ($old -ne $value) {
    try { $app.$name = $value } catch { return $false }
    $script:appUndo += [pscustomobject]@{ name = $name; old = $old }
  }
  try { return ($app.$name -eq $value) } catch { return $false }
}
# The host gives the file's real path (junctions resolved): it must still lead to itself, else nothing is opened or
# saved (a junction on the way was pointed elsewhere since the host looked, or since the card).
function RealOf([string]$p) { if (-not $script:native) { return $null }; try { return [QiaoSheet.Native]::RealPath($p) } catch { return $null } }
function Moved {
  $now = RealOf $path
  if ($null -eq $now) { return 'its real path cannot be checked' }
  if ((PathKey $now) -ne (PathKey $path)) { return "it leads to $now now" }
  return $null
}
# Whether another program holds the file open.
function Locked([string]$p) { try { $fs = [IO.File]::Open($p, 'Open', 'ReadWrite', 'None'); $fs.Close(); return $false } catch { return $true } }

$raw = New-Object IO.MemoryStream
[Console]::OpenStandardInput().CopyTo($raw)
$in = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString($raw.ToArray()))

$app = $null; $wb = $null; $ws = $null
$own = $false; $opened = $false; $where = ''; $newPids = @(); $alerts = $null; $prog = ''
$result = $null
try {
  $op = [string]$in.op
  $path = [string]$in.path
  # Only this path: a workbook open under another one (through a junction) is not taken for it.
  $keys = @(PathKey $path)
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { Fail 'not_found' "No such file: $path" $null }
  $moved = Moved; if ($moved) { Fail 'moved' "Not opened: $path is not where the host found it ($moved)." $null }
  $writes = ($op -eq 'write' -or $op -eq 'add_row') -and -not $in.dry

  # 1. Already open in a running app? WPS 12 (one window, tabs) puts nothing in the running object table, so
  # GetActiveObject finds none of the files the user opened there; each workbook window (class EXCEL7, Excel's and
  # WPS's alike) hands out its Window object (AccessibleObjectFromWindow, OBJID_NATIVEOM), and every workbook of
  # that app is reached from it. Neither way opens anything.
  $found = Find-Open $keys
  if ($found) { $app = $found.app; $wb = $found.wb; $prog = $found.prog; $where = 'open' }
  elseif (Locked $path) {
    # Held open by something the two ways did not reach (an app without EXCEL7 windows): the running object table
    # has it when a running sheet app registered it. Nothing is bound or loaded (binding would start an app and
    # load the file, macros and all); a hidden one is not the user's window and is left alone.
    try {
      $b = $null; if ($script:native) { $b = [QiaoSheet.Native]::RunningFile($path) }
      $visible = $false; if ($b) { try { $visible = [bool]$b.Application.Visible -and [bool]$b.Windows.Item(1).Visible } catch { } }
      if ($visible) { $app = $b.Application; $wb = $b; $prog = 'moniker'; $where = 'open' }
    } catch { }
  }

  # sheet_show of a file not open: opened as below (macros off), then shown and left open for the user; from the moment
  # it is shown ($keep, and "shown" in the pidFile) that instance is the user's, never one of ours to end. Until then
  # (no such sheet or row, busy, a timeout) it is ours like any other: its book closed, quit, ended by the usual rules.
  $keep = $false
  if (-not $wb) {
    # 2. Not open: a hidden instance of our own. A file locked by some other program is not written.
    if ($writes) {
      if (Locked $path) { Fail 'locked' 'The file is in use by another program (maybe open in another window).' $null }
    }
    $before = AppPids
    # For the host, should this hang: what ran before ("before:"), then what came with New-Object ("own:").
    if ($in.pidFile) { [IO.File]::WriteAllText([string]$in.pidFile, "before:$($before -join ',')`n", [Text.Encoding]::ASCII) }
    # WPS first; input.prefer (the real-machine check only; the host never sets it) puts Excel first.
    $progs = @('Ket.Application', 'Excel.Application'); if ($in.prefer -eq 'Excel.Application') { $progs = @('Excel.Application', 'Ket.Application') }
    foreach ($p in $progs) {
      try { $app = New-Object -ComObject $p; $prog = $p; break } catch { $app = $null }
    }
    if (-not $app) { Fail 'no_app' 'Neither WPS nor Excel could be started.' $null }
    $newPids = @(ComStarted @(AppPids | Where-Object { $before -notcontains $_ }))
    $own = $newPids.Count -gt 0
    if ($in.pidFile) { [IO.File]::AppendAllText([string]$in.pidFile, "own:$($newPids -join ',')`n", [Text.Encoding]::ASCII) }
    if ($own) { try { $app.Visible = $false } catch { }; $null = Hold $app 'DisplayAlerts' $false }
    $ro = -not $writes -and $op -ne 'show'
    # No macro runs (Workbook_Open, Auto_Open, events) in what it opens, in its own instance or the user's. The
    # user's instance keeps its events on (AutomationSecurity alone governs what a program opens): should this run be
    # ended half way, the event macros of the user's own books are not left off.
    $secure = Hold $app 'AutomationSecurity' 3
    if (-not $secure) { Fail 'macros' "$prog would not turn macros off for this run, so Qiao opened nothing." $null }
    if ($own) { $null = Hold $app 'EnableEvents' $false }
    # The user's running app (New-Object handed it back): what it has open already is never closed.
    $already = @()
    if (-not $own) { try { $n = Com { $app.Workbooks.Count }; for ($k = 1; $k -le $n; $k++) { $already += PathKey (Com { $app.Workbooks.Item($k).FullName }) } } catch { } }
    $moved = Moved; if ($moved) { Fail 'moved' "Not opened: $path is not where the host found it ($moved)." $null }
    $wb = Com { $app.Workbooks.Open($path, 0, $ro) }
    if ($already -contains (PathKey (Com { $wb.FullName }))) { $where = 'open' }
    elseif ($op -eq 'show') { $opened = $true; $where = 'launched' }
    else { $opened = $true; if ($own) { $where = 'background' } else { $where = 'user-app' } }
    if ($writes -and (Com { $wb.ReadOnly })) { Fail 'readonly' 'The file opened read-only (in use elsewhere, or read-only on disk).' $null }
  }

  if ($wb) {
    # The sheet.
    $names = @(); $cnt = Com { $wb.Worksheets.Count }
    for ($i = 1; $i -le $cnt; $i++) { $names += [string](Com { $wb.Worksheets.Item($i).Name }) }
    if ($in.sheet) {
      $want = Norm ([string]$in.sheet)
      $hit = @($names | Where-Object { (Norm $_) -eq $want })
      if ($hit.Count -ne 1) { Fail 'no_sheet' "No sheet named '$($in.sheet)'." @{ sheets = $names } }
      $ws = Com { $wb.Worksheets.Item($hit[0]) }
    } else {
      $ws = Com { $wb.ActiveSheet }
      if (-not $ws -or ($names -notcontains [string]$ws.Name)) { $ws = Com { $wb.Worksheets.Item(1) } }
    }
    $sheetName = [string](Com { $ws.Name })

    # Everything used, read in one go (row, column from 1 in the sheet).
    # (A Range or a Value2 array goes through no Com { }: PowerShell would unroll it on the way out.)
    $ur = $null; $vals = $null
    for ($i = 0; $i -lt 40 -and $null -eq $ur; $i++) { try { $ur = $ws.UsedRange } catch { Start-Sleep -Milliseconds 250 } }
    if ($null -eq $ur) { Fail 'busy' 'The sheet app is busy (a cell is being edited or a dialog is open).' $null }
    $r0 = [int](Com { $ur.Row }); $c0 = [int](Com { $ur.Column })
    $nr = [int](Com { $ur.Rows.Count }); $nc = [int](Com { $ur.Columns.Count })
    $lastRow = $r0 + $nr - 1; $lastCol = $c0 + $nc - 1
    if ($nc -gt 200) { $nc = 200; $lastCol = $c0 + 199 }
    for ($i = 0; $i -lt 40; $i++) { try { $vals = $ws.Range($ws.Cells.Item($r0, $c0), $ws.Cells.Item($lastRow, $lastCol)).Value2; break } catch { if ($i -eq 39) { throw }; Start-Sleep -Milliseconds 250 } }
    $grid = $vals -is [Array]
    function V([int]$r, [int]$c) {
      if ($r -lt $r0 -or $r -gt $lastRow -or $c -lt $c0 -or $c -gt $lastCol) { return '' }
      if ($grid) { return (Flat $vals[($r - $r0 + 1), ($c - $c0 + 1)]) } else { return (Flat $vals) }
    }

    # The header row: as given, else the row among the first ten with the most text cells.
    if ($in.header_row) { $hr = [int]$in.header_row } else {
      $hr = $r0; $best = -1
      for ($r = $r0; $r -le [Math]::Min($lastRow, $r0 + 9); $r++) {
        $k = 0; for ($c = $c0; $c -le $lastCol; $c++) { $t = V $r $c; if ($t -ne '' -and $t -notmatch '^[\d.,\-:/ ]+$') { $k++ } }
        if ($k -gt $best) { $best = $k; $hr = $r }
      }
    }
    $headers = @()
    for ($c = $c0; $c -le $lastCol; $c++) { $t = V $hr $c; if ($t -ne '') { $headers += [pscustomobject]@{ col = $c; name = $t } } }
    $headerNames = @($headers | ForEach-Object { $_.name })
    $width = $lastCol
    # The last row with anything in the header's columns.
    $lastData = $hr
    for ($r = $lastRow; $r -gt $hr; $r--) { $any = $false; foreach ($h in $headers) { if ((V $r $h.col) -ne '') { $any = $true; break } }; if ($any) { $lastData = $r; break } }

    function Column([string]$name) {
      $n = Norm $name
      $exact = @($headers | Where-Object { (Norm $_.name) -eq $n })
      if ($exact.Count -eq 1) { return $exact[0] }
      if ($exact.Count -gt 1) { Fail 'no_column' "More than one column is headed '$name'." @{ headers = $headerNames; header_row = $hr; sheet = $sheetName } }
      $part = @($headers | Where-Object { $n -ne '' -and ((Norm $_.name).Contains($n) -or $n.Contains((Norm $_.name))) })
      if ($part.Count -eq 1) { return $part[0] }
      Fail 'no_column' "No column headed '$name'." @{ headers = $headerNames; header_row = $hr; sheet = $sheetName; candidates = @($part | ForEach-Object { $_.name }) }
    }
    function FillOf([int]$r) {
      $rg = $ws.Range($ws.Cells.Item($r, $c0), $ws.Cells.Item($r, $width))
      $ci = Com { $rg.Interior.ColorIndex }
      if ($null -eq $ci -or $ci -is [DBNull]) { return 'mixed' }
      if ([int]$ci -eq -4142) { return 'none' }
      return (Hex (Com { $rg.Interior.Color }))
    }
    function RowOf([int]$r, [bool]$text) {
      $o = [ordered]@{}
      foreach ($h in $headers) {
        $v = V $r $h.col
        # With text: the cell as it is now (after a write the bulk read is stale), as the sheet shows it.
        if ($text) { $cell = $ws.Cells.Item($r, $h.col); $t = [string](Com { $cell.Text }); if ($t -ne '' -and $t -notmatch '^#+$') { $v = $t.Trim() } else { $v = Flat (Com { $cell.Value2 }) } }
        $o[$h.name] = $v
      }
      return [ordered]@{ row = $r; values = $o; fill = (FillOf $r) }
    }
    function Matches($find) {
      $col = Column ([string]$find.column)
      $want = Norm (Flat $find.value)
      $exact = @(); $part = @()
      for ($r = $hr + 1; $r -le $lastData; $r++) {
        $t = Norm (V $r $col.col)
        if ($t -eq '') { continue }
        if ($t -eq $want) { $exact += $r } elseif ($want -ne '' -and $t.Contains($want)) { $part += $r }
      }
      if ($exact.Count -gt 0) { return @{ rows = $exact; how = 'exact'; col = $col } }
      return @{ rows = $part; how = 'partial'; col = $col }
    }
    function One($find) {
      $m = Matches $find
      if ($m.rows.Count -eq 1) { return $m }
      $cands = @($m.rows | Select-Object -First 10 | ForEach-Object { RowOf $_ $false })
      if ($m.rows.Count -eq 0) {
        $seen = @(); for ($r = $hr + 1; $r -le $lastData -and $seen.Count -lt 40; $r++) { $t = V $r $m.col.col; if ($t -ne '' -and $seen -notcontains $t) { $seen += $t } }
        Fail 'no_match' "No row has '$(Flat $find.value)' in column '$($m.col.name)'." @{ column = $m.col.name; values = $seen; header_row = $hr; sheet = $sheetName }
      }
      Fail 'many' "$($m.rows.Count) rows match '$(Flat $find.value)' in column '$($m.col.name)'." @{ column = $m.col.name; candidates = $cands; header_row = $hr; sheet = $sheetName }
    }
    # A value as the cell should read back. Text: exactly that text (the leading "'" that makes it text is no part of
    # it), nothing like it; a number: that number; true / false: that.
    function Same($want, $cell) {
      $v2 = $cell.Value2
      if ($null -eq $want -or ($want -is [string] -and $want -eq '')) { return ((Flat $v2) -eq '') }
      if ($want -is [string]) { $w = Unmark $want; return ($v2 -is [string] -and ($v2 -ceq $w -or (Unmark $v2) -ceq $w)) }
      if ($want -is [bool]) { return ($v2 -is [bool] -and $v2 -eq $want) }
      return ($v2 -is [double] -and [Math]::Abs([double]$want - $v2) -lt 1e-9)
    }
    function SetCell($cell, $value) {
      if ($null -eq $value -or ($value -is [string] -and $value -eq '')) { $null = $cell.ClearContents(); return }
      $value = Mark $value
      if ($value -is [int] -or $value -is [long] -or $value -is [decimal]) { $cell.Value2 = [double]$value; return }
      $cell.Value2 = $value
    }

    # What the cell will hold, whole (not trimmed): without the leading "'" that makes it text.
    function Shown($v) { if ($v -is [string]) { return (Unmark $v) }; return (Flat $v) }

    $base = [ordered]@{ ok = $true; op = $op; path = $path; sheet = $sheetName; sheets = $names; where = $where; app = $prog; header_row = $hr; headers = $headerNames }

    if ($op -eq 'read') {
      $limit = 20; if ($in.rows) { $limit = [Math]::Max(1, [Math]::Min(200, [int]$in.rows)) }
      if ($in.find) {
        $m = Matches $in.find
        $list = @($m.rows)
        $base.match = $m.how; $base.total = $list.Count
      } else {
        $list = @(); for ($r = $hr + 1; $r -le $lastData; $r++) { $list += $r }
        $base.total = $list.Count
      }
      $text = $list.Count -le 30
      $base.rows = @($list | Select-Object -First $limit | ForEach-Object { RowOf $_ $text })
      $base.last_row = $lastData
      $result = $base
    }
    elseif ($op -eq 'write' -or $op -eq 'add_row') {
      # What goes where, every column checked before anything is touched.
      $spec = $in.set; if ($op -eq 'add_row') { $spec = $in.values }
      $plan = @()
      foreach ($p in $spec.PSObject.Properties) { $plan += [pscustomobject]@{ col = (Column $p.Name); value = $p.Value } }
      $fill = [string]$in.fill
      if ($op -eq 'write') {
        $m = One $in.find
        $row = $m.rows[0]; $base.match = $m.how
        $base.key = [ordered]@{ column = $m.col.name; value = (V $row $m.col.col) }
      } else {
        if ($in.after) { $m = One $in.after; $anchor = $m.rows[0]; $base.match = $m.how } else { $anchor = $lastData }
        $row = $anchor + 1
        $base.after_row = $anchor
      }
      $base.row = $row
      if ($op -eq 'write') {
        # The card's answer was given on what the row held then: still the same row, still the same cells?
        if ($in.expect) {
          if ([int]$in.expect.row -ne $row) { Fail 'changed' "The row moved since it was shown (was row $($in.expect.row), now row $row)." $null }
          foreach ($e in $in.expect.before.PSObject.Properties) { $c = Column $e.Name; if ((V $row $c.col) -ne (Flat $e.Value)) { Fail 'changed' "Column '$($e.Name)' of row $row changed since it was shown." $null } }
        }
        $base.before = (RowOf $row $true)
      } else {
        # The card showed the row it goes after and how many rows there were: both still so?
        if ($in.expect) {
          if ([int]$in.expect.after_row -ne $anchor -or [int]$in.expect.last_row -ne $lastData) { Fail 'changed' "The rows changed since it was shown (was after row $($in.expect.after_row) of $($in.expect.last_row), now after row $anchor of $lastData)." $null }
        }
        $base.last_row = $lastData
        $base.anchor = (RowOf $anchor $true)
        $base.formula_columns = @($headers | Where-Object { [bool](Com { $ws.Cells.Item($anchor, $_.col).HasFormula }) } | ForEach-Object { $_.name })
      }
      $base.changes = @($plan | ForEach-Object { [ordered]@{ column = $_.col.name; before = $(if ($op -eq 'write') { V $row $_.col.col } else { '' }); after = (Shown $_.value) } })
      if ($fill) { $base.fill_to = $fill }
      if ($in.dry) { $base.dry = $true; $result = $base }
      else {
        $moved = Moved; if ($moved) { Fail 'moved' "Not written: $path is not where the host found it ($moved)." $null }
        $undo = @(); $wasSaved = [bool](Com { $wb.Saved })
        $base.had_unsaved = -not $wasSaved
        if (-not $own -and $where -eq 'open') { try { $alerts = $app.DisplayAlerts; $app.DisplayAlerts = $false } catch { $alerts = $null } }
        if ($op -eq 'add_row') {
          # Shift down, format from the row above (xlShiftDown, xlFormatFromLeftOrAbove).
          $null = Com { $ws.Rows.Item($row).Insert(-4121, 0) }
        }
        foreach ($p in $plan) {
          $cell = $ws.Cells.Item($row, $p.col.col)
          $undo += [pscustomobject]@{ cell = $cell; formula = (Com { $cell.Formula }) }
          Com { SetCell $cell $p.value }
        }
        $fillCells = @()
        if ($fill) {
          for ($c = $c0; $c -le $width; $c++) {
            $cell = $ws.Cells.Item($row, $c)
            $fillCells += [pscustomobject]@{ cell = $cell; ci = (Com { $cell.Interior.ColorIndex }); color = (Com { $cell.Interior.Color }) }
            if ($fill -eq 'none') { Com { $cell.Interior.ColorIndex = -4142 } } else { $col = ColorOf $fill; Com { $cell.Interior.Color = $col } }
          }
        }
        # Read back every cell written, and the fill cell by cell.
        $bad = @(); $back = [ordered]@{}
        foreach ($p in $plan) {
          $cell = $ws.Cells.Item($row, $p.col.col)
          $back[$p.col.name] = ([string](Com { $cell.Text })).Trim()
          if (-not (Com { Same $p.value $cell })) { $bad += [ordered]@{ column = $p.col.name; wanted = (Flat $p.value); got = $back[$p.col.name] } }
        }
        foreach ($f in $fillCells) {
          if ($fill -eq 'none') { $ok = ([int](Com { $f.cell.Interior.ColorIndex }) -eq -4142) } else { $ok = ((Hex (Com { $f.cell.Interior.Color })) -eq $fill.ToUpperInvariant()) }
          if (-not $ok) { $bad += [ordered]@{ column = "fill@col$([int]$f.cell.Column)"; wanted = $fill; got = (FillOf $row) } }
        }
        # Saved by path: the path must still lead to the file it was read from.
        $moved = Moved
        if ($bad.Count -gt 0 -or $moved) {
          # Put it back as it was, nothing saved.
          if ($op -eq 'add_row') { $null = Com { $ws.Rows.Item($row).Delete() } }
          else {
            foreach ($u in $undo) { Com { $u.cell.Formula = $u.formula } }
            foreach ($f in $fillCells) { if ([int]$f.ci -eq -4142) { Com { $f.cell.Interior.ColorIndex = -4142 } } else { Com { $f.cell.Interior.Color = $f.color } } }
          }
          if ($wasSaved) { try { $wb.Saved = $true } catch { } }
          if ($moved) { Fail 'moved' "Not saved: $path is not where the host found it ($moved); the row was put back." $null }
          Fail 'readback' 'What was read back is not what was to be written; the row was put back and nothing was saved.' @{ mismatches = $bad; row = $row }
        }
        Com { $wb.Save() }
        $base.saved = [bool](Com { $wb.Saved })
        $base.after = (RowOf $row $true)
        $base.readback = $back
        if ($where -eq 'open') {
          # In place: the user's window stays as it is, only the changed row is selected on its sheet.
          try { if ((Com { $wb.ActiveSheet.Name }) -eq $sheetName) { $null = $ws.Range($ws.Cells.Item($row, $c0), $ws.Cells.Item($row, $width)).Select() } } catch { }
        }
        $result = $base
      }
    }
    elseif ($op -eq 'show') {
      $row = $null
      if ($in.find) { $m = One $in.find; $row = $m.rows[0] }
      try { $app.Visible = $true } catch { }
      # Shown: left to the user from here on. It stays when this script lets go of it, and the host never ends it.
      if ($where -eq 'launched') {
        try { $app.UserControl = $true } catch { }
        $keep = $true; $opened = $false
        if ($in.pidFile) { try { [IO.File]::AppendAllText([string]$in.pidFile, "shown`n", [Text.Encoding]::ASCII) } catch { } }
      }
      try { $null = $wb.Activate() } catch { }
      try { $null = $ws.Activate() } catch { }
      $selected = $false
      if ($row) {
        try { $null = $app.Goto($ws.Cells.Item($row, $c0), $true); $null = $ws.Range($ws.Cells.Item($row, $c0), $ws.Cells.Item($row, $width)).Select(); $selected = $true } catch { }
      }
      # Bring its window to the front (a background process may not take the foreground without the ALT nudge).
      $front = $false
      try {
        Add-Type -Namespace QiaoSheet -Name W -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int n); [DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h); [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, int f, int e);'
        $h = [IntPtr]::Zero
        try { $h = [IntPtr][long]$app.Hwnd } catch { }
        if ($h -eq [IntPtr]::Zero) {
          $leaf = [IO.Path]::GetFileNameWithoutExtension($path)
          $pr = Get-Process -Name wps, et, excel -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$leaf*" } | Select-Object -First 1
          if ($pr) { $h = $pr.MainWindowHandle }
        }
        if ($h -ne [IntPtr]::Zero) {
          if ([QiaoSheet.W]::IsIconic($h)) { $null = [QiaoSheet.W]::ShowWindow($h, 9) }
          [QiaoSheet.W]::keybd_event(0x12, 0, 0, 0); $front = [QiaoSheet.W]::SetForegroundWindow($h); [QiaoSheet.W]::keybd_event(0x12, 0, 2, 0)
        }
      } catch { }
      $result = [ordered]@{ ok = $true; op = 'show'; path = $path; sheet = $sheetName; where = $where; app = $prog; row = $row; selected = $selected; foreground = $front }
    }
    else { Fail 'bad_input' "Unknown op '$op'." $null }
  }
}
catch {
  $msg = $_.Exception.Message
  if ($msg.StartsWith('QIAOFAIL:')) { $result = ConvertFrom-Json $msg.Substring(9) }
  else { $result = [ordered]@{ ok = $false; error = 'com'; message = "$msg (sheet.ps1 line $($_.InvocationInfo.ScriptLineNumber))" } }
}
finally {
  if ($null -ne $alerts) { try { $app.DisplayAlerts = $alerts } catch { } }
  if ($opened -and $wb) { try { $null = $wb.Close($false) } catch { } }
  # The app's settings back as they were, after its workbook is closed (no close event ran either).
  if ($app) { for ($i = $script:appUndo.Count - 1; $i -ge 0; $i--) { try { $app.($script:appUndo[$i].name) = $script:appUndo[$i].old } catch { } } }
  $left = @(); $quit = $false
  if ($own -and $app -and -not $keep) {
    # Workbooks not its own in its instance (the user opened one there meanwhile), or not known: it is the user's
    # now, and nothing of it is ended.
    $others = -1; try { $others = [int]$app.Workbooks.Count } catch { }
    if ($others -eq 0) { try { $null = $app.Quit() } catch { }; $quit = $true }
    elseif ($others -gt 0) { try { $app.Visible = $true } catch { } }
  }
  foreach ($o in @($ws, $wb, $app)) { if ($o) { try { $null = [Runtime.InteropServices.Marshal]::ReleaseComObject($o) } catch { } } }
  $ws = $null; $wb = $null; $app = $null
  [GC]::Collect(); [GC]::WaitForPendingFinalizers(); [GC]::Collect()
  if ($own -and $newPids.Count -gt 0 -and -not $keep) {
    # Our own instance only, and only once it was told to quit with nothing else in it: wait for it to go, then
    # end what is left of it (still started over COM: not a process id reused since), and look again.
    if ($quit) {
      $deadline = (Get-Date).AddSeconds(8)
      while ((Get-Date) -lt $deadline -and @(Get-Process -Id $newPids -ErrorAction SilentlyContinue).Count -gt 0) { Start-Sleep -Milliseconds 300 }
      foreach ($id in (ComStarted @(Get-Process -Id $newPids -ErrorAction SilentlyContinue | ForEach-Object { $_.Id }))) { try { Stop-Process -Id $id -Force -ErrorAction Stop } catch { } }
      Start-Sleep -Milliseconds 300
    }
    $left = @(Get-Process -Id $newPids -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  }
  if ($null -eq $result) { $result = [ordered]@{ ok = $false; error = 'com'; message = 'no result' } }
  if ($keep) { $own = $false; $newPids = @() }
  if ($result -is [Collections.IDictionary]) { $result['own_instance'] = $own; $result['left_running'] = $left; $result['ended'] = @($newPids | Where-Object { $left -notcontains $_ }) }
  else { $result | Add-Member -NotePropertyName own_instance -NotePropertyValue $own -Force; $result | Add-Member -NotePropertyName left_running -NotePropertyValue $left -Force }
  Out-Result $result
}

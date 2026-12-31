//go:build windows

package app

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// qiaoRegKey holds InstallDir, the folder Qiao is installed in.
const qiaoRegKey = `Software\Qiao`

func readRegInstallDir() string {
	k, err := registry.OpenKey(registry.CURRENT_USER, qiaoRegKey, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer k.Close()
	v, _, err := k.GetStringValue("InstallDir")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(v)
}

var procRegDeleteTreeW = windows.NewLazySystemDLL("advapi32.dll").NewProc("RegDeleteTreeW")

// deleteRegTree deletes HKCU\<path> with everything under it. A key that
// is not there is not an error.
func deleteRegTree(path string) error {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	r, _, _ := procRegDeleteTreeW.Call(uintptr(windows.HKEY_CURRENT_USER), uintptr(unsafe.Pointer(p)))
	if r != 0 && windows.Errno(r) != windows.ERROR_FILE_NOT_FOUND {
		return windows.Errno(r)
	}
	// RegDeleteTreeW with a subkey removes the key itself too; this only
	// catches a Windows that leaves the emptied key.
	if err := registry.DeleteKey(registry.CURRENT_USER, path); err != nil && err != registry.ErrNotExist {
		return err
	}
	return nil
}

// clearRegInstallDir drops a stale InstallDir value (the key may hold
// other things, Wails' notification settings).
func clearRegInstallDir() error {
	k, err := registry.OpenKey(registry.CURRENT_USER, qiaoRegKey, registry.SET_VALUE)
	if err != nil {
		return nil
	}
	defer k.Close()
	if err := k.DeleteValue("InstallDir"); err != nil && err != registry.ErrNotExist {
		return err
	}
	return nil
}

func writeRegInstallDir(dir string) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, qiaoRegKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	return k.SetStringValue("InstallDir", dir)
}

// localAppData is %LOCALAPPDATA%.
func localAppData() (string, error) {
	if p, err := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0); err == nil && p != "" {
		return p, nil
	}
	return os.UserCacheDir()
}

func layoutStatePath() string { return filepath.Join(dshGoDir(), layoutStateName) }

// layoutInputsNow reads what resolveLayout decides from.
func layoutInputsNow() (layoutInputs, bool) {
	roaming := dshGoDir()
	local, err := localAppData()
	if err != nil || local == "" {
		// No %LOCALAPPDATA%: stay in the one folder, as before.
		log.Printf("layout: no local app data folder (%v); keeping %s", err, roaming)
		return layoutInputs{}, false
	}
	in := layoutInputs{
		Roaming:        roaming,
		LocalDefault:   filepath.Join(local, productDisplayName),
		InstallDefault: filepath.Join(local, "Programs", productDisplayName),
		RegInstall:     readRegInstallDir(),
	}
	if st, err := readLayoutState(layoutStatePath()); err == nil {
		in.State = st
	} else if !os.IsNotExist(err) {
		log.Printf("layout: %s: %v", layoutStateName, err)
	}
	in.Legacy = pathExists(filepath.Join(roaming, installExeName)) ||
		pathExists(filepath.Join(roaming, runtimeDirName))
	for _, name := range homeEntries {
		in.Legacy = in.Legacy || pathExists(filepath.Join(roaming, name))
	}
	return in, true
}

func loadWindowsLayout() dirLayout {
	in, ok := layoutInputsNow()
	if !ok {
		return singleFolderLayout()
	}
	return resolveLayout(in)
}

func platformLayout() dirLayout {
	l := loadWindowsLayout()
	setActiveLayout(l)
	return l
}

// firstInstallDue is set by prepareLayout when this exe was started on a
// computer with no Qiao: the prep page offers the install folder first.
var firstInstallDue bool

// prepareLayout runs before anything touches Qiao's folders (even qiao.log):
// it settles where they are and, for an install still in the old single
// %APPDATA%\Qiao, moves them (design §8). It reports true when this start
// must exit: a new client was started from the new install folder, or another
// start is in the middle of the move.
func prepareLayout() bool {
	holdEarlyLog()
	in, ok := layoutInputsNow()
	if !ok {
		setActiveLayout(singleFolderLayout())
		return false
	}
	if wantsUninstall(os.Args) || skipSelfInstall() {
		setActiveLayout(resolveLayout(in))
		return false
	}
	// An InstallDir an uninstall could not delete (Wails' subkey under
	// Software\Qiao before deleteRegTree) must not hide the first-install
	// page or send the install to a folder that is gone.
	if staleInstallDir(in, pathExists(filepath.Join(in.RegInstall, installExeName)), installedVersion()) {
		log.Printf("layout: InstallDir %s is left from an uninstall; ignoring it", in.RegInstall)
		if err := clearRegInstallDir(); err != nil {
			log.Printf("layout: clear InstallDir: %v", err)
		}
		in.RegInstall = ""
		// Kept when a data-keeping uninstall wrote it: it says where the
		// data is, and that the next install is a first install.
		if in.State != nil && !in.State.Uninstalled {
			_ = os.Remove(layoutStatePath())
			in.State = nil
		}
	}
	setActiveLayout(resolveLayout(in))
	exe, err := currentExe()
	if err != nil {
		log.Printf("layout: %v", err)
		return false
	}
	st := in.State
	switch {
	case firstInstallFor(in, installedVersion()):
		// Before the phases: a data-keeping uninstall leaves layout.json
		// (phase done) behind for the reinstall.
		firstInstallDue = true
	case st != nil && st.Phase == phaseDone:
		layoutChores(st, exe)
		return false
	case st != nil && (st.Phase == phaseMoving || st.Phase == phaseMoved):
		return migrateLayout(in, exe)
	case in.Legacy && sameFilePath(filepath.Dir(exe), in.Roaming):
		return migrateLayout(in, exe)
	case in.Legacy:
		// Started from elsewhere (a download) on a computer with an old
		// install: self-install puts it into the old folder as before, and
		// that start moves everything.
		return false
	}
	return false
}

// otherClientsRunning reports a Qiao client other than this one running
// from the install folder or the old one.
func otherClientsRunning() bool {
	hs := runningInstalledClients()
	closeHandles(hs)
	return len(hs) > 0
}

// lockLayout keeps two clients started at once from migrating together.
func lockLayout() (func(), bool) {
	name, err := windows.UTF16PtrFromString(`Local\QiaoLayoutMigration`)
	if err != nil {
		return nil, false
	}
	h, err := windows.CreateMutex(nil, false, name)
	if err != nil && h == 0 {
		return nil, false
	}
	ev, _ := windows.WaitForSingleObject(h, 0)
	if ev != windows.WAIT_OBJECT_0 && ev != uint32(windows.WAIT_ABANDONED) {
		_ = windows.CloseHandle(h)
		return nil, false
	}
	return func() {
		_ = windows.ReleaseMutex(h)
		_ = windows.CloseHandle(h)
	}, true
}

// migrateLayout moves an old install out of %APPDATA%\Qiao: user data
// (renamed only) to %LOCALAPPDATA%\Qiao, program files to the default
// install folder, then qiao.exe, the registry, shortcuts and PATH. Every
// step is recorded in layout.json first, so a start after a crash goes on.
func migrateLayout(in layoutInputs, exe string) bool {
	unlock, ok := lockLayout()
	if !ok {
		// Another start is moving the folders right now and starts the
		// client when it is done. Going on here, before Wails' single-instance
		// check exists, would run on a half-moved layout (dsh making a fresh
		// home in the old place, a runtime downloaded there): quit instead.
		log.Printf("layout: another start is moving Qiao's folders; leaving it to that one")
		return true
	}
	defer unlock()
	// Updated from the old version: it is still quitting and holds its files.
	waitForOldClient()
	if otherClientsRunning() {
		if in.State != nil && in.State.Phase == phaseMoving {
			// Half moved and the other client is using it: do not start a
			// second client on that layout. (Once moved, the layout is whole
			// and this start goes on; the single-instance check brings the
			// running client forward.)
			log.Printf("layout: another Qiao is running on a half-moved layout; quitting")
			return true
		}
		log.Printf("layout: another Qiao is running; moving the folders at a later start")
		return false
	}
	save := func(st *layoutState) error { return writeLayoutState(layoutStatePath(), st) }
	st := in.State
	if st == nil {
		st = &layoutState{Phase: phaseMoving, From: in.Roaming, Install: in.InstallDefault, Local: in.LocalDefault}
		// The marker goes down before the first rename.
		if err := save(st); err != nil {
			log.Printf("layout: cannot record the move (%v); staying in %s", err, in.Roaming)
			return false
		}
		log.Printf("layout: moving Qiao out of %s (program → %s, data → %s)", st.From, st.Install, st.Local)
	}
	if st.Phase == phaseMoving {
		moves := planLayoutMoves(st.From, st.Install, st.Local, dirNames(st.From))
		if err := runLayoutMoves(st, moves, save); err != nil {
			log.Printf("layout: cannot record the move (%v); going on at the next start", err)
			setActiveLayout(loadWindowsLayout())
			return false
		}
		linkOldHomes(st)
		repointWorkspaceRecords(st)
		st.Phase = phaseMoved
		if err := save(st); err != nil {
			log.Printf("layout: %v", err)
			setActiveLayout(loadWindowsLayout())
			return false
		}
	}
	setActiveLayout(resolveLayout(layoutInputs{Roaming: in.Roaming, LocalDefault: in.LocalDefault, InstallDefault: in.InstallDefault, State: st}))
	return finishLayoutMove(st, exe, save)
}

// finishLayoutMove puts qiao.exe into the install folder and points the
// registry, shortcuts and PATH at it. A copy that fails (antivirus) leaves
// everything pointing at the old exe, which goes on running with the new
// folders; the next start tries again.
func finishLayoutMove(st *layoutState, exe string, save func(*layoutState) error) bool {
	dest := filepath.Join(st.Install, installExeName)
	if !sameFilePath(exe, dest) {
		if err := copyOverInstalled(exe, dest); err != nil {
			log.Printf("layout: copy qiao.exe to %s: %v; running from %s for now", st.Install, err, exe)
			return false
		}
	}
	_ = os.WriteFile(filepath.Join(st.Install, installMarkerName), nil, 0o644)
	if err := writeRegInstallDir(st.Install); err != nil {
		log.Printf("layout: InstallDir: %v", err)
		return false
	}
	if err := writeUninstallRegistry(dest, st.Install); err != nil {
		log.Printf("layout: uninstall entry: %v", err)
	}
	// The login entry, at the new exe (autostart.go).
	syncAutostart(false)
	oldExe := filepath.Join(st.From, installExeName)
	if err := repointShortcuts(oldExe, dest); err != nil {
		log.Printf("layout: shortcuts: %v", err)
	}
	if err := mutateUserPath(func(path string) (string, bool) {
		return replaceUserPATH(path, filepath.Join(st.From, "bin"), filepath.Join(st.Install, "bin"))
	}); err != nil {
		log.Printf("layout: PATH: %v", err)
	}
	st.Phase = phaseDone
	if err := save(st); err != nil {
		log.Printf("layout: %v", err)
	}
	log.Printf("layout: Qiao now runs from %s", st.Install)
	if sameFilePath(exe, dest) {
		return false
	}
	if err := startUpdatedClient(dest); err != nil {
		log.Printf("layout: start %s: %v; trying cmd start", dest, err)
		if err := startDetached(dest); err != nil {
			log.Printf("layout: start %s: %v; this client goes on", dest, err)
			return false
		}
	}
	return true
}

// repointShortcuts points every shortcut to the old exe (desktop, Start
// menu, pinned to the taskbar) at the new one, and makes the desktop one if
// there is none. Their icon is the one picked in 设置 → 外观 「应用图标」
// (appIconShortcutLocation), else the new exe's.
func repointShortcuts(oldExe, newExe string) error {
	desktop, err := userDesktopDir()
	if err != nil {
		return err
	}
	var dirs []string
	dirs = append(dirs, desktop)
	if p, err := windows.KnownFolderPath(windows.FOLDERID_Programs, 0); err == nil {
		dirs = append(dirs, p)
	}
	if p, err := windows.KnownFolderPath(windows.FOLDERID_RoamingAppData, 0); err == nil {
		dirs = append(dirs, filepath.Join(p, `Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar`))
		dirs = append(dirs, filepath.Join(p, `Microsoft\Internet Explorer\Quick Launch\User Pinned\StartMenu`))
	}
	quoted := make([]string, len(dirs))
	for i, d := range dirs {
		quoted[i] = psSingle(d)
	}
	ps := fmt.Sprintf(
		`$old = %s; $new = %s; $sh = New-Object -ComObject WScript.Shell; foreach ($d in @(%s)) { if (Test-Path -LiteralPath $d) { Get-ChildItem -LiteralPath $d -Filter *.lnk -Recurse -ErrorAction SilentlyContinue | ForEach-Object { try { $l = $sh.CreateShortcut($_.FullName); if ($l.TargetPath -ieq $old) { $l.TargetPath = $new; $l.WorkingDirectory = %s; $l.IconLocation = %s; $l.Save() } } catch {} } } }`,
		psSingle(oldExe), psSingle(newExe), strings.Join(quoted, ","), psSingle(filepath.Dir(newExe)), psSingle(appIconShortcutLocation(newExe)),
	)
	cmd := exec.Command("powershell", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps)
	cmd.SysProcAttr = hiddenProcAttr(0)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(out)))
	}
	// The desktop and Start menu ones are made if missing (the Start menu
	// one is new with this layout).
	var first error
	for _, lnk := range qiaoShortcutPaths() {
		if err := ensureShortcut(lnk, newExe); err != nil && first == nil {
			first = err
		}
	}
	return first
}

// linkOldHomes leaves a junction where each folder of dsh homes
// (homeEntries: workspaces, accounts) was: dsh keeps absolute paths in its
// home (a Bot's work folder, session folders, the schedule), and they must go
// on opening after the move. Nothing is done for a folder whose old place
// holds anything (it was kept there), or that was never in the old place
// (accounts made after the move).
func linkOldHomes(st *layoutState) {
	for _, name := range movedHomeEntries(st) {
		linkOldHome(filepath.Join(st.From, name), filepath.Join(st.Local, name))
	}
}

func linkOldHome(link, target string) {
	if sameFilePath(link, target) || !pathExists(target) {
		return
	}
	// An empty folder there is a junction that was never finished (a crash
	// inside makeJunction): finish it. Anything with content is left alone.
	if emptyPlainDir(link) {
		if err := os.Remove(link); err != nil {
			log.Printf("layout: remove empty %s: %v", link, err)
			return
		}
	}
	if pathExists(link) {
		return
	}
	if err := makeJunction(link, target); err != nil {
		log.Printf("layout: link %s → %s: %v", link, target, err)
		return
	}
	log.Printf("layout: linked %s → %s", link, target)
}

// layoutChores runs at a start after the migration finished: user data left
// in the old folder gets one more try at moving, and the old qiao.exe and
// program files left there are deleted. Nothing runs while another client
// does (it may still be the old exe).
func layoutChores(st *layoutState, exe string) {
	if st.From == "" || sameFilePath(st.From, st.Install) || pathUnderDir(exe, st.From) {
		return
	}
	unlock, ok := lockLayout()
	if !ok {
		return
	}
	defer unlock()
	if otherClientsRunning() {
		return
	}
	changed := moveLateDataEntries(st)
	if len(st.Kept) > 0 && retryKeptData(st) {
		changed = true
	}
	if changed {
		if err := writeLayoutState(layoutStatePath(), st); err != nil {
			log.Printf("layout: %v", err)
		}
		setActiveLayout(loadWindowsLayout())
	}
	linkOldHomes(st)
	repointWorkspaceRecords(st)
	left := oldInstallLeftovers(st.From, dirNames(st.From))
	if len(left) == 0 {
		return
	}
	// A runtime left behind is tens of thousands of files: not on the way
	// to the window.
	go func() {
		for _, p := range left {
			if err := removeAllNoFollow(p); err != nil {
				log.Printf("layout: remove old %s: %v", p, err)
			} else {
				log.Printf("layout: removed old %s", p)
			}
		}
	}()
}

func firstInstallPending() bool { return firstInstallDue }

// markLayoutUninstalled records a data-keeping uninstall in layout.json
// (layoutState.Uninstalled). No layout.json (the old single folder): its
// workspaces make the next qiao.exe the old install's self-install, which
// puts the program back next to them.
func markLayoutUninstalled() {
	path := layoutStatePath()
	st, err := readLayoutState(path)
	if err != nil {
		return
	}
	st.Uninstalled = true
	st.InstallKB = 0
	if err := writeLayoutState(path, st); err != nil {
		log.Printf("uninstall: %s: %v", layoutStateName, err)
	}
}

// firstInstallEnv checks a folder picked for the first install.
func firstInstallEnv() installTargetEnv {
	var sys []string
	for _, k := range []string{"ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "SystemRoot", "windir", "ProgramData"} {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			sys = append(sys, v)
		}
	}
	for _, id := range []*windows.KNOWNFOLDERID{windows.FOLDERID_ProgramFiles, windows.FOLDERID_ProgramFilesX86, windows.FOLDERID_Windows, windows.FOLDERID_ProgramData} {
		if p, err := windows.KnownFolderPath(id, 0); err == nil && p != "" {
			sys = append(sys, p)
		}
	}
	l := currentLayout()
	return installTargetEnv{
		SystemDirs: sys,
		DataDirs:   []string{l.Local, l.Roaming},
		Network:    isNetworkPath,
		FreeBytes:  freeDiskBytes,
		Writable:   probeWritable,
	}
}

// isNetworkPath reports a folder on a mapped network drive.
func isNetworkPath(dir string) bool {
	vol := filepath.VolumeName(dir)
	if vol == "" || strings.HasPrefix(vol, `\\`) {
		return true
	}
	root, err := windows.UTF16PtrFromString(vol + `\`)
	if err != nil {
		return false
	}
	return windows.GetDriveType(root) == windows.DRIVE_REMOTE
}

// performFirstInstall puts this exe into dir and records the install
// (registry, layout.json, shortcuts). The installer then fetches the
// components and starts it (launchInstalledClient).
func performFirstInstall(dir string) error {
	src, err := currentExe()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	// The marker first: a copy that stops halfway must still leave a folder
	// the chooser takes as Qiao's (isQiaoInstallDir).
	if err := os.WriteFile(filepath.Join(dir, installMarkerName), nil, 0o644); err != nil {
		return err
	}
	dest := filepath.Join(dir, installExeName)
	if err := copyOverInstalled(src, dest); err != nil {
		return err
	}
	l := currentLayout()
	st := firstInstallState(l, dir)
	if err := writeLayoutState(layoutStatePath(), st); err != nil {
		return err
	}
	if err := writeRegInstallDir(dir); err != nil {
		return err
	}
	setActiveLayout(dirLayout{Install: dir, Local: st.Local, Roaming: l.Roaming, Kept: copyKept(st.Kept)})
	if err := ensureInstallMetadata(); err != nil {
		log.Printf("first install: %v", err)
	}
	// Start at login, in the background: on by default (autostart.go).
	syncAutostart(true)
	return nil
}

// launchInstalledClient starts the client the installer put in place; it
// waits for this process to exit (QIAO_UPDATE_FROM_PID) before taking the
// single-instance lock.
func launchInstalledClient() error {
	dest := installExePath()
	if err := startUpdatedClient(dest); err != nil {
		log.Printf("first install: start %s: %v; trying cmd start", dest, err)
		return startDetached(dest)
	}
	return nil
}

// sizeTimer debounces noteInstallSizeChanged: Office and bsk often finish
// right after the runtime.
var (
	sizeMu    sync.Mutex
	sizeTimer *time.Timer
)

// noteInstallSizeChanged records the install folder's size for the apps
// list a little after a component install (recordInstallSize).
func noteInstallSizeChanged() {
	sizeMu.Lock()
	defer sizeMu.Unlock()
	if sizeTimer != nil {
		sizeTimer.Stop()
	}
	sizeTimer = time.AfterFunc(10*time.Second, recordInstallSize)
}

// recordInstallSize walks the install folder once, keeps the size in
// layout.json and puts it into the uninstall entry's EstimatedSize.
func recordInstallSize() {
	l := currentLayout()
	if sameFilePath(l.Install, l.Roaming) {
		return
	}
	kb := installSizeBytes(l.Install) / 1024
	path := layoutStatePath()
	st, err := readLayoutState(path)
	if err != nil {
		return
	}
	st.InstallKB = kb
	if err := writeLayoutState(path, st); err != nil {
		log.Printf("install size: %v", err)
		return
	}
	k, err := registry.OpenKey(registry.CURRENT_USER, uninstallRegKey, registry.SET_VALUE)
	if err != nil {
		return
	}
	defer k.Close()
	var exeBytes int64
	if fi, err := os.Stat(filepath.Join(l.Install, installExeName)); err == nil {
		exeBytes = fi.Size()
	}
	_ = k.SetDWordValue("EstimatedSize", estimatedSizeKB(kb, exeBytes))
	log.Printf("install size: %d MB", kb>>10)
}

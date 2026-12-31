//go:build windows

package app

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// uninstallRegKey is this edition's own entry in the installed apps list, so it does not
// overwrite the commercial Qiao client's when both are installed.
const uninstallRegKey = `Software\Microsoft\Windows\CurrentVersion\Uninstall\` + productDisplayName

func handleAppLifecycle() bool {
	// --uninstall is handled in Run (uninstall_window.go) before this.
	if skipSelfInstall() {
		return false
	}
	return selfInstallWindows()
}

func selfInstallWindows() bool {
	// No Qiao here (or only what a data-keeping uninstall left): the
	// first-install window runs (Run), never a silent copy.
	if firstInstallPending() {
		return false
	}
	src, err := currentExe()
	if err != nil {
		log.Printf("self-install: %v", err)
		return false
	}
	dest := installExePath()
	if isInstalledExe(src) {
		removeOldInstallExes(dest)
		if err := ensureInstallMetadata(); err != nil {
			log.Printf("self-install: %v", err)
		}
		return false
	}
	// The qiao.exe a migration left in the old %APPDATA%\Qiao (kept so
	// shortcuts it could not repoint still work): open the installed client,
	// whatever versions the registry says, never copy this one over it.
	if oldInstallTrampoline(src) {
		log.Printf("self-install: %s is the old location; opening %s", src, dest)
		if err := startDetached(dest); err != nil {
			log.Printf("self-install launch: %v", err)
			return false
		}
		return true
	}
	// A computer with no Qiao: the prep page asks for the folder first
	// (firstinstall.go).
	if firstInstallPending() {
		return false
	}
	// An older qiao.exe started from anywhere (an old zip on the desktop) must
	// not copy itself over a newer install (2026-11-10: it put 0.1.39 back over
	// 0.1.40, and the update never matched again): open the installed one.
	installed := installedVersion()
	if installed != "" && shouldOfferDSHUpdate(shellVersion(), installed) {
		if _, err := os.Stat(dest); err == nil {
			log.Printf("self-install: %s is older than the installed %s; opening that", shellVersion(), installed)
			if err := startDetached(dest); err != nil {
				log.Printf("self-install launch: %v", err)
				return false
			}
			return true
		}
	}
	// The running client's exe cannot be overwritten: ask to quit it first
	// (install_running_windows.go). Kept, it is brought forward as before.
	if !replaceRunningClient(installed) {
		if err := startDetached(dest); err != nil {
			log.Printf("self-install launch: %v", err)
		}
		return true
	}
	if err := copyOverInstalled(src, dest); err != nil {
		log.Printf("self-install: %v", err)
		if _, statErr := os.Stat(dest); statErr != nil {
			return false
		}
		if installed != "" {
			showReplaceFailed(err)
		}
	}
	if err := ensureInstallMetadata(); err != nil {
		log.Printf("self-install: %v", err)
	}
	if err := startDetached(dest); err != nil {
		log.Printf("self-install launch: %v", err)
		return false
	}
	return true
}

// installedVersion is the version the installed client wrote into its
// uninstall entry when it last started (ensureInstallMetadata), or "".
func installedVersion() string {
	k, err := registry.OpenKey(registry.CURRENT_USER, uninstallRegKey, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer k.Close()
	v, _, err := k.GetStringValue("DisplayVersion")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(v)
}

// removeOldInstallExes deletes the copies earlier updates moved aside
// (qiao.exe.old, qiao.exe.old-<time>) and downloads an update extracted but
// could not put in place (qiao-update-*.exe); one still held open stays for
// the next launch.
func removeOldInstallExes(dest string) {
	olds, _ := filepath.Glob(dest + ".old*")
	news, _ := filepath.Glob(filepath.Join(filepath.Dir(dest), "qiao-update-*.exe"))
	for _, old := range append(olds, news...) {
		_ = os.Remove(old)
	}
}

func ensureInstallMetadata() error {
	exe := installExePath()
	if err := writeUninstallRegistry(exe, installDir()); err != nil {
		return err
	}
	// Kept in step with the uninstall entry once the install is out of the
	// old single folder (an install still there has no InstallDir yet: the
	// migration writes it when it is done).
	if l := currentLayout(); !sameFilePath(l.Install, l.Roaming) {
		if err := writeRegInstallDir(l.Install); err != nil {
			log.Printf("install dir: %v", err)
		}
	}
	// Says "this folder is a Qiao install" to the first-install chooser
	// (isQiaoInstallDir).
	if l := currentLayout(); !sameFilePath(l.Install, l.Roaming) {
		_ = os.WriteFile(filepath.Join(l.Install, installMarkerName), nil, 0o644)
	}
	// No size recorded yet (first start after the installer, or after a
	// migration): work it out in the background.
	if st, err := readLayoutState(layoutStatePath()); err == nil && st.InstallKB == 0 && runtimeLooksValid(runtimeCacheDir()) {
		noteInstallSizeChanged()
	}
	var first error
	for _, lnk := range qiaoShortcutPaths() {
		if err := ensureShortcut(lnk, exe); err != nil && first == nil {
			first = err
		}
	}
	return first
}

// qiaoShortcutPaths are the shortcuts Qiao keeps: the desktop one and the
// Start menu one (%APPDATA%\Microsoft\Windows\Start Menu\Programs\Qiao.lnk).
func qiaoShortcutPaths() []string {
	var out []string
	if desktop, err := userDesktopDir(); err == nil {
		out = append(out, filepath.Join(desktop, desktopShortcut))
	}
	if p, err := startMenuProgramsDir(); err == nil {
		out = append(out, filepath.Join(p, desktopShortcut))
	}
	return out
}

func startMenuProgramsDir() (string, error) {
	if p, err := windows.KnownFolderPath(windows.FOLDERID_Programs, 0); err == nil && p != "" {
		return p, nil
	}
	cfg, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(cfg, `Microsoft\Windows\Start Menu\Programs`), nil
}

// ensureShortcut makes or repairs one shortcut (decideShortcut). Only a
// shortcut that is missing or points at an exe that is gone costs a
// PowerShell start; a good one is read in Go (lnkTarget).
func ensureShortcut(lnk, exe string) error {
	_, statErr := os.Stat(lnk)
	exists := statErr == nil
	missing := exists && shortcutTargetMissing(lnk, func(p string) bool { _, err := os.Stat(p); return err == nil })
	switch decideShortcut(exists, missing) {
	case shortcutCreate:
		return writeShortcut(lnk, exe)
	case shortcutRewrite:
		log.Printf("install: %s points at a missing exe; rewriting it", lnk)
		return writeShortcut(lnk, exe)
	}
	return nil
}

func writeUninstallRegistry(exe, dir string) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, uninstallRegKey, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	uninstall := quotedUninstallCmd(exe)
	vals := map[string]string{
		"DisplayName":          productDisplayName,
		"DisplayVersion":       shellVersion(),
		"Publisher":            productPublisher,
		"InstallLocation":      dir,
		"DisplayIcon":          exe,
		"UninstallString":      uninstall,
		"QuietUninstallString": quotedQuietUninstallCmd(exe),
	}
	for name, val := range vals {
		if err := k.SetStringValue(name, val); err != nil {
			return err
		}
	}
	if err := k.SetDWordValue("NoModify", 1); err != nil {
		return err
	}
	if err := k.SetDWordValue("NoRepair", 1); err != nil {
		return err
	}
	var exeBytes, recordedKB int64
	if fi, err := os.Stat(exe); err == nil {
		exeBytes = fi.Size()
	}
	if st, err := readLayoutState(layoutStatePath()); err == nil {
		recordedKB = st.InstallKB
	}
	_ = k.SetDWordValue("EstimatedSize", estimatedSizeKB(recordedKB, exeBytes))
	return nil
}

func writeDesktopShortcut(target string) error {
	desktop, err := userDesktopDir()
	if err != nil {
		return err
	}
	return writeShortcut(filepath.Join(desktop, desktopShortcut), target)
}

func writeShortcut(lnk, target string) error {
	if err := os.MkdirAll(filepath.Dir(lnk), 0o755); err != nil {
		return err
	}
	ps := fmt.Sprintf(
		"$s = (New-Object -ComObject WScript.Shell).CreateShortcut(%s); $s.TargetPath = %s; $s.WorkingDirectory = %s; $s.IconLocation = %s; $s.Save()",
		psSingle(lnk),
		psSingle(target),
		psSingle(filepath.Dir(target)),
		// The icon picked in 设置 → 外观 「应用图标」, else the exe's own.
		psSingle(appIconShortcutLocation(target)),
	)
	cmd := exec.Command("powershell", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps)
	cmd.SysProcAttr = hiddenProcAttr(0)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("shortcut: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func userDesktopDir() (string, error) {
	if p, err := windows.KnownFolderPath(windows.FOLDERID_Desktop, 0); err == nil && p != "" {
		return p, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "Desktop"), nil
}

func psSingle(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

func startDetached(path string) error {
	cmd := exec.Command("cmd", "/C", "start", "", path)
	cmd.SysProcAttr = hiddenProcAttr(0)
	return cmd.Start()
}

// uninstallProgram is the uninstall itself (the window's 「卸载」, or
// --uninstall --quiet). Without purge Qiao's data folders stay as they are
// (planUninstall) and layout.json records the uninstall, so the next install
// asks for its folder again and then finds the sign-in and workspaces.
func uninstallProgram(purge bool) error {
	cleanOldUninstallCopies(os.TempDir(), time.Now())
	// Qiao must not be running: ended here, after the user confirmed. Its
	// dsh and other children are in its kill-on-close job and go with it.
	// Their crash watches must not take that for a crash (crashwatch.go).
	markAllRunsQuitting()
	killOtherDSHGo()
	// taskkill returns before the clients are gone, and a client still
	// exiting keeps its qiao.log and exe open: wait for them.
	if running := runningInstalledClients(); len(running) > 0 {
		endClients(running)
		closeHandles(running)
	}
	if running := runningInstalledClients(); len(running) > 0 {
		closeHandles(running)
		return errUninstallRunning
	}
	time.Sleep(300 * time.Millisecond)
	var first error
	note := func(err error) {
		if first == nil {
			first = err
		}
	}
	if err := registry.DeleteKey(registry.CURRENT_USER, uninstallRegKey); err != nil && err != registry.ErrNotExist {
		log.Printf("uninstall registry: %v", err)
		note(err)
	}
	// As a tree: Wails' notifications service keeps a subkey under it
	// (NotificationCategories), and RegDeleteKey refuses a key with subkeys
	// ("Access is denied"), which left InstallDir behind.
	if err := deleteRegTree(qiaoRegKey); err != nil {
		log.Printf("uninstall registry: %v", err)
		note(err)
	}
	// The login entry (autostart_windows.go) and Task Manager's record of it.
	for _, v := range uninstallRegistryValues() {
		if err := deleteHKCUValue(v[0], v[1]); err != nil {
			log.Printf("uninstall registry %s\\%s: %v", v[0], v[1], err)
		}
	}
	for _, lnk := range qiaoShortcutPaths() {
		_ = os.Remove(lnk)
	}
	unregisterDSHIfOurs()
	if !purge {
		markLayoutUninstalled()
	}
	if err := removeInstallFiles(purge); err != nil {
		note(err)
	}
	return first
}

func removeInstallFiles(purge bool) error {
	l := currentLayout()
	killProcessesUnder(l.Install)
	if !sameFilePath(l.Roaming, l.Install) {
		// An old qiao.exe a migration left in %APPDATA%\Qiao.
		killProcessesUnder(l.Roaming)
	}
	time.Sleep(300 * time.Millisecond)
	plan := planUninstall(purge)
	log.Printf("uninstall (purge %v): removing %s", purge, plan)
	if purge {
		// Our own qiao.log is in the folder being removed. Kept data keeps
		// the log too, and the rest of this uninstall goes into it.
		stopLogFile()
	}
	plan.removeNow()

	left := plan.remaining()
	if len(left) == 0 && len(uninstallScratch) == 0 {
		return nil
	}
	// Our own running exe at least: a copy of it in %TEMP% finishes once
	// this process is gone (uninstall_finish_windows.go).
	plan.Trees = append(plan.Trees, uninstallScratch...)
	if err := startFinishUninstall(plan); err != nil {
		log.Printf("uninstall: cleanup process: %v; left %s", err, strings.Join(left, ", "))
		if len(left) > 0 {
			return err
		}
	}
	return nil
}

func killOtherDSHGo() {
	runHidden("taskkill", "/F", "/IM", installExeName, "/FI", "PID ne "+strconv.Itoa(os.Getpid()))
}

func killProcessesUnder(dir string) {
	dir = filepath.Clean(dir)
	if dir == "" {
		return
	}
	ps := fmt.Sprintf(
		`$root = %s; $me = %d; Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $me -and $_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
		psSingle(dir),
		os.Getpid(),
	)
	cmd := exec.Command("powershell", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps)
	cmd.SysProcAttr = hiddenProcAttr(0)
	if out, err := cmd.CombinedOutput(); err != nil {
		log.Printf("uninstall processes: %v: %s", err, strings.TrimSpace(string(out)))
	}
}

func unregisterDSHIfOurs() {
	dir := dshGoBinDir()
	for _, name := range []string{"dsh.cmd", "dsh"} {
		p := filepath.Join(dir, name)
		if isDSHGoShim(p) {
			_ = os.Remove(p)
		}
	}
	if err := removeShimPATHImpl(dir); err != nil {
		log.Printf("uninstall dsh PATH: %v", err)
	}
	// The shim folder of the old single-folder layout, if a migration did
	// not get to take it off PATH.
	if legacy := filepath.Join(dshGoDir(), "bin"); !sameFilePath(legacy, dir) {
		if err := removeShimPATHImpl(legacy); err != nil {
			log.Printf("uninstall dsh PATH: %v", err)
		}
	}
}

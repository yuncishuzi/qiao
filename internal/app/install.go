package app

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	uninstallArg = "--uninstall"
	// quietArg: uninstall with no window (scripts, QuietUninstallString);
	// purgeArg: also delete Qiao's data (the window's checkbox).
	quietArg           = "--quiet"
	purgeArg           = "--purge"
	skipSelfInstallEnv = "DSH_SKIP_SELF_INSTALL"
	installExeName     = "qiao.exe"
	productDisplayName = "Qiao Community"

	// appID is the bundle id and the single-instance lock. It differs from the
	// commercial Qiao client, so both can be installed side by side.
	appID = "app.qiao.community"
	desktopShortcut    = productDisplayName + ".lnk"
	// productPublisher is the apps list's publisher, the CompanyName of
	// build/windows/info.json.
	productPublisher = "Qiao contributors"
)

func wantsUninstall(args []string) bool {
	for _, a := range args {
		if a == uninstallArg {
			return true
		}
	}
	return false
}

// uninstallOptions is how --uninstall was asked for.
type uninstallOptions struct {
	// Quiet: no window, uninstall at once.
	Quiet bool
	// Purge: delete the data folders too. Without the window it is only
	// done when asked for; in the window it ticks the checkbox at the start.
	Purge bool
}

// parseUninstallArgs reads --uninstall [--quiet] [--purge]; ok is false
// without --uninstall.
func parseUninstallArgs(args []string) (uninstallOptions, bool) {
	var o uninstallOptions
	ok := false
	for _, a := range args {
		switch a {
		case uninstallArg:
			ok = true
		case quietArg:
			o.Quiet = true
		case purgeArg:
			o.Purge = true
		}
	}
	if !ok {
		return uninstallOptions{}, false
	}
	return o, true
}

// errUninstallRunning: a running Qiao could not be ended, so nothing was
// removed.
var errUninstallRunning = errors.New("qiao is still running")

// uninstallScratch are folders of the uninstall process itself (the
// window's WebView2 data in %TEMP%) that the cleanup process deletes once
// this process is gone.
var uninstallScratch []string

func skipSelfInstall() bool {
	if !selfInstallEnabled || os.Getenv(skipSelfInstallEnv) != "" {
		return true
	}
	exe, err := currentExe()
	return err == nil && exeInSourceTree(exe)
}

// exeInSourceTree reports a checkout build (e.g. repo/bin/qiao.exe) so a
// production-tagged local binary cannot overwrite the installed copy.
func exeInSourceTree(exe string) bool {
	dir := filepath.Dir(exe)
	for i := 0; i < 3; i++ {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return false
}

func installExePath() string {
	return installDirPath(installExeName)
}

func currentExe() (string, error) {
	p, err := os.Executable()
	if err != nil {
		return "", err
	}
	if resolved, err := filepath.EvalSymlinks(p); err == nil {
		p = resolved
	}
	return filepath.Abs(p)
}

// installRename is os.Rename; tests make it fail.
var installRename = os.Rename

func copyFile(src, dst string) error {
	if sameFilePath(src, dst) {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".tmp"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		_ = os.Remove(tmp)
		return copyErr
	}
	if closeErr != nil {
		_ = os.Remove(tmp)
		return closeErr
	}
	// No Remove first: os.Rename replaces dst (MoveFileEx with
	// MOVEFILE_REPLACE_EXISTING on Windows), and when it cannot, the installed
	// client must still be there rather than missing.
	if err := installRename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func quotedUninstallCmd(exe string) string {
	return `"` + exe + `" ` + uninstallArg
}

// quotedQuietUninstallCmd is the apps list's QuietUninstallString: no
// window, the data kept.
func quotedQuietUninstallCmd(exe string) string {
	return quotedUninstallCmd(exe) + " " + quietArg
}

func isInstalledExe(exe string) bool {
	if sameFilePath(exe, installExePath()) {
		return true
	}
	return sameFilePath(filepath.Dir(exe), installDir()) &&
		strings.EqualFold(filepath.Base(exe), installExeName)
}

// uninstallPlan is what an uninstall deletes. The local and roaming data
// folders (and user data a migration left in the old place, a runtime set
// elsewhere with DSH_RUNTIME_DIR) are Qiao's own and go as whole trees. The
// install folder may be one the user picked, so only Qiao's own entries go
// from it, and the folder itself only once it is empty.
type uninstallPlan struct {
	Trees []string `json:"trees,omitempty"`
	// InstallDir is "" when one of Trees already covers it (the old single
	// folder, macOS).
	InstallDir string   `json:"installDir,omitempty"`
	Entries    []string `json:"entries,omitempty"`
	// OldExes are the qiao.exe (and qiao.exe.old-*) a migration left in the
	// old %APPDATA%\Qiao as a trampoline (oldInstallLeftovers): the
	// program's, so they go without purge too. With purge that folder goes as
	// a tree and this is empty.
	OldExes []string `json:"oldExes,omitempty"`
	// ParentPID is the uninstalling client the cleanup process waits for.
	ParentPID int `json:"parentPid,omitempty"`
}

// isOwnInstallEntry reports a file or folder Qiao puts into its install
// folder.
func isOwnInstallEntry(name string) bool {
	lower := strings.ToLower(name)
	return ownSibling(name, installExeName) ||
		(strings.HasPrefix(lower, "qiao-update-") && strings.HasSuffix(lower, ".exe")) ||
		strings.EqualFold(name, installMarkerName) || isProgramEntry(name) ||
		strings.HasPrefix(lower, linkProbePrefix)
}

// planUninstall lists what an uninstall deletes. purge is the full removal
// (the uninstall window's 「同时删除本机的聊天记录、登录信息和设置」, or
// --uninstall --quiet --purge): Qiao's data folders go as whole trees too.
// Without it only the program goes, and nothing in or holding a data folder
// (Local, Roaming, a kept user-data folder) is touched, so a reinstall
// finds the sign-in and the workspaces as they were.
func planUninstall(purge bool) uninstallPlan {
	l := currentLayout()
	protected := protectedDirs()
	seen := map[string]bool{}
	var p uninstallPlan
	dataDirs := []string{l.Local, l.Roaming}
	for _, name := range userDataEntries {
		if k := l.Kept[name]; k != "" {
			dataDirs = append(dataDirs, k)
		}
	}
	// holdsData: dir is, is inside or holds a data folder.
	holdsData := func(dir string) bool {
		for _, d := range dataDirs {
			if d != "" && (pathUnderDir(dir, d) || pathUnderDir(d, dir)) {
				return true
			}
		}
		return false
	}
	addTree := func(dir string) {
		if strings.TrimSpace(dir) == "" {
			return
		}
		dir = filepath.Clean(dir)
		if dir == "." || seen[strings.ToLower(dir)] || !safeTreeToRemove(dir, protected) {
			return
		}
		if !purge && holdsData(dir) {
			return
		}
		seen[strings.ToLower(dir)] = true
		p.Trees = append(p.Trees, dir)
	}
	covered := func(dir string) bool {
		for _, t := range []string{l.Local, l.Roaming} {
			if t != "" && pathUnderDir(dir, t) {
				return true
			}
		}
		return false
	}
	if rt := runtimeCacheDir(); !pathUnderDir(rt, l.Install) && !covered(rt) {
		addTree(rt)
	}
	if purge {
		addTree(l.Local)
		addTree(l.Roaming)
		for _, name := range userDataEntries {
			if k := l.Kept[name]; k != "" && !covered(k) {
				addTree(k)
			}
		}
	}
	if !purge && l.Roaming != "" && !sameFilePath(l.Roaming, l.Install) {
		for _, n := range dirNames(l.Roaming) {
			if isOldInstallExe(n) {
				p.OldExes = append(p.OldExes, filepath.Join(filepath.Clean(l.Roaming), n))
			}
		}
	}
	// With purge, an install folder inside a data tree (the old single
	// folder) goes with that tree. Without, its own entries go from it
	// whatever folder it is: isOwnInstallEntry never names user data.
	if l.Install != "" && (!purge || !covered(l.Install)) {
		p.InstallDir = filepath.Clean(l.Install)
		for _, n := range dirNames(p.InstallDir) {
			if isOwnInstallEntry(n) {
				p.Entries = append(p.Entries, filepath.Join(p.InstallDir, n))
			}
		}
	}
	return p
}

// isOldInstallExe names the old folder's trampoline qiao.exe and the copies
// updates moved aside next to it (qiao.exe.old, qiao.exe.old-<time>).
func isOldInstallExe(name string) bool {
	return ownSibling(name, installExeName)
}

// removeEntry deletes one install-folder entry; tests make it fail.
// removeAllNoFollow: a junction in there (a slim runtime's, the old folder's
// workspaces link) goes as a link, never with what it points to.
var removeEntry = removeAllNoFollow

// removeNow deletes what it can at once; what the running exe holds is left
// for the cleanup process (uninstall_finish_windows.go).
func (p uninstallPlan) removeNow() {
	// The marker goes last, and only once everything else of Qiao's is gone:
	// a folder left with a locked bsk or bin and no marker would no longer
	// look like Qiao's, and the next first install would refuse it.
	var marker string
	for _, e := range p.Entries {
		if strings.EqualFold(filepath.Base(e), installMarkerName) {
			marker = e
			continue
		}
		if err := removeEntry(e); err != nil {
			log.Printf("uninstall %s: %v", e, err)
		}
	}
	if marker != "" {
		left := false
		for _, e := range p.Entries {
			left = left || (e != marker && pathExists(e))
		}
		if !left {
			_ = os.Remove(marker)
		}
	}
	if p.InstallDir != "" {
		// Only when empty: anything the user put there stays.
		_ = os.Remove(p.InstallDir)
	}
	for _, dir := range p.Trees {
		if err := removeAllNoFollow(dir); err != nil {
			log.Printf("uninstall %s: %v", dir, err)
		}
	}
	for _, e := range p.OldExes {
		if fi, err := os.Lstat(e); err != nil || fi.IsDir() {
			continue
		}
		if err := os.Remove(e); err != nil {
			log.Printf("uninstall %s: %v", e, err)
		}
	}
}

// remaining lists what of the plan is still on disk.
func (p uninstallPlan) remaining() []string {
	var out []string
	for _, e := range append(append(append([]string{}, p.Entries...), p.Trees...), p.OldExes...) {
		if pathExists(e) {
			out = append(out, e)
		}
	}
	return out
}

// sanitized is the plan as a cleanup process may carry it out, whatever its
// JSON file says: trees only where safeTreeToRemove allows, install-folder
// entries only Qiao's own and directly inside InstallDir.
func (p uninstallPlan) sanitized(protected []string) uninstallPlan {
	out := uninstallPlan{ParentPID: p.ParentPID}
	for _, t := range p.Trees {
		if safeTreeToRemove(t, protected) {
			out.Trees = append(out.Trees, filepath.Clean(t))
		}
	}
	// Old trampolines: only a qiao.exe* file, and only in Qiao's own old
	// folder (dshGoDir, %APPDATA%\Qiao).
	for _, e := range p.OldExes {
		e = filepath.Clean(e)
		if filepath.IsAbs(e) && isOldInstallExe(filepath.Base(e)) && sameFilePath(filepath.Dir(e), dshGoDir()) {
			out.OldExes = append(out.OldExes, e)
		}
	}
	if p.InstallDir == "" || !safeTreeToRemove(p.InstallDir, protected) {
		return out
	}
	out.InstallDir = filepath.Clean(p.InstallDir)
	for _, e := range p.Entries {
		e = filepath.Clean(e)
		if sameFilePath(filepath.Dir(e), out.InstallDir) && isOwnInstallEntry(filepath.Base(e)) {
			out.Entries = append(out.Entries, e)
		}
	}
	return out
}

// finishUninstallArg starts qiao.exe as the cleanup process an uninstall
// leaves behind (a copy in %TEMP%, see uninstall_finish*.go): it waits for
// the uninstalling client to exit, then deletes what that one could not
// (its own running exe, files still held). The argument after it is the
// plan's JSON file. Run handles it before anything else.
const finishUninstallArg = "--qiao-finish-uninstall"

// finishUninstallPlanPath returns the plan file when args ask for the
// cleanup process.
func finishUninstallPlanPath(args []string) (string, bool) {
	for i, a := range args {
		if a == finishUninstallArg {
			if i+1 < len(args) && args[i+1] != "" {
				return args[i+1], true
			}
			return "", true
		}
	}
	return "", false
}

func writeUninstallPlan(path string, p uninstallPlan) error {
	b, err := json.Marshal(p)
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o600)
}

func readUninstallPlan(path string) (uninstallPlan, error) {
	var p uninstallPlan
	b, err := os.ReadFile(path)
	if err != nil {
		return p, err
	}
	err = json.Unmarshal(b, &p)
	return p, err
}

func (p uninstallPlan) String() string {
	parts := append(append([]string{}, p.Trees...), p.OldExes...)
	if p.InstallDir != "" {
		parts = append(parts, fmt.Sprintf("%s (%d Qiao entries)", p.InstallDir, len(p.Entries)))
	}
	return strings.Join(parts, ", ")
}

// protectedDirs are folders no uninstall may delete or delete a parent of.
func protectedDirs() []string {
	var out []string
	if home, err := os.UserHomeDir(); err == nil {
		out = append(out, home, filepath.Join(home, "Desktop"), filepath.Join(home, "Documents"))
	}
	if d, err := os.UserConfigDir(); err == nil {
		out = append(out, d)
	}
	if d, err := os.UserCacheDir(); err == nil {
		out = append(out, d, filepath.Join(d, "Programs"))
	}
	for _, k := range []string{"ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "SystemRoot", "windir", "ProgramData", "USERPROFILE", "APPDATA", "LOCALAPPDATA"} {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func pathUnderDir(path, dir string) bool {
	path = filepath.Clean(path)
	root := filepath.Clean(dir)
	if sameFilePath(path, root) {
		return true
	}
	prefix := root + string(os.PathSeparator)
	if strings.HasPrefix(path, prefix) {
		return true
	}
	return len(path) >= len(prefix) && strings.EqualFold(path[:len(prefix)], prefix)
}

// replaceRunningPrompt is the question a new qiao.exe asks before it ends the
// installed client that is running (install_running_windows.go). Either
// version may be unknown (an install from before DisplayVersion was written).
func replaceRunningPrompt(ui uiText, running, next string) string {
	ver := func(v string) string {
		v = strings.TrimSpace(v)
		if v == "" {
			return ""
		}
		return " " + v
	}
	return fmt.Sprintf(ui.ReplaceRunningBody, ver(running), ver(next))
}

// uninstallCopyAge is how old a cleanup copy must be before it is deleted:
// a younger one may still be finishing an uninstall.
const uninstallCopyAge = 10 * time.Minute

// cleanOldUninstallCopies deletes the qiao-uninstall-*.exe / .json an
// uninstall left in dir (%TEMP%): its cleanup copy can only ask Windows to
// delete itself at the next restart, which needs administrator rights, so
// they piled up. Best effort; run at each start and each uninstall.
func cleanOldUninstallCopies(dir string, now time.Time) {
	// The uninstall window's WebView2 folders (uninstall_window.go), when its
	// cleanup process did not get to them.
	webviews, _ := filepath.Glob(filepath.Join(dir, uninstallWebviewPrefix+"*"))
	for _, p := range webviews {
		fi, err := os.Lstat(p)
		if err != nil || !fi.IsDir() || fi.Mode()&os.ModeSymlink != 0 || now.Sub(fi.ModTime()) < uninstallCopyAge {
			continue
		}
		_ = removeAllNoFollow(p)
	}
	for _, pat := range []string{"qiao-uninstall-*.exe", "qiao-uninstall-*.json"} {
		matches, _ := filepath.Glob(filepath.Join(dir, pat))
		for _, p := range matches {
			fi, err := os.Lstat(p)
			if err != nil || !fi.Mode().IsRegular() || now.Sub(fi.ModTime()) < uninstallCopyAge {
				continue
			}
			_ = os.Remove(p)
		}
	}
}

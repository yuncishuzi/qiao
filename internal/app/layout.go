package app

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

// Qiao's folders. On macOS (and Linux) everything stays in one folder,
// dshGoDir() = ~/Library/Application Support/Qiao, exactly as before.
// On Windows (2026-11-30 design §6) the one %APPDATA%\Qiao is split in three:
//
//	installDir()   %LOCALAPPDATA%\Programs\Qiao, or the folder picked at the
//	               first install: qiao.exe, dsh-runtime (+ .prev/.tmp),
//	               startup.pack, office, bsk, oa-cli, update, plugins,
//	               qiao.patch.yml, bin (dsh.cmd)
//	localDataDir() %LOCALAPPDATA%\Qiao: workspaces and accounts (the dsh
//	               homes, workspace.go), webview, browser-webview, logs
//	roamingDir()   %APPDATA%\Qiao: account.json, install-id, models.json,
//	               calendar.json, shell-prefs.json, window.json, browser-*.json,
//	               and layout.json (this file's state)
//
// A user-data folder a migration could not rename stays where it was and is
// used from there (dirLayout.Kept); it is never copied.

// The user-data folders under localDataDir(). The migration renames each of
// them as a whole and never copies one.
// "accounts" (fix/account-home) holds the per-account homes and account
// folders; a client from main before this layout may already have made one in
// %APPDATA%\Qiao, so it moves like workspaces.
var userDataEntries = []string{"workspaces", "accounts", "webview", "browser-webview", "logs"}

// homeEntries are the user-data folders holding dsh homes. dsh keeps absolute
// paths in a home, so each one moved out of the old folder gets a junction
// there (linkOldHomes).
var homeEntries = []string{"workspaces", "accounts"}

// programEntries is THE list of what the host writes into installDir():
// every file or folder there must be named here (or in installDirPrefixes).
// It decides what a migration moves, what an uninstall deletes from a folder
// the user may have picked (isOwnInstallEntry), and what a half-cleaned old
// install may hold and still be reinstalled into (isQiaoInstallLeftover). A
// file missing here is left behind by the uninstall, and the next first
// install then refuses the folder (2026-12-01: external-browser.json).
// TestInstallDirWritersAreListed checks the code for writers it misses.
// Each name also covers its siblings with one of installEntrySuffixes
// (dsh-runtime.prev, dsh-runtime.tmp, dsh-runtime.part.json,
// dsh-runtime.old-<time>, qiao.patch.yml.tmp …) — those only, never any
// "<name>.<suffix>": a user's office.docx or update.zip is not Qiao's.
// qiao.exe is handled on its own: the running exe cannot be renamed.
var programEntries = []string{
	runtimeDirName, officeDirName, bskDirName, oaCLIDirName, updateDirName,
	"plugins", "qiao.patch.yml", "bin", "kb-plugin", "office-status.json",
	"startup.pack", "startup-hook.mjs",
	// fast-start / fast-install: a pack that failed to load (markStartupPackBad).
	"startup.pack.bad",
	// fix/ext-browser-optin: the external browser switch.
	"external-browser.json",
	// feat/release-notes: next to update/ (filepath.Dir(updateDir())).
	"update-notes.json", "last-version",
}

// installDirPrefixes are names the host writes into installDir() with a
// varying part (feat/fast-install's hard-link probe, .qiao-linkprobe-<n>;
// trees being thrown away, .qiao-discard-<name>-<time>; a client update
// being unpacked, .qiao-update-staging-<n>).
var installDirPrefixes = []string{".qiao-linkprobe-", ".qiao-discard-", ".qiao-update-staging-"}

// installEntrySuffixes are the siblings the install code makes of an entry:
// a kept runtime, a temp file or tree, a download in progress and its
// metadata, a tree moved aside (".old" and ".old-<time>"), the slim
// runtime's variants (feat/fast-install).
var installEntrySuffixes = []string{".prev", ".tmp", ".part", ".part.json", ".old", ".noslim", ".slim.part", ".slim.part.json", "-slim.part"}

// ownSibling reports name == base, or base with one of installEntrySuffixes,
// or base + ".old-<anything>".
func ownSibling(name, base string) bool {
	if strings.EqualFold(name, base) {
		return true
	}
	if len(name) <= len(base) || !strings.EqualFold(name[:len(base)], base) {
		return false
	}
	rest := strings.ToLower(name[len(base):])
	for _, s := range installEntrySuffixes {
		if rest == s {
			return true
		}
	}
	return strings.HasPrefix(rest, ".old-")
}

// installDirPath is where new host code puts a file in the install folder:
// name must be in programEntries / installDirPrefixes (the uninstall and the
// reinstall check go by that list).
func installDirPath(name string) string {
	return filepath.Join(installDir(), name)
}

// isProgramEntry reports whether name, a file or folder in Qiao's old
// %APPDATA%\Qiao, is one of programEntries (or a suffixed sibling).
func isProgramEntry(name string) bool {
	for _, p := range installDirPrefixes {
		if len(name) >= len(p) && strings.EqualFold(name[:len(p)], p) {
			return true
		}
	}
	for _, base := range programEntries {
		if ownSibling(name, base) {
			return true
		}
	}
	return false
}

// qiaoUniqueEntries are install-folder names no other program would use. A
// leftover folder (isQiaoInstallLeftover) must hold at least one: generic
// names alone (bin, plugins, update, office, bsk, last-version) are not
// proof the folder is Qiao's.
var qiaoUniqueEntries = []string{
	installMarkerName, installExeName, runtimeDirName, "startup.pack", "startup.pack.bad", "startup-hook.mjs",
	"qiao.patch.yml", "office-status.json", "external-browser.json", "update-notes.json",
}

func isQiaoUniqueEntry(name string) bool {
	for _, base := range qiaoUniqueEntries {
		if ownSibling(name, base) {
			return true
		}
	}
	lower := strings.ToLower(name)
	for _, p := range installDirPrefixes {
		if strings.HasPrefix(lower, p) {
			return true
		}
	}
	return strings.HasPrefix(lower, "qiao-update-") && strings.HasSuffix(lower, ".exe")
}

func isUserDataEntry(name string) bool {
	for _, n := range userDataEntries {
		if strings.EqualFold(n, name) {
			return true
		}
	}
	return false
}

// dirLayout is where Qiao's three kinds of files are on this computer.
type dirLayout struct {
	Install string
	Local   string
	Roaming string
	// Kept maps a user-data entry to the folder it is actually in when that
	// is not under Local.
	Kept map[string]string
}

// dataPath is the folder of one user-data entry.
func (l dirLayout) dataPath(name string) string {
	if p := l.Kept[name]; p != "" {
		return p
	}
	return filepath.Join(l.Local, name)
}

func (l dirLayout) installExe() string { return filepath.Join(l.Install, installExeName) }

// Layout state phases (layout.json in roamingDir()).
const (
	layoutStateName = "layout.json"
	// phaseMoving: the migration from the old %APPDATA%\Qiao started; some
	// entries may be renamed already (Steps says which).
	phaseMoving = "moving"
	// phaseMoved: every entry was handled; qiao.exe, the registry, shortcuts
	// and PATH still point at the old folder.
	phaseMoved = "moved"
	// phaseDone: installed in Install, nothing points at the old folder.
	phaseDone = "done"
)

// Step outcomes in layoutState.Steps.
const (
	stepMoved  = "moved"  // renamed into the new place (or already there)
	stepKept   = "kept"   // user data left where it was, see Kept
	stepLeft   = "left"   // program files left behind; downloaded again
	stepAbsent = "absent" // nothing to move
	// stepLeftOld: user data found in the old folder after the migration
	// while the new place already held this build's data
	// (moveLateDataEntries): the new place stays in use, the old folder is
	// left on disk untouched and unused.
	stepLeftOld = "left-old"
)

// layoutState is layout.json: the record of the Windows layout and the
// progress marker of the one-time migration, written after every step so an
// interrupted migration goes on from there at the next start.
type layoutState struct {
	Version int    `json:"version"`
	Phase   string `json:"phase"`
	// From is the old folder the migration moves out of.
	From    string            `json:"from,omitempty"`
	Install string            `json:"install"`
	Local   string            `json:"local"`
	Kept    map[string]string `json:"kept,omitempty"`
	Steps   map[string]string `json:"steps,omitempty"`
	// InstallKB is the install folder's size after the last component
	// install, for the apps list (estimatedSizeKB).
	InstallKB int64 `json:"installKB,omitempty"`
	// Uninstalled: the program was uninstalled and the data kept
	// (uninstallProgram without purge). The next start of a qiao.exe is a
	// first install (firstInstallFor) that offers Install again and keeps
	// Local and Kept (firstInstallState), so the sign-in and workspaces are
	// picked up as they are.
	Uninstalled bool `json:"uninstalled,omitempty"`
}

// layoutInputs is what resolveLayout decides from; the Windows side reads
// them from the registry, the environment and the disk.
type layoutInputs struct {
	Roaming        string // %APPDATA%\Qiao (also the old single folder)
	LocalDefault   string // %LOCALAPPDATA%\Qiao
	InstallDefault string // %LOCALAPPDATA%\Programs\Qiao
	RegInstall     string // HKCU\Software\Qiao InstallDir, "" if unset
	State          *layoutState
	// Legacy: the old single folder holds an install (qiao.exe, the runtime
	// or workspaces) that was not migrated.
	Legacy bool
}

// resolveLayout decides the folders. Until a migration has moved anything,
// an old install keeps working from its single folder.
func resolveLayout(in layoutInputs) dirLayout {
	l := dirLayout{Install: in.InstallDefault, Local: in.LocalDefault, Roaming: in.Roaming}
	st := in.State
	switch {
	case st != nil && (st.Phase == phaseDone || st.Phase == phaseMoved):
		if st.Install != "" {
			l.Install = st.Install
		}
		if in.RegInstall != "" && st.Phase == phaseDone {
			l.Install = in.RegInstall
		}
		if st.Local != "" {
			l.Local = st.Local
		}
		l.Kept = copyKept(st.Kept)
	case st != nil && st.Phase == phaseMoving:
		// Interrupted, and not resumed this time (another client was running):
		// program files are still read from the old folder (any moved
		// already are downloaded again there), user data from wherever each
		// folder is on disk now. Not from the record: a rename whose record
		// was never written must not leave its data looking gone.
		from := st.From
		if from == "" {
			from = in.Roaming
		}
		l.Install = from
		if st.Local != "" {
			l.Local = st.Local
		}
		l.Kept = map[string]string{}
		for _, name := range userDataEntries {
			if p := st.Kept[name]; p != "" {
				l.Kept[name] = p
				continue
			}
			if _, err := os.Lstat(filepath.Join(l.Local, name)); err == nil {
				continue
			}
			if _, err := os.Lstat(filepath.Join(from, name)); err == nil {
				l.Kept[name] = filepath.Join(from, name)
			}
		}
	case in.Legacy && in.RegInstall == "":
		// (InstallDir is written only once a move or a first install is
		// complete, so with it set the old folder is just leftovers, or the
		// workspaces junction.)
		l.Install, l.Local = in.Roaming, in.Roaming
	case in.RegInstall != "":
		l.Install = in.RegInstall
	}
	return l
}

func copyKept(m map[string]string) map[string]string {
	if len(m) == 0 {
		return nil
	}
	out := make(map[string]string, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

// layoutMove is one rename of the migration.
type layoutMove struct {
	Name     string
	From, To string
	Data     bool // user data: never copied, kept in place when it cannot move
}

// planLayoutMoves lists the renames out of the old folder from, given the
// names in it. User data goes first: it is what must not be lost, and the
// rest can always be downloaded again.
func planLayoutMoves(from, install, local string, names []string) []layoutMove {
	var out []layoutMove
	have := map[string]string{}
	for _, n := range names {
		have[strings.ToLower(n)] = n
	}
	for _, n := range userDataEntries {
		out = append(out, layoutMove{Name: n, From: filepath.Join(from, n), To: filepath.Join(local, n), Data: true})
	}
	var progs []string
	for _, n := range names {
		if isProgramEntry(n) {
			progs = append(progs, n)
		}
	}
	sort.Strings(progs)
	for _, n := range progs {
		out = append(out, layoutMove{Name: n, From: filepath.Join(from, n), To: filepath.Join(install, n)})
	}
	return out
}

// layoutRename is the rename the migration uses: renameWhenFree, which waits
// out antivirus holding a file in the tree. Tests replace it.
var layoutRename = renameWhenFree

// runLayoutMove does one move and records the outcome in st. Running it
// again after it happened (or after a crash in the middle) finds the entry
// moved and records the same outcome: a directory rename is atomic.
func runLayoutMove(st *layoutState, m layoutMove) {
	if st.Steps == nil {
		st.Steps = map[string]string{}
	}
	if st.Kept == nil {
		st.Kept = map[string]string{}
	}
	if m.Data && st.Steps[m.Name] == stepKept {
		// Decided at an earlier start: stays where it is (retryKeptData
		// tries again once the migration is done).
		return
	}
	srcInfo, srcErr := os.Lstat(m.From)
	_, dstErr := os.Lstat(m.To)
	srcOK, dstOK := srcErr == nil, dstErr == nil
	// The junction left where the homes were (linkOldHomes) is
	// not data of its own.
	srcLink := srcOK && srcInfo.Mode()&(fs.ModeSymlink|fs.ModeIrregular) != 0
	switch {
	case (!srcOK || srcLink) && dstOK:
		st.Steps[m.Name] = stepMoved
		delete(st.Kept, m.Name)
		return
	case !srcOK:
		st.Steps[m.Name] = stepAbsent
		delete(st.Kept, m.Name)
		return
	case m.Data && dstOK && emptyPlainDir(m.From):
		// An empty folder in the old place next to the moved one: what a
		// crash between making the workspaces junction's folder and turning
		// it into a junction leaves (makeJunction). Keeping it would point
		// dsh at an empty home and orphan the real one; it goes.
		if err := os.Remove(m.From); err != nil {
			log.Printf("layout: remove empty %s: %v", m.From, err)
		}
		st.Steps[m.Name] = stepMoved
		delete(st.Kept, m.Name)
		return
	case dstOK && m.Data && emptyDir(m.To):
		// An empty folder something made in the new place (a log folder
		// opened before the move): the data in the old one wins.
		if err := os.Remove(m.To); err != nil {
			keepData(st, m, err)
			return
		}
	case dstOK && m.Data:
		// Both hold something: never merge or overwrite user data. The old
		// folder is what this install has been using.
		keepData(st, m, errors.New("the new place already has files"))
		return
	case dstOK:
		// Program files are already in the new place (a newer download);
		// the old copy is left for the cleanup.
		st.Steps[m.Name] = stepLeft
		return
	}
	if err := os.MkdirAll(filepath.Dir(m.To), 0o755); err != nil {
		if m.Data {
			keepData(st, m, err)
		} else {
			st.Steps[m.Name] = stepLeft
		}
		return
	}
	if err := layoutRename(m.From, m.To); err != nil {
		if m.Data {
			keepData(st, m, err)
			return
		}
		// Program files are not copied: what is missing in the new place is
		// downloaded again there.
		log.Printf("layout: %s stays in %s and is downloaded again: %s", m.Name, filepath.Dir(m.From), logErr(err))
		st.Steps[m.Name] = stepLeft
		return
	}
	log.Printf("layout: moved %s → %s", m.From, m.To)
	st.Steps[m.Name] = stepMoved
	delete(st.Kept, m.Name)
}

func keepData(st *layoutState, m layoutMove, err error) {
	log.Printf("layout: %s stays in %s: %s", m.Name, m.From, logErr(err))
	st.Steps[m.Name] = stepKept
	st.Kept[m.Name] = m.From
}

func pathExists(p string) bool {
	_, err := os.Lstat(p)
	return err == nil
}

// emptyPlainDir reports an empty, real directory: not a junction or link,
// and not a folder with anything in it.
func emptyPlainDir(p string) bool {
	fi, err := os.Lstat(p)
	if err != nil || !fi.IsDir() || fi.Mode()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
		return false
	}
	return emptyDir(p)
}

func emptyDir(dir string) bool {
	f, err := os.Open(dir)
	if err != nil {
		return false
	}
	defer f.Close()
	names, err := f.Readdirnames(1)
	return len(names) == 0 && errors.Is(err, io.EOF)
}

// runLayoutMoves runs the moves in order, saving st after each one.
func runLayoutMoves(st *layoutState, moves []layoutMove, save func(*layoutState) error) error {
	for _, m := range moves {
		runLayoutMove(st, m)
		if err := save(st); err != nil {
			return err
		}
	}
	return nil
}

// retryKeptData tries once more to move user data a migration left in the
// old folder. Only a plain rename, only into a missing or empty folder, and
// only when no client runs (the caller checks). It reports whether st changed.
func retryKeptData(st *layoutState) bool {
	changed := false
	for name, from := range st.Kept {
		to := filepath.Join(st.Local, name)
		if sameFilePath(from, to) {
			continue
		}
		if emptyPlainDir(from) && pathExists(to) && !emptyDir(to) {
			// Kept an empty folder while the data is in the new place: use
			// the data (see runLayoutMove).
			_ = os.Remove(from)
			log.Printf("layout: %s was an empty folder; using %s", from, to)
			delete(st.Kept, name)
			if st.Steps != nil {
				st.Steps[name] = stepMoved
			}
			changed = true
			continue
		}
		if _, err := os.Lstat(from); err != nil {
			continue
		}
		if _, err := os.Lstat(to); err == nil {
			if !emptyDir(to) || os.Remove(to) != nil {
				continue
			}
		}
		if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
			continue
		}
		if err := runtimeRename(from, to); err != nil {
			continue
		}
		log.Printf("layout: moved %s → %s (left behind before)", from, to)
		delete(st.Kept, name)
		if st.Steps != nil {
			st.Steps[name] = stepMoved
		}
		changed = true
	}
	return changed
}

// moveLateDataEntries moves the user-data folders a finished migration never
// planned: its layout.json was written before the folder was one of
// userDataEntries (accounts, added by fix/account-home), and a client from
// before the split may have made it in the old folder since. Renamed only.
// Unlike the migration, the new place is what this build has been using: when
// it already holds data, the old folder is left alone and unused (stepLeftOld)
// rather than kept, which would hide the homes in use. Every entry gets a step
// the first time (stepAbsent when the old folder has none), so the check runs
// once. It reports whether st changed.
func moveLateDataEntries(st *layoutState) bool {
	if st.From == "" || st.Local == "" || sameFilePath(st.From, st.Local) {
		return false
	}
	if st.Steps == nil {
		st.Steps = map[string]string{}
	}
	changed := false
	for _, name := range userDataEntries {
		if _, planned := st.Steps[name]; planned {
			continue
		}
		changed = true
		from, to := filepath.Join(st.From, name), filepath.Join(st.Local, name)
		if fi, err := os.Lstat(from); err != nil || fi.Mode()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
			st.Steps[name] = stepAbsent
			continue
		}
		if pathExists(to) && !emptyDir(to) {
			log.Printf("layout: %s also holds %s; using %s, the old one is left as it is", st.From, name, to)
			st.Steps[name] = stepLeftOld
			continue
		}
		runLayoutMove(st, layoutMove{Name: name, From: from, To: to, Data: true})
	}
	return changed
}

// oldInstallLeftovers lists what a finished migration left in the old folder
// and may now delete: the old qiao.exe and its update leftovers, and program
// files that could not be renamed. Never user data or roaming settings.
func oldInstallLeftovers(from string, names []string) []string {
	var out []string
	for _, n := range names {
		lower := strings.ToLower(n)
		switch {
		case isUserDataEntry(n):
			continue
		case lower == installExeName:
			// Kept as a trampoline: shortcuts not repointed (a .lnk the
			// migration could not rewrite, one in a folder it did not look
			// in) still start it, and it opens the installed client
			// (selfInstallWindows). The uninstall removes it.
			continue
		case strings.HasPrefix(lower, installExeName+".old"),
			strings.HasPrefix(lower, "qiao-update-") && strings.HasSuffix(lower, ".exe"),
			isProgramEntry(n):
			out = append(out, filepath.Join(from, n))
		}
	}
	sort.Strings(out)
	return out
}

func readLayoutState(path string) (*layoutState, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var st layoutState
	if err := json.Unmarshal(b, &st); err != nil {
		return nil, err
	}
	return &st, nil
}

func writeLayoutState(path string, st *layoutState) error {
	if st.Version == 0 {
		st.Version = 1
	}
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(path, string(b), 0o644)
}

func dirNames(dir string) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	out := make([]string, 0, len(entries))
	for _, e := range entries {
		out = append(out, e.Name())
	}
	return out
}

// The layout in use. Off Windows it is always the one folder; on Windows
// prepareLayout sets it at startup (layout_windows.go).
var (
	layoutMu     sync.Mutex
	activeLayout *dirLayout
)

func setActiveLayout(l dirLayout) {
	layoutMu.Lock()
	activeLayout = &l
	layoutMu.Unlock()
}

func currentLayout() dirLayout {
	layoutMu.Lock()
	l := activeLayout
	layoutMu.Unlock()
	if l != nil {
		return *l
	}
	return platformLayout()
}

// singleFolderLayout is macOS's (and Linux's) layout: everything in
// dshGoDir(), as it always was.
func singleFolderLayout() dirLayout {
	d := dshGoDir()
	return dirLayout{Install: d, Local: d, Roaming: d}
}

// installDir holds the program files.
func installDir() string { return currentLayout().Install }

// localDataDir holds the user data that stays on this computer.
func localDataDir() string { return currentLayout().Local }

// roamingDir holds the small settings files.
func roamingDir() string { return currentLayout().Roaming }

// userDataDir is one user-data folder (userDataEntries).
func userDataDir(name string) string { return currentLayout().dataPath(name) }

// oldInstallTrampoline reports the qiao.exe left in the old single folder
// after the install moved out of it (and the installed exe is there).
func oldInstallTrampoline(exe string) bool {
	l := currentLayout()
	return !sameFilePath(l.Install, l.Roaming) && !sameFilePath(l.Install, dshGoDir()) &&
		sameFilePath(filepath.Dir(exe), dshGoDir()) && strings.EqualFold(filepath.Base(exe), installExeName) &&
		pathExists(filepath.Join(l.Install, installExeName))
}

// staleInstallDir reports an InstallDir that only an incomplete uninstall
// left: its qiao.exe is gone, there is no uninstall entry and no old
// install, and layout.json says nothing else (none, or a finished install in
// that same folder). Never during a migration.
func staleInstallDir(in layoutInputs, regExeExists bool, installedVer string) bool {
	st := in.State
	// A data-keeping uninstall: the old single folder's workspaces junction
	// is its data, not an old install.
	uninstalled := st != nil && st.Uninstalled
	if in.RegInstall == "" || regExeExists || installedVer != "" || (in.Legacy && !uninstalled) {
		return false
	}
	return st == nil || uninstalled || (st.Phase == phaseDone && sameFilePath(st.Install, in.RegInstall))
}

// firstInstallFor reports a computer with no Qiao: the prep page asks for
// the install folder first (once a stale InstallDir has been dropped). That
// includes one where an uninstall kept the data: its layout.json says
// Uninstalled, and the old single folder's workspaces junction (Legacy) is
// that data, not an install.
func firstInstallFor(in layoutInputs, installedVer string) bool {
	if in.RegInstall != "" || installedVer != "" {
		return false
	}
	if in.State != nil {
		return in.State.Uninstalled
	}
	return !in.Legacy
}

// firstInstallState is layout.json after a first install into dir: the
// data folders stay where the layout has them (a data-keeping uninstall's
// Local and Kept), never moved or emptied.
func firstInstallState(l dirLayout, dir string) *layoutState {
	return &layoutState{Phase: phaseDone, Install: dir, Local: l.Local, Kept: copyKept(l.Kept)}
}

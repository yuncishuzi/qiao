package app

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// installMinFree is the free space the first-install folder needs: the
// client, the runtime (~300 MB unpacked, twice during an upgrade), Office,
// bsk and their downloads.
const installMinFree = 1536 << 20

// Reasons a picked install folder is refused (installTargetReason text).
const (
	installBadPath  = "path"
	installNetwork  = "network"
	installSystem   = "system"
	installData     = "data"
	installNotEmpty = "not-empty"
	installSpace    = "space"
	installWrite    = "write"
)

// installTargetEnv is what checking a folder needs from the computer; tests
// give a fake one.
type installTargetEnv struct {
	// System folders an install must not go under (Program Files, Windows,
	// ProgramData).
	SystemDirs []string
	// Qiao's own data folders (%LOCALAPPDATA%\Qiao, %APPDATA%\Qiao): the
	// install must not go into them, or they into it.
	DataDirs  []string
	Network   func(dir string) bool
	FreeBytes func(dir string) (uint64, bool)
	// Writable makes dir (and parents) and writes a probe file in it. It
	// reports whether it made dir, so a refused folder can be removed again.
	Writable func(dir string) (made bool, err error)
}

// installMarkerName is written into the install folder (first install,
// migration, every start of the installed client): it is what says a folder
// is a Qiao install the chooser may reuse as it is.
const installMarkerName = ".qiao-install"

// isQiaoInstallDir reports a folder that holds a Qiao install: the marker,
// or qiao.exe together with the runtime. This strict rule is what decides
// whether a folder the user picked is used as it is (resolveInstallTarget).
func isQiaoInstallDir(names []string) bool {
	exe, rt := false, false
	for _, n := range names {
		switch {
		case strings.EqualFold(n, installMarkerName):
			return true
		case strings.EqualFold(n, installExeName):
			exe = true
		case strings.EqualFold(n, runtimeDirName):
			rt = true
		}
	}
	return exe && rt
}

// isQiaoInstallLeftover also takes a folder holding only what Qiao writes
// there (isOwnInstallEntry: qiao.exe*, the runtime, settings files …): what
// an uninstall that could not delete everything leaves, or a first install
// that stopped half way. Only for a folder Qiao chose itself (the default
// one, or one resolveInstallTarget settled on), never for the user's pick: a
// user's own D:\Tools holding a downloaded qiao.exe is not an install folder.
func isQiaoInstallLeftover(names []string) bool {
	if isQiaoInstallDir(names) {
		return true
	}
	// Only what Qiao writes there (isOwnInstallEntry), at least one of it
	// unmistakably Qiao's (isQiaoUniqueEntry): a half-cleaned old install
	// never blocks the reinstall; one file of someone else's does, and a
	// folder with just a bin or update in it is not taken for Qiao's.
	unique := false
	for _, n := range names {
		if !isOwnInstallEntry(n) {
			return false
		}
		unique = unique || isQiaoUniqueEntry(n)
	}
	return unique
}

// resolveInstallTarget turns the folder the user picked into the install
// folder, or says why it cannot be one. Qiao always goes into a Qiao folder
// made under the pick, unless the pick is itself a Qiao install: a folder
// that is the user's own (an empty D:\软件 today) must never become the
// install folder, or uninstalling would have to tell its files from ours.
func resolveInstallTarget(env installTargetEnv, picked string) (string, string) {
	picked = strings.TrimSpace(picked)
	if picked == "" {
		return "", installBadPath
	}
	if strings.HasPrefix(picked, `\\`) || strings.HasPrefix(picked, "//") {
		return "", installNetwork
	}
	if !filepath.IsAbs(picked) {
		return "", installBadPath
	}
	dir := filepath.Clean(picked)
	names, err := readNames(dir)
	switch {
	case err == nil && isQiaoInstallDir(names):
	case err == nil && len(names) == 0 && strings.EqualFold(filepath.Base(dir), productDisplayName):
		// An empty "Qiao" folder, typically just made with the picker's
		// New folder button: it is the install folder (not ...\Qiao\Qiao).
	default:
		dir = filepath.Join(dir, productDisplayName)
	}
	return checkInstallDir(env, dir)
}

// checkInstallDir checks a folder as the install folder itself (the default
// one, or one resolveInstallTarget settled on).
func checkInstallDir(env installTargetEnv, dir string) (string, string) {
	dir = strings.TrimSpace(dir)
	if dir == "" || strings.HasPrefix(dir, `\\`) || strings.HasPrefix(dir, "//") {
		if dir == "" {
			return "", installBadPath
		}
		return "", installNetwork
	}
	if !filepath.IsAbs(dir) {
		return "", installBadPath
	}
	dir = filepath.Clean(dir)
	if env.Network != nil && env.Network(dir) {
		return "", installNetwork
	}
	if isVolumeRoot(dir) {
		return "", installBadPath
	}
	if names, err := readNames(dir); err == nil && len(names) > 0 && !isQiaoInstallLeftover(names) {
		return "", installNotEmpty
	}
	for _, sys := range env.SystemDirs {
		if sys != "" && pathUnderDir(dir, sys) {
			return "", installSystem
		}
	}
	for _, d := range env.DataDirs {
		if d != "" && (pathUnderDir(dir, d) || pathUnderDir(d, dir)) {
			return "", installData
		}
	}
	if env.FreeBytes != nil {
		if free, ok := env.FreeBytes(nearestExisting(dir)); ok && free < installMinFree {
			return "", installSpace
		}
	}
	if env.Writable != nil {
		made, err := env.Writable(dir)
		if made {
			_ = os.Remove(dir)
		}
		if err != nil {
			return "", installWrite
		}
	}
	return dir, ""
}

func readNames(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(entries))
	for _, e := range entries {
		out = append(out, e.Name())
	}
	return out, nil
}

func isVolumeRoot(dir string) bool {
	dir = filepath.Clean(dir)
	return filepath.Dir(dir) == dir
}

// nearestExisting is dir or its closest existing parent.
func nearestExisting(dir string) string {
	for {
		if _, err := os.Stat(dir); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return dir
		}
		dir = parent
	}
}

// probeWritable is installTargetEnv.Writable on a real disk.
func probeWritable(dir string) (bool, error) {
	_, statErr := os.Stat(dir)
	made := errors.Is(statErr, os.ErrNotExist)
	// The parents MkdirAll makes are not taken back; only dir itself.
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return false, err
	}
	f, err := os.CreateTemp(dir, ".qiao-probe-*")
	if err != nil {
		return made, err
	}
	name := f.Name()
	_ = f.Close()
	return made, os.Remove(name)
}

// safeTreeToRemove guards the uninstall's whole-folder delete: never a
// drive's root, and never a folder that is or holds one of the protected
// ones (the user's profile, AppData, Program Files, Windows …), whatever the
// registry or layout.json say.
func safeTreeToRemove(dir string, protected []string) bool {
	dir = strings.TrimSpace(dir)
	if dir == "" || !filepath.IsAbs(dir) || isVolumeRoot(dir) {
		return false
	}
	for _, p := range protected {
		if p != "" && pathUnderDir(p, dir) {
			return false
		}
	}
	return true
}

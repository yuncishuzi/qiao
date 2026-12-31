package app

import (
	"io/fs"
	"math"
	"path/filepath"
)

// installSizeBytes adds up the files under dir, for the apps list's size
// (EstimatedSize). It walks tens of thousands of runtime files, so it runs
// once after a component install, never on every start
// (noteInstallSizeChanged).
func installSizeBytes(dir string) int64 {
	var total int64
	_ = filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		// Junctions and links are not followed: what they point at is
		// counted where it lives, if it is ours.
		if d.Type()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if !d.IsDir() {
			if fi, err := d.Info(); err == nil {
				total += fi.Size()
			}
		}
		return nil
	})
	return total
}

// estimatedSizeKB is the uninstall entry's EstimatedSize: the size recorded
// after the last component install, or the exe alone when nothing was
// recorded yet (or the record is smaller, a runtime since removed by hand).
func estimatedSizeKB(recordedKB, exeBytes int64) uint32 {
	kb := exeBytes / 1024
	if recordedKB > kb {
		kb = recordedKB
	}
	if kb < 0 {
		return 0
	}
	if kb > math.MaxUint32 {
		return math.MaxUint32
	}
	return uint32(kb)
}

// shortcutAction is what to do about one of Qiao's shortcuts at start.
type shortcutAction int

const (
	shortcutKeep shortcutAction = iota
	shortcutCreate
	shortcutRewrite
)

// decideShortcut: a missing shortcut is made, one whose target is gone (an
// exe a migration or a reinstall elsewhere left behind) is pointed at the
// installed exe again, anything else is left as the user has it.
func decideShortcut(exists, targetMissing bool) shortcutAction {
	switch {
	case !exists:
		return shortcutCreate
	case targetMissing:
		return shortcutRewrite
	default:
		return shortcutKeep
	}
}

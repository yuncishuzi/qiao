package app

// Moving the Windows Browser tabs' sign-ins from before profiles. The first
// Windows Browser (c1a6a1c) made every tab on a plain controller, so all its
// data sits in WebView2's "Default" profile; with profiles each tab opens the
// WebView2 profile named by its Qiao profile's UUID (winProfileName), and the
// default Qiao profile is one of those UUIDs, so its folder starts empty. The
// default profile has no stable marker that could be mapped back to
// "Default" (browser_profiles.go: a random UUID, and Default follows the
// user's pick), so instead, once, before the browser process starts,
// EBWebView/Default is renamed to the default profile's folder.
//
// No build tag: the decision and the steps run on every platform's tests.

import (
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
)

// winLegacyMarker, in the WebView2 data folder: the migration has been
// decided for this folder (moved, or nothing to move) and never runs again,
// so a "Default" made later (winViewProfile's fallback) is never moved.
const winLegacyMarker = "qiao-default-profile-migrated"

// winLegacyState is what the migration finds on disk.
type winLegacyState struct {
	Marked       bool   // winLegacyMarker exists
	LegacyData   bool   // EBWebView/Default exists and is not empty
	TargetExists bool   // EBWebView/<default profile> exists
	DefaultID    string // the Qiao default profile's ID
}

// winLegacyPlan is what to do about it.
type winLegacyPlan struct {
	Move bool // rename Default to Target
	Mark bool // write winLegacyMarker (after a successful move, if Move)
	// Target is the WebView2 profile name the data moves to.
	Target string
	Why    string // for the log
}

// winLegacyDecide: the migration's decision, from what is on disk.
//   - already marked: nothing, ever again;
//   - a default profile that is not a UUID (a hand-edited list) or that
//     maps to "Default" itself: nothing, not marked (nothing is lost; a
//     later fixed list gets its turn);
//   - no old data: mark only (a clean machine, or one that never opened the
//     first Browser);
//   - the default profile's folder exists already: its data is newer than
//     the old one (or is it), never overwritten: mark only;
//   - else move and mark.
func winLegacyDecide(s winLegacyState) winLegacyPlan {
	if s.Marked {
		return winLegacyPlan{Why: "already done"}
	}
	name, err := winProfileName(s.DefaultID)
	if err != nil || s.DefaultID == "" || strings.EqualFold(name, winDefaultProfile) {
		return winLegacyPlan{Why: fmt.Sprintf("default profile %q has no folder of its own", s.DefaultID)}
	}
	if !s.LegacyData {
		return winLegacyPlan{Mark: true, Target: name, Why: "no data in Default"}
	}
	if s.TargetExists {
		return winLegacyPlan{Mark: true, Target: name, Why: "profile folder exists already; Default left as it is"}
	}
	return winLegacyPlan{Move: true, Mark: true, Target: name, Why: "Default moves to the default profile"}
}

// winLegacyOps are the file operations of the migration (tests fail them).
type winLegacyOps struct {
	rename    func(from, to string) error
	writeFile func(path string, data []byte) error
}

var winLegacyOSOps = winLegacyOps{
	rename:    os.Rename,
	writeFile: func(path string, data []byte) error { return os.WriteFile(path, data, 0o600) },
}

// winLegacyInspect reads the state of data folder dataDir (the folder given
// to WebView2; its profiles are in dataDir/EBWebView) for defaultID.
func winLegacyInspect(dataDir, defaultID string) winLegacyState {
	s := winLegacyState{DefaultID: defaultID}
	if _, err := os.Stat(filepath.Join(dataDir, winLegacyMarker)); err == nil {
		s.Marked = true
	}
	ebw := filepath.Join(dataDir, "EBWebView")
	if entries, err := os.ReadDir(filepath.Join(ebw, winDefaultProfile)); err == nil && len(entries) > 0 {
		s.LegacyData = true
	}
	if name, err := winProfileName(defaultID); err == nil && defaultID != "" {
		if _, err := os.Lstat(filepath.Join(ebw, name)); err == nil || !errors.Is(err, os.ErrNotExist) {
			// Unreadable counts as existing: never rename onto it.
			s.TargetExists = true
		}
	}
	return s
}

// winMigrateLegacyProfile runs the migration on dataDir before the browser
// process starts (it holds the profile's files open). Either the data has
// moved and the marker is written, or, when a step fails, everything is put
// back as it was and the next launch tries again. It returns the plan and
// the error that stopped it; every outcome is logged.
func winMigrateLegacyProfile(dataDir, defaultID string, ops winLegacyOps) (winLegacyPlan, error) {
	plan := winLegacyDecide(winLegacyInspect(dataDir, defaultID))
	ebw := filepath.Join(dataDir, "EBWebView")
	from := filepath.Join(ebw, winDefaultProfile)
	to := filepath.Join(ebw, plan.Target)
	marker := filepath.Join(dataDir, winLegacyMarker)
	if !plan.Mark {
		if plan.Why != "already done" {
			log.Printf("browser: old sign-ins: %s; not moved", plan.Why)
		}
		return plan, nil
	}
	if plan.Move {
		if err := ops.rename(from, to); err != nil {
			// A failed rename of a folder moves nothing; try again next launch.
			err = fmt.Errorf("move %s → %s: %w", from, to, err)
			log.Printf("browser: old sign-ins: %v; will try again next launch", err)
			return plan, err
		}
	}
	if err := ops.writeFile(marker, []byte(plan.Why+"\n")); err != nil {
		err = fmt.Errorf("write %s: %w", marker, err)
		if plan.Move {
			// Without the marker the move would not count as done: put the
			// data back so the next launch does it again from the start.
			if back := ops.rename(to, from); back != nil {
				// The data stays in the profile's folder, which is where it
				// should be; the next launch finds that folder and only marks.
				log.Printf("browser: old sign-ins: %v; moving back failed too: %v", err, back)
				return plan, fmt.Errorf("%w; move back: %v", err, back)
			}
			log.Printf("browser: old sign-ins: %v; moved back, will try again next launch", err)
			return plan, err
		}
		log.Printf("browser: old sign-ins: %v", err)
		return plan, err
	}
	if plan.Move {
		log.Printf("browser: old sign-ins moved from WebView2 profile Default to %s (Qiao default profile)", plan.Target)
	} else {
		log.Printf("browser: old sign-ins: %s; marked done", plan.Why)
	}
	return plan, nil
}

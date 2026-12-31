package app

import (
	"context"
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"
)

// Client updates are silent: a background loop checks the channel, downloads
// a newer client into updateDir and records it in ready.json. Nothing
// interrupts the user. The account button in the sidebar (dsh-qiao-account,
// reading QIAO_UPDATE_FILE) and the tray menu then offer "restart to update";
// otherwise the next launch installs it before the window opens.
const (
	// updateCheckEvery spaces checks by wall-clock time, so a laptop that
	// sleeps still checks soon after waking (Go timers stop during sleep on
	// macOS); updateTick is how often the loop looks at the clock.
	updateCheckEvery = 6 * time.Hour
	updateTick       = 15 * time.Minute
	// updateRetryAfter is how soon a failed check or download is retried.
	updateRetryAfter = 30 * time.Minute
	// updateFirstDelay leaves the first minute of a launch to the runtime and
	// Office downloads.
	updateFirstDelay = 30 * time.Second
	// updateRecheckTimeout bounds the channel question asked just before an
	// install: a release published while an older one waited must be the one
	// installed, but a slow channel must not hold the update back.
	updateRecheckTimeout = 15 * time.Second

	updateDirName   = "update"
	updateReadyName = "ready.json"
)

// installPackage is the last step of an install, swapped in tests so a case can
// assert which package would be installed without touching the running client.
var installPackage = installDesktopPackage

// installingUpdate serialises the two paths that reach installPackage: the
// launch path (in the background, once the window is up) and the "restart to
// update" button. Both end in quitting the shell, so letting them overlap would
// install twice and quit twice — two restarts the user sees.
var installingUpdate atomic.Bool

// stagedUpdate is a downloaded client (ready.json). Attempted is set just
// before installing, so an install that did not take (the new client never
// started) is not retried on every launch.
type stagedUpdate struct {
	Version   string `json:"version"`
	Package   string `json:"package"`
	Attempted bool   `json:"attempted,omitempty"`
}

func updateDir() string {
	if d := os.Getenv("QIAO_UPDATE_DIR"); d != "" {
		return d
	}
	return installDirPath(updateDirName)
}

func updateReadyPath() string {
	return filepath.Join(updateDir(), updateReadyName)
}

// readStagedUpdate returns the downloaded client when it is newer than this
// shell and its package is still there.
func readStagedUpdate() (stagedUpdate, bool) {
	b, err := os.ReadFile(updateReadyPath())
	if err != nil {
		return stagedUpdate{}, false
	}
	var s stagedUpdate
	if err := json.Unmarshal(b, &s); err != nil || s.Version == "" || s.Package == "" {
		return stagedUpdate{}, false
	}
	if !shouldOfferDSHUpdate(shellVersion(), s.Version) {
		return stagedUpdate{}, false
	}
	s.Package = filepath.Join(updateDir(), filepath.Base(s.Package))
	if fi, err := os.Stat(s.Package); err != nil || fi.IsDir() {
		return stagedUpdate{}, false
	}
	return s, true
}

func writeStagedUpdate(s stagedUpdate) error {
	b, err := json.Marshal(stagedUpdate{Version: s.Version, Package: filepath.Base(s.Package), Attempted: s.Attempted})
	if err != nil {
		return err
	}
	tmp := updateReadyPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, updateReadyPath())
}

// clearStaleUpdate removes a download this shell no longer needs: one it is
// already running (or is newer than), or a half-written one.
func clearStaleUpdate() {
	if _, ok := readStagedUpdate(); ok {
		return
	}
	if _, err := os.Stat(updateDir()); err == nil {
		_ = os.RemoveAll(updateDir())
	}
}

// checkShellUpdate reports the newest client version client.json advertises
// when it is newer than the running shell, or "" when the shell is current or
// the channel is unreachable. It always asks the channel (no memo), since the
// loop already spaces its calls.
//
// UpdateBaseURL gates the whole check: dev builds (empty UpdateBaseURL) never
// touch the channel and keep exercising offers through DSH_SIMULATE_UPDATE only.
func checkShellUpdate(ctx context.Context) string {
	if UpdateBaseURL == "" {
		return ""
	}
	v := refreshClientVersion(ctx)
	if v == "" {
		return ""
	}
	if !shouldOfferDSHUpdate(shellVersion(), v) {
		return ""
	}
	// Release notes load in the background; see prefetchUpdateNotes.
	prefetchUpdateNotes(v)
	return v
}

// stageShellUpdate makes sure the newest client is downloaded, reporting it
// when one is ready (already staged or just downloaded).
func stageShellUpdate(ctx context.Context) (stagedUpdate, error) {
	ver := checkShellUpdate(ctx)
	if ver == "" {
		return stagedUpdate{}, nil
	}
	return stageShellVersion(ctx, ver, nil)
}

// stageShellVersion makes sure client ver is downloaded (ver is newer than the
// shell; the caller asked the channel). onPrep, when set, hears the download's
// progress (the manual check shows it on the About page).
func stageShellVersion(ctx context.Context, ver string, onPrep PrepReporter) (stagedUpdate, error) {
	prefetchUpdateNotes(ver)
	if s, ok := readStagedUpdate(); ok && s.Version == ver {
		return s, nil
	}
	log.Printf("update available: %s; downloading", ver)
	dir := updateDir()
	if err := os.MkdirAll(filepath.Dir(dir), 0o755); err != nil {
		return stagedUpdate{}, err
	}
	// Download beside the staged update and swap only once the package is here
	// whole: a newer release that fails to download must not cost the update
	// already waiting in dir (the sidebar would lose it for nothing).
	// A staging directory left by a run that died mid-download would sit in the
	// data directory forever; drop the abandoned ones, leaving a download that
	// another instance may be writing right now alone.
	// (update-* is the name before .qiao-update-staging-*.)
	for _, pat := range []string{".qiao-update-staging-*", updateDirName + "-*"} {
		leftovers, err := filepath.Glob(filepath.Join(filepath.Dir(dir), pat))
		if err != nil {
			continue
		}
		for _, leftover := range leftovers {
			// Directories only: update-notes.json sits beside them and matches update-*.
			if fi, err := os.Stat(leftover); err == nil && fi.IsDir() && time.Since(fi.ModTime()) > time.Hour {
				_ = os.RemoveAll(leftover)
			}
		}
	}
	// A name the uninstall knows as Qiao's (installDirPrefixes).
	staging, err := os.MkdirTemp(filepath.Dir(dir), ".qiao-update-staging-*")
	if err != nil {
		return stagedUpdate{}, err
	}
	path, err := downloadDesktopVersionTo(ctx, ver, staging, onPrep)
	if err != nil {
		_ = os.RemoveAll(staging)
		return stagedUpdate{}, err
	}
	if err := replaceUpdateDir(dir, staging); err != nil {
		_ = os.RemoveAll(staging)
		return stagedUpdate{}, err
	}
	s := stagedUpdate{Version: ver, Package: filepath.Join(dir, filepath.Base(path))}
	if err := writeStagedUpdate(s); err != nil {
		return stagedUpdate{}, err
	}
	log.Printf("client %s downloaded; it installs on restart", ver)
	return s, nil
}

// replaceUpdateDir puts the freshly downloaded directory in place of the staged
// one, restoring the old one when the swap does not complete.
func replaceUpdateDir(dir, staging string) error {
	backup := dir + ".old"
	_ = os.RemoveAll(backup)
	if err := os.Rename(dir, backup); err != nil && !os.IsNotExist(err) {
		return err
	}
	if err := os.Rename(staging, dir); err != nil {
		_ = os.Rename(backup, dir)
		return err
	}
	_ = os.RemoveAll(backup)
	return nil
}

// nextCheckAfter spaces the next check: while an update waits to install, a
// newer release can still appear, so the loop looks again soon instead of six
// hours later; with nothing waiting it returns to the channel cadence.
func nextCheckAfter(waiting bool) time.Duration {
	if waiting {
		return updateRetryAfter
	}
	return updateCheckEvery
}

// runUpdateLoop checks and downloads in the background and calls onStaged
// with each client that is ready to install. A request on checkNow (the
// "check for updates" button and menu items, see updatecheck.go) runs a check
// right away, here in the loop so it never overlaps a scheduled one; onChecked
// hears how it ended.
func runUpdateLoop(ctx context.Context, checkNow <-chan string, onStaged func(stagedUpdate), onChecked func(updateCheckStatus)) {
	var next time.Time
	timer := time.NewTimer(updateFirstDelay)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case id := <-checkNow:
			s, st := manualUpdateCheck(ctx, id, writeUpdateCheckThrottled())
			now := time.Now().Round(0)
			switch {
			case s.Version != "":
				next = now.Add(nextCheckAfter(true))
				onStaged(s)
			case st.State == checkCurrent:
				next = now.Add(nextCheckAfter(false))
			}
			if onChecked != nil {
				onChecked(st)
			}
			continue
		case <-timer.C:
		}
		// Round(0) drops the monotonic reading, so these compare wall time.
		if now := time.Now().Round(0); !now.Before(next) {
			s, err := stageShellUpdate(ctx)
			switch {
			case err != nil:
				log.Printf("client update: %v", err)
				next = now.Add(updateRetryAfter)
			case s.Version != "":
				next = now.Add(nextCheckAfter(true))
				onStaged(s)
			default:
				next = now.Add(nextCheckAfter(false))
			}
		}
		timer.Reset(updateTick)
	}
}

// installStagedUpdate starts installing s. It reports true when the shell
// must now exit for the new client to take its place, false when it opened
// the image for the user instead (macOS, app folder not writable); in that
// case the download is used up.
//
// On an error the download stays, marked attempted: the next launch does not
// try it again by itself, and "restart to update" does (most failures pass:
// a virus scanner holding the file). Removing it had the client download the
// whole package again half an hour later for the same result.
func installStagedUpdate(s stagedUpdate) (bool, error) {
	s.Attempted = true
	if err := writeStagedUpdate(s); err != nil {
		log.Printf("client update: %v", err)
	}
	restarts, err := installPackage(s.Package)
	if err != nil {
		log.Printf("client install: %v", err)
		return false, err
	}
	if !restarts {
		_ = os.RemoveAll(updateDir())
	}
	return restarts, nil
}

// stagedUpdateAtLaunch reports a client downloaded during an earlier run that
// should be installed now. It reads local files only: the window must open
// without waiting on the network, so the channel is asked in the background
// (installStagedInBackground) before anything is installed.
//
// A download whose install was already attempted is left to the sidebar's
// "restart to update": that install did not take, and retrying it here on every
// launch could keep Qiao from opening at all.
func stagedUpdateAtLaunch() (stagedUpdate, bool) {
	if UpdateBaseURL == "" {
		return stagedUpdate{}, false
	}
	s, ok := readStagedUpdate()
	if !ok {
		clearStaleUpdate()
		return stagedUpdate{}, false
	}
	if s.Attempted {
		log.Printf("client %s did not install last time; waiting for the user", s.Version)
		return stagedUpdate{}, false
	}
	return s, true
}

// installStagedInBackground installs a client downloaded during an earlier run,
// after asking the channel once more: a release published while that download
// waited is the one to install, or the user would be told about it a minute
// after the restart. The check is bounded and its failure keeps what was
// downloaded, so the install never waits indefinitely and never disappears.
//
// announce runs before the install: the window is already up, so it says what
// is about to happen instead of vanishing. quit ends the shell when the new
// client is on its way. failed hears an install that did not take, so the
// window does not go on saying "installing".
func installStagedInBackground(ctx context.Context, staged stagedUpdate, announce, quit func(), failed func(error)) {
	check, cancel := context.WithTimeout(ctx, updateRecheckTimeout)
	if newer, err := stageShellUpdate(check); err == nil && newer.Version != "" {
		staged = newer
	} else if err != nil {
		log.Printf("client update: keeping the downloaded %s (%v)", staged.Version, err)
	}
	cancel()
	if announce != nil {
		announce()
	}
	restarts, err := installStagedUpdate(staged)
	if err != nil {
		if failed != nil {
			failed(err)
		}
		return
	}
	if restarts && quit != nil {
		quit()
	}
}

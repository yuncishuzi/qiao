package app

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Updates during a background launch (autostart.go), the user's decision of
// 2026-12-01: dsh starts as usual and updates go in without asking, as other
// resident apps do.
//
//   - A startup offer never holds dsh while Qiao sits in the tray. The
//     pinned runtime that could not be fetched (no network yet after boot)
//     is tried again for about ten minutes (pinRetryWaits); dsh then starts
//     on it. Still failing, the offer waits for the user as before: dsh never
//     runs on a runtime other than the pinned one (0.1.50 on dsh 0.2.1).
//     Any other offer is put off until the user opens Qiao.
//   - A client update found while no window has been shown since launch:
//     Windows installs it and restarts into it, still in the tray
//     (backgroundEnv); macOS cannot keep the background over its `open`
//     restart, so it installs when the user first opens Qiao. Neither
//     restarts while a session runs (dshBusy). Once the user has opened a
//     window, it is the tray / menu notice as before.

// backgroundLeft closes when this launch leaves the background (the user
// opened Qiao); a launch that never was in the background closes it at once
// (shellWindows.leaveBackground is not called then, so it stays open: callers
// check backgroundNow first).
var (
	backgroundLeft     = make(chan struct{})
	backgroundLeftOnce sync.Once
)

func markBackgroundLeft() { backgroundLeftOnce.Do(func() { close(backgroundLeft) }) }

// pinRetryWaits spaces the background retries of the pinned runtime: every
// 30–60 s, about ten minutes in all.
func pinRetryWaits() []time.Duration {
	waits := []time.Duration{30 * time.Second, 45 * time.Second}
	for i := 0; i < 9; i++ {
		waits = append(waits, time.Minute)
	}
	return waits
}

// offerAction is what a startup offer does.
type offerAction int

const (
	offerNone  offerAction = iota // nothing pending: dsh starts
	offerWait                     // the prep page asks; dsh waits for the answer
	offerDefer                    // put off until the user opens Qiao; dsh starts
)

// backgroundOfferAction: hidden is "still in the background", offPin "the
// runtime in use is not the pinned one".
func backgroundOfferAction(hidden, offPin, pending bool) offerAction {
	switch {
	case !pending:
		return offerNone
	case !hidden, offPin:
		return offerWait
	default:
		return offerDefer
	}
}

// retryInBackground calls try after each wait until it succeeds, ctx ends or
// the user opens Qiao (left); the last error otherwise.
func retryInBackground(ctx context.Context, waits []time.Duration, left <-chan struct{}, last error, try func() error) error {
	for i, w := range waits {
		t := time.NewTimer(w)
		select {
		case <-ctx.Done():
			t.Stop()
			return last
		case <-left:
			t.Stop()
			return last
		case <-t.C:
		}
		if last = try(); last == nil {
			log.Printf("background launch: pinned runtime in place after %d retries", i+1)
			return nil
		}
		log.Printf("background launch: pinned runtime, retry %d/%d: %v", i+1, len(waits), last)
	}
	return last
}

// updateAction is what a client update found (or left from an earlier run)
// does now.
type updateAction int

const (
	updateNotify   updateAction = iota // tray / menu notice; the user decides
	updateInstall                      // install when idle and restart, still in the tray
	updateOnReveal                     // install when the user first opens Qiao
)

func backgroundUpdateAction(hidden bool, goos string) updateAction {
	switch {
	case !hidden:
		return updateNotify
	case goos == "darwin":
		return updateOnReveal
	default:
		return updateInstall
	}
}

// backgroundStagedAction is backgroundUpdateAction for one download: one
// whose install was already tried (a bad package, a held file) is never
// retried on its own; it is the tray notice and the user decides. Otherwise a
// package reporting the wrong version would restart Qiao every half minute.
func backgroundStagedAction(s stagedUpdate, hidden bool, goos string) updateAction {
	if s.Attempted {
		return updateNotify
	}
	return backgroundUpdateAction(hidden, goos)
}

// revealInstalls: at the user's first open on macOS, the update held for it
// goes in unless a session is running (or that cannot be told); then it stays
// a notice.
func revealInstalls(pending, busy bool, err error) bool {
	return pending && err == nil && !busy
}

// quietRestartOK is the last check right before a restart Qiao makes on its
// own (autostart_update.go): not a download whose install was already tried
// (a bad package would restart again and again), Qiao still as it was when the
// install was decided (asDecided: still in the tray), and no session running
// (a failed check counts as running).
func quietRestartOK(attempted, asDecided, busy bool, busyErr error) bool {
	return !attempted && asDecided && busyErr == nil && !busy
}

// waitForIdle returns true once busy reports no running session, polling
// every poll; false when ctx ends or left closes first. A failed check counts
// as busy.
func waitForIdle(ctx context.Context, left <-chan struct{}, poll time.Duration, busy func(context.Context) (bool, error)) bool {
	for {
		b, err := busy(ctx)
		if err == nil && !b {
			return true
		}
		if err != nil {
			log.Printf("background update: session check: %v", err)
		}
		t := time.NewTimer(poll)
		select {
		case <-ctx.Done():
			t.Stop()
			return false
		case <-left:
			t.Stop()
			return false
		case <-t.C:
		}
	}
}

// shellSecret is this launch's key for the dsh routes only the shell may use
// (dsh-qiao-account GET /qiao-account/v1/shell/busy), passed in
// QIAO_SHELL_SECRET.
var shellSecret = func() string {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return ""
	}
	return hex.EncodeToString(b)
}()

const shellBusyPath = "/qiao-account/v1/shell/busy"

// applyOnRevealData marks applyUpdateEvent sent by the first open after a
// macOS background launch (no click), checked again before the restart.
const applyOnRevealData = "reveal"

// shellBusyURL is the busy route on the dsh that announced dshURL.
func shellBusyURL(dshURL string) (string, error) {
	u, err := url.Parse(dshURL)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return "", fmt.Errorf("not a dsh address: %q", redactLogLine(dshURL))
	}
	return u.Scheme + "://" + u.Host + shellBusyPath, nil
}

// dshBusy asks dsh whether a session (an Agent turn, a Bot's task) is
// running. No dsh at all (started false, as at launch): nothing to
// interrupt. A dsh started that has not announced its address yet is
// starting, and Bots resume their turns then: busy.
func dshBusy(ctx context.Context, dshURL string, started bool) (bool, error) {
	if strings.TrimSpace(dshURL) == "" {
		return started, nil
	}
	if shellSecret == "" {
		return true, errors.New("no shell secret")
	}
	target, err := shellBusyURL(dshURL)
	if err != nil {
		return true, err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return true, err
	}
	req.Header.Set("x-qiao-shell", shellSecret)
	resp, err := (&http.Client{}).Do(req)
	if err != nil {
		return true, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return true, fmt.Errorf("dsh answered %s", resp.Status)
	}
	var body struct {
		Busy    *bool    `json:"busy"`
		Running []string `json:"running"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil || body.Busy == nil {
		return true, fmt.Errorf("dsh busy answer: %v", err)
	}
	noteBusySessions(body.Running)
	return *body.Busy, nil
}

// busySessions is the running-session list last written to qiao.log.
var busySessions struct {
	sync.Mutex
	last string
}

// noteBusySessions logs which sessions dsh reports running, once per change:
// a restart that kept waiting on "busy" (12-14, Office enable) gave no clue
// which session held it. Ids only. Callers poll every few seconds, so an
// unchanged list is not repeated.
func noteBusySessions(ids []string) {
	cur := strings.Join(ids, ",")
	busySessions.Lock()
	defer busySessions.Unlock()
	if cur == busySessions.last {
		return
	}
	busySessions.last = cur
	if cur == "" {
		log.Printf("dsh busy: no session running")
		return
	}
	log.Printf("dsh busy: running %s", cur)
}

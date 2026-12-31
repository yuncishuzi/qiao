package app

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// "Check for updates": the button on 设置 → 关于 Qiao (dsh-qiao-brand), the
// macOS app menu and the tray menu. The background loop (runUpdateLoop) does
// the work, so a manual check never races a scheduled one. Each step lands in
// update-check.json beside ready.json; the About page reads it through
// dsh-qiao-account (GET /qiao-account/v1/update, config checkFile) and polls
// until its own request id comes back finished. A check started from a menu
// ends in a system notification instead (updateCheckNotice).
//
// The page asks with "qiao:check-update:<id>"; the menus use updateCheckMenuID.

const (
	updateCheckName   = "update-check.json"
	updateCheckMenuID = "menu"

	checkChecking    = "checking"
	checkCurrent     = "current"
	checkDownloading = "downloading"
	checkReady       = "ready"
	checkFailed      = "failed"
	// checkUnavailable: a dev build (no UpdateBaseURL) never asks the channel.
	checkUnavailable = "unavailable"
)

// updateCheckStatus is one step of a manual check, as the page reads it.
type updateCheckStatus struct {
	ID    string `json:"id"`
	State string `json:"state"`
	// Version is the running version for checkCurrent / checkUnavailable and
	// the new one for checkDownloading / checkReady.
	Version string    `json:"version,omitempty"`
	Bytes   int64     `json:"bytes,omitempty"`
	Total   int64     `json:"total,omitempty"`
	Error   string    `json:"error,omitempty"`
	At      time.Time `json:"at"`
}

// finished reports whether the check has ended (the page stops polling).
func (s updateCheckStatus) finished() bool {
	switch s.State {
	case checkCurrent, checkReady, checkFailed, checkUnavailable:
		return true
	}
	return false
}

func updateCheckPath() string {
	return filepath.Join(updateDir(), updateCheckName)
}

func writeUpdateCheck(s updateCheckStatus) error {
	b, err := json.Marshal(s)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(updateDir(), 0o755); err != nil {
		return err
	}
	tmp := updateCheckPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, updateCheckPath())
}

// writeUpdateCheckThrottled returns a reporter that writes every change of
// state at once but download progress at most every quarter second: the page
// polls slower than that, and a write per network read is wasted disk work.
func writeUpdateCheckThrottled() func(updateCheckStatus) {
	var mu sync.Mutex
	var last updateCheckStatus
	var lastAt time.Time
	return func(s updateCheckStatus) {
		mu.Lock()
		defer mu.Unlock()
		if s.State == last.State && s.Version == last.Version && time.Since(lastAt) < 250*time.Millisecond {
			return
		}
		last, lastAt = s, time.Now()
		if err := writeUpdateCheck(s); err != nil {
			log.Printf("update check: %v", err)
		}
	}
}

// manualUpdateCheck asks the channel now and, when a newer client is out,
// downloads it, reporting each step. Unlike the background check it tells an
// unreachable channel apart from "already current": the user is waiting for
// an answer, and "up to date" while offline would be wrong.
func manualUpdateCheck(ctx context.Context, id string, report func(updateCheckStatus)) (stagedUpdate, updateCheckStatus) {
	st := updateCheckStatus{ID: id, At: time.Now().Round(0)}
	emit := func(state, version string) updateCheckStatus {
		st.State, st.Version = state, version
		report(st)
		return st
	}
	if UpdateBaseURL == "" {
		return stagedUpdate{}, emit(checkUnavailable, shellVersion())
	}
	emit(checkChecking, "")
	v, err := fetchClientChannelVersion(ctx)
	if err != nil {
		log.Printf("update check: %v", err)
		st.Error = err.Error()
		return stagedUpdate{}, emit(checkFailed, "")
	}
	rememberClientVersion(v)
	if !shouldOfferDSHUpdate(shellVersion(), v) {
		return stagedUpdate{}, emit(checkCurrent, shellVersion())
	}
	emit(checkDownloading, v)
	s, err := stageShellVersion(ctx, v, func(p PrepProgress) {
		if p.Total > 0 {
			st.Bytes, st.Total = p.Bytes, p.Total
			report(st)
		}
	})
	st.Bytes, st.Total = 0, 0
	if err != nil {
		log.Printf("update check: download %s: %v", v, err)
		st.Error = err.Error()
		return stagedUpdate{}, emit(checkFailed, v)
	}
	return s, emit(checkReady, v)
}

// updateCheckNotice is the system notification a menu-started check ends
// with. The page shows its own result, so a page check gets none.
func updateCheckNotice(s updateCheckStatus) (notifyRequest, bool) {
	if s.ID != updateCheckMenuID || !s.finished() {
		return notifyRequest{}, false
	}
	ui := currentUI()
	req := notifyRequest{ID: "qiao-update-check"}
	switch s.State {
	case checkCurrent:
		req.Title, req.Body = ui.UpdateCurrentTitle, fmt.Sprintf(ui.UpdateCurrentBody, s.Version)
	case checkReady:
		req.Title, req.Body = fmt.Sprintf(ui.UpdateReadyTitle, s.Version), ui.UpdateReadyBody
	case checkFailed:
		req.Title, req.Body = ui.UpdateFailedTitle, ui.UpdateFailedBody
	case checkUnavailable:
		req.Title = ui.UpdateDevBuild
	}
	return req, true
}

package app

import (
	"fmt"
	"strings"
	"time"
)

// launchSteps times what runs between resolving the dsh runtime and starting
// node, one line in qiao.log per launch (2026-12-01): on a Windows 11 machine
// the first start after install sat ~5 s between "dsh runtime:" and "dsh
// started" with nothing in the log to say where, while a warm start took under
// a second. The line names every step with its time, so the next such gap
// shows its cause without a debug build.
type launchSteps struct {
	now   func() time.Time
	began time.Time
	last  time.Time
	parts []string
}

// clientStarted is when this process began (as near as Go can tell), for the
// "after the client started" figure on the first launch's line: a background
// launch after a reboot waited ~4 s before dsh's runtime was even resolved.
var clientStarted = time.Now()

func newLaunchSteps(now func() time.Time) *launchSteps {
	if now == nil {
		now = time.Now
	}
	t := now()
	return &launchSteps{now: now, began: t, last: t}
}

// mark ends the step named name at now. A nil launchSteps does nothing, so
// callers need no check.
func (s *launchSteps) mark(name string) {
	if s == nil {
		return
	}
	t := s.now()
	s.parts = append(s.parts, name+" "+fmtStepDuration(t.Sub(s.last)))
	s.last = t
}

// line is the log line: the steps in order and their total.
func (s *launchSteps) line() string {
	if s == nil {
		return ""
	}
	return fmt.Sprintf("%s; total %s", strings.Join(s.parts, ", "), fmtStepDuration(s.last.Sub(s.began)))
}

func fmtStepDuration(d time.Duration) string {
	if d < 0 {
		d = 0
	}
	if d < 10*time.Millisecond {
		return d.Round(100 * time.Microsecond).String()
	}
	return d.Round(time.Millisecond).String()
}

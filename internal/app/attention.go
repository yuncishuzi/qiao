package app

import (
	"strconv"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// The Dock badge and bounce: dsh-qiao-bot posts `qiao:attention:N`, N being
// how many things are stuck waiting for the user (approvals, questions, a
// browser that needs them to log in or take over, secrets, Agent sessions
// waiting for an answer). The shell puts N on the Dock icon as a badge. When
// N grows while Qiao is not in front, the Dock icon keeps bouncing (macOS
// NSCriticalRequest) or the taskbar button keeps flashing (Windows) until the
// user comes back to Qiao; when N drops to 0 it stops.
const (
	attentionPrefix = "qiao:attention:"
	attentionEvent  = "qiao:attention"
	// Past this the badge reads "99+".
	attentionBadgeMax = 99
)

// parseAttentionMessage reads `qiao:attention:N`. ok is true for any message
// with the prefix; n is -1 when N is not a count, and such a message is
// dropped.
func parseAttentionMessage(message string) (n int, ok bool) {
	rest, ok := strings.CutPrefix(message, attentionPrefix)
	if !ok {
		return 0, false
	}
	n, err := strconv.Atoi(strings.TrimSpace(rest))
	if err != nil || n < 0 {
		return -1, true
	}
	return n, true
}

// attentionBadge is the badge text for n waiting things; empty takes it off.
func attentionBadge(n int) string {
	switch {
	case n <= 0:
		return ""
	case n > attentionBadgeMax:
		return strconv.Itoa(attentionBadgeMax) + "+"
	default:
		return strconv.Itoa(n)
	}
}

// attention keeps the last count, so a new count says whether something new
// is waiting (start asking for the user) or nothing is left (stop).
type attention struct {
	mu    sync.Mutex
	count int
}

type attentionStep struct {
	badge string
	start bool
	stop  bool
}

func (a *attention) next(n int) attentionStep {
	prev := a.count
	a.count = n
	return attentionStep{badge: attentionBadge(n), start: n > prev, stop: n == 0 && prev > 0}
}

// wireAttention applies the counts the page posts. Signing out or switching
// workspace takes the page that counted away; the badge goes until the next
// page posts its own count.
func wireAttention(app *application.App, ui *shellWindows) {
	a := &attention{}
	// Applied right in the listeners, never on a goroutine of its own: Wails
	// hands each listener its events one at a time, in the order they were
	// sent, off the main thread, and the page may post 1 then 0 back to back
	// (answered from the phone). The lock is for the sign-out and workspace
	// listeners, which run beside the count's.
	apply := func(n int) {
		a.mu.Lock()
		defer a.mu.Unlock()
		step := a.next(n)
		setDockBadge(step.badge)
		win := ui.current()
		if step.start {
			startAttention(win)
		} else if step.stop {
			stopAttention(win)
		}
	}
	app.Event.On(attentionEvent, func(e *application.CustomEvent) {
		if n, ok := e.Data.(int); ok && n >= 0 {
			apply(n)
		}
	})
}

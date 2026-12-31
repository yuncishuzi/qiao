package app

import (
	"context"
	"log"
	"sync"
	"sync/atomic"
	"time"
)

// The Office component may land after dsh started: prefetchComponents installs
// it in the background, and dsh.Start goes on without it (prepareOffice). The
// running dsh only gets the Office skills from its env (officeEnv), so the
// component is "installed, not yet loaded" until dsh starts again. Before this
// the extension page showed that as a problem (yellow dot, 重试 that did
// nothing). Now the shell restarts dsh by itself once it is idle, and the
// page's 立即启用 asks for the same restart at once.

// officeIdleGrace is how long the window has to go without input before the
// shell restarts dsh on its own: the restart reloads the page.
const officeIdleGrace = 10 * time.Second

// officeEnablePoll is how often the waiter looks again while it waits.
const officeEnablePoll = 5 * time.Second

type officeRestartAction int

const (
	officeRestartNone officeRestartAction = iota // nothing to enable
	officeRestartWait                            // later: a session runs, or the user is typing
	officeRestartNow
)

// officeRestartFacts is what the decision looks at.
type officeRestartFacts struct {
	installed bool // the component is usable for this runtime (officeReady)
	loaded    bool // the running dsh was started with it (officeEnv)
	running   bool // a dsh is up and announced its address
	busy      bool // a session runs (dshBusy)
	busyErr   error
	asked     bool          // the user clicked 立即启用
	idleFor   time.Duration // since the last input in the window
}

// officeRestartDecision: restart only a running dsh that lacks an installed
// component; never during a session (a failed check counts as one); when
// nobody asked, only after officeIdleGrace without input.
func officeRestartDecision(f officeRestartFacts) (officeRestartAction, string) {
	if !f.installed || f.loaded || !f.running {
		return officeRestartNone, ""
	}
	if f.busyErr != nil || f.busy {
		return officeRestartWait, "busy"
	}
	if !f.asked && f.idleFor < officeIdleGrace {
		return officeRestartWait, "active"
	}
	return officeRestartNow, ""
}

// officeEnableDeps are the shell's pieces the waiter uses (app.go).
type officeEnableDeps struct {
	installed func() bool
	loaded    func() bool
	running   func() bool
	busy      func(context.Context) (bool, error)
	restart   func()
	poll      time.Duration
	now       func() time.Time
}

type officeEnabler struct {
	wake       chan bool // true: the user asked
	lastActive atomic.Int64
	started    atomic.Bool
}

var officeEnable = &officeEnabler{wake: make(chan bool, 1)}

// officeQueued: prefetchComponents will install Office after dsh is up
// (prefetchSteps.waitDSH), so prepareOffice does not install it in the way of dsh's
// first start.
var officeQueued atomic.Bool

// poke wakes the waiter: an install finished, or the user asked (立即启用).
// A no-op before start (tests, a dsh that is not Qiao's own).
func (e *officeEnabler) poke(asked bool) {
	if !e.started.Load() {
		return
	}
	for {
		select {
		case e.wake <- asked:
			return
		default:
		}
		// A pending plain poke must not swallow an ask.
		select {
		case prev := <-e.wake:
			asked = asked || prev
		default:
		}
	}
}

// noteActive records input in the window (the page posts it, throttled).
func (e *officeEnabler) noteActive(now time.Time) { e.lastActive.Store(now.UnixNano()) }

func (e *officeEnabler) idleFor(now time.Time) time.Duration {
	last := e.lastActive.Load()
	if last == 0 {
		return time.Duration(1<<62 - 1)
	}
	return now.Sub(time.Unix(0, last))
}

// run waits for pokes until ctx ends, and for each restarts dsh when the
// decision says so.
func (e *officeEnabler) run(ctx context.Context, deps officeEnableDeps) {
	if deps.now == nil {
		deps.now = time.Now
	}
	if deps.poll <= 0 {
		deps.poll = officeEnablePoll
	}
	e.started.Store(true)
	defer e.started.Store(false)
	for {
		var asked bool
		select {
		case <-ctx.Done():
			return
		case asked = <-e.wake:
		}
		e.settle(ctx, deps, asked)
	}
}

// settle runs one wait: until the restart is made or nothing needs it.
func (e *officeEnabler) settle(ctx context.Context, deps officeEnableDeps, asked bool) {
	said := ""
	// told: the user who asked has been shown why it waits. Tracked apart from
	// said: when the wait began before they clicked 启用 (12-14), the reason
	// was already "busy", nothing was written, and the card stayed on
	// "正在启用，页面会重新载入…" with no word about the running session.
	told := false
	for {
		f := officeRestartFacts{
			installed: deps.installed(),
			loaded:    deps.loaded(),
			running:   deps.running(),
			asked:     asked,
			idleFor:   e.idleFor(deps.now()),
		}
		if f.installed && !f.loaded && f.running {
			c, cancel := context.WithTimeout(ctx, 15*time.Second)
			f.busy, f.busyErr = deps.busy(c)
			cancel()
		}
		action, why := officeRestartDecision(f)
		switch action {
		case officeRestartNone:
			return
		case officeRestartNow:
			log.Printf("office component: restarting dsh to enable it (asked=%v)", asked)
			writeOfficeStatus(officeStatus{Ready: true})
			deps.restart()
			return
		}
		if why != said {
			log.Printf("office component: installed, dsh restart waits (%s)", why)
			said = why
			told = false
		}
		// Only a running session is worth telling the user who asked;
		// "you are typing" is not a state to show.
		if asked && why == "busy" && !told {
			writeOfficeStatus(officeStatus{Ready: true, Waiting: "busy"})
			told = true
		}
		t := time.NewTimer(deps.poll)
		select {
		case <-ctx.Done():
			t.Stop()
			return
		case more := <-e.wake:
			t.Stop()
			asked = asked || more
		case <-t.C:
		}
	}
}

// dshStartGate is open except while a dsh start is under way: from Start
// until dsh announces its address (or Start gives up). The background Office
// install waits on it, so its unpack (Defender scans every file Qiao writes
// on Windows) does not run alongside dsh's cold start.
type startGate struct {
	mu       sync.Mutex
	starting bool
	open     chan struct{}
}

var dshStartGate = &startGate{}

func (g *startGate) begin() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.starting {
		g.starting = true
		g.open = make(chan struct{})
	}
}

func (g *startGate) done() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.starting {
		g.starting = false
		close(g.open)
	}
}

// wait returns at once when no start is under way, else when it ends, ctx
// ends or max passes (a dsh that never comes up must not keep Office out).
func (g *startGate) wait(ctx context.Context, max time.Duration) {
	g.mu.Lock()
	starting, open := g.starting, g.open
	g.mu.Unlock()
	if !starting {
		return
	}
	t := time.NewTimer(max)
	defer t.Stop()
	select {
	case <-open:
	case <-ctx.Done():
	case <-t.C:
		log.Printf("office component: dsh still starting after %s; installing anyway", max)
	}
}

// officeWaitForDSH caps how long the background Office install waits for dsh.
const officeWaitForDSH = 3 * time.Minute

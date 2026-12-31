package app

import (
	"fmt"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestWelcomeGateSignedInLaunchReadyQuickly(t *testing.T) {
	// Signed in, the main window was up before welcomeQuietStart: the welcome
	// window never shows, even when its page loads afterwards.
	var g welcomeGate
	if g.pageLoaded() {
		t.Fatal("nobody asked for it yet")
	}
	g.harnessShown()
	if g.quietOver() {
		t.Fatal("main window already up: the quiet start must not show the welcome window")
	}
	var late welcomeGate
	late.harnessShown()
	if late.quietOver() || late.pageLoaded() {
		t.Fatal("a page that loads after the main window is up must not show")
	}
}

func TestWelcomeGateSlowStartShowsAfterQuiet(t *testing.T) {
	var g welcomeGate
	if g.pageLoaded() {
		t.Fatal("loaded but not wanted yet")
	}
	if !g.quietOver() {
		t.Fatal("quiet start over, page loaded, no main window: show 正在准备")
	}
	g.shown()
	if g.want() {
		t.Fatal("already on screen")
	}
	// Quiet start over before the page loaded: show once it loads.
	var h welcomeGate
	if h.quietOver() {
		t.Fatal("page not loaded yet")
	}
	if !h.pageLoaded() {
		t.Fatal("wanted and now loaded: show")
	}
}

func TestWelcomeGateShowPrepComesBackAfterMainWindow(t *testing.T) {
	var g welcomeGate
	g.want()
	g.pageLoaded()
	g.shown()
	g.harnessShown() // main window up: welcome hidden
	if !g.want() {
		t.Fatal("sign-out / expiry must bring the welcome window back")
	}
	// Something asked for it before the quiet start ran out (an offer):
	var h welcomeGate
	h.pageLoaded()
	if !h.want() {
		t.Fatal("explicit showPrep shows at once")
	}
	h.shown()
	if h.quietOver() {
		t.Fatal("the quiet timer must not show it a second time")
	}
}

func TestWelcomeGateNewWindowAfterClose(t *testing.T) {
	// Windows destroys the hidden welcome window behind the main window
	// (closePrep); the next one must wait for its own page to load.
	var g welcomeGate
	g.want()
	g.pageLoaded()
	g.shown()
	g.harnessShown()
	g.prepClosed()
	if g.want() {
		t.Fatal("a new window must not show before its page has loaded")
	}
	if !g.pageLoaded() {
		t.Fatal("wanted, and its page now loaded: show")
	}
	g.shown()
	if g.want() {
		t.Fatal("already on screen")
	}
}

func TestOfferCarriesCurrentVersion(t *testing.T) {
	old := Version
	t.Cleanup(func() { Version = old })
	Version = "0.1.83"
	c := newUpdateCapsule()
	c.show("0.1.84")
	p := c.progress()
	if len(p.Items) != 1 || p.Items[0].From != "0.1.83" || p.Items[0].Version != "0.1.84" {
		t.Fatalf("offer = %+v", p)
	}
}

func TestWelcomeGateLosesRaceToMainWindow(t *testing.T) {
	// quietOver said "show", then the main window came up before present ran.
	var g welcomeGate
	g.pageLoaded()
	if !g.quietOver() {
		t.Fatal("quiet start over, page loaded: show")
	}
	g.harnessShown()
	if g.presentable() {
		t.Fatal("main window already up: present must not pop the welcome window over it")
	}
	g.want() // sign-out asks for it again
	if !g.presentable() {
		t.Fatal("asked for explicitly: present")
	}
}

func TestWelcomeGateRevealWaitsForPage(t *testing.T) {
	var g welcomeGate
	if g.reveal() {
		t.Fatal("tray reveal before the page loaded must not show an empty frame")
	}
	if !g.pageLoaded() {
		t.Fatal("the reveal made it wanted: show once the page has loaded")
	}
	g.shown()
	if !g.reveal() {
		t.Fatal("loaded: reveal brings it forward")
	}
}

func TestPrepClosable(t *testing.T) {
	cases := []struct {
		name                                             string
		isPrep, isCurrent, harnessUp, pending, navigated bool
		closeNow, retry                                  bool
	}{
		{"hidden behind the main window", true, false, true, false, true, true, false},
		{"not navigated yet", true, false, true, false, false, false, true},
		{"claimed by showPrep (current)", true, true, false, false, true, false, false},
		{"a newer welcome window", false, false, true, false, true, false, false},
		{"restart waiting for the main window", true, false, true, true, true, false, false},
		{"main window not up", true, false, false, false, true, false, false},
	}
	for _, c := range cases {
		closeNow, retry := prepClosable(c.isPrep, c.isCurrent, c.harnessUp, c.pending, c.navigated)
		if closeNow != c.closeNow || retry != c.retry {
			t.Errorf("%s: prepClosable = %v,%v want %v,%v", c.name, closeNow, retry, c.closeNow, c.retry)
		}
	}
	// A claim (ensurePrep(true): s.win = prep, gate.want) is enough on its
	// own: want takes the main window down in the gate, so even a check that
	// missed s.win refuses.
	var g welcomeGate
	g.want()
	g.pageLoaded()
	g.shown()
	g.harnessShown()
	if c, _ := prepClosable(true, false, g.harness, false, true); !c {
		t.Fatal("hidden behind the main window: closable")
	}
	g.want()
	if c, r := prepClosable(true, false, g.harness, false, true); c || r {
		t.Fatal("claimed: must not close")
	}
}

// harnessModel plays showPrep / present / reveal through the decision
// functions the way window.go does, with the gate.
type harnessModel struct {
	gate           welcomeGate
	pending        bool
	harnessVisible bool
	prepVisible    bool
	prepCurrent    bool
}

func (m *harnessModel) showPrep(created bool) {
	m.prepCurrent = true
	m.gate.want()
	visible := created && !m.pending && m.harnessVisible
	m.pending = harnessStaysForPrep(m.pending, created, visible, false, m.gate.visible)
	if !m.pending {
		m.harnessVisible = false
	}
}

func (m *harnessModel) present() {
	if !m.gate.presentable() {
		return
	}
	m.gate.shown()
	m.prepVisible = true
	if m.pending {
		m.pending = false
		m.harnessVisible = false
	}
}

func (m *harnessModel) revealStandIn() {
	if harnessStandsIn(m.pending, m.prepCurrent, m.gate.visible) {
		m.harnessVisible = true
	}
}

func TestHarnessStaysThroughRepeatedShowPrep(t *testing.T) {
	m := harnessModel{harnessVisible: true}
	m.gate.harnessShown()
	m.showPrep(true) // sign-out / update: a new welcome window
	for i := 0; i < 5; i++ {
		m.showPrep(false) // download ticks, the recover card's second call
		if !m.harnessVisible || !m.pending {
			t.Fatalf("call %d before the page loaded hid the main window", i+2)
		}
	}
	if m.gate.pageLoaded() {
		m.present()
	}
	if m.harnessVisible || !m.prepVisible || m.pending {
		t.Fatalf("after present: harness=%v prep=%v pending=%v", m.harnessVisible, m.prepVisible, m.pending)
	}
	// Later calls with the welcome window on screen: nothing to keep.
	m.showPrep(false)
	if m.pending || m.harnessVisible {
		t.Fatal("welcome window already shown: the main window must not come back")
	}
}

func TestHarnessStaysForPrepCases(t *testing.T) {
	cases := []struct {
		pending, created, harnessVisible, background, prepVisible, want bool
	}{
		{false, true, true, false, false, true},
		{false, true, false, false, false, false}, // main window was hidden (tray)
		{false, false, true, false, false, false}, // reused, already loaded
		{true, false, false, false, false, true},  // a later call while pending
		{true, false, false, false, true, false},  // already swapped
		{true, true, true, true, false, false},    // background launch
	}
	for _, c := range cases {
		if got := harnessStaysForPrep(c.pending, c.created, c.harnessVisible, c.background, c.prepVisible); got != c.want {
			t.Errorf("harnessStaysForPrep(%+v) = %v", c, got)
		}
	}
}

func TestRevealAfterPresentDoesNotBringHarnessBack(t *testing.T) {
	m := harnessModel{harnessVisible: true}
	m.gate.harnessShown()
	m.showPrep(true)
	// reveal snapshots "pending" here, then the page loads and present
	// swaps before reveal shows the main window.
	snapshot := m.pending
	m.gate.pageLoaded()
	m.present()
	if snapshot {
		m.revealStandIn() // re-checked under the lock
	}
	if m.harnessVisible {
		t.Fatal("reveal brought the main window back over the welcome window")
	}
	// Before present: reveal does bring it forward.
	n := harnessModel{harnessVisible: true}
	n.gate.harnessShown()
	n.showPrep(true)
	n.harnessVisible = false // say it was minimised and hidden by something else
	n.revealStandIn()
	if !n.harnessVisible {
		t.Fatal("still loading: the main window stands in")
	}
}

// fakeUIThread runs window calls like Wails' InvokeSync: a call from any
// other goroutine waits until the UI thread has run it; a call on the UI
// thread runs at once.
type fakeUIThread struct {
	tasks chan func()
	id    uint64
}

func goroutineID() uint64 {
	buf := make([]byte, 64)
	buf = buf[:runtime.Stack(buf, false)]
	var id uint64
	fmt.Sscanf(strings.TrimPrefix(string(buf), "goroutine "), "%d", &id)
	return id
}

func newFakeUIThread() *fakeUIThread {
	ui := &fakeUIThread{tasks: make(chan func(), 64)}
	started := make(chan struct{})
	go func() {
		ui.id = goroutineID()
		close(started)
		for f := range ui.tasks {
			f()
		}
	}()
	<-started
	return ui
}

func (ui *fakeUIThread) invokeSync(f func()) {
	if goroutineID() == ui.id {
		f()
		return
	}
	done := make(chan struct{})
	ui.tasks <- func() { f(); close(done) }
	<-done
}

type fakeSwapWindow struct {
	ui      *fakeUIThread
	visible atomic.Bool
}

func (w *fakeSwapWindow) Show() application.Window {
	w.ui.invokeSync(func() { w.visible.Store(true) })
	return nil
}

func (w *fakeSwapWindow) Hide() application.Window {
	w.ui.invokeSync(func() { w.visible.Store(false) })
	return nil
}

func (w *fakeSwapWindow) Focus() { w.ui.invokeSync(func() {}) }

// present (a goroutine: the page-loaded event) and reveal's standIn (on the
// UI thread: the tray click) race over and over. Neither may hang, and the
// end state is always the welcome window up and the main window hidden.
func TestPresentAndStandInNeverDeadlock(t *testing.T) {
	ui := newFakeUIThread()
	for i := 0; i < 300; i++ {
		s := &shellWindows{}
		s.gate.harnessShown()
		s.gate.want() // showPrep: a new welcome window, page not loaded
		s.harnessUntilPrep = true
		harness := &fakeSwapWindow{ui: ui}
		harness.visible.Store(true)
		prep := &fakeSwapWindow{ui: ui}

		var wg sync.WaitGroup
		wg.Add(2)
		go func() { // onLoaded → present
			defer wg.Done()
			s.mu.Lock()
			s.gate.pageLoaded()
			s.mu.Unlock()
			s.presentWith(func() bool { return true }, prep, func() swapWindow { return harness }, func() {
				ui.invokeSync(func() {}) // keepOnScreen
			})
		}()
		ui.tasks <- func() { // the tray click, on the UI thread
			defer wg.Done()
			s.standIn(harness, func() bool { return true })
		}
		done := make(chan struct{})
		go func() { wg.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatalf("round %d: present and standIn deadlocked", i)
		}
		// Drain: any call still queued has run.
		ui.invokeSync(func() {})
		if !prep.visible.Load() || harness.visible.Load() {
			t.Fatalf("round %d: prep visible=%v harness visible=%v, want true,false", i, prep.visible.Load(), harness.visible.Load())
		}
	}
}

// fakeOps runs revealWith's window calls on fake windows over a fake UI
// thread, keyed by the (never run) Wails windows used as identities.
type fakeOps struct {
	s       *shellWindows
	windows map[*application.WebviewWindow]*fakeSwapWindow
}

func (o fakeOps) show(w *application.WebviewWindow) { o.windows[w].Show(); o.windows[w].Focus() }
func (o fakeOps) hide(w *application.WebviewWindow) { o.windows[w].Hide() }
func (o fakeOps) present(prep *application.WebviewWindow) {
	o.s.presentWith(func() bool { return prep == o.s.prep }, o.windows[prep], func() swapWindow {
		return o.windows[o.s.harness]
	}, nil)
}
func (o fakeOps) standIn(harness, prep *application.WebviewWindow) {
	o.s.standIn(o.windows[harness], func() bool { return o.s.win == prep })
}
func (o fakeOps) closeLater(*application.WebviewWindow) {}

type revealRig struct {
	s               *shellWindows
	ops             fakeOps
	prep, harness   *application.WebviewWindow
	fPrep, fHarness *fakeSwapWindow
	ui              *fakeUIThread
}

func newRevealRig(ui *fakeUIThread) *revealRig {
	r := &revealRig{s: &shellWindows{}, ui: ui, prep: &application.WebviewWindow{}, harness: &application.WebviewWindow{}}
	r.fPrep, r.fHarness = &fakeSwapWindow{ui: ui}, &fakeSwapWindow{ui: ui}
	r.ops = fakeOps{s: r.s, windows: map[*application.WebviewWindow]*fakeSwapWindow{r.prep: r.fPrep, r.harness: r.fHarness}}
	r.s.prep, r.s.harness = r.prep, r.harness
	return r
}

// harnessReady is revealWhenReady's reveal: state first, then the windows.
func (r *revealRig) harnessReady() {
	r.s.mu.Lock()
	r.s.pendingReveal = nil
	if r.s.win != r.harness {
		r.s.mu.Unlock()
		return
	}
	r.s.gate.harnessShown()
	r.s.harnessUntilPrep = false
	r.s.mu.Unlock()
	r.fHarness.Show()
	r.fPrep.Hide()
}

func (r *revealRig) settle() { r.ui.invokeSync(func() {}) }

// showPrep kept the main window up, then the main window restarted
// (showHarness) and the tray revealed the welcome window; the main window
// became ready before reveal's last pass. It must stay on screen.
func TestRevealKeepsMainWindowThatBecameCurrent(t *testing.T) {
	ui := newFakeUIThread()
	r := newRevealRig(ui)
	r.fHarness.visible.Store(true)
	r.s.gate.harnessShown()
	// 1. showPrep: new welcome window, main window kept.
	r.s.win = r.prep
	r.s.gate.want()
	r.s.harnessUntilPrep = true
	r.s.gate.pageLoaded()
	// 2. showHarness: the main window is current again, loading.
	r.s.win = r.harness
	r.s.pendingReveal = func() {}
	// 3. the tray: reveal shows the welcome window (present) ...
	r.s.mu.Lock()
	front := r.s.frontLocked()
	r.s.mu.Unlock()
	if front != r.prep {
		t.Fatal("while the main window loads, the welcome window is in front")
	}
	r.ops.present(r.prep)
	// 4. ... the main window reports ready ...
	r.harnessReady()
	// 5. ... and reveal's last pass runs.
	r.s.revealWith(r.ops)
	r.settle()
	if !r.fHarness.visible.Load() || r.fPrep.visible.Load() {
		t.Fatalf("main window visible=%v, welcome visible=%v; want true,false", r.fHarness.visible.Load(), r.fPrep.visible.Load())
	}
}

// Background launch: the tray opened Qiao while dsh started; the main window
// became ready while reveal was making the welcome window. reveal must show
// the main window and not want the welcome one.
func TestRevealAfterBackgroundHarnessReady(t *testing.T) {
	ui := newFakeUIThread()
	r := newRevealRig(ui)
	r.s.win = r.harness
	r.s.pendingReveal = func() {}
	// ensurePrep made r.prep (already in the rig); meanwhile ready:
	r.harnessReady()
	r.s.mu.Lock()
	r.s.gate.pageLoaded() // the welcome page loads too
	r.s.mu.Unlock()
	if !r.s.revealWith(r.ops) {
		t.Fatal("there is a window")
	}
	r.settle()
	if !r.fHarness.visible.Load() || r.fPrep.visible.Load() {
		t.Fatalf("main window visible=%v, welcome visible=%v; want true,false", r.fHarness.visible.Load(), r.fPrep.visible.Load())
	}
	r.s.mu.Lock()
	wanted, harnessUp := r.s.gate.wanted, r.s.gate.harness
	r.s.mu.Unlock()
	if wanted || !harnessUp {
		t.Fatalf("reveal re-wanted the welcome window (wanted=%v harness=%v): its page load would show 正在准备", wanted, harnessUp)
	}
}

// Rapid tray clicks run reveal concurrently (go show()). Whatever the
// state, the front window ends up on screen and the other hidden.
func TestConcurrentRevealsSettle(t *testing.T) {
	ui := newFakeUIThread()
	for i := 0; i < 200; i++ {
		r := newRevealRig(ui)
		harnessFront := i%2 == 0
		if harnessFront {
			r.s.win = r.harness
			r.s.gate.harnessShown()
			r.fPrep.visible.Store(true) // something ordered it back in
		} else {
			r.s.win = r.prep
			r.s.gate.want()
			r.s.gate.pageLoaded()
			r.fHarness.visible.Store(true)
		}
		var wg sync.WaitGroup
		for k := 0; k < 3; k++ {
			wg.Add(1)
			go func() { defer wg.Done(); r.s.revealWith(r.ops) }()
		}
		done := make(chan struct{})
		go func() { wg.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatalf("round %d: reveals hung", i)
		}
		r.settle()
		if harnessFront && (!r.fHarness.visible.Load() || r.fPrep.visible.Load()) {
			t.Fatalf("round %d: main window front, got harness=%v prep=%v", i, r.fHarness.visible.Load(), r.fPrep.visible.Load())
		}
		if !harnessFront && (!r.fPrep.visible.Load() || r.fHarness.visible.Load()) {
			t.Fatalf("round %d: welcome window front, got harness=%v prep=%v", i, r.fHarness.visible.Load(), r.fPrep.visible.Load())
		}
	}
}

func TestRevealHides(t *testing.T) {
	cases := []struct {
		frontIsPrep, loading, untilPrep, hidePrep, hideHarness bool
	}{
		{false, false, false, true, false},
		{true, false, false, false, true},
		{true, true, false, false, false},
		{true, false, true, false, false},
	}
	for _, c := range cases {
		hp, hh := revealHides(c.frontIsPrep, c.loading, c.untilPrep)
		if hp != c.hidePrep || hh != c.hideHarness {
			t.Errorf("revealHides(%v,%v,%v) = %v,%v", c.frontIsPrep, c.loading, c.untilPrep, hp, hh)
		}
	}
}

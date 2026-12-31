package app

import (
	"log"
	"runtime"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

const (
	openHarnessEvent = "qiao:open-harness"
	showPrepEvent    = "qiao:show-prep"
)

type shellWindows struct {
	app      *application.App
	createMu sync.Mutex // making the welcome window (ensurePrep)
	mu       sync.Mutex
	win      *application.WebviewWindow
	prep     *application.WebviewWindow // the welcome window (welcome.go)
	harness  *application.WebviewWindow
	gate     welcomeGate
	// background: a login launch (autostart.go) that has shown nothing yet.
	// The windows load and change as usual, hidden; the first time the user
	// asks for Qiao (tray, Dock, shortcut, a second launch, a notification)
	// whichever window is current comes up.
	background bool
	// onLeaveBackground runs when the user first opens a background launch,
	// before the window comes up: an offer put off, an update held for this
	// (autostart_update.go).
	onLeaveBackground func()

	pendingReveal func()
	revealGen     int

	// harnessUntilPrep: showPrep made a new welcome window while the main
	// window was on screen; the main window stays until present shows the
	// welcome one, so the screen is never empty while its page loads.
	harnessUntilPrep bool
}

// Locking rule: no lock here (createMu aside, see ensurePrep) is held across
// a window call that waits for the UI thread (Show, Hide, Focus, IsVisible,
// keepOnScreen, ...). The tray's click runs on the UI thread and calls
// reveal; a goroutine holding s.mu while waiting for the UI thread would hang
// both. State is decided and flipped under s.mu, the window calls come after,
// and a call that may have lost a race is checked again and undone.

// swapWindow is the part of a window present and standIn use (a fake in
// tests).
type swapWindow interface {
	Show() application.Window
	Hide() application.Window
	Focus()
}

// harnessStaysForPrep decides, in showPrep, whether the main window stays on
// screen until present shows the welcome window: always while an earlier
// showPrep's new welcome window is still waiting for its page (download
// progress and crash recovery call showPrep again and again), or when this
// call made a new one and the main window is on screen. Never for a
// background launch (nothing is on screen anyway).
func harnessStaysForPrep(pending, created, harnessVisible, background, prepVisible bool) bool {
	if background {
		return false
	}
	if pending && !prepVisible {
		return true
	}
	return created && harnessVisible
}

// harnessStandsIn decides, in reveal, whether the main window is brought back
// in place of a welcome window still loading: only while the swap is still
// pending, the welcome window is the current one and not yet shown.
func harnessStandsIn(pending, prepCurrent, prepVisible bool) bool {
	return pending && prepCurrent && !prepVisible
}

// welcomeReplaceTimeout is welcomeFirstShowTimeout for a welcome window made
// while the main window exists: the main window stays on screen meanwhile,
// so it can wait longer for the page rather than show a bare frame.
const welcomeReplaceTimeout = 4 * time.Second

// closePrepWhenHidden: on Windows the welcome window is destroyed once the
// main window has replaced it, instead of staying hidden. A hidden WebView2
// kept its renderer busy (welcome.css spinner and slides: a steady 4% of a
// laptop's CPU, plus GPU-process time, for the whole run). showPrep makes a
// new one when it is needed again (sign-out, update, recover, switching
// workspace); its page asks for the current state when it loads
// (prepReadyEvent). macOS stops drawing a hidden window's WKWebView, so it
// keeps the hidden one as before.
var closePrepWhenHidden = runtime.GOOS == "windows"

// prepCloseDelay: how long after the main window came up the hidden welcome
// window is destroyed; well past its WebView2's creation, and long enough
// that a showPrep right after (a failing first page) reuses it.
const prepCloseDelay = 5 * time.Second

// prepCloseTries bounds the waits for a welcome window whose WebView2 never
// reported a navigation: after that it is left hidden rather than destroyed
// mid-creation.
const prepCloseTries = 12

// closingWindows are windows the shell is destroying on purpose: hideOnClose
// lets their close through. navigatedWindows are welcome windows whose
// WebView finished a real navigation (closePrep only destroys one whose
// WebView2 is made).
var closingWindows, navigatedWindows sync.Map

// showPrep puts the welcome window on screen (creating it the first time)
// and hides the main window: sign-in, sign-out, an update offer, recover,
// errors, installing an update.
func (s *shellWindows) showPrep() *application.WebviewWindow {
	// Claimed (made current, wanted) under createMu: closePrep cannot
	// destroy it between here and the lines below.
	prep, created, now := s.ensurePrep(true)
	s.mu.Lock()
	harness := s.harness
	pending := s.harnessUntilPrep
	s.mu.Unlock()
	// A new window's page has not loaded yet: keep the main window until
	// present shows it, instead of an empty screen (or a bare frame).
	visible := created && !pending && harness != nil && harness.IsVisible()
	s.mu.Lock()
	s.harnessUntilPrep = harness != nil && harnessStaysForPrep(s.harnessUntilPrep, created, visible, s.background, s.gate.visible)
	hide := harness != nil && !s.harnessUntilPrep
	s.mu.Unlock()
	if hide {
		harness.Hide()
	}
	setThemeTarget(func() *application.WebviewWindow { return s.current() })
	if !created {
		// The page asked for the theme once, when it first loaded; the user
		// may have changed it in Settings since (sign-out, switching
		// workspace and update offers show this same window again).
		if s.app != nil {
			s.app.Event.Emit(themePrefEvent, prepThemePreference())
		}
		// The window's own appearance too: it was pinned at creation and the
		// theme listener only restyles the harness, so a light page would sit
		// in a DarkAqua window (dark-variant traffic lights on white).
		applyChrome(prep, knownThemeDark())
	}
	// A new window too: on Windows the hidden one was destroyed once the main
	// window was up (closePrep), and this one replaces it where it was.
	centreOver(s.app, prep, harness)
	if now {
		s.present(prep)
	}
	return prep
}

// showPrepQuietly is the launch of a signed-in user: the welcome window loads
// hidden and only comes up after welcomeQuietStart, unless the main window
// is on screen by then (or something asked for the welcome window sooner).
func (s *shellWindows) showPrepQuietly(wait time.Duration) {
	s.ensurePrep(false)
	s.mu.Lock()
	if s.win == nil {
		s.win = s.prep
	}
	s.mu.Unlock()
	setThemeTarget(func() *application.WebviewWindow { return s.current() })
	time.AfterFunc(wait, func() {
		s.mu.Lock()
		now := s.gate.quietOver()
		prep := s.prep
		s.mu.Unlock()
		if now {
			s.present(prep)
		}
	})
}

// ensurePrep returns the welcome window, making it the first time. Not under
// s.mu: making a window waits on the main thread, and the window's own
// callbacks take s.mu. claim (showPrep) also makes it the current, wanted
// window before createMu is let go, so closePrep never destroys a window
// showPrep is about to show; now is the gate's answer then. createMu is the
// one lock held while waiting for the UI thread (making the window): only
// goroutines take it (showPrep, reveal off the tray's goroutine, closePrep,
// which makes no window call under it), never the UI thread.
func (s *shellWindows) ensurePrep(claim bool) (prep *application.WebviewWindow, created, now bool) {
	s.createMu.Lock()
	defer s.createMu.Unlock()
	s.mu.Lock()
	prep = s.prep
	replacing := s.harness != nil
	s.mu.Unlock()
	if prep == nil {
		timeout := welcomeFirstShowTimeout
		if replacing {
			timeout = welcomeReplaceTimeout
		}
		prep = s.newPrep(timeout)
		created = true
		s.mu.Lock()
		s.prep = prep
		s.mu.Unlock()
	}
	if claim {
		s.mu.Lock()
		s.win = prep
		now = s.gate.want()
		s.mu.Unlock()
	}
	return prep, created, now
}

// newPrep makes the welcome window, hidden; the gate shows it once its page
// has loaded.
func (s *shellWindows) newPrep(firstShowTimeout time.Duration) *application.WebviewWindow {
	win := newWelcomeWindow(s.app)
	hideOnClose(win)
	var loaded atomic.Bool
	onLoaded := func() {
		if !loaded.CompareAndSwap(false, true) {
			return
		}
		s.mu.Lock()
		if _, gone := closingWindows.Load(win); gone {
			// Destroyed already (closePrep): the gate belongs to the next one.
			s.mu.Unlock()
			return
		}
		now := s.gate.pageLoaded()
		s.mu.Unlock()
		if now {
			s.present(win)
		}
	}
	onNav := func(*application.WindowEvent) {
		navigatedWindows.Store(win, true)
		onLoaded()
	}
	win.OnWindowEvent(events.Mac.WebViewDidFinishNavigation, onNav)
	win.OnWindowEvent(events.Windows.WebViewNavigationCompleted, onNav)
	time.AfterFunc(firstShowTimeout, onLoaded)
	return win
}

// setOnLeaveBackground sets onLeaveBackground.
func (s *shellWindows) setOnLeaveBackground(f func()) {
	s.mu.Lock()
	s.onLeaveBackground = f
	s.mu.Unlock()
}

// startInBackground makes this launch a background one: no window until the
// user asks for one.
func (s *shellWindows) startInBackground() {
	s.mu.Lock()
	s.background = true
	s.mu.Unlock()
	backgroundNow.Store(true)
}

// leaveBackground ends the background launch (the user asked for Qiao); true
// when it was one.
func (s *shellWindows) leaveBackground() bool {
	s.mu.Lock()
	was := s.background
	s.background = false
	hook := s.onLeaveBackground
	s.mu.Unlock()
	if was {
		backgroundNow.Store(false)
		markBackgroundLeft()
		log.Printf("background launch: the user opened Qiao")
		if hook != nil {
			hook()
		}
	}
	return was
}

// resumeLaunch is a macOS start held back as a possible login launch that
// turned out to be an ordinary one: it shows what the launch would have.
func (s *shellWindows) resumeLaunch(show launchShow) {
	if !s.leaveBackground() {
		return
	}
	if s.current() == nil {
		switch show {
		case launchShowQuiet:
			s.showPrepQuietly(welcomeQuietStart)
		case launchShowNow:
			s.showPrep()
		}
		return
	}
	s.reveal()
}

// present shows the welcome window and brings it forward.
func (s *shellWindows) present(win *application.WebviewWindow) {
	s.presentWith(func() bool { return win == s.prep }, win, func() swapWindow {
		if s.harness == nil {
			return nil
		}
		return s.harness
	}, func() { keepOnScreen(s.app, win) })
}

// presentWith is present: isPrep and harness run under s.mu, the window
// calls after it. A pending swap (showPrep kept the main window up) is taken
// under the lock, so a racing standIn sees it done and backs off.
func (s *shellWindows) presentWith(isPrep func() bool, win swapWindow, harness func() swapWindow, onScreen func()) {
	s.mu.Lock()
	if !isPrep() || !s.gate.presentable() || s.background {
		s.mu.Unlock()
		return
	}
	s.gate.shown()
	var hide swapWindow
	if s.harnessUntilPrep {
		hide = harness()
		s.harnessUntilPrep = false
	}
	s.mu.Unlock()
	if onScreen != nil {
		onScreen()
	}
	win.Show()
	win.Focus()
	if hide != nil {
		// Only now: the welcome window is up in its place (showPrep).
		hide.Hide()
	}
}

// standIn brings the main window forward in place of a new welcome window
// whose page is still loading (reveal). If present swapped them while the
// main window was being shown, it is hidden again: present's own Hide comes
// after its swap, so whichever order the calls land in, the main window ends
// up hidden once the welcome window is shown.
func (s *shellWindows) standIn(harness swapWindow, prepCurrent func() bool) {
	s.mu.Lock()
	stand := harnessStandsIn(s.harnessUntilPrep, prepCurrent(), s.gate.visible)
	s.mu.Unlock()
	if !stand {
		return
	}
	harness.Show()
	harness.Focus()
	s.mu.Lock()
	swapped := s.gate.visible && prepCurrent()
	s.mu.Unlock()
	if swapped {
		harness.Hide()
	}
}

// centreOver puts the welcome window in the middle of the main window it
// replaces (sign-out, update, recover), so it comes up where the user was
// looking. A minimised or hidden-off-screen main window is skipped.
func centreOver(app *application.App, win, over *application.WebviewWindow) {
	if win == nil || over == nil || over.IsMinimised() {
		return
	}
	w, h := over.Size()
	if w <= 0 || h <= 0 {
		return
	}
	x, y := over.Position()
	win.SetPosition(x+(w-welcomeWidth)/2, y+(h-welcomeHeight)/2)
	keepOnScreen(app, win)
}

// hideOnClose turns the window's close button into "hide to tray". Quitting
// goes through the tray menu, Cmd+Q or the app menu, which destroy the app
// without a close request. A window in closingWindows (closePrep) closes.
func hideOnClose(win *application.WebviewWindow) {
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if _, ok := closingWindows.Load(win); ok {
			return
		}
		e.Cancel()
		win.Hide()
	})
}

// reveal brings back whichever window is on screen, e.g. from the tray or
// the Dock after the user closed it. While the harness is still waiting to
// report ready that is prep, not the harness. The other window is hidden
// again in case something else ordered it back in.
func (s *shellWindows) reveal() {
	s.leaveBackground()
	s.mu.Lock()
	loading := s.pendingReveal != nil && s.prep == nil
	s.mu.Unlock()
	if loading {
		// A background launch opened before the main window was ready: the
		// welcome window (正在准备) was never made. Made now, it stays
		// the window on screen until revealWhenReady swaps in the main one
		// (s.win stays the harness). If the main window became ready while
		// it was being made, revealWith shows that instead.
		s.ensurePrep(false)
	}
	if !s.revealWith(liveWindowOps{s}) {
		s.showPrep()
	}
}

// windowOps are reveal's window calls (fakes in tests). None is made under
// a lock.
type windowOps interface {
	show(w *application.WebviewWindow)
	hide(w *application.WebviewWindow)
	present(prep *application.WebviewWindow)
	standIn(harness, prep *application.WebviewWindow)
	closeLater(prep *application.WebviewWindow)
}

type liveWindowOps struct{ s *shellWindows }

func (o liveWindowOps) show(w *application.WebviewWindow) {
	w.Show()
	w.Focus() // also un-minimises
	// Not for a maximised or full-screen window, whose frame runs past the
	// work area by design.
	if !w.IsMaximised() && !w.IsFullscreen() {
		keepOnScreen(o.s.app, w)
	}
}

func (o liveWindowOps) hide(w *application.WebviewWindow) { w.Hide() }

func (o liveWindowOps) present(prep *application.WebviewWindow) {
	o.s.present(prep)
	prep.UnMinimise()
}

func (o liveWindowOps) standIn(harness, prep *application.WebviewWindow) {
	o.s.standIn(harness, func() bool { return o.s.win == prep })
}

func (o liveWindowOps) closeLater(prep *application.WebviewWindow) { o.s.closePrepLater(prep, 0) }

// frontLocked is the window that belongs on screen: the welcome window while
// it is current or while a main window it stands in front of is still
// loading (pendingReveal), otherwise the current one. Under s.mu.
func (s *shellWindows) frontLocked() *application.WebviewWindow {
	if s.prep != nil && (s.win == s.prep || s.pendingReveal != nil) {
		return s.prep
	}
	return s.win
}

// revealHides is reveal's last pass, from the state at the time of the
// check: the welcome window goes when the main window is the front one; the
// main window goes when the welcome window is in front, unless showPrep is
// keeping it up until the welcome window shows (untilPrep) or it is still
// loading behind it (hidden anyway; hiding it again could race its reveal).
func revealHides(frontIsPrep, loading, untilPrep bool) (hidePrep, hideHarness bool) {
	if !frontIsPrep {
		return true, false
	}
	return false, !loading && !untilPrep
}

// revealWith brings the front window up (tray, Dock, a second launch) and
// hides the other in case something else ordered it back in. Every decision
// is taken from the state under s.mu at that moment, not from an earlier
// snapshot: the main window may have become ready, or a showPrep may have
// come in, meanwhile. False when there is no window yet (the caller makes
// the welcome one).
func (s *shellWindows) revealWith(ops windowOps) bool {
	s.mu.Lock()
	front, prep, harness := s.frontLocked(), s.prep, s.harness
	frontIsPrep := front != nil && front == prep
	loaded := false
	if frontIsPrep {
		// Not showPrep: that would make prep current and a harness still
		// loading behind it would then never be revealed.
		loaded = s.gate.reveal()
	}
	s.mu.Unlock()
	if front == nil {
		return false
	}
	switch {
	case frontIsPrep && loaded:
		ops.present(prep)
	case frontIsPrep && harness != nil:
		// The new welcome window is still loading: the main window stands
		// in until present swaps them.
		ops.standIn(harness, prep)
	case !frontIsPrep:
		ops.show(front)
	}

	s.mu.Lock()
	front, prep, harness = s.frontLocked(), s.prep, s.harness
	hidePrep, hideHarness := revealHides(front != nil && front == prep, s.pendingReveal != nil, s.harnessUntilPrep)
	s.mu.Unlock()
	if hidePrep && prep != nil {
		ops.hide(prep)
		s.undoHide(ops, prep)
		// Made by a reveal while the main window loaded, or left over:
		// closePrep collects it if it stays hidden.
		ops.closeLater(prep)
	}
	if hideHarness && harness != nil {
		ops.hide(harness)
		s.undoHide(ops, harness)
	}
	return true
}

// undoHide shows w again if it became the front window while reveal hid it
// (a showPrep or the main window's reveal in between).
func (s *shellWindows) undoHide(ops windowOps, w *application.WebviewWindow) {
	s.mu.Lock()
	show := false
	if w == s.frontLocked() {
		if w == s.prep {
			show = s.gate.visible
		} else {
			show = s.pendingReveal == nil
		}
	}
	s.mu.Unlock()
	if show {
		ops.show(w)
	}
}

func (s *shellWindows) current() *application.WebviewWindow {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.win
}

func (s *shellWindows) shouldReveal(harness *application.WebviewWindow) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return shouldRevealHarness(s.win, harness)
}

func shouldRevealHarness(current, harness *application.WebviewWindow) bool {
	return current == harness
}

// harnessRevealTimeout shows the harness even if it never reports ready
// (say a dsh update changed its boot page), so startup cannot stall on prep.
const harnessRevealTimeout = 15 * time.Second

func (s *shellWindows) showHarness(dshURL string) *application.WebviewWindow {
	s.mu.Lock()
	h := s.harness
	prep := s.prep
	s.mu.Unlock()

	if h != nil {
		h.SetURL(dshURL)
	} else {
		log.Printf("opening harness window")
		h = newHarnessWindow(s.app, dshURL)
		next := h
		setThemeListener(func(dark bool) {
			rememberTheme(dark)
			applyChrome(next, dark)
		})
		hideOnClose(h)
	}

	s.mu.Lock()
	s.win = h
	s.harness = h
	s.mu.Unlock()
	setThemeTarget(func() *application.WebviewWindow { return s.current() })
	s.revealWhenReady(h, prep)
	return h
}

// revealWhenReady keeps prep in front until the harness page reports that
// Harness's own boot card is gone (see bootFailWatchJS), then swaps.
func (s *shellWindows) revealWhenReady(h, prep *application.WebviewWindow) {
	var shown atomic.Bool
	started := time.Now()
	reveal := func(timedOut bool) {
		if !shown.CompareAndSwap(false, true) {
			return
		}
		// How long prep stayed after the harness was opened, and whether the page
		// said it was ready: a launch that always ends on the timeout means the
		// init script (harnessInitJS) never ran.
		if timedOut {
			log.Printf("harness: no ready report in %s; showing it anyway", harnessRevealTimeout)
		} else {
			log.Printf("harness ready in %s", time.Since(started).Round(10*time.Millisecond))
		}
		// Boot-fail recover (or any later showPrep) may have already taken
		// the foreground. Do not pop the hidden harness over it.
		if !s.shouldReveal(h) {
			h.Hide()
			return
		}
		// The main window has its own frame (the saved one); the small
		// welcome window just goes once the main window is up. A launch
		// that got here within welcomeQuietStart never showed it.
		s.mu.Lock()
		s.gate.harnessShown()
		s.harnessUntilPrep = false
		hidden := s.background
		if prep == nil {
			// Made after the harness by reveal (a background launch opened
			// while dsh was still starting).
			prep = s.prep
		}
		s.mu.Unlock()
		if hidden {
			// Background launch: ready, and the window the user gets the
			// moment they open Qiao (reveal shows s.win, the harness).
			log.Printf("background launch: main window ready, kept hidden")
			applyChrome(h, knownThemeDark())
			if prep != nil {
				prep.Hide()
				s.closePrepLater(prep, 0)
			}
			return
		}
		h.Show()
		h.Focus()
		applyChrome(h, knownThemeDark())
		if prep != nil {
			prep.Hide()
			s.closePrepLater(prep, 0)
		}
	}
	s.mu.Lock()
	s.revealGen++
	gen := s.revealGen
	s.pendingReveal = func() { reveal(false) }
	s.mu.Unlock()
	time.AfterFunc(harnessRevealTimeout, func() {
		s.mu.Lock()
		current := s.revealGen == gen
		if current {
			s.pendingReveal = nil
		}
		s.mu.Unlock()
		if current {
			reveal(true)
		}
	})
}

// closePrepLater destroys the hidden welcome window after prepCloseDelay
// (closePrepWhenHidden).
func (s *shellWindows) closePrepLater(prep *application.WebviewWindow, tries int) {
	if !closePrepWhenHidden || prep == nil {
		return
	}
	time.AfterFunc(prepCloseDelay, func() { s.closePrep(prep, tries+1) })
}

// closePrep destroys prep if it is still the hidden welcome window behind a
// main window that is up; anything that brought it back since (showPrep,
// reveal while loading, a restart waiting for the main window) keeps it. The
// next showPrep makes a new one. Under createMu, so ensurePrep never hands
// out the window being destroyed.
func (s *shellWindows) closePrep(prep *application.WebviewWindow, tries int) {
	s.createMu.Lock()
	s.mu.Lock()
	_, navigated := navigatedWindows.Load(prep)
	closing, retry := prepClosable(s.prep == prep, s.win == prep, s.gate.harness, s.pendingReveal != nil, navigated)
	if closing {
		s.prep = nil
		s.gate.prepClosed()
		closingWindows.Store(prep, true)
		navigatedWindows.Delete(prep)
	}
	s.mu.Unlock()
	s.createMu.Unlock()
	if retry {
		// Its WebView2 has not finished loading: destroying it mid-creation is
		// not safe. Try again later.
		if tries < prepCloseTries {
			s.closePrepLater(prep, tries)
		}
		return
	}
	if !closing {
		return
	}
	log.Printf("welcome window: closed behind the main window")
	welcomeWindows.Delete(prep)
	// Once the close has gone through hideOnClose, forget it everywhere.
	prep.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) {
		closingWindows.Delete(prep)
		windowBackgrounds.forget(prep)
	})
	prep.Close()
}

// prepClosable is closePrep's verdict: close the welcome window only while it
// is still the welcome window (isPrep), not the current one (a showPrep
// claimed it), the main window is up and no restart is waiting for it; retry
// when all that holds but its WebView2 has not navigated yet.
func prepClosable(isPrep, isCurrent, harnessUp, revealPending, navigated bool) (closeNow, retry bool) {
	idle := isPrep && !isCurrent && harnessUp && !revealPending
	return idle && navigated, idle && !navigated
}

func (s *shellWindows) harnessReady() {
	s.mu.Lock()
	reveal := s.pendingReveal
	s.pendingReveal = nil
	s.mu.Unlock()
	if reveal != nil {
		reveal()
	}
}

// newWelcomeWindow makes the welcome window (welcome.go), hidden.
func newWelcomeWindow(app *application.App) *application.WebviewWindow {
	dark := knownThemeDark()
	win := app.Window.NewWithOptions(welcomeWindowOptions(dark, prepPageURL()))
	markWelcomeWindow(win)
	// The BackgroundColour option already paints it; runtime colour changes
	// wait for the page to load (window_background.go).
	deferBackgroundUntilReady(win)
	applyNativeChrome(win, dark)
	return win
}

func newHarnessWindow(app *application.App, dshURL string) *application.WebviewWindow {
	dark := knownThemeDark()
	opts := application.WebviewWindowOptions{
		Title:                appDisplayName(),
		Width:                mainWindowWidth,
		Height:               mainWindowHeight,
		MinWidth:             minFrameWidth,
		MinHeight:            minFrameHeight,
		HTML:                 harnessInitHTML,
		Hidden:               true,
		JS:                   harnessInitJS(),
		AllowSimpleEventEmit: true,
		// WebView2's own right-click menu (contextmenu_darwin.go covers macOS).
		DefaultContextMenuDisabled: true,
		Mac:                        macChrome(dark),
		// Windows only (false elsewhere): the web UI's caption row drags the
		// window, see window_caption.go.
		Frameless: framelessWindow,
		Windows: application.WindowsWindow{
			Theme:                  windowsTheme(),
			CustomTheme:            windowsCustomTheme(),
			NonClientRegionSupport: true,
		},
		BackgroundColour: themeBackground(dark),
		// Dev builds only: reload the page, open the inspector (devkeys.go).
		KeyBindings: mainDevKeyBindings(),
	}
	// Where the user left it last time (the welcome window before it is
	// small and fixed, so the main window never takes its frame).
	placeFromSaved(&opts, workAreas(app))
	// The web UI's darwin layout leaves html and body transparent and tints
	// the sidebar over whatever is behind it.
	opts.Mac.Backdrop = application.MacBackdropTranslucent
	// Windows 11: acrylic behind the same kind of translucent sidebar
	// (backdrop.go); elsewhere the options stay as they are.
	applyBackdropOptions(&opts)
	// 界面大小 (uizoom.go): Windows takes it when it makes the WebView2.
	uiZoomOptions(&opts)
	win := app.Window.NewWithOptions(opts)
	// Before loadHarness, so a theme change during load cannot reach a
	// WebView2 that has no controller yet (window_background.go).
	deferBackgroundUntilReady(win)
	rememberFrame(win)
	mirrorMaximised(win)
	watchBackdrop(win)
	// Dev builds: the window the debug menu resizes and shoots (devhost_dev.go).
	rememberDevWindow(win)
	keepUIZoom(win)
	loadHarness(win, dshURL)
	applyNativeChrome(win, dark)
	return win
}

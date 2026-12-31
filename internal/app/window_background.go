package app

import (
	"log"
	"runtime"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// Runtime background colour, kept off a WebView that is not ready yet.
//
// Why it was added: under Wails v3.0.0-beta.16 users on Windows hit a crash
// at launch (the window flashed and the process was gone), because
// edge.Chromium.SetBackgroundColour dereferenced a WebView2 controller that
// did not exist yet.
//
// Since v3.1.0 that part is fixed: edge.Chromium.SetBackgroundColour returns
// early while shuttingDown and goes through SetBackgroundColourWithError,
// which checks controller == nil and controller2 == nil and returns an error;
// SetBackgroundColour only logs it.
//
// The gate stays because one hole is still open: windowsWebviewWindow.
// setBackgroundColour (pkg/application/webview_window_windows.go) calls
// w.chromium.SetBackgroundColour without checking w.chromium itself, and
// Chromium.GetController reads e.controller, so a nil w.chromium is a nil
// dereference. That runs on the main thread inside InvokeSync's closure,
// where Wails' handlePanic recovers it and, with no PanicHandler set, calls
// App.fatal → os.Exit(1). Once Wails checks w.chromium there too, this gate
// can be reconsidered for removal.
//
// So the real protection is not to call it before the WebView is ready. A
// window created by newWelcomeWindow/newHarnessWindow starts "not ready"; until
// its first finished navigation (events.Windows.WebViewNavigationCompleted,
// events.Mac.WebViewDidFinishNavigation — the same signals shellWindows.newPrep
// uses, emitted by WebView2/WKWebView once a page has loaded, so the
// controller exists) applyChrome only records the colour it wanted, and the
// ready handler sets the latest one once.
//
// Deferring causes no visible jump: both windows are created with the
// BackgroundColour option for the same theme (knownThemeDark), which WebView2
// and the native window take at creation without going through this call, and
// they stay Hidden until the page has loaded. The deferred call re-applies the
// colour the window already has, or the newer one if the theme changed while
// it loaded.

type backgroundGate struct {
	mu    sync.Mutex
	state map[any]*backgroundState
}

type backgroundState struct {
	ready   bool
	pending *application.RGBA
}

var windowBackgrounds = &backgroundGate{state: map[any]*backgroundState{}}

// track marks key as not ready. Keys never tracked count as ready, so a
// window this file does not know about keeps the old behaviour.
func (g *backgroundGate) track(key any) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if _, ok := g.state[key]; !ok {
		g.state[key] = &backgroundState{}
	}
}

// forget drops key (a window that was destroyed).
func (g *backgroundGate) forget(key any) {
	g.mu.Lock()
	defer g.mu.Unlock()
	delete(g.state, key)
}

// request returns true if the colour may be set now; otherwise it keeps the
// colour for markReady.
func (g *backgroundGate) request(key any, colour application.RGBA) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	st, ok := g.state[key]
	if !ok || st.ready {
		return true
	}
	c := colour
	st.pending = &c
	return false
}

// markReady flips key to ready and hands back the colour still owed, if any.
// Only the first call returns one.
func (g *backgroundGate) markReady(key any) (application.RGBA, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	st, ok := g.state[key]
	if !ok || st.ready {
		return application.RGBA{}, false
	}
	st.ready = true
	if st.pending == nil {
		return application.RGBA{}, false
	}
	c := *st.pending
	st.pending = nil
	return c, true
}

// deferBackgroundUntilReady must run right after NewWithOptions, before
// anything can call applyChrome on win.
// Only Windows and macOS emit the ready events used here; elsewhere the window
// is left ungated so its background still follows the theme.
func deferBackgroundUntilReady(win *application.WebviewWindow) {
	if runtime.GOOS != "windows" && runtime.GOOS != "darwin" {
		return
	}
	windowBackgrounds.track(win)
	onReady := func(*application.WindowEvent) {
		if colour, ok := windowBackgrounds.markReady(win); ok {
			setBackgroundSafely(win, colour)
		}
	}
	win.OnWindowEvent(events.Windows.WebViewNavigationCompleted, onReady)
	win.OnWindowEvent(events.Mac.WebViewDidFinishNavigation, onReady)
}

// setWindowBackground is applyChrome's background step: now if the WebView is
// ready, else once it is.
func setWindowBackground(win *application.WebviewWindow, colour application.RGBA) {
	if !windowBackgrounds.request(win, colour) {
		return
	}
	setBackgroundSafely(win, colour)
}

// setBackgroundSafely stops a panic raised on this goroutine from killing the
// app; a missing background colour is cosmetic. Limit: the native call runs
// on the main thread inside InvokeSync, and a panic there is handled
// (and turned into an exit) by Wails before it could reach us — the readiness
// gate above is what keeps us off that path. This recover covers whatever
// does run on our goroutine (and a Wails update that moves the work here).
func setBackgroundSafely(win *application.WebviewWindow, colour application.RGBA) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("window background: SetBackgroundColour panicked, ignored (colour stays as before): %v", r)
		}
	}()
	win.SetBackgroundColour(colour)
}

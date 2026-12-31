package app

import (
	"os"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// The welcome window (knowledge base design/qiao-welcome-small): one small
// fixed window for everything before the main window, on Windows and macOS
// alike — the first install (its own process, firstinstall.go), signing in,
// and on every launch 正在准备, missing components, an update offer and the
// plugin recover list (frontend/index.html). The main (harness) window is only
// shown once dsh is up and the user is signed in; the welcome window then
// hides. Signing out and an expired sign-in bring it back.
const (
	welcomeWidth  = 380
	welcomeHeight = 480

	// welcomeQuietStart: a signed-in launch whose main window is ready this
	// soon never shows the welcome window at all (no flash of 正在准备).
	welcomeQuietStart = 500 * time.Millisecond

	// welcomeFirstShowTimeout shows the welcome window even if its page never
	// reports a finished navigation.
	welcomeFirstShowTimeout = time.Second
)

// The main window's size when none was saved (newHarnessWindow).
const (
	mainWindowWidth  = 1280
	mainWindowHeight = 800
)

// welcomeBackground is the page's own background (frontend/welcome.css
// --bg = qiao-ui --qu-bg of the cocoa palette in frontend/tokens.css:
// #fcfcfb light, #161514 dark), so an area the WebView has not painted yet
// is never another colour.
func welcomeBackground(dark bool) application.RGBA {
	if dark {
		return application.NewRGB(22, 21, 20)
	}
	return application.NewRGB(252, 252, 251)
}

// welcomeWindowOptions is the small fixed window: not resizable, no
// maximise; on Windows frameless with the caption (— ✕) drawn by the page,
// on macOS the native traffic lights over a hidden title bar.
func welcomeWindowOptions(dark bool, url string) application.WebviewWindowOptions {
	return application.WebviewWindowOptions{
		Title:                      appDisplayName(),
		Width:                      welcomeWidth,
		Height:                     welcomeHeight,
		MinWidth:                   welcomeWidth,
		MinHeight:                  welcomeHeight,
		MaxWidth:                   welcomeWidth,
		MaxHeight:                  welcomeHeight,
		DisableResize:              true,
		MaximiseButtonState:        application.ButtonDisabled,
		InitialPosition:            application.WindowCentered,
		URL:                        url,
		Hidden:                     true,
		AllowSimpleEventEmit:       true,
		DefaultContextMenuDisabled: true,
		Frameless:                  framelessWindow,
		Mac:                        macChrome(dark),
		Windows: application.WindowsWindow{
			Theme:       windowsTheme(),
			CustomTheme: windowsCustomTheme(),
		},
		// From creation (the native window and WebView2 take it without the
		// runtime call); later changes go through the readiness gate
		// (window_background.go).
		BackgroundColour: welcomeBackground(dark),
	}
}

// welcomeWindows are the windows whose background is welcomeBackground
// rather than the main window's themeBackground (applyChrome).
var welcomeWindows sync.Map

func markWelcomeWindow(win *application.WebviewWindow) { welcomeWindows.Store(win, true) }

func chromeBackground(win *application.WebviewWindow, dark bool) application.RGBA {
	if _, ok := welcomeWindows.Load(win); ok {
		return welcomeBackground(dark)
	}
	return themeBackground(dark)
}

// hasLocalHome: Qiao has started on this computer before, so this launch will
// probably go straight to the main window (welcomeQuietStart).
func hasLocalHome() bool {
	_, err := os.Stat(session.home())
	return err == nil
}

// welcomeGate decides when the welcome window goes on screen: once its page
// has loaded (no empty frame), once something wants it shown, and not if the
// main window got on screen first.
type welcomeGate struct {
	loaded  bool // first navigation finished (or the timeout passed)
	wanted  bool // showPrep, or the quiet start ran out
	visible bool // shown and not hidden since
	harness bool // the main window is on screen
}

// want asks for the window; true when it should be shown now.
func (g *welcomeGate) want() bool {
	g.wanted = true
	g.harness = false
	return g.loaded && !g.visible
}

// quietOver is the welcomeQuietStart timer: show unless the main window
// already took over (or something else showed it).
func (g *welcomeGate) quietOver() bool {
	if g.harness || g.wanted {
		return false
	}
	g.wanted = true
	return g.loaded && !g.visible
}

// pageLoaded: the page has drawn; true when it was waiting for that.
func (g *welcomeGate) pageLoaded() bool {
	if g.loaded {
		return false
	}
	g.loaded = true
	return g.wanted && !g.harness && !g.visible
}

// shown records that present put the window on screen.
func (g *welcomeGate) shown() { g.visible = true }

// presentable is present's last check, under the lock: a quietOver or
// pageLoaded that said "show" may have lost the race to the main window
// coming up (harnessShown) before present ran.
func (g *welcomeGate) presentable() bool { return !g.harness || g.wanted }

// reveal is the tray / Dock / second launch asking for the welcome window:
// it is wanted from now on, and brought forward only once its page has
// loaded (pageLoaded presents it then), never as an empty frame.
func (g *welcomeGate) reveal() bool {
	g.want()
	return g.loaded
}

// prepClosed: the hidden welcome window was destroyed (closePrep); the next
// one starts with a page that has not loaded.
func (g *welcomeGate) prepClosed() {
	g.loaded = false
	g.visible = false
}

// harnessShown: the main window is on screen; the welcome window hides and
// stays hidden until asked for again.
func (g *welcomeGate) harnessShown() {
	g.harness = true
	g.wanted = false
	g.visible = false
}

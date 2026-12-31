package app

import (
	"log"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// 界面大小 (Settings → General): the whole main window's page zoom, so text,
// controls, spacing and icons all grow together, for users who find the UI
// too small. It sits beside dsh's own 文字大小 (ui-theme fontSize, the chat
// text only) and does not touch it, nor dsh's ⌘+ / ⌘- which drive that one.
//
// The level lives in shell-prefs.json "ui-zoom" (the page's localStorage is
// wiped every launch). dsh-qiao-brand's row reads it through dsh-qiao-account
// (GET /qiao-account/v1/ui-zoom, the file's path in QIAO_SHELL_PREFS_FILE)
// and changes it with the message qiao:ui-zoom:<level>.
//
// The zoom is the WebView's own: WKWebView pageZoom on macOS 11+ (lays the
// page out again, like Safari's ⌘+), WebView2 ZoomFactor on Windows. Native
// views placed from page coordinates follow it: the macOS Browser tab
// multiplies by the host's pageZoom (browser_darwin.go hostRectX), the
// Windows one by the devicePixelRatio the page reports, which includes the
// zoom (browser_winlogic.go browserScale).
//
// macOS's traffic lights are AppKit's and do not zoom: dsh-qiao-brand marks
// the level on the page (data-qiao-ui-zoom) and moves the top-bar controls
// that line up with them back to where they sit at 100%. Windows draws its
// caption buttons in the page, so they zoom with it.
//
// The welcome window keeps 100%: it is small and of fixed size, and a larger
// page would not fit in it.
const (
	shellPrefUIZoom     = "ui-zoom"
	uiZoomMessagePrefix = "qiao:ui-zoom:"
	uiZoomDefault       = 100
)

// uiZoomLevels are the levels the row offers, in percent: 标准, 大, 特大.
var uiZoomLevels = [...]int{100, 110, 125}

// parseUIZoomLevel reads a level ("110"); anything not offered is false.
func parseUIZoomLevel(v string) (int, bool) {
	n, err := strconv.Atoi(strings.TrimSpace(v))
	if err != nil {
		return 0, false
	}
	for _, l := range uiZoomLevels {
		if l == n {
			return n, true
		}
	}
	return 0, false
}

// uiZoomLevelFrom is the stored level, or 100 for none or one not offered
// (an older or newer Qiao may have written something else).
func uiZoomLevelFrom(pref string) int {
	if l, ok := parseUIZoomLevel(pref); ok {
		return l
	}
	return uiZoomDefault
}

// uiZoomLevel is the level the user picked.
func uiZoomLevel() int {
	return uiZoomLevelFrom(cachedShellPref(shellPrefUIZoom))
}

// uiZoomFactor is the WebView zoom of a level.
func uiZoomFactor(level int) float64 {
	return float64(level) / 100
}

// parseUIZoomMessage reads qiao:ui-zoom:<level>. matched is true for any
// message with the prefix, so a bad level is dropped, not passed on.
func parseUIZoomMessage(message string) (level int, ok, matched bool) {
	rest, found := strings.CutPrefix(message, uiZoomMessagePrefix)
	if !found {
		return 0, false, false
	}
	level, ok = parseUIZoomLevel(rest)
	return level, ok, true
}

// zoomable is the part of a window the zoom needs (application.Window).
type zoomable interface {
	SetZoom(float64) application.Window
}

var (
	// uiZoomWanted is the level last picked in this run (0: none yet, the
	// stored one counts).
	uiZoomWanted atomic.Int32
	// uiZoomApplied is the level the main window was last given (0: 100%),
	// for the Windows Browser tabs (currentUIZoom).
	uiZoomApplied atomic.Int32
	// uiZoomMu orders applyUIZoom: each one zooms to the latest level, so
	// quick clicks cannot leave the window at an older one.
	uiZoomMu sync.Mutex
)

// wantedUIZoom is the level the main window should have; ok is false when the
// user never picked one (then the window is left alone).
func wantedUIZoom() (level int, ok bool) {
	if l := uiZoomWanted.Load(); l != 0 {
		return int(l), true
	}
	pref := cachedShellPref(shellPrefUIZoom)
	if pref == "" {
		return uiZoomDefault, false
	}
	return uiZoomLevelFrom(pref), true
}

// currentUIZoom is the zoom factor the host last applied to the main window,
// 1 before any.
func currentUIZoom() float64 {
	if l := uiZoomApplied.Load(); l != 0 {
		return uiZoomFactor(int(l))
	}
	return 1
}

// applyUIZoom zooms the window to the wanted level. Off the message handler's
// thread: SetZoom waits for the main thread.
func applyUIZoom(win zoomable) {
	uiZoomMu.Lock()
	defer uiZoomMu.Unlock()
	level, ok := wantedUIZoom()
	if !ok {
		return
	}
	// Before SetZoom: a tab shown with the new devicePixelRatio must find
	// the new zoom (one shown with the old ratio in between is shown again
	// once the page reflows).
	uiZoomApplied.Store(int32(level))
	win.SetZoom(uiZoomFactor(level))
}

// handleUIZoomMessage stores the level and zooms the window that asked (the
// main window: the row is only in the harness page).
func handleUIZoomMessage(win zoomable, message string) bool {
	level, ok, matched := parseUIZoomMessage(message)
	if !matched {
		return false
	}
	if !ok {
		return true
	}
	uiZoomWanted.Store(int32(level))
	storeShellPref(shellPrefUIZoom, strconv.Itoa(level))
	log.Printf("ui zoom: %d%%", level)
	if win != nil {
		go applyUIZoom(win)
	}
	return true
}

// uiZoomOptions starts the main window at the stored zoom where Wails
// honours Options.Zoom (Windows, when it makes the WebView2).
func uiZoomOptions(opts *application.WebviewWindowOptions) {
	level, ok := wantedUIZoom()
	if !ok || level == uiZoomDefault {
		return
	}
	opts.Zoom = uiZoomFactor(level)
	uiZoomApplied.Store(int32(level))
}

// keepUIZoom applies the wanted zoom to the main window after every finished
// navigation: macOS only zooms a WKWebView that exists (Wails ignores
// Options.Zoom there; the first navigation is the init page, before dsh's),
// and WebView2 remembers a zoom per site, so a new origin (dsh's port changes
// with each start) could come up at another one. Re-applying the same value
// changes nothing. A user who never picked a level is left alone.
func keepUIZoom(win *application.WebviewWindow) {
	apply := func(*application.WindowEvent) { applyUIZoom(win) }
	win.OnWindowEvent(events.Mac.WebViewDidFinishNavigation, apply)
	win.OnWindowEvent(events.Windows.WebViewNavigationCompleted, apply)
}

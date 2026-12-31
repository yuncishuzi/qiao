//go:build windows

package app

import (
	"log"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// Windows windows are frameless with WebView2's non-client region support on,
// and the pages draw the caption (window_caption.go).
const framelessWindow = true

// captionInitJS runs at document start on the harness page through
// harnessInitJS (a WebView2 init script). That page has no Wails runtime, so
// the script also does the frameless window's edge resizing.
var captionInitJS = windowCaptionScript(true)

// harnessInitWait bounds the wait for the init page (see loadHarness).
const harnessInitWait = 5 * time.Second

// loadHarness opens the harness once the window has loaded harnessInitHTML.
// Wails v3.1.0 registers Options.JS (harnessInitJS: the caption, the
// harness-ready report, links, clipboard…) only when it navigates to
// Options.HTML, and it does that late, after an asynchronous WebView2 setup
// step; a SetURL before that makes it navigate to the URL instead and never
// register the script (0.1.51: the harness loaded twice and, with no ready
// report, the prep page stayed for the whole harnessRevealTimeout). macOS waits
// for its first navigation the same way (immersive_darwin.go).
func loadHarness(win *application.WebviewWindow, dshURL string) {
	var once sync.Once
	load := func(why string) {
		once.Do(func() {
			if why != "" {
				log.Printf("harness: %s; opening it anyway", why)
			}
			win.SetURL(dshURL)
		})
	}
	win.OnWindowEvent(events.Windows.WebViewNavigationCompleted, func(*application.WindowEvent) { load("") })
	time.AfterFunc(harnessInitWait, func() { load("the init page did not finish loading in " + harnessInitWait.String()) })
}

// mirrorMaximised tells the page's caption whenever the window is maximised
// or stops being so (window_caption.go: captionMaximisedJS). The page also
// asks once it draws the caption, since a load drops what it was told.
// ExecJS waits for the Wails runtime: the prep page has it, and dsh-qiao-browser
// reports it on the harness page.
func mirrorMaximised(win *application.WebviewWindow) {
	var last atomic.Int32 // 0 unknown, 1 maximised, 2 not
	report := func(*application.WindowEvent) {
		on := win.IsMaximised()
		next := int32(2)
		if on {
			next = 1
		}
		if last.Swap(next) != next {
			win.ExecJS(captionMaximisedJS(on))
		}
	}
	for _, e := range []events.WindowEventType{
		events.Windows.WindowMaximise, events.Windows.WindowUnMaximise,
		events.Windows.WindowRestore, events.Windows.WindowDidResize,
	} {
		win.OnWindowEvent(e, report)
	}
}

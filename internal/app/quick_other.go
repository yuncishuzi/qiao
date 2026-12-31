//go:build !darwin

package app

import (
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// The quick box drives the desktop tool, which is macOS-only for now (the
// pointer too, pointer_other.go): no endpoint, no shortcut elsewhere.
const (
	quickSupported        = false
	quickKeyHeldSupported = false
)

func setQuickHoldKey(string) {}

func startQuickSolo(string, *quickPanel) bool { return false }

func stopQuickSolo() {}

func quickKeyDowns() int64 { return 0 }

func quickKeyedAway() bool { return false }

// quickSinceClick: unknown here (-1).
func quickSinceClick() time.Duration { return -1 }

func quickEscHeld() bool { return false }

func quickFnUsage() string { return "" }

func quickKeepWindow(*application.WebviewWindow) bool { return true }

func quickSetBounds(win *application.WebviewWindow, x, y, width, height int) {
	win.SetBounds(application.Rect{X: x, Y: y, Width: width, Height: height})
}

func quickWindowNumber(*application.WebviewWindow) int { return 0 }

func quickShow(win *application.WebviewWindow) { win.Show() }

func quickPeek(*application.WebviewWindow) {}

func quickUnpeek(*application.WebviewWindow) {}

func quickDropKey(*application.WebviewWindow) {}

func watchQuickRelease() {}

func quickReleases() int64 { return -1 }

func quickReleasesCome() bool { return false }

func quickKeyHeld() bool { return false }

func quickMouseDown() bool { return false }

func quickCursor() (float64, float64, bool) { return 0, 0, false }

func quickWorkArea(float64, float64) (pointerRect, bool) { return pointerRect{}, false }

func quickMicAsk() bool { return false }

func quickMicEarly() bool { return false }

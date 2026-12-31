//go:build windows

package app

import "github.com/wailsapp/wails/v3/pkg/application"

// Windows: no badge on the taskbar button yet.
func setDockBadge(string) {}

// startAttention flashes the taskbar button until the window comes to the
// front (FLASHW_TIMERNOFG); nothing while it is already in front.
func startAttention(win *application.WebviewWindow) {
	if win == nil || win.IsFocused() {
		return
	}
	win.Flash(true)
}

func stopAttention(win *application.WebviewWindow) {
	if win != nil {
		win.Flash(false)
	}
}

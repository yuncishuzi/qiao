//go:build !darwin && !windows

package app

import "github.com/wailsapp/wails/v3/pkg/application"

func loadHarness(win *application.WebviewWindow, dshURL string) {
	win.SetURL(dshURL)
}

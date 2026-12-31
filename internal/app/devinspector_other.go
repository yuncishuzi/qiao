//go:build !darwin

package app

import "github.com/wailsapp/wails/v3/pkg/application"

// openInspector opens WebView2's DevTools window (Wails, dev builds only).
func openInspector(w application.Window) { w.OpenDevTools() }

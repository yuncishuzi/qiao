//go:build !windows

package app

import "github.com/wailsapp/wails/v3/pkg/application"

// The Windows backdrop (backdrop.go); macOS has its own vibrancy
// (window.go: MacBackdropTranslucent).

func harnessBackdropJS() string { return "" }

func applyBackdropOptions(*application.WebviewWindowOptions) {}

func watchBackdrop(*application.WebviewWindow) {}

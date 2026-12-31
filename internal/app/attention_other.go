//go:build !darwin && !windows

package app

import "github.com/wailsapp/wails/v3/pkg/application"

// The Dock badge and bounce (attention.go) are macOS and Windows only.

func setDockBadge(string) {}

func startAttention(*application.WebviewWindow) {}

func stopAttention(*application.WebviewWindow) {}

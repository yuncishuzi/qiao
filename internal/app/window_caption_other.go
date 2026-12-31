//go:build !windows

package app

import "github.com/wailsapp/wails/v3/pkg/application"

// Only Windows windows are frameless with a page-drawn caption
// (window_caption.go); macOS keeps macChrome's hidden title bar.
const framelessWindow = false

const captionInitJS = ""

func mirrorMaximised(*application.WebviewWindow) {}

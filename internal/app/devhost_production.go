//go:build production

package app

import "github.com/wailsapp/wails/v3/pkg/application"

// Release builds carry no debug menu (devhost_dev.go): no endpoint, no CDP
// port, nothing to open.

func rememberDevWindow(*application.WebviewWindow) {}

func devHostEnv() []string { return nil }

func devBrowserArgs() []string { return nil }

func openDevMenu() {}

func devFrameHeld() bool { return false }

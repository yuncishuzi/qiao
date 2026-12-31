//go:build !darwin && !windows

package app

import "github.com/wailsapp/wails/v3/pkg/application"

// nativeBrowser has no native view outside macOS and Windows (Linux builds
// are for development); dsh-qiao-browser registers its Browser tab only where
// the shell has one.
func nativeBrowser(application.Window, browserRequest) {}

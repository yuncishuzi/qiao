//go:build !darwin

package app

// disableNativeContextMenus is darwin-only; WebView2 turns its menu off
// through the windows' DefaultContextMenuDisabled option.
func disableNativeContextMenus() {}

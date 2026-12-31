//go:build !windows

package app

import "errors"

func handleAppLifecycle() bool { return false }

// waitForOldClient is for the Windows update (desktop_windows.go).
func waitForOldClient() {}

// uninstallProgram is Windows only (install_windows.go); macOS has no
// --uninstall.
func uninstallProgram(bool) error { return errors.New("uninstall is only for Windows") }

// The uninstall window's native fallback is Windows only.
func confirmUninstallNative(string, string) bool { return false }
func showUninstallFailedNative(string, string)   {}

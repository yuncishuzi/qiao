//go:build !windows

package app

// finishUninstall is the Windows uninstall's cleanup process
// (uninstall_finish_windows.go).
func finishUninstall(string) {}

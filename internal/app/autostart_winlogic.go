package app

import "strings"

// The Windows login entry, as plain logic (tested on every OS; the registry
// half is autostart_windows.go).

const (
	autostartRunKey = `Software\Microsoft\Windows\CurrentVersion\Run`
	// autostartApprovedKey is where Task Manager's Startup tab (and Settings →
	// Apps → Startup) records an entry switched off: a binary value under the
	// same name.
	autostartApprovedKey = `Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run`
	autostartValueName   = productDisplayName
)

// autostartRunCommand is the Run value for exe: always quoted (an install
// folder may have spaces or Chinese in it), then backgroundArg.
func autostartRunCommand(exe string) string {
	return `"` + strings.Trim(exe, `"`) + `" ` + backgroundArg
}

// startupApprovedDisabled reads a StartupApproved value: the first byte is
// 02 (or 06) for enabled and 03 (or 07) for disabled, followed by the time
// of the change. An odd first byte is "disabled"; no value is "enabled".
func startupApprovedDisabled(data []byte) bool {
	return len(data) > 0 && data[0]&1 == 1
}

// runValueCurrent reports a Run value that starts want (autostartRunCommand
// of the installed exe). Paths compare case-insensitively, as Windows does.
func runValueCurrent(value, want string) bool {
	return strings.EqualFold(strings.TrimSpace(value), strings.TrimSpace(want))
}

// windowsAutostartFacts turns what the registry holds into autostartFacts.
func windowsAutostartFacts(runValue string, runExists bool, approved []byte, want string) autostartFacts {
	return autostartFacts{
		Registered: runExists,
		Disabled:   runExists && startupApprovedDisabled(approved),
		Current:    runExists && runValueCurrent(runValue, want),
	}
}

// uninstallRegistryValues are the single values (key, name) under HKCU an
// uninstall removes on top of the keys it deletes whole: the login entry and
// Task Manager's record of it.
func uninstallRegistryValues() [][2]string {
	return [][2]string{
		{autostartRunKey, autostartValueName},
		{autostartApprovedKey, autostartValueName},
	}
}

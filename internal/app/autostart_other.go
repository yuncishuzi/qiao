//go:build !windows && !darwin

package app

func autostartPlatform() autostartBackend { return nil }

// watchLaunchVerdict: only macOS tells a login launch apart afterwards.
func watchLaunchVerdict(func(loginItem, known bool)) bool { return false }

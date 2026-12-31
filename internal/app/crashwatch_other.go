//go:build !windows

package app

import (
	"errors"
	"os"
)

// The crash watch is Windows-only for now: on macOS a crash leaves a report
// in ~/Library/Logs/DiagnosticReports on its own.
const crashWatchSupported = false

func startCrashWatch(int, string, bool) error { return errors.ErrUnsupported }

func watchClient(int, string, bool) (crashEnd, error) { return crashEnd{}, errors.ErrUnsupported }

func redirectStderrToLog(*os.File) bool { return false }

func restoreStderr() {}

//go:build unix

package app

import (
	"os/exec"
	"syscall"
)

// askDSHReport asks a hung dsh for a diagnostic report: SIGUSR2, node's
// report signal (--report-on-signal, withCrashReports).
func askDSHReport(cmd *exec.Cmd) {
	if cmd == nil || cmd.Process == nil {
		return
	}
	_ = cmd.Process.Signal(syscall.SIGUSR2)
}

//go:build windows

package app

import "os/exec"

// askDSHReport: node has no report signal on Windows; a hung dsh is killed
// without one (the exit report and the watchdog's lines still say what
// happened).
func askDSHReport(*exec.Cmd) {}

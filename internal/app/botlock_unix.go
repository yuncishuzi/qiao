//go:build unix

package app

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type osBotLockProcess struct{}

func (osBotLockProcess) alive(pid int) bool {
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

func (osBotLockProcess) isDSH(pid int, at time.Time) bool {
	name, ok := psField(pid, "comm=")
	if !ok || !strings.HasPrefix(filepath.Base(name), "node") {
		return false
	}
	raw, ok := psField(pid, "lstart=")
	if !ok {
		return false
	}
	start, err := time.ParseInLocation("Mon Jan 2 15:04:05 2006", strings.Join(strings.Fields(raw), " "), time.Local)
	return err == nil && !start.After(at)
}

// end kills the dsh's process group: dsh is started as a group leader
// (applyProcAttr), and its shell commands and MCP servers go with it.
func (osBotLockProcess) end(pid int) {
	if pgid, err := syscall.Getpgid(pid); err == nil && pgid == pid {
		_ = syscall.Kill(-pid, syscall.SIGKILL)
		return
	}
	_ = syscall.Kill(pid, syscall.SIGKILL)
}

func psField(pid int, field string) (string, bool) {
	cmd := exec.Command("ps", "-p", strconv.Itoa(pid), "-o", field)
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, err := cmd.Output()
	if err != nil {
		return "", false
	}
	s := strings.TrimSpace(string(out))
	return s, s != ""
}

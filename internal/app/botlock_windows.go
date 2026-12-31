//go:build windows

package app

import (
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/windows"
)

type osBotLockProcess struct{}

// stillActive is what GetExitCodeProcess reports for a running process.
const stillActive = 259

func (osBotLockProcess) alive(pid int) bool {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		// Access denied: something runs under that pid, just not ours to open.
		return err == windows.ERROR_ACCESS_DENIED
	}
	defer windows.CloseHandle(h)
	var code uint32
	if err := windows.GetExitCodeProcess(h, &code); err != nil {
		return true
	}
	return code == stillActive
}

// isDSH: Windows hands a freed pid out again within seconds, so the start time
// tells the dsh that took the lock from whatever runs under its pid now.
func (osBotLockProcess) isDSH(pid int, at time.Time) bool {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &n); err != nil {
		return false
	}
	if !strings.EqualFold(filepath.Base(windows.UTF16ToString(buf[:n])), bundledNodeName()) {
		return false
	}
	start, err := processStartTime(h)
	return err == nil && !start.After(at)
}

// end kills the dsh and what it started, as Close does.
func (osBotLockProcess) end(pid int) {
	runHidden("taskkill", "/T", "/F", "/PID", strconv.Itoa(pid))
}

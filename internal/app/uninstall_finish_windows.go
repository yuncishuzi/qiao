//go:build windows

package app

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"

	"golang.org/x/sys/windows"
)

// The uninstall cannot delete the exe it runs from (nor anything still held
// open). It copies itself into %TEMP% and starts the copy with
// finishUninstallArg and a JSON plan; the copy waits for it to exit and
// finishes in Go. No cmd script: cmd's parsing of paths (quotes, %, &, FOR
// and IF bodies) is what broke the earlier delayed cleanup.

const (
	finishParentWait = 30 * time.Second
	finishAttempts   = 10
	finishRetryWait  = time.Second
)

func startFinishUninstall(plan uninstallPlan) error {
	src, err := currentExe()
	if err != nil {
		return err
	}
	tmp := os.TempDir()
	stamp := strconv.Itoa(os.Getpid()) + "-" + time.Now().Format("20060102150405")
	exe := filepath.Join(tmp, "qiao-uninstall-"+stamp+".exe")
	planPath := filepath.Join(tmp, "qiao-uninstall-"+stamp+".json")
	if err := copyFile(src, exe); err != nil {
		return fmt.Errorf("copy %s: %w", exe, err)
	}
	plan.ParentPID = os.Getpid()
	if err := writeUninstallPlan(planPath, plan); err != nil {
		_ = os.Remove(exe)
		return err
	}
	cmd := exec.Command(exe, finishUninstallArg, planPath)
	// Not the install folder: a process's current folder cannot be removed.
	cmd.Dir = tmp
	cmd.SysProcAttr = hiddenProcAttr(windows.CREATE_NEW_PROCESS_GROUP)
	if err := cmd.Start(); err != nil {
		_ = os.Remove(exe)
		_ = os.Remove(planPath)
		return err
	}
	return cmd.Process.Release()
}

// finishUninstall is the whole of the cleanup process.
func finishUninstall(planPath string) {
	defer scheduleSelfDelete()
	if planPath == "" {
		return
	}
	p, err := readUninstallPlan(planPath)
	_ = os.Remove(planPath)
	if err != nil {
		log.Printf("finish uninstall: %v", err)
		return
	}
	if p.ParentPID > 0 && p.ParentPID != os.Getpid() {
		if h, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(p.ParentPID)); err == nil {
			_, _ = windows.WaitForSingleObject(h, uint32(finishParentWait/time.Millisecond))
			_ = windows.CloseHandle(h)
		}
	}
	p = p.sanitized(protectedDirs())
	for i := 0; i < finishAttempts; i++ {
		if i > 0 {
			time.Sleep(finishRetryWait)
		}
		p.removeNow()
		if len(p.remaining()) == 0 {
			return
		}
	}
}

// scheduleSelfDelete asks Windows to delete this temp copy at the next
// restart. Without administrator rights that is refused, and %TEMP% (Storage
// Sense, Disk Cleanup) takes it instead.
func scheduleSelfDelete() {
	exe, err := os.Executable()
	if err != nil {
		return
	}
	p, err := windows.UTF16PtrFromString(exe)
	if err != nil {
		return
	}
	_ = windows.MoveFileEx(p, nil, windows.MOVEFILE_DELAY_UNTIL_REBOOT)
}

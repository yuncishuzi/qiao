//go:build windows

package app

import (
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/windows"
)

// installDesktopPackage swaps the downloaded client in while this one is
// still running (swapClientExe) and starts it. It reports true when the new
// client is on its way and this one must quit. An error means nothing was
// replaced and this client goes on running.
func installDesktopPackage(path string) (bool, error) {
	if strings.HasSuffix(strings.ToLower(path), ".dmg") {
		return false, fmt.Errorf("this Windows build cannot install a macOS image")
	}
	current, err := os.Executable()
	if err != nil {
		return false, err
	}
	current, err = filepath.Abs(current)
	if err != nil {
		return false, err
	}
	if !strings.HasSuffix(strings.ToLower(path), ".zip") {
		return false, fmt.Errorf("not a client package: %s", filepath.Base(path))
	}
	// Next to the running client, so the swap is a rename on one volume.
	src, err := unpackDesktopExeTo(path, filepath.Dir(current))
	if err != nil {
		return false, err
	}
	backup := current + ".old-" + time.Now().Format("20060102-150405")
	if err := swapClientExe(current, src, backup); err != nil {
		_ = os.Remove(src)
		return false, err
	}
	log.Printf("client update: new client in place, old one kept as %s", filepath.Base(backup))
	if err := startUpdatedClient(current); err != nil {
		// The new client is installed; only its start failed. Going through
		// cmd's start is the way self-install opens the installed client.
		log.Printf("client update: start the new client: %v; trying cmd start", err)
		if err := startDetached(current); err != nil {
			return false, fmt.Errorf("the update is installed, but Qiao could not restart itself (%w): quit and open Qiao again", err)
		}
	}
	return true, nil
}

// startUpdatedClient starts the client now at path, telling it which process
// it replaces (updateFromPIDEnv).
func startUpdatedClient(path string) error {
	cmd := exec.Command(path)
	cmd.Dir = filepath.Dir(path)
	// A login launch that restarts (update at launch, layout migration)
	// before the user opened Qiao stays in the background.
	cmd.Env = backgroundChildEnv(append(os.Environ(), updateFromPIDEnv+"="+strconv.Itoa(os.Getpid())))
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NEW_PROCESS_GROUP}
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

const (
	// oldClientQuitWait is how long the client being replaced gets to quit on
	// its own. Its Quit can hang (a WebView2 that does not let go), and then
	// it is ended here: the update must not depend on it.
	oldClientQuitWait = 10 * time.Second
	// oldClientKillWait bounds the wait after ending it.
	oldClientKillWait = 5 * time.Second
)

// waitForOldClient runs first thing in a client started by an update. The
// client it replaces is quitting; until it is gone, Wails' single-instance
// check would end this one as a duplicate and the user would be left with no
// Qiao at all.
func waitForOldClient() {
	raw := os.Getenv(updateFromPIDEnv)
	if raw == "" {
		return
	}
	// Not for dsh or anything else this client starts.
	_ = os.Unsetenv(updateFromPIDEnv)
	pid, err := strconv.Atoi(raw)
	if err != nil || pid <= 0 || pid == os.Getpid() {
		return
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_TERMINATE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		// Already gone.
		log.Printf("client update: started by the update; the old client %d has quit", pid)
		return
	}
	defer windows.CloseHandle(h)
	// Only Qiao sets the variable, so the pid is the client that started
	// this one, whatever its exe is called (a first-install chooser runs as
	// "qiao (1).exe" or qiao-test-….exe from Downloads; the old name check
	// skipped the wait and the chooser's single-instance lock then ended this
	// client, 2026-11-30). A pid reused since by another program was created
	// after this process: the start times tell them apart.
	parentStart, err1 := processStartTime(h)
	selfStart, err2 := processStartTime(windows.CurrentProcess())
	if err1 != nil || err2 != nil {
		log.Printf("client update: start times of %d: %v %v; waiting anyway", pid, err1, err2)
	} else if !startedBefore(parentStart, selfStart) {
		log.Printf("client update: started by the update; pid %d is another program now", pid)
		return
	}
	ev, _ := windows.WaitForSingleObject(h, uint32(oldClientQuitWait/time.Millisecond))
	if ev != uint32(windows.WAIT_TIMEOUT) {
		log.Printf("client update: started by the update; the old client %d has quit", pid)
		return
	}
	log.Printf("client update: the old client %d did not quit in %s; ending it", pid, oldClientQuitWait)
	markRunQuitting(pid)
	if err := windows.TerminateProcess(h, 1); err != nil {
		log.Printf("client update: end the old client: %v", err)
	}
	_, _ = windows.WaitForSingleObject(h, uint32(oldClientKillWait/time.Millisecond))
	// Its WebView2 processes notice a moment later; opening the same user
	// data folder while they shut down fails.
	time.Sleep(time.Second)
}

// isClientProcess reports whether h is a Qiao client. The one being replaced
// was renamed to qiao.exe.old-<time> while running, and Windows reports that
// name.
func isClientProcess(h windows.Handle) bool {
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &n); err != nil {
		// Cannot tell: waiting on a stranger is harmless, ending it is not.
		return false
	}
	base := strings.ToLower(filepath.Base(windows.UTF16ToString(buf[:n])))
	return strings.HasPrefix(base, strings.ToLower(installExeName))
}

// processStartTime is when the process was created.
func processStartTime(h windows.Handle) (time.Time, error) {
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(h, &created, &exited, &kernel, &user); err != nil {
		return time.Time{}, err
	}
	return time.Unix(0, created.Nanoseconds()), nil
}

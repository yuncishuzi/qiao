//go:build windows

package app

import (
	"fmt"
	"log"
	"os"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// A new qiao.exe double-clicked while the installed client runs could not
// copy itself over the running exe (Windows keeps it locked), started the
// installed one instead, and the single-instance check just brought the old
// window forward: the user saw the old Qiao and no update (2026-11-18). Now it
// asks to quit the running client, ends it, installs, and starts the new one.

const (
	mbOK            = 0x0
	mbYesNo         = 0x4
	mbIconQuestion  = 0x20
	mbIconWarning   = 0x30
	mbSetForeground = 0x10000
	mbTopmost       = 0x40000
	idYes           = 6
)

var procMessageBoxW = windows.NewLazySystemDLL("user32.dll").NewProc("MessageBoxW")

func messageBox(title, body string, flags uintptr) int {
	t, err := windows.UTF16PtrFromString(title)
	if err != nil {
		return 0
	}
	b, err := windows.UTF16PtrFromString(body)
	if err != nil {
		return 0
	}
	r, _, _ := procMessageBoxW.Call(0, uintptr(unsafe.Pointer(b)), uintptr(unsafe.Pointer(t)), flags|mbSetForeground|mbTopmost)
	return int(r)
}

// runningInstalledClients lists the installed clients that are running:
// qiao.exe in the install folder (or the old %APPDATA%\Qiao), or the qiao.exe.old-<time> an in-place
// update renamed it to while it ran. Handles are open for SYNCHRONIZE and
// PROCESS_TERMINATE; the caller closes them.
func runningInstalledClients() []windows.Handle {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		log.Printf("self-install: list processes: %v", err)
		return nil
	}
	defer windows.CloseHandle(snap)
	// The install folder, and the old single folder a migration moved out of
	// (its qiao.exe can still be running there).
	dirs := []string{installDir(), dshGoDir()}
	self := uint32(os.Getpid())
	var out []windows.Handle
	var e windows.ProcessEntry32
	e.Size = uint32(unsafe.Sizeof(e))
	for err = windows.Process32First(snap, &e); err == nil; err = windows.Process32Next(snap, &e) {
		if e.ProcessID == self {
			continue
		}
		name := strings.ToLower(windows.UTF16ToString(e.ExeFile[:]))
		if !strings.HasPrefix(name, strings.ToLower(installExeName)) {
			continue
		}
		h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_TERMINATE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, e.ProcessID)
		if err != nil {
			continue
		}
		if path, ok := processImagePath(h); ok && (pathUnderDir(path, dirs[0]) || pathUnderDir(path, dirs[1])) && isClientProcess(h) {
			out = append(out, h)
			continue
		}
		_ = windows.CloseHandle(h)
	}
	return out
}

func processImagePath(h windows.Handle) (string, bool) {
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &n); err != nil {
		return "", false
	}
	return windows.UTF16ToString(buf[:n]), true
}

// endClients ends the given clients and waits for them to go. dsh and the
// rest of a client's children are in its kill-on-close job (reaper_windows.go)
// and go with it, as on an update (waitForOldClient).
func endClients(hs []windows.Handle) {
	for _, h := range hs {
		// Its crash watch must not report this end as a crash.
		if pid, err := windows.GetProcessId(h); err == nil {
			markRunQuitting(int(pid))
		}
		if err := windows.TerminateProcess(h, 1); err != nil {
			log.Printf("self-install: end the running client: %v", err)
		}
	}
	for _, h := range hs {
		_, _ = windows.WaitForSingleObject(h, uint32(oldClientKillWait/time.Millisecond))
	}
	// Its WebView2 processes notice a moment later; the new client opening
	// the same user data folder while they shut down fails.
	time.Sleep(time.Second)
}

func closeHandles(hs []windows.Handle) {
	for _, h := range hs {
		_ = windows.CloseHandle(h)
	}
}

// replaceRunningClient handles a running installed client before the copy.
// It reports whether to go on with the install; when it returns false the
// installed client (still running) is brought forward.
func replaceRunningClient(installed string) bool {
	running := runningInstalledClients()
	if len(running) == 0 {
		return true
	}
	defer closeHandles(running)
	if installed != "" && installed == shellVersion() {
		log.Printf("self-install: %s is already installed and running; showing it", installed)
		return false
	}
	ui := currentUI()
	if messageBox(ui.ReplaceRunningTitle, replaceRunningPrompt(ui, installed, shellVersion()), mbYesNo|mbIconQuestion) != idYes {
		log.Printf("self-install: the user kept the running client %s", installed)
		return false
	}
	log.Printf("self-install: ending the running client %s to install %s", installed, shellVersion())
	endClients(running)
	return true
}

// copyOverInstalled copies the new client over the installed one, retrying
// while the exe of the client just ended is still held.
func copyOverInstalled(src, dest string) error {
	var err error
	for i := 0; i < 10; i++ {
		if err = copyFile(src, dest); err == nil {
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
	return err
}

func showReplaceFailed(err error) {
	ui := currentUI()
	messageBox(ui.ReplaceRunningTitle, fmt.Sprintf(ui.ReplaceRunningFailed, err), mbOK|mbIconWarning)
}

// confirmUninstallNative asks Yes/No when the uninstall window cannot start
// (uninstall_window.go).
func confirmUninstallNative(title, body string) bool {
	return messageBox(title, body, mbYesNo|mbIconQuestion) == idYes
}

func showUninstallFailedNative(title, body string) {
	messageBox(title, body, mbOK|mbIconWarning)
}

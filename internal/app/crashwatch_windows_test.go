//go:build windows

package app

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Run on a Windows machine: QIAO_CRASH_WATCH_IT=1 go test -run TestCrashWatchOnWindows.
// The child is this test binary started again with crashChildEnv set: it
// waits for the watch to attach, then ends the way it was asked to.
const crashChildEnv = "QIAO_CRASH_CHILD"

func init() {
	mode := os.Getenv(crashChildEnv)
	if mode == "" {
		return
	}
	time.Sleep(1500 * time.Millisecond)
	switch mode {
	case "exit0":
		os.Exit(0)
	case "exit3":
		os.Exit(3)
	case "panic":
		panic("crash watch test")
	case "native-thread":
		// A thread Go knows nothing about jumps to address 8.
		k := windows.NewLazySystemDLL("kernel32.dll").NewProc("CreateThread")
		_, _, _ = k.Call(0, 0, 8, 0, 0, 0)
		time.Sleep(5 * time.Second)
	case "fastfail":
		k := windows.NewLazySystemDLL("kernel32.dll").NewProc("RaiseFailFastException")
		_, _, _ = k.Call(0, 0, 0)
	case "hang":
		time.Sleep(time.Minute)
	case "badclose":
		// Under a debugger this raises STATUS_INVALID_HANDLE; the watch must
		// let the call just fail, as it does undebugged.
		_ = windows.CloseHandle(windows.Handle(0x12345678))
		os.Exit(0)
	case "badfree":
		// Under a debugger ntdll's heap check prints and breaks on a bad
		// free; undebugged HeapFree just fails. The watch must continue the
		// break (fbk_ThaH0: passed back, it crashed the client).
		k := windows.NewLazySystemDLL("kernel32.dll")
		heap, _, _ := k.NewProc("GetProcessHeap").Call()
		bogus := make([]byte, 64)
		_, _, _ = k.NewProc("HeapFree").Call(heap, 0, uintptr(unsafe.Pointer(&bogus[16])))
		os.Exit(0)
	case "debugbreak":
		_, _, _ = windows.NewLazySystemDLL("kernel32.dll").NewProc("DebugBreak").Call()
		os.Exit(0)
	}
	os.Exit(0)
}

func TestCrashWatchOnWindows(t *testing.T) {
	if os.Getenv("QIAO_CRASH_WATCH_IT") == "" {
		t.Skip("set QIAO_CRASH_WATCH_IT=1 on a Windows machine")
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, mode := range []string{"exit0", "exit3", "panic", "native-thread", "fastfail", "hang", "badclose", "badfree", "debugbreak"} {
		t.Run(mode, func(t *testing.T) {
			dir := t.TempDir()
			cmd := exec.Command(exe, "-test.run=^$")
			cmd.Env = append(os.Environ(), crashChildEnv+"="+mode)
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			pid := cmd.Process.Pid
			if mode == "hang" {
				go func() {
					time.Sleep(3 * time.Second)
					h, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, uint32(pid))
					if err == nil {
						_ = windows.TerminateProcess(h, 1)
						_ = windows.CloseHandle(h)
					}
				}()
			}
			start := time.Now()
			end, err := watchClient(pid, dir, false)
			_ = cmd.Wait()
			if err != nil {
				t.Fatal(err)
			}
			var dumpSize int64
			if end.Dump != "" {
				if info, err := os.Stat(filepath.Join(dir, end.Dump)); err == nil {
					dumpSize = info.Size()
				}
			}
			t.Logf("%s: exit %s exception=%q dump=%q (%d bytes) in %s", mode, exitCodeText(int(uint32(end.ExitCode))), end.Exception, end.Dump, dumpSize, time.Since(start).Round(time.Millisecond))
			switch mode {
			case "exit0", "badclose", "badfree", "debugbreak":
				if end.ExitCode != 0 || end.Exception != "" {
					t.Errorf("clean exit read as %+v", end)
				}
			case "exit3":
				if end.ExitCode != 3 {
					t.Errorf("exit code %d", end.ExitCode)
				}
			case "panic":
				if end.ExitCode != 2 {
					t.Errorf("Go panic exit code %d", end.ExitCode)
				}
			case "hang":
				if end.ExitCode != 1 || end.Exception != "" {
					t.Errorf("terminated read as %+v", end)
				}
			case "native-thread", "fastfail":
				if end.ExitCode == 0 {
					t.Errorf("crash read as exit 0")
				}
				if end.Exception != "" && (end.Dump == "" || dumpSize == 0) {
					t.Errorf("unhandled exception without a dump")
				}
				if end.Dump != "" && !strings.HasPrefix(end.Dump, "pending-") {
					t.Errorf("dump name %q", end.Dump)
				}
			}
		})
	}
}

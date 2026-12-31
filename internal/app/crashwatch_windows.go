//go:build windows

package app

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

const crashWatchSupported = true

var (
	modKernel32Crash = windows.NewLazySystemDLL("kernel32.dll")
	modUser32Crash   = windows.NewLazySystemDLL("user32.dll")
	modDbghelp       = windows.NewLazySystemDLL("dbghelp.dll")

	procDebugActiveProcess        = modKernel32Crash.NewProc("DebugActiveProcess")
	procDebugActiveProcessStop    = modKernel32Crash.NewProc("DebugActiveProcessStop")
	procDebugSetProcessKillOnExit = modKernel32Crash.NewProc("DebugSetProcessKillOnExit")
	procWaitForDebugEvent         = modKernel32Crash.NewProc("WaitForDebugEvent")
	procContinueDebugEvent        = modKernel32Crash.NewProc("ContinueDebugEvent")
	procGetThreadContext          = modKernel32Crash.NewProc("GetThreadContext")
	procGetSystemMetrics          = modUser32Crash.NewProc("GetSystemMetrics")
	procMiniDumpWriteDump         = modDbghelp.NewProc("MiniDumpWriteDump")
)

const (
	smShuttingDown = 0x2000

	exceptionDebugEvent     = 1
	createThreadDebugEvent  = 2
	createProcessDebugEvent = 3
	exitThreadDebugEvent    = 4
	exitProcessDebugEvent   = 5
	loadDLLDebugEvent       = 6

	dbgContinue            = 0x00010002
	dbgExceptionNotHandled = 0x80010001

	statusBreakpoint     = 0x80000003
	statusWx86Breakpoint = 0x4000001F
	// Raised by CloseHandle on a bad handle only while a debugger is
	// attached; undebugged the call just fails. Passed back they would end
	// the client (Go's last handler throws on them): continued, the call
	// fails as it would without the watch.
	statusInvalidHandle     = 0xC0000008
	statusHandleNotClosable = 0xC0000235

	// MiniDumpNormal | MiniDumpWithUnloadedModules | MiniDumpWithThreadInfo:
	// stacks, modules, thread times. No heap (MiniDumpWithDataSegs,
	// …WithFullMemory, …WithIndirectlyReferencedMemory): most of what Qiao
	// holds in memory stays out of the file, though thread stacks can still
	// carry a value in transit. Sent only when the user says so.
	crashDumpType = 0x00000000 | 0x00000020 | 0x00001000
)

// debugEvent is DEBUG_EVENT on 64-bit Windows: three DWORDs, padding, then
// the union (at most EXCEPTION_DEBUG_INFO: EXCEPTION_RECORD + dwFirstChance).
type debugEvent struct {
	Code      uint32
	ProcessID uint32
	ThreadID  uint32
	_         uint32
	U         [160]byte
}

// exceptionRecord64 is EXCEPTION_RECORD on 64-bit Windows.
type exceptionRecord64 struct {
	Code        uint32
	Flags       uint32
	Record      uintptr
	Address     uintptr
	NumParams   uint32
	_           uint32
	Information [15]uintptr
}

type exceptionPointers struct {
	Record  *exceptionRecord64
	Context unsafe.Pointer
}

// minidumpExceptionInformation is MINIDUMP_EXCEPTION_INFORMATION (packed to
// 4 on x64: the pointer follows the DWORD directly).
type minidumpExceptionInformation struct {
	ThreadID       uint32
	PointersLo     uint32
	PointersHi     uint32
	ClientPointers uint32
}

// startCrashWatch starts `qiao --crash-watch <pid> <dir>` on its own: out of
// any job this client is in (a job that ends with it would end the watch
// too), no console, no window.
func startCrashWatch(pid int, dir string, exitOnly bool) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	args := []string{crashWatchArg, strconv.Itoa(pid), dir}
	if exitOnly {
		args = append(args, "exit")
	}
	start := func(flags uint32) error {
		cmd := exec.Command(exe, args...)
		// Not the install folder: a working directory there would keep an
		// uninstall from deleting it.
		cmd.Dir = os.TempDir()
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: flags}
		if err := cmd.Start(); err != nil {
			return err
		}
		return cmd.Process.Release()
	}
	base := uint32(windows.CREATE_NO_WINDOW | windows.CREATE_NEW_PROCESS_GROUP)
	if err := start(base | windows.CREATE_BREAKAWAY_FROM_JOB); err == nil {
		return nil
	}
	// A job that does not allow breaking away: the watch then still sees
	// every end but one that takes the whole job down.
	return start(base)
}

// watchClient waits for client pid to end. It attaches as a debugger for a
// minidump of an unhandled exception; when it cannot (another debugger, no
// access, QIAO_CRASH_WATCH=exit) it only waits for the exit code.
func watchClient(pid int, dir string, exitOnly bool) (crashEnd, error) {
	if !exitOnly {
		end, attached, err := debugClient(pid, dir)
		if attached {
			return end, err
		}
	}
	return waitClientExit(pid)
}

func waitClientExit(pid int) (crashEnd, error) {
	h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return crashEnd{}, fmt.Errorf("open: %w", err)
	}
	defer windows.CloseHandle(h)
	if _, err := windows.WaitForSingleObject(h, windows.INFINITE); err != nil {
		return crashEnd{}, fmt.Errorf("wait: %w", err)
	}
	var code uint32
	if err := windows.GetExitCodeProcess(h, &code); err != nil {
		return crashEnd{}, fmt.Errorf("exit code: %w", err)
	}
	return crashEnd{ExitCode: int64(code), ShuttingDown: shuttingDown()}, nil
}

func shuttingDown() bool {
	r, _, _ := procGetSystemMetrics.Call(smShuttingDown)
	return r != 0
}

// debugClient runs the debug loop until the client exits. attached is false
// when the attach itself failed (nothing changed in the client).
func debugClient(pid int, dir string) (end crashEnd, attached bool, err error) {
	if procDebugActiveProcess.Find() != nil || procWaitForDebugEvent.Find() != nil {
		return crashEnd{}, false, nil
	}
	// Debug events go to the thread that attached.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if r, _, _ := procDebugActiveProcess.Call(uintptr(pid)); r == 0 {
		return crashEnd{}, false, nil
	}
	// The client must outlive this process: if the watch is ended, the
	// client goes on, undebugged.
	_, _, _ = procDebugSetProcessKillOnExit.Call(0)

	var (
		process windows.Handle
		threads = map[uint32]windows.Handle{}
		seenBP  bool
	)
	for {
		var ev debugEvent
		if r, _, _ := procWaitForDebugEvent.Call(uintptr(unsafe.Pointer(&ev)), windows.INFINITE); r == 0 {
			// Lost the client: detach and fall back to waiting.
			_, _, _ = procDebugActiveProcessStop.Call(uintptr(pid))
			end, err := waitClientExit(pid)
			return end, true, err
		}
		status := uint32(dbgContinue)
		switch ev.Code {
		case createProcessDebugEvent:
			// CREATE_PROCESS_DEBUG_INFO: hFile, hProcess, hThread, …
			closeDebugFile(*(*windows.Handle)(unsafe.Pointer(&ev.U[0])))
			process = *(*windows.Handle)(unsafe.Pointer(&ev.U[8]))
			threads[ev.ThreadID] = *(*windows.Handle)(unsafe.Pointer(&ev.U[16]))
		case createThreadDebugEvent:
			threads[ev.ThreadID] = *(*windows.Handle)(unsafe.Pointer(&ev.U[0]))
		case exitThreadDebugEvent:
			delete(threads, ev.ThreadID)
		case loadDLLDebugEvent:
			closeDebugFile(*(*windows.Handle)(unsafe.Pointer(&ev.U[0])))
		case exceptionDebugEvent:
			rec := (*exceptionRecord64)(unsafe.Pointer(&ev.U[0]))
			firstChance := *(*uint32)(unsafe.Pointer(&ev.U[152])) != 0
			switch {
			case !seenBP && (rec.Code == statusBreakpoint || rec.Code == statusWx86Breakpoint):
				// The breakpoint Windows raises on attach.
				seenBP = true
			case firstChance && (rec.Code == statusInvalidHandle || rec.Code == statusHandleNotClosable):
				// status stays DBG_CONTINUE: see statusInvalidHandle.
			case firstChance && (rec.Code == statusBreakpoint || rec.Code == statusWx86Breakpoint):
				// status stays DBG_CONTINUE, as a debugger's "g" does. Windows
				// breaks only because a debugger is attached (ntdll's heap
				// checks on a bad free, DbgBreakPoint after a debug print);
				// undebugged the code goes on. Passed back, the break reached
				// the client's handlers: 2026-12-11 (fbk_ThaH0) Doubao IME's
				// vectored handler freed through TSF on every exception, each
				// free broke again, ~500 levels deep until the main thread's
				// stack ran out and the client died.
			case firstChance:
				// The client's own handlers (Go's included) go first.
				status = dbgExceptionNotHandled
			default:
				// Nobody handled it: the client is about to be ended.
				end.Exception = exceptionText(rec.Code, rec.Address)
				end.Dump = writeMinidump(dir, process, uint32(pid), ev.ThreadID, threads[ev.ThreadID], rec)
				status = dbgExceptionNotHandled
			}
		case exitProcessDebugEvent:
			end.ExitCode = int64(*(*uint32)(unsafe.Pointer(&ev.U[0])))
			end.ShuttingDown = shuttingDown()
			_, _, _ = procContinueDebugEvent.Call(uintptr(ev.ProcessID), uintptr(ev.ThreadID), dbgContinue)
			_, _, _ = procDebugActiveProcessStop.Call(uintptr(pid))
			return end, true, nil
		}
		_, _, _ = procContinueDebugEvent.Call(uintptr(ev.ProcessID), uintptr(ev.ThreadID), uintptr(status))
	}
}

func closeDebugFile(h windows.Handle) {
	if h != 0 && h != windows.InvalidHandle {
		_ = windows.CloseHandle(h)
	}
}

// dumpPointers holds the EXCEPTION_POINTERS of the dump being written, on
// the heap (a package variable escapes).
var dumpPointers *exceptionPointers

// writeMinidump writes the dump of the stopped client into dir and returns
// its file name, "" when it could not.
func writeMinidump(dir string, process windows.Handle, pid, tid uint32, thread windows.Handle, rec *exceptionRecord64) string {
	if process == 0 || procMiniDumpWriteDump.Find() != nil {
		return ""
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return ""
	}
	name := fmt.Sprintf("pending-%d-%d.dmp", pid, time.Now().UnixNano())
	path := filepath.Join(dir, name)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return ""
	}
	var info *minidumpExceptionInformation
	ctx := threadContext(thread)
	if ctx != nil {
		// dbghelp gets the pointers' address as two DWORDs, which the GC does
		// not see: keep them where a stack move cannot shift them.
		dumpPointers = &exceptionPointers{Record: rec, Context: ctx}
		defer func() { dumpPointers = nil }()
		p := uintptr(unsafe.Pointer(dumpPointers))
		info = &minidumpExceptionInformation{ThreadID: tid, PointersLo: uint32(p), PointersHi: uint32(uint64(p) >> 32)}
	}
	r, _, _ := procMiniDumpWriteDump.Call(
		uintptr(process), uintptr(pid), f.Fd(), crashDumpType,
		uintptr(unsafe.Pointer(info)), 0, 0,
	)
	runtime.KeepAlive(rec)
	_ = f.Close()
	if r == 0 {
		_ = os.Remove(path)
		return ""
	}
	return name
}

// redirectStderrToLog makes f the process's standard error when it has none
// (a release build is a GUI exe): the Go runtime writes the first lines of
// a crash ("fatal error: …", "Exception 0xc0000005 …") to standard error
// before SetCrashOutput's copy starts, and they were lost (12-08 dump began
// at "goroutine 1"). It reports whether it did; the caller then leaves
// SetCrashOutput off, or every crash line would be written twice.
func redirectStderrToLog(f *os.File) bool {
	if h, err := windows.GetStdHandle(windows.STD_ERROR_HANDLE); err == nil && h != 0 && h != windows.InvalidHandle {
		return false
	}
	return windows.SetStdHandle(windows.STD_ERROR_HANDLE, windows.Handle(f.Fd())) == nil
}

// restoreStderr undoes redirectStderrToLog before the log file is closed.
func restoreStderr() { _ = windows.SetStdHandle(windows.STD_ERROR_HANDLE, 0) }

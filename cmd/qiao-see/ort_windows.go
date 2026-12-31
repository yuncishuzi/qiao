//go:build windows

package main

import (
	"fmt"
	"syscall"
	"unsafe"
)

// apiBase 打开运行库（onnxruntime.dll），回 OrtGetApiBase() 的结果（const OrtApiBase*）。
func apiBase(path string) (uintptr, error) {
	dll, err := syscall.LoadDLL(path)
	if err != nil {
		return 0, fmt.Errorf("打不开运行库：%w", err)
	}
	proc, err := dll.FindProc("OrtGetApiBase")
	if err != nil {
		return 0, fmt.Errorf("运行库不对：%w", err)
	}
	return callC(proc.Addr()), nil
}

// callC 调一个 C 函数（参数都是整数或指针），回第一个返回值。
//
//go:uintptrescapes
func callC(fn uintptr, args ...uintptr) uintptr {
	r, _, _ := syscall.SyscallN(fn, args...)
	return r
}

// noThrottle：不让系统把这个进程当后台进程节流（Windows 11 的效率模式会降频、挤到小核上；
// 识字是用户等着的那一步，不该被当成后台活）。失败就算了。
func noThrottle() {
	k32 := syscall.NewLazyDLL("kernel32.dll")
	set := k32.NewProc("SetProcessInformation")
	cur := k32.NewProc("GetCurrentProcess")
	if set.Find() != nil || cur.Find() != nil {
		return
	}
	h, _, _ := cur.Call()
	// PROCESS_POWER_THROTTLING_STATE { Version = 1, ControlMask = EXECUTION_SPEED, StateMask = 0（不节流） }
	state := [3]uint32{1, 1, 0}
	const processPowerThrottling = 4
	set.Call(h, processPowerThrottling, uintptr(unsafe.Pointer(&state[0])), unsafe.Sizeof(state))
}

//go:build !windows

package main

import (
	"fmt"

	"github.com/ebitengine/purego"
)

// apiBase 打开运行库，回 OrtGetApiBase() 的结果（const OrtApiBase*）。
func apiBase(path string) (uintptr, error) {
	lib, err := purego.Dlopen(path, purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		return 0, fmt.Errorf("打不开运行库：%w", err)
	}
	sym, err := purego.Dlsym(lib, "OrtGetApiBase")
	if err != nil {
		return 0, fmt.Errorf("运行库不对：%w", err)
	}
	return callC(sym), nil
}

// callC 调一个 C 函数（参数都是整数或指针），回第一个返回值。
//
//go:uintptrescapes
func callC(fn uintptr, args ...uintptr) uintptr {
	r, _, _ := purego.SyscallN(fn, args...)
	return r
}

// noThrottle：只有 Windows 要做（见 ort_windows.go）。
func noThrottle() {}

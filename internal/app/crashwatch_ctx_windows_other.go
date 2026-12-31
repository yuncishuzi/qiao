//go:build windows && !amd64

package app

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

// threadContext: the dump goes without an exception context off x64.
func threadContext(windows.Handle) unsafe.Pointer { return nil }

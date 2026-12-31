//go:build windows && amd64

package app

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

// contextAMD64Size and contextFlagsOffset: CONTEXT on x64 (16-byte aligned).
const (
	contextAMD64Size   = 0x4D0
	contextFlagsOffset = 0x30
	contextAll         = 0x0010001F // CONTEXT_AMD64 | CONTROL | INTEGER | SEGMENTS | FLOATING_POINT | DEBUG_REGISTERS
)

// threadContext reads the registers of a stopped thread for the dump's
// exception stream; nil when it cannot.
func threadContext(thread windows.Handle) unsafe.Pointer {
	if thread == 0 || procGetThreadContext.Find() != nil {
		return nil
	}
	buf := make([]byte, contextAMD64Size+16)
	off := (16 - uintptr(unsafe.Pointer(&buf[0]))%16) % 16
	ctx := unsafe.Pointer(&buf[off])
	*(*uint32)(unsafe.Add(ctx, contextFlagsOffset)) = contextAll
	if r, _, _ := procGetThreadContext.Call(uintptr(thread), uintptr(ctx)); r == 0 {
		return nil
	}
	return ctx
}

//go:build windows
// +build windows

package webview2

import (
	"unsafe"

	"qiao/internal/webview2/w32"
)

// appendRectArg appends the word(s) that pass a by-value RECT (16 bytes) to a
// COM method on this architecture.
//
// amd64: an argument larger than 8 bytes is passed by reference, so one word
// holding its address.
func appendRectArg(args []uintptr, r *w32.Rect) []uintptr {
	return append(args, uintptr(unsafe.Pointer(r)))
}

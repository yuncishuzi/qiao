//go:build windows
// +build windows

package webview2

import "qiao/internal/webview2/w32"

// appendRectArg appends the word(s) that pass a by-value RECT (16 bytes) to a
// COM method on this architecture.
//
// 386 (stdcall): the struct itself is copied onto the stack, four 32-bit words.
func appendRectArg(args []uintptr, r *w32.Rect) []uintptr {
	return append(args, uintptr(r.Left), uintptr(r.Top), uintptr(r.Right), uintptr(r.Bottom))
}

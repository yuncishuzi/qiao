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
// arm64: a composite of at most 16 bytes goes by value in two consecutive
// integer registers, so the RECT's two 8-byte halves (Left|Top, Right|Bottom).
// Passing its address instead (as amd64 does) hands put_Bounds a pointer read
// as coordinates: the view gets nonsense bounds and draws nothing. Wails's
// chromium_arm64.go SetSize does the same for the main window.
func appendRectArg(args []uintptr, r *w32.Rect) []uintptr {
	words := (*[2]uintptr)(unsafe.Pointer(r))
	return append(args, words[0], words[1])
}

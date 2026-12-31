//go:build !darwin

package app

// The pointer needs a window's place on screen from dsh-cua's window id;
// Windows (an HWND) comes next. Until then the shell offers no endpoint and
// dsh-qiao-desktop sends nothing.
const pointerSupported = false

func pointerWindowRect(string) (pointerRect, bool) { return pointerRect{}, false }

func pointerScreenAt(float64, float64) (pointerRect, bool) { return pointerRect{}, false }

//go:build darwin

package app

// The exported half of quick_darwin.go: cgo does not allow //export in a
// file whose preamble defines C functions.

import "C"

//export qiaoQuickSoloEvent
func qiaoQuickSoloEvent(code C.int, flags C.ulonglong) {
	quickSoloFeed(int(code), uint64(flags))
}

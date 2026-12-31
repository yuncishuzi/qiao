//go:build darwin

package app

// The exported half of autostart_darwin.go: cgo does not allow //export in a
// file whose preamble defines C functions.

import "C"

//export qiaoLaunchVerdict
func qiaoLaunchVerdict(loginItem, known C.int) {
	deliverLaunchVerdict(loginItem != 0, known != 0)
}

//go:build darwin

package app

// The exported half of browser_darwin.go: cgo does not allow //export in a
// file whose preamble defines C functions.

import "C"

//export qiaoBrowserGoReply
func qiaoBrowserGoReply(req C.longlong, payload *C.char) {
	browserAgents.Reply(int64(req), C.GoString(payload))
}

package app

import (
	"encoding/binary"
	"testing"
	"unicode/utf16"
)

func TestMountPointReparseData(t *testing.T) {
	target := `C:\Users\张三\AppData\Local\Qiao\workspaces`
	b := mountPointReparseData(target)
	if tag := binary.LittleEndian.Uint32(b); tag != ioReparseTagMountPoint {
		t.Fatalf("tag %x", tag)
	}
	if n := int(binary.LittleEndian.Uint16(b[4:])); n != len(b)-8 {
		t.Fatalf("data length %d, buffer %d", n, len(b))
	}
	read := func(off, n int) string {
		u := make([]uint16, n/2)
		for i := range u {
			u[i] = binary.LittleEndian.Uint16(b[16+off+2*i:])
		}
		return string(utf16.Decode(u))
	}
	so, sl := int(binary.LittleEndian.Uint16(b[8:])), int(binary.LittleEndian.Uint16(b[10:]))
	po, pl := int(binary.LittleEndian.Uint16(b[12:])), int(binary.LittleEndian.Uint16(b[14:]))
	if got := read(so, sl); got != `\??\`+target {
		t.Fatalf("substitute %q", got)
	}
	if got := read(po, pl); got != target {
		t.Fatalf("print %q", got)
	}
}

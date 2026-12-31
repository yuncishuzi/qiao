package app

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
	"unicode/utf16"
)

// testLnk builds a minimal shell link with an ID list and a LinkInfo whose
// local base path is ascii (ANSI) and, when uni is set, also UTF-16.
func testLnk(ansi string, uni string) []byte {
	b := make([]byte, 0x4C)
	binary.LittleEndian.PutUint32(b, 0x4C)
	binary.LittleEndian.PutUint32(b[0x14:], 0x1|0x2)
	b = append(b, 4, 0, 0xAA, 0xBB, 0xCC, 0xDD) // IDListSize 4 + junk
	hdr := 0x1C
	if uni != "" {
		hdr = 0x24
	}
	li := make([]byte, hdr+4) // + a fake VolumeID
	binary.LittleEndian.PutUint32(li[4:], uint32(hdr))
	binary.LittleEndian.PutUint32(li[8:], 1)
	binary.LittleEndian.PutUint32(li[0x0C:], uint32(hdr))
	binary.LittleEndian.PutUint32(li[0x10:], uint32(len(li)))
	li = append(li, []byte(ansi)...)
	li = append(li, 0)
	binary.LittleEndian.PutUint32(li[0x18:], uint32(len(li)))
	li = append(li, 0) // empty suffix
	if uni != "" {
		binary.LittleEndian.PutUint32(li[0x1C:], uint32(len(li)))
		for _, c := range utf16.Encode([]rune(uni)) {
			li = binary.LittleEndian.AppendUint16(li, c)
		}
		li = append(li, 0, 0)
		binary.LittleEndian.PutUint32(li[0x20:], uint32(len(li)))
		li = append(li, 0, 0)
	}
	binary.LittleEndian.PutUint32(li, uint32(len(li)))
	return append(b, li...)
}

func TestLnkTarget(t *testing.T) {
	got, err := lnkTarget(testLnk(`C:\Users\a\AppData\Roaming\Qiao\qiao.exe`, ""))
	if err != nil || got != `C:\Users\a\AppData\Roaming\Qiao\qiao.exe` {
		t.Fatalf("ansi: %q %v", got, err)
	}
	got, err = lnkTarget(testLnk(`C:\Users\??\q.exe`, `C:\Users\张三\AppData\Local\Programs\Qiao\qiao.exe`))
	if err != nil || got != `C:\Users\张三\AppData\Local\Programs\Qiao\qiao.exe` {
		t.Fatalf("unicode: %q %v", got, err)
	}
	if _, err := lnkTarget(testLnk("C:\\\xd5\xc5\\q.exe", "")); err == nil {
		t.Fatal("non-ASCII ANSI accepted")
	}
	for _, b := range [][]byte{nil, []byte("junk"), make([]byte, 0x4C)} {
		if _, err := lnkTarget(b); err == nil {
			t.Fatalf("garbage accepted: %v", b)
		}
	}
}

func TestShortcutTargetMissing(t *testing.T) {
	dir := t.TempDir()
	lnk := filepath.Join(dir, "Qiao.lnk")
	if err := os.WriteFile(lnk, testLnk(`C:\Old\qiao.exe`, ""), 0o644); err != nil {
		t.Fatal(err)
	}
	if !shortcutTargetMissing(lnk, func(string) bool { return false }) {
		t.Fatal("missing target not seen")
	}
	if shortcutTargetMissing(lnk, func(string) bool { return true }) {
		t.Fatal("present target seen as missing")
	}
	if err := os.WriteFile(lnk, []byte("junk"), 0o644); err != nil {
		t.Fatal(err)
	}
	if shortcutTargetMissing(lnk, func(string) bool { return false }) {
		t.Fatal("unparsable link rewritten")
	}
	if shortcutTargetMissing(filepath.Join(dir, "none.lnk"), func(string) bool { return false }) {
		t.Fatal("absent link")
	}
}

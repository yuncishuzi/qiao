package app

import (
	"encoding/binary"
	"os"
	"path/filepath"
	"testing"
	"unicode/utf16"
)

const testQiaoExe = `C:\Users\a\AppData\Local\Programs\Qiao\qiao.exe`

// testIconLnk is testLnk(target) with an icon: StringData's ICON_LOCATION
// (icon != ""), and/or an IconEnvironmentDataBlock (env != "").
func testIconLnk(target, icon string, index int, env string) []byte {
	b := testLnk(target, "")
	flags := binary.LittleEndian.Uint32(b[0x14:])
	binary.LittleEndian.PutUint32(b[0x38:], uint32(int32(index)))
	if icon != "" {
		flags |= lnkHasIconLocation | lnkIsUnicode
		u := utf16.Encode([]rune(icon))
		b = binary.LittleEndian.AppendUint16(b, uint16(len(u)))
		for _, c := range u {
			b = binary.LittleEndian.AppendUint16(b, c)
		}
	}
	if env != "" {
		flags |= lnkHasExpIcon
		blk := make([]byte, 0x314)
		binary.LittleEndian.PutUint32(blk, 0x314)
		binary.LittleEndian.PutUint32(blk[4:], 0xA0000007)
		copy(blk[8:], env)
		for i, c := range utf16.Encode([]rune(env)) {
			binary.LittleEndian.PutUint16(blk[8+260+2*i:], c)
		}
		b = append(b, blk...)
		b = append(b, 0, 0, 0, 0)
	}
	binary.LittleEndian.PutUint32(b[0x14:], flags)
	return b
}

func TestLnkIconLocation(t *testing.T) {
	path, index, has, err := lnkIconLocation(testIconLnk(testQiaoExe, `C:\x\app-icon\qiao-1.ico`, 0, ""))
	if err != nil || !has || path != `C:\x\app-icon\qiao-1.ico` || index != 0 {
		t.Fatalf("string data: %q %d %v %v", path, index, has, err)
	}
	if _, _, has, err := lnkIconLocation(testIconLnk(testQiaoExe, "", 0, "")); err != nil || has {
		t.Fatalf("no icon: %v %v", has, err)
	}
	t.Setenv("QIAO_TEST_HOME", `C:\Users\a`)
	path, index, has, err = lnkIconLocation(testIconLnk(testQiaoExe, `C:\stale.ico`, 2, `%QIAO_TEST_HOME%\q.ico`))
	if err != nil || !has || path != `C:\Users\a\q.ico` || index != 2 {
		t.Fatalf("env block wins: %q %d %v %v", path, index, has, err)
	}
	for _, b := range [][]byte{nil, []byte("junk"), testIconLnk(testQiaoExe, "abc", 0, "")[:0x60]} {
		if _, _, _, err := lnkIconLocation(b); err == nil && len(b) < 0x4C {
			t.Fatalf("garbage accepted: %v", b)
		}
	}
}

func TestShortcutIconStale(t *testing.T) {
	ico := `C:\Users\a\AppData\Roaming\Qiao\app-icon\qiao-abc.ico`
	custom, def := ico+",0", testQiaoExe+",0"
	cases := []struct {
		name string
		lnk  []byte
		loc  string
		want bool
	}{
		{"pinned later, no icon, custom chosen", testIconLnk(testQiaoExe, "", 0, ""), custom, true},
		{"no icon, default chosen", testIconLnk(testQiaoExe, "", 0, ""), def, false},
		{"exe icon, default", testIconLnk(testQiaoExe, testQiaoExe, 0, ""), def, false},
		{"exe icon, custom chosen", testIconLnk(testQiaoExe, testQiaoExe, 0, ""), custom, true},
		{"our icon, case and slashes differ", testIconLnk(testQiaoExe, `c:/users/a/appdata/roaming/qiao/app-icon/QIAO-ABC.ico`, 0, ""), custom, false},
		{"older cached icon", testIconLnk(testQiaoExe, `C:\Users\a\AppData\Roaming\Qiao\app-icon\qiao-old.ico`, 0, ""), custom, true},
		{"our icon, other index", testIconLnk(testQiaoExe, ico, 1, ""), custom, true},
		{"someone else's link", testIconLnk(`C:\Other\app.exe`, "", 0, ""), custom, false},
		{"unreadable", []byte("junk"), custom, false},
	}
	for _, c := range cases {
		if got := shortcutIconStale(c.lnk, testQiaoExe, c.loc); got != c.want {
			t.Errorf("%s: stale %v, want %v", c.name, got, c.want)
		}
	}
	if p, i := splitIconLocation(`C:\a,b\x.ico,3`); p != `C:\a,b\x.ico` || i != 3 {
		t.Errorf("split: %q %d", p, i)
	}
}

func TestStaleShortcutIcons(t *testing.T) {
	ico := `C:\q\app-icon\qiao-abc.ico`
	desktop, pinned := t.TempDir(), t.TempDir()
	write := func(dir, name string, b []byte) {
		if err := os.MkdirAll(filepath.Join(dir, filepath.Dir(name)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, name), b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(desktop, "Qiao.lnk", testIconLnk(testQiaoExe, ico, 0, ""))
	write(desktop, "Other.lnk", testIconLnk(`C:\o.exe`, "", 0, ""))
	write(desktop, "notes.txt", []byte("x"))
	if n := staleShortcutIcons(testQiaoExe, ico+",0", []string{desktop, pinned, filepath.Join(pinned, "missing")}); n != 0 {
		t.Fatalf("up to date: %d stale", n)
	}
	// Pinned to the taskbar after the icon was picked: no icon of its own.
	write(pinned, `ImplicitAppShortcuts\x\Qiao.lnk`, testIconLnk(testQiaoExe, "", 0, ""))
	if n := staleShortcutIcons(testQiaoExe, ico+",0", []string{desktop, pinned}); n != 1 {
		t.Fatalf("new pin: %d stale", n)
	}
}

func TestPruneKeepsTwoGenerations(t *testing.T) {
	old := appIconDirOverride
	appIconDirOverride = t.TempDir()
	t.Cleanup(func() { appIconDirOverride = old })
	for _, n := range []string{"qiao-a.ico", "qiao-b.ico", "qiao-c.ico", "other.txt"} {
		_ = os.WriteFile(filepath.Join(appIconDirOverride, n), []byte("x"), 0o644)
	}
	pruneAppIconFiles("qiao-c.ico", "qiao-b.ico", "")
	left, _ := os.ReadDir(appIconDirOverride)
	var names []string
	for _, e := range left {
		names = append(names, e.Name())
	}
	if len(names) != 3 || names[0] != "other.txt" || names[1] != "qiao-b.ico" || names[2] != "qiao-c.ico" {
		t.Fatalf("left %v", names)
	}
}

package app

import (
	"math"
	"os"
	"path/filepath"
	"testing"
)

func TestInstallSizeBytes(t *testing.T) {
	dir := t.TempDir()
	mustWrite(t, filepath.Join(dir, "qiao.exe"), "1234567890")
	mustWrite(t, filepath.Join(dir, "dsh-runtime", "node.exe"), "12345")
	mustWrite(t, filepath.Join(dir, "dsh-runtime", "lib", "a.js"), "123")
	outside := t.TempDir()
	mustWrite(t, filepath.Join(outside, "big"), "0123456789012345678901234567890123456789")
	if err := os.Symlink(outside, filepath.Join(dir, "link")); err != nil {
		t.Logf("no symlink: %v", err)
	}
	if got := installSizeBytes(dir); got != 18 {
		t.Fatalf("size %d, want 18", got)
	}
	if got := installSizeBytes(filepath.Join(dir, "missing")); got != 0 {
		t.Fatalf("missing dir %d", got)
	}
}

func TestEstimatedSizeKB(t *testing.T) {
	cases := []struct {
		rec, exe int64
		want     uint32
	}{
		{0, 47 << 20, 47 << 10},          // nothing recorded yet: the exe
		{420 << 10, 47 << 20, 420 << 10}, // after the runtime and Office
		{10, 47 << 20, 47 << 10},         // stale small record
		{math.MaxUint32 + 5, 0, math.MaxUint32},
	}
	for _, c := range cases {
		if got := estimatedSizeKB(c.rec, c.exe); got != c.want {
			t.Errorf("estimatedSizeKB(%d, %d) = %d, want %d", c.rec, c.exe, got, c.want)
		}
	}
}

func TestDecideShortcut(t *testing.T) {
	if decideShortcut(false, false) != shortcutCreate || decideShortcut(false, true) != shortcutCreate {
		t.Error("missing shortcut")
	}
	if decideShortcut(true, true) != shortcutRewrite {
		t.Error("dead target")
	}
	if decideShortcut(true, false) != shortcutKeep {
		t.Error("good shortcut")
	}
}

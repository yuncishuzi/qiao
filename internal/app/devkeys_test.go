package app

import (
	"sort"
	"testing"
)

func keysOf(t *testing.T, on bool, goos string) []string {
	t.Helper()
	var keys []string
	for k, fn := range devKeyBindings(on, goos) {
		if fn == nil {
			t.Fatalf("%s has no callback", k)
		}
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func TestDevKeyBindings(t *testing.T) {
	if got := devKeyBindings(false, "darwin"); got != nil {
		t.Fatalf("release build: want no key bindings, got %d", len(got))
	}
	if got := devKeyBindings(false, "windows"); got != nil {
		t.Fatalf("release build: want no key bindings, got %d", len(got))
	}
	// macOS: Cmd+R and Cmd+Option+I are the 开发 menu's; binding them too would run twice.
	if got, want := keysOf(t, true, "darwin"), []string{"Ctrl+R"}; len(got) != 1 || got[0] != want[0] {
		t.Fatalf("darwin keys = %v, want %v", got, want)
	}
	got := keysOf(t, true, "windows")
	// Ctrl+Shift+F12 opens the debug menu (no app menu on Windows).
	want := []string{"Ctrl+R", "Ctrl+Shift+F12", "Ctrl+Shift+I", "F12"}
	if len(got) != len(want) {
		t.Fatalf("windows keys = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("windows keys = %v, want %v", got, want)
		}
	}
}

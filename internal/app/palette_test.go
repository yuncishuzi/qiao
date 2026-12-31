package app

import (
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"testing"
)

func usePrefsFile(t *testing.T) string {
	t.Helper()
	old := shellPrefsFile
	shellPrefsFile = filepath.Join(t.TempDir(), "shell-prefs.json")
	t.Cleanup(func() { shellPrefsFile = old })
	return shellPrefsFile
}

func TestPalettesMatchQiaoUI(t *testing.T) {
	b, err := os.ReadFile(filepath.Join("plugins", "dsh-qiao-ui", "client.js"))
	if err != nil {
		t.Fatal(err)
	}
	var keys []string
	for _, m := range regexp.MustCompile(`\{ value: "([a-z][a-z0-9-]*)", light: "#`).FindAllSubmatch(b, -1) {
		keys = append(keys, string(m[1]))
	}
	if !slices.Equal(keys, qiaoPalettes[:]) {
		t.Fatalf("qiao-ui PALETTES %v, shell knows %v", keys, qiaoPalettes)
	}
}

func TestPaletteMessage(t *testing.T) {
	usePrefsFile(t)
	if handlePaletteMessage("qiao:ui-zoom:110") {
		t.Fatal("other messages are not palette messages")
	}
	if !handlePaletteMessage("qiao:palette:plum") || cachedShellPref(shellPrefPalette) != "plum" {
		t.Fatalf("stored %q", cachedShellPref(shellPrefPalette))
	}
	// Not in the whitelist: taken (it is ours) but not stored.
	for _, bad := range []string{"qiao:palette:nope", "qiao:palette:", "qiao:palette:../x", "qiao:palette:PLUM"} {
		if !handlePaletteMessage(bad) {
			t.Fatalf("%q not handled", bad)
		}
	}
	if got := cachedShellPref(shellPrefPalette); got != "plum" {
		t.Fatalf("bad keys changed it to %q", got)
	}
	// Other shell prefs stay.
	storeShellPref(shellPrefUIZoom, "125")
	handlePaletteMessage("qiao:palette:ink")
	if cachedShellPref(shellPrefUIZoom) != "125" || cachedShellPref(shellPrefPalette) != "ink" {
		t.Fatalf("prefs %v", readShellPrefs())
	}
}

func TestMigratePalette(t *testing.T) {
	usePrefsFile(t)
	home := t.TempDir()
	legacy := filepath.Join(home, legacyPaletteFileName)
	// Nothing to adopt.
	migratePalette(home)
	if cachedShellPref(shellPrefPalette) != "" {
		t.Fatal("adopted from nothing")
	}
	// A bad value is not adopted.
	writeTestFile(t, legacy, `{"palette":"../../etc"}`)
	migratePalette(home)
	if cachedShellPref(shellPrefPalette) != "" {
		t.Fatal("adopted a bad value")
	}
	writeTestFile(t, legacy, `{ "palette": "blue" }`)
	migratePalette(home)
	if got := cachedShellPref(shellPrefPalette); got != "blue" {
		t.Fatalf("not adopted: %q", got)
	}
	// Once the shell has one, another workspace's old file does not override it.
	other := t.TempDir()
	writeTestFile(t, filepath.Join(other, legacyPaletteFileName), `{"palette":"green"}`)
	migratePalette(other)
	if got := cachedShellPref(shellPrefPalette); got != "blue" {
		t.Fatalf("overridden by an old file: %q", got)
	}
	migratePalette("")
}

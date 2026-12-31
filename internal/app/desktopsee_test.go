package app

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// A packaged .app hands the plugin the helper and models it carries. Release
// builds drop values Qiao inherited; dev builds keep them.
func TestWithSeeHelperFor(t *testing.T) {
	app := t.TempDir()
	macos := filepath.Join(app, "Contents", "MacOS")
	models := filepath.Join(app, "Contents", "Resources", seeModelsDirName)
	if err := os.MkdirAll(macos, 0o755); err != nil {
		t.Fatal(err)
	}
	base := []string{"A=1"}
	if got := withSeeHelperFor(base, macos, "darwin", false, true); !slices.Equal(got, base) {
		t.Fatalf("nothing shipped: got %v", got)
	}
	if err := os.WriteFile(filepath.Join(macos, "qiao-see"), []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(models, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(models, "det-tiny.onnx"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	bin := "QIAO_SEE_BIN=" + filepath.Join(macos, "qiao-see")
	if got, want := withSeeHelperFor(base, macos, "darwin", false, true), []string{"A=1", bin}; !slices.Equal(got, want) {
		t.Fatalf("models half there: got %v, want %v", got, want)
	}
	if err := os.WriteFile(filepath.Join(models, "rec-tiny.onnx"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	shipped := []string{"A=1", bin, "QIAO_SEE_MODELS=" + filepath.Clean(models)}
	if got := withSeeHelperFor(base, macos, "darwin", false, true); !slices.Equal(got, shipped) {
		t.Fatalf("both shipped: got %v, want %v", got, shipped)
	}
	given := []string{"A=1", "QIAO_SEE_BIN=/tmp/other", "qiao_see_models=/tmp/models"}
	// Release: what Qiao inherited is dropped, the shipped copies are used.
	if got := withSeeHelperFor(given, macos, "darwin", false, true); !slices.Equal(got, shipped) {
		t.Fatalf("release with inherited values: got %v, want %v", got, shipped)
	}
	// Release without the executable's path: nothing from outside either.
	if got := withSeeHelperFor(given, macos, "darwin", false, false); !slices.Equal(got, base) {
		t.Fatalf("release, no executable path: got %v", got)
	}
	// Dev: an inherited value wins.
	if got := withSeeHelperFor(given, macos, "darwin", true, true); !slices.Equal(got, given) {
		t.Fatalf("dev with inherited values: got %v, want %v", got, given)
	}
}

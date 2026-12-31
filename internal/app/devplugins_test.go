package app

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestDevPluginsFrom(t *testing.T) {
	dir := t.TempDir()
	if got := devPluginsFrom(dir, true); got != "" {
		t.Fatalf("a directory without dsh-qiao-ui is not a plugins directory, got %q", got)
	}
	if err := os.MkdirAll(filepath.Join(dir, "dsh-qiao-ui"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "dsh-qiao-ui", "package.json"), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := devPluginsFrom(" "+dir+" ", true); got != dir {
		t.Fatalf("devPluginsFrom = %q, want %q", got, dir)
	}
	if got := devPluginsFrom(dir, false); got != "" {
		t.Fatalf("a release build ignores %s, got %q", devPluginsKey, got)
	}
	if got := devPluginsFrom("", true); got != "" {
		t.Fatalf("unset: %q", got)
	}
}

func TestWithDevPlugins(t *testing.T) {
	in := []string{"A=1", "QIAO_DEV_PLUGINS=/old", "qiao_dev_plugins=/x", "B=2"}
	if got, want := withDevPlugins(in, ""), []string{"A=1", "B=2"}; !slices.Equal(got, want) {
		t.Fatalf("withDevPlugins(off) = %v, want %v", got, want)
	}
	if got, want := withDevPlugins(in, "/w/plugins"), []string{"A=1", "B=2", "QIAO_DEV_PLUGINS=/w/plugins"}; !slices.Equal(got, want) {
		t.Fatalf("withDevPlugins(on) = %v, want %v", got, want)
	}
}

// The hook is written beside Qiao's own plugins directory, never into a dev plugins tree.
func TestStartupHookPathInInstallDir(t *testing.T) {
	if got, want := startupHookPath(), installDirPath(startupHookFileName); got != want {
		t.Fatalf("startupHookPath = %q, want %q", got, want)
	}
}

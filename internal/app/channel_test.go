package app

import (
	"os"
	"path/filepath"
	"testing"
)

// The runtime is pinned per build: whatever the public channel advertises, the
// target is dsh.version.
func TestPinnedDSHVersionIsTheBundledPin(t *testing.T) {
	SetEmbeddedVersions(
		string(mustReadFile(t, filepath.Join("..", "..", "app.version"))),
		string(mustReadFile(t, filepath.Join("..", "..", "dsh.version"))),
	)
	t.Setenv("DSH_RUNTIME_VERSION", "")
	if got := pinnedDSHVersion(); got == "" || got != bundledDSHVersion() {
		t.Fatalf("pin = %q, want bundled %q", got, bundledDSHVersion())
	}
}

// DSH_RUNTIME_VERSION lets a candidate runtime be tried before the pin moves.
func TestPinnedDSHVersionEnvOverride(t *testing.T) {
	t.Setenv("DSH_RUNTIME_VERSION", "1.2.3")
	if got := pinnedDSHVersion(); got != "1.2.3" {
		t.Fatalf("pin = %q", got)
	}
	t.Setenv("DSH_RUNTIME_VERSION", "not-a-version")
	if got := pinnedDSHVersion(); got != bundledDSHVersion() {
		t.Fatalf("junk override should fall back to the bundled pin, got %q", got)
	}
}

// A runtime whose VERSION stamp is missing still reports its version, so the
// upgrade check never silently goes quiet.
func TestReadRuntimeVersionFallsBackToPackageJSON(t *testing.T) {
	root := t.TempDir()
	pkg := filepath.Join(root, "node_modules", "@deepseek-ai", "dsh")
	if err := os.MkdirAll(pkg, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pkg, "package.json"), []byte(`{"version":"0.5.0-rc.2"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := readRuntimeVersion(root); got != "0.5.0-rc.2" {
		t.Fatalf("version = %q", got)
	}
	if err := os.WriteFile(filepath.Join(root, "VERSION"), []byte("0.6.0\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got := readRuntimeVersion(root); got != "0.6.0" {
		t.Fatalf("VERSION should win, got %q", got)
	}
}

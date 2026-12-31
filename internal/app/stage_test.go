package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
)

// writeClientRelease publishes a fake client package for version under stage,
// as release.sh lays it out: v<version>/<asset> plus SHA256SUMS.
func writeClientRelease(t *testing.T, stage, version, body string) {
	t.Helper()
	dir := filepath.Join(stage, "v"+version)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, desktopAssetName()), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(body))
	sums := hex.EncodeToString(sum[:]) + "  " + desktopAssetName() + "\n"
	if err := os.WriteFile(filepath.Join(dir, "SHA256SUMS"), []byte(sums), 0o644); err != nil {
		t.Fatal(err)
	}
}

func setupStaging(t *testing.T) string {
	t.Helper()
	saveShellState(t)
	resetClientChannelCache(t)
	UpdateBaseURL = "https://github.com/example/qiao-releases/releases/download"
	Version = "0.1.0"
	t.Setenv("QIAO_UPDATE_DIR", filepath.Join(t.TempDir(), "update"))
	stage := t.TempDir()
	t.Setenv("DSH_CLIENT_BASE_URL", fileURL(stage))
	return stage
}

func TestStageShellUpdate(t *testing.T) {
	stage := setupStaging(t)

	// Current: nothing downloads.
	writeClientManifest(t, stage, `{"version":"0.1.0"}`)
	if s, err := stageShellUpdate(context.Background()); err != nil || s.Version != "" {
		t.Fatalf("current shell staged %+v, %v", s, err)
	}

	writeClientManifest(t, stage, `{"version":"0.2.0"}`)
	writeClientRelease(t, stage, "0.2.0", "client 0.2.0")
	s, err := stageShellUpdate(context.Background())
	if err != nil || s.Version != "0.2.0" {
		t.Fatalf("stage = %+v, %v", s, err)
	}
	got, ok := readStagedUpdate()
	if !ok || got.Version != "0.2.0" || got.Attempted {
		t.Fatalf("readStagedUpdate = %+v %v", got, ok)
	}
	if b, err := os.ReadFile(got.Package); err != nil || string(b) != "client 0.2.0" {
		t.Fatalf("package = %q, %v", b, err)
	}

	// Already staged: no second download, even with the release gone.
	if err := os.RemoveAll(filepath.Join(stage, "v0.2.0")); err != nil {
		t.Fatal(err)
	}
	if s, err := stageShellUpdate(context.Background()); err != nil || s.Version != "0.2.0" {
		t.Fatalf("restage = %+v, %v", s, err)
	}

	// A newer release replaces the older download.
	writeClientManifest(t, stage, `{"version":"0.3.0"}`)
	writeClientRelease(t, stage, "0.3.0", "client 0.3.0")
	if s, err := stageShellUpdate(context.Background()); err != nil || s.Version != "0.3.0" {
		t.Fatalf("newer = %+v, %v", s, err)
	}

	// Once this shell is that version, the download is stale and goes.
	Version = "0.3.0"
	if _, ok := readStagedUpdate(); ok {
		t.Fatal("download of the running version still offered")
	}
	clearStaleUpdate()
	if _, err := os.Stat(updateDir()); !os.IsNotExist(err) {
		t.Fatalf("stale download kept: %v", err)
	}
}

func TestStageShellUpdateBadChecksum(t *testing.T) {
	stage := setupStaging(t)
	writeClientManifest(t, stage, `{"version":"0.2.0"}`)
	writeClientRelease(t, stage, "0.2.0", "client 0.2.0")
	if err := os.WriteFile(filepath.Join(stage, "v0.2.0", desktopAssetName()), []byte("tampered"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := stageShellUpdate(context.Background()); err == nil {
		t.Fatal("tampered package staged")
	}
	if _, ok := readStagedUpdate(); ok {
		t.Fatal("tampered package offered")
	}
}

// An install that was attempted and did not take is not retried at launch.
func TestInstallUpdateAtLaunchSkipsAttempted(t *testing.T) {
	setupStaging(t)
	if err := os.MkdirAll(updateDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	pkg := filepath.Join(updateDir(), desktopAssetName())
	if err := os.WriteFile(pkg, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := writeStagedUpdate(stagedUpdate{Version: "0.2.0", Package: pkg, Attempted: true}); err != nil {
		t.Fatal(err)
	}
	if s, ok := stagedUpdateAtLaunch(); ok {
		t.Fatalf("attempted install retried at launch: %+v", s)
	}
	if s, ok := readStagedUpdate(); !ok || !s.Attempted {
		t.Fatalf("attempted download dropped: %+v %v", s, ok)
	}
}

func TestInstallUpdateAtLaunchClearsStale(t *testing.T) {
	setupStaging(t)
	if err := os.MkdirAll(updateDir(), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(updateReadyPath(), []byte(`{"version":"0.1.0","package":"x.dmg"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if s, ok := stagedUpdateAtLaunch(); ok {
		t.Fatalf("offered the running version: %+v", s)
	}
	if _, err := os.Stat(updateDir()); !os.IsNotExist(err) {
		t.Fatalf("stale download kept: %v", err)
	}
}

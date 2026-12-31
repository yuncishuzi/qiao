package app

import (
	"archive/zip"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestDesktopReleaseMirrors(t *testing.T) {
	oldBase := UpdateBaseURL
	t.Cleanup(func() { UpdateBaseURL = oldBase })
	t.Setenv("DSH_CLIENT_BASE_URL", "")
	UpdateBaseURL = "https://kb.iyunci.cn/downloads/qiao"
	got := desktopReleaseMirrors("0.2.0")
	if len(got) != 1 || got[0] != "https://kb.iyunci.cn/downloads/qiao/v0.2.0" {
		t.Fatalf("got %#v", got)
	}
}

func TestDesktopAssetName(t *testing.T) {
	name := desktopAssetName()
	if name == "" || !strings.HasPrefix(name, "qiao-") {
		t.Fatalf("asset = %q", name)
	}
	switch runtime.GOOS {
	case "windows":
		if !strings.HasSuffix(name, ".zip") {
			t.Fatalf("windows asset should be zip, got %q", name)
		}
	case "darwin":
		if !strings.HasSuffix(name, ".dmg") {
			t.Fatalf("darwin asset should be dmg, got %q", name)
		}
	}
}

func TestUnpackDesktopExePrefersDSHGo(t *testing.T) {
	dir := t.TempDir()
	zipPath := filepath.Join(dir, "qiao-windows-amd64.zip")
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	w := zip.NewWriter(f)
	other, err := w.Create("helper.exe")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Write([]byte("helper")); err != nil {
		t.Fatal(err)
	}
	want, err := w.Create("qiao.exe")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := want.Write([]byte("payload")); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	exe, err := unpackDesktopExe(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Remove(exe) })
	got, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "payload" {
		t.Fatalf("extracted %q", got)
	}
}

func TestUnpackDesktopExeMissing(t *testing.T) {
	dir := t.TempDir()
	zipPath := filepath.Join(dir, "empty.zip")
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	w := zip.NewWriter(f)
	readme, err := w.Create("README.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := readme.Write([]byte("no exe")); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := unpackDesktopExe(zipPath); err == nil {
		t.Fatal("expected error for zip without exe")
	}
}

// The Windows client swaps its own exe while running: the old one goes aside
// as the backup, the new one takes its place.
func TestSwapClientExe(t *testing.T) {
	dir := t.TempDir()
	current := filepath.Join(dir, "qiao.exe")
	src := filepath.Join(dir, "qiao-update-1.exe")
	backup := current + ".old-1"
	if err := os.WriteFile(current, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(src, []byte("new"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := swapClientExe(current, src, backup); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(current); string(b) != "new" {
		t.Fatalf("current = %q", b)
	}
	if b, _ := os.ReadFile(backup); string(b) != "old" {
		t.Fatalf("backup = %q", b)
	}
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Fatal("the download is moved, not copied")
	}
}

// 2026-11-10: the new exe could not be put in place and Qiao was gone. A
// failed swap must leave the old client where it was.
func TestSwapClientExePutsTheOldOneBack(t *testing.T) {
	dir := t.TempDir()
	current := filepath.Join(dir, "qiao.exe")
	backup := current + ".old-1"
	if err := os.WriteFile(current, []byte("old"), 0o755); err != nil {
		t.Fatal(err)
	}
	err := swapClientExe(current, filepath.Join(dir, "missing.exe"), backup)
	if err == nil || !strings.Contains(err.Error(), "put the new client in place") {
		t.Fatalf("err = %v", err)
	}
	if b, _ := os.ReadFile(current); string(b) != "old" {
		t.Fatalf("current = %q, the old client must be back", b)
	}
	if _, err := os.Stat(backup); !os.IsNotExist(err) {
		t.Fatal("no backup is left behind")
	}
}

func TestUnpackDesktopExeToDir(t *testing.T) {
	dir := t.TempDir()
	zipPath := filepath.Join(dir, "qiao-windows-amd64.zip")
	f, err := os.Create(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	w, err := zw.Create("qiao.exe")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte("exe")); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(dir, "install")
	if err := os.Mkdir(dest, 0o755); err != nil {
		t.Fatal(err)
	}
	exe, err := unpackDesktopExeTo(zipPath, dest)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(exe) != dest {
		t.Fatalf("exe = %s, want it under %s", exe, dest)
	}
}

func TestReadUpdateResultLogsAndRemoves(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("QIAO_LOG_DIR", dir)
	if err := os.WriteFile(updateResultPath(), []byte("x update y\r\nfailed: could not move the old client aside\r\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	var buf strings.Builder
	log.SetOutput(&buf)
	defer log.SetOutput(os.Stderr)
	readUpdateResult()
	if !strings.Contains(buf.String(), "client update result: x update y | failed: could not move the old client aside") {
		t.Fatalf("log = %q", buf.String())
	}
	if _, err := os.Stat(updateResultPath()); !os.IsNotExist(err) {
		t.Fatal("the result is read once")
	}
}

func TestAppBundlePath(t *testing.T) {
	exe := filepath.Join(string(filepath.Separator)+"Applications", "Foo.app", "Contents", "MacOS", "dsh-go")
	want := filepath.Join(string(filepath.Separator)+"Applications", "Foo.app")
	if got := appBundlePath(exe); got != want {
		t.Fatalf("bundle = %q, want %q", got, want)
	}
	if appBundlePath(filepath.Join(string(filepath.Separator)+"tmp", "dsh-go")) != "" {
		t.Fatal("bare binary should not look like a bundle")
	}
	dev := filepath.Join(string(filepath.Separator)+"tmp", "bin", "dsh-go.dev.app", "Contents", "MacOS", "dsh-go")
	if appBundlePath(dev) != "" {
		t.Fatal("dev bundle must not be replaced")
	}
	if appBundlePath("") != "" {
		t.Fatal("empty exe")
	}
}

func TestFindAppInDir(t *testing.T) {
	dir := t.TempDir()
	app := filepath.Join(dir, "Qiao.app")
	if err := os.Mkdir(app, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/Applications", filepath.Join(dir, "Applications")); err != nil {
		t.Logf("skip Applications symlink: %v", err)
	}
	got, err := findAppInDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got != app {
		t.Fatalf("got %q, want %q", got, app)
	}
	empty := t.TempDir()
	if _, err := findAppInDir(empty); err == nil {
		t.Fatal("expected error for dir without .app")
	}
	onlyLink := t.TempDir()
	if err := os.Symlink(app, filepath.Join(onlyLink, "Fake.app")); err != nil {
		t.Logf("skip Fake.app symlink: %v", err)
	} else if _, err := findAppInDir(onlyLink); err == nil {
		t.Fatal("symlink .app should be skipped")
	}
}

func TestDarwinUpdateScript(t *testing.T) {
	s := darwinUpdateScript()
	for _, want := range []string{
		"kill -0",
		"ditto \"$SRC\" \"$DEST\"",
		`mv "$BAK" "$DEST"`,
		`open "$DEST"`,
		`rm -f -- "$0"`,
		"com.apple.quarantine",
	} {
		if !strings.Contains(s, want) {
			t.Fatalf("script missing %q", want)
		}
	}
}

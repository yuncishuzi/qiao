package app

import (
	"archive/zip"
	"context"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestSlimRuntimeInstallReal installs a real runtime zip (slim or full) the
// way the client does, QIAO_RUNTIME_ZIP and all, into a directory that is
// kept for a boot test (TestStartupPackRealDSH). Opt-in:
//
//	QIAO_SLIM_INSTALL_ZIP=/path/dsh-runtime-linux-arm64-slim.zip \
//	QIAO_SLIM_INSTALL_DIR="/tmp/运行 时/dsh-runtime" go test -mod=mod -run TestSlimRuntimeInstallReal -v ./internal/app/
func TestSlimRuntimeInstallReal(t *testing.T) {
	zipPath, dest := os.Getenv("QIAO_SLIM_INSTALL_ZIP"), os.Getenv("QIAO_SLIM_INSTALL_DIR")
	if zipPath == "" || dest == "" {
		t.Skip("set QIAO_SLIM_INSTALL_ZIP and QIAO_SLIM_INSTALL_DIR")
	}
	isolateLookPath(t)
	t.Setenv("DSH_RUNTIME_DIR", dest)
	t.Setenv("QIAO_RUNTIME_ZIP", zipPath)
	ver := zipVersion(t, zipPath)
	began := time.Now()
	if err := fetchCachedRuntime(context.Background(), nil, ver); err != nil {
		t.Fatal(err)
	}
	t.Logf("installed dsh %s from %s in %s (%d files)", ver, filepath.Base(zipPath), time.Since(began).Round(time.Millisecond), countFiles(dest))
	if _, ok := cacheRuntimeCommand(); !ok {
		t.Fatal("not launchable")
	}
	links, ok, err := readRuntimeLinks(dest)
	t.Logf("links: %d (slim=%v, err=%v)", len(links), ok, err)
}

func zipVersion(t *testing.T, zipPath string) string {
	t.Helper()
	r, err := zip.OpenReader(zipPath)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	for _, f := range r.File {
		if f.Name == "VERSION" {
			rc, _ := f.Open()
			b, _ := io.ReadAll(rc)
			rc.Close()
			return strings.TrimSpace(string(b))
		}
	}
	t.Fatal("no VERSION")
	return ""
}

// TestUnzipRuntimeTiming unpacks QIAO_UNZIP_BENCH_ZIP one file at a time and
// unzipWorkers at a time, under QIAO_UNZIP_BENCH_DIR (opt-in).
func TestUnzipRuntimeTiming(t *testing.T) {
	zipPath, base := os.Getenv("QIAO_UNZIP_BENCH_ZIP"), os.Getenv("QIAO_UNZIP_BENCH_DIR")
	if zipPath == "" || base == "" {
		t.Skip("set QIAO_UNZIP_BENCH_ZIP and QIAO_UNZIP_BENCH_DIR")
	}
	old := unzipWorkers
	t.Cleanup(func() { unzipWorkers = old })
	for _, n := range []int{1, old, 1, old} {
		unzipWorkers = n
		dest := filepath.Join(base, "bench")
		if err := removeAllNoFollow(dest); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(dest, 0o755); err != nil {
			t.Fatal(err)
		}
		began := time.Now()
		if err := unzipRuntime(zipPath, dest, nil); err != nil {
			t.Fatal(err)
		}
		t.Logf("%s, %d workers: %s (%d files)", filepath.Base(zipPath), n, time.Since(began).Round(time.Millisecond), countFiles(dest))
		if err := removeAllNoFollow(dest); err != nil {
			t.Fatal(err)
		}
	}
}

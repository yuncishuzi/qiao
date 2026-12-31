package app

import (
	"bytes"
	"context"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// useTestRuntimeBase serves the runtime from u in a test, release builds
// included (they ignore DSH_RUNTIME_BASE_URL: runtimeBaseOverride).
func useTestRuntimeBase(t *testing.T, u string) {
	t.Helper()
	previous := runtimeBaseForTests
	runtimeBaseForTests = u
	t.Cleanup(func() { runtimeBaseForTests = previous })
}

// releaseBuild makes RuntimeBaseURL non-empty, which is what says "this is a
// release build" (the ldflags of release.sh). Every test that keeps or changes
// it must put it back.
func releaseBuild(t *testing.T) {
	t.Helper()
	previous := RuntimeBaseURL
	RuntimeBaseURL = "https://kb.example/qiao-runtime/-/releases/download"
	t.Cleanup(func() { RuntimeBaseURL = previous })
	// The pin the download looks for (pinnedDSHVersion prefers this variable).
	t.Setenv("DSH_RUNTIME_VERSION", "9.9.9")
}

// isolateInstalls keeps the Office and bsk downloads (which prepareOffice
// starts) out of the user's own directories.
func isolateInstalls(t *testing.T) {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("QIAO_OFFICE_DIR", filepath.Join(dir, "office"))
	t.Setenv("QIAO_OFFICE_BASE_URL", filepath.Join(dir, "office-base"))
	t.Setenv("QIAO_OFFICE_STATUS_FILE", filepath.Join(dir, "office-status.json"))
	t.Setenv("QIAO_BSK_DIR", filepath.Join(dir, "bsk"))
	t.Setenv("QIAO_BSK_BASE_URL", filepath.Join(dir, "bsk-base"))
	t.Setenv("DSH_LOG_FILE", filepath.Join(dir, "qiao.log"))
}

// onPath makes lookNamed("dsh") answer with a file the test made.
func onPath(t *testing.T, dir string) string {
	t.Helper()
	exe := filepath.Join(dir, "dsh")
	if runtime.GOOS == "windows" {
		exe += ".exe"
	}
	if err := os.WriteFile(exe, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	previous := lookPath
	lookPath = func(name string) (string, error) {
		if name == "dsh" {
			return exe, nil
		}
		return "", exec.ErrNotFound
	}
	t.Cleanup(func() { lookPath = previous })
	return exe
}

// A release build runs the runtime it pinned, whatever the environment says:
// DSH_EXE, DSH_REPO and a dsh on PATH are for development builds only.
func TestReleaseBuildRunsOnlyItsOwnRuntime(t *testing.T) {
	wd := t.TempDir()
	t.Chdir(wd)
	isolateLookPath(t)
	releaseBuild(t)
	isolateInstalls(t)

	exe := filepath.Join(wd, "external-dsh")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DSH_EXE", exe)
	t.Setenv("DSH_REPO", filepath.Join(wd, "repo-with-harness"))
	cache := filepath.Join(wd, "cache")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	node := writeRuntimeTree(t, cache, bundledDSHVersion())
	onPath(t, wd)

	r, err := DSHConfig{}.resolve()
	if err != nil {
		t.Fatal(err)
	}
	if r.Kind != sourceCache || r.Argv[0] != node {
		t.Fatalf("got kind=%s argv=%v, want the cache runtime", r.Kind, r.Argv)
	}
}

// Nothing of Qiao's own: a release build does not fall back to the dsh on PATH,
// it says what to do about it (the reason the download failed goes to the log).
func TestReleaseBuildWithoutItsRuntimeSaysWhy(t *testing.T) {
	wd := t.TempDir()
	t.Chdir(wd)
	releaseBuild(t)
	isolateInstalls(t)
	t.Setenv("DSH_EXE", "")
	t.Setenv("DSH_REPO", filepath.Join(wd, "missing-repo"))
	t.Setenv("DSH_RUNTIME_DIR", filepath.Join(wd, "cache-empty"))
	onPath(t, wd)
	stage := t.TempDir()
	t.Setenv("DSH_RUNTIME_BASE_URL", "file://"+filepath.ToSlash(stage))

	d := &DSH{config: DSHConfig{}}
	_, err := d.ensureCommand(context.Background())
	if err == nil {
		t.Fatal("a release build with no runtime of its own must fail")
	}
	msg := err.Error()
	if !strings.Contains(msg, "没有可用的运行时") || !strings.Contains(msg, "下载失败") {
		t.Fatalf("err = %q", msg)
	}
	// Advice only: the raw reason goes to the log, not to the window (user 2026-12-03, runtimeInstallAdvice).
	if strings.Contains(msg, runtimeAssetName()) {
		t.Fatalf("the raw download error leaked into the message: %q", msg)
	}
	if d.Source().Kind != "" {
		t.Fatalf("took kind %s anyway", d.Source().Kind)
	}
}

// The download comes before anything external in a release build: a dsh on
// PATH must not win over the pinned runtime.
func TestReleaseBuildDownloadsBeforeAnyExternalDSH(t *testing.T) {
	wd := t.TempDir()
	t.Chdir(wd)
	isolateLookPath(t)
	releaseBuild(t)
	isolateInstalls(t)
	t.Setenv("DSH_REPO", filepath.Join(wd, "missing-repo"))
	t.Setenv("DSH_EXE", "")
	cache := filepath.Join(wd, "cache")
	t.Setenv("DSH_RUNTIME_DIR", cache)

	stage := t.TempDir()
	writeRuntimeZip(t, filepath.Join(stage, runtimeAssetName()), "9.9.9")
	useTestRuntimeBase(t, "file://"+filepath.ToSlash(stage))
	onPath(t, wd)

	var reported []PrepProgress
	d := &DSH{config: DSHConfig{OnPrep: func(p PrepProgress) { reported = append(reported, p) }}}
	if _, err := d.ensureCommand(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := d.Source(); got.Kind != sourceCache {
		t.Fatalf("kind = %s, want the downloaded cache runtime", got.Kind)
	}
	for _, p := range reported {
		// The Office install reports its own failure here (its base is empty in
		// this test); the runtime download must not have failed.
		if p.Stage == "error" && strings.Contains(p.Message, runtimeAssetName()) {
			t.Fatalf("the runtime download failed: %+v", p)
		}
	}
}

// Offline first start on a release build: a mirror that sends headers and then
// goes quiet must not hang the start. The step has its own bound, the failure
// is reported, and the error says why.
func TestRuntimeDownloadGivesUpAndSaysSo(t *testing.T) {
	wd := t.TempDir()
	t.Chdir(wd)
	isolateLookPath(t)
	releaseBuild(t)
	isolateInstalls(t)
	t.Setenv("DSH_REPO", filepath.Join(wd, "missing-repo"))
	t.Setenv("DSH_EXE", "")
	t.Setenv("DSH_RUNTIME_DIR", filepath.Join(wd, "cache-empty"))

	blocked := make(chan struct{})
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.Header().Set("Content-Length", "1048576")
		w.WriteHeader(http.StatusOK)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
		select {
		case <-blocked:
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()
	defer close(blocked)
	useTestRuntimeBase(t, srv.URL)

	previous := downloadStallTimeout
	downloadStallTimeout = 300 * time.Millisecond
	t.Cleanup(func() { downloadStallTimeout = previous })

	var reported []PrepProgress
	d := &DSH{config: DSHConfig{OnPrep: func(p PrepProgress) { reported = append(reported, p) }}}
	start := time.Now()
	_, err := d.ensureCommand(context.Background())
	took := time.Since(start)
	if took > 30*time.Second {
		t.Fatalf("the start hung for %s", took)
	}
	if err == nil {
		t.Fatal("expected the start to fail with no runtime anywhere")
	}
	if !strings.Contains(err.Error(), "没有可用的运行时") || !strings.Contains(err.Error(), "卡住") {
		t.Fatalf("err = %q", err)
	}
	timedOut := false
	for _, p := range reported {
		if p.Stage == "error" && strings.Contains(p.Message, "卡住") {
			timedOut = true
		}
	}
	if !timedOut {
		t.Fatalf("the timeout was not reported: %+v", reported)
	}
	if hits.Load() == 0 {
		t.Fatal("the download was never attempted")
	}
}

// A development build keeps its old behaviour: DSH_EXE and a dsh on PATH still
// work, and a dsh on PATH is taken before going to the network.
func TestDevBuildStillUsesItsEnvironment(t *testing.T) {
	wd := t.TempDir()
	t.Chdir(wd)
	isolateLookPath(t)
	isolateInstalls(t)
	saved := RuntimeBaseURL
	RuntimeBaseURL = ""
	t.Cleanup(func() { RuntimeBaseURL = saved })
	t.Setenv("DSH_RUNTIME_DIR", filepath.Join(wd, "cache-empty"))
	t.Setenv("DSH_REPO", filepath.Join(wd, "missing-repo"))

	exe := filepath.Join(wd, "dev-dsh")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DSH_EXE", exe)
	r, err := DSHConfig{}.resolve()
	if err != nil {
		t.Fatal(err)
	}
	if r.Kind != sourceManual || r.Argv[0] != exe {
		t.Fatalf("got kind=%s argv=%v", r.Kind, r.Argv)
	}

	// Without DSH_EXE the dsh on PATH is used, and no download is attempted.
	t.Setenv("DSH_EXE", "")
	onPath(t, wd)
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		http.NotFound(w, r)
	}))
	defer srv.Close()
	t.Setenv("DSH_RUNTIME_BASE_URL", srv.URL)

	d := &DSH{config: DSHConfig{}}
	if _, err := d.ensureCommand(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := d.Source(); got.Kind != sourcePath {
		t.Fatalf("kind = %s, want the dsh on PATH", got.Kind)
	}
	if hits.Load() != 0 {
		t.Fatalf("a dev build went to the network %d times before the dsh on PATH", hits.Load())
	}
}

// A release build ignores DSH_EXE and says so, once: this line is what would
// have pointed at the Windows bug (a leftover variable taking the build off its
// own runtime) instead of leaving it invisible.
func TestReleaseBuildSaysItIgnoredDSHExe(t *testing.T) {
	wd := t.TempDir()
	t.Chdir(wd)
	isolateLookPath(t)
	releaseBuild(t)
	isolateInstalls(t)
	cache := filepath.Join(wd, "cache")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	writeRuntimeTree(t, cache, bundledDSHVersion())
	exe := filepath.Join(wd, "leftover-dsh")
	if err := os.WriteFile(exe, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DSH_EXE", exe)

	ignoredExeMu.Lock()
	ignoredExe = ""
	ignoredExeMu.Unlock()
	var buf bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(previous) })

	// resolveLaunch runs more than once per start; the line appears once.
	for i := 0; i < 3; i++ {
		if _, err := (DSHConfig{}).resolve(); err != nil {
			t.Fatal(err)
		}
	}
	lines := 0
	for _, line := range strings.Split(buf.String(), "\n") {
		if strings.Contains(line, "忽略 DSH_EXE") {
			lines++
			if !strings.Contains(line, exe) || !strings.Contains(line, "只用 Qiao 自己的运行时") {
				t.Fatalf("line = %q", line)
			}
		}
	}
	if lines != 1 {
		t.Fatalf("logged %d times: %q", lines, buf.String())
	}
}

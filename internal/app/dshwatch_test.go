package app

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"sync/atomic"
	"testing"
	"time"
)

func TestWithCrashReports(t *testing.T) {
	node := filepath.Join("rt", bundledNodeName())
	argv := []string{node, "--import", "file:///hook.mjs", "bin.js", "--profile", "web"}
	got := withCrashReports(argv, "/logs/dsh-reports")
	want := []string{node, "--report-on-fatalerror", "--report-uncaught-exception", "--report-exclude-env", "--report-exclude-network", "--report-directory=/logs/dsh-reports"}
	if runtime.GOOS != "windows" {
		want = append(want, "--report-on-signal")
	}
	want = append(want, argv[1:]...)
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("argv\n got %q\nwant %q", got, want)
	}
	if !reflect.DeepEqual(argv, []string{node, "--import", "file:///hook.mjs", "bin.js", "--profile", "web"}) {
		t.Fatalf("input changed: %q", argv)
	}
	for _, other := range [][]string{{"/usr/local/bin/dsh", "--profile", "web"}, {node}} {
		if got := withCrashReports(other, "/logs"); !reflect.DeepEqual(got, other) {
			t.Fatalf("not a node launch, changed: %q", got)
		}
	}
	if got := withCrashReports(argv, ""); !reflect.DeepEqual(got, argv) {
		t.Fatalf("no directory, changed: %q", got)
	}
}

func TestExitCodeText(t *testing.T) {
	for code, want := range map[int]string{
		0: "0", 1: "1", -1: "-1", 134: "134",
		0xC0000005: "0xC0000005 (STATUS_ACCESS_VIOLATION)",
		0xC0000409: "0xC0000409 (STATUS_STACK_BUFFER_OVERRUN)",
		0xC0001234: "0xC0001234",
	} {
		if got := exitCodeText(code); got != want {
			t.Errorf("exitCodeText(%d) = %q, want %q", code, got, want)
		}
	}
}

func TestDSHReportsKeepNewest(t *testing.T) {
	t.Setenv("QIAO_LOG_DIR", t.TempDir())
	dir := dshReportsDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	base := time.Now().Add(-time.Hour)
	for i := 0; i < dshReportsKept+2; i++ {
		p := filepath.Join(dir, "report.2026."+itoa(i)+".json")
		if err := os.WriteFile(p, []byte("{}"), 0o600); err != nil {
			t.Fatal(err)
		}
		_ = os.Chtimes(p, base.Add(time.Duration(i)*time.Minute), base.Add(time.Duration(i)*time.Minute))
	}
	_ = os.WriteFile(filepath.Join(dir, "notes.txt"), nil, 0o600)
	if got := prepareDSHReports(); got != dir {
		t.Fatalf("dir = %q", got)
	}
	left := listDSHReports(dir)
	if len(left) != dshReportsKept || left[0].Name() != "report.2026.2.json" {
		t.Fatalf("left %d, first %s", len(left), left[0].Name())
	}
	if _, err := os.Stat(filepath.Join(dir, "notes.txt")); err != nil {
		t.Fatal("other files are not touched")
	}
	if got := newDSHReports(dir, base.Add(5*time.Minute+30*time.Second)); !reflect.DeepEqual(got, []string{"report.2026.6.json"}) {
		t.Fatalf("new reports %q", got)
	}
}

func TestDSHPingURL(t *testing.T) {
	if got := dshPingURL("http://127.0.0.1:51234/?token=abc"); got != "http://127.0.0.1:51234/__qiao_alive" {
		t.Fatalf("ping %q", got)
	}
	if got := dshPingURL("not a url"); got != "" {
		t.Fatalf("bad url %q", got)
	}
}

func fastWatch(t *testing.T) {
	every, timeout, misses, wait := dshWatchEvery, dshWatchTimeout, dshWatchMisses, dshReportWait
	dshWatchEvery, dshWatchTimeout, dshWatchMisses, dshReportWait = 20*time.Millisecond, 30*time.Millisecond, 3, time.Millisecond
	t.Cleanup(func() { dshWatchEvery, dshWatchTimeout, dshWatchMisses, dshReportWait = every, timeout, misses, wait })
}

// A dsh that answers (any status) is left alone; one that stops answering is
// asked for a report and then killed, once.
func TestWatchDSH(t *testing.T) {
	fastWatch(t)
	var hung atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if hung.Load() {
			time.Sleep(200 * time.Millisecond)
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var asked, killed atomic.Int32
	done := make(chan struct{})
	go func() {
		watchDSH(ctx, srv.URL+"/?token=x", func() { asked.Add(1) }, func() { killed.Add(1) })
		close(done)
	}()
	time.Sleep(150 * time.Millisecond)
	if killed.Load() != 0 {
		t.Fatal("killed a dsh that answers 404")
	}
	hung.Store(true)
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("watchdog never gave up on a hung dsh")
	}
	if asked.Load() != 1 || killed.Load() != 1 {
		t.Fatalf("asked %d killed %d", asked.Load(), killed.Load())
	}
}

func TestWatchDSHStopsWithContextAndCanBeTurnedOff(t *testing.T) {
	fastWatch(t)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	var killed atomic.Int32
	go func() {
		watchDSH(ctx, "http://127.0.0.1:1/", nil, func() { killed.Add(1) })
		close(done)
	}()
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("watchdog kept running after its launch ended")
	}
	t.Setenv("QIAO_DSH_WATCHDOG", "off")
	off := make(chan struct{})
	go func() {
		watchDSH(context.Background(), "http://127.0.0.1:1/", nil, func() { killed.Add(1) })
		close(off)
	}()
	select {
	case <-off:
	case <-time.After(time.Second):
		t.Fatal("QIAO_DSH_WATCHDOG=off did not turn it off")
	}
	if killed.Load() != 0 {
		t.Fatalf("killed %d", killed.Load())
	}
}

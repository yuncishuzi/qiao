package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestCrashWatchArgs(t *testing.T) {
	pid, dir, exitOnly, ok := crashWatchArgs([]string{"qiao.exe", "--crash-watch", "4120", `C:\x\logs\crash`})
	if !ok || pid != 4120 || dir != `C:\x\logs\crash` || exitOnly {
		t.Fatalf("got %d %q %v %v", pid, dir, exitOnly, ok)
	}
	if _, _, exitOnly, ok := crashWatchArgs([]string{"qiao.exe", "--crash-watch", "1", "d", "exit"}); !ok || !exitOnly {
		t.Fatalf("exit mode not read")
	}
	for _, bad := range [][]string{
		{"qiao.exe"},
		{"qiao.exe", "--crash-watch", "abc", "d"},
		{"qiao.exe", "--crash-watch", "0", "d"},
		{"qiao.exe", "--crash-watch", "12", " "},
		{"qiao.exe", "--uninstall", "12", "d"},
	} {
		if _, _, _, ok := crashWatchArgs(bad); ok {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestCrashVerdict(t *testing.T) {
	running := runMarker{PID: 7}
	quitting := runMarker{PID: 7, Quitting: true}
	cases := []struct {
		name   string
		marker runMarker
		have   bool
		end    crashEnd
		want   string
	}{
		{"exit 0", running, true, crashEnd{ExitCode: 0}, "clean"},
		{"exit 0 no marker", runMarker{}, false, crashEnd{}, "clean"},
		{"access violation", running, true, crashEnd{ExitCode: 0xC0000005}, "crash"},
		{"ended by another program", running, true, crashEnd{ExitCode: 1}, "crash"},
		{"go fatal", running, true, crashEnd{ExitCode: 2}, "crash"},
		{"update ended it while quitting", quitting, true, crashEnd{ExitCode: 1}, "quitting"},
		{"exit throw while quitting", quitting, true, crashEnd{ExitCode: 2}, "quitting"},
		{"windows shutting down", running, true, crashEnd{ExitCode: 1, ShuttingDown: true}, "clean"},
		{"unhandled exception", running, true, crashEnd{ExitCode: 0xC0000409, Exception: "0xC0000409 at 0x1"}, "crash"},
		{"unhandled exception at shutdown", running, true, crashEnd{ExitCode: 0xC0000005, ShuttingDown: true, Exception: "x"}, "crash"},
		{"unhandled exception while quitting", quitting, true, crashEnd{Exception: "x"}, "quitting"},
		{"no marker, killed", runMarker{}, false, crashEnd{ExitCode: 1}, "crash"},
	}
	for _, c := range cases {
		if got := crashVerdict(c.marker, c.have, c.end); got != c.want {
			t.Errorf("%s: got %s, want %s", c.name, got, c.want)
		}
	}
}

func TestFinishCrashWatchRecordsACrash(t *testing.T) {
	dir := t.TempDir()
	started := time.Date(2026, 12, 8, 7, 0, 0, 0, time.UTC)
	if err := writeRunMarker(dir, runMarker{PID: 45640, Version: "0.2.3", Started: started}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "pending-45640-1.dmp"), []byte("MDMP"), 0o600); err != nil {
		t.Fatal(err)
	}
	logs := captureLog(t)
	now := started.Add(2 * time.Hour)
	finishCrashWatch(dir, 45640, crashEnd{ExitCode: 0xC0000005, Exception: "0xC0000005 (STATUS_ACCESS_VIOLATION) at 0x7FF6", Dump: "pending-45640-1.dmp"}, now)

	if _, err := os.Stat(runMarkerPath(dir, 45640)); !os.IsNotExist(err) {
		t.Fatalf("run marker left: %v", err)
	}
	id := "crash-20261208-090000-45640"
	data, err := os.ReadFile(filepath.Join(dir, id+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var rec crashRecord
	if err := json.Unmarshal(data, &rec); err != nil {
		t.Fatal(err)
	}
	if rec.ID != id || rec.Version != "0.2.3" || rec.ExitText != "0xC0000005 (STATUS_ACCESS_VIOLATION)" || rec.Dump != id+".dmp" {
		t.Fatalf("record %+v", rec)
	}
	if _, err := os.Stat(filepath.Join(dir, id+".dmp")); err != nil {
		t.Fatalf("dump not renamed: %v", err)
	}
	line := logs.String()
	for _, want := range []string{"Qiao 0.2.3 (pid 45640) ended unexpectedly after 2h0m0s", "0xC0000005 (STATUS_ACCESS_VIOLATION)", "minidump " + id + ".dmp"} {
		if !strings.Contains(line, want) {
			t.Errorf("log %q lacks %q", line, want)
		}
	}
}

func TestFinishCrashWatchQuietOnCleanEnds(t *testing.T) {
	dir := t.TempDir()
	logs := captureLog(t)
	_ = writeRunMarker(dir, runMarker{PID: 5, Version: "0.2.3", Started: time.Now()})
	finishCrashWatch(dir, 5, crashEnd{ExitCode: 0}, time.Now())

	_ = writeRunMarker(dir, runMarker{PID: 6, Version: "0.2.3", Started: time.Now(), Quitting: true})
	_ = os.WriteFile(filepath.Join(dir, "pending-6-1.dmp"), []byte("MDMP"), 0o600)
	finishCrashWatch(dir, 6, crashEnd{ExitCode: 2, Exception: "x", Dump: "pending-6-1.dmp"}, time.Now())

	entries, _ := os.ReadDir(dir)
	if len(entries) != 0 {
		var names []string
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Fatalf("left behind %v", names)
	}
	out := logs.String()
	if strings.Contains(out, "pid 5") {
		t.Errorf("clean exit logged: %q", out)
	}
	if !strings.Contains(out, "(pid 6) ended badly while quitting") || strings.Contains(out, "unexpectedly") {
		t.Errorf("quitting end: %q", out)
	}
}

func TestMarkRunQuitting(t *testing.T) {
	t.Setenv("QIAO_LOG_DIR", t.TempDir())
	dir := crashDir()
	markRunQuitting(9) // no marker: nothing
	if _, err := os.Stat(runMarkerPath(dir, 9)); !os.IsNotExist(err) {
		t.Fatalf("marker made for a client with no watch")
	}
	_ = writeRunMarker(dir, runMarker{PID: 9, Version: "v"})
	markRunQuitting(9)
	m, ok := readRunMarker(dir, 9)
	if !ok || !m.Quitting || m.Version != "v" {
		t.Fatalf("marker %+v %v", m, ok)
	}
}

func TestPruneCrashRecords(t *testing.T) {
	dir := t.TempDir()
	write := func(name string) {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for _, id := range []string{"crash-20261201-100000-1", "crash-20261202-100000-2", "crash-20261203-100000-3", "crash-20261204-100000-4"} {
		write(id + ".json")
		write(id + ".dmp")
	}
	write("pending-9-1.dmp") // a dump being written right now: kept
	write("orphan.dmp")
	old := time.Now().Add(-time.Hour)
	_ = os.Chtimes(filepath.Join(dir, "orphan.dmp"), old, old)
	write("run-77.json")

	pruneCrashRecords(dir, 3)
	var names []string
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		names = append(names, e.Name())
	}
	got := strings.Join(names, " ")
	want := "crash-20261202-100000-2.dmp crash-20261202-100000-2.json crash-20261203-100000-3.dmp crash-20261203-100000-3.json crash-20261204-100000-4.dmp crash-20261204-100000-4.json pending-9-1.dmp run-77.json"
	if got != want {
		t.Fatalf("got  %s\nwant %s", got, want)
	}
}

func TestPruneRunMarkers(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []string{"run-1.json", "run-2.json"} {
		_ = os.WriteFile(filepath.Join(dir, n), []byte("{}"), 0o600)
	}
	old := time.Now().Add(-40 * 24 * time.Hour)
	_ = os.Chtimes(filepath.Join(dir, "run-1.json"), old, old)
	pruneRunMarkers(dir, time.Now())
	if _, err := os.Stat(filepath.Join(dir, "run-1.json")); !os.IsNotExist(err) {
		t.Errorf("stale marker kept")
	}
	if _, err := os.Stat(filepath.Join(dir, "run-2.json")); err != nil {
		t.Errorf("live marker removed")
	}
}

func TestExceptionText(t *testing.T) {
	if got := exceptionText(0xC0000409, 0x7FF61234); got != "0xC0000409 (STATUS_STACK_BUFFER_OVERRUN) at 0x7FF61234" {
		t.Fatal(got)
	}
	if got := exceptionText(0xE06D7363, 0x10); got != "0xE06D7363 at 0x10" {
		t.Fatal(got)
	}
}

func TestMarkAllRunsQuitting(t *testing.T) {
	t.Setenv("QIAO_LOG_DIR", t.TempDir())
	dir := crashDir()
	for _, pid := range []int{11, 12} {
		_ = writeRunMarker(dir, runMarker{PID: pid})
	}
	_ = os.WriteFile(filepath.Join(dir, "run-x.json"), []byte("{}"), 0o600)
	markAllRunsQuitting()
	for _, pid := range []int{11, 12} {
		if m, ok := readRunMarker(dir, pid); !ok || !m.Quitting {
			t.Errorf("pid %d: %+v %v", pid, m, ok)
		}
	}
}

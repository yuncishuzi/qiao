package app

// The crash watch: what a Qiao client that vanished leaves behind (user
// feedback 12-05, 12-07, 12-08: 「整壳无痕消失」 on Windows — no dsh exit
// line, no Go dump, no WER entry, no dmp).
//
// A client that crashes cannot write anything itself, and a Go crash only
// lands in qiao.log when the Go runtime sees it (SetCrashOutput, logfile.go).
// So the client starts a small second process (qiao.exe --crash-watch <pid>
// <dir>, crashwatch_windows.go) that waits for it to end:
//
//   - it records the exit code, so a vanish reads 0xC0000005 (a native
//     crash), 1 (ended by another program, e.g. Task Manager) or 2 (a Go
//     fatal error) instead of nothing;
//   - attached as a debugger, it writes a minidump (thread stacks and loaded
//     modules, no heap: no chat text, no keys) when an exception goes
//     unhandled — the native crashes that bypass Go and WER alike;
//   - an unexpected end becomes a crash record in <logs>/crash, which the
//     next launch offers to send (dsh-qiao-account's crash dialog).
//
// An end is expected when the client said it was quitting (run marker,
// markRunQuitting: Quit, an update restart, an uninstall ending it), when
// Windows is shutting down, or with exit code 0.

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	crashWatchArg = "--crash-watch"
	// crashWatchEnv: "off" starts no watch; "exit" watches the exit code only
	// (no debugger attached, no minidump).
	crashWatchEnv = "QIAO_CRASH_WATCH"
	// crashRecordsKept: crash records (with their dumps) kept at most.
	crashRecordsKept = 3
	// staleRunMarkerAge: a run marker this old belongs to a client whose
	// watch never finished (it was ended with the client, or Windows went
	// down).
	staleRunMarkerAge = 30 * 24 * time.Hour
)

// crashDir is where run markers, crash records and dumps go.
func crashDir() string { return filepath.Join(logDir(), "crash") }

// crashWatchMode reads QIAO_CRASH_WATCH: "off", "exit" or "" (full).
func crashWatchMode() string {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(crashWatchEnv))) {
	case "off", "0", "false":
		return "off"
	case "exit":
		return "exit"
	}
	return ""
}

// crashWatchArgs parses `qiao --crash-watch <pid> <dir> [exit]`.
func crashWatchArgs(args []string) (pid int, dir string, exitOnly bool, ok bool) {
	if len(args) < 4 || args[1] != crashWatchArg {
		return 0, "", false, false
	}
	pid, err := strconv.Atoi(args[2])
	if err != nil || pid <= 0 || strings.TrimSpace(args[3]) == "" {
		return 0, "", false, false
	}
	return pid, args[3], len(args) > 4 && args[4] == "exit", true
}

// runMarker is what a client says about itself to its watch.
type runMarker struct {
	PID      int       `json:"pid"`
	Version  string    `json:"version"`
	Started  time.Time `json:"started"`
	Quitting bool      `json:"quitting,omitempty"`
}

func runMarkerPath(dir string, pid int) string {
	return filepath.Join(dir, "run-"+strconv.Itoa(pid)+".json")
}

func writeRunMarker(dir string, m runMarker) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	data, err := json.Marshal(m)
	if err != nil {
		return err
	}
	path := runMarkerPath(dir, m.PID)
	// Two processes may write one marker at once (a client quitting and the
	// update ending it): each through its own temp file.
	tmp := path + "." + strconv.Itoa(os.Getpid()) + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func readRunMarker(dir string, pid int) (runMarker, bool) {
	data, err := os.ReadFile(runMarkerPath(dir, pid))
	if err != nil {
		return runMarker{}, false
	}
	var m runMarker
	if json.Unmarshal(data, &m) != nil || m.PID != pid {
		return runMarker{}, false
	}
	return m, true
}

// markRunQuitting tells the watch of client pid that its end is expected:
// called by the client itself when it quits, and by whoever ends another
// client (an update, an uninstall). No marker (no watch), nothing to do.
func markRunQuitting(pid int) {
	dir := crashDir()
	m, ok := readRunMarker(dir, pid)
	if !ok || m.Quitting {
		return
	}
	m.Quitting = true
	if err := writeRunMarker(dir, m); err != nil {
		log.Printf("crash watch: mark %d quitting: %v", pid, err)
	}
}

// markAllRunsQuitting marks every client with a watch as quitting: for an
// uninstall, which ends them all by name (taskkill) without asking.
func markAllRunsQuitting() {
	entries, err := os.ReadDir(crashDir())
	if err != nil {
		return
	}
	for _, e := range entries {
		raw, ok := strings.CutPrefix(e.Name(), "run-")
		if !ok {
			continue
		}
		if pid, err := strconv.Atoi(strings.TrimSuffix(raw, ".json")); err == nil && strings.HasSuffix(raw, ".json") {
			markRunQuitting(pid)
		}
	}
}

// crashRecord is one unexpected end, read by the next launch's crash dialog
// (dsh-qiao-account's GET /qiao-account/v1/crash). Field names are that
// endpoint's.
type crashRecord struct {
	ID        string    `json:"id"`
	PID       int       `json:"pid"`
	Version   string    `json:"version,omitempty"`
	Started   time.Time `json:"started,omitempty"`
	Ended     time.Time `json:"ended"`
	ExitCode  int64     `json:"exit_code"`
	ExitText  string    `json:"exit_text"`
	Exception string    `json:"exception,omitempty"` // "0xC0000005 at 0x7FF6…", from the debugger
	Dump      string    `json:"dump,omitempty"`      // file name next to the record
}

// crashEnd is what the watch saw.
type crashEnd struct {
	ExitCode     int64
	ShuttingDown bool
	Exception    string // set when an exception went unhandled
	Dump         string // dump file written for it, in the crash dir
}

// crashVerdict: "clean" (nothing to say), "quitting" (ended badly while
// quitting: logged, no dialog) or "crash".
func crashVerdict(marker runMarker, haveMarker bool, end crashEnd) string {
	if end.Exception != "" {
		if haveMarker && marker.Quitting {
			return "quitting"
		}
		return "crash"
	}
	if end.ExitCode == 0 {
		return "clean"
	}
	if haveMarker && marker.Quitting {
		return "quitting"
	}
	if end.ShuttingDown {
		return "clean"
	}
	return "crash"
}

var crashIDPattern = regexp.MustCompile(`^crash-\d{8}-\d{6}-\d+$`)

func crashRecordID(ended time.Time, pid int) string {
	return "crash-" + ended.Format("20060102-150405") + "-" + strconv.Itoa(pid)
}

// finishCrashWatch is the end of a watch: one qiao.log line for anything
// but a clean end, a crash record for a crash, the run marker gone.
func finishCrashWatch(dir string, pid int, end crashEnd, now time.Time) {
	marker, have := readRunMarker(dir, pid)
	_ = os.Remove(runMarkerPath(dir, pid))
	verdict := crashVerdict(marker, have, end)
	who := "Qiao"
	if marker.Version != "" {
		who += " " + marker.Version
	}
	ran := ""
	if have && !marker.Started.IsZero() {
		ran = " after " + roundedDuration(now.Sub(marker.Started))
	}
	code := exitCodeText(int(uint32(end.ExitCode)))
	switch verdict {
	case "clean":
		if end.Dump != "" {
			_ = os.Remove(filepath.Join(dir, end.Dump))
		}
		return
	case "quitting":
		log.Printf("crash watch: %s (pid %d) ended badly while quitting%s: exit code %s%s", who, pid, ran, code, exceptionNote(end))
		if end.Dump != "" {
			_ = os.Remove(filepath.Join(dir, end.Dump))
		}
		return
	}
	rec := crashRecord{
		ID:        crashRecordID(now, pid),
		PID:       pid,
		Version:   marker.Version,
		Started:   marker.Started,
		Ended:     now.UTC(),
		ExitCode:  end.ExitCode,
		ExitText:  code,
		Exception: end.Exception,
		Dump:      end.Dump,
	}
	if rec.Dump != "" {
		// The dump is named after the record it belongs to.
		named := rec.ID + ".dmp"
		if err := os.Rename(filepath.Join(dir, rec.Dump), filepath.Join(dir, named)); err == nil {
			rec.Dump = named
		}
	}
	dumpNote := ""
	if rec.Dump != "" {
		dumpNote = "; minidump " + rec.Dump
	}
	log.Printf("crash watch: %s (pid %d) ended unexpectedly%s: exit code %s%s%s", who, pid, ran, code, exceptionNote(end), dumpNote)
	if err := writeCrashRecord(dir, rec); err != nil {
		log.Printf("crash watch: record: %v", err)
	}
	pruneCrashRecords(dir, crashRecordsKept)
}

func exceptionNote(end crashEnd) string {
	if end.Exception == "" {
		return ""
	}
	return "; unhandled exception " + end.Exception
}

func writeCrashRecord(dir string, rec crashRecord) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(rec, "", "  ")
	if err != nil {
		return err
	}
	path := filepath.Join(dir, rec.ID+".json")
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// pruneCrashRecords keeps the newest `keep` records and drops dumps no
// record names (a watch that died while writing one).
func pruneCrashRecords(dir string, keep int) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	var ids []string
	named := map[string]bool{}
	for _, e := range entries {
		name := e.Name()
		if id, ok := strings.CutSuffix(name, ".json"); ok && crashIDPattern.MatchString(id) {
			ids = append(ids, id)
		}
	}
	// IDs sort by time (crash-YYYYMMDD-HHMMSS-pid).
	sort.Strings(ids)
	for i, id := range ids {
		if i < len(ids)-keep {
			_ = os.Remove(filepath.Join(dir, id+".json"))
			_ = os.Remove(filepath.Join(dir, id+".dmp"))
			_ = os.Remove(filepath.Join(dir, id+".sent")) // dsh-qiao-account: sent, log upload pending
			continue
		}
		named[id+".dmp"] = true
	}
	for _, e := range entries {
		name := e.Name()
		if strings.HasSuffix(name, ".dmp") && !named[name] {
			if info, err := e.Info(); err == nil && time.Since(info.ModTime()) > time.Minute {
				_ = os.Remove(filepath.Join(dir, name))
			}
		}
	}
}

// pruneRunMarkers drops run markers whose watch never finished.
func pruneRunMarkers(dir string, now time.Time) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		name := e.Name()
		if !strings.HasPrefix(name, "run-") {
			continue
		}
		if info, err := e.Info(); err == nil && now.Sub(info.ModTime()) > staleRunMarkerAge {
			_ = os.Remove(filepath.Join(dir, name))
		}
	}
}

// startCrashWatchForSelf writes this client's run marker and starts its
// watch. Called once the client is past the single-instance check (a second
// launch that hands over and exits needs no watch). It returns the function
// that marks the end as expected (app.OnShutdown).
func startCrashWatchForSelf() func() {
	mode := crashWatchMode()
	if mode == "off" || !crashWatchSupported {
		return func() {}
	}
	dir := crashDir()
	pruneRunMarkers(dir, time.Now())
	pruneCrashRecords(dir, crashRecordsKept)
	pid := os.Getpid()
	if err := writeRunMarker(dir, runMarker{PID: pid, Version: shellVersion(), Started: time.Now().UTC()}); err != nil {
		log.Printf("crash watch: %v", err)
		return func() {}
	}
	if err := startCrashWatch(pid, dir, mode == "exit"); err != nil {
		log.Printf("crash watch: start: %v", err)
		_ = os.Remove(runMarkerPath(dir, pid))
		return func() {}
	}
	return func() { markRunQuitting(pid) }
}

// useWatchLog points the package log of the watch process at qiao.log, next
// to the crash dir. No rotation and no 「starting」 lines: the file is the
// client's, and a new client may be writing to it already. Opened only once
// the client has ended: held open for hours it would keep an uninstall from
// deleting the folder and a new client from rotating the log.
func useWatchLog(dir string) {
	f, err := os.OpenFile(filepath.Join(filepath.Dir(dir), logFileName), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return
	}
	log.SetOutput(f)
}

// runCrashWatchProcess is the whole of a `qiao --crash-watch` process.
func runCrashWatchProcess(pid int, dir string, exitOnly bool) {
	log.SetOutput(io.Discard)
	end, err := watchClient(pid, dir, exitOnly)
	useWatchLog(dir)
	if err != nil {
		log.Printf("crash watch: pid %d: %v", pid, err)
		return
	}
	finishCrashWatch(dir, pid, end, time.Now())
}

// exceptionText: "0xC0000005 (STATUS_ACCESS_VIOLATION) at 0x7FF6…".
func exceptionText(code uint32, addr uintptr) string {
	text := fmt.Sprintf("0x%08X", code)
	if name, ok := ntStatusNames[code]; ok {
		text += " (" + name + ")"
	}
	return fmt.Sprintf("%s at 0x%X", text, addr)
}

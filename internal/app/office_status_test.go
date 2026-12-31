package app

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// officeStatusEnv points the status file at a temp dir and the component at a
// tree of its own, so these tests never touch the real one.
func officeStatusEnv(t *testing.T) (statusFile, root string) {
	t.Helper()
	dir := t.TempDir()
	statusFile = filepath.Join(dir, "office-status.json")
	root = filepath.Join(dir, "office")
	t.Setenv("QIAO_OFFICE_STATUS_FILE", statusFile)
	t.Setenv("QIAO_OFFICE_DIR", root)
	return statusFile, root
}

func TestRecordOfficeAttemptSaysWhatWentWrong(t *testing.T) {
	statusFile, root := officeStatusEnv(t)
	// A runtime with node next to it, so only the component decides.
	runtimeDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(runtimeDir, bundledNodeName()), []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	src := resolvedDSH{Kind: sourceCache, Path: runtimeDir}

	// Nothing installed and the download failed: the reason lands in the file
	// the extension page reads, with how far the install got.
	msg := recordOfficeAttempt(src, os.ErrDeadlineExceeded)
	if !strings.Contains(msg, "timeout") {
		t.Fatalf("msg = %q", msg)
	}
	var st officeStatus
	b, err := os.ReadFile(statusFile)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &st); err != nil {
		t.Fatal(err)
	}
	if st.Ready || !strings.Contains(st.Error, "timeout") || st.At == "" {
		t.Fatalf("status = %+v", st)
	}

	// Installed: ready, and the old reason is gone.
	writeOfficeTree(t, root, officeVersion)
	if msg := recordOfficeAttempt(src, nil); msg != "" {
		t.Fatalf("msg = %q after a good install", msg)
	}
	if got := readOfficeStatus(statusFile); !got.Ready || got.Error != "" {
		t.Fatalf("status = %+v", got)
	}
}

func TestRecordOfficeAttemptNamesTheSilentCases(t *testing.T) {
	statusFile, root := officeStatusEnv(t)
	writeOfficeTree(t, root, officeVersion)

	// A dsh that is not Qiao's own: no install attempt happens at all, and that
	// used to look exactly like "Office 组件没准备好".
	external := filepath.Join(t.TempDir(), "dsh.cmd")
	msg := recordOfficeAttempt(resolvedDSH{Kind: sourceManual, Path: external}, nil)
	if !strings.Contains(msg, "外部的 dsh") || !strings.Contains(msg, external) {
		t.Fatalf("msg = %q", msg)
	}
	got := readOfficeStatus(statusFile)
	if got.Ready || got.External != external || !strings.Contains(got.Error, external) {
		t.Fatalf("status = %+v", got)
	}
	// A retry in that mode changes nothing (nothing to install) and must not
	// wipe the explanation.
	officeLaunchMu.Lock()
	savedLaunch := officeLaunch
	officeLaunch = &resolvedDSH{Kind: sourceManual, Path: external}
	officeLaunchMu.Unlock()
	t.Cleanup(func() {
		officeLaunchMu.Lock()
		officeLaunch = savedLaunch
		officeLaunchMu.Unlock()
	})
	retryOfficeInstall()
	if again := readOfficeStatus(statusFile); again.External != external || again.Ready {
		t.Fatalf("retry status = %+v", again)
	}

	// A runtime without node: installed, but the skills cannot run.
	msg = recordOfficeAttempt(resolvedDSH{Kind: sourceCache, Path: t.TempDir()}, nil)
	if !strings.Contains(msg, bundledNodeName()) {
		t.Fatalf("msg = %q", msg)
	}

	// A build with no download address says so instead of saying nothing.
	t.Setenv("QIAO_OFFICE_BASE_URL", "")
	saved := RuntimeBaseURL
	RuntimeBaseURL = ""
	t.Cleanup(func() { RuntimeBaseURL = saved })
	_ = os.RemoveAll(root)
	msg = recordOfficeAttempt(resolvedDSH{Kind: sourceCache, Path: t.TempDir()}, nil)
	if !strings.Contains(msg, "下载不了") {
		t.Fatalf("msg = %q", msg)
	}
}

func TestOfficeReadyFollowsOfficeEnv(t *testing.T) {
	_, root := officeStatusEnv(t)
	writeOfficeTree(t, root, officeVersion)
	runtimeDir := t.TempDir()

	src := resolvedDSH{Kind: sourceCache, Path: runtimeDir}
	if err := officeEnv(src); err != nil && officeReady(src) == nil {
		t.Fatal("officeReady disagrees with officeEnv")
	}
	if officeReady(src) == nil {
		t.Fatal("ready without node in the runtime")
	}
	if err := os.WriteFile(filepath.Join(runtimeDir, bundledNodeName()), []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := officeReady(src); err != nil {
		t.Fatalf("ready = %v", err)
	}
	if env := officeEnv(src); len(env) == 0 || !strings.Contains(strings.Join(env, " "), "DSH_BUNDLED_PRIMARY_RUNTIME="+filepath.Join(root, "primary-runtime")) {
		t.Fatalf("officeEnv = %v", env)
	}
}

func TestRetryOfficeWithoutALaunchSaysSo(t *testing.T) {
	statusFile, _ := officeStatusEnv(t)
	officeLaunchMu.Lock()
	saved := officeLaunch
	officeLaunch = nil
	officeLaunchMu.Unlock()
	t.Cleanup(func() {
		officeLaunchMu.Lock()
		officeLaunch = saved
		officeLaunchMu.Unlock()
	})
	retryOfficeInstall()
	if got := readOfficeStatus(statusFile); got.Ready || !strings.Contains(got.Error, "重启 Qiao") {
		t.Fatalf("status = %+v", got)
	}
}

func TestLogFileKeepsWhatWentWrong(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("QIAO_LOG_DIR", dir)
	saved := log.Writer()
	t.Cleanup(func() { log.SetOutput(saved) })

	startLogFile()
	log.Printf("office component: %s", "下载中断（下到 4096/54525952 字节）")

	b, err := os.ReadFile(filepath.Join(dir, logFileName))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), "office component: 下载中断") {
		t.Fatalf("log = %q", string(b))
	}
}

func TestLogFileRotatesWhenItGrows(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("QIAO_LOG_DIR", dir)
	path := filepath.Join(dir, logFileName)
	if err := os.WriteFile(path, make([]byte, logMaxBytes+1), 0o644); err != nil {
		t.Fatal(err)
	}
	w := openLogFile()
	if w == nil {
		t.Fatal("no log file")
	}
	if f, ok := w.(*os.File); ok {
		_ = f.Close()
	}
	if _, err := os.Stat(filepath.Join(dir, "qiao.1.log")); err != nil {
		t.Fatalf("the previous log was not kept: %v", err)
	}
	if fi, err := os.Stat(path); err != nil || fi.Size() != 0 {
		t.Fatalf("the new log is not empty: %v %v", fi, err)
	}
}

// Only a real failed attempt belongs on the prep screen: the cases ensureOffice
// skips on purpose (dev build with no download address, a dsh that is not
// Qiao's own) must not turn into an error card on every dev start.
func TestPrepareOfficeReportsOnlyRealFailures(t *testing.T) {
	officeStatusEnv(t)
	var reported []PrepProgress
	d := &DSH{config: DSHConfig{OnPrep: func(p PrepProgress) { reported = append(reported, p) }}}

	// A dsh that is not Qiao's own: nothing is attempted, nothing is reported.
	d.prepareOffice(context.Background(), resolvedDSH{Kind: sourcePath, Path: t.TempDir()})
	for _, p := range reported {
		if p.Stage == "error" {
			t.Fatalf("a skipped install was reported as an error: %+v", p)
		}
	}

	// A real attempt that fails does show up there (the only place a Windows
	// build can show it).
	stage := t.TempDir()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "gone", http.StatusInternalServerError)
	}))
	defer srv.Close()
	t.Setenv("QIAO_OFFICE_BASE_URL", srv.URL)
	saved := RuntimeBaseURL
	RuntimeBaseURL = "https://kb.example/qiao-runtime/-/releases/download"
	t.Cleanup(func() { RuntimeBaseURL = saved })
	runtimeDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(runtimeDir, bundledNodeName()), []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = stage
	reported = nil
	d.prepareOffice(context.Background(), resolvedDSH{Kind: sourceCache, Path: runtimeDir})
	last := reported[len(reported)-1]
	if last.Stage != "error" || !strings.Contains(last.Message, "office-runtime-") {
		t.Fatalf("reported = %+v", reported)
	}
}

func TestRetryWhileAnInstallRunsIsSkipped(t *testing.T) {
	statusFile, _ := officeStatusEnv(t)
	officeLaunchMu.Lock()
	saved := officeLaunch
	officeLaunch = &resolvedDSH{Kind: sourceCache, Path: t.TempDir()}
	officeLaunchMu.Unlock()
	t.Cleanup(func() {
		officeLaunchMu.Lock()
		officeLaunch = saved
		officeLaunchMu.Unlock()
	})

	// Somebody else (the launch-time install) holds the lock: no second install
	// unpacks into the same office.tmp.
	officeInstallMu.Lock()
	retryOfficeInstall()
	officeInstallMu.Unlock()
	if _, err := os.Stat(statusFile); err == nil {
		t.Fatal("a skipped retry still wrote a status")
	}
}

// A start runs ensureCommand twice (Start, then the launch loop): the Office
// attempt, its log line and its prep error must appear once, not twice.
func TestPrepareOfficeRunsOncePerStart(t *testing.T) {
	officeStatusEnv(t)
	var errors []string
	d := &DSH{config: DSHConfig{OnPrep: func(p PrepProgress) {
		if p.Stage == "error" {
			errors = append(errors, p.Message)
		}
	}}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "gone", http.StatusInternalServerError)
	}))
	defer srv.Close()
	t.Setenv("QIAO_OFFICE_BASE_URL", srv.URL)
	saved := RuntimeBaseURL
	RuntimeBaseURL = "https://kb.example/qiao-runtime/-/releases/download"
	t.Cleanup(func() { RuntimeBaseURL = saved })
	runtimeDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(runtimeDir, bundledNodeName()), []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	src := resolvedDSH{Kind: sourceCache, Path: runtimeDir}
	d.prepareOffice(context.Background(), src)
	d.prepareOffice(context.Background(), src)
	if len(errors) != 1 {
		t.Fatalf("reported %d errors for one start: %v", len(errors), errors)
	}
	// A different dsh (the user pointed DSH_EXE somewhere else): try again.
	d.prepareOffice(context.Background(), resolvedDSH{Kind: sourceManual, Path: filepath.Join(t.TempDir(), "dsh.cmd")})
	if len(errors) != 1 {
		t.Fatalf("a mode that installs nothing reported an error: %v", errors)
	}
}

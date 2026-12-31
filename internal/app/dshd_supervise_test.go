//go:build unix

package app

import (
	"context"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeDSHScript writes a /bin/sh dsh for the supervisor tests. Each launch
// counts itself in <dir>/runs and then runs body with $n set to its number
// (1, 2, …). readyLine is what a dsh that came up prints.
func fakeDSHScript(t *testing.T, body string) (argv []string, runs func() int) {
	t.Helper()
	dir := t.TempDir()
	counter := filepath.Join(dir, "runs")
	script := filepath.Join(dir, "dsh.sh")
	src := "#!/bin/sh\n" +
		"n=$(( $(cat " + counter + " 2>/dev/null || echo 0) + 1 ))\n" +
		"echo $n > " + counter + "\n" +
		body + "\n"
	if err := os.WriteFile(script, []byte(src), 0o755); err != nil {
		t.Fatal(err)
	}
	return []string{"/bin/sh", script}, func() int {
		b, _ := os.ReadFile(counter)
		n, _ := strconv.Atoi(strings.TrimSpace(string(b)))
		return n
	}
}

const readyLine = `echo "dsh web: http://127.0.0.1:1/?token=t$n"`

// superviseEnv keeps a supervisor test off the real machine (dsh home,
// Office status, bsk) and makes its restarts quick.
func superviseEnv(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("DSH_EXE", "")
	isolateLookPath(t)
	prev := [...]time.Duration{restartDelay, readyRestartDelay, readyRestartMaxDelay, dshWaitDelay}
	restartDelay, readyRestartDelay, readyRestartMaxDelay = time.Millisecond, time.Millisecond, 4*time.Millisecond
	t.Cleanup(func() {
		restartDelay, readyRestartDelay, readyRestartMaxDelay, dshWaitDelay = prev[0], prev[1], prev[2], prev[3]
	})
	return filepath.Join(home, "dsh-home")
}

type prepLog struct {
	mu     sync.Mutex
	stages []PrepProgress
}

func (p *prepLog) add(pp PrepProgress) {
	p.mu.Lock()
	p.stages = append(p.stages, pp)
	p.mu.Unlock()
}

func (p *prepLog) last() PrepProgress {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.stages) == 0 {
		return PrepProgress{}
	}
	return p.stages[len(p.stages)-1]
}

// runSupervisor starts d.Start in the background; the returned channel gets
// its result.
func runSupervisor(t *testing.T, d *DSH) <-chan error {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	finished := make(chan struct{})
	go func() {
		done <- d.Start(ctx)
		close(finished)
	}()
	t.Cleanup(func() {
		d.Close()
		cancel()
		select {
		case <-finished:
		case <-time.After(10 * time.Second):
			t.Error("Start did not return after Close")
		}
	})
	return done
}

func waitReady(t *testing.T, ready <-chan string, n int) {
	t.Helper()
	for i := 0; i < n; i++ {
		select {
		case <-ready:
		case <-time.After(10 * time.Second):
			t.Fatalf("dsh came up %d times, want %d: the supervisor did not start it again", i, n)
		}
	}
}

// A dsh that came up and then died (killed from outside, crashed) is
// started again, every time.
func TestDSHRestartsAfterReadyExit(t *testing.T) {
	home := superviseEnv(t)
	argv, runs := fakeDSHScript(t, readyLine+`
if [ "$n" -le 2 ]; then exit 1; fi
exec sleep 60`)
	ready := make(chan string, 8)
	d := NewDSH(DSHConfig{Command: argv, Home: home}, func(url string) { ready <- url })
	done := runSupervisor(t, d)
	waitReady(t, ready, 3)
	if got := runs(); got != 3 {
		t.Fatalf("launches = %d, want 3", got)
	}
	d.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Start after Close = %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Start did not return after Close")
	}
}

// A dsh that keeps dying after it came up gets the recover card, not an
// endless loop of restarts and not silence.
func TestDSHReadyCrashLoopShowsRecover(t *testing.T) {
	home := superviseEnv(t)
	argv, runs := fakeDSHScript(t, readyLine+"\nexit 1")
	var prep prepLog
	d := NewDSH(DSHConfig{Command: argv, Home: home, OnPrep: prep.add}, nil)
	done := runSupervisor(t, d)
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("Start returned nil, want the give-up error")
		}
	case <-time.After(20 * time.Second):
		t.Fatal("the supervisor kept restarting a dsh that dies every time")
	}
	if got := runs(); got != maxReadyCrashes {
		t.Fatalf("launches = %d, want %d", got, maxReadyCrashes)
	}
	if st := prep.last().Stage; st != prepRecoverStage {
		t.Fatalf("last prep stage = %q, want %q", st, prepRecoverStage)
	}
}

// Launches that never came up count from the last one that did: earlier
// failures before a good start do not cut the next round short. The old
// count ran over the whole run, so one failed start after five launches gave
// up at once.
func TestDSHFailureCountResetsAfterReady(t *testing.T) {
	home := superviseEnv(t)
	// Launches 1–4 fail, 5 comes up and dies, 6–9 fail, 10 comes up and stays.
	argv, runs := fakeDSHScript(t, `
case $n in
5) `+readyLine+`; exit 1 ;;
10) `+readyLine+`; exec sleep 60 ;;
*) exit 1 ;;
esac`)
	ready := make(chan string, 4)
	d := NewDSH(DSHConfig{Command: argv, Home: home}, func(url string) { ready <- url })
	done := runSupervisor(t, d)
	waitReady(t, ready, 2)
	if got := runs(); got != 10 {
		t.Fatalf("launches = %d, want 10", got)
	}
	select {
	case err := <-done:
		t.Fatalf("supervisor stopped: %v", err)
	default:
	}
}

// Five failed starts in a row still end in the recover card.
func TestDSHFailedStartsShowRecover(t *testing.T) {
	home := superviseEnv(t)
	argv, runs := fakeDSHScript(t, "exit 1")
	var prep prepLog
	d := NewDSH(DSHConfig{Command: argv, Home: home, OnPrep: prep.add}, nil)
	done := runSupervisor(t, d)
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("Start returned nil")
		}
	case <-time.After(20 * time.Second):
		t.Fatal("no give-up")
	}
	if got := runs(); got != maxRestarts+1 {
		t.Fatalf("launches = %d, want %d", got, maxRestarts+1)
	}
	if st := prep.last().Stage; st != prepRecoverStage {
		t.Fatalf("last prep stage = %q, want %q", st, prepRecoverStage)
	}
}

// A start that cannot be made at all says so on the prep page.
func TestDSHSpawnFailureShowsError(t *testing.T) {
	home := superviseEnv(t)
	var prep prepLog
	d := NewDSH(DSHConfig{Command: []string{filepath.Join(t.TempDir(), "no-such-dsh")}, Home: home, OnPrep: prep.add}, nil)
	done := runSupervisor(t, d)
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("Start returned nil")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("Start did not return")
	}
	if p := prep.last(); p.Stage != "error" || p.Message == "" {
		t.Fatalf("last prep = %+v, want an error", p)
	}
}

// A child that inherited dsh's output and outlives it does not hold the
// restart up (exec.Cmd.WaitDelay).
func TestDSHRestartNotHeldByOutputHolder(t *testing.T) {
	home := superviseEnv(t)
	dshWaitDelay = 100 * time.Millisecond
	argv, _ := fakeDSHScript(t, readyLine+`
if [ "$n" -eq 1 ]; then sleep 30 & exit 1; fi
exec sleep 60`)
	ready := make(chan string, 4)
	d := NewDSH(DSHConfig{Command: argv, Home: home}, func(url string) { ready <- url })
	runSupervisor(t, d)
	waitReady(t, ready, 2)
}

// An output line longer than the scan buffer neither ends the reading (dsh
// would block on its next write and Wait with it) nor hides what follows.
func TestDSHLongOutputLine(t *testing.T) {
	home := superviseEnv(t)
	argv, _ := fakeDSHScript(t, `head -c 200000 /dev/zero | tr '\0' x; echo
`+readyLine+`
exec sleep 60`)
	ready := make(chan string, 2)
	d := NewDSH(DSHConfig{Command: argv, Home: home}, func(url string) { ready <- url })
	runSupervisor(t, d)
	waitReady(t, ready, 1)
}

func TestScanDSHLinesSplitsLongLines(t *testing.T) {
	long := []byte(strings.Repeat("x", dshLineMax))
	adv, tok, err := scanDSHLines(long, false)
	if err != nil || adv != dshLineMax || len(tok) != dshLineMax {
		t.Fatalf("full buffer: adv=%d tok=%d err=%v", adv, len(tok), err)
	}
	adv, tok, err = scanDSHLines([]byte("ab\ncd"), false)
	if err != nil || adv != 3 || string(tok) != "ab" {
		t.Fatalf("short line: adv=%d tok=%q err=%v", adv, tok, err)
	}
	adv, tok, err = scanDSHLines([]byte("partial"), false)
	if err != nil || adv != 0 || tok != nil {
		t.Fatalf("partial line: adv=%d tok=%q err=%v", adv, tok, err)
	}
}

func TestReadyBackoff(t *testing.T) {
	prev := [...]time.Duration{readyRestartDelay, readyRestartMaxDelay}
	t.Cleanup(func() { readyRestartDelay, readyRestartMaxDelay = prev[0], prev[1] })
	readyRestartDelay, readyRestartMaxDelay = time.Second, 16*time.Second
	for n, want := range map[int]time.Duration{1: time.Second, 2: 2 * time.Second, 3: 4 * time.Second, 5: 16 * time.Second, 9: 16 * time.Second} {
		if got := readyBackoff(n); got != want {
			t.Errorf("readyBackoff(%d) = %s, want %s", n, got, want)
		}
	}
	now := time.Now()
	kept := recentCrashes([]time.Time{now.Add(-readyCrashWindow - time.Second), now.Add(-time.Minute), now}, now)
	if len(kept) != 2 {
		t.Fatalf("recentCrashes kept %d, want 2", len(kept))
	}
}

// A dsh that came up with the pack and died with the startup hook in its
// stack: the rest of this run goes without the pack, but the pack is neither
// suspected nor marked bad (every module error passes through the hook).
func TestNotePackOutcomeHookCrashAfterReady(t *testing.T) {
	root := usePackDirs(t)
	packTestTree(t, root)
	d := &DSH{}
	d.packUsed = "id-1"
	d.notePackOutcome(true, []string{"Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'x'", "    at load (file:///C:/Users/x/AppData/Local/Programs/Qiao/startup-hook.mjs:130:20)"})
	if !d.packOff || d.packSuspect != "" {
		t.Fatalf("after a hook crash: off=%v suspect=%q, want off and no suspect", d.packOff, d.packSuspect)
	}
	d.packUsed = ""
	d.notePackOutcome(true, nil)
	if _, err := os.Stat(startupPackBadPath()); err == nil {
		t.Fatal("pack marked bad after a crash through the hook")
	}

	// An exit with nothing of the hook in it leaves the pack on.
	d = &DSH{}
	d.packUsed = "id-2"
	d.notePackOutcome(true, []string{"dsh web: http://127.0.0.1:1/?…", "qiao-startup-pack: loads 1/1 hit"})
	if d.packOff {
		t.Fatal("pack turned off by an exit that did not involve the hook")
	}
}

// Restarts Qiao asks for itself (recover, restore: killCurrent) are not
// crashes: as many as asked, and no recover card.
func TestDSHAskedRestartsAreNotCrashes(t *testing.T) {
	home := superviseEnv(t)
	argv, runs := fakeDSHScript(t, readyLine+"\nexec sleep 60")
	ready := make(chan string, 16)
	var prep prepLog
	d := NewDSH(DSHConfig{Command: argv, Home: home, OnPrep: prep.add}, func(url string) { ready <- url })
	done := runSupervisor(t, d)
	waitReady(t, ready, 1)
	for i := 0; i < maxReadyCrashes+2; i++ {
		d.killCurrent()
		waitReady(t, ready, 1)
	}
	if got, want := runs(), maxReadyCrashes+3; got != want {
		t.Fatalf("launches = %d, want %d", got, want)
	}
	select {
	case err := <-done:
		t.Fatalf("supervisor stopped: %v", err)
	default:
	}
	if st := prep.last().Stage; st == prepRecoverStage {
		t.Fatal("recover card after restarts Qiao asked for")
	}
}

// Close during the wait before a restart ends the supervisor at once, not
// when the wait is over (a sign-in right after a sign-out was refused while
// the old loop still counted as running).
func TestDSHCloseCutsBackoffShort(t *testing.T) {
	home := superviseEnv(t)
	readyRestartDelay, readyRestartMaxDelay = time.Minute, time.Minute
	argv, runs := fakeDSHScript(t, readyLine+"\nexit 1")
	ready := make(chan string, 4)
	d := NewDSH(DSHConfig{Command: argv, Home: home}, func(url string) { ready <- url })
	done := runSupervisor(t, d)
	waitReady(t, ready, 1)
	time.Sleep(100 * time.Millisecond) // into the minute-long wait
	began := time.Now()
	d.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Start = %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Close did not end the wait before the restart")
	}
	if took := time.Since(began); took > 2*time.Second {
		t.Fatalf("Start returned %s after Close", took)
	}
	if got := runs(); got != 1 {
		t.Fatalf("launches = %d, want 1", got)
	}
}

// killCurrent during that wait starts dsh again at once.
func TestDSHKillCurrentCutsBackoffShort(t *testing.T) {
	home := superviseEnv(t)
	readyRestartDelay, readyRestartMaxDelay = time.Minute, time.Minute
	argv, _ := fakeDSHScript(t, readyLine+`
if [ "$n" -eq 1 ]; then exit 1; fi
exec sleep 60`)
	ready := make(chan string, 4)
	d := NewDSH(DSHConfig{Command: argv, Home: home}, func(url string) { ready <- url })
	runSupervisor(t, d)
	waitReady(t, ready, 1)
	time.Sleep(100 * time.Millisecond)
	d.killCurrent()
	select {
	case <-ready:
	case <-time.After(5 * time.Second):
		t.Fatal("killCurrent did not end the wait before the restart")
	}
}

func TestNoteOutputCapsTailEntries(t *testing.T) {
	d := &DSH{}
	d.noteOutput(strings.Repeat("x", 3*dshTailLineMax))
	if got := len(d.tail[0]); got > dshTailLineMax+len("…") {
		t.Fatalf("tail entry is %d bytes", got)
	}
}

// Switching workspace (and sign-out) is Close, then Start again on the same
// supervisor: the stop is no failure, so the prep page gets neither an error
// nor the recover card, the log only "dsh stopped", and the next dsh comes up.
func TestDSHSwitchStopIsNoError(t *testing.T) {
	home := superviseEnv(t)
	argv, runs := fakeDSHScript(t, readyLine+"\nexec sleep 60")
	ready := make(chan string, 4)
	var prep prepLog
	d := NewDSH(DSHConfig{Command: argv, Home: home, OnPrep: prep.add}, func(url string) { ready <- url })
	var logged strings.Builder
	var logMu sync.Mutex
	prevOut := log.Writer()
	log.SetOutput(writerFunc(func(b []byte) (int, error) {
		logMu.Lock()
		defer logMu.Unlock()
		return logged.Write(b)
	}))
	t.Cleanup(func() { log.SetOutput(prevOut) })

	for round := 1; round <= 2; round++ {
		done := make(chan error, 1)
		go func() { done <- d.Start(context.Background()) }()
		waitReady(t, ready, 1)
		d.Close()
		select {
		case err := <-done:
			if err != nil {
				t.Fatalf("round %d: Start after Close = %v", round, err)
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("round %d: Start did not return after Close", round)
		}
	}
	if got := runs(); got != 2 {
		t.Fatalf("launches = %d, want 2", got)
	}
	prep.mu.Lock()
	for _, p := range prep.stages {
		if p.Stage == "error" || p.Stage == prepRecoverStage {
			t.Errorf("prep page got %q (%s) for a stop Qiao asked for", p.Stage, p.Message)
		}
	}
	prep.mu.Unlock()
	logMu.Lock()
	out := logged.String()
	logMu.Unlock()
	for _, noisy := range []string{"dsh exited with error", "dsh exit:"} {
		if strings.Contains(out, noisy) {
			t.Errorf("log has %q for a stop Qiao asked for:\n%s", noisy, out)
		}
	}
	if !strings.Contains(out, "dsh stopped") {
		t.Errorf("log lacks \"dsh stopped\":\n%s", out)
	}
}

// Whatever a closed supervisor still reports on its way out stays off the
// prep page as an error or recover card; progress still goes through.
func TestDSHClosedReportsNoError(t *testing.T) {
	var prep prepLog
	d := NewDSH(DSHConfig{OnPrep: prep.add}, nil)
	d.Close()
	d.report(PrepProgress{Stage: "error", Message: "x"})
	d.report(PrepProgress{Stage: prepRecoverStage})
	if got := prep.last().Stage; got != "" {
		t.Fatalf("closed supervisor reported %q", got)
	}
	d.report(prepStartProgress())
	if got := prep.last().Stage; got != "start" {
		t.Fatalf("start progress = %q, want start", got)
	}
}

type writerFunc func([]byte) (int, error)

func (f writerFunc) Write(b []byte) (int, error) { return f(b) }

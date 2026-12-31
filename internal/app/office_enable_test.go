package app

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestOfficeRestartDecision(t *testing.T) {
	idle := officeIdleGrace + time.Second
	base := officeRestartFacts{installed: true, running: true, idleFor: idle}
	cases := []struct {
		name string
		mod  func(*officeRestartFacts)
		want officeRestartAction
		why  string
	}{
		{"installed, not loaded, idle: restart", func(*officeRestartFacts) {}, officeRestartNow, ""},
		{"not installed", func(f *officeRestartFacts) { f.installed = false }, officeRestartNone, ""},
		{"already loaded", func(f *officeRestartFacts) { f.loaded = true }, officeRestartNone, ""},
		{"no dsh up", func(f *officeRestartFacts) { f.running = false }, officeRestartNone, ""},
		{"a turn runs", func(f *officeRestartFacts) { f.busy = true }, officeRestartWait, "busy"},
		{"busy check failed counts as busy", func(f *officeRestartFacts) { f.busyErr = errors.New("503") }, officeRestartWait, "busy"},
		{"the user asked, but a turn runs", func(f *officeRestartFacts) { f.asked, f.busy = true, true }, officeRestartWait, "busy"},
		{"user typing", func(f *officeRestartFacts) { f.idleFor = 2 * time.Second }, officeRestartWait, "active"},
		{"user typing but asked", func(f *officeRestartFacts) { f.idleFor, f.asked = 0, true }, officeRestartNow, ""},
	}
	for _, c := range cases {
		f := base
		c.mod(&f)
		got, why := officeRestartDecision(f)
		if got != c.want || why != c.why {
			t.Errorf("%s: got %v %q, want %v %q", c.name, got, why, c.want, c.why)
		}
	}
}

// The waiter: an install landing while a turn runs restarts dsh only once the
// turn is over and the window has been quiet for the grace period; a click
// on 立即启用 skips the grace, never the turn.
func TestOfficeEnablerWaitsForIdle(t *testing.T) {
	officeStatusEnv(t)
	now := time.Unix(1_000_000, 0)
	var clock atomic.Int64
	clock.Store(now.UnixNano())
	var busy atomic.Bool
	busy.Store(true)
	restarts := make(chan struct{}, 4)
	var loaded atomic.Bool
	e := &officeEnabler{wake: make(chan bool, 1)}
	deps := officeEnableDeps{
		installed: func() bool { return true },
		loaded:    loaded.Load,
		running:   func() bool { return true },
		busy:      func(context.Context) (bool, error) { return busy.Load(), nil },
		restart:   func() { loaded.Store(true); restarts <- struct{}{} },
		poll:      5 * time.Millisecond,
		now:       func() time.Time { return time.Unix(0, clock.Load()) },
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go e.run(ctx, deps)
	for !e.started.Load() {
		time.Sleep(time.Millisecond)
	}
	e.noteActive(now)
	e.poke(false)
	expectNone := func(what string) {
		t.Helper()
		select {
		case <-restarts:
			t.Fatalf("restarted %s", what)
		case <-time.After(40 * time.Millisecond):
		}
	}
	expectNone("during a turn")
	busy.Store(false)
	expectNone("while the user was typing")
	clock.Store(now.Add(officeIdleGrace).UnixNano())
	select {
	case <-restarts:
	case <-time.After(2 * time.Second):
		t.Fatal("no restart once idle")
	}
	if st := readOfficeStatus(officeStatusFile()); !st.Ready || st.Waiting != "" {
		t.Fatalf("status after the restart = %+v", st)
	}
	// Loaded now: a later poke does nothing.
	e.poke(true)
	expectNone("with Office loaded")

	// Asked while a turn runs: waits, says why, then restarts at once
	// (no grace) when the turn ends, even with the user active.
	loaded.Store(false)
	busy.Store(true)
	e.noteActive(time.Unix(0, clock.Load()))
	e.poke(true)
	expectNone("during a turn although asked")
	if st := readOfficeStatus(officeStatusFile()); st.Waiting != "busy" {
		t.Fatalf("status while waiting = %+v", st)
	}
	busy.Store(false)
	select {
	case <-restarts:
	case <-time.After(2 * time.Second):
		t.Fatal("asked, turn over, no restart")
	}
}

// poke before run (tests, external dsh) does not block, and an ask is not
// lost behind a plain poke.
func TestOfficeEnablerPoke(t *testing.T) {
	e := &officeEnabler{wake: make(chan bool, 1)}
	e.poke(true) // not started: dropped
	select {
	case <-e.wake:
		t.Fatal("poked before start")
	default:
	}
	e.started.Store(true)
	e.poke(false)
	e.poke(true)
	if asked := <-e.wake; !asked {
		t.Fatal("the ask was lost")
	}
}

// What the page reads, per stage: queued/installing (no error), installed
// (ready), failed (reason). A retry with the component already on disk
// records "installed" rather than doing nothing.
func TestOfficeStatusStates(t *testing.T) {
	statusFile, root := officeStatusEnv(t)
	runtimeDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(runtimeDir, bundledNodeName()), []byte("x"), 0o755); err != nil {
		t.Fatal(err)
	}
	src := resolvedDSH{Kind: sourceCache, Path: runtimeDir}

	writeOfficeStatus(officeStatus{Installing: true})
	if st := readOfficeStatus(statusFile); !st.Installing || st.Ready || st.Error != "" {
		t.Fatalf("installing = %+v", st)
	}
	recordOfficeAttempt(src, errors.New("下载中断"))
	if st := readOfficeStatus(statusFile); st.Installing || st.Ready || st.Error == "" {
		t.Fatalf("failed = %+v", st)
	}

	writeOfficeTree(t, root, officeVersion)
	officeLaunchMu.Lock()
	saved := officeLaunch
	officeLaunch = &src
	officeLaunchMu.Unlock()
	t.Cleanup(func() {
		officeLaunchMu.Lock()
		officeLaunch = saved
		officeLaunchMu.Unlock()
	})
	retryOfficeInstall()
	if st := readOfficeStatus(statusFile); !st.Ready || st.Installing || st.Error != "" {
		t.Fatalf("retry with Office on disk = %+v", st)
	}
	if !envHasOffice(officeEnv(src)) {
		t.Fatal("officeEnv without the Office rows")
	}
	if envHasOffice([]string{"PATH=/bin"}) {
		t.Fatal("envHasOffice without the rows")
	}
}

// The wait began before the user clicked 启用 (12-14 preview): the reason was
// already "busy" when they asked, and the card must still learn why it waits.
func TestOfficeEnablerAskedDuringAnOngoingWait(t *testing.T) {
	officeStatusEnv(t)
	var busy atomic.Bool
	busy.Store(true)
	e := &officeEnabler{wake: make(chan bool, 1)}
	deps := officeEnableDeps{
		installed: func() bool { return true },
		loaded:    func() bool { return false },
		running:   func() bool { return true },
		busy:      func(context.Context) (bool, error) { return busy.Load(), nil },
		restart:   func() {},
		poll:      5 * time.Millisecond,
		now:       time.Now,
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go e.run(ctx, deps)
	for !e.started.Load() {
		time.Sleep(time.Millisecond)
	}
	writeOfficeStatus(officeStatus{Ready: true})
	e.poke(false)
	time.Sleep(30 * time.Millisecond)
	if st := readOfficeStatus(officeStatusFile()); st.Waiting != "" {
		t.Fatalf("waiting shown before anyone asked: %+v", st)
	}
	e.poke(true)
	deadline := time.Now().Add(2 * time.Second)
	for readOfficeStatus(officeStatusFile()).Waiting != "busy" {
		if time.Now().After(deadline) {
			t.Fatalf("asked during the wait, status = %+v", readOfficeStatus(officeStatusFile()))
		}
		time.Sleep(5 * time.Millisecond)
	}
}

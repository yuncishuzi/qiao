package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

type fakeBotLockProcs struct {
	mu       sync.Mutex
	running  bool
	dsh      bool
	exitsIn  int // alive() answers before the process is gone; -1 never
	killable bool
	ended    bool
	askedAt  time.Time
}

func (f *fakeBotLockProcs) alive(int) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.running {
		return false
	}
	if f.exitsIn == 0 {
		f.running = false
		return false
	}
	if f.exitsIn > 0 {
		f.exitsIn--
	}
	return true
}

func (f *fakeBotLockProcs) isDSH(_ int, at time.Time) bool {
	f.askedAt = at
	return f.dsh
}

func (f *fakeBotLockProcs) end(int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ended = true
	if f.killable {
		f.running = false
	}
}

func writeBotLock(t *testing.T, v any) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "bot", "state.lock")
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(v)
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func lockGone(t *testing.T, path string) bool {
	t.Helper()
	_, err := os.Stat(path)
	return os.IsNotExist(err)
}

func TestFreeBotLock(t *testing.T) {
	since := time.Now().Add(-time.Minute).UnixMilli()
	lock := map[string]any{"pid": 4242, "host": "Mac", "token": "t", "since": since}
	cases := []struct {
		name  string
		lock  any
		procs *fakeBotLockProcs
		gone  bool
		ended bool
		raw   string
	}{
		{name: "holder exited", lock: lock, procs: &fakeBotLockProcs{}, gone: true},
		// Windows gave the pid to another program, or the machine was renamed:
		// the lock goes either way, whatever host it names.
		{name: "pid reused by another program", lock: map[string]any{"pid": 4242, "host": "bogon", "since": since}, procs: &fakeBotLockProcs{running: true, exitsIn: -1}, gone: true},
		{name: "old dsh still dying", lock: lock, procs: &fakeBotLockProcs{running: true, dsh: true, exitsIn: 3}, gone: true},
		{name: "old dsh left running is ended", lock: lock, procs: &fakeBotLockProcs{running: true, dsh: true, exitsIn: -1, killable: true}, gone: true, ended: true},
		{name: "old dsh that cannot be ended keeps its lock", lock: lock, procs: &fakeBotLockProcs{running: true, dsh: true, exitsIn: -1}, gone: false, ended: true},
		{name: "unreadable lock", raw: "{\"pid\":", procs: &fakeBotLockProcs{}, gone: true},
		{name: "lock without a start time", lock: map[string]any{"pid": 4242}, procs: &fakeBotLockProcs{running: true, dsh: true, exitsIn: -1}, gone: true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			var path string
			if c.raw != "" {
				path = writeBotLock(t, nil)
				_ = os.WriteFile(path, []byte(c.raw), 0o644)
			} else {
				path = writeBotLock(t, c.lock)
			}
			freeBotLockWith(path, c.procs, 20*time.Millisecond, time.Millisecond)
			if got := lockGone(t, path); got != c.gone {
				t.Fatalf("lock removed = %v, want %v", got, c.gone)
			}
			if c.procs.ended != c.ended {
				t.Fatalf("ended = %v, want %v", c.procs.ended, c.ended)
			}
		})
	}
}

func TestFreeBotLockAsksForTheStartBeforeTheLock(t *testing.T) {
	since := time.Date(2026, 12, 9, 15, 0, 0, 0, time.UTC)
	path := writeBotLock(t, map[string]any{"pid": 4242, "since": since.UnixMilli()})
	procs := &fakeBotLockProcs{running: true, exitsIn: -1}
	freeBotLockWith(path, procs, time.Millisecond, time.Millisecond)
	if want := since.Add(botLockClockSlack); !procs.askedAt.Equal(want) {
		t.Fatalf("isDSH asked about %v, want %v", procs.askedAt, want)
	}
}

func TestFreeBotLockKeepsOwnAndMissing(t *testing.T) {
	path := writeBotLock(t, map[string]any{"pid": os.Getpid(), "since": time.Now().UnixMilli()})
	freeBotLockWith(path, &fakeBotLockProcs{}, time.Millisecond, time.Millisecond)
	if lockGone(t, path) {
		t.Fatal("this process's own lock was removed")
	}
	freeBotLockWith(filepath.Join(t.TempDir(), "none"), &fakeBotLockProcs{}, time.Millisecond, time.Millisecond)
}

// A developer's DSH_HOME may be ~/.dsh, shared with a dsh Web they run.
func TestFreeBotLockLeavesDevHome(t *testing.T) {
	path := writeBotLock(t, map[string]any{"pid": 4242, "since": time.Now().UnixMilli()})
	t.Setenv("DSH_HOME", filepath.Dir(filepath.Dir(path)))
	freeBotLock(filepath.Dir(filepath.Dir(path)))
	if lockGone(t, path) {
		t.Fatal("lock in a DSH_HOME removed")
	}
}

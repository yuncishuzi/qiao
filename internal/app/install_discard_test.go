package app

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// holdDiscards makes discards wait for releaseDiscards, as before a dsh start
// (TestMain releases them for every other test).
func holdDiscards(t *testing.T) {
	t.Helper()
	bgDiscards.mu.Lock()
	bgDiscards.released = false
	bgDiscards.mu.Unlock()
	t.Cleanup(func() {
		releaseDiscards("test cleanup")
		waitDiscards()
	})
}

// A discarded tree frees its name at once; its files are deleted only once
// discards are released (after dsh started), through runtimeRemoveAll.
func TestDiscardTreeDeletesInTheBackgroundAfterRelease(t *testing.T) {
	holdDiscards(t)
	parent := t.TempDir()
	dir := filepath.Join(parent, "dsh-runtime.prev")
	installRuntimeTree(t, dir, "1.0.0")
	if err := discardTree(dir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(dir); !os.IsNotExist(err) {
		t.Fatalf("%s is still there", dir)
	}
	discards, _ := filepath.Glob(discardGlob(filepath.Join(parent, "dsh-runtime")))
	if len(discards) != 1 {
		t.Fatalf("discards = %v, want the renamed tree waiting", discards)
	}
	releaseDiscards("test")
	waitDiscards()
	if left, _ := filepath.Glob(discardGlob(filepath.Join(parent, "dsh-runtime"))); len(left) != 0 {
		t.Fatalf("not deleted after release: %v", left)
	}
}

// An upgrade with a kept tree already there (the 43k-file full runtime on a
// real machine, 2026-12-01) does not wait for that tree's deletion: the
// install is done while the deletion has not even started, and the new kept
// tree is the replaced one.
func TestUpgradeDoesNotWaitOnDroppingTheKeptTree(t *testing.T) {
	isolateLookPath(t)
	inPlaceUpgrades(t, true)
	holdDiscards(t)
	base, _ := runtimeServer(t, "2.0.0")
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	installRuntimeTree(t, cache, "1.0.0")
	installRuntimeTree(t, cache+keptRuntimeSuffix, "0.9.0")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	t.Setenv("DSH_RUNTIME_BASE_URL", base+"/v2.0.0")

	var mu sync.Mutex
	var removed []string
	oldRemove := runtimeRemoveAll
	t.Cleanup(func() { runtimeRemoveAll = oldRemove })
	runtimeRemoveAll = func(dir string) error {
		mu.Lock()
		removed = append(removed, dir)
		mu.Unlock()
		return removeAllNoFollow(dir)
	}
	logs := captureLog(t)

	if err := fetchCachedRuntime(context.Background(), nil, "2.0.0"); err != nil {
		t.Fatal(err)
	}
	if got := readRuntimeVersion(cache); got != "2.0.0" || !runtimeLooksValid(cache) {
		t.Fatalf("cache = %q, want a usable 2.0.0", got)
	}
	if got := readRuntimeVersion(keptRuntimeDir()); got != "1.0.0" {
		t.Fatalf("kept = %q, want the replaced 1.0.0", got)
	}
	mu.Lock()
	early := len(removed)
	mu.Unlock()
	if early != 0 {
		t.Fatalf("deleted during the install: %v", removed)
	}
	discards, _ := filepath.Glob(discardGlob(cache))
	if len(discards) != 1 || readRuntimeVersion(discards[0]) != "0.9.0" {
		t.Fatalf("discards = %v, want the old kept 0.9.0 waiting", discards)
	}

	// The launch lets it go once dsh started.
	sweepInstallDiscards("dsh started")
	waitDiscards()
	if left, _ := filepath.Glob(discardGlob(cache)); len(left) != 0 {
		t.Fatalf("not deleted after dsh started: %v", left)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(removed) != 1 || removed[0] != discards[0] {
		t.Fatalf("removed = %v, want only %s, through runtimeRemoveAll", removed, discards[0])
	}

	out := logs.String()
	for _, want := range []string{"install dsh-runtime steps: clean ", "move aside ", "unzip ", "validate ", "drop kept ", "keep ", "; total ",
		"unzip dsh-runtime: ", " files (", " at a time, ", "each on average create ", "slowest ", " links in "} {
		if !strings.Contains(out, want) {
			t.Errorf("log has no %q:\n%s", want, out)
		}
	}
}

// Leftovers of an earlier run (a quit while deleting) are deleted at the
// next launch, not only at the next install.
func TestLaunchSweepsDiscardLeftovers(t *testing.T) {
	holdDiscards(t)
	cache := filepath.Join(t.TempDir(), "dsh-runtime")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	left := filepath.Join(filepath.Dir(cache), ".qiao-discard-dsh-runtime.prev-20261201-202517.000000000")
	installRuntimeTree(t, left, "0.9.0")
	other := filepath.Join(filepath.Dir(cache), "not-ours")
	if err := os.MkdirAll(other, 0o755); err != nil {
		t.Fatal(err)
	}
	sweepInstallDiscards("dsh started")
	waitDiscards()
	if _, err := os.Lstat(left); !os.IsNotExist(err) {
		t.Fatalf("%s is still there", left)
	}
	if _, err := os.Stat(other); err != nil {
		t.Fatal("a directory that is not a discard was touched")
	}
}

// A tree queued twice (cleanOldTrees while its deletion runs) is deleted once.
func TestRemoveLaterSkipsATreeAlreadyQueued(t *testing.T) {
	holdDiscards(t)
	dir := filepath.Join(t.TempDir(), ".qiao-discard-x")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	calls := 0
	oldRemove := runtimeRemoveAll
	t.Cleanup(func() { runtimeRemoveAll = oldRemove })
	runtimeRemoveAll = func(p string) error {
		mu.Lock()
		calls++
		mu.Unlock()
		return os.RemoveAll(p)
	}
	removeLater(dir)
	removeLater(dir)
	releaseDiscards("test")
	waitDiscards()
	if calls != 1 {
		t.Fatalf("removed %d times, want once", calls)
	}
}

package app

import (
	"context"
	"errors"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// A second caller joins the install under way: one download, the same
// result, and the joiner's prep page gets the progress from then on.
func TestComponentFetchJoins(t *testing.T) {
	g := &componentFetchGroup{runs: map[string]*componentFetch{}}
	var calls atomic.Int32
	started, release := make(chan struct{}), make(chan struct{})
	var first sync.WaitGroup
	first.Add(1)
	go func() {
		defer first.Done()
		_ = g.do(context.Background(), "runtime:1", nil, func(report PrepReporter) error {
			calls.Add(1)
			close(started)
			<-release
			report(PrepProgress{Stage: "download", Bytes: 5, Total: 10})
			return nil
		})
	}()
	<-started
	var got []PrepProgress
	var mu sync.Mutex
	done := make(chan error)
	go func() {
		done <- g.do(context.Background(), "runtime:1", func(p PrepProgress) {
			mu.Lock()
			got = append(got, p)
			mu.Unlock()
		}, func(PrepReporter) error {
			calls.Add(1)
			return errors.New("second download")
		})
	}()
	// Let the joiner attach before the first run reports.
	for i := 0; i < 100; i++ {
		g.mu.Lock()
		r := g.runs["runtime:1"]
		attached := r != nil && r.report.Load() != nil
		g.mu.Unlock()
		if attached {
			break
		}
		time.Sleep(time.Millisecond)
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatalf("joiner got %v", err)
	}
	first.Wait()
	if calls.Load() != 1 {
		t.Fatalf("%d downloads", calls.Load())
	}
	mu.Lock()
	defer mu.Unlock()
	if len(got) != 1 || got[0].Bytes != 5 {
		t.Fatalf("joiner progress %v", got)
	}
	// Finished: the next call runs again (a later retry is a new install).
	_ = g.do(context.Background(), "runtime:1", nil, func(PrepReporter) error { calls.Add(1); return nil })
	if calls.Load() != 2 {
		t.Fatal("a finished run was joined")
	}
}

func TestComponentFetchJoinerContext(t *testing.T) {
	g := &componentFetchGroup{runs: map[string]*componentFetch{}}
	release := make(chan struct{})
	started := make(chan struct{})
	go func() {
		_ = g.do(context.Background(), "k", nil, func(PrepReporter) error { close(started); <-release; return nil })
	}()
	<-started
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := g.do(ctx, "k", nil, func(PrepReporter) error { return nil }); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled joiner: %v", err)
	}
	close(release)
}

func withPrefetchSteps(t *testing.T) *[]string {
	t.Helper()
	old := prefetchSteps
	t.Cleanup(func() { prefetchSteps = old })
	var mu sync.Mutex
	var order []string
	add := func(s string) { mu.Lock(); order = append(order, s); mu.Unlock() }
	prefetchSteps.runtimeNeeded = func() bool { return true }
	prefetchSteps.runtime = func(context.Context) error { add("runtime"); return nil }
	prefetchSteps.source = func() (resolvedDSH, bool) { return resolvedDSH{Kind: sourceCache}, true }
	prefetchSteps.office = func(context.Context, resolvedDSH) error { add("office"); return nil }
	prefetchSteps.bskNeeded = func() bool { return true }
	prefetchSteps.bsk = func(context.Context) error { add("bsk"); return nil }
	prefetchSteps.officeNeeded = func() bool { return false }
	prefetchSteps.waitDSH = func(context.Context) { add("wait-dsh") }
	t.Setenv("QIAO_OFFICE_STATUS_FILE", filepath.Join(t.TempDir(), "office-status.json"))
	return &order
}

// A missing Office installs only after dsh's start (waitDSH), so its unpack
// does not slow that start; meanwhile prepareOffice leaves it to the
// background (officeQueued) and the page reads "installing". bsk does not
// wait. Office already there: no wait at all.
func TestPrefetchOfficeWaitsForDSHStart(t *testing.T) {
	order := withPrefetchSteps(t)
	prefetchSteps.officeNeeded = func() bool { return true }
	release := make(chan struct{})
	waiting := make(chan struct{})
	var mu sync.Mutex
	add := func(s string) { mu.Lock(); *order = append(*order, s); mu.Unlock() }
	prefetchSteps.waitDSH = func(context.Context) { add("wait-dsh"); close(waiting); <-release; add("dsh-up") }
	prefetchSteps.office = func(context.Context, resolvedDSH) error {
		if !officeQueued.Load() {
			t.Error("office not marked queued while it runs")
		}
		add("office")
		return nil
	}
	done := make(chan struct{})
	go func() { prefetchComponents(context.Background()); close(done) }()
	<-waiting
	if !officeQueued.Load() {
		t.Fatal("not queued while waiting for dsh")
	}
	if st := readOfficeStatus(officeStatusFile()); !st.Installing || st.Error != "" {
		t.Fatalf("status while waiting = %+v", st)
	}
	close(release)
	<-done
	if officeQueued.Load() {
		t.Fatal("still queued after the prefetch")
	}
	mu.Lock()
	got := strings.Join(*order, ",")
	mu.Unlock()
	// runtime first; then office strictly after dsh-up; bsk anywhere after runtime.
	idx := func(s string) int {
		for i, v := range *order {
			if v == s {
				return i
			}
		}
		return -1
	}
	if idx("runtime") != 0 || idx("office") < idx("dsh-up") || idx("dsh-up") < idx("wait-dsh") || idx("bsk") < 0 {
		t.Fatalf("order %s", got)
	}

	order = withPrefetchSteps(t)
	prefetchComponents(context.Background())
	for _, s := range *order {
		if s == "wait-dsh" {
			t.Fatalf("waited with Office installed: %v", *order)
		}
	}
}

// The gate is open with no start under way, closed from begin until done,
// and a wait gives up after max.
func TestDSHStartGate(t *testing.T) {
	g := &startGate{}
	start := time.Now()
	g.wait(context.Background(), time.Hour)
	if time.Since(start) > time.Second {
		t.Fatal("waited with no start under way")
	}
	g.begin()
	returned := make(chan struct{})
	go func() { g.wait(context.Background(), time.Hour); close(returned) }()
	select {
	case <-returned:
		t.Fatal("returned while dsh was starting")
	case <-time.After(30 * time.Millisecond):
	}
	g.done()
	<-returned
	g.done() // twice is fine (ready, then Start returning)
	g.begin()
	g.wait(context.Background(), 10*time.Millisecond) // capped
	g.done()
}

// No session needed; the runtime first (Office runs on it), then Office and
// bsk side by side.
func TestPrefetchComponentsOrder(t *testing.T) {
	order := withPrefetchSteps(t)
	prefetchComponents(context.Background())
	got := *order
	if len(got) != 3 || got[0] != "runtime" {
		t.Fatalf("order %v", got)
	}
	rest := []string{got[1], got[2]}
	sort.Strings(rest)
	if strings.Join(rest, ",") != "bsk,office" {
		t.Fatalf("order %v", got)
	}
}

// bsk goes by bskWanted everywhere (fix/ext-browser-optin: the external
// browser switch).
func TestBSKWantedGatesFetch(t *testing.T) {
	old := bskWanted
	t.Cleanup(func() { bskWanted = old })
	bskWanted = func() bool { return false }
	if bskMissing() {
		t.Fatal("bsk missing while not wanted")
	}
	order := withPrefetchSteps(t)
	prefetchSteps.bskNeeded = bskMissing
	prefetchComponents(context.Background())
	for _, s := range *order {
		if s == "bsk" {
			t.Fatal("bsk fetched while not wanted")
		}
	}
}

func TestComponentFetchRunning(t *testing.T) {
	g := &componentFetchGroup{runs: map[string]*componentFetch{}}
	release, started := make(chan struct{}), make(chan struct{})
	go func() {
		_ = g.do(context.Background(), "office", nil, func(PrepReporter) error { close(started); <-release; return nil })
	}()
	<-started
	if !g.running("office") || g.running("bsk") {
		t.Fatal("running")
	}
	close(release)
	for i := 0; i < 100 && g.running("office"); i++ {
		time.Sleep(time.Millisecond)
	}
	if g.running("office") {
		t.Fatal("still running after it finished")
	}
}

func TestPrefetchComponentsSkips(t *testing.T) {
	order := withPrefetchSteps(t)
	prefetchSteps.runtimeNeeded = func() bool { return false }
	prefetchSteps.bskNeeded = func() bool { return false }
	prefetchComponents(context.Background())
	if got := strings.Join(*order, ","); got != "office" {
		t.Fatalf("order %s", got)
	}
	// The runtime failed and there is none: no Office (it would have
	// nothing to run on); bsk still comes.
	order = withPrefetchSteps(t)
	prefetchSteps.runtime = func(context.Context) error { *order = append(*order, "runtime"); return errors.New("offline") } // before the goroutines
	prefetchSteps.source = func() (resolvedDSH, bool) { return resolvedDSH{}, false }
	prefetchComponents(context.Background())
	if got := strings.Join(*order, ","); got != "runtime,bsk" {
		t.Fatalf("order %s", got)
	}
}

// Development builds (no RuntimeBaseURL) never prefetch the runtime.
func TestRuntimeNeedsFetchDevBuild(t *testing.T) {
	old := RuntimeBaseURL
	t.Cleanup(func() { RuntimeBaseURL = old })
	RuntimeBaseURL = ""
	if runtimeNeedsFetch() {
		t.Fatal("dev build fetched")
	}
}

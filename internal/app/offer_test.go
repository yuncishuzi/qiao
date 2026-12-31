package app

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWaitStartupOfferSimulatedBlocksUntilLater(t *testing.T) {
	t.Setenv("DSH_SIMULATE_DSH_UPDATE", "9.9.9")
	t.Setenv("DSH_SIMULATE_UPDATE", "")
	offer := newUpdateCapsule()
	presented := make(chan struct{}, 1)
	done := make(chan struct{})
	go func() {
		waitStartupOffer(
			context.Background(),
			NewDSH(DSHConfig{}, nil),
			offer,
			func() { presented <- struct{}{} },
			func(PrepProgress) {},
		)
		close(done)
	}()
	select {
	case <-presented:
	case <-time.After(time.Second):
		t.Fatal("offer was not presented")
	}
	if !offer.isDSH() {
		t.Fatal("expected dsh offer")
	}
	offer.proceed()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("wait did not return after proceed")
	}
}

func TestWaitStartupOfferSkipsWhenCurrent(t *testing.T) {
	t.Setenv("DSH_SIMULATE_UPDATE", "")
	t.Setenv("DSH_SIMULATE_DSH_UPDATE", "")
	offer := newUpdateCapsule()
	waitStartupOffer(
		context.Background(),
		NewDSH(DSHConfig{}, nil),
		offer,
		func() { t.Fatal("should not present") },
		func(PrepProgress) {},
	)
	if _, _, ok := offer.pending(); ok {
		t.Fatal("no offer expected")
	}
}

// offRuntime is a cached runtime at 0.0.1 under a client pinned to 9.9.9, with
// the pinned zip served from a local directory unless missing is set.
func offRuntime(t *testing.T, missing bool) (*DSH, string) {
	t.Helper()
	isolateLookPath(t)
	isolateInstalls(t)
	t.Setenv("DSH_SIMULATE_UPDATE", "")
	t.Setenv("DSH_SIMULATE_DSH_UPDATE", "")
	t.Setenv("DSH_RUNTIME_VERSION", "9.9.9")
	cache := filepath.Join(t.TempDir(), "cache")
	writeRuntimeTree(t, cache, "0.0.1")
	t.Setenv("DSH_RUNTIME_DIR", cache)
	stage := t.TempDir()
	if !missing {
		writeRuntimeZip(t, filepath.Join(stage, runtimeAssetName()), "9.9.9")
	}
	t.Setenv("DSH_RUNTIME_BASE_URL", fileURL(stage))
	d := NewDSH(DSHConfig{}, nil)
	r, err := resolveLaunch(d.config)
	if err != nil {
		t.Fatal(err)
	}
	d.setSource(r)
	return d, cache
}

// A client update restarts on the runtime the previous client had: the
// pinned one is installed at once, without an offer to put it off.
func TestWaitStartupOfferInstallsPinnedRuntime(t *testing.T) {
	d, cache := offRuntime(t, false)
	offer := newUpdateCapsule()
	waitStartupOffer(context.Background(), d, offer, func() { t.Fatal("should not present") }, func(PrepProgress) {})
	if got := readRuntimeVersion(cache); got != "9.9.9" {
		t.Fatalf("cache VERSION = %q, want the pinned 9.9.9", got)
	}
	if _, _, ok := offer.pending(); ok {
		t.Fatal("no offer expected after the switch")
	}
}

// Offline, the launch is not stranded: the offer stays, with the error, and
// "later" goes on with the runtime at hand.
func TestWaitStartupOfferKeepsOfferWhenDownloadFails(t *testing.T) {
	d, cache := offRuntime(t, true)
	offer := newUpdateCapsule()
	var last PrepProgress
	presented := make(chan struct{}, 1)
	done := make(chan struct{})
	go func() {
		waitStartupOffer(context.Background(), d, offer, func() { presented <- struct{}{} }, func(p PrepProgress) { last = p })
		close(done)
	}()
	select {
	case <-presented:
	case <-time.After(5 * time.Second):
		t.Fatal("offer was not presented")
	}
	if !offer.isDSH() {
		t.Fatal("expected the runtime offer")
	}
	offer.proceed()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("wait did not return after proceed")
	}
	if last.Stage != prepOfferStage || last.Message == "" {
		t.Fatalf("offer shown without the error: %+v", last)
	}
	if got := readRuntimeVersion(cache); got != "0.0.1" {
		t.Fatalf("cache VERSION = %q, want the old runtime kept", got)
	}
	if _, err := os.Stat(cache); err != nil {
		t.Fatal(err)
	}
}

package app

import (
	"context"
	"log"
	"sync"
	"sync/atomic"
)

// Components first, sign-in after (user, 2026-12-01): at every client start
// the missing runtime, Office and bsk start downloading at once, signed in
// or not. Before, the runtime download only began once dsh.Start ran, which
// waits for the sign-in, so a user who signed in first then sat through the
// download. The installs go through componentFetches, so dsh.Start (after
// the sign-in) joins a download already under way, with its progress on the
// prep page, instead of starting a second one.

// componentFetch is one install that later callers join (a singleflight).
type componentFetch struct {
	done   chan struct{}
	err    error
	report atomic.Pointer[PrepReporter]
}

type componentFetchGroup struct {
	mu   sync.Mutex
	runs map[string]*componentFetch
}

var componentFetches = &componentFetchGroup{runs: map[string]*componentFetch{}}

// do runs fn for key, or waits for the run already under way and returns
// its result. A caller with an onPrep gets the progress from then on (the
// prep page after the sign-in); fn reports through the reporter it is given.
func (g *componentFetchGroup) do(ctx context.Context, key string, onPrep PrepReporter, fn func(PrepReporter) error) error {
	g.mu.Lock()
	run, joined := g.runs[key]
	if !joined {
		run = &componentFetch{done: make(chan struct{})}
		g.runs[key] = run
	}
	if onPrep != nil {
		run.report.Store(&onPrep)
	}
	g.mu.Unlock()
	if joined {
		select {
		case <-run.done:
			return run.err
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	forward := func(p PrepProgress) {
		if r := run.report.Load(); r != nil && *r != nil {
			(*r)(p)
		}
	}
	run.err = fn(forward)
	g.mu.Lock()
	delete(g.runs, key)
	g.mu.Unlock()
	close(run.done)
	return run.err
}

// running reports an install under way for key.
func (g *componentFetchGroup) running(key string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	_, ok := g.runs[key]
	return ok
}

// runtimeNeedsFetch reports whether this release build has to download its
// pinned runtime: none usable yet, or the one there is another version.
// Development builds (no RuntimeBaseURL) keep resolving as before.
func runtimeNeedsFetch() bool {
	if !runtimePinned() {
		return false
	}
	pin := pinnedDSHVersion()
	if root := runtimeCacheDir(); runtimeLooksValid(root) {
		return runtimeOffPin(readRuntimeVersion(root), pin)
	}
	if root, _, err := bundledRuntime(); err == nil {
		return runtimeOffPin(readRuntimeVersion(root), pin)
	}
	return true
}

// localRuntimeSource is the runtime Office runs on, once there is one.
func localRuntimeSource() (resolvedDSH, bool) {
	if _, ok := cacheRuntimeCommand(); ok {
		return resolvedDSH{Kind: sourceCache, Path: runtimeCacheDir()}, true
	}
	if root, _, err := bundledRuntime(); err == nil {
		return resolvedDSH{Kind: sourceBundled, Path: root}, true
	}
	return resolvedDSH{}, false
}

// prefetchSteps are the installs prefetchComponents runs, in order; tests
// replace them.
var prefetchSteps = struct {
	runtimeNeeded func() bool
	runtime       func(context.Context) error
	office        func(context.Context, resolvedDSH) error
	bskNeeded     func() bool
	bsk           func(context.Context) error
	source        func() (resolvedDSH, bool)
	// officeNeeded: the component is not on disk yet. waitDSH: returns once
	// no dsh start is under way (dshStartGate), so the Office unpack comes
	// after dsh's cold start instead of slowing it (on Windows Defender
	// scans every file the unpack writes: 50 s to the first start).
	officeNeeded func() bool
	waitDSH      func(context.Context)
}{
	runtimeNeeded: runtimeNeedsFetch,
	runtime: func(ctx context.Context) error {
		return fetchCachedRuntime(ctx, nil, pinnedDSHVersion())
	},
	// Not under officeInstallMu: dsh.Start takes that one and then joins
	// this install inside ensureOffice, with its progress on the prep page.
	// Its outcome goes to office-status.json like dsh.Start's, so the
	// extensions page says why Office is missing.
	office: func(ctx context.Context, src resolvedDSH) error {
		err := ensureOffice(ctx, nil, src)
		// Cancelled (Qiao quitting): not a reason to show on the page, but
		// no longer "installing" either.
		if ctx.Err() == nil {
			recordOfficeAttempt(src, err)
		} else {
			writeOfficeStatus(officeStatus{})
		}
		return err
	},
	bskNeeded:    bskMissing,
	bsk:          func(ctx context.Context) error { return ensureBSK(ctx, nil) },
	source:       localRuntimeSource,
	officeNeeded: func() bool { return checkOffice(officeDir()) != nil },
	waitDSH:      func(ctx context.Context) { dshStartGate.wait(ctx, officeWaitForDSH) },
}

// prefetchComponents installs what is missing, in the background, right
// at start: the runtime, then Office (it needs the runtime; once no dsh
// start is under way) and bsk side by side.
// Failures are only logged: dsh.Start tries again after the sign-in and
// reports there, as before.
func prefetchComponents(ctx context.Context) {
	s := prefetchSteps
	// Office waits for dsh's start (below): say so from the outset, so
	// prepareOffice does not install it in the way of that start, and the
	// extensions page shows "installing", not a failure.
	officeLater := s.officeNeeded()
	if officeLater {
		officeQueued.Store(true)
		writeOfficeStatus(officeStatus{Installing: true})
	}
	defer officeQueued.Store(false)
	if s.runtimeNeeded() {
		log.Printf("components: fetching the runtime before the sign-in")
		if err := s.runtime(ctx); err != nil {
			log.Printf("components: runtime: %s", logErr(err))
		} else {
			noteInstallSizeChanged()
		}
	}
	// Office and bsk are optional: side by side, and nothing waits for them
	// (dsh.Start goes on without an Office install still under way).
	var wg sync.WaitGroup
	if src, ok := s.source(); ok {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if officeLater {
				s.waitDSH(ctx)
			}
			if err := s.office(ctx, src); err != nil {
				log.Printf("components: office: %s", logErr(err))
			}
		}()
	} else if officeLater {
		// No runtime to run it on: not installing after all.
		writeOfficeStatus(officeStatus{})
	}
	if s.bskNeeded() {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := s.bsk(ctx); err != nil {
				log.Printf("components: bsk: %s", logErr(err))
			}
		}()
	}
	wg.Wait()
}

package app

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestBackgroundOfferAction(t *testing.T) {
	cases := []struct {
		hidden, offPin, pending bool
		want                    offerAction
	}{
		{false, false, false, offerNone},
		{true, false, false, offerNone},
		// A window is up: the prep page asks, as before.
		{false, false, true, offerWait},
		{false, true, true, offerWait},
		// In the tray: a client offer waits for the user, dsh starts.
		{true, false, true, offerDefer},
		// Never dsh on a runtime other than the pinned one.
		{true, true, true, offerWait},
	}
	for _, c := range cases {
		if got := backgroundOfferAction(c.hidden, c.offPin, c.pending); got != c.want {
			t.Errorf("backgroundOfferAction(%v, %v, %v) = %v, want %v", c.hidden, c.offPin, c.pending, got, c.want)
		}
	}
}

func TestPinRetryWaits(t *testing.T) {
	var total time.Duration
	for _, w := range pinRetryWaits() {
		if w < 30*time.Second || w > time.Minute {
			t.Errorf("wait %s outside 30–60 s", w)
		}
		total += w
	}
	if total < 9*time.Minute || total > 11*time.Minute {
		t.Errorf("retries span %s, want about ten minutes", total)
	}
}

func TestRetryInBackground(t *testing.T) {
	waits := []time.Duration{time.Millisecond, time.Millisecond, time.Millisecond}
	first := errors.New("offline")
	n := 0
	err := retryInBackground(context.Background(), waits, make(chan struct{}), first, func() error {
		n++
		if n < 2 {
			return errors.New("still offline")
		}
		return nil
	})
	if err != nil || n != 2 {
		t.Fatalf("err %v after %d tries, want success on the 2nd", err, n)
	}
	n = 0
	err = retryInBackground(context.Background(), waits, make(chan struct{}), first, func() error { n++; return errors.New("down") })
	if err == nil || n != len(waits) {
		t.Fatalf("err %v after %d tries", err, n)
	}
	// The user opens Qiao: stop retrying, the offer shows.
	left := make(chan struct{})
	close(left)
	n = 0
	err = retryInBackground(context.Background(), []time.Duration{time.Hour}, left, first, func() error { n++; return nil })
	if !errors.Is(err, first) || n != 0 {
		t.Fatalf("after the user opened: err %v, %d tries", err, n)
	}
}

func TestBackgroundUpdateAction(t *testing.T) {
	cases := []struct {
		hidden bool
		goos   string
		want   updateAction
	}{
		{false, "windows", updateNotify},
		{false, "darwin", updateNotify},
		{true, "windows", updateInstall},
		{true, "darwin", updateOnReveal},
	}
	for _, c := range cases {
		if got := backgroundUpdateAction(c.hidden, c.goos); got != c.want {
			t.Errorf("backgroundUpdateAction(%v, %s) = %v, want %v", c.hidden, c.goos, got, c.want)
		}
	}
	if !revealInstalls(true, false, nil) {
		t.Error("idle at open: install")
	}
	if revealInstalls(true, true, nil) || revealInstalls(true, false, errors.New("x")) || revealInstalls(false, false, nil) {
		t.Error("busy, unknown or nothing pending: no install")
	}
}

func TestWaitForIdle(t *testing.T) {
	calls := 0
	busy := func(context.Context) (bool, error) {
		calls++
		switch calls {
		case 1:
			return true, nil
		case 2:
			return false, errors.New("dsh not answering")
		}
		return false, nil
	}
	if !waitForIdle(context.Background(), make(chan struct{}), time.Millisecond, busy) || calls != 3 {
		t.Fatalf("idle after %d checks", calls)
	}
	left := make(chan struct{})
	close(left)
	if waitForIdle(context.Background(), left, time.Hour, func(context.Context) (bool, error) { return true, nil }) {
		t.Fatal("the user opened Qiao: no quiet install")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if waitForIdle(ctx, make(chan struct{}), time.Hour, func(context.Context) (bool, error) { return true, nil }) {
		t.Fatal("cancelled: no install")
	}
}

func TestDSHBusy(t *testing.T) {
	var running atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != shellBusyPath || r.Header.Get("x-qiao-shell") != shellSecret {
			http.NotFound(w, r)
			return
		}
		if running.Load() {
			_, _ = w.Write([]byte(`{"busy":true,"running":["session-a"]}`))
		} else {
			_, _ = w.Write([]byte(`{"busy":false}`))
		}
	}))
	defer srv.Close()
	dshURL := srv.URL + "/?token=abc#/chat"
	if b, err := dshBusy(context.Background(), dshURL, true); err != nil || b {
		t.Fatalf("idle: %v %v", b, err)
	}
	running.Store(true)
	if b, err := dshBusy(context.Background(), dshURL, true); err != nil || !b {
		t.Fatalf("running: %v %v", b, err)
	}
	busySessions.Lock()
	last := busySessions.last
	busySessions.Unlock()
	if last != "session-a" {
		t.Fatalf("running ids not noted: %q", last)
	}
	if b, err := dshBusy(context.Background(), "", false); err != nil || b {
		t.Fatalf("no dsh: %v %v", b, err)
	}
	if b, err := dshBusy(context.Background(), srv.URL+"/elsewhere", true); err != nil || !b {
		// Same server: the path is replaced, so this still works.
		t.Fatalf("path replaced: %v %v", b, err)
	}
	if _, err := shellBusyURL("not a url"); err == nil {
		t.Fatal("bad address accepted")
	}
	if len(shellSecret) < 32 {
		t.Fatalf("shell secret too short: %d", len(shellSecret))
	}
}

func TestMacLoginItemAllowed(t *testing.T) {
	cases := []struct {
		bundle string
		tree   bool
		skip   string
		want   bool
	}{
		{"/Applications/Qiao.app", false, "", true},
		{"/Users/a/Applications/Qiao.app", false, "", true},
		{"", false, "", false},
		{"/Volumes/Qiao/Qiao.app", false, "", false},
		{"/Volumes/Work/qiao/bin/Qiao.app", false, "", false},
		{"/private/var/folders/x/AppTranslocation/ABC/d/Qiao.app", false, "", false},
		{"/Users/a/src/qiao/bin/Qiao.app", true, "", false},
		{"/Applications/Qiao.app", false, "1", false},
	}
	for _, c := range cases {
		if got := macLoginItemAllowed(c.bundle, c.tree, c.skip); got != c.want {
			t.Errorf("macLoginItemAllowed(%q, %v, %q) = %v", c.bundle, c.tree, c.skip, got)
		}
	}
}

func TestFirstInstallPref(t *testing.T) {
	if firstInstallPref(autostartOn, true) != "" || firstInstallPref(autostartOn, false) != autostartOn {
		t.Fatal("on")
	}
	for _, p := range []string{"", autostartOff, autostartSystemOff} {
		if firstInstallPref(p, true) != p {
			t.Errorf("%q changed on first install", p)
		}
	}
}

// An "on" left from an earlier install, with its Run value gone: the first
// install registers again instead of reading "switched off outside".
func TestSyncAutostartFirstInstallLeftoverOn(t *testing.T) {
	b := &fakeAutostart{}
	isolateAutostart(t, b)
	storeShellPref(shellPrefAutostart, autostartOn)
	syncAutostart(true)
	if !b.f.Registered || cachedShellPref(shellPrefAutostart) != autostartOn {
		t.Fatalf("first install: facts %+v, pref %q", b.f, cachedShellPref(shellPrefAutostart))
	}
	// An ordinary start with the same leftover would have kept it off.
	b2 := &fakeAutostart{}
	isolateAutostart(t, b2)
	storeShellPref(shellPrefAutostart, autostartOn)
	syncAutostart(false)
	if b2.f.Registered || cachedShellPref(shellPrefAutostart) != autostartSystemOff {
		t.Fatalf("ordinary start: facts %+v, pref %q", b2.f, cachedShellPref(shellPrefAutostart))
	}
}

func bgHooks(hidden bool, waits []time.Duration) (*offerInBackground, *atomic.Bool) {
	var deferred atomic.Bool
	return &offerInBackground{
		hidden:   func() bool { return hidden },
		left:     make(chan struct{}),
		waits:    waits,
		deferred: func() { deferred.Store(true) },
	}, &deferred
}

// In the tray, a client offer does not hold dsh: put off for the user.
func TestWaitStartupOfferBackgroundDefersClientOffer(t *testing.T) {
	t.Setenv("DSH_SIMULATE_UPDATE", "9.9.9")
	t.Setenv("DSH_SIMULATE_DSH_UPDATE", "")
	offer := newUpdateCapsule()
	bg, deferred := bgHooks(true, nil)
	waitStartupOfferIn(context.Background(), NewDSH(DSHConfig{}, nil), offer, func() { t.Fatal("presented in the tray") }, func(PrepProgress) {}, bg)
	if !deferred.Load() {
		t.Fatal("offer not put off")
	}
	if _, _, ok := offer.pending(); ok {
		t.Fatal("offer still pending: dsh's ready would be ignored")
	}
	// At the user's open it comes back.
	offer.restoreAppIfPending()
	if kind, ver, ok := offer.pending(); !ok || kind != capsuleKindApp || ver != "9.9.9" {
		t.Fatalf("restored offer: %s %s %v", kind, ver, ok)
	}
}

// The pinned runtime could not be fetched at boot: retried in the tray, and
// dsh starts on it once it comes.
func TestWaitStartupOfferBackgroundRetriesPinnedRuntime(t *testing.T) {
	d, cache := offRuntime(t, true)
	u, err := url.Parse(os.Getenv("DSH_RUNTIME_BASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	stage := filepath.FromSlash(u.Path)
	offer := newUpdateCapsule()
	bg, _ := bgHooks(true, []time.Duration{50 * time.Millisecond, 50 * time.Millisecond, 50 * time.Millisecond})
	done := make(chan struct{})
	go func() {
		waitStartupOfferIn(context.Background(), d, offer, func() { t.Error("presented although the retry worked") }, func(PrepProgress) {}, bg)
		close(done)
	}()
	time.Sleep(10 * time.Millisecond)
	writeRuntimeZip(t, filepath.Join(stage, runtimeAssetName()), "9.9.9")
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("did not go on after the retry")
	}
	if got := readRuntimeVersion(cache); got != "9.9.9" {
		t.Fatalf("cache VERSION = %q", got)
	}
}

// Still failing after the retries: the offer waits for the user (dsh never
// runs off the pin).
func TestWaitStartupOfferBackgroundKeepsOfferOffPin(t *testing.T) {
	d, _ := offRuntime(t, true)
	offer := newUpdateCapsule()
	bg, deferred := bgHooks(true, []time.Duration{time.Millisecond, time.Millisecond})
	presented := make(chan struct{}, 1)
	done := make(chan struct{})
	go func() {
		waitStartupOfferIn(context.Background(), d, offer, func() { presented <- struct{}{} }, func(PrepProgress) {}, bg)
		close(done)
	}()
	select {
	case <-presented:
	case <-time.After(5 * time.Second):
		t.Fatal("offer not kept")
	}
	if deferred.Load() || !offer.isDSH() {
		t.Fatal("runtime offer must wait, not be put off")
	}
	select {
	case <-done:
		t.Fatal("dsh went on off the pin")
	case <-time.After(50 * time.Millisecond):
	}
	offer.proceed()
	<-done
}

// A download already tried (a package that keeps reporting the old version)
// must not restart Qiao again and again in the tray.
func TestBackgroundStagedActionSkipsAttempted(t *testing.T) {
	tried := stagedUpdate{Version: "0.1.82", Attempted: true}
	fresh := stagedUpdate{Version: "0.1.82"}
	for _, goos := range []string{"windows", "darwin"} {
		if got := backgroundStagedAction(tried, true, goos); got != updateNotify {
			t.Errorf("%s: attempted download → %v, want the notice", goos, got)
		}
	}
	if got := backgroundStagedAction(fresh, true, "windows"); got != updateInstall {
		t.Errorf("fresh download in the tray → %v", got)
	}
	if got := backgroundStagedAction(fresh, true, "darwin"); got != updateOnReveal {
		t.Errorf("fresh download on macOS → %v", got)
	}
	if got := backgroundStagedAction(fresh, false, "windows"); got != updateNotify {
		t.Errorf("window shown → %v", got)
	}
}

// The check right before a restart Qiao makes on its own.
func TestQuietRestartOK(t *testing.T) {
	if !quietRestartOK(false, true, false, nil) {
		t.Fatal("idle, untried, still in the tray: restart")
	}
	cases := []struct {
		name                 string
		attempted, asDecided bool
		busy                 bool
		err                  error
	}{
		{"tried before", true, true, false, nil},
		{"the user opened Qiao meanwhile", false, false, false, nil},
		{"a turn started during the recheck", false, true, true, nil},
		{"the check failed", false, true, false, errors.New("timeout")},
	}
	for _, c := range cases {
		if quietRestartOK(c.attempted, c.asDecided, c.busy, c.err) {
			t.Errorf("%s: restart allowed", c.name)
		}
	}
}

// dsh started but not announced yet is starting (Bots resume then): busy.
// No dsh at all (launch): nothing to interrupt.
func TestDSHBusyWhileStarting(t *testing.T) {
	if b, err := dshBusy(context.Background(), "", true); err != nil || !b {
		t.Fatalf("starting: %v %v", b, err)
	}
	if b, err := dshBusy(context.Background(), "", false); err != nil || b {
		t.Fatalf("not started: %v %v", b, err)
	}
}

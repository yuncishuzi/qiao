package app

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// updateChannelFixture serves the client channel the update code reads:
// client-latest/client.json plus one versioned release with its SHA256SUMS.
// A version in assets is downloadable; one in latest only is not.
func updateChannelFixture(t *testing.T, latest string, assets map[string][]byte) string {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("/client-latest/client.json", func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprintf(w, `{"version":%q}`, latest)
	})
	asset := desktopAssetName()
	for version, body := range assets {
		sum := sha256.Sum256(body)
		version := version
		mux.HandleFunc("/v"+version+"/SHA256SUMS", func(w http.ResponseWriter, _ *http.Request) {
			fmt.Fprintf(w, "%x  %s\n", sum, asset)
		})
		mux.HandleFunc("/v"+version+"/"+asset, func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write(body)
		})
	}
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv.URL
}

// updateUnderTest points the update code at a local channel and a throwaway
// update directory, runs the shell as version, and resets the channel memo so
// one case cannot answer with another's version.
func updateUnderTest(t *testing.T, shell string, channelURL string) {
	t.Helper()
	oldVersion, oldBase := Version, UpdateBaseURL
	t.Cleanup(func() { Version, UpdateBaseURL = oldVersion, oldBase })
	Version = shell
	UpdateBaseURL = "https://channel.invalid"
	t.Setenv("DSH_CLIENT_BASE_URL", channelURL)
	t.Setenv("QIAO_UPDATE_DIR", t.TempDir())
	resetClientChannelMemo()
	t.Cleanup(resetClientChannelMemo)
}

func resetClientChannelMemo() {
	clientMu.Lock()
	clientVer, clientAt = "", time.Time{}
	clientMu.Unlock()
}

// stageStagedUpdate writes a downloaded client as an earlier run would have.
func stageStagedUpdate(t *testing.T, version string) string {
	t.Helper()
	dir := updateDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	pkg := filepath.Join(dir, desktopAssetName())
	if err := os.WriteFile(pkg, []byte("staged "+version), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := writeStagedUpdate(stagedUpdate{Version: version, Package: pkg}); err != nil {
		t.Fatal(err)
	}
	return pkg
}

// stubInstall records the packages the code was about to install.
func stubInstall(t *testing.T) *[]string {
	t.Helper()
	calls := &[]string{}
	old := installPackage
	installPackage = func(path string) (bool, error) {
		*calls = append(*calls, path)
		return false, nil
	}
	t.Cleanup(func() { installPackage = old })
	return calls
}

// The window must not wait on the network: the launch path reads local files
// only, even when the channel would take seconds to answer.
func TestLaunchReadsTheStagedUpdateWithoutWaitingOnTheChannel(t *testing.T) {
	blocked := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-blocked:
		case <-time.After(2 * time.Second):
		}
		fmt.Fprint(w, `{"version":"0.1.19"}`)
	}))
	t.Cleanup(func() { close(blocked); server.Close() })
	updateUnderTest(t, "0.1.17", server.URL)
	stageStagedUpdate(t, "0.1.18")

	started := time.Now()
	staged, ok := stagedUpdateAtLaunch()
	elapsed := time.Since(started)
	if !ok || staged.Version != "0.1.18" {
		t.Fatalf("staged = %#v ok=%v", staged, ok)
	}
	if elapsed > 200*time.Millisecond {
		t.Fatalf("the launch path waited %v on the channel", elapsed)
	}
}

// The background step asks the channel before installing what was downloaded
// earlier: a release published meanwhile is the one that lands.
func TestBackgroundInstallPicksTheNewestRelease(t *testing.T) {
	updateUnderTest(t, "0.1.17", updateChannelFixture(t, "0.1.19", map[string][]byte{
		"0.1.19": []byte("newer package"),
	}))
	stageStagedUpdate(t, "0.1.18")
	staged, ok := stagedUpdateAtLaunch()
	if !ok {
		t.Fatal("a staged download should install at launch")
	}
	// One slice records both steps, so the order the window is told in is part
	// of the assertion: moving announce after the install must fail this test.
	// The install consumes the download directory, so the package is read while
	// the stub still has it.
	events := []string{}
	var installed string
	old := installPackage
	installPackage = func(path string) (bool, error) {
		body, _ := os.ReadFile(path)
		installed = string(body)
		events = append(events, "install")
		return false, nil
	}
	t.Cleanup(func() { installPackage = old })
	installStagedInBackground(context.Background(), staged,
		func() { events = append(events, "announce") },
		func() { events = append(events, "quit") }, nil)

	if installed != "newer package" {
		t.Fatalf("installed %q; the newest release should have been fetched first", installed)
	}
	if len(events) != 2 || events[0] != "announce" || events[1] != "install" {
		t.Fatalf("events = %v; the window must be told before the install, and a stub that does not restart must not quit", events)
	}
}

// An unreachable channel must not stop the install: the check improves which
// version lands, it never gates the install itself.
func TestBackgroundInstallFallsBackToTheStagedDownload(t *testing.T) {
	updateUnderTest(t, "0.1.17", "http://127.0.0.1:1")
	stageStagedUpdate(t, "0.1.18")
	staged, ok := stagedUpdateAtLaunch()
	if !ok {
		t.Fatal("staged download missing")
	}
	installs := stubInstall(t)
	installStagedInBackground(context.Background(), staged, nil, nil, nil)
	if len(*installs) != 1 {
		t.Fatalf("installed %v; the download must install despite the channel being down", *installs)
	}
	if (*installs)[0] != staged.Package {
		t.Fatalf("installed %q, want the staged %q", (*installs)[0], staged.Package)
	}
}

// The user asked to restart for an update: the newest release is what installs.
func TestRestartInstallsTheNewestReleaseNotTheStagedOne(t *testing.T) {
	updateUnderTest(t, "0.1.17", updateChannelFixture(t, "0.1.19", map[string][]byte{
		"0.1.19": []byte("newer package"),
	}))
	stale := stageStagedUpdate(t, "0.1.18")

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	staged, err := stageShellUpdate(ctx)
	if err != nil {
		t.Fatalf("stage: %v", err)
	}
	if staged.Version != "0.1.19" {
		t.Fatalf("staged %q, want the newest 0.1.19", staged.Version)
	}
	if _, err := os.Stat(staged.Package); err != nil {
		t.Fatalf("new package missing: %v", err)
	}
	// Both downloads carry the same asset name, so read the bytes: the file must
	// be the newer package, not the one that was waiting.
	body, err := os.ReadFile(stale)
	if err != nil {
		t.Fatalf("read replaced package: %v", err)
	}
	if string(body) != "newer package" {
		t.Fatalf("package content = %q; the stale download was not replaced", body)
	}
	if s, ok := readStagedUpdate(); !ok || s.Version != "0.1.19" {
		t.Fatalf("ready.json = %#v ok=%v", s, ok)
	}
}

// A newer release that fails to download must not cost the update already here:
// losing it turns "an update is ready" into "nothing to install".
func TestAFailedDownloadKeepsTheWaitingOne(t *testing.T) {
	updateUnderTest(t, "0.1.17", updateChannelFixture(t, "0.1.19", nil))
	kept := stageStagedUpdate(t, "0.1.18")

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if _, err := stageShellUpdate(ctx); err == nil {
		t.Fatal("a missing package must fail")
	}
	if _, err := os.Stat(kept); err != nil {
		t.Fatalf("the staged package was deleted by a failed download: %v", err)
	}
	s, ok := readStagedUpdate()
	if !ok || s.Version != "0.1.18" {
		t.Fatalf("ready.json = %#v ok=%v; the waiting update must survive", s, ok)
	}
}

// While an update waits, a newer release can still appear: look again soon
// instead of six hours later.
func TestCheckIntervalIsShortWhileAnUpdateWaits(t *testing.T) {
	if got := nextCheckAfter(true); got != updateRetryAfter {
		t.Fatalf("waiting: %v, want %v", got, updateRetryAfter)
	}
	if got := nextCheckAfter(false); got != updateCheckEvery {
		t.Fatalf("idle: %v, want %v", got, updateCheckEvery)
	}
}

// An install that fails (the exe could not be replaced) must be said, and the
// download must stay for "restart to update" without the next launch trying it
// again by itself.
func TestAFailedInstallKeepsTheDownloadAndSaysSo(t *testing.T) {
	updateUnderTest(t, "0.1.17", "http://127.0.0.1:1")
	stageStagedUpdate(t, "0.1.18")
	staged, ok := stagedUpdateAtLaunch()
	if !ok {
		t.Fatal("staged download missing")
	}
	old := installPackage
	installPackage = func(string) (bool, error) { return false, errors.New("access is denied") }
	t.Cleanup(func() { installPackage = old })
	var told error
	quit := false
	installStagedInBackground(context.Background(), staged, nil, func() { quit = true }, func(err error) { told = err })
	if told == nil || quit {
		t.Fatalf("told = %v quit = %v; a failed install is reported and Qiao stays up", told, quit)
	}
	if s, ok := readStagedUpdate(); !ok || !s.Attempted {
		t.Fatalf("staged = %#v ok=%v; the download stays, marked attempted", s, ok)
	}
	if _, ok := stagedUpdateAtLaunch(); ok {
		t.Fatal("the next launch must not install it again by itself")
	}
}

package app

// The shell's side of the browser hub (browser_hub.go, browser.go): the
// harness page's messages reach internal/browserhub. The hub itself is
// tested there.

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/zalando/go-keyring"

	"qiao/internal/browserhub"
)

// fakeWin stands in for the harness window; the hub only passes it along.
type fakeWin struct{ application.Window }

// fakeNative plays the shell's native half as the hub reaches it through
// hubNative: it records the harness-page scripts and the commands.
type fakeNative struct {
	mu       sync.Mutex
	commands []browserRequest
	hostJS   []string
	dropped  []string
}

func (f *fakeNative) evalHost(_ application.Window, js string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.hostJS = append(f.hostJS, js)
}

func (f *fakeNative) agent(application.Window, string, int64, string, string) {}

func (f *fakeNative) command(_ application.Window, req browserRequest) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.commands = append(f.commands, req)
}

func (f *fakeNative) profilesSupported() bool { return true }

func (f *fakeNative) dropProfile(profile, fallback string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.dropped = append(f.dropped, profile+" → "+fallback)
}

// navCommands leaves out the overlay's agenton / agentoff.
func (f *fakeNative) navCommands() []browserRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []browserRequest
	for _, c := range f.commands {
		if c.Op != browserOpAgentOn && c.Op != browserOpAgentOff {
			out = append(out, c)
		}
	}
	return out
}

// useTestHub makes browserAgents a hub on native with its own profile list,
// put back when the test ends.
func useTestHub(t *testing.T, native browserNative) *browserhub.Hub {
	t.Helper()
	saved := browserAgents
	h := browserhub.New(hubNative{native})
	dir := t.TempDir()
	h.SetProfiles(browserhub.NewProfiles(filepath.Join(dir, "browser-profiles.json")))
	browserAgents = h
	t.Cleanup(func() { browserAgents = saved })
	return h
}

func TestBrowserBindMessages(t *testing.T) {
	useTestHub(t, &fakeNative{})
	if !handleBrowserMessage(fakeWin{}, `qiao:browser:{"op":"bind","req":0,"id":"tab-3","session":"s9","fresh":false}`) {
		t.Fatal("bind not claimed")
	}
	if view, err := browserAgents.ViewFor("s9"); err != nil || view != "tab-3" {
		t.Fatalf("bind recorded %q, %v", view, err)
	}
	if _, _, ok := parseBrowserMessage(`qiao:browser:{"op":"bind","id":"tab-3","session":"bad session"}`); ok {
		t.Fatal("accepted a bad session id")
	}
	if _, _, ok := parseBrowserMessage(`qiao:browser:{"op":"bindfail","req":0}`); ok {
		t.Fatal("accepted a bindfail for no request")
	}
}

func TestPageProfileMessages(t *testing.T) {
	f := &fakeNative{}
	h := useTestHub(t, f)
	h.PageReset(fakeWin{})

	handleBrowserMessage(fakeWin{}, `qiao:browser:{"op":"profilecreate","name":"小号","id":"tab-1"}`)
	made, ok := h.Profiles().Lookup("小号")
	if !ok {
		t.Fatal("not created")
	}
	if nav := f.navCommands(); len(nav) != 1 || nav[0].Op != browserOpProfileSwitch || nav[0].ID != "tab-1" || nav[0].Profile != made.ID {
		t.Fatalf("the tab did not move to the new profile: %+v", nav)
	}
	if h.Profiles().Snapshot().Default != made.ID {
		t.Fatal("a new profile picked for a tab becomes the default")
	}
	last := f.hostJS[len(f.hostJS)-1]
	if !strings.HasPrefix(last, "window.__qiaoBrowserProfiles&&window.__qiaoBrowserProfiles(") || !strings.Contains(last, `"小号"`) || !strings.Contains(last, `"supported":true`) {
		t.Fatalf("pushed %s", last)
	}

	handleBrowserMessage(fakeWin{}, `qiao:browser:{"op":"profilecreate","name":"小号"}`)
	if last := f.hostJS[len(f.hostJS)-1]; !strings.Contains(last, "已经有叫「小号」的 profile") {
		t.Fatalf("a refused change should say why: %s", last)
	}

	handleBrowserMessage(fakeWin{}, `qiao:browser:{"op":"profiledelete","profile":"`+made.ID+`"}`)
	if len(f.dropped) != 1 || !strings.HasPrefix(f.dropped[0], made.ID+" → ") {
		t.Fatalf("dropped = %v", f.dropped)
	}
	if _, _, ok := parseBrowserMessage(`qiao:browser:{"op":"profileswitch","id":"tab-1","profile":"../etc"}`); ok {
		t.Fatal("accepted a profile that is not a UUID")
	}
}

func TestTakeOverMessagesFromTheToolbar(t *testing.T) {
	for _, op := range []string{"takeover", "handback"} {
		if _, _, ok := parseBrowserMessage(`qiao:browser:{"op":"` + op + `","id":"tab-1"}`); !ok {
			t.Fatalf("%s refused", op)
		}
	}
	if _, _, ok := parseBrowserMessage(`qiao:browser:{"op":"agenton","id":"tab-1"}`); ok {
		t.Fatal("the page must not turn the agent overlay on")
	}
}

// §27: the Bot column reports its page size; silly sizes are refused (what
// the hub does with it: internal/browserhub remote_test.go).
func TestBotSizeMessage(t *testing.T) {
	req, _, ok := parseBrowserMessage(`qiao:browser:{"op":"botsize","w":960,"h":540}`)
	if !ok || req.W != 960 || req.H != 540 {
		t.Fatalf("botsize = %+v, %v", req, ok)
	}
	if _, _, ok := parseBrowserMessage(`qiao:browser:{"op":"botsize","w":10,"h":540}`); ok {
		t.Fatal("a silly size passed")
	}
}

// Opening past a certificate error takes only https (the hub's side:
// internal/browserhub vision_test.go TestAgentOpenPastACertificateError).
func TestCertAllowTakesOnlyHTTPS(t *testing.T) {
	for _, bad := range []string{"http://intra.example/", "ftp://x/", ""} {
		if validBrowserRequest(browserRequest{Op: browserOpCertAllow, ID: "t", URL: bad}) {
			t.Fatalf("certallow accepted %q", bad)
		}
	}
	if !validBrowserRequest(browserRequest{Op: browserOpCertAllow, ID: "t", URL: "https://intra.example/"}) {
		t.Fatal("certallow refused https")
	}
}

// The keychain's "not there" reaches the hub as its own, so deleting a
// password the keychain already lost still drops the entry.
func TestKeychainNotFoundIsTheHubs(t *testing.T) {
	if _, err := keychainAnswer("", keyring.ErrNotFound); !errors.Is(err, browserhub.ErrKeyNotFound) {
		t.Fatalf("not found = %v", err)
	}
	if _, err := keychainAnswer("", os.ErrPermission); err != os.ErrPermission {
		t.Fatalf("other errors pass through: %v", err)
	}
}

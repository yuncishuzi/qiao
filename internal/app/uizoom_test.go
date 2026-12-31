package app

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestParseUIZoomLevel(t *testing.T) {
	for in, want := range map[string]int{"100": 100, "110": 110, " 125 ": 125} {
		if got, ok := parseUIZoomLevel(in); !ok || got != want {
			t.Errorf("parseUIZoomLevel(%q) = %d, %v; want %d", in, got, ok, want)
		}
	}
	for _, in := range []string{"", "90", "150", "1.25", "abc", "-110", "200"} {
		if got, ok := parseUIZoomLevel(in); ok {
			t.Errorf("parseUIZoomLevel(%q) = %d, true; want not offered", in, got)
		}
	}
}

func TestUIZoomLevelFrom(t *testing.T) {
	cases := map[string]int{"": 100, "110": 110, "125": 125, "175": 100, "x": 100}
	for in, want := range cases {
		if got := uiZoomLevelFrom(in); got != want {
			t.Errorf("uiZoomLevelFrom(%q) = %d, want %d", in, got, want)
		}
	}
	if f := uiZoomFactor(125); f != 1.25 {
		t.Errorf("uiZoomFactor(125) = %v", f)
	}
	if f := uiZoomFactor(110); f != 1.1 {
		t.Errorf("uiZoomFactor(110) = %v", f)
	}
}

func TestParseUIZoomMessage(t *testing.T) {
	if l, ok, matched := parseUIZoomMessage("qiao:ui-zoom:110"); !matched || !ok || l != 110 {
		t.Errorf("110: %d %v %v", l, ok, matched)
	}
	if _, ok, matched := parseUIZoomMessage("qiao:ui-zoom:300"); !matched || ok {
		t.Errorf("300: ok %v matched %v; want a matched bad level", ok, matched)
	}
	if _, _, matched := parseUIZoomMessage("qiao:autostart:on"); matched {
		t.Error("another message matched")
	}
}

type fakeZoomWindow struct {
	application.Window
	got chan float64
}

func (f *fakeZoomWindow) SetZoom(z float64) application.Window {
	f.got <- z
	return f
}

func useTempShellPrefs(t *testing.T) {
	t.Helper()
	old := shellPrefsFile
	shellPrefsFile = filepath.Join(t.TempDir(), "shell-prefs.json")
	uiZoomWanted.Store(0)
	uiZoomApplied.Store(0)
	t.Cleanup(func() {
		shellPrefsFile = old
		uiZoomWanted.Store(0)
		uiZoomApplied.Store(0)
	})
}

func TestHandleUIZoomMessage(t *testing.T) {
	useTempShellPrefs(t)
	if uiZoomLevel() != 100 {
		t.Fatalf("default level %d", uiZoomLevel())
	}
	win := &fakeZoomWindow{got: make(chan float64, 1)}
	if !handleUIZoomMessage(win, "qiao:ui-zoom:125") {
		t.Fatal("not handled")
	}
	select {
	case z := <-win.got:
		if z != 1.25 {
			t.Errorf("zoom %v, want 1.25", z)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("window not zoomed")
	}
	if currentUIZoom() != 1.25 {
		t.Errorf("applied %v, want 1.25", currentUIZoom())
	}
	if got := cachedShellPref(shellPrefUIZoom); got != "125" {
		t.Errorf("stored %q, want 125", got)
	}
	if uiZoomLevel() != 125 {
		t.Errorf("level %d, want 125", uiZoomLevel())
	}

	// A bad level is swallowed and changes nothing.
	if !handleUIZoomMessage(win, "qiao:ui-zoom:999") {
		t.Fatal("bad level passed on")
	}
	select {
	case z := <-win.got:
		t.Errorf("bad level zoomed to %v", z)
	case <-time.After(50 * time.Millisecond):
	}
	if uiZoomLevel() != 125 {
		t.Errorf("level %d after a bad message", uiZoomLevel())
	}
	if handleUIZoomMessage(win, "qiao:copy:x") {
		t.Error("other message handled")
	}
	// No window (should not happen): stored anyway.
	if !handleUIZoomMessage(nil, "qiao:ui-zoom:100") || uiZoomLevel() != 100 {
		t.Errorf("nil window: level %d", uiZoomLevel())
	}
}

// Quick clicks: every SetZoom goes to the latest level, so the window ends
// where the setting does.
func TestUIZoomLatestWins(t *testing.T) {
	useTempShellPrefs(t)
	win := &fakeZoomWindow{got: make(chan float64, 64)}
	levels := []string{"110", "125", "100", "110", "125"}
	for _, l := range levels {
		handleUIZoomMessage(win, "qiao:ui-zoom:"+l)
	}
	var last float64
	for range levels {
		select {
		case last = <-win.got:
		case <-time.After(2 * time.Second):
			t.Fatal("window not zoomed")
		}
	}
	if last != 1.25 || currentUIZoom() != 1.25 || uiZoomLevel() != 125 {
		t.Errorf("last zoom %v, applied %v, stored %d; want 125%%", last, currentUIZoom(), uiZoomLevel())
	}
	// Navigation re-applies the same level; none picked leaves it alone.
	applyUIZoom(win)
	if z := <-win.got; z != 1.25 {
		t.Errorf("re-applied %v", z)
	}
	uiZoomWanted.Store(0)
	clearShellPrefs(shellPrefUIZoom)
	applyUIZoom(win)
	select {
	case z := <-win.got:
		t.Errorf("never picked: zoomed to %v", z)
	default:
	}
}

func TestUIZoomOptions(t *testing.T) {
	useTempShellPrefs(t)
	var opts application.WebviewWindowOptions
	uiZoomOptions(&opts)
	if opts.Zoom != 0 {
		t.Errorf("unset pref: Zoom %v, want 0 (Wails' default)", opts.Zoom)
	}
	storeShellPref(shellPrefUIZoom, "110")
	uiZoomOptions(&opts)
	if opts.Zoom != 1.1 || currentUIZoom() != 1.1 {
		t.Errorf("110: Zoom %v, applied %v", opts.Zoom, currentUIZoom())
	}
}

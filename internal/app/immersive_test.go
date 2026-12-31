package app

import (
	"strings"
	"testing"
)

func TestImmersiveJSEnablesDarwinLayout(t *testing.T) {
	if !strings.Contains(immersiveJS, `setAttribute("data-platform", "darwin")`) {
		t.Fatal("must switch the web UI to its darwin layout")
	}
	if !strings.Contains(immersiveJS, `/detectEnvironment/`) {
		t.Fatal("must keep the shortcuts plugin out of its Electron desktop runtime")
	}
	for _, msg := range []string{`"wails:drag"`, `"wails:drag:doubleclick"`} {
		if !strings.Contains(immersiveJS, msg) {
			t.Fatalf("must post %s for drag rows", msg)
		}
	}
	for _, sel := range []string{"[data-window-drag]", "button", "[class*='_leadingSeat']", "[data-window-drag-recall]", "[tabindex]:not([data-dockkit-pane])"} {
		if !strings.Contains(immersiveJS, sel) {
			t.Fatalf("drag rule must cover %s", sel)
		}
	}
}

// Pages portaled outside #root (the settings page) drag the window from
// their [data-window-drag] rows only when their root opts in with
// [data-window-drag-page]; there the page's own dialog role does not block it.
func TestImmersiveJSDragsOptedInPages(t *testing.T) {
	for _, want := range []string{
		`row.closest("[data-window-drag-page]")`,
		`if (root && root.contains(row)) return !block;`,
		`!(block && row.contains(block))`,
		".qu-input",
	} {
		if !strings.Contains(immersiveJS, want) {
			t.Fatalf("drag rule lost %s", want)
		}
	}
}

func TestFullscreenFlagJS(t *testing.T) {
	if !strings.Contains(fullscreenFlagJS(true), `setAttribute("data-fullscreen"`) {
		t.Fatal("entering full screen must set data-fullscreen")
	}
	if !strings.Contains(fullscreenFlagJS(false), `removeAttribute("data-fullscreen")`) {
		t.Fatal("leaving full screen must clear data-fullscreen")
	}
}

func TestPanelRadiusFollowsTheWindowCorner(t *testing.T) {
	t.Setenv("QIAO_WINDOW_RADIUS", "")
	cases := []struct {
		reported float64
		major    int
		want     string
	}{
		{16, 27, `"10px"`},
		{26, 26, `"20px"`},
		{-1, 26, `"20px"`}, // private property gone: macOS 26's toolbar windows
		{-1, 15, `"10px"`},
		{4, 27, `"6px"`},   // never sharper than 6
		{60, 27, `"24px"`}, // nor rounder than 24
	}
	for _, c := range cases {
		got := panelRadiusJS(macWindowRadius(c.reported, c.major))
		if !strings.Contains(got, "--qiao-panel-radius") || !strings.Contains(got, c.want) {
			t.Errorf("reported %v on macOS %d: %s, want %s", c.reported, c.major, got, c.want)
		}
	}
	t.Setenv("QIAO_WINDOW_RADIUS", "26")
	if got := panelRadiusJS(macWindowRadius(16, 27)); !strings.Contains(got, `"20px"`) {
		t.Errorf("QIAO_WINDOW_RADIUS=26 gave %s, want 20px", got)
	}
}

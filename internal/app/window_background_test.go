package app

import (
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func TestBackgroundGateUntrackedIsReady(t *testing.T) {
	g := &backgroundGate{state: map[any]*backgroundState{}}
	if !g.request("w", application.NewRGB(1, 2, 3)) {
		t.Fatal("untracked window should be set immediately")
	}
	if _, ok := g.markReady("w"); ok {
		t.Fatal("untracked window owes nothing")
	}
}

func TestBackgroundGateDefersUntilReady(t *testing.T) {
	g := &backgroundGate{state: map[any]*backgroundState{}}
	g.track("w")
	if g.request("w", application.NewRGB(255, 255, 255)) {
		t.Fatal("not-ready window must not be set")
	}
	if g.request("w", application.NewRGB(6, 7, 15)) {
		t.Fatal("not-ready window must not be set")
	}
	c, ok := g.markReady("w")
	if !ok || c != application.NewRGB(6, 7, 15) {
		t.Fatalf("ready should hand back the latest colour, got %v %v", c, ok)
	}
	if _, ok := g.markReady("w"); ok {
		t.Fatal("second ready (later navigation) owes nothing")
	}
	if !g.request("w", application.NewRGB(1, 1, 1)) {
		t.Fatal("ready window should be set immediately")
	}
}

func TestBackgroundGateReadyWithoutRequest(t *testing.T) {
	g := &backgroundGate{state: map[any]*backgroundState{}}
	g.track("w")
	if _, ok := g.markReady("w"); ok {
		t.Fatal("nothing was requested, nothing to set")
	}
	g.track("w") // re-tracking must not reset a ready window
	if !g.request("w", application.NewRGB(1, 1, 1)) {
		t.Fatal("ready window should stay ready")
	}
}

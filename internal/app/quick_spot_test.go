package app

import (
	"strings"
	"testing"
)

func TestQuickSpot(t *testing.T) {
	area := pointerRect{X: 0, Y: 25, W: 1440, H: 800}
	home := quickHome(area)
	if x, y := home.origin(area, 320, 82); x != 560 || y != 25+800-quickBottomGap-82 {
		t.Fatalf("the usual place: %d,%d", x, y)
	}
	for _, bad := range []string{"", "x", "0.5,0.5", "0.5,0.5,left", "2,0.5,top", "NaN,0.5,top", "0.5,-1,bottom"} {
		if got := quickAnchorIn(area, bad); got != home {
			t.Errorf("%q: %+v, want the usual place", bad, got)
		}
	}
	// Let go near the usual place: back there, and nothing kept.
	if a := quickDropped(area, 560+20, 729-20, 320, 82); a != home || a.saved(area) != "" {
		t.Errorf("near the usual place: %+v %q", a, a.saved(area))
	}
	// The lower half holds on to its bottom edge, the upper to its top one.
	low := quickDropped(area, 100, 600, 320, 82)
	if low.top || low.x != 260 || low.y != 682 {
		t.Errorf("lower half: %+v", low)
	}
	if x, y := low.origin(area, 320, 282); x != 100 || y != 400 {
		t.Errorf("grows upward: %d,%d", x, y)
	}
	high := quickDropped(area, 100, 100, 320, 82)
	if !high.top || high.y != 100 {
		t.Errorf("upper half: %+v", high)
	}
	if x, y := high.origin(area, 320, 282); x != 100 || y != 100 {
		t.Errorf("grows downward: %d,%d", x, y)
	}
	// Dropped partly outside: all of it back on screen; growing too.
	edge := quickDropped(area, 1300, 10, 320, 82)
	if x, y := edge.origin(area, 320, 82); x != 1120 || y != 25 {
		t.Errorf("past the corner: %d,%d", x, y)
	}
	if x, _ := edge.origin(area, 640, 82); x != 800 {
		t.Errorf("wider at the edge: %d", x)
	}
	if x, y := edge.origin(area, 2000, 2000); x != 0 || y != 25 {
		t.Errorf("larger than the screen: %d,%d", x, y)
	}
	// Kept as parts of the screen: alike on another one, the same on this one.
	saved := high.saved(area)
	if !strings.HasSuffix(saved, ",top") {
		t.Fatalf("saved %q", saved)
	}
	if x, y := quickAnchorIn(area, saved).origin(area, 320, 82); x != 100 || y != 100 {
		t.Errorf("again on this screen: %d,%d (%q)", x, y, saved)
	}
	other := pointerRect{X: 1440, Y: -200, W: 2880, H: 1600}
	if a := quickAnchorIn(other, saved); a.x != 1440+2*260 && (a.x < 1959 || a.x > 1961) || a.y < -51 || a.y > -49 || !a.top {
		t.Errorf("on another screen: %+v", a)
	}
}

// Without the button down there is nothing to drag, and a closed box stays.
func TestQuickDragNeedsTheButton(t *testing.T) {
	q := &quickPanel{hub: newQuickHub()}
	q.drag()
	if q.dragging.Load() || q.anchored {
		t.Fatal("dragging a closed box")
	}
}

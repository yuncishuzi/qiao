package app

// Where the quick box sits: the bottom middle of the screen, until the user
// drags it elsewhere (user 12-31: it covered what they were looking at).

import (
	"fmt"
	"log"
	"math"
	"time"
)

const (
	// shellPrefQuickSpot: where the box was dragged to, as parts of the
	// visible screen ("x,y,top|bottom": the middle of the box, and the edge it
	// holds on to), so it lands alike on another screen. "": the usual place.
	shellPrefQuickSpot = "quick-spot"
	// quickSpotSnap: let go this close to the usual place, it goes there.
	quickSpotSnap  = 28
	quickDragEvery = 8 * time.Millisecond
	// quickDragMax ends a drag whose button was never seen going up.
	quickDragMax = 60 * time.Second
)

// quickAnchor is the point the box holds on to as it grows: the middle of its
// bottom edge, or with top of its top edge.
type quickAnchor struct {
	x, y float64
	top  bool
}

// quickHome is the usual place.
func quickHome(area pointerRect) quickAnchor {
	return quickAnchor{x: area.X + area.W/2, y: area.Y + area.H - quickBottomGap}
}

// quickAnchorIn reads the place kept in the prefs for that screen; anything
// unreadable is the usual place.
func quickAnchorIn(area pointerRect, saved string) quickAnchor {
	var fx, fy float64
	var edge string
	if n, err := fmt.Sscanf(saved, "%f,%f,%s", &fx, &fy, &edge); err != nil || n != 3 || (edge != "top" && edge != "bottom") {
		return quickHome(area)
	}
	if !(fx >= 0 && fx <= 1 && fy >= 0 && fy <= 1) {
		return quickHome(area)
	}
	return quickAnchor{x: area.X + fx*area.W, y: area.Y + fy*area.H, top: edge == "top"}
}

// saved is how the prefs keep it.
func (a quickAnchor) saved(area pointerRect) string {
	if area.W <= 0 || area.H <= 0 || a == quickHome(area) {
		return ""
	}
	edge := "bottom"
	if a.top {
		edge = "top"
	}
	part := func(v float64) float64 { return min(max(v, 0), 1) }
	return fmt.Sprintf("%.4f,%.4f,%s", part((a.x-area.X)/area.W), part((a.y-area.Y)/area.H), edge)
}

// free is the box's top left corner at that size, wherever that is.
func (a quickAnchor) free(w, h int) (int, int) {
	y := a.y
	if !a.top {
		y -= float64(h)
	}
	return int(math.Round(a.x - float64(w)/2)), int(math.Round(y))
}

// origin is free kept inside the visible screen (its top left first, when the
// box is larger).
func (a quickAnchor) origin(area pointerRect, w, h int) (int, int) {
	x, y := a.free(w, h)
	if area.W <= 0 || area.H <= 0 {
		return x, y
	}
	left, top := int(math.Ceil(area.X)), int(math.Ceil(area.Y))
	right, bottom := int(area.X+area.W), int(area.Y+area.H)
	return max(min(x, right-w), left), max(min(y, bottom-h), top)
}

// quickDropped is the anchor of a box let go at x, y: the usual place when
// close to it, else its top edge in the upper half of the screen (it grows
// down from there) and its bottom edge in the lower.
func quickDropped(area pointerRect, x, y, w, h int) quickAnchor {
	home := quickHome(area)
	bottom := float64(y + h)
	if math.Abs(float64(x)+float64(w)/2-home.x) <= quickSpotSnap && math.Abs(bottom-home.y) <= quickSpotSnap {
		return home
	}
	a := quickAnchor{x: float64(x) + float64(w)/2, y: bottom}
	if float64(y)+float64(h)/2 < area.Y+area.H/2 {
		a.y, a.top = float64(y), true
	}
	ox, oy := a.origin(area, w, h)
	a.x, a.y = float64(ox)+float64(w)/2, float64(oy)
	if !a.top {
		a.y += float64(h)
	}
	return a
}

func (q *quickPanel) onTop() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.at.top
}

// drag moves the box with the mouse until the button goes up, then keeps
// where it is for the next times. On its own goroutine; it never holds opMu
// while the mouse moves, so the shortcut and Esc work meanwhile.
func (q *quickPanel) drag() {
	if !quickMouseDown() || q.state.Load() == quickClosed || !q.dragging.CompareAndSwap(false, true) {
		return
	}
	defer q.dragging.Store(false)
	cx, cy, ok := quickCursor()
	q.mu.Lock()
	win := q.win
	// From where it is drawn (kept on screen), not from the anchor.
	x, y := q.at.origin(q.area, q.width, q.height)
	if q.at.top {
		q.at.y = float64(y)
	} else {
		q.at.y = float64(y + q.height)
	}
	q.at.x = float64(x) + float64(q.width)/2
	dx, dy := q.at.x-cx, q.at.y-cy
	anchored := q.anchored
	q.mu.Unlock()
	if !ok || win == nil || !anchored {
		return
	}
	tick := time.NewTicker(quickDragEvery)
	defer tick.Stop()
	lastX, lastY := cx, cy
	for end := time.Now().Add(quickDragMax); quickMouseDown() && time.Now().Before(end); <-tick.C {
		if q.state.Load() == quickClosed {
			return
		}
		nx, ny, ok := quickCursor()
		if !ok || nx == lastX && ny == lastY {
			continue
		}
		lastX, lastY = nx, ny
		q.mu.Lock()
		q.at.x, q.at.y = nx+dx, ny+dy
		w, h := q.width, q.height
		px, py := q.at.free(w, h)
		q.mu.Unlock()
		quickSetBounds(win, px, py, w, h)
	}
	area, ok := quickWorkArea(lastX, lastY)
	q.opMu.Lock()
	defer q.opMu.Unlock()
	if q.state.Load() == quickClosed {
		return
	}
	q.mu.Lock()
	if !ok {
		area = q.area
	}
	w, h := q.width, q.height
	px, py := q.at.free(w, h)
	q.at, q.area = quickDropped(area, px, py, w, h), area
	at := q.at
	px, py = at.origin(area, w, h)
	q.mu.Unlock()
	q.dragging.Store(false)
	quickSetBounds(win, px, py, w, h)
	q.hub.publish(quickEvent{Kind: "side", Top: at.top})
	storeShellPref(shellPrefQuickSpot, at.saved(area))
	log.Printf("quick: the box was dragged; it opens there from now on")
}

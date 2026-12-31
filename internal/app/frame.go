package app

import (
	"encoding/json"
	"log"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"
)

// windowFrame is where the user last left the window, in Wails' global
// coordinates (logical points, top-left of the primary screen at 0,0).
type windowFrame struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

const (
	// minFrameWidth/Height is the smallest the window can be dragged to
	// (WebviewWindowOptions.MinWidth/MinHeight) and the smallest saved frame
	// reused. Below dsh's 767px breakpoint the UI already switches to its
	// narrow layout; under ~640 the composer and heatmap get cut off.
	minFrameWidth  = 640
	minFrameHeight = 480
	// frameSaveDelay batches the burst of move/resize events a drag sends.
	frameSaveDelay = 500 * time.Millisecond
	// frameMinVisible is how much of the window must overlap a screen's work
	// area for the saved place to be reused (a display may have gone away).
	frameMinVisible = 100
)

func windowFramePath() string {
	return filepath.Join(roamingDir(), "window.json")
}

func loadWindowFrame() (windowFrame, bool) {
	b, err := os.ReadFile(windowFramePath())
	if err != nil {
		return windowFrame{}, false
	}
	var f windowFrame
	if json.Unmarshal(b, &f) != nil || !f.valid() {
		return windowFrame{}, false
	}
	return f, true
}

func saveWindowFrame(f windowFrame) error {
	b, err := json.Marshal(f)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(roamingDir(), 0o755); err != nil {
		return err
	}
	return writeFileAtomic(windowFramePath(), string(b), 0o644)
}

func (f windowFrame) valid() bool {
	return f.Width >= minFrameWidth && f.Height >= minFrameHeight
}

// onScreen reports whether enough of f lies on one of the work areas.
func (f windowFrame) onScreen(areas []application.Rect) bool {
	for _, a := range areas {
		w := min(f.X+f.Width, a.X+a.Width) - max(f.X, a.X)
		h := min(f.Y+f.Height, a.Y+a.Height) - max(f.Y, a.Y)
		if w >= frameMinVisible && h >= frameMinVisible {
			return true
		}
	}
	return false
}

// workAreas lists every screen's work area, the primary screen's first.
func workAreas(app *application.App) []application.Rect {
	if app == nil || app.Screen == nil {
		return nil
	}
	screens := app.Screen.GetAll()
	areas := make([]application.Rect, 0, len(screens))
	for _, s := range screens {
		if s.IsPrimary {
			areas = append([]application.Rect{s.WorkArea}, areas...)
		} else {
			areas = append(areas, s.WorkArea)
		}
	}
	return areas
}

// overlap is how much of f lies on a (0 when they do not meet).
func (f windowFrame) overlap(a application.Rect) int {
	w := min(f.X+f.Width, a.X+a.Width) - max(f.X, a.X)
	h := min(f.Y+f.Height, a.Y+a.Height) - max(f.Y, a.Y)
	if w <= 0 || h <= 0 {
		return 0
	}
	return w * h
}

// fitFrame keeps f no larger than the work area it is mostly on (the first
// area, the primary screen's, when it is on none) and moves it inside that
// area when the shrink or a smaller screen left it hanging over an edge. A
// frame larger than the screen opened as one that filled it, its resize
// edges off screen, and the caption took it for maximised (fbk_4rUrNQ7,
// 2026-11-19: a maximised 1551x839 saved on a 1536x824 work area). The
// second result reports whether f changed.
func fitFrame(f windowFrame, areas []application.Rect) (windowFrame, bool) {
	if len(areas) == 0 {
		return f, false
	}
	area, best := areas[0], 0
	for _, a := range areas {
		if o := f.overlap(a); o > best {
			area, best = a, o
		}
	}
	if area.Width <= 0 || area.Height <= 0 {
		return f, false
	}
	if f.Width <= area.Width && f.Height <= area.Height {
		return f, false
	}
	g := f
	g.Width = max(min(f.Width, area.Width), min(minFrameWidth, area.Width))
	g.Height = max(min(f.Height, area.Height), min(minFrameHeight, area.Height))
	g.X = min(max(g.X, area.X), area.X+area.Width-g.Width)
	g.Y = min(max(g.Y, area.Y), area.Y+area.Height-g.Height)
	return g, true
}

// placeFromSaved opens a new window where the last one was left, made to fit
// the screen it was on.
func placeFromSaved(opts *application.WebviewWindowOptions, areas []application.Rect) {
	f, ok := loadWindowFrame()
	if !ok {
		return
	}
	f, _ = fitFrame(f, areas)
	opts.Width, opts.Height = f.Width, f.Height
	opts.InitialPosition = application.WindowXY
	opts.X, opts.Y = f.X, f.Y
}

// keepOnScreen fits win into the screen it is on and centres it when its
// place is off every screen, e.g. the external display it was on is
// unplugged. Call it before the first Show.
func keepOnScreen(app *application.App, win *application.WebviewWindow) {
	areas := workAreas(app)
	if len(areas) == 0 {
		return
	}
	b := win.Bounds()
	f := windowFrame{X: b.X, Y: b.Y, Width: b.Width, Height: b.Height}
	if !f.onScreen(areas) {
		if a := areas[0]; f.Width > a.Width || f.Height > a.Height {
			win.SetSize(min(f.Width, a.Width), min(f.Height, a.Height))
		}
		win.Center()
		return
	}
	if g, changed := fitFrame(f, areas); changed {
		win.SetBounds(application.Rect{X: g.X, Y: g.Y, Width: g.Width, Height: g.Height})
	}
}

// rememberFrame saves win's place shortly after the user moves or resizes it.
// Full screen, maximised and minimised frames are skipped so the next launch
// opens as a normal window: on Windows a maximised frame is the work area
// plus the hidden borders, larger than the screen (fbk_4rUrNQ7).
func rememberFrame(win *application.WebviewWindow) {
	var mu sync.Mutex
	var timer *time.Timer
	save := func() {
		if win.IsFullscreen() || win.IsMaximised() || win.IsMinimised() {
			return
		}
		// Dev builds: the debug menu has the window at a test width; the size
		// to come back to is the one from before (devhost_dev.go).
		if devFrameHeld() {
			return
		}
		b := win.Bounds()
		f := windowFrame{X: b.X, Y: b.Y, Width: b.Width, Height: b.Height}
		if !f.valid() {
			return
		}
		if err := saveWindowFrame(f); err != nil {
			log.Printf("save window frame: %v", err)
		}
	}
	changed := func(*application.WindowEvent) {
		mu.Lock()
		defer mu.Unlock()
		if timer != nil {
			timer.Stop()
		}
		timer = time.AfterFunc(frameSaveDelay, save)
	}
	for _, e := range []events.WindowEventType{
		events.Mac.WindowDidMove, events.Mac.WindowDidResize,
		events.Windows.WindowDidMove, events.Windows.WindowDidResize,
	} {
		win.OnWindowEvent(e, changed)
	}
}

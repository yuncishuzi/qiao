package app

import (
	"os"
	"testing"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func useTempConfigDir(t *testing.T) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("AppData", home)
}

func TestWindowFrameRoundTrip(t *testing.T) {
	useTempConfigDir(t)
	if _, ok := loadWindowFrame(); ok {
		t.Fatal("no file yet, want no frame")
	}
	want := windowFrame{X: -1200, Y: 40, Width: 1100, Height: 700}
	if err := saveWindowFrame(want); err != nil {
		t.Fatal(err)
	}
	got, ok := loadWindowFrame()
	if !ok || got != want {
		t.Fatalf("got %+v %v, want %+v", got, ok, want)
	}
}

func TestLoadWindowFrameRejectsBadFiles(t *testing.T) {
	useTempConfigDir(t)
	for _, body := range []string{"not json", `{"x":0,"y":0,"width":10,"height":10}`} {
		if err := os.MkdirAll(dshGoDir(), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(windowFramePath(), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		if f, ok := loadWindowFrame(); ok {
			t.Errorf("%q: got %+v, want no frame", body, f)
		}
	}
}

func TestPlaceFromSaved(t *testing.T) {
	useTempConfigDir(t)
	opts := application.WebviewWindowOptions{Width: 1280, Height: 800}
	placeFromSaved(&opts, nil)
	if opts.InitialPosition != application.WindowCentered || opts.Width != 1280 {
		t.Fatalf("without a saved frame, want defaults; got %+v", opts)
	}
	if err := saveWindowFrame(windowFrame{X: 100, Y: 60, Width: 900, Height: 600}); err != nil {
		t.Fatal(err)
	}
	placeFromSaved(&opts, nil)
	if opts.InitialPosition != application.WindowXY || opts.X != 100 || opts.Y != 60 ||
		opts.Width != 900 || opts.Height != 600 {
		t.Fatalf("got %+v", opts)
	}
	// fbk_4rUrNQ7: a maximised frame saved on a 125% 1080p screen opens fitted.
	if err := saveWindowFrame(windowFrame{X: -8, Y: -8, Width: 1551, Height: 839}); err != nil {
		t.Fatal(err)
	}
	placeFromSaved(&opts, []application.Rect{{X: 0, Y: 0, Width: 1536, Height: 824}})
	if opts.X != 0 || opts.Y != 0 || opts.Width != 1536 || opts.Height != 824 {
		t.Fatalf("oversized frame not fitted: %+v", opts)
	}
}

func TestFitFrame(t *testing.T) {
	areas := []application.Rect{
		{X: 0, Y: 0, Width: 1536, Height: 824},
		{X: 1536, Y: 0, Width: 1920, Height: 1040},
	}
	cases := []struct {
		name    string
		f       windowFrame
		want    windowFrame
		changed bool
	}{
		{"fits", windowFrame{X: 100, Y: 50, Width: 1280, Height: 760}, windowFrame{X: 100, Y: 50, Width: 1280, Height: 760}, false},
		{"exactly the work area", windowFrame{X: 0, Y: 0, Width: 1536, Height: 824}, windowFrame{X: 0, Y: 0, Width: 1536, Height: 824}, false},
		{"maximised frame saved", windowFrame{X: -8, Y: -8, Width: 1551, Height: 839}, windowFrame{X: 0, Y: 0, Width: 1536, Height: 824}, true},
		{"only too tall", windowFrame{X: 200, Y: 100, Width: 1000, Height: 900}, windowFrame{X: 200, Y: 0, Width: 1000, Height: 824}, true},
		{"from a larger screen onto the second", windowFrame{X: 1600, Y: 20, Width: 2400, Height: 1300}, windowFrame{X: 1536, Y: 0, Width: 1920, Height: 1040}, true},
		{"off every screen fits the primary", windowFrame{X: -5000, Y: 0, Width: 2000, Height: 1000}, windowFrame{X: 0, Y: 0, Width: 1536, Height: 824}, true},
	}
	for _, c := range cases {
		got, changed := fitFrame(c.f, areas)
		if got != c.want || changed != c.changed {
			t.Errorf("%s: got %+v, %v; want %+v, %v", c.name, got, changed, c.want, c.changed)
		}
	}
	if got, changed := fitFrame(windowFrame{Width: 9999, Height: 9999}, nil); changed || got.Width != 9999 {
		t.Errorf("no screens: got %+v, %v", got, changed)
	}
}

func TestWindowFrameOnScreen(t *testing.T) {
	areas := []application.Rect{
		{X: 0, Y: 25, Width: 1440, Height: 875},
		{X: 1440, Y: 0, Width: 1920, Height: 1080},
	}
	cases := []struct {
		name string
		f    windowFrame
		want bool
	}{
		{"main screen", windowFrame{X: 100, Y: 100, Width: 1280, Height: 800}, true},
		{"second screen", windowFrame{X: 2000, Y: 100, Width: 1280, Height: 800}, true},
		{"across both", windowFrame{X: 1000, Y: 100, Width: 1280, Height: 800}, true},
		{"unplugged left display", windowFrame{X: -1500, Y: 100, Width: 1280, Height: 800}, false},
		{"barely peeking in", windowFrame{X: -1230, Y: 100, Width: 1280, Height: 800}, false},
		{"below everything", windowFrame{X: 100, Y: 1200, Width: 1280, Height: 800}, false},
	}
	for _, c := range cases {
		if got := c.f.onScreen(areas); got != c.want {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
}

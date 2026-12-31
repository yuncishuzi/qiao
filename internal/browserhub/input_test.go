package browserhub

import (
	"image"
	"image/color"
	"math"
	"math/rand/v2"
	"strings"
	"testing"
)

func winTestRand(seed uint64) winRand {
	r := rand.New(rand.NewPCG(seed, seed^0x9e3779b97f4a7c15))
	return func(lo, hi float64) float64 { return lo + r.Float64()*(hi-lo) }
}

func TestWinMousePathEndsOnTarget(t *testing.T) {
	for seed := uint64(0); seed < 200; seed++ {
		for _, human := range []bool{false, true} {
			path := winMousePath(10, 400, 620, 35, human, winTestRand(seed))
			if len(path) < 5 || len(path) > 400 {
				t.Fatalf("seed %d: %d points", seed, len(path))
			}
			last := path[len(path)-1]
			if last.X != 620 || last.Y != 35 {
				t.Fatalf("seed %d: ends at %v", seed, last)
			}
			for i := 1; i < len(path); i++ {
				if path[i].T < path[i-1].T {
					t.Fatalf("seed %d: time goes back at %d", seed, i)
				}
			}
			if last.T > 2.5 {
				t.Fatalf("seed %d: took %.2fs", seed, last.T)
			}
		}
	}
	if p := winMousePath(5, 5, 6, 5, false, winTestRand(1)); len(p) != 1 || p[0].X != 6 {
		t.Fatalf("short hop %v", p)
	}
}

func TestWinDragPath(t *testing.T) {
	for seed := uint64(0); seed < 200; seed++ {
		for _, steps := range []int{1, 8, 12, 40} {
			path := winDragPath(40, 60, 640, 260, steps, 0.5, seed%2 == 0, winTestRand(seed))
			if len(path) != steps {
				t.Fatalf("seed %d: %d moves, want %d", seed, len(path), steps)
			}
			last := path[len(path)-1]
			if last.X != 640 || last.Y != 260 || math.Abs(last.T-0.5) > 1e-9 {
				t.Fatalf("seed %d: ends at %v", seed, last)
			}
			for i := 1; i < len(path); i++ {
				if path[i].T < path[i-1].T {
					t.Fatalf("seed %d: time goes back at %d", seed, i)
				}
			}
			if steps >= 8 && path[0].X == 640 && path[0].Y == 260 {
				t.Fatalf("seed %d: jumped straight to the end", seed)
			}
		}
	}
	if p := winDragPath(5, 5, 300, 5, 0, 0.5, false, winTestRand(1)); len(p) != 1 || p[0].X != 300 {
		t.Fatalf("steps below 1 = %v", p)
	}
}

func TestWinKeys(t *testing.T) {
	cases := map[rune]winKey{
		'a':  {Key: "a", Code: "KeyA", VK: 65, Text: "a"},
		'Q':  {Key: "Q", Code: "KeyQ", VK: 81, Text: "Q", Shift: true},
		'7':  {Key: "7", Code: "Digit7", VK: 55, Text: "7"},
		'@':  {Key: "@", Code: "Digit2", VK: 50, Text: "@", Shift: true},
		')':  {Key: ")", Code: "Digit0", VK: 48, Text: ")", Shift: true},
		' ':  {Key: " ", Code: "Space", VK: 32, Text: " "},
		'?':  {Key: "?", Code: "Slash", VK: 191, Text: "?", Shift: true},
		'\'': {Key: "'", Code: "Quote", VK: 222, Text: "'"},
	}
	for r, want := range cases {
		got, ok := winKeyFor(r)
		if !ok || got != want {
			t.Errorf("%q = %+v %v, want %+v", r, got, ok, want)
		}
	}
	for _, r := range "中é\n😀" {
		if _, ok := winKeyFor(r); ok {
			t.Errorf("%q has a key", r)
		}
	}
	for name := range nativeKeys {
		if _, ok := winNamedKey(name); !ok {
			t.Errorf("named key %q missing", name)
		}
	}
	if k, _ := winNamedKey("Enter"); k.VK != 13 || k.Text != "\r" {
		t.Errorf("Enter %+v", k)
	}
}

func TestWinTypeUnits(t *testing.T) {
	units, end := winTypeUnits("Hi 你好世界呀!", false, winTestRand(3))
	var keys, committed strings.Builder
	last := -1.0
	for _, u := range units {
		if u.At < last {
			t.Fatalf("out of order: %+v", units)
		}
		last = u.At
		if u.Key != nil {
			keys.WriteString(u.Key.Text)
		} else {
			committed.WriteString(u.Commit)
			if n := len([]rune(u.Commit)); n > 6 {
				t.Fatalf("commit of %d characters", n)
			}
		}
	}
	if keys.String() != "Hi !" || committed.String() != "你好世界呀" {
		t.Fatalf("keys %q committed %q", keys.String(), committed.String())
	}
	if end <= last {
		t.Fatalf("ends at %v before the last unit at %v", end, last)
	}
}

func TestWinWheelSteps(t *testing.T) {
	for _, amount := range []float64{0, 37, 300, 5000} {
		parts := winWheelSteps(amount, 800, winTestRand(9))
		if len(parts) < 6 || len(parts) > 30 {
			t.Fatalf("%v: %d steps", amount, len(parts))
		}
		sum := 0.0
		for _, p := range parts {
			sum += p
		}
		if amount > 0 && math.Abs(sum-amount) > 1e-9 {
			t.Fatalf("%v: parts add up to %v", amount, sum)
		}
		if amount == 0 && (sum < 560 || sum > 720) {
			t.Fatalf("default amount %v", sum)
		}
		if parts[0] < parts[len(parts)-2] {
			t.Fatalf("%v: does not slow down: %v", amount, parts)
		}
	}
}

func TestWinDrawMarks(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 400, 300))
	n := winDrawMarks(img, []winMark{
		{Ref: "e12", X: 50, Y: 60, W: 80, H: 30},
		{Ref: "e3", X: 0, Y: 0, W: 20, H: 20}, // tag clipped at the top
		{Ref: "", X: 1, Y: 1, W: 5, H: 5},
		{Ref: "e9", X: 300, Y: 200, W: 0, H: 10},
	}, 2)
	if n != 2 {
		t.Fatalf("drew %d", n)
	}
	if img.RGBAAt(100, 120) != winInk { // top edge of e12 at y=120
		t.Fatalf("no box edge: %v", img.RGBAAt(100, 120))
	}
	if img.RGBAAt(150, 150) != (color.RGBA{}) { // inside the box stays as it was
		t.Fatalf("box filled")
	}
	white := 0
	for y := 90; y < 120; y++ {
		for x := 100; x < 140; x++ {
			if img.RGBAAt(x, y) == (color.RGBA{0xFF, 0xFF, 0xFF, 0xFF}) {
				white++
			}
		}
	}
	if white == 0 {
		t.Fatal("no label text above the box")
	}
}

package browserhub

// The pure parts of the virtual mouse and keyboard on the DevTools protocol:
// the Windows shell's (internal/app/browser_windows_input.go) and the cloud
// computer's (cmd/qiao-browserd): paths, keys, typing rhythm, wheel bursts and
// the marks drawn on screenshots. No build tag, so the tests run anywhere;
// the timings and shapes follow browser_darwin.go's.

import (
	"image"
	"image/color"
	"math"
	"strings"
)

// winRand returns a number in [lo, hi); tests pass a fixed one.
type winRand func(lo, hi float64) float64

// winPathPoint is one sample of the virtual mouse's path: CSS pixels from
// the view's top-left, T seconds from the start.
type winPathPoint struct{ X, Y, T float64 }

// winSegment appends a hand-like move from a to b (qiaoSegment on macOS): a
// cubic curve bowed to one side, minimum-jerk timing, a tremor that dies
// out at both ends, a sample every ~10 ms.
func winSegment(ax, ay, bx, by, duration, tremor, t0 float64, rnd winRand, out []winPathPoint) []winPathPoint {
	dx, dy := bx-ax, by-ay
	d := math.Hypot(dx, dy)
	if d < 1 {
		return out
	}
	ux, uy := dx/d, dy/d
	px, py := -uy, ux
	c1x := ax + ux*d*rnd(0.2, 0.4) + px*d*rnd(-0.22, 0.22)
	c1y := ay + uy*d*rnd(0.2, 0.4) + py*d*rnd(-0.22, 0.22)
	c2x := ax + ux*d*rnd(0.6, 0.85) + px*d*rnd(-0.15, 0.15)
	c2y := ay + uy*d*rnd(0.6, 0.85) + py*d*rnd(-0.15, 0.15)
	f1, f2 := rnd(6, 9), rnd(12, 17)
	p1, p2 := rnd(0, 6.28), rnd(0, 6.28)
	t := 0.0
	for len(out) < 400 {
		t += rnd(0.007, 0.013)
		tau := math.Min(1, t/duration)
		s := tau * tau * tau * (10 - 15*tau + 6*tau*tau)
		m := 1 - s
		x := m*m*m*ax + 3*m*m*s*c1x + 3*m*s*s*c2x + s*s*s*bx
		y := m*m*m*ay + 3*m*m*s*c1y + 3*m*s*s*c2y + s*s*s*by
		shake := tremor * math.Sin(math.Pi*tau) * (math.Sin(2*math.Pi*f1*t+p1) + 0.5*math.Sin(2*math.Pi*f2*t+p2))
		if tau >= 1 {
			out = append(out, winPathPoint{bx, by, t0 + t})
			break
		}
		out = append(out, winPathPoint{x + px*shake, y + py*shake, t0 + t})
	}
	return out
}

// winHoverStart is where a hover's path starts: the pointer's place, or,
// when it already rests on (or right next to) the target, a point about 60
// CSS pixels away inside the w×h page (up, else down, left, right), so the
// pointer comes in again and the page sees a mouseenter (a menu that
// closed, or a pointer that never left, opens nothing otherwise).
func winHoverStart(fx, fy, tx, ty, w, h float64) (float64, float64) {
	if math.Hypot(fx-tx, fy-ty) >= 24 {
		return fx, fy
	}
	const d = 60
	switch {
	case ty-d >= 0:
		return tx, ty - d
	case ty+d < h:
		return tx, ty + d
	case tx-d >= 0:
		return tx - d, ty
	default:
		return math.Min(tx+d, w-1), ty
	}
}

// winMousePath is the virtual mouse's way from one point to another
// (qiaoMousePath): duration by Fitts's law, now and then an overshoot with a
// short correction back; careful moves are slower and shakier. The last
// point is always the target.
func winMousePath(fx, fy, tx, ty float64, human bool, rnd winRand) []winPathPoint {
	dx, dy := tx-fx, ty-fy
	d := math.Hypot(dx, dy)
	if d < 2 {
		return []winPathPoint{{tx, ty, 0}}
	}
	a, b := 0.08, 0.11
	if human {
		a, b = 0.12, 0.16
	}
	duration := math.Min(1.4, math.Max(0.12, (a+b*math.Log2(d/24+1))*rnd(0.85, 1.2)))
	tremor := rnd(0.4, 0.9)
	chance := 0.25
	if human {
		tremor = rnd(0.8, 1.6)
		chance = 0.45
	}
	if !(d > 120 && rnd(0, 1) < chance) {
		return winSegment(fx, fy, tx, ty, duration, tremor, 0, rnd, nil)
	}
	ux, uy := dx/d, dy/d
	past := d * rnd(0.04, 0.1)
	side := d * rnd(-0.03, 0.03)
	ox, oy := tx+ux*past-uy*side, ty+uy*past+ux*side
	out := winSegment(fx, fy, ox, oy, duration*0.85, tremor, 0, rnd, nil)
	t0 := 0.0
	if len(out) > 0 {
		t0 = out[len(out)-1].T + rnd(0.03, 0.08)
	}
	out = winSegment(ox, oy, tx, ty, rnd(0.1, 0.18), tremor*0.5, t0, rnd, out)
	if len(out) == 0 || out[len(out)-1].X != tx || out[len(out)-1].Y != ty {
		out = append(out, winPathPoint{tx, ty, t0})
	}
	return out
}

// winDragPath is the way of a held button from one point to another
// (dragFrom: on macOS): the hand-like path thinned to steps points and
// stretched over duration seconds, keeping its slow start and end. The last
// point is always the target.
func winDragPath(fx, fy, tx, ty float64, steps int, duration float64, human bool, rnd winRand) []winPathPoint {
	steps = max(1, min(steps, 100))
	path := winMousePath(fx, fy, tx, ty, human, rnd)
	m := len(path)
	span := path[m-1].T
	out := make([]winPathPoint, 0, steps)
	for k := 1; k <= steps; k++ {
		i := 0
		if m > 1 {
			i = int(math.Round(float64(k) * float64(m-1) / float64(steps)))
		}
		p := path[i]
		at := float64(k) / float64(steps)
		if m > 1 && span > 0 {
			at = p.T / span
		}
		if k == steps {
			p.X, p.Y = tx, ty
		}
		out = append(out, winPathPoint{p.X, p.Y, at * duration})
	}
	return out
}

// winKey is one key as the DevTools protocol's Input.dispatchKeyEvent takes
// it: key (KeyboardEvent.key), code (KeyboardEvent.code), the Windows
// virtual-key code, the text it types ("" for none) and whether Shift is
// held for it.
type winKey struct {
	Key, Code string
	VK        int
	Text      string
	Shift     bool
}

// US-layout punctuation: character → (code, virtual key, unshifted, shifted).
var winPunct = []struct {
	code   string
	vk     int
	plain, // unshifted character
	shifted byte
}{
	{"Semicolon", 186, ';', ':'}, {"Equal", 187, '=', '+'}, {"Comma", 188, ',', '<'},
	{"Minus", 189, '-', '_'}, {"Period", 190, '.', '>'}, {"Slash", 191, '/', '?'},
	{"Backquote", 192, '`', '~'}, {"BracketLeft", 219, '[', '{'}, {"Backslash", 220, '\\', '|'},
	{"BracketRight", 221, ']', '}'}, {"Quote", 222, '\'', '"'},
}

const winShiftedDigits = ")!@#$%^&*("

// winKeyFor maps a printable ASCII character to its US-layout key; ok is
// false for anything else (typed through Input.insertText instead).
func winKeyFor(r rune) (winKey, bool) {
	switch {
	case r >= 'a' && r <= 'z':
		up := string(r - 'a' + 'A')
		return winKey{Key: string(r), Code: "Key" + up, VK: int(r - 'a' + 'A'), Text: string(r)}, true
	case r >= 'A' && r <= 'Z':
		return winKey{Key: string(r), Code: "Key" + string(r), VK: int(r), Text: string(r), Shift: true}, true
	case r >= '0' && r <= '9':
		return winKey{Key: string(r), Code: "Digit" + string(r), VK: int(r), Text: string(r)}, true
	case r == ' ':
		return winKey{Key: " ", Code: "Space", VK: 32, Text: " "}, true
	}
	if i := strings.IndexRune(winShiftedDigits, r); i >= 0 && r < 128 {
		return winKey{Key: string(r), Code: "Digit" + string(rune('0'+i)), VK: '0' + i, Text: string(r), Shift: true}, true
	}
	for _, p := range winPunct {
		if r == rune(p.plain) {
			return winKey{Key: string(r), Code: p.code, VK: p.vk, Text: string(r)}, true
		}
		if r == rune(p.shifted) {
			return winKey{Key: string(r), Code: p.code, VK: p.vk, Text: string(r), Shift: true}, true
		}
	}
	return winKey{}, false
}

// winNamedKey maps the key names the agent presses (KeyboardEvent.key, as
// pressKey on macOS) to keys.
func winNamedKey(name string) (winKey, bool) {
	switch name {
	case "Enter":
		return winKey{Key: "Enter", Code: "Enter", VK: 13, Text: "\r"}, true
	case "Tab":
		return winKey{Key: "Tab", Code: "Tab", VK: 9}, true
	case "Space":
		return winKey{Key: " ", Code: "Space", VK: 32, Text: " "}, true
	case "Backspace":
		return winKey{Key: "Backspace", Code: "Backspace", VK: 8}, true
	case "Escape":
		return winKey{Key: "Escape", Code: "Escape", VK: 27}, true
	case "Delete":
		return winKey{Key: "Delete", Code: "Delete", VK: 46}, true
	case "ArrowLeft":
		return winKey{Key: "ArrowLeft", Code: "ArrowLeft", VK: 37}, true
	case "ArrowUp":
		return winKey{Key: "ArrowUp", Code: "ArrowUp", VK: 38}, true
	case "ArrowRight":
		return winKey{Key: "ArrowRight", Code: "ArrowRight", VK: 39}, true
	case "ArrowDown":
		return winKey{Key: "ArrowDown", Code: "ArrowDown", VK: 40}, true
	case "Home":
		return winKey{Key: "Home", Code: "Home", VK: 36}, true
	case "End":
		return winKey{Key: "End", Code: "End", VK: 35}, true
	case "PageUp":
		return winKey{Key: "PageUp", Code: "PageUp", VK: 33}, true
	case "PageDown":
		return winKey{Key: "PageDown", Code: "PageDown", VK: 34}, true
	}
	return winKey{}, false
}

// winTypeUnit is one step of typing: a key stroke, or text committed at once
// (Chinese and the like, a few characters at a time, as an input method
// does). At is seconds from the start; Hold how long a key stays down.
type winTypeUnit struct {
	Key    *winKey
	Commit string
	At     float64
	Hold   float64
}

// winTypeUnits splits text into strokes and commits with typeText's rhythm
// on macOS; it also returns when the last one is done.
func winTypeUnits(text string, human bool, rnd winRand) ([]winTypeUnit, float64) {
	chunk := 3 + int(rnd(0, 4))
	if human {
		chunk = 2 + int(rnd(0, 3))
	}
	var units []winTypeUnit
	var run strings.Builder
	runChars := 0
	flush := func() {
		if run.Len() > 0 {
			units = append(units, winTypeUnit{Commit: run.String()})
			run.Reset()
			runChars = 0
		}
	}
	for _, r := range text {
		if k, ok := winKeyFor(r); ok {
			flush()
			k := k
			units = append(units, winTypeUnit{Key: &k})
			continue
		}
		run.WriteRune(r)
		runChars++
		if runChars >= chunk {
			flush()
		}
	}
	flush()
	t := 0.0
	for i := range units {
		units[i].At = t
		if units[i].Key == nil {
			if human {
				t += rnd(0.25, 0.6)
			} else {
				t += rnd(0.12, 0.3)
			}
			continue
		}
		if human {
			units[i].Hold = rnd(0.04, 0.1)
			t += rnd(0.07, 0.19)
			if rnd(0, 100) < 6 {
				t += rnd(0.25, 0.6)
			}
		} else {
			units[i].Hold = rnd(0.03, 0.07)
			t += rnd(0.04, 0.1)
		}
	}
	return units, t + 0.12
}

// winWheelSteps spreads a scroll of amount CSS pixels (0: most of a view
// height h) over a burst of wheel events that slow down at the end, like a
// flick on a trackpad (wheelBy on macOS). The parts add up to the amount.
func winWheelSteps(amount, h float64, rnd winRand) []float64 {
	amount = math.Abs(amount)
	if amount == 0 {
		amount = h * rnd(0.7, 0.9)
	}
	steps := int(math.Min(30, math.Max(6, amount/40)))
	weights := make([]float64, steps)
	sum := 0.0
	for i := range weights {
		weights[i] = math.Pow(1-float64(i)/float64(steps), 1.6) * rnd(0.85, 1.15)
		sum += weights[i]
	}
	parts := make([]float64, steps)
	sent := 0.0
	for i := range parts {
		if i == steps-1 {
			parts[i] = amount - sent
		} else {
			parts[i] = math.Round(amount * weights[i] / sum)
		}
		sent += parts[i]
	}
	return parts
}

// winMark is one target to box on a screenshot (browser_agent.js marks):
// its ref and its box in CSS pixels of the viewport.
type winMark struct {
	Ref string  `json:"ref"`
	X   float64 `json:"x"`
	Y   float64 `json:"y"`
	W   float64 `json:"w"`
	H   float64 `json:"h"`
}

// 3×5 glyphs for the refs' characters ("e" and digits), rows top to bottom,
// three bits each (left = 4).
var winGlyphs = map[rune][5]uint8{
	'0': {7, 5, 5, 5, 7}, '1': {2, 6, 2, 2, 7}, '2': {7, 1, 7, 4, 7}, '3': {7, 1, 7, 1, 7},
	'4': {5, 5, 7, 1, 1}, '5': {7, 4, 7, 1, 7}, '6': {7, 4, 7, 5, 7}, '7': {7, 1, 2, 2, 2},
	'8': {7, 5, 7, 5, 7}, '9': {7, 5, 7, 1, 7}, 'e': {0, 7, 7, 4, 7},
}

var winInk = color.RGBA{0xED, 0x29, 0x5C, 0xFF}

// winDrawMarks boxes every mark on img (k image pixels per CSS pixel) with
// its ref on a tag above it, as the macOS screenshot does; it returns how
// many it drew.
func winDrawMarks(img *image.RGBA, marks []winMark, k float64) int {
	if k <= 0 {
		k = 1
	}
	b := img.Bounds()
	fill := func(x0, y0, x1, y1 int, c color.RGBA) {
		x0, y0 = max(x0, b.Min.X), max(y0, b.Min.Y)
		x1, y1 = min(x1, b.Max.X), min(y1, b.Max.Y)
		for y := y0; y < y1; y++ {
			for x := x0; x < x1; x++ {
				img.SetRGBA(x, y, c)
			}
		}
	}
	line := max(1, int(math.Round(1.5*k)))
	dot := max(1, int(math.Round(1.6*k)))
	pad := max(1, int(math.Round(2*k)))
	drawn := 0
	for _, m := range marks {
		if m.Ref == "" || m.W <= 0 || m.H <= 0 {
			continue
		}
		x0, y0 := int(math.Round(m.X*k)), int(math.Round(m.Y*k))
		x1, y1 := int(math.Round((m.X+m.W)*k)), int(math.Round((m.Y+m.H)*k))
		fill(x0, y0, x1, y0+line, winInk)
		fill(x0, y1-line, x1, y1, winInk)
		fill(x0, y0, x0+line, y1, winInk)
		fill(x1-line, y0, x1, y1, winInk)
		tw := len(m.Ref)*4*dot - dot + 2*pad
		th := 5*dot + 2*pad
		ty := max(0, y0-th)
		fill(x0, ty, x0+tw, ty+th, winInk)
		for i, r := range m.Ref {
			g, ok := winGlyphs[r]
			if !ok {
				continue
			}
			gx := x0 + pad + i*4*dot
			for row, bits := range g {
				for col := 0; col < 3; col++ {
					if bits&(4>>col) != 0 {
						fill(gx+col*dot, ty+pad+row*dot, gx+(col+1)*dot, ty+pad+(row+1)*dot, color.RGBA{0xFF, 0xFF, 0xFF, 0xFF})
					}
				}
			}
		}
		drawn++
	}
	return drawn
}

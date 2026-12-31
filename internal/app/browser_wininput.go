package app

// The pure parts of the Windows browser that only the Windows shell uses:
// the take-over watch, the agent's drawn pointer and OCR word joining. The
// mouse paths, keys, typing rhythm and screenshot marks it shares with the
// cloud computer are in internal/browserhub (input.go). No build tag, so the
// tests run anywhere.

import (
	"image"
	"image/color"
	"math"
	"strings"
	"time"
)

// winTouchJS runs at the start of every document in the agent's isolated
// world (the page cannot see it): it notes when the user last pressed a
// mouse button or a key in the page, for the take-over check
// (browser_windows_agent.go reads it; the DevTools Runtime domain stays off,
// as some sites look for it).
const winTouchJS = `globalThis.__qiaoTouch=0;` +
	`addEventListener("pointerdown",e=>{if(e.isTrusted)globalThis.__qiaoTouch=Date.now()},true);` +
	`addEventListener("keydown",e=>{if(e.isTrusted)globalThis.__qiaoTouch=Date.now()},true);`

// winTouchedByUser: a touch at touch (ms since the epoch, 0: none) is the
// user's when it came after the agent started (since), while none of the
// agent's own presses is on its way (inFlight), and not right after one
// (injected: when the last one was sent, or when the page had handled it).
// The page notes a touch when its handler runs, which on a busy page is long
// after the press was sent: an older 400 ms window from the send alone took
// the agent's own clicks for the user's, and every hand-back was taken back
// at the agent's next click (feedback 2026-12-04, a slow government form).
func winTouchedByUser(touch, since, injected int64, inFlight bool) bool {
	return touch > 0 && !inFlight && touch > since && touch > injected+400
}

// winInjectStale: how long a press with no reply from the page still counts
// as on its way; past it the touch watch works again even if the reply was
// lost.
const winInjectStale = 2 * time.Minute

// The agent's pointer (QiaoAgentPointer on macOS): an arrow from blue to
// violet with a white edge and a soft shadow, its tip at the centre of a
// 48×48 square (CSS pixels), and a ripple around the tip on a click.
const winPointerCSS = 48

var (
	winAgentBlue   = [3]float64{0x47, 0x96, 0xE3}
	winAgentViolet = [3]float64{0x91, 0x77, 0xC7}
	winArrow       = [][2]float64{{0, 0}, {0, 17}, {4.2, 13}, {7.4, 19.6}, {10.2, 18.4}, {7, 11.8}, {12.6, 11.8}}
)

func winInPolygon(x, y float64, poly [][2]float64) bool {
	in := false
	for i, j := 0, len(poly)-1; i < len(poly); j, i = i, i+1 {
		a, b := poly[i], poly[j]
		if (a[1] > y) != (b[1] > y) && x < (b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0] {
			in = !in
		}
	}
	return in
}

func winEdgeDistance(x, y float64, poly [][2]float64) float64 {
	best := math.Inf(1)
	for i, j := 0, len(poly)-1; i < len(poly); j, i = i, i+1 {
		ax, ay, bx, by := poly[j][0], poly[j][1], poly[i][0], poly[i][1]
		dx, dy := bx-ax, by-ay
		t := 0.0
		if l := dx*dx + dy*dy; l > 0 {
			t = math.Max(0, math.Min(1, ((x-ax)*dx+(y-ay)*dy)/l))
		}
		best = math.Min(best, math.Hypot(x-ax-t*dx, y-ay-t*dy))
	}
	return best
}

// winPointerImage draws the pointer at scale (physical pixels per CSS
// pixel), with the click ripple at progress ripple (0 to 1; below 0: none).
// The image is premultiplied RGBA, as image.RGBA is.
func winPointerImage(scale, ripple float64) *image.RGBA {
	if scale <= 0 {
		scale = 1
	}
	size := int(math.Round(winPointerCSS * scale))
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	c := winPointerCSS / 2.0
	const ss = 4 // samples per pixel each way
	for py := 0; py < size; py++ {
		for px := 0; px < size; px++ {
			var r, g, b, a float64
			for sy := 0; sy < ss; sy++ {
				for sx := 0; sx < ss; sx++ {
					// The sample in CSS pixels relative to the tip.
					x := (float64(px)+(float64(sx)+0.5)/ss)/scale - c
					y := (float64(py)+(float64(sy)+0.5)/ss)/scale - c
					// Layers bottom to top, each "over" the ones below.
					var lr, lg, lb, la float64
					over := func(cr, cg, cb, ca float64) {
						lr = cr*ca + lr*(1-ca)
						lg = cg*ca + lg*(1-ca)
						lb = cb*ca + lb*(1-ca)
						la = ca + la*(1-ca)
					}
					if ripple >= 0 {
						radius := 18 * (0.25 + 0.75*ripple)
						fade := 0.9 * (1 - ripple)
						d := math.Hypot(x, y)
						if d <= radius {
							over(winAgentViolet[0], winAgentViolet[1], winAgentViolet[2], 0.3*fade)
						}
						if math.Abs(d-radius) <= 0.75 {
							over(winAgentBlue[0], winAgentBlue[1], winAgentBlue[2], fade)
						}
					}
					if winInPolygon(x, y-1, winArrow) || winEdgeDistance(x, y-1, winArrow) <= 1.6 {
						over(0, 0, 0, 0.18)
					}
					inside := winInPolygon(x, y, winArrow)
					if inside {
						// Blue to violet along the arrow (top-left to bottom-right).
						t := math.Max(0, math.Min(1, (x*0.5+y*0.87)/20))
						over(winAgentBlue[0]+(winAgentViolet[0]-winAgentBlue[0])*t,
							winAgentBlue[1]+(winAgentViolet[1]-winAgentBlue[1])*t,
							winAgentBlue[2]+(winAgentViolet[2]-winAgentBlue[2])*t, 1)
					}
					if winEdgeDistance(x, y, winArrow) <= 0.75 {
						over(255, 255, 255, 1)
					}
					r += lr * la
					g += lg * la
					b += lb * la
					a += la
				}
			}
			n := float64(ss * ss)
			img.SetRGBA(px, py, color.RGBA{uint8(r/n + 0.5), uint8(g/n + 0.5), uint8(b/n + 0.5), uint8(a/n*255 + 0.5)})
		}
	}
	return img
}

// winJoinOCRWords joins the words of one line Windows OCR found. It splits
// Chinese (and Japanese) text into single characters as words; those join
// without spaces, other words with one.
func winJoinOCRWords(words []string) string {
	var b strings.Builder
	prev := ""
	for _, w := range words {
		w = strings.TrimSpace(w)
		if w == "" {
			continue
		}
		if prev != "" && !(winCJK(lastRune(prev)) || winCJK(firstRune(w))) {
			b.WriteByte(' ')
		}
		b.WriteString(w)
		prev = w
	}
	return b.String()
}

func firstRune(s string) rune {
	for _, r := range s {
		return r
	}
	return 0
}

func lastRune(s string) rune {
	r := []rune(s)
	if len(r) == 0 {
		return 0
	}
	return r[len(r)-1]
}

// winCJK: Han, kana, CJK punctuation and full-width forms.
func winCJK(r rune) bool {
	return r >= 0x2E80 && r <= 0x9FFF || r >= 0xF900 && r <= 0xFAFF || r >= 0xFF00 && r <= 0xFFEF || r >= 0x20000 && r <= 0x2FA1F
}

// winOCRLanguages are the OCR languages to try, in order: Chinese first
// (it reads Latin text too), as the macOS recognizer asks for zh-Hans and
// en-US.
var winOCRLanguages = []string{"zh-Hans-CN", "zh-Hans", "zh-CN"}

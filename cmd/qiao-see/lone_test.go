package main

import (
	"math"
	"testing"
)

// 画图用：w × h 的一张，底色 bg。
func plainImg(w, h int, bg [3]byte) *rgb {
	m := &rgb{w: w, h: h, pix: make([]byte, w*h*3)}
	for i := 0; i < len(m.pix); i += 3 {
		m.pix[i], m.pix[i+1], m.pix[i+2] = bg[0], bg[1], bg[2]
	}
	return m
}

func paint(m *rgb, x0, y0, x1, y1 int, c [3]byte) {
	for y := max(0, y0); y < min(m.h, y1); y++ {
		for x := max(0, x0); x < min(m.w, x1); x++ {
			i := (y*m.w + x) * 3
			m.pix[i], m.pix[i+1], m.pix[i+2] = c[0], c[1], c[2]
		}
	}
}

// 「1」：一竖，顶上往左一小撇，底下一横。左上角 (x, y)，高 h。
func drawOne(m *rgb, x, y, h int, c [3]byte) {
	sw := max(2, h/7)
	paint(m, x+sw, y, x+2*sw, y+h, c)
	paint(m, x, y+sw/2, x+sw, y+sw+sw/2, c)
	paint(m, x, y+h-sw, x+3*sw, y+h, c)
}

// 一盘格子：cols × rows 格，每格 cell 像素，格线 1 像素（line 色），格子底色 bg。
func gridImg(cols, rows, cell int, bg, line [3]byte) *rgb {
	m := plainImg(cols*cell+1, rows*cell+1, bg)
	for k := 0; k <= cols; k++ {
		paint(m, k*cell, 0, k*cell+1, m.h, line)
	}
	for k := 0; k <= rows; k++ {
		paint(m, 0, k*cell, m.w, k*cell+1, line)
	}
	return m
}

func covers(rs []rect, x, y float64) bool { return inAny(x, y, rs) }

// 格子里的单个数字，离格线只有一两个像素：深底浅字、浅底深字都找得到；空格、格线不算。
func TestPixelSpotsLoneDigits(t *testing.T) {
	for _, c := range []struct {
		name        string
		bg, line, k [3]byte
	}{
		{"light", [3]byte{236, 235, 230}, [3]byte{200, 200, 196}, [3]byte{40, 100, 210}},
		{"dark", [3]byte{40, 44, 52}, [3]byte{70, 74, 82}, [3]byte{140, 180, 255}},
	} {
		m := gridImg(9, 9, 16, c.bg, c.line)
		// 格子 (2, 3) 里一个高 11 的「1」：上下离格线两个像素多一点。
		drawOne(m, 2*16+5, 3*16+3, 11, c.k)
		// 格子 (6, 1) 里一个「1」。
		drawOne(m, 6*16+5, 1*16+3, 11, c.k)
		var spots []spot
		for _, r := range pixelSpots(m, nil) {
			spots = append(spots, spot{r: r, px: true})
		}
		got := loneBoxes(m, spots, nil, nil)
		if len(got) != 2 || !covers(got, 2*16+7, 3*16+8) || !covers(got, 6*16+7, 1*16+8) {
			t.Errorf("%s: spots %v", c.name, got)
		}
	}
}

// 旁边挨着别的小块的（花纹、图标的一部分）不要；碰着检测框的不要。
func TestPixelSpotsNeedsSpace(t *testing.T) {
	bg, k := [3]byte{250, 250, 250}, [3]byte{30, 30, 30}
	m := plainImg(200, 60, bg)
	drawOne(m, 20, 20, 14, k)
	paint(m, 25, 24, 28, 30, k) // 「1」那一竖右边隔一个像素一个小点
	drawOne(m, 120, 20, 14, k)
	var spots []spot
	for _, r := range pixelSpots(m, []rect{{110, 15, 140, 40}}) {
		spots = append(spots, spot{r: r, px: true})
	}
	if got := loneBoxes(m, spots, nil, nil); len(got) != 0 {
		t.Errorf("spots %v", got)
	}
}

func TestLoneGlyphShapes(t *testing.T) {
	bg, k := [3]byte{250, 250, 250}, [3]byte{30, 60, 200}
	// 「1」：找得到，框紧贴笔画。
	m := plainImg(60, 60, bg)
	drawOne(m, 20, 20, 21, k)
	g, ok := loneGlyph(m, rect{22, 24, 27, 36}, 14, loneReach*14)
	if !ok || g.x0 != 20 || g.y0 != 20 || g.y1 != 41 {
		t.Errorf("one: %v %v", g, ok)
	}
	// 实心的一块（旗子、色块）不要。
	m = plainImg(60, 60, bg)
	paint(m, 22, 18, 34, 40, k)
	if g, ok := loneGlyph(m, rect{24, 20, 32, 38}, 18, loneReach*18); ok {
		t.Errorf("solid: %v", g)
	}
	// 两头尖的一块（菱形，像闪电、星星的角）不要。
	m = plainImg(80, 80, bg)
	for y := 0; y < 40; y++ {
		half := 8 - int(math.Abs(float64(y)-19.5))*8/20
		paint(m, 40-half, 20+y, 40+half+1, 21+y, k)
	}
	if g, ok := loneGlyph(m, rect{34, 24, 46, 56}, 32, loneReach*32); ok {
		t.Errorf("diamond: %v", g)
	}
	// 比高还宽的一块（「+」、圆圈）不要。
	m = plainImg(60, 60, bg)
	paint(m, 18, 28, 40, 31, k)
	paint(m, 28, 18, 31, 40, k)
	if g, ok := loneGlyph(m, rect{20, 20, 38, 38}, 18, loneReach*18); ok {
		t.Errorf("plus: %v", g)
	}
	// 碰到找的那一块边上的（长格线）不要。
	m = plainImg(200, 60, bg)
	paint(m, 0, 30, 200, 32, k)
	if g, ok := loneGlyph(m, rect{90, 28, 100, 34}, 10, loneReach*10); ok {
		t.Errorf("line: %v", g)
	}
}

// 字心太细、当不成字框的一小块成了 seed。
func TestBoxesFromMapSeeds(t *testing.T) {
	mw, mh := 40, 20
	p := make([]float32, mw*mh)
	for y := 4; y < 12; y++ {
		p[y*mw+10] = 0.9 // 一个点宽、八个点高：一个「1」
	}
	boxes, seeds := boxesFromMapAt(p, mw, mh, 10, 10, 0, 0, 0, 0, 400, 200)
	if len(boxes) != 0 || len(seeds) != 1 {
		t.Fatalf("boxes %v seeds %v", boxes, seeds)
	}
	if s := seeds[0]; s.x0 > 100 || s.x1 < 110 || s.y0 > 40 || s.y1 < 120 {
		t.Errorf("seed %v", s)
	}
}

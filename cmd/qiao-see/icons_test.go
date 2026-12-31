package main

import (
	"math/rand"
	"testing"
)

// 一排工具栏按钮（浅灰框里一个图标）要全找到；像照片的一块、长细线、框里是字的按钮不算。
func TestFindIconsToolbar(t *testing.T) {
	m := bg(800, 300, [3]byte{255, 255, 255})
	var want [][4]int
	for i := 0; i < 6; i++ {
		x := 20 + i*34
		// 按钮框 30×30（#dcdcdc），里面一个 14×14 的深色图形
		for d := 0; d < 30; d++ {
			for _, p := range [][2]int{{x + d, 20}, {x + d, 49}, {x, 20 + d}, {x + 29, 20 + d}} {
				m.fill(p[0], p[1], 1, 1, [3]byte{220, 220, 220})
			}
		}
		m.fill(x+8, 28, 14, 2, [3]byte{40, 40, 40})
		m.fill(x+8, 40, 14, 2, [3]byte{40, 40, 40})
		m.fill(x+8+i, 28, 2, 14, [3]byte{40, 40, 40})
		want = append(want, [4]int{x, 20, 30, 30})
	}
	// 照片：40×40 的杂色
	r := rand.New(rand.NewSource(1))
	for y := 0; y < 40; y++ {
		for x := 0; x < 40; x++ {
			m.fill(400+x, 120+y, 1, 1, [3]byte{byte(r.Intn(256)), byte(r.Intn(256)), byte(r.Intn(256))})
		}
	}
	// 长细线
	m.fill(20, 200, 400, 1, [3]byte{200, 200, 200})
	// 框里是字的按钮：读出的字「好」在框中间
	for d := 0; d < 30; d++ {
		for _, p := range [][2]int{{600 + d, 20}, {600 + d, 49}, {600, 20 + d}, {629, 20 + d}} {
			m.fill(p[0], p[1], 1, 1, [3]byte{220, 220, 220})
		}
	}
	m.fill(608, 28, 14, 14, [3]byte{30, 30, 30})
	lines := []outLine{{T: "好", C: 0.95, B: [4]float64{604, 24, 22, 22}, Ch: [][]float64{{607, 27, 16, 16}}}}
	got := findIcons(m, lines, 1)
	if len(got) != len(want) {
		t.Fatalf("got %d icons %v, want %d", len(got), got, len(want))
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("icon %d: got %v want %v", i, got[i], want[i])
		}
	}
	// 2 倍屏：同一张放大一倍，按 pt=2 找，框是像素
	m2 := &rgb{w: m.w * 2, h: m.h * 2, pix: make([]byte, m.w*m.h*12)}
	for y := 0; y < m2.h; y++ {
		for x := 0; x < m2.w; x++ {
			copy(m2.pix[(y*m2.w+x)*3:], m.pix[((y/2)*m.w+x/2)*3:((y/2)*m.w+x/2)*3+3])
		}
	}
	for i := range lines[0].Ch {
		for j := range lines[0].Ch[i] {
			lines[0].Ch[i][j] *= 2
		}
	}
	got2 := findIcons(m2, lines, 2)
	if len(got2) != len(want) || got2[0] != [4]int{40, 40, 60, 60} {
		t.Errorf("2x: got %v", got2)
	}
}

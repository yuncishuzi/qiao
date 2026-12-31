package main

import (
	"math"
	"testing"
)

// rrect：填一个圆角矩形（半径 r），边缘不抗锯齿。
func (m *rgb) rrect(x0, y0, w, h int, r float64, c [3]byte) {
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			fx, fy := float64(x)+0.5, float64(y)+0.5
			cx := math.Min(math.Max(fx, r), float64(w)-r)
			cy := math.Min(math.Max(fy, r), float64(h)-r)
			if (fx-cx)*(fx-cx)+(fy-cy)*(fy-cy) <= r*r {
				m.fill(x0+x, y0+y, 1, 1, c)
			}
		}
	}
}

// outline：有边框的圆角矩形（边框 bw 粗，里面 in 色）。
func (m *rgb) outline(x0, y0, w, h int, r float64, bw int, border, in [3]byte) {
	m.rrect(x0, y0, w, h, r, border)
	m.rrect(x0+bw, y0+bw, w-2*bw, h-2*bw, math.Max(0, r-float64(bw)), in)
}

// tickMark：在 s×s 的框里画一个对勾（左边短的一笔往右下，右边长的一笔往右上），笔画 2 点粗。
func (m *rgb) tickMark(x0, y0, s int, c [3]byte) {
	f := float64(s) / 14
	line := func(ax, ay, bx, by float64) {
		for t := 0.0; t <= 1; t += 0.05 {
			x, y := ax+(bx-ax)*t, ay+(by-ay)*t
			m.fill(x0+int(x*f), y0+int(y*f), 2, 2, c)
		}
	}
	line(3.5, 7, 6, 9.5)
	line(6, 9.5, 10.5, 4)
}

var (
	shWhite = [3]byte{255, 255, 255}
	shGray  = [3]byte{140, 140, 140}
	shBlue  = [3]byte{10, 110, 230}
	shGreen = [3]byte{52, 199, 89}
	shTrack = [3]byte{215, 215, 220}
	shDark  = [3]byte{30, 30, 30}
)

// charLine：一行字，每个字一个框（像素）。
func charLine(t string, x, y, cw, ch float64) outLine {
	l := outLine{T: t, C: 0.95}
	n := 0
	for range t {
		l.Ch = append(l.Ch, []float64{x + float64(n)*cw, y, cw - 1, ch})
		n++
	}
	l.B = [4]float64{x, y, float64(n) * cw, ch}
	return l
}

func findKind(got []shapeOut, k string, x, y int) *shapeOut {
	for i, s := range got {
		if s.K == k && abs(s.B[0]-x) <= 3 && abs(s.B[1]-y) <= 3 {
			return &got[i]
		}
	}
	return nil
}

func onOf(s *shapeOut) string {
	if s.On == nil {
		return "null"
	}
	if *s.On {
		return "on"
	}
	return "off"
}

// 一页表单：每种控件、两种状态都认出来，位置对，状态对。
func TestFindShapesForm(t *testing.T) {
	m := bg(600, 300, shWhite)
	// 勾选框：没勾（灰边白底）、勾了（蓝底白勾）
	m.outline(20, 20, 14, 14, 3, 1, shGray, shWhite)
	m.rrect(20, 50, 14, 14, 3, shBlue)
	m.tickMark(20, 50, 14, shWhite)
	// 单选：没选（灰圈）、选了（蓝圈里白底蓝点）
	m.outline(20, 80, 16, 16, 8, 1, shGray, shWhite)
	m.outline(20, 110, 16, 16, 8, 2, shBlue, shWhite)
	m.rrect(25, 115, 6, 6, 3, shBlue)
	// 开关：开（绿轨道，钮在右）、关（浅灰轨道，钮在左）
	m.rrect(20, 140, 40, 22, 11, shGreen)
	m.rrect(40, 142, 18, 18, 9, shWhite)
	m.rrect(20, 180, 40, 22, 11, shTrack)
	m.rrect(22, 182, 18, 18, 9, shWhite)
	// 输入框：灰边，里面是空的；按钮：蓝底，中间一个字「保存」
	m.outline(200, 20, 240, 28, 6, 1, shGray, shWhite)
	m.rrect(200, 70, 70, 28, 6, shBlue)
	m.fill(220, 78, 12, 12, shWhite)
	m.fill(236, 78, 12, 12, shWhite)
	lines := []outLine{charLine("保存", 219, 77, 16, 14)}
	got := findShapes(m, lines, 1)
	want := []struct {
		k    string
		x, y int
		on   string
	}{
		{"checkbox", 20, 20, "off"}, {"checkbox", 20, 50, "on"},
		{"radio", 20, 80, "off"}, {"radio", 20, 110, "on"},
		{"switch", 20, 140, "on"}, {"switch", 20, 180, "off"},
		{"input", 200, 20, "null"}, {"button", 200, 70, "null"},
	}
	for _, w := range want {
		s := findKind(got, w.k, w.x, w.y)
		if s == nil {
			t.Errorf("没找到 %s @%d,%d；找到 %+v", w.k, w.x, w.y, got)
			continue
		}
		if onOf(s) != w.on {
			t.Errorf("%s @%d,%d 状态 %s，要 %s", w.k, w.x, w.y, onOf(s), w.on)
		}
	}
	if len(got) != len(want) {
		t.Errorf("找到 %d 个，要 %d 个：%+v", len(got), len(want), got)
	}
	// 2 倍屏：同一页放大一倍，按 pt=2 找，框是像素
	m2 := &rgb{w: m.w * 2, h: m.h * 2, pix: make([]byte, m.w*m.h*12)}
	for y := 0; y < m2.h; y++ {
		for x := 0; x < m2.w; x++ {
			copy(m2.pix[(y*m2.w+x)*3:], m.pix[((y/2)*m.w+x/2)*3:((y/2)*m.w+x/2)*3+3])
		}
	}
	got2 := findShapes(m2, []outLine{charLine("保存", 438, 154, 32, 28)}, 2)
	if s := findKind(got2, "checkbox", 40, 100); s == nil || onOf(s) != "on" {
		t.Errorf("2x 勾选框：%+v", got2)
	}
	if len(got2) != len(want) {
		t.Errorf("2x 找到 %d 个：%+v", len(got2), got2)
	}
}

// 不是控件的：调色板一片同样的小色块、读出来的「回」字、图例色块、照片似的杂色块。
func TestFindShapesNotControls(t *testing.T) {
	m := bg(500, 300, shWhite)
	cols := [][3]byte{{231, 76, 60}, {52, 152, 219}, {46, 204, 113}, {236, 240, 241}}
	for r := 0; r < 4; r++ {
		for c := 0; c < 6; c++ {
			m.rrect(20+c*22, 20+r*22, 18, 18, 3, cols[(r+c)%4])
		}
	}
	// 「回」：外框、里面一个小框，识字读出来了
	m.outline(300, 20, 16, 16, 0, 2, shDark, shWhite)
	m.outline(305, 25, 6, 6, 0, 2, shDark, shWhite)
	lines := []outLine{charLine("回", 299, 19, 18, 18)}
	// 图例：一个纯色小方块，旁边字
	m.fill(300, 80, 12, 12, shBlue)
	// 浅色小方块，没有边框
	m.fill(340, 80, 14, 14, [3]byte{236, 240, 241})
	got := findShapes(m, lines, 1)
	if len(got) != 0 {
		t.Errorf("不该找到：%+v", got)
	}
}

// 识字把勾选框读成了单独的「口」：照样是勾选框；不带 shapes 的请求不回 shapes（main 里接）。
func TestFindShapesLookalike(t *testing.T) {
	m := bg(300, 100, shWhite)
	m.outline(20, 20, 14, 14, 2, 1, shGray, shWhite)
	l := charLine("口记住密码", 19, 19, 16, 16)
	l.Ch[1][0] += 6 // 「口」和后面的字隔开
	got := findShapes(m, []outLine{l}, 1)
	if s := findKind(got, "checkbox", 20, 20); s == nil || onOf(s) != "off" {
		t.Errorf("读成「口」的勾选框：%+v", got)
	}
}

// 成片的小方框（盘面）、超时：整张不报（不回半截：忙的时候这次有、下次没有，点之前重看就对不上）
func TestFindShapesBoardAndBudget(t *testing.T) {
	for _, n := range []int{1300, 6800} {
		if got := findShapes(boxesPage(n), nil, 1); len(got) != 0 {
			t.Fatalf("%d 个小方框的盘面报了 %d 个", n, len(got))
		}
	}
	if got := findShapesBudget(boxesPage(6800), nil, 1, 0); len(got) != 0 {
		t.Fatalf("超时后报了 %d 个", len(got))
	}
}

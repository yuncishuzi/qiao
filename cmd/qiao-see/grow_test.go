package main

import "testing"

// 放大：纯色还是那个颜色，竖线还在原来的地方（中心不偏），不比原图大的原样回。
func TestGrowTo(t *testing.T) {
	m := bg(40, 20, [3]byte{200, 210, 220})
	for y := 0; y < m.h; y++ {
		copy(m.pix[(y*m.w+10)*3:], []byte{0, 0, 0})
	}
	b := growTo(m, 80)
	if b.w != 80 || b.h != 40 {
		t.Fatalf("大小 %d×%d", b.w, b.h)
	}
	at := func(x, y int) [3]byte { i := (y*b.w + x) * 3; return [3]byte{b.pix[i], b.pix[i+1], b.pix[i+2]} }
	if at(60, 30) != ([3]byte{200, 210, 220}) {
		t.Fatalf("纯色变了 %v", at(60, 30))
	}
	if l, r := at(20, 20), at(21, 20); l != r || l[0] > 80 || at(18, 20)[0] < 180 || at(23, 20)[0] < 180 {
		t.Fatalf("线偏了 %v %v", l, r)
	}
	if growTo(m, 40) != m {
		t.Fatal("没放大的要原样回")
	}
}

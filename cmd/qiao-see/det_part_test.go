package main

import (
	"math"
	"testing"
)

// 一块的检测输入要和整窗检测输入里对应的那几个 32 格一模一样（块里取得到的地方）。
func TestPartGridSameAsWhole(t *testing.T) {
	full := &rgb{w: 1202, h: 1050, pix: make([]byte, 1202*1050*3)}
	for i := range full.pix {
		full.pix[i] = byte((i*7919 + i/3601*13) % 251)
	}
	dw, dh := detSize(full.w, full.h, detDefault)
	whole := make([]float32, 3*dw*dh)
	planar(full, 0, 0, full.w, full.h, dw, dh, whole, dw)
	for _, c := range [][4]int{{251, 137, 700, 694}, {0, 0, 300, 200}, {900, 800, 302, 250}, {33, 61, 517, 333}} {
		part, err := full.crop(c[0], c[1], c[2], c[3])
		if err != nil {
			t.Fatal(err)
		}
		g, ok := partGrid(part, c[0], c[1], full.w, full.h, detDefault)
		if !ok || g.x0%32 != 0 || g.y0%32 != 0 || g.w%32 != 0 || g.h%32 != 0 {
			t.Fatalf("%v: grid %+v", c, g)
		}
		in := make([]float32, 3*g.w*g.h)
		planarMap(part, 1/g.sx, float64(g.x0)/g.sx-float64(c[0]), 1/g.sy, float64(g.y0)/g.sy-float64(c[1]), g.w, g.h, in)
		n, bad := 0, 0
		for y := 0; y < g.h; y++ {
			// 只比取样点（连同双线性的下一个像素）都在块里的。
			fy := (float64(g.y0+y)+0.5)/g.sy - 0.5
			if fy < float64(c[1]) || fy+1 > float64(c[1]+c[3]-1) {
				continue
			}
			for x := 0; x < g.w; x++ {
				fx := (float64(g.x0+x)+0.5)/g.sx - 0.5
				if fx < float64(c[0]) || fx+1 > float64(c[0]+c[2]-1) {
					continue
				}
				for p := 0; p < 3; p++ {
					n++
					if math.Abs(float64(in[p*g.w*g.h+y*g.w+x]-whole[p*dw*dh+(g.y0+y)*dw+g.x0+x])) > 1e-4 {
						bad++
					}
				}
			}
		}
		if n == 0 || bad > 0 {
			t.Errorf("%v: 比了 %d 个值，%d 个不一样", c, n, bad)
		}
	}
}

// 概率图上同一块字：整窗的框减去块的位置，就是块里的框。
func TestBoxesFromMapAt(t *testing.T) {
	const mw, mh = 800, 704
	prob := make([]float32, mw*mh)
	for y := 400; y < 430; y++ {
		for x := 330; x < 380; x++ {
			prob[y*mw+x] = 0.9
		}
	}
	whole := boxesFromMap(prob, mw, mh, 1202, 1050)
	if len(whole) != 1 {
		t.Fatalf("整窗 %v", whole)
	}
	// 块从整窗 (251, 137) 起：取检测输入里 [160, 64) 起的 480 × 512。
	sx, sy := 800.0/1202, 704.0/1050
	sub := make([]float32, 480*512)
	for y := 0; y < 512; y++ {
		copy(sub[y*480:(y+1)*480], prob[(64+y)*mw+160:(64+y)*mw+640])
	}
	got, _ := boxesFromMapAt(sub, 480, 512, 1/sx, 1/sy, 160/sx, 64/sy, 251, 137, 700, 694)
	w := whole[0]
	want := rect{w.x0 - 251, w.y0 - 137, w.x1 - 251, w.y1 - 137}
	if len(got) != 1 || math.Abs(got[0].x0-want.x0) > 1 || math.Abs(got[0].y0-want.y0) > 1 || math.Abs(got[0].x1-want.x1) > 1 || math.Abs(got[0].y1-want.y1) > 1 {
		t.Errorf("块里 %v，整窗减位置 %v", got, want)
	}
}

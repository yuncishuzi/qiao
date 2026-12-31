package main

import (
	"bufio"
	"encoding/json"
	"image"
	"math"
	"strings"
	"testing"
)

func TestDetSize(t *testing.T) {
	cases := []struct{ w, h, limit, dw, dh int }{
		{2560, 1600, 960, 960, 608},
		{1280, 800, 960, 960, 608},
		{800, 600, 960, 800, 608},
		{20, 10, 960, 32, 32},
	}
	for _, c := range cases {
		if dw, dh := detSize(c.w, c.h, c.limit); dw != c.dw || dh != c.dh {
			t.Errorf("detSize(%d,%d)=%d,%d want %d,%d", c.w, c.h, dw, dh, c.dw, c.dh)
		}
	}
}

func TestBoxesFromMap(t *testing.T) {
	// 40×20 的概率图对应 400×200 的图：两块字，一块概率低（不算）、一块太细（不算）。
	mw, mh := 40, 20
	p := make([]float32, mw*mh)
	fill := func(x0, y0, x1, y1 int, v float32) {
		for y := y0; y < y1; y++ {
			for x := x0; x < x1; x++ {
				p[y*mw+x] = v
			}
		}
	}
	fill(2, 2, 12, 6, 0.9)    // 字
	fill(20, 10, 36, 14, 0.9) // 字
	fill(2, 14, 10, 18, 0.35) // 过了阈值，但平均把握不够
	fill(30, 2, 38, 3, 0.9)   // 一个点高：太细
	got := boxesFromMap(p, mw, mh, 400, 200)
	if len(got) != 2 {
		t.Fatalf("boxes = %v", got)
	}
	// 第一块 10×4（膨胀后 11×5），外扩 d = 55·1.6/32 = 2.75 → 10 倍。
	// 扩到图外的地方裁掉：x0、y0 是 0；右下 (12+2.75)·10 ≈ 148、(6+2.75)·10 ≈ 88。
	b := got[0]
	if b.x0 != 0 || b.y0 != 0 || b.x1 < 140 || b.x1 > 160 || b.y1 < 70 || b.y1 > 90 {
		t.Errorf("first box = %+v", b)
	}
	if got[1].x0 < 150 || got[1].x0 > 190 || got[1].y1 > 200 {
		t.Errorf("second box = %+v", got[1])
	}
}

func TestCTCDecode(t *testing.T) {
	chars := []string{"", "保", "存", "a", " "}
	// 8 段：空白 保 保 空白 存 空白 a a
	steps := []int{0, 1, 1, 0, 2, 0, 3, 3}
	C := len(chars)
	p := make([]float32, len(steps)*C)
	for t, c := range steps {
		for k := 0; k < C; k++ {
			p[t*C+k] = 0.01
		}
		p[t*C+c] = 0.9
	}
	text, conf, at := ctcDecode(p, len(steps), C, chars)
	if string(text) != "保存a" {
		t.Fatalf("text = %q", string(text))
	}
	if math.Abs(conf-0.9) > 1e-6 {
		t.Errorf("conf = %v", conf)
	}
	want := []float64{2, 4.5, 7}
	for i := range want {
		if math.Abs(at[i]-want[i]) > 1e-9 {
			t.Errorf("steps = %v, want %v", at, want)
			break
		}
	}
	// 重复的字中间隔一个空白才算两个。
	steps = []int{1, 0, 1, 1}
	p = make([]float32, len(steps)*C)
	for t, c := range steps {
		p[t*C+c] = 1
	}
	if text, _, _ := ctcDecode(p, len(steps), C, chars); string(text) != "保保" {
		t.Errorf("repeat = %q", string(text))
	}
}

// 白底上画黑块当字。
func canvas(w, h int) *rgb {
	m := &rgb{w: w, h: h, pix: make([]byte, w*h*3)}
	for i := range m.pix {
		m.pix[i] = 255
	}
	return m
}

func (m *rgb) block(x0, y0, x1, y1 int, v byte) {
	for y := y0; y < y1; y++ {
		for x := x0; x < x1; x++ {
			i := (y*m.w + x) * 3
			m.pix[i], m.pix[i+1], m.pix[i+2] = v, v, v
		}
	}
}

func TestCharBoxesSplitsByInk(t *testing.T) {
	// 「上一页 1 2」：三个字挨着（字距 4），隔 30 是「1」，再隔 30 是「2」；外面一圈底色（检测框外扩过）。
	img := canvas(300, 60)
	for _, x := range []int{20, 44, 68} {
		img.block(x, 20, x+20, 40, 0)
	}
	img.block(118, 20, 126, 40, 0)
	img.block(156, 20, 170, 40, 0)
	// 识别给的中心故意偏：「1」的中心落在它和「2」之间的空隙里。识别没给空格。
	l := line{box: rect{5, 8, 190, 52}, text: []rune("上一页12"), centres: []float64{30, 54, 78, 135, 163}}
	text, boxes, ty0, ty1 := charBoxes(img, l)
	if ty0 != 20 || ty1 != 40 {
		t.Fatalf("band = %d..%d", ty0, ty1)
	}
	// 三段之间补了空格；页内字距 4（比 0.3 个字带高小）不分。
	if string(text) != "上一页 1 2" || len(boxes) != len(text) || boxes[3] != nil || boxes[5] != nil {
		t.Fatalf("text = %q, boxes = %v", string(text), boxes)
	}
	// 「页」到它那一段的右头为止，「1」只在它自己那一段里。
	if right := boxes[2][0] + boxes[2][2]; right != 88 {
		t.Errorf("页 = %v", boxes[2])
	}
	if boxes[4][0] != 118 || boxes[4][0]+boxes[4][2] != 126 {
		t.Errorf("1 = %v", boxes[4])
	}
	if boxes[6][0] != 156 || boxes[6][0]+boxes[6][2] != 170 {
		t.Errorf("2 = %v", boxes[6])
	}
}

func TestCharBoxesIgnoresBorders(t *testing.T) {
	// 按钮的竖边框从上到下贯穿整个框，横线占满一整行：都不算笔画。
	img := canvas(200, 50)
	img.block(10, 5, 12, 45, 0)   // 左边框
	img.block(10, 44, 190, 45, 0) // 下面的横线
	img.block(40, 15, 60, 32, 0)  // 字
	img.block(64, 15, 84, 32, 0)  // 字
	l := line{box: rect{5, 5, 195, 45}, text: []rune("保存"), centres: []float64{50, 74}}
	text, boxes, ty0, ty1 := charBoxes(img, l)
	if ty0 != 15 || ty1 != 32 {
		t.Fatalf("band = %d..%d", ty0, ty1)
	}
	if string(text) != "保存" || boxes[0][0] != 40 || boxes[1][0]+boxes[1][2] != 84 {
		t.Errorf("text = %q, boxes = %v", string(text), boxes)
	}
}

func TestCharBoxesBandFromMiddle(t *testing.T) {
	// 检测框比字高一倍：上面罩到上一行的字脚，下面罩到两个按钮的下边（不到一整行）。字带只要中间那一截。
	img := canvas(300, 80)
	img.block(30, 0, 90, 6, 0)     // 上一行的字脚
	img.block(30, 30, 46, 46, 0)   // 王
	img.block(48, 30, 64, 46, 0)   // 芳
	img.block(72, 30, 88, 46, 0)   // 会（和「芳」隔 8：比 0.3×16 大）
	img.block(90, 30, 106, 46, 0)  // 议
	img.block(108, 33, 112, 44, 0) // 「：」（标点：前后不补空格）
	img.block(120, 30, 136, 46, 0) // 好
	img.block(20, 60, 140, 61, 0)  // 按钮的下边
	l := line{box: rect{10, 0, 160, 70}, text: []rune("王芳会议：好"), centres: []float64{38, 56, 80, 98, 110, 128}}
	text, boxes, ty0, ty1 := charBoxes(img, l)
	if ty0 != 30 || ty1 != 46 {
		t.Fatalf("band = %d..%d", ty0, ty1)
	}
	if string(text) != "王芳 会议：好" {
		t.Fatalf("text = %q", string(text))
	}
	if boxes[1][0]+boxes[1][2] != 64 || boxes[3][0] != 72 {
		t.Errorf("芳 = %v, 会 = %v", boxes[1], boxes[3])
	}
}

func TestPlanar(t *testing.T) {
	// 纯色图缩放后还是那个颜色；平面顺序 B、G、R。
	img := canvas(10, 10)
	for i := 0; i < len(img.pix); i += 3 {
		img.pix[i], img.pix[i+1], img.pix[i+2] = 255, 0, 127
	}
	dst := make([]float32, 3*4*4)
	planar(img, 0, 0, 10, 10, 4, 4, dst, 4)
	if b, g, r := dst[0], dst[16], dst[32]; math.Abs(float64(b)-(127.0/127.5-1)) > 1e-3 || g != -1 || r != 1 {
		t.Errorf("b g r = %v %v %v", b, g, r)
	}
}

func TestReadLine(t *testing.T) {
	long := strings.Repeat("x", 2<<20)
	r := bufio.NewReaderSize(strings.NewReader("{\"id\":1}\n"+long+"\n{\"id\":2}\n"), 64<<10)
	for _, want := range []string{`{"id":1}`, "", `{"id":2}`} {
		got, err := readLine(r)
		if err != nil || string(got) != want {
			t.Fatalf("readLine = %q, %v; want %q", truncate(string(got)), err, want)
		}
	}
	if _, err := readLine(r); err == nil {
		t.Fatal("want EOF")
	}
}

func truncate(s string) string {
	if len(s) > 40 {
		return s[:40] + "…"
	}
	return s
}

func TestChangedTiles(t *testing.T) {
	a := &rgb{w: 200, h: 100, pix: make([]byte, 200*100*3)}
	b := &rgb{w: 200, h: 100, pix: append([]byte(nil), a.pix...)}
	if _, dirty := changedTiles(a, b); dirty {
		t.Fatal("一样的图算成变了")
	}
	b.pix[(10*200+40)*3] = 255 // 第 0 行第 1 块
	b.pix[(97*200+195)*3] = 9  // 右下角那块（不满 32 像素）
	c, dirty := changedTiles(a, b)
	if !dirty {
		t.Fatal("没看出变了")
	}
	for _, tc := range []struct {
		r    rect
		want bool
	}{
		{rect{32, 0, 64, 32}, true},
		{rect{0, 0, 32, 32}, false}, // 右边正好到 32：不碰第 1 块
		{rect{64, 0, 96, 32}, false},
		{rect{60, 5, 70, 20}, true}, // 跨两块，其中一块变了
		{rect{0, 40, 200, 90}, false},
		{rect{190, 90, 200, 100}, true},
	} {
		if got := c.touches(tc.r); got != tc.want {
			t.Errorf("touches(%v) = %v", tc.r, got)
		}
	}
}

func TestReuse(t *testing.T) {
	a := &rgb{w: 640, h: 640, pix: make([]byte, 640*640*3)}
	b := &rgb{w: 640, h: 640, pix: append([]byte(nil), a.pix...)}
	b.pix[(310*640+310)*3] = 200 // 只有 (310,310) 那块变了
	c, _ := changedTiles(a, b)
	la, lb := &outLine{T: "保存"}, &outLine{T: "取消"}
	prev := &frame{img: a, seen: []seen{
		{box: rect{10, 10, 100, 30}, line: la},
		{box: rect{10, 200, 100, 220}},            // 上次没读出字
		{box: rect{300, 300, 400, 330}, line: lb}, // 在变了的那块上
		{box: rect{10, 400, 100, 420}, line: la},
		{box: rect{250, 300, 290, 320}, line: lb}, // 最后一列 289：压在变了的那块（第 9 列）上
	}}
	got := prev.reuse([]rect{
		{11, 10, 101, 31},   // 挪了一个像素：同一个框
		{10, 200, 100, 220}, // 上次没读出字的也照搬（不再识一遍）
		{300, 300, 400, 330},
		{500, 500, 520, 520}, // 新出来的
		{10, 410, 100, 430},  // 挪太多：不算同一个
		{250, 300, 288, 320}, // 自己没碰变了的块（最后一列 287），和旧框差 2 像素算同一个，但旧框碰到了：不照搬
	}, c)
	want := []*seen{&prev.seen[0], &prev.seen[1], nil, nil, nil, nil}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("第 %d 个框：%v，要 %v", i, got[i], want[i])
		}
	}
}

func TestAssemble(t *testing.T) {
	old := &outLine{T: "照搬的", B: [4]float64{0, 21, 10, 10}}
	boxes := []rect{{0, 0, 10, 10}, {0, 20, 10, 30}, {0, 40, 10, 50}, {0, 60, 10, 70}}
	reused := []*seen{nil, {box: rect{0, 21, 10, 31}, line: old}, nil, nil}
	at := []int{0, 2, 3} // 送去识字的：第 0、2、3 个框
	// 识字按宽高比打乱了顺序回来：先是送去的第 2 个（框 3），再是第 0 个（框 0）；第 1 个（框 2）没读出字。
	found := []line{{idx: 2}, {idx: 0}}
	fresh := []outLine{{T: "框3", B: [4]float64{0, 60, 10, 10}}, {T: "框0", B: [4]float64{0, 0, 10, 10}}}
	kept, lines := assemble(boxes, reused, at, found, fresh)
	if kept[0].line == nil || kept[0].line.T != "框0" || kept[1].line != old || kept[1].box != (rect{0, 21, 10, 31}) || kept[2].line != nil || kept[3].line.T != "框3" {
		t.Fatalf("kept %+v", kept)
	}
	if kept[2].box != boxes[2] {
		t.Fatal("没读出字的框也要记下（下次照搬「没字」）")
	}
	var got []string
	for _, l := range lines {
		got = append(got, l.T)
	}
	// 按位置从上到下排。
	if strings.Join(got, ",") != "框0,照搬的,框3" {
		t.Fatalf("lines %v", got)
	}
}

func TestOutLineJSON(t *testing.T) {
	b, _ := json.Marshal(outLine{T: "a b", C: 0.9, B: [4]float64{1, 2, 3, 4}, Ch: [][]float64{{1, 2, 1, 4}, nil, {3, 2, 1, 4}}})
	if string(b) != `{"t":"a b","c":0.9,"b":[1,2,3,4],"ch":[[1,2,1,4],null,[3,2,1,4]]}` {
		t.Fatal(string(b))
	}
}

// 有损 WebP 的 YUV 是窄幅（Y 16～235）：白是 Y 235、黑是 Y 16，转出来要是 255、0（宿主用 libwebp 解，像素一样）。
// 照 JPEG 的全幅算，白成了 235、黑成了 16。
func TestVP8RGB(t *testing.T) {
	m := image.NewYCbCr(image.Rect(0, 0, 4, 2), image.YCbCrSubsampleRatio420)
	for i := range m.Cb {
		m.Cb[i], m.Cr[i] = 128, 128
	}
	copy(m.Y, []byte{235, 235, 16, 16, 126, 126, 126, 126})
	got := vp8RGB(m)
	want := [][3]byte{{255, 255, 255}, {255, 255, 255}, {0, 0, 0}, {0, 0, 0}}
	for x, c := range want {
		r, g, b := got.at(x, 0)
		if abs(r-int(c[0])) > 1 || abs(g-int(c[1])) > 1 || abs(b-int(c[2])) > 1 {
			t.Errorf("x %d: got %d %d %d, want %v", x, r, g, b, c)
		}
	}
	// 中灰（Y 126）：(126-16)×255/219 ≈ 128。
	if r, _, _ := got.at(0, 1); abs(r-128) > 1 {
		t.Errorf("mid gray %d, want about 128", r)
	}
}

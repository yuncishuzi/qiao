package main

import (
	"bufio"
	"fmt"
	"math"
	"math/rand"
	"os"
	"strings"
	"testing"
)

// 找形状的耗时：程序画的大图（不进仓库大文件）。
//   - ui：一块块界面拼满整屏（字一样的小笔画、勾选框、单选、开关、输入框、按钮、分隔线、一小块杂色照片），按 pt 倍画。
//   - cards：带边框的卡片里套带边框的输入框，摆满 4K。
//   - boxes：上万个分开排列的小方框（像勾选框）。

// glyph：画一个像字的小笔画块（几横几竖，有的围成框）。
func (m *rgb) glyph(x, y, s int, r *rand.Rand, c [3]byte) {
	t := max(1, s/10)
	switch r.Intn(4) {
	case 0: // 口
		m.fill(x, y, s, t, c)
		m.fill(x, y+s-t, s, t, c)
		m.fill(x, y, t, s, c)
		m.fill(x+s-t, y, t, s, c)
	case 1: // 十
		m.fill(x, y+s/2, s, t, c)
		m.fill(x+s/2, y, t, s, c)
	case 2: // 三
		for i := 0; i < 3; i++ {
			m.fill(x, y+i*s/2-i*t/2, s, t, c)
		}
	default: // 日
		m.fill(x, y, s, t, c)
		m.fill(x, y+s/2, s, t, c)
		m.fill(x, y+s-t, s, t, c)
		m.fill(x, y, t, s, c)
		m.fill(x+s-t, y, t, s, c)
	}
}

// uiTile：一块 400×300 点的界面，按 k 倍画在 (ox, oy)。
func (m *rgb) uiTile(ox, oy int, k float64, r *rand.Rand) {
	p := func(v float64) int { return int(math.Round(v * k)) }
	textRow := func(x, y float64, n int) {
		for i := 0; i < n; i++ {
			m.glyph(ox+p(x+float64(i)*15), oy+p(y), p(13), r, [3]byte{30, 30, 30})
		}
	}
	textRow(10, 10, 12)
	for i := 0; i < 4; i++ {
		y := 40 + float64(i)*28
		m.outline(ox+p(10), oy+p(y), p(14), p(14), 3*k, max(1, p(1)), [3]byte{150, 150, 150}, [3]byte{255, 255, 255})
		textRow(32, y, 4+i)
		m.rrect(ox+p(250), oy+p(y-4), p(38), p(22), 11*k, [3]byte{52, 199, 89})
		m.rrect(ox+p(268), oy+p(y-2), p(18), p(18), 9*k, [3]byte{255, 255, 255})
	}
	m.outline(ox+p(10), oy+p(160), p(240), p(28), 6*k, max(1, p(1)), [3]byte{180, 180, 180}, [3]byte{255, 255, 255})
	textRow(20, 167, 5)
	m.rrect(ox+p(260), oy+p(160), p(70), p(28), 6*k, [3]byte{10, 110, 230})
	textRow(275, 167, 2)
	m.fill(ox, oy+p(200), p(400), max(1, p(1)), [3]byte{220, 220, 220})
	for y := 0; y < p(60); y++ {
		for x := 0; x < p(80); x++ {
			m.fill(ox+p(300)+x, oy+p(220)+y, 1, 1, [3]byte{byte(r.Intn(256)), byte(r.Intn(256)), byte(r.Intn(256))})
		}
	}
	textRow(10, 230, 18)
	textRow(10, 255, 14)
}

func uiPage(w, h int, k float64) *rgb {
	m := bg(w, h, [3]byte{255, 255, 255})
	r := rand.New(rand.NewSource(1))
	tw, th := int(400*k), int(300*k)
	for y := 0; y+th <= h; y += th {
		for x := 0; x+tw <= w; x += tw {
			m.uiTile(x, y, k, r)
		}
	}
	return m
}

func cardsPage() *rgb {
	m := bg(3840, 2160, [3]byte{245, 245, 247})
	r := rand.New(rand.NewSource(2))
	for y := 20; y+220 <= 2160; y += 240 {
		for x := 20; x+900 <= 3840; x += 940 {
			m.outline(x, y, 900, 220, 10, 1, [3]byte{200, 200, 205}, [3]byte{255, 255, 255})
			m.outline(x+20, y+60, 600, 36, 6, 1, [3]byte{170, 170, 175}, [3]byte{255, 255, 255})
			for i := 0; i < 10; i++ {
				m.glyph(x+20+i*16, y+20, 13, r, [3]byte{30, 30, 30})
			}
		}
	}
	return m
}

func boxesPage(n int) *rgb {
	m := bg(3840, 2160, [3]byte{255, 255, 255})
	i := 0
	for y := 4; y+14 < 2160 && i < n; y += 20 {
		for x := 4; x+14 < 3840 && i < n; x += 20 {
			m.outline(x, y, 14, 14, 3, 1, [3]byte{150, 150, 150}, [3]byte{255, 255, 255})
			i++
		}
	}
	return m
}

// realPage：QIAO_SHAPE_REAL 给一个截图列表文件（每行一个路径）时，把截图原样一张张铺满 w×h（裁掉放不下的）。
func realPage(w, h int) *rgb {
	list := os.Getenv("QIAO_SHAPE_REAL")
	if list == "" {
		return nil
	}
	f, err := os.Open(list)
	if err != nil {
		return nil
	}
	defer f.Close()
	m := bg(w, h, [3]byte{255, 255, 255})
	x, y, rowH := 0, 0, 0
	sc := bufio.NewScanner(f)
	for sc.Scan() && y < h {
		p := strings.TrimSpace(sc.Text())
		if p == "" || strings.Contains(p, "minigames") || strings.Contains(p, "tile-dbg") {
			continue
		}
		img, err := loadRGB(p)
		if err != nil {
			continue
		}
		cw, ch := min(img.w, w-x), min(img.h, h-y, 900)
		for yy := 0; yy < ch; yy++ {
			copy(m.pix[((y+yy)*w+x)*3:((y+yy)*w+x+cw)*3], img.pix[yy*img.w*3:(yy*img.w+cw)*3])
		}
		rowH = max(rowH, ch)
		x += cw
		if x >= w {
			x, y, rowH = 0, y+rowH, 0
		}
	}
	return m
}

func BenchmarkFindShapes(b *testing.B) {
	type c struct {
		name string
		img  *rgb
		pt   float64
	}
	var cases []c
	for _, sz := range [][2]int{{3440, 1440}, {3840, 2160}} {
		for _, k := range []float64{1, 1.25, 1.5, 2} {
			cases = append(cases, c{fmt.Sprintf("ui-%dx%d@%.2f", sz[0], sz[1], k), uiPage(sz[0], sz[1], k), k})
		}
	}
	for _, sz := range [][2]int{{3440, 1440}, {3840, 2160}} {
		if m := realPage(sz[0], sz[1]); m != nil {
			for _, k := range []float64{1, 1.25, 1.5} {
				cases = append(cases, c{fmt.Sprintf("real-%dx%d@%.2f", sz[0], sz[1], k), m, k})
			}
		}
	}
	cases = append(cases, c{"cards-4k@1", cardsPage(), 1})
	for _, n := range []int{1300, 6800, 17000} {
		cases = append(cases, c{fmt.Sprintf("boxes-%d@1", n), boxesPage(n), 1})
	}
	for _, cs := range cases {
		b.Run(cs.name, func(b *testing.B) {
			b.ReportAllocs()
			var n int
			for i := 0; i < b.N; i++ {
				n = len(findShapes(cs.img, nil, cs.pt))
			}
			b.ReportMetric(float64(n), "shapes")
		})
	}
}

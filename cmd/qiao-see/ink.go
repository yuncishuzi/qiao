package main

import (
	"math"
	"unicode"
)

// 每个字的框：识别只给出字的大概中心，按钮之间的空白看不出来（「上一页 1 2 3 下一页」认成一行，
// 「王芳」「会议纪要」两栏连成「王芳会议纪要」，中间连空格都没有）。这里按像素找这一行真有笔画的地方：
//   - 底色：框里最多的颜色（字是稀疏的；框压在按钮边上时四边都是边框色，所以不看四边）。
//   - 先去掉框线：横着连续超过 3/4 框高的笔画（按钮、下拉框、输入框的上下边，分隔线，下划线）；竖着几乎贯穿
//     整个框的，超过 0.6 框高、一头接着（或隔着圆角挨着）横线的（框的左右边），或者两边没有笔画挨着的（竖的分隔线）。
//     框线连同和它连着的几个像素（圆角、抗锯齿的边）一起去掉。
//     检测框比字高（短的词约 1.5 倍，长的一行约 2 倍）：粗体大字的竖笔能有 0.6 个框高，但它不接着长横线，留着。
//   - 字所在的那几行（字带）：从框的中线往上下找连着的、有笔画的行。上下常罩到别的东西（上一行的字、
//     圆角），中间隔着空白就不算；从左到右几乎一整行都是的（换了底色）也不算。
//   - 字带里有笔画的列连成几段，空隙超过 0.3 个字带高才分开。
// 每个字按中心归到最近的一段，字和字的分界取两个中心的中点，头尾到这一段的两头。字框的高就是字带。
// 相邻两个字落在不同的段（中间有明显的空白），又都不是标点，就在中间补一个空格：宿主按空格拆开（lib/see.js）。
// 找不到笔画（底色认不出）就按中心估：中点分界，头尾各留半个字距。

const (
	inkDiff = 72   // 和底色差多少算笔画（三个通道差的和）
	segGap  = 0.3  // 空隙超过几个字带高算两段
	longRow = 0.75 // 横着连续这么多个框高：直线
	longCol = 0.6  // 竖着连续这么多个框高、一头接着横线：框的左右边
	fullCol = 0.85 // 竖着连续这么多个框高：直线
	wideRow = 0.9  // 一行从左到右有这么多是笔画：换了底色
)

type seg struct{ a, z int } // 列，含两头

func background(img *rgb, x0, y0, x1, y1 int) (int, int, int) {
	var count [4096]int32
	for y := y0; y < y1; y++ {
		row := img.pix[(y*img.w+x0)*3 : (y*img.w+x1)*3]
		for i := 0; i+2 < len(row); i += 3 {
			count[int(row[i]>>4)<<8|int(row[i+1]>>4)<<4|int(row[i+2]>>4)]++
		}
	}
	best := 0
	for k, v := range count {
		if v > count[best] {
			best = k
		}
	}
	return (best>>8&15)*16 + 8, (best>>4&15)*16 + 8, (best&15)*16 + 8
}

// dropLines 把长直线上的点从 ink 里去掉。
func dropLines(ink []bool, bw, bh int) {
	line := make([]bool, len(ink))
	minRow := max(3, int(longRow*float64(bh)))
	minCol := max(3, int(longCol*float64(bh)))
	for y := 0; y < bh; y++ {
		for x := 0; x < bw; {
			if !ink[y*bw+x] {
				x++
				continue
			}
			e := x
			for e < bw && ink[y*bw+e] {
				e++
			}
			if e-x >= minRow {
				for k := x; k < e; k++ {
					line[y*bw+k] = true
				}
			}
			x = e
		}
	}
	// 横线上的点（竖线要看两头接没接着它；圆角的框，竖边和横边之间隔着一段弧，最多找 1/6 框高远）。
	hline := append([]bool(nil), line...)
	reach := max(2, bh/6)
	touches := func(x, y int) bool {
		for dy := -reach; dy <= reach; dy++ {
			for dx := -reach; dx <= reach; dx++ {
				nx, ny := x+dx, y+dy
				if nx >= 0 && ny >= 0 && nx < bw && ny < bh && hline[ny*bw+nx] {
					return true
				}
			}
		}
		return false
	}
	// 竖线：几乎贯穿整个框的；超过 0.6 框高、一头挨着横线的（框的左右边）；超过 0.6 框高、两边几乎没有笔画挨着的
	// （列表和正文之间的分隔线）。字里的竖笔总有横笔穿过它（「甬」「目」），不算。
	minFull := max(3, int(fullCol*float64(bh)))
	type vrun struct{ x, y, e int }
	var runs []vrun
	tall := make([]bool, len(ink))
	for x := 0; x < bw; x++ {
		for y := 0; y < bh; {
			if !ink[y*bw+x] {
				y++
				continue
			}
			e := y
			for e < bh && ink[e*bw+x] {
				e++
			}
			if e-y >= minCol {
				runs = append(runs, vrun{x, y, e})
				for k := y; k < e; k++ {
					tall[k*bw+x] = true
				}
			}
			y = e
		}
	}
	lonelyLine := make([]bool, len(ink))
	for _, r := range runs {
		frame := r.e-r.y >= minFull || touches(r.x, r.y) || touches(r.x, r.e-1)
		side := 0
		for k := r.y; k < r.e && !frame; k++ {
			for _, nx := range [2]int{r.x - 1, r.x + 1} {
				if nx >= 0 && nx < bw && ink[k*bw+nx] && !tall[k*bw+nx] {
					side++
					break
				}
			}
		}
		lonely := !frame && float64(side) <= 0.2*float64(r.e-r.y)
		for k := r.y; k < r.e; k++ {
			if frame {
				line[k*bw+r.x] = true
			} else if lonely {
				lonelyLine[k*bw+r.x] = true
			}
		}
	}
	// 从框线往外，顺着连着的笔画再去掉几步（圆角）；碰到挨着边框的字，最多啃掉它几个像素。单独的分隔线没有圆角，只去掉它自己。
	depth := max(3, bh/8)
	var frontier, next []int
	for i, v := range line {
		if v {
			frontier = append(frontier, i)
			ink[i] = false
		}
	}
	for i, v := range lonelyLine {
		if v {
			ink[i] = false
		}
	}
	for step := 0; step < depth && len(frontier) > 0; step++ {
		next = next[:0]
		for _, i := range frontier {
			x, y := i%bw, i/bw
			for dy := -1; dy <= 1; dy++ {
				for dx := -1; dx <= 1; dx++ {
					nx, ny := x+dx, y+dy
					if nx < 0 || ny < 0 || nx >= bw || ny >= bh {
						continue
					}
					if j := ny*bw + nx; ink[j] {
						ink[j] = false
						next = append(next, j)
					}
				}
			}
		}
		frontier, next = next, frontier
	}
}

// charBoxes 回这一行的字（可能补了空格）、每个字的框 [x, y, w, h]（空格是 nil）和字带 [y0, y1)。
func charBoxes(img *rgb, l line) ([]rune, [][]float64, int, int) {
	x0, y0 := int(l.box.x0), int(l.box.y0)
	x1, y1 := min(img.w, int(math.Ceil(l.box.x1))), min(img.h, int(math.Ceil(l.box.y1)))
	bw, bh := x1-x0, y1-y0
	ty0, ty1 := y0, y1
	var segs []seg
	if bw >= 2 && bh >= 2 {
		br, bg, bb := background(img, x0, y0, x1, y1)
		ink := make([]bool, bw*bh)
		for y := 0; y < bh; y++ {
			for x := 0; x < bw; x++ {
				r, g, b := img.at(x0+x, y0+y)
				ink[y*bw+x] = abs(r-br)+abs(g-bg)+abs(b-bb) > inkDiff
			}
		}
		dropLines(ink, bw, bh)
		rowInk := make([]int, bh)
		for y := 0; y < bh; y++ {
			for x := 0; x < bw; x++ {
				if ink[y*bw+x] {
					rowInk[y]++
				}
			}
		}
		first, last := textBand(rowInk, bw)
		if first >= 0 {
			ty0, ty1 = y0+first, y0+last+1
			gap := max(2, int(segGap*float64(last-first+1)))
			for x := 0; x < bw; x++ {
				inBand := false
				for y := first; y <= last && !inBand; y++ {
					inBand = ink[y*bw+x]
				}
				if !inBand {
					continue
				}
				if n := len(segs); n > 0 && x0+x-segs[n-1].z <= gap {
					segs[n-1].z = x0 + x
				} else {
					segs = append(segs, seg{x0 + x, x0 + x})
				}
			}
		}
	}
	boxes := make([][]float64, len(l.text))
	// 每个字归到哪一段（-1：没段可归）。
	which := make([]int, len(l.text))
	for i, c := range l.centres {
		which[i] = -1
		if isSpace(l.text[i]) || len(segs) == 0 {
			continue
		}
		best, bd := 0, math.Inf(1)
		for k, s := range segs {
			d := 0.0
			if c < float64(s.a) {
				d = float64(s.a) - c
			} else if c > float64(s.z+1) {
				d = c - float64(s.z+1)
			}
			if d < bd {
				best, bd = k, d
			}
		}
		which[i] = best
	}
	// 平均字距（估头尾用）。
	spacing := float64(ty1-ty0) * 0.8
	if n := len(l.centres); n > 1 {
		spacing = math.Max(1, (l.centres[n-1]-l.centres[0])/float64(n-1))
	}
	prevChar := func(i int) int {
		for j := i - 1; j >= 0; j-- {
			if !isSpace(l.text[j]) {
				return j
			}
		}
		return -1
	}
	nextChar := func(i int) int {
		for j := i + 1; j < len(l.text); j++ {
			if !isSpace(l.text[j]) {
				return j
			}
		}
		return -1
	}
	for i, c := range l.centres {
		if isSpace(l.text[i]) {
			continue
		}
		p, n := prevChar(i), nextChar(i)
		left, right := c-spacing/2, c+spacing/2
		if p >= 0 && (which[i] < 0 || which[p] == which[i]) {
			left = (l.centres[p] + c) / 2
		} else if which[i] >= 0 {
			left = float64(segs[which[i]].a)
		}
		if n >= 0 && (which[i] < 0 || which[n] == which[i]) {
			right = (c + l.centres[n]) / 2
		} else if which[i] >= 0 {
			right = float64(segs[which[i]].z + 1)
		}
		if which[i] >= 0 {
			s := segs[which[i]]
			left = math.Max(left, float64(s.a))
			right = math.Min(right, float64(s.z+1))
		}
		left = math.Max(left, float64(x0))
		right = math.Min(right, float64(x1))
		if right <= left {
			right = left + 1
		}
		boxes[i] = []float64{r1(left), float64(ty0), r1(right - left), float64(ty1 - ty0)}
	}
	text := make([]rune, 0, len(l.text)+4)
	out := make([][]float64, 0, len(l.text)+4)
	for i, r := range l.text {
		if p := prevChar(i); p == i-1 && p >= 0 && which[p] >= 0 && which[i] >= 0 && which[p] != which[i] &&
			!unicode.IsPunct(l.text[p]) && !unicode.IsPunct(r) {
			text = append(text, ' ')
			out = append(out, nil)
		}
		text = append(text, r)
		out = append(out, boxes[i])
	}
	return text, out, ty0, ty1
}

// textBand 找字带：从中线（或离中线最近的、有笔画的行）往上下扩，连着的、有笔画又不是一整行的行；
// 中间空白超过 1/12 框高（至少 1 行）就停。回 [first, last]，没有回 -1, -1。
func textBand(rowInk []int, bw int) (int, int) {
	bh := len(rowInk)
	textRow := func(y int) bool { return rowInk[y] > 0 && float64(rowInk[y]) < wideRow*float64(bw) }
	c := -1
	for d := 0; d <= bh/4 && c < 0; d++ {
		for _, y := range []int{bh/2 - d, bh/2 + d} {
			if y >= 0 && y < bh && textRow(y) {
				c = y
				break
			}
		}
	}
	if c < 0 {
		return -1, -1
	}
	allow := max(1, bh/12)
	first, last := c, c
	for y, blank := c-1, 0; y >= 0; y-- {
		if rowInk[y] == 0 {
			if blank++; blank > allow {
				break
			}
			continue
		}
		if !textRow(y) {
			break
		}
		first, blank = y, 0
	}
	for y, blank := c+1, 0; y < bh; y++ {
		if rowInk[y] == 0 {
			if blank++; blank > allow {
				break
			}
			continue
		}
		if !textRow(y) {
			break
		}
		last, blank = y, 0
	}
	return first, last
}

func isSpace(r rune) bool { return r == ' ' || r == '\t' || r == '　' }

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func r1(v float64) float64 { return math.Round(v*10) / 10 }

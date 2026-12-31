package main

import (
	"math"
	"sort"
	"strings"
)

// 孤零零的数字：格子里单独一个「1」「2」、角标上的「3」、一格一个的分数。检测模型对这种字很弱：
// 有时看得出那里有字，可是缩进去的字心只有一两个点宽、或者平均把握不够，当不成字框（det.go 里的 seeds）；
// 有时成了框，扩出来的又太小、只罩住半个字，认不出；深色底上的浅色小数字常常一点都看不出来。
// 识完字框以后按像素补一步（找笔画和逐格识字一个办法，见 cells.go）：
//   - 从哪找：seeds、没认出字的框，再加按像素找到的（pixelSpots：四周留白、大小像几位数字的一组边）。
//   - 找笔画（loneGlyph）：周围取底色，把和底色差得多的像素连成块；碰到找的那一块边上的不要（格线、边框、
//     一大片别的颜色），和起点叠着的、左右挨着的（同一个数的别的位）是字。要像数字：每一位一整块、从顶到底、
//     比字高窄；不是实心的（旗子、色块）、不是斜着的一块（闪电、叶子）、不是两头尖的。
//   - 取紧贴笔画的框、四周留一点白，单独识（框贴着字，宽不用补到 recMinW）。
//   - 只要全是数字、把握够 loneConf 的。汉字、字母检测模型自己找得到；图标认成字母、符号的多，只要数字少错很多。
const (
	loneConf    = 0.97 // 识出来的把握至少这么多（格子里的数字几乎都 0.99 以上；图标认成数字的多在 0.8～0.96）
	loneReach   = 2.0  // 找笔画的那一块：seed 往四周各扩它长边的这么多倍
	lonePxReach = 0.6  // pixelSpots 来的：往外扩这么多倍
	loneMinH    = 6    // 笔画框至少多高（像素）
	loneMaxSide = 160  // seed 长边超过这么多像素的不看（不是孤零零的一个字）
	loneSolid   = 0.35 // 实心：笔画里全涂满的正方形边长过字高的这么多倍
	loneTip     = 0.45 // 两头都是尖的：上下两头的笔画都不到一笔粗的这么多倍
	loneSlant   = 1.4  // 斜着的一块：笔画占框的比例不到「全涂满的正方形边长 ÷ 字高」的这么多倍
	loneEdge    = 60   // pixelSpots：比相邻像素暗（亮）这么多（三个通道的和）算边
	loneMaxPx   = 256  // pixelSpots 一张最多给多少处
	loneMaxRec  = 64   // 一张最多送识别多少个
)

// spot：要按笔画再找的地方（图里的像素）。px：按像素找到的（pixelSpots），框已经罩住整个数。
type spot struct {
	r  rect
	px bool
}

// loneBoxes：spots → 送识别的框（紧贴笔画、加过留白）。done 里的框（已经认出字的行）不再找；
// 紧挨在 lines 里哪个框（检测的字框、认出字的行）左右的不要：那是一行字检测漏掉的头尾，不是孤零零的数字。
func loneBoxes(img *rgb, spots []spot, done, lines []rect) []rect {
	var out []rect
	for _, s := range spots {
		side := math.Max(s.r.w(), s.r.h())
		if side > loneMaxSide {
			continue
		}
		cx, cy := (s.r.x0+s.r.x1)/2, (s.r.y0+s.r.y1)/2
		if inAny(cx, cy, done) || inAny(cx, cy, out) {
			continue
		}
		reach := loneReach
		if s.px {
			reach = lonePxReach // 按像素找到的框已经罩住整个数
		}
		g, ok := loneGlyph(img, s.r, side, reach*side)
		if !ok || overlapsAny(g, done, 0.2) || besideLine(g, lines) {
			continue
		}
		pad := math.Max(2, cellPad*g.h())
		b := rect{math.Max(0, g.x0-pad), math.Max(0, g.y0-pad), math.Min(float64(img.w), g.x1+pad), math.Min(float64(img.h), g.y1+pad)}
		dup := false
		for _, o := range out {
			dup = dup || iou(b, o) > 0.5
		}
		if !dup {
			out = append(out, b)
		}
	}
	return out
}

// loneGlyph：seed s（长边 side）那里的笔画框（图里的像素，不含留白；在 s 往外 reach 以内找）。不像数字的不要（见下）。
func loneGlyph(img *rgb, s rect, side, reach float64) (rect, bool) {
	clip := func(r rect) (int, int, int, int) {
		return max(0, int(math.Floor(r.x0))), max(0, int(math.Floor(r.y0))), min(img.w, int(math.Ceil(r.x1))), min(img.h, int(math.Ceil(r.y1)))
	}
	// 底色：seed 往外一点（字是稀疏的，最多的颜色就是它所在那一格的底色）。
	near := math.Max(3, 0.8*side)
	bx0, by0, bx1, by1 := clip(rect{s.x0 - near, s.y0 - near, s.x1 + near, s.y1 + near})
	if bx1-bx0 < 4 || by1-by0 < 4 {
		return rect{}, false
	}
	bg := cellBackground(img, bx0, by0, bx1, by1)
	reach = math.Max(6, reach)
	x0, y0, x1, y1 := clip(rect{s.x0 - reach, s.y0 - reach, s.x1 + reach, s.y1 + reach})
	w, h := x1-x0, y1-y0
	ink := make([]bool, w*h)
	for y := 0; y < h; y++ {
		row := img.pix[((y0+y)*img.w+x0)*3 : ((y0+y)*img.w+x1)*3]
		for x := 0; x < w; x++ {
			ink[y*w+x] = abs(int(row[x*3])-bg[0])+abs(int(row[x*3+1])-bg[1])+abs(int(row[x*3+2])-bg[2]) > inkDiff
		}
	}
	// 连成块：每块的外接框，碰没碰到这一块的边（图边不算：字可以挨着图边）。label 是每个像素属于第几块（从 1 起）。
	type blob struct {
		x0, y0, x1, y1 int // 含两头，这一块里的像素
		n              int
		edge           bool
	}
	var blobs []blob
	label := make([]int32, w*h)
	stack := make([]int, 0, 64)
	for start := range ink {
		if !ink[start] || label[start] != 0 {
			continue
		}
		id := int32(len(blobs) + 1)
		b := blob{x0: w, y0: h, x1: -1, y1: -1}
		stack = append(stack[:0], start)
		label[start] = id
		for len(stack) > 0 {
			i := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			x, y := i%w, i/w
			b.n++
			b.x0, b.y0, b.x1, b.y1 = min(b.x0, x), min(b.y0, y), max(b.x1, x), max(b.y1, y)
			if (x == 0 && x0 > 0) || (y == 0 && y0 > 0) || (x == w-1 && x1 < img.w) || (y == h-1 && y1 < img.h) {
				b.edge = true
			}
			for dy := -1; dy <= 1; dy++ {
				for dx := -1; dx <= 1; dx++ {
					nx, ny := x+dx, y+dy
					if nx < 0 || ny < 0 || nx >= w || ny >= h {
						continue
					}
					if j := ny*w + nx; ink[j] && label[j] == 0 {
						label[j] = id
						stack = append(stack, j)
					}
				}
			}
		}
		blobs = append(blobs, b)
	}
	// 和 seed 叠着的块是字。
	sx0, sy0, sx1, sy1 := int(math.Floor(s.x0))-x0-1, int(math.Floor(s.y0))-y0-1, int(math.Ceil(s.x1))-x0, int(math.Ceil(s.y1))-y0
	g := blob{x0: w, y0: h, x1: -1, y1: -1}
	used := make([]bool, len(blobs))
	ok := func(b blob) bool { return !b.edge && b.n >= 2 }
	for k, b := range blobs {
		if ok(b) && b.x1 >= sx0 && b.x0 <= sx1 && b.y1 >= sy0 && b.y0 <= sy1 {
			used[k] = true
			g.x0, g.y0, g.x1, g.y1 = min(g.x0, b.x0), min(g.y0, b.y0), max(g.x1, b.x1), max(g.y1, b.y1)
		}
	}
	if g.x1 < 0 {
		return rect{}, false
	}
	// 左右挨得近、高低和它叠着一半以上的块也算（同一个数的别的位）；落在框里的也算。
	for grew := true; grew; {
		grew = false
		gh := g.y1 - g.y0 + 1
		for k, b := range blobs {
			if used[k] || !ok(b) {
				continue
			}
			bh := b.y1 - b.y0 + 1
			vo := min(g.y1, b.y1) - max(g.y0, b.y0) + 1
			gap := max(b.x0-g.x1, g.x0-b.x1) - 1
			inside := b.x0 >= g.x0 && b.x1 <= g.x1 && b.y0 >= g.y0 && b.y1 <= g.y1
			if inside || (vo*2 >= min(gh, bh) && bh <= 2*gh && gh <= 2*bh && float64(gap) <= 0.5*float64(gh)) {
				used[k], grew = true, true
				g.x0, g.y0, g.x1, g.y1 = min(g.x0, b.x0), min(g.y0, b.y0), max(g.x1, b.x1), max(g.y1, b.y1)
			}
		}
	}
	gw, gh := g.x1-g.x0+1, g.y1-g.y0+1
	if gh < loneMinH || gw > 8*gh {
		return rect{}, false
	}
	// 像一串数字：每一位是一整块，从顶到底（至少字高的 0.7），比字高窄（不到 0.9）。
	// 汉字、字母组合、图标（「+」、圆圈、箭头）多半过不了，省得送去识。
	for k, b := range blobs {
		if used[k] && (float64(b.y1-b.y0+1) < 0.7*float64(gh) || float64(b.x1-b.x0+1) >= 0.9*float64(gh)) {
			return rect{}, false
		}
	}
	// 实心：笔画里有一块边长过 loneSolid 个字高（至少 4 像素）的正方形全是笔画（旗子、圆点、色块）。字的笔画再粗也没有这么宽。
	// 斜着的一块（闪电、斜放的叶子）：笔画粗，可是占外接框不多。字的笔画粗，占的也多（粗体「1」「4」也有框的一半）。
	n := 0
	for k, b := range blobs {
		if used[k] {
			n += b.n
		}
	}
	sq := float64(maxSquare(label, used, w, g.x0, g.y0, g.x1, g.y1))
	fill := float64(n) / float64(gw*gh)
	// 两头都是尖的（闪电、星星的角）：最上面、最下面各 0.12 个字高的那几行，笔画都不到一笔粗的 loneTip。
	// 数字总有一头是平的或圆的（「1」「4」「7」底下那一竖，「2」底下那一横，「0」「8」上下的弧）。
	k := max(1, int(math.Round(0.12*float64(gh))))
	ends := func(ya int) float64 {
		c := 0
		for y := ya; y < ya+k; y++ {
			for x := g.x0; x <= g.x1; x++ {
				if l := label[y*w+x]; l > 0 && used[l-1] {
					c++
				}
			}
		}
		return float64(c) / (float64(k) * math.Max(1, sq))
	}
	top, bot := ends(g.y0), ends(g.y1+1-k)
	if sq >= math.Max(4, loneSolid*float64(gh)) || fill < loneSlant*sq/float64(gh) || max(top, bot) < loneTip {
		return rect{}, false
	}
	return rect{float64(x0 + g.x0), float64(y0 + g.y0), float64(x0 + g.x1 + 1), float64(y0 + g.y1 + 1)}, true
}

// maxSquare：[x0, x1] × [y0, y1]（含两头）里，全是 used 那几块的像素的最大正方形的边长。
func maxSquare(label []int32, used []bool, w, x0, y0, x1, y1 int) int {
	bw := x1 - x0 + 1
	prev, cur := make([]int, bw+1), make([]int, bw+1)
	best := 0
	for y := y0; y <= y1; y++ {
		for x := x0; x <= x1; x++ {
			k := x - x0 + 1
			if l := label[y*w+x]; l > 0 && used[l-1] {
				cur[k] = 1 + min(prev[k], cur[k-1], prev[k-1])
				best = max(best, cur[k])
			} else {
				cur[k] = 0
			}
		}
		prev, cur = cur, prev
	}
	return best
}

// pixelSpots：检测一点没看出来的孤零零的数字（深色底上的浅色小数字常常这样）：按像素找。
// 比上下左右的邻居暗得多的点（深边）、亮得多的点（浅边）各自连块（只算一边，格子里的小字离格线只有一个像素也不会连上）。
// 大小像一个字的（高 loneMinH～loneMaxSide 像素，每一块从顶到底、比高窄：像一位数字），左右挨着的并成一组（一个数的几位）；
// 一组四周留白（框外 0.3 个字高以内没有别的小块：不是花纹、图标、一行字的一部分）才要。碰着 skip 里的框（检测的字框）的不要。
// 大图先缩一半（两倍屏的字缩完也够大）。
func pixelSpots(img *rgb, skip []rect) []rect {
	s := 1
	if img.w*img.h > 1500000 {
		s = 2
	}
	w, h := img.w/s, img.h/s
	if w < 4 || h < 4 {
		return nil
	}
	// 每个点三个通道的和（缩的时候取 s × s 的平均）。
	lum := make([]int16, w*h)
	par(h, func(ya, yb int) {
		for y := ya; y < yb; y++ {
			for x := 0; x < w; x++ {
				v := 0
				for dy := 0; dy < s; dy++ {
					i := ((y*s+dy)*img.w + x*s) * 3
					for dx := 0; dx < s; dx++ {
						v += int(img.pix[i]) + int(img.pix[i+1]) + int(img.pix[i+2])
						i += 3
					}
				}
				lum[y*w+x] = int16(v / (s * s))
			}
		}
	})
	// 1：深边，2：浅边。
	kind := make([]uint8, w*h)
	par(h, func(ya, yb int) {
		for y := ya; y < yb; y++ {
			for x := 0; x < w; x++ {
				i := y*w + x
				v, lo, hi := lum[i], lum[i], lum[i]
				if x > 0 {
					lo, hi = min(lo, lum[i-1]), max(hi, lum[i-1])
				}
				if x+1 < w {
					lo, hi = min(lo, lum[i+1]), max(hi, lum[i+1])
				}
				if y > 0 {
					lo, hi = min(lo, lum[i-w]), max(hi, lum[i-w])
				}
				if y+1 < h {
					lo, hi = min(lo, lum[i+w]), max(hi, lum[i+w])
				}
				var k uint8
				if hi-v > loneEdge {
					k |= 1
				}
				if v-lo > loneEdge {
					k |= 2
				}
				kind[i] = k
			}
		}
	})
	// 深字浅底时浅边是字外面的一圈（浅字深底反过来），两种都找到的同一个字只留先找到的（loneGlyph 不分深浅）。
	out := edgeSpots(kind, 1, w, h, s, skip, loneMaxPx)
	return append(out, edgeSpots(kind, 2, w, h, s, append(skip[:len(skip):len(skip)], out...), loneMaxPx-len(out))...)
}

// edgeSpots：pixelSpots 的后半：一种边（kind 里的 bit；缩过 s 倍的图上 w × h）按行段连块、并组、看四周留白，
// 回图里的框，最多 limit 个。
func edgeSpots(kind []uint8, bit uint8, w, h, s int, skip []rect, limit int) []rect {
	if limit <= 0 {
		return nil
	}
	// 每行连着的一段是一个 run；上下两行的 run 挨着（含斜着挨）就是同一块（并查集）。
	type run struct {
		x0, x1 int32 // 含两头
		c      int32 // 属于哪一块（并查集的根要 find）
	}
	rows := make([][]run, h)
	par(h, func(ya, yb int) {
		for y := ya; y < yb; y++ {
			row := kind[y*w : (y+1)*w]
			var rs []run
			for x := 0; x < w; {
				if row[x]&bit == 0 {
					x++
					continue
				}
				e := x
				for e < w && row[e]&bit != 0 {
					e++
				}
				rs = append(rs, run{int32(x), int32(e - 1), -1})
				x = e
			}
			rows[y] = rs
		}
	})
	type comp struct{ x0, y0, x1, y1, g int }
	var comps []comp
	find := func(k int) int {
		for comps[k].g != k {
			comps[k].g = comps[comps[k].g].g
			k = comps[k].g
		}
		return k
	}
	for y := 0; y < h; y++ {
		var prev []run
		if y > 0 {
			prev = rows[y-1]
		}
		j := 0
		for k := range rows[y] {
			r := &rows[y][k]
			for j < len(prev) && prev[j].x1 < r.x0-1 {
				j++
			}
			for jj := j; jj < len(prev) && prev[jj].x0 <= r.x1+1; jj++ {
				a := find(int(prev[jj].c))
				if r.c < 0 {
					r.c = int32(a)
				} else if b := find(int(r.c)); a != b {
					comps[a].g = b
				}
			}
			if r.c < 0 {
				r.c = int32(len(comps))
				comps = append(comps, comp{g: len(comps), x0: w, y0: h, x1: -1, y1: -1})
			}
		}
	}
	// 每块的外接框（并到根上），每个 run 记成根。
	box := make([]comp, len(comps))
	for i := range box {
		box[i] = comp{x0: w, y0: h, x1: -1, y1: -1, g: i}
	}
	for y := 0; y < h; y++ {
		for k := range rows[y] {
			r := &rows[y][k]
			c := find(int(r.c))
			r.c = int32(c)
			b := &box[c]
			b.x0, b.x1, b.y0, b.y1 = min(b.x0, int(r.x0)), max(b.x1, int(r.x1)), min(b.y0, y), max(b.y1, y)
		}
	}
	minH, maxH := max(3, loneMinH/s), loneMaxSide/s
	var cand []int
	for i, b := range box {
		if b.x1 < 0 {
			continue
		}
		cw, ch := b.x1-b.x0+1, b.y1-b.y0+1
		if ch >= minH && ch <= maxH && 10*cw < 9*ch {
			cand = append(cand, i)
		}
	}
	// 并组：高低叠着一半以上、左右隔得不远的（一个数的几位）。一个框在另一个框里的不并：可能是格子、牌子的边框里的字
	// （字自己会另成一组），也可能是粗笔画的字里面那圈边（它四周不留白，不要）。
	grp := func(k int) int {
		for box[k].g != k {
			box[k].g = box[box[k].g].g
			k = box[k].g
		}
		return k
	}
	sort.Slice(cand, func(a, b int) bool { return box[cand[a]].x0 < box[cand[b]].x0 })
	for ai, a := range cand {
		ca := box[a]
		ha := ca.y1 - ca.y0 + 1
		for _, b := range cand[ai+1:] {
			cb := box[b]
			if cb.x0 > ca.x1+ha {
				break
			}
			hb := cb.y1 - cb.y0 + 1
			vo := min(ca.y1, cb.y1) - max(ca.y0, cb.y0) + 1
			gap := cb.x0 - ca.x1 - 1
			inside := (cb.x1 <= ca.x1 && cb.y0 >= ca.y0 && cb.y1 <= ca.y1) || (ca.x0 >= cb.x0 && ca.x1 <= cb.x1 && ca.y0 >= cb.y0 && ca.y1 <= cb.y1)
			if !inside && vo*2 >= min(ha, hb) && ha <= 2*hb && hb <= 2*ha && 2*gap <= max(ha, hb) {
				box[grp(a)].g = grp(b)
			}
		}
	}
	type group struct {
		x0, y0, x1, y1 int
		parts          []int
	}
	groups := map[int]*group{}
	var order []int
	for _, k := range cand {
		r := grp(k)
		c := box[k]
		g := groups[r]
		if g == nil {
			g = &group{x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1}
			groups[r] = g
			order = append(order, r)
		}
		g.x0, g.y0, g.x1, g.y1 = min(g.x0, c.x0), min(g.y0, c.y0), max(g.x1, c.x1), max(g.y1, c.y1)
		g.parts = append(g.parts, k)
	}
	var out []rect
	for _, r := range order {
		g := groups[r]
		gw, gh := g.x1-g.x0+1, g.y1-g.y0+1
		if gh < minH || gh > maxH || gw > 8*gh {
			continue
		}
		// 每一位从顶到底（字母组合、汉字的偏旁高低不齐）。
		digits := true
		for _, k := range g.parts {
			digits = digits && 10*(box[k].y1-box[k].y0+1) >= 7*gh
		}
		if !digits {
			continue
		}
		im := rect{float64(g.x0 * s), float64(g.y0 * s), float64((g.x1 + 1) * s), float64((g.y1 + 1) * s)}
		if overlapsAny(im, skip, 0) {
			continue
		}
		// 四周留白：框外 0.3 个字高以内没有别的小块的边。大块（长宽有这一组三倍多的：格线、边框）不算：
		// 格子里的字离格线可能只有一两个像素。
		mg := max(2, int(math.Round(0.3*float64(gh))))
		big := 3 * max(gw, gh)
		ax0, ax1 := g.x0-mg, g.x1+mg
		clean := true
		for y := max(0, g.y0-mg); y <= min(h-1, g.y1+mg) && clean; y++ {
			inner := y >= g.y0 && y <= g.y1
			for _, rn := range rows[y] {
				if int(rn.x1) < ax0 || int(rn.x0) > ax1 {
					continue
				}
				if inner && int(rn.x0) >= g.x0 && int(rn.x1) <= g.x1 {
					continue // 框里面不看（粗笔画的字里面那圈边）
				}
				c := int(rn.c)
				if grp(c) == r {
					continue
				}
				if b := box[c]; b.x1-b.x0+1 <= big && b.y1-b.y0+1 <= big {
					clean = false
					break
				}
			}
		}
		if clean {
			out = append(out, im)
			if len(out) >= limit {
				break
			}
		}
	}
	return out
}

// readLone：识完字框以后，按笔画补找孤零零的字（见上）。boxes 是检测的字框，read 是已经认出字的行的框。
func (e *engine) readLone(img *rgb, seeds, boxes, read []rect) ([]line, error) {
	var spots []spot
	for _, s := range seeds {
		spots = append(spots, spot{r: s})
	}
	for _, b := range boxes {
		if !inAny((b.x0+b.x1)/2, (b.y0+b.y1)/2, read) {
			spots = append(spots, spot{r: b})
		}
	}
	for _, r := range pixelSpots(img, append(append([]rect(nil), boxes...), read...)) {
		spots = append(spots, spot{r: r, px: true})
	}
	todo := loneBoxes(img, spots, read, append(append([]rect(nil), boxes...), read...))
	if len(todo) > loneMaxRec {
		todo = todo[:loneMaxRec]
	}
	if len(todo) == 0 {
		return nil, nil
	}
	found, err := e.recognizeW(img, todo, cellRecW)
	if err != nil {
		return nil, err
	}
	out := found[:0]
	for _, l := range found {
		t := strings.TrimSpace(string(l.text))
		if t == "" || l.conf < loneConf {
			continue
		}
		if strings.Trim(t, "0123456789") != "" {
			continue
		}
		out = append(out, l)
	}
	return out, nil
}

// besideLine：g 左右不到 0.8 个字高的地方有个差不多一样高、上下对齐的框（同一行字的别的部分）。
func besideLine(g rect, rs []rect) bool {
	for _, r := range rs {
		vo := math.Min(g.y1, r.y1) - math.Max(g.y0, r.y0)
		gap := math.Max(r.x0-g.x1, g.x0-r.x1)
		if vo >= 0.5*g.h() && r.h() <= 2.5*g.h() && gap >= 0 && gap <= 0.8*g.h() {
			return true
		}
	}
	return false
}

func inAny(x, y float64, rs []rect) bool {
	for _, r := range rs {
		if x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1 {
			return true
		}
	}
	return false
}

// overlapsAny：g 和哪个框叠着的地方超过它自己的 frac。
func overlapsAny(g rect, rs []rect, frac float64) bool {
	for _, r := range rs {
		ix := math.Min(g.x1, r.x1) - math.Max(g.x0, r.x0)
		iy := math.Min(g.y1, r.y1) - math.Max(g.y0, r.y0)
		if ix > 0 && iy > 0 && ix*iy > frac*g.w()*g.h() {
			return true
		}
	}
	return false
}

func iou(a, b rect) float64 {
	ix := math.Min(a.x1, b.x1) - math.Max(a.x0, b.x0)
	iy := math.Min(a.y1, b.y1) - math.Max(a.y0, b.y0)
	if ix <= 0 || iy <= 0 {
		return 0
	}
	i := ix * iy
	return i / (a.w()*a.h() + b.w()*b.h() - i)
}

// recognizeAll：识字框里的字，再按笔画补找孤零零的字（行接在后面）。
func (e *engine) recognizeAll(img *rgb, boxes, seeds, read []rect) ([]line, error) {
	found, err := e.recognize(img, boxes)
	if err != nil {
		return nil, err
	}
	for _, l := range found {
		read = append(read, l.box)
	}
	lone, err := e.readLone(img, seeds, boxes, read)
	if err != nil {
		return nil, err
	}
	return append(found, lone...), nil
}

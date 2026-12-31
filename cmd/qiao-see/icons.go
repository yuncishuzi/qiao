package main

import (
	"math"
	"sort"
	"unicode"
)

// 没有字的小图标（工具栏、侧边栏、标签栏、窗口角上的按钮）：宿主给它们编号，模型写 click #i3 就能点，不用看图估坐标。
// 识字请求带 "icons": true 时才找（不带不花时间），回 "icons": [[x, y, w, h], …]（整张截图的像素，同 lines）。
// "pt" 可选：每点几个像素（2 倍屏是 2）；不给按读出的字行高估。
//
// 怎么找（不用模型，按 1 点 1 像素看）：
//   - 笔画：和右边、下边的点亮度差得多的地方（图标和底色反差明显）；读出来的字（行框外扩一点）里的不算。
//   - 隔着 2 点以内的笔画连成一个（齿轮的齿、三个点的「更多」）。
//   - 留下：宽高 iconMin～iconMax 点、长宽比不过 iconAspect（细线、滚动条、光标不要）；
//     四周一圈 iconRing 点基本空着（挤在图片、成片内容里的不要）；
//     里面颜色不多（照片、头像墙每张照片颜色多，不要）。
//   - 一个套着另一个（按钮的框和里面的图标）留外面那个。
//   - 最多 iconMax 个，从上到下、从左到右。
const (
	iconMin      = 10   // 点：最小边（12 点的图标连上抗锯齿的边量出来常是 10～11）
	iconMax      = 48   // 点：最大边
	iconAspect   = 2.5  // 长边 ÷ 短边最多
	iconEdge     = 18   // 亮度差多少算笔画（0～255）：浅灰的按钮框（#ddd 上下抗锯齿）也要算上
	iconTextConf = 0.6  // 行的把握到这么多，里面的字母、数字、汉字才当字
	iconRing     = 3    // 点：四周看多宽的一圈
	iconRingInk  = 0.06 // 一边的那一条里笔画超过这么多算挤着
	iconColors   = 20   // 颜色（每通道取高 3 位）占到九成要几种以上算照片
	iconCap      = 60
)

// iconScale：每点几个像素。给了 pt 用 pt；不给按读出的字估：每个字的框高（界面字一般 11～15 点：1 倍屏 14～16 像素，
// 2 倍屏 28～32），中位数 22 像素以上算 2 倍屏。不看行框：检测框比字高 1.5～2 倍（12-20 一张 1 倍屏的行框 30 多像素）。
func iconScale(pt float64, lines []outLine) int {
	if pt >= 1 {
		return max(1, int(math.Round(pt)))
	}
	var hs []float64
	for _, l := range lines {
		for _, c := range l.Ch {
			if len(c) == 4 && c[3] > 0 {
				hs = append(hs, c[3])
			}
		}
	}
	if len(hs) < 5 {
		return 1
	}
	sort.Float64s(hs)
	if hs[len(hs)/2] >= 22 {
		return 2
	}
	return 1
}

// findIcons：找图标，回整张图的像素框。
func findIcons(img *rgb, lines []outLine, pt float64) [][4]int {
	k := iconScale(pt, lines)
	w, h := img.w/k, img.h/k
	if w < iconMin*2 || h < iconMin*2 {
		return [][4]int{}
	}
	// 缩到 1 点 1 像素：亮度，和每点的颜色（取左上那个像素，只拿来数颜色种类）
	lum := make([]int16, w*h)
	col := make([]uint16, w*h)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var s int
			for dy := 0; dy < k; dy++ {
				p := ((y*k+dy)*img.w + x*k) * 3
				for dx := 0; dx < k; dx++ {
					s += 299*int(img.pix[p]) + 587*int(img.pix[p+1]) + 114*int(img.pix[p+2])
					p += 3
				}
			}
			lum[y*w+x] = int16(s / (1000 * k * k))
			p := ((y*k)*img.w + x*k) * 3
			col[y*w+x] = uint16(img.pix[p]>>5)<<6 | uint16(img.pix[p+1]>>5)<<3 | uint16(img.pix[p+2]>>5)
		}
	}
	// 读出来的字盖住的地方（每个字的框外扩 1 点）不算笔画。只盖可信的字：把握 iconTextConf 以上的行里的字母、数字、汉字；
	// 图标常被读成乱码（电话读成「&」，「王小明&」0.81；一排按钮读成「口x口」0.50），那些不盖，图标照样找。
	// 不按整行盖：一行字的框常连着后面没读出来的图标按钮。
	text := make([]bool, w*h)
	var chars [][4]int // 可信的字（点）：框住整个字的候选是文字按钮，不算图标
	for _, l := range lines {
		if l.C < iconTextConf {
			continue
		}
		rs := []rune(l.T)
		for i, c := range l.Ch {
			if len(c) != 4 || i >= len(rs) || !(unicode.IsLetter(rs[i]) || unicode.IsDigit(rs[i])) {
				continue
			}
			x0, y0 := max(0, int(c[0])/k-1), max(0, int(c[1])/k-1)
			x1, y1 := min(w, int(c[0]+c[2])/k+2), min(h, int(c[1]+c[3])/k+2)
			chars = append(chars, [4]int{x0, y0, x1, y1})
			for y := y0; y < y1; y++ {
				for x := x0; x < x1; x++ {
					text[y*w+x] = true
				}
			}
		}
	}
	edge := make([]bool, w*h)
	for y := 0; y < h-1; y++ {
		for x := 0; x < w-1; x++ {
			i := y*w + x
			if text[i] {
				continue
			}
			// 差得多的两个点都算（只算一边，框会往左上偏一点），框最后四周各收一点
			a := lum[i]
			if abs16(a-lum[i+1]) > iconEdge && !text[i+1] {
				edge[i], edge[i+1] = true, true
			}
			if abs16(a-lum[i+w]) > iconEdge && !text[i+w] {
				edge[i], edge[i+w] = true, true
			}
		}
	}
	// 笔画按 8 邻接连成小块；再把隔着 2 点以内的小块并起来（齿轮的齿、三个点的「更多」、按钮框和里面的图标），
	// 并完超过 iconMax 的不并（一排挨着的按钮各算各的，12-20 聊天页：一排五个按钮连成一块整个扔了）。
	label := make([]int32, w*h)
	type blob struct{ x0, y0, x1, y1, n int }
	var blobs []blob
	stack := make([]int32, 0, 1024)
	for s := range edge {
		if !edge[s] || label[s] != 0 {
			continue
		}
		id := int32(len(blobs) + 1)
		b := blob{x0: w, y0: h, x1: -1, y1: -1}
		label[s] = id
		stack = append(stack[:0], int32(s))
		for len(stack) > 0 {
			i := int(stack[len(stack)-1])
			stack = stack[:len(stack)-1]
			x, y := i%w, i/w
			b.n++
			b.x0, b.y0, b.x1, b.y1 = min(b.x0, x), min(b.y0, y), max(b.x1, x), max(b.y1, y)
			for dy := -1; dy <= 1; dy++ {
				for dx := -1; dx <= 1; dx++ {
					xx, yy := x+dx, y+dy
					if xx < 0 || yy < 0 || xx >= w || yy >= h {
						continue
					}
					j := yy*w + xx
					if edge[j] && label[j] == 0 {
						label[j] = id
						stack = append(stack, int32(j))
					}
				}
			}
		}
		blobs = append(blobs, b)
	}
	// 并：按 16 点的格子找邻居，只看框不超过 iconMax 的
	parent := make([]int, len(blobs))
	for i := range parent {
		parent[i] = i
	}
	var find func(int) int
	find = func(i int) int {
		for parent[i] != i {
			parent[i] = parent[parent[i]]
			i = parent[i]
		}
		return i
	}
	const cell = 16
	gw := w/cell + 1
	grid := map[int][]int{}
	for i, b := range blobs {
		if b.x1-b.x0 >= iconMax || b.y1-b.y0 >= iconMax {
			continue
		}
		for gy := b.y0 / cell; gy <= b.y1/cell; gy++ {
			for gx := b.x0 / cell; gx <= b.x1/cell; gx++ {
				grid[gy*gw+gx] = append(grid[gy*gw+gx], i)
			}
		}
	}
	for changed := true; changed; {
		changed = false
		for _, list := range grid {
			for ai := 0; ai < len(list); ai++ {
				for bi := ai + 1; bi < len(list); bi++ {
					ra, rb := find(list[ai]), find(list[bi])
					if ra == rb {
						continue
					}
					a, c := blobs[ra], blobs[rb]
					gx := max(a.x0, c.x0) - min(a.x1, c.x1) - 1
					gy := max(a.y0, c.y0) - min(a.y1, c.y1) - 1
					if gx > 2 || gy > 2 {
						continue
					}
					m := blob{min(a.x0, c.x0), min(a.y0, c.y0), max(a.x1, c.x1), max(a.y1, c.y1), a.n + c.n}
					if m.x1-m.x0+1 > iconMax || m.y1-m.y0+1 > iconMax {
						continue
					}
					parent[rb] = ra
					blobs[ra] = m
					changed = true
				}
			}
		}
	}
	merged := blobs[:0:0]
	for i := range blobs {
		if find(i) == i {
			merged = append(merged, blobs[i])
		}
	}
	blobs = merged
	type cand struct{ x0, y0, x1, y1 int } // 含两头，点
	var cs []cand
	for _, b := range blobs {
		if b.n == 0 {
			continue
		}
		bw, bh := b.x1-b.x0+1, b.y1-b.y0+1
		if bw < iconMin || bh < iconMin || bw > iconMax || bh > iconMax || float64(max(bw, bh)) > iconAspect*float64(min(bw, bh)) {
			continue
		}
		// 四周一圈：上下左右各看 iconRing 点宽的一条，笔画多的算「挤着」；三边以上挤着的不要（图片里、成片的内容里）。
		// 只有一两边挨着的照样留（一排挨着的按钮、一列侧栏图标，12-20 合成工具栏：边挨着边的按钮被当成挤着）。
		busy := 0
		for side := 0; side < 4; side++ {
			var n, ink int
			for t := -iconRing; t <= max(bw, bh)+iconRing; t++ {
				for d := 1; d <= iconRing; d++ {
					var x, y int
					switch side {
					case 0:
						x, y = b.x0+t, b.y0-d
					case 1:
						x, y = b.x0+t, b.y1+d
					case 2:
						x, y = b.x0-d, b.y0+t
					default:
						x, y = b.x1+d, b.y0+t
					}
					if (side < 2 && t > bw+iconRing-1) || (side >= 2 && t > bh+iconRing-1) {
						continue
					}
					n++
					if x >= 0 && y >= 0 && x < w && y < h && edge[y*w+x] {
						ink++
					}
				}
			}
			if float64(ink) > iconRingInk*float64(n) {
				busy++
			}
		}
		if busy >= 3 {
			continue
		}
		// 颜色不多：数占到九成要几种颜色
		var count [512]int
		for y := b.y0; y <= b.y1; y++ {
			for x := b.x0; x <= b.x1; x++ {
				count[col[y*w+x]]++
			}
		}
		sorted := count[:]
		sort.Sort(sort.Reverse(sort.IntSlice(sorted)))
		need, kinds := bw*bh*9/10, 0
		for _, c := range sorted {
			if need <= 0 || c == 0 {
				break
			}
			need -= c
			kinds++
		}
		if kinds >= iconColors {
			continue
		}
		// 框里有可信的字（中心在框里）：文字按钮，按字就能点
		hasText := false
		for _, c := range chars {
			cx, cy := (c[0]+c[2])/2, (c[1]+c[3])/2
			if cx >= b.x0 && cx <= b.x1 && cy >= b.y0 && cy <= b.y1 {
				hasText = true
				break
			}
		}
		if hasText {
			continue
		}
		cs = append(cs, cand{b.x0, b.y0, b.x1, b.y1})
	}
	// 一个套着另一个：留外面那个
	inside := func(a, b cand) bool { return a.x0 >= b.x0 && a.y0 >= b.y0 && a.x1 <= b.x1 && a.y1 <= b.y1 }
	var keep []cand
	for i, a := range cs {
		drop := false
		for j, b := range cs {
			if i != j && inside(a, b) && !(inside(b, a) && j > i) {
				drop = true
				break
			}
		}
		if !drop {
			keep = append(keep, a)
		}
	}
	// 从上到下、从左到右：中心高度差不到半个图标算同一排
	sort.Slice(keep, func(i, j int) bool {
		a, b := keep[i], keep[j]
		ay, by := a.y0+a.y1, b.y0+b.y1
		if abs(ay-by) > (a.y1-a.y0+b.y1-b.y0)/2 {
			return ay < by
		}
		return a.x0 < b.x0
	})
	if len(keep) > iconCap {
		keep = keep[:iconCap]
	}
	out := make([][4]int, len(keep))
	for i, c := range keep {
		x0, y0, x1, y1 := c.x0+1, c.y0+1, c.x1-1, c.y1-1 // 收回笔画两边都算多出的那一点
		out[i] = [4]int{x0 * k, y0 * k, (x1 - x0 + 1) * k, (y1 - y0 + 1) * k}
	}
	return out
}

func abs16(v int16) int16 {
	if v < 0 {
		return -v
	}
	return v
}

package main

import (
	"encoding/binary"
	"math"
	"runtime"
	"sort"
	"sync"
	"sync/atomic"
	"time"
	"unicode"
)

// 通用控件的形状（设计稿 2026-12-18 视觉层 §4「找形状」）：勾选框、单选、开关、输入框、有边框或底色的按钮。
// 控件树读不到的界面（画出来的界面、远程桌面、读不全的应用）靠它知道「这里有个勾选框、勾着」，宿主编号，模型写编号点。
// 识字请求带 "shapes": true 时才找（不带不花时间），回 "shapes": [{"k", "b": [x, y, w, h], "on"}, …]（整张截图的像素，同 lines）；
// k 是 checkbox / radio / switch / input / button；on 是勾没勾、选没选、开没开（输入框、按钮是 null）。"pt" 同找图标。
//
// 怎么找（不用模型，按 1 点 1 像素看）：
//   - 边：和右边、下边的点颜色差得多（任一通道差 shapeEdge 以上）的点（只记这一个：隔着两点的两个框不连成一块）；
//     边按 8 邻接连成一块块。
//   - 一块边围起来的整片（从框外往里灌，灌不进去的都算）就是这个东西的轮廓。逐行、逐列量轮廓左右、上下缺了多少，
//     和「圆角矩形，圆角半径 r」比，挑最合的 r：r 接近半边长是圆或胶囊，小是方框。差得多的（字、图形、照片里的一块）不要。
//   - 里面（轮廓往里收两三点）的主色、和主色差得多的「墨」占多少、墨在哪；外面一圈的主色是底色。
//   - 小方块：里面和底色一样、没墨、边框显眼的是没勾的勾选框；墨像对勾（左上角空着）是勾了的；整块填了色却没墨的
//     是色块（图例、调色板），框里画着字、横线的是图标按钮，都不要。
//     小圆：同样；墨是正中的实心圆点，或者填了艳色的圆正中一点、一圈别的颜色，是选了的单选（齿轮、ⓘ 这类图标不算）。
//     胶囊（宽是高的 1.45～2.9 倍、里面只有两种颜色）：中间上沿的颜色是轨道，两头的中心哪个和轨道差得多哪个是钮；钮在右是开。
//     轨道和底色差得太少、边没连起来的，只看得见圆钮：一边紧挨着一段颜色均匀的轨道，也算开关。
//   - 长条框：里面有读出的字、字在中间的是按钮；字靠左、框够长、有边框（或字是浅色的占位字）的是输入框；
//     没字、里面几乎空着、颜色不艳的长条是空输入框。数字的短框（角标、日历格、数字方块）不要。
//   - 挨着的几个框（叠着的输入框、挨着的按钮）边连成一块的，按里面连成的一片片拆开；三排以上对齐成列的格子是表格，不要。
//   - 读出的字（不是框形的字）盖着的小方块、小圆不要：「口」「回」「日」「O」这类字的轮廓也是方的、圆的；
//     单独一个、和前后的字隔开的「口」「□」「○」是识字把勾选框、单选读成了字，照样留。
//   - 同样大小、排成横竖都有三个以上的一片（游戏盘面、日历、调色板）不要。
const (
	shapeEdge     = 10   // 颜色差多少算边（0～255，取三个通道里差得最多的）：浅灰轨道（#e9e9eb）放在浅灰底（#f5f5f7）上也要算上
	shapeMinSide  = 9.0  // 点：最小边（13 点的勾选框；1.5 倍屏缩到 1 倍会小一点）
	shapeSmallMax = 26.0 // 点：勾选框、单选最大边
	shapeTallMax  = 60.0 // 点：输入框、按钮、开关最高
	shapeWideMax  = 1000 // 点：最宽
	shapeFitErr   = 0.9  // 轮廓和圆角矩形平均差多少点以内算合（每边）
	shapeInk      = 0.07 // 里面墨占这么多以上算有东西（对勾、圆点）
	shapeBlank    = 0.03 // 里面墨不到这么多算空着
	shapeCap      = 80
	shapeMaxCands = 400                    // 候选多过这么多不像界面（盘面、成片的小方框）：不再往下找，整张不报
	shapeBudget   = 300 * time.Millisecond // 一张最多找这么久：只防卡死（平时 4K 也就十几 ms），超了整张不报
)

type shapeOut struct {
	K  string `json:"k"`
	B  [4]int `json:"b"`
	On *bool  `json:"on"`
}

// 认成勾选框、单选的轮廓的字（识字把控件读成了字），单独出现时不算字。
const shapeLookalike = "口□☐☑☒■◻◼▢○◯〇●◉⊙◎OoQ0DdCcVvYyXx×√✓✔回日目田"

// shapeScale：每点几个像素。给了 pt 用 pt；不给按读出的字估（1 或 2，同找图标）。
func shapeScale(pt float64, lines []outLine) float64 {
	if pt >= 1 {
		return pt
	}
	return float64(iconScale(0, lines))
}

// 大缓冲留着下次用（每次新开 4K 的块号要缺页、清零，光这就要五六毫秒）。不放 sync.Pool：每次垃圾回收都会清掉它，
// 等于每次新开。1 倍屏直接读截图，只留块号（每点 4 字节，4K 约 33 MB）；要缩的另有缩过的图（每点 3 字节，按缩过的算）。
// 同时有两张在找（少见）时，后来的那张自己新开。
type shapeBufs struct {
	pix   []byte
	label []int32
	stack []int32
	blobs []shapeBlob
	todo  []int32
	f     shapeFinder    // 每块用的小缓冲也留着
	fs    []*shapeFinder // 别的核用的（第 0 个不用，是 f）
}

type shapeBlob struct{ x0, y0, x1, y1, n int }

var (
	shapeMu   sync.Mutex
	shapeKept = &shapeBufs{}
)

// shapeWorkers：几个核一起找（最多 4 个：再多分活的开销比省的多）。
func shapeWorkers() int { return max(1, min(4, runtime.GOMAXPROCS(0))) }

func takeShapeBufs() (*shapeBufs, func()) {
	if !shapeMu.TryLock() {
		return &shapeBufs{}, func() {}
	}
	return shapeKept, shapeMu.Unlock
}

type shapeFinder struct {
	w, h int
	pix  []byte  // 1 点 1 像素的图，RGB
	s    float64 // 缩完以后每点还剩几像素（整数倍缩时 pt 不是正好的整数，差一点）
	hist [4096]int32
	used []int
	// 反复用的缓冲（一张图里几千块，每块都新开会把时间花在分配上）
	bOut, bIn, bInk []bool
	iProf           []int
	stack, stack2   []int
	reg             []int32
	// 读到的字，按 32 点的格子分好（每块只看附近的字）
	chars     []shapeChar
	cgrid     [][]int32
	cgw       int
	seen      []uint32
	stamp     uint32
	charsHere []shapeChar
}

const shapeGridCell = 32

// charsNear：框（缩过的图上的像素）附近的字。回的切片下次调用会被覆盖。
func (f *shapeFinder) charsNear(x0, y0, w, h int) []shapeChar {
	f.charsHere = f.charsHere[:0]
	if len(f.chars) == 0 {
		return f.charsHere
	}
	f.stamp++
	gx0, gy0 := max(0, x0/shapeGridCell), max(0, y0/shapeGridCell)
	gx1, gy1 := min(f.cgw-1, (x0+w)/shapeGridCell), min(len(f.cgrid)/f.cgw-1, (y0+h)/shapeGridCell)
	for gy := gy0; gy <= gy1; gy++ {
		for gx := gx0; gx <= gx1; gx++ {
			for _, i := range f.cgrid[gy*f.cgw+gx] {
				if f.seen[i] != f.stamp {
					f.seen[i] = f.stamp
					f.charsHere = append(f.charsHere, f.chars[i])
				}
			}
		}
	}
	return f.charsHere
}

// pct：一组 0～255 的差（直方图）里第 q 分位的值。
func pct(hist *[256]int32, n int, q float64) int {
	need := int32(float64(n) * q)
	var acc int32
	for v := 0; v < 256; v++ {
		acc += hist[v]
		if acc > need {
			return v
		}
	}
	return 255
}

// bools、ints：取一段清零的缓冲。
func bools(buf *[]bool, n int) []bool {
	if cap(*buf) < n {
		*buf = make([]bool, n)
	}
	b := (*buf)[:n]
	clear(b)
	return b
}

func ints(buf *[]int, n int) []int {
	if cap(*buf) < n {
		*buf = make([]int, n)
	}
	return (*buf)[:n]
}

func cdiff(a, b [3]int) int {
	return max(abs(a[0]-b[0]), abs(a[1]-b[1]), abs(a[2]-b[2]))
}

func chroma(c [3]int) int { return max(c[0], c[1], c[2]) - min(c[0], c[1], c[2]) }

func lumOf(c [3]int) int { return (299*c[0] + 587*c[1] + 114*c[2]) / 1000 }

func (f *shapeFinder) px(x, y int) [3]int {
	i := (y*f.w + x) * 3
	return [3]int{int(f.pix[i]), int(f.pix[i+1]), int(f.pix[i+2])}
}

// mode：一组点的主色（每通道取高 4 位分格，最多的那格里的平均色）和它占几成。
func (f *shapeFinder) mode(pts func(yield func(x, y int))) ([3]int, float64) {
	f.used = f.used[:0]
	var n int
	pts(func(x, y int) {
		c := f.px(x, y)
		key := (c[0]>>4)<<8 | (c[1]>>4)<<4 | c[2]>>4
		if f.hist[key] == 0 {
			f.used = append(f.used, key)
		}
		f.hist[key]++
		n++
	})
	best, bn := -1, int32(0)
	for _, k := range f.used {
		if f.hist[k] > bn {
			best, bn = k, f.hist[k]
		}
	}
	for _, k := range f.used {
		f.hist[k] = 0
	}
	if n == 0 || best < 0 {
		return [3]int{}, 0
	}
	var sum [3]int
	var m int
	pts(func(x, y int) {
		c := f.px(x, y)
		if (c[0]>>4)<<8|(c[1]>>4)<<4|c[2]>>4 == best {
			sum[0], sum[1], sum[2] = sum[0]+c[0], sum[1]+c[1], sum[2]+c[2]
			m++
		}
	})
	return [3]int{sum[0] / m, sum[1] / m, sum[2] / m}, float64(bn) / float64(n)
}

type shapeChar struct {
	x0, y0, x1, y1 float64 // 缩过的图上的像素
	look           bool    // 认成控件的字（单独一个的「口」「○」）
	lum            bool    // 字母、数字、汉字
	mark           bool    // 字母、数字、汉字，和句号这类圆圆的标点（大字的「。」也是个空心圆）
	digit          bool
}

// findShapes：找控件形状，回整张图的像素框。
func findShapes(img *rgb, lines []outLine, pt float64) []shapeOut {
	return findShapesBudget(img, lines, pt, shapeBudget)
}

// findShapesBudget：budget 是这一张最多花多久（极端的版面：卡片套卡片、上万个小方框），超了就停，回已经找到的。
func findShapesBudget(img *rgb, lines []outLine, pt float64, budget time.Duration) []shapeOut {
	start := time.Now()
	// 按整数倍 k 缩（k×k 平均）；1.25、1.5 倍屏不缩，尺寸门槛按剩下的倍数 s 放大。
	// 试过按面积重采样到 1 点 1 像素：4K 上重采样本身就要 20 ms，比不缩直接看还慢。
	sc := shapeScale(pt, lines)
	k := max(1, int(math.Floor(sc+0.25)))
	w, h := img.w/k, img.h/k
	if w < 20 || h < 20 {
		return []shapeOut{}
	}
	bufs, done := takeShapeBufs()
	defer done()
	n := w * h
	if cap(bufs.label) < n {
		bufs.label = make([]int32, n)
	}
	label := bufs.label[:n]
	f := &bufs.f
	f.w, f.h, f.s = w, h, sc/float64(k)
	f.chars, f.charsHere = f.chars[:0], f.charsHere[:0]
	if k == 1 {
		f.pix = img.pix[:3*n] // 1 倍屏直接读截图
	} else {
		if cap(bufs.pix) < 3*n {
			bufs.pix = make([]byte, 3*n)
		}
		f.pix = bufs.pix[:3*n]
		shrinkInt(img, f.pix, w, h, k)
	}
	pix := f.pix
	// 边：和右边、下边挨着的点比；边记在块号里（-1 是边、还没编块）。按行分给几个核一起做
	const T = shapeEdge
	workers := shapeWorkers()
	var wg sync.WaitGroup
	for t := 0; t < workers; t++ {
		ya, yb := h*t/workers, h*(t+1)/workers
		wg.Add(1)
		go func() {
			defer wg.Done()
			for y := ya; y < yb; y++ {
				r := pix[y*w*3 : (y+1)*w*3]
				var d []byte
				if y+1 < h {
					d = pix[(y+1)*w*3 : (y+2)*w*3]
				}
				l := label[y*w : (y+1)*w]
				for x := 0; x < w; x++ {
					p := 3 * x
					// 快路：连着 8 点和右边一点、下面一行一样（成片的底色），这 8 点都不是边
					if x&7 == 0 && d != nil && p+27 <= len(r) {
						r0, r1, r2 := le64(r[p:]), le64(r[p+8:]), le64(r[p+16:])
						if r0 == le64(r[p+3:]) && r1 == le64(r[p+11:]) && r2 == le64(r[p+19:]) &&
							r0 == le64(d[p:]) && r1 == le64(d[p+8:]) && r2 == le64(d[p+16:]) {
							clear(l[x : x+8])
							x += 7
							continue
						}
					}
					e := false
					if x+1 < w {
						e = absb(r[p], r[p+3]) > T || absb(r[p+1], r[p+4]) > T || absb(r[p+2], r[p+5]) > T
					}
					if !e && d != nil {
						e = absb(r[p], d[p]) > T || absb(r[p+1], d[p+1]) > T || absb(r[p+2], d[p+2]) > T
					}
					if e {
						l[x] = -1
					} else {
						l[x] = 0
					}
				}
			}
		}()
	}
	wg.Wait()
	// 读到的字（缩过的图上的像素），按格子分好
	f.cgw = w/shapeGridCell + 1
	if nc := f.cgw * (h/shapeGridCell + 1); cap(f.cgrid) < nc {
		f.cgrid = make([][]int32, nc)
	} else {
		f.cgrid = f.cgrid[:nc]
		for i := range f.cgrid {
			f.cgrid[i] = f.cgrid[i][:0]
		}
	}
	for _, l := range lines {
		rs := []rune(l.T)
		if len(l.Ch) != len(rs) {
			continue
		}
		for i, c := range l.Ch {
			if len(c) != 4 || c[2] <= 0 || c[3] <= 0 {
				continue
			}
			r := rs[i]
			kf := float64(k)
			ch := shapeChar{x0: c[0] / kf, y0: c[1] / kf, x1: (c[0] + c[2]) / kf, y1: (c[1] + c[3]) / kf,
				lum: unicode.IsLetter(r) || unicode.IsDigit(r), digit: unicode.IsDigit(r)}
			ch.mark = ch.lum || containsRune("。．.，,、°º", r)
			if containsRune(shapeLookalike, r) {
				// 单独一个：一行只有它，或者前后的字（不是空格）都隔得开（字高的四分之一以上）
				iso := true
				for _, j := range []int{i - 1, i + 1} {
					if j < 0 || j >= len(rs) || len(l.Ch[j]) != 4 || unicode.IsSpace(rs[j]) {
						continue
					}
					o := l.Ch[j]
					gap := o[0] - (c[0] + c[2])
					if j < i {
						gap = c[0] - (o[0] + o[2])
					}
					if gap < 0.25*c[3] {
						iso = false
					}
				}
				ch.look = iso
			}
			idx := int32(len(f.chars))
			f.chars = append(f.chars, ch)
			for gy := max(0, int(ch.y0)/shapeGridCell); gy <= min(h-1, int(ch.y1))/shapeGridCell; gy++ {
				for gx := max(0, int(ch.x0)/shapeGridCell); gx <= min(w-1, int(ch.x1))/shapeGridCell; gx++ {
					f.cgrid[gy*f.cgw+gx] = append(f.cgrid[gy*f.cgw+gx], idx)
				}
			}
		}
	}
	if cap(f.seen) < len(f.chars) {
		f.seen = make([]uint32, len(f.chars))
	}
	f.seen = f.seen[:len(f.chars)]
	clear(f.seen)
	f.stamp = 0
	s := f.s
	// 边连成块
	type blob = shapeBlob
	blobs := append(bufs.blobs[:0], blob{})
	stack := bufs.stack[:0]
	defer func() { bufs.blobs, bufs.stack = blobs[:0], stack[:0] }()
	maxH := 4 * (int(shapeTallMax*s) + 3) // 挨着的几个框连成一块的，拆开再看
	maxW := int(shapeWideMax*s) + 3
	minS := int(shapeMinSide * s)
	for st := range label {
		if label[st] != -1 {
			continue
		}
		id := int32(len(blobs))
		b := blob{x0: w, y0: h, x1: -1, y1: -1}
		label[st] = id
		stack = append(stack[:0], int32(st))
		for len(stack) > 0 {
			i := int(stack[len(stack)-1])
			stack = stack[:len(stack)-1]
			x, y := i%w, i/w
			b.n++
			b.x0, b.x1, b.y0, b.y1 = min(b.x0, x), max(b.x1, x), min(b.y0, y), max(b.y1, y)
			for dy := -1; dy <= 1; dy++ {
				yy := y + dy
				if yy < 0 || yy >= h {
					continue
				}
				for dx := -1; dx <= 1; dx++ {
					xx := x + dx
					if xx < 0 || xx >= w {
						continue
					}
					j := yy*w + xx
					if label[j] == -1 {
						label[j] = id
						stack = append(stack, int32(j))
					}
				}
			}
		}
		blobs = append(blobs, b)
	}
	todo := bufs.todo[:0]
	for id := 1; id < len(blobs); id++ {
		b := blobs[id]
		bw, bh := b.x1-b.x0+1, b.y1-b.y0+1
		if bw < minS || bh < minS || bh > maxH || bw > maxW || b.x0 == 0 || b.y0 == 0 || b.x1 == w-1 || b.y1 == h-1 {
			continue
		}
		// 小块的中心在读出的字（不是框形的字）里：字的笔画，不看
		if float64(max(bw, bh)) <= shapeSmallMax*s {
			mx, my := float64(b.x0)+float64(bw)/2, float64(b.y0)+float64(bh)/2
			glyph := false
			for _, c := range f.charsNear(b.x0, b.y0, bw, bh) {
				if c.mark && !c.look && mx >= c.x0 && mx <= c.x1 && my >= c.y0 && my <= c.y1 {
					glyph = true
					break
				}
			}
			if glyph {
				continue
			}
		}
		todo = append(todo, int32(id))
	}
	bufs.todo = todo[:0]
	// 一块块看，分给几个核；每块的结果按块号放好，合起来的顺序和一个核做的一样。
	// 超时、候选多得不像界面（盘面、上万个小方框）：停，回已经找到的
	found := make([][]shapeCand, len(todo))
	var next, total atomic.Int64
	var late atomic.Bool
	for len(bufs.fs) < workers {
		bufs.fs = append(bufs.fs, &shapeFinder{})
	}
	for t := 0; t < workers; t++ {
		g := bufs.fs[t]
		if t == 0 {
			g = f
		} else {
			g.w, g.h, g.s, g.pix, g.chars, g.cgrid, g.cgw = f.w, f.h, f.s, f.pix, f.chars, f.cgrid, f.cgw
			if cap(g.seen) < len(f.chars) {
				g.seen = make([]uint32, len(f.chars))
			}
			g.seen = g.seen[:len(f.chars)]
			clear(g.seen)
			g.stamp = 0
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				i := int(next.Add(1) - 1)
				if i >= len(todo) || total.Load() >= shapeMaxCands {
					return
				}
				if i&7 == 0 && time.Since(start) > budget {
					late.Store(true)
					return
				}
				b := blobs[todo[i]]
				found[i] = g.judge(label, todo[i], b.x0, b.y0, b.x1-b.x0+1, b.y1-b.y0+1)
				total.Add(int64(len(found[i])))
			}
		}()
	}
	wg.Wait()
	// 到了候选上限（全看完会不会到上限是确定的，和几个核、谁先谁后无关）或超时：不回半截，整张不报。
	// 回半截的话，忙的时候这次有、下次没有，点 #v 之前重看就对不上（审查 12-21）。
	if total.Load() >= shapeMaxCands || late.Load() {
		return []shapeOut{}
	}
	var out []shapeCand
	for _, c := range found {
		out = append(out, c...)
	}
	out = dropLattice(dropWeak(out))
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		ay, by := 2*a.y+a.h, 2*b.y+b.h
		if abs(ay-by) > min(a.h, b.h) {
			return ay < by
		}
		return a.x < b.x
	})
	if len(out) > shapeCap {
		out = out[:shapeCap]
	}
	res := make([]shapeOut, len(out))
	for i, c := range out {
		// 边记在差得多的两点里左边、上边那个：框的左边、上边多出一点
		x0, y0, x1, y1 := c.x+1, c.y+1, c.x+c.w, c.y+c.h
		res[i] = shapeOut{K: c.k, B: [4]int{x0 * k, y0 * k, (x1 - x0) * k, (y1 - y0) * k}, On: c.on}
	}
	return res
}

type shapeCand struct {
	k          string
	x, y, w, h int // 缩过的图上的像素
	on         *bool
	weak       bool // 只看见钮、猜出来的开关：和别的形状叠着就不要
}

func absb(a, b byte) int {
	if a > b {
		return int(a - b)
	}
	return int(b - a)
}

func containsRune(s string, r rune) bool {
	for _, c := range s {
		if c == r {
			return true
		}
	}
	return false
}

func boolp(v bool) *bool { return &v }

// judge：一块边围起来的轮廓是什么控件；不是回 nil。两个按钮挨着的拆开各回一个。
func (f *shapeFinder) judge(label []int32, id int32, x0, y0, bw, bh int) []shapeCand {
	// 轮廓：从框外一圈往里灌，碰到这块的边停；灌不到的是轮廓里面。
	gw, gh := bw+2, bh+2
	outside := bools(&f.bOut, gw*gh)
	stack := f.stack[:0]
	defer func() { f.stack = stack[:0] }()
	wall := func(gx, gy int) bool {
		x, y := x0+gx-1, y0+gy-1
		return x >= 0 && y >= 0 && x < f.w && y < f.h && label[y*f.w+x] == id
	}
	for gx := 0; gx < gw; gx++ {
		stack = append(stack, gx, (gh-1)*gw+gx)
	}
	for gy := 1; gy < gh-1; gy++ {
		stack = append(stack, gy*gw, gy*gw+gw-1)
	}
	for _, i := range stack {
		outside[i] = true
	}
	for len(stack) > 0 {
		i := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		gx, gy := i%gw, i/gw
		for _, d := range [4][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}} {
			nx, ny := gx+d[0], gy+d[1]
			if nx < 0 || ny < 0 || nx >= gw || ny >= gh {
				continue
			}
			j := ny*gw + nx
			if !outside[j] && !wall(nx, ny) {
				outside[j] = true
				stack = append(stack, j)
			}
		}
	}
	inAll := func(x, y int) bool { return !outside[(y+1)*gw+x+1] }
	isWall := func(x, y int) bool { return label[(y0+y)*f.w+x0+x] == id }
	// 挨着的几个框（上下叠着的输入框、左右挨着的按钮、一排排挨着的输入框和按钮）边连成了一块：按里面（轮廓里不是边的点）
	// 连成的一片片拆开，每片带上四周的边各成一个框。套在别的片里的（开关的钮、对勾、字里的空）是框里的东西，不单算。
	// 开关、单选不够长、不够高，不拆（钮挨着外圈时里面也会断成两片）。
	if !(bw > 3*bh || float64(bh) > shapeTallMax*f.s) {
		return f.classify(func(x, y int) bool { return inAll(x, y) }, x0, y0, bw, bh)
	}
	inner := func(x, y int) bool { return inAll(x, y) && !isWall(x, y) }
	if cap(f.reg) < bw*bh {
		f.reg = make([]int32, bw*bh)
	}
	reg := f.reg[:bw*bh]
	clear(reg)
	type region struct{ x0, y0, x1, y1, n int }
	regs := []region{{}}
	st := f.stack2[:0]
	defer func() { f.stack2 = st[:0] }()
	for i := range reg {
		x, y := i%bw, i/bw
		if reg[i] != 0 || !inner(x, y) {
			continue
		}
		id := int32(len(regs))
		r := region{x, y, x, y, 0}
		reg[i] = id
		st = append(st[:0], i)
		for len(st) > 0 {
			j := st[len(st)-1]
			st = st[:len(st)-1]
			jx, jy := j%bw, j/bw
			r.n++
			r.x0, r.y0, r.x1, r.y1 = min(r.x0, jx), min(r.y0, jy), max(r.x1, jx), max(r.y1, jy)
			for _, d := range [4][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}} {
				nx, ny := jx+d[0], jy+d[1]
				if nx < 0 || ny < 0 || nx >= bw || ny >= bh {
					continue
				}
				k := ny*bw + nx
				if reg[k] == 0 && inner(nx, ny) {
					reg[k] = id
					st = append(st, k)
				}
			}
		}
		regs = append(regs, r)
	}
	minS := int(shapeMinSide*f.s) - 2
	var major []int
	for i := 1; i < len(regs); i++ {
		r := regs[i]
		if r.x1-r.x0+1 < minS || r.y1-r.y0+1 < minS {
			continue
		}
		major = append(major, i)
	}
	nested := func(a, b region) bool { return a.x0 >= b.x0 && a.y0 >= b.y0 && a.x1 <= b.x1 && a.y1 <= b.y1 }
	var tops []int
	for _, i := range major {
		in := false
		for _, j := range major {
			if i != j && nested(regs[i], regs[j]) {
				in = true
				break
			}
		}
		if !in {
			tops = append(tops, i)
		}
	}
	if len(tops) <= 1 {
		return f.classify(func(x, y int) bool { return inAll(x, y) }, x0, y0, bw, bh)
	}
	// 表格：三排以上、每排两格以上，格子的左边对齐成一样的几列——整块不要（表格的格子不是按钮、输入框）
	{
		type rowT struct {
			y  int
			xs []int
		}
		var rows []rowT
		for _, i := range tops {
			r := regs[i]
			k := -1
			for j := range rows {
				if abs(rows[j].y-r.y0) <= 2 {
					k = j
				}
			}
			if k < 0 {
				rows = append(rows, rowT{y: r.y0})
				k = len(rows) - 1
			}
			rows[k].xs = append(rows[k].xs, r.x0)
		}
		for a := range rows {
			if len(rows[a].xs) < 2 {
				continue
			}
			sort.Ints(rows[a].xs)
			same := 1
			for b := range rows {
				if b == a || len(rows[b].xs) != len(rows[a].xs) {
					continue
				}
				sort.Ints(rows[b].xs)
				ok := true
				for t := range rows[a].xs {
					if abs(rows[a].xs[t]-rows[b].xs[t]) > 2 {
						ok = false
					}
				}
				if ok {
					same++
				}
			}
			if same >= 3 {
				return nil
			}
		}
	}
	isTop := make([]bool, len(regs))
	for _, i := range tops {
		isTop[i] = true
	}
	var res []shapeCand
	pad := int(math.Ceil(3 * f.s))
	for _, i := range tops {
		r := regs[i]
		id := int32(i)
		// 往外带上边：一行（列）里碰到别的框的里面就停（两层边中间夹着的细条不算）
		other := func(x, y int) bool { r := reg[y*bw+x]; return r != 0 && r != id && isTop[r] }
		px0, py0, px1, py1 := r.x0, r.y0, r.x1, r.y1
		// 这一行（列）在这片两头再往外 pad 点还都在轮廓里：是旁边更宽的框的边，不带
		wider := func(ax, ay, bx, by int) bool {
			return ax >= 0 && ay >= 0 && bx < bw && by < bh && inAll(ax, ay) && inAll(bx, by)
		}
		for d := 0; d < pad && py0 > 0; d++ {
			hit := wider(px0-pad-1, py0-1, px1+pad+1, py0-1)
			for x := px0; x <= px1 && !hit; x++ {
				hit = other(x, py0-1)
			}
			if hit {
				break
			}
			py0--
		}
		for d := 0; d < pad && py1 < bh-1; d++ {
			hit := wider(px0-pad-1, py1+1, px1+pad+1, py1+1)
			for x := px0; x <= px1 && !hit; x++ {
				hit = other(x, py1+1)
			}
			if hit {
				break
			}
			py1++
		}
		for d := 0; d < pad && px0 > 0; d++ {
			hit := wider(px0-1, py0-pad-1, px0-1, py1+pad+1)
			for y := py0; y <= py1 && !hit; y++ {
				hit = other(px0-1, y)
			}
			if hit {
				break
			}
			px0--
		}
		for d := 0; d < pad && px1 < bw-1; d++ {
			hit := wider(px1+1, py0-pad-1, px1+1, py1+pad+1)
			for y := py0; y <= py1 && !hit; y++ {
				hit = other(px1+1, y)
			}
			if hit {
				break
			}
			px1++
		}
		// 收紧到轮廓里的点
		tx0, ty0, tx1, ty1 := px1, py1, px0, py0
		for y := py0; y <= py1; y++ {
			for x := px0; x <= px1; x++ {
				if inAll(x, y) {
					tx0, ty0, tx1, ty1 = min(tx0, x), min(ty0, y), max(tx1, x), max(ty1, y)
				}
			}
		}
		qx0, qy0, qx1, qy1 := tx0, ty0, tx1, ty1
		in := func(x, y int) bool {
			x, y = qx0+x, qy0+y
			return x <= qx1 && y <= qy1 && inAll(x, y)
		}
		res = append(res, f.classify(in, x0+qx0, y0+qy0, qx1-qx0+1, qy1-qy0+1)...)
	}
	return res
}

// classify：一个轮廓（in 是框里的坐标）是什么控件；不是回 nil。
func (f *shapeFinder) classify(in func(x, y int) bool, x0, y0, bw, bh int) []shapeCand {
	s := f.s
	// 先做便宜的：太高、太宽的不会是哪种控件
	if float64(bh)/s > 56.5 || float64(bw)/s > shapeWideMax {
		return nil
	}
	// 逐行、逐列：左右、上下缺多少；一行里中间有空的（凹进去的形状）不要
	prof := ints(&f.iProf, 2*(bw+bh))
	L, R, T, B := prof[:bh], prof[bh:2*bh], prof[2*bh:2*bh+bw], prof[2*bh+bw:]
	var area, span int
	for y := 0; y < bh; y++ {
		L[y], R[y] = -1, -1
		for x := 0; x < bw; x++ {
			if in(x, y) {
				if L[y] < 0 {
					L[y] = x
				}
				R[y] = x
				area++
			}
		}
		if L[y] < 0 {
			return nil
		}
		span += R[y] - L[y] + 1
	}
	for x := 0; x < bw; x++ {
		T[x], B[x] = -1, -1
		for y := 0; y < bh; y++ {
			if in(x, y) {
				if T[x] < 0 {
					T[x] = y
				}
				B[x] = y
			}
		}
		if T[x] < 0 {
			return nil
		}
	}
	if float64(area) < 0.97*float64(span) {
		return nil
	}
	// 和圆角矩形比：每个 r 算四边平均差多少，挑最小的
	m := min(bw, bh)
	bestR, bestE := 0.0, math.Inf(1)
	for r := 0.0; r <= float64(m)/2+0.01; r += 0.5 {
		var e float64
		for y := 0; y < bh; y++ {
			d := cornerDef(r, y, bh)
			e += math.Abs(float64(L[y])-d) + math.Abs(float64(bw-1-R[y])-d)
		}
		for x := 0; x < bw; x++ {
			d := cornerDef(r, x, bw)
			e += math.Abs(float64(T[x])-d) + math.Abs(float64(bh-1-B[x])-d)
		}
		e /= float64(2 * (bw + bh))
		if e < bestE {
			bestE, bestR = e, r
		}
	}
	if bestE > shapeFitErr*max(1, s)*(1+float64(m)/60) {
		return nil
	}
	round := bestR / (float64(m) / 2) // 1 是圆、胶囊
	hp := float64(bh) / s
	aspect := float64(max(bw, bh)) / float64(m)
	// 外面一圈（框外 2～3 点）的主色是底色
	bgc, bgShare := f.mode(func(yield func(x, y int)) {
		for d := 2; d <= 3; d++ {
			for x := x0 - d; x <= x0+bw-1+d; x++ {
				for _, y := range []int{y0 - d, y0 + bh - 1 + d} {
					if x >= 0 && y >= 0 && x < f.w && y < f.h {
						yield(x, y)
					}
				}
			}
			for y := y0 - d + 1; y < y0+bh-1+d; y++ {
				for _, x := range []int{x0 - d, x0 + bw - 1 + d} {
					if x >= 0 && y >= 0 && x < f.w && y < f.h {
						yield(x, y)
					}
				}
			}
		}
	})
	if bgShare < 0.4 {
		return nil // 外面乱：照片里、成片的内容里
	}
	// 里面：轮廓往里收 e 点
	// 边框一两点，加上抗锯齿和边记在外面的那一点：收两点；大一点的（边框常是两点）收三点。1.25、1.5 倍屏按倍数放大
	e := int(math.Round(2 * s))
	if m >= int(16*s) {
		e = int(math.Round(3 * s))
	}
	// 按量出的圆角收：圆的四周一样收 e 点（只按行列收，圆的斜边上会剩下边框的抗锯齿）
	re := math.Max(0, bestR-float64(e))
	// 边记在左边、上边那一点上：轮廓的左边、上边多出一点，那两边多收一点
	inner := func(yield func(x, y int)) {
		lx, hx := float64(e+1)+re, float64(bw-1-e)-re
		ly, hy := float64(e+1)+re, float64(bh-1-e)-re
		for y := e + 1; y < bh-e; y++ {
			cy := math.Min(math.Max(float64(y), ly), hy)
			for x := L[y] + e + 1; x <= R[y]-e; x++ {
				if y < T[x]+e+1 || y > B[x]-e {
					continue
				}
				cx := math.Min(math.Max(float64(x), lx), hx)
				if dx, dy := float64(x)-cx, float64(y)-cy; dx*dx+dy*dy > re*re+0.25 {
					continue
				}
				yield(x0+x, y0+y)
			}
		}
	}
	fill, fillShare := f.mode(inner)
	// 墨：和主色差得多的点（差多少算多按里面最远的那些点定：浅灰轨道上的白钮也要分得出来）
	var hist [256]int32
	nFar := 0
	inner(func(x, y int) { hist[cdiff(f.px(x, y), fill)]++; nFar++ })
	if nFar == 0 {
		return nil
	}
	top := pct(&hist, nFar, 0.95)
	thr := max(16, top/2)
	var ink, n int
	var inkSum [3]int
	var cx, cy float64
	ix0, iy0, ix1, iy1 := bw, bh, -1, -1
	inner(func(x, y int) {
		n++
		if c := f.px(x, y); cdiff(c, fill) > thr {
			inkSum[0], inkSum[1], inkSum[2] = inkSum[0]+c[0], inkSum[1]+c[1], inkSum[2]+c[2]
			ink++
			lx, ly := x-x0, y-y0
			cx += float64(lx)
			cy += float64(ly)
			ix0, iy0, ix1, iy1 = min(ix0, lx), min(iy0, ly), max(ix1, lx), max(iy1, ly)
		}
	})
	inkF := float64(ink) / float64(n)
	if ink > 0 {
		cx, cy = cx/float64(ink), cy/float64(ink)
	}
	hollow := cdiff(fill, bgc) < 24 // 里面和底色一样（只有边框）
	// 边框够不够显眼：轮廓里、收进去的里面以外那一圈，和里面主色差得最多的那些点（没边框的浅色块不是勾选框）
	hist = [256]int32{}
	nBand := 0
	inIn := bools(&f.bIn, bw*bh)
	inner(func(x, y int) { inIn[(y-y0)*bw+x-x0] = true })
	for y := 0; y < bh; y++ {
		for x := L[y]; x <= R[y]; x++ {
			if !inIn[y*bw+x] {
				hist[cdiff(f.px(x0+x, y0+y), fill)]++
				nBand++
			}
		}
	}
	edgeC := 0
	if nBand > 0 {
		edgeC = pct(&hist, nBand, 0.8)
	}
	// 盖在上面的字
	var inside []shapeChar
	blocked := false
	for _, c := range f.charsNear(x0, y0, bw, bh) {
		ox := math.Min(c.x1, float64(x0+bw)) - math.Max(c.x0, float64(x0))
		oy := math.Min(c.y1, float64(y0+bh)) - math.Max(c.y0, float64(y0))
		if ox <= 0 || oy <= 0 {
			continue
		}
		mx, my := (c.x0+c.x1)/2, (c.y0+c.y1)/2
		if mx > float64(x0)+1 && mx < float64(x0+bw)-1 && my > float64(y0)+1 && my < float64(y0+bh)-1 {
			inside = append(inside, c)
		}
		// 字盖住这块一半以上（这块是字的轮廓）
		if c.mark && !c.look && ox*oy >= 0.25*float64(bw*bh) {
			blocked = true
		}
	}
	realText := false // 框里有真的字（不是把控件读成的「口」「O」「D」）
	for _, c := range inside {
		if c.lum && !c.look {
			realText = true
		}
	}
	cand := func(kind string, on *bool) []shapeCand {
		return []shapeCand{{k: kind, x: x0, y: y0, w: bw, h: bh, on: on}}
	}
	// 小方块、小圆
	if m >= int(shapeMinSide*s) && float64(max(bw, bh)) <= shapeSmallMax*s && aspect <= 1.2 {
		if blocked {
			return nil
		}
		if realText {
			return nil
		}
		// 重心在正中（轮廓左上多一点，小的差一两点也算）
		center := math.Abs(cx-float64(bw)/2) <= 0.15*float64(bw)+0.5 && math.Abs(cy-float64(bh)/2) <= 0.15*float64(bh)+0.5
		if round >= 0.7 && aspect <= 1.15 {
			// 浅灰轨道上的白色圆钮（轨道和底色差得太少，轨道的边没连起来）：是开关
			if sw, ok := f.knobSwitch(x0, y0, bw, bh, bgc); ok {
				return []shapeCand{sw}
			}
			switch {
			case inkF < shapeBlank && hollow && edgeC >= 20:
				return cand("radio", boolp(false))
			// 选了：空心圆里正中一个圆点；填了色的圆正中留一点、一圈别的颜色；粗圈里一个白心（墨是一圈，重心也在正中）
			// 很小的填色圆（1 倍屏 13 点）：镜像差半点就对不上，不看对称（角标里的数字识字读得出，上面已经不要了）
			case inkF >= shapeInk && center && (f.symmetric(inner, fill, thr, x0, y0, bw, bh) || (float64(bw) < 16*s && !hollow && chroma(fill) > 40)) &&
				(f.disc(ix0, iy0, ix1, iy1, ink, bw) || (!hollow && chroma(fill) > 40) || (ink > 0 && chroma([3]int{inkSum[0] / ink, inkSum[1] / ink, inkSum[2] / ink}) > 60)):
				return cand("radio", boolp(true))
			}
			return nil
		}
		if round <= 0.55 {
			switch {
			case inkF < shapeBlank && hollow && edgeC >= 20:
				return cand("checkbox", boolp(false))
			// 勾了：里面是一个对勾（左上角几乎空着、占满大半个里面）；框里画着字、横线的图标按钮不算
			case inkF >= shapeInk && inkF <= 0.6 && fillShare+inkF >= 0.75 && f.tick(inner, fill, thr, x0, y0, bw, bh):
				return cand("checkbox", boolp(true))
			}
		}
		return nil
	}
	// 胶囊：开关（里面没有字）
	if round >= 0.75 && bw > bh && aspect >= 1.45 && aspect <= 2.9 && hp >= 12 && hp <= 40 && !realText && !blocked {
		// 轨道色：中间上沿、下沿；两头的中心各取一小块
		mid := x0 + bw/2
		track := avg3(f.px(mid, y0+e), f.px(mid, y0+bh-1-e))
		r := bh / 2
		lc := f.avgAt(x0+r, y0+bh/2)
		rc := f.avgAt(x0+bw-1-r, y0+bh/2)
		dl, dr := cdiff(lc, track), cdiff(rc, track)
		// 里面只有轨道和钮两种颜色（叠着的两个头像、照片不是）
		var two, all int
		inner(func(x, y int) {
			c := f.px(x, y)
			all++
			if cdiff(c, track) <= 24 || cdiff(c, lc) <= 24 || cdiff(c, rc) <= 24 {
				two++
			}
		})
		if all == 0 || float64(two) < 0.85*float64(all) {
			return nil
		}
		switch {
		case dr >= 14 && dl*2 < dr:
			return cand("switch", boolp(true))
		case dl >= 14 && dr*2 < dl:
			return cand("switch", boolp(false))
		}
		return nil
	}
	if hp < 13 || hp > 56 || blocked {
		return nil
	}
	if kind, ok := f.boxKind(x0, y0, bw, bh, inside, fill, bgc, hollow, inkF); ok {
		return cand(kind, nil)
	}
	return nil
}

// disc：墨是正中一个实心圆点（空心圆里的圆点）：方方的、占满自己的框六成以上、不超过里面的三分之二。
func (f *shapeFinder) disc(ix0, iy0, ix1, iy1, ink, bw int) bool {
	w, h := ix1-ix0+1, iy1-iy0+1
	return w > 0 && h > 0 && abs(w-h) <= max(2, max(w, h)/4) && float64(ink) >= 0.6*float64(w*h) && float64(w) <= 0.65*float64(bw)
}

// tick：墨像一个对勾：横竖都占里面一半上下，左上那四分之一几乎没有墨。
func (f *shapeFinder) tick(inner func(yield func(x, y int)), fill [3]int, thr, x0, y0, bw, bh int) bool {
	var n, tl int
	ix0, iy0, ix1, iy1 := bw, bh, -1, -1
	inner(func(x, y int) {
		if cdiff(f.px(x, y), fill) <= thr {
			return
		}
		lx, ly := x-x0, y-y0
		n++
		ix0, iy0, ix1, iy1 = min(ix0, lx), min(iy0, ly), max(ix1, lx), max(iy1, ly)
	})
	if n == 0 || float64(ix1-ix0+1) < 0.45*float64(bw) || float64(iy1-iy0+1) < 0.4*float64(bh) {
		return false
	}
	mx, my := float64(ix0+ix1)/2, float64(iy0+iy1)/2
	inner(func(x, y int) {
		if cdiff(f.px(x, y), fill) > thr && float64(x-x0) < mx-0.5 && float64(y-y0) < my-0.5 {
			tl++
		}
	})
	return float64(tl) <= 0.12*float64(n)
}

// symmetric：里面的墨左右、上下都对称（圆点、圆圈；角标里的数字、头像不对称）。
func (f *shapeFinder) symmetric(inner func(yield func(x, y int)), fill [3]int, thr, x0, y0, bw, bh int) bool {
	ink := bools(&f.bInk, bw*bh)
	var n int
	inner(func(x, y int) {
		if cdiff(f.px(x, y), fill) > thr {
			ink[(y-y0)*bw+x-x0] = true
			n++
		}
	})
	if n == 0 {
		return false
	}
	// 轮廓左边、上边多一点：镜像按 bw、bh 来，差一点也算
	has := func(x, y int) bool {
		for d := -1; d <= 1; d++ {
			if xx := x + d; xx >= 0 && xx < bw && y >= 0 && y < bh && ink[y*bw+xx] {
				return true
			}
		}
		return false
	}
	hasV := func(x, y int) bool {
		for d := -1; d <= 1; d++ {
			if yy := y + d; yy >= 0 && yy < bh && x >= 0 && x < bw && ink[yy*bw+x] {
				return true
			}
		}
		return false
	}
	var h, v int
	for y := 0; y < bh; y++ {
		for x := 0; x < bw; x++ {
			if !ink[y*bw+x] {
				continue
			}
			if has(bw-x, y) {
				h++
			}
			if hasV(x, bh-y) {
				v++
			}
		}
	}
	return float64(h) >= 0.8*float64(n) && float64(v) >= 0.8*float64(n)
}

// knobSwitch：一个大圆（钮）一边紧挨着一条颜色均匀、和底色不同的轨道、另一边是底色：开关，钮在右是开。
func (f *shapeFinder) knobSwitch(x0, y0, bw, bh int, bgc [3]int) (shapeCand, bool) {
	d := float64(bw)
	if d < 15*f.s {
		return shapeCand{}, false
	}
	cx, cy := float64(x0)+d/2, float64(y0)+float64(bh)/2
	// 某一边离中心 0.7、0.85 个钮的两列，各从上到下取几点：颜色一样、和底色不同
	strip := func(dir float64) ([3]int, bool) {
		var first [3]int
		for i, k := range []float64{0.7, 0.85} {
			x := int(cx + dir*k*d)
			if x < 0 || x >= f.w {
				return first, false
			}
			for j := -2; j <= 2; j++ {
				y := int(cy + float64(j)*0.12*d)
				if y < 0 || y >= f.h {
					return first, false
				}
				c := f.px(x, y)
				if i == 0 && j == -2 {
					first = c
				} else if cdiff(c, first) > 6 {
					return first, false
				}
			}
		}
		return first, true
	}
	lc, lok := strip(-1)
	rc, rok := strip(1)
	var dir float64
	var track [3]int
	switch {
	case rok && cdiff(rc, bgc) >= 7 && (!lok || cdiff(lc, bgc) < 5):
		dir, track = 1, rc
	case lok && cdiff(lc, bgc) >= 7 && (!rok || cdiff(rc, bgc) < 5):
		dir, track = -1, lc
	default:
		return shapeCand{}, false
	}
	// 顺着轨道走到头：轨道长出钮 0.5～1.6 个钮
	n := 0
	for x := int(cx + dir*0.7*d); x >= 0 && x < f.w; x += int(dir) {
		if cdiff(f.px(x, int(cy)), track) > 6 {
			break
		}
		n++
	}
	ext := float64(n) + 0.7*d - d/2 // 钮边以外的轨道长
	if ext < 0.4*d || ext > 1.6*d {
		return shapeCand{}, false
	}
	m := int(math.Round(2 * f.s)) // 轨道比钮四周宽出的一圈
	c := shapeCand{k: "switch", y: y0 - m, h: bh + 2*m, weak: true}
	if dir > 0 {
		c.x, c.w = x0-m, bw+int(ext)+m
		c.on = boolp(false)
	} else {
		c.x = x0 - int(ext)
		c.w = bw + int(ext) + m
		c.on = boolp(true)
	}
	return c, true
}

// boxKind：长条框是按钮还是输入框。
func (f *shapeFinder) boxKind(x0, y0, bw, bh int, chars []shapeChar, fill, bgc [3]int, hollow bool, inkF float64) (string, bool) {
	short := float64(bh)/f.s < 19 // 小字的输入框可以矮到 13 点；按钮、角标那么矮的不算按钮
	var in []shapeChar
	for _, c := range chars {
		mx := (c.x0 + c.x1) / 2
		if mx > float64(x0) && mx < float64(x0+bw) {
			in = append(in, c)
		}
	}
	wf, hf := float64(bw), float64(bh)
	if len(in) == 0 {
		// 空框：够长、里面几乎空着、颜色不艳
		if bw < 3*bh || chroma(fill) > 40 || inkF > 0.2 {
			return "", false
		}
		if !hollow && cdiff(fill, bgc) > 80 {
			return "", false
		}
		return "input", true
	}
	sort.Slice(in, func(i, j int) bool { return in[i].x0 < in[j].x0 })
	tx0, tx1 := in[0].x0, in[0].x1
	ch := 0.0
	digits := true
	for i, c := range in {
		ch = math.Max(ch, c.y1-c.y0)
		if i > 0 && c.x0-tx1 > 2.5*(c.y1-c.y0) {
			return "", false // 隔得很开的几段字：一排东西的外框，不是一个按钮
		}
		tx1 = math.Max(tx1, c.x1)
		if !c.digit {
			digits = false
		}
	}
	if ch > 0.85*hf {
		return "", false
	}
	cxText := (tx0 + tx1) / 2
	centered := math.Abs(cxText-(float64(x0)+wf/2)) <= 0.12*wf+2
	leftish := tx0-float64(x0) <= math.Max(1.2*hf, 0.2*wf) && tx1-float64(x0) < 0.75*wf
	switch {
	case centered && (!leftish || bw < 3*bh) && !short:
		if digits && len(in) <= 3 {
			return "", false // 角标、日历格、数字方块
		}
		if bw > 12*bh {
			return "", false
		}
		return "button", true
	// 数字输入框短：有边框的放宽到 2.2 倍高
	case leftish && (bw >= 3*bh || (hollow && bw*10 >= 22*bh)):
		if hollow {
			return "input", true
		}
		// 有底色没边框：字是浅色的占位字才算（选中的列表行、标签也是有底色、字靠左）
		if chroma(fill) <= 40 && f.faint(in, fill) {
			return "input", true
		}
	}
	return "", false
}

// faint：框里的字是不是浅色的（占位字）：字里和底色差得最多的点，差不到能差的六成。
func (f *shapeFinder) faint(chars []shapeChar, fill [3]int) bool {
	lf := lumOf(fill)
	most := 0
	for _, c := range chars {
		for y := int(c.y0); y < int(math.Ceil(c.y1)) && y < f.h; y++ {
			for x := int(c.x0); x < int(math.Ceil(c.x1)) && x < f.w; x++ {
				if x >= 0 && y >= 0 {
					most = max(most, abs(lumOf(f.px(x, y))-lf))
				}
			}
		}
	}
	return float64(most) < 0.62*float64(max(lf, 255-lf))
}

// cornerDef：圆角半径 r 的框，从一头数第 i 行（共 n 行）左右各缺多少。
func cornerDef(r float64, i, n int) float64 {
	t := float64(min(i, n-1-i)) + 0.5
	if t >= r {
		return 0
	}
	d := r - t
	return r - math.Sqrt(r*r-d*d)
}

func avg3(a, b [3]int) [3]int {
	return [3]int{(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2}
}

func (f *shapeFinder) avgAt(x, y int) [3]int {
	var s [3]int
	n := 0
	for dy := -1; dy <= 1; dy++ {
		for dx := -1; dx <= 1; dx++ {
			xx, yy := x+dx, y+dy
			if xx >= 0 && yy >= 0 && xx < f.w && yy < f.h {
				c := f.px(xx, yy)
				s[0], s[1], s[2] = s[0]+c[0], s[1]+c[1], s[2]+c[2]
				n++
			}
		}
	}
	return [3]int{s[0] / n, s[1] / n, s[2] / n}
}

// dropWeak：猜出来的开关（knobSwitch）和别的形状叠着的不要（开着的开关里的钮也是个大圆）。
func dropWeak(cs []shapeCand) []shapeCand {
	out := cs[:0:0]
	for _, a := range cs {
		hit := false
		for _, b := range cs {
			if a.weak && !b.weak && a.x < b.x+b.w && b.x < a.x+a.w && a.y < b.y+b.h && b.y < a.y+a.h {
				hit = true
				break
			}
		}
		if !hit {
			out = append(out, a)
		}
	}
	return out
}

// dropLattice：同样大小、横竖都排着另外两个以上的（盘面、日历、调色板）不要；一排紧挨着六个以上一样的小块（色板）也不要。
func dropLattice(cs []shapeCand) []shapeCand {
	same := func(a, b shapeCand) bool {
		return a.k == b.k && abs(a.w-b.w) <= max(2, a.w/7) && abs(a.h-b.h) <= max(2, a.h/7)
	}
	drop := make([]bool, len(cs))
	for i, a := range cs {
		var row, col, near int
		for j, b := range cs {
			if i == j || !same(a, b) {
				continue
			}
			if abs((2*a.y+a.h)-(2*b.y+b.h)) <= a.h/2 && abs(a.x-b.x) <= 4*a.w {
				row++
				if abs(a.x-b.x) <= 2*a.w {
					near++
				}
			}
			if abs((2*a.x+a.w)-(2*b.x+b.w)) <= a.w/2 && abs(a.y-b.y) <= 4*a.h {
				col++
			}
		}
		if (row >= 2 && col >= 2) || (a.w <= 3*a.h && row >= 5 && near >= 2) {
			drop[i] = true
		}
	}
	out := cs[:0]
	for i, c := range cs {
		if !drop[i] {
			out = append(out, c)
		}
	}
	return out
}

// shrinkInt：k×k 平均缩成 1 点 1 像素（2 倍屏走快路）。
func shrinkInt(img *rgb, pix []byte, w, h, k int) {
	if k == 2 {
		for y := 0; y < h; y++ {
			a := img.pix[2*y*img.w*3 : 2*y*img.w*3+2*w*3]
			b := img.pix[(2*y+1)*img.w*3 : (2*y+1)*img.w*3+2*w*3]
			d := pix[y*w*3 : (y+1)*w*3]
			for x := 0; x < w; x++ {
				p := 6 * x
				d[3*x] = byte((uint32(a[p]) + uint32(a[p+3]) + uint32(b[p]) + uint32(b[p+3])) >> 2)
				d[3*x+1] = byte((uint32(a[p+1]) + uint32(a[p+4]) + uint32(b[p+1]) + uint32(b[p+4])) >> 2)
				d[3*x+2] = byte((uint32(a[p+2]) + uint32(a[p+5]) + uint32(b[p+2]) + uint32(b[p+5])) >> 2)
			}
		}
		return
	}
	kk := k * k
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			var r, g, b int
			for dy := 0; dy < k; dy++ {
				p := ((y*k+dy)*img.w + x*k) * 3
				for dx := 0; dx < k; dx++ {
					r, g, b = r+int(img.pix[p]), g+int(img.pix[p+1]), b+int(img.pix[p+2])
					p += 3
				}
			}
			q := (y*w + x) * 3
			pix[q], pix[q+1], pix[q+2] = byte(r/kk), byte(g/kk), byte(b/kk)
		}
	}
}

func le64(b []byte) uint64 { return binary.LittleEndian.Uint64(b) }

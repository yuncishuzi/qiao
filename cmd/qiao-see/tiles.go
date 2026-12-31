package main

import (
	"fmt"
	"math"
	"os"
	"runtime"
	"sort"
	"strconv"
	"sync"
	"time"
)

// 认图块（op "tiles"）：从一张截图里找出一局图块游戏里的块，按图案归类，推出谁压着谁。
// 不认是哪个游戏、块上画的是什么，只认「哪些块一样」「哪块在上面」。尺寸、颜色、阈值都从这一张图里自己定：
//
//  1. 找块：边缘（相邻像素差得多的地方）连成横竖直线段；成对的直线段（一左一右、一上一下、明暗方向相反、
//     另一个方向上起止对得上）投票，票最多的宽高就是这一局的块大小。再按这个大小在每个位置量四个角：
//     角上两条边都在的算看到了这个角，看到角的地方推出整块的框（被压住的块只露一个 L 形也推回整块）。
//  2. 分层：两块重叠时，重叠处谁的边框还在，谁在上面；边框分不出来时看谁被压暗了。连成「谁压谁」推出 z。
//  3. 压暗：每块露出来的块面颜色，按本局所有块分两档（和同一类的块比），差得够开才算有压暗。
//  4. 归类：露得多的块裁中间一块，算缩略颜色（按块面亮度归一，压暗了也一样）+ 图案的形状（和块面不一样的地方），
//     按本图两两距离的分布定分界，聚成几类；露得少的只拿露出来的格子和各类的样板比。

// blkOut：回给宿主的一块。
type blkOut struct {
	ID    int        `json:"id"`
	B     [4]int     `json:"b"`
	Vis   float64    `json:"vis"`
	Type  *string    `json:"type"`
	TC    float64    `json:"tc"`
	Top   bool       `json:"top"`
	Z     int        `json:"z"`
	Under []int      `json:"under"`
	Dim   bool       `json:"dim"`
	box   [4]int     // 缩小后的图上的框
	vis   []bool     // 缩小后框里每个格子露没露（blkGrid × blkGrid）
	face  [3]float64 // 块面颜色
	feat  []float64
	fmask []bool // feat 里哪些格子能用
	score float64
	corn  [4]bool // 看到了哪几个角（左上、右上、左下、右下）
	full  bool    // 四个角、四条边都在：整块露着，谁也没压着它
}

type blkType struct {
	N   int `json:"n"`
	Top int `json:"top"`
}

type blkResult struct {
	Tiles []*blkOut           `json:"tiles"`
	Types map[string]*blkType `json:"types"`
	Unit  [2]int              `json:"unit"` // 这一局的块大小（截图像素）；没找到是 0,0
	Slot  *blkSlot            `json:"slot,omitempty"`
}

// blkSlot：收集槽（底下一排放点过的块的格子）。槽里的块不能点，不进 tiles。
type blkSlot struct {
	B     [4]int    `json:"b"`
	Tiles []*blkOut `json:"tiles"`
	Cap   int       `json:"cap,omitempty"` // 一共几格（capOf，按槽里的块量）；槽是空的、量不准就不给
	box   [4]int
	row   bool   // 没有槽框，按盘外一排块认的（slotRow）
	tall  bool   // 竖着的一列
	frame [4]int // slotRow 认的槽外面套着的底板、框（量格数用）；没有是 0
}

// handleTiles：op "tiles" 的请求。像素跟在请求后面（raw）或按 path 读；给了 region 只认这一片（位置照样按整张图算）。
func handleTiles(req request, raw []byte, readRaw time.Duration) (out map[string]any) {
	id := idOf(req)
	fail := func(msg string) map[string]any { return map[string]any{"id": id, "ok": false, "error": msg} }
	// 认图块是纯计算，哪张图上出了错也只回这一张认不了，进程不退（识字还要接着用）。
	defer func() {
		if r := recover(); r != nil {
			out = fail(fmt.Sprint("认图块出错：", r))
		}
	}()
	var full *rgb
	tDecode := readRaw
	if raw != nil {
		full = &rgb{w: req.W, h: req.H, pix: raw}
	} else {
		t0 := time.Now()
		var err error
		if full, err = loadRGB(req.Path); err != nil {
			return fail("读不了这张图")
		}
		tDecode = time.Since(t0)
	}
	t1 := time.Now()
	img, ox, oy := full, 0, 0
	if len(req.Region) == 4 && req.Region[2] >= 1 && req.Region[3] >= 1 {
		x, y := int(math.Floor(req.Region[0])), int(math.Floor(req.Region[1]))
		var err error
		if img, err = full.crop(x, y, int(math.Ceil(req.Region[2])), int(math.Ceil(req.Region[3]))); err != nil {
			return fail("region 不在图里")
		}
		ox, oy = max(0, x), max(0, y)
	}
	var res blkResult
	if req.Playing && req.PriorUnit[0] > 0 && req.PriorUnit[1] > 0 {
		s := max(1, (max(img.w, img.h)+1999)/2000)
		res = findTilesAt(img, s, int(math.Ceil(req.MinUnit/float64(s))), true, [2]int{req.PriorUnit[0] / s, req.PriorUnit[1] / s})
	} else {
		res = findTilesPlay(img, int(math.Round(req.MinUnit)), req.Playing)
	}
	for _, t := range res.Tiles {
		t.B[0] += ox
		t.B[1] += oy
	}
	if res.Slot != nil {
		res.Slot.B[0] += ox
		res.Slot.B[1] += oy
		for _, t := range res.Slot.Tiles {
			t.B[0] += ox
			t.B[1] += oy
		}
	}
	out = map[string]any{
		"id": id, "ok": true, "ms": ms(time.Since(t1)), "size": [2]int{full.w, full.h},
		"unit": res.Unit, "tiles": res.Tiles, "types": res.Types,
		"parts": map[string]float64{"decode": ms(tDecode)},
	}
	if res.Slot != nil {
		out["slot"] = res.Slot
	}
	return out
}

const blkGrid = 16

// blkMin：块至少多大（缩小后的像素）。截图按长边不超过 2000 缩，这么小的方框多半是字和小图标。
const blkMin = 12

// blkTrace：调试时（测试里）看每一步走到哪、为什么停。平时是 nil。
var blkTrace func(format string, args ...any)

// QIAO_TILES_TRACE=文件：每一步写进这个文件（调试慢图用）。
func init() {
	if p := os.Getenv("QIAO_TILES_TRACE"); p != "" {
		if f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644); err == nil {
			var mu sync.Mutex
			blkTrace = func(format string, args ...any) {
				mu.Lock()
				fmt.Fprintf(f, format+"\n", args...)
				mu.Unlock()
			}
		}
	}
}

func trace(format string, args ...any) {
	if blkTrace != nil {
		blkTrace(format, args...)
	}
}

// blkMax：一盘最多多少块；再多是把字、花纹当成了块（也免得后面两两比的时候慢）。
const blkMax = 600 // 算露出多少时，一块分成 16×16 个格子

// shrinkBy 按 s×s 取平均缩小。
// par：把 [0,n) 切成几段并行跑（整张 2 倍屏要在几十毫秒里过完，一个核不够）。
func par(n int, fn func(a, b int)) { parBy(n, 64, fn) }

// parBy：同 par，每段至少 per 个（一个就要算很久的，per 给小些）。
func parBy(n, per int, fn func(a, b int)) {
	k := min(runtime.NumCPU(), 8, max(1, n/per))
	if k <= 1 {
		fn(0, n)
		return
	}
	var wg sync.WaitGroup
	var bad parPanic
	for i := 0; i < k; i++ {
		a, b := n*i/k, n*(i+1)/k
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer bad.catch()
			fn(a, b)
		}()
	}
	wg.Wait()
	bad.rethrow()
}

// parPanic：并行段里出的错先接住，等各段都停下再在调用的 goroutine 里抛出去——别的 goroutine 里出错没人接，整个进程会退，
// 识字也跟着没了（12-18 复审）；抛回来由 handleTiles 接住，只回这一张认不了。
type parPanic struct {
	mu  sync.Mutex
	val any
}

func (p *parPanic) catch() {
	if r := recover(); r != nil {
		p.mu.Lock()
		if p.val == nil {
			p.val = r
		}
		p.mu.Unlock()
	}
}

func (p *parPanic) rethrow() {
	if p.val != nil {
		panic(p.val)
	}
}

// parCollect：par 一样切段跑，各段收的结果按段的先后接起来（结果和一个核跑的一样）。
func parCollect[T any](n int, fn func(a, b int) []T) []T {
	k := min(runtime.NumCPU(), 8, max(1, n/64))
	parts := make([][]T, k)
	var wg sync.WaitGroup
	var bad parPanic
	for i := 0; i < k; i++ {
		a, b := n*i/k, n*(i+1)/k
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer bad.catch()
			parts[i] = fn(a, b)
		}()
	}
	wg.Wait()
	bad.rethrow()
	var out []T
	for _, p := range parts {
		out = append(out, p...)
	}
	return out
}

func shrinkBy(m *rgb, s int) *rgb {
	if s <= 1 {
		return m
	}
	w, h := m.w/s, m.h/s
	out := &rgb{w: w, h: h, pix: make([]byte, w*h*3)}
	n := s * s
	par(h, func(y0, y1 int) {
		for y := y0; y < y1; y++ {
			shrinkRow(m, out, y, s, n)
		}
	})
	return out
}

func shrinkRow(m, out *rgb, y, s, n int) {
	w := out.w
	{
		for x := 0; x < w; x++ {
			var r, g, b int
			for dy := 0; dy < s; dy++ {
				i := ((y*s+dy)*m.w + x*s) * 3
				for dx := 0; dx < s; dx++ {
					r += int(m.pix[i])
					g += int(m.pix[i+1])
					b += int(m.pix[i+2])
					i += 3
				}
			}
			o := (y*w + x) * 3
			out.pix[o], out.pix[o+1], out.pix[o+2] = byte(r/n), byte(g/n), byte(b/n)
		}
	}
}

// blkEdges：横边（上下两个像素差得多）、竖边（左右差得多），只留垂直方向上最强的那一条。值是明暗方向（±1），0 不是边。
func blkEdges(m *rgb) (hs, vs []int8) {
	w, h := m.w, m.h
	eh := make([]int16, w*h)
	ev := make([]int16, w*h)
	var hist [766]int
	var mu sync.Mutex
	pix := m.pix
	par(h, func(y0, y1 int) {
		var hist1 [766]int
		edgeRows(pix, w, h, max(1, y0), min(h-1, y1), eh, ev, &hist1)
		mu.Lock()
		for i, v := range hist1 {
			hist[i] += v
		}
		mu.Unlock()
	})
	t := edgeThreshold(hist[:])
	hs = make([]int8, w*h)
	vs = make([]int8, w*h)
	par(h, func(y0, y1 int) {
		for y := max(1, y0); y < min(h-1, y1); y++ {
			for x := 1; x < w-1; x++ {
				p := y*w + x
				if d := absI16(eh[p]); d >= t && d >= absI16(eh[p-w]) && d > absI16(eh[p+w]) {
					hs[p] = sgn16(eh[p])
				}
				if d := absI16(ev[p]); d >= t && d >= absI16(ev[p-1]) && d > absI16(ev[p+1]) {
					vs[p] = sgn16(ev[p])
				}
			}
		}
	})
	return hs, vs
}

func edgeRows(pix []byte, w, h, y0, y1 int, eh, ev []int16, hist *[766]int) {
	for y := y0; y < y1; y++ {
		for x := 1; x < w-1; x++ {
			p := y*w + x
			a, b := (p-w)*3, (p+w)*3
			d := abs(int(pix[a])-int(pix[b])) + abs(int(pix[a+1])-int(pix[b+1])) + abs(int(pix[a+2])-int(pix[b+2]))
			hist[d]++
			if lumAt(pix, b) < lumAt(pix, a) {
				d = -d
			}
			eh[p] = int16(d)
			a, b = (p-1)*3, (p+1)*3
			d = abs(int(pix[a])-int(pix[b])) + abs(int(pix[a+1])-int(pix[b+1])) + abs(int(pix[a+2])-int(pix[b+2]))
			hist[d]++
			if lumAt(pix, b) < lumAt(pix, a) {
				d = -d
			}
			ev[p] = int16(d)
		}
	}
}

func lumAt(pix []byte, i int) int {
	return int(pix[i])*77 + int(pix[i+1])*150 + int(pix[i+2])*29
}

func absI16(v int16) int16 {
	if v < 0 {
		return -v
	}
	return v
}

func sgn16(v int16) int8 {
	if v < 0 {
		return -1
	}
	return 1
}

// edgeThreshold：差多少算边。块和底常常只差一点（深色的块放在深色的盘上，三个通道加起来只差几十），
// 图案却很鲜艳：按分布定的阈值会把块的边丢掉。所以只去掉噪声（渐变、抗锯齿的零碎差值），
// 剩下靠「连成直线、成对、闭合」来筛。噪声按差值分布里最常见的小差值定：不小于 blkNoise。
const blkNoise = 10

func edgeThreshold(hist []int) int16 {
	// 1～blkNoise*3 里出现最多的差值，往上翻一倍当噪声上限。
	best, bn := 0, 0
	for v := 1; v < blkNoise*3 && v < len(hist); v++ {
		if hist[v] > bn {
			best, bn = v, hist[v]
		}
	}
	return int16(max(blkNoise, 2*best))
}

// eseg：一条直线段。横的 pos 是行、[a,b) 是列；竖的反过来。
type eseg struct {
	pos, a, b int
	sign      int8
}

// segsOf 把边连成直线段（中间断一个像素也算连着），短于 minLen 的不要。
func segsOf(e []int8, w, h int, horiz bool, minLen int) []eseg {
	n := h
	if !horiz {
		n = w
	}
	return parCollect(n, func(l0, l1 int) []eseg { return segsIn(e, w, h, horiz, minLen, l0, l1) })
}

func segsIn(e []int8, w, h int, horiz bool, minLen, l0, l1 int) []eseg {
	var out []eseg
	n, m := h, w // n 条线，每条 m 长
	if !horiz {
		n, m = w, h
	}
	at := func(line, i int) int8 {
		if horiz {
			return e[line*w+i]
		}
		return e[i*w+line]
	}
	_ = n
	for line := l0; line < l1; line++ {
		start, last := -1, -1
		var sg int8
		flush := func() {
			if start >= 0 && last+1-start >= minLen {
				out = append(out, eseg{pos: line, a: start, b: last + 1, sign: sg})
			}
			start = -1
		}
		for i := 0; i < m; i++ {
			v := at(line, i)
			if v == 0 {
				if start >= 0 && i-last > 2 {
					flush()
				}
				continue
			}
			if start >= 0 && (v != sg || i-last > 2) {
				flush()
			}
			if start < 0 {
				start, sg = i, v
			}
			last = i
		}
		flush()
	}
	return out
}

// blkRun：连成多长的直线才算边。
const blkRun = 5

// keepRuns：只留落在这些线段上的边点（线段中间断开的一两个点补上）。
func keepRuns(e []int8, segs []eseg, w int, horiz bool) []int8 {
	out := make([]int8, len(e))
	for _, s := range segs {
		for i := s.a; i < s.b; i++ {
			if horiz {
				out[s.pos*w+i] = s.sign
			} else {
				out[i*w+s.pos] = s.sign
			}
		}
	}
	return out
}

// rectSeen：一个四条边都量得到的方框（缩小后的像素）：左边、上边那条边所在的列、行，宽高，圆角。
type rectSeen struct{ lx, ty, w, h, r int }

// closedRects：两条竖线段（一左一右、明暗方向相反、上下起止对得上）当一个方框的左右两边，
// 再在两头紧挨着找横边（圆角那么远之内，最近的那条）：上下都有才算一个闭合的方框。
// 字的笔画、表格线大多凑不成闭合的方框；块露全了的每一块都是一个。
func closedRects(m *rgb, vseg []eseg, ch0, ch, cv *covMap, minD, maxD int) []rectSeen {
	byA := map[int][]int{}
	for i, s := range vseg {
		byA[s.a] = append(byA[s.a], i)
	}
	return parCollect(len(vseg), func(i0, i1 int) []rectSeen {
		return closedIn(m, vseg[i0:i1], vseg, byA, ch0, ch, cv, minD, maxD)
	})
}

// withCuts：已经量好的方框（closedRects 的，不再量一遍），加上 vseg 里按长竖线截出来的（cutRects），去掉重复的。
// round：截的时候两头让开圆角（槽里的块，见 slotRects 的调用处）。
func withCuts(m *rgb, have []rectSeen, vseg []eseg, ch0, ch, cv *covMap, minD, maxD int, round bool) []rectSeen {
	out := append([]rectSeen(nil), have...)
	byPos := make([][]int, m.w)
	for i, s := range vseg {
		if s.b-s.a >= minD {
			byPos[s.pos] = append(byPos[s.pos], i)
		}
	}
	seen := map[rectSeen]bool{}
	for _, q := range out {
		seen[rectSeen{q.lx, q.ty, q.w, q.h, 0}] = true
	}
	more := parCollect(len(vseg), func(i0, i1 int) []rectSeen {
		return cutRects(m, vseg[i0:i1], vseg, byPos, ch0, ch, cv, minD, maxD, round)
	})
	for _, q := range more {
		if k := (rectSeen{q.lx, q.ty, q.w, q.h, 0}); !seen[k] {
			seen[k] = true
			out = append(out, q)
		}
	}
	return out
}

// cutRects：一列块上下贴着摆时，左右两边各是一条贯通好几块的长竖线，头尾对得上的只有整列。
// 两条长竖线（一左一右、明暗方向相反、上下重叠够一块高）之间，横穿过去、两头都接上竖线的边是块和块的分界：
// 相邻两道分界之间是一块。圆角量不到（分界那里是 T 字），r 记 -1。
func cutRects(m *rgb, mine, vseg []eseg, byPos [][]int, ch0, ch, cv *covMap, minD, maxD int, round bool) []rectSeen {
	var out []rectSeen
	for _, s1 := range mine {
		if s1.b-s1.a < minD {
			continue
		}
		for d := minD; d <= maxD && s1.pos+d < len(byPos); d++ {
			for _, j := range byPos[s1.pos+d] {
				s2 := vseg[j]
				y0, y1 := max(s1.a, s2.a), min(s1.b, s2.b)
				if s2.sign == s1.sign || y1-y0 < minD || (y1-y0)*5 < d*3 {
					continue
				}
				// round：两头让开圆角（块的圆角常有块宽的十分之一）再看接没接上竖线。盘上不让（让了，有缝、错开摆的
				// 画风也截得出方框，第二遍过了门却认不准）。
				L, k := max(3, d/6), 0
				if round {
					k = d / 10
				}
				a, b := s1.pos+1, s2.pos
				hit := func(y int) bool {
					return ch0.at(y, a, b) >= 0.6 && ch.at(y, a+k, a+k+L) >= 0.75 && ch.at(y, b-k-L, b-k) >= 0.75
				}
				// 分界：挨着的几行（描边线的两侧）算一道，记头一行和末一行。
				var cuts [][2]int
				reach := max(2, d/3)
				for y := y0 - reach; y <= y1+reach; y++ {
					if !hit(y) {
						continue
					}
					if n := len(cuts); n > 0 && y-cuts[n-1][1] <= 3 {
						cuts[n-1][1] = y
					} else {
						cuts = append(cuts, [2]int{y, y})
					}
				}
				for i := 0; i+1 < len(cuts); i++ {
					top, bot := cuts[i][0], cuts[i+1][1]
					hh := bot - top
					if hh < minD || d*5 < hh*3 || hh*5 < d*3 {
						continue
					}
					split := false
					for x := s1.pos + d/4; x < s2.pos-d/4 && !split; x++ {
						split = cv.at(x, top+2, bot-1) >= 0.85
					}
					for y := top + hh/4; y < bot-hh/4 && !split; y++ {
						split = ch.at(y, s1.pos+1, s2.pos) >= 0.85
					}
					if split || !hasContent(m, s1.pos+1, top+1, d, hh) {
						continue
					}
					out = append(out, rectSeen{s1.pos, top, d, hh, -1})
				}
			}
		}
	}
	return out
}

func closedIn(m *rgb, mine, vseg []eseg, byA map[int][]int, ch0, ch, cv *covMap, minD, maxD int) []rectSeen {
	var out []rectSeen
	for _, s1 := range mine {
		l1 := s1.b - s1.a
		tol := max(2, l1/10)
		for a := s1.a - tol; a <= s1.a+tol; a++ {
			for _, j := range byA[a] {
				s2 := vseg[j]
				d := s2.pos - s1.pos
				if d < minD || d > maxD || s2.sign == s1.sign || abs(s2.b-s1.b) > tol {
					continue
				}
				y0, y1 := max(s1.a, s2.a), min(s1.b, s2.b)
				if y1-y0 < 4 {
					continue
				}
				reach := max(2, d/3)
				// 横边：从竖边的两头往外找最近的一条（只认正好在线上的）；细线描的边有两条（线的两侧），
				// 再往外两行内还有的话取外面那条。
				find := func(from, dir int) int {
					// 一条横边要两头都接得上竖边（块里面描的框、花纹的横线，两头离竖边还有一段）。
					L := max(3, d/6)
					hit := func(y, k int) bool {
						a, b := s1.pos+k+1, s2.pos-k
						return ch0.at(y, a, b) >= 0.6 && ch.at(y, a, a+L) >= 0.75 && ch.at(y, b-L, b) >= 0.75
					}
					for k := 0; k <= reach; k++ {
						y := from + dir*k
						if !hit(y, k) {
							continue
						}
						for j := 2; j >= 1; j-- {
							if hit(y+dir*j, k+j) {
								return y + dir*j
							}
						}
						return y
					}
					return -1
				}
				top, bot := find(y0, -1), find(y1-1, 1)
				if top < 0 || bot < 0 {
					continue
				}
				// 中间有一道从上通到下（或从左通到右）的分界：是两块拼起来的，不是一块。
				split := false
				for x := s1.pos + d/4; x < s2.pos-d/4 && !split; x++ {
					split = cv.at(x, y0, y1) >= 0.85
				}
				hh := bot - top
				for y := top + hh/4; y < bot-hh/4 && !split; y++ {
					split = ch.at(y, s1.pos+(y0-top)+1, s2.pos-(y0-top)) >= 0.85
				}
				if split || !hasContent(m, s1.pos+1, top+1, d, hh) {
					continue
				}
				out = append(out, rectSeen{s1.pos, top, d, bot - top, (y0 - top + bot - y1 + 1) / 2})
			}
		}
	}
	return out
}

// hasContent：方框中间有东西（图案、花纹）：中间一半里，和贴着边框里面那一圈最多的颜色（块面）不一样的点
// 至少占一成。「口」字形的笔画、空着的槽，框里框外都是一个颜色。
func hasContent(m *rgb, x0, y0, w, h int) bool {
	var hist [4096]int32
	step := max(1, min(w, h)/16)
	key := func(x, y int) int {
		i := (y*m.w + x) * 3
		return int(m.pix[i]>>4)<<8 | int(m.pix[i+1]>>4)<<4 | int(m.pix[i+2]>>4)
	}
	// 边框里面一圈：离边 15%～25%。
	for y := y0 + h*15/100; y < y0+h*85/100; y += step {
		for x := x0 + w*15/100; x < x0+w*85/100; x += step {
			if x >= x0+w/4 && x < x0+w*3/4 && y >= y0+h/4 && y < y0+h*3/4 {
				continue
			}
			hist[key(x, y)]++
		}
	}
	face, fn := 0, int32(-1)
	for k, n := range hist {
		if n > fn {
			face, fn = k, n
		}
	}
	fr, fg, fb := face>>8, (face>>4)&15, face&15
	n, diff := 0, 0
	for y := y0 + h/4; y < y0+h*3/4; y += step {
		for x := x0 + w/4; x < x0+w*3/4; x += step {
			k := key(x, y)
			n++
			if abs(k>>8-fr)+abs((k>>4)&15-fg)+abs(k&15-fb) >= 2 {
				diff++
			}
		}
	}
	return n > 0 && diff*10 >= n
}

// unitSize：这一局的块宽高（缩小后的像素）和圆角。闭合方框按大小（差一个像素算一样）分组，每组数
// 「四个角里至少两个是干净的角」的方框有几个（字的笔画、两块之间的缝拼出来的框，角上多是 T 字、十字），
// 按这个加上方框总数打分，最高的那组是块。块里有图案、花纹、描边的，里面会再套小方框：外面那组（大一些、也不少、
// 多半的小方框都在它里面）才是块。
// spread：一样大的方框互不重叠、摆开成至少两行两列（错开不止一块）：一关刚开头的几摞块（12-19 第一关：
// 3×3 九摞，每摞两三块往上错开，角上的边都接着后面那块、底下的厚边，角干净的只有一个，方框也只量出六个）。
// 字、表格线拼出来的框摆不成这样的几行几列。
func spread(qs []rectSeen) bool {
	var keep []rectSeen
	for _, q := range qs {
		ok := true
		for _, k := range keep {
			if q.lx < k.lx+k.w && k.lx < q.lx+q.w && q.ty < k.ty+k.h && k.ty < q.ty+q.h {
				ok = false
			}
		}
		if ok {
			keep = append(keep, q)
		}
	}
	if len(keep) < 6 {
		return false
	}
	rows, cols := 1, 1
	sort.Slice(keep, func(i, j int) bool { return keep[i].ty < keep[j].ty })
	for i := 1; i < len(keep); i++ {
		if keep[i].ty-keep[i-1].ty >= keep[i].h {
			rows++
		}
	}
	sort.Slice(keep, func(i, j int) bool { return keep[i].lx < keep[j].lx })
	for i := 1; i < len(keep); i++ {
		if keep[i].lx-keep[i-1].lx >= keep[i].w {
			cols++
		}
	}
	return rows >= 2 && cols >= 2
}

// unitStats：选中的那组方框（外面再套一圈时是里面那组）：角干净的有几个（按抽样折算）、从长竖线中间截出来的、
// 头尾对得上的各几个。
type unitStats struct{ good, cut, closed int }

// skip：这些大小（差一个像素以内）已经试过、扫出来不像一盘，不再选。
func unitSize(rects []rectSeen, ch, cv *covMap, loose bool, skip [][2]int, playing bool, prior [2]int) (W, H, r, seen int, st unitStats, ok bool) {
	least := 4 // 一个大小至少几个方框
	if playing {
		least = 2
	}
	type key struct{ w, h int }
	groups := map[key][]rectSeen{}
	for _, q := range rects {
		if q.w*5 < q.h*3 || q.h*5 < q.w*3 {
			continue // 块是方的或接近方的（长宽比不超过 5:3）
		}
		groups[key{q.w, q.h}] = append(groups[key{q.w, q.h}], q)
	}
	nearMemo := map[key][]rectSeen{}
	near := func(k key) []rectSeen {
		if v, ok := nearMemo[k]; ok {
			return v
		}
		var out []rectSeen
		for dw := -1; dw <= 1; dw++ {
			for dh := -1; dh <= 1; dh++ {
				out = append(out, groups[key{k.w + dw, k.h + dh}]...)
			}
		}
		nearMemo[k] = out
		return out
	}
	// 方框很多时（满屏小格子）只均匀取一部分来量，免得两两比的时候慢。
	sample := func(qs []rectSeen, n int) []rectSeen {
		if len(qs) <= n {
			return qs
		}
		out := make([]rectSeen, n)
		for i := range out {
			out[i] = qs[i*len(qs)/n]
		}
		return out
	}
	radius := func(qs []rectSeen) int {
		var rs []int
		for _, q := range qs {
			if q.r >= 0 { // 中间截出来的量不到圆角
				rs = append(rs, q.r)
			}
		}
		if len(rs) == 0 {
			return 0
		}
		sort.Ints(rs)
		return min(rs[len(rs)/2], min(qs[0].w, qs[0].h)/4)
	}
	// 一样多、一样好时按大小定先后（大的在前；w+h 一样时宽的在前），免得跟着 map 的遍历顺序变，同一张图每次认得不一样。
	bigger := func(a, b key) bool {
		if a.w+a.h != b.w+b.h {
			return a.w+a.h > b.w+b.h
		}
		return a.w > b.w
	}
	// 只评数得最多的几组（省时间）。
	var ks []key
	for k := range groups {
		// 只在复核时限制候选尺寸，边缘、间距仍由本帧决定。
		if prior[0] > 0 && (abs(k.w-prior[0])*20 > prior[0] || abs(k.h-prior[1])*20 > prior[1]) {
			continue
		}
		tried := false
		for _, sk := range skip {
			tried = tried || abs(k.w-sk[0]) <= 1 && abs(k.h-sk[1]) <= 1
		}
		if !tried {
			ks = append(ks, k)
		}
	}
	sort.Slice(ks, func(i, j int) bool {
		ni, nj := len(near(ks[i])), len(near(ks[j]))
		if ni != nj {
			return ni > nj
		}
		return bigger(ks[i], ks[j])
	})
	ks = ks[:min(10, len(ks))]
	clean := map[key]int{}
	for _, k := range ks {
		all := near(k)
		qs := sample(all, 256)
		rr := radius(qs)
		g := &blkGeom{W: k.w, H: k.h, r: rr, m: rr + 1, ch: ch, cv: cv, al: max(3, k.w/3), vl: max(3, k.h/3), loose: loose}
		n := 0
		for _, q := range qs {
			lx, ty := q.lx, q.ty
			c := g.corners(lx, ty)
			good := 0
			for i, v := range c {
				if v >= blkCorner && g.clean(lx, ty, i) {
					good++
				}
			}
			if good >= 2 {
				n++
			}
		}
		clean[k] = n * len(all) / len(qs)
		trace("  rect %d×%d: %d, clean %d", k.w, k.h, len(all), clean[k])
	}
	// 分数：角干净的方框一个算一个，其余的四个算一个（花纹铺到边上、挨得太近的块，角常常不干净）。
	score := func(k key) int { return 4*clean[k] + len(near(k)) }
	// 不到四个的不算（同分时也不能让它顶掉够数的那组）。
	var best key
	for _, k := range ks {
		if len(near(k)) < least {
			continue
		}
		if score(k) > score(best) || score(k) == score(best) && bigger(k, best) {
			best = k
		}
	}
	if len(near(best)) < least || !playing && score(best) < 12 && !(loose && len(near(best)) >= 6 && spread(near(best))) {
		return 0, 0, 0, 0, st, false
	}
	// in 那组的方框，有几成被 out 那组的某个方框差不多居中地包住。
	inside := func(in, out key) float64 {
		outs := sample(near(out), 1024)
		ins := sample(near(in), 256)
		hit := 0
		for _, q := range ins {
			for _, o := range outs {
				dx, dy := (o.w-q.w)/4+1, (o.h-q.h)/4+1
				if o.lx <= q.lx && o.ty <= q.ty && o.lx+o.w >= q.lx+q.w && o.ty+o.h >= q.ty+q.h &&
					abs((2*o.lx+o.w)-(2*q.lx+q.w)) <= 2*dx && abs((2*o.ty+o.h)-(2*q.ty+q.h)) <= 2*dy {
					hit++
					break
				}
			}
		}
		return float64(hit) / float64(max(1, len(ins)))
	}
	// 同一行（列）相邻两块的方框隔多远：外圈比这还大，就是跨过缝、压到隔壁块上的框，不是块。
	pitch := func(rs []rectSeen) (px, py int) {
		var xs, ys []int
		for i, a := range rs {
			bx, by := 1<<30, 1<<30
			for j, b := range rs {
				if i == j {
					continue
				}
				dx, dy := abs(b.lx-a.lx), abs(b.ty-a.ty)
				if dy*4 < a.h && dx*2 > a.w && dx < bx {
					bx = dx
				}
				if dx*4 < a.w && dy*2 > a.h && dy < by {
					by = dy
				}
			}
			if bx < 1<<30 {
				xs = append(xs, bx)
			}
			if by < 1<<30 {
				ys = append(ys, by)
			}
		}
		med := func(v []int) int {
			if len(v) < 3 {
				return 1 << 30
			}
			sort.Ints(v)
			return v[len(v)/2]
		}
		return med(xs), med(ys)
	}
	// 外面那圈的角常常不干净（块挨得近，缝两边的边连成了十字），所以这里按个数比，不按干净的角。
	for changed := true; changed; {
		changed = false
		var pick key
		pn := 0
		nb := len(near(best))
		px, py := pitch(sample(near(best), 256))
		for _, k := range ks {
			n := len(near(k))
			if k.w < best.w+2 || k.h < best.h+2 || n < 4 || n*10 < nb*3 || n <= pn || k.w > px+2 || k.h > py+2 {
				continue
			}
			if inside(best, k) >= 0.6 {
				pick, pn = k, n
			}
		}
		if pn > 0 {
			best, changed = pick, true
		}
	}
	st.good = clean[best]
	for _, q := range near(best) {
		if q.r < 0 {
			st.cut++
		} else {
			st.closed++
		}
	}
	if ow, oh, ok := outerRing(sample(near(best), 256), ch, cv, pitch); ok {
		trace("  outer ring %d×%d around %d×%d", ow, oh, best.w, best.h)
		// 外面那圈有一部分也凑成了闭合的方框时，用它们量出来的大小（边从哪个像素算起和别的块一致）。
		sn, sk := 0, key{}
		for k := range groups {
			if abs(k.w-ow) <= 3 && abs(k.h-oh) <= 3 && (len(near(k)) > sn || len(near(k)) == sn && bigger(k, sk)) {
				sn, sk = len(near(k)), k
			}
		}
		if sn*10 >= len(near(best)) {
			trace("  outer ring snaps to %d×%d (%d)", sk.w, sk.h, sn)
			ow, oh = sk.w, sk.h
		}
		return ow, oh, radius(near(best)), len(near(best)), st, true
	}
	return best.w, best.h, radius(near(best)), len(near(best)), st, true
}

// outerRing：块面上画着一个小方框（内框）、外面一圈才是块的边时，外面那圈的边常常太淡、
// 或者和隔壁块的边连在一起，凑不成闭合的方框。从每个内框往外一格一格找：四边各自第一条
// 和内框一样长的边隔多远，多数内框隔得一样，就是外面还有一圈。
func outerRing(qs []rectSeen, ch, cv *covMap, pitch func([]rectSeen) (int, int)) (W, H int, ok bool) {
	if len(qs) < 8 {
		return 0, 0, false
	}
	px, py := pitch(qs)
	if px >= 1<<30 || py >= 1<<30 {
		return 0, 0, false
	}
	maxD := max(px-qs[0].w, py-qs[0].h)/2 + 2
	if maxD < 3 {
		return 0, 0, false
	}
	var hist [4]map[int]int
	for i := range hist {
		hist[i] = map[int]int{}
	}
	for _, q := range qs {
		x0, y0, x1, y1 := q.lx, q.ty, q.lx+q.w-1, q.ty+q.h-1
		// 整条内框边那么长都得是边（外框的圆角比两框的间距小）：内框是圆、或者边糊了一两个像素时，
		// 紧挨着的那几条线上也有一段边，但没有整条那么长。
		for side := 0; side < 4; side++ {
			hit := 0
			// 紧挨着内框一两个像素的是内框自己的阴影、描边，不算。
			for d := max(3, q.w/10); d <= maxD; d++ {
				var v float64
				switch side {
				case 0:
					v = cv.at(x0-d, y0, y1)
				case 1:
					v = ch.at(y0-d, x0, x1)
				case 2:
					v = cv.at(x1+d, y0, y1)
				case 3:
					v = ch.at(y1+d, x0, x1)
				}
				if v >= 0.8 {
					hit = d
					break
				}
			}
			if hit > 0 {
				hist[side][hit]++
			}
		}
	}
	var ds [4]int
	for side, h := range hist {
		best, bn := 0, 0
		for d := 1; d <= maxD+1; d++ {
			// 相邻的两个距离算一起（边量出来差一个像素；缩小过的图上同一条边有时落在两边，中间那个距离一个也没有）
			if m := h[d-1] + h[d] + h[d+1]; m > bn || m == bn && h[d] > h[best] {
				best, bn = d, m
			}
		}
		if bn*10 < len(qs)*6 {
			return 0, 0, false
		}
		ds[side] = best
	}
	W, H = qs[0].w+ds[0]+ds[2], qs[0].h+ds[1]+ds[3]
	// 外框得放得下：比相邻两块的距离还大，找到的就是隔壁块的边（块挨着放、中间只有一条缝）。
	if W > px || H > py || W*5 < H*3 || H*5 < W*3 {
		return 0, 0, false
	}
	return W, H, true
}

// covMap：一条横（竖）线上 [a,b) 有几成是边（上下或左右差一个像素也算）。
type covMap struct {
	w, h   int
	horiz  bool
	prefix []int32 // 横：每行 w+1 个；竖：每列 h+1 个
}

func newCov(e []int8, w, h int, horiz bool, spread int) *covMap {
	c := &covMap{w: w, h: h, horiz: horiz}
	if horiz {
		c.prefix = make([]int32, (w+1)*h)
		par(h, func(y0, y1 int) { covRows(c, e, w, h, y0, y1, spread) })
	} else {
		c.prefix = make([]int32, (h+1)*w)
		par(w, func(x0, x1 int) { covCols(c, e, w, h, x0, x1, spread) })
	}
	return c
}

func covRows(c *covMap, e []int8, w, h, y0, y1, spread int) {
	{
		for y := y0; y < y1; y++ {
			row := c.prefix[y*(w+1):]
			for x := 0; x < w; x++ {
				on := e[y*w+x] != 0 || spread > 0 && ((y > 0 && e[(y-1)*w+x] != 0) || (y < h-1 && e[(y+1)*w+x] != 0))
				row[x+1] = row[x]
				if on {
					row[x+1]++
				}
			}
		}
	}
}

func covCols(c *covMap, e []int8, w, h, x0, x1, spread int) {
	{
		for x := x0; x < x1; x++ {
			col := c.prefix[x*(h+1):]
			for y := 0; y < h; y++ {
				p := y*w + x
				on := e[p] != 0 || spread > 0 && ((x > 0 && e[p-1] != 0) || (x < w-1 && e[p+1] != 0))
				col[y+1] = col[y]
				if on {
					col[y+1]++
				}
			}
		}
	}
}

// at：第 line 条线上 [a,b) 的边占几成（出了图的部分不算边）。
func (c *covMap) at(line, a, b int) float64 {
	if b <= a {
		return 0
	}
	n, m := c.h, c.w
	if !c.horiz {
		n, m = c.w, c.h
	}
	if line < 0 || line >= n {
		return 0
	}
	a0, b0 := max(0, a), min(m, b)
	if b0 <= a0 {
		return 0
	}
	base := line * (m + 1)
	return float64(c.prefix[base+b0]-c.prefix[base+a0]) / float64(b-a)
}

// 看到一个角：角上两条边各有这么多成在。
const blkCorner = 0.75

// blkGeom：块大小定了之后量框用的。
type blkGeom struct {
	W, H, r, m, al, vl int
	ch, cv             *covMap // 差一个像素也算
	ch0, cv0           *covMap // 只算正好在线上的：对齐框用
	loose              bool    // 第二遍（见 findTilesAt）：小圆角不看角尖
	playing            bool    // 宿主说在玩这一盘（见 findTilesPlay）：board 不按块数、表格挡
	wide               bool    // board：块之间的缝放宽到一块（一摞一摞分开摆的，见 findTilesAt）
}

// corners：左上、右上、左下、右下四个角各有几成（取两条边里少的那条）。lx、ty 是左边、上边那条边所在的列、行。
func (g *blkGeom) corners(lx, ty int) [4]float64 {
	W, H, m, al, vl := g.W, g.H, g.m, g.al, g.vl
	tl := math.Min(g.ch.at(ty, lx+m, lx+m+al), g.cv.at(lx, ty+m, ty+m+vl))
	tr := math.Min(g.ch.at(ty, lx+W-m-al, lx+W-m), g.cv.at(lx+W, ty+m, ty+m+vl))
	bl := math.Min(g.ch.at(ty+H, lx+m, lx+m+al), g.cv.at(lx, ty+H-m-vl, ty+H-m))
	br := math.Min(g.ch.at(ty+H, lx+W-m-al, lx+W-m), g.cv.at(lx+W, ty+H-m-vl, ty+H-m))
	return [4]float64{tl, tr, bl, br}
}

// sides：上、下、左、右四条边各有几成。
func (g *blkGeom) sides(lx, ty int) [4]float64 {
	W, H, m := g.W, g.H, g.m
	return [4]float64{
		g.ch.at(ty, lx+m, lx+W-m), g.ch.at(ty+H, lx+m, lx+W-m),
		g.cv.at(lx, ty+m, ty+H-m), g.cv.at(lx+W, ty+m, ty+H-m),
	}
}

// clean：像不像块自己的一个角——
//   - 两条边出了角就停（不是两块的边交叉出来的 T 字、十字）。只看紧挨着角外面圆角那么长的一小段：
//     同一排隔着缝的邻块，它的边要再过一个圆角才开始。
//   - 块是圆角的（这一局量出来圆角有 3 个像素以上），角尖那一小截不该有直边：上面一块的直边压在下面一块的
//     侧边上、图案里的方块，拼出来的都是直角。
func (g *blkGeom) clean(lx, ty, k int) bool {
	W, H, q := g.W, g.H, max(2, g.m)
	right, down := k == 1 || k == 3, k >= 2
	cx, cy := lx, ty // 角尖
	if right {
		cx = lx + W
	}
	if down {
		cy = ty + H
	}
	// 往外、往里的一段：横边在 cy 这一行，竖边在 cx 这一列。
	span := func(from, n int, out bool, pos bool) (int, int) {
		// pos：这个方向往坐标大的一边是「外」
		if out == pos {
			return from + 2, from + n + 1
		}
		return from - n, from - 1
	}
	ha, hb := span(cx, q, true, right)
	va, vb := span(cy, q, true, down)
	if g.ch.at(cy, ha, hb) >= 0.5 || g.cv.at(cx, va, vb) >= 0.5 {
		return false
	}
	n := max(2, g.r/3)
	if g.loose {
		// 角尖往里第 k 个像素，圆弧离角那一行有 r-√(r²-(r-k)²) 行；差一行也算的边要离开两行才看得出不是直角，
		// 所以只看 k ≤ r-2√(r-1) 那几个像素（从第二个起）。圆角只有三到六个像素时（块面描深色边、底下一道厚边的画风），
		// 圆弧在第二个像素上还贴着那一行，量不出来，不看——看了四个角全算不干净。
		n = min(n, int(float64(g.r)-2*math.Sqrt(float64(max(0, g.r-1)))))
	}
	if g.r >= 3 && n >= 2 {
		ha, hb = span(cx, n, false, right)
		va, vb = span(cy, n, false, down)
		if g.ch.at(cy, ha, hb) >= 0.5 || g.cv.at(cx, va, vb) >= 0.5 {
			return false
		}
	}
	return true
}

// findTiles 认一张图里的块。位置按整张图算。
func findTiles(full *rgb) blkResult { return findTilesMin(full, 0) }

// findTilesMin：minUnit（截图像素）给了的话，块的宽或高比这小的不认。
// 12-19 复审：图不大又没认出时放大一倍再认，会在 1 倍屏的普通小窗口（聊天、客服）上把头像、名字、标签认成一盘
// （1000×640 的窗口 318/1620 张），小图也慢到三百多毫秒，要认的小程序那盘第一遍就认得出——去掉了。
func findTilesMin(full *rgb, minUnit int) blkResult { return findTilesPlay(full, minUnit, false) }

// findTilesPlay：playing（请求里的 playing: true）是宿主在「程序在玩这一盘」时带的：已经认定这是一盘游戏，
// 照常认不出时再认一遍，挡假盘的门都不走（块大小要的方框数、角干净的、第二遍的门、块数相对露全的块、连片要几块、放宽缝要压着几块、
// 成对成组、有没有槽），只照常认块大小、谁压谁、槽。整窗和 region（只认一片）的 tiles 请求都可以带；
// region 那条线合并时把请求里的 playing 传到这里。
func findTilesPlay(full *rgb, minUnit int, playing bool) blkResult {
	s := max(1, (max(full.w, full.h)+1999)/2000)
	res := findTilesAt(full, s, (minUnit+s-1)/s, false, [2]int{})
	// 先照常认（认得出的和不带 playing 一样，门放松了反而会挑错块大小）；认不出再不走那些门认一遍。
	if playing && len(res.Tiles) == 0 {
		trace("playing: again without the gates")
		res = findTilesAt(full, s, (minUnit+s-1)/s, true, [2]int{})
	}
	return res
}

func findTilesAt(full *rgb, s, minWork int, playing bool, prior [2]int) blkResult {
	res := blkResult{Tiles: []*blkOut{}, Types: map[string]*blkType{}}
	t0 := time.Now()
	lap := func(what string) { trace("%s %.1fms", what, float64(time.Since(t0).Microseconds())/1000) }
	m := shrinkBy(full, s)
	w, h := m.w, m.h
	if w < 32 || h < 32 {
		return res
	}
	lap("shrink")
	hs, vs := blkEdges(m)
	lap("edges")
	// 只留连成直线的边：渐变、抖动、抗锯齿留下的零星边点不算（阈值压得很低，这些点很多）。
	hseg := segsOf(hs, w, h, true, blkRun)
	hs = keepRuns(hs, hseg, w, true)
	vseg := segsOf(vs, w, h, false, blkRun)
	vs = keepRuns(vs, vseg, w, false)
	ch, ch0 := newCov(hs, w, h, true, 1), newCov(hs, w, h, true, 0)
	cv := newCov(vs, w, h, false, 1)
	lap("runs+cov")
	rects := closedRects(m, vseg, ch0, ch, cv, blkMin, min(w, h)/2)
	lap("rects")
	var cut []rectSeen // 第二遍用的（加上从长竖线中间截出来的），要用时才量
	// 选出的大小扫出来不像一盘（下面那道门），换下一个大小再试，最多三个。方框只有十来个、角干净的只有一两个时，
	// 差一个像素的两组（块面、块面连上厚边）谁分高，跟着解码取整差一点的像素就翻（12-19 frames-10：Go 解码
	// 认出 66 块，同一张图 sharp 解码量成 53×54、扫出 234 块被门挡掉，整盘没了）。
	var skip [][2]int
	var W, H, r, seen int
	var g *blkGeom
	var tiles []*blkOut
	strict := true // 这一次先看第一遍
	for try := 0; ; try++ {
		ok := false
		if strict {
			W, H, r, seen, _, ok = unitSize(rects, ch, cv, false, skip, playing, prior)
			trace("scale %d, %d rects, unit %d×%d r %d ok %v", s, len(rects), W, H, r, ok)
		}
		// 第二遍：块挨着摆、上下也贴着（一列块的左右边连成一条长竖线，凑不成一块一块的闭合方框），
		// 描着深色边、圆角只有几个像素、底下还有一道厚边（四个角几乎没有干净的）——这种画风第一遍认不出大小。
		// 再找一遍：长竖线中间横穿过去的边也当一块的上下边，小圆角不看角尖。第一遍认出来的照旧（结果和以前一样）。
		loose := false
		rs := rects
		if !ok {
			if cut == nil {
				cut = withCuts(m, rects, vseg, ch0, ch, cv, blkMin, min(w, h)/2, false)
			}
			rs = cut
			var st unitStats
			W, H, r, seen, st, ok = unitSize(rs, ch, cv, true, skip, playing, prior)
			loose = true
			// 这一遍是给上下贴着摆的块的，门要严：
			//   - 这个大小的方框里至少一个是从长竖线中间截出来的。一个也没有的，光靠不看角尖凑够了数——多半是别的画风
			//     （块之间有缝、错开摆）没认准（合成 bench 上这种点错三四成）；
			//   - 头尾对得上的闭合方框至少两个，截出来的不超过闭合的三倍：格线贯通的表格、日历、周期表、图标墙、
			//     表格页，格子几乎全是截出来的（几十上百个截出来的，闭合的一两个；12-19 复审：普通界面 500 张里
			//     243 张过了门）；
			//   - 角干净的至少一个，圆角至少两个像素（格线交出来的是十字、直角）。
			// 不按角干净的占几成卡：这种画风块挨着块，角上的边多半接着旁边那块的边，角干净的本来就少，
			// 解码取整差一点就从两个变成一个（12-19：按宿主的像素，sheep 那局 23 张里 5 张因此整盘没了）。
			lap("rects again")
			trace("again: %d rects, unit %d×%d r %d ok %v, %d cut %d closed, clean %d", len(rs), W, H, r, ok, st.cut, st.closed, st.good)
			// 头一回就走第二遍（第一遍没认出大小）时，角干净的占到一成以上的也算（连连看那种整齐的格子，截出来的
			// 很多，角也大多干净）；换大小重试的不算这条（表格页重试时就是这样凑过门的）。
			ok = ok && (playing || r >= 2 && (st.good >= 1 && st.closed >= 2 && st.cut <= 3*st.closed && (st.cut >= 2 || st.cut >= 1 && st.closed >= 10) ||
				try == 0 && st.cut >= 2 && st.good >= max(2, seen/8)))
		}
		if !ok || min(W, H) < minWork {
			return res
		}
		g = &blkGeom{W: W, H: H, r: r, m: r + 1, ch: ch, cv: cv, loose: loose, playing: playing}
		g.ch0, g.cv0 = ch0, newCov(vs, w, h, false, 0)
		g.al, g.vl = max(3, W/3), max(3, H/3)
		lap("unit")
		tiles = g.scan(w, h)
		lap("scan")
		// 块比整张图铺满三层还多，或者多得不像一盘（一盘几百块已经很多了）：量错了大小，当没找到。
		trace("scan %d (seen %d, area %d of %d)", len(tiles), seen, len(tiles)*W*H, w*h)
		// 整块露着的方框只有几个，按角推出来的却成百上千：是字的笔画拼出来的角，不是一盘块。
		// 第一遍的大小没过：先拿同样的条件看第二遍（加上截出来的方框，整块露着的数得多一些）；第二遍也没过，
		// 这个大小不要了，换下一个。
		if len(tiles) == 0 || len(tiles)*W*H > 3*w*h || len(tiles) > blkMax || !playing && len(tiles) > 40*seen {
			if try == 4 {
				return res
			}
			if !loose {
				strict = false
				continue
			}
			skip = append(skip, [2]int{W, H})
			strict = true
			continue
		}
		rects = rs
		break
	}
	// 收集槽：先看哪里像，等盘里的块弄干净了再定。
	cands := slotCands(m, rects, hseg, tiles, g)
	lap("slot cands")
	// stackOf：排谁压谁。early：头一遍清盘，块里还混着不是块的框，「这一盘压不压暗」数不准，细边先只看明暗。
	stackOf := func(tiles []*blkOut, early bool) {
		rels := layer(tiles, g)
		own := make([][3]float64, len(tiles))
		for i, t := range tiles {
			t.Under = []int{}
			t.face = faceColor(m, t, nil) // 这时还不知道谁压谁：先整块数
			own[i] = ownFace(m, tiles, i)
		}
		order(tiles, rels, own, early)
		visibility(tiles, w, h)
	}
	// settle：从量出来的块里清出一盘（连成片、去掉被压没了的、去掉空的），排好谁压谁。没有盘给 nil。
	settle := func(tiles []*blkOut) []*blkOut {
		for round := 0; ; round++ {
			trace("round %d: %d", round, len(tiles))
			if tiles = board(tiles, g); tiles == nil {
				return nil
			}
			stackOf(tiles, round == 0)
			kept := prune(tiles)
			if len(kept) == len(tiles) {
				if round == 0 {
					stackOf(tiles, false)
				}
				break
			}
			tiles = kept
			if round == 2 {
				if tiles = board(tiles, g); tiles == nil {
					return nil
				}
				stackOf(tiles, false)
				break
			}
		}
		trace("stacked %d", len(tiles))
		// 空的：露出来的地方只有一个颜色（空槽、盘上空地、块之间的缝拼出来的框）。
		if kept := dropEmpty(m, tiles); len(kept) < len(tiles) {
			trace("empty %d", len(tiles)-len(kept))
			if tiles = board(kept, g); tiles == nil {
				return nil
			}
			stackOf(tiles, false)
		}
		return tiles
	}
	stack := func() { stackOf(tiles, false) }
	scanned := tiles
	wideSolo := false
	if tiles = settle(scanned); tiles == nil {
		// 一摞一摞隔开摆的（一关刚开头：3×3 九摞，摞之间隔着大半块），按缝不到半块连不成片：缝放宽到一块再清一遍。
		g.wide = true
		trace("board: wide gaps")
		if tiles = settle(scanned); tiles == nil {
			return res
		}
		// 得真是一摞一摞的：压着别的块的至少三分之一（缩略图、座位表一格一格隔开摆，谁也不压谁）。
		on := 0
		for _, t := range tiles {
			if len(t.Under) > 0 {
				on++
			}
		}
		// 真是一摞一摞的：压着别的块的至少三分之一。不是的（一关打到后面剩下的多是单块）要等归了类再看：
		// 同一种图案的块成对、成组（缩略图、头像一格一格隔开摆，张张不一样），块不多，还有收集槽。
		wideSolo = on*3 < len(tiles)
		trace("board: wide, %d of %d on others", on, len(tiles))
		// 块隔开摆的盘块都不多（一关开头、打到后面）；几百个隔开的一样的框是座位表、日历。
		if !playing && (len(tiles) > 60 || wideSolo && len(tiles) > 40) {
			return res
		}
	}
	lap("stack")
	// 槽底板和盘外的杂物（按钮、栏杆）连成了一片，盘就挑不出槽：把底板上的块先拿掉再清一遍，
	// 盘还在（槽那边以外的块没少）、底板也挑得上，就用这一遍。
	if pickSlot(cands, tiles, H) == nil {
		tries := 0
		for _, c := range cands {
			// 只试盘的一边（大半块都在它上面或下面）的底板，最多试两个。
			above, below := 0, 0
			for _, t := range tiles {
				if t.box[1]+t.box[3] <= c.box[1] {
					above++
				} else if t.box[1] >= c.box[1]+c.box[3] {
					below++
				}
			}
			if !c.plate || tries == 2 || max(above, below)*10 < len(tiles)*6 {
				continue
			}
			tries++
			var sub []*blkOut
			for _, t := range scanned {
				if !centerIn(t.box, c.box) { // 只拿掉中心在底板里的：盘的最后一排只是下沿压着底板边，不能整排拿掉
					sub = append(sub, t)
				}
			}
			far := 0 // 原来那一遍里，离底板一盘那边的块
			for _, t := range tiles {
				if t.box[1]+t.box[3] <= c.box[1] {
					far++
				}
			}
			alt := settle(sub)
			kept := 0
			for _, t := range alt {
				if t.box[1]+t.box[3] <= c.box[1] {
					kept++
				}
			}
			// 新的一盘得整个在底板一边。
			side := 0
			for _, t := range alt {
				if t.box[1]+t.box[3] <= c.box[1]+H/8 {
					side++
				}
			}
			ok := alt != nil && side == len(alt) && kept*10 >= far*9 && pickSlot([]slotCand{c}, alt, H) != nil
			trace("slot retry %v: board %d of %d, ok %v", c.box, kept, far, ok)
			if ok {
				tiles = alt
				break
			}
			if tiles = settle(scanned); tiles == nil { // 放回原来那一遍（settle 会改块上的字段）
				return res
			}
		}
	}
	var slot *blkSlot
	var inSlot []*blkOut
	lap("empty")
	if c := pickSlot(cands, tiles, H); c != nil {
		slot, inSlot = &blkSlot{box: c.box}, c.cells
		// 槽里的块挨着放、圆角大，左右两条竖线头尾常对不上：在槽框里按长竖线截一遍（两头让开圆角）。
		var in []eseg
		for _, e := range vseg {
			if e.b > c.box[1] && e.a < c.box[1]+c.box[3] && e.pos >= c.box[0] && e.pos < c.box[0]+c.box[2] {
				in = append(in, e)
			}
		}
		// 槽框里的竖线不多，闭合的方框再量一遍（和盘上量过的重复了也留着：slotRects 按哪个大小最多挑，
		// 去掉重复的话，槽里的块和槽底拼的框谁多就变了）。
		sr := append(append([]rectSeen(nil), rects...), withCuts(m, closedRects(m, in, ch0, ch, cv, blkMin, min(w, h)/2), in, ch0, ch, cv, blkMin, min(w, h)/2, true)...)
		big := slotRects(sr, c.box, W, H)
		// 大框压着一块四边都齐的块：是跨了格子的框（格子之间的缝、底板的边拼的），不是一块大块。
		// 大块里扫出来的是四边不全的框（图案、厚边拼的），一块大块上常压着两三个。
		kept := big[:0]
		for _, b := range big {
			ok := true
			for _, t := range inSlot {
				if overlapArea(t.box, b.box) > 0 {
					ok = ok && !t.full
				}
			}
			if ok {
				kept = append(kept, b)
			}
		}
		why, beside := bigSlotOdd(kept, inSlot)
		if len(kept) > 0 && why != "" {
			trace("slot cells: bigger ones from rects, %d, not used: %s", len(kept), why)
			kept = nil
		}
		if len(kept) > 0 && beside {
			// 大框旁边、一样高的地方扫出了盘上那么大的格子：槽里的块就是盘上那么大，大框是格子的框（框里那块
			// 没扫出来）。扫出来的照旧，大框只补在没扫出来的地方。
			was := len(inSlot)
			for _, b := range kept {
				hit := false
				for _, t := range inSlot {
					hit = hit || overlapArea(t.box, b.box) > 0
				}
				if !hit {
					inSlot = append(inSlot, b)
				}
			}
			sort.SliceStable(inSlot, func(a, b int) bool { return inSlot[a].box[0] < inSlot[b].box[0] })
			trace("slot cells: frames from rects fill the gaps, %d (was %d)", len(inSlot), was)
			kept = nil
		}
		if big = kept; len(big) > 0 {
			// 按盘上块的大小扫出来、落在大块里的框是大块里的图案；别的格子照旧。
			was := len(inSlot)
			for _, t := range inSlot {
				hit := false
				for _, b := range big {
					hit = hit || overlapArea(t.box, b.box) > 0
				}
				if !hit {
					big = append(big, t)
				}
			}
			inSlot = alignRow(big, H)
			trace("slot cells: bigger ones from rects, %d (was %d)", len(inSlot), was)
		}
		var rest []*blkOut
		for _, t := range tiles {
			if !centerIn(t.box, c.box) {
				rest = append(rest, t)
			}
		}
		trace("slot %v: %d tiles, %d off the board", c.box, len(inSlot), len(tiles)-len(rest))
		if len(rest) < len(tiles) {
			tiles = rest
			if tiles = board(tiles, g); tiles == nil {
				return res
			}
			stack()
		}
	}
	// 盘上最上面一层、四边又不全的块，块面（露出来的地方最多的颜色）是盘外的背景色，
	// 或者在盘的最外一圈又和露全的块都不像：是背景上的花纹、贴着盘的横幅拼出来的框，不是块。
	// 去掉一块，压在它下面的、盘的最外一圈都可能变：重排一遍再看（最多三遍）。
	for range 3 {
		for _, t := range tiles {
			t.face = faceColor(m, t, t.vis)
		}
		kept := dropOdd(m, tiles)
		if len(kept) == len(tiles) {
			break
		}
		trace("odd faces %d", len(tiles)-len(kept))
		// 剩下的重新连片（工具栏、表情面板上拼出来的框去掉以后剩不下几块，就不是一盘）。整块露着的块留着：
		// 盘上空位多的时候（消掉了一半），它原来是靠空位上拼出来的框和别的块连成一片的，去掉框就成了孤块。
		on := board(kept, g)
		if on == nil {
			return res
		}
		in := map[*blkOut]bool{}
		for _, t := range on {
			in[t] = true
		}
		tiles = tiles[:0]
		for _, t := range kept {
			if in[t] || t.full {
				tiles = append(tiles, t)
			}
		}
		stack()
	}
	// 没认出槽框：按盘外一排块认（盘外的按钮、花边上面刚去掉了，盘的范围才准）。
	// 只在盘是叠着放的时候找（收集槽是叠层消除的；一格一格的图标页、表格不叠，一排图标也排得整整齐齐：
	// uineg 不加这条 434 张里 62 张多出了槽）。
	stacked := 0
	for _, t := range tiles {
		if len(t.Under) > 0 {
			stacked++
		}
	}
	if slot == nil && stacked*10 >= len(tiles) {
		if slot, inSlot = slotRow(rects, scanned, mainPart(tiles, g), cands, W, H); slot != nil {
			// 那一排块原来算在盘上（整块露着的不随连片扔）：从盘上拿掉。
			var rest []*blkOut
			for _, t := range tiles {
				if overlapArea(t.box, slot.box) == 0 {
					rest = append(rest, t)
				}
			}
			if len(rest) < len(tiles) {
				tiles = rest
				stack()
			}
		}
	}
	for _, t := range inSlot {
		t.Under, t.Top, t.Vis = []int{}, true, 1
		t.vis = allVis()
	}
	for _, t := range tiles {
		t.face = faceColor(m, t, t.vis)
	}
	for _, t := range inSlot {
		t.face = faceColor(m, t, t.vis)
	}
	if n := fixFalseTop(tiles); n > 0 {
		trace("false top %d", n)
	}
	classify(m, append(append([]*blkOut(nil), tiles...), inSlot...), nil, g)
	lap("types")
	mergeSame(full, s, tiles, W)
	lap("merge")
	// 槽里的块和盘里的一起归类（槽里可能有盘上已经没有的那类）。槽的格子里一个个放着，四边该量得很清楚：
	// 四边不全、量得又不准的是空格子边上的花纹、按钮，不是块。
	var kept []*blkOut
	for _, t := range inSlot {
		if t.Type != nil && (t.full || t.score >= blkSlotScore) {
			kept = append(kept, t)
		}
	}
	inSlot = kept
	sw := W // 槽里一格多宽：槽里的块比盘上的大（slotRects）时按槽里的块算
	for _, t := range inSlot {
		if t.box[2] > W*9/8 {
			sw = max(sw, t.box[2])
		}
	}
	if slot != nil && !slot.row {
		var filled [][4]int
		for _, t := range inSlot {
			filled = append(filled, t.box)
		}
		var drop []bool
		slot.Cap, drop = slotCap(m, slot.box, filled, sw, sw != W)
		if sw != W && slot.Cap > 0 && slot.Cap < len(filled) { // 数出来的格比块少：没数准，宁可不说
			slot.Cap = 0
		}
		if drop != nil {
			kept = nil
			for i, t := range inSlot {
				if !drop[i] {
					kept = append(kept, t)
				}
			}
			inSlot = kept
		}
	}
	if n := len(inSlot); n > 0 {
		var lost bool
		inSlot, lost = slotTypes(m, full, s, slot.box, inSlot, tiles, W)
		matched := false // 按一排块认的槽（slotRow）：槽里的块是从盘上点过去的，至少一块要和盘上的配得上
		for _, t := range inSlot {
			matched = matched || t.Type != nil && *t.Type != "?"
		}
		slotQ(m, full, s, inSlot, tiles, W) // 认不出的「?」：槽里同种的给同一个新字母，像盘上被压着的块的归那类（slotq.go）
		if lost {
			trace("slot: a known tile was dropped past a gap, slot unread")
			slot, inSlot = nil, nil
		} else if slot.row && !matched {
			// 界面上一排一样的图标、按钮也排得整整齐齐（uineg：不加这条 434 张里 62 张多出了槽）。
			trace("slot row: nothing matches the board, not a slot")
			slot, inSlot = nil, nil
		} else if len(inSlot) < n && !slot.row { // 去掉了不像块的（槽边的按钮）：格数按剩下的再数
			var filled [][4]int
			for _, t := range inSlot {
				filled = append(filled, t.box)
			}
			slot.Cap, _ = slotCap(m, slot.box, filled, sw, sw != W)
			if sw != W && slot.Cap > 0 && slot.Cap < len(filled) {
				slot.Cap = 0
			}
		}
	}
	// 一块也没读出来、槽里却明明有东西（块没认出来、消掉的碎片还在飞）：不说槽是空的。说空是最坏的错，
	// 解法会一直往里放（12-19 第二关 l2b-r40 就这样放满输了）；读不准回 null。
	hasSlot := slot != nil // 认出了槽框（下面读不准回 null 的也算：挡假盘时是证据）
	if slot != nil && len(inSlot) == 0 && slotBusy(m, slot.box) {
		trace("slot: nothing read but the slot is not empty, slot unread")
		slot = nil
	}
	if slot != nil && slot.row {
		slot.Cap = 0
		if slot.frame != [4]int{} {
			slot.Cap = capOfRow(slot.frame, inSlot, slot.tall)
		}
	} else if slot != nil {
		slot.Cap = capOf(slot.box, inSlot, slot.Cap)
	}
	lap("classify")
	// 块隔开摆、大多单摆着的，还得有收集槽（手机桌面一格一格的图标也成对重复，但没有槽）。
	if !playing && (!repeats(tiles) || wideSolo && (!pairsUp(tiles) || !hasSlot)) {
		trace("no repeats")
		return res
	}
	dimming(tiles)
	matchExposed(m, tiles)
	for i, t := range tiles {
		t.ID = i
	}
	for _, t := range tiles {
		t.B = [4]int{(t.box[0]) * s, (t.box[1]) * s, t.box[2] * s, t.box[3] * s}
		t.Vis = math.Round(t.Vis*100) / 100
		if math.IsNaN(t.TC) {
			t.TC = 0
		}
		t.TC = math.Round(t.TC*100) / 100
		// 压着的、露得少认不准的（只露一条边、牌堆的一层）：类别给 null，块照样列出来。
		// 解法要知道一摞下面还压着几块；猜错的类别比不知道更糟（会拿它去凑对）。槽里的块已经配过了（slotTypes 在前面），不受影响。
		if !t.Top && t.TC < blkCoveredTC {
			t.Type = nil
		}
		if t.Type != nil {
			ty := res.Types[*t.Type]
			if ty == nil {
				ty = &blkType{}
				res.Types[*t.Type] = ty
			}
			ty.N++
			if t.Top {
				ty.Top++
			}
		}
	}
	res.Tiles = tiles
	res.Unit = [2]int{W * s, H * s}
	if slot != nil {
		for _, t := range inSlot {
			t.ID = -1
			t.B = [4]int{t.box[0] * s, t.box[1] * s, t.box[2] * s, t.box[3] * s}
			t.Vis, t.Top, t.Dim, t.Z = 1, false, false, 0
			if math.IsNaN(t.TC) {
				t.TC = 0
			}
			t.TC = math.Round(t.TC*100) / 100
		}
		slot.Tiles = inSlot
		if slot.Tiles == nil {
			slot.Tiles = []*blkOut{}
		}
		slot.B = [4]int{slot.box[0] * s, slot.box[1] * s, slot.box[2] * s, slot.box[3] * s}
		res.Slot = slot
	}
	return res
}

// scan：每个位置量四个角，看到角的地方推出整块；挨得太近的只留分高的。
type scanCand struct {
	lx, ty int
	score  float64
	corn   [4]bool
	full   bool
}

func (g *blkGeom) scan(w, h int) []*blkOut {
	var cs []scanCand
	var mu sync.Mutex
	par(max(0, h-g.H), func(y0, y1 int) {
		var mine []scanCand
		g.scanRows(w, y0, y1, func(lx, ty int, score float64, corn [4]bool, full bool) {
			mine = append(mine, scanCand{lx, ty, score, corn, full})
		})
		mu.Lock()
		cs = append(cs, mine...)
		mu.Unlock()
	})
	// 并行收的顺序不定：分数一样时按位置排，结果每次一样。
	sort.Slice(cs, func(i, j int) bool {
		if cs[i].score != cs[j].score {
			return cs[i].score > cs[j].score
		}
		if cs[i].ty != cs[j].ty {
			return cs[i].ty < cs[j].ty
		}
		return cs[i].lx < cs[j].lx
	})
	return g.nms(cs)
}

func (g *blkGeom) scanRows(w, y0, y1 int, emit func(lx, ty int, score float64, corn [4]bool, full bool)) {
	for ty := y0; ty < y1; ty++ {
		for lx := 0; lx+g.W < w; lx++ {
			c := g.corners(lx, ty)
			if c[0] < blkCorner && c[1] < blkCorner && c[2] < blkCorner && c[3] < blkCorner {
				continue
			}
			// 干净的角（两条边出了角就停）算一个；交叉出来的只算半个——挨着摆、没有缝也没有描边的块，
			// 四个角都是十字，要四个角都在、四条边都齐才算。
			n, cross := 0, 0
			var sum float64
			var corn [4]bool
			for k, v := range c {
				if v < blkCorner {
					continue
				}
				corn[k] = true
				if g.clean(lx, ty, k) {
					n++
					sum += v
				} else {
					cross++
					sum += v / 2
				}
			}
			sd := g.sides(lx, ty)
			whole := n+cross == 4 && math.Min(math.Min(sd[0], sd[1]), math.Min(sd[2], sd[3])) >= 0.85
			if n == 0 && !whole {
				continue
			}
			emit(lx, ty, sum+(sd[0]+sd[1]+sd[2]+sd[3])/4, corn, whole)
		}
	}
}

func (g *blkGeom) nms(cs []scanCand) []*blkOut {
	nx, ny := max(1, g.W/5), max(1, g.H/5)
	var out []*blkOut
	for _, c := range cs {
		near := false
		for _, t := range out {
			if abs(t.box[0]-1-c.lx) <= nx && abs(t.box[1]-1-c.ty) <= ny {
				near = true
				break
			}
		}
		if near {
			continue
		}
		lx, ty := g.align(c.lx, c.ty)
		out = append(out, &blkOut{box: [4]int{lx + 1, ty + 1, g.W, g.H}, score: c.score, corn: c.corn, full: c.full})
		// 多过一盘的上限就不用再收了：后面照样当没找到（12-18 复审：小方框、像素画铺满时这里收几万块、两两比要几秒）。
		if len(out) > blkMax {
			return out
		}
	}
	return out
}

// align：框挪一两个像素，让四条边正好压在边上（差一个像素也算的那张图分不出来）：同一类块裁出来的图案才对得齐。
func (g *blkGeom) align(lx, ty int) (int, int) {
	bx, by, best := lx, ty, -1.0
	W, H, m := g.W, g.H, g.m
	for dy := -1; dy <= 1; dy++ {
		for dx := -1; dx <= 1; dx++ {
			x, y := lx+dx, ty+dy
			v := g.ch0.at(y, x+m, x+W-m) + g.ch0.at(y+H, x+m, x+W-m) + g.cv0.at(x, y+m, y+H-m) + g.cv0.at(x+W, y+m, y+H-m)
			if v > best+1e-9 {
				bx, by, best = x, y, v
			}
		}
	}
	return bx, by
}

// board：块是一盘一盘挨着摆的（相邻的块之间的缝比半块小，或者压在一起）。只留挨着成片的；
// 成片的不够、只有一行或一列、直角又没有缝（表格的格子），都当这不是一盘块。
func board(tiles []*blkOut, g *blkGeom) []*blkOut {
	n := len(tiles)
	parent := make([]int, n)
	for i := range parent {
		parent[i] = i
	}
	var find func(i int) int
	find = func(i int) int {
		for parent[i] != i {
			parent[i] = parent[parent[i]]
			i = parent[i]
		}
		return i
	}
	gapX, gapY := max(2, g.W*2/5), max(2, g.H*2/5)
	if g.wide {
		gapX, gapY = g.W, g.H
	}
	var gaps []int
	for i := range tiles {
		a := tiles[i].box
		for j := i + 1; j < n; j++ {
			b := tiles[j].box
			dx := max(a[0], b[0]) - min(a[0]+a[2], b[0]+b[2]) // 正的是缝，负的是重叠
			dy := max(a[1], b[1]) - min(a[1]+a[3], b[1]+b[3])
			// 挨着：另一个方向上重叠超过 45%。错开半块摞着的（上一层往右挪半块）正好重叠一半，
			// 按「超过一半」算会差一两个像素连不上（12-19 第二关：一列错开半块的摞被拆成几段，上面那几块整段丢了）；
			// 放到五分之二以下又会把列表里压在字上的框连进缩略图那一列（12-19 neg2 文件列表 0 → 20 块）。
			side := dx <= gapX && dy < -g.H*9/20  // 左右挨着
			stack := dy <= gapY && dx < -g.W*9/20 // 上下挨着
			if side || stack || (dx < 0 && dy < 0) {
				parent[find(i)] = find(j)
				if side && dx >= -1 {
					gaps = append(gaps, max(0, dx))
				}
				if stack && dy >= -1 {
					gaps = append(gaps, max(0, dy))
				}
			}
		}
	}
	size := map[int]int{}
	whole := map[int]bool{}
	for i, t := range tiles {
		size[find(i)]++
		whole[find(i)] = whole[find(i)] || t.full
	}
	// 一片里一块整块露着的都没有：是按钮、花边、背景图拼出来的角，不是一盘块（一盘总有最上面那层整块露着的）。
	for k := range size {
		if !whole[k] {
			size[k] = 0
		}
	}
	var out []*blkOut
	x0, y0, x1, y1 := math.MaxInt, math.MaxInt, math.MinInt, math.MinInt
	for i, t := range tiles {
		if size[find(i)] >= 4 || g.playing && size[find(i)] > 0 {
			out = append(out, t)
			x0, y0 = min(x0, t.box[0]), min(y0, t.box[1])
			x1, y1 = max(x1, t.box[0]), max(y1, t.box[1])
		}
	}
	// 最大的一片至少 8 块：一盘块总有一大片连着；界面上重复的字（同一个标签在每行出现）只拼得出几块一小片。
	// 而且这一片横竖都至少两块（错开不到一块的不算）：一行字里重叠的框只往一个方向排。
	biggest := 0
	var bigRoot int
	for k, n := range size {
		if n > biggest || n == biggest && k < bigRoot {
			biggest, bigRoot = n, k
		}
	}
	bx0, by0, bx1, by1 := math.MaxInt, math.MaxInt, math.MinInt, math.MinInt
	for i, t := range tiles {
		if find(i) == bigRoot {
			bx0, by0 = min(bx0, t.box[0]), min(by0, t.box[1])
			bx1, by1 = max(bx1, t.box[0]), max(by1, t.box[1])
		}
	}
	if (bx1-bx0 < g.W || by1-by0 < g.H) && !g.playing {
		biggest = 0
	}
	trace("board: %d kept, biggest %d", len(out), biggest)
	// 缝放宽了（一摞一摞、一块一块隔开摆的）：一关打到后面只剩几块，四块成片就算（假盘另外挡，见 findTilesAt）。
	least, big := 6, 8
	if g.wide {
		least, big = 4, 4
	}
	if g.playing {
		least, big = 1, 1
	}
	if len(out) < least || biggest < big || !g.playing && (x1-x0 < g.W*3/4 || y1-y0 < g.H*3/4) {
		return nil
	}
	if g.r < 2 && len(gaps) > 0 && !g.playing {
		sort.Ints(gaps)
		if gaps[len(gaps)/2] <= 1 {
			return nil // 直角、没有缝：表格
		}
	}
	// 盘边上单摆着的小摞、单块（左边两三块的一摞手套、下面一排单摆着的书和手套，和大片隔着一块多的空）：
	// 这一小片里有整块露着的，又落在已经留下的那些片（成片的）左右三块宽、上下半块的范围里，就整片留下（连同它压着的）。
	// 大片已经认定是一盘，旁边一样大的块是这一盘的；只看单块会把一摞底下压着的扔掉，解法就不知道那摞还要点几下。
	// 12-19 frames-11：盘上剩的一只手套被扔了，槽里的两只手套找不到同类；第二关：左右两摞、上面一列都被扔了。
	if !g.playing {
		ex0, ex1 := x0-3*g.W, x1+g.W+3*g.W
		// 上下只放半块：盘上方多是按钮、标题（12-19 设置按钮差点被当成一块），下方多是收集槽、道具栏（放进来就成了能点的块）。
		ey0, ey1 := y0-g.H/2, y1+g.H+g.H/2
		type span struct{ x0, y0, x1, y1 int }
		spans := map[int]*span{}
		for i, t := range tiles {
			k := find(i)
			if size[k] == 0 || size[k] >= 4 || !t.full { // 范围按整块露着的量：偏出来的框不该把整摞推出界
				continue
			}
			b := t.box
			if sp := spans[k]; sp == nil {
				spans[k] = &span{b[0], b[1], b[0] + b[2], b[1] + b[3]}
			} else {
				sp.x0, sp.y0, sp.x1, sp.y1 = min(sp.x0, b[0]), min(sp.y0, b[1]), max(sp.x1, b[0]+b[2]), max(sp.y1, b[1]+b[3])
			}
		}
		// 单独一块不能和盘最上面一排齐平（盘左上角的设置按钮正好和最上一排一样高，12-19 frames-2）：要低半块以上。
		in := func(k int) bool {
			sp := spans[k]
			if sp == nil || sp.x0 < ex0 || sp.x1 > ex1 || sp.y0 < ey0 || sp.y1 > ey1 {
				return false
			}
			return size[k] > 1 || sp.y0 >= y0+g.H/2
		}
		// 整块露着的留下；露不全的，得被同一片里已经留下的一块压住六分之一以上（真是这一摞底下的，一层层往下找；斜着错开半块的只压住五分之一上下），
		// 不然多半是量偏了的框（不对齐网格的盘上，偏出来的框会当成能点的块，12-19 r2 点错多了）。
		keep := make([]bool, len(tiles))
		for i, t := range tiles {
			keep[i] = in(find(i)) && t.full
		}
		for grew := true; grew; {
			grew = false
			for i := range tiles {
				if keep[i] || !in(find(i)) {
					continue
				}
				a := tiles[i].box
				for j, u := range tiles {
					if !keep[j] || find(j) != find(i) {
						continue
					}
					b := u.box
					ox := min(a[0]+a[2], b[0]+b[2]) - max(a[0], b[0])
					oy := min(a[1]+a[3], b[1]+b[3]) - max(a[1], b[1])
					if ox > 0 && oy > 0 && ox*oy*6 >= a[2]*a[3] {
						keep[i], grew = true, true
						break
					}
				}
			}
		}
		for i, t := range tiles {
			if keep[i] {
				out = append(out, t)
			}
		}
	}
	return out
}

// blkCoveredTC：压着的块，类别把握（tc）不到这么多就不给类别（12-19 第二关：露一点的麦子、牌堆的几层都认成了棉花，在 0.11–0.27；
// 认对的在 0.27 以上，大多 0.5 以上）。
const blkCoveredTC = 0.3

// blkSlotCover：槽里一块的中间和空格子颜色不一样的地方不到这么多（百分之几），就当它不是块。
const blkSlotCover = 30

// blkSlotNear：槽里的块和几类都差不多像（差在这个倍数内）时，按别的线索挑。
const blkSlotNear = 1.15

// blkSlotReps：每类最多拿几块来比。
const blkSlotReps = 8

// blkSlotScore：槽里四边不全的块，量的分至少这么多才算（盘上一般的块在 1.5 上下）。
const blkSlotScore = 1.8

// slotCand：一个可能是收集槽的地方：框，和认出的格子里放着的块（没认出格子时是 nil，用框里的块）。
type slotCand struct {
	box    [4]int
	cells  []*blkOut
	bare   bool // 空的底板：里面什么也没有
	plate  bool // 是底板（框、成对的长横边），不是一排格子、一条边
	joined bool // 底板的边是断开的几段接起来的：要离盘远一些（三分之一块高）
}

// slotCands：收集槽（底下一排放点过的块的格子）可能在哪，按把握从大到小：
//  1. 一排间距一样的格子（至少 5 个），有的空着；
//  2. 一个又宽又矮、装得下一排五到十四块的框（槽的底板）：闭合方框，或者上下两条长横边（左右两头对得上、明暗相反）；
//  3. 只看得到底板的一条长横边（花纹背景上另一条边断断续续）：边的上面紧挨着一排对齐、间距一样的块。
//
// 这里只看形状；是不是离盘里的块够远，等成片、谁压谁都弄完了再拿干净的块判（pickSlot）。
func slotCands(m *rgb, rects []rectSeen, hseg []eseg, tiles []*blkOut, g *blkGeom) []slotCand {
	W, H := g.W, g.H
	empty := make([]bool, len(tiles))
	for i, t := range tiles {
		t.vis = allVis()
		_, empty[i] = plain(m, t)
		t.vis = nil
	}
	var out []slotCand
	// 1. 一排格子：上边对齐、间距一样。每块起头往右串。
	idx := make([]int, len(tiles))
	for i := range idx {
		idx[i] = i
	}
	sort.Slice(idx, func(a, b int) bool {
		ta, tb := tiles[idx[a]].box, tiles[idx[b]].box
		if ta[1] != tb[1] {
			return ta[1] < tb[1]
		}
		return ta[0] < tb[0]
	})
	var rows []slotCand
	for _, i := range idx {
		cur := []int{i}
		for _, j := range idx {
			u := tiles[j].box
			last := tiles[cur[len(cur)-1]].box
			if j == i || abs(u[1]-tiles[i].box[1]) > 2 || u[0] <= last[0] {
				continue
			}
			step := u[0] - last[0]
			if step < W || step > W*8/5 {
				continue
			}
			if len(cur) >= 2 && abs(step-(last[0]-tiles[cur[len(cur)-2]].box[0])) > 2 {
				continue
			}
			cur = append(cur, j)
		}
		ne := 0
		for _, k := range cur {
			if empty[k] {
				ne++
			}
		}
		if len(cur) < 5 || ne == 0 {
			continue
		}
		a, b := tiles[cur[0]].box, tiles[cur[len(cur)-1]].box
		c := slotCand{box: [4]int{a[0], a[1], b[0] + b[2] - a[0], a[3]}, cells: []*blkOut{}}
		for _, k := range cur {
			if !empty[k] {
				c.cells = append(c.cells, tiles[k])
			}
		}
		rows = append(rows, c)
	}
	sort.SliceStable(rows, func(a, b int) bool { return rows[a].box[2] > rows[b].box[2] })
	// 2. 底板。
	var plates [][4]int
	for _, r := range rects {
		if r.w >= 3*r.h && r.h >= H && r.h <= 3*H && r.w >= 5*W && r.w <= 14*W {
			plates = append(plates, [4]int{r.lx, r.ty, r.w, r.h})
		}
	}
	var long []eseg
	whole := map[eseg]bool{}    // 本来就是一整条的（不是接起来的）
	joined := map[[4]int]bool{} // 用接起来的边找到的底板
	for _, e := range hseg {
		whole[e] = true
	}
	// 底板的边上压着一块（飞进槽里的块正好落在上边框上）：边断成两截。两截都够两块长的，隔着不到一块半也接上
	// （接上的另算一条，原来的两截照旧）。
	for _, e := range joinOver(joinSegs(hseg, W/2), 2*W, W*3/2) {
		if e.b-e.a >= 5*W {
			long = append(long, e)
		}
	}
	for i, a := range long {
		for _, b := range long[i+1:] {
			top, bot := a, b
			if top.pos > bot.pos {
				top, bot = bot, top
			}
			d := bot.pos - top.pos
			tol := max(3, (top.b-top.a)/20)
			if top.sign == bot.sign || d < H || d > 3*H || abs(top.a-bot.a) > tol || abs(top.b-bot.b) > tol {
				continue
			}
			// 接起来的边：一排挨着的块的上下边也接得成两条长边。底板得比块高出一截，挑的时候离盘也得远一些。
			if !whole[top] || !whole[bot] {
				if d < H*5/4 {
					continue
				}
				joined[[4]int{max(0, min(top.a, bot.a)-d/2), top.pos, min(m.w, max(top.b, bot.b)+d/2) - max(0, min(top.a, bot.a)-d/2), d}] = true
			}
			// 中间再有一条一样长的横边，是两条分开的横线（表格、分隔线），不是一块底板。
			// 贴着上下边的不算（底板的描边、内框）。
			split := false
			for _, c := range long {
				if c.pos > top.pos+H/4 && c.pos < bot.pos-H/4 && abs(c.a-top.a) <= tol && abs(c.b-top.b) <= tol {
					split = true
				}
			}
			if !split && max(top.b, bot.b)-min(top.a, bot.a) <= 14*W {
				// 横边只到圆角开始的地方：两头各补上圆角（最多半个底板高）。
				x0, x1 := max(0, min(top.a, bot.a)-d/2), min(m.w, max(top.b, bot.b)+d/2)
				plates = append(plates, [4]int{x0, top.pos, x1 - x0, d})
			}
		}
	}
	sort.SliceStable(plates, func(a, b int) bool { return plates[a][2]*plates[a][3] > plates[b][2]*plates[b][3] })
	for _, p := range plates {
		// 底板里得有格子或块（不是一条进度条）。
		k := 0
		for _, t := range tiles {
			if centerIn(t.box, p) {
				k++
			}
		}
		if k == 0 {
			// 空槽：里面一片同一个颜色（还没放块）。是不是在盘外，挑的时候再看。
			if plainBox(m, p) {
				out = append(out, slotCand{box: p, bare: true, plate: true, joined: joined[p]})
			}
			continue
		}
		out = append(out, slotCand{box: p, plate: true, joined: joined[p]})
	}
	out = append(out, rows...)
	// 3. 一条长横边上面一排块（只用本来就是一整条的边：一排块的下边接起来也是一条长边）。
	for _, e := range long {
		if !whole[e] {
			continue
		}
		var row []int
		for i, t := range tiles {
			b := t.box
			if !empty[i] && b[0] >= e.a-2 && b[0]+b[2] <= e.b+2 && b[1]+b[3] <= e.pos && b[1]+b[3] >= e.pos-H/2 {
				row = append(row, i)
			}
		}
		row = uniqBoxes(tiles, row, W, H)
		if len(row) < 2 {
			continue
		}
		sort.Slice(row, func(a, b int) bool { return tiles[row[a]].box[0] < tiles[row[b]].box[0] })
		ok := true
		for k := 1; k < len(row) && ok; k++ {
			a, b := tiles[row[k-1]].box, tiles[row[k]].box
			ok = abs(a[1]-b[1]) <= max(2, H/8) && b[0]-a[0] >= W*4/5 && b[0]-a[0] <= W*8/5
		}
		if !ok {
			continue
		}
		top := tiles[row[0]].box[1]
		pad := e.pos - (top + tiles[row[0]].box[3])
		hh := e.pos - top + pad
		x0, x1 := max(0, e.a-hh/2), min(m.w, e.b+hh/2)
		c := slotCand{box: [4]int{x0, top - pad, x1 - x0, hh}}
		for _, k := range row {
			c.cells = append(c.cells, tiles[k])
		}
		out = append(out, c)
	}
	// 没认出格子的：框里不空的块。
	for i := range out {
		if out[i].cells != nil {
			continue
		}
		var in []int
		for k, t := range tiles {
			if !empty[k] && centerIn(t.box, out[i].box) {
				in = append(in, k)
			}
		}
		in = uniqBoxes(tiles, in, W, H)
		out[i].cells = []*blkOut{}
		for _, k := range in {
			out[i].cells = append(out[i].cells, tiles[k])
		}
	}
	for i := range out {
		out[i].cells = alignRow(out[i].cells, H)
	}
	return out
}

// slotRects：槽里的块画得比盘上的大一圈（放进槽里放大了），按盘上块的大小扫不出来（扫出来的是图案里的小框）。
// 槽框里一排大小一样、上边对齐的闭合方框就是槽里的块。不比盘上的块大出八分之一的不用这个：照常扫。
func slotRects(rects []rectSeen, box [4]int, W, H int) []*blkOut {
	var qs []rectSeen
	for _, q := range rects {
		b := [4]int{q.lx + 1, q.ty + 1, q.w, q.h}
		if !centerIn(b, box) || q.h > box[3] || q.w*5 < q.h*3 || q.h*5 < q.w*3 ||
			q.w*8 <= W*9 || q.w*5 > W*8 || q.h*8 <= H*9 || q.h*5 > H*8 {
			continue
		}
		qs = append(qs, q)
	}
	// 最多的那个大小（差两个像素算一样）。
	bn, bw, bh := 0, 0, 0
	for _, a := range qs {
		n := 0
		for _, b := range qs {
			if abs(a.w-b.w) <= 2 && abs(a.h-b.h) <= 2 {
				n++
			}
		}
		if n > bn || n == bn && a.w*a.h > bw*bh {
			bn, bw, bh = n, a.w, a.h
		}
	}
	if bn == 0 || bw*8 <= W*9 || bh*8 <= H*9 {
		return nil
	}
	var row []rectSeen
	for _, q := range qs {
		if abs(q.w-bw) <= 2 && abs(q.h-bh) <= 2 {
			row = append(row, q)
		}
	}
	sort.Slice(row, func(i, j int) bool {
		if row[i].lx != row[j].lx {
			return row[i].lx < row[j].lx
		}
		return row[i].ty < row[j].ty
	})
	var out []*blkOut
	for _, q := range row {
		if n := len(out); n > 0 && q.lx+1 < out[n-1].box[0]+out[n-1].box[2]*3/4 {
			continue // 同一格量出了两个框
		}
		out = append(out, &blkOut{box: [4]int{q.lx + 1, q.ty + 1, q.w, q.h}, full: true, score: 4})
	}
	out = alignRow(out, bh)
	if alt := slotColumns(qs, bw); len(alt) > len(out) {
		trace("slot rects: %d by size, %d by column", len(out), len(alt))
		return alt
	}
	return out
}

// slotColumns：槽里的块一块挨一块时，相邻两块的边离得近，量出来的框有的是块面、有的连上了旁边那块的边，
// 大小不一，按「最多的那个大小」挑会漏掉几格。改按左边在哪儿分组：左边差不到四分之一块宽的是同一格，
// 每格取最窄的那个框（不连着旁边那块的）。排出来要互不重叠、中心的间距一样（中间可以空整格）。
func slotColumns(qs []rectSeen, bw int) []*blkOut {
	row := append([]rectSeen(nil), qs...)
	sort.Slice(row, func(i, j int) bool { return row[i].lx < row[j].lx })
	var out []*blkOut
	for i := 0; i < len(row); {
		j, k := i, i
		for j < len(row) && row[j].lx-row[i].lx <= bw/4 {
			if row[j].w < row[k].w || row[j].w == row[k].w && row[j].h > row[k].h {
				k = j
			}
			j++
		}
		q := row[k]
		out = append(out, &blkOut{box: [4]int{q.lx + 1, q.ty + 1, q.w, q.h}, full: true, score: 4})
		i = j
	}
	if len(out) < 2 {
		return nil
	}
	// 间距按中心量（框有的连着旁边那块的边，左边不准）。
	cx := func(i int) int { return 2*out[i].box[0] + out[i].box[2] } // 两倍
	pitch := 0
	for i := 1; i < len(out); i++ {
		a, b := out[i-1].box, out[i].box
		if b[0] < a[0]+a[2]-1 {
			return nil
		}
		if d := cx(i) - cx(i-1); pitch == 0 || d < pitch {
			pitch = d
		}
	}
	for i := 1; i < len(out); i++ {
		d := cx(i) - cx(i-1)
		k := (d + pitch/2) / pitch
		if abs(d-k*pitch) > max(6, pitch/10)*k {
			return nil
		}
	}
	return alignRow(out, out[0].box[3])
}

// bigSlotOdd：槽里量出的大框（slotRects）能不能顶掉按盘上块大小扫出来的格子；不能的说为什么（why），
// 或者说大框只是格子的框、只能补没扫出来的格（beside）。
//   - 扫出来的格子里有四边都齐的：槽里的块就是盘上那么大，大框是别的东西拼的；
//   - 大框之间要互不重叠、间距一样（中间可以空几格：飞过去的块还没落下，后面那格先有了）；
//   - 没被大框压着、和大框一样高的扫出来的格子，离大框近过一个大框宽的（大块的槽里，按小块扫出来的多是
//     槽底、木纹，比大框低半块；飞进槽里还没落下的块离得远）：是槽里真有的块，大框是格子的框（beside）。
func bigSlotOdd(big, old []*blkOut) (why string, beside bool) {
	if len(big) == 0 {
		return "", false
	}
	for _, t := range old {
		if t.full {
			return "a full cell was scanned", false
		}
	}
	row := append([]*blkOut(nil), big...)
	sort.Slice(row, func(i, j int) bool { return row[i].box[0] < row[j].box[0] })
	cx := func(i int) int { return 2*row[i].box[0] + row[i].box[2] } // 按中心量（两倍）
	pitch := 0
	for i := 1; i < len(row); i++ {
		a, b := row[i-1].box, row[i].box
		// 槽里的块挨得紧、带厚边的大框互相压几个像素不算重叠（12-19 第二关 l2b-r40：压了几像素，三块大框全被否掉，
		// 槽成了空的，解法一直往里放，放满输了）。
		if b[0] < a[0]+a[2]-1-a[2]/8 {
			return "big boxes overlap", false
		}
		if d := cx(i) - cx(i-1); pitch == 0 || d < pitch {
			pitch = d
		}
	}
	for i := 1; i < len(row); i++ {
		d := cx(i) - cx(i-1)
		k := (d + pitch/2) / pitch
		if abs(d-k*pitch) > max(6, pitch/10)*k {
			return "big boxes not evenly spaced", false
		}
	}
	for _, t := range old {
		hit, near := false, false
		for _, b := range big {
			hit = hit || overlapArea(t.box, b.box) > 0
			near = near || abs((2*t.box[1]+t.box[3])-(2*b.box[1]+b.box[3])) <= b.box[3]/2 &&
				abs((2*t.box[0]+t.box[2])-(2*b.box[0]+b.box[2])) < 2*b.box[2]
		}
		if !hit && near {
			return "", true
		}
	}
	return "", false
}

// uniqBoxes：同一格量出好几个框的，留分高的。
func uniqBoxes(tiles []*blkOut, ids []int, W, H int) []int {
	sort.SliceStable(ids, func(a, b int) bool { return tiles[ids[a]].score > tiles[ids[b]].score })
	var out []int
	for _, i := range ids {
		dup := false
		for _, j := range out {
			dup = dup || overlapArea(tiles[i].box, tiles[j].box)*10 >= W*H*3
		}
		if !dup {
			out = append(out, i)
		}
	}
	return out
}

// alignRow：一排放着：按左右排好，上边和基准对不齐的（量歪了的框、挨着的杂框）去掉。
func alignRow(ts []*blkOut, H int) []*blkOut {
	sort.SliceStable(ts, func(a, b int) bool { return ts[a].box[0] < ts[b].box[0] })
	if len(ts) < 2 {
		return ts
	}
	// 对齐的基准：哪个上边对齐的一组量得最准（分的平方加起来最大：几块量得准的真块胜过一堆勉强的杂框）。
	tol := max(2, H/8)
	my, bw := ts[0].box[1], -1.0
	for _, a := range ts {
		w := 0.0
		for _, t := range ts {
			if abs(t.box[1]-a.box[1]) <= tol {
				w += t.score * t.score
			}
		}
		if w > bw {
			my, bw = a.box[1], w
		}
	}
	out := []*blkOut{}
	for _, t := range ts {
		if abs(t.box[1]-my) <= tol {
			out = append(out, t)
		}
	}
	return out
}

// pickSlot：候选里第一个离盘里的块够远的：中心不在框里的块，没有和框重叠、也没有在框上下八分之一块高之内
// 左右重叠的（盘里的一排上下都紧挨着别的块；道具按钮成不了片，这时已经不在里面了），而且上下至少一边没几块（道具按钮那样的两三个）。
func pickSlot(cands []slotCand, tiles []*blkOut, H int) *slotCand {
	// 盘上一列里相邻两块上下隔多远（中位数；左右差得多一点的不算一列，免得把量了两遍、错开几个像素的框算进来）。
	var dys []float64
	for _, a := range tiles {
		best := 0
		for _, b := range tiles {
			if d := b.box[1] - a.box[1]; d > a.box[3]/2 && abs(b.box[0]-a.box[0]) <= a.box[2]/8 && (best == 0 || d < best) {
				best = d
			}
		}
		if best > 0 {
			dys = append(dys, float64(best))
		}
	}
	rowPitch := 0
	if len(dys) >= 4 {
		rowPitch = int(median(dys) + 0.5)
	}
	for i := range cands {
		bx := cands[i].box
		ok := true
		gap := H / 8
		if cands[i].joined {
			gap = H / 3
		}
		// 压着框的只有一块、四周半块之内没别的块：是正飞进槽里的那块，不算。
		var near []*blkOut
		for _, t := range tiles {
			if centerIn(t.box, bx) {
				continue
			}
			if t.box[0] < bx[0]+bx[2] && t.box[0]+t.box[2] > bx[0] &&
				t.box[1] < bx[1]+bx[3]+gap && t.box[1]+t.box[3] > bx[1]-gap {
				near = append(near, t)
			}
		}
		if len(near) > 0 {
			if u, one := flyingIn(near, tiles, H); one {
				trace("slot cand %v: tile %v over the frame, flying in", bx, u)
			} else {
				ok = false
			}
		}
		// 槽在盘的一边：上面或下面没几块、比另一边少得多（盘里的一排上下都有一片块）。
		up, down := 0, 0
		for _, t := range tiles {
			if centerIn(t.box, bx) || t.box[0] >= bx[0]+bx[2] || t.box[0]+t.box[2] <= bx[0] {
				continue
			}
			if t.box[1]+t.box[3]/2 < bx[1] {
				up++
			} else if t.box[1]+t.box[3]/2 > bx[1]+bx[3] {
				down++
			}
		}
		if cands[i].bare {
			// 空底板得整个在盘外：盘上的块全在它上面（或全在下面），盘至少一片。
			above, below := 0, 0
			for _, t := range tiles {
				if t.box[1]+t.box[3] <= bx[1]+H/8 {
					above++
				} else if t.box[1] >= bx[1]+bx[3]-H/8 {
					below++
				}
			}
			ok = ok && (above == len(tiles) || below == len(tiles)) && len(tiles) >= 6
			up, down = 0, 0
		}
		// 格子里的块大多正对着盘上的一列、上下正好差一排：是盘上的最后一排（缺了几块），不是槽。
		// 只认差一排：槽常放在盘下面两三排远，槽里的块碰巧对着盘上的列，差两三排的不能当盘上的一排（复审 3f64492a）。
		if ok && !cands[i].bare && len(cands[i].cells) > 0 && rowPitch > 0 {
			col := 0
			for _, c := range cands[i].cells {
				for _, t := range tiles {
					if centerIn(t.box, bx) || abs(t.box[0]-c.box[0]) > c.box[2]/4 {
						continue
					}
					d := abs(c.box[1] - t.box[1])
					if k := (d + rowPitch/2) / rowPitch; k == 1 && abs(d-k*rowPitch) <= H/8 {
						col++
						break
					}
				}
			}
			if col*2 > len(cands[i].cells) {
				trace("slot cand %v: %d of %d cells sit in the board's columns", bx, col, len(cands[i].cells))
				ok = false
			}
		}
		trace("slot cand %v cells %d bare %v ok %v up %d down %d", bx, len(cands[i].cells), cands[i].bare, ok, up, down)
		if ok && (min(up, down) < 3 || min(up, down)*3 < max(up, down)) {
			return &cands[i]
		}
	}
	return nil
}

// flyingIn：压着槽框的这些框（同一块量出了好几个，错开几个像素）合起来不过两块半宽、两块高，四周半块高之内
// 没有别的块：是正飞进槽里的一块，不是盘上的一排。
func flyingIn(near, tiles []*blkOut, H int) ([4]int, bool) {
	x0, y0, x1, y1 := near[0].box[0], near[0].box[1], near[0].box[0]+near[0].box[2], near[0].box[1]+near[0].box[3]
	for _, t := range near {
		x0, y0 = min(x0, t.box[0]), min(y0, t.box[1])
		x1, y1 = max(x1, t.box[0]+t.box[2]), max(y1, t.box[1]+t.box[3])
	}
	u := [4]int{x0, y0, x1 - x0, y1 - y0}
	w := near[0].box[2]
	if u[2]*2 > w*5 || u[3] > 2*H {
		return u, false
	}
	grown := [4]int{x0 - H/2, y0 - H/2, u[2] + H, u[3] + H}
	for _, t := range tiles {
		in := false
		for _, n := range near {
			in = in || t == n
		}
		if !in && overlapArea(t.box, grown) > 0 && overlapArea(t.box, u)*2 < t.box[2]*t.box[3] {
			return u, false
		}
	}
	return u, true
}

func allVis() []bool {
	v := make([]bool, blkGrid*blkGrid)
	for i := range v {
		v[i] = true
	}
	return v
}

func centerIn(b, box [4]int) bool {
	cx, cy := b[0]+b[2]/2, b[1]+b[3]/2
	return cx >= box[0] && cx < box[0]+box[2] && cy >= box[1] && cy < box[1]+box[3]
}

func overlapArea(a, b [4]int) int {
	x0, y0, x1, y1, ok := overlap(a, b)
	if !ok {
		return 0
	}
	return (x1 - x0) * (y1 - y0)
}

// dropEmpty：去掉空的框。
func dropEmpty(m *rgb, tiles []*blkOut) []*blkOut {
	var out []*blkOut
	for _, t := range tiles {
		// 露出来的地方只有一个颜色：块面上总有图案露出一点，只有块面的那一小条也认不出类，不要了。
		if _, uniform := plain(m, t); uniform {
			continue
		}
		out = append(out, t)
	}
	return out
}

// plain：框里（去掉边框一圈、只看露着的格子）最多的颜色，和是不是几乎全是这个颜色。
func plain(m *rgb, t *blkOut) ([3]float64, bool) {
	face := faceColor(m, t, t.vis)
	x0, y0, bw, bh := t.box[0], t.box[1], t.box[2], t.box[3]
	in := max(2, min(bw, bh)/6)
	step := max(1, min(bw, bh)/24)
	n, same := 0, 0
	for y := y0 + in; y < y0+bh-in; y += step {
		for x := x0 + in; x < x0+bw-in; x += step {
			if x < 0 || y < 0 || x >= m.w || y >= m.h || !t.vis[((y-y0)*blkGrid/bh)*blkGrid+(x-x0)*blkGrid/bw] {
				continue
			}
			i := (y*m.w + x) * 3
			n++
			if near3(face, [3]float64{float64(m.pix[i]), float64(m.pix[i+1]), float64(m.pix[i+2])}) {
				same++
			}
		}
	}
	return face, n > 0 && same*100 >= n*97
}

// near3：两个颜色只差噪声那么多。
func near3(a, b [3]float64) bool {
	return math.Abs(a[0]-b[0])+math.Abs(a[1]-b[1])+math.Abs(a[2]-b[2]) <= 2*blkNoise
}

// ringColor：框外面紧挨着一圈（隔两三个像素）出现最多的颜色。
func ringColor(m *rgb, b [4]int) [3]float64 {
	var hist [4096]int32
	var sum [4096][3]int32
	add := func(x, y int) {
		if x < 0 || y < 0 || x >= m.w || y >= m.h {
			return
		}
		i := (y*m.w + x) * 3
		r, g, bb := m.pix[i], m.pix[i+1], m.pix[i+2]
		k := int(r>>4)<<8 | int(g>>4)<<4 | int(bb>>4)
		hist[k]++
		sum[k][0] += int32(r)
		sum[k][1] += int32(g)
		sum[k][2] += int32(bb)
	}
	for x := b[0]; x < b[0]+b[2]; x += 2 {
		add(x, b[1]-3)
		add(x, b[1]+b[3]+2)
	}
	for y := b[1]; y < b[1]+b[3]; y += 2 {
		add(b[0]-3, y)
		add(b[0]+b[2]+2, y)
	}
	best, bn := -1, int32(0)
	for k, n := range hist {
		if n > bn {
			best, bn = k, n
		}
	}
	if best < 0 {
		return [3]float64{-999, -999, -999}
	}
	return [3]float64{float64(sum[best][0]) / float64(bn), float64(sum[best][1]) / float64(bn), float64(sum[best][2]) / float64(bn)}
}

// overlap：两块的框重叠的那一片（缩小后的像素）。
func overlap(a, b [4]int) (x0, y0, x1, y1 int, ok bool) {
	x0, y0 = max(a[0], b[0]), max(a[1], b[1])
	x1, y1 = min(a[0]+a[2], b[0]+b[2]), min(a[1]+a[3], b[1]+b[3])
	return x0, y0, x1, y1, x1-x0 >= 2 && y1-y0 >= 2
}

// edgeIn：t 的边框落在另一块的框 [x0,x1)×[y0,y1) 里（往里缩两个像素）的那几段，有几成看得到；第二个值是那几段多长。
func edgeIn(t *blkOut, g *blkGeom, x0, y0, x1, y1 int) (float64, int) {
	lx, ty := t.box[0]-1, t.box[1]-1
	x0, y0, x1, y1 = x0+2, y0+2, x1-2, y1-2
	if x1 <= x0 || y1 <= y0 {
		return 0, 0
	}
	var got float64
	n := 0
	ha, hb := max(x0, lx+g.m), min(x1, lx+g.W-g.m)
	for _, row := range []int{ty, ty + g.H} {
		if row >= y0 && row < y1 && hb > ha {
			got += g.ch.at(row, ha, hb) * float64(hb-ha)
			n += hb - ha
		}
	}
	va, vb := max(y0, ty+g.m), min(y1, ty+g.H-g.m)
	for _, col := range []int{lx, lx + g.W} {
		if col >= x0 && col < x1 && vb > va {
			got += g.cv.at(col, va, vb) * float64(vb-va)
			n += vb - va
		}
	}
	if n == 0 {
		return 0, 0
	}
	return got / float64(n), n
}

// rel：a 压着 b（over）的把握；看边框（geo）和压暗（之后补）。
type rel struct {
	a, b int     // a 在上
	geo  float64 // 边框给的差（0 分不出）
	thin bool    // 只叠了一条细边
	alt  *rel    // 细边时按边框会给的关系（边框一点也看不到是 nil）
}

// layer：每对重叠的块看重叠处谁的边框完整。
func layer(tiles []*blkOut, g *blkGeom) []rel {
	var rels []rel
	for i := range tiles {
		for j := i + 1; j < len(tiles); j++ {
			x0, y0, x1, y1, ok := overlap(tiles[i].box, tiles[j].box)
			if !ok {
				continue
			}
			// 只叠了一条细边（不到八分之一块）：可能是挨着放、框量大了一两个像素，也可能真压着一条边
			// （被压着的块常按露出来的部分量框，量出来和压它的块只叠一两个像素）。边框和「整块露着」在这么窄的地方
			// 都不太可靠，先看明暗；按边框的结果留着，明暗定不了又不是压暗的盘时用（见 order）。
			thin := x1-x0 < max(3, g.W/8) || y1-y0 < max(3, g.H/8)
			bi, bj := tiles[i].box, tiles[j].box
			ci, ni := edgeIn(tiles[i], g, bj[0], bj[1], bj[0]+bj[2], bj[1]+bj[3])
			cj, nj := edgeIn(tiles[j], g, bi[0], bi[1], bi[0]+bi[2], bi[1]+bi[3])
			if ni+nj == 0 {
				if thin {
					rels = append(rels, rel{a: i, b: j, thin: true})
				}
				continue
			}
			d := ci - cj
			// 整块露着的那块一定在上面。
			if tiles[i].full != tiles[j].full {
				d = 1
				if tiles[j].full {
					d = -1
				}
			}
			e := rel{a: i, b: j, geo: d}
			if d < 0 {
				e = rel{a: j, b: i, geo: -d}
			}
			if thin {
				rels = append(rels, rel{a: i, b: j, thin: true, alt: &e})
			} else {
				rels = append(rels, e)
			}
		}
	}
	return rels
}

// faceColor：框里（去掉边框那一圈）出现最多的颜色。mask 给了只数露出来的格子。
func faceColor(m *rgb, t *blkOut, mask []bool) [3]float64 {
	var hist [4096]int32
	var sum [4096][3]int32
	x0, y0, bw, bh := t.box[0], t.box[1], t.box[2], t.box[3]
	in := max(1, min(bw, bh)/10)
	step := max(1, min(bw, bh)/24)
	for y := y0 + in; y < y0+bh-in; y += step {
		if y < 0 || y >= m.h {
			continue
		}
		for x := x0 + in; x < x0+bw-in; x += step {
			if x < 0 || x >= m.w {
				continue
			}
			if mask != nil {
				gx, gy := (x-x0)*blkGrid/bw, (y-y0)*blkGrid/bh
				if !mask[gy*blkGrid+gx] {
					continue
				}
			}
			i := (y*m.w + x) * 3
			r, gg, b := m.pix[i], m.pix[i+1], m.pix[i+2]
			k := int(r>>4)<<8 | int(gg>>4)<<4 | int(b>>4)
			hist[k]++
			sum[k][0] += int32(r)
			sum[k][1] += int32(gg)
			sum[k][2] += int32(b)
		}
	}
	best := -1
	var bn int32
	for k, n := range hist {
		if n > bn {
			bn, best = n, k
		}
	}
	if best < 0 {
		return [3]float64{}
	}
	return [3]float64{float64(sum[best][0]) / float64(bn), float64(sum[best][1]) / float64(bn), float64(sum[best][2]) / float64(bn)}
}

// ownFace：块面颜色，只数框里不和别的块的框叠着的格子（谁压谁都挡不着它）；这样的格子太少就整块数。
func ownFace(m *rgb, tiles []*blkOut, i int) [3]float64 {
	t := tiles[i]
	var near [][4]int
	for j, o := range tiles {
		if j != i {
			if _, _, _, _, ok := overlap(t.box, o.box); ok {
				near = append(near, o.box)
			}
		}
	}
	if len(near) == 0 {
		return t.face
	}
	mask := make([]bool, blkGrid*blkGrid)
	n := 0
	for gy := 0; gy < blkGrid; gy++ {
		for gx := 0; gx < blkGrid; gx++ {
			x := t.box[0] + (2*gx+1)*t.box[2]/(2*blkGrid)
			y := t.box[1] + (2*gy+1)*t.box[3]/(2*blkGrid)
			mine := true
			for _, o := range near {
				if x >= o[0] && x < o[0]+o[2] && y >= o[1] && y < o[1]+o[3] {
					mine = false
					break
				}
			}
			mask[gy*blkGrid+gx] = mine
			if mine {
				n++
			}
		}
	}
	if n*8 < blkGrid*blkGrid {
		return t.face
	}
	return faceColor(m, t, mask)
}

func brightness(c [3]float64) float64 { return math.Max(c[0], math.Max(c[1], c[2])) }

// order：定下谁压谁。边框分得出来（差够大）的用边框；分不出来的，块面暗的那块在下面。再按「谁压谁」推 z。
func order(tiles []*blkOut, rels []rel, own [][3]float64, early bool) {
	n := len(tiles)
	over := make([][]int, n) // over[i]：i 直接压着的
	// 这一盘压着的块是不是压暗的：边框分得出上下的对里，下面那块（按只属于它自己、谁也挡不着的那部分的颜色）
	// 明显比上面的暗的占得够多。不压暗（或只褪色）的盘，细边上两块一样亮时还按边框定。
	decided, darker := 0, 0
	for _, r := range rels {
		if r.thin || r.geo < 0.25 {
			continue
		}
		decided++
		if ba, bb := brightness(own[r.a]), brightness(own[r.b]); ba-bb >= blkDimStep*ba {
			darker++
		}
	}
	dims := early || darker >= max(3, decided/blkDimShare)
	trace("order: %d of %d stacked pairs dimmed -> dims %v", darker, decided, dims)
	for _, r := range rels {
		if r.thin {
			// 细边：两块明暗分得开就按明暗（暗的在下面）；一样亮时，压暗的盘当挨着，不压暗的盘按边框。
			ba, bb := brightness(tiles[r.a].face), brightness(tiles[r.b].face)
			if math.Abs(ba-bb) < 0.08*math.Max(ba, bb) && !dims {
				// 一对按边框分得出上下的都没有（平铺的盘）：细边也不按边框定，不然整齐的一盘会被拆成两层。
				if r.alt == nil || decided == 0 {
					continue
				}
				r = *r.alt
			}
		}
		a, b := r.a, r.b
		if r.geo < 0.25 {
			ba, bb := brightness(tiles[a].face), brightness(tiles[b].face)
			if math.Abs(ba-bb) < 0.08*math.Max(ba, bb) {
				if r.geo < 0.1 {
					continue // 两样都分不出
				}
			} else if bb > ba {
				a, b = b, a
			}
		}
		over[a] = append(over[a], b)
	}
	// 去环：按 DFS 碰到回头的边就丢掉。
	state := make([]int8, n)
	var dfs func(i int)
	dfs = func(i int) {
		state[i] = 1
		keep := over[i][:0]
		for _, j := range over[i] {
			if state[j] == 1 {
				continue
			}
			if state[j] == 0 {
				dfs(j)
			}
			keep = append(keep, j)
		}
		over[i] = keep
		state[i] = 2
	}
	for i := range tiles {
		if state[i] == 0 {
			dfs(i)
		}
	}
	z := make([]int, n)
	for i := range z {
		z[i] = -1
	}
	var depth func(i int) int
	depth = func(i int) int {
		if z[i] >= 0 {
			return z[i]
		}
		z[i] = 0
		for _, j := range over[i] {
			z[i] = max(z[i], depth(j)+1)
		}
		return z[i]
	}
	covered := make([]bool, n)
	for i := range tiles {
		depth(i)
		for _, j := range over[i] {
			covered[j] = true
		}
	}
	for i, t := range tiles {
		t.Z = z[i]
		t.Top = !covered[i]
		t.Under = append(t.Under, over[i]...)
		sort.Ints(t.Under)
	}
}

// visibility：每块框里有几成没被压着它的块挡住（框出了图的部分也算挡住）。
func visibility(tiles []*blkOut, w, h int) {
	n := len(tiles)
	above := make([][]int, n)
	for i, t := range tiles {
		for _, j := range t.Under {
			above[j] = append(above[j], i)
		}
	}
	// 压着的压着的也挡：沿「谁压谁」往上找所有在上面、和它重叠的。
	for i, t := range tiles {
		seen := map[int]bool{}
		stack := append([]int(nil), above[i]...)
		var tops []*blkOut
		for len(stack) > 0 {
			j := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if seen[j] {
				continue
			}
			seen[j] = true
			if _, _, _, _, ok := overlap(t.box, tiles[j].box); ok {
				tops = append(tops, tiles[j])
			}
			stack = append(stack, above[j]...)
		}
		t.vis = make([]bool, blkGrid*blkGrid)
		k := 0
		for gy := 0; gy < blkGrid; gy++ {
			py := t.box[1] + (2*gy+1)*t.box[3]/(2*blkGrid)
			for gx := 0; gx < blkGrid; gx++ {
				px := t.box[0] + (2*gx+1)*t.box[2]/(2*blkGrid)
				v := px >= 0 && py >= 0 && px < w && py < h
				for _, o := range tops {
					if v && px >= o.box[0] && px < o.box[0]+o.box[2] && py >= o.box[1] && py < o.box[1]+o.box[3] {
						v = false
					}
				}
				t.vis[gy*blkGrid+gx] = v
				if v {
					k++
				}
			}
		}
		t.Vis = float64(k) / float64(blkGrid*blkGrid)
	}
}

// prune：看到的角都落在压着它的块下面——那这几个角不是它的（图案、别的块的边拼出来的），不要这块。
func prune(tiles []*blkOut) []*blkOut {
	above := make([][]*blkOut, len(tiles))
	for i, t := range tiles {
		for _, j := range t.Under {
			above[j] = append(above[j], tiles[i])
		}
	}
	var out []*blkOut
	for i, t := range tiles {
		ok := false
		for k, seen := range t.corn {
			if !seen {
				continue
			}
			cx, cy := t.box[0], t.box[1]
			if k == 1 || k == 3 {
				cx += t.box[2] - 1
			}
			if k >= 2 {
				cy += t.box[3] - 1
			}
			hidden := false
			for _, o := range above[i] {
				// 落在上面那块的框里（边上也算：和上面那块的边重合的角也看不出是谁的）
				if cx >= o.box[0]-1 && cx <= o.box[0]+o.box[2] && cy >= o.box[1]-1 && cy <= o.box[1]+o.box[3] {
					hidden = true
					break
				}
			}
			if !hidden {
				ok = true
				break
			}
		}
		if ok {
			out = append(out, t)
		}
	}
	return out
}

// otsu1：一组数分两档的分界和两档差多开（类间距离 / 类内标准差）。
func otsu1(vals []float64) (cut, sep float64) {
	if len(vals) < 2 {
		return 0, 0
	}
	v := append([]float64(nil), vals...)
	sort.Float64s(v)
	n := float64(len(v))
	var total float64
	for _, x := range v {
		total += x
	}
	best := -1.0
	bi := -1
	var s0, bm0, bm1 float64
	for i := 0; i < len(v)-1; i++ {
		s0 += v[i]
		if v[i+1] == v[i] {
			continue
		}
		n0 := float64(i + 1)
		n1 := n - n0
		m0, m1 := s0/n0, (total-s0)/n1
		if b := n0 * n1 * (m1 - m0) * (m1 - m0); b > best {
			best, bi, bm0, bm1 = b, i, m0, m1
			cut = (v[i] + v[i+1]) / 2
		}
	}
	if bi < 0 {
		return cut, 0
	}
	var q float64
	for _, x := range v[:bi+1] {
		q += (x - bm0) * (x - bm0)
	}
	for _, x := range v[bi+1:] {
		q += (x - bm1) * (x - bm1)
	}
	sd := math.Sqrt(q/n) + 1e-6
	return cut, (bm1 - bm0) / sd
}

// dimming：露出来的块面亮度和同一类里最亮的块面比（有的画风每类块面颜色不同；认不出类的和本局最亮的比），
// 分两档；两档差得够开（类间距离是类内抖动的好几倍、亮度差一成以上）才算有压暗，暗的那档 dim。
func dimming(tiles []*blkOut) {
	var ref float64
	byType := map[string]float64{}
	for _, t := range tiles {
		b := brightness(t.face)
		ref = math.Max(ref, b)
		if t.Type != nil {
			byType[*t.Type] = math.Max(byType[*t.Type], b)
		}
	}
	if ref <= 0 {
		return
	}
	vals := make([]float64, len(tiles))
	for i, t := range tiles {
		r := ref
		if t.Type != nil && byType[*t.Type] > 0 {
			r = byType[*t.Type]
		}
		vals[i] = brightness(t.face) / r
	}
	cut, sep := otsu1(vals)
	if sep < 4 {
		return
	}
	var lo, hi, nl, nh float64
	for _, v := range vals {
		if v < cut {
			lo, nl = lo+v, nl+1
		} else {
			hi, nh = hi+v, nh+1
		}
	}
	if nl == 0 || hi/nh-lo/nl < 0.1 {
		return
	}
	for i, t := range tiles {
		t.Dim = vals[i] < cut
	}
}

const (
	featCells = 8  // 颜色：8×8 格，每格 RGB
	shapeCell = 12 // 形状：12×12 格，每格「和块面不一样」的比例
)

// features：框里去掉边框一圈，颜色按块面亮度归一（压暗了也一样），形状是和块面颜色差得多的地方。
// fmask：哪些格子露着（按 vis）。
func features(m *rgb, t *blkOut, g *blkGeom) {
	bw, bh := t.box[2], t.box[3]
	in := g.m + max(1, min(bw, bh)/12)
	x0, y0 := t.box[0]+in, t.box[1]+in
	iw, ih := bw-2*in, bh-2*in
	if iw < 4 || ih < 4 {
		return
	}
	face := t.face
	fb := math.Max(brightness(face), 16)
	nf := featCells*featCells*3 + shapeCell*shapeCell
	feat := make([]float64, nf)
	cnt := make([]float64, featCells*featCells+shapeCell*shapeCell)
	mask := make([]bool, featCells*featCells+shapeCell*shapeCell)
	for y := 0; y < ih; y++ {
		py := y0 + y
		if py < 0 || py >= m.h {
			continue
		}
		gy := (py - t.box[1]) * blkGrid / bh
		for x := 0; x < iw; x++ {
			px := x0 + x
			if px < 0 || px >= m.w {
				continue
			}
			gx := (px - t.box[0]) * blkGrid / bw
			if !t.vis[gy*blkGrid+gx] {
				continue
			}
			i := (py*m.w + px) * 3
			r, gg, b := float64(m.pix[i]), float64(m.pix[i+1]), float64(m.pix[i+2])
			c := (y*featCells/ih)*featCells + x*featCells/iw
			feat[c*3] += r / fb
			feat[c*3+1] += gg / fb
			feat[c*3+2] += b / fb
			cnt[c]++
			d := (math.Abs(r-face[0]) + math.Abs(gg-face[1]) + math.Abs(b-face[2])) / fb
			sc := (y*shapeCell/ih)*shapeCell + x*shapeCell/iw
			if d > 0.25 {
				feat[featCells*featCells*3+sc]++
			}
			cnt[featCells*featCells+sc]++
		}
	}
	for c := 0; c < featCells*featCells; c++ {
		if cnt[c] > 0 {
			for k := 0; k < 3; k++ {
				feat[c*3+k] /= cnt[c]
			}
			mask[c] = true
		}
	}
	for c := 0; c < shapeCell*shapeCell; c++ {
		if n := cnt[featCells*featCells+c]; n > 0 {
			feat[featCells*featCells*3+c] /= n
			mask[featCells*featCells+c] = true
		}
	}
	t.feat, t.fmask = feat, mask
}

// fdist：两块的颜色距离和形状距离（只比两边都露着的格子）；第三个值：比了几成格子。
func fdist(a, b *blkOut) (dc, ds, frac float64) {
	nc := featCells * featCells
	var n1, n2 float64
	for c := 0; c < nc; c++ {
		if a.fmask[c] && b.fmask[c] {
			dc += math.Abs(a.feat[c*3]-b.feat[c*3]) + math.Abs(a.feat[c*3+1]-b.feat[c*3+1]) + math.Abs(a.feat[c*3+2]-b.feat[c*3+2])
			n1++
		}
	}
	for c := 0; c < shapeCell*shapeCell; c++ {
		if a.fmask[nc+c] && b.fmask[nc+c] {
			ds += math.Abs(a.feat[nc*3+c] - b.feat[nc*3+c])
			n2++
		}
	}
	if n1 == 0 || n2 == 0 {
		return 0, 0, 0
	}
	return dc / n1, ds / n2, n1 / float64(nc)
}

// classify：露得多的块两两比，按距离分布定分界、平均距离聚类；露得少的拿去和各类的样板比。
func classify(m *rgb, tiles, extra []*blkOut, g *blkGeom) {
	for _, t := range tiles {
		features(m, t, g)
	}
	for _, t := range extra {
		features(m, t, g)
	}
	var full []int
	for i, t := range tiles {
		if t.feat != nil && t.Vis >= 0.85 {
			full = append(full, i)
		}
	}
	n := len(full)
	if n == 0 {
		return
	}
	// 颜色、形状各按本图两两距离的中位数归一，加起来。
	dc := make([]float64, n*n)
	ds := make([]float64, n*n)
	var allC, allS []float64
	for i := 0; i < n; i++ {
		for j := i + 1; j < n; j++ {
			c, s, _ := fdist(tiles[full[i]], tiles[full[j]])
			dc[i*n+j], ds[i*n+j] = c, s
			allC, allS = append(allC, c), append(allS, s)
		}
	}
	mc, msh := median(allC)+1e-6, median(allS)+1e-6
	d := make([]float64, n*n)
	var logs []float64
	for i := 0; i < n; i++ {
		for j := i + 1; j < n; j++ {
			v := dc[i*n+j]/mc + ds[i*n+j]/msh
			d[i*n+j], d[j*n+i] = v, v
			logs = append(logs, math.Log(v+1e-3))
		}
	}
	// 分界：两两距离（取对数）分两档；同一类的距离挤在很小的那一头。
	cut := math.Inf(1)
	if len(logs) > 0 {
		c, sep := otsu1(logs)
		trace("classify: %d full tiles, cut %.3f sep %.2f", n, math.Exp(c), sep)
		if sep > 2 {
			cut = math.Exp(c)
		}
	}
	// 平均距离聚类：每次并最近的两类，直到最近的也超过分界。
	agglo := func(cut float64) ([][]int, []bool) {
		members := make([][]int, n)
		for i := range members {
			members[i] = []int{i}
		}
		cd := append([]float64(nil), d...)
		alive := make([]bool, n)
		for i := range alive {
			alive[i] = true
		}
		for {
			bi, bj, bd := -1, -1, math.Inf(1)
			for i := 0; i < n; i++ {
				if !alive[i] {
					continue
				}
				for j := i + 1; j < n; j++ {
					if alive[j] && cd[i*n+j] < bd {
						bi, bj, bd = i, j, cd[i*n+j]
					}
				}
			}
			if bi < 0 || bd > cut {
				break
			}
			ni, nj := float64(len(members[bi])), float64(len(members[bj]))
			for k := 0; k < n; k++ {
				if alive[k] && k != bi && k != bj {
					v := (cd[bi*n+k]*ni + cd[bj*n+k]*nj) / (ni + nj)
					cd[bi*n+k], cd[k*n+bi] = v, v
				}
			}
			members[bi] = append(members[bi], members[bj]...)
			alive[bj] = false
		}
		return members, alive
	}
	members, alive := agglo(cut)
	// 分出来的两档里，大的那档常常是「几块很怪的（没对齐、半块露在外面）和其余所有块」：这时一类就占了大半。
	// 图块游戏里一种图案不会占一半以上：只看分界以下的距离再分一次。
	for round := 0; round < 3 && n >= 10 && !math.IsInf(cut, 1); round++ {
		big := 0
		for i := range members {
			if alive[i] {
				big = max(big, len(members[i]))
			}
		}
		if big*2 <= n {
			break
		}
		var low []float64
		for _, v := range logs {
			if v < math.Log(cut) {
				low = append(low, v)
			}
		}
		if len(low) < 4 {
			break
		}
		c, sep := otsu1(low)
		trace("classify: biggest class %d of %d, cut again %.3f sep %.2f", big, n, math.Exp(c), sep)
		if sep <= 2 {
			break
		}
		cut = math.Exp(c)
		members, alive = agglo(cut)
	}
	type cluster struct {
		ids  []int
		name string
		feat []float64
		mask []bool
	}
	var cls []*cluster
	for i := 0; i < n; i++ {
		if alive[i] {
			ids := make([]int, len(members[i]))
			for k, v := range members[i] {
				ids[k] = full[v]
			}
			cls = append(cls, &cluster{ids: ids})
		}
	}
	sort.SliceStable(cls, func(i, j int) bool {
		if len(cls[i].ids) != len(cls[j].ids) {
			return len(cls[i].ids) > len(cls[j].ids)
		}
		return cls[i].ids[0] < cls[j].ids[0]
	})
	for k, c := range cls {
		c.name = typeName(k)
		// 样板：各格子的平均。
		nf := len(tiles[c.ids[0]].feat)
		c.feat = make([]float64, nf)
		c.mask = make([]bool, len(tiles[c.ids[0]].fmask))
		for i := range c.mask {
			c.mask[i] = true
		}
		for _, id := range c.ids {
			for i, v := range tiles[id].feat {
				c.feat[i] += v / float64(len(c.ids))
			}
		}
	}
	// 每块和各类样板比：最近的那类，把握看最近和第二近差多少。extra 只拿来比，不参加聚类。
	for _, t := range append(append([]*blkOut(nil), tiles...), extra...) {
		if t.feat == nil {
			continue
		}
		best, second := math.Inf(1), math.Inf(1)
		var bc *cluster
		var frac float64
		for _, c := range cls {
			a, b, f := fdist(t, &blkOut{feat: c.feat, fmask: c.mask})
			if f == 0 {
				continue
			}
			v := a/mc + b/msh
			if v < best {
				best, second, bc, frac = v, best, c, f
			} else if v < second {
				second = v
			}
		}
		if bc == nil || frac < 0.25 {
			continue
		}
		name := bc.name
		t.Type = &name
		switch {
		case math.IsInf(second, 1):
			t.TC = 1 / (1 + best)
		default:
			t.TC = (second + 1e-9) / (best + second + 2e-9)
		}
		if !math.IsInf(cut, 1) && best > cut*1.5 {
			t.TC *= 0.5 // 和哪类都不像
		}
		t.TC = math.Min(1, t.TC*math.Min(1, frac/0.6))
	}
}

// repeats：一盘块里图案是成对、成组出现的（相册、头像列表这种同样大小的方框，图案各不相同）。
// 认出类的块里，有一半以上所在的类不止一块才算。
// pairsUp：块隔开摆、大多单摆着时（见 findTilesAt 的 wideSolo）要的更严：至少两种图案，八成以上的块有同种的。
func pairsUp(tiles []*blkOut) bool {
	cnt := map[string]int{}
	for _, t := range tiles {
		if t.Type != nil {
			cnt[*t.Type]++
		}
	}
	k := 0
	for _, t := range tiles {
		if t.Type != nil && cnt[*t.Type] > 1 {
			k++
		}
	}
	trace("pairs up: %d of %d, %d kinds", k, len(tiles), len(cnt))
	return len(cnt) >= 2 && k*10 >= len(tiles)*8
}

func repeats(tiles []*blkOut) bool {
	cnt := map[string]int{}
	n := 0
	for _, t := range tiles {
		if t.Type != nil {
			cnt[*t.Type]++
			n++
		}
	}
	k := 0
	for _, t := range tiles {
		if t.Type != nil && cnt[*t.Type] > 1 {
			k++
		}
	}
	return n > 0 && k*2 >= n
}

func median(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	return s[len(s)/2]
}

// slotBusy：槽里有没有东西。槽框中间那一条（上下各让开三成：槽的边、栏杆）按一块宽（槽高）分成几段，每段里和
// 整条最多的那个颜色（空槽的底色）差得多的点多（见下面），算这段有东西。中间或者左头（槽从左头放起）有一段有东西：
// 槽里有东西（空槽的木纹、光点、虚线到不了三成；只有右头一段的是挨着槽的按钮，12-19 sheep-1219/board 的「+」）。
func slotBusy(m *rgb, box [4]int) bool {
	in := box[3] / 5 // 左右让开槽框的边
	x0, x1 := max(0, box[0]+in), min(m.w, box[0]+box[2]-in)
	y0, y1 := max(0, box[1]+box[3]*3/10), min(m.h, box[1]+box[3]*7/10)
	cw := max(4, box[3])
	if x1-x0 < 2*cw || y1-y0 < 2 {
		return false
	}
	var hist [4096]int
	for y := y0; y < y1; y += 2 {
		for x := x0; x < x1; x += 2 {
			r, g, b := m.at(x, y)
			hist[r>>4<<8|g>>4<<4|b>>4]++
		}
	}
	best := 0
	for k, c := range hist {
		if c > hist[best] {
			best = k
		}
	}
	br, bg, bb := best>>8<<4+8, (best>>4&15)<<4+8, (best&15)<<4+8
	cells := (x1 - x0) / cw
	busy, mid, first := 0, 0, false
	for c := 0; c < cells; c++ {
		far, n := 0, 0
		var fh [4096]int
		top := 0
		for y := y0; y < y1; y += 2 {
			for x := x0 + c*cw; x < x0+(c+1)*cw; x += 2 {
				r, g, b := m.at(x, y)
				n++
				if abs(r-br)+abs(g-bg)+abs(b-bb) > 90 {
					far++
					k := r>>4<<8 | g>>4<<4 | b>>4
					fh[k]++
					top = max(top, fh[k])
				}
			}
		}
		// 差得多的点超过三成、又是五颜六色的（消掉的碎片），或者占了大半（一块放在那里）。只占三四成、多半是一个
		// 颜色的是槽框外面的一截背景、挨着槽的按钮（sheep-1219/board 两头：三成多，一个颜色占五到七成）。
		if far*10 > n*3 && top*5 < far*2 || far*10 > n*6 {
			busy++
			if c > 0 && c < cells-1 {
				mid++
			}
			first = first || c == 0
		}
	}
	trace("slot busy: %d of %d cells (%d not at the ends)", busy, cells, mid)
	return mid > 0 || first
}

// typeName：A…Z，再往后 A1、B1…
func typeName(k int) string {
	s := string(rune('A' + k%26))
	if k >= 26 {
		s += strconv.Itoa(k / 26)
	}
	return s
}

// capOfRow：capOf，竖着的一列先横过来量。
func capOfRow(box [4]int, in []*blkOut, tall bool) int {
	if !tall {
		return capOf(box, in, 0)
	}
	var tr []*blkOut
	for _, t := range in {
		tr = append(tr, &blkOut{box: [4]int{t.box[1], t.box[0], t.box[3], t.box[2]}})
	}
	return capOf([4]int{box[1], box[0], box[3], box[2]}, tr, 0)
}

// mainPart：盘上连成片（缝不到 2/5 块，见 board）最大的那一片。
func mainPart(tiles []*blkOut, g *blkGeom) []*blkOut {
	n := len(tiles)
	parent := make([]int, n)
	for i := range parent {
		parent[i] = i
	}
	var find func(i int) int
	find = func(i int) int {
		for parent[i] != i {
			parent[i] = parent[parent[i]]
			i = parent[i]
		}
		return i
	}
	gapX, gapY := max(2, g.W*2/5), max(2, g.H*2/5)
	if g.wide {
		gapX, gapY = g.W*3/4, g.H*3/4
	}
	for i := range tiles {
		a := tiles[i].box
		for j := i + 1; j < n; j++ {
			b := tiles[j].box
			dx := max(a[0], b[0]) - min(a[0]+a[2], b[0]+b[2])
			dy := max(a[1], b[1]) - min(a[1]+a[3], b[1]+b[3])
			if dx <= gapX && dy < -g.H/2 || dy <= gapY && dx < -g.W/2 || dx < 0 && dy < 0 {
				parent[find(i)] = find(j)
			}
		}
	}
	size := map[int]int{}
	big := -1
	for i := range tiles {
		r := find(i)
		size[r]++
		if big < 0 || size[r] > size[big] || size[r] == size[big] && r < big {
			big = r
		}
	}
	var out []*blkOut
	for i, t := range tiles {
		if find(i) == big {
			out = append(out, t)
		}
	}
	return out
}

// slotRow：没认出槽框时，按「盘外一排块」认槽：盘的范围外面（上下左右都行）、和盘上的块一样大或者成比例放大缩小、
// 长宽比一样的闭合方框，排成一行（或一列）、大小一样、间距一样（中间可以空整格），至少两块。
// 槽的底板、框只当证据：套着这一排的候选框（slotCands）拿来量格数；没有就不说格数。
func slotRow(rects []rectSeen, scanned, board []*blkOut, cands []slotCand, W, H int) (*blkSlot, []*blkOut) {
	if len(board) == 0 {
		return nil, nil
	}
	bx0, by0, bx1, by1 := math.MaxInt, math.MaxInt, math.MinInt, math.MinInt
	for _, t := range board {
		bx0, by0 = min(bx0, t.box[0]), min(by0, t.box[1])
		bx1, by1 = max(bx1, t.box[0]+t.box[2]), max(by1, t.box[1]+t.box[3])
	}
	onBoard := map[*blkOut]bool{}
	for _, t := range board {
		onBoard[t] = true
	}
	aspect := float64(H) / float64(W)
	var qs [][4]int
	add := func(b [4]int) {
		if b[2]*10 < W*6 || b[2]*10 > W*16 {
			return
		}
		if a := float64(b[3]) / float64(b[2]); a < aspect*0.85 || a > aspect*1.15 {
			return
		}
		// 离盘的范围至少半块：紧挨着盘边的一列是盘最外一圈没连上的块。
		gap := min(W, H) / 2
		if !(b[1] >= by1+gap || b[1]+b[3] <= by0-gap || b[0] >= bx1+gap || b[0]+b[2] <= bx0-gap) {
			return
		}
		for _, t := range board {
			if overlapArea(t.box, b) > 0 {
				return
			}
		}
		for _, q := range qs {
			if overlapArea(q, b)*2 > b[2]*b[3] {
				return
			}
		}
		qs = append(qs, b)
	}
	for _, t := range scanned {
		if t.full && !onBoard[t] {
			add(t.box)
		}
	}
	for _, q := range rects {
		add([4]int{q.lx + 1, q.ty + 1, q.w, q.h})
	}
	trace("slot row: board %v, %d boxes outside: %v", [4]int{bx0, by0, bx1, by1}, len(qs), qs[:min(len(qs), 8)])
	// 一排：大小差不到 4%（至少 2 像素）、上边（竖的：左边）差不到十六分之一块。
	type line struct {
		bs   [][4]int
		tall bool
	}
	var best line
	for _, tall := range []bool{false, true} {
		at, along := 1, 0 // 对齐的那条边、排的方向
		if tall {
			at, along = 0, 1
		}
		for _, a := range qs {
			var g [][4]int
			for _, b := range qs {
				if abs(a[2]-b[2]) <= max(2, a[2]/25) && abs(a[3]-b[3]) <= max(2, a[3]/25) && abs(a[at]-b[at]) <= max(2, a[3+at-1]/16) {
					g = append(g, b)
				}
			}
			if len(g) < 1 || len(g) <= len(best.bs) {
				continue
			}
			sort.Slice(g, func(i, j int) bool { return g[i][along] < g[j][along] })
			size := g[0][2+along]
			pitch := math.MaxInt
			ok := true
			for i := 1; i < len(g); i++ {
				d := g[i][along] - g[i-1][along]
				if d < size {
					ok = false // 重叠
				}
				pitch = min(pitch, d)
			}
			if !ok || pitch > size*3/2 {
				continue
			}
			for i := 1; i < len(g) && ok; i++ {
				d := g[i][along] - g[i-1][along]
				k := (d + pitch/2) / pitch
				ok = k <= 6 && abs(d-k*pitch) <= max(3, pitch/12)*k
			}
			if ok {
				best = line{g, tall}
			}
		}
	}
	if len(best.bs) == 0 {
		return nil, nil
	}
	g := best.bs
	box := g[0]
	var in []*blkOut
	for _, b := range g {
		x0, y0 := min(box[0], b[0]), min(box[1], b[1])
		box = [4]int{x0, y0, max(box[0]+box[2], b[0]+b[2]) - x0, max(box[1]+box[3], b[1]+b[3]) - y0}
		in = append(in, &blkOut{box: b, full: true, score: 4})
	}
	slot := &blkSlot{box: box, row: true, tall: best.tall}
	for _, c := range cands {
		if c.box[0] <= box[0] && c.box[1] <= box[1] && c.box[0]+c.box[2] >= box[0]+box[2] && c.box[1]+c.box[3] >= box[1]+box[3] {
			slot.frame = c.box
			slot.box = c.box
			break
		}
	}
	// 只有一块：得有套着它的底板、框作证（不然是盘外的一个图标）。
	if len(in) == 1 && slot.frame == [4]int{} {
		return nil, nil
	}
	trace("slot row %v (tall %v): %d tiles, frame %v", box, best.tall, len(in), slot.frame)
	return slot, in
}

// capOf：槽一共几格，按槽里的块量：块的间距（中心到中心）一格，块离槽框左边多远、右边也留多远，
// 框里这段宽度放得下几格。槽是空的、块的间距对不上、算出来不是整数、比放着的块还少，或者和按分隔线数的
// （lines，slotCap 的结果，0 是没数出来）对不上：给 0（不说）。只有一块时量不出间距，按分隔线数的算。
func capOf(box [4]int, in []*blkOut, lines int) int {
	if len(in) == 0 {
		return 0
	}
	if len(in) == 1 {
		trace("slot cap: one tile, lines say %d", lines)
		return lines
	}
	row := append([]*blkOut(nil), in...)
	sort.Slice(row, func(i, j int) bool { return row[i].box[0] < row[j].box[0] })
	cx := func(i int) float64 { return float64(row[i].box[0]) + float64(row[i].box[2])/2 }
	pitch := math.Inf(1)
	for i := 1; i < len(row); i++ {
		pitch = math.Min(pitch, cx(i)-cx(i-1))
	}
	if pitch < float64(row[0].box[2])*0.8 {
		return 0
	}
	// 中间空着整格的照样算（飞过去的还没落下）：每段都得是整数个间距。
	for i := 1; i < len(row); i++ {
		k := (cx(i) - cx(i-1)) / pitch
		if math.Abs(k-math.Round(k)) > 0.15 {
			trace("slot cap: tiles not evenly spaced")
			return 0
		}
	}
	ws := make([]int, len(row))
	for i, t := range row {
		ws[i] = t.box[2]
	}
	sort.Ints(ws)
	gap := pitch - float64(ws[len(ws)/2])
	margin := float64(row[0].box[0] - box[0]) // 槽框可能只量到第一格里面（负的）：两边一样差，照算
	f := (float64(box[2]) - 2*margin + gap) / pitch
	n := int(math.Round(f))
	trace("slot cap: pitch %.1f gap %.1f margin %.0f -> %.2f cells, lines say %d", pitch, gap, margin, f, lines)
	// 按分隔线数的只数到放着块的那几格（空格子没线）时不算数（12-19 小游戏：槽里 5 块报了 5 格，其实 7 格）。
	if math.Abs(f-float64(n)) > 0.25 || n < len(in) || n > 14 || lines > len(in) && lines != n {
		return 0
	}
	return n
}

// slotCap：槽一共几格。槽里一格一格之间有分隔：格子各自的边框、虚线、竖缝。槽框中间那段高度里，
// 竖着贯穿得多的列算一条分隔线；分隔线之间隔着同一个间距（一格宽）一条接一条，
// 一串分隔线之间有几段就是几格（filled 是槽里放着的块，这几段颜色和空格子不一样也算格）。数不出来给 0。
func slotCap(m *rgb, box [4]int, filled [][4]int, W int, big bool) (int, []bool) {
	// 左右各多看一格宽：槽框可能只量到了圆角里面。
	x0, x1 := max(1, box[0]-W), min(m.w-1, box[0]+box[2]+W)
	y0, y1 := max(0, box[1]+box[3]/4), min(m.h, box[1]+box[3]*3/4)
	if x1-x0 < 3*W || y1-y0 < 4 {
		return 0, nil
	}
	// 每列有几行左右差得多（差 ≥ 48，三个通道加起来）。
	cnt := make([]int, x1-x0)
	for y := y0; y < y1; y++ {
		for x := x0; x < x1; x++ {
			a, b := (y*m.w+x-1)*3, (y*m.w+x+1)*3
			d := abs(int(m.pix[a])-int(m.pix[b])) + abs(int(m.pix[a+1])-int(m.pix[b+1])) + abs(int(m.pix[a+2])-int(m.pix[b+2]))
			if d >= 48 {
				cnt[x-x0]++
			}
		}
	}
	need := (y1 - y0) * 35 / 100
	var lines []int
	for i := 0; i < len(cnt); i++ {
		if cnt[i] < need {
			continue
		}
		// 挨着的几列算一条，取最强的那列。
		j, b := i, i
		for j+1 < len(cnt) && cnt[j+1] >= need {
			j++
			if cnt[j] > cnt[b] {
				b = j
			}
		}
		lines = append(lines, x0+b)
		i = j
	}
	if len(lines) < 3 {
		return 0, nil
	}
	// 间距：在一格宽上下试，哪个间距让最多的线在右边一个间距处还有线（误差放得很紧：
	// 格子自己的宽和格子的间距常常只差几个像素）。
	link := func(p int) (n int) {
		tol := max(2, p/24)
		for i, a := range lines {
			for _, b := range lines[i+1:] {
				if b-a > p+tol {
					break
				}
				if b-a >= p-tol {
					n++
					break
				}
			}
		}
		return n
	}
	bestP, bestN := 0, 0
	for p := W * 9 / 10; p <= W*22/10; p++ {
		if n := link(p); n > bestN {
			bestP, bestN = p, n
		}
	}
	if bestN < 3 {
		return 0, nil
	}
	// 隔一格的线也接得上：间距可能量成了两格，半个间距接得上一半以上就用半个。
	halfP, halfN := 0, 0
	for q := bestP/2 - 2; q <= bestP/2+2; q++ {
		if n := link(q); q >= W*9/10 && n > halfN {
			halfP, halfN = q, n
		}
	}
	if halfN*2 >= bestN {
		bestP = halfP
	}
	// 一串：从一条线起，每次接上离「再隔一个间距」最近的那条（误差内）。
	p, tol := bestP, max(2, bestP/10)
	chainFrom := func(i int, used map[int]bool) []int {
		cur := []int{lines[i]}
		for {
			last, pick, bd := cur[len(cur)-1], -1, tol+1
			for _, c := range lines {
				if d := abs(c - last - p); d < bd && !used[c] {
					pick, bd = c, d
				}
			}
			if pick < 0 {
				return cur
			}
			cur = append(cur, pick)
		}
	}
	longest := func(used map[int]bool) []int {
		var best []int
		for i, c := range lines {
			if used[c] {
				continue
			}
			if cur := chainFrom(i, used); len(cur) > len(best) {
				best = cur
			}
		}
		return best
	}
	chain := longest(nil)
	// 用这一串量出来的平均间距再串一次（试的间距是整数，差一个像素串到头上会断）。
	if len(chain) >= 3 {
		if q := int(math.Round(float64(chain[len(chain)-1]-chain[0]) / float64(len(chain)-1))); q != p {
			p, tol = q, max(2, q/10)
			chain = longest(nil)
		}
	}
	// 每格自己有左右两条边（格子之间留缝）时，左边一串、右边一串错开一点：两串合起来从头到尾才是整排格子。
	used := map[int]bool{}
	for _, c := range chain {
		used[c] = true
	}
	other := longest(used)
	trace("slot lines %v pitch %d chain %v other %v", lines, p, chain, other)
	if len(chain) < 4 {
		return 0, nil
	}
	// 一串线得横跨槽的大半：只在放着的几块上找到的线（块自己的边）数不出格子。
	span := chain[len(chain)-1] - chain[0]
	if len(other) > 0 {
		span = max(chain[len(chain)-1], other[len(other)-1]) - min(chain[0], other[0])
	}
	if span*10 < box[2]*6 || big && span*10 < box[2]*8 {
		return 0, nil // 槽里的块比盘上的大时，块自己的边也串得成线：串到槽的八成宽才算数到了头
	}
	twin := 0
	if len(other) >= max(4, len(chain)-1) {
		if off := ((other[0]-chain[0])%p + p) % p; off >= p/8 && off <= p-p/8 {
			lo, hi := min(chain[0], other[0]), max(chain[len(chain)-1], other[len(other)-1])
			twin = int(math.Round(float64(hi-lo) / float64(p)))
		}
	}
	// 两头和空格子颜色差得多、里面又没放块的一段是挨着槽的按钮，不算格。
	type seg struct {
		c    [3]int
		full bool
	}
	segs := make([]seg, len(chain)-1)
	var rs, gs, bs []int
	for k := range segs {
		a, b := chain[k], chain[k+1]
		for _, t := range filled {
			if cx := t[0] + t[2]/2; cx >= a && cx < b {
				segs[k].full = true
			}
		}
		var sum [3]int
		n := 0
		for y := y0; y < y1; y++ {
			for x := a + (b-a)/4; x < b-(b-a)/4; x++ {
				r, g, bl := m.at(x, y)
				sum[0], sum[1], sum[2] = sum[0]+r, sum[1]+g, sum[2]+bl
				n++
			}
		}
		if n > 0 {
			segs[k].c = [3]int{sum[0] / n, sum[1] / n, sum[2] / n}
		}
		if !segs[k].full {
			rs, gs, bs = append(rs, segs[k].c[0]), append(gs, segs[k].c[1]), append(bs, segs[k].c[2])
		}
	}
	// 槽里的块比盘上的大（slotRects）、串起来的格子又全放着块：这些线是块自己的边，槽还有几格空着看不出来。
	if big && len(rs) == 0 {
		return 0, nil
	}
	lo, hi := 0, len(segs)
	if len(rs) >= 2 {
		mid := func(v []int) int { sort.Ints(v); return v[len(v)/2] }
		ref := [3]int{mid(rs), mid(gs), mid(bs)}
		odd := func(k int) bool {
			c := segs[k].c
			return !segs[k].full && abs(c[0]-ref[0])+abs(c[1]-ref[1])+abs(c[2]-ref[2]) > 90
		}
		// 紧挨着放了块的那格不算按钮（块从一头挨着放，那格多半是没认出来的块）。
		for lo+1 < hi && odd(lo) && !segs[lo+1].full {
			lo++
		}
		for hi-1 > lo && odd(hi-1) && !segs[hi-2].full {
			hi--
		}
	}
	n := hi - lo
	if twin > 0 {
		n = twin
	}
	if n < 3 || n > 14 {
		return 0, nil
	}
	// 块的中间大半和空格子颜色差不多：那块是空格子里的光点、花纹，不是块。
	drop := make([]bool, len(filled))
	if len(rs) >= 2 {
		mid := func(v []int) int { sort.Ints(v); return v[len(v)/2] }
		ref := [3]int{mid(rs), mid(gs), mid(bs)}
		for i, t := range filled {
			diff, n := 0, 0
			for y := t[1] + t[3]/4; y < t[1]+t[3]*3/4; y++ {
				for x := t[0] + t[2]/4; x < t[0]+t[2]*3/4; x++ {
					r, g, bl := m.at(x, y)
					if abs(r-ref[0])+abs(g-ref[1])+abs(bl-ref[2]) > 60 {
						diff++
					}
					n++
				}
			}
			trace("slot tile %v differs %d/%d", t, diff, n)
			drop[i] = diff*100 <= n*blkSlotCover
		}
	}
	return n, drop
}

// slotTypes：槽里的块要和盘上的块同一套字母（模型要拿槽里的去和盘上的凑）。槽里的块常常带闪光、
// 大小和盘上差几个像素，所以不用归类的特征，直接拿块中间那块的像素和盘上各类露全的块（每类最多八块）比：
// 槽里那块的取样窗口挪几个像素找最像的位置，差得最多的一成格子不算（闪光、角标）。
// 挑定了再在原图上整块比一次细处（slotSpike）：只差一个小角标的另一种图案在盘上没露全时，中间那块比不出来。
// lost：隔着空格子、被丢掉的那块却认得出是盘上的哪种：左边几格里的块没量出来（叠着正消掉的块、动画没停），
// 槽里有几块说不准。
func slotTypes(m, full *rgb, s int, box [4]int, slot, board []*blkOut, W int) (out []*blkOut, lost bool) {
	const n = pixN
	samp := func(b [4]int, dx, dy int) []int { return pixSample(m, b, dx, dy) }
	type rep struct {
		name string
		s    []int
		box  [4]int
	}
	byType := map[string][]*blkOut{}
	for _, t := range board {
		if t.Type != nil && t.Top && t.Vis >= 0.85 {
			byType[*t.Type] = append(byType[*t.Type], t)
		}
	}
	var reps []rep
	for name, ts := range byType {
		sort.Slice(ts, func(a, b int) bool { return ts[a].TC > ts[b].TC })
		for _, t := range ts[:min(blkSlotReps, len(ts))] {
			reps = append(reps, rep{name, samp(t.box, 0, 0), t.box})
		}
	}
	if len(reps) == 0 {
		return slot, false
	}
	// 差：差得最多的一成点不算（挡着的一角、槽格子的边），其余平均。
	dist := func(a, b []int) float64 {
		const keep = n * n * 9 / 10
		var top [n*n - keep]int // 差得最多的那几个，从小到大
		sum := 0
		for c := 0; c < n*n; c++ {
			v := abs(a[c*3]-b[c*3]) + abs(a[c*3+1]-b[c*3+1]) + abs(a[c*3+2]-b[c*3+2])
			sum += v
			if v > top[0] {
				i := 0
				for i+1 < len(top) && top[i+1] < v {
					top[i] = top[i+1]
					i++
				}
				top[i] = v
			}
		}
		for _, v := range top {
			sum -= v
		}
		return float64(sum) / float64(keep)
	}
	// 盘上两类之间一般差多少（每类拿第一个代表两两比，取中位数）。
	var first []rep
	seen := map[string]bool{}
	for _, r := range reps {
		if !seen[r.name] {
			seen[r.name] = true
			first = append(first, r)
		}
	}
	var cross []float64
	for i := range first {
		for j := i + 1; j < len(first); j++ {
			cross = append(cross, dist(first[i].s, first[j].s))
		}
	}
	typ := math.Inf(1)
	if len(cross) > 0 {
		typ = median(cross)
	}
	onBoard := map[string]bool{}
	for _, t := range board {
		if t.Type != nil {
			onBoard[*t.Type] = true
		}
	}
	// 归类时归成一类的几块一起比；原来那类是盘上的类、而且和最像的差不多像，就不动。
	groups := map[string][]*blkOut{}
	for _, t := range slot {
		if t.Type != nil {
			groups[*t.Type] = append(groups[*t.Type], t)
		} else {
			groups[fmt.Sprint(t.box)] = []*blkOut{t}
		}
	}
	step := max(1, W/16)
	// 槽里量到的框可能是格子（比块大一圈）：也按缩小几成的框取样。
	// 槽里的块比盘上的大（放大一两成、底下带一截木头底座）时，量到的框高矮不一：也按盘上块的长宽比、从框顶往下截一块取样。
	aspect := float64(reps[0].box[3]) / float64(reps[0].box[2])
	shotBoxes := func(t *blkOut) [][4]int {
		var bs [][4]int
		for _, k := range []int{100, 90, 80, 70} {
			for _, b := range [][4]int{t.box, {t.box[0], t.box[1], t.box[2], int(float64(t.box[2]) * aspect)}} {
				w, h := b[2]*k/100, b[3]*k/100
				b = [4]int{b[0] + (b[2]-w)/2, b[1] + (b[3]-h)/2, w, h}
				for dy := -1; dy <= 1; dy++ {
					for dx := -1; dx <= 1; dx++ {
						bs = append(bs, [4]int{b[0] + dx*step, b[1] + dy*step, b[2], b[3]})
					}
				}
			}
		}
		return bs
	}
	shotOf, distOf := map[*blkOut][]int{}, map[*blkOut][]float64{}
	// 噪声底：一类自己露全的两块之间对齐了整块比的局部差（slotSpike，两块一样大，不用缩放着找）；只有一块的类拿别的类的
	// 中位数。用到才算（槽里的块挑定了哪类才要那类的）。
	floors := map[string]int{}
	floor1 := func(name string) (int, bool) {
		if v, ok := floors[name]; ok {
			return v, v >= 0
		}
		v := -1
		if ts := byType[name]; len(ts) >= 2 {
			v = slotSpike(full, s, ts[0].box, ts[1].box, W, false)
		}
		floors[name] = v
		return v, v >= 0
	}
	floorOf := func(name string) int {
		if v, ok := floor1(name); ok {
			return v
		}
		var v []float64
		for k := range byType {
			if f, ok := floor1(k); ok {
				v = append(v, float64(f))
			}
		}
		if len(v) == 0 {
			return -1
		}
		return int(median(v))
	}
	for _, ts := range groups {
		sum := map[string]float64{}
		for _, t := range ts {
			var shots [][]int
			for _, b := range shotBoxes(t) {
				shots = append(shots, samp(b, 0, 0))
			}
			bestOf := make([]float64, len(reps))
			at := make([]int, len(reps))
			par(len(reps), func(a, b int) {
				for i := a; i < b; i++ {
					bestOf[i] = math.Inf(1)
					for k, s := range shots {
						if d := dist(s, reps[i].s); d < bestOf[i] {
							bestOf[i], at[i] = d, k
						}
					}
				}
			})
			shotOf[t] = make([]int, len(reps))
			distOf[t] = bestOf
			copy(shotOf[t], at)
			best := map[string]float64{}
			for i, r := range reps {
				if d, ok := best[r.name]; !ok || bestOf[i]+1e-9 < d {
					best[r.name] = bestOf[i] + 1e-9
				}
			}
			for k, d := range best {
				sum[k] += d
			}
		}
		b1, b2, name := math.Inf(1), math.Inf(1), ""
		for k, d := range sum {
			if d < b1 || d == b1 && k < name {
				b1, b2, name = d, b1, k
			} else if d < b2 {
				b2 = d
			}
		}
		// 差不多一样像的几类里取盘上块多的（盘上同一图案偶尔被分成一大一小两类，凑对要的是大的那类）。
		for k, d := range sum {
			if d <= b1*blkSlotNear && (len(byType[k]) > len(byType[name]) || len(byType[k]) == len(byType[name]) && sum[k] < sum[name]) {
				name = k
			}
		}
		if ts[0].Type != nil && onBoard[*ts[0].Type] {
			if d, ok := sum[*ts[0].Type]; ok && d <= b1*blkSlotNear {
				name = *ts[0].Type
			}
		}
		// 对不准就不给字母（写「?」）：每块离最像的那类也差得远（和盘上两类之间一般的差比，或者本身就大），
		// 或者第二像的那类也差不多近。槽里那种图案在盘上没露全时根本没有对的参照（盘上那几块都压着、压暗了），
		// 最像的只是凑合像；给错了字母，会去盘上点错的块（12-19 复审）。
		per := sum[name] / float64(len(ts))
		if per > typ*blkSlotFar || per > blkSlotMax || !math.IsInf(b2, 1) && b2 < b1*blkSlotGap {
			trace("slot tiles %d -> ? (%s %.1f each, typical %.1f, next %.1f)", len(ts), name, per, typ, b2/float64(len(ts)))
			name = "?"
		}
		trace("slot tiles %d -> %s %.1f (best %.1f, next %.1f, typical %.1f)", len(ts), name, sum[name], b1, b2, typ)
		tc := 1.0
		if !math.IsInf(b2, 1) {
			tc = b2 / (b1 + b2)
		}
		for _, t := range ts {
			n := name
			if name != "?" {
				// 细处：最像的那类里最像的那块，对齐了整块比（spikeOf），差别集中在一小块上（只差一个小角标的另一种图案，
				// 它在盘上没露全、没有参照）就不给字母。
				var ris []int
				for i, r := range reps {
					if r.name == name {
						ris = append(ris, i)
					}
				}
				sort.Slice(ris, func(a, b int) bool { return distOf[t][ris[a]] < distOf[t][ris[b]] })
				sp := math.MaxInt
				for _, i := range ris[:min(blkSlotSpikeReps, len(ris))] {
					sp = min(sp, slotSpike(full, s, shotBoxes(t)[shotOf[t][i]], reps[i].box, W, true))
				}
				fl := floorOf(name)
				trace("slot tile %v -> %s: spike %d, floor %d", t.box, name, sp, fl)
				if sp > max(fl, 0)*blkSpikeFloor+blkSpikeMin {
					n = "?"
				}
			}
			t.Type, t.TC = &n, tc
		}
	}
	// 槽从左头一块挨一块放：离左头、离前一块隔着空格子的不是放进来的块（槽右头的按钮、装饰）。
	end := box[0]
	for _, t := range slot {
		if t.box[0]-end > W*3/2 {
			trace("slot tile %v: gap %d from the left run", t.box, t.box[0]-end)
			lost = t.Type != nil && *t.Type != "?"
			break
		}
		out = append(out, t)
		end = t.box[0] + t.box[2]
	}
	return out, lost
}

// slotSpike：（在原图上比，缩小的图上看不出小角标）a 的框挪几个像素（scale：也缩放几成），找和 b 整块取样（pixWide）最像的位置，
// 在那里两份取样集中在一小块上的差（spikeOf）。a、b 是缩小 s 倍的图上的框。
func slotSpike(full *rgb, s int, a, b [4]int, W int, scale bool) int {
	a = [4]int{a[0] * s, a[1] * s, a[2] * s, a[3] * s}
	b = [4]int{b[0] * s, b[1] * s, b[2] * s, b[3] * s}
	// 找位置时每点只取一个像素（快）；找到了再按 pixWide 取样比。
	const n = pixWideN
	lo, hi := pixWideLo, 100-pixWideLo
	quick := func(c [4]int, out []uint8) []uint8 {
		out = out[:0]
		for j := 0; j < n; j++ {
			y := min(max(c[1]+c[3]*(lo+(hi-lo)*j/(n-1))/100, 0), full.h-1)
			for i := 0; i < n; i++ {
				x := min(max(c[0]+c[2]*(lo+(hi-lo)*i/(n-1))/100, 0), full.w-1)
				q := (y*full.w + x) * 3
				out = append(out, full.pix[q], full.pix[q+1], full.pix[q+2])
			}
		}
		return out
	}
	ref := quick(b, make([]uint8, 0, n*n*3))
	buf := make([]uint8, 0, n*n*3)
	d := func(c [4]int) int {
		buf = quick(c, buf)
		v := 0
		for i := range buf {
			v += abs(int(buf[i]) - int(ref[i]))
		}
		return v
	}
	R := max(1, W*s/8)
	type fit struct {
		k, d int
		b    [4]int
	}
	var fits []fit
	k0, k1 := 100, 100
	if scale {
		k0, k1 = 70, 110
	}
	for k := k0; k <= k1; k += 4 {
		w, h := a[2]*k/100, a[3]*k/100
		c := [4]int{a[0] + (a[2]-w)/2, a[1] + (a[3]-h)/2, w, h}
		bd := d(c)
		x0, y0 := c[0], c[1]
		for st := max(1, R/2); ; st /= 2 {
			for moved := true; moved; {
				moved = false
				for _, q := range [8][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {1, -1}, {-1, 1}, {-1, -1}} {
					e := [4]int{c[0] + q[0]*st, c[1] + q[1]*st, w, h}
					if abs(e[0]-x0) > R || abs(e[1]-y0) > R {
						continue
					}
					if v := d(e); v < bd {
						c, bd, moved = e, v, true
					}
				}
			}
			if st == 1 {
				break
			}
		}
		fits = append(fits, fit{k, bd, c})
	}
	// 差不多一样像的几个大小里取离量到的框最近的（条纹、格子这种重复的图案挪一截、缩一点也像，框却对不上了）。
	bestD := math.MaxInt
	for _, f := range fits {
		bestD = min(bestD, f.d)
	}
	bestB, near := a, math.MaxInt
	for _, f := range fits {
		if f.d*100 <= bestD*slotFitNear && abs(f.k-100) < near {
			bestB, bestD, near = f.b, f.d, abs(f.k-100)
		}
	}
	// 大小再细找一遍（一个像素一步）。
	for moved := true; moved; {
		moved = false
		for _, q := range [4]int{1, -1, 2, -2} {
			e := [4]int{bestB[0] - q, bestB[1] - q, bestB[2] + 2*q, bestB[3] + 2*q}
			if e[2] < 4 || e[3] < 4 {
				continue
			}
			if v := d(e); v < bestD {
				bestB, bestD, moved = e, v, true
			}
		}
		for _, q := range [4][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}} {
			e := [4]int{bestB[0] + q[0], bestB[1] + q[1], bestB[2], bestB[3]}
			if v := d(e); v < bestD {
				bestB, bestD, moved = e, v, true
			}
		}
	}
	// 逐点的差取 b 挪一两个像素里最小的（细线条的图案差半个像素就差一大片，不算）；最外一圈点不算（选中的块描了边）。
	av := pixWide(full, bestB, 0, 0)
	sh := max(1, b[2]*slotSpikeShift/100)
	var bs [][]int
	for dy := -sh; dy <= sh; dy += sh {
		for dx := -sh; dx <= sh; dx += sh {
			bs = append(bs, pixWide(full, b, dx, dy))
		}
	}
	var dd [n * n]int
	for p := range dd {
		v := math.MaxInt
		for _, bw := range bs {
			c := p * 3
			v = min(v, abs(av[c]-bw[c])+abs(av[c+1]-bw[c+1])+abs(av[c+2]-bw[c+2]))
		}
		dd[p] = v
	}
	// 最外一圈：四边里至少三边大半都差得多，是描了边（选中的块）、不是角标，这一圈不算。
	e := 0
	sides := 0
	for k := 0; k < 4; k++ {
		var v []float64
		for q := 0; q < n; q++ {
			p := [4]int{q, (n-1)*n + q, q * n, q*n + n - 1}[k]
			v = append(v, float64(dd[p]))
		}
		if median(v) > blkSpikeMin {
			sides++
		}
	}
	if sides >= 3 {
		e = 1
	}
	var top [blkSpikeK]int
	for j := e; j+1 < n-e; j++ {
		for i := e; i+1 < n-e; i++ {
			v := min(dd[j*n+i], dd[j*n+i+1], dd[(j+1)*n+i], dd[(j+1)*n+i+1])
			if v > top[0] {
				k := 0
				for k+1 < len(top) && top[k+1] < v {
					top[k] = top[k+1]
					k++
				}
				top[k] = v
			}
		}
	}
	return top[0]
}

// slotSpikeShift：slotSpike 里参照块挪多少（块宽的百分之几）。
const slotSpikeShift = 2

// blkSlotSpikeReps：槽里一块和最像那类比细处时，拿那类最像的几块比（参照块可能正被选中、描了边），取差得最少的。
const blkSlotSpikeReps = 3

// slotFitNear：slotSpike 找大小时，差不到最像的这么多（百分之几）算差不多一样像。
const slotFitNear = 125

// joinSegs：同一行、同一个明暗方向、中间断开不到 gap 的横边接成一条（被栏杆、角标挡断的长边）。
func joinSegs(segs []eseg, gap int) []eseg {
	ss := append([]eseg(nil), segs...)
	sort.Slice(ss, func(i, j int) bool {
		if ss[i].pos != ss[j].pos {
			return ss[i].pos < ss[j].pos
		}
		if ss[i].sign != ss[j].sign {
			return ss[i].sign < ss[j].sign
		}
		return ss[i].a < ss[j].a
	})
	var out []eseg
	for _, e := range ss {
		if n := len(out); n > 0 && out[n-1].pos == e.pos && out[n-1].sign == e.sign && e.a-out[n-1].b <= gap {
			out[n-1].b = max(out[n-1].b, e.b)
			continue
		}
		out = append(out, e)
	}
	return out
}

// joinOver：segs（按 joinSegs 排好序）后面再加上接起来的：同一行、同一明暗方向，两截都至少 minLen 长、
// 隔着不到 gap 的接成一条。
func joinOver(segs []eseg, minLen, gap int) []eseg {
	out := append([]eseg(nil), segs...)
	for i := 1; i < len(segs); i++ {
		a, e := segs[i-1], segs[i]
		if a.pos == e.pos && a.sign == e.sign && e.a > a.b && e.a-a.b <= gap && e.b-e.a >= minLen && a.b-a.a >= minLen {
			out = append(out, eseg{pos: a.pos, a: a.a, b: e.b, sign: a.sign})
		}
	}
	return out
}

// plainBox：框里（去掉四周一成）九成以上的像素和中位颜色差不多：一片纯色的底。
func plainBox(m *rgb, b [4]int) bool {
	x0, x1 := max(0, b[0]+b[2]/10), min(m.w, b[0]+b[2]-b[2]/10)
	y0, y1 := max(0, b[1]+b[3]/5), min(m.h, b[1]+b[3]-b[3]/5)
	if x1-x0 < 4 || y1-y0 < 4 {
		return false
	}
	var rs, gs, bs []int
	for y := y0; y < y1; y += 2 {
		for x := x0; x < x1; x += 2 {
			r, g, bl := m.at(x, y)
			rs, gs, bs = append(rs, r), append(gs, g), append(bs, bl)
		}
	}
	mid := func(v []int) int {
		c := append([]int(nil), v...)
		sort.Ints(c)
		return c[len(c)/2]
	}
	mr, mg, mb := mid(rs), mid(gs), mid(bs)
	n := 0
	for i := range rs {
		if abs(rs[i]-mr)+abs(gs[i]-mg)+abs(bs[i]-mb) <= 40 {
			n++
		}
	}
	return n*10 >= len(rs)*9
}

// pixN：按像素比两块时，块中间（20%–80%）取 pixN×pixN 个点。
const pixN = 12

// pixSample：块中间取样（每点取一小方块的平均：截图压缩过，单个像素噪声大；块大的图细节多，方块跟着大），框挪 dx、dy。
func pixSample(m *rgb, b [4]int, dx, dy int) []int {
	out := make([]int, 0, pixN*pixN*3)
	pixEach(m, b, dx, dy, func(r, g, bl int) { out = append(out, r, g, bl) })
	return out
}

// pixSample8：同 pixSample，写进 out（一个点三个字节）。
func pixSample8(m *rgb, b [4]int, dx, dy int, out []uint8) []uint8 {
	out = out[:0]
	pixEach(m, b, dx, dy, func(r, g, bl int) { out = append(out, uint8(r), uint8(g), uint8(bl)) })
	return out
}

func pixEach(m *rgb, b [4]int, dx, dy int, put func(r, g, b int)) {
	pixEachN(m, b, dx, dy, pixN, 20, 80, put)
}

// pixWideN：比细处（只差一个小角标）时整块取样：块的 pixWideLo%–(100-pixWideLo)%，pixWideN×pixWideN 个点。
const (
	pixWideN  = 20
	pixWideLo = 8
)

// pixWide：同 pixSample，整块取样（见 pixWideN）。
func pixWide(m *rgb, b [4]int, dx, dy int) []int {
	out := make([]int, 0, pixWideN*pixWideN*3)
	pixEachN(m, b, dx, dy, pixWideN, pixWideLo, 100-pixWideLo, func(r, g, bl int) { out = append(out, r, g, bl) })
	return out
}

// spikeOf：两份整块取样（pixWide）逐点的差（三个通道加起来），差别是不是集中在一小块上（一个小角标）：
// 相邻 2×2 个点都差得多才算（图案的轮廓差了零点几个像素，差在一条细线上，不算），取这样的第 blkSpikeK 大的。
// a 是框挪了 dx、dy 取的：挪出 a 自己的框（取样范围）的点不算——那里是框外的东西（邻块的边、阴影），不是图案。
func spikeOf(a, b []int, box [4]int, dx, dy int) int {
	const n = pixWideN
	lo, hi := pixWideLo, 100-pixWideLo
	var d [n * n]int
	for j := 0; j < n; j++ {
		y := box[3]*(lo+(hi-lo)*j/(n-1))/100 + dy
		for i := 0; i < n; i++ {
			x := box[2]*(lo+(hi-lo)*i/(n-1))/100 + dx
			if y < box[3]*lo/100 || y > box[3]*hi/100 || x < box[2]*lo/100 || x > box[2]*hi/100 {
				continue
			}
			c := (j*n + i) * 3
			d[j*n+i] = abs(a[c]-b[c]) + abs(a[c+1]-b[c+1]) + abs(a[c+2]-b[c+2])
		}
	}
	var top [blkSpikeK]int // 从小到大
	for j := 0; j+1 < n; j++ {
		for i := 0; i+1 < n; i++ {
			v := min(d[j*n+i], d[j*n+i+1], d[(j+1)*n+i], d[(j+1)*n+i+1])
			if v > top[0] {
				k := 0
				for k+1 < len(top) && top[k+1] < v {
					top[k] = top[k+1]
					k++
				}
				top[k] = v
			}
		}
	}
	return top[0]
}

// blkSpikeK：spikeOf 取第几大（一个点的差可能是压缩的噪声）。
const blkSpikeK = 2

// pixEachN：块的 lo%–hi% 里取 n×n 个点，每点取一小方块的平均，框挪 dx、dy。
func pixEachN(m *rgb, b [4]int, dx, dy, n, lo, hi int, put func(r, g, b int)) {
	k := max(2, b[2]/32)
	for j := 0; j < n; j++ {
		y := b[1] + dy + b[3]*(lo+(hi-lo)*j/(n-1))/100
		for i := 0; i < n; i++ {
			x := b[0] + dx + b[2]*(lo+(hi-lo)*i/(n-1))/100
			x, y := min(max(x, 0), m.w-k), min(max(y, 0), m.h-k)
			var r, g, bl int
			for qy := 0; qy < k; qy++ {
				for qx := 0; qx < k; qx++ {
					a, b, c := m.at(x+qx, y+qy)
					r, g, bl = r+a, g+b, bl+c
				}
			}
			put(r/(k*k), g/(k*k), bl/(k*k))
		}
	}
}

// mergeSame：（在原图上比：缩小过的图细节糊了）归类分得太细（同一种图案因为框差了几个像素被分成两三类）：每两类拿各自露全、
// 最有把握的两块按像素比（一边挪几个像素找最像的位置），比各类之间一般的差小得多的并成一类。
// 拿不准就不并（拆开只是少凑一对，并错了会去点错的块）：一片里任两类都要近（全连），整块对齐了逐点比也没有集中在
// 一小块上的差别（只差一个小角标的两种图案）。
func mergeSame(m *rgb, s int, tiles []*blkOut, W int) {
	type rep struct {
		box  [4]int
		base []uint8
		at   map[[2]int][]uint8 // 挪过的取样（用到才算；这一类和别的类比完就丢）
		blur [][]uint8          // 类多时粗筛用：粗格子上挪过、糊成 4×4 格的取样
	}
	type cls struct {
		name string
		reps []*rep
	}
	by := map[string][]*blkOut{}
	for _, t := range tiles {
		if t.Type != nil && t.Top && t.Vis >= 0.85 {
			by[*t.Type] = append(by[*t.Type], t)
		}
	}
	samp := func(b [4]int, dx, dy int) []uint8 {
		return pixSample8(m, b, dx, dy, make([]uint8, 0, pixN*pixN*3))
	}
	var cs []*cls
	for name, ts := range by {
		sort.Slice(ts, func(a, b int) bool { return ts[a].TC > ts[b].TC })
		c := &cls{name: name}
		for _, t := range ts[:min(2, len(ts))] {
			b := [4]int{t.box[0] * s, t.box[1] * s, t.box[2] * s, t.box[3] * s}
			c.reps = append(c.reps, &rep{box: b, base: samp(b, 0, 0)})
		}
		cs = append(cs, c)
	}
	sort.Slice(cs, func(a, b int) bool { return cs[a].name < cs[b].name })
	if len(cs) < 3 {
		return
	}
	// 差：取样点平均差多少（三个通道加起来）；已经不比 lim 小就不用往下算了（返回 lim）。
	distLim := func(a, b []uint8, lim float64) float64 {
		k := len(a) / 3
		top := math.MaxInt
		if lim < 1e9 {
			top = int(math.Ceil(lim * float64(k)))
		}
		s := 0
		for i := 0; i < len(a); i += 3 * pixN {
			for q := i; q < i+3*pixN; q++ {
				s += abs(int(a[q]) - int(b[q]))
			}
			if s >= top {
				return lim
			}
		}
		return float64(s) / float64(k)
	}
	shot := func(r *rep, dx, dy int) []uint8 {
		k := [2]int{dx, dy}
		if v, ok := r.at[k]; ok {
			return v
		}
		v := samp(r.box, dx, dy)
		r.at[k] = v
		return v
	}
	// 一边挪着找最像的位置：先大步、再小步往更像的方向走（框量偏了几个像素、半块高的边被挡住时位置会偏）。
	pairRep := func(a, b *rep) (float64, int, int) {
		dx, dy := 0, 0
		best := distLim(a.base, b.base, math.Inf(1))
		for st := max(1, W*s/8); ; st /= 2 {
			for moved := true; moved; {
				moved = false
				for _, q := range [8][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {1, -1}, {-1, 1}, {-1, -1}} {
					x, y := dx+q[0]*st, dy+q[1]*st
					if abs(x) > W*s/4 || abs(y) > W*s/4 {
						continue
					}
					if v := distLim(shot(a, x, y), b.base, best); v < best {
						best, dx, dy, moved = v, x, y, true
					}
				}
			}
			if st == 1 {
				return best, dx, dy
			}
		}
	}
	// 先看平均颜色：差得多的（同一种图案挪一挪平均色变不了多少）不用挪着找，直接按不挪算。
	mean := func(v []uint8) [3]int {
		var c [3]int
		for i := 0; i < len(v); i += 3 {
			c[0], c[1], c[2] = c[0]+int(v[i]), c[1]+int(v[i+1]), c[2]+int(v[i+2])
		}
		k := len(v) / 3
		return [3]int{c[0] / k, c[1] / k, c[2] / k}
	}
	far := func(ra, rb *rep) bool {
		ma, mb := mean(ra.base), mean(rb.base)
		return abs(ma[0]-mb[0])+abs(ma[1]-mb[1])+abs(ma[2]-mb[2]) > blkMergeMean
	}
	// 两类最像的那对代表块，和 a 挪到哪最像。
	type align struct {
		ra, rb *rep
		dx, dy int
	}
	pair := func(a, b *cls) (float64, align) {
		best, al := math.Inf(1), align{}
		for _, ra := range a.reps {
			for _, rb := range b.reps {
				if far(ra, rb) {
					if v := distLim(ra.base, rb.base, best); v < best {
						best, al = v, align{ra, rb, 0, 0}
					}
					continue
				}
				if v, dx, dy := pairRep(ra, rb); v < best {
					best, al = v, align{ra, rb, dx, dy}
				}
			}
		}
		return best, al
	}
	// 细找：挪的范围里先按粗格子都试一遍，再从最像的格子小步走（pairRep 从不挪的地方起步，两块的框各偏一边时会卡住）。
	deepRep := func(a, b *rep) (float64, int, int) {
		R := W * s / 4
		st := max(1, R/2)
		best, dx, dy := distLim(a.base, b.base, math.Inf(1)), 0, 0
		for y := -R; y <= R; y += st {
			for x := -R; x <= R; x += st {
				if v := distLim(samp(a.box, x, y), b.base, best); v < best {
					best, dx, dy = v, x, y
				}
			}
		}
		for st /= 2; st >= 1; st /= 2 {
			for moved := true; moved; {
				moved = false
				for _, q := range [8][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {1, -1}, {-1, 1}, {-1, -1}} {
					x, y := dx+q[0]*st, dy+q[1]*st
					if abs(x) > R || abs(y) > R {
						continue
					}
					if v := distLim(samp(a.box, x, y), b.base, best); v < best {
						best, dx, dy, moved = v, x, y, true
					}
				}
			}
		}
		return best, dx, dy
	}
	n := len(cs)
	rows := make([]int, n) // 第 i 类只和后面的类比：长行短行搭着分给并行的各段
	for k := range rows {
		if k%2 == 0 {
			rows[k] = k / 2
		} else {
			rows[k] = n - 1 - k/2
		}
	}
	// need[i]：第 i 类要和后面哪几类细比；typ：拿哪些对的差算一般的差。
	need := make([][]int, n)
	inTyp := map[[2]int]bool{}
	if n <= blkMergeAll {
		for i := 0; i < n; i++ {
			for j := i + 1; j < n; j++ {
				need[i] = append(need[i], j)
				inTyp[[2]int{i, j}] = true
			}
		}
	} else {
		// 类多（两两细比的对数是类数的平方：白底墨字的牌，4K 屏上一盘几百类）：
		// 先粗筛——取样糊成 4×4 格（糊了的差不会比没糊的大）、在粗格子上挪着比，每类只和粗看最近的几类细比；
		// 一般的差拿隔着取的一些对细比来算。
		const g = 3
		const gn = (2*g + 1) * (2*g + 1)
		st := max(1, W*s/(4*g))
		blur := func(v []uint8) []uint8 {
			var acc [4 * 4 * 3]int
			for y := 0; y < pixN; y++ {
				for x := 0; x < pixN; x++ {
					c := (y*4/pixN*4 + x*4/pixN) * 3
					i := (y*pixN + x) * 3
					acc[c], acc[c+1], acc[c+2] = acc[c]+int(v[i]), acc[c+1]+int(v[i+1]), acc[c+2]+int(v[i+2])
				}
			}
			out := make([]uint8, len(acc))
			for i, x := range acc {
				out[i] = uint8(x / (pixN * pixN / 16))
			}
			return out
		}
		var reps []*rep
		for _, c := range cs {
			reps = append(reps, c.reps...)
		}
		parBy(len(reps), 8, func(a, b int) {
			buf := make([]uint8, 0, pixN*pixN*3)
			for _, r := range reps[a:b] {
				r.blur = make([][]uint8, gn)
				for j := -g; j <= g; j++ {
					for i := -g; i <= g; i++ {
						buf = pixSample8(m, r.box, i*st, j*st, buf)
						r.blur[(j+g)*(2*g+1)+i+g] = blur(buf)
					}
				}
			}
		})
		bd := func(a, b []uint8, lim int) int {
			s := 0
			for i := 0; i < len(a); i += 12 {
				for q := i; q < i+12; q++ {
					s += abs(int(a[q]) - int(b[q]))
				}
				if s >= lim {
					return lim
				}
			}
			return s
		}
		rough := make([][]int, n)
		for i := range rough {
			rough[i] = make([]int, n)
		}
		parBy(n, 2, func(a, b int) {
			for _, i := range rows[a:b] {
				for j := i + 1; j < n; j++ {
					best := math.MaxInt
					for _, ra := range cs[i].reps {
						for _, rb := range cs[j].reps {
							for _, v := range ra.blur {
								best = bd(v, rb.blur[gn/2], best)
							}
						}
					}
					rough[i][j] = best
				}
			}
		})
		for i := 0; i < n; i++ {
			for j := i + 1; j < n; j++ {
				rough[j][i] = rough[i][j]
			}
		}
		want := map[[2]int]bool{}
		for i := 0; i < n; i++ {
			js := make([]int, 0, n-1)
			for j := 0; j < n; j++ {
				if j != i {
					js = append(js, j)
				}
			}
			sort.Slice(js, func(a, b int) bool {
				if rough[i][js[a]] != rough[i][js[b]] {
					return rough[i][js[a]] < rough[i][js[b]]
				}
				return js[a] < js[b]
			})
			for _, j := range js[:min(blkMergeNearK, len(js))] {
				want[[2]int{min(i, j), max(i, j)}] = true
			}
		}
		np := n * (n - 1) / 2
		for k := 0; k < np; k += max(1, np/blkMergeTyp) {
			// 第 k 对（按 i<j 排的顺序）
			i, rest := 0, k
			for rest >= n-1-i {
				rest -= n - 1 - i
				i++
			}
			p := [2]int{i, i + 1 + rest}
			want[p], inTyp[p] = true, true
		}
		for p := range want {
			need[p[0]] = append(need[p[0]], p[1])
		}
		for i := range need {
			sort.Ints(need[i])
		}
	}
	// 细比：一行（第 i 类和后面的类）只挪第 i 类的代表块，各行分开并行跑，挪过的取样这一行用完就丢。
	d := make([][]float64, n)
	al := make([][]align, n)
	for i := range d {
		d[i] = make([]float64, n)
		al[i] = make([]align, n)
		for j := range d[i] {
			d[i][j] = math.Inf(1)
		}
	}
	// spot[i]：这一类自己两块之间整块取样最多差多少（spikeOf，对齐了再比），当噪声底；只有一块的类没有。
	spot := make([]int, n)
	parBy(n, 2, func(a, b int) {
		for _, i := range rows[a:b] {
			for _, r := range cs[i].reps {
				r.at = map[[2]int][]uint8{}
			}
			for _, j := range need[i] {
				d[i][j], al[i][j] = pair(cs[i], cs[j])
			}
			spot[i] = -1
			if rs := cs[i].reps; len(rs) == 2 {
				_, dx, dy := pairRep(rs[0], rs[1])
				spot[i] = spikeOf(pixWide(m, rs[0].box, dx, dy), pixWide(m, rs[1].box, 0, 0), rs[0].box, dx, dy)
			}
			for _, r := range cs[i].reps {
				r.at = nil
			}
		}
	})
	var all []float64
	for i := 0; i < n; i++ {
		for j := i + 1; j < n; j++ {
			d[j][i] = d[i][j]
			if inTyp[[2]int{i, j}] {
				all = append(all, d[i][j])
			}
		}
	}
	typ := median(all)
	var spots []float64
	for _, v := range spot {
		if v >= 0 {
			spots = append(spots, float64(v))
		}
	}
	// 差别集中在几个点上（只差一个小角标、一个记号）：两类对齐了整块比，逐点的差比两类各自的噪声底大出一截，
	// 就是两种图案，平均差再小也不并。
	odd := map[[2]int]bool{}
	detail := func(i, j int) bool {
		if i > j {
			i, j = j, i
		}
		k := [2]int{i, j}
		if v, ok := odd[k]; ok {
			return v
		}
		e := al[i][j]
		fl := max(spot[i], spot[j])
		if fl < 0 {
			fl = int(median(spots))
		}
		sp := spikeOf(pixWide(m, e.ra.box, e.dx, e.dy), pixWide(m, e.rb.box, 0, 0), e.ra.box, e.dx, e.dy)
		v := sp > fl*blkSpikeFloor+blkSpikeMin
		trace("merge detail %s %s: spike %d, floor %d -> %v", cs[i].name, cs[j].name, sp, fl, v)
		odd[k] = v
		return v
	}
	// 全连：一片里任两类都要比一般的差的 blkMergeFrac 近、细处也没差别，按最近的两片先并；
	// 再看这一片的直径是不是比离外面最近的类近得多（同一种图案的几类彼此像、和别的类都差得远；
	// 图案本来就相近的一盘各类之间都差不多近，不并）。拿不准就不并：拆开只是少凑一对，并错了会去点错的块。
	thr := typ * blkMergeFrac
	// 两类的差按 pairRep 挪着找可能卡在不像的位置（同一种图案的两类彼此差得远、却都和第三类很近）：
	// 要并的两片之间不够近的对再细找一遍（只会更近），不改一般的差。
	deeper := map[[2]int]bool{}
	deep := func(i, k int) {
		i, k = min(i, k), max(i, k)
		if deeper[[2]int{i, k}] {
			return
		}
		deeper[[2]int{i, k}] = true
		for _, ra := range cs[i].reps {
			for _, rb := range cs[k].reps {
				// 平均颜色差得多也找（框偏了一大截，取到的地方不一样）。
				if v, dx, dy := deepRep(ra, rb); v < d[i][k] {
					trace("merge deeper %s %s: %.1f -> %.1f", cs[i].name, cs[k].name, d[i][k], v)
					d[i][k], d[k][i], al[i][k] = v, v, align{ra, rb, dx, dy}
					delete(odd, [2]int{i, k})
				}
			}
		}
	}
	var cand [][2]int
	for i := 0; i < n; i++ {
		for j := i + 1; j < n; j++ {
			if d[i][j] < thr {
				cand = append(cand, [2]int{i, j})
			}
		}
	}
	clus := make([][]int, n) // 按片的编号（片里最先的那类）
	cid := make([]int, n)
	for i := range clus {
		clus[i], cid[i] = []int{i}, i
	}
	for {
		ba, bb, bd := -1, -1, thr
		seen := map[[2]int]bool{}
		for _, p := range cand {
			a, b := min(cid[p[0]], cid[p[1]]), max(cid[p[0]], cid[p[1]])
			if a == b || seen[[2]int{a, b}] {
				continue
			}
			seen[[2]int{a, b}] = true
			hi := 0.0
			for _, i := range clus[a] {
				for _, k := range clus[b] {
					if d[i][k] >= thr {
						deep(i, k)
					}
					hi = math.Max(hi, d[i][k])
				}
			}
			if hi >= bd {
				continue
			}
			bad := false
			for _, i := range clus[a] {
				for _, k := range clus[b] {
					bad = bad || detail(i, k)
				}
			}
			if !bad {
				ba, bb, bd = a, b, hi
			}
		}
		if ba < 0 {
			break
		}
		for _, i := range clus[bb] {
			cid[i] = ba
		}
		clus[ba], clus[bb] = append(clus[ba], clus[bb]...), nil
	}
	root := make([]int, n)
	for i := range root {
		root[i] = i
	}
	find := func(i int) int { return root[i] }
	for _, mem := range clus {
		if len(mem) < 2 {
			continue
		}
		sort.Ints(mem)
		in := map[int]bool{}
		for _, i := range mem {
			in[i] = true
		}
		ext, link := math.Inf(1), 0.0
		for _, i := range mem {
			for k := 0; k < n; k++ {
				if k == i {
					continue
				}
				if in[k] {
					link = math.Max(link, d[i][k])
				} else {
					ext = math.Min(ext, d[i][k])
				}
			}
		}
		ok := link < blkMergeNear*ext
		trace("merge %v: link %.1f, outside %.1f (typical %.1f) ok %v", mem, link, ext, typ, ok)
		if ok {
			for _, i := range mem[1:] {
				root[i] = mem[0]
			}
		}
	}
	rename := map[string]string{}
	for i, c := range cs {
		if r := find(i); r != i {
			rename[c.name] = cs[r].name
		}
	}
	if len(rename) == 0 {
		return
	}
	for _, t := range tiles {
		if t.Type != nil {
			if to, ok := rename[*t.Type]; ok {
				x := to
				t.Type = &x
			}
		}
	}
}

// blkMergeFrac：两类按像素比的差不到各类之间一般的差的这么多，才可能是同一种图案。
const blkMergeFrac = 0.15

// blkSlotFar、blkSlotMax、blkSlotGap：槽里的块按像素比，每块离最像那类的差超过盘上两类之间一般的差的 blkSlotFar 倍、
// 或者超过 blkSlotMax（取样点平均差，三个通道加起来），或者第二像的那类的差不到最像的 blkSlotGap 倍，就不给字母（「?」）。
const (
	blkSlotFar = 0.25
	blkSlotMax = 60
	blkSlotGap = 1.25
)

// blkSpikeMin、blkSpikeFloor：两类对齐了整块比，集中在一小块上的差（spikeOf）超过噪声底（同一类两块之间的）的 blkSpikeFloor 倍
// 再加 blkSpikeMin，就是差在一个小记号上，不是同一种图案。
const (
	blkSpikeMin   = 40
	blkSpikeFloor = 2
)

// blkDimShare：边框分得出上下的对里，下面那块更暗的至少占这么多分之一（也至少三对），才算压暗的盘。
const blkDimShare = 4

// blkDimStep：压暗的盘上，下面那块（露出的部分）至少比上面的暗这么多（褪色的画风只暗一成左右，压暗的暗一半）。
const blkDimStep = 0.2

// blkDimNear：两块的块面颜色差（三个通道加起来）不到这么多算一个颜色。
const blkDimNear = 40

// blkMergeAll：并类时不超过这么多类就两两细比；再多先粗筛，每类只和粗看最近的 blkMergeNearK 类细比，
// 一般的差拿隔着取的 blkMergeTyp 对来算。
const (
	blkMergeAll   = 60
	blkMergeNearK = 8
	blkMergeTyp   = 300
)

// blkMergeMean：两块取样的平均颜色差（三个通道加起来）超过这么多就不是同一种图案，不用挪着细比。
const blkMergeMean = 30

// blkMergeNear：而且不到两类各自离别的类最近的那个差的这么多。
const blkMergeNear = 0.25

// blkOddBg、blkOddPlainBg：dropOdd 里块面和盘外背景色差（三个通道加起来）不到 blkOddBg 算背景；框里几乎一片纯色时
// 不到 blkOddPlainBg 也算（盘底常常比盘外亮一点）。
const (
	blkOddBg      = 12
	blkOddPlainBg = 40
)

// dropOdd：去掉块面是背景色、或者在盘的最外一圈又和哪块都不像的最上层不全的块（见调用处）。
// 背景色：盘外面紧挨着一圈最多的颜色。
func dropOdd(m *rgb, tiles []*blkOut) []*blkOut {
	if len(tiles) == 0 {
		return tiles
	}
	x0, y0, x1, y1 := math.MaxInt, math.MaxInt, 0, 0
	for _, t := range tiles {
		x0, y0 = min(x0, t.box[0]), min(y0, t.box[1])
		x1, y1 = max(x1, t.box[0]+t.box[2]), max(y1, t.box[1]+t.box[3])
	}
	bg := ringColor(m, [4]int{x0 - 4, y0 - 4, x1 - x0 + 8, y1 - y0 + 8})
	dist := func(a, b [3]float64) float64 {
		return math.Abs(a[0]-b[0]) + math.Abs(a[1]-b[1]) + math.Abs(a[2]-b[2])
	}
	// 在盘的最外一圈、块面又和哪块露全的块都不像：是贴着盘的横幅、按钮拼出来的框
	// （只和露全的比：横幅上常常拼出好几个，彼此像，但没几个；露全的块太少时不比）。横幅上别的框（压着的也算）块面和它一个颜色，一起去掉。
	drop := make([]bool, len(tiles))
	var odd [][3]float64
	nFull := 0
	for _, t := range tiles {
		if t.full {
			nFull++
		}
	}
	for i, t := range tiles {
		if !t.Top || t.full {
			continue
		}
		// 拼出来的框里就是背景，差不了几个色阶；深色主题的块面和背景本来就近（差 10–40），差得多一点的只在
		// 框里几乎一片纯色（没有图案：盘底上块和块之间的空位、工具栏的空格子）时才去掉。
		if d := dist(t.face, bg); d <= blkOddBg || d <= blkOddPlainBg && plainBox(m, t.box) {
			trace("odd face %v %v (background %v)", t.box, t.face, bg)
			drop[i] = true
			continue
		}
		edge := t.box[0] == x0 || t.box[1] == y0 || t.box[0]+t.box[2] == x1 || t.box[1]+t.box[3] == y1
		alone := true
		for j, o := range tiles {
			if j != i && o.full && dist(t.face, o.face) <= 60 {
				alone = false
				break
			}
		}
		// 一个颜色的框很多（被压暗的块面都一个颜色）就不是横幅。
		like := 0
		for _, o := range tiles {
			if dist(t.face, o.face) <= 40 {
				like++
			}
		}
		if edge && alone && nFull >= 5 && like <= max(4, len(tiles)/10) {
			trace("odd face %v %v (alone on the edge)", t.box, t.face)
			drop[i] = true
			odd = append(odd, t.face)
		}
	}
	var out []*blkOut
	for i, t := range tiles {
		for _, f := range odd {
			if !drop[i] && !t.full && t.Vis >= 0.2 && dist(t.face, f) <= 40 {
				trace("odd face %v %v (same as one on the edge)", t.box, t.face)
				drop[i] = true
			}
		}
		if !drop[i] {
			out = append(out, t)
		}
	}
	return out
}

// fixFalseTop：没量出谁压着、却不像露在最上面的块，改成压着的。
//   - 块面和被压着的块一个颜色（压暗了的那种），又和露全的块的块面差得远，压着的块也和它一个颜色：
//     是一摞里压在下面、压它的那几块太薄没量出来（侧着立起来的一摞）。
//   - 两块都说自己在最上面、框又叠了一大半：是同一块量了两遍，留四边更全、分更高的那个。
func fixFalseTop(tiles []*blkOut) int {
	dist := func(a, b [3]float64) float64 {
		return math.Abs(a[0]-b[0]) + math.Abs(a[1]-b[1]) + math.Abs(a[2]-b[2])
	}
	med := func(ts []*blkOut) [3]float64 {
		var c [3]float64
		for k := 0; k < 3; k++ {
			v := make([]float64, len(ts))
			for i, t := range ts {
				v[i] = t.face[k]
			}
			c[k] = median(v)
		}
		return c
	}
	var top, low []*blkOut
	for _, t := range tiles {
		switch {
		case t.Top && t.full:
			top = append(top, t)
		case !t.Top:
			low = append(low, t)
		}
	}
	n := 0
	if len(top) >= 5 && len(low) >= 5 {
		ct, cl := med(top), med(low)
		// 压着的块要大多是一个颜色（压暗了的块面），才拿来比。
		same := 0
		for _, t := range low {
			if dist(t.face, cl) <= blkDimNear {
				same++
			}
		}
		if dist(ct, cl) > 2*blkDimNear && same*2 >= len(low) {
			for _, t := range tiles {
				// 压着别的块、又比它们亮的不动：它在上面是量出来的（一摞里的几块一个颜色；露得太少的块面不准，不算）。
				brighter := false
				for _, j := range t.Under {
					u := tiles[j]
					if u.Vis >= 0.3 && t.face[0]+t.face[1]+t.face[2]-(u.face[0]+u.face[1]+u.face[2]) > blkDimNear/2 {
						brighter = true
					}
				}
				if t.Top && !t.full && !brighter && dist(t.face, cl) <= blkDimNear && dist(t.face, ct) > 2*blkDimNear {
					t.Top = false
					n++
				}
			}
		}
	}
	for i, a := range tiles {
		for _, b := range tiles[i+1:] {
			if !a.Top || !b.Top {
				continue
			}
			x0, y0, x1, y1, ok := overlap(a.box, b.box)
			if !ok || (x1-x0)*2 < min(a.box[2], b.box[2]) || (y1-y0)*2 < min(a.box[3], b.box[3]) {
				continue
			}
			lose := b
			if b.full && !a.full || b.full == a.full && b.score > a.score {
				lose = a
			}
			lose.Top = false
			n++
		}
	}
	return n
}

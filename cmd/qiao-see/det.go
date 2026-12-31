package main

import "math"

// 检测：整张图缩到长边不超过 detMax（按 32 取整），模型给每个点「是字」的概率；
// 概率过 detThresh 的点连成块，块里平均概率过 boxThresh 才算一行字，再按块的大小往外扩一圈（模型给的是缩进去的字心）。
// 界面上的字都是横平竖直的，框取外接矩形就行。
const (
	detThresh  = 0.3
	boxThresh  = 0.5
	unclip     = 1.6
	minSide    = 3
	maxBoxes   = 1000
	seedProb   = 0.5 // 没当成字框的小块，最高的概率过这个才给 lone.go 再看
	maxSeeds   = 400
	detDefault = 800 // 12-18：960 → 800 找字框快约三成；没读到的稍多，靠小块重读补回，最后能点准的不少（Mac、ROG 实测）
)

// rect：一个框，图里的像素，左上 (x0, y0)，右下 (x1, y1)（不含）。
type rect struct{ x0, y0, x1, y1 float64 }

func (r rect) w() float64 { return r.x1 - r.x0 }
func (r rect) h() float64 { return r.y1 - r.y0 }

func round32(v int) int {
	r := int(math.Round(float64(v)/32)) * 32
	return max(32, r)
}

// detSize：检测时缩到多大。
func detSize(w, h, limit int) (int, int) {
	ratio := 1.0
	if m := max(w, h); m > limit {
		ratio = float64(limit) / float64(m)
	}
	return round32(int(float64(w) * ratio)), round32(int(float64(h) * ratio))
}

// detect：图里的字框；seeds 是够不上一个字框、又像是有字的小块（见 boxesFromMapAt），给 lone.go 按笔画再找。
func (e *engine) detect(img *rgb) (boxes, seeds []rect, err error) {
	dw, dh := detSize(img.w, img.h, e.detMax)
	return e.detectAt(img, dw, dh)
}

// detectPart：图是整窗（fullW × fullH 像素）里截下的一块时，按整窗检测时的比例缩，和整张检测看到的字一样大。
// 检测模型对字的大小敏感：一块里单独的大字（比如 50 像素高的一个数字）原样送进去常常找不到，整张检测时缩小了反倒找得到。
func (e *engine) detectPart(img *rgb, fullW, fullH int) (boxes, seeds []rect, err error) {
	ratio := 1.0
	if m := max(fullW, fullH); m > e.detMax {
		ratio = float64(e.detMax) / float64(m)
	}
	dw, dh := round32(int(float64(img.w)*ratio)), round32(int(float64(img.h)*ratio))
	return e.detectAt(img, dw, dh)
}

func (e *engine) detectAt(img *rgb, dw, dh int) (boxes, seeds []rect, err error) {
	input := make([]float32, 3*dw*dh)
	planar(img, 0, 0, img.w, img.h, dw, dh, input, dw)
	prob, dims, err := e.det.run(input, []int64{1, 3, int64(dh), int64(dw)})
	if err != nil {
		return nil, nil, err
	}
	mh, mw := int(dims[len(dims)-2]), int(dims[len(dims)-1])
	if mw*mh != len(prob) {
		return nil, nil, errNotMap
	}
	boxes, seeds = boxesFromMapAt(prob, mw, mh, float64(img.w)/float64(mw), float64(img.h)/float64(mh), 0, 0, 0, 0, img.w, img.h)
	return boxes, seeds, nil
}

// detectIn：图是整窗（fullW × fullH 像素）里左上角 (ox, oy) 起截下的一块。照整窗检测的样子取这一块：
// 缩放比例（横竖各按整窗的，不再各自取 32 的倍数）、取样的网格、32 对齐的位置都和整张检测一样，
// 只是只算盖住这一块的那几个 32 格（块外的部分按边上的像素补）。检测模型对这些很敏感：只按比例缩（detectPart）时，
// 横竖比例差了几个百分点、取样错开了零点几个像素，同一个「16」整张找得到、一块里就找不到，「64」只找到「6」（12-19 真机）。
func (e *engine) detectIn(img *rgb, ox, oy, fullW, fullH int) (boxes, seeds []rect, err error) {
	g, ok := partGrid(img, ox, oy, fullW, fullH, e.detMax)
	if !ok {
		return e.detectPart(img, fullW, fullH)
	}
	input := make([]float32, 3*g.w*g.h)
	planarMap(img, 1/g.sx, float64(g.x0)/g.sx-float64(ox), 1/g.sy, float64(g.y0)/g.sy-float64(oy), g.w, g.h, input)
	prob, dims, err := e.det.run(input, []int64{1, 3, int64(g.h), int64(g.w)})
	if err != nil {
		return nil, nil, err
	}
	mh, mw := int(dims[len(dims)-2]), int(dims[len(dims)-1])
	if mw*mh != len(prob) {
		return nil, nil, errNotMap
	}
	kx, ky := float64(g.w)/float64(mw)/g.sx, float64(g.h)/float64(mh)/g.sy
	boxes, seeds = boxesFromMapAt(prob, mw, mh, kx, ky, float64(g.x0)/g.sx, float64(g.y0)/g.sy, ox, oy, img.w, img.h)
	return boxes, seeds, nil
}

// detGrid：一块在整窗检测输入里占的那几个 32 格：左上 (x0, y0)、宽高 w × h（检测输入的像素），整窗的缩放 sx、sy。
type detGrid struct {
	x0, y0, w, h int
	sx, sy       float64
}

// partGrid：盖住这一块（整窗里 (ox, oy) 起、img 那么大）的 32 格；盖不满一格回 false。
func partGrid(img *rgb, ox, oy, fullW, fullH, detMax int) (detGrid, bool) {
	dw, dh := detSize(fullW, fullH, detMax)
	sx, sy := float64(dw)/float64(fullW), float64(dh)/float64(fullH)
	x0 := max(0, int(math.Floor(float64(ox)*sx/32))*32)
	y0 := max(0, int(math.Floor(float64(oy)*sy/32))*32)
	x1 := min(dw, int(math.Ceil(float64(ox+img.w)*sx/32))*32)
	y1 := min(dh, int(math.Ceil(float64(oy+img.h)*sy/32))*32)
	return detGrid{x0, y0, x1 - x0, y1 - y0, sx, sy}, x1-x0 >= 32 && y1-y0 >= 32
}

// planarMap：同 planar，取样位置另给：输出的第 d 个像素取图里 (d + 0.5) × scale + off − 0.5 处（双线性，出了图按边上的像素）。
func planarMap(m *rgb, scaleX, offX, scaleY, offY float64, dw, dh int, dst []float32) {
	plane := dw * dh
	src := func(d int, scale, off float64, n int) (int, int, float32) {
		f := (float64(d)+0.5)*scale + off - 0.5
		f = math.Max(0, math.Min(float64(n-1), f))
		i := int(f)
		return i, min(i+1, n-1), float32(f - float64(i))
	}
	xa := make([]int, dw)
	xb := make([]int, dw)
	xw := make([]float32, dw)
	for dx := 0; dx < dw; dx++ {
		xa[dx], xb[dx], xw[dx] = src(dx, scaleX, offX, m.w)
	}
	for dy := 0; dy < dh; dy++ {
		ya, yb, wy := src(dy, scaleY, offY, m.h)
		ra, rb := ya*m.w*3, yb*m.w*3
		for dx := 0; dx < dw; dx++ {
			a, b := xa[dx]*3, xb[dx]*3
			wx := xw[dx]
			o := dy*dw + dx
			for c := 0; c < 3; c++ {
				top := float32(m.pix[ra+a+c])*(1-wx) + float32(m.pix[ra+b+c])*wx
				bot := float32(m.pix[rb+a+c])*(1-wx) + float32(m.pix[rb+b+c])*wx
				dst[(2-c)*plane+o] = (top*(1-wy)+bot*wy)/127.5 - 1
			}
		}
	}
}

// boxesFromMap：概率图（mw × mh）→ 图里（w × h）的文字框，从上到下、从左到右。
func boxesFromMap(prob []float32, mw, mh, w, h int) []rect {
	boxes, _ := boxesFromMapAt(prob, mw, mh, float64(w)/float64(mw), float64(h)/float64(mh), 0, 0, 0, 0, w, h)
	return boxes
}

// boxesFromMapAt：同 boxesFromMap，概率图上的点 p 在整张图上是 p × k + off（取整），再减去 shift 是这块图里的像素，夹在 w × h 里。
// seeds：没当成字框的块里，最高的概率过 seedProb 的（太细、太小、平均把握不够）：外接框不往外扩，换算方法同上。
// 格子里孤零零的一个数字（尤其「1」）常常就是这样一小块：模型看出来了，可是缩进去的字心只有一两个点宽。
func boxesFromMapAt(prob []float32, mw, mh int, kx, ky, offX, offY float64, shiftX, shiftY, w, h int) (out, seeds []rect) {
	on := make([]bool, mw*mh)
	for i, p := range prob {
		on[i] = p > detThresh
	}
	// 往左上扩一个点（2×2 膨胀）：笔画之间细小的缝连上。
	grown := make([]bool, mw*mh)
	for y := 0; y < mh; y++ {
		for x := 0; x < mw; x++ {
			i := y*mw + x
			grown[i] = on[i] || (x+1 < mw && on[i+1]) || (y+1 < mh && on[i+mw]) || (x+1 < mw && y+1 < mh && on[i+mw+1])
		}
	}
	seen := make([]bool, mw*mh)
	stack := make([]int, 0, 256)
	toImg := func(r rect) rect {
		fx, fy := float64(shiftX), float64(shiftY)
		return rect{
			math.Max(0, math.Round(r.x0*kx+offX)-fx), math.Max(0, math.Round(r.y0*ky+offY)-fy),
			math.Min(float64(w), math.Round(r.x1*kx+offX)-fx), math.Min(float64(h), math.Round(r.y1*ky+offY)-fy),
		}
	}
	for start := 0; start < mw*mh && len(out) < maxBoxes; start++ {
		if !grown[start] || seen[start] {
			continue
		}
		x0, y0, x1, y1 := mw, mh, -1, -1
		top := float32(0)
		stack = append(stack[:0], start)
		seen[start] = true
		for len(stack) > 0 {
			i := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			x, y := i%mw, i/mw
			top = max(top, prob[i])
			x0, y0, x1, y1 = min(x0, x), min(y0, y), max(x1, x), max(y1, y)
			for dy := -1; dy <= 1; dy++ {
				for dx := -1; dx <= 1; dx++ {
					nx, ny := x+dx, y+dy
					if nx < 0 || ny < 0 || nx >= mw || ny >= mh {
						continue
					}
					j := ny*mw + nx
					if grown[j] && !seen[j] {
						seen[j] = true
						stack = append(stack, j)
					}
				}
			}
		}
		bw, bh := float64(x1-x0+1), float64(y1-y0+1)
		seed := func() {
			if top > seedProb && len(seeds) < maxSeeds {
				if r := toImg(rect{float64(x0), float64(y0), float64(x1 + 1), float64(y1 + 1)}); r.w() >= 1 && r.h() >= 1 {
					seeds = append(seeds, r)
				}
			}
		}
		if min(bw, bh) < minSide {
			seed()
			continue
		}
		// 块的外接框里平均概率。
		sum := 0.0
		for y := y0; y <= y1; y++ {
			for x := x0; x <= x1; x++ {
				sum += float64(prob[y*mw+x])
			}
		}
		if sum/(bw*bh) < boxThresh {
			seed()
			continue
		}
		// 往外扩：距离 = 面积 × 系数 ÷ 周长。
		d := bw * bh * unclip / (2 * (bw + bh))
		r := rect{float64(x0) - d, float64(y0) - d, float64(x1+1) + d, float64(y1+1) + d}
		if min(r.w(), r.h()) < minSide+2 {
			seed()
			continue
		}
		if r = toImg(r); r.w() <= 3 || r.h() <= 3 {
			seed()
			continue
		}
		out = append(out, r)
	}
	return out, seeds
}

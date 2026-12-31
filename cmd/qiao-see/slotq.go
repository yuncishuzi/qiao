package main

import (
	"math"
	"sort"
)

// 槽里认不出类别（「?」）的块再看两样：
//  1. 槽里两块以上的「?」彼此很像（同一种图案）：给它们一个盘上没用过的新字母，解法知道它们是同一种，凑到三个就消。
//  2. 盘上被压着（top=false）的块和它很像：归成那块的类名。只比被压块露出来的部分（vis 格子），压暗了的先按块面颜色
//     把亮度对齐。那一类盘上有露全的块（slotTypes 已经拿它们比过、没对上）就不再归过去。
// 拿不准就照旧写「?」：给错了类名，解法会去盘上点错的块。

// slotQ：slot 是 slotTypes 定完类的槽里的块，board 是盘上的块；改 slot 里「?」块的 Type。
func slotQ(m, full *rgb, s int, slot, board []*blkOut, W int) {
	var qs []*blkOut
	for _, t := range slot {
		if t.Type != nil && *t.Type == "?" {
			qs = append(qs, t)
		}
	}
	if len(qs) == 0 {
		return
	}
	q := newSlotQCtx(m, full, s, board, W)
	if q == nil {
		return
	}
	// 1. 「?」两两比，像的连成一组（全连：组里任两块都像，免得 A 像 B、B 像 C 把两种串成一组）。
	groups := q.groups(qs)
	// 2. 每组和盘上被压着的块比。
	used := map[string]bool{}
	topCls := map[string]bool{} // 盘上有露全的块的类：slotTypes 比过了
	for _, t := range board {
		if t.Type != nil {
			used[*t.Type] = true
			if t.Top && t.Vis >= 0.85 {
				topCls[*t.Type] = true
			}
		}
	}
	for _, t := range slot {
		if t.Type != nil {
			used[*t.Type] = true
		}
	}
	var under []*slotQRef
	for _, u := range board {
		if u.Type != nil && !u.Top && u.vis != nil && !topCls[*u.Type] {
			if r := q.underRef(u); r != nil {
				under = append(under, r)
			}
		}
	}
	for _, g := range groups {
		name, tc := q.under(g, under)
		if name == "" && len(g) >= 2 {
			for k := 0; ; k++ {
				if n := typeName(k); !used[n] {
					name, tc = n, 0.5
					break
				}
			}
		}
		if name == "" {
			continue
		}
		used[name] = true
		for _, t := range g {
			n := name
			t.Type, t.TC = &n, tc
		}
	}
}

// slotQCtx：一张图上比槽里的块要用的：盘上块的高宽比、盘上两类之间一般的差、露全的块的块面，槽里各块取样过的几个框（算一次）。
type slotQCtx struct {
	m, full *rgb
	s, W    int
	board   []*blkOut
	floor   int // 细处的噪声底（slotSpike），用到才算；-2 是还没算
	aspect  float64
	typ     float64
	face    [3]float64
	shots   map[*blkOut][][]uint8
}

// newSlotQCtx：盘上露全的块太少（量不出块面、两类之间一般的差）回 nil。
func newSlotQCtx(m, full *rgb, s int, board []*blkOut, W int) *slotQCtx {
	q := &slotQCtx{m: m, full: full, s: s, W: W, board: board, floor: -2,
		aspect: slotAspect(board), typ: slotQTypical(m, board), shots: map[*blkOut][][]uint8{}}
	var ok bool
	if q.face, ok = slotQFace(board); !ok || q.aspect == 0 || q.typ == 0 {
		return nil
	}
	return q
}

// shotsOf：t 的几个取样框（slotQShots）各取一份样；算过的存着。（一共一两毫秒，不并行：开 goroutine 比算还慢。）
func (q *slotQCtx) shotsOf(t *blkOut) [][]uint8 {
	if s, ok := q.shots[t]; ok {
		return s
	}
	bs := slotQShots(t, q.aspect)
	const sz = slotQN * slotQN * 3
	buf := make([]uint8, 0, len(bs)*sz) // 一次分配（每块七十来份取样）
	var s [][]uint8
	for _, b := range bs {
		buf = slotQSample8(q.m, b, buf)
		s = append(s, buf[len(buf)-sz:])
	}
	q.shots[t] = s
	return s
}

// slotQRef：拿来比的一份取样（压暗的已经按块面对齐了亮度），mask 是哪些点能比（nil 都能比）。
type slotQRef struct {
	u    *blkOut
	s    []uint8
	mask []bool
}

// best：t 的几个取样框里和 r 最像的差：先隔几个点粗比、挑出最像的几个框，再按 slotQDist（去掉差得最多的一成）细比。
func (q *slotQCtx) best(t *blkOut, r *slotQRef) float64 {
	shots := q.shotsOf(t)
	const keep, stride = 4, 3
	var top [keep]int
	var topD [keep]int
	for i := range topD {
		topD[i], top[i] = math.MaxInt, -1
	}
	for k, s := range shots {
		d := 0
		for p := 0; p < len(s)/3; p += stride {
			if r.mask == nil || r.mask[p] {
				d += absd8(s[p*3], r.s[p*3]) + absd8(s[p*3+1], r.s[p*3+1]) + absd8(s[p*3+2], r.s[p*3+2])
			}
		}
		for i := 0; i < keep; i++ {
			if d < topD[i] {
				copy(topD[i+1:], topD[i:keep-1])
				copy(top[i+1:], top[i:keep-1])
				topD[i], top[i] = d, k
				break
			}
		}
	}
	best := math.Inf(1)
	for _, k := range top {
		if k >= 0 {
			best = min(best, slotQDist(shots[k], r.s, r.mask))
		}
	}
	return best
}

// slotAspect：盘上块的高宽比（槽里的块放大、底下带底座，按这个比例从框顶往下截一块比）。
func slotAspect(board []*blkOut) float64 {
	for _, t := range board {
		if t.Top && t.box[2] > 0 {
			return float64(t.box[3]) / float64(t.box[2])
		}
	}
	return 0
}

// slotQFace：盘上露全的块的块面颜色（各块的中位数）。
func slotQFace(board []*blkOut) ([3]float64, bool) {
	var v [3][]float64
	for _, t := range board {
		if t.Top && t.Vis >= 0.85 {
			for c := 0; c < 3; c++ {
				v[c] = append(v[c], t.face[c])
			}
		}
	}
	if len(v[0]) == 0 {
		return [3]float64{}, false
	}
	return [3]float64{median(v[0]), median(v[1]), median(v[2])}, true
}

// slotQShots：槽里一块的几个取样框——和 slotTypes 里的一样：量到的框、按盘上块的长宽比从框顶截的一块，
// 各缩小几成（量到的可能是格子的框），再上下左右挪一步。
func slotQShots(t *blkOut, aspect float64) [][4]int {
	step := max(1, t.box[2]/20)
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

// slotQ 取样：块的 slotQLo%–(100-slotQLo)%，slotQN×slotQN 个点（比 pixSample 宽：被压着的块常只露一条边）。
const (
	slotQN  = 16
	slotQLo = 10
)

func slotQSample(m *rgb, b [4]int) []uint8 {
	return slotQSample8(m, b, make([]uint8, 0, slotQN*slotQN*3))
}

// slotQSample8：同 slotQSample，接在 out 后面。
func slotQSample8(m *rgb, b [4]int, out []uint8) []uint8 {
	pixEachN(m, b, 0, 0, slotQN, slotQLo, 100-slotQLo, func(r, g, bl int) { out = append(out, uint8(r), uint8(g), uint8(bl)) })
	return out
}

// slotQMask：被压着的块 u 的取样点哪些露着（按 u.vis 的格子）。
func slotQMask(u *blkOut) []bool {
	mask := make([]bool, slotQN*slotQN)
	for j := 0; j < slotQN; j++ {
		fy := slotQLo + (100-2*slotQLo)*j/(slotQN-1)
		for i := 0; i < slotQN; i++ {
			fx := slotQLo + (100-2*slotQLo)*i/(slotQN-1)
			gx, gy := min(fx*blkGrid/100, blkGrid-1), min(fy*blkGrid/100, blkGrid-1)
			mask[j*slotQN+i] = u.vis[gy*blkGrid+gx]
		}
	}
	return mask
}

// slotQDist：两份取样逐点的差（三个通道加起来），mask 给了只比露着的点；差得最多的一成点不算（闪光、挡着的一角），
// 其余平均——和 slotTypes 的 dist 一样的度量。
func slotQDist(a, b []uint8, mask []bool) float64 {
	n := len(a) / 3
	if mask != nil {
		n = 0
		for _, v := range mask {
			if v {
				n++
			}
		}
	}
	if n == 0 {
		return math.Inf(1)
	}
	// 差得最多的 drop 个从小到大放在 top 里（不排序整份，快）。
	var buf [slotQN*slotQN/10 + 1]int
	drop := n - max(1, n*9/10)
	top := buf[:drop]
	sum := 0
	for p := 0; p < len(a)/3; p++ {
		if mask != nil && !mask[p] {
			continue
		}
		v := absd8(a[p*3], b[p*3]) + absd8(a[p*3+1], b[p*3+1]) + absd8(a[p*3+2], b[p*3+2])
		sum += v
		if drop > 0 && v > top[0] {
			i := 0
			for i+1 < drop && top[i+1] < v {
				top[i] = top[i+1]
				i++
			}
			top[i] = v
		}
	}
	for _, v := range top {
		sum -= v
	}
	return float64(sum) / float64(n-drop)
}

// slotQTypical：盘上两类之间一般差多少（每类拿一块露全的、两两比，取中位数）。下面的差都拿它除：整个画面压暗了
// （槽满了的提示盖着）、截图缩小过，图案的反差跟着变小，同一个门槛才对得上。比不出来回 0。
func slotQTypical(m *rgb, board []*blkOut) float64 {
	var reps [][]uint8
	seen := map[string]bool{}
	for _, t := range board {
		if t.Type != nil && t.Top && t.Vis >= 0.85 && !seen[*t.Type] {
			seen[*t.Type] = true
			reps = append(reps, slotQSample(m, t.box))
		}
	}
	var v []float64
	for i := range reps {
		for j := i + 1; j < len(reps); j++ {
			v = append(v, slotQDist(reps[i], reps[j], nil))
		}
	}
	if len(v) < 3 {
		return 0
	}
	return median(v)
}

// crop：槽里一块按盘上块的长宽比从框顶截的一块（去掉底座）。
func (q *slotQCtx) crop(t *blkOut) [4]int {
	return [4]int{t.box[0], t.box[1], t.box[2], int(float64(t.box[2]) * q.aspect)}
}

// spikeFloor：细处的噪声底——和 slotTypes 一样，盘上同一类露全的两块对齐了整块比的局部差（slotSpike）；
// 取前几类的中位数。量不出来回 0。
func (q *slotQCtx) spikeFloor() int {
	if q.floor > -2 {
		return max(q.floor, 0)
	}
	byType := map[string][]*blkOut{}
	var names []string
	for _, t := range q.board {
		if t.Type != nil && t.Top && t.Vis >= 0.85 {
			if byType[*t.Type] == nil {
				names = append(names, *t.Type)
			}
			byType[*t.Type] = append(byType[*t.Type], t)
		}
	}
	var v []float64
	for _, n := range names {
		if ts := byType[n]; len(ts) >= 2 && len(v) < slotQFloorCls {
			v = append(v, float64(slotSpike(q.full, q.s, ts[0].box, ts[1].box, q.W, false)))
		}
	}
	q.floor = -1
	if len(v) > 0 {
		q.floor = int(median(v))
	}
	return max(q.floor, 0)
}

// spike：槽里两块（各自去掉底座）对齐了整块比，差别集中在一小块上的有多大（slotSpike）。
func (q *slotQCtx) spike(a, b *blkOut) int {
	return slotSpike(q.full, q.s, q.crop(a), q.crop(b), q.W, true)
}

// pair：槽里两块之间的差（和 typ 的比）：b 按长宽比截的那块不动，a 的几个取样框里取最像的；两头各当一次参照，取小的。
func (q *slotQCtx) pair(a, b *blkOut) float64 {
	one := func(a, b *blkOut) float64 {
		ref := &slotQRef{s: slotQSample(q.m, q.crop(b))}
		return q.best(a, ref)
	}
	return min(one(a, b), one(b, a)) / q.typ
}

// groups：「?」块按两两的差分组：差不到 slotQSame 的算同一种；组里任两块都要像。
func (q *slotQCtx) groups(qs []*blkOut) [][]*blkOut {
	n := len(qs)
	d := make([][]float64, n)
	for i := range d {
		d[i] = make([]float64, n)
	}
	for i := 0; i < n; i++ {
		for j := i + 1; j < n; j++ {
			d[i][j] = q.pair(qs[i], qs[j])
			// 粗看像的再比细处（和 slotTypes 同一条）：差别集中在一小块上，是只差一个小角标的另一种图案。
			if d[i][j] <= slotQSame {
				if sp, fl := q.spike(qs[i], qs[j]), q.spikeFloor(); sp > fl*blkSpikeFloor+blkSpikeMin {
					trace("slotq pair %v %v: spike %d, floor %d", qs[i].box, qs[j].box, sp, fl)
					d[i][j] = math.Inf(1)
				}
			}
			d[j][i] = d[i][j]
			trace("slotq pair %v %v: %.2f of typical", qs[i].box, qs[j].box, d[i][j])
		}
	}
	// 从最像的一对起往组里加；一块只进一组。
	type pr struct {
		i, j int
		d    float64
	}
	var prs []pr
	for i := 0; i < n; i++ {
		for j := i + 1; j < n; j++ {
			if d[i][j] <= slotQSame {
				prs = append(prs, pr{i, j, d[i][j]})
			}
		}
	}
	sort.Slice(prs, func(a, b int) bool { return prs[a].d < prs[b].d })
	of := make([]int, n)
	for i := range of {
		of[i] = -1
	}
	var gs [][]int
	fits := func(g []int, k int) bool {
		for _, x := range g {
			if d[x][k] > slotQSame {
				return false
			}
		}
		return true
	}
	for _, p := range prs {
		gi, gj := of[p.i], of[p.j]
		switch {
		case gi < 0 && gj < 0:
			of[p.i], of[p.j] = len(gs), len(gs)
			gs = append(gs, []int{p.i, p.j})
		case gi >= 0 && gj < 0 && fits(gs[gi], p.j):
			of[p.j] = gi
			gs[gi] = append(gs[gi], p.j)
		case gj >= 0 && gi < 0 && fits(gs[gj], p.i):
			of[p.i] = gj
			gs[gj] = append(gs[gj], p.i)
		}
	}
	var out [][]*blkOut
	for _, g := range gs {
		var o []*blkOut
		for _, k := range g {
			o = append(o, qs[k])
		}
		out = append(out, o)
	}
	for i, t := range qs {
		if of[i] < 0 {
			out = append(out, []*blkOut{t})
		}
	}
	return out
}

// underRef：盘上被压着的块 u 的取样：只留露出来的点，亮度按块面对齐到露全的块的块面（压暗是整块按一个比例变暗，
// 颜色不变）。露得太少、块面不是块面的颜色的回 nil。
func (q *slotQCtx) underRef(u *blkOut) *slotQRef {
	mask := slotQMask(u)
	n := 0
	for _, v := range mask {
		if v {
			n++
		}
	}
	if n*100 < len(mask)*slotQMinVis {
		return nil
	}
	// 块面颜色和露全的块的块面不是一个色（只是亮度不同）：露出来的那片是背景、别的块的图案（框推错了），不比。
	lf, lu := q.face[0]+q.face[1]+q.face[2], u.face[0]+u.face[1]+u.face[2]
	if lf < 30 || lu < 10 {
		return nil
	}
	hue := 0.0
	for c := 0; c < 3; c++ {
		hue += math.Abs(q.face[c]/lf - u.face[c]/lu)
	}
	if hue > slotQHue {
		return nil
	}
	g := min(max(lf/lu, 1), slotQMaxGain)
	s := slotQSample(q.m, u.box)
	for i, v := range s {
		s[i] = uint8(min(255, int(float64(v)*g+0.5)))
	}
	return &slotQRef{u: u, s: s, mask: mask}
}

// under：一组「?」块和盘上被压着的块比，每类取最像的那块（组里每块的差取平均）。最像的那类够近、第二像的
// 那类又差得开，才给那类的名字；否则回 ""。
func (q *slotQCtx) under(g []*blkOut, under []*slotQRef) (string, float64) {
	best := map[string]float64{}
	for _, r := range under {
		sum := 0.0
		for _, t := range g {
			sum += q.best(t, r)
		}
		d, u := sum/float64(len(g))/q.typ, r.u
		trace("slotq %v vs under %v %s (vis %.2f, dim %v): %.2f of typical", g[0].box, u.box, *u.Type, u.Vis, u.Dim, d)
		if v, ok := best[*u.Type]; !ok || d < v {
			best[*u.Type] = d
		}
	}
	b1, b2, name := math.Inf(1), math.Inf(1), ""
	for k, d := range best {
		if d < b1 || d == b1 && k < name {
			b1, b2, name = d, b1, k
		} else if d < b2 {
			b2 = d
		}
	}
	if name == "" || b1 > slotQUnderMax || b2 < b1*slotQUnderGap {
		trace("slotq %v: under best %s %.2f, next %.2f -> no", g[0].box, name, b1, b2)
		return "", 0
	}
	trace("slotq %v: under -> %s %.2f, next %.2f", g[0].box, name, b1, b2)
	tc := 1.0
	if !math.IsInf(b2, 1) {
		tc = b2 / (b1 + b2)
	}
	return name, tc
}

// 下面三个门槛从真截图定（slotq_test.go 的 TestSlotQCalibrate，6 张图：亮的、整屏压暗的、缩小一半的；差都是和
// 盘上两类之间一般的差 slotQTypical 的比）：

// slotQSame：槽里两块「?」的差（slotQCtx.pair）不到这么多、细处（spike）也没有集中的差，算同一种图案。槽里同种的两块（12 对）最多差 0.141（压暗的整屏上
// 两只猫头鹰），不同种的（57 对）最少差 0.323（缩小又压暗的牛奶和棉花），取中间。原大的 l2b-r44、r40（槽里的块
// 互相压着）上同种的差 0.12、0.16，不同种的最少 0.41，也在两边。同种的 12 对细处的差 3–33，
// 都在 slotTypes 那条线（噪声底 7–21 的两倍加 40）以下。
const slotQSame = 0.23

// slotQUnderMax：槽里一块和盘上被压着的块（只比露着的部分）的差不到这么多才算同一种。原大的图上同种的（手套、猫头鹰、
// 南瓜猫头鹰，盘上露 0.39–0.78）差 0.09–0.163；最像的那块却是别种的，最少差 0.28（牛奶对一块露 0.28 的）。取中间。
// 缩小一半又压暗的图上，棉花对盘上只露 0.24 的棉花差 0.36，比别种的还远，认不出——宁可留「?」。
const slotQUnderMax = 0.22

// slotQUnderGap：第二像的那类至少差到最像的这么多倍才归。同种的那几例第二像的差到 2.5 倍以上，归错的那几例
// 不到 1.5 倍，取中间。
const slotQUnderGap = 2.0

// slotQFloorCls：量细处的噪声底时最多拿几类。
const slotQFloorCls = 3

// slotQMinVis：被压着的块露出来的取样点至少这么多（百分之几）才比。
const slotQMinVis = 25

// slotQHue：被压着的块的块面和露全的块的块面，颜色（三个通道各占几成）差的加起来不超过这么多才算同一种块面。
// 真截图上压暗的块面 [147 153 123] 和露全的 [245 255 205] 差 0.001，盘底的草地 [195 254 139] 差 0.135。
const slotQHue = 0.05

// slotQMaxGain：压暗的块对齐亮度最多乘几倍。
const slotQMaxGain = 3.0

// absd8：两个字节差多少。
func absd8(a, b uint8) int {
	if a > b {
		return int(a - b)
	}
	return int(b - a)
}

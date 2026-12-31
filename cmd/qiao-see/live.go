package main

// live：连续认画面。一个请求一帧回一行，最后回一行结尾（格式和各种边界见 FORMAT：宿主那边的 live 协议文档）。
//
//	进：{"id": 7, "op": "live", "source": {"dir": "/…/rec/a"}, "seconds": 10,
//	     "grid": {"b": [x, y, w, h], "rows": 20, "cols": 20, "classes": [{"k": ".", "rgb": [24, 26, 30]}, …], "tol": 60},
//	     "areas": [{"name": "bar", "b": [x, y, w, h], "tol": 32}]}
//	每帧：{"id": 7, "seq": 17, "t": 283.4, "drop": 0, "cap": 2.1, "ms": 0.6,
//	     "grid": {"rows": ["..SSF.."], "diff": [[1, 6, ".", "S"]], "unk": 0},
//	     "areas": {"bar": {"d": 0.42, "dp": 0.01}}}
//	结尾（有 "ok" 的那一行；每帧行没有 ok）：{"id": 7, "ok": true, "done": "eof", "frames": 60, "dropped": 0,
//	     "cap": {"p50": 2.0, "p99": 4.1, "max": 5}, "ms": {"p50": 0.5, "p99": 1.2, "max": 2}}
//	停：{"id": 8, "op": "stop", "of": 7} → 先回 {"id": 8, "ok": true}，live 那边再回 done "stop" 的结尾。
//
// source 是 dir（回放，下面这段）或 window + rect（真截屏，见 live_window.go）。
// 回放：目录里 index.json 是 [{"f": "000.png", "t": 0}, …]（t 毫秒），按顺序尽快读完，
// 不按 t 等；t 原样回。读不了的帧跳过，算进下一行的 drop。seconds 按回放里的 t 算（从 index 的第一项起），上限 300。
//
// grid：每格在中心附近取 3×3 个点（离中心 ±0.2 格），每个点归到最近的代表色（RGB 距离在 tol 以内，否则不算；
// tol 不给是 60），按类名 k 计票（同一个 k 可以给几种代表色），票最多的类过半（9 票里至少 5 票）就是这一格，不然 "?"。
// areas：每块和第一帧比（d）、和上一帧比（dp），变了的像素占几成；一个像素三个通道里有一个差超过 tol（默认 32）就算变。
// 区域大时隔点取（最多约 6.4 万个点）。
// 上限：rows、cols 各 128，代表色 16 种，areas 16 块（4K 帧上最坏情况的耗时见 live_test.go 的 benchmark）。

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

const (
	liveMaxSeconds = 300
	liveGridTol    = 60
	liveAreaTol    = 32
	liveAreaPts    = 1 << 16
	liveMaxRows    = 128 // rows、cols 各自的上限
	liveMaxClasses = 16
	liveMaxAreas   = 16
)

type liveClass struct {
	K   string `json:"k"`
	RGB [3]int `json:"rgb"`
}

type liveGrid struct {
	B       [4]float64  `json:"b"`
	Rows    int         `json:"rows"`
	Cols    int         `json:"cols"`
	Classes []liveClass `json:"classes"`
	Tol     float64     `json:"tol"`
}

type liveArea struct {
	Name string     `json:"name"`
	B    [4]float64 `json:"b"`
	Tol  int        `json:"tol"`
}

type liveRequest struct {
	Source struct {
		Dir    string          `json:"dir"`
		Window json.RawMessage `json:"window"` // 真截屏（live_window.go）：窗口号、窗口里的一块（点）、每秒几帧
		Rect   []float64       `json:"rect"`
		FPS    float64         `json:"fps"`
		Max    int             `json:"max"` // 长边最多几像素：超了按整数倍缩小（几个像素取平均）再认，可以不给
	} `json:"source"`
	Seconds float64    `json:"seconds"`
	Press   *livePress `json:"press"` // 按下发送之前看的（live_press.go）
	Grid    *liveGrid  `json:"grid"`
	Areas   []liveArea `json:"areas"`
}

// ── 格子颜色 ──

type gridReader struct {
	rows, cols int
	keys       []byte   // 不重复的类名
	rgb        [][3]int // 各代表色
	keyOf      []int    // 代表色 → keys 里第几个
	tol2       int
	pts        [][]int32 // 每格 9 个点在帧里的下标（像素序号）
	prev, cur  []byte    // 上一帧、这一帧每格的类（两块轮换着用）
	seen       bool
}

func newGridReader(g *liveGrid, w, h int) (*gridReader, error) {
	if g.Rows < 1 || g.Cols < 1 || g.Rows > liveMaxRows || g.Cols > liveMaxRows {
		return nil, fmt.Errorf("grid 的 rows、cols 要在 1～%d", liveMaxRows)
	}
	if len(g.Classes) == 0 || len(g.Classes) > liveMaxClasses {
		return nil, fmt.Errorf("grid 的 classes 要有 1～%d 种", liveMaxClasses)
	}
	bx, by, bw, bh := g.B[0], g.B[1], g.B[2], g.B[3]
	if bw <= 0 || bh <= 0 || bx < 0 || by < 0 || bx+bw > float64(w)+0.5 || by+bh > float64(h)+0.5 {
		return nil, errors.New("grid 不在画面里")
	}
	tol := g.Tol
	if tol <= 0 {
		tol = liveGridTol
	}
	r := &gridReader{rows: g.Rows, cols: g.Cols, tol2: int(tol * tol)}
	for _, c := range g.Classes {
		if len(c.K) != 1 || c.K == "?" {
			return nil, errors.New("grid 的类名要是一个字符（不能是 ?）")
		}
		k := -1
		for i, have := range r.keys {
			if have == c.K[0] {
				k = i
			}
		}
		if k < 0 {
			k = len(r.keys)
			r.keys = append(r.keys, c.K[0])
		}
		r.keyOf = append(r.keyOf, k)
		r.rgb = append(r.rgb, c.RGB)
	}
	cw, ch := bw/float64(g.Cols), bh/float64(g.Rows)
	offs := []float64{-0.2, 0, 0.2}
	clamp := func(v float64, hi int) int { return min(max(int(v), 0), hi-1) }
	r.pts = make([][]int32, g.Rows*g.Cols)
	for i := range g.Rows {
		for j := range g.Cols {
			cx, cy := bx+(float64(j)+0.5)*cw, by+(float64(i)+0.5)*ch
			p := make([]int32, 0, 9)
			for _, oy := range offs {
				for _, ox := range offs {
					x, y := clamp(cx+ox*cw, w), clamp(cy+oy*ch, h)
					p = append(p, int32(y*w+x))
				}
			}
			r.pts[i*g.Cols+j] = p
		}
	}
	r.cur = make([]byte, g.Rows*g.Cols)
	r.prev = make([]byte, g.Rows*g.Cols)
	return r, nil
}

// read 认一帧；回每行的字符串、和上一帧比变了的格、"?" 的格数。
func (r *gridReader) read(img *rgb) (rows []string, diff [][4]any, unk int) {
	var votes [liveMaxClasses]int
	for c, pts := range r.pts {
		clear(votes[:len(r.keys)])
		for _, p := range pts {
			i := int(p) * 3
			pr, pg, pb := int(img.pix[i]), int(img.pix[i+1]), int(img.pix[i+2])
			best, bd := -1, r.tol2+1
			for k, c := range r.rgb {
				dr, dg, db := pr-c[0], pg-c[1], pb-c[2]
				if d := dr*dr + dg*dg + db*db; d < bd {
					best, bd = k, d
				}
			}
			if best >= 0 {
				votes[r.keyOf[best]]++
			}
		}
		top, n := -1, 0
		for k := range r.keys {
			if votes[k] > n {
				top, n = k, votes[k]
			}
		}
		if n*2 > len(pts) {
			r.cur[c] = r.keys[top]
		} else {
			r.cur[c] = '?'
			unk++
		}
	}
	rows = make([]string, r.rows)
	for i := range r.rows {
		rows[i] = string(r.cur[i*r.cols : (i+1)*r.cols])
	}
	diff = [][4]any{}
	if r.seen {
		for c := range r.cur {
			if r.cur[c] != r.prev[c] {
				diff = append(diff, [4]any{c / r.cols, c % r.cols, string(r.prev[c]), string(r.cur[c])})
			}
		}
	}
	r.seen = true
	r.prev, r.cur = r.cur, r.prev
	return rows, diff, unk
}

// ── 区域变化 ──

type areaReader struct {
	name             string
	tol              int
	idx              []int32 // 取的点（像素序号）
	first, prev, cur []byte  // 第一帧另存；上一帧和这一帧两块轮换
}

func newAreaReader(a liveArea, w, h int) (*areaReader, error) {
	x0, y0 := max(0, int(math.Floor(a.B[0]))), max(0, int(math.Floor(a.B[1])))
	x1, y1 := min(w, int(math.Ceil(a.B[0]+a.B[2]))), min(h, int(math.Ceil(a.B[1]+a.B[3])))
	if x1 <= x0 || y1 <= y0 {
		return nil, fmt.Errorf("area %s 不在画面里", a.Name)
	}
	step := 1
	for ((x1-x0+step-1)/step)*((y1-y0+step-1)/step) > liveAreaPts {
		step++
	}
	r := &areaReader{name: a.Name, tol: a.Tol}
	if r.tol <= 0 {
		r.tol = liveAreaTol
	}
	for y := y0; y < y1; y += step {
		for x := x0; x < x1; x += step {
			r.idx = append(r.idx, int32(y*w+x))
		}
	}
	r.prev, r.cur = make([]byte, len(r.idx)*3), make([]byte, len(r.idx)*3)
	return r, nil
}

func (r *areaReader) read(img *rgb) (d, dp float64) {
	cur := r.cur
	for k, p := range r.idx {
		copy(cur[k*3:k*3+3], img.pix[int(p)*3:int(p)*3+3])
	}
	changed := func(a []byte) float64 {
		n := 0
		for i := 0; i < len(a); i += 3 {
			if absDiff(a[i], cur[i]) > r.tol || absDiff(a[i+1], cur[i+1]) > r.tol || absDiff(a[i+2], cur[i+2]) > r.tol {
				n++
			}
		}
		return math.Round(float64(n)/float64(len(r.idx))*1000) / 1000
	}
	if r.first == nil {
		r.first = append([]byte(nil), cur...)
	} else {
		d, dp = changed(r.first), changed(r.prev)
	}
	r.prev, r.cur = cur, r.prev
	return d, dp
}

func absDiff(a, b byte) int {
	if a > b {
		return int(a - b)
	}
	return int(b - a)
}

// checkAreas：块数、名字（不能空、不能重名）。
func checkAreas(as []liveArea) error {
	if len(as) > liveMaxAreas {
		return fmt.Errorf("areas 最多 %d 块", liveMaxAreas)
	}
	names := map[string]bool{}
	for _, a := range as {
		if a.Name == "" {
			return errors.New("area 要有 name")
		}
		if names[a.Name] {
			return fmt.Errorf("area %s 重名了", a.Name)
		}
		names[a.Name] = true
	}
	return nil
}

// ── 跑一个 live ──

type liveFrame struct {
	F string  `json:"f"`
	T float64 `json:"t"`
}

// liveRun：一个在跑的 live。stopped：叫停过（stop 只关一次）。
type liveRun struct {
	stop    chan struct{}
	stopped bool
}

// lives：在跑的 live，按 id 找。一个 id 从起到回完结尾都占着，这期间同 id 再起回错。
// grab：真截屏用的截图那一层（主循环给 region 用的那个；测试注入假的）。out：真截屏的每帧行走它的待写槽
// （不等、写不过来就丢）；nil 时每帧行也走 emit（测试用）。
type lives struct {
	mu   sync.Mutex
	run  map[string]*liveRun
	wait sync.WaitGroup
	grab grabber
	out  *outbox
}

func newLives() *lives { return &lives{run: map[string]*liveRun{}, grab: sysGrab} }

// liveKey：id 的规范写法（7 和 7 一样、"a" 和 "a" 一样，空白不算）。
func liveKey(raw json.RawMessage) string {
	b, err := json.Marshal(raw)
	if err != nil || len(raw) == 0 {
		return "null"
	}
	return string(b)
}

// start 起一个 live（在自己的 goroutine 里跑，emit 要能并发调）。rawID 是主循环解析出的 id（回错时也带上）。
func (ls *lives) start(raw []byte, rawID json.RawMessage, emit func(any)) {
	id := idOf(request{ID: rawID})
	var req liveRequest
	if err := json.Unmarshal(raw, &req); err != nil {
		emit(map[string]any{"id": id, "ok": false, "code": "request", "error": "live 的参数看不懂：" + err.Error()})
		return
	}
	key := liveKey(rawID)
	me := &liveRun{stop: make(chan struct{})}
	ls.mu.Lock()
	if _, busy := ls.run[key]; busy {
		ls.mu.Unlock()
		emit(map[string]any{"id": id, "ok": false, "error": "这个 id 的 live 还没回结尾"})
		return
	}
	ls.run[key] = me
	ls.wait.Add(1)
	ls.mu.Unlock()
	go func() {
		defer ls.wait.Done()
		end := func() (end map[string]any) {
			defer func() {
				if p := recover(); p != nil { // 出了意外也只结束这一个 live，进程不退
					end = map[string]any{"ok": false, "error": fmt.Sprintf("live 出错：%v", p)}
				}
			}()
			if req.Press != nil {
				return runLivePress(req, id, me.stop, emit, ls.grab)
			}
			if req.Source.Dir == "" && len(req.Source.Window) > 0 {
				return runLiveWindow(req, id, me.stop, emit, ls.grab, ls.out)
			}
			return runLive(req, id, me.stop, emit)
		}()
		end["id"] = id
		// 回结尾和删登记在同一把锁里：stop 要么在这之前（回执先写出去），要么在这之后（回「没有」），没有空档。
		ls.mu.Lock()
		defer ls.mu.Unlock()
		emit(end)
		if ls.run[key] == me {
			delete(ls.run, key)
		}
	}()
}

// stop 叫停 of 这个 id 的 live：先回 stop 自己的一行，再让 live 停（所以回执一定在 live 的结尾之前）。
func (ls *lives) stop(req request, of json.RawMessage, emit func(any)) {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	r := ls.run[liveKey(of)]
	if r == nil || r.stopped {
		emit(map[string]any{"id": idOf(req), "ok": false, "error": "没有在跑的这个 live"})
		return
	}
	// 拿着锁：先回执、再叫停。live 回结尾要同一把锁，所以回执一定在结尾之前。
	r.stopped = true
	emit(map[string]any{"id": idOf(req), "ok": true})
	close(r.stop)
}

// stopAll：stdin 关了（或主循环退出），全停，等它们回完结尾。
func (ls *lives) stopAll() {
	ls.mu.Lock()
	for _, r := range ls.run {
		if !r.stopped {
			r.stopped = true
			close(r.stop)
		}
	}
	ls.mu.Unlock()
	ls.wait.Wait()
}

// runLive 回放一段，每帧 emit 一行；回结尾那一行（不含 id）。
func runLive(req liveRequest, id any, stop <-chan struct{}, emit func(any)) map[string]any {
	fail := func(msg string) map[string]any { return map[string]any{"ok": false, "error": msg} }
	if req.Source.Dir == "" {
		return map[string]any{"ok": false, "code": "request", "error": "source 要给 dir，或者 window 和 rect"}
	}
	if req.Grid == nil && len(req.Areas) == 0 {
		return fail("要给 grid 或 areas")
	}
	if err := checkAreas(req.Areas); err != nil {
		return fail(err.Error())
	}
	data, err := os.ReadFile(filepath.Join(req.Source.Dir, "index.json"))
	if err != nil {
		return fail("读不了 index.json")
	}
	var frames []liveFrame
	if json.Unmarshal(data, &frames) != nil {
		return fail("index.json 看不懂")
	}
	secs := req.Seconds
	if secs <= 0 || secs > liveMaxSeconds {
		secs = liveMaxSeconds
	}
	var grid *gridReader
	var areas []*areaReader
	w, h := 0, 0
	seq, drop, dropped := 0, 0, 0
	var caps, mss []float64
	t0, lastT := math.NaN(), math.Inf(-1)
	done := "eof"
	for _, f := range frames {
		select {
		case <-stop:
			done = "stop"
		default:
		}
		if done != "eof" {
			break
		}
		if math.IsNaN(t0) {
			t0 = f.T // 从 index 的第一项算起（第一项读不了也一样）
		}
		if f.T-t0 > secs*1000 {
			done = "seconds"
			break
		}
		if f.T <= lastT { // t 要单调增：倒回去的帧不要
			drop++
			dropped++
			continue
		}
		tc := time.Now()
		img, err := loadRGB(filepath.Join(req.Source.Dir, filepath.Base(f.F)))
		if err != nil {
			drop++
			dropped++
			continue
		}
		capMs := time.Since(tc)
		if seq == 0 {
			w, h = img.w, img.h
			if grid, areas, err = newReaders(req, w, h); err != nil {
				return fail(err.Error())
			}
		} else if img.w != w || img.h != h {
			done = "lost" // 画面大小变了：和截屏时窗口没了一样，宿主重新校准
			break
		}
		tm := time.Now()
		line := map[string]any{"id": id, "seq": seq, "t": f.T, "drop": drop}
		readFrame(line, img, grid, areas)
		msDur := time.Since(tm)
		line["cap"], line["ms"] = ms3(capMs), ms3(msDur)
		caps, mss = append(caps, float64(capMs.Microseconds())/1000), append(mss, float64(msDur.Microseconds())/1000)
		emit(line)
		seq++
		drop = 0
		lastT = f.T
	}
	return map[string]any{"ok": true, "done": done, "frames": seq, "dropped": dropped, "cap": pcts(caps), "ms": pcts(mss)}
}

// readFrame：认一帧，结果放进 line（grid、areas）。
func readFrame(line map[string]any, img *rgb, grid *gridReader, areas []*areaReader) {
	if grid != nil {
		rows, diff, unk := grid.read(img)
		line["grid"] = map[string]any{"rows": rows, "diff": diff, "unk": unk}
	}
	if len(areas) > 0 {
		out := make(map[string]any, len(areas))
		for _, a := range areas {
			d, dp := a.read(img)
			out[a.name] = map[string]float64{"d": d, "dp": dp}
		}
		line["areas"] = out
	}
}

// newReaders：按第一帧的大小建 grid、areas 的读法（框是这一帧里的像素）。
func newReaders(req liveRequest, w, h int) (*gridReader, []*areaReader, error) {
	var grid *gridReader
	var areas []*areaReader
	if req.Grid != nil {
		g, err := newGridReader(req.Grid, w, h)
		if err != nil {
			return nil, nil, err
		}
		grid = g
	}
	for _, a := range req.Areas {
		ar, err := newAreaReader(a, w, h)
		if err != nil {
			return nil, nil, err
		}
		areas = append(areas, ar)
	}
	return grid, areas, nil
}

// ms3：毫秒，留三位小数（认一帧常常不到 0.1 ms，main.go 的 ms 只留一位）。
func ms3(d time.Duration) float64 { return math.Round(float64(d.Microseconds())) / 1000 }

func pcts(v []float64) map[string]float64 {
	if len(v) == 0 {
		return map[string]float64{"p50": 0, "p99": 0, "max": 0}
	}
	s := append([]float64(nil), v...)
	sort.Float64s(s)
	at := func(p float64) float64 { return s[min(len(s)-1, int(math.Ceil(p*float64(len(s))))-1)] }
	return map[string]float64{"p50": at(0.5), "p99": at(0.99), "max": s[len(s)-1]}
}

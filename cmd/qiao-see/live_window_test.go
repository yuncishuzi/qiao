package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// movieGrab：假的截图那一层。每截一张换一帧（程序画的）：顶上一条每帧长 8 像素的进度条（绿），
// 第 popAt 张起中间出现一个弹窗（红）。窗口在屏幕上 (0, 0)，大小 w × h 点，每点 scale 像素。
type movieGrab struct {
	mu       sync.Mutex
	n        int // 截了几张
	w, h     float64
	scale    float64
	sleep    time.Duration // 假装截一张要多久
	noPerm   bool
	popAt    int
	lostAt   int // 截到这么多张以后窗口没了（0 不会）
	shrinkAt int // 截到这么多张以后窗口变成 40 × 40 点（0 不会）
	inFlight atomic.Int32
	maxSeen  atomic.Int32 // 同时在截的最多几个（应该一直是 1）
}

var (
	colBg  = [3]byte{24, 26, 30}
	colBar = [3]byte{70, 190, 120}
	colPop = [3]byte{225, 75, 65}
)

func (m *movieGrab) permitted() error {
	if m.noPerm {
		return errNoPermit
	}
	return nil
}

func (m *movieGrab) window(uint32) (winRect, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.lostAt > 0 && m.n >= m.lostAt {
		return winRect{}, errNoWindow
	}
	if m.shrinkAt > 0 && m.n >= m.shrinkAt {
		return winRect{0, 0, 40, 40}, nil
	}
	return winRect{0, 0, m.w, m.h}, nil
}

func (m *movieGrab) capture(_ uint32, _ winRect, r [4]float64, _ time.Time) (*rgb, float64, error) {
	if k := m.inFlight.Add(1); k > m.maxSeen.Load() {
		m.maxSeen.Store(k)
	}
	defer m.inFlight.Add(-1)
	time.Sleep(m.sleep)
	m.mu.Lock()
	n := m.n
	m.n++
	m.mu.Unlock()
	s := m.scale
	x0, y0 := int(r[0]*s), int(r[1]*s)
	w, h := int(r[2]*s), int(r[3]*s)
	img := &rgb{w: w, h: h, pix: make([]byte, w*h*3)}
	bar := (n + 1) * 8
	for y := range h {
		for x := range w {
			X, Y := x0+x, y0+y
			c := colBg
			if Y >= 8 && Y < 24 && X < bar {
				c = colBar
			}
			if m.popAt > 0 && n >= m.popAt && X >= 80 && X < 160 && Y >= 64 && Y < 128 {
				c = colPop
			}
			i := (y*w + x) * 3
			img.pix[i], img.pix[i+1], img.pix[i+2] = c[0], c[1], c[2]
		}
	}
	return img, s, nil
}

// 窗口 100 × 80 点、每点 2 像素：rect 整个窗口 → 200 × 160 像素。grid 4 行 5 列，一格 40 × 40 像素。
const movieGrid = `{"b": [0, 0, 200, 160], "rows": 4, "cols": 5,
  "classes": [{"k": ".", "rgb": [24, 26, 30]}, {"k": "S", "rgb": [70, 190, 120]}, {"k": "F", "rgb": [225, 75, 65]}]}`
const movieAreas = `[{"name": "bar", "b": [0, 8, 200, 16]}, {"name": "dialog", "b": [80, 64, 80, 64]}]`

func movieReq(id string, fps, secs float64) string {
	return fmt.Sprintf(`{"id": %s, "op": "live", "seconds": %v, "source": {"window": 5, "rect": [0, 0, 100, 80], "fps": %v}, "grid": %s, "areas": %s}`,
		id, secs, fps, movieGrid, movieAreas)
}

func newMovie() *movieGrab { return &movieGrab{w: 100, h: 80, scale: 2, sleep: 2 * time.Millisecond} }

// runMovie 跑一个真截屏 live（每帧行走 emit），收齐所有行。
func runMovie(t *testing.T, g grabber, js string) []map[string]any {
	t.Helper()
	ls := newLives()
	ls.grab = g
	c := newCollector(0)
	startJS(ls, js, c.emit)
	ls.wait.Wait()
	return c.all()
}

func frameLines(lines []map[string]any) []map[string]any {
	var out []map[string]any
	for _, l := range lines {
		if l["seq"] != nil {
			out = append(out, l)
		}
	}
	return out
}

func num(v any) float64 { f, _ := v.(float64); return f }

func TestLiveWindowFrames(t *testing.T) {
	g := newMovie()
	g.popAt = 6
	lines := runMovie(t, g, movieReq("1", 60, 0.5))
	end := lines[len(lines)-1]
	fr := frameLines(lines)
	if end["ok"] != true || end["done"] != "seconds" || int(num(end["frames"])) != len(fr) || len(fr) < 12 {
		t.Fatalf("end = %v，%d 帧", end, len(fr))
	}
	first := fr[0]
	if num(first["scale"]) != 2 || fmt.Sprint(first["size"]) != "[200 160]" || fmt.Sprint(first["rect"]) != "[0 0 100 80]" {
		t.Errorf("第一帧 = %v", first)
	}
	if fr[1]["scale"] != nil || fr[1]["size"] != nil {
		t.Errorf("第二帧不该有 scale、size：%v", fr[1])
	}
	var gaps []float64
	sawPop := false
	lastBar, drops := -1.0, 0.0
	for i, l := range fr {
		if int(num(l["seq"])) != i {
			t.Fatalf("seq 不连续：%v", l)
		}
		drops += num(l["drop"])
		if i > 0 {
			gaps = append(gaps, num(l["t"])-num(fr[i-1]["t"]))
		}
		a := l["areas"].(map[string]any)
		bar := num(a["bar"].(map[string]any)["d"])
		if bar < lastBar {
			t.Errorf("进度条倒回去了：%v", l)
		}
		lastBar = bar
		for _, d := range l["grid"].(map[string]any)["diff"].([]any) {
			if d.([]any)[3] == "F" {
				sawPop = true
				if num(a["dialog"].(map[string]any)["dp"]) < 0.9 {
					t.Errorf("弹窗出来那一帧 dialog.dp = %v", a["dialog"])
				}
			}
		}
	}
	if !sawPop || lastBar < 0.5 {
		t.Errorf("没看到弹窗（%v）或进度条没走（%v）", sawPop, lastBar)
	}
	if drops != num(end["dropped"]) {
		t.Errorf("每行 drop 加起来 %v，结尾 dropped %v", drops, end["dropped"])
	}
	sort.Float64s(gaps)
	if med := gaps[len(gaps)/2]; med < 12 || med > 30 {
		t.Errorf("60 帧时两帧间隔的中位数 %v ms", med)
	}
	// 帧数 + 丢的 ≈ 一共的拍数
	if total := len(fr) + int(drops); total < 25 || total > 33 {
		t.Errorf("0.5 秒 60 帧：截了 %d + 丢 %v", len(fr), drops)
	}
}

// 截一张要 40 ms、要 60 帧：截不过来的拍跳过，算进 drop，不排队补。
func TestLiveWindowDrop(t *testing.T) {
	g := newMovie()
	g.sleep = 40 * time.Millisecond
	lines := runMovie(t, g, movieReq("2", 60, 0.6))
	end := lines[len(lines)-1]
	fr := frameLines(lines)
	drops := 0.0
	for _, l := range fr[1:] {
		drops += num(l["drop"])
		if num(l["drop"]) < 1 {
			t.Errorf("40 ms 一张、60 帧，每帧之间该丢拍：%v", l["drop"])
		}
	}
	if drops != num(end["dropped"]) || len(fr) > 18 {
		t.Errorf("frames %d dropped %v（每行加起来 %v）", len(fr), end["dropped"], drops)
	}
	if total := len(fr) + int(drops); total < 30 || total > 40 {
		t.Errorf("0.6 秒 60 帧：截了 %d + 丢 %v", len(fr), drops)
	}
}

func TestLiveWindowLost(t *testing.T) {
	g := newMovie()
	g.lostAt = 4
	lines := runMovie(t, g, movieReq("3", 60, 2))
	if end := lines[len(lines)-1]; end["done"] != "lost" || num(end["frames"]) != 4 {
		t.Errorf("窗口没了：%v", end)
	}
	g = newMovie()
	g.shrinkAt = 3
	lines = runMovie(t, g, movieReq("3", 60, 2))
	if end := lines[len(lines)-1]; end["done"] != "lost" || num(end["frames"]) != 3 {
		t.Errorf("窗口变小、rect 不在里面了：%v", end)
	}
	// 一开始就没有这个窗口：回 code window（还没开始，不是 lost）
	g = newMovie()
	g.lostAt, g.n = 1, 1
	lines = runMovie(t, g, movieReq("3", 60, 2))
	if len(lines) != 1 || lines[0]["code"] != "window" {
		t.Errorf("一开始就没窗口：%v", lines)
	}
}

func TestLiveWindowPermissionAndBadRequests(t *testing.T) {
	g := newMovie()
	g.noPerm = true
	lines := runMovie(t, g, movieReq("4", 30, 1))
	if len(lines) != 1 || lines[0]["ok"] != false || lines[0]["code"] != "permission" || num(lines[0]["id"]) != 4 {
		t.Errorf("没权限：%v", lines)
	}
	if g.n != 0 {
		t.Errorf("没权限还截了 %d 张", g.n)
	}
	bad := []string{
		`{"id": 4, "op": "live", "source": {"window": 0, "rect": [0, 0, 10, 10]}, "areas": [{"name": "a", "b": [0, 0, 5, 5]}]}`,
		`{"id": 4, "op": "live", "source": {"window": 5, "rect": [0, 0, 10]}, "areas": [{"name": "a", "b": [0, 0, 5, 5]}]}`,
		`{"id": 4, "op": "live", "source": {"window": 5, "rect": [0, 0, 10, 10]}}`,
		`{"id": 4, "op": "live", "source": {"window": 5, "rect": [0, 0, 10, "x"]}, "areas": [{"name": "a", "b": [0, 0, 5, 5]}]}`,
	}
	for _, js := range bad {
		l := runMovie(t, newMovie(), js)
		if len(l) != 1 || l[0]["code"] != "request" {
			t.Errorf("%s → %v", js, l)
		}
	}
	// rect 整个在窗口外：第一张就截不到，回 code rect
	l := runMovie(t, newMovie(), `{"id": 4, "op": "live", "source": {"window": 5, "rect": [500, 500, 10, 10]}, "areas": [{"name": "a", "b": [0, 0, 5, 5]}]}`)
	if len(l) != 1 || l[0]["code"] != "rect" {
		t.Errorf("rect 在窗口外：%v", l)
	}
	// grid 框超出这一块的像素（宿主按点给了）：回错
	l = runMovie(t, newMovie(), `{"id": 4, "op": "live", "source": {"window": 5, "rect": [0, 0, 50, 40]}, "grid": `+movieGrid+`}`)
	if len(l) != 1 || !strings.Contains(fmt.Sprint(l[0]["error"]), "grid 不在画面里") {
		t.Errorf("grid 超出这一块：%v", l)
	}
	// fps 超过 60 按 60
	g = newMovie()
	lines = runMovie(t, g, movieReq("4", 500, 0.3))
	if fr := frameLines(lines); len(fr) > 22 {
		t.Errorf("fps 500 应按 60：0.3 秒截了 %d 张", len(fr))
	}
}

func TestLiveWindowStop(t *testing.T) {
	g := newMovie()
	ls := newLives()
	ls.grab = g
	c := newCollector(3)
	startJS(ls, movieReq("9", 60, 30), c.emit)
	<-c.held
	go func() { time.Sleep(20 * time.Millisecond); close(c.release) }()
	ls.stop(request{ID: json.RawMessage("10")}, json.RawMessage("9"), c.emit)
	ls.wait.Wait()
	lines := c.all()
	end := lines[len(lines)-1]
	ack := -1
	for i, l := range lines {
		if num(l["id"]) == 10 {
			ack = i
		}
	}
	if end["done"] != "stop" || ack < 0 || lines[ack]["ok"] != true || len(lines)-1-ack > 2 {
		t.Errorf("stop：回执在 %d，结尾 %v（一共 %d 行）", ack, end, len(lines))
	}
}

// live 连续截的时候来 region：region 不被饿死（每个都截到、等得不久），两边的截图不叠着调。
func TestLiveWindowWithRegion(t *testing.T) {
	g := newMovie()
	g.sleep = 8 * time.Millisecond
	ls := newLives()
	ls.grab = g
	c := newCollector(0)
	startJS(ls, movieReq("1", 60, 30), c.emit)
	time.Sleep(50 * time.Millisecond)
	var worst time.Duration
	for range 20 {
		t0 := time.Now()
		res, _ := handleRegion([]byte(`{"id": 3, "op": "region", "window": 5, "rect": [0, 0, 50, 40]}`), g, noText)
		if d := time.Since(t0); d > worst {
			worst = d
		}
		if res["ok"] != true {
			t.Fatalf("live 在跑时 region：%v", res)
		}
		time.Sleep(15 * time.Millisecond)
	}
	ls.stop(request{ID: json.RawMessage("2")}, json.RawMessage("1"), c.emit)
	ls.wait.Wait()
	lines := c.all()
	end := lines[len(lines)-1]
	if end["done"] != "stop" || num(end["frames"]) < 5 || num(end["dropped"]) < 1 {
		t.Errorf("live：%v", end)
	}
	if g.maxSeen.Load() != 1 {
		t.Errorf("同时在截 %d 张", g.maxSeen.Load())
	}
	// region 最多等 live 手上那一张（8 ms）+ 自己那一张（8 ms），留余量
	if worst > 60*time.Millisecond {
		t.Errorf("region 最久等了 %v", worst)
	}
	t.Logf("region 最久 %v；live %v 帧、丢 %v", worst, end["frames"], end["dropped"])
}

// slowPipe：宿主读得慢：读的那头每 gap 才读一块。
func slowReader(r io.Reader, gap time.Duration, got chan<- map[string]any) {
	br := bufio.NewReaderSize(r, 256)
	for {
		time.Sleep(gap)
		line, err := br.ReadBytes('\n')
		if err != nil {
			close(got)
			return
		}
		var m map[string]any
		json.Unmarshal(line, &m)
		got <- m
	}
}

// 宿主读得慢：每帧行写不过来就被新的顶掉（算进 drop），认画面不跟着慢；别的回复照样写出去，不排在一串帧后面。
func TestLiveWindowSlowReader(t *testing.T) {
	pr, pw := io.Pipe()
	got := make(chan map[string]any, 1000)
	go slowReader(pr, 30*time.Millisecond, got)
	ob := newOutbox(pw)
	g := newMovie()
	ls := newLives()
	ls.grab, ls.out = g, ob
	emit := func(v any) { ob.send(v) }
	startJS(ls, movieReq("1", 60, 0.6), emit)
	time.Sleep(200 * time.Millisecond)
	t0 := time.Now()
	ob.send(map[string]any{"id": 77, "ok": true})
	sendWait := time.Since(t0)
	ls.wait.Wait()
	pw.Close()
	var lines []map[string]any
	for m := range got {
		lines = append(lines, m)
	}
	end := lines[len(lines)-1]
	fr := frameLines(lines)
	drops := 0.0
	for i, l := range fr {
		if int(num(l["seq"])) != i {
			t.Fatalf("seq 不连续：%v", l)
		}
		drops += num(l["drop"])
	}
	if end["ok"] != true || int(num(end["frames"])) != len(fr) || drops != num(end["dropped"]) || drops < 5 {
		t.Errorf("end = %v；写出 %d 帧、每行 drop 加起来 %v", end, len(fr), drops)
	}
	if fr[0]["scale"] == nil {
		t.Errorf("第一帧要有 scale：%v", fr[0])
	}
	// 截的拍数照常（读得慢不拖慢截图）：0.6 秒 60 帧
	if total := len(fr) + int(drops); total < 30 {
		t.Errorf("截 + 丢一共 %d 拍：读得慢拖慢了截图", total)
	}
	// 普通回复最多等写出线程手上那一行 + 自己（读的那头 30 ms 读一行）
	if sendWait > 150*time.Millisecond {
		t.Errorf("别的回复等了 %v", sendWait)
	}
	t.Logf("写出 %d 帧，丢 %v；别的回复等了 %v", len(fr), drops, sendWait)
}

// 宿主读得慢、槽里的帧被顶掉时（复审 B1 的回归）：写出去的帧行 diff 要是「和上一行写出去的比」。
// 宿主按文档拿 diff 串链（新出现的是头、消失的是尾）：把每行的 diff 套到上一行的 rows 上，应该得到这一行的 rows。
func TestReviewDiffAcrossOverwrite(t *testing.T) {
	pr, pw := io.Pipe()
	got := make(chan map[string]any, 1000)
	go slowReader(pr, 40*time.Millisecond, got)
	ob := newOutbox(pw)
	g := newMovie() // 进度条每帧长 8 像素，一格 40 像素：约每 5 帧多一格 S
	ls := newLives()
	ls.grab, ls.out = g, ob
	startJS(ls, movieReq("1", 60, 0.8), func(v any) { ob.send(v) })
	ls.wait.Wait()
	pw.Close()
	var fr []map[string]any
	for m := range got {
		if m["seq"] != nil {
			fr = append(fr, m)
		}
	}
	bad := 0
	for i := 1; i < len(fr); i++ {
		prev := rowsOf(fr[i-1])
		want := rowsOf(fr[i])
		have := append([]string(nil), prev...)
		gr := fr[i]["grid"].(map[string]any)
		for _, d := range gr["diff"].([]any) {
			c := d.([]any)
			r, col, from, to := int(c[0].(float64)), int(c[1].(float64)), c[2].(string), c[3].(string)
			if string(have[r][col]) != from {
				t.Logf("seq %v drop %v：diff 说 [%d,%d] 原来是 %s，上一行写的是 %c", fr[i]["seq"], fr[i]["drop"], r, col, from, have[r][col])
			}
			b := []byte(have[r])
			b[col] = to[0]
			have[r] = string(b)
		}
		if strings.Join(have, "|") != strings.Join(want, "|") {
			bad++
			t.Logf("seq %v drop %v：上一行 %v + diff %v = %v，这一行 rows %v", fr[i]["seq"], fr[i]["drop"], prev[0], gr["diff"], have[0], want[0])
		}
	}
	t.Logf("写出 %d 帧，diff 套不上的 %d 帧", len(fr), bad)
	if bad > 0 {
		t.Errorf("顶掉帧以后 diff 不是和上一行比（%d 帧对不上）", bad)
	}
}

func rowsOf(m map[string]any) []string {
	var out []string
	for _, r := range m["grid"].(map[string]any)["rows"].([]any) {
		out = append(out, r.(string))
	}
	return out
}

func TestOutboxFrameOverwrite(t *testing.T) {
	pr, pw := io.Pipe()
	ob := newOutbox(pw)
	block := map[string]any{"id": 0, "ok": true}
	go ob.send(block) // 写出线程卡在这一行上（没人读）
	time.Sleep(20 * time.Millisecond)
	s := &frameSlot{}
	if ob.frame(s, map[string]any{"seq": 4, "drop": 2}) {
		t.Fatal("空槽不该顶掉")
	}
	if !ob.frame(s, map[string]any{"seq": 5, "drop": 1}) {
		t.Fatal("槽里有帧该顶掉")
	}
	done := make(chan struct{})
	go func() { ob.flush(s); close(done) }()
	br := bufio.NewReader(pr)
	br.ReadBytes('\n')
	line, _ := br.ReadBytes('\n')
	<-done
	var m map[string]any
	json.Unmarshal(line, &m)
	if num(m["seq"]) != 4 || num(m["drop"]) != 4 {
		t.Errorf("顶掉以后 = %v，要 seq 4、drop 2+1+1", m)
	}
}

// 量：假装截一张 8 ms（这一块 800 × 800 像素，20 × 20 格 + 2 块），fps 30、60 各跑 3 秒，每帧认的耗时和丢帧。
// QIAO_LIVE_MEASURE=1 才跑。
func TestLiveWindowMeasure(t *testing.T) {
	if os.Getenv("QIAO_LIVE_MEASURE") == "" {
		t.Skip("QIAO_LIVE_MEASURE=1 才量")
	}
	for _, fps := range []float64{30, 60} {
		g := &movieGrab{w: 400, h: 400, scale: 2, sleep: 8 * time.Millisecond, popAt: 50}
		ls := newLives()
		ls.grab, ls.out = g, newOutbox(io.Discard)
		var mu sync.Mutex
		var lines []map[string]any
		emit := func(v any) { mu.Lock(); lines = append(lines, toMap(v)); mu.Unlock(); ls.out.send(v) }
		js := fmt.Sprintf(`{"id": 1, "op": "live", "seconds": 3, "source": {"window": 5, "rect": [0, 0, 400, 400], "fps": %v},
		  "grid": {"b": [0, 0, 800, 800], "rows": 20, "cols": 20, "classes": [{"k": ".", "rgb": [24, 26, 30]}, {"k": "S", "rgb": [70, 190, 120]}, {"k": "F", "rgb": [225, 75, 65]}]},
		  "areas": [{"name": "bar", "b": [0, 8, 800, 16]}, {"name": "dialog", "b": [80, 64, 80, 64]}]}`, fps)
		startJS(ls, js, emit)
		ls.wait.Wait()
		end := lines[len(lines)-1]
		t.Logf("fps %v：%v 帧，丢 %v；cap %v；认 ms %v", fps, end["frames"], end["dropped"], end["cap"], end["ms"])
		if math.IsNaN(num(end["frames"])) {
			t.Fail()
		}
	}
}

// 顶掉时 diff 合并：同一格「原来」取旧的、「现在」取新的，变回去的格去掉。
func TestMergeGridDiff(t *testing.T) {
	old := map[string]any{"grid": map[string]any{"diff": [][4]any{{0, 1, ".", "S"}, {2, 2, "S", "."}}}}
	line := map[string]any{"grid": map[string]any{"diff": [][4]any{{0, 1, "S", "F"}, {2, 2, ".", "S"}, {3, 0, ".", "S"}}}}
	mergeGridDiff(old, line)
	if got := fmt.Sprint(line["grid"].(map[string]any)["diff"]); got != "[[0 1 . F] [3 0 . S]]" {
		t.Errorf("合并 = %s", got)
	}
}

// source.max：200 × 160 像素的一块，长边最多 100 → 缩一半。grid、areas 按缩小后的像素给，弹窗照样看得到。
func TestLiveWindowMax(t *testing.T) {
	g := newMovie()
	g.popAt = 4
	js := `{"id": 9, "op": "live", "seconds": 0.4, "source": {"window": 5, "rect": [0, 0, 100, 80], "fps": 30, "max": 100},
  "grid": {"b": [0, 0, 100, 80], "rows": 4, "cols": 5,
    "classes": [{"k": ".", "rgb": [24, 26, 30]}, {"k": "S", "rgb": [70, 190, 120]}, {"k": "F", "rgb": [225, 75, 65]}]},
  "areas": [{"name": "dialog", "b": [40, 32, 40, 32]}]}`
	lines := runMovie(t, g, js)
	end := lines[len(lines)-1]
	fr := frameLines(lines)
	if end["ok"] != true || len(fr) < 6 {
		t.Fatalf("end = %v，%d 帧", end, len(fr))
	}
	if num(fr[0]["scale"]) != 1 || fmt.Sprint(fr[0]["size"]) != "[100 80]" || fmt.Sprint(fr[0]["rect"]) != "[0 0 100 80]" {
		t.Errorf("第一帧 = %v", fr[0])
	}
	sawPop := false
	for _, l := range fr {
		for _, d := range l["grid"].(map[string]any)["diff"].([]any) {
			if d.([]any)[3] == "F" {
				sawPop = true
				if dp := num(l["areas"].(map[string]any)["dialog"].(map[string]any)["dp"]); dp < 0.9 {
					t.Errorf("弹窗那一帧 dialog.dp = %v", dp)
				}
			}
		}
	}
	if !sawPop {
		t.Errorf("缩小以后没看到弹窗")
	}
	// 不够大的不缩；max 太小回 request。
	if r := runMovie(t, newMovie(), `{"id": 1, "op": "live", "seconds": 0.1, "source": {"window": 5, "rect": [0, 0, 100, 80], "max": 8}, "areas": [{"name": "a", "b": [0, 0, 10, 10]}]}`); r[len(r)-1]["code"] != "request" {
		t.Errorf("max 8 = %v", r[len(r)-1])
	}
	if fr := frameLines(runMovie(t, newMovie(), `{"id": 1, "op": "live", "seconds": 0.1, "source": {"window": 5, "rect": [0, 0, 100, 80], "max": 400}, "areas": [{"name": "a", "b": [0, 0, 10, 10]}]}`)); len(fr) == 0 || fmt.Sprint(fr[0]["size"]) != "[200 160]" {
		t.Errorf("max 400 不该缩：%v", fr)
	}
}

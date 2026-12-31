package main

import (
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// 画一张 4 行 5 列的盘：格子 10 像素，盘从 (5, 5) 起，格之间有 1 像素的线；cells 是每格的类。
var testColors = map[byte]color.RGBA{
	'.': {20, 22, 30, 255},
	'S': {60, 200, 120, 255},
	'F': {230, 70, 60, 255},
	'x': {200, 0, 200, 255}, // 哪类都不像
}

func drawBoard(t *testing.T, path string, cells []string, extra func(*image.RGBA)) {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 60, 50))
	for y := range 50 {
		for x := range 60 {
			img.Set(x, y, color.RGBA{90, 90, 90, 255}) // 盘外和格线
		}
	}
	for i, row := range cells {
		for j := range len(row) {
			c := testColors[row[j]]
			for y := 5 + i*10 + 1; y < 5+(i+1)*10; y++ {
				for x := 5 + j*10 + 1; x < 5+(j+1)*10; x++ {
					img.Set(x, y, c)
				}
			}
		}
	}
	if extra != nil {
		extra(img)
	}
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := png.Encode(f, img); err != nil {
		t.Fatal(err)
	}
}

type testFrame struct {
	cells []string
	t     float64
	extra func(*image.RGBA)
}

func writeRec(t *testing.T, frames []testFrame) string {
	t.Helper()
	dir := t.TempDir()
	var idx []liveFrame
	for i, f := range frames {
		name := fmt.Sprintf("%03d.png", i)
		drawBoard(t, filepath.Join(dir, name), f.cells, f.extra)
		idx = append(idx, liveFrame{F: name, T: f.t})
	}
	b, _ := json.Marshal(idx)
	if err := os.WriteFile(filepath.Join(dir, "index.json"), b, 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

const testGrid = `{"b": [5, 5, 50, 40], "rows": 4, "cols": 5, "tol": 40,
  "classes": [{"k": ".", "rgb": [24, 26, 30]}, {"k": "S", "rgb": [70, 190, 120]}, {"k": "F", "rgb": [225, 75, 65]}]}`

// runReq 跑一个 live 请求，收齐所有行（最后一行是结尾）。
func runReq(t *testing.T, js string) []map[string]any {
	t.Helper()
	var mu sync.Mutex
	var lines []map[string]any
	emit := func(v any) {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		var m map[string]any
		json.Unmarshal(b, &m)
		mu.Lock()
		lines = append(lines, m)
		mu.Unlock()
	}
	ls := newLives()
	startJS(ls, js, emit)
	ls.wait.Wait()
	return lines
}

func TestLiveGrid(t *testing.T) {
	dir := writeRec(t, []testFrame{
		{cells: []string{".....", ".SSS.", "....F", "....."}, t: 0},
		{cells: []string{".....", "..SSS", "....F", "....."}, t: 150.5},
		{cells: []string{".....", "..SS.", "....S", "....."}, t: 301},
		{cells: []string{".....", "..SS.", "....S", "x...."}, t: 450},
	})
	lines := runReq(t, `{"id": 7, "op": "live", "source": {"dir": "`+dir+`"}, "grid": `+testGrid+`}`)
	if len(lines) != 5 {
		t.Fatalf("lines = %d: %v", len(lines), lines)
	}
	rows := func(i int) string {
		var s []string
		for _, r := range lines[i]["grid"].(map[string]any)["rows"].([]any) {
			s = append(s, r.(string))
		}
		return strings.Join(s, "/")
	}
	if got := rows(0); got != "...../.SSS./....F/....." {
		t.Errorf("frame 0 = %s", got)
	}
	if got := rows(2); got != "...../..SS./....S/....." {
		t.Errorf("frame 2 = %s", got)
	}
	g0 := lines[0]["grid"].(map[string]any)
	if len(g0["diff"].([]any)) != 0 || g0["unk"].(float64) != 0 {
		t.Errorf("frame 0 grid = %v", g0)
	}
	diff1 := fmt.Sprint(lines[1]["grid"].(map[string]any)["diff"])
	if diff1 != "[[1 1 S .] [1 4 . S]]" {
		t.Errorf("frame 1 diff = %s", diff1)
	}
	diff2 := fmt.Sprint(lines[2]["grid"].(map[string]any)["diff"])
	if diff2 != "[[1 4 S .] [2 4 F S]]" {
		t.Errorf("frame 2 diff = %s", diff2)
	}
	g3 := lines[3]["grid"].(map[string]any)
	if g3["unk"].(float64) != 1 || rows(3) != "...../..SS./....S/?...." {
		t.Errorf("frame 3 = %s unk %v", rows(3), g3["unk"])
	}
	if lines[1]["t"].(float64) != 150.5 || lines[1]["seq"].(float64) != 1 || lines[1]["id"].(float64) != 7 {
		t.Errorf("frame 1 = %v", lines[1])
	}
	end := lines[4]
	if end["ok"] != true || end["done"] != "eof" || end["frames"].(float64) != 4 || end["id"].(float64) != 7 {
		t.Errorf("end = %v", end)
	}
	if _, ok := end["cap"].(map[string]any)["p99"]; !ok {
		t.Errorf("end cap = %v", end["cap"])
	}
}

// 格子中间有一个小点（比如食物画得小）：9 个点里只占 1 个，按多数归背景；占过半才算。
func TestLiveGridVote(t *testing.T) {
	dot := func(img *image.RGBA) { // 第 0 行第 0 格正中 1 像素红点
		img.Set(5+5, 5+5, testColors['F'])
	}
	half := func(img *image.RGBA) { // 第 0 行第 1 格上 2/3 都画成红的
		for y := 6; y < 12; y++ {
			for x := 16; x < 25; x++ {
				img.Set(x, y, testColors['F'])
			}
		}
	}
	dir := writeRec(t, []testFrame{
		{cells: []string{".....", ".....", ".....", "....."}, t: 0, extra: dot},
		{cells: []string{".....", ".....", ".....", "....."}, t: 10, extra: half},
	})
	lines := runReq(t, `{"id": 1, "op": "live", "source": {"dir": "`+dir+`"}, "grid": `+testGrid+`}`)
	r0 := lines[0]["grid"].(map[string]any)["rows"].([]any)[0]
	r1 := lines[1]["grid"].(map[string]any)["rows"].([]any)[0]
	if r0 != "....." || r1 != ".F..." {
		t.Errorf("rows = %v / %v", r0, r1)
	}
}

func TestLiveAreas(t *testing.T) {
	blank := []string{".....", ".....", ".....", "....."}
	paint := func(x0, y0, x1, y1 int, c color.RGBA) func(*image.RGBA) {
		return func(img *image.RGBA) {
			for y := y0; y < y1; y++ {
				for x := x0; x < x1; x++ {
					img.Set(x, y, c)
				}
			}
		}
	}
	noise := func(img *image.RGBA) { // 每个像素差 20：在 tol 以内，不算变
		for i := range img.Pix {
			if i%4 != 3 && img.Pix[i] < 200 {
				img.Pix[i] += 20
			}
		}
	}
	dir := writeRec(t, []testFrame{
		{cells: blank, t: 0},
		{cells: blank, t: 16, extra: paint(0, 0, 30, 50, color.RGBA{255, 255, 255, 255})}, // 左半边变白
		{cells: blank, t: 33, extra: paint(0, 0, 30, 50, color.RGBA{255, 255, 255, 255})}, // 不再变
		{cells: blank, t: 50, extra: noise},
	})
	lines := runReq(t, `{"id": "a", "op": "live", "source": {"dir": "`+dir+`"},
	  "areas": [{"name": "all", "b": [0, 0, 60, 50]}, {"name": "right", "b": [30, 0, 30, 50]}, {"name": "edge", "b": [50, 40, 100, 100]}]}`)
	if len(lines) != 5 {
		t.Fatalf("lines = %v", lines)
	}
	get := func(i int, name, k string) float64 {
		return lines[i]["areas"].(map[string]any)[name].(map[string]any)[k].(float64)
	}
	if get(0, "all", "d") != 0 || get(0, "all", "dp") != 0 {
		t.Errorf("frame 0 = %v", lines[0]["areas"])
	}
	if get(1, "all", "d") != 0.5 || get(1, "all", "dp") != 0.5 || get(1, "right", "d") != 0 {
		t.Errorf("frame 1 = %v", lines[1]["areas"])
	}
	if get(2, "all", "d") != 0.5 || get(2, "all", "dp") != 0 {
		t.Errorf("frame 2 = %v", lines[2]["areas"])
	}
	if get(3, "all", "d") != 0 || get(3, "all", "dp") != 0.5 {
		t.Errorf("frame 3 = %v", lines[3]["areas"])
	}
	if _, ok := lines[0]["grid"]; ok {
		t.Errorf("没要 grid 不该回 grid")
	}
	if lines[4]["id"] != "a" {
		t.Errorf("end = %v", lines[4])
	}
}

func TestLiveSecondsDropAndErrors(t *testing.T) {
	blank := []string{".....", ".....", ".....", "....."}
	dir := writeRec(t, []testFrame{{cells: blank, t: 1000}, {cells: blank, t: 1500}, {cells: blank, t: 1600}, {cells: blank, t: 2600}})
	os.WriteFile(filepath.Join(dir, "001.png"), []byte("坏的"), 0o644)
	lines := runReq(t, `{"id": 2, "op": "live", "seconds": 1, "source": {"dir": "`+dir+`"}, "grid": `+testGrid+`}`)
	if len(lines) != 3 || lines[1]["drop"].(float64) != 1 || lines[1]["t"].(float64) != 1600 {
		t.Fatalf("lines = %v", lines)
	}
	if end := lines[2]; end["done"] != "seconds" || end["frames"].(float64) != 2 || end["dropped"].(float64) != 1 {
		t.Errorf("end = %v", end)
	}
	bad := map[string]string{
		`{"id": 3, "op": "live", "source": {"dir": "` + dir + `"}}`:                                                                               "要给 grid 或 areas",
		`{"id": 3, "op": "live", "source": {"region": [0, 0, 10, 10]}, "areas": [{"name": "a"}]}`:                                                 "window 和 rect",
		`{"id": 3, "op": "live", "source": {"dir": "/没有/这个"}, "grid": ` + testGrid + `}`:                                                          "读不了 index.json",
		`{"id": 3, "op": "live", "source": {"dir": "` + dir + `"}, "grid": {"b": [0, 0, 999, 9], "rows": 1, "cols": 1, "classes": [{"k": "."}]}}`: "grid 不在画面里",
		`{"id": 3, "op": "live", "source": {"dir": "` + dir + `"}, "grid": {"b": [0, 0, 9, 9], "rows": 1, "cols": 1, "classes": [{"k": "ab"}]}}`:  "一个字符",
	}
	for js, want := range bad {
		got := runReq(t, js)
		if len(got) != 1 || got[0]["ok"] != false || !strings.Contains(fmt.Sprint(got[0]["error"]), want) || got[0]["id"].(float64) != 3 {
			t.Errorf("%s → %v", js, got)
		}
	}
}

// startJS 像主循环那样先取出 id，再起 live。
func startJS(ls *lives, js string, emit func(any)) {
	var req request
	json.Unmarshal([]byte(js), &req)
	ls.start([]byte(js), req.ID, emit)
}

// collector：收行（并发安全），第 hold 行回完先卡住，等 release。
type collector struct {
	mu      sync.Mutex
	lines   []map[string]any
	hold    int
	held    chan struct{}
	release chan struct{}
}

func newCollector(hold int) *collector {
	return &collector{hold: hold, held: make(chan struct{}), release: make(chan struct{})}
}

func (c *collector) emit(v any) {
	m := toMap(v)
	c.mu.Lock()
	c.lines = append(c.lines, m)
	n := len(c.lines)
	c.mu.Unlock()
	if n == c.hold {
		close(c.held)
		<-c.release
	}
}

func (c *collector) all() []map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]map[string]any(nil), c.lines...)
}

func toMap(v any) map[string]any {
	b, _ := json.Marshal(v)
	var m map[string]any
	json.Unmarshal(b, &m)
	return m
}

// 一个目录：一张纯色图，index.json 引用它 n 次（t 每帧 +1ms）。
func longRec(t testing.TB, n int) string {
	dir := t.TempDir()
	img := image.NewRGBA(image.Rect(0, 0, 60, 50))
	f, _ := os.Create(filepath.Join(dir, "a.png"))
	png.Encode(f, img)
	f.Close()
	idx := make([]liveFrame, n)
	for i := range idx {
		idx[i] = liveFrame{F: "a.png", T: float64(i)}
	}
	b, _ := json.Marshal(idx)
	os.WriteFile(filepath.Join(dir, "index.json"), b, 0o644)
	return dir
}

func waitDone(t *testing.T, ls *lives) {
	t.Helper()
	done := make(chan struct{})
	go func() { ls.stopAll(); close(done) }()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("live 没停")
	}
}

func TestLiveStop(t *testing.T) {
	dir := longRec(t, 20000)
	req := `{"id": 9, "op": "live", "source": {"dir": "` + dir + `"}, "areas": [{"name": "a", "b": [0, 0, 10, 10]}]}`
	ls := newLives()
	c := newCollector(1)
	startJS(ls, req, c.emit)
	<-c.held // 第一帧回完卡住：live 还在跑
	busy := newCollector(0)
	startJS(ls, req, busy.emit)
	if b := busy.all(); len(b) != 1 || b[0]["ok"] != false || b[0]["id"].(float64) != 9 {
		t.Errorf("同 id 再起 = %v", b)
	}
	ls.stop(request{ID: json.RawMessage("10")}, json.RawMessage("9"), c.emit)
	ls.stop(request{ID: json.RawMessage("11")}, json.RawMessage("9"), c.emit) // 停两次：第二次回「没有」，不会关两次
	// stop 以后、结尾还没回：同 id 再起回错
	startJS(ls, req, busy.emit)
	if b := busy.all(); len(b) != 2 || b[1]["ok"] != false {
		t.Errorf("stop 后结尾前同 id 再起 = %v", b)
	}
	close(c.release)
	ls.wait.Wait()
	lines := c.all()
	// 顺序：第一帧、stop 的回执（10 ok、11 不 ok）、结尾
	var order []string
	for _, l := range lines {
		switch {
		case l["seq"] != nil:
			order = append(order, "帧")
		case l["done"] != nil:
			order = append(order, fmt.Sprintf("结尾:%v %v", l["done"], l["frames"]))
		default:
			order = append(order, fmt.Sprintf("回执:%v %v", l["id"], l["ok"]))
		}
	}
	if got := strings.Join(order, " "); got != "帧 回执:10 true 回执:11 false 结尾:stop 1" {
		t.Errorf("顺序 = %s", got)
	}
	// 结尾回完以后同 id 能再起，而且停得下来（旧的收尾不会把新的登记删掉）
	c2 := newCollector(1)
	startJS(ls, req, c2.emit)
	<-c2.held
	ls.stop(request{ID: json.RawMessage("12")}, json.RawMessage("9"), c2.emit)
	close(c2.release)
	waitDone(t, ls)
	l2 := c2.all()
	if l2[1]["ok"] != true || l2[len(l2)-1]["done"] != "stop" {
		t.Errorf("再起的那个 = %v", l2[len(l2)-1])
	}
}

// stdin 关了（stopAll）：在跑的 live 回完 done stop 的结尾。
func TestLiveStopAll(t *testing.T) {
	dir := longRec(t, 20000)
	ls := newLives()
	c := newCollector(1)
	startJS(ls, `{"id": "x", "op": "live", "source": {"dir": "`+dir+`"}, "areas": [{"name": "a", "b": [0, 0, 10, 10]}]}`, c.emit)
	<-c.held
	close(c.release)
	waitDone(t, ls)
	l := c.all()
	if end := l[len(l)-1]; end["done"] != "stop" || end["id"] != "x" {
		t.Errorf("end = %v", end)
	}
}

// rows、cols 很大（乘起来会绕回）：回错，不 panic。
func TestLiveGridLimits(t *testing.T) {
	cls := []liveClass{{K: ".", RGB: [3]int{0, 0, 0}}}
	for _, g := range []liveGrid{
		{B: [4]float64{0, 0, 60, 50}, Rows: 1 << 32, Cols: 1 << 32, Classes: cls},
		{B: [4]float64{0, 0, 60, 50}, Rows: 129, Cols: 1, Classes: cls},
		{B: [4]float64{0, 0, 60, 50}, Rows: 1, Cols: 1, Classes: make([]liveClass, 17)},
	} {
		if _, err := newGridReader(&g, 60, 50); err == nil {
			t.Errorf("rows %d cols %d classes %d 没回错", g.Rows, g.Cols, len(g.Classes))
		}
	}
	got := runReq(t, `{"id": 5, "op": "live", "source": {"dir": "`+longRec(t, 2)+`"}, "grid": {"b": [0, 0, 60, 50], "rows": 4294967296, "cols": 4294967296, "classes": [{"k": ".", "rgb": [0, 0, 0]}]}}`)
	if len(got) != 1 || got[0]["ok"] != false || got[0]["id"].(float64) != 5 {
		t.Errorf("got = %v", got)
	}
}

// live 里出了意外（panic）：只结束这一个 live，回带 id 的错误结尾。
func TestLivePanicRecovered(t *testing.T) {
	ls := newLives()
	c := newCollector(0)
	startJS(ls, `{"id": 6, "op": "live", "source": {"dir": "`+longRec(t, 3)+`"}, "areas": [{"name": "a", "b": [0, 0, 10, 10]}]}`, func(v any) {
		if m := toMap(v); m["seq"] != nil {
			panic("回不了行")
		}
		c.emit(v)
	})
	ls.wait.Wait()
	l := c.all()
	if len(l) != 1 || l[0]["ok"] != false || l[0]["id"].(float64) != 6 || !strings.Contains(fmt.Sprint(l[0]["error"]), "回不了行") {
		t.Errorf("got = %v", l)
	}
}

// 主循环认得 id、live 自己的字段类型不对：回错带 id。
func TestLiveParseErrorKeepsID(t *testing.T) {
	got := runReq(t, `{"id": 7, "op": "live", "seconds": "10", "source": {"dir": "/x"}, "areas": [{"name": "a", "b": [0,0,1,1]}]}`)
	if len(got) != 1 || got[0]["ok"] != false || got[0]["id"].(float64) != 7 {
		t.Errorf("got = %v", got)
	}
}

// 同一个 k 给两种代表色：按 k 合起来计票。
func TestLiveGridSameKeyMerged(t *testing.T) {
	w, h := 30, 30
	img := &rgb{w: w, h: h, pix: make([]byte, w*h*3)}
	// 9 个取样点（x、y 取 9、15、21）：4 个一种绿、4 个另一种绿、正中 1 个高光（哪类都不像）
	for y := range h {
		for x := range w {
			i := (y*w + x) * 3
			switch {
			case x/6 == 2 && y/6 == 2:
				img.pix[i], img.pix[i+1], img.pix[i+2] = 255, 255, 255
			case (x/6+y/6)%2 == 0:
				img.pix[i], img.pix[i+1], img.pix[i+2] = 60, 200, 120
			default:
				img.pix[i], img.pix[i+1], img.pix[i+2] = 40, 140, 90
			}
		}
	}
	g := &liveGrid{B: [4]float64{0, 0, 30, 30}, Rows: 1, Cols: 1, Tol: 20,
		Classes: []liveClass{{K: "S", RGB: [3]int{60, 200, 120}}, {K: "S", RGB: [3]int{40, 140, 90}}}}
	r, err := newGridReader(g, w, h)
	if err != nil {
		t.Fatal(err)
	}
	if rows, _, _ := r.read(img); rows[0] != "S" {
		t.Errorf("rows = %v", rows)
	}
}

// grid 不给 tol：按 60。
func TestLiveGridTolDefault(t *testing.T) {
	img := &rgb{w: 10, h: 10, pix: make([]byte, 300)}
	for i := range img.pix {
		img.pix[i] = 40 // 代表色是 20：差 20×√3 ≈ 35
	}
	var g liveGrid
	json.Unmarshal([]byte(`{"b": [0,0,10,10], "rows": 1, "cols": 1, "classes": [{"k": ".", "rgb": [20,20,20]}]}`), &g)
	r, _ := newGridReader(&g, 10, 10)
	if rows, _, unk := r.read(img); unk != 0 || rows[0] != "." {
		t.Errorf("rows=%v unk=%d", rows, unk)
	}
}

// areas：同名、太多块、整块在画面外，都回错。
func TestLiveAreaErrors(t *testing.T) {
	dir := longRec(t, 3)
	var many []string
	for i := range 17 {
		many = append(many, fmt.Sprintf(`{"name": "a%d", "b": [0,0,10,10]}`, i))
	}
	for areas, want := range map[string]string{
		`[{"name": "a", "b": [0,0,10,10]}, {"name": "a", "b": [20,20,10,10]}]`: "重名",
		"[" + strings.Join(many, ",") + "]":                                    "最多",
		`[{"name": "a", "b": [100,100,10,10]}]`:                                "不在画面里",
	} {
		got := runReq(t, `{"id": 1, "op": "live", "source": {"dir": "`+dir+`"}, "areas": `+areas+`}`)
		if len(got) != 1 || got[0]["ok"] != false || !strings.Contains(fmt.Sprint(got[0]["error"]), want) {
			t.Errorf("%s → %v", want, got)
		}
	}
}

// 一帧都读不了：ok，frames 0，dropped 是帧数。
func TestLiveNoReadableFrame(t *testing.T) {
	dir := longRec(t, 3)
	os.WriteFile(filepath.Join(dir, "a.png"), []byte("坏的"), 0o644)
	got := runReq(t, `{"id": 1, "op": "live", "source": {"dir": "`+dir+`"}, "areas": [{"name": "a", "b": [0,0,10,10]}]}`)
	if len(got) != 1 || got[0]["ok"] != true || got[0]["frames"].(float64) != 0 || got[0]["dropped"].(float64) != 3 {
		t.Errorf("got = %v", got)
	}
}

// 认一帧的耗时：40×30 的盘、4 类，要远低于 2 ms。
func BenchmarkGridRead(b *testing.B) {
	w, h := 800, 600
	img := &rgb{w: w, h: h, pix: make([]byte, w*h*3)}
	for i := range img.pix {
		img.pix[i] = byte(i * 7)
	}
	g := &liveGrid{B: [4]float64{0, 0, 800, 600}, Rows: 30, Cols: 40, Tol: 60,
		Classes: []liveClass{{K: ".", RGB: [3]int{20, 20, 20}}, {K: "S", RGB: [3]int{60, 200, 120}}, {K: "F", RGB: [3]int{230, 70, 60}}, {K: "H", RGB: [3]int{250, 250, 90}}}}
	r, err := newGridReader(g, w, h)
	if err != nil {
		b.Fatal(err)
	}
	for b.Loop() {
		r.read(img)
	}
}

// 上限下最坏的情况（4K 帧）：grid 128×128、16 种代表色；areas 16 块整屏。
func benchImg() *rgb {
	w, h := 3840, 2160
	img := &rgb{w: w, h: h, pix: make([]byte, w*h*3)}
	for i := range img.pix {
		img.pix[i] = byte(i * 7)
	}
	return img
}

func BenchmarkGridMax4K(b *testing.B) {
	img := benchImg()
	g := &liveGrid{B: [4]float64{0, 0, 3840, 2160}, Rows: liveMaxRows, Cols: liveMaxRows, Tol: 60}
	for k := range liveMaxClasses {
		g.Classes = append(g.Classes, liveClass{K: string(rune('A' + k)), RGB: [3]int{k * 16, 255 - k*16, k * 8}})
	}
	r, err := newGridReader(g, img.w, img.h)
	if err != nil {
		b.Fatal(err)
	}
	for b.Loop() {
		r.read(img)
	}
}

func benchAreas(b *testing.B, n int) {
	img := benchImg()
	var rs []*areaReader
	for k := range n {
		a, err := newAreaReader(liveArea{Name: fmt.Sprint(k), B: [4]float64{0, 0, 3840, 2160}}, img.w, img.h)
		if err != nil {
			b.Fatal(err)
		}
		rs = append(rs, a)
	}
	for b.Loop() {
		for _, a := range rs {
			a.read(img)
		}
	}
}

func BenchmarkArea4K1(b *testing.B)   { benchAreas(b, 1) }
func BenchmarkArea4KMax(b *testing.B) { benchAreas(b, liveMaxAreas) }

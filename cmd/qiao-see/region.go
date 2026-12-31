package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// 截一块就地认（op "region"，协议见 main.go 开头）：按窗口号截窗口里的一块矩形，不编码成图片文件，
// 直接在内存里认块、识字、算缩小指纹，要的话把像素原样回给宿主。
//
// 截图那一层是 grabber：Mac 上是 grab_darwin.go（系统接口），Windows 和别的系统先回「还不支持」，
// 测试里换成程序画的帧（region_test.go）。

// winRect：窗口在屏幕上的位置和大小（点）。
type winRect struct{ x, y, w, h float64 }

// grabber：截图那一层。deadline 是这次截图最晚什么时候要回（要等系统回调的照这个等）。
type grabber interface {
	// window：窗口在屏幕上的位置（点）。窗口没了回 errNoWindow。
	window(id uint32) (winRect, error)
	// capture：截这个窗口里 r 这一块（窗口里的点，已经夹在窗口里、是整数）。
	// scale 是每点几个像素：截之前就知道的给出来（回的图要和 rect × scale 对得上），不知道给 0（按图的宽算）。
	capture(id uint32, win winRect, r [4]float64, deadline time.Time) (img *rgb, scale float64, err error)
}

// permChecker：能先查录屏权限的 grabber（Mac：CGPreflightScreenCaptureAccess，不弹框）。live 起之前查一次。
type permChecker interface{ permitted() error }

// scaleHinter：截之前就知道每点几个像素的 grabber（用来先判断 rect 大不大）；不实现的按 2 算。
type scaleHinter interface{ hintScale() float64 }

// grabErr：截不到的原因。code 给宿主分情况（见 main.go 开头），msg 是给人看的。
type grabErr struct{ code, msg string }

func (e *grabErr) Error() string { return e.msg }

var (
	errNoWindow    = &grabErr{"window", "窗口没了"}
	errNoPermit    = &grabErr{"permission", "没有录屏权限"}
	errEmptyShot   = &grabErr{"empty", "截回来是空图"}
	errUnsupported = &grabErr{"unsupported", "这台电脑还不支持"}
	errGrabTimeout = &grabErr{"timeout", "截图超时"}
	errGrabBusy    = &grabErr{"timeout", "上一次截图还没回"}
	errTooLarge    = &grabErr{"toolarge", "rect 太大"}
)

// regionBudget：截图一步（查窗口位置 + 截）最多等多久。宿主等一条回复 2.5 秒，后面还排着认块、识字。
var regionBudget = 1500 * time.Millisecond

// regionMaxPixels：一块最多多少像素（截之前按每点 2 像素估一次，截回来再按实际的查一次）。比 maxPixels（宿主发来的整屏）
// 小：这里一份像素要在截图、RGB、缩图、回写几处各放一份。4096 × 4096 够一块盘（2 倍屏 2048 × 2048 点），
// 整个 4K 窗口就超了：回 toolarge，宿主退回整窗截图。
const regionMaxPixels = 4096 * 4096

// errGrabYield：live 这一拍没去截（region 在截或在等、上一张卡着没回），算丢一帧。不回给宿主。
var errGrabYield = &grabErr{"busy", "这一拍让给别的截图"}

// grabGate：同一时间只截一张（op "region" 和 live 共用，系统的截图接口不叠着调）。
//   - region 先登记「在等」再排队，最多等到它自己的 regionBudget；live 看到有 region 在等就让出这一拍，
//     所以 region 最多等 live 截完手上的那一张（约一帧的截图耗时），不会被连续截饿死。
//   - live 只试一下（不排队）：拿不到就丢这一帧、等下一拍，所以 live 也不会排在 region 后面越拖越晚。
//   - 一张截了超过它的期限还没回（系统那边卡着）：在它回来前，region 直接回超时（不叠着等），live 每拍都让出。
//   - 截到一半不会被打断：截图那一层一次只有一个调用。
type grabGate struct {
	slot    chan struct{} // 容量 1：拿到就是在截
	waiting atomic.Int32  // 在排队的 region 数
	mu      sync.Mutex
	stuck   *grabHold // 超时没回的那一张
}

type grabHold struct{ released bool }

var gate = &grabGate{slot: make(chan struct{}, 1)}

func (g *grabGate) isStuck() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.stuck != nil
}

// take：wait 为 true 时排队到 deadline（region），否则只试一下（live）。拿不到回 nil。
func (g *grabGate) take(wait bool, deadline time.Time) *grabHold {
	if g.isStuck() {
		return nil
	}
	if !wait {
		if g.waiting.Load() > 0 {
			return nil
		}
		select {
		case g.slot <- struct{}{}:
			return &grabHold{}
		default:
			return nil
		}
	}
	g.waiting.Add(1)
	defer g.waiting.Add(-1)
	t := time.NewTimer(time.Until(deadline))
	defer t.Stop()
	select {
	case g.slot <- struct{}{}:
		return &grabHold{}
	case <-t.C:
		return nil
	}
}

func (g *grabGate) give(h *grabHold) {
	g.mu.Lock()
	defer g.mu.Unlock()
	h.released = true
	if g.stuck == h {
		g.stuck = nil
	}
	<-g.slot
}

// markStuck：h 过了期限还没回。
func (g *grabGate) markStuck(h *grabHold) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !h.released {
		g.stuck = h
	}
}

// frameGrab：不截屏，从一张整窗的图上取（测试注入程序画的帧；带 regionframe 编译时可以从 QIAO_SEE_REGION_FRAME 读）。
// 窗口在屏幕上的 (0, 0)，大小是图的像素 ÷ scale。
type frameGrab struct {
	frame func() (*rgb, error)
	scale float64
}

func (g *frameGrab) hintScale() float64 { return g.scale }

func (g *frameGrab) window(uint32) (winRect, error) {
	m, err := g.frame()
	if err != nil {
		return winRect{}, err
	}
	if m == nil {
		return winRect{}, errNoWindow
	}
	return winRect{0, 0, float64(m.w) / g.scale, float64(m.h) / g.scale}, nil
}

func (g *frameGrab) capture(_ uint32, _ winRect, r [4]float64, _ time.Time) (*rgb, float64, error) {
	m, err := g.frame()
	if err != nil {
		return nil, 0, err
	}
	if m == nil {
		return nil, 0, errNoWindow
	}
	x, y := int(math.Round(r[0]*g.scale)), int(math.Round(r[1]*g.scale))
	out, err := m.crop(x, y, int(math.Round((r[0]+r[2])*g.scale))-x, int(math.Round((r[1]+r[3])*g.scale))-y)
	if err != nil {
		return nil, 0, errEmptyShot
	}
	return out, g.scale, nil
}

// frameFromEnv：认不认 QIAO_SEE_REGION_FRAME。正式版（宿主 go build，不带 tag）是 false：环境变量里有也照样真截屏；
// 带 -tags regionframe 编出来的（复审、量耗时的脚本用）才认（region_frame.go）。
var frameFromEnv = false

// regionGrabber：平时真截屏（sysGrab）。frameFromEnv 时 QIAO_SEE_REGION_FRAME=图 从这张图取
// （按文件的修改时间和大小缓存，换了图下一次请求就用新的）。
func regionGrabber() grabber {
	path := os.Getenv("QIAO_SEE_REGION_FRAME")
	if !frameFromEnv || path == "" {
		return sysGrab
	}
	scale := 2.0
	if v, err := strconv.ParseFloat(os.Getenv("QIAO_SEE_REGION_SCALE"), 64); err == nil && v > 0 && v <= 8 {
		scale = v
	}
	var mu sync.Mutex
	var cached *rgb
	var stamp time.Time
	var size int64 = -1
	return &frameGrab{scale: scale, frame: func() (*rgb, error) {
		mu.Lock()
		defer mu.Unlock()
		st, err := os.Stat(path)
		if err != nil {
			return nil, &grabErr{"error", "读不了 QIAO_SEE_REGION_FRAME 的图"}
		}
		if cached != nil && st.ModTime().Equal(stamp) && st.Size() == size {
			return cached, nil
		}
		m, err := loadRGB(path)
		if err != nil {
			return nil, &grabErr{"error", "读不了 QIAO_SEE_REGION_FRAME 的图"}
		}
		cached, stamp, size = m, st.ModTime(), st.Size()
		return m, nil
	}}
}

type regionReq struct {
	ID      json.RawMessage `json:"id"`
	Window  json.RawMessage `json:"window"`
	Rect    []float64       `json:"rect"`
	Tiles   bool            `json:"tiles"`
	Text    bool            `json:"text"`
	Pixels  json.RawMessage `json:"pixels"`
	MinUnit float64         `json:"minUnit"`
	Sharp   float64         `json:"sharp"`   // 识字：每点不到这么多像素的，先放大到这么多再认（1 倍屏上的小字认不准）
	Playing bool            `json:"playing"` // 宿主说程序在玩这一盘：认不出时不走挡假盘的门再认一遍（findTilesPlay）
}

// printW：缩小指纹的宽（像素），和宿主 lib/run.js 的 PRINT_W 一样。
const printW = 160

// windowID 认窗口号：数字或数字的字符串（dsh-cua 的 windowId 是字符串）。
func windowID(raw json.RawMessage) (uint32, bool) {
	s := strings.Trim(strings.TrimSpace(string(raw)), `"`)
	v, err := strconv.ParseUint(s, 10, 32)
	return uint32(v), err == nil && v > 0
}

// pixelsWant：pixels 不给、null、false 回 0（不要）；true 回 -1（原样大小）；1～8192 的数 N 回 N（四舍五入，缩到 N 像素宽，
// 比这块窄就不缩）。别的回 false。
func pixelsWant(raw json.RawMessage) (int, bool) {
	s := strings.TrimSpace(string(raw))
	switch s {
	case "", "null", "false":
		return 0, true
	case "true":
		return -1, true
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || v < 1 || v > 8192 {
		return 0, false
	}
	return int(math.Round(v)), true
}

// clipRect：rect（窗口里的点）取成整数点、夹在窗口里。夹完没有了回 false。
func clipRect(r []float64, win winRect) ([4]float64, bool) {
	if len(r) != 4 || !(r[2] > 0) || !(r[3] > 0) {
		return [4]float64{}, false
	}
	for _, v := range r {
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return [4]float64{}, false
		}
	}
	x0, y0 := math.Max(0, math.Floor(r[0])), math.Max(0, math.Floor(r[1]))
	x1, y1 := math.Min(math.Floor(win.w), math.Ceil(r[0]+r[2])), math.Min(math.Floor(win.h), math.Ceil(r[1]+r[3]))
	if x1-x0 < 1 || y1-y0 < 1 {
		return [4]float64{}, false
	}
	return [4]float64{x0, y0, x1 - x0, y1 - y0}, true
}

// shot：截图一步的结果。
type shot struct {
	win   winRect
	r     [4]float64
	img   *rgb
	scale float64
	err   error
}

// grabRegion：op "region" 截一块：排队（见 grabGate）+ 查窗口位置、夹 rect、截，一共最多等 regionBudget；
// 超时回 timeout（那一张截完前，后面的请求也回 timeout）。
func grabRegion(g grabber, id uint32, rect []float64) shot {
	return grabWith(g, id, rect, true)
}

// grabLive：live 截一拍：不排队，轮不到回 errGrabYield；截的那一步同样最多等 regionBudget。
func grabLive(g grabber, id uint32, rect []float64) shot {
	return grabWith(g, id, rect, false)
}

func grabWith(g grabber, id uint32, rect []float64, wait bool) shot {
	deadline := time.Now().Add(regionBudget)
	h := gate.take(wait, deadline)
	if h == nil {
		if !wait {
			return shot{err: errGrabYield}
		}
		if gate.isStuck() {
			return shot{err: errGrabBusy}
		}
		return shot{err: errGrabTimeout}
	}
	done := make(chan shot, 1)
	go func() {
		defer gate.give(h)
		var s shot
		defer func() {
			if r := recover(); r != nil {
				s = shot{err: &grabErr{"error", fmt.Sprint("截图出错：", r)}}
			}
			done <- s
		}()
		s = grabOnce(g, id, rect, deadline)
	}()
	t := time.NewTimer(time.Until(deadline))
	defer t.Stop()
	select {
	case s := <-done:
		return s
	case <-t.C:
		gate.markStuck(h)
		return shot{err: errGrabTimeout}
	}
}

func grabOnce(g grabber, id uint32, rect []float64, deadline time.Time) shot {
	wr, err := g.window(id)
	if err != nil {
		return shot{err: err}
	}
	if !(wr.w > 0) || !(wr.h > 0) {
		return shot{err: errNoWindow}
	}
	r, ok := clipRect(rect, wr)
	if !ok {
		return shot{err: &grabErr{"rect", "rect 不在窗口里"}}
	}
	hint := 2.0
	if h, ok := g.(scaleHinter); ok && h.hintScale() > 0 {
		hint = h.hintScale()
	}
	if r[2]*r[3]*hint*hint > regionMaxPixels {
		return shot{err: errTooLarge}
	}
	img, scale, err := g.capture(id, wr, r, deadline)
	if err != nil {
		return shot{err: err}
	}
	if img == nil || img.w < 1 || img.h < 1 || len(img.pix) != img.w*img.h*3 {
		return shot{err: errEmptyShot}
	}
	if img.w*img.h > regionMaxPixels {
		return shot{err: errTooLarge}
	}
	// 截回来的大小要和 rect × 每点几像素对得上（差 1 像素以内），不然坐标会悄悄错。
	if !(scale > 0) {
		scale = float64(img.w) / r[2]
	}
	if scale < 0.5 || scale > 8 || math.Abs(float64(img.w)-r[2]*scale) > 1 || math.Abs(float64(img.h)-r[3]*scale) > 1 {
		return shot{err: &grabErr{"format", fmt.Sprintf("截回来 %d×%d 像素，和 rect %v×%v 点对不上", img.w, img.h, r[2], r[3])}}
	}
	return shot{win: wr, r: r, img: img, scale: scale}
}

// handleRegion：op "region" 的请求。回 JSON 那一行，和要紧跟着写出去的像素（不要像素时是 nil）。
// text 是取识字模型的（-tiles 起的进程回错）。
func handleRegion(line []byte, g grabber, text func() (*engine, error)) (out map[string]any, tail []byte) {
	var req regionReq
	bad := json.Unmarshal(line, &req)
	id := any(nil)
	if len(req.ID) > 0 {
		id = req.ID
	}
	fail := func(code, msg string) (map[string]any, []byte) {
		return map[string]any{"id": id, "ok": false, "code": code, "error": msg}, nil
	}
	// 认块、识字是另起的 goroutine：这里出了错也等它们停下再回（不然它们还在用这张图、用识字模型，下一条请求又开始了）。
	var wg sync.WaitGroup
	defer func() {
		if r := recover(); r != nil {
			wg.Wait()
			out, tail = fail("error", fmt.Sprint("截一块出错：", r))
		}
	}()
	if bad != nil {
		return fail("request", "请求的字段类型不对")
	}
	win, ok := windowID(req.Window)
	if !ok {
		return fail("request", "window 不对")
	}
	if len(req.Rect) != 4 {
		return fail("request", "rect 要 [x, y, w, h]")
	}
	pw, ok := pixelsWant(req.Pixels)
	if !ok {
		return fail("request", "pixels 要 true、false 或 1～8192 的宽度")
	}
	cr, err := parseCells(line) // 逐格识字（cells.go）
	if err != nil {
		return fail("request", err.Error())
	}
	var eng *engine
	if req.Text || cr != nil {
		e, err := text()
		if err != nil {
			return fail("text", err.Error())
		}
		eng = e
	}
	t0 := time.Now()
	s := grabRegion(g, win, req.Rect)
	if s.err != nil {
		return failGrab(fail, s.err)
	}
	img, r, wr, scale := s.img, s.r, s.win, s.scale
	tCap := time.Since(t0)
	// 坐标：认块、识字照原来的 op，用整窗截图的像素（宿主按 size[0] / 窗口宽 换回点，不用改）；
	// 这一块的左上角在整窗截图上的像素是 ox, oy。
	ox, oy := int(math.Round(r[0]*scale)), int(math.Round(r[1]*scale))
	fullW, fullH := int(math.Ceil(wr.w*scale-1e-6)), int(math.Ceil(wr.h*scale-1e-6))
	msMap := map[string]float64{"cap": ms(tCap)}
	out = map[string]any{
		"id": id, "ok": true, "window": win, "rect": r,
		"size": [2]int{img.w, img.h}, "scale": math.Round(scale*1e4) / 1e4, "full": [2]int{fullW, fullH},
	}
	// 认块、识字各用各的，同时跑。
	type part struct {
		v  map[string]any
		ms float64
	}
	var tilesCh, textCh chan part
	var cellsCh chan cellsPart
	if req.Tiles {
		tilesCh = make(chan part, 1)
		wg.Add(1)
		go func() {
			defer wg.Done()
			t := time.Now()
			v := regionTiles(img, ox, oy, fullW, fullH, req.MinUnit, req.Playing)
			tilesCh <- part{v, ms(time.Since(t))}
		}()
	}
	if eng != nil {
		// 整块识字、逐格识字用同一套模型：一个接一个跑。
		if req.Text {
			textCh = make(chan part, 1)
		}
		if cr != nil {
			cellsCh = make(chan cellsPart, 1)
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			if textCh != nil {
				t := time.Now()
				v := map[string]any(nil)
				if z := req.Sharp / scale; z > 1.01 && z <= 4 && float64(img.w*img.h)*z*z <= regionMaxPixels {
					// 放大的这一块自己当一张整图检测：照整窗的比例缩回去就白放大了。
					big := growTo(img, int(math.Round(float64(img.w)*z)))
					v = regionTextAt(eng, big, 0, 0, big.w, big.h, float64(ox)*z, float64(oy)*z, int(math.Round(float64(fullW)*z)), int(math.Round(float64(fullH)*z)))
				} else {
					v = regionText(eng, img, ox, oy, fullW, fullH)
				}
				textCh <- part{v, ms(time.Since(t))}
			}
			if cellsCh != nil {
				cellsCh <- readCells(eng, img, r, scale, fullW, fullH, cr)
			}
		}()
	}
	t1 := time.Now()
	out["print"] = printOfImg(img)
	msMap["print"] = ms(time.Since(t1))
	if regionHook != nil {
		regionHook()
	}
	if pw != 0 {
		t2 := time.Now()
		px := img
		if pw > 0 && pw < img.w {
			px = shrinkTo(img, pw)
		}
		tail = px.pix
		out["bytes"] = len(tail)
		out["pixels"] = map[string]int{"width": px.w, "height": px.h, "channels": 3}
		msMap["pack"] = ms(time.Since(t2))
	}
	if tilesCh != nil {
		p := <-tilesCh
		out["tiles"], msMap["tiles"] = p.v, p.ms
	}
	if textCh != nil {
		p := <-textCh
		out["text"], msMap["text"] = p.v, p.ms
	}
	if cellsCh != nil {
		p := <-cellsCh
		out["cells"], msMap["cells"] = p.v, p.ms
	}
	msMap["all"] = ms(time.Since(t0))
	out["ms"] = msMap
	return out, tail
}

// regionHook：测试用（认块、识字起了以后、回之前调一下，测这时出错会不会等它们停下）。平时是 nil。
var regionHook func()

func failGrab(fail func(code, msg string) (map[string]any, []byte), err error) (map[string]any, []byte) {
	var ge *grabErr
	if errors.As(err, &ge) {
		return fail(ge.code, ge.msg)
	}
	return fail("error", "截不到："+err.Error())
}

// regionTiles：照 op "tiles" 认块，回的样子也一样（位置是整窗截图的像素，size 是整窗截图的大小）。
func regionTiles(img *rgb, ox, oy, fullW, fullH int, minUnit float64, playing bool) (out map[string]any) {
	defer func() {
		if r := recover(); r != nil {
			out = map[string]any{"ok": false, "error": fmt.Sprint("认图块出错：", r)}
		}
	}()
	res := findTilesPlay(img, int(math.Round(minUnit)), playing)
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
	out = map[string]any{"ok": true, "size": [2]int{fullW, fullH}, "unit": res.Unit, "tiles": res.Tiles, "types": res.Types}
	if res.Slot != nil {
		out["slot"] = res.Slot
	}
	return out
}

// regionText：照默认识字 op 读这一块（不和上一张比），回的样子也一样（w、h 是整窗截图的大小，位置是整窗截图的像素）。
func regionText(e *engine, img *rgb, ox, oy, fullW, fullH int) map[string]any {
	return regionTextAt(e, img, ox, oy, fullW, fullH, float64(ox), float64(oy), fullW, fullH)
}

// regionTextAt：atX, atY 是回去的坐标从哪里算起，outW、outH 是那个坐标下整窗多大（放大了再认的和检测用的不一样）。
func regionTextAt(e *engine, img *rgb, ox, oy, fullW, fullH int, atX, atY float64, outW, outH int) (out map[string]any) {
	defer func() {
		if r := recover(); r != nil {
			out = map[string]any{"ok": false, "error": fmt.Sprint("识字出错：", r)}
		}
	}()
	e.det.spent, e.rec.spent = 0, 0
	t1 := time.Now()
	boxes, seeds, err := e.detectIn(img, ox, oy, fullW, fullH)
	if err != nil {
		return map[string]any{"ok": false, "error": "识字出错"}
	}
	t2 := time.Now()
	found, err := e.recognizeAll(img, boxes, seeds, nil)
	if err != nil {
		return map[string]any{"ok": false, "error": "识字出错"}
	}
	t3 := time.Now()
	lines := toLines(img, found, atX, atY)
	if lines == nil {
		lines = []outLine{}
	}
	return map[string]any{
		"ok": true, "w": outW, "h": outH, "lines": lines,
		"parts": map[string]float64{
			"det": ms(t2.Sub(t1)), "detRun": ms(e.det.spent), "rec": ms(t3.Sub(t2)), "recRun": ms(e.rec.spent), "ink": ms(time.Since(t3)),
		},
	}
}

// growTo 把图放大到 W 像素宽（高按比例）：双三次（Catmull-Rom），笔画边上不糊。W 不比图宽就原样回。
func growTo(m *rgb, W int) *rgb {
	if W <= m.w {
		return m
	}
	H := max(1, int(math.Round(float64(m.h)*float64(W)/float64(m.w))))
	type tap struct {
		at [4]int
		k  [4]float32
	}
	taps := func(n, N int) []tap {
		out := make([]tap, N)
		for i := range out {
			c := (float64(i)+0.5)*float64(n)/float64(N) - 0.5
			f := math.Floor(c)
			t := c - f
			k := [4]float64{((-0.5*t+1)*t - 0.5) * t, (1.5*t-2.5)*t*t + 1, ((-1.5*t+2)*t + 0.5) * t, (0.5*t - 0.5) * t * t}
			for j := range k {
				out[i].at[j], out[i].k[j] = min(n-1, max(0, int(f)-1+j)), float32(k[j])
			}
		}
		return out
	}
	xs, ys := taps(m.w, W), taps(m.h, H)
	mid := make([]float32, W*m.h*3)
	par(m.h, func(a, b int) {
		for y := a; y < b; y++ {
			row, to := m.pix[y*m.w*3:(y+1)*m.w*3], mid[y*W*3:(y+1)*W*3]
			for x, t := range xs {
				for c := 0; c < 3; c++ {
					to[x*3+c] = t.k[0]*float32(row[t.at[0]*3+c]) + t.k[1]*float32(row[t.at[1]*3+c]) + t.k[2]*float32(row[t.at[2]*3+c]) + t.k[3]*float32(row[t.at[3]*3+c])
				}
			}
		}
	})
	out := &rgb{w: W, h: H, pix: make([]byte, W*H*3)}
	par(H, func(a, b int) {
		for y := a; y < b; y++ {
			t, n := ys[y], W*3
			r0, r1, r2, r3 := mid[t.at[0]*n:][:n], mid[t.at[1]*n:][:n], mid[t.at[2]*n:][:n], mid[t.at[3]*n:][:n]
			to := out.pix[y*n:][:n]
			for x := range to {
				to[x] = byte(min(255, max(0, t.k[0]*r0[x]+t.k[1]*r1[x]+t.k[2]*r2[x]+t.k[3]*r3[x]+0.5)))
			}
		}
	})
	return out
}

// shrinkTo 把图按面积平均缩到 W 像素宽（高按比例，四舍五入，至少 1）。W 不比图窄就原样回。
func shrinkTo(m *rgb, W int) *rgb {
	if W >= m.w || W < 1 {
		return m
	}
	H := max(1, int(math.Round(float64(m.h)*float64(W)/float64(m.w))))
	out := &rgb{w: W, h: H, pix: make([]byte, W*H*3)}
	xs := make([]int, W+1)
	for i := range xs {
		xs[i] = i * m.w / W
	}
	par(H, func(a, b int) {
		for y := a; y < b; y++ {
			y0, y1 := y*m.h/H, max(y*m.h/H+1, (y+1)*m.h/H)
			for x := 0; x < W; x++ {
				x0, x1 := xs[x], max(xs[x]+1, xs[x+1])
				var r, g, bb, n int
				for sy := y0; sy < y1; sy++ {
					row := m.pix[(sy*m.w+x0)*3 : (sy*m.w+x1)*3]
					for i := 0; i < len(row); i += 3 {
						r += int(row[i])
						g += int(row[i+1])
						bb += int(row[i+2])
					}
					n += x1 - x0
				}
				o := (y*W + x) * 3
				out.pix[o], out.pix[o+1], out.pix[o+2] = byte((r+n/2)/n), byte((g+n/2)/n), byte((bb+n/2)/n)
			}
		}
	})
	return out
}

// printOfImg：这一块的缩小指纹，和宿主 printOf 一样缩到 printW 宽（比这窄不缩）、高按比例；
// 只回亮度（一个通道，宿主 printChange 认 channels 1），data 是 base64。
func printOfImg(m *rgb) map[string]any {
	s := shrinkTo(m, printW)
	lum := make([]byte, s.w*s.h)
	for i := range lum {
		r, g, b := int(s.pix[i*3]), int(s.pix[i*3+1]), int(s.pix[i*3+2])
		lum[i] = byte((r*299 + g*587 + b*114 + 500) / 1000)
	}
	return map[string]any{"width": s.w, "height": s.h, "channels": 1, "data": base64.StdEncoding.EncodeToString(lum)}
}

// pixOrder：一个像素 4 个字节里 R、G、B、A 各在第几个（A 是 -1：没有透明度）；premul：颜色是不是预乘过 alpha。
type pixOrder struct {
	off    [4]int
	premul bool
}

// packedToRGB：系统给的 32 位像素（每行 stride 字节）→ rgb。预乘过的半透明像素先除回去再丢掉 alpha
// （和老路一样：截图编 PNG 时去了预乘，宿主解 PNG 时只丢 alpha）。
// 第二个返回值：整张都是全透明（截到的是空的窗口）。
func packedToRGB(src []byte, w, h, stride int, o pixOrder) (*rgb, bool) {
	off := o.off
	if w < 1 || h < 1 || stride < w*4 || len(src) < stride*(h-1)+w*4 {
		return nil, true
	}
	out := &rgb{w: w, h: h, pix: make([]byte, w*h*3)}
	ri, gi, bi, ai := off[0], off[1], off[2], off[3]
	var opaque atomic.Bool // 有没有不透明的像素
	par(h, func(a, b int) {
		hit := ai < 0
		for y := a; y < b; y++ {
			s := src[y*stride : y*stride+w*4]
			d := out.pix[y*w*3 : (y+1)*w*3]
			for x := 0; x < w; x++ {
				p := s[x*4 : x*4+4]
				d[x*3], d[x*3+1], d[x*3+2] = p[ri], p[gi], p[bi]
				if ai < 0 {
					continue
				}
				al := int(p[ai])
				if al != 0 {
					hit = true
				}
				if o.premul && al > 0 && al < 255 {
					for k := 0; k < 3; k++ {
						d[x*3+k] = byte(min(255, (int(d[x*3+k])*255+al/2)/al))
					}
				}
			}
		}
		if hit {
			opaque.Store(true)
		}
	})
	return out, !opaque.Load()
}

// cgOrder：CoreGraphics 的 bitmapInfo（32 位、每通道 8 位）→ 像素的排法；认不得回 false。
func cgOrder(info uint32) (pixOrder, bool) {
	const (
		floatComponents = 1 << 8
		orderMask       = 0x7000
		order32Little   = 2 << 12
		order32Big      = 4 << 12
	)
	if info&floatComponents != 0 {
		return pixOrder{}, false
	}
	alpha := info & 0x1F
	order := info & orderMask
	if order != 0 && order != order32Little && order != order32Big {
		return pixOrder{}, false
	}
	little := order == order32Little
	var first, skip bool
	switch alpha {
	case 1, 3: // premultipliedLast, last
	case 5: // noneSkipLast
		skip = true
	case 2, 4: // premultipliedFirst, first
		first = true
	case 6: // noneSkipFirst
		first, skip = true, true
	default:
		return pixOrder{}, false
	}
	var o [4]int
	switch {
	case !little && !first: // R G B A
		o = [4]int{0, 1, 2, 3}
	case !little && first: // A R G B
		o = [4]int{1, 2, 3, 0}
	case little && first: // B G R A（Mac 截图常见的）
		o = [4]int{2, 1, 0, 3}
	default: // little、alpha 在后：A B G R
		o = [4]int{3, 2, 1, 0}
	}
	if skip {
		o[3] = -1
	}
	return pixOrder{off: o, premul: alpha == 1 || alpha == 2}, true
}

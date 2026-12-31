package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// 测试一律注入帧（程序画的图、或者 QIAO_REGION_BENCH 给的截图文件），不真截屏。

// frameOf：一张固定的整窗帧（scale 每点几像素）。
func frameOf(m *rgb, scale float64) *frameGrab {
	return &frameGrab{scale: scale, frame: func() (*rgb, error) { return m, nil }}
}

type badGrab struct{ winErr, capErr error }

func (g badGrab) window(uint32) (winRect, error) {
	if g.winErr != nil {
		return winRect{}, g.winErr
	}
	return winRect{10, 20, 300, 200}, nil
}

func (g badGrab) capture(uint32, winRect, [4]float64, time.Time) (*rgb, float64, error) {
	return nil, 0, g.capErr
}

// fixedGrab：窗口 3000×3000 点，截回来给一张固定的图（大小可以故意不对）、或者先睡一会儿。
type fixedGrab struct {
	img   *rgb
	scale float64
	sleep time.Duration
}

func (g fixedGrab) window(uint32) (winRect, error) { return winRect{0, 0, 3000, 3000}, nil }

func (g fixedGrab) capture(uint32, winRect, [4]float64, time.Time) (*rgb, float64, error) {
	time.Sleep(g.sleep)
	return g.img, g.scale, nil
}

func noText() (*engine, error) { return nil, errors.New("只认图块（-tiles），不识字") }

// 一盘块：2 倍屏 1200×1000 点的窗口（2400×2000 像素），盘在 (200, 150) 点起。
func boardFrame() *rgb {
	m := bg(2400, 2000, [3]byte{30, 30, 40})
	edge, face := [3]byte{20, 20, 20}, [3]byte{240, 240, 240}
	cols := [][3]byte{red, blue, green}
	for j := 0; j < 5; j++ {
		for i := 0; i < 6; i++ {
			drawBlk{x: 400 + i*130, y: 300 + j*150, w: 120, h: 140, icon: (i + j) % 4, color: cols[(i*j)%3], dim: 1}.draw(m, edge, face)
		}
	}
	return m
}

func call(t *testing.T, g grabber, req string, text func() (*engine, error)) (map[string]any, []byte) {
	t.Helper()
	out, tail := handleRegion([]byte(req), g, text)
	// 回复要能写成 JSON，宿主读到的就是写出去再解开的样子。
	b, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	var back map[string]any
	if err := json.Unmarshal(b, &back); err != nil {
		t.Fatal(err)
	}
	return back, tail
}

func TestRegionTilesSameAsWholeFrame(t *testing.T) {
	m := boardFrame()
	// 和 op "tiles" 读整张图、给同一片 region 的结果一字不差（位置都按整张图的像素）。
	whole := handleTiles(request{W: m.w, H: m.h, Region: []float64{360, 260, 922, 800}}, m.pix, 0)
	wb, _ := json.Marshal(whole["tiles"])
	var wv any
	json.Unmarshal(wb, &wv)
	wb, _ = json.Marshal(wv) // 和下面一样按键排好
	// 盘外留一圈，盘在 rect 里。
	res, tail := call(t, frameOf(m, 2), `{"id": 7, "op": "region", "window": "4321", "rect": [180.4, 130, 460, 400], "tiles": true}`, noText)
	if res["ok"] != true {
		t.Fatalf("not ok: %v", res)
	}
	if tail != nil {
		t.Error("没要像素也跟了像素")
	}
	if res["window"].(float64) != 4321 || fmt.Sprint(res["id"]) != "7" {
		t.Errorf("window/id: %v %v", res["window"], res["id"])
	}
	if got := fmt.Sprint(res["rect"]); got != "[180 130 461 400]" {
		t.Errorf("rect %s", got)
	}
	if got := fmt.Sprint(res["size"], res["scale"], res["full"]); got != "[922 800] 2 [2400 2000]" {
		t.Errorf("size scale full: %s", got)
	}
	tl := res["tiles"].(map[string]any)
	if tl["ok"] != true || fmt.Sprint(tl["size"]) != "[2400 2000]" {
		t.Fatalf("tiles: %v", tl)
	}
	rb, _ := json.Marshal(tl["tiles"])
	if !bytes.Equal(wb, rb) {
		t.Errorf("认块和整张认的不一样：\n整张 %s\n一块 %s", wb, rb)
	}
	if n := len(tl["tiles"].([]any)); n != 30 {
		t.Errorf("tiles %d", n)
	}
	// 和整张认的比：块一样多、归类一样、位置差不过几个像素（整张图大，先缩一半再认，框粗一点）。
	all := handleTiles(request{W: m.w, H: m.h}, m.pix, 0)["tiles"].([]*blkOut)
	got := tl["tiles"].([]any)
	if len(all) != len(got) {
		t.Fatalf("整张 %d 块，一块里 %d 块", len(all), len(got))
	}
	for i, a := range all {
		b := got[i].(map[string]any)
		bb := b["b"].([]any)
		for k := 0; k < 4; k++ {
			if d := math.Abs(float64(a.B[k]) - bb[k].(float64)); d > 6 {
				t.Errorf("第 %d 块 %v vs %v", i, a.B, bb)
				break
			}
		}
		if *a.Type != b["type"] {
			t.Errorf("第 %d 块归类 %s vs %v", i, *a.Type, b["type"])
		}
	}
	if fmt.Sprint(tl["unit"]) != fmt.Sprint(whole["unit"]) {
		t.Errorf("unit %v vs %v", tl["unit"], whole["unit"])
	}
	ms := res["ms"].(map[string]any)
	for _, k := range []string{"cap", "print", "tiles", "all"} {
		if _, ok := ms[k]; !ok {
			t.Errorf("ms 没有 %s: %v", k, ms)
		}
	}
	if _, ok := res["text"]; ok {
		t.Error("没要字也回了 text")
	}
}

func TestRegionPixels(t *testing.T) {
	m := boardFrame()
	res, tail := call(t, frameOf(m, 2), `{"id": 1, "op": "region", "window": 9, "rect": [10, 20, 30, 15], "pixels": true}`, noText)
	if res["ok"] != true {
		t.Fatal(res)
	}
	want, _ := m.crop(20, 40, 60, 30)
	if !bytes.Equal(tail, want.pix) || int(res["bytes"].(float64)) != len(tail) {
		t.Errorf("像素不对：%d 字节，bytes %v", len(tail), res["bytes"])
	}
	if fmt.Sprint(res["pixels"]) != "map[channels:3 height:30 width:60]" {
		t.Errorf("pixels %v", res["pixels"])
	}
	// 缩到 20 宽。
	res, tail = call(t, frameOf(m, 2), `{"id": 1, "op": "region", "window": 9, "rect": [10, 20, 30, 15], "pixels": 20}`, noText)
	if fmt.Sprint(res["pixels"]) != "map[channels:3 height:10 width:20]" || len(tail) != 20*10*3 {
		t.Errorf("缩小的 pixels %v，%d 字节", res["pixels"], len(tail))
	}
	// false 不要。
	res, tail = call(t, frameOf(m, 2), `{"id": 1, "op": "region", "window": 9, "rect": [10, 20, 30, 15], "pixels": false}`, noText)
	if tail != nil || res["bytes"] != nil {
		t.Error("pixels false 也回了像素")
	}
}

// 宿主 printChange 的算法（lib/run.js）：变了的格子占几成。
func printChangeJS(a, b map[string]any) float64 {
	da, _ := base64.StdEncoding.DecodeString(a["data"].(string))
	db, _ := base64.StdEncoding.DecodeString(b["data"].(string))
	if a["width"] != b["width"] || a["height"] != b["height"] || len(da) != len(db) {
		return -1
	}
	n := 0
	for i := range da {
		if math.Abs(float64(da[i])-float64(db[i])) > 24 {
			n++
		}
	}
	return float64(n) / float64(len(da))
}

func TestRegionPrint(t *testing.T) {
	m := boardFrame()
	req := `{"op": "region", "window": 9, "rect": [180, 130, 460, 400]}`
	a, _ := call(t, frameOf(m, 2), req, noText)
	pa := a["print"].(map[string]any)
	if fmt.Sprint(pa["width"], pa["height"], pa["channels"]) != "160 139 1" {
		t.Fatalf("print %v %v %v", pa["width"], pa["height"], pa["channels"])
	}
	b, _ := call(t, frameOf(m, 2), req, noText)
	if r := printChangeJS(pa, b["print"].(map[string]any)); r != 0 {
		t.Errorf("同一张比出来 %v", r)
	}
	// 一块变了颜色：变了的比 PRINT_MIN（0.003）多。
	m2 := &rgb{w: m.w, h: m.h, pix: append([]byte(nil), m.pix...)}
	drawBlk{x: 400, y: 300, w: 120, h: 140, icon: 1, color: [3]byte{250, 250, 0}, dim: 0.4}.draw(m2, [3]byte{20, 20, 20}, [3]byte{240, 240, 240})
	c, _ := call(t, frameOf(m2, 2), req, noText)
	if r := printChangeJS(pa, c["print"].(map[string]any)); !(r >= 0.003) {
		t.Errorf("一块变了只比出 %v", r)
	}
	// 比 160 窄的不缩。
	d, _ := call(t, frameOf(m, 2), `{"op": "region", "window": 9, "rect": [0, 0, 50, 20]}`, noText)
	if pd := d["print"].(map[string]any); fmt.Sprint(pd["width"], pd["height"]) != "100 40" {
		t.Errorf("窄的 print %v×%v", pd["width"], pd["height"])
	}
}

func TestRegionFails(t *testing.T) {
	m := boardFrame()
	cases := []struct {
		g    grabber
		req  string
		code string
	}{
		{badGrab{winErr: errNoWindow}, `{"op": "region", "window": 3, "rect": [0, 0, 10, 10]}`, "window"},
		{badGrab{capErr: errNoPermit}, `{"op": "region", "window": 3, "rect": [0, 0, 10, 10]}`, "permission"},
		{badGrab{capErr: errEmptyShot}, `{"op": "region", "window": 3, "rect": [0, 0, 10, 10]}`, "empty"},
		{badGrab{capErr: nil}, `{"op": "region", "window": 3, "rect": [0, 0, 10, 10]}`, "empty"}, // 拿回 nil
		{badGrab{winErr: errUnsupported}, `{"op": "region", "window": 3, "rect": [0, 0, 10, 10]}`, "unsupported"},
		{frameOf(m, 2), `{"op": "region", "window": 3, "rect": [1300, 0, 10, 10]}`, "rect"},
		{frameOf(m, 2), `{"op": "region", "window": 3, "rect": [0, 0, 0, 10]}`, "rect"},
		{frameOf(m, 2), `{"op": "region", "window": 3, "rect": [0, 0, 10]}`, "request"},
		{frameOf(m, 2), `{"op": "region", "window": "x", "rect": [0, 0, 10, 10]}`, "request"},
		{frameOf(m, 2), `{"op": "region", "rect": [0, 0, 10, 10]}`, "request"},
		{frameOf(m, 2), `{"op": "region", "window": 3, "rect": [0, 0, 10, 10], "pixels": "yes"}`, "request"},
		{frameOf(m, 2), `{"op": "region", "window": 3, "rect": [0, 0, 10, 10], "text": true}`, "text"},
	}
	for _, c := range cases {
		res, tail := call(t, c.g, c.req, noText)
		if res["ok"] != false || res["code"] != c.code || res["error"] == "" || tail != nil {
			t.Errorf("%s: %v", c.req, res)
		}
	}
	// 夹在窗口里：伸出去的部分不要。
	res, _ := call(t, frameOf(m, 2), `{"op": "region", "window": 3, "rect": [-5, 990, 30, 50]}`, noText)
	if fmt.Sprint(res["rect"], res["size"]) != "[0 990 25 10] [50 20]" {
		t.Errorf("夹过的 %v %v", res["rect"], res["size"])
	}
}

func TestRegionFromFileEnv(t *testing.T) {
	m := boardFrame()
	dir := t.TempDir()
	p := filepath.Join(dir, "frame.png")
	img := image.NewRGBA(image.Rect(0, 0, m.w, m.h))
	for i := 0; i < m.w*m.h; i++ {
		img.Pix[i*4], img.Pix[i*4+1], img.Pix[i*4+2], img.Pix[i*4+3] = m.pix[i*3], m.pix[i*3+1], m.pix[i*3+2], 255
	}
	f, _ := os.Create(p)
	png.Encode(f, img)
	f.Close()
	t.Setenv("QIAO_SEE_REGION_FRAME", p)
	t.Setenv("QIAO_SEE_REGION_SCALE", "2")
	// 不带 regionframe 编的（正式版）不认这个环境变量。
	frameFromEnv = false
	if _, ok := regionGrabber().(*frameGrab); ok {
		t.Fatal("正式版也认了 QIAO_SEE_REGION_FRAME")
	}
	frameFromEnv = true
	defer func() { frameFromEnv = false }()
	g := regionGrabber()
	res, tail := call(t, g, `{"op": "region", "window": 1, "rect": [10, 20, 30, 15], "pixels": true}`, noText)
	want, _ := m.crop(20, 40, 60, 30)
	if res["ok"] != true || !bytes.Equal(tail, want.pix) {
		t.Errorf("从文件取的不对：%v", res)
	}
	// 同一个文件不重新解：mtime 和大小没变就用缓存（换掉文件内容时下一次就是新的）。
	fg := g.(*frameGrab)
	a, _ := fg.frame()
	b, _ := fg.frame()
	if a != b {
		t.Error("文件没变也重新解了")
	}
	m2 := bg(m.w, m.h, [3]byte{1, 2, 3})
	img2 := image.NewRGBA(image.Rect(0, 0, m2.w, m2.h))
	for i := 0; i < m2.w*m2.h; i++ {
		img2.Pix[i*4], img2.Pix[i*4+1], img2.Pix[i*4+2], img2.Pix[i*4+3] = 1, 2, 3, 255
	}
	f, _ = os.Create(p)
	png.Encode(f, img2)
	f.Close()
	os.Chtimes(p, time.Now().Add(time.Hour), time.Now().Add(time.Hour))
	if c, _ := fg.frame(); c == a || c.pix[0] != 1 {
		t.Error("换了图没用新的")
	}
	t.Setenv("QIAO_SEE_REGION_FRAME", filepath.Join(dir, "none.png"))
	res, _ = call(t, regionGrabber(), `{"op": "region", "window": 1, "rect": [10, 20, 30, 15]}`, noText)
	if res["ok"] != false || res["code"] != "error" {
		t.Errorf("没有文件：%v", res)
	}
}

func TestCGOrder(t *testing.T) {
	cases := []struct {
		info uint32
		want pixOrder
	}{
		{2<<12 | 2, pixOrder{[4]int{2, 1, 0, 3}, true}},   // 32 位小端、预乘、alpha 在前：B G R A（Mac 截图常见）
		{2<<12 | 6, pixOrder{[4]int{2, 1, 0, -1}, false}}, // 同上，alpha 不用
		{0 | 1, pixOrder{[4]int{0, 1, 2, 3}, true}},       // 默认字节序、预乘、alpha 在后：R G B A
		{4<<12 | 5, pixOrder{[4]int{0, 1, 2, -1}, false}}, // 32 位大端、不用的 alpha 在后
		{4<<12 | 4, pixOrder{[4]int{1, 2, 3, 0}, false}},  // 大端、不预乘、alpha 在前：A R G B
		{2<<12 | 3, pixOrder{[4]int{3, 2, 1, 0}, false}},  // 小端、不预乘、alpha 在后：A B G R
	}
	for _, c := range cases {
		got, ok := cgOrder(c.info)
		if !ok || got != c.want {
			t.Errorf("cgOrder(%#x) = %v %v, want %v", c.info, got, ok, c.want)
		}
	}
	for _, bad := range []uint32{2<<12 | 0, 1<<8 | 1, 3<<12 | 1, 7} {
		if _, ok := cgOrder(bad); ok {
			t.Errorf("cgOrder(%#x) 应该认不得", bad)
		}
	}
}

func TestPackedToRGB(t *testing.T) {
	// 3×2，每行 16 字节（多 4 个填充），BGRA。
	w, h, stride := 3, 2, 16
	src := make([]byte, stride*h)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			i := y*stride + x*4
			src[i], src[i+1], src[i+2], src[i+3] = byte(10*x+1), byte(20*y+2), byte(x+y+3), 255
		}
		for k := w * 4; k < stride; k++ {
			src[y*stride+k] = 99
		}
	}
	m, empty := packedToRGB(src, w, h, stride, pixOrder{off: [4]int{2, 1, 0, 3}})
	if empty {
		t.Fatal("不是空图")
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			r, g, b := m.at(x, y)
			if r != x+y+3 || g != 20*y+2 || b != 10*x+1 {
				t.Errorf("(%d,%d) = %d %d %d", x, y, r, g, b)
			}
		}
	}
	// 整张全透明：空图。
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			src[y*stride+x*4+3] = 0
		}
	}
	if _, empty := packedToRGB(src, w, h, stride, pixOrder{off: [4]int{2, 1, 0, 3}}); !empty {
		t.Error("全透明应该算空图")
	}
	if _, empty := packedToRGB(src, w, h, stride, pixOrder{off: [4]int{2, 1, 0, -1}}); empty {
		t.Error("没有 alpha 的不算空图")
	}
	if m, empty := packedToRGB(src[:20], w, h, stride, pixOrder{off: [4]int{2, 1, 0, 3}}); m != nil || !empty {
		t.Error("字节不够应该回空")
	}
}

func TestPackedPremultiplied(t *testing.T) {
	// 一个像素 B G R A = 预乘过的 (50, 100, 25) / alpha 128：去预乘是 (100, 199, 50)（R G B 顺序：50, 199, 100）。
	src := []byte{50, 100, 25, 128, 7, 8, 9, 255, 0, 0, 0, 0}
	m, _ := packedToRGB(src, 3, 1, 12, pixOrder{[4]int{2, 1, 0, 3}, true})
	if r, g, b := m.at(0, 0); r != 50 || g != 199 || b != 100 {
		t.Errorf("半透明 %d %d %d", r, g, b)
	}
	if r, g, b := m.at(1, 0); r != 9 || g != 8 || b != 7 {
		t.Errorf("不透明 %d %d %d", r, g, b)
	}
	if r, g, b := m.at(2, 0); r != 0 || g != 0 || b != 0 {
		t.Errorf("全透明 %d %d %d", r, g, b)
	}
	// 不是预乘的不动。
	m, _ = packedToRGB(src, 3, 1, 12, pixOrder{[4]int{2, 1, 0, 3}, false})
	if r, g, b := m.at(0, 0); r != 25 || g != 100 || b != 50 {
		t.Errorf("没预乘的 %d %d %d", r, g, b)
	}
}

func TestRegionSizeMismatch(t *testing.T) {
	req := `{"op": "region", "window": 3, "rect": [10, 10, 100, 50]}`
	// 说好每点 2 像素，回来的是 200×98：差 2 像素。
	res, _ := call(t, fixedGrab{img: bg(200, 98, [3]byte{9, 9, 9}), scale: 2}, req, noText)
	if res["code"] != "format" {
		t.Errorf("高差 2 像素：%v", res)
	}
	// 不知道每点几像素：按宽算是 2，高 101 差 1：算对得上。
	res, _ = call(t, fixedGrab{img: bg(200, 101, [3]byte{9, 9, 9})}, req, noText)
	if res["ok"] != true || res["scale"].(float64) != 2 {
		t.Errorf("差 1 像素以内：%v", res)
	}
	res, _ = call(t, fixedGrab{img: bg(200, 140, [3]byte{9, 9, 9})}, req, noText)
	if res["code"] != "format" {
		t.Errorf("宽高比不对：%v", res)
	}
	res, _ = call(t, fixedGrab{img: bg(2000, 1000, [3]byte{9, 9, 9})}, req, noText)
	if res["code"] != "format" {
		t.Errorf("每点 20 像素：%v", res)
	}
}

func TestRegionTimeout(t *testing.T) {
	old := regionBudget
	regionBudget = 100 * time.Millisecond
	defer func() { regionBudget = old }()
	g := fixedGrab{img: bg(20, 20, [3]byte{9, 9, 9}), sleep: 300 * time.Millisecond}
	req := `{"op": "region", "window": 3, "rect": [0, 0, 10, 10]}`
	t0 := time.Now()
	res, _ := call(t, g, req, noText)
	if res["code"] != "timeout" || time.Since(t0) > 250*time.Millisecond {
		t.Errorf("超时：%v，等了 %v", res, time.Since(t0))
	}
	// 上一张还没回：马上回超时，不再等。
	t1 := time.Now()
	res, _ = call(t, fixedGrab{img: bg(20, 20, [3]byte{9, 9, 9})}, req, noText)
	if res["code"] != "timeout" || time.Since(t1) > 50*time.Millisecond {
		t.Errorf("上一张没回：%v，等了 %v", res, time.Since(t1))
	}
	time.Sleep(300 * time.Millisecond)
	res, _ = call(t, fixedGrab{img: bg(20, 20, [3]byte{9, 9, 9})}, req, noText)
	if res["ok"] != true {
		t.Errorf("上一张回了以后：%v", res)
	}
}

func TestRegionTooLarge(t *testing.T) {
	big := &frameGrab{scale: 2, frame: func() (*rgb, error) { return &rgb{w: 9000, h: 9000}, nil }}
	res, _ := call(t, big, `{"op": "region", "window": 3, "rect": [0, 0, 2100, 2100]}`, noText)
	if res["code"] != "toolarge" {
		t.Errorf("截之前：%v", res)
	}
	// 截回来才知道大（不知道每点几像素的，按 2 估没超，实际每点 3 像素）。
	res, _ = call(t, fixedGrab{img: &rgb{w: 4200, h: 4200, pix: make([]byte, 4200*4200*3)}}, `{"op": "region", "window": 3, "rect": [0, 0, 1400, 1400]}`, noText)
	if res["code"] != "toolarge" {
		t.Errorf("截之后：%v", res)
	}
}

func TestRegionBadTypes(t *testing.T) {
	m := frameOf(boardFrame(), 2)
	for _, req := range []string{
		`{"op": "region", "window": 3, "rect": [0, 0, 10, 10], "tiles": "yes"}`,
		`{"op": "region", "window": 3, "rect": [0, 0, 10, 10], "text": 1}`,
		`{"op": "region", "window": 3, "rect": ["0", 0, 10, 10]}`,
		`{"op": "region", "window": 3, "rect": [0, 0, 10, 10], "minUnit": "big"}`,
		`{"op": "region", "window": 3, "rect": [0, 0, 10, 10], "pixels": 0}`,
		`{"op": "region", "window": 3, "rect": [0, 0, 10, 10], "pixels": 9000}`,
	} {
		res, tail := call(t, m, req, noText)
		if res["code"] != "request" || tail != nil {
			t.Errorf("%s: %v", req, res)
		}
	}
}

func TestRegionPanicWaitsWorkers(t *testing.T) {
	var hooked atomic.Int32
	regionHook = func() {
		hooked.Store(1)
		panic("测试")
	}
	defer func() { regionHook = nil }()
	m := frameOf(boardFrame(), 2)
	before := runtime.NumGoroutine()
	// 认块在跑的时候主 goroutine 出错：要等认块停下才回（回来时不剩认块的 goroutine）。
	res, _ := handleRegion([]byte(`{"op": "region", "window": 3, "rect": [180, 130, 460, 400], "tiles": true}`), m, noText)
	after := runtime.NumGoroutine()
	if res["ok"] != false || res["code"] != "error" || hooked.Load() != 1 {
		t.Errorf("%v", res)
	}
	if after > before {
		t.Errorf("回来时还有 %d 个 goroutine 在跑", after-before)
	}
}

func TestShrinkTo(t *testing.T) {
	m := bg(4, 2, [3]byte{0, 0, 0})
	fillPx(m, 0, 0, [3]byte{200, 100, 40}, 1)
	fillPx(m, 1, 1, [3]byte{200, 100, 40}, 1)
	s := shrinkTo(m, 2)
	if s.w != 2 || s.h != 1 {
		t.Fatalf("%d×%d", s.w, s.h)
	}
	if r, g, b := s.at(0, 0); r != 100 || g != 50 || b != 20 {
		t.Errorf("平均 %d %d %d", r, g, b)
	}
	if r, _, _ := s.at(1, 0); r != 0 {
		t.Errorf("右边 %d", r)
	}
	if shrinkTo(m, 8) != m {
		t.Error("不比图窄应该原样回")
	}
}

// 量耗时（不真截屏）：QIAO_REGION_BENCH=目录 时跑。截图文件从 QIAO_REGION_SHOT 读（一盘四乘四的数字格子那种截图），
// 放大成 2 倍屏当整窗，截盘那一块（500×500 点）认块、算指纹、回像素；有 QIAO_SEE_ORT 和 QIAO_SEE_MODELS 时也识字。
// 再量老路：整窗 1202×1050 编 PNG、解 PNG。老路要比的 PNG 存到目录里（给 node 的 sharp 量）。
func TestRegionBench(t *testing.T) {
	dir := os.Getenv("QIAO_REGION_BENCH")
	if dir == "" {
		t.Skip("没给 QIAO_REGION_BENCH")
	}
	shot, err := loadRGB(os.Getenv("QIAO_REGION_SHOT"))
	if err != nil {
		t.Fatal(err)
	}
	// 放大 2 倍（每个像素变 2×2）：截图按 1 点 1 像素看，放大后是 2 倍屏。
	big := &rgb{w: shot.w * 2, h: shot.h * 2, pix: make([]byte, shot.w*shot.h*12)}
	for y := 0; y < big.h; y++ {
		for x := 0; x < big.w; x++ {
			copy(big.pix[(y*big.w+x)*3:(y*big.w+x)*3+3], shot.pix[((y/2)*shot.w+x/2)*3:((y/2)*shot.w+x/2)*3+3])
		}
	}
	g := frameOf(big, 2)
	rect := os.Getenv("QIAO_REGION_RECT")
	if rect == "" {
		rect = "[66, 243, 500, 500]"
	}
	var eng func() (*engine, error) = noText
	var textEng *engine
	withText := os.Getenv("QIAO_SEE_ORT") != "" && os.Getenv("QIAO_SEE_MODELS") != "" && os.Getenv("QIAO_REGION_NOTEXT") == ""
	if withText {
		es, err := openEngines(os.Getenv("QIAO_SEE_ORT"), os.Getenv("QIAO_SEE_MODELS"), 4, detDefault, true)
		if err != nil {
			t.Fatal(err)
		}
		e, err := es.get("tiny")
		if err != nil {
			t.Fatal(err)
		}
		eng = func() (*engine, error) { return e, nil }
		textEng = e
	}
	req := fmt.Sprintf(`{"op": "region", "window": 1, "rect": %s, "tiles": true, "text": %v, "pixels": true}`, rect, withText)
	// 像素回写：写进一根管子，另一头有人读（和宿主读 stdout 一样）。
	pr, pw, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		buf := make([]byte, 1<<20)
		for {
			if _, err := pr.Read(buf); err != nil {
				return
			}
		}
	}()
	defer pw.Close()
	const n = 15
	parts := map[string][]float64{}
	var res map[string]any
	for i := 0; i < n+2; i++ {
		out, tail := handleRegion([]byte(req), g, eng)
		t0 := time.Now()
		line, _ := json.Marshal(out)
		tj := time.Since(t0)
		t1 := time.Now()
		pw.Write(line)
		pw.Write([]byte{'\n'})
		pw.Write(tail)
		tw := time.Since(t1)
		if i < 2 {
			continue // 先热身
		}
		res = out
		for k, v := range out["ms"].(map[string]float64) {
			parts[k] = append(parts[k], v)
		}
		parts["json"] = append(parts["json"], ms(tj))
		parts["write"] = append(parts["write"], ms(tw))
		parts["jsonKB"] = append(parts["jsonKB"], float64(len(line))/1024)
	}
	if res["ok"] != true {
		t.Fatalf("%v", res)
	}
	tl := res["tiles"].(map[string]any)
	t.Logf("一块 %v 点 → %v 像素；认块 %d 个，unit %v；bytes %v", res["rect"], res["size"], len(tl["tiles"].([]*blkOut)), tl["unit"], res["bytes"])
	if txt, ok := res["text"].(map[string]any); ok {
		var words []string
		for _, l := range txt["lines"].([]outLine) {
			words = append(words, l.T)
		}
		t.Logf("读到的字：%s；%v", strings.Join(words, " | "), txt["parts"])
	}
	keys := make([]string, 0, len(parts))
	for k := range parts {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		t.Logf("region %-6s 中位 %6.1f  最小 %6.1f", k, median(parts[k]), minOf(parts[k]))
	}

	// 老路：整窗 1202×1050 像素编 PNG、再解开（dsh 截图后编 PNG，宿主 imageBytes 取回、解码）。
	win, err := big.crop(0, 0, 1202, 1050)
	if err != nil {
		t.Fatal(err)
	}
	img := image.NewNRGBA(image.Rect(0, 0, win.w, win.h))
	for i := 0; i < win.w*win.h; i++ {
		img.Pix[i*4], img.Pix[i*4+1], img.Pix[i*4+2], img.Pix[i*4+3] = win.pix[i*3], win.pix[i*3+1], win.pix[i*3+2], 255
	}
	var enc, encFast, dec []float64
	var size int
	for i := 0; i < 7; i++ {
		var b bytes.Buffer
		t0 := time.Now()
		png.Encode(&b, img)
		enc = append(enc, ms(time.Since(t0)))
		size = b.Len()
		var bf bytes.Buffer
		t1 := time.Now()
		(&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&bf, img)
		encFast = append(encFast, ms(time.Since(t1)))
		t2 := time.Now()
		if _, err := png.Decode(bytes.NewReader(b.Bytes())); err != nil {
			t.Fatal(err)
		}
		dec = append(dec, ms(time.Since(t2)))
		if i == 0 {
			os.WriteFile(filepath.Join(dir, "window-1202x1050.png"), b.Bytes(), 0o644)
			// 放大成 2 倍屏的整窗（给宿主那边跑真进程、QIAO_SEE_REGION_FRAME 用）。
			bi := image.NewNRGBA(image.Rect(0, 0, big.w, big.h))
			for k := 0; k < big.w*big.h; k++ {
				bi.Pix[k*4], bi.Pix[k*4+1], bi.Pix[k*4+2], bi.Pix[k*4+3] = big.pix[k*3], big.pix[k*3+1], big.pix[k*3+2], 255
			}
			var bb bytes.Buffer
			png.Encode(&bb, bi)
			os.WriteFile(filepath.Join(dir, "frame-2x.png"), bb.Bytes(), 0o644)
			os.WriteFile(filepath.Join(dir, "window-1202x1050.rgb"), win.pix, 0o644)
		}
	}
	t.Logf("老路 Go：PNG %d KB，编 %.1f（BestSpeed %.1f），解 %.1f ms（中位）", size/1024, median(enc), median(encFast), median(dec))
	// 老路上认块、识字是整窗认的：同一个窗口整张认一遍比比。
	var oldTiles, oldText []float64
	for i := 0; i < 7; i++ {
		t0 := time.Now()
		handleTiles(request{W: win.w, H: win.h}, win.pix, 0)
		oldTiles = append(oldTiles, ms(time.Since(t0)))
		if textEng != nil {
			textEng.prev = nil
			t1 := time.Now()
			textEng.handle(request{W: win.w, H: win.h}, win.pix, 0)
			oldText = append(oldText, ms(time.Since(t1)))
		}
	}
	t.Logf("老路 整窗 1202×1050：认块 %.1f，识字 %.1f ms（中位，识字不比帧）", median(oldTiles), median(oldText))
}

func minOf(v []float64) float64 {
	m := math.Inf(1)
	for _, x := range v {
		m = math.Min(m, x)
	}
	return m
}

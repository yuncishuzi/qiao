package main

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"sort"
	"strings"
	"testing"
)

// fakeEngine：不加载模型。只用在不会真识字的格子上（same、空格）；真要识字会 panic（regionCells 接住，回 print ""）。
func fakeEngine() (*engine, error) { return &engine{detMax: detDefault}, nil }

// cellsFrame：2 倍屏 400×350 点的窗口，盘在 (40, 40) 点起，3×3 格，每格 80 点、间隔 10 点；mark 里给的格子画一块深色笔画（当成字）。
func cellsFrame(mark map[int][4]int) *rgb {
	m := bg(800, 700, [3]byte{250, 248, 240})
	fill := func(x, y, w, h int, c [3]byte) {
		for yy := y; yy < y+h; yy++ {
			for xx := x; xx < x+w; xx++ {
				copy(m.pix[(yy*m.w+xx)*3:], c[:])
			}
		}
	}
	fill(70, 70, 2*280, 2*280, [3]byte{180, 170, 160})
	for i := 0; i < 9; i++ {
		x, y := 2*(40+(i%3)*90), 2*(40+(i/3)*90)
		fill(x, y, 160, 160, [3]byte{238, 228, 218})
		if s, ok := mark[i]; ok {
			fill(x+s[0], y+s[1], s[2], s[3], [3]byte{90, 80, 70})
		}
	}
	return m
}

func cellsList() string {
	var cs []string
	for i := 0; i < 9; i++ {
		cs = append(cs, fmt.Sprintf("[%d, %d, 80, 80]", 40+(i%3)*90, 40+(i/3)*90))
	}
	return "[" + strings.Join(cs, ", ") + "]"
}

func cellsOf(t *testing.T, res map[string]any) []map[string]any {
	t.Helper()
	if res["ok"] != true {
		t.Fatalf("not ok: %v", res)
	}
	raw, ok := res["cells"].([]any)
	if !ok {
		t.Fatalf("没有 cells: %v", res)
	}
	out := make([]map[string]any, len(raw))
	for i, c := range raw {
		out[i] = c.(map[string]any)
	}
	return out
}

func TestCellsEmptyAndSame(t *testing.T) {
	m := cellsFrame(nil)
	req := fmt.Sprintf(`{"id": 1, "op": "region", "window": 1, "rect": [20, 20, 300, 300], "cells": %s}`, cellsList())
	res, _ := call(t, frameOf(m, 2), req, fakeEngine)
	cs := cellsOf(t, res)
	if len(cs) != 9 {
		t.Fatalf("cells %d", len(cs))
	}
	var prev []string
	for i, c := range cs {
		if c["text"] != "" || c["same"] != nil || c["conf"] != nil {
			t.Errorf("第 %d 格：空格要 text \"\"：%v", i, c)
		}
		p, _ := c["print"].(string)
		if len(p) != 199 {
			t.Errorf("第 %d 格指纹 %q（要 199 个字符）", i, p)
		}
		prev = append(prev, p)
	}
	if _, ok := res["text"]; ok {
		t.Error("没要整块识字也回了 text")
	}
	if _, ok := res["ms"].(map[string]any)["cells"]; !ok {
		t.Error("ms 没有 cells")
	}
	// 带上一轮的指纹：全都 same，不带 text。
	pb, _ := json.Marshal(prev)
	req2 := fmt.Sprintf(`{"id": 2, "op": "region", "window": 1, "rect": [20, 20, 300, 300], "cells": %s, "prev": %s}`, cellsList(), pb)
	res2, _ := call(t, frameOf(m, 2), req2, fakeEngine)
	for i, c := range cellsOf(t, res2) {
		if c["same"] != true || c["text"] != nil || c["print"] != prev[i] {
			t.Errorf("第 %d 格没回 same：%v", i, c)
		}
	}
	// 第 4 格有了笔画：它不 same，要识字（假模型识不了 → 这一轮全部没读成，print 空）；别的格子照常 same。
	m2 := cellsFrame(map[int][4]int{4: {60, 50, 40, 60}})
	res3, _ := call(t, frameOf(m2, 2), req2, fakeEngine)
	for i, c := range cellsOf(t, res3) {
		if c["print"] != "" || c["same"] != nil || c["text"] != nil {
			t.Errorf("识字出错时第 %d 格要回 print \"\"：%v", i, c)
		}
	}
}

func TestCellsPrintThreshold(t *testing.T) {
	m := cellsFrame(map[int][4]int{0: {60, 50, 40, 60}})
	b := cellBackground(m, 80, 80, 240, 240)
	p0 := cellPrint(m, 80, 80, 240, 240, b)
	// 噪点：每个像素 ±12 → 还是 same。
	noisy := &rgb{w: m.w, h: m.h, pix: append([]byte(nil), m.pix...)}
	for i := range noisy.pix {
		d := int(noisy.pix[i]) + (i*7919%25 - 12)
		noisy.pix[i] = byte(min(255, max(0, d)))
	}
	if !samePrint(p0, cellPrint(noisy, 80, 80, 240, 240, cellBackground(noisy, 80, 80, 240, 240))) {
		t.Error("加了噪点就不 same 了")
	}
	// 笔画挪了一小块（一个数字里改了一笔）：不 same。
	m2 := cellsFrame(map[int][4]int{0: {60, 50, 40, 60}})
	for y := 80 + 50; y < 80+50+20; y++ {
		for x := 80 + 100; x < 80+100+12; x++ {
			copy(m2.pix[(y*m2.w+x)*3:], []byte{90, 80, 70})
		}
	}
	if samePrint(p0, cellPrint(m2, 80, 80, 240, 240, cellBackground(m2, 80, 80, 240, 240))) {
		t.Error("多了一笔还 same")
	}
	// 分格不一样（格子大小变了）、认不得的：不 same。
	if samePrint(p0, cellPrint(m, 80, 80, 300, 240, b)) || samePrint("", p0) || samePrint("abc", "abd") {
		t.Error("不该 same")
	}
	if gw, gh := printDims(300, 30); gw != 40 || gh != 12 {
		t.Errorf("长条格 %d×%d", gw, gh)
	}
	if gw, gh := printDims(20, 60); gw != 12 || gh != 36 {
		t.Errorf("竖条格 %d×%d", gw, gh)
	}
}

func TestCellsInkBox(t *testing.T) {
	// 一行字：框紧贴笔画、四周留边，夹在格子里。
	m := cellsFrame(map[int][4]int{0: {60, 50, 40, 60}})
	b := cellBackground(m, 80, 80, 240, 240)
	boxes, how := inkLines(m, 80, 80, 240, 240, b)
	if how != 1 || len(boxes) != 1 {
		t.Fatalf("框 %v how %d", boxes, how)
	}
	box := boxes[0]
	if box.x0 > 140 || box.x0 < 120 || box.x1 < 180 || box.x1 > 200 || box.y0 > 130 || box.y1 < 190 {
		t.Errorf("框 %v how %d", box, how)
	}
	// 碰着格子边的（格子框大了一圈，盘的底色露进来）：不算字，空格。
	m0 := cellsFrame(nil)
	if _, how := inkLines(m0, 70, 70, 250, 250, cellBackground(m0, 70, 70, 250, 250)); how != 0 {
		t.Errorf("空格 how %d", how)
	}
	// 上下两行字（中间空 10 像素）：两个框，各自留白不过两行中间。
	m3 := cellsFrame(map[int][4]int{0: {40, 30, 80, 30}})
	paint := func(m *rgb, x0, y0, w, h int) {
		for y := 80 + y0; y < 80+y0+h; y++ {
			for x := 80 + x0; x < 80+x0+w; x++ {
				copy(m.pix[(y*m.w+x)*3:], []byte{90, 80, 70})
			}
		}
	}
	paint(m3, 50, 70, 60, 30)
	boxes, how = inkLines(m3, 80, 80, 240, 240, cellBackground(m3, 80, 80, 240, 240))
	if how != 1 || len(boxes) != 2 || boxes[0].y1 > 80+65 || boxes[1].y0 < 80+65 || boxes[1].x0 < 80+40 {
		t.Errorf("两行 %v how %d", boxes, how)
	}
	// 三道细横线、隔得比线还宽（像单独一个「三」）：拿不准。
	m4 := cellsFrame(nil)
	paint(m4, 40, 40, 80, 4)
	paint(m4, 40, 60, 80, 4)
	paint(m4, 40, 80, 80, 4)
	if _, how := inkLines(m4, 80, 80, 240, 240, cellBackground(m4, 80, 80, 240, 240)); how != 2 {
		t.Errorf("三道横线 how %d", how)
	}
}

func TestCellsRequest(t *testing.T) {
	m := cellsFrame(nil)
	for _, bad := range []string{
		`"cells": [[1, 2, 3]]`, `"cells": [[1, 2, 0, 4]]`, `"cells": "x"`, `"cells": [[1, 2, 3, "4"]]`,
		`"cells": [[40, 40, 80, 80]], "prev": "x"`, `"cells": [[40, 40, 80, 80]], "prev": [1]`,
	} {
		res, _ := call(t, frameOf(m, 2), `{"op": "region", "window": 1, "rect": [20, 20, 300, 300], `+bad+`}`, fakeEngine)
		if res["ok"] != false || res["code"] != "request" {
			t.Errorf("%s → %v", bad, res)
		}
	}
	// 只认图块的进程：要 cells 回 code text。
	res, _ := call(t, frameOf(m, 2), `{"op": "region", "window": 1, "rect": [20, 20, 300, 300], "cells": [[40, 40, 80, 80]]}`, noText)
	if res["code"] != "text" {
		t.Errorf("没模型 %v", res)
	}
	// cells: null 当没给；prev 里的 null、比 cells 短都行；不在截的这一块里的格子 print ""。
	res, _ = call(t, frameOf(m, 2), `{"op": "region", "window": 1, "rect": [20, 20, 300, 300], "cells": null}`, fakeEngine)
	if _, ok := res["cells"]; ok || res["ok"] != true {
		t.Errorf("cells null: %v", res)
	}
	res, _ = call(t, frameOf(m, 2), `{"op": "region", "window": 1, "rect": [20, 20, 120, 120], "cells": [[40, 40, 80, 80], [310, 310, 50, 50]], "prev": [null]}`, fakeEngine)
	cs := cellsOf(t, res)
	if len(cs) != 2 || cs[0]["text"] != "" || cs[1]["print"] != "" || cs[1]["text"] != nil {
		t.Errorf("cells: %v", cs)
	}
}

// ---- 用真模型量（不真截屏）：QIAO_CELLS_EVAL=manifest.json，QIAO_SEE_ORT、QIAO_SEE_MODELS 给模型 ----
// manifest：{"cases": [{"name", "file", "scale", "rect": [点], "cells": [[点]], "truth": ["字", …], "kind", "pair": "另一张的 name"}]}
// 逐格识字和整块识字（同一块、按格子归字）比准确率；有 pair 的两张比指纹（字一样的格子要 same，不一样的要不 same）。

type evalCase struct {
	Name  string       `json:"name"`
	File  string       `json:"file"`
	Scale float64      `json:"scale"`
	Rect  []float64    `json:"rect"`
	Cells [][4]float64 `json:"cells"`
	Truth []string     `json:"truth"`
	Kind  string       `json:"kind"`
	Pair  string       `json:"pair"`
	White []int        `json:"white"` // 彩色底白字的格子（另外单算一类）
}

func evalEngine(t *testing.T) *engine {
	if os.Getenv("QIAO_SEE_ORT") == "" || os.Getenv("QIAO_SEE_MODELS") == "" {
		t.Skip("没给 QIAO_SEE_ORT、QIAO_SEE_MODELS")
	}
	es, err := openEngines(os.Getenv("QIAO_SEE_ORT"), os.Getenv("QIAO_SEE_MODELS"), 2, detDefault, true)
	if err != nil {
		t.Fatal(err)
	}
	e, err := es.get("tiny")
	if err != nil {
		t.Fatal(err)
	}
	return e
}

func loadCases(t *testing.T) []evalCase {
	path := os.Getenv("QIAO_CELLS_EVAL")
	if path == "" {
		t.Skip("没给 QIAO_CELLS_EVAL")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var man struct{ Cases []evalCase }
	if err := json.Unmarshal(b, &man); err != nil {
		t.Fatal(err)
	}
	return man.Cases
}

func normText(s string) string { return strings.Join(strings.Fields(s), "") }

// wholeByCell：整块识字读出的行按中心归到格子里（同一格几行按 x 连起来）。
func wholeByCell(lines []outLine, cells [][4]float64, scale float64) []string {
	type hit struct {
		x float64
		t string
	}
	per := make([][]hit, len(cells))
	for _, l := range lines {
		cx, cy := (l.B[0]+l.B[2]/2)/scale, (l.B[1]+l.B[3]/2)/scale
		for i, c := range cells {
			if cx >= c[0] && cx < c[0]+c[2] && cy >= c[1] && cy < c[1]+c[3] {
				per[i] = append(per[i], hit{cx, l.T})
				break
			}
		}
	}
	out := make([]string, len(cells))
	for i, hs := range per {
		sort.Slice(hs, func(a, b int) bool { return hs[a].x < hs[b].x })
		for _, h := range hs {
			out[i] += h.t
		}
	}
	return out
}

// recWFromEnv：QIAO_CELLS_RECW 改逐格识字一批补到多宽（比较用）。
func recWFromEnv(t *testing.T) {
	var w int
	if _, err := fmt.Sscan(os.Getenv("QIAO_CELLS_RECW"), &w); err == nil && w > 0 {
		old := cellRecW
		cellRecW = w
		t.Cleanup(func() { cellRecW = old })
		t.Logf("逐格识字补到 %d 宽", w)
	}
}

func TestCellsEval(t *testing.T) {
	cases := loadCases(t)
	e := evalEngine(t)
	recWFromEnv(t)
	prints := map[string][]string{}
	type tally struct{ n, cellOK, wholeOK, emptyN, cellEmptyOK, wholeEmptyOK, detOK int }
	byKind := map[string]*tally{}
	var st cellsStats
	for _, c := range cases {
		m, err := loadRGB(c.File)
		if err != nil {
			t.Fatalf("%s: %v", c.Name, err)
		}
		s := grabRegion(frameOf(m, c.Scale), 1, c.Rect)
		if s.err != nil {
			t.Fatalf("%s: %v", c.Name, s.err)
		}
		fullW, fullH := int(math.Ceil(s.win.w*s.scale-1e-6)), int(math.Ceil(s.win.h*s.scale-1e-6))
		got, one := regionCells(e, s.img, s.r, s.scale, fullW, fullH, &cellsReq{cells: c.Cells})
		st.same, st.empty, st.ink, st.det, st.failed = st.same+one.same, st.empty+one.empty, st.ink+one.ink, st.det+one.det, st.failed+one.failed
		ox, oy := int(math.Round(s.r[0]*s.scale)), int(math.Round(s.r[1]*s.scale))
		wt := regionText(e, s.img, ox, oy, fullW, fullH)
		var lines []outLine
		if wl, ok := wt["lines"].([]outLine); ok {
			lines = wl
		}
		whole := wholeByCell(lines, c.Cells, s.scale)
		k := byKind[c.Kind]
		if k == nil {
			k = &tally{}
			byKind[c.Kind] = k
		}
		var ps []string
		var miss []string
		white := map[int]bool{}
		for _, i := range c.White {
			white[i] = true
		}
		kw := byKind["white"]
		if kw == nil {
			kw = &tally{}
			byKind["white"] = kw
		}
		for i, want := range c.Truth {
			ps = append(ps, got[i].Print)
			cell := "<没读成>"
			if got[i].Text != nil {
				cell = *got[i].Text
			}
			cOK, wOK := normText(cell) == normText(want), normText(whole[i]) == normText(want)
			// 退回检测那条路（平时很少走）也量一下：每格都单独检测 + 识别。
			cc := c.Cells[i]
			j := cellJob{x0: max(0, int(math.Round((cc[0]-s.r[0])*s.scale))), y0: max(0, int(math.Round((cc[1]-s.r[1])*s.scale)))}
			j.x1, j.y1 = min(s.img.w, int(math.Round((cc[0]+cc[2]-s.r[0])*s.scale))), min(s.img.h, int(math.Round((cc[1]+cc[3]-s.r[1])*s.scale)))
			dt, _, err := detectCell(e, s.img, j, fullW, fullH)
			if err != nil {
				t.Fatal(err)
			}
			if white[i] {
				kw.n++
				if cOK {
					kw.cellOK++
				}
				if wOK {
					kw.wholeOK++
				}
				if normText(dt) == normText(want) {
					kw.detOK++
				}
			}
			if normText(dt) == normText(want) {
				k.detOK++
			} else {
				miss = append(miss, fmt.Sprintf("#%d 要%q 单格检测%q", i, want, dt))
			}
			if want == "" {
				k.emptyN++
				if cOK {
					k.cellEmptyOK++
				}
				if wOK {
					k.wholeEmptyOK++
				}
			} else {
				k.n++
				if cOK {
					k.cellOK++
				}
				if wOK {
					k.wholeOK++
				}
			}
			if !cOK || !wOK {
				miss = append(miss, fmt.Sprintf("#%d 要%q 逐格%q 整块%q", i, want, cell, whole[i]))
			}
		}
		prints[c.Name] = ps
		if len(miss) > 0 {
			t.Logf("%s: %s", c.Name, strings.Join(miss, "；"))
		}
	}
	kinds := make([]string, 0, len(byKind))
	for k := range byKind {
		kinds = append(kinds, k)
	}
	sort.Strings(kinds)
	for _, name := range kinds {
		k := byKind[name]
		t.Logf("%-6s 有字 %3d 格：逐格对 %3d，整块对 %3d；空格 %3d：逐格对 %3d，整块对 %3d；全走单格检测对 %3d / %3d",
			name, k.n, k.cellOK, k.wholeOK, k.emptyN, k.cellEmptyOK, k.wholeEmptyOK, k.detOK, k.n+k.emptyN)
	}
	t.Logf("逐格走法：空格 %d，按笔画框识 %d，退回检测 %d，没读成 %d", st.empty, st.ink, st.det, st.failed)
	// 指纹：成对的两张。
	maxSame, minDiff := [2]int{}, [2]int{999, 999}
	falseSame, falseDiff, nSame, nDiff := 0, 0, 0, 0
	for _, c := range cases {
		if c.Pair == "" {
			continue
		}
		var pc *evalCase
		for i := range cases {
			if cases[i].Name == c.Pair {
				pc = &cases[i]
			}
		}
		a, b := prints[c.Pair], prints[c.Name]
		for i := range c.Truth {
			bgD, cellD, ok := printDist(a[i], b[i])
			if !ok {
				t.Errorf("%s #%d 指纹比不了", c.Name, i)
				continue
			}
			same := samePrint(a[i], b[i])
			if os.Getenv("QIAO_CELLS_SHOW") != "" && ((pc.Truth[i] == c.Truth[i]) == (cellD > printTol) || cellD < 25 && pc.Truth[i] != c.Truth[i]) {
				t.Logf("  %s #%d %q → %q 底色差 %d 格差 %d", c.Name, i, pc.Truth[i], c.Truth[i], bgD, cellD)
			}
			if pc.Truth[i] == c.Truth[i] {
				nSame++
				maxSame[0], maxSame[1] = max(maxSame[0], bgD), max(maxSame[1], cellD)
				if !same {
					falseDiff++
				}
			} else {
				nDiff++
				if cellD < minDiff[1] {
					minDiff = [2]int{bgD, cellD}
				}
				if same {
					falseSame++
					t.Errorf("%s #%d %q → %q 当成 same（底色差 %d，格差 %d）", c.Name, i, pc.Truth[i], c.Truth[i], bgD, cellD)
				}
			}
		}
	}
	t.Logf("指纹：没变的 %d 格，最大差 底色 %d、格 %d，判成变了 %d；变了的 %d 格，最小格差 %d（底色 %d），判成 same %d",
		nSame, maxSame[0], maxSame[1], falseDiff, nDiff, minDiff[1], minDiff[0], falseSame)
}

// 量耗时：QIAO_CELLS_BENCH=截图（一盘 4×4 那种，一倍屏）、QIAO_CELLS_RECT=盘那一块、QIAO_CELLS_BOX=盘框（点）。
// 截图放大成 2 倍屏当整窗。16 格里 0、1、2、16 格变了（prev 里那几格给空）各多少 ms；和整块识字比。
func TestCellsBench(t *testing.T) {
	path := os.Getenv("QIAO_CELLS_BENCH")
	if path == "" {
		t.Skip("没给 QIAO_CELLS_BENCH")
	}
	e := evalEngine(t)
	recWFromEnv(t)
	shot, err := loadRGB(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, sc := range []int{1, 2} {
		frame := shot
		if sc == 2 {
			frame = &rgb{w: shot.w * 2, h: shot.h * 2, pix: make([]byte, shot.w*shot.h*12)}
			for y := 0; y < frame.h; y++ {
				for x := 0; x < frame.w; x++ {
					copy(frame.pix[(y*frame.w+x)*3:(y*frame.w+x)*3+3], shot.pix[((y/2)*shot.w+x/2)*3:((y/2)*shot.w+x/2)*3+3])
				}
			}
		}
		g := frameOf(frame, float64(sc))
		var box [4]float64
		json.Unmarshal([]byte(os.Getenv("QIAO_CELLS_BOX")), &box)
		var cells []string
		for i := 0; i < 16; i++ {
			cells = append(cells, fmt.Sprintf("[%g, %g, %g, %g]", box[0]+float64(i%4)*box[2]/4, box[1]+float64(i/4)*box[3]/4, box[2]/4, box[3]/4))
		}
		rect := os.Getenv("QIAO_CELLS_RECT")
		eng := func() (*engine, error) { return e, nil }
		first, _ := handleRegion([]byte(fmt.Sprintf(`{"op": "region", "window": 1, "rect": %s, "cells": [%s]}`, rect, strings.Join(cells, ","))), g, eng)
		cs := first["cells"].([]cellOut)
		prev := make([]string, 16)
		var order []int // 有字的格先变（最费事的情况）
		for i, c := range cs {
			prev[i] = c.Print
			if c.Text != nil && *c.Text != "" {
				order = append([]int{i}, order...)
			} else {
				order = append(order, i)
			}
		}
		run := func(req string) (float64, float64, map[string]any) {
			var all, part []float64
			var out map[string]any
			for i := 0; i < 17; i++ {
				out, _ = handleRegion([]byte(req), g, eng)
				if i < 2 {
					continue
				}
				m := out["ms"].(map[string]float64)
				all = append(all, m["all"])
				part = append(part, m["cells"]+m["text"])
			}
			return median(all), median(part), out
		}
		for _, k := range []int{0, 1, 2, 16} {
			p := append([]string(nil), prev...)
			for _, i := range order[:k] {
				p[i] = ""
			}
			pb, _ := json.Marshal(p)
			all, part, out := run(fmt.Sprintf(`{"op": "region", "window": 1, "rect": %s, "cells": [%s], "prev": %s}`, rect, strings.Join(cells, ","), pb))
			var texts []string
			for _, c := range out["cells"].([]cellOut) {
				if c.Text != nil {
					texts = append(texts, fmt.Sprintf("%q", *c.Text))
				} else if c.Same {
					texts = append(texts, "=")
				}
			}
			t.Logf("%d 倍屏 变了 %2d 格：逐格 %5.1f ms，整条 %5.1f ms  %s", sc, k, part, all, strings.Join(texts, " "))
		}
		all, part, _ := run(fmt.Sprintf(`{"op": "region", "window": 1, "rect": %s, "text": true}`, rect))
		t.Logf("%d 倍屏 整块识字：%5.1f ms，整条 %5.1f ms", sc, part, all)
	}
}

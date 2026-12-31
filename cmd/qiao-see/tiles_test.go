package main

import (
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 测试里画的块：圆角方块，描边、块面、中间一个图案。
type drawBlk struct {
	x, y, w, h int
	icon       int // 0 圆 1 方 2 三角 3 十字
	color      [3]byte
	dim        float64 // 压暗：乘这个数（1 不暗）
}

func fillPx(m *rgb, x, y int, c [3]byte, k float64) {
	if x < 0 || y < 0 || x >= m.w || y >= m.h {
		return
	}
	i := (y*m.w + x) * 3
	m.pix[i], m.pix[i+1], m.pix[i+2] = byte(float64(c[0])*k), byte(float64(c[1])*k), byte(float64(c[2])*k)
}

func inRound(x, y, w, h, r int) bool {
	cx, cy := x, y
	switch {
	case x < r:
		cx = r
	case x >= w-r:
		cx = w - r - 1
	}
	switch {
	case y < r:
		cy = r
	case y >= h-r:
		cy = h - r - 1
	}
	dx, dy := x-cx, y-cy
	return dx*dx+dy*dy <= r*r
}

func (b drawBlk) draw(m *rgb, edge, face [3]byte) {
	r := b.w / 7
	for y := 0; y < b.h; y++ {
		for x := 0; x < b.w; x++ {
			if !inRound(x, y, b.w, b.h, r) {
				continue
			}
			c := face
			if !inRound(x-2, y-2, b.w-4, b.h-4, max(1, r-2)) || x < 2 || y < 2 {
				c = edge
			}
			// 图案：中间 0.5 大小。
			ix, iy := float64(x)-float64(b.w)/2, float64(y)-float64(b.h)/2
			s := float64(min(b.w, b.h)) * 0.25
			in := false
			switch b.icon {
			case 0:
				in = ix*ix+iy*iy <= s*s
			case 1:
				in = math.Abs(ix) <= s && math.Abs(iy) <= s
			case 2:
				in = iy <= s && iy >= -s && math.Abs(ix) <= (iy+s)/2
			case 3:
				in = (math.Abs(ix) <= s && math.Abs(iy) <= s/3) || (math.Abs(iy) <= s && math.Abs(ix) <= s/3)
			}
			if in {
				c = b.color
			}
			fillPx(m, b.x+x, b.y+y, c, b.dim)
		}
	}
}

func bg(w, h int, c [3]byte) *rgb {
	m := &rgb{w: w, h: h, pix: make([]byte, w*h*3)}
	for i := 0; i < len(m.pix); i += 3 {
		m.pix[i], m.pix[i+1], m.pix[i+2] = c[0], c[1], c[2]
	}
	return m
}

var (
	red   = [3]byte{220, 40, 40}
	blue  = [3]byte{40, 80, 220}
	green = [3]byte{30, 170, 60}
)

// 两层：下面一层 6×4 挨着摆、被压的压暗；上面一层 5×3 错开半块。
func twoLayers(dimLower bool) (*rgb, []drawBlk, []drawBlk) {
	m := bg(560, 460, [3]byte{60, 110, 90})
	kinds := []struct {
		icon int
		c    [3]byte
	}{{0, red}, {0, blue}, {1, red}, {2, green}}
	var lower, upper []drawBlk
	for j := 0; j < 4; j++ {
		for i := 0; i < 6; i++ {
			k := kinds[(i+j*6)%4]
			d := 1.0
			if dimLower {
				d = 0.55
			}
			lower = append(lower, drawBlk{x: 40 + i*60, y: 40 + j*70, w: 60, h: 70, icon: k.icon, color: k.c, dim: d})
		}
	}
	for j := 0; j < 3; j++ {
		for i := 0; i < 5; i++ {
			k := kinds[(i+j*5+1)%4]
			upper = append(upper, drawBlk{x: 70 + i*60, y: 75 + j*70, w: 60, h: 70, icon: k.icon, color: k.c, dim: 1})
		}
	}
	// 下层没被压着的（四个角上那几块的外侧、边上的）不压暗：只有和上层重叠的才暗。
	for i := range lower {
		covered := false
		for _, u := range upper {
			if lower[i].x < u.x+u.w && u.x < lower[i].x+lower[i].w && lower[i].y < u.y+u.h && u.y < lower[i].y+lower[i].h {
				covered = true
			}
		}
		if !covered {
			lower[i].dim = 1
		}
	}
	edge, face := [3]byte{90, 70, 50}, [3]byte{245, 235, 215}
	for _, b := range lower {
		b.draw(m, edge, face)
	}
	for _, b := range upper {
		b.draw(m, edge, face)
	}
	return m, lower, upper
}

// match：找到的块里和 b 的框最像的那块。
func matchBlk(res blkResult, b drawBlk) *blkOut {
	var best *blkOut
	bi := 0.0
	for _, t := range res.Tiles {
		x0, y0 := max(t.B[0], b.x), max(t.B[1], b.y)
		x1, y1 := min(t.B[0]+t.B[2], b.x+b.w), min(t.B[1]+t.B[3], b.y+b.h)
		if x1 <= x0 || y1 <= y0 {
			continue
		}
		in := float64((x1 - x0) * (y1 - y0))
		iou := in / (float64(t.B[2]*t.B[3]+b.w*b.h) - in)
		if iou > bi {
			bi, best = iou, t
		}
	}
	if bi < 0.7 {
		return nil
	}
	return best
}

func checkLayers(t *testing.T, dimLower bool) {
	m, lower, upper := twoLayers(dimLower)
	res := findTiles(m)
	dumpTiles(t, "layers", m, res)
	// 挨着摆、带描边：量到的是块面（比画的小一圈描边）。
	if u := res.Unit; u[0] < 54 || u[0] > 60 || u[1] < 64 || u[1] > 70 {
		t.Fatalf("unit = %v", res.Unit)
	}
	// 下层中间那些整个被盖住，看不到。
	hidden := func(l drawBlk) bool {
		for y := l.y; y < l.y+l.h; y += 2 {
			for x := l.x; x < l.x+l.w; x += 2 {
				in := false
				for _, u := range upper {
					in = in || x >= u.x && x < u.x+u.w && y >= u.y && y < u.y+u.h
				}
				if !in {
					return false
				}
			}
		}
		return true
	}
	want := len(upper)
	for _, l := range lower {
		if !hidden(l) {
			want++
		}
	}
	if len(res.Tiles) != want {
		for _, x := range res.Tiles {
			t.Logf("b %v vis %v type %v top %v z %d under %v dim %v", x.B, x.Vis, x.Type != nil, x.Top, x.Z, x.Under, x.Dim)
		}
		t.Fatalf("found %d tiles", len(res.Tiles))
	}
	types := map[string]string{} // 画的类别 → 认出的
	key := func(b drawBlk) string { return string(rune('0'+b.icon)) + string(b.color[:]) }
	for _, u := range upper {
		f := matchBlk(res, u)
		if f == nil {
			t.Fatalf("upper %+v not found", u)
		}
		if !f.Top || f.Dim || f.Vis < 0.99 || f.Type == nil {
			t.Errorf("upper %+v → %+v", u, *f)
			continue
		}
		if was, ok := types[key(u)]; ok && was != *f.Type {
			t.Errorf("upper %+v type %s, same kind was %s", u, *f.Type, was)
		}
		types[key(u)] = *f.Type
	}
	seen := map[string]string{}
	for k, v := range types {
		if o, ok := seen[v]; ok {
			t.Errorf("kinds %q and %q both type %s", o, k, v)
		}
		seen[v] = k
	}
	for i, l := range lower {
		f := matchBlk(res, l)
		if hidden(l) {
			if f != nil {
				t.Errorf("hidden lower %d found %+v", i, *f)
			}
			continue
		}
		if f == nil {
			t.Errorf("lower %d not found", i)
			continue
		}
		if f.Top { // 下层看得到的每块都和上层重叠
			t.Errorf("lower %d says top: %+v", i, *f)
		}
		if dimLower && !f.Dim {
			t.Errorf("lower %d not dim: %+v", i, *f)
		}
		if f.Z >= 1 {
			t.Errorf("lower %d z = %d", i, f.Z)
		}
		if f.Type != nil {
			if want, ok := types[key(l)]; ok && want != *f.Type && f.TC > 0.6 {
				t.Errorf("lower %d type %s (tc %v), want %s", i, *f.Type, f.TC, want)
			}
		}
	}
}

func TestTilesLayersDimmed(t *testing.T) { checkLayers(t, true) }

// 有的画风被压住也不变暗：只能靠边框。
func TestTilesLayersGeometryOnly(t *testing.T) { checkLayers(t, false) }

func TestTilesNothing(t *testing.T) {
	m := bg(400, 300, [3]byte{200, 200, 200})
	m.block(20, 20, 380, 40, 0) // 一条横杠
	res := findTiles(m)
	if len(res.Tiles) != 0 {
		t.Errorf("found %d", len(res.Tiles))
	}
}

func TestTilesSpeed(t *testing.T) {
	// 2 倍屏整张：10×6 的块铺满一大片。
	m := bg(2560, 1600, [3]byte{30, 30, 40})
	edge, face := [3]byte{20, 20, 20}, [3]byte{240, 240, 240}
	cols := [][3]byte{red, blue, green}
	for j := 0; j < 8; j++ {
		for i := 0; i < 14; i++ {
			drawBlk{x: 300 + i*130, y: 200 + j*150, w: 120, h: 140, icon: (i + j) % 4, color: cols[(i*j)%3], dim: 1}.draw(m, edge, face)
		}
	}
	if os.Getenv("QIAO_TILES_TRACE") != "" {
		blkTrace = t.Logf
		findTiles(m)
		blkTrace = nil
	}
	findTiles(m)
	t0 := time.Now()
	res := findTiles(m)
	d := time.Since(t0)
	t.Logf("2560×1600: %d tiles, %v", len(res.Tiles), d)
	dumpTiles(t, "speed", m, res)
	if len(res.Tiles) != 112 {
		t.Errorf("found %d", len(res.Tiles))
	}
	kinds := map[[2]int]bool{}
	for j := 0; j < 8; j++ {
		for i := 0; i < 14; i++ {
			kinds[[2]int{(i + j) % 4, (i * j) % 3}] = true
		}
	}
	if len(res.Types) != len(kinds) {
		t.Errorf("types %d, want %d", len(res.Types), len(kinds))
	}
}

// 调试：QIAO_TILES_DUMP=目录 时把认出的块画在图上存成 PNG。
func dumpTiles(t *testing.T, name string, m *rgb, res blkResult) {
	dir := os.Getenv("QIAO_TILES_DUMP")
	if dir == "" {
		return
	}
	img := image.NewRGBA(image.Rect(0, 0, m.w, m.h))
	for i := 0; i < m.w*m.h; i++ {
		img.Pix[i*4], img.Pix[i*4+1], img.Pix[i*4+2], img.Pix[i*4+3] = m.pix[i*3], m.pix[i*3+1], m.pix[i*3+2], 255
	}
	for _, b := range res.Tiles {
		c := color.RGBA{255, 0, 255, 255}
		if !b.Top {
			c = color.RGBA{0, 200, 255, 255}
		}
		for x := b.B[0]; x < b.B[0]+b.B[2]; x++ {
			img.Set(x, b.B[1], c)
			img.Set(x, b.B[1]+b.B[3]-1, c)
		}
		for y := b.B[1]; y < b.B[1]+b.B[3]; y++ {
			img.Set(b.B[0], y, c)
			img.Set(b.B[0]+b.B[2]-1, y, c)
		}
	}
	f, err := os.Create(filepath.Join(dir, name+".png"))
	if err != nil {
		t.Log(err)
		return
	}
	defer f.Close()
	png.Encode(f, img)
}

// 调试：QIAO_TILES_IMG=一张或几张图（逗号隔开），QIAO_TILES_DUMP=目录：认一遍，把框画上存下来。
func TestTilesDumpFiles(t *testing.T) {
	list := os.Getenv("QIAO_TILES_IMG")
	if list == "" {
		t.Skip("没给 QIAO_TILES_IMG")
	}
	blkTrace = t.Logf
	defer func() { blkTrace = nil }()
	for _, p := range strings.Split(list, ",") {
		m, err := loadRGB(p)
		if err != nil {
			t.Fatal(err)
		}
		t0 := time.Now()
		res := findTiles(m)
		t.Logf("%s: unit %v, %d tiles, %d types, %v", p, res.Unit, len(res.Tiles), len(res.Types), time.Since(t0))
		name := strings.ReplaceAll(strings.TrimSuffix(p, ".png"), "/", "_")
		dumpTiles(t, name[max(0, len(name)-60):], m, res)
	}
}

// 小方框铺满一整张（相册缩略图墙、像素画）：不是一盘块，而且要很快回（12-18 复审：以前要 3–5 秒，挤掉同一次看屏的识字）。
func TestTilesDenseSmallSquaresFast(t *testing.T) {
	m := bg(2560, 1600, [3]byte{30, 30, 40})
	edge, face := [3]byte{20, 20, 20}, [3]byte{240, 240, 240}
	cols := [][3]byte{red, blue, green}
	for j := 0; j*15+16 < 1600; j++ {
		for i := 0; i*15+16 < 2560; i++ {
			drawBlk{x: 2 + i*15, y: 2 + j*15, w: 13, h: 13, icon: (i + j) % 4, color: cols[(i*7+j)%3], dim: 1}.draw(m, edge, face)
		}
	}
	findTiles(m)
	t0 := time.Now()
	res := findTiles(m)
	d := time.Since(t0)
	t.Logf("dense 13px: %d tiles, %v", len(res.Tiles), d)
	if len(res.Tiles) > blkMax {
		t.Errorf("found %d > %d", len(res.Tiles), blkMax)
	}
	if d > time.Second {
		t.Errorf("took %v", d)
	}
}

// 并行段里出了错：抛回调用的 goroutine（handleTiles 接住、只回这一张认不了），进程不退。
func TestParPanicComesBack(t *testing.T) {
	for _, run := range []func(){
		func() { par(1024, func(a, b int) { panic("boom") }) },
		func() { parCollect(1024, func(a, b int) []int { panic("boom") }) },
	} {
		got := func() (r any) {
			defer func() { r = recover() }()
			run()
			return nil
		}()
		if got != "boom" {
			t.Errorf("recovered %v", got)
		}
	}
}

// 收集槽：盘下面一块底板，七个格子，前三个放着块。槽里的块进 slot、和盘里同样图案的同一类，不进 tiles。
func TestTilesSlot(t *testing.T) {
	m := bg(600, 560, [3]byte{60, 110, 90})
	edge, face := [3]byte{20, 20, 20}, [3]byte{240, 240, 240}
	kinds := []struct {
		icon int
		c    [3]byte
	}{{0, red}, {1, blue}, {2, green}, {3, red}}
	var board []drawBlk
	for j := 0; j < 4; j++ {
		for i := 0; i < 6; i++ {
			k := kinds[(i+j)%4]
			b := drawBlk{x: 40 + i*66, y: 30 + j*76, w: 60, h: 70, icon: k.icon, color: k.c, dim: 1}
			b.draw(m, edge, face)
			board = append(board, b)
		}
	}
	plate := [3]byte{40, 70, 60}
	drawBlk{x: 30, y: 370, w: 7*66 + 14, h: 92, icon: -1, dim: 1}.draw(m, plate, plate)
	var inTray []drawBlk
	for i := 0; i < 7; i++ {
		b := drawBlk{x: 40 + i*66, y: 381, w: 60, h: 70, icon: -1, dim: 1}
		if i < 3 {
			k := kinds[i]
			b.icon, b.color = k.icon, k.c
			b.draw(m, edge, face)
			inTray = append(inTray, b)
		} else {
			b.draw(m, [3]byte{30, 55, 48}, [3]byte{50, 85, 72})
		}
	}
	// 第四格（空的）里撒几个亮点：是特效，不是块。
	for k := 0; k < 5; k++ {
		x, y := 40+3*66+8+k*10, 381+10+(k%3)*20
		m.block(x, y, x+4, y+4, 250)
	}
	res := findTiles(m)
	dumpTiles(t, "slot", m, res)
	if res.Slot == nil {
		t.Fatalf("no slot; %d tiles", len(res.Tiles))
	}
	if len(res.Slot.Tiles) != 3 {
		t.Fatalf("slot has %d tiles, want 3: %v", len(res.Slot.Tiles), res.Slot.B)
	}
	if res.Slot.Cap != 7 {
		t.Errorf("slot cap %d, want 7", res.Slot.Cap)
	}
	for _, x := range res.Tiles {
		if x.B[1] > 360 {
			t.Errorf("tray tile in tiles: %v", x.B)
		}
	}
	for i, st := range res.Slot.Tiles {
		want := matchBlk(res, board[i]) // 盘里第一排前三块和槽里三块一样
		if want == nil || want.Type == nil || st.Type == nil || *st.Type != *want.Type {
			t.Errorf("slot tile %d %v type %v, board %+v", i, st.B, st.Type, want)
		}
		if abs(st.B[0]-inTray[i].x) > 3 {
			t.Errorf("slot tile %d at %v, want x %d", i, st.B, inTray[i].x)
		}
	}
}

func (m *rgb) fill(x0, y0, w, h int, c [3]byte) {
	for y := y0; y < y0+h; y++ {
		for x := x0; x < x0+w; x++ {
			i := (y*m.w + x) * 3
			m.pix[i], m.pix[i+1], m.pix[i+2] = c[0], c[1], c[2]
		}
	}
}

// 没有格子的收集槽：一个深色长条，下边被一排栏杆柱挡成几段；空的时候也要认出槽，放进去的块进 slot、不进 tiles。
func TestTilesSlotPlain(t *testing.T) {
	for _, n := range []int{0, 2} {
		m := bg(600, 560, [3]byte{150, 200, 110})
		edge, face := [3]byte{20, 20, 20}, [3]byte{240, 240, 240}
		kinds := []struct {
			icon int
			c    [3]byte
		}{{0, red}, {1, blue}, {2, green}, {3, red}}
		for j := 0; j < 4; j++ {
			for i := 0; i < 6; i++ {
				k := kinds[(i+j)%4]
				drawBlk{x: 40 + i*66, y: 30 + j*76, w: 60, h: 70, icon: k.icon, color: k.c, dim: 1}.draw(m, edge, face)
			}
		}
		// 底板：浅棕的框、深棕的底。
		m.fill(20, 380, 520, 110, [3]byte{200, 130, 60})
		m.fill(30, 390, 500, 90, [3]byte{140, 85, 35})
		// 栏杆柱：把底板下边挡断。
		for x := 20; x < 540; x += 60 {
			m.fill(x, 460, 12, 50, [3]byte{220, 160, 80})
		}
		for i := 0; i < n; i++ {
			k := kinds[0]
			drawBlk{x: 36 + i*64, y: 400, w: 60, h: 70, icon: k.icon, color: k.c, dim: 1}.draw(m, edge, face)
		}
		res := findTiles(m)
		dumpTiles(t, fmt.Sprintf("slot-plain-%d", n), m, res)
		if res.Slot == nil {
			t.Errorf("%d in tray: no slot; %d tiles", n, len(res.Tiles))
			continue
		}
		if len(res.Slot.Tiles) != n {
			t.Errorf("%d in tray: slot has %d tiles", n, len(res.Slot.Tiles))
		}
		for _, x := range res.Tiles {
			if x.B[1] > 360 {
				t.Errorf("%d in tray: tray tile in tiles: %v", n, x.B)
			}
		}
	}
}

// 槽在盘下面隔两排、槽里的块正好对着盘上的列：还是槽，不能当成盘上的一排（槽里的块不能报成能点）。
func TestTilesSlotUnderColumns(t *testing.T) {
	for _, n := range []int{1, 2, 3} {
		m := bg(600, 640, [3]byte{150, 200, 110})
		edge, face := [3]byte{20, 20, 20}, [3]byte{240, 240, 240}
		kinds := []struct {
			icon int
			c    [3]byte
		}{{0, red}, {1, blue}, {2, green}, {3, red}}
		for j := 0; j < 4; j++ {
			for i := 0; i < 6; i++ {
				k := kinds[(i+j)%4]
				drawBlk{x: 40 + i*66, y: 30 + j*76, w: 60, h: 70, icon: k.icon, color: k.c, dim: 1}.draw(m, edge, face)
			}
		}
		// 底板的格子和盘上的列对齐，槽里的块比盘上最后一排低两排（y 258 + 2×76）。
		m.fill(20, 400, 520, 110, [3]byte{200, 130, 60})
		m.fill(30, 405, 500, 100, [3]byte{140, 85, 35})
		for i := 0; i < n; i++ {
			k := kinds[i%4]
			drawBlk{x: 40 + i*66, y: 410, w: 60, h: 70, icon: k.icon, color: k.c, dim: 1}.draw(m, edge, face)
		}
		res := findTiles(m)
		dumpTiles(t, fmt.Sprintf("slot-cols-%d", n), m, res)
		if res.Slot == nil {
			t.Errorf("%d in tray under the columns: no slot; %d tiles", n, len(res.Tiles))
			continue
		}
		if len(res.Slot.Tiles) != n {
			t.Errorf("%d in tray under the columns: slot has %d tiles", n, len(res.Slot.Tiles))
		}
		for _, x := range res.Tiles {
			if x.B[1] > 380 {
				t.Errorf("%d in tray under the columns: tray tile in tiles: %v", n, x.B)
			}
		}
	}
}

// minUnit：块比它小就不认；不比它小照样认。
func TestTilesMinUnit(t *testing.T) {
	m, _, _ := twoLayers(true)
	if res := findTilesMin(m, 80); res.Unit[0] != 0 || len(res.Tiles) != 0 {
		t.Errorf("minUnit 80: unit %v, %d tiles", res.Unit, len(res.Tiles))
	}
	if res := findTilesMin(m, 50); res.Unit[0] == 0 {
		t.Errorf("minUnit 50: nothing found")
	}
}

// 槽里的块和盘上的参照块只差右上角一个小方块（另一种图案）：slotSpike 要看得出来；同一种图案、
// 槽里的块大一圈（量到的是格子）、挪了几个像素、参照块描了一圈边（选中）都不算差别。
func TestSlotSpikeBadge(t *testing.T) {
	m := bg(420, 200, [3]byte{40, 44, 52})
	tile := func(x, y, w int, badge, ring bool) {
		m.fill(x, y, w, w, [3]byte{30, 32, 38})
		for yy := 0; yy < w; yy++ {
			for xx := 0; xx < w; xx++ {
				if (xx+yy*2/3)%(w/4) < w/10 {
					fillPx(m, x+xx, y+yy, [3]byte{90, 100, 120}, 1)
				}
			}
		}
		if badge {
			m.fill(x+w*76/100, y+w*8/100, w*12/100, w*12/100, [3]byte{250, 250, 250})
		}
		if ring {
			for k := 0; k < w/14; k++ {
				for q := 0; q < w; q++ {
					fillPx(m, x+q, y+k, [3]byte{250, 160, 20}, 1)
					fillPx(m, x+q, y+w-1-k, [3]byte{250, 160, 20}, 1)
					fillPx(m, x+k, y+q, [3]byte{250, 160, 20}, 1)
					fillPx(m, x+w-1-k, y+q, [3]byte{250, 160, 20}, 1)
				}
			}
		}
	}
	tile(20, 20, 80, false, true) // 盘上的参照块（选中，描了边）
	tile(140, 26, 80, false, false)
	tile(280, 26, 80, true, false)
	ref := [4]int{20, 20, 80, 80}
	same := slotSpike(m, 1, [4]int{134, 20, 92, 92}, ref, 80, true)
	diff := slotSpike(m, 1, [4]int{274, 20, 92, 92}, ref, 80, true)
	t.Logf("same %d, badge %d", same, diff)
	if same > blkSpikeMin || diff <= blkSpikeMin*2 {
		t.Fatalf("same %d, badge %d", same, diff)
	}
}

// dropOdd：块面和盘外背景差得不多（十几到四十）时，框里一片纯色的（盘底上的空位）去掉，有图案的（深色主题的真块）留着。
func TestDropOddPlainGap(t *testing.T) {
	m := bg(400, 200, [3]byte{46, 39, 31})
	m.fill(40, 40, 60, 60, [3]byte{58, 51, 45}) // 空位：盘底，一片纯色
	m.fill(160, 40, 60, 60, [3]byte{58, 51, 45})
	for y := 50; y < 90; y++ { // 真块：同一个块面颜色，中间有图案
		for x := 170; x < 210; x++ {
			if (x+y)%8 < 4 {
				fillPx(m, x, y, [3]byte{200, 120, 60}, 1)
			}
		}
	}
	face := [3]float64{58, 51, 45}
	gap := &blkOut{box: [4]int{40, 40, 60, 60}, Top: true, face: face}
	tile := &blkOut{box: [4]int{160, 40, 60, 60}, Top: true, face: face}
	out := dropOdd(m, []*blkOut{gap, tile})
	if len(out) != 1 || out[0] != tile {
		t.Fatalf("kept %d, want only the patterned tile", len(out))
	}
}

// 厚边画风：块面描一圈深色细边、圆角只有三个像素，底下还有一道厚边（侧面）；同一层的块左右、上下都贴着摆，
// 上一层错开半块压在下一层上。被压着的块压暗。
type thickPal struct{ line, face, side [3]byte }

// k：画几倍大（圆角、描边跟着放大）。
func drawThick(m *rgb, x, y, w, h, t, k int, icon int, c [3]byte, dim float64, p thickPal) {
	r, lw := 3*k, 2*k
	for yy := 0; yy < h+t; yy++ {
		for xx := 0; xx < w; xx++ {
			if !inRound(xx, yy, w, h+t, r) {
				continue
			}
			col := p.side
			inner := inRound(xx-lw, yy-lw, w-2*lw, h+t-2*lw, r-lw/2) && xx >= lw && yy >= lw
			if yy < h {
				col = p.face
				inner = inRound(xx-lw, yy-lw, w-2*lw, h-2*lw, r-lw/2) && xx >= lw && yy >= lw
			}
			if !inner {
				col = p.line
			}
			if yy < h && inner {
				ix, iy := float64(xx)-float64(w)/2, float64(yy)-float64(h)/2
				s := float64(min(w, h)) * 0.27
				in := false
				switch icon {
				case 0:
					in = ix*ix+iy*iy <= s*s
				case 1:
					in = math.Abs(ix) <= s && math.Abs(iy) <= s
				case 2:
					in = iy <= s && iy >= -s && math.Abs(ix) <= (iy+s)/2
				case 3:
					in = (math.Abs(ix) <= s && math.Abs(iy) <= s/3) || (math.Abs(iy) <= s && math.Abs(ix) <= s/3)
				case 4:
					in = math.Abs(ix)+math.Abs(iy) <= s
				}
				if in {
					col = c
				}
			}
			fillPx(m, x+xx, y+yy, col, dim)
		}
	}
}

type thickBlk struct {
	x, y, kind int
	top, half  bool
}

var thickKinds = []struct {
	icon int
	c    [3]byte
}{{0, [3]byte{230, 120, 30}}, {1, [3]byte{20, 150, 150}}, {2, [3]byte{160, 120, 20}}, {3, [3]byte{200, 40, 160}}, {4, [3]byte{40, 50, 150}}}

// thickBoard：下层 6×5、上层 5×4（错开半块），都贴着摆；底下一块槽底板，再往下三个道具按钮；
// 顶上一条标题栏、一块日期牌、左上一个设置按钮。inTray：槽里放几块（比盘上的块大四分之一，相隔四个像素）。
// 先画成两倍大再缩小，盘上再加一点噪声：块的边落在两个像素中间（真截图里常见），量出来的竖边在相邻两列之间跳，
// 连不成一整条。
// fly：再画一块正飞进槽里的，压在槽的上边框上（盘上那么大，四周没别的块）。
func thickBoard(inTray int, fly bool) (m *rgb, blks []thickBlk, tray []thickBlk, w, h int) {
	const s = 2
	w, h = 48, 50
	const t = 6
	p := thickPal{line: [3]byte{45, 40, 70}, face: [3]byte{236, 232, 250}, side: [3]byte{130, 110, 175}}
	m = bg(520*s, 960*s, [3]byte{70, 140, 170})
	// 标题栏、日期牌、设置按钮。
	m.fill(0, 0, 520*s, 40*s, [3]byte{250, 250, 250})
	for i := 0; i < 5; i++ {
		m.fill((200+i*24)*s, 14*s, 18*s, 12*s, [3]byte{30, 30, 30})
	}
	m.fill(180*s, 60*s, 160*s, 32*s, [3]byte{20, 20, 20})
	for i := 0; i < 4; i++ {
		m.fill((196+i*34)*s, 68*s, 24*s, 16*s, [3]byte{250, 250, 250})
	}
	drawBlk{x: 12 * s, y: 56 * s, w: 44 * s, h: 44 * s, icon: 0, color: [3]byte{250, 250, 250}, dim: 1}.draw(m, [3]byte{10, 20, 40}, [3]byte{40, 120, 220})
	x0, y0 := 70, 150
	for j := 0; j < 5; j++ {
		for i := 0; i < 6; i++ {
			blks = append(blks, thickBlk{x: x0 + i*w, y: y0 + j*(h+t), kind: (i*3 + j*4) % len(thickKinds)})
		}
	}
	// 上层：一片贴着的块，图案打乱（同一列、同一行不是同一种）。上下两排压住两个像素；单数排往右挪半个像素
	// （画在两倍大上挪一个像素）：竖边在相邻两列之间来回跳、角上的圆弧糊掉，头一遍凑不齐方框，要靠第二遍
	// 从长竖线中间截。
	for j := 0; j < 4; j++ {
		for i := 0; i < 5; i++ {
			blks = append(blks, thickBlk{x: x0 + w/2 + i*w, y: y0 + (h+t)/2 + j*(h+t-2), kind: (i*2 + j*3 + 1) % len(thickKinds), top: true, half: j%2 == 1})
		}
	}
	for _, b := range blks {
		dim := 1.0
		if !b.top {
			for _, u := range blks {
				if u.top && b.x < u.x+w && u.x < b.x+w && b.y < u.y+h+t && u.y < b.y+h+t {
					dim = 0.6
				}
			}
		}
		kd := thickKinds[b.kind]
		half := 0
		if b.half {
			half = 1
		}
		drawThick(m, b.x*s+1+half, b.y*s+1, w*s, h*s, t*s, s, kd.icon, kd.c, dim, p)
	}
	// 槽：浅色框、深色底。
	m.fill(30*s, 600*s, 460*s, 100*s, [3]byte{120, 130, 150})
	m.fill(40*s, 610*s, 440*s, 80*s, [3]byte{50, 60, 80})
	tw, th := w*5/4, h*5/4
	for i := 0; i < inTray; i++ {
		b := thickBlk{x: 48 + i*(tw+4), y: 612, kind: blks[len(blks)-1-i].kind, top: true}
		kd := thickKinds[b.kind]
		drawThick(m, b.x*s+1, b.y*s+1, tw*s, th*s, t*s, s, kd.icon, kd.c, 1, p)
		tray = append(tray, b)
	}
	if fly {
		kd := thickKinds[0]
		drawThick(m, thickFlyX*s+1, (600-h*3/4)*s+1, w*s, h*s, t*s, s, kd.icon, kd.c, 1, p)
	}
	// 三个道具按钮：圆角蓝块，上面一条白字。
	for i := 0; i < 3; i++ {
		x := 50 + i*160
		drawBlk{x: x * s, y: 780 * s, w: 100 * s, h: 80 * s, icon: -1, dim: 1}.draw(m, [3]byte{10, 30, 80}, [3]byte{50, 130, 230})
		m.fill((x+25)*s, 835*s, 50*s, 12*s, [3]byte{250, 250, 250})
	}
	m = shrinkBy(m, s)
	// 盘上带一点噪声（压缩留下的）：每个像素差一两个亮度（定好的伪随机数，每次一样）。
	seed := uint32(12345)
	for y := 140; y < 460; y++ {
		for x := 60; x < 430; x++ {
			for c := 0; c < 3; c++ {
				seed = seed*1664525 + 1013904223
				i := (y*m.w+x)*3 + c
				m.pix[i] = byte(min(255, max(0, int(m.pix[i])+int(seed>>30)-2)))
			}
		}
	}
	return m, blks, tray, w, h
}

const thickFlyX = 300

func TestTilesThickEdge(t *testing.T) {
	for _, tc := range []struct {
		n   int
		fly bool
	}{{0, false}, {1, false}, {3, false}, {3, true}} {
		n := tc.n
		m, blks, tray, w, h := thickBoard(n, tc.fly)
		var log strings.Builder
		blkTrace = func(f string, a ...any) { fmt.Fprintf(&log, f+"\n", a...) }
		res := findTiles(m)
		blkTrace = nil
		dumpTiles(t, fmt.Sprintf("thick-%d", n), m, res)
		// 要真走第二遍（头一遍凑不齐，第二遍从长竖线中间截出方框）。
		if !strings.Contains(log.String(), "\nagain:") {
			t.Fatalf("tray %d: no second pass:\n%s", n, log.String())
		}
		// 量到的是块面（比画的小一圈描边），或者连着底下的厚边。
		if u := res.Unit; u[0] < w-6 || u[0] > w+2 || u[1] < h-6 || u[1] > h+8 {
			t.Fatalf("tray %d: unit %v, want about %d×%d", n, res.Unit, w, h)
		}
		types := map[int]string{}
		for _, b := range blks {
			if !b.top {
				continue
			}
			f := matchBlk(res, drawBlk{x: b.x, y: b.y, w: w, h: h})
			if f == nil || !f.Top || f.Type == nil {
				t.Errorf("tray %d: top tile at %d,%d → %+v", n, b.x, b.y, f)
				continue
			}
			if was, ok := types[b.kind]; ok && was != *f.Type {
				t.Errorf("tray %d: tile at %d,%d type %s, same kind was %s", n, b.x, b.y, *f.Type, was)
			}
			types[b.kind] = *f.Type
		}
		if len(types) != len(thickKinds) {
			t.Errorf("tray %d: %d kinds found on top, want %d", n, len(types), len(thickKinds))
		}
		seen := map[string]int{}
		for k, v := range types {
			if o, ok := seen[v]; ok {
				t.Errorf("tray %d: kinds %d and %d both type %s", n, o, k, v)
			}
			seen[v] = k
		}
		// 标题栏、日期牌、设置按钮、道具按钮、槽都不是盘上的块。
		for _, x := range res.Tiles {
			if tc.fly && abs(x.B[0]-thickFlyX) <= w/2 {
				continue // 飞着的那块
			}
			if cy := x.B[1] + x.B[3]/2; cy < 140 || cy > 500 {
				t.Errorf("tray %d: tile off the board: %v", n, x.B)
			}
		}
		if res.Slot == nil {
			t.Errorf("tray %d: no slot", n)
			continue
		}
		if len(res.Slot.Tiles) != n {
			t.Errorf("tray %d: slot has %d tiles", n, len(res.Slot.Tiles))
			continue
		}
		for i, st := range res.Slot.Tiles {
			if abs(st.B[0]-tray[i].x) > 4 {
				t.Errorf("tray %d: slot tile %d at %v, want x %d", n, i, st.B, tray[i].x)
			}
			if want, ok := types[tray[i].kind]; ok && (st.Type == nil || *st.Type != want) {
				t.Errorf("tray %d: slot tile %d type %v, want %s", n, i, st.Type, want)
			}
		}
	}
}

// 格线贯通的界面（图标墙、日历、周期表那样）：一片格子共用一像素的格线，格子里各有一个图标、一行小字。
// 不是块：格子是一刀刀切出来的，角上是十字、没有圆角。
func TestTilesGridNotTiles(t *testing.T) {
	type look struct {
		name           string
		cw, ch, nx, ny int
		bg, line, ink  [3]byte
		tint           bool // 每格一种底色（周期表那样）
	}
	for _, lk := range []look{
		{"logo-wall", 96, 72, 8, 6, [3]byte{250, 250, 250}, [3]byte{215, 215, 220}, [3]byte{60, 70, 90}, false},
		{"calendar", 64, 56, 7, 6, [3]byte{255, 255, 255}, [3]byte{200, 200, 205}, [3]byte{40, 40, 40}, false},
		{"table-dark", 48, 50, 10, 7, [3]byte{28, 30, 36}, [3]byte{70, 74, 84}, [3]byte{230, 230, 235}, true},
	} {
		x0, y0 := 40, 80
		m := bg(x0*2+lk.nx*lk.cw+1, y0+40+lk.ny*lk.ch+1, lk.bg)
		m.fill(0, 0, m.w, 40, [3]byte{240, 240, 244})
		for j := 0; j < lk.ny; j++ {
			for i := 0; i < lk.nx; i++ {
				x, y := x0+i*lk.cw, y0+j*lk.ch
				if lk.tint {
					c := [3]byte{byte(40 + (i*37+j*53)%60), byte(44 + (i*29+j*41)%60), byte(50 + (i*17+j*23)%60)}
					m.fill(x+1, y+1, lk.cw-1, lk.ch-1, c)
				}
				// 图标：每格一种（圆、方、三角、十字、菱形轮流），下面一行小字。
				s := float64(min(lk.cw, lk.ch)) * 0.2
				cx, cy := float64(x)+float64(lk.cw)/2, float64(y)+float64(lk.ch)*0.4
				for yy := y + 2; yy < y+lk.ch-1; yy++ {
					for xx := x + 2; xx < x+lk.cw-1; xx++ {
						ix, iy := float64(xx)-cx, float64(yy)-cy
						in := false
						switch (i + j*3) % 5 {
						case 0:
							in = ix*ix+iy*iy <= s*s
						case 1:
							in = math.Abs(ix) <= s && math.Abs(iy) <= s
						case 2:
							in = iy <= s && iy >= -s && math.Abs(ix) <= (iy+s)/2
						case 3:
							in = (math.Abs(ix) <= s && math.Abs(iy) <= s/3) || (math.Abs(iy) <= s && math.Abs(ix) <= s/3)
						case 4:
							in = math.Abs(ix)+math.Abs(iy) <= s
						}
						if in {
							fillPx(m, xx, yy, lk.ink, 1)
						}
					}
				}
				m.fill(x+lk.cw/2-lk.cw/5, y+lk.ch*3/4, lk.cw*2/5, 3, lk.ink)
			}
		}
		// 格线最后画（共用一像素）。
		for i := 0; i <= lk.nx; i++ {
			m.fill(x0+i*lk.cw, y0, 1, lk.ny*lk.ch+1, lk.line)
		}
		for j := 0; j <= lk.ny; j++ {
			m.fill(x0, y0+j*lk.ch, lk.nx*lk.cw+1, 1, lk.line)
		}
		res := findTiles(m)
		dumpTiles(t, "grid-"+lk.name, m, res)
		if len(res.Tiles) != 0 || res.Slot != nil {
			t.Errorf("%s: %d tiles (unit %v), slot %v; want none", lk.name, len(res.Tiles), res.Unit, res.Slot != nil)
		}
	}
}

// 盘里单摆着的一块（和成片的隔着一块多的空）：整块露着、落在盘的范围里就留下；盘外远处的一块（按钮）不留。
func TestBoardKeepsLoneTile(t *testing.T) {
	g := &blkGeom{W: 50, H: 50, r: 4}
	var ts []*blkOut
	for _, x0 := range []int{100, 500} { // 左右两片
		for j := 0; j < 3; j++ {
			for i := 0; i < 3; i++ {
				ts = append(ts, &blkOut{box: [4]int{x0 + i*52, 100 + j*52, 50, 50}, full: true})
			}
		}
	}
	lone := &blkOut{box: [4]int{330, 204, 50, 50}, full: true} // 两片中间、和最下一排一样高，两边都隔着一块多
	far := &blkOut{box: [4]int{330, 600, 50, 50}, full: true}  // 盘下面老远：按钮
	out := board(append(ts, lone, far), g)
	has := func(x *blkOut) bool {
		for _, o := range out {
			if o == x {
				return true
			}
		}
		return false
	}
	if !has(lone) {
		t.Errorf("lone tile inside the board dropped")
	}
	if has(far) {
		t.Errorf("far tile kept")
	}
}

// 第二关：大片旁边隔着两块多单摆着一小摞（斜着错开半块往上叠了三层），整摞留下，连同压着的；
// 盘上方一个按钮、盘下面收集槽里的块不留；错开半块的一列摞（只重叠一半）算连着。
func TestBoardKeepsSidePiles(t *testing.T) {
	g := &blkGeom{W: 50, H: 50, r: 4}
	var ts []*blkOut
	for j := 0; j < 3; j++ {
		for i := 0; i < 3; i++ {
			ts = append(ts, &blkOut{box: [4]int{300 + i*52, 200 + j*52, 50, 50}, full: true})
		}
	}
	// 上面一列：每层往右挪半块、往上一块，只和下一层重叠一半宽。
	col := []*blkOut{{box: [4]int{325, 150, 50, 50}, full: false}, {box: [4]int{300, 98, 50, 50}, full: true}}
	// 左边隔着两块多的一摞：底下那块被压着（露不全），上面一块整块露着；斜着错开半块。
	pile := []*blkOut{
		{box: [4]int{185, 225, 50, 50}, full: false},
		{box: [4]int{160, 250, 50, 50}, full: true},
	}
	button := &blkOut{box: [4]int{200, 60, 50, 50}, full: true}    // 盘左上方：按钮
	tray := &blkOut{box: [4]int{300, 500, 50, 50}, full: true}     // 盘下面老远：槽里的块
	shifted := &blkOut{box: [4]int{140, 305, 50, 50}, full: false} // 挨着那摞、但谁也没压着它：量偏了的框
	all := append(append(append(ts, col...), pile...), button, tray, shifted)
	out := board(all, g)
	has := func(x *blkOut) bool {
		for _, o := range out {
			if o == x {
				return true
			}
		}
		return false
	}
	for i, x := range append(col, pile...) {
		if !has(x) {
			t.Errorf("pile/column tile %d %v dropped", i, x.box)
		}
	}
	if has(button) || has(tray) {
		t.Errorf("button or tray tile kept")
	}
	if has(shifted) {
		t.Errorf("half-seen box not under any kept tile kept")
	}
}

// 一关刚开头：3×3 九摞摆开（摞之间隔着大半块），一样大的方框摆成几行几列算数；挤在一行、叠在一起的不算。
func TestSpread(t *testing.T) {
	var grid []rectSeen
	for j := 0; j < 3; j++ {
		for i := 0; i < 3; i++ {
			grid = append(grid, rectSeen{lx: 160 + i*84, ty: 300 + j*100, w: 52, h: 54})
		}
	}
	if !spread(grid) {
		t.Errorf("3×3 stacks not spread")
	}
	var line []rectSeen
	for i := 0; i < 8; i++ {
		line = append(line, rectSeen{lx: 10 + i*60, ty: 50, w: 52, h: 54})
	}
	if spread(line) {
		t.Errorf("one row counted as spread")
	}
	var pile []rectSeen
	for i := 0; i < 8; i++ {
		pile = append(pile, rectSeen{lx: 10 + i*3, ty: 50 + i*3, w: 52, h: 54})
	}
	if spread(pile) {
		t.Errorf("overlapping pile counted as spread")
	}
}

// 块大多单摆着时：成对、成组的才算一盘（一张张不一样的缩略图不算）。
func TestPairsUp(t *testing.T) {
	mk := func(types ...string) []*blkOut {
		var out []*blkOut
		for _, s := range types {
			s := s
			out = append(out, &blkOut{Type: &s})
		}
		return out
	}
	if !pairsUp(mk("A", "A", "A", "B", "B", "C", "C", "A")) {
		t.Errorf("pairs not counted")
	}
	if pairsUp(mk("A", "B", "C", "D", "E", "F", "A")) {
		t.Errorf("mostly unique counted")
	}
	if pairsUp(mk("A", "A", "A", "A")) {
		t.Errorf("one kind counted")
	}
}

// 宿主说在玩这一盘（playing）：块少到平常不认（四块、隔开摆、没有槽）也认；不带时照旧不认。
func TestTilesPlaying(t *testing.T) {
	m := bg(500, 400, [3]byte{60, 110, 90})
	edge, face := [3]byte{20, 20, 20}, [3]byte{240, 240, 240}
	for i, c := range [][3]byte{red, blue, red, blue} {
		drawBlk{x: 40 + i*110, y: 150, w: 60, h: 70, icon: i % 2, color: c, dim: 1}.draw(m, edge, face)
	}
	if res := findTiles(m); len(res.Tiles) != 0 {
		t.Errorf("not playing: %d tiles, want 0", len(res.Tiles))
	}
	res := findTilesPlay(m, 0, true)
	if len(res.Tiles) != 4 {
		for _, x := range res.Tiles {
			t.Logf("%v %v top %v", x.B, *x.Type, x.Top)
		}
		t.Fatalf("playing: %d tiles, want 4 (unit %v)", len(res.Tiles), res.Unit)
	}
	if *res.Tiles[0].Type == *res.Tiles[1].Type {
		t.Errorf("types not told apart")
	}
}

// 槽一共几格按槽里的块量：块的间距一格，块离框左边多远右边也留多远。空槽、量不准给 0。
func TestCapOf(t *testing.T) {
	box := [4]int{100, 500, 7*60 + 2*10 - 6, 70} // 七格，格宽 54、缝 6，左右各留 10
	at := func(cells ...int) []*blkOut {
		var out []*blkOut
		for _, c := range cells {
			out = append(out, &blkOut{box: [4]int{110 + c*60, 508, 54, 54}})
		}
		return out
	}
	cases := []struct {
		name  string
		in    []*blkOut
		lines int
		want  int
	}{
		{"three", at(0, 1, 2), 0, 7},
		{"gap left in the middle", at(0, 1, 3), 0, 7},
		{"lines agree", at(0, 1), 7, 7},
		{"lines disagree", at(0, 1), 6, 0},
		{"empty", nil, 7, 0},
		{"one tile: lines", at(0), 7, 7},
		{"uneven", append(at(0, 1), &blkOut{box: [4]int{110 + 150, 508, 54, 54}}), 0, 0},
	}
	for _, c := range cases {
		if got := capOf(box, c.in, c.lines); got != c.want {
			t.Errorf("%s: got %d, want %d", c.name, got, c.want)
		}
	}
}

func TestPriorUnitRequiresCurrentGeometry(t *testing.T) {
	m := bg(540, 480, [3]byte{60, 110, 90})
	for j := 0; j < 4; j++ {
		for i := 0; i < 6; i++ {
			b := drawBlk{x: 40 + i*66, y: 30 + j*76, w: 60, h: 70, icon: (i + j) % 2, color: red, dim: 1}
			b.draw(m, [3]byte{20, 20, 20}, [3]byte{240, 240, 240})
		}
	}
	unit := findTilesPlay(m, 0, true).Unit
	if got := findTilesAt(m, 1, 0, true, unit); len(got.Tiles) < 20 {
		t.Fatalf("valid geometry lost: %d", len(got.Tiles))
	}
	if got := findTilesAt(m, 1, 0, true, [2]int{125, 150}); len(got.Tiles) != 0 {
		t.Fatalf("stale dimensions accepted: %d", len(got.Tiles))
	}
}

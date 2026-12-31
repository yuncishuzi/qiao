package main

import (
	"fmt"
	"image"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
)

// slotQCrops：调试用，把几个框从图上截下来横着拼成一张存起来（放大两倍）。
func slotQCrops(m *rgb, boxes [][4]int, path string) {
	img := image.NewRGBA(image.Rect(0, 0, len(boxes)*150, 180))
	for k, b := range boxes {
		for y := 0; y < b[3]*2 && y < 180; y++ {
			for x := 0; x < b[2]*2 && x < 148; x++ {
				r, g, bl := m.at(min(max(b[0]+x/2, 0), m.w-1), min(max(b[1]+y/2, 0), m.h-1))
				i := img.PixOffset(k*150+x, y)
				img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = uint8(r), uint8(g), uint8(bl), 255
			}
		}
	}
	f, err := os.Create(path)
	if err != nil {
		return
	}
	defer f.Close()
	png.Encode(f, img)
}

// 调试：QIAO_SLOTQ_IMG=几张图（逗号隔开）：打出槽里每块的类别和盘上各块（类别、top、露出多少）。
func TestSlotQProbe(t *testing.T) {
	list := os.Getenv("QIAO_SLOTQ_IMG")
	if list == "" {
		t.Skip("没给 QIAO_SLOTQ_IMG")
	}
	if os.Getenv("QIAO_TILES_TRACE") != "" {
		blkTrace = t.Logf
		defer func() { blkTrace = nil }()
	}
	for _, p := range strings.Split(list, ",") {
		m, err := loadRGB(p)
		if err != nil {
			t.Fatal(err)
		}
		res := findTiles(m)
		t.Logf("%s: unit %v, %d tiles", p, res.Unit, len(res.Tiles))
		for _, b := range res.Tiles {
			ty := "nil"
			if b.Type != nil {
				ty = *b.Type
			}
			t.Logf("  board %v %s top=%v vis=%.2f dim=%v", b.B, ty, b.Top, b.Vis, b.Dim)
		}
		if res.Slot != nil {
			for _, b := range res.Slot.Tiles {
				t.Logf("  SLOT %v %s tc=%.2f", b.B, *b.Type, b.TC)
			}
		}
	}
}

// 调试：QIAO_SLOTQ_CAL=1：真截图上量槽里两两的差、槽里每块和盘上被压着的块的差，定门槛用。
func TestSlotQCalibrate(t *testing.T) {
	if os.Getenv("QIAO_SLOTQ_CAL") == "" {
		t.Skip("没给 QIAO_SLOTQ_CAL")
	}
	for _, c := range slotQCalShots {
		m, err := loadRGB(c.path)
		if err != nil {
			t.Fatal(err)
		}
		res := findTiles(m)
		if res.Slot == nil || len(res.Slot.Tiles) != len(c.kinds) {
			t.Logf("%s: slot %v", c.path, res.Slot)
			continue
		}
		st := res.Slot.Tiles
		q := newSlotQCtx(m, m, 1, res.Tiles, res.Unit[0]) // 这几张图都不到 2000 像素，不缩小：m 就是认块用的图
		if q == nil {
			t.Logf("%s: 盘上露全的块太少", c.path)
			continue
		}
		t.Logf("%s: typical %.1f, spike floor %d", c.path, q.typ, q.spikeFloor())
		ud := func(x, u *blkOut) float64 {
			if r := q.underRef(u); r != nil {
				return q.best(x, r) / q.typ
			}
			return math.Inf(1)
		}
		for i := range st {
			for j := i + 1; j < len(st); j++ {
				same := "DIFF"
				if c.kinds[i] == c.kinds[j] {
					same = "SAME"
				}
				t.Logf("PAIR %s %s %d-%d %s/%s %.3f spike %d", same, c.path[len(c.path)-12:], i, j, c.kinds[i], c.kinds[j], q.pair(st[i], st[j]), q.spike(st[i], st[j]))
			}
		}
		dir := os.Getenv("QIAO_SLOTQ_CROPS")
		for i, x := range st {
			type hit struct {
				b [4]int
				d float64
			}
			var hits []hit
			for _, u := range res.Tiles {
				if !u.Top && u.Type != nil {
					hits = append(hits, hit{u.box, ud(x, u)})
				}
			}
			sort.Slice(hits, func(a, b int) bool { return hits[a].d < hits[b].d })
			if dir != "" {
				bs := [][4]int{x.box}
				for _, h := range hits[:min(4, len(hits))] {
					bs = append(bs, h.b)
				}
				slotQCrops(m, bs, filepath.Join(dir, fmt.Sprintf("%s-%d.png", strings.TrimSuffix(filepath.Base(c.path), ".png"), i)))
			}
			for _, u := range res.Tiles {
				if u.Top || u.Type == nil {
					continue
				}
				t.Logf("UNDER %s %d %s(%s) vs %v %s vis %.2f dim %v face %.0f/%.0f: %.3f", c.path[len(c.path)-12:], i, c.kinds[i], *x.Type, u.B, *u.Type, u.Vis, u.Dim, x.face, u.face, ud(x, u))
			}
		}
	}
}

// 真截图（Mac 上的路径）和槽里从左到右各块是什么。
var slotQCalShots = []struct {
	path  string
	kinds []string
}{
	{"/Volumes/Work/tmp/frames-12/l2b-r44s.png", []string{"corn", "corn", "grass", "milk", "cotton", "cotton", "book"}},
	{"/Volumes/Work/tmp/frames-12/r8.png", []string{"glove", "glove", "glove"}},
	{"/Volumes/Work/tmp/frames-11/1797663996106-r45.png", []string{"glove", "glove", "pumpkin"}},
	{"/Volumes/Work/tmp/frames-11/1797663998463-r48-part.png", []string{"glove", "glove", "pumpkin", "owl", "owl", "grass"}},
	{"/Volumes/Work/tmp/frames-11/1797663999643-r49.png", []string{"glove", "glove", "pumpkin", "owl", "owl", "grass", "lettuce"}},
	{"/Volumes/Work/tmp/frames-12/mid.png", []string{"owl", "owl", "milk", "milk"}},
	// 原大的这两张槽里的块挨着、互相压着，槽检测认得出时才比得上。
	{"/Volumes/Work/tmp/frames-12/l2b-r44.png", []string{"corn", "corn", "grass", "milk", "cotton", "cotton", "book"}},
	{"/Volumes/Work/tmp/frames-12/l2b-r40.png", []string{"corn", "corn", "grass"}},
}

// 真截图回归：槽里各块的类别。图不在（不是开发的 Mac）就跳过。want 里大写字母、「?」要一模一样；小写字母是槽里新给的
// 类名：同一个小写字母要拿到同一个类名，盘上没用过，不同的小写字母不同。槽里的块数和 want 对不上（槽检测的事）就只记一笔。
func TestSlotQRealShots(t *testing.T) {
	cases := []struct {
		path string
		want string
	}{
		// 缩小一半、整屏压暗（槽满了）：玉米、玉米、草、牛奶、棉花、棉花、书。两块玉米给新类名，草、书照旧「?」。
		{"/Volumes/Work/tmp/frames-12/l2b-r44s.png", "a a ? C D D ?"},
		// 原大的同一张、同一关早一点（槽里块挨着、互相压着：等槽检测认得出这几块时才比）。
		{"/Volumes/Work/tmp/frames-12/l2b-r44.png", "a a ? ? D D ?"},
		{"/Volumes/Work/tmp/frames-12/l2b-r40.png", "a a ?"},
		// 三只手套仍是同一类。
		{"/Volumes/Work/tmp/frames-12/r8.png", "C C C"},
		// 手套、手套、南瓜猫头鹰：南瓜猫头鹰盘上只有被压着的（Q），归到 Q。
		{"/Volumes/Work/tmp/frames-11/1797663996106-r45.png", "D D Q"},
		// 手套、手套、南瓜猫头鹰（归盘上被压着的 R）、白猫头鹰、白猫头鹰（盘上没有：新类名）、草。
		{"/Volumes/Work/tmp/frames-11/1797663998463-r48-part.png", "O O R a a K"},
		// 整屏压暗：手套、手套、南瓜猫头鹰、白猫头鹰、白猫头鹰、草、白菜。
		{"/Volumes/Work/tmp/frames-11/1797663999643-r49.png", "N N ? a a C ?"},
		{"/Volumes/Work/tmp/frames-12/mid.png", "E E A A"},
	}
	for _, c := range cases {
		if _, err := os.Stat(c.path); err != nil {
			t.Logf("%s: 没有这张图，跳过", c.path)
			continue
		}
		m, err := loadRGB(c.path)
		if err != nil {
			t.Fatal(err)
		}
		res := findTiles(m)
		want := strings.Fields(c.want)
		if res.Slot == nil || len(res.Slot.Tiles) != len(want) {
			n := -1
			if res.Slot != nil {
				n = len(res.Slot.Tiles)
			}
			t.Logf("%s: 槽里认出 %d 块，要 %d 块，不比", c.path, n, len(want))
			continue
		}
		onBoard := map[string]bool{}
		for _, b := range res.Tiles {
			if b.Type != nil {
				onBoard[*b.Type] = true
			}
		}
		var got []string
		for _, b := range res.Slot.Tiles {
			got = append(got, *b.Type)
		}
		// 比的是分组，不是字母本身：盘上的类名按认出的顺序编，盘上多认出几块字母就会挪（12-19 合被压块的修复后）。
		// 小写：盘上没用过的新类名；大写：盘上有的类名；同一个字母的块要同一组、不同字母的不能撞；
		// 「?」：可以仍是「?」，也可以认出一个不和别组撞的类名（盘上多认出了块，配上了）。
		vars := map[string]string{}
		for i, w := range want {
			g := got[i]
			if w == "?" {
				if g == "?" {
					continue
				}
				for k, v := range vars {
					if v == g {
						t.Errorf("%s: 槽里第 %d 块 %q 本来认不出，现在和 %q 那组撞了（全部 %v）", c.path, i, g, k, got)
					}
				}
				continue
			}
			if g == "?" {
				t.Errorf("%s: 槽里第 %d 块认不出了，要和 %q 一组（全部 %v）", c.path, i, w, got)
				continue
			}
			if w == strings.ToLower(w) && onBoard[g] {
				t.Errorf("%s: 槽里第 %d 块 %q，要一个盘上没用过的新类名（全部 %v）", c.path, i, g, got)
			}
			if v, ok := vars[w]; ok && v != g {
				t.Errorf("%s: 槽里第 %d 块 %q，和同种的 %q 不一样（全部 %v）", c.path, i, g, v, got)
			}
			for k, v := range vars {
				if k != w && v == g {
					t.Errorf("%s: 槽里第 %d 块 %q 和别种的撞了（全部 %v）", c.path, i, g, got)
				}
			}
			vars[w] = g
		}
	}
}

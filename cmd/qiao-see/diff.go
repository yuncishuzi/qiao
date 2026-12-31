package main

import (
	"bytes"
	"math"
	"sort"
)

// 比帧：同一个窗口连着读（点一下、打几个字再看一眼）时，大多数地方没变。
//   - 整张一模一样：直接回上一次的结果，连字框都不找。
//   - 有地方变了：字框照旧整张找（这个模型要看整张图来定哪里是字：只给它变了的那一块，会漏掉浅色的字、框也切得不一样，
//     12-18 实测），识字只做框里像素变了的；框里（和上一次对应的那个框里）一点没变的，照搬上一次读出的字。
//     识字只看框里的像素，所以照搬的和重读一遍一样。
const tile = 32 // 按 32×32 像素一块比

// seen：上一次找到的一个字框和读出的字（line 为 nil：上次没读出字，多半是图标、花纹）。
type seen struct {
	box  rect
	line *outLine
}

// frame：上一次整张读的。
type frame struct {
	img   *rgb
	seen  []seen
	lines []outLine
}

type outLine struct {
	T  string      `json:"t"`
	C  float64     `json:"c"`
	B  [4]float64  `json:"b"`
	Ch [][]float64 `json:"ch"` // 空格是 null
}

// changes：两张一样大的图哪些块变了。
type changes struct {
	grid   []bool
	tw, th int
}

// changedTiles 逐块比；第二个值：有没有变的。
func changedTiles(a, b *rgb) (changes, bool) {
	c := changes{tw: (a.w + tile - 1) / tile, th: (a.h + tile - 1) / tile}
	c.grid = make([]bool, c.tw*c.th)
	dirty := false
	stride := a.w * 3
	for y := 0; y < a.h; y++ {
		ra, rb := a.pix[y*stride:(y+1)*stride], b.pix[y*stride:(y+1)*stride]
		if bytes.Equal(ra, rb) {
			continue
		}
		row := (y / tile) * c.tw
		for tx := 0; tx < c.tw; tx++ {
			if c.grid[row+tx] {
				continue
			}
			x0, x1 := tx*tile*3, min((tx+1)*tile, a.w)*3
			if !bytes.Equal(ra[x0:x1], rb[x0:x1]) {
				c.grid[row+tx], dirty = true, true
			}
		}
	}
	return c, dirty
}

// touches：框碰到的块里有没有变了的。
func (c changes) touches(r rect) bool {
	x0, y0 := max(0, int(r.x0)/tile), max(0, int(r.y0)/tile)
	x1, y1 := min(c.tw-1, int(math.Ceil(r.x1)-1)/tile), min(c.th-1, int(math.Ceil(r.y1)-1)/tile)
	for ty := y0; ty <= y1; ty++ {
		for tx := x0; tx <= x1; tx++ {
			if c.grid[ty*c.tw+tx] {
				return true
			}
		}
	}
	return false
}

// sameBox：两次找到的是同一个框（整张图稍有变化时，没变的地方框也可能挪一两个像素）。
func sameBox(a, b rect) bool {
	tol := math.Max(2, 0.1*math.Min(a.h(), b.h()))
	return math.Abs(a.x0-b.x0) <= tol && math.Abs(a.y0-b.y0) <= tol && math.Abs(a.x1-b.x1) <= tol && math.Abs(a.y1-b.y1) <= tol
}

// reuse：这次找到的每个框，能照搬上一次哪个的结果（nil：要重新识字）。两个框合起来的地方一点没变才照搬。
func (f *frame) reuse(boxes []rect, c changes) []*seen {
	out := make([]*seen, len(boxes))
	taken := make([]bool, len(f.seen))
	for i, b := range boxes {
		if c.touches(b) {
			continue
		}
		for j := range f.seen {
			if !taken[j] && sameBox(b, f.seen[j].box) && !c.touches(union(b, f.seen[j].box)) {
				out[i], taken[j] = &f.seen[j], true
				break
			}
		}
	}
	return out
}

func union(a, b rect) rect {
	return rect{math.Min(a.x0, b.x0), math.Min(a.y0, b.y0), math.Max(a.x1, b.x1), math.Max(a.y1, b.y1)}
}

// assemble：这次每个框的结果（照搬的，或者新识的）和回给宿主的行。at[k] 是送去识字的第 k 个框在 boxes 里是第几个；
// found 是识出字的那些（line.idx 是它在送去识字的框里的序号，识字时按宽高比打乱过顺序），fresh 和 found 一一对应。
func assemble(boxes []rect, reused []*seen, at []int, found []line, fresh []outLine) ([]seen, []outLine) {
	got := make([]*outLine, len(boxes))
	for k, l := range found {
		got[at[l.idx]] = &fresh[k]
	}
	kept := make([]seen, len(boxes))
	lines := make([]outLine, 0, len(boxes))
	for i, b := range boxes {
		if r := reused[i]; r != nil {
			kept[i] = *r
		} else {
			kept[i] = seen{box: b, line: got[i]}
		}
		if kept[i].line != nil {
			lines = append(lines, *kept[i].line)
		}
	}
	sortLines(lines)
	return kept, lines
}

// sortLines：从上到下、从左到右（宿主自己会再排，这里只为每次一样）。
func sortLines(ls []outLine) {
	sort.SliceStable(ls, func(a, b int) bool {
		if ls[a].B[1] != ls[b].B[1] {
			return ls[a].B[1] < ls[b].B[1]
		}
		return ls[a].B[0] < ls[b].B[0]
	})
}

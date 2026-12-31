package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"
)

// 逐格识字（op "region" 带 cells，协议见 main.go 开头）：宿主已经知道格子在哪（一盘数字格子、表格、列表的一行行），
// 每一步只有几格变了。每格先算一个小指纹，和上一轮宿主带回来的比：差得够小回 same，不识字；变了的格单独识。
//
// 单独识一格：识别模型要的是「紧贴着一行字、四周留一点边」的图，整格原样送进去（大格子里字只占中间一小块）常认错。
// 所以先按格子的底色把笔画分出来，去掉碰着格子边的（圆角、边框、格线、邻格露进来的一点），剩下的就是字；
// 取紧贴字的框（几行字一行一个框）、四周加一点留白再送识别。没有笔画就是空格（text ""）。
// 拿不准的（笔画上下散得不像几行字、识别没把握）退回这一格单独检测 + 识别（和整块识字同一个比例缩，四周补一圈底色）。

const (
	maxCells = 1024 // 一次最多几格

	printShort = 12 // 指纹短边几格
	printLong  = 40 // 指纹长边最多几格（长条的格子按比例多分几格，一行字里改了一个数也看得出）

	// same 的门槛：底色均值三个通道差的和不超过 printBgTol，每一小格的 printVal 均值差不超过 printTol。
	// 量过（cells_test.go 的 TestCellsEval，30 对程序画的格子，各压一次有损 JPEG，质量 60～92 两两比）：变了的格子
	// 最少差 11（一倍屏、彩色底上很小的白字，四位数改了一位），没变的最多差 12。门槛偏向「变了」：判错成变了只是
	// 多识一次（553 格里 9 格），判错成 same 会沿用旧字。真截屏是无损的，没变就是 0。
	printBgTol = 24
	printTol   = 8

	cellPad = 0.3 // 送识别的框：紧贴笔画的框四周各加字高的这么多
)

// cellRecW：逐格识字送识别时一批的宽至少补到多少。整块识字补到 recMinW（320）；逐格的框紧贴着字，不用再补：
// 量过补到 48、96、160、320 认得一样准（cells_test.go），48 时 1、2 格变了的识字快一倍。
var cellRecW = recH

// cellsReq：请求里的 cells（窗口里的点）和 prev（上一轮回的指纹，可以没有、可以比 cells 短）。
type cellsReq struct {
	cells [][4]float64
	prev  []string
}

// parseCells：请求里没有 cells（或是 null）回 nil, nil；写得不对回错（宿主那边 code request）。
func parseCells(line []byte) (*cellsReq, error) {
	var raw struct {
		Cells json.RawMessage `json:"cells"`
		Prev  json.RawMessage `json:"prev"`
	}
	if json.Unmarshal(line, &raw) != nil {
		return nil, errors.New("cells、prev 的类型不对")
	}
	if s := strings.TrimSpace(string(raw.Cells)); s == "" || s == "null" {
		return nil, nil
	}
	var cells [][]float64
	if json.Unmarshal(raw.Cells, &cells) != nil {
		return nil, errors.New("cells 要 [[x, y, w, h], …]")
	}
	if len(cells) > maxCells {
		return nil, fmt.Errorf("cells 最多 %d 格", maxCells)
	}
	cr := &cellsReq{cells: make([][4]float64, len(cells))}
	for i, c := range cells {
		if len(c) != 4 || !(c[2] > 0) || !(c[3] > 0) {
			return nil, fmt.Errorf("cells 第 %d 格要 [x, y, w, h]、宽高大于 0", i)
		}
		for _, v := range c {
			if math.IsNaN(v) || math.IsInf(v, 0) {
				return nil, fmt.Errorf("cells 第 %d 格要 [x, y, w, h]", i)
			}
		}
		cr.cells[i] = [4]float64{c[0], c[1], c[2], c[3]}
	}
	if s := strings.TrimSpace(string(raw.Prev)); s != "" && s != "null" {
		var prev []*string
		if json.Unmarshal(raw.Prev, &prev) != nil {
			return nil, errors.New("prev 要指纹的字符串列表")
		}
		cr.prev = make([]string, len(prev))
		for i, p := range prev {
			if p != nil {
				cr.prev[i] = *p
			}
		}
	}
	return cr, nil
}

// cellOut：回给宿主的一格。print 是 "" 时这一格没读成（不在截的这一块里、太小、出错），下一轮一定重读。
type cellOut struct {
	Print string   `json:"print"`
	Same  bool     `json:"same,omitempty"`
	Text  *string  `json:"text,omitempty"`
	Conf  *float64 `json:"conf,omitempty"`
}

// cellsStats：这次逐格识字各走了哪条路（量耗时、准确率用；回给宿主的 ms 里只有总数）。
type cellsStats struct{ same, empty, ink, det, failed int }

// cellJob：一格要做的事。
type cellJob struct {
	x0, y0, x1, y1 int    // 这一格在截下的图里的像素
	lines          []rect // 每一行送识别的框
	how            int    // 0 空格、1 按笔画框识、2 退回检测、-1 不用识（same、没读成）
}

// cellsPart：逐格识字的结果和耗时（毫秒）。
type cellsPart struct {
	v  []cellOut
	ms float64
	st cellsStats
}

func readCells(e *engine, img *rgb, r [4]float64, scale float64, fullW, fullH int, cr *cellsReq) cellsPart {
	t := time.Now()
	v, st := regionCells(e, img, r, scale, fullW, fullH, cr)
	return cellsPart{v, ms(time.Since(t)), st}
}

// regionCells：逐格读。img 是截下的那一块，r 是它在窗口里的点，scale 每点几像素；fullW、fullH 是整窗的像素（检测按它的比例缩）。
func regionCells(e *engine, img *rgb, r [4]float64, scale float64, fullW, fullH int, cr *cellsReq) (out []cellOut, st cellsStats) {
	out = make([]cellOut, len(cr.cells))
	defer func() {
		if p := recover(); p != nil {
			// 读到一半出错：这一轮全部当没读成（print 空，下一轮重读），不回半截的字。
			out = make([]cellOut, len(cr.cells))
			st.failed = len(cr.cells)
		}
	}()
	// 先每格算指纹、和上一轮比、找笔画（各格互不相干，并行）；识字的放到后面一起送。
	jobs := make([]cellJob, len(cr.cells))
	parBy(len(cr.cells), 2, func(a, b int) {
		for i := a; i < b; i++ {
			c := cr.cells[i]
			jobs[i].how = -1
			x0, y0 := int(math.Round((c[0]-r[0])*scale)), int(math.Round((c[1]-r[1])*scale))
			x1, y1 := int(math.Round((c[0]+c[2]-r[0])*scale)), int(math.Round((c[1]+c[3]-r[1])*scale))
			x0, y0, x1, y1 = max(0, x0), max(0, y0), min(img.w, x1), min(img.h, y1)
			if x1-x0 < 4 || y1-y0 < 4 {
				continue
			}
			bg := cellBackground(img, x0, y0, x1, y1)
			p := cellPrint(img, x0, y0, x1, y1, bg)
			out[i].Print = p
			if i < len(cr.prev) && samePrint(cr.prev[i], p) {
				out[i].Same = true
				continue
			}
			lines, how := inkLines(img, x0, y0, x1, y1, bg)
			jobs[i] = cellJob{x0: x0, y0: y0, x1: x1, y1: y1, lines: lines, how: how}
		}
	})
	var lineBoxes []rect
	var lineAt [][2]int // lineBoxes 第 k 个是第几格的第几行
	for i, j := range jobs {
		switch {
		case out[i].Print == "":
			st.failed++
		case out[i].Same:
			st.same++
		case j.how == 0:
			out[i].Text = strPtr("")
			st.empty++
		case j.how == 1:
			for n, b := range j.lines {
				lineBoxes, lineAt = append(lineBoxes, b), append(lineAt, [2]int{i, n})
			}
		}
	}
	if len(lineBoxes) > 0 {
		found, err := e.recognizeW(img, lineBoxes, cellRecW)
		if err != nil {
			panic(err)
		}
		texts := make([][]string, len(jobs))
		confs := make([]float64, len(jobs))
		for _, l := range found {
			at := lineAt[l.idx]
			if texts[at[0]] == nil {
				texts[at[0]], confs[at[0]] = make([]string, len(jobs[at[0]].lines)), 1
			}
			texts[at[0]][at[1]] = strings.TrimSpace(string(l.text))
			confs[at[0]] = math.Min(confs[at[0]], l.conf)
		}
		for i, j := range jobs {
			if j.how != 1 {
				continue
			}
			// 有一行识别没把握（没回字、或者回的都是空白）：这一格退回检测。
			ok := texts[i] != nil
			for _, t := range texts[i] {
				ok = ok && t != ""
			}
			if !ok {
				jobs[i].how = 2
				continue
			}
			out[i].Text, out[i].Conf = strPtr(strings.Join(texts[i], "\n")), confPtr(confs[i])
			st.ink++
		}
	}
	for i, j := range jobs {
		if j.how != 2 || out[i].Print == "" || out[i].Same {
			continue
		}
		text, conf, err := detectCell(e, img, j, fullW, fullH)
		if err != nil {
			panic(err)
		}
		// 有笔画却一个字也没认出来（图标、花纹）：text "" 带 conf 0，和真空格（不带 conf）分开。
		if text == "" {
			conf = 0
		}
		out[i].Text, out[i].Conf = strPtr(text), confPtr(conf)
		st.det++
	}
	return out, st
}

// detectCell：这一格单独检测 + 识别（按整窗检测时的比例缩，见 detectPart）。几行字从上到下、同一行从左到右，
// 同一行的用空格连，换行用 "\n"。conf 取最没把握的那一行。
func detectCell(e *engine, img *rgb, j cellJob, fullW, fullH int) (string, float64, error) {
	// 四周补一圈底色再检测：格子贴着字裁，字挨着图边时检测常常找不到（表格里矮的格子尤其）。
	// 补的这圈按检测时缩完约 16 像素。
	ratio := 1.0
	if m := max(fullW, fullH); m > e.detMax {
		ratio = float64(e.detMax) / float64(m)
	}
	pad := int(math.Ceil(16 / ratio))
	w, h := j.x1-j.x0, j.y1-j.y0
	if w < 1 || h < 1 {
		return "", 0, nil
	}
	bg := cellBackground(img, j.x0, j.y0, j.x1, j.y1)
	sub := &rgb{w: w + 2*pad, h: h + 2*pad, pix: make([]byte, (w+2*pad)*(h+2*pad)*3)}
	for i := 0; i < len(sub.pix); i += 3 {
		sub.pix[i], sub.pix[i+1], sub.pix[i+2] = byte(bg[0]), byte(bg[1]), byte(bg[2])
	}
	// 碰着格子边的笔画（圆角、边框、格线）连同挨着它的一圈抹成底色：补了边以后它们会像字（「L」「口」）。
	keep, _, _ := cellInk(img, j.x0, j.y0, j.x1, j.y1, bg)
	drop := func(x, y int) bool {
		if x < 0 || y < 0 || x >= w || y >= h || keep[y*w+x] {
			return false
		}
		r, g, b := img.at(j.x0+x, j.y0+y)
		return abs(r-bg[0])+abs(g-bg[1])+abs(b-bg[2]) > inkDiff
	}
	for y := 0; y < h; y++ {
		copy(sub.pix[((y+pad)*sub.w+pad)*3:((y+pad)*sub.w+pad+w)*3], img.pix[((j.y0+y)*img.w+j.x0)*3:((j.y0+y)*img.w+j.x0+w)*3])
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if keep[y*w+x] {
				continue
			}
			hit := false
			for dy := -1; dy <= 1 && !hit; dy++ {
				for dx := -1; dx <= 1 && !hit; dx++ {
					hit = drop(x+dx, y+dy)
				}
			}
			if hit {
				o := ((y+pad)*sub.w + x + pad) * 3
				sub.pix[o], sub.pix[o+1], sub.pix[o+2] = byte(bg[0]), byte(bg[1]), byte(bg[2])
			}
		}
	}
	boxes, _, err := e.detectPart(sub, fullW, fullH)
	if err != nil || len(boxes) == 0 {
		return "", 0, err
	}
	found, err := e.recognize(sub, boxes)
	if err != nil || len(found) == 0 {
		return "", 0, err
	}
	sort.SliceStable(found, func(a, b int) bool {
		la, lb := found[a].box, found[b].box
		if la.y1 <= (lb.y0+lb.y1)/2 || lb.y1 <= (la.y0+la.y1)/2 {
			return la.y0 < lb.y0
		}
		return la.x0 < lb.x0
	})
	var sb strings.Builder
	conf := 1.0
	for k, l := range found {
		if k > 0 {
			p := found[k-1].box
			if l.box.y0 >= (p.y0+p.y1)/2 {
				sb.WriteByte('\n')
			} else {
				sb.WriteByte(' ')
			}
		}
		sb.WriteString(strings.TrimSpace(string(l.text)))
		conf = math.Min(conf, l.conf)
	}
	return strings.TrimSpace(sb.String()), conf, nil
}

func strPtr(s string) *string { return &s }

func confPtr(c float64) *float64 {
	v := math.Round(c*1000) / 1000
	return &v
}

// cellBackground：格子的底色——最多的颜色（按 16 级归堆，见 ink.go 的 background），再取和它差不多的像素的均值。
func cellBackground(img *rgb, x0, y0, x1, y1 int) [3]int {
	br, bg, bb := background(img, x0, y0, x1, y1)
	var sr, sg, sb, n int
	for y := y0; y < y1; y++ {
		row := img.pix[(y*img.w+x0)*3 : (y*img.w+x1)*3]
		for i := 0; i+2 < len(row); i += 3 {
			r, g, b := int(row[i]), int(row[i+1]), int(row[i+2])
			if abs(r-br)+abs(g-bg)+abs(b-bb) <= 36 {
				sr, sg, sb, n = sr+r, sg+g, sb+b, n+1
			}
		}
	}
	if n == 0 {
		return [3]int{br, bg, bb}
	}
	return [3]int{(sr + n/2) / n, (sg + n/2) / n, (sb + n/2) / n}
}

// printDims：指纹分几格。短边 printShort，长边按比例，最多 printLong；都不超过像素数。
func printDims(w, h int) (int, int) {
	gw, gh := printShort, printShort
	if w >= h {
		gw = min(printLong, max(printShort, int(math.Round(float64(printShort)*float64(w)/float64(h)))))
	} else {
		gh = min(printLong, max(printShort, int(math.Round(float64(printShort)*float64(h)/float64(w)))))
	}
	return min(gw, w), min(gh, h)
}

// printVal：一个像素「和底色差多少」：亮度差，加四分之一的色差。只看亮度的话，字和底色亮度差不多、只是颜色不同时
// （灰字压橙底）改了字也看不出；色差全算的话，有损压缩的色差噪点（彩色底白字边上尤其大）又太大。
func printVal(r, g, b int, bg [3]int) int {
	dr, dg, db := r-bg[0], g-bg[1], b-bg[2]
	y := (dr*299 + dg*587 + db*114) / 1000
	return abs(y) + (abs(dr-y)+abs(db-y))/4
}

// cellPrint：一格的指纹——分成 gw × gh 小格，每小格是 printVal 的均值；
// 前面带 gw、gh、底色均值 R、G、B，base64（不补 =）。方格 12×12：149 个字节、199 个字符。
func cellPrint(img *rgb, x0, y0, x1, y1 int, bg [3]int) string {
	w, h := x1-x0, y1-y0
	gw, gh := printDims(w, h)
	buf := make([]byte, 5+gw*gh)
	buf[0], buf[1], buf[2], buf[3], buf[4] = byte(gw), byte(gh), byte(bg[0]), byte(bg[1]), byte(bg[2])
	for gy := 0; gy < gh; gy++ {
		ya, yb := y0+gy*h/gh, y0+max(gy*h/gh+1, (gy+1)*h/gh)
		for gx := 0; gx < gw; gx++ {
			xa, xb := x0+gx*w/gw, x0+max(gx*w/gw+1, (gx+1)*w/gw)
			sum, n := 0, 0
			for y := ya; y < yb; y++ {
				row := img.pix[(y*img.w+xa)*3 : (y*img.w+xb)*3]
				for i := 0; i+2 < len(row); i += 3 {
					sum += printVal(int(row[i]), int(row[i+1]), int(row[i+2]), bg)
				}
				n += xb - xa
			}
			buf[5+gy*gw+gx] = byte(min(255, (sum+n/2)/n))
		}
	}
	return base64.RawStdEncoding.EncodeToString(buf)
}

// printDist：两个指纹差多少——底色差（三个通道的和）、每一小格差的最大值。认不得、分格不一样回 false。
func printDist(a, b string) (bgDiff, cellDiff int, ok bool) {
	if a == "" || b == "" || len(a) != len(b) {
		return 0, 0, false
	}
	pa, err := base64.RawStdEncoding.DecodeString(a)
	if err != nil || len(pa) < 6 {
		return 0, 0, false
	}
	pb, err := base64.RawStdEncoding.DecodeString(b)
	if err != nil || len(pb) != len(pa) || pa[0] != pb[0] || pa[1] != pb[1] || 5+int(pa[0])*int(pa[1]) != len(pa) {
		return 0, 0, false
	}
	for k := 2; k < 5; k++ {
		bgDiff += abs(int(pa[k]) - int(pb[k]))
	}
	for k := 5; k < len(pa); k++ {
		cellDiff = max(cellDiff, abs(int(pa[k])-int(pb[k])))
	}
	return bgDiff, cellDiff, true
}

// samePrint：上一轮这一格的指纹和这一轮的差得够小。
func samePrint(prev, now string) bool {
	bgDiff, cellDiff, ok := printDist(prev, now)
	return ok && bgDiff <= printBgTol && cellDiff <= printTol
}

// inkLines：在一格里找字。how 0：没有笔画（空格）；1：几行字（一般一行），boxes 是每一行送识别的框（截下的图里的像素，
// 加过留白、夹在格子里，从上到下）；2：拿不准（笔画上下散成好几段、隔得比字还高，比如单独一个「三」），退回检测。
//
// 笔画见 cellInk。按行看：有笔画的行连成段（隔两行以内的空白不算断：抗锯齿、细横笔会断开一两行）。够高的段
// （≥ 最高那段的六成）各是一行字，矮的段（点、标点、上下标）归到最近的一行。两行之间的空白比哪一行都高的，拿不准。
func inkLines(img *rgb, x0, y0, x1, y1 int, bg [3]int) ([]rect, int) {
	w := x1 - x0
	keep, bb, found := cellInk(img, x0, y0, x1, y1, bg)
	if !found {
		return nil, 0
	}
	bx0, by0, bx1, by1 := bb[0], bb[1], bb[2], bb[3]
	type band struct{ a, z int }
	var bands []band
	for y := by0; y <= by1; y++ {
		on := false
		for x := bx0; x <= bx1 && !on; x++ {
			on = keep[y*w+x]
		}
		if !on {
			continue
		}
		if n := len(bands); n > 0 && y-bands[n-1].z <= 3 {
			bands[n-1].z = y
		} else {
			bands = append(bands, band{y, y})
		}
	}
	tallest := 0
	for _, b := range bands {
		tallest = max(tallest, b.z-b.a+1)
	}
	var lines []band
	for _, b := range bands {
		if float64(b.z-b.a+1) >= 0.6*float64(tallest) {
			lines = append(lines, b)
		}
	}
	if len(lines) > 4 {
		return nil, 2
	}
	// 矮的段归到最近的一行（行的上下扩到它）。
	for _, b := range bands {
		if float64(b.z-b.a+1) >= 0.6*float64(tallest) {
			continue
		}
		best, bd := 0, math.MaxInt
		for k, l := range lines {
			d := max(l.a-b.z, b.a-l.z)
			if d < bd {
				best, bd = k, d
			}
		}
		lines[best].a, lines[best].z = min(lines[best].a, b.a), max(lines[best].z, b.z)
	}
	for k := 1; k < len(lines); k++ {
		gap := lines[k].a - lines[k-1].z - 1
		if gap > min(lines[k].z-lines[k].a+1, lines[k-1].z-lines[k-1].a+1) {
			return nil, 2
		}
	}
	boxes := make([]rect, 0, len(lines))
	for k, l := range lines {
		lx0, lx1 := bx1, bx0
		for y := l.a; y <= l.z; y++ {
			for x := bx0; x <= bx1; x++ {
				if keep[y*w+x] {
					lx0, lx1 = min(lx0, x), max(lx1, x)
				}
			}
		}
		lh := float64(l.z - l.a + 1)
		pad := math.Max(2, cellPad*lh)
		top, bot := float64(y0), float64(y1)
		if k > 0 { // 上下有别的行：留白不过两行中间
			top = float64(y0) + float64(lines[k-1].z+1+l.a)/2
		}
		if k+1 < len(lines) {
			bot = float64(y0) + float64(l.z+1+lines[k+1].a)/2
		}
		boxes = append(boxes, rect{
			math.Max(float64(x0), float64(x0+lx0)-pad), math.Max(top, float64(y0+l.a)-pad),
			math.Min(float64(x1), float64(x0+lx1+1)+pad), math.Min(bot, float64(y0+l.z+1)+pad),
		})
	}
	return boxes, 1
}

// cellInk：格子里的笔画（inkLines 的前半）。keep 是留下的笔画（不碰格子边的块），bbox 是它们的外接框（含两头，格子里的像素）。
func cellInk(img *rgb, x0, y0, x1, y1 int, bg [3]int) (keep []bool, bbox [4]int, found bool) {
	w, h := x1-x0, y1-y0
	ink := make([]bool, w*h)
	for y := 0; y < h; y++ {
		row := img.pix[((y0+y)*img.w+x0)*3 : ((y0+y)*img.w+x1)*3]
		for x := 0; x < w; x++ {
			ink[y*w+x] = abs(int(row[x*3])-bg[0])+abs(int(row[x*3+1])-bg[1])+abs(int(row[x*3+2])-bg[2]) > inkDiff
		}
	}
	keep = make([]bool, w*h)
	seen := make([]bool, w*h)
	stack := make([]int, 0, 256)
	var members []int
	bx0, by0, bx1, by1 := w, h, -1, -1
	for start := range ink {
		if !ink[start] || seen[start] {
			continue
		}
		members = members[:0]
		stack = append(stack[:0], start)
		seen[start] = true
		cx0, cy0, cx1, cy1 := w, h, -1, -1
		edge := false
		for len(stack) > 0 {
			i := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			members = append(members, i)
			x, y := i%w, i/w
			cx0, cy0, cx1, cy1 = min(cx0, x), min(cy0, y), max(cx1, x), max(cy1, y)
			if x == 0 || y == 0 || x == w-1 || y == h-1 {
				edge = true
			}
			for dy := -1; dy <= 1; dy++ {
				for dx := -1; dx <= 1; dx++ {
					nx, ny := x+dx, y+dy
					if nx < 0 || ny < 0 || nx >= w || ny >= h {
						continue
					}
					if j := ny*w + nx; ink[j] && !seen[j] {
						seen[j] = true
						stack = append(stack, j)
					}
				}
			}
		}
		if edge || len(members) < 2 || float64(cx1-cx0+1) > 0.9*float64(w) || float64(cy1-cy0+1) > 0.9*float64(h) {
			continue
		}
		found = true
		for _, i := range members {
			keep[i] = true
		}
		bx0, by0, bx1, by1 = min(bx0, cx0), min(by0, cy0), max(bx1, cx1), max(by1, cy1)
	}
	return keep, [4]int{bx0, by0, bx1, by1}, found
}

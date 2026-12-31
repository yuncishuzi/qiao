package main

import (
	"errors"
	"math"
	"sort"
)

// 识别：每个框裁出来缩到高 48、宽按比例，几个一批（宽补齐到这批里最宽的，至少 320），模型给每一小段（时间步）
// 每个字的概率。取每段最可能的字，连着一样的算一个、空白不算，就是这一行的字（CTC 贪心解码）。
// 每个字落在哪几段，换回图上就是这个字的大概位置（中心）。
const (
	recH      = 48
	recMinW   = 320
	recBatch  = 6
	textScore = 0.5 // 整行平均把握低于这个的不要（多半是图标、花纹）
)

var errNotMap = errors.New("模型输出的形状不对")

// line：识别出来的一行。
type line struct {
	idx     int // 是传进来的第几个框
	box     rect
	text    []rune
	conf    float64
	centres []float64 // 每个字的中心 x（图里的像素）；空格也有
}

func (e *engine) recognize(img *rgb, boxes []rect) ([]line, error) {
	return e.recognizeW(img, boxes, recMinW)
}

// recognizeW：同 recognize，一批的宽至少补到 minW（逐格识字的框又短又少，补得窄一点省时间，见 cells.go）。
func (e *engine) recognizeW(img *rgb, boxes []rect, minW int) ([]line, error) {
	type crop struct {
		i          int
		x, y, w, h int
		ratio      float64
	}
	crops := make([]crop, 0, len(boxes))
	for i, b := range boxes {
		x, y := int(b.x0), int(b.y0)
		w, h := int(math.Ceil(b.x1))-x, int(math.Ceil(b.y1))-y
		w, h = min(w, img.w-x), min(h, img.h-y)
		if w < 2 || h < 2 {
			continue
		}
		crops = append(crops, crop{i: i, x: x, y: y, w: w, h: h, ratio: float64(w) / float64(h)})
	}
	// 比例相近的放一批，补的边少。
	sort.SliceStable(crops, func(a, b int) bool { return crops[a].ratio < crops[b].ratio })
	out := make([]line, 0, len(crops))
	for at := 0; at < len(crops); at += recBatch {
		batch := crops[at:min(at+recBatch, len(crops))]
		maxRatio := float64(minW) / recH
		for _, c := range batch {
			maxRatio = math.Max(maxRatio, c.ratio)
		}
		W := int(recH * maxRatio)
		input := make([]float32, len(batch)*3*recH*W)
		widths := make([]int, len(batch))
		for k, c := range batch {
			rw := min(W, int(math.Ceil(recH*c.ratio)))
			widths[k] = rw
			planar(img, c.x, c.y, c.w, c.h, rw, recH, input[k*3*recH*W:(k+1)*3*recH*W], W)
		}
		probs, dims, err := e.rec.run(input, []int64{int64(len(batch)), 3, recH, int64(W)})
		if err != nil {
			return nil, err
		}
		if len(dims) != 3 || int(dims[0]) != len(batch) {
			return nil, errNotMap
		}
		T, C := int(dims[1]), int(dims[2])
		for k, c := range batch {
			text, conf, steps := ctcDecode(probs[k*T*C:(k+1)*T*C], T, C, e.chars)
			if len(text) == 0 || conf < textScore {
				continue
			}
			// 第 t 段的中心在补齐后的输入里是 (t+0.5)·W/T，再按缩放换回裁出来的那块、加上它的位置。
			centres := make([]float64, len(steps))
			for j, s := range steps {
				centres[j] = float64(c.x) + s*float64(W)/float64(T)*float64(c.w)/float64(widths[k])
			}
			out = append(out, line{idx: c.i, box: boxes[c.i], text: text, conf: conf, centres: centres})
		}
	}
	return out, nil
}

// ctcDecode：每段取概率最大的；0 号是空白，连着一样的只算一个。回字、平均把握、每个字在第几段（取它那几段的中间）。
// chars[0] 是空白，最后一个是空格。
func ctcDecode(p []float32, T, C int, chars []string) ([]rune, float64, []float64) {
	var text []rune
	var steps []float64
	sum := 0.0
	prev, runStart := -1, 0
	flush := func(idx, end int) {
		if idx <= 0 || idx >= len(chars) {
			return
		}
		for _, r := range chars[idx] {
			text = append(text, r)
			steps = append(steps, float64(runStart+end)/2+0.5)
		}
	}
	probs := make([]float64, 0, 32)
	for t := 0; t < T; t++ {
		row := p[t*C : (t+1)*C]
		best, bv := 0, row[0]
		for c := 1; c < C; c++ {
			if row[c] > bv {
				best, bv = c, row[c]
			}
		}
		if best != prev {
			if prev > 0 {
				flush(prev, t-1)
			}
			runStart = t
			if best > 0 {
				probs = append(probs, float64(bv))
			}
		}
		prev = best
	}
	if prev > 0 {
		flush(prev, T-1)
	}
	for _, v := range probs {
		sum += v
	}
	if len(probs) == 0 {
		return nil, 0, nil
	}
	return text, sum / float64(len(probs)), steps
}

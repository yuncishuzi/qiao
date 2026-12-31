package main

// live 的 press 源：{"op": "live", "source": {"window": 1234}, "press": {"face": [x, y, w, h], "side": [x, y, w, h]}, "seconds": 10}。
//
// 替用户按下发送之前的那一小段开着，看两样：标题那一小块（face）换没换，用户按没按键、点没点、滚没滚（只是动了动鼠标的不算）。
// side 可以不给：左边会话列表那一条，只看变没变。都是窗口里的点。
//
//	每看一眼一行：{"id": 7, "seq": 3, "at": 1766400000123.4, "cap": 12.1, "calm": 850}
//	  - at：face 这一张开始截的时刻，cap 用了多久，都是毫秒；at 是 1970 年起的，和宿主的 Date.now() 同一个钟。
//	  - face 和上一次给的不一样（第一行一定有）多带 "face": {"w", "h", "data"}：一个像素一个字节的亮度，base64；"rect" 是实际截的那一块。
//	  - calm（给了 side 才有）：side 多久没变了，从开始看算起。同一小格隔一会儿跳一次、跳过两次以上的（等了几秒的计时）不算变。
//	用户按了键、点了鼠标、滚了，马上单独一行：{"id": 7, "seq": 4, "input": 1766400000130.2}，是最后一次碰的时刻。1 毫秒问一次，不看按了什么。
//	  问不到的电脑第一行带 "blind": true，宿主自己想办法。
//	结尾和别的 live 一样。截不到、窗口没了、大小变了：ok false 或者 done "lost"。最多开 60 秒。
//
// 一眼接一眼地截，不按节拍；op "region" 要截的时候让它先截。

import (
	"bytes"
	"encoding/base64"
	"math"
	"sync"
	"time"
)

type livePress struct {
	Face []float64 `json:"face"`
	Side []float64 `json:"side"`
}

const (
	pressMaxSeconds = 60
	pressMaxPixels  = 2048 * 2048
	inputEvery      = time.Millisecond
	// 同一阵输入（鼠标一直在动）最多这么久报一次。
	inputGap = 20 * time.Millisecond
	// side 上一个点差这么多、有这么多个点，才算变了。
	sideTol  = 24
	sideDots = 3
	// side 分成这么大的小格（像素）；同一格两次变隔这么久才算又跳了一次，跳过这么多次的以后不看。
	sideCell  = 16
	tickEvery = 400 * time.Millisecond
	tickTimes = 2
)

// ticker：哪几格一直自己在跳。
type ticker struct {
	n  map[int]int
	at map[int]time.Time
}

// turned：和上一张比，除了一直在跳的那几格，变没变。
func (t *ticker) turned(a, b []byte, w int, now time.Time) bool {
	if len(a) != len(b) {
		return true
	}
	hit := map[int]int{}
	for i := range a {
		if absDiff(a[i], b[i]) > sideTol {
			hit[i/w/sideCell<<16|i%w/sideCell]++
		}
	}
	n := 0
	for c, dots := range hit {
		if t.n[c] < tickTimes {
			n += dots
		}
		if at, ok := t.at[c]; !ok || now.Sub(at) >= tickEvery {
			t.n[c], t.at[c] = t.n[c]+1, now
		}
	}
	return n >= sideDots
}

// sinceInput：用户上一次碰键盘鼠标到现在多少秒；问不到回 false。测试里换成假的。
var sinceInput = sysSinceInput

func wallMS(t time.Time) float64 { return float64(t.UnixMicro()) / 1000 }

func grayOf(m *rgb) []byte {
	out := make([]byte, m.w*m.h)
	for i := range out {
		p := m.pix[i*3 : i*3+3]
		out[i] = byte((int(p[0])*299 + int(p[1])*587 + int(p[2])*114 + 500) / 1000)
	}
	return out
}

func runLivePress(req liveRequest, id any, stop <-chan struct{}, emit func(any), g grabber) map[string]any {
	bad := func(msg string) map[string]any { return map[string]any{"ok": false, "code": "request", "error": msg} }
	win, ok := windowID(req.Source.Window)
	if !ok {
		return bad("source.window 不对")
	}
	if len(req.Press.Face) != 4 || (req.Press.Side != nil && len(req.Press.Side) != 4) {
		return bad("press 的 face、side 要 [x, y, w, h]")
	}
	if g == nil {
		return failErr(errUnsupported)
	}
	if pc, ok := g.(permChecker); ok {
		if err := pc.permitted(); err != nil {
			return failErr(err)
		}
	}
	secs := req.Seconds
	if !(secs > 0) || secs > pressMaxSeconds {
		secs = pressMaxSeconds
	}
	start := time.Now()
	limit := time.NewTimer(time.Duration(secs * float64(time.Second)))
	defer limit.Stop()

	// 两边都写：一边截，一边问用户动没动。编号按写出去的先后。
	var mu sync.Mutex
	seq := 0
	say := func(line map[string]any) {
		mu.Lock()
		defer mu.Unlock()
		line["id"], line["seq"] = id, seq
		seq++
		emit(line)
	}
	_, sees := sinceInput()
	over := make(chan struct{})
	var wait sync.WaitGroup
	defer func() { close(over); wait.Wait() }()
	if sees {
		wait.Add(1)
		go func() {
			defer wait.Done()
			watchInput(start, over, func(at time.Time) { say(map[string]any{"input": wallMS(at)}) })
		}()
	}

	ticks := &ticker{n: map[int]int{}, at: map[int]time.Time{}}
	var face, side []byte
	var r0 [2][4]float64
	sideAt := start
	var caps []float64
	end := func(done string) map[string]any {
		mu.Lock()
		defer mu.Unlock()
		return map[string]any{"ok": true, "done": done, "frames": len(caps), "cap": pcts(caps)}
	}
	// shoot：截一块。让着 region，最多等 regionBudget。
	shoot := func(rect []float64, k int) (*rgb, string, error) {
		from := time.Now()
		for {
			select {
			case <-stop:
				return nil, "stop", nil
			case <-limit.C:
				return nil, "seconds", nil
			default:
			}
			s := grabLive(g, win, rect)
			if s.err == errGrabYield || (s.err != nil && codeOf(s.err) == "empty") {
				if time.Since(from) > regionBudget {
					return nil, "", errGrabTimeout
				}
				time.Sleep(time.Millisecond)
				continue
			}
			if s.err != nil {
				return nil, "", s.err
			}
			if s.img.w*s.img.h > pressMaxPixels {
				return nil, "", &grabErr{"toolarge", "要看的这一块太大"}
			}
			if r0[k][2] == 0 {
				r0[k] = s.r
			} else if s.r != r0[k] {
				return nil, "lost", nil
			}
			return s.img, "", nil
		}
	}
	for {
		line := map[string]any{}
		if req.Press.Side != nil {
			img, done, err := shoot(req.Press.Side, 1)
			if err != nil {
				return failErr(err)
			}
			if done != "" {
				return end(done)
			}
			now := grayOf(img)
			if side != nil && ticks.turned(side, now, img.w, time.Now()) {
				sideAt = time.Now()
			}
			side = now
		}
		tc := time.Now()
		img, done, err := shoot(req.Press.Face, 0)
		if err != nil {
			return failErr(err)
		}
		if done != "" {
			return end(done)
		}
		took := time.Since(tc)
		line["at"], line["cap"] = wallMS(tc), ms3(took)
		if now := grayOf(img); !bytes.Equal(now, face) {
			if face == nil && !sees {
				line["blind"] = true
			}
			face = now
			line["face"] = map[string]any{"w": img.w, "h": img.h, "data": base64.StdEncoding.EncodeToString(now)}
			line["rect"] = r0[0]
		}
		if req.Press.Side != nil {
			line["calm"] = math.Round(float64(time.Since(sideAt).Microseconds()) / 1000)
		}
		mu.Lock()
		caps = append(caps, float64(took.Microseconds())/1000)
		mu.Unlock()
		say(line)
	}
}

// watchInput：1 毫秒问一次；从 start 以后碰过就报，同一阵隔 inputGap 报一次。
func watchInput(start time.Time, over <-chan struct{}, tell func(time.Time)) {
	last := start
	var told time.Time
	tick := time.NewTicker(inputEvery)
	defer tick.Stop()
	for {
		select {
		case <-over:
			return
		case <-tick.C:
		}
		s, ok := sinceInput()
		if !ok || s < 0 {
			continue
		}
		now := time.Now()
		// 问的精度比 1 毫秒细；多留一点，免得同一次算成两次。
		at := now.Add(-time.Duration(s * float64(time.Second)))
		if at.Sub(last) < 2*time.Millisecond || (!told.IsZero() && now.Sub(told) < inputGap) {
			continue
		}
		last, told = at, now
		tell(at)
	}
}

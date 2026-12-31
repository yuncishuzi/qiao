package main

import (
	"bufio"
	"encoding/json"
	"io"
	"slices"
	"sync"
)

// outbox：所有回复都由一个写出线程写到 stdout，各处只往这里放。
//
//   - send：普通回复（识字、认块、region、live 的第一帧和结尾、stop 的回执、回放的每帧行）。按放进来的先后写，
//     一条都不丢；send 等这一条写出去才回，宿主读得慢，发的人跟着慢（和以前直接写 stdout 一样）。
//   - frame：真截屏的 live 每帧行。每个 live 一个容量 1 的待写槽，放进去就回、不等：槽里还有没写出去的旧帧时，
//     新帧顶掉它（接它的 seq，drop 加上它的 drop + 1），所以宿主读得慢时只丢帧，不堵认画面，也不堵别的回复。
//   - 写出线程先写普通回复，没有了才写槽里的帧：region、识字的回复不会排在一串帧后面。
type outbox struct {
	w     *bufio.Writer
	mu    sync.Mutex
	cond  *sync.Cond
	queue []*outItem
	ready []*frameSlot // 槽里有帧的（按放进来的先后）
}

type outItem struct {
	v    any
	tail [][]byte // 紧跟在这一行后面的原始字节（op "region" 的像素）
	done chan struct{}
}

// frameSlot：一个 live 的待写槽。line 是还没写出去的那一帧（nil 是空）；只在 outbox.mu 里动。
type frameSlot struct {
	line map[string]any
}

func newOutbox(w io.Writer) *outbox {
	ob := &outbox{w: bufio.NewWriterSize(w, 64<<10)}
	ob.cond = sync.NewCond(&ob.mu)
	go ob.loop()
	return ob
}

// send 放一条普通回复，等它写出去。
func (ob *outbox) send(v any, tail ...[]byte) {
	it := &outItem{v: v, tail: tail, done: make(chan struct{})}
	ob.push(it)
	<-it.done
}

func (ob *outbox) push(it *outItem) {
	ob.mu.Lock()
	defer ob.mu.Unlock()
	ob.queue = append(ob.queue, it)
	ob.cond.Signal()
}

// frame 把一帧放进槽，不等。回 true：槽里那一帧还没写出去，被这一帧顶掉了（调的人把它算进 dropped）。
// line 交出去以后归写出线程，调的人不要再动它。line 的 seq、drop 要是 int。
func (ob *outbox) frame(s *frameSlot, line map[string]any) bool {
	ob.mu.Lock()
	defer ob.mu.Unlock()
	if old := s.line; old != nil {
		line["seq"] = old["seq"]
		line["drop"] = line["drop"].(int) + old["drop"].(int) + 1
		mergeGridDiff(old, line)
		s.line = line
		return true
	}
	s.line = line
	ob.ready = append(ob.ready, s)
	ob.cond.Signal()
	return false
}

// mergeGridDiff：line 顶掉了 old，line 的 grid.diff 要改成「和上一行写出去的比」：old 的 diff 接上 line 的，
// 同一格的「原来」取 old 的、「现在」取 line 的，合完「原来 = 现在」的格去掉。areas 的 dp 合不了，照旧是和上一张截到的比。
func mergeGridDiff(old, line map[string]any) {
	og, _ := old["grid"].(map[string]any)
	ng, _ := line["grid"].(map[string]any)
	if og == nil || ng == nil {
		return
	}
	od, _ := og["diff"].([][4]any)
	nd, _ := ng["diff"].([][4]any)
	type cell struct{ r, c int }
	at := map[cell]int{}
	merged := make([][4]any, 0, len(od)+len(nd))
	for _, list := range [][][4]any{od, nd} {
		for _, d := range list {
			k := cell{d[0].(int), d[1].(int)}
			if i, ok := at[k]; ok {
				merged[i][3] = d[3]
				continue
			}
			at[k] = len(merged)
			merged = append(merged, d)
		}
	}
	out := merged[:0]
	for _, d := range merged {
		if d[2] != d[3] {
			out = append(out, d)
		}
	}
	ng["diff"] = out
}

// flush：槽里还有帧就排进普通回复、等它写出去。live 回结尾之前调：每帧行都在结尾之前，结尾的 frames 也对得上。
func (ob *outbox) flush(s *frameSlot) {
	it := func() *outItem {
		ob.mu.Lock()
		defer ob.mu.Unlock()
		if s.line == nil {
			return nil
		}
		it := &outItem{v: s.line, done: make(chan struct{})}
		s.line = nil
		ob.ready = slices.DeleteFunc(ob.ready, func(r *frameSlot) bool { return r == s })
		ob.queue = append(ob.queue, it)
		ob.cond.Signal()
		return it
	}()
	if it != nil {
		<-it.done
	}
}

// next：等下一条要写的（普通回复优先）。
func (ob *outbox) next() *outItem {
	ob.mu.Lock()
	defer ob.mu.Unlock()
	for len(ob.queue) == 0 && len(ob.ready) == 0 {
		ob.cond.Wait()
	}
	if len(ob.queue) > 0 {
		it := ob.queue[0]
		ob.queue[0] = nil
		ob.queue = ob.queue[1:]
		return it
	}
	s := ob.ready[0]
	ob.ready = ob.ready[1:]
	it := &outItem{v: s.line}
	s.line = nil
	return it
}

func (ob *outbox) loop() {
	for {
		it := ob.next()
		ob.write(it)
		if it.done != nil {
			close(it.done)
		}
	}
}

func (ob *outbox) write(it *outItem) {
	b, err := json.Marshal(it.v)
	tail := it.tail
	if err != nil {
		b, tail = []byte(`{"ok":false,"error":"结果写不出来"}`), nil
	}
	ob.w.Write(b)
	ob.w.WriteByte('\n')
	for _, t := range tail {
		ob.w.Write(t)
	}
	ob.w.Flush() // 写不出去（宿主关了读的那头）也照样往下走：发的人不会一直等
}

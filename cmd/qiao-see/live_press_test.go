package main

import (
	"encoding/base64"
	"sync/atomic"
	"testing"
	"time"
)

func pressReq(more string) string {
	return `{"id": 1, "op": "live", "seconds": 0.4, "source": {"window": 5}, "press": {"face": [40, 32, 40, 32]` + more + `}}`
}

func withInput(t *testing.T, f func() (float64, bool)) {
	t.Helper()
	was := sinceInput
	sinceInput = f
	t.Cleanup(func() { sinceInput = was })
}

// 标题没变只报时刻，变了才带画面；用户碰了键盘马上单独报一行，开始看之前碰的不报。
func TestLivePress(t *testing.T) {
	begin := time.Now()
	var hit atomic.Int64
	withInput(t, func() (float64, bool) {
		if h := hit.Load(); h > 0 {
			return time.Since(time.UnixMicro(h)).Seconds(), true
		}
		return time.Since(begin).Seconds() + 0.5, true
	})
	time.AfterFunc(100*time.Millisecond, func() { hit.Store(time.Now().UnixMicro()) })
	g := newMovie()
	g.popAt = 20
	lines := runMovie(t, g, pressReq(""))
	var faces, inputs, looks int
	for i, l := range lines[:len(lines)-1] {
		if num(l["seq"]) != float64(i) {
			t.Fatalf("编号不接着：%v", l)
		}
		if l["input"] != nil {
			inputs++
			if d := num(l["input"]) - float64(hit.Load())/1000; d < -3 || d > 3 {
				t.Fatalf("碰的时刻差了 %v 毫秒", d)
			}
			continue
		}
		looks++
		if l["calm"] != nil || l["blind"] != nil {
			t.Fatalf("多了东西：%v", l)
		}
		if f, _ := l["face"].(map[string]any); f != nil {
			faces++
			data, err := base64.StdEncoding.DecodeString(f["data"].(string))
			if err != nil || num(f["w"]) != 80 || num(f["h"]) != 64 || len(data) != 80*64 {
				t.Fatalf("画面不对：%v", f)
			}
		}
	}
	if faces != 2 || inputs != 1 || looks < 25 {
		t.Fatalf("变了 %d 次、碰了 %d 次、看了 %d 眼", faces, inputs, looks)
	}
	if end := lines[len(lines)-1]; end["ok"] != true || end["done"] != "seconds" {
		t.Fatalf("结尾不对：%v", end)
	}
}

// 列表那一条变了，calm 从头数；问不到用户动没动的说一声。
func TestLivePressSide(t *testing.T) {
	withInput(t, func() (float64, bool) { return 0, false })
	g := newMovie()
	g.popAt = 41 // 每眼截两张：列表那一条在第 42 张变
	lines := runMovie(t, g, pressReq(`, "side": [40, 32, 40, 32]`))
	if lines[0]["blind"] != true {
		t.Fatalf("没说问不到：%v", lines[0])
	}
	back := 0
	for i := 1; i < len(lines)-1; i++ {
		if num(lines[i]["calm"]) < num(lines[i-1]["calm"]) {
			back++
		}
	}
	if back != 1 {
		t.Fatalf("calm 从头数了 %d 次", back)
	}
}

// 一秒一跳的计时：跳过两次以后不算变；别处变了照样算，跳得密的一阵动画不会被当成计时。
func TestTicker(t *testing.T) {
	now := time.Now()
	k := &ticker{n: map[int]int{}, at: map[int]time.Time{}}
	last := make([]byte, 64*64)
	step := func(d time.Duration, cells ...int) bool {
		now = now.Add(d)
		next := append([]byte(nil), last...)
		for _, c := range cells {
			for x := range 6 {
				next[c*sideCell+x] ^= 0xff
			}
		}
		was := last
		last = next
		return k.turned(was, next, 64, now)
	}
	got := []bool{step(time.Second, 1), step(time.Second, 1), step(time.Second, 1), step(time.Second), step(time.Second, 1, 2), step(time.Second, 1)}
	want := []bool{true, true, false, false, true, false}
	for i := range got {
		if got[i] != want[i] {
			t.Fatalf("第 %d 下：%v", i, got)
		}
	}
	for range 5 {
		if !step(50*time.Millisecond, 3) {
			t.Fatal("一阵动画当成了计时")
		}
	}
}

func TestLivePressEnds(t *testing.T) {
	withInput(t, func() (float64, bool) { return 99, true })
	g := newMovie()
	g.lostAt = 5
	end := runMovie(t, g, pressReq(""))
	if l := end[len(end)-1]; l["code"] != "window" {
		t.Fatalf("窗口没了：%v", l)
	}
	g = newMovie()
	g.shrinkAt = 5
	end = runMovie(t, g, `{"id": 1, "op": "live", "seconds": 5, "source": {"window": 5}, "press": {"face": [10, 10, 60, 20]}}`)
	if l := end[len(end)-1]; l["done"] != "lost" {
		t.Fatalf("窗口变小：%v", l)
	}
	g = newMovie()
	g.noPerm = true
	if l := runMovie(t, g, pressReq(""))[0]; l["code"] != "permission" {
		t.Fatalf("没权限：%v", l)
	}
	if l := runMovie(t, newMovie(), `{"id": 1, "op": "live", "source": {"window": 5}, "press": {"face": [1, 2]}}`)[0]; l["code"] != "request" {
		t.Fatalf("参数不对：%v", l)
	}
}

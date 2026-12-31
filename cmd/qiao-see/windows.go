package main

import (
	"encoding/json"
	"fmt"
	"sync"
	"time"
)

// 列出屏幕上的窗口（op "windows"，协议见 main.go 开头）：宿主一次看全开着哪些窗口（要找的东西开在哪个应用里）。
// 不截图。取列表那一层是 lister：Mac 上是 list_darwin.go，Windows 和别的系统回「还不支持」，测试里注入假列表。

// winInfo：系统列表里的一个窗口（按列表原样的顺序：从前到后）。
type winInfo struct {
	ID       uint32
	Owner    string // 应用显示名
	PID      int32
	Title    string // 没有录屏权限时系统多半不给，是空的
	Bounds   [4]float64
	Layer    int
	OnScreen bool
}

// lister：取窗口列表那一层。deadline 之后的结果不要了（由 handleWindows 兜底）。
type lister interface {
	// windows：屏幕上的窗口，从前到后（只要屏幕上看得到的，不要桌面那一层）。
	windows() ([]winInfo, error)
	// bundleID：这个进程的应用的 bundle id；拿不到回 false。
	bundleID(pid int32) (string, bool)
	// frontPID：最前面的应用的进程号；拿不到回 false。
	frontPID() (int32, bool)
}

// winOut：回给宿主的一个窗口。
type winOut struct {
	ID       uint32     `json:"id"`
	Owner    string     `json:"owner"`
	PID      int32      `json:"pid"`
	BundleID string     `json:"bundleId,omitempty"`
	Title    string     `json:"title"`
	Bounds   [4]float64 `json:"bounds"`
	Layer    int        `json:"layer"`
	OnScreen bool       `json:"onScreen"`
	Front    *bool      `json:"front,omitempty"`
}

// winMinSide：没有标题的窗口，宽或高比这小（点）就不要（多半是浮条、提示、状态栏上的小东西）。
const winMinSide = 100

// listSlot：同一时间只取一次列表（上一次超时还没回时，后面的直接回超时）。
var listSlot sync.Mutex

// pickWindows：只留普通窗口（layer 0），顺序不动；没标题、宽或高不到 winMinSide 的去掉。
// bundle id 和 front 交给 l 补（front 拿不到、或者最前面的应用在列表里一个窗口都没有时，整列不填）。
func pickWindows(all []winInfo, l lister) []winOut {
	out := []winOut{}
	for _, w := range all {
		if w.Layer != 0 {
			continue
		}
		if w.Title == "" && (w.Bounds[2] < winMinSide || w.Bounds[3] < winMinSide) {
			continue
		}
		o := winOut{ID: w.ID, Owner: w.Owner, PID: w.PID, Title: w.Title, Bounds: w.Bounds, Layer: w.Layer, OnScreen: w.OnScreen}
		if b, ok := l.bundleID(w.PID); ok {
			o.BundleID = b
		}
		out = append(out, o)
	}
	if front, ok := l.frontPID(); ok {
		owns := false
		for _, o := range out {
			owns = owns || o.PID == front
		}
		if owns {
			for i := range out {
				v := out[i].PID == front
				out[i].Front = &v
			}
		}
	}
	return out
}

// pickRaised：浮在普通窗口上面的窗口（层号大于 0），顺序不动；宽、高都不到 winMinSide 的不要（菜单栏、状态栏上的小东西、
// 系统画的指示）。系统替别的进程弹的确认框在这里，层号各不一样（12-21 实测：系统的通知框第 8 层，输密码的授权框第 1000 层），
// 不按层号挑：宿主按它属于哪个进程认（lib/sysask.js）。
func pickRaised(all []winInfo, l lister) []winOut {
	out := []winOut{}
	for _, w := range all {
		if w.Layer <= 0 || !w.OnScreen {
			continue
		}
		if w.Bounds[2] < winMinSide || w.Bounds[3] < winMinSide {
			continue
		}
		o := winOut{ID: w.ID, Owner: w.Owner, PID: w.PID, Title: w.Title, Bounds: w.Bounds, Layer: w.Layer, OnScreen: w.OnScreen}
		if b, ok := l.bundleID(w.PID); ok {
			o.BundleID = b
		}
		out = append(out, o)
	}
	return out
}

// handleWindows：op "windows" 的请求，整个调用最多 regionBudget。
func handleWindows(line []byte, l lister) map[string]any {
	var req struct {
		ID json.RawMessage `json:"id"`
	}
	_ = json.Unmarshal(line, &req) // 已经按 request 解开过
	id := any(nil)
	if len(req.ID) > 0 {
		id = req.ID
	}
	fail := func(e *grabErr) map[string]any {
		return map[string]any{"id": id, "ok": false, "code": e.code, "error": e.msg}
	}
	if !listSlot.TryLock() {
		return fail(&grabErr{"timeout", "上一次取窗口列表还没回"})
	}
	t0 := time.Now()
	type result struct {
		list   []winOut
		raised []winOut
		err    error
	}
	done := make(chan result, 1)
	go func() {
		defer listSlot.Unlock()
		var r result
		defer func() {
			if p := recover(); p != nil {
				r = result{err: &grabErr{"error", fmt.Sprint("取窗口列表出错：", p)}}
			}
			done <- r
		}()
		all, err := l.windows()
		if err != nil {
			r.err = err
			return
		}
		r.list = pickWindows(all, l)
		r.raised = pickRaised(all, l)
	}()
	t := time.NewTimer(regionBudget)
	defer t.Stop()
	select {
	case r := <-done:
		if r.err != nil {
			if ge, ok := r.err.(*grabErr); ok {
				return fail(ge)
			}
			return fail(&grabErr{"error", "取不到窗口列表：" + r.err.Error()})
		}
		return map[string]any{"id": id, "ok": true, "windows": r.list, "raised": r.raised, "ms": ms(time.Since(t0))}
	case <-t.C:
		return fail(&grabErr{"timeout", "取窗口列表超时"})
	}
}

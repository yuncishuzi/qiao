package main

import (
	"encoding/json"
	"errors"
	"testing"
	"time"
)

// 测试一律注入假列表，不在真机上列窗口（列出来的是用户的窗口标题）。
type fakeList struct {
	list    []winInfo
	err     error
	bundles map[int32]string
	front   int32 // 0：拿不到
	sleep   time.Duration
}

func (f fakeList) windows() ([]winInfo, error) {
	time.Sleep(f.sleep)
	return f.list, f.err
}

func (f fakeList) bundleID(pid int32) (string, bool) {
	b, ok := f.bundles[pid]
	return b, ok
}

func (f fakeList) frontPID() (int32, bool) { return f.front, f.front > 0 }

func sampleWindows() []winInfo {
	return []winInfo{
		{ID: 11, Owner: "聊天", PID: 100, Title: "小游戏", Bounds: [4]float64{100, 80, 400, 700}, OnScreen: true},
		{ID: 12, Owner: "系统", PID: 1, Title: "菜单栏", Bounds: [4]float64{0, 0, 1440, 24}, Layer: 25, OnScreen: true},
		{ID: 13, Owner: "聊天", PID: 100, Title: "", Bounds: [4]float64{0, 0, 80, 300}, OnScreen: true},    // 没标题、窄：不要
		{ID: 14, Owner: "浏览器", PID: 200, Title: "", Bounds: [4]float64{0, 0, 1200, 800}, OnScreen: true}, // 没标题但够大：留
		{ID: 15, Owner: "笔记", PID: 300, Title: "便签", Bounds: [4]float64{5, 5, 60, 60}, OnScreen: true},   // 有标题：小也留
		{ID: 16, Owner: "提示", PID: 400, Title: "", Bounds: [4]float64{0, 0, 300, 40}},                    // 没标题、矮：不要
	}
}

func decode(t *testing.T, v map[string]any) map[string]any {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	json.Unmarshal(b, &out)
	return out
}

func TestWindowsListFilterOrder(t *testing.T) {
	l := fakeList{list: sampleWindows(), bundles: map[int32]string{100: "com.example.chat", 300: "com.example.notes"}, front: 200}
	res := decode(t, handleWindows([]byte(`{"id": 5, "op": "windows"}`), l))
	if res["ok"] != true || res["id"].(float64) != 5 {
		t.Fatal(res)
	}
	ws := res["windows"].([]any)
	var ids []float64
	for _, w := range ws {
		ids = append(ids, w.(map[string]any)["id"].(float64))
	}
	if len(ids) != 3 || ids[0] != 11 || ids[1] != 14 || ids[2] != 15 {
		t.Fatalf("顺序、过滤不对：%v", ids)
	}
	first := ws[0].(map[string]any)
	if first["owner"] != "聊天" || first["pid"].(float64) != 100 || first["bundleId"] != "com.example.chat" || first["title"] != "小游戏" ||
		first["layer"].(float64) != 0 || first["onScreen"] != true || first["front"] != false {
		t.Errorf("字段：%v", first)
	}
	if b := first["bounds"].([]any); b[0].(float64) != 100 || b[3].(float64) != 700 {
		t.Errorf("bounds %v", b)
	}
	if _, ok := ws[1].(map[string]any)["bundleId"]; ok {
		t.Error("拿不到的 bundleId 也填了")
	}
	if ws[1].(map[string]any)["front"] != true {
		t.Error("最前面的应用没标 front")
	}
	if _, ok := res["ms"].(float64); !ok {
		t.Error("没有 ms")
	}
}

func TestWindowsFrontUnknown(t *testing.T) {
	for _, front := range []int32{0, 999} { // 拿不到；最前面的应用在列表里没有窗口
		res := decode(t, handleWindows([]byte(`{"op": "windows"}`), fakeList{list: sampleWindows(), front: front}))
		for _, w := range res["windows"].([]any) {
			if _, ok := w.(map[string]any)["front"]; ok {
				t.Errorf("front=%d 时也填了 front", front)
			}
		}
	}
}

func TestWindowsEmptyAndFails(t *testing.T) {
	res := decode(t, handleWindows([]byte(`{"op": "windows"}`), fakeList{}))
	if res["ok"] != true || len(res["windows"].([]any)) != 0 {
		t.Errorf("空列表：%v", res)
	}
	res = decode(t, handleWindows([]byte(`{"op": "windows"}`), fakeList{err: errUnsupported}))
	if res["ok"] != false || res["code"] != "unsupported" {
		t.Errorf("不支持：%v", res)
	}
	res = decode(t, handleWindows([]byte(`{"op": "windows"}`), fakeList{err: errors.New("x")}))
	if res["ok"] != false || res["code"] != "error" {
		t.Errorf("出错：%v", res)
	}
}

func TestWindowsTimeout(t *testing.T) {
	old := regionBudget
	regionBudget = 50 * time.Millisecond
	defer func() { regionBudget = old }()
	t0 := time.Now()
	res := decode(t, handleWindows([]byte(`{"op": "windows"}`), fakeList{sleep: 200 * time.Millisecond}))
	if res["code"] != "timeout" || time.Since(t0) > 150*time.Millisecond {
		t.Errorf("超时：%v", res)
	}
	res = decode(t, handleWindows([]byte(`{"op": "windows"}`), fakeList{}))
	if res["code"] != "timeout" {
		t.Errorf("上一次没回：%v", res)
	}
	time.Sleep(250 * time.Millisecond)
	res = decode(t, handleWindows([]byte(`{"op": "windows"}`), fakeList{}))
	if res["ok"] != true {
		t.Errorf("回了以后：%v", res)
	}
}

func TestWindowsRaised(t *testing.T) {
	all := append(sampleWindows(),
		winInfo{ID: 21, Owner: "通知中心", PID: 500, Title: "", Bounds: [4]float64{600, 200, 410, 352}, Layer: 8, OnScreen: true},
		winInfo{ID: 22, Owner: "通知中心", PID: 500, Title: "", Bounds: [4]float64{600, 200, 40, 40}, Layer: 8, OnScreen: true},    // 太小：不要
		winInfo{ID: 23, Owner: "画图", PID: 600, Title: "工具", Bounds: [4]float64{10, 10, 200, 300}, Layer: 3, OnScreen: false},   // 不在屏幕上：不要
		winInfo{ID: 24, Owner: "授权", PID: 700, Title: "", Bounds: [4]float64{800, 200, 260, 321}, Layer: 1000, OnScreen: true}, // 输密码的授权框：层号高也要
	)
	out := decode(t, handleWindows([]byte(`{"id":1,"op":"windows"}`), fakeList{list: all, bundles: map[int32]string{500: "com.example.notice"}}))
	raised, _ := out["raised"].([]any)
	if len(raised) != 2 || raised[1].(map[string]any)["id"].(float64) != 24 {
		t.Fatalf("raised = %v", out["raised"])
	}
	r := raised[0].(map[string]any)
	if r["id"].(float64) != 21 || r["layer"].(float64) != 8 || r["bundleId"] != "com.example.notice" {
		t.Fatalf("raised[0] = %v", r)
	}
	// 菜单栏（第 25 层）不算；普通窗口照旧只在 windows 里。
	for _, w := range out["windows"].([]any) {
		if w.(map[string]any)["id"].(float64) == 21 {
			t.Fatal("a raised window is not listed with the ordinary ones")
		}
	}
}

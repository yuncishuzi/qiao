package main

import (
	"encoding/json"
	"time"
)

// 申请录屏权限（op "ask-capture"）：宿主第一次碰上 region 回 permission 时调一次。
// 已经有权限直接回 granted true，不弹框；没有就请系统弹一次框（系统把负责进程——起 qiao-see 的那个应用——加进
// 「屏幕与系统录音」的列表），这一次回 granted false：用户在系统设置里打开以后，要重启那个应用才生效。

// asker：问权限的那一层（测试里换成假的）。
type asker interface {
	// ask：先查有没有；没有就请系统弹框。回现在有没有、这次有没有请系统弹框。
	ask() (granted, asked bool, err error)
}

func handleAsk(line []byte, a asker) map[string]any {
	var req struct {
		ID json.RawMessage `json:"id"`
	}
	_ = json.Unmarshal(line, &req) // 已经按 request 解开过
	id := any(nil)
	if len(req.ID) > 0 {
		id = req.ID
	}
	t0 := time.Now()
	granted, asked, err := a.ask()
	if err != nil {
		e, ok := err.(*grabErr)
		if !ok {
			e = &grabErr{"error", err.Error()}
		}
		return map[string]any{"id": id, "ok": false, "code": e.code, "error": e.msg}
	}
	return map[string]any{"id": id, "ok": true, "granted": granted, "asked": asked, "ms": ms(time.Since(t0))}
}

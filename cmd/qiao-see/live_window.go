package main

// live 的真截屏源：{"source": {"window": 1234, "rect": [x, y, w, h], "fps": 30}}。
//
// 按 fps 的节拍（ticker）连续截窗口里的这一块，每截到一张就认（grid、areas 和回放一样，框是这一块里的像素），
// 回一行。截图那一层和 op "region" 是同一个（grabber + grabGate，见 region.go）：
//   - 截不过来（上一张还在认、region 在截或在等、系统卡着）就跳过这一拍，算进下一行的 drop，不排队补。
//   - 每帧行放进这个 live 的待写槽（outbox.frame）：宿主读得慢时新帧顶掉没写出去的旧帧，算进 drop，不等。
//     第一帧和结尾走普通回复（一定写出去）。
//   - t：截这一张开始的时刻，qiao-see 进程起来以后的毫秒（单调时钟），只用来算间隔；cap：截这一张用的毫秒。
//   - 第一帧多 scale（每点几像素）、size（这一块的像素宽高）、rect（实际截的那一块，窗口里的点，取过整、夹过）。
//   - 起之前先查录屏权限（不弹框），没有回 {"ok": false, "code": "permission"}；第一张就截不到回 region 的那些 code。
//   - 截到过以后：窗口没了、窗口变小了让这一块（按请求的 rect 夹出来的）和第一帧的不一样、截回来的像素大小变了
//     （比如挪到了别的倍数的屏上），回结尾 done "lost"。窗口挪了位置、变大了照常截。
//   - 截一张超过 1.5 秒（系统卡住）、或者第一张 1.5 秒都轮不到（seconds 先到也一样），回 {"ok": false, "code": "timeout"}；中途没了权限回 code permission。
//   - source.max：长边最多几像素（至少 16）。截回来的长边超过它，就按整数倍 k 缩小（k × k 个像素取平均，右边、下边不满 k 的那点舍掉）再认；
//     grid、areas 的框、size 都按缩小后的像素，scale 是缩小后每点几像素。只看变没变时缩一半精度足够。
//   - 一块最多 2048 × 2048 像素（liveMaxPixels，按缩小后的算），超了第一张回 code toolarge；截到过以后变大到超了算 lost。
//   - 宿主读得慢、帧被顶掉时，grid.diff 合成「和上一行写出去的比」；areas 的 dp 仍是和上一张截到的比（中间被顶掉的也算）。

import (
	"errors"
	"math"
	"time"
)

const (
	liveFPS    = 30
	liveMaxFPS = 60
	// liveMaxPixels：真截屏一块最多多少像素（比 region 的 4096² 小：live 每拍都新截一张，2 倍屏 1024 × 1024 点以内都行）。
	liveMaxPixels = 2048 * 2048
)

// procStart：每帧 t 的零点（单调时钟）。
var procStart = time.Now()

func codeOf(err error) string {
	var ge *grabErr
	if errors.As(err, &ge) {
		return ge.code
	}
	return "error"
}

func failErr(err error) map[string]any {
	var ge *grabErr
	if errors.As(err, &ge) {
		return map[string]any{"ok": false, "code": ge.code, "error": ge.msg}
	}
	return map[string]any{"ok": false, "code": "error", "error": "截不到：" + err.Error()}
}

// runLiveWindow 按节拍截、认，每帧回一行；回结尾那一行（不含 id）。ob 是 nil 时每帧行也走 emit（测试）。
func runLiveWindow(req liveRequest, id any, stop <-chan struct{}, emit func(any), g grabber, ob *outbox) map[string]any {
	bad := func(msg string) map[string]any { return map[string]any{"ok": false, "code": "request", "error": msg} }
	win, ok := windowID(req.Source.Window)
	if !ok {
		return bad("source.window 不对")
	}
	if len(req.Source.Rect) != 4 {
		return bad("source.rect 要 [x, y, w, h]")
	}
	if req.Grid == nil && len(req.Areas) == 0 {
		return bad("要给 grid 或 areas")
	}
	if err := checkAreas(req.Areas); err != nil {
		return bad(err.Error())
	}
	if req.Source.Max < 0 || req.Source.Max > 0 && req.Source.Max < 16 {
		return bad("source.max 至少 16")
	}
	if g == nil {
		return failErr(errUnsupported)
	}
	if pc, ok := g.(permChecker); ok {
		if err := pc.permitted(); err != nil {
			return failErr(err)
		}
	}
	fps := req.Source.FPS
	if !(fps > 0) {
		fps = liveFPS
	}
	fps = min(fps, liveMaxFPS)
	secs := req.Seconds
	if secs <= 0 || secs > liveMaxSeconds {
		secs = liveMaxSeconds
	}
	period := time.Duration(float64(time.Second) / fps)

	slot := &frameSlot{}
	if ob != nil {
		defer ob.flush(slot) // 槽里最后一帧在结尾之前写出去
	}
	var grid *gridReader
	var areas []*areaReader
	var r0 [4]float64
	w0, h0 := 0, 0
	seq, drop, dropped := 0, 0, 0
	var caps, mss []float64
	done := ""
	start := time.Now()
	ticker := time.NewTicker(period)
	defer ticker.Stop()
	limit := time.NewTimer(time.Duration(secs * float64(time.Second)))
	defer limit.Stop()
	last := -1 // 上一次截的是第几拍
	for done == "" {
		select {
		case <-stop:
			done = "stop"
			continue
		case <-limit.C:
			done = "seconds"
			continue
		default:
		}
		// 这是第几拍：按真实的时间算（ticker 慢了只留一拍，跳过的拍数从这里补算）。
		beat := int(time.Since(start) / period)
		if beat > last {
			if last >= 0 {
				skip := beat - last - 1
				drop, dropped = drop+skip, dropped+skip
			}
			last = beat
			tc := time.Now()
			s := grabLive(g, win, req.Source.Rect)
			if s.err == nil && req.Source.Max > 0 {
				if k := (max(s.img.w, s.img.h) + req.Source.Max - 1) / req.Source.Max; k > 1 {
					s.img, s.scale = shrinkBy(s.img, k), s.scale/float64(k)
				}
			}
			capDur := time.Since(tc)
			if s.err == nil && w0 == 0 && s.img.w*s.img.h > liveMaxPixels {
				s.err = &grabErr{"toolarge", "rect 太大（live 一块最多 2048 × 2048 像素）"}
			}
			switch {
			case s.err == nil:
				if w0 == 0 {
					w0, h0, r0 = s.img.w, s.img.h, s.r
					var err error
					if grid, areas, err = newReaders(req, w0, h0); err != nil {
						return bad(err.Error())
					}
				} else if s.r != r0 || s.img.w != w0 || s.img.h != h0 {
					done = "lost"
					continue
				}
				tm := time.Now()
				line := map[string]any{"id": id, "seq": seq, "t": ms3(tc.Sub(procStart)), "drop": drop}
				readFrame(line, s.img, grid, areas)
				msDur := time.Since(tm)
				line["cap"], line["ms"] = ms3(capDur), ms3(msDur)
				caps, mss = append(caps, float64(capDur.Microseconds())/1000), append(mss, float64(msDur.Microseconds())/1000)
				drop = 0
				if seq == 0 {
					line["scale"], line["size"], line["rect"] = math.Round(s.scale*1e4)/1e4, [2]int{w0, h0}, r0
					emit(line) // 第一帧一定写出去：宿主要靠它的 scale、size
					seq++
				} else if ob == nil {
					emit(line)
					seq++
				} else if ob.frame(slot, line) {
					dropped++ // 顶掉了槽里没写出去的那一帧：它的 seq 给了这一帧
				} else {
					seq++
				}
			case s.err == errGrabYield && w0 == 0 && time.Since(start) > regionBudget:
				// 第一张一直轮不到（截图卡着、或者一直有别的在截）：不等到 seconds，回超时，宿主好退回别的路。
				return failErr(errGrabTimeout)
			case s.err == errGrabYield, w0 > 0 && codeOf(s.err) == "empty":
				drop, dropped = drop+1, dropped+1
			case w0 > 0 && (codeOf(s.err) == "window" || codeOf(s.err) == "rect" || codeOf(s.err) == "toolarge"):
				done = "lost"
				continue
			default:
				return failErr(s.err)
			}
		}
		select {
		case <-stop:
			done = "stop"
		case <-limit.C:
			done = "seconds"
		case <-ticker.C:
		}
	}
	if done == "seconds" && w0 == 0 {
		return failErr(errGrabTimeout) // 到点了一张都没截到：没有第一帧的 scale，不算正常结束
	}
	return map[string]any{"ok": true, "done": done, "frames": seq, "dropped": dropped, "cap": pcts(caps), "ms": pcts(mss)}
}

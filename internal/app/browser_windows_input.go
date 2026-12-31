//go:build windows

package app

// The agent's virtual mouse and keyboard, file chooser and screenshots on
// Windows: the Windows counterpart of browser_darwin.go's Virtual input.
// Every event goes to the page through the DevTools protocol
// (Input.dispatchMouseEvent / dispatchKeyEvent / insertText), so the page
// gets the same trusted DOM events a user makes while the user's own cursor,
// keyboard focus and foreground window stay untouched. Paths, keys and
// rhythm come from browser_wininput.go.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/draw"
	"image/jpeg"
	_ "image/png"
	"math/rand/v2"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func winRandom(lo, hi float64) float64 { return lo + rand.Float64()*(hi-lo) }

// winAfter runs fn on the UI thread after d (seconds).
func winAfter(d float64, fn func()) {
	time.AfterFunc(time.Duration(d*float64(time.Second)), func() { application.InvokeAsync(fn) })
}

// cdp sends one DevTools protocol method with params; done (may be nil)
// gets the result. Errors of a view that went away are swallowed.
func (t *winTab) cdp(method string, params any, done func(string, error)) {
	if t.closed || t.view == nil {
		if done != nil {
			done("", errNoView)
		}
		return
	}
	b, err := json.Marshal(params)
	if err != nil {
		if done != nil {
			done("", err)
		}
		return
	}
	if err := t.view.CallDevTools(method, string(b), func(result string, err error) {
		if done != nil {
			done(result, err)
		}
	}); err != nil && done != nil {
		done("", err)
	}
}

// inputBlocked is why the virtual mouse and keyboard cannot act now ("" when
// they can).
func (t *winTab) inputBlocked() string {
	if t.closed || t.view == nil {
		return "no-view"
	}
	return ""
}

func (t *winTab) mouse(kind string, x, y float64, button string, buttons, clicks int) {
	params := map[string]any{
		"type": kind, "x": x, "y": y, "button": button, "buttons": buttons, "clickCount": clicks,
	}
	if kind == "mousePressed" {
		t.injectPress("Input.dispatchMouseEvent", params)
		return
	}
	t.cdp("Input.dispatchMouseEvent", params, nil)
}

// clickAt: a left click at x, y (CSS pixels from the view's top-left). The
// virtual mouse travels there along a hand-like path; done runs once the
// button is up.
func (t *winTab) clickAt(x, y float64, human bool, done func()) string {
	if blocked := t.inputBlocked(); blocked != "" {
		return blocked
	}
	w, h := t.pageSize()
	if x < 0 || y < 0 || x >= w || y >= h {
		return "outside"
	}
	fx, fy := t.pointerX, t.pointerY
	if !t.hasPointer {
		fx, fy = winRandom(0.3, 0.7)*w, winRandom(0.6, 0.95)*h
	}
	path := winMousePath(fx, fy, x, y, human, winRandom)
	for _, p := range path {
		p := p
		winAfter(p.T, func() {
			t.showPointer(p.X, p.Y)
			t.mouse("mouseMoved", p.X, p.Y, "none", 0, 0)
		})
	}
	at := path[len(path)-1].T
	if human {
		at += winRandom(0.08, 0.22)
	} else {
		at += winRandom(0.04, 0.1)
	}
	winAfter(at, func() {
		t.pulse()
		t.mouse("mousePressed", x, y, "left", 1, 1)
	})
	if human {
		at += winRandom(0.07, 0.14)
	} else {
		at += winRandom(0.05, 0.1)
	}
	winAfter(at, func() { t.mouse("mouseReleased", x, y, "left", 0, 1) })
	winAfter(at+0.03, done)
	t.pointerX, t.pointerY, t.hasPointer = x, y, true
	return ""
}

// hoverAt: the virtual mouse travels to x, y along a click's hand-like path
// and stays there, no button (hoverAt on macOS); done runs once it is there.
func (t *winTab) hoverAt(x, y float64, human bool, done func()) string {
	if blocked := t.inputBlocked(); blocked != "" {
		return blocked
	}
	w, h := t.pageSize()
	if x < 0 || y < 0 || x >= w || y >= h {
		return "outside"
	}
	fx, fy := t.pointerX, t.pointerY
	if !t.hasPointer {
		fx, fy = winRandom(0.3, 0.7)*w, winRandom(0.6, 0.95)*h
	} else {
		// Already on the target: come in again (winHoverStart).
		fx, fy = winHoverStart(fx, fy, x, y, w, h)
		t.mouse("mouseMoved", fx, fy, "none", 0, 0)
	}
	path := winMousePath(fx, fy, x, y, human, winRandom)
	for _, p := range path {
		p := p
		winAfter(p.T, func() {
			t.showPointer(p.X, p.Y)
			t.mouse("mouseMoved", p.X, p.Y, "none", 0, 0)
		})
	}
	winAfter(path[len(path)-1].T+0.03, done)
	t.pointerX, t.pointerY, t.hasPointer = x, y, true
	return ""
}

// dragFrom: a left-button drag from one point to another (CSS pixels from
// the view's top-left). The pointer travels to from like a click's, the
// button goes down, steps moves with it held follow a hand-like path
// (winDragPath) over duration seconds, and it comes up at to; done runs
// once it is up.
func (t *winTab) dragFrom(fx, fy, tx, ty float64, steps int, duration float64, human bool, done func()) string {
	if blocked := t.inputBlocked(); blocked != "" {
		return blocked
	}
	w, h := t.pageSize()
	if fx < 0 || fy < 0 || fx >= w || fy >= h || tx < 0 || ty < 0 || tx >= w || ty >= h {
		return "outside"
	}
	sx, sy := t.pointerX, t.pointerY
	if !t.hasPointer {
		sx, sy = winRandom(0.3, 0.7)*w, winRandom(0.6, 0.95)*h
	}
	path := winMousePath(sx, sy, fx, fy, human, winRandom)
	for _, p := range path {
		p := p
		winAfter(p.T, func() {
			t.showPointer(p.X, p.Y)
			t.mouse("mouseMoved", p.X, p.Y, "none", 0, 0)
		})
	}
	at := path[len(path)-1].T
	if human {
		at += winRandom(0.08, 0.22)
	} else {
		at += winRandom(0.04, 0.1)
	}
	winAfter(at, func() {
		t.pulse()
		t.mouse("mousePressed", fx, fy, "left", 1, 1)
	})
	// Hold a moment before moving, as a hand does.
	if human {
		at += winRandom(0.1, 0.18)
	} else {
		at += winRandom(0.06, 0.1)
	}
	for _, p := range winDragPath(fx, fy, tx, ty, steps, duration, human, winRandom) {
		p := p
		winAfter(at+p.T, func() {
			t.showPointer(p.X, p.Y)
			t.mouse("mouseMoved", p.X, p.Y, "left", 1, 0)
		})
	}
	at += duration
	if human {
		at += winRandom(0.08, 0.16)
	} else {
		at += winRandom(0.04, 0.08)
	}
	winAfter(at, func() { t.mouse("mouseReleased", tx, ty, "left", 0, 1) })
	winAfter(at+0.03, done)
	t.pointerX, t.pointerY, t.hasPointer = tx, ty, true
	return ""
}

// wheelBy scrolls with wheel events where the virtual pointer is (the
// view's middle before it has moved): dy CSS pixels down, up when up is set,
// 0 for most of a screen.
func (t *winTab) wheelBy(dy float64, up bool, done func()) string {
	if blocked := t.inputBlocked(); blocked != "" {
		return blocked
	}
	w, h := t.pageSize()
	x, y := w/2, h/2
	if t.hasPointer {
		x, y = t.pointerX, t.pointerY
	}
	sign := 1.0
	if up {
		sign = -1
	}
	at := 0.0
	for _, part := range winWheelSteps(dy, h, winRandom) {
		delta := sign * part
		winAfter(at, func() {
			t.cdp("Input.dispatchMouseEvent", map[string]any{"type": "mouseWheel", "x": x, "y": y, "deltaX": 0, "deltaY": delta}, nil)
		})
		at += winRandom(0.012, 0.02)
	}
	winAfter(at+0.25, done)
	return ""
}

const winShiftModifier = 8

// stroke presses key and lets it go after hold seconds, with Shift around
// it when the key needs it.
func (t *winTab) stroke(k winKey, hold float64) {
	t.noteInjected()
	modifiers := 0
	if k.Shift {
		modifiers = winShiftModifier
		t.injectPress("Input.dispatchKeyEvent", map[string]any{"type": "rawKeyDown", "key": "Shift", "code": "ShiftLeft", "windowsVirtualKeyCode": 16, "modifiers": modifiers})
	}
	down := map[string]any{"type": "rawKeyDown", "key": k.Key, "code": k.Code, "windowsVirtualKeyCode": k.VK, "modifiers": modifiers}
	if k.Text != "" {
		down["type"] = "keyDown"
		down["text"] = k.Text
		down["unmodifiedText"] = k.Text
	}
	t.injectPress("Input.dispatchKeyEvent", down)
	winAfter(hold, func() {
		t.cdp("Input.dispatchKeyEvent", map[string]any{"type": "keyUp", "key": k.Key, "code": k.Code, "windowsVirtualKeyCode": k.VK, "modifiers": modifiers}, nil)
		if k.Shift {
			t.cdp("Input.dispatchKeyEvent", map[string]any{"type": "keyUp", "key": "Shift", "code": "ShiftLeft", "windowsVirtualKeyCode": 16}, nil)
		}
	})
}

// typeText types into whatever the page has focused: ASCII key by key,
// other text a few characters at a time, as an input method commits it.
func (t *winTab) typeText(text string, human bool, done func()) string {
	if blocked := t.inputBlocked(); blocked != "" {
		return blocked
	}
	units, end := winTypeUnits(text, human, winRandom)
	for _, u := range units {
		u := u
		winAfter(u.At, func() {
			if u.Key != nil {
				t.stroke(*u.Key, u.Hold)
				return
			}
			t.noteInjected()
			t.cdp("Input.insertText", map[string]any{"text": u.Commit}, nil)
		})
	}
	winAfter(end, done)
	return ""
}

// pressKey presses one named key (KeyboardEvent.key names).
func (t *winTab) pressKey(name string) string {
	if blocked := t.inputBlocked(); blocked != "" {
		return blocked
	}
	k, ok := winNamedKey(name)
	if !ok {
		return "unknown-key"
	}
	t.stroke(k, 0.03)
	return ""
}

// lendFocus makes the page act focused while the virtual keyboard types
// (focus events, document.hasFocus()), and stops after delay seconds when
// on is false.
func (t *winTab) lendFocus(on bool, delay float64) string {
	if blocked := t.inputBlocked(); blocked != "" {
		return blocked
	}
	set := func() {
		t.cdp("Emulation.setFocusEmulationEnabled", map[string]any{"enabled": on}, nil)
	}
	if on || delay <= 0 {
		set()
	} else {
		winAfter(delay, set)
	}
	return ""
}

// setFiles sets up paths for the page's next file chooser (none: stop
// waiting for one).
func (t *winTab) setFiles(paths []string) {
	t.pendingFiles = paths
	t.interceptChoosers()
}

// interceptChoosers: the page's file chooser never shows while files wait
// for it (its input gets them, fileChooserOpened), while the agent works
// (nobody is there to answer a dialog, which would hang the page: it is
// closed and counted in closedChoosers, as on macOS) or while a paired
// device holds the tab (the device picks the files, answerRemoteChooser).
// Otherwise the user gets the system dialog.
func (t *winTab) interceptChoosers() {
	on := len(t.pendingFiles) > 0 || t.agentActive && !t.takenOver || t.remoteBy != ""
	if t.view == nil || on == t.intercepting {
		return
	}
	t.intercepting = on
	t.cdp("Page.setInterceptFileChooserDialog", map[string]any{"enabled": on}, nil)
}

// fileChooserOpened (a DevTools event while choosers are intercepted) hands
// the waiting files to the chooser's input.
func (t *winTab) fileChooserOpened(params string) {
	var ev struct {
		BackendNodeID int64  `json:"backendNodeId"`
		Mode          string `json:"mode"`
	}
	if json.Unmarshal([]byte(params), &ev) != nil || t.closed {
		return
	}
	files := t.pendingFiles
	if len(files) == 0 && t.remoteBy != "" {
		// The device holding the tab picks (§27): the chooser waits for it.
		t.remoteChooser = &winRemoteChooser{node: ev.BackendNodeID, multiple: ev.Mode == "selectMultiple"}
		t.emit(nil)
		return
	}
	if len(files) == 0 {
		t.closedChoosers++
		t.emit(nil)
		return
	}
	t.pendingFiles = nil
	t.cdp("DOM.setFileInputFiles", map[string]any{"files": files, "backendNodeId": ev.BackendNodeID}, func(_ string, err error) {
		t.logErr("set files", err)
	})
	t.interceptChoosers()
	t.emit(nil)
}

// winRemoteChooser is a file chooser waiting for a remote device's pick.
// DevTools gives no accept list or directory mode, so only multiple.
type winRemoteChooser struct {
	node     int64
	multiple bool
}

func (c *winRemoteChooser) state() map[string]any {
	if c == nil {
		return nil
	}
	return map[string]any{"multiple": c.multiple, "directories": false}
}

// answerRemoteChooser gives the waiting chooser's input the device's files;
// none (or the hold ending) leaves the input as it was, as a cancelled
// dialog does. False when no chooser waits.
func (t *winTab) answerRemoteChooser(paths []string) bool {
	c := t.remoteChooser
	if c == nil {
		return false
	}
	t.remoteChooser = nil
	if len(paths) > 0 {
		if !c.multiple {
			paths = paths[:1]
		}
		t.cdp("DOM.setFileInputFiles", map[string]any{"files": paths, "backendNodeId": c.node}, func(_ string, err error) {
			t.logErr("set remote files", err)
		})
	}
	t.emit(nil)
	return true
}

// capture takes the visible page as an image, with the view's width in CSS
// pixels (to map image pixels back to the viewport).
func (t *winTab) capture(done func(img image.Image, viewWidth float64, err error)) {
	if blocked := t.inputBlocked(); blocked != "" {
		done(nil, 0, errors.New(blocked))
		return
	}
	t.cdp("Page.getLayoutMetrics", map[string]any{}, func(metrics string, err error) {
		var m struct {
			CSSLayout struct {
				ClientWidth float64 `json:"clientWidth"`
			} `json:"cssLayoutViewport"`
		}
		viewWidth, _ := t.pageSize()
		if err == nil && json.Unmarshal([]byte(metrics), &m) == nil && m.CSSLayout.ClientWidth > 0 {
			viewWidth = m.CSSLayout.ClientWidth
		}
		t.cdp("Page.captureScreenshot", map[string]any{"format": "png"}, func(result string, err error) {
			if err != nil {
				done(nil, 0, err)
				return
			}
			var shot struct {
				Data string `json:"data"`
			}
			if err := json.Unmarshal([]byte(result), &shot); err != nil {
				done(nil, 0, err)
				return
			}
			raw, err := base64.StdEncoding.DecodeString(shot.Data)
			if err != nil {
				done(nil, 0, err)
				return
			}
			img, _, err := image.Decode(bytes.NewReader(raw))
			done(img, viewWidth, err)
		})
	})
}

// snapshotMarked answers a snapshot: the visible page as a JPEG with marks
// boxed and labelled, its pixel size, the view's width in CSS pixels and how
// many marks were drawn.
func (t *winTab) snapshotMarked(marks []winMark, done func(map[string]any, error)) {
	t.capture(func(src image.Image, viewWidth float64, err error) {
		if err != nil {
			done(nil, err)
			return
		}
		img := image.NewRGBA(src.Bounds())
		draw.Draw(img, img.Bounds(), src, src.Bounds().Min, draw.Src)
		k := 1.0
		if viewWidth > 0 {
			k = float64(img.Bounds().Dx()) / viewWidth
		}
		marked := winDrawMarks(img, marks, k)
		var out bytes.Buffer
		if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: 80}); err != nil {
			done(nil, err)
			return
		}
		done(map[string]any{
			"data":      base64.StdEncoding.EncodeToString(out.Bytes()),
			"width":     img.Bounds().Dx(),
			"height":    img.Bounds().Dy(),
			"viewWidth": viewWidth,
			"marked":    marked,
		}, nil)
	})
}

// recognize answers ocr: the text on screen, a box per line in viewport CSS
// pixels (as macOS answers it). Without a Chinese OCR language it fails with
// winOCRNoChinese (the hub then tries another reader) unless anyLang is set:
// then the lines read in the language there is come back.
func (t *winTab) recognize(anyLang bool, done func([]map[string]any, error)) {
	t.capture(func(img image.Image, viewWidth float64, err error) {
		if err != nil {
			done(nil, err)
			return
		}
		k := 1.0
		if viewWidth > 0 {
			k = float64(img.Bounds().Dx()) / viewWidth
		}
		go func() {
			lines, _, err := winOCR.recognize(img)
			if errors.Is(err, errOCRNoChinese) && anyLang {
				err = nil
			}
			if err != nil {
				if errors.Is(err, errOCRNoChinese) {
					err = errors.New(winOCRNoChinese)
				}
				done(nil, err)
				return
			}
			boxes := make([]map[string]any, 0, len(lines))
			for _, l := range lines {
				boxes = append(boxes, map[string]any{"text": l.Text, "x": l.X / k, "y": l.Y / k, "w": l.W / k, "h": l.H / k, "confidence": 0.9})
			}
			done(boxes, nil)
		}()
	})
}

// winInput runs the input ops of winAgent on a ready tab.
func (t *winTab) input(req int64, op, payload string) {
	var args struct {
		X, Y  float64
		Human bool
		Text  string
		Key   string
		Paths []string
		On    bool
		Delay float64
		Dy    float64
		Up    bool
		Marks []winMark
		Any   bool
		Whole bool
		// pointer: down / move / up
		Phase string
		// drag
		From, To   struct{ X, Y float64 }
		Steps      int
		DurationMs float64
	}
	if payload != "" {
		if err := json.Unmarshal([]byte(payload), &args); err != nil {
			browserAgents.Reply(req, winReplyFail("bad payload"))
			return
		}
	}
	method := "native"
	if args.Human {
		method = "human"
	}
	sent := func() { browserAgents.Reply(req, winReplyOK(map[string]any{"method": method})) }
	blocked := ""
	switch op {
	case "click":
		blocked = t.clickAt(args.X, args.Y, args.Human, sent)
	case "hover":
		blocked = t.hoverAt(args.X, args.Y, args.Human, sent)
	case "drag":
		blocked = t.dragFrom(args.From.X, args.From.Y, args.To.X, args.To.Y, args.Steps, args.DurationMs/1000, args.Human, sent)
	case "type":
		if args.Whole {
			// Long or machine text the page did not take as a paste:
			// committed in one go, as an input method commits.
			if blocked = t.inputBlocked(); blocked == "" {
				t.noteInjected()
				t.cdp("Input.insertText", map[string]any{"text": args.Text}, nil)
				browserAgents.Reply(req, winReplyOK(map[string]any{"method": "insert"}))
			}
			break
		}
		blocked = t.typeText(args.Text, args.Human, sent)
	case "key":
		if blocked = t.pressKey(args.Key); blocked == "" {
			sent()
		}
	case "wheel":
		blocked = t.wheelBy(args.Dy, args.Up, sent)
	case "pointer":
		// One step of a remote press-and-drag (§27): the page follows live.
		if blocked = t.inputBlocked(); blocked == "" {
			switch args.Phase {
			case "down":
				t.mouse("mousePressed", args.X, args.Y, "left", 1, 1)
			case "up":
				t.mouse("mouseReleased", args.X, args.Y, "left", 0, 1)
			default:
				t.mouse("mouseMoved", args.X, args.Y, "left", 1, 0)
			}
			sent()
		}
	case "focus":
		if blocked = t.lendFocus(args.On, args.Delay); blocked == "" {
			browserAgents.Reply(req, winReplyOK(map[string]any{}))
		}
	case "files":
		t.setFiles(args.Paths)
		browserAgents.Reply(req, winReplyOK(map[string]any{"pending": len(args.Paths)}))
	case "chooser":
		if t.answerRemoteChooser(args.Paths) {
			browserAgents.Reply(req, winReplyOK(map[string]any{"files": len(args.Paths)}))
		} else {
			browserAgents.Reply(req, winReplyFail("remote/no-chooser：网页现在没有在要文件"))
		}
	case "snapshot":
		t.snapshotMarked(args.Marks, func(v map[string]any, err error) {
			if err != nil {
				browserAgents.Reply(req, winReplyFail("截图失败（标签可能不在屏幕上）："+err.Error()))
				return
			}
			browserAgents.Reply(req, winReplyOK(v))
		})
	case "ocr":
		t.recognize(args.Any, func(boxes []map[string]any, err error) {
			if err != nil {
				browserAgents.Reply(req, winReplyFail(err.Error()))
				return
			}
			browserAgents.Reply(req, winReplyOK(boxes))
		})
	default:
		blocked = "unknown-op"
	}
	if blocked != "" {
		browserAgents.Reply(req, winReplyFail(blocked))
	}
}

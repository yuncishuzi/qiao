//go:build windows

package app

// The agent at work in a Windows Browser tab, as on macOS: its drawn
// pointer over the page (a layered, click-through popup owned by the harness
// window, like the dim), the take-over by the user (the toolbar button, or a
// click or a key in the page while the agent works) and the hand-back. The
// glowing frame is drawn by the page around the viewport (dsh-qiao-browser,
// data-agent).

import (
	"encoding/json"
	"image"
	"log"
	"time"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows"
)

var (
	winPointerClass      *uint16
	winPointerRegistered bool
)

func winPointerWindowClass() *uint16 {
	if winPointerRegistered {
		return winPointerClass
	}
	name, _ := windows.UTF16PtrFromString("QiaoBrowserPointer")
	def := windows.NewLazySystemDLL("user32.dll").NewProc("DefWindowProcW")
	if def.Find() != nil {
		return nil
	}
	wc := w32.WNDCLASSEX{WndProc: def.Addr(), Instance: w32.GetModuleHandle(""), ClassName: name}
	wc.Size = uint32(unsafe.Sizeof(wc))
	if w32.RegisterClassEx(&wc) == 0 {
		const errorClassAlreadyExists = 1410
		if err := windows.GetLastError(); err != windows.Errno(errorClassAlreadyExists) {
			log.Printf("browser: register pointer window class: %v", err)
			return nil
		}
	}
	winPointerClass = name
	winPointerRegistered = true
	return winPointerClass
}

// paintPointer puts img (premultiplied RGBA) into the pointer window.
func (t *winTab) paintPointer(img *image.RGBA) {
	if t.pointerWnd == 0 {
		return
	}
	w, h := img.Bounds().Dx(), img.Bounds().Dy()
	screen := w32.GetDC(0)
	defer w32.ReleaseDC(0, screen)
	mem := w32.CreateCompatibleDC(screen)
	defer w32.DeleteDC(mem)
	var bmi w32.BITMAPINFO
	bmi.BmiHeader.BiSize = uint32(unsafe.Sizeof(bmi.BmiHeader))
	bmi.BmiHeader.BiWidth = int32(w)
	bmi.BmiHeader.BiHeight = -int32(h) // top-down
	bmi.BmiHeader.BiPlanes = 1
	bmi.BmiHeader.BiBitCount = 32
	var bits unsafe.Pointer
	bmp := w32.CreateDIBSection(mem, &bmi, 0, &bits, 0, 0)
	if bmp == 0 || bits == nil {
		return
	}
	defer w32.DeleteObject(w32.HGDIOBJ(bmp))
	old := w32.SelectObject(mem, w32.HGDIOBJ(bmp))
	defer w32.SelectObject(mem, old)
	dst := unsafe.Slice((*byte)(bits), w*h*4)
	for i := 0; i < w*h; i++ {
		// RGBA → BGRA, both premultiplied.
		dst[i*4+0] = img.Pix[i*4+2]
		dst[i*4+1] = img.Pix[i*4+1]
		dst[i*4+2] = img.Pix[i*4+0]
		dst[i*4+3] = img.Pix[i*4+3]
	}
	size := w32.SIZE{CX: int32(w), CY: int32(h)}
	src := w32.POINT{}
	blend := w32.BLENDFUNCTION{BlendOp: 0, SourceConstantAlpha: 255, AlphaFormat: 1}             // AC_SRC_OVER, AC_SRC_ALPHA
	w32.UpdateLayeredWindow(w32.HWND(t.pointerWnd), screen, nil, &size, mem, &src, 0, &blend, 2) // ULW_ALPHA
}

// pointerScale is the pointer's physical pixels per CSS pixel of the tab's
// page (the agent's coordinates), not of the harness page: they differ when
// the main window is zoomed (界面大小, uizoom.go).
func (t *winTab) pointerScale() float64 {
	return browserPointerScale(t.scale, t.zoom)
}

// pageSize is the tab page's viewport in its own CSS pixels.
func (t *winTab) pageSize() (float64, float64) {
	return browserPageSize(t.w, t.h, t.zoom)
}

// showPointer puts the pointer's tip at x, y (CSS pixels from the view's
// top-left) while the agent works and the tab is on screen; it hides it
// otherwise. The pointer is clipped to the tab, as the macOS one is a
// subview of the page.
func (t *winTab) showPointer(x, y float64) {
	if t.closed {
		return
	}
	host := w32.HWND(t.host)
	if !t.agentActive || t.takenOver || !t.shown || !w32.IsWindowVisible(host) {
		t.hidePointer()
		return
	}
	scale := t.pointerScale()
	if t.pointerWnd == 0 {
		class := winPointerWindowClass()
		if class == nil {
			return
		}
		wnd := w32.CreateWindowEx(w32.WS_EX_LAYERED|w32.WS_EX_TRANSPARENT|w32.WS_EX_NOACTIVATE|w32.WS_EX_TOOLWINDOW, class, nil,
			w32.WS_POPUP, 0, 0, 1, 1, w32.HWND(t.parent), 0, w32.GetModuleHandle(""), nil)
		if wnd == 0 {
			log.Printf("browser %s: create pointer window: %v", t.id, windows.GetLastError())
			return
		}
		t.pointerWnd = uintptr(wnd)
	}
	if t.pointerDrawn != scale {
		t.pointerDrawn = scale
		t.paintPointer(winPointerImage(scale, -1))
	}
	size := int(float64(winPointerCSS)*scale + 0.5)
	tab := w32.GetWindowRect(host)
	left := int(tab.Left) + int(x*scale+0.5) - size/2
	top := int(tab.Top) + int(y*scale+0.5) - size/2
	// Clip to the tab: the part of the square inside the tab's window.
	rgn, _, _ := winCreateRectRgn.Call(uintptr(int(tab.Left)-left), uintptr(int(tab.Top)-top), uintptr(int(tab.Right)-left), uintptr(int(tab.Bottom)-top))
	winSetWindowRgn.Call(t.pointerWnd, rgn, 1)
	w32.SetWindowPos(w32.HWND(t.pointerWnd), 0, left, top, size, size, w32.SWP_NOACTIVATE|w32.SWP_SHOWWINDOW|w32.SWP_NOZORDER)
}

func (t *winTab) hidePointer() {
	if t.pointerWnd != 0 {
		w32.ShowWindow(w32.HWND(t.pointerWnd), w32.SW_HIDE)
	}
}

// pulse plays the click ripple around the pointer's tip.
func (t *winTab) pulse() {
	if t.pointerWnd == 0 {
		return
	}
	scale := t.pointerScale()
	const frames = 10
	for i := 0; i <= frames; i++ {
		p := float64(i) / frames
		winAfter(0.45*p, func() {
			if t.closed || t.pointerDrawn != scale {
				return
			}
			if p >= 1 {
				t.paintPointer(winPointerImage(scale, -1))
				return
			}
			// Ease out, as the macOS ripple.
			t.paintPointer(winPointerImage(scale, 1-(1-p)*(1-p)))
		})
	}
}

// setAgentActive: the agent started or went quiet. The page draws the glow
// (data-agent); here the pointer and the take-over watch follow.
func (t *winTab) setAgentActive(on bool) {
	if t.agentActive == on {
		return
	}
	t.agentActive = on
	// Off its tab, the page stays visible in the parking window while the
	// agent works on it, and is put away once the agent is quiet.
	if !t.shown {
		if on && !t.takenOver || t.remoteBy != "" {
			t.park()
		} else if t.parked {
			t.unpark()
			t.place()
		}
	}
	t.interceptChoosers()
	if on {
		t.agentSince = time.Now().UnixMilli()
		t.watchTouch()
		if t.hasPointer {
			t.showPointer(t.pointerX, t.pointerY)
		}
	} else {
		t.hidePointer()
	}
	t.syncAway()
	t.emit(nil)
}

// takeOverByUser: the user takes the tab over (toolbar button, or a click
// or a key in the page while the agent works). The agent's actions wait
// until the user hands it back.
func (t *winTab) takeOverByUser() {
	if t.takenOver && t.remoteBy == "" {
		return
	}
	// Taken here: a remote hold, if any, ends (the user at the computer wins),
	// and a chooser that waited for it is cancelled.
	t.remoteBy = ""
	t.answerRemoteChooser(nil)
	t.remoteSize(0, 0)
	t.takenOver = true
	t.interceptChoosers()
	t.hidePointer()
	w32.SetFocus(w32.HWND(t.host))
	if t.view != nil {
		t.logErr("focus", t.view.Focus())
	}
	t.syncAway()
	t.emit(nil)
}

// holdRemote: a paired device takes the tab over from afar (§27). The
// agent's actions are refused as under the user's own hand; the keyboard
// focus stays where it is; off its tab the page parks so it keeps rendering
// for the device's snapshots and takes its virtual input.
func (t *winTab) holdRemote(device string) {
	if device == "" {
		device = "?"
	}
	if !t.takenOver {
		t.takenOver = true
		t.hidePointer()
	}
	t.remoteBy = device
	// Choosers now wait for the device's pick (answerRemoteChooser).
	t.interceptChoosers()
	if !t.shown {
		t.park()
	}
	t.syncAway()
	t.emit(nil)
}

func (t *winTab) handBack() {
	if !t.takenOver {
		return
	}
	t.takenOver = false
	wasRemote := t.remoteBy != ""
	t.remoteBy = ""
	t.answerRemoteChooser(nil)
	t.remoteSize(0, 0)
	if wasRemote && !t.shown && !t.agentActive && t.parked {
		t.unpark()
		t.place()
	}
	t.interceptChoosers()
	t.agentSince = time.Now().UnixMilli()
	if t.agentActive {
		t.watchTouch()
		if t.hasPointer {
			t.showPointer(t.pointerX, t.pointerY)
		}
	}
	t.syncAway()
	t.emit(nil)
}

// watchTouch checks every 400 ms while the agent works whether the user
// pressed a mouse button or a key in the page (winTouchJS notes it in the
// agent's world), and has the page ask them whether to take over when they
// did. A parked
// page is not asked: nobody can reach it.
func (t *winTab) watchTouch() {
	if t.watching {
		return
	}
	t.watching = true
	var tick func()
	tick = func() {
		if t.closed || !t.agentActive || t.takenOver || t.view == nil {
			t.watching = false
			return
		}
		// Nobody can press anything in a parked page (off screen).
		if t.parked {
			winAfter(0.4, tick)
			return
		}
		t.world(func(ctx int64, err error) {
			if err != nil || t.view == nil {
				winAfter(0.4, tick)
				return
			}
			err = t.view.CallDevTools("Runtime.evaluate", cdpEvalParams("return globalThis.__qiaoTouch || 0", ctx), func(result string, err error) {
				if err == nil {
					var reply struct {
						Value int64 `json:"value"`
					}
					// Not a take-over any more (2026-12-07): the page asks the user
					// whether to take over (TakeoverAsk in dsh-qiao-browser), once
					// per touch. The press itself already reached the page: WebView2
					// tells only afterwards.
					if json.Unmarshal([]byte(cdpEvalReply(result)), &reply) == nil &&
						t.agentActive && !t.takenOver && reply.Value > t.askedTouch && winTouchedByUser(reply.Value, t.agentSince, t.injectedAt, t.pressInFlight()) {
						t.askedTouch = reply.Value
						t.emit(map[string]any{"askTakeover": true})
					}
				} else if cdpContextGone(err) && t.ctx == ctx {
					t.ctx = 0
				}
				winAfter(0.4, tick)
			})
			if err != nil {
				winAfter(0.4, tick)
			}
		})
	}
	winAfter(0.4, tick)
}

// noteInjected marks the agent's own press or key, so the touch watch does
// not take it for the user's.
func (t *winTab) noteInjected() {
	t.injectedAt = time.Now().UnixMilli()
}

// injectPress sends one of the agent's own presses or key-downs, the events
// the page notes as a touch (winTouchJS). Chromium replies once the page has
// handled the event, so until then a touch the page notes may be this one;
// the reply marks it again, at the time the page was done with it.
func (t *winTab) injectPress(method string, params any) {
	t.noteInjected()
	t.injecting++
	t.injectSent = time.Now()
	gen := t.injectGen
	t.cdp(method, params, func(string, error) {
		if gen == t.injectGen && t.injecting > 0 {
			t.injecting--
		}
		t.noteInjected()
	})
}

// dropPressesInFlight: the page's process went, and with it every press on
// its way, so the touch watch need not wait the stale time out.
func (t *winTab) dropPressesInFlight() {
	t.injecting = 0
	t.injectGen++
}

// pressInFlight: one of the agent's presses is on its way to the page.
func (t *winTab) pressInFlight() bool {
	return t.injecting > 0 && time.Since(t.injectSent) < winInjectStale
}

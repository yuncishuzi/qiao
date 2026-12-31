//go:build windows

package app

// Background pages on Windows, as on macOS: a page the agent works on while
// nobody looks at it (a scheduled run, a session not on screen, a tab that
// left the screen mid-task) lives in the parking window, a top-level window
// far off screen that is never shown to the user. The tab's window moves
// there (SetParent) and back when its tab shows again; the WebView2
// controller stays in the tab's window throughout. The tabs' browser runs
// without native occlusion tracking (winBrowserArgs), so a page there stays
// visible to the site: timers, animation frames and visibilityState carry on
// as on screen, which a page in a hidden window would give away.

import (
	"log"
	"unsafe"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows"
)

// winBrowserArgs: Chromium marks windows it thinks are covered or off
// screen as hidden to their pages; the parking window would be one.
const winBrowserArgs = "--disable-features=CalculateNativeWinOcclusion"

var (
	winParkingWnd   uintptr
	winSetParent    = windows.NewLazySystemDLL("user32.dll").NewProc("SetParent")
	winParkedWidth  = 1000.0 // CSS pixels, for a tab too small to work in
	winParkedHeight = 800.0
)

// winParking is the parking window, made on first use: titled, off screen,
// shown without activation, out of the taskbar and Alt+Tab.
func winParking() uintptr {
	if winParkingWnd != 0 {
		return winParkingWnd
	}
	name, _ := windows.UTF16PtrFromString("QiaoBrowserParking")
	def := windows.NewLazySystemDLL("user32.dll").NewProc("DefWindowProcW")
	if def.Find() != nil {
		return 0
	}
	wc := w32.WNDCLASSEX{WndProc: def.Addr(), Instance: w32.GetModuleHandle(""), ClassName: name}
	wc.Size = uint32(unsafe.Sizeof(wc))
	if w32.RegisterClassEx(&wc) == 0 {
		const errorClassAlreadyExists = 1410
		if err := windows.GetLastError(); err != windows.Errno(errorClassAlreadyExists) {
			log.Printf("browser: register parking window class: %v", err)
			return 0
		}
	}
	title, _ := windows.UTF16PtrFromString("Qiao")
	wnd := w32.CreateWindowEx(w32.WS_EX_TOOLWINDOW|w32.WS_EX_NOACTIVATE, name, title,
		w32.WS_OVERLAPPED|w32.WS_CAPTION|w32.WS_CLIPCHILDREN, -20000, -20000, 2400, 1800, 0, 0, w32.GetModuleHandle(""), nil)
	if wnd == 0 {
		log.Printf("browser: create parking window: %v", windows.GetLastError())
		return 0
	}
	w32.ShowWindow(wnd, w32.SW_SHOWNOACTIVATE)
	winParkingWnd = uintptr(wnd)
	return winParkingWnd
}

// park moves the tab's window into the parking window and keeps its page
// visible there, at the tab's size (or a working size when the tab was
// small or never shown).
func (t *winTab) park() {
	if t.closed {
		return
	}
	lot := winParking()
	if lot == 0 {
		return
	}
	if !t.parked {
		// t.w, t.h are harness CSS pixels (placeParked scales them like the
		// tab's own place); these sizes are the page's own CSS pixels.
		if t.remoteSized {
			t.w, t.h = t.harnessSize(t.remoteW, t.remoteH)
		} else if t.w < 320 || t.h < 320 {
			t.w, t.h = t.harnessSize(winParkedWidth, winParkedHeight)
		}
		w32.ShowWindow(w32.HWND(t.host), w32.SW_HIDE)
		winSetParent.Call(t.host, lot)
		t.parked = true
		t.hidePointer()
		t.hideDim()
	}
	t.placeParked()
}

// placeParked sizes the parked window and its view, visible.
func (t *winTab) placeParked() {
	if t.scale <= 0 {
		t.scale = 1
	}
	r := cssToPx(0, 0, t.w, t.h, t.scale)
	winSetWindowRgn.Call(t.host, 0, 1)
	w32.SetWindowPos(w32.HWND(t.host), 0, 0, 0, int(r.W), int(r.H), w32.SWP_NOACTIVATE|w32.SWP_NOZORDER|w32.SWP_SHOWWINDOW)
	if t.view != nil {
		t.logErr("bounds", t.view.SetBounds(0, 0, r.W, r.H))
		t.awayHid = false
		t.logErr("show", t.view.SetVisible(true))
		t.logErr("moved", t.view.ParentMoved())
	}
}

// unpark brings the tab's window back into the harness window, hidden; the
// next place puts it where its tab is.
func (t *winTab) unpark() {
	if !t.parked {
		return
	}
	w32.ShowWindow(w32.HWND(t.host), w32.SW_HIDE)
	winSetParent.Call(t.host, t.parent)
	t.parked = false
}

// offTab: the tab left the screen (another tab, the sidebar closed, another
// session). The page keeps working in the parking window while the agent
// works on it; otherwise it hides as before.
func (t *winTab) offTab() {
	if t.agentActive && !t.takenOver || t.remoteBy != "" {
		t.park()
		return
	}
	t.unpark()
	t.place()
}

// winBackground makes a page with no tab for an agent whose session is not
// on screen, straight into the parking window at w×h CSS pixels. When the
// session's tab appears, rekey hands the page to it.
func winBackground(win application.Window, hwnd uintptr, id, url, profile string, w, h float64) {
	if winFind(hwnd, id) != nil {
		return
	}
	t := winNewTab(win, hwnd, id, url, profile)
	if t == nil {
		return
	}
	t.w, t.h = w, h
	if dpi := uint32(w32.GetDpiForWindow(w32.HWND(hwnd))); dpi != 0 {
		t.dpi = dpi
		t.scale = float64(dpi) / 96
	}
	// That scale has no main-window zoom in it.
	t.zoom = 1
	t.park()
}

// winRekey hands page from to the tab named to. The tab's own show can get
// here first (Wails handles each page message on its own goroutine): the
// tab then has an empty view of its own; the background page wins and takes
// its place.
func winRekey(hwnd uintptr, from, to string) {
	t := winFind(hwnd, from)
	if t == nil {
		return
	}
	made := winFind(hwnd, to)
	if made != nil {
		t.x, t.y, t.w, t.h = made.x, made.y, made.w, made.h
		t.scale, t.dpi, t.zoom = made.scale, made.dpi, made.zoom
		t.shown, t.covered = made.shown, made.covered
		t.holes, t.clipSeq = made.holes, made.clipSeq
		t.clipDim, t.clipR, t.clipG, t.clipB, t.clipA = made.clipDim, made.clipR, made.clipG, made.clipB, made.clipA
		made.destroy()
	}
	delete(winTabs[hwnd], t.id)
	t.id = to
	if winTabs[hwnd] == nil {
		winTabs[hwnd] = map[string]*winTab{}
	}
	winTabs[hwnd][to] = t
	if t.shown {
		t.place()
	}
	t.emit(nil)
}

// remoteSize is the holding device's page size (§27): off its tab the page
// lays out at w×h CSS pixels; on its tab the sidebar's size wins until it
// parks. 0×0 puts the tab's own size back (the hold ended).
func (t *winTab) remoteSize(w, h float64) {
	if w < 1 || h < 1 {
		if !t.remoteSized {
			return
		}
		t.remoteSized = false
		if t.remoteAway {
			// Back on its tab where the sidebar has it now.
			t.remoteAway = false
			t.x, t.y, t.w, t.h = t.tabX, t.tabY, t.tabW, t.tabH
			t.unpark()
			t.place()
			t.emit(nil)
			return
		}
		if !t.shown {
			t.w, t.h = t.ownW, t.ownH
			if t.parked {
				t.placeParked()
			}
		}
		return
	}
	if !t.remoteSized {
		t.ownW, t.ownH = t.w, t.h
		t.remoteSized = true
	}
	t.remoteW, t.remoteH = w, h
	if t.shown && !t.remoteAway {
		// The device's size wins as soon as it is open, watching or holding
		// (user 12-11): off the sidebar into the parking window at that size,
		// rendering there; the sidebar says who has it.
		t.remoteAway = true
		t.tabX, t.tabY, t.tabW, t.tabH = t.x, t.y, t.w, t.h
		// The sidebar first gets the page's last picture (awayPicture),
		// which it shows blurred and still meanwhile.
		t.awayPicture(func() {
			if t.remoteAway && t.remoteSized && !t.closed {
				t.park()
				t.syncAway()
				t.emit(nil)
			}
		})
		return
	}
	if !t.shown || t.remoteAway && t.parked {
		t.w, t.h = t.harnessSize(w, h)
		if t.parked {
			t.placeParked()
		}
	}
}

// awayBy is who has the page at their size while it is off the sidebar,
// "" when it is not.
func (t *winTab) awayBy() string {
	if !t.remoteAway {
		return ""
	}
	if t.remoteSizeBy == "" {
		return "?"
	}
	return t.remoteSizeBy
}

// harnessSize turns a size in the tab page's CSS pixels into the harness CSS
// pixels t.w, t.h hold (the inverse of pageSize).
func (t *winTab) harnessSize(w, h float64) (float64, float64) {
	return browserHarnessSize(w, h, t.zoom)
}

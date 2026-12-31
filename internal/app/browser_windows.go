//go:build windows

package app

// The Browser tabs on Windows, first version: one WebView2 controller per
// tab (internal/webview2, copied from Wails), in a child window of the
// harness window laid over the tab's empty viewport, above the page's own
// WebView2. The Windows counterpart of browser_darwin.go:
//
//   - tabs open, show and hide, follow the viewport (also through window
//     resizes and DPI changes), navigate, go back and forward, reload, stop,
//     close and reset;
//   - address, title, history and load changes go back to the page as
//     window.__qiaoBrowserEmit(…) through Wails' ExecJS (dsh-qiao-browser
//     posts "wails:runtime:ready", so ExecJS runs on the harness page);
//   - target=_blank and window.open become new tabs, mail and phone links go
//     to the system, downloads to the system browser;
//   - a harness dialog or menu covering the tab gets a picture of the page
//     (freeze, through the DevTools protocol) before the view hides;
//   - the agent reads the tab's state, runs browser_agent.js in an isolated
//     world, and drives the page with a virtual mouse and keyboard, file
//     chooser and marked screenshots through the DevTools protocol
//     (browser_windows_input.go); screen text recognition (ocr) answers
//     "Windows 暂不支持…";
//   - profiles (browser_profiles.go): each tab's controller is made on the
//     WebView2 profile of its Qiao profile (winProfileName); switching a tab
//     makes its view again on the new profile and reloads the same address
//     (its back/forward history stays behind); deleting a profile moves its
//     tabs to the new default, then clears the profile's data.
//
//   - while the agent works: its drawn pointer, the take-over (toolbar button
//     or the user's own click or key in the page) and the hand-back
//     (browser_windows_agent.go); the glow is drawn by the page.
//
//   - background pages: a session's page with no tab on screen works in the
//     off-screen parking window and goes to its tab when the tab shows
//     (browser_windows_park.go).
//
// Not in this version: screen text recognition.
//
// Every WebView2 and window call runs on the UI thread: requests hop there
// with application.InvokeAsync, WebView2 and the window procedure call back
// there. The state below is touched on that thread only.

import (
	"errors"
	"log"
	"os"
	"strings"
	"time"
	"unsafe"

	"qiao/internal/webview2"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/w32"
	"golang.org/x/sys/windows"
)

func init() {
	browserNativeImpl = winBrowserNative{}
	browserWndProc = winBrowserWndProc
}

type winBrowserNative struct{}

func (winBrowserNative) evalHost(win application.Window, js string) {
	if win != nil {
		win.ExecJS(js)
	}
}

func (winBrowserNative) agent(win application.Window, view string, req int64, op, payload string) {
	hwnd := winHWND(win)
	if hwnd == 0 {
		browserAgents.Reply(req, winReplyFail("no-view"))
		return
	}
	application.InvokeAsync(func() { winAgent(hwnd, view, req, op, payload) })
}

func (winBrowserNative) command(win application.Window, req browserRequest) {
	if win != nil {
		nativeBrowser(win, req)
	}
}

func (winBrowserNative) profilesSupported() bool { return winProfilesSupported }

// dropProfile: profile was removed from the list (browser_profiles.go); its
// tabs move to fallback and its data goes.
func (winBrowserNative) dropProfile(profile, fallback string) {
	application.InvokeAsync(func() { winDropProfile(profile, fallback) })
}

func winHWND(win application.Window) uintptr {
	if win == nil {
		return 0
	}
	return uintptr(win.NativeWindow())
}

// nativeBrowser runs one Browser tab request on the window's tabs.
func nativeBrowser(win application.Window, req browserRequest) {
	hwnd := winHWND(win)
	if hwnd == 0 {
		return
	}
	switch req.Op {
	case browserOpShow, browserOpProfileSwitch, browserOpBackground:
		// The profile the tab opens: the one asked for when it still
		// exists, else the default (as on macOS). Read here, off the UI
		// thread: the list is a file.
		req.Profile = browserProfileStore.storeFor(req.Profile)
	}
	application.InvokeAsync(func() { winCommand(win, hwnd, req) })
}

// winTab is one Browser tab's page.
type winTab struct {
	id     string
	win    application.Window
	parent uintptr // the harness window
	host   uintptr // our child window, the controller's parent
	view   *webview2.View
	failed string
	closed bool
	// profile is the Qiao profile ID the view is made on.
	profile string
	// gen counts the tab's views: callbacks of a view the tab has replaced
	// (profileswitch) compare it and drop out.
	gen int
	// Run once the view exists (or failed).
	waiting []func()

	pendingURL string
	// Where the page last put the viewport (CSS pixels), the scale it was
	// placed at and the window's DPI then.
	x, y, w, h float64
	scale      float64
	// zoom is the main window's zoom inside scale (界面大小, uizoom.go;
	// 0 means 1): harness CSS pixels times it are the page's.
	zoom  float64
	dpi   uint32
	shown bool
	// covered: hidden for a harness dialog or menu (hide with Cover); the
	// view stays visible behind its hidden window.
	covered bool
	// awayHid: the view is hidden from its page because the harness window
	// is minimised or in the tray (syncAway); shown again when it is back.
	awayHid bool
	// dim: the dialog mask's colour over the view (winDimWindow; 0 until
	// first used): from freeze until the view's window hides or shows
	// again, or while clip asks for it.
	dim uintptr
	// The harness overlays over the tab (clip): cut out of the tab's window
	// (and the dim) with a window region; clipDim* is the dialog mask's
	// colour over the rest. clipSeq is the newest clip taken.
	holes   []browserHole
	clipDim bool
	clipR   uint8
	clipG   uint8
	clipB   uint8
	clipA   float64
	clipSeq int64

	loading     bool
	agentActive bool

	// The virtual mouse's last point (CSS pixels from the view's top-left),
	// files waiting for the page's next file chooser, and how many choosers
	// opened with none waiting (browser_windows_input.go).
	pointerX, pointerY float64
	hasPointer         bool
	pendingFiles       []string
	closedChoosers     int
	// The page's attached cross-origin frame targets (oldest first) and the
	// agent's world in each frame it ran in (browser_windows_frames.go).
	frameTargets []cdpFrameTarget
	frameCtx     map[string]int64
	intercepting bool // file choosers are intercepted (interceptChoosers)

	// The address the last navigation went to, and its error when it
	// failed (until the next one starts).
	lastURI   string
	loadError map[string]any

	// The agent's drawn pointer (a layered popup; 0 until first shown) and
	// the scale it was last painted at; the take-over and its watch
	// (browser_windows_agent.go): when the agent started, when it last
	// pressed something itself (ms since the epoch).
	pointerWnd   uintptr
	pointerDrawn float64
	// parked: the tab's window is in the parking window (browser_windows_park.go).
	parked    bool
	takenOver bool
	// remoteBy: a paired device holds the take-over (Bot spec §27), by
	// name; "" otherwise. Off its tab the page stays parked meanwhile.
	remoteBy string
	// remoteSized: the page lays out at the holding device's size off its
	// tab (§27, remote op size), remoteW×remoteH CSS pixels; ownW×ownH is
	// the tab's size from before, put back when the hold ends. On its tab
	// the sidebar's size wins.
	remoteSized      bool
	remoteW, remoteH float64
	ownW, ownH       float64
	// remoteAway: on its tab (shown), but parked at the holding device's
	// size (user 12-11: once a phone takes over, its size wins even with the
	// sidebar open). tabX/Y/W/H: the tab's place meanwhile (harness CSS
	// pixels), where the page goes back when the hold ends.
	remoteAway             bool
	tabX, tabY, tabW, tabH float64
	// remoteSizeBy: the device whose size the page has (watching or holding).
	remoteSizeBy string
	// remoteChooser: the page's file chooser waiting for the remote device's
	// pick (§27); nil when none waits.
	remoteChooser *winRemoteChooser
	watching      bool
	agentSince    int64
	injectedAt    int64
	// askedTouch: the user's last touch the page already asked about (watchTouch).
	askedTouch int64
	// injecting: the agent's presses and keys sent and not yet handled by
	// the page (injectSent: when the last one went).
	injecting  int
	injectSent time.Time
	// injectGen: bumped when the page's process goes, so a late reply for
	// a press it never handled does not count down a later one.
	injectGen int

	// The agent's isolated world in the current document (0: none yet).
	ctx        int64
	ctxBusy    bool
	ctxWaiting []func(int64, error)
}

// winCertHosts are the sites whose certificate errors the user (or the
// agent) chose to open the page past, for this run of Qiao.
var winCertHosts = map[string]bool{}

// winTabs: harness window → tab id → tab.
var winTabs = map[uintptr]map[string]*winTab{}

// winAwayState: harness window → whether it is minimised or hidden
// (winBrowserWndProc).
var winAwayState = map[uintptr]winHarnessAway{}

func winFind(hwnd uintptr, id string) *winTab {
	return winTabs[hwnd][id]
}

func winCommand(win application.Window, hwnd uintptr, req browserRequest) {
	if req.Op == browserOpReset {
		for _, t := range winTabs[hwnd] {
			t.destroy()
		}
		return
	}
	t := winFind(hwnd, req.ID)
	switch req.Op {
	case browserOpShow:
		fresh := t == nil
		if fresh {
			t = winNewTab(win, hwnd, req.ID, req.URL, req.Profile)
			if t == nil {
				return
			}
		}
		t.dpi = uint32(w32.GetDpiForWindow(w32.HWND(hwnd)))
		t.scale = browserScale(req.DPR, t.dpi)
		// The zoom the host applied, which that devicePixelRatio includes
		// (uizoom.go); the page shows again once it changes.
		t.zoom = currentUIZoom()
		if t.remoteAway {
			// A device holds it at its own size: the tab only notes where it is.
			t.tabX, t.tabY, t.tabW, t.tabH = req.X, req.Y, req.W, req.H
			t.shown = true
			t.takeClip(req)
			return
		}
		t.x, t.y, t.w, t.h = req.X, req.Y, req.W, req.H
		t.shown = true
		t.covered = false
		t.takeClip(req)
		t.place()
		if fresh {
			t.emit(nil)
		}
		return
	case browserOpRekey:
		winRekey(hwnd, req.ID, req.Name)
		return
	case browserOpBackground:
		winBackground(win, hwnd, req.ID, req.URL, req.Profile, req.W, req.H)
		return
	}
	if t == nil {
		return
	}
	switch req.Op {
	case browserOpHide:
		t.shown = false
		if t.remoteAway {
			// Already parked: it just is no longer on a tab.
			t.remoteAway = false
			t.emit(nil)
		}
		t.covered = req.Cover
		if req.Cover {
			t.place()
		} else {
			t.offTab()
		}
	case browserOpLoad:
		if t.view == nil {
			t.pendingURL = req.URL
			return
		}
		t.logErr("navigate", t.view.Navigate(req.URL))
	case browserOpBack:
		if t.view != nil {
			t.logErr("back", t.view.GoBack())
		}
	case browserOpForward:
		if t.view != nil {
			t.logErr("forward", t.view.GoForward())
		}
	case browserOpReload:
		if t.view != nil {
			t.logErr("reload", t.view.Reload())
		}
	case browserOpStop:
		if t.view != nil {
			t.logErr("stop", t.view.Stop())
		}
	case browserOpClip:
		t.takeClip(req)
		t.applyClip()
	case browserOpFreeze:
		if r, g, b, a, ok := browserDim(req.Dim); ok {
			t.showDim(r, g, b, a)
		}
		t.freeze()
	case browserOpAgentOn, browserOpAgentOff:
		t.setAgentActive(req.Op == browserOpAgentOn)
	case browserOpTakeOver:
		t.takeOverByUser()
	case browserOpRemoteHold:
		t.holdRemote(req.Name)
	case browserOpRemoteZoom:
		// Not on Windows yet (taps would need the zoom too): the phone only
		// scales its picture there.
	case browserOpRemoteSize:
		if req.Name != "" {
			t.remoteSizeBy = req.Name
		}
		t.remoteSize(req.W, req.H)
	case browserOpCertAllow:
		// Trusted for this run only, by host (as a browser's "proceed").
		winCertHosts[hostOf(req.URL)] = true
		if t.view == nil {
			t.pendingURL = req.URL
			return
		}
		t.logErr("navigate", t.view.Navigate(req.URL))
	case browserOpHandBack:
		t.handBack()
	case browserOpProfileSwitch:
		t.switchProfile(req.Profile)
	case browserOpClose:
		t.destroy()
	}
}

// freeze answers the page's "freeze" (a harness dialog or menu is about to
// cover the tab) with a picture of the visible page, as macOS does: the tab
// draws it in the viewport, then asks to hide the view (browserOpHide keeps
// the last bounds, the next show puts the view back). An empty snapshot (no
// view yet, capture failed) makes the tab hide the view at once; a picture
// that comes after the tab gave up waiting is ignored there.
func (t *winTab) freeze() {
	if t.view == nil {
		t.emit(map[string]any{"snapshot": ""})
		return
	}
	err := t.view.CallDevTools("Page.captureScreenshot", cdpFreezeParams, func(result string, err error) {
		if t.closed {
			return
		}
		snapshot := ""
		if err != nil {
			t.logErr("freeze", err)
		} else {
			snapshot = cdpFreezeSnapshot(result)
		}
		t.emit(map[string]any{"snapshot": snapshot})
	})
	if err != nil {
		t.logErr("freeze", err)
		t.emit(map[string]any{"snapshot": ""})
	}
}

// awayPicture sends the page's picture as {awayPicture: url} ("" when it
// fails), then runs next.
func (t *winTab) awayPicture(next func()) {
	if t.view == nil {
		t.emit(map[string]any{"awayPicture": ""})
		next()
		return
	}
	err := t.view.CallDevTools("Page.captureScreenshot", cdpFreezeParams, func(result string, err error) {
		if t.closed {
			return
		}
		picture := ""
		if err != nil {
			t.logErr("away picture", err)
		} else {
			picture = cdpFreezeSnapshot(result)
		}
		t.emit(map[string]any{"awayPicture": picture})
		next()
	})
	if err != nil {
		t.logErr("away picture", err)
		t.emit(map[string]any{"awayPicture": ""})
		next()
	}
}

func (t *winTab) logErr(what string, err error) {
	if err != nil {
		log.Printf("browser %s: %s: %v", t.id, what, err)
	}
}

// The child window class hosting a tab's controller: a plain window
// (DefWindowProc) we can place and order among the harness window's
// children.
var (
	winHostClass      *uint16
	winHostRegistered bool
)

func winHostWindowClass() *uint16 {
	if winHostRegistered {
		return winHostClass
	}
	name, _ := windows.UTF16PtrFromString("QiaoBrowserTab")
	def := windows.NewLazySystemDLL("user32.dll").NewProc("DefWindowProcW")
	if def.Find() != nil {
		return nil
	}
	wc := w32.WNDCLASSEX{
		WndProc:  def.Addr(),
		Instance: w32.GetModuleHandle(""),
		Cursor:   w32.LoadCursorWithResourceID(0, uint16(w32.IDC_ARROW)),
		// White under the view, as a browser is before a page paints: with no
		// brush the window stays see-through, and over Qiao's acrylic window
		// that shows the backdrop while a page loads (seen on Windows on ARM).
		Background: w32.HBRUSH(w32.GetStockObject(w32.WHITE_BRUSH)),
		ClassName:  name,
	}
	wc.Size = uint32(unsafe.Sizeof(wc))
	if w32.RegisterClassEx(&wc) == 0 {
		const errorClassAlreadyExists = 1410
		if err := windows.GetLastError(); err != windows.Errno(errorClassAlreadyExists) {
			log.Printf("browser: register window class: %v", err)
			return nil
		}
	}
	winHostClass = name
	winHostRegistered = true
	return winHostClass
}

func winNewTab(win application.Window, hwnd uintptr, id, url, profile string) *winTab {
	class := winHostWindowClass()
	if class == nil {
		return nil
	}
	host := w32.CreateWindowEx(0, class, nil,
		w32.WS_CHILD|w32.WS_CLIPSIBLINGS|w32.WS_CLIPCHILDREN,
		0, 0, 1, 1, w32.HWND(hwnd), 0, w32.GetModuleHandle(""), nil)
	if host == 0 {
		log.Printf("browser %s: create window: %v", id, windows.GetLastError())
		return nil
	}
	t := &winTab{id: id, win: win, parent: hwnd, host: uintptr(host), pendingURL: url, scale: 1, profile: profile}
	if winTabs[hwnd] == nil {
		winTabs[hwnd] = map[string]*winTab{}
	}
	winTabs[hwnd][id] = t
	t.makeView()
	return t
}

// makeView starts making the tab's view on its profile.
func (t *winTab) makeView() {
	gen := t.gen
	profile := winViewProfile(t.profile)
	winWithEnv(func(env *webview2.Env, err error) {
		if t.closed || t.gen != gen {
			return
		}
		if err == nil {
			err = env.NewView(t.host, profile, func(v *webview2.View, err error) {
				if t.gen != gen {
					if v != nil {
						v.Close()
					}
					return
				}
				t.ready(v, err)
			})
		}
		if err != nil {
			t.fail(err)
		}
	})
}

// switchProfile moves the tab to Qiao profile to. WebView2 cannot move a
// view to another profile, so the tab gets a new view there, in the same
// place, loading the address it was on: the page reloads with that
// profile's sign-ins, and its back/forward history starts over.
func (t *winTab) switchProfile(to string) {
	if t.closed {
		return
	}
	url := t.pendingURL
	if t.view != nil {
		url = t.view.Source()
	}
	rebuild, reload := winSwitchPlan(t.profile, to, url)
	// Not the URL: it may carry a query string with credentials.
	log.Printf("browser %s: switch profile %s → %s (WebView2 %s), new view=%v, reload=%v",
		t.id, t.profile, to, winViewProfile(to), rebuild, reload != "")
	if !rebuild {
		t.profile = to
		t.emit(nil)
		return
	}
	t.gen++
	if t.view != nil {
		t.view.Close()
		t.view = nil
	}
	t.profile = to
	t.failed = ""
	t.loading = false
	t.pendingURL = reload
	// The agent's world belonged to the old view's document. A world being
	// made there is dropped (world checks gen); who waited for it hears so.
	t.ctx = 0
	t.ctxBusy = false
	waiting := t.ctxWaiting
	t.ctxWaiting = nil
	for _, fn := range waiting {
		fn(0, errProfileSwitched)
	}
	t.makeView()
	t.emit(nil)
}

var errProfileSwitched = errors.New("这个标签刚换了 profile，页面正在重新加载：等它加载完再试")

// winDropProfile: profile is gone from the list. Its tabs move to fallback
// (the new default), then everything it stored is cleared, so deleting a
// profile signs it out everywhere and leaves nothing behind on disk but an
// empty profile folder. The clearing needs a view on that profile: a
// throwaway one in a hidden window, whether or not a tab used it.
func winDropProfile(profile, fallback string) {
	for _, tabs := range winTabs {
		on := map[string]string{}
		for id, t := range tabs {
			on[id] = t.profile
		}
		for _, id := range winProfileMoves(on, profile, fallback) {
			tabs[id].switchProfile(fallback)
		}
	}
	name, err := winProfileName(profile)
	if err != nil || strings.EqualFold(name, winDefaultProfile) {
		return
	}
	class := winHostWindowClass()
	if class == nil {
		return
	}
	host := w32.CreateWindowEx(0, class, nil, w32.WS_POPUP, 0, 0, 1, 1, 0, 0, w32.GetModuleHandle(""), nil)
	if host == 0 {
		log.Printf("browser: clear profile %s: create window: %v", profile, windows.GetLastError())
		return
	}
	finish := func(err error) {
		if err != nil {
			log.Printf("browser: clear profile %s: %v", profile, err)
		}
		w32.DestroyWindow(host)
	}
	winWithEnv(func(env *webview2.Env, err error) {
		if err == nil {
			err = env.NewView(uintptr(host), name, func(v *webview2.View, err error) {
				if err != nil {
					finish(err)
					return
				}
				err = v.ClearProfileData(func(err error) {
					v.Close()
					finish(err)
				})
				if err != nil {
					v.Close()
					finish(err)
				}
			})
		}
		if err != nil {
			finish(err)
		}
	})
}

// ready takes the tab's new view.
func (t *winTab) ready(v *webview2.View, err error) {
	if t.closed {
		if v != nil {
			v.Close()
		}
		return
	}
	if err != nil {
		t.fail(err)
		return
	}
	t.view = v
	t.logErr("configure", v.Configure())
	t.logErr("page script", v.AddPageScript(browserScrollbarJS))
	t.logErr("listen", v.Listen(webview2.Events{
		NavigationStarting:  t.navigationStarting,
		NavigationCompleted: t.navigationCompleted,
		SourceChanged:       func() { t.emit(nil) },
		HistoryChanged:      func() { t.emit(nil) },
		TitleChanged:        func() { t.emit(nil) },
		NewWindow:           t.newWindow,
		Download:            t.download,
		ProcessFailed:       t.processFailed,
	}))
	t.logErr("file chooser", v.OnDevTools("Page.fileChooserOpened", t.fileChooserOpened))
	t.logErr("certificates", v.OnCertificateError(func(uri string, _ int) bool { return winCertHosts[hostOf(uri)] }))
	// The take-over watch's note in the agent's world, in every document
	// (needs the Page domain on, not Runtime).
	t.cdp("Page.enable", map[string]any{}, nil)
	t.cdp("Page.addScriptToEvaluateOnNewDocument", map[string]any{"source": winTouchJS, "worldName": winAgentWorld}, nil)
	// Cross-origin frames: attach their targets (browser_windows_frames.go).
	t.framesWatch()
	// A new view (also after a profile switch) starts with choosers shown.
	t.intercepting = false
	t.interceptChoosers()
	t.place()
	if t.pendingURL != "" {
		url := t.pendingURL
		t.pendingURL = ""
		t.logErr("navigate", v.Navigate(url))
	}
	t.emit(nil)
	t.flush()
}

func (t *winTab) fail(err error) {
	log.Printf("browser %s: %v", t.id, err)
	t.failed = "浏览器没能启动（需要 Microsoft Edge WebView2 运行时）：" + err.Error()
	t.pendingURL = ""
	t.emit(map[string]any{"error": map[string]any{"code": -1, "description": t.failed}})
	t.flush()
}

func (t *winTab) flush() {
	waiting := t.waiting
	t.waiting = nil
	for _, fn := range waiting {
		fn()
	}
}

// whenReady runs fn once the view exists or creating it failed.
func (t *winTab) whenReady(fn func()) {
	if t.view != nil || t.failed != "" || t.closed {
		fn()
		return
	}
	t.waiting = append(t.waiting, fn)
}

// place puts the tab's window over the viewport, on top of the harness
// window's other children, or takes it off screen, in winPlaceSteps' order.
func (t *winTab) place() {
	if t.closed {
		return
	}
	if t.parked {
		// Off its tab, or on it but held at a device's size (remoteAway):
		// the parked page only follows its size.
		if !t.shown || t.remoteAway {
			t.placeParked()
			return
		}
		t.unpark()
	}
	host := w32.HWND(t.host)
	r := cssToPx(t.x, t.y, t.w, t.h, t.scale)
	// Whichever way, the cut-outs follow the new size and the dialog's mask
	// is drawn over the live view (clip), by the page over the picture, or
	// gone.
	defer t.applyClip()
	defer func() {
		if t.hasPointer {
			t.showPointer(t.pointerX, t.pointerY)
		} else {
			t.hidePointer()
		}
	}()
	for _, step := range winPlaceSteps(t.shown, w32.IsWindowVisible(host), t.covered, t.view != nil) {
		switch step {
		case winStepBounds:
			t.logErr("bounds", t.view.SetBounds(0, 0, r.W, r.H))
		case winStepViewShow:
			// Shown on its tab while the harness window is away: the page
			// stays hidden until it is back (syncAway).
			if t.awayHides() {
				if !t.awayHid {
					t.awayHid = true
					t.logErr("away", t.view.SetVisible(false))
				}
				continue
			}
			t.awayHid = false
			t.logErr("show", t.view.SetVisible(true))
		case winStepWindowShow:
			w32.SetWindowPos(host, w32.HWND_TOP, int(r.X), int(r.Y), int(r.W), int(r.H), w32.SWP_NOACTIVATE|w32.SWP_SHOWWINDOW)
		case winStepParentMoved:
			t.logErr("moved", t.view.ParentMoved())
		case winStepPlaced:
			t.emit(map[string]any{"placed": true})
		case winStepWindowHide:
			w32.ShowWindow(host, w32.SW_HIDE)
		case winStepViewHide:
			t.awayHid = false
			t.logErr("hide", t.view.SetVisible(false))
		}
	}
}

// awayHides: the harness window is away and the page is not worked on
// unseen (winAwayHides).
func (t *winTab) awayHides() bool {
	return winAwayHides(winAwayState[t.parent].away(), t.parked, winKeepsRendering(t.agentActive, t.takenOver, t.remoteBy))
}

// syncAway hides a view showing in the harness window from its page while
// that window is minimised or in the tray, and shows it again once the
// window is back or the agent (or a paired device) works on it. A view not
// showing on its tab, or covered by a harness dialog, is left as it is.
func (t *winTab) syncAway() {
	if t.closed || t.view == nil || t.parked {
		return
	}
	hide := t.awayHides()
	if hide == t.awayHid || hide && !t.shown && !t.covered {
		return
	}
	t.awayHid = hide
	t.logErr("away", t.view.SetVisible(!hide))
}

func (t *winTab) destroy() {
	if t.closed {
		return
	}
	t.closed = true
	if t.view != nil {
		t.view.Close()
		t.view = nil
	}
	if t.dim != 0 {
		w32.DestroyWindow(w32.HWND(t.dim))
		t.dim = 0
	}
	if t.pointerWnd != 0 {
		w32.DestroyWindow(w32.HWND(t.pointerWnd))
		t.pointerWnd = 0
	}
	w32.DestroyWindow(w32.HWND(t.host))
	if tabs := winTabs[t.parent]; tabs[t.id] == t {
		delete(tabs, t.id)
		if len(tabs) == 0 {
			delete(winTabs, t.parent)
		}
	}
	t.flush()
	waiting := t.ctxWaiting
	t.ctxWaiting = nil
	for _, fn := range waiting {
		fn(0, errNoView)
	}
}

func (t *winTab) state() winTabState {
	s := winTabState{AgentActive: t.agentActive, TakenOver: t.takenOver, Remote: t.remoteBy, RemoteAway: t.awayBy(), Profile: t.profile, PendingFiles: len(t.pendingFiles), ClosedChoosers: t.closedChoosers, Chooser: t.remoteChooser.state(), LoadError: t.loadError}
	if t.view == nil {
		// Still being made: a URL waiting to load counts as loading, so the
		// agent waits for it.
		s.Loading = t.pendingURL != ""
		return s
	}
	s.URL = t.view.Source()
	s.Title = t.view.Title()
	s.Loading = t.loading
	s.CanGoBack = t.view.CanGoBack()
	s.CanGoForward = t.view.CanGoForward()
	s.Visible = t.parked || t.shown && w32.IsWindowVisible(w32.HWND(t.host)) && w32.IsWindowVisible(w32.HWND(t.parent))
	return s
}

func (t *winTab) emit(extra map[string]any) {
	if t.closed || t.win == nil {
		return
	}
	if js := winEmitJS(t.id, t.state(), extra); js != "" {
		t.win.ExecJS(js)
	}
}

func (t *winTab) navigationStarting(uri string) bool {
	if t.closed {
		return true
	}
	scheme := uriScheme(uri)
	if uri == "" || winInlineScheme(scheme) {
		t.lastURI = uri
		t.loadError = nil
		t.loading = true
		t.emit(nil)
		return true
	}
	if winHandoffScheme(scheme) {
		winOpenExternal(uri)
	}
	return false
}

func (t *winTab) navigationCompleted(ok bool, status int) {
	if t.closed {
		return
	}
	t.loading = false
	var extra map[string]any
	if !ok {
		if e, isErr := winLoadError(status); isErr {
			if winCertStatus(status) && t.lastURI != "" {
				// The page can be opened past it (certallow): the tab's
				// "仍要访问", or the agent's allowCertError.
				e["cert"] = true
				e["url"] = t.lastURI
			}
			t.loadError = e
			extra = map[string]any{"error": e}
		}
	}
	t.emit(extra)
}

// newWindow: target=_blank and window.open become a new Browser tab; a
// sized window.open (a sign-in popup) is left to WebView2, whose own pop-up
// window keeps window.opener. A tab is a view of its own: opened there, the
// popup has no opener, Google's sign-in page stays blank and the sign-in
// never reaches the page (as on macOS, browser_darwin.go QiaoBrowserPopup).
// Reports whether it handled the request.
func (t *winTab) newWindow(uri string, popup bool) bool {
	if t.closed {
		return true
	}
	scheme := uriScheme(uri)
	switch {
	case popup && (uri == "" || winInlineScheme(scheme)):
		return false
	case winInlineScheme(scheme):
		t.emit(map[string]any{"open": uri})
	case winHandoffScheme(scheme):
		winOpenExternal(uri)
	}
	return true
}

// download: there is no download manager; a web file goes to the system
// browser instead (as on macOS). Others (blob:, data:) download as
// WebView2 does by default.
func (t *winTab) download(uri string) bool {
	switch strings.ToLower(uriScheme(uri)) {
	case "http", "https":
		winOpenExternal(uri)
		return true
	}
	return false
}

func (t *winTab) processFailed(kind int) {
	if t.closed {
		return
	}
	const (
		browserExited      = 0
		renderExited       = 1
		renderUnresponsive = 2
	)
	switch kind {
	case browserExited:
		// The whole WebView2 browser is gone: this view is dead, and the
		// next tab needs a new environment.
		t.loading = false
		t.emit(map[string]any{"error": map[string]any{"code": -1, "description": "浏览器进程意外退出：请关掉这个标签重新打开"}})
		winDropEnv()
		t.destroy()
	case renderExited, renderUnresponsive:
		if kind == renderExited {
			// A page that went handles none of the presses on their way; one
			// that only hangs may still handle them, so they stay counted.
			t.dropPressesInFlight()
		}
		t.loading = false
		t.emit(map[string]any{"error": map[string]any{"code": -1, "description": "页面进程意外退出"}})
	}
}

func winOpenExternal(uri string) {
	if app := application.Get(); app != nil && app.Browser != nil {
		go func() {
			if err := app.Browser.OpenURL(uri); err != nil {
				log.Printf("browser: open %q: %v", uri, err)
			}
		}()
	}
}

// The shared WebView2 environment of the Browser tabs, made on first use.
var winEnv struct {
	env      *webview2.Env
	creating bool
	waiting  []func(*webview2.Env, error)
}

// winLegacyTried: the migration of the first Browser's sign-ins ran in this
// process (it runs once per launch at most; the marker stops it for good).
var winLegacyTried bool

func winWithEnv(fn func(*webview2.Env, error)) {
	if winEnv.env != nil {
		fn(winEnv.env, nil)
		return
	}
	winEnv.waiting = append(winEnv.waiting, fn)
	if winEnv.creating {
		return
	}
	winEnv.creating = true
	done := func(env *webview2.Env, err error) {
		winEnv.creating = false
		winEnv.env = env
		waiting := winEnv.waiting
		winEnv.waiting = nil
		for _, w := range waiting {
			w(env, err)
		}
	}
	dir := browserWebviewDataPath()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		log.Printf("browser: data folder: %v", err)
	}
	// Before the browser process holds the profiles' files open: the first
	// Browser's sign-ins go to the default profile (browser_winmigrate.go).
	if !winLegacyTried {
		winLegacyTried = true
		_, _ = winMigrateLegacyProfile(dir, browserProfileStore.snapshot().Default, winLegacyOSOps)
	}
	if err := webview2.NewEnv(dir, winBrowserArgs, done); err != nil {
		done(nil, err)
	}
}

func winDropEnv() {
	if winEnv.env != nil {
		winEnv.env.Release()
		winEnv.env = nil
	}
}

// winBrowserWndProc follows the harness window: its size (the page lays the
// viewport out again and usually reports it, but the tab must not lag a
// frame behind or stay at the old place when it does not), its DPI (the
// viewport's CSS rectangle stays the same, its pixels do not) and its
// position on screen.
func winBrowserWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) (uintptr, bool) {
	switch msg {
	case w32.WM_SIZE, w32.WM_DPICHANGED, w32.WM_MOVE, w32.WM_WINDOWPOSCHANGED:
	default:
		return 0, false
	}
	// Minimised or hidden (closed to the tray), and back: the tabs' pages
	// are told nobody sees them (syncAway).
	was := winAwayState[hwnd]
	now := was
	switch msg {
	case w32.WM_SIZE:
		now = was.sized(wParam)
	case w32.WM_WINDOWPOSCHANGED:
		if lParam != 0 {
			// lParam points at the system's WINDOWPOS for this message.
			now = was.moved((*winWindowPos)(unsafe.Add(nil, lParam)).flags)
		}
	}
	if now != was {
		winAwayState[hwnd] = now
	}
	tabs := winTabs[hwnd]
	if now.away() != was.away() {
		for _, t := range tabs {
			t.syncAway()
		}
	}
	if len(tabs) == 0 || msg == w32.WM_WINDOWPOSCHANGED {
		return 0, false
	}
	switch msg {
	case w32.WM_DPICHANGED:
		dpi := uint32(wParam & 0xFFFF)
		for _, t := range tabs {
			t.scale = browserRescale(t.scale, t.dpi, dpi)
			t.dpi = dpi
			if t.shown {
				t.place()
			}
		}
	case w32.WM_SIZE:
		if wParam == w32.SIZE_MINIMIZED {
			break
		}
		dpi := uint32(w32.GetDpiForWindow(w32.HWND(hwnd)))
		for _, t := range tabs {
			if dpi != 0 && dpi != t.dpi {
				t.scale = browserRescale(t.scale, t.dpi, dpi)
				t.dpi = dpi
			}
			if t.shown {
				t.place()
			}
		}
	case w32.WM_MOVE:
		for _, t := range tabs {
			if t.view != nil {
				t.logErr("moved", t.view.ParentMoved())
			}
			// The dim and the pointer are popups placed in screen coordinates.
			if t.shown && t.clipDim {
				t.applyClip()
			}
			if t.hasPointer {
				t.showPointer(t.pointerX, t.pointerY)
			}
		}
	}
	return 0, false
}

// winWindowPos is Win32's WINDOWPOS (w32.WINDOWPOS lacks its hwnd).
type winWindowPos struct {
	hwnd, insertAfter uintptr
	x, y, cx, cy      int32
	flags             uint32
}

// winAgent runs one agent op on a tab (UI thread): state, eval, and the
// virtual mouse, keyboard, file chooser and screenshots
// (browser_windows_input.go).
func winAgent(hwnd uintptr, view string, req int64, op, payload string) {
	t := winFind(hwnd, view)
	if t == nil {
		browserAgents.Reply(req, winReplyFail("no-view"))
		return
	}
	if !winAgentOpAllowed(op) {
		browserAgents.Reply(req, winReplyFail(winUnsupportedOp(op)))
		return
	}
	if op == "state" {
		browserAgents.Reply(req, winReplyOK(winAgentState(t.state())))
		return
	}
	t.whenReady(func() {
		if t.closed {
			browserAgents.Reply(req, winReplyFail("no-view"))
			return
		}
		if t.view == nil {
			browserAgents.Reply(req, winReplyFail(t.failed))
			return
		}
		if op == "frames" || op == "evalFrame" {
			t.frameOp(req, op, payload)
			return
		}
		if op != "eval" {
			t.input(req, op, payload)
			return
		}
		t.eval(req, payload, true)
	})
}

// eval runs payload (an async function body) in the agent's world.
func (t *winTab) eval(req int64, payload string, retry bool) {
	t.world(func(ctx int64, err error) {
		if err != nil {
			browserAgents.Reply(req, winReplyFail(err.Error()))
			return
		}
		if t.view == nil {
			browserAgents.Reply(req, winReplyFail("no-view"))
			return
		}
		err = t.view.CallDevTools("Runtime.evaluate", cdpEvalParams(payload, ctx), func(result string, err error) {
			if err != nil {
				if retry && cdpContextGone(err) && !t.closed {
					// The document (and its world) went away before the
					// script ran: once more in the new document's world.
					if t.ctx == ctx {
						t.ctx = 0
					}
					t.eval(req, payload, false)
					return
				}
				browserAgents.Reply(req, winReplyFail(err.Error()))
				return
			}
			browserAgents.Reply(req, cdpEvalReply(result))
		})
		if err != nil {
			browserAgents.Reply(req, winReplyFail(err.Error()))
		}
	})
}

// world hands fn the agent's isolated world in the current document, made
// on first use; calls that arrive while it is being made wait for it.
func (t *winTab) world(fn func(int64, error)) {
	if t.ctx != 0 {
		fn(t.ctx, nil)
		return
	}
	t.ctxWaiting = append(t.ctxWaiting, fn)
	if t.ctxBusy {
		return
	}
	t.ctxBusy = true
	gen := t.gen
	finish := func(ctx int64, err error) {
		if t.gen != gen {
			// The view it was made in is gone (profileswitch), and the
			// waiters have been told.
			return
		}
		t.ctxBusy = false
		if err == nil {
			t.ctx = ctx
		}
		waiting := t.ctxWaiting
		t.ctxWaiting = nil
		for _, w := range waiting {
			w(ctx, err)
		}
	}
	if t.view == nil {
		finish(0, errNoView)
		return
	}
	err := t.view.CallDevTools("Page.getFrameTree", "{}", func(result string, err error) {
		if err == nil && t.view == nil {
			err = errNoView
		}
		var frame string
		if err == nil {
			frame, err = cdpMainFrame(result)
		}
		if err != nil {
			finish(0, err)
			return
		}
		err = t.view.CallDevTools("Page.createIsolatedWorld", cdpWorldParams(frame), func(result string, err error) {
			if err != nil {
				finish(0, err)
				return
			}
			finish(cdpWorldContext(result))
		})
		if err != nil {
			finish(0, err)
		}
	})
	if err != nil {
		finish(0, errors.Join(errors.New("页面脚本环境不可用"), err))
	}
}

// The dialog mask's colour over a tab's view while its freeze picture is on
// the way: a layered, click-through popup owned by the harness window (owned
// windows stay above their owner; a layered child window would need a
// Windows 8 manifest entry), placed over the tab's window on screen. It
// shows only for a moment, until place hides or shows the tab's window.
var (
	winDimClass      *uint16
	winDimRegistered bool
	winSetClassLong  = windows.NewLazySystemDLL("user32.dll").NewProc("SetClassLongPtrW")
)

const winGCLPBackground = ^uintptr(9) // GCLP_HBRBACKGROUND (-10)

func winDimWindowClass() *uint16 {
	if winDimRegistered {
		return winDimClass
	}
	name, _ := windows.UTF16PtrFromString("QiaoBrowserDim")
	def := windows.NewLazySystemDLL("user32.dll").NewProc("DefWindowProcW")
	if def.Find() != nil {
		return nil
	}
	wc := w32.WNDCLASSEX{
		WndProc:   def.Addr(),
		Instance:  w32.GetModuleHandle(""),
		ClassName: name,
	}
	wc.Size = uint32(unsafe.Sizeof(wc))
	if w32.RegisterClassEx(&wc) == 0 {
		const errorClassAlreadyExists = 1410
		if err := windows.GetLastError(); err != windows.Errno(errorClassAlreadyExists) {
			log.Printf("browser: register dim window class: %v", err)
			return nil
		}
	}
	winDimClass = name
	winDimRegistered = true
	return winDimClass
}

func (t *winTab) showDim(r, g, b uint8, a float64) {
	if t.closed || !w32.IsWindowVisible(w32.HWND(t.host)) {
		return
	}
	if t.dim == 0 {
		class := winDimWindowClass()
		if class == nil {
			return
		}
		dim := w32.CreateWindowEx(w32.WS_EX_LAYERED|w32.WS_EX_TRANSPARENT|w32.WS_EX_NOACTIVATE|w32.WS_EX_TOOLWINDOW, class, nil,
			w32.WS_POPUP, 0, 0, 1, 1, w32.HWND(t.parent), 0, w32.GetModuleHandle(""), nil)
		if dim == 0 {
			log.Printf("browser %s: create dim window: %v", t.id, windows.GetLastError())
			return
		}
		t.dim = uintptr(dim)
	}
	dim := w32.HWND(t.dim)
	brush := w32.CreateSolidBrush(w32.COLORREF(w32.RGB(r, g, b)))
	if old, _, _ := winSetClassLong.Call(t.dim, winGCLPBackground, uintptr(brush)); old != 0 {
		w32.DeleteObject(w32.HGDIOBJ(old))
	}
	w32.SetLayeredWindowAttributes(dim, 0, byte(a*255+0.5), w32.LWA_ALPHA)
	rect := w32.GetWindowRect(w32.HWND(t.host))
	w32.SetWindowPos(dim, 0, int(rect.Left), int(rect.Top), int(rect.Right-rect.Left), int(rect.Bottom-rect.Top), w32.SWP_NOACTIVATE|w32.SWP_SHOWWINDOW)
	w32.InvalidateRect(dim, nil, true)
}

// takeClip keeps a clip or show request's cut-outs and mask colour, unless
// a newer clip already came.
func (t *winTab) takeClip(req browserRequest) {
	holes, ok := browserHoles(req.Holes)
	if !ok || req.Seq < t.clipSeq {
		return
	}
	t.clipSeq = req.Seq
	t.holes = holes
	t.clipR, t.clipG, t.clipB, t.clipA, t.clipDim = browserDim(req.Dim)
}

var (
	winGDI32             = windows.NewLazySystemDLL("gdi32.dll")
	winCreateRectRgn     = winGDI32.NewProc("CreateRectRgn")
	winCreateRoundRectRg = winGDI32.NewProc("CreateRoundRectRgn")
	winCombineRgn        = winGDI32.NewProc("CombineRgn")
	winSetWindowRgn      = windows.NewLazySystemDLL("user32.dll").NewProc("SetWindowRgn")
)

const winRgnDiff = 4 // RGN_DIFF

// clipRegion is the tab's window (w×h physical pixels) less the cut-outs,
// or 0 when there are none. The caller owns it (SetWindowRgn takes it).
func (t *winTab) clipRegion(w, h int32) uintptr {
	cuts := winHoleRects(t.holes, t.x, t.y, t.scale, w, h)
	if len(cuts) == 0 {
		return 0
	}
	rgn, _, _ := winCreateRectRgn.Call(0, 0, uintptr(w), uintptr(h))
	if rgn == 0 {
		return 0
	}
	for _, c := range cuts {
		hole, _, _ := winCreateRoundRectRg.Call(uintptr(c.X), uintptr(c.Y), uintptr(c.X+c.W), uintptr(c.Y+c.H), uintptr(c.D+1), uintptr(c.D+1))
		if hole == 0 {
			continue
		}
		winCombineRgn.Call(rgn, rgn, hole, winRgnDiff)
		w32.DeleteObject(w32.HGDIOBJ(hole))
	}
	return rgn
}

// applyClip cuts the overlays out of the tab's window and lays the dialog
// mask's colour over the rest (the dim popup, cut the same way). With the
// window hidden only the region is kept up to date.
func (t *winTab) applyClip() {
	if t.closed {
		return
	}
	host := w32.HWND(t.host)
	r := cssToPx(t.x, t.y, t.w, t.h, t.scale)
	if ok, _, err := winSetWindowRgn.Call(t.host, t.clipRegion(r.W, r.H), 1); ok == 0 {
		log.Printf("browser %s: cut out overlays: %v", t.id, err)
	}
	if !t.shown || !t.clipDim || !w32.IsWindowVisible(host) {
		t.hideDim()
		return
	}
	t.showDim(t.clipR, t.clipG, t.clipB, t.clipA)
	if t.dim != 0 {
		winSetWindowRgn.Call(t.dim, t.clipRegion(r.W, r.H), 1)
	}
}

func (t *winTab) hideDim() {
	if t.dim != 0 {
		w32.ShowWindow(w32.HWND(t.dim), w32.SW_HIDE)
	}
}

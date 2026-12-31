package app

// The pure parts of the Windows Browser tabs (browser_windows.go): no build
// tag, so their tests run on every platform.

import (
	"encoding/json"
	"fmt"
	"log"
	"math"
	"sort"
	"strings"
)

// browserWebviewDataPath is the WebView2 user data folder of the Browser
// tabs on Windows. It sits beside webviewUserDataPath(), not inside it:
// purgeStartupCookies deletes every Cookies file under that one at launch,
// and the tabs keep their sign-ins across restarts.
func browserWebviewDataPath() string {
	return userDataDir("browser-webview")
}

// winPxRect is a rectangle in physical pixels of the window's client area.
type winPxRect struct {
	X, Y, W, H int32
}

// browserScale is physical pixels per CSS pixel of the harness page: the
// devicePixelRatio the page reports (DPI scale times page zoom) when it is
// plausible, else the window's DPI over 96.
func browserScale(dpr float64, dpi uint32) float64 {
	if dpr >= 0.25 && dpr <= 16 && !math.IsNaN(dpr) {
		return dpr
	}
	if dpi == 0 {
		dpi = 96
	}
	return float64(dpi) / 96
}

// browserRescale carries a scale across a DPI change, keeping the page's own
// zoom: the page reports its new devicePixelRatio later, if at all.
func browserRescale(scale float64, oldDPI, newDPI uint32) float64 {
	if oldDPI == 0 || newDPI == 0 || oldDPI == newDPI {
		return scale
	}
	return scale * float64(newDPI) / float64(oldDPI)
}

// The main window's zoom (界面大小, uizoom.go) as a tab knows it: the factor
// the host applied when the tab's scale was taken, not one inferred from the
// page's devicePixelRatio, which also carries Windows' text size setting.
// Harness CSS pixels (t.w, t.h, t.scale) times it are the tab page's own CSS
// pixels; at 1 the two are the same and nothing changes.

// browserTabZoom is z, or 1 when it is unset or implausible.
func browserTabZoom(z float64) float64 {
	if z <= 0 || z > 5 || math.IsNaN(z) {
		return 1
	}
	return z
}

// browserPointerScale is physical pixels per CSS pixel of the tab's page
// (the agent's coordinates): the harness scale without the main window's
// zoom.
func browserPointerScale(scale, zoom float64) float64 {
	if scale <= 0 || math.IsNaN(scale) || math.IsInf(scale, 0) {
		return 1
	}
	return scale / browserTabZoom(zoom)
}

// browserPageSize turns a harness CSS size into the tab page's CSS size.
func browserPageSize(w, h, zoom float64) (float64, float64) {
	z := browserTabZoom(zoom)
	return w * z, h * z
}

// browserHarnessSize is the inverse of browserPageSize.
func browserHarnessSize(w, h, zoom float64) (float64, float64) {
	z := browserTabZoom(zoom)
	return w / z, h / z
}

// cssToPx turns the tab's viewport (CSS pixels from the top-left of the
// harness page, which fills the client area) into client pixels. Edges are
// rounded, not sizes, so neighbouring rectangles still meet; at least one
// pixel each way.
func cssToPx(x, y, w, h, scale float64) winPxRect {
	if scale <= 0 || math.IsNaN(scale) || math.IsInf(scale, 0) {
		scale = 1
	}
	left := math.Round(x * scale)
	top := math.Round(y * scale)
	right := math.Round((x + w) * scale)
	bottom := math.Round((y + h) * scale)
	r := winPxRect{X: int32(left), Y: int32(top), W: int32(right - left), H: int32(bottom - top)}
	if r.W < 1 {
		r.W = 1
	}
	if r.H < 1 {
		r.H = 1
	}
	return r
}

// The steps of placing a tab's view, in the order that leaves no frame with
// a gap between the native view and the page's freeze picture:
//
//   - showing: the view gets its size and is made visible while its window
//     is still hidden, then the window appears with the page already in it;
//     the page hears "placed" only after that, and only then takes its
//     picture away (client.js waits for it on Windows);
//   - hiding: the window goes first, all at once, uncovering the picture
//     the page already shows; the view itself is hidden after that, unless
//     the hide is for a harness cover (the next show is then immediate).
type winPlaceStep string

const (
	winStepBounds      winPlaceStep = "bounds"       // the view's size inside its window
	winStepViewShow    winPlaceStep = "view-show"    // controller IsVisible = true
	winStepWindowShow  winPlaceStep = "window-show"  // the window, at the viewport, on top
	winStepParentMoved winPlaceStep = "parent-moved" // tell the view where it now is on screen
	winStepPlaced      winPlaceStep = "placed"       // tell the page the view is on screen
	winStepWindowHide  winPlaceStep = "window-hide"
	winStepViewHide    winPlaceStep = "view-hide" // controller IsVisible = false
)

// winPlaceSteps: show or hide; whether the window was visible before (a
// show that only moves it tells the page nothing new); whether a hide is a
// cover; whether the view exists yet.
func winPlaceSteps(show, wasVisible, cover, hasView bool) []winPlaceStep {
	var steps []winPlaceStep
	if show {
		if hasView {
			steps = append(steps, winStepBounds, winStepViewShow)
		}
		steps = append(steps, winStepWindowShow)
		if hasView {
			steps = append(steps, winStepParentMoved)
		}
		if !wasVisible {
			steps = append(steps, winStepPlaced)
		}
		return steps
	}
	steps = append(steps, winStepWindowHide)
	if hasView && !cover {
		steps = append(steps, winStepViewHide)
	}
	return steps
}

// winKeepsRendering: the page works on while nobody looks at it, the agent
// on it (not taken over) or a paired device holding it (§27), so it stays
// visible to its site: parked off its tab (offTab), and on its tab while
// the harness window is away.
func winKeepsRendering(agentActive, takenOver bool, remoteBy string) bool {
	return agentActive && !takenOver || remoteBy != ""
}

// winAwayHides: a tab's view in the harness window (not parked) is hidden
// from its page while the harness window is minimised or hidden (closed to
// the tray), unless it keeps rendering. The tabs' browser runs without
// native occlusion tracking (winBrowserArgs), so nothing else tells the
// page nobody sees it and it would keep painting at full rate.
func winAwayHides(away, parked, keepsRendering bool) bool {
	return away && !parked && !keepsRendering
}

// winHarnessAway: whether the harness window is minimised (WM_SIZE) and
// whether it is hidden (WM_WINDOWPOSCHANGED, SWP_HIDEWINDOW/SWP_SHOWWINDOW).
type winHarnessAway struct {
	minimised bool
	hidden    bool
}

func (a winHarnessAway) away() bool { return a.minimised || a.hidden }

const (
	winSizeRestored  = 0 // WM_SIZE wParam
	winSizeMinimised = 1
	winSizeMaximised = 2
	winSWPShowWindow = 0x0040 // WINDOWPOS flags
	winSWPHideWindow = 0x0080
)

// sized follows a WM_SIZE: minimised, or back (restored, maximised). The
// other kinds (another window maximised or restored) say nothing of this one.
func (a winHarnessAway) sized(kind uintptr) winHarnessAway {
	switch kind {
	case winSizeMinimised:
		a.minimised = true
	case winSizeRestored, winSizeMaximised:
		a.minimised = false
	}
	return a
}

// moved follows a WM_WINDOWPOSCHANGED's flags: hidden or shown.
func (a winHarnessAway) moved(flags uint32) winHarnessAway {
	if flags&winSWPHideWindow != 0 {
		a.hidden = true
	} else if flags&winSWPShowWindow != 0 {
		a.hidden = false
	}
	return a
}

// winTabState is what a Windows tab reports about its page.
type winTabState struct {
	URL          string
	Title        string
	Loading      bool
	CanGoBack    bool
	CanGoForward bool
	AgentActive  bool
	TakenOver    bool
	// Remote names the paired device holding the take-over (§27), "" if none.
	Remote string
	// RemoteAway: on its tab, but parked at a device's size (user 12-11),
	// by that device's name; "" when it is not.
	RemoteAway string
	Visible    bool
	// Profile is the Qiao profile ID the tab's page runs on.
	Profile string
	// Files waiting for the page's next file chooser, and choosers that
	// opened with none waiting.
	PendingFiles   int
	ClosedChoosers int
	// Chooser: a file chooser the page opened while a paired device holds
	// the tab (§27), waiting for the device's pick (remote op files); nil
	// when none waits.
	Chooser map[string]any
	// LoadError is the last failed navigation's error (winLoadError), nil
	// once a new one starts.
	LoadError map[string]any
}

// winEmitJS is the script that hands the page a tab's state: the same
// window.__qiaoBrowserEmit({id, url, title, loading, canGoBack,
// canGoForward, agentActive, takenOver, profile, …extra}) as macOS.
func winEmitJS(id string, s winTabState, extra map[string]any) string {
	state := map[string]any{
		"id":           id,
		"url":          s.URL,
		"title":        s.Title,
		"loading":      s.Loading,
		"canGoBack":    s.CanGoBack,
		"canGoForward": s.CanGoForward,
		"agentActive":  s.AgentActive,
		"takenOver":    s.TakenOver,
		"remote":       s.Remote,
		"remoteAway":   s.RemoteAway,
		"profile":      s.Profile,
	}
	for k, v := range extra {
		state[k] = v
	}
	b, err := json.Marshal(state)
	if err != nil {
		return ""
	}
	return "window.__qiaoBrowserEmit&&window.__qiaoBrowserEmit(" + string(b) + ")"
}

// winAgentState is the agent's "state" op answer, in browserState's shape.
func winAgentState(s winTabState) map[string]any {
	return map[string]any{
		"url":            s.URL,
		"title":          s.Title,
		"loading":        s.Loading,
		"canGoBack":      s.CanGoBack,
		"canGoForward":   s.CanGoForward,
		"visible":        s.Visible,
		"takenOver":      s.TakenOver,
		"remote":         s.Remote,
		"profile":        s.Profile,
		"pendingFiles":   s.PendingFiles,
		"closedChoosers": s.ClosedChoosers,
		"chooser":        s.Chooser,
		"loadError":      s.LoadError,
	}
}

// winCertStatus: web error statuses of a server certificate the user (or the
// agent, for a site it judges safe) may open the page past. A client
// certificate (3) is not one.
func winCertStatus(status int) bool {
	switch status {
	case 1, 2, 4, 5:
		return true
	}
	return false
}

// Profiles on Windows: each Qiao profile (browser_profiles.go) is a WebView2
// profile of its own inside browserWebviewDataPath(), with its own cookies,
// storage and cache, so two profiles can be signed in to different accounts
// of one site side by side. All of them share the one environment (browser
// process group) of the tabs.

// winProfilesSupported is what the Windows shell answers profilesSupported:
// the page shows the profile menu.
const winProfilesSupported = true

// winDefaultProfile is the WebView2 profile a plain controller gets (the
// one every tab used before profiles).
const winDefaultProfile = "Default"

// winProfileName maps a Qiao profile ID to the WebView2 profile name: the
// default profile ("") is WebView2's "Default", a profile ID (a UUID, a valid
// folder name) is used as it is. Anything else is refused: it would name a
// folder no profile list knows about, or alias "Default".
func winProfileName(id string) (string, error) {
	if id == "" {
		return winDefaultProfile, nil
	}
	if !browserProfilePattern.MatchString(id) {
		return "", fmt.Errorf("不是有效的 profile ID：%q", id)
	}
	return id, nil
}

// winViewProfile is the WebView2 profile for a tab on Qiao profile id. An ID
// that is not a profile ID (a hand-edited list) opens "Default", as macOS
// opens its default store for it.
func winViewProfile(id string) string {
	name, err := winProfileName(id)
	if err != nil {
		log.Printf("browser: %v; using %s", err, winDefaultProfile)
		return winDefaultProfile
	}
	return name
}

// winSameProfile: two profile IDs open the same WebView2 profile (WebView2
// profile names ignore case).
func winSameProfile(a, b string) bool {
	na, errA := winProfileName(a)
	nb, errB := winProfileName(b)
	return errA == nil && errB == nil && strings.EqualFold(na, nb)
}

// winSwitchPlan decides a profileswitch of a tab on profile from to profile
// to, whose page is at url: whether the view is made again on the new
// profile (WebView2 cannot move a view across profiles), and the address it
// then loads — the same one, so the page reloads with the new profile's
// sign-ins; its back/forward history does not move along. "" loads nothing
// (no page yet, or a blank one).
func winSwitchPlan(from, to, url string) (rebuild bool, reload string) {
	if winSameProfile(from, to) {
		return false, ""
	}
	if url == "" || strings.EqualFold(url, "about:blank") {
		return true, ""
	}
	return true, url
}

// winProfileMoves: the tabs (tab id → profile) on profile deleted, which
// move to fallback (the new default) before its data is cleared, sorted.
// None when there is nothing to move to.
func winProfileMoves(tabs map[string]string, deleted, fallback string) []string {
	if deleted == "" || winSameProfile(deleted, fallback) {
		return nil
	}
	var out []string
	for id, profile := range tabs {
		if winSameProfile(profile, deleted) {
			out = append(out, id)
		}
	}
	sort.Strings(out)
	return out
}

// winAgentOps are the native agent ops Windows answers, all that macOS
// does: reading the tab, running browser_agent.js, the virtual mouse and
// keyboard (click, hover, drag, type, key, wheel, focus), file choosers (files),
// screenshots (snapshot) and screen text recognition (ocr).
var winAgentOps = map[string]bool{
	"state": true, "eval": true, "click": true, "hover": true, "drag": true, "type": true, "key": true,
	"wheel": true, "focus": true, "files": true, "snapshot": true, "ocr": true, "pointer": true,
	"frames": true, "evalFrame": true,
}

// winOCRNoChinese is ocr's error when Windows has no Chinese OCR language;
// the hub reads the screen another way then (browser_agent.go).
const winOCRNoChinese = "ocr-no-chinese：这台 Windows 没有中文文字识别（OCR）语言包"

func winAgentOpAllowed(op string) bool {
	return winAgentOps[op]
}

// winUnsupportedOp is the answer to every other op.
func winUnsupportedOp(op string) string {
	return fmt.Sprintf("Windows 暂不支持这个操作（%s）", op)
}

// winInlineScheme: what a Windows tab loads itself (as on macOS).
func winInlineScheme(scheme string) bool {
	switch strings.ToLower(scheme) {
	case "http", "https", "about", "data", "blob":
		return true
	}
	return false
}

// winHandoffScheme: links the system may open for a page (mail, phone).
func winHandoffScheme(scheme string) bool {
	switch strings.ToLower(scheme) {
	case "mailto", "tel":
		return true
	}
	return false
}

// uriScheme is the scheme of uri ("" when it has none).
func uriScheme(uri string) string {
	i := strings.IndexByte(uri, ':')
	if i <= 0 {
		return ""
	}
	s := uri[:i]
	for j, c := range s {
		ok := c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || j > 0 && (c >= '0' && c <= '9' || c == '+' || c == '-' || c == '.')
		if !ok {
			return ""
		}
	}
	return s
}

// winLoadError describes a failed navigation (COREWEBVIEW2_WEB_ERROR_STATUS)
// for the tab's failure line; ok is false for cancellations, which are not
// failures (a new navigation replaced it, or it became a download).
func winLoadError(status int) (map[string]any, bool) {
	const canceled = 14
	if status == canceled {
		return nil, false
	}
	desc := map[int]string{
		1:  "证书上的名字和网址不符",
		2:  "证书已过期",
		3:  "客户端证书有问题",
		4:  "证书已被吊销",
		5:  "证书无效",
		6:  "连不上服务器",
		7:  "连接超时",
		8:  "服务器返回了无效的响应",
		9:  "连接被中断",
		10: "连接被重置",
		11: "网络已断开",
		12: "无法连接",
		13: "找不到这个网址的服务器",
		15: "重定向失败",
		16: "出现意外错误",
		17: "需要登录凭据",
		18: "需要代理登录凭据",
	}[status]
	if desc == "" {
		desc = "未知错误"
	}
	return map[string]any{"code": status, "description": desc}, true
}

// The tab's "freeze" (a dialog or menu of the harness page is about to cover
// the view): a picture of the visible page through Page.captureScreenshot,
// which client.js draws in the viewport before it asks to hide the view, as
// macOS' takeSnapshot does. Without the picture the hidden view leaves the
// viewport empty (white) under the harness' transparent dialog overlay. This
// is the tab's own cover, not the agent's "snapshot" op (still unsupported).

// cdpFreezeParams: the viewport as it is on screen, a JPEG like macOS' freeze.
const cdpFreezeParams = `{"format":"jpeg","quality":85}`

// cdpFreezeSnapshot turns Page.captureScreenshot's result into the tab's
// {snapshot} value: a data URL, or "" when there is no picture (the tab
// then hides the view at once).
func cdpFreezeSnapshot(result string) string {
	var out struct {
		Data string `json:"data"`
	}
	if err := json.Unmarshal([]byte(result), &out); err != nil || out.Data == "" {
		return ""
	}
	return "data:image/jpeg;base64," + out.Data
}

// winCut is one cut-out of a tab's window in its own physical pixels; D is
// the corner's diameter. It may run past the window's edge: it is cut out
// whole, so the edge there stays square instead of a rounded notch.
type winCut struct{ X, Y, W, H, D int32 }

// winHoleRects puts the harness overlays (CSS pixels of the page) into the
// tab's window at viewport x, y (CSS pixels) and scale; the ones that miss
// its w×h are left out, the rest are kept whole.
func winHoleRects(holes []browserHole, x, y, scale float64, w, h int32) []winCut {
	if scale <= 0 || math.IsNaN(scale) || math.IsInf(scale, 0) {
		scale = 1
	}
	var out []winCut
	for _, hole := range holes {
		left := math.Round((hole.X - x) * scale)
		top := math.Round((hole.Y - y) * scale)
		right := math.Round((hole.X + hole.W - x) * scale)
		bottom := math.Round((hole.Y + hole.H - y) * scale)
		if right <= max(left, 0) || bottom <= max(top, 0) || left >= float64(w) || top >= float64(h) {
			continue
		}
		d := min(math.Round(2*hole.R*scale), right-left, bottom-top)
		out = append(out, winCut{X: int32(left), Y: int32(top), W: int32(right - left), H: int32(bottom - top), D: int32(d)})
	}
	return out
}

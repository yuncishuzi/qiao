package app

import (
	"encoding/json"
	"log"
	"math"
	"regexp"
	"strings"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// browserPrefix starts the messages dsh-qiao-browser posts for the right
// sidebar's Browser tabs: "qiao:browser:" followed by one JSON request. The
// shell places a native WKWebView over the tab's empty viewport (see
// browser_darwin.go) and reports its state back through
// window.__qiaoBrowserEmit. Only the harness page can post these: the
// browser views get their own configuration without the message handler.
const browserPrefix = "qiao:browser:"

// browserHole is one cut-out of a tab's view, in harness CSS pixels.
type browserHole struct{ X, Y, W, H, R float64 }

// browserMaxHoles caps the cut-outs per tab (the page sends at most 16).
const browserMaxHoles = 16

// browserHoles reads a request's holes; ok is false when any is malformed.
func browserHoles(holes [][]float64) ([]browserHole, bool) {
	if len(holes) > browserMaxHoles {
		return nil, false
	}
	out := make([]browserHole, 0, len(holes))
	for _, h := range holes {
		if len(h) != 5 {
			return nil, false
		}
		for _, v := range h {
			if math.IsNaN(v) || math.IsInf(v, 0) || v < -100000 || v > 100000 {
				return nil, false
			}
		}
		if h[2] < 1 || h[3] < 1 {
			continue
		}
		out = append(out, browserHole{X: h[0], Y: h[1], W: h[2], H: h[3], R: min(max(h[4], 0), min(h[2], h[3])/2)})
	}
	return out, true
}

// browserDim reads a freeze's mask colour as 8-bit sRGB plus alpha; ok is
// false when there is none (a menu, no mask) or it is malformed.
func browserDim(dim []float64) (r, g, b uint8, a float64, ok bool) {
	if len(dim) != 4 {
		return 0, 0, 0, 0, false
	}
	for _, v := range dim {
		if v != v {
			return 0, 0, 0, 0, false
		}
	}
	a = min(max(dim[3], 0), 1)
	if a < 0.01 {
		return 0, 0, 0, 0, false
	}
	channel := func(v float64) uint8 { return uint8(min(max(v, 0), 255) + 0.5) }
	return channel(dim[0]), channel(dim[1]), channel(dim[2]), a, true
}

// browserWndProc sees the harness window's messages on Windows (Wails'
// WndProcInterceptor): the Browser tabs follow its size and DPI. nil
// elsewhere.
var browserWndProc func(hwnd uintptr, msg uint32, wParam, lParam uintptr) (uintptr, bool)

// parseBrowserMessage reads a "qiao:browser:" message. The second result is
// whether the message had the prefix at all; the third whether it is a valid
// request to act on.
func parseBrowserMessage(message string) (browserRequest, bool, bool) {
	if !strings.HasPrefix(message, browserPrefix) {
		return browserRequest{}, false, false
	}
	var req browserRequest
	if err := json.Unmarshal([]byte(strings.TrimPrefix(message, browserPrefix)), &req); err != nil {
		return browserRequest{}, true, false
	}
	return req, true, validBrowserRequest(req)
}

var browserProfilePattern = regexp.MustCompile(`^[0-9a-fA-F-]{36}$`)

func validBrowserRequest(req browserRequest) bool {
	if req.Profile != "" && !browserProfilePattern.MatchString(req.Profile) {
		return false
	}
	if len(req.Name) > 400 {
		return false
	}
	switch req.Op {
	case browserOpReset, browserOpProfiles:
		return true
	case browserOpProfileCreate:
		return req.Name != "" && (req.ID == "" || browserIDPattern.MatchString(req.ID))
	case browserOpProfileRename:
		return req.Profile != "" && req.Name != ""
	case browserOpProfileDelete:
		return req.Profile != ""
	case browserOpProfileSwitch:
		return req.Profile != "" && browserIDPattern.MatchString(req.ID)
	case browserOpShow:
		if req.URL != "" && !browserURLAllowed(req.URL) {
			return false
		}
		_, holesOK := browserHoles(req.Holes)
		return browserIDPattern.MatchString(req.ID) && validBrowserRect(req) && holesOK
	case browserOpClip:
		_, holesOK := browserHoles(req.Holes)
		return browserIDPattern.MatchString(req.ID) && holesOK
	case browserOpCertAllow:
		return browserIDPattern.MatchString(req.ID) && browserURLAllowed(req.URL) && strings.HasPrefix(strings.ToLower(req.URL), "https://")
	case browserOpLoad:
		return browserIDPattern.MatchString(req.ID) && browserURLAllowed(req.URL)
	case browserOpBind:
		return browserIDPattern.MatchString(req.ID) && browserIDPattern.MatchString(req.Session) && req.Req >= 0
	case browserOpBindErr:
		return req.Req > 0
	case browserOpShown, browserOpUnshown:
		return browserIDPattern.MatchString(req.ID) && browserIDPattern.MatchString(req.Session)
	case browserOpBotSize:
		return req.W >= 240 && req.W <= 4000 && req.H >= 135 && req.H <= 4000 && (req.Pref == 0 || req.Pref >= 320 && req.Pref <= 4000)
	case browserOpHide, browserOpBack, browserOpForward, browserOpReload, browserOpStop, browserOpFreeze, browserOpClose, browserOpTakeOver, browserOpHandBack:
		return browserIDPattern.MatchString(req.ID)
	default:
		return false
	}
}

// validBrowserRect accepts a finite viewport of at least one pixel each way
// that fits a plausible window.
func validBrowserRect(req browserRequest) bool {
	for _, v := range []float64{req.X, req.Y, req.W, req.H} {
		if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > 100000 {
			return false
		}
	}
	return req.W >= 1 && req.H >= 1
}

// handleBrowserMessage runs a Browser tab request against the window that
// posted it. It reports whether the message was a browser message, handled
// or not.
func handleBrowserMessage(win application.Window, message string) bool {
	req, matched, ok := parseBrowserMessage(message)
	if !matched {
		return false
	}
	if !ok {
		log.Printf("browser: ignored request %.200q", message)
		return true
	}
	// Profile changes, for lining up with the rest of the log (a page reload
	// right after one, say). The name is the user's own label; no URLs.
	switch req.Op {
	case browserOpProfileCreate:
		log.Printf("browser: profilecreate tab=%q name=%q", req.ID, req.Name)
	case browserOpProfileSwitch:
		log.Printf("browser: profileswitch tab=%q profile=%s name=%q", req.ID, req.Profile, browserAgents.Profiles().NameOf(req.Profile))
	}
	switch req.Op {
	case browserOpProfiles, browserOpProfileCreate, browserOpProfileRename, browserOpProfileDelete:
		browserAgents.PageProfiles(win, req)
		return true
	case browserOpProfileSwitch:
		if err := browserAgents.Profiles().SetDefault(req.Profile); err != nil {
			browserAgents.PushProfiles(win, err.Error())
			return true
		}
		browserAgents.PushProfiles(win, "")
	case browserOpReset:
		browserAgents.PageReset(win)
	case browserOpBind:
		browserAgents.PageBind(win, req.Req, req.Session, req.ID, req.Fresh)
		return true
	case browserOpBindErr:
		browserAgents.PageBindFailed(req.Req, req.Reason)
		return true
	case browserOpShown, browserOpUnshown:
		browserAgents.PageShown(req.Session, req.ID, req.Op == browserOpShown)
		return true
	case browserOpBotSize:
		browserAgents.SetBotSize(req.W, req.H, req.Pref)
		return true
	case browserOpClose:
		browserAgents.PageUnbind(req.ID)
	case browserOpHandBack:
		browserAgents.HandedBack(win, req.ID)
	}
	if win == nil {
		return true
	}
	nativeBrowser(win, req)
	return true
}

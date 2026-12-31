package browserhub

import (
	"net/url"
	"regexp"
	"strings"
)

// browserRequest is one command from a Browser tab. ID names the tab's view;
// X/Y/W/H is the viewport in CSS pixels from the top-left of the page.
type browserRequest struct {
	Op  string  `json:"op"`
	ID  string  `json:"id"`
	URL string  `json:"url"`
	X   float64 `json:"x"`
	Y   float64 `json:"y"`
	W   float64 `json:"w"`
	H   float64 `json:"h"`
	// bind / bindfail answer the shell's open request Req for the agent of
	// Session (browser_agent.go).
	Req     int64  `json:"req"`
	Session string `json:"session"`
	Fresh   bool   `json:"fresh"`
	Reason  string `json:"reason"`
	// Profile is a browser profile's ID (browser_profiles.go): the tab's on
	// show, the target of profileswitch / rename / delete. Name names a new
	// or renamed profile.
	Profile string `json:"profile"`
	Name    string `json:"name"`
	// DPR is the page's devicePixelRatio, sent with show on Windows, where
	// the shell places the view in physical pixels (browser_windows.go).
	DPR float64 `json:"dpr"`
	// Pref (botsize) is the width the user gave the Bot's browser popover,
	// kept for the next run (§27); W×H is its page now.
	Pref float64 `json:"pref"`
	// Cover marks a hide for a harness dialog or menu over the tab, once the
	// page shows the freeze picture (sent on Windows only): the view stays
	// live behind its hidden window, so the next show puts it back at once.
	Cover bool `json:"cover"`
	// Dim is the colour of the harness dialog's mask over the tab, sent with
	// freeze as [r, g, b, a] (0-255, alpha 0-1): the shell lays it over the
	// live view at once, so the view darkens with the rest of the window
	// instead of standing out bright until the freeze picture is in place.
	Dim []float64 `json:"dim"`
	// Holes are the harness overlays (dialogs, menus, tooltips) over the
	// tab, each [x, y, w, h, corner radius] in CSS pixels of the harness
	// page, sent with clip and show: the shell cuts them out of the live
	// view so the page's own overlay shows through, and lays Dim (when set)
	// over the rest. Seq orders them: Wails hands each message to its own
	// goroutine, so an older clip may arrive after a newer one.
	Holes [][]float64 `json:"holes"`
	Seq   int64       `json:"seq"`
}

const (
	browserOpShow          = "show"    // create if needed, place at X/Y/W/H, load URL if given
	browserOpHide          = "hide"    // keep the page, take it off screen
	browserOpLoad          = "load"    // navigate to URL
	browserOpBack          = "back"    // history back
	browserOpForward       = "forward" // history forward
	browserOpReload        = "reload"
	browserOpStop          = "stop"
	browserOpFreeze        = "freeze"        // snapshot the visible page for the tab to show while the view is hidden
	browserOpClip          = "clip"          // cut Holes out of the view and lay Dim over the rest
	browserOpCertAllow     = "certallow"     // trust URL's host despite its certificate for this run, and load URL
	browserOpClose         = "close"         // the tab was closed: destroy the view
	browserOpReset         = "reset"         // a fresh harness page: destroy every view of the window
	browserOpTakeOver      = "takeover"      // the user takes the agent's tab over (toolbar button)
	browserOpHandBack      = "handback"      // the user hands the tab back to the agent
	browserOpAgentOn       = "agenton"       // shell only: the agent is working (the tab glows)
	browserOpAgentOff      = "agentoff"      // shell only: the agent went quiet
	browserOpRemoteHold    = "remotehold"    // shell only: paired device Name takes the tab over from afar (Bot spec §27)
	browserOpRemoteSize    = "remotesize"    // shell only: the held tab's page at the device's W×H (CSS px) off its tab; 0×0 puts its own size back (§27)
	browserOpRemoteZoom    = "remotezoom"    // shell only: the page's zoom W (0.4–1) while at a device's size (user 12-11)
	browserOpBotSize       = "botsize"       // the Bot column's page size W×H (CSS px): background pages open at it (§27)
	browserOpProfiles      = "profiles"      // send the profile list to the page
	browserOpProfileCreate = "profilecreate" // new profile Name; with ID, move that tab to it
	browserOpProfileRename = "profilerename"
	browserOpProfileDelete = "profiledelete"
	browserOpProfileSwitch = "profileswitch" // move tab ID to Profile, and make it the default
	browserOpBackground    = "background"    // shell only: a page with no tab, for a session not on screen
	browserOpRekey         = "rekey"         // shell only: hand page ID to the tab named Name
	browserOpBind          = "bind"          // the tab ID is Session's agent tab (answers Req when set)
	browserOpBindErr       = "bindfail"      // the page could not open Session's agent tab for Req
	browserOpShown         = "shown"         // Session's sidebar shows tab ID now (any tab; §27 remote watching)
	browserOpUnshown       = "unshown"       // …and no longer
)

var browserIDPattern = regexp.MustCompile(`^[A-Za-z0-9:_.-]{1,128}$`)

// browserURLAllowed keeps the tabs to web pages; other schemes (file:,
// javascript:, custom app links) are not loaded from the address bar.
func browserURLAllowed(raw string) bool {
	if len(raw) > 16384 {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || u.User != nil {
		return false
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https":
		return true
	default:
		return false
	}
}

package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

func TestBrowserScale(t *testing.T) {
	cases := []struct {
		dpr  float64
		dpi  uint32
		want float64
	}{
		{1.5, 144, 1.5},   // the page's own ratio wins
		{1.75, 144, 1.75}, // page zoom on top of 150 %
		{0, 144, 1.5},     // not reported: the window's DPI
		{0, 0, 1},         // nothing known
		{100, 96, 1},      // implausible ratio
		{-1, 120, 1.25},
	}
	for _, tc := range cases {
		if got := browserScale(tc.dpr, tc.dpi); got != tc.want {
			t.Errorf("browserScale(%v, %v) = %v, want %v", tc.dpr, tc.dpi, got, tc.want)
		}
	}
}

func TestBrowserRescale(t *testing.T) {
	// 150 % with the page at 110 % zoom, moved to a 100 % monitor.
	if got := browserRescale(1.65, 144, 96); got < 1.0999 || got > 1.1001 {
		t.Fatalf("rescale = %v, want 1.1", got)
	}
	if got := browserRescale(2, 0, 96); got != 2 {
		t.Fatalf("unknown old DPI changed the scale: %v", got)
	}
	if got := browserRescale(2, 192, 192); got != 2 {
		t.Fatalf("same DPI changed the scale: %v", got)
	}
}

func TestCSSToPx(t *testing.T) {
	cases := []struct {
		name       string
		x, y, w, h float64
		scale      float64
		want       winPxRect
	}{
		{"100 %", 10, 48, 400, 600, 1, winPxRect{10, 48, 400, 600}},
		{"150 %", 10, 48, 400, 600, 1.5, winPxRect{15, 72, 600, 900}},
		{"125 % rounds edges", 101, 41, 301, 499, 1.25, winPxRect{126, 51, 377, 624}},
		{"tiny keeps a pixel", 5, 5, 0.1, 0.1, 1, winPxRect{5, 5, 1, 1}},
		{"bad scale is 1", 3, 4, 5, 6, 0, winPxRect{3, 4, 5, 6}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := cssToPx(tc.x, tc.y, tc.w, tc.h, tc.scale); got != tc.want {
				t.Fatalf("cssToPx = %+v, want %+v", got, tc.want)
			}
		})
	}
	// Two viewports that meet in CSS pixels still meet in pixels.
	a := cssToPx(0, 0, 333.3, 10, 1.25)
	b := cssToPx(333.3, 0, 100, 10, 1.25)
	if a.X+a.W != b.X {
		t.Fatalf("gap between neighbours: %+v %+v", a, b)
	}
}

func decodeEmit(t *testing.T, js string) map[string]any {
	t.Helper()
	const head = "window.__qiaoBrowserEmit&&window.__qiaoBrowserEmit("
	if !strings.HasPrefix(js, head) || !strings.HasSuffix(js, ")") {
		t.Fatalf("emit script %q", js)
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(strings.TrimSuffix(strings.TrimPrefix(js, head), ")")), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// The page (dsh-qiao-browser's receive) reads the same fields from Windows
// as from macOS.
func TestWinEmitShape(t *testing.T) {
	s := winTabState{URL: "https://example.com/", Title: "Example", Loading: true, CanGoBack: true, AgentActive: true}
	got := decodeEmit(t, winEmitJS("tab-1", s, nil))
	want := map[string]any{
		"id": "tab-1", "url": "https://example.com/", "title": "Example",
		"loading": true, "canGoBack": true, "canGoForward": false,
		"agentActive": true, "takenOver": false, "remote": "", "remoteAway": "", "profile": "",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("emit = %v\nwant %v", got, want)
	}

	got = decodeEmit(t, winEmitJS("t", winTabState{}, map[string]any{"open": "https://a.example/"}))
	if got["open"] != "https://a.example/" || got["id"] != "t" {
		t.Fatalf("open emit = %v", got)
	}
	got = decodeEmit(t, winEmitJS("t", winTabState{}, map[string]any{"snapshot": ""}))
	if v, ok := got["snapshot"]; !ok || v != "" {
		t.Fatalf("freeze emit = %v", got)
	}
	e, _ := winLoadError(13)
	got = decodeEmit(t, winEmitJS("t", winTabState{}, map[string]any{"error": e}))
	errField, _ := got["error"].(map[string]any)
	if errField["code"] != float64(13) || errField["description"] == "" {
		t.Fatalf("error emit = %v", got)
	}
	// A title cannot break out of the call.
	js := winEmitJS("t", winTabState{Title: `</script>")+alert(1)//`}, nil)
	if decodeEmit(t, js)["title"] != `</script>")+alert(1)//` {
		t.Fatalf("title not kept as data: %s", js)
	}
}

// The agent's state answer decodes into browserState like macOS'.
func TestWinAgentStateShape(t *testing.T) {
	raw := winReplyOK(winAgentState(winTabState{URL: "https://x.example/", Title: "X", CanGoForward: true, Visible: true}))
	var reply struct {
		OK    bool         `json:"ok"`
		Value browserState `json:"value"`
	}
	if err := json.Unmarshal([]byte(raw), &reply); err != nil || !reply.OK {
		t.Fatalf("reply %s: %v", raw, err)
	}
	want := browserState{URL: "https://x.example/", Title: "X", CanGoForward: true, Visible: true}
	if reply.Value != want {
		t.Fatalf("state = %+v, want %+v", reply.Value, want)
	}
}

func TestWinAgentOpWhitelist(t *testing.T) {
	for _, op := range []string{"state", "eval"} {
		if !winAgentOpAllowed(op) {
			t.Errorf("%s not allowed", op)
		}
	}
	// Everything browser_darwin.go answers, and nothing else.
	for _, op := range []string{"click", "hover", "drag", "type", "key", "wheel", "focus", "files", "snapshot", "ocr", "pointer"} {
		if !winAgentOpAllowed(op) {
			t.Errorf("%q not allowed", op)
		}
	}
	for _, op := range []string{"", "EVAL", "unknown"} {
		if winAgentOpAllowed(op) {
			t.Errorf("%q allowed", op)
		}
	}
	if len(winAgentOps) != 15 {
		t.Fatalf("whitelist changed: %v", winAgentOps)
	}
	msg := winUnsupportedOp("unknown")
	if !strings.HasPrefix(msg, "Windows 暂不支持") || !strings.Contains(msg, "unknown") {
		t.Fatalf("unsupported message %q", msg)
	}
	// It reaches the agent as the error itself.
	var reply struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	if err := json.Unmarshal([]byte(winReplyFail(msg)), &reply); err != nil || reply.OK || reply.Error != msg {
		t.Fatalf("fail reply %+v %v", reply, err)
	}
}

// The tabs' data folder survives the cookie purge at launch.
func TestBrowserWebviewDataPathOutsidePurge(t *testing.T) {
	data := browserWebviewDataPath()
	purged := webviewUserDataPath()
	rel, err := filepath.Rel(purged, data)
	if err != nil {
		t.Fatal(err)
	}
	if rel == "." || !strings.HasPrefix(rel, "..") {
		t.Fatalf("%s is inside the purged %s", data, purged)
	}
	if filepath.Dir(data) != filepath.Dir(purged) {
		t.Fatalf("%s not beside %s", data, purged)
	}
}

func TestWinSchemes(t *testing.T) {
	cases := []struct {
		uri, scheme     string
		inline, handoff bool
	}{
		{"https://example.com/", "https", true, false},
		{"HTTP://example.com/", "HTTP", true, false},
		{"about:blank", "about", true, false},
		{"blob:https://a/1", "blob", true, false},
		{"mailto:a@b.c", "mailto", false, true},
		{"tel:+861234", "tel", false, true},
		{"file:///C:/x", "file", false, false},
		{"javascript:alert(1)", "javascript", false, false},
		{"ms-settings:display", "ms-settings", false, false},
		{"", "", false, false},
		{"C:\\x", "C", false, false},
		{"no scheme", "", false, false},
	}
	for _, tc := range cases {
		s := uriScheme(tc.uri)
		if s != tc.scheme || winInlineScheme(s) != tc.inline || winHandoffScheme(s) != tc.handoff {
			t.Errorf("%q: scheme %q inline %v handoff %v", tc.uri, s, winInlineScheme(s), winHandoffScheme(s))
		}
	}
}

func TestWinLoadError(t *testing.T) {
	if _, ok := winLoadError(14); ok {
		t.Fatal("a cancelled navigation is a failure")
	}
	for _, status := range []int{0, 6, 13, 99} {
		e, ok := winLoadError(status)
		if !ok || e["code"] != status || e["description"] == "" {
			t.Errorf("status %d: %v %v", status, e, ok)
		}
	}
}

// A covered tab freezes into a picture (as on macOS) instead of leaving the
// viewport white; no picture means "hide at once".
func TestCDPFreeze(t *testing.T) {
	var params map[string]any
	if err := json.Unmarshal([]byte(cdpFreezeParams), &params); err != nil {
		t.Fatal(err)
	}
	if params["format"] != "jpeg" || params["quality"] != float64(85) || params["clip"] != nil {
		t.Fatalf("params %v", params)
	}
	cases := []struct {
		name, result, want string
	}{
		{"picture", `{"data":"/9j/4AAQ"}`, "data:image/jpeg;base64,/9j/4AAQ"},
		{"empty", `{"data":""}`, ""},
		{"no data", `{}`, ""},
		{"garbage", `nope`, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := cdpFreezeSnapshot(tc.result); got != tc.want {
				t.Fatalf("snapshot %q, want %q", got, tc.want)
			}
		})
	}
	js := winEmitJS("t", winTabState{}, map[string]any{"snapshot": cdpFreezeSnapshot(`{"data":"QUJD"}`)})
	if !strings.Contains(js, `"snapshot":"data:image/jpeg;base64,QUJD"`) {
		t.Fatalf("emit %s", js)
	}
}

// Qiao profile IDs are WebView2 profile names as they are; the default
// profile ("") is WebView2's own "Default".
func TestWinProfileName(t *testing.T) {
	for id, want := range map[string]string{
		"":                                     "Default",
		"0f8fad5b-d9cb-469f-a165-70867728950e": "0f8fad5b-d9cb-469f-a165-70867728950e",
		"0F8FAD5B-D9CB-469F-A165-70867728950E": "0F8FAD5B-D9CB-469F-A165-70867728950E",
		newUUID():                              "",
	} {
		if want == "" {
			want = id
		}
		got, err := winProfileName(id)
		if err != nil || got != want {
			t.Errorf("winProfileName(%q) = %q, %v; want %q", id, got, err, want)
		}
	}
	// Not profile IDs: folder tricks, WebView2's own name (an alias of the
	// default one), names WebView2 refuses or that are not Qiao's.
	for _, id := range []string{
		"Default", "default", "..", "../0f8fad5b-d9cb-469f-a165-70867728950e",
		`0f8fad5b\d9cb-469f-a165-70867728950e`, "0f8fad5b-d9cb-469f-a165-70867728950", // 35
		"0f8fad5b-d9cb-469f-a165-70867728950ee", "0f8fad5b d9cb 469f a165 70867728950e",
		"0f8fad5b-d9cb-469f-a165-70867728950.", "工作号", "x",
	} {
		if got, err := winProfileName(id); err == nil {
			t.Errorf("winProfileName(%q) = %q, want an error", id, got)
		}
	}
	// What makeView falls back to for those, as macOS does.
	if got := winViewProfile("../x"); got != winDefaultProfile {
		t.Fatalf("winViewProfile(bad) = %q", got)
	}
}

func TestWinSwitchPlan(t *testing.T) {
	const a, b = "0f8fad5b-d9cb-469f-a165-70867728950e", "7c9e6679-7425-40de-944b-e07fc1f90ae7"
	for _, c := range []struct {
		from, to, url string
		rebuild       bool
		reload        string
	}{
		// Another profile: a new view, the same address again.
		{a, b, "https://example.com/inbox?x=1#y", true, "https://example.com/inbox?x=1#y"},
		{"", a, "https://example.com/", true, "https://example.com/"},
		// Nothing to load again.
		{a, b, "", true, ""},
		{a, b, "about:blank", true, ""},
		// The same WebView2 profile: the view stays (names ignore case).
		{a, a, "https://example.com/", false, ""},
		{a, strings.ToUpper(a), "https://example.com/", false, ""},
		{"", "", "https://example.com/", false, ""},
	} {
		rebuild, reload := winSwitchPlan(c.from, c.to, c.url)
		if rebuild != c.rebuild || reload != c.reload {
			t.Errorf("winSwitchPlan(%q, %q, %q) = %v, %q; want %v, %q", c.from, c.to, c.url, rebuild, reload, c.rebuild, c.reload)
		}
	}
}

// Deleting a profile moves exactly its tabs, to the new default.
func TestWinProfileMoves(t *testing.T) {
	const gone, keep, def = "0f8fad5b-d9cb-469f-a165-70867728950e", "7c9e6679-7425-40de-944b-e07fc1f90ae7", "16fd2706-8baf-433b-82eb-8c7fada847da"
	tabs := map[string]string{
		"tab-3": gone, "tab-1": gone, "tab-2": keep, "tab-4": def,
		"tab-5": strings.ToUpper(gone), // the same WebView2 profile
	}
	if got := winProfileMoves(tabs, gone, def); !reflect.DeepEqual(got, []string{"tab-1", "tab-3", "tab-5"}) {
		t.Fatalf("moves = %v", got)
	}
	if got := winProfileMoves(tabs, "16fd2706-0000-433b-82eb-8c7fada847da", def); got != nil {
		t.Fatalf("an unused profile moves %v", got)
	}
	// Nothing to move to, or nothing named: no moves.
	if got := winProfileMoves(tabs, gone, gone); got != nil {
		t.Fatalf("moves onto itself: %v", got)
	}
	if got := winProfileMoves(map[string]string{"t": ""}, "", def); got != nil {
		t.Fatalf("the default (\"\") moved: %v", got)
	}
	if got := winProfileMoves(nil, gone, def); got != nil {
		t.Fatalf("no tabs: %v", got)
	}
}

// winTabsNative is the Windows shell as the hub sees it with profiles on:
// tabs on profiles, and dropProfile deciding the moves like winDropProfile.
type winTabsNative struct {
	*fakeNative
	tabs    map[string]string // tab id → profile
	cleared []string
}

func (w *winTabsNative) profilesSupported() bool { return winProfilesSupported }

func (w *winTabsNative) dropProfile(profile, fallback string) {
	for _, id := range winProfileMoves(w.tabs, profile, fallback) {
		w.tabs[id] = fallback
	}
	if name, err := winProfileName(profile); err == nil {
		w.cleared = append(w.cleared, name)
	}
}

// With profilesSupported on, what the page and the agent see follows the
// tabs' real profiles.
func TestWinProfilesSupported(t *testing.T) {
	if !winProfilesSupported {
		t.Fatal("Windows has profiles")
	}
	const p = "0f8fad5b-d9cb-469f-a165-70867728950e"
	// The tab reports its profile; the page's menu ticks it.
	if got := decodeEmit(t, winEmitJS("t", winTabState{Profile: p}, nil)); got["profile"] != p {
		t.Fatalf("emit profile = %v", got["profile"])
	}
	var reply struct {
		Value browserState `json:"value"`
	}
	if err := json.Unmarshal([]byte(winReplyOK(winAgentState(winTabState{Profile: p}))), &reply); err != nil || reply.Value.Profile != p {
		t.Fatalf("agent state profile = %q, %v", reply.Value.Profile, err)
	}

	w := &winTabsNative{fakeNative: &fakeNative{}, tabs: map[string]string{}}
	h := useTestHub(t, w)
	f := w.fakeNative
	h.PageReset(fakeWin{})

	handleBrowserMessage(fakeWin{}, `qiao:browser:{"op":"profiles"}`)
	if last := f.hostJS[len(f.hostJS)-1]; !strings.Contains(last, `"supported":true`) {
		t.Fatalf("pushed %s", last)
	}
	first := h.Profiles().Snapshot().Default
	handleBrowserMessage(fakeWin{}, `qiao:browser:{"op":"profilecreate","name":"小号","id":"tab-1"}`)
	alt, ok := h.Profiles().Lookup("小号")
	if !ok {
		t.Fatal("not created")
	}
	nav := f.navCommands()
	if len(nav) != 1 || nav[0].Op != browserOpProfileSwitch || nav[0].Profile != alt.ID {
		t.Fatalf("commands = %+v", nav)
	}
	if name, err := winProfileName(nav[0].Profile); err != nil || name != alt.ID {
		t.Fatalf("new profile's WebView2 name %q, %v", name, err)
	}
	w.tabs["tab-1"], w.tabs["tab-2"] = alt.ID, first

	// Deleting it: its tab moves to the new default, the other stays, its
	// data is cleared.
	handleBrowserMessage(fakeWin{}, `qiao:browser:{"op":"profiledelete","profile":"`+alt.ID+`"}`)
	def := h.Profiles().Snapshot().Default
	if def != first {
		t.Fatalf("default after delete = %q, want %q", def, first)
	}
	if w.tabs["tab-1"] != first || w.tabs["tab-2"] != first {
		t.Fatalf("tabs after delete = %v", w.tabs)
	}
	if !reflect.DeepEqual(w.cleared, []string{alt.ID}) {
		t.Fatalf("cleared = %v", w.cleared)
	}
	// The last profile stays, and nothing of it is cleared.
	handleBrowserMessage(fakeWin{}, `qiao:browser:{"op":"profiledelete","profile":"`+first+`"}`)
	if len(w.cleared) != 1 || !strings.Contains(f.hostJS[len(f.hostJS)-1], "至少要留一个 profile") {
		t.Fatalf("cleared = %v, pushed %s", w.cleared, f.hostJS[len(f.hostJS)-1])
	}
}

// Placing a view leaves no frame without either the view or the page's
// freeze picture: shown before the window appears, the page told after;
// hidden window first, the view after (or not at all for a cover).
func TestWinPlaceSteps(t *testing.T) {
	for _, c := range []struct {
		show, wasVisible, cover, hasView bool
		want                             []winPlaceStep
	}{
		// Back from a cover or a hidden tab.
		{true, false, false, true, []winPlaceStep{winStepBounds, winStepViewShow, winStepWindowShow, winStepParentMoved, winStepPlaced}},
		// Only moved or resized: nothing new for the page.
		{true, true, false, true, []winPlaceStep{winStepBounds, winStepViewShow, winStepWindowShow, winStepParentMoved}},
		// No view yet: the window still shows (and says so).
		{true, false, false, false, []winPlaceStep{winStepWindowShow, winStepPlaced}},
		// A harness dialog over the tab: the window goes, the view stays live.
		{false, true, true, true, []winPlaceStep{winStepWindowHide}},
		// The tab went away: the view is hidden too, after its window.
		{false, true, false, true, []winPlaceStep{winStepWindowHide, winStepViewHide}},
		{false, false, false, false, []winPlaceStep{winStepWindowHide}},
	} {
		got := winPlaceSteps(c.show, c.wasVisible, c.cover, c.hasView)
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("winPlaceSteps(show=%v, wasVisible=%v, cover=%v, hasView=%v) = %v, want %v", c.show, c.wasVisible, c.cover, c.hasView, got, c.want)
		}
	}
}

// Minimised or closed to the tray, a tab's page is hidden unless the agent
// or a paired device works on it; parked pages live elsewhere.
func TestWinAwayHides(t *testing.T) {
	for _, c := range []struct {
		away, parked, agent, takenOver bool
		remote                         string
		want                           bool
	}{
		{false, false, false, false, "", false},     // on screen
		{true, false, false, false, "", true},       // minimised, idle page
		{true, false, true, false, "", false},       // the agent works on it
		{true, false, true, true, "", true},         // taken over by the user: idle
		{true, false, true, true, "phone", false},   // held by a paired device
		{true, false, false, false, "phone", false}, // held, agent quiet
		{true, true, false, false, "", false},       // parked: not in the harness window
	} {
		got := winAwayHides(c.away, c.parked, winKeepsRendering(c.agent, c.takenOver, c.remote))
		if got != c.want {
			t.Errorf("away=%v parked=%v agent=%v takenOver=%v remote=%q: hides=%v, want %v", c.away, c.parked, c.agent, c.takenOver, c.remote, got, c.want)
		}
	}
}

// The harness window is away while minimised or hidden, back once both end;
// a WM_SIZE of another kind or a plain move changes nothing.
func TestWinHarnessAway(t *testing.T) {
	var a winHarnessAway
	steps := []struct {
		name string
		next func(winHarnessAway) winHarnessAway
		want bool
	}{
		{"minimise", func(a winHarnessAway) winHarnessAway { return a.sized(winSizeMinimised) }, true},
		{"move while minimised", func(a winHarnessAway) winHarnessAway { return a.moved(0x0002 | 0x0001) }, true},
		{"restore", func(a winHarnessAway) winHarnessAway { return a.sized(winSizeRestored) }, false},
		{"close to the tray", func(a winHarnessAway) winHarnessAway { return a.moved(winSWPHideWindow | 0x0001) }, true},
		{"another window maximised", func(a winHarnessAway) winHarnessAway { return a.sized(4) }, true},
		{"minimised while hidden", func(a winHarnessAway) winHarnessAway { return a.sized(winSizeMinimised) }, true},
		{"shown, still minimised", func(a winHarnessAway) winHarnessAway { return a.moved(winSWPShowWindow) }, true},
		{"maximised", func(a winHarnessAway) winHarnessAway { return a.sized(winSizeMaximised) }, false},
	}
	for _, s := range steps {
		a = s.next(a)
		if a.away() != s.want {
			t.Fatalf("%s: away=%v, want %v", s.name, a.away(), s.want)
		}
	}
}

// A hide's cover flag reaches the shell; the page sends it on Windows only.
func TestBrowserHideCover(t *testing.T) {
	req, _, ok := parseBrowserMessage(`qiao:browser:{"op":"hide","id":"tab-1","cover":true}`)
	if !ok || !req.Cover {
		t.Fatalf("cover hide = %+v, %v", req, ok)
	}
	req, _, ok = parseBrowserMessage(`qiao:browser:{"op":"hide","id":"tab-1"}`)
	if !ok || req.Cover {
		t.Fatalf("plain hide = %+v, %v", req, ok)
	}
}

func TestWinHoleRects(t *testing.T) {
	holes := []browserHole{
		{X: 100, Y: 50, W: 200, H: 100, R: 8},   // inside, scaled by 1.5
		{X: 0, Y: 0, W: 120, H: 70, R: 0},       // straddles the top-left corner
		{X: 900, Y: 50, W: 50, H: 50, R: 4},     // right of the window
		{X: 80, Y: 40, W: 2000, H: 2000, R: 12}, // covers it all
	}
	got := winHoleRects(holes, 80, 40, 1.5, 600, 300)
	// Overlays running past the window stay whole (negative / oversized),
	// so their corners outside it do not notch the window's edge.
	want := []winCut{
		{X: 30, Y: 15, W: 300, H: 150, D: 24},
		{X: -120, Y: -60, W: 180, H: 105, D: 0},
		{X: 0, Y: 0, W: 3000, H: 3000, D: 36},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("winHoleRects = %+v, want %+v", got, want)
	}
}

func TestBrowserHoles(t *testing.T) {
	got, ok := browserHoles([][]float64{{1, 2, 30, 40, 100}, {5, 5, 0, 10, 2}})
	if !ok || len(got) != 1 || got[0] != (browserHole{X: 1, Y: 2, W: 30, H: 40, R: 15}) {
		t.Fatalf("browserHoles = %+v, %v", got, ok)
	}
	for _, bad := range [][][]float64{{{1, 2, 3}}, make([][]float64, browserMaxHoles+1)} {
		if _, ok := browserHoles(bad); ok {
			t.Fatalf("browserHoles(%v) accepted", bad)
		}
	}
	req, matched, ok := parseBrowserMessage(browserPrefix + `{"op":"clip","id":"t1","holes":[[1,2,3,4,0]],"seq":3}`)
	if !matched || !ok || req.Seq != 3 || len(req.Holes) != 1 {
		t.Fatalf("clip parse = %+v %v %v", req, matched, ok)
	}
}

func TestBrowserTabZoom(t *testing.T) {
	// 100%: bit-identical to the scale and size the tab had before the zoom
	// existed, whatever devicePixelRatio carries.
	for _, scale := range []float64{1, 1.25, 1.5, 1.875, 2.5} {
		for _, zoom := range []float64{0, 1} {
			if got := browserPointerScale(scale, zoom); got != scale {
				t.Errorf("pointer scale %v at zoom %v = %v", scale, zoom, got)
			}
		}
	}
	if w, h := browserPageSize(813.4, 611.7, 1); w != 813.4 || h != 611.7 {
		t.Errorf("page size at 1 = %v×%v", w, h)
	}
	if w, h := browserHarnessSize(1000, 800, 0); w != 1000 || h != 800 {
		t.Errorf("harness size at 0 = %v×%v", w, h)
	}
	// Windows text size 125% on a 100% screen, Qiao's zoom untouched: the
	// page reports devicePixelRatio 1.25 and so does the tab's page (same
	// rasterization scale); nothing is taken for a zoom.
	scale := browserScale(1.25, 96)
	if got := browserPointerScale(scale, 1); got != 1.25 {
		t.Errorf("text-size pointer scale = %v, want 1.25", got)
	}
	if w, _ := browserPageSize(800, 600, 1); w != 800 {
		t.Errorf("text-size page width = %v, want 800", w)
	}
	// 界面大小 125% on a 150% screen: the harness rectangle and the tab's page
	// come to the same physical pixels.
	scale = browserScale(1.875, 144)
	r := cssToPx(100, 40, 800, 600, scale)
	pageW, _ := browserPageSize(800, 600, 1.25)
	if pageW != 1000 {
		t.Errorf("page width %v, want 1000", pageW)
	}
	ps := browserPointerScale(scale, 1.25)
	if ps != 1.5 {
		t.Errorf("pointer scale %v, want 1.5", ps)
	}
	if px := int32(pageW*ps + 0.5); px != r.W {
		t.Errorf("page width %v CSS → %d px, harness rect %d px", pageW, px, r.W)
	}
	if w, h := browserHarnessSize(1000, 750, 1.25); w != 800 || h != 600 {
		t.Errorf("harness size = %v×%v", w, h)
	}
	// Implausible zoom or scale.
	for _, z := range []float64{-1, 40} {
		if got := browserTabZoom(z); got != 1 {
			t.Errorf("browserTabZoom(%v) = %v", z, got)
		}
	}
	if got := browserPointerScale(0, 1.25); got != 1 {
		t.Errorf("no scale: %v", got)
	}
}

// Every agent op the macOS shell answers is let through on Windows too: a new
// op added to browser_darwin.go alone (hover was) would come back on Windows
// as unsupported. chooser is macOS-only so far (remote file chooser).
func TestWinAgentOpsCoverDarwin(t *testing.T) {
	src, err := os.ReadFile("browser_darwin.go")
	if err != nil {
		t.Fatal(err)
	}
	ops := regexp.MustCompile(`\[op isEqualToString:@"([A-Za-z]+)"\]`).FindAllStringSubmatch(string(src), -1)
	if len(ops) < 10 {
		t.Fatalf("found only %d ops in browser_darwin.go", len(ops))
	}
	for _, m := range ops {
		if m[1] == "chooser" {
			continue
		}
		if !winAgentOpAllowed(m[1]) {
			t.Errorf("macOS answers %q, Windows turns it away (winAgentOps)", m[1])
		}
	}
}

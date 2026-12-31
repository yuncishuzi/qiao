package browserhub

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"
)

// remoteHub: a hub with session s1 bound to tab-1, whose page plays a tab
// that a remotehold command marks held by that device (and takenOver says
// whether anyone holds it).
func remoteHub(t *testing.T, local bool) (*agentHub, *fakeNative) {
	t.Helper()
	h, f := newTestHub(nil)
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch op {
		case "state":
			f.mu.Lock()
			remote := ""
			took := false
			for _, c := range f.commands {
				switch c.Op {
				case browserOpRemoteHold:
					remote, took = c.Name, false
				case browserOpHandBack:
					remote, took = "", false
				case browserOpTakeOver:
					// The user at the computer takes it (as the native view does).
					remote, took = "", true
				}
			}
			f.mu.Unlock()
			return ok(browserState{URL: "https://a.com/", Visible: true, TakenOver: remote != "" || local || took, Remote: remote})
		case "snapshot":
			return ok(map[string]any{"data": testJPEG(t, 2000, 1000), "width": 2000, "height": 1000, "viewWidth": 1000.0})
		}
		return ok(map[string]any{"method": "native"})
	}
	h.mu.Lock()
	h.views["s1"] = "tab-1"
	h.mu.Unlock()
	return h, f
}

func testJPEG(t *testing.T, w, h int) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{uint8(x), uint8(y), 128, 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

func TestRemoteHoldMarksTheTabHeldByTheDevice(t *testing.T) {
	h, f := remoteHub(t, false)
	got, err := h.remote(context.Background(), "s1", "hold", remoteArgs{Device: "我的 iPhone"})
	if err != nil {
		t.Fatal(err)
	}
	s := got.(map[string]any)["state"].(browserState)
	if !s.TakenOver || s.Remote != "我的 iPhone" {
		t.Fatalf("state after hold: %+v", s)
	}
	f.mu.Lock()
	c := f.commands[len(f.commands)-1]
	f.mu.Unlock()
	if c.Op != browserOpRemoteHold || c.ID != "tab-1" || c.Name != "我的 iPhone" {
		t.Fatalf("hold sent %+v", c)
	}
}

func TestRemoteInputNeedsTheHold(t *testing.T) {
	x, y := 10.0, 20.0
	h, _ := remoteHub(t, false)
	if _, err := h.remote(context.Background(), "s1", "tap", remoteArgs{X: &x, Y: &y}); !errors.Is(err, errRemoteNotHeld) {
		t.Fatalf("tap before hold: %v", err)
	}
	// Taken over by the user at the computer: the device lost it.
	h, _ = remoteHub(t, true)
	if _, err := h.remote(context.Background(), "s1", "tap", remoteArgs{X: &x, Y: &y}); !errors.Is(err, errRemoteTaken) {
		t.Fatalf("tap while held at the computer: %v", err)
	}
	if _, err := h.remote(context.Background(), "nobody", "frame", remoteArgs{}); !errors.Is(err, errRemoteNoTab) {
		t.Fatalf("frame of a session with no tab: %v", err)
	}
}

func TestRemoteTapIsTheDevicesHandNotTheAgents(t *testing.T) {
	x, y := 120.0, 340.0
	h, f := remoteHub(t, false)
	if _, err := h.remote(context.Background(), "s1", "hold", remoteArgs{Device: "phone"}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.remote(context.Background(), "s1", "tap", remoteArgs{X: &x, Y: &y}); err != nil {
		t.Fatal(err)
	}
	// The click, then a look at what took focus (the device's keyboard goes by it): the state, and
	// with a shell that does not keep the focus, the small probe — never the whole agent script.
	ops := f.seen()
	if len(ops) < 3 || ops[len(ops)-3] != "click" || ops[len(ops)-2] != "state" || ops[len(ops)-1] != "eval:raw" {
		t.Fatalf("ops: %v", ops)
	}
	for _, op := range f.commandOps() {
		if strings.HasPrefix(op, browserOpAgentOn+" ") {
			t.Fatalf("a remote tap lit the agent's glow: %v", f.commandOps())
		}
	}
	h.mu.Lock()
	awaiting := h.awaiting["tab-1"]
	h.mu.Unlock()
	if awaiting != "" {
		t.Fatal("a remote tap counted as a refused agent action")
	}
}

func TestRemoteKeysAndText(t *testing.T) {
	h, f := remoteHub(t, false)
	ctx := context.Background()
	if _, err := h.remote(ctx, "s1", "hold", remoteArgs{Device: "phone"}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.remote(ctx, "s1", "key", remoteArgs{Key: "a"}); err == nil {
		t.Fatal("a printable key went through key")
	}
	if _, err := h.remote(ctx, "s1", "key", remoteArgs{Key: "Enter"}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.remote(ctx, "s1", "text", remoteArgs{Text: "验证码 123456"}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.remote(ctx, "s1", "text", remoteArgs{Text: strings.Repeat("字", remoteTextMax+1)}); err == nil {
		t.Fatal("over-long text went through")
	}
	got := strings.Join(f.seen(), " ")
	if !strings.Contains(got, "key") || !strings.Contains(got, "type") {
		t.Fatalf("ops: %s", got)
	}
}

func TestRemoteFrameScalesAndSkipsTheSameFrame(t *testing.T) {
	h, _ := remoteHub(t, false)
	ctx := context.Background()
	got, err := h.remote(ctx, "s1", "frame", remoteArgs{MaxWidth: 720})
	if err != nil {
		t.Fatal(err)
	}
	m := got.(map[string]any)
	if m["width"] != 720 || m["height"] != 360 || m["viewWidth"] != 1000.0 || m["viewHeight"] != 500.0 {
		t.Fatalf("frame: width %v height %v view %v×%v", m["width"], m["height"], m["viewWidth"], m["viewHeight"])
	}
	raw, _ := base64.StdEncoding.DecodeString(m["data"].(string))
	img, err := jpeg.Decode(bytes.NewReader(raw))
	if err != nil || img.Bounds().Dx() != 720 {
		t.Fatalf("frame data: %v %v", err, img)
	}
	again, err := h.remote(ctx, "s1", "frame", remoteArgs{After: m["hash"].(string)})
	if err != nil {
		t.Fatal(err)
	}
	if a := again.(map[string]any); a["same"] != true || a["data"] != nil {
		t.Fatalf("an unchanged frame came back whole: same=%v", a["same"])
	}
}

func TestRemoteReleaseHandsBackAndWakesTheWaitingAgent(t *testing.T) {
	h, f := remoteHub(t, false)
	ctx := context.Background()
	if _, err := h.remote(ctx, "s1", "hold", remoteArgs{Device: "phone"}); err != nil {
		t.Fatal(err)
	}
	// The Bot tried to click meanwhile and was refused.
	if _, err := h.call(ctx, "s1", "click", agentArgs{Ref: "@e1"}); !errors.Is(err, errTakenOver) {
		t.Fatalf("agent click while the phone holds the tab: %v", err)
	}
	got, err := h.remote(ctx, "s1", "release", remoteArgs{})
	if err != nil {
		t.Fatal(err)
	}
	out := got.(map[string]any)
	if s := out["state"].(browserState); s.TakenOver || s.Remote != "" {
		t.Fatalf("state after release: %+v", s)
	}
	if out["waited"] != true {
		t.Fatalf("the agent waited, but release says %v", out["waited"])
	}
	if out["session"] != "s1" {
		t.Fatalf("release names %v as the waiting session", out["session"])
	}
	// qiao-bot tells the Bot; the harness page is not asked to (it may not be on screen).
	f.mu.Lock()
	js := strings.Join(f.hostJS, "\n")
	f.mu.Unlock()
	if strings.Contains(js, "__qiaoBrowserResume") {
		t.Fatalf("told through the page as well: %s", js)
	}
	again, _ := h.remote(ctx, "s1", "hold", remoteArgs{Device: "phone"})
	_ = again
	if out2, _ := h.remote(ctx, "s1", "release", remoteArgs{}); out2.(map[string]any)["waited"] != false {
		t.Fatal("a release nobody waited for says waited")
	}
}

func TestRemoteOpsOverTheLoopbackEndpoint(t *testing.T) {
	h, _ := remoteHub(t, false)
	srv := httptest.NewServer(h.handler("tok"))
	defer srv.Close()
	body, _ := json.Marshal(map[string]any{"session": "s1", "op": "remote-hold", "remote": map[string]any{"device": "pad"}})
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/browser", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer tok")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out struct {
		OK    bool `json:"ok"`
		Value struct {
			State browserState `json:"state"`
		} `json:"value"`
		Error string `json:"error"`
	}
	_ = json.NewDecoder(res.Body).Decode(&out)
	if !out.OK || out.Value.State.Remote != "pad" {
		t.Fatalf("remote-hold over HTTP: %+v", out)
	}
}

func TestShrinkKeepsSmallFramesAndAverages(t *testing.T) {
	small := image.NewRGBA(image.Rect(0, 0, 100, 50))
	if shrink(small, 720) != image.Image(small) {
		t.Fatal("a frame narrower than maxWidth was resampled")
	}
	img := image.NewRGBA(image.Rect(0, 0, 4, 2))
	for x := 0; x < 4; x++ {
		v := uint8(0)
		if x%2 == 1 {
			v = 200
		}
		img.Set(x, 0, color.RGBA{v, v, v, 255})
		img.Set(x, 1, color.RGBA{v, v, v, 255})
	}
	out := shrink(img, 2).(*image.RGBA)
	if out.Bounds().Dx() != 2 || out.Bounds().Dy() != 1 || out.Pix[0] != 100 {
		t.Fatalf("shrink: %v %v", out.Bounds(), out.Pix[:4])
	}
}

// §27: background pages open at the Bot column's page size the harness
// page reports (botsize), 16:9 by default.
func TestBackgroundPagesOpenAtTheColumnsSize(t *testing.T) {
	h, f := newTestHub(nil)
	m := &modePage{url: "https://a.com/", visible: true}
	f.answer = m.answer
	f.bind = func(req int64, _, _ string) { h.pageBindFailed(req, "other-session") }
	if defaultBotW*9/16 != defaultBotH {
		t.Fatalf("default %v×%v is not 16:9", defaultBotW, defaultBotH)
	}
	// The page's botsize message (its checks: internal/app browser_hub_test.go).
	h.setBotSize(960, 540, 0)
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://a.com/"}); err != nil {
		t.Fatal(err)
	}
	nav := f.navCommands()
	if len(nav) == 0 || nav[0].Op != browserOpBackground || nav[0].W != 960 || nav[0].H != 540 {
		t.Fatalf("commands %+v", nav)
	}
}

// The popover width the user set survives a restart: kept in a file, handed
// to the next fresh page (§27).
func TestBotPopoverWidthIsKeptForTheNextRun(t *testing.T) {
	h, _ := newTestHub(nil)
	h.setBotSize(983, 553, 1000)
	h2, f2 := newTestHub(nil)
	h2.sizeFile = h.sizeFile
	h2.sizeLoaded = false
	h2.pageReset(fakeWin{})
	f2.mu.Lock()
	js := strings.Join(f2.hostJS, "\n")
	f2.mu.Unlock()
	if !strings.Contains(js, `__qiaoBrowserBotSize({"pref":1000})`) {
		t.Fatalf("the fresh page was not told: %s", js)
	}
	if w, ht := h2.botSize(); w != 983 || ht != 553 {
		t.Fatalf("background size %v×%v", w, ht)
	}
}

// A remote press-and-drag goes step by step, so the page follows the finger (§27).
func TestRemotePointerStepsGoStraightToThePage(t *testing.T) {
	h, f := remoteHub(t, false)
	ctx := context.Background()
	if _, err := h.remote(ctx, "s1", "hold", remoteArgs{Device: "phone"}); err != nil {
		t.Fatal(err)
	}
	x, y := 30.0, 40.0
	for _, phase := range []string{"down", "move", "up"} {
		if _, err := h.remote(ctx, "s1", "pointer", remoteArgs{Phase: phase, X: &x, Y: &y}); err != nil {
			t.Fatalf("%s: %v", phase, err)
		}
	}
	if _, err := h.remote(ctx, "s1", "pointer", remoteArgs{Phase: "hover", X: &x, Y: &y}); err == nil {
		t.Fatal("an unknown phase went through")
	}
	n := 0
	for _, op := range f.seen() {
		if op == "pointer" {
			n++
		}
	}
	if n != 3 {
		t.Fatalf("pointer ops: %v", f.seen())
	}
}

// A file chooser the page opened while the phone holds the tab waits for the
// phone's pick: files answers it with checked paths on this computer.
func TestRemoteFilesAnswerTheWaitingChooser(t *testing.T) {
	dir := t.TempDir()
	a, b := dir+"/a.pdf", dir+"/b.png"
	for _, p := range []string{a, b} {
		if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	h, f := newTestHub(nil)
	var chooser *browserChooser
	var picked []any
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch op {
		case "state":
			return ok(browserState{URL: "https://a.com/", Visible: true, TakenOver: true, Remote: "phone", Chooser: chooser})
		case "chooser":
			picked, _ = args["paths"].([]any)
			chooser = nil
		}
		return ok(map[string]any{})
	}
	h.mu.Lock()
	h.views["s1"] = "tab-1"
	h.mu.Unlock()
	ctx := context.Background()
	if _, err := h.remote(ctx, "s1", "files", remoteArgs{Paths: []string{a}}); err == nil || !strings.HasPrefix(err.Error(), "remote/no-chooser") {
		t.Fatalf("no chooser waiting: %v", err)
	}
	chooser = &browserChooser{}
	for name, paths := range map[string][]string{
		"two for one": {a, b},
		"relative":    {"a.pdf"},
		"missing":     {dir + "/gone.txt"},
		"a folder":    {dir},
	} {
		if _, err := h.remote(ctx, "s1", "files", remoteArgs{Paths: paths}); err == nil {
			t.Fatalf("%s went through", name)
		}
	}
	if _, err := h.remote(ctx, "s1", "files", remoteArgs{Paths: []string{b}}); err != nil {
		t.Fatal(err)
	}
	if len(picked) != 1 || picked[0] != b || chooser != nil {
		t.Fatalf("picked %v, chooser %v", picked, chooser)
	}
	chooser = &browserChooser{Multiple: true, Directories: true}
	if _, err := h.remote(ctx, "s1", "files", remoteArgs{Paths: []string{a, dir}}); err != nil || len(picked) != 2 {
		t.Fatalf("several with a folder: %v %v", err, picked)
	}
	chooser = &browserChooser{}
	if _, err := h.remote(ctx, "s1", "files", remoteArgs{}); err != nil || len(picked) != 0 {
		t.Fatalf("cancel: %v %v", err, picked)
	}
}

// sizeCommands lists the remotesize commands sent so far, as "id w×h".
func (f *fakeNative) sizeCommands() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []string
	for _, c := range f.commands {
		if c.Op == browserOpRemoteSize {
			out = append(out, fmt.Sprintf("%s %v×%v", c.ID, c.W, c.H))
		}
	}
	return out
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// Open on the device at all (only watching too) is enough (user 12-11:
// once the phone is there, its size wins).
func TestRemoteSizeLaysThePageOutWhileTheDeviceIsOpen(t *testing.T) {
	h, f := remoteHub(t, false)
	ctx := context.Background()
	if _, err := h.remote(ctx, "s1", "size", remoteArgs{W: 1200, H: 675, Device: "iPhone"}); err != nil {
		t.Fatalf("size while watching: %v", err)
	}
	if _, err := h.remote(ctx, "s1", "hold", remoteArgs{Device: "MacBook"}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.remote(ctx, "s1", "size", remoteArgs{W: 1199.6, H: 674.4}); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []remoteArgs{{W: 100, H: 675}, {W: 1200, H: 5000}, {W: math.NaN(), H: 675}, {}} {
		if _, err := h.remote(ctx, "s1", "size", bad); err == nil {
			t.Fatalf("size %+v was taken", bad)
		}
	}
	if got := f.sizeCommands(); !slices.Equal(got, []string{"tab-1 1200×675", "tab-1 1200×674"}) {
		t.Fatalf("size commands: %v", got)
	}
	// Handed back: the page's own size first, then the hand-back.
	if _, err := h.remote(ctx, "s1", "release", remoteArgs{}); err != nil {
		t.Fatal(err)
	}
	ops := f.commandOps()
	if got := f.sizeCommands(); !slices.Equal(got, []string{"tab-1 1200×675", "tab-1 1200×674", "tab-1 0×0"}) {
		t.Fatalf("size commands after release: %v", got)
	}
	if ops[len(ops)-2] != browserOpRemoteSize+" tab-1" || ops[len(ops)-1] != browserOpHandBack+" tab-1" {
		t.Fatalf("release order: %v", ops)
	}
	h.mu.Lock()
	left := len(h.remoteSized)
	h.mu.Unlock()
	if left != 0 {
		t.Fatalf("%d leases left after release", left)
	}
}

func TestRemoteSizeEndsWhenTakenBackAtTheComputer(t *testing.T) {
	h, f := remoteHub(t, false)
	ctx := context.Background()
	if _, err := h.remote(ctx, "s1", "hold", remoteArgs{Device: "MacBook"}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.remote(ctx, "s1", "size", remoteArgs{W: 1400, H: 788}); err != nil {
		t.Fatal(err)
	}
	// The user at the computer takes the tab (the shell puts the size back
	// itself); the device's next frame finds it gone and drops the lease.
	f.Command(nil, browserRequest{Op: browserOpTakeOver, ID: "tab-1"})
	if _, err := h.remote(ctx, "s1", "frame", remoteArgs{}); err != nil {
		t.Fatal(err)
	}
	if got := f.sizeCommands(); !slices.Equal(got, []string{"tab-1 1400×788", "tab-1 0×0"}) {
		t.Fatalf("size commands: %v", got)
	}
	// Only once.
	if _, err := h.remote(ctx, "s1", "frame", remoteArgs{}); err != nil {
		t.Fatal(err)
	}
	if got := f.sizeCommands(); len(got) != 2 {
		t.Fatalf("size commands: %v", got)
	}
}

func TestRemoteSizeEndsWhenTheDeviceGoesQuiet(t *testing.T) {
	h, f := remoteHub(t, false)
	h.remoteSizeIdle = 1500 * time.Millisecond // long enough for a slow machine between two requests
	ctx := context.Background()
	if _, err := h.remote(ctx, "s1", "hold", remoteArgs{Device: "MacBook"}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.remote(ctx, "s1", "size", remoteArgs{W: 1400, H: 788}); err != nil {
		t.Fatal(err)
	}
	// Frames keep it: the device is still looking.
	for until := time.Now().Add(2 * time.Second); time.Now().Before(until); {
		time.Sleep(50 * time.Millisecond)
		if _, err := h.remote(ctx, "s1", "frame", remoteArgs{}); err != nil {
			t.Fatal(err)
		}
	}
	if got := f.sizeCommands(); len(got) != 1 {
		t.Fatalf("restored while the device was still pulling frames: %v", got)
	}
	// Nothing from it for a while: the page goes back to its own size; the
	// hold itself stays longer (remoteHoldIdle; the computer's 收回 or the
	// device's 交还 end it sooner).
	waitFor(t, "the page's own size back", func() bool { return len(f.sizeCommands()) == 2 })
	if got := f.sizeCommands(); got[1] != "tab-1 0×0" {
		t.Fatalf("size commands: %v", got)
	}
	if ops := f.commandOps(); slices.Contains(ops, browserOpHandBack+" tab-1") {
		t.Fatalf("quiet device lost the hold: %v", ops)
	}
}

func TestRemoteHoldEndsWhenTheDeviceGoesQuiet(t *testing.T) {
	h, f := remoteHub(t, false)
	h.remoteHoldIdle = 1500 * time.Millisecond // long enough for a slow machine between two requests
	ctx := context.Background()
	if _, err := h.remote(ctx, "s1", "hold", remoteArgs{Device: "phone"}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.remote(ctx, "s1", "size", remoteArgs{W: 1400, H: 788}); err != nil {
		t.Fatal(err)
	}
	// The device keeps asking: it keeps the hold.
	for until := time.Now().Add(2 * time.Second); time.Now().Before(until); {
		time.Sleep(50 * time.Millisecond)
		if _, err := h.remote(ctx, "s1", "state", remoteArgs{}); err != nil {
			t.Fatal(err)
		}
	}
	if ops := f.commandOps(); slices.Contains(ops, browserOpHandBack+" tab-1") {
		t.Fatalf("handed back while the device was still asking: %v", ops)
	}
	// Gone quiet (offline, app closed): the page's own size, then handed back.
	waitFor(t, "the hand-back", func() bool { return slices.Contains(f.commandOps(), browserOpHandBack+" tab-1") })
	ops := f.commandOps()
	if ops[len(ops)-2] != browserOpRemoteSize+" tab-1" || ops[len(ops)-1] != browserOpHandBack+" tab-1" {
		t.Fatalf("expiry order: %v", ops)
	}
	// The device comes back: it finds the tab not held, and holds it again.
	if _, err := h.remote(ctx, "s1", "frame", remoteArgs{}); err != nil {
		t.Fatal(err)
	}
	x, y := 1.0, 2.0
	if _, err := h.remote(ctx, "s1", "tap", remoteArgs{X: &x, Y: &y}); !errors.Is(err, errRemoteNotHeld) {
		t.Fatalf("tap after the hold ended: %v", err)
	}
	got, err := h.remote(ctx, "s1", "hold", remoteArgs{Device: "phone"})
	if err != nil {
		t.Fatal(err)
	}
	if s := got.(map[string]any)["state"].(browserState); s.Remote != "phone" {
		t.Fatalf("state after holding again: %+v", s)
	}
	h.mu.Lock()
	held := h.remoteHeld["tab-1"] != nil
	h.mu.Unlock()
	if !held {
		t.Fatal("no hold lease after holding again")
	}
}

func TestRemoteHoldLeaseGoesWithTheHold(t *testing.T) {
	h, f := remoteHub(t, false)
	h.remoteHoldIdle = 100 * time.Millisecond
	ctx := context.Background()
	if _, err := h.remote(ctx, "s1", "hold", remoteArgs{Device: "phone"}); err != nil {
		t.Fatal(err)
	}
	// Taken back at the computer: the device's next frame drops the lease,
	// and nothing is handed back later on its behalf.
	f.Command(nil, browserRequest{Op: browserOpTakeOver, ID: "tab-1"})
	if _, err := h.remote(ctx, "s1", "frame", remoteArgs{}); err != nil {
		t.Fatal(err)
	}
	// Released by the device: no lease either.
	if _, err := h.remote(ctx, "s1", "hold", remoteArgs{Device: "phone"}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.remote(ctx, "s1", "release", remoteArgs{}); err != nil {
		t.Fatal(err)
	}
	h.mu.Lock()
	left := len(h.remoteHeld)
	h.mu.Unlock()
	if left != 0 {
		t.Fatalf("%d hold leases left", left)
	}
	before := len(f.commandOps())
	time.Sleep(250 * time.Millisecond)
	if ops := f.commandOps(); len(ops) != before {
		t.Fatalf("commands after the hold ended: %v", ops[before:])
	}
}

func TestPageEditingFromTheShellOrASmallProbe(t *testing.T) {
	h, f := newTestHub(nil)
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	yes := true
	// The shell keeps it (macOS): no page call.
	if !h.pageEditing(context.Background(), "tab-1", browserState{Editing: &yes}) || len(f.seen()) != 0 {
		t.Fatalf("shell state not used: %v", f.seen())
	}
	// Without it: the probe; the focus in a cross-origin frame asks the frames, with the probe too.
	var frameBody string
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch {
		case op == "eval":
			return ok(map[string]any{"editing": false, "crossFrame": true})
		case op == "frames":
			return ok([]frameRef{{ID: "f1", URL: "https://idmsa.apple.com/"}})
		case op == "evalFrame":
			frameBody, _ = args["body"].(string)
			return ok(map[string]any{"editing": true})
		}
		return ok(map[string]any{})
	}
	if !h.pageEditing(context.Background(), "tab-1", browserState{}) {
		t.Fatal("focus in the frame not seen")
	}
	if frameBody != focusProbe {
		t.Fatal("the frame got more than the small probe")
	}
	// Two frames keep a focused field (the focus left one): only the one whose document has the focus counts.
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch op {
		case "eval":
			return ok(map[string]any{"editing": false, "crossFrame": true})
		case "frames":
			return ok([]frameRef{{ID: "f1"}, {ID: "f2"}})
		case "evalFrame":
			return ok(map[string]any{"editing": true, "here": false})
		}
		return ok(map[string]any{})
	}
	if h.pageEditing(context.Background(), "tab-1", browserState{}) {
		t.Fatal("two frames that lost the focus taken for a focused field")
	}
	// The top page names the focused frame: only that one counts, whatever the others keep.
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch op {
		case "eval":
			return ok(map[string]any{"editing": false, "crossFrame": true, "src": "https://idmsa.apple.com/signin?x=1"})
		case "frames":
			return ok([]frameRef{{ID: "f1"}, {ID: "f2"}})
		case "evalFrame":
			if args["frame"] == "f1" {
				return ok(map[string]any{"editing": true, "href": "https://ads.example/a"})
			}
			return ok(map[string]any{"editing": false, "href": "https://idmsa.apple.com/signin?x=2"})
		}
		return ok(map[string]any{})
	}
	if h.pageEditing(context.Background(), "tab-1", browserState{}) {
		t.Fatal("a frame the focus is not in counted")
	}
	f.answer = func(op, agentOp string, args map[string]any) string {
		if op == "eval" {
			return ok(map[string]any{"editing": false, "crossFrame": false})
		}
		t.Fatalf("asked %s without a cross-origin focus", op)
		return ""
	}
	if h.pageEditing(context.Background(), "tab-1", browserState{}) {
		t.Fatal("editing without a focused field")
	}
}

func TestFrameEditingAmongFramesOfOneAddress(t *testing.T) {
	card := "https://pay.example/hosted-fields.html#card"
	expiry := "https://pay.example/hosted-fields.html#expiry"
	frames := []focusOut{{Href: card}, {Href: expiry, Editing: true}}
	// The whole address names the expiry frame, even though the card frame comes first.
	if !frameEditing(expiry, frames) {
		t.Fatal("the focused frame of a shared address not found")
	}
	// Only origin and path match (the frames moved on in their hash): judged among the two.
	if !frameEditing("https://pay.example/hosted-fields.html", frames) {
		t.Fatal("one focused field among frames of one path not taken")
	}
	// Two keep a field, one has the focus.
	both := []focusOut{{Href: card, Editing: true}, {Href: expiry, Editing: true, Here: true}}
	if !frameEditing("https://pay.example/hosted-fields.html", both) {
		t.Fatal("the frame with the focus not taken")
	}
	if frameEditing("https://pay.example/hosted-fields.html", []focusOut{{Href: card, Editing: true}, {Href: expiry, Editing: true}}) {
		t.Fatal("two frames keeping a field without the focus taken for editing")
	}
	// A single match settles it, whatever the others keep.
	if frameEditing("https://login.example/", []focusOut{{Href: "https://login.example/"}, {Href: "https://ads.example/", Editing: true}}) {
		t.Fatal("a frame the focus is not in counted")
	}
}

// A tab opened by hand in an Agent session's sidebar (user 12-11): a device
// watching that session sees it, while the agent's own tools still do not.
func TestRemoteFallsBackToTheTabTheSidebarShows(t *testing.T) {
	h, _ := remoteHub(t, false)
	if _, err := h.remote(context.Background(), "s2", "state", remoteArgs{}); err != errRemoteNoTab {
		t.Fatalf("nothing shown: %v", err)
	}
	h.pageShown("s2", "tab-9", true)
	if _, err := h.remote(context.Background(), "s2", "state", remoteArgs{}); err != nil {
		t.Fatalf("shown tab: %v", err)
	}
	if _, err := h.viewFor("s2"); err == nil {
		t.Fatal("the agent's tools must not get the user's own tab")
	}
	// The agent's bound tab wins over the one shown.
	h.pageShown("s1", "tab-9", true)
	if view, _ := h.remoteViewFor("s1"); view != "tab-1" {
		t.Fatalf("bound tab first, got %q", view)
	}
	// Another tab shown later, then the first one hidden: the later one stays.
	h.pageShown("s2", "tab-8", true)
	h.pageShown("s2", "tab-9", false)
	if view, _ := h.remoteViewFor("s2"); view != "tab-8" {
		t.Fatalf("got %q", view)
	}
	h.pageShown("s2", "tab-8", false)
	h.pageUnbind("tab-9")
	if _, err := h.remoteViewFor("s2"); err == nil {
		t.Fatal("nothing shown any more")
	}
}

// Closed without holding: unsize puts the page back at once.
func TestRemoteUnsizeAfterWatching(t *testing.T) {
	h, f := remoteHub(t, false)
	ctx := context.Background()
	if _, err := h.remote(ctx, "s1", "size", remoteArgs{W: 400, H: 700, Device: "iPhone"}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.remote(ctx, "s1", "frame", remoteArgs{}); err != nil {
		t.Fatal(err)
	}
	if got := f.sizeCommands(); !slices.Equal(got, []string{"tab-1 400×700"}) {
		t.Fatalf("watching keeps the size: %v", got)
	}
	if _, err := h.remote(ctx, "s1", "unsize", remoteArgs{}); err != nil {
		t.Fatal(err)
	}
	if got := f.sizeCommands(); !slices.Equal(got, []string{"tab-1 400×700", "tab-1 0×0"}) {
		t.Fatalf("unsize: %v", got)
	}
}

// Pinched out on the phone (user 12-11): the page's zoom, only at a device's size.
func TestRemoteZoomOnlyAtTheDevicesSize(t *testing.T) {
	h, f := remoteHub(t, false)
	ctx := context.Background()
	if _, err := h.remote(ctx, "s1", "zoom", remoteArgs{Zoom: 0.6}); err == nil {
		t.Fatal("zoom before size was taken")
	}
	if _, err := h.remote(ctx, "s1", "size", remoteArgs{W: 400, H: 700, Device: "iPhone"}); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []float64{0.2, 1.5, 0} {
		if _, err := h.remote(ctx, "s1", "zoom", remoteArgs{Zoom: bad}); err == nil {
			t.Fatalf("zoom %v was taken", bad)
		}
	}
	if _, err := h.remote(ctx, "s1", "zoom", remoteArgs{Zoom: 0.6}); err != nil {
		t.Fatal(err)
	}
	found := false
	for _, op := range f.commandOps() {
		if op == browserOpRemoteZoom+" tab-1" {
			found = true
		}
	}
	if !found {
		t.Fatalf("no zoom command: %v", f.commandOps())
	}
}

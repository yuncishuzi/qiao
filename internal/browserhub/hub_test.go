package browserhub

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeWin stands in for the harness window; the hub only passes it along.
type fakeWin struct{ Window }

// fakeNative plays the harness page (binding tabs) and the WKWebView
// (answering ops) for the hub.
type fakeNative struct {
	hub *agentHub

	mu       sync.Mutex
	bind     func(req int64, session, url string) // nil: bind "tab-1" fresh
	answer   func(op, agentOp string, args map[string]any) string
	ops      []string
	commands []browserRequest
	opened   []string
	hostJS   []string
	dropped  []string
}

func (f *fakeNative) ProfilesSupported() bool { return true }

func (f *fakeNative) DropProfile(profile, fallback string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.dropped = append(f.dropped, profile+" → "+fallback)
}

var evalCall = regexp.MustCompile(`__qiaoAgent\("(\w+)", (.*)\);$`)
var openCall = regexp.MustCompile(`__qiaoBrowserAgentOpen\((.*)\)$`)

func (f *fakeNative) EvalHost(win Window, js string) {
	f.mu.Lock()
	f.hostJS = append(f.hostJS, js)
	f.mu.Unlock()
	m := openCall.FindStringSubmatch(js)
	if m == nil {
		return
	}
	var arg struct {
		Req     int64  `json:"req"`
		Session string `json:"session"`
		URL     string `json:"url"`
		Profile string `json:"profile"`
	}
	_ = json.Unmarshal([]byte(m[1]), &arg)
	f.mu.Lock()
	opened := arg.Session + " " + arg.URL
	if arg.Profile != "" {
		opened += " " + arg.Profile
	}
	f.opened = append(f.opened, opened)
	bind := f.bind
	f.mu.Unlock()
	go func() {
		if bind != nil {
			bind(arg.Req, arg.Session, arg.URL)
			return
		}
		f.hub.pageBind(win, arg.Req, arg.Session, "tab-1", true)
	}()
}

func (f *fakeNative) Agent(_ Window, _ string, req int64, op, payload string) {
	agentOp := ""
	var args map[string]any
	if op == "eval" {
		// A script that is not the agent's (remote.go focusProbe) shows as eval:raw.
		if m := evalCall.FindStringSubmatch(payload); m != nil {
			agentOp = m[1]
			_ = json.Unmarshal([]byte(m[2]), &args)
		} else {
			agentOp = "raw"
		}
	} else if payload != "" {
		_ = json.Unmarshal([]byte(payload), &args)
	}
	f.mu.Lock()
	name := op
	if agentOp != "" {
		name = op + ":" + agentOp
	}
	f.ops = append(f.ops, name)
	answer := f.answer
	f.mu.Unlock()
	out := answer(op, agentOp, args)
	go f.hub.reply(req, out)
}

func (f *fakeNative) Command(_ Window, req browserRequest) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.commands = append(f.commands, req)
}

func (f *fakeNative) seen() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.ops...)
}

func ok(v any) string {
	b, _ := json.Marshal(map[string]any{"ok": true, "value": v})
	return string(b)
}

func fail(msg string) string {
	b, _ := json.Marshal(map[string]any{"ok": false, "error": msg})
	return string(b)
}

func newTestHub(answer func(op, agentOp string, args map[string]any) string) (*agentHub, *fakeNative) {
	f := &fakeNative{answer: answer}
	h := newAgentHub(f)
	f.hub = h
	dir, _ := os.MkdirTemp("", "qiao-profiles-")
	h.profiles = &browserProfiles{path: filepath.Join(dir, "browser-profiles.json")}
	h.sizeFile = filepath.Join(dir, "browser-bot-size.json")
	h.paceMin, h.paceMax = 0, 0
	h.pageReset(fakeWin{})
	return h, f
}

// page answers like a loaded page at url.
func page(url string) func(op, agentOp string, args map[string]any) string {
	return func(op, agentOp string, args map[string]any) string {
		switch {
		case op == "state":
			return ok(browserState{URL: url, Title: "T", Visible: true})
		case agentOp == "observe":
			return ok(map[string]any{"url": url, "title": "T", "text": "url: " + url + "\n\nbutton \"OK\" [@e1]\n"})
		default:
			return ok(map[string]any{"ok": true})
		}
	}
}

func TestAgentOpenMakesTheTabAndReadsThePage(t *testing.T) {
	var mu sync.Mutex
	states := 0
	h, f := newTestHub(nil)
	f.answer = func(op, agentOp string, args map[string]any) string {
		if op == "state" {
			mu.Lock()
			defer mu.Unlock()
			states++
			switch states {
			case 1:
				return fail("no-view") // the tab has not drawn its view yet
			case 2:
				return ok(browserState{URL: "https://a.com/", Loading: true, Visible: true})
			}
			return ok(browserState{URL: "https://a.com/", Title: "A", Visible: true})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	got, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://a.com/"})
	if err != nil {
		t.Fatal(err)
	}
	text, _ := got.(map[string]any)["text"].(string)
	if !strings.Contains(text, `[@e1]`) {
		t.Fatalf("open did not return the page: %v", got)
	}
	if f.opened[0] != "s1 https://a.com/" {
		t.Fatalf("asked the page to open %q", f.opened)
	}
	if view, _ := h.viewFor("s1"); view != "tab-1" {
		t.Fatalf("session bound to %q", view)
	}
	if nav := f.navCommands(); len(nav) != 0 {
		t.Fatalf("a fresh tab loads its URL itself, but the hub sent %+v", nav)
	}
}

func TestAgentOpenOnAnExistingTabNavigates(t *testing.T) {
	h, f := newTestHub(page("https://a.com/"))
	f.bind = func(req int64, session, _ string) { h.pageBind(fakeWin{}, req, session, "tab-9", false) }
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://b.com/"}); err != nil {
		t.Fatal(err)
	}
	nav := f.navCommands()
	if len(nav) != 1 || nav[0].Op != browserOpLoad || nav[0].ID != "tab-9" || nav[0].URL != "https://b.com/" {
		t.Fatalf("commands = %+v", nav)
	}
}

func TestAgentOpenRefusesOtherSchemes(t *testing.T) {
	h, _ := newTestHub(page("https://a.com/"))
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "file:///etc/passwd"}); err == nil {
		t.Fatal("opened a file URL")
	}
}

func TestAgentOpsNeedAnOpenTab(t *testing.T) {
	h, _ := newTestHub(page("https://a.com/"))
	_, err := h.call(context.Background(), "s1", "observe", agentArgs{})
	if err == nil || !strings.Contains(err.Error(), "browser_tab_open") {
		t.Fatalf("err = %v", err)
	}
}

func TestAgentOpenWhenTheSessionIsNotOnScreen(t *testing.T) {
	h, f := newTestHub(page("https://a.com/"))
	f.bind = func(req int64, _, _ string) { h.pageBindFailed(req, "broken") }
	_, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://a.com/"})
	if err == nil || !strings.Contains(err.Error(), "没有响应") {
		t.Fatalf("err = %v", err)
	}
}

func TestAgentClickPrefersANativeClick(t *testing.T) {
	h, f := newTestHub(nil)
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch {
		case agentOp == "resolve":
			return ok(resolved{X: 40, Y: 60, Hit: true})
		case op == "click":
			if args["x"] != 40.0 || args["y"] != 60.0 || args["human"] != false {
				return fail("wrong point")
			}
			return ok(map[string]any{"method": "native"})
		case agentOp == "clicked":
			return ok(map[string]any{"down": true, "clicked": true})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "@e1"})
	if err != nil {
		t.Fatal(err)
	}
	if got.(map[string]any)["method"] != "native" {
		t.Fatalf("result = %v", got)
	}
	for _, op := range f.seen() {
		if op == "eval:click" {
			t.Fatal("clicked twice: native and script")
		}
	}
}

func TestAgentClickFallsBackToScript(t *testing.T) {
	h, f := newTestHub(nil)
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch {
		case agentOp == "resolve":
			return ok(resolved{X: 40, Y: 60, Hit: true})
		case op == "click":
			return fail("background") // Qiao is not the key window
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1"})
	if err != nil {
		t.Fatal(err)
	}
	if got.(map[string]any)["method"] != "script" {
		t.Fatalf("result = %v", got)
	}
}

func TestAgentClickOnADisabledElement(t *testing.T) {
	h, _ := newTestHub(nil)
	h.native.(*fakeNative).answer = func(op, agentOp string, args map[string]any) string {
		if agentOp == "resolve" {
			return ok(resolved{Disabled: true})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	if _, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e3"}); err == nil || !strings.Contains(err.Error(), "禁用") {
		t.Fatalf("err = %v", err)
	}
}

func TestAgentRunStopsAtTheFirstFailureAndReadsThePage(t *testing.T) {
	h, f := newTestHub(nil)
	f.answer = func(op, agentOp string, args map[string]any) string {
		if agentOp == "fill" && args["ref"] == "e2" {
			return fail("引用 @e2 已失效")
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	steps := []agentStep{
		{Op: "fill", agentArgs: agentArgs{Ref: "e1", Value: "张三"}},
		{Op: "fill", agentArgs: agentArgs{Ref: "e2", Value: "x"}},
		{Op: "click", agentArgs: agentArgs{Ref: "e3"}},
	}
	got, err := h.call(context.Background(), "s1", "run", agentArgs{Steps: steps})
	if err != nil {
		t.Fatal(err)
	}
	out := got.(map[string]any)
	results := out["steps"].([]map[string]any)
	if len(results) != 2 || results[1]["error"] != "引用 @e2 已失效" {
		t.Fatalf("steps = %v", results)
	}
	if out["stopped"] == nil || out["page"] == nil {
		t.Fatalf("run result = %v", out)
	}
	// Step 3 is a click: it would look up what its target says first.
	for _, op := range f.seen() {
		if op == "eval:describe" {
			t.Fatal("ran the step after the failure")
		}
	}
}

func TestAgentStepsDecodeFlat(t *testing.T) {
	var a agentArgs
	if err := json.Unmarshal([]byte(`{"steps":[{"op":"fill","ref":"e1","value":"x"},{"op":"press","key":"Enter"}]}`), &a); err != nil {
		t.Fatal(err)
	}
	if len(a.Steps) != 2 || a.Steps[0].Op != "fill" || a.Steps[0].Ref != "e1" || a.Steps[0].Value != "x" || a.Steps[1].Key != "Enter" {
		t.Fatalf("steps = %+v", a.Steps)
	}
}

func TestAgentPageResetForgetsTabs(t *testing.T) {
	h, _ := newTestHub(page("https://a.com/"))
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	h.pageReset(fakeWin{})
	if _, err := h.viewFor("s1"); err == nil {
		t.Fatal("a reloaded page kept the old binding")
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	h.pageUnbind("tab-1")
	if _, err := h.viewFor("s1"); err == nil {
		t.Fatal("a closed tab kept its binding")
	}
}

func TestAgentCloseTakesTheTabOutAndDestroysTheView(t *testing.T) {
	h, f := newTestHub(page("https://a.com/"))
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "close", agentArgs{})
	if err != nil {
		t.Fatal(err)
	}
	if closed, _ := got.(map[string]any)["closed"].(bool); !closed {
		t.Fatalf("close answered %v", got)
	}
	f.mu.Lock()
	host := strings.Join(f.hostJS, "\n")
	commands := append([]browserRequest(nil), f.commands...)
	f.mu.Unlock()
	// The page takes the tab out of the sidebar, so the user sees it go.
	if !strings.Contains(host, `__qiaoBrowserAgentClose({"session":"s1","view":"tab-1"})`) {
		t.Fatalf("the page was not asked to close the tab: %s", host)
	}
	// The view ends either way: a page nobody is looking at has no tab to close.
	if len(commands) != 1 || commands[0].Op != browserOpClose || commands[0].ID != "tab-1" {
		t.Fatalf("commands = %+v", commands)
	}
	if _, err := h.viewFor("s1"); err == nil {
		t.Fatal("a closed tab kept its binding")
	}
	// Closing again says nothing is open, instead of opening anything.
	if _, err := h.call(context.Background(), "s1", "close", agentArgs{}); err == nil || !strings.Contains(err.Error(), "browser_tab_open") {
		t.Fatalf("err = %v", err)
	}

	// As the last step of run it closes too, and the page read at the end is skipped.
	h.pageBind(fakeWin{}, 0, "s2", "tab-2", false)
	out, err := h.call(context.Background(), "s2", "run", agentArgs{Steps: []agentStep{{Op: "close"}}})
	if err != nil {
		t.Fatal(err)
	}
	run := out.(map[string]any)
	results := run["steps"].([]map[string]any)
	if len(results) != 1 || results[0]["op"] != "close" || results[0]["result"] == nil {
		t.Fatalf("steps = %v", results)
	}
	if run["page"] != nil {
		t.Fatalf("run read the page of a closed tab: %v", run)
	}
}

func TestAgentEndpoint(t *testing.T) {
	h, _ := newTestHub(page("https://a.com/"))
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	srv := httptest.NewServer(h.handler("secret"))
	defer srv.Close()
	post := func(token, body string) (int, map[string]any) {
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/browser", bytes.NewBufferString(body))
		req.Header.Set("Authorization", "Bearer "+token)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(res.Body).Decode(&out)
		return res.StatusCode, out
	}
	if code, _ := post("wrong", `{"session":"s1","op":"observe"}`); code != http.StatusUnauthorized {
		t.Fatalf("wrong token: %d", code)
	}
	if code, out := post("secret", `{"op":"ping"}`); code != http.StatusOK || out["ok"] != true {
		t.Fatalf("ping: %d %v", code, out)
	}
	if code, _ := post("wrong", `{"op":"ping"}`); code != http.StatusUnauthorized {
		t.Fatalf("ping with a wrong token: %d", code)
	}
	if code, _ := post("secret", `{"session":"","op":"observe"}`); code != http.StatusBadRequest {
		t.Fatalf("no session: %d", code)
	}
	code, out := post("secret", `{"session":"s1","op":"observe","args":{"maxChars":5000}}`)
	if code != http.StatusOK || out["ok"] != true {
		t.Fatalf("observe: %d %v", code, out)
	}
	_, out = post("secret", `{"session":"s2","op":"observe"}`)
	if out["ok"] != false || !strings.Contains(out["error"].(string), "browser_tab_open") {
		t.Fatalf("unbound session: %v", out)
	}
}

// navCommands leaves out the overlay's agenton / agentoff.
func (f *fakeNative) navCommands() []browserRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []browserRequest
	for _, c := range f.commands {
		if c.Op != browserOpAgentOn && c.Op != browserOpAgentOff {
			out = append(out, c)
		}
	}
	return out
}

func (f *fakeNative) commandOps() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	var ops []string
	for _, c := range f.commands {
		ops = append(ops, c.Op+" "+c.ID)
	}
	return ops
}

func TestAgentOverlayShowsWhileWorkingAndLeavesWhenQuiet(t *testing.T) {
	h, f := newTestHub(page("https://a.com/"))
	h.idleAfter = 30 * time.Millisecond
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	if _, err := h.call(context.Background(), "s1", "observe", agentArgs{}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.call(context.Background(), "s1", "observe", agentArgs{}); err != nil {
		t.Fatal(err)
	}
	if got := f.commandOps(); len(got) != 2 || got[0] != "agenton tab-1" || got[1] != "agenton tab-1" {
		t.Fatalf("while working: %v", got)
	}
	time.Sleep(120 * time.Millisecond)
	got := f.commandOps()
	if len(got) != 3 || got[2] != "agentoff tab-1" {
		t.Fatalf("after going quiet the overlay should leave once: %v", got)
	}
}

func TestAgentWaitsWhileTheUserHasTheTab(t *testing.T) {
	h, f := newTestHub(nil)
	f.answer = func(op, agentOp string, args map[string]any) string {
		if op == "state" {
			return ok(browserState{URL: "https://a.com/", Visible: true, TakenOver: true})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	for _, op := range []string{"click", "fill", "press", "back", "drag"} {
		_, err := h.call(context.Background(), "s1", op, agentArgs{Ref: "e1", Key: "Enter", Value: "x", From: &agentPoint{Ref: "e1"}, To: &agentPoint{Ref: "e2"}})
		if err != errTakenOver {
			t.Fatalf("%s while taken over: %v", op, err)
		}
	}
	if _, err := h.call(context.Background(), "s1", "observe", agentArgs{}); err != nil {
		t.Fatalf("reading should still work: %v", err)
	}
	f.bind = func(req int64, session, _ string) { h.pageBind(fakeWin{}, req, session, "tab-1", false) }
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://b.com/"}); err != errTakenOver {
		t.Fatalf("navigating while taken over: %v", err)
	}
	for _, op := range f.seen() {
		if op == "eval:resolve" || op == "eval:fill" || op == "drag" {
			t.Fatalf("acted on the page while taken over: %v", f.seen())
		}
	}
}

func TestAgentClickFallsBackWhenThePageDidNotSeeIt(t *testing.T) {
	h, f := newTestHub(nil)
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch {
		case agentOp == "resolve":
			if args["arm"] != true {
				return fail("not armed")
			}
			return ok(resolved{X: 40, Y: 60, Hit: true})
		case op == "click":
			return ok(map[string]any{"method": "native"})
		case agentOp == "clicked":
			return ok(map[string]any{"down": false, "clicked": false})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1"})
	if err != nil {
		t.Fatal(err)
	}
	if got.(map[string]any)["method"] != "script" {
		t.Fatalf("result = %v", got)
	}
}

// humanPage answers like https://shop.example/ and records what the virtual
// input was asked to do.
func humanPage(f *fakeNative, typed *[]map[string]any, landed bool) func(op, agentOp string, args map[string]any) string {
	return func(op, agentOp string, args map[string]any) string {
		switch {
		case agentOp == "resolve":
			return ok(resolved{X: 10, Y: 20, Hit: true})
		case op == "click":
			*typed = append(*typed, map[string]any{"click": args["human"]})
			return ok(map[string]any{"method": "human"})
		case agentOp == "clicked":
			return ok(map[string]any{"down": true, "clicked": true})
		case op == "type":
			*typed = append(*typed, args)
			return ok(map[string]any{"method": "human"})
		case agentOp == "matches":
			return ok(map[string]any{"match": landed})
		case agentOp == "fill":
			return ok(map[string]any{"ok": true, "value": args["value"]})
		}
		return page("https://shop.example/cart")(op, agentOp, args)
	}
}

func TestFillTypesShortTextAndPastesLongText(t *testing.T) {
	h, f := newTestHub(nil)
	var sent []map[string]any
	f.answer = humanPage(f, &sent, true)
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)

	got, err := h.call(context.Background(), "s1", "fill", agentArgs{Ref: "e1", Value: "张三abc"})
	if err != nil {
		t.Fatal(err)
	}
	if got.(map[string]any)["method"] != "native" {
		t.Fatalf("a short field is typed: %v", got)
	}
	if len(sent) != 2 || sent[0]["click"] != false || sent[1]["text"] != "张三abc" || sent[1]["human"] != false {
		t.Fatalf("virtual input = %v", sent)
	}

	sent = sent[:0]
	got, _ = h.call(context.Background(), "s1", "fill", agentArgs{Ref: "e1", Value: "张三abc", Human: true})
	if got.(map[string]any)["method"] != "human" || sent[1]["human"] != true {
		t.Fatalf("asked to be careful: %v %v", got, sent)
	}

	sent = sent[:0]
	long := strings.Repeat("这是一段很长的正文。", 6)
	got, _ = h.call(context.Background(), "s1", "fill", agentArgs{Ref: "e1", Value: long})
	if got.(map[string]any)["method"] != "fast" || len(sent) != 0 {
		t.Fatalf("a long text is pasted, not typed: %v %v", got, sent)
	}
}

func TestCarefulWhereItMatters(t *testing.T) {
	h, _ := newTestHub(nil)
	plain := browserState{URL: "https://example.com/a"}
	if h.careful("s1", "tab-1", plain, false) {
		t.Fatal("an ordinary page")
	}
	if !h.careful("s1", "tab-1", plain, true) {
		t.Fatal("asked")
	}
	for _, u := range []string{"https://creator.xiaohongshu.com/publish", "https://www.taobao.com/", "https://netbank.example.com/"} {
		if !h.careful("s1", "tab-1", browserState{URL: u}, false) {
			t.Fatalf("strict site %s", u)
		}
	}
	h.setSensitive("tab-1", true)
	if !h.careful("s1", "tab-1", plain, false) {
		t.Fatal("a page with a password field or a publish button")
	}
	h.setSensitive("tab-1", false)
	h.noteRisk("s1", "example.com", "访问异常")
	h.clearRisk("s1", "example.com")
	if !h.careful("s1", "tab-1", plain, false) {
		t.Fatal("a site that showed a risk prompt stays careful for the session")
	}
	if h.careful("s2", "tab-2", plain, false) {
		t.Fatal("another session")
	}
}

func TestAgentHumanFillFallsBackWhenTheTextDidNotLand(t *testing.T) {
	h, f := newTestHub(nil)
	var sent []map[string]any
	f.answer = humanPage(f, &sent, false)
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "fill", agentArgs{Ref: "e1", Value: "x", Human: true})
	if err != nil {
		t.Fatal(err)
	}
	if got.(map[string]any)["method"] != "script" {
		t.Fatalf("result = %v", got)
	}
	seen := f.seen()
	for len(seen) > 0 && seen[len(seen)-1] == "focus" {
		seen = seen[:len(seen)-1]
	}
	if seen[len(seen)-1] != "eval:fill" {
		t.Fatalf("did not fall back to a fast fill: %v", seen)
	}
}

func TestBrowserProfilesKeepADefaultAndPersist(t *testing.T) {
	path := filepath.Join(t.TempDir(), "browser-profiles.json")
	p := &browserProfiles{path: path}
	first := p.snapshot()
	if len(first.Profiles) != 1 || first.Profiles[0].Name != "默认" || first.Default != first.Profiles[0].ID {
		t.Fatalf("first use = %+v", first)
	}
	work, err := p.create("  工作  号 ")
	if err != nil || work.Name != "工作 号" {
		t.Fatalf("create = %+v, %v", work, err)
	}
	if _, err := p.create("工作 号"); err == nil {
		t.Fatal("made two profiles with one name")
	}
	if err := p.rename(work.ID, "工作"); err != nil {
		t.Fatal(err)
	}
	if err := p.setDefault(work.ID); err != nil {
		t.Fatal(err)
	}
	if got, ok := p.lookup("工作"); !ok || got.ID != work.ID {
		t.Fatalf("lookup by name = %+v %v", got, ok)
	}
	if p.storeFor("") != work.ID || p.storeFor("not-a-profile") != work.ID {
		t.Fatal("unknown profiles should open the default")
	}

	again := (&browserProfiles{path: path}).snapshot()
	if len(again.Profiles) != 2 || again.Default != work.ID {
		t.Fatalf("after reload = %+v", again)
	}

	fallback, err := p.remove(work.ID)
	if err != nil || fallback != first.Profiles[0].ID {
		t.Fatalf("remove = %q, %v", fallback, err)
	}
	if _, err := p.remove(first.Profiles[0].ID); err == nil {
		t.Fatal("removed the last profile")
	}
	if _, err := p.create(strings.Repeat("长", 41)); err == nil {
		t.Fatal("accepted a 41-character name")
	}
}

func TestAgentOpenPicksAProfileByName(t *testing.T) {
	h, f := newTestHub(page("https://a.com/"))
	_, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://a.com/", Profile: "小号"})
	if err == nil || !strings.Contains(err.Error(), "现有：默认") || !strings.Contains(err.Error(), "newProfile") {
		t.Fatalf("unknown profile: %v", err)
	}
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://a.com/", Profile: "小号", NewProfile: true}); err != nil {
		t.Fatal(err)
	}
	made, ok := h.profiles.lookup("小号")
	if !ok {
		t.Fatal("profile not made")
	}
	if last := f.opened[len(f.opened)-1]; last != "s1 https://a.com/ "+made.ID {
		t.Fatalf("asked the page to open %q", last)
	}
}

func TestAgentOpenMovesAnExistingTabToTheProfile(t *testing.T) {
	h, f := newTestHub(page("https://a.com/"))
	f.bind = func(req int64, session, _ string) { h.pageBind(fakeWin{}, req, session, "tab-9", false) }
	work, _ := h.profiles.create("工作")
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://b.com/", Profile: "工作"}); err != nil {
		t.Fatal(err)
	}
	nav := f.navCommands()
	if len(nav) != 2 || nav[0].Op != browserOpProfileSwitch || nav[0].Profile != work.ID || nav[1].Op != browserOpLoad {
		t.Fatalf("commands = %+v", nav)
	}
}

func TestAgentClickTrustsAnUnknownAnswer(t *testing.T) {
	h, f := newTestHub(nil)
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch {
		case agentOp == "resolve":
			return ok(resolved{X: 1, Y: 1, Hit: true})
		case op == "click":
			return ok(map[string]any{"method": "native"})
		case agentOp == "clicked":
			return ok(map[string]any{"unknown": true})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1"})
	if err != nil {
		t.Fatal(err)
	}
	if got.(map[string]any)["method"] != "native" {
		t.Fatalf("an unknown answer must not add a script click: %v", got)
	}
	for _, op := range f.seen() {
		if op == "eval:click" {
			t.Fatal("clicked twice")
		}
	}
}

func TestAgentBindErrorsSayWhy(t *testing.T) {
	if !strings.Contains(bindError("other-session").Error(), "别的会话") {
		t.Fatal("other-session")
	}
	if !strings.Contains(bindError("not-ready").Error(), "还没准备好") {
		t.Fatal("not-ready")
	}
}

func TestMatchBoxAimsAtTheText(t *testing.T) {
	boxes := []ocrBox{
		{Text: "发布笔记", X: 0, Y: 0, W: 40, H: 10, Confidence: 0.9},
		{Text: "上传 图文", X: 100, Y: 50, W: 40, H: 20, Confidence: 0.5},
		{Text: "上传图文", X: 300, Y: 50, W: 40, H: 20, Confidence: 0.8},
		{Text: "去上传视频吧", X: 0, Y: 100, W: 60, H: 10, Confidence: 0.9},
	}
	got, ok := matchBox(boxes, "上传图文")
	if !ok || got.X != 300 {
		t.Fatalf("exact matches win, the most confident first: %+v", got)
	}
	got, ok = matchBox(boxes, "上传视频")
	if !ok || got.X != 10 || got.W != 40 {
		t.Fatalf("inside a longer box, aim at the words: %+v", got)
	}
	if _, ok := matchBox(boxes, "不存在"); ok {
		t.Fatal("matched text that is not there")
	}
}

func screenPage(blind []viewRect, sparse bool, boxes []ocrBox, domRef *string) func(op, agentOp string, args map[string]any) string {
	return func(op, agentOp string, args map[string]any) string {
		switch {
		case agentOp == "observe":
			return ok(map[string]any{"url": "https://draw.example/", "title": "T", "text": "url: https://draw.example/\n\n", "blind": blind, "sparse": sparse})
		case op == "ocr":
			return ok(boxes)
		case agentOp == "findText":
			if domRef != nil {
				return ok(map[string]any{"ref": *domRef})
			}
			return ok(map[string]any{"ref": nil})
		case agentOp == "resolve":
			return ok(resolved{X: 5, Y: 5, Hit: true})
		case op == "click":
			return ok(map[string]any{"method": "native"})
		case agentOp == "clicked":
			return ok(map[string]any{"down": true, "clicked": true})
		case op == "type":
			return ok(map[string]any{"method": "native"})
		}
		return page("https://draw.example/")(op, agentOp, args)
	}
}

func TestObserveReadsTheScreenWhereTheDOMCannot(t *testing.T) {
	boxes := []ocrBox{
		{Text: "上传图文", X: 100, Y: 100, W: 60, H: 20},
		{Text: "顶部导航", X: 10, Y: 600, W: 60, H: 20},
	}
	h, _ := newTestHub(screenPage([]viewRect{{X: 0, Y: 0, W: 400, H: 300, Kind: "canvas"}}, false, boxes, nil))
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "observe", agentArgs{})
	if err != nil {
		t.Fatal(err)
	}
	page := got.(map[string]any)
	text := page["text"].(string)
	if !strings.Contains(text, `- "上传图文" (130,110)`) || strings.Contains(text, "顶部导航") {
		t.Fatalf("only text inside the canvas belongs: %s", text)
	}
	if _, ok := page["blind"]; ok {
		t.Fatal("internal fields leaked to the model")
	}

	h2, f2 := newTestHub(screenPage(nil, false, boxes, nil))
	h2.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, _ = h2.call(context.Background(), "s1", "observe", agentArgs{})
	if strings.Contains(got.(map[string]any)["text"].(string), "屏幕识别") {
		t.Fatal("a readable page needs no screen reading")
	}
	for _, op := range f2.seen() {
		if op == "ocr" {
			t.Fatal("read the screen of a readable page")
		}
	}
}

func TestClickByTextUsesTheDOMFirstThenTheScreen(t *testing.T) {
	ref := "e4"
	h, f := newTestHub(screenPage(nil, false, nil, &ref))
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "click", agentArgs{Text: "确定"})
	if err != nil {
		t.Fatal(err)
	}
	if got.(map[string]any)["target"] != "@e4" {
		t.Fatalf("result = %v", got)
	}
	for _, op := range f.seen() {
		if op == "ocr" {
			t.Fatal("read the screen although the DOM had it")
		}
	}

	boxes := []ocrBox{{Text: "上传图文", X: 100, Y: 100, W: 60, H: 20}}
	h2, f2 := newTestHub(screenPage(nil, false, boxes, nil))
	var clicked []map[string]any
	inner := f2.answer
	f2.answer = func(op, agentOp string, args map[string]any) string {
		if op == "click" {
			clicked = append(clicked, args)
		}
		return inner(op, agentOp, args)
	}
	h2.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err = h2.call(context.Background(), "s1", "click", agentArgs{Text: "上传图文"})
	if err != nil {
		t.Fatal(err)
	}
	if len(clicked) != 1 || clicked[0]["x"] != 130.0 || clicked[0]["y"] != 110.0 {
		t.Fatalf("clicked %v", clicked)
	}
	if !strings.Contains(got.(map[string]any)["target"].(string), "屏幕上的「上传图文」") {
		t.Fatalf("result = %v", got)
	}

	if _, err := h2.call(context.Background(), "s1", "click", agentArgs{Text: "看不到的按钮"}); err == nil || !strings.Contains(err.Error(), "DOM 和屏幕识别都没有") {
		t.Fatalf("missing text: %v", err)
	}
}

func TestClickAtAPointAndTypeIntoFocus(t *testing.T) {
	h, f := newTestHub(screenPage(nil, false, nil, nil))
	var sent []string
	inner := f.answer
	f.answer = func(op, agentOp string, args map[string]any) string {
		if op == "click" || op == "type" {
			b, _ := json.Marshal(args)
			sent = append(sent, op+" "+string(b))
		}
		return inner(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	x, y := 12.0, 34.0
	if _, err := h.call(context.Background(), "s1", "type", agentArgs{X: &x, Y: &y, Value: "你好 abc"}); err != nil {
		t.Fatal(err)
	}
	if len(sent) != 2 || sent[0] != `click {"human":false,"x":12,"y":34}` || sent[1] != `type {"human":false,"text":"你好 abc"}` {
		t.Fatalf("sent %v", sent)
	}
	if _, err := h.call(context.Background(), "s1", "click", agentArgs{}); err == nil {
		t.Fatal("a click with no target")
	}
}

func TestAgentFindsALostRefAgainByWhatObserveSaw(t *testing.T) {
	h, f := newTestHub(nil)
	path := "body > div:nth-of-type(2)"
	lost := true
	var relocated map[string]any
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch agentOp {
		case "observe":
			return ok(map[string]any{"url": "https://a.com/", "title": "A", "text": "url: https://a.com/\n\nclickable \"文字配图\" [@e13]\n",
				"refs": map[string]any{"e13": map[string]any{"role": "clickable", "name": "文字配图", "path": path}}})
		case "resolve":
			if lost {
				return fail("Error: [ref-missing]这个页面没有发过 @e13：引用只在读到它的那个页面里有效")
			}
			return ok(resolved{X: 3, Y: 4, Hit: true})
		case "relocate":
			relocated = args
			lost = false
			return ok(map[string]any{"ok": true})
		case "clicked":
			return ok(map[string]any{"clicked": true})
		}
		if op == "click" {
			return ok(map[string]any{"method": "native"})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "observe", agentArgs{})
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := got.(map[string]any)["refs"]; ok {
		t.Fatal("ref descriptors leaked to the model")
	}
	if _, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "@e13"}); err != nil {
		t.Fatalf("a lost ref should be found again: %v", err)
	}
	if relocated["ref"] != "e13" || relocated["role"] != "clickable" || relocated["name"] != "文字配图" || relocated["path"] != path {
		t.Fatalf("relocate got %v", relocated)
	}

	// Never observed: no second chance, and the agent reads a clean sentence.
	lost = true
	_, err = h.call(context.Background(), "s1", "click", agentArgs{Ref: "e99"})
	if err == nil || strings.Contains(err.Error(), "[ref-") || strings.HasPrefix(err.Error(), "Error:") {
		t.Fatalf("err = %v", err)
	}
}

// uploadPage plays a page with an upload button whose file chooser takes
// what was set up, when takes is true.
func uploadPage(takes bool, files *[]any) func(op, agentOp string, args map[string]any) string {
	pending := 0
	return func(op, agentOp string, args map[string]any) string {
		switch {
		case op == "files":
			paths, _ := args["paths"].([]any)
			*files = append(*files, paths...)
			pending = len(paths)
			return ok(map[string]any{"pending": pending})
		case op == "click":
			if takes {
				pending = 0
			}
			return ok(map[string]any{"method": "native"})
		case op == "state":
			return ok(browserState{URL: "https://a.com/", Visible: true, PendingFiles: pending})
		case agentOp == "fileTrigger":
			return ok(map[string]any{"ref": "e20"})
		case agentOp == "resolve":
			if args["ref"] != "e20" {
				return fail("clicked the hidden input, not its button")
			}
			return ok(resolved{X: 1, Y: 1, Hit: true})
		case agentOp == "clicked":
			return ok(map[string]any{"clicked": true})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
}

func TestAgentUploadAnswersTheFileChooser(t *testing.T) {
	file := filepath.Join(t.TempDir(), "cover.jpg")
	if err := os.WriteFile(file, []byte("jpeg"), 0o600); err != nil {
		t.Fatal(err)
	}
	var files []any
	h, _ := newTestHub(uploadPage(true, &files))
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "upload", agentArgs{Ref: "e11", Files: []string{file}})
	if err != nil {
		t.Fatal(err)
	}
	if got.(map[string]any)["files"] != 1 || len(files) != 1 || files[0] != file {
		t.Fatalf("result %v, set up %v", got, files)
	}
	if _, err := h.call(context.Background(), "s1", "upload", agentArgs{Ref: "e11", Files: []string{"relative.jpg"}}); err == nil {
		t.Fatal("uploaded a relative path")
	}
	if _, err := h.call(context.Background(), "s1", "upload", agentArgs{Ref: "e11", Files: []string{t.TempDir()}}); err == nil {
		t.Fatal("uploaded a directory")
	}
}

func TestAgentUploadSaysSoWhenNoChooserOpened(t *testing.T) {
	file := filepath.Join(t.TempDir(), "a.png")
	_ = os.WriteFile(file, []byte("png"), 0o600)
	var files []any
	h, _ := newTestHub(uploadPage(false, &files))
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	_, err := h.call(context.Background(), "s1", "upload", agentArgs{Ref: "e11", Files: []string{file}})
	if err == nil || !strings.Contains(err.Error(), "没有打开选文件") {
		t.Fatalf("err = %v", err)
	}
	if len(files) != 1 {
		t.Fatalf("set up %v", files)
	}
}

func TestAgentScrollUsesTheWheel(t *testing.T) {
	h, f := newTestHub(nil)
	var wheel map[string]any
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch {
		case op == "wheel":
			wheel = args
			return ok(map[string]any{"method": "native"})
		case agentOp == "scrollInfo":
			return ok(map[string]any{"ok": true, "scroll": 640, "max": 3000})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "scroll", agentArgs{Direction: "up", Amount: 300})
	if err != nil {
		t.Fatal(err)
	}
	if wheel["dy"] != -300.0 || wheel["up"] != true || got.(map[string]any)["scroll"] != 640.0 {
		t.Fatalf("wheel %v, result %v", wheel, got)
	}
}

func TestScreenshotSaysHowPixelsMapToTheViewport(t *testing.T) {
	h, f := newTestHub(nil)
	h.tmpDir = t.TempDir()
	var asked map[string]any
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch {
		case agentOp == "marks":
			return ok([]map[string]any{{"ref": "e1", "x": 1, "y": 2, "w": 30, "h": 20}})
		case op == "snapshot":
			asked = args
			return ok(map[string]any{"data": "anBlZw==", "width": 2752, "height": 2154, "viewWidth": 1376, "marked": 1})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "screenshot", agentArgs{})
	if err != nil {
		t.Fatal(err)
	}
	out := got.(map[string]any)
	if out["scale"] != 2.0 || out["marked"] != 1 {
		t.Fatalf("result %v", out)
	}
	if marks, _ := asked["marks"].([]any); len(marks) != 1 {
		t.Fatalf("marks not drawn: %v", asked)
	}
}

func TestClickNotesAFileChooserItClosed(t *testing.T) {
	h, f := newTestHub(nil)
	closed := 0
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch {
		case op == "state":
			return ok(browserState{URL: "https://a.com/", Visible: true, ClosedChoosers: closed})
		case op == "click":
			closed++
			return ok(map[string]any{"method": "native"})
		}
		return screenPage(nil, false, nil, nil)(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	x, y := 5.0, 5.0
	got, err := h.call(context.Background(), "s1", "click", agentArgs{X: &x, Y: &y})
	if err != nil {
		t.Fatal(err)
	}
	if note, _ := got.(map[string]any)["note"].(string); !strings.Contains(note, "upload") {
		t.Fatalf("result %v", got)
	}
}

// modePage answers like a page at url whose state the test can change.
type modePage struct {
	mu      sync.Mutex
	url     string
	visible bool
	risk    string
	name    string // what describe / nameAt say
	focus   []string
	clicks  int
}

func (m *modePage) answer(op, agentOp string, args map[string]any) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	switch {
	case op == "state":
		return ok(browserState{URL: m.url, Title: "T", Visible: m.visible})
	case op == "focus":
		if args["on"] == true {
			m.focus = append(m.focus, "on")
		} else {
			m.focus = append(m.focus, "off")
		}
		return ok(map[string]any{})
	case agentOp == "observe":
		return ok(map[string]any{"url": m.url, "title": "T", "text": "url: " + m.url + "\n\n", "risk": m.risk})
	case agentOp == "describe", agentOp == "nameAt":
		return ok(map[string]any{"name": m.name})
	case agentOp == "resolve":
		return ok(resolved{X: 1, Y: 1, Hit: true, Name: m.name})
	case op == "click":
		m.clicks++
		return ok(map[string]any{"method": "native"})
	case agentOp == "clicked":
		return ok(map[string]any{"clicked": true})
	}
	return ok(map[string]any{"ok": true})
}

func TestPublishClicksAskWhenSomeoneIsThere(t *testing.T) {
	h, f := newTestHub(nil)
	m := &modePage{url: "https://creator.xiaohongshu.com/publish", visible: true, name: "发布"}
	f.answer = m.answer
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)

	got, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1"})
	if err != nil {
		t.Fatal(err)
	}
	c, _ := got.(map[string]any)["confirm"].(map[string]any)
	if c == nil || c["label"] != "发布" || m.clicks != 0 {
		t.Fatalf("someone is there: ask before 发布: %v clicks=%d", got, m.clicks)
	}
	if _, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1", Confirmed: true}); err != nil || m.clicks != 1 {
		t.Fatalf("confirmed click: %v clicks=%d", err, m.clicks)
	}
	if len(m.focus) != 0 {
		t.Fatalf("a click does not take the keyboard: %v", m.focus)
	}
	m.name = "下一步"
	if got, _ := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e2"}); got.(map[string]any)["confirm"] != nil {
		t.Fatal("an ordinary button asked for confirmation")
	}

	// A background page alone (a Bot session, or one the user is not
	// looking at) still asks: the user is around (2026-11-26).
	m.name = "发布"
	m.clicks = 0
	h.pageBind(fakeWin{}, 0, "s9", backgroundPrefix+"s9", false)
	got, err = h.call(context.Background(), "s9", "click", agentArgs{Ref: "e1"})
	if err != nil || m.clicks != 0 || got.(map[string]any)["confirm"] == nil {
		t.Fatalf("background page publish did not ask: %v %v clicks=%d", got, err, m.clicks)
	}
	// A scheduled run (the tool says Unattended): nobody to ask, it goes ahead.
	got, err = h.call(context.Background(), "s9", "click", agentArgs{Ref: "e1", Unattended: true})
	if err != nil || m.clicks != 1 || !strings.Contains(got.(map[string]any)["note"].(string), "定时任务") {
		t.Fatalf("scheduled publish: %v %v clicks=%d", got, err, m.clicks)
	}
	// In a multi-step run the run's Unattended counts for every step.
	m.clicks = 0
	got, err = h.call(context.Background(), "s9", "run", agentArgs{Steps: []agentStep{{Op: "click", agentArgs: agentArgs{Ref: "e1"}}}})
	if err != nil || m.clicks != 0 {
		t.Fatalf("background run publish did not ask: %v %v clicks=%d", got, err, m.clicks)
	}
	got, err = h.call(context.Background(), "s9", "run", agentArgs{Unattended: true, Steps: []agentStep{{Op: "click", agentArgs: agentArgs{Ref: "e1"}}}})
	if err != nil || m.clicks != 1 {
		t.Fatalf("scheduled run publish: %v %v clicks=%d", got, err, m.clicks)
	}
}

func TestRiskPromptHoldsActionsUntilItIsGone(t *testing.T) {
	h, f := newTestHub(nil)
	m := &modePage{url: "https://shop.example/", visible: true, risk: "访问异常", name: "加入购物车"}
	f.answer = m.answer
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "observe", agentArgs{})
	if err != nil || !strings.Contains(got.(map[string]any)["text"].(string), "⚠ 页面出现了「访问异常」") {
		t.Fatalf("observe: %v %v", got, err)
	}
	if _, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1"}); err == nil || !strings.Contains(err.Error(), "接管") {
		t.Fatalf("action under a risk prompt: %v", err)
	}
	if m.clicks != 0 {
		t.Fatal("clicked under a risk prompt")
	}
	m.risk = ""
	if _, err := h.call(context.Background(), "s1", "observe", agentArgs{}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1"}); err != nil || m.clicks != 1 {
		t.Fatalf("after the prompt is gone: %v clicks=%d", err, m.clicks)
	}
}

func TestTypingLendsTheKeyboardOnlyWhileItTypes(t *testing.T) {
	h, f := newTestHub(nil)
	m := &modePage{url: "https://a.com/", visible: true}
	f.answer = m.answer
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	x, y := 3.0, 4.0
	if _, err := h.call(context.Background(), "s1", "type", agentArgs{X: &x, Y: &y, Value: "hi"}); err != nil {
		t.Fatal(err)
	}
	if strings.Join(m.focus, ",") != "on,off" {
		t.Fatalf("focus %v", m.focus)
	}
}

func TestRunStopsAtAPublishClick(t *testing.T) {
	h, f := newTestHub(nil)
	m := &modePage{url: "https://a.com/", visible: true, name: "提交订单"}
	f.answer = m.answer
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "run", agentArgs{Steps: []agentStep{{Op: "click", agentArgs: agentArgs{Ref: "e1"}}, {Op: "click", agentArgs: agentArgs{Ref: "e2"}}}})
	if err != nil {
		t.Fatal(err)
	}
	steps := got.(map[string]any)["steps"].([]map[string]any)
	if len(steps) != 1 || !strings.Contains(steps[0]["error"].(string), "用 browser_tab_act 单独做这一步") || m.clicks != 0 {
		t.Fatalf("steps %v clicks %d", steps, m.clicks)
	}
}

func TestHumanFillWritesTagsAndMentionsAtOnce(t *testing.T) {
	h, f := newTestHub(nil)
	var sent []map[string]any
	f.answer = humanPage(f, &sent, true)
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "fill", agentArgs{Ref: "e1", Value: "好用的 #AI工具 推荐给 @小明", Human: true})
	if err != nil {
		t.Fatal(err)
	}
	out := got.(map[string]any)
	if out["method"] != "fast" || !strings.Contains(out["note"].(string), "# 或 @") {
		t.Fatalf("result %v", out)
	}
	for _, s := range sent {
		if _, typed := s["text"]; typed {
			t.Fatalf("typed key by key: %v", sent)
		}
	}
}

func TestFastFillWritesAgainWhenTheTextDidNotLand(t *testing.T) {
	h, f := newTestHub(nil)
	fills := 0
	f.answer = func(op, agentOp string, args map[string]any) string {
		if agentOp == "fill" {
			fills++
			return ok(map[string]any{"ok": fills > 1, "value": args["value"]})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "fill", agentArgs{Ref: "e1", Value: "x"})
	if err != nil || fills != 2 || got.(map[string]any)["ok"] != true {
		t.Fatalf("fills=%d result=%v err=%v", fills, got, err)
	}
}

func TestAnOffScreenSessionGetsABackgroundPageThenItsTab(t *testing.T) {
	h, f := newTestHub(nil)
	m := &modePage{url: "https://a.com/", visible: true}
	f.answer = m.answer
	f.bind = func(req int64, _, _ string) { h.pageBindFailed(req, "other-session") }
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://a.com/"}); err != nil {
		t.Fatalf("a session nobody looks at should still browse: %v", err)
	}
	view, _ := h.viewFor("s1")
	if view != "bg-s1" {
		t.Fatalf("bound to %q", view)
	}
	nav := f.navCommands()
	if len(nav) == 0 || nav[0].Op != browserOpBackground || nav[0].URL != "https://a.com/" || nav[0].W != defaultBotW || nav[0].H != defaultBotH {
		t.Fatalf("commands %+v", nav)
	}
	h.rememberRefs("bg-s1", map[string]refDesc{"e1": {Role: "button", Name: "发布"}})

	// The user opens the session: its new tab takes the background page.
	h.pageBind(fakeWin{}, 0, "s1", "tab-7", true)
	if v, _ := h.viewFor("s1"); v != "tab-7" {
		t.Fatalf("bound to %q", v)
	}
	nav = f.navCommands()
	last := nav[len(nav)-1]
	if last.Op != browserOpRekey || last.ID != "bg-s1" || last.Name != "tab-7" {
		t.Fatalf("commands %+v", nav)
	}
	if _, ok := h.refDescriptor("tab-7", "e1"); !ok {
		t.Fatal("refs did not follow the page")
	}
}

func TestSeveralProfilesAreListedAndNamedOnTheConfirmCard(t *testing.T) {
	h, f := newTestHub(nil)
	m := &modePage{url: "https://creator.xiaohongshu.com/publish", visible: true, name: "发布"}
	f.answer = m.answer
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	def := h.profiles.snapshot().Default
	if line := h.profileLine(def); line != "profile: 默认" {
		t.Fatalf("one profile: %q", line)
	}
	got, _ := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1"})
	if _, named := got.(map[string]any)["confirm"].(map[string]any)["profile"]; named {
		t.Fatal("one profile: the card need not name it")
	}

	if _, err := h.profiles.create("小号"); err != nil {
		t.Fatal(err)
	}
	if line := h.profileLine(def); line != "profile: 默认（全部 profile：默认、小号；换号用 browser_tab_open 带 profile）" {
		t.Fatalf("several profiles: %q", line)
	}
	got, _ = h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1"})
	if c := got.(map[string]any)["confirm"].(map[string]any); c["profile"] != "默认" {
		t.Fatalf("card %v", c)
	}
}

func TestAgentExtractIsReadOnlyAndRunsAsAStep(t *testing.T) {
	h, f := newTestHub(nil)
	var got map[string]any
	takenOver := true
	f.answer = func(op, agentOp string, args map[string]any) string {
		if op == "state" {
			return ok(browserState{URL: "https://a.com/", Visible: true, TakenOver: takenOver})
		}
		if agentOp == "extract" {
			got = args
			return ok(map[string]any{"found": 1, "rows": []any{map[string]any{"标题": "第一篇"}}})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	// The user holds the tab: actions are refused, extract still reads.
	if _, err := h.call(context.Background(), "s1", "extract", agentArgs{List: ".item", Fields: map[string]string{"标题": "h3"}, MaxRows: 5}); err != nil {
		t.Fatalf("extract while taken over: %v", err)
	}
	if got["list"] != ".item" || got["fields"].(map[string]any)["标题"] != "h3" || got["maxRows"] != float64(5) {
		t.Fatalf("extract args = %v", got)
	}
	takenOver = false
	out, err := h.call(context.Background(), "s1", "run", agentArgs{Steps: []agentStep{{Op: "extract", agentArgs: agentArgs{List: ".item"}}}})
	if err != nil {
		t.Fatal(err)
	}
	steps := out.(map[string]any)["steps"].([]map[string]any)
	if len(steps) != 1 || steps[0]["result"] == nil {
		t.Fatalf("run steps = %v", steps)
	}
	for _, op := range f.seen() {
		if op == "eval:resolve" || op == "eval:click" || op == "eval:fill" {
			t.Fatalf("extract acted on the page: %v", f.seen())
		}
	}
}

func TestAgentWaitWithOnlyATimeoutPauses(t *testing.T) {
	h, f := newTestHub(nil)
	f.answer = page("https://a.com/")
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	start := time.Now()
	if _, err := h.call(context.Background(), "s1", "wait", agentArgs{TimeoutMs: 300}); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d < 300*time.Millisecond {
		t.Fatalf("wait returned after %v", d)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := h.call(ctx, "s1", "wait", agentArgs{TimeoutMs: 5000}); err == nil {
		t.Fatal("a cancelled wait should stop")
	}
}

// dragPage answers like a page with @e1 at (40,60) and @e2 at (240,60) in a
// 800×600 viewport, and records the resolves and the native drag.
func dragPage(resolves *[]map[string]any, drags *[]map[string]any) func(op, agentOp string, args map[string]any) string {
	return func(op, agentOp string, args map[string]any) string {
		switch {
		case agentOp == "resolve":
			*resolves = append(*resolves, args)
			switch args["ref"] {
			case "@e1", "e1":
				return ok(resolved{X: 40, Y: 60, Hit: true, VW: 800, VH: 600})
			case "@e2", "e2":
				return ok(resolved{X: 240, Y: 60, Hit: true, VW: 800, VH: 600})
			case "@e3":
				return ok(resolved{X: 300, Y: 900, Hit: false, VW: 800, VH: 600}) // below the fold
			}
			return fail("引用 @" + strings.TrimPrefix(fmt.Sprint(args["ref"]), "@") + " 已失效")
		case op == "drag":
			*drags = append(*drags, args)
			return ok(map[string]any{"method": "native"})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
}

func TestAgentDragBetweenTwoRefs(t *testing.T) {
	h, f := newTestHub(nil)
	var resolves, drags []map[string]any
	f.answer = dragPage(&resolves, &drags)
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "drag", agentArgs{From: &agentPoint{Ref: "@e1"}, To: &agentPoint{Ref: "@e2"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(drags) != 1 {
		t.Fatalf("native drags = %v (ops %v)", drags, f.seen())
	}
	d := drags[0]
	from, _ := d["from"].(map[string]any)
	to, _ := d["to"].(map[string]any)
	if from["x"] != 40.0 || from["y"] != 60.0 || to["x"] != 240.0 || to["y"] != 60.0 {
		t.Fatalf("drag payload = %v", d)
	}
	// 200 px: picked by distance, 8–12 moves, 500 ms when not careful.
	if d["steps"] != 8.0 || d["durationMs"] != 500.0 || d["human"] != false {
		t.Fatalf("drag pacing = %v", d)
	}
	// Both ends refs: the first may scroll into view, the second stays put.
	if len(resolves) != 2 || resolves[0]["stay"] != false || resolves[1]["stay"] != true {
		t.Fatalf("resolves = %v", resolves)
	}
	out := got.(map[string]any)
	if out["url"] != "https://a.com/" || out["title"] != "T" || out["method"] != "native" || out["from"] != "(40,60)" || out["to"] != "(240,60)" {
		t.Fatalf("result = %v", out)
	}
	for _, op := range f.seen() {
		if op == "click" || op == "eval:click" {
			t.Fatalf("a drag must not turn into a click: %v", f.seen())
		}
	}
}

func TestAgentDragMixesARefAndAPointWithoutScrolling(t *testing.T) {
	h, f := newTestHub(nil)
	var resolves, drags []map[string]any
	f.answer = dragPage(&resolves, &drags)
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	x, y := 412.0, 233.0
	if _, err := h.call(context.Background(), "s1", "drag", agentArgs{From: &agentPoint{Ref: "e1"}, To: &agentPoint{X: &x, Y: &y}, DragSteps: 20, DurationMs: 1200}); err != nil {
		t.Fatal(err)
	}
	if len(resolves) != 1 || resolves[0]["stay"] != true {
		t.Fatalf("a point read off the screen must not move: %v", resolves)
	}
	to, _ := drags[0]["to"].(map[string]any)
	if to["x"] != 412.0 || to["y"] != 233.0 || drags[0]["steps"] != 20.0 || drags[0]["durationMs"] != 1200.0 {
		t.Fatalf("drag payload = %v", drags[0])
	}
}

func TestAgentDragRefusesWhatIsNotADrag(t *testing.T) {
	h, f := newTestHub(nil)
	var resolves, drags []map[string]any
	f.answer = dragPage(&resolves, &drags)
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	num := func(v float64) *float64 { return &v }
	cases := []struct {
		name string
		args agentArgs
		want string
	}{
		{"no ends", agentArgs{}, "需要 from 和 to"},
		{"only from", agentArgs{From: &agentPoint{Ref: "e1"}}, "需要 from 和 to"},
		{"only to", agentArgs{To: &agentPoint{X: num(1), Y: num(2)}}, "需要 from 和 to"},
		{"empty end", agentArgs{From: &agentPoint{}, To: &agentPoint{Ref: "e2"}}, "要么给 ref"},
		{"x without y", agentArgs{From: &agentPoint{X: num(10)}, To: &agentPoint{Ref: "e2"}}, "x 和 y 都要给"},
		{"both ways", agentArgs{From: &agentPoint{Ref: "e1", X: num(1), Y: num(1)}, To: &agentPoint{Ref: "e2"}}, "二选一"},
		{"same point", agentArgs{From: &agentPoint{X: num(100), Y: num(100)}, To: &agentPoint{X: num(101), Y: num(100.5)}}, "用 click"},
		{"ref on itself", agentArgs{From: &agentPoint{Ref: "e1"}, To: &agentPoint{X: num(40), Y: num(60)}}, "用 click"},
		{"negative", agentArgs{From: &agentPoint{X: num(-5), Y: num(10)}, To: &agentPoint{X: num(100), Y: num(10)}}, "视口外"},
		{"ref off screen", agentArgs{From: &agentPoint{Ref: "e1"}, To: &agentPoint{Ref: "@e3"}}, "不在可见区域"},
		{"stale ref", agentArgs{From: &agentPoint{Ref: "@e9"}, To: &agentPoint{Ref: "e2"}}, "引用 @e9 已失效"},
	}
	for _, c := range cases {
		_, err := h.call(context.Background(), "s1", "drag", c.args)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%s: err = %v, want %q", c.name, err, c.want)
		}
	}
	if len(drags) != 0 {
		t.Fatalf("refused drags still reached the mouse: %v", drags)
	}
	for _, op := range f.seen() {
		if op == "click" || op == "eval:click" {
			t.Fatalf("a refused drag turned into a click: %v", f.seen())
		}
	}
}

func TestAgentDragOutsideTheViewport(t *testing.T) {
	h, f := newTestHub(nil)
	f.answer = func(op, agentOp string, args map[string]any) string {
		if op == "drag" {
			return fail("outside") // what the native side says past the view's edge
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	x1, y1, x2, y2 := 100.0, 100.0, 5000.0, 100.0
	_, err := h.call(context.Background(), "s1", "drag", agentArgs{From: &agentPoint{X: &x1, Y: &y1}, To: &agentPoint{X: &x2, Y: &y2}})
	if err == nil || !strings.Contains(err.Error(), "视口外") || strings.Contains(err.Error(), "outside") {
		t.Fatalf("err = %v", err)
	}
}

func TestAgentDragPassesHumanOn(t *testing.T) {
	h, f := newTestHub(nil)
	var resolves, drags []map[string]any
	f.answer = dragPage(&resolves, &drags)
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "drag", agentArgs{From: &agentPoint{Ref: "e1"}, To: &agentPoint{Ref: "e2"}, Human: true})
	if err != nil {
		t.Fatal(err)
	}
	if drags[0]["human"] != true || drags[0]["durationMs"] != 900.0 || got.(map[string]any)["method"] != "human" {
		t.Fatalf("careful drag = %v → %v", drags[0], got)
	}
}

func TestAgentDragStepsDecodeBesideRunSteps(t *testing.T) {
	var a agentArgs
	body := `{"steps":[{"op":"drag","from":{"ref":"@e1"},"to":{"x":412,"y":233},"steps":6,"durationMs":300},{"op":"click","ref":"e2"}]}`
	if err := json.Unmarshal([]byte(body), &a); err != nil {
		t.Fatal(err)
	}
	if len(a.Steps) != 2 {
		t.Fatalf("steps = %+v", a.Steps)
	}
	d := a.Steps[0]
	if d.Op != "drag" || d.From == nil || d.From.Ref != "@e1" || d.To == nil || *d.To.X != 412 || *d.To.Y != 233 || d.DragSteps != 6 || d.DurationMs != 300 || len(d.Steps) != 0 {
		t.Fatalf("drag step = %+v", d)
	}
	var one agentArgs
	if err := json.Unmarshal([]byte(`{"from":{"x":1,"y":2},"to":{"x":30,"y":2},"steps":"many"}`), &one); err == nil {
		t.Fatal("a steps that is neither a count nor a list should fail")
	}
}

func TestAgentRunsADragStep(t *testing.T) {
	h, f := newTestHub(nil)
	var resolves, drags []map[string]any
	f.answer = dragPage(&resolves, &drags)
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	steps := []agentStep{{Op: "drag", agentArgs: agentArgs{From: &agentPoint{Ref: "e1"}, To: &agentPoint{Ref: "e2"}}}}
	got, err := h.call(context.Background(), "s1", "run", agentArgs{Steps: steps})
	if err != nil {
		t.Fatal(err)
	}
	results := got.(map[string]any)["steps"].([]map[string]any)
	if len(results) != 1 || results[0]["error"] != nil || len(drags) != 1 {
		t.Fatalf("run = %v, drags %v", results, drags)
	}
}

// A captcha (a slider to drag) the agent tries itself, three times; still up
// after the third, actions stop and it is told to hand the browser over.
func TestACaptchaIsTriedThreeTimesThenHandedOver(t *testing.T) {
	h, f := newTestHub(nil)
	m := &modePage{url: "https://shop.example/", visible: true, risk: "拖动下方滑块", name: "加入购物车"}
	f.answer = m.answer
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	ctx := context.Background()
	got, err := h.call(ctx, "s1", "observe", agentArgs{})
	if err != nil || !strings.Contains(got.(map[string]any)["text"].(string), "还能试 3 次") {
		t.Fatalf("observe: %v %v", got, err)
	}
	for try := 1; try <= 3; try++ {
		if _, err := h.call(ctx, "s1", "click", agentArgs{Ref: "e1"}); err != nil {
			t.Fatalf("try %d refused: %v", try, err)
		}
		got, err = h.call(ctx, "s1", "observe", agentArgs{})
		if err != nil {
			t.Fatal(err)
		}
	}
	if text := got.(map[string]any)["text"].(string); !strings.Contains(text, "先停下") {
		t.Fatalf("after three failed tries observe still says try: %s", text)
	}
	if _, err := h.call(ctx, "s1", "click", agentArgs{Ref: "e1"}); err == nil || !strings.Contains(err.Error(), "试了 3 次") || !strings.Contains(err.Error(), "browser_tab_handoff") {
		t.Fatalf("a fourth try: %v", err)
	}
	if m.clicks != 3 {
		t.Fatalf("clicks %d", m.clicks)
	}
	// Solved (by the user): the count starts over.
	m.risk = ""
	if _, err := h.call(ctx, "s1", "observe", agentArgs{}); err != nil {
		t.Fatal(err)
	}
	m.risk = "拖动下方滑块"
	got, _ = h.call(ctx, "s1", "observe", agentArgs{})
	if !strings.Contains(got.(map[string]any)["text"].(string), "还能试 3 次") {
		t.Fatal("a new captcha did not start over")
	}
}

// hover moves the virtual mouse onto the ref and answers with the page as it
// is then, without clicking (row actions that show only under the pointer).
func TestAgentHoverMovesWithoutClickingAndReadsThePage(t *testing.T) {
	h, f := newTestHub(nil)
	f.answer = func(op, agentOp string, args map[string]any) string {
		switch {
		case agentOp == "resolve":
			return ok(resolved{X: 40, Y: 60, Hit: true, VW: 800, VH: 600})
		case op == "hover":
			if args["x"] != 40.0 || args["y"] != 60.0 {
				return fail("wrong point")
			}
			return ok(map[string]any{"method": "native"})
		case op == "click":
			return fail("hover must not click")
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	got, err := h.call(context.Background(), "s1", "hover", agentArgs{Ref: "@e1"})
	if err != nil {
		t.Fatal(err)
	}
	m := got.(map[string]any)
	if m["hovered"] != "@e1" {
		t.Fatalf("result = %v", m)
	}
	var hovered, observed bool
	for _, op := range f.seen() {
		switch op {
		case "hover":
			hovered = true
		case "eval:observe":
			observed = hovered
		case "click", "eval:click":
			t.Fatal("hover clicked")
		}
	}
	if !hovered || !observed {
		t.Fatalf("ops = %v", f.seen())
	}
}

func TestAgentHoverNeedsATarget(t *testing.T) {
	h, _ := newTestHub(page("https://a.com/"))
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	if _, err := h.call(context.Background(), "s1", "hover", agentArgs{}); err == nil || !strings.Contains(err.Error(), "hover 需要") {
		t.Fatalf("err = %v", err)
	}
}

// A hover whose pointer already rests on the target starts a little away, so
// the page sees the pointer come in (mouseenter) and opens its menu again.
func TestHoverStartComesInAgain(t *testing.T) {
	if x, y := winHoverStart(10, 10, 300, 300, 800, 600); x != 10 || y != 10 {
		t.Fatalf("far pointer moved its start: %v,%v", x, y)
	}
	if x, y := winHoverStart(300, 300, 302, 301, 800, 600); x != 302 || y != 241 {
		t.Fatalf("near pointer starts at %v,%v, want 60 px above the target", x, y)
	}
	// At the top edge it starts below instead, and always inside the page.
	if x, y := winHoverStart(400, 5, 400, 5, 800, 600); x != 400 || y != 65 {
		t.Fatalf("top edge: %v,%v", x, y)
	}
	if x, y := winHoverStart(790, 20, 790, 20, 800, 70); x != 730 || y != 20 {
		t.Fatalf("short page: %v,%v", x, y)
	}
}

// B站的投稿按钮叫「立即投稿」：和发布一样，点之前要用户确认（自媒体分发 12-11 审查发现以前不问）。
func TestPublishWordsCoverSubmitVideo(t *testing.T) {
	for _, label := range []string{"立即投稿", "发布", "发表", "删除作品"} {
		if !publishWords.MatchString(label) {
			t.Fatalf("%q should ask before clicking", label)
		}
	}
	if publishWords.MatchString("上传视频") {
		t.Fatal("upload is not a publish click")
	}
}

// A tab whose page is gone (the tab still stands in the sidebar, the native
// view does not): open asks the tab to show itself again and waits for it,
// instead of answering "closed, open it again" every time.
func TestAgentOpenRevivesATabWhosePageIsGone(t *testing.T) {
	var mu sync.Mutex
	revived := false
	h, f := newTestHub(nil)
	f.bind = func(req int64, session, _ string) { h.pageBind(fakeWin{}, req, session, "tab-9", false) }
	f.answer = func(op, agentOp string, args map[string]any) string {
		mu.Lock()
		back := revived
		mu.Unlock()
		if op == "state" && !back {
			return fail("no-view")
		}
		return page("https://b.com/")(op, agentOp, args)
	}
	go func() {
		for i := 0; i < 200; i++ {
			f.mu.Lock()
			for _, js := range f.hostJS {
				if strings.Contains(js, "__qiaoBrowserRevive(") && strings.Contains(js, `"view":"tab-9"`) && strings.Contains(js, `"url":"https://b.com/"`) {
					f.mu.Unlock()
					mu.Lock()
					revived = true
					mu.Unlock()
					return
				}
			}
			f.mu.Unlock()
			time.Sleep(10 * time.Millisecond)
		}
	}()
	got, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://b.com/"})
	if err != nil {
		t.Fatal(err)
	}
	if text, _ := got.(map[string]any)["text"].(string); !strings.Contains(text, "[@e1]") {
		t.Fatalf("open did not return the page: %v", got)
	}
	if nav := f.navCommands(); len(nav) != 0 {
		t.Fatalf("the revived tab loads the URL itself, but the hub sent %+v", nav)
	}
	if view, _ := h.viewFor("s1"); view != "tab-9" {
		t.Fatalf("session bound to %q", view)
	}
}

// A background page that died is made anew.
func TestAgentOpenRemakesADeadBackgroundPage(t *testing.T) {
	h, f := newTestHub(nil)
	f.bind = func(req int64, _, _ string) { h.pageBindFailed(req, "other-session") }
	h.mu.Lock()
	h.views["s1"] = backgroundPrefix + "s1"
	h.mu.Unlock()
	var mu sync.Mutex
	f.answer = func(op, agentOp string, args map[string]any) string {
		f.mu.Lock()
		made := false
		for _, c := range f.commands {
			if c.Op == browserOpBackground {
				made = true
			}
		}
		f.mu.Unlock()
		mu.Lock()
		defer mu.Unlock()
		if op == "state" && !made {
			return fail("no-view")
		}
		return page("https://b.com/")(op, agentOp, args)
	}
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://b.com/"}); err != nil {
		t.Fatal(err)
	}
	var bg []browserRequest
	f.mu.Lock()
	for _, c := range f.commands {
		if c.Op == browserOpBackground {
			bg = append(bg, c)
		}
	}
	f.mu.Unlock()
	if len(bg) != 1 || bg[0].URL != "https://b.com/" {
		t.Fatalf("background commands = %+v", bg)
	}
}

// A tab that does not bring its page back is forgotten, so the next open
// makes a new one rather than failing the same way again.
func TestAgentOpenForgetsATabThatStaysGone(t *testing.T) {
	if testing.Short() {
		t.Skip("waits out agentBindTimeout")
	}
	h, f := newTestHub(func(op, agentOp string, args map[string]any) string { return fail("no-view") })
	f.bind = func(req int64, session, _ string) { h.pageBind(fakeWin{}, req, session, "tab-9", false) }
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://b.com/"}); err == nil {
		t.Fatal("open succeeded with no page")
	}
	if view, err := h.viewFor("s1"); err == nil {
		t.Fatalf("session still bound to %q", view)
	}
}

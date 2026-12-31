package app

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// fakeDSH signs in with ?token=t (303 + cookie) and answers POST /api/bot only
// with that cookie, echoing the body.
type fakeDSH struct {
	*httptest.Server
	signIns atomic.Int32
	calls   atomic.Int32
	cookie  atomic.Value // the cookie value it currently takes
	reply   func(body string) string
	// feed answers GET /api/bot/feed (lane_stream_test.go); nil = 404.
	feed func(w http.ResponseWriter, r *http.Request)
}

func newFakeDSH(t *testing.T) *fakeDSH {
	t.Helper()
	f := &fakeDSH{}
	f.cookie.Store("c1")
	f.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/" && r.URL.Query().Get("token") == "t":
			f.signIns.Add(1)
			http.SetCookie(w, &http.Cookie{Name: "dsh-auth-x", Value: f.cookie.Load().(string), Path: "/", HttpOnly: true})
			w.Header().Set("location", "./")
			w.WriteHeader(http.StatusSeeOther)
		case r.Method == http.MethodGet && r.URL.Path == "/api/bot/feed" && f.feed != nil:
			c, err := r.Cookie("dsh-auth-x")
			if err != nil || c.Value != f.cookie.Load().(string) {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			f.feed(w, r)
		case r.Method == http.MethodPost && r.URL.Path == "/api/bot":
			c, err := r.Cookie("dsh-auth-x")
			if err != nil || c.Value != f.cookie.Load().(string) {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			f.calls.Add(1)
			body, _ := io.ReadAll(r.Body)
			out := string(body)
			if f.reply != nil {
				out = f.reply(out)
			}
			_, _ = io.WriteString(w, out)
		default:
			w.WriteHeader(http.StatusUnauthorized)
		}
	}))
	t.Cleanup(f.Close)
	return f
}

func testLane(f *fakeDSH) *localLane {
	l := newLocalLane()
	l.setURL(f.URL + "/?token=t")
	return l
}

func TestLaneSignsInOnceAndForwards(t *testing.T) {
	f := newFakeDSH(t)
	l := testLane(f)
	for i := 0; i < 3; i++ {
		r := l.do(context.Background(), "api/bot", `{"endpoint":"chat"}`)
		if r.code != "" || r.status != 200 || r.text != `{"endpoint":"chat"}` {
			t.Fatalf("reply %d = %+v", i, r)
		}
	}
	if n := f.signIns.Load(); n != 1 {
		t.Fatalf("sign-ins = %d, want 1", n)
	}
}

func TestLaneSignsInAgainWhenRefused(t *testing.T) {
	f := newFakeDSH(t)
	l := testLane(f)
	if r := l.do(context.Background(), "api/bot", "{}"); r.status != 200 {
		t.Fatalf("first = %+v", r)
	}
	f.cookie.Store("c2") // dsh no longer takes the old cookie
	if r := l.do(context.Background(), "api/bot", "{}"); r.status != 200 || r.code != "" {
		t.Fatalf("after refusal = %+v", r)
	}
	if n := f.signIns.Load(); n != 2 {
		t.Fatalf("sign-ins = %d, want 2", n)
	}
}

func TestLaneUnavailableWithoutDSHOrSignIn(t *testing.T) {
	if r := newLocalLane().do(context.Background(), "api/bot", "{}"); r.code != laneUnavailable {
		t.Fatalf("no dsh = %+v", r)
	}
	f := newFakeDSH(t)
	l := newLocalLane()
	l.setURL(f.URL + "/?token=wrong")
	if r := l.do(context.Background(), "api/bot", "{}"); r.code != laneUnavailable {
		t.Fatalf("bad token = %+v", r)
	}
	if f.calls.Load() != 0 {
		t.Fatal("the call reached dsh without a sign-in")
	}
}

func TestLaneTooLarge(t *testing.T) {
	f := newFakeDSH(t)
	f.reply = func(string) string { return strings.Repeat("x", laneMaxReply+1) }
	if r := testLane(f).do(context.Background(), "api/bot", "{}"); r.code != laneTooLarge {
		t.Fatalf("reply = code %q status %d", r.code, r.status)
	}
}

func TestLaneNewDSHSignsInAgain(t *testing.T) {
	a, b := newFakeDSH(t), newFakeDSH(t)
	l := testLane(a)
	_ = l.do(context.Background(), "api/bot", "{}")
	l.setURL(b.URL + "/?token=t")
	if r := l.do(context.Background(), "api/bot", "{}"); r.status != 200 {
		t.Fatalf("reply = %+v", r)
	}
	if b.signIns.Load() != 1 {
		t.Fatal("the new dsh was not signed in to")
	}
}

func TestLaneFromPage(t *testing.T) {
	l := newLocalLane()
	l.setURL("http://127.0.0.1:4000/?token=t")
	main := runtime.GOOS != "windows"
	cases := []struct {
		name   string
		origin *application.OriginInfo
		want   bool
	}{
		{"nil", nil, false},
		{"page", &application.OriginInfo{Origin: "http://127.0.0.1:4000/", TopOrigin: "http://127.0.0.1:4000/", IsMainFrame: true}, true},
		{"other port", &application.OriginInfo{Origin: "http://127.0.0.1:4001/", IsMainFrame: true}, false},
		{"web page", &application.OriginInfo{Origin: "https://example.com/", IsMainFrame: true}, false},
		{"localhost alias", &application.OriginInfo{Origin: "http://localhost:4000/", IsMainFrame: true}, false},
	}
	if main {
		cases = append(cases, struct {
			name   string
			origin *application.OriginInfo
			want   bool
		}{"iframe", &application.OriginInfo{Origin: "http://127.0.0.1:4000/x", IsMainFrame: false}, false})
	}
	for _, c := range cases {
		if got := l.fromPage(c.origin); got != c.want {
			t.Errorf("%s: fromPage = %v, want %v", c.name, got, c.want)
		}
	}
	if newLocalLane().fromPage(&application.OriginInfo{Origin: "http://127.0.0.1:4000/", IsMainFrame: true}) {
		t.Error("a lane without dsh took a page")
	}
}

// captured collects what the lane hands back to the page.
type captured struct {
	mu  sync.Mutex
	got []string
	ch  chan struct{}
}

func capture(l *localLane) *captured {
	c := &captured{ch: make(chan struct{}, 16)}
	l.eval = func(_ application.Window, js string) {
		c.mu.Lock()
		c.got = append(c.got, js)
		c.mu.Unlock()
		c.ch <- struct{}{}
	}
	return c
}

func (c *captured) wait(t *testing.T) string {
	t.Helper()
	select {
	case <-c.ch:
	case <-time.After(5 * time.Second):
		t.Fatal("no reply")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.got[len(c.got)-1]
}

func TestLaneHandle(t *testing.T) {
	f := newFakeDSH(t)
	l := testLane(f)
	c := capture(l)
	page := &application.OriginInfo{Origin: f.URL + "/", TopOrigin: f.URL + "/", IsMainFrame: true}

	if l.handle(nil, page, "qiao:copy:x") {
		t.Fatal("took another message")
	}
	if !l.handle(nil, page, `qiao:lane:{"id":"p-1","path":"api/bot","body":"{\"a\":1}"}`) {
		t.Fatal("did not take a lane message")
	}
	if js := c.wait(t); js != `window.__qiaoLaneReply&&window.__qiaoLaneReply("p-1",200,"{\"a\":1}","")` {
		t.Fatalf("reply = %s", js)
	}

	l.handle(nil, page, `qiao:lane:{"id":"p-2","path":"api/qiao-settings","body":"{}"}`)
	if js := c.wait(t); !strings.Contains(js, `"p-2",0,`) || !strings.Contains(js, `"unavailable"`) {
		t.Fatalf("other path = %s", js)
	}
	// Relay calls filling their own slots leave the local ones free
	// (2026-12-07: other devices' reads hang for tens of seconds).
	for i := 0; i < laneRemoteSlots; i++ {
		l.slots["api/remote"] <- struct{}{}
	}
	l.handle(nil, page, `qiao:lane:{"id":"p-4","path":"api/bot","body":"{}"}`)
	if js := c.wait(t); !strings.Contains(js, `"p-4",200,`) {
		t.Fatalf("api/bot with api/remote full = %s", js)
	}
	for i := 0; i < laneRemoteSlots; i++ {
		<-l.slots["api/remote"]
	}
	// Another sender gets nothing back (the reply would run in the page).
	other := &application.OriginInfo{Origin: "https://example.com/", IsMainFrame: true}
	if !l.handle(nil, other, `qiao:lane:{"id":"p-3","path":"api/bot","body":"{}"}`) {
		t.Fatal("did not take a lane message from another sender")
	}
	select {
	case <-c.ch:
		t.Fatal("answered another sender")
	case <-time.After(100 * time.Millisecond):
	}
	// A bad id gets no reply at all (it would go into a script).
	l.handle(nil, page, `qiao:lane:{"id":"x\");alert(1)//","path":"api/bot","body":"{}"}`)
	select {
	case <-c.ch:
		t.Fatal("answered a bad id")
	case <-time.After(100 * time.Millisecond):
	}
	if n := f.calls.Load(); n != 2 { // p-1 and p-4
		t.Fatalf("dsh calls = %d, want 2", n)
	}
}

func TestLaneCancel(t *testing.T) {
	f := newFakeDSH(t)
	release := make(chan struct{})
	f.reply = func(s string) string { <-release; return s }
	l := testLane(f)
	c := capture(l)
	page := &application.OriginInfo{Origin: f.URL + "/", TopOrigin: f.URL + "/", IsMainFrame: true}
	l.handle(nil, page, `qiao:lane:{"id":"p-9","path":"api/bot","body":"{}"}`)
	deadline := time.Now().Add(5 * time.Second)
	for f.calls.Load() == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	l.handle(nil, &application.OriginInfo{Origin: "https://example.com/", IsMainFrame: true}, "qiao:lane-cancel:p-9")
	l.mu.Lock()
	still := l.cancels["p-9"] != nil
	l.mu.Unlock()
	if !still {
		t.Fatal("another sender cancelled the page's call")
	}
	if !l.handle(nil, page, "qiao:lane-cancel:p-9") {
		t.Fatal("did not take the cancel")
	}
	close(release)
	select {
	case <-c.ch:
		t.Fatal("answered a cancelled call")
	case <-time.After(200 * time.Millisecond):
	}
}

func TestHarnessInitHasLane(t *testing.T) {
	if !strings.Contains(harnessInitJS(), "window.__qiaoLane") {
		t.Fatal("harness init script lacks the lane")
	}
}

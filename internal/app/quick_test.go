package app

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type fakeQuickControl struct {
	mu       sync.Mutex
	hides    int
	autos    int
	reveals  int
	heights  []int
	sessions []string
	mics     int
	box      *quickSpot // on screen there
	letGos   int
	drags    int
	clicked  bool // clickedAway's answer
	aways    int
	focused  int      // refocus calls
	talks    []string // talked ids
	talkOns  int      // talk calls (the mic button)
	escs     []bool   // watchEsc calls
	prompts  []bool   // promptUp calls
}

func (f *fakeQuickControl) promptUp(on bool) {
	f.mu.Lock()
	f.prompts = append(f.prompts, on)
	f.mu.Unlock()
}

func (f *fakeQuickControl) letGo() { f.mu.Lock(); f.letGos++; f.mu.Unlock() }
func (f *fakeQuickControl) clickedAway() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.aways++
	return f.clicked
}
func (f *fakeQuickControl) drag()    { f.mu.Lock(); f.drags++; f.mu.Unlock() }
func (f *fakeQuickControl) refocus() { f.mu.Lock(); f.focused++; f.mu.Unlock() }
func (f *fakeQuickControl) talked(id string) {
	f.mu.Lock()
	f.talks = append(f.talks, id)
	f.mu.Unlock()
}
func (f *fakeQuickControl) talk() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.talkOns++
	return "7"
}
func (f *fakeQuickControl) watchEsc(on bool) {
	f.mu.Lock()
	f.escs = append(f.escs, on)
	f.mu.Unlock()
}

func (f *fakeQuickControl) spot() (quickSpot, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.box == nil {
		return quickSpot{}, false
	}
	return *f.box, true
}

func (f *fakeQuickControl) micAccess() { f.mu.Lock(); f.mics++; f.mu.Unlock() }

func (f *fakeQuickControl) hide(auto bool) {
	f.mu.Lock()
	if auto {
		f.autos++
	} else {
		f.hides++
	}
	f.mu.Unlock()
}
func (f *fakeQuickControl) reveal() { f.mu.Lock(); f.reveals++; f.mu.Unlock() }
func (f *fakeQuickControl) resize(w, h int) {
	f.mu.Lock()
	f.heights = append(f.heights, w*10000+h)
	f.mu.Unlock()
}
func (f *fakeQuickControl) openSession(id string) {
	f.mu.Lock()
	f.sessions = append(f.sessions, id)
	f.mu.Unlock()
}

func newQuickTest(t *testing.T) (*quickHub, *fakeQuickControl, *httptest.Server) {
	t.Helper()
	hub := newQuickHub()
	ctl := &fakeQuickControl{}
	srv := httptest.NewServer(quickHandler(hub, "page", "agent", func() string { return "<html>box</html>" }, ctl))
	t.Cleanup(srv.Close)
	return hub, ctl, srv
}

func quickPost(t *testing.T, url, auth, body string) int {
	t.Helper()
	req, _ := http.NewRequest(http.MethodPost, url, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	return res.StatusCode
}

func TestQuickSubmitNeedsThePlugin(t *testing.T) {
	hub := newQuickHub()
	if err := hub.submit(quickRequest{ID: "a", Text: "hi"}); err != errQuickNoAgent {
		t.Fatalf("no poll yet: got %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	hub.next(ctx, time.Second) // a poll marks the plugin as there
	if err := hub.submit(quickRequest{ID: "a", Text: "hi"}); err != nil {
		t.Fatalf("after a poll: %v", err)
	}
	clock := time.Now().Add(quickPluginFresh + time.Second)
	hub.now = func() time.Time { return clock }
	if err := hub.submit(quickRequest{ID: "b", Text: "hi"}); err != errQuickNoAgent {
		t.Fatalf("stale poll: got %v", err)
	}
}

func TestQuickNextWaitsForASubmit(t *testing.T) {
	hub := newQuickHub()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	hub.next(ctx, time.Second)
	got := make(chan quickRequest, 1)
	go func() {
		r, ok := hub.next(context.Background(), 5*time.Second)
		if ok {
			got <- r
		}
	}()
	time.Sleep(50 * time.Millisecond)
	if err := hub.submit(quickRequest{ID: "x1", Text: "打开微信"}); err != nil {
		t.Fatal(err)
	}
	select {
	case r := <-got:
		if r.ID != "x1" || r.Text != "打开微信" {
			t.Fatalf("got %+v", r)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the waiting poll never got the request")
	}
	if _, ok := hub.next(context.Background(), 30*time.Millisecond); ok {
		t.Fatal("a request was handed out twice")
	}
}

func TestQuickQueueDropsOldAndCaps(t *testing.T) {
	hub := newQuickHub()
	clock := time.Now()
	hub.now = func() time.Time { return clock }
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	hub.next(ctx, time.Second)
	_ = hub.submit(quickRequest{ID: "old", Text: "x"})
	clock = clock.Add(quickQueueTTL + time.Second)
	hub.polled = clock
	for i := 0; i < quickMaxQueue+2; i++ {
		_ = hub.submit(quickRequest{ID: "n" + string(rune('a'+i)), Text: "x"})
	}
	if len(hub.queue) != quickMaxQueue {
		t.Fatalf("queue %d, want %d", len(hub.queue), quickMaxQueue)
	}
	for _, r := range hub.queue {
		if r.ID == "old" || r.ID == "na" || r.ID == "nb" {
			t.Fatalf("%s should have been dropped", r.ID)
		}
	}
}

func TestQuickHandlerTokens(t *testing.T) {
	_, _, srv := newQuickTest(t)
	for _, c := range []struct {
		method, path, auth string
		want               int
	}{
		{"GET", "/quick/?t=page", "", 200},
		{"GET", "/quick/?t=wrong", "", 403},
		{"GET", "/quick/", "", 403},
		{"GET", "/quick/agent/next", "Bearer page", 403},
		{"GET", "/quick/agent/next?t=page", "", 403},
		{"POST", "/quick/agent/status", "Bearer wrong", 403},
		{"GET", "/elsewhere?t=page", "", 403},
	} {
		req, _ := http.NewRequest(c.method, srv.URL+c.path, nil)
		if c.auth != "" {
			req.Header.Set("Authorization", c.auth)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != c.want {
			t.Errorf("%s %s (%q): %d, want %d", c.method, c.path, c.auth, res.StatusCode, c.want)
		}
	}
}

func TestQuickHandlerSubmit(t *testing.T) {
	hub, _, srv := newQuickTest(t)
	url := srv.URL + "/quick/submit?t=page"
	if got := quickPost(t, url, "", `{"id":"q1","text":"hi"}`); got != http.StatusServiceUnavailable {
		t.Fatalf("before the plugin polled: %d", got)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	hub.next(ctx, time.Second)
	for _, c := range []struct {
		body string
		want int
	}{ // in order: q1 is queued first
		{`{"id":"q1","text":"  打开备忘录  "}`, 204},
		{`{"id":"q2","audio":"UklGRg=="}`, 204},
		{`{"id":"q3","text":"   "}`, 400},              // nothing
		{`{"id":"q4","text":"a","audio":"UklG"}`, 400}, // both
		{`{"id":"bad id","text":"a"}`, 400},
		{`{"text":"a"}`, 400},
		{`not json`, 400},
	} {
		if got := quickPost(t, url, "", c.body); got != c.want {
			t.Errorf("%s: %d, want %d", c.body, got, c.want)
		}
	}
	r, ok := hub.next(context.Background(), time.Second)
	if !ok || r.Text != "打开备忘录" {
		t.Fatalf("first queued: %+v %v", r, ok)
	}
	long := `{"id":"q5","text":"` + strings.Repeat("字", quickMaxText+1) + `"}`
	if got := quickPost(t, url, "", long); got != 400 {
		t.Errorf("too long: %d", got)
	}
}

func TestQuickHandlerHandsOverTheBoxAndTheMicDelay(t *testing.T) {
	hub, ctl, srv := newQuickTest(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	hub.next(ctx, time.Second) // the plugin has polled
	take := func() quickRequest {
		t.Helper()
		req, _ := http.NewRequest("GET", srv.URL+"/quick/agent/next", nil)
		req.Header.Set("Authorization", "Bearer agent")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var got quickRequest
		if err := json.NewDecoder(res.Body).Decode(&got); err != nil {
			t.Fatalf("next: %v (status %d)", err, res.StatusCode)
		}
		return got
	}
	// The box is closed: nothing about it.
	if code := quickPost(t, srv.URL+"/quick/submit?t=page", "", `{"id":"q1","audio":"UklGRg==","micMs":420,"ask":"a3"}`); code != 204 {
		t.Fatalf("submit: %d", code)
	}
	// ask (the question in the box when the user began) goes on as it is.
	if got := take(); got.Box != nil || got.MicMs != 420 || got.Ask != "a3" {
		t.Fatalf("closed box: %+v", got)
	}
	// On screen: its window and size go along, with a partial too; a delay out of range is cut.
	ctl.mu.Lock()
	ctl.box = &quickSpot{Window: 208, W: 320, H: 66}
	ctl.mu.Unlock()
	if code := quickPost(t, srv.URL+"/quick/partial?t=page", "", `{"id":"q2","audio":"UklGRg==","micMs":999999}`); code != 204 {
		t.Fatalf("partial: %d", code)
	}
	if got := take(); got.Box == nil || *got.Box != (quickSpot{Window: 208, W: 320, H: 66}) || got.MicMs != 60000 || !got.Partial {
		t.Fatalf("open box: %+v", got)
	}
	// A sentence cut from hands-free listening says so (audio only).
	if code := quickPost(t, srv.URL+"/quick/submit?t=page", "", `{"id":"q3","audio":"UklGRg==","talk":true}`); code != 204 {
		t.Fatalf("talk submit: %d", code)
	}
	if got := take(); !got.Talk {
		t.Fatalf("talk: %+v", got)
	}
	if code := quickPost(t, srv.URL+"/quick/submit?t=page", "", `{"id":"q4","text":"打开","talk":true}`); code != 400 {
		t.Fatalf("talk with text: %d", code)
	}
}

func TestQuickHubOnlyItsOwnEndEndsTheWork(t *testing.T) {
	// Hands-free: a sentence said while something is worked on came to
	// nothing (failed, or done for another request): the work goes on.
	hub := newQuickHub()
	hub.publish(quickEvent{Kind: "status", Phase: "started", ID: "q1"})
	hub.publish(quickEvent{Kind: "status", Phase: "failed", ID: "q2"})
	hub.publish(quickEvent{Kind: "status", Phase: "done", ID: "q3"})
	if !hub.isRunning() {
		t.Fatal("another request's end ended the work")
	}
	// A steer goes into it: the end of the request (or of the steer) ends it.
	hub.publish(quickEvent{Kind: "status", Phase: "steered", ID: "q4"})
	hub.publish(quickEvent{Kind: "status", Phase: "done", ID: "q1"})
	if hub.isRunning() {
		t.Fatal("the end of the request the steer went into")
	}
	hub.publish(quickEvent{Kind: "status", Phase: "started", ID: "q5"})
	hub.publish(quickEvent{Kind: "status", Phase: "steered", ID: "q6"})
	hub.publish(quickEvent{Kind: "status", Phase: "failed", ID: "q6"})
	if hub.isRunning() {
		t.Fatal("the steer's own end")
	}
	// A background run goes on after the turn: another request's end leaves it, background-end ends it.
	hub.publish(quickEvent{Kind: "status", Phase: "background", ID: "q7"})
	hub.publish(quickEvent{Kind: "status", Phase: "failed", ID: "q8"})
	if !hub.isRunning() {
		t.Fatal("another request's end ended the background run")
	}
	hub.publish(quickEvent{Kind: "status", Phase: "background-end", ID: "q7"})
	if hub.isRunning() {
		t.Fatal("background-end")
	}
}

// holdWatch runs a hold watch on a fake key: down, releases count up.
func holdWatch(t *testing.T, seen bool) (*quickPanel, chan quickEvent, *atomic.Bool, *atomic.Int64, chan struct{}) {
	t.Helper()
	old := quickReleaseSeen.Load()
	quickReleaseSeen.Store(seen)
	t.Cleanup(func() { quickReleaseSeen.Store(old) })
	hub := newQuickHub()
	events, cancel := hub.subscribe()
	t.Cleanup(cancel)
	down := &atomic.Bool{}
	down.Store(true)
	rel := &atomic.Int64{}
	q := &quickPanel{hub: hub, keyHeld: down.Load, releases: rel.Load}
	q.holding.Store(true)
	done := make(chan struct{})
	go func() { q.watchHold(false, false, false); close(done) }()
	return q, events, down, rel, done
}

func nextKind(t *testing.T, events chan quickEvent, want string) {
	t.Helper()
	select {
	case e := <-events:
		if e.Kind != want {
			t.Fatalf("event %q, want %q", e.Kind, want)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("no %q", want)
	}
}

func TestQuickHoldWaitsForTheShortcutsReleaseWhenTheKeyReadsUp(t *testing.T) {
	// An app came to the front while the user still talks: the key reads up,
	// the recording goes on until the shortcut's release comes.
	_, events, down, rel, done := holdWatch(t, true)
	nextKind(t, events, "hold")
	down.Store(false)
	select {
	case <-done:
		t.Fatal("ended on the key reading up while the release events are known to come")
	case <-time.After(400 * time.Millisecond):
	}
	rel.Add(1)
	nextKind(t, events, "release")
	<-done
	if !quickReleaseSeen.Load() {
		t.Error("a release seen")
	}
}

func TestQuickHoldEndsOnTheKeyWithoutReleaseEvents(t *testing.T) {
	// No release seen yet: a short wait for the first, then the key decides.
	_, events, down, _, done := holdWatch(t, false)
	nextKind(t, events, "hold")
	start := time.Now()
	down.Store(false)
	nextKind(t, events, "release")
	<-done
	if d := time.Since(start); d < quickReleaseFirst || d > quickReleaseFirst+time.Second {
		t.Errorf("ended after %v", d)
	}
}

func TestQuickHoldEndsOnTheRelease(t *testing.T) {
	_, events, _, rel, done := holdWatch(t, true)
	nextKind(t, events, "hold")
	rel.Add(1) // the key goes up: its event may come before its state reads up
	nextKind(t, events, "release")
	<-done
}

func TestQuickHandlerStopAndLetGo(t *testing.T) {
	hub, ctl, srv := newQuickTest(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	hub.next(ctx, time.Second) // the plugin has polled
	// What was said so far for the next sentence is not dropped by a stop.
	if err := hub.submitPartial(quickRequest{ID: "q7", Audio: "UklGRg=="}); err != nil {
		t.Fatal(err)
	}
	if code := quickPost(t, srv.URL+"/quick/stop?t=page", "", `{"id":"q7"}`); code != 204 {
		t.Fatalf("stop: %d", code)
	}
	if code := quickPost(t, srv.URL+"/quick/stop?t=page", "", `{"id":"bad id"}`); code != 400 {
		t.Fatalf("bad stop: %d", code)
	}
	got := []quickRequest{}
	for len(got) < 2 {
		req, ok := hub.next(context.Background(), time.Second)
		if !ok {
			t.Fatalf("next: only %+v", got)
		}
		got = append(got, req)
	}
	stops := 0
	for _, r := range got {
		if r.Stop && r.ID == "q7" && r.Audio == "" {
			stops++
		}
	}
	if stops != 1 || len(got) != 2 {
		t.Fatalf("got %+v", got)
	}
	// An answer to a question goes to the plugin as it is; not an object: refused.
	if code := quickPost(t, srv.URL+"/quick/answer?t=page", "", `{"id":"q7","answer":{"ask":"a1","answers":[{"id":"x","selected":["按原文发送"]}]}}`); code != 204 {
		t.Fatalf("answer: %d", code)
	}
	if code := quickPost(t, srv.URL+"/quick/answer?t=page", "", `{"id":"q7","answer":"yes"}`); code != 400 {
		t.Fatalf("bad answer: %d", code)
	}
	if req, ok := hub.next(context.Background(), time.Second); !ok || req.ID != "q7" || !strings.Contains(string(req.Answer), "按原文发送") {
		t.Fatalf("answer: %+v", req)
	}
	// 「继续」 on a paused task (spec §5) goes the same way, under the box's
	// own id: the plugin keeps box ids plain (a resumed task keeps its id; only
	// the session's prompt id carries "~"), so a "~" id stays refused.
	if code := quickPost(t, srv.URL+"/quick/answer?t=page", "", `{"id":"q7","answer":{"resume":true}}`); code != 204 {
		t.Fatalf("resume: %d", code)
	}
	if req, ok := hub.next(context.Background(), time.Second); !ok || req.ID != "q7" || string(req.Answer) != `{"resume":true}` {
		t.Fatalf("resume: %+v", req)
	}
	if code := quickPost(t, srv.URL+"/quick/answer?t=page", "", `{"id":"q7~r1","answer":{"resume":true}}`); code != 400 {
		t.Fatalf("resume with a prompt id: %d", code)
	}
	// The plugin's question goes out to the page with its body, and brings the box up.
	events, unsub := hub.subscribe()
	defer unsub()
	if code := quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q7","phase":"ask","ask":{"id":"a1","questions":[]}}`); code != 204 {
		t.Fatalf("ask status: %d", code)
	}
	select {
	case e := <-events:
		if e.Phase != "ask" || !strings.Contains(string(e.Ask), `"a1"`) {
			t.Fatalf("ask event %+v", e)
		}
	case <-time.After(time.Second):
		t.Fatal("no ask event")
	}
	if code := quickPost(t, srv.URL+"/quick/letgo?t=page", "", `{}`); code != 204 || ctl.letGos != 1 {
		t.Fatalf("letgo: %d, %d", code, ctl.letGos)
	}
}

// The box lost the keyboard while words were said into it: the shell says
// whether the user clicked away (only then does the page close it).
func TestQuickAwayTellsAClick(t *testing.T) {
	_, ctl, srv := newQuickTest(t)
	away := func() (int, map[string]bool) {
		t.Helper()
		res, err := http.Post(srv.URL+"/quick/away?t=page", "application/json", strings.NewReader(`{}`))
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var v map[string]bool
		_ = json.NewDecoder(res.Body).Decode(&v)
		return res.StatusCode, v
	}
	if code, v := away(); code != 200 || v["clicked"] {
		t.Fatalf("no click: %d %v", code, v)
	}
	if ctl.focused != 1 {
		t.Fatalf("not left by the user: the keyboard taken back %d times", ctl.focused)
	}
	ctl.mu.Lock()
	ctl.clicked = true
	ctl.mu.Unlock()
	if code, v := away(); code != 200 || !v["clicked"] {
		t.Fatalf("clicked: %d %v", code, v)
	}
	if ctl.aways != 2 || ctl.focused != 1 {
		t.Fatalf("asked %d times, refocused %d", ctl.aways, ctl.focused)
	}
	if res, err := http.Get(srv.URL + "/quick/away?t=page"); err != nil || res.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("GET: %v %v", res, err)
	} else {
		res.Body.Close()
	}
	if code := quickPost(t, srv.URL+"/quick/away", "", `{}`); code == 200 {
		t.Fatal("no page token: answered")
	}
	q := &quickPanel{}
	_ = q.clickedAway() // the system's count (or unknown off macOS): never panics
	q.refocus()         // no window yet: nothing
}

func TestQuickHandlerAgentNextAndStatus(t *testing.T) {
	hub, ctl, srv := newQuickTest(t)
	events, cancel := hub.subscribe()
	defer cancel()
	// The plugin's poll: nothing queued → 204 after the hold (short here).
	go func() {
		time.Sleep(50 * time.Millisecond)
		_ = hub.submit(quickRequest{ID: "q9", Text: "关掉夜览"})
	}()
	req, _ := http.NewRequest("GET", srv.URL+"/quick/agent/next", nil)
	req.Header.Set("Authorization", "Bearer agent")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var got quickRequest
	if err := json.NewDecoder(res.Body).Decode(&got); err != nil || got.ID != "q9" {
		t.Fatalf("next: %+v %v (status %d)", got, err, res.StatusCode)
	}
	res.Body.Close()

	if code := quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q9","phase":"started","session":"s1","kind":"open"}`); code != 204 {
		t.Fatalf("status: %d", code)
	}
	e := <-events
	if e.Kind != "status" || e.Phase != "started" || e.Session != "s1" {
		t.Fatalf("event %+v (the plugin cannot pick the kind)", e)
	}
	if !hub.isRunning() || ctl.reveals != 0 {
		t.Fatalf("started: running %v, reveals %d", hub.isRunning(), ctl.reveals)
	}
	// An end shown early in the host's words: the box comes up, but the
	// Agent is still writing (and can still be stopped) until the next done;
	// that one (again) fills the card without bringing the box back.
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q9","phase":"done","reply":"做好了","early":true}`)
	if e := <-events; !e.Early || e.Again {
		t.Fatalf("early event %+v", e)
	}
	if !hub.isRunning() || ctl.reveals != 1 {
		t.Fatalf("early done: running %v, reveals %d", hub.isRunning(), ctl.reveals)
	}
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q9","phase":"done","reply":"关好了","again":true}`)
	if e := <-events; !e.Again || e.Reply != "关好了" {
		t.Fatalf("again event %+v", e)
	}
	if hub.isRunning() || ctl.reveals != 1 {
		t.Fatalf("again: running %v, reveals %d", hub.isRunning(), ctl.reveals)
	}
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q9","phase":"started","session":"s1"}`)
	<-events
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q9","phase":"done","reply":"关好了","acted":true}`)
	if e := <-events; !e.Acted || e.Answer {
		t.Fatalf("acted (the computer was worked) goes on to the page: %+v", e)
	}
	if hub.isRunning() || ctl.reveals != 2 {
		t.Fatalf("done: running %v, reveals %d", hub.isRunning(), ctl.reveals)
	}
	// The turn is over but its background run goes on (user 12-21): still
	// running (the stop button, Esc), without bringing the box up; until it ends.
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q9","phase":"background","session":"s1"}`)
	<-events
	if !hub.isRunning() || ctl.reveals != 2 {
		t.Fatalf("background: running %v, reveals %d", hub.isRunning(), ctl.reveals)
	}
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"other","phase":"background-end"}`)
	<-events
	if !hub.isRunning() {
		t.Fatal("another request's background end stopped this one")
	}
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q9","phase":"background-end"}`)
	<-events
	if hub.isRunning() || ctl.reveals != 2 {
		t.Fatalf("background end: running %v, reveals %d", hub.isRunning(), ctl.reveals)
	}
	// The voice model finished downloading: the box comes up to say so; a note
	// while the key is held (preparing) does not bring it up.
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"p1","phase":"preparing","text":"下载"}`)
	<-events
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"","phase":"ready","text":"下好了"}`)
	if e := <-events; e.Phase != "ready" || hub.isRunning() || ctl.reveals != 3 {
		t.Fatalf("ready: %+v, reveals %d", e, ctl.reveals)
	}
}

// A question the user asked (user 12-21: the weather, what day tomorrow is):
// the plugin marks its end answer, and the page gets it to show the reply as
// the answer, not 「做完了」.
func TestQuickStatusAnswerGoesOnToThePage(t *testing.T) {
	hub, _, srv := newQuickTest(t)
	events, cancel := hub.subscribe()
	defer cancel()
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q1","phase":"started","session":"s1"}`)
	<-events
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q1","phase":"done","reply":"明天是 12 月 22 日，星期二。","answer":true,"acted":true}`)
	if e := <-events; !e.Answer || !e.Acted || e.Reply == "" {
		t.Fatalf("answer event %+v", e)
	}
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q2","phase":"done","reply":"好了"}`)
	if e := <-events; e.Answer {
		t.Fatalf("not an answer: %+v", e)
	}
}

func TestQuickHandlerPageCalls(t *testing.T) {
	_, ctl, srv := newQuickTest(t)
	if quickPost(t, srv.URL+"/quick/hide?t=page", "", `{}`) != 204 || ctl.hides != 1 || ctl.autos != 0 {
		t.Fatal("hide")
	}
	if quickPost(t, srv.URL+"/quick/hide?t=page&auto=1", "", `{}`) != 204 || ctl.hides != 1 || ctl.autos != 1 {
		t.Fatal("the page's timer is an auto hide")
	}
	if quickPost(t, srv.URL+"/quick/size?t=page", "", `{"width":360,"height":180}`) != 204 || len(ctl.heights) != 1 || ctl.heights[0] != 360*10000+180 {
		t.Fatal("size")
	}
	if quickPost(t, srv.URL+"/quick/open?t=page", "", `{"session":"sess-1"}`) != 204 || len(ctl.sessions) != 1 {
		t.Fatal("open")
	}
	if quickPost(t, srv.URL+"/quick/mic?t=page", "", `{}`) != 204 || ctl.mics != 1 {
		t.Fatalf("mic access not asked for: %d", ctl.mics)
	}
	if quickPost(t, srv.URL+"/quick/mic", "", `{}`) == 204 {
		t.Fatal("mic access without the page token")
	}
	if quickPost(t, srv.URL+"/quick/open?t=page", "", `{"session":"x\"; alert(1)"}`) != 400 {
		t.Fatal("open with a bad id")
	}
}

func TestQuickEventsStream(t *testing.T) {
	hub, _, srv := newQuickTest(t)
	res, err := http.Get(srv.URL + "/quick/events?t=page")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if ct := res.Header.Get("Content-Type"); ct != "text/event-stream" {
		t.Fatalf("content type %q", ct)
	}
	lines := bufio.NewReader(res.Body)
	if _, err := lines.ReadString('\n'); err != nil { // ": hi"
		t.Fatal(err)
	}
	// The subscription is made before ": hi" is written.
	hub.publish(quickEvent{Kind: "hold"})
	for {
		line, err := lines.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		if strings.HasPrefix(line, "data: ") {
			if !strings.Contains(line, `"kind":"hold"`) {
				t.Fatalf("event %q", line)
			}
			return
		}
	}
}

func TestQuickIDOK(t *testing.T) {
	for id, want := range map[string]bool{
		"q1abc":                 true,
		"019a-ffee_2:3.4":       true,
		"":                      false,
		"a b":                   false,
		"<x>":                   false,
		strings.Repeat("a", 81): false,
		"会话":                    false,
	} {
		if quickIDOK(id) != want {
			t.Errorf("%q: want %v", id, want)
		}
	}
}

func TestQuickPageTakesEscapeWhereverTheFocusIs(t *testing.T) {
	// Left to the panel, Escape closes it without the shell knowing (12-18 crash).
	if !strings.Contains(quickPageHTML, "document.addEventListener('keydown'") || strings.Count(quickPageHTML, "'Escape'") != 1 {
		t.Error("the page should take Escape once, on the document")
	}
}

func TestQuickPageOpensTheRawMicrophoneAndReportsItsDelay(t *testing.T) {
	// Call processing starts slowly and swallowed 「打」 of 「打开微信」 (12-18): held down, the
	// microphone as it is; hands-free only, the computer's own sound taken out (quick-page.test.mjs).
	for _, want := range []string{"echoCancellation: free ? (EC_ALL ? 'all' : true) : false", "noiseSuppression:false", "autoGainControl:false", "micMs: micMs", "rec.pressAt = e.at"} {
		if !strings.Contains(quickPageHTML, want) {
			t.Errorf("page lacks %q", want)
		}
	}
	if strings.Contains(quickPageHTML, "rec.ctx.close()") {
		t.Error("the audio graph is kept between recordings, not closed")
	}
}

func TestQuickPageSpeaksToItsEndpoint(t *testing.T) {
	for _, want := range []string{"/quick/events", "/quick/submit", "/quick/hide", "/quick/size", "/quick/open", "/quick/mic", "/quick/partial", "/quick/stop", "/quick/letgo", "/quick/away", "/quick/answer", "16000", "getUserMedia"} {
		if !strings.Contains(quickPageHTML, want) {
			t.Errorf("page lacks %q", want)
		}
	}
}

func TestQuickPageLooksLikeQiao(t *testing.T) {
	// qiao-ui put in (user 12-18): its tokens, its buttons; the accent is the palette's.
	page := quickPageBuilt()
	for _, want := range []string{"--qu-primary:", ".qu-btn", ".qu-spinner", `class="qu-scope"`, "data-qu-mode", "e.palette"} {
		if !strings.Contains(page, want) {
			t.Errorf("page lacks %q", want)
		}
	}
	if strings.Contains(page, "/*qiao-ui*/") {
		t.Error("qiao-ui was not put in")
	}
	// Worked on: B + C; the end grows out of the pill.
	for _, want := range []string{"#pill.job #jobtext{display:block", "mask-position:0 0", "#pill.result{", "function showResult(", "'/quick/open'", "wrap.classList.add('leaving')", "#wrap.leaving{", "-webkit-line-clamp:3", ">展开<", "'收起'", "#pill.result.one{", "if (resOpen && pill.classList.contains('result')) return;",
		"document.activeElement === text", "border-radius:19px", "mask-image", "prefers-reduced-motion", "ICON_STOP", "bubbleGoes(went[e.id])", "post('/quick/letgo').catch"} {
		if !strings.Contains(page, want) {
			t.Errorf("page lacks %q", want)
		}
	}
	if strings.Contains(page, "在 Qiao 里看") {
		t.Error("the result card itself opens the session")
	}
}

func TestQuickTokenFile(t *testing.T) {
	file, err := writeQuickTokenFile("secret-token")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(filepath.Dir(file))
	info, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", info.Mode().Perm())
	}
	if b, _ := os.ReadFile(file); string(b) != "secret-token" {
		t.Fatalf("content %q", b)
	}
}

func TestQuickResultNeedsAListeningPage(t *testing.T) {
	_, ctl, srv := newQuickTest(t)
	// No page has its stream open: a done must not bring up a box nobody can
	// fill or close.
	quickPost(t, srv.URL+"/quick/agent/status", "Bearer agent", `{"id":"q1","phase":"done","reply":"好"}`)
	if ctl.reveals != 0 {
		t.Fatalf("revealed %d times with no page listening", ctl.reveals)
	}
}

func TestQuickTokenFileReplacesTheLastOne(t *testing.T) {
	first, err := writeQuickTokenFile("a")
	if err != nil {
		t.Fatal(err)
	}
	second, err := writeQuickTokenFile("a")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(filepath.Dir(second))
	if _, err := os.Stat(filepath.Dir(first)); !os.IsNotExist(err) {
		t.Fatalf("the earlier token folder is still there: %v", err)
	}
}

func TestQuickPartials(t *testing.T) {
	hub, _, srv := newQuickTest(t)
	url := srv.URL + "/quick/partial?t=page"
	if got := quickPost(t, url, "", `{"id":"q1","audio":"UklGRg=="}`); got != http.StatusServiceUnavailable {
		t.Fatalf("before the plugin polled: %d", got)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	hub.next(ctx, time.Second)
	for _, c := range []struct {
		body string
		want int
	}{
		{`{"id":"q1","audio":"AAAA"}`, 204},
		{`{"id":"q1","audio":"BBBB"}`, 204}, // replaces the first
		{`{"id":"q1","audio":""}`, 400},
		{`{"id":"q1","audio":"AAAA","drop":true}`, 400}, // a drop carries no audio
		{`{"id":"bad id","audio":"AAAA"}`, 400},
		{`{"id":"q1","audio":"` + strings.Repeat("A", quickMaxPartial+1) + `"}`, 400},
	} {
		if got := quickPost(t, url, "", c.body); got != c.want {
			t.Errorf("%.60s: %d, want %d", c.body, got, c.want)
		}
	}
	// A request the user sent goes before the guess.
	if got := quickPost(t, srv.URL+"/quick/submit?t=page", "", `{"id":"q0","text":"打开备忘录"}`); got != 204 {
		t.Fatalf("submit: %d", got)
	}
	if r, ok := hub.next(context.Background(), time.Second); !ok || r.ID != "q0" || r.Partial {
		t.Fatalf("first: %+v %v", r, ok)
	}
	if r, ok := hub.next(context.Background(), time.Second); !ok || r.ID != "q1" || !r.Partial || r.Audio != "BBBB" {
		t.Fatalf("second: %+v %v", r, ok)
	}
	if r, ok := hub.next(context.Background(), 30*time.Millisecond); ok {
		t.Fatalf("only the latest partial is kept: %+v", r)
	}
	// Too old to guess from: dropped.
	clock := time.Now()
	hub.now = func() time.Time { return clock }
	if err := hub.submitPartial(quickRequest{ID: "q2", Audio: "CCCC"}); err != nil {
		t.Fatal(err)
	}
	clock = clock.Add(quickPartialTTL + time.Millisecond)
	if r, ok := hub.next(context.Background(), 30*time.Millisecond); ok {
		t.Fatalf("a stale partial came out: %+v", r)
	}
}

func TestQuickPartialDropAndSentence(t *testing.T) {
	hub, _, srv := newQuickTest(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	hub.next(ctx, time.Second)
	url := srv.URL + "/quick/partial?t=page"
	// Thrown away: the drop replaces the partial and reaches the plugin.
	quickPost(t, url, "", `{"id":"q1","audio":"AAAA"}`)
	if got := quickPost(t, url, "", `{"id":"q1","drop":true}`); got != 204 {
		t.Fatalf("drop: %d", got)
	}
	quickPost(t, url, "", `{"id":"q1","audio":"BBBB"}`) // a piece that was still on its way: the drop stays
	if r, ok := hub.next(context.Background(), time.Second); !ok || !r.Partial || !r.Drop || r.Audio != "" {
		t.Fatalf("drop: %+v %v", r, ok)
	}
	// The whole sentence takes its own partial away.
	quickPost(t, url, "", `{"id":"q2","audio":"AAAA"}`)
	if got := quickPost(t, srv.URL+"/quick/submit?t=page", "", `{"id":"q2","audio":"UklGRg=="}`); got != 204 {
		t.Fatalf("submit: %d", got)
	}
	if r, ok := hub.next(context.Background(), time.Second); !ok || r.ID != "q2" || r.Partial {
		t.Fatalf("sentence: %+v %v", r, ok)
	}
	if r, ok := hub.next(context.Background(), 30*time.Millisecond); ok {
		t.Fatalf("the sentence's partial came out after it: %+v", r)
	}
}

// Words said into the input through an input method's voice typing go as a
// partial of text: one of audio, text or a drop.
func TestQuickPartialText(t *testing.T) {
	hub, _, srv := newQuickTest(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	hub.next(ctx, time.Second)
	url := srv.URL + "/quick/partial?t=page"
	for _, c := range []struct {
		body string
		want int
	}{
		{`{"id":"q1","text":"  "}`, 400},
		{`{"id":"q1","text":"打开","audio":"AAAA"}`, 400},
		{`{"id":"q1","text":"打开","drop":true}`, 400},
		{`{"id":"q1","text":"` + strings.Repeat("字", quickMaxText+1) + `"}`, 400},
		{`{"id":"q1","text":" 打开微信 "}`, 204},
	} {
		if got := quickPost(t, url, "", c.body); got != c.want {
			t.Errorf("%.60s: %d, want %d", c.body, got, c.want)
		}
	}
	if r, ok := hub.next(context.Background(), time.Second); !ok || !r.Partial || r.Text != "打开微信" || r.Audio != "" {
		t.Fatalf("text partial: %+v %v", r, ok)
	}
	// The whole sentence (typed text, the same id) takes its partial away.
	quickPost(t, url, "", `{"id":"q2","text":"打开备忘"}`)
	if got := quickPost(t, srv.URL+"/quick/submit?t=page", "", `{"id":"q2","audio":"UklGRg==","said":true}`); got != 400 {
		t.Fatalf("said goes with text only: %d", got)
	}
	if got := quickPost(t, srv.URL+"/quick/submit?t=page", "", `{"id":"q2","text":"打开备忘录","said":true}`); got != 204 {
		t.Fatalf("submit: %d", got)
	}
	if r, ok := hub.next(context.Background(), time.Second); !ok || r.Partial || r.Text != "打开备忘录" || !r.Said {
		t.Fatalf("sentence: %+v %v", r, ok)
	}
	if r, ok := hub.next(context.Background(), 30*time.Millisecond); ok {
		t.Fatalf("the sentence's partial came out after it: %+v", r)
	}
}

// The user said to stop (12-22): the end of what was stopped does not bring the box back; any other end does.
func TestQuickHubStopSaidEnd(t *testing.T) {
	h := newQuickHub()
	at := time.Now()
	h.now = func() time.Time { return at }
	stopped := quickEvent{Kind: "status", Phase: "failed", ID: "a", Error: "停下了"}
	if h.stopEnd(stopped) {
		t.Fatal("not said to stop yet")
	}
	h.publish(quickEvent{Kind: "status", Phase: "dropped", ID: "s", Text: "停下了", Stopped: "said"})
	if !h.stopEnd(stopped) {
		t.Fatal("the stop's own end brings the box back")
	}
	if h.stopEnd(quickEvent{Kind: "status", Phase: "failed", ID: "a", Error: "没连上"}) || h.stopEnd(quickEvent{Kind: "status", Phase: "done", ID: "b"}) {
		t.Fatal("another end is kept from the user")
	}
	at = at.Add(quickStopEnd)
	if h.stopEnd(stopped) {
		t.Fatal("for good")
	}
}

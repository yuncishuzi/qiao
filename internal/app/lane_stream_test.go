package app

import (
	"fmt"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

func pageOrigin(f *fakeDSH) *application.OriginInfo {
	return &application.OriginInfo{Origin: f.URL + "/", TopOrigin: f.URL + "/", IsMainFrame: true}
}

// The page gets the head, the body in whole lines, then the end; the query goes
// along.
func TestLaneStreamCarriesAFeed(t *testing.T) {
	f := newFakeDSH(t)
	gotQuery := make(chan string, 1)
	f.feed = func(w http.ResponseWriter, r *http.Request) {
		gotQuery <- r.URL.RawQuery
		w.Header().Set("content-type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		fl := w.(http.Flusher)
		_, _ = w.Write([]byte("event: hello\ndata: {}\n\nevent: live\nda"))
		fl.Flush()
		time.Sleep(120 * time.Millisecond)
		_, _ = w.Write([]byte("ta: {\"x\":\"中文\"}\n\n"))
		fl.Flush()
	}
	l := testLane(f)
	c := capture(l)
	if !l.handle(nil, pageOrigin(f), `qiao:lane-stream:{"id":"p-s1","path":"api/bot/feed?device=d1"}`) {
		t.Fatal("did not take a stream message")
	}
	for !strings.Contains(c.wait(t), "__qiaoLaneEnd") {
	}
	c.mu.Lock()
	got := append([]string(nil), c.got...)
	c.mu.Unlock()
	if q := <-gotQuery; q != "device=d1" {
		t.Fatalf("query = %q", q)
	}
	if got[0] != `window.__qiaoLaneHead&&window.__qiaoLaneHead("p-s1",200)` {
		t.Fatalf("head = %s", got[0])
	}
	body := ""
	for _, js := range got[1 : len(got)-1] {
		if !strings.HasPrefix(js, `window.__qiaoLaneChunk&&window.__qiaoLaneChunk("p-s1",`) {
			t.Fatalf("chunk = %s", js)
		}
		body += js
	}
	// The half line waits for the rest: the first chunk ends on a newline.
	if !strings.HasSuffix(got[1], `event: live\n")`) {
		t.Fatalf("first chunk not cut on a newline: %s", got[1])
	}
	if !strings.Contains(body, `中文`) {
		t.Fatalf("body = %s", body)
	}
	if end := got[len(got)-1]; end != `window.__qiaoLaneEnd&&window.__qiaoLaneEnd("p-s1","","")` {
		t.Fatalf("end = %s", end)
	}
	if n := len(l.streamSlots); n != 0 {
		t.Fatalf("slots held after the end: %d", n)
	}
}

func TestLaneStreamRefusesOtherPathsAndSenders(t *testing.T) {
	f := newFakeDSH(t)
	l := testLane(f)
	c := capture(l)
	l.handle(nil, pageOrigin(f), `qiao:lane-stream:{"id":"p-s2","path":"api/session.export"}`)
	if js := c.wait(t); !strings.Contains(js, `"p-s2","unavailable"`) {
		t.Fatalf("other path = %s", js)
	}
	other := &application.OriginInfo{Origin: "https://example.com/", IsMainFrame: true}
	l.handle(nil, other, `qiao:lane-stream:{"id":"p-s3","path":"api/bot/feed"}`)
	select {
	case <-c.ch:
		t.Fatal("answered another sender")
	case <-time.After(100 * time.Millisecond):
	}
}

// Cancel (the page closed the feed, or a reloaded page did not know the id)
// stops the stream and frees its slot, with no end sent.
func TestLaneStreamCancel(t *testing.T) {
	f := newFakeDSH(t)
	closed := make(chan struct{})
	f.feed = func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		close(closed)
	}
	l := testLane(f)
	c := capture(l)
	l.handle(nil, pageOrigin(f), `qiao:lane-stream:{"id":"p-s4","path":"api/bot/feed"}`)
	if js := c.wait(t); !strings.Contains(js, "__qiaoLaneHead") {
		t.Fatalf("head = %s", js)
	}
	l.handle(nil, pageOrigin(f), "qiao:lane-cancel:p-s4")
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
		t.Fatal("dsh still streaming after cancel")
	}
	deadline := time.Now().Add(5 * time.Second)
	for len(l.streamSlots) != 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if len(l.streamSlots) != 0 {
		t.Fatal("slot not freed")
	}
	select {
	case js := <-c.ch:
		t.Fatalf("sent after cancel: %v %s", js, c.got[len(c.got)-1])
	case <-time.After(100 * time.Millisecond):
	}
}

func TestStreamCut(t *testing.T) {
	if n := streamCut([]byte("a\nb"), false); n != 2 {
		t.Fatalf("cut = %d", n)
	}
	if n := streamCut([]byte("ab"), false); n != 0 {
		t.Fatalf("no newline cut = %d", n)
	}
	if n := streamCut([]byte("ab"), true); n != 2 {
		t.Fatalf("end cut = %d", n)
	}
	long := []byte(strings.Repeat("中", laneStreamMaxChunk))
	n := streamCut(long, false)
	if n == 0 || n > laneStreamMaxChunk || n%3 != 0 {
		t.Fatalf("long cut = %d", n)
	}
}

// A reloaded page's first stream closes the old page's (a quiet feed would
// never get the chunk that cancels it), and a new dsh closes them all.
func TestLaneStreamOldPageClosed(t *testing.T) {
	f := newFakeDSH(t)
	var open atomic.Int32
	f.feed = func(w http.ResponseWriter, r *http.Request) {
		open.Add(1)
		defer open.Add(-1)
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
	}
	l := testLane(f)
	capture(l)
	waitOpen := func(want int32) {
		t.Helper()
		deadline := time.Now().Add(5 * time.Second)
		for open.Load() != want && time.Now().Before(deadline) {
			time.Sleep(10 * time.Millisecond)
		}
		if got := open.Load(); got != want {
			t.Fatalf("open streams = %d, want %d", got, want)
		}
	}
	// Fill every slot from the old page: the new page still gets one.
	for i := 0; i < laneStreamSlots; i++ {
		l.handle(nil, pageOrigin(f), fmt.Sprintf(`qiao:lane-stream:{"id":"old-s%d","path":"api/bot/feed"}`, i))
	}
	waitOpen(laneStreamSlots)
	l.handle(nil, pageOrigin(f), `qiao:lane-stream:{"id":"new-s1","path":"api/bot/feed"}`)
	waitOpen(1)
	l.mu.Lock()
	_, kept := l.streams["new-s1"]
	l.mu.Unlock()
	if !kept {
		t.Fatal("the new page's stream is not open")
	}
	l.setURL(f.URL + "/?token=t")
	waitOpen(0)
}

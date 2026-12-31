package app

import (
	"bytes"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestPointerHandler(t *testing.T) {
	var got []pointerEvent
	h := pointerHandler("tok", func(e pointerEvent) { got = append(got, e) })
	post := func(auth, body string) int {
		req := httptest.NewRequest(http.MethodPost, "/pointer", strings.NewReader(body))
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}
	if code := post("", `{"kind":"op"}`); code != http.StatusForbidden {
		t.Fatalf("no token: %d", code)
	}
	if code := post("Bearer nope", `{"kind":"op"}`); code != http.StatusForbidden {
		t.Fatalf("wrong token: %d", code)
	}
	if code := post("Bearer tok", `{"kind":"op","window":"42","x":10.5,"y":20,"gesture":"click","text":"点「发送」"}`); code != http.StatusNoContent {
		t.Fatalf("one event: %d", code)
	}
	if len(got) != 1 || got[0].Window != "42" || got[0].X == nil || *got[0].X != 10.5 || got[0].Text != "点「发送」" {
		t.Fatalf("parsed %+v", got)
	}
	if code := post("Bearer tok", `[{"kind":"op","window":"1","x":1,"y":1},{"kind":""},{"kind":"think"}]`); code != http.StatusNoContent {
		t.Fatalf("batch: %d", code)
	}
	if len(got) != 3 || got[2].Kind != "think" {
		t.Fatalf("batch kept %d events (an event without kind is dropped)", len(got))
	}
	if code := post("Bearer tok", `{"kind":`); code != http.StatusBadRequest {
		t.Fatalf("bad json: %d", code)
	}
	if code := post("Bearer tok", `{"kind":"say","text":"`+strings.Repeat("x", pointerMaxBody)+`"}`); code != http.StatusRequestEntityTooLarge {
		t.Fatalf("large body: %d", code)
	}
	req := httptest.NewRequest(http.MethodGet, "/pointer", nil)
	req.Header.Set("Authorization", "Bearer tok")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET: %d", rec.Code)
	}
}

func TestPointerQueueKeepsLatest(t *testing.T) {
	o := &pointerOverlay{events: make(chan pointerEvent, 2)}
	for _, k := range []string{"a", "b", "c"} {
		o.push(pointerEvent{Kind: k})
	}
	if a, b := <-o.events, <-o.events; a.Kind != "b" || b.Kind != "c" {
		t.Fatalf("queue kept %s %s, want the latest two", a.Kind, b.Kind)
	}
}

func TestPointerDoneHold(t *testing.T) {
	if d := pointerDoneHold(""); d != 2500*time.Millisecond {
		t.Fatalf("no text: %v", d)
	}
	if d := pointerDoneHold("微信已经打开了，Alex。"); d != 2600*time.Millisecond+13*90*time.Millisecond {
		t.Fatalf("short reply: %v", d)
	}
	if d := pointerDoneHold(strings.Repeat("字", 200)); d != 6500*time.Millisecond {
		t.Fatalf("long reply is capped: %v", d)
	}
}

// 指针事件写进日志时只有事件类型和字数：打的字、等出现的字、回复的开头都不进日志，字里带「」」也一样（12-20 复审）。
func TestPointerTakesOver(t *testing.T) {
	for _, c := range []struct {
		current string
		e       pointerEvent
		want    bool
	}{
		{"a", pointerEvent{Kind: "say", Session: "b"}, true},
		{"a", pointerEvent{Kind: "op", Session: "b"}, true},
		{"a", pointerEvent{Kind: "say", Session: "a"}, false},
		{"", pointerEvent{Kind: "say", Session: "b"}, false}, // after hide: the page was already cleared
		{"a", pointerEvent{Kind: "say"}, false},
		{"a", pointerEvent{Kind: "think", Session: "b"}, false},
		{"a", pointerEvent{Kind: "done", Session: "b"}, false},
	} {
		if got := pointerTakesOver(c.current, c.e); got != c.want {
			t.Errorf("pointerTakesOver(%q, %+v) = %v, want %v", c.current, c.e, got, c.want)
		}
	}
}

func TestPointerLogKeepsNoText(t *testing.T) {
	for _, c := range []struct{ kind, text, want string }{
		{"say", "输入「你好，明天见」", "say: 10 字"},
		{"say", "等「付款成功」」出现", "say: 10 字"},
		{"done", "微信已经打开了，私密内容在这里", "done: 15 字"},
		{"say", "", "say: 0 字"},
	} {
		got := pointerTextNote(c.kind, c.text)
		if got != c.want {
			t.Errorf("pointerTextNote(%q, %q) = %q, want %q", c.kind, c.text, got, c.want)
		}
	}

	// 还没有位置、被丢掉的事件也不记文字。
	var buf bytes.Buffer
	log.SetOutput(&buf)
	defer log.SetOutput(os.Stderr)
	o := &pointerOverlay{events: make(chan pointerEvent, 4)}
	o.handle(pointerEvent{Kind: "say", Text: "输入「张三的秘密」"})
	o.handle(pointerEvent{Kind: "done", Text: "私密回复的开头"})
	out := buf.String()
	for _, secret := range []string{"张三的秘密", "私密回复"} {
		if strings.Contains(out, secret) {
			t.Errorf("log has %q: %s", secret, out)
		}
	}
	// Development builds note every event; release builds note none.
	if got := strings.Contains(out, "pointer #"); got != devToolsOn {
		t.Errorf("events noted = %v in a build with devToolsOn = %v: %q", got, devToolsOn, out)
	}
}

// 连续听开着时（用户 12-21），做完了的那一轮指针上说「在听」；停下了、没做成、带字的结尾照旧；
// 不在听（按住说话、打字、连续听关了）照旧「做完了」。
func TestPointerEndWhileListening(t *testing.T) {
	done := pointerEvent{Kind: "done", Session: "s1"}
	if e := pointerEndWhileListening(done, true); e.Text != pointerListenText || e.Icon != "listen" || e.Session != "s1" {
		t.Fatalf("done while listening: %+v", e)
	}
	if e := pointerEndWhileListening(done, false); e.Text != "" || e.Icon != "" {
		t.Fatalf("done, not listening: %+v", e)
	}
	for _, e := range []pointerEvent{
		{Kind: "done", Text: "停下了", Icon: "stopped"},
		{Kind: "done", Text: "没做成", Icon: "failed"},
		{Kind: "done", Text: "要发给哪一个？"},
		{Kind: "say", Text: "点「保存」"},
		{Kind: "think"},
	} {
		if got := pointerEndWhileListening(e, true); got != e {
			t.Fatalf("%+v changed while listening: %+v", e, got)
		}
	}
	if d := pointerDoneHold(pointerListenText); d < 2500*time.Millisecond {
		t.Fatalf("在听 held %v", d)
	}
}

// 「连续听开着」看的是快捷输入的连续听状态（quickPanel.talking），不看字。
func TestPointerListeningFollowsTheQuickBox(t *testing.T) {
	old := pointerListening.Load()
	defer pointerListening.Store(old)
	pointerListening.Store(nil)
	if pointerListeningNow() {
		t.Fatal("no quick box: listening")
	}
	q := &quickPanel{hub: newQuickHub()}
	listening := q.talking
	pointerListening.Store(&listening)
	if pointerListeningNow() {
		t.Fatal("listening before it began")
	}
	id := q.talk()
	if !pointerListeningNow() {
		t.Fatal("hands-free listening on: not seen")
	}
	q.talked(id)
	if pointerListeningNow() {
		t.Fatal("listening over: still seen")
	}
}

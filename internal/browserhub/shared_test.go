package browserhub

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// Bot 的浏览器按 Bot 共用（页面键 "bot:<botId>"）：私聊的每一段、群里的座位看同一个页面，
// 同一时刻只让一个会话操作。

func sharedEndpoint(t *testing.T, h *agentHub) func(body string) map[string]any {
	t.Helper()
	srv := httptest.NewServer(h.handler("secret"))
	t.Cleanup(srv.Close)
	return func(body string) map[string]any {
		req, _ := http.NewRequest(http.MethodPost, srv.URL+"/browser", bytes.NewBufferString(body))
		req.Header.Set("Authorization", "Bearer secret")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(res.Body).Decode(&out)
		return out
	}
}

func TestBotSessionsShareOnePage(t *testing.T) {
	h, f := newTestHub(page("https://a.com/"))
	h.idleAfter = 30 * time.Millisecond
	f.bind = func(req int64, key, _ string) { h.pageBind(fakeWin{}, req, key, sideTabIDFor(key), true) }
	post := sharedEndpoint(t, h)

	// 群里的座位打开网页：页面按 Bot 记。
	if out := post(`{"session":"seat-1","key":"bot:b1","place":"群「周报」","op":"open","args":{"url":"https://a.com/"}}`); out["ok"] != true {
		t.Fatalf("open from the group seat: %v", out)
	}
	if len(f.opened) != 1 || !strings.HasPrefix(f.opened[0], "bot:b1 ") {
		t.Fatalf("the page was asked for %v, want the Bot's key", f.opened)
	}
	view, err := h.viewFor("bot:b1")
	if err != nil || view != "bot-botb1" {
		t.Fatalf("bot:b1 → %q %v", view, err)
	}
	if _, err := h.viewFor("seat-1"); err == nil {
		t.Fatal("the seat's own session id got a page of its own")
	}

	// 私聊（以及换段后的新一段）读到的是同一个页面。
	time.Sleep(60 * time.Millisecond)
	for _, chat := range []string{"chat-1", "chat-2"} {
		out := post(`{"session":"` + chat + `","key":"bot:b1","place":"私聊","op":"observe"}`)
		if out["ok"] != true {
			t.Fatalf("observe from %s: %v", chat, out)
		}
		time.Sleep(60 * time.Millisecond)
	}

	// 别的 Bot 不共用。
	out := post(`{"session":"chat-9","key":"bot:b2","op":"observe"}`)
	if out["ok"] != false || !strings.Contains(out["error"].(string), "browser_tab_open") {
		t.Fatalf("another Bot read b1's page: %v", out)
	}
	if out := post(`{"session":"chat-9","key":"bad key!","op":"observe"}`); out["ok"] != false {
		t.Fatalf("a malformed key went through: %v", out)
	}
}

// sideTabIDFor 是 dsh-qiao-browser client.js 的 sideTabId。
func sideTabIDFor(key string) string { return "bot-" + safeName(key) }

func TestBotBackgroundPageIsKeyedByTheBot(t *testing.T) {
	h, f := newTestHub(nil)
	m := &modePage{url: "https://a.com/", visible: true}
	f.answer = m.answer
	f.bind = func(req int64, _, _ string) { h.pageBindFailed(req, "other-session") }
	post := sharedEndpoint(t, h)
	if out := post(`{"session":"seat-1","key":"bot:b1","op":"open","args":{"url":"https://a.com/"}}`); out["ok"] != true {
		t.Fatalf("open: %v", out)
	}
	if v, _ := h.viewFor("bot:b1"); v != "bg-botb1" {
		t.Fatalf("background page %q", v)
	}
	// 用户点开这个 Bot 的私聊：右栏的标签接过后台页面。
	h.pageBind(fakeWin{}, 0, "bot:b1", "bot-botb1", true)
	nav := f.navCommands()
	last := nav[len(nav)-1]
	if last.Op != browserOpRekey || last.ID != "bg-botb1" || last.Name != "bot-botb1" {
		t.Fatalf("commands %+v", nav)
	}
}

func TestAgentSessionsKeepTheirOwnPage(t *testing.T) {
	h, f := newTestHub(page("https://a.com/"))
	post := sharedEndpoint(t, h)
	if out := post(`{"session":"s1","op":"open","args":{"url":"https://a.com/"}}`); out["ok"] != true {
		t.Fatalf("open: %v", out)
	}
	if len(f.opened) != 1 || !strings.HasPrefix(f.opened[0], "s1 ") {
		t.Fatalf("opened %v", f.opened)
	}
	if v, _ := h.viewFor("s1"); v != "tab-1" {
		t.Fatalf("s1 → %q", v)
	}
	// 两个 Agent 会话之间不排队。
	h.pageBind(fakeWin{}, 0, "s2", "tab-2", false)
	if out := post(`{"session":"s2","op":"observe"}`); out["ok"] != true {
		t.Fatalf("observe s2: %v", out)
	}
	if len(h.holders) != 0 {
		t.Fatalf("Agent sessions took turns: %v", h.holders)
	}
}

func TestSameBotSessionsTakeTurns(t *testing.T) {
	h, _ := newTestHub(nil)
	h.idleAfter = 80 * time.Millisecond
	ctx := context.Background()

	releaseA, err := h.hold(ctx, "bot:b1", "chat-1", "私聊")
	if err != nil {
		t.Fatal(err)
	}
	// 同一个会话接着用，不等。
	again, err := h.hold(ctx, "bot:b1", "chat-1", "")
	if err != nil {
		t.Fatal(err)
	}
	again()

	got := make(chan time.Time, 1)
	go func() {
		release, err := h.hold(ctx, "bot:b1", "seat-1", "群「周报」")
		if err != nil {
			t.Error(err)
			got <- time.Time{}
			return
		}
		got <- time.Now()
		release()
	}()
	select {
	case <-got:
		t.Fatal("seat-1 took the page while chat-1 was still working")
	case <-time.After(150 * time.Millisecond):
	}
	releasedAt := time.Now()
	releaseA()
	select {
	case at := <-got:
		if at.IsZero() {
			return
		}
		if at.Sub(releasedAt) < 70*time.Millisecond {
			t.Fatalf("seat-1 took the page %v after chat-1's last op, before it went idle", at.Sub(releasedAt))
		}
	case <-time.After(2 * time.Second):
		t.Fatal("seat-1 never got the page")
	}
	// 页面现在是 seat-1 的：chat-1 再来要等 seat-1 歇下。
	h.mu.Lock()
	holder := h.holders["bot:b1"].session
	h.mu.Unlock()
	if holder != "seat-1" {
		t.Fatalf("holder %q", holder)
	}
	// 另一个 Bot 不受影响。
	other, err := h.hold(ctx, "bot:b2", "chat-9", "")
	if err != nil {
		t.Fatal(err)
	}
	other()
}

func TestWaitingForTheBotsBrowserIsCancellableAndBounded(t *testing.T) {
	h, _ := newTestHub(nil)
	h.idleAfter = time.Hour
	release, err := h.hold(context.Background(), "bot:b1", "seat-1", "群「周报」")
	if err != nil {
		t.Fatal(err)
	}
	defer release()

	// 用户中止这一轮：等待跟着停。
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		_, err := h.hold(ctx, "bot:b1", "chat-1", "私聊")
		done <- err
	}()
	time.Sleep(30 * time.Millisecond)
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("abort: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("an aborted call kept waiting")
	}

	// 等到上限：清楚的错误，说出那边在哪。
	h.holdWait = 100 * time.Millisecond
	start := time.Now()
	_, err = h.hold(context.Background(), "bot:b1", "chat-1", "私聊")
	if err == nil || !strings.Contains(err.Error(), "另一个对话（群「周报」）里") || !strings.Contains(err.Error(), "browser_tab_") {
		t.Fatalf("timeout error: %v", err)
	}
	if time.Since(start) > time.Second {
		t.Fatalf("waited %v", time.Since(start))
	}

	// 通过接口：同样的错误回给工具。
	h.pageBind(fakeWin{}, 0, "bot:b1", "bot-botb1", false)
	h.native.(*fakeNative).answer = page("https://a.com/")
	post := sharedEndpoint(t, h)
	out := post(`{"session":"chat-1","key":"bot:b1","place":"私聊","op":"observe"}`)
	if out["ok"] != false || !strings.Contains(out["error"].(string), "群「周报」") {
		t.Fatalf("endpoint while another session holds it: %v", out)
	}
}

func TestHandBackTellsTheSessionThatWaited(t *testing.T) {
	h, f := newTestHub(nil)
	f.answer = func(op, agentOp string, args map[string]any) string {
		if op == "state" {
			return ok(browserState{URL: "https://a.com/", Visible: true, TakenOver: true})
		}
		return page("https://a.com/")(op, agentOp, args)
	}
	h.pageBind(fakeWin{}, 0, "bot:b1", "bot-botb1", false)
	post := sharedEndpoint(t, h)
	out := post(`{"session":"seat-1","key":"bot:b1","op":"click","args":{"ref":"e1"}}`)
	if out["ok"] != false || out["error"] != errTakenOver.Error() {
		t.Fatalf("click while taken over: %v", out)
	}
	h.handedBack(fakeWin{}, "bot-botb1")
	found := false
	for _, js := range f.hostJS {
		if strings.Contains(js, "__qiaoBrowserResume") && strings.Contains(js, `"session":"seat-1"`) {
			found = true
		}
	}
	if !found {
		t.Fatalf("resume went to %v", f.hostJS)
	}
}

// 填密码卡也要轮到才填：同一个 Bot 的另一个会话正用着页面时等它，等不到就不填。
func TestCredentialFillWaitsForTheBotsPage(t *testing.T) {
	h, slots, typed := credTestHub(t, "https://a.example.com/login", credFields{User: "e1", Pass: "e2"})
	h.pageUnbind("tab-1")
	h.pageBind(fakeWin{}, 0, "bot:b1", "bot-botb1", false)
	h.idleAfter = time.Hour
	h.holdWait = 80 * time.Millisecond
	release, err := h.hold(context.Background(), "bot:b1", "seat-1", "群「周报」")
	if err != nil {
		t.Fatal(err)
	}
	post := sharedEndpoint(t, h)
	fill := `{"session":"chat-1","key":"bot:b1","op":"credential-fill","credential":{"kind":"password","username":"u","password":"pw","save":true,"host":"a.example.com"}}`
	out := post(fill)
	if out["ok"] != false || !strings.Contains(out["error"].(string), "群「周报」") {
		t.Fatalf("fill while the group seat holds the page: %v", out)
	}
	if len(typed) != 0 || len(slots) != 0 || len(h.creds.list()) != 0 {
		t.Fatalf("typed %v saved %v", typed, h.creds.list())
	}
	// 那边歇下来：照常填，填的时候页面归这个会话。
	release()
	h.idleAfter = 0
	if out := post(fill); out["ok"] != true {
		t.Fatalf("fill: %v", out)
	}
	if typed["e1"] != "u" || typed["e2"] != "pw" {
		t.Fatalf("typed %v", typed)
	}
	h.mu.Lock()
	holder := h.holders["bot:b1"]
	h.mu.Unlock()
	if holder.session != "chat-1" || holder.busy != 0 {
		t.Fatalf("holder %+v", holder)
	}
}

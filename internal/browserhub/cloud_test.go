package browserhub

// The cloud computer's hub (SetCloud, cmd/qiao-browserd): no sidebar, so
// every session works in a background page; someone may still be watching
// it from the phone, so publish-like clicks ask; one profile, no saved
// passwords; the texts send the user to the phone and away from QR codes.

import (
	"context"
	"strings"
	"testing"
)

func newCloudHub(t *testing.T, m *modePage) (*agentHub, *fakeNative) {
	t.Helper()
	h, f := newTestHub(nil)
	f.answer = m.answer
	h.SetCloud()
	// No harness page to bind tabs: a bind would fail the test.
	f.bind = func(int64, string, string) { t.Error("the cloud hub asked a harness page to open a tab") }
	return h, f
}

func TestCloudSessionsWorkInBackgroundPages(t *testing.T) {
	m := &modePage{url: "https://a.com/", visible: true}
	h, f := newCloudHub(t, m)
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://a.com/"}); err != nil {
		t.Fatal(err)
	}
	nav := f.navCommands()
	if len(nav) == 0 || nav[0].Op != browserOpBackground || nav[0].ID != backgroundPrefix+"s1" || nav[0].URL != "https://a.com/" {
		t.Fatalf("commands %+v", nav)
	}
	for _, js := range f.hostJS {
		if strings.Contains(js, "__qiaoBrowserAgentOpen") {
			t.Fatalf("asked the harness page: %s", js)
		}
	}
}

func TestCloudPublishClicksAskInBackgroundPages(t *testing.T) {
	m := &modePage{url: "https://creator.xiaohongshu.com/publish", visible: true, name: "发布"}
	h, _ := newCloudHub(t, m)
	h.pageBind(fakeWin{}, 0, "s1", backgroundPrefix+"s1", false)
	got, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1"})
	if err != nil {
		t.Fatal(err)
	}
	if c, _ := got.(map[string]any)["confirm"].(map[string]any); c == nil || c["label"] != "发布" || m.clicks != 0 {
		t.Fatalf("the phone may be watching: ask before 发布: %v clicks=%d", got, m.clicks)
	}
	if _, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1", Confirmed: true}); err != nil || m.clicks != 1 {
		t.Fatalf("confirmed: %v clicks=%d", err, m.clicks)
	}
}

func TestCloudTextsSendTheUserToThePhone(t *testing.T) {
	m := &modePage{url: "https://shop.example/", visible: true, risk: "访问异常", name: "加入购物车"}
	h, f := newCloudHub(t, m)
	h.pageBind(fakeWin{}, 0, "s1", backgroundPrefix+"s1", false)
	got, err := h.call(context.Background(), "s1", "observe", agentArgs{})
	if err != nil {
		t.Fatal(err)
	}
	text := got.(map[string]any)["text"].(string)
	if !strings.Contains(text, "扫码登录用不了") || !strings.Contains(text, "短信验证码") || strings.Contains(text, "browser_tab_credential") || strings.Contains(text, "侧栏") {
		t.Fatalf("risk text on the cloud computer: %s", text)
	}
	if _, err := h.call(context.Background(), "s1", "click", agentArgs{Ref: "e1"}); err == nil || !strings.Contains(err.Error(), "手机上处理完") {
		t.Fatalf("blocked action: %v", err)
	}

	m.risk = ""
	if _, err := h.call(context.Background(), "s1", "observe", agentArgs{}); err != nil {
		t.Fatal(err)
	}
	// The phone holds the page.
	f.answer = func(op, agentOp string, args map[string]any) string {
		if op == "state" {
			return ok(browserState{URL: m.url, Visible: true, TakenOver: true, Remote: "手机"})
		}
		return m.answer(op, agentOp, args)
	}
	if _, err := h.call(context.Background(), "s1", "observe", agentArgs{}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.call(context.Background(), "s1", "press", agentArgs{Key: "Enter"}); err != errTakenOverCloud {
		t.Fatalf("taken over: %v", err)
	}
}

func TestCloudHasOneProfileAndNoSavedPasswords(t *testing.T) {
	m := &modePage{url: "https://a.com/login", visible: true}
	h, _ := newCloudHub(t, m)
	if _, err := h.call(context.Background(), "s1", "open", agentArgs{URL: "https://a.com/", Profile: "小号"}); err == nil || !strings.Contains(err.Error(), "只有一个 profile") {
		t.Fatalf("profile: %v", err)
	}
	h.pageBind(fakeWin{}, 0, "s1", backgroundPrefix+"s1", false)
	if _, err := h.call(context.Background(), "s1", "login", agentArgs{}); err != errCloudLogin {
		t.Fatalf("login: %v", err)
	}
	if _, err := h.credential(context.Background(), "s1", "page", credentialArgs{}); err != errCloudCredential {
		t.Fatalf("credential: %v", err)
	}
	if got, err := h.call(context.Background(), "s1", "observe", agentArgs{}); err != nil || strings.Contains(got.(map[string]any)["text"].(string), "profile:") {
		t.Fatalf("observe heads the page with a profile: %v %v", got, err)
	}
}

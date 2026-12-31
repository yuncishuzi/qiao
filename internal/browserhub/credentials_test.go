package browserhub

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// stubSiteKeychain replaces the system keychain with a map.
func stubSiteKeychain(t *testing.T) map[string]string {
	t.Helper()
	slots := map[string]string{}
	oldGet, oldSet, oldDelete := siteKeyGet, siteKeySet, siteKeyDelete
	t.Cleanup(func() { siteKeyGet, siteKeySet, siteKeyDelete = oldGet, oldSet, oldDelete })
	siteKeyGet = func(id string) (string, error) {
		v, ok := slots[id]
		if !ok {
			return "", ErrKeyNotFound
		}
		return v, nil
	}
	siteKeySet = func(id, pw string) error { slots[id] = pw; return nil }
	siteKeyDelete = func(id string) error {
		if _, ok := slots[id]; !ok {
			return ErrKeyNotFound
		}
		delete(slots, id)
		return nil
	}
	return slots
}

// loginPage answers like a sign-in page on url with the given fields; what is
// typed into each ref lands in typed.
func loginPage(url string, fields credFields, typed map[string]string) func(op, agentOp string, args map[string]any) string {
	var focus string
	return func(op, agentOp string, args map[string]any) string {
		switch {
		case op == "state":
			return ok(browserState{URL: url, Title: "登录", Visible: true})
		case agentOp == "credFields":
			return ok(fields)
		case agentOp == "resolve":
			focus, _ = args["ref"].(string)
			return ok(resolved{X: 10, Y: 20, Hit: true})
		case op == "click":
			return ok(map[string]any{"method": "native"})
		case agentOp == "clicked":
			return ok(map[string]any{"down": true, "clicked": true})
		case op == "type":
			typed[focus], _ = args["text"].(string)
			return ok(map[string]any{"method": "native"})
		case agentOp == "matches":
			return ok(map[string]any{"match": true})
		case agentOp == "fill":
			ref, _ := args["ref"].(string)
			typed[ref], _ = args["value"].(string)
			return ok(map[string]any{"ok": true, "value": args["value"]})
		case agentOp == "observe":
			return ok(map[string]any{"url": url, "title": "登录", "text": "url: " + url + "\n\ntextbox \"账号\" [@e1]\n", "sensitive": true})
		}
		return ok(map[string]any{"ok": true})
	}
}

func credTestHub(t *testing.T, url string, fields credFields) (*agentHub, map[string]string, map[string]string) {
	t.Helper()
	slots := stubSiteKeychain(t)
	typed := map[string]string{}
	h, f := newTestHub(nil)
	f.answer = loginPage(url, fields, typed)
	h.creds = &credentialStore{path: filepath.Join(t.TempDir(), "browser-credentials.json")}
	h.pageBind(fakeWin{}, 0, "s1", "tab-1", false)
	return h, slots, typed
}

func TestCredentialCardFillsTheLoginAndSavesToTheKeychain(t *testing.T) {
	h, slots, typed := credTestHub(t, "https://open.example.com/login", credFields{User: "e1", Pass: "e2"})

	page, err := h.credential(context.Background(), "s1", "page", credentialArgs{})
	if err != nil {
		t.Fatal(err)
	}
	p := page.(map[string]any)
	if p["host"] != "open.example.com" || p["password"] != true || p["user"] != true || p["pending"] != false {
		t.Fatalf("page = %v", p)
	}

	got, err := h.credential(context.Background(), "s1", "fill", credentialArgs{Kind: "password", Username: "13800000000", Password: "example-pass1.", Save: true, Host: "open.example.com"})
	if err != nil {
		t.Fatal(err)
	}
	if typed["e1"] != "13800000000" || typed["e2"] != "example-pass1." {
		t.Fatalf("typed = %v", typed)
	}
	b, _ := json.Marshal(got)
	if strings.Contains(string(b), "example-pass1.") || strings.Contains(string(b), "13800000000") {
		t.Fatalf("the result carries the password or the whole account: %s", b)
	}
	if !strings.Contains(string(b), "138****0000") {
		t.Fatalf("masked account missing: %s", b)
	}
	items := h.creds.list()
	if len(items) != 1 || items[0].Host != "open.example.com" || slots[items[0].ID] != "example-pass1." {
		t.Fatalf("saved = %v %v", items, slots)
	}
	file, _ := os.ReadFile(h.creds.file())
	if strings.Contains(string(file), "example-pass1.") {
		t.Fatal("the password is in the list file")
	}

	// Next time, on the same site: observe says so and login fills it.
	for k := range typed {
		delete(typed, k)
	}
	obs, err := h.call(context.Background(), "s1", "observe", agentArgs{})
	if err != nil {
		t.Fatal(err)
	}
	if text, _ := obs.(map[string]any)["text"].(string); !strings.Contains(text, "action: \"login\"") || !strings.Contains(text, "138****0000") {
		t.Fatalf("no hint: %q", text)
	}
	if _, err := h.call(context.Background(), "s1", "login", agentArgs{}); err != nil {
		t.Fatal(err)
	}
	if typed["e2"] != "example-pass1." {
		t.Fatalf("login typed %v", typed)
	}
	if h.creds.list()[0].UsedAt == 0 {
		t.Fatal("used time not kept")
	}

	if _, err := h.credential(context.Background(), "", "delete", credentialArgs{ID: items[0].ID}); err != nil {
		t.Fatal(err)
	}
	if len(h.creds.list()) != 0 || len(slots) != 0 {
		t.Fatalf("not deleted: %v %v", h.creds.list(), slots)
	}
}

func TestUnsavedPasswordServesTheSecondStepOnly(t *testing.T) {
	// Step one shows the account box alone.
	h, slots, typed := credTestHub(t, "https://id.example.com/signin", credFields{User: "e1"})
	got, err := h.credential(context.Background(), "s1", "fill", credentialArgs{Kind: "password", Username: "me@example.com", Password: "pw-123456", Host: "id.example.com"})
	if err != nil {
		t.Fatal(err)
	}
	if len(slots) != 0 || len(h.creds.list()) != 0 {
		t.Fatal("not asked to save")
	}
	if typed["e1"] != "me@example.com" || got.(map[string]any)["filled"].([]string)[0] != "username" {
		t.Fatalf("typed %v got %v", typed, got)
	}
	// Step two on the same site: the page op says Qiao holds it (no card by itself), and login has the password.
	_, f := h, h.native.(*fakeNative)
	f.answer = loginPage("https://id.example.com/password", credFields{Pass: "e5"}, typed)
	if page, err := h.credential(context.Background(), "s1", "page", credentialArgs{}); err != nil || page.(map[string]any)["pending"] != true {
		t.Fatalf("page = %v, %v", page, err)
	}
	if _, err := h.call(context.Background(), "s1", "login", agentArgs{}); err != nil {
		t.Fatal(err)
	}
	if typed["e5"] != "pw-123456" {
		t.Fatalf("typed %v", typed)
	}
	// Another Session has nothing.
	h.pageBind(fakeWin{}, 0, "s2", "tab-2", false)
	if _, err := h.call(context.Background(), "s2", "login", agentArgs{}); err == nil || !strings.Contains(err.Error(), "browser_tab_credential") {
		t.Fatalf("another session: %v", err)
	}
}

func TestCodeCardFillsTheCodeBox(t *testing.T) {
	h, _, typed := credTestHub(t, "https://a.example.com/", credFields{User: "e1", Code: "e3"})
	if _, err := h.credential(context.Background(), "s1", "fill", credentialArgs{Kind: "code", Code: " 866999 ", Host: "a.example.com"}); err != nil {
		t.Fatal(err)
	}
	if typed["e3"] != "866999" || typed["e1"] != "" {
		t.Fatalf("typed %v", typed)
	}
	h2, _, _ := credTestHub(t, "https://a.example.com/", credFields{User: "e1"})
	if _, err := h2.credential(context.Background(), "s1", "fill", credentialArgs{Kind: "code", Code: "866999", Host: "a.example.com"}); err == nil {
		t.Fatal("no code box, no fill")
	}
}

func TestLoginAsksWhichAccountWhenThereAreSeveral(t *testing.T) {
	h, _, typed := credTestHub(t, "https://www.example.com.cn/login", credFields{User: "e1", Pass: "e2"})
	if _, err := h.creds.save("a.example.com.cn", "alice@x.com", "p1"); err != nil {
		t.Fatal(err)
	}
	if _, err := h.creds.save("b.example.com.cn", "13800001111", "p2"); err != nil {
		t.Fatal(err)
	}
	if _, err := h.creds.save("other.com.cn", "x", "p3"); err != nil {
		t.Fatal(err)
	}
	_, err := h.call(context.Background(), "s1", "login", agentArgs{})
	if err == nil || !strings.Contains(err.Error(), "al***@x.com") || !strings.Contains(err.Error(), "138****1111") || strings.Contains(err.Error(), "p1") {
		t.Fatalf("err = %v", err)
	}
	if _, err := h.call(context.Background(), "s1", "login", agentArgs{Value: "138****1111"}); err != nil {
		t.Fatal(err)
	}
	if typed["e1"] != "13800001111" || typed["e2"] != "p2" {
		t.Fatalf("typed %v", typed)
	}
}

func TestSiteAndMask(t *testing.T) {
	for _, c := range [][2]string{{"open.example.com", "example.com"}, {"a.b.example.com.cn", "example.com.cn"}, {"localhost", "localhost"}, {"x.co.uk", "x.co.uk"}} {
		if got := siteOf(c[0]); got != c[1] {
			t.Fatalf("siteOf(%s) = %s", c[0], got)
		}
	}
	for _, c := range [][2]string{{"13800000000", "138****0000"}, {"ab@qq.com", "a***@qq.com"}, {"abcd", "a***d"}, {"ab", "**"}} {
		if got := maskAccount(c[0]); got != c[1] {
			t.Fatalf("mask(%s) = %s", c[0], got)
		}
	}
	if sameSite("a.github.io", "b.github.io") || !sameSite("x.a.github.io", "a.github.io") {
		t.Fatal("shared hosting: each subdomain is its own site")
	}
	if sameSite("evil.com", "example.com") {
		t.Fatal("different sites")
	}
}

func TestKeychainFailureKeepsNothing(t *testing.T) {
	h, _, _ := credTestHub(t, "https://a.example.com/", credFields{User: "e1", Pass: "e2"})
	siteKeySet = func(string, string) error { return errors.New("denied") }
	if _, err := h.credential(context.Background(), "s1", "fill", credentialArgs{Username: "u", Password: "p", Save: true, Host: "a.example.com"}); err == nil || !strings.Contains(err.Error(), "钥匙串") {
		t.Fatalf("err = %v", err)
	}
	if len(h.creds.list()) != 0 {
		t.Fatal("listed without a password")
	}
}

// 卡片等着的时候页面换了网站（Bot 共用页面，另一个会话把它带去了别处）：不填，不存。
func TestCredentialFillRefusesAnotherSite(t *testing.T) {
	h, slots, typed := credTestHub(t, "https://b.example.org/login", credFields{User: "e1", Pass: "e2", Code: "e3"})
	for _, c := range []credentialArgs{
		{Kind: "password", Username: "u", Password: "secret-a", Save: true, Host: "a.example.com"},
		{Kind: "password", Username: "u", Password: "secret-a", Host: "a.example.com"},
		{Kind: "code", Code: "866999", Host: "a.example.com"},
		{Kind: "password", Username: "u", Password: "secret-a", Save: true},
	} {
		_, err := h.credential(context.Background(), "s1", "fill", c)
		if err == nil || !strings.Contains(err.Error(), "没有填") {
			t.Fatalf("%+v: err = %v", c, err)
		}
	}
	if len(typed) != 0 || len(slots) != 0 || len(h.creds.list()) != 0 {
		t.Fatalf("typed %v saved %v %v", typed, slots, h.creds.list())
	}
	if _, ok := h.pendingFor("s1", "b.example.org"); ok {
		t.Fatal("kept the password for the other site")
	}
	// 同一个网站（大小写不论）照常填。
	if _, err := h.credential(context.Background(), "s1", "fill", credentialArgs{Kind: "password", Username: "u", Password: "secret-b", Host: "B.example.org"}); err != nil {
		t.Fatal(err)
	}
	if typed["e2"] != "secret-b" {
		t.Fatalf("typed %v", typed)
	}
}
